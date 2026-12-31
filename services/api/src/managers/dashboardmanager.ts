import { BuildingProjection, Collections, logger, OwnerStatement } from '@microrealestate/common';
import type { ServiceRequest, ServiceResponse } from '@microrealestate/types';
import moment from 'moment';
import { _isSettledByCarryForward } from './frontdata.js';
import { buildingLineOf } from './chargecarry.js';
import {
  computeOwnerEksodaByMonth,
  computeVariableEstimate
} from './buildingmanager.js';
import type { VariableEstimate } from './buildingmanager.js';
import { orgNow, orgTerm } from '../utils/orgclock.js';
import { owedByMonth } from './owedbymonth.js';
import { _twinOf, incomeParts } from './incomeparts.js';
import type { RowIncomeParts } from './incomeparts.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Req = ServiceRequest<any, any, any>;
type Res = ServiceResponse;
type AnyRecord = Record<string, any>;

// Rows that tie on the figure a list is ordered by keep one order, not the one the database
// returned them in: the row's name, then its id as text. Plain comparison, not the locale's.
function _byText(a: unknown, b: unknown): number {
  const x = a == null ? '' : String(a);
  const y = b == null ? '' : String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

// Avoid floating-point drift on aggregated sums (e.g. 6624.399999999999).
// Round every aggregate result before returning to API consumers.
function _round(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * Wave-26 round-3r: per-bucket paid amount for the dashboard pie chart.
 *
 * Pre-condition: every payment carries an explicit `allocation[]`.
 * rentmanager.ts auto-spreads on save when the user didn't pick a mode,
 * and the round-3r migration script backfills legacy payments. So this
 * function is a straight aggregator: read each payment's allocation,
 * map rent-pipeline categories onto the dashboard's display buckets,
 * sum.
 *
 * Mapping rent-pipeline category -> dashboard bucket:
 *   'rent'              -> 'rent'                  (single bucket)
 *   'expenses'          -> 'charges' + 'building:<non-repair-type>'
 *                          (prorated by owed amount within those keys)
 *   'repairs'           -> 'building:<repair-type>'
 *                          (prorated within repair-typed buildings)
 *   'vat'/'previousBalance'/'extracharge' -> not visualised (skipped)
 *
 * Bucket space (matches pie segment `type`):
 *   - 'rent'                  (rent.total.preTaxAmount)
 *   - 'charges'               (per-property extra charges, sum)
 *   - 'building:<type>'       (each entry of buildingChargesByType)
 */
export function _computePaidByBucket(rent: AnyRecord): AnyRecord {
  const buckets: AnyRecord = {};
  const charges = (rent.charges || []).reduce(
    (s: number, c: AnyRecord) => s + (Number(c.amount) || 0),
    0
  );
  const buildingByType: AnyRecord = {};
  (rent.buildingCharges || []).forEach((c: AnyRecord) => {
    const t = c.type || 'other';
    buildingByType[t] = (buildingByType[t] || 0) + (Number(c.amount) || 0);
  });

  const _add = (bucket: string, amount: number) => {
    if (amount <= 0) return;
    buckets[bucket] = (buckets[bucket] || 0) + amount;
  };

  // Prorate `amount` across `keys` weighted by `weights[key]`. Skips
  // zero-weight keys. Pure proportional split, no spillover — caller
  // guarantees keys is non-empty and total weight > 0.
  const _prorate = (
    amount: number,
    keys: string[],
    weights: AnyRecord
  ) => {
    const total = keys.reduce(
      (s, k) => s + Math.max(0, Number(weights[k]) || 0),
      0
    );
    if (total <= 0) return;
    keys.forEach((k) => {
      const w = Math.max(0, Number(weights[k]) || 0);
      if (w <= 0) return;
      _add(k, (amount * w) / total);
    });
  };

  (rent.payments || []).forEach((p: AnyRecord) => {
    const allocation = Array.isArray(p?.allocation) ? p.allocation : [];
    allocation.forEach((a: AnyRecord) => {
      const cat = String(a?.category || '');
      const lineKey = a?.lineKey ? String(a.lineKey) : '';
      const amt = Number(a?.amount) || 0;
      if (amt <= 0) return;

      // B1 fast-path: payments with explicit lineKey are attributed to
      // the exact source line. No prorate needed — the dialog (or
      // caller) already decided which line to pay.
      if (lineKey) {
        if (cat === 'rent' || cat === 'previousBalance' ||
            cat === 'vat' || cat === 'extracharge') {
          if (cat === 'rent') _add('rent', amt);
          // vat/previousBalance/extracharge: not on the pie (line 113
          // comment). Drop them silently as before.
          return;
        }
        if (cat === 'propertyCharge') {
          // lineKey is 'charges:<idx>' — pay one specific property
          // charge. Aggregate into the same 'charges' bucket the pie
          // already renders (no per-property fan-out needed since the
          // dashboard's per-tenant charges field is a single number).
          _add('charges', amt);
          return;
        }
        if (cat === 'buildingCharge' || cat === 'repair') {
          // lineKey is 'building:<idx>' — or, for a share carried in from an
          // earlier month, 'building:<propertyId>:<expenseId>:<YYMM>'. Resolve
          // back to the type by looking up the underlying buildingCharges entry.
          const entry = buildingLineOf(rent, lineKey);
          const type = entry?.type || (cat === 'repair' ? 'repair' : 'other');
          _add(`building:${type}`, amt);
          return;
        }
      }

      // Legacy fallback: payments without lineKey use the pre-B1
      // prorate-by-owed reconstruction.
      if (cat === 'rent') {
        _add('rent', amt);
        return;
      }
      if (cat === 'expenses') {
        // Spread across per-property charges + non-repair buildings,
        // weighted by their owed amount. Single-key cases collapse to
        // the obvious answer.
        const weights: AnyRecord = { charges };
        Object.keys(buildingByType)
          .filter((t) => t !== 'repair')
          .forEach((t) => {
            weights[`building:${t}`] = buildingByType[t];
          });
        _prorate(amt, Object.keys(weights), weights);
        return;
      }
      if (cat === 'repairs') {
        const repairKeys = Object.keys(buildingByType)
          .filter((t) => t === 'repair')
          .map((t) => `building:${t}`);
        const weights: AnyRecord = {};
        repairKeys.forEach((k) => {
          const t = k.slice('building:'.length);
          weights[k] = buildingByType[t] || 0;
        });
        _prorate(amt, repairKeys, weights);
        return;
      }
      // vat / previousBalance / extracharge: not on the pie.
    });
  });

  Object.keys(buckets).forEach((k) => {
    buckets[k] = _round(buckets[k]);
  });
  return buckets;
}

// --------------------------------------------------------------------------
// Pure dashboard computations (M3 test-integrity).
//
// These were inlined inside `all()`; the dashboard.test.js suite re-implemented
// each as a hand-copied "mirror" because there was nothing to import. Those
// mirrors silently DRIFTED from production (the mirror's revenue total lacked
// the M6 VAT/allocation exclusion; its notPaid kept the pre-Wave-26 signed
// value; its top-unpaid lacked the carry-forward settle check) so the suite was
// green while asserting a contract the API no longer ships. Extracted verbatim
// and exported so the test imports the SAME code the handler runs — a future
// drift now fails the build, not just the (deleted) mirror.
// --------------------------------------------------------------------------

// Active = has ≥1 property AND (terminationDate||endDate) is a valid date that
// is not before `now` (both UTC). See the T2.1 note in `all()`.
export function _computeActiveTenants(
  allTenants: AnyRecord[],
  now: moment.Moment
): AnyRecord[] {
  return allTenants.reduce((acc: AnyRecord[], tenant: AnyRecord) => {
    if (!tenant.properties?.length) return acc;
    const endValue = tenant.terminationDate || tenant.endDate;
    if (!endValue) return acc;
    const endMoment = moment.utc(endValue);
    if (!endMoment.isValid()) return acc;
    if (endMoment.isSameOrAfter(now, 'day')) {
      acc.push(tenant);
    }
    return acc;
  }, []);
}

// Occupancy excludes owner_occupied + parking units from both numerator and
// denominator. Returns 0 when no rentable property exists.
export function _computeOccupancyRate(
  activeTenants: AnyRecord[],
  propertyCount: number,
  buildings: AnyRecord[],
  now?: moment.Moment
): number {
  // An ACTIVE tenant outranks the stored owner_occupied/parking flag (Finding
  // B): when an owner moved out and a tenant was linked, the unit keeps its
  // owner_occupied flag (the money layer owns it; a scalar can't be per-term),
  // but for occupancy it is genuinely rented — so it must count as rentable AND
  // rented, not be excluded. Build the active-tenant propertyId set first, then
  // exclude a flagged unit ONLY when it has no active tenant.
  //
  // Step-7 r2: a FUTURE-START lease (beginDate after now) is NOT occupying yet,
  // so it must not make the property count as rented (nor un-exclude an
  // owner_occupied/parking unit). activeTenants is already end-windowed by
  // _computeActiveTenants; add the begin-window here (occupancy-rate-local, so
  // the headline tenant count that also uses activeTenants is untouched). When
  // `now` is omitted (legacy callers/tests) the begin-window is skipped.
  const activeRentedPropertyIds = new Set<string>();
  for (const tenant of activeTenants) {
    if (now && tenant.beginDate) {
      const begin = moment.utc(tenant.beginDate);
      if (begin.isValid() && begin.isAfter(now, 'month')) continue;
    }
    for (const { propertyId } of (tenant.properties || []) as AnyRecord[]) {
      if (propertyId) activeRentedPropertyIds.add(String(propertyId));
    }
  }
  const nonRentablePropertyIds = new Set<string>();
  for (const building of buildings) {
    for (const unit of building.units || []) {
      if (
        unit.propertyId &&
        (unit.occupancyType === 'owner_occupied' ||
          unit.occupancyType === 'parking') &&
        !activeRentedPropertyIds.has(String(unit.propertyId))
      ) {
        nonRentablePropertyIds.add(String(unit.propertyId));
      }
    }
  }
  const rentablePropertyCount = propertyCount - nonRentablePropertyIds.size;
  if (rentablePropertyCount <= 0) return 0;
  const countPropertyRented = activeTenants.reduce(
    (acc: Set<string>, { properties = [] }: AnyRecord) => {
      properties.forEach(({ propertyId }: AnyRecord) => {
        if (!nonRentablePropertyIds.has(String(propertyId))) {
          acc.add(propertyId);
        }
      });
      return acc;
    },
    new Set<string>()
  ).size;
  return countPropertyRented / rentablePropertyCount;
}

type Remainder = { income: number; passThrough: number };

// What a payment's allocation pays that is not rent income; `previousBalance` is
// rent of earlier months, except what it pays of their extra charges and VAT.
const NON_REVENUE = new Set(['vat', 'extracharge', 'deposit']);
const PASS_THROUGH = new Set(['vat', 'extracharge']);
const PARTS = ['income', 'passThrough'] as const;

// A stored amount is a figure when it is a finite number, or text holding one.
function _figure(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function _sumOfAmounts(list: unknown): number {
  return Array.isArray(list)
    ? list.reduce((s: number, x: AnyRecord) => s + (Number(x?.amount) || 0), 0)
    : 0;
}

// A month's own bill (its total without what it carried in) in two parts: the pass-through
// part is its billed VAT and extra charges, read as rentmanager's _computeOwedLines reads
// them (`total.vat`, which already holds the VAT of an extra charge, else Σ vats[]; Σ debts[]);
// the income part is the rest (rent, charges, building charges, less discounts).
function _billOf(rent: AnyRecord): Remainder {
  const grandTotal = _figure(rent?.total?.grandTotal);
  if (grandTotal === null) return { income: 0, passThrough: 0 };
  const own = _round(grandTotal - (Number(rent.total.balance) || 0));
  if (own <= 0) return { income: 0, passThrough: 0 };
  const vat = Number(rent.total.vat) || _sumOfAmounts(rent.vats);
  const passThrough = _round(
    Math.min(own, Math.max(0, vat) + Math.max(0, _sumOfAmounts(rent.debts)))
  );
  return { income: _round(own - passThrough), passThrough };
}

// Takes `amount` from what the earlier months still owe: oldest month first, and inside a
// month its income part before its pass-through part, the order the server's own allocation
// pays a month's lines in (rentmanager _computeOwedLines: VAT and extra charge come last).
// Returns how much of it fell on pass-through parts.
function _settleOldestFirst(owed: Remainder[], amount: number): number {
  let left = _round(Math.max(0, amount));
  let onPassThrough = 0;
  for (const month of owed) {
    for (const part of PARTS) {
      const taken = Math.min(left, month[part]);
      month[part] = _round(month[part] - taken);
      left = _round(left - taken);
      if (part === 'passThrough') onPassThrough = _round(onPassThrough + taken);
    }
  }
  return onPassThrough;
}

// The ledger's rows in month order; a row without a term leaves the order they are stored in.
function _inMonthOrder(rows: AnyRecord[]): AnyRecord[] {
  const withTerm = rows.map((row) => ({ row, term: _figure(row.term) }));
  if (withTerm.some((r) => r.term === null)) return rows;
  return withTerm
    .sort((a, b) => (a.term as number) - (b.term as number))
    .map((r) => r.row);
}

// One tenant's income of the year, walking the whole ledger (see _computeTotalYearRevenues).
function _tenantYearIncome(
  rents: unknown,
  beginOfTheYear: moment.Moment,
  endOfTheYear: moment.Moment,
  nowTerm: number
): number {
  // a month holding a credit line is read as its twin (incomeparts.ts): the excess a payment of
  // the first day of its term, which pays the month's lines as any payment does
  const rows = _twinOf(
    _inMonthOrder(
      (Array.isArray(rents) ? rents : []).filter(
        (rent: unknown) => rent && typeof rent === 'object'
      )
    )
  ).rows as AnyRecord[];
  // What of each payment paid κοινόχρηστα (building charges): they pass through, they are not income.
  const passThrough = incomeParts(rows, nowTerm);
  let sumPayments = 0;
  // What the earlier months still owe, oldest first.
  let owed: Remainder[] = [];
  rows.forEach((rent: AnyRecord, index: number) => {
    const bill = _billOf(rent);
    let paidOnIncome = 0;
    let paidOnPassThrough = 0;
    (Array.isArray(rent.payments) ? rent.payments : []).forEach(
      (payment: AnyRecord, paymentIndex: number) => {
        if (!payment) return;
        const amount = Number(payment.amount) || 0;
        const onBuildingCharges = passThrough[index].payments[paymentIndex] || 0;
        const lines: AnyRecord[] = Array.isArray(payment.allocation)
          ? payment.allocation
          : [];
        const allocated = (matches: (category: string) => boolean): number =>
          lines.reduce(
            (s: number, a: AnyRecord) =>
              matches(String(a?.category || ''))
                ? s + (Number(a?.amount) || 0)
                : s,
            0
          );
        let onPassThrough = 0;
        if (lines.length) {
          onPassThrough = _settleOldestFirst(
            owed,
            allocated((category) => category === 'previousBalance')
          );
          paidOnPassThrough += allocated((category) =>
            PASS_THROUGH.has(category)
          );
          paidOnIncome += allocated(
            (category) =>
              category !== 'previousBalance' && !NON_REVENUE.has(category)
          );
        }
        if (!payment.date || amount === 0) return;
        const paymentMoment = moment.utc(payment.date, 'DD/MM/YYYY');
        if (
          !paymentMoment.isBetween(beginOfTheYear, endOfTheYear, 'day', '[]')
        ) {
          return;
        }
        sumPayments = lines.length
          ? sumPayments +
            Math.max(
              0,
              amount -
                allocated((category) => NON_REVENUE.has(category)) -
                onPassThrough -
                onBuildingCharges
            )
          : sumPayments + amount - onBuildingCharges;
      }
    );
    // What is left of this month's own bill joins the list; the list is then brought down to
    // the debt the ledger really carries into the next month (a payment without allocation,
    // or a credit, has settled the rest). Without a carried balance there is nothing to read.
    owed.push({
      income: Math.max(0, _round(bill.income - paidOnIncome)),
      passThrough: Math.max(0, _round(bill.passThrough - paidOnPassThrough))
    });
    const carriedIn = _figure(rows[index + 1]?.total?.balance);
    if (carriedIn !== null) {
      const held = owed.reduce((s, m) => s + m.income + m.passThrough, 0);
      _settleOldestFirst(owed, held - Math.max(0, carriedIn));
    }
    owed = owed.filter((m) => m.income > 0 || m.passThrough > 0);
  });
  return sumPayments;
}

// Headline revenue KPI: the money received in the year (payments dated within it) that is
// rent/charge income. VAT, extra charges and deposits are pass-through, not revenue, and so is
// what pays κοινόχρηστα (incomeparts.ts, which says what of a payment that is); an
// un-allocated legacy payment counts in full except for that (it is rent cash).
// The part of a payment that pays earlier months (`previousBalance`) is rent received too,
// except what it pays of an earlier month's extra charge or VAT. For that each tenant's
// ledger is walked in month order; `rents` must be the WHOLE ledger, of every year, since a
// debt carried in can be of any age. The earlier months' unpaid remainders are kept as an
// income part and a pass-through part; the `previousBalance` part of a payment settles them
// oldest month first, the income part before the pass-through part inside a month, and the
// share that lands on pass-through is not counted. At the end of each month what is left of
// its bill joins the list, and the list is brought down to the debt the next row carries.
// Without any extra charge or VAT in the ledger the result is the sum of the year's payments
// less their vat/extracharge/deposit allocations. Because the whole ledger is read, a payment
// received this year on a month older than last year's is counted too (the handler used to
// load two years of rows only and left it out).
export function _computeTotalYearRevenues(
  allTenants: AnyRecord[],
  beginOfTheYear: moment.Moment,
  endOfTheYear: moment.Moment,
  nowTerm: number = Number.POSITIVE_INFINITY
): number {
  if (!(allTenants.length > 0)) return 0;
  const total = allTenants.reduce(
    (runningTotal: number, tenant: AnyRecord) =>
      runningTotal +
      _tenantYearIncome(tenant?.rents, beginOfTheYear, endOfTheYear, nowTerm),
    0
  );
  return _round(total);
}

// "Top 5 unpaid" tile: current-month remaining-owed as a POSITIVE amount,
// excluding tenants whose month is settled by a future-month overpayment
// (mirrors /rents' carry-forward status), biggest debtor first.
export function _computeTopUnpaid(
  activeTenants: AnyRecord[],
  beginOfTheMonth: moment.Moment,
  endOfTheMonth: moment.Moment
): AnyRecord[] {
  return activeTenants
    .reduce((acc: AnyRecord[], tenant: AnyRecord) => {
      const currentRent = (tenant.rents || []).find((rent: AnyRecord) => {
        const termMoment = rent.term && moment.utc(rent.term, 'YYYYMMDDHH');
        return (
          termMoment &&
          termMoment.isBetween(beginOfTheMonth, endOfTheMonth, 'day', '[]')
        );
      });
      if (currentRent) {
        const remaining = _round(
          Math.max(
            0,
            (currentRent.total?.grandTotal || 0) -
              (currentRent.total?.payment || 0)
          )
        );
        const settledByCarry = _isSettledByCarryForward(
          Number(currentRent.term),
          tenant.rents || []
        );
        if (remaining > 0.005 && !settledByCarry) {
          acc.push({
            tenant: { _id: tenant._id, name: _tenantName(tenant) },
            balance: remaining
          });
        }
      }
      return acc;
    }, [])
    .sort(
      (t1: AnyRecord, t2: AnyRecord) =>
        t2.balance - t1.balance ||
        _byText(t1.tenant.name, t2.tenant.name) ||
        _byText(t1.tenant._id, t2.tenant._id)
    )
    .slice(0, 5);
}

// What is left today of the lines of a bill that are the owner's income: every kind of line but
// the building's (incomeparts.ts `left`), euros.
const BUILDING_LINES = new Set(['buildingCharge', 'repair']);
function _incomeLeftOf(left: RowIncomeParts['left']): number {
  return Object.entries(left).reduce(
    (sum, [kind, amount]) => (BUILDING_LINES.has(kind) ? sum : sum + amount),
    0
  );
}

// Per-month revenue series (the YearFigures chart + pie). paid/notPaid per
// month, notPaid being the unsigned shortfall on THIS month's bill only (carry
// stripped + clamped ≥0 so a credit can't inflate it). Plus per-tenant lines
// and per-bucket paid for the tooltips.
// The year chart's bars read incomeBilled / incomeSettled / incomeLeft instead: how much of THAT
// month's own rent is paid by now, whenever the money came, the oldest unpaid month first
// (incomeParts, as «Ενοίκια», the building's bar and the overview count what is owed). paid / notPaid
// stay the money RECORDED on the month against the month's bill: the month card and its pie read
// them. incomePaid / incomeNotPaid stay for a client that does not know the new fields.
export function _computeRevenues(
  allTenants: AnyRecord[],
  beginOfTheYear: moment.Moment,
  endOfTheYear: moment.Moment,
  now: moment.Moment
): AnyRecord[] {
  const nowTerm = Number(moment.utc(now).startOf('month').format('YYYYMMDDHH'));
  const emptyRevenues = moment
    .months()
    .reduce((acc: AnyRecord, _month: string, index: number) => {
      const key = moment
        .utc(`${index + 1}/${now.year()}`, 'MM/YYYY')
        .format('MMYYYY');
      acc[key] = {
        month: key,
        paid: 0,
        notPaid: 0,
        incomePaid: 0,
        incomeNotPaid: 0,
        incomeBilled: 0,
        incomeSettled: 0,
        incomeLeft: 0,
        baseRent: 0,
        charges: 0,
        buildingCharges: 0,
        buildingChargesByType: {},
        tenants: []
      };
      return acc;
    }, {});

  return Object.entries(
    allTenants.reduce((acc: AnyRecord, tenant: AnyRecord) => {
      const tenantName = _tenantName(tenant);
      // what of a month's bill and of its money is κοινόχρηστα (incomeparts.ts): the bars of the
      // year are income; the rest of this answer stays what the tenant is billed and pays
      const passThroughOf = new Map<number, RowIncomeParts>();
      // a month holding a credit line is read as the main branch reads its twin (incomeparts.ts):
      // the bars' income figures are the main branch's on the twin's rows, with the twin's parts
      for (const p of incomeParts(_twinOf(tenant.ledger ?? tenant.rents).rows, nowTerm)) {
        if (p.term !== null && !passThroughOf.has(p.term)) passThroughOf.set(p.term, p);
      }
      const { rows: twins, excess: handedBackOf } = _twinOf(tenant.rents || []);
      (tenant.rents || []).forEach((rent: AnyRecord, rentIndex: number) => {
        const termMoment = moment.utc(rent.term, 'YYYYMMDDHH');
        if (
          !termMoment.isBetween(beginOfTheYear, endOfTheYear, 'day', '[]')
        ) {
          return;
        }
        const key = termMoment.format('MMYYYY');

        // the month card's building lines and buckets are its TWIN's (incomeparts.ts, as the bars
        // read it, L1B-CARD): the credit taken off the month's expense lines, its excess a payment
        // naming the month's own lines. A month without a credit line is its own twin. Its money
        // (`paid`, `due`, `notPaid`) stays the money recorded on the stored row.
        const src = (twins[rentIndex] as AnyRecord) || rent;
        const tenantBaseRent = rent.total?.preTaxAmount || 0;
        const tenantCharges = (rent.charges || []).reduce(
          (sum: number, c: AnyRecord) => sum + (c.amount || 0),
          0
        );
        const tenantBuildingCharges = (src.buildingCharges || []).reduce(
          (sum: number, c: AnyRecord) => sum + (c.amount || 0),
          0
        );
        const tenantBuildingByType: AnyRecord = {};
        (src.buildingCharges || []).forEach((c: AnyRecord) => {
          const t = c.type || 'other';
          tenantBuildingByType[t] =
            (tenantBuildingByType[t] || 0) + (c.amount || 0);
        });
        // Clamp grandTotal at zero. After overpayment carry-forward, a
        // tenant's grandTotal in a future month can be negative (the
        // surplus credit reduces what they owe). Without clamping, that
        // negative number flows into the dashboard "due" aggregates and
        // skews them downward — months with credits look like they have
        // less collectible than they do.
        const tenantDue = Math.max(0, rent.total?.grandTotal || 0);
        const tenantPaid = rent.total?.payment || 0;

        if (!acc[key]) {
          acc[key] = {
            month: key,
            paid: 0,
            notPaid: 0,
            incomePaid: 0,
            incomeNotPaid: 0,
            incomeBilled: 0,
            incomeSettled: 0,
            incomeLeft: 0,
            baseRent: 0,
            charges: 0,
            buildingCharges: 0,
            buildingChargesByType: {},
            tenants: []
          };
        }

        acc[key].paid += tenantPaid;
        const rowParts = passThroughOf.get(Number(rent.term));
        const twin = twins[rentIndex] as AnyRecord;
        const incomePaid = (twin?.total?.payment || 0) - (rowParts?.cashPassThrough ?? 0);
        // the excess handed back on this month (incomeparts.ts): a payment on its twin, so the month
        // is shown as the main branch shows that twin; absent when there is none
        if (handedBackOf[rentIndex] > 0)
          acc[key].handedBack = (acc[key].handedBack || 0) + handedBackOf[rentIndex] / 100;
        // Wave-14 F5: notPaid is the unsigned shortfall on THIS MONTH'S bill
        // only — exclude balance carry-forward so summing the column doesn't
        // double-count prior months. The internal cumulative ledger
        // (rent.total.balance) is unchanged; only this aggregator output
        // is per-month.
        // Round-1 audit M5: a NEGATIVE balance is a carry-in CREDIT from a
        // prior overpayment, not additional due-this-month. The old
        // `tenantDue - tenantBalance` ADDED the credit's magnitude to this
        // month's due (a 1000 bill with a -200 credit became monthDue 1200),
        // surfacing phantom notPaid for a month the credit already settled.
        // Clamp the carry-in at 0 so a credit can't inflate this month's
        // shortfall. (Step-7: do NOT use _isSettledByCarryForward here — it
        // also returns true for a PAST month settled by a LATER catch-up
        // payment, which would wrongly hide a month whose own rent was never
        // collected that month and break billed = paid + notPaid.)
        const tenantBalance = rent.total?.balance || 0;
        const tenantMonthDue = tenantDue - Math.max(0, tenantBalance);
        acc[key].notPaid +=
          tenantPaid < tenantMonthDue ? tenantMonthDue - tenantPaid : 0;
        // the month's bill after the credit carried into it, split by line order: what its
        // building lines still ask is pass-through, the rest of the same figure is rent
        const incomeMonthDue =
          Math.max(0, twin?.total?.grandTotal || 0) -
          Math.max(0, twin?.total?.balance || 0) -
          (rowParts?.duePassThrough ?? 0);
        acc[key].incomePaid += incomePaid;
        acc[key].incomeNotPaid +=
          incomePaid < incomeMonthDue ? incomeMonthDue - incomePaid : 0;
        // how much of this month's own rent is paid by now: its bill without the building lines,
        // and what is left of the other lines once every payment of the ledger is attributed
        const incomeBilled = _round(
          (rowParts?.bill ?? 0) - (rowParts?.billedPassThrough ?? 0)
        );
        const incomeLeft = _round(rowParts ? _incomeLeftOf(rowParts.left) : 0);
        const incomeSettled = _round(incomeBilled - incomeLeft);
        acc[key].incomeBilled += incomeBilled;
        acc[key].incomeSettled += incomeSettled;
        acc[key].incomeLeft += incomeLeft;
        acc[key].baseRent += tenantBaseRent;
        acc[key].charges += tenantCharges;
        acc[key].buildingCharges += tenantBuildingCharges;
        Object.entries(tenantBuildingByType).forEach(([type, amount]) => {
          acc[key].buildingChargesByType[type] =
            (acc[key].buildingChargesByType[type] || 0) + (amount as number);
        });
        // Wave-26 round-3i: per-bucket paid amount, accurate down to the
        // wire format so the dashboard tooltip can show real numbers
        // instead of paidRatio estimates.
        const tenantPaidByBucket = _computePaidByBucket(src);
        // B1: per-line detail so the pie tooltip can show actual line
        // descriptions (e.g. 'Επι του ενοικίου', 'τεστε') instead of
        // only the aggregated `type` enum label.
        const chargesLines = (rent.charges || []).map((c: AnyRecord) => ({
          description: String(c?.description || ''),
          amount: Number(c?.amount) || 0
        }));
        const buildingChargesLines = (src.buildingCharges || []).map(
          (c: AnyRecord) => ({
            description: String(c?.description || ''),
            type: c?.type ? String(c.type) : 'other',
            buildingName: c?.buildingName ? String(c.buildingName) : '',
            amount: Number(c?.amount) || 0,
            // the month a share is FOR when it is billed on a later one
            ...(Number.isInteger(c?.forTerm) ? { forTerm: c.forTerm } : {})
          })
        );
        acc[key].tenants.push({
          name: tenantName,
          paid: tenantPaid,
          due: tenantDue,
          // the rent part of the same two figures, for the bars of the year (income): what he paid
          // for rent and what the month's own rent bill is, so that the bar's header is the sum of
          // its rows
          incomePaid,
          incomeDue: incomeMonthDue,
          incomeBilled,
          incomeSettled,
          baseRent: tenantBaseRent,
          charges: tenantCharges,
          buildingCharges: tenantBuildingCharges,
          buildingChargesByType: tenantBuildingByType,
          chargesLines,
          buildingChargesLines,
          paidByBucket: tenantPaidByBucket
        });
      });
      return acc;
    }, emptyRevenues)
  )
    .map(([, value]) => {
      const v = value as AnyRecord;
      // Round every aggregated field (sums of floats accumulate FP drift).
      // Nested per-type and per-tenant breakdowns must be rounded too —
      // the dashboard sums them on the client.
      const buildingChargesByType: AnyRecord = {};
      Object.entries(v.buildingChargesByType || {}).forEach(
        ([type, amount]) => {
          buildingChargesByType[type] = _round(amount as number);
        }
      );
      return {
        ...v,
        paid: _round(v.paid),
        // Math.abs is a belt-and-braces guard: the accumulator is already
        // computed as the unsigned shortfall, but FP drift on the running
        // sum could in theory leave a -0.0 here.
        notPaid: Math.abs(_round(v.notPaid)),
        incomePaid: _round(v.incomePaid),
        incomeNotPaid: Math.abs(_round(v.incomeNotPaid)),
        incomeBilled: _round(v.incomeBilled),
        incomeSettled: _round(v.incomeSettled),
        incomeLeft: _round(v.incomeLeft),
        ...(v.handedBack ? { handedBack: _round(v.handedBack) } : {}),
        baseRent: _round(v.baseRent),
        charges: _round(v.charges),
        buildingCharges: _round(v.buildingCharges),
        buildingChargesByType,
        tenants: (v.tenants || []).map((t: AnyRecord) => {
          const byType: AnyRecord = {};
          Object.entries(t.buildingChargesByType || {}).forEach(
            ([type, amount]) => {
              byType[type] = _round(amount as number);
            }
          );
          const paidByBucket: AnyRecord = {};
          Object.entries(t.paidByBucket || {}).forEach(([k, amount]) => {
            paidByBucket[k] = _round(amount as number);
          });
          // B1: round per-line amounts so the pie tooltip shows the
          // same precision as the bucket totals.
          const chargesLines = (t.chargesLines || []).map(
            (l: AnyRecord) => ({
              ...l,
              amount: _round(Number(l?.amount) || 0)
            })
          );
          const buildingChargesLines = (t.buildingChargesLines || []).map(
            (l: AnyRecord) => ({
              ...l,
              amount: _round(Number(l?.amount) || 0)
            })
          );
          return {
            ...t,
            paid: _round(t.paid),
            due: _round(t.due),
            incomePaid: _round(t.incomePaid),
            incomeDue: _round(t.incomeDue),
            incomeBilled: _round(t.incomeBilled),
            incomeSettled: _round(t.incomeSettled),
            baseRent: _round(t.baseRent),
            charges: _round(t.charges),
            buildingCharges: _round(t.buildingCharges),
            buildingChargesByType: byType,
            chargesLines,
            buildingChargesLines,
            paidByBucket
          };
        })
      };
    })
    .sort((r1: AnyRecord, r2: AnyRecord) =>
      moment.utc(r1.month, 'MMYYYY').isBefore(moment.utc(r2.month, 'MMYYYY'))
        ? -1
        : 1
    );
}

export async function all(req: Req, res: Res) {
  const now = orgNow();
  const beginOfTheMonth = moment.utc(now).startOf('month');
  const endOfTheMonth = moment.utc(now).endOf('month');
  const beginOfTheYear = moment.utc(now).startOf('year');
  const endOfTheYear = moment.utc(now).endOf('year');

  const realmId = req.realm!._id;
  const yearStr = String(now.year());
  const prevYearStr = String(now.year() - 1);

  // Load tenants with only needed fields and rents filtered to current year
  const allTenants: AnyRecord[] = await Collections.Tenant.aggregate([
    { $match: { realmId } },
    {
      $project: {
        name: 1,
        firstName: 1,
        lastName: 1,
        beginDate: 1,
        terminationDate: 1,
        endDate: 1,
        // N3: needed so the expiring-leases tile can exclude archived tenants
        // to match the scanner (which never notifies archived tenants).
        archived: 1,
        'properties.propertyId': 1,
        rents: {
          $filter: {
            input: '$rents',
            as: 'r',
            cond: {
              $in: [
                { $substrBytes: [{ $toString: '$$r.term' }, 0, 4] },
                [yearStr, prevYearStr]
              ]
            }
          }
        },
        // The yearly income reads the whole ledger, of every year (see
        // _computeTotalYearRevenues); `rents` above stays what the other tiles read.
        ledger: {
          $map: {
            input: '$rents',
            as: 'r',
            in: {
              term: '$$r.term',
              total: {
                grandTotal: '$$r.total.grandTotal',
                balance: '$$r.total.balance',
                vat: '$$r.total.vat',
                payment: '$$r.total.payment'
              },
              // the lines of the bill: what is rent and what is κοινόχρηστα (incomeparts.ts); the rent
              // lines too, or a payment that names a rent line (`preTax:0`) matches nothing
              preTaxAmounts: '$$r.preTaxAmounts',
              charges: '$$r.charges',
              buildingCharges: '$$r.buildingCharges',
              debts: '$$r.debts',
              vats: '$$r.vats',
              payments: '$$r.payments'
            }
          }
        }
      }
    }
  ]);

  // T2.1: a tenant counts as "active" only when:
  //   1) it has at least one property assigned (property-less tenants are
  //      flagged with the amber warning surfaced by T1.7 — they are setup-
  //      incomplete and don't generate rent records, so they shouldn't
  //      inflate the dashboard's active-tenant tile or the occupancy
  //      denominator), AND
  //   2) (terminationDate || endDate) is a valid date that is not in the
  //      past. Both sides of the comparison are kept in UTC. Tenants with
  //      neither field present are treated as inactive — without an end
  //      date we cannot prove the lease is ongoing, and frontdata.ts's
  //      `terminated` flag relies on the same field-pair so the surfaces
  //      stay aligned (frontdata parses with an explicit format which
  //      makes a missing pair Invalid → terminated stays false there; the
  //      practical drift is the same: no end date == not yet billable).
  const activeTenants = _computeActiveTenants(allTenants, now);
  const tenantCount = activeTenants.length;

  // Wave-20 F9: exclude building shells from the rentable count. A
  // type='building' Property is a building wrapper, not a rentable unit;
  // including it inflates propertyCount and dilutes occupancyRate.
  const propertyCount = await Collections.Property.countDocuments({
    realmId,
    type: { $ne: 'building' }
  });

  // Compute occupancy rate excluding owner_occupied and parking units
  let occupancyRate: number | undefined;
  if (propertyCount > 0) {
    const buildings: AnyRecord[] = await Collections.Building.find({
      realmId
    }).lean();
    occupancyRate = _computeOccupancyRate(
      activeTenants,
      propertyCount,
      buildings,
      now
    );
  }

  const totalYearRevenues = _computeTotalYearRevenues(
    allTenants.map((tenant: AnyRecord) => ({
      ...tenant,
      rents: tenant.ledger ?? tenant.rents
    })),
    beginOfTheYear,
    endOfTheYear,
    orgTerm()
  );

  const overview =
    tenantCount || propertyCount
      ? {
          tenantCount,
          propertyCount,
          occupancyRate,
          totalYearRevenues
        }
      : null;

  const topUnpaid =
    tenantCount || propertyCount
      ? _computeTopUnpaid(activeTenants, beginOfTheMonth, endOfTheMonth)
      : [];

  const revenues = _computeRevenues(
    allTenants,
    beginOfTheYear,
    endOfTheYear,
    now
  );

  // Pending bills grouped by building
  let pendingBills: AnyRecord[] = [];
  try {
    pendingBills = await _fetchPendingBills(realmId);
  } catch (error) {
    logger.error(`Failed to fetch pending bills: ${String(error)}`);
  }

  // EKSODA rollup (current year, all buildings, incl. repairs). Produces the
  // per-month `expenses[]` series (twin of `revenues`) + the year totals for
  // the Overview "Συνολικά έξοδα για το έτος" row.
  let expensesRollup = {
    totalYearExpenses: 0,
    totalYearPaid: 0,
    expenses: [] as AnyRecord[]
  };
  try {
    expensesRollup = await _expensesRollup(String(realmId), now.year());
  } catch (error) {
    logger.error(`Failed to compute expenses rollup: ${String(error)}`);
  }

  // Fold the year eksoda totals onto the overview so the Overview card can
  // show Έξοδα right under Έσοδα (mirroring totalYearRevenues).
  const overviewWithExpenses = overview
    ? {
        ...overview,
        totalYearExpenses: expensesRollup.totalYearExpenses,
        totalYearExpensesPaid: expensesRollup.totalYearPaid
      }
    : overview;

  // Upcoming expiries — computed live from data already loaded (leases) plus
  // one indexed property query (energy certs). Mirrors the scanner's windows:
  // leases within 30 days, energy certificates (ΠΕΑ, issue+5y) within 60.
  const leaseHorizon = moment.utc(now).add(30, 'days').endOf('day');
  const expiringLeases = allTenants
    .filter((t: AnyRecord) => {
      // N3 (audit-2026-07): match the lease-expiry SCANNER, which excludes
      // archived tenants (buildExpiringFilter: archived $ne true). Without this
      // the dashboard tile lists a tenant that will never receive the notice —
      // the two surfaces disagreed. archived is projected below.
      if (t.archived) return false;
      if (t.terminationDate) return false;
      if (!t.endDate) return false;
      const end = moment.utc(t.endDate);
      return end.isSameOrAfter(now, 'day') && end.isSameOrBefore(leaseHorizon);
    })
    .map((t: AnyRecord) => ({
      tenantId: String(t._id),
      name: t.name,
      endDate: t.endDate,
      daysLeft: moment.utc(t.endDate).startOf('day').diff(moment.utc(now).startOf('day'), 'days')
    }))
    .sort(
      (a: AnyRecord, b: AnyRecord) =>
        a.daysLeft - b.daysLeft ||
        _byText(a.name, b.name) ||
        _byText(a.tenantId, b.tenantId)
    );

  const CERT_YEARS = 5;
  const CERT_HORIZON_DAYS = 60;
  // audit-2026-07: widen the mongo pre-filter by a few days on both ends so a
  // leap-year non-commuting date shift (subtract(5y).add(60d) vs the true
  // add(60d).subtract(5y)) can't drop an edge cert; the exact daysLeft bounds
  // below are authoritative. Also clamp the DISPLAY to [0, horizon] so the tile
  // never shows daysLeft:61 under a "within 60 days" header (the old
  // filter(daysLeft>=0) had no upper bound).
  const CERT_FILTER_SLACK_DAYS = 3;
  const certIssueStart = moment
    .utc(now)
    .subtract(CERT_YEARS, 'years')
    .subtract(CERT_FILTER_SLACK_DAYS, 'days')
    .startOf('day')
    .toDate();
  const certIssueEnd = moment
    .utc(now)
    .subtract(CERT_YEARS, 'years')
    .add(CERT_HORIZON_DAYS + CERT_FILTER_SLACK_DAYS, 'days')
    .endOf('day')
    .toDate();
  const certProps: AnyRecord[] = await Collections.Property.find(
    {
      realmId,
      'energyCertificate.issueDate': { $gte: certIssueStart, $lte: certIssueEnd }
    },
    { name: 1, energyCertificate: 1 }
  ).lean();
  const expiringEnergyCerts = certProps
    .map((p: AnyRecord) => {
      const expiresAt = moment.utc(p.energyCertificate.issueDate).add(CERT_YEARS, 'years');
      return {
        propertyId: String(p._id),
        name: p.name,
        issueDate: p.energyCertificate.issueDate,
        expiresAt: expiresAt.toDate(),
        daysLeft: expiresAt.startOf('day').diff(moment.utc(now).startOf('day'), 'days')
      };
    })
    .filter((c: AnyRecord) => c.daysLeft >= 0 && c.daysLeft <= CERT_HORIZON_DAYS)
    .sort(
      (a: AnyRecord, b: AnyRecord) =>
        a.daysLeft - b.daysLeft ||
        _byText(a.name, b.name) ||
        _byText(a.propertyId, b.propertyId)
    );

  res.json({
    overview: overviewWithExpenses,
    topUnpaid,
    revenues,
    expenses: expensesRollup.expenses,
    pendingBills,
    expiries: {
      leases: expiringLeases,
      energyCertificates: expiringEnergyCerts
    }
  });
}

// The landlord's EKSODA across every building in the realm — the owner-borne
// expense the landlord must pay, WHATEVER the origin. This explicitly INCLUDES
// ΕΠΙΣΚΕΥΕΣ (repairs): a repair's owner-borne portion lands in
// ownerMonthlyExpenses as source:'repair', and a vacant unit's repair share as
// source:'repair-vacant' — this rollup reads ALL sources, so repairs are
// counted alongside building-expense shares ('expense'/'vacant') and the fixed
// owner amount ('owner-fixed'). (The tenant-billed repair share lives in
// unit.monthlyCharges and is the TENANT's, not the landlord's eksoda, so it is
// correctly excluded.) This is the expense twin of `revenues` (rent income):
// same per-month shape so the dashboard renders Έξοδα with the SAME visuals as
// Έσοδα.
//
// Per row: owed = amount; paid = min(max(Σ payments, paid?amount:0), amount)
// (bridges old checkbox-paid rows + new καταβολές, capped). Bucketed by month
// into the MMYYYY shape `revenues` uses ({month, paid, notPaid}). Returns the
// year total for the Overview "Συνολικά έξοδα για το έτος" row + the per-month
// `expenses[]` series for the Έξοδα charts.
//
// `lastTerm` is the last term that has come (every term, by default): `…ToDate` figures count
// the months of the year up to it, `…Ahead` ones the months after it. The year's own figures
// above are not cut.
async function _expensesRollup(
  realmId: string,
  year: number,
  lastTerm: number = Infinity
): Promise<{
  totalYearExpenses: number;
  totalYearPaid: number;
  expenses: AnyRecord[];
  owedByBuildingId: Map<string, number>;
  ownerOwedByBuildingId: Map<string, Map<string, number>>;
  expensesToDate: AnyRecord[];
  totalToDate: number;
  owedToDateByBuildingId: Map<string, number>;
  owedAheadByBuildingId: Map<string, number>;
  ownerOwedAheadByBuildingId: Map<string, Map<string, number>>;
}> {
  // Full building docs — computeOwnerEksodaByMonth needs expenses + repairs +
  // units + ownerMonthlyExpenses to compute the owner-borne eksoda LIVE
  // (the ledger alone is near-empty when materialisers never ran — old data).
  const buildings: AnyRecord[] = await Collections.Building.find({
    realmId
  }).lean();

  // Seed all 12 months so the chart shows a full year like the rent chart.
  // term (YYYYMMDDHH) → MMYYYY bucket key (the shape `revenues` uses).
  const byMonth: AnyRecord = {};
  const termToKey: Record<number, string> = {};
  const keysToDate = new Set<string>();
  for (let m = 1; m <= 12; m++) {
    const key = moment.utc(`${m}/${year}`, 'MM/YYYY').format('MMYYYY');
    const term = Number(moment.utc(`${m}/${year}`, 'MM/YYYY').format('YYYYMMDDHH'));
    byMonth[key] = { month: key, paid: 0, notPaid: 0, breakdown: [] };
    termToKey[term] = key;
    if (term <= lastTerm) keysToDate.add(key);
  }

  let totalYearExpenses = 0;
  let totalYearPaid = 0;
  let totalToDate = 0;
  // Per-building owed total, accumulated with the EXACT SAME bucket filter as
  // totalYearExpenses (Step-7 D4 round-2: a separate per-building sum of ALL
  // owedByTerm terms diverged from the headline for any non-day-01 term). One
  // source, one filter → Σ per-building === totalYearExpenses by construction.
  const owedByBuildingId = new Map<string, number>();
  // Per building: what each owner owes of its lines (the overview divides the building's estimate by it).
  const ownerOwedByBuildingId = new Map<string, Map<string, number>>();
  const owedToDateByBuildingId = new Map<string, number>();
  const owedAheadByBuildingId = new Map<string, number>();
  // Per building: what each owner owes of the lines of the months after `lastTerm`.
  const ownerOwedAheadByBuildingId = new Map<string, Map<string, number>>();
  for (const b of buildings) {
    const { owedByTerm, paidByTerm, detailByTerm } =
      await computeOwnerEksodaByMonth(realmId, b, year);
    // Walk the UNION of owed+paid terms. A delete-time 'credit' row contributes
    // PAID with owed=0, so its term may be absent from owedByTerm entirely —
    // iterating owedByTerm alone (and clamping paid≤owed) dropped the preserved
    // καταβολή from the dashboard (Step-7 F1/CREDIT-DASH-1). Paid is NOT clamped
    // to owed here: a credit legitimately has paid>owed(=0). notPaid still uses
    // only the owed-vs-its-own-paid shortfall so a credit's surplus can't make
    // notPaid negative.
    const allTerms = new Set([...owedByTerm.keys(), ...paidByTerm.keys()]);
    let bOwed = 0;
    let bOwedToDate = 0;
    let bOwedAhead = 0;
    for (const term of allTerms) {
      const key = termToKey[term];
      const bucket = key ? byMonth[key] : null;
      if (!bucket) continue;
      const owed = owedByTerm.get(term) || 0;
      const paid = paidByTerm.get(term) || 0;
      bucket.paid += paid;
      // notPaid = unpaid remainder of THIS month's owner bill (clamped ≥0 so a
      // credit/overpayment never produces negative notPaid).
      bucket.notPaid += Math.max(0, owed - paid);
      totalYearExpenses += owed;
      totalYearPaid += paid;
      bOwed += owed;
      if (Number(term) <= lastTerm) {
        bOwedToDate += owed;
        totalToDate += owed;
      } else {
        bOwedAhead += owed;
      }
    }
    owedByBuildingId.set(String(b._id), _round(bOwed));
    owedToDateByBuildingId.set(String(b._id), _round(bOwedToDate));
    owedAheadByBuildingId.set(String(b._id), _round(bOwedAhead));
    const ownerOwed = new Map<string, number>();
    ownerOwedByBuildingId.set(String(b._id), ownerOwed);
    const ownerOwedAhead = new Map<string, number>();
    ownerOwedAheadByBuildingId.set(String(b._id), ownerOwedAhead);
    // Merge this building's per-(owner, category) detail lines into the month
    // bucket so the tooltip can list them (the expense twin of revenues'
    // per-tenant lines). Tagged with the building so the tooltip can show it.
    for (const [term, lines] of detailByTerm || new Map()) {
      const key = termToKey[term];
      const bucket = key ? byMonth[key] : null;
      if (!bucket) continue;
      for (const ln of lines as AnyRecord[]) {
        bucket.breakdown.push({ ...ln, buildingName: b.name || '' });
        // the lines the overview's «Ανά ιδιοκτήτη» counts: the ones its output keeps with something owed
        if (_round(Number(ln.owed) || 0) > 0) {
          for (const [nm, amt] of _ownerAmountsOfLine(ln)) {
            ownerOwed.set(nm, (ownerOwed.get(nm) || 0) + amt);
            if (Number(term) > lastTerm) {
              ownerOwedAhead.set(nm, (ownerOwedAhead.get(nm) || 0) + amt);
            }
          }
        }
      }
    }
  }

  const expenses = Object.values(byMonth)
    // Chronological Jan→Dec. Object.values() key order is NOT reliable here: the
    // MMYYYY keys with no leading zero (102026/112026/122026) are integer-like and
    // JS hoists them ahead of the leading-zero string keys (012026…092026), so the
    // raw order came out Oct,Nov,Dec,Jan,… — the chart rendered months out of order.
    // Sort explicitly by term, exactly like `revenues` does (this file, _computeRevenues).
    .sort((v1: AnyRecord, v2: AnyRecord) => {
      // sortable YYYYMM from the MMYYYY key
      const k = (m: string) => Number(String(m).slice(2) + String(m).slice(0, 2));
      return k(v1.month) - k(v2.month);
    })
    .map((v: AnyRecord) => ({
      month: v.month,
      paid: _round(v.paid),
      notPaid: _round(v.notPaid),
      breakdown: (v.breakdown as AnyRecord[])
        .map((d) => ({
          ownerName: d.ownerName || null,
          category: d.category,
          label: d.label || '',
          buildingName: d.buildingName || '',
          owed: _round(d.owed),
          paid: _round(d.paid),
          // D5: vacant-unit share routed to owner → frontend marks it ΚΕΝΟ.
          vacant: !!d.vacant,
          // Per-individual-owner € slices (name/%/€ incl. the synthetic «λοιποί»
          // remainder). WITHOUT this passthrough the overview's byOwnerRaw read
          // of `ln.owners` was always undefined → it fell back to keying by the
          // JOINED co-owner name (the ΑΝΑ ΙΔΙΟΚΤΗΤΗ "one owner per row" fix + the
          // ΛΟΙΠΟΙ naming were dead paths on the dashboard). Preserve the slices.
          owners: Array.isArray(d.owners) ? d.owners : undefined
        }))
        .filter((d) => d.owed > 0 || d.paid > 0)
        // largest owed first so the most significant lines lead the tooltip.
        .sort(
          (a, b2) =>
            b2.owed - a.owed ||
            _byText(a.label, b2.label) ||
            _byText(a.buildingName, b2.buildingName) ||
            _byText(a.ownerName, b2.ownerName) ||
            _byText(a.category, b2.category)
        )
    }));
  const expensesToDate = expenses.filter((m) => keysToDate.has(m.month));

  return {
    totalYearExpenses: _round(totalYearExpenses),
    totalYearPaid: _round(totalYearPaid),
    expenses,
    owedByBuildingId,
    ownerOwedByBuildingId,
    expensesToDate,
    totalToDate: _round(totalToDate),
    owedToDateByBuildingId,
    owedAheadByBuildingId,
    ownerOwedAheadByBuildingId
  };
}

// What each owner owes of one expense line: his own slice when the line has slices, else the
// whole line to its owner. The overview's «Ανά ιδιοκτήτη» and its per-building divisions read the
// lines through this one rule.
function _ownerAmountsOfLine(ln: AnyRecord): Array<[string, number]> {
  // ΑΝΑ ΙΔΙΟΚΤΗΤΗ must be per INDIVIDUAL owner (one row each), not per joined
  // co-owner name. A co-owned line carries `owners[]` slices (name/%/€ incl. a
  // synthetic «λοιποί» remainder); accumulate each owner's own € slice so the
  // same owner never appears in two rows. Fall back to the whole line's
  // ownerName only when there are no slices (single-owner line).
  const slices = Array.isArray(ln.owners) ? ln.owners : [];
  if (!slices.length) {
    return [[ln.ownerName || t_unassignedOwnerLabel(), Number(ln.owed) || 0]];
  }
  // An un-named co-owner remainder (isRest) is a real «Λοιποί
  // ιδιοκτήτες» liability, NOT «Αδιάθετο» — matching the owner ledger,
  // which routes the same rest slice to the ΛΟΙΠΟΙ placeholder. This is
  // what makes ΑΝΑ ΙΔΙΟΚΤΗΤΗ reconcile with the eksoda total (the
  // remainder was counted in the total here but dropped by the ledger).
  return slices.map((s: AnyRecord): [string, number] => [
    s?.isRest ? OwnerStatement.LOIPOI_LABEL : s?.name || t_unassignedOwnerLabel(),
    Number(s?.amount) || 0
  ]);
}
function _tenantName(tenant: AnyRecord): string {
  return (
    tenant.name ||
    `${tenant.firstName || ''} ${tenant.lastName || ''}`.trim()
  );
}

async function _fetchPendingBills(realmId: string): Promise<AnyRecord[]> {
  // A bill that is 'partial' (some installments recorded but not fully
  // covered) is still owed and MUST surface on the dashboard — querying
  // only 'pending' silently dropped every part-paid bill from the tile.
  const bills: AnyRecord[] = await Collections.Bill.find({
    realmId,
    status: { $in: ['pending', 'partial'] }
  })
    .sort({ dueDate: 1 })
    .lean();

  if (!bills.length) return [];

  // Get building names for grouping. Realm-scope the lookup as defense-in-
  // depth: bills are already realm-filtered above, but enforcing realmId
  // on the building fetch closes the door if a tampered bill.buildingId
  // ever pointed at another realm's building.
  const buildingIds = [...new Set(bills.map((b) => b.buildingId))];
  const buildings: AnyRecord[] = await Collections.Building.find(
    { realmId, _id: { $in: buildingIds } },
    { name: 1, expenses: 1 }
  ).lean();
  const buildingMap = new Map(
    buildings.map((b) => [String(b._id), b.name])
  );
  const expenseMap = new Map<string, string>();
  for (const b of buildings as AnyRecord[]) {
    for (const exp of b.expenses || []) {
      expenseMap.set(String(exp._id), exp.name);
    }
  }

  // Group by building
  const grouped: AnyRecord = {};
  for (const bill of bills) {
    const buildingId = String(bill.buildingId);
    if (!grouped[buildingId]) {
      grouped[buildingId] = {
        buildingId,
        buildingName: buildingMap.get(buildingId) || 'Unknown',
        bills: []
      };
    }
    // For a 'partial' bill, what's still owed is total − Σ(receipts); showing
    // the full totalAmount would overstate the outstanding balance.
    const paidSoFar = Array.isArray(bill.receipts)
      ? bill.receipts.reduce(
          (s: number, r: AnyRecord) => s + (Number(r.amount) || 0),
          0
        )
      : 0;
    const outstanding = _round(Math.max(0, (bill.totalAmount || 0) - paidSoFar));
    grouped[buildingId].bills.push({
      _id: bill._id,
      expenseName: expenseMap.get(String(bill.expenseId)) || bill.provider,
      totalAmount: bill.totalAmount,
      outstanding,
      status: bill.status,
      dueDate: bill.dueDate,
      periodStart: bill.periodStart,
      periodEnd: bill.periodEnd
    });
  }

  return Object.values(grouped);
}

// ─────────────────────────────────────────────────────────────────────────
// GET /dashboard/overview/:year — the realm-wide ΕΠΙΣΚΟΠΗΣΗ page.
//
// DRIFT GUARANTEE (user's hard rule: "no inconsistent posa across tabs"):
// this handler performs NO new money arithmetic on actuals. It reuses the
// SAME functions the building pages + the main dashboard already use —
//   • income (collected/owed): the rent.total ledger fields, summed with the
//     SAME carry-forward strip the building A2 tile + dashboard use
//     (monthDue = grandTotal − max(0,balance); owed = max(0, monthDue − paid)),
//   • owner εκσοδα: computeOwnerEksodaByMonth (identical to the dashboard's
//     _expensesRollup, which is called here verbatim),
//   • year revenue: _computeTotalYearRevenues.
// It only AGGREGATES + SLICES those already-correct values per building / per
// owner / per category. Any figure on this page is therefore, by construction,
// the sum of figures already shown on the building/owner/dashboard surfaces.
//
// The PROJECTION (πραγμ.+εκτ.) is the one piece not yet a shared server fn —
// it mirrors BuildingDashboard.js's client formula (active-months-prorated
// recurring + fixed; 3-month-average × remaining for variable). It is DISPLAY
// ONLY and clearly separated ('estimate' fields), never summed into an actual.
// ─────────────────────────────────────────────────────────────────────────
// What one tenant's ledger says about κοινόχρηστα in the view of `year` (incomeparts.ts): the money
// recorded on the year's rows that paid them, what the months that have come still owe on them, and
// what the stored months to come of the year will bill on them. Per month as well, for the figures
// that are split month by month.
export function _passThroughOfYear(ledger: unknown, nowTerm: number, year: number) {
  const yearEndTerm = (year + 1) * 1000000 - 1;
  const cashByTerm = new Map<number, number>();
  const owedByTerm = new Map<number, number>();
  // The year's OWN months that have come (the same attribution, read the other way): what their rent
  // bills have been paid by now, whenever the money was recorded, and what is still unpaid, per month;
  // and the whole debt of the years before, which belongs to none of them. `billed` is what those
  // months billed: no payment enters it, so a bracket built from it stands still when one is recorded.
  const settledByTerm = new Map<number, number>();
  const billedByTerm = new Map<number, number>();
  const ofYear = {
    billed: 0,
    settled: 0,
    left: 0,
    passThrough: { settled: 0, left: 0 },
    earlierYears: 0
  };
  let received = 0;
  let owed = 0;
  let estimate = 0;
  for (const p of incomeParts(Array.isArray(ledger) ? ledger : [], nowTerm)) {
    if (p.term === null) continue;
    cashByTerm.set(p.term, _round((cashByTerm.get(p.term) || 0) + p.cashPassThrough));
    owedByTerm.set(p.term, _round((owedByTerm.get(p.term) || 0) + p.owedPassThrough));
    const ofTheYear = Math.floor(p.term / 1000000) === year;
    if (ofTheYear) received += p.cashPassThrough;
    if (p.term <= yearEndTerm) owed += p.owedPassThrough;
    if (ofTheYear && p.term > nowTerm) {
      estimate += p.leftPassThrough;
    }
    if (p.term > nowTerm) continue;
    if (ofTheYear) {
      const billed = _round(p.bill - p.billedPassThrough);
      const left = _round(_incomeLeftOf(p.left));
      const settled = _round(billed - left);
      settledByTerm.set(p.term, _round((settledByTerm.get(p.term) || 0) + settled));
      billedByTerm.set(p.term, _round((billedByTerm.get(p.term) || 0) + billed));
      ofYear.billed += billed;
      ofYear.settled += settled;
      ofYear.left += left;
      ofYear.passThrough.settled += p.billedPassThrough - p.leftPassThrough;
      ofYear.passThrough.left += p.leftPassThrough;
    } else if (Math.floor(p.term / 1000000) < year) {
      ofYear.earlierYears += Object.values(p.left).reduce((s, x) => s + x, 0);
    }
  }
  return {
    cashByTerm,
    owedByTerm,
    settledByTerm,
    billedByTerm,
    received: _round(received),
    owed: _round(owed),
    estimate: _round(estimate),
    ofYear: {
      billed: _round(ofYear.billed),
      settled: _round(ofYear.settled),
      left: _round(ofYear.left),
      passThrough: {
        settled: _round(ofYear.passThrough.settled),
        left: _round(ofYear.passThrough.left)
      },
      earlierYears: _round(ofYear.earlierYears)
    }
  };
}

export async function overview(req: Req, res: Res) {
  const realmId = req.realm!._id;
  // Year comes from the path; default to current. Validated by the route regex.
  const now = orgNow();
  const year = Number(req.params.year) || now.year();
  const isCurrentYear = year === now.year();
  const nowTerm = orgTerm();
  // The last term of the view: months after it are not counted; the months that have not come
  // are not in what the ledger still owes (owedbymonth.ts) at all.
  const yearEndTerm = (year + 1) * 1000000 - 1;
  // The months that have come: those of the view up to the ORGANISATION's current month (a year
  // after it has none, a year before it has all of them). The rest of the year is estimated.
  const orgYear = Math.floor(nowTerm / 1000000);
  const lastTerm =
    year < orgYear ? yearEndTerm : year === orgYear ? nowTerm : 0;
  const _yearOf = (r: AnyRecord) => Math.floor(Number(r.term || 0) / 1000000);

  // ── Fetch tenants (rents for the requested year) ──
  const yearStr = String(year);
  const allTenants: AnyRecord[] = await Collections.Tenant.aggregate([
    { $match: { realmId } },
    {
      $project: {
        name: 1,
        firstName: 1,
        lastName: 1,
        beginDate: 1,
        terminationDate: 1,
        endDate: 1,
        'properties.propertyId': 1,
        // rent + expenses per property are needed by computeBuildingProjection
        // (the annual actual-vs-estimate projection). Without them every unit
        // reads rent=0 → projection columns render 0.
        'properties.rent': 1,
        'properties.expenses': 1,
        rents: {
          $filter: {
            input: '$rents',
            as: 'r',
            cond: {
              $eq: [{ $substrBytes: [{ $toString: '$$r.term' }, 0, 4] }, yearStr]
            }
          }
        },
        // What a month still owes depends on the money of the whole ledger, any year.
        ledger: {
          $map: {
            input: '$rents',
            as: 'r',
            in: {
              term: '$$r.term',
              total: {
                grandTotal: '$$r.total.grandTotal',
                balance: '$$r.total.balance',
                payment: '$$r.total.payment',
                vat: '$$r.total.vat'
              },
              // What a payment paid and what a month still owes, in rent and in κοινόχρηστα
              // (incomeparts.ts), is read off the lines of each bill and the payments' allocations.
              buildingCharges: '$$r.buildingCharges',
              debts: '$$r.debts',
              vats: '$$r.vats',
              payments: '$$r.payments',
              // The bill split of each month says whose the debt of a year before is.
              preTaxAmounts: {
                $map: {
                  input: '$$r.preTaxAmounts',
                  as: 'p',
                  in: { amount: '$$p.amount' }
                }
              },
              charges: {
                $map: {
                  input: '$$r.charges',
                  as: 'c',
                  in: { amount: '$$c.amount' }
                }
              }
            }
          }
        }
      }
    }
  ]);

  const buildings: AnyRecord[] = await Collections.Building.find({
    realmId
  }).lean();

  // ── Per-building income {collected, owed} — SAME carry-forward strip as
  //    buildingmanager rentYTDByBuilding + dashboard (documented above). ──
  const propIdToBuildingId = new Map<string, string>();
  for (const b of buildings) {
    for (const u of b.units || []) {
      if (u.propertyId)
        propIdToBuildingId.set(String(u.propertyId), String(b._id));
    }
  }
  const incomeByBuilding = new Map<string, { collected: number; owed: number }>();
  // Standalone tenants (property not inside any building) accumulate here so the
  // realm income headline stays === Σ(per-building + standalone) — Step-7 D2:
  // dropping them made the headline exceed the sum of the building rows.
  const standalone = { collected: 0, owed: 0 };
  // Per-tenant + arrears (this-month remaining owed, days overdue).
  const perTenant: AnyRecord[] = [];
  const arrears: AnyRecord[] = [];
  // Realm income is the SUM of the SAME per-tenant term-based figures used for
  // the per-building rows — NOT a separate payment-date revenue fn (Step-7 D1:
  // _computeTotalYearRevenues counts payments by date minus vat/deposit, which
  // could never equal Σ perBuilding.collected on the same screen). One axis, one
  // number, reconciles by construction.
  let incomeCollected = 0;
  let incomeOwed = 0;
  let chargesOnRentCollected = 0;
  // Per-MONTH-NUMBER (1..12) collected income for the cash-flow chart. Keyed by
  // the integer month so the client can render Jan→Dec in order (the MMYYYY
  // string keys sort integer-first: "10.."/"11.."/"12.." jump ahead of
  // "01..".."09.." — that mis-ordering is what put Oct/Nov/Dec's bars in the
  // Jan/Feb/Mar slots and left a fake gap Apr→Sep).
  const incomeByMonthNum = new Map<number, number>();
  const owedNowByTenant = new Map<AnyRecord, Map<number, number>>();
  // κοινόχρηστα are not income: what of the money and of the debt below is theirs is taken out of
  // every income figure and shown apart (totals.passThrough)
  const passThroughByTenant = new Map<AnyRecord, ReturnType<typeof _passThroughOfYear>>();
  // each tenant's twin (incomeparts.ts): the rows every income figure below is read on
  const twinsByTenant = new Map<AnyRecord, { ledger: AnyRecord[]; rents: AnyRecord[] }>();
  const passThroughTotal = { received: 0, owed: 0, estimate: 0 };
  // What the year's OWN months hold (_passThroughOfYear): the page reads these beside the figures above,
  // which stay what they were. Per building too, and for the tenants who have none.
  const ofYearTotal = {
    settled: 0,
    left: 0,
    passThrough: { settled: 0, left: 0 },
    earlierYears: 0
  };
  const ofYearByBuilding = new Map<string, { settled: number; billed: number }>();
  const ofYearStandalone = { settled: 0, billed: 0 };
  for (const t of allTenants) {
    let bid: string | null = null;
    for (const tp of t.properties || []) {
      const cand = propIdToBuildingId.get(String(tp.propertyId));
      if (cand) {
        bid = cand;
        break;
      }
    }
    let collected = 0;
    let owed = 0;
    // What the tenant owes today, up to the end of the year viewed: what each month that has
    // come still owes once the oldest bills of the whole ledger are settled (owedbymonth.ts),
    // the months of the years before this one included. A month that has not come is not in it.
    // a month holding a credit line is read as the main branch reads its twin (incomeparts.ts):
    // every income figure and what is owed on the twin's rows with the twin's parts; the figures
    // of the κοινόχρηστα shown apart are the twin's less the excess (`shown`)
    const { rows: twinLedger, excess } = _twinOf(t.ledger);
    const twinRents = _twinOf(t.rents).rows as AnyRecord[];
    twinsByTenant.set(t, { ledger: twinLedger as AnyRecord[], rents: twinRents });
    const owedNow = owedByMonth(twinLedger, nowTerm);
    owedNowByTenant.set(t, owedNow);
    const passThrough = _passThroughOfYear(twinLedger, nowTerm, year);
    passThroughByTenant.set(t, passThrough);
    const shown = excess.some((e) => e > 0)
      ? _passThroughOfYear(t.ledger, nowTerm, year)
      : passThrough;
    passThroughTotal.received += shown.received;
    passThroughTotal.owed += shown.owed;
    passThroughTotal.estimate += shown.estimate;
    ofYearTotal.settled = _round(ofYearTotal.settled + passThrough.ofYear.settled);
    ofYearTotal.left = _round(ofYearTotal.left + passThrough.ofYear.left);
    ofYearTotal.passThrough.settled = _round(
      ofYearTotal.passThrough.settled + shown.ofYear.passThrough.settled
    );
    ofYearTotal.passThrough.left = _round(
      ofYearTotal.passThrough.left + shown.ofYear.passThrough.left
    );
    ofYearTotal.earlierYears = _round(
      ofYearTotal.earlierYears + passThrough.ofYear.earlierYears
    );
    for (const [term, left] of owedNow) if (term <= yearEndTerm) owed += left;
    const cashCounted = new Set<number>();
    for (const rent of twinRents || []) {
      if (Math.floor(Number(rent.term || 0) / 1000000) !== year) continue;
      const payment = Number(rent?.total?.payment) || 0;
      collected += payment;
      const term = Number(rent.term);
      const onBuildingCharges = cashCounted.has(term)
        ? 0
        : passThrough.cashByTerm.get(term) || 0;
      cashCounted.add(term);
      const termCharges = (rent.charges || []).reduce(
        (s: number, c: AnyRecord) => s + (Number(c?.amount) || 0),
        0
      );
      chargesOnRentCollected += termCharges;
      const termMonth = Math.floor(Number(rent.term || 0) / 10000) % 100;
      if (payment - onBuildingCharges > 0)
        incomeByMonthNum.set(
          termMonth,
          (incomeByMonthNum.get(termMonth) || 0) + payment - onBuildingCharges
        );
    }
    // the tenant's income of the view: the money and the debt without what is κοινόχρηστα. `owed`
    // stays the whole unpaid bill: it is the tenant's debt (arrears below).
    const collectedIncome = collected - passThrough.received;
    const owedIncome = owed - passThrough.owed;
    incomeCollected += collectedIncome;
    incomeOwed += owedIncome;
    if (bid) {
      const slot = incomeByBuilding.get(bid) || { collected: 0, owed: 0 };
      slot.collected = _round(slot.collected + collectedIncome);
      slot.owed = _round(slot.owed + owedIncome);
      incomeByBuilding.set(bid, slot);
    } else {
      standalone.collected = _round(standalone.collected + collectedIncome);
      standalone.owed = _round(standalone.owed + owedIncome);
    }
    const ofYearSlot = bid
      ? ofYearByBuilding.get(bid) || { settled: 0, billed: 0 }
      : ofYearStandalone;
    ofYearSlot.settled = _round(ofYearSlot.settled + passThrough.ofYear.settled);
    ofYearSlot.billed = _round(ofYearSlot.billed + passThrough.ofYear.billed);
    if (bid) ofYearByBuilding.set(bid, ofYearSlot);
    if (collected > 0 || owed > 0) {
      perTenant.push({
        name: _tenantName(t),
        collected: _round(collected),
        owed: _round(owed)
      });
    }
    if (owed > 0.005) {
      arrears.push({ name: _tenantName(t), owed: _round(owed) });
    }
  }
  incomeCollected = _round(incomeCollected);
  incomeOwed = _round(incomeOwed);

  // ── Annual projection (per-building, summed realm-wide) ──
  // Build the tenantsByPropertyId map from the already-fetched allTenants.
  // Each tenant may occupy multiple properties; each property gets a slot.
  // computeBuildingProjection expects DD/MM/YYYY strings; mongo stores lease +
  // expense dates as Date objects (or already-formatted strings on some rows),
  // so normalize every date field to DD/MM/YYYY UTC before handing them over.
  const _toDMY = (v: unknown): string => {
    if (!v) return '';
    if (v instanceof Date) {
      const dd = String(v.getUTCDate()).padStart(2, '0');
      const mm = String(v.getUTCMonth() + 1).padStart(2, '0');
      return `${dd}/${mm}/${v.getUTCFullYear()}`;
    }
    if (typeof v === 'string') {
      // already DD/MM/YYYY?
      if (/^\d{2}\/\d{2}\/\d{4}$/.test(v)) return v;
      const d = new Date(v);
      if (!isNaN(d.getTime())) {
        const dd = String(d.getUTCDate()).padStart(2, '0');
        const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
        return `${dd}/${mm}/${d.getUTCFullYear()}`;
      }
    }
    return '';
  };
  const _tenantsByPropertyId = new Map<string, {
    rent: number;
    expenses: Array<{ amount?: number; beginDate?: string; endDate?: string }>;
    beginDate: string;
    endDate: string;
  }>();
  for (const t of allTenants) {
    for (const tp of (t as any).properties || []) {
      _tenantsByPropertyId.set(String(tp.propertyId), {
        rent: Number(tp.rent) || 0,
        expenses: (tp.expenses || []).map((ex: AnyRecord) => ({
          amount: Number(ex.amount) || 0,
          beginDate: _toDMY(ex.beginDate),
          endDate: _toDMY(ex.endDate)
        })),
        beginDate: _toDMY((t as any).beginDate),
        endDate: _toDMY((t as any).terminationDate || (t as any).endDate)
      });
    }
  }
  const _projNow = { year: now.year(), month: now.month() + 1 };
  let projIncomeProjected = 0;
  let projOwnerExpProjected = 0;
  const variableEstimateByBuildingId = new Map<string, VariableEstimate>();
  const projByBuildingId = new Map<
    string,
    { incomeRemaining: number; expVariable: number; expRemaining: number }
  >();
  for (const b of buildings) {
    const r = BuildingProjection.computeBuildingProjection(
      b as any,
      _tenantsByPropertyId,
      year,
      _projNow
    );
    projIncomeProjected += r.annualIncomeProjected;
    // the owners' part of the average of its variable expenses' months with no typed amount
    const variable = await computeVariableEstimate(
      String(realmId),
      b,
      r.variableEstimates
    );
    variableEstimateByBuildingId.set(String(b._id), variable);
    projByBuildingId.set(String(b._id), {
      incomeRemaining: _round(r.annualIncomeProjected),
      expVariable: _round(variable.total),
      expRemaining: 0
    });
  }
  projIncomeProjected = _round(projIncomeProjected);

  // ── Owner εκσοδα rollup: reuse _expensesRollup (identical to the dashboard).
  //    Its expenses[].breakdown[] carries per-(ownerName, category, label,
  //    buildingName, vacant) lines — the raw material for every κατανομή. ──
  let expensesRollup = {
    totalYearExpenses: 0,
    totalYearPaid: 0,
    expenses: [] as AnyRecord[],
    owedByBuildingId: new Map<string, number>(),
    ownerOwedByBuildingId: new Map<string, Map<string, number>>(),
    expensesToDate: [] as AnyRecord[],
    totalToDate: 0,
    owedToDateByBuildingId: new Map<string, number>(),
    owedAheadByBuildingId: new Map<string, number>(),
    ownerOwedAheadByBuildingId: new Map<string, Map<string, number>>()
  };
  try {
    expensesRollup = await _expensesRollup(String(realmId), year, lastTerm);
  } catch (error) {
    logger.error(`overview: expenses rollup failed: ${String(error)}`);
  }
  // The estimate of a building's owner expenses, once: the month-by-month figure of the months to
  // come (it knows the fixed amounts, the empty apartments' shares, the one-time expenses and the
  // repairs of each of them) plus the average of its variable expenses with no typed amount.
  for (const [id, p] of projByBuildingId) {
    p.expRemaining = _round(
      (expensesRollup.owedAheadByBuildingId.get(id) || 0) + p.expVariable
    );
    projOwnerExpProjected += p.expRemaining;
  }
  projOwnerExpProjected = _round(projOwnerExpProjected);
  // Per-building owner-εκσοδα comes from the SAME rollup (same term filter as
  // the headline total) — Step-7 D4: never re-sum owedByTerm separately.
  const ownerEksodaByBuildingId = expensesRollup.owedToDateByBuildingId;

  // Flatten breakdown lines across all months → κατανομές by category /
  // label / owner (each summed over the year). Accumulate WITHOUT per-add
  // rounding, round once at the end, so every κατανομή reconciles to
  // totals.ownerExpenses to the cent. Step-7 D3: a line with no named owner is
  // NOT dropped — it folds into an «(αδιάθετο)» bucket so byOwner still sums to
  // the total. buildingName is NOT keyed here (Step-7 D4: two buildings can
  // share a name); per-building εκσοδα is computed per-_id below instead.
  const UNASSIGNED_OWNER = t_unassignedOwnerLabel();
  const byCategoryRaw = new Map<string, number>();
  const byLabelRaw = new Map<string, number>();
  const byOwnerRaw = new Map<string, number>();
  for (const m of expensesRollup.expensesToDate) {
    for (const ln of (m.breakdown as AnyRecord[]) || []) {
      const owed = Number(ln.owed) || 0;
      if (!(owed > 0)) continue;
      byCategoryRaw.set(ln.category, (byCategoryRaw.get(ln.category) || 0) + owed);
      const lbl = ln.label || ln.category;
      byLabelRaw.set(lbl, (byLabelRaw.get(lbl) || 0) + owed);
      for (const [nm, amt] of _ownerAmountsOfLine(ln)) {
        byOwnerRaw.set(nm, (byOwnerRaw.get(nm) || 0) + amt);
      }
    }
  }

  // ── Repairs: status counts (realm) + cost per building. (Owner-εκσοδα per
  //    building already came from expensesRollup.owedByBuildingId above — no
  //    second computeOwnerEksodaByMonth pass.) ──
  const repairStatus = { planned: 0, inProgress: 0, emergencies: 0 };
  const repairCostByBuilding: Array<{ name: string; cost: number; count: number }> = [];
  for (const b of buildings) {
    let rCost = 0;
    let rCount = 0;
    for (const r of b.repairs || []) {
      if (r.status === 'planned') repairStatus.planned++;
      else if (r.status === 'in_progress') repairStatus.inProgress++;
      if (r.urgency === 'emergency' && r.status !== 'completed' && r.status !== 'cancelled')
        repairStatus.emergencies++;
      const cost = Number(r.actualCost) || Number(r.estimatedCost) || 0;
      if (cost > 0) {
        rCost += cost;
        rCount += 1;
      }
    }
    if (rCost > 0)
      repairCostByBuilding.push({ name: b.name || '', cost: _round(rCost), count: rCount });
  }
  repairCostByBuilding.sort(
    (a, b2) => b2.cost - a.cost || _byText(a.name, b2.name)
  );

  // ── Assemble per-building rows (income by _id + owner εκσοδα by _id + net).
  //    Includes a standalone (building-less) row when it carries money so
  //    Σ rows === realm totals (Step-7 D2). ──
  const perBuilding = buildings.map((b) => {
    const inc = incomeByBuilding.get(String(b._id)) || { collected: 0, owed: 0 };
    const eks = ownerEksodaByBuildingId.get(String(b._id)) || 0;
    const proj = projByBuildingId.get(String(b._id)) || { incomeRemaining: 0, expRemaining: 0 };
    // Projection = collected-to-date + estimate for the remaining months
    // (same basis as ΕΤΗΣΙΑ ΠΡΟΒΟΛΗ + ΑΝΑ ΙΔΙΟΚΤΗΤΗ, so all three reconcile).
    // Full-year projection = collected + owed (arrears) + remaining-months estimate.
    // collected + owed are disjoint by construction (owed = monthDue − payment),
    // so this never double-counts. Dropping owed would leak arrears from the
    // projection (agent-3 review: CHECK 4 FAIL).
    const collectedProjected = _round(inc.collected + inc.owed + proj.incomeRemaining);
    // The same four figures of the year's OWN months. The bracket is what they billed plus the estimate, from
    // ONE accumulation that no payment changes (`settled` is what is paid by now, and follows the money).
    const own = ofYearByBuilding.get(String(b._id)) || { settled: 0, billed: 0 };
    const billedProjected = _round(own.billed + proj.incomeRemaining);
    const ownerExpensesProjected = _round(_round(eks) + proj.expRemaining);
    return {
      buildingId: String(b._id),
      name: b.name || '',
      collected: inc.collected,
      collectedProjected,
      ownerExpenses: _round(eks),
      ownerExpensesProjected,
      net: _round(inc.collected - eks),
      netProjected: _round(collectedProjected - ownerExpensesProjected),
      ofYear: {
        settled: own.settled,
        projected: billedProjected,
        net: _round(own.settled - eks),
        netProjected: _round(billedProjected - ownerExpensesProjected)
      }
    };
  });
  if (
    standalone.collected > 0 ||
    standalone.owed > 0 ||
    ofYearStandalone.billed > 0
  ) {
    perBuilding.push({
      buildingId: '',
      name: t_standaloneLabel(),
      collected: standalone.collected,
      collectedProjected: standalone.collected,
      ownerExpenses: 0,
      ownerExpensesProjected: 0,
      net: standalone.collected,
      netProjected: standalone.collected,
      ofYear: {
        settled: ofYearStandalone.settled,
        // a tenant of no building has no estimate and no owner expense: the bracket is what his months billed
        projected: ofYearStandalone.billed,
        net: ofYearStandalone.settled,
        netProjected: ofYearStandalone.billed
      }
    });
  }

  // ── Per-owner income attribution: tenant payment → property → unit → owners.
  //    Split each tenant's payment proportionally across their properties (by
  //    each property's share of grandTotal), then per unit-owner by %.
  //    BaseRent-only (excl. δαπάνες) tracked separately for the tax calc. ──
  const propIdToOwners = new Map<string, Array<{ name: string; percentage: number }>>();
  for (const b of buildings) {
    for (const u of (b.units || []) as AnyRecord[]) {
      const pid = String(u.propertyId || '');
      if (!pid) continue;
      const owners = (u.owners || []).map((o: AnyRecord) => ({
        name: String(o.name || ''),
        percentage: Math.min(100, Math.max(0, Number(o.percentage) || 0))
      }));
      if (owners.length) propIdToOwners.set(pid, owners);
    }
  }

  const incomeByOwner = new Map<string, number>();
  const owedByOwner = new Map<string, number>();
  const baseRentByOwner = new Map<string, number>();
  const baseRentOwedByOwner = new Map<string, number>();
  // The year's OWN months that have come: what they billed each owner (the row's income billed, divided
  // exactly as its money and its debt are) and the rent part of it, each ONE unrounded accumulation that no
  // payment changes: the brackets are built from these. What is paid by now (`settled`) follows the money
  // and stays outside the brackets.
  const billedByOwner = new Map<string, number>();
  const baseRentBilledByOwner = new Map<string, number>();
  const settledByOwner = new Map<string, number>();
  const baseRentSettledByOwner = new Map<string, number>();

  for (const t of allTenants) {
    const tenantProps = t.properties || [];
    const owedNow = owedNowByTenant.get(t) as Map<number, number>;
    const passThrough = passThroughByTenant.get(t) as ReturnType<typeof _passThroughOfYear>;
    // Two rows of one month share one figure of owedNow: it is attributed once (so is what of
    // the month's money and debt is κοινόχρηστα, which is not income).
    const attributed = new Set<number>();
    const cashAttributed = new Set<number>();
    const ofYearAttributed = new Set<number>();
    // The rows of the year (its payments, and what its months still owe) and the rows of the
    // years before it, which only still owe: their payments are not this year's income.
    const rows: AnyRecord[] = [
      ...(twinsByTenant.get(t)?.rents || []).filter((r: AnyRecord) => _yearOf(r) === year),
      ...(twinsByTenant.get(t)?.ledger || []).filter((r: AnyRecord) => _yearOf(r) < year)
    ];
    for (const rent of rows) {
      const term = Number(rent.term);
      // the INCOME part of the month's money and of its debt
      let payment =
        _yearOf(rent) === year ? Number(rent?.total?.payment) || 0 : 0;
      if (_yearOf(rent) === year && !cashAttributed.has(term)) {
        payment -= passThrough.cashByTerm.get(term) || 0;
        cashAttributed.add(term);
      }
      let monthOwed = 0;
      if (term <= yearEndTerm && !attributed.has(term)) {
        monthOwed = _round(
          (owedNow.get(term) ?? 0) - (passThrough.owedByTerm.get(term) ?? 0)
        );
        attributed.add(term);
      }

      // Skip terms with zero billed (no money flows either direction)
      // (a month's income debt is below zero only where a stored allocation paid a line of a
      // later month while an earlier bill is unpaid: it still counts, as the total does)
      // the year's own month, once: what its rent billed and what of it is paid by now
      let settled = 0;
      let billed = 0;
      if (_yearOf(rent) === year && !ofYearAttributed.has(term)) {
        settled = passThrough.settledByTerm.get(term) ?? 0;
        billed = passThrough.billedByTerm.get(term) ?? 0;
        ofYearAttributed.add(term);
      }
      const countsToday = !(payment <= 0 && monthOwed === 0);
      const countsOfYear = billed > 0;
      if (!countsToday && !countsOfYear) continue;

      // Per-property share of this term's billed total (for proportional split).
      // 1_base.ts pushes charges[] per-property in the same order as the
      // tenant.properties[] array — one slice of charges per property, sized by
      // the number of expenses on that property. Track offset as we iterate.
      const preTaxArr = rent.preTaxAmounts || [];
      const chargesArr = rent.charges || [];
      const perPropBill: Array<{ propertyId: string; baseRent: number; total: number }> = [];
      let billSum = 0;
      let chargeOffset = 0;
      for (let i = 0; i < tenantProps.length; i++) {
        const pid = String(tenantProps[i]?.propertyId || '');
        const base = Number(preTaxArr[i]?.amount) || 0;
        const propExpCount = (tenantProps[i]?.expenses || []).length;
        let chargeSum = 0;
        for (let ci = chargeOffset; ci < chargeOffset + propExpCount && ci < chargesArr.length; ci++) {
          chargeSum += Number(chargesArr[ci]?.amount) || 0;
        }
        chargeOffset += propExpCount;
        const total = base + chargeSum;
        perPropBill.push({ propertyId: pid, baseRent: base, total });
        billSum += total;
      }
      if (billSum <= 0) continue;

      // Distribute the payment AND owed proportionally, then split per owner
      for (const pp of perPropBill) {
        const propFrac = pp.total / billSum;
        const propPayment = payment * propFrac;
        const propOwed = monthOwed * propFrac;
        const baseRentShare = payment > 0 ? payment * (pp.baseRent / billSum) : 0;
        // what is still owed of this month, reduced to rent the way a payment is: by the month's own bill
        const baseRentOwedShare = monthOwed > 0 ? monthOwed * (pp.baseRent / billSum) : 0;
        const propSettled = settled * propFrac;
        const propBilled = billed * propFrac;
        const baseRentSettledShare = settled > 0 ? settled * (pp.baseRent / billSum) : 0;
        const baseRentBilledShare = billed > 0 ? billed * (pp.baseRent / billSum) : 0;
        const owners = propIdToOwners.get(pp.propertyId);
        if (!owners || !owners.length) {
          const key = UNASSIGNED_OWNER;
          if (countsToday) {
            incomeByOwner.set(key, (incomeByOwner.get(key) || 0) + propPayment);
            owedByOwner.set(key, (owedByOwner.get(key) || 0) + propOwed);
            baseRentByOwner.set(key, (baseRentByOwner.get(key) || 0) + baseRentShare);
            baseRentOwedByOwner.set(key, (baseRentOwedByOwner.get(key) || 0) + baseRentOwedShare);
          }
          if (countsOfYear) {
            billedByOwner.set(key, (billedByOwner.get(key) || 0) + propBilled);
            baseRentBilledByOwner.set(key, (baseRentBilledByOwner.get(key) || 0) + baseRentBilledShare);
            settledByOwner.set(key, (settledByOwner.get(key) || 0) + propSettled);
            baseRentSettledByOwner.set(key, (baseRentSettledByOwner.get(key) || 0) + baseRentSettledShare);
          }
          continue;
        }
        const pctSum = owners.reduce((s, o) => s + o.percentage, 0) || 100;
        for (const o of owners) {
          const frac = o.percentage / pctSum;
          const nm = o.name || UNASSIGNED_OWNER;
          if (countsToday) {
            incomeByOwner.set(nm, (incomeByOwner.get(nm) || 0) + propPayment * frac);
            owedByOwner.set(nm, (owedByOwner.get(nm) || 0) + propOwed * frac);
            baseRentByOwner.set(nm, (baseRentByOwner.get(nm) || 0) + baseRentShare * frac);
            baseRentOwedByOwner.set(nm, (baseRentOwedByOwner.get(nm) || 0) + baseRentOwedShare * frac);
          }
          if (countsOfYear) {
            billedByOwner.set(nm, (billedByOwner.get(nm) || 0) + propBilled * frac);
            baseRentBilledByOwner.set(nm, (baseRentBilledByOwner.get(nm) || 0) + baseRentBilledShare * frac);
            settledByOwner.set(nm, (settledByOwner.get(nm) || 0) + propSettled * frac);
            baseRentSettledByOwner.set(nm, (baseRentSettledByOwner.get(nm) || 0) + baseRentSettledShare * frac);
          }
        }
      }
    }
  }

  // ── Tax computation per owner (art. 40 par. 4 ΚΦΕ, year-keyed). ──
  function _rentalIncomeTax(grossBaseRent: number, fiscalYear: number): number {
    const taxable = grossBaseRent * 0.95; // 5% deemed deduction
    if (fiscalYear >= 2026) {
      // N.5246/2025: 15% ≤12k, 25% ≤24k, 35% ≤36k, 45% above
      if (taxable <= 12000) return _round(taxable * 0.15);
      if (taxable <= 24000) return _round(1800 + (taxable - 12000) * 0.25);
      if (taxable <= 36000) return _round(1800 + 3000 + (taxable - 24000) * 0.35);
      return _round(1800 + 3000 + 4200 + (taxable - 36000) * 0.45);
    }
    // ≤2025: 15% ≤12k, 35% ≤35k, 45% above
    if (taxable <= 12000) return _round(taxable * 0.15);
    if (taxable <= 35000) return _round(1800 + (taxable - 12000) * 0.35);
    return _round(1800 + 8050 + (taxable - 35000) * 0.45);
  }

  // ── The estimate of the months to come, divided between each building's owners by what they own ──
  // A building's estimate (what its own bracket above adds) goes to ITS owners. It used to be
  // handed out by the rent each owner had already collected in the year: nobody got any of it
  // before the first payment, and an owner whose tenants pay late got less than he owns.
  //   • income: unit by unit, the way the rent collected and owed above is divided — the unit's
  //     owners by their percentages (normalised as there); a unit weighs what it is estimated to
  //     bring, equally when none brings anything. A unit without owners goes to «Αδιάθετο»
  //     like its rent.
  //   • owner expenses: the months to come by each owner's own slices of THEIR lines; the average of
  //     the variable expenses by the slices of the owners of the apartments that bear it (the empty and
  //     the owner-occupied ones) — the lines the estimate is made of.
  const incomeRemainingByOwner = new Map<string, number>();
  const expensesRemainingByOwner = new Map<string, number>();
  const baseRentRemainingByOwner = new Map<string, number>();
  const _hand = (to: Map<string, number>, owner: string, amount: number) => {
    if (amount > 0) to.set(owner, (to.get(owner) || 0) + amount);
  };
  // The same estimate without the leases' charges on rent: what of it is rent, which is what is taxed.
  const _rentOnlyByPropertyId = new Map(_tenantsByPropertyId);
  for (const [k, v] of _rentOnlyByPropertyId) {
    _rentOnlyByPropertyId.set(k, { ...v, expenses: [] });
  }
  const _ownerSharesOf = (b: AnyRecord) => {
    const units = ((b.units || []) as AnyRecord[]).filter((u) => u.propertyId);
    const estimateOf = (u: AnyRecord, byPropertyId: typeof _tenantsByPropertyId) =>
      BuildingProjection.computeBuildingProjection(
        { units: [u] } as any,
        byPropertyId,
        year,
        _projNow
      ).annualIncomeProjected;
    const unitEstimate = units.map((u) => estimateOf(u, _tenantsByPropertyId));
    const unitRentEstimate = units.map((u) => estimateOf(u, _rentOnlyByPropertyId));
    const estimateSum = unitEstimate.reduce((s, v) => s + v, 0);
    const shares = new Map<string, number>();
    const rentShares = new Map<string, number>();
    units.forEach((u, i) => {
      const weight = estimateSum > 0 ? unitEstimate[i] / estimateSum : 1 / units.length;
      const rentWeight =
        unitEstimate[i] > 0 ? weight * Math.min(1, unitRentEstimate[i] / unitEstimate[i]) : weight;
      const owners = propIdToOwners.get(String(u.propertyId));
      if (!owners || !owners.length) {
        shares.set(UNASSIGNED_OWNER, (shares.get(UNASSIGNED_OWNER) || 0) + weight);
        rentShares.set(UNASSIGNED_OWNER, (rentShares.get(UNASSIGNED_OWNER) || 0) + rentWeight);
        return;
      }
      const pctSum = owners.reduce((s, o) => s + o.percentage, 0) || 100;
      for (const o of owners) {
        const nm = o.name || UNASSIGNED_OWNER;
        shares.set(nm, (shares.get(nm) || 0) + (weight * o.percentage) / pctSum);
        rentShares.set(nm, (rentShares.get(nm) || 0) + (rentWeight * o.percentage) / pctSum);
      }
    });
    if (!shares.size) {
      // a building without a unit has no owner
      shares.set(UNASSIGNED_OWNER, 1);
      rentShares.set(UNASSIGNED_OWNER, 1);
    }
    return { shares, rentShares };
  };
  for (const b of buildings) {
    const proj = projByBuildingId.get(String(b._id));
    const variableLines =
      variableEstimateByBuildingId.get(String(b._id))?.lines || [];
    if (
      !proj ||
      !(
        proj.incomeRemaining > 0 ||
        proj.expRemaining > 0 ||
        variableLines.length > 0
      )
    ) {
      continue;
    }
    const { shares, rentShares } = _ownerSharesOf(b);
    for (const [nm, share] of shares) {
      _hand(incomeRemainingByOwner, nm, proj.incomeRemaining * share);
    }
    for (const [nm, share] of rentShares) {
      _hand(baseRentRemainingByOwner, nm, proj.incomeRemaining * share);
    }
    const ahead = expensesRollup.ownerOwedAheadByBuildingId.get(String(b._id));
    if (ahead) {
      for (const [nm, amount] of ahead) {
        _hand(expensesRemainingByOwner, nm, amount);
      }
    }
    // the average of the variable expenses: each apartment's share of it by the slices of ITS owners.
    // A month's part can be negative (computeVariableEstimate): `_hand` drops what is not above 0.
    for (const ln of variableLines) {
      for (const [nm, amount] of _ownerAmountsOfLine(ln)) {
        if (amount !== 0) {
          expensesRemainingByOwner.set(
            nm,
            (expensesRemainingByOwner.get(nm) || 0) + amount
          );
        }
      }
    }
  }

  // ── Assemble perOwner with all columns ──
  const allOwnerNames = new Set([
    ...byOwnerRaw.keys(),
    ...incomeByOwner.keys(),
    ...owedByOwner.keys(),
    ...incomeRemainingByOwner.keys(),
    ...expensesRemainingByOwner.keys(),
    ...billedByOwner.keys()
  ]);
  const perOwner = [...allOwnerNames]
    .map((ownerName) => {
      const income = _round(incomeByOwner.get(ownerName) || 0);
      const owed = _round(owedByOwner.get(ownerName) || 0);
      const baseRent = baseRentByOwner.get(ownerName) || 0;
      const ownerExpenses = _round(byOwnerRaw.get(ownerName) || 0);
      const tax = _rentalIncomeTax(baseRent, year);
      const net = _round(income - ownerExpenses - tax);
      // Projection = collected + owed + remaining (full year):
      const remaining = _round(incomeRemainingByOwner.get(ownerName) || 0);
      const incomeProjectedTotal = _round(income + owed + remaining);
      const ownerExpensesProjected = _round(expensesRemainingByOwner.get(ownerName) || 0);
      // The tax projection is the rental tax on the base rent collected, still owed and to come
      // (what a bill holds beyond its rent, and the lease's charges in the estimate, are not rent):
      const baseRentProjected =
        baseRent +
        (baseRentOwedByOwner.get(ownerName) || 0) +
        (baseRentRemainingByOwner.get(ownerName) || 0);
      const taxProjected = _rentalIncomeTax(baseRentProjected, year);
      const netProjected = _round(
        incomeProjectedTotal - _round(ownerExpenses + ownerExpensesProjected) - taxProjected
      );
      // The same figures for the year's OWN months. A bracket is what those months BILLED him plus his
      // estimate (one accumulation, no payment in it); the tax bracket is the rule on the rent part of
      // both; the net bracket is the rent bracket less his owner expenses and the tax bracket. What is paid
      // by now (`income`, `tax`, `net`) follows the money. Nothing of the debt of earlier years is in them.
      const settledIncome = _round(settledByOwner.get(ownerName) || 0);
      const billedProjectedTotal = _round(
        (billedByOwner.get(ownerName) || 0) + (incomeRemainingByOwner.get(ownerName) || 0)
      );
      const settledTax = _rentalIncomeTax(baseRentSettledByOwner.get(ownerName) || 0, year);
      const billedTaxProjected = _rentalIncomeTax(
        (baseRentBilledByOwner.get(ownerName) || 0) +
          (baseRentRemainingByOwner.get(ownerName) || 0),
        year
      );
      return {
        ownerName,
        income,
        incomeProjected: incomeProjectedTotal,
        ownerExpenses,
        ownerExpensesProjected: _round(ownerExpenses + ownerExpensesProjected),
        tax,
        taxProjected,
        net,
        netProjected,
        ofYear: {
          income: settledIncome,
          incomeProjected: billedProjectedTotal,
          tax: settledTax,
          taxProjected: billedTaxProjected,
          net: _round(settledIncome - ownerExpenses - settledTax),
          netProjected: _round(
            billedProjectedTotal -
              _round(ownerExpenses + ownerExpensesProjected) -
              billedTaxProjected
          )
        }
      };
    })
    .sort((a, b) => b.income - a.income || _byText(a.ownerName, b.ownerName));

  const toSortedArr = (m: Map<string, number>) =>
    Array.from(m.entries())
      .map(([label, amount]) => ({ label, amount: _round(amount) }))
      .sort((a, b) => b.amount - a.amount || _byText(a.label, b.label));

  res.json({
    year,
    isCurrentYear,
    // ACTUALS — every figure reconciles by construction (Step-7 D1/D2/D3/D4):
    //  income  = Σ per-tenant term-based collected = Σ(perBuilding+standalone)
    //  εκσοδα  = _expensesRollup owed = Σ per-building eksoda = Σ κατανομές
    totals: {
      income: incomeCollected,
      incomeOwed,
      // what the tenants pay for the buildings' shared expenses: not income, shown apart. «estimate»
      // is what the stored months to come of the year will bill on it.
      passThrough: {
        received: _round(passThroughTotal.received),
        owed: _round(passThroughTotal.owed),
        estimate: _round(passThroughTotal.estimate)
      },
      // What the year's OWN months hold: the rent they billed, paid by now (`settled`) and still unpaid
      // (`left`); the same for the κοινόχρηστα; and, outside the year's total, what tenants still owe
      // from the years before. `income`, `incomeOwed` and `passThrough` above stay what they were.
      ofYear: {
        settled: ofYearTotal.settled,
        left: ofYearTotal.left,
        passThrough: {
          settled: ofYearTotal.passThrough.settled,
          left: ofYearTotal.passThrough.left
        },
        earlierYears: ofYearTotal.earlierYears
      },
      chargesOnRent: _round(chargesOnRentCollected),
      ownerExpenses: _round(expensesRollup.totalToDate),
      ownerExpensesPaid: _round(expensesRollup.totalYearPaid),
      net: _round(incomeCollected - expensesRollup.totalToDate),
      projection: {
        incomeEstimate: projIncomeProjected,
        ownerExpensesEstimate: projOwnerExpProjected
      }
    },
    // Ordered Jan→Dec (month 1..12). Parses each MMYYYY key's leading MM so the
    // client renders in calendar order regardless of object-key iteration order
    // (the fake Apr→Sep gap was integer-key sort of "10.."/"11.."/"12.."). Each
    // slot carries income (collected) AND expense (owed) so it's a real cash-flow.
    monthly: (() => {
      const expByNum = new Map<number, number>();
      for (const m of expensesRollup.expenses) {
        const mn = Number(String(m.month).slice(0, 2)); // "MMYYYY" → MM
        expByNum.set(mn, (m.notPaid || 0) + (m.paid || 0));
      }
      return Array.from({ length: 12 }, (_v, i) => {
        const mn = i + 1;
        return {
          month: mn,
          income: _round(incomeByMonthNum.get(mn) || 0),
          expense: _round(expByNum.get(mn) || 0)
        };
      });
    })(),
    perBuilding,
    perOwner,
    katanomes: {
      byCategory: toSortedArr(byCategoryRaw),
      byLabel: toSortedArr(byLabelRaw).slice(0, 8),
      // εκσοδα per building keyed by _id → name (Step-7 D4: name is not unique;
      // two same-named buildings stay distinct rows/slices here).
      byBuilding: perBuilding
        .filter((b) => b.buildingId && b.ownerExpenses > 0)
        .map((b) => ({ label: b.name, amount: b.ownerExpenses }))
        .sort((a, b) => b.amount - a.amount || _byText(a.label, b.label)),
      byOwner: toSortedArr(byOwnerRaw)
    },
    arrears: arrears
      .sort((a, b) => b.owed - a.owed || _byText(a.name, b.name))
      .slice(0, 10),
    repairs: {
      status: repairStatus,
      byBuilding: repairCostByBuilding
    }
  });
}

// Labels for the two synthetic buckets (kept out of i18n JSON churn; the API
// returns display text directly, matching how ownerName/buildingName are
// returned as text elsewhere in this payload).
function t_unassignedOwnerLabel(): string {
  return 'Αδιάθετο';
}
function t_standaloneLabel(): string {
  return 'Χωρίς κτίριο';
}
