import moment from 'moment';

// Every month of a tenant's ledger holds a RUNNING total: its own bill plus what the
// months before it left unpaid. Adding two of those up counts the same debt twice, so
// both figures below are read from ONE month, or from the change between two.

// services/api/src/managers/rentmanager.ts sends `priorRents` from `.slice(-24)` of the
// months before a row, taken BEFORE it drops the months that ended at zero.
export const PRIOR_RENTS_CAP = 24;

// `+ 0`: a rounded -0 would print as «-0,00 €»
const round2 = (n) => Math.round(n * 100) / 100 + 0;

// A figure the ledger holds; null, '', text and the like are 0.
const figure = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

// YYYYMMDDHH → a number that goes up by one with each calendar month.
const monthIndex = (term) => {
  const yearMonth = Math.floor(Number(term) / 10000);
  return Math.floor(yearMonth / 100) * 12 + (yearMonth % 100);
};

const monthLabel = (term) =>
  moment(`${term.slice(0, 4)}-${term.slice(4, 6)}-01`).format('MMM YYYY');

/**
 * The two figures under a year of a tenant's history window, from `rents` as
 * `GET /rents/tenant/:id` returns them (frontdata.toRentData flattens `total.*` onto the
 * row: `totalAmount` is the running total, `payment` what was recorded on that month):
 * `null` (no month of that year), `{ future: true }` (the year has not begun) or
 * `{ future: false, collected, owed }`.
 *
 * `owed` is what the last month of the year that has come (term <= currentTerm) leaves
 * unpaid: its running total already holds the months before it. `collected` is the money
 * recorded in the year.
 */
export function yearTotals(rents, year, currentTerm) {
  const yearStr = String(year);
  const yearRents = (rents || []).filter(
    (r) => String(r.term).slice(0, 4) === yearStr
  );
  if (yearRents.length === 0) return null;
  if (Number(`${yearStr}010100`) > currentTerm) return { future: true };

  const collected = yearRents.reduce(
    (sum, r) => sum + Math.max(0, figure(r.payment)),
    0
  );
  const come = yearRents.filter((r) => Number(r.term) <= currentTerm);
  let owed = 0;
  if (come.length > 0) {
    const last = come.reduce((latest, r) =>
      Number(r.term) > Number(latest.term) ? r : latest
    );
    owed = Math.max(0, figure(last.totalAmount) - figure(last.payment));
  }
  return { future: false, collected, owed };
}

/**
 * The lines of the hover over «Προηγούμενο υπόλοιπο»: `[{ key, label, amount }]`, or `null`
 * when no lines can be shown that add up to `balance` (the caller then prints the total
 * alone).
 *
 * `priorRents` is `[{ term, newBalance }]` (newBalance = payment − running total, so
 * negative = owed) for the earlier months whose running balance is not zero. A line is
 * what its month added to the debt, or took off: the running balance the month ended with
 * less the one the month before it ended with. A month missing from the list ended at
 * zero, so everything before it is settled and explains nothing of today's carry.
 */
export function priorBalanceBuckets(priorRents, balance) {
  const months = (Array.isArray(priorRents) ? priorRents : [])
    .filter((pr) => Number(pr?.term) > 0)
    .sort((a, b) => Number(a.term) - Number(b.term))
    .map((pr) => ({ term: String(pr.term), owed: -figure(pr.newBalance) }));
  if (months.length === 0) return null;

  let start = months.length - 1;
  while (
    start > 0 &&
    monthIndex(months[start - 1].term) + 1 === monthIndex(months[start].term)
  ) {
    start--;
  }
  // A run that begins where a full list begins may have been cut: its first month's
  // running balance would then hold months that are not listed.
  if (start === 0 && months.length >= PRIOR_RENTS_CAP) return null;

  const run = months.slice(start);
  const lines = run.map((m, i) => ({
    term: m.term,
    owed: m.owed,
    amount: round2(i === 0 ? m.owed : m.owed - run[i - 1].owed)
  }));
  const sum = lines.reduce((s, l) => s + l.amount, 0);
  if (Math.abs(sum - figure(balance)) > 0.005) return null;

  if (lines.length <= 3) {
    return lines.map((l) => ({
      key: l.term,
      label: monthLabel(l.term),
      amount: l.amount
    }));
  }
  // 4–12 months → groups of three, more → groups of six
  const chunkSize = lines.length <= 12 ? 3 : 6;
  const buckets = [];
  for (let i = 0; i < lines.length; i += chunkSize) {
    const slice = lines.slice(i, i + chunkSize);
    const startLabel = monthLabel(slice[0].term);
    const endLabel = monthLabel(slice[slice.length - 1].term);
    buckets.push({
      key: slice[0].term,
      // one month: one label, not «Apr 2026 – Apr 2026»
      label:
        startLabel === endLabel ? startLabel : `${startLabel} – ${endLabel}`,
      amount: round2(slice.reduce((s, l) => s + l.amount, 0))
    });
  }
  return buckets;
}
