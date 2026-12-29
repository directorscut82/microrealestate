/**
 * AMOUNT-G-2: a photographed bill whose amount ALONE was not read (AMOUNT-G: an amount the second
 * reader does not confirm is not read) is THE bill: the landlord types its amount on its card, in
 * the upload window and under the bell, and it is recorded as an accepted bill is.
 *
 * Pure: shared by the window (billmanager parseBills / confirmBills), the bell (inboxmanager) and the
 * bot (telegramInboxScanner); the screen keeps the same rules (webapps/landlord utils/inboxReason
 * `amountToType`, utils/billExpensePrefill `typedBill`).
 */
import {
  billIdentityKey,
  sameBillDocument,
  storedCopyOf,
  storedIdentityOf
} from '../billidentity.js';

/**
 * Whether a reading is a bill whose amount is typed: ΔΕΗ or ΕΥΔΑΠ, read from a picture (a photo or a
 * scanned page: only those are checked by the second reader; a PDF's text layer stays as it was), with
 * its supply number and its period, and nothing but the amount missing. Read from what is STORED (the
 * bell's item keeps no `amountNotKept`): `p` is the window's `partial` with its provider and route, or
 * the item's `parsed`.
 */
export function amountToType(p: any): boolean {
  if (!p || (p.provider !== 'deh' && p.provider !== 'eydap')) return false;
  if (p.textSource !== 'image-ocr' && p.textSource !== 'pdf-ocr') return false;
  const missing = Array.isArray(p.missingFields) ? p.missingFields : [];
  if (missing.length !== 1 || missing[0] !== 'totalAmount') return false;
  if (typeof p.billingId !== 'string' || !p.billingId.trim()) return false;
  const s = p.periodStart ? new Date(p.periodStart).getTime() : NaN;
  const e = p.periodEnd ? new Date(p.periodEnd).getTime() : NaN;
  return Number.isFinite(s) && Number.isFinite(e) && s <= e;
}

/** The ceiling of every bill (confirmBills refuses a total above it). */
export const BILL_CEILING = 1_000_000;

/**
 * R4 (review of AMOUNT-G-2): the TEXT of a box of such a card, read only when it is an amount as it
 * is written in Greek: digits, a thousands dot every three digits if any (the first group not
 * beginning with 0), one decimal comma with one or two decimals; a single dot followed by one or two
 * digits at the end is the decimal mark (as the monthly panel reads it); spaces around it and one
 * «€» at its end. Anything else is no amount: a letter, an exponent, a sign, two decimal marks, a
 * third decimal, a grouping not by threes. Its cents; null for a box with nothing typed; NaN for a
 * text that is no amount. The screens read it by the same rule (webapps/landlord
 * utils/billExpensePrefill.js `typedAmountText`), held to one table of cases with this one.
 */
export function centsOfText(text: string): number | null {
  if (!text.trim()) return null;
  const body = text.trim().replace(/\s*€$/, '');
  let m = /^(\d+|[1-9]\d{0,2}(?:\.\d{3})+)(?:,(\d{1,2}))?$/.exec(body);
  if (!m) m = /^(\d+)\.(\d{1,2})$/.exec(body);
  if (!m) return NaN;
  return Number(m[1].replace(/\./g, '')) * 100 + Number((m[2] || '').padEnd(2, '0'));
}

/**
 * A typed figure as cents: a text by the rule above (THE BELL SENDS THE TEXT AS TYPED); a number only
 * when it is finite and EQUALS itself rounded to cents (R13: no tolerance, 1.230000001 is no 1,23;
 * the upload window sends the figure its card read by the same rule); null for anything else.
 */
function centsOf(v: unknown): number | null {
  if (typeof v === 'string') {
    const c = centsOfText(v) ?? NaN;
    return Number.isFinite(c) ? c : null;
  }
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const c = Math.round(v * 100);
  return c / 100 === v ? c : null;
}

/**
 * R13 (review of AMOUNT-G-2): THE check of typed figures, both doors' (the bell's below, the window's
 * `/bills/confirm` of a card marked `amountTyped`): the payable, and for ΕΥΔΑΠ the tenants' share, each
 * an amount of whole cents (`centsOf`), the payable above 0 and at most the ceiling, the share above 0
 * and at most the payable; ΔΕΗ states no share. As they are recorded: `{ totalAmount }` (ΔΕΗ: the tenants
 * are charged it), `{ totalAmount, chargeableAmount }` (ΕΥΔΑΠ); null when they do not pass.
 */
export function typedFiguresOf(
  provider: unknown,
  totalAmount: unknown,
  chargeableAmount: unknown
): { totalAmount: number; chargeableAmount?: number } | null {
  const total = centsOf(totalAmount);
  if (total === null || total <= 0 || total > BILL_CEILING * 100) return null;
  if (provider !== 'eydap') {
    return chargeableAmount === undefined || chargeableAmount === null
      ? { totalAmount: total / 100 }
      : null;
  }
  const share = centsOf(chargeableAmount);
  if (share === null || share <= 0 || share > total) return null;
  return { totalAmount: total / 100, chargeableAmount: share / 100 };
}

/**
 * The amounts typed on such a bill's card under the bell, as they are recorded: `{ totalAmount }` for
 * ΔΕΗ (the tenants are charged it), `{ totalAmount, chargeableAmount }` for ΕΥΔΑΠ (the tenants are
 * charged the amount less the earlier one, «Προηγούμενες οφειλές», 0 when none); null when they are
 * not valid: an earlier amount of whole cents from 0 and below the amount, none for a bill that has
 * none to state (ΔΕΗ), and what the tenants are charged by `typedFiguresOf`'s rule.
 */
export function typedAmountsOf(
  provider: unknown,
  typedAmount: unknown,
  typedPriorBalance: unknown
): { totalAmount: number; chargeableAmount?: number } | null {
  if (provider !== 'eydap') {
    return typedPriorBalance === undefined ? typedFiguresOf(provider, typedAmount, undefined) : null;
  }
  const total = centsOf(typedAmount);
  const prior = centsOf(typedPriorBalance);
  if (total === null || prior === null || prior < 0) return null;
  return typedFiguresOf(provider, total / 100, (total - prior) / 100);
}

/**
 * Two identity keys (`billIdentityKey`) that say the same DOCUMENT by everything but their totals:
 * the supply number, the issue day, the period and the payment code, by `sameBillDocument`'s rule.
 */
export function sameDocumentButTotal(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const pa = a.split('|');
  const pb = b.split('|');
  if (pa.length !== 6 || pb.length !== 6) return false;
  pa[4] = pb[4] = '0';
  return sameBillDocument(pa.join('|'), pb.join('|'));
}

/**
 * R1, R2 (review of AMOUNT-G-2): THE COPY CHECK of a month, every door's (the window's parse and
 * confirm, the bot, the bell's list and confirm): the stored bill an incoming document is a copy of.
 * A total TYPED on a card is the landlord's figure, not the document's, so it tells no two documents
 * apart:
 *  - an incoming bill whose amount was typed, or is to be typed (`typed`): ANY stored bill that is
 *    the same document by everything but the total; with several, the one stored with its key, else
 *    the first: it is refused as a copy, nothing is charged, whichever it is;
 *  - an incoming bill whose amount was read: the copy of its key (`storedCopyOf`, as on `nas`), else a
 *    stored bill whose amount was TYPED (`amountTyped`) that is the same document but for its total.
 *    A bill stored without the mark (every bill before AMOUNT-G-2) is compared as on `nas`.
 * `reading` is the incoming document's fields; `key`, when given, its key as the parse computed it.
 */
export function copyAmong<T>(
  reading: any,
  typed: boolean,
  stored: T[],
  key?: string
): T | undefined {
  const list = Array.isArray(stored) ? stored : [];
  // a reading without its total (a card to type) is keyed by 0 in its place: for a typed bill the
  // total is not compared below
  const total = reading?.totalAmount;
  const own =
    key ||
    billIdentityKey({
      ...(reading || {}),
      ...(typed && (total === undefined || total === null || total === '') ? { totalAmount: 0 } : {})
    });
  if (!own) return undefined;
  const exact = storedCopyOf(own, list);
  if (exact) return exact;
  const hits = list.filter(
    (s: any) => (typed || s?.amountTyped === true) && sameDocumentButTotal(own, storedIdentityOf(s))
  );
  return hits[0];
}

/**
 * CARD-Q part 2 (the owner's choice of 29/12/2026): the stored bill a copy of it can CHARGE from its
 * card, and the figures that card shows: a bill stored with a TYPED amount (`amountTyped`) that says it
 * was not charged (`chargedAmount` the number 0), whose figures pass the check of typed figures
 * (`typedFiguresOf`, numbers only: a figure stored as text, or not of whole cents, is no figure). The
 * charge of such a copy (billmanager confirmBills) charges exactly these: `chargeableAmount`, else
 * `totalAmount` (shown = charged). `priorBalance`: ΕΥΔΑΠ's earlier debts, the payable less the share.
 * Null for every other stored bill (one without the mark, one that was charged: a plain copy).
 */
export function storedFiguresOf(
  stored: any
): { totalAmount: number; chargeableAmount?: number; priorBalance?: number } | null {
  if (!stored || stored.amountTyped !== true || stored.chargedAmount !== 0) return null;
  const share = stored.chargeableAmount;
  if (typeof stored.totalAmount !== 'number') return null;
  if (share !== undefined && share !== null && typeof share !== 'number') return null;
  const figures = typedFiguresOf(stored.provider, stored.totalAmount, share ?? undefined);
  if (!figures) return null;
  return figures.chargeableAmount === undefined
    ? figures
    : {
        ...figures,
        priorBalance:
          (Math.round(figures.totalAmount * 100) - Math.round(figures.chargeableAmount * 100)) / 100
      };
}

/**
 * CARD-Q R2 (the lead's ruling on the first review): what the server OFFERS on the card of such a copy
 * (the window's parse, the bell's list), `storedFigures`: the stored bill's identity (`billId`, its id)
 * with its figures (`storedFiguresOf`). The card sends it back unchanged with its confirm, as the
 * proof of what it showed (`offerStands`); null when the stored bill offers no charge.
 */
export function storedOfferOf(
  stored: any
): { billId: string; totalAmount: number; chargeableAmount?: number; priorBalance?: number } | null {
  const figures = storedFiguresOf(stored);
  return figures && stored?._id ? { billId: String(stored._id), ...figures } : null;
}

/**
 * CARD-Q R2, R8: the proof a card sends back (`storedFigures`, the offer above) still holds for `stored`,
 * the bill the confirm found by that id in the month it points to: it names THAT bill (its id, a
 * non-empty text), which still offers a charge (the mark, not charged, figures of whole cents), and
 * EVERY figure the card showed of it is echoed and equal to the cent: the amount and, for a bill with
 * a share, the tenants' share AND the earlier debts, each a finite number equal to itself in cents
 * (no tolerance, no text). A key the server did not offer is not read. Read only to decide: what is
 * charged is the stored bill's own figures, never the echoed ones.
 */
export function offerStands(proof: unknown, stored: any): boolean {
  const now: Record<string, unknown> | null = storedOfferOf(stored);
  if (!now || !proof || typeof proof !== 'object') return false;
  const p: any = proof;
  if (typeof p.billId !== 'string' || !p.billId || p.billId !== now.billId) return false;
  const exact = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && centsOf(v) !== null;
  return Object.keys(now)
    .filter((k) => k !== 'billId')
    .every((k) => exact(p[k]) && centsOf(p[k]) === centsOf(now[k]));
}
