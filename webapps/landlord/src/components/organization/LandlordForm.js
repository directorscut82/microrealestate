import {
  createOrganization,
  QueryKeys,
  updateOrganization
} from '../../utils/restcalls';
import { mergeOrganization, updateStoreOrganization } from './utils';
import { useCallback, useContext, useMemo } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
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
import cc from 'currency-codes';
import config from '../../config';
import getSymbolFromCurrency from 'currency-symbol-map';
import { greekReasonOf } from '../../utils/serverReason';
import { StoreContext } from '../../store';
import { toast } from 'sonner';
import { useRouter } from 'next/router';
import useTranslation from 'next-translate/useTranslation';

const baseSchema = z.object({
  name: z.string().min(1),
  locale: z.string().min(1),
  currency: z.string().min(1),
  isCompany: z.string().min(1),
  legalRepresentative: z.string().optional(),
  legalStructure: z.string().optional(),
  company: z.string().optional(),
  ein: z.string().optional(),
  dos: z.string().optional(),
  capital: z.preprocess(
    (v) => (v === '' || v == null ? undefined : v),
    z.coerce.number().min(0).optional()
  )
});

const schema = baseSchema.superRefine((data, ctx) => {
  if (data.isCompany === 'true') {
    if (!data.legalStructure?.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Required', path: ['legalStructure'] });
    }
    if (!data.company?.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Required', path: ['company'] });
    }
    if (!data.ein?.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Required', path: ['ein'] });
    }
    if (data.capital === '' || data.capital === undefined || Number(data.capital) <= 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Required', path: ['capital'] });
    }
  }
});

const currencies = [
  { id: 'none', label: '', value: '' },
  ...cc.data
    .reduce((acc, { code, currency }) => {
      const symbol = getSymbolFromCurrency(code);
      if (symbol) {
        acc.push({ code, currency, symbol });
      }
      return acc;
    }, [])
    .sort((c1, c2) => c1.currency.localeCompare(c2.currency))
    .map(({ code, currency, symbol }) => ({
      id: code,
      label: `${currency} (${symbol})`,
      value: code
    }))
];

const languages = [
  { id: 'none', label: '', value: '' },
  { id: 'pt-BR', label: 'Brasileiro', value: 'pt-BR' },
  { id: 'en', label: 'English', value: 'en' },
  { id: 'fr-FR', label: 'Français (France)', value: 'fr-FR' },
  { id: 'de-DE', label: 'Deutsch (Deutschland)', value: 'de-DE' },
  { id: 'el', label: 'Ελληνικά', value: 'el' },
  { id: 'es-CO', label: 'Español (Colombia)', value: 'es-CO' }
];

export default function LandlordForm({ organization, firstAccess }) {
  const { t } = useTranslation('common');
  const store = useContext(StoreContext);
  const router = useRouter();
  const queryClient = useQueryClient();
  const mutateCreateOrganization = useMutation({
    mutationFn: createOrganization,
    onSuccess: (createdOrgpanization) => {
      updateStoreOrganization(store, createdOrgpanization);
      queryClient.invalidateQueries({ queryKey: [QueryKeys.ORGANIZATIONS] });
    }
  });
  const mutateUpdateOrganization = useMutation({
    mutationFn: updateOrganization,
    onSuccess: (updatedOrganization) => {
      updateStoreOrganization(store, updatedOrganization);
      queryClient.invalidateQueries({ queryKey: [QueryKeys.ORGANIZATIONS] });
    }
  });

  if (mutateCreateOrganization.isError) {
    toast.error(
      greekReasonOf(mutateCreateOrganization.error, {
        statuses: [403, 409, 422]
      }) || t('Error creating organization')
    );
  }
  if (mutateUpdateOrganization.isError) {
    toast.error(
      greekReasonOf(mutateUpdateOrganization.error, {
        statuses: [403, 409, 422]
      }) || t('Error updating organization')
    );
  }

  const initialValues = useMemo(
    () => ({
      name: organization?.name || '',
      locale: organization?.locale || '',
      currency: organization?.currency || '',
      isCompany: organization?.isCompany ? 'true' : 'false',
      legalRepresentative: organization?.companyInfo?.legalRepresentative || '',
      legalStructure: organization?.companyInfo?.legalStructure || '',
      company: organization?.companyInfo?.name || '',
      ein: organization?.companyInfo?.ein || '',
      dos: organization?.companyInfo?.dos || '',
      capital: organization?.companyInfo?.capital || ''
    }),
    [organization]
  );

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { errors, isSubmitting }
  } = useForm({
    resolver: zodResolver(schema),
    defaultValues: initialValues,
    values: initialValues
  });

  const isCompany = watch('isCompany');
  const locale = watch('locale');
  const currency = watch('currency');
  // Compare against the SAVED name (organization), not initialValues — the
  // latter is fed back through `values:` on every organization change, so it
  // tracks the edit and the comparison would always be false.
  const initialName = organization?.name || '';
  const nameValue = watch('name');
  const nameChanged =
    !!initialName && !!nameValue && nameValue.trim() !== initialName.trim();

  const onSubmit = useCallback(
    async (landlord) => {
      if (firstAccess) {
        const createdOrgpanization = {
          name: landlord.name,
          isCompany: landlord.isCompany === 'true',
          currency: landlord.currency,
          locale: landlord.locale,
          members: [
            {
              name: `${store.user.firstName} ${store.user.lastName}`,
              email: store.user.email,
              role: 'administrator',
              registered: true
            }
          ]
        };
        if (createdOrgpanization.isCompany) {
          createdOrgpanization.companyInfo = {
            name: landlord.company,
            ein: landlord.ein,
            dos: landlord.dos,
            legalRepresentative: landlord.legalRepresentative,
            legalStructure: landlord.legalStructure,
            capital: landlord.capital
          };
        }
        await mutateCreateOrganization.mutateAsync(createdOrgpanization);
        // First-access redirect uses the freshly created organization's name
        // (router.query.organization is undefined on /firstaccess).
        const targetOrgName =
          store.organization.selected?.name ?? createdOrgpanization.name;
        router.push(`/${targetOrgName}/dashboard`, undefined, {
          locale: store.organization.selected?.locale ?? createdOrgpanization.locale
        });
      } else {
        const updatedOrgPart = {
          name: landlord.name,
          isCompany: landlord.isCompany === 'true',
          currency: landlord.currency,
          locale: landlord.locale
        };

        if (updatedOrgPart.isCompany) {
          updatedOrgPart.companyInfo = {
            ...(organization.companyInfo || {}),
            name: landlord.company,
            ein: landlord.ein,
            dos: landlord.dos,
            legalRepresentative: landlord.legalRepresentative,
            legalStructure: landlord.legalStructure,
            capital: landlord.capital
          };
        }

        const savedOrganization = await mutateUpdateOrganization.mutateAsync(
          mergeOrganization(organization, { ...updatedOrgPart })
        );

        const isOrgNameChanged = savedOrganization.name !== initialValues.name;
        const isLocaleChanged =
          savedOrganization.locale !== initialValues.locale;
        if (isOrgNameChanged || isLocaleChanged) {
          document.cookie = `locale=${savedOrganization.locale};path=/landlord;max-age=31536000`;
          window.location.assign(
            `${config.BASE_PATH}/${savedOrganization.locale}/${savedOrganization.name}/settings/landlord`
          );
        }
      }
    },
    [
      firstAccess,
      store,
      mutateCreateOrganization,
      router,
      mutateUpdateOrganization,
      organization,
      initialValues.name,
      initialValues.locale
    ]
  );

  return (
    <form onSubmit={handleSubmit(onSubmit)} autoComplete="off">
      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="name">{t('Name')}</Label>
          <Input id="name" {...register('name')} />
          {errors.name && (
            <p className="text-sm text-destructive">{errors.name.message}</p>
          )}
          {/* Storage keys embed the SANITISED ORG NAME:
              `${sanitize(realm.name)}-${sanitize(realm._id)}/…`
              (pdfgenerator uploadmiddelware.ts:57, billstorage.ts:11). The
              download route rebuilds that prefix from the CURRENT name and 403s
              anything that doesn't match, so a rename makes every previously
              uploaded repair invoice and archived bill unreachable — and a
              future storage reconcile would class them as unreferenced. Warn at
              the moment of the edit; renaming back to the byte-exact old name is
              the only recovery, and nothing else records it. */}
          {nameChanged && (
            <div className="rounded-md border border-oxide/40 bg-oxide-tint/40 p-2.5 text-sm text-ink">
              {t(
                'Renaming the organisation changes where uploaded files are stored. Repair invoices and archived bills already uploaded will become unreachable in the app. Keep the exact previous name («{{oldName}}») if you need them.',
                { oldName: initialName }
              )}
            </div>
          )}
        </div>
        <div className="space-y-2">
          <Label>{t('Language')}</Label>
          <Select
            name="locale"
            value={locale}
            onValueChange={(val) => setValue('locale', val)}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {languages
                .filter((l) => l.value)
                .map((l) => (
                  <SelectItem key={l.id} value={l.value}>
                    {l.label}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          {errors.locale && (
            <p className="text-sm text-destructive">{errors.locale.message}</p>
          )}
        </div>
        <div className="space-y-2">
          <Label>{t('Currency')}</Label>
          <Select
            name="currency"
            value={currency}
            onValueChange={(val) => setValue('currency', val)}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {currencies
                .filter((c) => c.value)
                .map((c) => (
                  <SelectItem key={c.id} value={c.value}>
                    {c.label}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          {errors.currency && (
            <p className="text-sm text-destructive">{errors.currency.message}</p>
          )}
        </div>
        <div className="space-y-2">
          <Label>{t('The organization/landlord belongs to')}</Label>
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-2 cursor-pointer" data-cy="companyFalse">
              <input
                type="radio"
                value="false"
                checked={isCompany === 'false'}
                onChange={() => setValue('isCompany', 'false')}
                className="accent-primary"
              />
              {t('A personal account')}
            </label>
            <label className="flex items-center gap-2 cursor-pointer" data-cy="companyTrue">
              <input
                type="radio"
                value="true"
                checked={isCompany === 'true'}
                onChange={() => setValue('isCompany', 'true')}
                className="accent-primary"
              />
              {t('A business or an institution')}
            </label>
          </div>
        </div>
        {isCompany === 'true' && (
          <>
            <div className="space-y-2">
              <Label htmlFor="legalRepresentative">{t('Legal representative')}</Label>
              <Input id="legalRepresentative" {...register('legalRepresentative')} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="legalStructure">{t('Legal structure')}</Label>
              <Input id="legalStructure" {...register('legalStructure')} />
              {errors.legalStructure && (
                <p className="text-sm text-destructive">{errors.legalStructure.message}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="company">{t('Name of business or institution')}</Label>
              <Input id="company" {...register('company')} />
              {errors.company && (
                <p className="text-sm text-destructive">{errors.company.message}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="ein">{t('Employer Identification Number')}</Label>
              <Input id="ein" {...register('ein')} />
              {errors.ein && (
                <p className="text-sm text-destructive">{errors.ein.message}</p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="dos">{t('Administrative jurisdiction')}</Label>
              <Input id="dos" {...register('dos')} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="capital">{t('Capital')}</Label>
              <Input id="capital" type="number" {...register('capital')} />
              {errors.capital && (
                <p className="text-sm text-destructive">{errors.capital.message}</p>
              )}
            </div>
          </>
        )}
      </div>
      <Button type="submit" className="mt-6" disabled={isSubmitting} data-cy="submit">
        {!isSubmitting ? t('Save') : t('Saving')}
      </Button>
    </form>
  );
}
