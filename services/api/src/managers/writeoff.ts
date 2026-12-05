import { payTerm } from './contract.js';
import type { Contract, Rent } from './contract.js';

// The origin of the discount line a write-off at termination is. Every reader of a month's
// settlement discounts reads it the same way (`origin === 'settlement' || 'writeoff'`);
// the payment save carries it over and never builds, replaces or removes one.
export const WRITE_OFF_ORIGIN = 'writeoff';
// The Greek the termination window used to write: the value of «Written off on lease
// termination» in webapps/landlord/locales/el/common.json, character for character
// (a test compares the two).
export const WRITE_OFF_DESCRIPTION =
  'Λογιστική διαγραφή οφειλής κατά τον τερματισμό μίσθωσης';

const round2 = (n: number): number => Math.round((Number(n) || 0) * 100) / 100;
const yearMonth = (term: unknown): number =>
  Math.floor(Number(term || 0) / 10000);

// A stored amount is a figure when it is a finite number, or text holding one.
const figure = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
};

/**
 * What the months that have come leave unpaid, read as ONE account: the total, gross.
 *
 * `rents` is the ledger as the termination leaves it (every month in it stays), `nowTerm`
 * the organisation's current month. Each month's own bill is its total without what it
 * carried in; every euro paid on ANY of the months — and every month whose own bill is
 * negative, which is money in the tenant's favour — settles the oldest unpaid bill first,
 * whether or not the month it was paid on has come. Only THEN are the months up to
 * `nowTerm` taken from that result. It is the arithmetic of the termination window's
 * figures (webapps/landlord/src/utils/leaseArrears.js `settle` / `unpaidAtTermination`),
 * ported: a test runs both on the same ledgers.
 */
export function writeOffsAtTermination(
  rents: Rent[] | undefined,
  nowTerm: number
): number {
  const months = [...(rents || [])]
    .filter((rent) => rent && Number.isFinite(Number(rent.term)))
    .sort((a, b) => Number(a.term) - Number(b.term))
    .map((rent) => {
      // a row whose total holds no figure says nothing about its bill
      const total = figure(rent.total?.grandTotal);
      return {
        term: Number(rent.term),
        own:
          total === null
            ? 0
            : round2(total - (Number(rent.total?.balance) || 0)),
        paid: round2(Number(rent.total?.payment) || 0)
      };
    });
  let available = round2(
    months.reduce((sum, m) => sum + m.paid + Math.max(0, -m.own), 0)
  );
  let unpaid = 0;
  for (const m of months) {
    const bill = Math.max(0, m.own);
    const settled = Math.min(bill, available);
    available = round2(available - settled);
    const left = round2(bill - settled);
    if (yearMonth(m.term) <= yearMonth(nowTerm) && left > 0.005) {
      unpaid = round2(unpaid + left);
    }
  }
  return unpaid;
}

// The VAT rate as businesslogic/tasks/4_vats.ts reads it.
function vatRateOf(contract: Contract): number {
  if (!contract.vatRate) return 0;
  let rate = Number(contract.vatRate) || 0;
  if (!Number.isFinite(rate)) rate = 0;
  if (rate > 1) rate = rate / 100;
  if (rate < 0) rate = 0;
  if (rate > 1) rate = 1;
  return rate;
}

// What a write-off line of NET amount `net` takes off a month once the engine has added its
// VAT line (4_vats.ts: `Math.round(amount * rate * -1 * 100) / 100`): the gross amount.
const grossOf = (net: number, rate: number): number =>
  round2(net - Math.round(net * rate * -1 * 100) / 100);

// The net amounts of the lines that write `gross` off a month. A write-off is stored net of
// VAT, as a settlement discount is, and ONE line is enough whenever a net amount in cents
// reaches the gross one. On a VAT lease some gross amounts fall between two of them (net
// 80,64 takes 99,99 off, net 80,65 takes 100,01): the line stays under it and a second
// line of a cent or two takes the rest, so the month ends owing exactly nothing.
function linesFor(gross: number, rate: number): number[] {
  const lines: number[] = [];
  let rest = gross;
  for (let i = 0; i < 3 && rest >= 0.005; i++) {
    let net = round2(rest / (1 + rate));
    while (net > 0 && grossOf(net, rate) > rest + 1e-9)
      net = round2(net - 0.01);
    while (grossOf(round2(net + 0.01), rate) <= rest + 1e-9) {
      net = round2(net + 0.01);
    }
    if (net <= 0) break;
    lines.push(net);
    rest = round2(rest - grossOf(net, rate));
  }
  return lines;
}

/**
 * Write off, in `contract` (the terminated ledger, in memory), what the months that have
 * come leave unpaid: oldest month first, each month for what it still shows unpaid (its
 * total, carried-in balance included, minus its payments), until the total of
 * `writeOffsAtTermination` is written. Nothing is saved here.
 *
 * Each write-off is ONE discount line of origin `writeoff` on the month, added to what the
 * month already holds (its stored settlement discounts, extra charges, payments and note,
 * replayed as they are) and applied through `payTerm`, so the months after it follow the
 * balance it leaves. A month that already holds a write-off gets another line, never a
 * merge. Months after `nowTerm` are never written off. A second run on the ledger it left
 * finds nothing unpaid and writes nothing.
 *
 * Answers how many months were written off and the total, gross.
 */
export function applyWriteOffs(
  contract: Contract,
  nowTerm: number
): { months: number; amount: number } {
  const rate = vatRateOf(contract);
  let remaining = writeOffsAtTermination(contract.rents, nowTerm);
  let months = 0;
  let amount = 0;
  const terms = (contract.rents || [])
    .map((rent) => Number(rent.term))
    .filter((term) => Number.isFinite(term))
    .sort((a, b) => a - b);
  for (const term of terms) {
    if (remaining < 0.005 || yearMonth(term) > yearMonth(nowTerm)) break;
    // read again: writing a month off moves what the months after it carry in
    const rent = contract.rents.find((r) => Number(r.term) === term);
    if (!rent?.total) continue;
    const unpaid = round2(
      (figure(rent.total.grandTotal) ?? 0) - (Number(rent.total.payment) || 0)
    );
    if (!(unpaid > 0.005)) continue;
    const lines = linesFor(Math.min(remaining, unpaid), rate);
    if (!lines.length) continue;
    payTerm(contract, term, {
      payments: rent.payments,
      debts: rent.debts,
      discounts: [
        ...(rent.discounts || []).filter(
          (d) => d.origin === 'settlement' || d.origin === WRITE_OFF_ORIGIN
        ),
        ...lines.map((net) => ({
          origin: WRITE_OFF_ORIGIN,
          description: WRITE_OFF_DESCRIPTION,
          amount: net
        }))
      ],
      description: rent.description
    });
    const written = round2(
      lines.reduce((sum, net) => sum + grossOf(net, rate), 0)
    );
    remaining = round2(remaining - written);
    amount = round2(amount + written);
    months++;
  }
  return { months, amount };
}
