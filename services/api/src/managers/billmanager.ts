import {
  BillTerm,
  Collections,
  logger,
  Service,
  ServiceError
} from '@microrealestate/common';
import type { ServiceRequest, ServiceResponse } from '@microrealestate/types';
import {
  parseBillPdf,
  paymentCodeOf,
  normalizeBillingId
} from './billparser/index.js';
import { markedLinesOf } from '../businesslogic/carriedshares.js';
import * as billStorage from './billstorage.js';
import {
  billIdentityKey,
  findDuplicateBillByIdentity,
  type DuplicateBillMatch
} from './billidentity.js';
import {
  chipsOfMatch,
  computeIdf,
  extractElements,
  ibanSpans,
  isValidIBAN,
  isValidRF,
  proposeCandidate,
  receiptPaymentDate,
  receiptWordsOf,
  repairMatchKeys,
  scoreTokens,
  type BillElements
} from './billparser/matching.js';
import { paymentStringDocumentKey } from './billparser/eydap.js';
import {
  amountToType,
  copyAmong,
  offerStands,
  storedOfferOf,
  typedFiguresOf
} from './billparser/amounttotype.js';
import { paymentCodeCentsOf } from './billparser/codeamount.js';
import { validateObjectId } from '../validators.js';
// The pure reading of a stored bill, shared with the statement save, the owner writer and the
// owner readers (deep path: the barrel of common is replaced wholesale in the suites).
import {
  isChargedBill,
  legacyChargedOf,
  monthChargeOf,
  monthFigureOf,
  monthStatementEntries,
  ownChargeOf,
  sameFigure
} from '@microrealestate/common/dist/utils/billheld.js';
import { orgNow, orgToday } from '../utils/orgclock.js';
import { refusal } from '../utils/refusal.js';
import { euro, monthYearAccusative } from '../utils/greektext.js';
import { nameForText } from '../utils/nameForText.js';
import axios from 'axios';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Req = ServiceRequest<any, any, any>;
type Res = ServiceResponse;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * The charge month. Delegates to the ONE shared rule — see
 * `common/utils/billterm.computeChargeTerm`, which explains why it is the ISSUE
 * month and not the end of the measured period. This wrapper exists only so the
 * call sites read the same as before.
 */
function computeDefaultTerm(bill: {
  issueDate?: Date | string | null;
  periodEnd?: Date | string | null;
}): number {
  // A bill without either date cannot reach here: parse requires periodEnd.
  return BillTerm.computeChargeTerm(bill) as number;
}

/**
 * Bridge a confirmed bill's amount into the tenant-charge engine by calling the
 * existing saveMonthlyStatement route (which owns all allocation / owner /
 * vacant logic). The route replaces the rows of the expenses it is sent and keeps
 * every other row of the month, so only the bill's expense is sent: sending the
 * month's other expenses back split their rows again by today's method (B8).
 * We reuse the route (not the 400-line handler as a function) via an internal
 * self-call with a minted service token, exactly as leaseExpiryScanner does for
 * the emailer.
 */
// PURE + EXPORTED for unit testing. The entries the bridge posts for a bill: its
// expense alone, at the month's figure the caller computed (the sum of the month's
// bills, TWOBILLS). `building` and `term` stay in the signature for its callers.
export function buildStatementEntries(
  _building: any,
  expenseId: string,
  amount: number,
  description: string,
  _term: number
): { expenseId: string; amount: number; description: string }[] {
  return [{ expenseId: String(expenseId), amount, description }];
}

/** A text with the shape of `billIdentityKey`'s (six parts; days and cents where they go). */
export function isIdentityKey(key: unknown): key is string {
  return (
    typeof key === 'string' &&
    key.length <= 300 &&
    /^[^|]*\|(\d{4}-\d{2}-\d{2})?\|(\d{4}-\d{2}-\d{2})?\|(\d{4}-\d{2}-\d{2})?\|-?\d+\|[^|]*$/.test(
      key
    )
  );
}

/**
 * U4: ONE repair of the bills' indexes at a time in the process. Every confirm that meets
 * the old unique index — of any building — waits for the same repair, then writes again
 * once; a second `syncIndexes` started beside the first would fail and refuse its bill.
 */
let billIndexRepair: Promise<unknown> | null = null;
export function repairBillIndexes(): Promise<unknown> {
  if (!billIndexRepair) {
    billIndexRepair = Collections.Bill.syncIndexes().finally(() => {
      billIndexRepair = null;
    });
  }
  return billIndexRepair;
}

/** A duplicate key on the OLD unique index of a month (realm, building, expense, term). */
export function onOldMonthIndex(err: any): boolean {
  if (!err || err.code !== 11000 || !err.keyPattern) return false;
  return (
    Object.keys(err.keyPattern).sort().join(',') ===
    'buildingId,expenseId,realmId,term'
  );
}

/** A stored bill read with `.lean()`, answered as a document is (`toObject`). */
function storedDoc(stored: any): any {
  const doc: any = { ...stored };
  Object.defineProperty(doc, 'toObject', {
    enumerable: false,
    value: () => ({ ...doc })
  });
  return doc;
}

export { isChargedBill, legacyChargedOf, monthChargeOf, monthFigureOf, ownChargeOf };

/**
 * CARD-Q R9: what charging a stored bill from the card of its copy takes: the STORED bill's own figure
 * (`ownChargeOf`), whatever the proof the card sent back says; the proof only decided that it may.
 */
export function storedChargeOf(stored: any, _proof?: unknown): number {
  return ownChargeOf(stored);
}

/** CARD-Q part 1: `{ paymentCodeCents }` beside a payment code drawn, when the code carries an amount. */
function codeCentsOf(reading: any, code: { irisCodeBase64?: string }): { paymentCodeCents?: number } {
  const cents = code.irisCodeBase64 ? paymentCodeCentsOf(reading) : null;
  return cents === null ? {} : { paymentCodeCents: cents };
}

async function bridgeChargeToStatement(
  realmId: string,
  buildingId: string,
  expenseId: string,
  term: number,
  amount: number,
  description: string
): Promise<unknown[]> {
  const building: any = await Collections.Building.findOne({
    _id: buildingId,
    realmId
  }).lean();
  if (!building) {
    throw new ServiceError(`Building ${buildingId} not found`, 404);
  }

  const expenses = buildStatementEntries(
    building,
    expenseId,
    amount,
    description,
    term
  );

  // Internal self-call to the monthly-statement route. api serves its routes
  // under the /api/v2 base (the gateway target API_URL is http://api:8200/api/v2),
  // so a bare /buildings/... 404s — verified. Hit our own port under /api/v2.
  // NOTE: the '/api/v2' base below is a literal that must track the router mount
  // (routes.ts). If the mount prefix ever changes, this self-call must change too;
  // a shared API_SELF_BASE config would remove the coupling (future cleanup).
  const { PORT } = Service.getInstance().envConfig.getValues() as any;
  const port = PORT || process.env.PORT || 8200;
  const token = await Service.getInstance().createServiceToken(
    'administrator',
    realmId
  );
  const saved = await axios.post(
    `http://localhost:${port}/api/v2/buildings/${buildingId}/monthly-statement`,
    // `onlyPosted`: every other row of the month stays as stored, an expense not in force
    // that month included, and no owner row is cleaned (a bill changes its own expense only)
    { term, expenses, onlyPosted: true },
    {
      headers: {
        authorization: `Bearer ${token}`,
        organizationid: realmId
      },
      timeout: 30_000
    }
  );
  // What became of THIS bill's shares, tenant by tenant, as the statement save read it
  // back from their rents (buildingmanager saveMonthlyStatement, `statementOutcome`).
  // The statement holds every expense of the month; a bill answers for its own.
  const outcome: unknown = saved?.data?.statementOutcome;
  return (Array.isArray(outcome) ? outcome : []).filter(
    (o: any) => o && String(o.expenseId) === String(expenseId)
  );
}

/**
 * The 9-digit BODY of a ΔΕΗ αριθμός παροχής, or null when the value isn't that
 * shape.
 *
 * WHY: a ΔΕΗ bill prints the παροχή as a 9-digit body plus a 3-digit check
 * suffix («9 99935585-016» → 999935585 + 016), but the same meter is routinely
 * RECORDED without the suffix — every one of the supply numbers in the live realm
 * is stored as the bare 9 digits (measured 2026-08-10). Strict equality therefore
 * matched nothing: a real ΔΕΗ bill could never link to the apartment it belongs
 * to, which is exactly the symptom reported on 2026-08-09.
 */
export function supplyBody(normalized: string): string | null {
  if (!normalized) return null;
  if (!/^\d{9,12}$/.test(normalized)) return null;
  return normalized.slice(0, 9);
}

/**
 * Do two supply numbers denote the same meter?
 *
 * Exact match, else same 9-digit body — because one side may carry the printed
 * check suffix and the other may not. This is a MONEY-ROUTING decision (it picks
 * which expense a bill charges), so the loosening is bounded: it only ignores a
 * SUFFIX, never a prefix, and callers must additionally refuse when the body is
 * ambiguous within the realm (see the collision guards below). The live realm
 * already contains two units sharing one body, so ambiguity is not theoretical.
 */
export function sameSupply(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const ba = supplyBody(a);
  const bb = supplyBody(b);
  return !!ba && !!bb && ba === bb;
}

/**
 * THE canonical bill→expense matcher. EXPORTED because more than one ingest
 * surface needs it: the upload dialog (parseBills, below) and the Telegram
 * poller (jobs/telegramInboxScanner). The poller used to carry a hand-copied
 * reimplementation whose comment claimed "same matching rule as parseBills" —
 * true the day it was written, false the moment this function learned to compare
 * the 9-digit body, and nothing failed to say so. One function, one rule.
 */
export async function findExpenseByBillingId(
  realmId: string,
  normalizedBillingId: string
): Promise<{
  building: any;
  expense: any;
} | null> {
  const { hit } = await findExpenseMatch(realmId, normalizedBillingId);
  return hit;
}

/**
 * The same lookup, but it distinguishes AMBIGUOUS from NOTHING-MATCHED.
 *
 * Both collapse to `null` above, and a caller that treats them alike makes a bad
 * decision: when two expenses share a παροχή, the two strongest candidates are
 * discarded and a WEAKER source (a shared meter, a unit) gets proposed instead —
 * pre-attributing the bill to a building the evidence did not point at. Ambiguity
 * means "ask the operator", so it must stop the fallthrough, not feed it.
 */
export async function findExpenseMatch(
  realmId: string,
  normalizedBillingId: string,
  // the organisation's buildings when the caller has read them (resolveBillTarget's `ctx`)
  loaded?: any[]
): Promise<{
  status: 'match' | 'ambiguous' | 'none';
  hit: { building: any; expense: any } | null;
}> {
  const buildings: any[] = loaded ?? (await Collections.Building.find({ realmId }).lean());

  // Compute the current YYYYMMDDHH term — soft-deleted expenses carry
  // endTerm < current and must be skipped so a freshly imported bill does
  // not auto-link to a retired expense.
  const currentTerm = Number(
    orgNow().startOf('month').format('YYYYMMDDHH')
  );

  // Collect EVERY candidate rather than returning the first, so an ambiguous
  // suffix-insensitive match can be refused instead of silently resolved to
  // whichever building happened to be iterated first. An exact match always wins
  // over a body-only match — a fully-written παροχή is stronger evidence.
  const exact: { building: any; expense: any }[] = [];
  const byBody: { building: any; expense: any }[] = [];
  for (const building of buildings) {
    for (const expense of building.expenses || []) {
      if (!expense.billingId) continue;
      // Skip soft-deleted (endTerm < current) expenses.
      if (expense.endTerm && Number(expense.endTerm) < currentTerm) continue;
      const expenseNormalized = normalizeBillingId(expense.billingId);
      if (expenseNormalized === normalizedBillingId) {
        exact.push({ building, expense });
      } else if (sameSupply(expenseNormalized, normalizedBillingId)) {
        byBody.push({ building, expense });
      }
    }
  }
  if (exact.length === 1) return { status: 'match', hit: exact[0] };
  // More than one expense carries the SAME παροχή: the realm is ambiguous and
  // guessing would charge the wrong expense. Report no match so the operator
  // chooses, which is the same path an unknown bill already takes.
  if (exact.length > 1) {
    logger.warn(
      `bill match ambiguous: ${exact.length} expenses share this παροχή — asking the operator`
    );
    return { status: 'ambiguous', hit: null };
  }
  if (byBody.length === 1) return { status: 'match', hit: byBody[0] };
  if (byBody.length > 1) {
    logger.warn(
      `bill match ambiguous on the 9-digit body: ${byBody.length} expenses — asking the operator`
    );
    return { status: 'ambiguous', hit: null };
  }
  return { status: 'none', hit: null };
}

/**
 * Match a bill's αριθμός παροχής against the BUILDING's shared (κοινόχρηστοι)
 * meters — the stairwell/lift ΔΕΗ supply, the common ΕΥΔΑΠ supply.
 *
 * Tried BEFORE the per-unit lookup, and returns a deliberately DIFFERENT shape,
 * because the two mean opposite things for the money: a unit match is one
 * apartment's own bill (`single_unit`, the whole amount to that apartment), while
 * a shared-meter match must be split across the building (χιλιοστά). Conflating
 * them would bill the entire building's shared electricity to a single flat.
 */
// EXPORTED for the same reason as findExpenseByBillingId: every ingest surface
// must recognise a κοινόχρηστος meter identically, or a shared bill is matched on
// one path and left unmatched on another.
export type SharedMeterHit = {
  buildingId: string;
  buildingName: string;
  provider: string;
  label?: string;
};

/** Convenience wrapper for callers that don't distinguish ambiguous from none. */
export async function findSharedMeter(
  realmId: string,
  normalizedBillingId: string
): Promise<SharedMeterHit | null> {
  const { hit } = await findSharedMeterMatch(realmId, normalizedBillingId);
  return hit;
}

/**
 * Three-state, for the same reason `findExpenseMatch` is: a caller that reads
 * ambiguous as "nothing here" proceeds to WEAKER evidence. One tier down is the
 * per-unit lookup, which bills the whole shared supply to a single apartment.
 */
export async function findSharedMeterMatch(
  realmId: string,
  normalizedBillingId: string,
  loaded?: any[]
): Promise<{
  status: 'match' | 'ambiguous' | 'none';
  hit: SharedMeterHit | null;
}> {
  if (!normalizedBillingId) return { status: 'none', hit: null };
  const buildings: any[] = loaded ?? (await Collections.Building.find({ realmId }).lean());
  const hits: {
    buildingId: string;
    buildingName: string;
    provider: string;
    label?: string;
  }[] = [];
  for (const building of buildings as any[]) {
    for (const meter of building.sharedMeters || []) {
      if (!meter?.supplyNumber) continue;
      if (
        sameSupply(normalizeBillingId(String(meter.supplyNumber)), normalizedBillingId)
      ) {
        hits.push({
          buildingId: String(building._id),
          buildingName: building.name || '',
          provider: String(meter.provider || 'other'),
          label: meter.label || undefined
        });
      }
    }
  }
  if (hits.length === 1) return { status: 'match', hit: hits[0] };
  if (hits.length > 1) {
    logger.warn(
      `shared-meter match ambiguous: ${hits.length} meters — asking the operator`
    );
    // AMBIGUOUS, and it must NOT read as "no shared meter". Collapsing the two
    // into null let the caller fall through to the per-unit tier, which proposes
    // `single_unit` — the whole building's shared supply billed to ONE flat while
    // every other unit pays zero. That is the precise outcome the shared-meter
    // feature exists to prevent, and the write-time collision guard cannot cover
    // it: that guard is per-building and order-dependent (record the meter first,
    // let the E9 import write the unit's supply after, and it never re-runs).
    return { status: 'ambiguous', hit: null };
  }
  return { status: 'none', hit: null };
}

/**
 * Match a bill's αριθμός παροχής (billingId) to a specific UNIT by its stored
 * supply number (unit.electricitySupplyNumber, the ΔΕΗ παροχή populated from E9
 * / building import). When it hits we know the building AND the exact apartment
 * — so a "no existing δαπάνη" bill can pre-fill create-expense with the building
 * selected + single_unit allocation targeting that apartment. Compared on the
 * normalized digits so spacing/dashes don't matter.
 *
 * Returns null when no unit carries that supply number (common — many bills are
 * building-level, or the unit's number was never imported).
 */
// EXPORTED for the same reason as the two matchers above: the Telegram poller
// needs the SAME third tier the upload path has. Without it the bot resolved only
// expense + shared meters, so a bill whose παροχή identifies an APARTMENT — the
// commonest case, and the exact shape of the ΔΕΗ bill reported on 2026-08-09 —
// arrived unmatched by bot while matching on upload.
export interface UnitHit {
  buildingId: string;
  buildingName: string;
  propertyId: string;
  unitLabel: string;
}

/**
 * Back-compat wrapper: the hit only, `null` for both ambiguous and nothing-found.
 * Callers that need the distinction use `findUnitMatch`.
 */
export async function findUnitBySupplyNumber(
  realmId: string,
  normalizedBillingId: string
): Promise<UnitHit | null> {
  const { hit } = await findUnitMatch(realmId, normalizedBillingId);
  return hit;
}

/**
 * The same lookup, distinguishing AMBIGUOUS from NOTHING-MATCHED — the contract
 * `findExpenseMatch` and `findSharedMeterMatch` already use.
 *
 * WHY THE UNIT TIER NEEDED IT TOO. It was the outlier: it detected ambiguity (two
 * apartments sharing a παροχή — the live realm has such a pair), logged it, and then
 * returned the same `null` as a clean miss. `resolveBillTarget` reads that null as
 * "nothing here" and WALKS ON TO THE NEXT KEY, which is precisely what its own
 * docstring forbids: an ambiguity the operator must resolve gets answered by a
 * different identifier, and `single_unit` bills 100% of the amount to whichever
 * apartment that other key happened to find.
 */
export async function findUnitMatch(
  realmId: string,
  normalizedBillingId: string,
  loaded?: any[]
): Promise<{ status: 'match' | 'ambiguous' | 'none'; hit: UnitHit | null }> {
  if (!normalizedBillingId) return { status: 'none', hit: null };
  const buildings: any[] = loaded ?? (await Collections.Building.find({ realmId }).lean());
  type Hit = {
    buildingId: string;
    buildingName: string;
    propertyId: string;
    unitLabel: string;
  };
  const exact: Hit[] = [];
  const byBody: Hit[] = [];
  for (const building of buildings as any[]) {
    for (const unit of building.units || []) {
      // EVERY identifier the apartment carries, not just the ΔΕΗ one. A NOVA or
      // ΕΥΔΑΠ bill for one flat was unmatchable because this loop read
      // `electricitySupplyNumber` alone — so telecom_private/water_private could
      // never be reached by an actual bill, whatever the landlord typed on the
      // apartment. Order is irrelevant: a hit on any of them identifies the flat.
      const candidates = [
        unit.electricitySupplyNumber,
        unit.eydapNumber,
        unit.telecomNumber,
        unit.dehNumber
      ].filter((v) => v != null && String(v).trim() !== '');
      if (!candidates.length) continue;
      const stored = candidates
        .map((v) => normalizeBillingId(String(v)))
        .find(
          (v) => v === normalizedBillingId || sameSupply(v, normalizedBillingId)
        );
      if (!stored) continue;
      const hit: Hit = {
        buildingId: String(building._id),
        buildingName: building.name || '',
        propertyId: String(unit.propertyId || unit._id),
        unitLabel:
          unit.name || unit.unitLabel || unit.atakNumber || 'Διαμέρισμα'
      };
      if (stored === normalizedBillingId) exact.push(hit);
      else if (sameSupply(stored, normalizedBillingId)) byBody.push(hit);
    }
  }
  if (exact.length === 1) return { status: 'match', hit: exact[0] };
  if (exact.length > 1) {
    logger.warn(
      `unit match ambiguous: ${exact.length} units share this supply number — asking the operator`
    );
    return { status: 'ambiguous', hit: null };
  }
  // A body-only match is accepted ONLY when it is unique. The live realm already
  // has two units sharing one 9-digit body (ΟΔΟΣ ΒΗΤΑ, measured 2026-08-10),
  // and `single_unit` bills 100% of the amount to the chosen apartment — so
  // picking one arbitrarily would put the whole bill on the wrong flat.
  if (byBody.length === 1) return { status: 'match', hit: byBody[0] };
  if (byBody.length > 1) {
    logger.warn(
      `unit match ambiguous on the 9-digit body: ${byBody.length} units — asking the operator`
    );
    return { status: 'ambiguous', hit: null };
  }
  return { status: 'none', hit: null };
}

/**
 * KNOWN: the expense the RECORDED bills of this supply sit under. Asked only where every
 * other answer is «none» (resolveBillTarget's end, parseBills' parse-fail path): a landlord
 * who filed the first bill of an unknown supply under an existing expense by hand is not
 * asked again. Derived from the stored bills, never written onto the expense: deleting or
 * undoing that bill takes the knowledge with it (and a bell card that took its target from
 * here asks again, inboxmanager `staleKnownMatch`).
 *
 * Only the bills of the bill's OWN provider count: a ΕΥΔΑΠ registry number may share its
 * nine digits with a ΔΕΗ supply's body. No provider known → not asked.
 *
 * STRICT: every recorded bill of this organisation and provider carrying one of the keys
 * (exactly or by the 9-digit body, both counted) must sit under ONE expense, and that
 * expense must exist and be live as findExpenseMatch reads live. An ended or gone holder,
 * or a bill with no expense, still counts as a holder: a copy of a bill filed under an
 * ended expense must not be routed to its live successor, where the copy guard (per
 * expense and month) cannot see it.
 *
 * Reads on the index {realmId, billingId}: the distinct stored numbers (one entry per
 * number, not per bill), then the bills of the numbers that hit, then the buildings. `ctx`
 * lets one request share the first and the last between several bills (the bell's list).
 */
/** Reads one request shares between several bills (the bell's list): see findExpenseByKnownBill. */
export type KnownCtx = { numbers?: Promise<unknown[]>; buildings?: Promise<any[]> };

export async function findExpenseByKnownBill(
  realmId: string,
  keys: (string | undefined | null)[],
  provider: string | undefined | null,
  ctx: KnownCtx = {}
): Promise<{ key: string; keys: string[]; hit: { building: any; expense: any } } | null> {
  if (typeof provider !== 'string' || !provider) return null;
  const wanted = [
    ...new Set(keys.map((k) => (k ? normalizeBillingId(String(k)) : '')).filter(Boolean))
  ];
  if (!wanted.length) return null;
  // (a query run twice is refused by mongoose: each is read once, as a promise)
  ctx.numbers ??= Promise.resolve(Collections.Bill.distinct('billingId', { realmId }));
  const numbers: unknown[] = await ctx.numbers;
  let key = '';
  const hits = numbers.filter((v) => {
    const n = v === null || v === undefined ? '' : normalizeBillingId(String(v));
    const k = n && wanted.find((w) => w === n || sameSupply(n, w));
    if (k && (!key || wanted.indexOf(k) < wanted.indexOf(key))) key = k;
    return !!k;
  });
  if (!hits.length) return null;
  // A number stored as something else than text (only a raw write makes one) cannot be read
  // back: the model casts `$in` to text, so its bill would not be counted as a holder.
  if (hits.some((v) => typeof v !== 'string')) return null;
  const rows: any[] = await Collections.Bill.find(
    { realmId, billingId: { $in: hits } },
    { buildingId: 1, expenseId: 1, provider: 1 }
  ).lean();
  const own = rows.filter((r) => r.provider === provider);
  if (!own.length) return null;
  const holderOf = (r: any) =>
    `${String(r.buildingId ?? '').toLowerCase()}|${String(r.expenseId ?? '').toLowerCase()}`;
  ctx.buildings ??= Promise.resolve(Collections.Building.find({ realmId }).lean());
  const buildings: any[] = (await ctx.buildings) || [];
  const currentTerm = Number(orgNow().startOf('month').format('YYYYMMDDHH'));
  const live = (holder: string) => {
    const [buildingId, expenseId] = holder.split('|');
    if (!buildingId || !expenseId) return null;
    const building = buildings.find((b) => String(b._id).toLowerCase() === buildingId);
    const expense = (building?.expenses || []).find(
      (e: any) => String(e._id).toLowerCase() === expenseId
    );
    if (!expense) return null;
    if (expense.endTerm && Number(expense.endTerm) < currentTerm) return null;
    return { building, expense };
  };
  const holders = new Set(own.map(holderOf));
  if (holders.size !== 1) return null;
  const hit = live([...holders][0]);
  return hit ? { key, keys: wanted, hit } : null;
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/**
 * POST /bills/parse
 * Accept multipart PDFs (field: "bills"), parse and return results
 * for user confirmation. Does NOT save anything.
 */
/**
 * Run the three-tier lookup over EVERY identifier a bill offers, in order.
 *
 * WHY MORE THAN ONE KEY. A bill prints several numbers and the landlord may have
 * recorded any of them. ΕΥΔΑΠ prints an ΑΡΙΘΜΟΣ ΜΕΤΡΗΤΗ (the physical meter — the
 * right key, and the parser's primary), an ΑΡΙΘΜΟΣ ΛΟΓΑΡΙΑΣΜΟΥ and an ΑΡΙΘΜΟΣ
 * ΜΗΤΡΩΟΥ. Rows entered before the meter was settled on hold one of the latter two,
 * and matching only the primary would tell that landlord their own bill is
 * unrecognised — a failure with no visible cause, since every number on the screen
 * looks right.
 *
 * THE ORDER IS LOAD-BEARING, and it is tiers-within-key, not keys-within-tier: all
 * three tiers are tried for the primary key before the next key is considered. The
 * primary is the strongest evidence available; finding a weaker-tier hit on an
 * ALTERNATE key while the primary had a stronger one would attribute the bill to the
 * lesser match. Concretely: if the meter number matches a configured δαπάνη, that
 * wins over the account number matching a bare shared meter.
 *
 * AMBIGUITY STOPS THE WALK. If any key produces `ambiguous` at any tier, resolution
 * ends there and NO target is proposed — the same rule each tier already applies
 * internally. Continuing to the next key would answer a question the operator has to
 * answer, using evidence that was just refused for being unclear.
 */
export interface BillTargetResolution {
  /** The key that actually resolved, so a caller can say which number matched. */
  matchedKey?: string;
  /** KNOWN: set only when the expense came from the recorded bills: the numbers asked. */
  recordedBillKeys?: string[];
  expenseStatus: 'match' | 'ambiguous' | 'none';
  expenseHit: Awaited<ReturnType<typeof findExpenseMatch>>['hit'];
  sharedStatus: 'match' | 'ambiguous' | 'none' | 'skip';
  sharedHit: Awaited<ReturnType<typeof findSharedMeterMatch>>['hit'];
  /** Three-state like the others, so an ambiguous apartment is not read as a miss. */
  unitStatus: 'match' | 'ambiguous' | 'none';
  unitHit: UnitHit | null;
}

export async function resolveBillTarget(
  realmId: string,
  keys: (string | undefined | null)[],
  // the bill's provider: only the recorded bills of that provider are asked (KNOWN)
  provider?: string | null,
  // shared reads (the bell asks again for every marked item of its list): one read of the
  // buildings for every tier of every item
  ctx?: KnownCtx
): Promise<BillTargetResolution> {
  const loaded = ctx
    ? await (ctx.buildings ??= Promise.resolve(Collections.Building.find({ realmId }).lean()))
    : undefined;
  const tried = new Set<string>();
  // The nothing-matched answer. It was a `let` reassigned at the end of every
  // iteration to the same literal it was initialised with — dead code the review
  // flagged, and removing it made the compiler point out it was never a variable.
  const nothingMatched: BillTargetResolution = {
    expenseStatus: 'none',
    expenseHit: null,
    sharedStatus: 'none',
    sharedHit: null,
    unitStatus: 'none',
    unitHit: null
  };
  for (const raw of keys) {
    const key = raw ? normalizeBillingId(String(raw)) : '';
    // Skip blanks and repeats: the primary is often one of the alternates too, and
    // re-querying it would double the DB work for the same answer.
    if (!key || tried.has(key)) continue;
    tried.add(key);

    const expense = await findExpenseMatch(realmId, key, loaded);
    if (expense.hit) {
      return {
        matchedKey: key,
        expenseStatus: 'match',
        expenseHit: expense.hit,
        sharedStatus: 'skip',
        sharedHit: null,
        unitStatus: 'none',
        unitHit: null
      };
    }
    if (expense.status === 'ambiguous') {
      return {
        matchedKey: key,
        expenseStatus: 'ambiguous',
        expenseHit: null,
        sharedStatus: 'skip',
        sharedHit: null,
        unitStatus: 'none',
        unitHit: null
      };
    }

    const shared = await findSharedMeterMatch(realmId, key, loaded);
    if (shared.hit) {
      return {
        matchedKey: key,
        expenseStatus: 'none',
        expenseHit: null,
        sharedStatus: 'match',
        sharedHit: shared.hit,
        unitStatus: 'none',
        unitHit: null
      };
    }
    if (shared.status === 'ambiguous') {
      return {
        matchedKey: key,
        expenseStatus: 'none',
        expenseHit: null,
        sharedStatus: 'ambiguous',
        sharedHit: null,
        unitStatus: 'none',
        unitHit: null
      };
    }

    const unit = await findUnitMatch(realmId, key, loaded);
    if (unit.hit) {
      return {
        matchedKey: key,
        expenseStatus: 'none',
        expenseHit: null,
        sharedStatus: 'none',
        sharedHit: null,
        unitStatus: 'match',
        unitHit: unit.hit
      };
    }
    if (unit.status === 'ambiguous') {
      // Two apartments claim this παροχή. Stopping here is the same rule the two
      // tiers above apply: continuing to the next key would answer, with weaker
      // evidence, a question only the operator can — and `single_unit` puts 100% of
      // the amount on one flat, so a wrong answer is the whole bill in the wrong
      // place. Before this the unit tier returned a bare null and the walk continued.
      return {
        matchedKey: key,
        expenseStatus: 'none',
        expenseHit: null,
        sharedStatus: 'none',
        sharedHit: null,
        unitStatus: 'ambiguous',
        unitHit: null
      };
    }
  }
  // KNOWN: asked only here, where every key and every tier answered «none» — a bill that
  // matches or is ambiguous today answers as today. A failed look gives today's answer.
  const known = await findExpenseByKnownBill(realmId, keys, provider, ctx).catch((err: any) => {
    logger.warn(`bill match: the recorded bills could not be read (${err?.constructor?.name ?? typeof err})`);
    return null;
  });
  if (known) {
    return {
      matchedKey: known.key,
      recordedBillKeys: known.keys,
      expenseStatus: 'match',
      expenseHit: known.hit,
      sharedStatus: 'skip',
      sharedHit: null,
      unitStatus: 'none',
      unitHit: null
    };
  }
  return nothingMatched;
}

export async function parseBills(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }

  const files = (req as any).files as Express.Multer.File[];
  if (!files || files.length === 0) {
    throw refusal('Δεν βρέθηκαν αρχεία PDF', 422);
  }

  // NOTE: the old "at least one expense in the realm has a billingId" precheck
  // was removed (§2.1b) — with the new "no match → create expense from OCR"
  // flow, a fresh building with zero billingIds must still be parseable.
  // findExpenseByBillingId returns null gracefully when nothing matches; the
  // UI handles that case instead of the parse being blocked up-front.
  const results = [];

  for (const file of files) {
    // Isolate per-file: a throw in parseBillPdf (OCR decode failure, pixel-bomb
    // reject, corrupt PDF) must fail ONLY this file, not 500 the whole batch —
    // the other files in the upload still parse and are shown to the user.
    let parseResult;
    try {
      parseResult = await parseBillPdf(file.buffer);
    } catch (err: any) {
      logger.error(
        `parseBillPdf threw for ${file.originalname}: ${err?.message || err}`
      );
      results.push({
        filename: nameForText(file.originalname),
        success: false,
        error: err?.message || 'Αποτυχία ανάλυσης λογαριασμού',
        // Greek when the error says so, or when the literal Greek fallback is what is sent
        ...(!err?.message || err.el === true ? { el: true } : {})
      });
      continue;
    }

    if (!parseResult.success || !parseResult.bill) {
      // PARSE-FAIL SURFACE (2026-08-09): report what the OCR DID read, not just
      // the error. Three real ΔΕΗ bills failed on the παροχή alone while their
      // amount, period, dates and RF were parsed correctly and thrown away — the
      // landlord waited ~51s per file for a bare «Δεν βρέθηκε αριθμός παροχής».
      //
      // `partial` is diagnostic/prefill ONLY (see PartialBillFields). It is NOT
      // a bill: there is no `parsed` key here, so nothing downstream can confirm
      // it — the confirm path requires `parsed`, and a partial by definition
      // lacks a field the ledger needs.
      const partial = (parseResult as any).partial;
      // If the παροχή WAS recovered, we can still answer the question the
      // create-expense offer depends on: does this supply number already belong
      // to an expense? The offer is only made when it does NOT (per the user's
      // instruction), so an unparseable bill for an ALREADY-CONFIGURED expense
      // must say so instead of inviting a duplicate έξοδο.
      let existingMatch = null;
      let unitMatch = null;
      let sharedMeterMatch = null;
      // These two lookups hit Mongo, and they run INSIDE the per-file loop but
      // OUTSIDE the try/catch above (which closes at the parse). Unwrapped, a DB
      // fault here would propagate to asyncWrapper and 500 the WHOLE batch —
      // discarding every sibling file's successful parse plus minutes of OCR, and
      // defeating the per-file isolation this loop exists to provide. Both
      // variables are already initialised to null, so degrading to "no match
      // information" is the correct fallback: the card then offers the manual
      // path, which is what it would offer anyway for an unmatched bill.
      // AMOUNT-G (D1): a bill read WHOLE whose amount was not kept is matched exactly as the
      // accepted bill is below: by every number it printed (ΕΥΔΑΠ: the meter, then the account
      // and the registry number), with its provider, through resolveBillTarget
      let matchAmbiguous: 'expense' | 'sharedMeter' | 'unit' | undefined;
      // AMOUNT-G-2: a photographed bill read whole but for its amount (billparser/amounttotype.ts)
      // is THE bill, its amount typed on its card (below)
      const reading = {
        ...partial,
        provider: partial?.provider || (parseResult as any).detectedProvider,
        textSource: (parseResult as any).textSource
      };
      const typedOnCard = amountToType(reading);
      if ((parseResult as any).amountNotKept && partial?.billingIdNormalized) {
        try {
          const r = await resolveBillTarget(
            realmId,
            [partial.billingIdNormalized, ...(partial.alternateBillingIds || [])],
            partial.provider
          );
          existingMatch = r.expenseHit
            ? {
                buildingId: String(r.expenseHit.building._id),
                buildingName: r.expenseHit.building.name,
                expenseId: String(r.expenseHit.expense._id),
                expenseName: r.expenseHit.expense.name
              }
            : null;
          sharedMeterMatch = r.sharedHit;
          unitMatch = r.unitHit;
          matchAmbiguous =
            r.expenseStatus === 'ambiguous'
              ? 'expense'
              : r.sharedStatus === 'ambiguous'
                ? 'sharedMeter'
                : r.unitStatus === 'ambiguous'
                  ? 'unit'
                  : undefined;
        } catch (err: any) {
          logger.error(
            `parse-fail match lookup failed for ${file.originalname}: ${err?.message || err}`
          );
        }
      } else if (partial?.billingIdNormalized) {
        try {
          const { status, hit: m } = await findExpenseMatch(
            realmId,
            partial.billingIdNormalized
          );
          existingMatch = m
            ? {
                buildingId: String(m.building._id),
                buildingName: m.building.name,
                expenseId: String(m.expense._id),
                expenseName: m.expense.name
              }
            : null;
          // `status === 'ambiguous'` means several expenses claim this παροχή. Do
          // NOT fall through: proposing a shared meter or a unit would pre-attribute
          // the bill to weaker evidence than the candidates just rejected.
          if (status === 'none') {
            // Shared meter first, for the same reason as the success path: a
            // κοινόχρηστο must never be prefilled as `single_unit`.
            const sm = await findSharedMeterMatch(
              realmId,
              partial.billingIdNormalized
            );
            sharedMeterMatch = sm.hit;
            // Only a genuine absence may fall through to the unit tier. An
            // AMBIGUOUS shared meter falling through here would propose
            // `single_unit` for a building-wide supply.
            if (sm.status === 'none') {
              const unit = await findUnitMatch(
                realmId,
                partial.billingIdNormalized
              );
              unitMatch = unit.hit;
              // KNOWN, as at the end of resolveBillTarget (the bot's door for a partly
              // read bill): only when all three tiers answered «none»
              if (unit.status === 'none') {
                const known = await findExpenseByKnownBill(
                  realmId,
                  [partial.billingIdNormalized],
                  (parseResult as any).detectedProvider
                );
                if (known) {
                  existingMatch = {
                    buildingId: String(known.hit.building._id),
                    buildingName: known.hit.building.name,
                    expenseId: String(known.hit.expense._id),
                    expenseName: known.hit.expense.name
                  };
                }
              }
            }
          }
        } catch (err: any) {
          logger.error(
            `parse-fail match lookup failed for ${file.originalname}: ${err?.message || err}`
          );
        }
      }
      // AMOUNT-G-2: everything the accepted card is sent (its payment code, its month, what the month
      // holds and whether this document is one of its bills: the copy check, F-a, without the total it
      // lacks), never an amount. confirmBills takes the typed one.
      let toType: Record<string, unknown> = {};
      if (typedOnCard) {
        let code: { irisCodeBase64?: string; paymentCodeKind?: 'qr' | 'barcode' } = {};
        try {
          code = await paymentCodeOf(reading);
        } catch (e) {
          logger.debug(`payment code generation failed for ${file.originalname}: ${e}`);
        }
        const proposedTerm = computeDefaultTerm(reading);
        let month: Record<string, unknown> = {};
        if (existingMatch) {
          try {
            const stored: any[] = await Collections.Bill.find({
              realmId,
              buildingId: existingMatch.buildingId,
              expenseId: existingMatch.expenseId,
              term: proposedTerm
            }).lean();
            if (stored.length) {
              // the copy check of every door (amounttotype.ts `copyAmong`), its total not compared;
              // R2: a card to type that is a copy is never charged (no «charge later» is offered)
              const same: any = copyAmong(reading, true, stored);
              // CARD-Q part 2: a bill stored with a TYPED amount and not charged is charged from the
              // card of its copy, with its own figures, which the card shows; R2: offered with its id,
              // the proof the card sends back (amounttotype.ts `storedOfferOf`, `offerStands`)
              const figures = same ? storedOfferOf(same) : null;
              month = {
                existingAmounts: stored.map((b) => b.totalAmount),
                existingAmount: stored[0].totalAmount,
                // R11: a copy of a bill stored with a TYPED amount offers no charge at all
                ...(same?.amountTyped === true ? { copyOfTyped: true } : {}),
                ...(figures ? { copyUncharged: true, storedFigures: figures } : {}),
                ...(same ? { copy: true } : {})
              };
            } else {
              const duplicate = await findDuplicateBillByIdentity(
                realmId,
                existingMatch.buildingId,
                existingMatch.expenseId,
                reading,
                proposedTerm
              );
              if (duplicate) month = { duplicate };
            }
          } catch (err: any) {
            // as the match lookups above: no month information rather than a failed batch
            logger.error(
              `parse-fail month lookup failed for ${file.originalname}: ${err?.message || err}`
            );
          }
        }
        toType = {
          amountToType: true,
          parsed: {
            provider: reading.provider,
            billingId: reading.billingId,
            billingIdNormalized: reading.billingIdNormalized,
            periodStart: reading.periodStart,
            periodEnd: reading.periodEnd,
            issueDate: reading.issueDate,
            dueDate: reading.dueDate,
            rfCode: reading.rfCode,
            paymentCode: reading.paymentCode,
            ...code,
            // CARD-Q part 1: the amount the code drawn carries, for the line under it
            ...codeCentsOf(reading, code),
            proposedTerm,
            ocrText: ((parseResult as any).rawText || '').slice(0, 4000),
            textSource: reading.textSource,
            // only the observations about what is still read: one about the amounts speaks of
            // figures this reading no longer has
            warnings: (reading.warnings || []).filter((c: string) =>
              [
                'payment-string-does-not-corroborate',
                'registry-number-disagrees',
                'period-disagrees',
                'consumption-from-tiers-only',
                'tiers-do-not-sum-to-consumption'
              ].includes(c)
            )
          },
          ...month
        };
      }
      results.push({
        filename: nameForText(file.originalname),
        success: false,
        error: parseResult.error,
        // every text a parser returns is Greek the api wrote (billparser/*.ts)
        el: true,
        detectedProvider: (parseResult as any).detectedProvider,
        partial,
        // The already-configured expense this failed bill belongs to, if any.
        match: existingMatch,
        // The building/apartment its παροχή identifies, so a hand-created έξοδο
        // starts on the right building.
        unitMatch,
        // The building's SHARED meter, when the παροχή is a κοινόχρηστος one.
        // Mutually exclusive with unitMatch (see the success path).
        sharedMeterMatch,
        ...(matchAmbiguous ? { matchAmbiguous } : {}),
        ocrText: ((parseResult as any).rawText || '').slice(0, 4000),
        ...toType
      });
      continue;
    }

    const { bill } = parseResult;

    // Resolve the bill's target across EVERY identifier it printed, not just the
    // primary — see resolveBillTarget. ΕΥΔΑΠ prints three, and a landlord who
    // recorded the account number rather than the meter would otherwise be told
    // their own bill is unrecognised.
    const resolution = await resolveBillTarget(
      realmId,
      [bill.billingIdNormalized, ...(bill.alternateBillingIds || [])],
      bill.provider
    );
    const matchStatus = resolution.expenseStatus;
    const match = resolution.expenseHit;

    // No existing δαπάνη? Identify where the bill belongs from its αριθμός
    // παροχής. SHARED METERS ARE TRIED FIRST and reported separately, because the
    // two outcomes mean opposite things for the money: a shared (κοινόχρηστος)
    // meter must be split across the building by χιλιοστά, while a unit's own
    // meter is billed entirely to that apartment (`single_unit`). Returning them
    // in one field would let a whole building's shared electricity land on one
    // flat. Only computed for the no-match case (a matched bill already knows its
    // building/expense).
    // AMBIGUOUS is not the same as unmatched: several expenses claim this παροχή,
    // so the operator must choose. Falling through would propose a shared meter or
    // an apartment — weaker evidence than the candidates just refused.
    const sharedResult = {
      status: resolution.sharedStatus,
      hit: resolution.sharedHit
    };
    const sharedMeterMatch = sharedResult.hit;
    // The unit tier is reached ONLY when both stronger tiers found nothing at all.
    // 'ambiguous' from either one means the operator must choose, and proposing a
    // `single_unit` charge would be a worse guess than proposing nothing.
    const unitMatch = resolution.unitHit;

    // Generate IRIS QR from RF code + payment code (verified approach).
    // C2 fix: generate regardless of match — the QR is about the bill's
    // payment reference, not the expense match. For providers without a
    // paymentCode (e.g. ΔΕΥΑ Τήνου), generateIrisQr returns null gracefully.
    let irisCodeBase64: string | undefined;
    // 'qr' for the IRIS QR (ΔΕΗ), 'barcode' for a provider that prints a barcode
    // instead (ΕΥΔΑΠ). The UI needs to know which: a QR is square and a Code 128 is
    // wide, so rendering one in the other's box squashes it unreadably — and an
    // unreadable payment code is worse than none.
    let paymentCodeKind: 'qr' | 'barcode' | undefined;
    try {
      // the three-way decision lives in billparser `paymentCodeOf` (the bot draws the same)
      ({ irisCodeBase64, paymentCodeKind } = await paymentCodeOf(bill));
    } catch (e) {
      logger.debug(`payment code generation failed for ${file.originalname}: ${e}`);
    }

    // Check for existing bills in same term+expense
    let existingAmount: number | undefined;
    // TWOBILLS: a month may hold several bills — every amount, for the card to name them;
    // and whether THIS document is one of them (A2: a copy, which cannot be confirmed).
    let existingAmounts: number[] | undefined;
    let copy: true | undefined;
    let copyUncharged: true | undefined;
    // R11: a copy of a bill stored with a TYPED amount: a plain copy, never «charge later»
    let copyOfTyped: true | undefined;
    // CARD-Q part 2: the stored figures the card of such a copy shows and charges, with the stored
    // bill's id (R2: the proof its confirm sends back, amounttotype.ts `storedOfferOf`)
    let storedFigures: ReturnType<typeof storedOfferOf> | undefined;
    // BILL-IDENTITY (bill-OCR audit 2026-07): the probe above keys on the term
    // DERIVED from the OCR'd periodEnd, so it is blind to the failure where the
    // same physical bill derives a DIFFERENT term (misread end date, or the
    // Athens UTC+3 boundary — billparser/deh.ts:37) and upserts as a second Bill
    // that charges the tenants in a second month. This finds that sibling by
    // physical identity instead. Advisory only — see billidentity.ts.
    let duplicate: DuplicateBillMatch | undefined;
    if (match) {
      const proposedTerm = computeDefaultTerm(bill);
      const stored: any[] = await Collections.Bill.find({
        realmId,
        buildingId: String(match.building._id),
        expenseId: String(match.expense._id),
        term: proposedTerm
      }).lean();
      if (stored.length) {
        existingAmount = stored[0].totalAmount;
        existingAmounts = stored.map((b) => b.totalAmount);
        const key = billIdentityKey(bill);
        // R1: also a bill of the month recorded with a TYPED amount, by everything but its total
        const same = copyAmong(bill, false, stored, key);
        if (same) {
          copy = true;
          // V3: a copy of a bill that was not charged can still be charged from the card — R11:
          // decided by the stored bill alone, as on nas, but never over one stored with a TYPED amount
          // (the mark): its figures are the landlord's, not this document's
          if (same.amountTyped === true) {
            copyOfTyped = true;
            // CARD-Q part 2: ...unless it was not charged: then its card shows the STORED bill's own
            // figures, and charges them (confirmBills)
            storedFigures = storedOfferOf(same) ?? undefined;
            if (storedFigures) copyUncharged = true;
          } else if (
            !isChargedBill(
              same,
              monthFigureOf(match.building, String(match.expense._id), proposedTerm)
            )
          ) {
            copyUncharged = true;
          }
        }
      }
      // Only when the same-term probe found nothing — otherwise the operator
      // gets two banners for one file and the actionable one (Replace) is
      // buried. `=== undefined` deliberately mirrors the client's guard in
      // BillImportDialog exactly: a legitimate totalAmount-0 bill must not make
      // the two predicates disagree.
      if (existingAmount === undefined) {
        duplicate = await findDuplicateBillByIdentity(
          realmId,
          String(match.building._id),
          String(match.expense._id),
          bill,
          proposedTerm
        );
      }
    }

    // Slice 6 — persist the raw OCR text (capped) so an incoming απόδειξη can be
    // scored against this bill. ocrText is the SINGLE source of truth for the
    // receipt matcher: parsePaymentReceipts rebuilds the full soft-TF-IDF token
    // bag from it (via extractElements) at match time, folding in the bill's
    // structured strong keys. We do NOT persist a pre-built element bag — a
    // stored snapshot would be a lossy partial (no `tokens`) and go stale.
    results.push({
      filename: nameForText(file.originalname),
      success: true,
      parsed: {
        provider: bill.provider,
        billingId: bill.billingId,
        billingIdNormalized: bill.billingIdNormalized,
        totalAmount: bill.totalAmount,
        periodStart: bill.periodStart,
        periodEnd: bill.periodEnd,
        issueDate: bill.issueDate,
        dueDate: bill.dueDate,
        rfCode: bill.rfCode,
        paymentCode: bill.paymentCode, // C1 fix: was omitted, confirm stores null
        irisCodeBase64,
        ...codeCentsOf(bill, { irisCodeBase64 }),
        // 'qr' | 'barcode'. A Code 128 rendered in the QR's square box is squashed
        // unreadable, and an unreadable payment code is worse than none.
        paymentCodeKind,
        proposedTerm: computeDefaultTerm(bill),
        ocrText: (parseResult.rawText || '').slice(0, 4000),
        // The provenance the card shows. Reported by the parser because only it knows
        // which of its three routes ran; deriving it from ocrText yielded a constant.
        textSource: parseResult.textSource,
        // ΜΕΡΙΚΟ ΣΥΝΟΛΟ, when the document states it separately from ΠΛΗΡΩΤΕΟ. Carried
        // so the dialog can show BOTH and confirm can send the chargeable one; it was
        // computed by the parser and dropped here, which is why the tenant split used
        // the arrears-inclusive figure.
        chargeableAmount: bill.chargeableAmount,
        // The prior balance the DOCUMENT states, so the card does not subtract two figures
        // that do not answer that question. See BillFields.priorBalance.
        priorBalance: bill.priorBalance,
        // Parser observations, as stable codes. Dropped here too, so
        // 'prior-balance-included-in-payable' — the warning that says the two figures
        // differ and why it matters — reached no surface at all.
        warnings: bill.warnings
      },
      match: match
        ? {
            buildingId: String(match.building._id),
            buildingName: match.building.name,
            expenseId: String(match.expense._id),
            expenseName: match.expense.name
          }
        : null,
      /**
       * WHY the target is empty, when it is: 'ambiguous' means several δαπάνες (or
       * several shared meters) claim this παροχή and the operator must choose.
       *
       * The upload lane computed this and used it only to gate the lower tiers,
       * never telling the card — so an ambiguous bill rendered exactly like an
       * unmatched one, «δεν βρέθηκε δαπάνη», which is the opposite of the truth. A
       * landlord reading that reasonably creates ANOTHER δαπάνη for the same παροχή
       * and makes the ambiguity permanent. The bot lane has reported it since the
       * matcher was unified; this closes the same gap on the upload lane.
       */
      matchAmbiguous:
        matchStatus === 'ambiguous'
          ? 'expense'
          : sharedResult.status === 'ambiguous'
            ? 'sharedMeter'
            : resolution.unitStatus === 'ambiguous'
              ? 'unit'
              : undefined,
      /** Which of the bill's identifiers resolved, so the card can name it. */
      matchedKey: resolution.matchedKey,
      // Building + apartment identified by the αριθμός παροχής when there is no
      // existing δαπάνη — drives the create-expense pre-fill (building selected
      // + single_unit targeting this apartment). Null when nothing matched.
      unitMatch,
      // The building's SHARED (κοινόχρηστος) meter this bill belongs to, when it
      // is not one apartment's own supply. Mutually exclusive with `unitMatch` by
      // construction above. Drives a κοινόχρηστο pre-fill: expense type from the
      // provider and χιλιοστά allocation — never single_unit.
      sharedMeterMatch,
      existingAmount,
      existingAmounts,
      copy,
      copyUncharged,
      copyOfTyped,
      storedFigures,
      // TWOBILLS T2: the identity of the document as it was READ; the card sends it back
      // at the confirm, so an amount edited on the card does not make it another bill
      identityKey: billIdentityKey(bill) || undefined,
      // BILL-IDENTITY: `{term, totalAmount, matchedOn}` when this same physical
      // bill is already stored under a DIFFERENT term, else undefined. Optional
      // additive field — an older cached landlord bundle just ignores it.
      duplicate
    });
  }

  res.json(results);
}

/**
 * POST /bills/confirm
 * Save confirmed bills. Accepts irisCodeBase64 from the parse step and
 * stores it as a data URI. B2 upload can be layered in later.
 */
export async function confirmBills(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }
  // Slice 5: B2 archival context. When B2 is configured for the realm we
  // archive the IRIS QR PNG (and any source key already set) and store B2
  // keys instead of the inline data-URI blob. Not configured → inline stays.
  const realmName = String((req.realm as any)?.name || '');
  const b2Config = (req.realm as any)?.thirdParties?.b2;
  const b2On = billStorage.isEnabled(b2Config);

  const { bills } = req.body;
  if (!bills || !Array.isArray(bills) || bills.length === 0) {
    throw refusal('Δεν βρέθηκαν λογαριασμοί για αποθήκευση', 422);
  }

  const saved = [];

  for (const sent of bills) {
    // R13 (review of AMOUNT-G-2): figures TYPED on a card (`amountTyped`) by the one check of both
    // doors (billparser/amounttotype.ts `typedFiguresOf`), taken as the amounts they say; refused in
    // this bill's own entry below. A card's request without the mark is checked as it always was.
    // CARD-Q R6: a confirm that carries the proof of a stored bill's offer (`storedFigures`) has the proof
    // judged first (below, `offerStands`): this document's amount, share and earlier debts are then
    // neither validated nor used; only a confirm without one is checked as on nas
    const proved = sent?.storedFigures !== undefined && sent?.storedFigures !== null;
    const typedFigures =
      sent?.amountTyped === true && !proved
        ? typedFiguresOf(sent.provider, sent.totalAmount, sent.chargeableAmount)
        : undefined;
    const billData = typedFigures ? { ...sent, ...typedFigures } : sent;
    const {
      buildingId: sentBuildingId,
      expenseId: sentExpenseId,
      provider,
      billingId,
      totalAmount,
      // What may be charged to TENANTS (ΜΕΡΙΚΟ ΣΥΝΟΛΟ). Distinct from totalAmount
      // (ΠΛΗΡΩΤΕΟ, arrears included) because one number was answering two questions —
      // see the field's comment on the Bill schema.
      chargeableAmount,
      periodStart,
      periodEnd,
      issueDate,
      dueDate,
      term,
      rfCode,
      paymentCode,
      irisCodeBase64,
      // B2 key of a source file already archived out-of-band (the Telegram
      // inbox path archives at ingest and passes the key here). Set directly
      // onto the Bill — no re-upload.
      sourcePdfUrl,
      // Slice 6 — the raw OCR text from the parse step, persisted so an incoming
      // απόδειξη can be scored against this bill (the matcher rebuilds the token
      // bag from ocrText at match time — see parsePaymentReceipts).
      ocrText,
      replaceExisting,
      // TWOBILLS: what to do when the month already holds a bill of this expense —
      // 'add' (keep both) or 'replace' (only when it holds exactly one). The old
      // `replaceExisting: true` still means 'replace'.
      onOccupied,
      // TWOBILLS T2: the identity the PARSE computed from the document as it was read
      // (the card sends it back): an amount edited on the card does not make the same
      // paper another bill. Absent from an older client: built from the fields below.
      identityKey: sentIdentityKey,
      // AMOUNT-G-2 (F-a): the card's amount was TYPED (the reading had none): the copy check also
      // looks, as the parse did, for the bill of the month this reading is without its total
      amountTyped,
      chargeThisMonth,
      expenseName,
      // CARD-Q R2: the offer the card of a copy showed (the parse's `storedFigures`), sent back as
      // the proof of it: read only to decide, below; nothing of it is a value
      storedFigures: shownOffer
    } = billData;

    // TWOBILLS U2: the building and the expense by the ids of the LOADED documents, as
    // text — an id spelled another way (upper case) is the same building, one turn, one
    // month. Until they are loaded, what the request sent (for the refusals' log line).
    let buildingId: string = sentBuildingId;
    let expenseId: string = sentExpenseId;
    // TWOBILLS T1: one confirm of a building's bill at a time — the decision («is the
    // month occupied, is this a copy»), the bill's write, the legacy marks and the
    // bridge of one confirm end before the next one of that building starts. Taken once
    // the building is known (below) and given back in the `finally` of its try.
    let release: () => void = () => {};
    // U1: once this bill is stored, no answer says it was not
    let storedBill: any = null;
    // FIX-5: the bill existed before this request (the charge-later path): every answer
    // says so (`existed: true`), and the window then sends no file for it
    let existedBefore = false;
    // V2: once the bill's write has been SENT, how to find it if its answer is lost
    let lookForStored: (() => Promise<any>) | null = null;

    // Per-bill isolation: the batch is NON-atomic by design (each bill is an
    // independent Bill doc + optional charge). A validation/save failure on one
    // bill (bad term, 409 duplicate, etc.) must NOT abort the batch and roll the
    // client into a blanket "Failed to save bills" — the bills that DID save are
    // committed. Capture the failure as an index-aligned entry and continue so
    // the client can report accurate partial success.
    try {
      if (typedFigures === null) {
        throw refusal('Καταχωρίστε έγκυρο ποσό για αυτόν τον λογαριασμό.', 422);
      }
      // Verify building belongs to this realm
      const found = await Collections.Building.findOne({
        _id: sentBuildingId,
        realmId
      }).lean();
      if (!found) {
        throw refusal(
          'Το κτίριο δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.',
          404
        );
      }
      buildingId = String((found as any)._id);
      release = await buildingTurn(buildingId);
      // read again inside the turn: the confirm before this one may have charged it
      const building =
        (await Collections.Building.findOne({ _id: buildingId, realmId }).lean()) ||
        found;

      // Verify expense exists on this building
      // Name the MISSING field when there is no id at all. Without this the row
      // reported «Η δαπάνη undefined δεν βρέθηκε στο κτίριο» — the landlord reads
      // that as "the expense vanished" when in fact no expense was ever selected.
      if (!sentExpenseId) {
        throw refusal(
          'Δεν επιλέχθηκε δαπάνη για αυτόν τον λογαριασμό.',
          422
        );
      }
      const loadedExpense = (building as any).expenses?.find(
        (e: any) => String(e._id).toLowerCase() === String(sentExpenseId).toLowerCase()
      );
      const expenseExists = !!loadedExpense;
      if (expenseExists) expenseId = String(loadedExpense._id);
      if (!expenseExists) {
        throw refusal(
          typeof expenseName === 'string' && expenseName
            ? `Η δαπάνη «${expenseName}» δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.`
            : `Η δαπάνη ${expenseId} δεν βρέθηκε στο κτίριο`,
          404
        );
      }

      // Validate term (YYYYMMDDHH) — it lands on the Bill doc AND, when charging,
      // is passed to the monthly-statement bridge. saveMonthlyStatement enforces
      // this same shape; validating here fails fast with a clear error instead of
      // a swallowed bridge 422 or a malformed term on the stored Bill.
      if (!term || !/^\d{10}$/.test(String(term))) {
        throw new ServiceError(
          `Invalid bill term (expected YYYYMMDDHH, got ${term})`,
          422
        );
      }
      // Match saveMonthlyStatement's range check (buildingmanager.ts:2920) — a
      // regex-valid but out-of-range term would otherwise pass here and only fail
      // later in the swallowed bridge self-call.
      if (Number(term) < 2020010100 || Number(term) > 2099123100) {
        throw new ServiceError(
          `Bill term out of valid range (got ${term})`,
          422
        );
      }

      // Reject zero or negative totalAmount. A bill that costs nothing is
      // never a real bill — it's almost always OCR / parser failure or a
      // stale draft. Persisting zero/negative pollutes downstream
      // dashboards and reconciliation. Allow a small tolerance for
      // floating-point dust.
      const _ta = Number(totalAmount);
      if (!proved && (!Number.isFinite(_ta) || _ta <= 0.005)) {
        if (Number.isFinite(_ta)) {
          throw refusal(
            `Το ποσό του λογαριασμού είναι ${euro(_ta)}, γι' αυτό δεν μπορεί να καταχωρηθεί.`,
            422
          );
        }
        throw new ServiceError(
          `Bill totalAmount must be a positive number (got ${totalAmount})`,
          422
        );
      }
      // Upper bound (ingress+error-path audit 2026-07). OCR/parse can drop a
      // decimal point (45,00 → 4500000) or fuse a billing-id digit into the
      // amount; a €1,000,000 cap is orders of magnitude above any real utility
      // or repair bill, so it never rejects a legitimate figure but stops an
      // absurd misread from poisoning dashboards and the tenant-charge bridge.
      if (!proved && _ta > 1_000_000) {
        throw refusal(
          `Το ποσό του λογαριασμού (${euro(_ta)}) ξεπερνά τα 1.000.000,00 €. Ελέγξτε μήπως διαβάστηκε λάθος.`,
          422
        );
      }

      // …AND THE SAME FOR chargeableAmount, which is the figure the tenants are
      // actually billed. It had no bounds at all: `Number(chargeableAmount)` was
      // handed straight to bridgeChargeToStatement, so a garbled value became a
      // garbled charge. NaN is the worst of them — it propagates silently through
      // the allocation into monthlyCharges and every money surface then renders
      // NaN, which no validator downstream rejects because nothing compares it.
      //
      // Deliberately NOT the same rule as totalAmount in two respects:
      //   · ZERO IS LEGAL here. A period whose own charges are nil is a real
      //     statement (a credit that exactly covers it), and rejecting it would
      //     force the operator to invent a figure.
      //   · NO CROSS-BOUND against totalAmount. chargeableAmount > totalAmount is
      //     the CREDIT case — the landlord owes less than this period cost because
      //     an earlier overpayment absorbed part of it — and the tenants still owe
      //     this period in full. Capping it here would quietly under-charge them.
      if (!proved && chargeableAmount !== undefined && chargeableAmount !== null) {
        const _ca = Number(chargeableAmount);
        if (!Number.isFinite(_ca) || _ca < 0) {
          throw new ServiceError(
            `Bill chargeableAmount must be a non-negative number (got ${chargeableAmount})`,
            422
          );
        }
        if (_ca > 1_000_000) {
          throw refusal(
            `Το ποσό του λογαριασμού (${euro(_ca)}) ξεπερνά τα 1.000.000,00 €. Ελέγξτε μήπως διαβάστηκε λάθος.`,
            422
          );
        }
      }

      // Tier A6 (B3) — Bill date validation. periodStart and periodEnd are
      // required and must be valid dates with periodStart ≤ periodEnd.
      // issueDate / dueDate are optional but, when set, must be valid and
      // ordered (issueDate ≤ dueDate). Without these, a malformed
      // periodStart pollutes the rent ledger silently (becomes Invalid Date,
      // breaks getUTCFullYear()/getUTCMonth() in computeDefaultTerm, and
      // computes an out-of-range term that lands on the wrong month).
      if (!periodStart || !periodEnd) {
        throw new ServiceError(
          'Bill periodStart and periodEnd are required',
          422
        );
      }
      const _ps = new Date(periodStart);
      const _pe = new Date(periodEnd);
      if (Number.isNaN(_ps.getTime()) || Number.isNaN(_pe.getTime())) {
        throw new ServiceError(
          'Bill periodStart / periodEnd must be valid dates',
          422
        );
      }
      if (_ps.getTime() > _pe.getTime()) {
        throw new ServiceError(
          'Bill periodStart must be on or before periodEnd',
          422
        );
      }
      if (issueDate !== undefined && issueDate !== null && issueDate !== '') {
        const _id = new Date(issueDate);
        if (Number.isNaN(_id.getTime())) {
          throw refusal(
            'Οι ημερομηνίες έκδοσης και λήξης του λογαριασμού δεν είναι σωστές.',
            422
          );
        }
        if (dueDate !== undefined && dueDate !== null && dueDate !== '') {
          const _dd = new Date(dueDate);
          if (Number.isNaN(_dd.getTime())) {
            throw refusal(
              'Οι ημερομηνίες έκδοσης και λήξης του λογαριασμού δεν είναι σωστές.',
              422
            );
          }
          if (_id.getTime() > _dd.getTime()) {
            throw refusal(
              'Οι ημερομηνίες έκδοσης και λήξης του λογαριασμού δεν είναι σωστές.',
              422
            );
          }
        }
      }

      // provider + billingId are schema-required. Validate them BEFORE the
      // destructive replaceExisting delete below — otherwise a confirm missing
      // either field would delete the existing Bill and then throw a Mongoose
      // ValidationError on save (the catch only handles duplicate-key 11000 and
      // rethrows everything else), leaving the period with NO bill at all.
      // 'nova' — 3 of the 7 real sample bills are NOVA, and without it confirming one
      // was refused outright even though the parser recognises it.
      const VALID_PROVIDERS = ['deh', 'eydap', 'epa', 'telecom', 'nova', 'other'];
      if (!provider || !VALID_PROVIDERS.includes(String(provider))) {
        throw new ServiceError(
          `Bill provider must be one of ${VALID_PROVIDERS.join(', ')} (got ${provider})`,
          422
        );
      }
      if (!billingId || !String(billingId).trim()) {
        throw refusal('Δεν βρέθηκε το αναγνωριστικό λογαριασμού.', 422);
      }

      // TWOBILLS — the month of this expense may already hold bills (it held at most one
      // until 2026-12: a unique index). The STORED name of the expense (the one
      // `expenseExists` found), not the client's `expenseName`.
      const storedName = (building as any).expenses?.find(
        (e: any) => String(e._id) === expenseId
      )?.name;
      // (T6: with the amounts of the bills that stand there, so a card that did not know
      // the month was occupied can offer the choice)
      let standing: number[] = [];
      const occupied = () =>
        Object.assign(
          refusal(
            `Η δαπάνη «${storedName}» έχει ήδη λογαριασμό για τον ${monthYearAccusative(term)}.`,
            409
          ),
          standing.length ? { existingAmounts: standing } : {}
        );
      // A2: the same document again. `copyOf` is the stored bill this server found in
      // this organisation, building, expense and month — the bell closes its item on it.
      const isCopyOf = (stored: any) =>
        Object.assign(
          refusal(
            `Ο λογαριασμός αυτός έχει ήδη καταχωρηθεί για τον ${monthYearAccusative(term)}.`,
            409
          ),
          { copyOf: String(stored._id) }
        );
      // CARD-Q R2: the card's proof of the stored bill it showed no longer holds. No sentence is TRUE
      // for it in the app (none says «this card is out of date»): the text is not marked Greek, so no
      // screen prints it; the screens ask the card again on `outdated`.
      const outdatedCard = () =>
        Object.assign(
          new ServiceError('the stored bill this card showed is no longer as it showed it', 409),
          { outdated: true as const }
        );
      // U3: the key the parse SENT (when it has the key's shape) is the one stored; a
      // copy is found by it OR by the key of the fields, so a malformed key sent with
      // the same reading does not make it another bill.
      const fieldsKey = billIdentityKey({
        billingId,
        issueDate,
        periodStart,
        periodEnd,
        totalAmount,
        paymentCode,
        rfCode
      });
      const identityKey = isIdentityKey(sentIdentityKey) ? sentIdentityKey : fieldsKey;
      const monthKey = { realmId, buildingId, expenseId, term };
      const monthBills: any[] = await Collections.Bill.find(monthKey).lean();
      standing = monthBills.map((b) => b.totalAmount);
      const keys = [identityKey, fieldsKey].filter(Boolean);
      // B3: a bill stored before `chargedAmount` existed is read once, against the
      // month's figure as it stands BEFORE this bill changes it — also before a replace
      // overwrites its amounts. What was found is written before this bill (below).
      const figureBefore = monthFigureOf(building, expenseId, term);
      const legacyFound = monthBills
        .filter((old) => old.chargedAmount === undefined || old.chargedAmount === null)
        .map((old) => ({ _id: old._id, found: legacyChargedOf(old, figureBefore) }));
      // W1: the PARSE key (sent by the window when well-formed; the bell's is the item's
      // stored reading) says which bill the document IS, and decides when the fields'
      // key finds another one. The fields' key alone (an edited card, a request with no
      // key) may only refuse.
      const parseKey = isIdentityKey(sentIdentityKey) ? sentIdentityKey : '';
      // R1, R2: the copy check of every door (billparser/amounttotype.ts `copyAmong`): a total typed
      // on a card tells no two documents apart, on either side.
      const typed = amountTyped === true;
      const byParse = !typed && parseKey ? copyAmong(null, false, monthBills, parseKey) : undefined;
      const sameBill =
        byParse || keys.map((k) => copyAmong(null, typed, monthBills, k)).find(Boolean);
      // V3 «charge later» (as `nas` allows it): the same DOCUMENT again (found by its
      // parse key), sent with the charge ON, while the stored bill has not been charged —
      // the STORED bill is charged with its own amount, no second bill, its values
      // untouched. Any other copy is refused as a copy, and so is every copy whose amount was
      // TYPED, whatever the stored bill's state (R2: a typed figure never charges a copy).
      let chargeStored: any = null;
      // CARD-Q R2: the copy's card of a bill stored with a TYPED amount and not charged sends back the
      // offer it showed (`storedFigures`: the stored bill's id and figures): only THAT bill, in the
      // month this request points to, found again by the copy check, still offering its charge with
      // the figures echoed (amounttotype.ts `offerStands`), is charged, with ITS figures. A proof that
      // no longer holds is refused (`outdated`: the card asks again), never taken as a new bill; the
      // switch off: a copy, as on nas. Without a proof every copy is answered as on nas, below.
      if (shownOffer !== undefined && shownOffer !== null) {
        const shown = monthBills.find((b) => String(b._id) === String((shownOffer as any)?.billId));
        if (
          !shown ||
          String(sameBill?._id) !== String(shown._id) ||
          !offerStands(shownOffer, shown) ||
          isChargedBill(shown, figureBefore)
        ) {
          throw outdatedCard();
        }
        if (!chargeThisMonth) throw isCopyOf(shown);
        chargeStored = shown;
      } else if (sameBill) {
        if (
          !(
            sameBill === byParse &&
            // R11: decided by the STORED bill alone: never over one stored with a TYPED amount
            // (the mark), whatever the totals and shares; over any other exactly as on nas
            sameBill.amountTyped !== true &&
            chargeThisMonth &&
            !isChargedBill(sameBill, figureBefore)
          )
        ) {
          throw isCopyOf(sameBill);
        }
        chargeStored = sameBill;
      }
      if (chargeStored) {
        // W3: this bill existed before the request — whatever fails from here on, it
        // is answered «stored, not charged», never «not stored»
        storedBill = storedDoc(chargeStored);
        existedBefore = true;
      }
      // A3: another bill in an occupied month is kept only on the landlord's word, and
      // replaces only when there is exactly ONE bill to replace.
      const mode =
        onOccupied === 'add' || onOccupied === 'replace'
          ? onOccupied
          : replaceExisting
            ? 'replace'
            : null;
      if (
        !chargeStored &&
        monthBills.length > 0 &&
        (mode === null || (mode === 'replace' && monthBills.length !== 1))
      ) {
        throw occupied();
      }
      const replacing: any =
        !chargeStored && mode === 'replace' && monthBills.length === 1
          ? monthBills[0]
          : null;

      // THE FIX. This split ΠΛΗΡΩΤΕΟ, so on a bill carrying a prior balance the
      // landlord's arrears were distributed across the tenants: with ΜΕΡΙΚΟ
      // ΣΥΝΟΛΟ 75,87 and ΠΛΗΡΩΤΕΟ 275,87 a 100‰ tenant was billed 27,59 instead
      // of 7,59. `?? totalAmount` keeps every existing bill and every ΔΕΗ bill
      // byte-identical — only a document that states BOTH figures changes, which
      // is exactly the case that was wrong. (What THIS bill puts into the month's
      // figure: `chargedAmount`, B1.)
      const amountToCharge = chargeStored
        ? storedChargeOf(chargeStored, shownOffer)
        : chargeableAmount === undefined || chargeableAmount === null
          ? Number(totalAmount)
          : Number(chargeableAmount);

      // If replacing, remove existing bill for same term+expense. Safe now that
      // the required fields above are validated — the subsequent save won't
      // throw a ValidationError after the delete.
      //
      // Destructive-write audit 2026-07 (BUG-2): the existing bill may carry
      // RECORDED PAYMENT HISTORY — receipts[] installments (Slice 6),
      // paymentProofUrl, paymentDate. A re-import with "Replace" is a
      // correction of the BILL's data (amount/dates/OCR), not a statement that
      // the recorded payments never happened. Deleting them made the bill
      // re-surface as pending, parsePaymentReceipts over-report the remaining
      // owed, and risked a double payment. Snapshot the payment fields before
      // the delete and carry them onto the rebuilt bill.
      let priorPayment: {
        receipts: any[];
        paymentProofUrl?: string;
        paymentDate?: Date;
        priorTotalAmount?: number;
      } | null = null;
      if (replacing) {
        const existing: any = replacing;
        if (
          existing &&
          ((Array.isArray(existing.receipts) && existing.receipts.length) ||
            existing.paymentProofUrl ||
            existing.paymentDate)
        ) {
          priorPayment = {
            receipts: (existing.receipts || []).map((r: any) => ({
              amount: r.amount,
              date: r.date,
              proofUrl: r.proofUrl,
              ocrText: r.ocrText,
              matchedOn: r.matchedOn,
              createdDate: r.createdDate
            })),
            paymentProofUrl: existing.paymentProofUrl || undefined,
            paymentDate: existing.paymentDate || undefined,
            // O4: the OLD total, so a pre-Slice-6 paymentDate-only bill (which
            // records NO amount) can be re-classified honestly when the
            // corrected total differs.
            priorTotalAmount: Number(existing.totalAmount) || 0
          };
        }
        // NOTE: no delete here. The replace is applied ATOMICALLY below via
        // findOneAndReplace(upsert) — a delete-then-insert leaves a window
        // where (a) a concurrent confirm snapshots nothing and clobbers the
        // carried receipts, and (b) a crash between delete and insert loses
        // the bill AND its payment history permanently (Step-7 probe 1b).
      }

      // Store IRIS QR inline as a data URI initially; if B2 is configured the
      // post-save archival below replaces it with a B2 key (irisCodeUrl) and
      // clears the inline blob. sourcePdfUrl (Telegram-archived source) is set
      // directly since those bytes are already in B2.
      const inlineIris = irisCodeBase64
        ? `data:image/png;base64,${irisCodeBase64}`
        : undefined;

      // buildBill is used ONLY on the non-replace (fresh insert) path, where
      // priorPayment is always null (it is captured only inside
      // `if (replacing)`). So a new bill is always 'pending' with no
      // carried receipts — the payment carry-forward + O4 status logic lives
      // entirely in the replace PIPELINE above. (Was duplicated here before;
      // the pipeline is the single source of truth for the replace case.)
      const buildBill = () =>
        new Collections.Bill({
          realmId,
          buildingId,
          expenseId,
          provider,
          billingId,
          totalAmount,
          // Persisted so the split can be recomputed later from the same figure the
          // import used. Absent for a bill that states one amount only.
          chargeableAmount:
            chargeableAmount === undefined || chargeableAmount === null
              ? undefined
              : Number(chargeableAmount),
          // O4: seed the stable original-total baseline on first create.
          originalTotalAmount: Number(totalAmount),
          periodStart: new Date(periodStart),
          periodEnd: new Date(periodEnd),
          issueDate: issueDate ? new Date(issueDate) : undefined,
          dueDate: dueDate ? new Date(dueDate) : undefined,
          term,
          rfCode,
          paymentCode: paymentCode || null,
          irisCodeUrl: inlineIris,
          pdfUrl: sourcePdfUrl || undefined,
          // Slice 6 — raw OCR text for receipt matching (single source of truth;
          // the matcher rebuilds the element bag from this at match time).
          ocrText: ocrText || undefined,
          identityKey: identityKey || undefined,
          // AMOUNT-G-2 (R1): its amount was typed on its card: the mark the copy check reads
          ...(typed ? { amountTyped: true } : {}),
          // U1: what is TRUE when it is written — nothing charged yet (written below
          // once the month's figure is read back holding it)
          chargedAmount: 0,
          status: 'pending',
          createdDate: new Date(),
          updatedDate: new Date()
        });

      // T1: the bill is known to be storable before anything is written (a value that
      // cannot be cast — a date — is refused here, not half-way through).
      // CARD-Q R10: with a proof that fits (above: the only way past it is `chargeStored`) the stored
      // bill is charged as it is: no Bill is built or validated from this request's fields
      const fresh: any = proved ? null : buildBill();
      if (fresh) await fresh.validate();
      // B3: what was found on the month's older bills, written before this bill (U1: a
      // failure here ends the request with nothing else written).
      for (const { _id, found } of legacyFound) {
        await Collections.Bill.updateOne(
          { _id, realmId, chargedAmount: { $exists: false } },
          { $set: { chargedAmount: found } }
        );
      }

      // BILLUNDO B: «Αντικατάσταση» with the charge OFF takes the replaced bill's charge back
      // FIRST (the month without it, read back, the bill charging 0); the replacement is
      // written only then, so a take-back that fails refuses the replace with nothing written.
      let takenBack: TakeBack | null = null;
      if (replacing && !chargeThisMonth) {
        const legacy = legacyFound.find((l) => String(l._id) === String(replacing._id));
        const put = legacy ? legacy.found : Number(replacing.chargedAmount) || 0;
        if (put > 0) {
          takenBack = await takeChargeBackInTurn(String(realmId), String(replacing._id), 'zero');
        }
      }

      let bill: any;
      if (chargeStored) {
        // V3: the stored bill itself, as it stands (its legacy mark, if any, just written)
        const legacy = legacyFound.find((l) => String(l._id) === String(chargeStored._id));
        bill = storedDoc(legacy ? { ...chargeStored, chargedAmount: legacy.found } : chargeStored);
      } else if (replacing) {
        lookForStored = async () =>
          Collections.Bill.findOne({ _id: replacing._id, realmId, identityKey }).lean();
        // ATOMIC replace-or-insert via an aggregation-PIPELINE update of the month's
        // ONE bill, by its id (mongo 4.4+).
        //   - Step-7 probe 1b (crash / delete-then-insert): closed — single op.
        //   - O9 (destructive-write audit 2026-07, concurrent-receipt race):
        //     the earlier findOneAndReplace wrote a STALE receipts snapshot,
        //     so a confirmPayment landing between the snapshot read and the
        //     write was clobbered. This pipeline instead PRESERVES the LIVE
        //     receipts/paymentProofUrl/paymentDate on an existing doc (via
        //     $ifNull against the pre-update document) and recomputes status
        //     from those live receipts + the new total — nothing a concurrent
        //     write added can be lost. priorPayment values are only the
        //     insert-time fallback (when no live value exists).
        //   - O4: the status branch reads the PRE-update $totalAmount (the old
        //     total) — in one $set stage every RHS reference sees the document
        //     as it was before the stage — so a pre-Slice-6 paymentDate-only
        //     bill whose corrected total ROSE degrades 'paid'→'partial'.
        const now = new Date();
        const newTotal = Number(totalAmount);
        bill = await Collections.Bill.findOneAndUpdate(
          { _id: replacing._id, realmId, buildingId, expenseId, term },
          [
            // STAGE 1 — write metadata, preserve LIVE payment state, and SEED
            // originalTotalAmount ONCE. $ifNull keeps the existing field on a
            // replace and only falls back to the snapshot (insert) / newTotal
            // (first-ever). Because it is never overwritten, it is a stable
            // baseline across identical re-runs (fixes O4 idempotence — the
            // prior attempt derived the baseline from the mutable snapshot,
            // which run 2 re-read as the already-updated total).
            {
              $set: {
                provider,
                billingId,
                totalAmount: newTotal,
                originalTotalAmount: {
                  $ifNull: [
                    '$originalTotalAmount',
                    priorPayment?.priorTotalAmount || newTotal
                  ]
                },
                periodStart: new Date(periodStart),
                periodEnd: new Date(periodEnd),
                issueDate: issueDate ? new Date(issueDate) : null,
                dueDate: dueDate ? new Date(dueDate) : null,
                rfCode: rfCode || null,
                paymentCode: paymentCode || null,
                irisCodeUrl: inlineIris ?? null,
                pdfUrl: sourcePdfUrl || null,
                ocrText: ocrText || null,
                // B4: the new bill's chargeable amount and identity — the old ones are
                // another document's. What it charged changes only with the charge on
                // (with it off the old charge was taken back before this write: BILLUNDO B).
                chargeableAmount:
                  chargeableAmount === undefined || chargeableAmount === null
                    ? '$$REMOVE'
                    : Number(chargeableAmount),
                identityKey: identityKey || '$$REMOVE',
                // (R1: the mark of a typed amount is the new bill's, as its identity)
                amountTyped: typed ? true : '$$REMOVE',
                // (U1: `chargedAmount` is not touched here: the replaced bill keeps what
                // it had put in until the figure is read back holding the new one)
                createdDate: { $ifNull: ['$createdDate', now] },
                updatedDate: now,
                // Preserve LIVE payment state; fall back to the snapshot only
                // when the doc is being inserted (no live value). O9: a
                // concurrent confirmPayment's receipt is never clobbered.
                receipts: {
                  $ifNull: ['$receipts', priorPayment?.receipts || []]
                },
                paymentProofUrl: {
                  $ifNull: [
                    '$paymentProofUrl',
                    priorPayment?.paymentProofUrl ?? null
                  ]
                },
                paymentDate: {
                  $ifNull: ['$paymentDate', priorPayment?.paymentDate ?? null]
                }
              }
            },
            // STAGE 2 — compute status from the values stage 1 just wrote (a
            // second stage sees stage 1's output), reading the now-stable
            // $originalTotalAmount for the pre-Slice-6 paymentDate branch.
            {
              $set: {
                status: {
                  $let: {
                    vars: {
                      paidSum: {
                        $sum: {
                          $map: {
                            input: { $ifNull: ['$receipts', []] },
                            as: 'r',
                            in: { $ifNull: ['$$r.amount', 0] }
                          }
                        }
                      },
                      hadPayDate: {
                        $ne: [{ $ifNull: ['$paymentDate', null] }, null]
                      }
                    },
                    in: {
                      $cond: [
                        { $gt: ['$$paidSum', 0.005] },
                        {
                          $cond: [
                            {
                              $gte: [
                                { $add: ['$$paidSum', 0.005] },
                                newTotal
                              ]
                            },
                            'paid',
                            'partial'
                          ]
                        },
                        {
                          $cond: [
                            '$$hadPayDate',
                            {
                              $cond: [
                                {
                                  $gt: [
                                    newTotal,
                                    {
                                      $add: [
                                        { $ifNull: ['$originalTotalAmount', 0] },
                                        0.005
                                      ]
                                    }
                                  ]
                                },
                                'partial',
                                'paid'
                              ]
                            },
                            'pending'
                          ]
                        }
                      ]
                    }
                  }
                }
              }
            }
          ],
          { upsert: true, new: true }
        );
      } else {
        bill = fresh;
        lookForStored = async () =>
          Collections.Bill.findOne({ ...monthKey, identityKey, _id: fresh._id }).lean();
        try {
          try {
            await bill.save();
          } catch (err: any) {
            // The OLD one-bill index (unique on the month): a database copy made before
            // 2026-12 brings it back under a running api. Repaired once, here, as every
            // service start does (mongoclient syncIndexes); the save is retried once.
            if (!onOldMonthIndex(err)) throw err;
            try {
              await repairBillIndexes();
            } catch {
              throw err;
            }
            await bill.save();
          }
        } catch (err: any) {
          // Duplicate-key → a proper 409. On the identity index it is a double submit:
          // another request stored this very document after the lookup above.
          if (onOldMonthIndex(err)) {
            lookForStored = null;
            logger.error(
              `bills: the old unique index of a month could not be repaired (building ${buildingId}, expense ${expenseId}, term ${term})`
            );
            throw occupied();
          }
          if (err && err.code === 11000) {
            // (refused by an index: nothing of this request was written)
            lookForStored = null;
            const stored: any = identityKey
              ? await Collections.Bill.findOne({ ...monthKey, identityKey }).lean()
              : null;
            if (stored) {
              throw isCopyOf(stored);
            }
            throw occupied();
          }
          throw err;
        }
      }

      storedBill = bill;

      // Slice 5: archive the IRIS QR PNG to B2 (best-effort). On success,
      // replace the inline data-URI with the B2 key and drop the base64 blob
      // so the Bill doc doesn't carry a fat inline image. A failure leaves the
      // inline QR intact — archival is never allowed to fail the confirm.
      // (CARD-Q R10: never the request's picture over the stored bill a fitting proof charges)
      if (b2On && irisCodeBase64 && !proved) {
        try {
          const key = billStorage.billObjectKey(
            realmName,
            String(realmId),
            String(bill._id),
            'iris-qr.png'
          );
          await billStorage.uploadBuffer(
            b2Config,
            key,
            Buffer.from(irisCodeBase64, 'base64'),
            'image/png'
          );
          bill.irisCodeUrl = key;
          (bill as any).irisCodeBase64 = undefined;
          await bill.save();
        } catch (err: any) {
          logger.error(
            `bill ${bill._id} QR archive failed (kept inline): ${err?.message || err}`
          );
        }
      }
      // «Χρέωση ενοικιαστών» — bridge the amount into the tenant-charge engine.
      // Runs AFTER the Bill doc is saved so a bridge failure never blocks the
      // tracking record. The charge can be retried from the building's statement.
      let chargeError: string | undefined;
      let chargeErrorEl = false;
      // where each tenant's share of this bill ended up (see bridgeChargeToStatement)
      let chargeOutcome: unknown[] = [];
      // the statement's own error when it answered one AFTER saving (a tenant's rent
      // could not be recomputed): the month holds the sum all the same
      let statementError: { message: string; el: boolean } | undefined;
      let charged = false;
      if (chargeThisMonth) {
        // B2 + U1: the sum the month WILL hold — what the other bills of the month put
        // in, plus this bill's own `amountToCharge`; then the figure is READ BACK and
        // believed, whatever the statement route answered.
        const others = (await Collections.Bill.find(monthKey).lean()).filter(
          (b: any) => String(b._id) !== String(bill._id)
        );
        const amountToChargeForMonth =
          Math.round((monthChargeOf(others).sum + amountToCharge) * 1e6) / 1e6;
        let bridgeErr: any;
        // T1c: a hand save of the month panel can still race the statement's write (the
        // building's version): tried again, up to three times.
        for (let attempt = 1; ; attempt++) {
          try {
            chargeOutcome = await bridgeChargeToStatement(
              realmId,
              buildingId,
              expenseId,
              term,
              amountToChargeForMonth,
              expenseName || provider || 'Bill'
            );
            bridgeErr = undefined;
            break;
          } catch (err: any) {
            bridgeErr = err;
            if (err?.response?.status !== 409 || attempt >= 3) break;
          }
        }
        const after: any = await Collections.Building.findOne({
          _id: buildingId,
          realmId
        }).lean();
        // V1: with the building read, no row of the expense and month IS a figure of 0
        // (a sum of 0 is stored as no rows); the statement rounds to the cent, so half a
        // cent apart (inclusive, and a float's breadth) is the same figure. The building
        // not read at all: unknown, not charged.
        const figureAfter = after ? (monthFigureOf(after, expenseId, term) ?? 0) : null;
        charged =
          figureAfter !== null &&
          sameFigure(figureAfter, amountToChargeForMonth);
        const reason = bridgeErr
          ? bridgeErr?.response?.data?.message || bridgeErr?.message || String(bridgeErr)
          : undefined;
        const reasonEl = bridgeErr?.response?.data?.el === true;
        if (bridgeErr) {
          logger.error(`bridgeChargeToStatement failed for bill ${bill._id}: ${reason}`);
        }
        if (charged) {
          try {
            await Collections.Bill.updateOne(
              { _id: bill._id, realmId },
              { $set: { chargedAmount: amountToCharge } }
            );
            bill.chargedAmount = amountToCharge;
          } catch (err: any) {
            // (logged by the ruling: one small write after everything else succeeded)
            logger.error(
              `bill ${bill._id}: the month holds its charge but chargedAmount was not written: ${err?.message || err}`
            );
          }
          if (bridgeErr) statementError = { message: String(reason), el: reasonEl };
        } else {
          chargeError = reason || 'the month’s figure does not hold this bill';
          chargeErrorEl = !!reason && reasonEl;
        }
      }
      // B5 + U5: the month's numbers, read from the bills, in every stored answer — read
      // LAST, and alone (W4): that read failing leaves the answer's true state, without
      // the numbers
      let month = {};
      try {
        const monthCharge = monthChargeOf(await Collections.Bill.find(monthKey).lean());
        month = {
          monthSum: monthCharge.sum,
          monthBills: monthCharge.count,
          monthStored: monthCharge.stored
        };
      } catch (err: any) {
        logger.error(
          `confirmBills: the month's numbers could not be read (building ${buildingId}, expense ${expenseId}, term ${term}): ${err?.message || err}`
        );
      }

      // The answer says one of three things, each true (U1): stored and charged (with
      // the statement's own error when it answered one after saving); stored and not
      // charged (why); not stored (the catch below). H2: flags are added after
      // toObject(), which strips what is not a schema path.
      // (a replace says so: the bell's undo cannot give the replaced bill back)
      const replaced = replacing ? { replaced: true } : {};
      saved.push(
        !chargeThisMonth
          ? {
              ...bill.toObject(),
              ...replaced,
              ...month,
              // BILLUNDO B: the replaced bill's charge taken back, and where the month stands
              ...(takenBack && takenBack.takenBack > 0
                ? {
                    chargeTakenBack: true,
                    chargeOutcome: takenBack.chargeOutcome,
                    keptOnRents: takenBack.keptOnRents,
                    ...(takenBack.statementError
                      ? {
                          statementError: takenBack.statementError,
                          ...(takenBack.statementErrorEl ? { statementErrorEl: true } : {})
                        }
                      : {})
                  }
                : {})
            }
          : charged
            ? {
                ...bill.toObject(),
                ...replaced,
                ...(chargeStored ? { chargedStored: true, existed: true } : {}),
                chargeRequested: true,
                charged: true,
                chargeOutcome,
                ...month,
                ...(statementError
                  ? {
                      statementError: statementError.message,
                      ...(statementError.el ? { statementErrorEl: true } : {})
                    }
                  : {})
              }
            : {
                ...bill.toObject(),
                ...replaced,
                ...(chargeStored ? { chargedStored: true, existed: true } : {}),
                chargeRequested: true,
                chargeError,
                ...(chargeErrorEl ? { chargeErrorEl: true } : {}),
                ...month
              }
      );
    } catch (err: any) {
      // Index-aligned failure record. status carried through so the client can
      // distinguish a 409 duplicate ("already exists") from a real error.
      const status =
        err instanceof ServiceError ? (err as any).statusCode : undefined;
      const reason = err?.message || String(err);
      logger.error(
        `confirmBills failed for one bill (building ${buildingId}, expense ${expenseId}, term ${term}): ${reason}`
      );
      // V2: a write that committed while its answer was lost — the bill is looked for
      // by its own key before «not stored» is said (that look-up failing too: logged)
      if (!storedBill && lookForStored) {
        try {
          storedBill = await lookForStored();
        } catch (lookErr: any) {
          logger.error(
            `confirmBills: the bill could not be looked for after a failed write (building ${buildingId}, expense ${expenseId}, term ${term}): ${lookErr?.message || lookErr}`
          );
        }
      }
      // U1: a bill that is stored is never answered «not stored» — stored, not charged
      if (storedBill) {
        saved.push({
          ...(typeof storedBill.toObject === 'function'
            ? storedBill.toObject()
            : storedBill),
          ...(chargeThisMonth ? { chargeRequested: true } : {}),
          ...(existedBefore ? { existed: true } : {}),
          chargeError: reason
        });
        continue;
      }
      saved.push({
        saveFailed: true,
        status,
        error: reason,
        ...(err?.el === true ? { el: true } : {}),
        // a copy (A2): the stored bill it is a copy of
        ...(err?.copyOf ? { copyOf: String(err.copyOf) } : {}),
        // CARD-Q R2: the card's proof no longer holds: the card asks again (no sentence)
        ...(err?.outdated === true ? { outdated: true } : {}),
        // an occupied month (T6): the amounts of the bills that stand there
        ...(Array.isArray(err?.existingAmounts)
          ? { existingAmounts: err.existingAmounts }
          : {})
      });
    } finally {
      // V4: the building's turn is given back on every way out of this bill
      release();
    }
  }

  res.json(saved);
}

/**
 * One building's confirms, one at a time, in THIS process. Enough because the
 * installation runs ONE api process (docker-compose: one `api` service, no replicas);
 * a second api process would need the lock in the database instead.
 */
const buildingTurns = new Map<string, Promise<void>>();
export async function buildingTurn(buildingId: string): Promise<() => void> {
  const before = buildingTurns.get(buildingId) || Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => (release = resolve));
  const tail = before.then(() => mine);
  buildingTurns.set(buildingId, tail);
  await before;
  return () => {
    release();
    if (buildingTurns.get(buildingId) === tail) buildingTurns.delete(buildingId);
  };
}

/** A recorded payment of the bill (as the expense's hard delete reads it, buildingmanager). */
function holdsPayment(bill: any): boolean {
  return (
    (Array.isArray(bill?.receipts) && bill.receipts.length > 0) ||
    (bill?.paymentDate !== undefined && bill?.paymentDate !== null) ||
    (typeof bill?.paymentProofUrl === 'string' && bill.paymentProofUrl !== '') ||
    bill?.status === 'partial' ||
    bill?.status === 'paid'
  );
}

const HOLDS_PAYMENT = 'Ο λογαριασμός έχει απόδειξη πληρωμής και δεν διαγράφεται.';

/**
 * BILLUNDO E: a rent that still holds the bill's charge after it was taken back, read back
 * from the rents: a CLOSED one keeps it (the engine re-prices open rents only); an OPEN one
 * was not recomputed (the statement save gave up on it without a word).
 */
export type KeptOnRent = {
  tenantId: string;
  tenantName: string;
  propertyId: string;
  // what the rent holds for the expense and month beyond the share the month holds now
  amount: number;
  // the rent that holds it
  term: number;
  closed: boolean;
  // L1B, on the first CLOSED entry of a tenant and unit, only when DIFFERENCE lines followed
  // the share (its figure changed after its month had closed; carriedshares.ts
  // isDifferenceLine): each with the rent that holds it, in term order. The KEY's lines
  // (every change of the figure), not this bill's part: `amount` stays what this bill kept.
  followed?: { term: number; amount: number }[];
  // L1B-ENDED, on a CLOSED entry: the key's DIFFERENCE line on the tenant's OPEN rent after this
  // take-back (where the money this bill kept is given back or charged); absent with none
  followedTo?: { term: number; amount: number };
  // L1B-ENDED, on a CLOSED entry of a tenant with no open rent left (the lease has ended): what
  // this bill kept is followed by no rent
  followedNowhere?: 'leaseEnded';
};

/** What `takeChargeBack` did: what the bill had charged and where the month stands now. */
export type TakeBack = {
  billId: string;
  takenBack: number;
  chargeOutcome: unknown[];
  keptOnRents: KeptOnRent[];
  statementError?: string;
  statementErrorEl?: true;
};

// The lines the tenants' rents hold for the expense and month (on the month itself, or carried
// onto a later one), per tenant and unit, and whether the rent that holds them is closed.
async function rentLinesHolding(
  realmId: string,
  building: any,
  expenseId: string,
  term: number,
  // the tenants' rents as they were BEFORE the take-back (L1B-ENDED repair 1)
  tenantsBefore?: any[]
): Promise<(KeptOnRent & { held: number })[]> {
  const units = new Set<string>(
    ((building?.units || []) as any[])
      .filter((u) => u && u.propertyId)
      .map((u) => String(u.propertyId))
  );
  if (!units.size) return [];
  const tenants: any[] = await Collections.Tenant.find(
    { realmId, 'properties.propertyId': { $in: [...units] } },
    { name: 1, rents: 1 }
  ).lean();
  const found = rentLinesOfTheShare(tenants, units, expenseId, term, tenantsBefore);
  if (!found.length) return [];
  // (not imported at the top: the engine behind it loads the whole shared library, which the
  // suites that stand in for that library do not provide)
  const { isClosedRent } = await import('./contract.js');
  const currentTerm = Number(orgNow().startOf('month').format('YYYYMMDDHH'));
  return heldEntriesOf(found, (rent) => isClosedRent(rent, currentTerm));
}

// The same, on the tenants as read (exported for the tests).
export function rentLinesHeldOf(
  tenants: any[],
  units: Set<string>,
  expenseId: string,
  term: number,
  isClosed: (rent: any) => boolean,
  tenantsBefore?: any[]
): (KeptOnRent & { held: number })[] {
  return heldEntriesOf(
    rentLinesOfTheShare(tenants, units, expenseId, term, tenantsBefore),
    isClosed
  );
}

// The rents of the tenants of the building's units, as stored now (one read)
async function tenantsOfUnits(realmId: string, building: any): Promise<any[]> {
  const units = ((building?.units || []) as any[])
    .filter((u) => u && u.propertyId)
    .map((u) => String(u.propertyId));
  if (!units.length) return [];
  return Collections.Tenant.find(
    { realmId, 'properties.propertyId': { $in: units } },
    { name: 1, rents: 1 }
  ).lean();
}

// Each tenant's lines of the expense and month on the building's units, above 0. A DIFFERENCE
// line (L1B: carriedshares.ts isDifferenceLine) is no part of what a rent kept: it is named on
// the first CLOSED entry of its tenant and unit (`followed`). Every other line as it always was.
function rentLinesOfTheShare(
  tenants: any[],
  units: Set<string>,
  expenseId: string,
  term: number,
  tenantsBefore?: any[]
) {
  const ofTheShare = (line: { expenseId: string; month: number; propertyId: string }) =>
    line.expenseId === expenseId && line.month === term && units.has(line.propertyId);
  return (tenants || [])
    .map((tenant) => {
      const follow = markedLinesOf(tenant?.rents);
      const was = tenantsBefore
        ? (tenantsBefore.find((t) => String(t?._id) === String(tenant?._id)) ?? { rents: [] })
        : null;
      const followBefore = was ? markedLinesOf(was.rents) : null;
      return {
        tenant,
        // L1B-ENDED repair 1: the rents as they were BEFORE the take-back, and their
        // difference lines of the share (null: a reader with one state only)
        rentsBefore: was ? ((was.rents || []) as any[]) : null,
        differencesBefore: followBefore
          ? [...followBefore.followed]
              .filter(ofTheShare)
              .sort((a, b) => a.rentTerm - b.rentTerm)
          : null,
        lines: follow.held.filter(
          (line) => ofTheShare(line) && line.amount > 0 && !follow.followed.has(line)
        ),
        followed: [...follow.followed]
          .filter(ofTheShare)
          .sort((a, b) => a.rentTerm - b.rentTerm),
        // the units whose lines of the share carry a mark (L1B-ENDED: only such a share is
        // followed, so only of such a share is «followed by no rent» said)
        markedUnits: new Set(
          follow.held.filter((line) => ofTheShare(line) && follow.marked.has(line)).map((line) => line.propertyId)
        )
      };
    })
    .filter(({ lines }) => lines.length > 0);
}

function heldEntriesOf(
  found: ReturnType<typeof rentLinesOfTheShare>,
  isClosed: (rent: any) => boolean
): (KeptOnRent & { held: number })[] {
  const held: (KeptOnRent & { held: number })[] = [];
  for (const {
    tenant,
    lines,
    followed: differences,
    markedUnits,
    rentsBefore,
    differencesBefore
  } of found) {
    const named = new Set<string>();
    // closed BEFORE the take-back (L1B-ENDED repair 1): a rent its refund closed keeps none of
    // the share's difference lines (the share's own lines are as the rents hold them now)
    const closedBefore = (term: number) => {
      const rent = rentsBefore
        ? rentsBefore.find((r) => Number(r?.term) === term)
        : (tenant.rents as any[]).find((r) => Number(r?.term) === term);
      return !!rent && isClosed(rent);
    };
    for (const line of lines) {
      const rent = (tenant.rents as any[]).find((r) => Number(r?.term) === line.rentTerm);
      if (!rent) continue;
      const closed = isClosed(rent);
      const same = held.find(
        (h) =>
          h.tenantId === String(tenant._id) &&
          h.propertyId === line.propertyId &&
          h.closed === closed
      );
      if (same) {
        same.held += line.amount;
        continue;
      }
      const followed =
        closed && !named.has(line.propertyId)
          ? differences
              .filter((d) => d.propertyId === line.propertyId)
              .map((d) => ({ term: d.rentTerm, amount: Math.round(d.amount * 100) / 100 }))
          : [];
      if (followed.length) named.add(line.propertyId);
      held.push({
        tenantId: String(tenant._id),
        tenantName: String(tenant.name ?? ''),
        propertyId: line.propertyId,
        term: line.rentTerm,
        amount: 0,
        held: line.amount,
        closed,
        ...(followed.length ? { followed } : {})
      });
    }
    // L1B-ENDED: what a CLOSED rent keeps of the share includes its DIFFERENCE lines on rents
    // that were closed BEFORE this take-back (a change of the figure billed on a rent that has
    // closed since); the entry then names the last such rent. A rent the take-back itself
    // closed (its refund settled what was owed on it) keeps nothing of it: its line is where
    // the take-back went. Where it went (`followedTo`): the rent whose difference line of the
    // key this take-back wrote or changed, open or closed by it; or no rent at all when none
    // was open (`followedNowhere`). Without the rents as they were before (a reader with one
    // state only), the rents closed now and the line on an open rent stand for them.
    const rentOf = (term: number) =>
      (tenant.rents as any[]).find((r) => Number(r?.term) === term);
    const noOpenRent = !((rentsBefore ?? tenant.rents ?? []) as any[]).some(
      (r) => r && !isClosed(r)
    );
    const cents = (n: unknown) => Math.round((Number(n) || 0) * 100);
    for (const entry of held) {
      if (entry.tenantId !== String(tenant._id) || !entry.closed) continue;
      const ofUnit = differences.filter((d) => d.propertyId === entry.propertyId);
      for (const d of ofUnit.filter((x) => closedBefore(x.rentTerm))) {
        entry.held = Math.round((entry.held + d.amount) * 100) / 100;
        if (d.rentTerm > entry.term) entry.term = d.rentTerm;
      }
      let to: { term: number; amount: number } | undefined;
      if (differencesBefore) {
        const was = differencesBefore.filter((d) => d.propertyId === entry.propertyId);
        const onRent = (list: typeof ofUnit, t: number) =>
          list.filter((d) => d.rentTerm === t).reduce((n, d) => n + cents(d.amount), 0);
        const terms = [...new Set([...ofUnit, ...was].map((d) => d.rentTerm))].sort(
          (a, b) => a - b
        );
        for (const t of terms) {
          const now = onRent(ofUnit, t);
          if (now !== 0 && now !== onRent(was, t)) to = { term: t, amount: now / 100 };
        }
      } else {
        const open = ofUnit.filter((d) => {
          const rent = rentOf(d.rentTerm);
          return !!rent && !isClosed(rent);
        });
        const last = open[open.length - 1];
        if (last) to = { term: last.rentTerm, amount: Math.round(last.amount * 100) / 100 };
      }
      if (to) {
        entry.followedTo = to;
      } else if (noOpenRent && markedUnits.has(entry.propertyId)) {
        entry.followedNowhere = 'leaseEnded';
      }
    }
  }
  return held;
}

/**
 * BILLUNDO A — take this bill's charge back. Inside the building's turn (the caller holds
 * it). The month's figure of the expense becomes the sum the OTHER bills of the month
 * charged, sent through the statement save as the charge block sends a figure; the building
 * is read back, and only when the figure holds that sum is the bill written as charging 0
 * (`finish: 'zero'`) or deleted (`'delete'`). The statement save failing leaves the bill AND
 * its charge as they were: the error is thrown. A bill that charged nothing writes nothing
 * to the statement. The rents are read back before the bill is written: a rent that still
 * holds the charge is named (`keptOnRents`) — a closed one keeps its line (the engine
 * re-prices open rents only), an open one was not recomputed.
 * `asConfirmed` (the bell's undo): the bill as its confirm wrote it — a bill that is another
 * one since (a replace keeps the bill's id) is refused, nothing written.
 * Null: the bill is not there (any more).
 */
async function takeChargeBackInTurn(
  realmId: string,
  billId: string,
  finish: 'zero' | 'delete',
  asConfirmed?: { identityKey?: string; totalAmount?: number }
): Promise<TakeBack | null> {
  const bill: any = await Collections.Bill.findOne({ _id: billId, realmId }).lean();
  if (!bill) return null;
  if (
    asConfirmed &&
    (String(bill.identityKey ?? '') !== String(asConfirmed.identityKey ?? '') ||
      !(Math.abs(Number(bill.totalAmount) - Number(asConfirmed.totalAmount)) < 0.005))
  ) {
    throw refusal(
      'Ο λογαριασμός άλλαξε μετά την καταχώρηση. Διαγράψτε τον από τη Μηνιαία Καταχώρηση του κτιρίου.',
      409
    );
  }
  if (finish === 'delete' && holdsPayment(bill)) throw refusal(HOLDS_PAYMENT, 422);
  const buildingId = String(bill.buildingId);
  const expenseId = String(bill.expenseId);
  const term = Number(bill.term);
  const monthKey = { realmId, buildingId: bill.buildingId, expenseId: bill.expenseId, term };
  const building: any = await Collections.Building.findOne({
    _id: buildingId,
    realmId
  }).lean();
  if (!building) {
    throw refusal('Το κτίριο δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.', 404);
  }
  const monthBills: any[] = await Collections.Bill.find(monthKey).lean();
  // B3: a bill stored before `chargedAmount` existed is read by the legacy rule first,
  // against the figure as it stands, and what was found is written (as a confirm does)
  const figureBefore = monthFigureOf(building, expenseId, term);
  for (const b of monthBills) {
    if (b.chargedAmount !== undefined && b.chargedAmount !== null) continue;
    b.chargedAmount = legacyChargedOf(b, figureBefore);
    await Collections.Bill.updateOne(
      { _id: b._id, realmId, chargedAmount: { $exists: false } },
      { $set: { chargedAmount: b.chargedAmount } }
    );
  }
  const self = monthBills.find((b) => String(b._id) === String(bill._id)) || bill;
  const own = Number(self.chargedAmount) || 0;
  const done: TakeBack = {
    billId: String(bill._id),
    takenBack: 0,
    chargeOutcome: [],
    keptOnRents: []
  };
  const finishBill = async () => {
    if (finish === 'zero') {
      await Collections.Bill.updateOne(
        { _id: bill._id, realmId },
        { $set: { chargedAmount: 0 } }
      );
      return;
    }
    const gone = await Collections.Bill.deleteOne({
      _id: bill._id,
      realmId,
      'receipts.0': { $exists: false },
      paymentDate: null,
      paymentProofUrl: { $in: [null, ''] },
      status: { $nin: ['partial', 'paid'] }
    });
    if (gone.deletedCount === 0) {
      // a payment recorded meanwhile: the bill stays, charging nothing (its charge is back)
      await Collections.Bill.updateOne(
        { _id: bill._id, realmId },
        { $set: { chargedAmount: 0 } }
      );
      throw refusal(HOLDS_PAYMENT, 422);
    }
  };
  if (own <= 0) {
    await finishBill();
    return done;
  }

  const others = monthBills.filter((b) => String(b._id) !== String(bill._id));
  const target = monthChargeOf(others).sum;
  const entry = monthStatementEntries(building, term).find((e) => e.expenseId === expenseId);
  const description =
    entry?.description ||
    (building.expenses || []).find((e: any) => String(e._id) === expenseId)?.name ||
    bill.provider ||
    'Bill';
  // the rents as they are BEFORE the take-back: where it goes is what it changes (L1B-ENDED)
  const tenantsBefore = await tenantsOfUnits(realmId, building);
  let bridgeErr: any;
  // (T1c: a hand save of the month panel can race the statement's write: tried again)
  for (let attempt = 1; ; attempt++) {
    try {
      done.chargeOutcome = await bridgeChargeToStatement(
        realmId,
        buildingId,
        expenseId,
        term,
        target,
        description
      );
      bridgeErr = undefined;
      break;
    } catch (err: any) {
      bridgeErr = err;
      if (err?.response?.status !== 409 || attempt >= 3) break;
    }
  }
  const after: any = await Collections.Building.findOne({
    _id: buildingId,
    realmId
  }).lean();
  const figureAfter = after ? (monthFigureOf(after, expenseId, term) ?? 0) : null;
  const reason = bridgeErr
    ? bridgeErr?.response?.data?.message || bridgeErr?.message || String(bridgeErr)
    : undefined;
  const reasonEl = bridgeErr?.response?.data?.el === true;
  if (figureAfter === null || !sameFigure(figureAfter, target)) {
    logger.error(
      `bill ${bill._id}: its charge could not be taken back (the month's figure is ${figureAfter}, not ${target}): ${reason || ''}`
    );
    const status = Number(bridgeErr?.response?.status) || 502;
    throw reason && reasonEl
      ? refusal(String(reason), status)
      : new ServiceError(reason || 'the month’s figure does not hold the other bills', status);
  }
  // The rents read back BEFORE the bill is written (a failure to read them leaves the bill
  // as it was: tried again, the take-back completes): what each still holds of THIS bill —
  // beyond the share its unit holds now, and no more than this take-back lowered that share
  // by (what a rent kept of a bill taken back before is that bill's, said then).
  const held = await rentLinesHolding(realmId, after, expenseId, term, tenantsBefore);
  const shareOf = (b: any, propertyId: string) =>
    ((b?.units || []) as any[])
      .filter((u) => String(u.propertyId) === propertyId)
      .flatMap((u) => (u.monthlyCharges || []) as any[])
      .filter((c) => Number(c.term) === term && String(c.expenseId ?? '') === expenseId)
      .reduce((s, c) => s + (Number(c.amount) || 0), 0);
  const kept = held
    .map(({ held: amount, ...rest }) => {
      const now = shareOf(after, rest.propertyId);
      const lowered = shareOf(building, rest.propertyId) - now;
      return {
        ...rest,
        amount: Math.round(Math.min(amount - now, lowered) * 100) / 100
      };
    })
    .filter((k) => k.amount >= 0.005);
  await finishBill();
  done.takenBack = own;
  done.keptOnRents = kept;
  if (bridgeErr) {
    done.statementError = String(reason);
    if (reasonEl) done.statementErrorEl = true;
  }
  return done;
}

/**
 * BILLUNDO A for one bill, by its id: the building's turn is taken (the same as a confirm's:
 * TWOBILLS U2, the building's id as text), then `takeChargeBackInTurn`.
 */
export async function takeChargeBack(
  realmId: string,
  billId: string,
  finish: 'zero' | 'delete',
  asConfirmed?: { identityKey?: string; totalAmount?: number }
): Promise<TakeBack | null> {
  const bill: any = await Collections.Bill.findOne({ _id: billId, realmId }).lean();
  if (!bill) return null;
  const release = await buildingTurn(String(bill.buildingId).toLowerCase());
  try {
    return await takeChargeBackInTurn(realmId, String(bill._id), finish, asConfirmed);
  } finally {
    release();
  }
}

/** The month's numbers of a bill's expense and month, read from its bills (B5). */
async function monthNumbersOf(realmId: string, bill: any) {
  const monthCharge = monthChargeOf(
    await Collections.Bill.find({
      realmId,
      buildingId: bill.buildingId,
      expenseId: bill.expenseId,
      term: Number(bill.term)
    }).lean()
  );
  return {
    monthSum: monthCharge.sum,
    monthBills: monthCharge.count,
    monthStored: monthCharge.stored
  };
}

/**
 * POST /bills/:id/attach-source  (multipart, field "source")
 * Slice 5 — upload-dialog path. The source PDF/photo is a multer buffer that
 * only lives during /bills/parse; the JSON /confirm can't carry it (100kb body
 * cap). So the client re-sends the source here AFTER confirm returns a bill id,
 * and only for a bill that actually saved — no orphaned uploads. Best-effort:
 * a B2 failure returns 200 with archived:false; the Bill is untouched.
 */
export async function attachBillSource(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }
  const { id } = req.params;
  validateObjectId(id, 'bill id');

  const bill: any = await Collections.Bill.findOne({ _id: id, realmId });
  if (!bill) {
    throw refusal('Ο λογαριασμός δεν βρέθηκε', 404);
  }

  const file = (req as any).file as Express.Multer.File | undefined;
  if (!file?.buffer?.length) {
    throw refusal('Δεν βρέθηκε αρχείο πηγής', 422);
  }

  const b2Config = (req.realm as any)?.thirdParties?.b2;
  if (!billStorage.isEnabled(b2Config)) {
    // B2 not configured — nothing to archive to. Not an error; the source
    // simply isn't persisted (matches the inline-only behavior elsewhere).
    res.json({ archived: false });
    return;
  }

  try {
    const realmName = String((req.realm as any)?.name || '');
    const key = billStorage.billObjectKey(
      realmName,
      String(realmId),
      String(bill._id),
      file.originalname || 'source'
    );
    const ct = /\.pdf$/i.test(file.originalname || '')
      ? 'application/pdf'
      : file.mimetype || 'image/jpeg';
    await billStorage.uploadBuffer(b2Config, key, file.buffer, ct);
    bill.pdfUrl = key;
    bill.updatedDate = new Date();
    await bill.save();
    res.json({ archived: true, pdfUrl: key });
  } catch (err: any) {
    logger.error(
      `attachBillSource: B2 upload failed for bill ${bill._id}: ${err?.message || err}`
    );
    res.json({ archived: false });
  }
}

// Which long-key targets are present-but-broken: an RF/IBAN-SHAPED token
// appears in the text but no checksum-valid one of that kind survived
// extraction (Tier-1 already tried). These are what the UI offers Tier-2
// re-capture for. Returns e.g. ['rf'] or ['iban'] or [].
function _invalidLongKeys(text: string, el: BillElements): ('rf' | 'iban')[] {
  const out: ('rf' | 'iban')[] = [];
  const t = text || '';
  if (/RF[0-9][0-9][A-Z0-9 ]{1,30}/i.test(t) && el.rfCodes.length === 0) {
    out.push('rf');
  }
  // An RF is not an IBAN (it passes the same mod-97): only a span that is not an RF asks
  // for an IBAN re-shot.
  if (ibanSpans(t).length > 0 && el.ibans.length === 0) {
    out.push('iban');
  }
  return out;
}

// Tier-1 field recovery (§15): when an image receipt yields NO checksum-valid
// RF/IBAN but its text carries an RF/IBAN-SHAPED token that failed the
// checksum (classic OCR digit-drop on a shrunk long line), re-OCR that line's
// band from the ORIGINAL full-res image in isolation and re-validate. Returns
// any recovered valid tokens to merge into the receipt element bag. Best-effort.
async function _recoverLongKeys(
  imageBuffer: Buffer,
  text: string
): Promise<{ rfCodes: string[]; ibans: string[] }> {
  const { extractRFs, extractIBANs } = await import('./billparser/matching.js');
  // Only bother if the text HAS an RF/IBAN-shaped token that failed checksum.
  const rfShaped = /RF[0-9][0-9][A-Z0-9 ]{1,30}/i.test(text);
  const ibanShaped = /[A-Z]{2}[0-9]{2}[A-Z0-9 ]{11,40}/i.test(text);
  if (!rfShaped && !ibanShaped) return { rfCodes: [], ibans: [] };

  try {
    const { ocrImageWithBoxes, recropAndOcr } = await import(
      './billparser/ocr.js'
    );
    const { lines } = await ocrImageWithBoxes(imageBuffer);
    const rfOut = new Set<string>();
    const ibanOut = new Set<string>();
    for (const line of lines) {
      const looksRf = /RF[0-9][0-9][A-Z0-9 ]{1,30}/i.test(line.text);
      const looksIban = /[A-Z]{2}[0-9]{2}[A-Z0-9 ]{11,40}/i.test(line.text);
      if (!looksRf && !looksIban) continue;
      // Already valid as-is? nothing to recover on this line.
      if (extractRFs(line.text).length || extractIBANs(line.text).length) {
        continue;
      }
      const recovered = await recropAndOcr(imageBuffer, line);
      for (const rf of extractRFs(recovered)) rfOut.add(rf);
      for (const ib of extractIBANs(recovered)) ibanOut.add(ib);
    }
    return { rfCodes: [...rfOut], ibans: [...ibanOut] };
  } catch (err: any) {
    logger.warn(`Tier-1 recrop failed: ${err?.message || err}`);
    return { rfCodes: [], ibans: [] };
  }
}

// Read text from a receipt file: digital PDF → pdfjs text layer; scanned PDF or
// image → OCR (reuses the same pipeline as bill parsing). Returns '' on failure.
async function _receiptText(file: Express.Multer.File): Promise<string> {
  const buf = file.buffer;
  const isPdf =
    buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF';
  if (isPdf) {
    try {
      const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const doc = await getDocument({ data: new Uint8Array(buf) }).promise;
      let text = '';
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        // The page's LINES, not one line: the payment date is read by what stands beside it
        // on its line and on the lines above and under it (matching.ts receiptPaymentDate),
        // and items joined into one line tied a date to the label of the NEXT row. A new line
        // where pdfjs ends one (hasEOL) or where the baseline moves.
        let line = '';
        let lastY: number | undefined;
        for (const it of content.items as any[]) {
          const y = Array.isArray(it?.transform) ? it.transform[5] : undefined;
          if (
            line &&
            lastY !== undefined &&
            y !== undefined &&
            Math.abs(y - lastY) > 2
          ) {
            text += line + '\n';
            line = '';
          }
          if (it?.str) line += (line ? ' ' : '') + it.str;
          if (y !== undefined) lastY = y;
          if (it?.hasEOL && line) {
            text += line + '\n';
            line = '';
          }
        }
        text += line + '\n';
      }
      // Scanned PDF (no text layer) → OCR its rasterized pages.
      if (text.replace(/\s/g, '').length < 30) {
        const { rasterizePdfToImages, ocrImage } = await import(
          './billparser/ocr.js'
        );
        const pages = await rasterizePdfToImages(buf);
        const parts: string[] = [];
        for (const png of pages) parts.push(await ocrImage(png));
        text = parts.join('\n');
      }
      return text;
    } catch (err: any) {
      logger.error(`receipt PDF read failed: ${err?.message || err}`);
      return '';
    }
  }
  // Image (JPEG/PNG/WEBP) → OCR.
  try {
    const { ocrImage } = await import('./billparser/ocr.js');
    return await ocrImage(buf);
  } catch (err: any) {
    logger.error(`receipt OCR failed: ${err?.message || err}`);
    return '';
  }
}

// A receipt's text with every run of white space as one space: how a receipt is told to be
// the same as one recorded (confirmPayment `sameText`, and the read naming the bill that
// holds it).
const spaced = (t: unknown) =>
  String(t || '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * POST /bills/payment-receipt  (multipart, field "bills"; PDFs or images)
 * Slice 6 — OCR/parse each receipt, extract its element bag, and SCORE it
 * against every candidate bill (pending or partial — i.e. not fully paid).
 * Returns, per receipt: the recognized fields (editable client-side) + a ranked
 * list of candidate bills, at most one of them marked `proposed` (only when the
 * receipt's code, date and amount leave exactly one and the list agrees; the window
 * pre-selects that one), plus WHICH keys matched — never an auto-apply. Accepts images now (phone photos),
 * not just digital PDFs.
 */
export async function parsePaymentReceipts(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }

  const files = (req as any).files as Express.Multer.File[];
  if (!files || files.length === 0) {
    throw refusal('Δεν βρέθηκαν αρχεία', 422);
  }

  // Candidate set — UNIFIED across two kinds, because a receipt may pay a
  // utility bill OR a repair (an επισκευές απόδειξη carries NO RF/IBAN; its
  // contractor NAME is the key). Both are scored with the same fuzzy scorer:
  //   1. Bills not fully paid — element bag rebuilt from the stored ocrText.
  //   2. Repairs with a real cost, not cancelled, not already fully paid by a
  //      linked receipt — element bag derived live from the contractor + fields.
  type Candidate = {
    kind: 'bill' | 'repair';
    id: string;
    buildingId: string;
    keys: any;
    dates: { issueDate?: Date; dueDate?: Date };
    rfCode?: string;
    display: any;
  };

  const bills: any[] = await Collections.Bill.find({
    realmId,
    status: { $in: ['pending', 'partial'] }
  }).lean();

  const buildingsAll: any[] = await Collections.Building.find({
    realmId
  }).lean();
  const buildingById = new Map(buildingsAll.map((b) => [String(b._id), b]));

  // RECEIPT2: the receipts already recorded on a bill of THIS organisation, whatever the
  // bill's status (a paid bill is no candidate and holds one too), by their text as the
  // confirm compares it; the most recent recording of a text. One query for the whole
  // upload. The amount is not part of it: the same document recorded for another amount
  // is the same receipt.
  const holders = new Map<string, { bill: any; receipt: any }>();
  const recordedAt = (r: any) =>
    new Date(r?.createdDate || r?.date || 0).getTime() || 0;
  const billsWithReceipts: any[] = await Collections.Bill.find(
    { realmId, 'receipts.ocrText': { $type: 'string' } },
    {
      buildingId: 1,
      expenseId: 1,
      term: 1,
      'receipts.amount': 1,
      'receipts.date': 1,
      'receipts.ocrText': 1,
      'receipts.createdDate': 1
    }
  ).lean();
  for (const held of billsWithReceipts) {
    for (const receipt of Array.isArray(held.receipts) ? held.receipts : []) {
      const key = spaced(receipt?.ocrText);
      if (!key) continue;
      const known = holders.get(key);
      if (known && recordedAt(known.receipt) >= recordedAt(receipt)) continue;
      holders.set(key, { bill: held, receipt });
    }
  }
  const alreadyOnOf = ({ bill, receipt }: { bill: any; receipt: any }) => {
    const building = buildingById.get(String(bill.buildingId));
    const expense = building?.expenses?.find(
      (e: any) => String(e._id) === String(bill.expenseId)
    );
    return {
      billId: String(bill._id),
      buildingName: building?.name || 'Άγνωστο',
      expenseName: expense?.name || 'Άγνωστο',
      term: bill.term,
      amount: receipt.amount,
      date: receipt.date
    };
  };

  // Amendment 1, R4: a stored value that is not what it should be (a restore brings rows in
  // unvalidated) counts as NOT THERE for its candidate and never stops the upload.
  const asText = (v: unknown): string | undefined =>
    typeof v === 'string' && v.trim() ? v : undefined;
  const asNumber = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? v : undefined;
  const asDate = (v: unknown): Date | undefined => {
    if (!(v instanceof Date) && typeof v !== 'string') return undefined;
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? undefined : d;
  };
  // A repair's cost: a number, or a numeric text as stored by an older import («120.50»,
  // «120,50»); anything else counts as not there.
  const asCost = (v: unknown): number | undefined => {
    if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
    if (typeof v !== 'string' || !/^\s*\d+(?:[.,]\d+)?\s*$/.test(v))
      return undefined;
    return Number(v.trim().replace(',', '.'));
  };
  const paidSum = (receipts: unknown) =>
    (Array.isArray(receipts) ? receipts : []).reduce(
      (s: number, r: any) => s + (Number(r?.amount) || 0),
      0
    );

  const candidates: Candidate[] = [];

  for (const bill of bills) {
    const building = buildingById.get(String(bill.buildingId));
    const expense = building?.expenses?.find(
      (e: any) => String(e._id) === String(bill.expenseId)
    );
    const paidSoFar = paidSum(bill.receipts);
    // Rebuild the candidate's element bag from its stored raw text + structured
    // fields (incl. the STRONG billingId/RF keys), so it carries the full
    // soft-TF-IDF token bag the scorer needs — not the older persisted shape.
    const total = asNumber(bill.totalAmount);
    const rfCode = asText(bill.rfCode);
    const billingId = asText(bill.billingId);
    const provider = asText(bill.provider);
    const issueDate = asDate(bill.issueDate);
    const dueDate = asDate(bill.dueDate);
    const keys = extractElements(asText(bill.ocrText) || '', {
      amount: total,
      dates: [
        asDate(bill.periodStart),
        asDate(bill.periodEnd),
        issueDate,
        dueDate
      ],
      name: asText(expense?.name) || provider,
      billingIds: [billingId, rfCode].filter((v): v is string => !!v)
    });
    // Fold the bill's own strong keys into the bag explicitly (in case ocrText
    // was absent — e.g. legacy bills imported before Slice 6 stored raw text).
    // extractElements already emits these when ocrText is present; the guarded
    // Set-dedup in tokenizeAll means the duplicate push is harmless. Emit BOTH
    // n: (cosine) and pn: (strong-ID marker) for the billingId so the strong
    // floor still fires for a legacy bill whose only source is this fold.
    if (rfCode) keys.tokens.push(`rf:${rfCode.toUpperCase()}`);
    if (billingId) {
      const c = billingId.replace(/[\s\-.]/g, '');
      if (c) {
        keys.tokens.push(`n:${c}`);
        keys.tokens.push(`pn:${c}`);
      }
    }
    // ΕΥΔΑΠ prints no RF: the 41-digit payment string of an ΕΥΔΑΠ bill and that string's
    // document key are its strong keys (markers only; scoreTokens decides what matches them).
    // Only an ΕΥΔΑΠ bill's (amendment 1, R3): another provider's long reference is not one.
    const docKey =
      provider === 'eydap'
        ? paymentStringDocumentKey(asText(bill.paymentCode))
        : undefined;
    if (docKey) keys.tokens.push(`pw:${bill.paymentCode}`, `pd:${docKey}`);
    // Dedup the token bag after the fold — a duplicate token would otherwise
    // inflate the cosine magnitude (the scorer assumes a Set-like binary TF).
    keys.tokens = Array.from(new Set(keys.tokens));
    candidates.push({
      kind: 'bill',
      id: String(bill._id),
      buildingId: String(bill.buildingId),
      keys,
      rfCode,
      dates: { issueDate, dueDate },
      display: {
        kind: 'bill',
        billId: String(bill._id),
        buildingName: building?.name || 'Άγνωστο',
        expenseName: expense?.name || 'Άγνωστο',
        totalAmount: total,
        paidSoFar,
        remaining:
          total === undefined
            ? undefined
            : Math.round((total - paidSoFar) * 100) / 100,
        term: bill.term,
        // TWOBILLS T7: two bills of one supply in one month can read the same; their
        // periods tell them apart
        periodStart: bill.periodStart,
        periodEnd: bill.periodEnd,
        // U6: … and when their periods are the same too, their issue days
        issueDate: bill.issueDate
      }
    });
  }

  for (const building of buildingsAll) {
    const contractors = building.contractors || [];
    for (const repair of building.repairs || []) {
      const cost = asCost(repair.actualCost) || 0;
      if (cost <= 0 || repair.status === 'cancelled') continue;
      const paidSoFar = paidSum(repair.receipts);
      if (paidSoFar + 0.005 >= cost) continue; // already fully receipted
      const contractor =
        contractors.find(
          (c: any) => String(c._id) === String(repair.contractorId)
        ) || null;
      candidates.push({
        kind: 'repair',
        id: String(repair._id),
        buildingId: String(building._id),
        keys: repairMatchKeys(
          {
            ...repair,
            actualCost: cost,
            title: asText(repair.title),
            description: asText(repair.description),
            invoiceReference: asText(repair.invoiceReference),
            startDate: asDate(repair.startDate),
            completionDate: asDate(repair.completionDate),
            reportedDate: asDate(repair.reportedDate)
          },
          contractor
        ),
        dates: {
          issueDate: asDate(repair.startDate),
          dueDate: asDate(repair.completionDate)
        },
        display: {
          kind: 'repair',
          repairId: String(repair._id),
          buildingId: String(building._id),
          buildingName: building.name || 'Άγνωστο',
          expenseName: asText(repair.title) || 'Επισκευή',
          contractorName: contractor?.company || contractor?.name || '',
          totalAmount: cost,
          paidSoFar,
          remaining: Math.round((cost - paidSoFar) * 100) / 100
        }
      });
    }
  }

  // IDF over the candidate corpus (bills + repairs). Computed ONCE per request
  // so token weights reflect how discriminating each token is across THIS
  // realm's open items — rare tokens (a surname, invoice #, specific amount)
  // outweigh ubiquitous ones (ΕΥΡΩ, ΠΟΣΟ). This is the "data decides
  // importance, not hard categories" core of the soft-TF-IDF match.
  const idf = computeIdf(candidates.map((c) => c.keys));

  const results = [];
  for (const file of files) {
    const text = await _receiptText(file);
    if (!text || !text.trim()) {
      results.push({
        filename: file.originalname,
        success: false,
        error: 'Αποτυχία ανάγνωσης αρχείου'
      });
      continue;
    }

    let receiptEl = extractElements(text);

    // Tier-1 recovery: if this is an IMAGE and no checksum-valid long key
    // surfaced, re-crop the RF/IBAN band from the full-res original and retry.
    const isImage = !(
      file.buffer.length >= 4 &&
      file.buffer.subarray(0, 4).toString('ascii') === '%PDF'
    );
    if (
      isImage &&
      receiptEl.rfCodes.length === 0 &&
      receiptEl.ibans.length === 0
    ) {
      const recovered = await _recoverLongKeys(file.buffer, text);
      if (recovered.rfCodes.length || recovered.ibans.length) {
        // Re-extract with the recovered tokens appended to the text so they
        // flow into both the strong-key lists AND the token bag consistently.
        receiptEl = extractElements(
          text + ' ' + [...recovered.rfCodes, ...recovered.ibans].join(' ')
        );
      }
    }

    // The receipt's own recognized amount = the largest money token (a receipt
    // shows the paid total; line items are smaller). Editable client-side.
    const receiptAmount = receiptEl.amounts.length
      ? Math.max(...receiptEl.amounts)
      : undefined;
    // The day of the PAYMENT, by what the page says (matching.ts receiptPaymentDate): never
    // a due date, never after the organisation's today; undefined when the page leaves more
    // than one. The window then asks for it.
    const receiptDate = receiptPaymentDate(text, orgToday().toDate());
    // RECEIPT2: the bill that already holds this receipt (its text as the window will send it
    // back to be recorded), or none.
    const holder = holders.get(spaced(text.slice(0, 4000)));

    // Score every candidate (bills + repairs) with the SAME soft-TF-IDF token
    // comparison — no hard categories. Keep those with any weighted overlap,
    // best first. `strong` flags an exact RF/IBAN/billingId/document-key hit.
    const scored = candidates.map((cand) => ({
      cand,
      ...scoreTokens(cand.keys, receiptEl, idf)
    }));
    // At most ONE candidate is proposed: only when the receipt's code, date and amount leave
    // exactly one among ALL open bills and repairs and the ranking agrees (matching.ts
    // proposeCandidate); the window pre-selects that one and no other. The list and its order
    // are the scorer's; the proposed one is always in it, also when it ranks below the eight.
    const proposedAt = proposeCandidate(
      {
        amount: receiptAmount,
        date: receiptDate,
        rfCodes: receiptEl.rfCodes
      },
      scored.map((s) => ({
        kind: s.cand.kind,
        strong: s.strong,
        rfCode: s.cand.rfCode,
        issueDate: s.cand.dates.issueDate,
        remaining: s.cand.display.remaining,
        score: s.score
      }))
    );
    // A receipt that a bill already holds proposes none (RECEIPT2 R2): the landlord picks.
    const proposed =
      !holder && proposedAt >= 0 ? scored[proposedAt] : undefined;
    const listed = scored
      .filter((c) => c.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);
    if (proposed && !listed.includes(proposed)) listed.push(proposed);
    // The chips show the receipt's own words (amendment 1, R7), not the matcher's forms.
    const words = receiptWordsOf(text);
    const ranked = listed.map((c) => ({
      ...c.cand.display,
      score: Math.round(c.score * 100) / 100,
      matchedOn: chipsOfMatch(c.matchedOn, words),
      strong: c.strong,
      strongKeys: c.strongKeys,
      proposed: c === proposed
    }));

    results.push({
      filename: file.originalname,
      success: true,
      recognized: {
        amount: receiptAmount,
        date: receiptDate,
        rfCodes: receiptEl.rfCodes,
        ibans: receiptEl.ibans,
        afm: receiptEl.afm,
        // Flag long-key checksum health for the UI (all extracted RF/IBAN are
        // already checksum-valid; a receipt that had NONE survive is a hint the
        // OCR mangled them → Tier 1/2 recovery is offered).
        hasValidLongKey:
          receiptEl.rfCodes.length > 0 || receiptEl.ibans.length > 0,
        // Tier-2 trigger: an RF/IBAN-SHAPED token was present but failed its
        // checksum (Tier-1 re-crop already tried) → the UI offers «Θα στείλω
        // άλλη φωτογραφία» for these targets. Empty when nothing was broken.
        invalidLongKeys: _invalidLongKeys(text, receiptEl)
      },
      ocrText: text.slice(0, 4000),
      candidates: ranked,
      // absent, as before, for a receipt that no bill holds
      ...(holder ? { alreadyOn: alreadyOnOf(holder) } : {})
    });
  }

  res.json(results);
}

/**
 * POST /bills/confirm-payment
 * Slice 6 — record a receipt as an installment on a bill (receipts[] append),
 * recompute status: 'paid' when Σ(receipts) >= totalAmount else 'partial'.
 * Body accepts either the new shape { payments: [{billId, amount, date,
 * proofUrl, matchedOn}] } OR the legacy { billIds, paymentProofUrl } (marks
 * each bill fully paid) for back-compat with the pre-Slice-6 caller.
 */
export async function confirmPayment(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }

  const { payments, billIds, paymentProofUrl } = req.body;

  // Legacy path: mark each bill fully paid (no installment record).
  if (Array.isArray(billIds) && billIds.length) {
    const result = await Collections.Bill.updateMany(
      {
        _id: { $in: billIds },
        realmId,
        status: { $in: ['pending', 'partial'] }
      },
      {
        $set: {
          status: 'paid',
          paymentProofUrl: paymentProofUrl || undefined,
          paymentDate: new Date(),
          updatedDate: new Date()
        }
      }
    );
    res.json({ modifiedCount: result.modifiedCount });
    return;
  }

  if (!Array.isArray(payments) || payments.length === 0) {
    throw refusal('Δεν βρέθηκαν πληρωμές', 422);
  }

  // Every installment MUST carry an explicit positive amount. The old code
  // silently fell back to the target's FULL total when the amount was missing
  // (OCR failed to read it AND the user didn't type one) — which recorded a
  // fabricated full payment and auto-marked the bill 'paid'. A receipt with no
  // legible amount is a data problem the user must resolve, not a full payment.
  // Validate the whole batch up front so a bad amount never mutates anything.
  const parseAmount = (p: any): number => {
    const a = Number(p?.amount);
    // O10 (destructive-write audit 2026-07): round to cents. A client can POST
    // a 3-decimal amount (e.g. 33.332); stored raw, 3×33.332=99.996 then flips
    // a €100 bill to 'paid' via the +0.005 tolerance while it is 0.4c short.
    // Rounding at record time keeps Σ(receipts) honest to the cent.
    return Number.isFinite(a) && a > 0 ? Math.round(a * 100) / 100 : NaN;
  };
  const badAmounts = payments.filter((p: any) => Number.isNaN(parseAmount(p)));
  if (badAmounts.length) {
    throw refusal(
      'Κάθε πληρωμή πρέπει να έχει ποσό μεγαλύτερο του μηδενός. Συμπληρώστε το ποσό της απόδειξης.',
      422
    );
  }

  // A MANUALLY TYPED RF/IBAN must clear the same checksum the OCR'd one had to.
  // The receipt dialog only offers that field because the scanned code FAILED
  // isValidRF, and the typed replacement is appended to the stored ocrText — from
  // which the matcher rebuilds its element bag (:1168). An unchecked typo becomes a
  // permanent, wrong match key that silently attaches later receipts to the wrong
  // bill. Only inspect codes that are actually RF/IBAN-shaped: ocrText is mostly
  // free OCR text and must not be rejected wholesale.
  for (const p of payments as any[]) {
    const text = String(p?.ocrText || '');
    for (const m of text.match(/\bRF[0-9]{2}[A-Z0-9]{1,21}\b/gi) || []) {
      if (!isValidRF(m)) {
        throw refusal(
          `Ο κωδικός πληρωμής «${m}» δεν είναι έγκυρος (λάθος ψηφίο ελέγχου). Ελέγξτε τον κωδικό της απόδειξης.`,
          422
        );
      }
    }
    for (const m of text.match(/\b[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}\b/g) || []) {
      // Skip anything that is an RF (handled above) — RF is not an IBAN.
      if (/^RF/i.test(m)) continue;
      if (!isValidIBAN(m)) {
        throw refusal(
          `Ο IBAN «${m}» δεν είναι έγκυρος. Ελέγξτε τον IBAN της απόδειξης.`,
          422
        );
      }
    }
  }

  const mkReceipt = (p: any) => ({
    amount: parseAmount(p),
    // NOTE: this fallback is the SERVER CLOCK at the moment of the POST — the
    // OCR read no date and the user gave none. It is fine for DISPLAY and
    // ordering, but it is NOT receipt identity and must never be used as a
    // dedup discriminator (see isDuplicateReceipt below).
    date: p.date ? new Date(p.date) : new Date(),
    proofUrl: p.proofUrl || undefined,
    ocrText: p.ocrText || undefined,
    matchedOn: Array.isArray(p.matchedOn) ? p.matchedOn : [],
    createdDate: new Date()
  });

  // Idempotency: a double-submit (double-click, retry after a timed-out
  // response, re-upload of the same file) must not record the same απόδειξη
  // twice and double-count Σ(receipts). Two receipts are "the same" when they
  // share amount + proof identity (proofUrl, else the OCR text); the calendar
  // day is only consulted when there is NO proof identity to go on. Returns
  // true if an equivalent receipt already exists.
  const dayKey = (d: any) => {
    const t = d ? new Date(d) : null;
    return t && !Number.isNaN(t.getTime())
      ? t.toISOString().slice(0, 10)
      : '';
  };
  // Proof identity, precedence unchanged: the uploaded object wins, else the
  // OCR text. Both sides empty compares equal — that is the identity-less case
  // the day check below is there to cover.
  // Two receipt texts are compared with every run of white space as one space (amendment 2,
  // S1): the reader keeps a PDF's lines since order RCPT, so the text of a receipt recorded
  // before it is the same file's text after it but for its spacing.
  const sameText = (a: unknown, b: unknown) => spaced(a) === spaced(b);
  const sameProof = (e: any, r: any) =>
    r.proofUrl ? e.proofUrl === r.proofUrl : sameText(e.ocrText, r.ocrText);
  const hasProofIdentity = (r: any) => !!(r.proofUrl || r.ocrText);
  const isDuplicateReceipt = (existing: any[], r: any): boolean =>
    (existing || []).some(
      (e: any) =>
        Math.abs((Number(e.amount) || 0) - r.amount) < 0.005 &&
        sameProof(e, r) &&
        // The day is a discriminator ONLY when we have no proof identity.
        // `receipt.date` falls back to the SERVER CLOCK when the OCR read no
        // date and the user gave none (mkReceipt above), so keying identity on
        // it double-records the same απόδειξη whenever a retry crosses midnight
        // — or whenever one of the two submissions carries a given date and the
        // other doesn't. An idempotency key must never contain a field the
        // server defaults. Same amount + same proof IS the same receipt, on
        // whatever day either copy claims to be.
        //
        // Deliberately NOT relaxed for the identity-less case: with no
        // proofUrl and no ocrText, amount alone would swallow a landlord's
        // second genuine €X installment, and dropping money silently is worse
        // than recording it twice visibly. Those keep the legacy amount + day
        // heuristic, and every dedup is reported back as `duplicate: true`.
        (hasProofIdentity(r) || dayKey(e.date) === dayKey(r.date))
    );

  // OVERPAY (bill-OCR audit 2026-07). Σ(receipts) can exceed what is owed — a
  // receipt matched to the wrong bill, a typed amount with a slipped decimal, or
  // a genuine utility overpayment. The old code had NO representation for it:
  // `status` only knows paid|partial|pending, the dashboard clamps outstanding
  // with Math.max(0, …), and both the tile query and the receipt-candidate query
  // drop 'paid' bills — so the excess money left no trace on any surface and the
  // landlord had no way to notice the mis-match.
  //
  // The excess is DERIVED (Σ(receipts) − owed), never persisted: persisting it
  // would add a second source of truth for the same arithmetic, and a new
  // `status` value would silently exclude the bill from the four existing
  // `status: {$in: [...]}` queries. Reporting it in the response is enough,
  // because this handler is the only moment the excess is created and the only
  // moment the operator is still looking at the receipt they just matched.
  //
  // Recording is NOT refused. Dropping money the landlord actually paid is worse
  // than recording it visibly and flagging it (same rule as the dedup guard
  // above). Rounded to cents so a float tail can't render as «κατά 0,00 €».
  //
  // The threshold is ONE CENT, not the +0.005 the paid/partial decision uses.
  // That half-cent exists for the SHORTFALL direction (99,995 must count as
  // 100,00); in the excess direction it fires on a €100 bill settled as
  // 33,34+33,34+33,33 = 100,01, which is the ordinary artifact of the landlord
  // splitting an odd total across installments — not a mis-match. The class this
  // exists to catch (wrong bill, slipped decimal) is euros, not cents.
  // Residual, accepted: a many-way split whose typed amounts drift ≥2c will
  // still warn. The message is advisory and names the target, so the cost is a
  // glance, and a tolerance wide enough to swallow that would also swallow real
  // small overpayments.
  const overpayOf = (paid: number, owed: number): number | undefined => {
    const excess = Math.round((paid - owed) * 100) / 100;
    return excess > 0.01 ? excess : undefined;
  };

  const updated = [];
  for (const p of payments) {
    // REPAIR installment — the receipt pays a building repair (contractor
    // απόδειξη). Update the repairs[] subdoc in place.
    if (p?.kind === 'repair') {
      validateObjectId(p?.repairId, 'repairId');
      validateObjectId(p?.buildingId, 'buildingId');
      const building: any = await Collections.Building.findOne({
        _id: p.buildingId,
        realmId
      });
      const repair: any = building?.repairs?.id
        ? building.repairs.id(p.repairId)
        : (building?.repairs || []).find(
            (r: any) => String(r._id) === String(p.repairId)
          );
      if (!repair) continue;
      const cost = Number(repair.actualCost) || 0;
      // A repair with no real cost can't be "paid" — without this guard a
      // 0-cost repair + any receipt trips paid+0.005 >= 0 → instantly marked
      // fully paid from the repairs fund. parsePaymentReceipts already excludes
      // 0-cost repairs as candidates, but a direct confirm call would not.
      if (cost <= 0) {
        throw refusal(
          'Η επισκευή δεν έχει καταχωρημένο κόστος — καταχωρήστε το πραγματικό κόστος πρώτα.',
          422
        );
      }
      const receipt = mkReceipt(p);
      repair.receipts = repair.receipts || [];
      if (isDuplicateReceipt(repair.receipts, receipt)) {
        updated.push({
          kind: 'repair',
          repairId: String(repair._id),
          duplicate: true
        });
        continue;
      }
      repair.receipts.push(receipt);
      const paid = repair.receipts.reduce(
        (s: number, r: any) => s + (Number(r.amount) || 0),
        0
      );
      const fullyPaid = paid + 0.005 >= cost;
      if (fullyPaid) repair.isPaidFromRepairsFund = true;
      building.updatedDate = new Date();
      // The receipts[] subdoc array is nested two levels deep (building →
      // repairs[] → receipts[]). Mongoose does not always detect a push into a
      // nested array on a re-fetched doc, so mark the path explicitly or the
      // save is a silent no-op (the installment vanishes).
      building.markModified('repairs');
      try {
        await building.save();
      } catch (err: any) {
        logger.error(
          `confirmPayment: repair ${p.repairId} save failed: ${err?.message || err}`
        );
        throw new ServiceError(
          `Αποτυχία αποθήκευσης πληρωμής επισκευής: ${err?.message || err}`,
          500
        );
      }
      updated.push({
        kind: 'repair',
        repairId: String(repair._id),
        fullyPaid,
        paidSoFar: Math.round(paid * 100) / 100,
        remaining: Math.round((cost - paid) * 100) / 100,
        overpaid: overpayOf(paid, cost)
      });
      continue;
    }

    // BILL installment (default).
    validateObjectId(p?.billId, 'billId');
    const bill: any = await Collections.Bill.findOne({
      _id: p.billId,
      realmId
    });
    if (!bill) continue;

    const receipt = mkReceipt(p);
    bill.receipts = bill.receipts || [];
    if (isDuplicateReceipt(bill.receipts, receipt)) {
      updated.push({
        kind: 'bill',
        billId: String(bill._id),
        status: bill.status,
        duplicate: true
      });
      continue;
    }
    bill.receipts.push(receipt);

    const paid = bill.receipts.reduce(
      (s: number, r: any) => s + (Number(r.amount) || 0),
      0
    );
    // Sub-cent tolerance so 33,33×3 vs 100,00 doesn't leave a bill "partial".
    bill.status = paid + 0.005 >= bill.totalAmount ? 'paid' : 'partial';
    if (bill.status === 'paid') bill.paymentDate = new Date();
    // Keep the single-field mirror pointing at the latest proof (back-compat).
    if (receipt.proofUrl) bill.paymentProofUrl = receipt.proofUrl;
    bill.updatedDate = new Date();
    await bill.save();
    updated.push({
      kind: 'bill',
      billId: String(bill._id),
      status: bill.status,
      paidSoFar: Math.round(paid * 100) / 100,
      remaining: Math.round((bill.totalAmount - paid) * 100) / 100,
      overpaid: overpayOf(paid, Number(bill.totalAmount) || 0)
    });
  }

  res.json({ updated });
}

/**
 * POST /bills/recapture/start  { target: 'rf' | 'iban' }
 * Tier-2 (Slice 6 §15). Opens a re-capture session: the user is about to send a
 * zoomed close-up of a checksum-failed RF/IBAN to the Telegram bot. The poller
 * routes the NEXT admin-chat photo to this session (see telegramInboxScanner
 * tryRecapture). Returns a session id the dialog then polls.
 */
export async function startRecapture(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }
  const target = req.body?.target === 'iban' ? 'iban' : 'rf';
  // Bind the session to the bill being corrected (normalized billingId) so the
  // poller refuses a re-shot that parses to a DIFFERENT bill (recapture-hijack
  // HIGH). Optional — a bill still capturing its billingId sends none, and the
  // timestamp gate still protects.
  const rawBillingId = req.body?.billingId;
  const expectedBillingId =
    typeof rawBillingId === 'string' && rawBillingId.trim()
      ? normalizeBillingId(rawBillingId.trim())
      : undefined;
  const { startSession } = await import('./recapturesession.js');
  const id = `${realmId}-${Date.now()}-${Math.floor(
    // eslint-disable-next-line no-bitwise
    (typeof performance !== 'undefined' ? performance.now() : Date.now()) % 1e6
  )}`;
  const s = startSession(
    String(realmId),
    target,
    Date.now(),
    id,
    expectedBillingId
  );
  res.json({ id: s.id, target: s.target, expiresAt: s.expiresAt });
}

/**
 * GET /bills/recapture/:id
 * Poll a re-capture session. Returns { status: 'waiting'|'recovered'|'timeout',
 * value? }. The dialog polls until recovered (updates the field, red→green) or
 * timeout (~2 min; field stays manually editable).
 */
export async function pollRecapture(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }
  const { getSession } = await import('./recapturesession.js');
  const s = getSession(String(req.params.id), Date.now());
  if (!s || String(s.realmId) !== String(realmId)) {
    throw refusal('Η συνεδρία λήψης δεν βρέθηκε', 404);
  }
  res.json({ status: s.status, value: s.value, target: s.target });
}

/**
 * GET /bills
 * List bills with optional filters: buildingId, status, term, expenseId.
 */
export async function list(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }

  const { buildingId, status, term, expenseId } = req.query as any;
  const filter: any = { realmId };
  if (buildingId) {
    validateObjectId(buildingId, 'buildingId');
    filter.buildingId = buildingId;
  }
  if (status) filter.status = status;
  if (term) filter.term = Number(term);
  if (expenseId) {
    validateObjectId(expenseId, 'expenseId');
    filter.expenseId = expenseId;
  }

  const bills = await Collections.Bill.find(filter)
    .sort({ createdDate: -1 })
    .lean();

  res.json(bills);
}

/**
 * GET /bills/:id
 * Get a single bill by ID.
 */
export async function one(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }

  const bill = await Collections.Bill.findOne({
    _id: req.params.id,
    realmId
  }).lean();

  if (!bill) {
    throw refusal('Ο λογαριασμός δεν βρέθηκε', 404);
  }

  res.json(bill);
}

/**
 * DELETE /bills/:id
 * BILLUNDO C: the bill's charge is taken back (`takeChargeBack`), then the bill is deleted.
 * A bill that holds a recorded payment is refused (422): it is the record of money paid.
 * The answer: what became of the month, tenant by tenant.
 */
export async function remove(req: Req, res: Res): Promise<void> {
  const realmId = req.realm?._id;
  if (!realmId) {
    throw new ServiceError('Unauthorized', 401);
  }

  validateObjectId(req.params.id, 'bill id');
  const bill: any = await Collections.Bill.findOne({
    _id: req.params.id,
    realmId
  }).lean();
  const done = bill ? await takeChargeBack(String(realmId), String(bill._id), 'delete') : null;
  if (!done) {
    throw refusal('Ο λογαριασμός δεν βρέθηκε', 404);
  }
  let month = {};
  try {
    month = await monthNumbersOf(String(realmId), bill);
  } catch (err: any) {
    logger.error(`bills: the month's numbers could not be read after a delete: ${err?.message || err}`);
  }
  res.json({ ...done, deleted: true, ...month });
}
