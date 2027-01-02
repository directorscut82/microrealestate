import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '../../ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/collapsible';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Separator } from '../../ui/separator';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../../ui/select';
import { LuChevronDown, LuChevronRight, LuPlus, LuTrash2 } from 'react-icons/lu';
import moment from 'moment';
import { nanoid } from 'nanoid';
import useTranslation from 'next-translate/useTranslation';
import {
  followLeaseDates,
  givenWindow,
  loadWindowState,
  rememberLeaseDates
} from '../../../utils/leaseWindows';
import { formatMoneyBox, readAmountBoxOrZero } from '../../../utils/numberformat';
import { StoreContext } from '../../../store';

// A money box of this form (the rent, the deposit, the refund, a recurring expense): a text box
// read as the app reads a typed amount (readAmountBoxOrZero: «1.200» is 1200, emptied 0); as a
// number box the browser rewrote what he typed («1.200» was saved as a rent of 1,20 € a month).
// A number (a stored figure, the property's price) passes as it is.
const amountBox = (number) => z.preprocess(readAmountBoxOrZero, number);
const amountNumber = () => z.number({ invalid_type_error: 'Invalid format' });

const expenseSchema = z.object({
  key: z.string().optional(),
  title: z.string().optional(),
  amount: amountBox(amountNumber().min(0, 'Amount: €0.00 or more.')).optional(),
  beginDate: z.string().optional(),
  endDate: z.string().optional()
});

const propertySchema = z.object({
  key: z.string().optional(),
  _id: z.string().min(1),
  rent: amountBox(amountNumber().min(0, 'Rent: €0.00 or more.')),
  expenses: z.array(expenseSchema),
  entryDate: z.string().min(1),
  exitDate: z.string().min(1)
});

const schema = z
  .object({
    leaseId: z.string().min(1),
    beginDate: z.string().min(1),
    endDate: z.string().min(1),
    terminated: z.boolean().optional(),
    terminationDate: z.string().optional(),
    properties: z.array(propertySchema).min(1, 'The lease needs at least one property.'),
    guaranty: amountBox(
      amountNumber()
        .min(0, 'Deposit: from €0.00 to €10,000,000.00.')
        .max(10000000, 'Deposit: from €0.00 to €10,000,000.00.')
        .finite()
    ),
    guarantyPayback: amountBox(
      amountNumber()
        .min(0, 'Amount of the deposit refund: from €0.00 to €10,000,000.00.')
        .max(10000000, 'Amount of the deposit refund: from €0.00 to €10,000,000.00.')
    ).optional()
  })
  .refine(
    ({ beginDate, endDate }) => {
      if (!beginDate || !endDate) return true;
      return moment(endDate).isAfter(moment(beginDate));
    },
    { message: 'End date must be after start date', path: ['endDate'] }
  )
  .refine(
    ({ terminated, terminationDate }) => {
      if (!terminated) return true;
      return !!(terminationDate && terminationDate.length > 0);
    },
    {
      message: 'Termination date is required',
      path: ['terminationDate']
    }
  );

const emptyExpense = () => ({
  key: nanoid(),
  title: '',
  amount: 0,
  beginDate: '',
  endDate: ''
});

const emptyProperty = () => ({
  key: nanoid(),
  _id: '',
  rent: 0,
  expenses: [],
  entryDate: '',
  exitDate: ''
});

function toDateStr(val, fmt = 'DD/MM/YYYY') {
  if (!val) return '';
  const m = moment(val, fmt);
  return m.isValid() ? m.format('YYYY-MM-DD') : '';
}

// A stored figure is what the number box made of it, `Number(x)`, never read as typed text: a
// legacy "123.456" is 123.456 (not 123456) and "abc" is refused as it was. Absent stays absent.
const storedFigure = (x) =>
  x === undefined || typeof x === 'number' ? x : Number(x);

const initValues = (tenant) => {
  const beginDate = toDateStr(tenant?.beginDate);
  const endDate = toDateStr(tenant?.endDate);

  return {
    leaseId: tenant?.leaseId || '',
    beginDate,
    endDate,
    terminated: !!tenant?.terminationDate,
    terminationDate: toDateStr(tenant?.terminationDate),
    properties: tenant?.properties?.length
      ? tenant.properties.map((property) => ({
          key: property.property._id,
          _id: property.property._id,
          rent: storedFigure(property.rent || 0),
          expenses: (property.expenses || []).map((expense) => ({
            ...expense,
            amount: storedFigure(expense.amount),
            key: nanoid(),
            beginDate: toDateStr(expense.beginDate),
            endDate: toDateStr(expense.endDate)
          })),
          entryDate: toDateStr(property.entryDate) || beginDate,
          exitDate: toDateStr(property.exitDate) || endDate
        }))
      : [{ ...emptyProperty(), expenses: [], entryDate: beginDate, exitDate: endDate }],
    guaranty: storedFigure(tenant?.guaranty || 0),
    guarantyPayback: storedFigure(tenant?.guarantyPayback || 0)
  };
};

export const validate = (tenant) => schema.parseAsync(initValues(tenant));

// The box of a stored figure shows it as formatMoneyBox writes it; while its text is still that
// one the box is untouched and gives back the stored number itself, so that opening and saving a
// lease changes nothing, also a figure a typed text cannot carry («333,333» is refused).
// `shown`: a Map of { text, n } by box, each property's and expense's by its key.
const shownFor = (shown, locale, box, n) => {
  if (typeof n !== 'number') return n;
  const text = formatMoneyBox(locale, n);
  shown.set(box, { text, n });
  return text;
};
const rentBox = (property) => `rent ${property?.key}`;
const expenseBox = (expense) => `expense ${expense?.key}`;
const showStored = (values, locale) => {
  const shown = new Map();
  const show = (box, n) => shownFor(shown, locale, box, n);
  return {
    shown,
    shownValues: {
      ...values,
      guaranty: show('guaranty', values.guaranty),
      guarantyPayback: show('guarantyPayback', values.guarantyPayback),
      properties: values.properties.map((property) => ({
        ...property,
        rent: show(rentBox(property), property.rent),
        expenses: property.expenses.map((expense) => ({
          ...expense,
          amount: show(expenseBox(expense), expense.amount)
        }))
      }))
    }
  };
};
const storedIfUntouched = (value, stored) =>
  stored && typeof value === 'string' && value === stored.text
    ? stored.n
    : value;
const storedWhereUntouched = (values, shown) => ({
  ...values,
  guaranty: storedIfUntouched(values.guaranty, shown.get('guaranty')),
  guarantyPayback: storedIfUntouched(
    values.guarantyPayback,
    shown.get('guarantyPayback')
  ),
  properties: values.properties?.map((property) => ({
    ...property,
    rent: storedIfUntouched(property.rent, shown.get(rentBox(property))),
    expenses: property.expenses?.map((expense) => ({
      ...expense,
      amount: storedIfUntouched(expense.amount, shown.get(expenseBox(expense)))
    }))
  }))
});
// The number a money box holds now, as the save reads it.
const boxNumber = (value, stored) =>
  readAmountBoxOrZero(storedIfUntouched(value, stored));

function Section({ label, visible = true, children }) {
  if (!visible) return children;
  return (
    <div className="pb-10">
      <div className="text-xl">{label}</div>
      <Separator className="mt-1 mb-2" />
      {children}
    </div>
  );
}

// Wave-26: simplified property-level handover dates collapsible.
//   - Renders ONLY the property entry/exit dates (no more duplicate per-
//     expense inputs — each expense manages its own dates inside its own
//     card now).
//   - Closed by default. Auto-opens only when current values differ from
//     the lease's own begin/end (i.e. there's actually a handover gap).
function PropertyHandoverDates({ index, property, beginDate, endDate, readOnly, register, setValue, onWindowGiven, t }) {
  const custom =
    (property.entryDate && property.entryDate !== beginDate) ||
    (property.exitDate && property.exitDate !== endDate);
  const [open, setOpen] = useState(!!custom);

  // The engine bills each term against the PER-PROPERTY window, not the lease
  // window (1_base.ts:1003). So a lease date moved outward while entry/exit
  // stays put produces months that are created, shown as «paid», and billed
  // €0 — invisible everywhere because countMonthNotPaid stays 0. A window that
  // reached a lease date follows it when the date is changed (the form's
  // `followLeaseDates` effect); a SHORTER window the landlord made on purpose is
  // legitimate (mid-lease handover), so warn + offer the fix rather than forcing it.
  const _m = (d) => (d ? moment(d) : null);
  // Count months ARITHMETICALLY. `diff(…,'months')` counts whole ELAPSED months
  // and loses one whenever the day-of-month doesn't reach — and month-end lease
  // dates are the norm here, because onLeaseChange computes
  // `endDate = beginDate + duration − 1 second`. Measured: begin 2026-01-31 with
  // entry 2026-02-01 gave diff=0, so the banner rendered NOTHING while January
  // genuinely bills €0; (endDate 2027-01-30, exit 2026-10-31) said 2 when 3
  // months are unbilled. The engine filters per term at MONTH granularity
  // (1_base.ts:1008 `isBetween(entry, exit, 'months', '[]')`), so the calendar-
  // month gap is the right unit.
  const _monthIndex = (d) => {
    const m = _m(d);
    return m ? m.year() * 12 + m.month() : null;
  };
  const lateEntry =
    property.entryDate && beginDate && _m(property.entryDate).isAfter(_m(beginDate), 'month');
  const earlyExit =
    property.exitDate && endDate && _m(property.exitDate).isBefore(_m(endDate), 'month');
  const unbilledMonths = (() => {
    let n = 0;
    if (lateEntry) n += _monthIndex(property.entryDate) - _monthIndex(beginDate);
    if (earlyExit) n += _monthIndex(endDate) - _monthIndex(property.exitDate);
    return n;
  })();

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="text-xs text-muted-foreground -ml-2" data-cy={`customizeDates-${index}`}>
          {open ? <LuChevronDown className="size-3 mr-1" /> : <LuChevronRight className="size-3 mr-1" />}
          {t('Mid-lease handover dates')}
        </Button>
      </CollapsibleTrigger>
      {unbilledMonths > 0 && !readOnly && (
        <div className="mb-2 ml-1 rounded-md border border-oxide/40 bg-oxide-tint/40 p-2.5 text-sm text-ink">
          <div className="font-medium">
            {t('{{count}} month(s) of this lease will be billed 0 €', {
              count: unbilledMonths
            })}
          </div>
          <div className="mt-1 text-label text-ink-muted">
            {t(
              "This property's occupancy window is narrower than the lease, so months outside it produce a rent of 0 € and still show as paid. Correct if this is not a mid-lease handover."
            )}
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="mt-2"
            onClick={() => {
              setValue(`properties.${index}.entryDate`, beginDate);
              setValue(`properties.${index}.exitDate`, endDate);
              onWindowGiven(index, { entryDate: beginDate, exitDate: endDate });
              setOpen(true);
            }}
          >
            {t('Match the lease dates')}
          </Button>
        </div>
      )}
      <CollapsibleContent>
        <p className="text-xs text-muted-foreground mb-2 ml-1">
          {t(
            "Defaults to the lease's start and end. Set only if this property's occupancy starts later or ends earlier than the lease."
          )}
        </p>
        <div className="sm:flex sm:gap-2">
          <div className="space-y-2 flex-1">
            <Label htmlFor={`properties.${index}.entryDate`}>{t('Occupancy starts')}</Label>
            <Input id={`properties.${index}.entryDate`} type="date" min={beginDate} max={endDate} disabled={!property._id || readOnly} {...register(`properties.${index}.entryDate`)} />
          </div>
          <div className="space-y-2 flex-1">
            <Label htmlFor={`properties.${index}.exitDate`}>{t('Occupancy ends')}</Label>
            <Input id={`properties.${index}.exitDate`} type="date" min={beginDate} max={endDate} disabled={!property._id || readOnly} {...register(`properties.${index}.exitDate`)} />
          </div>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

// Wave-26: each expense renders as a self-contained card with title /
// amount / explicit Frequency dropdown, plus a "Custom date range"
// collapsible (closed by default) for when this expense applies only to a
// sub-period of the lease. The Frequency dropdown replaces the silent
// "[One-time]"/"[Monthly]" badge that previously toggled based on whether
// beginDate equaled endDate without giving the user any control.
function ExpenseCard({
  index,
  ei,
  expense,
  property,
  beginDate,
  endDate,
  readOnly,
  register,
  setValue,
  errors,
  t
}) {
  // "One-time" is when begin === end (a single day's charge). "Monthly" is
  // anything spanning more than a day. We treat empty dates as "Monthly"
  // and default to the lease range.
  const isOneTime = !!(
    expense.beginDate &&
    expense.endDate &&
    expense.beginDate === expense.endDate
  );
  const customRange =
    (expense.beginDate && expense.beginDate !== beginDate) ||
    (expense.endDate && expense.endDate !== endDate);
  const [rangeOpen, setRangeOpen] = useState(!!customRange);

  const onFrequencyChange = (val) => {
    if (val === 'one-time') {
      // Pin both dates to the lease begin so the user only has one date to
      // think about; they can change it via the custom range collapsible.
      setValue(`properties.${index}.expenses.${ei}.beginDate`, beginDate || '');
      setValue(`properties.${index}.expenses.${ei}.endDate`, beginDate || '');
    } else {
      // Restore the lease range so the expense applies for the whole lease.
      setValue(`properties.${index}.expenses.${ei}.beginDate`, beginDate || '');
      setValue(`properties.${index}.expenses.${ei}.endDate`, endDate || '');
    }
  };

  return (
    <div className="ml-2 mb-2 p-3 border rounded-md bg-muted/30">
      <div className="flex justify-between items-center mb-2">
        <div className="text-sm font-medium">
          {expense.title?.trim() || t('Recurring expense')}
        </div>
        {!readOnly && (
          <Button type="button" variant="ghost" size="icon" onClick={() => {
            const exps = [...property.expenses];
            exps.splice(ei, 1);
            setValue(`properties.${index}.expenses`, exps);
          }} aria-label={t('Delete')}>
            <LuTrash2 className="size-3" />
          </Button>
        )}
      </div>
      <div className="sm:flex sm:gap-2 mb-2">
        <div className="space-y-1 flex-1">
          <Label htmlFor={`properties.${index}.expenses.${ei}.title`}>{t('Title')}</Label>
          <Input id={`properties.${index}.expenses.${ei}.title`} disabled={!property._id || readOnly} {...register(`properties.${index}.expenses.${ei}.title`)} />
        </div>
        <div className="space-y-1 sm:w-1/4">
          <Label htmlFor={`properties.${index}.expenses.${ei}.amount`}>{t('Amount')}</Label>
          <Input id={`properties.${index}.expenses.${ei}.amount`} type="text" inputMode="decimal" disabled={!property._id || readOnly} {...register(`properties.${index}.expenses.${ei}.amount`)} />
          {errors?.properties?.[index]?.expenses?.[ei]?.amount && <p className="text-sm text-destructive">{t(errors.properties[index].expenses[ei].amount.message)}</p>}
        </div>
        <div className="space-y-1 sm:w-1/4">
          <Label>{t('Frequency')}</Label>
          <Select
            value={isOneTime ? 'one-time' : 'monthly'}
            onValueChange={onFrequencyChange}
            disabled={!property._id || readOnly}
          >
            <SelectTrigger><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="monthly">{t('Monthly')}</SelectItem>
              <SelectItem value="one-time">{t('One-time')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <Collapsible open={rangeOpen} onOpenChange={setRangeOpen}>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="text-xs text-muted-foreground -ml-2">
            {rangeOpen ? <LuChevronDown className="size-3 mr-1" /> : <LuChevronRight className="size-3 mr-1" />}
            {t('Custom date range')}
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <p className="text-xs text-muted-foreground mb-2 ml-1">
            {t(
              "Defaults to the lease's range. Set only if this expense applies to a sub-period of the lease."
            )}
          </p>
          <div className="sm:flex sm:gap-2">
            <div className="space-y-1 flex-1">
              <Label htmlFor={`properties.${index}.expenses.${ei}.beginDate`}>{t('From')}</Label>
              <Input id={`properties.${index}.expenses.${ei}.beginDate`} type="date" min={beginDate} max={endDate} disabled={!property._id || readOnly} {...register(`properties.${index}.expenses.${ei}.beginDate`)} />
            </div>
            <div className="space-y-1 flex-1">
              <Label htmlFor={`properties.${index}.expenses.${ei}.endDate`}>{t('To')}</Label>
              <Input id={`properties.${index}.expenses.${ei}.endDate`} type="date" min={beginDate} max={endDate} disabled={!property._id || readOnly} {...register(`properties.${index}.expenses.${ei}.endDate`)} />
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function LeaseContractForm({ tenant, leases = [], properties: propertyItems = [], readOnly, onSubmit }) {
  const { t } = useTranslation('common');
  const [contractDuration, setContractDuration] = useState();

  useEffect(() => {
    const lease = tenant?.lease;
    if (lease) {
      setContractDuration(moment.duration(lease.numberOfTerms, lease.timeRange));
    } else {
      setContractDuration(undefined);
    }
  }, [tenant?.lease]);

  const initialValues = useMemo(() => initValues(tenant), [tenant]);
  const locale = useContext(StoreContext)?.organization?.selected?.locale;
  const { shown, shownValues } = useMemo(
    () => showStored(initialValues, locale),
    [initialValues, locale]
  );
  // Read by the resolver through a ref: useForm keeps the resolver of its first render.
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const resolver = useMemo(() => {
    const zod = zodResolver(schema);
    return (values, context, options) =>
      zod(storedWhereUntouched(values, shownRef.current), context, options);
  }, []);

  const {
    register,
    handleSubmit,
    control,
    watch,
    setValue,
    getValues,
    formState: { errors, isSubmitting }
  } = useForm({
    resolver,
    defaultValues: shownValues,
    values: shownValues
  });

  const { fields: propertyFields, append: appendProperty, remove: removeProperty } = useFieldArray({ control, name: 'properties' });

  const leaseId = watch('leaseId');
  const beginDate = watch('beginDate');
  const endDate = watch('endDate');
  const terminated = watch('terminated');
  const properties = watch('properties');

  // The apartments' own windows follow a lease date that is moved (utils/leaseWindows.js).
  // `windowState` says, for every window side, whether it follows the lease and the date it
  // was given: decided when the form is loaded (opening it, and again when the tenant is read
  // anew after a save) — loading is a starting point, not a change. `lastDates` is the last
  // complete date each lease field held: a field emptied or half typed changes nothing.
  const windowState = useRef({});
  const lastDates = useRef({ beginDate: initialValues.beginDate, endDate: initialValues.endDate });
  useEffect(() => {
    const loaded = { beginDate: initialValues.beginDate, endDate: initialValues.endDate };
    windowState.current = loadWindowState(initialValues.properties, loaded);
    lastDates.current = loaded;
  }, [initialValues]);
  useEffect(() => {
    const next = { beginDate, endDate };
    const followed = followLeaseDates(windowState.current, getValues('properties'), lastDates.current, next);
    followed.edits.forEach(({ name, value }) => setValue(name, value));
    windowState.current = followed.state;
    lastDates.current = rememberLeaseDates(lastDates.current, next);
  }, [beginDate, endDate, getValues, setValue]);
  // An apartment's window was set to the lease's dates (the button, choosing the apartment,
  // adding one): it follows them from now on.
  const onWindowGiven = useCallback((index, given) => {
    windowState.current = givenWindow(windowState.current, getValues(`properties.${index}.key`), given);
  }, [getValues]);

  const availableLeases = useMemo(() =>
    leases.map(({ _id, name, active }) => ({ id: _id, value: _id, label: name, disabled: !active })),
    [leases]
  );

  const availableProperties = useMemo(() => {
    const currentProps = tenant?.properties?.map(({ propertyId }) => propertyId) || [];
    return [
      { id: '', label: '', value: '' },
      ...propertyItems.map(({ _id, name, status, occupantLabel, atakNumber }) => ({
        id: _id, value: _id,
        // Include ΑΤΑΚ so same-floor apartments with near-identical names are
        // distinguishable in the picker (a wrong pick attaches the property to
        // the wrong renter). Legacy properties without an ΑΤΑΚ omit the segment.
        label: t('{{name}}{{atak}} - {{status}}', {
          name,
          atak: atakNumber ? ` · ${t('ATAK')} ${atakNumber}` : '',
          status: status === 'occupied'
            ? !currentProps.includes(_id) ? t('occupied by {{tenantName}}', { tenantName: occupantLabel }) : t('occupied by current tenant')
            : t('vacant')
        })
      }))
    ];
  }, [t, tenant?.properties, propertyItems]);

  const onLeaseChange = useCallback((val) => {
    setValue('leaseId', val);
    const lease = leases.find(({ _id }) => _id === val);
    if (lease) {
      setContractDuration(moment.duration(lease.numberOfTerms, lease.timeRange));
      if (beginDate) {
        const newEnd = moment(beginDate).add(moment.duration(lease.numberOfTerms, lease.timeRange)).subtract(1, 'second');
        setValue('endDate', newEnd.format('YYYY-MM-DD'));
      }
    }
  }, [leases, setValue, beginDate]);

  const onPropertyChange = useCallback((val, index) => {
    const property = propertyItems.find(({ _id }) => _id === val);
    setValue(`properties.${index}._id`, val);
    if (property) {
      // the price is a stored figure: shown as one, and given back as it is while untouched
      setValue(
        `properties.${index}.rent`,
        shownFor(
          shownRef.current,
          locale,
          rentBox({ key: getValues(`properties.${index}.key`) }),
          storedFigure(property.price || 0)
        )
      );
      setValue(`properties.${index}.entryDate`, beginDate);
      setValue(`properties.${index}.exitDate`, endDate);
      onWindowGiven(index, { entryDate: beginDate, exitDate: endDate });
    }
  }, [propertyItems, setValue, getValues, locale, beginDate, endDate, onWindowGiven]);

  const _onSubmit = useCallback(async (lease) => {
    await onSubmit({
      leaseId: lease.leaseId,
      frequency: leases.find(({ _id }) => _id === lease.leaseId)?.timeRange,
      beginDate: lease.beginDate ? moment(lease.beginDate).format('DD/MM/YYYY') : '',
      endDate: lease.endDate ? moment(lease.endDate).format('DD/MM/YYYY') : '',
      terminationDate: lease.terminationDate ? moment(lease.terminationDate).format('DD/MM/YYYY') : '',
      guaranty: lease.guaranty || 0,
      guarantyPayback: lease.guarantyPayback || 0,
      properties: lease.properties
        .filter((p) => !!p._id)
        .map((p) => ({
          propertyId: p._id,
          rent: p.rent,
          expenses: p.expenses?.map((e) => ({
            ...e,
            beginDate: e.beginDate ? moment(e.beginDate).format('DD/MM/YYYY') : '',
            endDate: e.endDate ? moment(e.endDate).format('DD/MM/YYYY') : ''
          })) || [],
          entryDate: p.entryDate ? moment(p.entryDate).format('DD/MM/YYYY') : '',
          exitDate: p.exitDate ? moment(p.exitDate).format('DD/MM/YYYY') : ''
        }))
    });
  }, [onSubmit, leases]);

  return (
    <form onSubmit={handleSubmit(_onSubmit)} autoComplete="off">
      {terminated && (
        <Section label={t('Termination')}>
          <div className="space-y-2 mb-2">
            <Label htmlFor="terminationDate">{t('Termination date')}</Label>
            <Input id="terminationDate" type="date" min={beginDate} max={endDate} disabled={readOnly} {...register('terminationDate')} />
            {errors.terminationDate && <p className="text-sm text-destructive">{t(errors.terminationDate.message)}</p>}
          </div>
          <div className="space-y-2">
            <Label htmlFor="guarantyPayback">{t('Amount of the deposit refund')}</Label>
            <Input id="guarantyPayback" type="text" inputMode="decimal" disabled={readOnly} {...register('guarantyPayback')} />
            {errors.guarantyPayback && <p className="text-sm text-destructive">{t(errors.guarantyPayback.message)}</p>}
          </div>
        </Section>
      )}

      <Section label={t('Lease')} visible={!tenant?.stepperMode}>
        <div className="space-y-2 mb-2">
          <Label>{t('Lease')}</Label>
          {availableLeases.length === 0 ? (
            <p className="text-sm text-muted-foreground p-2 border rounded-md bg-muted">
              {t('No contracts found. Go to Settings > Contracts to create one.')}
            </p>
          ) : (
            <Select value={leaseId} onValueChange={onLeaseChange} disabled={readOnly}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {availableLeases.map((l) => (
                  <SelectItem key={l.id} value={l.value} disabled={l.disabled}>{l.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          {errors.leaseId && <p className="text-sm text-destructive">{errors.leaseId.message}</p>}
        </div>
        <div className="sm:flex sm:gap-2 mb-2">
          <div className="space-y-2 flex-1">
            <Label htmlFor="beginDate">{t('Start date')}</Label>
            <Input id="beginDate" type="date" disabled={!leaseId || readOnly} {...register('beginDate')} />
            {errors.beginDate && <p className="text-sm text-destructive">{errors.beginDate.message}</p>}
          </div>
          <div className="space-y-2 flex-1">
            <Label htmlFor="endDate">{t('End date')}</Label>
            <Input id="endDate" type="date" disabled={!leaseId || readOnly} {...register('endDate')} />
            {errors.endDate && <p className="text-sm text-destructive">{t(errors.endDate.message)}</p>}
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="guaranty">{t('Deposit')}</Label>
          <Input id="guaranty" type="text" inputMode="decimal" disabled={!leaseId || readOnly} {...register('guaranty')} />
          {errors.guaranty && <p className="text-sm text-destructive">{t(errors.guaranty.message)}</p>}
        </div>
      </Section>

      <Section label={t('Properties')}>
        {(errors.properties?.message || errors.properties?.root?.message) && <p className="text-sm text-destructive">{t(errors.properties?.message || errors.properties?.root?.message)}</p>}
        {propertyFields.map((field, index) => (
          <div key={field.id} className="mb-4 p-4 border rounded-md">
            <div className="flex justify-between items-center mb-2">
              <div className="font-medium">{t('Property #{{count}}', { count: index + 1 })}</div>
              {!readOnly && propertyFields.length > 1 && (
                <Button type="button" variant="ghost" size="icon" onClick={() => removeProperty(index)} aria-label={t('Delete')}>
                  <LuTrash2 className="size-4" />
                </Button>
              )}
            </div>
            <div className="sm:flex sm:gap-2 mb-2">
              <div className="space-y-2 md:w-3/4">
                <Label>{t('Property')}</Label>
                <Select value={properties?.[index]?._id || ''} onValueChange={(val) => onPropertyChange(val, index)} disabled={readOnly}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {availableProperties.filter((p) => p.value).map((p) => (
                      <SelectItem key={p.id} value={p.value}>{p.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {errors.properties?.[index]?._id && <p className="text-sm text-destructive">{errors.properties[index]._id.message}</p>}
              </div>
              <div className="space-y-2 md:w-1/6">
                <Label htmlFor={`properties.${index}.rent`}>{t('Rent')}</Label>
                <Input id={`properties.${index}.rent`} type="text" inputMode="decimal" disabled={!properties?.[index]?._id || readOnly} {...register(`properties.${index}.rent`)} />
                {errors.properties?.[index]?.rent && <p className="text-sm text-destructive">{t(errors.properties[index].rent.message)}</p>}
                {/* Rent 0 is what an emptied box is read as here (readAmountBoxOrZero, min 0),
                    and the server also permits it (occupantmanager.ts:896, min 0).
                    Measured on the live realm: a tenant created with rent 0 comes
                    back with an EMPTY rents array — the lease silently bills
                    nothing for its whole duration and no surface says why. A €0
                    caretaker/family lease is legitimate, so warn rather than block,
                    but state the consequence. */}
                {properties?.[index]?._id &&
                  boxNumber(properties?.[index]?.rent, shown.get(rentBox(properties?.[index]))) === 0 && (
                    <p className="text-label text-oxide">
                      {t(
                        'Rent 0 — this lease will bill nothing for its whole duration and no rent rows are produced. Set a rent unless this is deliberate.'
                      )}
                    </p>
                  )}
              </div>
            </div>

            <PropertyHandoverDates
              index={index}
              property={properties?.[index] || {}}
              beginDate={beginDate}
              endDate={endDate}
              readOnly={readOnly}
              register={register}
              setValue={setValue}
              onWindowGiven={onWindowGiven}
              t={t}
            />

            {properties?.[index]?.expenses?.length > 0 && (
              <div className="text-xs text-muted-foreground mt-3 mb-2 uppercase tracking-wide">
                {t('Recurring expenses')}
              </div>
            )}
            {properties?.[index]?.expenses?.map((expense, ei) => (
              <ExpenseCard
                key={expense.key || ei}
                index={index}
                ei={ei}
                expense={expense}
                property={properties[index]}
                beginDate={beginDate}
                endDate={endDate}
                readOnly={readOnly}
                register={register}
                setValue={setValue}
                errors={errors}
                t={t}
              />
            ))}
            {!readOnly && (
              <Button type="button" variant="outline" size="sm" className="mt-1" onClick={() => {
                const exps = [...(properties?.[index]?.expenses || []), { ...emptyExpense(), beginDate, endDate }];
                setValue(`properties.${index}.expenses`, exps);
              }}>
              <LuPlus className="size-3 mr-1" />{t('Add expense')}
              </Button>
            )}
          </div>
        ))}
        {!readOnly && (
          <Button type="button" variant="outline" onClick={() => {
            const added = { ...emptyProperty(), expenses: [], entryDate: beginDate, exitDate: endDate };
            appendProperty(added);
            windowState.current = givenWindow(windowState.current, added.key, added);
          }} data-cy="addPropertiesItem">
            <LuPlus className="size-4 mr-1" />{t('Add a property')}
          </Button>
        )}
      </Section>

      {!readOnly && (
        <Button type="submit" disabled={isSubmitting} data-cy="submit">
          {!isSubmitting ? t('Save') : t('Saving')}
        </Button>
      )}
    </form>
  );
}

export default LeaseContractForm;
