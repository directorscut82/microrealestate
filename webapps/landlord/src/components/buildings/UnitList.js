import {
  addBuildingUnit,
  fetchProperties,
  fetchTenants,
  QueryKeys,
  removeBuildingUnit,
  updateBuildingUnit
} from '../../utils/restcalls';
import { LuPencil, LuPlusCircle, LuTrash } from 'react-icons/lu';
import { useRouter } from 'next/router';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '../ui/table';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../ui/button';
import ConfirmDialog from '../ConfirmDialog';
import { greekReasonOf } from '../../utils/serverReason';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import ResponsiveDialog from '../ResponsiveDialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../ui/select';
import { Switch } from '../ui/switch';
import { toast } from 'sonner';
import { unpaidOwnerChargesOf } from '../../utils/unitRemoval';
import { useFieldArray, useForm } from 'react-hook-form';
import useFormatNumber from '../../hooks/useFormatNumber';
import useTranslation from 'next-translate/useTranslation';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';

const optionalNumber = (min, max, message) =>
  z.preprocess(
    (v) => (v === '' || v == null ? undefined : v),
    z.coerce.number().min(min, message).max(max, message).optional()
  );

const unitSchema = z.object({
  atakNumber: z.string().trim().min(1).max(60),
  // Wave-24 A15: align with API min/max (-5..200). The previous UI cap of
  // 50 floors meant edits at higher floors silently failed validation
  // server-side; the basement min was outside the API range entirely.
  floor: z.preprocess(
    (v) => (v === '' || v == null ? undefined : v),
    z.coerce
      .number()
      .int()
      .min(-5, 'Floor: from -5 to 200.')
      .max(200, 'Floor: from -5 to 200.')
      .optional()
  ),
  unitLabel: z
    .string()
    .trim()
    .max(120, 'Unit label: up to 120 characters.')
    .optional(),
  surface: optionalNumber(0, 1000000, 'Surface (m²): from 0 to 100,000.'),
  generalThousandths: optionalNumber(
    0,
    1000,
    'General thousandths: from 0 to 1,000.'
  ),
  heatingThousandths: optionalNumber(
    0,
    1000,
    'Heating thousandths: from 0 to 1,000.'
  ),
  elevatorThousandths: optionalNumber(
    0,
    1000,
    'Elevator thousandths: from 0 to 1,000.'
  ),
  isManaged: z.boolean(),
  occupancyType: z
    .enum(['rented', 'owner_occupied', 'vacant', 'parking'])
    .optional(),
  propertyId: z.string().trim().max(60).optional(),
  // Manual co-owner editor — name (required) + optional ΑΦΜ + % (0..100). The
  // E9 import only carries the filer's own share, so the landlord adds the
  // co-owner here. Sum is validated server-side (≤ 100); the UI shows a hint.
  owners: z
    .array(
      z.object({
        name: z.string().trim().min(1, 'Name is required').max(120),
        taxId: z
          .string()
          .trim()
          .max(20, 'Tax ID: up to 20 characters.')
          .optional()
          .or(z.literal('')),
        percentage: z.coerce.number().min(0).max(100),
        phone: z
          .string()
          .trim()
          .max(30, 'Phone: up to 30 characters.')
          .optional()
          .or(z.literal('')),
        email: z
          .string()
          .trim()
          .email()
          .max(120)
          .optional()
          .or(z.literal('')),
        iban: z
          .string()
          .trim()
          .max(40, 'IBAN: up to 40 characters.')
          .optional()
          .or(z.literal(''))
      })
    )
    .optional()
});

// Under the floor goes the sentence of its range (min, max) only: the whole-number rule
// has none, and zod's own English text must not reach the screen.
const rangeMessageOf = (error) =>
  error?.type === 'too_small' || error?.type === 'too_big'
    ? error.message
    : null;

export { rangeMessageOf, unitSchema };

// Wave-24 B4: turn propertyId from a free-text 24-hex input into a Select
// over the realm's properties. The previous UX required the user to paste
// an ObjectId which they had no way to find from the UI.
const UNLINKED_VALUE = '__unlinked__';

function UnitFormDialog({ open, setOpen, unit, buildingId, allUnits }) {
  const { t, lang } = useTranslation('common');
  const queryClient = useQueryClient();
  const [isLoading, setIsLoading] = useState(false);
  const formRef = useRef();

  const { data: properties } = useQuery({
    queryKey: [QueryKeys.PROPERTIES],
    queryFn: fetchProperties
  });
  const propertyOptions = useMemo(
    () =>
      (properties || [])
        .map((p) => ({
          id: p._id,
          label: `${p.name || p.atakNumber || p._id}${p.atakNumber ? ` (${p.atakNumber})` : ''}`
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [properties]
  );

  // Unit thousandths feed expense allocations and rent computation —
  // editing a unit invalidates rent caches, not just the building view.
  const _invalidateAllUnitDependents = () => {
    queryClient.invalidateQueries({ queryKey: [QueryKeys.BUILDINGS, buildingId] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.BUILDINGS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.RENTS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.DASHBOARD] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.TENANTS] });
    // B-B: changing a unit's occupancyType/thousandths re-routes owner-expense
    // allocation, so the owner ledger, ΧΡΕΩΣΕΙΣ breakdown and accounting/xlsx
    // must refetch too — mirrors ExpenseList/RepairList/BuildingExpensePanel.
    // Without these three, the owner tab / breakdown / Τιμολόγια showed stale
    // money until a hard reload.
    queryClient.invalidateQueries({ queryKey: [QueryKeys.OWNERS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.ACCOUNTING] });
    queryClient.invalidateQueries({ queryKey: ['expense-breakdown'] });
  };

  const addMutation = useMutation({
    mutationFn: (data) => addBuildingUnit(buildingId, data),
    onSuccess: _invalidateAllUnitDependents
  });

  const updateMutation = useMutation({
    mutationFn: (data) =>
      updateBuildingUnit(buildingId, { ...data, _id: unit._id }),
    onSuccess: _invalidateAllUnitDependents
  });

  const {
    register,
    handleSubmit,
    reset,
    watch,
    setValue,
    control,
    formState: { errors }
  } = useForm({
    resolver: zodResolver(unitSchema),
    defaultValues: {
      atakNumber: '',
      floor: '',
      unitLabel: '',
      surface: '',
      generalThousandths: '',
      heatingThousandths: '',
      elevatorThousandths: '',
      isManaged: true,
      occupancyType: 'vacant',
      propertyId: '',
      owners: []
    },
    values: unit
      ? {
          ...unit,
          isManaged: unit.isManaged ?? true,
          occupancyType: unit.occupancyType || 'vacant',
          // normalise existing owners to the form shape (name/taxId/percentage)
          owners: (unit.owners || []).map((o) => ({
            name: o.name || '',
            taxId: o.taxId || '',
            percentage:
              o.percentage === undefined || o.percentage === null
                ? 100
                : o.percentage,
            phone: o.phone || '',
            email: o.email || '',
            iban: o.iban || ''
          }))
        }
      : undefined
  });

  const {
    fields: ownerFields,
    append: appendOwner,
    remove: removeOwner
  } = useFieldArray({ control, name: 'owners' });

  const isManaged = watch('isManaged');
  const occupancyType = watch('occupancyType');
  const propertyIdValue = watch('propertyId');
  const ownersValue = watch('owners');
  const generalThousandthsValue = watch('generalThousandths');
  const heatingThousandthsValue = watch('heatingThousandths');
  const elevatorThousandthsValue = watch('elevatorThousandths');

  // ‰ IS A SHARE OF THE ACTUAL SUM, NOT OF 1000. The engine divides by the sum
  // across ALL building.units (1_base.ts:598 general, :605 heating, :612 elevator)
  // — NOT by 1000. Only sum > 1000 is rejected (buildingmanager.ts:2320), so a
  // building where ONE unit carries 500‰ and the rest are blank passes validation
  // and then bills that single unit 500/500 = 100% of every shared expense. The
  // landlord who typed "500" reasonably believes they set half.
  // Show the share that will ACTUALLY be charged whenever the building's ‰ are
  // materially incomplete. WARN only — a part-filled building mid-setup is a
  // legitimate state, and blocking it would trap the landlord halfway.
  const thousandthsShares = useMemo(() => {
    const others = (allUnits || []).filter((u) => u._id !== unit?._id);
    const fields = [
      { key: 'generalThousandths', typed: generalThousandthsValue, label: t('General Thousandths') },
      { key: 'heatingThousandths', typed: heatingThousandthsValue, label: t('Heating Thousandths') },
      { key: 'elevatorThousandths', typed: elevatorThousandthsValue, label: t('Elevator Thousandths') }
    ];
    const out = [];
    for (const f of fields) {
      const mine = Number(f.typed) || 0;
      if (!(mine > 0)) continue;
      const othersSum = others.reduce((s2, u) => s2 + (Number(u[f.key]) || 0), 0);
      const total = mine + othersSum;
      if (total <= 0) continue;
      // Only surface it when the building's ‰ are materially short of 1000 — at a
      // full 1000 the typed value already IS the share and a note would be noise.
      if (total >= 995) continue;
      out.push({
        label: f.label,
        typed: mine,
        total,
        pct: Math.round((mine / total) * 1000) / 10
      });
    }
    return out;
  }, [
    allUnits,
    unit?._id,
    generalThousandthsValue,
    heatingThousandthsValue,
    elevatorThousandthsValue,
    t
  ]);

  // Occupancy detection: is THIS unit's property rented by an active tenant?
  // Same rule the dashboard uses (BuildingDashboard tenantByPropertyId): skip
  // terminated / archived tenants so a moved-out tenant doesn't count. Used to
  // DISABLE the «Ιδιοκατοίκηση» switch — an owner cannot occupy a unit a tenant
  // is renting (the server enforces the same guard, this is the UX surface).
  const { data: tenantsForOcc } = useQuery({
    queryKey: [QueryKeys.TENANTS],
    queryFn: () => fetchTenants()
  });
  const isOccupiedByTenant = useMemo(() => {
    const pid = unit?.propertyId ? String(unit.propertyId) : null;
    if (!pid) return false;
    const list = Array.isArray(tenantsForOcc)
      ? tenantsForOcc
      : tenantsForOcc?.pages?.flatMap((p) => p.data || p) || [];
    return list.some(
      (tn) =>
        !tn?.terminated &&
        !tn?.archived &&
        (tn?.properties || []).some((tp) => String(tp.propertyId) === pid)
    );
  }, [tenantsForOcc, unit?.propertyId]);
  const isOwnerOccupied = occupancyType === 'owner_occupied';
  const ownersPctSum = (ownersValue || []).reduce(
    (s, o) => s + (Number(o?.percentage) || 0),
    0
  );
  const ownersPctText = new Intl.NumberFormat(lang, {
    maximumFractionDigits: 1
  }).format(ownersPctSum);
  // A named owner at 0% flips ownerSlicesOf to an equal split (its
  // everyDeclaredInRange test requires p > 0), silently re-dividing the other
  // owners' shares. Only counts an owner that is otherwise filled in — a blank
  // row the user just added is not yet a mistake.
  const ownersHaveZeroPct = (ownersValue || []).some(
    (o) =>
      (Number(o?.percentage) || 0) === 0 &&
      (String(o?.name || '').trim() || String(o?.taxId || '').trim())
  );

  const handleClose = useCallback(() => {
    setOpen(false);
    reset();
  }, [setOpen, reset]);

  const onSubmit = useCallback(
    async (data) => {
      try {
        setIsLoading(true);
        if (unit?._id) {
          await updateMutation.mutateAsync(data);
        } else {
          await addMutation.mutateAsync(data);
        }
        handleClose();
      } catch (error) {
        // a refusal the server explains in Greek is shown as it is (a rented
        // apartment cannot be unlinked, owner occupancy needs an apartment)
        toast.error(
          greekReasonOf(error, { statuses: [403, 409, 422] }) ||
            t('Something went wrong')
        );
      } finally {
        setIsLoading(false);
      }
    },
    [unit, addMutation, updateMutation, handleClose, t]
  );

  return (
    <ResponsiveDialog
      open={open}
      setOpen={setOpen}
      isLoading={isLoading}
      renderHeader={() => (unit?._id ? t('Edit Unit') : t('Add Unit'))}
      renderContent={() => (
        <form
          ref={formRef}
          onSubmit={handleSubmit(onSubmit)}
          autoComplete="off"
        >
          <div className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="atakNumber">{t('ATAK Number')}</Label>
              <Input id="atakNumber" {...register('atakNumber')} />
              {errors.atakNumber && (
                <p className="text-sm text-destructive">
                  {errors.atakNumber.message}
                </p>
              )}
            </div>
            <div className="sm:flex sm:gap-2">
              <div className="space-y-2 flex-1">
                <Label htmlFor="floor">{t('Floor')}</Label>
                <Input id="floor" type="number" {...register('floor')} />
                {rangeMessageOf(errors.floor) && (
                  <p className="text-sm text-destructive">
                    {t(errors.floor.message)}
                  </p>
                )}
              </div>
              <div className="space-y-2 flex-1">
                <Label htmlFor="unitLabel">{t('Unit Label')}</Label>
                <Input id="unitLabel" {...register('unitLabel')} />
                {errors.unitLabel && (
                  <p className="text-sm text-destructive">
                    {t(errors.unitLabel.message)}
                  </p>
                )}
              </div>
            </div>
            <div className="space-y-2">
              <Label htmlFor="surface">{t('Surface (m²)')}</Label>
              <Input id="surface" type="number" {...register('surface')} />
              {errors.surface && (
                <p className="text-sm text-destructive">
                  {t(errors.surface.message)}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="generalThousandths">
                {t('General Thousandths')}
              </Label>
              <Input
                id="generalThousandths"
                type="number"
                step="0.01"
                {...register('generalThousandths')}
              />
              {errors.generalThousandths && (
                <p className="text-sm text-destructive">
                  {t(errors.generalThousandths.message)}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="heatingThousandths">
                {t('Heating Thousandths')}
              </Label>
              <Input
                id="heatingThousandths"
                type="number"
                step="0.01"
                {...register('heatingThousandths')}
              />
              {errors.heatingThousandths && (
                <p className="text-sm text-destructive">
                  {t(errors.heatingThousandths.message)}
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="elevatorThousandths">
                {t('Elevator Thousandths')}
              </Label>
              <Input
                id="elevatorThousandths"
                type="number"
                step="0.01"
                {...register('elevatorThousandths')}
              />
              {errors.elevatorThousandths && (
                <p className="text-sm text-destructive">
                  {t(errors.elevatorThousandths.message)}
                </p>
              )}
            </div>
            {thousandthsShares.length > 0 && (
              <div className="rounded-md border border-oxide/40 bg-oxide-tint/40 p-3 text-sm text-ink space-y-1">
                <div className="font-medium">
                  {t('Thousandths are a share of the building total, not of 1000')}
                </div>
                {thousandthsShares.map((sh) => (
                  <div key={sh.label} className="text-label">
                    {t(
                      '{{label}}: {{typed}}‰ of a building total of {{total}}‰ — this unit will be charged {{pct}}% of these expenses.',
                      {
                        label: sh.label,
                        typed: sh.typed,
                        total: sh.total,
                        pct: sh.pct
                      }
                    )}
                  </div>
                ))}
                <div className="text-label text-ink-muted">
                  {t(
                    'Fill in the other units’ thousandths so the building totals 1000‰, otherwise these shares stay higher than intended.'
                  )}
                </div>
              </div>
            )}
            <div className="flex items-center gap-2">
              <Switch
                id="isManaged"
                checked={isManaged}
                onCheckedChange={(checked) => setValue('isManaged', checked)}
              />
              <Label htmlFor="isManaged">{t('Managed Unit')}</Label>
            </div>
            {/* Ιδιοκατοίκηση — a single switch, NOT a status dropdown. rented /
                vacant are DERIVED from tenant links (never hand-set); parking /
                storage are derived from property.type. The only occupancy state
                the landlord sets by hand is "an owner lives here". Disabled when
                the unit is rented — the server enforces the same guard. */}
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-0.5">
                <Label htmlFor="ownerOccupied">{t('Owner occupied')}</Label>
                <p className="text-label text-ink-muted">
                  {isOccupiedByTenant
                    ? t('The unit is rented — end the lease first.')
                    : t(
                        'Turn on when an owner lives in this unit (no rent charged; owner pays the building-expense share).'
                      )}
                </p>
              </div>
              <Switch
                id="ownerOccupied"
                checked={isOwnerOccupied}
                disabled={isOccupiedByTenant}
                onCheckedChange={(checked) => {
                  if (checked) {
                    setValue('occupancyType', 'owner_occupied');
                  } else {
                    // Toggle OFF reverts to the derived state. Preserve a
                    // parking unit's type (parking is a space kind, not a status
                    // the switch owns); otherwise fall to 'vacant' (rented is
                    // re-derived server-side when a tenant is linked).
                    const original = unit?.occupancyType;
                    setValue(
                      'occupancyType',
                      original === 'parking' ? 'parking' : 'vacant'
                    );
                  }
                }}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="propertyId">{t('Linked property')}</Label>
              <Select
                value={propertyIdValue || UNLINKED_VALUE}
                onValueChange={(val) =>
                  setValue('propertyId', val === UNLINKED_VALUE ? '' : val)
                }
              >
                <SelectTrigger id="propertyId">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNLINKED_VALUE}>
                    {t('(unlinked)')}
                  </SelectItem>
                  {propertyOptions.map((opt) => (
                    <SelectItem key={opt.id} value={opt.id}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Owners (co-owner editor). The E9 import carries only the
                filer's own share; add co-owners here so every owner is
                recorded. Percentages must sum to ≤ 100 (validated server-side;
                a hint shows the running total). */}
            <div className="space-y-2 pt-2 border-t border-stone-line/50">
              <div className="flex items-center justify-between">
                <Label>{t('Owners')}</Label>
                <span
                  className={
                    'text-label tabular-nums ' +
                    (ownersPctSum > 100.5
                      ? 'text-destructive'
                      : 'text-ink-muted')
                  }
                >
                  {t('Total')}: {ownersPctText}%
                </span>
              </div>
              {/* Two distinct failure modes, both silent until now. Order
                  matters: the 0% case is the destructive one.
                  The 0% owner only triggers the EQUAL-SPLIT re-division when the
                  declared set does NOT already sum to ~100 — ownerSlicesOf's
                  useDeclared has a second arm (|fullPctSum − 100| <= 1) that
                  keeps declared shares. Verified against the compiled function:
                  A=75,B=0 → A €100/B €100 (money MOVED), but A=100,B=0 →
                  A 100%/B 0% (nothing moved). Two texts so neither overclaims. */}
              {ownersHaveZeroPct && (
                <div className="rounded-md border border-oxide/40 bg-oxide-tint/40 p-2.5 text-sm text-ink">
                  {t(
                    ownersPctSum > 99 && ownersPctSum <= 101
                      ? 'A co-owner at 0% receives nothing. Remove the row, or give it a real percentage.'
                      : 'A co-owner at 0% makes the percentages be ignored — the charge is split EQUALLY between all owners instead. Set a real percentage.'
                  )}
                </div>
              )}
              {/* Over-declared: ownerSlicesOf's `overCovers = sum > 101`
                  (ownerstatement.ts:329) makes useDeclared FALSE, so the
                  declared shares are DISCARDED for an equal split — the same
                  destructive outcome as the 0% case. Verified: A=60,B=60 on €200
                  renders A 50%/€100, B 50%/€100. The server also 422s above
                  100.5, so the 100.5–101 band saves fine AND equal-splits.
                  Neither of the other two banners covered this. */}
              {!ownersHaveZeroPct && ownersPctSum > 100.5 && (
                <div className="rounded-md border border-oxide/40 bg-oxide-tint/40 p-2.5 text-sm text-ink">
                  {t(
                    "The owners' percentages cannot exceed 100% (now {{sum}}%).",
                    { sum: ownersPctText }
                  )}
                </div>
              )}
              {!ownersHaveZeroPct &&
                ownerFields.length > 0 &&
                ownersPctSum > 0.5 &&
                ownersPctSum < 99.5 && (
                  <div className="rounded-md border border-stone-line bg-muted/40 p-2.5 text-sm text-ink-muted">
                    {t(
                      'Percentages total {{sum}}% — the remaining {{rest}}% is billed to «Λοιποί ιδιοκτήτες», which cannot be invoiced to a named person.',
                      {
                        sum: Math.round(ownersPctSum * 10) / 10,
                        rest: Math.round((100 - ownersPctSum) * 10) / 10
                      }
                    )}
                  </div>
                )}
              {ownerFields.length === 0 && (
                <p className="text-label text-ink-muted">
                  {t('No owners recorded yet.')}
                </p>
              )}
              {ownerFields.map((field, idx) => (
                <div
                  key={field.id}
                  className="space-y-2 rounded-md border border-border p-3"
                >
                  <div className="flex items-start gap-2">
                    <div className="flex-1 space-y-1">
                      <Input
                        placeholder={t('Owner name')}
                        {...register(`owners.${idx}.name`)}
                      />
                      {errors.owners?.[idx]?.name && (
                        <p className="text-sm text-destructive">
                          {t(errors.owners[idx].name.message)}
                        </p>
                      )}
                    </div>
                    <div className="w-32 space-y-1">
                      <Input
                        placeholder={t('Tax ID')}
                        {...register(`owners.${idx}.taxId`)}
                      />
                      {errors.owners?.[idx]?.taxId && (
                        <p className="text-sm text-destructive">
                          {t(errors.owners[idx].taxId.message)}
                        </p>
                      )}
                    </div>
                    <div className="w-20">
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        max="100"
                        placeholder="%"
                        {...register(`owners.${idx}.percentage`)}
                      />
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      onClick={() => removeOwner(idx)}
                      aria-label={t('Remove')}
                    >
                      ✕
                    </Button>
                  </div>
                  {/* Contact row — powers owner notifications (email/SMS with
                      the owner-statement PDF) + IBAN for payment instructions.
                      It wraps because fixed phone + IBAN widths otherwise starve the flexible email field. */}
                  <div className="flex flex-wrap items-start gap-2">
                    <div className="w-40 shrink-0 space-y-1">
                      <Input
                        type="tel"
                        placeholder={t('Phone')}
                        {...register(`owners.${idx}.phone`)}
                      />
                      {errors.owners?.[idx]?.phone && (
                        <p className="text-sm text-destructive">
                          {t(errors.owners[idx].phone.message)}
                        </p>
                      )}
                    </div>
                    <div className="min-w-0 flex-1 basis-48 space-y-1">
                      <Input
                        type="email"
                        placeholder={t('Email')}
                        {...register(`owners.${idx}.email`)}
                      />
                      {errors.owners?.[idx]?.email && (
                        <p className="text-sm text-destructive">
                          {t('Invalid email')}
                        </p>
                      )}
                    </div>
                    <div className="w-56 max-w-full shrink-0 space-y-1">
                      <Input
                        placeholder="IBAN"
                        {...register(`owners.${idx}.iban`)}
                      />
                      {errors.owners?.[idx]?.iban && (
                        <p className="text-sm text-destructive">
                          {t(errors.owners[idx].iban.message)}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  // Default to the REMAINING share, not 0. A co-owner left at 0%
                  // makes ownerSlicesOf's `everyDeclaredInRange` (p > 0) false,
                  // which drops it to an EQUAL split: naming the co-owner of a
                  // 75% owner silently moved €50 of that owner's liability onto
                  // the new one (verified against the compiled function).
                  appendOwner({
                    name: '',
                    taxId: '',
                    percentage: Math.max(0, Math.round((100 - ownersPctSum) * 10) / 10),
                    phone: '',
                    email: '',
                    iban: ''
                  })
                }
              >
                + {t('Add co-owner')}
              </Button>
            </div>
          </div>
        </form>
      )}
      renderFooter={() => (
        <>
          <Button variant="outline" onClick={handleClose}>
            {t('Cancel')}
          </Button>
          <Button onClick={() => formRef.current?.requestSubmit()}>
            {unit?._id ? t('Update') : t('Add')}
          </Button>
        </>
      )}
    />
  );
}

export default function UnitList({ building }) {
  const { t } = useTranslation('common');
  const router = useRouter();
  const queryClient = useQueryClient();
  const [openUnitDialog, setOpenUnitDialog] = useState(false);
  const [selectedUnit, setSelectedUnit] = useState(null);
  const [openConfirmDelete, setOpenConfirmDelete] = useState(false);
  const [unitToDelete, setUnitToDelete] = useState(null);
  const formatNumber = useFormatNumber();
  const goesWithUnit = useMemo(
    () => unpaidOwnerChargesOf(building, unitToDelete),
    [building, unitToDelete]
  );

  // data-001: the Property column used to fall back to `unit.propertyId`
  // (a raw 24-hex ObjectId) whenever the backend hadn't hydrated
  // `unit.property`. That happens for orphaned references (the linked
  // property was deleted) or any path that returns units without the
  // joined property. Resolve the name client-side from the realm's
  // property list; only when even that lookup fails do we show a clear
  // "deleted property" marker instead of leaking the ObjectId.
  const { data: properties } = useQuery({
    queryKey: [QueryKeys.PROPERTIES],
    queryFn: fetchProperties
  });
  const propertyNameById = useMemo(() => {
    const map = new Map();
    (properties || []).forEach((p) => {
      if (p?._id) map.set(String(p._id), p.name || p.atakNumber || null);
    });
    return map;
  }, [properties]);

  // Tier E1 — clicking a unit row navigates to the linked property's
  // detail page (the apartment view with the map). Only fires when the
  // unit is linked to a property; unlinked rows stay inert.
  const navigateToProperty = useCallback(
    (unit) => {
      if (!unit?.propertyId) return;
      router.push(
        `/${router.query.organization}/properties/${unit.propertyId}`
      );
    },
    [router]
  );

  const removeMutation = useMutation({
    mutationFn: (unitId) => removeBuildingUnit(building._id, unitId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: [QueryKeys.BUILDINGS] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.RENTS] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.DASHBOARD] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.TENANTS] });
    }
  });

  const handleAddUnit = useCallback(() => {
    setSelectedUnit(null);
    setOpenUnitDialog(true);
  }, []);

  const handleEditUnit = useCallback((unit) => {
    setSelectedUnit(unit);
    setOpenUnitDialog(true);
  }, []);

  const handleDeleteUnit = useCallback((unit) => {
    setUnitToDelete(unit);
    setOpenConfirmDelete(true);
  }, []);

  const handleConfirmDelete = useCallback(async () => {
    try {
      await removeMutation.mutateAsync(unitToDelete._id);
    } catch (error) {
      // (the same: «Η μονάδα δεν μπορεί να διαγραφεί: υπάρχουν καταχωρημένες…»)
      toast.error(
        greekReasonOf(error, { statuses: [403, 409, 422] }) ||
          t('Something went wrong')
      );
    }
  }, [unitToDelete, removeMutation, t]);

  const units = building?.units || [];

  return (
    <div>
      <div className="mb-4">
        <Button
          variant="secondary"
          className="w-full gap-2 sm:w-fit"
          onClick={handleAddUnit}
          data-cy="addUnit"
        >
          <LuPlusCircle className="size-4" />
          {t('Add Unit')}
        </Button>
      </div>

      {units.length > 0 ? (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('ATAK')}</TableHead>
              <TableHead>{t('Floor')}</TableHead>
              <TableHead>{t('Surface m²')}</TableHead>
              <TableHead>{t('General ‰')}</TableHead>
              <TableHead>{t('Property')}</TableHead>
              <TableHead className="text-right">{t('Actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {units.map((unit) => {
              const isLinked = !!unit.propertyId;
              return (
                <TableRow
                  key={unit._id}
                  data-cy="buildingUnitRow"
                  className={isLinked ? 'cursor-pointer hover:bg-muted/50' : undefined}
                  onClick={() => isLinked && navigateToProperty(unit)}
                >
                  <TableCell>
                    {[unit.atakNumber, ...(unit.altAtakNumbers || [])]
                      .join(', ')}
                  </TableCell>
                  <TableCell>{unit.floor ?? '-'}</TableCell>
                  <TableCell>{unit.surface || '-'}</TableCell>
                  <TableCell>{unit.generalThousandths || 0}</TableCell>
                  <TableCell>
                    {(() => {
                      // Prefer the hydrated join, then a client-side
                      // lookup over the realm's properties. Never render
                      // the raw ObjectId: a linked-but-unresolvable id
                      // means the property was deleted out from under the
                      // unit (orphan) — say so plainly.
                      const resolved =
                        unit.property?.name ||
                        (unit.propertyId &&
                          propertyNameById.get(String(unit.propertyId)));
                      if (resolved) return resolved;
                      if (unit.propertyId) {
                        return (
                          <span className="text-oxide italic">
                            {t('Linked property not found')}
                          </span>
                        );
                      }
                      return '-';
                    })()}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="flex gap-2 justify-end">
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleEditUnit(unit);
                        }}
                        aria-label={t('Edit')}
                      >
                        <LuPencil className="size-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteUnit(unit);
                        }}
                        aria-label={t('Delete')}
                      >
                        <LuTrash className="size-4" />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : (
        <div className="text-muted-foreground text-center py-8">
          {t('No units added yet')}
        </div>
      )}

      <UnitFormDialog
        open={openUnitDialog}
        setOpen={setOpenUnitDialog}
        unit={selectedUnit}
        buildingId={building?._id}
        allUnits={units}
      />

      <ConfirmDialog
        title={t('Are you sure to remove this unit?')}
        subTitle={unitToDelete?.atakNumber}
        open={openConfirmDelete}
        setOpen={setOpenConfirmDelete}
        onConfirm={handleConfirmDelete}
      >
        {goesWithUnit.count > 0 ? (
          <p className="text-center" data-cy="unitRemovalCharges">
            {t(
              'The {{count}} unpaid charges of its owner ({{amount}}) will be deleted too.',
              {
                count: goesWithUnit.count,
                amount: formatNumber(goesWithUnit.amount)
              }
            )}
          </p>
        ) : null}
      </ConfirmDialog>
    </div>
  );
}
