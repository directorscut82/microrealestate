import {
  Drawer,
  DrawerContent,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle
} from '../ui/drawer';
import {
  LuChevronLeft,
  LuChevronRight,
  LuPlus,
  LuTrash2
} from 'react-icons/lu';
import { payOwner, QueryKeys } from '../../utils/restcalls';
import { readAmountBox } from '../../utils/numberformat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../ui/button';
import { Collapse } from '../ui/collapse';
import { DatePickerInput } from '../ui/date-picker-input';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import NumberFormat from '../NumberFormat';
import useFormatNumber from '../../hooks/useFormatNumber';
import { Textarea } from '../ui/textarea';
import {
  ownerChargeLabel,
  ownerChargeScopeLabel
} from '../../utils/lineLabels';
import { stableOwnerTxnId } from '../../utils/ownerPayment';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../ui/select';
import moment from 'moment';
import { toast } from 'sonner';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import usePaymentTypes from '../../hooks/usePaymentTypes';
import useTranslation from 'next-translate/useTranslation';

const _round = (n) => Math.round((Number(n) || 0) * 100) / 100;

// What a draft's «Ποσό» or a custom line holds, as the window reads it: the text read as the app's
// other amount boxes read what the landlord types (readAmountBox: «1.200» is 1200), to the cent;
// emptied: 0; NaN: a text that is not an amount. As number boxes the browser rewrote them («1.200»
// was recorded as 1,20 €). Exported for its test only (src/__tests__/ownerPaymentAmountText.test.jsx).
export const _readAmount = (v) => {
  const n = readAmountBox(v);
  if (n === undefined) return 0;
  return Number.isNaN(n) ? NaN : _round(n);
};
// The one refusal this reading adds: a text that is not an amount («1.2.3,45», «1e3», «1,234»). Any
// other figure is what the window made of the number box's number: a minus, or a figure that
// rounds to no cent (below half a cent), is no amount or no line; from half a cent up it is one
// cent; a line above what its charge owes is sent (the server answers it).
const _textRefusal = (v, t) =>
  Number.isNaN(readAmountBox(v)) ? t('Invalid format') : null;
const _todayISO = () => moment().format('YYYY-MM-DD');

// What the server accepts of one owner payment (ownermanager.ts): an amount of at most
// 100.000.000, and, for «Συγκεκριμένη χρέωση», no more than that charge still owes. Refused
// in the form, in Greek, under «Ποσό», before the request is made.
const _AMOUNT_MAX = 100000000;

// The refusal to print for a draft, or null. `charges` are the owner's outstanding charges.
// Exported for its test only (src/__tests__/saRents.test.js).
export function _amountRefusal(
  { amount, mode, specificId },
  charges,
  t,
  formatNumber
) {
  const typed = _textRefusal(amount, t);
  if (typed) return typed;
  const amt = _readAmount(amount);
  if (amt > _AMOUNT_MAX) {
    return t('The amount cannot exceed {{max}}.', {
      max: formatNumber(_AMOUNT_MAX)
    });
  }
  if (mode === 'specific' && specificId) {
    const charge = (charges || []).find((c) => c.ownerExpenseId === specificId);
    if (charge && amt > Number(charge.outstanding) + 0.005) {
      return t(
        'The amount for this charge ({{amount}}) exceeds what it still owes ({{owed}}).',
        { amount: formatNumber(amt), owed: formatNumber(charge.outstanding) }
      );
    }
  }
  return null;
}

// The payment one draft sends, without its id and its building (the id is derived from this; the
// building is not part of it); null when the draft sends nothing. The owner allocation contract:
// no allocation for auto; one entry for specific; the filled lines for custom; the typed amount.
export function _draftBase(d) {
  const amt = _readAmount(d.amount);
  if (!(amt > 0)) return null;
  let allocation;
  if (d.mode === 'specific') {
    if (!d.specificId) return null;
    allocation = [{ ownerExpenseId: d.specificId, amount: amt }];
  } else if (d.mode === 'custom') {
    allocation = Object.entries(d.custom || {})
      .map(([ownerExpenseId, v]) => ({ ownerExpenseId, amount: _readAmount(v) }))
      .filter((a) => a.amount > 0.005);
    if (allocation.length === 0) return null;
  }
  return {
    date: d.date,
    amount: amt,
    type: d.type,
    reference: d.reference,
    description: d.description,
    ...(allocation ? { allocation } : {})
  };
}

// What each draft records above the lines it pays — pay() keeps it as his credit in one building.
// «Automatic»: above every listed line (months to come included); «Custom»: above the lines filled;
// no line listed at all: the whole amount; «Specific»: nothing (refused above its line). The drafts
// are recorded one after the other, so what an earlier draft places is no longer there for a later one;
// a draft that is the SAME payment as an earlier one (the same id) is recognised by the server and
// records nothing: it promises nothing and takes nothing.
// Exported for its test only (src/__tests__/ownerPaymentExtraWindow.test.jsx).
export function _extrasOf(drafts, charges, ownerKey) {
  let left = _round(
    (charges || []).reduce((s, c) => s + (Number(c.outstanding) || 0), 0)
  );
  const listed = (charges || []).length > 0;
  const ids = new Set();
  return (drafts || []).map((d) => {
    const amt = _readAmount(d.amount);
    if (!(amt > 0)) return 0;
    const base = _draftBase(d);
    const id = base ? stableOwnerTxnId(ownerKey, base) : null;
    if (id && ids.has(id)) return 0;
    if (id) ids.add(id);
    if (!listed) return amt;
    if (d.mode === 'specific') {
      left = Math.max(0, _round(left - amt));
      return 0;
    }
    const placed =
      d.mode === 'custom'
        ? _round(
            Object.values(d.custom || {})
              .map((v) => _readAmount(v))
              .filter((v) => v > 0.005)
              .reduce((s, v) => s + v, 0)
          )
        : Math.min(amt, left);
    left = Math.max(0, _round(left - placed));
    return Math.max(0, _round(amt - placed));
  });
}

// A new-καταβολή draft — the owner twin of PaymentTabs' emptyPayment(). The
// owner endpoint records ONE payment per call (date/amount/type/reference/
// description + an allocation across the owner's charges), so each draft is one
// payOwner request; multiple drafts submit sequentially. Allocation mirrors the
// rent AllocationBlock semantics: auto (oldest-first, no allocation sent),
// specific (one charge), custom (per-charge amounts).
const emptyDraft = () => ({
  amount: '',
  date: _todayISO(),
  type: 'transfer',
  reference: '',
  description: '',
  mode: 'auto', // auto | specific | custom
  specificId: '',
  creditBuildingId: '', // the building that keeps an extra, for an owner with two or more
  custom: {} // ownerExpenseId -> amount string
});

// Owner καταβολή dialog — the OWNER twin of the tenant rent settlement dialog
// (NewPaymentDialog + PaymentTabs). Same Drawer shell, same per-charge summary
// rows (Οφειλόμενο / Καταβολή / Υπόλοιπο), same "Καταβολή" card with "Νέα
// καταβολή" draft rows (Ημερομηνία / Τύπος / IBAN ή αρ. πράξης / Ποσό + the
// collapsible Σημείωση) and the "+ Προσθήκη νέας καταβολής" button. Fed by the
// owner's charges (every eksoda type + επισκευή per month) instead of one
// rent's term, and posted to payOwner instead of payRent. The UI language is
// deliberately identical to the tenant dialog (the user's explicit ask).
export default function OwnerPaymentDialog({ open, setOpen, owner }) {
  const { t } = useTranslation('common');
  const formatNumber = useFormatNumber();
  const queryClient = useQueryClient();
  const { itemList: paymentTypes } = usePaymentTypes();
  const [drafts, setDrafts] = useState([]);
  const [saving, setSaving] = useState(false);
  // Synchronous re-entry guard — `saving` (useState) only disables the button
  // AFTER React re-renders; a fast double-click before that runs handleSubmit
  // twice and fires duplicate payOwner calls. A ref flips synchronously so the
  // second click bails (mirrors NewPaymentDialog.submittingRef).
  const submittingRef = useRef(false);

  // Outstanding charges, grouped by month then sorted by type — so the summary
  // shows "every eksoda type + επισκευή per month" the way the rent dialog
  // shows a term's charges. (A settled charge has outstanding 0 → excluded,
  // exactly like the rent dialog only lists owed lines.)
  const outstandingCharges = useMemo(
    () =>
      (owner?.charges || [])
        .filter((c) => Number(c.outstanding) > 0.005)
        .sort((a, b) => a.term - b.term),
    [owner]
  );

  const chargesByMonth = useMemo(() => {
    const map = new Map();
    for (const c of outstandingCharges) {
      const key = Number(c.term);
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(c);
    }
    return Array.from(map.entries()).sort((a, b) => a[0] - b[0]);
  }, [outstandingCharges]);

  // ONE month at a time, with ‹ MM/YYYY › arrows — same treatment the owner
  // detail page's ΧΡΕΩΣΕΙΣ got. Before this the dialog dumped EVERY outstanding
  // month in one scroll (user screenshot 2026-08-02: 15+ rows and still
  // scrolling), which made it impossible to see what a given month owed.
  const [viewTerm, setViewTerm] = useState(null);

  // Which months actually have outstanding charges — the arrows step through
  // THESE, not the calendar, so you can never land on an empty month.
  const monthTerms = useMemo(
    () => chargesByMonth.map(([term]) => term),
    [chargesByMonth]
  );

  // Default to the OLDEST outstanding month: that is the one the auto
  // allocation settles first (oldest-first), so the figures on screen match
  // what an auto payment would actually pay off.
  useEffect(() => {
    if (!monthTerms.length) {
      setViewTerm(null);
      return;
    }
    // Keep the current month if it still has charges (a payment may have
    // settled another month); otherwise fall back to the oldest.
    setViewTerm((prev) =>
      prev != null && monthTerms.includes(prev) ? prev : monthTerms[0]
    );
  }, [monthTerms]);

  const viewIdx = viewTerm == null ? -1 : monthTerms.indexOf(viewTerm);
  const visibleCharges = viewIdx >= 0 ? chargesByMonth[viewIdx][1] : [];

  // His buildings (where he owns an apartment), by name: an extra lands in one of them, so with two
  // or more the window asks which. The buildings of his that hold a credit are named at the top.
  const buildingOptions = useMemo(() => {
    const byId = new Map();
    for (const p of owner?.ownedProperties || []) {
      const id = String(p.buildingId || '');
      if (id && !byId.has(id)) byId.set(id, p.buildingName || '');
    }
    return [...byId.entries()]
      .map(([buildingId, buildingName]) => ({ buildingId, buildingName }))
      .sort((a, b) => a.buildingName.localeCompare(b.buildingName, 'el'));
  }, [owner]);
  const creditBuildings = (owner?.buildingBalances || []).filter(
    (b) => (Number(b.credit) || 0) > 0.005
  );
  const extras = useMemo(
    () => _extrasOf(drafts, outstandingCharges, owner?.ownerKey),
    [drafts, outstandingCharges, owner]
  );
  const asksBuilding = (i) =>
    (extras[i] || 0) > 0.005 && buildingOptions.length > 1;
  // A building picked for an extra is forgotten as soon as the draft stops asking for one (its extra
  // is gone, the mode gives none, it became the same payment as an earlier draft): when the select
  // comes back it asks again, and a choice made for another amount is never sent.
  useEffect(() => {
    setDrafts((prev) => {
      const ex = _extrasOf(prev, outstandingCharges, owner?.ownerKey);
      const stale = (d, i) =>
        d.creditBuildingId &&
        !((ex[i] || 0) > 0.005 && buildingOptions.length > 1);
      return prev.some(stale)
        ? prev.map((d, i) => (stale(d, i) ? { ...d, creditBuildingId: '' } : d))
        : prev;
    });
  }, [drafts, outstandingCharges, buildingOptions, owner]);

  // Reset on (re)open.
  useEffect(() => {
    if (open) {
      setDrafts([]);
      submittingRef.current = false;
    }
  }, [open]);

  const mutation = useMutation({
    mutationFn: (payload) => payOwner(owner.ownerKey, payload)
  });

  const _termLabel = (term) => {
    const s = String(term);
    return s.length >= 6 ? `${s.slice(4, 6)}/${s.slice(0, 4)}` : s;
  };

  const setDraft = (index, patch) =>
    setDrafts((prev) =>
      prev.map((d, i) => (i === index ? { ...d, ...patch } : d))
    );

  // Build the payOwner payload for one draft (mirrors the owner allocation
  // contract: omit allocation for auto; one entry for specific; per-charge for
  // custom). Returns null when the draft is empty/invalid.
  const draftToPayload = useCallback(
    (d, asks) => {
      const amt = _readAmount(d.amount);
      if (!(amt > 0)) return null;
      let allocation;
      if (d.mode === 'specific') {
        if (!d.specificId) return { error: t('Select a charge to settle') };
        allocation = [{ ownerExpenseId: d.specificId, amount: amt }];
      } else if (d.mode === 'custom') {
        allocation = Object.entries(d.custom)
          .map(([ownerExpenseId, v]) => ({ ownerExpenseId, amount: _readAmount(v) }))
          .filter((a) => a.amount > 0.005);
        if (allocation.length === 0)
          return { error: t('Enter at least one charge amount') };
        const allocSum = _round(allocation.reduce((s, a) => s + a.amount, 0));
        // Block over-allocation client-side (server would 422).
        if (allocSum > amt + 0.005) {
          // R2-M6: org locale/currency, €-free key.
          return {
            error: t('Over-allocated by {{amount}}', {
              amount: formatNumber(allocSum - amt)
            })
          };
        }
      }
      // An owner in two or more buildings names the one that keeps the extra: without it
      // nothing is sent (pay() would refuse the payment whole).
      if (asks && !d.creditBuildingId) return { error: t('Select a building') };
      // The typed amount in every mode: what the lines do not take is recorded as his credit.
      const base = _draftBase(d);
      return {
        payload: {
          ...base,
          // Content-derived idempotency key so a retry of the SAME payment (even
          // after a dialog close/reopen or refresh) reconciles server-side and
          // records only the not-yet-landed remainder — never double-records a
          // partial multi-building commit (Step-7 round-5).
          txnId: stableOwnerTxnId(owner.ownerKey, base),
          ...(asks ? { creditBuildingId: d.creditBuildingId } : {})
        }
      };
    },
    [t, owner.ownerKey]
  );

  // Refresh every owner/expense surface AND block until the owners cache is
  // fresh — same contract the tenant dialog uses (PaymentTabs await-refetch)
  // so a re-click cannot re-submit against stale outstanding.
  const refreshOwners = useCallback(async () => {
    await queryClient
      .refetchQueries({ queryKey: [QueryKeys.OWNERS] })
      .catch(() => {});
    queryClient.invalidateQueries({ queryKey: [QueryKeys.BUILDINGS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.DASHBOARD] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.ACCOUNTING] });
  }, [queryClient]);

  const amountRefusal = useCallback(
    (d) => _amountRefusal(d, outstandingCharges, t, formatNumber),
    [outstandingCharges, t, formatNumber]
  );

  const handleSubmit = useCallback(async () => {
    if (submittingRef.current) return; // synchronous re-entry guard
    // Index the real (amount>0) drafts so we can drop the ones that COMMITTED
    // if a later one fails — the owner endpoint records ONE payment per call
    // and is NOT atomic across drafts. Without dropping committed drafts, a
    // retry after a mid-sequence error re-submits an already-recorded payment
    // (the duplicate-payment class the tenant dialog guards against).
    // a draft whose amount is refused is a draft too (a text that is not an amount is no amount of 0)
    const realIdx = drafts
      .map((d, i) => ({ d, i }))
      .filter(({ d }) => _readAmount(d.amount) > 0 || amountRefusal(d));
    if (realIdx.length === 0) {
      toast.error(t('Enter a payment amount'));
      return;
    }
    // The amount the server would refuse, in English, is refused here (under the field too).
    for (const { d } of realIdx) {
      const refusal = amountRefusal(d);
      if (refusal) {
        toast.error(refusal);
        return;
      }
      // in the custom mode every line the draft holds is sent, those of a charge no longer listed
      // too: a text in any of them that is not an amount stops the press, shown or not. The lines
      // of a split he switched away from, and of a draft with no amount, are not sent and not
      // looked at, as before.
      const lineRefused =
        d.mode === 'custom' &&
        Object.values(d.custom || {})
          .map((v) => _textRefusal(v, t))
          .find(Boolean);
      if (lineRefused) {
        toast.error(lineRefused);
        return;
      }
    }
    const items = [];
    for (const { d, i } of realIdx) {
      const r = draftToPayload(d, asksBuilding(i));
      if (r?.error) {
        toast.error(r.error);
        return;
      }
      if (r?.payload) items.push({ payload: r.payload, draftIndex: i });
    }
    submittingRef.current = true;
    setSaving(true);
    const committedDraftIndexes = [];
    let allocatedTotal = 0;
    let anyAlreadyRecorded = false;
    let anyReconciled = false;
    try {
      for (const it of items) {
        // Report the server's ACTUALLY-recorded sum (the lines and the extra kept
        // as credit), never the typed amount: a payment recorded in part before
        // (reconciledTotal) or already recorded would make the typed figure untrue.
        const res = await mutation.mutateAsync(it.payload);
        committedDraftIndexes.push(it.draftIndex);
        // The content-derived txnId dedups a retry, but two GENUINELY-separate
        // payments with identical content (owner+amount+date+type+reference+
        // allocation) collide on the same key, so the server treats the 2nd as
        // an already-recorded retry: alreadyRecorded (nothing written) or
        // reconciledTotal (only the remainder written). Surface BOTH so neither
        // the full-drop nor the PARTIAL case is ever a silent mis-report — the
        // landlord can add a reference/change the date to record a distinct
        // second payment (Step-7 rounds 5-6).
        if (res?.alreadyRecorded) anyAlreadyRecorded = true;
        if (Number(res?.reconciledTotal) > 0.005) anyReconciled = true;
        const landed = Number(res?.allocatedTotal);
        allocatedTotal += Number.isFinite(landed)
          ? landed
          : Number(it.payload.amount) || 0;
      }
      await refreshOwners();
      if (anyAlreadyRecorded) {
        toast.warning(
          t(
            'This exact payment was already recorded. To record a separate one, change the note, the reference or the date.'
          )
        );
      } else if (anyReconciled) {
        // Part of the submit matched slices already recorded under the same
        // key — either THIS payment's own earlier partial landing (a
        // multi-building partial-commit retry, the common case) or an
        // identical earlier payment (hash-key collision, astronomically rare).
        // The total includes those, so tell the landlord to VERIFY rather than
        // report plain success for money that partly landed earlier. Wording
        // covers both cases accurately (Step-7 round-6 LOW).
        toast.warning(
          t(
            'Recorded. Part of this payment had already been recorded — check the payment history.'
          )
        );
      } else {
        toast.success(
          // R2-M6: org locale/currency, €-free key.
          t('Payment of {{amount}} recorded', {
            amount: formatNumber(allocatedTotal)
          })
        );
      }
      setOpen(false);
    } catch (e) {
      // Drop the drafts that already committed so a retry can't double-pay.
      if (committedDraftIndexes.length > 0) {
        const committed = new Set(committedDraftIndexes);
        setDrafts((prev) => prev.filter((_, i) => !committed.has(i)));
      }
      // ALWAYS refresh after a failure — a partial MULTI-BUILDING commit inside
      // a SINGLE draft's own request surfaces as a 409 with committedDraftIndexes
      // still empty (the push happens only on success), yet slices DID land
      // server-side. Refreshing unconditionally re-reads the reduced outstanding
      // so the remaining/re-submitted drafts validate against live state (the
      // content-derived txnId is the durable safety net; this keeps the UI
      // honest too). Step-7 round-5.
      await refreshOwners();
      const msg =
        e?.response?.data?.error ||
        e?.response?.data?.message ||
        e?.message ||
        t('Something went wrong');
      toast.error(
        committedDraftIndexes.length > 0
          ? `${t('Some payments were recorded; the rest were not.')} ${msg}`
          : msg
      );
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  }, [
    drafts,
    draftToPayload,
    asksBuilding,
    amountRefusal,
    mutation,
    refreshOwners,
    setOpen,
    t
  ]);

  // Per-charge summary row — the owner twin of the rent dialog's owed-line
  // header: label (incl. επισκευές) + Οφειλόμενο / Καταβολή / Υπόλοιπο.
  // Column header — rendered ONCE per month block instead of repeating the
  // Οφειλές / Καταβολή / Υπόλοιπο triplet on every single row (with 15+ rows
  // the labels outweighed the figures, user screenshot 2026-08-02).
  const renderChargeHeader = () => (
    <div className="grid grid-cols-[1fr_auto] gap-2 pb-1 border-b border-stone-line/60">
      <span />
      <div className="flex items-center gap-4 shrink-0 text-label uppercase tracking-wide text-ink-muted">
        <span className="w-20 text-right">{t('Owed')}</span>
        <span className="w-20 text-right">{t('Payment')}</span>
        <span className="w-20 text-right">{t('Balance')}</span>
      </div>
    </div>
  );

  const renderChargeRow = (c) => {
    const paidSoFar = _round(
      (Number(c.amount) || 0) - (Number(c.outstanding) || 0)
    );
    // WHICH unit this charge bills. Without it, five units in one building
    // produced five byte-identical rows («Θέρμανση … / <κτίριο>») and the
    // landlord could not tell which was which — the server has always sent the
    // discriminator (scope/unitFloor/unitVacant + unitName/unitAtak); this
    // surface just never read it. Floor alone is NOT unique, hence the name/ΑΤΑΚ.
    const scope = ownerChargeScopeLabel(t, c);
    const unitId = c.unitName || c.unitAtak || '';
    const where = [c.buildingName, scope, unitId].filter(Boolean).join(' · ');
    return (
      <div
        key={c.ownerExpenseId}
        className="grid grid-cols-[1fr_auto] gap-2 py-1.5 border-b border-stone-line/40 last:border-b-0"
      >
        <div className="min-w-0">
          <div className="text-sm text-ink truncate">
            {ownerChargeLabel(t, c)}
          </div>
          <div className="text-label text-ink-muted truncate">{where}</div>
        </div>
        <div className="flex items-center gap-4 shrink-0 text-label tabular-nums">
          <span className="w-20 text-right">
            <NumberFormat value={c.amount} />
          </span>
          <span className="w-20 text-right">
            <NumberFormat value={paidSoFar} />
          </span>
          <span className="w-20 text-right text-oxide">
            <NumberFormat value={c.outstanding} />
          </span>
        </div>
      </div>
    );
  };

  // One "Νέα καταβολή" draft block — identical layout to PaymentTabs' draft
  // row (Ημερομηνία / Τύπος / IBAN ή αρ. πράξης / Ποσό + collapsible Σημείωση),
  // plus the owner allocation selector (auto / specific / custom).
  const renderDraft = (d, index) => {
    // the lines as they are sent: each read as the amount is, the ones of a cent or more
    const customTotal = _round(
      Object.values(d.custom)
        .map((v) => _readAmount(v))
        .filter((v) => v > 0.005)
        .reduce((s, v) => s + v, 0)
    );
    // Delta between the typed amount and the custom allocation — mirrors the
    // rent AllocationBlock so the landlord sees an over-allocation BEFORE submit
    // (rejected 422); what is left over is the extra below. Only meaningful in custom.
    const draftAmt = _readAmount(d.amount);
    const customDelta = _round(draftAmt - customTotal);
    const refusal = amountRefusal(d);
    const extra = extras[index] || 0;
    const asks = asksBuilding(index);
    return (
      <div key={index} className="mb-4 p-3 border rounded-md bg-bone">
        <div className="flex justify-between items-center mb-2">
          <div className="font-medium">{t('New payment')}</div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() =>
              setDrafts((prev) => prev.filter((_, i) => i !== index))
            }
            aria-label={t('Cancel')}
          >
            <LuTrash2 className="size-4" />
          </Button>
        </div>
        <div className="grid gap-2 items-start grid-cols-1 md:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1">
            <Label htmlFor={`ownerPay.${index}.date`}>{t('Date')}</Label>
            <DatePickerInput
              id={`ownerPay.${index}.date`}
              value={
                d.date ? moment(d.date, 'YYYY-MM-DD').format('DD/MM/YYYY') : ''
              }
              onChange={(val) => {
                const iso = val
                  ? moment(val, 'DD/MM/YYYY').format('YYYY-MM-DD')
                  : '';
                setDraft(index, { date: iso });
              }}
            />
          </div>
          <div className="space-y-1">
            <Label>{t('Type')}</Label>
            <Select
              value={d.type}
              onValueChange={(val) => setDraft(index, { type: val })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {paymentTypes.map((pt) => (
                  <SelectItem
                    key={pt.id}
                    value={pt.value}
                    disabled={pt.disabled}
                    className={
                      pt.disabled ? 'italic text-ink-muted' : undefined
                    }
                  >
                    {pt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {d.type !== 'cash' && (
            <div className="space-y-1">
              <Label htmlFor={`ownerPay.${index}.reference`}>
                {d.type === 'cheque'
                  ? t('Cheque no.')
                  : d.type === 'transfer'
                    ? t('IBAN or transaction id')
                    : t('Reference')}
              </Label>
              <Input
                id={`ownerPay.${index}.reference`}
                value={d.reference}
                onChange={(e) => setDraft(index, { reference: e.target.value })}
              />
            </div>
          )}
          <div className="space-y-1">
            <Label htmlFor={`ownerPay.${index}.amount`}>{t('Amount')}</Label>
            <Input
              id={`ownerPay.${index}.amount`}
              type="text"
              inputMode="decimal"
              value={d.amount}
              onChange={(e) => setDraft(index, { amount: e.target.value })}
            />
            {refusal && (
              <p className="text-sm text-destructive">{refusal}</p>
            )}
          </div>
        </div>

        {/* Allocation — owner twin of AllocationBlock: which charge(s) this
            καταβολή settles. Shown once an amount is entered. */}
        {draftAmt > 0 && outstandingCharges.length > 0 && (
          <div className="mt-3 space-y-2">
            <Label>{t('Apply to')}</Label>
            <div className="flex flex-wrap gap-2 text-sm">
              {['auto', 'specific', 'custom'].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setDraft(index, { mode: m })}
                  className={
                    'rounded-md border px-3 py-1.5 transition-colors ' +
                    (d.mode === m
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border text-muted-foreground hover:bg-muted')
                  }
                >
                  {m === 'auto'
                    ? t('Auto (oldest first)')
                    : m === 'specific'
                      ? t('Specific charge')
                      : t('Custom split')}
                </button>
              ))}
            </div>

            {d.mode === 'auto' && (
              <p className="text-xs text-muted-foreground">
                {t('The payment settles the oldest outstanding charges first.')}
              </p>
            )}

            {d.mode === 'specific' && (
              <Select
                value={d.specificId}
                onValueChange={(val) => setDraft(index, { specificId: val })}
              >
                <SelectTrigger>
                  <SelectValue placeholder={t('Select a charge')} />
                </SelectTrigger>
                <SelectContent>
                  {outstandingCharges.map((c) => (
                    <SelectItem key={c.ownerExpenseId} value={c.ownerExpenseId}>
                      {/* Append the outstanding amount so two charges of the
                          same type/month (identical label) are still
                          distinguishable in the list — and so the landlord sees
                          what each option costs. */}
                      <span className="inline-flex w-full items-baseline justify-between gap-3">
                        <span className="truncate">
                          {_termLabel(c.term)} · {ownerChargeLabel(t, c)}
                        </span>
                        <span className="font-mono tabular-nums text-ink-muted shrink-0">
                          <NumberFormat value={c.outstanding} />
                        </span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}

            {d.mode === 'custom' && (
              <div className="space-y-1.5">
                {outstandingCharges.map((c) => {
                  const refused = _textRefusal(d.custom[c.ownerExpenseId], t);
                  return (
                    <div key={c.ownerExpenseId}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm text-ink-muted truncate min-w-0">
                          {_termLabel(c.term)} · {ownerChargeLabel(t, c)}
                        </span>
                        <Input
                          type="text"
                          inputMode="decimal"
                          className="w-24 h-8 text-right shrink-0"
                          value={d.custom[c.ownerExpenseId] ?? ''}
                          onChange={(e) =>
                            setDraft(index, {
                              custom: {
                                ...d.custom,
                                [c.ownerExpenseId]: e.target.value
                              }
                            })
                          }
                          // zero as the organisation's locale writes it (no currency sign)
                          placeholder={formatNumber(0).replace(/[^\d.,]/g, '')}
                        />
                      </div>
                      {refused && (
                        <p className="text-sm text-destructive text-right">{refused}</p>
                      )}
                    </div>
                  );
                })}
                <div className="flex justify-between text-xs pt-1 border-t border-stone-line/50">
                  <span className="text-muted-foreground">
                    {t('Allocated')}
                  </span>
                  <span className="tabular-nums">
                    <NumberFormat value={customTotal} /> /{' '}
                    <NumberFormat value={draftAmt} />
                  </span>
                </div>
                {/* Over-allocation (mirrors AllocationBlock): the server rejects it, so it is
                    refused before submit. What the lines leave of the amount is the line
                    «… χωρίς κατανομή σε γραμμή (καταγράφεται ως πίστωση)» below. */}
                {customDelta < -0.005 && (
                  <div className="text-xs text-oxide">
                    {/* R2-M6: org locale/currency, €-free keys. */}
                    {t('Over-allocated by {{amount}}', {
                      amount: formatNumber(Math.abs(customDelta))
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* The extra: kept as his credit in one building — which one, when he has two or more. */}
        {extra > 0.005 && (
          <div className="mt-3 space-y-2">
            {asks && (
              <div className="space-y-1">
                <label className="text-sm text-muted-foreground">
                  {t('Building')}
                </label>
                <Select
                  // always controlled: '' shows the placeholder; `undefined` would let the select
                  // keep the choice of a deleted draft whose card this one now uses
                  value={d.creditBuildingId || ''}
                  onValueChange={(val) =>
                    setDraft(index, { creditBuildingId: val })
                  }
                >
                  <SelectTrigger>
                    <SelectValue placeholder={t('Select a building')} />
                  </SelectTrigger>
                  <SelectContent>
                    {buildingOptions.map((b) => (
                      <SelectItem key={b.buildingId} value={b.buildingId}>
                        {b.buildingName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            <div
              data-owner-extra=""
              className="flex items-center gap-1.5 text-xs text-olive"
            >
              <span
                aria-hidden="true"
                className="size-1.5 rounded-pill shrink-0 bg-olive"
              />
              <span className="min-w-0">
                {t('{{amount}} unallocated', { amount: formatNumber(extra) })}
              </span>
            </div>
          </div>
        )}

        {/* Per-payment note — same collapsible affordance as the rent dialog
            (the owner endpoint has no discount/extra-charge, so only Σημείωση). */}
        <div className="mt-3">
          <Collapse title={t('Note')}>
            <div className="space-y-1">
              <Label htmlFor={`ownerPay.${index}.description`}>
                {t('Note (only visible to landlord)')}
              </Label>
              <Textarea
                id={`ownerPay.${index}.description`}
                value={d.description}
                onChange={(e) =>
                  setDraft(index, { description: e.target.value })
                }
              />
            </div>
          </Collapse>
        </div>
      </div>
    );
  };

  return (
    <Drawer open={open} onOpenChange={setOpen}>
      <DrawerContent className="h-full w-full">
        <DrawerHeader className="mx-auto w-full max-w-screen-lg shrink-0 text-lg md:text-xl font-semibold leading-none tracking-tight px-4">
          <DrawerTitle>
            {owner?.name
              ? `${t('Enter an owner expense settlement')} — ${owner.name}`
              : t('Enter an owner expense settlement')}
          </DrawerTitle>
        </DrawerHeader>

        {/* flex-1 min-h-0 caps the scroll area so the footer stays on screen. */}
        <div className="flex-1 min-h-0 p-4 overflow-y-auto scrollbar-branded mx-auto w-full max-w-screen-lg space-y-4">
          {/* What each of his buildings holds as credit, drawn as on his page. */}
          {creditBuildings.length > 0 && (
            <div className="space-y-0.5 text-label">
              {creditBuildings.map((b) => (
                <div
                  key={b.buildingId}
                  data-owner-building=""
                  className="flex items-center gap-1.5 text-olive"
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-pill shrink-0 bg-olive"
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {b.buildingName} · {t('Credit balance')}:{' '}
                    <NumberFormat value={Number(b.credit) || 0} />
                  </span>
                </div>
              ))}
            </div>
          )}
          {/* Per-charge summary — every outstanding eksoda type + επισκευή,
              grouped by month, with Οφειλόμενο / Καταβολή / Υπόλοιπο. */}
          {viewIdx >= 0 ? (
            <div className="rounded-md border border-stone-line/60 bg-muted/20 p-3">
              {/* ‹ MM/YYYY › — one month at a time. The arrows step through the
                  months that HAVE outstanding charges, so they can never land
                  on an empty month, and they disable at the ends. */}
              <div className="flex items-center justify-between mb-2">
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                  {t('Charges')}
                  {monthTerms.length > 1 ? (
                    <span className="ml-2 normal-case font-normal">
                      ({viewIdx + 1}/{monthTerms.length})
                    </span>
                  ) : null}
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-7 w-7"
                    disabled={viewIdx <= 0}
                    onClick={() => setViewTerm(monthTerms[viewIdx - 1])}
                    aria-label={t('Previous month')}
                  >
                    <LuChevronLeft className="size-4" />
                  </Button>
                  <span className="text-sm font-mono tabular-nums px-2">
                    {_termLabel(monthTerms[viewIdx])}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="h-7 w-7"
                    disabled={viewIdx >= monthTerms.length - 1}
                    onClick={() => setViewTerm(monthTerms[viewIdx + 1])}
                    aria-label={t('Next month')}
                  >
                    <LuChevronRight className="size-4" />
                  </Button>
                </div>
              </div>
              {renderChargeHeader()}
              {visibleCharges.map(renderChargeRow)}
            </div>
          ) : (
            <div className="p-2 rounded border border-stone-line/40 bg-muted/30 text-muted-foreground text-sm">
              {t('No outstanding owner charges.')}
            </div>
          )}

          {/* Καταβολή — the draft entries. A plain labelled section, NOT a
              Card, so the bordered draft blocks below are not cards-inside-a-card
              (DESIGN.md: nested cards are banned). */}
          <div>
            <div className="text-label uppercase tracking-wide text-ink-muted mb-2">
              {t('Payment')}
            </div>
            {drafts.map(renderDraft)}
            <Button
              type="button"
              variant="outline"
              onClick={() => setDrafts((prev) => [...prev, emptyDraft()])}
            >
              <LuPlus className="size-4 mr-1" />
              {drafts.length > 0
                ? t('Add another payment')
                : t('Add a payment')}
            </Button>
          </div>
        </div>

        <DrawerFooter className="mx-auto w-full max-w-screen-lg shrink-0 border-t border-stone-line/60 bg-background">
          <div className="flex flex-col md:flex-row md:justify-end sm:gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>
              {t('Cancel')}
            </Button>
            <Button
              onClick={handleSubmit}
              disabled={saving || drafts.length === 0}
            >
              {saving ? t('Saving') : t('Record')}
            </Button>
          </div>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
}
