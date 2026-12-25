/**
 * Physical-bill identity — BILL-IDENTITY (bill-OCR audit 2026-07).
 *
 * THE BUG THIS EXISTS FOR. A Bill's place is its month,
 * `{realmId, buildingId, expenseId, term}` (services/common/src/collections/
 * bill.ts). `term` is DERIVED from the OCR'd `periodEnd` by
 * computeDefaultTerm, and that derivation is fallible — a re-photographed bill
 * whose `Περίοδος Κατανάλωσης` end date reads one day differently (or is parsed
 * across the Athens UTC+3 boundary, see billparser/deh.ts:37) lands in a
 * different month. The upsert at billmanager.ts findOneAndUpdate then sees a
 * fresh key and INSERTS a second Bill for the same physical λογαριασμός, and
 * bridgeChargeToStatement charges the tenants in two different months.
 *
 * The parse-time probe at billmanager.ts (`existingAmount`) cannot catch this:
 * it queries by that same derived term, so on divergence it matches nothing and
 * the dialog shows no warning at all.
 *
 * WHY THIS IS ADVISORY, NOT A BLOCK. It reports; it never rejects a write.
 *  - A unique index on a physical-identity key would abort its own build if
 *    production already holds a divergent pair, and there is no safe automatic
 *    winner: the two docs can carry different `receipts[]` / `paymentProofUrl` /
 *    `originalTotalAmount`. Collapsing them is a money decision an operator
 *    makes, not a migration.
 *  - `rfCode` is legitimately absent for non-DEH providers and for
 *    checksum-rejected OCR (deh.ts:137 leaves it undefined on mod-97 failure),
 *    so it cannot carry a uniqueness constraint.
 * A false positive therefore costs one amber line; a false negative costs a
 * double tenant charge. That asymmetry is why the arms below are tuned to be
 * precise rather than eager — an over-firing banner trains the operator to
 * ignore the one warning that matters, which is the same defect as not warning.
 *
 * Deliberately its OWN module rather than a billmanager export: it imports only
 * `Collections`, so the Telegram scanner can reach it without pulling the PDF
 * parser + axios into a job module, and its unit suite needs a one-key
 * `@microrealestate/common` mock instead of billmanager's five.
 */
import { Collections } from '@microrealestate/common';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How far two `periodEnd`s may sit apart and still be judged the same physical
 * bill. The failure being detected is a SMALL misread of the period end (a
 * digit, or a timezone-boundary day) that pushed the derived term into an
 * adjacent month, so real drift is 0-3 days. A Greek monthly cycle is ~30 days
 * and even a bimonthly ΕΥΔΑΠ cycle ~60, so 10 days sits an order of magnitude
 * below the gap to a genuine NEXT bill while comfortably covering the misread.
 */
const SAME_BILL_PERIOD_END_TOLERANCE_DAYS = 10;

export interface DuplicateBillMatch {
  /** The term the ALREADY-STORED bill sits at (never the proposed one). */
  term: number;
  totalAmount: number;
  matchedOn: 'rfCode' | 'period';
}

/**
 * Look for an already-stored Bill that is the same PHYSICAL bill as `bill` but
 * filed under a different term. Returns undefined when there is no such bill —
 * which is the overwhelmingly common case.
 *
 * Always scoped to `term: {$ne: proposedTerm}`: a same-term hit is the ordinary
 * re-import/replace case, already reported by billmanager's `existingAmount`
 * probe and handled by its Replace button. Reporting it twice would be noise.
 */
export async function findDuplicateBillByIdentity(
  realmId: string,
  buildingId: string,
  expenseId: string,
  bill: {
    rfCode?: string;
    paymentCode?: string;
    billingId?: string;
    periodStart?: Date | string;
    periodEnd?: Date | string;
  },
  proposedTerm: number
): Promise<DuplicateBillMatch | undefined> {
  const scope = {
    realmId,
    buildingId,
    expenseId,
    term: { $ne: Number(proposedTerm) }
  };

  // ARM 1 — rfCode AND paymentCode together.
  //
  // rfCode ALONE IS NOT AN IDENTITY KEY. The comment here used to claim "the
  // payment reference is per-bill"; that is factually inverted for the only
  // provider that emits one. The ΔΕΗ «Κωδικός ηλεκτρονικής πληρωμής» (RF) is
  // per-ΠΑΡΟΧΗ — the same string is printed on every monthly bill for that
  // meter. Verified against real ΔΕΗ bills held OUTSIDE this repo (see
  // documentation/BILL_OCR_INBOX_PLAN.md for how to obtain samples; the actual
  // scans are personal data and must never be committed): three DISTINCT bills
  // for one provision, with three different Α/Α serials and three different
  // amounts (€242,00 / €141,00 / €110,00), ALL print the SAME RF code — and that
  // RF is mod-97 valid so deh.ts emits it and confirmBills persists it. Matching
  // on it alone made the duplicate banner fire on the routine next-month import
  // of a genuine new bill, telling the landlord to deselect real money. Worse,
  // ARM 1 returns on first hit, so ARM 2 — the only arm with a period
  // discriminator — was never reached.
  //
  // `paymentCode` IS per-bill: it encodes the amount (deh.ts builds it from the
  // «…,… <check>» triple), so the same three samples yield three DISTINCT codes
  // — zero-padded amount + check digit, e.g. 242,00 € → `000000242` + check.
  // Requiring BOTH keeps the arm's precision for a true re-import while letting
  // consecutive months through to ARM 2.
  //
  // Note the invariant is "validated at parse time" (deh.ts runs mod-97 before
  // emitting the RF) and NOT "guaranteed on the stored doc" — confirmBills
  // persists both fields from the CLIENT payload and bill.ts declares them plain
  // Strings with no validator. Strong enough for an advisory banner; do NOT
  // promote this arm to a hard block without re-validating server-side.
  const rf = typeof bill.rfCode === 'string' ? bill.rfCode.trim() : '';
  const payCode =
    typeof bill.paymentCode === 'string' ? bill.paymentCode.trim() : '';
  if (rf && payCode) {
    const hit: any = await Collections.Bill.findOne({
      ...scope,
      rfCode: rf,
      paymentCode: payCode
    }).lean();
    if (hit) {
      return {
        term: Number(hit.term),
        totalAmount: Number(hit.totalAmount) || 0,
        matchedOn: 'rfCode'
      };
    }
  }

  // ARM 2 — billingId + a period END that is within a few days.
  //
  // billingId ALONE must never be an identity key: it is the αριθμός παροχής,
  // IDENTICAL across every monthly bill for that meter (see the same warning at
  // inboxmanager.ts:129-133). It needs a period discriminator, and the
  // discriminator has to distinguish "the same bill, period misread by a day"
  // from "next month's bill for the same meter".
  //
  // Proximity of periodEnd, NOT interval overlap. Overlap is the wrong model:
  // Greek utility periods are quoted with a SHARED boundary date (…–09/07, then
  // 09/07–09/08), so an inclusive overlap test ($lte/$gte) is satisfied by every
  // routine consecutive pair and the banner would fire on nearly every normal
  // monthly import. Two copies of the SAME bill instead have near-identical
  // endpoints — the divergence this hunts for is in the derived term, not in the
  // period itself.
  const start = bill.periodStart ? new Date(bill.periodStart) : null;
  const end = bill.periodEnd ? new Date(bill.periodEnd) : null;
  const billingId =
    typeof bill.billingId === 'string' ? bill.billingId.trim() : '';
  const endValid = !!end && !Number.isNaN(end.getTime());
  const startValid = !!start && !Number.isNaN(start.getTime());
  // Require BOTH bounds: periodStart/periodEnd are schema-required on every
  // stored Bill, so a candidate missing one is a malformed parse and matching it
  // on billingId alone would reintroduce the αριθμός-παροχής weakness above.
  if (billingId && endValid && startValid) {
    const tol = SAME_BILL_PERIOD_END_TOLERANCE_DAYS * DAY_MS;
    const hit: any = await Collections.Bill.findOne({
      ...scope,
      billingId,
      periodEnd: {
        $gte: new Date(end!.getTime() - tol),
        $lte: new Date(end!.getTime() + tol)
      }
    }).lean();
    if (hit) {
      return {
        term: Number(hit.term),
        totalAmount: Number(hit.totalAmount) || 0,
        matchedOn: 'period'
      };
    }
  }

  return undefined;
}

/**
 * THE SAME BILL inside its month (TWOBILLS, 2026-12): one text made ONLY of what the
 * document prints — the supply number as `normalizeBillingId` writes it, the issue day,
 * the period's first and last day, the total in cents, the payment code it prints (its
 * amount code, else its RF; whether two codes make two bills is `sameBillDocument`'s,
 * since one document read twice gives two); an absent part is empty. Computed at the
 * PARSE, from the document as it was
 * read, and stored as it was computed (`identityKey`): an amount edited on the card does
 * not change it. Never a
 * value the server fills in (the month, the record's dates, the status, what was charged):
 * a field the server may default makes the same document two «different» bills, the
 * defect of BILL_OCR_INBOX_PLAN §16 (an idempotency key holding a server-defaultable field).
 *
 * '' (no identity: never a copy, outside the unique index) only for a bill with no total.
 * A bill with no dates still has one, from its supply and its total.
 *
 * A month may hold several bills of one supply (two periods billed in one month), so the
 * supply alone is not the bill. A STORED bill is compared by its stored key, else by this
 * same function over its fields (`storedIdentityOf`).
 */
export function billIdentityKey(bill: {
  billingId?: string | null;
  issueDate?: Date | string | null;
  periodStart?: Date | string | null;
  periodEnd?: Date | string | null;
  totalAmount?: number | string | null;
  paymentCode?: string | null;
  rfCode?: string | null;
}): string {
  const total =
    bill?.totalAmount === undefined ||
    bill?.totalAmount === null ||
    bill?.totalAmount === ''
      ? NaN
      : Number(bill.totalAmount);
  if (!Number.isFinite(total)) return '';
  // the same rule as billparser `normalizeBillingId` (not imported: this module keeps to
  // `Collections`, see the header)
  const supply =
    typeof bill.billingId === 'string' ? bill.billingId.replace(/[\s\-.]/g, '') : '';
  // The parsers write a printed day as UTC midnight (deh.ts `parseGreekDate`), so the
  // UTC day is the printed day.
  const day = (d: Date | string | null | undefined): string => {
    if (!d) return '';
    const t = new Date(d);
    return Number.isNaN(t.getTime()) ? '' : t.toISOString().slice(0, 10);
  };
  const code = [bill.paymentCode, bill.rfCode]
    .map((c) => (typeof c === 'string' ? c.replace(/\s/g, '').toUpperCase() : ''))
    .find(Boolean);
  return [
    supply,
    day(bill.issueDate),
    day(bill.periodStart),
    day(bill.periodEnd),
    String(Math.round(total * 100)),
    code || ''
  ].join('|');
}

/** The identity of a STORED bill: the key it was written with, else read from its fields. */
export function storedIdentityOf(stored: any): string {
  return typeof stored?.identityKey === 'string' && stored.identityKey
    ? stored.identityKey
    : billIdentityKey(stored || {});
}

/**
 * The KIND of a payment code as it ends an identity key (upper-cased, without spaces).
 * Only the key is read, so a bill stored before this function is judged by its stored key.
 * Decided from what the three parsers write, each of a shape the others never write:
 *  - 'rf': an ISO-11649 RF (ΔΕΗ's, NOVA's; deh.ts / nova.ts `rfCode`);
 *  - 'eydapPayment': ΕΥΔΑΠ's 41-digit payment string (eydap.ts PAYMENT_STRING);
 *  - 'eydapDocument': ΕΥΔΑΠ's 18-digit ΑΡ. ΠΑΡΑΣΤΑΤΙΚΟΥ (eydap.ts DOCUMENT_NUMBER);
 *  - 'dehAmount': ΔΕΗ's amount code, 6-12 digits + 2 cents + 1 check (deh.ts paymentCode);
 *  - 'other': any other text (a code sent by a client), compared with its own kind.
 */
function paymentCodeKind(code: string): string {
  if (/^RF/.test(code)) return 'rf';
  if (/^\d{41}$/.test(code)) return 'eydapPayment';
  if (/^\d{18}$/.test(code)) return 'eydapDocument';
  if (/^\d{9,15}$/.test(code)) return 'dehAmount';
  return 'other';
}

/**
 * BILLCOPY (25/12/2026): are two identity keys (`billIdentityKey`, `storedIdentityOf`) the
 * SAME document? The one test of «a copy» inside a month: never compare keys with `===`.
 * The two readers give one document different codes (a ΕΥΔΑΠ PDF's text the document
 * number, its photo the 41-digit string; a ΔΕΗ photo may lose its RF), so the code is
 * evidence of ANOTHER bill only when both keys carry one, of the same kind, and they
 * differ; an absent code, or codes of two kinds, say nothing — except ΕΥΔΑΠ's two, which
 * hold one number: the 41-digit string begins with the document number without its
 * 2-digit tail (eydap.ts PAYMENT_STRING), so those two are compared by their first 16
 * digits (two ΕΥΔΑΠ documents of one day and total are told apart). Everything else in
 * the key (supply, issue day, period's first and last day, total in cents) must be equal.
 * No key ('') is never a copy; a text that is not a six-part key is equal only to itself.
 */
export function sameBillDocument(
  a: string | undefined | null,
  b: string | undefined | null
): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  if (a === b) return true;
  const pa = a.split('|');
  const pb = b.split('|');
  if (pa.length !== 6 || pb.length !== 6) return false;
  for (let i = 0; i < 5; i++) if (pa[i] !== pb[i]) return false;
  const [ca, cb] = [pa[5], pb[5]];
  if (!ca || !cb) return true;
  const kinds = [paymentCodeKind(ca), paymentCodeKind(cb)].sort().join(',');
  if (kinds === 'eydapDocument,eydapPayment') return ca.slice(0, 16) === cb.slice(0, 16);
  return paymentCodeKind(ca) !== paymentCodeKind(cb);
}

/**
 * BILLCOPY R2: the stored bill of a month that a parsed key is a copy of — never «the
 * first» that matches, which may be another bill (and «charge later» would charge it): the
 * bill stored with EXACTLY this key if there is one; else the ONE bill `sameBillDocument`
 * matches; when two or more match and none exactly, no copy (the landlord decides, as for
 * another bill of the month).
 */
export function storedCopyOf<T>(
  key: string | undefined | null,
  stored: T[]
): T | undefined {
  if (!key) return undefined;
  const exact = stored.find((b) => storedIdentityOf(b) === key);
  if (exact) return exact;
  const same = stored.filter((b) => sameBillDocument(key, storedIdentityOf(b)));
  return same.length === 1 ? same[0] : undefined;
}
