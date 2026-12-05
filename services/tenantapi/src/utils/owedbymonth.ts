// What each month up to `nowTerm` still owes, read from ONE running account: the money
// settles the OLDEST bill first. A month's debt is not «its own bill minus the payment
// recorded on it»: one payment recorded on November can pay September and October too.
//
// The tenant api carries a copy of this file (services/tenantapi/src/utils/owedbymonth.ts:
// it cannot import from this service). The copy holds this file character for character
// and a jest test checks it; change both together.

type Row = {
  term?: unknown;
  total?: { grandTotal?: unknown; balance?: unknown; payment?: unknown } | null;
};

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;

// A stored amount is a figure when it is a finite number, or text holding one.
const figure = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

// A month's own bill: its total without what it carried in. A row whose total holds no
// figure says nothing about its bill.
const ownOf = (rent: Row | null | undefined): number => {
  const total = figure(rent?.total?.grandTotal);
  return total === null
    ? 0
    : round2(total - (Number(rent?.total?.balance) || 0));
};

/**
 * `rents` is the tenant's whole ledger, in any order. Only the rows with term ≤ `nowTerm`
 * are looked at: money recorded on a month that has not come round does not lower today's
 * debt. The money is every payment and every month whose own bill is negative (in the
 * tenant's favour). Answer: per term, what is left of that month's bill (2 decimals; two
 * rows of one term add up).
 */
export function owedByMonth(
  rents: ReadonlyArray<Row | null | undefined> | null | undefined,
  nowTerm: number
): Map<number, number> {
  const months = [...(rents || [])]
    .flatMap((rent) => {
      const term = figure(rent?.term);
      return term !== null && term <= Number(nowTerm)
        ? [
            {
              term,
              own: ownOf(rent),
              paid: round2(Number(rent?.total?.payment) || 0)
            }
          ]
        : [];
    })
    .sort((a, b) => a.term - b.term);
  let available = round2(
    months.reduce((sum, m) => sum + m.paid + Math.max(0, -m.own), 0)
  );
  const left = new Map<number, number>();
  for (const m of months) {
    const bill = Math.max(0, m.own);
    const settled = Math.min(bill, available);
    available = round2(available - settled);
    left.set(m.term, round2((left.get(m.term) || 0) + round2(bill - settled)));
  }
  return left;
}

// The portal's status of a month: `paid` when nothing of its bill is left, `partially-paid`
// when less than the whole bill is left, else `unpaid`. `left` is what `owedByMonth` answers
// for the month's term.
export function statusOf(
  rent: Row | null | undefined,
  left: number
): 'paid' | 'partially-paid' | 'unpaid' {
  if (left <= 0.005) return 'paid';
  return left < ownOf(rent) - 0.005 ? 'partially-paid' : 'unpaid';
}
