import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../ui/select';
import { Button } from '../ui/button';
import { Collapse } from '../ui/collapse';
import { DatePickerInput } from '../ui/date-picker-input';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Textarea } from '../ui/textarea';
import { formatMoneyBox, readAmountBox } from '../../utils/numberformat';
import { useContext, useState } from 'react';
import moment from 'moment';
import { StoreContext } from '../../store';

// A money box of the tile shows its stored number as formatMoneyBox writes it; while its text is
// still that one the box is UNTOUCHED and gives back the stored number itself (a legacy figure
// of three decimals, a float's tail: «12,345» would be refused, «100,10000000000001» read
// otherwise). Typed, it is read as «Ποσό» of a new payment is (readAmountBox).
const shownOf = (locale, n) =>
  typeof n === 'number' && Number.isFinite(n)
    ? { text: formatMoneyBox(locale, n), n }
    : null;
const boxNumber = (text, shown) =>
  shown && text === shown.text ? shown.n : readAmountBox(text);
// A text that is not an amount: the browser's number box never let one exist.
const refused = (text, shown) => Number.isNaN(boxNumber(text, shown));

/**
 * Wave-26 round-3f: inline edit form for an already-saved payment.
 * Lives inside the locked tile when the user clicks ✏️. Changes are
 * staged in component state and committed to `savedPayments` only when
 * the user clicks Apply edit. The user still has to press Εκτέλεση on
 * the outer dialog to actually persist the change to the server.
 *
 * Extracted from PaymentTabs.js in round-3o.
 */
export default function SavedPaymentEditForm({
  initial,
  paymentTypes,
  onCancel,
  onSave,
  t
}) {
  const store = useContext(StoreContext);
  const locale = store?.organization?.selected?.locale;
  // what each money box showed when the tile was opened (null: it opened empty)
  const [shown] = useState(() => ({
    amount: shownOf(locale, initial.amount),
    promo: Number(initial.promo) > 0 ? shownOf(locale, initial.promo) : null,
    extracharge:
      Number(initial.extracharge) > 0
        ? shownOf(locale, initial.extracharge)
        : null
  }));
  const [amount, setAmount] = useState(
    shown.amount ? shown.amount.text : String(initial.amount ?? '')
  );
  // initial.date is the persisted DD/MM/YYYY format; convert to ISO
  // for the DatePickerInput's internal storage (YYYY-MM-DD).
  const isoFromInitial = initial.date
    ? moment(initial.date, 'DD/MM/YYYY', true).isValid()
      ? moment(initial.date, 'DD/MM/YYYY').format('YYYY-MM-DD')
      : ''
    : '';
  const [date, setDate] = useState(isoFromInitial);
  const [type, setType] = useState(initial.type || 'transfer');
  const [reference, setReference] = useState(initial.reference || '');
  // Wave-26 round-3q: per-payment note / discount / extra-charge are
  // editable here too. Without these the saved-tile edit flow used to
  // SILENTLY WIPE any attached promo/extracharge that the user had
  // recorded on the original draft.
  const [description, setDescription] = useState(initial.description || '');
  const [promo, setPromo] = useState(shown.promo ? shown.promo.text : '');
  const [notepromo, setNotepromo] = useState(initial.notepromo || '');
  const [extracharge, setExtracharge] = useState(
    shown.extracharge ? shown.extracharge.text : ''
  );
  const [noteextracharge, setNoteextracharge] = useState(
    initial.noteextracharge || ''
  );
  // Collapsibles default open when the corresponding field already has a
  // value, so the user immediately sees what was attached.
  const [noteOpen, setNoteOpen] = useState(!!initial.description);
  const [discountOpen, setDiscountOpen] = useState(
    Number(initial.promo) > 0
  );
  const [extraOpen, setExtraOpen] = useState(
    Number(initial.extracharge) > 0
  );

  const amountRefused = refused(amount, shown.amount);
  const promoRefused = refused(promo, shown.promo);
  const extraRefused = refused(extracharge, shown.extracharge);
  const canSave =
    boxNumber(amount, shown.amount) > 0 &&
    !promoRefused &&
    !extraRefused &&
    !!date &&
    moment(date, 'YYYY-MM-DD', true).isValid();

  // A legacy stored type ('levy' — dropped from the dropdown but still in the
  // zod enum and PAYMENT_TYPES so old records re-save) has no matching
  // SelectItem, and Radix renders an EMPTY trigger for a value it can't find:
  // the read-only tile above said «Εισφορά» while the control showed nothing.
  // Append the current type as a disabled option so the trigger renders its
  // label. Disabled because it must not become a NEW choice — it is only here
  // to describe what is already stored.
  const typeItems = paymentTypes.itemList.some((pt) => pt.value === type)
    ? paymentTypes.itemList
    : [
        ...paymentTypes.itemList,
        {
          id: `legacy-${type}`,
          value: type,
          label: t(type ? type[0].toUpperCase() + type.slice(1) : 'Type'),
          disabled: true
        }
      ];

  return (
    <div>
      <div className="text-sm text-amber-700 mb-2">
        {t(
          'Editing a recorded payment. Your changes are not saved until you press Record on the dialog.'
        )}
      </div>
      <div className="grid gap-2 items-end grid-cols-1 md:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-1">
          <Label>{t('Date')}</Label>
          <DatePickerInput
            value={date ? moment(date, 'YYYY-MM-DD').format('DD/MM/YYYY') : ''}
            onChange={(d) => {
              const iso = d
                ? moment(d, 'DD/MM/YYYY').format('YYYY-MM-DD')
                : '';
              setDate(iso);
            }}
            paymentContext
          />
        </div>
        <div className="space-y-1">
          <Label>{t('Type')}</Label>
          <Select value={type} onValueChange={setType}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {typeItems.map((pt) => (
                <SelectItem
                  key={pt.id}
                  value={pt.value}
                  disabled={pt.disabled}
                  className={pt.disabled ? 'italic text-ink-muted' : undefined}
                >
                  {pt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {type !== 'cash' && (
          <div className="space-y-1">
            <Label>
              {type === 'cheque'
                ? t('Cheque no.')
                : type === 'transfer'
                  ? t('IBAN or transaction id')
                  : t('Reference')}
            </Label>
            <Input
              value={reference}
              onChange={(e) => setReference(e.target.value)}
            />
          </div>
        )}
        <div className="space-y-1">
          <Label>{t('Amount')}</Label>
          <Input
            type="text"
            inputMode="decimal"
            value={amount}
            aria-invalid={amountRefused || undefined}
            onChange={(e) => setAmount(e.target.value)}
          />
          {amountRefused && (
            <p className="text-sm text-destructive">{t('Invalid format')}</p>
          )}
        </div>
      </div>

      {/* Per-payment note / discount / extra-charge — collapsibles default
          open when the value already exists, closed otherwise. */}
      <div className="mt-3 space-y-2">
        <Collapse title={t('Note')} open={noteOpen} onOpenChange={setNoteOpen}>
          <div className="space-y-1">
            <Label>{t('Note (only visible to landlord)')}</Label>
            <Textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </Collapse>
        <Collapse
          title={t('Discount')}
          open={discountOpen}
          // it does not close while its box holds a refused text: its sentence stays seen
          onOpenChange={(o) => setDiscountOpen(o || promoRefused)}
        >
          <div className="space-y-2">
            <div className="space-y-1">
              <Label>{t('Amount')}</Label>
              <Input
                type="text"
                inputMode="decimal"
                value={promo}
                aria-invalid={promoRefused || undefined}
                onChange={(e) => setPromo(e.target.value)}
              />
              {promoRefused && (
                <p className="text-sm text-destructive">
                  {t('Invalid format')}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <Label>{t('Description (visible to tenant)')}</Label>
              <Textarea
                value={notepromo}
                onChange={(e) => setNotepromo(e.target.value)}
              />
            </div>
          </div>
        </Collapse>
        <Collapse
          title={t('Additional cost')}
          open={extraOpen}
          onOpenChange={(o) => setExtraOpen(o || extraRefused)}
        >
          <div className="space-y-2">
            <div className="space-y-1">
              <Label>{t('Amount')}</Label>
              <Input
                type="text"
                inputMode="decimal"
                value={extracharge}
                aria-invalid={extraRefused || undefined}
                onChange={(e) => setExtracharge(e.target.value)}
              />
              {extraRefused && (
                <p className="text-sm text-destructive">
                  {t('Invalid format')}
                </p>
              )}
            </div>
            <div className="space-y-1">
              <Label>{t('Description (visible to tenant)')}</Label>
              <Textarea
                value={noteextracharge}
                onChange={(e) => setNoteextracharge(e.target.value)}
              />
            </div>
          </div>
        </Collapse>
      </div>

      <div className="flex justify-end gap-2 mt-3">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          {t('Cancel')}
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!canSave}
          onClick={() => {
            // B1: preserve the original allocation across edits. The
            // form only edits scalar fields (amount, date, type,
            // reference, note/promo/extracharge); the user's choice
            // of which line(s) the payment pays must NOT be silently
            // wiped on edit. Without this passthrough, savedPayments
            // loses .allocation, the submit path sends no allocation,
            // and the server auto-spreads the edited amount across
            // whatever's oldest-unpaid — drifting the saved tile away
            // from what the user originally selected.
            //
            // The amount unchanged: the allocation goes back as stored.
            // Changed: its lines keep their category/lineKey and are
            // scaled to the new amount (below).
            const newAmount = boxNumber(amount, shown.amount);
            const orig = Array.isArray(initial?.allocation)
              ? initial.allocation
              : [];
            // A changed amount: a single entry takes the whole of it (the
            // server refuses an allocation whose total exceeds the payment).
            //
            // Audit B1 follow-up: same applies for MULTI-entry splits.
            // Without scaling, reducing a 200€ split to 100€ left the
            // 200€-summing allocation in place, and rentmanager.ts:901
            // rejected the PATCH with `allocation total 200.00 exceeds
            // payment amount 100.00` (HTTP 422) — locking the user out
            // of editing any split payment downward. We scale every
            // entry by newAmount/oldAmount, round each to 2dp, then
            // absorb the rounding remainder into the largest entry so
            // sum(allocation) === newAmount exactly.
            let allocation;
            // the amount untouched: the allocation as stored (no rescaling, no rounding)
            if (orig.length > 0 && newAmount === initial.amount) {
              allocation = orig;
            } else if (orig.length === 1 && newAmount > 0) {
              allocation = [{ ...orig[0], amount: newAmount }];
            } else if (orig.length > 1 && newAmount > 0) {
              const oldSum = orig.reduce(
                (s, e) => s + (Number(e?.amount) || 0),
                0
              );
              if (oldSum > 0) {
                const ratio = newAmount / oldSum;
                const scaled = orig.map((e) => ({
                  ...e,
                  amount: Math.round((Number(e?.amount) || 0) * ratio * 100) / 100
                }));
                const scaledSum = scaled.reduce((s, e) => s + e.amount, 0);
                const remainder = Math.round((newAmount - scaledSum) * 100) / 100;
                if (remainder !== 0 && scaled.length > 0) {
                  // Absorb rounding remainder into the entry with the
                  // LARGEST scaled amount. Falls back to the first entry
                  // if all are equal.
                  let maxIdx = 0;
                  for (let i = 1; i < scaled.length; i++) {
                    if (scaled[i].amount > scaled[maxIdx].amount) maxIdx = i;
                  }
                  scaled[maxIdx] = {
                    ...scaled[maxIdx],
                    amount:
                      Math.round((scaled[maxIdx].amount + remainder) * 100) /
                      100
                  };
                }
                allocation = scaled;
              } else {
                // oldSum was 0 (corrupt/legacy data) — pass through
                // unchanged rather than divide-by-zero.
                allocation = orig;
              }
            } else if (orig.length > 0) {
              allocation = orig;
            }
            onSave({
              amount: newAmount,
              date: moment(date, 'YYYY-MM-DD').format('DD/MM/YYYY'),
              type,
              reference: type === 'cash' ? '' : reference,
              description,
              promo: boxNumber(promo, shown.promo) || 0,
              notepromo,
              extracharge: boxNumber(extracharge, shown.extracharge) || 0,
              noteextracharge,
              ...(allocation ? { allocation } : {})
            });
          }}
        >
          {t('Apply edit')}
        </Button>
      </div>
    </div>
  );
}
