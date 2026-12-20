/* eslint-env node, jest */
/**
 * Order CC — the common charges (κοινόχρηστα) a tenant pays are not the owner's income.
 *
 * Part 1: the pure function `incomeParts` (managers/incomeparts.ts): which part of what a tenant
 * paid, and of what a tenant still owes, is income and which part passes through. Rent 500 and
 * one κοινόχρηστο line of 60 a month unless a case says otherwise.
 *
 * The rule under test: inside a bill a payment pays the rent, then the expenses charged with the
 * rent, then the building charges, then VAT, then the extra charge; money that names a line
 * (a stored allocation) is honoured first; money that names none settles the OLDEST unpaid bill
 * first. It reconciles with `owedByMonth` (per month) and with the money recorded (per row).
 */
import { jest } from '@jest/globals';
import i18n from 'i18n';
import { incomeParts } from '../managers/incomeparts.js';
import { owedByMonth } from '../managers/owedbymonth.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const termOf = (y, m) => y * 1000000 + m * 10000 + 100;
const cents = (n) => Math.round(n * 100) / 100;
const alloc = (...pairs) =>
  pairs.map(([category, amount]) => ({ category, amount }));
const pay = (amount, allocation) => ({
  amount,
  date: '05/12/2026',
  type: 'transfer',
  ...(allocation ? { allocation } : {})
});

// A tenant's ledger as the engine stores it: each month carries in what the month before left
// (`balance`), `grandTotal` is the month's own bill plus that carry, `payment` the money recorded.
function ledgerOf(months, { year = 2026 } = {}) {
  let balance = 0;
  return months.map(
    ({
      y = year,
      m,
      rent = 500,
      charges = 0,
      building = [60],
      vat = 0,
      extra = 0,
      discount = 0,
      pays = [],
      noPayments = false
    }) => {
      const paid = cents(pays.reduce((s, p) => s + p.amount, 0));
      const buildingTotal = building.reduce((s, a) => s + a, 0);
      const bill = cents(
        rent + charges + buildingTotal + vat + extra - discount
      );
      const row = {
        term: termOf(y, m),
        preTaxAmounts: rent ? [{ amount: rent }] : [],
        charges: charges ? [{ amount: charges }] : [],
        buildingCharges: building.map((amount, i) => ({
          amount,
          type: i % 2 ? 'cleaning' : 'insurance',
          description: `ΔΟΚΙΜΗ ${i}`
        })),
        vats: vat ? [{ amount: vat }] : [],
        debts: extra ? [{ amount: extra }] : [],
        payments: noPayments ? [] : pays,
        total: {
          grandTotal: cents(bill + balance),
          balance,
          vat,
          payment: paid
        }
      };
      balance = cents(bill + balance - paid);
      return row;
    }
  );
}

const NOW = termOf(2026, 12);
const parts = (rents, now = NOW) => incomeParts(rents, now);
const owedSum = (rents, now = NOW) =>
  cents([...owedByMonth(rents, now).values()].reduce((s, v) => s + v, 0));

describe('inside a bill a payment pays the rent first, the building charges after', () => {
  const one = (pays) => ledgerOf([{ m: 12, pays }]); // bill 560

  it('530 on a bill of 500 + 60: 30 of it paid κοινόχρηστα, 30 of them still owed', () => {
    const [r] = parts(one([pay(530)]));
    expect(r.cashPassThrough).toBe(30);
    expect(r.payments).toEqual([30]);
    expect(r.billedPassThrough).toBe(60);
    expect(r.owedPassThrough).toBe(30);
  });

  it('500 (exactly the rent) pays no κοινόχρηστα at all', () => {
    const [r] = parts(one([pay(500)]));
    expect(r.cashPassThrough).toBe(0);
    expect(r.owedPassThrough).toBe(60);
  });

  it('the whole bill pays them all', () => {
    const [r] = parts(one([pay(560)]));
    expect(r.cashPassThrough).toBe(60);
    expect(r.owedPassThrough).toBe(0);
  });

  it('two payments fill the bill in the same order: 500 then 30', () => {
    const [r] = parts(one([pay(500), pay(30)]));
    expect(r.payments).toEqual([0, 30]);
    expect(r.owedPassThrough).toBe(30);
  });

  it('expenses charged with the rent are paid before the building charges', () => {
    // bill: rent 500 + charge on rent 40 + κοινόχρηστα 60 = 600; 530 pays 500 + 30 of the charge
    const [r] = parts(ledgerOf([{ m: 12, charges: 40, pays: [pay(530)] }]));
    expect(r.cashPassThrough).toBe(0);
    expect(r.owedPassThrough).toBe(60);
    const [r2] = parts(ledgerOf([{ m: 12, charges: 40, pays: [pay(560)] }]));
    expect(r2.cashPassThrough).toBe(20);
    expect(r2.owedPassThrough).toBe(40);
  });

  it('VAT and the extra charge come after the building charges', () => {
    // bill: 500 + 60 + VAT 20 + extra 10: 580 pays the rent and the κοινόχρηστα, 10 of the VAT
    const [r] = parts(
      ledgerOf([{ m: 12, vat: 20, extra: 10, pays: [pay(570)] }])
    );
    expect(r.cashPassThrough).toBe(60);
    expect(r.owedPassThrough).toBe(0);
  });

  it('with no building charge at all nothing is pass-through', () => {
    const rents = ledgerOf([
      { m: 11, building: [], pays: [pay(300)] },
      { m: 12, building: [], pays: [pay(900)] }
    ]);
    for (const r of parts(rents)) {
      expect(r.cashPassThrough).toBe(0);
      expect(r.billedPassThrough).toBe(0);
      expect(r.owedPassThrough).toBe(0);
    }
  });

  it('a month that bills only κοινόχρηστα: all of its money is pass-through', () => {
    const rents = ledgerOf([
      { m: 12, rent: 0, building: [80], pays: [pay(50)] }
    ]);
    const [r] = parts(rents);
    expect(r.cashPassThrough).toBe(50);
    expect(r.owedPassThrough).toBe(30);
  });

  it('the repair shares are pass-through too, in their stored order', () => {
    const rents = ledgerOf([{ m: 12, building: [60, 40], pays: [pay(560)] }]);
    rents[0].buildingCharges[1].type = 'repair';
    const [r] = parts(rents);
    expect(r.billedPassThrough).toBe(100);
    expect(r.cashPassThrough).toBe(60);
    expect(r.owedPassThrough).toBe(40);
  });
});

describe('money that names a line pays that line first', () => {
  it('a stored allocation on the κοινόχρηστα is honoured although the rent is unpaid', () => {
    const [r] = parts(
      ledgerOf([
        {
          m: 12,
          pays: [pay(100, alloc(['buildingCharge', 60], ['rent', 40]))]
        }
      ])
    );
    expect(r.cashPassThrough).toBe(60);
    expect(r.owedPassThrough).toBe(0);
  });

  it('a payment of 6,5 named for the κοινόχρηστα beside one of 340 for the rent', () => {
    const [r] = parts(
      ledgerOf([
        {
          m: 12,
          rent: 340,
          building: [85],
          pays: [
            pay(340, alloc(['rent', 340])),
            pay(6.5, alloc(['buildingCharge', 6.5]))
          ]
        }
      ])
    );
    expect(r.payments).toEqual([0, 6.5]);
    expect(r.cashPassThrough).toBe(6.5);
    expect(r.owedPassThrough).toBe(78.5);
  });

  it('a stored allocation that names the rent leaves the rest of the payment to the order', () => {
    // 560 paid, only 100 of it named (rent): the other 460 pays the rest of the rent, then 60
    const [r] = parts(
      ledgerOf([{ m: 12, pays: [pay(560, alloc(['rent', 100]))] }])
    );
    expect(r.cashPassThrough).toBe(60);
    expect(r.owedPassThrough).toBe(0);
  });

  it('a named amount beyond the line it names does not pay more than the line owes', () => {
    const [r] = parts(
      ledgerOf([{ m: 12, pays: [pay(560, alloc(['buildingCharge', 560]))] }])
    );
    // 60 on the κοινόχρηστα; the other 500 find no room named for them and pay the rent
    expect(r.cashPassThrough).toBe(60);
    expect(r.owedPassThrough).toBe(0);
  });

  it('a stored allocation can name the κοινόχρηστα of a carried share (a line key of its own)', () => {
    const rents = ledgerOf([
      { m: 12, pays: [pay(60, alloc(['buildingCharge', 60]))] }
    ]);
    Object.assign(rents[0].buildingCharges[0], {
      forTerm: termOf(2026, 11),
      expenseId: 'e1',
      propertyId: 'p1'
    });
    rents[0].payments[0].allocation[0].lineKey = 'building:p1:e1:2611';
    const [r] = parts(rents);
    expect(r.cashPassThrough).toBe(60);
  });

  it('the legacy aggregate «expenses» pays the charges on the rent, then the building charges', () => {
    const rents = ledgerOf([
      { m: 12, charges: 40, pays: [pay(80, alloc(['expenses', 80]))] }
    ]);
    const [r] = parts(rents);
    expect(r.cashPassThrough).toBe(40); // 40 on the charges on the rent, 40 on κοινόχρηστα
    expect(r.owedPassThrough).toBe(20);
  });

  it('the legacy «repairs» pays the repair lines, and is pass-through', () => {
    const rents = ledgerOf([
      { m: 12, pays: [pay(30, alloc(['repairs', 30]))] }
    ]);
    rents[0].buildingCharges[0].type = 'repair';
    const [r] = parts(rents);
    expect(r.cashPassThrough).toBe(30);
  });
});

describe('money that names no line settles the oldest bill first', () => {
  const two = (pays) =>
    ledgerOf([
      { m: 11 }, // 560, nothing paid on it
      { m: 12, pays }
    ]);

  it('500 recorded on December pays November’s rent: no κοινόχρηστα are paid', () => {
    const [nov, dec] = parts(two([pay(500)]));
    expect(nov.cashPassThrough + dec.cashPassThrough).toBe(0);
    expect(nov.owedPassThrough).toBe(60);
    expect(dec.owedPassThrough).toBe(60);
  });

  it('560 recorded on December pays November whole; the 60 of κοινόχρηστα is cash of December', () => {
    const [nov, dec] = parts(two([pay(560)]));
    expect(dec.cashPassThrough).toBe(60);
    expect(nov.owedPassThrough).toBe(0);
    expect(dec.owedPassThrough).toBe(60); // December's own are still owed, not November's
  });

  it('a previousBalance entry pays the carried debt oldest first, rent before κοινόχρηστα', () => {
    const [nov, dec] = parts(two([pay(560, alloc(['previousBalance', 560]))]));
    expect(dec.cashPassThrough).toBe(60);
    expect(nov.owedPassThrough).toBe(0);
    expect(dec.owedPassThrough).toBe(60);
  });

  it('a payment that overpays: the surplus pays nothing and stays income', () => {
    const [r] = parts(ledgerOf([{ m: 12, pays: [pay(700)] }]));
    expect(r.cashPassThrough).toBe(60);
    expect(r.owedPassThrough).toBe(0);
  });

  it('a credit month (a negative own bill) is money in the tenant’s favour', () => {
    // November's own bill is −100 (a discount larger than the bill): December owes 560 less 100
    const rents = ledgerOf([
      { m: 11, rent: 0, building: [], discount: 100 },
      { m: 12 }
    ]);
    const [, dec] = parts(rents);
    expect(dec.owedPassThrough).toBe(60);
    expect(owedSum(rents)).toBe(460);
    expect(dec.owedPassThrough).toBeLessThanOrEqual(460);
  });

  it('money recorded on a month that has not come pays only the months to come', () => {
    // today is December: a payment of 560 recorded on January 2027 pays January's bill whole and
    // leaves December's debt as it was
    const rents = [
      ...ledgerOf([{ m: 12 }]),
      ...ledgerOf([{ m: 1, pays: [pay(560)] }], { year: 2027 })
    ];
    const [dec, jan] = parts(rents);
    expect(dec.owedPassThrough).toBe(60);
    expect(jan.cashPassThrough).toBe(60);
    expect(jan.owedPassThrough).toBe(0);
  });

  it('only a month that has come has a debt', () => {
    const rents = [
      ...ledgerOf([{ m: 12 }]),
      ...ledgerOf([{ m: 1 }], { year: 2027 })
    ];
    const [dec, jan] = parts(rents);
    expect(dec.owedPassThrough).toBe(60);
    expect(jan.owedPassThrough).toBe(0);
    expect(jan.billedPassThrough).toBe(60);
  });
});

describe('it holds on rows that are not what the engine writes', () => {
  it('rows without payments, without a term, nulls: zeros, aligned with the input', () => {
    const out = incomeParts(
      [null, undefined, {}, { term: 'x' }, { term: 2026120100 }],
      NOW
    );
    expect(out).toHaveLength(5);
    for (const r of out) {
      expect(r.cashPassThrough).toBe(0);
      expect(r.owedPassThrough).toBe(0);
    }
    expect(incomeParts(null, NOW)).toEqual([]);
  });

  it('a total.payment its payments list does not explain is money that names no line', () => {
    const rents = ledgerOf([{ m: 12, pays: [pay(560)], noPayments: true }]);
    const [r] = parts(rents);
    expect(r.cashPassThrough).toBe(60);
    expect(r.payments).toEqual([]);
  });

  it('text amounts are figures, as everywhere else in the ledger', () => {
    const rents = ledgerOf([{ m: 12, pays: [pay(530)] }]);
    rents[0].buildingCharges[0].amount = '60';
    rents[0].payments[0].amount = '530';
    rents[0].total.payment = '530';
    const [r] = parts(rents);
    expect(r.cashPassThrough).toBe(30);
  });

  it('the rows may come in any order', () => {
    const rents = ledgerOf([{ m: 11 }, { m: 12, pays: [pay(560)] }]);
    const a = parts(rents);
    const b = parts([...rents].reverse());
    expect(b[0]).toEqual(a[1]);
    expect(b[1]).toEqual(a[0]);
  });
});

// ── the function of commit 800840ad, kept as the reference: with no credit anywhere nothing moves ──
const referenceIncomeParts = (() => {
  const NAMING = new Set([
    'rent',
    'propertyCharge',
    'expenses',
    'buildingCharge',
    'repair',
    'repairs',
    'vat',
    'extracharge'
  ]);
  const cents = (value) => Math.round((Number(value) || 0) * 100);
  const figure = (value) => {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string' && value.trim() !== '') {
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  };
  const ownOf = (rent) => {
    const total = figure(rent.total?.grandTotal);
    return total === null
      ? 0
      : Math.round((total - (Number(rent.total?.balance) || 0)) * 100) / 100;
  };
  const sumOfAmounts = (list, onlyPositive = true) =>
    Array.isArray(list)
      ? list.reduce((s, x) => {
          const c = cents(x?.amount);
          return s + (onlyPositive ? Math.max(0, c) : c);
        }, 0)
      : 0;
  const lineKeyOf = (line, index) =>
    Number.isInteger(line?.forTerm) && line?.expenseId && line?.propertyId
      ? `building:${line.propertyId}:${line.expenseId}:${String(Math.floor(line.forTerm / 10000) % 10000).padStart(4, '0')}`
      : `building:${index}`;
  function prepare(rent, index, term) {
    const own = Math.round(ownOf(rent) * 100);
    const bill = Math.max(0, own);
    const stored = Array.isArray(rent.buildingCharges)
      ? rent.buildingCharges
      : [];
    let budget = bill;
    const lines = [];
    stored.forEach((line, i) => {
      const amount = Math.min(Math.max(0, cents(line?.amount)), budget);
      if (amount <= 0) return;
      budget -= amount;
      lines.push({
        key: lineKeyOf(line, i),
        repair: line?.type === 'repair',
        amount,
        room: amount,
        building: true
      });
    });
    const building = bill - budget;
    const vatTotal = Number(rent.total?.vat);
    const vat = Math.max(
      0,
      vatTotal ? cents(vatTotal) : sumOfAmounts(rent.vats, false)
    );
    const extra = Math.max(0, sumOfAmounts(rent.debts, false));
    const other = Math.min(bill - building, vat + extra);
    const income = bill - building - other;
    let carried = Math.max(0, -cents(rent.total?.balance));
    carried -= Math.min(carried, income);
    let dueBuilding = 0;
    for (const line of lines) {
      const taken = Math.min(carried, line.amount);
      carried -= taken;
      dueBuilding += line.amount - taken;
    }
    const paid = cents(rent.total?.payment);
    const payments = Array.isArray(rent.payments) ? rent.payments : [];
    const units = payments.map((p, i) => ({
      paymentIndex: i,
      amount: Math.max(0, cents(p?.amount)),
      entries: (Array.isArray(p?.allocation) ? p.allocation : [])
        .map((a) => ({
          category: String(a?.category || ''),
          lineKey: String(a?.lineKey ?? ''),
          amount: cents(a?.amount)
        }))
        .filter((e) => NAMING.has(e.category) && e.amount > 0),
      placed: 0,
      onBuilding: 0
    }));
    const explained = payments.reduce((s, p) => s + cents(p?.amount), 0);
    if (paid > explained) {
      units.push({
        paymentIndex: null,
        amount: paid - explained,
        entries: [],
        placed: 0,
        onBuilding: 0
      });
    }
    const row = {
      index,
      term,
      bill,
      paid,
      credit: Math.max(0, -own),
      dueBuilding,
      income: { room: income, building: false },
      other: { room: other, building: false },
      chargeRoom: Math.min(income, sumOfAmounts(rent.charges)),
      lines,
      units
    };
    placeNamedMoney(row);
    return row;
  }
  function payLines(row, want, matches) {
    let placed = 0;
    for (const line of row.lines) {
      if (placed >= want) break;
      if (!matches(line)) continue;
      const take = Math.min(want - placed, line.room);
      line.room -= take;
      placed += take;
    }
    return placed;
  }
  function placeNamedMoney(row) {
    for (const unit of row.units) {
      for (const entry of unit.entries) {
        const want = Math.min(entry.amount, unit.amount - unit.placed);
        if (want <= 0) break;
        let onBuilding = 0;
        let placed = 0;
        const byKey = (l) => l.key === entry.lineKey;
        switch (entry.category) {
          case 'rent':
          case 'propertyCharge':
            placed = Math.min(want, row.income.room);
            row.income.room -= placed;
            row.chargeRoom =
              entry.category === 'propertyCharge'
                ? Math.max(0, row.chargeRoom - placed)
                : Math.min(row.chargeRoom, row.income.room);
            break;
          case 'vat':
          case 'extracharge':
            placed = Math.min(want, row.other.room);
            row.other.room -= placed;
            break;
          case 'expenses': {
            const onCharges = Math.min(want, row.chargeRoom, row.income.room);
            row.chargeRoom -= onCharges;
            row.income.room -= onCharges;
            onBuilding = payLines(row, want - onCharges, (l) => !l.repair);
            placed = onCharges + onBuilding;
            break;
          }
          case 'repairs':
            onBuilding = placed = payLines(row, want, (l) => l.repair);
            break;
          default:
            onBuilding = placed = entry.lineKey
              ? payLines(row, want, byKey)
              : payLines(
                  row,
                  want,
                  (l) => (entry.category === 'repair') === l.repair
                );
        }
        unit.placed += placed;
        unit.onBuilding += onBuilding;
      }
    }
  }
  function pour(rows) {
    const lanes = [];
    const money = [];
    for (const row of rows) {
      lanes.push(row.income, ...row.lines, row.other);
      if (row.credit > 0) money.push(row.credit);
      for (const unit of row.units) money.push(unit);
    }
    let at = 0;
    for (const piece of money) {
      let left =
        typeof piece === 'number' ? piece : piece.amount - piece.placed;
      while (left > 0 && at < lanes.length) {
        const lane = lanes[at];
        if (lane.room <= 0) {
          at++;
          continue;
        }
        const take = Math.min(left, lane.room);
        lane.room -= take;
        left -= take;
        if (typeof piece !== 'number' && lane.building)
          piece.onBuilding += take;
      }
    }
  }
  function incomeParts(rents, nowTerm = Number.POSITIVE_INFINITY) {
    const list = rents || [];
    const out = list.map((rent) => ({
      term: figure(rent?.term),
      cashPassThrough: 0,
      payments: (Array.isArray(rent?.payments) ? rent.payments : []).map(
        () => 0
      ),
      billedPassThrough: 0,
      duePassThrough: 0,
      leftPassThrough: 0,
      owedPassThrough: 0
    }));
    const prepared = [];
    list.forEach((rent, index) => {
      const term = figure(rent?.term);
      if (rent && term !== null) prepared.push(prepare(rent, index, term));
    });
    prepared.sort((a, b) => a.term - b.term); // stable: rows of one term keep their order
    const come = prepared.filter((r) => r.term <= Number(nowTerm));
    const ahead = prepared.filter((r) => !(r.term <= Number(nowTerm)));
    pour(come);
    pour(ahead);
    const leftOf = (row) => row.lines.reduce((s, l) => s + l.room, 0);
    for (const row of prepared) {
      const o = out[row.index];
      o.billedPassThrough = row.lines.reduce((s, l) => s + l.amount, 0) / 100;
      o.duePassThrough = row.dueBuilding / 100;
      o.leftPassThrough = leftOf(row) / 100;
      let cash = 0;
      for (const unit of row.units) {
        cash += unit.onBuilding;
        if (unit.paymentIndex !== null) {
          o.payments[unit.paymentIndex] = unit.onBuilding / 100;
        }
      }
      o.cashPassThrough = cash / 100;
    }
    let available = come.reduce((s, r) => s + r.paid + r.credit, 0);
    let owed = 0;
    let left = 0;
    let counted = 0;
    for (const row of come) {
      const settled = Math.min(row.bill, available);
      available -= settled;
      owed += row.bill - settled;
      left += leftOf(row);
      const total = Math.min(left, owed);
      out[row.index].owedPassThrough = (total - counted) / 100;
      counted = total;
    }
    return out;
  }

  return incomeParts;
})();

// ── the random test: thousands of ledgers ──────────────────────────────────────────────
// A small seeded generator, so a failure is a ledger that can be reproduced.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomLedger(rand, { building: withBuilding } = {}) {
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const n = 1 + Math.floor(rand() * 7);
  const first = 1 + Math.floor(rand() * 5);
  const hasBuilding = withBuilding ?? rand() < 0.85;
  const months = [];
  let balance = 0;
  for (let i = 0; i < n; i++) {
    const rent = pick([0, 300, 500, 480.5]);
    const charges = rand() < 0.2 ? pick([20, 35.5]) : 0;
    const building = hasBuilding
      ? Array.from({ length: Math.floor(rand() * 4) }, () =>
          pick([12.34, 40, 60, 99.99, 0.01])
        )
      : [];
    const vat = rand() < 0.15 ? pick([24, 120]) : 0;
    const extra = rand() < 0.12 ? pick([50, 100]) : 0;
    const discount = rand() < 0.08 ? pick([10, 700]) : 0;
    const billed = cents(
      rent +
        charges +
        building.reduce((s, a) => s + a, 0) +
        vat +
        extra -
        discount
    );
    const asked = cents(billed + balance);
    // the money recorded: nothing, part, the whole, more, in one to three payments
    const how = pick(['none', 'none', 'part', 'whole', 'over', 'carry']);
    const total =
      how === 'none'
        ? 0
        : how === 'part'
          ? cents(Math.max(0, asked) * rand())
          : how === 'whole'
            ? Math.max(0, asked)
            : how === 'over'
              ? cents(Math.max(0, asked) + pick([5, 80, 700]))
              : Math.max(0, cents(asked - billed));
    const count = total > 0 ? 1 + Math.floor(rand() * 3) : 0;
    const pays = [];
    let left = total;
    for (let k = 0; k < count; k++) {
      const amount = k === count - 1 ? left : cents(left * rand());
      left = cents(left - amount);
      if (amount <= 0) continue;
      const style = pick([
        'none',
        'none',
        'rent',
        'building',
        'mixed',
        'previous',
        'vat',
        'legacy',
        'short'
      ]);
      let allocation;
      if (style === 'rent') allocation = alloc(['rent', amount]);
      else if (style === 'building')
        allocation = alloc(['buildingCharge', amount]);
      else if (style === 'mixed')
        allocation = alloc(
          ['rent', cents(amount / 2)],
          ['buildingCharge', cents(amount - cents(amount / 2))]
        );
      else if (style === 'previous')
        allocation = alloc(['previousBalance', amount]);
      else if (style === 'vat') allocation = alloc(['vat', amount]);
      else if (style === 'legacy') allocation = alloc(['expenses', amount]);
      else if (style === 'short')
        allocation = alloc(['repair', cents(amount / 3)]); // names less than the payment
      pays.push(pay(amount, allocation));
    }
    months.push({
      m: first + i,
      rent,
      charges,
      building,
      vat,
      extra,
      discount,
      pays
    });
    const paid = cents(pays.reduce((s, p) => s + p.amount, 0));
    balance = cents(billed + balance - paid);
  }
  const rents = ledgerOf(months);
  // a carried share of another month on one of the lines
  if (hasBuilding && rand() < 0.3) {
    const row = pick(rents);
    if (row.buildingCharges.length)
      row.buildingCharges[0].forTerm = termOf(2026, 1);
  }
  return rents;
}

// ── ONE attribution: the cash and the debt come from the same pass ───────────────────────
// CCR-2 (the reviewer's): November rent 300 unpaid; December rent 300 + κοινόχρηστα 120 (60 of
// them November's share, carried to December). In the payment window «Συγκεκριμένη» the landlord
// pays 60 on December's CURRENT building charge. «Πριν / Μετά»: rent 300 + 300 untouched, the
// building charges 120 → 60. What the tenant owes is 660 (the running account: the 60 settles the
// oldest rent), and of it 60 is building charges, 600 rent.
function ccr2() {
  const rents = ledgerOf([
    { m: 11, rent: 300, building: [] },
    {
      m: 12,
      rent: 300,
      building: [60, 60],
      pays: [pay(60, alloc(['buildingCharge', 60]))]
    }
  ]);
  Object.assign(rents[1].buildingCharges[0], {
    forTerm: termOf(2026, 11),
    expenseId: 'e1',
    propertyId: 'p1'
  });
  rents[1].payments[0].allocation[0].lineKey = 'building:1';
  return rents;
}

describe('a stored allocation reduces the line it names, in the cash and in the debt', () => {
  it('CCR-2: 60 received, 60 left of the building charges, 600 of rent still owed', () => {
    const rents = ccr2();
    const [nov, dec] = parts(rents);
    expect(dec.payments).toEqual([60]);
    expect(dec.cashPassThrough).toBe(60);
    expect(dec.billedPassThrough).toBe(120);
    expect(dec.leftPassThrough).toBe(60);
    expect(nov.leftPassThrough).toBe(0);
    // what the tenant owes in total is the running account: 660
    expect(owedSum(rents)).toBe(660);
    // …of which 60 is building charges (the line left), 600 rent
    expect(cents(nov.owedPassThrough + dec.owedPassThrough)).toBe(60);
    expect(
      cents(owedSum(rents) - nov.owedPassThrough - dec.owedPassThrough)
    ).toBe(600);
  });

  it('a payment that names the line of a bill whose older line is unpaid leaves the older line owed', () => {
    // November: rent 500 + κ 60 unpaid. December pays ITS OWN rent and κ, named
    const rents = ledgerOf([
      { m: 11 },
      {
        m: 12,
        pays: [pay(560, alloc(['rent', 500], ['buildingCharge', 60]))]
      }
    ]);
    rents[1].payments[0].allocation[1].lineKey = 'building:0';
    const [nov, dec] = parts(rents);
    expect(nov.leftPassThrough).toBe(60);
    expect(dec.leftPassThrough).toBe(0);
    expect(dec.cashPassThrough).toBe(60);
    // the debt is 560 (the running account: December's money settles November), 60 of it κοινόχρηστα
    expect(owedSum(rents)).toBe(560);
    expect(cents(nov.owedPassThrough + dec.owedPassThrough)).toBe(60);
  });

  it('an allocation naming a line that is not there pays nothing named: its money is poured', () => {
    const rents = ledgerOf([
      { m: 12, pays: [pay(30, alloc(['buildingCharge', 30]))] }
    ]);
    rents[0].payments[0].allocation[0].lineKey = 'building:9';
    const [r] = parts(rents);
    // 30 found no line: it pays the rent first, as money that names none
    expect(r.cashPassThrough).toBe(0);
    expect(r.leftPassThrough).toBe(60);
  });

  it('an allocation larger than its line: the line is paid, the rest is poured', () => {
    const rents = ledgerOf([
      {
        m: 12,
        building: [20, 40],
        pays: [pay(100, alloc(['buildingCharge', 100]))]
      }
    ]);
    rents[0].payments[0].allocation[0].lineKey = 'building:0';
    const [r] = parts(rents);
    // 20 on the line it names; the other 80 pay the rent, then the κοινόχρηστα that are left (none: rent is 500)
    expect(r.payments).toEqual([20]);
    expect(r.leftPassThrough).toBe(40);
  });
});

describe('one attribution, any bound', () => {
  const LEDGERS = 2500;
  const make = (seed) => randomLedger(rng(seed + 400000));

  const SAME = (o, w) =>
    o.cashPassThrough === w.cashPassThrough &&
    o.billedPassThrough === w.billedPassThrough &&
    o.duePassThrough === w.duePassThrough &&
    o.leftPassThrough === w.leftPassThrough &&
    o.owedPassThrough === w.owedPassThrough &&
    JSON.stringify(o.payments) === JSON.stringify(w.payments);
  // The months asked about: before the first, after the last, and a middle one when no month after
  // it holds money (money recorded on a month that has not come keeps to the months to come: where
  // it was meant for a debt of the months that have, 800840ad and this differ, see the notes).
  const NOW_OF = (rents) => {
    const terms = rents.map((r) => r.term);
    const middle = Math.floor(terms.length / 2);
    const quiet = rents.slice(middle + 1).every((r) => r.total.payment === 0);
    return [
      terms[0] - 100,
      ...(quiet ? [terms[middle]] : []),
      terms[terms.length - 1],
      termOf(2027, 6)
    ];
  };

  it('with no credit anywhere and no stored allocation, every figure is the figure of 800840ad, month by month', () => {
    const bad = [];
    let checked = 0;
    for (let seed = 1; seed <= LEDGERS; seed++) {
      const rents = make(seed).map((r) => ({
        ...r,
        payments: r.payments.map((p) => ({ amount: p.amount }))
      }));
      if (!noCredit(rents)) continue;
      checked++;
      for (const now of NOW_OF(rents)) {
        const was = referenceIncomeParts(rents, now);
        incomeParts(rents, now).forEach((o, i) => {
          if (!SAME(o, was[i])) bad.push([seed, now, i, 'differs']);
        });
      }
    }
    expect(checked).toBeGreaterThan(500);
    expect(bad).toEqual([]);
  });

  it('with no credit anywhere and every stored allocation inside the line it names, every figure is the figure of 800840ad', () => {
    // An allocation that names a line beyond the room that line has (or a line the month lacks) is
    // read as the payment window reads it since this order: what finds no room goes on, the
    // carried debt first. 800840ad let it eat the other lines of the month first.
    const bad = [];
    let checked = 0;
    for (let seed = 1; seed <= LEDGERS * 2; seed++) {
      const rows = windowLedger(rng(seed + 7000000));
      if (!noCredit(rows) || !inRoom(rows)) continue;
      checked++;
      for (const now of NOW_OF(rows)) {
        const was = referenceIncomeParts(rows, now);
        incomeParts(rows, now).forEach((o, i) => {
          if (!SAME(o, was[i])) bad.push([seed, now, i, 'differs']);
        });
      }
    }
    expect(checked).toBeGreaterThan(300);
    expect(bad).toEqual([]);
  });

  it('for every bound T: pass-through owed(≤T) = min(Σ left, Σ owedByMonth), month by month never negative', () => {
    const bad = [];
    for (let seed = 1; seed <= LEDGERS; seed++) {
      const rents = make(seed);
      const terms = rents.map((r) => r.term);
      const now = terms[terms.length - 1];
      const out = incomeParts(rents, now);
      const owed = owedByMonth(rents, now);
      let left = 0;
      let debt = 0;
      let counted = 0;
      const order = out
        .map((o, i) => [o, i])
        .sort((a, b) => a[0].term - b[0].term);
      for (const [o] of order) {
        left = cents(left + o.leftPassThrough);
        debt = cents(debt + (owed.get(o.term) || 0));
        counted = cents(counted + o.owedPassThrough);
        if (o.owedPassThrough < 0) bad.push([seed, o.term, 'negative']);
        if (counted !== Math.min(left, debt))
          bad.push([seed, o.term, 'bound', counted, left, debt]);
      }
    }
    expect(bad).toEqual([]);
  });

  it('the cash and the debt come from ONE pass: what is received and what is left add up to what was billed', () => {
    const bad = [];
    let checked = 0;
    for (let seed = 1; seed <= LEDGERS; seed++) {
      const rents = make(seed);
      // a credit is money that is not cash (or cash of an earlier month) paying later lines
      if (!noCredit(rents)) continue;
      checked++;
      const now = termOf(2026, 9);
      const out = incomeParts(rents, now);
      let billed = 0;
      let cash = 0;
      let left = 0;
      out.forEach((o) => {
        if (!(o.term <= now)) return;
        billed = cents(billed + o.billedPassThrough);
        cash = cents(cash + o.cashPassThrough);
        left = cents(left + o.leftPassThrough);
      });
      if (cents(cash + left) !== billed) bad.push([seed, billed, cash, left]);
    }
    expect(checked).toBeGreaterThan(1000);
    expect(bad).toEqual([]);
  });
});

describe('a random test over thousands of ledgers', () => {
  const LEDGERS = 3000;
  const make = (seed) => randomLedger(rng(seed));

  it('per month: owed on pass-through lines is a part of owedByMonth; per row: the cash split adds up', () => {
    const bad = [];
    for (let seed = 1; seed <= LEDGERS; seed++) {
      const rents = make(seed);
      const terms = rents.map((r) => r.term);
      for (const now of [
        terms[0] - 100,
        terms[Math.floor(terms.length / 2)],
        terms[terms.length - 1],
        termOf(2027, 6)
      ]) {
        const owed = owedByMonth(rents, now);
        const out = incomeParts(rents, now);
        const ptByTerm = new Map();
        out.forEach((o) => {
          // a month that has not come has no debt
          if (!(o.term <= now) && o.owedPassThrough !== 0)
            bad.push([seed, now, 'debt of a month to come']);
          if (o.owedPassThrough < 0) bad.push([seed, now, 'negative debt']);
          ptByTerm.set(
            o.term,
            cents((ptByTerm.get(o.term) || 0) + o.owedPassThrough)
          );
        });
        for (const [term, left] of owed) {
          // pass-through is a part of the month's debt, never more
          if (ptByTerm.get(term) > left + 0.001)
            bad.push([seed, now, term, 'more than the debt']);
        }
        out.forEach((o, i) => {
          const paid = rents[i].total.payment;
          // what paid pass-through is part of what was recorded, never more
          if (o.cashPassThrough < 0 || o.cashPassThrough > paid + 0.001)
            bad.push([seed, now, i, 'cash']);
          if (
            cents(o.payments.reduce((s, v) => s + v, 0)) !== o.cashPassThrough
          )
            bad.push([seed, now, i, 'payments']);
          rents[i].payments.forEach((p, j) => {
            if (o.payments[j] > p.amount + 0.001)
              bad.push([seed, now, i, j, 'payment']);
          });
          if (o.billedPassThrough < 0) bad.push([seed, now, i, 'billed']);
        });
      }
    }
    expect(bad).toEqual([]);
  });

  it('a ledger with no κοινόχρηστα anywhere has no pass-through anywhere', () => {
    for (let seed = 1; seed <= LEDGERS; seed++) {
      const rents = make(seed + 100000).map((r) => ({
        ...r,
        buildingCharges: []
      }));
      for (const o of incomeParts(rents, termOf(2026, 9))) {
        expect(o.cashPassThrough).toBe(0);
        expect(o.billedPassThrough).toBe(0);
        expect(o.owedPassThrough).toBe(0);
      }
    }
  });

  it('with no stored allocation: pass-through paid + pass-through owed = pass-through billed, up to the month asked', () => {
    let checked = 0;
    for (let seed = 1; seed <= LEDGERS; seed++) {
      const rents = make(seed + 200000).map((r) => ({
        ...r,
        payments: r.payments.map((p) => ({ amount: p.amount }))
      }));
      // VAT, an extra charge or a discount move lines between parts: the plain bills only
      if (rents.some((r) => r.total.vat || r.debts.length)) continue;
      if (!noCredit(rents)) continue;
      const now = rents[Math.floor(rents.length / 2)].term;
      const out = incomeParts(rents, now);
      const come = out.filter((o) => o.term <= now);
      const billed = come.reduce((s, o) => s + o.billedPassThrough, 0);
      const paid = come.reduce((s, o) => s + o.cashPassThrough, 0);
      const owed = come.reduce((s, o) => s + o.owedPassThrough, 0);
      expect(cents(paid + owed)).toBe(cents(billed));
      checked++;
    }
    expect(checked).toBeGreaterThan(500);
  });
});

// ════════════════════════════════════════════════════════════════════════════════════════
// Part 2 — every figure that counts income counts rent only; what tenants owe stays whole.
// The real functions run on mocked collections, as their neighbours do: the aggregate answers
// what the pipeline it is given asks for (its `$project` is evaluated), so a field the code
// stops loading is missing here too.
// ════════════════════════════════════════════════════════════════════════════════════════
const ALL_BUT_DATE = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout'
];
const setClock = (iso) =>
  jest.useFakeTimers({ now: new Date(iso), doNotFake: ALL_BUT_DATE });
const REALM = {
  _id: 'aaaaaaaaaaaaaaaaaaaa0001',
  locale: 'en',
  currency: 'EUR'
};
const hex = (n) => n.toString(16).padStart(4, '0');

let db;
const query = (v) => {
  const p = Promise.resolve(v);
  p.lean = async () => v;
  p.select = () => query(v);
  p.sort = () => query(v);
  p.limit = () => query(v);
  return p;
};
const walk = (value, keys) =>
  keys.reduce(
    (v, k) => (Array.isArray(v) ? v.map((x) => x?.[k]) : v?.[k]),
    value
  );
function evalExpr(e, vars) {
  if (typeof e === 'string') {
    if (e.startsWith('$$')) {
      const [name, ...keys] = e.slice(2).split('.');
      return walk(vars[name], keys);
    }
    return e.startsWith('$') ? walk(vars.ROOT, e.slice(1).split('.')) : e;
  }
  if (Array.isArray(e)) return e.map((x) => evalExpr(x, vars));
  if (e && typeof e === 'object') {
    if (e.$map) {
      const { input, as, in: body } = e.$map;
      const list = evalExpr(input, vars);
      return list == null
        ? null
        : list.map((item) => evalExpr(body, { ...vars, [as]: item }));
    }
    if (e.$filter) {
      const { input, as, cond } = e.$filter;
      const list = evalExpr(input, vars);
      return list == null
        ? null
        : list.filter((item) => evalExpr(cond, { ...vars, [as]: item }));
    }
    if (e.$eq) {
      const [a, b] = evalExpr(e.$eq, vars);
      return a === b;
    }
    if (e.$in) {
      const [a, list] = evalExpr(e.$in, vars);
      return list.includes(a);
    }
    if (e.$substrBytes) {
      const [str, from, len] = evalExpr(e.$substrBytes, vars);
      return String(str).substr(from, len);
    }
    if (e.$toString) return String(evalExpr(e.$toString, vars));
    const out = {};
    for (const [k, v] of Object.entries(e)) {
      const x = evalExpr(v, vars);
      if (x !== undefined) out[k] = x;
    }
    return out;
  }
  return e;
}
function aggregate(pipeline) {
  const project = pipeline.find((st) => st.$project)?.$project || {};
  return db.tenants.map((tenant) => {
    const out = { _id: tenant._id };
    for (const [key, spec] of Object.entries(project)) {
      if (spec === 1) {
        const top = key.split('.')[0];
        if (tenant[top] !== undefined) out[top] = tenant[top];
      } else {
        const x = evalExpr(spec, { ROOT: tenant });
        if (x !== undefined) out[key] = x;
      }
    }
    return out;
  });
}
// `Tenant.find(filter, projection)`: only the fields of the projection come back
const getPath = (o, keys) => keys.reduce((v, k) => v?.[k], o);
const setPath = (o, keys, value) => {
  let at = o;
  keys.slice(0, -1).forEach((k) => (at = at[k] = at[k] || {}));
  at[keys[keys.length - 1]] = value;
  return o;
};
function find(projection) {
  return db.tenants.map((tenant) => {
    if (!projection) return tenant;
    const out = { _id: tenant._id };
    for (const [key, on] of Object.entries(projection)) {
      if (!on) continue;
      const [top, ...rest] = key.split('.');
      if (top === 'rents' && rest.length) {
        out.rents = (out.rents || tenant.rents.map(() => ({}))).map((r, i) =>
          setPath(r, rest, getPath(tenant.rents[i], rest))
        );
      } else {
        out[top] = tenant[top];
      }
    }
    return out;
  });
}

const M = {};
beforeAll(async () => {
  i18n.configure({
    locales: ['en'],
    defaultLocale: 'en',
    objectNotation: false,
    updateFiles: false,
    syncFiles: false,
    staticCatalog: { en: {} }
  });
  class ServiceError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }
  const OwnerStatement = await import(
    '../../../common/src/utils/ownerstatement.ts'
  );
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  const BuildingProjection = await import(
    '../../../common/src/utils/buildingprojection.ts'
  );
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Tenant: {
        aggregate: async (pipeline) => aggregate(pipeline),
        find: (_filter, projection) => query(find(projection)),
        findOne: () => query(null),
        exists: async () => null
      },
      Building: {
        find: () => query(db.buildings),
        findOne: () => query(db.buildings[0] ?? null)
      },
      Property: {
        find: () => query([]),
        findOne: () => query(null),
        countDocuments: async () => 1
      },
      Bill: { find: () => query([]) },
      ObjectId: class {
        constructor(v) {
          this.v = v;
        }
      }
    },
    BillTerm: {
      billTermFitsExpense: () => ({ fits: true }),
      billTermIsOutsideExpense: () => false,
      computeChargeTerm: () => undefined
    },
    logger: { info() {}, error() {}, warn() {}, debug() {} },
    ServiceError,
    OwnerStatement,
    ShareBasis,
    BuildingProjection,
    Pagination: {},
    Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) },
    Crypto: { encrypt: (v) => v, decrypt: (v) => v }
  }));
  jest.unstable_mockModule('../managers/occupantmanager.js', () => ({
    _attachTenantGroupsToBuildings: async () => {}
  }));
  M.moment = (await import('moment')).default;
  M.dashboard = await import('../managers/dashboardmanager.js');
  M.building = await import('../managers/buildingmanager.js');
});
afterAll(() => {
  jest.useRealTimers();
});

let tenantSeq = 0;
function tenantOf({
  name,
  rents,
  rent = 500,
  begin = '2026-01-01',
  end = '2029-12-31'
}) {
  tenantSeq += 1;
  return {
    _id: `aaaaaaaaaaaaaaaa${hex(tenantSeq)}`,
    realmId: REALM._id,
    name: name || `ΔΟΚΙΜΗ ${tenantSeq}`,
    beginDate: new Date(`${begin}T00:00:00Z`),
    endDate: new Date(`${end}T00:00:00Z`),
    guaranty: 0,
    guarantyPayback: 0,
    properties: [
      { propertyId: `bbbbbbbbbbbbbbbb${hex(tenantSeq)}`, rent, expenses: [] }
    ],
    rents
  };
}
// one building per tenant, one unit, one owner (100%) named after the tenant's number
function buildingsFor(tenants) {
  return tenants.map((t, i) => ({
    _id: `cccccccccccccccc${hex(i + 1)}`,
    realmId: REALM._id,
    name: `ΚΤΙΡΙΟ ${i + 1}`,
    expenses: [],
    repairs: [],
    units: t.properties.map((p, j) => ({
      _id: `dddddddddddddddd${hex(i * 10 + j + 1)}`,
      propertyId: p.propertyId,
      isManaged: true,
      owners: [{ name: `ΙΔΙΟΚΤΗΤΗΣ ${i + 1}`, percentage: 100 }]
    }))
  }));
}
const res = () => {
  const r = {
    json: jest.fn(),
    send: jest.fn(),
    header: jest.fn(),
    status: jest.fn()
  };
  r.header.mockReturnValue(r);
  r.status.mockReturnValue(r);
  return r;
};
async function overviewOf(year) {
  const r = res();
  await M.dashboard.overview(
    { realm: REALM, params: { year: String(year) } },
    r
  );
  return r.json.mock.calls[0][0];
}
async function dashboardOf() {
  const r = res();
  const buildings = db.buildings;
  db.buildings = []; // the yearly figures here do not read the buildings
  await M.dashboard.all({ realm: REALM, params: {}, query: {} }, r);
  db.buildings = buildings;
  return r.json.mock.calls[0][0];
}
async function buildingsOf() {
  const r = res();
  await M.building.all({ realm: REALM, params: {} }, r);
  return r.json.mock.calls[0][0];
}

// The scenario every figure below is read from, today
// 13/12/2026.
//   A  rent 340 from July, κοινόχρηστα 85 a month (July 2026 … February 2027 are stored);
//      July: 340 recorded for the rent and 6,5 for the κοινόχρηστα, nothing since.
//   B  rent 500 from August, κοινόχρηστα 100 a month, nothing paid.
const A_ROWS = () =>
  ledgerOf([
    {
      y: 2026,
      m: 7,
      rent: 340,
      building: [85],
      pays: [
        { ...pay(340, alloc(['rent', 340])), date: '21/07/2026' },
        { ...pay(6.5, alloc(['buildingCharge', 6.5])), date: '30/07/2026' }
      ]
    },
    ...[8, 9, 10, 11, 12].map((m) => ({
      y: 2026,
      m,
      rent: 340,
      building: [85]
    })),
    ...[1, 2].map((m) => ({ y: 2027, m, rent: 340, building: [85] }))
  ]);
const B_ROWS = () =>
  ledgerOf(
    [8, 9, 10, 11, 12].map((m) => ({ y: 2026, m, rent: 500, building: [100] }))
  );
function scenario() {
  const a = tenantOf({
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    rents: A_ROWS(),
    rent: 340,
    begin: '2026-07-01'
  });
  const b = tenantOf({
    name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
    rents: B_ROWS(),
    rent: 500,
    begin: '2026-08-01'
  });
  db.tenants = [a, b];
  db.buildings = buildingsFor(db.tenants);
  return { a, b };
}

describe('«Επισκόπηση» counts rent only and shows the κοινόχρηστα apart', () => {
  beforeEach(() => {
    setClock('2026-12-13T10:00:00Z');
    db = { tenants: [], buildings: [] };
  });

  it('2026: income, what is owed, the pass-through row, and the whole debt in the arrears', async () => {
    scenario();
    const o = await overviewOf(2026);
    expect(o.totals.income).toBe(340); // 346,5 recorded, 6,5 of it for κοινόχρηστα
    expect(o.totals.incomeOwed).toBe(4200); // rent of A Aug–Dec 1.700 + of B 2.500
    expect(o.totals.passThrough).toEqual({
      received: 6.5,
      owed: 1003.5,
      estimate: 0
    });
    expect(o.totals.net).toBe(340); // no owner expense in the scenario
    // what tenants owe stays the whole bill: A 1.700 + 503,5, B 2.500 + 500
    expect(o.arrears).toEqual([
      { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', owed: 3000 },
      { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', owed: 2203.5 }
    ]);
    expect(o.monthly[6].income).toBe(340); // July
  });

  it('2026: each building and each owner, and the tax on the rent only', async () => {
    scenario();
    const o = await overviewOf(2026);
    const [b1, b2] = o.perBuilding;
    expect([
      b1.collected,
      b1.collectedProjected,
      b1.net,
      b1.netProjected
    ]).toEqual([340, 2040, 340, 2040]);
    expect([
      b2.collected,
      b2.collectedProjected,
      b2.net,
      b2.netProjected
    ]).toEqual([0, 2500, 0, 2500]);
    const o1 = o.perOwner.find((p) => p.ownerName === 'ΙΔΙΟΚΤΗΤΗΣ 1');
    // 340 × 95 % × 15 % — not on the 346,5 recorded
    expect([o1.income, o1.incomeProjected, o1.tax, o1.taxProjected]).toEqual([
      340, 2040, 48.45, 290.7
    ]);
    expect(o1.net).toBe(291.55);
    const o2 = o.perOwner.find((p) => p.ownerName === 'ΙΔΙΟΚΤΗΤΗΣ 2');
    expect([o2.income, o2.incomeProjected, o2.tax, o2.taxProjected]).toEqual([
      0, 2500, 0, 356.25
    ]);
  });

  it('2027: the rent still owed plus the estimate; the κοινόχρηστα owed, and those the stored months bill', async () => {
    scenario();
    const o = await overviewOf(2027);
    expect(o.totals.income).toBe(0);
    expect(o.totals.incomeOwed).toBe(4200);
    // owed today 1.003,5; January and February of A bill 85 each
    expect(o.totals.passThrough).toEqual({
      received: 0,
      owed: 1003.5,
      estimate: 170
    });
  });

  it('a month that has not come is paid on its own bill: the κοινόχρηστα of that payment are received', async () => {
    const { a } = scenario();
    // 425 recorded on January 2027: the whole bill of that month, 85 of it κοινόχρηστα
    a.rents[6].total.payment = 425;
    a.rents[6].payments = [{ ...pay(425), date: '02/12/2026' }];
    const o = await overviewOf(2027);
    expect(o.totals.income).toBe(340);
    expect(o.totals.passThrough).toEqual({
      received: 85,
      owed: 1003.5,
      estimate: 85
    });
  });

  it('a tenant with no κοινόχρηστα: the new row is all zeros', async () => {
    db.tenants = [
      tenantOf({
        rents: ledgerOf([{ y: 2026, m: 12, building: [], pays: [pay(500)] }])
      })
    ];
    db.buildings = buildingsFor(db.tenants);
    const o = await overviewOf(2026);
    expect(o.totals.passThrough).toEqual({ received: 0, owed: 0, estimate: 0 });
    expect(o.totals.income).toBe(500);
  });
});

describe('the dashboard: the yearly tile and the bars of the months', () => {
  beforeEach(() => {
    setClock('2026-12-13T10:00:00Z');
    db = { tenants: [], buildings: [] };
  });

  it('«Έσοδα» of the tile is rent only', async () => {
    scenario();
    const d = await dashboardOf();
    expect(d.overview.totalYearRevenues).toBe(340);
  });

  it('the bars count rent only; the month statement and the tenants keep what is billed and paid', async () => {
    scenario();
    const d = await dashboardOf();
    const month = (mm) => d.revenues.find((r) => r.month === `${mm}2026`);
    const jul = month('07');
    expect([jul.incomePaid, jul.incomeNotPaid]).toEqual([340, 0]);
    expect([jul.paid, jul.notPaid]).toEqual([346.5, 78.5]); // as before: the tenant's whole
    const aug = month('08');
    // A: rent 340 owed (+ 85 κοινόχρηστα); B: rent 500 owed (+ 100)
    expect([aug.incomePaid, aug.incomeNotPaid]).toEqual([0, 840]);
    expect([aug.paid, aug.notPaid]).toEqual([0, 1025]);
    expect(aug.tenants.map((t) => [t.paid, t.due]).sort()).toEqual(
      [
        [0, 503.5],
        [0, 600]
      ].sort()
    );
    // the top unpaid of the month: the tenant's whole debt
    expect(d.topUnpaid.map((t) => t.balance)).toEqual([3000, 2203.5]);
  });
});

describe("a building's bar: rent only, the κοινόχρηστα on a line of their own", () => {
  beforeEach(() => {
    setClock('2026-12-13T10:00:00Z');
    db = { tenants: [], buildings: [] };
  });

  it('collected / owed are rent; passThrough holds received and still owed, and billed is their sum', async () => {
    scenario();
    const [b1, b2] = await buildingsOf();
    expect(b1.tenantRentYTD).toEqual({
      collected: 340,
      owed: 1700,
      passThrough: { collected: 6.5, owed: 503.5 }
    });
    // the κοινόχρηστα billed in the year: A bills 85 a month, July to December
    expect(
      b1.tenantRentYTD.passThrough.collected + b1.tenantRentYTD.passThrough.owed
    ).toBe(510);
    expect(b2.tenantRentYTD).toEqual({
      collected: 0,
      owed: 2500,
      passThrough: { collected: 0, owed: 500 }
    });
  });

  it('the bar and «Επισκόπηση» say the same: per building collected and owed', async () => {
    scenario();
    const buildings = await buildingsOf();
    const o = await overviewOf(2026);
    buildings.forEach((b, i) => {
      expect(b.tenantRentYTD.collected).toBe(o.perBuilding[i].collected);
      expect(b.tenantRentYTD.collected + b.tenantRentYTD.owed).toBe(
        o.perBuilding[i].collectedProjected
      );
    });
  });

  it('a building with no tenant: all zeros, the new part too', async () => {
    db.buildings = [
      {
        _id: 'cccccccccccccccc0001',
        realmId: REALM._id,
        name: 'ΚΤΙΡΙΟ',
        expenses: [],
        repairs: [],
        units: []
      }
    ];
    const [b] = await buildingsOf();
    expect(b.tenantRentYTD).toEqual({
      collected: 0,
      owed: 0,
      passThrough: { collected: 0, owed: 0 }
    });
  });
});

// ── today's code, kept as the reference: with no κοινόχρηστα anywhere NOTHING moves ───────
// dashboardmanager.ts at the base commit (b75e8734): the tile's walk of the ledger …
const NON_REVENUE = new Set(['vat', 'extracharge', 'deposit']);
const PASS_THROUGH = new Set(['vat', 'extracharge']);
const PARTS = ['income', 'passThrough'];
const _r = (n) => Math.round((Number(n) || 0) * 100) / 100;
function _figure(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
const _sumOfAmounts = (list) =>
  Array.isArray(list)
    ? list.reduce((t, x) => t + (Number(x?.amount) || 0), 0)
    : 0;
function _billOf(rent) {
  const grandTotal = _figure(rent?.total?.grandTotal);
  if (grandTotal === null) return { income: 0, passThrough: 0 };
  const own = _r(grandTotal - (Number(rent.total.balance) || 0));
  if (own <= 0) return { income: 0, passThrough: 0 };
  const vat = Number(rent.total.vat) || _sumOfAmounts(rent.vats);
  const passThrough = _r(
    Math.min(own, Math.max(0, vat) + Math.max(0, _sumOfAmounts(rent.debts)))
  );
  return { income: _r(own - passThrough), passThrough };
}
function _settleOldestFirst(owed, amount) {
  let left = _r(Math.max(0, amount));
  let onPassThrough = 0;
  for (const month of owed) {
    for (const part of PARTS) {
      const taken = Math.min(left, month[part]);
      month[part] = _r(month[part] - taken);
      left = _r(left - taken);
      if (part === 'passThrough') onPassThrough = _r(onPassThrough + taken);
    }
  }
  return onPassThrough;
}
function todayTileOf(tenant, begin, end) {
  const rows = [...tenant.rents].sort((a, b) => a.term - b.term);
  let sumPayments = 0;
  let owed = [];
  rows.forEach((rent, index) => {
    const bill = _billOf(rent);
    let paidOnIncome = 0;
    let paidOnPassThrough = 0;
    (rent.payments || []).forEach((payment) => {
      if (!payment) return;
      const amount = Number(payment.amount) || 0;
      const lines = Array.isArray(payment.allocation) ? payment.allocation : [];
      const allocated = (matches) =>
        lines.reduce(
          (t, a) =>
            matches(String(a?.category || ''))
              ? t + (Number(a?.amount) || 0)
              : t,
          0
        );
      let onPassThrough = 0;
      if (lines.length) {
        onPassThrough = _settleOldestFirst(
          owed,
          allocated((c) => c === 'previousBalance')
        );
        paidOnPassThrough += allocated((c) => PASS_THROUGH.has(c));
        paidOnIncome += allocated(
          (c) => c !== 'previousBalance' && !NON_REVENUE.has(c)
        );
      }
      if (!payment.date || amount === 0) return;
      const when = M.moment.utc(payment.date, 'DD/MM/YYYY');
      if (!when.isBetween(begin, end, 'day', '[]')) return;
      sumPayments = lines.length
        ? sumPayments +
          Math.max(
            0,
            amount - allocated((c) => NON_REVENUE.has(c)) - onPassThrough
          )
        : sumPayments + amount;
    });
    owed.push({
      income: Math.max(0, _r(bill.income - paidOnIncome)),
      passThrough: Math.max(0, _r(bill.passThrough - paidOnPassThrough))
    });
    const carriedIn = _figure(rows[index + 1]?.total?.balance);
    if (carriedIn !== null) {
      const held = owed.reduce((t, m) => t + m.income + m.passThrough, 0);
      _settleOldestFirst(owed, held - Math.max(0, carriedIn));
    }
    owed = owed.filter((m) => m.income > 0 || m.passThrough > 0);
  });
  return sumPayments;
}
const todayTile = (tenants, begin, end) =>
  _r(tenants.reduce((t, x) => t + todayTileOf(x, begin, end), 0));

// … and the overview's collected / owed / base rent per owner and the tax on it.
function todayTax(base, fiscalYear) {
  const taxable = base * 0.95;
  if (fiscalYear >= 2026) {
    if (taxable <= 12000) return _r(taxable * 0.15);
    if (taxable <= 24000) return _r(1800 + (taxable - 12000) * 0.25);
    if (taxable <= 36000) return _r(1800 + 3000 + (taxable - 24000) * 0.35);
    return _r(1800 + 3000 + 4200 + (taxable - 36000) * 0.45);
  }
  return 0;
}
function todayOverview(tenants, buildings, year, nowTerm) {
  const yearEndTerm = (year + 1) * 1000000 - 1;
  const yearOf = (r) => Math.floor(Number(r.term || 0) / 1000000);
  const propToBuilding = new Map();
  const propToOwners = new Map();
  for (const b of buildings) {
    for (const u of b.units) {
      propToBuilding.set(String(u.propertyId), String(b._id));
      propToOwners.set(String(u.propertyId), u.owners);
    }
  }
  let income = 0;
  let owedTotal = 0;
  const monthly = Array(12).fill(0);
  const byBuilding = new Map();
  const incomeByOwner = new Map();
  const baseRentByOwner = new Map();
  for (const t of tenants) {
    const bid = propToBuilding.get(String(t.properties[0].propertyId));
    let collected = 0;
    let owed = 0;
    const owedNow = owedByMonth(t.rents, nowTerm);
    for (const [term, left] of owedNow) if (term <= yearEndTerm) owed += left;
    for (const rent of t.rents) {
      if (yearOf(rent) !== year) continue;
      const payment = Number(rent?.total?.payment) || 0;
      collected += payment;
      const m = Math.floor(Number(rent.term) / 10000) % 100;
      if (payment > 0) monthly[m - 1] += payment;
    }
    income += collected;
    owedTotal += owed;
    const slot = byBuilding.get(bid) || { collected: 0, owed: 0 };
    slot.collected = _r(slot.collected + collected);
    slot.owed = _r(slot.owed + owed);
    byBuilding.set(bid, slot);
    const attributed = new Set();
    const rows = [
      ...t.rents.filter((r) => yearOf(r) === year),
      ...t.rents.filter((r) => yearOf(r) < year)
    ];
    for (const rent of rows) {
      const term = Number(rent.term);
      const payment =
        yearOf(rent) === year ? Number(rent?.total?.payment) || 0 : 0;
      let monthOwed = 0;
      if (term <= yearEndTerm && !attributed.has(term)) {
        monthOwed = owedNow.get(term) ?? 0;
        attributed.add(term);
      }
      if (payment <= 0 && monthOwed <= 0) continue;
      const preTax = rent.preTaxAmounts || [];
      const chargesArr = rent.charges || [];
      let billSum = 0;
      const per = [];
      let chargeOffset = 0;
      for (let i = 0; i < t.properties.length; i++) {
        const base = Number(preTax[i]?.amount) || 0;
        const n = (t.properties[i].expenses || []).length;
        let chargeSum = 0;
        for (
          let ci = chargeOffset;
          ci < chargeOffset + n && ci < chargesArr.length;
          ci++
        )
          chargeSum += Number(chargesArr[ci]?.amount) || 0;
        chargeOffset += n;
        per.push({
          propertyId: String(t.properties[i].propertyId),
          baseRent: base,
          total: base + chargeSum
        });
        billSum += base + chargeSum;
      }
      if (billSum <= 0) continue;
      for (const pp of per) {
        const frac = pp.total / billSum;
        const baseShare = payment > 0 ? payment * (pp.baseRent / billSum) : 0;
        for (const o of propToOwners.get(pp.propertyId) || []) {
          incomeByOwner.set(
            o.name,
            (incomeByOwner.get(o.name) || 0) + payment * frac
          );
          baseRentByOwner.set(
            o.name,
            (baseRentByOwner.get(o.name) || 0) + baseShare
          );
        }
      }
    }
  }
  return {
    income: _r(income),
    owed: _r(owedTotal),
    monthly: monthly.map(_r),
    byBuilding,
    owners: new Map(
      [...incomeByOwner].map(([name, v]) => [
        name,
        { income: _r(v), tax: todayTax(baseRentByOwner.get(name) || 0, year) }
      ])
    )
  };
}

describe('with no κοινόχρηστα anywhere every income figure is what it was', () => {
  const COUNT = 600;
  const noBuilding = (seed) =>
    randomLedger(rng(seed), { building: false }).map((r) => ({
      ...r,
      buildingCharges: []
    }));

  beforeEach(() => {
    setClock('2026-12-13T10:00:00Z');
    db = { tenants: [], buildings: [] };
  });

  it('the tile of the year', () => {
    const begin = M.moment.utc('2026-01-01');
    const end = M.moment.utc('2026-12-31');
    const bad = [];
    for (let seed = 1; seed <= COUNT * 3; seed++) {
      const tenants = [1, 2].map((k) => ({ rents: noBuilding(seed * 7 + k) }));
      const now = M.dashboard._computeTotalYearRevenues(tenants, begin, end);
      const was = todayTile(tenants, begin, end);
      if (now !== was) bad.push([seed, now, was]);
    }
    expect(bad).toEqual([]);
  });

  it('«Επισκόπηση»: income, what is owed, the months, each building, each owner and the tax', async () => {
    const bad = [];
    for (let seed = 1; seed <= COUNT; seed++) {
      const tenants = [1, 2, 3].map((k) =>
        tenantOf({ rents: noBuilding(seed * 11 + k), rent: 500 })
      );
      db.tenants = tenants;
      db.buildings = buildingsFor(tenants);
      for (const [clock, nowTerm] of [
        ['2026-12-13T10:00:00Z', termOf(2026, 12)],
        ['2026-06-13T10:00:00Z', termOf(2026, 6)]
      ]) {
        setClock(clock);
        const was = todayOverview(tenants, db.buildings, 2026, nowTerm);
        const now = await overviewOf(2026);
        if (now.totals.income !== was.income)
          bad.push([seed, clock, 'income', now.totals.income, was.income]);
        if (now.totals.incomeOwed !== was.owed)
          bad.push([seed, clock, 'owed', now.totals.incomeOwed, was.owed]);
        if (
          now.totals.passThrough.received !== 0 ||
          now.totals.passThrough.owed !== 0 ||
          now.totals.passThrough.estimate !== 0
        )
          bad.push([seed, clock, 'pass-through']);
        now.monthly.forEach((m, i) => {
          if (m.income !== was.monthly[i])
            bad.push([seed, clock, 'month', i + 1, m.income, was.monthly[i]]);
        });
        now.perBuilding.forEach((b) => {
          const w = was.byBuilding.get(b.buildingId);
          if (b.collected !== (w?.collected ?? 0))
            bad.push([seed, clock, 'building', b.collected, w?.collected]);
        });
        now.perOwner.forEach((o) => {
          const w = was.owners.get(o.ownerName);
          if (w && (o.income !== w.income || o.tax !== w.tax))
            bad.push([seed, clock, 'owner', o.income, w.income, o.tax, w.tax]);
        });
      }
    }
    expect(bad).toEqual([]);
  });
});

// ── the overview and the building's own page say the same ─────────────────────────────────
// The building page's card «Έσοδα» is the lease formula (rent × the months of the lease in the
// year). After this change the overview's bracket for the building — what its tenants paid in
// rent + what they still owe in rent + the estimate of the months to come — must be that same
// figure, and the net bracket the card's «Καθαρό (προ φόρου)».
//
// What breaks the equality when there is anything but plain rent (this test has none of it):
//   · a lease expense (`properties[].expenses`): the card counts it at the amount of the CURRENT
//     month for every month, the ledger bills what each month holds;
//   · VAT: the ledger bills it (and it is part of what is paid and owed), the card has none;
//   · a discount or a rent that changed during the year: the ledger bills less / otherwise than
//     the lease says today;
//   · a debt of a year before: «owed» holds it (it is owed today), the card shows the year only;
//   · money recorded on a month that has not come: it counts as collected, and the month is
//     estimated again; an overpayment is income that no bill explains.
describe('the overview bracket of a building is the building page card', () => {
  const RENT = [300, 480, 500, 720];
  beforeEach(() => {
    db = { tenants: [], buildings: [] };
  });
  it('rent only, any months paid, any κοινόχρηστα: bracket = rent × months of the lease in the year', async () => {
    const bad = [];
    for (let seed = 1; seed <= 400; seed++) {
      const rand = rng(seed + 900000);
      const pick = (list) => list[Math.floor(rand() * list.length)];
      const rent = pick(RENT);
      const first = 1 + Math.floor(rand() * 6); // the lease begins in January … June
      const nowMonth = first + Math.floor(rand() * (7 - first)); // …and today is in June at most
      const months = [];
      let debt = 0;
      let settled = true; // every earlier month paid whole: only then a payment may name its lines
      for (let m = first; m <= 12; m++) {
        const building = rand() < 0.8 ? [pick([40, 60, 99.5])] : [];
        const bill = cents(rent + building.reduce((s, a) => s + a, 0));
        const pays = [];
        if (m <= nowMonth) {
          const owedNow = cents(debt + bill);
          const how = pick(['none', 'part', 'whole', 'whole-named']);
          let amount =
            how === 'none'
              ? 0
              : how === 'part'
                ? cents(owedNow * rand())
                : owedNow;
          if (how === 'whole-named' && settled) {
            pays.push(pay(rent, alloc(['rent', rent])));
            if (building.length)
              pays.push(
                pay(
                  cents(bill - rent),
                  alloc(['buildingCharge', cents(bill - rent)])
                )
              );
            amount = 0;
          }
          if (amount > 0) pays.push(pay(amount));
          const paid = cents(pays.reduce((s, p) => s + p.amount, 0));
          settled = settled && cents(owedNow - paid) === 0;
          debt = cents(owedNow - paid);
        }
        months.push({ y: 2026, m, rent, building, pays });
      }
      const tenant = tenantOf({
        rents: ledgerOf(months),
        rent,
        begin: `2026-${String(first).padStart(2, '0')}-01`
      });
      db.tenants = [tenant];
      db.buildings = buildingsFor(db.tenants);
      setClock(`2026-${String(nowMonth).padStart(2, '0')}-13T10:00:00Z`);
      const o = await overviewOf(2026);
      const card = rent * (12 - first + 1);
      const b = o.perBuilding[0];
      if (b.collectedProjected !== card)
        bad.push([seed, 'bracket', b.collectedProjected, card]);
      if (b.netProjected !== cents(card - b.ownerExpensesProjected))
        bad.push([seed, 'net bracket', b.netProjected]);
      // the bar of the building page reads the same two figures as the overview's row
      const [bar] = await buildingsOf();
      if (bar.tenantRentYTD.collected !== b.collected)
        bad.push([seed, 'bar collected']);
      // what the bar adds up to is what the months that have come billed in rent
      if (
        cents(
          bar.tenantRentYTD.collected +
            bar.tenantRentYTD.owed +
            rent * (12 - nowMonth)
        ) !== card
      )
        bad.push([seed, 'bar total', bar.tenantRentYTD]);
    }
    expect(bad).toEqual([]);
  });
});

// ── CCR-2 on the screens' answers ────────────────────────────────────────────────────────
describe('CCR-2 on «Επισκόπηση» and on the building bar: the debt follows what the payment named', () => {
  beforeEach(() => {
    setClock('2026-12-13T10:00:00Z');
    db = { tenants: [], buildings: [] };
    const tenant = tenantOf({
      name: 'ΔΟΚΙΜΗ ΓΑΜΑ',
      rents: ccr2(),
      rent: 300,
      begin: '2026-11-01'
    });
    db.tenants = [tenant];
    db.buildings = buildingsFor(db.tenants);
  });

  it('«Επισκόπηση»: no rent received, 600 rent owed, 60 κοινόχρηστα received and 60 owed; the tenant owes 660', async () => {
    const o = await overviewOf(2026);
    expect(o.totals.income).toBe(0);
    expect(o.totals.incomeOwed).toBe(600);
    expect(o.totals.passThrough).toEqual({
      received: 60,
      owed: 60,
      estimate: 0
    });
    expect(o.arrears).toEqual([{ name: 'ΔΟΚΙΜΗ ΓΑΜΑ', owed: 660 }]);
    // the owner's tax is on the rent: 600 × 95 % × 15 %
    const owner = o.perOwner.find((p) => p.ownerName === 'ΙΔΙΟΚΤΗΤΗΣ 1');
    expect([owner.income, owner.incomeProjected, owner.taxProjected]).toEqual([
      0, 600, 85.5
    ]);
  });

  it("the building's bar: 0 collected, 600 owed, and the grey line 60 / 120", async () => {
    const [b] = await buildingsOf();
    expect(b.tenantRentYTD).toEqual({
      collected: 0,
      owed: 600,
      passThrough: { collected: 60, owed: 60 }
    });
  });
});

// ── the year's bars: the header of a month is the sum of its rows ─────────────────────────
describe('the dashboard bars of the year: each month’s header is the sum of its tenants’ rows', () => {
  beforeEach(() => {
    setClock('2026-12-13T10:00:00Z');
  });

  it('collected = Σ rows’ rent paid, owed = Σ rows’ rent still owed; the whole figures stay the tenants’ own', () => {
    const begin = M.moment.utc('2026-01-01');
    const end = M.moment.utc('2026-12-31');
    const now = M.moment.utc('2026-12-13');
    const bad = [];
    for (let seed = 1; seed <= 400; seed++) {
      const tenants = [1, 2, 3].map((k) => {
        const rents = randomLedger(rng(seed * 13 + k + 700000));
        return { _id: `t${k}`, name: `ΔΟΚΙΜΗ ${k}`, rents, ledger: rents };
      });
      for (const month of M.dashboard._computeRevenues(
        tenants,
        begin,
        end,
        now
      )) {
        const rows = month.tenants;
        const sum = (pick) => cents(rows.reduce((s, t) => s + pick(t), 0));
        if (month.incomePaid !== sum((t) => t.incomePaid))
          bad.push([
            seed,
            month.month,
            'collected',
            month.incomePaid,
            sum((t) => t.incomePaid)
          ]);
        if (
          month.incomeNotPaid !==
          sum((t) => Math.max(0, t.incomeDue - t.incomePaid))
        )
          bad.push([seed, month.month, 'owed', month.incomeNotPaid]);
        // the whole figures are the tenants' own and are not touched
        if (month.paid !== sum((t) => t.paid))
          bad.push([seed, month.month, 'whole paid']);
      }
    }
    expect(bad).toEqual([]);
  });

  it('July of the scenario: the header counts rent only — the tenant who paid 346,5 of 425 shows 340 of 340', () => {
    scenario();
    const begin = M.moment.utc('2026-01-01');
    const end = M.moment.utc('2026-12-31');
    const [jul] = M.dashboard
      ._computeRevenues(db.tenants, begin, end, M.moment.utc('2026-12-13'))
      .filter((m) => m.month === '072026');
    expect(jul.incomePaid).toBe(340);
    const a = jul.tenants.find((t) => t.name === 'ΔΟΚΙΜΗ ΑΛΦΑ');
    expect([a.paid, a.due, a.incomePaid, a.incomeDue]).toEqual([
      346.5, 425, 340, 340
    ]);
  });
});

// ── a credit carried into a month (CCR-10) ───────────────────────────────────────────────
// Rent 300 + a recurring building charge 60. In December the landlord records 690: the bill is
// 360, 330 becomes a credit. On 15 January the bill is 360, the credit pays 330 of it, the rent
// first: 30 is left, all of it building charge. The row stores `balance` −330, `grandTotal` 30.
const ccr10 = (extra = {}) =>
  ledgerOf([
    {
      y: 2026,
      m: 12,
      rent: 300,
      building: [60],
      pays: [{ ...pay(690), date: '20/12/2026' }]
    },
    { y: 2027, m: 1, rent: 300, building: [60], ...extra }
  ]);

describe('a credit carried into a month pays its lines in the order a payment does', () => {
  const dueOf = (rents) =>
    incomeParts(rents, termOf(2027, 1)).map((o) => o.duePassThrough);

  it('CCR-10: of January’s 360 the credit pays the rent and 30 of the building charge: 30 is left', () => {
    const rents = ccr10();
    expect(rents[1].total).toMatchObject({ balance: -330, grandTotal: 30 });
    expect(dueOf(rents)).toEqual([60, 30]);
  });

  it('the credit pays the rent first, then the expenses charged with it, then the building lines in order', () => {
    const base = (balance, building) => {
      const [dec, jan] = ccr10();
      jan.total.balance = balance;
      jan.total.grandTotal = 360 - balance;
      jan.buildingCharges = building.map((amount) => ({
        amount,
        type: 'cleaning'
      }));
      jan.total.grandTotal = cents(
        300 + building.reduce((s, a) => s + a, 0) + balance
      );
      return [dec, jan];
    };
    // 100 of credit: eaten by the rent
    expect(dueOf(base(-100, [60]))[1]).toBe(60);
    // exactly the rent
    expect(dueOf(base(-300, [60]))[1]).toBe(60);
    // the rent and half of the first line
    expect(dueOf(base(-330, [60, 40]))[1]).toBe(70);
    // more than the bill: nothing is asked, and never less than nothing
    expect(dueOf(base(-500, [60]))[1]).toBe(0);
    expect(dueOf(base(-5000, [60]))[1]).toBe(0);
  });

  it('a debt carried in (balance above zero) is not a credit: the lines are as billed', () => {
    const [dec, jan] = ledgerOf([{ m: 11 }, { m: 12 }]);
    expect(dec.total.balance).toBe(0);
    expect(jan.total.balance).toBeGreaterThan(0);
    expect(
      incomeParts([dec, jan], termOf(2026, 12)).map((o) => o.duePassThrough)
    ).toEqual([60, 60]);
  });
});

describe('CCR-10 on the dashboard’s year bars and on «Επισκόπηση»', () => {
  beforeEach(() => {
    setClock('2027-01-15T10:00:00Z');
    db = { tenants: [], buildings: [] };
    const tenant = tenantOf({
      name: 'ΔΟΚΙΜΗ ΔΕΛΤΑ',
      rents: ccr10(),
      rent: 300,
      begin: '2026-12-01'
    });
    db.tenants = [tenant];
    db.buildings = buildingsFor(db.tenants);
  });

  it('the hover row of January is rent 0 of 0, the whole figures are what live had: 30 of the whole 30', () => {
    const [jan] = M.dashboard
      ._computeRevenues(
        db.tenants,
        M.moment.utc('2027-01-01'),
        M.moment.utc('2027-12-31'),
        M.moment.utc('2027-01-15')
      )
      .filter((m) => m.month === '012027');
    const [row] = jan.tenants;
    expect([row.paid, row.due]).toEqual([0, 30]);
    expect([row.incomePaid, row.incomeDue]).toEqual([0, 0]);
    expect([jan.paid, jan.notPaid]).toEqual([0, 30]);
    expect([jan.incomePaid, jan.incomeNotPaid]).toEqual([0, 0]);
  });

  it('«Επισκόπηση» 2027: the building charge still asked is the 30; no rent is owed', async () => {
    const o = await overviewOf(2027);
    expect(o.totals.income).toBe(0);
    expect(o.totals.incomeOwed).toBe(0);
    expect(o.totals.passThrough).toEqual({
      received: 0,
      owed: 30,
      estimate: 0
    });
    expect(o.arrears).toEqual([{ name: 'ΔΟΚΙΜΗ ΔΕΛΤΑ', owed: 30 }]);
  });

  it('the building bar: rent 0 of 0 and the grey line 0 of 30', async () => {
    const [b] = await buildingsOf();
    expect(b.tenantRentYTD).toEqual({
      collected: 0,
      owed: 0,
      passThrough: { collected: 0, owed: 30 }
    });
  });
});

describe('no figure is negative where live has none, with credits, overpayments, part payments, discounts and allocations', () => {
  const LEDGERS = 700;

  it('the year bars: every figure of a month and of a row is above zero unless the whole one is below; the parts add up to the whole', () => {
    const b = M.moment.utc('2026-01-01');
    const e = M.moment.utc('2026-12-31');
    const now = M.moment.utc('2026-12-13');
    const bad = [];
    let withCredit = 0;
    for (let seed = 1; seed <= LEDGERS; seed++) {
      const tenants = [1, 2, 3].map((k) => {
        const rents = randomLedger(rng(seed * 17 + k + 910000));
        withCredit += rents.filter((r) => r.total.balance < 0).length;
        return { _id: `t${k}`, name: `ΔΟΚΙΜΗ ${k}`, rents, ledger: rents };
      });
      const parts = tenants.map((t) => incomeParts(t.rents, termOf(2026, 12)));
      for (const month of M.dashboard._computeRevenues(tenants, b, e, now)) {
        for (const f of ['paid', 'notPaid', 'incomePaid', 'incomeNotPaid']) {
          if (month[f] < 0) bad.push([seed, month.month, f, month[f]]);
        }
        month.tenants.forEach((row) => {
          const t = tenants.find((x) => x.name === row.name);
          const rent = t.rents.find(
            (r) => String(r.term).slice(4, 6) === month.month.slice(0, 2)
          );
          const p = parts[tenants.indexOf(t)][t.rents.indexOf(rent)];
          const grand = rent.total.grandTotal;
          const wholeMonthDue = cents(
            Math.max(0, grand) - Math.max(0, rent.total.balance)
          );
          // the whole figures are live's: never touched
          if (row.paid < 0 || row.due < 0)
            bad.push([seed, month.month, 'whole', row.paid, row.due]);
          // paid: the parts add up to the whole
          if (cents(row.paid - row.incomePaid) !== p.cashPassThrough)
            bad.push([seed, month.month, 'paid parts']);
          if (row.incomePaid < 0)
            bad.push([seed, month.month, 'income paid', row.incomePaid]);
          // due: the rent part and the building part add up to the whole month's bill after credit,
          // and the rent part is below zero only where the whole one is
          if (cents(row.incomeDue + p.duePassThrough) !== wholeMonthDue)
            bad.push([
              seed,
              month.month,
              'due parts',
              row.incomeDue,
              p.duePassThrough,
              wholeMonthDue
            ]);
          if (row.incomeDue < 0 && wholeMonthDue >= 0)
            bad.push([seed, month.month, 'income due', row.incomeDue]);
          if (
            p.duePassThrough < 0 ||
            p.duePassThrough > Math.max(0, wholeMonthDue) + 0.001
          )
            bad.push([
              seed,
              month.month,
              'pass-through due',
              p.duePassThrough,
              wholeMonthDue
            ]);
        });
      }
    }
    // the ledgers do carry credits, many of them
    expect(withCredit).toBeGreaterThan(300);
    expect(bad).toEqual([]);
  });

  it('«Επισκόπηση», the building bars and the months: nothing below zero, and what is owed adds up to the debt', async () => {
    setClock('2026-12-13T10:00:00Z');
    const bad = [];
    for (let seed = 1; seed <= 250; seed++) {
      const tenants = [1, 2, 3].map((k) =>
        tenantOf({
          rents: randomLedger(rng(seed * 19 + k + 920000)),
          rent: 500
        })
      );
      db = { tenants, buildings: buildingsFor(tenants) };
      for (const year of [2026, 2027]) {
        const o = await overviewOf(year);
        const t = o.totals;
        const figures = {
          income: t.income,
          incomeOwed: t.incomeOwed,
          received: t.passThrough.received,
          owed: t.passThrough.owed,
          estimate: t.passThrough.estimate
        };
        o.monthly.forEach((m, i) => (figures[`month ${i + 1}`] = m.income));
        o.perBuilding.forEach((b, i) => {
          figures[`building ${i} collected`] = b.collected;
          figures[`building ${i} projected`] = b.collectedProjected;
        });
        for (const [name, v] of Object.entries(figures))
          if (v < 0) bad.push([seed, year, name, v]);
        // income owed + pass-through owed is what the tenants owe (three tenants: the whole list)
        const debt = cents(o.arrears.reduce((n, a) => n + a.owed, 0));
        if (cents(t.incomeOwed + t.passThrough.owed) !== debt)
          bad.push([
            seed,
            year,
            'debt',
            t.incomeOwed,
            t.passThrough.owed,
            debt
          ]);
      }
      for (const b of await buildingsOf()) {
        const y = b.tenantRentYTD;
        for (const [name, v] of Object.entries({
          collected: y.collected,
          owed: y.owed,
          pc: y.passThrough.collected,
          po: y.passThrough.owed
        })) {
          if (v < 0) bad.push([seed, 'bar', name, v]);
        }
      }
    }
    expect(bad).toEqual([]);
  });
});

// ── THE ORACLE: the payment window ───────────────────────────────────────────────────────
// The window (webapps/landlord/src/utils/paymentAllocation.js) is the one place that already says,
// month by month, what is still owed on which line once a carried credit and the payments saved on
// the month are counted: `computeOwedLines` takes the credit off the lines in the order a payment
// fills them (rent first), `owedAfterSavedPayments` puts each saved attribution on the line it
// names UP TO THE ROOM THAT LINE STILL HAS and spreads the rest (and any unattributed money) over
// the lines in order, the carried debt first. Its functions are imported as they are.
//
// For a ledger with no VAT and no discount, on every month row, taken as the newest (the
// ledger up to it): what the window lists as owed on each kind of line is what the pass leaves,
// the carried debt (previousBalance) is what the pass leaves on the older months, and what the
// window shows as received on building charges is what the pass counts as cash on them.
// The window's functions are the file itself, evaluated as it stands (it holds no import): that
// package is not `type: module`, so jest would load it as CommonJS and find no export.
const { computeOwedLines, owedLinesOf } = new Function(
  `${fs
    .readFileSync(
      path.join(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../../../webapps/landlord/src/utils/paymentAllocation.js'
      ),
      'utf8'
    )
    .replace(/^export /gm, '')}\nreturn { computeOwedLines, owedLinesOf };`
)();
const windowRow = (row) => ({
  term: row.term,
  preTaxAmounts: row.preTaxAmounts,
  charges: row.charges,
  buildingCharges: row.buildingCharges,
  debts: row.debts,
  vats: [],
  discounts: [],
  balance: row.total.balance,
  totalToPay: row.total.grandTotal,
  payments: row.payments
});
const byKind = (lines) => {
  const out = {
    rent: 0,
    propertyCharge: 0,
    buildingCharge: 0,
    repair: 0,
    extracharge: 0,
    previousBalance: 0
  };
  for (const l of lines) out[l.category] = cents(out[l.category] + l.amount);
  return out;
};

// what the server stores as the allocation of a payment: the lines of the month WITHOUT the credit
// (rentmanager `_computeOwedLines`), the money spread over them in order, the running lines
// consumed payment by payment
function serverLines(row, balance) {
  const lines = [];
  if (balance > 0.005)
    lines.push({
      category: 'previousBalance',
      lineKey: 'previousBalance',
      amount: balance
    });
  for (const [category, key, list] of [
    ['rent', 'preTax', row.preTaxAmounts],
    ['propertyCharge', 'charges', row.charges]
  ]) {
    list.forEach(
      (x, i) =>
        x.amount > 0.005 &&
        lines.push({ category, lineKey: `${key}:${i}`, amount: x.amount })
    );
  }
  row.buildingCharges.forEach((x, i) => {
    if (x.amount > 0.005) {
      const carried =
        Number.isInteger(x.forTerm) && x.expenseId && x.propertyId;
      lines.push({
        category: x.type === 'repair' ? 'repair' : 'buildingCharge',
        lineKey: carried
          ? `building:${x.propertyId}:${x.expenseId}:${String(Math.floor(x.forTerm / 10000) % 10000).padStart(4, '0')}`
          : `building:${i}`,
        amount: x.amount
      });
    }
  });
  const extra = row.debts.reduce((n, d) => n + d.amount, 0);
  if (extra > 0.005)
    lines.push({
      category: 'extracharge',
      lineKey: 'extracharge',
      amount: extra
    });
  return lines;
}

// a ledger with the shapes the review found, one by one and together: credits of every size,
// part payments before and after a credit, the payment window's three ways to attribute money
// (automatic, one line, a split), no attribution at all, express payments, months with only
// building charges, a share carried from another month, an extra charge
function windowLedger(rand) {
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const n = 2 + Math.floor(rand() * 5);
  const rows = [];
  let balance = 0;
  for (let i = 0; i < n; i++) {
    const rent = pick([0, 300, 300, 480]);
    const charge = rand() < 0.2 ? 35 : 0;
    const kappa = Array.from({ length: Math.floor(rand() * 4) }, () => ({
      amount: pick([12, 40, 60, 99.5]),
      type: rand() < 0.2 ? 'repair' : 'cleaning'
    }));
    if (kappa.length && rand() < 0.3)
      Object.assign(kappa[kappa.length - 1], {
        forTerm: termOf(2026, 1),
        expenseId: `e${i}`,
        propertyId: 'p1'
      });
    const extra = rand() < 0.1 ? 50 : 0;
    const row = {
      term: termOf(2026, 3 + i),
      preTaxAmounts: rent ? [{ amount: rent, description: 'Rent' }] : [],
      charges: charge ? [{ amount: charge, description: 'Charge' }] : [],
      buildingCharges: kappa,
      debts: extra ? [{ amount: extra }] : [],
      vats: [],
      payments: [],
      total: { balance, vat: 0 }
    };
    const bill = cents(
      rent + charge + kappa.reduce((s, k) => s + k.amount, 0) + extra
    );
    row.total.grandTotal = cents(bill + balance);
    let running = serverLines(row, Math.max(0, balance));
    const count = pick([0, 0, 1, 1, 2, 3]);
    for (let k = 0; k < count; k++) {
      const owed = Math.max(0, row.total.grandTotal);
      const amount = cents(
        pick(
          [
            5,
            15,
            30,
            owed * rand(),
            owed,
            owed + 20,
            bill * 1.5,
            bill * 2.5,
            bill * 3.5,
            330
          ].map((v) => Math.max(1, v))
        )
      );
      const style = pick([
        'auto',
        'auto',
        'auto',
        'specific',
        'specific',
        'custom',
        'none'
      ]);
      let allocation;
      if (style === 'auto') {
        let left = amount;
        allocation = [];
        for (const line of running) {
          if (left <= 0) break;
          const take = cents(Math.min(left, line.amount));
          if (take > 0)
            allocation.push({
              category: line.category,
              lineKey: line.lineKey,
              amount: take
            });
          left = cents(left - take);
        }
      } else if (style === 'specific') {
        const line = pick(serverLines(row, Math.max(0, balance)));
        allocation = line
          ? [{ category: line.category, lineKey: line.lineKey, amount }]
          : [];
      } else if (style === 'custom') {
        const lines = serverLines(row, Math.max(0, balance)).filter(
          () => rand() < 0.6
        );
        let left = amount;
        allocation = [];
        for (const line of lines) {
          const take = cents(Math.min(left, line.amount * pick([0.5, 1, 1.5])));
          if (take > 0)
            allocation.push({
              category: line.category,
              lineKey: line.lineKey,
              amount: take
            });
          left = cents(left - take);
        }
      }
      // the server consumes what it attributed from its running lines
      for (const entry of allocation || []) {
        const line = running.find((l) => l.lineKey === entry.lineKey);
        if (line) line.amount = cents(Math.max(0, line.amount - entry.amount));
      }
      row.payments.push({
        amount,
        date: '20/12/2026',
        ...(allocation ? { allocation } : {})
      });
    }
    const paid = cents(row.payments.reduce((s, p) => s + p.amount, 0));
    row.total.payment = paid;
    rows.push(row);
    balance = cents(row.total.grandTotal - paid);
  }
  return rows;
}

const kappaLeft = (o) => cents(o.left.buildingCharge + o.left.repair);
// no month carries a credit in, and none has a bill below zero
const noCredit = (rents) =>
  !rents.some(
    (r) => r.total.balance < 0 || r.total.grandTotal - r.total.balance < 0
  );
// every stored allocation names a line the month has, and the lines it names are not asked for
// more than they hold
function inRoom(rows) {
  return rows.every((row, i) => {
    const lines = serverLines(row, Math.max(0, row.total.balance));
    const used = new Map();
    for (const p of row.payments) {
      for (const e of p.allocation || []) {
        if (e.lineKey === 'previousBalance') continue;
        const line = lines.find((l) => l.lineKey === e.lineKey);
        if (!line) return false;
        used.set(e.lineKey, cents((used.get(e.lineKey) || 0) + e.amount));
        if (used.get(e.lineKey) > line.amount + 0.001) return false;
      }
    }
    return i >= 0;
  });
}

function disagreements(rows, tally = {}) {
  const found = [];
  let before = [];
  for (let k = 1; k <= rows.length; k++) {
    const prefix = rows.slice(0, k);
    const row = prefix[k - 1];
    const out = incomeParts(prefix, row.term);
    const window = windowRow(row);
    const lines = computeOwedLines(window); // the month's lines after the credit, before its payments
    const owed = byKind(owedLinesOf(window, window.payments));
    const mine = out[k - 1].left;
    const older = cents(
      out
        .slice(0, k - 1)
        .reduce(
          (n, o) => n + Object.values(o.left).reduce((m, v) => m + v, 0),
          0
        )
    );
    const has = {
      rent: mine.rent,
      propertyCharge: mine.propertyCharge,
      buildingCharge: mine.buildingCharge,
      repair: mine.repair,
      extracharge: mine.extracharge,
      previousBalance: older
    };
    for (const key of Object.keys(has)) {
      if (cents(owed[key]) !== cents(has[key]))
        found.push({ rows: k, kind: key, window: owed[key], pass: has[key] });
    }
    // what the window shows as received on building charges: on the month's own lines, what they
    // were after the credit less what they still are; and on the older months' lines what the
    // month's money took off them (the window names it «previousBalance»)
    const gross = byKind(lines);
    const ownReceived = cents(
      gross.buildingCharge + gross.repair - owed.buildingCharge - owed.repair
    );
    const olderReceived = cents(
      out
        .slice(0, k - 1)
        .reduce((n, o, i) => n + kappaLeft(before[i]) - kappaLeft(o), 0)
    );
    if (cents(ownReceived + olderReceived) !== out[k - 1].cashPassThrough) {
      found.push({
        rows: k,
        kind: 'cash',
        window: cents(ownReceived + olderReceived),
        pass: out[k - 1].cashPassThrough
      });
    }
    // how much of the ground the test covers
    if (row.total.balance < 0) {
      tally.credit = (tally.credit || 0) + 1;
      if (row.payments.length)
        tally.creditAndPayment = (tally.creditAndPayment || 0) + 1;
      if (row.buildingCharges.length && row.payments.length)
        tally.creditPaymentAndKappa = (tally.creditPaymentAndKappa || 0) + 1;
      if (
        row.total.grandTotal > 0 &&
        row.total.grandTotal <
          cents(row.preTaxAmounts.reduce((n, x) => n + x.amount, 0) || 1)
      )
        tally.creditLessThanRent = (tally.creditLessThanRent || 0) + 1;
    }
    if (row.total.balance > 0) tally.debt = (tally.debt || 0) + 1;
    if (!row.preTaxAmounts.length && row.buildingCharges.length)
      tally.onlyKappa = (tally.onlyKappa || 0) + 1;
    if (row.buildingCharges.some((x) => x.forTerm))
      tally.carriedShare = (tally.carriedShare || 0) + 1;
    before = out;
  }
  return found;
}

describe('the payment window is the oracle: what a month still owes, line by line, and what was received on building charges', () => {
  it('on thousands of ledgers with credits of every size, saved payments and attributions, the pass and the window agree', () => {
    const bad = [];
    const tally = {};
    let months = 0;
    for (let seed = 1; seed <= 3000; seed++) {
      const rows = windowLedger(rng(seed + 5000000));
      months += rows.length;
      const found = disagreements(rows, tally);
      if (found.length)
        bad.push({
          seed,
          rows: rows.length,
          found: found.slice(0, 3),
          ledger: rows
        });
    }
    bad.sort((a, b) => a.rows - b.rows);
    expect(months).toBeGreaterThan(8000);
    // the ground it covers: credits, payments after a credit, building charges, months with only
    // building charges, a share carried from another month, a debt carried in
    expect(tally.credit).toBeGreaterThan(1500);
    expect(tally.creditAndPayment).toBeGreaterThan(400);
    expect(tally.creditPaymentAndKappa).toBeGreaterThan(200);
    expect(tally.creditLessThanRent).toBeGreaterThan(50);
    expect(tally.onlyKappa).toBeGreaterThan(300);
    expect(tally.carriedShare).toBeGreaterThan(300);
    expect(tally.debt).toBeGreaterThan(1500);
    // the smallest disagreements, with their ledgers, are what a failure prints
    expect(bad.slice(0, 2)).toEqual([]);
    expect(bad.length).toBe(0);
  });
});

// ── CCR-14: a payment recorded AFTER a credit ────────────────────────────────────────────
// Rent 300 + a recurring building charge 60. 690 is recorded in December (330 becomes credit); on
// 15 January the landlord records 15 in the window's «Αυτόματα» way. The credit has paid January's
// rent and 30 of its building charge: the 15 can only pay the building charge (30 → 15), and the
// window shows exactly that. The server stored the allocation BEFORE the credit, naming the rent.
const ccr14 = () => {
  const rents = ccr10();
  rents[0].payments[0].allocation = alloc(
    ['rent', 300],
    ['buildingCharge', 60]
  );
  rents[0].payments[0].allocation[0].lineKey = 'preTax:0';
  rents[0].payments[0].allocation[1].lineKey = 'building:0';
  rents[1].payments = [{ ...pay(15, alloc(['rent', 15])), date: '15/01/2027' }];
  rents[1].payments[0].allocation[0].lineKey = 'preTax:0';
  rents[1].total.payment = 15;
  return rents;
};

describe('CCR-14: money that arrives after a credit finds the credit has paid the rent', () => {
  it('the 15 pays the building charge: no rent received, the building charge left 15', () => {
    const [dec, jan] = incomeParts(ccr14(), termOf(2027, 1));
    expect(jan.payments).toEqual([15]);
    expect(jan.cashPassThrough).toBe(15);
    expect(jan.leftPassThrough).toBe(15);
    expect(jan.left).toMatchObject({ rent: 0, buildingCharge: 15 });
    expect(jan.duePassThrough).toBe(30);
    // the credit December's money made: 30 of it went on January's building charge
    expect(dec.cashPassThrough).toBe(90);
  });

  it('the payment window reads January the same way', () => {
    const rents = ccr14();
    const w = windowRow(rents[1]);
    expect(byKind(owedLinesOf(w, w.payments))).toMatchObject({
      rent: 0,
      buildingCharge: 15
    });
  });

  describe('on the screens', () => {
    beforeEach(() => {
      setClock('2027-01-15T10:00:00Z');
      db = { tenants: [], buildings: [] };
      db.tenants = [
        tenantOf({
          name: 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ',
          rents: ccr14(),
          rent: 300,
          begin: '2026-12-01'
        })
      ];
      db.buildings = buildingsFor(db.tenants);
    });

    it('the year bars: January reads 0 of 0 for rent; whole 15 paid of 30', () => {
      const [jan] = M.dashboard
        ._computeRevenues(
          db.tenants,
          M.moment.utc('2027-01-01'),
          M.moment.utc('2027-12-31'),
          M.moment.utc('2027-01-15')
        )
        .filter((m) => m.month === '012027');
      const [row] = jan.tenants;
      expect([row.paid, row.due, row.incomePaid, row.incomeDue]).toEqual([
        15, 30, 0, 0
      ]);
      expect([jan.incomePaid, jan.incomeNotPaid]).toEqual([0, 0]);
    });

    it('the tile: no income comes of the 15', async () => {
      const d = await dashboardOf();
      expect(d.overview.totalYearRevenues).toBe(0);
    });

    it('«Επισκόπηση» 2027: no income; the building charges received 15, owed 15; the tenant owes 15', async () => {
      const o = await overviewOf(2027);
      expect(o.totals.income).toBe(0);
      expect(o.totals.incomeOwed).toBe(0);
      expect(o.totals.passThrough).toEqual({
        received: 15,
        owed: 15,
        estimate: 0
      });
      expect(o.monthly[0].income).toBe(0);
      expect(o.arrears).toEqual([{ name: 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ', owed: 15 }]);
    });

    it('the building bar: no rent received, grey 15 / 30', async () => {
      const [b] = await buildingsOf();
      expect(b.tenantRentYTD).toEqual({
        collected: 0,
        owed: 0,
        passThrough: { collected: 15, owed: 15 }
      });
    });
  });
});
