// The main branch's services/api/src/managers/rentmanager.ts at b0480bc7 (nas, before L1B-OWNEXP), lines 58-301: the owed
// lines of a rent (_computeOwedLines, _negativeExpenseSum, _expressNetOwed, _computeAutoSpreadLines) verbatim, under this
// provenance header, with the one import they need; the reference of refundOffItsOwnExpense.test.js. Never edit.
import { buildingLineKey } from '../../managers/chargecarry.js';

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
  // A NEGATIVE building line (a credit: a building's bill fell after the month it
  // is for had closed) is no line to pay. Their sum comes off the month's positive
  // expense lines in stored order; a line brought to 0 is not listed. A repair line
  // is never a credit. What the expense lines cannot absorb is a credit like one
  // carried in, and the server takes that off no line (D-8: a payment is attributed
  // to the month's lines, credit or no credit; the dashboard reads those). The payment
  // window does the same with the expense lines and then reads the rest as it reads a
  // carried credit (paymentAllocation.js `_ownLines`): keep the two in step
  // (creditLine.cases.json).
  const lineCredit = _negativeExpenseSum(buildingCharges);
  if (lineCredit <= 0.005) return lines;
  let credit = lineCredit;
  for (const line of lines.filter((l) => l.category === 'buildingCharge')) {
    if (credit <= 0.005) break;
    const used = _round(Math.min(credit, line.amount));
    line.amount = _round(line.amount - used);
    credit = _round(credit - used);
  }
  return lines.filter((l) => l.amount > 0.005);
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
