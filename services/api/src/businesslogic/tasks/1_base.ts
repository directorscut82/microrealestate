import type { CollectionTypes } from '@microrealestate/types';
import { logger, OwnerStatement, ShareBasis as ShareBasisUtil } from '@microrealestate/common';
import { coverRows, followKey, heldByKey } from '../carriedshares.js';
import type { HeldLine, ShareRow } from '../carriedshares.js';
import moment from 'moment';

export interface Contract {
  begin: Date;
  end: Date;
  termination?: Date;
  frequency: string;
  terms?: number;
  properties: CollectionTypes.Tenant['properties'];
  buildings?: CollectionTypes.Building[];  // Building data for charge computation
  vatRate?: number;
  discount?: number;
  rents: Rent[];
  // Create-time directive (NOT persisted): when set, Contract.create seeds
  // every generated term STRICTLY BEFORE this term already fully paid (a
  // settlement of that term's own single-month bill). Used by the tenant
  // import "mark all past months paid" flow so the past ledger is generated
  // settled — no cumulative carry-in balance ever accrues (5_balance carries
  // prev.grandTotal − prev.payment = 0). This replaces the old UI PATCH loop
  // that paid each month's CUMULATIVE grandTotal, over-recording collected
  // N-fold (200,400,…,2400 for a 200/mo tenant → Σ 15.600 not 2.400). Every
  // other Contract.create caller leaves this undefined → byte-identical output.
  autoPayThroughTerm?: number;
  // Pricing-time context (NOT persisted): what the tenant's STORED ledger said before
  // this run touched anything. Set by managers/contract.ts for `update` and `payTerm`;
  // absent for a brand-new lease. See `LedgerFacts`.
  ledgerFacts?: LedgerFacts;
}

// What a tenant's stored ledger says before a pricing run touches it. The engine needs
// it for one thing: to bill, on the tenant's first open month, the shares of building
// charges whose own month was already CLOSED for that tenant when they were written.
//
// A closed month — over, or paid in full (managers/contract.ts `_isFrozen`) — is never
// priced again. A share written for one reached no rent at all, while the building
// listed it as charged (DEFERRED_DECISIONS D-10). WHERE such a share is billed is not
// stored anywhere: it is worked out from these facts every time a month is priced, so
// it cannot go stale when a lease is terminated or extended or a payment is removed.
export interface LedgerFacts {
  // the month the lease is in now (the start of it, YYYYMMDDHH)
  currentTerm: number;
  // …and whether the tenant has already paid it in full
  currentIsClosed: boolean;
  // every stored month that is closed for the tenant
  closedTerms: Set<number>;
  // The lines of building charges those closed rents hold (carriedshares.ts
  // `heldLinesOf`): what the tenant has already been billed, and will never be billed
  // again.
  held: HeldLine[];
  // The lines of `held` that carry a mark (`fromRow`, `followsShare`; carriedshares.ts
  // markedLinesOf): they are counted by key and never matched (L1B, `_carriedInto`).
  marked?: Set<HeldLine>;
  // …and the stored `type` of each of them
  typeOf?: Map<HeldLine, string>;
}

export interface Rent {
  term: number;
  month: number;
  year: number;
  preTaxAmounts: { description: string; amount: number }[];
  charges: { description: string; amount: number }[];
  // `propertyId` + `expenseId` (or `repairId`) say what a line is, whatever the building
  // or the expense is called later. `forTerm` is the month a line is FOR when it is
  // billed on a later one (a share carried in from a month that was closed).
  buildingCharges?: {
    description: string;
    amount: number;
    buildingName?: string;
    type?: string;
    propertyId?: string;
    expenseId?: string;
    repairId?: string;
    forTerm?: number;
  }[];
  discounts: { origin: string; description: string; amount: number }[];
  debts: { description: string; amount: number; origin?: string }[];
  vats: { origin: string; description: string; rate: number; amount: number }[];
  payments: { date: string; amount: number; type: string; reference: string; description?: string }[];
  description: string;
  balance?: number;
  total: {
    balance: number;
    preTaxAmount: number;
    charges: number;
    debts?: number;
    discount: number;
    vat: number;
    grandTotal: number;
    payment: number;
  };
}

export interface Settlements {
  payments?: { date: string; amount: number; type: string; reference: string; description?: string }[];
  debts?: { origin?: string; description: string; amount: number }[];
  discounts?: { origin?: string; description: string; amount: number }[];
  vats?: { origin: string; description: string; rate: number; amount: number }[];
  description?: string;
}

export type RentTask = (
  contract: Contract,
  rentDate: string,
  previousRent: Rent | null,
  settlements: Settlements | undefined,
  rent: Rent
) => Rent;

// Helper to compute building charge share for a property
export function computeBuildingChargeForProperty(
  building: CollectionTypes.Building,
  propertyId: string,
  expense: CollectionTypes.BuildingExpense,
  term?: number
): number {
  return Math.round(_computeBuildingChargeRaw(building, propertyId, expense, term) * 100) / 100;
}

// Per-recipient breakdown of who gets charged what for a building's
// expenses in a given term. Uses the SAME computeBuildingChargeForProperty
// engine that does the real rent billing, so the breakdown the landlord
// sees can never drift from what is actually charged.
//
// For each active building expense and each managed unit, emits the unit's
// share and labels the recipient:
//   - renter: a tenant whose lease covers this term (the share lands on
//     their rent bill)
//   - owner: the unit has no tenant for this term — the share is currently
//     NOT billed to anyone (the vacant-unit gap), surfaced explicitly so
//     the landlord sees the money that evaporates instead of it being
//     silent.
// `building` must carry units[].property + units[].tenant (as attached by
// buildingmanager._toBuildingData) and _tenantGroups (for equal-split).
export type ExpenseBreakdownRow = {
  expenseId: string;
  expenseName: string;
  // The expense's schema `type` (e.g. 'water_common'). The UI shows the
  // localized type label when `expenseName` is a meaningless id-like string,
  // so a row never renders a raw hash with no human-readable context.
  expenseType?: string;
  allocationMethod: string;
  propertyId: string;
  propertyName: string;
  recipient: 'renter' | 'owner';
  recipientName: string | null;
  amount: number;
  // Structured "how this share was computed" (πράξη υπολογισμού); the
  // frontend renders it via i18n. See ShareBasis.
  basis: ShareBasis;
  // For owner (vacant) rows: true when the expense has
  // chargeOwnerWhenVacant — the share is BILLED to the owner; false when
  // it is simply uncollected. Undefined for renter rows.
  ownerBilled?: boolean;
  // For OWNER rows: the unit's full owner set with each owner's ownership
  // percentage and their € slice of this row's amount. Lets the UI render
  // "ΔΟΚΙΜΗ ΒΗΤΑ 50% = €50" and list every co-owner (not just the first
  // named one). Empty/absent for renter rows or units with a single owner.
  owners?: { name: string; percentage: number; amount: number }[];
};

// Build a STRUCTURED explanation of how a unit's share was derived. The
// frontend renders it via i18n (the old free-text string leaked English
// words like "units" into the Greek UI). `kind` selects the template;
// `share`/`whole`/`part`/`total` fill its numbers.
// ShareBasis type + the shareBasis()/equalPartyCount() builders were RELOCATED
// to common (services/common/src/utils/sharebasis.ts) so the PDF generator (a
// separate service that depends on `common`, not `api`) renders the IDENTICAL
// calc-basis equation as the on-screen ΧΡΕΩΣΕΙΣ breakdown — one source of
// truth, no drift. These thin aliases keep the existing call sites unchanged.
export type ShareBasis = ShareBasisUtil.ShareBasis;
const _shareBasis = ShareBasisUtil.shareBasis;

// Resolve the equal-allocation PARTY COUNT for a term: the number of distinct
// shares the pool is split into (active tenant-groups + vacant managed units),
// matching the divisor computeBuildingChargeForProperty uses. Mirrors the
// logic in _computeBuildingChargeRaw's 'equal' branch so the basis text's
// "÷ N" equals the real division. Returns managed-unit count as a safe
// fallback when no tenant groups are attached (un-grouped/legacy path).
// Relocated to common (sharebasis.equalPartyCount); thin alias keeps call sites.
const _equalPartyCount = ShareBasisUtil.equalPartyCount;

// Authoritative per-recipient breakdown of who gets charged what for a
// building in a given term. Reads from the SAME sources the rent engine
// bills from, so it can never drift from the actual charges:
//   1. Recurring / fixed building.expenses → recomputed live via
//      computeBuildingChargeForProperty (their amount lives on the expense).
//   2. Persisted unit.monthlyCharges → VARIABLE statement amounts AND
//      repair distributions (their per-unit share is already stored; the
//      expense itself carries no amount, so #1 would miss them). When a
//      monthlyCharge carries an expenseId, it OVERRIDES the live expense
//      for that term (mirrors 1_base's suppression to avoid double-count).
//   3. ownerMonthlyExpenses → owner-direct + owner-portion of repairs.
//
// Recipient: a unit with a tenant this term → 'renter' (billed); a unit
// with no tenant → 'owner' (currently uncollected; surfaced explicitly).
// `building` must carry units[].property + units[].tenant + _tenantGroups.
// Split a per-unit owner-borne `amount` across the unit's owners by ownership
// percentage, for DISPLAY ("Name 50% = €50"). Delegates to the SINGLE
// canonical implementation in common so the building-expense breakdown panel
// and the owner ledger can never diverge (they did when each had its own copy —
// adversarial finding, June 2026). Drops the ownerKey field the engine row
// type doesn't carry.
function _ownerSlices(
  unitOwners: any[],
  amount: number
): { name: string; percentage: number; amount: number }[] {
  return OwnerStatement.ownerSlicesOf(unitOwners, amount).map((s) => ({
    name: s.name,
    percentage: s.percentage,
    amount: s.amount
  }));
}

export function computeBuildingExpenseBreakdown(
  building: any,
  term: number
): {
  rows: ExpenseBreakdownRow[];
  tenantTotal: number;
  ownerBilledTotal: number;
  ownerUnbilledTotal: number;
} {
  const rows: ExpenseBreakdownRow[] = [];
  const units = (building?.units || []) as any[];
  const expenses = (building?.expenses || []) as any[];
  const expenseById = new Map(
    expenses.map((e: any) => [String(e._id), e])
  );
  // Repairs keyed by _id so a persisted repair monthlyCharge (section 2) can
  // resolve its chargeOwnerWhenVacant flag — needed to decide owner-billed vs
  // Αχρέωτα for a repair charge left stale on a now-vacant unit (H1).
  const repairById = new Map(
    ((building?.repairs || []) as any[]).map((r: any) => [String(r._id), r])
  );

  for (const unit of units) {
    if (!unit.propertyId) continue;
    const tenant = unit.tenant || null;
    const recipient: 'renter' | 'owner' = tenant ? 'renter' : 'owner';
    // An owner-occupied unit (the OWNER lives there) genuinely owes its share —
    // it is the owner's own cost, NOT uncollected/evaporating money. So an
    // owner row on such a unit is always "owner-billed", regardless of the
    // expense's chargeOwnerWhenVacant flag (which only governs truly-empty
    // units). Without this an owner-occupied unit's share fell into the
    // "Αχρέωτα (κενές μονάδες)" warning, wrong for a unit whose owner resides.
    const isOwnerOccupied = unit.occupancyType === 'owner_occupied';
    // recipientName: the tenant's name when occupied; otherwise the unit's
    // OWNER name (first owner with a name) so an owner row is attributed to a
    // human, not left blank. Falls back to null when no owner name exists.
    const ownerName =
      ((unit.owners || []).find((o: any) => o && o.name) || {}).name || null;
    const recipientName = tenant ? tenant.name : ownerName;
    const propertyName =
      unit.property?.name || unit.name || String(unit.propertyId);
    // Per-owner split helper for OWNER rows: when the unit has >1 named owner,
    // attach each owner's percentage + € slice of the row amount so the UI can
    // render "Name 50% = €X" per co-owner. Computed per row amount below.
    const ownerSlicesFor = (amount: number) => {
      if (tenant) return undefined; // renter row → no owner split
      const slices = _ownerSlices(unit.owners || [], amount);
      return slices.length > 1 ? slices : undefined;
    };

    // Which expenseIds are overridden by a persisted monthlyCharge for this
    // term — those are billed from the stored share, not recomputed.
    const overridden = new Set<string>();
    for (const c of unit.monthlyCharges || []) {
      if (Number(c.term) === term && c.expenseId) {
        overridden.add(String(c.expenseId));
      }
    }

    // 1. Live recurring/fixed expenses (skip those overridden by a stored
    //    monthlyCharge so we don't double-count).
    for (const expense of expenses) {
      if (!isExpenseActiveForTerm(expense, term)) continue;
      if (overridden.has(String(expense._id))) continue;
      const total = Number(expense.amount) || 0;
      // variable expenses (amount 0, equal/thousandths) come from #2; but a
      // FIXED-allocation expense legitimately has amount 0 with its per-unit
      // shares in customAllocations — the engine (_computeBuildingChargeRaw)
      // bills it and the dashboard counts it, so the breakdown must keep it too
      // (round-1 audit H11). The `share <= 0` guard below still drops genuinely
      // zero shares.
      if (total <= 0 && (expense.allocationMethod || 'equal') !== 'fixed') continue;
      const share = computeBuildingChargeForProperty(
        building,
        String(unit.propertyId),
        expense,
        term
      );
      if (share <= 0) continue;
      rows.push({
        expenseId: String(expense._id),
        expenseName: expense.name || '',
        expenseType: expense.type || undefined,
        allocationMethod: expense.allocationMethod || 'equal',
        propertyId: String(unit.propertyId),
        propertyName,
        recipient,
        recipientName,
        amount: share,
        basis: _shareBasis(
          building,
          unit,
          expense,
          total,
          share,
          (expense.allocationMethod || 'equal') === 'equal'
            ? _equalPartyCount(building, term)
            : undefined
        ),
        ...(recipient === 'owner'
          ? {
              ownerBilled: isOwnerOccupied || !!expense.chargeOwnerWhenVacant,
              owners: ownerSlicesFor(share)
            }
          : {})
      });
    }

    // 2. Persisted per-unit monthly charges (variable statement amounts +
    //    repair distributions). These already hold the final per-unit share.
    for (const c of unit.monthlyCharges || []) {
      if (Number(c.term) !== term) continue;
      const amt = Number(c.amount) || 0;
      if (amt <= 0) continue;
      const srcExpense = c.expenseId
        ? expenseById.get(String(c.expenseId))
        : null;
      const srcRepair = c.repairId ? repairById.get(String(c.repairId)) : null;
      // H1: an owner-recipient persisted charge must set ownerBilled — same rule
      // as section 1. Without it `!undefined === true` dumped EVERY persisted
      // owner charge (owner-occupied variable statements, vacant units whose
      // expense has chargeOwnerWhenVacant) into ownerUnbilledTotal (Αχρέωτα),
      // even though the owner genuinely owes them. A stale flag-OFF repair charge
      // left on a now-vacant unit correctly stays ownerBilled:false → Αχρέωτα,
      // which section 3's §1.8 dedup relies on.
      const ownerBilledForCharge =
        isOwnerOccupied ||
        !!srcExpense?.chargeOwnerWhenVacant ||
        !!srcRepair?.chargeOwnerWhenVacant;
      // Reconstruct the split formula for a persisted EXPENSE charge so it
      // shows the SAME "÷ μονάδες / × τ.μ. / ‰" basis as a live-computed one
      // (section 1) — EVERY expense, every category, displays its breakdown
      // consistently (Ασφάλιση/Ρεύμα were showing none). The charge stores
      // `inputAmount` (the full statement figure the landlord typed, e.g.
      // 1,21 €); _shareBasis derives the equation from that total + the
      // expense's allocationMethod, exactly as section 1 does. `basis` is
      // DISPLAY-ONLY (never summed into a money total — verified), so this
      // cannot change any euro amount.
      //   - REPAIR charges (c.repairId, no srcExpense): keep {kind:'none'};
      //     their split is the repair distribution (section 3 basis), not an
      //     allocation formula.
      //   - Legacy charges with no inputAmount: {kind:'none'} (no reliable
      //     total to reconstruct from).
      // REPAIR charge (c.repairId, srcRepair resolved above): build the row so
      // it reads like every other expense — its GREEK title (never the English
      // "Repair: …" monthlyCharge description) AND a real calc basis (cost ×
      // tenant% ÷ allocation = share), instead of the bare {kind:'none'} that
      // left repair rows with no formula and an English label (UI bug: repairs
      // looked unlike all other eksoda). DISPLAY-ONLY (never summed) — no euro.
      let persistedBasis: any = { kind: 'none' as const };
      if (srcExpense && c.inputAmount != null && Number(c.inputAmount) > 0) {
        persistedBasis = _shareBasis(
          building,
          unit,
          srcExpense,
          Number(c.inputAmount),
          Math.round(amt * 100) / 100,
          (srcExpense.allocationMethod || 'equal') === 'equal'
            ? _equalPartyCount(building, term)
            : undefined
        );
      } else if (srcRepair) {
        // Tenant-side repair share = cost × tenantPct% allocated by the repair's
        // method. Reconstruct the SAME equation _shareBasis produces for an
        // expense, using the repair's tenant pool (cost × tenantPct%) as the
        // total so the formula reads "<pool> ÷ N μονάδες = <share>" etc.
        const repCost =
          Number(srcRepair.actualCost) || Number(srcRepair.estimatedCost) || 0;
        const tenantPct = repairTenantSharePercentage(srcRepair);
        const tenantPool = Math.round(repCost * (tenantPct / 100) * 100) / 100;
        if (tenantPool > 0) {
          persistedBasis = _shareBasis(
            building,
            unit,
            {
              allocationMethod: srcRepair.allocationMethod || 'equal',
              customAllocations: srcRepair.customAllocations
            },
            tenantPool,
            Math.round(amt * 100) / 100,
            (srcRepair.allocationMethod || 'equal') === 'equal'
              ? _equalPartyCount(building, term)
              : undefined
          );
        }
      }
      rows.push({
        expenseId: String(c.expenseId || c.repairId || ''),
        // GREEK repair title (srcRepair.title), never the English
        // "Repair: …" monthlyCharge description, for a repair row.
        expenseName: srcRepair
          ? srcRepair.title || srcExpense?.name || c.description || ''
          : c.description || srcExpense?.name || '',
        expenseType: srcExpense?.type || (c.repairId ? 'repair' : undefined),
        allocationMethod:
          srcExpense?.allocationMethod ||
          srcRepair?.allocationMethod ||
          'equal',
        propertyId: String(unit.propertyId),
        propertyName,
        recipient,
        recipientName,
        amount: Math.round(amt * 100) / 100,
        basis: persistedBasis,
        ...(recipient === 'owner'
          ? {
              ownerBilled: ownerBilledForCharge,
              owners: ownerSlicesFor(Math.round(amt * 100) / 100)
            }
          : {})
      });
    }
  }

  // 3. REPAIR Αχρέωτα (§1.8): a flag-OFF repair's vacant-unit share is billed
  //    to NOBODY (not the tenant — no rent term; not the owner —
  //    chargeOwnerWhenVacant is off), so _distributeRepairCharge persists no row
  //    for it and it would silently evaporate. Surface it here as a
  //    recipient:'owner', ownerBilled:false row so it lands in the Αχρέωτα
  //    (uncollected) section + ownerUnbilledTotal — mirroring a flag-OFF vacant
  //    building expense. Flag-ON repairs already materialise a persisted
  //    source:'repair-vacant' owner row (surfaced via ownerDirect), so they are
  //    EXCLUDED here (the !== true gate) to avoid double-counting.
  const repairs = (building?.repairs || []) as any[];
  for (const unit of units) {
    if (!unit.propertyId) continue;
    if (unit.tenant) continue; // occupied → its share bills the tenant's rent
    if (unit.occupancyType === 'owner_occupied') continue; // owner's own cost, not Αχρέωτα
    const ownerName =
      ((unit.owners || []).find((o: any) => o && o.name) || {}).name || null;
    const propertyName =
      unit.property?.name || unit.name || String(unit.propertyId);
    // De-dup against section 2: a repair distributed while the unit was OCCUPIED
    // persisted a tenant monthlyCharge {repairId, term, amount}. If the tenant
    // later moved out (unit now vacant for the term) that charge is STALE but
    // section 2 still surfaces it (recipient:'owner', !ownerBilled) — so §1.8
    // must NOT re-emit the same repair's share or the Αχρέωτα doubles
    // (Step-7 §1.8 double-count). Skip any repairId already carried by this
    // unit's monthlyCharges for the term. (No tenancy hook re-runs
    // _distributeRepairCharge, so these stale charges genuinely occur.)
    const chargedRepairIdsThisTerm = new Set<string>();
    // H2: LEGACY repair charges (written before the repairId field existed) carry
    // NO repairId — only `description: 'Repair: <title>'` (see buildingmanager
    // _distributeRepairCharge legacyDescription). The repairId-only dedup above
    // misses them, so §1.8 re-emitted the same repair's share alongside the
    // stale section-2 row → Αχρέωτα doubled. Also key the dedup on that legacy
    // description so a title match suppresses re-emission.
    const chargedRepairDescThisTerm = new Set<string>();
    for (const c of unit.monthlyCharges || []) {
      if (Number(c.term) !== term) continue;
      if (c.repairId) {
        chargedRepairIdsThisTerm.add(String(c.repairId));
      } else if (c.description && !c.expenseId) {
        // Only a charge with NO expenseId is a genuine (legacy, pre-repairId)
        // repair charge. Guarding on !c.expenseId prevents a variable
        // building-EXPENSE charge (whose description is the expense name) from
        // poisoning the repair-dedup set and wrongly suppressing a same-named
        // repair (Step-7 H2-1 cross-type collision). The same-title legacy
        // repair-vs-repair collision is unfixable without an id — a known,
        // informational-only (Αχρέωτα under-count) limitation.
        chargedRepairDescThisTerm.add(String(c.description));
      }
    }
    for (const repair of repairs) {
      if (repair.status === 'cancelled') continue;
      if (!repair.chargeableTo || !repair.chargeTerm) continue;
      if (Number(repair.chargeTerm) !== term) continue;
      if (repair.chargeOwnerWhenVacant === true) continue; // flag ON → owner-billed elsewhere
      if (chargedRepairIdsThisTerm.has(String(repair._id))) continue; // already surfaced by §2
      if (chargedRepairDescThisTerm.has(`Repair: ${repair.title}`)) continue; // legacy no-repairId row already surfaced by §2
      const cost = Number(repair.actualCost) || Number(repair.estimatedCost) || 0;
      if (!(cost > 0)) continue;
      const tenantPct = repairTenantSharePercentage(repair);
      const effectiveAmount = cost * (tenantPct / 100);
      if (!(effectiveAmount > 0)) continue;
      const restrictUnits =
        Array.isArray(repair.affectedUnitIds) && repair.affectedUnitIds.length > 0
          ? new Set(repair.affectedUnitIds.map((u: any) => String(u)))
          : null;
      if (restrictUnits && !restrictUnits.has(String(unit._id))) continue;
      const share = computeBuildingChargeForProperty(
        building,
        String(unit.propertyId),
        {
          amount: effectiveAmount,
          allocationMethod: repair.allocationMethod || 'general_thousandths',
          name: repair.title
        } as any,
        term
      );
      const shareR = Math.round(share * 100) / 100;
      if (shareR <= 0) continue;
      rows.push({
        expenseId: String(repair._id),
        expenseName: repair.title || '',
        expenseType: 'repair',
        allocationMethod: repair.allocationMethod || 'general_thousandths',
        propertyId: String(unit.propertyId),
        propertyName,
        recipient: 'owner',
        recipientName: ownerName,
        amount: shareR,
        basis: (() => {
          const pool = Math.round(cost * (tenantPct / 100) * 100) / 100;
          // Per-unit divisor of the pool, via the repair's allocationMethod —
          // reuse _shareBasis (the same engine the expense rows use) on the pool
          // so the UI shows the REAL division (pool ÷ N / by m² / by ‰ = slice).
          const sub = _shareBasis(
            building,
            unit,
            { allocationMethod: repair.allocationMethod || 'general_thousandths' },
            pool,
            shareR,
            (repair.allocationMethod || 'general_thousandths') === 'equal'
              ? _equalPartyCount(building, term)
              : undefined
          );
          const allocKind =
            sub.kind === 'surface' ||
            sub.kind === 'thousandths' ||
            sub.kind === 'equal'
              ? sub.kind
              : undefined;
          return {
            kind: 'repair_vacant',
            total: Math.round(cost * 100) / 100,
            tenantPct,
            pool,
            result: shareR,
            allocKind,
            part: sub.part,
            whole: sub.whole,
            count: sub.count
          };
        })(),
        ownerBilled: false
      });
    }
  }

  const tenantTotal = rows
    .filter((r) => r.recipient === 'renter')
    .reduce((s, r) => s + r.amount, 0);
  // Owner (vacant) shares split by whether the expense bills them to the
  // owner (chargeOwnerWhenVacant on) or leaves them uncollected (off).
  const ownerBilledTotal = rows
    .filter((r) => r.recipient === 'owner' && r.ownerBilled)
    .reduce((s, r) => s + r.amount, 0);
  const ownerUnbilledTotal = rows
    .filter((r) => r.recipient === 'owner' && !r.ownerBilled)
    .reduce((s, r) => s + r.amount, 0);

  return {
    rows,
    tenantTotal: Math.round(tenantTotal * 100) / 100,
    ownerBilledTotal: Math.round(ownerBilledTotal * 100) / 100,
    ownerUnbilledTotal: Math.round(ownerUnbilledTotal * 100) / 100
  };
}

// Wave-18 B4: group is "active" for `term` when the tenant's lease window
// (clamped by terminationDate) AND the per-property entry/exit window both
// cover the rent term. Term is YYYYMMDDHH; we compare in YYYYMM granularity
// (one expense line per rent month) by stripping day+hour. A group with
// no dates at all (legacy / test fixtures) is treated as always active.
function _isGroupActiveForTerm(group: any, term: number, propertyId: string): boolean {
  if (!group) return false;
  if (!term) return true;
  const ym = Math.floor(term / 10000); // YYYYMM
  const toYM = (d: any): number | null => {
    if (!d) return null;
    const m = moment.utc(d);
    if (!m.isValid()) return null;
    return m.year() * 100 + (m.month() + 1);
  };

  const begin = toYM(group.beginDate);
  const end = toYM(group.endDate);
  const termination = toYM(group.terminationDate);
  if (begin !== null && ym < begin) return false;
  if (end !== null && ym > end) return false;
  if (termination !== null && ym > termination) return false;

  // per-property window for this exact propertyId within the group
  const props = (group.properties || []) as any[];
  const myProp = props.find((p) => String(p.propertyId) === String(propertyId));
  if (myProp) {
    const entry = toYM(myProp.entryDate);
    const exit = toYM(myProp.exitDate);
    if (entry !== null && ym < entry) return false;
    if (exit !== null && ym > exit) return false;
  }
  return true;
}

function _computeBuildingChargeRaw(
  building: CollectionTypes.Building,
  propertyId: string,
  expense: CollectionTypes.BuildingExpense,
  term?: number
): number {
  if (!building?.units || !Array.isArray(building.units)) return 0;

  const unit = building.units.find(
    (u) => String(u.propertyId) === String(propertyId)
  );
  if (!unit) return 0;

  const { allocationMethod, amount, customAllocations } = expense;
  // For non-fixed methods, amount must be a valid positive number
  if (allocationMethod !== 'fixed' && (!Number.isFinite(amount) || amount <= 0)) return 0;

  // Many allocation methods must only count "managed" units (those with a
  // linked propertyId). Unmanaged units inflate the denominator and silently
  // shrink every managed unit's share, leaking money out of the building's
  // recoverable charges.
  const managedUnits = building.units.filter((u) => u.propertyId);

  switch (allocationMethod) {
    case 'general_thousandths':
    case 'heating_thousandths':
    case 'elevator_thousandths': {
      // Wave-14 F2: use the FULL building denominator (sum across ALL units,
      // including vacant) so each tenant pays exactly their pro-rata share.
      // The vacant unit's share is implicitly absorbed by the owner — it is
      // never associated with a tenant property, so it never lands on a bill.
      //
      // ONE derivation for all three ‰ dimensions (they were three byte-identical
      // copies) and the per-unit rule comes from the shared normaliser in
      // common/sharebasis, so the numerator, the denominator, the calc-basis the
      // landlord reads, the owner-side allocator and the save-time guard can never
      // disagree about what a unit's ‰ is.
      const _field = ShareBasisUtil.THOUSANDTHS_FIELD[allocationMethod];
      // NEGATIVE-‰ GUARD. A negative χιλιοστό shrinks the denominator while its
      // own negative share is discarded by every `share > 0` row gate downstream,
      // so the surviving units over-collect WITHOUT BOUND: 500/400/−100 bills €225
      // on a €200 expense (+12,5 %); 600/500/−900 bills €1.100; a negative Σ‰
      // inverts every sign and bills €2.000. The normaliser sends it to 0 on BOTH
      // sides of the division — not a clamp AFTER the division, which would leave
      // the siblings inflated. Normalising alone would make the corrupt data
      // invisible, so it is announced here and refused by
      // buildingmanager._assertThousandthsAvailable at save time.
      const _negatives = ShareBasisUtil.negativeThousandths(
        building.units,
        _field
      );
      if (_negatives.length > 0) {
        logger.warn(
          `${allocationMethod} allocation: building ${building._id} has NEGATIVE ${_field} on ` +
            `${_negatives.map((n: { propertyId: string; value: number }) => `${n.propertyId}=${n.value}`).join(', ')}. ` +
            'χιλιοστά cannot be negative; treated as 0 in BOTH the unit share and the ' +
            `denominator so the €${amount} expense is not over-collected. Fix the ` +
            'χιλιοστά on the Units tab.'
        );
      }
      const _total = ShareBasisUtil.thousandthsTotal(building.units, _field);
      if (_total === 0) {
        // A zero vector means the split is unrepresentable: every unit gets 0, no
        // monthlyCharge row is written, and the amount lands on NO surface — the
        // absent-representation shape from MONEY_SURFACE_MATRIX. custom_ratio already
        // warns in the same situation (see its branch below); these three did not, so
        // an E9-imported building with no χιλιοστά swallowed the expense in silence.
        // The RETURN VALUE is deliberately unchanged: this adds a diagnostic, not money.
        logger.warn(
          `${allocationMethod} allocation: every unit in building ${building._id} has 0 ${_field}, so ` +
            `€${amount} is charged to nobody. Set χιλιοστά or pick another method.`
        );
        return 0;
      }
      // CARRIER-REMAINDER, the same rule `by_surface` already uses (see its branch
      // below). Every share except the last is rounded independently; the last unit
      // — lex-max propertyId among those with a positive ‰ — absorbs the rounding
      // remainder, so Σ(shares) bills exactly `amount`.
      //
      // Without it, 1/1/1 χιλιοστά on a €100 expense gives every unit 33,333… which
      // rounds to 33,33, and the building collects €99,99 — the landlord eats a cent
      // every month, on every thousandths expense, forever. `equal` and `by_surface`
      // have carried this since Wave-17; the three ‰ branches never got it.
      //
      // The carrier is chosen from the SAME support set as the denominator (every
      // unit with ‰ > 0, vacant included — Wave-14 F2 above), because that identity
      // is what makes the sum exact. Picking it from managed units only would leave
      // the vacant units' rounding unaccounted for again.
      const _myPropId = String(propertyId);
      // DEDUPED. Two units can carry the SAME propertyId (a known shape in this data — the
      // June 2026 money batch found a duplicate-propertyId bug), and a repeated id makes
      // «am I the last?» ambiguous: the id could be both the carrier and a non-carrier in
      // one list. The remainder sum below is already over the support set rather than this
      // list, so deduping only stabilises the carrier IDENTITY.
      const _orderedIds = [
        ...new Set(
          building.units
            .filter(
              (u) => ShareBasisUtil.unitThousandths(u, _field) > 0 && u.propertyId
            )
            .map((u) => String(u.propertyId))
        )
      ].sort();
      if (_orderedIds.length === 0) return 0;
      if (_myPropId !== _orderedIds[_orderedIds.length - 1]) {
        return (amount * ShareBasisUtil.unitThousandths(unit, _field)) / _total;
      }
      // Sum over EVERY other unit with a positive ‰ — including any that carries no
      // propertyId. Those units are in the DENOMINATOR (it is the whole building),
      // so leaving them out of this sum breaks the very identity the carrier exists
      // to preserve: measured on a 500/500 building with one unnamed unit, the
      // carrier returned the FULL €100 instead of its €50 share, because `othersSum`
      // saw nothing. The carrier is identified by propertyId (it has to be, to know
      // whether this call is the carrier's), but the sum is over the support set.
      let _othersSum = 0;
      for (const u of building.units) {
        const w = ShareBasisUtil.unitThousandths(u, _field);
        if (!(w > 0)) continue;
        if (u.propertyId && String(u.propertyId) === _myPropId) continue;
        _othersSum += Math.round(((amount * w) / _total) * 100) / 100;
      }
      return Math.round((amount - _othersSum) * 100) / 100;
    }

    case 'equal': {
      // Wave-17 B1: "equal" must split per-tenant, not per-managed-unit.
      // A tenant occupying multiple units in the same building (e.g.
      // apartment + storage) was previously billed once per unit, so
      // their cleaning/management charge appeared twice on the rent.
      // _tenantGroups (attached by occupantmanager._attachTenantGroupsToBuildings)
      // exposes the unique-tenant grouping; if present, divide by group
      // count and emit the line on only ONE propertyId per group (the
      // sorted-min, deterministic carrier).
      //
      // Wave-18 B4: groups now carry tenant-window metadata. Filter to the
      // tenants whose lease + per-property windows actually cover the rent
      // `term` being computed. Without this filter, expenses split across
      // the LIFETIME tenant universe of the building (e.g. 320/4) instead
      // of the active-this-term tenants (e.g. 320/2 in 2027/3 when only
      // two of four historical tenants are still active).
      const rawGroups = (building as any)._tenantGroups as any[] | undefined;
      if (rawGroups && rawGroups.length > 0) {
        // New shape: [{ propertyIds, properties, beginDate, endDate, terminationDate }]
        // Legacy shape: string[][] (kept for back-compat with any caller
        // that hasn't been refreshed via _attachTenantGroupsToBuildings).
        const isNewShape = !Array.isArray(rawGroups[0]);
        const normalized = isNewShape
          ? rawGroups
          : (rawGroups as unknown as string[][]).map((ids) => ({
              propertyIds: ids,
              properties: ids.map((id) => ({ propertyId: id })),
              beginDate: null,
              endDate: null,
              terminationDate: null
            }));

        const activeGroups = term
          ? normalized.filter((g: any) =>
              (g.propertyIds || []).some((pid: string) =>
                _isGroupActiveForTerm(g, term, pid)
              )
            )
          : normalized;

        // Carrier = the lex-min member that is ACTIVE this term, not the
        // static group lex-min. A group survives `activeGroups` if ANY
        // member is active, so a multi-unit tenant whose lex-min unit has
        // exited (but a sibling is still active) used to compute its share
        // into the denominator yet emit it on the exited carrier — which
        // the outer loop never bills — so the whole share silently
        // vanished. Selecting the active carrier emits it on the unit the
        // outer loop actually visits. (term may be falsy in the
        // non-term-scoped path; then all members count as active.)
        const _activeCarrier = (g: any): string | undefined =>
          (g.propertyIds || [])
            .filter((pid: string) =>
              term ? _isGroupActiveForTerm(g, term, String(pid)) : true
            )
            .map((pid: string) => String(pid))
            .sort()[0];

        // VAC-EQUAL-NOOP fix: a VACANT managed unit is its own equal-split
        // PARTY, exactly like a hypothetical solo tenant occupying it. The
        // old code counted only occupied tenant-groups toward the
        // denominator, so a 3-unit/1-vacant building with a €90 "equal"
        // expense billed the two remaining tenants €45 each (90/2) and the
        // vacant unit's share returned 0 — the owner was never charged
        // (chargeOwnerWhenVacant was a no-op for the most common method) and
        // the renters silently absorbed the empty unit's cost. Now the
        // vacant unit counts as a party: €90/3 = €30 each, and the vacant
        // unit's €30 is returned so _recomputeVacantOwnerCharges can route it
        // to the owner ledger. This mirrors the thousandths/surface methods,
        // whose denominators already span ALL units including vacant ones.
        const occupiedThisTerm = new Set<string>(
          activeGroups.flatMap((g: any) =>
            (g.propertyIds || [])
              .filter((pid: string) =>
                term ? _isGroupActiveForTerm(g, term, String(pid)) : true
              )
              .map((pid: string) => String(pid))
          )
        );
        const vacantManagedIds = managedUnits
          .map((u) => String(u.propertyId))
          .filter((pid) => !occupiedThisTerm.has(pid));

        // The queried unit's carrier identity. The discriminator is whether
        // this propertyId is an ACTIVE member this term (occupiedThisTerm) —
        // NOT merely whether some active group lists it. A multi-unit tenant
        // who gave up one unit (its per-property window no longer covers the
        // term) leaves that unit vacant even though the group is still active
        // for the retained unit; that unit must be treated as a vacant party,
        // not silently zeroed.
        //   Occupied → its group's active carrier (only that one propertyId
        //   emits the group's share; the group's other active units return 0
        //   so a multi-unit tenant isn't double-billed).
        //   Vacant managed → the unit is its own party carrier.
        let myCarrier: string | undefined;
        if (occupiedThisTerm.has(String(propertyId))) {
          const myGroup = activeGroups.find((g: any) =>
            (g.propertyIds || []).includes(String(propertyId))
          );
          myCarrier = myGroup ? _activeCarrier(myGroup) : undefined;
          if (!myCarrier || String(propertyId) !== myCarrier) return 0;
        } else if (vacantManagedIds.includes(String(propertyId))) {
          myCarrier = String(propertyId);
        } else {
          return 0; // unmanaged / not a party this term
        }

        // All parties' carriers (one per active tenant-group + one per vacant
        // managed unit), sorted. These are disjoint propertyIds. The rounding
        // remainder lands on the lex-max carrier so the per-unit shares
        // reconcile to the full amount (100/3 → 33.33+33.33+33.34 = 100.00).
        const carriers = [
          ...activeGroups.map((g: any) => _activeCarrier(g)),
          ...vacantManagedIds
        ]
          .filter(Boolean)
          .sort();
        const partyCount = carriers.length;
        if (partyCount === 0) return 0;
        const base = Math.round((amount / partyCount) * 100) / 100;
        if (myCarrier === carriers[carriers.length - 1]) {
          return Math.round((amount - base * (partyCount - 1)) * 100) / 100;
        }
        return base;
      }
      // Fallback (legacy / tests without _tenantGroups): per-managed-unit.
      const totalUnits = managedUnits.length;
      if (totalUnits === 0) return 0;
      const base = Math.round((amount / totalUnits) * 100) / 100;
      const sortedIds = managedUnits
        .map((u) => String(u.propertyId))
        .sort();
      if (String(propertyId) === sortedIds[sortedIds.length - 1]) {
        return Math.round((amount - base * (totalUnits - 1)) * 100) / 100;
      }
      return base;
    }

    case 'by_surface': {
      // E19: surface allocation must only consider MANAGED units (units
      // tied to a Property the landlord operates). The previous
      // denominator summed over ALL units in the building including the
      // owner-occupied / vacant / non-managed ones — so when a building
      // had any unmanaged unit, the managed tenants' share went DOWN
      // (denominator inflated), the building bill was under-collected,
      // and the missing amount silently disappeared from the rent.
      const totalSurface = managedUnits.reduce(
        (sum, u) => sum + (Number(u.surface) || 0),
        0
      );
      if (totalSurface === 0) return 0;
      // Carrier-remainder: every share except the last is rounded
      // independently; the last unit (lex-max propertyId among managed
      // units with surface > 0) absorbs the rounding remainder so the
      // sum bills exactly `amount`. Without this, three units of 1m²
      // each sharing 10€ each get 3.33€ and the building only collects
      // 9.99€ — landlord eats the 0.01€ every month.
      const myPropId = String(propertyId);
      const _orderedIds = managedUnits
        .filter((u) => (Number(u.surface) || 0) > 0 && u.propertyId)
        .map((u) => String(u.propertyId))
        .sort();
      if (_orderedIds.length === 0) return 0;
      const isLast = myPropId === _orderedIds[_orderedIds.length - 1];
      if (!isLast) {
        return (amount * (Number(unit.surface) || 0)) / totalSurface;
      }
      // Last unit gets `amount - sum(other rounded shares)`.
      let othersSum = 0;
      for (const id of _orderedIds) {
        if (id === myPropId) continue;
        const otherUnit = managedUnits.find(
          (u) => String(u.propertyId) === id
        );
        const share = (amount * (Number(otherUnit?.surface) || 0)) / totalSurface;
        othersSum += Math.round(share * 100) / 100;
      }
      return Math.round((amount - othersSum) * 100) / 100;
    }

    case 'fixed': {
      // Fixed allocation per unit. Negative values are misconfiguration
      // (a "negative fixed share") — log and clamp to 0 instead of silently
      // accepting them or letting them bubble into the rent total.
      const allocation = customAllocations?.find((a) => String(a.propertyId) === String(propertyId));
      const v = Number(allocation?.value);
      if (Number.isFinite(v) && v < 0) {
        logger.warn(
          `Fixed allocation has negative value (${v}) for property ${propertyId} ` +
            `in building ${building._id}; clamping to 0.`
        );
      }
      return Math.max(0, Number.isFinite(v) ? v : 0);
    }

    case 'custom_ratio': {
      // Custom ratio — normalize to sum, carrier-remainder for rounding.
      // Single-unit fallback: if NO ratios are configured but the building
      // has exactly one unit, that unit takes the full amount.
      const unitsWithProperty = building.units.filter((u) => u.propertyId);
      const totalRatio = customAllocations?.reduce((sum, a) => sum + (Number(a.value) || 0), 0) || 0;
      const allocation = customAllocations?.find((a) => String(a.propertyId) === String(propertyId));
      if (totalRatio === 0) {
        if (unitsWithProperty.length === 1) return amount;
        logger.warn(
          `custom_ratio allocation has no ratios set for building ${building._id} ` +
            `(${unitsWithProperty.length} units). Returning 0 share for property ${propertyId}.`
        );
        return 0;
      }
      if (!allocation) return 0;
      const av = Number(allocation.value) || 0;
      // Carrier-remainder: 7 units sharing 1€ at 1:1:1:1:1:1:1 each get
      // 0.142857... rounded to 0.14 → sum 0.98 (2 cents lost). Last
      // unit (lex-max propertyId among non-zero ratios) absorbs the
      // remainder so the sum bills exactly amount.
      const _ratioIds = (customAllocations || [])
        .filter((a) => Number(a?.value) > 0)
        .map((a) => String(a.propertyId))
        .sort();
      const myIdStr = String(propertyId);
      const isLast = _ratioIds.length > 0 && myIdStr === _ratioIds[_ratioIds.length - 1];
      if (!isLast) return (amount * av) / totalRatio;
      let othersSum = 0;
      for (const id of _ratioIds) {
        if (id === myIdStr) continue;
        const other = (customAllocations || []).find((a) => String(a.propertyId) === id);
        const ov = Number(other?.value) || 0;
        othersSum += Math.round(((amount * ov) / totalRatio) * 100) / 100;
      }
      return Math.round((amount - othersSum) * 100) / 100;
    }

    case 'custom_percentage': {
      // Custom percentage - value is already a percentage. Carrier-remainder
      // pattern fires ONLY when multiple carriers + their percentages sum
      // to exactly 100% (the "split" intent: 3 units at 33.33% must total
      // 99.99% absorbed by carry-correction). When the percentages sum to
      // less than 100% — including the single-carrier-at-35% case — each
      // carrier bills its own percent directly with no carry math.
      const allocation = customAllocations?.find((a) => String(a.propertyId) === String(propertyId));
      if (!allocation) return 0;
      const pct = Number(allocation.value) || 0;
      if (pct <= 0) return 0;
      const _pctIds = (customAllocations || [])
        .filter((a) => Number(a?.value) > 0)
        .map((a) => String(a.propertyId))
        .sort();
      const totalPct = (customAllocations || [])
        .reduce((s, a) => s + (Number(a?.value) || 0), 0);
      // Only apply carry-remainder when the allocations are intended to
      // sum to 100% (within rounding tolerance). Otherwise treat each
      // entry as an independent percentage of the expense.
      const isFullSplit = Math.abs(totalPct - 100) < 0.05;
      if (!isFullSplit) {
        return Math.round(((amount * pct) / 100) * 100) / 100;
      }
      const myIdStr = String(propertyId);
      const isLast = _pctIds.length > 0 && myIdStr === _pctIds[_pctIds.length - 1];
      if (!isLast) return (amount * pct) / 100;
      let othersSum = 0;
      for (const id of _pctIds) {
        if (id === myIdStr) continue;
        const other = (customAllocations || []).find((a) => String(a.propertyId) === id);
        const op = Number(other?.value) || 0;
        if (op <= 0) continue;
        othersSum += Math.round(((amount * op) / 100) * 100) / 100;
      }
      return Math.round((amount - othersSum) * 100) / 100;
    }

    case 'single_unit': {
      // Bill the entire expense to one specific unit. The chosen
      // propertyId lives in customAllocations[0].propertyId. The user
      // picked a single apartment from the dropdown; every other
      // property's share is 0.
      const target = (customAllocations || [])[0];
      if (!target?.propertyId) return 0;
      if (String(target.propertyId) !== String(propertyId)) return 0;
      return Math.round(amount * 100) / 100;
    }

    default:
      return 0;
  }
}

// Check if expense is active for the given term
export function isExpenseActiveForTerm(expense: CollectionTypes.BuildingExpense, term: number): boolean {
  // Non-recurring expenses MUST have an explicit startTerm — without one
  // they would otherwise be treated as "active forever" by the date-range
  // checks below, which is the opposite of the intended behavior. Reject
  // them so misconfigured one-shot expenses don't silently bill every
  // term until end of time.
  //
  // Wave-18 B1: compare at YYYYMM granularity, not exact YYYYMMDDHH. A
  // one-time expense saved at term 2026061500 (mid-June) was silently
  // dropped because June rents normalize to 2026060100 and the equality
  // check failed. Both are "June" — match the month.
  if (!(expense as any).isRecurring) {
    if (!expense.startTerm) return false;
    if (Math.floor(expense.startTerm / 10000) !== Math.floor(term / 10000)) {
      return false;
    }
    return true;
  }
  // Recurring: a falsy startTerm must be rejected, NOT treated as
  // active-since-epoch (the comment above documents this intent, but the
  // recurring branch previously skipped the lower-bound when startTerm was
  // falsy — so a legacy/seeded recurring expense with no startTerm billed
  // every tenant back to the beginning of time, invisible in the UI which
  // already guards `!startTerm`). Compare at YYYYMM granularity so a
  // mid-month startTerm (day != 01) still bills its own start month.
  if (!expense.startTerm) return false;
  const ymTerm = Math.floor(term / 10000);
  if (ymTerm < Math.floor(expense.startTerm / 10000)) return false;
  if (expense.endTerm && ymTerm > Math.floor(expense.endTerm / 10000)) {
    return false;
  }
  return true;
}

// The tenant-share % of a repair, resolved the ONE way every consumer must use
// (the writer _distributeRepairCharge, the eksoda reader computeOwnerEksodaByMonth,
// and the breakdown's repair-Αχρέωτα emission). owners → 0, an explicit finite
// tenantSharePercentage → that (clamped 0..100), else tenants → 100 / split → 0.
// Shared so the three never drift (a divergence here is a money bug).
export function repairTenantSharePercentage(repair: any): number {
  if (!repair) return 0;
  // chargeableTo is the semantic source of truth. tenantSharePercentage is
  // ONLY meaningful for 'split'. A 'tenants' repair means 100% to the tenant;
  // an 'owners' repair means 0%. These must NOT read the stored percentage:
  // RepairSchema defaults tenantSharePercentage to 0, and the form sends it
  // for 'split' only (undefined otherwise → Mongoose persists the 0 default).
  // Reading that 0 for a 'tenants' repair inverted the split (0% tenant → 100%
  // owner) — a real money bug found via seeding (a «κουζίνας» repair of 130€
  // billed to the owner). Gate on chargeableTo FIRST so the stored 0 can't win.
  if (repair.chargeableTo === 'tenants') return 100;
  if (repair.chargeableTo === 'owners') return 0;
  // 'split' (or any legacy/unknown value): honor the explicit stored %.
  if (
    typeof repair.tenantSharePercentage === 'number' &&
    Number.isFinite(repair.tenantSharePercentage)
  ) {
    return Math.max(0, Math.min(100, repair.tenantSharePercentage));
  }
  return 0;
}

// What a building line IS: the unit it is for and the expense (or repair) it comes from.
// A closed rent is never rewritten, so its lines are the only record of what the tenant
// was billed; with these on it that record survives a renamed building or expense.
function _lineIds(
  propertyId: unknown,
  source: { expenseId?: unknown; repairId?: unknown }
): { propertyId?: string; expenseId?: string; repairId?: string } {
  return {
    ...(propertyId ? { propertyId: String(propertyId) } : {}),
    ...(source?.repairId
      ? { repairId: String(source.repairId) }
      : source?.expenseId
        ? { expenseId: String(source.expenseId) }
        : {})
  };
}

// Is `term` the tenant's FIRST OPEN month — the month a carried share is billed on?
// The current month when the tenant has not paid it in full; otherwise the first month
// after it. `previousRent` is the rent of the month before `term` in this pricing run.
function _isFirstOpenMonth(
  term: number,
  previousRent: Rent | null,
  facts: LedgerFacts
): boolean {
  if (term < facts.currentTerm) return false;
  if (term === facts.currentTerm) return !facts.currentIsClosed;
  // A later month: only when no open month comes before it.
  if (!previousRent || typeof previousRent.term !== 'number') return true;
  if (previousRent.term < facts.currentTerm) return true;
  return previousRent.term === facts.currentTerm && facts.currentIsClosed;
}

// A row of a unit's `monthlyCharges` as `coverRows` asks about it (`held`: the
// tenant's own window for the unit contains the month), with the row itself.
type TenantShare = ShareRow & {
  row: any;
  amount: number;
  type: string;
  index: number;
  held: boolean;
};

// Every expense row of the tenant's units that passes `wanted`, with what the engine
// needs to bill it, and what `coverRows` needs besides: the expenses that exist today
// and the units that are the tenant's.
function _tenantShares(
  contract: Contract,
  wanted: (month: number) => boolean
): {
  shares: TenantShare[];
  liveExpenseIds: Set<string>;
  tenantUnits: Set<string>;
} {
  const shares: TenantShare[] = [];
  const liveExpenseIds = new Set<string>();
  const tenantUnits = new Set<string>();
  let index = 0;
  (contract.properties || []).forEach((property) => {
    if (!property.propertyId) return;
    const propertyId = String(property.propertyId);
    if (tenantUnits.has(propertyId)) return;
    tenantUnits.add(propertyId);
    const building = (contract.buildings || []).find((b) =>
      b.units.some((u) => String(u.propertyId) === propertyId)
    );
    const unit = building?.units.find(
      (u) => String(u.propertyId) === propertyId
    );
    if (!building || !unit) return;
    const typeOf = new Map<string, string>();
    ((building.expenses || []) as any[]).forEach((e) => {
      if (!e || !e._id) return;
      liveExpenseIds.add(String(e._id));
      if (e.type) typeOf.set(String(e._id), String(e.type));
    });
    const entryMoment = moment.utc(property.entryDate).startOf('day');
    const exitMoment = moment.utc(property.exitDate).endOf('day');
    ((unit.monthlyCharges || []) as any[]).forEach((row) => {
      if (!row || !row.expenseId || row.repairId) return;
      const month = Number(row.term);
      if (!Number.isInteger(month) || !wanted(month)) return;
      const amount = Math.round(Number(row.amount) * 100) / 100;
      if (!Number.isFinite(amount) || amount <= 0) return;
      const itsMonth = moment.utc(String(month), 'YYYYMMDDHH', true);
      shares.push({
        row,
        propertyId,
        expenseId: String(row.expenseId),
        month,
        marked: row.carry === true,
        description: row.description || 'Building charges',
        buildingName: String(building.name ?? ''),
        created: String(row._id ?? ''),
        amount,
        type: typeOf.get(String(row.expenseId)) || 'monthly_charge',
        index: index++,
        held:
          itsMonth.isValid() &&
          itsMonth.isBetween(entryMoment, exitMoment, 'months', '[]')
      });
    });
  });
  return { shares, liveExpenseIds, tenantUnits };
}

// The lines for the shares carried into `rent` (DEFERRED_DECISIONS D-10), and the
// DIFFERENCE lines of the shares a closed rent already holds (L1B).
//
// Nothing is billed here unless the lease is monthly, there is a stored ledger to read
// (`contract.ledgerFacts`) and `rent` is the tenant's first open month. Then, for the rows
// of EARLIER months of the tenant's units:
//
// THE LINES OF A CLOSED RENT THAT CARRY A MARK (`fromRow`: priced from a unit's row by the
// engine since 26/12/2026; `followsShare`: a difference line, below) stand for their key —
// unit, expense, month they are for — and are never matched by name or amount. For every
// key the closed rents hold in such lines, ONE line of «Σ the key's rows today − Σ those
// lines» is billed when it is at least half a cent away from 0, above or below 0: the
// DIFFERENCE line, `fromRow: true` and `followsShare: true` (carriedshares.ts
// isDifferenceLine). This function is the only writer of that mark. When that month closes,
// its line counts among the key's lines: the next change bills only the new difference.
// A key is NOT followed — no line, in either direction; the closed rent keeps what it
// billed — when its unit is off the lease or its building is not loaded, when the
// tenant's window for the unit does not hold the month (a correction of dates moves no
// money by itself), or when an unmarked line covers or may be for one of its rows (never
// twice).
// This function follows the ROWS: it cannot tell a changed bill from rows split again or
// cleared. A PAID MONTH KEEPS WHAT IT WAS BILLED FROM because the statement's save removes or
// rebuilds the rows of an expense and month that a closed rent holds in a marked line ONLY when
// it posts a different figure for that expense (0 included), as a bill's save or take-back does
// (buildingmanager.ts `_rowsKeptAsStored`); a different figure is re-split on the present
// weights and followed.
//
// EVERY OTHER LINE keeps the rule it always had: a share is carried in full when ALL of
// this holds:
//   · the row is marked `carry` (only the statement save marks rows, and only shares
//     that did not exist before — so no row from before the mark existed is ever billed
//     retroactively), comes from an expense, and has an amount;
//   · its month is EARLIER, inside the lease, and closed for the tenant;
//   · the tenant's own window for that unit contains that month — the tenant who was
//     there pays, whether or not they still hold the unit; one who moved in later never;
//   · its key is not held in marked lines (that key is billed by its difference only);
//   · no closed rent already holds it in an UNMARKED line: on its own month, or on a later
//     one. Which unmarked line stands for which row is decided in ONE place, for the
//     engine and for the screens alike: carriedshares.ts `coverRows`. EVERY earlier row of
//     the tenant's units goes into that question — not marked, or outside the tenant's
//     window (a unit's exit date recorded after its month was billed): such a row is never
//     carried, but it is what a line of its closed month was billed for, and left out that
//     line would be taken for another row's;
//   · no OLD line of a closed rent (one without ids, or of a deleted expense) may be
//     for it: when such a line reads like several rows, none of them is billed again.
// D3 (owner, 30/12/2026): the lines of ONE month-for and ONE expense type that this pricing
// would bill and that sum to less than half a cent are not billed (a share that only moved
// between two flats of the tenant; an expense deleted and created again with the same
// figure). Nothing of it is stored: it is decided again at every pricing.
// Lines come in the order their rows were created, so a share that arrives later goes
// after the ones already there; a key with no row left goes last.
function _carriedInto(
  contract: Contract,
  rent: Rent,
  previousRent: Rent | null
): NonNullable<Rent['buildingCharges']> {
  const facts = contract.ledgerFacts;
  if (
    !facts ||
    contract.frequency !== 'months' ||
    !contract.buildings?.length ||
    !_isFirstOpenMonth(rent.term, previousRent, facts)
  ) {
    return [];
  }
  const leaseBegins = Number(
    moment.utc(contract.begin).startOf('month').format('YYYYMMDDHH')
  );
  const { shares, liveExpenseIds, tenantUnits } = _tenantShares(
    contract,
    (month) => month < rent.term
  );
  const mayBeCarried = (s: TenantShare) =>
    s.marked &&
    s.held &&
    s.month >= leaseBegins &&
    facts.closedTerms.has(s.month);
  // the closed rents' lines that carry a mark, by key; the others go to `coverRows`
  const marked = facts.marked || new Set<HeldLine>();
  const legacyHeld = facts.held.filter((l) => !marked.has(l));
  const followed = heldByKey(facts.held.filter((l) => marked.has(l)));
  if (!followed.size && !shares.some(mayBeCarried)) return [];

  // not one an unmarked line of a closed rent holds — and not one an old line of a closed
  // rent MAY be for: where the ledger cannot tell, nothing is billed again
  const { covered, unsure } = coverRows(shares, legacyHeld, liveExpenseIds, {
    tenantUnits
  });
  const keyOf = (s: TenantShare) =>
    followKey({ propertyId: s.propertyId, expenseId: s.expenseId, month: s.month });
  type Out = Record<string, any> & {
    description: string;
    amount: number;
    type: string;
    forTerm: number;
    _order: string;
    _index: number;
  };
  const out: Out[] = [];
  shares
    .filter(
      (s) =>
        mayBeCarried(s) &&
        !covered.has(s) &&
        !unsure.has(s) &&
        !followed.has(keyOf(s))
    )
    .forEach((s) =>
      out.push({
        description: s.description,
        amount: s.amount,
        buildingName: s.buildingName,
        type: s.type,
        propertyId: s.propertyId,
        expenseId: s.expenseId,
        forTerm: s.month,
        fromRow: true,
        _order: s.created,
        _index: s.index
      })
    );
  // the unit is the tenant's and in a building of the contract
  const seenUnit = (propertyId: string) =>
    tenantUnits.has(propertyId) &&
    (contract.buildings || []).some((b) =>
      b.units.some((u) => String(u.propertyId) === propertyId)
    );
  // the tenant's window for the unit holds the month (as `_tenantShares` reads it)
  const windowHolds = (propertyId: string, month: number) => {
    const property = (contract.properties || []).find(
      (p) => String(p.propertyId) === propertyId
    );
    const itsMonth = moment.utc(String(month), 'YYYYMMDDHH', true);
    return (
      !!property &&
      itsMonth.isValid() &&
      itsMonth.isBetween(
        moment.utc(property.entryDate).startOf('day'),
        moment.utc(property.exitDate).endOf('day'),
        'months',
        '[]'
      )
    );
  };
  followed.forEach((held, key) => {
    const first = held.lines[0];
    if (first.month >= rent.term) return;
    if (!seenUnit(first.propertyId)) return;
    if (!windowHolds(first.propertyId, first.month)) return;
    const rows = shares.filter((s) => keyOf(s) === key);
    if (rows.some((s) => covered.has(s) || unsure.has(s))) return;
    const today = rows.reduce((n, s) => n + Math.round(s.amount * 100), 0);
    const d = (today - Math.round(held.amount * 100)) / 100;
    if (Math.abs(d) < 0.005) return;
    const like = rows[0] || null;
    out.push({
      description: like ? like.description : first.description,
      amount: d,
      buildingName: like ? like.buildingName : first.buildingName,
      // a key with no row left (a deleted expense among them) keeps the type its line had
      type: like ? like.type : facts.typeOf?.get(first) || 'monthly_charge',
      propertyId: first.propertyId,
      expenseId: first.expenseId,
      forTerm: first.month,
      fromRow: true,
      followsShare: true,
      _order: like ? like.created : `\uffff${key}`,
      _index: like ? like.index : Number.MAX_SAFE_INTEGER
    });
  });
  // D3: by month-for and expense type, in cents
  const groupOf = (l: Out) => `${l.forTerm}|${l.type}`;
  const sumOf = new Map<string, number>();
  out.forEach((l) =>
    sumOf.set(groupOf(l), (sumOf.get(groupOf(l)) || 0) + Math.round(l.amount * 100))
  );
  return out
    .filter((l) => Math.abs(sumOf.get(groupOf(l)) as number) >= 0.5)
    .sort((a, b) =>
      a._order < b._order ? -1 : a._order > b._order ? 1 : a._index - b._index
    )
    .map(({ _order, _index, ...line }) => line) as NonNullable<Rent['buildingCharges']>;
}

// The rows of THIS month that a closed rent of a LATER month already bills, as a line
// carried there. It happens to a month that is priced although it is over: one that
// the stored ledger does not have — the begin date was moved later (the month was
// dropped; the later rent, closed, kept the line) and then earlier again — or one that
// is missing from a damaged ledger. Billed from its row as well, the share was on two
// rents. Every other month finds nothing here.
//
// Only a MARKED row can be what a carried line was billed for — a line is carried for
// no other — so only marked rows are asked about; a row that is not marked is this
// month's own share, and the month that is built again bills it, as it always did.
// (The one exception: a row that the line names outright, unit and expense, whatever
// its mark says today.)
function _billedOnALaterRent(contract: Contract, rent: Rent): Set<unknown> {
  const facts = contract.ledgerFacts;
  const none = new Set<unknown>();
  if (!facts || contract.frequency !== 'months' || !contract.buildings?.length) {
    return none;
  }
  const later = facts.held.filter(
    (line) => line.month === rent.term && line.rentTerm !== rent.term
  );
  if (!later.length) return none;
  const { shares, liveExpenseIds, tenantUnits } = _tenantShares(
    contract,
    (month) => month === rent.term
  );
  const { covered, unsure } = coverRows(
    shares.filter((s) => s.marked),
    later,
    liveExpenseIds,
    { tenantUnits }
  );
  const namedOutright = (s: TenantShare) =>
    later.some(
      (line) =>
        line.propertyId === s.propertyId && line.expenseId === s.expenseId
    );
  return new Set(
    shares
      .filter((s) => covered.has(s) || unsure.has(s) || namedOutright(s))
      .map((s) => s.row)
  );
}

export default function taskBase(
  contract: Contract,
  rentDate: string,
  // Read only to tell whether this is the tenant's first open month (see
  // `_isFirstOpenMonth`); the carried balance is 5_balance's business.
  previousRent: Rent | null,
  settlements: Settlements | undefined,
  rent: Rent
): Rent {
  const currentMoment = moment.utc(rentDate, 'DD/MM/YYYY HH:mm');
  if (!currentMoment.isValid()) return rent;

  rent.term = Number(currentMoment.format('YYYYMMDDHH'));
  if (contract.frequency === 'months') {
    // NOTE: contract.ts uses startOf('month') so mid-month begin/end dates
    // produce a full-month rent (a tenant who moves in on the 20th is
    // billed the full month for that month). If proration is required,
    // change here to compute partial-month rent based on
    // day-of-month / daysInMonth — and apply the same scaling in
    // 2_amount.ts where preTaxAmount is computed.
    rent.term = Number(
      moment.utc(currentMoment).startOf('month').format('YYYYMMDDHH')
    );
  }
  if (contract.frequency === 'days') {
    rent.term = Number(
      moment.utc(currentMoment).startOf('day').format('YYYYMMDDHH')
    );
  }
  if (contract.frequency === 'hours') {
    rent.term = Number(
      moment.utc(currentMoment).startOf('hour').format('YYYYMMDDHH')
    );
  }
  rent.month = currentMoment.month() + 1;
  rent.year = currentMoment.year();

  const properties = contract.properties || [];

  properties
    .filter((property) => {
      const entryMoment = moment.utc(property.entryDate).startOf('day');
      const exitMoment = moment.utc(property.exitDate).endOf('day');

      return currentMoment.isBetween(
        entryMoment,
        exitMoment,
        contract.frequency as moment.unitOfTime.StartOf,
        '[]'
      );
    })
    .forEach(function (property) {
      if (property.property) {
        const name = property.property.name || '';
        const preTaxAmount = Math.round((Number(property.rent) || 0) * 100) / 100;
        const expenses = property.expenses || [];

        rent.preTaxAmounts.push({
          description: name,
          amount: preTaxAmount
        });

        if (expenses.length) {
          rent.charges.push(
            ...expenses
              .filter(({ beginDate, endDate }) => {
                const expenseBegin = moment.utc(beginDate, 'DD/MM/YYYY').startOf(
                  'day'
                );
                const expenseEnd = moment.utc(endDate, 'DD/MM/YYYY').endOf('day');

                return currentMoment.isBetween(
                  expenseBegin,
                  expenseEnd,
                  contract.frequency as moment.unitOfTime.StartOf,
                  '[]'
                );
              })
              .map(({ title, amount }) => ({
                description: title,
                amount: Math.round((Number(amount) || 0) * 100) / 100
              }))
          );
        }

      }
    });

  // Always initialize buildingCharges
  rent.buildingCharges = [];

  if (contract.buildings && contract.buildings.length > 0) {
    const billedOnALaterRent = _billedOnALaterRent(contract, rent);
    properties
      .filter((property) => {
        const entryMoment = moment.utc(property.entryDate).startOf('day');
        const exitMoment = moment.utc(property.exitDate).endOf('day');

        return currentMoment.isBetween(
          entryMoment,
          exitMoment,
          contract.frequency as moment.unitOfTime.StartOf,
          '[]'
        );
      })
      .forEach((property) => {
        if (!property.propertyId) return;

        // Find building for this property
        const building = contract.buildings!.find((b) =>
          b.units.some((u) => String(u.propertyId) === String(property.propertyId))
        );

        if (!building) return;

        // Process monthly charges for this unit (overrides recurring expenses)
        const unit = building.units.find((u) => String(u.propertyId) === String(property.propertyId));
        const monthlyChargeExpenseIds = new Set<string>();
        if (unit) {
          // Look up the SOURCE expense's real type by id so a persisted
          // (e.g. VARIABLE-statement) charge carries the SAME type as its
          // live-computed sibling below (line ~1112 uses expense.type). Without
          // this, a κυμαινόμενο electricity_common expense was stamped the
          // generic 'monthly_charge' → labeled «Λοιπά» on the payment surface
          // while the fixed one showed «Ηλεκτρισμός» — same expense type, two
          // category labels (the category-consistency bug the user hit).
          const _expenseTypeById = new Map<string, string>();
          for (const e of building.expenses || []) {
            if (e && e._id && e.type) {
              _expenseTypeById.set(String(e._id), String(e.type));
            }
          }
          unit.monthlyCharges
            .filter((charge) => charge.term === rent.term)
            .forEach((charge) => {
              if (charge.expenseId) monthlyChargeExpenseIds.add(String(charge.expenseId));
              // …a share that a later, closed rent already bills is not billed here too
              // (and its expense is not billed live in its place: it is noted above)
              if (billedOnALaterRent.has(charge)) return;
              // Repair-distributed charges have repairId set (see
              // buildingmanager._distributeRepairCharge). Tag them as
              // type='repair' so they reach the dashboard pie's repair
              // color and the auto-spread 'repairs' allocation bucket.
              // Without this, the whole `repairs` chain
              // (rentmanager._computeOwedByCategory.repairs and
              // dashboardmanager pie's repair color) is dead code.
              const _isRepair = !!(charge as { repairId?: unknown }).repairId;
              // Non-repair: prefer the source expense's real type (resolved by
              // expenseId); fall back to 'monthly_charge' only when the charge
              // carries no resolvable expense (legacy/orphan rows).
              const _resolvedType = charge.expenseId
                ? _expenseTypeById.get(String(charge.expenseId))
                : undefined;
              const _ids = _lineIds(property.propertyId, charge);
              rent.buildingCharges!.push({
                description: charge.description || 'Building charges',
                amount: charge.amount,
                buildingName: building.name,
                type: _isRepair
                  ? 'repair'
                  : _resolvedType || 'monthly_charge',
                ..._ids,
                // Priced from the unit's stored row of an expense: the line stands for
                // (unit, expense, month) exactly. Nothing reads this yet (L1B-1).
                ...(!_isRepair && _ids.propertyId && _ids.expenseId
                  ? { fromRow: true }
                  : {})
              });
            });
        }

        // Process recurring building expenses (skip those overridden by monthly charges)
        building.expenses
          .filter((expense) =>
            isExpenseActiveForTerm(expense, rent.term) &&
            !monthlyChargeExpenseIds.has(String(expense._id))
          )
          .forEach((expense) => {
            const share = computeBuildingChargeForProperty(
              building,
              String(property.propertyId),
              expense,
              rent.term
            );

            if (share > 0) {
              rent.buildingCharges!.push({
                description: expense.name,
                amount: share,
                buildingName: building.name,
                type: expense.type,
                ..._lineIds(property.propertyId, { expenseId: expense._id })
              });
            }
          });

      });

    // SHARES CARRIED INTO THIS MONTH. When this is the tenant's first open month, the
    // shares marked `carry` whose own month is closed for the tenant, and which no
    // closed rent holds yet, are billed here — after every line of the month itself,
    // each saying which month it is for. See `_carriedInto`.
    _carriedInto(contract, rent, previousRent).forEach((line) =>
      rent.buildingCharges!.push(line)
    );
  }

  if (settlements) {
    rent.description = settlements.description || '';
  }
  return rent;
}
