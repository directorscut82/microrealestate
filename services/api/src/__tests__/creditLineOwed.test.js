/* eslint-env node, jest */
/**
 * L1B-OWED: a NEGATIVE building line on a rent (a credit: a building's bill fell after the
 * month it is for had closed) is no line to pay. The server's owed lines
 * (managers/rentmanager.ts `_computeOwedLines`, which the auto-spread of a payment and the
 * express payment read) and the payment window's (webapps/landlord/src/utils/paymentAllocation.js
 * `_ownLines`, read by `computeOwedLines`, `listsWholeBill` and `owedLinesOf`) take the sum of
 * a month's negative expense lines off its positive expense lines in stored order; a line
 * brought to 0 is not listed; a repair line is never a credit. What the expense lines cannot
 * absorb (the excess) is read as a CARRIED credit is read on each side (D-8): the server takes
 * it off no line; the window off its other own lines in the order a payment fills them, then
 * off the previous balance, and on a month that bills VAT off no line. The express payment
 * never records more than the month's total due. Before this, the server listed
 * 320 owed for a bill of 304 and the window asked for 16 € the tenant did not owe.
 *
 * ONE table for both sides: fixtures/creditLine.cases.json, read by the landlord's
 * creditLineOwed.test.js too. Where the two sides differ on purpose (a carried credit, and the
 * excess of a credit line, are taken off in the window only; the window has no VAT line) the table says
 * what each lists.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import { orgMonthStart } from './fixtures/orgMonth.js';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const {
  cases: CASES,
  expressCases: EXPRESS_CASES,
  vatCases: VAT_CASES,
  notWholeCases: NOT_WHOLE_CASES,
  subCentCreditCases: SUB_CENT_CASES
} = JSON.parse(
  fs.readFileSync(path.join(HERE, 'fixtures/creditLine.cases.json'), 'utf8')
);

let R;
let FD;
let W;
let drawer;
let Contract;
let dashboardManager;
let TENANT;
let BUILDING;
const writes = [];

// A database, as far as these tests go: a read hands out a copy, a write stores one.
const copy = (value) =>
  value instanceof Date
    ? new Date(value.getTime())
    : Array.isArray(value)
      ? value.map(copy)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, copy(v)])
          )
        : value;

beforeAll(async () => {
  const real = await import('@microrealestate/common');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    ...real,
    Collections: {
      ...(real.Collections || {}),
      Tenant: {
        find: () => ({ lean: async () => [copy(TENANT)] }),
        findOne: () => ({ lean: async () => copy(TENANT) }),
        findOneAndUpdate: (query, update) => {
          TENANT = { ...TENANT, rents: copy(update?.$set?.rents || TENANT.rents) };
          writes.push(copy(TENANT.rents));
          return { lean: async () => copy(TENANT) };
        }
      },
      Building: {
        find: () => ({ lean: async () => [copy(BUILDING)] })
      }
    },
    // `...real` would leave the real Service singleton in place (see the mock-factory
    // note in test-running-guide.md); same override as the suites next to this one.
    Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) }
  }));
  R = await import('../managers/rentmanager.js');
  FD = await import('../managers/frontdata.js');
  Contract = await import('../managers/contract.js');
  dashboardManager = await import('../managers/dashboardmanager.js');
  const PM = await import(
    '../../../../webapps/landlord/src/utils/paymentAllocation.js'
  );
  W = { ...(PM.default || {}), ...PM };
  const EO = await import('../../../../webapps/landlord/src/utils/expressOwed.js');
  drawer = (EO.default && EO.default.expressOwed) || EO.expressOwed;
});

beforeEach(() => {
  writes.length = 0;
});

const amounts = (lines) => lines.map((l) => [l.lineKey, l.amount]);
const amounts_ = amounts;
const spread = (allocation) => allocation.map((a) => [a.lineKey, a.amount]);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const total = (lines) => r2(lines.reduce((s, l) => s + (Number(l.amount) || 0), 0));
const ROW_FIELDS = [
  'balance',
  'totalToPay',
  'vatAmount',
  'extracharge',
  'preTaxAmounts',
  'charges',
  'buildingCharges',
  'discounts',
  'debts',
  'payments'
];
const pick = (row) => Object.fromEntries(ROW_FIELDS.map((k) => [k, row[k]]));

describe('the table: the owed lines of a rent holding a credit line (server)', () => {
  it.each(CASES.map((c) => [c.name, c]))('server lines: %s', (_name, c) => {
    expect(amounts(R._computeOwedLines(copy(c.stored)))).toEqual(c.server);
  });

  it.each(CASES.filter((c) => c.pays).map((c) => [c.name, c]))(
    'server attribution of a payment: %s',
    (_name, c) => {
      for (const p of c.pays) {
        expect(
          spread(R._computeAutoSpreadLines(p.amount, R._computeOwedLines(copy(c.stored))))
        ).toEqual(p.server);
      }
    }
  );

  it.each(
    CASES.filter((c) => c.full !== undefined && c.stored.total.balance >= 0).map(
      (c) => [c.name, c]
    )
  )('server: a payment of the whole bill is attributed whole: %s', (_name, c) => {
    const lines = R._computeOwedLines(copy(c.stored));
    const paid = R._computeAutoSpreadLines(c.full, lines);
    expect(total(paid)).toBe(c.full);
  });

  it.each(CASES.filter((c) => c.express).map((c) => [c.name, c]))(
    'express payment: %s',
    (_name, c) => {
      expect(R._expressNetOwed(copy(c.stored))).toEqual(c.express);
    }
  );

  it('express payment: never more than the month’s total due, in any mode, on any case', () => {
    for (const c of CASES) {
      for (const paid of [0, 30, 70]) {
        const rent = copy(c.stored);
        rent.total.payment = paid;
        const { monthlyOwed, previousOwed } = R._expressNetOwed(rent);
        const due = Math.max(0, r2(rent.total.grandTotal - paid));
        expect([c.name, paid, r2(monthlyOwed + previousOwed) <= due + 0.005]).toEqual([
          c.name,
          paid,
          true
        ]);
      }
    }
  });

  it('the window row of every case is what the api sends (frontdata.toRentData)', () => {
    for (const c of CASES) {
      expect([c.name, pick(FD.toRentData(copy(c.stored)))]).toEqual([c.name, c.row]);
    }
  });

  it('the same table read by the window here gives what the table says (both sides, one process)', () => {
    for (const c of CASES) {
      const row = FD.toRentData(copy(c.stored));
      expect([c.name, amounts(W.computeOwedLines(row))]).toEqual([c.name, c.window]);
      expect([c.name, W.listsWholeBill(row)]).toEqual([c.name, c.whole]);
    }
  });

  it('the owed amount of every line but the expense lines is unchanged, so a spread reaches the later lines sooner', () => {
    // 300 + 20 − 16 + a repair of 30, 330 paid: the main branch spreads expense 20 /
    // repair 10 (its lines are 300, 20, 30); now 300, 4, 30, so expense 4 / repair 26
    const rent = copy(CASES[0].stored);
    rent.buildingCharges.push({ description: 'Επισκευή στέγης', amount: 30, type: 'repair' });
    expect(spread(R._computeAutoSpreadLines(330, R._computeOwedLines(rent)))).toEqual([
      ['preTax:0', 300],
      ['building:0', 4],
      ['building:2', 26]
    ]);
  });

  it('the table holds every case of the order', () => {
    for (const k of ['(a)', '(b)', '(c)', '(d)', '(e)', '(f)', '(g)']) {
      expect(CASES.some((c) => c.name.startsWith(k))).toBe(true);
    }
  });
});

// ── 20.000 generated rents ────────────────────────────────────────────────────────────
// A small seeded generator: every run sees the same rents.
function generator(seed) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const cents = (max) => Math.floor(next() * max * 100) / 100;
  const chance = (p) => next() < p;
  const pickOf = (list) => list[Math.floor(next() * list.length)];
  return { cents, chance, pickOf };
}

function randomRent(g, { negative, vat = false }) {
  const pre = Array.from({ length: g.pickOf([0, 1, 1, 1, 2]) }, () => ({
    description: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    amount: g.chance(0.1) ? 0 : g.cents(900)
  }));
  const charges = Array.from({ length: g.pickOf([0, 0, 1, 2]) }, () => ({
    description: 'Θέση',
    amount: g.cents(80)
  }));
  const building = Array.from({ length: g.pickOf([0, 1, 2, 3, 4, 5]) }, (_, i) => {
    const isRepair = g.chance(0.2);
    const carried = g.chance(0.3);
    let amount = g.cents(200);
    if (negative && !isRepair && g.chance(0.4)) amount = -g.cents(g.pickOf([30, 300, 1500]));
    if (negative && isRepair && g.chance(0.05)) amount = -g.cents(50);
    return {
      description: isRepair ? 'Επισκευή' : 'Κοινόχρηστα',
      amount,
      type: isRepair ? 'repair' : g.pickOf(['water_common', 'electricity_common', undefined]),
      buildingName: 'ΟΔΟΣ ΑΛΦΑ 1',
      ...(isRepair ? {} : { propertyId: 'p1', expenseId: `e${i}`, fromRow: true }),
      ...(carried && !isRepair ? { forTerm: 2026100100 } : {})
    };
  });
  const debts = g.chance(0.25) ? [{ description: 'Χρέωση', amount: g.cents(60) }] : [];
  const discounts = Array.from({ length: g.pickOf([0, 0, 0, 1, 2]) }, () => ({
    origin: g.pickOf(['contract', 'settlement']),
    description: 'Έκπτωση',
    amount: g.cents(60)
  }));
  const balance = g.chance(0.4) ? 0 : g.chance(0.5) ? g.cents(600) : -g.cents(600);
  // `vat` forces a month that bills VAT without changing the draws of the others
  const vatRate = g.chance(0.3) || vat ? 0.24 : 0;
  const sum = (list) => list.reduce((t, x) => t + x.amount, 0);
  const vats = vatRate
    ? [{ origin: 'contract', description: 'Φ.Π.Α.', amount: r2(sum(pre) * vatRate), rate: vatRate }]
    : [];
  const discount = r2(sum(discounts));
  const gross = r2(sum(pre) + sum(charges) + sum(building) + sum(vats) + sum(debts));
  return {
    rent: {
      term: 2026120100,
      preTaxAmounts: pre,
      charges,
      buildingCharges: building,
      debts,
      discounts,
      vats,
      payments: [],
      total: {
        balance,
        preTaxAmount: r2(sum(pre)),
        charges: r2(sum(charges)),
        discount,
        vat: r2(sum(vats)),
        grandTotal: r2(gross - discount + balance),
        payment: 0
      }
    },
    gross,
    vatRate,
    negativeRepair: building.some((l) => l.type === 'repair' && l.amount < 0),
    negativeExpense: building.some((l) => l.type !== 'repair' && l.amount < -0.005)
  };
}

// THE SERVER'S RULE, written out on its own: every line of the month as before, the
// expense lines lowered by the month's credit lines in stored order, every other line and
// the previous balance whole (what the expense lines cannot absorb is a carried credit,
// which the server takes off no line: D-8).
function serverReference(rent) {
  const out = [];
  const balance = r2(Math.max(0, Number(rent.total.balance) || 0));
  if (balance > 0.005) out.push(['previousBalance', balance]);
  rent.preTaxAmounts.forEach((p, i) => {
    if (r2(p.amount) > 0.005) out.push([`preTax:${i}`, r2(p.amount)]);
  });
  rent.charges.forEach((c, i) => {
    if (r2(c.amount) > 0.005) out.push([`charges:${i}`, r2(c.amount)]);
  });
  const lines = Array.isArray(rent.buildingCharges) ? rent.buildingCharges : [];
  let credit = r2(
    -lines
      .filter((l) => l.type !== 'repair' && r2(l.amount) < -0.005)
      .reduce((t, l) => t + r2(l.amount), 0)
  );
  lines.forEach((l, i) => {
    let amount = r2(l.amount);
    if (amount <= 0.005) return;
    if (l.type !== 'repair') {
      const used = r2(Math.min(credit, amount));
      amount = r2(amount - used);
      credit = r2(credit - used);
    }
    if (amount > 0.005) out.push([W.buildingLineKey(l, i), amount]);
  });
  if (r2(rent.total.vat) > 0.005) out.push(['vat', r2(rent.total.vat)]);
  const extra = r2(rent.debts.reduce((t, d) => t + d.amount, 0));
  if (extra > 0.005) out.push(['extracharge', extra]);
  return out;
}

describe('20.000 generated rents with credit lines: the identity on both sides', () => {
  it('the server lists its rule; the window lists what the month still asks, and nothing once it is paid', () => {
    const g = generator(20261230);
    const seen = { negative: 0, excess: 0, excessWithDebt: 0, vat: 0, vatDue: 0, carriedCredit: 0, identity: 0, paidInFull: 0, express: 0 };
    for (let n = 0; n < 20000; n++) {
      const { rent, vatRate, negativeRepair, negativeExpense } = randomRent(g, {
        negative: true
      });
      const server = amounts(R._computeOwedLines(copy(rent)));
      const row = FD.toRentData(copy(rent));
      const window = amounts(W.computeOwedLines(row));
      const balance = rent.total.balance;
      const due = r2(rent.total.grandTotal);
      const discounts = r2(rent.discounts.reduce((t, d) => t + d.amount, 0));
      if (negativeExpense) seen.negative++;
      const positiveExpense = rent.buildingCharges
        .filter((l) => l.type !== 'repair' && l.amount > 0)
        .reduce((t, l) => t + l.amount, 0);
      const credit = -rent.buildingCharges
        .filter((l) => l.type !== 'repair' && l.amount < 0)
        .reduce((t, l) => t + l.amount, 0);
      if (credit > positiveExpense + 0.005) {
        seen.excess++;
        if (balance > 0) seen.excessWithDebt++;
      }
      if (balance < 0) seen.carriedCredit++;

      // nothing listed is 0 or below, on either side
      for (const [, amount] of [...server, ...window]) {
        expect(amount).toBeGreaterThan(0.005);
      }
      // the server: expense lines netted, every other line whole, previous balance whole
      expect([n, server]).toEqual([n, serverReference(rent)]);

      if (!vatRate && !negativeRepair) {
        // no VAT: the window's lines are what the month still asks (its lines are
        // listed before its discounts, as on the main branch), before any payment…
        seen.identity++;
        expect([n, W.listsWholeBill(row)]).toEqual([n, true]);
        expect([n, total(window.map(([, amount]) => ({ amount })))]).toEqual([
          n,
          Math.max(0, r2(due + discounts))
        ]);
        // …and nothing once the month is paid in full, attributed or not
        if (discounts === 0 && due > 0.005) {
          seen.paidInFull++;
          const spread = W.autoSpreadAllocation(due, W.owedLinesOf(row, []));
          for (const saved of [[{ amount: due, allocation: spread }], [{ amount: due }]]) {
            expect([n, total(W.owedLinesOf(row, saved))]).toEqual([n, 0]);
          }
        }
      }
      if (vatRate) {
        seen.vat++;
        // a month that bills VAT, before any payment: its visible lines are listed (once
        // they are paid it lists nothing though VAT may be due, as on the main branch)
        if (W.billsVat(row) && due > 0.005) {
          seen.vatDue++;
          expect([n, window.length > 0]).toEqual([n, true]);
        }
      }
      // the express payment never asks more than the month's total due
      if (negativeExpense) {
        seen.express++;
        const paid = n % 3 === 0 ? r2(Math.max(0, due) / 2) : 0;
        const r = copy(rent);
        r.total.payment = paid;
        const { monthlyOwed, previousOwed } = R._expressNetOwed(r);
        expect([n, r2(monthlyOwed + previousOwed) <= Math.max(0, r2(due - paid)) + 0.005]).toEqual([
          n,
          true
        ]);
      }
    }
    // the generator reached every kind of rent the rule is about
    expect(seen.negative).toBeGreaterThan(9000);
    expect(seen.excess).toBeGreaterThan(5000);
    expect(seen.excessWithDebt).toBeGreaterThan(1500);
    expect(seen.vatDue).toBeGreaterThan(3000);
    expect(seen.carriedCredit).toBeGreaterThan(5000);
    expect(seen.identity).toBeGreaterThan(12000);
    expect(seen.paidInFull).toBeGreaterThan(3000);
  });
});

// ── R6: a month that bills VAT reads in the window as its twin ───────────────────────────
// The twin: the same month with each expense line netted in stored order by its credit
// lines and those lines at 0 (kept in their place, so every key names the same line).
function twinOf(rent) {
  const t = copy(rent);
  const lines = Array.isArray(t.buildingCharges) ? t.buildingCharges : [];
  let credit = r2(
    -lines
      .filter((l) => l.type !== 'repair' && r2(l.amount) < -0.005)
      .reduce((s, l) => s + r2(l.amount), 0)
  );
  for (const l of lines) {
    if (l.type === 'repair') continue;
    if (r2(l.amount) < -0.005) {
      l.amount = 0;
      continue;
    }
    const used = r2(Math.min(credit, Math.max(0, r2(l.amount))));
    l.amount = r2(r2(l.amount) - used);
    credit = r2(credit - used);
  }
  return t;
}
// Saved payments attributed as the server attributes them (`_computeAutoSpreadLines` on
// its own lines, each payment on what the ones before it left).
function savedAsTheServer(rent, amounts) {
  const running = R._computeOwedLines(copy(rent));
  return amounts.map((amount) => {
    const allocation = R._computeAutoSpreadLines(amount, running);
    for (const a of allocation) {
      const line = running.find((l) => l.lineKey === a.lineKey);
      line.amount = r2(line.amount - a.amount);
    }
    return { amount, allocation };
  });
}
describe('a month that bills VAT: the window reads a credit line as the twin month without it', () => {
  it.each(VAT_CASES.map((c) => [c.name, c]))('VAT month, the server\u2019s attribution: %s', (_name, c) => {
    expect(savedAsTheServer(c.stored, c.saved.map((p) => p.amount))).toEqual(c.saved);
  });

  it('VAT twin: 20.000 generated months that bill VAT with credit lines, 0, 1 and 2 saved payments', () => {
    const g = generator(6060);
    const seen = { months: 0, compared: 0, excess: 0, nothingListed: 0 };
    for (let n = 0; seen.months < 20000; n++) {
      const { rent, negativeExpense } = randomRent(g, { negative: true, vat: true });
      const row = FD.toRentData(copy(rent));
      if (!negativeExpense || !W.billsVat(row)) continue;
      seen.months++;
      const twinRow = FD.toRentData(twinOf(rent));
      const due = Math.max(0, r2(rent.total.grandTotal));
      const amounts = [r2(due * ((n % 7) + 1) / 9), r2(due / 4) || 1];
      const positive = rent.buildingCharges.filter((l) => l.type !== 'repair' && l.amount > 0).reduce((t, l) => t + l.amount, 0);
      const credit = -rent.buildingCharges.filter((l) => l.type !== 'repair' && l.amount < 0).reduce((t, l) => t + l.amount, 0);
      if (credit > positive + 0.005) seen.excess++;
      for (const k of [0, 1, 2]) {
        const saved = savedAsTheServer(rent, amounts.slice(0, k));
        const got = amounts_(W.owedLinesOf(copy(row), copy(saved)));
        expect([n, k, got]).toEqual([n, k, amounts_(W.owedLinesOf(copy(twinRow), copy(saved)))]);
        seen.compared++;
        if (k > 0 && got.every(([, a]) => a <= 0.005)) seen.nothingListed++;
      }
    }
    expect(seen.compared).toBe(60000);
    expect(seen.excess).toBeGreaterThan(5000);
    expect(seen.nothingListed).toBeGreaterThan(100);
  });
});

// ── R7: the excess is taken off the window's lines only where they hold the whole bill ─
// (the condition under which a carried credit is taken off them). Any other month reads
// as its twin, whatever makes it not whole.
const NOT_WHOLE = {
  // the contract's VAT
  contractVat: (g) => randomRent(g, { negative: true, vat: true }).rent,
  // VAT on the extra charge only, with the contract's entry beside it or without one
  settlementVat: (g, withContract) => {
    const { rent } = randomRent(g, { negative: true });
    const debt = rent.debts.length ? rent.debts[0].amount : r2(1 + (rent.total.preTaxAmount % 50));
    if (!rent.debts.length) rent.debts = [{ description: 'Χρέωση', amount: debt }];
    const vat = r2(debt * 0.24);
    const pre = r2(rent.preTaxAmounts.reduce((t, p) => t + p.amount, 0));
    const contract = r2(pre * 0.24);
    rent.vats = [
      ...(withContract ? [{ origin: 'contract', description: 'Φ.Π.Α.', amount: contract, rate: 0.24 }] : []),
      { origin: 'settlement', description: 'Φ.Π.Α. χρέωσης', amount: vat, rate: 0.24 }
    ];
    const discount = r2(rent.discounts.reduce((t, d) => t + d.amount, 0));
    const gross = r2(pre + rent.charges.reduce((t, c) => t + c.amount, 0) + rent.buildingCharges.reduce((t, l) => t + l.amount, 0) + rent.debts.reduce((t, d) => t + d.amount, 0) + (withContract ? contract : 0) + vat);
    rent.total.vat = r2((withContract ? contract : 0) + vat);
    rent.total.grandTotal = r2(gross - discount + rent.total.balance);
    return rent;
  }
};
const ROW_BREAKS = {
  none: (row) => row,
  totalNotAFigure: (row) => ({ ...row, totalToPay: 'x' }),
  balanceMissing: (row) => {
    const { balance: _balance, ...rest } = row;
    return rest;
  }
};
describe('R7: a month whose lines are not its whole bill reads as its twin; a whole one asks exactly what it owes', () => {
  it.each(NOT_WHOLE_CASES.map((c) => [c.name, c]))('not whole, the row the api sends: %s', (_name, c) => {
    const row = FD.toRentData(copy(c.stored));
    expect(Object.fromEntries(Object.keys(c.row).map((k) => [k, row[k]]))).toEqual(c.row);
  });

  it('not whole: the reviewer\u2019s month is what the engine stores (rent 0 on a VAT lease, 20 \u2212 31,40, an extra charge of 10)', () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] }).setSystemTime(new Date('2026-12-15T12:00:00Z'));
    try {
      const charge = (id, amount) => ({ _id: id, term: 2026120100, amount, inputAmount: amount, description: 'Κοινόχρηστο Ρεύμα', expenseId: 'power', repairId: null, carry: true });
      const b = { ...building([charge('r1', 20), charge('r2', -31.4)]) };
      b.units[0].propertyId = 'p1';
      const props = [{ propertyId: 'p1', rent: 0, expenses: [], entryDate: new Date('2026-12-01T00:00:00Z'), exitDate: new Date('2027-11-30T23:59:59Z'), property: { name: 'ΔΟΚΙΜΗ ΑΛΦΑ Δ1', price: 0 } }];
      const c = Contract.create({ begin: Date.parse('2026-12-01T00:00:00Z'), end: Date.parse('2027-11-30T23:59:59Z'), frequency: 'months', properties: props, buildings: [b], vatRate: 0.24 });
      const paid = Contract.payTerm(c, '2026120100', { payments: [], discounts: [], debts: [{ origin: 'settlement', description: 'Επιπλέον χρέωση', amount: 10 }] });
      const m = paid.rents.find((r) => r.term === 2026120100);
      const control = NOT_WHOLE_CASES.find((x) => x.whole).stored;
      expect([m.vats, m.total.grandTotal, m.buildingCharges.map((l) => l.amount), m.debts]).toEqual([
        control.vats,
        control.total.grandTotal,
        control.buildingCharges.map((l) => l.amount),
        control.debts
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('not-whole twin: 20.000 generated months that are not whole for any reason, 0, 1 and 2 saved payments', () => {
    const g = generator(7070);
    const kinds = [
      ['contractVat', (x) => NOT_WHOLE.contractVat(x), 'none'],
      ['settlementVatWithContract', (x) => NOT_WHOLE.settlementVat(x, true), 'none'],
      ['settlementVatWithoutContract', (x) => NOT_WHOLE.settlementVat(x, false), 'none'],
      ['totalNotAFigure', (x) => randomRent(x, { negative: true }).rent, 'totalNotAFigure'],
      ['balanceMissing', (x) => randomRent(x, { negative: true }).rent, 'balanceMissing']
    ];
    const seen = { months: 0, compared: 0, absorbed: 0, excess: 0 };
    const byKind = {};
    for (let n = 0; seen.months < 20000; n++) {
      const [kind, make, brk] = kinds[n % kinds.length];
      const rent = make(g);
      const credit = -rent.buildingCharges.filter((l) => l.type !== 'repair' && r2(l.amount) < -0.005).reduce((t, l) => t + r2(l.amount), 0);
      if (credit <= 0.005) continue;
      const row = ROW_BREAKS[brk](FD.toRentData(copy(rent)));
      if (W.listsWholeBill(copy(row))) continue;
      const twinRow = ROW_BREAKS[brk](FD.toRentData(twinOf(rent)));
      seen.months++;
      byKind[kind] = (byKind[kind] || 0) + 1;
      const positive = rent.buildingCharges.filter((l) => l.type !== 'repair' && l.amount > 0).reduce((t, l) => t + l.amount, 0);
      if (credit > positive + 0.005) seen.excess++;
      else seen.absorbed++;
      const due = Math.max(0, r2(rent.total.grandTotal));
      const paid = [r2(due * ((n % 7) + 1) / 9) || 1, r2(due / 4) || 1];
      for (const k of [0, 1, 2]) {
        const saved = savedAsTheServer(rent, paid.slice(0, k));
        expect([n, kind, k, amounts_(W.owedLinesOf(copy(row), copy(saved)))]).toEqual([n, kind, k, amounts_(W.owedLinesOf(copy(twinRow), copy(saved)))]);
        seen.compared++;
      }
    }
    expect(seen.compared).toBe(60000);
    expect(seen.excess).toBeGreaterThan(5000);
    expect(seen.absorbed).toBeGreaterThan(3000);
    for (const [kind] of kinds) expect([kind, (byKind[kind] || 0) > 1000]).toEqual([kind, true]);
  });

  it('whole months with an excess: 20.000, the lines are what the month still asks, before and after each saved payment', () => {
    const g = generator(8080);
    const seen = { months: 0, withDebt: 0, paidOut: 0 };
    for (let n = 0; seen.months < 20000; n++) {
      const { rent, vatRate, negativeRepair } = randomRent(g, { negative: true });
      if (vatRate || negativeRepair) continue;
      const positive = rent.buildingCharges.filter((l) => l.type !== 'repair' && l.amount > 0).reduce((t, l) => t + l.amount, 0);
      const credit = -rent.buildingCharges.filter((l) => l.type !== 'repair' && l.amount < 0).reduce((t, l) => t + l.amount, 0);
      if (credit <= positive + 0.005) continue;
      const row = FD.toRentData(copy(rent));
      expect([n, W.listsWholeBill(copy(row))]).toEqual([n, true]);
      seen.months++;
      if (rent.total.balance > 0) seen.withDebt++;
      const discounts = r2(rent.discounts.reduce((t, d) => t + d.amount, 0));
      const before = Math.max(0, r2(rent.total.grandTotal + discounts));
      const due = Math.max(0, r2(rent.total.grandTotal));
      const paid = [r2(due / 3) || 1, r2(due / 2) || 1];
      for (const k of [0, 1, 2]) {
        const saved = savedAsTheServer(rent, paid.slice(0, k));
        const sumPaid = r2(paid.slice(0, k).reduce((t, a) => t + a, 0));
        const listed = total(W.owedLinesOf(copy(row), copy(saved)));
        expect([n, k, listed]).toEqual([n, k, Math.max(0, r2(before - sumPaid))]);
        if (k > 0 && listed === 0) seen.paidOut++;
      }
    }
    expect(seen.withDebt).toBeGreaterThan(3000);
    expect(seen.paidOut).toBeGreaterThan(1000);
  });
});

// R9: a sub-cent rent (none is stored) reads its ROUNDED lines against the ROUNDED total
// the screen shows: a cent apart here (9,99 beside 10,00), as such a rent can be on the main
// branch too. The server's express figure is the drawer's.
describe('a sub-cent rent with a credit line, pinned as what it is', () => {
  it.each(SUB_CENT_CASES.map((c) => [c.name, c]))('sub-cent rent, server and api row: %s', (_name, c) => {
    expect(R._expressNetOwed(copy(c.stored))).toEqual(c.express);
    expect(drawerOf(c.stored)).toEqual(c.express);
    const row = FD.toRentData(copy(c.stored));
    expect(Object.fromEntries(Object.keys(c.row).map((k) => [k, row[k]]))).toEqual(c.row);
    expect(amounts(W.computeOwedLines(row))).toEqual(c.window);
    expect(Object.fromEntries(Object.keys(c.expressRow).map((k) => [k, row[k]]))).toEqual(c.expressRow);
  });
});

// ── R3b: the express payment, the server's figure and the drawer's ───────────────────────
// The server records `_expressNetOwed`; the drawer (utils/expressOwed.js) offers what it
// reads of the row the api returns (frontdata.toRentData). The two must be the same figure.
const drawerOf = (rent) => {
  const { monthly, carry } = drawer(FD.toRentData(copy(rent)));
  return { monthlyOwed: monthly, previousOwed: carry };
};
describe('the express payment: the server records what the drawer offers', () => {
  it.each(EXPRESS_CASES.map((c) => [c.name, c]))('express, server and drawer: %s', (_name, c) => {
    expect(R._expressNetOwed(copy(c.stored))).toEqual(c.express);
    expect(drawerOf(c.stored)).toEqual(c.express);
    const row = FD.toRentData(copy(c.stored));
    expect(Object.fromEntries(Object.keys(c.row).map((k) => [k, row[k]]))).toEqual(c.row);
  });

  it('express, server and drawer: 20.000 generated rents with credit lines and 20.000 without', () => {
    const seen = { withCredit: 0, without: 0, capped: 0 };
    for (const negative of [true, false]) {
      const g = generator(negative ? 3101 : 3102);
      for (let n = 0; negative ? seen.withCredit < 20000 : n < 20000; n++) {
        const { rent, negativeExpense } = randomRent(g, { negative });
        if (negative && !negativeExpense) continue;
        const due = r2(rent.total.grandTotal);
        rent.total.payment = n % 3 === 0 ? 0 : n % 3 === 1 ? r2(Math.max(0, due) / 3) : 30;
        const server = R._expressNetOwed(copy(rent));
        expect([n, drawerOf(rent)]).toEqual([n, server]);
        if (negative) {
          seen.withCredit++;
          if (rent.total.balance > 0 && server.previousOwed < r2(rent.total.balance - rent.total.payment)) seen.capped++;
        } else seen.without++;
      }
    }
    expect(seen.withCredit).toBe(20000);
    expect(seen.without).toBe(20000);
    expect(seen.capped).toBeGreaterThan(300);
  });
});

// ── the real save path: the engine, `updateByTerm`, the dashboard ────────────────────────
const m0 = orgMonthStart();
const termOf = (mo) => Number(`${mo.format('YYYYMM')}0100`);
const CURRENT = termOf(m0);
const TODAY = m0.format('DD/MM/YYYY');
const TID = '507f1f77bcf86cd799439011';
const BEGIN = m0.clone().subtract(3, 'months');
const END = m0.clone().add(8, 'months').endOf('month');

const expense = (id, name, type) => ({
  _id: id,
  name,
  type,
  amount: 0,
  allocationMethod: 'general_thousandths',
  isRecurring: true,
  startTerm: 2020010100,
  customAllocations: []
});
const unitRow = (id, amount) => ({
  _id: id,
  term: CURRENT,
  amount,
  inputAmount: amount,
  description: 'Κοινόχρηστο Ρεύμα',
  expenseId: 'power',
  repairId: null,
  carry: true
});
const building = (rows) => ({
  _id: 'b1',
  name: 'ΟΔΟΣ ΑΛΦΑ 1',
  units: [
    {
      _id: 'u1',
      propertyId: 'prop1',
      isManaged: true,
      surface: 80,
      generalThousandths: 1000,
      heatingThousandths: 0,
      elevatorThousandths: 0,
      owners: [],
      monthlyCharges: rows
    }
  ],
  expenses: [expense('power', 'Κοινόχρηστο Ρεύμα', 'electricity_common')],
  repairs: [],
  contractors: []
});
const properties = () => [
  {
    propertyId: 'prop1',
    rent: 300,
    expenses: [],
    entryDate: BEGIN.toDate(),
    exitDate: END.toDate(),
    property: { name: 'ΔΟΚΙΜΗ ΑΛΦΑ Δ1', price: 300 }
  }
];
// Today the only way the code writes a negative line is a unit's row below 0 (the
// engine to come writes a credit for a closed month): the month then holds 20 and −16.
const POWER_20 = unitRow('row-1', 20);
const CREDIT_16 = unitRow('row-2', -16);

// The tenant as the database holds it: the ledger the real engine gives, every month
// before this one paid, recomputed with the building's rows and the payments saved on
// this month (as a building save recomputes the tenant).
function tenantWith(rows, payments = undefined) {
  BUILDING = building(rows);
  let contract = Contract.create({
    begin: BEGIN.toDate(),
    end: END.toDate(),
    frequency: 'months',
    properties: properties(),
    buildings: [building([])],
    autoPayThroughTerm: CURRENT
  });
  delete contract.autoPayThroughTerm;
  contract = Contract.update(contract, {
    properties: properties(),
    buildings: [building(rows)]
  });
  if (payments) {
    contract.rents.find((r) => r.term === CURRENT).payments = copy(payments);
  }
  return {
    _id: TID,
    __v: 3,
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    frequency: 'months',
    beginDate: BEGIN.toDate(),
    endDate: END.toDate(),
    discount: 0,
    properties: properties(),
    rents: contract.rents,
    contacts: [{ email: 'alfa@example.com' }]
  };
}

const response = () => {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
};
async function save(payments) {
  await R.updateByTerm(
    {
      realm: { _id: 'r1' },
      headers: {},
      params: { id: TID, term: String(CURRENT) },
      body: { _id: TID, payments }
    },
    response()
  );
}
const month = () => TENANT.rents.find((r) => r.term === CURRENT);
const storedPayments = () => copy(month().payments);
const allocations = () => month().payments.map((p) => [p.amount, spread(p.allocation)]);
const cash = (amount) => ({ amount, date: TODAY, type: 'cash', reference: '' });
const dashboard = () => dashboardManager._computePaidByBucket(month());

describe('the real save path with a credit line on the month', () => {
  it('the engine bills 300 + 20 − 16 = 304, and the server lists 300 and 4', () => {
    TENANT = tenantWith([POWER_20, CREDIT_16]);
    expect(month().buildingCharges.map((l) => l.amount)).toEqual([20, -16]);
    expect(month().total.grandTotal).toBe(304);
    expect(amounts(R._computeOwedLines(month()))).toEqual([
      ['preTax:0', 300],
      ['building:0', 4]
    ]);
  });

  it('a full payment of 304 is attributed 300 + 4, the month is paid and the window owes nothing', async () => {
    TENANT = tenantWith([POWER_20, CREDIT_16]);
    await save([cash(304)]);
    expect(allocations()).toEqual([[304, [['preTax:0', 300], ['building:0', 4]]]]);
    expect(month().total.payment).toBe(304);
    const row = FD.toRentData(month());
    expect(row.status).toBe('paid');
    expect(W.listsWholeBill(row)).toBe(true);
    expect(total(W.owedLinesOf(row, row.payments))).toBe(0);
    expect(dashboard()).toEqual({ rent: 300, 'building:electricity_common': 4 });
  });

  it('a part payment of 100 is attributed to the rent, the rest is 200 + 4 on both sides', async () => {
    TENANT = tenantWith([POWER_20, CREDIT_16]);
    await save([cash(100)]);
    expect(allocations()).toEqual([[100, [['preTax:0', 100]]]]);
    const row = FD.toRentData(month());
    expect(amounts(W.owedLinesOf(row, row.payments))).toEqual([
      ['preTax:0', 200],
      ['building:0', 4]
    ]);
    await save([...storedPayments(), cash(204)]);
    expect(allocations()[1]).toEqual([204, [['preTax:0', 200], ['building:0', 4]]]);
    expect(FD.toRentData(month()).status).toBe('paid');
  });
});

// D-8: the dashboard sums the STORED attributions, so a month can read differently
// depending on whether money arrived before or after the month was re-priced. A credit
// line that arrives on an open month already partly paid is such a re-pricing: it reads
// exactly as the same expense LOWERED from 20 to 4 reads today, in either order of events.
describe('the dashboard and the order of events', () => {
  // `first`: the payment before the change, the change, then the rest of the bill (if any);
  // or the change first, then the same payments.
  async function run({ before, after, part }) {
    TENANT = tenantWith(before);
    await save([cash(part)]);
    TENANT = tenantWith(after, storedPayments());
    const rest = r2(month().total.grandTotal - part);
    if (rest > 0.005) await save([...storedPayments(), cash(rest)]);
    const payFirst = dashboard();

    TENANT = tenantWith(after);
    await save([cash(part)]);
    if (rest > 0.005) await save([...storedPayments(), cash(rest)]);
    const changeFirst = dashboard();
    return { payFirst, changeFirst };
  }
  const reads = (rent, power) => ({ rent, 'building:electricity_common': power });

  it.each([
    [
      'a credit line, after 100 paid',
      { before: [POWER_20], after: [POWER_20, CREDIT_16], part: 100 },
      reads(300, 4),
      reads(300, 4)
    ],
    [
      'a credit line, after 312 paid (the payment had reached the expense line)',
      { before: [POWER_20], after: [POWER_20, CREDIT_16], part: 312 },
      reads(300, 12),
      reads(300, 4)
    ],
    [
      'TODAY’S exposure: the figure lowered to 4, after 100 paid',
      { before: [POWER_20], after: [unitRow('row-1', 4)], part: 100 },
      reads(300, 4),
      reads(300, 4)
    ],
    [
      'TODAY’S exposure: the figure lowered to 4, after 312 paid',
      { before: [POWER_20], after: [unitRow('row-1', 4)], part: 312 },
      reads(300, 12),
      reads(300, 4)
    ],
    [
      'TODAY’S exposure: the figure raised to 36, after 312 paid',
      { before: [POWER_20], after: [unitRow('row-1', 36)], part: 312 },
      reads(300, 36),
      reads(300, 36)
    ],
    // the reviewer's case: a credit of 50 against an expense of 20 beside a rent of 300.
    // What the expense line cannot absorb is a carried credit and lowers no line on
    // the server, so the rent reads the same in both orders (as on the main branch).
    [
      'a credit of 50 against 20 + 300, after 300 paid',
      { before: [POWER_20], after: [POWER_20, unitRow('row-2', -50)], part: 300 },
      { rent: 300 },
      { rent: 300 }
    ],
    [
      'a credit of 50 against 20 + 300, after 100 paid and the rest',
      { before: [POWER_20], after: [POWER_20, unitRow('row-2', -50)], part: 100 },
      { rent: 270 },
      { rent: 270 }
    ],
    [
      'a credit of 50 against 20 + 300, after 312 paid (the payment had reached the expense line)',
      { before: [POWER_20], after: [POWER_20, unitRow('row-2', -50)], part: 312 },
      reads(300, 12),
      { rent: 300 }
    ]
  ])('%s', async (_name, events, payFirst, changeFirst) => {
    expect(await run(events)).toEqual({ payFirst, changeFirst });
  });
});
