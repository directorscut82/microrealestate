import { useContext, useMemo, useRef } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { formatMoneyBox, readAmountBox } from '../../utils/numberformat';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Separator } from '../ui/separator';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../ui/select';
import PropertyIcon from './PropertyIcon';
import { StoreContext } from '../../store';
import types from './types';
import useTranslation from 'next-translate/useTranslation';
import {
  isValidATAK,
  isValidDEH,
  isValidGreekPostalCode,
  isValidPhone,
  optionalFormat
} from '../../utils/fieldvalidators';

// Same NaN trap as `rent` below: z.coerce.number() maps 'abc' to NaN and zod then
// prints «Expected number, received nan» in English on the Greek UI. Typing letters in
// Surface / Land surface hit exactly that. Non-numeric -> undefined, which for an
// OPTIONAL field means "not provided" and passes, matching prior behaviour for empty.
const optionalNumber = z.preprocess(
  (v) => {
    if (v === '' || v == null) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  },
  z.coerce.number().min(0).max(1000000).optional()
);

const schema = z.object({
  type: z.string().trim().min(1).max(60),
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).optional(),
  surface: optionalNumber,
  landSurface: optionalNumber,
  phone: z
    .string()
    .trim()
    .max(60)
    .optional()
    .refine(optionalFormat(isValidPhone), {
      message: 'This is not a valid phone number'
    }),
  digicode: z.string().trim().max(60).optional(),
  // ΑΤΑΚ is an IDENTITY KEY: it carries a unique partial index and the building
  // auto-link matches on its first 6 characters, so a malformed value silently
  // attaches the property to the wrong building — or to none — and later E9 imports
  // cannot find it.
  atakNumber: z
    .string()
    .trim()
    .max(60)
    .optional()
    .refine(optionalFormat(isValidATAK), {
      message: 'ATAK must be exactly 11 digits'
    }),
  // ΔΕΗ number is an E9-import matching key — garbage here matches the wrong unit.
  dehNumber: z
    .string()
    .trim()
    .max(60)
    .optional()
    .refine(optionalFormat(isValidDEH), {
      message: 'DEH number must be 9 digits'
    }),
  eydapNumber: z.string().trim().max(60).optional(),
  telecomNumber: z.string().trim().max(60).optional(),
  energyClass: z.string().trim().max(60).optional(),
  energyCertNumber: z.string().trim().max(60).optional(),
  // Wave-24 A16: schema persists these fields but the UI never rendered
  // them, so the API guard for future-dated issueDates was unreachable.
  // Issue date is HTML `date` (YYYY-MM-DD) — converted to ISO at submit.
  energyCertIssueDate: z.string().trim().max(20).optional(),
  energyCertInspectorNumber: z.string().trim().max(60).optional(),
  address: z.object({
    street1: z.string().trim().max(200).optional(),
    street2: z.string().trim().max(200).optional(),
    city: z.string().trim().max(120).optional(),
    zipCode: z
      .string()
      .trim()
      .max(30)
      .optional()
      .refine(optionalFormat(isValidGreekPostalCode), {
        message: 'Postal code must be 5 digits'
      }),
    state: z.string().trim().max(120).optional(),
    country: z.string().trim().max(120).optional()
  }),
  // An EMPTY rent box coerced to 0 and saved silently as price 0, then re-rendered
  // blank (property?.price || ''), so the landlord could not see that the rent had
  // been zeroed. Treat '' as missing and say so instead.
  // z.coerce.number() turns '' and 'abc' into NaN BEFORE required_error can fire, so
  // the field rendered zod's raw English internals — «Expected number, received nan» —
  // on the Greek UI. Reject non-numerics in the preprocessor instead, so that empty
  // produces the translated message. Verified against real zod:
  //   ''/null -> «Το ενοίκιο είναι υποχρεωτικό»; '400' -> 400; 0 -> 0
  // A text box now, read as the app's other amount boxes read a typed amount (readAmountBox:
  // «1.200» is 1200); as a number box the browser read the thousands dot as a decimal point
  // («1.200» was stored 1,20 €). A text that is not an amount ('abc', «1.2.3,45»): «Invalid
  // format».
  rent: z.preprocess(
    (v) => {
      if (v === '' || v == null) return undefined;
      return readAmountBox(v);
    },
    z
      .number({
        required_error: 'Rent is required',
        invalid_type_error: 'Invalid format'
      })
      .min(0)
      .max(10000000)
  )
});

const resolveProperty = zodResolver(schema);

// What the rent box shows for the stored price (formatMoneyBox), and what it gives back while that
// text is still in it: the price the form sent before, so that opening and saving changes nothing
// (a third decimal; a figure kept as text: «123.456» is 123.456, never read as typed). No price
// or 0: an empty box, refused as before.
const storedRent = (locale, price) => {
  if (!price) return { text: '', n: undefined };
  const n = Number(price);
  return Number.isFinite(n)
    ? { text: formatMoneyBox(locale, n), n }
    : { text: String(price), n: undefined };
};

function Section({ label, children }) {
  return (
    <section className="pb-12">
      <div className="text-label uppercase tracking-wide text-ink-muted mb-2">
        {label}
      </div>
      <Separator className="mb-5" />
      <div className="space-y-4">{children}</div>
    </section>
  );
}

// Two-column field row on md+ viewports. Greek labels need more room
// than English so we never go to 3- or 4-col grids; long forms simply
// scroll instead. items-end: when one label wraps to two lines (e.g.
// «Ημερομηνία έκδοσης πιστοποιητικού ενεργειακής απόδοσης») and its
// neighbor doesn't, the INPUTS stay on one shared baseline instead of the
// shorter field floating up mid-row.
function Row({ children }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 items-end">
      {children}
    </div>
  );
}

// `Field` renders its own validation error, so a rule can never exist without a
// place to show it — a form that refuses to save while displaying nothing is the
// worst failure mode here. `name` is a path: 'address.zipCode' resolves through the
// nested errors object.
function Field({ children, name, errors, t }) {
  const err = name
    ? String(name)
        .split('.')
        .reduce((acc, k) => (acc ? acc[k] : undefined), errors)
    : undefined;
  return (
    <div className="space-y-1.5">
      {children}
      {err?.message && (
        <p className="text-label text-oxide">{t ? t(err.message) : err.message}</p>
      )}
    </div>
  );
}

const PropertyForm = ({ property, onSubmit }) => {
  const { t } = useTranslation('common');
  // the organisation's locale, as the app writes its amounts (NumberFormat, ExpenseFormDialog)
  const locale = useContext(StoreContext)?.organization?.selected?.locale;
  const shownRent = useMemo(
    () => storedRent(locale, property?.price),
    [locale, property?.price]
  );
  const shownRentRef = useRef(shownRent);
  shownRentRef.current = shownRent;

  const initialValues = useMemo(
    () => ({
      type: property?.type || '',
      name: property?.name || '',
      description: property?.description || '',
      surface: property?.surface || '',
      landSurface: property?.landSurface || '',
      phone: property?.phone || '',
      digicode: property?.digicode || '',
      atakNumber: property?.atakNumber || '',
      dehNumber: property?.dehNumber || '',
      eydapNumber: property?.eydapNumber || '',
      telecomNumber: property?.telecomNumber || '',
      energyClass: property?.energyCertificate?.energyClass || '',
      energyCertNumber: property?.energyCertificate?.number || '',
      energyCertIssueDate: property?.energyCertificate?.issueDate
        ? String(property.energyCertificate.issueDate).substring(0, 10)
        : '',
      energyCertInspectorNumber:
        property?.energyCertificate?.inspectorNumber || '',
      address: property?.address || {
        street1: '',
        street2: '',
        city: '',
        zipCode: '',
        state: '',
        country: ''
      },
      rent: shownRent.text
    }),
    [property, shownRent]
  );

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors, isSubmitting }
  } = useForm({
    resolver: (values, context, options) =>
      resolveProperty(
        {
          ...values,
          rent:
            values.rent === shownRentRef.current.text
              ? shownRentRef.current.n
              : values.rent
        },
        context,
        options
      ),
    defaultValues: initialValues,
    values: initialValues
  });

  const typeValue = watch('type');

  const propertyTypes = useMemo(
    () =>
      types.map((type) => ({
        id: type.id,
        value: type.id,
        label: t(type.labelId),
        type: type.id
      })),
    [t]
  );

  return (
    <form onSubmit={handleSubmit((data) => {
      const {
        energyClass,
        energyCertNumber,
        energyCertIssueDate,
        energyCertInspectorNumber,
        atakNumber,
        dehNumber,
        eydapNumber,
        telecomNumber,
        ...rest
      } = data;
      const hasEnergyData =
        energyClass ||
        energyCertNumber ||
        energyCertIssueDate ||
        energyCertInspectorNumber;
      onSubmit({
        ...rest,
        atakNumber,
        dehNumber,
        eydapNumber,
        telecomNumber,
        energyCertificate: hasEnergyData
          ? {
              ...(property?.energyCertificate || {}),
              energyClass: energyClass || '',
              number: energyCertNumber || '',
              issueDate: energyCertIssueDate || undefined,
              inspectorNumber: energyCertInspectorNumber || ''
            }
          : undefined
      });
    })} autoComplete="off">
      <Section label={t('Property information')}>
        <Row>
          <Field>
            <Label>{t('Property Type')}</Label>
            <Select
              value={typeValue}
              onValueChange={(val) => setValue('type', val)}
            >
              <SelectTrigger>
                <SelectValue placeholder={t('Select a type')} />
              </SelectTrigger>
              <SelectContent>
                {propertyTypes.map((pt) => (
                  <SelectItem key={pt.id} value={pt.value}>
                    <div className="flex items-center gap-2">
                      <PropertyIcon type={pt.type} />
                      {pt.label}
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {errors.type && (
              <p className="text-label text-oxide">{errors.type.message}</p>
            )}
          </Field>
          <Field name="name" errors={errors} t={t}>
            <Label htmlFor="name">{t('Name')}</Label>
            <Input id="name" {...register('name')} />
            {errors.name && (
              <p className="text-label text-oxide">{errors.name.message}</p>
            )}
          </Field>
        </Row>
        <Field name="description" errors={errors} t={t}>
          <Label htmlFor="description">{t('Description')}</Label>
          <Input id="description" {...register('description')} />
        </Field>
        {/* Surface in m² applies to almost every property type — apartments,
            offices, stores, garages and parking spots all have a measurable
            footprint. Only mailboxes don't. Phone/digicode are physical-access
            fields that don't apply to parking or mailboxes. */}
        {typeValue !== 'letterbox' && (
          <Row>
            <Field name="surface" errors={errors} t={t}>
              <Label htmlFor="surface">{t('Surface')}</Label>
              <Input id="surface" type="number" {...register('surface')} />
            </Field>
            <Field name="landSurface" errors={errors} t={t}>
              <Label htmlFor="landSurface">{t('Land Surface')}</Label>
              <Input id="landSurface" type="number" {...register('landSurface')} />
            </Field>
          </Row>
        )}
        {['store', 'building', 'apartment', 'room', 'office', 'garage'].includes(
          typeValue
        ) && (
          <Row>
            <Field name="phone" errors={errors} t={t}>
              <Label htmlFor="phone">{t('Phone')}</Label>
              <Input id="phone" {...register('phone')} />
            </Field>
            <Field name="digicode" errors={errors} t={t}>
              <Label htmlFor="digicode">{t('Digicode')}</Label>
              <Input id="digicode" {...register('digicode')} />
            </Field>
          </Row>
        )}
        <Row>
          <Field name="atakNumber" errors={errors} t={t}>
            <Label htmlFor="atakNumber">{t('ATAK Number')}</Label>
            <Input id="atakNumber" {...register('atakNumber')} />
          </Field>
        </Row>
        <Row>
          <Field name="dehNumber" errors={errors} t={t}>
            <Label htmlFor="dehNumber">{t('DEH Number')}</Label>
            <Input id="dehNumber" {...register('dehNumber')} />
          </Field>
          <Field name="eydapNumber" errors={errors} t={t}>
            <Label htmlFor="eydapNumber">{t('EYDAP Number')}</Label>
            <Input id="eydapNumber" {...register('eydapNumber')} />
          </Field>
        </Row>
        <Row>
          {/* Telecom line (NOVA etc.), the third sibling of ΔΕΗ and ΕΥΔΑΠ. Added with
              the telecom_private expense type: a per-apartment telecom bill had no
              identifier on the apartment to match against, so that type could not be
              used for the case it exists for. */}
          <Field name="telecomNumber" errors={errors} t={t}>
            <Label htmlFor="telecomNumber">{t('Telecom Number')}</Label>
            <Input id="telecomNumber" {...register('telecomNumber')} />
          </Field>
        </Row>
        <Row>
          <Field name="energyClass" errors={errors} t={t}>
            <Label htmlFor="energyClass">{t('Energy Class')}</Label>
            <Input id="energyClass" {...register('energyClass')} />
          </Field>
          <Field name="energyCertNumber" errors={errors} t={t}>
            <Label htmlFor="energyCertNumber">{t('Energy Certificate')}</Label>
            <Input id="energyCertNumber" {...register('energyCertNumber')} />
          </Field>
        </Row>
        <Row>
          <Field name="energyCertIssueDate" errors={errors} t={t}>
            <Label htmlFor="energyCertIssueDate">
              {t('Energy Certificate Issue Date')}
            </Label>
            {/* API guard refuses dates in the future (wave-16). max=today
                stops the user from picking one in the date picker. */}
            <Input
              id="energyCertIssueDate"
              type="date"
              // lang='el' so the native date input's empty placeholder renders
              // 'ηη/μμ/εεεε' instead of the Latin 'dd/mm/yyyy' — the only Latin
              // text on an otherwise fully-Greek form.
              lang="el"
              max={new Date().toISOString().substring(0, 10)}
              {...register('energyCertIssueDate')}
            />
          </Field>
          <Field name="energyCertInspectorNumber" errors={errors} t={t}>
            <Label htmlFor="energyCertInspectorNumber">
              {t('Energy Inspector Number')}
            </Label>
            <Input
              id="energyCertInspectorNumber"
              {...register('energyCertInspectorNumber')}
            />
          </Field>
        </Row>
      </Section>
      <Section label={t('Address')}>
        <Field name="address.street1" errors={errors} t={t}>
          <Label htmlFor="address.street1">{t('Street 1')}</Label>
          <Input id="address.street1" {...register('address.street1')} />
        </Field>
        <Field name="address.street2" errors={errors} t={t}>
          <Label htmlFor="address.street2">{t('Street 2')}</Label>
          <Input id="address.street2" {...register('address.street2')} />
        </Field>
        <Row>
          <Field name="address.zipCode" errors={errors} t={t}>
            <Label htmlFor="address.zipCode">{t('Zip code')}</Label>
            <Input id="address.zipCode" {...register('address.zipCode')} />
          </Field>
          <Field name="address.city" errors={errors} t={t}>
            <Label htmlFor="address.city">{t('City')}</Label>
            <Input id="address.city" {...register('address.city')} />
          </Field>
        </Row>
        <Row>
          <Field name="address.state" errors={errors} t={t}>
            <Label htmlFor="address.state">{t('State')}</Label>
            <Input id="address.state" {...register('address.state')} />
          </Field>
          <Field name="address.country" errors={errors} t={t}>
            <Label htmlFor="address.country">{t('Country')}</Label>
            <Input id="address.country" {...register('address.country')} />
          </Field>
        </Row>
      </Section>
      <Section label={t('Rent')}>
        <Field name="rent" errors={errors} t={t}>
          <Label htmlFor="rent">{t('Rent excluding tax and expenses')}</Label>
          <Input id="rent" type="text" inputMode="decimal" {...register('rent')} />
        </Field>
      </Section>
      <div className="flex justify-end">
        <Button type="submit" disabled={isSubmitting} data-cy="submit">
          {!isSubmitting ? t('Save') : t('Saving')}
        </Button>
      </div>
    </form>
  );
};

export { schema as propertySchema };
export default PropertyForm;
