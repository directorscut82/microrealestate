import moment from 'moment';

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const yearMonth = (term) => Math.floor(Number(term || 0) / 10000);

// The calendar month of the landlord's own browser, YYYYMM. The browser keeps the
// organisation's clock, and the ledger names no «current month» of its own.
export const currentYearMonth = () => Number(moment().format('YYYYMM'));

// A stored amount is a figure when it is a finite number, or text holding one.
const figure = (value) => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

// The rows of a ledger in month order, each reduced to its own bill and what
// was paid on its page.
function monthsOf(rents) {
  return [...(rents || [])]
    .filter((r) => r && Number.isFinite(Number(r.term)))
    .sort((a, b) => Number(a.term) - Number(b.term))
    .map((r) => {
      // The month's own bill: its total without what it carried in. A row
      // whose total holds no figure says nothing about its bill; counted as
      // «total 0» it would read as a credit of everything it carried in.
      const total = figure(r.totalToPay);
      return {
        term: Number(r.term),
        own: total === null ? 0 : round2(total - (Number(r.balance) || 0)),
        paid: round2(Number(r.payment) || 0)
      };
    });
}

// Bills in month order; every euro there is — `money` brought in from outside,
// what was paid on any of these months, and a month whose own bill is negative
// (a discount larger than the bill is money in the tenant's favour, exactly
// like a payment) — settles the oldest unpaid bill first.
function settle(months, money = 0) {
  let available = round2(
    money + months.reduce((sum, m) => sum + m.paid + Math.max(0, -m.own), 0)
  );
  const unpaid = months.map((m) => {
    const bill = Math.max(0, m.own);
    const settled = Math.min(bill, available);
    available = round2(available - settled);
    return { term: m.term, own: m.own, unpaid: round2(bill - settled) };
  });
  return { unpaid, left: Math.max(0, available) };
}

/**
 * What each month of a rent ledger still owes, read as ONE account.
 *
 * Rows are what `/rents/tenant/:id` returns: `term`, `totalToPay` (the month's
 * total INCLUDING what it carried in), `balance` (what it carried in) and
 * `payment` (what was paid on that month's page).
 *
 * A row cannot be read on its own. A tenant who is a month behind and pays both
 * months on the second month's page has paid the first month too, yet the first
 * row still says "nothing paid". Asking each row separately counted that month
 * as unpaid: the terminate window offered to write off money that was already
 * in the till, and with the write-off recorded the tenant ended up in credit
 * for money never paid (measured: 800 € really owed, 1.200 € offered and
 * written off, 400 € phantom credit).
 *
 * So: bills in month order, and every euro paid — on whatever month — settles
 * the oldest unpaid bill first. What is left sits on the most recent months,
 * which is where the rents page shows it too.
 *
 * Returns one entry per row, in month order: `{ term, own, unpaid }`. The
 * `unpaid` amounts add up to exactly what the last row still owes
 * (`max(0, totalToPay − payment)`) on a ledger whose carried balances add up.
 */
export function unpaidByMonth(rents) {
  return settle(monthsOf(rents)).unpaid;
}

const tally = (months) =>
  months.reduce(
    (side, m) =>
      m.unpaid > 0.005
        ? { months: side.months + 1, amount: round2(side.amount + m.unpaid) }
        : side,
    { months: 0, amount: 0 }
  );

// The rows that stay on the ledger when the lease ends in `cutYearMonth`.
const keptRows = (rents, cutYearMonth) =>
  (rents || []).filter((r) => r && yearMonth(r.term) <= cutYearMonth);

/**
 * What is still unpaid when a lease is terminated in the month `cutYearMonth`
 * (YYYYMM; null = no date picked yet), split by what the termination does to it:
 * months up to the termination stay on the ledger (`kept`), months after it are
 * deleted (`dropped`). Each side is `{ months, amount }`.
 *
 * `kept` is read from the months that stay, and from nothing else: the months
 * after the termination are deleted with everything on them, so nothing on them
 * can pay for a month that stays. (A credit there — a month whose own bill is
 * negative — goes with its month; a payment there makes the server refuse the
 * termination.) Counting them offered 300 € on a 400 € debt and left 100 € owed
 * on a lease the landlord had asked to write off in full. `kept.amount` is so
 * what the last month that stays will still show once the others are gone.
 *
 * `dropped` is read after it: what the months that stay leave over (an
 * overpayment) does cover the months after them, so a later month an earlier
 * overpayment already covers is not listed as a debt the termination deletes.
 *
 * What each month leaves unpaid is worked out over ALL the months that stay, with
 * all the money recorded on them (a payment on December faces December's total,
 * which carries what September to November left unpaid, and so pays it, whether or
 * not December has come). Only THEN are the months that have come taken from that
 * result — those up to `nowYearMonth` (YYYYMM; the browser's own month when not
 * given): a month that has not come is never counted and never written off, and
 * `dropped` is only the months after the termination that have come.
 */
export function unpaidAtTermination(
  rents,
  cutYearMonth,
  nowYearMonth = currentYearMonth()
) {
  const months = monthsOf(rents);
  const stays = (m) =>
    cutYearMonth === null ||
    cutYearMonth === undefined ||
    yearMonth(m.term) <= cutYearMonth;
  const kept = settle(months.filter(stays));
  const dropped = settle(
    months.filter((m) => !stays(m)),
    kept.left
  );
  const come = (m) => yearMonth(m.term) <= nowYearMonth;
  return {
    kept: tally(kept.unpaid.filter(come)),
    dropped: tally(dropped.unpaid.filter(come))
  };
}

/**
 * True when a month AFTER the termination carries something the landlord
 * recorded on it: a payment, a discount, an extra charge or a note. The server
 * does not delete such a month, so it refuses the termination — the rule is
 * `_isPayment` in services/api/src/managers/contract.ts; keep the two in step —
 * and nothing may be written off before it is asked: the write-off would stay
 * on a lease that was not terminated.
 */
export function recordedAfterTermination(rents, cutYearMonth) {
  return (rents || []).some(
    (r) =>
      yearMonth(r?.term) > cutYearMonth &&
      ((r?.payments || []).some((p) => Number(p?.amount) > 0) ||
        Number(r?.promo) > 0 ||
        Number(r?.extracharge) > 0 ||
        !!r?.description)
  );
}

/**
 * The credit the tenant is left with when the lease ends in `cutYearMonth`: what the
 * last month that stays (the greatest term up to it) leaves over — its `newBalance`,
 * positive = in credit — or 0. The landlord settles the deposit with it in mind;
 * nothing is calculated into the refund, and a month that has not come yet is no
 * exception (a payment ahead is a credit all the same).
 */
export function creditAtTermination(rents, cutYearMonth) {
  if (cutYearMonth === null || cutYearMonth === undefined) return 0;
  const last = keptRows(rents, cutYearMonth).reduce(
    (latest, r) =>
      !latest || Number(r.term) > Number(latest.term) ? r : latest,
    null
  );
  const credit = figure(last?.newBalance);
  return credit !== null && credit > 0.005 ? round2(credit) : 0;
}

/**
 * True when the refund typed is more than the deposit, which the server refuses
 * (services/api/src/managers/occupantmanager.ts `_validateOccupantPayload`:
 * `guarantyPayback > guaranty`, both as numbers) — so that nothing is written off for
 * a termination it will refuse. `guaranty` is what the tenant copy holds, as the body
 * the window sends carries it: null and '' read as 0 (`Number(null)`), a missing one
 * as the stored one, which is the same copy: none. A deposit or a refund that is no
 * number is not compared: the server refuses that for what it is, in its own words.
 */
export function refundAboveDeposit(refund, guaranty) {
  const deposit = guaranty === undefined ? 0 : Number(guaranty);
  const paid = Number(refund);
  return Number.isFinite(deposit) && Number.isFinite(paid) && paid > deposit;
}

/**
 * What «Τερματισμός» does once the form is valid: the termination, one request. The write-off
 * of what the months that have come leave unpaid is not made here: the server makes it, in
 * the same step and the same save as the termination, when it is asked to — `writeOffUnpaid`
 * on the tenant it is sent (services/api/src/managers/occupantmanager.ts `update`). Nothing
 * is written before the server has accepted the termination, and a refusal leaves the lease
 * as it was.
 *
 *   tenant      the tenant to terminate, with its termination date and refund
 *   writeOff    true when the landlord ticked the box and there is something to write off
 *   io.terminate(tenant)  the tenant update that ends the lease
 *
 * Resolves with what `io.terminate` resolves with; rejects with whatever the server refused.
 */
export async function terminateLease({ tenant, writeOff, io }) {
  return io.terminate(writeOff ? { ...tenant, writeOffUnpaid: true } : tenant);
}
