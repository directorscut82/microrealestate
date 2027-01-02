import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../ui/select';
import {
  applyAllocation,
  autoSpreadAllocation
} from '../../utils/paymentAllocation';
import {
  buildingLineLabel,
  chargeLineLabel,
  forMonthSuffix,
  rentLineLabel
} from '../../utils/lineLabels';
import { Input } from '../ui/input';
import LineName from '../LineName';
import { readAmountBox } from '../../utils/numberformat';
import useFormatNumber from '../../hooks/useFormatNumber';

// A custom-split line box, read as the payment's «Ποσό» is (readAmountBox), by the live line
// and by the request alike. What the number box's min="0" and step="0.01" refused is refused
// here: a negative line, a third decimal. `n` is what the line counts (0 while empty or
// refused); `refusal` the key of the sentence under the line, or null.
export const readSplitLine = (text) => {
  const n = readAmountBox(text);
  if (n === undefined) return { n: 0, refusal: null };
  if (Number.isNaN(n)) return { n: 0, refusal: 'Invalid format' };
  if (n < 0) return { n: 0, refusal: 'The amount must be at least {{min}}.' };
  if (Math.round(n * 100) / 100 !== n)
    return { n: 0, refusal: 'Invalid format' };
  return { n, refusal: null };
};

// Wave-26 round-3u/3v: scalar-line labels (previousBalance / vat / extracharge)
// where there is no per-line description to substitute in. We use the
// "Payment of …" keys so the dropdown option, the custom-split row, the
// preview Πριν/Μετά table, and the saved-tile bullet all render the same
// localized phrase (e.g. 'Πληρωμή προηγούμενου υπολοίπου').
// THE NAME WHOLE in «Προσαρμοσμένη κατανομή» (PHONE-ALLOC): the name's box — and inside it what
// `LineName` would cut to keep a carried line's month — wraps instead of being cut: two shared
// charges of one month read «Κοινόχρηστο…» twice when cut. The month stays in one piece unless it
// alone is wider than the box (large text on a narrow screen). Below 640 px on its own row; from
// 640 px up inside its column (leave WHOLE_NAME_ON_A_DESKTOP out and the desktop cuts as before).
const WHOLE_NAME_ON_A_PHONE =
  'max-sm:col-span-2 max-sm:whitespace-normal max-sm:overflow-visible max-sm:break-words max-sm:[&_.truncate]:whitespace-normal max-sm:[&_.truncate]:overflow-visible max-sm:[&_.flex]:flex-wrap max-sm:[&_.shrink-0]:shrink max-sm:[&_.whitespace-nowrap]:whitespace-normal max-sm:[&_.whitespace-nowrap]:[overflow-wrap:anywhere]';
const WHOLE_NAME_ON_A_DESKTOP =
  'sm:whitespace-normal sm:overflow-visible sm:break-words sm:[&_.truncate]:whitespace-normal sm:[&_.truncate]:overflow-visible sm:[&_.flex]:flex-wrap sm:[&_.shrink-0]:shrink sm:[&_.whitespace-nowrap]:whitespace-normal sm:[&_.whitespace-nowrap]:[overflow-wrap:anywhere]';

const SCALAR_CATEGORY_LABEL_KEY = {
  vat: 'Payment of VAT',
  previousBalance: 'Payment of previous balance',
  extracharge: 'Payment of extra charge'
};

/**
 * B1: per-payment allocation block. Three modes:
 *   - auto: payment auto-spreads oldest debt LINE first (server default).
 *   - specific: pick one specific line, full amount goes there.
 *   - custom: per-line inputs, sum should equal payment amount.
 *
 * The preview shows owed-before / owed-after for every owed line.
 *
 * Overpayment surfaces a "Credit to next month" line so the surplus is
 * visible, never silent.
 *
 * Each line carries a stable `lineKey` that's persisted on
 * payment.allocation[i].lineKey so the server can attribute payment
 * back to the exact source array entry it pays.
 */
export default function AllocationBlock({
  index,
  fieldKey,
  amount,
  owedLines,
  state,
  onModeChange,
  onSpecificCategoryChange,
  onCustomAmountChange,
  t,
  // the active locale: a share carried in from an earlier month names that month,
  // and Greek needs it in the accusative (lineLabels.js forMonthSuffix)
  lang
}) {
  // Wave-26 round-3v: locale-aware money formatter (el-GR → "1.234,56 €",
  // en-* → "$1,234.56"). Replaces raw .toFixed(2) which printed dot-decimal
  // numbers regardless of the org's locale.
  const formatNumber = useFormatNumber();
  const fmt = (n) => formatNumber(Number(n) || 0, 'currency', 2);
  const mode = state.mode || 'auto';
  // In specific mode, state.specificCategory holds the chosen lineKey
  // (kept the prop name for back-compat with PaymentTabs; the value
  // semantically identifies a line, not a category enum).
  const specificLineKey = state.specificCategory || '';
  // Custom split: state.custom is keyed by lineKey -> amount string.
  const custom = state.custom || {};

  // Lines with non-zero owed amount drive both the preview rows and the
  // mode selectors. Only these are payable — zero-owed lines are hidden
  // to avoid a clutter of nothing-to-allocate rows.
  const payableLines = (owedLines || []).filter(
    (l) => (Number(l?.amount) || 0) > 0.005
  );

  // Build the working allocation array based on the active mode. This
  // is what the preview applies to `payableLines` to render the
  // before/after columns.
  let allocation = [];
  if (mode === 'auto') {
    allocation = autoSpreadAllocation(amount, payableLines);
  } else if (mode === 'specific' && specificLineKey) {
    const line = payableLines.find((l) => l.lineKey === specificLineKey);
    if (line) {
      allocation = [
        { category: line.category, lineKey: line.lineKey, amount }
      ];
    }
  } else if (mode === 'custom') {
    allocation = Object.entries(custom)
      .map(([lineKey, val]) => {
        const line = payableLines.find((l) => l.lineKey === lineKey);
        if (!line) return null;
        return {
          category: line.category,
          lineKey,
          amount: readSplitLine(val).n
        };
      })
      .filter((a) => a && a.amount > 0);
  }

  const { remainingLines, creditToNextMonth, remainingTotal } =
    applyAllocation(payableLines, allocation);

  // Visible lines: anything with a non-zero owed amount, OR being
  // explicitly allocated to in custom mode.
  const visibleLines = payableLines.filter((l) => {
    if (l.amount > 0.005) return true;
    if (mode === 'custom' && readSplitLine(custom[l.lineKey]).n > 0)
      return true;
    return false;
  });

  const customSum = Object.values(custom).reduce(
    (s, v) => s + readSplitLine(v).n,
    0
  );
  const customDelta = amount - customSum; // >0 = under-allocated, <0 = over
  // a refused line is not sent at all: the line says what is counted, nothing of what would
  // happen to the rest
  const lineRefused = visibleLines.some(
    (l) => readSplitLine(custom[l.lineKey]).refusal
  );

  const owedTotal = payableLines.reduce(
    (s, l) => s + (Number(l?.amount) || 0),
    0
  );

  // applyAllocation derives creditToNextMonth from allocSum − owedTotal, but
  // autoSpreadAllocation CAPS every line at its owed (paymentAllocation.js:156),
  // so in auto mode allocSum can never exceed owedTotal and the credit line is
  // structurally unreachable: typing 5000 against 500 owed rendered a preview
  // byte-identical to typing 500 (verified against the real functions). That
  // contradicts this file's own contract above — "Overpayment surfaces a Credit
  // to next month line so the surplus is visible, never silent". Measure the
  // surplus from the TYPED amount so every mode reports it.
  const typedSurplus = Math.round(Math.max(0, amount - owedTotal) * 100) / 100;
  const surplusToShow = Math.max(creditToNextMonth, typedSurplus);

  const selectedLineOwed =
    mode === 'specific' && specificLineKey
      ? Number(
          payableLines.find((l) => l.lineKey === specificLineKey)?.amount
        ) || 0
      : 0;
  // Only meaningful when OTHER lines are still owed — that is the misattribution
  // (this line over-claimed while siblings stay unpaid, and the preview then
  // under-states). When the selected line is the ONLY owed line, the excess is a
  // plain overpay that the credit line above already states, and showing both
  // gave two banners for one condition.
  const specificOverclaim =
    mode === 'specific' &&
    specificLineKey &&
    selectedLineOwed > 0 &&
    owedTotal - selectedLineOwed > 0.005
      ? Math.round(Math.max(0, amount - selectedLineOwed) * 100) / 100
      : 0;

  // Wave-26 round-3u: route per-line labels through the shared rule so
  // the dropdown options + Πριν/Μετά table match the Πρόγραμμα row and
  // the saved-tile bullet paren exactly.
  const lineLabel = (line) => {
    if (!line) return '';
    if (line.category === 'rent') return rentLineLabel(t, line);
    if (line.category === 'propertyCharge') return chargeLineLabel(t, line);
    if (line.category === 'buildingCharge' || line.category === 'repair') {
      return buildingLineLabel(t, line, lang);
    }
    // Scalar lines (vat / previousBalance / extracharge): use the
    // localized category key. The line's `description` is empty by
    // construction (paymentAllocation.computeOwedLines).
    if (SCALAR_CATEGORY_LABEL_KEY[line.category]) {
      return t(SCALAR_CATEGORY_LABEL_KEY[line.category]);
    }
    return line.description?.trim() || line.category || '';
  };
  // « · για Οκτώβριο 2026» of a share carried in from an earlier month, '' for every
  // other line (see LineName).
  const lineSuffix = (line) =>
    line && (line.category === 'buildingCharge' || line.category === 'repair')
      ? forMonthSuffix(t, line, lang)
      : '';
  const hasCarriedLine = payableLines.some((l) => lineSuffix(l));

  return (
    <div className="mt-3 pt-3 border-t border-stone-line/60 space-y-3">
      <div className="text-sm font-medium">{t('Apply to')}</div>

      <div className="space-y-2">
        <label className="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name={`alloc-mode-${fieldKey}`}
            value="auto"
            checked={mode === 'auto'}
            onChange={() => onModeChange('auto')}
            className="mt-1"
            data-cy={`allocMode-${index}-auto`}
          />
          <div className="flex-1">
            <div>{t('Auto-spread (oldest first)')}</div>
            <div className="text-xs text-muted-foreground">
              {t(
                'Payment fills the oldest unpaid category first, then the next.'
              )}
            </div>
          </div>
        </label>

        <label className="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name={`alloc-mode-${fieldKey}`}
            value="specific"
            checked={mode === 'specific'}
            onChange={() => onModeChange('specific')}
            className="mt-1"
            data-cy={`allocMode-${index}-specific`}
          />
          <div className="flex-1">
            <div>{t('Specific category')}</div>
            {mode === 'specific' && (
              <div className="mt-1">
                <Select
                  value={specificLineKey}
                  onValueChange={onSpecificCategoryChange}
                >
                  <SelectTrigger
                    // wider when a line names its month, so the month is not cut
                    className={hasCarriedLine ? 'max-w-3xl' : 'max-w-md'}
                    data-cy={`allocSpecificCategory-${index}`}
                  >
                    <SelectValue placeholder={t('Select a category')} />
                  </SelectTrigger>
                  <SelectContent>
                    {payableLines.map((l) => (
                      <SelectItem key={l.lineKey} value={l.lineKey}>
                        {lineLabel(l)} ({fmt(l.amount)})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {/* Specific mode sends the TYPED amount uncapped, so it can
                    over-claim the chosen line while others stay owed. The
                    preview then UNDER-states (applyAllocation caps the take and
                    breaks), showing the remainder as still-owed when the term is
                    actually settled — which invites a second payment. */}
                {specificOverclaim > 0 && (
                  <div className="mt-1.5 rounded-md border border-oxide/40 bg-oxide-tint/40 p-2 text-xs text-ink">
                    {t(
                      'This payment exceeds the selected line ({{owed}}) by {{over}}. Use Custom split or Auto-spread so the rest lands on the other lines.',
                      {
                        owed: fmt(selectedLineOwed),
                        over: fmt(specificOverclaim)
                      }
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </label>

        <label className="flex items-start gap-2 cursor-pointer">
          <input
            type="radio"
            name={`alloc-mode-${fieldKey}`}
            value="custom"
            checked={mode === 'custom'}
            onChange={() => onModeChange('custom')}
            className="mt-1"
            data-cy={`allocMode-${index}-custom`}
          />
          <div className="flex-1">
            <div>{t('Custom split')}</div>
            {mode === 'custom' && (
              <div className="mt-2 space-y-2">
                {visibleLines.map((l) => (
                  <div
                    key={l.lineKey}
                    // below 640 px the name has a row of its own, above «οφειλόμενα» and the field
                    className="grid grid-cols-2 sm:grid-cols-3 items-center gap-2 text-sm"
                  >
                    <div
                      className={[
                        lineSuffix(l) ? 'min-w-0' : 'truncate',
                        WHOLE_NAME_ON_A_PHONE,
                        WHOLE_NAME_ON_A_DESKTOP
                      ].join(' ')}
                      title={lineLabel(l)}
                    >
                      <LineName label={lineLabel(l)} suffix={lineSuffix(l)} />
                    </div>
                    <div className="text-muted-foreground tabular-nums">
                      {t('owed')}: {fmt(l.amount)}
                    </div>
                    <Input
                      type="text"
                      inputMode="decimal"
                      // zero as the organisation's locale writes it (no currency sign)
                      placeholder={fmt(0).replace(/[^\d.,]/g, '')}
                      value={custom[l.lineKey] ?? ''}
                      aria-invalid={
                        readSplitLine(custom[l.lineKey]).refusal
                          ? true
                          : undefined
                      }
                      onChange={(e) =>
                        onCustomAmountChange(l.lineKey, e.target.value)
                      }
                      data-cy={`allocCustom-${index}-${l.lineKey}`}
                    />
                    {readSplitLine(custom[l.lineKey]).refusal && (
                      <p
                        className="col-span-2 sm:col-span-3 text-right text-xs text-destructive"
                        data-cy={`allocCustomRefused-${index}-${l.lineKey}`}
                      >
                        {t(readSplitLine(custom[l.lineKey]).refusal, {
                          min: fmt(0)
                        })}
                      </p>
                    )}
                  </div>
                ))}
                <div
                  className={`text-xs ${
                    Math.abs(customDelta) < 0.005
                      ? 'text-muted-foreground'
                      : customDelta > 0
                        ? 'text-amber-600'
                        : 'text-destructive'
                  }`}
                >
                  {t('Allocated')}: {fmt(customSum)} /{' '}
                  {fmt(amount)}
                  {/* Three states that must not be conflated:
                      · all-zero  -> PaymentTabs sends no allocation, server auto-spreads
                      · under      -> server tops up the shortfall, surplus becomes credit
                                      (rentmanager.ts:1195); nothing is stranded
                      · over       -> genuinely more than the payment */}
                  {lineRefused
                    ? ''
                    : customSum < 0.005
                    ? ' — ' + t('auto-spread will be applied')
                    : Math.abs(customDelta) >= 0.005
                      ? ' — ' +
                        (customDelta > 0
                          ? t(
                              '{{amount}} not allocated — spread over any remaining debt, surplus carried as credit',
                              { amount: fmt(customDelta) }
                            )
                          : t('{{amount}} over', {
                              amount: fmt(-customDelta)
                            }))
                      : ''}
                </div>
              </div>
            )}
          </div>
        </label>
      </div>

      {/* Preview: owed before / after for visible (non-zero owed) lines. */}
      <div className="bg-marble-tint/40 rounded-md p-3 space-y-1 text-sm">
        <div className="text-xs uppercase tracking-wide text-muted-foreground">
          {t('Preview after this {{amount}} payment', {
            amount: fmt(amount)
          })}
        </div>
        {visibleLines.length === 0 ? (
          <div className="text-muted-foreground italic">
            {t('Nothing currently owed.')}
          </div>
        ) : (
          <table className="w-full tabular-nums">
            <thead className="text-xs text-muted-foreground">
              <tr>
                <th className="text-left font-normal">{t('Category')}</th>
                <th className="text-right font-normal">{t('Before')}</th>
                <th className="text-right font-normal">{t('After')}</th>
              </tr>
            </thead>
            <tbody>
              {visibleLines.map((l) => {
                const before = l.amount;
                // Match by lineKey, NOT by index: `remainingLines` mirrors
                // payableLines while this table iterates visibleLines, which filters
                // out zero-owed rows. Indexing here reported the wrong line as settled.
                const rem = (remainingLines || []).find(
                  (r) => r?.lineKey === l.lineKey
                );
                const after = Number(rem?.amount) || 0;
                const delta = before - after;
                return (
                  <tr key={l.lineKey}>
                    <td
                      className={
                        lineSuffix(l)
                          ? 'max-w-[14rem]'
                          : 'truncate max-w-[14rem]'
                      }
                      title={lineLabel(l)}
                    >
                      <LineName label={lineLabel(l)} suffix={lineSuffix(l)} />
                    </td>
                    <td className="text-right">{fmt(before)}</td>
                    <td className="text-right">
                      {fmt(after)}
                      {delta > 0.005 && (
                        <span className="ml-1 text-xs text-olive">
                          (-{fmt(delta)})
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
              <tr className="border-t border-stone-line/60 font-medium">
                <td>{t('Total')}</td>
                <td className="text-right">{fmt(owedTotal)}</td>
                <td className="text-right">
                  {fmt(remainingTotal)}
                </td>
              </tr>
            </tbody>
          </table>
        )}
        {surplusToShow > 0 && (
          <div
            className="mt-2 rounded-md border border-sea/40 bg-sea-tint/40 p-2 text-xs text-ink"
            data-cy={`allocCredit-${index}`}
          >
            <span className="font-medium">
              {t('Credit to next month')}: {fmt(surplusToShow)}
            </span>
            {owedTotal > 0 ? (
              <div className="mt-0.5 text-ink-muted">
                {t(
                  'This payment exceeds the total owed ({{owed}}) — the surplus carries forward.',
                  { owed: fmt(owedTotal) }
                )}
              </div>
            ) : (
              <div className="mt-0.5 text-ink-muted">
                {t(
                  'Nothing is owed this month, so the whole amount carries forward and is attributed to no category.'
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
