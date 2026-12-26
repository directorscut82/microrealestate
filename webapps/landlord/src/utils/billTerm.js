/**
 * Browser copy of `services/common/src/utils/billterm.ts`.
 *
 * The frontend cannot import the server lib (its package index pulls in mongoose),
 * so the rule exists twice — the same arrangement as `variableExpense.js`. Both are
 * pinned by `services/api/src/__tests__/billTermParity.test.js`, which runs the same
 * case table through each. Change the rule and you must change the table, and then
 * both sides tell you.
 *
 * Terms are numeric YYYYMMDDHH, so this is integer comparison only: no dates, hence
 * no timezone question. Every moment.utc-vs-local bug in this repo came from turning
 * a term into a date when it did not need to be one.
 */

function toTerm(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  // a month that is not 1 to 12 is no date either (OUTOFRANGE-B1 R5)
  const month = Math.floor(Math.trunc(n) / 10000) % 100;
  if (month < 1 || month > 12) return null;
  return Math.trunc(n);
}

/** @returns {{fits: true} | {fits: false, reason: string, startTerm?: number, endTerm?: number}} */
export function billTermFitsExpense(expense, billTerm) {
  const term = toTerm(billTerm);
  const start = toTerm(expense?.startTerm);
  const end = toTerm(expense?.endTerm);
  // Unknown bill term: say nothing. A false warning on every bill trains the
  // operator to dismiss the real one.
  if (term === null) return { fits: true };
  if (start === null) return { fits: false, reason: 'no-start' };
  // By MONTH (YYYYMM): a term may carry a day, and the whole month of a start or an
  // end is in force. A one-off (`isRecurring === false`) is in force in its start month only.
  const month = (t) => Math.floor(t / 10000);
  if (expense?.isRecurring === false) {
    return month(term) === month(start)
      ? { fits: true }
      : { fits: false, reason: 'one-off-other-month', startTerm: start };
  }
  if (month(term) < month(start)) {
    return { fits: false, reason: 'before-start', startTerm: start };
  }
  if (end !== null && month(term) > month(end)) {
    return { fits: false, reason: 'after-end', endTerm: end };
  }
  return { fits: true };
}

/** True when the bill's month is one the expense is NOT charged for. */
export function billTermIsOutsideExpense(expense, billTerm) {
  return !billTermFitsExpense(expense, billTerm).fits;
}
