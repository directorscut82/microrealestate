/* eslint-env node */
// Generated ledgers for L1B-INCOME (refundInIncomeFigures*.test.js): a tenant's rows as the server
// stores them, each carrying in what the row before left, the payments attributed as rentmanager
// attributes them since L1B-OWED (the owed lines of the row AT THE TIME of the save, decremented
// payment by payment). Seeded: a seed is a ledger. Synthetic names and amounts only.
//
// A ledger: 3 to 8 months from June to November 2026 on (into 2027); rent and charges; 0 to 3
// building lines of four types and repairs, some carried in (`forTerm`); credit lines (negative
// building lines) on 0 to 2 months, absorbed by the month's expense lines, equal to them, beyond them,
// beyond the whole bill or alone, a few typed `repair` or with no type; VAT of the contract, on the
// extra charge only, or both; contract and settlement discounts; extra charges; 0 to 2 payments a
// month (whole, part, over, round), named by the server, naming a line beyond its room, or with no
// allocation; the credit arriving before or after the month's payments; 30 % of the ledgers in
// sub-cents; 6 % damaged (a line as text, null or without type; no balance; a grandTotal as text;
// no total).

export const termOf = (y, m) => y * 1000000 + m * 10000 + 100;
export const cents = (v) => Math.round((Number(v) || 0) * 100);
export const r2 = (n) => Math.round(n * 100) / 100;

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TYPES = ['electricity_common', 'water_common', 'cleaning', 'elevator'];

export function plan(seed) {
  const r = rng(seed);
  const pick = (list) => list[Math.floor(r() * list.length)];
  const sub = r() < 0.3;
  const amt = (lo, hi) => {
    const x = lo + r() * (hi - lo);
    return sub ? Math.round(x * 1000) / 1000 + (r() < 0.3 ? 0.0004 : 0) : r2(x);
  };
  const n = 3 + Math.floor(r() * 6);
  const start = 6 + Math.floor(r() * 6);
  const vatMode = pick([
    'none',
    'none',
    'none',
    'contract',
    'extraOnly',
    'both'
  ]);
  const rate = 0.24;
  const contractDiscount = r() < 0.15 ? r2(10 + r() * 30) : 0;
  const rent = amt(150, 500);
  const charge = r() < 0.3 ? amt(5, 30) : 0;
  const months = [];
  for (let i = 0; i < n; i++) {
    const m0 = start + i;
    const y = 2026 + Math.floor((m0 - 1) / 12);
    const m = ((m0 - 1) % 12) + 1;
    const lines = [];
    const k = Math.floor(r() * 4);
    for (let j = 0; j < k; j++) {
      const repair = r() < 0.15;
      lines.push({
        amount: amt(1, 60),
        type: repair ? 'repair' : pick(TYPES),
        description: repair ? 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ' : `ΔΟΚΙΜΗ ${j}`,
        ...(r() < 0.2 && !repair
          ? {
              forTerm:
                termOf(y, m) - 10000 > termOf(y, 1)
                  ? termOf(y, m) - 10000
                  : termOf(y - 1, 12),
              expenseId: `e${j}`,
              propertyId: 'p1'
            }
          : {})
      });
    }
    months.push({
      term: termOf(y, m),
      lines,
      extra:
        vatMode !== 'none' && vatMode !== 'contract'
          ? r() < 0.4
            ? amt(5, 20)
            : 0
          : r() < 0.08
            ? amt(5, 20)
            : 0,
      promo: r() < 0.08 ? r2(5 + r() * 15) : 0,
      credits: [],
      arrival: 'before',
      pays: []
    });
  }
  const nc = r() < 0.25 ? 0 : r() < 0.8 ? 1 : 2;
  for (let c = 0; c < nc; c++) {
    const mo = months[Math.floor(r() * months.length)];
    const exp = mo.lines
      .filter((l) => l.type !== 'repair')
      .reduce((s, l) => s + Number(l.amount), 0);
    const kind = pick([
      'absorbed',
      'absorbed',
      'exact',
      'excess',
      'excess',
      'excess',
      'huge',
      'alone'
    ]);
    let c0;
    if (kind === 'absorbed')
      c0 = exp > 0.02 ? exp * (0.1 + 0.8 * r()) : amt(1, 30);
    else if (kind === 'exact') c0 = exp || amt(1, 30);
    else if (kind === 'excess') c0 = exp + 1 + r() * 80;
    else if (kind === 'huge') c0 = exp + rent + 10 + r() * 100;
    else c0 = amt(5, 60);
    c0 = sub ? Math.round(c0 * 1000) / 1000 : r2(c0);
    const two = r() < 0.2;
    const parts = two ? [r2(c0 / 2), r2(c0 - r2(c0 / 2))] : [c0];
    for (const p of parts)
      mo.credits.push({
        amount: -p,
        type: r() < 0.05 ? 'repair' : r() < 0.1 ? undefined : pick(TYPES),
        description: 'ΔΟΚΙΜΗ ΕΠΙΣΤΡΟΦΗ',
        ...(r() < 0.5
          ? { forTerm: mo.term - 10000, expenseId: 'e0', propertyId: 'p1' }
          : {})
      });
    mo.creditAt = Math.floor(r() * (mo.lines.length + 1));
    mo.arrival = r() < 0.5 ? 'before' : 'after';
  }
  for (const mo of months) {
    const np = r() < 0.15 ? 0 : r() < 0.7 ? 1 : 2;
    for (let p = 0; p < np; p++) {
      mo.pays.push({
        how: pick(['full', 'full', 'part', 'part', 'over', 'round']),
        frac: r(),
        over: 1 + Math.floor(r() * 50),
        alloc: r() < 0.7 ? 'server' : r() < 0.5 ? 'named' : 'legacy',
        named: r()
      });
    }
  }
  const damage =
    r() < 0.06
      ? pick(['text', 'null', 'noBalance', 'gtText', 'noTotal', 'noType'])
      : '';
  // R19's shapes, drawn after every earlier draw: two rows of one term (the excess on the first, on
  // the second, on both); a repair line beside a credit month's excess; a year whose only money is
  // a refund (a month of the next year, nothing paid, a credit and no expense line)
  const dup =
    r() < 0.15
      ? {
          at: Math.floor(r() * n),
          which: pick(['first', 'second', 'both']),
          paid: r() < 0.5
        }
      : null;
  if (dup && dup.which !== 'second' && !months[dup.at].credits.length) {
    months[dup.at].credits.push({
      amount: -50,
      type: 'cleaning',
      description: 'ΔΟΚΙΜΗ ΕΠΙΣΤΡΟΦΗ'
    });
    months[dup.at].creditAt = 0;
  }
  if (r() < 0.3)
    for (const mo of months)
      if (mo.credits.length)
        mo.lines.push({
          amount: sub ? 30.5 : 30,
          type: 'repair',
          description: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ'
        });
  if (r() < 0.08) {
    const y = Math.floor(months[months.length - 1].term / 1000000) + 1;
    months.push({
      term: termOf(y, 6),
      lines: [],
      extra: 0,
      promo: 0,
      credits: [
        {
          amount: -80,
          type: 'electricity_common',
          description: 'ΔΟΚΙΜΗ ΕΠΙΣΤΡΟΦΗ'
        }
      ],
      creditAt: 0,
      arrival: 'before',
      pays: []
    });
  }
  return {
    seed,
    sub,
    vatMode,
    rate,
    contractDiscount,
    rent,
    charge,
    months,
    damage,
    dup
  };
}

// `R`: the rentmanager module (its exported `_computeOwedLines` and `_computeAutoSpreadLines`)
export function generator(R) {
  // the row of one month, with or without its credit lines; `lowered`: the CONTROL, the same
  // money as a lowered expense figure and no credit line
  function rowOf(P, mo, withCredit, balance, lowered = null) {
    const buildingCharges = mo.lines.map((l) => ({ ...l }));
    if (lowered) {
      let c = lowered;
      for (const l of buildingCharges) {
        if (l.type === 'repair' || c <= 0) continue;
        const used = Math.min(c, l.amount);
        l.amount = r2(l.amount - used);
        c = r2(c - used);
      }
    }
    if (withCredit && mo.credits.length)
      buildingCharges.splice(
        mo.creditAt,
        0,
        ...mo.credits.map((c) => ({ ...c }))
      );
    const vats = [];
    if (P.vatMode === 'contract' || P.vatMode === 'both') {
      vats.push({ origin: 'contract', amount: r2(P.rent * P.rate) });
      if (P.charge)
        vats.push({ origin: 'contract', amount: r2(P.charge * P.rate) });
    }
    const debts = mo.extra
      ? [{ amount: mo.extra, origin: 'settlement', description: 'ΔΟΚΙΜΗ' }]
      : [];
    if (mo.extra && P.vatMode !== 'none' && P.vatMode !== 'contract')
      vats.push({ origin: 'settlement', amount: r2(mo.extra * P.rate) });
    const discounts = [];
    if (P.contractDiscount)
      discounts.push({ origin: 'contract', amount: P.contractDiscount });
    if (mo.promo) discounts.push({ origin: 'settlement', amount: mo.promo });
    const sum = (list) => list.reduce((s, x) => s + (Number(x.amount) || 0), 0);
    const own =
      P.rent +
      P.charge +
      sum(buildingCharges) +
      sum(vats) +
      sum(debts) -
      sum(discounts);
    const ownR = P.sub ? own : r2(own);
    return {
      term: mo.term,
      preTaxAmounts: [{ amount: P.rent, description: 'ΔΟΚΙΜΗ ΑΛΦΑ Δ1' }],
      charges: P.charge
        ? [{ amount: P.charge, description: 'ΔΟΚΙΜΗ ΧΡΕΩΣΗ' }]
        : [],
      buildingCharges,
      vats,
      debts,
      discounts,
      payments: [],
      total: {
        preTaxAmount: P.rent,
        charges: P.charge,
        vat: r2(sum(vats)),
        discount: sum(discounts),
        grandTotal: P.sub ? ownR + balance : r2(ownR + balance),
        balance,
        payment: 0
      }
    };
  }

  // the server's attribution of one save; `choice`: the row the landlord saw when he named a
  // line (the same in both orders of events)
  function attribute(row, payments, choice = row) {
    const offered = R._computeOwedLines(choice);
    const running = R._computeOwedLines(row);
    const consume = (entries) => {
      for (const e of entries) {
        let left = Number(e.amount) || 0;
        if (left <= 0) continue;
        for (const line of running) {
          if (left <= 0.005) break;
          if (line.amount <= 0.005) continue;
          if (
            e.lineKey
              ? line.lineKey !== e.lineKey
              : line.category !== e.category
          )
            continue;
          const take = r2(Math.min(left, line.amount));
          line.amount = r2(line.amount - take);
          left = r2(left - take);
          if (e.lineKey) break;
        }
      }
    };
    return payments.map((p) => {
      if (p.alloc === 'legacy')
        return { amount: p.amount, date: p.date, type: 'cash' };
      let allocation;
      if (p.alloc === 'named' && running.length) {
        const line =
          offered[Math.floor(p.named * offered.length)] || running[0];
        allocation = [
          {
            category: line.category,
            lineKey: line.lineKey,
            amount: r2(Math.min(p.amount, line.amount + 5))
          }
        ];
        consume(allocation);
        const short = r2(p.amount - allocation[0].amount);
        if (short > 0.005) {
          const up = R._computeAutoSpreadLines(short, running);
          consume(up);
          for (const u of up) {
            const ex = allocation.find((a) => a.lineKey === u.lineKey);
            if (ex) ex.amount = r2(ex.amount + u.amount);
            else allocation.push(u);
          }
        }
      } else {
        allocation = R._computeAutoSpreadLines(p.amount, running);
        consume(allocation);
      }
      return { amount: p.amount, date: p.date, type: 'cash', allocation };
    });
  }

  // arrival: 'plan' (as planned), 'before' or 'after' (every credit month); control: the
  // expense figure lowered instead of a credit line
  function ledgerOf(P, { arrival = 'plan', control = false } = {}) {
    let balance = 0;
    const rows = [];
    for (const mo of P.months) {
      const has = mo.credits.length > 0;
      const when = arrival === 'plan' ? mo.arrival : arrival;
      const csum = -mo.credits.reduce((s, c) => s + c.amount, 0);
      const final = () =>
        rowOf(P, mo, has && !control, balance, has && control ? csum : null);
      const early =
        has && when === 'after' ? rowOf(P, mo, false, balance) : final();
      // the payments' amounts come from the month WITHOUT its credit: both orders pay the same
      const due0 = Number(rowOf(P, mo, false, balance).total.grandTotal);
      const pays = mo.pays.map((p, i) => {
        let amount;
        if (p.how === 'full') amount = due0 / (mo.pays.length || 1);
        else if (p.how === 'part') amount = due0 * (0.1 + 0.6 * p.frac);
        else if (p.how === 'over')
          amount = due0 / (mo.pays.length || 1) + p.over;
        else amount = 100 * (1 + Math.floor(p.frac * 3));
        amount = Math.max(0.01, r2(amount));
        const mm = String(Math.floor(mo.term / 10000) % 100).padStart(2, '0');
        return {
          ...p,
          amount,
          date: `1${i}/${mm}/${Math.floor(mo.term / 1000000)}`
        };
      });
      // the money is saved on `early`; a credit arriving after it is a recompute that keeps it
      const stored = attribute(early, pays, rowOf(P, mo, false, balance));
      const row = final();
      row.payments = stored;
      row.total.payment = r2(stored.reduce((s, p) => s + p.amount, 0));
      rows.push(row);
      if (P.dup && P.months[P.dup.at] === mo) {
        // a second row of the same term: rent 100 and a line of 20, its own credit of 50 or none
        const P2 = {
          ...P,
          rent: 100,
          charge: 0,
          contractDiscount: 0,
          vatMode: 'none'
        };
        const mo2 = {
          term: mo.term,
          lines: [{ amount: 20, type: 'cleaning', description: 'ΔΟΚΙΜΗ 2' }],
          extra: 0,
          promo: 0,
          credits:
            P.dup.which !== 'first'
              ? [
                  {
                    amount: -50,
                    type: 'cleaning',
                    description: 'ΔΟΚΙΜΗ ΕΠΙΣΤΡΟΦΗ 2'
                  }
                ]
              : [],
          creditAt: 1
        };
        const row2 = rowOf(
          P2,
          mo2,
          !control,
          0,
          control && mo2.credits.length ? 50 : null
        );
        const mm = String(Math.floor(mo.term / 10000) % 100).padStart(2, '0');
        if (P.dup.paid) {
          row2.payments = attribute(row2, [
            {
              alloc: 'server',
              amount: 50,
              date: `20/${mm}/${Math.floor(mo.term / 1000000)}`
            }
          ]);
          row2.total.payment = 50;
        }
        rows.push(row2);
      }
      balance = P.sub
        ? Number(row.total.grandTotal) - row.total.payment
        : r2(Number(row.total.grandTotal) - row.total.payment);
    }
    if (P.damage) {
      const row = rows[Math.floor(rows.length / 2)];
      const line =
        row.buildingCharges.find((l) => Number(l.amount) < 0) ||
        row.buildingCharges[0];
      if (P.damage === 'text' && line) line.amount = String(line.amount);
      if (P.damage === 'null' && line) line.amount = null;
      if (P.damage === 'noType' && line) delete line.type;
      if (P.damage === 'noBalance') delete row.total.balance;
      if (P.damage === 'gtText')
        row.total.grandTotal = String(row.total.grandTotal);
      if (P.damage === 'noTotal') row.total = null;
    }
    return rows;
  }
  return { rowOf, attribute, ledgerOf };
}

// a ledger holds a credit line when one of its building lines is below 0 (at cents)
export const hasCredit = (rows) =>
  rows.some((r) => (r.buildingCharges || []).some((l) => cents(l?.amount) < 0));
