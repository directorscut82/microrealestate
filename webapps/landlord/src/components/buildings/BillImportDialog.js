import {
  attachBillSource,
  confirmBills,
  fetchBuildings,
  parseBillPdfs,
  QueryKeys
} from '../../utils/restcalls';
import {
  LuAlertTriangle,
  LuCheckCircle,
  LuFileWarning,
  LuPlusCircle,
  LuReceipt
} from 'react-icons/lu';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../ui/select';
import { Badge } from '../ui/badge';
import {
  buildExpensePrefill,
  chargeableOf,
  typedBill,
  providerLabel
} from '../../utils/billExpensePrefill';
import {
  billTargetLabel,
  buildingLabel,
  buildingOptionLabels,
  unitLabel
} from '../../utils/entityLabels';
import { Button } from '../ui/button';
import { ExpenseFormDialog } from './ExpenseFormDialog';
import FileDropZone from '../ui/file-drop-zone';
import ImportedBillCard from './ImportedBillCard';
import BillReadFields, { StoredFigures } from './BillReadFields';
import moment from 'moment';
import NumberFormat from '../NumberFormat';
import {
  atTheEnd,
  cardState,
  earlierInBatch,
  sendsSource
} from '../../utils/monthBills';
import { RadioGroup, RadioGroupItem } from '../ui/radio-group';
import { parseGreekMoney } from '../../utils/numberformat';
import { greekReasonOf, markedText } from '../../utils/serverReason';
import ResponsiveDialog from '../ResponsiveDialog';
import { Switch } from '../ui/switch';
import { termMonthYearAccusative } from '../../utils/greekMonths';
import { billTermFitsExpense } from '../../utils/billTerm';
import { toast } from 'sonner';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import useFormatNumber from '../../hooks/useFormatNumber';
import useTranslation from 'next-translate/useTranslation';

// Allocation method → the same label keys ExpenseFormDialog uses, so the charge
// preview names the split with the words the landlord already sees in the expense
// form. Kept as a literal map (not imported) because ExpenseFormDialog does not
// export it; the jest unit asserts the two lists agree.
const ALLOCATION_METHOD_LABEL = {
  general_thousandths: 'General Thousandths',
  heating_thousandths: 'Heating Thousandths',
  elevator_thousandths: 'Elevator Thousandths',
  equal: 'Equal',
  by_surface: 'By Surface',
  fixed: 'Fixed',
  custom_ratio: 'Custom Ratio',
  custom_percentage: 'Custom Percentage',
  single_unit: 'Single Unit'
};

// H4: key per-result state by a stable synthetic uid, NOT filename. Two uploaded
// files can share a name (the server keeps both), and a filename key made their
// cards collide onto one state entry — assigning one drove the other, routing
// both bills to the same expense. `_uid` is stamped on each result at parse time.
const keyOf = (result) => result._uid;

// Server-emitted field CODES (billparser PartialBillFields.missingFields) → the
// i18n keys this dialog already uses for the same fields on the success card, so
// the «Not read» list renders in the operator's locale. An unknown code falls
// through to its raw value rather than rendering blank.
const MISSING_FIELD_LABEL = {
  billingId: 'Billing ID',
  totalAmount: 'Amount',
  period: 'Period',
  issueDate: 'Issue date',
  dueDate: 'Due Date'
};
// AMOUNT-G (D4): a parser's own sentence names what it could not read by these CODES («λείπει:
// totalAmount»); the card says each by the label of its «Not read» list, never the raw code.
function withFieldLabels(text, missing, t) {
  if (typeof text !== 'string' || !Array.isArray(missing)) return text;
  return missing.reduce(
    (s, f) =>
      Object.prototype.hasOwnProperty.call(MISSING_FIELD_LABEL, f)
        ? s.replace(new RegExp(`\\b${f}\\b`, 'g'), t(MISSING_FIELD_LABEL[f]))
        : s,
    text
  );
}

// «11/2026» of a YYYYMMDDHH term; null for no term or a month that is no month (R5).
function monthYearDigits(term) {
  const n = Number(term);
  if (!Number.isFinite(n) || n <= 0) return null;
  const t = Math.trunc(n);
  const month = Math.floor(t / 10000) % 100;
  if (month < 1 || month > 12) return null;
  return `${String(month).padStart(2, '0')}/${Math.floor(t / 1000000)}`;
}

/**
 * The line of an expense in «Έξοδο» (OUTOFRANGE-B1 R6, the owner's choice of 26/12): an
 * expense with an end month reads «<name> · MM/YYYY – MM/YYYY», its first and last month, so
 * a retired expense and its same-name successor are told apart; without an end month, the
 * name only. Shared by the upload window and the bell.
 */
export function expenseOptionLabel(expense) {
  const end = monthYearDigits(expense?.endTerm);
  if (!end) return expense?.name;
  const start = monthYearDigits(expense?.startTerm);
  return start
    ? `${expense.name} · ${start} – ${end}`
    : `${expense.name} · – ${end}`;
}

/**
 * R7: the «Έξοδο» select of the window and of the bell, whose lines carry an expense's months:
 * a line that does not fit wraps (never past a phone's screen), and the closed box shows the
 * whole label on as many lines as it needs (one line: the height and padding of today's box,
 * 40px). Classes for these two selects only (ui/select.js stays).
 */
export const EXPENSE_SELECT = {
  trigger: 'h-auto min-h-10 py-1.5 text-left [&>span]:line-clamp-none',
  content: 'max-w-[var(--radix-select-content-available-width)]',
  item: 'whitespace-normal break-words'
};

/**
 * Why the bill's month lies outside the dates of `expense` (the shared rule, by month,
 * one-offs too), or null. Said, not refused: a recorded bill is charged to its month
 * whatever the dates (O1). An expense with no start says nothing here, as before.
 */
export function billDatesReason(expense, billTerm) {
  const fit = expense ? billTermFitsExpense(expense, billTerm) : { fits: true };
  return !fit.fits && fit.reason !== 'no-start' ? fit.reason : null;
}

/**
 * The sentence of `billDatesReason`, in the approved words. Shared by the upload window and
 * the bell (R4: the bell says it for the expense chosen NOW, as the window does).
 */
export function BillDatesWarning({ expense, billTerm }) {
  const { t, lang } = useTranslation('common');
  const reason = billDatesReason(expense, billTerm);
  if (!reason) return null;
  return (
    <div
      className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200"
      data-cy="billOutsideDates"
    >
      <LuAlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
      <span>
        {reason === 'before-start'
          ? t(
              'The expense «{{expense}}» starts in {{start}}, but this bill is for {{bill}}.',
              {
                expense: expense.name,
                start: termMonthYearAccusative(expense.startTerm, lang),
                bill: termMonthYearAccusative(billTerm, lang)
              }
            )
          : reason === 'after-end'
            ? t(
                'The expense «{{expense}}» ended in {{end}}, but this bill is for {{bill}}.',
                {
                  expense: expense.name,
                  end: termMonthYearAccusative(expense.endTerm, lang),
                  bill: termMonthYearAccusative(billTerm, lang)
                }
              )
            : t(
                'The expense «{{expense}}» is for {{month}}, but this bill is for {{bill}}.',
                {
                  expense: expense.name,
                  month: termMonthYearAccusative(expense.startTerm, lang),
                  bill: termMonthYearAccusative(billTerm, lang)
                }
              )}
      </span>
    </div>
  );
}

/**
 * What the card says about the month the bill lands on, when that month already holds
 * bills (TWOBILLS): a copy of one of them is said to be one (it cannot be recorded
 * again); another bill names what is there and asks — none chosen — whether to ADD it
 * as another bill of the month or to REPLACE the month's one bill (offered only when
 * one is there). Shared by the upload window and the bell.
 */
export function MonthChoice({ state, choice, onChoose, idPrefix }) {
  const { t } = useTranslation('common');
  const { month } = state;
  if (month.copy) {
    return (
      <div>
        <div data-cy="billCopy">{t('This bill appears to be already imported')}</div>
        {month.copyUncharged ? (
          <div data-cy="billCopyUncharged">
            {t('The bill was recorded without charging the tenants.')}
          </div>
        ) : null}
      </div>
    );
  }
  if (!month.occupied) return null;
  const amountsOf = (list) =>
    list.map((amount, i) => (
      <Fragment key={i}>
        {i > 0 ? ', ' : null}
        <NumberFormat value={amount} />
      </Fragment>
    ));
  // (the amounts inside the sentence, written as every amount of the card is)
  const AT = '\u0001';
  const [batchBefore, batchAfter = ''] = t(
    'Another bill of this import is for the same expense and month ({{amount}}).',
    { amount: AT }
  ).split(AT);
  return (
    <div className="min-w-0 flex-1" data-cy="monthOccupied">
      {month.amounts.length ? (
        <div>
          {t('A bill already exists for this period')}
          {' — '}
          {t('Existing amount')}: {amountsOf(month.amounts)}
        </div>
      ) : null}
      {month.batch.length ? (
        <div data-cy="monthInThisImport">
          {batchBefore}
          {amountsOf(month.batch)}
          {batchAfter}
        </div>
      ) : null}
      <RadioGroup
        name={`${idPrefix}-month`}
        value={choice || ''}
        onValueChange={onChoose}
        className="mt-1.5 gap-1"
      >
        <RadioGroupItem
          id={`${idPrefix}-add`}
          value="add"
          className="text-xs"
          data-cy="occupiedAdd"
        >
          {t('Add as another bill of the month')}
        </RadioGroupItem>
        {month.canReplace ? (
          <RadioGroupItem
            id={`${idPrefix}-replace`}
            value="replace"
            className="text-xs"
            data-cy="occupiedReplace"
          >
            {t('Replace the existing bill')}
          </RadioGroupItem>
        ) : null}
      </RadioGroup>
      {state.needsChoice ? (
        <div className="mt-1 font-medium" data-cy="occupiedNeedsChoice">
          {state.choices.length === 1
            ? t('Choose add to record it.')
            : t('Choose add or replace.')}
        </div>
      ) : null}
    </div>
  );
}

/**
 * CARD-Q part 2: the card of a COPY of a bill stored with a TYPED amount and not charged (the api's
 * `storedFigures`): it shows the stored bill's own figures, read-only, and its switch charges them.
 */
/**
 * CARD-Q R1: the reading's observations that say what the tenants are or would be charged. On the card
 * of a copy that charges the STORED bill (`chargesStored`) none of them is said: the stored block's note
 * is the card's one sentence about the charge.
 */
export const CHARGE_SENTENCES = new Set([
  'prior-balance-included-in-payable',
  'subtotal-label-overridden-by-breakdown-sum',
  'subtotal-derived-from-breakdown',
  'subtotal-not-read-payable-charged'
]);

export const chargesStored = (r) =>
  r?.copy === true &&
  r?.copyOfTyped === true &&
  r?.copyUncharged === true &&
  Number.isFinite(r?.storedFigures?.totalAmount);

// CARD-Q R11: the one toast of the owner's sentence «Ο λογαριασμός άλλαξε στο μεταξύ…» (one per press)
const CHANGED_TOAST = 'bill-import-changed';

function ResultCard({
  result,
  buildings,
  // The building whose page the dialog was opened from. Needed because a bill's
  // παροχή can identify a DIFFERENT building, and until now that was re-pointed
  // silently — the landlord created the δαπάνη on one building while looking at
  // another, then went hunting for it.
  openedFromBuilding,
  assignment,
  onAssignBuilding,
  onAssignExpense,
  onCreateExpense,
  // the landlord's answer for a bill whose month is already occupied: {uid: 'add'|'replace'}
  onChoose,
  choices,
  // T5: the earlier cards of this import on the same expense and month
  earlier,
  chargeFlags,
  onToggleCharge,
  amountOverride,
  onAmountChange,
  // AMOUNT-G-2: the boxes of a photographed bill whose amount was not read (BillReadFields
  // `typing`), and the earlier amount ΕΥΔΑΠ's payable carries as typed ({arrears, current}: the note)
  typing,
  typedArrears
}) {
  const { t, lang } = useTranslation('common');
  // Money inside a t() value cannot use <NumberFormat/>, so the locale-aware formatter
  // is needed directly for the arrears row. It MUST be called here, above the
  // parse-fail early return below — placing it further down made it conditional, and
  // on a batch mixing a failed and a successful parse React's hook order changes
  // between renders.
  const formatNumber = useFormatNumber();

  // Shared by BOTH branches below (the parse-fail card returns early). Qualified
  // only where two options would otherwise read the same — the old code appended
  // the street to every option, which rendered «ΟΔΟΣ ΑΛΦΑ 1 — ΟΔΟΣ ΑΛΦΑ 1».
  const buildingLabels = buildingOptionLabels(buildings);

  if (!result.success) {
    // PARSE-FAIL SURFACE (2026-08-09). This card used to be the filename plus a
    // one-line error, discarding everything the OCR had read: three real ΔΕΗ
    // bills failed on the παροχή alone after ~51s each while their amount,
    // period, dates and RF were all parsed correctly. It now shows what WAS
    // read, names what was not, and — only when the bill did NOT match an
    // already-configured έξοδο — offers to create one.
    const p = result.partial || {};
    const salvaged = [
      p.totalAmount !== undefined && p.totalAmount !== null
        ? {
            label: t('Amount'),
            // showZero: a genuine «*0,00€» bill (fully credited) parses to 0, and
            // without this NumberFormat renders «—» — the SAME glyph as "not
            // read", while the «Δεν διαβάστηκαν» list correctly omits the field.
            // Both surfaces would then disagree about whether the OCR read it.
            value: <NumberFormat value={p.totalAmount} showZero />
          }
        : null,
      p.periodStart && p.periodEnd
        ? {
            label: t('Period'),
            value: `${moment(p.periodStart).format('L')} – ${moment(
              p.periodEnd
            ).format('L')}`
          }
        : null,
      p.issueDate
        ? { label: t('Issue date'), value: moment(p.issueDate).format('L') }
        : null,
      p.dueDate
        ? { label: t('Due Date'), value: moment(p.dueDate).format('L') }
        : null,
      p.billingId
        ? {
            label: t('Billing ID'),
            value: <span className="font-mono text-xs">{p.billingId}</span>
          }
        : null,
      p.rfCode
        ? {
            label: t('RF Code'),
            value: <span className="font-mono text-xs">{p.rfCode}</span>
          }
        : null
    ].filter(Boolean);

    const selectedBuildingForFail = buildings?.find(
      (b) => String(b._id) === String(assignment?.buildingId || '')
    );
    // Was an expense already created (or picked) for this failed row? Resolved
    // from the freshly-refetched buildings list, so it reflects the server.
    const createdExpenseName = assignment?.expenseId
      ? (selectedBuildingForFail?.expenses || []).find(
          (e) => String(e._id) === String(assignment.expenseId)
        )?.name
      : undefined;

    return (
      <div className="border rounded-md p-4 space-y-3 border-destructive/30 bg-destructive/5">
        <div className="flex items-start gap-2">
          <LuFileWarning className="size-5 text-destructive shrink-0 mt-0.5" />
          <div className="min-w-0">
            <div className="font-medium text-sm">{result.filename}</div>
            <div className="text-sm text-destructive">
              {withFieldLabels(markedText(result), p.missingFields, t) ||
                t('Unreadable')}
            </div>
          </div>
        </div>

        {salvaged.length > 0 && (
          <div className="space-y-1">
            <div className="text-xs font-medium text-ink-muted uppercase tracking-wide">
              {t('Read from the document')}
            </div>
            <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              {salvaged.map((f) => (
                <Fragment key={f.label}>
                  <div className="text-muted-foreground">{f.label}</div>
                  <div className="font-medium">{f.value}</div>
                </Fragment>
              ))}
            </div>
          </div>
        )}

        {p.missingFields?.length > 0 && (
          <div className="space-y-1">
            <div className="text-xs font-medium text-ink-muted uppercase tracking-wide">
              {t('Not read')}
            </div>
            <ul className="text-sm text-muted-foreground list-disc list-inside">
              {p.missingFields.map((f) => (
                <li key={f}>{MISSING_FIELD_LABEL[f] ? t(MISSING_FIELD_LABEL[f]) : f}</li>
              ))}
            </ul>
          </div>
        )}

        {/* The bill's παροχή IS already configured on an expense — so this is a
            parse problem on a KNOWN bill, not an unknown one. Creating a second
            έξοδο here would duplicate it, so we name the existing one instead
            (per the user's instruction: offer create ONLY when unmatched). */}
        {result.match ? (
          <div className="rounded-md border border-border bg-muted/30 p-3 text-sm">
            {t('This supply number already belongs to an expense')}:{' '}
            <span className="font-medium">{result.match.expenseName}</span>
            {result.match.buildingName ? ` — ${result.match.buildingName}` : ''}
            <div className="text-xs text-muted-foreground mt-1">
              {t(
                'Fix the amount or period on that expense by hand — this file could not be read in full.'
              )}
            </div>
          </div>
        ) : (
          <div className="rounded-md border border-border bg-muted/30 p-3 space-y-3">
            {/* WHY there is no match. «Could not be matched» is the wrong sentence when
                the truth is that SEVERAL things matched and the operator has to choose:
                its obvious remedy — create another έξοδο for the same παροχή — makes
                the ambiguity permanent. The server has always known the difference and
                now reports it as `matchAmbiguous`; until this block existed the field
                had no reader, so an ambiguous bill read exactly like an unmatched one.
                The bell has said this since the matcher was unified. */}
            <div className="text-sm text-muted-foreground">
              {result.matchAmbiguous === 'expense'
                ? t(
                    'This billing ID is on more than one expense — pick which one, or remove the duplicate'
                  )
                : result.matchAmbiguous === 'sharedMeter'
                  ? t(
                      'This supply number is registered as a shared meter on more than one building — fix the duplicate in the building details'
                    )
                  : result.matchAmbiguous === 'unit'
                    ? t(
                        'This supply number is on more than one apartment — fix the duplicate on the units, then re-import'
                      )
                    : t(
                        'This bill could not be matched automatically. Register it by hand:'
                      )}
            </div>
            <div className="space-y-1">
              <label className="text-sm text-muted-foreground">
                {t('Building')}
              </label>
              <Select
                value={assignment?.buildingId || undefined}
                onValueChange={(val) => onAssignBuilding(keyOf(result), val)}
              >
                {/* CARD-ZOOM R5: a long building name on as many lines as it needs, as «Έξοδο» */}
                <SelectTrigger className="bill-select-wrap">
                  <SelectValue placeholder={t('Select a building')} />
                </SelectTrigger>
                <SelectContent>
                  {/* Same list-aware labels as the success card — never «X — X». */}
                  {(buildings || []).map((b) => (
                    <SelectItem key={b._id} value={String(b._id)}>
                      {buildingLabels.get(String(b._id)) || buildingLabel(b)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {/* Once an expense HAS been created from this card, show it instead of
                the button.

                The button gave no feedback at all: ExpenseFormDialog emits no
                success toast, this branch never read `assignment.expenseId`, and
                `results` is not refetched — so the card re-rendered byte-identically
                and the click looked like it had done nothing. Pressing again created
                a SECOND identical expense (buildingmanager.addExpense has no
                duplicate guard and `billingId` carries no unique index), both
                active and recurring, so every tenant in the building would be
                charged twice, every month. Naming the created expense both confirms
                the action and removes the double-press bait. */}
            {createdExpenseName ? (
              <div className="flex items-center gap-1.5 text-sm">
                <LuCheckCircle className="size-3.5 text-primary shrink-0" />
                <span>
                  {t('Expense created')}:{' '}
                  <span className="font-medium">{createdExpenseName}</span>
                </span>
              </div>
            ) : (
              assignment?.buildingId && (
                <Button
                  variant="outline"
                  size="sm"
                  // CARD-ZOOM R21: it may wrap (styles/globals.css): one line held a phone's drawer wider
                  // than the window at a large text size
                  className="bill-create-wrap"
                  onClick={() =>
                    onCreateExpense(keyOf(result), selectedBuildingForFail)
                  }
                >
                  <LuPlusCircle className="size-3.5 mr-1.5" />
                  {t('Create new expense')}
                </Button>
              )
            )}
          </div>
        )}

        {result.ocrText ? (
          <details className="text-xs">
            <summary className="cursor-pointer text-muted-foreground">
              {t('OCR text')}
            </summary>
            <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-2 font-mono text-[0.6875rem] scrollbar-branded">
              {result.ocrText}
            </pre>
          </details>
        ) : null}
      </div>
    );
  }

  const { parsed, match, existingAmount, duplicate } = result;
  const monthState = cardState(result, choices[keyOf(result)], {
    earlier,
    charge: !!chargeFlags[keyOf(result)]
  });
  // Effective assignment: an exact server match wins; otherwise the user's
  // in-dialog selection (assignment). An unmatched result is confirmable only
  // once BOTH building and expense are chosen.
  const buildingId = match?.buildingId || assignment?.buildingId || '';
  const expenseId = match?.expenseId || assignment?.expenseId || '';
  const selectedBuilding = buildings?.find(
    (b) => String(b._id) === String(buildingId)
  );
  // OUTOFRANGE-B1 (O3): every expense of the building, an ended one too (its last bill
  // usually arrives after its end), unmarked as in the expenses table.
  const expenseOptions = selectedBuilding?.expenses || [];
  // WHAT THE παροχή IDENTIFIED. The server returns these and the dialog used them
  // only to preselect the building and seed the create-expense form — it never
  // SHOWED them, so the landlord could not tell which apartment a bill was for
  // without opening «Νέα δαπάνη».
  const identifiedShared = result.sharedMeterMatch || null;
  const identifiedUnit = result.unitMatch || null;
  const identifiedBuildingId =
    match?.buildingId ||
    identifiedShared?.buildingId ||
    identifiedUnit?.buildingId ||
    '';
  const identifiedBuilding = buildings?.find(
    (b) => String(b._id) === String(identifiedBuildingId)
  );
  const identifiedUnitRow = identifiedUnit
    ? (identifiedBuilding?.units || []).find(
        (u) =>
          String(u.propertyId ?? u._id) === String(identifiedUnit.propertyId)
      )
    : null;
  const targetLabel = identifiedBuilding
    ? billTargetLabel({
        building: identifiedBuilding,
        unit: identifiedUnitRow,
        shared: !!identifiedShared
      })
    : '';
  // The expense this bill will actually be charged against — needed so the charge
  // toggle can SAY what it will do (T12) instead of asking blind.
  const targetExpense =
    (selectedBuilding?.expenses || []).find(
      (e) => String(e._id) === String(expenseId)
    ) || null;
  // For a `single_unit` expense, WHICH apartment. Its customAllocations carry the
  // propertyId; render the same `name (ΑΤΑΚ)` label used everywhere else.
  const singleUnitTargetLabel = (() => {
    if (targetExpense?.allocationMethod !== 'single_unit') return '';
    const pid = (targetExpense.customAllocations || [])[0]?.propertyId;
    if (!pid) return '';
    const row = (selectedBuilding?.units || []).find(
      (u) => String(u.propertyId ?? u._id) === String(pid)
    );
    return row ? unitLabel(row) : '';
  })();

  // The term this bill will be posted to (YYYYMMDDHH), and whether the target
  // expense even exists that month.
  const billTerm = parsed.proposedTerm ?? null;
  /**
   * THE PRIOR BALANCE THE DOCUMENT STATES — reported by the parser, not derived here.
   *
   * This used to be `chargeableAmount < totalAmount`, which answers a different question.
   * Measured on the deployed Greek card: a bill printing ΜΕΡΙΚΟ ΣΥΝΟΛΟ 95,87 / ΠΛΗΡΩΤΕΟ
   * 95,87 whose itemised lines sum to 75,87 carries NO prior balance — its own
   * ΠΡΟΗΓΟΥΜΕΝΕΣ ΟΦΕΙΛΕΣ box is zero — but the two figures differ by 20,00 because the
   * parser lowered the chargeable amount, so the card announced «περιλαμβάνει 20,00 € από
   * προηγούμενη περίοδο» directly above the row that correctly explained the same 20,00 as
   * the bill disagreeing with itself. Two causes for one number, one of them false, on a
   * money surface.
   *
   * Fixing it server-side was not enough on its own: only the parser can tell arrears from
   * an internal disagreement, and this component was deciding independently. One
   * derivation, in the one place that has the evidence.
   */
  const priorBalance = Number(parsed?.priorBalance) || 0;
  // The note stays when «Ποσό» is corrected, with the figure the tenants are then charged
  // (the typed amount minus the previous balance, D2); the confirm sends that same figure.
  const arrearsCurrent = chargeableOf(amountOverride, parsed).note;
  const hasArrears = priorBalance > 0.005 && arrearsCurrent !== null;
  const typedNote = typing && typedArrears && typedArrears.arrears > 0.005 ? typedArrears : null;
  // CARD-Q part 2: the stored figures, when this card charges the bill it is a copy of; part 3: a card
  // to type that is a copy holds no box (it records nothing): «Ποσό» as read, «—»
  const stored = chargesStored(result) ? result.storedFigures : null;
  const noBox = !!stored || (!!result.amountToType && result.copy === true);
  /**
   * The parser's own observations, which reached no surface on THIS lane.
   *
   * Every code here means «a cross-check inside the document disagreed», i.e. the amount
   * on the card may be a misread. The Telegram lane has shown them since the ack protocol
   * landed; the upload dialog dropped them — which is backwards, because this is the lane
   * where the operator can still correct the figure before confirming. A signal shown only
   * where nothing can be done about it is the absent-representation shape again.
   *
   * 'prior-balance-included-in-payable' is deliberately absent: `hasArrears` below renders
   * it with the two actual figures, and listing it twice would train the operator to skim
   * the block.
   */
  const parserWarnings = (() => {
    const byCode = {
      'breakdown-does-not-sum-to-subtotal':
        'The bill’s own breakdown does not add up to its subtotal — check the amount against the paper bill.',
      'payment-string-does-not-corroborate':
        'The payment code does not agree with the rest of the bill — do not scan it, pay from the paper bill.',
      'tiers-do-not-sum-to-consumption':
        'The consumption breakdown does not match the total — the amount may have been misread.',
      'tier-amounts-do-not-sum-to-charges':
        'The consumption breakdown does not match the total — the amount may have been misread.',
      'registry-number-disagrees':
        'Two places on the bill give different values for the same field — check the paper bill.',
      'period-disagrees':
        'Two places on the bill give different values for the same field — check the paper bill.',
      // THE TWO THAT CHANGE THE FIGURE. The parser substitutes the itemised sum for the
      // printed ΜΕΡΙΚΟ ΣΥΝΟΛΟ when they disagree, or derives it when the bill prints
      // none — so the chargeable amount about to be confirmed is not the number on the
      // paper. Nothing said so on any surface, which is the quietest possible way to
      // change what the tenants pay.
      'subtotal-label-overridden-by-breakdown-sum':
        'The printed subtotal disagrees with the bill’s own itemised lines, so the tenants are charged the itemised total of {{current}}. Check it against the paper bill.',
      'subtotal-derived-from-breakdown':
        'This bill prints no subtotal for the period, so the tenants are charged {{current}}, computed from its itemised lines.',
      'breakdown-exceeds-subtotal':
        'Some of the bill’s itemised lines already exceed its stated subtotal — the amount may have been misread.',
      // The one that costs money if ignored: with no subtotal read, confirm falls back to
      // the PAYABLE and the landlord's arrears are split among the tenants.
      'subtotal-not-read-payable-charged':
        'This period’s own subtotal could not be read, so the tenants would be charged the full amount owed — arrears included. Enter the period’s amount by hand.'
    };
    // The override message states the disagreement AND what was done about it, so the
    // plainer «does not add up» row would be a strictly weaker duplicate of it.
    const codes = (parsed?.warnings || [])
      .map((w) => w?.code ?? w)
      .filter((c) => !(chargesStored(result) && CHARGE_SENTENCES.has(c)));
    const superseded = codes.includes('subtotal-label-overridden-by-breakdown-sum')
      ? new Set(['breakdown-does-not-sum-to-subtotal'])
      : new Set();
    // Two codes can map to the SAME sentence (the tier pair, the disagreement pair), and
    // printing it twice reads as two separate problems. De-duplicate on the message.
    return [
      ...new Set(
        codes
          .filter((c) => !superseded.has(c))
          .map((c) => byCode[c])
          .filter(Boolean)
      )
    ];
    // NOT useMemo. This sits below the parse-fail early return, so a hook here is called
    // CONDITIONALLY — on a batch mixing a failed and a successful parse React's hook order
    // changes between renders, which is the trap the comment above `formatNumber` already
    // describes. Mapping at most six codes needs no memo anyway.
  })();

  const outsideDates = billDatesReason(targetExpense, billTerm);

  // The bill belongs somewhere OTHER than the page we came from.
  const wrongBuilding =
    !!identifiedBuildingId &&
    !!openedFromBuilding?._id &&
    String(identifiedBuildingId) !== String(openedFromBuilding._id);

  // the charge switch and what it will do (rendered below, by which card it is)
  const chargeBox = expenseId ? (
    <div className="space-y-2 rounded-md border border-border bg-muted/30 p-3">
      <label
        htmlFor={`charge-${keyOf(result)}`}
        className="flex cursor-pointer items-center justify-between gap-3"
      >
        {/* «this month» was a lie: the charge posts to the BILL's term
            (parsed.proposedTerm), not the current month — a June bill charges
            June even in August. Name the month so the toggle cannot be
            misread, and fall back to the old wording only if the parse gave
            us no term to name. */}
        <span className="text-sm">
          {billTerm
            ? t('Charge tenants for {{month}}', {
                month: termMonthYearAccusative(billTerm, lang)
              })
            : t('Charge tenants this month')}
        </span>
        <Switch
          id={`charge-${keyOf(result)}`}
          checked={!!chargeFlags[keyOf(result)]}
          onCheckedChange={() => onToggleCharge(keyOf(result))}
        />
      </label>

      {chargeFlags[keyOf(result)] && targetExpense && (
        <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 border-t border-border pt-2 text-xs">
          <dt className="text-muted-foreground">{t('Split')}</dt>
          <dd className="min-w-0">
            <span className="font-medium">
              {ALLOCATION_METHOD_LABEL[targetExpense.allocationMethod]
                ? t(
                    ALLOCATION_METHOD_LABEL[
                      targetExpense.allocationMethod
                    ]
                  )
                : targetExpense.allocationMethod}
            </span>
            {targetExpense.allocationMethod === 'single_unit' &&
            singleUnitTargetLabel ? (
              <span className="text-muted-foreground">
                {' — '}
                {singleUnitTargetLabel}
              </span>
            ) : null}
          </dd>
          <dt className="text-muted-foreground">{t('Vacant')}</dt>
          <dd className="min-w-0 text-muted-foreground">
            {targetExpense.chargeOwnerWhenVacant
              ? t('A vacant apartment is charged to its owner')
              : t('A vacant apartment is not charged')}
          </dd>
        </dl>
      )}
    </div>
  ) : null;

  return (
    <div
      className="rounded-lg border border-border overflow-hidden"
      data-cy="billImportCard"
    >
      {/* ─ HEADER ────────────────────────────────────────────────────────────
          One line of identity: the file, then the provider and the month this
          bill will POST TO. The month used to be absent even though two of the
          warnings below argue about months, which made them unreadable. The
          expense-name badge that used to sit on the right is gone — it repeated
          what the target row already says, so «DEH», «ΔΕΗ» and «Έξοδο: DEH» all
          appeared within 40px of each other. */}
      <div className="flex items-start gap-3 border-b border-border bg-muted/20 px-4 py-3">
        <LuReceipt className="mt-0.5 size-5 shrink-0 text-primary" />
        <div className="min-w-0 flex-1">
          {/* CARD-ZOOM R2: a long name wraps, anywhere, and is shown whole; it never sets the card's
              width (a drawer sizes its card to its content: a 60-character name held it 555px wide on
              a 390px phone) */}
          <div
            className="bill-file-name truncate text-sm font-medium"
            title={result.filename}
          >
            {result.filename}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {providerLabel(parsed.provider) || parsed.provider}
            {billTerm ? (
              <>
                {' · '}
                {termMonthYearAccusative(billTerm, lang)}
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className="space-y-4 px-4 py-4">
        {/* ─ TARGET ────────────────────────────────────────────────────────
            WHERE the money lands, stated once. Per the landlord's rule a
            κοινόχρηστο is identified by its address and an apartment bill must
            also carry the flat's ΑΤΑΚ. */}
        {targetLabel && (
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm">
            <span className="text-muted-foreground">
              {identifiedShared
                ? t('Shared meter')
                : identifiedUnit
                  ? t('Apartment')
                  : t('Expense')}
            </span>
            <span className="font-medium">
              {match?.expenseName
                ? `${match.expenseName} · ${targetLabel}`
                : targetLabel}
              {/* The matched branch has no unitMatch (the server stops looking once an
                  expense hits), so without this a per-apartment bill named its building
                  and never its flat — the one fact the landlord is checking. */}
              {!identifiedUnit && singleUnitTargetLabel ? (
                <>
                  {' · '}
                  {/* Units in this realm can have no `name`, in which case the label
                      is the bare ΑΤΑΚ — an 11-digit number with nothing saying it is
                      an apartment. Prefix it when that is all we have. */}
                  {/^\d+$/.test(singleUnitTargetLabel)
                    ? `${t('Apartment')} ${singleUnitTargetLabel}`
                    : singleUnitTargetLabel}
                </>
              ) : null}
            </span>
            {identifiedShared?.label ? (
              <span className="text-xs text-muted-foreground">
                ({identifiedShared.label})
              </span>
            ) : null}
          </div>
        )}

        {/* ─ WARNINGS, ALL OF THEM, IN ONE PLACE ───────────────────────────
            These used to be three separate amber boxes with the QR, the field
            grid and the charge toggle interleaved between them, so the card read
            as a pile of alarms rather than one bill. Collected into a single
            block: same information, one location, ordered by how badly each one
            can cost money. The «replace» switch stays INSIDE its own row because
            it is the remedy for that specific warning. */}
        {(typing ||
          result.amountToType ||
          wrongBuilding ||
          outsideDates ||
          monthState.month.occupied ||
          monthState.month.copy ||
          hasArrears ||
          typedNote ||
          parserWarnings.length > 0 ||
          duplicate) && (
          <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 dark:border-amber-800 dark:bg-amber-950/30">
            {/* (also on its copy, which has no box: the amount was not read, as its bell card says) */}
            {(typing || result.amountToType) && (
              <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200" data-cy="amountNotRead">
                <LuAlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
                <span>{t('Not read: {{part}}.', { part: t('the amount') })}</span>
              </div>
            )}
            {typedNote && (
              <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
                <LuAlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
                <span>
                  {t(
                    'This bill carries {{arrears}} from an earlier period. Tenants are charged only this period’s {{current}}.',
                    {
                      arrears: formatNumber(typedNote.arrears),
                      current: formatNumber(typedNote.current)
                    }
                  )}
                </span>
              </div>
            )}
            {wrongBuilding && (
              <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
                <LuAlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
                <span>
                  {t(
                    'This bill belongs to {{building}}, not the building you are viewing ({{current}}). It will be recorded there.',
                    {
                      building: buildingLabel(identifiedBuilding),
                      current: buildingLabel(openedFromBuilding)
                    }
                  )}
                </span>
              </div>
            )}

            {/* ARREARS. The document states TWO figures and they differ, so ΠΛΗΡΩΤΕΟ
                carries a balance from an earlier period. Tenants are charged ΜΕΡΙΚΟ
                ΣΥΝΟΛΟ — but the card shows the payable one, so without this row the
                landlord had no way to know the two were not the same number. The
                parser has separated them since Slice 3; nothing said so out loud. */}
            {/* (CARD-Q R1: not on the card of a copy that charges the stored bill: its block says the charge) */}
            {hasArrears && !chargesStored(result) && (
              <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
                <LuAlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
                <span>
                  {t(
                    'This bill carries {{arrears}} from an earlier period. Tenants are charged only this period’s {{current}}.',
                    {
                      // The stated balance, not a subtraction: the two disagree exactly
                      // when the subtotal was ALSO overridden (printed 75,87 / payable
                      // 275,87 / lines 70,00 → the bill says 200,00, subtracting says
                      // 205,87). Printing an equation that does not add up is the defect
                      // the owner-statement PDF already taught this repo.
                      arrears: formatNumber(priorBalance),
                      current: formatNumber(arrearsCurrent)
                    }
                  )}
                </span>
              </div>
            )}

            {/* THE PARSER'S CROSS-CHECKS, last in the block. Ordered by how badly each
                row can cost money, and these are advisory: the amount MIGHT be a
                misread, whereas the rows above state something that will definitely
                happen. They are still here because this is the only lane where the
                operator can fix the figure before confirming. */}
            {parserWarnings.map((message) => (
              <div
                key={message}
                className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200"
              >
                <LuAlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
                {/* `current` is consumed only by the two messages that say the tenants'
                    share came from the itemised lines. Naming the figure is the point:
                    without it the card stated that a substitution had happened and left
                    the landlord unable to see WHAT was substituted — the fact present, the
                    number absent. Messages without the placeholder ignore it. */}
                <span>
                  {t(message, {
                    current: formatNumber(Number(parsed?.chargeableAmount))
                  })}
                </span>
              </div>
            ))}

            <BillDatesWarning expense={targetExpense} billTerm={billTerm} />

            {/* The same month already holds bills: this document is one of them (a
                copy, not confirmable), or the landlord chooses to add it or to replace
                the month's one bill — nothing is added silently. */}
            {(monthState.month.occupied || monthState.month.copy) && (
              <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
                <LuAlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
                <MonthChoice
                  state={monthState}
                  choice={choices[keyOf(result)]}
                  onChoose={(value) => onChoose(keyOf(result), value)}
                  idPrefix={`month-${keyOf(result)}`}
                />
              </div>
            )}

            {/* DIFFERENT term, same physical bill. Deliberately no replace
                button: replaceExisting upserts at THIS file's term and would
                leave the other month's bill untouched — a button that looks like
                it resolves the duplicate while silently creating a second one. */}
            {duplicate && existingAmount === undefined && (
              <div className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-200">
                <LuAlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
                <div>
                  <div>
                    {t('This bill appears to be already imported')}
                    {' — '}
                    {t('Already imported for {{month}}', {
                      month: termMonthYearAccusative(duplicate.term, lang)
                    })}
                    {' · '}
                    <NumberFormat value={duplicate.totalAmount} />
                  </div>
                  <div className="mt-0.5 text-amber-700/80 dark:text-amber-300/80">
                    {t(
                      'Check that month before confirming — deselect this file if it is a duplicate'
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* CARD-Q part 2: the STORED bill's figures, under the notices, above what was read of this file */}
        {stored ? <StoredFigures figures={stored} formatNumber={formatNumber} /> : null}

        {/* ─ WHAT WAS READ — one block with the bell's card (BillReadFields) ───── */}
        <BillReadFields
          parsed={parsed}
          filename={result.filename}
          amountOverride={noBox ? undefined : amountOverride}
          onAmountChange={(value) => onAmountChange(result._uid, value)}
          typing={typing}
          readOnlyAmount={noBox}
          cardAmount={stored ? stored.totalAmount : undefined}
        />

        {/* ─ ASSIGN (unmatched only) ───────────────────────────────────────── */}
        {!match && (
          <div className="space-y-3 rounded-md border border-border bg-muted/30 p-3">
            <div className="text-[0.6875rem] font-medium uppercase tracking-wide text-ink-muted">
              {t('Assign to')}
            </div>

            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">
                {t('Building')}
              </label>
              <Select
                value={buildingId || undefined}
                onValueChange={(val) => onAssignBuilding(keyOf(result), val)}
              >
                {/* CARD-ZOOM R5: a long building name on as many lines as it needs, as «Έξοδο» */}
                <SelectTrigger className="bill-select-wrap">
                  <SelectValue placeholder={t('Select a building')} />
                </SelectTrigger>
                <SelectContent>
                  {(buildings || []).map((b) => (
                    <SelectItem key={b._id} value={String(b._id)}>
                      {buildingLabels.get(String(b._id)) || buildingLabel(b)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {buildingId && (
              <div className="space-y-1">
                <label className="text-xs text-muted-foreground">
                  {t('Expense')}
                </label>
                <Select
                  // '' and never undefined: given undefined the Radix select keeps
                  // «Δημιουργία νέας δαπάνης» after its form was cancelled, and does not
                  // fire for it again (R5); '' shows the placeholder.
                  value={expenseId || ''}
                  onValueChange={(val) => {
                    if (val === '__new__') {
                      onCreateExpense(keyOf(result), selectedBuilding);
                    } else {
                      onAssignExpense(keyOf(result), val);
                    }
                  }}
                >
                  <SelectTrigger className={EXPENSE_SELECT.trigger}>
                    <SelectValue placeholder={t('Select an expense')} />
                  </SelectTrigger>
                  <SelectContent className={EXPENSE_SELECT.content}>
                    {expenseOptions.map((e) => (
                      <SelectItem
                        key={e._id}
                        value={String(e._id)}
                        className={EXPENSE_SELECT.item}
                      >
                        {expenseOptionLabel(e)}
                      </SelectItem>
                    ))}
                    <SelectItem value="__new__">
                      <span className="flex items-center gap-1.5 text-primary">
                        <LuPlusCircle className="size-3.5" />
                        {t('Create new expense')}
                      </span>
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
        )}

        {/* ─ CHARGE ────────────────────────────────────────────────────────
            The toggle authorises money, so it states what it will do. It does
            NOT re-offer the expense form's controls (the expense owns those, and
            two owners of one money rule is this area's recurring defect) and does
            NOT compute a per-unit split — that arithmetic lives in the server's
            allocation engine, and a second implementation would drift from it. */}
        {/* R11 (review of AMOUNT-G-2): no switch on a copy of a bill stored with a TYPED amount: its
            figures are the landlord's, never charged from a copy; the copy is not recorded (CARD-Q:
            but the copy of one that was not charged charges it with the figures it shows, below) */}
        {expenseId && !result.copyOfTyped && (
          chargeBox
        )}
        {/* CARD-Q part 2: the copy of a bill stored with a TYPED amount and not charged: its switch
            charges the stored bill with the figures shown above (the record action only with it on) */}
        {stored ? chargeBox : null}
      </div>
    </div>
  );
}

export default function BillImportDialog({ open, setOpen, building }) {
  const { t } = useTranslation('common');
  const queryClient = useQueryClient();
  const [state, setState] = useState('idle');
  const [files, setFiles] = useState([]);
  const [results, setResults] = useState([]);
  // The bills that were saved, once the window shows its result (state 'done').
  const [done, setDone] = useState([]);
  // CARD-Q R11: the owner's sentence of the last press is on screen (closed by the next press)
  const changedShown = useRef(false);
  // What the landlord chose for a bill whose month already holds bills: {_uid: 'add'|'replace'}
  const [choices, setChoices] = useState({});
  // O3: per-result edited amount (raw string as typed) overriding the parsed
  // total when the operator corrects an OCR misread. {_uid: '123,45'}
  const [amountOverrides, setAmountOverrides] = useState({});
  const handleAmountChange = useCallback((uid, raw) => {
    setAmountOverrides((prev) => ({ ...prev, [uid]: raw }));
  }, []);
  // AMOUNT-G-2: ΕΥΔΑΠ's «Προηγούμενες οφειλές» as typed on the card of a bill whose amount was not read
  const [priorOverrides, setPriorOverrides] = useState({});
  const handlePriorChange = useCallback((uid, raw) => {
    setPriorOverrides((prev) => ({ ...prev, [uid]: raw }));
  }, []);
  // What its typed boxes hold (utils/billExpensePrefill `typedBill`): null for every other card.
  const typedOf = useCallback(
    (r) =>
      r?.amountToType
        ? typedBill(r.parsed?.provider, amountOverrides[r._uid], priorOverrides[r._uid])
        : null,
    [amountOverrides, priorOverrides]
  );
  // Per-result «charge tenants this month» toggle: {_uid: boolean}
  const [chargeFlags, setChargeFlags] = useState({});
  // Per-result manual assignment for unmatched bills: {_uid: {buildingId, expenseId}}
  const [assignments, setAssignments] = useState({});
  // Inline "create expense" flow: which result triggered it + which building.
  const [createFor, setCreateFor] = useState(null); // {uid, building} | null

  // All realm buildings — a parsed bill may match a DIFFERENT building than the
  // one being viewed, and the no-match dropdown lists them all (§2.1c).
  const { data: buildings } = useQuery({
    queryKey: [QueryKeys.BUILDINGS],
    queryFn: fetchBuildings,
    enabled: open
  });

  useEffect(() => {
    if (!open) {
      setState('idle');
      setFiles([]);
      setResults([]);
      setDone([]);
      setChoices({});
      setChargeFlags({});
      setAssignments({});
      setAmountOverrides({});
      setPriorOverrides({});
      setCreateFor(null);
    }
  }, [open]);

  const handleClose = useCallback(() => {
    setOpen(false);
  }, [setOpen]);

  const handleParse = useCallback(async () => {
    if (files.length === 0) return;
    setState('loading');

    try {
      const data = await parseBillPdfs(files);
      // H4: stamp a stable per-result uid so state maps don't collide on filename.
      const rows = (data || []).map((r, i) => ({
        ...r,
        // AMOUNT-G-2: a bill read whole but for its amount is a card to record, its amount typed
        ...(r.amountToType && r.parsed ? { success: true } : {}),
        _uid: `${i}:${r.filename}`
      }));
      setResults(rows);
      // Pre-select the building for no-match bills whose αριθμός παροχής
      // identified an apartment — the landlord lands on the right building with
      // only the expense left to create/pick.
      const seededAssign = {};
      for (const r of rows) {
        // NOT gated on `r.success` (adversarial review): a FAILED row can also
        // carry a unitMatch now, and `createPrefill` reads that unitMatch
        // ungated to build a `single_unit` allocation. With seeding gated but the
        // prefill not, a failed row had NO pre-selected building — so picking any
        // other building shipped the identified building's propertyId into a
        // DIFFERENT building's expense: the unit picker rendered blank, zod passed
        // (it only checks the id is truthy), and the server 422'd as the generic
        // «Κάτι πήγε λάθος». Seeding both branches keeps the default and the
        // prefill talking about the same building.
        // Either identification pre-selects the building: a shared (κοινόχρηστος)
        // meter or a specific apartment's meter. They are mutually exclusive
        // server-side; shared wins here for the same reason it is tried first.
        const identified = r.sharedMeterMatch || r.unitMatch;
        if (!r.match && identified?.buildingId) {
          seededAssign[r._uid] = {
            buildingId: identified.buildingId,
            expenseId: ''
          };
        }
      }
      if (Object.keys(seededAssign).length) {
        setAssignments((prev) => ({ ...seededAssign, ...prev }));
      }
      setState('preview');
    } catch (error) {
      console.error('Bill parse error:', error);
      // Only a text the server marked as Greek is shown; any other has the words below.
      const status = error?.response?.status;
      toast.error(
        greekReasonOf(error, { statuses: [403, 413, 422, 429] }) ||
          (status === 413
            ? t('The files are too large — upload fewer at a time')
            : status === 504
              ? t('The upload timed out — try fewer files at a time')
              : t('Failed to parse bill PDFs'))
      );
      setState('idle');
    }
  }, [files, t]);

  const assignBuilding = useCallback((uid, buildingId) => {
    // changing the building clears any stale expense selection
    setAssignments((prev) => ({
      ...prev,
      [uid]: { buildingId, expenseId: '' }
    }));
  }, []);

  const assignExpense = useCallback((uid, expenseId) => {
    setAssignments((prev) => ({
      ...prev,
      [uid]: { ...(prev[uid] || {}), expenseId }
    }));
  }, []);

  const handleCreateExpense = useCallback((uid, selectedBuilding) => {
    setCreateFor({ uid, building: selectedBuilding });
  }, []);

  // The pre-filled synthetic expense (NO _id → add mode in ExpenseFormDialog).
  // The allocation three-way (shared → χιλιοστά, unit → single_unit, else equal)
  // and every reason each branch matters live in ONE place, shared with InboxBell:
  // utils/billExpensePrefill.js. It used to live only here, so the same bill routed
  // through the Telegram bell got a flat equal split and mis-billed every unit.
  const createPrefill = useMemo(() => {
    if (!createFor) return null;
    const result = results.find((r) => r._uid === createFor.uid);
    const parsed = result?.parsed;
    // Only use the identified unit when the expense is being created on the SAME
    // building that unit belongs to. The operator can pick any building in the
    // select, and a `single_unit` allocation pointing at another building's
    // propertyId fails the server's cross-building guard with an undiagnosable
    // generic toast (and renders a blank unit picker on the way there). Falling
    // back to an equal split is the honest default for the wrong building.
    const rawUnitMatch = result?.unitMatch;
    const unitMatch =
      rawUnitMatch &&
      String(rawUnitMatch.buildingId) === String(createFor.building?._id)
        ? rawUnitMatch
        : null;
    // A SHARED (κοινόχρηστος) meter match is the opposite case: the bill belongs
    // to the whole building, so it must NEVER become `single_unit` (which bills
    // 100% to one apartment — see 1_base.ts). Same building-scoping as above.
    const rawShared = result?.sharedMeterMatch;
    const sharedMatch =
      rawShared &&
      String(rawShared.buildingId) === String(createFor.building?._id)
        ? rawShared
        : null;
    // A FAILED parse has no `parsed`, but may carry `partial` (what the OCR did
    // read) and `detectedProvider`. Without this fallback the create-expense form
    // opened blank for exactly the files that need it most — the whole point of
    // the parse-fail surface is that the salvaged data is reusable.
    const partial = result?.success ? null : result?.partial;
    return buildExpensePrefill({
      building: createFor.building,
      provider: parsed?.provider || result?.detectedProvider || '',
      billingId: parsed?.billingId || partial?.billingId || '',
      sharedMatch,
      unitMatch
    });
  }, [createFor, results]);

  // After the new expense is created, the server returns the updated building.
  // Find the new expense (by billingId, else the last one) and auto-select it.
  const handleExpenseCreated = useCallback(
    (updatedBuilding) => {
      if (!createFor || !updatedBuilding) return;
      const parsed = results.find((r) => r._uid === createFor.uid)?.parsed;
      const expenses = updatedBuilding.expenses || [];
      const created =
        expenses.find(
          (e) =>
            parsed?.billingId &&
            e.billingId &&
            e.billingId.replace(/[\s\-.]/g, '') ===
              parsed.billingId.replace(/[\s\-.]/g, '')
        ) || expenses[expenses.length - 1];
      if (created) {
        setAssignments((prev) => ({
          ...prev,
          [createFor.uid]: {
            buildingId: String(updatedBuilding._id),
            expenseId: String(created._id)
          }
        }));
      }
      // refresh the buildings list so the dropdown shows the new expense
      queryClient.invalidateQueries({ queryKey: [QueryKeys.BUILDINGS] });
      setCreateFor(null);
    },
    [createFor, results, queryClient]
  );

  // A result is confirmable if it has an exact match OR a full manual assignment.
  const resolvedAssignment = useCallback(
    (result) => {
      if (result.match) {
        return {
          buildingId: result.match.buildingId,
          expenseId: result.match.expenseId
        };
      }
      const a = assignments[result._uid];
      return a?.buildingId && a?.expenseId ? a : null;
    },
    [assignments]
  );
  // …and its month allows it (TWOBILLS): not a copy, and a month that already holds a
  // bill only once the landlord chose to add or to replace.
  const earlier = useMemo(
    () => earlierInBatch(results, resolvedAssignment),
    [results, resolvedAssignment]
  );
  const monthAllows = useCallback(
    (result) =>
      cardState(result, choices[result._uid], {
        earlier: earlier.get(result._uid),
        charge: !!chargeFlags[result._uid]
      }).confirmable,
    [choices, earlier, chargeFlags]
  );
  // AMOUNT-G-2: a card whose amount is typed, that could be recorded, while a box holds no amount
  const waitsForAmount = useCallback(
    (r) =>
      !!r.amountToType &&
      !chargesStored(r) &&
      !typedOf(r).ready &&
      !!resolvedAssignment(r) &&
      monthAllows(r),
    [typedOf, resolvedAssignment, monthAllows]
  );

  const handleConfirm = useCallback(async () => {
    if (changedShown.current) {
      toast.dismiss(CHANGED_TOAST);
      changedShown.current = false;
    }
    const confirmable = results
      .filter((r) => r.success)
      // AMOUNT-G-2: a card whose amount is typed is recorded only with every box holding an amount
      .filter((r) => !r.amountToType || chargesStored(r) || typedOf(r).ready)
      .filter((r) => monthAllows(r))
      .map((r) => ({ r, a: resolvedAssignment(r) }))
      .filter(({ a }) => !!a);
    if (confirmable.length === 0 || results.some((r) => waitsForAmount(r))) return;

    // O3: resolve the effective amount (operator override → parsed) per bill
    // and refuse to confirm if any is non-positive, so an OCR misread the user
    // failed to correct can't silently reach the ledger.
    const effectiveAmount = (r) => {
      // CARD-Q part 2: the figures the card shows (the api charges the stored bill's own)
      if (chargesStored(r)) return r.storedFigures.totalAmount;
      if (r.amountToType) return typedOf(r).totalAmount;
      const raw = amountOverrides[r._uid];
      if (raw !== undefined && String(raw).trim() !== '') {
        return parseGreekMoney(raw);
      }
      return Number(r.parsed.totalAmount);
    };
    const badAmount = confirmable.find(({ r }) => {
      const v = effectiveAmount(r);
      return (
        !Number.isFinite(v) ||
        v <= 0.005 ||
        // a total not above the previous balance the read kept apart
        (!r.amountToType && !chargesStored(r) && chargeableOf(amountOverrides[r._uid], r.parsed).refused)
      );
    });
    if (badAmount) {
      toast.error(
        t('Please enter a valid amount for {{name}}', {
          name: badAmount.r.filename || badAmount.r.parsed?.billingId || ''
        })
      );
      return;
    }

    setState('confirming');

    try {
      const billsToConfirm = confirmable.map(({ r, a }) => {
        const b = buildings?.find(
          (bld) => String(bld._id) === String(a.buildingId)
        );
        const expenseName =
          r.match?.expenseName ||
          (b?.expenses || []).find((e) => String(e._id) === String(a.expenseId))
            ?.name ||
          r.parsed.provider;
        return {
          buildingId: a.buildingId,
          expenseId: a.expenseId,
          provider: r.parsed.provider,
          billingId: r.parsed.billingId,
          totalAmount: effectiveAmount(r),
          // What tenants may be charged, when the document states it apart from what is
          // OWED: the read one while «Ποσό» is the amount read; once it is corrected, on a
          // bill with a previous balance the typed amount minus that balance (D2), otherwise
          // nothing (the typed figure is divided). The card's note says the same figure.
          chargeableAmount: chargeableOf(amountOverrides[r._uid], r.parsed)
            .chargeableAmount,
          // AMOUNT-G-2: a typed card's own (ΕΥΔΑΠ: «Ποσό» less «Προηγούμενες οφειλές»; ΔΕΗ: none)
          ...(r.amountToType
            ? { chargeableAmount: typedOf(r).chargeableAmount }
            : {}),
          ...(chargesStored(r) ? { chargeableAmount: r.storedFigures.chargeableAmount } : {}),
          // CARD-Q R2: the stored bill's offer this card shows, sent back unchanged: the api charges THAT
          // bill, with its own figures, only while it is still as shown
          ...(chargesStored(r) ? { storedFigures: r.storedFigures } : {}),
          periodStart: r.parsed.periodStart,
          periodEnd: r.parsed.periodEnd,
          issueDate: r.parsed.issueDate,
          dueDate: r.parsed.dueDate,
          term: r.parsed.proposedTerm,
          rfCode: r.parsed.rfCode,
          paymentCode: r.parsed.paymentCode,
          irisCodeBase64: r.parsed.irisCodeBase64,
          paymentCodeKind: r.parsed.paymentCodeKind,
          // Slice 6 — carry the raw OCR text to persist on the Bill for later
          // απόδειξη matching (the server rebuilds the match bag from it).
          ocrText: r.parsed.ocrText,
          onOccupied: cardState(r, choices[r._uid], { earlier: earlier.get(r._uid) })
            .onOccupied,
          // T2: the identity of the document as the parse READ it
          identityKey: r.identityKey,
          // AMOUNT-G-2 (F-a): its amount was typed: the copy check also looks without the total
          ...(r.amountToType ? { amountTyped: true } : {}),
          chargeThisMonth: !!chargeFlags[r._uid],
          expenseName
        };
      });

      const savedBills = await confirmBills(billsToConfirm);

      // Slice 5: archive each saved bill's SOURCE file to B2. The source can't
      // ride the JSON /confirm (100kb cap), so we re-send it per bill now that
      // we have the bill _id — and only for bills that actually saved (no
      // orphaned uploads). Index-aligned: savedBills[k] ↔ confirmable[k].
      // Best-effort: a failed archive never blocks the import outcome, but it
      // must NOT fail silently — log it and count so the user can be told the
      // source PDF wasn't stored (the bill itself saved fine).
      const archiveResults = await Promise.all(
        (Array.isArray(savedBills) ? savedBills : []).map((row, k) => {
          if (!sendsSource(row)) return null;
          const uid = confirmable[k]?.r?._uid;
          const idx = uid ? Number(String(uid).split(':')[0]) : NaN;
          const file = Number.isInteger(idx) ? files[idx] : undefined;
          if (!file) return null;
          return attachBillSource(row._id, file)
            .then(() => true)
            .catch((err) => {
              console.error(
                `attachBillSource failed for bill ${row._id}:`,
                err
              );
              return false;
            });
        })
      );
      const archiveFailures = archiveResults.filter((x) => x === false).length;

      queryClient.invalidateQueries({ queryKey: [QueryKeys.BILLS] });
      queryClient.invalidateQueries({
        queryKey: [QueryKeys.BUILDINGS, building?._id]
      });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.BUILDINGS] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.DASHBOARD] });
      // M3: any bill that also CHARGED tenants went through the same
      // saveMonthlyStatement write as BuildingExpensePanel — mirror its full
      // invalidation set so rent/owner/breakdown surfaces don't show stale
      // figures until a manual refetch.
      const anyCharged = billsToConfirm.some((b) => b.chargeThisMonth);
      if (anyCharged) {
        queryClient.invalidateQueries({ queryKey: [QueryKeys.RENTS] });
        queryClient.invalidateQueries({ queryKey: [QueryKeys.TENANTS] });
        queryClient.invalidateQueries({ queryKey: [QueryKeys.OWNERS] });
        queryClient.invalidateQueries({ queryKey: [QueryKeys.ACCOUNTING] });
        queryClient.invalidateQueries({ queryKey: ['expense-breakdown'] });
      }
      const rows = Array.isArray(savedBills) ? savedBills : [];
      // The batch is non-atomic: the server returns an index-aligned row per
      // bill, flagging per-bill save failures (saveFailed) and per-bill charge
      // failures (chargeError) rather than aborting. Report the real outcome.
      // BILLUNDO B: a charge taken back changes the rents as a charge does
      if (!anyCharged && rows.some((b) => b && b.chargeTakenBack)) {
        queryClient.invalidateQueries({ queryKey: [QueryKeys.RENTS] });
        queryClient.invalidateQueries({ queryKey: [QueryKeys.TENANTS] });
        queryClient.invalidateQueries({ queryKey: [QueryKeys.OWNERS] });
        queryClient.invalidateQueries({ queryKey: [QueryKeys.ACCOUNTING] });
        queryClient.invalidateQueries({ queryKey: ['expense-breakdown'] });
      }
      // CARD-Q R2: a card whose stored bill is no longer as it showed it: nothing was recorded; no
      // sentence (none in the app says that a card is out of date): the card is drawn again, below
      const outdated = rows
        .map((row, k) => (row && row.saveFailed && row.outdated === true ? confirmable[k]?.r : null))
        .filter(Boolean);
      const saveFailures = rows.filter((b) => b && b.saveFailed && b.outdated !== true);
      // H2: a bill can be SAVED yet fail to charge (bridge error).
      const chargeFailures = rows.filter((b) => b && b.chargeError);
      const savedOk = rows.filter((b) => b && !b.saveFailed).length;

      if (outdated.length > 0 && saveFailures.length === 0 && chargeFailures.length === 0 && savedOk === 0) {
        // (only out-of-date cards: nothing to say)
      } else if (saveFailures.length > 0) {
        // Some bills could not be saved (e.g. duplicate for the period).
        toast.warning(
          t(
            '{{saved}} of {{total}} bills saved. {{failed}} could not be saved (already exist or invalid).',
            {
              saved: savedOk,
              total: rows.length - outdated.length,
              failed: saveFailures.length
            }
          )
        );
        // Why, when the server marked its reason as written in Greek: one line per
        // distinct reason. Any other (a database sentence) stays
        // out, the count above covers them.
        new Set(
          saveFailures.map((row) => markedText(row)).filter(Boolean)
        ).forEach((reason) => toast.error(reason));
      } else if (chargeFailures.length > 0) {
        toast.warning(
          rows.length === 1
            ? t(
                'The bill was recorded, but it was not charged to the tenants. Charge it from the building’s Monthly entry.'
              )
            : t(
                'The bills were recorded, but {{count}} were not charged to the tenants. Charge them from the building’s Monthly entry.',
                { count: chargeFailures.length }
              )
        );
      } else {
        toast.success(
          t('{{count}} bill(s) imported successfully', {
            count: savedOk || billsToConfirm.length
          })
        );
      }
      // The bills saved regardless, but if the source PDF archive failed for
      // some, tell the user (the file just isn't stored in the document
      // archive — they can re-attach it later).
      if (archiveFailures > 0) {
        toast.warning(
          t('{{count}} source files could not be archived.', {
            count: archiveFailures
          })
        );
      }
      // When tenants were charged the window stays open on the result: where each
      // tenant's share went, as the server read it back from the rents. It used to
      // close on «εισήχθη με επιτυχία» whatever had become of the shares — a bill
      // for a month that was closed for a tenant reached no rent and nothing said so.
      // Index-aligned: rows[k] ↔ billsToConfirm[k] ↔ confirmable[k].
      const finished = rows
        .map((row, k) => ({ row, sent: billsToConfirm[k], from: confirmable[k] }))
        .filter(({ row, sent, from }) => row && !row.saveFailed && sent && from)
        .map(({ row, sent, from }) => ({
          uid: from.r._uid,
          filename: from.r.filename,
          provider: sent.provider,
          term: row.term ?? sent.term,
          amount: row.totalAmount ?? sent.totalAmount,
          buildingId: sent.buildingId,
          expenseId: sent.expenseId,
          expenseName: sent.expenseName,
          chargeRequested: !!row.chargeRequested,
          chargeError: row.chargeError || null,
          // U1: charged, and the statement's own error after saving
          statementError: row.statementError,
          statementErrorEl: row.statementErrorEl === true,
          chargeOutcome: Array.isArray(row.chargeOutcome)
            ? row.chargeOutcome
            : [],
          // the month's sum for the expense and the number of bills in it (TWOBILLS)
          monthSum: row.monthSum,
          monthBills: row.monthBills,
          monthStored: row.monthStored,
          // BILLUNDO H: a replace with the charge off took the old bill's charge back
          chargeTakenBack: row.chargeTakenBack === true,
          keptOnRents: Array.isArray(row.keptOnRents) ? row.keptOnRents : []
        }));
      const charged = finished.some((b) => b.chargeRequested || b.chargeTakenBack);
      // CARD-Q R2, R7: the out-of-date cards asked again (the parse of their files), the window open on
      // them as they now are, each with its switch as on a fresh card; the cards recorded leave them,
      // their results shown as without them (R7 b). From the server's answer on, an out-of-date card
      // shows nothing of its offer: until it is read again, and if it cannot be, it is the card of a
      // file that could not be read, not confirmable (R7 a).
      if (outdated.length > 0) {
        // (R14: every bill the press recorded, charged or not, as the result screen draws them)
        setDone(atTheEnd(finished));
        const recorded = new Set(
          rows.map((row, k) => (row && !row.saveFailed ? confirmable[k]?.r?._uid : null)).filter(Boolean)
        );
        const unread = (r) => ({ _uid: r._uid, filename: r.filename, success: false, match: r.match });
        const asNow = (fresh) =>
          setResults((prev) => prev.filter((r) => !recorded.has(r._uid)).map((r) => fresh.get(r._uid) || r));
        asNow(new Map(outdated.map((r) => [r._uid, unread(r)])));
        setChargeFlags((prev) => {
          const next = { ...prev };
          for (const r of outdated) delete next[r._uid];
          return next;
        });
        const fileOf = (r) => files[Number(String(r._uid).split(':')[0])];
        let again = [];
        try {
          again = (await parseBillPdfs(outdated.map(fileOf))) || [];
        } catch (err) {
          console.error('Bill parse error:', err);
          toast.error(greekReasonOf(err, { statuses: [403, 413, 422, 429] }) || t('Failed to parse bill PDFs'));
        }
        const asRead = new Map(
          outdated.map((r, j) => [
            r._uid,
            again[j]
              ? { ...again[j], ...(again[j].amountToType && again[j].parsed ? { success: true } : {}), _uid: r._uid }
              : unread(r)
          ])
        );
        asNow(asRead);
        // the owner's sentence (29/12/2026), once a press, where a refused confirm says why; R11: only
        // when a card WAS read again (the request answered and that file read): a card whose own
        // reading failed is the card of a file that could not be read, its failure sentence alone
        const readAgain = outdated.some((r) => asRead.get(r._uid).success === true);
        if (readAgain) {
          toast.error(t('The bill changed in the meantime. Check the card and try again.'), { id: CHANGED_TOAST });
          changedShown.current = true;
        }
        setState('preview');
        return;
      }
      if (charged) {
        // T4a: every card of one expense and month says what stands at the end
        setDone(atTheEnd(finished));
        setState('done');
      } else {
        handleClose();
      }
    } catch (error) {
      console.error('Bill confirm error:', error);
      toast.error(
        greekReasonOf(error, { statuses: [403] }) || t('Failed to save bills')
      );
      setState('preview');
    }
  }, [
    results,
    files,
    resolvedAssignment,
    monthAllows,
    earlier,
    choices,
    chargeFlags,
    // Was MISSING: effectiveAmount() reads amountOverrides, so without it the
    // memoised callback closed over the pre-edit map and a corrected OCR amount
    // was silently discarded — the misread figure was saved and bridged into
    // every tenant's rent, while the input kept showing the correction and the
    // toast reported success. This defeated the whole point of the editable
    // amount field. (assignments is reached via resolvedAssignment, which
    // already depends on it.)
    amountOverrides,
    typedOf,
    waitsForAmount,
    buildings,
    building,
    handleClose,
    queryClient,
    t
  ]);

  const handleChoose = useCallback((uid, value) => {
    setChoices((prev) => ({ ...prev, [uid]: value }));
  }, []);

  const handleToggleCharge = useCallback((uid) => {
    setChargeFlags((prev) => ({
      ...prev,
      [uid]: !prev[uid]
    }));
  }, []);

  const confirmableCount = results.filter(
    (r) =>
      r.success &&
      (!r.amountToType || chargesStored(r) || typedOf(r).ready) &&
      !!resolvedAssignment(r) &&
      monthAllows(r)
  ).length;
  // AMOUNT-G-2: the cards that wait for their amount to be typed: the record action shows,
  // unavailable, until each of them holds one (one that could not be recorded anyway, unassigned or
  // a copy, does not hold the others back, as an unassigned card does not)
  const waitingCount = results.filter((r) => waitsForAmount(r)).length;
  const failedCount = results.filter((r) => !r.success).length;
  const unassignedCount = results.filter(
    (r) => r.success && !resolvedAssignment(r)
  ).length;
  const isLoading = state === 'loading' || state === 'confirming';

  // Elapsed seconds while parsing. Reset on each run; the interval is cleared on
  // unmount and whenever the state leaves 'loading', so it cannot outlive the
  // dialog or keep ticking behind a closed one.
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  useEffect(() => {
    if (state !== 'loading') {
      setElapsedSeconds(0);
      return undefined;
    }
    const startedAt = Date.now();
    const id = setInterval(
      () => setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1000)),
      1000
    );
    return () => clearInterval(id);
  }, [state]);

  // what a press recorded (the result screen), also when it left cards (CARD-Q R7 b: an out-of-date
  // card asked again); R12: drawn FIRST, above the cards that remain
  const recordedResults =
    (state === 'done' || state === 'preview') && done.length > 0 && (
      <div
        className="space-y-4 max-h-[60vh] overflow-y-auto"
        data-cy="billImportResult"
      >
        <div className="flex gap-2 flex-wrap">
          <Badge variant="default" className="gap-1">
            <LuCheckCircle className="size-3" />
            {t('{{count}} recorded', { count: done.length })}
          </Badge>
        </div>
        {done.map((bill) => (
          <ImportedBillCard
            key={bill.uid}
            bill={bill}
            building={(buildings || []).find(
              (b) => String(b._id) === String(bill.buildingId)
            )}
          />
        ))}
      </div>
    );
  // the cards of the window before a press, or those a press left
  const cardsLeft =
    state === 'preview' && results.length > 0 && (
      <div className="space-y-4 max-h-[60vh] overflow-y-auto">
        <div className="flex gap-2 flex-wrap">
          {confirmableCount > 0 && (
            <Badge variant="default" className="gap-1">
              <LuCheckCircle className="size-3" />
              {t('{{count}} ready', { count: confirmableCount })}
            </Badge>
          )}
          {unassignedCount > 0 && (
            <Badge variant="secondary" className="gap-1">
              <LuAlertTriangle className="size-3" />
              {t('{{count}} need assignment', { count: unassignedCount })}
            </Badge>
          )}
          {failedCount > 0 && (
            <Badge variant="destructive" className="gap-1">
              <LuFileWarning className="size-3" />
              {/* Greek needs the VERB to agree with the count: «1
                  απέτυχε» but «2 απέτυχαν». The bare `t('failed')` key
                  is an adjective/verb fragment shared with other
                  surfaces, and rendering "2 απέτυχε" is a visible
                  grammar error on the screen the landlord reads. */}
              {t('{{count}} failed', { count: failedCount })}
            </Badge>
          )}
        </div>

        {results.map((result) => (
          <ResultCard
            key={result._uid}
            result={result}
            buildings={buildings}
            openedFromBuilding={building}
            assignment={assignments[result._uid]}
            onAssignBuilding={assignBuilding}
            onAssignExpense={assignExpense}
            onCreateExpense={handleCreateExpense}
            onChoose={handleChoose}
            choices={choices}
            earlier={earlier.get(result._uid)}
            chargeFlags={chargeFlags}
            onToggleCharge={handleToggleCharge}
            amountOverride={amountOverrides[result._uid]}
            onAmountChange={handleAmountChange}
            typing={
              // (part 3: a copy holds no box)
              result.amountToType && result.copy !== true
                ? (() => {
                    const typed = typedOf(result);
                    return {
                      prior: result.parsed?.provider === 'eydap',
                      priorValue: priorOverrides[result._uid],
                      onPriorChange: (v) => handlePriorChange(result._uid, v),
                      refused: typed.refused,
                      message: typed.refused
                        ? t('Please enter a valid amount for {{name}}', {
                            name: result.match?.expenseName || result.filename
                          })
                        : null
                    };
                  })()
                : null
            }
            typedArrears={
              result.amountToType && typedOf(result).ready && typedOf(result).prior > 0
                ? {
                    arrears: typedOf(result).prior,
                    current: typedOf(result).chargeableAmount
                  }
                : null
            }
          />
        ))}
      </div>
    );

  return (
    <>
      <ResponsiveDialog
        open={!!open}
        setOpen={setOpen}
        isLoading={isLoading}
        /* The shared default is `max-w-lg` (512px). MEASURED as the root cause of
           this card's proportions: at 512px a QR big enough to actually scan takes
           ~43% of the row, so every value was squeezed into the remainder — the
           παροχή broke mid-number, the period split across three lines, and both the
           amount input and the RF code were clipped off the right edge. Widened for
           this dialog only; the mobile drawer branch is unaffected.
           `bill-import-window` (R15): the window, the container whose width says whether a card to
           type has room for its payment code beside its boxes (styles/globals.css) */
        className="bill-import-window sm:max-w-3xl"
        renderHeader={() => t('Import Bills')}
        renderContent={() => (
          <div className="pt-4 space-y-4">
            {(state === 'idle' || state === 'loading') && (
              <FileDropZone
                multiple
                accept=".pdf,.jpg,.jpeg,.png,.webp"
                files={files}
                onFilesChange={setFiles}
                disabled={isLoading}
                dropLabel={t('Drop PDF or photos here or click to browse')}
                description={t(
                  'Up to 5 files at a time — PDF, JPG, PNG or WEBP. Max 15MB per file, 45MB in total.'
                )}
              />
            )}

            {/* OCR is SLOW and the wait is otherwise unexplained: measured
                ~51s for a single scanned A4 page on the NAS (weak CPU; WASM
                threading verified working — 3 threads pinned at 100%). Without
                this the operator sees a spinner for minutes on a 7-file batch
                and reasonably concludes the app has hung. The count is real; a
                per-file bar is not possible because the batch is ONE request
                that returns all results together. */}
            {state === 'loading' && files.length > 0 && (
              <div className="rounded-md border border-border bg-muted/30 p-3 text-sm">
                <div className="flex items-baseline justify-between gap-2">
                  <div className="font-medium">
                    {t('Reading {{count}} file(s)…', { count: files.length })}
                  </div>
                  {/* A LIVE counter, not just a sentence. The measured wait is
                      ~50s for one page, and a static "about a minute" cannot tell
                      the landlord whether the request is still alive at second 45
                      — which is exactly when they start wondering if it hung. */}
                  <div className="font-mono text-xs text-muted-foreground tabular-nums">
                    {elapsedSeconds}s
                  </div>
                </div>
                <div className="text-xs text-muted-foreground mt-1">
                  {t(
                    'Text recognition takes about a minute per file. Do not close this window.'
                  )}
                </div>
              </div>
            )}

            {recordedResults}
            {cardsLeft}
          </div>
        )}
        renderFooter={() =>
          state === 'done' ? (
            <Button onClick={handleClose} data-cy="closeBillImport">
              {t('Close')}
            </Button>
          ) : (
            <>
              <Button variant="outline" onClick={handleClose}>
                {t('Cancel')}
              </Button>
              {state === 'idle' && files.length > 0 && (
                <Button onClick={handleParse} data-cy="parseBills">
                  {t('Continue')}
                </Button>
              )}
              {state === 'preview' && (confirmableCount > 0 || waitingCount > 0) && (
                <Button
                  onClick={handleConfirm}
                  data-cy="confirmBills"
                  disabled={confirmableCount === 0 || waitingCount > 0}
                >
                  {t('Confirm Import')}
                  {confirmableCount > 0 ? ` (${confirmableCount})` : ''}
                </Button>
              )}
            </>
          )
        }
      />

      {/* Inline create-expense: the SAME ExpenseFormDialog, pre-filled, add mode. */}
      {createFor && (
        <ExpenseFormDialog
          open={!!createFor}
          setOpen={(v) => {
            if (!v) setCreateFor(null);
          }}
          expense={createPrefill}
          building={createFor.building}
          onCreated={handleExpenseCreated}
        />
      )}
    </>
  );
}
