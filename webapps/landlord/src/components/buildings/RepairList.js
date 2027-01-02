import {
  addBuildingRepair,
  deleteDocumentByKey,
  fetchProperties,
  fetchTenants,
  QueryKeys,
  removeBuildingRepair,
  updateBuildingRepair
} from '../../utils/restcalls';
import { LuPencil, LuTrash2 } from 'react-icons/lu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '../ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '../ui/table';
import {
  forwardRef,
  useCallback,
  useContext,
  useImperativeHandle,
  useMemo,
  useRef,
  useState
} from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge } from '../ui/badge';
import { Button } from '../ui/button';
import ConfirmDialog from '../ConfirmDialog';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import NumberFormat from '../NumberFormat';
import ResponsiveDialog from '../ResponsiveDialog';
import { Separator } from '../ui/separator';
import { StoreContext } from '../../store';
import { Switch } from '../ui/switch';
import { Textarea } from '../ui/textarea';
import moment from 'moment';
import { toast } from 'sonner';
import { apiFetcher, uploadDocument } from '../../utils/fetch';
import FileDownload from 'js-file-download';
import { formatMoneyBox, readAmountBox } from '../../utils/numberformat';
import { greekReasonOf } from '../../utils/serverReason';
import { landsOnAClosedMonth } from '../../utils/repairMonth';
import { termMonthYearNominative } from '../../utils/greekMonths';
import { useForm } from 'react-hook-form';
import useTranslation from 'next-translate/useTranslation';
import { z } from 'zod';
import { zodResolver } from '@hookform/resolvers/zod';

const repairCategories = [
  'plumbing',
  'electrical',
  'elevator',
  'roof',
  'facade',
  'heating',
  'doors_windows',
  'painting',
  'flooring',
  'general',
  'other'
];

// `name (specialty)` alone rendered two IDENTICAL options when a building held
// two contractors of the same trade with the same name, so the landlord could
// not tell which one a repair's cost would be attributed to. Append the first
// available discriminator (company, then phone, then Tax ID) — never invent one
// and never drop the trade, which is the primary way the list is scanned.
function _contractorLabel(c, t) {
  const base = `${c.name} (${t(c.specialty)})`;
  const extra = c.company || c.phone || c.taxId;
  return extra ? `${base} — ${extra}` : base;
}

const repairStatuses = ['planned', 'in_progress', 'completed', 'cancelled'];

const repairUrgencies = ['emergency', 'normal', 'low'];

const chargeableToOptions = ['owners', 'tenants', 'split'];

// custom_ratio / custom_percentage are DELIBERATELY absent. Both allocators read
// `customAllocations`, and RepairSchema has no such field (BuildingExpenseSchema
// does — building.ts:132). So the allocator's `totalRatio === 0` / `!allocation`
// branches (1_base.ts:818, :857) return 0 for every unit, ownerPortion is 0 for a
// 'tenants' repair, and the Αχρέωτα net drops the row at :465 — the whole cost is
// billed to nobody and appears on NO surface. Measured with the compiled
// allocator: a €1000 repair traced €0. The expense dialog rejects the same two
// values via zod (ExpenseFormDialog.js:127); repairs have no equivalent, so the
// only safe fix is not to offer them.
const allocationMethods = [
  { id: 'general_thousandths', labelId: 'General Thousandths' },
  { id: 'heating_thousandths', labelId: 'Heating Thousandths' },
  { id: 'elevator_thousandths', labelId: 'Elevator Thousandths' },
  { id: 'equal', labelId: 'Equal' },
  { id: 'by_surface', labelId: 'By Surface' }
];

// A cost box as the landlord typed it, read as the app's other amount boxes read a typed amount
// (readAmountBox: «1.200» is 1200); as a number box the browser read the thousands dot as a
// decimal point («1.200» was stored 1,20 €). Emptied: 0, as the number box gave. A text that is
// not an amount is NaN: «Invalid format».
const costBox = (v) =>
  typeof v === 'string' && v.trim() === '' ? 0 : readAmountBox(v);

// What a cost box shows for the stored repair (formatMoneyBox), and what it gives back while that
// text is still in it: the number the form sent before, Number(stored ?? '') as z.coerce read the
// number box (0 for none), so that opening and saving changes nothing: also a third decimal, or a
// figure kept as text («123.456» is 123.456, never read as typed).
const storedCost = (locale, v) => {
  const n = Number(v ?? '');
  const text =
    v == null || v === ''
      ? ''
      : Number.isFinite(n)
        ? formatMoneyBox(locale, n)
        : String(v);
  return { text, n };
};
const storedIfUntouched = (value, shown) =>
  shown && typeof value === 'string' && value === shown.text ? shown.n : value;

const schema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  category: z.string().min(1),
  status: z.string().min(1),
  urgency: z.string().min(1),
  estimatedCost: z.preprocess(
    costBox,
    z
      .number({ invalid_type_error: 'Invalid format' })
      .min(0, 'Estimated cost: from €0.00 to €10,000,000.00.')
      .optional()
  ),
  actualCost: z.preprocess(
    costBox,
    z
      .number({ invalid_type_error: 'Invalid format' })
      .min(0, 'Actual cost: from €0.00 to €10,000,000.00.')
      .optional()
  ),
  chargeableTo: z.string().min(1),
  tenantSharePercentage: z.coerce.number().min(0).max(100).optional(),
  allocationMethod: z.string().optional(),
  chargeTerm: z.string().optional(),
  // §2: charge a vacant unit's tenant-share to the owner (real functionality,
  // mirrors building expenses). Default false → vacant share becomes Αχρέωτα.
  chargeOwnerWhenVacant: z.boolean().optional(),
  contractorId: z.string().optional(),
  // Tier I-3.c: subdocument _ids of building.units that this repair is
  // scoped to. Empty = applies to all units (legacy default).
  affectedUnitIds: z.array(z.string()).optional(),
  // reportedDate / startDate / invoiceReference / notes removed: written +
  // stored but read by nobody (audit) — dead fields.
  completionDate: z.string().optional(),
  // Tier I-3.d: storage key returned by /documents/upload after the
  // landlord attaches an invoice scan.
  invoiceDocumentId: z.string().nullable().optional()
}).superRefine((data, ctx) => {
  // A COMPLETED repair that is meant to be charged must carry both a
  // charge month AND a cost — otherwise _distributeRepairCharge silently
  // returns (no chargeTerm / cost<=0) and the repair bills NOBODY, showing
  // up nowhere in rents, the apartment tile, or the breakdown. Planned /
  // in-progress repairs may legitimately lack a final cost/term, and a
  // reserve-funded repair intentionally doesn't bill, so scope the guard
  // to completed + not-reserve-funded.
  // §3: removed the isPaidFromRepairsFund bypass (AI-slop toggle that gated
  // billing on a dead flag). A completed repair with a cost is chargeable.
  const isChargeable = data.status === 'completed';
  if (!isChargeable) return;
  const cost =
    (Number(data.actualCost) || 0) || (Number(data.estimatedCost) || 0);
  if (cost <= 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'A completed repair needs a cost to be charged',
      path: ['actualCost']
    });
  }
  if (!data.chargeTerm) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Pick the month this repair is charged',
      path: ['chargeTerm']
    });
  }
});

const resolveRepair = zodResolver(schema);

function getStatusBadgeVariant(status) {
  switch (status) {
    case 'planned':
      return 'secondary';
    case 'in_progress':
      return 'default';
    case 'completed':
      return 'success';
    case 'cancelled':
      return 'destructive';
    default:
      return 'secondary';
  }
}

function getChargeableToBadge(chargeableTo) {
  switch (chargeableTo) {
    case 'tenants':
      return 'default';
    case 'owners':
      return 'secondary';
    case 'split':
      return 'outline';
    default:
      return 'secondary';
  }
}

function formatTerm(term) {
  if (!term) return '-';
  const str = String(term);
  if (str.length >= 8) {
    const year = str.substring(0, 4);
    const month = str.substring(4, 6);
    return `${month}/${year}`;
  }
  return str;
}

function getCurrentTerm() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  return `${year}${month}0100`;
}

function generateTermOptions() {
  // Wave-24 B13: widen the visible window from -3..+12 to -12..+24 so a
  // landlord can backdate a repair charge up to a year (legitimate after
  // late vendor invoices) and pre-schedule almost two years out.
  const options = [];
  const now = new Date();
  for (let i = -12; i <= 24; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const term = `${year}${month}0100`;
    const label = `${month}/${year}`;
    options.push({ term, label });
  }
  return options;
}

// RepairList is rendered by the Expenses tab with its "Add repair" trigger
// hoisted into the shared top button row (ExpenseList) — so the page holds a
// ref and calls `openAdd()`. The component still owns its own dialog + table;
// it exposes only the add entry point. The whole section (heading + table)
// renders nothing when there are no repairs, so the empty "Επισκευές / Δεν
// βρέθηκαν επισκευές" block no longer occupies the tab (user request 2026-06).
const RepairList = forwardRef(function RepairList({ building }, ref) {
  const { t, lang } = useTranslation('common');
  const queryClient = useQueryClient();
  const [openDialog, setOpenDialog] = useState(false);
  const [openConfirmDelete, setOpenConfirmDelete] = useState(false);
  const [selectedRepair, setSelectedRepair] = useState(null);

  const repairs = building?.repairs || [];
  const contractors = building?.contractors || [];

  // Charge-month options are a fixed relative window (now-12..now+24). A
  // repair can legitimately carry a chargeTerm OUTSIDE that window (a
  // backdated late invoice, or drift as wall-clock advances). When editing
  // such a repair the controlled Select had no matching SelectItem and
  // rendered BLANK — looking broken and tempting the user to pick a wrong
  // in-window month. Union the selected repair's stored term into the list
  // so it always has a labeled option. Keyed on selectedRepair so it
  // refreshes when switching between repairs.
  const termOptions = useMemo(() => {
    const opts = generateTermOptions();
    const stored = selectedRepair?.chargeTerm;
    if (stored && !opts.some((o) => o.term === String(stored))) {
      opts.unshift({ term: String(stored), label: formatTerm(stored) });
    }
    return opts;
  }, [selectedRepair]);

  // Repairs that distribute charges to tenant rents change rent ledgers
  // — the next payment dialog or rent listing must see the updated state.
  // Invalidate building + RENTS + DASHBOARD + TENANTS like ExpenseList.
  const _invalidateAllRepairDependents = () => {
    queryClient.invalidateQueries({
      queryKey: [QueryKeys.BUILDINGS, building._id]
    });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.BUILDINGS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.RENTS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.DASHBOARD] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.TENANTS] });
    // A repair's owner-portion + vacant-unit shares appear on the ΧΡΕΩΣΕΙΣ
    // breakdown panel (separate query key) AND the owner ledger / accounting
    // tabs. Without these, adding/editing/deleting a repair left those surfaces
    // stale until a manual refresh.
    queryClient.invalidateQueries({ queryKey: ['expense-breakdown'] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.OWNERS] });
    queryClient.invalidateQueries({ queryKey: [QueryKeys.ACCOUNTING] });
  };

  const addMutation = useMutation({
    mutationFn: (data) => addBuildingRepair(building._id, data),
    onSuccess: () => {
      _invalidateAllRepairDependents();
      toast.success(t('Repair added'));
    }
  });

  const updateMutation = useMutation({
    mutationFn: (data) => updateBuildingRepair(building._id, data),
    onSuccess: (data) => {
      _invalidateAllRepairDependents();
      // The server reports `billingSkipped:'equal-frozen'` when an `equal`
      // repair's re-distribution was deliberately left alone because a tenant has
      // already fully paid the charge month (a partial re-division would break
      // Σ(shares)=cost). The repair's own fields DID save, so this is a 200 —
      // but toasting plain success let the table show a new cost while the
      // ledger kept the old one, with the difference billed to nobody.
      if (data?.billingSkipped === 'equal-frozen') {
        toast.warning(
          t(
            'Saved, but the charges were NOT recalculated: a tenant has already paid this charge month and «Equal» allocation cannot be split part-way. Use a different charge month, or another allocation method.'
          ),
          { duration: 12000 }
        );
        return;
      }
      toast.success(t('Repair updated'));
    }
  });

  const removeMutation = useMutation({
    mutationFn: (repairId) => removeBuildingRepair(building._id, repairId),
    onSuccess: () => {
      _invalidateAllRepairDependents();
      toast.success(t('Repair removed'));
    }
  });

  // the organisation's locale, as the app writes its amounts (NumberFormat, ExpenseFormDialog)
  const locale = useContext(StoreContext)?.organization?.selected?.locale;
  const shownCosts = useMemo(
    () =>
      selectedRepair
        ? {
            estimatedCost: storedCost(locale, selectedRepair.estimatedCost),
            actualCost: storedCost(locale, selectedRepair.actualCost)
          }
        : null,
    [selectedRepair, locale]
  );
  const shownCostsRef = useRef(shownCosts);
  shownCostsRef.current = shownCosts;
  const initialValues = useMemo(
    () => ({
      title: selectedRepair?.title ?? '',
      description: selectedRepair?.description ?? '',
      category: selectedRepair?.category ?? 'general',
      status: selectedRepair?.status ?? 'planned',
      urgency: selectedRepair?.urgency ?? 'normal',
      estimatedCost: shownCosts?.estimatedCost.text ?? '',
      actualCost: shownCosts?.actualCost.text ?? '',
      chargeableTo: selectedRepair?.chargeableTo ?? 'owners',
      tenantSharePercentage: selectedRepair?.tenantSharePercentage ?? 50,
      chargeOwnerWhenVacant: selectedRepair?.chargeOwnerWhenVacant ?? false,
      allocationMethod:
        selectedRepair?.allocationMethod ?? 'general_thousandths',
      chargeTerm: selectedRepair?.chargeTerm
        ? String(selectedRepair.chargeTerm)
        : getCurrentTerm(),
      contractorId: selectedRepair?.contractorId ?? '',
      completionDate: selectedRepair?.completionDate
        ? selectedRepair.completionDate.substring(0, 10)
        : '',
      invoiceDocumentId: selectedRepair?.invoiceDocumentId ?? null,
      affectedUnitIds: Array.isArray(selectedRepair?.affectedUnitIds)
        ? selectedRepair.affectedUnitIds
        : []
    }),
    [selectedRepair, shownCosts]
  );

  const {
    register,
    handleSubmit,
    reset,
    watch,
    setValue,
    setError,
    clearErrors,
    formState: { errors, isSubmitting }
  } = useForm({
    // a cost box still showing its stored figure gives back the stored number (storedCost)
    resolver: (values, context, options) =>
      resolveRepair(
        {
          ...values,
          estimatedCost: storedIfUntouched(
            values.estimatedCost,
            shownCostsRef.current?.estimatedCost
          ),
          actualCost: storedIfUntouched(
            values.actualCost,
            shownCostsRef.current?.actualCost
          )
        },
        context,
        options
      ),
    defaultValues: initialValues,
    values: initialValues
  });

  const category = watch('category');
  const status = watch('status');
  const urgency = watch('urgency');
  const chargeableTo = watch('chargeableTo');
  const allocationMethod = watch('allocationMethod');
  const chargeTerm = watch('chargeTerm');
  const contractorId = watch('contractorId');
  const affectedUnitIds = watch('affectedUnitIds') || [];
  const invoiceDocumentId = watch('invoiceDocumentId');
  const chargeOwnerWhenVacant = watch('chargeOwnerWhenVacant');
  // A repair ALREADY SAVED with custom_ratio/custom_percentage must still render
  // a labelled option (a controlled Select with no matching SelectItem goes
  // blank — the same trap already solved for chargeTerm above), but it is marked
  // and warned so the user changes it rather than re-saving a method that bills
  // nobody.
  // 'fixed' belongs here for the SAME reason as the custom_* pair: its allocator
  // reads `customAllocations` (1_base.ts:796-808) and RepairSchema has none, so every
  // unit resolves to 0 and the whole cost vanishes. Not in the dropdown — reachable
  // only via the API or a stored legacy value, which is what the banner names.
  const UNSUPPORTED_METHODS = ['custom_ratio', 'custom_percentage', 'fixed'];
  const isUnsupportedMethod = UNSUPPORTED_METHODS.includes(allocationMethod);
  const methodOptions = useMemo(() => {
    if (!allocationMethod) return allocationMethods;
    if (allocationMethods.some((m) => m.id === allocationMethod)) {
      return allocationMethods;
    }
    return [
      ...allocationMethods,
      { id: allocationMethod, labelId: allocationMethod, unsupported: true }
    ];
  }, [allocationMethod]);
  const estimatedCostW = watch('estimatedCost');
  const actualCostW = watch('actualCost');
  const tenantSharePercentageW = watch('tenantSharePercentage');

  // MUST mirror the server's repairTenantSharePercentage (1_base.ts:943):
  // chargeableTo wins; the stored % is meaningful only for 'split'. Reading the
  // schema-default 0 for a 'tenants' repair inverts the split.
  const repairTenantShare = useMemo(() => {
    if (chargeableTo === 'tenants') return 100;
    if (chargeableTo === 'owners') return 0;
    const p = Number(tenantSharePercentageW);
    return Number.isFinite(p) ? Math.max(0, Math.min(100, p)) : 0;
  }, [chargeableTo, tenantSharePercentageW]);

  // Same precedence as the writer: actualCost wins when set, else estimated.
  const repairCost = useMemo(() => {
    const a = Number(actualCostW);
    if (Number.isFinite(a) && a > 0) return a;
    const e = Number(estimatedCostW);
    return Number.isFinite(e) && e > 0 ? e : 0;
  }, [actualCostW, estimatedCostW]);

  // Tier I-3.b: any chargeableTo value (owners / tenants / split) opens the
  // allocation picker + chargeTerm. Owner-side now persists via
  // ownerMonthlyExpenses[] (see buildingmanager._distributeRepairCharge).
  const showAllocationFields = chargeableTo !== undefined;
  // The tenant share input remains split-only (it's meaningless for the
  // pure tenants/owners cases).
  const showTenantSharePercentage = chargeableTo === 'split';

  // Resolve unit.propertyId → property.name so the picker shows
  // human-readable labels instead of bare ObjectIds. The properties index
  // is shared across the app — react-query dedupes the request so this
  // is free if any other surface already loaded it this session.
  const { data: allPropertiesPage } = useQuery({
    queryKey: [QueryKeys.PROPERTIES],
    queryFn: fetchProperties,
    staleTime: 60_000
  });
  const allProperties = useMemo(() => {
    if (Array.isArray(allPropertiesPage)) return allPropertiesPage;
    return allPropertiesPage?.items || [];
  }, [allPropertiesPage]);
  const propertyNameById = useMemo(() => {
    const map = new Map();
    for (const p of allProperties) {
      if (p?._id) map.set(String(p._id), p.name || '');
    }
    return map;
  }, [allProperties]);

  // Αχρέωτα pre-flight: a tenant-borne share on a unit vacant for the charge
  // term with the vacant→owner switch OFF is billed to NOBODY —
  // _distributeRepairCharge (buildingmanager ~6059) writes no row and the money
  // exists only as a computed total. Correct, but it was silent. Warn, don't change it.
  const { data: tenantsPage } = useQuery({
    queryKey: [QueryKeys.TENANTS],
    queryFn: () => fetchTenants(),
    staleTime: 60_000
  });
  // TERM-AWARE, mirroring the server's _occupiedFromOccupancyRows
  // (buildingmanager.ts:6137) at YYYYMM granularity: the lease window AND the
  // per-property entry/exit window must both cover the charge term. The first
  // version dropped any tenant with `terminated || terminationDate` and ignored
  // chargeTerm entirely, which diverged FOUR ways — a future-start lease and a
  // past per-property exitDate both read as occupied (no banner on the exact
  // silent-money case), while a backdated repair on a since-terminated tenant
  // and an archived-but-in-window tenant both fired the banner on money the
  // server does bill.
  const occupiedPropertyIds = useMemo(() => {
    const list = Array.isArray(tenantsPage)
      ? tenantsPage
      : tenantsPage?.pages?.flatMap((p) => p.data || p) ||
        tenantsPage?.items ||
        [];
    const ymTerm = Math.floor(Number(chargeTerm || getCurrentTerm()) / 10000);
    const toYM = (d) => {
      if (!d) return null;
      const m = moment(d);
      return m.isValid() ? m.year() * 100 + (m.month() + 1) : null;
    };
    const out = new Set();
    for (const tn of list) {
      const begin = toYM(tn?.beginDate);
      // terminationDate wins over endDate, exactly as the server does.
      const end = toYM(tn?.terminationDate || tn?.endDate);
      if (begin !== null && ymTerm < begin) continue;
      if (end !== null && ymTerm > end) continue;
      for (const p of tn?.properties || []) {
        const pid = p?.propertyId || p?.property?._id;
        if (!pid) continue;
        const pEntry = toYM(p?.entryDate);
        const pExit = toYM(p?.exitDate);
        if (pEntry !== null && ymTerm < pEntry) continue;
        if (pExit !== null && ymTerm > pExit) continue;
        out.add(String(pid));
      }
    }
    return out;
  }, [tenantsPage, chargeTerm]);

  const buildingUnits = useMemo(() => {
    return (building?.units || []).map((u) => ({
      ...u,
      // Backfill propertyName + a friendly label even when the source
      // unit doc lacks them. Floor "0" is meaningful (ground floor) so
      // we surface it explicitly. The picker reads `propertyName` and
      // `unitLabel` so this object stays drop-in compatible with the
      // existing JSX below.
      propertyName:
        u.propertyName ||
        propertyNameById.get(String(u.propertyId)) ||
        '',
      unitLabel:
        u.unitLabel ||
        u.name ||
        (typeof u.floor === 'number'
          ? `Όροφος ${u.floor}`
          : '')
    }));
  }, [building?.units, propertyNameById]);

  // Empty selection = all units, matching the writer's rule.
  const targetedUnits = useMemo(() => {
    if (!affectedUnitIds.length) return buildingUnits;
    const sel = new Set(affectedUnitIds.map(String));
    return buildingUnits.filter((u) => sel.has(String(u._id)));
  }, [buildingUnits, affectedUnitIds]);

  // Owner-occupied units DO get an owner row, so they are not uncovered.
  const uncoveredUnits = useMemo(() => {
    if (chargeOwnerWhenVacant) return [];
    if (repairTenantShare <= 0) return [];
    return targetedUnits.filter(
      (u) =>
        u.occupancyType !== 'owner_occupied' &&
        !occupiedPropertyIds.has(String(u.propertyId))
    );
  }, [
    targetedUnits,
    occupiedPropertyIds,
    chargeOwnerWhenVacant,
    repairTenantShare
  ]);

  // «Μοιρασμένο» (split) whose percentage is 0 or 100 is NOT a split at all — it
  // is silently the same as picking «Ιδιοκτήτες» or «Ενοικιαστές», while the badge
  // on the list and the dropdown both keep saying "shared". Measured on the live
  // realm: a €100 split-at-0% repair put 100,00 € on the OWNERS and 0 € on the
  // tenants. Nothing was lost, but nothing was shared either, and no surface said
  // so. The degenerate ends need naming, not blocking — 0 % is a legitimate way to
  // express "owner pays it all", it just must not masquerade as a split.
  const degenerateSplit = useMemo(() => {
    if (chargeableTo !== 'split') return null;
    const p = Number(tenantSharePercentageW);
    if (!Number.isFinite(p)) return null;
    if (p <= 0) return 'owners';
    if (p >= 100) return 'tenants';
    return null;
  }, [chargeableTo, tenantSharePercentageW]);

  // The allocation method can be undividable for THIS building, exactly as in the
  // expense dialog — which has had this guard since ExpenseFormDialog.js:756-792
  // while the repair dialog never got it. A ‰ method whose denominator sums to 0,
  // or by_surface with no surfaces, divides by zero: every unit computes a 0 share
  // and the whole cost is billed to nobody. Same three checks, same denominators as
  // the engine (‰ over ALL units, by_surface over units with a propertyId).
  const allocationBlocker = useMemo(() => {
    const m = allocationMethod;
    if (!m) return null;
    const _sum = (list, f) =>
      list.reduce((s, u) => s + (Number(u?.[f]) || 0), 0);
    const unitsWithProperty = buildingUnits.filter((u) => u.propertyId);
    if (unitsWithProperty.length === 0) {
      return t(
        'This repair would be charged to nobody. Link the units to properties on the Units tab first.'
      );
    }
    const THOUSANDTHS = {
      general_thousandths: 'generalThousandths',
      heating_thousandths: 'heatingThousandths',
      elevator_thousandths: 'elevatorThousandths'
    };
    if (THOUSANDTHS[m] && _sum(buildingUnits, THOUSANDTHS[m]) === 0) {
      return t(
        'The units have no thousandths for this method. Every unit would compute a zero share, so the whole cost would be charged to nobody. Pick another method or set the thousandths on the Units tab.'
      );
    }
    if (m === 'by_surface' && _sum(unitsWithProperty, 'surface') === 0) {
      return t(
        'The linked units have no surface (m²). Every unit would compute a zero share, so the whole cost would be charged to nobody. Pick another method or set the surfaces first.'
      );
    }
    return null;
  }, [allocationMethod, buildingUnits, t]);

  // The OWNER side of a repair ignores affectedUnitIds: _allocateOwnerAmountPerUnit
  // (buildingmanager.ts:2818) reduces over EVERY managed unit and takes no unit
  // filter, while the TENANT side honours the selection. Measured on the live
  // realm: 3 units ticked, the €100 owner portion split across all 11 (9,09 € each).
  // Warn whenever an owner portion exists AND the selection is a strict subset, so
  // the landlord is not misled into thinking the tick-boxes scoped the owner charge.
  const ownerIgnoresSelection = useMemo(() => {
    if (repairTenantShare >= 100) return null; // no owner portion at all
    const managedCount = buildingUnits.filter((u) => u.propertyId).length;
    const selectedManaged = targetedUnits.filter((u) => u.propertyId).length;
    if (!affectedUnitIds?.length) return null; // empty = "all units", no mismatch
    if (selectedManaged === 0 || managedCount === 0) return null;
    if (selectedManaged >= managedCount) return null;
    return { selectedManaged, managedCount };
  }, [repairTenantShare, buildingUnits, targetedUnits, affectedUnitIds]);

  // Tier I-3.f upload state: tracks the in-flight invoice upload so we can
  // disable the submit button + show progress in the helper text.
  const [invoiceUploading, setInvoiceUploading] = useState(false);
  // Ref to the file input so we can reset it after upload+remove (F6-repair).
  // Without this, the same file cannot be re-picked after Remove because the
  // input retains the prior selection and onChange does not fire for the
  // same value.
  const invoiceFileInputRef = useRef(null);
  // Track keys uploaded BUT not yet committed to a saved repair so we can
  // best-effort delete them when the dialog is cancelled (F4-repair).
  const pendingInvoiceKeyRef = useRef(null);

  const handleAdd = useCallback(() => {
    setSelectedRepair(null);
    reset();
    setOpenDialog(true);
  }, [reset]);

  // The page's shared top button row triggers "Add repair" through this ref.
  useImperativeHandle(ref, () => ({ openAdd: handleAdd }), [handleAdd]);

  const handleEdit = useCallback((repair) => {
    setSelectedRepair(repair);
    setOpenDialog(true);
  }, []);

  const handleDelete = useCallback((repair) => {
    setSelectedRepair(repair);
    setOpenConfirmDelete(true);
  }, []);

  const handleConfirmDelete = useCallback(async () => {
    try {
      // F4-repair: clean up the invoice file BEFORE removing the
      // repair record so a network failure between the two doesn't
      // orphan the file. Best-effort — server endpoint is idempotent
      // and the repair delete is the user-visible primary action.
      const orphanInvoiceKey = selectedRepair?.invoiceDocumentId;
      if (orphanInvoiceKey) {
        await deleteDocumentByKey(orphanInvoiceKey).catch(() => {});
      }
      await removeMutation.mutateAsync(selectedRepair._id);
    } catch (error) {
      toast.error(
        error?.response?.status === 404 && selectedRepair?._id
          ? t('The repair «{{title}}» no longer exists. Reload the page.', {
              title: selectedRepair.title
            })
          : greekReasonOf(error, { statuses: [403, 409] }) ||
              t('Failed to remove repair')
      );
    }
  }, [selectedRepair, removeMutation, t]);

  // View an attached invoice. A raw <a href> navigation to the gateway
  // sends only cookies — never the in-memory Authorization / organizationId
  // headers — so the document endpoint (needAccessToken) always 401s and
  // the invoice was unviewable. Fetch the blob through apiFetcher (which
  // carries both headers) and open it in a new tab. Open the tab
  // synchronously before the await so the popup blocker treats it as a
  // user-gesture, then point it at the blob URL once it resolves.
  const handleViewInvoice = useCallback(
    async (key) => {
      if (!key) return;
      const win = window.open('', '_blank');
      try {
        const res = await apiFetcher().get(
          `/documents/by-key?key=${encodeURIComponent(key)}`,
          { responseType: 'blob' }
        );
        const url = URL.createObjectURL(res.data);
        if (win) {
          win.location = url;
        } else {
          // Popup blocked — fall back to a download.
          FileDownload(res.data, key.split('/').pop() || 'invoice');
        }
        // Revoke after a delay so the new tab has time to load the blob.
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      } catch (e) {
        if (win) win.close();
        toast.error(t('Something went wrong'));
      }
    },
    [t]
  );

  const handleClose = useCallback(() => {
    // F4-repair: if the user uploaded an invoice in this session but is
    // closing the dialog WITHOUT saving (Cancel / Esc / outside-click),
    // delete the orphaned file. Skip if the upload happened on an
    // already-saved repair (we'd be deleting the saved invoice — only
    // discard NEW uploads that never reached the database).
    const pending = pendingInvoiceKeyRef.current;
    const wasOnExistingRepair = !!selectedRepair?.invoiceDocumentId;
    if (
      pending &&
      (!wasOnExistingRepair || pending !== selectedRepair.invoiceDocumentId)
    ) {
      deleteDocumentByKey(pending).catch(() => {});
    }
    pendingInvoiceKeyRef.current = null;
    setOpenDialog(false);
    setSelectedRepair(null);
    reset();
  }, [reset, selectedRepair]);

  const onSubmit = useCallback(
    async (data) => {
      // A month that has ended is closed for every tenant: shares put there reach
      // no rent (utils/repairMonth.js). Refuse here, under the field, before
      // anything is sent.
      if (
        landsOnAClosedMonth(data, {
          currentTerm: getCurrentTerm(),
          stored: selectedRepair
        })
      ) {
        setError('chargeTerm', {
          type: 'closedMonth',
          message: t(
            'The month {{month}} is closed for the tenants. Choose the current month or a later one.',
            { month: termMonthYearNominative(data.chargeTerm, lang) }
          )
        });
        return;
      }
      try {
        const payload = {
          ...data,
          chargeTerm: data.chargeTerm ? Number(data.chargeTerm) : undefined,
          tenantSharePercentage:
            data.chargeableTo === 'split'
              ? data.tenantSharePercentage
              : undefined,
          // Tier I-3.b: allocation method matters for any chargeableTo value
          // because ownerMonthlyExpenses now also reads it (the owner-side
          // entry uses the same method to size the per-unit owner share if
          // we ever expand to per-unit owner billing). Preserve it across
          // owner / tenants / split so an edit doesn't reset to default.
          allocationMethod: data.chargeableTo
            ? data.allocationMethod
            : undefined,
          affectedUnitIds: Array.isArray(data.affectedUnitIds)
            ? data.affectedUnitIds.filter(Boolean)
            : [],
          invoiceDocumentId: data.invoiceDocumentId ?? null
        };
        if (selectedRepair?._id) {
          // Thread the building's __v so the server can detect
          // concurrent repair edits (two tabs racing).
          await updateMutation.mutateAsync({
            ...payload,
            _id: selectedRepair._id,
            ...(typeof building?.__v === 'number'
              ? { __v: building.__v }
              : {})
          });
        } else {
          await addMutation.mutateAsync(payload);
        }
        // The invoice is now committed; clear the pending-upload ref so
        // handleClose doesn't try to delete the freshly-saved file.
        pendingInvoiceKeyRef.current = null;
        handleClose();
      } catch (error) {
        toast.error(
          error?.response?.status === 404 && selectedRepair?._id
            ? t('The repair «{{title}}» no longer exists. Reload the page.', {
                title: selectedRepair.title
              })
            : greekReasonOf(error, { statuses: [403, 409, 422] }) ||
                t('Something went wrong')
        );
      }
    },
    [
      selectedRepair,
      addMutation,
      updateMutation,
      handleClose,
      setError,
      t,
      lang
    ]
  );

  return (
    <>
      {/* The whole Επισκευές section (heading + table) renders only when at
          least one repair exists. The "Add repair" button now lives in the
          shared top button row (ExpenseList) — see the page's onAddRepair
          wiring — so an empty building shows no Επισκευές block at all. */}
      {repairs.length > 0 && (
        <div>
          <h3 className="font-display text-headline mb-4">{t('Repairs')}</h3>
          <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('Title')}</TableHead>
              <TableHead>{t('Category')}</TableHead>
              <TableHead>{t('Status')}</TableHead>
              <TableHead>{t('Charged to')}</TableHead>
              <TableHead className="text-right">{t('Cost')}</TableHead>
              <TableHead>{t('Charge Month')}</TableHead>
              <TableHead className="text-right">{t('Actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {repairs.map((repair) => (
              <TableRow key={repair._id}>
                <TableCell className="font-medium">
                  <div>
                    {repair.title}
                    {repair.urgency === 'emergency' && (
                      <Badge variant="destructive" className="ml-2 text-xs">
                        {t('emergency')}
                      </Badge>
                    )}
                  </div>
                </TableCell>
                <TableCell>{t(repair.category)}</TableCell>
                <TableCell>
                  <Badge variant={getStatusBadgeVariant(repair.status)}>
                    {t(repair.status)}
                  </Badge>
                </TableCell>
                <TableCell>
                  <Badge variant={getChargeableToBadge(repair.chargeableTo)}>
                    {t(repair.chargeableTo || 'owners')}
                    {repair.chargeableTo === 'split' &&
                      repair.tenantSharePercentage != null &&
                      ` (${repair.tenantSharePercentage}%)`}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  <NumberFormat
                    value={repair.actualCost || repair.estimatedCost || 0}
                  />
                </TableCell>
                <TableCell>{formatTerm(repair.chargeTerm)}</TableCell>
                <TableCell className="text-right">
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => handleEdit(repair)}
                    aria-label={t('Edit')}
                    >
                      <LuPencil className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      onClick={() => handleDelete(repair)}
                    aria-label={t('Delete')}
                    >
                      <LuTrash2 className="size-4" />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
          </Table>
        </div>
      )}

      <ResponsiveDialog
        open={openDialog}
        // Route ALL close paths (Esc, the X button, programmatic) through
        // handleClose so the orphan-invoice cleanup + form reset always
        // run. Wiring the bare setOpenDialog here let Esc/X dismiss the
        // dialog without deleting a freshly-uploaded-but-unsaved invoice,
        // leaking the file in storage.
        setOpen={(v) => (v ? setOpenDialog(true) : handleClose())}
        className="sm:max-w-3xl md:max-w-4xl"
        renderHeader={() =>
          selectedRepair ? t('Edit repair') : t('Add repair')
        }
        renderContent={() => (
          <form onSubmit={handleSubmit(onSubmit)} autoComplete="off">
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="title">{t('Title')}</Label>
                <Input id="title" {...register('title')} />
                {errors.title && (
                  <p className="text-sm text-destructive">
                    {errors.title.message}
                  </p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="description">{t('Description')}</Label>
                <Textarea
                  id="description"
                  {...register('description')}
                  rows={2}
                />
              </div>

              <div className="sm:flex sm:gap-2">
                <div className="space-y-2 flex-1">
                  <Label>{t('Category')}</Label>
                  <Select
                    value={category}
                    onValueChange={(val) => setValue('category', val)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {repairCategories.map((cat) => (
                        <SelectItem key={cat} value={cat}>
                          {t(cat)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2 flex-1">
                  <Label>{t('Status')}</Label>
                  <Select
                    value={status}
                    onValueChange={(val) => setValue('status', val)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {repairStatuses.map((st) => (
                        <SelectItem key={st} value={st}>
                          {t(st)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2 flex-1">
                  <Label>{t('Urgency')}</Label>
                  <Select
                    value={urgency}
                    onValueChange={(val) => setValue('urgency', val)}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {repairUrgencies.map((urg) => (
                        <SelectItem key={urg} value={urg}>
                          {t(urg)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <Separator />

              <div className="sm:flex sm:gap-2">
                <div className="space-y-2 flex-1">
                  <Label htmlFor="estimatedCost">{t('Estimated Cost')}</Label>
                  <Input
                    id="estimatedCost"
                    type="text"
                    inputMode="decimal"
                    {...register('estimatedCost')}
                  />
                  {errors.estimatedCost && (
                    <p className="text-label text-oxide">
                      {t(errors.estimatedCost.message)}
                    </p>
                  )}
                </div>

                <div className="space-y-2 flex-1">
                  <Label htmlFor="actualCost">{t('Actual Cost')}</Label>
                  <Input
                    id="actualCost"
                    type="text"
                    inputMode="decimal"
                    {...register('actualCost')}
                  />
                  {errors.actualCost && (
                    <p className="text-label text-oxide">
                      {t(errors.actualCost.message)}
                    </p>
                  )}
                </div>
              </div>

              {/* Tier I-3.g: clarify which of (estimated, actual) drives
                  the rent/owner ledger so users don't second-guess the
                  field after entering both. */}
              <p className="text-label text-ink-muted">
                {t(
                  'While pending, the estimated cost drives billing. Once an actual cost is entered, it replaces the estimate.'
                )}
              </p>
              <p className="text-label text-ink-muted">
                {t(
                  'When you change the cost, the charge for the chosen month is recomputed (delta = new − old). If tenants already paid, the difference appears as a debt or credit on the next rent statement for that month.'
                )}
              </p>

              <Separator />

              <div className="space-y-2">
                <Label>{t('Charged to')}</Label>
                <Select
                  value={chargeableTo}
                  onValueChange={(val) => setValue('chargeableTo', val)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {chargeableToOptions.map((opt) => (
                      <SelectItem key={opt} value={opt}>
                        {t(opt)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {showTenantSharePercentage && (
                <div className="space-y-2">
                  <Label htmlFor="tenantSharePercentage">
                    {t('Tenant share')} (%)
                  </Label>
                  <Input
                    id="tenantSharePercentage"
                    type="number"
                    min="0"
                    max="100"
                    {...register('tenantSharePercentage')}
                  />
                  {degenerateSplit === 'owners' && (
                    <p className="text-label text-oxide">
                      {t(
                        'A 0% tenant share is not a split: the WHOLE cost goes to the owners and nothing is charged to any tenant. The repair will still be labelled «Shared». Pick «Owners» to say this plainly, or enter a share above 0.'
                      )}
                    </p>
                  )}
                  {degenerateSplit === 'tenants' && (
                    <p className="text-label text-oxide">
                      {t(
                        'A 100% tenant share is not a split: the WHOLE cost goes to the tenants and nothing is charged to any owner. The repair will still be labelled «Shared». Pick «Tenants» to say this plainly, or enter a share below 100.'
                      )}
                    </p>
                  )}
                </div>
              )}

              {showAllocationFields && (
                <>
                  <div className="sm:flex sm:gap-2">
                    <div className="space-y-2 flex-1">
                      <Label>{t('Allocation method')}</Label>
                      <Select
                        value={allocationMethod}
                        onValueChange={(val) =>
                          setValue('allocationMethod', val)
                        }
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {methodOptions.map((m) => (
                            <SelectItem key={m.id} value={m.id}>
                              {t(m.labelId)}
                              {m.unsupported ? ' ⚠' : ''}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {isUnsupportedMethod && (
                        <div className="rounded-md border border-oxide/40 bg-oxide-tint/40 p-2.5 text-sm text-ink">
                          {t(
                            'This allocation method does not work for repairs — the cost is charged to nobody and appears on no surface. Pick another method.'
                          )}
                        </div>
                      )}
                      {!isUnsupportedMethod && allocationBlocker && (
                        <div className="rounded-md border border-oxide/40 bg-oxide-tint/40 p-2.5 text-sm text-ink">
                          {allocationBlocker}
                        </div>
                      )}
                    </div>

                    <div className="space-y-2 flex-1">
                      <Label>{t('Charge Month')}</Label>
                      <Select
                        value={chargeTerm}
                        onValueChange={(val) => {
                          setValue('chargeTerm', val);
                          clearErrors('chargeTerm');
                        }}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {termOptions.map((opt) => (
                            <SelectItem key={opt.term} value={opt.term}>
                              {opt.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {errors.chargeTerm && (
                        <p
                          className="text-label text-oxide"
                          data-cy="repairChargeTermError"
                        >
                          {errors.chargeTerm.type === 'closedMonth'
                            ? errors.chargeTerm.message
                            : t(errors.chargeTerm.message)}
                        </p>
                      )}
                    </div>
                  </div>

                  {/* §2: only meaningful when tenants bear a share (tenants /
                      split). For an 'owners' repair there is no vacant-tenant
                      share to route. */}
                  {chargeableTo !== 'owners' && (
                    <div className="space-y-1">
                      <div className="flex items-center gap-3">
                        <Switch
                          checked={watch('chargeOwnerWhenVacant')}
                          onCheckedChange={(val) =>
                            setValue('chargeOwnerWhenVacant', val)
                          }
                        />
                        <Label>{t('Charge owner for vacant units')}</Label>
                      </div>
                      <p className="text-label text-ink-muted">
                        {t(
                          "When a unit is vacant, charge its tenant-share of this repair to the owner. Off: it stays uncollected (Αχρέωτα)."
                        )}
                      </p>
                      {uncoveredUnits.length > 0 && (
                        <div className="mt-2 rounded-md border border-oxide/40 bg-oxide-tint/40 p-2.5 text-sm text-ink">
                          <div className="font-medium">
                            {t(
                              '{{count}} of the selected units are vacant this month',
                              { count: uncoveredUnits.length }
                            )}
                          </div>
                          <div className="mt-1 text-label text-ink-muted">
                            {t(
                              'Their share of this repair will NOT be charged to anyone — it stays uncollected (Αχρέωτα) and appears only in the ΧΡΕΩΣΕΙΣ panel total. Turn the switch above on to charge it to the owner instead.'
                            )}
                          </div>
                          {/* NO € figure here, deliberately. The first version
                              estimated it as (cost x tenantShare) x
                              (uncovered / targeted) — a unit-COUNT ratio, which
                              is only right for `equal`. The server divides by
                              the method's own denominator (SIGMA-permille over ALL
                              units, or SIGMA m2 over managed ones), so for 10 units
                              at 100permille with one affected the banner said EUR1000
                              where the server bills EUR100: a 10x over-statement,
                              measured against the compiled allocator. On a
                              banner whose whole purpose is to quantify money at
                              risk, "approximately" does not cover an order of
                              magnitude. Reimplementing five allocation methods
                              client-side would just drift from the engine, so
                              the count is stated and the amount is not. */}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Tier I-3.c: per-unit scoping. Empty = all units, which
                      preserves the legacy default. We list each unit by its
                      most descriptive label (atak + label/name + property).
                      A multi-select dropdown would obscure how many units
                      are checked, so a checkbox list is preferred even at
                      30+ units. */}
                  {buildingUnits.length > 0 && (
                    <div className="space-y-2">
                      <Label>{t('Affected units')}</Label>
                      <p className="text-label text-ink-muted">
                        {t(
                          'Affected units (optional — leave empty to charge all units)'
                        )}
                      </p>
                      {ownerIgnoresSelection && (
                        <p className="text-label text-oxide">
                          {t(
                            'This selection scopes the TENANT share only. The owner share of this repair is always spread over all {{total}} managed units of the building, not just the {{selected}} ticked here.',
                            {
                              selected: ownerIgnoresSelection.selectedManaged,
                              total: ownerIgnoresSelection.managedCount
                            }
                          )}
                        </p>
                      )}
                      <div className="grid sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto border border-stone-line rounded-md p-2">
                        {buildingUnits.map((u) => {
                          const uid = String(u._id);
                          const checked = affectedUnitIds.includes(uid);
                          // The property name already encodes the floor
                          // ("ΟΔΟΣ ΕΨΙΛΟΝ 28 - Υπόγειο" / "- Όροφος 1"),
                          // so appending floor + unitLabel repeated it up
                          // to 3×. Only add a floor/unit suffix when the
                          // name doesn't already carry one. ATAK stays as
                          // the tiebreaker for units sharing a floor.
                          const nameHasFloor =
                            /Υπόγειο|Ισόγειο|Όροφος|Floor|Étage|Piso|Andar|Stockwerk/i.test(
                              u.propertyName || ''
                            );
                          const floorPart =
                            !nameHasFloor && typeof u.floor === 'number'
                              ? t('Floor {{n}}', { n: u.floor })
                              : '';
                          const labelParts = [
                            u.propertyName,
                            floorPart,
                            !nameHasFloor ? u.unitLabel : '',
                            u.atakNumber ? `ATAK ${u.atakNumber}` : ''
                          ].filter(Boolean);
                          return (
                            <label
                              key={uid}
                              className="flex items-center gap-2 text-sm cursor-pointer"
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  const next = e.target.checked
                                    ? [...affectedUnitIds, uid]
                                    : affectedUnitIds.filter((x) => x !== uid);
                                  setValue('affectedUnitIds', next, {
                                    shouldDirty: true
                                  });
                                }}
                              />
                              <span>{labelParts.join(' — ')}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </>
              )}

              <Separator />

              {/* reportedDate + startDate inputs removed: both were written and
                  stored but READ BY NOBODY (audit) — dead fields. Only the
                  completion date is kept (it records when the work finished). */}
              <div className="sm:flex sm:gap-2">
                <div className="space-y-2 flex-1">
                  <Label htmlFor="completionDate">
                    {t('Completed date')}
                  </Label>
                  <Input
                    id="completionDate"
                    type="date"
                    {...register('completionDate')}
                  />
                </div>
              </div>

              {contractors.length > 0 && (
                <div className="space-y-2">
                  <Label>{t('Contractor')}</Label>
                  <Select
                    // Radix Select forbids empty-string SelectItem values
                    // (it crashes the dialog on open). Map the schema's
                    // empty/null contractorId to a __none__ sentinel for
                    // the UI, and translate back on change.
                    value={contractorId || '__none__'}
                    onValueChange={(val) =>
                      setValue('contractorId', val === '__none__' ? '' : val, {
                        shouldDirty: true
                      })
                    }
                  >
                    <SelectTrigger>
                      <SelectValue placeholder={t('Select contractor')} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">{t('None')}</SelectItem>
                      {contractors.map((c) => (
                        <SelectItem key={c._id} value={c._id}>
                          {_contractorLabel(c, t)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* §3: removed the 'Paid from repairs fund' Switch — AI-slop
                  informational toggle that affected no computation.
                  invoiceReference text input removed: written + stored but read
                  by nobody (audit). The invoice FILE upload below is wired. */}

              {/* Tier I-3.d: optional invoice scan. Uploads to the same
                  /documents/upload endpoint as the lease document attach
                  flow; the returned storage key is persisted on the repair
                  via invoiceDocumentId. We don't open a Document record —
                  the repair owns the file lifecycle. */}
              <div className="space-y-2">
                <Label htmlFor="invoiceFile">{t('Invoice file')}</Label>
                {/* The native file input's button label ('Browse'/'Choose
                    File') is browser-rendered and cannot be translated, so
                    it showed English on the Greek realm. Hide it and drive
                    it from a translated Button (mirrors ui/file-drop-zone). */}
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={invoiceUploading}
                    onClick={() => invoiceFileInputRef.current?.click()}
                  >
                    {t('Choose file')}
                  </Button>
                  <span className="text-label text-ink-muted truncate">
                    {invoiceDocumentId
                      ? invoiceDocumentId.split('/').pop()
                      : t('No file selected')}
                  </span>
                </div>
                <Input
                  id="invoiceFile"
                  ref={invoiceFileInputRef}
                  type="file"
                  accept=".gif,.png,.jpg,.jpeg,.jpe,.pdf"
                  className="hidden"
                  disabled={invoiceUploading}
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    // If there's already a pending (unsaved) upload, delete
                    // it before replacing so the old file doesn't orphan
                    // (F4-repair edit-replace path).
                    if (
                      pendingInvoiceKeyRef.current &&
                      pendingInvoiceKeyRef.current !== invoiceDocumentId
                    ) {
                      deleteDocumentByKey(pendingInvoiceKeyRef.current).catch(
                        () => {}
                      );
                    }
                    try {
                      setInvoiceUploading(true);
                      const folder = [
                        building?.name?.replace(/[/\\]/g, '_') || 'building',
                        'repair_invoices'
                      ].join('/');
                      const response = await uploadDocument({
                        endpoint: '/documents/upload',
                        documentName: f.name,
                        file: f,
                        folder
                      });
                      const newKey = response.data?.key || null;
                      // If we are REPLACING an already-saved invoice (the
                      // form has invoiceDocumentId AND the user picked a
                      // new file), the OLD key is now orphaned. Best-effort
                      // delete (F4-repair edit-replace).
                      if (
                        invoiceDocumentId &&
                        invoiceDocumentId !== newKey
                      ) {
                        deleteDocumentByKey(invoiceDocumentId).catch(
                          () => {}
                        );
                      }
                      pendingInvoiceKeyRef.current = newKey;
                      setValue('invoiceDocumentId', newKey, {
                        shouldDirty: true
                      });
                      toast.success(t('Invoice file uploaded'));
                    } catch (err) {
                      console.error(err);
                      toast.error(t('Cannot upload document'));
                    } finally {
                      setInvoiceUploading(false);
                      // F6-repair: clear input value so the same file can
                      // be re-picked after Remove. onChange does not fire
                      // when the user selects the same file twice.
                      if (invoiceFileInputRef.current) {
                        invoiceFileInputRef.current.value = '';
                      }
                    }
                  }}
                />
                {invoiceDocumentId ? (
                  <div className="flex items-center justify-between gap-2 text-label">
                    <span className="text-ink-muted truncate">
                      {invoiceDocumentId.split('/').pop()}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        className="text-ink underline underline-offset-2 hover:no-underline"
                        onClick={() => handleViewInvoice(invoiceDocumentId)}
                      >
                        {t('View invoice')}
                      </button>
                      <button
                        type="button"
                        className="text-oxide hover:underline"
                        onClick={() => {
                          // F4-repair: best-effort delete the orphaned
                          // file from storage so we don't leak. The
                          // server endpoint is idempotent (204 even when
                          // file is gone) so a network blip doesn't
                          // matter.
                          if (invoiceDocumentId) {
                            deleteDocumentByKey(invoiceDocumentId).catch(
                              () => {}
                            );
                          }
                          pendingInvoiceKeyRef.current = null;
                          setValue('invoiceDocumentId', null, {
                            shouldDirty: true
                          });
                          if (invoiceFileInputRef.current) {
                            invoiceFileInputRef.current.value = '';
                          }
                        }}
                      >
                        {t('Remove')}
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>

              {/* notes textarea removed: written + stored but read by nobody
                  (audit) — never displayed on any surface. */}
            </div>
          </form>
        )}
        renderFooter={() => (
          <>
            <Button variant="outline" onClick={handleClose}>
              {t('Cancel')}
            </Button>
            <Button
              onClick={handleSubmit(onSubmit)}
              disabled={isSubmitting || invoiceUploading}
              data-cy="submitRepair"
            >
              {selectedRepair ? t('Update') : t('Add')}
            </Button>
          </>
        )}
      />

      <ConfirmDialog
        title={t('Are you sure to remove this repair?')}
        subTitle={selectedRepair?.title}
        open={openConfirmDelete}
        setOpen={setOpenConfirmDelete}
        onConfirm={handleConfirmDelete}
      />
    </>
  );
});

export { schema as repairSchema };
export default RepairList;
