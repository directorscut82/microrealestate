/* eslint-env node, jest */
/**
 * CARRY — what an owner paid ahead in a building pays that building's later charges.
 *
 * His rule, for ONE owner and ONE building, with B(M) = Σ over his lines of months ≤ M of
 * (amount − cash): he owes max(0, B(M)) there and max(0, −B(M)) is left over (his credit there).
 * The walk used to drop at the end of a month what the month held above every debt of the building
 * up to it: November charged 100 and paid 100, December saved again at 50 after 100 was paid on it,
 * then January's 30 read «Οφειλές: 30,00 €» on every screen and on the statement, though his 50
 * covers it. Now the leftover stays with the building and pays its later lines, in month order, up
 * to the walk's month; never another building, never another owner, never a month that has not
 * come. The statement follows: a block's «Προηγούμενο υπόλοιπο» is signed (a building that is
 * ahead carries a negative one into the month) and the messages name the blocks.
 *
 * Every surface is driven through its real function; only the collections and the outbound request
 * are replaced. Synthetic data only: ΔΟΚΙΜΗ names, tax numbers of the 9990000xx band.
 */
import { jest } from '@jest/globals';
import fs from 'node:fs';
import apiI18n from 'i18n';
import { Collections, OwnerStatement, Service } from '@microrealestate/common';
// the emailer resolves THIS i18n (the root copy, not the api's own)
import i18n from '../../../../node_modules/i18n/index.js';
import * as OwnerManager from '../managers/ownermanager.ts';
import * as Accounting from '../managers/accountingmanager.ts';
import * as StatementData from '../../../pdfgenerator/data/owner_statement/index.js';
import * as EmailData from '../../../emailer/src/emailparts/data/owner_statement/index.ts';
import * as EmailContent from '../../../emailer/src/emailcontent.ts';
import * as Frozen from './fixtures/ownermanager.ov1.ts';
import * as FrozenStatement from './fixtures/ownerstatement.ov1.ts';
import { leftoverModel, walkModel } from './fixtures/ownerWalkModel.js';
import { TERMS, makeOccupied, makeRng, makeWorld } from './fixtures/ownerRandomWorld.js';

const REALM_ID = 'aaaaaaaaaaaaaaaaaaaa0003';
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
const OCT = termOf(2026, 10);
const NOV = termOf(2026, 11);
const DEC = termOf(2026, 12);
const JAN = termOf(2027, 1);
const NBSP = '\u00a0';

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
const at = (iso) => jest.useFakeTimers({ now: new Date(iso), doNotFake: ALL_BUT_DATE });
// «Dec» = 20/12/2026, «Jan» = 15/01/2027, at 12:00 in Athens
const atDec = () => at('2026-12-20T10:00:00Z');
const atJan = () => at('2027-01-15T10:00:00Z');

// ── the collections, the outbound request, the words ───────────────────────────────────
const ORIGINAL = {};
const posted = [];
let emailManager;
let docs = [];
beforeAll(async () => {
  const REAL_EN = JSON.parse(fs.readFileSync(new URL('../locales/en.json', import.meta.url)));
  apiI18n.configure({
    locales: ['en'],
    defaultLocale: 'en',
    objectNotation: false,
    updateFiles: false,
    syncFiles: false,
    staticCatalog: { en: REAL_EN }
  });
  i18n.configure({
    locales: ['en', 'fr-FR', 'pt-BR', 'de-DE', 'es-CO', 'el'],
    directory: new URL('../../../emailer/src/locales', import.meta.url).pathname,
    updateFiles: false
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
  Collections.Tenant.find = () => ({ lean: async () => [] });
  Collections.Property.find = () => ({ lean: async () => [] });
  Service.getInstance = () => ({
    envConfig: {
      getValues: () => ({
        TEMPLATES_DIRECTORY: '/tmp/templates',
        EMAILER_URL: 'http://emailer',
        APP_NAME: 'MicroRealEstate'
      })
    }
  });
  jest.unstable_mockModule('axios', () => ({
    default: {
      post: async (url, body) => {
        posted.push({ url, body });
        return { status: 200, data: { id: 'sms-1' } };
      }
    }
  }));
  emailManager = await import('../managers/emailmanager.js');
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
  posted.length = 0;
});

// ── the fixtures ───────────────────────────────────────────────────────────────────────
const A = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000031', percentage: 100, phone: '6900000000' };
const Z = { name: 'ΔΟΚΙΜΗ ΖΗΤΑ', taxId: '999000036', percentage: 50, phone: '6900000000' };
const KEY = OwnerManager.ownerKeyOf(A);
const KEY_Z = OwnerManager.ownerKeyOf(Z);
let rowSeq = 0;
// a charge of the unit `p1` (expense `e1`), unpaid unless `payments` say otherwise
const row = (term, amount, payments = [], extra = {}) => ({
  _id: `omc${String(++rowSeq).padStart(6, '0')}`,
  expenseId: 'e1',
  source: 'owner-fixed',
  propertyId: 'p1',
  description: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
  term,
  amount,
  payments,
  paid: payments.reduce((s, p) => s + (Number(p.amount) || 0), 0) >= amount - 0.005 && amount > 0,
  ...extra
});
const cash = (amount, ownerKey = KEY) => ({ amount, date: '2026-12-05', type: 'cash', ownerKey });
const unit = (id, owners) => ({ _id: `u-${id}`, propertyId: id, atakNumber: `AK-${id}`, floor: 1, owners });
const ALFA = 'ΚΤΙΡΙΟ ΑΛΦΑ';
const BETA = 'ΚΤΙΡΙΟ ΒΗΤΑ';
// a building as the database holds it: `toObject` is what the readers get, the rows of the
// document itself are what `pay` writes to
function building(rows, { id = 'b1', name = ALFA, units } = {}) {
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
const beta = (rows) =>
  building(rows.map((r) => ({ ...r, propertyId: 'p2', expenseId: 'e2' })), {
    id: 'b2',
    name: BETA,
    units: [unit('p2', [A])]
  });
const lean = () => docs.map((d) => d.toObject());
// the census's examples: rows «month amount / cash»
const caseA = () => [building([row(NOV, 100), row(DEC, 50, [cash(100)]), row(JAN, 30)])];
const caseB = () => [
  building([row(NOV, 100, [cash(100)]), row(DEC, 50, [cash(100)]), row(JAN, 30)])
];
const caseC = () => [
  building([row(DEC, 50, [cash(100)]), row(JAN, 30)]),
  beta([row(NOV, 100)])
];
const caseD = () => [building([row(DEC, 30)]), beta([row(NOV, 100)])];
const caseF = () => [building([row(NOV, 50, [cash(100)]), row(DEC, 100)])];
const caseG = () => [building([row(DEC, 50, [cash(100)]), row(JAN, 30)])];

// ── the surfaces ───────────────────────────────────────────────────────────────────────
const makeRes = () => {
  const res = { json: jest.fn(), send: jest.fn(), header: jest.fn(), status: jest.fn() };
  res.header.mockReturnValue(res);
  res.status.mockReturnValue(res);
  return res;
};
const figures = (o) => ({ paid: o.totalPaid, total: o.totalAmount, owed: o.totalOutstanding });
/** «Ιδιοκτήτες»: his row's «paid / total» and «Οφειλές» */
async function listOf(ownerKey = KEY) {
  const res = makeRes();
  await OwnerManager.all({ realm: REALM, query: {} }, res);
  return figures(res.json.mock.calls[0][0].find((o) => o.ownerKey === ownerKey));
}
/** his page, as the api answers it */
async function pageOf(ownerKey = KEY) {
  const res = makeRes();
  await OwnerManager.one({ realm: REALM, params: { ownerKey } }, res);
  return res.json.mock.calls[0][0];
}
/** the page's lines: [term, amount, cash, outstanding, paid] */
const lines = (page) =>
  page.charges.map((c) => [c.term, c.amount, c.paidAmount, c.outstanding, c.paid]);
/** the payment window's rows «Οφειλές / Καταβολή / Υπόλοιπο» (every line still owed, months to come too) */
const windowOf = (page) =>
  page.charges
    .filter((c) => c.outstanding > 0.005)
    .map((c) => [c.term, c.amount, r2(c.amount - c.outstanding), c.outstanding]);
const nowTerm = () => {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Athens' }));
  return termOf(d.getFullYear(), d.getMonth() + 1);
};
/** the building card's owner bar */
const barOf = (i, year) =>
  OwnerManager.ownerBarOfBuilding(REALM_ID, REALM, lean()[i], year, nowTerm());
/** «Καταχώρηση πληρωμής ιδιοκτήτη»: the request of the payment window */
async function pay(amount, allocation, ownerKey = KEY) {
  const res = makeRes();
  await OwnerManager.pay(
    {
      realm: REALM,
      params: { ownerKey },
      body: { payment: { amount, date: '20/12/2026', type: 'cash', ...(allocation ? { allocation } : {}) } }
    },
    res
  );
  return res.json.mock.calls[0][0];
}
/** the statement's pages, as the PDF's data carries them: [term, Σύνολο, Προηγούμενο, Σύνολο πληρωμής,
 *  Καταβληθέν, closing], or with two or more buildings { term, blocks: [[name, …the five]] } */
async function pagesOf(term, ownerKey = KEY) {
  const data = await StatementData.get({ ownerKey, term: String(term), realmId: REALM_ID });
  const five = (t) => [t.subTotal, t.balance, t.invoiceGrandTotal, t.payment, t.newBalance];
  return data.tenant.rents.map((r) =>
    r.buildingBlocks
      ? { term: r.term, blocks: r.buildingBlocks.map((b) => [b.buildingName, ...five(b.total)]) }
      : [r.term, ...five(r.total)]
  );
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** his row of the owners' export of `year`: { header: value } */
async function exportOf(year, ownerName = A.name) {
  const res = makeRes();
  await Accounting.csv.ownerSettlements({ realm: REALM, params: { year: String(year) } }, res);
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
/** the e-mail's rows after the charge lines, as «label amount · …» */
async function mailRows(term, ownerKey = KEY) {
  const data = await EmailData.get(ownerKey, { term: String(term), realmId: REALM_ID });
  const out = { text: [], html: [] };
  for (const template of ['owner_statement', 'owner_rentcall']) {
    const { text, html } = await EmailContent.build('el', 'EUR', template, ownerKey, { term }, data);
    out.text.push(
      [...text.matchAll(/^([^:\n]+): (-?[\d.]+,\d\d)\u00a0€$/gm)]
        .filter((m) => m[1] !== 'ΔΟΚΙΜΗ ΕΞΟΔΟ')
        .map((m) => `${m[1]} ${m[2]}`)
        .join(' · ')
    );
    out.html.push(
      [...html.matchAll(/<tr><td[^>]*>(?:<strong>)?([^<]*)(?:<\/strong>)?<\/td><td[^>]*>(?:<strong>)?([^<]*)(?:<\/strong>)?<\/td><\/tr>/g)]
        .filter((m) => m[1] !== 'ΔΟΚΙΜΗ ΕΞΟΔΟ')
        .map((m) => `${m[1]} ${m[2].replace(`${NBSP}€`, '')}`)
        .join(' · ')
    );
  }
  // the two documents that attach the statement, text and HTML: one set of rows
  expect(new Set([...out.text, ...out.html]).size).toBe(1);
  return out.text[0];
}
/** the SMS the owners' screen sends for `term` */
async function smsOf(term, ownerKey = KEY) {
  posted.length = 0;
  let answer;
  const res = { status: () => res, json: (j) => (answer = j) };
  await emailManager.sendOwnerSms(
    { realm: REALM, headers: {}, body: { ownerKeys: [ownerKey], term: String(term) } },
    res
  );
  const sent = posted.filter((p) => p.url === 'http://emailer/sms');
  if (!sent.length) return { error: answer?.[0]?.error };
  expect(sent).toHaveLength(1);
  return sent[0].body.text;
}
const sms = (mm, tail) => `Ειδοποίηση πληρωμής ${mm} - ${A.name}${tail}`;
/** the walk of his lines as the list reads them, up to `U` */
function walkOf(U, ownerKey = KEY) {
  const agg = OwnerManager._aggregateOwners(lean(), new Set(), undefined, REALM, U).get(ownerKey);
  return { agg, settled: OwnerStatement.settleOwnerCharges(agg.charges, U) };
}

// ── 1. (b): November 100 paid 100, December 50 with 100 paid, January 30 ─────────────────
describe('(b) one building that is 50 ahead when January’s 30 comes', () => {
  beforeEach(() => {
    docs = caseB();
  });

  it('20/12/2026: every figure as before; January (to come) is listed as owed 30', async () => {
    expect(await listOf()).toEqual({ paid: 200, total: 150, owed: 0 });
    const page = await pageOf();
    expect(lines(page)).toEqual([
      [NOV, 100, 100, 0, true],
      [DEC, 50, 100, 0, true],
      [JAN, 30, 0, 30, false]
    ]);
    expect(windowOf(page)).toEqual([[JAN, 30, 0, 30]]);
    expect(await pagesOf('2026')).toEqual([
      [NOV, 100, 0, 100, 100, 0],
      [DEC, 50, 0, 50, 100, -50]
    ]);
    expect(walkOf(DEC).settled.leftover.get('b1')).toBe(50);
  });

  it('15/01/2027: «Εξοφλημένα» (live «Οφειλές: 30,00 €»), January «Εξοφλημένο», no owner debt on the card, the export 0', async () => {
    atJan();
    expect(await listOf()).toEqual({ paid: 200, total: 180, owed: 0 });
    const page = await pageOf();
    expect(lines(page)[2]).toEqual([JAN, 30, 0, 0, true]);
    expect(windowOf(page)).toEqual([]);
    expect(await barOf(0, 2027)).toEqual({ owed: 0, paid: 0 });
    const x = await exportOf(2027);
    expect(owedCell(x, 1)).toBeNull();
    expect(x['Total owed'] ?? 0).toBe(0);
    expect(walkOf(JAN).settled.leftover.get('b1')).toBe(20);
  });

  it('15/01/2027: the PDF’s January page 30 · −50 · −20 · 0 · «Πιστωτικό υπόλοιπο 20,00 €» (live 30 · 0 · 30 · 0 · 30)', async () => {
    atJan();
    expect(await pagesOf(String(JAN))).toEqual([[JAN, 30, -50, -20, 0, -20]]);
    // a one-building owner: each page starts where the one before it ended
    expect(await pagesOf('2026,2027')).toEqual([
      [NOV, 100, 0, 100, 100, 0],
      [DEC, 50, 0, 50, 100, -50],
      [JAN, 30, -50, -20, 0, -20]
    ]);
  });

  it('15/01/2027: the e-mail «Σύνολο 30 · Υπόλοιπο πληρωτέο 0 · Πιστωτικό υπόλοιπο 20», the SMS names the credit', async () => {
    atJan();
    expect(await mailRows(JAN)).toBe('Σύνολο 30,00 · Υπόλοιπο πληρωτέο 0,00 · Πιστωτικό υπόλοιπο 20,00');
    expect(await smsOf(JAN)).toBe(
      sms('01/2027', ' (30€) — Υπόλοιπο πληρωτέο: 0€ — Πιστωτικό υπόλοιπο: 20€')
    );
  });
});

// ── 2. (c): the leftover is ΑΛΦΑ's, the debt ΒΗΤΑ's ────────────────────────────────────────
describe('(c) ΑΛΦΑ is 50 ahead, ΒΗΤΑ owes November’s 100', () => {
  beforeEach(() => {
    docs = caseC();
  });

  it('20/12/2026: as before — «Οφειλές: 100,00 €», ΑΛΦΑ’s extra never lowers ΒΗΤΑ', async () => {
    expect((await listOf()).owed).toBe(100);
    expect(await barOf(1, 2026)).toEqual({ owed: 100, paid: 0 });
    expect(await pagesOf(String(DEC))).toEqual([
      { term: DEC, blocks: [[ALFA, 50, 0, 50, 100, -50], [BETA, 0, 100, 100, 0, 100]] }
    ]);
  });

  it('15/01/2027: «Οφειλές: 100,00 €» (live 130): ΑΛΦΑ’s 50 pays its January 30, never ΒΗΤΑ’s November', async () => {
    atJan();
    expect(await listOf()).toEqual({ paid: 100, total: 180, owed: 100 });
    const page = await pageOf();
    expect(page.charges.map((c) => [c.term, c.buildingId, c.outstanding])).toEqual([
      [NOV, 'b2', 100],
      [DEC, 'b1', 0],
      [JAN, 'b1', 0]
    ]);
    expect(windowOf(page)).toEqual([[NOV, 100, 0, 100]]);
    expect(await barOf(0, 2027)).toEqual({ owed: 0, paid: 0 });
    expect(await barOf(1, 2027)).toEqual({ owed: 100, paid: 0 });
    const { leftover } = walkOf(JAN).settled;
    expect([leftover.get('b1'), leftover.get('b2')]).toEqual([20, 0]);
  });

  it('15/01/2027: the PDF ΑΛΦΑ 30 · −50 · −20 · 0 · «Πιστωτικό υπόλοιπο 20,00 €», ΒΗΤΑ 0 · 100 · 100 · 0 · «Υπόλοιπο πληρωτέο 100,00 €»', async () => {
    atJan();
    expect(await pagesOf(String(JAN))).toEqual([
      { term: JAN, blocks: [[ALFA, 30, -50, -20, 0, -20], [BETA, 0, 100, 100, 0, 100]] }
    ]);
  });

  it('15/01/2027: the e-mail and the SMS name ΒΗΤΑ’s 100 payable and ΑΛΦΑ’s 20 credit', async () => {
    atJan();
    expect(await mailRows(JAN)).toBe(
      'Σύνολο 30,00 · Προηγούμενο υπόλοιπο 100,00 · Υπόλοιπο πληρωτέο 100,00 · Πιστωτικό υπόλοιπο 20,00'
    );
    expect(await smsOf(JAN)).toBe(
      sms('01/2027', ' (30€) — Υπόλοιπο πληρωτέο: 100€ — Πιστωτικό υπόλοιπο: 20€')
    );
  });

  it('a building with only a carried CREDIT this month gets its block: ΒΗΤΑ’s January line, ΑΛΦΑ 50 ahead', async () => {
    atJan();
    docs = [building([row(DEC, 50, [cash(100)])]), beta([row(JAN, 30)])];
    expect(await pagesOf(String(JAN))).toEqual([
      { term: JAN, blocks: [[BETA, 30, 0, 30, 0, 30], [ALFA, 0, -50, -50, 0, -50]] }
    ]);
    const history = OwnerStatement.buildOwnerStatement(lean(), KEY, []).charges;
    const items = OwnerStatement.buildOwnerStatement(lean(), KEY, [JAN]).charges;
    const bal = OwnerStatement.ownerStatementBalance(history, items);
    expect([bal.payable, bal.credit, bal.previous]).toEqual([30, 50, 0]);
  });
});

// ── 3. (f): November 50 with 100 paid, December 100 unpaid ─────────────────────────────────
describe('(f) November’s 50 above its worth pays December', () => {
  beforeEach(() => {
    docs = caseF();
  });

  it('20/12/2026: «100,00 € / 150,00 €» «Οφειλές: 50,00 €» (live 100); December part-paid 50 · 50; the card owes 50', async () => {
    expect(await listOf()).toEqual({ paid: 100, total: 150, owed: 50 });
    const page = await pageOf();
    expect(lines(page)).toEqual([
      [NOV, 50, 100, 0, true],
      [DEC, 100, 0, 50, false]
    ]);
    // the badge «50,00 € πληρωμένα · 50,00 € οφειλόμενα» reads amount − outstanding and outstanding
    expect(windowOf(page)).toEqual([[DEC, 100, 50, 50]]);
    expect(await barOf(0, 2026)).toEqual({ owed: 50, paid: 100 });
    const x = await exportOf(2026);
    expect(owedCell(x, 12)).toBe(50);
    expect(x['Total owed']).toBe(50);
  });

  it('20/12/2026: the window takes 50 on December and refuses 50,01', async () => {
    const decId = docs[0].ownerMonthlyExpenses[1]._id;
    await expect(pay(50.01, [{ ownerExpenseId: decId, amount: 50.01 }])).rejects.toMatchObject({
      statusCode: 422
    });
    const answer = await pay(50, [{ ownerExpenseId: decId, amount: 50 }]);
    expect(answer.allocatedTotal).toBe(50);
  });

  it('20/12/2026: «Αυτόματα» 60 records 50 on December (what he owes) and keeps the other 10 as ONE credit row in his building (order WIN)', async () => {
    const answer = await pay(60);
    expect(answer.allocatedTotal).toBe(60);
    expect(docs[0].ownerMonthlyExpenses[1].payments.map((p) => p.amount)).toEqual([50]);
    const credits = docs[0].ownerMonthlyExpenses.filter((r) => r.source === 'credit');
    expect(credits).toHaveLength(1);
    expect([credits[0].amount, typeof credits[0].expenseId, !!credits[0].expenseId]).toEqual([0, 'string', true]);
    expect(credits[0].payments.map((p) => [p.amount, p.ownerKey, p.txnId])).toEqual([[10, KEY, null]]);
    expect(
      r2(docs[0].ownerMonthlyExpenses.flatMap((r) => r.payments).reduce((s, p) => s + p.amount, 0))
    ).toBe(160);
  });

  it('20/12/2026: the PDF November unchanged («Πιστωτικό υπόλοιπο 50,00 €»), December 100 · −50 · 50 · 0 · 50; the messages', async () => {
    expect(await pagesOf('2026')).toEqual([
      [NOV, 50, 0, 50, 100, -50],
      [DEC, 100, -50, 50, 0, 50]
    ]);
    expect(await mailRows(DEC)).toBe('Σύνολο 100,00 · Υπόλοιπο πληρωτέο 50,00');
    expect(await smsOf(DEC)).toBe(sms('12/2026', ' (100€) — Υπόλοιπο πληρωτέο: 50€'));
  });
});

// ── 4. (g) as (b); (a) and (d) exactly as before ───────────────────────────────────────────
describe('(g) as (b); (a) and (d): every figure as before this order', () => {
  it('(g) at 15/01/2027 reads as (b)', async () => {
    docs = caseG();
    expect((await listOf()).owed).toBe(0);
    atJan();
    expect(await listOf()).toEqual({ paid: 100, total: 80, owed: 0 });
    expect(await pagesOf(String(JAN))).toEqual([[JAN, 30, -50, -20, 0, -20]]);
    expect(await mailRows(JAN)).toBe('Σύνολο 30,00 · Υπόλοιπο πληρωτέο 0,00 · Πιστωτικό υπόλοιπο 20,00');
    expect(await smsOf(JAN)).toBe(
      sms('01/2027', ' (30€) — Υπόλοιπο πληρωτέο: 0€ — Πιστωτικό υπόλοιπο: 20€')
    );
  });

  it('(a) at both clocks: owes 50, then 80; the pages and the messages as before', async () => {
    docs = caseA();
    expect(await listOf()).toEqual({ paid: 100, total: 150, owed: 50 });
    expect(await pagesOf('2026')).toEqual([
      [NOV, 100, 0, 100, 0, 100],
      [DEC, 50, 100, 150, 100, 50]
    ]);
    expect(await mailRows(DEC)).toBe(
      'Σύνολο 50,00 · Ήδη καταβλημένα 100,00 · Υπόλοιπο οφειλής 0,00 · Προηγούμενο υπόλοιπο 50,00 · Υπόλοιπο πληρωτέο 50,00'
    );
    expect(await smsOf(DEC)).toBe(sms('12/2026', ' (50€)'));
    atJan();
    expect(await listOf()).toEqual({ paid: 100, total: 180, owed: 80 });
    expect(await pagesOf(String(JAN))).toEqual([[JAN, 30, 50, 80, 0, 80]]);
    expect(await mailRows(JAN)).toBe(
      'Σύνολο 30,00 · Προηγούμενο υπόλοιπο 50,00 · Υπόλοιπο πληρωτέο 80,00'
    );
    expect(await smsOf(JAN)).toBe(sms('01/2027', ' (30€) — Υπόλοιπο πληρωτέο: 80€'));
  });

  it('(d) at both clocks: «Οφειλές: 130,00 €», two blocks each «Υπόλοιπο πληρωτέο»', async () => {
    docs = caseD();
    for (const clock of [atDec, atJan]) {
      clock();
      expect(await listOf()).toEqual({ paid: 0, total: 130, owed: 130 });
      expect(await pagesOf(String(DEC))).toEqual([
        { term: DEC, blocks: [[ALFA, 30, 0, 30, 0, 30], [BETA, 0, 100, 100, 0, 100]] }
      ]);
      expect(await mailRows(DEC)).toBe(
        'Σύνολο 30,00 · Προηγούμενο υπόλοιπο 100,00 · Υπόλοιπο πληρωτέο 130,00'
      );
      expect(await smsOf(DEC)).toBe(sms('12/2026', ' (30€) — Υπόλοιπο πληρωτέο: 130€'));
    }
  });
});

// ── 5. each page starts where the one before it ended ───────────────────────────────────────
it('5. October 100 with 150 paid, November 100, December 100: pages −50, 50, 150; the list 150', async () => {
  docs = [building([row(OCT, 100, [cash(150)]), row(NOV, 100), row(DEC, 100)])];
  const pages = await pagesOf('2026');
  expect(pages).toEqual([
    [OCT, 100, 0, 100, 150, -50],
    [NOV, 100, -50, 50, 0, 50],
    [DEC, 100, 50, 150, 0, 150]
  ]);
  for (let i = 1; i < pages.length; i++) expect(pages[i][2]).toBe(pages[i - 1][5]);
  expect((await listOf()).owed).toBe(150);
  expect(lines(await pageOf()).map((l) => l[3])).toEqual([0, 50, 100]);
});

// ── 6. a month to come ─────────────────────────────────────────────────────────────────────
describe('6. a building 50 ahead today with next month’s 30 already saved', () => {
  it('today the 30 is not counted and the window lists it as owed 30; once January has come it is settled', async () => {
    docs = caseG();
    expect(await listOf()).toEqual({ paid: 100, total: 50, owed: 0 });
    expect(windowOf(await pageOf())).toEqual([[JAN, 30, 0, 30]]);
    expect(walkOf(DEC).settled.leftover.get('b1')).toBe(50);
    atJan();
    expect(windowOf(await pageOf())).toEqual([]);
    expect(lines(await pageOf())[1]).toEqual([JAN, 30, 0, 0, true]);
  });

  it('an extra on a month to come is not counted today: neither in the leftover nor in December’s page', async () => {
    docs = [building([row(DEC, 50, [cash(100)]), row(JAN, 30, [cash(60)])])];
    expect(walkOf(DEC).settled.leftover.get('b1')).toBe(50);
    expect(await pagesOf(String(DEC))).toEqual([[DEC, 50, 0, 50, 100, -50]]);
    atJan();
    expect(walkOf(JAN).settled.leftover.get('b1')).toBe(80);
  });
});

// ── 7. a payment recorded after the carry ───────────────────────────────────────────────────
it('7. (f): 50 paid on December through the window settles him; December saved again at 80 puts him 20 ahead, January’s 30 reads 10', async () => {
  docs = caseF();
  const decId = docs[0].ownerMonthlyExpenses[1]._id;
  await pay(50, [{ ownerExpenseId: decId, amount: 50 }]);
  expect(await listOf()).toEqual({ paid: 150, total: 150, owed: 0 });
  expect(walkOf(DEC).settled.leftover.get('b1')).toBe(0);
  // «Μηνιαία Καταχώρηση»: December 80 (its 50 of cash stays), then January 30
  const dec = docs[0].ownerMonthlyExpenses[1];
  dec.amount = 80;
  dec.paid = false;
  docs[0].ownerMonthlyExpenses.push(row(JAN, 30));
  expect(await listOf()).toEqual({ paid: 150, total: 130, owed: 0 });
  expect(walkOf(DEC).settled.leftover.get('b1')).toBe(20);
  expect(windowOf(await pageOf())).toEqual([[JAN, 30, 0, 30]]);
  atJan();
  expect(await listOf()).toEqual({ paid: 150, total: 160, owed: 10 });
  expect(windowOf(await pageOf())).toEqual([[JAN, 30, 20, 10]]);
  expect(await pagesOf(String(JAN))).toEqual([[JAN, 30, -20, 10, 0, 10]]);
});

// ── never another owner, never another building ────────────────────────────────────────────
describe('what a leftover never pays', () => {
  it('a co-owner’s line: ΑΛΦΑ’s November extra pays his own December share, never ΖΗΤΑ’s', async () => {
    const half = { ...A, percentage: 50 };
    docs = [
      building([row(NOV, 100, [cash(100, KEY)]), row(DEC, 100)], {
        units: [unit('p1', [half, Z])]
      })
    ];
    expect((await listOf(KEY)).owed).toBe(0);
    expect((await listOf(KEY_Z)).owed).toBe(100);
    expect(lines(await pageOf(KEY_Z)).map((l) => l[3])).toEqual([50, 50]);
  });

  it('another building: (c)’s ΒΗΤΑ November line keeps its 100 at every month', () => {
    docs = caseC();
    for (const U of [NOV, DEC, JAN]) {
      const { agg, settled } = walkOf(U);
      const i = agg.charges.findIndex((c) => c.buildingId === 'b2');
      expect(settled.get(i)).toBe(100);
    }
  });
});

// ── lines below 0 (shares above 100 %): a carried extra pays them as any unpaid line ─────────
describe('a line below 0 whose step 1 leaves it owing a cent', () => {
  const line = (term, amount, paidAmount, buildingId, expenseId) => ({
    term,
    amount,
    paidAmount,
    buildingId,
    expenseId,
    propertyId: 'p1',
    source: 'owner-fixed'
  });
  it('an earlier extra of its building pays it: 0, and the building keeps the rest', () => {
    const lines = [line(NOV, 10, 30, 'b1', 'e1'), line(DEC, -0.01, -0.02, 'b1', 'e2')];
    const s = OwnerStatement.settleOwnerCharges(lines, DEC);
    expect([s.get(0), s.get(1), s.leftover.get('b1')]).toEqual([0, 0, 19.99]);
  });
  it('with no earlier extra in its building (one in another): exactly step 1’s 0,01, as before this order', () => {
    const lines = [line(NOV, 10, 30, 'b2', 'e1'), line(DEC, -0.01, -0.02, 'b1', 'e2')];
    const s = OwnerStatement.settleOwnerCharges(lines, DEC);
    expect([s.get(1), s.leftover.get('b1'), s.leftover.get('b2')]).toEqual([0.01, 0, 20]);
  });
});

// ── a slice below 0 in a credit group: no cent to collect where nothing is owed (amendment 1) ───
// Through the writers the screens use: a November repair of 0,08 on four owners of 25 %; the fourth
// pays his 0,02; the repair is cancelled (his 0,02 stays as a credit row) and completed again at
// 0,02, whose slices round to +0,01, +0,01, +0,01, −0,01; December's owner expense is 0,12. For the
// fourth owner B(Nov) = 0 − 0,02 − 0,01 = −0,03 and B(Dec) = −0,03 + 0,03 = 0: he owes nothing, and
// nothing is left over.
describe('a slice below 0 that a credit group leaves behind', () => {
  const PATCHED = ['findOne', 'findOneAndUpdate', 'exists'];
  const saved = {};
  let BM;
  const q = (v) => {
    const p = Promise.resolve(v);
    p.lean = async () => v;
    p.select = () => q(v);
    p.sort = () => q(v);
    return p;
  };
  beforeAll(async () => {
    for (const k of PATCHED) saved[`b.${k}`] = Collections.Building[k];
    for (const k of ['find', 'findOne']) saved[`t.${k}`] = Collections.Tenant[k];
    for (const k of ['find', 'findOne', 'findOneAndUpdate', 'updateOne', 'updateMany'])
      saved[`p.${k}`] = Collections.Property[k];
    Collections.Building.findOne = () => q(docs[0]);
    Collections.Building.findOneAndUpdate = () => q(docs[0]);
    Collections.Building.exists = () => q(true);
    Collections.Tenant.find = () => q([]);
    Collections.Tenant.findOne = () => q(null);
    Collections.Property.find = () => q([]);
    for (const k of ['findOne', 'findOneAndUpdate', 'updateOne', 'updateMany'])
      Collections.Property[k] = () => q(null);
    BM = await import('../managers/buildingmanager.js');
  });
  afterAll(() => {
    for (const k of PATCHED) Collections.Building[k] = saved[`b.${k}`];
    for (const k of ['find', 'findOne']) Collections.Tenant[k] = saved[`t.${k}`];
    for (const k of ['find', 'findOne', 'findOneAndUpdate', 'updateOne', 'updateMany'])
      Collections.Property[k] = saved[`p.${k}`];
  });
  const EXPENSE = 'aaaaaaaaaaaaaaaaaaaa7003';
  const four = [41, 42, 43, 44].map((n) => ({
    type: 'external',
    name: `ΔΟΚΙΜΗ ΙΔΙΟΚΤΗΤΗΣ ${n}`,
    taxId: `9990000${n}`,
    percentage: 25
  }));
  const FOURTH = OwnerManager.ownerKeyOf(four[3]);
  async function build() {
    const doc = new Collections.Building({
      _id: 'aaaaaaaaaaaaaaaaaaaa7001',
      realmId: REALM_ID,
      name: ALFA,
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' },
      atakPrefix: '999123',
      units: [
        {
          atakNumber: '99912300001',
          propertyId: 'aaaaaaaaaaaaaaaaaaaa7002',
          isManaged: true,
          occupancyType: 'vacant',
          generalThousandths: 1000,
          heatingThousandths: 1000,
          elevatorThousandths: 1000,
          surface: 50,
          floor: 1,
          owners: four
        }
      ],
      expenses: [
        {
          _id: EXPENSE,
          name: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
          type: 'other',
          allocationMethod: 'general_thousandths',
          amount: 0,
          isRecurring: true,
          isVariable: true,
          trackOwnerExpense: true,
          ownerAmount: 0,
          chargeOwnerWhenVacant: false,
          startTerm: 2026090100
        }
      ]
    });
    doc.save = async () => doc;
    docs = [doc];
    const at = { realm: REALM, params: { id: String(doc._id) } };
    await BM.addRepair(
      {
        ...at,
        body: {
          title: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ',
          category: 'plumbing',
          status: 'completed',
          actualCost: 0.08,
          estimatedCost: 0,
          chargeableTo: 'owners',
          tenantSharePercentage: 0,
          allocationMethod: 'general_thousandths',
          chargeTerm: NOV
        }
      },
      makeRes()
    );
    const nov = (await pageOf(FOURTH)).charges.find((c) => c.term === NOV);
    expect((await pay(0.02, [{ ownerExpenseId: nov.ownerExpenseId, amount: 0.02 }], FOURTH)).allocatedTotal).toBe(0.02);
    const repairId = String(doc.repairs[0]._id);
    const repair = { ...at, params: { ...at.params, repairId } };
    await BM.updateRepair({ ...repair, body: { status: 'cancelled' } }, makeRes());
    await BM.updateRepair({ ...repair, body: { status: 'completed', actualCost: 0.02 } }, makeRes());
    await BM.saveMonthlyStatement(
      {
        ...at,
        body: {
          term: String(DEC),
          expenses: [{ expenseId: EXPENSE, amount: 0, description: 'ΔΟΚΙΜΗ ΕΞΟΔΟ', allocationMethod: 'general_thousandths' }],
          ownerExpenses: [{ expenseId: EXPENSE, amount: 0.12, description: 'ΔΟΚΙΜΗ ΕΞΟΔΟ' }]
        }
      },
      makeRes()
    );
    return doc;
  }

  it('the stored rows are what the writers leave: a credit 0 holding 0,02, the repair 0,02, December 0,12', async () => {
    const doc = await build();
    expect(
      doc.ownerMonthlyExpenses.map((r) => [r.source, r.term, r.amount, r.payments.map((x) => x.amount)])
    ).toEqual([
      ['credit', NOV, 0, [0.02]],
      ['repair', NOV, 0.02, []],
      ['expense', DEC, 0.12, []]
    ]);
  });

  it('every line of the fourth owner reads settled; the list, the page and the window owe nothing; 0,01 is refused', async () => {
    await build();
    const page = await pageOf(FOURTH);
    expect(lines(page)).toEqual([
      [NOV, 0, 0.02, 0, true],
      [NOV, -0.01, 0, 0, true],
      [DEC, 0.03, 0, 0, true]
    ]);
    expect(windowOf(page)).toEqual([]);
    expect(await listOf(FOURTH)).toEqual({ paid: 0.02, total: 0.02, owed: 0 });
    const dec = page.charges.find((c) => c.term === DEC);
    await expect(pay(0.01, [{ ownerExpenseId: dec.ownerExpenseId, amount: 0.01 }], FOURTH)).rejects.toMatchObject({
      statusCode: 422
    });
    expect(walkOf(DEC, FOURTH).settled.leftover.get(String(docs[0]._id))).toBe(0);
  });

  it('the statement and the export say the same: December 0,03 · −0,03 · 0 · 0 · «Υπόλοιπο πληρωτέο 0,00 €», nothing owed', async () => {
    await build();
    expect(await pagesOf(String(DEC), FOURTH)).toEqual([[DEC, 0.03, -0.03, 0, 0, 0]]);
    const x = await exportOf(2026, four[3].name);
    expect(owedCell(x, 11)).toBeNull();
    expect(owedCell(x, 12)).toBeNull();
    expect(x['Total owed'] ?? 0).toBe(0);
  });
});

// ── 9. random organisations ─────────────────────────────────────────────────────────────────
function ownIds(world) {
  for (const b of world.buildings) {
    const own = (id) => (id == null ? id : `${b._id}:${id}`);
    for (const e of b.expenses) e._id = own(e._id);
    for (const r of b.repairs) r._id = own(r._id);
    for (const row of b.ownerMonthlyExpenses) row.expenseId = own(row.expenseId);
  }
  return world;
}
const byBuilding = (charges) => {
  const m = new Map();
  charges.forEach((c, i) => {
    const b = c.buildingId == null ? '' : String(c.buildingId);
    if (!m.has(b)) m.set(b, []);
    m.get(b).push(i);
  });
  return m;
};
/** B(M) of the order over some of the lines: Σ (amount − cash) of the months ≤ M */
const balanceOf = (charges, idxs, M) =>
  idxs
    .filter((i) => Number(charges[i].term) <= M)
    .sort((x, y) => Number(charges[x].term) - Number(charges[y].term) || x - y)
    .reduce((s, i) => r2(s + r2((Number(charges[i].amount) || 0) - (Number(charges[i].paidAmount) || 0))), 0);
/** does any month's line hold more than its worth after step 1, in a building? (no extra: nothing to walk) */
function holdsAnExtra(charges) {
  for (const idxs of byBuilding(charges).values()) {
    const netted = FrozenStatement.netOwnerChargeOutstanding(idxs.map((i) => charges[i]));
    const byMonth = new Map();
    idxs.forEach((i, j) => {
      const c = charges[i];
      byMonth.set(c.term, r2((byMonth.get(c.term) || 0) + r2((netted.get(j) ?? 0) - r2(c.amount - c.paidAmount))));
    });
    if ([...byMonth.values()].some((e) => e > 0.005)) return true;
  }
  return false;
}
/**
 * One more building in a third of the worlds, of the shape a cancelled and re-completed repair leaves
 * (amendment 1): one apartment of three or four owners in equal shares, a month with a `credit` row 0
 * holding some cents paid by one of them beside its re-opened repair of a few cents (its slices round
 * to one below 0), and later months with owner charges, some paid.
 */
function addCreditGroupBuilding(world, R, seed, U) {
  const n = R.chance(0.8) ? 4 : 3;
  const owners = Array.from({ length: n }, (_, i) => ({
    name: `ΔΟΚΙΜΗ ΣΥΝΙΔΙΟΚΤΗΤΗΣ ${seed}-${i}`,
    taxId: `9990000${50 + i}`,
    percentage: 100 / n
  }));
  const id = `neg${seed}`;
  // the credit group's month has come (U), the later ones may not have
  const months = TERMS.slice(R.int(0, TERMS.indexOf(U)));
  const t = months[0];
  const repair = `${id}:r`;
  // the carrier slice (the last owner's) is the one that rounds below 0
  const payer = R.chance(0.8) ? owners[n - 1] : R.pick(owners);
  const rows = [
    {
      _id: `${id}-c`,
      expenseId: repair,
      source: 'credit',
      propertyId: `${id}-p`,
      term: t,
      amount: 0,
      payments: [{ amount: R.int(1, 9) / 100, date: '2025-06-05', type: 'cash', ownerKey: OwnerManager.ownerKeyOf(payer) }],
      paid: false
    },
    { _id: `${id}-r`, expenseId: repair, source: 'repair', propertyId: `${id}-p`, term: t, amount: R.pick([0.02, 0.02, 0.06, 0.1, R.int(1, 10) / 100]), payments: [], paid: false }
  ];
  for (const m of months.slice(1, R.int(2, 4))) {
    const amount = R.int(1, 40) / 100;
    rows.push({
      _id: `${id}-${m}`,
      expenseId: `${id}:e`,
      source: 'expense',
      propertyId: `${id}-p`,
      term: m,
      amount,
      payments: R.chance(0.3) ? [{ amount: R.int(1, 40) / 100, date: '2025-06-05', type: 'cash', ownerKey: OwnerManager.ownerKeyOf(R.pick(owners)) }] : [],
      paid: false
    });
  }
  world.buildings.push({
    _id: id,
    realmId: REALM_ID,
    name: `ΚΤΙΡΙΟ ${id}`,
    units: [{ _id: `${id}-u`, propertyId: `${id}-p`, atakNumber: `AK-${id}`, floor: 1, owners }],
    expenses: [],
    repairs: [],
    ownerMonthlyExpenses: rows
  });
}
const summaryOf = (agg) => agg && { ...OwnerManager._serializeOwnerSummary(agg), charges: agg.charges };

describe('random organisations', () => {
  it('the closed form of the rule, on the code and on the model; what the walk never moves; the statement’s blocks', () => {
    const WORLDS = 900;
    const seen = {
      worlds: 0,
      checks: 0,
      carried: 0,
      ahead: 0,
      negativeWorlds: 0,
      belowZeroWorlds: 0,
      coOwned: 0,
      multi: 0,
      credit: 0,
      toCome: 0,
      noExtra: 0,
      blocks: 0,
      negativeBlocks: 0,
      oneBuildingPages: 0
    };
    for (let seed = 1; seed <= WORLDS; seed++) {
      const world = ownIds(makeWorld(seed));
      const R = makeRng(seed + 7919);
      const occupied = makeOccupied(world, R);
      const U = R.pick(TERMS.slice(2));
      if (seed % 3 === 0) addCreditGroupBuilding(world, R, seed, U);
      const buildings = world.buildings;
      seen.worlds++;
      const now = OwnerManager._aggregateOwners(buildings, occupied, undefined, undefined, U);
      const before = Frozen._aggregateOwners(buildings, occupied, undefined, undefined, U);
      expect([...now.keys()]).toEqual([...before.keys()]);
      let extra = false;
      if ([...now.values()].some((a) => a.charges.some((c) => c.amount < 0))) seen.negativeWorlds++;
      if (
        [...before.values()].some((a) =>
          [...byBuilding(a.charges).values()].some((idxs) => {
            const step1 = FrozenStatement.netOwnerChargeOutstanding(idxs.map((i) => a.charges[i]));
            return idxs.some((i, j) => a.charges[i].term <= U && (step1.get(j) ?? 0) < 0);
          })
        )
      )
        seen.belowZeroWorlds++;
      for (const [key, agg] of now) {
        const old = before.get(key);
        // the walk moves no cash: every line's amount and cash, and the two totals
        expect(agg.charges.map((c) => [c.ownerExpenseId, c.term, c.amount, c.paidAmount])).toEqual(
          old.charges.map((c) => [c.ownerExpenseId, c.term, c.amount, c.paidAmount])
        );
        expect([agg.totalAmount, agg.totalPaid]).toEqual([old.totalAmount, old.totalPaid]);
        if (holdsAnExtra(old.charges)) extra = true;
        if (agg.buildingIds.size > 1) seen.multi++;
        if (agg.charges.some((c) => c.coOwners)) seen.coOwned++;
        if (agg.charges.some((c) => c.source === 'credit')) seen.credit++;
        if (agg.charges.some((c) => c.term > U)) seen.toCome++;
        // for every building and month M ≤ U: Σ remainders up to M = max(0, B(M)), leftover = max(0, −B(M))
        const parts = byBuilding(agg.charges);
        for (const M of TERMS.filter((t) => t <= U)) {
          const settled = OwnerStatement.settleOwnerCharges(agg.charges, M);
          const model = walkModel(agg.charges, M);
          const modelLeft = leftoverModel(agg.charges, M);
          for (const [b, idxs] of parts) {
            seen.checks++;
            const B = balanceOf(agg.charges, idxs, M);
            const upTo = idxs.filter((i) => Number(agg.charges[i].term) <= M);
            const left = settled.leftover.get(b) ?? 0;
            // no two signs cancel: every remainder of a month ≤ M is ≥ 0, and the positive ones add up
            for (const i of upTo) expect(settled.get(i)).toBeGreaterThanOrEqual(0);
            for (const i of upTo) expect(model[i]).toBeGreaterThanOrEqual(0);
            expect(upTo.reduce((s, i) => r2(s + Math.max(0, settled.get(i))), 0)).toBe(Math.max(0, B));
            expect(upTo.reduce((s, i) => r2(s + settled.get(i)), 0)).toBe(Math.max(0, B));
            expect(left).toBe(Math.max(0, r2(-B)));
            expect(left > 0.005 && Math.max(0, B) > 0.005).toBe(false);
            // the model, worked out on its own, says the same
            expect(upTo.reduce((s, i) => r2(s + model[i]), 0)).toBe(Math.max(0, B));
            expect(modelLeft.get(b) ?? 0).toBe(Math.max(0, r2(-B)));
            // lines after M neither give nor receive: step 1's figure
            const step1 = FrozenStatement.netOwnerChargeOutstanding(idxs.map((i) => agg.charges[i]));
            idxs.forEach((i, j) => {
              if (!(Number(agg.charges[i].term) <= M)) expect(settled.get(i)).toBe(step1.get(j) ?? 0);
            });
            if (left > 0.005) seen.ahead++;
          }
          if (M === U) {
            // the list is the walk at U
            agg.charges.forEach((c, i) => expect(c.outstanding).toBe(settled.get(i)));
            // the payment window's rows (and pay()'s cap, which reads the same lines) of the months
            // that have come: what he owes there, per building and over his buildings
            const rows = (idxs) =>
              idxs
                .filter((i) => Number(agg.charges[i].term) <= U && agg.charges[i].outstanding > 0.005)
                .reduce((s, i) => r2(s + agg.charges[i].outstanding), 0);
            for (const idxs of parts.values())
              expect(rows(idxs)).toBe(Math.max(0, balanceOf(agg.charges, idxs, U)));
            expect(rows(agg.charges.map((_, i) => i))).toBe(agg.totalOutstanding);
            if (agg.charges.some((c, i) => c.outstanding < old.charges[i].outstanding - 0.005)) seen.carried++;
          }
        }
      }
      // a world with no line above its worth: every answer is the code before this order's (and
      // the model is step 1 alone, as it was)
      if (!extra) {
        seen.noExtra++;
        for (const [key, agg] of now) {
          expect(summaryOf(agg)).toEqual(summaryOf(before.get(key)));
          for (const idxs of byBuilding(agg.charges).values()) {
            const step1 = FrozenStatement.netOwnerChargeOutstanding(idxs.map((i) => agg.charges[i]));
            const model = walkModel(agg.charges, U);
            idxs.forEach((i, j) => expect(model[i]).toBe(step1.get(j) ?? 0));
          }
        }
      }
      // the statement: per block B of its building at the month before, signed; Σ over the blocks =
      // Σ over his buildings; a one-building owner's closing of M is his previous of the month after
      for (const [key] of now) {
        if (key.startsWith('loipoi:')) continue;
        const history = OwnerStatement.buildOwnerStatement(buildings, key, [], occupied).charges;
        if (!history.length) continue;
        const frozenHistory = FrozenStatement.buildOwnerStatement(buildings, key, [], occupied).charges;
        const parts = byBuilding(history);
        for (const M of TERMS) {
          const items = history.filter((c) => c.term === M);
          const previous = OwnerStatement.ownerOutstandingBefore(history, M);
          const B = [...parts.values()].reduce((s, idxs) => r2(s + balanceOf(history, idxs, M - 1)), 0);
          expect(previous).toBe(B);
          if (!extra) expect(previous).toBe(FrozenStatement.ownerOutstandingBefore(frozenHistory, M));
          if (!items.length) continue;
          const blocks = OwnerStatement.ownerStatementBlocks(history, items, M);
          for (const blk of blocks) {
            seen.blocks++;
            if (blk.previous < -0.005) seen.negativeBlocks++;
            expect(blk.previous).toBe(balanceOf(history, parts.get(blk.buildingId), M - 1));
          }
          expect(blocks.reduce((s, b) => r2(s + b.previous), 0)).toBe(
            [...parts.entries()]
              .filter(([b]) => blocks.some((x) => x.buildingId === b))
              .reduce((s, [, idxs]) => r2(s + balanceOf(history, idxs, M - 1)), 0)
          );
          // every building left out has nothing carried
          for (const [b, idxs] of parts)
            if (!blocks.some((x) => x.buildingId === b))
              expect(Math.abs(balanceOf(history, idxs, M - 1))).toBeLessThanOrEqual(0.005);
          if (parts.size === 1) {
            seen.oneBuildingPages++;
            const page = OwnerStatement.ownerStatementPage(history, items, M);
            const next = TERMS[TERMS.indexOf(M) + 1] ?? termOf(2027, 1);
            expect(OwnerStatement.ownerOutstandingBefore(history, next)).toBe(page.payable);
          }
        }
      }
    }
    if (process.env.CARRY_COUNTS) console.log(JSON.stringify(seen));
    expect(seen.worlds).toBe(WORLDS);
    // the generator really exercises what it claims to
    expect(seen.carried).toBeGreaterThan(50);
    expect(seen.ahead).toBeGreaterThan(500);
    expect(seen.negativeWorlds).toBeGreaterThan(5);
    expect(seen.belowZeroWorlds).toBeGreaterThan(30);
    expect(seen.coOwned).toBeGreaterThan(100);
    expect(seen.multi).toBeGreaterThan(100);
    expect(seen.credit).toBeGreaterThan(50);
    expect(seen.toCome).toBeGreaterThan(50);
    expect(seen.noExtra).toBeGreaterThan(30);
    expect(seen.negativeBlocks).toBeGreaterThan(50);
    expect(seen.oneBuildingPages).toBeGreaterThan(200);
  }, 300000);
});
