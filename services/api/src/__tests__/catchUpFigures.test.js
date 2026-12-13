/* eslint-env node, jest */
/**
 * F1 — the figures after a tenant pays several months at once.
 *
 * Rent 500 from September 2026, today 05/12/2026. Four tenants, as the census built them:
 *   S  1.500 on the November page      (September, October, November settled; December owed)
 *   C  500 on each of Sep, Oct, Nov    (December owed)
 *   X  2.000 on December (express)     (nothing owed)
 *   P  1.000 on November, a PARTIAL catch-up (1.000 of the 1.500 owed is still owed)
 *
 * The ledger and the «Ενοίκια» status were right. The export «Καταβολές», a building's tile,
 * «Επισκόπηση» and the tenant portal read a month as «its own bill minus the payment recorded
 * ON that month», and the year's income left out the part of a payment that paid earlier
 * months. Each surface is driven here through its real function, the collections mocked as
 * its neighbours do; the aggregate answers what the pipeline it is given asks for.
 */
import { jest } from '@jest/globals';
import i18n from 'i18n';

const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const REALM = { _id: 'aaaaaaaaaaaaaaaaaaaa0001', locale: 'en', currency: 'EUR' };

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
const TODAY = '2026-12-05T10:00:00Z';

// ── the tenants ────────────────────────────────────────────────────────────────────────
// A tenant who rents from `start` for 500 a month: each month carries in what the month
// before left. `pay[i]` is paid on the page of month i; `allocation` as the server's
// automatic spread writes it (the carried balance first, then the rent).
function ledgerOf({ start = [2026, 9], pay }) {
  let balance = 0;
  return pay.map((paid, i) => {
    const m = start[1] - 1 + i;
    const year = start[0] + Math.floor(m / 12);
    const month = (m % 12) + 1;
    const grandTotal = balance + 500;
    const allocation = [];
    if (paid > 0) {
      const carried = Math.min(paid, Math.max(0, balance));
      if (carried > 0) allocation.push({ category: 'previousBalance', amount: carried });
      if (paid - carried > 0) allocation.push({ category: 'rent', amount: paid - carried });
    }
    const row = {
      term: termOf(year, month),
      year,
      month,
      total: {
        preTaxAmount: 500,
        charges: 0,
        vat: 0,
        balance,
        grandTotal,
        payment: paid
      },
      preTaxAmounts: [{ amount: 500 }],
      charges: [],
      payments: paid
        ? [{ date: '05/12/2026', type: 'cash', amount: paid, reference: '', allocation }]
        : []
    };
    balance = grandTotal - paid;
    return row;
  });
}
const NAMES = {
  S: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  C: 'ΔΟΚΙΜΗ ΒΗΤΑ',
  X: 'ΔΟΚΙΜΗ ΓΑΜΑ',
  P: 'ΔΟΚΙΜΗ ΔΕΛΤΑ',
  Y: 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ'
};
const PAY = {
  S: [0, 0, 1500, 0],
  C: [500, 500, 500, 0],
  X: [0, 0, 0, 2000],
  P: [0, 0, 1000, 0]
};
// Y: November and December of the year before owed (200 paid on November), 800 paid on
// February, today February: the 1.000 paid settles the two OLDEST bills
const Y = ledgerOf({ start: [2026, 11], pay: [200, 0, 0, 800] });

const idOf = (k) => `aaaaaaaaaaaaaaaaaaaa01${k.charCodeAt(0).toString(16)}`;
const propertyOf = (k) => `aaaaaaaaaaaaaaaaaaaa02${k.charCodeAt(0).toString(16)}`;
const buildingOf = (k) => `aaaaaaaaaaaaaaaaaaaa03${k.charCodeAt(0).toString(16)}`;
function tenantOf(k, rents) {
  return {
    _id: idOf(k),
    realmId: REALM._id,
    name: NAMES[k],
    beginDate: new Date('2026-09-01T00:00:00Z'),
    endDate: new Date('2028-08-31T00:00:00Z'),
    guaranty: 0,
    guarantyPayback: 0,
    properties: [
      {
        propertyId: propertyOf(k),
        property: { _id: propertyOf(k), name: `ΟΔΟΣ ΑΛΦΑ ${k}`, type: 'apartment' },
        rent: 500,
        expenses: []
      }
    ],
    rents
  };
}
const TENANTS = Object.keys(PAY).map((k) => tenantOf(k, ledgerOf({ pay: PAY[k] })));
const TENANT_Y = tenantOf('Y', Y);
// One building each, one unit, one owner: the tile and the overview are per tenant
const buildingFor = (k) => ({
  _id: buildingOf(k),
  realmId: REALM._id,
  name: `ΚΤΙΡΙΟ ${k}`,
  expenses: [],
  repairs: [],
  units: [
    {
      _id: `aaaaaaaaaaaaaaaaaaaa04${k.charCodeAt(0).toString(16)}`,
      propertyId: propertyOf(k),
      isManaged: true,
      owners: [{ name: `ΙΔΙΟΚΤΗΤΗΣ ${k}`, percentage: 100 }]
    }
  ]
});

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

// What the aggregate pipelines of the accounting export and of «Επισκόπηση» ask for: the
// rows of the year only, or the whole ledger; and the `ledger` field when it is asked.
function aggregate(pipeline) {
  const project = [...pipeline].reverse().find((s) => s.$project?.rents)?.$project;
  const filter = project?.rents?.$filter;
  const cond = filter?.cond;
  return db.tenants.map((tenant) => {
    let rents = tenant.rents;
    if (cond && cond !== true && cond.$eq) {
      const [left, wanted] = cond.$eq;
      rents = rents.filter((r) =>
        left?.$substrBytes
          ? String(r.term).slice(0, 4) === String(wanted)
          : r.year === wanted
      );
    }
    const out = { ...tenant, rents };
    if (project && 'ledger' in project) {
      out.ledger = tenant.rents.map((r) => ({
        term: r.term,
        total: {
          grandTotal: r.total.grandTotal,
          balance: r.total.balance,
          payment: r.total.payment
        }
      }));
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
  const OwnerStatement = await import('../../../common/src/utils/ownerstatement.ts');
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  const BuildingProjection = await import('../../../common/src/utils/buildingprojection.ts');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Tenant: {
        aggregate: async (pipeline) => aggregate(pipeline),
        find: () => query(db.tenants),
        findOne: () => query(null),
        exists: async () => null
      },
      Building: {
        find: () => query(db.buildings),
        findOne: () => query(db.buildings[0] ?? null)
      },
      Property: {
        find: () => query([]),
        findOne: () => query(null)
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
  M.accounting = await import('../managers/accountingmanager.js');
  M.building = await import('../managers/buildingmanager.js');
  M.dashboard = await import('../managers/dashboardmanager.js');
  M.portal = await import('../../../tenantapi/src/controllers/tenants.ts');
});

beforeEach(() => {
  setClock(TODAY);
  db = { tenants: [], buildings: [] };
});
afterAll(() => {
  jest.useRealTimers();
});

function makeRes() {
  const res = { json: jest.fn(), send: jest.fn(), header: jest.fn(), status: jest.fn() };
  res.header.mockReturnValue(res);
  res.status.mockReturnValue(res);
  return res;
}

// ── 1. the export «Καταβολές» ──────────────────────────────────────────────────────────
async function settlementsSheet(year) {
  const res = makeRes();
  await M.accounting.csv.settlements(
    { realm: REALM, params: { year: String(year) } },
    res
  );
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.send.mock.calls[0][0]);
  const ws = wb.worksheets[0];
  const header = [];
  ws.getRow(1).eachCell((cell, col) => (header[col] = String(cell.value)));
  const rows = {};
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const cells = {};
    header.forEach((h, col) => (cells[h] = row.getCell(col).value));
    rows[cells.Name] = cells;
  });
  return rows;
}
const MONTHS = ['September', 'October', 'November', 'December'];
const owedCells = (row) => MONTHS.map((m) => row[`${m} (Owed)`] ?? null);
const paidCells = (row) => MONTHS.map((m) => row[`${m} (Payment)`] ?? null);

describe('the accounting export «Καταβολές»', () => {
  it('prints what each month still owes, in the months the catch-up reached too', async () => {
    db.tenants = TENANTS;
    const rows = await settlementsSheet(2026);
    expect(owedCells(rows[NAMES.S])).toEqual([null, null, null, 500]);
    expect(owedCells(rows[NAMES.C])).toEqual([null, null, null, 500]);
    expect(owedCells(rows[NAMES.X])).toEqual([null, null, null, null]);
    expect(owedCells(rows[NAMES.P])).toEqual([null, null, 500, 500]);
  });

  it('«Σύνολο οφειλών» is the sum of the column; the payments stay on the month they were recorded', async () => {
    db.tenants = TENANTS;
    const rows = await settlementsSheet(2026);
    expect(rows[NAMES.S]['Total owed']).toBe(500);
    expect(rows[NAMES.C]['Total owed']).toBe(500);
    expect(rows[NAMES.X]['Total owed']).toBe(0);
    expect(rows[NAMES.P]['Total owed']).toBe(1000);
    expect(paidCells(rows[NAMES.S])).toEqual([null, null, 1500, null]);
    expect(paidCells(rows[NAMES.X])).toEqual([null, null, null, 2000]);
    expect(rows[NAMES.S]['Total payments']).toBe(1500);
  });

  it('a month after the current one is not owed yet: its cell is empty', async () => {
    // today is November: December has not come round, it owes nothing
    setClock('2026-11-20T10:00:00Z');
    db.tenants = [tenantOf('S', ledgerOf({ pay: [0, 0, 0, 0] }))];
    const rows = await settlementsSheet(2026);
    expect(owedCells(rows[NAMES.S])).toEqual([500, 500, 500, null]);
    expect(rows[NAMES.S]['Total owed']).toBe(1500);
  });

  it('a payment recorded on a month that has not come round settles nothing today', async () => {
    setClock('2026-11-20T10:00:00Z');
    db.tenants = [tenantOf('S', ledgerOf({ pay: [0, 0, 0, 1500] }))];
    const rows = await settlementsSheet(2026);
    expect(owedCells(rows[NAMES.S])).toEqual([500, 500, 500, null]);
  });

  it('a debt of the year before is settled by this year\'s money, and the other way round', async () => {
    // November and December of 2026 owed, 1.000 paid on February 2027, today February
    setClock('2027-02-10T10:00:00Z');
    db.tenants = [TENANT_Y];
    const thisYear = await settlementsSheet(2027);
    // the money went to the two OLDEST months: January and February are still owed
    expect(
      ['January', 'February'].map((m) => thisYear[NAMES.Y][`${m} (Owed)`] ?? null)
    ).toEqual([500, 500]);
    expect(thisYear[NAMES.Y]['Total owed']).toBe(1000);
    // only the rows of the year are written
    expect(thisYear[NAMES.Y]['November (Payment)'] ?? null).toBeNull();
    expect(thisYear[NAMES.Y]['Total payments']).toBe(800);
    const lastYear = await settlementsSheet(2026);
    expect(
      ['November', 'December'].map((m) => lastYear[NAMES.Y][`${m} (Owed)`] ?? null)
    ).toEqual([null, null]);
    expect(lastYear[NAMES.Y]['Total owed']).toBe(0);
  });
});

// ── 2. a building's tile ───────────────────────────────────────────────────────────────
async function tiles(tenants) {
  db.tenants = tenants;
  db.buildings = tenants.map((t) => buildingFor(t.name === NAMES.Y ? 'Y' : Object.keys(NAMES).find((k) => NAMES[k] === t.name)));
  const res = makeRes();
  await M.building.all({ realm: REALM, params: {} }, res);
  const out = {};
  for (const b of res.json.mock.calls[0][0]) out[b.name.slice(-1)] = b.tenantRentYTD;
  return out;
}

describe('a building\'s tile tenantRentYTD', () => {
  it('owed is what the months still owe, collected is what was received', async () => {
    const t = await tiles(TENANTS);
    expect(t.S).toEqual({ collected: 1500, owed: 500, passThrough: { collected: 0, owed: 0 } });
    expect(t.C).toEqual({ collected: 1500, owed: 500, passThrough: { collected: 0, owed: 0 } });
    expect(t.X).toEqual({ collected: 2000, owed: 0, passThrough: { collected: 0, owed: 0 } });
    expect(t.P).toEqual({ collected: 1000, owed: 1000, passThrough: { collected: 0, owed: 0 } });
  });

  it('a debt of the year before is settled by this year\'s money first', async () => {
    setClock('2027-02-10T10:00:00Z');
    const t = await tiles([TENANT_Y]);
    expect(t.Y).toEqual({ collected: 800, owed: 1000, passThrough: { collected: 0, owed: 0 } });
  });

  it('money recorded on a month that has not come round settles nothing today', async () => {
    setClock('2026-11-20T10:00:00Z');
    const t = await tiles([tenantOf('S', ledgerOf({ pay: [0, 0, 0, 1500] }))]);
    // September, October, November owe 500 each; December (not yet) is paid by its own payment
    expect(t.S).toEqual({ collected: 1500, owed: 1500, passThrough: { collected: 0, owed: 0 } });
  });
});

// ── 3. «Επισκόπηση» ────────────────────────────────────────────────────────────────────
async function overviewOf(tenants, year = 2026) {
  db.tenants = tenants;
  db.buildings = tenants.map((t) => buildingFor(Object.keys(NAMES).find((k) => NAMES[k] === t.name)));
  const res = makeRes();
  await M.dashboard.overview({ realm: REALM, params: { year: String(year) } }, res);
  return res.json.mock.calls[0][0];
}

describe('«Επισκόπηση»', () => {
  it('incomeOwed adds up what the months still owe', async () => {
    const o = await overviewOf(TENANTS);
    expect(o.totals.income).toBe(6000);
    expect(o.totals.incomeOwed).toBe(500 + 500 + 0 + 1000);
  });

  it('each building: its owed is in its projection, collected is what was received', async () => {
    const o = await overviewOf(TENANTS);
    const row = (k) => o.perBuilding.find((b) => b.name === `ΚΤΙΡΙΟ ${k}`);
    // collected + owed + (the projection of the months to come, the same lease for all four)
    const toCome = (k) => row(k).collectedProjected - row(k).collected;
    expect(row('S').collected).toBe(1500);
    expect(row('X').collected).toBe(2000);
    expect(toCome('S')).toBe(toCome('X') + 500);
    expect(toCome('C')).toBe(toCome('X') + 500);
    expect(toCome('P')).toBe(toCome('X') + 1000);
  });

  it('the per-owner split adds up to the buildings\' owed', async () => {
    const o = await overviewOf(TENANTS);
    const ownerOf = (k) => o.perOwner.find((p) => p.ownerName === `ΙΔΙΟΚΤΗΤΗΣ ${k}`);
    const base = ownerOf('X').incomeProjected - ownerOf('X').income;
    expect(ownerOf('S').incomeProjected - ownerOf('S').income).toBeCloseTo(
      base + 500,
      0
    );
    expect(ownerOf('P').incomeProjected - ownerOf('P').income).toBeCloseTo(
      base + 1000,
      0
    );
  });

  it('the arrears list names a tenant only while something is owed', async () => {
    const o = await overviewOf(TENANTS);
    expect(o.arrears.map((a) => a.name).sort()).toEqual(
      [NAMES.S, NAMES.C, NAMES.P].sort()
    );
    expect(o.arrears.find((a) => a.name === NAMES.S).owed).toBe(500);
    expect(o.arrears.find((a) => a.name === NAMES.C).owed).toBe(500);
    // P's 1.000 does not reach November and December: the list holds his whole debt
    expect(o.arrears.find((a) => a.name === NAMES.P).owed).toBe(1000);
  });

  it('a debt of the year before is settled by this year\'s money first', async () => {
    setClock('2027-02-10T10:00:00Z');
    const o = await overviewOf([TENANT_Y], 2027);
    expect(o.totals.incomeOwed).toBe(1000);
    expect(o.totals.income).toBe(800);
  });

  it('money recorded on a month that has not come round settles nothing today', async () => {
    setClock('2026-11-20T10:00:00Z');
    const o = await overviewOf([tenantOf('S', ledgerOf({ pay: [0, 0, 0, 1500] }))]);
    expect(o.totals.incomeOwed).toBe(1500);
  });
});

// ── 4. the year's income ───────────────────────────────────────────────────────────────
describe('Συνολικά έσοδα για το έτος', () => {
  const year = (tenants) =>
    M.dashboard._computeTotalYearRevenues(
      tenants,
      M.moment.utc('2026-01-01'),
      M.moment.utc('2026-12-31')
    );

  it('counts the part of a payment that paid earlier months', () => {
    expect(year(TENANTS.filter((t) => t.name === NAMES.S))).toBe(1500);
    expect(year(TENANTS.filter((t) => t.name === NAMES.C))).toBe(1500);
    expect(year(TENANTS.filter((t) => t.name === NAMES.X))).toBe(2000);
    expect(year(TENANTS.filter((t) => t.name === NAMES.P))).toBe(1000);
    expect(year(TENANTS)).toBe(6000);
  });

  it('VAT, extra charges and deposits stay out', () => {
    const paid = (allocation, amount) => [
      {
        rents: [
          { payments: [{ date: '05/12/2026', amount, allocation }] }
        ]
      }
    ];
    expect(
      year(paid([{ category: 'rent', amount: 500 }, { category: 'vat', amount: 120 }], 620))
    ).toBe(500);
    expect(
      year(paid([{ category: 'rent', amount: 500 }, { category: 'extracharge', amount: 80 }], 580))
    ).toBe(500);
    expect(
      year(paid([{ category: 'rent', amount: 500 }, { category: 'deposit', amount: 1000 }], 1500))
    ).toBe(500);
    expect(
      year(
        paid(
          [
            { category: 'previousBalance', amount: 300 },
            { category: 'rent', amount: 500 },
            { category: 'vat', amount: 120 }
          ],
          920
        )
      )
    ).toBe(800);
  });
});

// ── 5. the tenant portal ───────────────────────────────────────────────────────────────
async function portalStatuses(rents) {
  const tenant = {
    ...tenantOf('S', rents),
    contacts: [{ contact: 'ΔΟΚΙΜΗ', email: 'dokimi@example.invalid', phone: '6900000000' }],
    street1: 'ΟΔΟΣ ΑΛΦΑ 1',
    street2: '',
    zipCode: '10000',
    city: 'ΑΘΗΝΑ',
    realmId: { name: 'ΔΟΚΙΜΗ', addresses: [], contacts: [], currency: 'EUR', locale: 'el' },
    leaseId: { name: 'ΔΟΚΙΜΗ', timeRange: 'months' }
  };
  Object.assign(db, { portalTenant: tenant });
  const Common = await import('@microrealestate/common');
  Common.Collections.Tenant.findOne = () => ({
    populate: async () => tenant
  });
  const res = { json: jest.fn() };
  await M.portal.getOneTenant(
    { user: { email: 'dokimi@example.invalid' }, params: { tenantId: 'me' } },
    res
  );
  const [result] = res.json.mock.calls[0][0].results;
  const invoices = result.lease.invoices ?? result.invoices;
  return Object.fromEntries(invoices.map((i) => [i.term, i.status]));
}
const STATUS = (...s) =>
  Object.fromEntries(
    [2026090100, 2026100100, 2026110100, 2026120100].map((t, i) => [t, s[i]])
  );

describe('the tenant portal', () => {
  it('S: September and October are paid once November took the catch-up', async () => {
    expect(await portalStatuses(ledgerOf({ pay: PAY.S }))).toEqual(
      STATUS('paid', 'paid', 'paid', 'unpaid')
    );
  });

  it('C: each month paid on its own page is paid', async () => {
    expect(await portalStatuses(ledgerOf({ pay: PAY.C }))).toEqual(
      STATUS('paid', 'paid', 'paid', 'unpaid')
    );
  });

  it('X: the express payment on the current month settles every month', async () => {
    expect(await portalStatuses(ledgerOf({ pay: PAY.X }))).toEqual(
      STATUS('paid', 'paid', 'paid', 'paid')
    );
  });

  it('P: the months the money reached are paid, the others are not', async () => {
    expect(await portalStatuses(ledgerOf({ pay: PAY.P }))).toEqual(
      STATUS('paid', 'paid', 'unpaid', 'unpaid')
    );
  });

  it('a month that keeps part of its bill is partially paid', async () => {
    expect(await portalStatuses(ledgerOf({ pay: [700, 0, 0, 0] }))).toEqual(
      STATUS('paid', 'partially-paid', 'unpaid', 'unpaid')
    );
  });

  it('money recorded on a month that has not come round settles nothing today', async () => {
    const rents = ledgerOf({ pay: [0, 0, 0, 0, 1500] });
    expect(await portalStatuses(rents)).toEqual(
      STATUS('unpaid', 'unpaid', 'unpaid', 'unpaid')
    );
  });
});
