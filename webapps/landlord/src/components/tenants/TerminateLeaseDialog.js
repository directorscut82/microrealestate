import React, { useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../ui/select';
import moment from 'moment';
import {
  fetchTenantRents,
  QueryKeys,
  updateTenant
} from '../../utils/restcalls';
import ResponsiveDialog from '../ResponsiveDialog';
import { toast } from 'sonner';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import useTranslation from 'next-translate/useTranslation';
import useFormatNumber from '../../hooks/useFormatNumber';
import { StoreContext } from '../../store';
import { formatMoneyBox, readAmountBox } from '../../utils/numberformat';
import {
  creditAtTermination,
  currentYearMonth,
  refundAboveDeposit,
  terminateLease,
  unpaidAtTermination
} from '../../utils/leaseArrears';

export const schema = z.object({
  tenantId: z.string().min(1),
  terminationDate: z.string().min(1),
  // A text box read as the app's other amount boxes read what the landlord types
  // (readAmountBox: «1.200» is 1200); as a number box the browser read the thousands dot as a
  // decimal point («1.200» was recorded as 1,20 €). A text that is not an amount:
  // «Invalid format». An emptied box stays what it was (no refund: 0 is sent).
  guarantyPayback: z.preprocess(
    readAmountBox,
    z
      .number({ invalid_type_error: 'Invalid format' })
      .min(0, 'The amount must be at least {{min}}.')
      .optional()
  )
});

// The box of a stored refund shows it as formatMoneyBox writes it; while its text is still
// that one the box is UNTOUCHED and gives back the stored figure as the number box did
// (`Number(…)`: three decimals, a text kept in the database), never read as typed text.
// `shown`: { text, n }, or null when the box starts empty.
export function storedIfUntouched(value, shown) {
  return shown && typeof value === 'string' && value === shown.text
    ? shown.n
    : value;
}

export default function TerminateLeaseDialog({ open, setOpen, tenant: tenantProp, tenantList }) {
  const { t } = useTranslation('common');
  const queryClient = useQueryClient();
  const formRef = useRef();
  const [writeOff, setWriteOff] = useState(false);
  const formatNumber = useFormatNumber();
  const fmt = (n) => formatNumber(Number(n) || 0, 'currency', 2);

  const selected = tenantProp;
  const store = useContext(StoreContext);
  const locale = store?.organization?.selected?.locale;

  // What the refund box of a stored refund is shown with (storedIfUntouched). Read by the
  // resolver through a ref: useForm keeps the resolver of its first render.
  const storedRefund = !tenantList ? selected?.guarantyPayback || '' : '';
  const shown = useMemo(
    () =>
      storedRefund === ''
        ? null
        : {
            text:
              typeof storedRefund === 'number'
                ? formatMoneyBox(locale, storedRefund)
                : String(storedRefund),
            n: Number(storedRefund)
          },
    [storedRefund, locale]
  );
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const resolver = useMemo(() => {
    const zod = zodResolver(schema);
    return (values, context, options) =>
      zod(
        {
          ...values,
          guarantyPayback: storedIfUntouched(
            values.guarantyPayback,
            shownRef.current
          )
        },
        context,
        options
      );
  }, []);

  const terminateMutation = useMutation({
    mutationFn: updateTenant,
    onSuccess: () => {
      // Termination truncates the rent series and frees the property. Rent
      // ledgers, dashboard counts, and property occupancy all need refresh
      // alongside the tenant cache.
      queryClient.invalidateQueries({ queryKey: [QueryKeys.TENANTS] });
      // Covers both the rents grid and this dialog's [RENTS,'tenant',id] ledger.
      queryClient.invalidateQueries({ queryKey: [QueryKeys.RENTS] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.DASHBOARD] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.PROPERTIES] });
    }
  });

  const initialValues = useMemo(
    () => ({
      // Dashboard "Terminate" shortcut passes a tenantList and no tenant.
      // The Select is disabled when only one tenant is available, so we
      // pre-populate tenantId so the form has a valid value out of the
      // gate — otherwise the disabled empty-value Select rejects submit.
      tenantId:
        !tenantList && selected?._id
          ? selected._id
          : tenantList?.length === 1
            ? tenantList[0]._id
            : '',
      terminationDate:
        !tenantList && selected?.terminationDate
          ? moment(selected.terminationDate, 'DD/MM/YYYY').format('YYYY-MM-DD')
          : '',
      guarantyPayback: shown ? shown.text : ''
    }),
    [selected?._id, shown, selected?.terminationDate, tenantList]
  );

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    reset,
    formState: { errors, isSubmitting }
  } = useForm({
    resolver,
    defaultValues: initialValues,
    values: initialValues
  });

  const tenantId = watch('tenantId');

  // Same leak WITHIN one open dialog: the dashboard entry point renders a tenant
  // Select, so the landlord can tick the write-off for tenant A and then switch
  // the dropdown to tenant B without closing. The figures below recompute for B,
  // but the ticked box would carry A's intent onto B's arrears. Untick whenever
  // the subject changes — the landlord must opt in per tenant.
  useEffect(() => {
    setWriteOff(false);
  }, [tenantId]);

  // Closed by ANY route — «Ακύρωση», a finished termination, Esc, the ✕ — the window
  // unticks the box. Esc and ✕ go straight to the parent's setter and never reach
  // handleClose below.
  useEffect(() => {
    if (!open) {
      setWriteOff(false);
    }
  }, [open]);

  const tenants = useMemo(() => {
    if (tenantList) {
      return tenantList.map((tenant) => ({
        id: tenant._id,
        value: tenant._id,
        label: tenant.name
      }));
    }
    if (selected) {
      return [{ id: selected._id, value: selected._id, label: selected.name }];
    }
    return [];
  }, [selected, tenantList]);

  const minMaxDates = useMemo(() => {
    const tenant =
      tenantList?.find(({ _id }) => _id === tenantId) || selected;
    return {
      min: tenant?.beginDate
        ? moment(tenant.beginDate, 'DD/MM/YYYY').format('YYYY-MM-DD')
        : undefined,
      max: tenant?.endDate
        ? moment(tenant.endDate, 'DD/MM/YYYY').format('YYYY-MM-DD')
        : undefined
    };
  }, [tenantId, tenantList, selected]);

  const terminationDate = watch('terminationDate');
  const guarantyPayback = watch('guarantyPayback');

  // The rent ledger is NOT on the tenant. Measured against the live API: neither
  // GET /tenants nor GET /tenants/:id returns a `rents` key at all — the ledger
  // lives behind GET /rents/tenant/:id (routes.ts:253 → rentManager.rentsOfOccupant).
  // The first version of this panel read `tenant.rents`, so every figure below the
  // deposit was permanently zero and the whole warning silently never rendered.
  const { data: ledger, isFetching: ledgerIsFetching } = useQuery({
    queryKey: [QueryKeys.RENTS, 'tenant', tenantId],
    queryFn: () => fetchTenantRents(tenantId),
    enabled: !!open && !!tenantId
  });

  // WHAT IS STILL OPEN when this lease ends. The dialog used to show four
  // labels and two buttons — no unpaid rent, no held deposit — while
  // Contract.create stops the term loop at the termination date (contract.ts:70),
  // so every rent AFTER it is DELETED from rents[]. The paid-orphan guard
  // (_checkLostPayments) only protects months that carry a PAYMENT, so unpaid
  // arrears in those months pass freely and vanish with no record. Split the
  // figures by whether termination destroys them:
  //   · kept    — months up to and including the termination month stay on the
  //               ledger and remain claimable.
  //   · dropped — months after it are removed outright.
  const outstanding = useMemo(() => {
    const tenant =
      tenantList?.find(({ _id }) => _id === tenantId) || selected;
    const rents = ledger?.rents || [];
    const cutTerm = terminationDate
      ? Number(moment(terminationDate).format('YYYYMM'))
      : null;

    // The ledger is read as ONE account, oldest month first (utils/leaseArrears).
    // A row on its own cannot answer «is this month still unpaid?»:
    //   · `totalToPay` includes what the month carried in, so adding rows up counts
    //     the same debt again and again (measured on live data: 23.400 € shown for
    //     3.600 € of real arrears);
    //   · a month is usually settled through a payment recorded on a LATER month's
    //     page — counting such a row offered to write off money already received;
    //   · a month can be covered by a credit carried in from an earlier one —
    //     counting such a row listed it as unpaid when nothing is owed on it.
    // Only the months that have come count; the month is read once, here, and the
    // write-off is sent for the same one, so what is offered is what is written.
    const nowYearMonth = currentYearMonth();
    const { kept, dropped } = unpaidAtTermination(
      rents,
      cutTerm,
      nowYearMonth
    );
    const keptMonths = kept.months;
    const keptAmount = kept.amount;
    const droppedMonths = dropped.months;
    const droppedAmount = dropped.amount;

    const guaranty = Number(tenant?.guaranty || 0);
    // Read as the submit reads the box. Emptied (or a text that is not an amount, which the
    // number box emptied): the stored refund, as before.
    const typedRefund = readAmountBox(storedIfUntouched(guarantyPayback, shown));
    const alreadyRefunded = Number.isFinite(typedRefund)
      ? typedRefund
      : Number(tenant?.guarantyPayback || 0);
    const depositHeld = Math.round((guaranty - alreadyRefunded) * 100) / 100;

    return {
      keptMonths,
      keptAmount: Math.round(keptAmount * 100) / 100,
      droppedMonths,
      droppedAmount: Math.round(droppedAmount * 100) / 100,
      depositHeld: depositHeld > 0.005 ? depositHeld : 0,
      credit: creditAtTermination(rents, cutTerm),
      nowYearMonth,
      hasAnything:
        keptMonths > 0 || droppedMonths > 0 || depositHeld > 0.005
    };
  }, [tenantId, tenantList, selected, terminationDate, guarantyPayback, shown, ledger]);

  const handleClose = () => {
    setOpen(false);
    reset();
    // `writeOff` is component state, and this dialog is MOUNTED ONCE by the
    // dashboard shortcut (Shortcuts.js:154) and reused for whichever tenant is
    // picked next. reset() only clears the react-hook-form fields, so a ticked
    // write-off box survived a close and applied to a DIFFERENT tenant on the
    // next open — silently discounting that tenant's arrears to zero. Clear it
    // with the form.
    setWriteOff(false);
  };

  const _onSubmit = async (tenantPart) => {
    const tenant =
      tenantList?.find(({ _id }) => _id === tenantPart.tenantId) || selected;
    const updatedTenant = {
      ...tenant,
      terminationDate: moment(tenantPart.terminationDate).format('DD/MM/YYYY'),
      guarantyPayback: tenantPart.guarantyPayback || 0
    };

    // The server refuses a refund above the deposit: say so here, in Greek, before
    // anything is sent.
    if (refundAboveDeposit(updatedTenant.guarantyPayback, tenant?.guaranty)) {
      return toast.error(
        t(
          'The deposit refund ({{refund}}) cannot exceed the deposit ({{deposit}}).',
          {
            refund: fmt(updatedTenant.guarantyPayback),
            deposit: fmt(tenant?.guaranty)
          }
        )
      );
    }

    try {
      // ONE request. With the box ticked it asks the server to write off, in the same
      // step, what the months that have come leave unpaid (utils/leaseArrears
      // terminateLease): nothing is written unless the termination is accepted.
      await terminateLease({
        tenant: updatedTenant,
        writeOff: writeOff && outstanding.keptAmount > 0,
        io: { terminate: (body) => terminateMutation.mutateAsync(body) }
      });
      handleClose();
    } catch (error) {
      // Nothing was saved. Refresh what this window (and the rents page behind it)
      // shows, so a second attempt is made on the figures as they now stand.
      queryClient.invalidateQueries({ queryKey: [QueryKeys.RENTS] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.DASHBOARD] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.TENANTS] });
      const status = error?.response?.status;
      // The server's 422 here is ACTIONABLE — it names the months with recorded
      // payments that a termination would orphan ("Some payments will be lost
      // because they are out of the contract time frame: 2025040100 500 …").
      // Mapping it to «Λείπει το όνομα ενοικιαστή» was doubly wrong: this dialog
      // has no name field, and it threw away the one message that tells the
      // landlord what to do. Surface apiMessage like the sibling dialogs
      // (NewTenantDialog, tenants/[id]) already do.
      const apiMessage = error?.response?.data?.message;
      switch (status) {
        case 422:
          return toast.error(apiMessage || t('Cannot terminate the lease'));
        case 403:
          return toast.error(t('You are not allowed to update the tenant'));
        case 409:
          // A 409 here is the optimistic lock: the tenant's version is not the one this
          // window knows — it was saved somewhere else since; reloading is right. (A
          // date outside the lease is a 422 and shows the server's own text above; it
          // used to be a 409, hence the old message here.)
          return toast.error(
            t(
              'This tenant was changed by another window. Reload the page and try again.'
            )
          );
        default:
          return toast.error(t('Something went wrong'));
      }
    }
  };

  return (
    <ResponsiveDialog
      open={!!open}
      setOpen={setOpen}
      // «Σε εξέλιξη» while the request is on its way: with the buttons still there, a
      // second press would send a second one.
      isLoading={isSubmitting || terminateMutation.isPending}
      renderHeader={() => t('Terminate a lease')}
      renderContent={() => (
        <form ref={formRef} onSubmit={handleSubmit(_onSubmit)} autoComplete="off" className="w-full">
          <div className="pt-6 space-y-4">
            <div className="space-y-2">
              <Label>{t('Tenant')}</Label>
              <Select
                value={tenantId}
                onValueChange={(val) => setValue('tenantId', val)}
                disabled={tenants.length <= 1}
              >
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {tenants.map((ten) => (
                    <SelectItem key={ten.id} value={ten.value}>{ten.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {errors.tenantId && <p className="text-sm text-destructive">{errors.tenantId.message}</p>}
            </div>
            <div className="space-y-2">
              <Label htmlFor="terminationDate">{t('Termination date')}</Label>
              <Input
                id="terminationDate"
                type="date"
                min={minMaxDates.min}
                max={minMaxDates.max}
                {...register('terminationDate')}
              />
              {errors.terminationDate && <p className="text-sm text-destructive">{errors.terminationDate.message}</p>}
            </div>
            <div className="space-y-2">
              {/* Not while the ledger is read again: what is held is the answer before it. */}
              {!ledgerIsFetching && outstanding.credit > 0 && (
                <p className="text-label text-ink-muted">
                  {t(
                    'The tenant has a credit of {{amount}}. Take it into account when refunding the deposit.',
                    { amount: fmt(outstanding.credit) }
                  )}
                </p>
              )}
              <Label htmlFor="guarantyPayback">{t('Amount of the deposit refund')}</Label>
              <Input id="guarantyPayback" type="text" inputMode="decimal" {...register('guarantyPayback')} />
              {errors.guarantyPayback?.message && (
                <p className="text-sm text-destructive">
                  {t(errors.guarantyPayback.message, { min: fmt(0) })}
                </p>
              )}
              {outstanding.depositHeld > 0 && (
                <p className="text-label text-ink-muted">
                  {t(
                    'Deposit still held: {{amount}}. After termination the deposit amount is LOCKED — only the refund stays editable.',
                    { amount: fmt(outstanding.depositHeld) }
                  )}
                </p>
              )}
            </div>

            {outstanding.hasAnything && (
              <div className="rounded-md border border-oxide/40 bg-oxide-tint/40 p-3 text-sm text-ink space-y-1.5">
                <div className="font-medium">
                  {t('Money still open on this lease')}
                </div>
                {outstanding.keptMonths > 0 && (
                  <div className="text-label">
                    {t(
                      '{{count}} unpaid month(s) up to the termination — {{amount}}. These stay on the ledger and remain claimable.',
                      {
                        count: outstanding.keptMonths,
                        amount: fmt(outstanding.keptAmount)
                      }
                    )}
                  </div>
                )}
                {outstanding.droppedMonths > 0 && (
                  <div className="text-label font-medium text-oxide">
                    {t(
                      '{{count}} unpaid month(s) AFTER the termination date — {{amount}}. Terminating DELETES these from the rent ledger with no record.',
                      {
                        count: outstanding.droppedMonths,
                        amount: fmt(outstanding.droppedAmount)
                      }
                    )}
                  </div>
                )}
                {outstanding.keptAmount > 0 && (
                  <div className="pt-1">
                    <label className="flex items-start gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        className="mt-0.5"
                        checked={writeOff}
                        onChange={(e) => setWriteOff(e.target.checked)}
                      />
                      <span className="text-label">
                        {t(
                          'Write off the {{amount}} still claimable as a recorded discount before terminating, so it leaves a trace instead of sitting as a debt nobody will collect.',
                          { amount: fmt(outstanding.keptAmount) }
                        )}
                      </span>
                    </label>
                  </div>
                )}
              </div>
            )}
          </div>
        </form>
      )}
      renderFooter={() => (
        <>
          <Button variant="outline" onClick={handleClose}>{t('Cancel')}</Button>
          <Button onClick={() => formRef.current?.requestSubmit()}>{t('Terminate')}</Button>
        </>
      )}
    />
  );
}
