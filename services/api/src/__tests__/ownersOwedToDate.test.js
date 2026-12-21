/* eslint-env node, jest */
/**
 * F2P — what «Ιδιοκτήτες», one owner's page and the owners' export call owed.
 *
 * «Οφειλές» is what has come due and is not paid, as on the tenants' side: the rows of every
 * month up to the organisation's current month, earlier years included; a month that has not
 * come is never owed. Only TOTALS stop counting those months — wherever months or charges are
 * listed (the page's «Χρεώσεις», the payment window, the grid of payments, the export's
 * payment cells) they stay as they were (D-12). The payment paths read the aggregate with no
 * bound and must not move.
 *
 * Each surface is driven through its real function; only the two collections are replaced.
 * Every test fixes its own clock.
 */
import { jest } from '@jest/globals';
import crypto from 'node:crypto';
import fs from 'node:fs';
import i18n from 'i18n';
import { Collections } from '@microrealestate/common';
import * as OwnerManager from '../managers/ownermanager.ts';
import * as Accounting from '../managers/accountingmanager.ts';
import * as Frozen from './fixtures/ownermanager.ov1.ts';
import { extraMeetsUnpaid, walkModel } from './fixtures/ownerWalkModel.js';

const REALM = { _id: 'aaaaaaaaaaaaaaaaaaaa0001', locale: 'en', currency: 'EUR' };
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

// Only `Date` moves: promises, timers and next-ticks keep running.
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
// the middle of the month, noon in Athens whatever the zone of the machine
const clockOf = (year, month) =>
  jest.useFakeTimers({
    now: new Date(`${year}-${String(month).padStart(2, '0')}-15T10:00:00Z`),
    doNotFake: ALL_BUT_DATE
  });

// ── the collections ────────────────────────────────────────────────────────────────────
const ORIGINAL = {};
let docs = [];
beforeAll(() => {
  const REAL_EN = JSON.parse(
    fs.readFileSync(new URL('../locales/en.json', import.meta.url))
  );
  const REAL_EL = JSON.parse(
    fs.readFileSync(new URL('../locales/el.json', import.meta.url))
  );
  i18n.configure({
    locales: ['en', 'el'],
    defaultLocale: 'en',
    objectNotation: false,
    updateFiles: false,
    syncFiles: false,
    staticCatalog: { en: REAL_EN, el: REAL_EL }
  });
  ORIGINAL.building = Collections.Building.find;
  ORIGINAL.tenant = Collections.Tenant.find;
  ORIGINAL.property = Collections.Property.find;
  Collections.Building.find = () => ({
    lean: async () => docs.map((d) => d.toObject()),
    then: (resolve, reject) => Promise.resolve(docs).then(resolve, reject)
  });
  Collections.Tenant.find = () => ({ lean: async () => [] });
  Collections.Property.find = () => ({ lean: async () => [] });
});
afterAll(() => {
  Collections.Building.find = ORIGINAL.building;
  Collections.Tenant.find = ORIGINAL.tenant;
  Collections.Property.find = ORIGINAL.property;
  jest.useRealTimers();
});
beforeEach(() => {
  clockOf(2027, 2);
  docs = [];
});

// ── the fixtures ───────────────────────────────────────────────────────────────────────
const A = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000011', percentage: 60 };
const B = { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', taxId: '999000012', percentage: 40 };
const KEY_A = OwnerManager.ownerKeyOf(A);
const KEY_B = OwnerManager.ownerKeyOf(B);

let rowSeq = 0;
// a charge of the unit `p1`: unpaid unless `payments` say otherwise
const row = (term, amount, payments = [], extra = {}) => ({
  _id: `ome${String(++rowSeq).padStart(5, '0')}`,
  expenseId: 'e1',
  source: 'owner-fixed',
  propertyId: 'p1',
  term,
  amount,
  payments,
  paid: payments.reduce((s, p) => s + p.amount, 0) >= amount - 0.005 && amount > 0,
  ...extra
});
const cash = (amount, ownerKey) => ({
  amount,
  date: '2027-01-05',
  type: 'cash',
  ownerKey
});

// a building as the database holds it: `toObject` is what the aggregation reads, the rows
// of the document itself are what `pay` writes to
function building(rows, { id = 'b1', units, expenses = [] } = {}) {
  const plain = {
    _id: id,
    realmId: REALM._id,
    name: 'ΚΤΙΡΙΟ ΑΛΦΑ',
    units: units || [
      { _id: 'u1', propertyId: 'p1', atakNumber: 'AK1', floor: 1, owners: [A, B] }
    ],
    expenses,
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
// the clean case of the order: 100 a month from 01/2027, January to April stored, January
// paid by both owners (60 and 40)
const clean = () =>
  building([
    row(termOf(2027, 1), 100, [cash(60, KEY_A), cash(40, KEY_B)]),
    row(termOf(2027, 2), 100),
    row(termOf(2027, 3), 100),
    row(termOf(2027, 4), 100)
  ]);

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
/** «Ιδιοκτήτες»: { name: { paid, total, owed } } */
async function listOf(query = {}) {
  const res = makeRes();
  await OwnerManager.all({ realm: REALM, query }, res);
  return Object.fromEntries(res.json.mock.calls[0][0].map((o) => [o.name, figures(o)]));
}
/** one owner's page, as the api answers it */
async function pageOf(ownerKey) {
  const res = makeRes();
  await OwnerManager.one({ realm: REALM, params: { ownerKey } }, res);
  return res.json.mock.calls[0][0];
}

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
/** the export of `year`: { header, widths, rows: { name: { header: value } } } */
async function exportOf(year, realm = REALM) {
  const res = makeRes();
  await Accounting.csv.ownerSettlements(
    { realm, params: { year: String(year) } },
    res
  );
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.send.mock.calls[0][0]);
  const ws = wb.worksheets[0];
  const header = [];
  ws.getRow(1).eachCell((cell, col) => (header[col] = String(cell.value)));
  const widths = [];
  header.forEach((h, col) => (widths[col] = ws.getColumn(col).width));
  const rows = {};
  ws.eachRow((r, n) => {
    if (n === 1) return;
    const cells = {};
    header.forEach((h, col) => (cells[h] = r.getCell(col).value));
    rows[cells.Name ?? cells['Όνομα']] = cells;
  });
  return { header, widths, rows };
}
const owedCells = (r) => MONTHS.map((m) => r[`${m} (Owed)`] ?? null);
const paidCells = (r) => MONTHS.map((m) => r[`${m} (Payment)`] ?? null);
const at = (nth, value, length = 12) =>
  Array.from({ length }, (_, i) => (i === nth ? value : null));

// ── 1. the worked cases of the order ───────────────────────────────────────────────────
describe('worked cases', () => {
  it('two owners 60/40, 100 a month from 01/2027, January paid, today 15/02/2027', async () => {
    docs = [clean()];
    const list = await listOf();
    // before: A 60 / 240 «Οφειλές» 180, B 40 / 160 «Οφειλές» 120 — April stored ahead
    expect(list[A.name]).toEqual({ paid: 60, total: 120, owed: 60 });
    expect(list[B.name]).toEqual({ paid: 40, total: 80, owed: 40 });

    const { rows } = await exportOf(2027);
    const a = rows[A.name];
    const b = rows[B.name];
    // January is paid (nothing owed), February has come, March and April have not
    expect(owedCells(a)).toEqual(at(1, 60));
    expect(owedCells(b)).toEqual(at(1, 40));
    expect(a[EARLIER] ?? null).toBeNull();
    expect(b[EARLIER] ?? null).toBeNull();
    expect(a['Total owed']).toBe(60);
    expect(b['Total owed']).toBe(40);
    // the payments are what they were
    expect(paidCells(a)).toEqual(at(0, 60));
    expect(a['Total payments']).toBe(60);
    expect(b['Total payments']).toBe(40);
  });

  it('the census B2: A pays 100 with 60 due — 60 lands on February, 40 on March, a month that has not come', async () => {
    docs = [
      building([
        row(termOf(2027, 1), 100, [cash(60, KEY_A), cash(40, KEY_B)]),
        row(termOf(2027, 2), 100, [cash(60, KEY_A)]),
        row(termOf(2027, 3), 100, [cash(40, KEY_A)]),
        row(termOf(2027, 4), 100)
      ])
    ];
    // paid + owed = total over the months that have come; the 40 on March is in no figure of
    // the list until March comes
    expect((await listOf())[A.name]).toEqual({ paid: 120, total: 120, owed: 0 });
    const feb = (await exportOf(2027)).rows[A.name];
    expect(owedCells(feb)).toEqual(Array(12).fill(null));
    expect(feb['Total owed']).toBe(0);
    // …but the payment cells and «Σύνολο καταβολών» still show it: they are not owed figures
    expect(paidCells(feb)).toEqual([60, 60, 40, null, null, null, null, null, null, null, null, null]);
    expect(feb['Total payments']).toBe(160);
    // March has come: the 40 is in the paid figure, the 20 left of March is owed
    clockOf(2027, 3);
    expect((await listOf())[A.name]).toEqual({ paid: 160, total: 180, owed: 20 });
  });

  it('the year turn, today 15/01/2027: December 2026 unpaid, January stored', async () => {
    clockOf(2027, 1);
    docs = [
      building([
        row(termOf(2026, 12), 100),
        row(termOf(2027, 1), 100),
        row(termOf(2027, 2), 100),
        row(termOf(2027, 3), 100)
      ])
    ];
    // before: the list read 240 (A) and 160 (B) — nothing of the months to come is owed
    const list = await listOf();
    expect(list[A.name].owed).toBe(120);
    expect(list[B.name].owed).toBe(80);

    const y2027 = (await exportOf(2027)).rows;
    expect(y2027[A.name][EARLIER]).toBe(60);
    expect(y2027[B.name][EARLIER]).toBe(40);
    expect(owedCells(y2027[A.name])).toEqual(at(0, 60));
    expect(owedCells(y2027[B.name])).toEqual(at(0, 40));
    expect(y2027[A.name]['Total owed']).toBe(120);
    expect(y2027[B.name]['Total owed']).toBe(80);

    const y2026 = (await exportOf(2026)).rows;
    expect(owedCells(y2026[A.name])).toEqual(at(11, 60));
    expect(owedCells(y2026[B.name])).toEqual(at(11, 40));
    expect(y2026[A.name][EARLIER] ?? null).toBeNull();
    expect(y2026[A.name]['Total owed']).toBe(60);
    expect(y2026[B.name]['Total owed']).toBe(40);
  });
});

// ── 2. the list and the page ───────────────────────────────────────────────────────────
describe('the list and one owner\'s page', () => {
  it('the page: totals of the months that have come, every month still listed', async () => {
    docs = [clean()];
    const page = await pageOf(KEY_A);
    expect(figures(page)).toEqual({ paid: 60, total: 120, owed: 60 });
    // a month that has not come is still listed, with its charge and its amount
    expect(page.charges.map((c) => [c.term, c.amount, c.outstanding])).toEqual([
      [termOf(2027, 1), 60, 0],
      [termOf(2027, 2), 60, 60],
      [termOf(2027, 3), 60, 60],
      [termOf(2027, 4), 60, 60]
    ]);
  });

  it('the page lists the same charges and payments with or without the bound', async () => {
    docs = [
      building([
        row(termOf(2027, 1), 100, [cash(60, KEY_A), cash(40, KEY_B)]),
        row(termOf(2027, 2), 100, [cash(60, KEY_A)]),
        row(termOf(2027, 3), 100, [cash(40, KEY_A)])
      ])
    ];
    const lean = docs.map((d) => d.toObject());
    const open = OwnerManager._aggregateOwners(lean, new Set()).get(KEY_A);
    const page = await pageOf(KEY_A);
    expect(page.charges).toEqual(open.charges);
    // the payment of March (a month to come) is still on the page's payments and its grid
    expect(
      page.paymentHistory.some((p) => p.term === termOf(2027, 3) && p.amount === 40)
    ).toBe(true);
    expect(page.settlements).toEqual(OwnerManager._serializeOwnerSummary(open).settlements);
    expect(page.settlements[2]).toHaveLength(1);
  });

  it('an owner whose only rows are of months that have not come: 0 / 0 / 0, listed', async () => {
    docs = [building([row(termOf(2027, 3), 100), row(termOf(2027, 4), 100)])];
    const list = await listOf();
    // the item prints «Χωρίς έξοδα»: no charge of a month that has come
    expect(list[A.name]).toEqual({ paid: 0, total: 0, owed: 0 });
    expect(list[B.name]).toEqual({ paid: 0, total: 0, owed: 0 });
    // the page still lists both months, and the payment window can still be opened on them
    const page = await pageOf(KEY_A);
    expect(figures(page)).toEqual({ paid: 0, total: 0, owed: 0 });
    expect(page.charges.map((c) => c.outstanding)).toEqual([60, 60]);
  });

  it('no rows at all: the owners are listed with nothing', async () => {
    docs = [building([])];
    const list = await listOf();
    expect(list[A.name]).toEqual({ paid: 0, total: 0, owed: 0 });
    expect(list[B.name]).toEqual({ paid: 0, total: 0, owed: 0 });
    const { rows } = await exportOf(2027);
    expect(rows[A.name]['Total owed']).toBe(0);
    expect(owedCells(rows[A.name])).toEqual(Array(12).fill(null));
  });

  it('the current month has come, the next one has not', async () => {
    docs = [building([row(termOf(2027, 2), 100), row(termOf(2027, 3), 100)])];
    expect((await listOf())[A.name].owed).toBe(60);
    clockOf(2027, 3);
    expect((await listOf())[A.name].owed).toBe(120);
  });

  // The month is the organisation's (Athens), not the server's: at 00:30 on 1 January in
  // Greece the server's clock still reads December.
  it('half an hour into 1 January in Greece, January has come', async () => {
    docs = [
      building([
        row(termOf(2026, 12), 100),
        row(termOf(2027, 1), 100),
        row(termOf(2027, 2), 100)
      ])
    ];
    jest.useFakeTimers({
      now: new Date('2026-12-31T22:30:00Z'),
      doNotFake: ALL_BUT_DATE
    });
    expect((await listOf())[A.name].owed).toBe(120);
    expect((await pageOf(KEY_A)).totalOutstanding).toBe(120);
  });

  it('a term stored as text is still read (a month to come stays out, one that has come is in)', async () => {
    docs = [
      building([
        row('2027020100', 100),
        row('2027030100', 100),
        row('2026120100', 100)
      ])
    ];
    // A: December and February are owed, the text March has not come
    expect((await listOf())[A.name]).toEqual({ paid: 0, total: 120, owed: 120 });
    const a = (await exportOf(2027)).rows[A.name];
    expect(owedCells(a)).toEqual(at(1, 60));
    expect(a[EARLIER]).toBe(60);
  });

  it('a row paid more than its amount: paid as recorded, nothing owed, never negative', async () => {
    docs = [
      building([
        row(termOf(2027, 2), 100, [cash(150, KEY_A)]),
        row(termOf(2027, 3), 100, [cash(150, KEY_A)])
      ])
    ];
    // A's slice of February is 60 and 150 is recorded under A's key: as today, paid shows 150
    const a = (await listOf())[A.name];
    expect(a.owed).toBe(0);
    expect(a.total).toBe(60);
    expect(a.paid).toBe(150);
  });

  it('a row without a readable term is counted as it was: it is not a month that has not come', async () => {
    docs = [
      building([row(termOf(2027, 2), 100), row(undefined, 50), row(null, 30)])
    ];
    // 60 (February) + 30 + 18 (the two rows without a month)
    expect((await listOf())[A.name].total).toBe(60 + 30 + 18);
  });

  it('the Accounting tab (?year=) is not part of this order: its totals are the year\'s, as they were', async () => {
    docs = [clean()];
    const list = await listOf({ year: '2027' });
    expect(list[A.name]).toEqual({ paid: 60, total: 240, owed: 180 });
  });
});

// ── 3. the export ──────────────────────────────────────────────────────────────────────
describe("the owners' export", () => {
  it('the column «Οφειλή προηγούμενων ετών» sits just before the first month, width 30', async () => {
    docs = [clean()];
    const { header, widths } = await exportOf(2027);
    const first = header.indexOf('January (Payment)');
    expect(header[first - 1]).toBe(EARLIER);
    expect(header.slice(1, first)).toEqual(['Name', 'Tax ID', 'Units', 'Buildings', EARLIER]);
    expect(widths[first - 1]).toBe(30);
    expect(header.slice(-3)).toEqual(['Total payments', 'Total owed', 'Credit balance']);
  });

  it('in Greek the column has the header of the tenants\' file', async () => {
    docs = [clean()];
    const { header } = await exportOf(2027, { ...REALM, locale: 'el' });
    expect(header).toContain('Οφειλή προηγούμενων ετών');
  });

  it('a past year: what is still unpaid today of the months up to its December', async () => {
    clockOf(2027, 6);
    docs = [
      building([
        row(termOf(2025, 12), 100),
        row(termOf(2026, 3), 100),
        row(termOf(2026, 12), 100),
        row(termOf(2027, 5), 100)
      ])
    ];
    const a = (await exportOf(2026)).rows[A.name];
    expect(a[EARLIER]).toBe(60);
    expect(owedCells(a)).toEqual([null, null, 60, null, null, null, null, null, null, null, null, 60]);
    // May 2027 is not part of the file of 2026
    expect(a['Total owed']).toBe(180);
  });

  it('a year far in the past or in the future holds no month; the future one still owes what is owed to date', async () => {
    docs = [clean()];
    const past = (await exportOf(1900)).rows[A.name];
    expect(owedCells(past)).toEqual(Array(12).fill(null));
    expect(past['Total owed']).toBe(0);
    const future = (await exportOf(2099)).rows[A.name];
    expect(owedCells(future)).toEqual(Array(12).fill(null));
    expect(paidCells(future)).toEqual(Array(12).fill(null));
    expect(future[EARLIER]).toBe(60);
    expect(future['Total owed']).toBe(60);
    expect(future['Total payments']).toBe(0);
  });

  it('an owner with no charge in the year is listed as he was: empty cells, nothing owed', async () => {
    docs = [building([row(termOf(2026, 5), 100, [cash(60, KEY_A), cash(40, KEY_B)])])];
    const a = (await exportOf(2027)).rows[A.name];
    expect(a).toBeDefined();
    expect(owedCells(a)).toEqual(Array(12).fill(null));
    expect(a['Total owed']).toBe(0);
    expect(a['Total payments']).toBe(0);
  });

  it('the unnamed co-owner («Λοιποί ιδιοκτήτες») is listed when he has a charge that year or owes from before', async () => {
    docs = [
      building(
        [row(termOf(2026, 12), 100), row(termOf(2027, 2), 100)],
        { units: [{ _id: 'u1', propertyId: 'p1', atakNumber: 'AK1', floor: 1, owners: [{ ...A, percentage: 50 }] }] }
      )
    ];
    const names = (rows) => Object.keys(rows).filter((n) => n.startsWith('Λοιποί'));
    const y2027 = (await exportOf(2027)).rows;
    expect(names(y2027)).toHaveLength(1);
    expect(y2027[names(y2027)[0]][EARLIER]).toBe(50);
    expect(owedCells(y2027[names(y2027)[0]])).toEqual(at(1, 50));
    // 2028 has no charge, but the placeholder still owes the 100 of before
    const y2028 = (await exportOf(2028)).rows;
    expect(y2028[names(y2028)[0]][EARLIER]).toBe(100);
    // 2025: no charge that year, nothing owed from before it
    expect(names((await exportOf(2025)).rows)).toHaveLength(0);
  });
});

// ── 4. what the payment paths read ─────────────────────────────────────────────────────
describe('the payment paths read the aggregate with no bound', () => {
  const lean = () => docs.map((d) => d.toObject());
  const sample = () => [
    building([
      row(termOf(2026, 11), 100, [cash(30, KEY_A)]),
      row(termOf(2027, 2), 100),
      row(termOf(2027, 3), 100),
      row(termOf(2027, 8), 100)
    ])
  ];

  it('with no bound every stored row is totalled, as it was', () => {
    docs = sample();
    const a = OwnerManager._aggregateOwners(lean(), new Set()).get(KEY_A);
    expect(figures(a)).toEqual({ paid: 30, total: 240, owed: 210 });
    expect(a.charges).toHaveLength(4);
  });

  it('a bound that nothing reaches changes nothing, and `charges` never depends on the bound', () => {
    docs = sample();
    const open = OwnerManager._aggregateOwners(lean(), new Set());
    const far = OwnerManager._aggregateOwners(lean(), new Set(), undefined, undefined, termOf(2099, 12));
    const near = OwnerManager._aggregateOwners(lean(), new Set(), undefined, undefined, termOf(2027, 2));
    expect(far).toEqual(open);
    expect(near.get(KEY_A).charges).toEqual(open.get(KEY_A).charges);
    expect(figures(near.get(KEY_A))).toEqual({ paid: 30, total: 120, owed: 90 });
  });

  it('`pay` spreads oldest-first over the rows of months to come too, and answers as it did', async () => {
    docs = [
      building([
        row(termOf(2027, 1), 100, [cash(60, KEY_A), cash(40, KEY_B)]),
        row(termOf(2027, 2), 100),
        row(termOf(2027, 3), 100)
      ])
    ];
    const res = makeRes();
    await OwnerManager.pay(
      {
        realm: REALM,
        params: { ownerKey: KEY_A },
        body: { payment: { amount: 100, date: '15/02/2027', type: 'cash' } }
      },
      res
    );
    const [, feb, mar] = docs[0].ownerMonthlyExpenses;
    expect(feb.payments.map((p) => p.amount)).toEqual([60]);
    expect(mar.payments.map((p) => p.amount)).toEqual([40]);
    const answer = res.json.mock.calls[0][0];
    expect(answer.allocatedTotal).toBe(100);
    // the answer carries the totals of every stored row, as it always did
    expect(figures(answer)).toEqual({ paid: 160, total: 180, owed: 20 });
  });
});

// ── 5. random buildings ────────────────────────────────────────────────────────────────
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const monthsFrom = (year, month, offset) => {
  const m = year * 12 + (month - 1) + offset;
  return { year: Math.floor(m / 12), month: (m % 12) + 1 };
};

/**
 * A realm of 2–4 buildings of 1–3 units, owners drawn from one pool (so an owner holds units
 * in several buildings), rows of fixed, vacant, repair and building-wide charges from 9 months
 * before the clock to 8 months after it, payments by row (partial, full, over). `shared` makes
 * some units co-owned 60/40; without it every unit has one owner and the answer can be
 * computed from the raw rows alone.
 */
function realmOf(seed, year, month, shared) {
  const rnd = prng(seed);
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const pool = Array.from({ length: int(2, 5) }, (_, i) => ({
    name: `ΔΟΚΙΜΗ ΙΔΙΟΚΤΗΤΗΣ ${seed}-${i}`,
    taxId: `9990000${10 + i}`
  }));
  // a charge of `unit`; payments are tagged with the paying owner, as `pay` writes them
  const rowOf = (unit, kind, term, amount) => {
    const payments = [];
    if (rnd() < 0.45) {
      const total = r2(amount * pick([0.25, 0.5, 1, 1, 1.3]));
      const parts = rnd() < 0.5 ? 1 : 2;
      let left = total;
      for (let k = 0; k < parts; k++) {
        const part = k === parts - 1 ? left : r2(total * 0.4);
        left = r2(left - part);
        if (part > 0) {
          payments.push(cash(part, OwnerManager.ownerKeyOf(pick(unit.owners))));
        }
      }
    }
    return row(term, amount, payments, {
      source: kind,
      propertyId: unit.propertyId,
      expenseId: kind === 'vacant' ? 'ev' : `x-${kind}`
    });
  };
  const expenses = [
    {
      _id: 'ev',
      name: 'Vacant',
      type: 'common',
      amount: 100,
      chargeOwnerWhenVacant: true,
      isRecurring: true,
      startTerm: 2025010100
    }
  ];
  const buildings = [];
  const unitsOwners = [];
  const buildingCount = int(2, 4);
  for (let b = 0; b < buildingCount; b++) {
    const units = [];
    const unitCount = int(1, 3);
    for (let u = 0; u < unitCount; u++) {
      const first = pick(pool);
      let owners = [{ ...first, percentage: 100 }];
      if (shared && rnd() < 0.5) {
        owners = [
          { ...first, percentage: 60 },
          { ...pick(pool.filter((o) => o !== first)), percentage: 40 }
        ];
      }
      const propertyId = `p${seed}-${b}-${u}`;
      units.push({
        _id: `u${seed}-${b}-${u}`,
        propertyId,
        atakNumber: `AK${b}${u}`,
        floor: u,
        owners
      });
      unitsOwners.push({ propertyId, owners });
    }
    const rows = [];
    for (const unit of units) {
      for (let off = -9; off <= 8; off++) {
        if (rnd() < 0.45) continue;
        const { year: y, month: m } = monthsFrom(year, month, off);
        const kind = pick(['owner-fixed', 'owner-fixed', 'owner-fixed', 'vacant', 'repair-vacant']);
        rows.push(rowOf(unit, kind, termOf(y, m), int(1, 40000) / 100));
      }
    }
    // a building-wide charge: with several owners it is split over the building's owners
    const distinct = new Set(units.flatMap((u) => u.owners.map((o) => o.name)));
    if (shared || distinct.size === 1) {
      for (let off = -3; off <= 6; off++) {
        if (rnd() < 0.7) continue;
        const { year: y, month: m } = monthsFrom(year, month, off);
        rows.push({
          ...rowOf(units[0], 'expense', termOf(y, m), int(1, 30000) / 100),
          propertyId: null,
          expenseId: 'ex'
        });
      }
    }
    buildings.push(building(rows, { id: `b${seed}-${b}`, units, expenses }));
  }
  return { buildings, unitsOwners };
}

const NOW_MONTHS = Array.from({ length: 14 }, (_, i) => monthsFrom(2026, 7, i));

describe('random buildings, every clock month across a year turn', () => {
  it('«Οφειλές» is what the rows of the months that have come still owe, the export agrees', async () => {
    let buildingsSeen = 0;
    let ownersSeen = 0;
    let withFutureRows = 0;
    let seed = 1000;
    for (const { year, month } of NOW_MONTHS) {
      clockOf(year, month);
      const nowTerm = termOf(year, month);
      for (let n = 0; n < 16; n++) {
        const shared = n % 2 === 1;
        const { buildings, unitsOwners } = realmOf(seed++, year, month, shared);
        docs = buildings;
        buildingsSeen += buildings.length;
        const lean = docs.map((d) => d.toObject());
        const open = OwnerManager._aggregateOwners(lean, new Set());
        const list = await listOf();
        const dueOnly = lean.map((b) => ({
          ...b,
          ownerMonthlyExpenses: b.ownerMonthlyExpenses.filter((r) => !(r.term > nowTerm))
        }));
        const upToNow = OwnerManager._aggregateOwners(dueOnly, new Set());
        if (lean.some((b) => b.ownerMonthlyExpenses.some((r) => r.term > nowTerm))) withFutureRows++;

        // what the raw rows say, for units with one owner each: per building of his, B = Σ (amount −
        // cash) of its rows that have come; he owes Σ over his buildings of max(0, B) (a row's cash above
        // its amount pays his other rows of the SAME building, carried to its later months; buildings are
        // never netted against each other)
        const raw = new Map();
        if (!shared) {
          const byOwnerBuilding = new Map();
          for (const b of lean) {
            for (const r of b.ownerMonthlyExpenses) {
              if (r.term > nowTerm) continue;
              const owner = r.propertyId
                ? unitsOwners.find((u) => u.propertyId === r.propertyId).owners[0]
                : b.units[0].owners[0];
              const paid = r2(r.payments.reduce((s, p) => s + p.amount, 0));
              const e = raw.get(owner.name) || { owed: 0, total: 0, paid: 0 };
              e.total = r2(e.total + r.amount);
              e.paid = r2(e.paid + paid);
              raw.set(owner.name, e);
              const k = `${owner.name}|${b._id}`;
              if (!byOwnerBuilding.has(k)) byOwnerBuilding.set(k, { name: owner.name, months: new Map() });
              const months = byOwnerBuilding.get(k).months;
              months.set(r.term, r2((months.get(r.term) || 0) + r2(r.amount - paid)));
            }
          }
          for (const { name, months } of byOwnerBuilding.values()) {
            let B = 0;
            for (const t of [...months.keys()].sort((x, y) => x - y)) B = r2(B + months.get(t));
            raw.get(name).owed = r2(raw.get(name).owed + Math.max(0, B));
          }
        }

        // the files are slow to build and to read: one realm in three is exported
        const files = n % 3 === 0;
        const exports = files
          ? { now: (await exportOf(year)).rows, before: (await exportOf(year - 1)).rows }
          : {};
        for (const agg of open.values()) {
          ownersSeen++;
          const mine = list[agg.name];
          const due = agg.charges.filter((c) => !(c.term > nowTerm));
          const sum = (key) => r2(due.reduce((s, c) => s + c[key], 0));
          // the list is the sum over the rows that have come
          expect(mine).toEqual({ paid: sum('paidAmount'), total: sum('amount'), owed: sum('outstanding') });
          // …which is what the same buildings, with the later rows removed, say
          expect(mine).toEqual(figures(upToNow.get(agg.ownerKey)));
          // paid + owed = total, unless a row was paid more than it asked
          if (!due.some((c) => c.paidAmount > c.amount + 0.005)) {
            expect(r2(mine.paid + mine.owed)).toBe(mine.total);
          }
          const expected = raw.get(agg.name) || { owed: 0, total: 0, paid: 0 };
          if (!shared) {
            expect(mine.owed).toBe(expected.owed);
            expect(mine.total).toBe(expected.total);
          }
          // the export of the clock's year totals the same, month by month
          if (!files) continue;
          for (const [file, y] of [[exports.now, year], [exports.before, year - 1]]) {
            const line = file[agg.name];
            const ofYear = agg.charges.filter((c) => Math.floor(c.term / 1000000) === y);
            const monthsOwed = MONTHS.map((_, i) => {
              const t = termOf(y, i + 1);
              const cells = ofYear.filter((c) => c.term === t);
              return t > nowTerm
                ? null
                : r2(cells.reduce((s, c) => s + c.outstanding, 0)) || null;
            });
            const before = r2(
              agg.charges
                .filter((c) => c.term < y * 1000000 && c.term <= nowTerm)
                .reduce((s, c) => s + c.outstanding, 0)
            );
            if (!line) {
              expect(before).toBe(0);
              expect(ofYear).toHaveLength(0);
              continue;
            }
            expect(owedCells(line)).toEqual(monthsOwed);
            expect(line[EARLIER] ?? 0).toBe(before);
            expect(line['Total owed']).toBe(
              r2(before + monthsOwed.reduce((s, v) => s + (v || 0), 0))
            );
            expect(line['Total payments']).toBe(r2(ofYear.reduce((s, c) => s + c.paidAmount, 0)));
          }
          // the current year's file totals what the list says
          expect(exports.now[agg.name]['Total owed']).toBe(mine.owed);
        }
      }
    }
    expect(buildingsSeen).toBeGreaterThanOrEqual(300);
    expect(withFutureRows).toBeGreaterThan(100);
    expect(ownersSeen).toBeGreaterThan(500);
  });

  // The aggregate with no bound must be what it was before this change: a digest of the
  // totals and every charge of the same random realms, taken from the code of `nas`
  // (92942d7a) when the bound did not exist. A change to the generator above changes it.
  // OV2 lets a row's cash above its amount pay the owner's older rows of the building: the
  // digest leaves `outstanding`, `paid` and `totalOutstanding` out and equals the code before
  // OV2's (fixtures/ownermanager.ov1.ts, whose full digest is still the pinned one); those three
  // are the walk's (fixtures/ownerWalkModel.js) for every owner; for an owner none of whose
  // extras meets an unpaid line the FULL answer is still the code before OV2's.
  it('with no bound the answer is the one the code gave before the bound existed', () => {
    rowSeq = 0; // the ids of the rows are part of the charges
    const digest = () => crypto.createHash('sha256');
    const [cash, cashBefore, full, fullBefore, pinned] = [digest(), digest(), digest(), digest(), digest()];
    const shape = (owners, walked) =>
      JSON.stringify(
        [...owners.values()]
          .sort((a, b) => (a.ownerKey < b.ownerKey ? -1 : 1))
          .map((o) => ({
            key: o.ownerKey,
            totals: walked ? [o.totalAmount, o.totalPaid, o.totalOutstanding] : [o.totalAmount, o.totalPaid],
            charges: walked
              ? o.charges
              : o.charges.map(({ outstanding: _outstanding, paid: _paid, ...rest }) => rest)
          }))
      );
    let seed = 5000;
    let marked = 0;
    let clean = 0;
    for (const { year, month } of NOW_MONTHS) {
      clockOf(year, month);
      for (let n = 0; n < 10; n++) {
        const { buildings } = realmOf(seed++, year, month, n % 2 === 1);
        const owners = OwnerManager._aggregateOwners(
          buildings.map((d) => d.toObject()),
          new Set()
        );
        const before = Frozen._aggregateOwners(
          buildings.map((d) => d.toObject()),
          new Set()
        );
        cash.update(shape(owners, false));
        cashBefore.update(shape(before, false));
        pinned.update(shape(before, true));
        const unmarked = new Set();
        for (const [key, o] of before) {
          const U = termOf(year, month);
          if (extraMeetsUnpaid(o.charges, U)) marked++;
          else {
            clean++;
            unmarked.add(key);
          }
          const walked = walkModel(o.charges, U);
          const mine = owners.get(key);
          expect(mine.charges.map((c) => [c.outstanding, c.paid])).toEqual(
            walked.map((x) => [x, x <= 0.005])
          );
          expect(mine.totalOutstanding).toBe(walked.reduce((s, x) => r2(s + x), 0));
        }
        const only = (m) => new Map([...m].filter(([k]) => unmarked.has(k)));
        full.update(shape(only(owners), true));
        fullBefore.update(shape(only(before), true));
      }
    }
    expect(cash.digest('hex')).toBe(cashBefore.digest('hex'));
    expect(full.digest('hex')).toBe(fullBefore.digest('hex'));
    expect(pinned.digest('hex')).toBe(
      '74c85999f0ad7ce3dd154a4247dc80bc8cd371cad11baadb9b82977c655e857c'
    );
    if (process.env.OV2_COUNTS) console.log(JSON.stringify({ marked, clean }));
    expect(marked).toBeGreaterThan(50);
    expect(clean).toBeGreaterThan(50);
  });
});
