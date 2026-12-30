import {
  fetchProperties,
  fetchTenants,
  QueryKeys
} from '../../utils/restcalls';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from '../ui/table';
import { Badge } from '../ui/badge';
import { Card } from '../ui/card';
import { cn } from '../../utils';
import { LuArchive, LuBuilding2, LuCar, LuHome, LuUser } from 'react-icons/lu';
import moment from 'moment';
import { isVariableExpense } from '../../utils/variableExpense';
import { enteredFiguresOfYear } from '../../utils/expenseRows';
import { deductionSign } from '../../utils/deductionFormat';
import NumberFormat from '../NumberFormat';
import { Button } from '../ui/button';
import UncollectedPaymentDialog from './UncollectedPaymentDialog';
import { useContext, useMemo, useState } from 'react';
import useFormatNumber from '../../hooks/useFormatNumber';
import { useQuery } from '@tanstack/react-query';
import useTranslation from 'next-translate/useTranslation';
import { StoreContext } from '../../store';

// Mirror services/api/src/businesslogic/tasks/1_base.ts :: isExpenseActiveForTerm —
// must agree with the rent-pipeline check so the dashboard headline matches what
// is actually being billed. Recurring expenses honor [startTerm, endTerm];
// one-time expenses match by YYYYMM (Wave-18 B1).
function isExpenseActiveForTerm(expense, term) {
  if (!(expense.isRecurring ?? expense.recurring)) {
    if (!expense.startTerm) return false;
    if (Math.floor(expense.startTerm / 10000) !== Math.floor(term / 10000)) {
      return false;
    }
    return true;
  }
  // Step-7 DASH-ACTIVEFORTERM-GRANULARITY: compare the recurring window at
  // MONTH (YYYYMM) granularity, matching the server's authoritative check
  // (1_base.ts isExpenseActiveForTerm). currentTerm is YYYYMM0100, so a
  // recurring expense persisted with a mid-month startTerm (day != 01, possible
  // via seed/legacy/import) was wrongly excluded at full YYYYMMDDHH granularity
  // → under-reported recurring eksoda + over-reported Net. (Same fix the
  // owner-tile path already uses via _activeForTermMonthH3.)
  const ymTerm = Math.floor(Number(term) / 10000);
  if (expense.startTerm && ymTerm < Math.floor(Number(expense.startTerm) / 10000))
    return false;
  if (expense.endTerm && ymTerm > Math.floor(Number(expense.endTerm) / 10000))
    return false;
  return true;
}

const OCCUPANCY_CONFIG = {
  rented: {
    label: 'Rented',
    color: 'bg-green-500',
    textColor: 'text-green-700',
    bgColor: 'bg-green-50',
    icon: LuUser
  },
  owner_occupied: {
    label: 'Owner occupied',
    color: 'bg-blue-500',
    textColor: 'text-blue-700',
    bgColor: 'bg-blue-50',
    icon: LuHome
  },
  vacant: {
    label: 'Vacant',
    color: 'bg-muted-foreground',
    textColor: 'text-muted-foreground',
    bgColor: 'bg-muted/30',
    icon: LuBuilding2
  },
  parking: {
    label: 'Parking',
    color: 'bg-amber-500',
    textColor: 'text-amber-700',
    bgColor: 'bg-amber-50',
    icon: LuCar
  },
  // Storage (Αποθήκη) is a special non-residential space like parking — an
  // E9-imported storage room has property.type 'storage' but occupancyType
  // 'vacant', so without its own badge it rendered as plain «Κενό». Distinct
  // sea/teal tone so it reads apart from parking's amber and vacant's grey.
  storage: {
    label: 'Storage',
    color: 'bg-sea',
    textColor: 'text-sea',
    bgColor: 'bg-sea/10',
    icon: LuArchive
  }
};

// B-D + B-E: the ONE source of truth for a unit's effective occupancy, used by
// BOTH the ΜΟΝΑΔΕΣ counts and the per-row badge so they can never disagree.
// Priority: an ACTIVE tenant → 'rented' (regardless of the stored flag); else
// the space TYPE from property.type ('parking'/'storage') — B-E: parking/storage
// are space kinds derived from property.type, NOT hand-set occupancy statuses;
// else the unit's own occupancyType ('owner_occupied'); else 'vacant'.
//
// An active tenant OUTRANKS owner_occupied here on purpose (Finding B): when an
// owner moves out and the landlord links a tenant, the unit still carries the
// owner_occupied flag (the money layer keeps it — a scalar field can't be
// per-term, and flipping it dropped the owner's still-resident-months share).
// The DISPLAY must nevertheless show/count the unit as rented while a tenant
// actually occupies it, so this derivation lets the tenant win WITHOUT touching
// the stored flag. `tenantInfo` is windowed upstream (tenantByPropertyId skips
// terminated/archived AND future-start leases), so neither a moved-out tenant
// nor a not-yet-begun lease keeps the unit "rented" here.
function deriveEffectiveOccupancy(unit, property, tenantInfo) {
  const occ = unit?.occupancyType || 'vacant';
  if (tenantInfo) return 'rented';
  if (occ === 'owner_occupied') return 'owner_occupied';
  if (occ === 'rented') return 'rented'; // tenant not yet joined this term but flagged
  const ptype = property?.type || null;
  if (occ === 'parking' || ptype === 'parking') return 'parking';
  if (occ === 'storage' || ptype === 'storage') return 'storage';
  return 'vacant';
}

function OccupancyBadge({ type }) {
  const { t } = useTranslation('common');
  const config = OCCUPANCY_CONFIG[type] || OCCUPANCY_CONFIG.vacant;
  return (
    <Badge
      variant="outline"
      className={cn('gap-1.5 font-normal', config.textColor, config.bgColor)}
    >
      <span className={cn('h-2 w-2 rounded-full', config.color)} />
      {t(config.label)}
    </Badge>
  );
}

function FloorLabel({ floor }) {
  const { t } = useTranslation('common');
  if (floor === -1 || floor === null || floor === undefined) {
    return <span className="text-muted-foreground">{t('Basement')}</span>;
  }
  if (floor === 0) {
    return <span>{t('Ground floor')}</span>;
  }
  return (
    <span>
      {t('Floor')} {floor}
    </span>
  );
}

// Uppercase section label — the architectural-calm section marker (DESIGN.md
// Label role): small, tracked, ink-muted. One per section inside a card.
function SectionLabel({ children, className }) {
  return (
    <div
      className={cn(
        'text-label uppercase tracking-wide text-ink-muted',
        className
      )}
    >
      {children}
    </div>
  );
}

// A thin two-tone progress bar matching the mockup: 8px rounded track on
// `stone`, a colored fill (olive=paid/collected, sea=rent). Replaces the fat
// near-black <Progress> blob. `pct` is clamped 0..100 by the caller.
function BarRow({
  label,
  valueNode,
  pct,
  fill = 'olive',
  footLeft,
  footRight,
  subdued = false
}) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 mb-1.5">
        <span className="text-body text-ink-soft">{label}</span>
        <span className="font-mono tabular-nums text-body text-ink">
          {valueNode}
        </span>
      </div>
      {/* `subdued` thins the track + lowers the fill chroma so a 100% bar for a
          trivial total (e.g. €0.21) doesn't become the loudest thing on the
          card. */}
      <div
        className={cn(
          'rounded-pill bg-stone overflow-hidden',
          subdued ? 'h-1' : 'h-2'
        )}
      >
        <div
          className={cn(
            'h-full rounded-pill',
            subdued
              ? 'bg-olive/40'
              : fill === 'sea'
                ? 'bg-sea'
                : 'bg-olive'
          )}
          style={{ width: `${Math.max(0, Math.min(100, pct))}%` }}
        />
      </div>
      {(footLeft || footRight) && (
        <div className="flex justify-between text-label mt-1.5">
          <span className="text-olive">{footLeft}</span>
          <span className="text-oxide">{footRight}</span>
        </div>
      )}
    </div>
  );
}

// One eksoda-composition cell (the mockup's `.comp .cell`): quiet cream tile,
// a 2-line label, a mono value under it. NOT a hero metric and NOT an
// identical-grid card — it's a labelled figure in a flow grid.

// A unit-count cell for the Μονάδες summary (mockup `.ucard`): serif number
// over a small label, centered. Tonal, bordered, no shadow — distinct from the
// banned hero-metric template (no gradient, no accent chip, plain count).
function UnitCountCell({ n, label, tone }) {
  return (
    // Borderless count cell — NO per-cell border/bg so the Μονάδες row reads as
    // one labelled strip inside its card, not 5 bordered tiles nested in a card
    // (DESIGN.md: nested cards / identical-card-grids banned).
    <div className="px-2 py-1 text-center">
      <div
        className={cn(
          'font-display text-2xl leading-none',
          tone === 'rent' && 'text-olive',
          tone === 'own' && 'text-sea',
          tone === 'mut' && 'text-ink-muted'
        )}
      >
        {n}
      </div>
      <div className="text-label text-ink-muted mt-1 normal-case tracking-normal">
        {label}
      </div>
    </div>
  );
}

function BuildingProjectionTable({ finance, ownerYear, t }) {
  const [expanded, setExpanded] = useState({});
  const formatNumber = useFormatNumber();
  const toggle = (key) =>
    setExpanded((s) => ({ ...s, [key]: !s[key] }));

  const MONTH_GEN = [
    'Ιανουαρίου', 'Φεβρουαρίου', 'Μαρτίου', 'Απριλίου', 'Μαΐου', 'Ιουνίου',
    'Ιουλίου', 'Αυγούστου', 'Σεπτεμβρίου', 'Οκτωβρίου', 'Νοεμβρίου', 'Δεκεμβρίου'
  ];
  // The month of the header is the organisation's, as the server answers it.
  const monthLabel =
    MONTH_GEN[(ownerYear?.month ?? new Date().getMonth() + 1) - 1];

  const cents = (n) => Math.round((Number(n) || 0) * 100) / 100;
  // The income is the page's own: what each lease brings in the months of the year it is active
  // (`finance`), split by the same clock as the owner expenses: the months that have come, the rest.
  const incomeTotal = finance.annualEsoda;
  const rentTotal = finance.annualRentOnly;
  const chargesTotal = finance.annualRentExpenses;
  const rentDone = finance.annualRentOnlyDone;
  const chargesDone = finance.annualRentExpensesDone;
  const incomeDone = rentDone + chargesDone;
  const rentEst = cents(rentTotal - rentDone);
  const chargesEst = cents(chargesTotal - chargesDone);
  const incomeEst = cents(incomeTotal - incomeDone);

  // The owner expenses are the server's (`ownerYear`): the months that have come, the
  // estimate of the rest, their total — row by row, adding up to the row.
  const shares = ownerYear?.shares;
  const sharesLine = shares && {
    toDate: cents(shares.vacant.toDate + shares.ownerResident.toDate),
    toCome: cents(shares.vacant.toCome + shares.ownerResident.toCome),
    total: cents(shares.vacant.total + shares.ownerResident.total)
  };
  // A5 (user decision 2026-06-20): NET subtracts ONLY owner-borne expenses — what the tenants
  // pay flows on to providers, never the owner's. The income is split by the same clock.
  const netFirst = ownerYear ? cents(incomeDone - ownerYear.toDate) : 0;
  const netEst = ownerYear ? cents(incomeEst - ownerYear.toCome) : 0;
  const netTotal = ownerYear ? cents(incomeTotal - ownerYear.total) : 0;
  const toneOf = (v) =>
    v > 0 ? 'text-olive' : v < 0 ? 'text-oxide' : 'text-ink-muted';

  // `neg` prefixes a minus so a cost reads as a deduction. Zero is not a
  // deduction: prefixing unconditionally rendered «−0,00 €» on a building with
  // no owner expenses, i.e. a negative amount that does not exist. A negative cost
  // (an estimate that lowers it) reads «+», so that the three figures add up.
  const HeadRow = ({ label, actual, est, total, cls, neg }) => {
    const sign = (v) => (neg ? deductionSign(v) : '');
    return (
    <tr className="font-medium">
      <td className={`py-2 ${cls || 'text-ink'}`}>{label}</td>
      <td className={`py-2 text-right font-mono tabular-nums ${cls || 'text-ink'}`}>
        {sign(actual)}<NumberFormat value={actual} showZero abs={neg} />
      </td>
      <td className={`py-2 text-right font-mono tabular-nums ${cls || 'text-ink'}`}>
        {sign(est)}<NumberFormat value={est} showZero abs={neg} />
      </td>
      <td className={`py-2 text-right font-mono tabular-nums font-semibold ${cls || 'text-ink'}`}>
        {sign(total)}<NumberFormat value={total} showZero abs={neg} />
      </td>
    </tr>
    );
  };

  const SubRow = ({ label, actual, est, total, expandKey, children }) => {
    const isOpen = expanded[expandKey];
    const hasChildren = children && (Array.isArray(children) ? children.length > 0 : true);
    return (
      <>
        <tr
          className={cn('text-ink-soft', hasChildren && 'cursor-pointer hover:bg-cream')}
          onClick={hasChildren ? () => toggle(expandKey) : undefined}
        >
          <td className="py-1.5 pl-4">
            {hasChildren && <span className="mr-1.5 text-ink-muted">{isOpen ? '▾' : '▸'}</span>}
            {label}
          </td>
          <td className="py-1.5 text-right font-mono tabular-nums">
            <NumberFormat value={actual} showZero />
          </td>
          <td className="py-1.5 text-right font-mono tabular-nums">
            <NumberFormat value={est} showZero />
          </td>
          <td className="py-1.5 text-right font-mono tabular-nums">
            <NumberFormat value={total} showZero />
          </td>
        </tr>
        {isOpen && children}
      </>
    );
  };

  const DetailRow = ({ label, value }) => (
    <tr className="text-label text-ink-muted">
      <td className="py-0.5 pl-10">{label}</td>
      <td colSpan={3} className="py-0.5 text-right font-mono tabular-nums">
        {value}
      </td>
    </tr>
  );

  // A part of a sub-row, with the three columns of the sub-row it belongs to
  const PartRow = ({ label, line }) => (
    <tr className="text-label text-ink-muted">
      <td className="py-0.5 pl-10">{label}</td>
      <td className="py-0.5 text-right font-mono tabular-nums">
        <NumberFormat value={line.toDate} showZero />
      </td>
      <td className="py-0.5 text-right font-mono tabular-nums">
        <NumberFormat value={line.toCome} showZero />
      </td>
      <td className="py-0.5 text-right font-mono tabular-nums">
        <NumberFormat value={line.total} showZero />
      </td>
    </tr>
  );

  return (
    <div className="mt-3">
      <table className="w-full text-body">
        <thead>
          <tr className="text-label text-ink-muted">
            <th className="text-left font-medium pb-2" />
            <th className="text-right font-medium pb-2 whitespace-nowrap">
              ({t('up to')} {monthLabel})
            </th>
            <th className="text-right font-medium pb-2 whitespace-nowrap">
              ({t('Projected short')})
            </th>
            <th className="text-right font-medium pb-2">{t('Total')}</th>
          </tr>
        </thead>
        <tbody>
          <HeadRow
            label={t('Income')}
            actual={incomeDone}
            est={incomeEst}
            total={incomeTotal}
          />
          <SubRow
            label={t('Rents')}
            actual={rentDone}
            est={rentEst}
            total={rentTotal}
            expandKey="rents"
          />
          <SubRow
            label={t('Charges on rent short')}
            actual={chargesDone}
            est={chargesEst}
            total={chargesTotal}
            expandKey="charges"
          />

          {ownerYear && (
            <>
              <tr><td colSpan={4} className="border-t border-stone-line" /></tr>

              <HeadRow
                label={t('Owner expenses')}
                actual={ownerYear.toDate}
                est={ownerYear.toCome}
                total={ownerYear.total}
                cls="text-oxide"
                neg
              />
              {ownerYear.expenses.map((exp, i) => (
                <SubRow
                  key={`fixed-${i}`}
                  label={exp.name}
                  actual={exp.toDate}
                  est={exp.toCome}
                  total={exp.total}
                  expandKey={`fixed-${i}`}
                >
                  {/* i18n (2026-07): was `${exp.monthly} €/…` — a raw JS number, so
                      a monthly share of 41.5 printed «41.5 €» with a DOT decimal on
                      a Greek screen, and «months» was hardcoded plural («× 1
                      μήνες»). The monthly figure now goes through the org's
                      currency formatter and the month count through a
                      {{count}}-pluralised key. The line is shown only when it is
                      what it says: the months times the amount are the line's
                      total. */}
                  {exp.months > 0 &&
                    cents(exp.monthly * exp.months) === cents(exp.total) && (
                      <DetailRow
                        label={t('{{amount}} per month × {{count}} months', {
                          amount: formatNumber(exp.monthly),
                          count: exp.months
                        })}
                        value={<NumberFormat value={exp.total} showZero />}
                      />
                    )}
                </SubRow>
              ))}
              {ownerYear.other.total > 0 && (
                <SubRow
                  label={t('Other')}
                  actual={ownerYear.other.toDate}
                  est={ownerYear.other.toCome}
                  total={ownerYear.other.total}
                  expandKey="recorded"
                />
              )}
              {sharesLine.total > 0 && (
                <SubRow
                  label={t('Vacant / owner-occupied unit shares')}
                  actual={sharesLine.toDate}
                  est={sharesLine.toCome}
                  total={sharesLine.total}
                  expandKey="vacant"
                >
                  {shares.ownerResident.total > 0 && (
                    <PartRow
                      label={t('Owner occupied')}
                      line={shares.ownerResident}
                    />
                  )}
                  {shares.vacant.total > 0 && (
                    <PartRow label={t('Vacant units')} line={shares.vacant} />
                  )}
                </SubRow>
              )}

              <tr><td colSpan={4} className="border-t border-stone-line" /></tr>

              <tr className="font-semibold">
                <td className="py-2 text-ink">{t('Net')} ({t('before tax')})</td>
                <td className={cn('py-2 text-right font-mono tabular-nums', toneOf(netFirst))}>
                  <NumberFormat value={netFirst} showZero />
                </td>
                <td className={cn('py-2 text-right font-mono tabular-nums', toneOf(netEst))}>
                  <NumberFormat value={netEst} showZero />
                </td>
                <td className={cn('py-2 text-right font-mono tabular-nums font-semibold', toneOf(netTotal))}>
                  <NumberFormat value={netTotal} showZero />
                </td>
              </tr>
            </>
          )}
        </tbody>
      </table>
      <p className="text-label text-ink-muted mt-3">
        {t('New or changed expenses, repairs or rents in individual months will change the annual projection.')}
      </p>
    </div>
  );
}

export default function BuildingDashboard({ building }) {
  const { t } = useTranslation('common');
  const store = useContext(StoreContext);
  // §5: dialog for recording a voluntary contribution toward the Αχρέωτα.
  const [uncollectedDialogOpen, setUncollectedDialogOpen] = useState(false);
  // B1/B2: locale-aware plain-decimal formatter (NOT currency, NOT the ×100
  // percent path). Used for τ.μ. surfaces and owner % (33,33%) so the
  // whole screen follows the org locale's decimal separator instead of a raw
  // JS dot. Up to 2 decimals, trailing zeros trimmed.
  const _locale = store?.organization?.selected?.locale || undefined;
  const fmtNum = (v) =>
    Number(v).toLocaleString(_locale, { maximumFractionDigits: 2 });

  // A7: dual repair status.
  //  (1) WORK badge — the manual status enum (planned/in_progress/completed/
  //      cancelled).
  //  (2) MONEY badge — DERIVED: Πληρωμένη (fully collected) / Εκκρεμεί
  //      (uncollected, term not yet passed) / Εκπρόθεσμη (uncollected AND the
  //      chargeTerm/completionDate has passed). Owner-side paid is read from the
  //      building's ownerMonthlyExpenses repair rows (source repair/repair-vacant
  //      with this repairId). The TENANT repair-share has NO per-charge paid
  //      field (monthlyCharges; deferred-decisions D-9), so the money badge
  //      reflects the OWNER side only — it does not claim anything about
  //      tenant-side collection it cannot see.
  const _workStatusLabel = (status) => {
    switch (status) {
      case 'in_progress':
        return t('In progress');
      case 'completed':
        return t('Completed');
      case 'cancelled':
        return t('Cancelled');
      default:
        return t('Planned');
    }
  };
  const _repairMoneyBadge = (repair) => {
    const repairId = String(repair._id || '');
    const rows = (building?.ownerMonthlyExpenses || []).filter(
      (e) =>
        String(e.expenseId) === repairId &&
        (e.source === 'repair' || e.source === 'repair-vacant')
    );
    // No materialised owner rows → nothing owner-side to settle; no money badge.
    if (rows.length === 0) return null;
    const owed = rows.reduce((s, e) => s + (Number(e.amount) || 0), 0);
    const paid = rows.reduce(
      (s, e) =>
        s +
        Math.min(
          (e.payments || []).reduce((a, p) => a + (Number(p.amount) || 0), 0),
          Number(e.amount) || 0
        ),
      0
    );
    if (paid >= owed - 0.005 && owed > 0) {
      return { key: 'paid', label: t('Paid'), variant: 'paid' };
    }
    // Overdue = the BILLING month (chargeTerm) has passed. Billing keys solely
    // off chargeTerm (server), so the badge must too — not completionDate (a
    // cosmetic field that diverged the badge from the actual charge month).
    const term = Number(String(repair.chargeTerm || '').slice(0, 6));
    const nowYM = Number(moment().format('YYYYMM'));
    const overdue = term > 0 && term < nowYM;
    return overdue
      ? { key: 'overdue', label: t('Overdue'), variant: 'overdue' }
      : { key: 'pending', label: t('Pending'), variant: 'neutral' };
  };

  const { data: properties } = useQuery({
    queryKey: [QueryKeys.PROPERTIES],
    queryFn: fetchProperties
  });

  const { data: tenants } = useQuery({
    queryKey: [QueryKeys.TENANTS],
    queryFn: () => fetchTenants()
  });

  // Build lookup maps
  const propertyMap = useMemo(() => {
    const map = new Map();
    if (properties) {
      properties.forEach((p) => map.set(p._id, p));
    }
    return map;
  }, [properties]);

  const tenantByPropertyId = useMemo(() => {
    const map = new Map();
    const now = moment();
    if (tenants) {
      tenants.forEach((tenant) => {
        // E22: skip terminated / archived tenants so the building view's
        // "Tenant / Occupant" column doesn't keep showing a person who
        // has already moved out. Without this filter the dashboard
        // claimed a unit was rented even after termination, masking the
        // vacancy from the operator until they navigated to the tenant
        // record itself.
        if (tenant.terminated || tenant.archived) return;
        // Finding B (Step-7 r2): a FUTURE-START lease must not count as
        // occupying the unit yet — otherwise an owner-occupied (or vacant)
        // unit shows/counts as «Ενοικιασμένο» before the tenant actually moves
        // in. The money layer already windows by begin/end per term
        // (_occupiedFromOccupancyRows); mirror that here. Dates are
        // 'DD/MM/YYYY' (frontdata.toOccupantData formats them). Compare at
        // month granularity to match the rent-term projection.
        if (tenant.beginDate) {
          const begin = moment(tenant.beginDate, 'DD/MM/YYYY', true);
          if (begin.isValid() && begin.isAfter(now, 'month')) return;
        }
        if (tenant.properties) {
          tenant.properties.forEach((tp) => {
            map.set(tp.propertyId, {
              name: tenant.name,
              rent: tp.rent,
              tenantId: tenant._id,
              // E1: the tenant's δαπάνες επί ενοικίου for this property — these
              // are charged to the tenant ON TOP of base rent, so the building
              // income projection must include them, not rent alone.
              expenses: Array.isArray(tp.expenses) ? tp.expenses : [],
              // Lease window (DD/MM/YYYY) so the annual Income figure can count
              // only the months this lease is actually active in the year — a
              // tenant who started in March is NOT billed 12 months.
              // Per-property entry/exit take precedence over the lease-level
              // dates when present (a multi-property lease can stagger units).
              beginDate: tp.entryDate || tenant.beginDate || null,
              endDate:
                tenant.terminationDate || tp.exitDate || tenant.endDate || null
            });
          });
        }
      });
    }
    return map;
  }, [tenants]);

  const tenantById = useMemo(() => {
    const map = new Map();
    if (tenants) {
      tenants.forEach((tenant) => map.set(tenant._id, tenant));
    }
    return map;
  }, [tenants]);

  // Sort units by floor, then by surface
  const sortedUnits = useMemo(() => {
    if (!building?.units) return [];
    return [...building.units].sort((a, b) => {
      const fa = a.floor ?? -99;
      const fb = b.floor ?? -99;
      if (fa !== fb) return fa - fb;
      return (b.surface || 0) - (a.surface || 0);
    });
  }, [building?.units]);

  // Group by floor for summary
  const floorSummary = useMemo(() => {
    const floors = new Map();
    sortedUnits.forEach((unit) => {
      const floor = unit.floor ?? -1;
      if (!floors.has(floor)) floors.set(floor, []);
      floors.get(floor).push(unit);
    });
    return floors;
  }, [sortedUnits]);

  // Floor-table column totals (mockup A4 'Σύνολο' row): total surface + total
  // rent across all units, so the operator sees the building's totals at a
  // glance. Rent is the active tenant's rent for each unit (same source the
  // rows render).
  const floorTotals = useMemo(() => {
    let surface = 0;
    let rent = 0;
    sortedUnits.forEach((unit) => {
      surface += Number(unit.surface) || 0;
      const prop = unit.propertyId
        ? propertyMap.get(
            typeof unit.propertyId === 'string'
              ? unit.propertyId
              : unit.propertyId?._id
          )
        : null;
      const t = prop ? tenantByPropertyId.get(prop._id) : null;
      if (t?.rent) rent += Number(t.rent) || 0;
    });
    return { surface, rent };
  }, [sortedUnits, propertyMap, tenantByPropertyId]);

  // Stats
  const stats = useMemo(() => {
    const s = {
      total: 0,
      rented: 0,
      ownerOccupied: 0,
      vacant: 0,
      parking: 0,
      storage: 0
    };
    sortedUnits.forEach((unit) => {
      s.total++;
      // B-D: counts use the SAME deriveEffectiveOccupancy helper the rows use,
      // so the ΜΟΝΑΔΕΣ tallies can never disagree with the per-row badges. The
      // helper resolves tenant→rented, then property.type→parking/storage
      // (B-E), then owner_occupied, then vacant.
      const pid =
        typeof unit.propertyId === 'string'
          ? unit.propertyId
          : unit.propertyId?._id;
      const property = pid ? propertyMap.get(pid) : null;
      const tenantInfo = property ? tenantByPropertyId.get(property._id) : null;
      const eff = deriveEffectiveOccupancy(unit, property, tenantInfo);
      if (eff === 'rented') s.rented++;
      else if (eff === 'owner_occupied') s.ownerOccupied++;
      else if (eff === 'parking') s.parking++;
      else if (eff === 'storage') s.storage++;
      else s.vacant++;
    });
    return s;
  }, [sortedUnits, propertyMap, tenantByPropertyId]);

  // Annual esoda / eksoda summary for this building.
  // Esoda  = sum of monthly rent across all currently-rented units × 12.
  // Eksoda = recurring building expenses ×12 + one-time expenses
  //          + tenant-distributed portion of repairs (from unit.monthlyCharges
  //            with repairId set — owner-portion already lands in
  //            ownerMonthlyExpenses via Stage 1 I-3.f, so we must NOT also
  //            count repair.actualCost/estimatedCost wholesale)
  //          + owner expenses (ownerMonthlyExpenses entries +
  //            sum(BuildingExpense.ownerAmount) ×12 for recurring fixed
  //            owner-tracked expenses active for the current period).
  // Owner-occupied + parking units contribute zero esoda but still incur
  // their share of any owner-tracked expenses.
  const finance = useMemo(() => {
    const _now = moment();
    // Current term (YYYYMMDDHH) + year, defined ONCE at the top so every stream
    // below shares them (income proration, expense-active-months, year gating).
    const currentTerm = Number(_now.clone().startOf('month').format('YYYYMMDDHH'));
    const currentYear = Math.floor(currentTerm / 1000000);
    // ONE shared "active months in the current year" helper, used by income
    // (lease window) AND owner/expense projection (expense startTerm/endTerm).
    // Accepts DD/MM/YYYY strings (leases) OR YYYYMMDDHH terms (expenses); pass
    // the matching parser. Returns 0 when the window is entirely outside the
    // year, else the count of months of `currentYear` the window covers.
    const _monthsInYear = (startMonth, startYear, endMonth, endYear) => {
      if (startYear > currentYear || endYear < currentYear) return 0;
      const from = startYear < currentYear ? 1 : startMonth;
      const to = endYear > currentYear ? 12 : endMonth;
      return Math.max(0, to - from + 1);
    };
    // E1: a tenant's δαπάνες-επί-ενοικίου for the CURRENT month — windowed by
    // each expense's [beginDate,endDate] at month granularity, mirroring the
    // rent engine (frontdata.ts toOccupantData / 1_base.ts) so a one-time /
    // sub-period expense doesn't inflate the monthly figure outside its window.
    const _monthlyPropExpenses = (expenses) =>
      (Array.isArray(expenses) ? expenses : [])
        .filter((e) => {
          if (!e?.beginDate && !e?.endDate) return true;
          // Step-7 E1-DATE-MISPARSE: the API serves these as DD/MM/YYYY STRINGS
          // (frontdata.toOccupantData formats them), so a bare moment(str)
          // misparses (US MM/DD fallback; day>12 → Invalid → wrongly kept).
          // Parse with the explicit format + strict, exactly like the server
          // (frontdata.ts uses moment.utc(e.beginDate,'DD/MM/YYYY')).
          const begin = e.beginDate
            ? moment(e.beginDate, 'DD/MM/YYYY', true)
            : null;
          const end = e.endDate ? moment(e.endDate, 'DD/MM/YYYY', true) : null;
          if (begin && !begin.isValid()) return true;
          if (end && !end.isValid()) return true;
          if (begin && _now.isBefore(begin, 'month')) return false;
          if (end && _now.isAfter(end, 'month')) return false;
          return true;
        })
        .reduce((s, e) => s + (Number(e.amount) || 0), 0);

    // Income = base rent + δαπάνες επί ενοικίου (both charged to the tenant).
    // ANNUAL income counts each unit's rent ONLY for the months its lease is
    // active in the current year — a tenant who started in March is billed 10
    // months, NOT 12. The old `monthlyEsoda × 12` over-counted every mid-year
    // lease (the 7.800-vs-7.560,56 discrepancy). Active months come from the
    // lease window (DD/MM/YYYY strings from
    // frontdata; missing → treated as full-year active).
    // The year and the month are the ORGANISATION's, as the server answers them (`ownerYear`); with
    // no answer, the browser's year and every month counted as come. `all` is the lease's months of
    // the year, `done` those of them up to and including the current month.
    const incomeYear = building?.ownerYear?.year ?? currentYear;
    const incomeMonth = building?.ownerYear?.month ?? 12;
    const _leaseActiveMonths = (info) => {
      const b = info.beginDate ? moment(info.beginDate, 'DD/MM/YYYY', true) : null;
      const e = info.endDate ? moment(info.endDate, 'DD/MM/YYYY', true) : null;
      const startMonth = b && b.isValid() ? b.month() + 1 : 1;
      const startYear = b && b.isValid() ? b.year() : incomeYear;
      const endMonth = e && e.isValid() ? e.month() + 1 : 12;
      const endYear = e && e.isValid() ? e.year() : incomeYear;
      if (startYear > incomeYear || endYear < incomeYear) {
        return { all: 0, done: 0 };
      }
      const from = startYear < incomeYear ? 1 : startMonth;
      const to = endYear > incomeYear ? 12 : endMonth;
      return {
        all: Math.max(0, to - from + 1),
        done: Math.max(0, Math.min(to, incomeMonth) - from + 1)
      };
    };
    // Also keep a "current month" roll for surfaces that want the monthly figure.
    let monthlyRentOnly = 0;
    let monthlyRentExpenses = 0;
    // Annual, active-months-prorated components (drive Έσοδα on the card).
    let annualRentOnly = 0;
    let annualRentExpenses = 0;
    // The same, the months up to the organisation's current one only (the rest is the estimate).
    let annualRentOnlyDone = 0;
    let annualRentExpensesDone = 0;
    for (const unit of sortedUnits) {
      if (!unit.propertyId) continue;
      const property = propertyMap.get(
        typeof unit.propertyId === 'string' ? unit.propertyId : unit.propertyId?._id
      );
      const tenantInfo = property ? tenantByPropertyId.get(property._id) : null;
      if (!tenantInfo) continue;
      const rent = Number(tenantInfo.rent) || 0;
      const exp = _monthlyPropExpenses(tenantInfo.expenses);
      monthlyRentOnly += rent;
      monthlyRentExpenses += exp;
      const months = _leaseActiveMonths(tenantInfo);
      annualRentOnly += rent * months.all;
      annualRentExpenses += exp * months.all;
      annualRentOnlyDone += rent * months.done;
      annualRentExpensesDone += exp * months.done;
    }
    const monthlyEsoda = monthlyRentOnly + monthlyRentExpenses;

    // (currentTerm / currentYear defined at the top of the memo — shared by
    // every stream. The headline reads "Ετήσια προβολή"; each stream is scoped
    // to the current YEAR and, for the projected months, estimated — never a
    // hidden lifetime sum, the F1/F2/F3 dashboard-audit regression class.)

    // Wave-24 A13: legacy seed data persists this flag as `recurring`
    // (without the is- prefix). Read both so existing buildings show the
    // correct totals after upgrade — the new schema field shadows the
    // legacy one when both happen to be set.
    //
    // F2-buildingdash: gate recurring on isExpenseActiveForTerm — without
    // this, terminated expenses (endTerm < currentTerm) and not-yet-started
    // expenses (startTerm > currentTerm) inflate the headline.
    // The effective monthly cost of an expense. For most methods this is
    // `amount`. For a FIXED expense `amount` is 0 (it's a placeholder) and the
    // real monthly cost is the SUM of its per-unit customAllocations — that is
    // exactly what the rent engine bills (1_base.ts 'fixed' case returns each
    // unit's customAllocations value). Without this, a fixed expense (e.g.
    // Ρεύμα split €40+€10 per unit) contributed €0 to the headline and the
    // building under-reported its annual expenses by the entire fixed cost.
    const _expenseMonthlyCost = (e) => {
      if (e.allocationMethod === 'fixed') {
        return (e.customAllocations || []).reduce(
          (s, a) => s + (Number(a.value) || 0),
          0
        );
      }
      return Number(e.amount) || 0;
    };
    // Active months in the current year for an EXPENSE (its startTerm/endTerm
    // are YYYYMMDDHH; a recurring expense with no endTerm runs through Δεκ).
    const _expenseActiveMonths = (e) => {
      const st = Number(e.startTerm) || 0;
      const et = Number(e.endTerm) || 0;
      const startMonth = st ? Math.floor((st % 1000000) / 10000) : 1;
      const startYear = st ? Math.floor(st / 1000000) : currentYear;
      const endMonth = et ? Math.floor((et % 1000000) / 10000) : 12;
      const endYear = et ? Math.floor(et / 1000000) : currentYear;
      return _monthsInYear(startMonth, startYear, endMonth, endYear);
    };
    // Σταθερά (fixed recurring): the per-month cost is constant, so the annual
    // figure is monthlyCost × the months it is ACTIVE in the year — NOT a blind
    // ×12. An expense that started in July contributes 6 months, not 12 (the
    // 576→288 bug). recurringMonthlyEksoda keeps the current-month figure for
    // other surfaces; recurringAnnualEksoda is the active-months-prorated total.
    const _recurringFixed = (building?.expenses || []).filter(
      (e) =>
        (e.isRecurring ?? e.recurring) &&
        _expenseMonthlyCost(e) > 0 &&
        isExpenseActiveForTerm(e, currentTerm)
    );
    const recurringMonthlyEksoda = _recurringFixed.reduce(
      (sum, e) => sum + _expenseMonthlyCost(e),
      0
    );
    const recurringAnnualEksoda = _recurringFixed.reduce(
      (sum, e) => sum + _expenseMonthlyCost(e) * _expenseActiveMonths(e),
      0
    );
    // A6: κυμαινόμενα (variable) recurring expenses have amount 0 — their real
    // monthly figure is the landlord-typed `inputAmount` saved per term on the
    // unit monthlyCharges. They are NOT a ×12 projection (each month differs), so
    // we sum the ACTUAL typed totals for the CURRENT YEAR ("φέτος μέχρι σήμερα").
    // Per (expenseId, term) take inputAmount ONCE — every per-unit share carries
    // the same inputAmount (buildingmanager.saveMonthlyStatement) — with a legacy
    // fallback of summing the per-unit shares when inputAmount is absent. Mirrors
    // BuildingExpensePanel's per-term variable read so the two never disagree.
    const _isVariableExpense = (e) =>
      isVariableExpense(e, _expenseMonthlyCost(e));
    // Κυμαινόμενα (variable): each month's amount is landlord-typed per term, so
    // FUTURE months can't be known — they are ESTIMATED. Per expense:
    //   actual  = Σ the real typed amounts for months already entered this year
    //   projected = (average of the last 3 entered months) × remaining active
    //               months of the year (Αυγ–Δεκ when today is Ιούλ)
    // The card shows both, projected clearly marked «εκτ.». variableYtdEksoda
    // stays = the ACTUAL-so-far (used elsewhere); variableProjectedEksoda is the
    // estimate for the remaining months; their sum is the annual figure.
    let variableYtdEksoda = 0;
    let variableProjectedEksoda = 0;
    for (const e of (building?.expenses || []).filter(_isVariableExpense)) {
      // This year's entered per-term totals, oldest→newest (inputAmount once per
      // term, legacy fallback = Σ per-unit shares). A row is the expense's by its
      // id — by its name only when it has no id and no other expense has the name
      // (utils/expenseRows.js): two expenses of one name used to count each
      // other's months.
      const entered = enteredFiguresOfYear(
        building?.units,
        building?.expenses,
        e,
        currentYear
      );
      const actual = entered.reduce((s, v) => s + v, 0);
      variableYtdEksoda += actual;
      // Remaining ACTIVE months of the year for this variable expense.
      const activeMonths = _expenseActiveMonths(e);
      const remaining = Math.max(0, activeMonths - entered.length);
      if (remaining > 0 && entered.length > 0) {
        const last3 = entered.slice(-3);
        const avg = last3.reduce((s, v) => s + v, 0) / last3.length;
        variableProjectedEksoda += avg * remaining;
      }
    }
    // F3-buildingdash: gate one-time expenses on currentYear — a one-time
    // expense saved in 2018 must not appear in the 2026 headline.
    const oneTimeEksoda = (building?.expenses || [])
      .filter(
        (e) =>
          !(e.isRecurring ?? e.recurring) &&
          _expenseMonthlyCost(e) > 0 &&
          Math.floor(Number(e.startTerm || 0) / 1000000) === currentYear
      )
      .reduce((sum, e) => sum + _expenseMonthlyCost(e), 0);
    // Stage 1 I-3.f: tenant share of repairs is materialized as
    // unit.monthlyCharges entries (one per unit per term, repairId set).
    // F1-buildingdash: filter to currentYear charges — without this the
    // sum spans the lifetime per-unit ledger and inflates the headline.
    const repairEksoda = (building?.units || []).reduce((sum, unit) => {
      const charges = unit.monthlyCharges || [];
      return (
        sum +
        charges
          .filter(
            (c) =>
              c.repairId &&
              Math.floor(Number(c.term || 0) / 1000000) === currentYear
          )
          .reduce((s, c) => s + (Number(c.amount) || 0), 0)
      );
    }, 0);

    // Annual income = active-months-prorated rent + expenses (NOT flat ×12).
    const annualEsoda = annualRentOnly + annualRentExpenses;
    // Pass-through (paid by tenants, remitted to providers — κοινόχρηστα,
    // tenant repairs): recurring×12 + one-time + tenant-repair share. These are
    // NOT the owner's money.
    // Pass-through annual = fixed-recurring PRORATED by active months (not ×12)
    // + variable ACTUAL-so-far + variable PROJECTED (3-month avg × remaining) +
    // one-time (real, in its month) + tenant repair shares (real per term).
    const passThroughEksoda =
      recurringAnnualEksoda +
      variableYtdEksoda +
      variableProjectedEksoda +
      oneTimeEksoda +
      repairEksoda;
    // Repairs OPERATIONAL state (not just billed euros) — the overview
    // never surfaced building.repairs, so planned/in-progress/emergency
    // work was invisible until you opened the Repairs tab.
    const repairsList = building?.repairs || [];
    const repairStats = {
      planned: repairsList.filter((r) => r.status === 'planned').length,
      inProgress: repairsList.filter((r) => r.status === 'in_progress').length,
      emergencies: repairsList.filter(
        (r) =>
          r.urgency === 'emergency' &&
          (r.status === 'planned' || r.status === 'in_progress')
      ).length
    };
    repairStats.open = repairStats.planned + repairStats.inProgress;
    return {
      monthlyEsoda,
      annualEsoda,
      // Έσοδα inline breakdown: base rent vs δαπάνες επί ενοικίου, each already
      // prorated by the lease's active months in the year (mid-year leases are
      // NOT counted ×12), so the two sum to annualEsoda exactly.
      annualRentOnly,
      annualRentExpenses,
      annualRentOnlyDone,
      annualRentExpensesDone,
      recurringMonthlyEksoda,
      variableYtdEksoda,
      oneTimeEksoda,
      repairEksoda,
      // ΕΝΟΙΚΙΑΣΤΕΣ pass-through, actuals + projection split for the cells:
      recurringAnnualEksoda, // Σταθερά, active-months-prorated (was ×12)
      variableProjectedEksoda, // Κυμαινόμενα projected remainder (εκτ.)
      passThroughEksoda,
      repairStats
    };
  }, [
    sortedUnits,
    propertyMap,
    tenantByPropertyId,
    building?.expenses,
    building?.units,
    building?.repairs,
    building?.ownerYear
  ]);

  if (!building) return null;

  return (
    <div className="space-y-4">
      {/* CARD 1 — Ετήσια προβολή (annual projection). 3-column table
          (ΕΩΣ μήνα / ΕΚΤΙΜΗΣΗ / ΣΥΝΟΛΟ) with collapsible sub-rows per category.
          Same rhythm as the realm-wide Επισκόπηση ΕΤΗΣΙΑ ΠΡΟΒΟΛΗ table. */}
      <Card className="p-5">
        <SectionLabel>
          {t('Annual projection')}{' '}
          {building.ownerYear?.year ?? new Date().getFullYear()}
        </SectionLabel>
        <BuildingProjectionTable
          finance={finance}
          ownerYear={building.ownerYear}
          t={t}
        />
      </Card>

      {/* CARD 2 — ΑΠΟ ΑΡΧΗΣ ΕΤΟΥΣ: this year's actuals, both bars in ONE card
          (A2). Rent collected-vs-owed + owner expenses paid-vs-outstanding,
          thin two-tone tracks (not the fat near-black blob). Only the bars that
          have data render. */}
      {(() => {
        // The bar counts THIS year's months that have come (the server's `tenantRentThisYear`): what of
        // their rent is paid by now and what is unpaid today. What is still owed from earlier years is a
        // line apart. An answer without it reads as it always did, from the tile's figures.
        const thisYear = building?.tenantRentThisYear;
        const ytd = thisYear
          ? {
              collected: Number(thisYear.settled) || 0,
              owed: Number(thisYear.left) || 0,
              passThrough: {
                collected: Number(thisYear.passThrough?.settled) || 0,
                owed: Number(thisYear.passThrough?.left) || 0
              }
            }
          : building?.tenantRentYTD || { collected: 0, owed: 0 };
        const earlierYears = Number(thisYear?.earlierYears) || 0;
        const rentTotal = (Number(ytd.collected) || 0) + (Number(ytd.owed) || 0);
        // What tenants pay for the building's shared expenses is not rent: a line under the rent bar.
        const pt = ytd.passThrough || { collected: 0, owed: 0 };
        // The card is drawn whenever the year holds money, as it always was: a year whose only
        // money is the building's shared expenses shows a rent bar of zero and the line.
        // (any of its figures not zero: a credit line handed back makes the line negative, and a
        // sum would hide a month that one paid)
        const hasRent = [ytd.collected, ytd.owed, pt.collected, pt.owed, earlierYears].some(
          (v) => (Number(v) || 0) !== 0
        );
        // The owner bar is the server's: what was paid on the months of this year that have come and,
        // with `ownerYear.thisYear`, what of those months the owners still owe today; what they owe for
        // earlier years is a line apart, as under the rent bar. An answer without it reads as it did:
        // the bar's «Οφειλές» is everything owed up to today, earlier years included.
        const ownerThisYear = building?.ownerYear?.thisYear;
        const ownerPaid = building?.ownerYear?.paid ?? 0;
        const ownerOwed = ownerThisYear
          ? Number(ownerThisYear.owed) || 0
          : (building?.ownerYear?.owed ?? 0);
        const ownerEarlierYears = Number(ownerThisYear?.earlierYears) || 0;
        // The second number is the charges of this year's months that have come (`thisYear.charged`):
        // what was paid on them may be above it, and the owners' credit there is its own line, never
        // netted against what another owner owes. An answer without it reads paid + owed, as it did.
        const ownerCharged =
          ownerThisYear?.charged != null ? Number(ownerThisYear.charged) || 0 : null;
        const ownerTotal =
          ownerCharged ?? Math.round((ownerPaid + ownerOwed) * 100) / 100;
        const ownerCredit = Number(building?.ownerYear?.credit) || 0;
        const hasOwnerCredit = ownerCredit > 0.005;
        const hasOwner =
          ownerPaid > 0 ||
          ownerOwed > 0 ||
          ownerEarlierYears > 0 ||
          ownerTotal > 0.005 ||
          hasOwnerCredit;
        if (!hasRent && !hasOwner) return null;
        return (
          <Card className="p-5">
            <SectionLabel className="mb-3">
              {t('From {{date}}', {
                date: `01/01/${thisYear?.year ?? new Date().getFullYear()}`
              })}
            </SectionLabel>
            <div className="space-y-4">
              {hasRent && (
                <div>
                  <BarRow
                    label={t('Rent collected')}
                    valueNode={
                      <>
                        <NumberFormat value={ytd.collected} showZero />
                        <span className="text-ink-muted">
                          {' / '}
                          <NumberFormat value={rentTotal} showZero />
                        </span>
                      </>
                    }
                    pct={rentTotal > 0 ? Math.round((ytd.collected / rentTotal) * 100) : 0}
                    fill="sea"
                    footLeft={
                      <>
                        {t('Collected')}:{' '}
                        <NumberFormat value={ytd.collected} showZero />
                      </>
                    }
                    footRight={
                      <>
                        {t('Rent owed to date')}:{' '}
                        <NumberFormat value={ytd.owed} showZero />
                      </>
                    }
                  />
                  {/* a credit line handed back can make it negative: shown with its minus */}
                  {(pt.collected !== 0 || pt.collected + pt.owed !== 0) && (
                    <div className="flex justify-between text-label text-ink-muted mt-1.5">
                      <span>{t("Tenants' common charges")}</span>
                      <span>
                        <NumberFormat value={pt.collected} showZero />
                        {' / '}
                        <NumberFormat value={pt.collected + pt.owed} showZero />
                      </span>
                    </div>
                  )}
                  {earlierYears > 0 && (
                    <div className="text-label text-ink-soft mt-1.5">
                      <span className="text-oxide" aria-hidden="true">
                        ●
                      </span>{' '}
                      {t('Owed from earlier years')}:{' '}
                      <NumberFormat value={earlierYears} showZero />
                    </div>
                  )}
                </div>
              )}
              {hasOwner && (
                <div>
                  <BarRow
                    label={t('Owner expenses short')}
                    valueNode={
                      <>
                        <NumberFormat value={ownerPaid} showZero />
                        <span className="text-ink-muted">
                          {' / '}
                          <NumberFormat
                            value={ownerTotal}
                            showZero
                          />
                        </span>
                      </>
                    }
                    pct={
                      ownerTotal > 0
                        ? Math.round((ownerPaid / ownerTotal) * 100)
                        : 0
                    }
                    fill="olive"
                    subdued={ownerTotal < 1}
                    footLeft={
                      <>
                        {t('Settled')}:{' '}
                        <NumberFormat value={ownerPaid} showZero />
                      </>
                    }
                    footRight={
                      <>
                        {t('Owner owed')}:{' '}
                        <NumberFormat value={ownerOwed} showZero />
                      </>
                    }
                  />
                  {hasOwnerCredit && (
                    <div
                      data-owner-credit=""
                      className="flex justify-end text-label text-olive mt-1.5"
                    >
                      <span>
                        <span className="text-olive" aria-hidden="true">
                          ●
                        </span>{' '}
                        {t('Credit balance')}:{' '}
                        <NumberFormat value={ownerCredit} showZero />
                      </span>
                    </div>
                  )}
                  {ownerEarlierYears > 0 && (
                    <div className="text-label text-ink-soft mt-1.5">
                      <span className="text-oxide" aria-hidden="true">
                        ●
                      </span>{' '}
                      {t('Owed from earlier years')}:{' '}
                      <NumberFormat value={ownerEarlierYears} showZero />
                    </div>
                  )}
                </div>
              )}
            </div>
          </Card>
        );
      })()}

      {/* §5: Αχρέωτα (uncollected) — vacant-unit expense money billed to NOBODY
          (the share of an expense/repair on a vacant unit with the
          chargeOwnerWhenVacant flag off). NOT a debt — it's money the building
          simply doesn't collect. The tile shows the cumulative year total and
          how much has been VOLUNTARILY covered (building.uncollected, computed
          server-side, netted by uncollectedPayments). Server returns it only on
          the building detail read. */}
      {building?.uncollected && building.uncollected.total > 0 && (
        <Card className="p-5">
          <div className="flex items-start justify-between gap-4 mb-3">
            <div className="min-w-0 md:max-w-[62%]">
              <SectionLabel>{t('Uncollected expenses short')}</SectionLabel>
            </div>
            {building.uncollected.outstanding > 0 && (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => setUncollectedDialogOpen(true)}
              >
                {t('Coverage payment')}
              </Button>
            )}
          </div>
          <BarRow
            label={t('Covered expenses short')}
            valueNode={
              <>
                {/* Header must agree with the label + fill: Καλυμμένα = paidTotal
                    of total (was wrongly fed `outstanding`, so it read
                    "Καλυμμένα 10,85 / 10,85" while the track + foot said 0). */}
                <NumberFormat value={building.uncollected.paidTotal} showZero />
                <span className="text-ink-muted">
                  {' / '}
                  <NumberFormat value={building.uncollected.total} showZero />
                </span>
              </>
            }
            pct={Math.round(
              (building.uncollected.paidTotal /
                (building.uncollected.total || 1)) *
                100
            )}
            fill="olive"
            footRight={
              <>
                {t('Still uncollected')}:{' '}
                <NumberFormat
                  value={building.uncollected.outstanding}
                  showZero
                />
              </>
            }
          />
          <UncollectedPaymentDialog
            open={uncollectedDialogOpen}
            setOpen={setUncollectedDialogOpen}
            building={building}
            outstanding={building.uncollected.outstanding}
          />
        </Card>
      )}

      {/* CARD 3 — Επισκευές (A3: moved BEFORE units). Two lines per repair:
          name + dual status badge + cost on line 1; the charge split on line 2.
          Plus a one-line operational summary (open / in progress / emergencies)
          in the header. Every repair value is preserved (no data dropped). */}
      {(building?.repairs || []).length > 0 && (
        <Card className="p-5">
          <div className="flex items-baseline justify-between gap-3 mb-3">
            <span className="font-display text-headline">{t('Repairs')}</span>
            <div className="flex items-center gap-5 text-label text-ink-muted">
              <span>
                {t('Repairs new count')}:{' '}
                <span className="font-medium text-ink">
                  {finance.repairStats.open}
                </span>
              </span>
              <span>
                {t('In progress')}:{' '}
                <span className="font-medium text-ink">
                  {finance.repairStats.inProgress}
                </span>
              </span>
              {finance.repairStats.emergencies > 0 && (
                <span className="text-oxide font-medium">
                  {t('Emergencies')}: {finance.repairStats.emergencies}
                </span>
              )}
            </div>
          </div>
          {(() => {
            const billed = (building.repairs || []).filter(
              (r) =>
                (r.actualCost || r.estimatedCost) && r.status !== 'cancelled'
            );
            if (billed.length === 0) {
              return (
                <p className="text-body text-ink-muted">
                  {t('No billable repairs recorded.')}
                </p>
              );
            }
            return (
              <div>
                {billed.map((r, i) => {
                  const cost = Number(r.actualCost || r.estimatedCost || 0);
                  const tp = r.tenantSharePercentage || 0;
                  // Allocation-method label (Ισομερής / Γενικά Χιλιοστά …), same
                  // keys ExpenseList uses, so the tile shows HOW the share splits
                  // (user: tile needs «50/50 + the method»).
                  const METHOD_LABEL = {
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
                  const methodLabel = METHOD_LABEL[r.allocationMethod]
                    ? t(METHOD_LABEL[r.allocationMethod])
                    : '';
                  const splitLabel =
                    r.chargeableTo === 'tenants'
                      ? t('Tenants')
                      : r.chargeableTo === 'owners'
                        ? t('Owners')
                        : r.chargeableTo === 'split'
                          ? `${t('Tenants')} ${tp}% · ${t('Owners')} ${100 - tp}%`
                          : t('Unassigned');
                  const chargeLabel = methodLabel
                    ? `${splitLabel} · ${methodLabel}`
                    : splitLabel;
                  // A repair bills to ONE month (chargeTerm). The old code glued
                  // chargeTerm to completionDate as a «MM/YYYY – MM/YYYY» range,
                  // which rendered BACKWARDS (06/2026 – 05/2026) and implied a
                  // multi-month span that does not exist. Show only the charge
                  // month. (completionDate is cosmetic; see the audit.)
                  const termLabel = r.chargeTerm
                    ? `${String(r.chargeTerm).slice(4, 6)}/${String(r.chargeTerm).slice(0, 4)}`
                    : '';
                  const work = _workStatusLabel(r.status);
                  const money = _repairMoneyBadge(r);
                  return (
                    <div
                      key={r._id || i}
                      className={cn(
                        'py-3.5',
                        i > 0 && 'border-t border-stone-line'
                      )}
                    >
                      <div className="flex items-baseline justify-between gap-4">
                        <div className="min-w-0 flex items-baseline gap-2 flex-wrap">
                          <span className="font-medium text-ink truncate">
                            {r.title || r.description || t('Repair')}
                          </span>
                          {termLabel && (
                            <span className="text-label text-ink-muted">
                              {termLabel}
                            </span>
                          )}
                          <Badge variant="pending">{work}</Badge>
                          {money && (
                            <Badge variant={money.variant}>{money.label}</Badge>
                          )}
                        </div>
                        <span className="font-mono tabular-nums text-body text-ink whitespace-nowrap">
                          <NumberFormat value={cost} />
                        </span>
                      </div>
                      <div className="text-label text-ink-soft mt-1 normal-case tracking-normal">
                        {t('Allocation')}: {chargeLabel}
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </Card>
      )}

      {/* CARD 4 — Μονάδες (B3: Κενά and Στάθμευση distinct; A4 occupancy). One
          card holding a 5-cell count row, NOT five identical cards. */}
      <Card className="p-5">
        <SectionLabel className="mb-3">{t('Units')}</SectionLabel>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-2.5">
          <UnitCountCell n={stats.total} label={t('Total units')} />
          <UnitCountCell n={stats.rented} label={t('Rented')} tone="rent" />
          <UnitCountCell
            n={stats.ownerOccupied}
            label={t('Owner occupied')}
            tone="own"
          />
          <UnitCountCell n={stats.vacant} label={t('Vacant')} tone="mut" />
          <UnitCountCell n={stats.parking} label={t('Parking')} tone="mut" />
          <UnitCountCell n={stats.storage} label={t('Storage')} tone="mut" />
        </div>
        {stats.total > 0 && (
          <div className="text-label text-ink-muted text-right mt-2.5 normal-case tracking-normal">
            {t('Occupancy')}:{' '}
            <span className="font-medium text-ink">
              {Math.round((stats.rented / stats.total) * 100)}%
            </span>{' '}
            ({stats.rented} {t('of')} {stats.total})
          </div>
        )}
      </Card>

      {/* Floor-by-floor table */}
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[100px]">{t('Floor')}</TableHead>
              <TableHead className="w-[80px] text-right">{t('m²')}</TableHead>
              <TableHead>{t('Status')}</TableHead>
              <TableHead>{t('Owner')}</TableHead>
              <TableHead>{t('Tenant / Occupant')}</TableHead>
              <TableHead className="text-right">{t('Rent')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {Array.from(floorSummary.entries()).map(([floor, units]) =>
              units.map((unit, idx) => {
                const property = unit.propertyId
                  ? propertyMap.get(
                      typeof unit.propertyId === 'string'
                        ? unit.propertyId
                        : unit.propertyId?._id
                    )
                  : null;
                const tenantInfo = property
                  ? tenantByPropertyId.get(property._id)
                  : null;

                // B-D: same shared helper as the ΜΟΝΑΔΕΣ counts — badge and
                // tally can never diverge.
                const effectiveOccupancy = deriveEffectiveOccupancy(
                  unit,
                  property,
                  tenantInfo
                );

                // Owner display
                const ownerName =
                  unit.owners?.length > 0
                    ? unit.owners
                        .map(
                          (o) =>
                            `${o.name || ''} ${o.percentage < 100 ? `(${fmtNum(o.percentage)}%)` : ''}`.trim()
                        )
                        .join(', ')
                    : '—';

                // Tenant/occupant display
                let occupantDisplay = '';
                if (effectiveOccupancy === 'rented' && tenantInfo) {
                  occupantDisplay = tenantInfo.name;
                } else if (effectiveOccupancy === 'owner_occupied') {
                  occupantDisplay = ownerName;
                } else if (
                  effectiveOccupancy === 'parking' &&
                  unit.parkingAssignedTo?.length > 0
                ) {
                  occupantDisplay = unit.parkingAssignedTo
                    .map((id) => tenantById.get(id)?.name || id)
                    .join(', ');
                }

                // Rent display — use NumberFormat so currency follows the
                // realm locale (€ in el-GR, $ in en-US, etc.) instead of
                // being hardcoded.
                const rentDisplay =
                  effectiveOccupancy === 'rented' && tenantInfo?.rent ? (
                    <NumberFormat value={Number(tenantInfo.rent)} />
                  ) : (
                    ''
                  );

                return (
                  <TableRow
                    key={unit._id}
                    className={cn(
                      OCCUPANCY_CONFIG[effectiveOccupancy]?.bgColor
                    )}
                  >
                    {/* Repeat the floor label on every row (was blanked on
                        all but idx===0). A faint label on continuation rows
                        keeps the first row dominant while letting every row
                        self-identify, per the approved mockup (B1). */}
                    <TableCell
                      className={cn(
                        'font-medium',
                        idx !== 0 && 'text-ink-muted/50'
                      )}
                    >
                      <FloorLabel floor={floor} />
                    </TableCell>
                    <TableCell numeric className="font-mono tabular-nums">
                      {unit.surface ? fmtNum(unit.surface) : '—'}
                    </TableCell>
                    <TableCell>
                      <OccupancyBadge type={effectiveOccupancy} />
                    </TableCell>
                    <TableCell className="text-sm">{ownerName}</TableCell>
                    <TableCell className="font-medium">
                      {occupantDisplay}
                    </TableCell>
                    <TableCell className="text-right font-medium font-mono tabular-nums">
                      {rentDisplay}
                    </TableCell>
                  </TableRow>
                );
              })
            )}
            {sortedUnits.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={6}
                  className="text-center text-muted-foreground py-8"
                >
                  {t('No units registered. Import an E9 or add units manually.')}
                </TableCell>
              </TableRow>
            )}
            {/* Σύνολο totals row (mockup A4): total surface + total rent. */}
            {sortedUnits.length > 0 && (
              <TableRow className="bg-cream border-t-2 border-marble hover:bg-cream">
                <TableCell className="font-medium">{t('Total')}</TableCell>
                <TableCell numeric className="font-medium font-mono tabular-nums">
                  {fmtNum(floorTotals.surface)}
                </TableCell>
                <TableCell colSpan={3} />
                <TableCell numeric className="font-medium font-mono tabular-nums">
                  <NumberFormat value={floorTotals.rent} showZero />
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
