/* eslint-env node */
// THE TESTS' TWIN (R19): the reviewer's reference transform of a ledger into its twin, written
// from the ruling's words (R18) by another hand: /tmp/l1bincome-review/twin-independent.js of
// 31/12/2026, copied unchanged below this header except for the lines of R20 and R23 marked below. The
// oracle reads the product on a ledger against
// the product on THIS twin; incomeparts.ts `_twinOf` is tested against it.
// R18 reference transform. Integer cents are the model; zero entries retain their ordinal.
const c = (v) => Math.round((Number(v) || 0) * 100);
const amount = (v) => c(v?.amount);
const asKey = (l, i) => l?.propertyId && l?.expenseId && Number.isInteger(l?.forTerm)
  ? ['building', l.propertyId, l.expenseId, String(l.forTerm).padStart(10, '0').slice(-8, -4)].join(':')
  : `building:${i}`;
// the lead's R23: the term as the main branch's figure() reads it, a whole YYYYMMDDHH naming a real day (hour 00 to 23), or null
const termDigits = (term) => { const n = typeof term === 'number' ? term : typeof term === 'string' && term.trim() !== '' ? Number(term) : NaN; if (!Number.isInteger(n) || n < 1e9 || n >= 1e10) return null; const s = String(n); const y = +s.slice(0, 4), m = +s.slice(4, 6), d = +s.slice(6, 8), h = +s.slice(8, 10); return m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate() && h <= 23 ? s : null; };
// the lead's R23 (the reviewer's sliced String(term)): the date from those digits, DD/MM/YYYY
const canonicalDate = (term) => { const t = termDigits(term); return `${t.slice(6, 8)}/${t.slice(4, 6)}/${t.slice(0, 4)}`; };
export function makeTwin(rents) {
  const excesses = [];
  const rows = rents.map((row, i) => {
    excesses[i] = 0;
    const isExpense = (line) => line && line.type !== 'repair';
    const store = row?.buildingCharges || [];
    const credit = store.reduce((n, line) => isExpense(line) && amount(line) < 0 ? n - amount(line) : n, 0);
    if (!credit) return row;
    // this rule is the lead's R20, added to the reviewer's function: no figure in grandTotal, its own twin
    { const g = row?.total?.grandTotal; const n = typeof g === 'string' && g.trim() !== '' ? Number(g) : g; if (typeof n !== 'number' || !Number.isFinite(n)) return row; }
    // the lead's R23: a term the main branch cannot read as a real day, its own twin
    if (termDigits(row.term) === null) return row;
    let remaining = credit;
    const lines = store.map((line) => {
      if (!isExpense(line)) return line;
      const cents = amount(line);
      if (cents <= 0) return { ...line, amount: 0 };
      const deduction = Math.min(remaining, cents);
      remaining -= deduction;
      return { ...line, amount: (cents - deduction) / 100 };
    });
    const adjusted = { ...row, buildingCharges: lines };
    if (!remaining) return adjusted;
    const named = [
      ...(row.preTaxAmounts || []).map((v,i) => ['rent', `preTax:${i}`, amount(v)]),
      ...(row.charges || []).map((v,i) => ['propertyCharge', `charges:${i}`, amount(v)]),
      ...lines.map((v,i) => [v?.type === 'repair' ? 'repair' : 'buildingCharge', asKey(v,i), amount(v)]),
      ['vat', 'vat', c(row.total?.vat) || (row.vats || []).reduce((n,v) => n+amount(v),0)],
      ['extracharge', 'extracharge', (row.debts || []).reduce((n,v) => n+amount(v),0)],
    ];
    let free = remaining;
    const allocation = [];
    for (const [category, lineKey, room] of named) {
      const take = Math.min(free, Math.max(0, room));
      free -= take;
      if (take) allocation.push({ category, lineKey, amount: take / 100 });
    }
    excesses[i] = remaining;
    return { ...adjusted, total: { ...row.total, grandTotal: (c(row.total?.grandTotal) + remaining) / 100, payment: (c(row.total?.payment) + remaining) / 100 }, payments: [{ amount: remaining / 100, date: canonicalDate(row.term), allocation }, ...(row.payments || [])] };
  });
  return { rows, excesses };
}
