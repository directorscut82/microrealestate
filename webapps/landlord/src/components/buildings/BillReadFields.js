import { amountOnCard, codeAmountSaid } from '../../utils/paymentCodeAmount';
import { Input } from '../ui/input';
import { LuAlertTriangle } from 'react-icons/lu';
import moment from 'moment';
import NumberFormat from '../NumberFormat';
import useTranslation from 'next-translate/useTranslation';

/**
 * CARD-Q part 1: «Ο κωδικός πληρωμής αφορά 100,00 €.» under the code, the amount in the mono face
 * (the owner's wording); said only when the code's amount is not the amount on the card.
 */
function CodeAmountLine({ cents, t }) {
  const AT = '\u0001';
  const [before, after = ''] = t('The payment code is for {{amount}}.', { amount: AT }).split(AT);
  return (
    <div className="mt-1 text-center text-xs leading-snug text-ink" data-cy="codeAmount">
      {before}
      <NumberFormat value={cents / 100} showZero />
      {after}
    </div>
  );
}

/**
 * CARD-Q part 2: the STORED bill's own figures on the card of a copy that charges it (the api's
 * `storedFigures`), read-only, directly under the card's notices and above what was read of this file:
 * «Ποσό» and, for ΕΥΔΑΠ, the existing note of its earlier debts. What the switch charges is these.
 * `formatNumber` is the caller's (the bell formats money without the organisation's store).
 */
export function StoredFigures({ figures, formatNumber }) {
  const { t } = useTranslation('common');
  const note =
    figures.chargeableAmount !== undefined && figures.priorBalance > 0.005
      ? t(
          'This bill carries {{arrears}} from an earlier period. Tenants are charged only this period’s {{current}}.',
          {
            arrears: formatNumber(figures.priorBalance),
            current: formatNumber(figures.chargeableAmount)
          }
        )
      : null;
  return (
    <div className="space-y-1.5" data-cy="storedFigures">
      <dl className="grid grid-cols-[max-content_1fr] items-baseline gap-x-3 gap-y-1.5 text-sm">
        <dt className="text-muted-foreground">{t('Amount')}</dt>
        <dd className="min-w-0 font-medium">
          <NumberFormat value={figures.totalAmount} />
        </dd>
      </dl>
      {note ? (
        <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200" data-cy="storedArrears">
          <LuAlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
          <span>{note}</span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * The amount as the landlord would write it — «110,00», not «110».
 *
 * Safe to seed in Greek form because the confirm path parses it back with
 * parseGreekMoney, which handles both «1.234,56» and «1234.56». Untouched values
 * therefore round-trip exactly; only the DISPLAY changes.
 */
export function formatSeedAmount(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return n.toFixed(2).replace('.', ',');
}

/**
 * What was read of a bill, with its payment code: ONE block for the upload window's card
 * (BillImportDialog) and the bell's card of a bill sent to the bot (InboxBell), so the two
 * show the same picture, the same fields, the same labels, in the same order (BOTCARD F).
 *
 * `parsed` is the read bill (its `irisCodeBase64` / `paymentCodeKind` drawn by the api's
 * billparser `paymentCodeOf`, the same for both). `amountOverride` is «Ποσό» as typed
 * (undefined: untouched) and `onAmountChange(value)` takes what is typed; `readOnlyAmount`:
 * «Ποσό» shown, not edited (the bell). `stacked`: the picture above the fields (the bell
 * is 420px wide).
 */
export default function BillReadFields({
  parsed,
  filename,
  amountOverride,
  onAmountChange,
  readOnlyAmount = false,
  stacked = false,
  // AMOUNT-G-2: a photographed bill whose amount was not read: «Ποσό» is TYPED, from empty
  // (`amountOverride` as typed, nothing seeded), and for ΕΥΔΑΠ «Προηγούμενες οφειλές» too
  // (`typing.prior`). `typing.refused` names the box whose text is no amount, `typing.message`
  // says so under them.
  typing = null,
  // CARD-Q part 2: the amount the payment code is held against when it is not this file's (the STORED
  // bill's, on the card of a copy that charges it)
  cardAmount
}) {
  const { t } = useTranslation('common');
  // R10 (review of AMOUNT-G-2): a typed box and its «€» are ONE group that neither breaks nor
  // shrinks (its box always shows «1.234,56» whole); when the card has no room for its label and the
  // group side by side (a large text size), the label takes a line of its own above it. R12: WHETHER
  // is decided by CSS alone (styles/globals.css `.typed-amounts`): a container query in rem on the
  // width of the list's container (the bell's list, the window; CARD-ZOOM: no longer the list itself),
  // which neither the label's place nor its column moves (a measurement of the value column
  // flickered: moving the label moved the column). At the default size nothing moves.
  // CARD-ZOOM: at a large text size nothing of what was read is cut (styles/globals.css
  // `.bill-read-list`). In the window the payment code goes ABOVE the fields whenever they would not
  // fit beside it: the row wraps, decided by the fields' own width (their widest row in any
  // language), so no number is needed.
  // A list narrower than its label column and its widest value puts each label above its value.
  // CARD-Q part 1: the amount the code carries (the api's `paymentCodeCents`), said under it when it is
  // not the amount on the card (utils/paymentCodeAmount.js)
  const codeSays = codeAmountSaid(
    parsed.paymentCodeCents,
    amountOnCard({
      typing: !!typing,
      readOnly: readOnlyAmount,
      amountOverride,
      read: parsed.totalAmount,
      stored: cardAmount
    })
  );
  const amountBox = typing ? (
    // (R10: one group, the «€» never leaves its box; the box today's fixed 7rem, and in a browser with
    // container queries giving way to its list as styles/globals.css `input.bill-amount-box` says)
    <span className="bill-amount-group flex w-max shrink-0 items-center gap-1.5" data-typed-group>
      <Input
        type="text"
        inputMode="decimal"
        className="bill-amount-box h-8 w-28 shrink-0 text-sm tabular-nums"
        value={amountOverride ?? ''}
        onChange={(e) => onAmountChange(e.target.value)}
        required
        aria-required="true"
        aria-invalid={typing.refused === 'amount' || typing.refused === 'both'}
        aria-label={t('Amount')}
        data-cy="typedAmount"
      />
      <span className="bill-amount-euro shrink-0 text-muted-foreground">€</span>
    </span>
  ) : null;
  return (
    // ─ WHAT WAS READ ─────────────────────────────────────────────────
    //   QR left at a readable-but-not-dominant size, values right.
    //
    //   The grid is `max-content 1fr`, NOT two equal columns: at 50/50 the
    //   labels claimed half the width and every value was squeezed, so the
    //   παροχή broke mid-number across two lines, the period split a single
    //   range across three, and both the amount input and the RF code were
    //   clipped off the right edge (with a horizontal scrollbar to prove it).
    //   Values now get all the remaining space, long codes truncate with the
    //   full value on hover instead of being cut, and nothing overflows.
    <div
      className={
        stacked ? 'flex flex-col gap-4' : 'bill-read-row flex flex-col gap-4 sm:flex-row sm:items-start'
      }
    >
      {/* The scannable payment code, on the left. ΔΕΗ prints an IRIS QR; ΕΥΔΑΠ
          prints a BARCODE instead (its scannable code is the 41-digit run under
          the barcode beside the ΑΠΟΚΟΜΜΑ ΤΑΜΕΙΟΥ) and no RF code at all, so the
          IRIS generator declines and this block used to render nothing for a
          ΕΥΔΑΠ bill. A Code 128 is wide, not square: showing it in the QR's
          `size-40` box squashes it into an unscannable smear, which is worse
          than showing none — so the kind decides the box. */}
      {parsed.irisCodeBase64 ? (
        parsed.paymentCodeKind === 'barcode' ? (
          <div
            // (CARD-ZOOM: the row's width, at most 18rem; a fixed 18rem held a narrow window wider than
            // the screen at a large text size, and its picture's own 831px must not size the window)
            className={stacked ? 'w-full shrink-0' : 'bill-read-barcode w-full shrink-0 sm:w-72'}
          >
            <img
              src={`data:image/png;base64,${parsed.irisCodeBase64}`}
              alt={t('Payment barcode')}
              className="h-20 w-full rounded border border-border bg-white object-contain p-2"
            />
            <div className="mt-1 text-center text-[0.6875rem] leading-tight text-muted-foreground">
              {t('Scan to pay')}
            </div>
            {codeSays !== null ? <CodeAmountLine cents={codeSays} t={t} /> : null}
          </div>
        ) : (
          <div
            className={stacked ? 'shrink-0 self-center' : 'shrink-0'}
          >
            <img
              src={`data:image/png;base64,${parsed.irisCodeBase64}`}
              alt={t('IRIS payment QR code')}
              // CARD-ZOOM R10: square, 10rem, never wider than its card (a phone at 200 %: a fixed
              // 10rem held the card wider than the screen); its caption and line with it
              className="bill-read-qr size-40 rounded border border-border bg-white p-2"
            />
            <div className="bill-read-qr-caption mt-1 w-40 text-center text-[0.6875rem] leading-tight text-muted-foreground">
              {t('Scan to pay (IRIS)')}
            </div>
            {codeSays !== null ? (
              <div className="bill-read-qr-caption w-40">
                <CodeAmountLine cents={codeSays} t={t} />
              </div>
            ) : null}
          </div>
        )
      ) : null}

      <div
        className={
          stacked
            ? 'bill-fields-stacked min-w-0 flex-1'
            : 'bill-read-fields min-w-0 flex-1'
        }
      >
        <div className="mb-1.5 text-[0.6875rem] font-medium uppercase tracking-wide text-ink-muted">
          {/* WHERE the values came from. A figure lifted verbatim from a PDF's
              own text layer is trustworthy in a way an OCR'd one is not, and this
              label is the only thing on the card that says which.
              It is read from `textSource`, which the PARSER reports, because both
              previous attempts to infer it produced a CONSTANT: testing
              `result.ocrText` (set only on a failed parse) labelled every
              successfully-parsed photo «Από το PDF», and testing
              `parsed.ocrText` — which the server sets unconditionally from
              rawText, and all three parser routes assign it — labelled every bill
              «Από την εικόνα (OCR)», including digital PDFs. Three distinct modes
              need three labels; a scanned PDF is OCR'd and must not be presented
              as a text-layer read. */}
          {parsed?.textSource === 'pdf-text'
            ? t('Read from the PDF text')
            : parsed?.textSource === 'pdf-ocr'
              ? t('Read from a scanned PDF (OCR)')
              : parsed?.textSource === 'image-ocr'
                ? t('Read from the image (OCR)')
                : // No textSource: an OLD result shape, or a failed parse whose
                  // partial fields are shown. Fall back to the FILENAME rather
                  // than to a guess that reads as certainty.
                  /\.pdf$/i.test(filename || '')
                  ? t('Read from the PDF')
                  : t('Read from the image (OCR)')}
        </div>

        <dl
          className={
            typing
              ? 'bill-read-list typed-amounts grid grid-cols-[max-content_1fr] items-baseline gap-x-3 gap-y-1.5 text-sm'
              : 'bill-read-list grid grid-cols-[max-content_1fr] items-baseline gap-x-3 gap-y-1.5 text-sm'
          }
        >
          <dt className="text-muted-foreground" {...(typing ? { 'data-typed-row': '' } : {})}>
            {t('Amount')}
          </dt>
          <dd
            className={typing ? 'min-w-0' : readOnlyAmount ? 'min-w-0 font-medium' : 'min-w-0'}
            {...(typing ? { 'data-typed-row': '' } : {})}
          >
            {/* Editable in the window: an OCR misread of the total («173,48» as «17348»)
                would otherwise flow verbatim into the bill and, via «Χρέωση
                ενοικιαστών», into every tenant's rent. Shown only, in the bell. */}
            {typing ? (
              amountBox
            ) : readOnlyAmount ? (
              <NumberFormat value={parsed.totalAmount} />
            ) : (
              <span className="bill-amount-group flex items-center gap-1.5">
                <Input
                  type="text"
                  inputMode="decimal"
                  className="bill-amount-box h-8 w-28 text-sm tabular-nums"
                  value={
                    amountOverride !== undefined
                      ? amountOverride
                      : formatSeedAmount(parsed.totalAmount)
                  }
                  onChange={(e) => onAmountChange(e.target.value)}
                  // Emptied is «as read» (the confirm sends the amount read), so on leaving
                  // the box shows it again: what is shown is what will be sent (R4).
                  onBlur={(e) => {
                    if (!e.target.value.trim()) onAmountChange(undefined);
                  }}
                  aria-label={t('Amount')}
                />
                <span className="bill-amount-euro text-muted-foreground">€</span>
              </span>
            )}
          </dd>
          {typing?.prior ? (
            <>
              {/* on a phone the label wraps, so that the values beside it keep their width */}
              <dt className="text-muted-foreground max-[435px]:max-w-[8rem]" data-typed-row>
                {t('Previous debts')}
              </dt>
              <dd className="min-w-0" data-typed-row>
                <span className="bill-amount-group flex w-max shrink-0 items-center gap-1.5" data-typed-group>
                  <Input
                    type="text"
                    inputMode="decimal"
                    className="bill-amount-box h-8 w-28 shrink-0 text-sm tabular-nums"
                    value={typing.priorValue ?? ''}
                    onChange={(e) => typing.onPriorChange(e.target.value)}
                    required
                    aria-required="true"
                    aria-invalid={typing.refused === 'prior' || typing.refused === 'both'}
                    aria-label={t('Previous debts')}
                    data-cy="typedPriorBalance"
                  />
                  <span className="bill-amount-euro shrink-0 text-muted-foreground">€</span>
                </span>
              </dd>
            </>
          ) : null}
          {typing?.message ? (
            <dd className="col-span-2 text-xs text-destructive" data-cy="amountRefused" role="alert">
              {typing.message}
            </dd>
          ) : null}

          <dt className="text-muted-foreground">{t('Supply number')}</dt>
          {/* CARD-ZOOM: one line, but on a list whose labels sit above their values it may wrap */}
          <dd className="bill-read-supply min-w-0 whitespace-nowrap font-mono text-xs tabular-nums">
            {/* CARD C5: a part not read shows «—», as «Ποσό» does */}
            {String(parsed.billingId ?? '').trim() ? parsed.billingId : '—'}
          </dd>

          <dt className="text-muted-foreground">{t('Period')}</dt>
          {/* CARD-ZOOM: one line, but on a list whose labels sit above their values it may wrap at its
              dash (styles/globals.css `.bill-read-period`) */}
          <dd className="bill-read-period min-w-0 whitespace-nowrap tabular-nums">
            {!parsed.periodStart && !parsed.periodEnd ? (
              '—'
            ) : (
              <>
                {parsed.periodStart ? moment(parsed.periodStart).format('L') : '—'}
                {' – '}
                {parsed.periodEnd ? moment(parsed.periodEnd).format('L') : '—'}
              </>
            )}
          </dd>

          {/* Issue date was simply absent from this card, though the parser
              reads it and it is what the landlord cross-checks against the
              paper bill. */}
          {parsed.issueDate && (
            <>
              <dt className="text-muted-foreground">{t('Issue Date')}</dt>
              <dd className="min-w-0 whitespace-nowrap tabular-nums">
                {moment(parsed.issueDate).format('L')}
              </dd>
            </>
          )}

          {parsed.dueDate && (
            <>
              <dt className="text-muted-foreground">{t('Due Date')}</dt>
              <dd className="min-w-0 whitespace-nowrap tabular-nums">
                {moment(parsed.dueDate).format('L')}
              </dd>
            </>
          )}

          {parsed.rfCode && (
            <>
              <dt className="text-muted-foreground">{t('RF Code')}</dt>
              {/* break-all, NOT truncate: the landlord pays from this code, so
                  hiding its tail behind a tooltip is the clipping bug again in a
                  politer form. At this width it fits on one line anyway. */}
              <dd className="min-w-0 break-all font-mono text-xs">
                {parsed.rfCode}
              </dd>
            </>
          )}

          {/* BOTCARD (review 6): the 18-digit ΑΡ. ΠΑΡΑΣΤΑΤΙΚΟΥ a ΕΥΔΑΠ PDF's text gives is a
              reference, not a payable code: no barcode is drawn of it (billparser
              `paymentCodeOf`), and its row says what it is. */}
          {parsed.provider === 'eydap' && /^\d{18}$/.test(String(parsed.paymentCode ?? '')) && (
            <>
              <dt className="text-muted-foreground">{t('Document no.')}</dt>
              <dd className="min-w-0 break-all font-mono text-xs">{parsed.paymentCode}</dd>
            </>
          )}
        </dl>
      </div>
    </div>
  );
}
