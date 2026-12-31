import * as Contract from './contract.js';
import * as FD from './frontdata.js';
import { _attachTenantGroupsToBuildings } from './occupantmanager.js';
import { buildingLineKey } from './chargecarry.js';
import {
  Collections,
  logger,
  Service,
  ServiceError
} from '@microrealestate/common';
import type { ReqNoParams, ReqWithId, ReqWithIdTerm, ReqWithYearMonth, Res } from '../types/requests.js';
import axios from 'axios';
import crypto from 'crypto';
import moment from 'moment';
import { monthYear, monthYearAccusative, num } from '../utils/greektext.js';
import { orgNow } from '../utils/orgclock.js';
import { refusal } from '../utils/refusal.js';
import type { CollectionTypes } from '@microrealestate/types';
import {
  validateObjectId,
  validateFiniteNumber,
  validateArrayMaxLength,
  validateDateString,
  validateTerm,
  validateEnum,
  validateStringLength
} from '../validators.js';

// Wave-24 B6: payment.type accepted any string (e.g. "BITCOIN"). Restrict to
// the canonical set the UI offers.
const PAYMENT_TYPES = ['cash', 'transfer', 'levy', 'cheque', ''] as const;

// Wave-25: payment-by-category allocation. Categories map to the rent
// breakdown the landlord sees in the UI (Ενοίκιο / Κοινόχρηστα / etc.).
// `payment.allocation` is optional — when omitted, the server treats the
// payment as auto-spread. When present, sum(allocation amounts) must
// equal payment.amount; categories must be in this set.
//
// Legacy values 'rent' / 'expenses' / 'repairs' / 'vat' /
// 'previousBalance' / 'extracharge' are accepted for backwards-compat
// with payments persisted before B1 (line-item allocation rollout).
// New writes from the dialog use the line-item set: 'rent' /
// 'propertyCharge' / 'buildingCharge' / 'repair' / 'vat' /
// 'previousBalance' / 'extracharge', paired with a stable lineKey that
// identifies the source array entry.
const PAYMENT_CATEGORIES = [
  'rent',
  'propertyCharge',
  'buildingCharge',
  'repair',
  'expenses', // legacy: charges + non-repair buildingCharges aggregated
  'repairs', // legacy: repair-typed buildingCharges aggregated
  'vat',
  'previousBalance',
  'extracharge'
] as const;

type AnyRecord = Record<string, any>;

const _round = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

/**
 * B1: per-LINE-ITEM owed for a single rent. Each entry corresponds to one
 * persisted line in the rent's underlying arrays (rent.preTaxAmounts /
 * rent.charges / rent.buildingCharges) plus the scalar carry-forward and
 * settlement fields (vat / previousBalance / extracharge).
 *
 * Shape per entry:
 *   {
 *     category: 'rent' | 'propertyCharge' | 'buildingCharge' |
 *               'repair' | 'vat' | 'previousBalance' | 'extracharge',
 *     lineKey:  '<sourceArray>:<index>'  // e.g. 'preTax:0', 'charges:1',
 *                                          // 'building:0' (non-repair),
 *                                          // 'building:2' (repair),
 *                                          // 'vat', 'previousBalance',
 *                                          // 'extracharge'
 *     description: string,
 *     amount: number,
 *     type?: string,         // present on building lines (insurance/water/...)
 *     buildingName?: string  // present on building lines
 *   }
 *
 * `lineKey` is the stable identifier used by payment.allocation[i].lineKey
 * to attribute payment back to the exact line it pays. Indexes refer to
 * the rent's source arrays at the moment payment is recorded; rents are
 * frozen once paid (Contract.payTerm preserves them) so the key remains
 * valid for that rent's lifetime.
 *
 * Auto-spread uses this list (in array order) to fill oldest debt classes
 * first; explicit allocations from the dialog reference lineKey directly.
 */
type OwedLine = {
  category:
    | 'rent'
    | 'propertyCharge'
    | 'buildingCharge'
    | 'repair'
    | 'vat'
    | 'previousBalance'
    | 'extracharge';
  lineKey: string;
  description: string;
  amount: number;
  type?: string;
  buildingName?: string;
};

export function _computeOwedLines(rent: AnyRecord): OwedLine[] {
  const lines: OwedLine[] = [];
  // Carry-forward from prior month: must be paid first per AUTO_SPREAD_ORDER.
  const balance = Math.max(0, Number(rent?.total?.balance) || 0);
  if (balance > 0.005) {
    lines.push({
      category: 'previousBalance',
      lineKey: 'previousBalance',
      description: 'Previous balance',
      amount: _round(balance)
    });
  }
  // Rent (preTaxAmounts) — typically one entry per property, but data
  // model allows multiple.
  const preTax = Array.isArray(rent?.preTaxAmounts)
    ? rent.preTaxAmounts
    : [];
  preTax.forEach((p: AnyRecord, i: number) => {
    const amount = _round(Number(p?.amount) || 0);
    if (amount <= 0.005) return;
    lines.push({
      category: 'rent',
      lineKey: `preTax:${i}`,
      description: String(p?.description || 'Rent'),
      amount
    });
  });
  // Property-level surcharges (rent.charges) — rent-side line items
  // sourced from tenant.properties[].expenses[].title.
  const charges = Array.isArray(rent?.charges) ? rent.charges : [];
  charges.forEach((c: AnyRecord, i: number) => {
    const amount = _round(Number(c?.amount) || 0);
    if (amount <= 0.005) return;
    lines.push({
      category: 'propertyCharge',
      lineKey: `charges:${i}`,
      description: String(c?.description || 'Charge'),
      amount
    });
  });
  // Building charges — split by type. Non-repair = κοινόχρηστα,
  // type==='repair' = επισκευές. Each line gets its own row.
  const buildingCharges = Array.isArray(rent?.buildingCharges)
    ? rent.buildingCharges
    : [];
  const expenseLines: { line: OwedLine; source: AnyRecord }[] = [];
  buildingCharges.forEach((c: AnyRecord, i: number) => {
    const amount = _round(Number(c?.amount) || 0);
    if (amount <= 0.005) return;
    const isRepair = c?.type === 'repair';
    const line: OwedLine = {
      category: isRepair ? 'repair' : 'buildingCharge',
      // `building:<i>` for a line of the month itself, as always; a share carried in
      // from an earlier month is named by what it is (see `buildingLineKey`).
      lineKey: buildingLineKey(c, i),
      description: String(c?.description || 'Building charge'),
      amount,
      type: c?.type ? String(c.type) : undefined,
      buildingName: c?.buildingName ? String(c.buildingName) : undefined
    };
    lines.push(line);
    if (!isRepair) expenseLines.push({ line, source: c });
  });
  // VAT — aggregated scalar (sum of vats[] entries or rent.total.vat).
  const sumAmounts = (arr: any) =>
    Array.isArray(arr)
      ? arr.reduce(
          (s: number, x: AnyRecord) => s + (Number(x?.amount) || 0),
          0
        )
      : 0;
  const vat = _round(Number(rent?.total?.vat) || sumAmounts(rent?.vats));
  if (vat > 0.005) {
    lines.push({
      category: 'vat',
      lineKey: 'vat',
      description: 'VAT',
      amount: vat
    });
  }
  // Extracharge — settlement-origin debts, aggregated scalar.
  const extracharge = _round(sumAmounts(rent?.debts));
  if (extracharge > 0.005) {
    lines.push({
      category: 'extracharge',
      lineKey: 'extracharge',
      description: 'Extra charge',
      amount: extracharge
    });
  }
  // A NEGATIVE building line (a credit: a building's bill fell after the month it
  // is for had closed) is no line to pay. Each credit line comes FIRST off the month's
  // positive expense lines of its own unit and expense (L1B-OWNEXP: `_ownExpenseFirst`);
  // what is left of the credits, off the month's positive expense lines in stored order.
  // A line brought to 0 is not listed. A repair line is never a credit. What the
  // expense lines cannot absorb is a credit like one
  // carried in, and the server takes that off no line (D-8: a payment is attributed
  // to the month's lines, credit or no credit; the dashboard reads those). The payment
  // window does the same with the expense lines and then reads the rest as it reads a
  // carried credit (paymentAllocation.js `_ownLines`): keep the two in step
  // (creditLine.cases.json).
  const lineCredit = _negativeExpenseSum(buildingCharges);
  if (lineCredit <= 0.005) return lines;
  let credit = _round(
    lineCredit - _ownExpenseFirst(expenseLines, buildingCharges)
  );
  for (const line of lines.filter((l) => l.category === 'buildingCharge')) {
    if (credit <= 0.005) break;
    const used = _round(Math.min(credit, line.amount));
    line.amount = _round(line.amount - used);
    credit = _round(credit - used);
  }
  return lines.filter((l) => l.amount > 0.005);
}

// L1B-OWNEXP: each negative expense line (in stored order) taken off the month's positive expense
// lines of the SAME unit and the SAME expense (`propertyId` and `expenseId`; a line without them
// matches none), in stored order among them, as far as they go. Returns what was taken in all;
// the rest of the credit is taken as before. A pair with the window (paymentAllocation.js
// `_ownExpenseFirst`) and the twin (incomeparts.ts `_twinOf`).
function _ownExpenseFirst(
  expenseLines: { line: OwedLine; source: AnyRecord }[],
  buildingCharges: AnyRecord[]
): number {
  const keyOf = (c: AnyRecord) =>
    c?.propertyId && c?.expenseId
      ? JSON.stringify([String(c.propertyId), String(c.expenseId)])
      : null;
  let used = 0;
  for (const c of buildingCharges) {
    if (c?.type === 'repair') continue;
    const amount = _round(Number(c?.amount) || 0);
    const key = keyOf(c);
    if (amount >= -0.005 || key === null) continue;
    let left = _round(-amount);
    for (const { line, source } of expenseLines) {
      if (left <= 0.005) break;
      if (keyOf(source) !== key) continue;
      const take = _round(Math.min(left, line.amount));
      line.amount = _round(line.amount - take);
      left = _round(left - take);
      used = _round(used + take);
    }
  }
  return used;
}

// The credit a month's negative expense lines hold (a positive figure; repairs never).
function _negativeExpenseSum(buildingCharges: AnyRecord[]): number {
  return buildingCharges.reduce((sum: number, c: AnyRecord) => {
    if (c?.type === 'repair') return sum;
    const amount = _round(Number(c?.amount) || 0);
    return amount < -0.005 ? _round(sum - amount) : sum;
  }, 0);
}

/**
 * Express-settle NET owed for a rent, mirroring the drawer exactly
 * (webapps/landlord/src/utils/expressOwed.js — keep the two in step):
 *   monthly  = grandTotal − carried DEBT  [discount already netted into grandTotal]
 *   previous = carried debt (carry-in arrears)
 * A carried CREDIT (balance < 0) is not split off: it has already paid for part of
 * the month, so it stays inside grandTotal and the month is asked only for the rest.
 * Taking it out again recorded a payment nobody made on a month the credit covered.
 * Then subtract what is ALREADY PAID (rent.total.payment), carry-in first then
 * monthly — so the express amount equals what the user saw in the dialog, NOT
 * the gross owed-line sum (which over-charged every discounted / partially-paid
 * tenant — round-1 H1/H6 + round-2 C1/C2). Pure + exported for unit tests.
 */
export function _expressNetOwed(targetRent: AnyRecord): {
  monthlyOwed: number;
  previousOwed: number;
} {
  const grandTotal = Number(targetRent?.total?.grandTotal) || 0;
  const balance = Number(targetRent?.total?.balance) || 0;
  let monthlyOwed = Math.max(0, _round(grandTotal - Math.max(0, balance)));
  let previousOwed = Math.max(0, _round(balance));
  let paidSoFar = Math.max(0, Number(targetRent?.total?.payment) || 0);
  if (paidSoFar > 0 && previousOwed > 0) {
    const used = Math.min(paidSoFar, previousOwed);
    previousOwed = _round(previousOwed - used);
    paidSoFar = _round(paidSoFar - used);
  }
  if (paidSoFar > 0 && monthlyOwed > 0) {
    const used = Math.min(paidSoFar, monthlyOwed);
    monthlyOwed = _round(monthlyOwed - used);
  }
  // A credit line larger than the month's own lines leaves the month owing less than
  // it carries in (300 + 20 − 350 beside a debt of 100: 70 is due): what is recorded
  // never exceeds the month's total due. A rent without one is untouched. A PAIR with
  // the drawer's cap (webapps/landlord/src/utils/expressOwed.js), operand for operand
  // on the rounded figures: change one, change the other.
  const buildingCharges = Array.isArray(targetRent?.buildingCharges)
    ? targetRent.buildingCharges
    : [];
  if (_negativeExpenseSum(buildingCharges) > 0.005) {
    const due = Math.max(
      0,
      _round(grandTotal - Math.max(0, Number(targetRent?.total?.payment) || 0))
    );
    previousOwed = Math.min(previousOwed, Math.max(0, _round(due - monthlyOwed)));
  }
  return { monthlyOwed: _round(monthlyOwed), previousOwed: _round(previousOwed) };
}

/**
 * B1: auto-spread that emits per-LINE allocations.
 * Walks the OwedLine list (which is already in AUTO_SPREAD_ORDER:
 * previousBalance → rent → propertyCharge → buildingCharge → repair →
 * vat → extracharge by virtue of the order _computeOwedLines pushes
 * them) and fills each line up to its owed amount until the payment is
 * exhausted.
 */
export function _computeAutoSpreadLines(
  amount: number,
  lines: OwedLine[]
): { category: string; lineKey: string; amount: number }[] {
  let remaining = _round(amount);
  const out: { category: string; lineKey: string; amount: number }[] = [];
  for (const line of lines) {
    if (remaining <= 0) break;
    const apply = _round(Math.min(remaining, line.amount));
    if (apply > 0) {
      out.push({
        category: line.category,
        lineKey: line.lineKey,
        amount: apply
      });
      remaining = _round(remaining - apply);
    }
  }
  return out;
}

async function _findOccupants(
  realm: CollectionTypes.Realm | null | undefined,
  tenantId?: string | null,
  startTerm?: number,
  endTerm?: number
): Promise<AnyRecord[]> {
  const filter: AnyRecord = {
    $query: {
      $and: [{ realmId: realm!._id }]
    }
  };
  if (tenantId) {
    filter['$query']['$and'].push({ _id: tenantId });
  }
  if (startTerm && endTerm) {
    filter['$query']['$and'].push({ 'rents.term': { $gte: startTerm } });
    filter['$query']['$and'].push({ 'rents.term': { $lte: endTerm } });
  } else if (startTerm) {
    filter['$query']['$and'].push({ 'rents.term': startTerm });
  }

  const dbTenants: AnyRecord[] = await Collections.Tenant.find(filter.$query)
    .sort({
      name: 1
    })
    .lean();

  return dbTenants.map((tenant) => {
    tenant._id = String(tenant._id);
    // Wave-26 round-3e: stash the FULL rent ledger on _allRents BEFORE
    // we filter `tenant.rents` by date range. The carry-forward status
    // resolver in frontdata.toRentData walks `allRents` to detect
    // whether a partial-paid month is later closed by a catch-up
    // overpayment; if we hand it just the filtered slice (e.g. one
    // month for /rents/{year}/{month}), the running deficit calculation
    // sees only that month's bill and spuriously concludes the rent is
    // settled — flipping a partiallypaid row to "paid" in the UI.
    tenant._allRents = tenant.rents;
    if (startTerm && endTerm) {
      tenant.rents = tenant.rents.filter(
        (rent: AnyRecord) => rent.term >= startTerm && rent.term <= endTerm
      );
    } else if (startTerm) {
      tenant.rents = tenant.rents.filter(
        (rent: AnyRecord) => rent.term === startTerm
      );
    }
    return tenant;
  });
}

async function _getEmailStatus(
  authorizationHeader: string | undefined,
  locale: string | undefined,
  realm: CollectionTypes.Realm | null | undefined,
  startTerm: number,
  endTerm?: number
): Promise<AnyRecord> {
  const { DEMO_MODE, EMAILER_URL } =
    Service.getInstance().envConfig.getValues();
  try {
    let emailEndPoint = `${EMAILER_URL}/status/${startTerm}`;
    if (endTerm) {
      emailEndPoint = `${EMAILER_URL}/status/${startTerm}/${endTerm}`;
    }
    const response = await axios.get(emailEndPoint, {
      headers: {
        authorization: authorizationHeader,
        organizationid: String(realm!._id),
        'Accept-Language': locale
      }
    });
    logger.debug(response.data);
    return response.data.reduce((acc: AnyRecord, status: AnyRecord) => {
      const data = {
        sentTo: status.sentTo,
        sentDate: status.sentDate
      };
      if (!acc[status.recordId]) {
        acc[status.recordId] = { [status.templateName]: [] };
      }
      let documents = acc[status.recordId][status.templateName];
      if (!documents) {
        documents = [];
        acc[status.recordId][status.templateName] = documents;
      }
      documents.push(data);
      return acc;
    }, {});
  } catch (error: any) {
    logger.error(`Failed to get email status: ${error.message || error}`);
    if (DEMO_MODE) {
      logger.info('email status fallback workflow activated in demo mode');
      return {};
    } else {
      throw new ServiceError(
        error.response?.data?.message || 'Failed to fetch email status',
        error.response?.status || 500
      );
    }
  }
}

export function overviewOf(rents: AnyRecord[]): AnyRecord {
  const overview: AnyRecord = {
    countAll: 0,
    countPaid: 0,
    countPartiallyPaid: 0,
    countNotPaid: 0,
    countOwing: 0,
    totalToPay: 0,
    totalPaid: 0,
    totalNotPaid: 0,
    // Wave-26 round-3r: sum of carry-in arrears across all tenants for
    // this month, surfaced on the /rents KPI tile as
    // "Οφειλές (προηγ. οφειλές: XXX)". Reads frontdata's `rent.balance`
    // (which is positive when tenant is in credit, negative when in
    // arrears coming into this month).
    totalCarriedBalance: 0
  };
  // Wave-26 round-3o: trust the per-rent status that frontdata.toRentData
  // computes. The previous classifier `totalAmount <= 0 || newBalance >= 0
  // → paid` desynced from the row UI's status (set in frontdata.ts:217-247),
  // because that one accounts for carry-forward retroactive settlement and
  // direct-pay coverage, but the overview's raw-field heuristic does not.
  // Result on past months: a partially-paid row would render with a yellow
  // status dot but the header KPI counted them as 'paid' (and partial flag
  // hid because countPartiallyPaid was 0). Now both surfaces share one
  // source of truth.
  rents.reduce((acc: AnyRecord, rent: AnyRecord) => {
    if (rent.status === 'paid') {
      acc.countPaid++;
    } else if (rent.status === 'partiallypaid') {
      acc.countPartiallyPaid++;
    } else {
      acc.countNotPaid++;
    }
    acc.countAll++;
    acc.totalToPay += rent.totalToPay;
    acc.totalPaid += rent.payment;
    acc.totalNotPaid -= rent.newBalance < 0 ? rent.newBalance : 0;
    // the rents whose remainder is in totalNotPaid, whatever their status
    if (rent.newBalance < -0.005) {
      acc.countOwing++;
    }
    // Wave-26 round-3s: carry-in arrears. Convention in this codebase
    // is `rent.balance > 0` means tenant owes from prior months
    // (carry-in debt). Round-3r had this inverted as `< 0` which is
    // why the KPI parens never rendered.
    if (rent.balance > 0) {
      acc.totalCarriedBalance += rent.balance;
    }
    return acc;
  }, overview);
  return overview;
}

async function _getRentsDataByTerm(
  authorizationHeader: string | undefined,
  locale: string | undefined,
  realm: CollectionTypes.Realm | null | undefined,
  currentDate: moment.Moment,
  frequency: moment.unitOfTime.StartOf,
  // (WHOPAID) false: the e-mail status is not read (the bot has no user token); nothing else changes
  withEmailStatus = true
): Promise<AnyRecord> {
  const startTerm = Number(currentDate.startOf(frequency).format('YYYYMMDDHH'));
  const endTerm = Number(currentDate.endOf(frequency).format('YYYYMMDDHH'));

  const [dbOccupants, emailStatus = {}] = await Promise.all([
    _findOccupants(realm, null, startTerm, endTerm),
    withEmailStatus
      ? _getEmailStatus(
          authorizationHeader,
          locale,
          realm,
          startTerm,
          endTerm
        ).catch((e) => logger.error(String(e)))
      : undefined
  ]);

  const rents = (dbOccupants as AnyRecord[]).reduce(
    (acc: AnyRecord[], occupant: AnyRecord) => {
      // Wave-17 B3: pass the full ledger so a past partiallypaid rent gets
      // promoted to 'paid' on the dashboard once a later overpayment has
      // cleared the running deficit.
      const allRents = occupant._allRents || occupant.rents;
      // Wave-26: build a lightweight per-rent priorRents summary so the
      // /rents UI's "Previous balance" tooltip can show a per-month
      // breakdown of where the carry-in came from. Only includes terms
      // that have a non-zero new-balance (i.e. months that actually
      // contributed to the carry-in), capped at 24 months back so the
      // payload doesn't bloat for long-running tenants.
      const priorRentsByTerm: Record<string, AnyRecord[]> = {};
      for (const rent of occupant.rents) {
        const t = Number(rent.term);
        if (t < startTerm || t > endTerm) continue;
        const priors = (allRents as AnyRecord[])
          .filter((r) => Number(r.term) < t)
          .slice(-24)
          .map((r) => {
            const grandTotal = Number(r.total?.grandTotal) || 0;
            const paid = Number(r.total?.payment) || 0;
            return {
              term: r.term,
              newBalance: paid - grandTotal
            };
          })
          // Drop fully-settled months so the tooltip only shows the rents
          // that actually contributed to the carry-in.
          .filter((r) => Math.abs(r.newBalance) >= 0.005);
        priorRentsByTerm[String(rent.term)] = priors;
      }
      acc.push(
        ...occupant.rents
          .filter(
            (rent: AnyRecord) => rent.term >= startTerm && rent.term <= endTerm
          )
          .map((rent: AnyRecord) => {
            const enriched = FD.toRentData(
              rent,
              occupant,
              (emailStatus as AnyRecord)?.[occupant._id],
              allRents
            );
            enriched.priorRents = priorRentsByTerm[String(rent.term)] || [];
            return enriched;
          })
      );
      return acc;
    },
    []
  );

  const overview = overviewOf(rents);

  return { overview, rents };
}

/**
 * Wave-26 round-3r: bulk "express εξόφληση" endpoint. Records ONE
 * transfer payment per tenant for whatever combination of monthly +
 * previousBalance the caller wants paid, all dated today.
 *
 * Body shape:
 *   {
 *     items: [
 *       { tenantId, term, monthly?: boolean, previousBalance?: boolean }
 *     ]
 *   }
 *
 * Server resolves each item against the live rent doc (so the caller
 * can't pass an arbitrary amount). Validation is per-item — invalid
 * items abort the whole batch (no partial writes). All writes go
 * through _updateByTerm which already runs Contract.payTerm atomically.
 *
 * Performance: the `items` array is typically <= 30 (one per tenant).
 * We sequentialise per-item to keep the rent computation pipeline's
 * per-tenant idempotency intact; parallel writes against the same
 * tenant could clobber each other.
 */
export async function bulkExpressPayment(req: ReqNoParams, res: Res) {
  const realm = req.realm;
  const authorizationHeader = req.headers.authorization;
  const locale = req.headers['accept-language'] as string | undefined;
  const body = (req.body || {}) as AnyRecord;
  const items = Array.isArray(body.items) ? body.items : [];

  if (items.length === 0) {
    throw new ServiceError('items required', 422);
  }
  if (items.length > 50) {
    throw refusal(
      `Η έξπρες εξόφληση γίνεται για έως 50 ενοικιαστές τη φορά (επιλέξατε ${num(items.length, 0)}).`,
      422
    );
  }

  // Validate every item up-front so a bad row aborts the batch before
  // any write happens.
  // Round-1 audit M9: two items for the SAME tenant fan out as concurrent
  // __v-guarded writes against one stale baseline — one wins, the other 409s
  // and its valid payment is dropped. The shipped dialog emits one item per
  // tenant, so a duplicate is always a client/caller bug; reject it fail-fast
  // (same style as the surrounding validations) instead of silently losing money.
  const _seenTenants = new Set<string>();
  items.forEach((it: AnyRecord, idx: number) => {
    validateObjectId(it?.tenantId, `items[${idx}].tenantId`);
    const _tid = String(it?.tenantId);
    if (_seenTenants.has(_tid)) {
      throw new ServiceError(
        `items[${idx}] duplicate tenant in batch (a tenant may appear at most once)`,
        422
      );
    }
    _seenTenants.add(_tid);
    validateTerm(String(it?.term || ''), `items[${idx}].term`);
    if (
      typeof it?.monthly !== 'boolean' &&
      typeof it?.previousBalance !== 'boolean'
    ) {
      throw new ServiceError(
        `items[${idx}] must request monthly or previousBalance`,
        422
      );
    }
    if (it?.monthly === false && it?.previousBalance === false) {
      throw new ServiceError(
        `items[${idx}] selects nothing to pay`,
        422
      );
    }
  });

  const todayDDMMYYYY = orgNow().format('DD/MM/YYYY');

  // Wave-26 round-3r perf: prefetch all tenants in ONE query instead
  // of N round-trips inside the loop. For 30-tenant batches this turns
  // ~30 × RTT into 1 × RTT.
  const tenantIds = items.map((it: AnyRecord) => String(it.tenantId));
  const tenants = (await Collections.Tenant.find({
    _id: { $in: tenantIds },
    realmId: realm!._id
  }).lean()) as AnyRecord[];
  const tenantById = new Map(tenants.map((t) => [String(t._id), t]));

  // Build paymentData payloads first (sync, no I/O) — surfaces missing-
  // tenant errors before any write. After validation succeeds for all
  // items we fan out the writes in parallel via Promise.all; each
  // _updateByTerm operates on a different tenant doc so there is no
  // cross-tenant contention.
  const writePlans: Array<{
    tenantId: string;
    term: string;
    amount: number;
    paymentData: AnyRecord;
    snapshotVersion: number | undefined;
  } | null> = items.map((it: AnyRecord, idx: number) => {
    const tenantId = String(it.tenantId);
    const term = String(it.term);

    const tenant = tenantById.get(tenantId);
    if (!tenant) {
      throw new ServiceError(`items[${idx}] tenant not found`, 404);
    }

    const targetRent = (tenant.rents || []).find(
      (r: AnyRecord) => Number(r.term) === Number(term)
    );
    if (!targetRent) {
      throw new ServiceError(
        `items[${idx}] rent for term not found`,
        404
      );
    }

    // B1: line-based owed for express settlement. Split into the
    // previousBalance line vs everything else so the caller can opt in
    // to settling either or both.
    const allLines = _computeOwedLines(targetRent);
    const monthLines = allLines.filter(
      (l) => l.category !== 'previousBalance'
    );
    const previousLine = allLines.find(
      (l) => l.category === 'previousBalance'
    );
    // monthLines / previousLine (gross) are used ONLY to build the per-line
    // allocation SHAPE. The RECORDED amount is the NET remaining from
    // _expressNetOwed (discount-netted, minus already-paid) so it equals what
    // the dialog showed — recording the gross sum over-charged every discounted
    // / partially-paid tenant (round-1 H1/H6 + round-2 C1/C2).
    const { monthlyOwed, previousOwed } = _expressNetOwed(targetRent);
    let amount = 0;
    const allocation: {
      category: string;
      lineKey?: string;
      amount: number;
    }[] = [];

    if (it.monthly === true && monthlyOwed > 0) {
      amount = _round(amount + monthlyOwed);
      // Spread the NET monthly amount across the gross month-lines in order,
      // capped per line, so the allocation never exceeds the recorded amount.
      let toSpread = monthlyOwed;
      monthLines.forEach((l) => {
        if (toSpread <= 0.005 || l.amount <= 0.005) return;
        const a = _round(Math.min(toSpread, l.amount));
        allocation.push({ category: l.category, lineKey: l.lineKey, amount: a });
        toSpread = _round(toSpread - a);
      });
    }
    if (it.previousBalance === true && previousOwed > 0 && previousLine) {
      amount = _round(amount + previousOwed);
      allocation.push({
        category: 'previousBalance',
        lineKey: previousLine.lineKey,
        amount: previousOwed
      });
    }

    if (amount <= 0) {
      // Nothing actually owed for the requested categories — skip
      // silently so a partially-owed batch doesn't fail because one
      // tenant is already paid.
      return null;
    }

    // PRESERVE existing payments. _updateByTerm REPLACES settlements.payments
    // with paymentData.payments, so the express payload MUST carry the prior
    // payments (mapped to persisted shape) or it destroys a recorded payment
    // (round-2 C1). Mirror the normal dialog's `[...savedPayments, ...drafts]`.
    const existingPayments = (
      Array.isArray(targetRent?.payments) ? targetRent.payments : []
    ).map((p: AnyRecord) => ({
      amount: Number(p?.amount) || 0,
      date: p?.date || '',
      type: p?.type || 'transfer',
      reference: p?.reference || '',
      description: p?.description || '',
      allocation: Array.isArray(p?.allocation) ? p.allocation : [],
      promo: Number(p?.promo) || 0,
      notepromo: p?.notepromo || '',
      extracharge: Number(p?.extracharge) || 0,
      noteextracharge: p?.noteextracharge || ''
    }));

    const paymentData: AnyRecord = {
      _id: tenantId,
      month: Number(term.slice(4, 6)),
      year: Number(term.slice(0, 4)),
      payments: [
        ...existingPayments,
        {
          amount,
          date: todayDDMMYYYY,
          type: 'transfer',
          reference: '',
          allocation
        }
      ],
      promo: 0,
      extracharge: 0
    };

    // The payments above are built from the copy of the tenant read at the top of
    // this request, and _updateByTerm REPLACES the stored list with them. Keep the
    // version of that copy so the write is refused (409) when the tenant was saved
    // in between — otherwise _updateByTerm guards with its OWN later read, sees no
    // conflict, and a payment recorded meanwhile is deleted.
    return {
      tenantId,
      term,
      amount,
      paymentData,
      snapshotVersion: tenant.__v
    };
  });

  const live = writePlans.filter(
    (p): p is NonNullable<typeof p> => p != null
  );
  // E18: switch from Promise.all (one rejection → entire batch rejects;
  // earlier successful writes are already persisted but the client gets
  // a 5xx with no breakdown) to Promise.allSettled. The N writes are
  // independent (different tenants) so partial-success is the correct
  // semantic — surface the per-item outcome so the client can toast a
  // partial-skip message and the user can retry only the failed rows.
  const writeOutcomes = await Promise.allSettled(
    live.map((p) =>
      _updateByTerm(authorizationHeader, locale, realm, p.term, p.paymentData, {
        version: p.snapshotVersion
      })
    )
  );
  const _liveErrorByKey = new Map<string, string>();
  writeOutcomes.forEach((outcome, idx) => {
    if (outcome.status === 'rejected') {
      const p = live[idx];
      _liveErrorByKey.set(`${p.tenantId}:${p.term}`, String(
        outcome.reason?.message || outcome.reason
      ));
    }
  });

  res.json({
    results: writePlans.map((p, idx) => {
      if (p == null) {
        return {
          tenantId: String(items[idx].tenantId),
          term: String(items[idx].term),
          skipped: true
        };
      }
      const errMsg = _liveErrorByKey.get(`${p.tenantId}:${p.term}`);
      if (errMsg) {
        return {
          tenantId: p.tenantId,
          term: p.term,
          amount: p.amount,
          skipped: false,
          failed: true,
          error: errMsg
        };
      }
      return {
        tenantId: p.tenantId,
        term: p.term,
        amount: p.amount,
        skipped: false
      };
    })
  });
}

export async function update(req: ReqNoParams, res: Res) {
  const realm = req.realm;
  const authorizationHeader = req.headers.authorization;
  const locale = req.headers['accept-language'] as string | undefined;
  const paymentData = req.body;

  validateObjectId(paymentData._id, 'tenant id');
  validateFiniteNumber(paymentData.year, 'year', { required: true, min: 2020, max: 2099 });
  validateFiniteNumber(paymentData.month, 'month', { required: true, min: 1, max: 12 });
  validateFiniteNumber(paymentData.promo, 'promo', { min: 0, max: 10000000 });
  validateFiniteNumber(paymentData.extracharge, 'extracharge', { min: 0, max: 10000000 });
  validateArrayMaxLength(paymentData.payments, 20, 'payments');
  // Wave-24 B7: cap free-text descriptors to prevent runaway document size.
  validateStringLength(paymentData.notepromo, 1000, 'notepromo');
  validateStringLength(paymentData.noteextracharge, 1000, 'noteextracharge');
  validateStringLength(paymentData.description, 1000, 'description');

  const term = `${paymentData.year}${String(paymentData.month).padStart(2, '0')}0100`;

  res.json(
    await _updateByTerm(authorizationHeader, locale, realm, term, paymentData)
  );
}

export async function updateByTerm(req: ReqWithIdTerm, res: Res) {
  const realm = req.realm;
  const term = req.params.term;
  const urlTenantId = req.params.id;
  const authorizationHeader = req.headers.authorization;
  const locale = req.headers['accept-language'] as string | undefined;
  const paymentData = req.body;

  // Wave-20 F10: URL :id is authoritative. Without this guard, the route
  // ignored req.params.id and used paymentData._id from the body for the
  // tenant lookup — which let a caller PATCH /rents/payment/{realA}/{term}
  // with body {_id: realB} and silently mutate B's rent. Validate both
  // ids and require them to match.
  validateObjectId(urlTenantId, 'URL tenant id');
  validateObjectId(paymentData._id, 'tenant id');
  if (String(urlTenantId) !== String(paymentData._id)) {
    throw new ServiceError(
      'URL tenant id does not match body tenant id',
      422
    );
  }
  if (!/^\d{10}$/.test(term)) {
    throw new ServiceError('Invalid term format', 422);
  }
  validateFiniteNumber(paymentData.promo, 'promo', { min: 0, max: 10000000 });
  validateFiniteNumber(paymentData.extracharge, 'extracharge', { min: 0, max: 10000000 });
  validateArrayMaxLength(paymentData.payments, 20, 'payments');
  // Wave-24 B7: cap free-text descriptors.
  validateStringLength(paymentData.notepromo, 1000, 'notepromo');
  validateStringLength(paymentData.noteextracharge, 1000, 'noteextracharge');
  validateStringLength(paymentData.description, 1000, 'description');

  res.json(
    await _updateByTerm(authorizationHeader, locale, realm, term, paymentData)
  );
}

// NOTE: payments array is REPLACED, not appended. Callers must include
// all existing payments + new ones in the request body. Stale-state writes
// (a tab that read the rent before another tab added a payment) will
// silently lose prior payments. The optimistic __v lock catches concurrent
// writes against the same baseline but not stale single-tab writes.
// This is intentional PUT semantics — confirm with product before changing
// to merge/append behavior.
//
// The writer is in two parts. COMPUTE (`_computeByTerm`) reads the tenant and its
// buildings, validates the payments and prices the ledger; it writes nothing. COMMIT
// (`_commitByTerm`) is the write, conditional on the version COMPUTE read.
// `_updateByTerm` runs them for the payment window and the express payment, with the
// e-mail status read between them, as it always did.
async function _updateByTerm(
  authorizationHeader: string | undefined,
  locale: string | undefined,
  realm: CollectionTypes.Realm | null | undefined,
  term: string,
  paymentData: AnyRecord,
  // Set by a SERVER caller that built `paymentData` from a tenant it read earlier
  // in the same request (express): the version of that copy.
  snapshot?: { version: number | undefined }
): Promise<AnyRecord> {
  const computed = await _computeByTerm(realm, term, paymentData, snapshot);

  const emailStatus =
    (await _getEmailStatus(
      authorizationHeader,
      locale,
      realm,
      Number(term)
    ).catch((e) => logger.error(String(e)))) || {};

  const savedOccupant: AnyRecord = await _commitByTerm(realm, computed);

  if (!savedOccupant) {
    throw new ServiceError(
      'Payment conflict: another update was made simultaneously. Please retry.',
      409
    );
  }

  const rent = savedOccupant.rents.filter(
    (rent: AnyRecord) => rent.term === Number(term)
  )[0];

  return FD.toRentData(
    rent,
    savedOccupant,
    (emailStatus as AnyRecord)?.[String(savedOccupant._id)],
    // Wave-17 B3: savedOccupant.rents contains the full ledger here (no
    // term filter has been applied), so the running-balance check sees
    // every prior/later rent including the just-saved settlement.
    savedOccupant.rents
  );
}

// A copy of stored values that keeps every kind as read (NaN, Infinity, dates, the
// driver's ObjectId and Decimal128): lists and plain objects are copied, a date is copied,
// any other value is kept as it is (the pricing never changes one in place).
// a date of any realm
const _isDate = (v: unknown): boolean =>
  Object.prototype.toString.call(v) === '[object Date]';
// A plain object (of any realm), not an instance of a class.
const _plain = (v: unknown): boolean => {
  if (!v || typeof v !== 'object' || Array.isArray(v) || _isDate(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === null || Object.getPrototypeOf(proto) === null;
};

function _storedCopy(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(_storedCopy);
  if (_isDate(v)) return new Date((v as Date).getTime());
  if (v && typeof v === 'object') {
    if (!_plain(v)) return v;
    const out: AnyRecord = {};
    for (const key of Object.keys(v)) out[key] = _storedCopy((v as AnyRecord)[key]);
    return out;
  }
  return v;
}

type ComputedTerm = {
  // the tenant as read (its `rents` replaced by the new ledger)
  occupant: AnyRecord;
  documentVersion: number | undefined;
  // the stored ledger, and its month of the term, as they were before the pricing
  rentsBefore: AnyRecord[];
  monthBefore: AnyRecord | undefined;
  rents: AnyRecord[];
};

// COMMIT: the tenant's ledger replaced, only if the tenant is still at the version
// COMPUTE read (and, for the bot, matches its own conditions and takes its receipt).
// The updated document, or null when the filter matched nothing.
async function _commitByTerm(
  realm: CollectionTypes.Realm | null | undefined,
  computed: ComputedTerm,
  // the bot's own conditions and its own update, which names its paths
  bot?: { filter: AnyRecord; update: AnyRecord }
): Promise<AnyRecord> {
  return (await Collections.Tenant.findOneAndUpdate(
    {
      _id: computed.occupant._id,
      realmId: realm!._id,
      __v: computed.documentVersion,
      ...(bot ? bot.filter : {})
    },
    bot ? bot.update : { $set: { rents: computed.rents }, $inc: { __v: 1 } },
    { new: true }
  ).lean()) as AnyRecord;
}

async function _computeByTerm(
  realm: CollectionTypes.Realm | null | undefined,
  term: string,
  paymentData: AnyRecord,
  snapshot?: { version: number | undefined }
): Promise<ComputedTerm> {
  if (!paymentData.promo || Number(paymentData.promo) <= 0) {
    paymentData.promo = 0;
    paymentData.notepromo = null;
  }

  if (!paymentData.extracharge || Number(paymentData.extracharge) <= 0) {
    paymentData.extracharge = 0;
    paymentData.noteextracharge = null;
  }

  const occupantDoc: AnyRecord = (await Collections.Tenant.findOne({
    _id: paymentData._id,
    realmId: realm!._id
  }).lean()) as AnyRecord;

  if (!occupantDoc) {
    throw new ServiceError('Tenant not found', 404);
  }

  const occupant = occupantDoc;
  const documentVersion = occupant.__v;

  // R2 (destructive-write audit 2026-07): payments[] has REPLACE (PUT)
  // semantics — the request body overwrites the stored array. The __v filter
  // on the final write only guards CONCURRENT server writes against the
  // baseline THIS request just read; it does NOT catch a STALE CLIENT (tab A
  // read the rent, tab B added a payment, tab A submits its old list → tab B's
  // payment silently deleted). When the client sends the __v it read with the
  // rent, reject a stale baseline up-front with 409 (opt-in — callers that
  // omit __v keep the prior behavior; PaymentTabs sends it, express hands over
  // the version of its own read as `snapshot`, checked just below). Mirrors
  // the tenant-PATCH E15 client-version round-trip.
  if (
    paymentData.__v !== undefined &&
    paymentData.__v !== null &&
    Number(paymentData.__v) !== Number(documentVersion)
  ) {
    throw new ServiceError(
      'This tenant was modified since you loaded the page (a payment may have been recorded elsewhere). Reload and try again.',
      409
    );
  }
  // Same refusal for a server caller's snapshot. Unlike the check above this one also
  // fires for "no version" against "a version": a tenant stored without __v gains one
  // on its first save, and a snapshot taken before that save is just as stale.
  if (snapshot && snapshot.version !== documentVersion) {
    throw new ServiceError(
      'This tenant was modified while the payment was being recorded (a payment may have been recorded elsewhere). Reload and try again.',
      409
    );
  }

  // The stored ledger as it was, untouched (`Contract.payTerm` replaces the entries of
  // the array it is given in place). Taken after the version checks, as nothing else
  // reads the ledger before them; an empty entry among the rents is kept as it is.
  const rentsBefore: AnyRecord[] = _storedCopy(occupant.rents || []) as AnyRecord[];
  const monthBefore: AnyRecord | undefined = rentsBefore.find(
    (r: AnyRecord) => !!r && Number(r.term) === Number(term)
  );

  // Fetch buildings for the tenant's properties so building charges (and
  // their VATs) are recomputed when the rent is repaid. Without this,
  // Contract.payTerm rebuilds rents using contract.buildings = undefined
  // and silently drops the buildingCharges line items.
  const propertyIds = (occupant.properties || [])
    .map((p: AnyRecord) => p.propertyId)
    .filter(Boolean);
  const buildings = propertyIds.length
    ? ((await Collections.Building.find({
        realmId: realm!._id,
        'units.propertyId': { $in: propertyIds }
      }).lean()) as any[])
    : [];
  // Wave-17 B1: attach tenant groups so "equal" allocation divides by
  // unique tenants when payTerm rebuilds rents.
  if (buildings.length) {
    await _attachTenantGroupsToBuildings(String(realm!._id), buildings);
  }

  const contract: AnyRecord = {
    frequency: occupant.frequency || 'months',
    begin: occupant.beginDate,
    end: occupant.endDate,
    discount: occupant.discount || 0,
    vatRate: occupant.vatRatio,
    properties: occupant.properties,
    buildings,
    rents: occupant.rents
  };

  const settlements: AnyRecord = {
    payments: [],
    debts: [],
    discounts: [],
    description: ''
  };

  if (paymentData) {
    if (paymentData.payments && paymentData.payments.length) {
      // Validate every payment amount BEFORE the filter so a malformed
      // value surfaces as 422 instead of silently disappearing.
      paymentData.payments.forEach((p: AnyRecord, idx: number) => {
        if (p?.amount !== undefined && p.amount !== null && p.amount !== '') {
          validateFiniteNumber(p.amount, `payments[${idx}].amount`, {
            min: 0,
            max: 10000000
          });
        }
        // Wave-24 B6: enum guard on payment.type.
        // Wave-26 follow-up: a non-zero payment must have a type. Older
        // legacy callers tolerated empty strings; modern UI always sets
        // one. Reject empty string explicitly so we don't persist new
        // type='' rows that would later fail strict reads.
        if (p?.type !== undefined && p.type !== null) {
          if (p.type === '' && Number(p?.amount) > 0) {
            throw new ServiceError(
              `payments[${idx}].type is required when amount > 0`,
              422
            );
          }
          if (p.type !== '') {
            validateEnum(p.type, PAYMENT_TYPES, `payments[${idx}].type`);
          }
        }
        // Wave-24 B7: cap length on free-text fields so a paste-bomb doesn't
        // bloat the embedded array document.
        if (p?.reference !== undefined && p.reference !== null) {
          validateStringLength(
            p.reference,
            1000,
            `payments[${idx}].reference`,
            { message: 'Η αναφορά δεν μπορεί να ξεπερνά τους 1.000 χαρακτήρες.' }
          );
        }
        if (p?.description !== undefined && p.description !== null) {
          validateStringLength(
            p.description,
            1000,
            `payments[${idx}].description`
          );
        }
        // Wave-26 round-3o (security): per-payment promo / extracharge /
        // notepromo / noteextracharge introduced in round-3j had NO
        // validation. Rent-level versions (lines 257-263, 296-302) cap
        // numbers at 10M and strings at 1000 chars; the per-payment
        // variants must match. Without these checks a tenant could
        // submit a 10MB notepromo or a 9.99e308 promo that breaks
        // downstream VAT calculations and inflates the document.
        if (p?.promo !== undefined && p.promo !== null && p.promo !== '') {
          validateFiniteNumber(p.promo, `payments[${idx}].promo`, {
            min: 0,
            max: 10000000
          });
        }
        if (
          p?.extracharge !== undefined &&
          p.extracharge !== null &&
          p.extracharge !== ''
        ) {
          validateFiniteNumber(
            p.extracharge,
            `payments[${idx}].extracharge`,
            {
              min: 0,
              max: 10000000,
              message:
                'Η έκτακτη χρέωση πρέπει να είναι από 0,00 € έως 10.000.000,00 €.'
            }
          );
        }
        if (p?.notepromo !== undefined && p.notepromo !== null) {
          validateStringLength(
            p.notepromo,
            1000,
            `payments[${idx}].notepromo`,
            {
              message:
                'Η περιγραφή της έκπτωσης δεν μπορεί να ξεπερνά τους 1.000 χαρακτήρες.'
            }
          );
        }
        if (
          p?.noteextracharge !== undefined &&
          p.noteextracharge !== null
        ) {
          validateStringLength(
            p.noteextracharge,
            1000,
            `payments[${idx}].noteextracharge`,
            {
              message:
                'Η περιγραφή της έκτακτης χρέωσης δεν μπορεί να ξεπερνά τους 1.000 χαρακτήρες.'
            }
          );
        }
        // Wave-25: payment-by-category allocation validation. The field is
        // optional (legacy/auto-spread callers send no allocation), but when
        // present every entry must reference a known category, every amount
        // must be a valid non-negative number, and the sum must not exceed
        // the payment amount. Surplus (sum < amount) is allowed — the
        // overflow becomes a credit carried into the next term via the
        // existing balance logic in 5_balance.ts.
        if (p?.allocation !== undefined && p.allocation !== null) {
          if (!Array.isArray(p.allocation)) {
            throw new ServiceError(
              `payments[${idx}].allocation must be an array`,
              422
            );
          }
          // E3: cap the allocation array. Real owed-line counts top out
          // around 5-10 (rent + a handful of charges + scalars); 32 is
          // generous and stops a paste-bomb from ballooning the embedded
          // payment document.
          if (p.allocation.length > 32) {
            throw new ServiceError(
              `payments[${idx}].allocation exceeds maximum of 32 entries`,
              422
            );
          }
          let allocSum = 0;
          p.allocation.forEach((entry: AnyRecord, allocIdx: number) => {
            if (!entry || typeof entry !== 'object') {
              throw new ServiceError(
                `payments[${idx}].allocation[${allocIdx}] must be an object`,
                422
              );
            }
            validateEnum(
              entry.category,
              PAYMENT_CATEGORIES,
              `payments[${idx}].allocation[${allocIdx}].category`
            );
            // E3: lineKey is a stable identifier of the form
            // 'preTax:<idx>' / 'charges:<idx>' / 'building:<idx>' / scalar
            // names, or — for a share carried in from an earlier month —
            // 'building:<propertyId>:<expenseId>:<YYMM>' (63 chars with
            // database ids; chargecarry.ts `buildingLineKey`). 64 chars rejects
            // oversized free-text smuggled into the field. The limit is NOT
            // raised for the carried key, the key is kept under it: every
            // earlier version of the app applies this same check when a month's
            // payments are saved again, so a longer key, once stored, would lock
            // that month's payments after a rollback.
            if (entry.lineKey !== undefined && entry.lineKey !== null) {
              if (typeof entry.lineKey !== 'string') {
                throw new ServiceError(
                  `payments[${idx}].allocation[${allocIdx}].lineKey must be a string`,
                  422
                );
              }
              if (entry.lineKey.length > 64) {
                throw new ServiceError(
                  `payments[${idx}].allocation[${allocIdx}].lineKey exceeds maximum length of 64`,
                  422
                );
              }
            }
            validateFiniteNumber(
              entry.amount,
              `payments[${idx}].allocation[${allocIdx}].amount`,
              { min: 0, max: 10000000 }
            );
            allocSum += Number(entry.amount) || 0;
          });
          const paymentAmount = Number(p.amount) || 0;
          // Allow a tiny epsilon for floating-point sums (e.g., 99.99 + 0.01).
          if (allocSum > paymentAmount + 0.005) {
            throw new ServiceError(
              `payments[${idx}].allocation total ${allocSum.toFixed(2)} exceeds payment amount ${paymentAmount.toFixed(2)}`,
              422
            );
          }
        }
        // Wave-26 follow-up: a non-zero payment must have a date.
        // Older legacy callers were tolerated for empty/missing; modern
        // UI always sets one. Reject explicitly when amount > 0.
        if (
          (p?.date === undefined || p?.date === null || p?.date === '') &&
          Number(p?.amount) > 0
        ) {
          throw new ServiceError(
            `payments[${idx}].date is required when amount > 0`,
            422
          );
        }
        // Validate optional payment.date in DD/MM/YYYY when present.
        // Empty string and missing are tolerated for amount==0 entries
        // (which are dropped from persistence below); but a non-empty
        // malformed value must surface as 422 instead of being stored
        // verbatim and breaking downstream date parsing.
        if (p?.date !== undefined && p.date !== null && p.date !== '') {
          validateDateString(p.date, `payments[${idx}].date`);
          // Wave-14 F3: reject payment dates more than 7 days in the future.
          // A typo like 31/12/2099 is otherwise persisted verbatim and
          // inflates the dashboard for that future year forever. The 7-day
          // cushion accommodates cheque-clearing/post-dated entries.
          const parsed = moment.utc(p.date, 'DD/MM/YYYY', true);
          if (parsed.isValid() && parsed.isAfter(moment.utc().add(7, 'days'))) {
            throw new ServiceError(
              `payments[${idx}].date too far in the future`,
              422
            );
          }
          // Wave-26 round-3o: reject payment dates BEFORE the rent term's
          // first day (pre-dating a term almost always means the wrong
          // rents page was opened). Forces the landlord to record against
          // the correct term explicitly.
          //
          // 2026-07: the round-3t "after term-end + 7d" guard was REMOVED.
          // It rejected a payment dated TODAY against any term >~1 month
          // old, which broke the legitimate + common action of settling
          // arrears (and express-settle) late — the whole point of paying
          // an old unpaid month is that you pay it after the fact. The
          // payment date is never used in any money computation (5_balance
          // / 7_total read amounts only; Contract.payTerm re-prices with
          // the TERM moment, not the payment date), and the "negative
          // grandTotal" it claimed to prevent is legitimate credit-carry
          // (an overpayment carries a negative balance forward, by design)
          // AND is produced by overpayment regardless of date — so the
          // date guard never actually prevented it. Only the before-term
          // (wrong-page pre-dating) and >7-day-future (typo) guards remain.
          //
          // term is YYYYMMDDHH (e.g. 2026050100 -> 2026-05-01).
          const termStr = String(term);
          if (termStr.length === 10) {
            const termFirstDay = moment.utc(
              `${termStr.slice(0, 4)}-${termStr.slice(4, 6)}-01`,
              'YYYY-MM-DD',
              true
            );
            if (
              parsed.isValid() &&
              termFirstDay.isValid() &&
              parsed.isBefore(termFirstDay)
            ) {
              throw new ServiceError(
                `payments[${idx}].date is before this rent month — switch to that month's rents page to record against it`,
                422
              );
            }
          }
        }
      });
      // Wave-26 round-3r: every persisted payment carries an `allocation`.
      // If the caller passed one (Specific / Custom mode), normalise and
      // honour it. Otherwise compute auto-spread server-side against the
      // rent's per-category owed, decrementing as we walk through the
      // payments so a 2nd payment sees what's left after the 1st landed.
      const _targetTermNum = Number(term);
      const _targetRent = (occupant.rents || []).find(
        (r: AnyRecord) => Number(r.term) === _targetTermNum
      );
      // B1: line-based auto-spread. Each owed line carries a stable
      // lineKey ('preTax:0'/'charges:1'/'building:0'/'previousBalance'/
      // 'vat'/'extracharge'). _runningOwedLines is decremented as
      // successive payments in the same PATCH consume each line so a
      // batch of multiple payments doesn't double-fill the same line.
      const _runningOwedLines: OwedLine[] = _computeOwedLines(
        _targetRent || {}
      );

      // Decrement _runningOwedLines by an allocation batch. Match by
      // lineKey when present; fall back to deducting from the first line
      // of the same category for legacy {category, amount} allocations.
      const _consumeOwed = (
        entries: { category: string; lineKey?: string; amount: number }[]
      ) => {
        entries.forEach((entry) => {
          const ek = entry.lineKey;
          const ec = entry.category;
          const eAmt = Number(entry.amount) || 0;
          if (eAmt <= 0) return;
          let toApply = eAmt;
          for (const line of _runningOwedLines) {
            if (toApply <= 0.005) break;
            if (line.amount <= 0.005) continue;
            const matches = ek ? line.lineKey === ek : line.category === ec;
            if (!matches) continue;
            const take = _round(Math.min(toApply, line.amount));
            line.amount = _round(line.amount - take);
            toApply = _round(toApply - take);
            if (ek) break; // exact-match lineKey: only one line should match
          }
        });
      };

      settlements.payments = paymentData.payments
        .filter(({ amount }: AnyRecord) =>
          Number.isFinite(Number(amount)) && Number(amount) >= 0.01
        )
        .map((payment: AnyRecord) => {
          const amt = Number(payment.amount);
          let allocation: {
            category: string;
            lineKey?: string;
            amount: number;
          }[];
          if (
            Array.isArray(payment.allocation) &&
            payment.allocation.length
          ) {
            // Caller-supplied allocation. Pass through both new
            // {category, lineKey, amount} entries and legacy
            // {category, amount} entries unchanged. Persistence shape
            // accepts both; readers (dashboard, frontdata) handle the
            // missing-lineKey case via prorate fallback.
            allocation = payment.allocation.map((a: AnyRecord) => ({
              category: String(a.category),
              lineKey: a.lineKey ? String(a.lineKey) : undefined,
              amount: Number(a.amount)
            }));
            _consumeOwed(allocation);
            // A caller-supplied allocation that sums to LESS than the
            // payment amount used to persist verbatim, so the difference
            // was recorded as money attributed to NO line: it showed up
            // in rent.total.payment but on no bullet, no pie bucket and no
            // owed-line decrement (the Custom-split dialog let a 200€
            // payment ship an allocation of 50€). Top the shortfall up by
            // auto-spreading it over whatever is still owed; a genuine
            // surplus (nothing left owed) allocates to nothing and remains
            // the pre-existing credit-carry, which 5_balance represents.
            // Do NOT "simplify" this away — the shortfall is silent money.
            const explicitSum = _round(
              allocation.reduce((s, a) => s + (Number(a.amount) || 0), 0)
            );
            const shortfall = _round(amt - explicitSum);
            if (shortfall > 0.005) {
              const topUp = _computeAutoSpreadLines(
                shortfall,
                _runningOwedLines
              );
              if (topUp.length) {
                _consumeOwed(topUp);
                // Fold a top-up into the explicit entry for the same line
                // so the saved tile renders one bullet per line, not two.
                topUp.forEach((up) => {
                  const existing = allocation.find(
                    (a) => a.lineKey && a.lineKey === up.lineKey
                  );
                  if (existing) {
                    existing.amount = _round(existing.amount + up.amount);
                  } else {
                    allocation.push(up);
                  }
                });
              }
            }
          } else {
            // Auto-spread against per-line owed. Emits {category,
            // lineKey, amount} per consumed line.
            allocation = _computeAutoSpreadLines(amt, _runningOwedLines);
            _consumeOwed(allocation);
          }
          return {
            date: payment.date || '',
            amount: amt,
            type: payment.type || '',
            reference: payment.reference || '',
            description: payment.description || '',
            // Wave-26 round-3j fields, kept for shape stability.
            promo: Number(payment.promo) || 0,
            notepromo: payment.notepromo || '',
            extracharge: Number(payment.extracharge) || 0,
            noteextracharge: payment.noteextracharge || '',
            allocation
          };
        });
    }

    // Wave-26 round-3j: per-payment description/promo/extracharge fields.
    // The dialog now records these inline with each payment draft so the
    // form does not re-show stored values from a previous reopen. We push
    // one settlements.discounts/debts entry per payment that carries them,
    // tagged with that payment's date so the UI can render the attached
    // description on the correct saved tile.
    //
    // Backward compat: paymentData.promo / paymentData.extracharge /
    // paymentData.description (rent-level) are still honored if the
    // payment-level fields are absent on every entry.
    const _vatFactor = contract.vatRate ? 1 / (1 + contract.vatRate) : 1;
    const targetTerm = Number(term);
    const targetRent = (occupant.rents || []).find(
      (r: AnyRecord) => Number(r.term) === targetTerm
    );
    const grandTotalPrePromo = Number(targetRent?.total?.grandTotal) || 0;

    let perPaymentTotalPromoGross = 0;
    (paymentData.payments || []).forEach((p: AnyRecord) => {
      perPaymentTotalPromoGross += Number(p?.promo) || 0;
    });

    if (perPaymentTotalPromoGross > 0) {
      // Wave-20 F6 cap, summed across per-payment promos.
      if (
        grandTotalPrePromo > 0 &&
        perPaymentTotalPromoGross > grandTotalPrePromo + 0.005
      ) {
        throw new ServiceError(
          `Total promo (${perPaymentTotalPromoGross}) cannot exceed rent grand total of ${grandTotalPrePromo}`,
          422
        );
      }
      (paymentData.payments || []).forEach((p: AnyRecord) => {
        const promo = Number(p?.promo) || 0;
        if (promo <= 0) return;
        settlements.discounts.push({
          origin: 'settlement',
          description: p?.notepromo || '',
          amount: promo * _vatFactor
        });
      });
    } else if (paymentData.promo) {
      const promoGross = Number(paymentData.promo);
      if (grandTotalPrePromo > 0 && promoGross > grandTotalPrePromo + 0.005) {
        throw new ServiceError(
          `Promo (${promoGross}) cannot exceed rent grand total of ${grandTotalPrePromo}`,
          422
        );
      }
      settlements.discounts.push({
        origin: 'settlement',
        description: paymentData.notepromo || '',
        amount: Number(paymentData.promo) * _vatFactor
      });
    }

    let perPaymentTotalExtraGross = 0;
    (paymentData.payments || []).forEach((p: AnyRecord) => {
      perPaymentTotalExtraGross += Number(p?.extracharge) || 0;
    });

    if (perPaymentTotalExtraGross > 0) {
      (paymentData.payments || []).forEach((p: AnyRecord) => {
        const extra = Number(p?.extracharge) || 0;
        if (extra <= 0) return;
        settlements.debts.push({
          description: p?.noteextracharge || '',
          amount: extra * _vatFactor,
          // Mark as settlement-origin so 4_vats.ts can add the
          // compensating VAT line. Without this, gross 124€ is stored
          // net 100€ and grandTotal silently drops by 24€.
          origin: 'settlement'
        } as any);
      });
    } else if (paymentData.extracharge) {
      settlements.debts.push({
        description: paymentData.noteextracharge || '',
        amount: Number(paymentData.extracharge) * _vatFactor,
        origin: 'settlement'
      } as any);
    }

    // Description: aggregate per-payment notes (one per line). Rent-level
    // description still honored if no per-payment notes exist.
    const perPaymentNotes = (paymentData.payments || [])
      .map((p: AnyRecord) => String(p?.description || '').trim())
      .filter(Boolean);
    if (perPaymentNotes.length > 0) {
      settlements.description = perPaymentNotes.join('\n');
    } else if (paymentData.description) {
      settlements.description = paymentData.description;
    }
    // R1 (destructive-write audit 2026-07): a guard was trialled here to 409
    // when the target rent carried a legacy settlement discount/debt not
    // represented in the incoming payload — but Step-7 showed it over-blocks a
    // LEGITIMATE flow: deleting/zeroing a saved payment that carried a promo/
    // extracharge sends a payload with no settlement, and payTerm CORRECTLY
    // drops the discount along with the removed payment. Blocking that (and
    // with no UI escape) was worse than the theoretical legacy risk, which has
    // ZERO occurrences on production data (verified via mongo). Guard removed;
    // the payTerm rebuild handles the live add/edit/remove flow correctly.
  }

  // A write-off is the server's own entry (the termination makes it): the month's stored
  // ones go on unchanged, after the lines this request built, whatever it sends — it
  // neither creates, replaces nor removes one.
  const _targetOfTerm = (occupant.rents || []).find(
    (r: AnyRecord) => Number(r.term) === Number(term)
  );
  ((_targetOfTerm?.discounts || []) as AnyRecord[])
    .filter((d) => d?.origin === 'writeoff')
    .forEach((d) =>
      settlements.discounts.push({
        origin: 'writeoff',
        description: d.description,
        amount: d.amount
      })
    );

  // Contract.payTerm throws plain Errors for business-rule failures (e.g.
  // payment term outside contract frame, payments lost). Surface those as
  // 422 so the client gets an actionable error instead of a generic 500.
  try {
    occupant.rents = Contract.payTerm(contract as any, term, settlements).rents;
  } catch (e: any) {
    const msg = (e && e.message) || String(e);
    if (e instanceof ServiceError) throw e;
    throw new ServiceError(msg, 422);
  }

  return {
    occupant,
    documentVersion,
    rentsBefore,
    monthBefore,
    rents: occupant.rents
  };
}

export async function rentsOfOccupant(req: ReqWithId, res: Res) {
  const realm = req.realm;
  const { id } = req.params;
  // Wave-24 A3: validate the tenant id early so a bad path returns 422 not
  // a Mongoose CastError 500 from `_findOccupants`.
  validateObjectId(id, 'tenant id');
  const term = Number(moment.utc().format('YYYYMMDDHH'));

  const dbOccupants = await _findOccupants(realm, id);
  if (!dbOccupants.length) {
    return res.sendStatus(404);
  }

  const dbOccupant = dbOccupants[0];
  // Wave-17 B3: precompute "running deficit cleared by/at term X" so a past
  // partiallypaid rent gets promoted to 'paid' when a later overpayment
  // covers the carried balance. Passing _allRents lets toRentData detect a
  // future rent whose own newBalance returns to >= 0 — that rent is the
  // catch-up that retroactively closes prior deficits.
  const allRents = dbOccupant._allRents || dbOccupant.rents;
  const rentsToReturn = dbOccupant.rents.map((currentRent: AnyRecord) => {
    const rent: AnyRecord = FD.toRentData(currentRent, undefined, undefined, allRents);
    if (currentRent.term === term) {
      rent.active = 'active';
    }
    rent.vatRatio = dbOccupant.vatRatio;
    return rent;
  });

  res.json({
    occupant: FD.toOccupantData(dbOccupant),
    rents: rentsToReturn
  });
}

export async function rentOfOccupantByTerm(req: ReqWithIdTerm, res: Res) {
  const realm = req.realm;
  const { id, term } = req.params;
  // Wave-24 A3: term parameter is reflected straight into a Mongo query and
  // string-compared. An invalid value like "notaterm" would silently match
  // the first rent in the array (Number(NaN) → 0). Validate up front.
  validateObjectId(id, 'tenant id');
  validateTerm(term, 'term');

  res.json(
    await _rentOfOccupant(
      req.headers.authorization,
      req.headers['accept-language'] as string | undefined,
      realm,
      id,
      term
    )
  );
}

async function _rentOfOccupant(
  authorizationHeader: string | undefined,
  locale: string | undefined,
  realm: CollectionTypes.Realm | null | undefined,
  tenantId: string,
  term: string
): Promise<AnyRecord> {
  const [dbOccupants = [], emailStatus = {}] = await Promise.all([
    _findOccupants(realm, tenantId, Number(term)).catch((e) => {
      logger.error(`Failed to find occupants: ${e}`);
      return [];
    }),
    _getEmailStatus(authorizationHeader, locale, realm, Number(term)).catch((e) => {
      logger.error(`Failed to get email status: ${e}`);
      return {};
    })
  ]);

  if (!(dbOccupants as AnyRecord[]).length) {
    throw new ServiceError('tenant not found', 404);
  }
  const dbOccupant = (dbOccupants as AnyRecord[])[0];

  if (!dbOccupant.rents.length) {
    throw new ServiceError('rent not found', 404);
  }
  // Wave-17 B3: pass the full unfiltered ledger (_allRents) so the running
  // balance through this term reflects later catch-up payments.
  const allRents = dbOccupant._allRents || dbOccupant.rents;
  const rent: AnyRecord = FD.toRentData(
    dbOccupant.rents[0],
    dbOccupant,
    (emailStatus as AnyRecord)?.[dbOccupant._id],
    allRents
  );
  if (rent.term === Number(moment.utc().format('YYYYMMDDHH'))) {
    rent.active = 'active';
  }
  rent.vatRatio = dbOccupant.vatRatio;

  return rent;
}

export async function all(req: ReqWithYearMonth, res: Res) {
  const realm = req.realm;

  let currentDate = orgNow().startOf('month');
  if (req.params.year && req.params.month) {
    currentDate = moment.utc(`${req.params.month}/${req.params.year}`, 'MM/YYYY');
  }

  res.json(
    await _getRentsDataByTerm(
      req.headers.authorization,
      req.headers['accept-language'] as string | undefined,
      realm,
      currentDate,
      'months'
    )
  );
}

/**
 * (WHOPAID) The bot's «ποιοι πλήρωσαν;»: the month's rows exactly as `GET /rents/:year/:month` computes
 * them (the same function, fed each tenant's full ledger), without the e-mail status, and only
 * the figures the answer prints. Never writes. An unknown organisation has no rows.
 */
export async function botRentsOfMonth(
  realmId: string,
  year: number,
  month: number
): Promise<{ name: string; status: string; totalAmount: number; payment: number }[]> {
  const realm = await _botRealm(realmId);
  if (!realm) return [];
  const currentDate = moment.utc(`${String(month).padStart(2, '0')}/${year}`, 'MM/YYYY');
  const { rents } = await _getRentsDataByTerm(undefined, undefined, realm, currentDate, 'months', false);
  return (rents as AnyRecord[]).map((r) => ({
    name: r.occupant?.name,
    status: r.status,
    totalAmount: r.totalAmount,
    payment: r.payment
  }));
}

// ── The bot's door: PREVIEW and RECORD of one rent payment ────────────────────────────
//
// For the Telegram bot's confirmed «rent payment» command. PREVIEW answers what the month
// owes and what ONE more payment of this amount and type would leave (the QUOTE the
// landlord confirms), sealed by the server; RECORD writes exactly that payment, only for a
// quote PREVIEW sealed, only if every part of it is still true, at most once per dialogue
// and on one tenant only (its receipt is pushed onto `botReceipts` by the same conditional
// write; a unique index over the organisation and the dialogue holds it across tenants),
// and never changing anything stored in any month. Both go through COMPUTE / COMMIT above
// with the payments the payment window would send: the month's stored payments + the new
// one. No e-mail status read: there is no user token.

type BotRefusalCode =
  | 'notStarted'
  | 'noMonth'
  | 'notMonthly'
  | 'archived'
  | 'amount'
  | 'type'
  | 'full'
  | 'sameLabel'
  | 'notAppendable'
  | 'ledger'
  | 'changed'
  | 'quote';

export type BotRefusal = { code: BotRefusalCode; text: string };

export type BotQuote = {
  tenantId: string;
  label: string;
  term: number;
  amountCents: number;
  type: string;
  date: string;
  version: number | undefined;
  beforeCents: number;
  afterCents: number;
  attribution: { category: string; lineKey: string; amountCents: number }[];
  archived: false;
  terminationDate: string | null;
  monthly: true;
  recentReceipts: { amountCents: number; at: string }[];
  // HMAC-SHA256 of the quote by the server (`_botSealOf`)
  seal: string;
};

type BotRecordAnswer =
  | { state: 'recorded' | 'already'; receipt: AnyRecord }
  | ({ state: 'refused' } & BotRefusal);

const BOT_PAYMENT_TYPES = ['cash', 'transfer', 'cheque'];
const BOT_REFERENCE = 'Telegram';
// the routes' cap (validateArrayMaxLength(paymentData.payments, 20, …))
const BOT_MAX_PAYMENTS = 20;
// the writer's cap on an amount: 10.000.000,00 €
const BOT_MAX_CENTS = 1000000000;
const BOT_RECENT_MS = 24 * 60 * 60 * 1000;

function _botText(code: BotRefusalCode, term: unknown): string {
  const month = monthYear(term as string);
  const monthAcc = monthYearAccusative(term as string);
  switch (code) {
    case 'notStarted':
      return `Ο ${month} δεν έχει αρχίσει ακόμη, γι' αυτό δεν δέχεται καταβολή.`;
    case 'noMonth':
      return monthAcc
        ? `Ο ενοικιαστής δεν έχει ενοίκιο για τον ${monthAcc}.`
        : 'Ο ενοικιαστής δεν έχει ενοίκιο για αυτόν τον μήνα.';
    case 'notMonthly':
      return 'Η μίσθωση του ενοικιαστή δεν είναι μηνιαία. Καταχωρήστε την καταβολή στην εφαρμογή.';
    case 'archived':
      return 'Ο ενοικιαστής είναι αρχειοθετημένος. Καταχωρήστε την καταβολή στην εφαρμογή.';
    case 'amount':
      return 'Το ποσό πρέπει να είναι από 0,01 € έως 10.000.000,00 €.';
    case 'type':
      return 'Η μέθοδος πληρωμής πρέπει να είναι μετρητά, μεταφορά ή επιταγή.';
    case 'full':
      return `Ο ${month} έχει ήδη 20 καταβολές, όσες δέχεται ένας μήνας. Καταχωρήστε την καταβολή στην εφαρμογή.`;
    case 'sameLabel':
      return 'Υπάρχει κι άλλος ενοικιαστής με το ίδιο όνομα και τα ίδια ακίνητα. Καταχωρήστε την καταβολή στην εφαρμογή.';
    case 'notAppendable':
      return 'Ο ενοικιαστής έχει παλαιότερες καταχωρήσεις που το bot δεν μπορεί να κρατήσει όπως είναι. Καταχωρήστε την καταβολή στην εφαρμογή.';
    case 'changed':
      return 'Δεν καταχωρήθηκε: τα στοιχεία άλλαξαν από την επιβεβαίωση. Στείλτε ξανά την εντολή.';
    case 'quote':
      return 'Η επιβεβαίωση δεν είναι έγκυρη. Στείλτε ξανά την εντολή.';
    default:
      return 'Η εφαρμογή δεν δέχεται αυτή την καταβολή από το bot. Καταχωρήστε την στην εφαρμογή.';
  }
}
const BOT_TEXT_RACE =
  'Ο ενοικιαστής άλλαξε την ίδια στιγμή από άλλο σημείο της εφαρμογής. Στείλτε ξανά την εντολή.';

const _botRefused = (code: BotRefusalCode, term: unknown) => ({
  refused: { code, text: _botText(code, term) } as BotRefusal
});

const _cents = (n: unknown): number => Math.round((Number(n) || 0) * 100);
const _str = (v: unknown): string =>
  v === undefined || v === null ? '' : String(v);
const _same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
const _isId = (v: unknown): boolean =>
  typeof v === 'string' && /^[a-f0-9]{24}$/i.test(v);
/** «name · the lease's properties», as the confirmation names the tenant. */
function _botLabel(tenant: AnyRecord): string {
  const properties = ((tenant?.properties || []) as AnyRecord[])
    .map((p) => p?.property?.name)
    .filter(Boolean)
    .map(String);
  return [_str(tenant?.name), ...(properties.length ? [properties.join(', ')] : [])].join(' · ');
}

// The month's stored payments as the payment window sends them back with a new one
// (webapps/landlord/src/components/payment/PaymentTabs.js `_normalizedRentPayments`).
function _botStoredPayments(month: AnyRecord): AnyRecord[] {
  // a month whose payments are not a list is refused by `_botAppendOnlyDiff`
  return ((Array.isArray(month?.payments) ? month.payments : []) as AnyRecord[])
    .filter((p) => Number(p?.amount) > 0)
    .map((p) => ({
      amount: Number(p.amount) || 0,
      date: p.date || '',
      type: p.type || 'transfer',
      reference: p.reference || '',
      description: p.description || '',
      promo: Number(p.promo) || 0,
      notepromo: p.notepromo || '',
      extracharge: Number(p.extracharge) || 0,
      noteextracharge: p.noteextracharge || '',
      allocation: Array.isArray(p.allocation) ? p.allocation : []
    }));
}

// THE CHECK. The bot WRITES only A1 to A3 (`_botUpdate` names those paths); the
// computation must agree with the store at every other key of every month, at every
// depth, with A4 and A5 the only differences the check tolerates (they are not written).
// The stored ledger is read as stored (`_storedCopy`: no conversion of any kind).
//
//  A1. the month of the term: its stored payments, in their order, then ONE new payment;
//  A2. the month of the term: `total.payment`, by exactly the new payment's amount (the
//      only total a payment moves: `7_total.ts`);
//  A3. every month after it: `total.balance` and `total.grandTotal` (the carry, D-8);
//  A4. empty stays empty: a field empty in the store (absent, undefined, null, '', and
//      for an attribution also []) may come out empty in another spelling or as its
//      neutral default ('' or 0); in the month of the term a stored payment's empty
//      attribution may be filled and its empty type may become transfer.
//  A5. an identifier a later version of the pricing writes on a line stored before it
//      (`BOT_ADDED_IDENTIFIERS`): absent in the store, it may come out with a value; every
//      other key of the line is compared as stored, and a stored value of it is kept.
// So a month is never priced again by the bot: base lines that would move are a refusal.

// A5's identifiers, by ruling; nothing is added to them without one: what `_lineIds` of
// `1_base.ts` writes on a building charge line since 29a1b92e (23/11/2026). A line priced
// before that day carries none of them.
const BOT_ADDED_IDENTIFIERS: {
  list: string;
  key: string;
  since: string;
  // what it may come out as (a non-empty string when not said)
  comes?: (v: unknown) => boolean;
}[] = [
  { list: 'buildingCharges', key: 'propertyId', since: '29a1b92e' },
  { list: 'buildingCharges', key: 'expenseId', since: '29a1b92e' },
  { list: 'buildingCharges', key: 'repairId', since: '29a1b92e' },
  // the mark of a line priced from a unit's row (L1B-1, 26/12/2026): `true`, nothing else
  {
    list: 'buildingCharges',
    key: 'fromRow',
    since: 'L1B-1',
    comes: (v) => v === true
  }
];

const _absent = (v: unknown): boolean => v === undefined || v === null;
const _finite = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v);

/**
 * The stored months as the bot can append to them: each an object with a finite numeric
 * term, its payments a list or absent, the terms strictly ascending.
 */
function _botMonthsInOrder(rents: unknown): boolean {
  if (!Array.isArray(rents)) return false;
  let last = -Infinity;
  for (const month of rents) {
    if (_kind(month) !== 'object') return false;
    const { term, payments } = month as AnyRecord;
    if (!_finite(term) || term <= last) return false;
    if (payments !== undefined && !Array.isArray(payments)) return false;
    last = term;
  }
  return true;
}

// NaN and Infinity are values, never «empty».
const _empty = (v: unknown, attribution: boolean): boolean =>
  v === undefined ||
  v === null ||
  v === '' ||
  (attribution && Array.isArray(v) && v.length === 0);
const _kind = (v: unknown): string => {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (_isDate(v)) return 'date';
  // a value of the driver (ObjectId, Decimal128, …): compared as a whole
  if (typeof v === 'object' && !_plain(v)) {
    return `value:${(v as AnyRecord).constructor?.name || '?'}`;
  }
  return typeof v;
};

type BotAllowance = (path: string[], before: unknown, after: unknown) => boolean;

/** null when `after` is `before` exactly (A4 and `allowed` aside), else the first path that differs. */
function _botWalk(
  before: unknown,
  after: unknown,
  path: string[],
  allowed: BotAllowance
): string | null {
  if (allowed(path, before, after)) return null;
  const at = path.join('.');
  const attribution = path[path.length - 1] === 'allocation';
  if (_empty(before, attribution)) {
    return _empty(after, attribution) || after === 0 ? null : at;
  }
  if (_kind(before) !== _kind(after)) return at;
  if (Array.isArray(before)) {
    const out = after as unknown[];
    if (before.length !== out.length) return `${at}.length`;
    for (let i = 0; i < before.length; i++) {
      const differs = _botWalk(before[i], out[i], [...path, String(i)], allowed);
      if (differs) return differs;
    }
    return null;
  }
  if (_kind(before) === 'object') {
    const keys = new Set([
      ...Object.keys(before as AnyRecord),
      ...Object.keys(after as AnyRecord)
    ]);
    for (const key of keys) {
      const differs = _botWalk(
        (before as AnyRecord)[key],
        (after as AnyRecord)[key],
        [...path, key],
        allowed
      );
      if (differs) return differs;
    }
    return null;
  }
  if (_kind(before) === 'date') {
    const [b, a] = [(before as Date).getTime(), (after as Date).getTime()];
    return b === a || (Number.isNaN(b) && Number.isNaN(a)) ? null : at;
  }
  if (_kind(before).startsWith('value:')) {
    return String(before) === String(after) ? null : at;
  }
  return before === after || (Number.isNaN(before) && Number.isNaN(after)) ? null : at;
}

/**
 * Is the candidate ledger the stored one with ONLY A1 to A4 changed, for one payment
 * {amount, date, type, reference 'Telegram', no note} on the month `term`? null when it
 * is, else the path of the first difference.
 */
export function _botAppendOnlyDiff(
  rentsBefore: AnyRecord[],
  rentsAfter: AnyRecord[],
  term: number | string,
  added: { amount: number; date: string; type: string }
): string | null {
  const before = Array.isArray(rentsBefore) ? rentsBefore : [];
  const after = Array.isArray(rentsAfter) ? rentsAfter : [];
  if (!_botMonthsInOrder(before)) return 'rents.order';
  const t = before.findIndex((r) => !!r && Number(r.term) === Number(term));
  if (t < 0) return 'rents.term';
  const paymentsAt = ['rents', String(t), 'payments'];
  const totalPaymentAt = ['rents', String(t), 'total', 'payment'];
  const is = (path: string[], wanted: string[]) =>
    path.length === wanted.length && path.every((p, i) => p === wanted[i]);
  // A1 and A2 are checked below; A3 here
  const allowed: BotAllowance = (path, was, comes) =>
    is(path, paymentsAt) ||
    is(path, totalPaymentAt) ||
    (path.length === 4 &&
      path[0] === 'rents' &&
      before[Number(path[1])]?.term > before[t].term &&
      path[2] === 'total' &&
      (path[3] === 'balance' || path[3] === 'grandTotal') &&
      (_absent(was) || _finite(was)) &&
      _finite(comes)) ||
    // A5
    (path.length === 5 &&
      path[0] === 'rents' &&
      /^\d+$/.test(path[3]) &&
      was === undefined &&
      BOT_ADDED_IDENTIFIERS.some(
        ({ list, key, comes: valid }) =>
          list === path[2] &&
          key === path[4] &&
          (valid
            ? valid(comes)
            : typeof comes === 'string' && comes !== '')
      ));
  const differs = _botWalk(before, after, ['rents'], allowed);
  if (differs) return differs;

  // A1: the stored payments as they were (A4: an empty attribution may be filled, an empty
  // type may become transfer), then the one new payment
  const storedPayments = before[t].payments;
  if (!_empty(storedPayments, false) && !Array.isArray(storedPayments)) {
    return paymentsAt.join('.');
  }
  const old: unknown[] = Array.isArray(storedPayments) ? storedPayments : [];
  const out: unknown[] = Array.isArray(after[t]?.payments) ? after[t].payments : [];
  if (out.length !== old.length + 1) return `${paymentsAt.join('.')}.length`;
  for (let i = 0; i < old.length; i++) {
    const at = [...paymentsAt, String(i)];
    const differs = _botWalk(old[i], out[i], at, (path, b, a) =>
      path.length === at.length + 1 &&
      ((path[at.length] === 'allocation' && _empty(b, true)) ||
        (path[at.length] === 'type' && _empty(b, false) && a === 'transfer') ||
        // the dialogue a bot payment names (`_botUpdate`) is kept as stored: never written
        (path[at.length] === 'dialogueId' && typeof b === 'string' && a === undefined))
    );
    if (differs) return differs;
  }
  const last = (out[old.length] || {}) as AnyRecord;
  const expected: AnyRecord = {
    ...added,
    reference: BOT_REFERENCE,
    description: '',
    promo: 0,
    notepromo: '',
    extracharge: 0,
    noteextracharge: ''
  };
  for (const key of new Set([...Object.keys(expected), ...Object.keys(last)])) {
    if (key === 'allocation') continue;
    if (!_same(last[key], expected[key])) {
      return `${paymentsAt.join('.')}.${old.length}.${key}`;
    }
  }
  // A2: the month's total paid, moved by exactly the new payment
  const paidBefore = before[t].total?.payment;
  if (!_finite(paidBefore)) return totalPaymentAt.join('.');
  if (after[t].total?.payment !== _round((paidBefore as number) + added.amount)) {
    return totalPaymentAt.join('.');
  }
  return null;
}

// THE QUOTE'S CANONICAL FORM: every part, in a fixed order, nested values as plain lists.
// The seal is computed over it, and two quotes are compared in it, part by part: a quote
// whose nested keys come back from a store in another order is the same quote.
const BOT_QUOTE_FORM: [keyof BotQuote, (q: AnyRecord) => unknown][] = [
  ['tenantId', (q) => q?.tenantId],
  ['label', (q) => q?.label],
  ['term', (q) => q?.term],
  ['amountCents', (q) => q?.amountCents],
  ['type', (q) => q?.type],
  ['date', (q) => q?.date],
  ['version', (q) => q?.version ?? null],
  ['beforeCents', (q) => q?.beforeCents],
  ['afterCents', (q) => q?.afterCents],
  [
    'attribution',
    (q) =>
      (Array.isArray(q?.attribution) ? q.attribution : []).map((a: AnyRecord) => [
        a?.category,
        a?.lineKey,
        a?.amountCents
      ])
  ],
  ['archived', (q) => q?.archived],
  ['terminationDate', (q) => q?.terminationDate ?? null],
  ['monthly', (q) => q?.monthly],
  [
    'recentReceipts',
    (q) =>
      (Array.isArray(q?.recentReceipts) ? q.recentReceipts : []).map(
        (r: AnyRecord) => [r?.amountCents, r?.at]
      )
  ]
];
const _botQuoteForm = (q: AnyRecord): [string, string][] =>
  BOT_QUOTE_FORM.map(([part, read]) => [part, JSON.stringify(read(q)) ?? 'null']);

/** null when the two quotes are the same in every part of the canonical form, else the first part that differs. */
export function _botQuoteDiff(given: AnyRecord, now: AnyRecord): string | null {
  const a = _botQuoteForm(given);
  const b = _botQuoteForm(now);
  for (let i = 0; i < a.length; i++) {
    if (a[i][1] !== b[i][1]) return a[i][0];
  }
  return null;
}

// THE SEAL. A key of its own, derived from the api's CIPHER_KEY (the key that already
// encrypts the organisations' third-party settings at rest: it must stay the same across
// restarts and deployments, or those settings could not be read either).
function _botSealKey(): Buffer {
  const { CIPHER_KEY } = Service.getInstance().envConfig.getValues() as AnyRecord;
  if (!CIPHER_KEY) throw new ServiceError('the api has no CIPHER_KEY', 500);
  return crypto
    .createHmac('sha256', String(CIPHER_KEY))
    .update('microrealestate:bot-rent-quote-seal:v1')
    .digest();
}

/** HMAC-SHA256 over the organisation and the quote's canonical form. */
export function _botSealOf(realmId: string, q: AnyRecord): string {
  const canonical = `[${[
    JSON.stringify(String(realmId)),
    ..._botQuoteForm(q).map(([, value]) => value)
  ].join(',')}]`;
  return crypto.createHmac('sha256', _botSealKey()).update(canonical).digest('hex');
}

function _botSealHolds(realmId: string, q: AnyRecord): boolean {
  if (typeof q?.seal !== 'string' || !/^[0-9a-f]{64}$/.test(q.seal)) return false;
  return crypto.timingSafeEqual(
    Buffer.from(_botSealOf(realmId, q), 'hex'),
    Buffer.from(q.seal, 'hex')
  );
}

// The dialogue's entry on the tenant: a receipt, or a CLOSED entry (`closeBotDialogue`).
function _botEntryOf(tenant: AnyRecord | null, dialogueId: string) {
  return ((tenant?.botReceipts || []) as AnyRecord[]).find(
    (r) => r?.dialogueId === dialogueId
  );
}

// The dialogue's RECEIPT: a closed entry is not one.
function _botReceiptOf(tenant: AnyRecord | null, dialogueId: string) {
  const entry = _botEntryOf(tenant, dialogueId);
  return entry && entry.closed !== true ? entry : undefined;
}

async function _botRealm(realmId: string): Promise<CollectionTypes.Realm | null> {
  if (!_isId(realmId)) return null;
  const realm = (await Collections.Realm.findOne({ _id: realmId }).lean()) as AnyRecord | null;
  if (!realm) return null;
  realm._id = String(realm._id);
  return realm as CollectionTypes.Realm;
}

async function _botPreview(
  realm: CollectionTypes.Realm,
  {
    tenantId,
    term,
    amountCents,
    type
  }: { tenantId: unknown; term: unknown; amountCents: unknown; type: unknown }
): Promise<{ quote: BotQuote; computed: ComputedTerm } | { refused: BotRefusal }> {
  const termStr = _str(term);
  if (
    !/^\d{6}0100$/.test(termStr) ||
    !moment.utc(termStr, 'YYYYMMDDHH', true).isValid()
  ) {
    return _botRefused('noMonth', termStr);
  }
  // one reading of the organisation's clock for the whole preview
  const now = orgNow();
  if (Number(termStr) > Number(now.clone().startOf('month').format('YYYYMMDDHH'))) {
    return _botRefused('notStarted', termStr);
  }
  if (!_isId(tenantId)) return _botRefused('noMonth', termStr);
  const date = now.format('DD/MM/YYYY');
  const cents = amountCents as number;

  // A tenant written between this read and COMPUTE's own is a 409 there: read again.
  for (let attempt = 0; ; attempt++) {
    const tenant = (await Collections.Tenant.findOne({
      _id: tenantId,
      realmId: realm._id
    }).lean()) as AnyRecord | null;
    if (!tenant) return _botRefused('noMonth', termStr);
    const month = ((tenant.rents || []) as AnyRecord[]).find(
      (r) => Number(r?.term) === Number(termStr)
    );
    const eligibility: [BotRefusalCode, () => boolean][] = [
      ['noMonth', () => !month],
      ['notMonthly', () => (tenant.frequency || 'months') !== 'months'],
      ['archived', () => tenant.archived === true],
      [
        'amount',
        () => !(Number.isInteger(cents) && cents >= 1 && cents <= BOT_MAX_CENTS)
      ],
      ['type', () => !BOT_PAYMENT_TYPES.includes(type as string)],
      ['full', () => (month?.payments || []).length >= BOT_MAX_PAYMENTS]
    ];
    for (const [code, refuses] of eligibility) {
      if (refuses()) return _botRefused(code, termStr);
    }

    const label = _botLabel(tenant);
    const others = (await Collections.Tenant.find(
      { realmId: realm._id, _id: { $ne: tenant._id } },
      { name: 1, properties: 1 }
    ).lean()) as AnyRecord[];
    if (others.some((other) => _botLabel(other) === label)) {
      return _botRefused('sameLabel', termStr);
    }
    // Z3: months the bot cannot append to (out of order, doubled, an empty entry, a term
    // or payments of another kind)
    if (!_botMonthsInOrder(tenant.rents)) return _botRefused('notAppendable', termStr);

    const added = { amount: cents / 100, date, type: type as string };
    const paymentData: AnyRecord = {
      _id: String(tenant._id),
      month: Number(termStr.slice(4, 6)),
      year: Number(termStr.slice(0, 4)),
      payments: [
        ..._botStoredPayments(month!),
        { ...added, reference: BOT_REFERENCE, description: '' }
      ]
    };
    let computed: ComputedTerm;
    try {
      computed = await _computeByTerm(realm, termStr, paymentData, {
        version: tenant.__v
      });
    } catch (error: any) {
      // the pricing could not read the stored ledger: known, nothing written
      if (error instanceof TypeError || error instanceof RangeError) {
        return _botRefused('ledger', termStr);
      }
      if (!(error instanceof ServiceError)) throw error;
      if (error.statusCode === 409 && attempt < 2) continue;
      if (error.statusCode === 404) return _botRefused('noMonth', termStr);
      if (error.statusCode === 409) {
        return { refused: { code: 'ledger', text: BOT_TEXT_RACE } };
      }
      if (error.statusCode === 422) {
        return {
          refused: {
            code: 'ledger',
            text: (error as AnyRecord).el === true ? error.message : _botText('ledger', termStr)
          }
        };
      }
      throw error;
    }

    const candidate = computed.rents.find(
      (r: AnyRecord) => !!r && Number(r.term) === Number(termStr)
    );
    if (!candidate || !computed.monthBefore) return _botRefused('ledger', termStr);
    if (
      _botAppendOnlyDiff(computed.rentsBefore, computed.rents, termStr, added) !== null
    ) {
      return _botRefused('notAppendable', termStr);
    }
    const newPayment = candidate.payments[candidate.payments.length - 1];
    const nowMs = Date.now();
    const quote = {
      tenantId: String(tenant._id),
      label,
      term: Number(termStr),
      amountCents: cents,
      type: type as string,
      date,
      version: tenant.__v,
      beforeCents: _cents(FD.toRentData(computed.monthBefore).newBalance),
      afterCents: _cents(FD.toRentData(candidate).newBalance),
      attribution: ((newPayment?.allocation || []) as AnyRecord[]).map((a) => ({
        category: _str(a.category),
        lineKey: _str(a.lineKey),
        amountCents: _cents(a.amount)
      })),
      archived: false,
      terminationDate: tenant.terminationDate
        ? new Date(tenant.terminationDate).toISOString()
        : null,
      monthly: true,
      // the bot's receipts of this month from the last 24 hours, by true instants
      recentReceipts: ((tenant.botReceipts || []) as AnyRecord[])
        .filter((r) => {
          const at = new Date(r?.at).getTime();
          return (
            r?.closed !== true &&
            Number(r?.term) === Number(termStr) &&
            // (EXEC-2) a payment taken back is no recent bot payment
            r?.undone !== true &&
            at > nowMs - BOT_RECENT_MS &&
            at <= nowMs
          );
        })
        .map((r) => ({
          amountCents: Number(r.amountCents),
          at: new Date(r.at).toISOString()
        }))
    } as BotQuote;
    quote.seal = _botSealOf(String(realm._id), quote);
    return { quote, computed };
  }
}

/**
 * THE BOT'S UPDATE NAMES ITS PATHS, and holds nothing else: the one new payment pushed
 * onto the month of the term, that month's total paid, the carried balance and grand
 * total of each later month whose figure moves, the version and the receipt. Positions
 * are those of the ledger as read; the write's version filter keeps them true. What a
 * save of the month would normalise besides (an older payment's attribution or type, the
 * identifiers of A5, null into '') is not written: the check tolerates it, nothing more.
 */
function _botUpdate(
  computed: ComputedTerm,
  term: number,
  receipt: AnyRecord
): AnyRecord {
  const before = computed.rentsBefore;
  const after = computed.rents;
  const t = before.findIndex((r) => r?.term === term);
  const payments = after[t].payments as AnyRecord[];
  const $set: AnyRecord = { [`rents.${t}.total.payment`]: after[t].total.payment };
  for (let j = 0; j < before.length; j++) {
    if (!(before[j].term > term)) continue;
    for (const key of ['balance', 'grandTotal']) {
      if (!Object.is(before[j].total?.[key], after[j].total?.[key])) {
        $set[`rents.${j}.total.${key}`] = after[j].total[key];
      }
    }
  }
  return {
    $push: {
      // the payment names its dialogue, so that the dialogue's undo finds it (EXEC-2)
      [`rents.${t}.payments`]: { ...payments[payments.length - 1], dialogueId: receipt.dialogueId },
      botReceipts: receipt
    },
    $set,
    $inc: { __v: 1 }
  };
}

/**
 * What one more payment of `amountCents` by `type` on the tenant's month `term` would
 * do, dated the organisation's today: `{ quote }` (sealed), or `{ refused: { code, text } }`
 * with a Greek text. Never writes.
 */
export async function previewBotRentPayment(
  realmId: string,
  input: { tenantId: string; term: number | string; amountCents: number; type: string }
): Promise<{ quote: BotQuote } | { refused: BotRefusal }> {
  const realm = await _botRealm(realmId);
  if (!realm) return _botRefused('ledger', '');
  const result = await _botPreview(realm, input || ({} as AnyRecord));
  return 'refused' in result ? result : { quote: result.quote };
}

/**
 * Records the payment of a `quote` that PREVIEW sealed, for the dialogue `dialogueId`,
 * once: `recorded` (with the receipt the write stored), `already` (this dialogue's receipt
 * is on the quote's tenant: nothing done), or `refused` with a code and a Greek text
 * (nothing written). Never a refusal for a dialogue that has paid; always `refused`
 * `changed` for a dialogue `closeBotDialogue` closed. Throws only when the
 * outcome is not known (a database error).
 */
export async function recordBotRentPayment(
  realmId: string,
  { dialogueId, quote }: { dialogueId: string; quote: BotQuote }
): Promise<BotRecordAnswer> {
  const refused = (code: BotRefusalCode, text?: string): BotRecordAnswer => ({
    state: 'refused',
    code,
    text: text ?? _botText(code, '')
  });
  const realm = await _botRealm(realmId);
  if (!realm) return refused('ledger');
  if (
    typeof dialogueId !== 'string' ||
    !dialogueId ||
    !quote ||
    typeof quote !== 'object'
  ) {
    return refused('ledger');
  }

  // The dialogue's entry, on whichever tenant of the organisation holds it: on the
  // quote's tenant a receipt means the dialogue has paid, a CLOSED entry that it never will
  // (`changed`); on another tenant, this quote is not the dialogue's.
  const paid = async (): Promise<BotRecordAnswer | null> => {
    const holder = (await Collections.Tenant.findOne({
      realmId: realm._id,
      'botReceipts.dialogueId': dialogueId
    }).lean()) as AnyRecord | null;
    if (!holder) return null;
    if (String(holder._id) !== String(quote.tenantId)) return refused('quote');
    const receipt = _botReceiptOf(holder, dialogueId);
    return receipt ? { state: 'already', receipt } : refused('changed');
  };
  // every refusal is answered only after looking for the receipt once more
  const refusedUnlessPaid = async (code: BotRefusalCode, text?: string) =>
    (await paid()) ?? refused(code, text);

  // (1) the receipt first
  const first = await paid();
  if (first) return first;
  // (2) only a quote PREVIEW issued
  if (!_botSealHolds(String(realm._id), quote)) return refusedUnlessPaid('quote');

  // (3) the same computation again, and every part of its quote as confirmed
  const fresh = await _botPreview(realm, quote);
  if ('refused' in fresh) {
    return refusedUnlessPaid(fresh.refused.code, fresh.refused.text);
  }
  if (_botQuoteDiff(quote, fresh.quote) !== null) return refusedUnlessPaid('changed');

  // (4) ONE conditional write: the ledger and the receipt, or nothing
  const receipt = {
    dialogueId,
    // its payment names the dialogue (`_botUpdate`): only that payment is ever taken back (EXEC-2)
    named: true,
    term: fresh.quote.term,
    amountCents: fresh.quote.amountCents,
    type: fresh.quote.type,
    date: fresh.quote.date,
    at: new Date(),
    beforeCents: fresh.quote.beforeCents,
    afterCents: fresh.quote.afterCents,
    attribution: fresh.quote.attribution
  };
  let saved: AnyRecord | null;
  try {
    saved = await _commitByTerm(realm, fresh.computed, {
      filter: {
        archived: { $ne: true },
        terminationDate: fresh.quote.terminationDate
          ? new Date(fresh.quote.terminationDate)
          : null,
        'botReceipts.dialogueId': { $ne: dialogueId }
      },
      update: _botUpdate(fresh.computed, fresh.quote.term, receipt)
    });
  } catch (error: any) {
    // the unique index: another tenant took this dialogue's receipt meanwhile
    if (error?.code === 11000) return refusedUnlessPaid('changed');
    throw error;
  }

  // (5) the write matched nothing: another write came first
  if (!saved) return refusedUnlessPaid('changed');
  // (6) the receipt as the written document holds it
  return { state: 'recorded', receipt: _botReceiptOf(saved, dialogueId)! };
}

export type BotCloseAnswer =
  | { state: 'closed' }
  | { state: 'paid'; receipt: AnyRecord }
  | ({ state: 'refused' } & BotRefusal);

/**
 * CLOSES the dialogue `dialogueId` without a payment, so that it can never pay: the
 * dialogue's fate is decided on the quote's tenant, by whichever is written first, its
 * receipt (RECORD) or this closed entry. For a `quote` PREVIEW sealed, ONE conditional
 * update of that tenant: «no entry of this dialogue» → push {dialogueId, closed: true, at}
 * onto `botReceipts`; nothing else is written (not the ledger, not the version, so a
 * quote of another dialogue stays true). RECORD's own write carries the same condition,
 * so a late write of RECORD changes nothing once the dialogue is closed, and RECORD then
 * answers `refused` `changed`. Answers `closed` (written now, or it was closed already),
 * `paid` with the receipt (the dialogue's payment is there: nothing written), or `refused`
 * with RECORD's code (a quote that does not verify, the dialogue's entry on another
 * tenant, no such tenant: nothing written). Throws only on a database error.
 */
export async function closeBotDialogue(
  realmId: string,
  { dialogueId, quote }: { dialogueId: string; quote: BotQuote }
): Promise<BotCloseAnswer> {
  const refused = (code: BotRefusalCode): BotCloseAnswer => ({
    state: 'refused',
    code,
    text: _botText(code, '')
  });
  const realm = await _botRealm(realmId);
  if (!realm) return refused('ledger');
  if (typeof dialogueId !== 'string' || !dialogueId || !quote || typeof quote !== 'object') {
    return refused('ledger');
  }
  if (!_botSealHolds(String(realm._id), quote) || !_isId(quote.tenantId)) return refused('quote');
  // what the tenants say of this dialogue
  const entry = async (): Promise<BotCloseAnswer | null> => {
    const holder = (await Collections.Tenant.findOne({
      realmId: realm._id,
      'botReceipts.dialogueId': dialogueId
    }).lean()) as AnyRecord | null;
    if (!holder) return null;
    if (String(holder._id) !== String(quote.tenantId)) return refused('quote');
    const receipt = _botReceiptOf(holder, dialogueId);
    return receipt ? { state: 'paid', receipt } : { state: 'closed' };
  };
  const known = await entry();
  if (known) return known;
  let res;
  try {
    res = await Collections.Tenant.updateOne(
      {
        _id: quote.tenantId,
        realmId: realm._id,
        'botReceipts.dialogueId': { $ne: dialogueId }
      },
      { $push: { botReceipts: { dialogueId, closed: true, at: new Date() } } }
    );
  } catch (error: any) {
    // the unique index: another tenant holds this dialogue's entry
    if (error?.code !== 11000) throw error;
    return (await entry()) ?? refused('quote');
  }
  if (res.matchedCount) return { state: 'closed' };
  // nothing matched: the dialogue's entry came first, or there is no such tenant
  return (await entry()) ?? refused('ledger');
}

// ── The bot's door: UNDO of the payment one dialogue recorded (EXEC-2) ────────────────
//
// For 24 hours from its receipt's `at`, the payment the receipt of `dialogueId` describes is
// taken out of its month exactly as the payment window takes out a payment it deletes: COMPUTE
// with the month's stored payments as the window sends them back, that one left out, and the
// window's COMMIT (the whole ledger), in ONE conditional write that also marks the receipt
// (`undone`, `undoneAt`): the tenant as read (its version, not archived, its termination
// date) and a receipt of that dialogue not yet undone, or nothing.
// WHICH PAYMENT: ONLY the payment naming the dialogue (`_botUpdate`), for a receipt that says
// its payment was named (`named`). A receipt written before the bot named its payments, or a
// payment that names it no more (the window's save of the month keeps no name), is «changed»:
// the payment is corrected in the window. Figures alone never tell a bot payment from one the
// landlord entered.

export type BotUndoCode = 'expired' | 'changed' | 'none';
export type BotUndoLook =
  | { state: 'ask' | 'already'; receipt: AnyRecord; afterCents: number }
  | { state: 'refused'; code: BotUndoCode };
export type BotUndoAnswer =
  | { state: 'undone' | 'already'; receipt: AnyRecord; afterCents: number }
  | { state: 'refused'; code: BotUndoCode };

/** What the month of `term` owes (below 0) or holds in credit, as the Rents list shows it, in cents. */
function _botBalanceOf(rents: unknown, term: number): number {
  const month = (Array.isArray(rents) ? rents : []).find(
    (r: AnyRecord) => !!r && Number(r.term) === Number(term)
  );
  return month ? _cents(FD.toRentData(month).newBalance) : 0;
}

/** The place of the receipt's payment among the month's payments as the window sends them, or -1. */
function _botPaymentOf(month: AnyRecord, receipt: AnyRecord): number {
  if (receipt.named !== true) return -1;
  const kept = (month.payments as AnyRecord[]).filter((p) => Number(p?.amount) > 0);
  const named = kept.map((p, i) => [p, i] as [AnyRecord, number]).filter(([p]) => p?.dialogueId === receipt.dialogueId);
  if (named.length !== 1) return -1;
  const [[p, i]] = named;
  // as the bot wrote it: its amount, date, method and reference, no note, no discount, no extra charge
  return _cents(p.amount) === Number(receipt.amountCents) &&
    p.date === receipt.date &&
    p.type === receipt.type &&
    p.reference === BOT_REFERENCE &&
    !p.description &&
    !p.notepromo &&
    !p.noteextracharge &&
    !Number(p.promo) &&
    !Number(p.extracharge)
    ? i
    : -1;
}

type BotUndoPlan =
  | { answer: BotUndoLook }
  | { holder: AnyRecord; receipt: AnyRecord; computed: ComputedTerm };

async function _botUndoPlan(realm: CollectionTypes.Realm, dialogueId: string): Promise<BotUndoPlan> {
  const refused = (code: BotUndoCode): BotUndoPlan => ({ answer: { state: 'refused', code } });
  // a tenant written between this read and COMPUTE's own is a 409 there: read again
  for (let attempt = 0; ; attempt++) {
    const holder = (await Collections.Tenant.findOne({
      realmId: realm._id,
      'botReceipts.dialogueId': dialogueId
    }).lean()) as AnyRecord | null;
    const receipt = _botReceiptOf(holder, dialogueId);
    if (!holder || !receipt) return refused('none');
    if (receipt.undone === true) {
      return { answer: { state: 'already', receipt, afterCents: _botBalanceOf(holder.rents, receipt.term) } };
    }
    if (!(Date.now() - new Date(receipt.at).getTime() < BOT_RECENT_MS)) return refused('expired');
    const termStr = _str(receipt.term);
    const month = (Array.isArray(holder.rents) ? holder.rents : []).find(
      (r: AnyRecord) => !!r && Number(r.term) === Number(receipt.term)
    );
    if (
      !month ||
      !Array.isArray(month.payments) ||
      holder.archived === true ||
      (holder.frequency || 'months') !== 'months' ||
      (holder.terminationDate &&
        moment.utc(holder.terminationDate).isBefore(moment.utc(termStr, 'YYYYMMDDHH')))
    ) {
      return refused('changed');
    }
    const k = _botPaymentOf(month, receipt);
    if (k < 0) return refused('changed');
    const payments = _botStoredPayments(month);
    payments.splice(k, 1);
    // the names of the other payments the bot wrote, kept by this save (the window's keeps none)
    const names = (month.payments as AnyRecord[])
      .filter((p) => Number(p?.amount) > 0)
      .map((p) => p?.dialogueId)
      .filter((_, i) => i !== k);
    let computed: ComputedTerm;
    try {
      computed = await _computeByTerm(
        realm,
        termStr,
        {
          _id: String(holder._id),
          month: Number(termStr.slice(4, 6)),
          year: Number(termStr.slice(0, 4)),
          payments
        },
        { version: holder.__v }
      );
    } catch (error: any) {
      // the window could not save the month either: the payment is to be corrected there
      if (error instanceof TypeError || error instanceof RangeError) return refused('changed');
      if (!(error instanceof ServiceError)) throw error;
      if (error.statusCode === 409 && attempt < 2) continue;
      if ([404, 409, 422].includes(Number(error.statusCode))) return refused('changed');
      throw error;
    }
    const out = computed.rents.find((r: AnyRecord) => !!r && Number(r.term) === Number(receipt.term));
    if (out && Array.isArray(out.payments) && out.payments.length === names.length) {
      out.payments.forEach((p: AnyRecord, i: number) => {
        if (typeof names[i] === 'string') p.dialogueId = names[i];
      });
    }
    return { holder, receipt, computed };
  }
}

/**
 * Would the dialogue's payment be taken back now: `ask` with the balance of its month after the
 * undo, `already` (taken back before), or `refused` `expired` | `changed` | `none` (no receipt
 * of that dialogue). Never writes.
 */
export async function previewBotUndo(
  realmId: string,
  { dialogueId }: { dialogueId: string }
): Promise<BotUndoLook> {
  const realm = await _botRealm(realmId);
  if (!realm || typeof dialogueId !== 'string' || !dialogueId) return { state: 'refused', code: 'none' };
  const plan = await _botUndoPlan(realm, dialogueId);
  if ('answer' in plan) return plan.answer;
  return {
    state: 'ask',
    receipt: plan.receipt,
    afterCents: _botBalanceOf(plan.computed.rents, plan.receipt.term)
  };
}

/**
 * Takes back the payment of the dialogue `dialogueId`, once: `undone` (written now, with the
 * receipt and the month's balance as the write left it), `already` (its receipt was undone
 * before: nothing written), or `refused` with a code (nothing written). Throws only when the
 * outcome is not known (a database error).
 */
export async function undoBotRentPayment(
  realmId: string,
  { dialogueId }: { dialogueId: string }
): Promise<BotUndoAnswer> {
  const realm = await _botRealm(realmId);
  if (!realm || typeof dialogueId !== 'string' || !dialogueId) return { state: 'refused', code: 'none' };
  for (let attempt = 0; attempt < 3; attempt++) {
    const plan = await _botUndoPlan(realm, dialogueId);
    if ('answer' in plan) return plan.answer as BotUndoAnswer;
    const saved = await _commitByTerm(realm, plan.computed, {
      filter: {
        archived: { $ne: true },
        terminationDate: plan.holder.terminationDate ? new Date(plan.holder.terminationDate) : null,
        botReceipts: {
          // within the 24 hours at the moment of the write, not only at the read
          $elemMatch: {
            dialogueId,
            closed: { $ne: true },
            undone: { $ne: true },
            at: { $gt: new Date(Date.now() - BOT_RECENT_MS) }
          }
        }
      },
      // the payment window's COMMIT, and the receipt marked by the same write
      update: {
        $set: {
          rents: plan.computed.rents,
          'botReceipts.$.undone': true,
          'botReceipts.$.undoneAt': new Date()
        },
        $inc: { __v: 1 }
      }
    });
    if (saved) {
      return {
        state: 'undone',
        receipt: _botReceiptOf(saved, dialogueId)!,
        afterCents: _botBalanceOf(saved.rents, plan.receipt.term)
      };
    }
    // the write matched nothing: another write came first; read again
  }
  return { state: 'refused', code: 'changed' };
}
