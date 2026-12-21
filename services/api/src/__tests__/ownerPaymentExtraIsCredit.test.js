/* eslint-env node, jest */
/**
 * WIN — what an owner pays above his charges is kept as his credit in one building.
 *
 * The payment window («Καταχώρηση πληρωμής ιδιοκτήτη») paid every listed line and dropped the rest:
 * 150 typed by an owner who owed 100 recorded 100, and an owner who owed nothing could not be paid
 * at all. His rule (13/12/2026): an extra is kept as his credit in that building; an owner who owes
 * nothing can be paid ahead; a credit never pays another building. `pay()` now stores the extra as
 * ONE owner row of source `credit` in his building (with two or more, the one he picks: without a
 * choice nothing is written), named «Πίστωση από καταβολή», its one payment tagged with his key and
 * the payment's id, so the same payment typed again is recognised whole.
 *
 * Every request goes through the real `pay()` on stored buildings: real Building documents, which
 * are saved only when they validate (a row without `expenseId` makes its building impossible to
 * save), read back by the real readers. Synthetic data only: ΔΟΚΙΜΗ names, tax numbers of the
 * 9990000xx band, round amounts.
 */
import { jest } from '@jest/globals';
import fs from 'node:fs';
import i18n from 'i18n';
import { Collections, Service } from '@microrealestate/common';
import * as OwnerManager from '../managers/ownermanager.ts';
import * as Accounting from '../managers/accountingmanager.ts';
import * as StatementData from '../../../pdfgenerator/data/owner_statement/index.js';
import { stableOwnerTxnId } from '../utils/ownerpaymenttxn.ts';

const LOCALES = ['en', 'fr-FR', 'pt-BR', 'de-DE', 'es-CO', 'el'];
const readLocale = (name) =>
  JSON.parse(fs.readFileSync(new URL(`../locales/${name}.json`, import.meta.url)));
const REALM_ID = 'aaaaaaaaaaaaaaaaaaaa0102';
let REALM = { _id: REALM_ID, name: 'ΔΟΚΙΜΗ ΟΡΓΑΝΙΣΜΟΣ', locale: 'el', currency: 'EUR', addresses: [], contacts: [] };
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const NOV = termOf(2026, 11);
const DEC = termOf(2026, 12);
const JAN = termOf(2027, 1);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const clone = (x) => JSON.parse(JSON.stringify(x));
const NAME_EL = 'Πίστωση από καταβολή';
const SELECT = 'Επιλέξτε κτίριο';

// ── the clock: only `Date` moves ───────────────────────────────────────────────────────
const ALL_BUT_DATE = [
  'hrtime', 'nextTick', 'performance', 'queueMicrotask', 'requestAnimationFrame',
  'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback', 'setImmediate',
  'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'
];
const at = (iso) => jest.useFakeTimers({ now: new Date(iso), doNotFake: ALL_BUT_DATE });
// «Dec» = 20/12/2026, «Jan» = 15/01/2027, at 12:00 in Athens
const atDec = () => at('2026-12-20T10:00:00Z');
const atJan = () => at('2027-01-15T10:00:00Z');

// ── the database: plain documents; a request gets fresh Building documents ─────────────
let store = {}; // building id → the stored document (as JSON)
let order = []; // the order `find` returns them in
const failing = new Map(); // building id → the error its save throws
const failingOnce = new Map(); // building id → the error its NEXT save throws, once
const events = []; // 'find' / 'saved <id>' in the order they happen
let saveDelay = 0; // ms a save takes (two requests at once then both read before either writes)
const ORIGINAL = {};
beforeAll(() => {
  i18n.configure({
    locales: LOCALES,
    defaultLocale: 'en',
    objectNotation: false,
    updateFiles: false,
    syncFiles: false,
    staticCatalog: Object.fromEntries(LOCALES.map((l) => [l, readLocale(l)]))
  });
  ORIGINAL.find = Collections.Building.find;
  ORIGINAL.realm = Collections.Realm.findById;
  ORIGINAL.tenant = Collections.Tenant.find;
  ORIGINAL.property = Collections.Property.find;
  ORIGINAL.service = Service.getInstance;
  Collections.Building.find = () => {
    events.push('find');
    const docs = order.map((id) => {
      const doc = new Collections.Building(clone(store[id]));
      doc.save = async function save() {
        if (failing.has(id)) throw failing.get(id);
        if (failingOnce.has(id)) {
          const error = failingOnce.get(id);
          failingOnce.delete(id);
          throw error;
        }
        if (saveDelay) await new Promise((resolve) => setTimeout(resolve, saveDelay));
        await this.validate();
        store[id] = clone(this.toObject());
        events.push(`saved ${id}`);
        return this;
      };
      return doc;
    });
    return {
      lean: async () => order.map((id) => clone(store[id])),
      then: (resolve, reject) => Promise.resolve(docs).then(resolve, reject)
    };
  };
  Collections.Realm.findById = () => ({ lean: async () => REALM });
  Collections.Tenant.find = () => ({ lean: async () => [] });
  Collections.Property.find = () => ({ lean: async () => [] });
  Service.getInstance = () => ({
    envConfig: { getValues: () => ({ TEMPLATES_DIRECTORY: '/tmp/templates', APP_NAME: 'MicroRealEstate' }) }
  });
});
afterAll(() => {
  Collections.Building.find = ORIGINAL.find;
  Collections.Realm.findById = ORIGINAL.realm;
  Collections.Tenant.find = ORIGINAL.tenant;
  Collections.Property.find = ORIGINAL.property;
  Service.getInstance = ORIGINAL.service;
  jest.useRealTimers();
});
beforeEach(() => {
  atDec();
  store = {};
  order = [];
  failing.clear();
  failingOnce.clear();
  events.length = 0;
  saveDelay = 0;
  REALM = { ...REALM, locale: 'el' };
});

// ── the fixtures ───────────────────────────────────────────────────────────────────────
let seq = 0;
const oid = (p = 'a') => `${p.repeat(4)}${String(++seq).padStart(20, '0')}`.slice(-24);
const person = (name, taxId, percentage = 100) => ({ type: 'external', name, taxId, percentage });
const W = person('ΔΟΚΙΜΗ ΩΜΕΓΑ', '999000071');
const V = person('ΔΟΚΙΜΗ ΨΙ', '999000072');
const KW = OwnerManager.ownerKeyOf(W);
const KV = OwnerManager.ownerKeyOf(V);
const cash = (amount, ownerKey = KW, extra = {}) => ({
  date: '2026-12-05T00:00:00.000Z', amount, type: 'cash', reference: '', description: '', ownerKey, txnId: null, ...extra
});
/** a building as the database holds it: `apts` [{ owners }], `lines` [[apt index, term, amount, payments]] */
function building(name, apts, lines = [], { id = oid('b'), credits = [] } = {}) {
  const expenseId = oid('e');
  const units = apts.map((a, i) => ({
    _id: oid('c'), atakNumber: `99912300${String(seq).padStart(3, '0')}${i}`, propertyId: a.unlinked ? null : oid('d'),
    floor: 1, generalThousandths: Math.round(1000 / apts.length), owners: a.owners
  }));
  const row = ([apt, term, amount, payments = []], source = 'expense') => ({
    _id: oid('f'), expenseId: source === 'credit' ? oid('e') : expenseId, term, amount,
    description: `${name} Κοινόχρηστα`, propertyId: units[apt].propertyId, source, payments,
    paid: amount > 0 && payments.reduce((s, p) => s + p.amount, 0) >= amount - 0.005
  });
  const doc = new Collections.Building({
    _id: id, realmId: REALM_ID, name, atakPrefix: '999123', units,
    expenses: [{ _id: expenseId, name: `${name} Κοινόχρηστα`, type: 'other', allocationMethod: 'general_thousandths', amount: 0, isRecurring: true, isVariable: true, trackOwnerExpense: true, startTerm: 2026010100 }],
    repairs: [],
    ownerMonthlyExpenses: [...lines.map((l) => row(l)), ...credits.map((l) => row(l, 'credit'))]
  });
  store[String(doc._id)] = clone(doc.toObject());
  order.push(String(doc._id));
  return { id: String(doc._id), name, expenseId, pid: units.map((u) => u.propertyId) };
}
const docOf = (b) => store[b.id];
const rowsOf = (b) => docOf(b).ownerMonthlyExpenses;
const creditRows = (b) => rowsOf(b).filter((r) => r.source === 'credit');
/** design example (c): ΑΛΦΑ his Μ1 (December 50 with 100 paid: credit 50) and Μ2 of V (50 owed); ΒΗΤΑ his Μ3,
 *  November 100 owed; nothing to come */
function caseC({ betaFirst = false } = {}) {
  const make = () => ({
    alfa: building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ ΑΛΦΑ', [{ owners: [W] }, { owners: [V] }], [
      [0, DEC, 50, [cash(100)]], [1, DEC, 50]
    ])
  });
  const beta = () => building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ ΒΗΤΑ', [{ owners: [W] }], [[0, NOV, 100]]);
  if (betaFirst) {
    const b = beta();
    return { ...make(), beta: b };
  }
  const a = make();
  return { ...a, beta: beta() };
}
/** ΑΛΦΑ's January statement saved after the payment (60 on Μ1, 60 on Μ2: a month to come) */
function januaryOf(alfa) {
  const doc = store[alfa.id];
  for (const pid of alfa.pid)
    doc.ownerMonthlyExpenses.push({
      _id: oid('f'), expenseId: alfa.expenseId, term: JAN, amount: 60, description: `${alfa.name} Κοινόχρηστα`,
      propertyId: pid, source: 'expense', payments: [], paid: false, paidDate: null
    });
}
const snapshot = () => clone({ store, order });

// ── the requests and the readers ───────────────────────────────────────────────────────
const makeRes = () => {
  const res = { json: jest.fn(), send: jest.fn(), header: jest.fn(), status: jest.fn() };
  res.header.mockReturnValue(res);
  res.status.mockReturnValue(res);
  return res;
};
/** the payment as the window sends it: the id derived from what was typed */
function payload(ownerKey, amount, { allocation, reference = 'ΔΟΚΙΜΗ-150', creditBuildingId, date = '2026-12-21', description = '' } = {}) {
  const base = { date, amount, type: 'transfer', reference, description, ...(allocation ? { allocation } : {}) };
  return { ...base, txnId: stableOwnerTxnId(ownerKey, base), ...(creditBuildingId ? { creditBuildingId } : {}) };
}
async function pay(ownerKey, payment, realm = REALM) {
  const res = makeRes();
  try {
    await OwnerManager.pay({ realm, params: { ownerKey }, body: { payment } }, res);
  } catch (e) {
    return { status: e.statusCode ?? e.status ?? 500, el: e.el, message: e.message };
  }
  return { status: 200, ...res.json.mock.calls[0][0] };
}
const money = (r) => ({
  status: r.status,
  ...(r.message ? { el: r.el, message: r.message } : {}),
  ...(r.allocatedTotal !== undefined ? { allocatedTotal: r.allocatedTotal } : {}),
  ...(r.reconciledTotal !== undefined ? { reconciledTotal: r.reconciledTotal } : {}),
  ...(r.alreadyRecorded !== undefined ? { alreadyRecorded: r.alreadyRecorded } : {})
});
async function list(ownerKey = KW) {
  const res = makeRes();
  await OwnerManager.all({ realm: REALM, query: {} }, res);
  const o = res.json.mock.calls[0][0].find((x) => x.ownerKey === ownerKey);
  return { paid: o.totalPaid, total: o.totalAmount, owed: o.totalOutstanding, credit: o.totalCredit };
}
async function page(ownerKey = KW) {
  const res = makeRes();
  await OwnerManager.one({ realm: REALM, params: { ownerKey } }, res);
  return res.json.mock.calls[0][0];
}
const chargeOf = async (b, term, ownerKey = KW) =>
  (await page(ownerKey)).charges.find((c) => c.buildingId === b.id && c.term === term && c.source !== 'credit');
const windowRows = (p) =>
  p.charges.filter((c) => c.outstanding > 0.005).map((c) => [c.buildingName, c.term, c.amount, c.outstanding]);
const nowTerm = () => {
  const d = new Date(new Date().toLocaleString('en-US', { timeZone: 'Europe/Athens' }));
  return termOf(d.getFullYear(), d.getMonth() + 1);
};
async function card(b) {
  const lean = (await Collections.Building.find().lean()).find((x) => String(x._id) === b.id);
  const bar = await OwnerManager.ownerBarOfBuildingByYear(REALM_ID, REALM, lean, Math.floor(nowTerm() / 1000000), nowTerm());
  return { owed: bar.owed, paid: bar.paid, credit: bar.credit };
}
/** the statement of `term` as the PDF's data carries it: its lines and its closing blocks */
async function statement(term, ownerKey = KW) {
  const data = await StatementData.get({ ownerKey, term: String(term), realmId: REALM_ID });
  const r = data.tenant.rents.find((x) => x.term === term);
  const five = (t) => [t.subTotal, t.balance, t.invoiceGrandTotal, t.payment, t.newBalance];
  return {
    lines: r.buildingCharges.map((c) => [c.buildingName, c.description, c.amount]),
    blocks: r.buildingBlocks ? r.buildingBlocks.map((b) => [b.buildingName, ...five(b.total)]) : [['', ...five(r.total)]]
  };
}
/** his row of the owners' Excel of `year` */
async function excel(year, name = W.name) {
  const res = makeRes();
  await Accounting.csv.ownerSettlements({ realm: { ...REALM, locale: 'en' }, params: { year: String(year) } }, res);
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.send.mock.calls[0][0]);
  const ws = wb.worksheets[0];
  const header = [];
  ws.getRow(1).eachCell((cell, col) => (header[col] = String(cell.value)));
  let found = null;
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const cells = {};
    header.forEach((h, col) => (cells[h] = row.getCell(col).value));
    if (cells.Name === name) found = cells;
  });
  return found;
}
/** Σ of the cash on a building's rows per payer's tag */
function cashByTag(b) {
  const out = {};
  for (const r of rowsOf(b)) for (const p of r.payments || []) out[p.ownerKey || ''] = r2((out[p.ownerKey || ''] || 0) + p.amount);
  return out;
}
/** the credit row exactly as the order fixes it (census §4, shape 1b) */
function expectCreditRow(row, b, { amount, propertyId, pl, ownerKey = KW, term = DEC, description = NAME_EL }) {
  expect(row).toEqual({
    _id: expect.any(String),
    expenseId: expect.stringMatching(/^[0-9a-f]{24}$/),
    term,
    amount: 0,
    description,
    propertyId,
    source: 'credit',
    paid: false,
    paidDate: null,
    payments: [
      { date: `${pl.date}T00:00:00.000Z`, amount, type: pl.type, reference: pl.reference, description: pl.description, ownerKey, txnId: pl.txnId }
    ]
  });
  // a fresh id: no expense, no repair and no other row of the building has it
  const doc = docOf(b);
  const taken = [
    ...(doc.expenses || []).map((e) => String(e._id)),
    ...(doc.repairs || []).map((r) => String(r._id)),
    ...doc.ownerMonthlyExpenses.filter((r) => r._id !== row._id).map((r) => String(r.expenseId))
  ];
  expect(taken).not.toContain(row.expenseId);
}

// ── must-hold 1 ────────────────────────────────────────────────────────────────────────
describe('must-hold 1 — example (c): ΑΛΦΑ 50 ahead, ΒΗΤΑ owing 100; 150 in «Αυτόματα»', () => {
  it('no building chosen: 422 «Επιλέξτε κτίριο», marked Greek, and NOTHING is written (not ΒΗΤΑ’s 100 either)', async () => {
    caseC();
    const before = snapshot();
    expect(money(await pay(KW, payload(KW, 150)))).toEqual({ status: 422, el: true, message: SELECT });
    expect(snapshot()).toEqual(before);
  });
  it('a building that is not his, or that does not exist: the same 422, nothing written', async () => {
    caseC();
    const other = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ ΓΑΜΜΑ', [{ owners: [V] }], [[0, DEC, 40]]);
    const before = snapshot();
    for (const creditBuildingId of [other.id, 'bbbbbbbbbbbbbbbbbbbbbbbb', { $ne: null }]) {
      expect(money(await pay(KW, { ...payload(KW, 150), creditBuildingId }))).toEqual({ status: 422, el: true, message: SELECT });
    }
    expect(snapshot()).toEqual(before);
  });
  it('ΑΛΦΑ chosen: 100 on ΒΗΤΑ’s November, 50 stored as ONE credit row in ΑΛΦΑ of the order’s shape; the answer counts the whole 150', async () => {
    const { alfa, beta } = caseC();
    const pl = payload(KW, 150, { creditBuildingId: alfa.id });
    const alfaBefore = clone(rowsOf(alfa));
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 150 });
    // ΒΗΤΑ: an ordinary 100 on November
    const nov = rowsOf(beta)[0];
    expect(nov.payments).toEqual([
      { date: '2026-12-21T00:00:00.000Z', amount: 100, type: 'transfer', reference: 'ΔΟΚΙΜΗ-150', description: '', ownerKey: KW, txnId: pl.txnId }
    ]);
    expect(nov.paid).toBe(true);
    expect(creditRows(beta)).toEqual([]);
    // ΑΛΦΑ: every row it had, untouched, and one row more
    expect(rowsOf(alfa).slice(0, alfaBefore.length)).toEqual(alfaBefore);
    expect(rowsOf(alfa)).toHaveLength(alfaBefore.length + 1);
    expectCreditRow(rowsOf(alfa)[alfaBefore.length], alfa, { amount: 50, propertyId: alfa.pid[0], pl });
  });
  it('the readers: the list 250 / 150, credit 100, no debt; his page; ΑΛΦΑ’s card; the Excel; the statement’s December', async () => {
    const { alfa, beta } = caseC();
    expect(await list()).toEqual({ paid: 100, total: 150, owed: 100, credit: 50 });
    await pay(KW, payload(KW, 150, { creditBuildingId: alfa.id }));
    expect(await list()).toEqual({ paid: 250, total: 150, owed: 0, credit: 100 });
    const p = await page();
    expect(p.totalCredit).toBe(100);
    expect(p.buildingBalances).toEqual([{ buildingId: alfa.id, buildingName: alfa.name, outstanding: 0, credit: 100 }]);
    // his page: the line of this month «Λοιπά (Πίστωση από καταβολή)» 0 / 50 / 0, and the payment in the history
    const line = p.charges.find((c) => c.source === 'credit');
    expect([line.buildingId, line.term, line.description, line.amount, line.paidAmount, line.outstanding]).toEqual([alfa.id, DEC, NAME_EL, 0, 50, 0]);
    expect(
      p.paymentHistory.filter((h) => h.reference === 'ΔΟΚΙΜΗ-150').map((h) => [h.buildingName, h.term, h.amount]).sort()
    ).toEqual([[alfa.name, DEC, 50], [beta.name, NOV, 100]]);
    // the window: nothing left to list; then ΑΛΦΑ's January comes in, and a month to come is not covered by a leftover
    expect(windowRows(p)).toEqual([]);
    januaryOf(alfa);
    expect(windowRows(await page())).toEqual([[alfa.name, JAN, 60, 60]]);
    // ΑΛΦΑ's card holds the credit; ΒΗΤΑ's reads an ordinary payment
    expect(await card(alfa)).toEqual({ owed: 50, paid: 150, credit: 100 });
    expect(await card(beta)).toEqual({ owed: 0, paid: 100, credit: 0 });
    // the Excel: December's payments 150, Σ 250, nothing owed, credit 100
    const x = await excel(2026);
    expect([x['December (Payment)'], x['Total payments'], x['Total owed'], x['Credit balance']]).toEqual([150, 250, 0, 100]);
    // the statement's December: a line «… - Πίστωση από καταβολή» of 0,00 and ΑΛΦΑ closing in credit 100
    const s = await statement(DEC);
    expect(s.lines).toContainEqual([alfa.name, NAME_EL, 0]);
    // one block: ΒΗΤΑ has no line this month and carries nothing into it (its November is paid)
    expect(s.blocks).toEqual([['', 50, 0, 50, 150, -100]]);
  });
  it('ΒΗΤΑ reads exactly as an ordinary payment of 100 leaves it', async () => {
    const { alfa, beta } = caseC();
    const nov = await chargeOf(beta, NOV);
    await pay(KW, payload(KW, 100, { allocation: [{ ownerExpenseId: nov.ownerExpenseId, amount: 100 }], reference: 'ΔΟΚΙΜΗ-100' }));
    const betaOf = async (b) => ({
      card: await card(b),
      balance: (await page()).buildingBalances.find((x) => x.buildingId === b.id) ?? null,
      lines: (await page()).charges.filter((c) => c.buildingId === b.id).map((c) => [c.term, c.amount, c.paidAmount, c.outstanding]),
      block: (await statement(DEC)).blocks.find((x) => x[0] === b.name)
    });
    const ordinary = await betaOf(beta);
    store = {};
    order = [];
    const again = caseC();
    await pay(KW, payload(KW, 150, { creditBuildingId: again.alfa.id }));
    expect(await betaOf(again.beta)).toEqual(ordinary);
    expect(ordinary.lines).toEqual([[NOV, 100, 100, 0]]);
    expect(alfa.id).not.toBe(again.alfa.id);
  });
  it('the same 150 typed again: «already recorded», 150, nothing written — whatever building is picked the second time', async () => {
    const { alfa, beta } = caseC();
    await pay(KW, payload(KW, 150, { creditBuildingId: alfa.id }));
    const after = snapshot();
    expect(money(await pay(KW, payload(KW, 150, { creditBuildingId: alfa.id })))).toEqual({ status: 200, allocatedTotal: 150, alreadyRecorded: true });
    expect(money(await pay(KW, payload(KW, 150, { creditBuildingId: beta.id })))).toEqual({ status: 200, allocatedTotal: 150, alreadyRecorded: true });
    expect(money(await pay(KW, payload(KW, 150)))).toEqual({ status: 200, allocatedTotal: 150, alreadyRecorded: true });
    expect(snapshot()).toEqual(after);
  });
  it('the line’s name is in the language the organisation is answered in, as the Excel’s headers are', async () => {
    REALM = { ...REALM, locale: 'en' };
    const { alfa } = caseC();
    await pay(KW, payload(KW, 150, { creditBuildingId: alfa.id }));
    expect(creditRows(alfa).map((r) => r.description)).toEqual(['Credit from a payment']);
  });
  it('the new key is in the six locales of the api, with the landlord’s Greek', () => {
    const want = {
      el: 'Πίστωση από καταβολή', en: 'Credit from a payment', 'de-DE': 'Guthaben aus einer Zahlung',
      'es-CO': 'Crédito de un pago', 'fr-FR': "Crédit issu d'un paiement", 'pt-BR': 'Crédito de um pagamento'
    };
    for (const l of LOCALES) expect([l, readLocale(l)['Credit from a payment']]).toEqual([l, want[l]]);
  });
});

describe('the line’s name never makes a payment fail', () => {
  afterEach(() => {
    i18n.configure({
      locales: LOCALES, defaultLocale: 'en', objectNotation: false, updateFiles: false, syncFiles: false,
      staticCatalog: Object.fromEntries(LOCALES.map((l) => [l, readLocale(l)]))
    });
  });
  it('the api’s translations not loaded: the approved Greek «Πίστωση από καταβολή», and the payment is recorded (200)', async () => {
    i18n.configure({ locales: [], staticCatalog: {}, updateFiles: false, syncFiles: false });
    expect(i18n.getLocales()).toEqual([]);
    REALM = { ...REALM, locale: 'en' };
    const one = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Β', [{ owners: [W] }], [[0, NOV, 100]]);
    expect(money(await pay(KW, payload(KW, 130)))).toEqual({ status: 200, allocatedTotal: 130 });
    expect(creditRows(one).map((r) => [r.description, r.payments[0].amount])).toEqual([[NAME_EL, 30]]);
  });
  it('loaded: the text of the organisation’s language', async () => {
    for (const [locale, name] of [['el', NAME_EL], ['de-DE', 'Guthaben aus einer Zahlung']]) {
      store = {};
      order = [];
      REALM = { ...REALM, locale };
      const one = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Β', [{ owners: [W] }], [[0, NOV, 100]]);
      await pay(KW, payload(KW, 130));
      expect(creditRows(one).map((r) => r.description)).toEqual([name]);
    }
  });
});

describe('an id reused across one person under two keys (an API caller’s explicit id): his extra is never written twice', () => {
  // two apartments of 50 / 50 with Q, 100 on each; P pays 100 under his key with an explicit id, then his
  // name is corrected in the FIRST apartment only: one person, two keys (same ΑΦΜ)
  const P = person('ΔΟΚΙΜΗ ΚΑΠΠΑ', '999000073', 50);
  const P_NEW = { ...P, name: 'ΔΟΚΙΜΗ ΚΑΠΠΑΣ' };
  const R = person('ΔΟΚΙΜΗ ΡΩ', '999000074', 50);
  const Q = person('ΔΟΚΙΜΗ ΘΗΤΑ', '999000075', 50);
  const K_OLD = OwnerManager.ownerKeyOf(P);
  const K_NEW = OwnerManager.ownerKeyOf(P_NEW);
  const TXN = 'WINTEST-ID-1';
  const explicit = (amount, txnId = TXN) => ({ date: '2026-12-21', amount, type: 'cash', reference: '', description: '', txnId });
  it('the same payment under his corrected key: «already recorded», nothing written', async () => {
    const b = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Κ', [{ owners: [P, Q] }, { owners: [P, Q] }], [[0, DEC, 100], [1, DEC, 100]]);
    expect(money(await pay(K_OLD, explicit(100)))).toEqual({ status: 200, allocatedTotal: 100 });
    store[b.id].units[0].owners[0].name = P_NEW.name;
    const before = snapshot();
    const again = await pay(K_NEW, explicit(100));
    expect([again.status, again.alreadyRecorded]).toEqual([200, true]);
    expect(snapshot()).toEqual(before);
  });
  it('the same id under ANOTHER person’s key (another ΑΦΜ): his own extra is stored in full', async () => {
    const b = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Κ', [{ owners: [R, Q] }, { owners: [{ ...P_NEW, percentage: 100 }] }], [[0, DEC, 100]]);
    expect(money(await pay(OwnerManager.ownerKeyOf(R), explicit(50)))).toEqual({ status: 200, allocatedTotal: 50 });
    // P (corrected key) owes nothing: the same id string, 100 typed → 100 his credit
    expect(money(await pay(K_NEW, explicit(100)))).toEqual({ status: 200, allocatedTotal: 100 });
    expect(creditRows(b).map((r) => [r.payments[0].amount, r.payments[0].ownerKey, r.payments[0].txnId])).toEqual([[100, K_NEW, TXN]]);
  });
});

// ── must-hold 2 and 3 ──────────────────────────────────────────────────────────────────
describe('must-hold 2 — one building: 60 typed by an owner who owes only 30 to come', () => {
  it('no building is asked: 30 on January’s line, 30 as credit there; the answer 60', async () => {
    const one = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Β', [{ owners: [W] }], [[0, NOV, 100, [cash(100)]], [0, DEC, 50, [cash(50)]], [0, JAN, 30]]);
    const pl = payload(KW, 60, { reference: 'ΔΟΚΙΜΗ-60' });
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 60 });
    const jan = rowsOf(one).find((r) => r.term === JAN);
    expect(jan.payments.map((p) => [p.amount, p.ownerKey, p.txnId])).toEqual([[30, KW, pl.txnId]]);
    expect(creditRows(one)).toHaveLength(1);
    expectCreditRow(creditRows(one)[0], one, { amount: 30, propertyId: one.pid[0], pl });
    // the list counts the months that have come: January's 30 is not yet in it, the credit of December is
    expect(await list()).toEqual({ paid: 180, total: 150, owed: 0, credit: 30 });
  });
  it('a building id sent anyway does not move the credit out of his one building', async () => {
    const one = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Β', [{ owners: [W] }], [[0, JAN, 30]]);
    const other = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Γ', [{ owners: [V] }], [[0, DEC, 40]]);
    expect(money(await pay(KW, payload(KW, 60, { creditBuildingId: other.id })))).toEqual({ status: 200, allocatedTotal: 60 });
    expect(creditRows(one).map((r) => r.payments[0].amount)).toEqual([30]);
    expect(creditRows(other)).toEqual([]);
  });
});
describe('must-hold 3 — an owner who owes NOTHING is paid ahead (the check «nothing to allocate» is gone)', () => {
  it('settled, one building: 40 is his credit there', async () => {
    const one = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Β', [{ owners: [W] }], [[0, NOV, 100, [cash(100)]]]);
    const pl = payload(KW, 40, { reference: 'ΔΟΚΙΜΗ-40' });
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 40 });
    expectCreditRow(creditRows(one)[0], one, { amount: 40, propertyId: one.pid[0], pl });
    expect(await list()).toEqual({ paid: 140, total: 100, owed: 0, credit: 40 });
  });
  it('covered by the carry (November 40, December 50 with 100 paid): 40 is his credit', async () => {
    const one = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Β', [{ owners: [W] }], [[0, NOV, 40], [0, DEC, 50, [cash(100)]]]);
    expect((await page()).charges.filter((c) => c.outstanding > 0.005)).toEqual([]);
    expect(money(await pay(KW, payload(KW, 40)))).toEqual({ status: 200, allocatedTotal: 40 });
    expect(creditRows(one).map((r) => r.payments[0].amount)).toEqual([40]);
    expect(await list()).toEqual({ paid: 140, total: 90, owed: 0, credit: 50 });
  });
  it('settled, two buildings: 422 «Επιλέξτε κτίριο» without one; with one, 40 there', async () => {
    const a = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ ΑΛΦΑ', [{ owners: [W] }], [[0, NOV, 100, [cash(100)]]]);
    const b = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ ΒΗΤΑ', [{ owners: [W] }], []);
    const before = snapshot();
    expect(money(await pay(KW, payload(KW, 40)))).toEqual({ status: 422, el: true, message: SELECT });
    expect(snapshot()).toEqual(before);
    expect(money(await pay(KW, payload(KW, 40, { creditBuildingId: b.id })))).toEqual({ status: 200, allocatedTotal: 40 });
    expect(creditRows(a)).toEqual([]);
    expect(creditRows(b).map((r) => [r.payments[0].amount, r.propertyId])).toEqual([[40, b.pid[0]]]);
  });
  it('with several apartments of his in that building: the first his page lists for it', async () => {
    const b = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Β', [{ owners: [V] }, { owners: [W] }, { owners: [W, V].map((o) => ({ ...o, percentage: 50 })) }], []);
    await pay(KW, payload(KW, 40));
    const listed = (await page()).ownedProperties.filter((o) => o.buildingId === b.id).map((o) => o.propertyId);
    expect(listed).toEqual([b.pid[1], b.pid[2]]);
    expect(creditRows(b).map((r) => r.propertyId)).toEqual([b.pid[1]]);
  });
});

// ── must-hold 4 and 5 ──────────────────────────────────────────────────────────────────
describe('must-hold 4 — «Προσαρμοσμένη κατανομή»: the TYPED amount with the lines filled', () => {
  const caseA = () =>
    building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Α', [{ owners: [W] }], [[0, NOV, 100], [0, DEC, 100], [0, JAN, 30]]);
  it('250 with November 100 and December 100: 200 on the lines, 50 his credit; January untouched', async () => {
    const a = caseA();
    const nov = await chargeOf(a, NOV);
    const dec = await chargeOf(a, DEC);
    const pl = payload(KW, 250, { allocation: [{ ownerExpenseId: nov.ownerExpenseId, amount: 100 }, { ownerExpenseId: dec.ownerExpenseId, amount: 100 }] });
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 250 });
    expect(rowsOf(a).filter((r) => r.source === 'expense').map((r) => [r.term, r2(r.payments.reduce((s, p) => s + p.amount, 0))])).toEqual([[NOV, 100], [DEC, 100], [JAN, 0]]);
    expectCreditRow(creditRows(a)[0], a, { amount: 50, propertyId: a.pid[0], pl });
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 250, alreadyRecorded: true });
  });
  it('a line above what it owes is still refused, as today (English, unmarked); lines above the amount too; nothing written', async () => {
    const a = caseA();
    const nov = await chargeOf(a, NOV);
    const dec = await chargeOf(a, DEC);
    const before = snapshot();
    expect(money(await pay(KW, payload(KW, 250, { allocation: [{ ownerExpenseId: nov.ownerExpenseId, amount: 150 }] })))).toEqual({
      status: 422, el: undefined, message: `allocation for charge ${nov.ownerExpenseId} (€150) exceeds its outstanding (€100)`
    });
    expect(money(await pay(KW, payload(KW, 150, { allocation: [{ ownerExpenseId: nov.ownerExpenseId, amount: 100 }, { ownerExpenseId: dec.ownerExpenseId, amount: 100 }] })))).toEqual({
      status: 422, el: undefined, message: 'allocation total exceeds the payment amount'
    });
    expect(snapshot()).toEqual(before);
  });
  it('«Συγκεκριμένη χρέωση»: as today, no credit', async () => {
    const a = caseA();
    const nov = await chargeOf(a, NOV);
    expect(money(await pay(KW, payload(KW, 60, { allocation: [{ ownerExpenseId: nov.ownerExpenseId, amount: 60 }] })))).toEqual({ status: 200, allocatedTotal: 60 });
    expect(creditRows(a)).toEqual([]);
  });
});
describe('must-hold 5 — the api alone', () => {
  it('«Λοιποί» is refused as today', async () => {
    building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Λ', [{ owners: [{ ...W, percentage: 60 }] }], [[0, DEC, 100]]);
    const before = snapshot();
    const loipoi = (await (async () => { const res = makeRes(); await OwnerManager.all({ realm: REALM, query: {} }, res); return res.json.mock.calls[0][0]; })()).find((o) => o.ownerKey.startsWith('loipoi:'));
    expect(money(await pay(loipoi.ownerKey, payload(loipoi.ownerKey, 500)))).toEqual({
      status: 422, el: undefined,
      message: 'Cannot record a payment for the «Λοιποί ιδιοκτήτες» placeholder — set the co-owner’s name and Α.Φ.Μ. on the unit first, then pay that owner.'
    });
    expect(snapshot()).toEqual(before);
  });
  it('an allocation smaller than the amount: the rest is his credit (300 with 50 on a line of 100); the walk then spends it on that line first, as for any credit of the building', async () => {
    const a = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Α', [{ owners: [W] }], [[0, NOV, 100]]);
    const nov = await chargeOf(a, NOV);
    expect(money(await pay(KW, payload(KW, 300, { allocation: [{ ownerExpenseId: nov.ownerExpenseId, amount: 50 }] })))).toEqual({ status: 200, allocatedTotal: 300 });
    expect(creditRows(a).map((r) => r.payments[0].amount)).toEqual([250]);
    expect(await list()).toEqual({ paid: 300, total: 100, owed: 0, credit: 200 });
  });
  it('a payment without an id (an API caller): the extra is still kept, untagged by no id', async () => {
    const a = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Α', [{ owners: [W] }], [[0, NOV, 100]]);
    const { txnId, ...pl } = payload(KW, 130);
    expect(txnId).toMatch(/^own-/);
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 130 });
    expect(creditRows(a).map((r) => [r.payments[0].amount, r.payments[0].ownerKey, r.payments[0].txnId])).toEqual([[30, KW, null]]);
  });
  it('a row without `expenseId` cannot be saved: the building refuses it (why the credit row always has one)', async () => {
    const a = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Α', [{ owners: [W] }], [[0, NOV, 100]]);
    const doc = new Collections.Building(clone(docOf(a)));
    doc.ownerMonthlyExpenses.push({ term: DEC, amount: 0, source: 'credit', payments: [cash(10)] });
    await expect(doc.validate()).rejects.toThrow(/expenseId.*required/);
  });
});

// ── must-hold 6 ────────────────────────────────────────────────────────────────────────
describe('must-hold 6 — a half-failed payment completes itself and writes the credit once', () => {
  const broken = () => Object.assign(new Error('Building validation failed: ownerMonthlyExpenses.9.expenseId: Path `expenseId` is required.'), { name: 'ValidationError' });
  it('ΒΗΤΑ saved, ΑΛΦΑ (the credit’s) refused: the error; again after the repair: 150 with 100 reconciled, ONE credit row; a third time: already recorded', async () => {
    const { alfa, beta } = caseC({ betaFirst: true });
    const pl = payload(KW, 150, { creditBuildingId: alfa.id });
    failing.set(alfa.id, broken());
    expect((await pay(KW, pl)).status).toBe(500);
    expect(rowsOf(beta)[0].payments.map((p) => [p.amount, p.txnId])).toEqual([[100, pl.txnId]]);
    expect(creditRows(alfa)).toEqual([]);
    // again while it is still broken: the error again, nothing more
    const half = snapshot();
    expect((await pay(KW, pl)).status).toBe(500);
    expect(snapshot()).toEqual(half);
    failing.delete(alfa.id);
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 150, reconciledTotal: 100 });
    expect(rowsOf(beta)[0].payments).toHaveLength(1);
    expect(creditRows(alfa)).toHaveLength(1);
    expectCreditRow(creditRows(alfa)[0], alfa, { amount: 50, propertyId: alfa.pid[0], pl });
    const done = snapshot();
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 150, alreadyRecorded: true });
    expect(snapshot()).toEqual(done);
  });
  it('ΑΛΦΑ (the credit) saved, ΒΗΤΑ changed by another window (409): again, the 100 lands and the credit is not written twice', async () => {
    const { alfa, beta } = caseC();
    const pl = payload(KW, 150, { creditBuildingId: alfa.id });
    failing.set(beta.id, Object.assign(new Error('v'), { name: 'VersionError' }));
    expect(money(await pay(KW, pl))).toEqual({
      status: 409, el: true, message: 'Το κτίριο τροποποιήθηκε από άλλο παράθυρο. Φορτώστε ξανά τη σελίδα και δοκιμάστε πάλι.'
    });
    expect(creditRows(alfa).map((r) => r.payments[0].amount)).toEqual([50]);
    failing.delete(beta.id);
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 150, reconciledTotal: 50 });
    expect(creditRows(alfa)).toHaveLength(1);
    expect(rowsOf(beta)[0].payments.map((p) => p.amount)).toEqual([100]);
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 150, alreadyRecorded: true });
  });
});

// ── must-hold 8 ────────────────────────────────────────────────────────────────────────
describe('must-hold 8 — every reader counts the extra once, as his, in the chosen building, from this month on', () => {
  it('another owner and another building never move; the cap of `pay()` is unchanged', async () => {
    const { alfa, beta } = caseC();
    const v = { list: await list(KV), card: await card(alfa), page: (await page(KV)).charges.map((c) => [c.term, c.outstanding]) };
    await pay(KW, payload(KW, 150, { creditBuildingId: alfa.id }));
    januaryOf(alfa);
    v.page.push([JAN, 60]);
    const jan = await chargeOf(alfa, JAN);
    expect({ list: await list(KV), page: (await page(KV)).charges.map((c) => [c.term, c.outstanding]) }).toEqual({ list: v.list, page: v.page });
    // the card of ΑΛΦΑ: V's 50 still owed, the credit is W's alone
    expect((await card(alfa)).owed).toBe(v.card.owed);
    expect(cashByTag(beta)).toEqual({ [KW]: 100 });
    expect(cashByTag(alfa)).toEqual({ [KW]: 150 });
    // the window's January line keeps its own cap (60): 60,01 refused, as before the payment
    const refused = await pay(KW, payload(KW, 60.01, { allocation: [{ ownerExpenseId: jan.ownerExpenseId, amount: 60.01 }], reference: 'ΔΟΚΙΜΗ-CAP' }));
    expect([refused.status, refused.message]).toEqual([422, `allocation for charge ${jan.ownerExpenseId} (€60.01) exceeds its outstanding (€60)`]);
  });
  it('at 15/01/2027 the credit covers ΑΛΦΑ’s January (60) and 40 is still shown', async () => {
    const { alfa } = caseC();
    await pay(KW, payload(KW, 150, { creditBuildingId: alfa.id }));
    januaryOf(alfa);
    atJan();
    expect(await list()).toEqual({ paid: 250, total: 210, owed: 0, credit: 40 });
    const p = await page();
    expect(windowRows(p)).toEqual([]);
    expect(p.buildingBalances).toEqual([{ buildingId: alfa.id, buildingName: alfa.name, outstanding: 0, credit: 40 }]);
    expect((await statement(JAN)).blocks).toEqual([['', 60, -100, -40, 0, -40]]);
    expect(money(await pay(KW, payload(KW, 150, { creditBuildingId: alfa.id })))).toEqual({ status: 200, allocatedTotal: 150, alreadyRecorded: true });
  });
});

// ── must-hold 10 ───────────────────────────────────────────────────────────────────────
function rng(seed) {
  let s = seed >>> 0;
  const next = () => {
    s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    s ^= s >>> 12;
    return (s >>> 0) / 4294967296;
  };
  return { next, int: (a, b) => a + Math.floor(next() * (b - a + 1)), chance: (p) => next() < p, pick: (xs) => xs[Math.floor(next() * xs.length)] };
}
const TERMS = [termOf(2026, 10), NOV, DEC, JAN];
/** a world: W in one to three buildings, sometimes with V in his apartment, V alone in another, lines to come, existing credits */
function world(R) {
  const nb = R.int(1, 3);
  const his = [];
  for (let i = 0; i < nb; i++) {
    const apts = [{ owners: [W] }];
    if (R.chance(0.4)) apts.push({ owners: [{ ...W, percentage: 50 }, { ...V, percentage: 50 }] });
    if (R.chance(0.4)) apts.push({ owners: [V] });
    const lines = [];
    apts.forEach((_, a) => {
      for (const t of TERMS) {
        if (!R.chance(0.55)) continue;
        const amount = R.int(1, 40) * 5;
        const payments = [];
        const tags = apts[a].owners.map((o) => OwnerManager.ownerKeyOf(o));
        if (R.chance(0.35)) payments.push(cash(R.int(1, Math.ceil(amount / 5) + 6) * 5, R.pick(tags)));
        lines.push([a, t, amount, payments]);
      }
    });
    const credits = R.chance(0.25) ? [[0, NOV, 0, [cash(R.int(1, 8) * 5)]]] : [];
    his.push(building(`ΔΟΚΙΜΗ ΚΤΙΡΙΟ ${i}`, apts, lines, { credits }));
  }
  if (R.chance(0.3)) building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Ψ', [{ owners: [V] }], [[0, DEC, 50]]);
  return his;
}
/** what the code before this order wrote for a payment without an extra: the slices, nothing else */
function before(dbBefore, allocation, pl) {
  const out = clone(dbBefore);
  for (const a of allocation) {
    for (const id of out.order) {
      const row = out.store[id].ownerMonthlyExpenses.find((r) => String(r._id) === a.ownerExpenseId);
      if (!row) continue;
      row.payments.push({ date: new Date(`${pl.date}T00:00:00Z`), amount: a.amount, type: pl.type, reference: pl.reference, description: pl.description, ownerKey: KW, txnId: pl.txnId });
      OwnerManager.recomputeOwnerExpensePaid(row);
    }
  }
  return clone(out);
}
const withoutStamps = (s) => {
  const out = clone(s);
  for (const id of Object.keys(out.store)) delete out.store[id].updatedDate;
  return out;
};
const leanNow = () => order.map((id) => clone(store[id]));
const totalCash = (tag) =>
  r2(order.reduce((s, id) => s + store[id].ownerMonthlyExpenses.reduce((t, r) => t + (r.payments || []).filter((p) => (p.ownerKey || '') === tag).reduce((u, p) => u + p.amount, 0), 0), 0));

describe('must-hold 10 — 500 random worlds, three modes, with and without an extra, each payment typed twice', () => {
  it('the cash grows by exactly the typed amount once; never on another tag or building; every row has an expense id; without an extra, as before', async () => {
    const seen = { auto: 0, specific: 0, custom: 0, extra: 0, plain: 0, refused: 0, multi: 0 };
    for (let n = 0; n < 500; n++) {
      store = {};
      order = [];
      const R = rng(1000 + n);
      const his = world(R);
      const agg = OwnerManager._aggregateOwners(leanNow(), new Set()).get(KW);
      const owed = agg.charges.filter((c) => c.outstanding > 0.005).sort((a, b) => a.term - b.term);
      const owedSum = r2(owed.reduce((s, c) => s + c.outstanding, 0));
      const mode = owed.length === 0 ? 'auto' : R.pick(['auto', 'specific', 'custom']);
      const wantExtra = owed.length === 0 || R.chance(0.5) ? r2(R.int(1, 2000) / 20) : 0;
      let allocation;
      let amount;
      if (mode === 'auto') {
        amount = wantExtra ? r2(owedSum + wantExtra) : r2(Math.max(0.01, R.int(1, Math.max(1, Math.round(owedSum * 100))) / 100));
      } else {
        const lines = mode === 'specific' ? [R.pick(owed)] : owed.filter(() => R.chance(0.6));
        if (!lines.length) lines.push(owed[0]);
        allocation = lines.map((c) => ({ ownerExpenseId: c.ownerExpenseId, amount: r2(Math.max(0.01, c.outstanding * R.int(1, 10) / 10)) }));
        amount = r2(allocation.reduce((s, a) => s + a.amount, 0) + wantExtra);
      }
      const multi = his.length > 1;
      const chosen = R.pick(his);
      const omit = wantExtra && multi && R.chance(0.15);
      const pl = payload(KW, amount, { allocation, reference: `ΔΟΚΙΜΗ-${n}`, creditBuildingId: wantExtra && multi && !omit ? chosen.id : undefined });
      const at0 = snapshot();
      const cash0 = totalCash(KW);
      const others0 = totalCash(KV);
      const byBuilding0 = Object.fromEntries(order.map((id) => [id, cashByTag({ id })]));
      const label = `world ${n} ${mode} amount ${amount} extra ${wantExtra} buildings ${his.length}`;
      const first = await pay(KW, pl);
      seen[mode] += 1;
      if (multi) seen.multi += 1;
      if (omit) {
        seen.refused += 1;
        expect([label, money(first)]).toEqual([label, { status: 422, el: true, message: SELECT }]);
        expect(snapshot()).toEqual(at0);
        continue;
      }
      expect([label, money(first)]).toEqual([label, { status: 200, allocatedTotal: amount }]);
      expect([label, totalCash(KW)]).toEqual([label, r2(cash0 + amount)]);
      expect([label, totalCash(KV)]).toEqual([label, others0]);
      for (const id of order) for (const r of store[id].ownerMonthlyExpenses) expect([label, typeof r.expenseId, !!r.expenseId]).toEqual([label, 'string', true]);
      // the extra: one credit row, in the chosen building (or his only one); every other building grew by its lines
      const credits = order.flatMap((id) => store[id].ownerMonthlyExpenses.filter((r) => r.source === 'credit' && r.payments.some((p) => p.txnId === pl.txnId)).map((r) => [id, r.payments[0].amount]));
      if (wantExtra) {
        seen.extra += 1;
        expect([label, credits]).toEqual([label, [[(multi ? chosen : his[0]).id, wantExtra]]]);
      } else {
        seen.plain += 1;
        expect([label, credits]).toEqual([label, []]);
        // as the code before this order: the lines it served, and nothing else, and the same answer
        const served = allocation || OwnerManager.autoSpreadOwnerPayment(amount, owed.map((c) => ({ ownerExpenseId: c.ownerExpenseId, amount: c.outstanding })));
        const model = before(at0, served, pl);
        expect([label, withoutStamps(snapshot())]).toEqual([label, withoutStamps(model)]);
        const fresh = OwnerManager._aggregateOwners(model.order.map((id) => model.store[id]), new Set());
        await OwnerManager._markAlsoRents(REALM_ID, fresh);
        const { status, ...answer } = first;
        expect([label, status, answer]).toEqual([label, 200, { ...OwnerManager._serializeOwnerSummary(fresh.get(KW)), allocatedTotal: amount }]);
      }
      for (const id of order) {
        const tags = cashByTag({ id });
        for (const tag of Object.keys({ ...tags, ...byBuilding0[id] }))
          if (tag !== KW) expect([label, id, tag, tags[tag]]).toEqual([label, id, tag, byBuilding0[id][tag]]);
      }
      // typed again: recognised whole, nothing written
      const at1 = snapshot();
      expect([label, money(await pay(KW, pl))]).toEqual([label, { status: 200, allocatedTotal: amount, alreadyRecorded: true }]);
      expect([label, snapshot()]).toEqual([label, at1]);
    }
    // the worlds covered every situation the rule names
    for (const k of Object.keys(seen)) expect([k, seen[k] > 20]).toEqual([k, true]);
  }, 240_000);
});

// ── amendment 1 ────────────────────────────────────────────────────────────────────────
describe('A1 — the same payment sent twice at the same instant is recorded once', () => {
  // a settled owner in two buildings: his 50 is all extra
  const settled = () => ({
    a: building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ ΑΛΦΑ', [{ owners: [W] }], [[0, NOV, 100, [cash(100)]]]),
    b: building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ ΒΗΤΑ', [{ owners: [W] }], [])
  });
  const cashOf = () => r2(totalCash(KW));
  it('ten pairs with DIFFERENT buildings: one 200 that records 50, one 200 «already recorded»; 50 stored once, in one building', async () => {
    const seen = [];
    for (let j = 0; j < 10; j++) {
      store = {};
      order = [];
      saveDelay = 5;
      const { a, b } = settled();
      const before = cashOf();
      const pl = payload(KW, 50, { reference: `ΔΟΚΙΜΗ-RACE-${j}` });
      const answers = (await Promise.all([pay(KW, { ...pl, creditBuildingId: a.id }), pay(KW, { ...pl, creditBuildingId: b.id })])).map(money);
      seen.push([
        answers.filter((x) => x.status === 200 && !x.alreadyRecorded && x.allocatedTotal === 50).length,
        answers.filter((x) => x.status === 200 && x.alreadyRecorded === true).length,
        r2(cashOf() - before),
        creditRows(a).length + creditRows(b).length
      ]);
    }
    expect(seen).toEqual(Array.from({ length: 10 }, () => [1, 1, 50, 1]));
  });
  it('ten pairs with the SAME building: 50 stored once', async () => {
    const seen = [];
    for (let j = 0; j < 10; j++) {
      store = {};
      order = [];
      saveDelay = 5;
      const { a } = settled();
      const before = cashOf();
      const pl = payload(KW, 50, { reference: `ΔΟΚΙΜΗ-SAME-${j}`, creditBuildingId: a.id });
      const answers = (await Promise.all([pay(KW, pl), pay(KW, pl)])).map(money);
      seen.push([answers.map((x) => x.status).join('/'), answers.filter((x) => x.alreadyRecorded === true).length, r2(cashOf() - before)]);
    }
    expect(seen).toEqual(Array.from({ length: 10 }, () => ['200/200', 1, 50]));
  });
  it('two DIFFERENT payments of one owner at the same instant: both recorded, side by side (not one after the other)', async () => {
    saveDelay = 5;
    const a = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ ΑΛΦΑ', [{ owners: [W] }], [[0, NOV, 100]]);
    const b = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ ΒΗΤΑ', [{ owners: [W] }], [[0, NOV, 100]]);
    const onA = await chargeOf(a, NOV);
    const onB = await chargeOf(b, NOV);
    events.length = 0;
    const answers = await Promise.all([
      pay(KW, payload(KW, 100, { reference: 'ΔΟΚΙΜΗ-ΕΝΑ', allocation: [{ ownerExpenseId: onA.ownerExpenseId, amount: 100 }] })),
      pay(KW, payload(KW, 100, { reference: 'ΔΟΚΙΜΗ-ΔΥΟ', allocation: [{ ownerExpenseId: onB.ownerExpenseId, amount: 100 }] }))
    ]);
    expect(answers.map(money)).toEqual([{ status: 200, allocatedTotal: 100 }, { status: 200, allocatedTotal: 100 }]);
    expect([cashByTag(a), cashByTag(b)]).toEqual([{ [KW]: 100 }, { [KW]: 100 }]);
    // both read the buildings before either saved
    expect(events.slice(0, 2)).toEqual(['find', 'find']);
  });
  it('a request that ends in 422 or 409 releases the next one with the same id', async () => {
    saveDelay = 5;
    const { a } = settled();
    const pl = payload(KW, 50, { reference: 'ΔΟΚΙΜΗ-ΜΕΤΑ' });
    // 422: the first names no building, the second does
    const [refused, recorded] = await Promise.all([pay(KW, pl), pay(KW, { ...pl, creditBuildingId: a.id })]);
    expect([money(refused), money(recorded)]).toEqual([
      { status: 422, el: true, message: SELECT },
      { status: 200, allocatedTotal: 50 }
    ]);
    // 409: the first save is refused (another window), the same payment again goes through
    const pl2 = payload(KW, 30, { reference: 'ΔΟΚΙΜΗ-409', creditBuildingId: a.id });
    failingOnce.set(a.id, Object.assign(new Error('v'), { name: 'VersionError' }));
    const [conflict, again] = await Promise.all([pay(KW, pl2), pay(KW, pl2)]);
    expect([conflict.status, money(again)]).toEqual([409, { status: 200, allocatedTotal: 30 }]);
    expect(creditRows(a).map((r) => r.payments[0].amount).sort()).toEqual([30, 50]);
  });
});

describe('A5 — the credit lands on an apartment of his that is linked', () => {
  it('his first unit there has no apartment, the second has: the row carries the second’s', async () => {
    const b = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Κ', [{ owners: [W], unlinked: true }, { owners: [W] }], []);
    expect(b.pid[0]).toBeNull();
    const pl = payload(KW, 40, { reference: 'ΔΟΚΙΜΗ-ΣΥΝΔ' });
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 40 });
    expectCreditRow(creditRows(b)[0], b, { amount: 40, propertyId: b.pid[1], pl });
  });
  it('all his units there unlinked: recorded with no apartment, the building saves, the cash is his once', async () => {
    const b = building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Κ', [{ owners: [W], unlinked: true }, { owners: [W], unlinked: true }], []);
    const pl = payload(KW, 40, { reference: 'ΔΟΚΙΜΗ-ΑΣΥΝΔ' });
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 40 });
    expectCreditRow(creditRows(b)[0], b, { amount: 40, propertyId: null, pl });
    expect(await list()).toEqual({ paid: 40, total: 0, owed: 0, credit: 40 });
    expect((await page()).paymentHistory.map((h) => h.amount)).toEqual([40]);
  });
});

describe('A6 — the extra is counted from the amount in cents', () => {
  const owing = () => building('ΔΟΚΙΜΗ ΚΤΙΡΙΟ Α', [{ owners: [W] }], [[0, NOV, 100]]);
  it('100.005 against 100: 100,01 recorded, 100 on the line and 0,01 as credit; typed again, recognised', async () => {
    const a = owing();
    const pl = payload(KW, 100.005, { reference: 'ΔΟΚΙΜΗ-ΜΙΣΟ' });
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 100.01 });
    expect(rowsOf(a)[0].payments.map((p) => p.amount)).toEqual([100]);
    expect(creditRows(a).map((r) => r.payments[0].amount)).toEqual([0.01]);
    const after = snapshot();
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 100.01, alreadyRecorded: true });
    expect(snapshot()).toEqual(after);
  });
  it('100.004 against 100: 100,00 and no credit; typed again, recognised', async () => {
    const a = owing();
    const pl = payload(KW, 100.004, { reference: 'ΔΟΚΙΜΗ-ΚΑΤΩ' });
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 100 });
    expect(creditRows(a)).toEqual([]);
    const after = snapshot();
    expect(money(await pay(KW, pl))).toEqual({ status: 200, allocatedTotal: 100, alreadyRecorded: true });
    expect(snapshot()).toEqual(after);
  });
});
