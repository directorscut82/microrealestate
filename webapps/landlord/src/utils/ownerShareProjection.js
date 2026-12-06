import { isRecurringExpense } from './variableExpense';

// The share of an empty or owner-occupied apartment in a recurring building expense is
// stored as owner rows of source 'vacant' / 'owner-resident', one row set per month.
const SHARE_KEY = { vacant: 'vacant', 'owner-resident': 'ownerResident' };

/**
 * The months (1..12) of `year` an expense is active in, from its startTerm/endTerm
 * (YYYYMMDDHH; none = from January / through December).
 *
 * The same window as BuildingDashboard's `_expenseActiveMonths`, which only counts it;
 * a test pins the two to each other.
 */
export function activeMonthsOfYear(expense, year) {
  const start = Number(expense?.startTerm) || 0;
  const end = Number(expense?.endTerm) || 0;
  const startYear = start ? Math.floor(start / 1000000) : year;
  const startMonth = start ? Math.floor((start % 1000000) / 10000) : 1;
  const endYear = end ? Math.floor(end / 1000000) : year;
  const endMonth = end ? Math.floor((end % 1000000) / 10000) : 12;
  if (startYear > year || endYear < year) return [];
  const from = Math.max(1, startYear < year ? 1 : startMonth);
  const to = Math.min(12, endYear > year ? 12 : endMonth);
  const months = [];
  for (let m = from; m <= to; m++) months.push(m);
  return months;
}

/**
 * What the building page's «Ετήσια προβολή» counts for the empty-apartment shares of `year`.
 *
 * Since D-12 every month's rows are stored when the month comes, so a stored month counts
 * ONCE and a month that holds no row had no share. Only a recurring FIXED expense (cost > 0)
 * is projected, and only while its latest stored month L of the year is the current month or
 * later: then the active months AFTER L each take the sum of the expense's rows in L. A gap
 * before L is never filled, and when L is before the current month the share stopped and
 * nothing is projected (a year before the current one projects nothing, a year after it
 * projects from L). A variable or one-time expense, or one that is gone, counts its stored
 * rows only.
 *
 * Known limit: the page does not know a tenancy that starts or ends in a month to come, so
 * it projects the latest known state; the server's month-by-month figure does know it.
 *
 * Rows of both sources and every unit of one expense and month are one month.
 *
 * @param {object} p
 * @param {object[]} p.rows           building.ownerMonthlyExpenses (any year, any source)
 * @param {object[]} p.expenses       building.expenses
 * @param {number} p.year
 * @param {number} p.currentTerm      the page's current month, YYYYMMDDHH
 * @param {(expense: object) => number} p.monthlyCostOf  the page's monthly cost of an expense
 * @returns {{ vacant: number, ownerResident: number }}
 */
export function projectOwnerShares({
  rows,
  expenses,
  year,
  currentTerm,
  monthlyCostOf
}) {
  const currentMonth = Math.floor(Number(currentTerm) / 10000); // YYYYMM
  const result = { vacant: 0, ownerResident: 0 };
  const byExpense = new Map(); // expense id → month → { vacant, ownerResident }
  for (const row of rows || []) {
    const key = SHARE_KEY[row?.source];
    const term = Number(row?.term);
    if (!key || Math.floor(term / 1000000) !== year) continue;
    const amount = Number(row.amount) || 0;
    result[key] += amount;
    const id = String(row.expenseId);
    const months = byExpense.get(id) || new Map();
    const month = Math.floor((term % 1000000) / 10000);
    const sums = months.get(month) || { vacant: 0, ownerResident: 0 };
    sums[key] += amount;
    months.set(month, sums);
    byExpense.set(id, months);
  }
  const expenseById = new Map((expenses || []).map((e) => [String(e?._id), e]));
  for (const [id, stored] of byExpense) {
    const expense = expenseById.get(id);
    if (!expense || !isRecurringExpense(expense)) continue;
    if (!(monthlyCostOf(expense) > 0)) continue;
    const latestMonth = Math.max(...stored.keys());
    if (!(year * 100 + latestMonth >= currentMonth)) continue; // the share stopped
    const missing = activeMonthsOfYear(expense, year).filter(
      (m) => m > latestMonth
    ).length;
    const latest = stored.get(latestMonth);
    result.vacant += latest.vacant * missing;
    result.ownerResident += latest.ownerResident * missing;
  }
  return result;
}
