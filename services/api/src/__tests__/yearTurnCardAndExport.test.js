/* eslint-env node, jest */
/**
 * F2T — what a building's card «Από 01/01/<έτος>» and the export «Καταβολές» call owed.
 *
 * «Unpaid» is what is owed TODAY, as «Ενοίκια» shows it: every month that has come and is
 * not paid, the months of earlier years included; a month that has not come is never
 * unpaid. Both surfaces used to add every row of the year (months to come included) and
 * nothing of the years before. Each is driven here through its real function, the
 * collections mocked as catchUpFigures.test.js does; every test fixes its own clock.
 */
import { jest } from '@jest/globals';
import fs from 'node:fs';
import i18n from 'i18n';

const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const REALM = { _id: 'aaaaaaaaaaaaaaaaaaaa0001', locale: 'en', currency: 'EUR' };
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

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
// the middle of a month, noon in Athens whatever the zone of the machine
const clockOf = (year, month) =>
  setClock(`${year}-${String(month).padStart(2, '0')}-15T10:00:00Z`);

// ── the ledgers ────────────────────────────────────────────────────────────────────────
// `rows[i] = { own, paid }`: the bill of month i of the lease (from `start`) and what is
// recorded on that month's page. Each row carries in what the month before left, as the
// pipeline writes it (balance = previous grandTotal − previous payment).
function ledgerOf(start, rows) {
  let balance = 0;
  return rows.map(({ own, paid = 0 }, i) => {
    const m = start[1] - 1 + i;
    const year = start[0] + Math.floor(m / 12);
    const month = (m % 12) + 1;
    const grandTotal = round2(balance + own);
    const row = {
      term: termOf(year, month),
      year,
      month,
      total: { preTaxAmount: own, charges: 0, vat: 0, balance, grandTotal, payment: paid },
      payments: paid
        ? [{ date: '05/12/2026', type: 'cash', amount: paid, reference: '', allocation: [] }]
        : []
    };
    balance = round2(grandTotal - paid);
    return row;
  });
}
// rent 500 for `months` months, `paid[i]` on month i (nothing where it is left out)
const plain = (start, months, paid = [], rent = 500) =>
  ledgerOf(
    start,
    Array.from({ length: months }, (_, i) => ({ own: rent, paid: paid[i] || 0 }))
  );

const id = (prefix, n) => `${prefix.repeat(20)}${n.toString(16).padStart(4, '0')}`;
const nameOf = (n) => `ΔΟΚΙΜΗ ΑΛΦΑ ${n}`;
function tenantOf(n, rents, extra = {}) {
  return {
    _id: id('a', n),
    realmId: REALM._id,
    name: nameOf(n),
    beginDate: new Date('2025-01-01T00:00:00Z'),
    endDate: new Date('2030-12-31T00:00:00Z'),
    guaranty: 0,
    guarantyPayback: 0,
    properties: [
      {
        propertyId: id('b', n),
        property: { _id: id('b', n), name: `ΟΔΟΣ ΑΛΦΑ ${n}`, type: 'apartment' },
        rent: 500,
        expenses: []
      }
    ],
    rents,
    ...extra
  };
}
// one building, one unit, per tenant: the card of a building is the card of its tenant
const buildingFor = (n) => ({
  _id: id('c', n),
  realmId: REALM._id,
  name: `ΚΤΙΡΙΟ ${n}`,
  expenses: [],
  repairs: [],
  units: [
    {
      _id: id('d', n),
      propertyId: id('b', n),
      isManaged: true,
      owners: [{ name: `ΙΔΙΟΚΤΗΤΗΣ ${n}`, percentage: 100 }]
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
// What the export's pipeline asks of the database: the tenants with a row IN the year
// (`$match 'rents.year'`), and the rows of that year or, when it asks, the whole ledger.
function aggregate(pipeline) {
  const wanted = pipeline.find((s) => s.$match)?.$match?.['rents.year'];
  const filter = [...pipeline].reverse().find((s) => s.$project?.rents)?.$project.rents
    .$filter;
  return db.tenants
    .filter((t) => (t.rents || []).some((r) => r.year === wanted))
    .map((tenant) => ({
      ...tenant,
      rents:
        filter?.cond === true
          ? tenant.rents
          : tenant.rents.filter((r) => r.year === filter?.cond?.$eq?.[1])
    }));
}

const M = {};
let REAL_EN;
let REAL_EL;
beforeAll(async () => {
  REAL_EN = JSON.parse(fs.readFileSync(new URL('../locales/en.json', import.meta.url)));
  REAL_EL = JSON.parse(fs.readFileSync(new URL('../locales/el.json', import.meta.url)));
  i18n.configure({
    locales: ['en', 'el'],
    defaultLocale: 'en',
    objectNotation: false,
    updateFiles: false,
    syncFiles: false,
    staticCatalog: { en: REAL_EN, el: REAL_EL }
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
      Property: { find: () => query([]), findOne: () => query(null) },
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
  M.accounting = await import('../managers/accountingmanager.js');
  M.building = await import('../managers/buildingmanager.js');
  M.owed = await import('../managers/owedbymonth.js');
});

beforeEach(() => {
  clockOf(2027, 1);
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

// ── the surfaces ───────────────────────────────────────────────────────────────────────
/** The card of each tenant's building: { collected, owed }, by tenant number. */
async function cards(tenants) {
  db.tenants = tenants;
  db.buildings = tenants.map((t) => buildingFor(Number(t.name.split(' ').pop())));
  const res = makeRes();
  await M.building.all({ realm: REALM, params: {} }, res);
  const out = {};
  for (const b of res.json.mock.calls[0][0]) out[Number(b.name.split(' ').pop())] = b.tenantRentYTD;
  return out;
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
/** The export of `year`: { header: [..], rows: { name: { header: value } } }. */
async function exportOf(tenants, year, realm = REALM) {
  db.tenants = tenants;
  const res = makeRes();
  await M.accounting.csv.settlements({ realm, params: { year: String(year) } }, res);
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.send.mock.calls[0][0]);
  const ws = wb.worksheets[0];
  const header = [];
  ws.getRow(1).eachCell((cell, col) => (header[col] = String(cell.value)));
  const widths = [];
  header.forEach((h, col) => (widths[col] = ws.getColumn(col).width));
  const rows = {};
  ws.eachRow((row, n) => {
    if (n === 1) return;
    const cells = {};
    header.forEach((h, col) => (cells[h] = row.getCell(col).value));
    rows[cells.Name ?? cells['Όνομα']] = cells;
  });
  return { header, rows, widths };
}
const EARLIER = 'Owed from earlier years';
const owedCells = (row) => MONTHS.map((m) => row[`${m} (Owed)`] ?? null);

// ── 1. the worked cases of the order ───────────────────────────────────────────────────
describe('worked cases', () => {
  it('rent 500, lease 2027, January paid, February unpaid, today 15/02/2027', async () => {
    clockOf(2027, 2);
    const tenant = tenantOf(1, plain([2027, 1], 12, [500]));
    // before: the card read 5.500 (February to December)
    expect((await cards([tenant]))[1]).toEqual({ collected: 500, owed: 500, passThrough: { collected: 0, owed: 0 } });
    const { rows } = await exportOf([tenant], 2027);
    const row = rows[nameOf(1)];
    expect(owedCells(row)).toEqual([null, 500, ...Array(10).fill(null)]);
    expect(row[EARLIER] ?? null).toBeNull();
    expect(row['Total owed']).toBe(500);
    expect(row['Total payments']).toBe(500);
  });

  it('a lease from September 2026, nothing paid, today 15/01/2027', async () => {
    clockOf(2027, 1);
    const tenant = tenantOf(1, plain([2026, 9], 12));
    expect((await cards([tenant]))[1]).toEqual({ collected: 0, owed: 2500, passThrough: { collected: 0, owed: 0 } });

    const thisYear = (await exportOf([tenant], 2027)).rows[nameOf(1)];
    expect(thisYear[EARLIER]).toBe(2000);
    expect(owedCells(thisYear)).toEqual([500, ...Array(11).fill(null)]);
    expect(thisYear['Total owed']).toBe(2500);

    const lastYear = (await exportOf([tenant], 2026)).rows[nameOf(1)];
    expect(owedCells(lastYear)).toEqual([
      ...Array(8).fill(null),
      500,
      500,
      500,
      500
    ]);
    expect(lastYear['Total owed']).toBe(2000);
    expect(lastYear[EARLIER] ?? null).toBeNull();
  });
});

// ── 2. the card ────────────────────────────────────────────────────────────────────────
describe("a building's card", () => {
  it('counts the months that have come of EVERY year, and none that has not', async () => {
    clockOf(2027, 3);
    // 2025-11 … 2028-02, nothing paid: Nov 2025 … Mar 2027 have come
    const tenant = tenantOf(1, plain([2025, 11], 28));
    expect((await cards([tenant]))[1].owed).toBe(17 * 500);
  });

  it('collected stays the money of the current year', async () => {
    clockOf(2027, 3);
    const tenant = tenantOf(1, plain([2026, 11], 8, [500, 300, 0, 0, 0, 0, 0, 0]));
    // 800 are recorded in 2026, 0 in 2027
    expect((await cards([tenant]))[1].collected).toBe(0);
    clockOf(2026, 12);
    expect((await cards([tenant]))[1].collected).toBe(800);
  });

  it('a month that has not come owes nothing, whatever its row says', async () => {
    clockOf(2027, 1);
    const tenant = tenantOf(1, plain([2027, 1], 12));
    expect((await cards([tenant]))[1].owed).toBe(500);
  });

  it('the debt follows the tenant to the building of his first property only', async () => {
    clockOf(2027, 1);
    const tenant = tenantOf(1, plain([2026, 9], 12));
    tenant.properties.push({
      propertyId: id('b', 2),
      property: { _id: id('b', 2), name: 'ΟΔΟΣ ΒΗΤΑ 2', type: 'apartment' },
      rent: 500,
      expenses: []
    });
    db.tenants = [tenant];
    db.buildings = [buildingFor(1), buildingFor(2)];
    const res = makeRes();
    await M.building.all({ realm: REALM, params: {} }, res);
    const byName = Object.fromEntries(
      res.json.mock.calls[0][0].map((b) => [b.name, b.tenantRentYTD])
    );
    expect(byName['ΚΤΙΡΙΟ 1'].owed).toBe(2500);
    expect(byName['ΚΤΙΡΙΟ 2'].owed).toBe(0);
  });

  // moved here from dashboard.test.js, where the formula was copied into the test
  describe('carry-forward: a month owes its own bill, not what it carries in', () => {
    it('six months of 1000 unpaid owe 6.000, not the cumulative 21.000', async () => {
      clockOf(2026, 6);
      const tenant = tenantOf(1, plain([2026, 1], 6, [], 1000));
      expect((await cards([tenant]))[1].owed).toBe(6000);
    });
    it('a fully paid tenant owes nothing', async () => {
      clockOf(2026, 3);
      const tenant = tenantOf(1, plain([2026, 1], 3, [1000, 1000, 1000], 1000));
      expect((await cards([tenant]))[1].owed).toBe(0);
    });
    it('1000 a month, 600 paid each month: 3 × 400 owed', async () => {
      clockOf(2026, 3);
      const tenant = tenantOf(1, plain([2026, 1], 3, [600, 600, 600], 1000));
      expect((await cards([tenant]))[1].owed).toBe(1200);
    });
  });
});

// ── 3. the export ──────────────────────────────────────────────────────────────────────
describe('the export «Καταβολές»', () => {
  it('has the column «Owed from earlier years» right before January, after the deposit', async () => {
    const { header } = await exportOf([tenantOf(1, plain([2026, 9], 12))], 2027);
    expect(header.slice(1, 9)).toEqual([
      'Name',
      'Reference',
      'Properties',
      'Contract begin date',
      'Contract end date',
      'Deposit',
      EARLIER,
      'January (Payment)'
    ]);
    expect(header.slice(-2)).toEqual(['Total payments', 'Total owed']);
  });

  it('prints the header in the Greek the owner approved', async () => {
    const { header } = await exportOf([tenantOf(1, plain([2026, 9], 12))], 2027, {
      ...REALM,
      locale: 'el'
    });
    expect(header[7]).toBe('Οφειλή προηγούμενων ετών');
    expect(header.slice(-2)).toEqual(['Σύνολο καταβολών', 'Σύνολο οφειλών']);
  });

  // At width 18 the workbook showed «Οφειλή προηγούμενω…»: the word that says the amount is
  // of earlier YEARS was cut. A bold header needs about a fifth more room than its letters.
  it('the new column is wide enough for its Greek header to be read in full', async () => {
    const { header, widths } = await exportOf(
      [tenantOf(1, plain([2026, 9], 12))],
      2027,
      { ...REALM, locale: 'el' }
    );
    expect(widths[7]).toBeGreaterThanOrEqual(Math.ceil(header[7].length * 1.2));
  });

  it('the key is in all six api locale files, English «Owed from earlier years»', () => {
    for (const l of ['en', 'el', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR']) {
      const file = JSON.parse(fs.readFileSync(new URL(`../locales/${l}.json`, import.meta.url)));
      expect(typeof file[EARLIER]).toBe('string');
      expect(file[EARLIER].trim()).not.toBe('');
    }
    expect(REAL_EN[EARLIER]).toBe('Owed from earlier years');
    expect(REAL_EL[EARLIER]).toBe('Οφειλή προηγούμενων ετών');
  });

  it('a month that has not come is empty, the months that have come print what they owe', async () => {
    clockOf(2027, 4);
    const row = (await exportOf([tenantOf(1, plain([2027, 1], 12))], 2027)).rows[nameOf(1)];
    expect(owedCells(row)).toEqual([500, 500, 500, 500, ...Array(8).fill(null)]);
    expect(row['Total owed']).toBe(2000);
  });

  it('«Total owed» is the earlier-years column plus the twelve months', async () => {
    clockOf(2027, 6);
    const row = (await exportOf([tenantOf(1, plain([2026, 9], 20))], 2027)).rows[nameOf(1)];
    expect(row[EARLIER]).toBe(2000);
    expect(owedCells(row).slice(0, 6)).toEqual([500, 500, 500, 500, 500, 500]);
    expect(row['Total owed']).toBe(2000 + 6 * 500);
  });

  it("the earlier-years column does not hold the year's own months", async () => {
    clockOf(2027, 6);
    const row = (await exportOf([tenantOf(1, plain([2027, 1], 12))], 2027)).rows[nameOf(1)];
    expect(row[EARLIER] ?? null).toBeNull();
    expect(row['Total owed']).toBe(6 * 500);
  });

  it('a payment of this year settles the oldest debt first: the column shrinks', async () => {
    clockOf(2027, 2);
    // Nov 2026 … Feb 2027 owe 500 each; 800 paid on February pays Nov and part of Dec
    const tenant = tenantOf(1, plain([2026, 11], 4, [0, 0, 0, 800]));
    const row = (await exportOf([tenant], 2027)).rows[nameOf(1)];
    expect(row[EARLIER]).toBe(200);
    expect(owedCells(row).slice(0, 2)).toEqual([500, 500]);
    expect(row['Total owed']).toBe(1200);
    expect(row['Total payments']).toBe(800);
  });

  it('the payments of the year are as they were', async () => {
    clockOf(2027, 3);
    const tenant = tenantOf(1, plain([2026, 11], 5, [500, 0, 300, 0, 700]));
    const row = (await exportOf([tenant], 2027)).rows[nameOf(1)];
    expect(row['January (Payment)']).toBe(300);
    expect(row['March (Payment)']).toBe(700);
    expect(row['Total payments']).toBe(1000);
  });
});

// ── 4. hostile input ───────────────────────────────────────────────────────────────────
describe('hostile ledgers', () => {
  it('a ledger with no row up to now owes nothing on either surface', async () => {
    clockOf(2026, 12);
    const tenant = tenantOf(1, plain([2027, 3], 10));
    expect((await cards([tenant]))[1]).toEqual({ collected: 0, owed: 0, passThrough: { collected: 0, owed: 0 } });
    const row = (await exportOf([tenant], 2027)).rows[nameOf(1)];
    expect(owedCells(row)).toEqual(Array(12).fill(null));
    expect(row[EARLIER] ?? null).toBeNull();
    expect(row['Total owed']).toBe(0);
  });

  it('rows only in the future of the current year owe nothing', async () => {
    clockOf(2027, 1);
    const tenant = tenantOf(1, plain([2027, 2], 6));
    expect((await cards([tenant]))[1].owed).toBe(0);
    expect((await exportOf([tenant], 2027)).rows[nameOf(1)]['Total owed']).toBe(0);
  });

  it('a term stored as text counts on the card as the same number does', async () => {
    clockOf(2027, 1);
    const rents = plain([2026, 9], 12).map((r) => ({ ...r, term: String(r.term) }));
    expect((await cards([tenantOf(1, rents)]))[1].owed).toBe(2500);
    const row = (await exportOf([tenantOf(1, rents)], 2027)).rows[nameOf(1)];
    expect(row['Total owed']).toBe(2500);
  });

  it('a row without a term, or a term that is no number, is skipped', async () => {
    clockOf(2027, 1);
    const rents = plain([2026, 11], 3);
    rents.push({ ...rents[0], term: undefined }, { ...rents[0], term: 'abc' });
    const card = (await cards([tenantOf(1, rents)]))[1];
    expect(card.owed).toBe(1500);
  });

  it('two rows of one month add up on the card and in the export alike', async () => {
    clockOf(2027, 1);
    const rents = plain([2026, 11], 3);
    rents.push({ ...rents[1], payments: [] });
    const owed = M.owed.owedByMonth(rents, termOf(2027, 1));
    const sum = round2([...owed.values()].reduce((s, v) => s + v, 0));
    expect((await cards([tenantOf(1, rents)]))[1].owed).toBe(sum);
    const row = (await exportOf([tenantOf(1, rents)], 2027)).rows[nameOf(1)];
    expect(row['Total owed']).toBe(sum);
  });

  it('a tenant who left last year with a debt: on the card, not in the export of a year he has no row in', async () => {
    clockOf(2027, 3);
    const tenant = tenantOf(1, plain([2026, 9], 4), {
      terminationDate: new Date('2026-12-31T00:00:00Z')
    });
    expect((await cards([tenant]))[1].owed).toBe(2000);
    // the file lists the tenants with a row in the year: as before
    expect((await exportOf([tenant], 2027)).rows[nameOf(1)]).toBeUndefined();
    expect((await exportOf([tenant], 2026)).rows[nameOf(1)]['Total owed']).toBe(2000);
  });

  it('the year of the export in the future: the months are empty, the column holds the debt', async () => {
    clockOf(2027, 1);
    const tenant = tenantOf(1, plain([2026, 9], 24));
    const row = (await exportOf([tenant], 2028)).rows[nameOf(1)];
    expect(owedCells(row)).toEqual(Array(12).fill(null));
    expect(row[EARLIER]).toBe(2500);
    expect(row['Total owed']).toBe(2500);
  });

  it('a year with no tenant, far in the past or in the future, is an empty sheet', async () => {
    const tenant = tenantOf(1, plain([2026, 9], 12));
    for (const year of [1900, 1999, 2099]) {
      const { header, rows } = await exportOf([tenant], year);
      expect(header).toContain(EARLIER);
      expect(rows).toEqual({});
    }
  });

  it('a year out of range is refused, as it was', async () => {
    db.tenants = [];
    await expect(
      M.accounting.csv.settlements({ realm: REALM, params: { year: '1899' } }, makeRes())
    ).rejects.toMatchObject({ status: 422 });
  });
});

// ── 5. random ledgers ──────────────────────────────────────────────────────────────────
// mulberry32: the same 400 ledgers on every run
function rng(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Late, part, ahead, credits, leases crossing two year turns.
function randomLedger(rand, rent) {
  const startIndex = Math.floor(rand() * 30); // from 01/2025 to 06/2027
  const start = [2025 + Math.floor(startIndex / 12), (startIndex % 12) + 1];
  const months = 6 + Math.floor(rand() * 25);
  let balance = 0;
  const rows = [];
  for (let i = 0; i < months; i++) {
    const roll = rand();
    let own = rent;
    if (roll > 0.88) own = -round2(rent * (0.1 + rand() * 0.5)); // a credit
    else if (roll > 0.8) own = round2(rent + 20 + rand() * 80); // an extra charge
    const due = balance + own;
    let paid = 0;
    const kind = rand();
    if (kind < 0.25) paid = 0; // late
    else if (kind < 0.45) paid = round2(Math.max(0, due)); // clears everything
    else if (kind < 0.7) paid = round2(Math.max(0, own) * (0.2 + rand() * 0.7)); // part
    else if (kind < 0.8) paid = round2(Math.max(0, due) + rent * (1 + Math.floor(rand() * 3))); // ahead
    else paid = round2(Math.max(0, own)); // this month's bill only
    rows.push({ own, paid });
    balance = round2(due - paid);
  }
  return ledgerOf(start, rows);
}
const SEED_TENANTS = (() => {
  const rand = rng(20270115);
  return Array.from({ length: 420 }, (_, i) =>
    tenantOf(i + 1, randomLedger(rand, 300 + 50 * Math.floor(rand() * 13)))
  );
})();
// the debt «Ενοίκια» shows: the last row up to the month, grandTotal − payment
function debtOf(rents, nowTerm) {
  const last = rents.filter((r) => r.term <= nowTerm).sort((a, b) => b.term - a.term)[0];
  return last ? Math.max(0, round2(last.total.grandTotal - last.total.payment)) : 0;
}
const sameMoney = (a, b) => Math.abs(a - b) < 0.006;
// a failure that says WHICH tenant and clock month, among 420 × 48
const check = (ok, what) => {
  if (!ok) throw new Error(what);
};

describe('random ledgers, every clock month', () => {
  it.each([2025, 2026, 2027, 2028])(
    'the card, the sum of the months owed and the export agree in %i',
    async (year) => {
      for (let month = 1; month <= 12; month++) {
        clockOf(year, month);
        const now = termOf(year, month);
        const card = await cards(SEED_TENANTS);
        const { rows } = await exportOf(SEED_TENANTS, year);
        let listed = 0;
        for (let n = 1; n <= SEED_TENANTS.length; n++) {
          const tenant = SEED_TENANTS[n - 1];
          const owed = M.owed.owedByMonth(tenant.rents, now);
          const sum = round2([...owed.values()].reduce((s, v) => s + v, 0));
          const where = `tenant ${n} at ${month}/${year}`;
          // the card: the sum of what each month up to now still owes, any year
          check(sameMoney(card[n].owed, sum), `${where}: card ${card[n].owed}, months ${sum}`);
          // …which is the debt of the month's row on «Ενοίκια»
          const debt = debtOf(tenant.rents, now);
          check(sameMoney(sum, debt), `${where}: months ${sum}, the row's debt ${debt}`);
          // collected: the payments of the year
          const collected = round2(
            tenant.rents
              .filter((r) => r.year === year)
              .reduce((s, r) => s + r.total.payment, 0)
          );
          check(sameMoney(card[n].collected, collected), `${where}: collected`);
          // the export of the clock's year
          const row = rows[nameOf(n)];
          if (!tenant.rents.some((r) => r.year === year)) {
            expect(row).toBeUndefined();
            continue;
          }
          listed++;
          expect(row).toBeDefined();
          check(sameMoney(row['Total owed'], sum), `${where}: export total ${row['Total owed']}, months ${sum}`);
          const before = round2(
            [...owed].filter(([t]) => t < year * 1000000).reduce((s, [, v]) => s + v, 0)
          );
          check(sameMoney(row[EARLIER] ?? 0, before), `${where}: earlier years ${row[EARLIER]}, ${before}`);
          for (let m = 1; m <= 12; m++) {
            const cell = row[`${MONTHS[m - 1]} (Owed)`] ?? 0;
            // a month that has not come is empty
            const owes = m > month ? 0 : owed.get(termOf(year, m)) ?? 0;
            check(sameMoney(cell, owes), `${where}: month ${m} prints ${cell}, owes ${owes}`);
          }
        }
        expect(listed).toBeGreaterThan(0);
      }
    },
    120000
  );

  it('the ledgers hold what the test claims: late, part, ahead, credits, two year turns', () => {
    const rows = SEED_TENANTS.flatMap((t) => t.rents);
    expect(SEED_TENANTS.length).toBeGreaterThanOrEqual(400);
    expect(rows.some((r) => r.total.payment === 0)).toBe(true);
    expect(rows.some((r) => r.total.payment > 0 && r.total.payment < r.total.preTaxAmount)).toBe(true);
    expect(rows.some((r) => r.total.balance < 0)).toBe(true); // paid ahead
    expect(rows.some((r) => r.total.preTaxAmount < 0)).toBe(true); // a credit
    expect(
      SEED_TENANTS.filter((t) => new Set(t.rents.map((r) => r.year)).size >= 3).length
    ).toBeGreaterThan(20);
  });
});
