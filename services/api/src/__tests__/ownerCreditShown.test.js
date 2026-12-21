/* eslint-env node, jest */
/**
 * SHOW — an owner's credit is shown: the list, his page, the building card, the Excel.
 *
 * Since order CARRY, what an owner paid above a building's charges stays with that building as his
 * credit there (the walk's `leftover`). The answers now name it, never netted against a debt:
 *
 *   GET /owners, GET /owners/:key       totalCredit = Σ over his buildings of that building's leftover
 *   GET /owners/:key                    buildingBalances = [{ buildingId, buildingName, outstanding,
 *                                       credit }], one per building he has a figure in (Σ outstanding =
 *                                       totalOutstanding, Σ credit = totalCredit)
 *   GET /buildings/:id                  ownerYear.credit = Σ over the building's owners of their
 *                                       leftover there; ownerYear.thisYear.charged = Σ of the amounts
 *                                       of the lines the bar counts (this year's months that have come)
 *   «Καταβολές ιδιοκτητών» (xlsx)       a last column «Πιστωτικό υπόλοιπο» = totalCredit
 *
 * Every surface is driven through its real function; only the collections are replaced. The code
 * before this order is kept where it is compared: the serialiser and the card's bar below
 * (`referenceSummary`, `referenceBar`, verbatim), the walk before OV2 in fixtures/ownermanager.ov1.ts
 * (equal to today's wherever no line holds more than its worth).
 * Synthetic data only: ΔΟΚΙΜΗ names, tax numbers of the 9990000xx band, round amounts.
 */
import { jest } from '@jest/globals';
import fs from 'node:fs';
import i18n from 'i18n';
import moment from 'moment';
import { TERMS, makeRng, makeWorld } from './fixtures/ownerRandomWorld.js';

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
const setClock = (iso) =>
  jest.useFakeTimers({ now: new Date(iso), doNotFake: ALL_BUT_DATE });
// «Dec» = 20/12/2026, «Jan» = 15/01/2027, at 12:00 in Athens
const DEC = '2026-12-20T10:00:00Z';
const JAN = '2027-01-15T10:00:00Z';

const REALM = {
  _id: 'aaaaaaaaaaaaaaaaaaaa0007',
  locale: 'en',
  currency: 'EUR'
};
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const NOV_26 = termOf(2026, 11);
const DEC_26 = termOf(2026, 12);
const JAN_27 = termOf(2027, 1);

// ── the collections ────────────────────────────────────────────────────────────────────
let db;
const query = (v) => {
  const p = Promise.resolve(v);
  p.lean = async () => v;
  p.select = () => query(v);
  p.sort = () => query(v);
  p.limit = () => query(v);
  return p;
};
const M = {};
// what the reference copy of the workbook reads (set once the collections are replaced)
let Collections, OwnerManager, OwnerStatement, validateYear, orgTerm;
const setOwnerStatement = (m) => (OwnerStatement = m);
beforeAll(async () => {
  const locale = (name) =>
    JSON.parse(
      fs.readFileSync(new URL(`../locales/${name}.json`, import.meta.url))
    );
  i18n.configure({
    locales: ['en', 'el'],
    defaultLocale: 'en',
    objectNotation: false,
    updateFiles: false,
    syncFiles: false,
    staticCatalog: { en: locale('en'), el: locale('el') }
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
        aggregate: async () => db.tenants,
        find: () => query(db.tenants),
        findOne: () => query(null),
        exists: async () => null
      },
      Building: {
        find: () => query(db.buildings),
        findOne: (q) =>
          query(
            db.buildings.find((b) => String(b._id) === String(q?._id)) ?? null
          )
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
  M.statement = OwnerStatement;
  M.building = await import('../managers/buildingmanager.js');
  M.owner = await import('../managers/ownermanager.js');
  M.accounting = await import('../managers/accountingmanager.js');
  M.frozen = await import('./fixtures/ownermanager.ov1.ts');
  M.frozenStatement = await import('./fixtures/ownerstatement.ov1.ts');
  ({ Collections } = await import('@microrealestate/common'));
  OwnerManager = M.owner;
  setOwnerStatement(M.statement);
  ({ validateYear } = await import('../validators.js'));
  ({ orgTerm } = await import('../utils/orgclock.js'));
});
beforeEach(() => {
  setClock(DEC);
  db = { tenants: [], buildings: [] };
});
afterAll(() => jest.useRealTimers());

// ── the code before this order, verbatim (managers/ownermanager.ts on nas 6dbb37e3) ──────
const _round = (n) => Math.round((Number(n) || 0) * 100) / 100;
function referenceSummary(agg) {
  const settlements = Array.from({ length: 12 }, () => undefined);
  for (const charge of agg.charges) {
    const term = Number(charge.term);
    if (!term) continue;
    const month = Math.floor((term % 1000000) / 10000) - 1; // 0-based
    if (month < 0 || month > 11) continue;
    for (const p of charge.payments || []) {
      const amt = Number(p.amount) || 0;
      if (amt === 0) continue;
      if (!settlements[month]) settlements[month] = [];
      settlements[month].push({
        date: p.date || null,
        amount: _round(amt),
        type: p.type || 'transfer',
        reference: p.reference || '',
        description: p.description || ''
      });
    }
  }
  return {
    ownerKey: agg.ownerKey,
    name: agg.name,
    taxId: agg.taxId,
    memberId: agg.memberId,
    percentage: agg.percentage,
    unitCount: agg.unitCount,
    buildingCount: agg.buildingIds.size,
    totalAmount: _round(agg.totalAmount),
    totalPaid: _round(agg.totalPaid),
    totalOutstanding: _round(agg.totalOutstanding),
    alsoRents: agg.alsoRents,
    phone: agg.phone || '',
    email: agg.email || '',
    iban: agg.iban || '',
    hasEmail: !!agg.email,
    hasPhone: !!agg.phone,
    settlements
  };
}
// ownerBarOfBuildingByYear, its loop and its answer, over the owners `aggregate` gives
function referenceBar(owners, year, upToTerm) {
  let owed = 0;
  let paid = 0;
  let thisYearOwed = 0;
  let earlierYears = 0;
  for (const agg of owners.values()) {
    owed = _round(owed + agg.totalOutstanding);
    for (const c of agg.charges) {
      if (!(c.term > upToTerm)) {
        const lineYear = Math.floor(c.term / 1000000);
        const lineMonth = Math.floor((c.term % 1000000) / 10000);
        const readable =
          Number.isInteger(c.term) &&
          lineYear >= 1000 &&
          lineYear <= 9999 &&
          lineMonth >= 1 &&
          lineMonth <= 12;
        if (readable && lineYear < year)
          earlierYears += Math.round(c.outstanding * 100);
        else thisYearOwed += Math.round(c.outstanding * 100);
      }
      if (c.term > upToTerm || Math.floor(c.term / 1000000) !== year) continue;
      paid = _round(paid + c.paidAmount);
    }
  }
  return {
    owed,
    paid,
    thisYear: {
      year,
      owed: thisYearOwed / 100,
      earlierYears: earlierYears / 100
    }
  };
}

// ownerSettlementsAsCsv, the owners' workbook (managers/accountingmanager.ts on nas 6dbb37e3), verbatim
// but for its TypeScript annotations; with its one private helper
function _sanitizeCsvText(s) {
  if (!s) return s;
  const leading = /^[\t\r\n ]*/;
  const trimmed = s.replace(leading, '');
  if (/^[=+\-@\t\r]/.test(trimmed)) {
    return `'${s}`;
  }
  return s;
}
async function referenceOwnerWorkbook(req, res) {
  const realm = req.realm;
  const realmId = String(realm._id);
  const year = req.params?.year
    ? validateYear(req.params.year, 'year')
    : new Date().getFullYear();
  i18n.setLocale(realm.locale);

  const buildings = await Collections.Building.find({ realmId }).lean();
  const occupiedKeys = await OwnerManager._occupiedKeysForBuildings(
    realmId,
    buildings
  );
  // Every year's charges: what is owed from the years before is part of this file.
  const owners = OwnerManager._aggregateOwners(buildings, occupiedKeys);
  await OwnerManager._markAlsoRents(realmId, owners);
  const nowTerm = orgTerm();

  const monthNames = moment.localeData(realm.locale).months();

  const rows = Array.from(owners.values()).flatMap((agg) => {
    const paidByMonth = new Array(12).fill(0);
    const owedByMonth = new Array(12).fill(0);
    let owedBefore = 0;
    let chargesInYear = 0;
    for (const c of agg.charges || []) {
      // term YYYYMM..; a row whose term cannot be read belongs to no month of any file
      const term = Number(c.term);
      if (!(term > 0)) continue;
      const chargeYear = Math.floor(term / 1000000);
      if (chargeYear < year) {
        // the months before January of the year: what is still unpaid today
        if (term <= nowTerm) {
          owedBefore = _round(owedBefore + (Number(c.outstanding) || 0));
        }
        continue;
      }
      if (chargeYear > year) continue;
      const mi = Math.floor((term % 1000000) / 10000) - 1;
      if (mi < 0 || mi > 11) continue;
      chargesInYear++;
      // Use the charge's SETTLED paidAmount (from _aggregateOwners), NOT a raw
      // re-sum of payments[]. A tile-flagged cashless row (flag=settled) has
      // paidAmount == its billed amount but EMPTY payments[]; re-summing
      // payments[] would show €0 in the month cell while the total (agg.totalPaid,
      // which includes the lift) showed the full amount → the sheet's Σ(monthly
      // Payment columns) ≠ Total payments, an unreconcilable gap (flag-lift Step-7
      // MEDIUM). Reading paidAmount makes the month cells AND the total both
      // reflect settlement, so the export self-reconciles (Σ months === total).
      // A payment on a month to come is a payment: it is shown, as it always was.
      paidByMonth[mi] = _round(paidByMonth[mi] + (Number(c.paidAmount) || 0));
      // a month that has not come owes nothing
      if (term <= nowTerm) {
        owedByMonth[mi] = _round(
          owedByMonth[mi] + (Number(c.outstanding) || 0)
        );
      }
    }
    // The unnamed co-owner placeholder has a line only when it has something in this file;
    // a named owner is always listed, as before.
    if (
      OwnerStatement.isLoipoiKey(agg.ownerKey) &&
      chargesInYear === 0 &&
      owedBefore <= 0
    ) {
      return [];
    }
    // Total = Σ of the month cells so the sheet always reconciles column-to-total
    // (mirrors the rent twin settlementsAsCsv, which also derives totalPaid from
    // paidByMonth rather than agg.totalPaid).
    const totalPaid = _round(paidByMonth.reduce((s, v) => s + v, 0));
    const totalOwed = _round(
      owedBefore + owedByMonth.reduce((s, v) => s + v, 0)
    );
    return [
      {
        name: _sanitizeCsvText(agg.name || ''),
        taxId: _sanitizeCsvText(agg.taxId || ''),
        units: Number(agg.unitCount) || 0,
        buildings: agg.buildingIds ? agg.buildingIds.size : 0,
        owedBefore,
        paidByMonth,
        owedByMonth,
        totalPaid,
        totalOwed
      }
    ];
  });
  // Useful default order: biggest outstanding first, then name.
  rows.sort(
    (a, b) => b.totalOwed - a.totalOwed || a.name.localeCompare(b.name)
  );

  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(i18n.__('Owner payments'));
  const columns = [
    { header: i18n.__('Name'), key: 'name', width: 28 },
    { header: i18n.__('Tax ID'), key: 'taxId', width: 16 },
    { header: i18n.__('Units'), key: 'units', width: 10 },
    { header: i18n.__('Buildings'), key: 'buildings', width: 10 },
    // wide enough for the bold Greek header «Οφειλή προηγούμενων ετών» to be read in full
    { header: i18n.__('Owed from earlier years'), key: 'owedBefore', width: 30 }
  ];
  monthNames.forEach((m, i) => {
    columns.push({
      header: `${m} (${i18n.__('Payment')})`,
      key: `p${i}`,
      width: 13
    });
    columns.push({
      header: `${m} (${i18n.__('Owed')})`,
      key: `o${i}`,
      width: 13
    });
  });
  columns.push({
    header: i18n.__('Total payments'),
    key: 'totalPaid',
    width: 15
  });
  columns.push({ header: i18n.__('Total owed'), key: 'totalOwed', width: 15 });

  ws.columns = columns;

  const moneyFmt = '#,##0.00';
  rows.forEach((r) => {
    const rowObj = {
      name: r.name,
      taxId: r.taxId,
      units: r.units,
      buildings: r.buildings,
      owedBefore: r.owedBefore > 0 ? r.owedBefore : null,
      totalPaid: r.totalPaid,
      totalOwed: r.totalOwed
    };
    for (let i = 0; i < 12; i++) {
      rowObj[`p${i}`] = r.paidByMonth[i] > 0 ? r.paidByMonth[i] : null;
      rowObj[`o${i}`] = r.owedByMonth[i] > 0 ? r.owedByMonth[i] : null;
    }
    const added = ws.addRow(rowObj);
    ['owedBefore', 'totalPaid', 'totalOwed'].forEach((k) => {
      const c = added.getCell(k);
      if (typeof c.value === 'number') c.numFmt = moneyFmt;
    });
    for (let i = 0; i < 12; i++) {
      ['p', 'o'].forEach((pre) => {
        const c = added.getCell(`${pre}${i}`);
        if (typeof c.value === 'number') c.numFmt = moneyFmt;
      });
    }
  });
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', xSplit: 1, ySplit: 1 }];

  const buffer = await wb.xlsx.writeBuffer();
  res.header(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  return res.send(Buffer.from(buffer));
}

// ── the fixtures ───────────────────────────────────────────────────────────────────────
const A = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000071', percentage: 100 };
const B = { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', taxId: '999000072', percentage: 50 };
const C = { name: 'ΔΟΚΙΜΗ ΓΑΜΜΑ', taxId: '999000073', percentage: 50 };
const D = { name: 'ΔΟΚΙΜΗ ΔΕΛΤΑ', taxId: '999000074', percentage: 100 };
const E = { name: 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ', taxId: '999000075', percentage: 100 };
let rowSeq = 0;
let unitSeq = 0;
// an owner line of the building's apartment, unpaid unless `payments` say otherwise
const row = (term, amount, payments = []) => ({
  _id: `ffffffffffffffff${String(++rowSeq).padStart(8, '0')}`,
  term,
  amount,
  source: 'owner-fixed',
  expenseId: 'eeeeeeeeeeeeeeee0001',
  description: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
  payments,
  paid: false
});
const cash = (amount, owner) => ({
  amount,
  date: new Date(Date.UTC(2026, 11, 5)),
  type: 'cash',
  ...(owner ? { ownerKey: M.owner.ownerKeyOf(owner) } : {})
});
const ALFA = 'ΚΤΙΡΙΟ ΑΛΦΑ';
const BETA = 'ΚΤΙΡΙΟ ΒΗΤΑ';
const GAMMA = 'ΚΤΙΡΙΟ ΓΑΜΜΑ';
// one building, one apartment of `owners`, the lines `rows`
const building = (id, name, rows, owners = [A]) => {
  const pid = `bbbbbbbbbbbb${String(++unitSeq).padStart(4, '0')}`;
  return {
    _id: id,
    realmId: REALM._id,
    name,
    expenses: [],
    repairs: [],
    units: [
      {
        _id: `dddddddddddd${String(unitSeq).padStart(4, '0')}`,
        propertyId: pid,
        atakNumber: `9990000${String(unitSeq).padStart(4, '0')}`,
        isManaged: true,
        monthlyCharges: [],
        owners
      }
    ],
    ownerMonthlyExpenses: rows.map((r) => ({ ...r, propertyId: pid }))
  };
};
const BA = 'cccccccccccccccc0001';
const BB = 'cccccccccccccccc0002';
const BG = 'cccccccccccccccc0003';
// the census's examples: rows «month amount / cash», one owner at 100 %
const caseA = () => [
  building(BA, ALFA, [
    row(NOV_26, 100),
    row(DEC_26, 50, [cash(100)]),
    row(JAN_27, 30)
  ])
];
const caseB = () => [
  building(BA, ALFA, [
    row(NOV_26, 100, [cash(100)]),
    row(DEC_26, 50, [cash(100)]),
    row(JAN_27, 30)
  ])
];
const caseC = () => [
  building(BA, ALFA, [row(DEC_26, 50, [cash(100)]), row(JAN_27, 30)]),
  building(BB, BETA, [row(NOV_26, 100)])
];
const caseD = () => [
  building(BA, ALFA, [row(DEC_26, 30)]),
  building(BB, BETA, [row(NOV_26, 100)])
];
const caseF = () => [
  building(BA, ALFA, [row(NOV_26, 50, [cash(100)]), row(DEC_26, 100)])
];
// must-hold 4: one apartment of two owners at 50 %, a November line of 40 (20 each) after B paid 70
// on his share of it (it was 140): B is 50 ahead, C owes 20
const coOwned = () => [
  building(BA, ALFA, [row(NOV_26, 40, [cash(70, B)])], [B, C])
];

// ── the surfaces ───────────────────────────────────────────────────────────────────────
const resOf = () => {
  const res = {
    json: jest.fn(),
    send: jest.fn(),
    header: jest.fn(),
    status: jest.fn()
  };
  res.header.mockReturnValue(res);
  res.status.mockReturnValue(res);
  return res;
};
const KEY = (o) => M.owner.ownerKeyOf(o);
/** «Ιδιοκτήτες»: every row, in the list's order */
async function list(query = {}) {
  const res = resOf();
  await M.owner.all({ realm: REALM, query }, res);
  return res.json.mock.calls[0][0];
}
/** his row: «paid / total», «Οφειλές», «Πιστωτικό υπόλοιπο» */
async function rowOf(owner = A) {
  const o = (await list()).find((x) => x.ownerKey === KEY(owner));
  return {
    paid: o.totalPaid,
    total: o.totalAmount,
    owed: o.totalOutstanding,
    credit: o.totalCredit
  };
}
/** his page, as the api answers it */
async function pageOf(owner = A) {
  const res = resOf();
  await M.owner.one({ realm: REALM, params: { ownerKey: KEY(owner) } }, res);
  return res.json.mock.calls[0][0];
}
const linesOf = (page) =>
  page.buildingBalances.map((b) => [b.buildingName, b.outstanding, b.credit]);
/** the building card's answer */
async function cardOf(id) {
  const res = resOf();
  await M.building.one({ realm: REALM, params: { id } }, res);
  return res.json.mock.calls[0][0].ownerYear;
}
/** the card's owner bar as it prints: «paid / charged», «Οφειλές ιδιοκτητών», the credit line */
async function barOf(id) {
  const oy = await cardOf(id);
  return {
    paid: oy.paid,
    charged: oy.thisYear.charged,
    owed: oy.thisYear.owed,
    credit: oy.credit
  };
}
/** the owners' Excel of `year`: [header], and the rows as { header: value } */
async function workbook(year, realm = REALM) {
  const res = resOf();
  await M.accounting.csv.ownerSettlements(
    { realm, params: { year: String(year) } },
    res
  );
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.send.mock.calls[0][0]);
  const ws = wb.worksheets[0];
  const header = [];
  ws.getRow(1).eachCell((cell, col) => (header[col] = String(cell.value)));
  const rows = [];
  ws.eachRow((r, n) => {
    if (n === 1) return;
    const cells = { _fmt: {} };
    header.forEach((h, col) => {
      if (!h) return;
      cells[h] = r.getCell(col).value;
      cells._fmt[h] = r.getCell(col).numFmt;
    });
    rows.push(cells);
  });
  return { header: header.filter(Boolean), rows };
}
async function xlsxOf(year, owner = A) {
  const { rows } = await workbook(year);
  const r = rows.find(
    (x) => x.Name === owner.name && x['Tax ID'] === owner.taxId
  );
  return {
    owed: r['Total owed'],
    credit: r['Credit balance'],
    fmt: r._fmt['Credit balance']
  };
}
/** every cell of a workbook as [value, number format], the header row first, and the columns' widths */
async function cellsOf(handler, year, realm = REALM) {
  const res = resOf();
  await handler({ realm, params: { year: String(year) } }, res);
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.send.mock.calls[0][0]);
  const ws = wb.worksheets[0];
  const rows = [];
  ws.eachRow({ includeEmpty: true }, (r) => {
    const cells = [];
    for (let col = 1; col <= ws.columnCount; col++) {
      const c = r.getCell(col);
      cells.push([c.value, c.numFmt ?? null]);
    }
    rows.push(cells);
  });
  return { rows, widths: ws.columns.map((c) => c.width), name: ws.name };
}
/** the workbook is the one of the code before this order with one column more, the last: «Πιστωτικό υπόλοιπο» */
async function workbookIsBeforePlusCredit(year, realm = REALM) {
  const now = await cellsOf(M.accounting.csv.ownerSettlements, year, realm);
  const was = await cellsOf(referenceOwnerWorkbook, year, realm);
  expect(now.name).toBe(was.name);
  expect(now.widths.slice(0, -1)).toEqual(was.widths);
  expect(now.rows.length).toBe(was.rows.length);
  now.rows.forEach((r, i) => {
    expect([i, r.length]).toEqual([i, was.rows[i].length + 1]);
    expect([i, r.slice(0, -1)]).toEqual([i, was.rows[i]]);
  });
  expect(now.rows[0].at(-1)[0]).toBe(
    realm.locale === 'el' ? 'Πιστωτικό υπόλοιπο' : 'Credit balance'
  );
  return now.rows.slice(1).map((r) => r.at(-1));
}
/** must-hold 5: total − paid = «Οφειλές» − «Πιστωτικό υπόλοιπο», to the cent */
const identity = (x) =>
  expect(r2(x.total - x.paid)).toBe(r2(x.owed - x.credit));

// ── 1. (c): ΑΛΦΑ 50 ahead, ΒΗΤΑ owing 100 ──────────────────────────────────────────────────
describe('(c) one owner, ΑΛΦΑ 50 ahead, ΒΗΤΑ owing 100: debt and credit side by side', () => {
  beforeEach(() => (db.buildings = caseC()));
  it('the list row: 100 / 150, «Οφειλές» 100 and «Πιστωτικό υπόλοιπο» 50; the identity', async () => {
    const r = await rowOf();
    expect(r).toEqual({ paid: 100, total: 150, owed: 100, credit: 50 });
    identity(r);
  });
  it('his page: the credit 50, the two building lines (ΑΛΦΑ credit 50, ΒΗΤΑ owes 100), their sums are the header', async () => {
    const page = await pageOf();
    expect([page.totalOutstanding, page.totalCredit]).toEqual([100, 50]);
    expect(linesOf(page)).toEqual([
      [ALFA, 0, 50],
      [BETA, 100, 0]
    ]);
    expect(page.buildingBalances.map((b) => b.buildingId)).toEqual([BA, BB]);
    identity({
      paid: page.totalPaid,
      total: page.totalAmount,
      owed: page.totalOutstanding,
      credit: page.totalCredit
    });
  });
  it('ΑΛΦΑ’s card: 100 / 50, «Εξοφλημένα» 100, «Οφειλές ιδιοκτητών» 0, credit 50; ΒΗΤΑ’s as today (0 / 100, owes 100)', async () => {
    expect(await barOf(BA)).toEqual({
      paid: 100,
      charged: 50,
      owed: 0,
      credit: 50
    });
    expect(await barOf(BB)).toEqual({
      paid: 0,
      charged: 100,
      owed: 100,
      credit: 0
    });
  });
  it('the Excel row: «Σύνολο οφειλών» 100, «Πιστωτικό υπόλοιπο» 50', async () => {
    expect(await xlsxOf(2026)).toEqual({
      owed: 100,
      credit: 50,
      fmt: '#,##0.00'
    });
  });
  it('he sorts as an owner who owes 100: after the one who owes 120, before the one who owes 80', async () => {
    db.buildings = [
      ...caseC(),
      building(BG, GAMMA, [row(NOV_26, 120)], [D]),
      building('cccccccccccccccc0004', 'ΚΤΙΡΙΟ ΔΕΛΤΑ', [row(NOV_26, 80)], [E])
    ];
    expect((await list()).map((o) => [o.name, o.totalOutstanding])).toEqual([
      [D.name, 120],
      [A.name, 100],
      [E.name, 80]
    ]);
  });
  it('at 15/01/2027 with ΑΛΦΑ’s January 30: credit 20, ΒΗΤΑ still 100', async () => {
    setClock(JAN);
    const r = await rowOf();
    expect(r).toEqual({ paid: 100, total: 180, owed: 100, credit: 20 });
    identity(r);
    expect(linesOf(await pageOf())).toEqual([
      [ALFA, 0, 20],
      [BETA, 100, 0]
    ]);
    expect(await barOf(BA)).toEqual({
      paid: 0,
      charged: 30,
      owed: 0,
      credit: 20
    });
    expect(await xlsxOf(2027)).toEqual({
      owed: 100,
      credit: 20,
      fmt: '#,##0.00'
    });
  });
});

// ── 2. (b): one building, 50 ahead ─────────────────────────────────────────────────────
describe('(b) one building, 50 ahead', () => {
  beforeEach(() => (db.buildings = caseB()));
  it('the list row 200 / 150, owes nothing, credit 50; his page the credit and no building line', async () => {
    const r = await rowOf();
    expect(r).toEqual({ paid: 200, total: 150, owed: 0, credit: 50 });
    identity(r);
    const page = await pageOf();
    expect([page.totalOutstanding, page.totalCredit]).toEqual([0, 50]);
    expect(linesOf(page)).toEqual([[ALFA, 0, 50]]);
  });
  it('the card 200 / 150 with the credit 50; the Excel 0,00 and 50,00', async () => {
    expect(await barOf(BA)).toEqual({
      paid: 200,
      charged: 150,
      owed: 0,
      credit: 50
    });
    expect(await xlsxOf(2026)).toEqual({
      owed: 0,
      credit: 50,
      fmt: '#,##0.00'
    });
  });
  it('at 15/01/2027 with January’s 30: «Πιστωτικό υπόλοιπο» 20 on all four; the card 0 / 30', async () => {
    setClock(JAN);
    const r = await rowOf();
    expect(r).toEqual({ paid: 200, total: 180, owed: 0, credit: 20 });
    identity(r);
    expect((await pageOf()).totalCredit).toBe(20);
    expect(await barOf(BA)).toEqual({
      paid: 0,
      charged: 30,
      owed: 0,
      credit: 20
    });
    expect(await xlsxOf(2027)).toEqual({
      owed: 0,
      credit: 20,
      fmt: '#,##0.00'
    });
  });
  it('the Accounting tab (?year=) names the same credit: the walk of his whole history', async () => {
    const o = (await list({ year: '2026' })).find((x) => x.ownerKey === KEY(A));
    expect(o.totalCredit).toBe(50);
  });
});

// ── 3. (a), (d), (f): no credit, every figure as today ─────────────────────────────────────
describe('(a), (d), (f) and an owner with no credit: as today, the credit 0', () => {
  it.each([
    [
      '(a) Dec',
      caseA,
      DEC,
      { paid: 100, total: 150, owed: 50, credit: 0 },
      [],
      { paid: 100, charged: 150, owed: 50, credit: 0 }
    ],
    [
      '(a) Jan',
      caseA,
      JAN,
      { paid: 100, total: 180, owed: 80, credit: 0 },
      [],
      { paid: 0, charged: 30, owed: 30, credit: 0 }
    ],
    [
      '(f) Dec',
      caseF,
      DEC,
      { paid: 100, total: 150, owed: 50, credit: 0 },
      [],
      { paid: 100, charged: 150, owed: 50, credit: 0 }
    ],
    [
      '(f) Jan',
      caseF,
      JAN,
      { paid: 100, total: 150, owed: 50, credit: 0 },
      [],
      { paid: 0, charged: 0, owed: 0, credit: 0 }
    ],
    [
      '(d) Dec',
      caseD,
      DEC,
      { paid: 0, total: 130, owed: 130, credit: 0 },
      [
        [ALFA, 30, 0],
        [BETA, 100, 0]
      ],
      { paid: 0, charged: 30, owed: 30, credit: 0 }
    ],
    [
      '(d) Jan',
      caseD,
      JAN,
      { paid: 0, total: 130, owed: 130, credit: 0 },
      [
        [ALFA, 30, 0],
        [BETA, 100, 0]
      ],
      { paid: 0, charged: 0, owed: 0, credit: 0 }
    ]
  ])('%s', async (_name, make, clock, listRow, lines, alfaCard) => {
    setClock(clock);
    db.buildings = make();
    const r = await rowOf();
    expect(r).toEqual(listRow);
    identity(r);
    const page = await pageOf();
    expect(page.totalCredit).toBe(0);
    // (d): he has figures in two buildings, so two lines (30 and 100); one building: its one line
    expect(linesOf(page)).toEqual(
      lines.length ? lines : [[ALFA, listRow.owed, 0]]
    );
    const card = await cardOf(BA);
    expect({
      paid: card.paid,
      charged: card.thisYear.charged,
      owed: card.thisYear.owed,
      credit: card.credit
    }).toEqual(alfaCard);
    // a card with no credit: the second number is today's, paid + owed
    expect(card.thisYear.charged).toBe(r2(card.paid + card.thisYear.owed));
    expect((await xlsxOf(clock === DEC ? 2026 : 2027)).credit).toBe(0);
  });
});

// ── 4. one owner's credit is never another's ─────────────────────────────────────────────
describe('two co-owners of one apartment: B 50 ahead, C owing 20', () => {
  beforeEach(() => (db.buildings = coOwned()));
  it('B’s row has the credit, C’s the debt; neither nets the other', async () => {
    const b = await rowOf(B);
    const c = await rowOf(C);
    expect(b).toEqual({ paid: 70, total: 20, owed: 0, credit: 50 });
    expect(c).toEqual({ paid: 0, total: 20, owed: 20, credit: 0 });
    identity(b);
    identity(c);
    expect((await xlsxOf(2026, B)).credit).toBe(50);
    expect(await xlsxOf(2026, C)).toEqual({
      owed: 20,
      credit: 0,
      fmt: '#,##0.00'
    });
  });
  it('the card says «Οφειλές ιδιοκτητών» 20 AND «Πιστωτικό υπόλοιπο» 50; its second number is the 40 charged', async () => {
    expect(await barOf(BA)).toEqual({
      paid: 70,
      charged: 40,
      owed: 20,
      credit: 50
    });
  });
});

// ── 4a. charges that add up to zero (amendment 1, A) ────────────────────────────────────────────────
// a 0,02 repair over four owners of 25 % leaves the last one a slice of −0,01; 0,01 charged in another
const zeroTotal = () => [
  building(
    BA,
    ALFA,
    [{ ...row(DEC_26, 0.02), source: 'repair' }],
    [B, C, D, A].map((o) => ({ ...o, percentage: 25 }))
  ),
  building(BB, BETA, [row(DEC_26, 0.01)])
];
describe('an owner whose charges add up to zero, who owes 0,01 in one building and holds 0,01 in another', () => {
  beforeEach(() => (db.buildings = zeroTotal()));
  it('the list: billed 0, paid 0, «Οφειλές» 0,01 and «Πιστωτικό υπόλοιπο» 0,01, side by side', async () => {
    const r = await rowOf();
    expect(r).toEqual({ paid: 0, total: 0, owed: 0.01, credit: 0.01 });
    identity(r);
  });
  it('his page: the same totals and one line per building', async () => {
    const page = await pageOf();
    expect([
      page.totalAmount,
      page.totalPaid,
      page.totalOutstanding,
      page.totalCredit
    ]).toEqual([0, 0, 0.01, 0.01]);
    expect(linesOf(page)).toEqual([
      [ALFA, 0, 0.01],
      [BETA, 0.01, 0]
    ]);
  });
  it('the cards and the Excel: each building its own figure', async () => {
    // ALFA's card counts its four owners: the other three owe 0,01 each, his −0,01 is his credit
    expect(await barOf(BA)).toEqual({
      paid: 0,
      charged: 0.02,
      owed: 0.03,
      credit: 0.01
    });
    expect(await barOf(BB)).toEqual({
      paid: 0,
      charged: 0.01,
      owed: 0.01,
      credit: 0
    });
    expect(await xlsxOf(2026)).toEqual({
      owed: 0.01,
      credit: 0.01,
      fmt: '#,##0.00'
    });
  });
});
// ── 4b. the workbook and the aggregate's own two fields, example by example ────────────────────────
const EXAMPLES = { a: caseA, b: caseB, c: caseC, d: caseD, f: caseF, coOwned };
describe('the workbook: the code before this order, one column more', () => {
  it.each(
    Object.keys(EXAMPLES).flatMap((k) =>
      [DEC, JAN].flatMap((clock) =>
        [2026, 2027].flatMap((year) =>
          ['en', 'el'].map((locale) => [k, clock, year, locale])
        )
      )
    )
  )(
    '(%s) at %s, %s, %s: every other cell and header as before; the last column is the credit',
    async (k, clock, year, locale) => {
      setClock(clock);
      db.buildings = EXAMPLES[k]();
      const last = await workbookIsBeforePlusCredit(year, { ...REALM, locale });
      const credits = (await list()).map((o) => o.totalCredit);
      expect(last.map(([v]) => v).sort()).toEqual(credits.sort());
      for (const [, fmt] of last) expect(fmt).toBe('#,##0.00');
    }
  );
});
describe('the aggregate’s two fields, per building', () => {
  const fields = (owner = A) => {
    const agg = M.owner
      ._aggregateOwners(db.buildings, new Set(), undefined, REALM, orgTerm())
      .get(KEY(owner));
    return { credit: agg.creditByBuilding, owed: agg.owedByBuilding };
  };
  it('(c): ALFA holds 50 and owes 0, BETA holds 0 and owes 100', () => {
    db.buildings = caseC();
    expect(fields()).toEqual({
      credit: { [BA]: 50, [BB]: 0 },
      owed: { [BA]: 0, [BB]: 100 }
    });
  });
  it('(b) at 15/01/2027: ALFA holds 20', () => {
    setClock(JAN);
    db.buildings = caseB();
    expect(fields().credit).toEqual({ [BA]: 20 });
  });
  it('co-owners: B holds 50, C holds nothing and owes 20', () => {
    db.buildings = coOwned();
    expect(fields(B)).toEqual({ credit: { [BA]: 50 }, owed: { [BA]: 0 } });
    expect(fields(C)).toEqual({ credit: { [BA]: 0 }, owed: { [BA]: 20 } });
  });
  it('(d): no credit anywhere, the debts 30 and 100', () => {
    db.buildings = caseD();
    expect(fields()).toEqual({
      credit: { [BA]: 0, [BB]: 0 },
      owed: { [BA]: 30, [BB]: 100 }
    });
  });
});
// ── 5. the answers' shape ──────────────────────────────────────────────────────────────────────────────────
describe('the answers', () => {
  it('the list and the page add `totalCredit` beside the totals; the page `buildingBalances`; every other key in its place', async () => {
    db.buildings = caseC();
    const o = (await list())[0];
    const ref = Object.keys(
      referenceSummary({
        ...M.owner._aggregateOwners(db.buildings).values().next().value
      })
    );
    expect(Object.keys(o)).toEqual([
      ...ref.slice(0, ref.indexOf('totalOutstanding') + 1),
      'totalCredit',
      ...ref.slice(ref.indexOf('totalOutstanding') + 1)
    ]);
    const page = await pageOf();
    expect(Object.keys(page.buildingBalances[0])).toEqual([
      'buildingId',
      'buildingName',
      'outstanding',
      'credit'
    ]);
    expect(o.buildingBalances).toBeUndefined();
  });
  it('a building without owner lines: the card answers credit 0 and charged 0, numbers', async () => {
    db.buildings = [building(BA, ALFA, [])];
    const oy = await cardOf(BA);
    expect([oy.credit, oy.thisYear.charged]).toEqual([0, 0]);
  });
  it('the Excel: the last column is «Πιστωτικό υπόλοιπο», after «Σύνολο οφειλών»; a zero prints as that column prints a zero', async () => {
    db.buildings = caseD();
    const { header, rows } = await workbook(2026, { ...REALM, locale: 'el' });
    expect(header.slice(-3)).toEqual([
      'Σύνολο καταβολών',
      'Σύνολο οφειλών',
      'Πιστωτικό υπόλοιπο'
    ]);
    const r = rows[0];
    expect([r['Σύνολο οφειλών'], r['Πιστωτικό υπόλοιπο']]).toEqual([130, 0]);
    expect(r._fmt['Πιστωτικό υπόλοιπο']).toBe(r._fmt['Σύνολο οφειλών']);
  });
  it('the key is in the six languages, next to «Total owed»', () => {
    const want = {
      'de-DE': 'Kontostand',
      el: 'Πιστωτικό υπόλοιπο',
      en: 'Credit balance',
      'es-CO': 'Saldo a favor',
      'fr-FR': 'Solde en votre faveur',
      'pt-BR': 'Saldo credor'
    };
    for (const [lang, text] of Object.entries(want)) {
      const file = JSON.parse(
        fs.readFileSync(new URL(`../locales/${lang}.json`, import.meta.url))
      );
      const keys = Object.keys(file);
      expect([lang, file['Credit balance']]).toEqual([lang, text]);
      expect([lang, keys[keys.indexOf('Total owed') + 1]]).toEqual([
        lang,
        'Credit balance'
      ]);
    }
  });
});

// ── 6. random organisations ──────────────────────────────────────────────────────────────
function ownIds(world) {
  for (const b of world.buildings) {
    const own = (id) => (id == null ? id : `${b._id}:${id}`);
    for (const e of b.expenses) e._id = own(e._id);
    for (const r of b.repairs) r._id = own(r._id);
    for (const r of b.ownerMonthlyExpenses) r.expenseId = own(r.expenseId);
  }
  return world;
}
// lines above their worth: some paid again, some saved again lower after they were paid
function overpay(world, R) {
  for (const b of world.buildings) {
    for (const r of b.ownerMonthlyExpenses) {
      if (!(r.amount > 0)) continue;
      const x = R.next();
      if (x < 0.1)
        r.payments = [
          ...(r.payments || []),
          {
            amount: r2(r.amount * R.pick([0.3, 0.6, 1])),
            date: '2025-06-05',
            type: 'cash'
          }
        ];
      else if (x < 0.18 && (r.payments || []).length)
        r.amount = r2(r.amount * R.pick([0, 0.25, 0.5]));
    }
  }
  return world;
}
// no line above its worth: a line holding more cash than its amount loses its payments, a credit row goes
function underpay(world) {
  for (const b of world.buildings) {
    b.ownerMonthlyExpenses = b.ownerMonthlyExpenses.filter(
      (r) => r.source !== 'credit' && !(r.amount < 0)
    );
    for (const r of b.ownerMonthlyExpenses) {
      const paid = (r.payments || []).reduce(
        (s, p) => s + (Number(p.amount) || 0),
        0
      );
      if (paid > r.amount) r.payments = [];
    }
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
/** B(U) of one owner in one building: Σ (amount − cash) of his lines of months ≤ U */
const balanceOf = (charges, idxs, U) =>
  idxs
    .filter((i) => Number(charges[i].term) <= U)
    .reduce(
      (s, i) =>
        r2(
          s +
            r2(
              (Number(charges[i].amount) || 0) -
                (Number(charges[i].paidAmount) || 0)
            )
        ),
      0
    );
/** does a month's line of a building hold more than its worth after step 1? */
function holdsAnExtra(charges) {
  for (const idxs of byBuilding(charges).values()) {
    const netted = M.frozenStatement.netOwnerChargeOutstanding(
      idxs.map((i) => charges[i])
    );
    const byMonth = new Map();
    idxs.forEach((i, j) => {
      const c = charges[i];
      byMonth.set(
        c.term,
        r2(
          (byMonth.get(c.term) || 0) +
            r2((netted.get(j) ?? 0) - r2(c.amount - c.paidAmount))
        )
      );
    });
    if ([...byMonth.values()].some((e) => e > 0.005)) return true;
  }
  return false;
}
const isoOf = (term) => {
  const y = Math.floor(term / 1000000);
  const m = Math.floor((term % 1000000) / 10000);
  return new Date(Date.UTC(y, m - 1, 15, 10)).toISOString();
};
const omit = (o, ...keys) =>
  Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

describe('random organisations', () => {
  const WORLDS = 520;
  it('totalCredit = Σ of the walk’s leftovers; the building lines add up to the totals; the card’s credit = Σ over its owners; the identity; with no line above its worth everything as before', async () => {
    const seen = {
      worlds: 0,
      owners: 0,
      credit: 0,
      both: 0,
      multi: 0,
      coOwned: 0,
      noExtra: 0,
      cards: 0,
      cardCredit: 0,
      oneYear: 0,
      xlsx: 0
    };
    for (let seed = 1; seed <= WORLDS; seed++) {
      // one world in three holds no line above its worth
      const world = ownIds(makeWorld(seed));
      if (seed % 3) overpay(world, makeRng(seed + 4242));
      else underpay(world);
      const R = makeRng(seed + 31337);
      const U = R.pick(TERMS.slice(3));
      const year = Math.floor(U / 1000000);
      setClock(isoOf(U));
      db.buildings = world.buildings;
      seen.worlds++;
      const answer = await list();
      const aggs = M.owner._aggregateOwners(
        world.buildings,
        new Set(),
        undefined,
        REALM,
        U
      );
      const before = M.frozen._aggregateOwners(
        world.buildings,
        new Set(),
        undefined,
        REALM,
        U
      );
      expect(answer.map((o) => o.ownerKey).sort()).toEqual(
        [...aggs.keys()].sort()
      );
      let extra = false;
      // the leftover of each owner in each building, from the walk and from the closed form
      const leftOf = new Map();
      for (const o of answer) {
        const where = `seed ${seed}, ${o.ownerKey}, U ${U}`;
        const agg = aggs.get(o.ownerKey);
        if (holdsAnExtra(before.get(o.ownerKey).charges)) extra = true;
        const settled = M.statement.settleOwnerCharges(agg.charges, U);
        const parts = byBuilding(agg.charges);
        let walked = 0;
        let closed = 0;
        let owed = 0;
        for (const [b, idxs] of parts) {
          const B = balanceOf(agg.charges, idxs, U);
          const left = settled.leftover.get(b) ?? 0;
          expect([where, b, left]).toEqual([where, b, Math.max(0, r2(-B))]);
          leftOf.set(`${o.ownerKey}|${b}`, left);
          // the aggregate's own fields: the walk's leftover there, and what «Οφειλές» counts there
          expect([where, b, agg.creditByBuilding[b] ?? 0]).toEqual([
            where,
            b,
            left
          ]);
          expect([where, b, agg.owedByBuilding[b] ?? 0]).toEqual([
            where,
            b,
            Math.max(0, B)
          ]);
          walked = r2(walked + left);
          closed = r2(closed + Math.max(0, r2(-B)));
          owed = r2(owed + Math.max(0, B));
        }
        expect([where, o.totalCredit]).toEqual([where, walked]);
        expect([where, o.totalCredit]).toEqual([where, closed]);
        // never netted: «Οφειλές» is the sum of the buildings' debts, as it was
        expect([where, o.totalOutstanding]).toEqual([where, owed]);
        // must-hold 5
        expect([where, r2(o.totalAmount - o.totalPaid)]).toEqual([
          where,
          r2(o.totalOutstanding - o.totalCredit)
        ]);
        seen.owners++;
        if (o.totalCredit > 0.005) seen.credit++;
        if (o.totalCredit > 0.005 && o.totalOutstanding > 0.005) seen.both++;
        if (parts.size > 1) seen.multi++;
        if (agg.charges.some((c) => c.coOwners)) seen.coOwned++;
      }
      // his page, for up to four owners of the world
      for (const o of answer.slice(0, 4)) {
        const where = `seed ${seed}, ${o.ownerKey}, U ${U}`;
        const res = resOf();
        await M.owner.one(
          { realm: REALM, params: { ownerKey: o.ownerKey } },
          res
        );
        const page = res.json.mock.calls[0][0];
        expect([where, page.totalCredit]).toEqual([where, o.totalCredit]);
        const lines = page.buildingBalances;
        expect([
          where,
          lines.reduce((s, l) => r2(s + l.outstanding), 0)
        ]).toEqual([where, page.totalOutstanding]);
        expect([where, lines.reduce((s, l) => r2(s + l.credit), 0)]).toEqual([
          where,
          page.totalCredit
        ]);
        const agg = aggs.get(o.ownerKey);
        const parts = byBuilding(agg.charges);
        const want = [...parts]
          .map(([b, idxs]) => [
            b,
            Math.max(0, balanceOf(agg.charges, idxs, U)),
            leftOf.get(`${o.ownerKey}|${b}`)
          ])
          .filter(([, owe, left]) => owe > 0.005 || left > 0.005)
          .sort((x, y) => x[0].localeCompare(y[0]));
        expect([
          where,
          lines
            .map((l) => [l.buildingId, l.outstanding, l.credit])
            .sort((x, y) => x[0].localeCompare(y[0]))
        ]).toEqual([where, want]);
        for (const l of lines)
          expect([where, l.buildingName]).toEqual([
            where,
            world.buildings.find((b) => b._id === l.buildingId).name
          ]);
      }
      // the cards
      for (const b of world.buildings) {
        const where = `seed ${seed}, ${b._id}, U ${U}`;
        const oy = await cardOf(b._id);
        let credit = 0;
        let charged = 0;
        for (const [key, agg] of aggs) {
          credit = r2(credit + (leftOf.get(`${key}|${b._id}`) ?? 0));
          for (const c of agg.charges)
            if (
              c.buildingId === b._id &&
              c.term <= U &&
              Math.floor(c.term / 1000000) === year
            )
              charged = r2(charged + c.amount);
        }
        expect([where, oy.credit]).toEqual([where, credit]);
        expect([where, oy.thisYear.charged]).toEqual([where, charged]);
        seen.cards++;
        if (oy.credit > 0.005) seen.cardCredit++;
        // a year with nothing before it: total − paid = owed − credit on the card, to the cent
        const only = {
          ...b,
          ownerMonthlyExpenses: b.ownerMonthlyExpenses.filter(
            (r) => Math.floor(Number(r.term) / 1000000) === year
          )
        };
        db.buildings = world.buildings.map((x) => (x === b ? only : x));
        const oy1 = await cardOf(b._id);
        expect([where, r2(oy1.thisYear.charged - oy1.paid)]).toEqual([
          where,
          r2(oy1.thisYear.owed - oy1.credit)
        ]);
        if (oy1.credit > 0.005) seen.oneYear++;
        db.buildings = world.buildings;
      }
      // the Excel, one world in ten: its last column is each owner's totalCredit, its other columns as before
      if (seed % 10 === 0) {
        const { header, rows } = await workbook(year);
        expect(header.slice(-2)).toEqual(['Total owed', 'Credit balance']);
        for (const o of answer) {
          if (
            o.ownerKey.startsWith('loipoi:') &&
            !rows.some((r) => r.Name === o.name)
          )
            continue;
          const found = rows.filter(
            (r) =>
              r.Name === o.name &&
              r['Tax ID'] === o.taxId &&
              r['Credit balance'] === o.totalCredit
          );
          expect([`seed ${seed}`, o.ownerKey, found.length > 0]).toEqual([
            `seed ${seed}`,
            o.ownerKey,
            true
          ]);
        }
        // and its other cells and headers are the workbook of the code before this order, cell for cell
        await workbookIsBeforePlusCredit(year);
        seen.xlsx++;
      }
      // a world with no line above its worth: every existing field as before this order
      if (!extra) {
        seen.noExtra++;
        const byKey = new Map(answer.map((o) => [o.ownerKey, o]));
        for (const [key, agg] of before) {
          const where = `seed ${seed}, ${key}, U ${U}`;
          expect([where, omit(byKey.get(key), 'totalCredit')]).toEqual([
            where,
            referenceSummary(agg)
          ]);
          expect([where, byKey.get(key).totalCredit]).toEqual([where, 0]);
          // the aggregate's own per-building credit: nothing anywhere
          const credits = Object.values(aggs.get(key).creditByBuilding);
          expect([where, credits.every((v) => v === 0)]).toEqual([where, true]);
        }
        for (const b of world.buildings) {
          const where = `seed ${seed}, ${b._id}, U ${U}`;
          const oy = await cardOf(b._id);
          const ref = referenceBar(
            M.frozen._aggregateOwners([b], new Set(), undefined, REALM, U),
            year,
            U
          );
          expect([
            where,
            {
              owed: oy.owed,
              paid: oy.paid,
              thisYear: omit(oy.thisYear, 'charged')
            }
          ]).toEqual([where, ref]);
          // the card is exactly today's: its second number is paid + owed
          expect([where, oy.thisYear.charged]).toEqual([
            where,
            r2(oy.paid + oy.thisYear.owed)
          ]);
          expect([where, oy.credit]).toEqual([where, 0]);
        }
      }
    }
    if (process.env.SHOW_COUNTS) console.log(JSON.stringify(seen));
    expect(seen.worlds).toBe(WORLDS);
    expect(seen.credit).toBeGreaterThan(100);
    expect(seen.both).toBeGreaterThan(20);
    expect(seen.multi).toBeGreaterThan(100);
    expect(seen.coOwned).toBeGreaterThan(100);
    expect(seen.noExtra).toBeGreaterThan(50);
    expect(seen.cardCredit).toBeGreaterThan(100);
    expect(seen.oneYear).toBeGreaterThan(30);
    expect(seen.xlsx).toBe(WORLDS / 10);
  }, 900000);
});
