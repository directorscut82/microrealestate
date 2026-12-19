/* eslint-env node, jest */
/**
 * Order IYB — the rent bar of a building's card «Από 01/01/<έτος>» counts THIS year's months.
 *
 * The answer of a building gains ONE object, `tenantRentThisYear` (a sibling of `tenantRentYTD`,
 * which keeps exactly its shape), and loses nothing:
 *   year          the organisation's current year
 *   settled       rows of this year that have come: Σ (own bill − κοινόχρηστα billed) − Σ income still left
 *   left          rows of this year that have come: Σ what is left of every line but the building's
 *   passThrough   { settled, left }: the same two for the building lines (κοινόχρηστα, repair shares)
 *   earlierYears  rows of EARLIER years: Σ what is left of every line
 * «Left» is what is unpaid today once every payment of the ledger has paid the oldest unpaid bill
 * first (incomeparts.ts), whenever the payment was recorded. `collected` / `owed` / `passThrough`
 * keep their meaning: `left + passThrough.left + earlierYears` is the same money as
 * `tenantRentYTD.owed + tenantRentYTD.passThrough.owed` (must-hold 1).
 *
 * Driven through the real `all()` of the building manager, the collections mocked as
 * yearTurnCardAndExport.test.js does; every test fixes its own clock. The ledgers are stored as the
 * engine writes them: each month carries in what the month before left (`balance`), `grandTotal` is
 * the month's own bill plus that carry, `payment` is the money recorded on it.
 */
import { jest } from '@jest/globals';
import i18n from 'i18n';
import moment from 'moment';
import { incomeParts } from '../managers/incomeparts.js';
import { owedByMonth } from '../managers/owedbymonth.js';

const termOf = (y, m) => y * 1000000 + m * 10000 + 100;
const two = (n) => String(n).padStart(2, '0');
const round2 = (n) => Math.round(n * 100) / 100;
const inCents = (n) => Math.round(n * 100);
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
// the middle of a day, noon in Athens whatever the zone of the machine
const at = (day) => setClock(`${day}T10:00:00Z`);

// ── the ledgers ────────────────────────────────────────────────────────────────────────
// One entry per month: { y, m, rent, charges (expenses charged with the rent), building: [κοινόχρηστα
// lines], repairs: [repair shares], pays: [{ amount, allocation? }] }. Each row carries in what the month before left.
function ledgerOf(months) {
  let balance = 0;
  return months.map(
    ({ y = 2026, m, rent = 300, charges = 0, building = [], repairs = [], pays = [] }) => {
      const payments = pays.map((p) => ({
        date: `15/${two(m)}/${y}`,
        type: 'transfer',
        ...p
      }));
      const paid = round2(payments.reduce((s, p) => s + p.amount, 0));
      const bill = round2(
        rent +
          charges +
          building.reduce((s, a) => s + a, 0) +
          repairs.reduce((s, a) => s + a, 0)
      );
      const row = {
        term: termOf(y, m),
        preTaxAmounts: [{ amount: rent }],
        charges: charges ? [{ amount: charges }] : [],
        buildingCharges: [
          ...building.map((amount, i) => ({
            amount,
            type: i % 2 ? 'cleaning' : 'insurance',
            description: `ΔΟΚΙΜΗ ${i}`
          })),
          ...repairs.map((amount) => ({
            amount,
            type: 'repair',
            description: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ'
          }))
        ],
        vats: [],
        debts: [],
        payments,
        total: {
          preTaxAmount: rent,
          grandTotal: round2(bill + balance),
          balance,
          vat: 0,
          payment: paid
        }
      };
      balance = round2(bill + balance - paid);
      return row;
    }
  );
}
const months = (y, from, to, extra = {}) =>
  Array.from({ length: to - from + 1 }, (_, i) => ({ y, m: from + i, ...extra }));

const id = (prefix, n) => `${prefix.repeat(20)}${n.toString(16).padStart(4, '0')}`;
function tenantOf(n, rents, properties = [n]) {
  return {
    _id: id('a', n),
    realmId: REALM._id,
    name: `ΔΟΚΙΜΗ ΑΛΦΑ ${n}`,
    properties: properties.map((p) => ({
      propertyId: id('b', p),
      property: { _id: id('b', p), name: `ΟΔΟΣ ΑΛΦΑ ${p}`, type: 'apartment' },
      rent: 300,
      expenses: []
    })),
    rents
  };
}
// a building whose units are the properties of those numbers
const buildingOf = (k, props) => ({
  _id: id('c', k),
  realmId: REALM._id,
  name: `ΚΤΙΡΙΟ ${k}`,
  expenses: [],
  repairs: [],
  units: props.map((p) => ({
    _id: id('d', p),
    propertyId: id('b', p),
    isManaged: true,
    owners: [{ name: `ΙΔΙΟΚΤΗΤΗΣ ${p}`, percentage: 100 }]
  }))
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
// What MongoDB does with the inclusion projection a query declares: of each document only the named
// paths survive (and `_id`), through arrays. The mock of `Tenant.find` projects its rows with the
// projection the manager PASSES, so a field the manager forgets to ask for is missing here as it is
// in the database (order IYB, amendment 1: `rents.preTaxAmounts` was).
function project(doc, projection) {
  const tree = {};
  for (const [path, on] of Object.entries(projection || {})) {
    if (!on) continue;
    let node = tree;
    const parts = path.split('.');
    parts.forEach((part, i) => {
      if (i === parts.length - 1) node[part] = true;
      else node = typeof node[part] === 'object' ? node[part] : (node[part] = {});
    });
  }
  const pick = (value, node) => {
    if (node === true) return value;
    if (Array.isArray(value)) return value.map((v) => pick(v, node));
    if (value === null || typeof value !== 'object') return value;
    const out = {};
    for (const [key, sub] of Object.entries(node)) if (key in value) out[key] = pick(value[key], sub);
    return out;
  };
  const out = pick(doc, tree);
  if ('_id' in doc) out._id = doc._id;
  return out;
}
// The pipeline of the dashboard's year chart (dashboardmanager `all`): each tenant with `rents`
// filtered to this year and the year before, and `ledger`, the `$map` of the WHOLE ledger the pipeline
// declares, evaluated here row by row: `'$$r.a.b'` is a path of the row, an object is built field by
// field. A field the `$map` does not carry is missing from the tenants it answers, as in the database.
function chartTenants(pipeline) {
  const project = pipeline.find((s) => s.$project?.ledger)?.$project;
  if (!project) return [];
  const years = project.rents.$filter.cond.$in[1];
  const read = (expr, row) => {
    if (typeof expr === 'string' && expr.startsWith('$$r.'))
      return expr.slice(4).split('.').reduce((v, k) => v?.[k], row);
    if (expr && typeof expr === 'object' && !Array.isArray(expr))
      return Object.fromEntries(Object.entries(expr).map(([k, v]) => [k, read(v, row)]));
    return expr;
  };
  return db.tenants.map((t) => ({
    _id: t._id,
    name: t.name,
    properties: t.properties,
    rents: t.rents.filter((r) => years.includes(String(r.term).slice(0, 4))),
    ledger: t.rents.map((r) => read(project.ledger.$map.in, r))
  }));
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
        aggregate: async (pipeline) => chartTenants(pipeline),
        find: (_filter, projection) =>
          query(projection ? db.tenants.map((t) => project(t, projection)) : db.tenants),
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
  M.building = await import('../managers/buildingmanager.js');
  M.dashboard = await import('../managers/dashboardmanager.js');
});

beforeEach(() => {
  at('2026-12-19');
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

/** The answer of every building, by its number. */
async function cardsOf(tenants, buildings) {
  db.tenants = tenants;
  db.buildings = buildings;
  const res = makeRes();
  await M.building.all({ realm: REALM, params: {} }, res);
  const out = {};
  for (const b of res.json.mock.calls[0][0]) out[Number(b.name.split(' ').pop())] = b;
  return out;
}
/** One tenant in a building of his own: the answer for that one building. */
async function cardOf(rents) {
  return (await cardsOf([tenantOf(1, rents)], [buildingOf(1, [1])]))[1];
}
// the fields the tile and the exports read, as `nas` gives them
const oldFields = (b) => b.tenantRentYTD;
const yearOf = (b) => b.tenantRentThisYear;
const thisYear = (year, settled, left, ptSettled, ptLeft, earlierYears) => ({
  year,
  settled,
  left,
  passThrough: { settled: ptSettled, left: ptLeft },
  earlierYears
});

// ── 1. the order's worked cases ────────────────────────────────────────────────────────
// Rent 200 and κοινόχρηστα 80: February to July paid on their own month (6 × 200 = 1.200), unpaid
// since August; the κοινόχρηστα are billed from August on. A building of one tenant, as the real one.
const unpaidSinceAugust = () =>
  ledgerOf([
    ...months(2026, 2, 7, { rent: 200, pays: [{ amount: 200 }] }),
    ...months(2026, 8, 12, { rent: 200, building: [80] }),
    { y: 2027, m: 1, rent: 200, building: [80] }
  ]);

describe('the card reads this year’s months, and what is owed from earlier years apart', () => {
  it('19/12/2026: the year holds all of what is unpaid, so the card reads as it always did (must-hold 2)', async () => {
    at('2026-12-19');
    const card = await cardOf(unpaidSinceAugust());
    expect(oldFields(card)).toEqual({
      collected: 1200,
      owed: 1000,
      passThrough: { collected: 0, owed: 400 }
    });
    // 1.200 / 2.200, «Ανεξόφλητο έως σήμερα: 1.000», «Κοινόχρηστα ενοικιαστών 0 / 400», no earlier years
    expect(yearOf(card)).toEqual(thisYear(2026, 1200, 1000, 0, 400, 0));
  });

  it('15/01/2027: only January is this year’s, 1.400 of 2026 is a line of its own (must-hold 3)', async () => {
    at('2027-01-15');
    const card = await cardOf(unpaidSinceAugust());
    expect(oldFields(card)).toEqual({
      collected: 0,
      owed: 1200,
      passThrough: { collected: 0, owed: 480 }
    });
    // 0 / 200, «Ανεξόφλητο έως σήμερα: 200», grey line 0 / 80, «Οφειλή προηγούμενων ετών: 1.400»
    expect(yearOf(card)).toEqual(thisYear(2027, 0, 200, 0, 80, 1400));
  });

  it('a late payment across the year turn: December unpaid, January billed, 300 recorded on January (must-hold 4)', async () => {
    at('2027-01-15');
    const before = ledgerOf([{ y: 2026, m: 12 }, { y: 2027, m: 1 }]);
    // before the payment: January's 300 of this year, December's 300 of the year before
    expect(yearOf(await cardOf(before))).toEqual(thisYear(2027, 0, 300, 0, 0, 300));
    const paid = ledgerOf([
      { y: 2026, m: 12 },
      { y: 2027, m: 1, pays: [{ amount: 300 }] }
    ]);
    const card = await cardOf(paid);
    // the 300 recorded on January paid December, the oldest month: nothing of 2026 is owed any more
    expect(yearOf(card)).toEqual(thisYear(2027, 0, 300, 0, 0, 0));
    // …while the money recorded on the year is what it always was
    expect(oldFields(card)).toEqual({
      collected: 300,
      owed: 300,
      passThrough: { collected: 0, owed: 0 }
    });
  });

  it('a building whose only debt is from an earlier year: a bar of zero and the line (must-hold 5)', async () => {
    at('2027-01-15');
    // lease ended 31/12: October to December unpaid, κοινόχρηστα 50 on each
    const card = await cardOf(ledgerOf(months(2026, 10, 12, { building: [50] })));
    expect(yearOf(card)).toEqual(thisYear(2027, 0, 0, 0, 0, 1050));
    expect(oldFields(card)).toEqual({
      collected: 0,
      owed: 900,
      passThrough: { collected: 0, owed: 150 }
    });
  });

  it('the same lease read at the end of its last year: all of it is this year’s', async () => {
    at('2026-12-19');
    const card = await cardOf(ledgerOf(months(2026, 10, 12, { building: [50] })));
    expect(yearOf(card)).toEqual(thisYear(2026, 0, 900, 0, 150, 0));
  });
});

describe('the parts of a month', () => {
  it('an overpayment pays the months after it: January is paid by December’s money, and the bar shows it', async () => {
    at('2027-01-15');
    const card = await cardOf(
      ledgerOf([
        { y: 2026, m: 12, pays: [{ amount: 900 }] },
        { y: 2027, m: 1 },
        { y: 2027, m: 2 }
      ])
    );
    // January (come) 300 of 300; February has not come: not in the bar
    expect(yearOf(card)).toEqual(thisYear(2027, 300, 0, 0, 0, 0));
    // the money recorded on the year is none, the old bar had nothing to show
    expect(oldFields(card)).toEqual({
      collected: 0,
      owed: 0,
      passThrough: { collected: 0, owed: 0 }
    });
  });

  it('an overpayment with no month after it pays nothing more: the bar is the month’s rent', async () => {
    at('2026-12-19');
    const card = await cardOf(ledgerOf([{ y: 2026, m: 12, pays: [{ amount: 1000 }] }]));
    expect(yearOf(card)).toEqual(thisYear(2026, 300, 0, 0, 0, 0));
  });

  it('κοινόχρηστα and a repair share are not rent: 300 recorded on November pays November’s rent, the 200 of building lines stay owed', async () => {
    at('2026-12-19');
    const card = await cardOf(
      ledgerOf([
        { m: 11, building: [60], repairs: [40], pays: [{ amount: 300 }] },
        { m: 12, building: [60], repairs: [40] }
      ])
    );
    // rent: November paid, December not; building lines (2 × 100): none paid
    expect(yearOf(card)).toEqual(thisYear(2026, 300, 300, 0, 200, 0));
    expect(oldFields(card)).toEqual({
      collected: 300,
      owed: 300,
      passThrough: { collected: 0, owed: 200 }
    });
  });

  it('money that names the building line is the grey line’s: 60 on the insurance, none of it rent', async () => {
    at('2026-12-19');
    const card = await cardOf(
      ledgerOf([
        {
          m: 12,
          building: [60],
          pays: [
            {
              amount: 60,
              allocation: [{ category: 'buildingCharge', lineKey: 'building:0', amount: 60 }]
            }
          ]
        }
      ])
    );
    expect(yearOf(card)).toEqual(thisYear(2026, 0, 300, 60, 0, 0));
    expect(oldFields(card)).toEqual({
      collected: 0,
      owed: 300,
      passThrough: { collected: 60, owed: 0 }
    });
  });

  it('a part payment: 100 of November’s 300 is paid, December is not', async () => {
    at('2026-12-19');
    const card = await cardOf(
      ledgerOf([{ m: 11, pays: [{ amount: 100 }] }, { m: 12 }])
    );
    expect(yearOf(card)).toEqual(thisYear(2026, 100, 500, 0, 0, 0));
  });

  it('a month that has not come is on no figure, paid or not', async () => {
    at('2026-12-19');
    const card = await cardOf(
      ledgerOf([{ m: 12 }, { y: 2027, m: 1, pays: [{ amount: 300 }] }])
    );
    // the 300 recorded on January 2027 is money of a month that has not come: it pays nothing yet
    expect(yearOf(card)).toEqual(thisYear(2026, 0, 300, 0, 0, 0));
  });

  it('a lease that began this year owes nothing of earlier years, and a payment on time is settled', async () => {
    at('2026-12-19');
    const card = await cardOf(
      ledgerOf([
        ...months(2026, 5, 11, { pays: [{ amount: 300 }] }),
        { m: 12 }
      ])
    );
    expect(yearOf(card)).toEqual(thisYear(2026, 2100, 300, 0, 0, 0));
    // …and it is what the card reads without the new object: recorded money against what is owed
    expect(oldFields(card)).toEqual({
      collected: 2100,
      owed: 300,
      passThrough: { collected: 0, owed: 0 }
    });
  });
});

// The payment window stores what the landlord chose as `{ category, lineKey, amount }`: the rent line
// of a month is `preTax:0`. The page must read the ledger as the dashboard does (amendment 1): the
// tenant query of the building page loaded the rows WITHOUT their rent lines, so such a payment
// matched nothing and was counted against the OLDEST bill.
const RENT_LINE = (amount) => [{ category: 'rent', lineKey: 'preTax:0', amount }];

describe('a payment that names a rent line pays that line, on the building page as on the dashboard', () => {
  it('December unpaid, 100 recorded on January and named to January’s rent: the bar shows the 100, December stays owed', async () => {
    at('2027-01-15');
    const card = await cardOf(
      ledgerOf([
        { y: 2026, m: 12 },
        { y: 2027, m: 1, pays: [{ amount: 100, allocation: RENT_LINE(100) }] }
      ])
    );
    expect(yearOf(card)).toEqual(thisYear(2027, 100, 200, 0, 0, 300));
    expect(oldFields(card)).toEqual({
      collected: 100,
      owed: 500,
      passThrough: { collected: 0, owed: 0 }
    });
  });

  it('the same 100 without a name pays the oldest month: December, as before', async () => {
    at('2027-01-15');
    const card = await cardOf(
      ledgerOf([
        { y: 2026, m: 12 },
        { y: 2027, m: 1, pays: [{ amount: 100 }] }
      ])
    );
    expect(yearOf(card)).toEqual(thisYear(2027, 0, 300, 0, 0, 200));
  });

  it('with κοινόχρηστα: December 300 + 60 with 280 named to the rent, then January 100 named to the rent', async () => {
    at('2027-01-15');
    const card = await cardOf(
      ledgerOf([
        { y: 2026, m: 12, building: [60], pays: [{ amount: 280, allocation: RENT_LINE(280) }] },
        { y: 2027, m: 1, building: [60], pays: [{ amount: 100, allocation: RENT_LINE(100) }] }
      ])
    );
    // January's 100 is on January's rent (100 of 300), not on December's building line (60) and rent (20).
    // Before the amendment the page read it on those two: the tile said collected 40 / owed 280 /
    // κοινόχρηστα 60 received, the bar 20 / 300, and the debt of earlier years 0.
    expect(yearOf(card)).toEqual(thisYear(2027, 100, 200, 0, 60, 80));
    expect(oldFields(card)).toEqual({
      collected: 100,
      owed: 220,
      passThrough: { collected: 0, owed: 120 }
    });
  });

  it('named to the rent AND to the κοινόχρηστα in one payment', async () => {
    at('2027-01-15');
    const card = await cardOf(
      ledgerOf([
        { y: 2026, m: 12, building: [60] },
        {
          y: 2027,
          m: 1,
          building: [60],
          pays: [
            {
              amount: 130,
              allocation: [
                ...RENT_LINE(100),
                { category: 'buildingCharge', lineKey: 'building:0', amount: 30 }
              ]
            }
          ]
        }
      ])
    );
    expect(yearOf(card)).toEqual(thisYear(2027, 100, 200, 30, 30, 360));
    expect(oldFields(card)).toEqual({
      collected: 100,
      owed: 500,
      passThrough: { collected: 30, owed: 90 }
    });
  });

  it('named to the expenses charged with the rent (a line of its own, `charges:0`)', async () => {
    at('2027-01-15');
    const card = await cardOf(
      ledgerOf([
        { y: 2026, m: 12, charges: 20 },
        {
          y: 2027,
          m: 1,
          charges: 20,
          pays: [{ amount: 20, allocation: [{ category: 'propertyCharge', lineKey: 'charges:0', amount: 20 }] }]
        }
      ])
    );
    expect(yearOf(card)).toEqual(thisYear(2027, 20, 300, 0, 0, 320));
  });
});

// The dashboard's year chart reads the same ledger: its `ledger` pipeline carried everything but the
// rent lines, so it counted such a payment against the oldest bill as well (amendment 1).
describe('the year chart of the dashboard reads a payment that names a rent line as the building page does', () => {
  async function januaryRowOf(rents) {
    const tenant = tenantOf(1, rents);
    db.tenants = [tenant];
    db.buildings = [buildingOf(1, [1])];
    const res = makeRes();
    await M.dashboard.all({ realm: REALM }, res);
    const january = res.json.mock.calls[0][0].revenues.find((m) => m.month === '012027');
    return { month: january, row: january.tenants.find((t) => t.name === tenant.name) };
  }

  it('December unpaid, 100 recorded on January and named to January’s rent: January’s row says 100 of 300, as the page', async () => {
    at('2027-01-15');
    const rents = ledgerOf([
      { y: 2026, m: 12 },
      { y: 2027, m: 1, pays: [{ amount: 100, allocation: RENT_LINE(100) }] }
    ]);
    const { month, row } = await januaryRowOf(rents);
    expect([row.incomeBilled, row.incomeSettled]).toEqual([300, 100]);
    expect([month.incomeBilled, month.incomeSettled, month.incomeLeft]).toEqual([300, 100, 200]);
    // the building page says the same 100 on the same month
    expect(yearOf(await cardOf(rents)).settled).toBe(row.incomeSettled);
  });

  it('the same 100 with no name pays December, the oldest: January’s row says 0 of 300', async () => {
    at('2027-01-15');
    const { row } = await januaryRowOf(
      ledgerOf([{ y: 2026, m: 12 }, { y: 2027, m: 1, pays: [{ amount: 100 }] }])
    );
    expect([row.incomeBilled, row.incomeSettled]).toEqual([300, 0]);
  });

  it('with κοινόχρηστα and the 280 of December named to the rent: the chart and the page agree on January', async () => {
    at('2027-01-15');
    const rents = ledgerOf([
      { y: 2026, m: 12, building: [60], pays: [{ amount: 280, allocation: RENT_LINE(280) }] },
      { y: 2027, m: 1, building: [60], pays: [{ amount: 100, allocation: RENT_LINE(100) }] }
    ]);
    const { row } = await januaryRowOf(rents);
    expect([row.incomeBilled, row.incomeSettled]).toEqual([300, 100]);
    expect(yearOf(await cardOf(rents)).settled).toBe(100);
  });
});

describe('the year is the organisation’s, and the buildings are told apart', () => {
  it('at 00:30 on 01/01/2027 in Athens the api (UTC) is still on 31/12/2026: the card is of 2027', async () => {
    setClock('2026-12-31T22:30:00Z');
    const card = await cardOf(ledgerOf([{ y: 2026, m: 12 }, { y: 2027, m: 1 }]));
    expect(yearOf(card)).toEqual(thisYear(2027, 0, 300, 0, 0, 300));
  });

  it('two tenants in one building: the figures add up; a tenant of another building is not in it', async () => {
    at('2027-01-15');
    const a = tenantOf(1, unpaidSinceAugust());
    const b = tenantOf(
      2,
      ledgerOf([
        { y: 2026, m: 11, rent: 500, pays: [{ amount: 500 }] },
        { y: 2026, m: 12, rent: 500 },
        { y: 2027, m: 1, rent: 500, pays: [{ amount: 200 }] }
      ])
    );
    const c = tenantOf(3, ledgerOf([{ y: 2027, m: 1, rent: 700 }]));
    const cards = await cardsOf([a, b, c], [buildingOf(1, [1, 2]), buildingOf(2, [3])]);
    // b: December (500) is paid by the 200 recorded on January; January (500): 0 of 500 is paid
    // by now; 300 of December is owed from 2026
    expect(yearOf(cards[1])).toEqual(thisYear(2027, 0, 200 + 500, 0, 80, 1400 + 300));
    expect(yearOf(cards[2])).toEqual(thisYear(2027, 0, 700, 0, 0, 0));
    expect(oldFields(cards[1])).toEqual({
      collected: 200,
      owed: 1200 + 800,
      passThrough: { collected: 0, owed: 480 }
    });
  });

  it('a tenant with two properties in two buildings counts in the first one only, as the tile always did', async () => {
    at('2027-01-15');
    const t = tenantOf(1, ledgerOf([{ y: 2026, m: 12 }, { y: 2027, m: 1 }]), [1, 2]);
    const cards = await cardsOf([t], [buildingOf(1, [1]), buildingOf(2, [2])]);
    expect(yearOf(cards[1])).toEqual(thisYear(2027, 0, 300, 0, 0, 300));
    expect(yearOf(cards[2])).toEqual(thisYear(2027, 0, 0, 0, 0, 0));
  });

  it('a building with no tenant: the object is there, all zero, in the organisation’s year; the tile as it was', async () => {
    at('2027-01-15');
    const cards = await cardsOf([], [buildingOf(1, [1])]);
    expect(yearOf(cards[1])).toEqual(thisYear(2027, 0, 0, 0, 0, 0));
    expect(oldFields(cards[1])).toEqual({
      collected: 0,
      owed: 0,
      passThrough: { collected: 0, owed: 0 }
    });
  });

  it('a tenant with no ledger yet adds nothing', async () => {
    at('2027-01-15');
    const card = await cardOf([]);
    expect(yearOf(card)).toEqual(thisYear(2027, 0, 0, 0, 0, 0));
  });
});

describe('what the answer had stays what it was', () => {
  // The numbers `nas` gives for these three ledgers, before the change.
  it.each([
    [
      'unpaid since August, 19/12/2026',
      '2026-12-19',
      unpaidSinceAugust,
      { collected: 1200, owed: 1000, passThrough: { collected: 0, owed: 400 } }
    ],
    [
      'the late payment, 15/01/2027',
      '2027-01-15',
      () => ledgerOf([{ y: 2026, m: 12 }, { y: 2027, m: 1, pays: [{ amount: 300 }] }]),
      { collected: 300, owed: 300, passThrough: { collected: 0, owed: 0 } }
    ],
    [
      'rent and κοινόχρηστα, a part payment, 19/12/2026',
      '2026-12-19',
      () =>
        ledgerOf([
          { m: 10, building: [60], pays: [{ amount: 400 }] },
          { m: 11, building: [60], pays: [{ amount: 100 }] },
          { m: 12, building: [60] }
        ]),
      { collected: 440, owed: 460, passThrough: { collected: 60, owed: 120 } }
    ]
  ])('%s', async (_name, day, rents, expected) => {
    at(day);
    const card = await cardOf(rents());
    expect(oldFields(card)).toEqual(expected);
    // `tenantRentYTD` keeps exactly its three fields; the new figures are a sibling of it
    expect(Object.keys(card.tenantRentYTD).sort()).toEqual(['collected', 'owed', 'passThrough']);
    expect(Object.keys(card.tenantRentYTD.passThrough).sort()).toEqual(['collected', 'owed']);
    expect(Object.keys(card.tenantRentThisYear).sort()).toEqual([
      'earlierYears',
      'left',
      'passThrough',
      'settled',
      'year'
    ]);
  });
});

// ── 2. random ledgers ──────────────────────────────────────────────────────────────────
// 500 buildings of 1–3 tenants, each ledger of 6–30 months across a year turn, at two clocks.
//   · must-hold 1: left + passThrough.left + earlierYears = owed + passThrough.owed
//   · every figure is zero or more
//   · settled + left = Σ (own bill − κοινόχρηστα billed) of this year's rows that have come
//   · passThrough.settled + passThrough.left = Σ κοινόχρηστα billed of those rows
//   · earlierYears = what the rows of the years before leave, of every kind of line
function rng(seed) {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const BEFORE = (amount) => [{ category: 'previousBalance', amount }];
const NAMING_BUILDING = (amount) => [{ category: 'buildingCharge', lineKey: 'building:0', amount }];
// the lines a bill of the random ledgers holds: the rent `preTax:0`, the expenses charged with it
// `charges:0`, the κοινόχρηστα `building:<position>` (the repair shares after them)
const NAMING_RENT = (amount) => [{ category: 'rent', lineKey: 'preTax:0', amount }];
const NAMING_CHARGES = (amount) => [{ category: 'propertyCharge', lineKey: 'charges:0', amount }];

// One ledger of 6–30 months with a year turn inside it: part, lump, late and over-payments, the
// window's «Πριν» entry, payments that name a line.
function randomLedger(rand) {
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const n = int(6, 30);
  const january = int(1, n - 1); // index of the first January 2026 month… counted back from it
  const list = [];
  let rent = int(200, 900);
  let balance = 0;
  const mayName = rand() < 0.5;
  for (let i = 0; i < n; i++) {
    const at = i - january; // months since January 2026
    const y = 2026 + Math.floor(at / 12);
    const m = (((at % 12) + 12) % 12) + 1;
    if (rand() < 0.15) rent = int(200, 900);
    const r = rand();
    const building = r < 0.25 ? [] : r < 0.7 ? [int(1, 90)] : [int(1, 45), int(1, 45)];
    const repairs = rand() < 0.1 ? [int(5, 60)] : [];
    const charges = rand() < 0.15 ? int(5, 40) : 0;
    const bill =
      rent + charges + building.reduce((s, a) => s + a, 0) + repairs.reduce((s, a) => s + a, 0);
    const owing = Math.max(0, round2(bill + balance));
    const pays = [];
    const kinds = rand() < 0.2 ? 2 : 1;
    for (let k = 0; k < kinds; k++) {
      const p = rand();
      if (p < 0.28) continue; // none
      if (p < 0.4) {
        if (owing > 0) pays.push({ amount: owing }); // exact
      } else if (p < 0.55) {
        pays.push({ amount: Math.max(1, round2(owing * (0.1 + 0.8 * rand()))) }); // part
      } else if (p < 0.65) {
        pays.push({ amount: round2(owing + Math.max(0, bill) * int(1, 3)) }); // lump: several months
      } else if (p < 0.73) {
        pays.push({ amount: round2(owing + int(1, 500)) }); // overpayment
      } else if (p < 0.85) {
        const owedBefore = Math.max(0, balance);
        if (owedBefore > 0 && rand() < 0.5) {
          const amount = Math.max(1, Math.round(owedBefore * rand()));
          pays.push({ amount, allocation: BEFORE(amount) });
        } else if (mayName) {
          const amount = int(20, Math.max(21, Math.round(bill + 200)));
          const before = Math.min(amount, owedBefore);
          pays.push({
            amount,
            allocation: [
              ...(before > 0 ? BEFORE(before) : []),
              ...(amount - before > 0
                ? rand() < 0.5
                  ? [{ category: 'rent', amount: amount - before }]
                  : NAMING_RENT(amount - before)
                : [])
            ]
          });
        } else {
          pays.push({ amount: int(20, Math.max(21, Math.round(bill + 200))) });
        }
      } else if (p < 0.93 && building.length && mayName) {
        const amount = int(1, building[0]);
        pays.push({ amount, allocation: NAMING_BUILDING(amount) });
      } else if (mayName) {
        // a payment that names the rent line, the expenses charged with it, or the rent AND a building line
        const how = rand();
        if (how < 0.35) {
          const amount = int(1, rent);
          pays.push({ amount, allocation: NAMING_RENT(amount) });
        } else if (how < 0.55) {
          const amount = int(1, rent);
          pays.push({ amount, allocation: [{ category: 'rent', amount }] });
        } else if (how < 0.7 && charges) {
          const amount = int(1, charges);
          pays.push({ amount, allocation: NAMING_CHARGES(amount) });
        } else if (building.length) {
          const toRent = int(1, rent);
          const toBuilding = int(1, building[0]);
          pays.push({
            amount: toRent + toBuilding,
            allocation: [...NAMING_RENT(toRent), ...NAMING_BUILDING(toBuilding)]
          });
        } else {
          const amount = int(1, rent);
          pays.push({ amount, allocation: NAMING_RENT(amount) });
        }
      } else {
        pays.push({ amount: int(1, rent) });
      }
    }
    const paid = round2(pays.reduce((s, x) => s + x.amount, 0));
    list.push({ y, m, rent, charges, building, repairs, pays });
    balance = round2(bill + balance - paid);
  }
  return ledgerOf(list);
}

describe('random ledgers: the figures add up, at any clock', () => {
  const BUILDINGS = 500;

  it(`${BUILDINGS} buildings × 2 clocks: must-hold 1, nothing below zero, the parts add up to the year’s rows`, async () => {
    const bad = [];
    const seen = { earlier: 0, settled: 0, left: 0, ptSettled: 0, ptLeft: 0, namedRent: 0, namedBuilding: 0, namedBoth: 0, namedNone: 0 };
    for (let seed = 1; seed <= BUILDINGS; seed++) {
      const rand = rng(seed);
      const count = 1 + Math.floor(rand() * 3);
      const tenants = Array.from({ length: count }, (_, i) => tenantOf(i + 1, randomLedger(rand)));
      for (const t of tenants) {
        const names = t.rents.flatMap((r) => r.payments.flatMap((p) => p.allocation || []));
        const rent = names.some((a) => a.lineKey === 'preTax:0');
        const building = names.some((a) => /^building:/.test(a.lineKey || ''));
        if (rent && building) seen.namedBoth++;
        else if (rent) seen.namedRent++;
        else if (building) seen.namedBuilding++;
        else seen.namedNone++;
      }
      const first = tenants[0].rents;
      // two clocks: after every month of the first ledger, and in the middle of it
      const middle = first[Math.floor(rand() * first.length)];
      for (const nowTerm of [first[first.length - 1].term, middle.term]) {
        const now = moment.utc(String(nowTerm), 'YYYYMMDDHH').add(10, 'days');
        setClock(now.toISOString());
        const year = now.year();
        const answer = (await cardsOf(tenants, [buildingOf(1, tenants.map((_, i) => i + 1))]))[1];
        // the dashboard's year chart over the same ledgers: the months of the year that have come
        const chartRes = makeRes();
        await M.dashboard.all({ realm: REALM }, chartRes);
        const chart = chartRes.json.mock.calls[0][0].revenues.filter(
          (m) => Number(`${m.month.slice(2)}${m.month.slice(0, 2)}0100`) <= nowTerm
        );
        const card = answer.tenantRentYTD;
        const y = answer.tenantRentThisYear;
        const where = [seed, nowTerm];
        // The same rows, read again from the WHOLE stored ledgers (not the projection the query loads):
        // «the page reads the ledger as the dashboard does» (must-hold 9). `own` is worked from the
        // stored totals alone, apart from incomeParts.
        let own = 0;
        const ref = { settled: 0, left: 0, ptSettled: 0, ptLeft: 0, earlier: 0, collected: 0, ptCollected: 0, ptOwed: 0, debt: 0 };
        for (const t of tenants) {
          const parts = incomeParts(t.rents, nowTerm);
          t.rents.forEach((rent, i) => {
            const p = parts[i];
            const thisYearsRow = Math.floor(rent.term / 1000000) === year;
            if (thisYearsRow) {
              ref.collected += inCents(rent.total.payment);
              ref.ptCollected += inCents(p.cashPassThrough);
            }
            ref.ptOwed += inCents(p.owedPassThrough);
            if (rent.term > nowTerm) return;
            const left = Object.entries(p.left);
            const anyLeft = left.reduce((sum, [, v]) => sum + inCents(v), 0);
            const incomeLeft = left
              .filter(([kind]) => kind !== 'buildingCharge' && kind !== 'repair')
              .reduce((sum, [, v]) => sum + inCents(v), 0);
            if (thisYearsRow) {
              own += Math.max(0, inCents(rent.total.grandTotal) - inCents(rent.total.balance));
              ref.settled += inCents(p.bill) - inCents(p.billedPassThrough) - incomeLeft;
              ref.left += incomeLeft;
              ref.ptSettled += inCents(p.billedPassThrough) - inCents(p.leftPassThrough);
              ref.ptLeft += inCents(p.leftPassThrough);
            } else {
              ref.earlier += anyLeft;
            }
          });
          for (const left of owedByMonth(t.rents, nowTerm).values()) ref.debt += inCents(left);
        }
        const figures = [y.settled, y.left, y.passThrough.settled, y.passThrough.left, y.earlierYears];
        if (y.year !== year) bad.push([...where, 'year', y.year, year]);
        if (figures.some((v) => !Number.isFinite(v) || inCents(v) < 0)) bad.push([...where, 'below zero', figures]);
        // the five figures of the object, from the whole ledger
        for (const [name, got, want] of [
          ['settled', y.settled, ref.settled],
          ['left', y.left, ref.left],
          ['passThrough.settled', y.passThrough.settled, ref.ptSettled],
          ['passThrough.left', y.passThrough.left, ref.ptLeft],
          ['earlierYears', y.earlierYears, ref.earlier]
        ])
          if (inCents(got) !== want) bad.push([...where, `${name} ≠ the whole ledger's`, inCents(got), want]);
        // the figures the tile always had, from the whole ledger: only a payment that names a line
        // the page could not match may ever have moved them
        for (const [name, got, want] of [
          ['collected', card.collected, ref.collected - ref.ptCollected],
          ['passThrough.collected', card.passThrough.collected, ref.ptCollected],
          ['owed', card.owed, ref.debt - ref.ptOwed],
          ['passThrough.owed', card.passThrough.owed, ref.ptOwed]
        ])
          if (inCents(got) !== want) bad.push([...where, `tile ${name} ≠ the whole ledger's`, inCents(got), want]);
        // the page and the chart read the ledger alike: the months that have come, summed
        const chartSettled = chart.reduce((sum, m) => sum + inCents(m.incomeSettled), 0);
        const chartLeft = chart.reduce((sum, m) => sum + inCents(m.incomeLeft), 0);
        if (chartSettled !== inCents(y.settled)) bad.push([...where, 'chart settled ≠ page', chartSettled, inCents(y.settled)]);
        if (chartLeft !== inCents(y.left)) bad.push([...where, 'chart left ≠ page', chartLeft, inCents(y.left)]);
        // the object is worked from the stored totals too (apart from incomeParts)
        if (inCents(y.settled) + inCents(y.left) + ref.ptSettled + ref.ptLeft !== own)
          bad.push([...where, 'settled + left + κοινόχρηστα ≠ Σ own', own]);
        const whole = inCents(y.left) + inCents(y.passThrough.left) + inCents(y.earlierYears);
        if (whole !== inCents(card.owed) + inCents(card.passThrough.owed))
          bad.push([...where, 'must-hold 1', whole, inCents(card.owed) + inCents(card.passThrough.owed)]);
        if (whole !== ref.debt) bad.push([...where, 'whole ≠ Σ owedByMonth', whole, ref.debt]);
        if (y.earlierYears > 0) seen.earlier++;
        if (y.settled > 0) seen.settled++;
        if (y.left > 0) seen.left++;
        if (y.passThrough.settled > 0) seen.ptSettled++;
        if (y.passThrough.left > 0) seen.ptLeft++;
      }
    }
    expect(bad.slice(0, 8)).toEqual([]);
    // the sweep really holds every kind of building
    expect(seen.earlier).toBeGreaterThan(80);
    expect(seen.settled).toBeGreaterThan(500);
    expect(seen.left).toBeGreaterThan(300);
    expect(seen.ptSettled).toBeGreaterThan(400);
    expect(seen.ptLeft).toBeGreaterThan(300);
    // …with payments that name a rent line, a building line, both, and none
    expect(seen.namedRent).toBeGreaterThan(40);
    expect(seen.namedBuilding).toBeGreaterThan(25);
    expect(seen.namedBoth).toBeGreaterThan(150);
    expect(seen.namedNone).toBeGreaterThan(300);
  });
});
