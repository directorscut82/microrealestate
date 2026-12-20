/* eslint-env node, jest */
/**
 * OV2 — an owner's extra on one charge pays his older unpaid charges in the same building.
 *
 * The landlord's example: November's charge 100 is unpaid; December's was 100, he paid 100 on it,
 * and December was then saved again at 50. He has paid 100 for charges worth 150, so he owes 50.
 * Every screen said 100 (and in January, with January's 30, the statement asked for 130 where 80 is
 * owed): the 50 above December's worth counted for nothing.
 *
 * The rule, for ONE owner and ONE building, his lines walked month by month, oldest first, up to a
 * month U:
 *   1. own obligation first, exactly as before (the credit-row group of netOwnerChargeOutstanding);
 *   2. what a month's lines then hold above their worth pays his unpaid lines of the same building
 *      of that month or an earlier one, oldest month first;
 *   3. what is left at the end of that month is carried: it pays his unpaid lines of the same
 *      building of the later months, up to U (order CARRY);
 *   4. never to another building, never to another owner;
 *   5. lines of a month after U neither give nor receive.
 * U is the organisation's month for the list, the page, the card, the window and the export; for the
 * statement's page of month M the walk stops at M−1; for the rows of requested months, at the last
 * one. Σ of the remainders of his lines of months ≤ M, settled up to M, = max(0, B_b(M)), with
 * B_b(M) = Σ over his lines of months ≤ M in building b of (amount − cash).
 *
 * Every surface is driven through its real function; only the collections are replaced. The code
 * before this order is in fixtures/ownermanager.ov1.ts / ownerstatement.ov1.ts, verbatim: the walk
 * moves no cash, and where no extra meets an unpaid line every answer is that code's.
 * Synthetic data only: ΔΟΚΙΜΗ names, tax numbers of the 9990000xx band.
 */
import { jest } from '@jest/globals';
import fs from 'node:fs';
import i18n from 'i18n';
import { Collections, OwnerStatement, Service } from '@microrealestate/common';
import * as OwnerManager from '../managers/ownermanager.ts';
import * as Accounting from '../managers/accountingmanager.ts';
import * as StatementData from '../../../pdfgenerator/data/owner_statement/index.js';
import * as Frozen from './fixtures/ownermanager.ov1.ts';
import * as FrozenStatement from './fixtures/ownerstatement.ov1.ts';
import {
  TERMS,
  makeOccupied,
  makeRng,
  makeWorld
} from './fixtures/ownerRandomWorld.js';

const REALM_ID = 'aaaaaaaaaaaaaaaaaaaa0001';
const REALM = {
  _id: REALM_ID,
  name: 'ΔΟΚΙΜΗ ΟΡΓΑΝΙΣΜΟΣ',
  isCompany: false,
  locale: 'en',
  currency: 'EUR',
  contacts: [{ name: 'ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ', phone1: '6900000000', email: '' }],
  addresses: []
};
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const SEP = termOf(2026, 9);
const OCT = termOf(2026, 10);
const NOV = termOf(2026, 11);
const DEC = termOf(2026, 12);
const JAN = termOf(2027, 1);

// ── the clock: only `Date` moves ───────────────────────────────────────────────────────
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
const at = (iso) =>
  jest.useFakeTimers({ now: new Date(iso), doNotFake: ALL_BUT_DATE });
// «Dec» = 19/12/2026, «Jan» = 15/01/2027, at 12:00 in Athens
const atDec = () => at('2026-12-19T10:00:00Z');
const atJan = () => at('2027-01-15T10:00:00Z');

// ── the collections ────────────────────────────────────────────────────────────────────
const ORIGINAL = {};
let docs = [];
let tenants = [];
beforeAll(() => {
  const REAL_EN = JSON.parse(
    fs.readFileSync(new URL('../locales/en.json', import.meta.url))
  );
  i18n.configure({
    locales: ['en'],
    defaultLocale: 'en',
    objectNotation: false,
    updateFiles: false,
    syncFiles: false,
    staticCatalog: { en: REAL_EN }
  });
  ORIGINAL.realm = Collections.Realm.findById;
  ORIGINAL.building = Collections.Building.find;
  ORIGINAL.tenant = Collections.Tenant.find;
  ORIGINAL.property = Collections.Property.find;
  ORIGINAL.service = Service.getInstance;
  Collections.Realm.findById = () => ({ lean: async () => REALM });
  Collections.Building.find = () => ({
    lean: async () => docs.map((d) => d.toObject()),
    then: (resolve, reject) => Promise.resolve(docs).then(resolve, reject)
  });
  Collections.Tenant.find = () => ({ lean: async () => tenants });
  Collections.Property.find = () => ({ lean: async () => [] });
  Service.getInstance = () => ({
    envConfig: { getValues: () => ({ TEMPLATES_DIRECTORY: '/tmp/templates' }) }
  });
});
afterAll(() => {
  Collections.Realm.findById = ORIGINAL.realm;
  Collections.Building.find = ORIGINAL.building;
  Collections.Tenant.find = ORIGINAL.tenant;
  Collections.Property.find = ORIGINAL.property;
  Service.getInstance = ORIGINAL.service;
  jest.useRealTimers();
});
beforeEach(() => {
  atDec();
  docs = [];
  tenants = [];
});

// ── the fixtures ───────────────────────────────────────────────────────────────────────
const A = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000011', percentage: 100 };
const E = { name: 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ', taxId: '999000015', percentage: 50 };
const Z = { name: 'ΔΟΚΙΜΗ ΖΗΤΑ', taxId: '999000016', percentage: 50 };
const KEY = OwnerManager.ownerKeyOf(A);
const KEY_E = OwnerManager.ownerKeyOf(E);
const KEY_Z = OwnerManager.ownerKeyOf(Z);

let rowSeq = 0;
// a charge of the unit `p1` (expense `e1`), unpaid unless `payments` say otherwise
const row = (term, amount, payments = [], extra = {}) => ({
  _id: `ome${String(++rowSeq).padStart(6, '0')}`,
  expenseId: 'e1',
  source: 'owner-fixed',
  propertyId: 'p1',
  description: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
  term,
  amount,
  payments,
  paid:
    payments.reduce((s, p) => s + (Number(p.amount) || 0), 0) >=
      amount - 0.005 && amount > 0,
  ...extra
});
const cash = (amount, ownerKey = KEY) => ({
  amount,
  date: '2026-12-05',
  type: 'cash',
  ownerKey
});
const unit = (id, owners) => ({
  _id: `u-${id}`,
  propertyId: id,
  atakNumber: `AK-${id}`,
  floor: 1,
  owners
});
// a building as the database holds it: `toObject` is what the aggregation reads, the rows of the
// document itself are what `pay` writes to
function building(rows, { id = 'b1', name = 'ΚΤΙΡΙΟ ΑΛΦΑ', units } = {}) {
  const plain = {
    _id: id,
    realmId: REALM_ID,
    name,
    units: units || [unit('p1', [A])],
    expenses: [],
    repairs: [],
    ownerMonthlyExpenses: rows
  };
  const live = Object.assign(rows, {
    id: (rowId) => rows.find((r) => String(r._id) === String(rowId)) ?? null
  });
  return {
    ...plain,
    ownerMonthlyExpenses: live,
    toObject: () => JSON.parse(JSON.stringify(plain)),
    save: async () => {}
  };
}
const lean = () => docs.map((d) => d.toObject());

// the landlord's example: November 100 unpaid, December saved again at 50 after 100 was paid on it,
// January 30
const caseA = () => [
  building([row(NOV, 100), row(DEC, 50, [cash(100)]), row(JAN, 30)])
];
// (b): November was paid on November
const caseB = () => [
  building([
    row(NOV, 100, [cash(100)]),
    row(DEC, 50, [cash(100)]),
    row(JAN, 30)
  ])
];
// (c): the extra is in ΑΛΦΑ, the debt in ΒΗΤΑ
const caseC = () => [
  building([row(DEC, 50, [cash(100)]), row(JAN, 30)]),
  building([row(NOV, 100, [], { propertyId: 'p2', expenseId: 'e2' })], {
    id: 'b2',
    name: 'ΚΤΙΡΙΟ ΒΗΤΑ',
    units: [unit('p2', [A])]
  })
];
// (d): debts in two buildings
const caseD = () => [
  building([row(DEC, 30)]),
  building([row(NOV, 100, [], { propertyId: 'p2', expenseId: 'e2' })], {
    id: 'b2',
    name: 'ΚΤΙΡΙΟ ΒΗΤΑ',
    units: [unit('p2', [A])]
  })
];
// (e): an expense's fixed owner amount lowered after payment, nothing older
const caseE = () => [building([row(DEC, 50, [cash(100)])])];
// the repair cut: E 50 % + Z 50 %; the repair lowered to 40 after E paid 50 (the write path keeps
// 40 on the repair row and 10 on a credit row, both tagged E); E's own apartment p2 owes 25 of November
const repairCut = ({ withOlder = true } = {}) => [
  building(
    [
      ...(withOlder ? [row(NOV, 25, [], { propertyId: 'p2' })] : []),
      row(DEC, 40, [cash(40, KEY_E)], { source: 'repair', expenseId: 'rep1' }),
      row(DEC, 0, [cash(10, KEY_E)], {
        source: 'credit',
        expenseId: 'rep1',
        paid: true
      })
    ],
    { units: [unit('p1', [E, Z]), unit('p2', [{ ...E, percentage: 100 }])] }
  )
];

// ── the surfaces ───────────────────────────────────────────────────────────────────────
const makeRes = () => {
  const res = { json: jest.fn(), send: jest.fn(), header: jest.fn(), status: jest.fn() };
  res.header.mockReturnValue(res);
  res.status.mockReturnValue(res);
  return res;
};
const figures = (o) => ({
  paid: o.totalPaid,
  total: o.totalAmount,
  owed: o.totalOutstanding
});
/** «Ιδιοκτήτες»: { ownerKey: { paid, total, owed } } */
async function listOf(query = {}) {
  const res = makeRes();
  await OwnerManager.all({ realm: REALM, query }, res);
  return Object.fromEntries(
    res.json.mock.calls[0][0].map((o) => [o.ownerKey, figures(o)])
  );
}
/** one owner's page, as the api answers it */
async function pageOf(ownerKey = KEY) {
  const res = makeRes();
  await OwnerManager.one({ realm: REALM, params: { ownerKey } }, res);
  return res.json.mock.calls[0][0];
}
const lines = (page) =>
  page.charges.map((c) => [c.term, c.amount, c.paidAmount, c.outstanding, c.paid]);
/** the building card's owner bar */
const nowTerm = () => {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Athens' }));
  return termOf(d.getFullYear(), d.getMonth() + 1);
};
const barOf = (i, year) =>
  OwnerManager.ownerBarOfBuilding(REALM_ID, REALM, lean()[i], year, nowTerm());
/** «Καταχώρηση πληρωμής ιδιοκτήτη»: the request of the payment window */
async function pay(amount, allocation, ownerKey = KEY) {
  const res = makeRes();
  await OwnerManager.pay(
    {
      realm: REALM,
      params: { ownerKey },
      body: {
        payment: {
          amount,
          date: '19/12/2026',
          type: 'cash',
          ...(allocation ? { allocation } : {})
        }
      }
    },
    res
  );
  return res.json.mock.calls[0][0];
}
/** the statement's pages, as the PDF's data carries them: [term, Σύνολο, Προηγούμενο, Σύνολο πληρωμής, Καταβληθέν, closing] */
async function pagesOf(term, ownerKey = KEY) {
  const data = await StatementData.get({ ownerKey, term, realmId: REALM_ID });
  return data.tenant.rents.map((r) => [
    r.term,
    r.total.subTotal,
    r.total.balance,
    r.total.invoiceGrandTotal,
    r.total.payment,
    r.total.newBalance
  ]);
}
const statementOf = (terms, ownerKey = KEY) =>
  OwnerStatement.buildOwnerStatement(lean(), ownerKey, terms);
/** what an e-mail / SMS with the statement of `terms` names */
const balanceOf = (terms, ownerKey = KEY) =>
  OwnerStatement.ownerStatementBalance(
    statementOf([], ownerKey).charges,
    statementOf(terms, ownerKey).charges
  );
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December'
];
const EARLIER = 'Owed from earlier years';
/** one owner's row of the owners' export of `year`: { header: value } */
async function exportOf(year, ownerName = A.name) {
  const res = makeRes();
  await Accounting.csv.ownerSettlements(
    { realm: REALM, params: { year: String(year) } },
    res
  );
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.send.mock.calls[0][0]);
  const ws = wb.worksheets[0];
  const header = [];
  ws.getRow(1).eachCell((cell, col) => (header[col] = String(cell.value)));
  let found = null;
  ws.eachRow((r, n) => {
    if (n === 1) return;
    const cells = {};
    header.forEach((h, col) => (cells[h] = r.getCell(col).value));
    if (cells.Name === ownerName) found = cells;
  });
  return found;
}
const owedCell = (r, month) => r[`${MONTHS[month - 1]} (Owed)`] ?? null;

// ── what the code before this order answers (the frozen readers) ───────────────────────────
/** every answer of the list, the page, the statements and their pages, for one owner */
async function answersOf(ownerKey, frozen) {
  const T = nowTerm();
  const buildings = lean();
  const list = frozen
    ? Frozen._aggregateOwners(buildings, new Set(), undefined, REALM, T).get(ownerKey)
    : OwnerManager._aggregateOwners(buildings, new Set(), undefined, REALM, T).get(ownerKey);
  const S = frozen ? FrozenStatement : OwnerStatement;
  const history = S.buildOwnerStatement(buildings, ownerKey, []);
  const terms = [...new Set(history.charges.map((c) => c.term))].sort();
  const statements = terms.map((t) => S.buildOwnerStatement(buildings, ownerKey, [t]));
  return {
    figures: figures(list),
    charges: list.charges.map((c) => [c.ownerExpenseId, c.amount, c.paidAmount, c.outstanding, c.paid]),
    statements: statements.map((s) => [s.totals, s.charges.map((c) => [c.amount, c.paidAmount, c.outstanding, c.paid])]),
    all: S.buildOwnerStatement(buildings, ownerKey, terms).totals,
    pages: terms.map((t) =>
      S.ownerStatementPage(history.charges, history.charges.filter((c) => c.term === t), t)
    ),
    balances: terms.map((t, i) => S.ownerStatementBalance(history.charges, statements[i].charges)),
    balanceAll: S.ownerStatementBalance(
      history.charges,
      S.buildOwnerStatement(buildings, ownerKey, terms).charges
    )
  };
}
// The messages' balance against the frozen code's (order STB, ruling of the lead): STB splits the
// frozen signed last-page figure into what is payable (the buildings that owe) and what is credit
// (those that do not), so payable − credit is the frozen payable; `previous` is the frozen one where
// there is no credit, and payable − Σ outstanding of the chosen months where there is. Every other
// answer is compared with the frozen code as it is.
const STB_COUNTS = { creditBalances: 0 };
function expectAsFrozen(now, before) {
  const { balances, balanceAll, ...rest } = now;
  const {
    balances: frozenBalances,
    balanceAll: frozenAll,
    ...frozenRest
  } = before;
  expect(rest).toEqual(frozenRest);
  const pairs = [
    ...balances.map((b, i) => [
      b,
      frozenBalances[i],
      now.statements[i][0].outstanding
    ]),
    [balanceAll, frozenAll, now.all.outstanding]
  ];
  expect(pairs).toHaveLength(frozenBalances.length + 1);
  for (const [b, f, outstanding] of pairs)
    expectBalanceAsFrozen(b, f, outstanding);
}
function expectBalanceAsFrozen(b, f, outstanding) {
  if (f === null) {
    expect(b).toBeNull();
    return;
  }
  expect(Math.round((b.payable - b.credit) * 100) / 100).toBe(f.payable);
  if (b.credit <= 0.005) expect(b.previous).toBe(f.previous);
  else {
    STB_COUNTS.creditBalances++;
    expect(b.previous).toBe(Math.round((b.payable - outstanding) * 100) / 100);
    // each part on its own, from the last page's blocks: what the buildings that owe ask for, and
    // what the ones in credit hold (an equal amount added to both would leave the difference as it is)
    const r = (n) => Math.round(n * 100) / 100;
    expect(b.payable).toBe(
      b.blocks.reduce((s, x) => r(s + Math.max(0, x.payable)), 0)
    );
    expect(b.credit).toBe(
      b.blocks.reduce((s, x) => r(s + Math.max(0, -x.payable)), 0)
    );
    expect(b.blocks.reduce((s, x) => r(s + x.payable), 0)).toBe(f.payable);
  }
}

// ── 1. the landlord's example ──────────────────────────────────────────────────────────
describe('(a) November 100 unpaid, December 50 with 100 paid, January 30', () => {
  beforeEach(() => {
    docs = caseA();
  });

  it('19/12/2026: the list, the page, the card owe 50; November is half settled, December settled', async () => {
    expect((await listOf())[KEY]).toEqual({ paid: 100, total: 150, owed: 50 });
    const page = await pageOf();
    expect(figures(page)).toEqual({ paid: 100, total: 150, owed: 50 });
    expect(lines(page)).toEqual([
      [NOV, 100, 0, 50, false],
      [DEC, 50, 100, 0, true],
      // a month to come is listed, as before
      [JAN, 30, 0, 30, false]
    ]);
    expect(await barOf(0, 2026)).toEqual({ owed: 50, paid: 100 });
  });

  it('15/01/2027: the list, the page, the card owe 80', async () => {
    atJan();
    expect((await listOf())[KEY]).toEqual({ paid: 100, total: 180, owed: 80 });
    const page = await pageOf();
    expect(figures(page)).toEqual({ paid: 100, total: 180, owed: 80 });
    expect(lines(page)).toEqual([
      [NOV, 100, 0, 50, false],
      [DEC, 50, 100, 0, true],
      [JAN, 30, 0, 30, false]
    ]);
    expect(await barOf(0, 2027)).toEqual({ owed: 80, paid: 0 });
  });

  it('the statement: December unchanged; January 30 · 50 · 80 · 0 · 80; November alone, printed in December, 100', async () => {
    expect(await pagesOf('2026')).toEqual([
      [NOV, 100, 0, 100, 0, 100],
      [DEC, 50, 100, 150, 100, 50]
    ]);
    atJan();
    expect(await pagesOf('2026,2027')).toEqual([
      [NOV, 100, 0, 100, 0, 100],
      [DEC, 50, 100, 150, 100, 50],
      [JAN, 30, 50, 80, 0, 80]
    ]);
    expect(await pagesOf(String(JAN))).toEqual([[JAN, 30, 50, 80, 0, 80]]);
    atDec();
    const nov = statementOf([NOV]);
    expect(nov.charges.map((c) => c.outstanding)).toEqual([100]);
    expect(nov.totals.outstanding).toBe(100);
    expect(balanceOf([NOV])).toMatchObject({
      payable: 100,
      previous: 0,
      credit: 0
    });
  });

  it('what the messages name: December alone 50 (previous 50); November + December «Υπόλοιπο οφειλής» 50, payable 50, no previous balance; January 80 (previous 50)', () => {
    expect(statementOf([DEC]).totals.outstanding).toBe(0);
    expect(balanceOf([DEC])).toMatchObject({
      payable: 50,
      previous: 50,
      credit: 0
    });
    const both = statementOf([NOV, DEC]);
    expect(both.charges.map((c) => c.outstanding)).toEqual([50, 0]);
    expect(both.totals).toEqual({ amount: 150, paid: 100, outstanding: 50 });
    expect(balanceOf([NOV, DEC])).toMatchObject({
      payable: 50,
      previous: 0,
      credit: 0
    });
    atJan();
    expect(statementOf([JAN]).totals.outstanding).toBe(30);
    expect(balanceOf([JAN])).toMatchObject({
      payable: 80,
      previous: 50,
      credit: 0
    });
  });

  it('the owners’ export: 2026 November 50, total 50; 2027 earlier years 50, January 30, total 80', async () => {
    const dec2026 = await exportOf(2026);
    expect(owedCell(dec2026, 11)).toBe(50);
    expect(owedCell(dec2026, 12)).toBeNull();
    expect(dec2026['Total owed']).toBe(50);
    atJan();
    const jan2027 = await exportOf(2027);
    expect(jan2027[EARLIER]).toBe(50);
    expect(owedCell(jan2027, 1)).toBe(30);
    expect(jan2027['Total owed']).toBe(80);
    const jan2026 = await exportOf(2026);
    expect(owedCell(jan2026, 11)).toBe(50);
    expect(jan2026['Total owed']).toBe(50);
  });

  it('the payment window: November 50 is accepted and settles it, 50,01 is refused', async () => {
    const novId = docs[0].ownerMonthlyExpenses[0]._id;
    await expect(pay(50.01, [{ ownerExpenseId: novId, amount: 50.01 }])).rejects.toMatchObject({
      statusCode: 422
    });
    const answer = await pay(50, [{ ownerExpenseId: novId, amount: 50 }]);
    expect(answer.allocatedTotal).toBe(50);
    // the answer after a payment counts every stored month, January's 30 included, as before
    expect(figures(answer)).toEqual({ paid: 150, total: 180, owed: 30 });
    expect(lines(await pageOf())[0]).toEqual([NOV, 100, 50, 0, true]);
  });

  it('the payment window, «Αυτόματα»: 50 settles November', async () => {
    const answer = await pay(50);
    expect(answer.allocatedTotal).toBe(50);
    expect(docs[0].ownerMonthlyExpenses[0].payments.map((p) => p.amount)).toEqual([50]);
    expect(lines(await pageOf())[0]).toEqual([NOV, 100, 50, 0, true]);
  });
});

// ── 2. what does not move ──────────────────────────────────────────────────────────────
// (b) and (c) with January's line carry December's extra into January's page and line (order CARRY,
// a statement of a month to come already walks up to it): see below; without it they are as they were
const withoutJanuary = (make) => () =>
  make().map((b) => {
    const rows = b.ownerMonthlyExpenses.filter((r) => r.term !== JAN);
    return building(rows, { id: b._id, name: b.name, units: b.units });
  });
const caseBWithoutJanuary = withoutJanuary(caseB);
const caseCWithoutJanuary = withoutJanuary(caseC);
describe('what is as it was: (b), (c) without January’s line, (d), (e), at both clocks', () => {
  it.each([
    ['(b) November paid on November, without January’s line', caseBWithoutJanuary, [atDec, atJan]],
    ['(c) the extra in ΑΛΦΑ, the debt in ΒΗΤΑ, without January’s line', caseCWithoutJanuary, [atDec, atJan]],
    ['(d) debts in two buildings', caseD, [atDec, atJan]],
    ['(e) a fixed owner amount lowered after payment', caseE, [atDec, atJan]]
  ])('%s: every answer is the code before this order’s', async (_name, make, clocks) => {
    for (const clock of clocks) {
      clock();
      docs = make();
      expectAsFrozen(await answersOf(KEY, false), await answersOf(KEY, true));
    }
  });

  it('order STB: the comparisons above met balances in credit (the credit is named apart)', () => {
    if (process.env.STB_COUNTS) console.log(JSON.stringify(STB_COUNTS));
    expect(STB_COUNTS.creditBalances).toBeGreaterThan(0);
  });

  it('(c) 19/12/2026: «Οφειλές: 100,00 €» — ΑΛΦΑ’s extra never lowers ΒΗΤΑ; the card of ΒΗΤΑ owes 100', async () => {
    docs = caseC();
    expect((await listOf())[KEY].owed).toBe(100);
    expect(await barOf(1, 2026)).toEqual({ owed: 100, paid: 0 });
    expect(await barOf(0, 2026)).toEqual({ owed: 0, paid: 100 });
    expect(await pagesOf(String(DEC))).toEqual([[DEC, 50, 100, 150, 100, 50]]);
  });

  it('(b) 15/01/2027: December’s extra pays January: «Εξοφλημένα», the PDF 30 · −50 · −20 · 0 · «Πιστωτικό υπόλοιπο 20,00 €» (order CARRY)', async () => {
    atJan();
    docs = caseB();
    expect((await listOf())[KEY].owed).toBe(0);
    expect(await pagesOf(String(JAN))).toEqual([[JAN, 30, -50, -20, 0, -20]]);
  });
});

// ── 3–7. the rule, case by case ────────────────────────────────────────────────────────
describe('the walk', () => {
  it('3. carried: November 50 paid 100, December 100 → owes 50, at both clocks (order CARRY)', async () => {
    docs = [building([row(NOV, 50, [cash(100)]), row(DEC, 100)])];
    expect((await listOf())[KEY].owed).toBe(50);
    atJan();
    expect((await listOf())[KEY].owed).toBe(50);
  });

  it('4. oldest first: September 40, October 40, December 50 paid 120 → September settled, October 10', async () => {
    docs = [building([row(SEP, 40), row(OCT, 40), row(DEC, 50, [cash(120)])])];
    expect((await listOf())[KEY].owed).toBe(10);
    const page = await pageOf();
    expect(lines(page)).toEqual([
      [SEP, 40, 0, 0, true],
      [OCT, 40, 0, 10, false],
      [DEC, 50, 120, 0, true]
    ]);
    // the window's row «Οφειλές / Καταβολή / Υπόλοιπο» of October: 40 / 30 / 10
    const oct = page.charges[1];
    expect([oct.amount, r2(oct.amount - oct.outstanding), oct.outstanding]).toEqual([40, 30, 10]);
    await expect(
      pay(10.01, [{ ownerExpenseId: oct.ownerExpenseId, amount: 10.01 }])
    ).rejects.toMatchObject({ statusCode: 422 });
  });

  it('4b. inside one month, the lines in the order of the window (month, then as stored)', async () => {
    docs = [
      building([
        row(NOV, 30, [], { expenseId: 'e2' }),
        row(NOV, 30, [], { expenseId: 'e3' }),
        row(DEC, 10, [cash(50)])
      ])
    ];
    expect(lines(await pageOf()).map((l) => l[3])).toEqual([0, 20, 0]);
  });

  it('5. own obligation first: E’s repair extra (20 on the repair slice + 10 on the credit row) settles his November 25, 5 unused; Z still owes 20', async () => {
    docs = repairCut();
    const list = await listOf();
    expect(list[KEY_E]).toEqual({ paid: 50, total: 45, owed: 0 });
    expect(list[KEY_Z]).toEqual({ paid: 0, total: 20, owed: 20 });
    expect(lines(await pageOf(KEY_E)).map((l) => l[3])).toEqual([0, 0, 0]);
    expect(await barOf(0, 2026)).toEqual({ owed: 20, paid: 50 });
  });

  it('5c. own obligation first: a credit row beside its re-opened liability settles that liability, not his older line', async () => {
    docs = [
      building([
        row(NOV, 30),
        row(DEC, 0, [cash(40)], { source: 'credit', expenseId: 'x', paid: false }),
        row(DEC, 40, [], { expenseId: 'x' })
      ])
    ];
    expect(lines(await pageOf()).map((l) => l[3])).toEqual([30, 0, 0]);
    expect((await listOf())[KEY].owed).toBe(30);
  });

  it('5d. a credit row pays a line of a later month of its building (order CARRY), never a line of another building', async () => {
    atJan();
    docs = [
      building([
        row(DEC, 0, [cash(40)], { source: 'credit', expenseId: 'x', paid: false }),
        row(JAN, 40)
      ]),
      building([row(DEC, 40, [], { propertyId: 'p2', expenseId: 'e2' })], {
        id: 'b2',
        name: 'ΚΤΙΡΙΟ ΒΗΤΑ',
        units: [unit('p2', [A])]
      })
    ];
    expect(lines(await pageOf()).map((l) => [l[0], l[3]])).toEqual([
      [DEC, 0],
      [DEC, 40],
      [JAN, 0]
    ]);
    expect((await listOf())[KEY].owed).toBe(40);
  });

  it('5b. the repair cut without E’s older line: every figure as before', async () => {
    docs = repairCut({ withOlder: false });
    expectAsFrozen(await answersOf(KEY_E, false), await answersOf(KEY_E, true));
    expectAsFrozen(await answersOf(KEY_Z, false), await answersOf(KEY_Z, true));
  });

  it('6. a month to come: an extra on it pays nothing today, and the older line once it has come', async () => {
    docs = [building([row(DEC, 100), row(JAN, 50, [cash(80)])])];
    expect((await listOf())[KEY].owed).toBe(100);
    expect(lines(await pageOf()).map((l) => l[3])).toEqual([100, 0]);
    // …nor in the year's list or the payment window, which walk up to the month of today too
    expect((await listOf({ year: '2026' }))[KEY].owed).toBe(100);
    await pay(10);
    expect(docs[0].ownerMonthlyExpenses[0].payments.map((p) => p.amount)).toEqual([10]);
    expect(lines(await pageOf()).map((l) => l[3])).toEqual([90, 0]);
    atJan();
    expect((await listOf())[KEY].owed).toBe(60);
    expect(lines(await pageOf()).map((l) => l[3])).toEqual([60, 0]);
  });

  it('6b. a line of a month to come receives nothing today, and the carried extra once it has come (order CARRY)', async () => {
    docs = [building([row(DEC, 100, [cash(150)]), row(JAN, 40)])];
    expect(lines(await pageOf()).map((l) => l[3])).toEqual([0, 40]);
    atJan();
    expect(lines(await pageOf()).map((l) => l[3])).toEqual([0, 0]);
    expect((await listOf())[KEY].owed).toBe(0);
  });

  it('6c. a line whose month cannot be read neither gives nor receives', async () => {
    docs = [building([row(DEC, 100), row(undefined, 10, [cash(60)])])];
    expect(lines(await pageOf()).map((l) => l[3])).toEqual([100, 0]);
  });

  it('7. the year filter comes after the walk: December 2026 100, January 2027 20 paid 60, at 15/01/2027', async () => {
    atJan();
    docs = [building([row(DEC, 100), row(JAN, 20, [cash(60)])])];
    expect((await listOf())[KEY].owed).toBe(60);
    expect((await listOf({ year: '2026' }))[KEY]).toEqual({ paid: 0, total: 100, owed: 60 });
    expect((await listOf({ year: '2027' }))[KEY]).toEqual({ paid: 60, total: 20, owed: 0 });
    const y2026 = await exportOf(2026);
    expect(owedCell(y2026, 12)).toBe(60);
    expect(y2026['Total owed']).toBe(60);
    const y2027 = await exportOf(2027);
    expect(y2027[EARLIER]).toBe(60);
    expect(y2027['Total owed']).toBe(60);
  });

  it('7b. ?year= of a year without the owner’s rows lists nobody of the unnamed remainder', async () => {
    const half = { ...A, percentage: 50 };
    docs = [building([row(NOV, 100)], { units: [unit('p1', [half])] })];
    const all = await listOf();
    expect(Object.keys(all).some((k) => k.startsWith('loipoi:'))).toBe(true);
    const y2025 = await listOf({ year: '2025' });
    expect(Object.keys(y2025)).toEqual([KEY]);
  });
});

// ── the statement's history: no month requested ─────────────────────────────────────────────
describe('a statement with no month requested walks up to the owner’s last month', () => {
  it('a month to come with an extra on it: every page, previous balance and message figure up to today is the code before this order’s', () => {
    docs = [
      building([
        row(OCT, 100),
        row(NOV, 100, [cash(100)]),
        row(DEC, 100),
        row(JAN, 50, [cash(200)])
      ])
    ];
    const buildings = lean();
    const history = OwnerStatement.buildOwnerStatement(buildings, KEY, []);
    const frozenHistory = FrozenStatement.buildOwnerStatement(buildings, KEY, []);
    // inside the history January (its last month) gives: nobody reads that figure of it
    expect(history.charges.map((c) => c.outstanding)).toEqual([0, 0, 50, 0]);
    for (const m of [OCT, NOV, DEC]) {
      expect(OwnerStatement.ownerOutstandingBefore(history.charges, m)).toBe(
        FrozenStatement.ownerOutstandingBefore(frozenHistory.charges, m)
      );
      const items = history.charges.filter((c) => c.term === m);
      expect(OwnerStatement.ownerStatementPage(history.charges, items, m)).toEqual(
        FrozenStatement.ownerStatementPage(frozenHistory.charges, items, m)
      );
      for (const chosen of [[m], [OCT, NOV, DEC].filter((t) => t <= m)]) {
        const statement = OwnerStatement.buildOwnerStatement(
          buildings,
          KEY,
          chosen
        );
        const b = OwnerStatement.ownerStatementBalance(
          history.charges,
          statement.charges
        );
        const f = FrozenStatement.ownerStatementBalance(
          frozenHistory.charges,
          FrozenStatement.buildOwnerStatement(buildings, KEY, chosen).charges
        );
        expectBalanceAsFrozen(b, f, statement.totals.outstanding);
      }
    }
  });
});

// ── 9. random organisations ────────────────────────────────────────────────────────────
// RK's worlds use one set of expense and repair ids in every building; the stored data never does
// (ObjectIds). Here they are made the building's own, as the database holds them.
function ownIds(world) {
  for (const b of world.buildings) {
    const own = (id) => (id == null ? id : `${b._id}:${id}`);
    for (const e of b.expenses) e._id = own(e._id);
    for (const r of b.repairs) r._id = own(r._id);
    for (const row of b.ownerMonthlyExpenses) row.expenseId = own(row.expenseId);
  }
  return world;
}
function worldOf(seed) {
  const world = ownIds(makeWorld(seed));
  const R = makeRng(seed + 7919);
  return {
    buildings: world.buildings,
    occupied: makeOccupied(world, R),
    now: R.pick(TERMS.slice(2))
  };
}
const byBuilding = (charges) => {
  const m = new Map();
  for (const c of charges) {
    if (!m.has(c.buildingId)) m.set(c.buildingId, []);
    m.get(c.buildingId).push(c);
  }
  return m;
};
/** B_b(M) of order CARRY, over one building's lines: Σ (amount − cash) of the months ≤ M */
function runningBalance(lines, M) {
  const months = [...new Set(lines.map((c) => Number(c.term)).filter((t) => t <= M))].sort((x, y) => x - y);
  let R = 0;
  for (const m of months) {
    R = r2(
      R +
        lines
          .filter((c) => Number(c.term) === m)
          .reduce((s, c) => r2(s + r2(c.amount - c.paidAmount)), 0)
    );
  }
  return R;
}
/** does any line hold more than its worth after step 1 (the code before this order's netting, per building)? */
function holdsAnExtra(charges) {
  for (const lines of byBuilding(charges).values()) {
    const netted = FrozenStatement.netOwnerChargeOutstanding(lines);
    const byMonth = new Map();
    lines.forEach((c, i) => {
      const e = r2((netted.get(i) ?? 0) - r2(c.amount - c.paidAmount));
      byMonth.set(c.term, r2((byMonth.get(c.term) || 0) + e));
    });
    if ([...byMonth.values()].some((e) => e > 0.005)) return true;
  }
  return false;
}
const summaryOf = (agg) =>
  agg && {
    ...OwnerManager._serializeOwnerSummary(agg),
    charges: agg.charges
  };

describe('random organisations', () => {
  const WORLDS = 1500;

  it('step 1 per building is the whole list’s step 1 when every building has its own ids', () => {
    let lines = 0;
    for (let seed = 1; seed <= WORLDS; seed++) {
      const w = worldOf(seed);
      for (const agg of Frozen._aggregateOwners(w.buildings, w.occupied, undefined, undefined, w.now).values()) {
        const whole = FrozenStatement.netOwnerChargeOutstanding(agg.charges);
        const idx = new Map(agg.charges.map((c, i) => [c, i]));
        for (const part of byBuilding(agg.charges).values()) {
          const netted = FrozenStatement.netOwnerChargeOutstanding(part);
          part.forEach((c, j) => {
            lines++;
            expect(netted.get(j)).toBe(whole.get(idx.get(c)));
          });
        }
      }
    }
    expect(lines).toBeGreaterThan(10000);
  });

  it('the invariants of the walk hold in every organisation', () => {
    const seen = {
      worlds: 0,
      reachedStep2: 0,
      noExtra: 0,
      oneBuilding: 0,
      monthsChecked: 0,
      multi: 0,
      coOwned: 0,
      credit: 0,
      over: 0,
      toCome: 0,
      removed: 0,
      negative: 0
    };
    for (let seed = 1; seed <= WORLDS; seed++) {
      const w = worldOf(seed);
      seen.worlds++;
      const now = OwnerManager._aggregateOwners(w.buildings, w.occupied, undefined, undefined, w.now);
      const before = Frozen._aggregateOwners(w.buildings, w.occupied, undefined, undefined, w.now);
      expect([...now.keys()]).toEqual([...before.keys()]);
      let reached = false;
      let extra = false;
      for (const [key, agg] of now) {
        const old = before.get(key);
        // (ii) the walk moves no cash: every line, its amount and its cash, and the two totals
        expect(agg.charges.map((c) => [c.ownerExpenseId, c.term, c.amount, c.paidAmount])).toEqual(
          old.charges.map((c) => [c.ownerExpenseId, c.term, c.amount, c.paidAmount])
        );
        expect([agg.totalAmount, agg.totalPaid]).toEqual([old.totalAmount, old.totalPaid]);
        // (v) no remainder below 0 or above its line's amount. A few worlds hold a slice below 0
        // (shares above 100 %): step 1 is what it was there; a carried extra may pay it, as any unpaid
        // line, and a month that has come never keeps a remainder below 0 (what step 1 left below 0 is
        // the line's extra: amendment 1); a month to come keeps step 1's figure.
        agg.charges.forEach((c, i) => {
          if (c.amount < 0) {
            seen.negative++;
            if (!(c.term <= w.now)) expect(c.outstanding).toBe(old.charges[i].outstanding);
            else {
              expect(c.outstanding).toBeGreaterThanOrEqual(0);
              expect(c.outstanding).toBeLessThanOrEqual(Math.max(0, old.charges[i].outstanding));
            }
            return;
          }
          expect(c.outstanding).toBeGreaterThanOrEqual(0);
          expect(c.outstanding).toBeLessThanOrEqual(c.amount + 0.005);
          expect(c.paid).toBe(c.outstanding <= 0.005);
        });
        if (agg.charges.some((c, i) => c.outstanding !== old.charges[i].outstanding)) reached = true;
        if (holdsAnExtra(old.charges)) extra = true;
        if (agg.buildingIds.size > 1) seen.multi++;
        if (agg.charges.some((c) => c.coOwners)) seen.coOwned++;
        if (agg.charges.some((c) => c.source === 'credit')) seen.credit++;
        if (agg.charges.some((c) => c.paidAmount > c.amount + 0.005)) seen.over++;
        if (agg.charges.some((c) => c.term > w.now && c.paidAmount > 0)) seen.toCome++;
      }
      if (reached) seen.reachedStep2++;
      // (iii) no line holds more than its worth after step 1: every answer is the code before this order's
      if (!extra) {
        seen.noExtra++;
        expect(reached).toBe(false);
        for (const [key, agg] of now) expect(summaryOf(agg)).toEqual(summaryOf(before.get(key)));
        for (const year of [2025, 2026]) {
          const a = OwnerManager._aggregateOwners(w.buildings, w.occupied, year, undefined);
          const b = Frozen._aggregateOwners(w.buildings, w.occupied, year, undefined);
          expect([...a.keys()]).toEqual([...b.keys()]);
          for (const [key, agg] of a) expect(summaryOf(agg)).toEqual(summaryOf(b.get(key)));
        }
      }
      // (i) for every owner, building and month M: Σ of his remainders of months ≤ M, settled up to M, = max(0, B_b(M))
      // (the walk on the lines of the list, for every month; the list itself at two of them)
      const owedAt = new Map();
      for (const M of TERMS) {
        const list = [w.now, TERMS[seed % TERMS.length]].includes(M)
          ? OwnerManager._aggregateOwners(w.buildings, w.occupied, undefined, undefined, M)
          : null;
        const owed = new Map();
        for (const [key, agg] of now) {
          const settled = OwnerStatement.settleOwnerCharges(agg.charges, M);
          const walked = agg.charges.map((c, i) => ({ ...c, outstanding: settled.get(i) }));
          if (list) expect(list.get(key).charges.map((c) => c.outstanding)).toEqual(walked.map((c) => c.outstanding));
          for (const lines of byBuilding(walked).values()) {
            seen.monthsChecked++;
            const left = lines
              .filter((c) => c.term <= M)
              .reduce((s, c) => r2(s + c.outstanding), 0);
            expect(left).toBe(Math.max(0, runningBalance(lines, M)));
          }
          const total = walked.filter((c) => !(c.term > M)).reduce((s, c) => r2(s + c.outstanding), 0);
          if (list) expect(list.get(key).totalOutstanding).toBe(total);
          owed.set(key, total);
        }
        owedAt.set(M, owed);
      }
      for (const [key, agg] of now) {
        if (key.startsWith('loipoi:')) continue;
        const history = OwnerStatement.buildOwnerStatement(w.buildings, key, [], w.occupied);
        if (!history.charges.length) continue;
        const parts = [...byBuilding(history.charges).values()];
        for (const M of TERMS) {
          // the statement's «Προηγούμενο υπόλοιπο» of M: Σ over his buildings of B_b(M−1), signed (order CARRY)
          const previous = parts.reduce((s, lines) => r2(s + runningBalance(lines, M - 1)), 0);
          expect(OwnerStatement.ownerOutstandingBefore(history.charges, M)).toBe(previous);
          // (iv) an owner of ONE building: the list's owed with U = M is max(0, the page's payable of M)
          if (agg.buildingIds.size === 1 && parts.length === 1) {
            const page = OwnerStatement.ownerStatementPage(
              history.charges,
              history.charges.filter((c) => c.term === M),
              M
            );
            expect(owedAt.get(M).get(key)).toBe(Math.max(0, page.payable));
          }
        }
        if (agg.buildingIds.size === 1) seen.oneBuilding++;
      }
      // (vi) removing one whole building changes no figure of the owners' other buildings
      if (w.buildings.length > 1) {
        const gone = w.buildings[seed % w.buildings.length];
        const rest = w.buildings.filter((b) => b !== gone);
        const after = OwnerManager._aggregateOwners(rest, w.occupied, undefined, undefined, w.now);
        for (const [key, agg] of now) {
          const keep = agg.charges.filter((c) => c.buildingId !== String(gone._id));
          const other = after.get(key);
          expect((other?.charges || []).map((c) => [c.ownerExpenseId, c.outstanding])).toEqual(
            keep.map((c) => [c.ownerExpenseId, c.outstanding])
          );
        }
        seen.removed++;
      }
      // (vi) removing the rows that are one owner's alone changes no figure of any other owner
      const keys = [...now.keys()].filter((k) => !k.startsWith('loipoi:'));
      if (keys.length > 1) {
        const target = keys[seed % keys.length];
        const own = new Set(
          now
            .get(target)
            .charges.filter((c) => [...now.values()].every((o) => o.ownerKey === target || !o.charges.some((x) => x.ownerExpenseId === c.ownerExpenseId)))
            .map((c) => c.ownerExpenseId)
        );
        const without = w.buildings.map((b) => ({
          ...b,
          ownerMonthlyExpenses: b.ownerMonthlyExpenses.filter((r) => !own.has(String(r._id)))
        }));
        const after = OwnerManager._aggregateOwners(without, w.occupied, undefined, undefined, w.now);
        for (const [key, agg] of now) {
          if (key === target) continue;
          expect(summaryOf(after.get(key))).toEqual(summaryOf(agg));
        }
      }
    }
    if (process.env.OV2_COUNTS) console.log(JSON.stringify(seen));
    expect(seen.worlds).toBe(WORLDS);
    // the generator really exercises what it claims to
    expect(seen.reachedStep2).toBeGreaterThan(100);
    expect(seen.noExtra).toBeGreaterThan(50);
    expect(seen.oneBuilding).toBeGreaterThan(500);
    expect(seen.multi).toBeGreaterThan(200);
    expect(seen.coOwned).toBeGreaterThan(200);
    expect(seen.credit).toBeGreaterThan(100);
    expect(seen.over).toBeGreaterThan(100);
    expect(seen.toCome).toBeGreaterThan(50);
    expect(seen.removed).toBeGreaterThan(200);
  }, 300000);
});
