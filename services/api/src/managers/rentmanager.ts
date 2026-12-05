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
import moment from 'moment';
import { num } from '../utils/greektext.js';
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

function _computeOwedLines(rent: AnyRecord): OwedLine[] {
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
  buildingCharges.forEach((c: AnyRecord, i: number) => {
    const amount = _round(Number(c?.amount) || 0);
    if (amount <= 0.005) return;
    const isRepair = c?.type === 'repair';
    lines.push({
      category: isRepair ? 'repair' : 'buildingCharge',
      // `building:<i>` for a line of the month itself, as always; a share carried in
      // from an earlier month is named by what it is (see `buildingLineKey`).
      lineKey: buildingLineKey(c, i),
      description: String(c?.description || 'Building charge'),
      amount,
      type: c?.type ? String(c.type) : undefined,
      buildingName: c?.buildingName ? String(c.buildingName) : undefined
    });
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
  return lines;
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
function _computeAutoSpreadLines(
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
  frequency: moment.unitOfTime.StartOf
): Promise<AnyRecord> {
  const startTerm = Number(currentDate.startOf(frequency).format('YYYYMMDDHH'));
  const endTerm = Number(currentDate.endOf(frequency).format('YYYYMMDDHH'));

  const [dbOccupants, emailStatus = {}] = await Promise.all([
    _findOccupants(realm, null, startTerm, endTerm),
    _getEmailStatus(
      authorizationHeader,
      locale,
      realm,
      startTerm,
      endTerm
    ).catch((e) => logger.error(String(e)))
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

  const emailStatus =
    (await _getEmailStatus(
      authorizationHeader,
      locale,
      realm,
      Number(term)
    ).catch((e) => logger.error(String(e)))) || {};

  const savedOccupant: AnyRecord = await Collections.Tenant.findOneAndUpdate(
    {
      _id: occupant._id,
      realmId: realm!._id,
      __v: documentVersion
    },
    { $set: { rents: occupant.rents }, $inc: { __v: 1 } },
    { new: true }
  ).lean();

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

  let currentDate = moment.utc().startOf('month');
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
