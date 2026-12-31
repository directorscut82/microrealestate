// FROZEN COPY of webapps/landlord/src/utils/monthBills.js at b0480bc7 (the main branch before L1B-WORDS), its
// relative imports re-pointed to the real modules (or to a frozen sibling). The reference of
// whereADifferenceWent.test.jsx: never edit it.
/* eslint-disable */
import { amountOf, outcomeView } from './chargeOutcome';

/**
 * A month of an expense may hold SEVERAL bills of one supply (TWOBILLS, 2026-12): two
 * periods billed in one month are both kept and both charged, the month's figure being
 * the sum of what its bills charged. What the upload window, the bell and the building
 * page show of that, decided here and only rendered there.
 *
 * The server says, for a bill about to be confirmed (parse, or GET /inbox):
 *   existingAmounts  every bill already in the month it lands on (existingAmount: the
 *                    first one, from before — an answer that has only it is one bill)
 *   copy             this document IS one of them: refused at confirm
 */

const ADD = 'add';
const REPLACE = 'replace';

/**
 * What is already in the month the bill lands on: the bills STORED there (the server's
 * answer) and — T5 — the earlier cards of the SAME import for that expense and month
 * (`earlier`, from `earlierInBatch`), which will be stored first.
 */
export function monthOf(result, earlier) {
  const list = Array.isArray(result?.existingAmounts)
    ? result.existingAmounts
    : result?.existingAmount !== undefined && result?.existingAmount !== null
      ? [result.existingAmount]
      : [];
  const amounts = list.map(Number).filter(Number.isFinite);
  const batch = (Array.isArray(earlier?.amounts) ? earlier.amounts : [])
    .map(Number)
    .filter(Number.isFinite);
  const copy = result?.copy === true || earlier?.copy === true;
  return {
    copy,
    // V3: a copy of a STORED bill that was not charged can still be charged (not one
    // of an earlier card of this import: that one is not stored yet)
    copyUncharged: result?.copy === true && result?.copyUncharged === true,
    amounts,
    batch,
    occupied: amounts.length > 0 || batch.length > 0,
    // a replace is possible only when ONE bill is there (the server refuses it else),
    // and never of a bill of this very import (it is not stored yet)
    canReplace: !copy && amounts.length === 1 && batch.length === 0
  };
}

/**
 * BILLCOPY: the server's rule for «the same document» (services/api/src/managers/
 * billidentity.ts `sameBillDocument`, kept to the same cases): one document read twice
 * (its PDF, its photo) may give two payment codes or one and none. Supply, issue day,
 * period and total equal; codes contradict only when both are present, of one kind, and
 * differ — ΕΥΔΑΠ's 41-digit string and 18-digit document number are compared by their
 * first 16 digits. A text that is not a six-part key is equal only to itself.
 */
function paymentCodeKind(code) {
  if (/^RF/.test(code)) return 'rf';
  if (/^\d{41}$/.test(code)) return 'eydapPayment';
  if (/^\d{18}$/.test(code)) return 'eydapDocument';
  if (/^\d{9,15}$/.test(code)) return 'dehAmount';
  return 'other';
}
export function sameBillDocument(a, b) {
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

/** As the server's `storedCopyOf`: the exact key, else the ONE that matches, else none. */
function copyAmong(key, cards) {
  if (!key) return false;
  if (cards.some((x) => x.identityKey === key)) return true;
  return cards.filter((x) => sameBillDocument(key, x.identityKey)).length === 1;
}

/**
 * For each card of one import, the earlier cards of the same import that land on the same
 * expense and month (T5: the landlord's two bills of one supply and month, uploaded
 * together): their amounts, and whether this card is a COPY of one of them (the same
 * document by `sameBillDocument`, the rule `copyAmong` applies). `resolve(result)` →
 * {buildingId, expenseId} or null.
 */
export function earlierInBatch(results, resolve) {
  const seen = new Map();
  const out = new Map();
  for (const r of Array.isArray(results) ? results : []) {
    const at = r?.success ? resolve(r) : null;
    const term = r?.parsed?.proposedTerm;
    if (!at?.buildingId || !at?.expenseId || !term) continue;
    const key = `${at.buildingId}:${at.expenseId}:${term}`;
    const before = seen.get(key) || [];
    if (before.length) {
      out.set(r._uid, {
        amounts: before.map((x) => x?.parsed?.totalAmount),
        copy: copyAmong(r.identityKey, before)
      });
    }
    seen.set(key, [...before, r]);
  }
  return out;
}

/** The choice the card offers, in its order; none for an empty month or a copy. */
export function choicesOf(month) {
  if (!month.occupied || month.copy) return [];
  return month.canReplace ? [ADD, REPLACE] : [ADD];
}

/**
 * Whether the card can be confirmed with the landlord's `choice` ('add' | 'replace' |
 * nothing), and what it sends (`onOccupied`). A second bill is added only when the
 * landlord says so: an occupied month with no choice cannot be confirmed. A copy cannot
 * be confirmed in the upload window; in the bell (`lane: 'bell'`) its «Καταχώρηση»
 * closes the item and charges nothing (the server's answer to a copy).
 */
export function cardState(result, choice, { lane = 'window', earlier, charge } = {}) {
  const month = monthOf(result, earlier);
  const choices = choicesOf(month);
  if (month.copy) {
    return {
      month,
      choices,
      // V3: a copy of an uncharged bill is confirmed only to CHARGE it (the switch on);
      // another copy only closes a bell item
      confirmable: month.copyUncharged ? charge === true : lane === 'bell',
      needsChoice: false,
      onOccupied: undefined
    };
  }
  if (!month.occupied) {
    return { month, choices, confirmable: true, needsChoice: false, onOccupied: undefined };
  }
  const chosen = choices.includes(choice) ? choice : undefined;
  return {
    month,
    choices,
    confirmable: chosen !== undefined,
    needsChoice: chosen === undefined,
    onOccupied: chosen
  };
}

/**
 * The bell card's month (T6): GET /inbox says what stands in the month of the SUGGESTED
 * expense; a refusal (409, `occupiedAfter`) says it for the building and expense the
 * landlord picked. Another pick than the suggestion knows nothing until then.
 */
export function bellMonthOf(item, { match, buildingId, expenseId }, occupiedAfter) {
  const same = (a, b) => String(a ?? '') === String(b ?? '');
  if (
    occupiedAfter &&
    same(occupiedAfter.buildingId, buildingId) &&
    same(occupiedAfter.expenseId, expenseId)
  ) {
    return { ...item, existingAmounts: occupiedAfter.amounts, copy: false };
  }
  if (match && same(match.buildingId, buildingId) && same(match.expenseId, expenseId)) {
    return item;
  }
  return { ...item, existingAmount: undefined, existingAmounts: undefined, copy: false };
}

const cents = (n) => Math.round(n * 100) / 100;

/**
 * What a result card shows for each tenant: what his rent HOLDS for the expense and month
 * (the outcome's `billedAmount`), never a share as charged that the rent does not hold.
 * A closed rent keeps the line it took when it closed (carriedshares.ts `coverRows`), so a
 * second bill that raised the month's figure is not billed to a tenant whose month was
 * already closed or paid: that difference is listed apart (`notCharged`).
 */
export function heldShares(outcomes) {
  const list = [];
  const notCharged = [];
  for (const o of Array.isArray(outcomes) ? outcomes.filter(Boolean) : []) {
    const view = outcomeView(o);
    const held = view.charged ? amountOf(o.billedAmount) : null;
    if (held === null) {
      list.push(o);
      continue;
    }
    list.push({ ...o, amount: held });
    const own = amountOf(o.amount);
    if (own !== null && own - held >= 0.005) {
      notCharged.push({
        propertyId: o.propertyId,
        tenantId: o.tenantId,
        tenantName: o.tenantName,
        amount: cents(own - held)
      });
    }
  }
  return { list, notCharged };
}

/**
 * The month's total line, whenever the month holds more than one STORED bill (T4b): how
 * many there are, and how many of them were charged (`all`: every one). Null else. An
 * answer from before `monthStored` counts the charged ones only.
 */
export function monthTotalOf(row) {
  const charged = Number(row?.monthBills);
  const stored = Number.isInteger(Number(row?.monthStored))
    ? Number(row.monthStored)
    : charged;
  const amount = amountOf(row?.monthSum);
  return Number.isInteger(stored) && stored > 1 && Number.isInteger(charged) && amount !== null
    ? { amount, count: stored, charged, all: charged >= stored }
    : null;
}

/**
 * T4a: the result cards of ONE expense and month all say what stands at the END — the
 * shares and the total after the last of them. A card's own charge error stays its own.
 */
export function atTheEnd(finished) {
  const rows = Array.isArray(finished) ? finished : [];
  const keyOf = (b) => `${b.buildingId}:${b.expenseId}:${b.term}`;
  const last = new Map();
  const lastCharged = new Map();
  for (const b of rows) {
    last.set(keyOf(b), b);
    if (b.chargeRequested && !b.chargeError) lastCharged.set(keyOf(b), b);
  }
  return rows.map((b) => {
    const end = last.get(keyOf(b));
    const charged = lastCharged.get(keyOf(b));
    return {
      ...b,
      monthSum: end.monthSum,
      monthBills: end.monthBills,
      monthStored: end.monthStored,
      ...(b.chargeRequested && !b.chargeError && charged
        ? { chargeOutcome: charged.chargeOutcome }
        : {})
    };
  });
}

/** Every bill of an expense and month, oldest first. */
export function billsOfMonth(bills, expenseId, term) {
  return (Array.isArray(bills) ? bills : [])
    .filter(
      (b) =>
        b &&
        String(b.expenseId) === String(expenseId) &&
        String(b.term) === String(term)
    )
    .sort(
      (a, b) =>
        new Date(a.createdDate || 0).getTime() - new Date(b.createdDate || 0).getTime()
    );
}

/** The words of a bill's paid state (keys the app already has). */
export function paidStateKey(bill) {
  return bill?.status === 'paid'
    ? 'Charge settled'
    : bill?.status === 'partial'
      ? 'Partially paid'
      : 'Unpaid';
}

/**
 * T7: a receipt's bill candidates that READ the same (the same building and expense, the
 * same amount) — two bills of one supply in one month: their periods tell them apart.
 */
export function readsTheSame(candidate, candidates) {
  if (candidate?.kind !== 'bill') return false;
  return (
    (Array.isArray(candidates) ? candidates : []).filter(
      (c) =>
        c?.kind === 'bill' &&
        c.buildingName === candidate.buildingName &&
        c.expenseName === candidate.expenseName &&
        Number(c.totalAmount) === Number(candidate.totalAmount)
    ).length > 1
  );
}

/** «05/12/2026»: a printed day (UTC); '' when not known. */
export function dayText(d) {
  const t = d ? new Date(d) : null;
  if (!t || Number.isNaN(t.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return `${p(t.getUTCDate())}/${p(t.getUTCMonth() + 1)}/${t.getUTCFullYear()}`;
}

/** «05/10/2026 – 04/11/2026»: a bill's period as it is printed (UTC days); '' when not known. */
export function periodText(start, end) {
  const a = dayText(start);
  const b = dayText(end);
  return a && b ? `${a} – ${b}` : '';
}

/** U6: candidates that read the same AND have the same period: their issue days tell them apart. */
export function readsTheSameWithPeriod(candidate, candidates) {
  const period = periodText(candidate?.periodStart, candidate?.periodEnd);
  return (
    readsTheSame(candidate, candidates) &&
    (Array.isArray(candidates) ? candidates : []).filter(
      (c) =>
        c !== candidate &&
        readsTheSame(c, [candidate, c]) &&
        periodText(c.periodStart, c.periodEnd) === period
    ).length > 0
  );
}

/**
 * Whether the window sends this row's chosen file to `attach-source`: a bill this confirm
 * stored — not a refused one, and not a bill that EXISTED before the request (the
 * charge-later path, charged or not: W2, FIX-5 — it keeps its own file).
 */
export function sendsSource(row) {
  return (
    !!row &&
    !row.saveFailed &&
    !!row._id &&
    row.existed !== true &&
    row.chargedStored !== true
  );
}
