import { useEffect, useMemo } from 'react';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Button } from '../../ui/button';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Separator } from '../../ui/separator';
import { LuPlus, LuTrash2 } from 'react-icons/lu';
import { toast } from 'sonner';
import useTranslation from 'next-translate/useTranslation';
import { isValidAFM } from '../../../utils/fieldvalidators';

const PHONE_REGEX = /^[+0-9\s()-]{6,30}$/;
const optionalPhone = z
  .string()
  .trim()
  .max(30)
  .refine((v) => !v || PHONE_REGEX.test(v), { message: 'Invalid phone number' })
  .optional();

const contactSchema = z.object({
  contact: z.string().trim().min(1).max(200),
  // Wave-26: email made optional (empty strings allowed). Co-tenants are now
  // pre-filled into contacts as placeholders; landlords often only have a
  // name + ΑΦΜ for the spouse/secondary occupant. The form drops blank
  // co-tenant placeholders before submit (see _onSubmit), so legitimate
  // primary contacts are still expected to have emails in practice.
  email: z
    .string()
    .trim()
    .email()
    .max(200)
    .or(z.literal(''))
    .optional(),
  phone1: optionalPhone,
  phone2: optionalPhone,
  // Free-text note slot per contact. Useful for an alternative residence
  // ("lives in Athens during winter"), preferred contact times, language
  // preference, or anything the landlord wants to remember about them.
  notes: z.string().trim().max(2000, 'Notes: up to 2,000 characters.').optional()
});


const schema = z
  .object({
    // firstName/lastName carry no min() here: a BUSINESS has neither, only an
    // επωνυμία (companyName). The per-account-type requirements live in the
    // superRefine below — see the comment there before re-adding min(1).
    firstName: z.string().trim().max(120),
    lastName: z.string().trim().max(120),
    companyName: z.string().trim().max(200),
    // Tier D-Q1 + Tier C1: AFM required at full save and must pass the
    // checksum. The stepper auto-graduates to Tabs only when this validates.
    taxId: z
      .string()
      .trim()
      .regex(/^[0-9]{9}$/, 'AFM must be 9 digits')
      .refine(isValidAFM, { message: 'Invalid AFM checksum' }),
    phone: optionalPhone,
    email: z
      .string()
      .trim()
      .email()
      .max(200)
      .or(z.literal(''))
      .optional(),
    isCompany: z.string().min(1),
    legalRepresentative: z.string().trim().max(200, 'Legal representative: up to 200 characters.').optional(),
    legalStructure: z.string().trim().max(120).optional(),
    ein: z.string().trim().max(60, 'Employer Identification Number: up to 60 characters.').optional(),
    dos: z.string().trim().max(120, 'Administrative jurisdiction: up to 120 characters.').optional(),
    capital: z.string().trim().max(60, 'Capital: up to 60 characters.').optional(),
    contacts: z.array(contactSchema)
  })
  // Per-account-type requirements. A business identifies by a SINGLE επωνυμία
  // (which may legitimately be one word) plus a legal form — the latter is
  // hard-required by the server (occupantmanager.add: "legalForm is required
  // for legal-entity tenants"), so requiring it here turns an untranslated
  // 422 toast into an inline Greek field error.
  .superRefine((data, ctx) => {
    const required = (path) =>
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [path],
        message: 'Required'
      });
    if (data.isCompany === 'true') {
      if (!data.companyName) required('companyName');
      if (!data.legalStructure) required('legalStructure');
    } else {
      if (!data.firstName) required('firstName');
      if (!data.lastName) required('lastName');
    }
  });

const emptyContact = { contact: '', email: '', phone1: '', phone2: '', notes: '' };

const initValues = (tenant) => {
  const isCompany = !!tenant?.isCompany;
  // Parse existing 'name' into firstName/lastName for backward compat.
  // Never split a company's name — an επωνυμία is one field, and splitting it
  // is what made a one-word business name unsavable.
  let firstName = tenant?.firstName || '';
  let lastName = tenant?.lastName || '';
  if (!isCompany && !firstName && !lastName && tenant?.name) {
    const parts = tenant.name.trim().split(/\s+/);
    firstName = parts[0] || '';
    lastName = parts.slice(1).join(' ') || '';
  }

  return {
    firstName,
    lastName,
    companyName: isCompany ? tenant?.company || tenant?.name || '' : '',
    taxId: tenant?.taxId || '',
    phone: tenant?.phone || '',
    email: tenant?.email || '',
    isCompany: tenant?.isCompany ? 'true' : 'false',
    legalRepresentative: tenant?.manager || '',
    legalStructure: tenant?.legalForm || '',
    ein: tenant?.siret || '',
    dos: tenant?.rcs || '',
    capital: tenant?.capital || '',
    contacts: _buildInitialContacts(tenant)
  };
};

// Wave-26: build the contacts list with auto-prefilled placeholder rows for
// every co-tenant that doesn't already have a matching contact entry.
//   - Contact #1 is always present (existing contact[0], or empty for new).
//   - Each co-tenant whose name is NOT already in contacts[] gets an empty
//     placeholder row pre-filled with their name + ΑΦΜ as a hint in `notes`.
//     If the user leaves all editable fields empty on save, _onSubmit drops
//     the placeholder so blank rows don't pollute the database.
// Wave-26: dedup co-tenants against (a) their own ΑΦΜ — most reliable —
// and (b) a sorted-words name comparison so "ΔΟΚΙΜΗ ΜΑΡΙΑ" and
// "ΜΑΡΙΑ ΔΟΚΙΜΗ" are treated as the same person regardless of how the
// PDF parser ordered them. Always skip the primary tenant himself
// (he's typically present in coTenants[] from the import flow).
function _normalizeName(name) {
  return (name || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');
}

function _buildInitialContacts(tenant) {
  const existing = (tenant?.contacts || []).map(
    ({ contact, email, phone, phone1, phone2, notes }) => ({
      contact: contact || '',
      email: email || '',
      phone1: phone1 || phone || '',
      phone2: phone2 || '',
      notes: notes || ''
    })
  );
  const contacts = existing.length ? existing : [{ ...emptyContact }];

  // Seed the dedup sets with: every existing contact's normalized name +
  // ΑΦΜ-from-notes; the primary tenant's own name + taxId.
  const knownNames = new Set();
  const knownTaxIds = new Set();
  for (const c of contacts) {
    const norm = _normalizeName(c.contact);
    if (norm) knownNames.add(norm);
    const m = (c.notes || '').match(/ΑΦΜ:\s*([0-9A-Za-z]+)/);
    if (m) knownTaxIds.add(m[1]);
  }
  if (tenant?.name) knownNames.add(_normalizeName(tenant.name));
  if (tenant?.firstName || tenant?.lastName) {
    knownNames.add(
      _normalizeName(`${tenant.firstName || ''} ${tenant.lastName || ''}`)
    );
  }
  if (tenant?.taxId) knownTaxIds.add(tenant.taxId);

  for (const ct of tenant?.coTenants || []) {
    const name = (ct?.name || '').trim();
    const norm = _normalizeName(name);
    if (!name && !ct?.taxId) continue;
    if (ct?.taxId && knownTaxIds.has(ct.taxId)) continue;
    if (norm && knownNames.has(norm)) continue;
    contacts.push({
      contact: name,
      email: '',
      phone1: '',
      phone2: '',
      notes: ct?.taxId ? `ΑΦΜ: ${ct.taxId}` : ''
    });
    if (norm) knownNames.add(norm);
    if (ct?.taxId) knownTaxIds.add(ct.taxId);
  }
  return contacts;
}

export const validate = (tenant) => schema.parseAsync(initValues(tenant));

const TenantForm = ({ tenant, readOnly, onSubmit }) => {
  const { t } = useTranslation('common');

  const initialValues = useMemo(
    () => initValues(tenant),
    [tenant]
  );

  const {
    register,
    handleSubmit,
    control,
    watch,
    setValue,
    formState: { errors, isSubmitting }
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: initialValues,
    values: initialValues
  });

  const { fields, append, remove } = useFieldArray({
    control,
    name: 'contacts'
  });

  const isCompany = watch('isCompany');
  const stepperMode = tenant?.stepperMode;

  // Auto-prefill contact #1 with the primary tenant's name as the user
  // types it. Only runs when contact[0].contact is currently empty so we
  // never clobber a user edit (e.g. "Maria Dokimi (mother)"). For a business
  // the source is the επωνυμία, not first/last (which a business has none of).
  const watchedFirstName = watch('firstName');
  const watchedLastName = watch('lastName');
  const watchedCompanyName = watch('companyName');
  const watchedContact0 = watch('contacts.0.contact');
  useEffect(() => {
    if (watchedContact0 && watchedContact0.trim().length > 0) return;
    const fullName =
      isCompany === 'true'
        ? (watchedCompanyName || '').trim()
        : `${watchedFirstName || ''} ${watchedLastName || ''}`.trim();
    if (!fullName) return;
    setValue('contacts.0.contact', fullName, { shouldDirty: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchedFirstName, watchedLastName, watchedCompanyName, isCompany]);

  // Wave-26 round-3m: deduplicate the co-tenants list against the primary
  // tenant before rendering, so a single-renter case doesn't show the
  // primary tenant as their own συνενοικιαστής. Drops entries whose
  // ΑΦΜ matches the primary tenant's taxId, or whose normalized name
  // matches the primary tenant's normalized name.
  const visibleCoTenants = useMemo(() => {
    const list = tenant?.coTenants || [];
    if (!list.length) return [];
    const primaryNames = new Set(
      [
        tenant?.name,
        `${tenant?.firstName || ''} ${tenant?.lastName || ''}`
      ]
        .map(_normalizeName)
        .filter(Boolean)
    );
    const primaryTaxId = tenant?.taxId || null;
    return list.filter((ct) => {
      if (primaryTaxId && ct?.taxId === primaryTaxId) return false;
      const norm = _normalizeName(ct?.name || '');
      if (norm && primaryNames.has(norm)) return false;
      return true;
    });
  }, [tenant?.coTenants, tenant?.name, tenant?.firstName, tenant?.lastName, tenant?.taxId]);

  const _isCompanyAccount = isCompany === 'true';

  const _onSubmit = async (data) => {
    const isBusiness = data.isCompany === 'true';
    // A business is identified by its επωνυμία alone; a natural person by
    // first + last name. Never rebuild a company name out of firstName +
    // lastName — that is what forced a one-word επωνυμία through a
    // two-field min(1) gate it could never satisfy.
    const fullName = isBusiness
      ? data.companyName.trim()
      : `${data.firstName} ${data.lastName}`.trim();
    await onSubmit({
      name: fullName,
      firstName: isBusiness ? '' : data.firstName,
      lastName: isBusiness ? '' : data.lastName,
      taxId: data.taxId || '',
      phone: data.phone || '',
      email: data.email || '',
      isCompany: isBusiness,
      company: isBusiness ? fullName : '',
      manager: isBusiness ? data.legalRepresentative : fullName,
      legalForm: isBusiness ? data.legalStructure : '',
      siret: isBusiness ? data.ein : '',
      rcs: isBusiness ? data.dos : '',
      capital: isBusiness ? data.capital : '',
      // Wave-26: drop only rows the user never touched at all. A row that
      // carries a NAME is kept even with no channel — dropping it silently
      // (while the form re-prefills the name from firstName/lastName on the
      // next render) made the row look persisted when contacts[] was empty.
      contacts: data.contacts
        .filter(
          ({ contact, email, phone1, phone2, notes }) =>
            !!(contact || email || phone1 || phone2 || notes)
        )
        .map(({ contact, email, phone1, phone2, notes }) => ({
          contact,
          email,
          phone1,
          phone2,
          notes: notes || ''
        }))
    });
  };

  // Any zodResolver rejection on a field whose error node is off-screen (the
  // business branch collapses when isCompany flips, contacts sit far below the
  // fold) used to make Αποθήκευση a silent no-op: no toast, no scroll, no red
  // text. Surface one toast so the click is never swallowed.
  const _onInvalid = () => {
    toast.error(t('Please correct the highlighted fields'));
  };

  return (
    <form onSubmit={handleSubmit(_onSubmit, _onInvalid)} autoComplete="off">
      {!stepperMode && (
        <div className="pb-4">
          <div className="text-xl">{t('Tenant information')}</div>
          <Separator className="mt-1 mb-2" />
        </div>
      )}
      <div className="space-y-4">
        {_isCompanyAccount ? (
          // A business has ONE name (επωνυμία). Asking a company for a
          // "first" and "last" name both contradicted the label and made a
          // one-word επωνυμία unsavable.
          <div className="space-y-2">
            <Label htmlFor="companyName">{t('Company name')}</Label>
            <Input id="companyName" disabled={readOnly} {...register('companyName')} />
            {errors.companyName && <p className="text-sm text-destructive">{t(errors.companyName.message)}</p>}
          </div>
        ) : (
          <div className="sm:flex sm:gap-2">
            <div className="space-y-2 flex-1">
              <Label htmlFor="firstName">{t('First name')}</Label>
              <Input id="firstName" disabled={readOnly} {...register('firstName')} />
              {errors.firstName && <p className="text-sm text-destructive">{t(errors.firstName.message)}</p>}
            </div>
            <div className="space-y-2 flex-1">
              <Label htmlFor="lastName">{t('Last name')}</Label>
              <Input id="lastName" disabled={readOnly} {...register('lastName')} />
              {errors.lastName && <p className="text-sm text-destructive">{t(errors.lastName.message)}</p>}
            </div>
          </div>
        )}
        <div className="space-y-2 sm:w-1/2">
          <Label htmlFor="taxId">{t('Tax ID')}</Label>
          <Input id="taxId" disabled={readOnly} {...register('taxId')} />
          {errors.taxId && <p className="text-sm text-destructive">{t(errors.taxId.message)}</p>}
        </div>
        {visibleCoTenants.length > 0 && (
          <div className="space-y-2">
            <Label>{t('Co-tenants')}</Label>
            <div className="border rounded-md p-3 space-y-2">
              {visibleCoTenants.map((ct, i) => (
                <div key={i} className="text-sm flex justify-between">
                  <span>{ct.name}</span>
                  {ct.taxId ? (
                    <span className="text-muted-foreground">
                      ΑΦΜ: {ct.taxId}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        )}
        {/* Wave-26 round-3o: top-level Phone/Email removed. The Contact
            details section below holds per-contact phone1/phone2/email.
            Keeping a duplicate tenant-level pair here was confusing —
            users entered data twice or wondered which one matters.
            Existing data on these fields is preserved (no schema
            change), the inputs just no longer surface in the UI. */}
        <div className="space-y-2">
          <Label>{t('The tenant belongs to')}</Label>
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-2 cursor-pointer" data-cy="tenantIsPersonalAccount">
              <input type="radio" value="false" checked={isCompany === 'false'} onChange={() => setValue('isCompany', 'false')} disabled={readOnly} className="accent-primary" />
              {t('A personal account')}
            </label>
            <label className="flex items-center gap-2 cursor-pointer" data-cy="tenantIsBusinessAccount">
              <input type="radio" value="true" checked={isCompany === 'true'} onChange={() => setValue('isCompany', 'true')} disabled={readOnly} className="accent-primary" />
              {t('A business or an institution')}
            </label>
          </div>
        </div>
        {isCompany === 'true' && (
          <>
            <div className="space-y-2"><Label htmlFor="legalRepresentative">{t('Legal representative')}</Label><Input id="legalRepresentative" disabled={readOnly} {...register('legalRepresentative')} />{errors.legalRepresentative && <p className="text-sm text-destructive">{t(errors.legalRepresentative.message)}</p>}</div>
            <div className="space-y-2"><Label htmlFor="legalStructure">{t('Legal structure')}</Label><Input id="legalStructure" disabled={readOnly} {...register('legalStructure')} />{errors.legalStructure && <p className="text-sm text-destructive">{t(errors.legalStructure.message)}</p>}</div>
            <div className="space-y-2"><Label htmlFor="ein">{t('Employer Identification Number')}</Label><Input id="ein" disabled={readOnly} {...register('ein')} />{errors.ein && <p className="text-sm text-destructive">{t(errors.ein.message)}</p>}</div>
            <div className="space-y-2"><Label htmlFor="dos">{t('Administrative jurisdiction')}</Label><Input id="dos" disabled={readOnly} {...register('dos')} />{errors.dos && <p className="text-sm text-destructive">{t(errors.dos.message)}</p>}</div>
            <div className="space-y-2"><Label htmlFor="capital">{t('Capital')}</Label><Input id="capital" disabled={readOnly} {...register('capital')} />{errors.capital && <p className="text-sm text-destructive">{t(errors.capital.message)}</p>}</div>
          </>
        )}
      </div>

      {/* Wave-26: Address section removed. The tenant's "address" of record
          is the property they rent — captured on the lease tab. Anything else
          (alternative residence, summer address, etc.) belongs in the per-
          contact `notes` field below. */}

      <div className="pb-10 mt-12">
        <div className="text-xl">{t('Contact details')}</div>
        <div className="text-muted-foreground text-sm">{t("The contacts will receive the invoices and will be able to access the tenant's portal")}</div>
        <Separator className="mt-1 mb-2" />
        {fields.map((field, index) => (
          <div key={field.id} className="mb-4 p-4 border rounded-md">
            <div className="flex justify-between items-center mb-2">
              <div className="font-medium">{t('Contact #{{count}}', { count: index + 1 })}</div>
              {!readOnly && fields.length > 1 && (
                <Button type="button" variant="ghost" size="icon" onClick={() => remove(index)} aria-label={t('Delete')}><LuTrash2 className="size-4" /></Button>
              )}
            </div>
            <div className="space-y-2 mb-2"><Label htmlFor={`contacts.${index}.contact`}>{t('Contact')}</Label><Input id={`contacts.${index}.contact`} disabled={readOnly} {...register(`contacts.${index}.contact`)} />{errors.contacts?.[index]?.contact && <p className="text-sm text-destructive">{t(errors.contacts[index].contact.message)}</p>}</div>
            <div className="space-y-2 mb-2"><Label htmlFor={`contacts.${index}.email`}>{t('Email')}</Label><Input id={`contacts.${index}.email`} disabled={readOnly} {...register(`contacts.${index}.email`)} />{errors.contacts?.[index]?.email && <p className="text-sm text-destructive">{t(errors.contacts[index].email.message)}</p>}</div>
            {/* The phone refine had no error node at all, so a bad phone made
                Αποθήκευση a silent no-op. Render both. */}
            <div className="sm:flex sm:gap-2 mb-2">
              <div className="space-y-2 flex-1"><Label htmlFor={`contacts.${index}.phone1`}>{t('Phone 1')}</Label><Input id={`contacts.${index}.phone1`} disabled={readOnly} {...register(`contacts.${index}.phone1`)} />{errors.contacts?.[index]?.phone1 && <p className="text-sm text-destructive">{t(errors.contacts[index].phone1.message)}</p>}</div>
              <div className="space-y-2 flex-1"><Label htmlFor={`contacts.${index}.phone2`}>{t('Phone 2')}</Label><Input id={`contacts.${index}.phone2`} disabled={readOnly} {...register(`contacts.${index}.phone2`)} />{errors.contacts?.[index]?.phone2 && <p className="text-sm text-destructive">{t(errors.contacts[index].phone2.message)}</p>}</div>
            </div>
            <div className="space-y-2">
              <Label htmlFor={`contacts.${index}.notes`}>{t('Notes')}</Label>
              <textarea
                id={`contacts.${index}.notes`}
                disabled={readOnly}
                rows={2}
                placeholder={t('Alternative address, preferred contact times, language, etc.')}
                className="flex min-h-[40px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
                {...register(`contacts.${index}.notes`)}
              />
              {errors.contacts?.[index]?.notes && <p className="text-sm text-destructive">{t(errors.contacts[index].notes.message)}</p>}
            </div>
          </div>
        ))}
        {!readOnly && (
          <Button type="button" variant="outline" onClick={() => append(emptyContact)} data-cy="addContactsItem">
            <LuPlus className="size-4 mr-1" />{t('Add a contact')}
          </Button>
        )}
      </div>

      {!readOnly && (
        <Button type="submit" disabled={isSubmitting} data-cy="submit">
          {!isSubmitting ? t('Save') : t('Saving')}
        </Button>
      )}
    </form>
  );
};

export default TenantForm;
