/* eslint-env node, jest */
/**
 * Order IYO — «Επισκόπηση»: a year holds its OWN months; what tenants owe from earlier years has its
 * own line.
 *
 * The answer GAINS `ofYear` objects and changes no field it had:
 *   totals.ofYear       = { settled, left, passThrough: { settled, left }, earlierYears }
 *   perBuilding[].ofYear = { settled, projected, net, netProjected }
 *   perOwner[].ofYear    = { income, incomeProjected, tax, taxProjected, net, netProjected }
 * Over the months of the view that have come (term ≤ the organisation's current month): `settled` is
 * what their rent bills have been paid by now, WHENEVER the money was recorded (the oldest unpaid
 * month first), `left` what is still unpaid today; `passThrough` is the same for the κοινόχρηστα;
 * `earlierYears` is the whole debt (rent and κοινόχρηστα) of the years before the view. A month that
 * has not come, and a year after the view, add nothing.
 *
 * A BRACKET (the figure in parentheses: an owner's rent, tax and net, a building's income and net, the card's
 * «Σύνολο») is what the year's months that have come BILLED plus the estimate, from one accumulation that no
 * payment changes: the last two sections assert that no bracket moves when only the paid / unpaid split of the
 * same bills changes. `settled`, an owner's `income`, `tax` and `net` follow the money and stand outside them.
 *
 * The ledgers are built as the engine stores them: each month carries in what the month before left
 * (`balance`), `grandTotal` is the month's own bill plus that carry, `payment` the money recorded on
 * it. The aggregate answers what the overview's pipeline asks for, by running its `$project` stage.
 */
import { jest } from '@jest/globals';
import i18n from 'i18n';
import { owedByMonth } from '../managers/owedbymonth.js';

const termOf = (y, m) => y * 1000000 + m * 10000 + 100;
const cents = (n) => Math.round(n * 100) / 100;
const two = (n) => String(n).padStart(2, '0');
const hex = (n) => n.toString(16).padStart(4, '0');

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

// the two moments the order pins, as Athens-local noon / morning in UTC
const DEC_19 = '2026-12-19T10:00:00Z';
const JAN_15 = '2027-01-15T08:00:00Z';

const REALM = { _id: 'aaaaaaaaaaaaaaaaaaaa0001', locale: 'en', currency: 'EUR' };

// ── a tenant's ledger, as the engine stores it ─────────────────────────────────────────
const alloc = (...pairs) =>
  pairs.map(([category, amount]) => ({ category, amount }));
const pay = (amount, allocation, date) => ({
  amount,
  ...(date ? { date } : {}),
  type: 'transfer',
  ...(allocation ? { allocation } : {})
});
function ledgerOf(months) {
  let balance = 0;
  return months.map(
    ({
      y,
      m,
      rent = 300,
      charges = 0,
      building = [],
      vat = 0,
      extra = 0,
      pays = []
    }) => {
      const payments = pays.map((p) => ({
        date: `05/${two(m)}/${y}`,
        ...p
      }));
      const paid = cents(payments.reduce((s, p) => s + p.amount, 0));
      const bill = cents(
        rent + charges + building.reduce((s, a) => s + a, 0) + vat + extra
      );
      const row = {
        term: termOf(y, m),
        preTaxAmounts: [{ amount: rent }],
        charges: charges ? [{ amount: charges }] : [],
        buildingCharges: building.map((amount, i) => ({
          amount,
          type: i % 2 ? 'cleaning' : 'insurance',
          description: `ΔΟΚΙΜΗ ${i}`
        })),
        vats: vat ? [{ amount: vat }] : [],
        debts: extra ? [{ amount: extra }] : [],
        payments,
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
  M.dashboard = await import('../managers/dashboardmanager.js');
});
afterAll(() => {
  jest.useRealTimers();
});

let seq = 0;
// A tenant of ONE property. `expenses` are the lease's charges on the rent (their amount is in each
// row's `charges`); `end` is the lease end.
function tenantOf({
  name,
  rents,
  rent = 300,
  begin = '2026-11-01',
  end = '2029-12-31',
  expenses = []
}) {
  seq += 1;
  return {
    _id: `aaaaaaaaaaaaaaaa${hex(seq)}`,
    realmId: REALM._id,
    name: name || `ΔΟΚΙΜΗ ${seq}`,
    beginDate: new Date(`${begin}T00:00:00Z`),
    endDate: new Date(`${end}T00:00:00Z`),
    guaranty: 0,
    guarantyPayback: 0,
    properties: [
      { propertyId: `bbbbbbbbbbbbbbbb${hex(seq)}`, rent, expenses }
    ],
    rents
  };
}
const propertyOf = (tenant) => tenant.properties[0].propertyId;
// owners: [[name, percentage], …]; a unit with none is «Αδιάθετο»
const unitOf = (tenant, owners) => ({
  propertyId: propertyOf(tenant),
  owners: owners.map(([name, percentage]) => ({ name, percentage }))
});
let buildingSeq = 0;
function buildingOf(units) {
  buildingSeq += 1;
  return {
    _id: `cccccccccccccccc${hex(buildingSeq)}`,
    realmId: REALM._id,
    name: `ΚΤΙΡΙΟ ${buildingSeq}`,
    expenses: [],
    repairs: [],
    units: units.map((u, j) => ({
      _id: `dddddddddddddddd${hex(buildingSeq * 10 + j + 1)}`,
      isManaged: true,
      ...u
    }))
  };
}
const ALFA = 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ';
const BITA = 'ΙΔΙΟΚΤΗΤΗΣ ΒΗΤΑ';
const GAMA = 'ΙΔΙΟΚΤΗΤΗΣ ΓΑΜΑ';
const UNASSIGNED = 'Αδιάθετο';

const res = () => {
  const r = { json: jest.fn(), send: jest.fn(), header: jest.fn(), status: jest.fn() };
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
const ownerOf = (o, name) => o.perOwner.find((p) => p.ownerName === name);
const reset = () => {
  db = { tenants: [], buildings: [] };
  seq = 0;
  buildingSeq = 0;
};

// ═══════════════════════════════════════════════════════════════════════════════════════
// 1. THE ORDER'S FIXTURE: rent 300 from 01/11/2026, November and December unpaid, 300 recorded
//    in December (it pays November), 300 more in January (it pays December)
// ═══════════════════════════════════════════════════════════════════════════════════════
function fixtureF({ january = true } = {}) {
  const tenant = tenantOf({
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    rents: ledgerOf([
      { y: 2026, m: 11 },
      { y: 2026, m: 12, pays: [pay(300)] },
      { y: 2027, m: 1, pays: january ? [pay(300)] : [] }
    ])
  });
  db.tenants = [tenant];
  db.buildings = [buildingOf([unitOf(tenant, [[ALFA, 100]])])];
  return tenant;
}
const ofYearOf = (o) => o.totals.ofYear;
const rowOf = (o) => o.perBuilding[0];

describe("the order's fixture, at the three moments of the year turn", () => {
  beforeEach(reset);

  it('19/12/2026, view 2026: November is paid by December’s money; December is owed; nothing is earlier', async () => {
    setClock(DEC_19);
    fixtureF({ january: false });
    const o = await overviewOf(2026);
    expect(ofYearOf(o)).toEqual({
      settled: 300,
      left: 300,
      passThrough: { settled: 0, left: 0 },
      earlierYears: 0
    });
    expect(rowOf(o).ofYear).toEqual({
      settled: 300,
      projected: 600,
      net: 300,
      netProjected: 600
    });
  });

  it('19/12/2026, view 2027 (a year that has not begun): no month of its own, December 2026 is the earlier debt, the bracket is the whole rent', async () => {
    setClock(DEC_19);
    fixtureF({ january: false });
    const o = await overviewOf(2027);
    expect(ofYearOf(o)).toEqual({
      settled: 0,
      left: 0,
      passThrough: { settled: 0, left: 0 },
      earlierYears: 300
    });
    expect(rowOf(o).ofYear).toEqual({
      settled: 0,
      projected: 3600,
      net: 0,
      netProjected: 3600
    });
  });

  it('15/01/2027 before January is paid: 2026 owes December; 2027 owes January and the earlier line holds December', async () => {
    setClock(JAN_15);
    fixtureF({ january: false });
    const y26 = await overviewOf(2026);
    expect(ofYearOf(y26)).toMatchObject({ settled: 300, left: 300, earlierYears: 0 });
    const y27 = await overviewOf(2027);
    expect(ofYearOf(y27)).toEqual({
      settled: 0,
      left: 300,
      passThrough: { settled: 0, left: 0 },
      earlierYears: 300
    });
    expect(rowOf(y27).ofYear).toEqual({
      settled: 0,
      projected: 3600,
      net: 0,
      netProjected: 3600
    });
  });

  it('15/01/2027 after January’s payment: 2026 is all paid and stays 600 (600); 2027 owes January only and holds no earlier debt', async () => {
    setClock(JAN_15);
    fixtureF();
    const y26 = await overviewOf(2026);
    expect(ofYearOf(y26)).toEqual({
      settled: 600,
      left: 0,
      passThrough: { settled: 0, left: 0 },
      earlierYears: 0
    });
    expect(rowOf(y26).ofYear).toEqual({
      settled: 600,
      projected: 600,
      net: 600,
      netProjected: 600
    });
    const y27 = await overviewOf(2027);
    expect(ofYearOf(y27)).toEqual({
      settled: 0,
      left: 300,
      passThrough: { settled: 0, left: 0 },
      earlierYears: 0
    });
    // less than 2027's whole rent of 3.600, as the building card says
    expect(rowOf(y27).ofYear).toEqual({
      settled: 0,
      projected: 3600,
      net: 0,
      netProjected: 3600
    });
  });

  it('the earlier line of 2027 is 300 higher before January’s payment than after it', async () => {
    setClock(JAN_15);
    fixtureF({ january: false });
    const before = (await overviewOf(2027)).totals.ofYear.earlierYears;
    fixtureF();
    const after = (await overviewOf(2027)).totals.ofYear.earlierYears;
    expect(before - after).toBe(300);
  });

  it('a payment recorded in one year never changes settled + left of another year', async () => {
    setClock(JAN_15);
    const sum = async (year, january) => {
      fixtureF({ january });
      const { settled, left } = ofYearOf(await overviewOf(year));
      return cents(settled + left);
    };
    for (const year of [2025, 2026, 2027, 2028]) {
      expect(await sum(year, true)).toBe(await sum(year, false));
    }
    expect(await sum(2026, true)).toBe(600);
    expect(await sum(2027, true)).toBe(300);
    expect(await sum(2025, true)).toBe(0);
    expect(await sum(2028, true)).toBe(0);
  });

  it('the debt is split, not changed: left + passThrough.left + earlierYears = incomeOwed + passThrough.owed', async () => {
    for (const [clock, january] of [
      [DEC_19, false],
      [JAN_15, false],
      [JAN_15, true]
    ]) {
      setClock(clock);
      fixtureF({ january });
      for (const year of [2025, 2026, 2027, 2028]) {
        const o = await overviewOf(year);
        const t = o.totals;
        expect([
          clock,
          january,
          year,
          cents(
            t.ofYear.left + t.ofYear.passThrough.left + t.ofYear.earlierYears
          )
        ]).toEqual([clock, january, year, cents(t.incomeOwed + t.passThrough.owed)]);
      }
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════
// 2. THE EXISTING FIELDS stay what `nas` gives (three cases)
// ═══════════════════════════════════════════════════════════════════════════════════════
// the κοινόχρηστα case: rent 300 + κοινόχρηστα 60 a month; December pays 360 (November, whole)
function fixtureK() {
  const tenant = tenantOf({
    name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
    rents: ledgerOf([
      { y: 2026, m: 11, building: [60] },
      { y: 2026, m: 12, building: [60], pays: [pay(360)] },
      { y: 2027, m: 1, building: [60] }
    ])
  });
  db.tenants = [tenant];
  db.buildings = [buildingOf([unitOf(tenant, [[ALFA, 100]])])];
  return tenant;
}

// two buildings, a co-owned apartment (60 / 40), a charge on the rent, an apartment nobody owns
function fixtureO() {
  const t1 = tenantOf({
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    rent: 500,
    expenses: [{ amount: 50 }],
    rents: ledgerOf([
      { y: 2026, m: 11, rent: 500, charges: 50 },
      { y: 2026, m: 12, rent: 500, charges: 50 },
      { y: 2027, m: 1, rent: 500, charges: 50, pays: [pay(550)] }
    ])
  });
  const t2 = tenantOf({
    name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
    rent: 400,
    rents: ledgerOf([
      { y: 2026, m: 11, rent: 400 },
      { y: 2026, m: 12, rent: 400, pays: [pay(800)] },
      { y: 2027, m: 1, rent: 400 }
    ])
  });
  const t3 = tenantOf({
    name: 'ΔΟΚΙΜΗ ΓΑΜΑ',
    rent: 200,
    rents: ledgerOf([
      { y: 2026, m: 11, rent: 200 },
      { y: 2026, m: 12, rent: 200 },
      { y: 2027, m: 1, rent: 200 }
    ])
  });
  db.tenants = [t1, t2, t3];
  db.buildings = [
    buildingOf([unitOf(t1, [[ALFA, 60], [BITA, 40]])]),
    buildingOf([unitOf(t2, [[GAMA, 100]]), unitOf(t3, [])])
  ];
}

describe('every field the answer had is what `nas` gives', () => {
  beforeEach(reset);

  it('the order’s fixture after January’s payment (the 15/01/2027 figures of the order)', async () => {
    setClock(JAN_15);
    fixtureF();
    const y26 = await overviewOf(2026);
    expect(rowOf(y26)).toMatchObject({
      collected: 300,
      collectedProjected: 300,
      net: 300,
      netProjected: 300
    });
    expect([y26.totals.income, y26.totals.incomeOwed, y26.totals.net]).toEqual([
      300, 0, 300
    ]);
    const y27 = await overviewOf(2027);
    expect(rowOf(y27)).toMatchObject({
      collected: 300,
      collectedProjected: 3900,
      net: 300,
      netProjected: 3900
    });
    expect([y27.totals.income, y27.totals.incomeOwed]).toEqual([300, 300]);
    expect(y27.totals.projection.incomeEstimate).toBe(3300);
    expect(y27.arrears).toEqual([{ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', owed: 300 }]);
  });

  it('the κοινόχρηστα case', async () => {
    setClock(JAN_15);
    fixtureK();
    const y26 = await overviewOf(2026);
    expect(y26.totals.income).toBe(300);
    expect(y26.totals.incomeOwed).toBe(300);
    expect(y26.totals.passThrough).toEqual({ received: 60, owed: 60, estimate: 0 });
    expect(rowOf(y26)).toMatchObject({ collected: 300, collectedProjected: 600 });
    const y27 = await overviewOf(2027);
    expect(y27.totals.income).toBe(0);
    expect(y27.totals.incomeOwed).toBe(600);
    expect(y27.totals.passThrough).toEqual({ received: 0, owed: 120, estimate: 0 });
    expect(rowOf(y27)).toMatchObject({ collected: 0, collectedProjected: 3900 });
  });

  it('two buildings, a co-owned apartment and an apartment nobody owns: every owner row', async () => {
    setClock(JAN_15);
    fixtureO();
    const y26 = await overviewOf(2026);
    const row = (o, name) => {
      const p = ownerOf(o, name);
      return [p.income, p.incomeProjected, p.tax, p.taxProjected, p.net, p.netProjected];
    };
    // 2026: the money recorded on 2026's rows, and the whole debt up to December
    expect(row(y26, ALFA)).toEqual([0, 330, 0, 42.75, 0, 287.25]);
    expect(row(y26, BITA)).toEqual([0, 220, 0, 28.5, 0, 191.5]);
    expect(row(y26, GAMA)).toEqual([800, 800, 114, 114, 686, 686]);
    expect(row(y26, UNASSIGNED)).toEqual([0, 400, 0, 57, 0, 343]);
    expect(y26.perBuilding.map((b) => [b.collected, b.collectedProjected])).toEqual([
      [0, 550],
      [800, 1200]
    ]);
    const y27 = await overviewOf(2027);
    // January's 550 is recorded on a row of 2027: 330 of it is ΑΛΦΑ's, whatever month it paid
    expect(row(y27, ALFA)).toEqual([330, 4620, 42.75, 598.5, 287.25, 4021.5]);
    expect(row(y27, GAMA)).toEqual([0, 4800, 0, 684, 0, 4116]);
    expect(y27.perBuilding.map((b) => [b.collected, b.collectedProjected])).toEqual([
      [550, 7700],
      [0, 7600]
    ]);
    expect(y27.totals.ownerExpenses).toBe(0);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════
// 3. κοινόχρηστα: their own two figures, never inside `left`
// ═══════════════════════════════════════════════════════════════════════════════════════
describe('κοινόχρηστα', () => {
  beforeEach(reset);

  it('15/01/2027, view 2026: the rent and the κοινόχρηστα each split into settled and left; `left` holds no κοινόχρηστα', async () => {
    setClock(JAN_15);
    fixtureK();
    const o = await overviewOf(2026);
    expect(ofYearOf(o)).toEqual({
      settled: 300,
      left: 300,
      passThrough: { settled: 60, left: 60 },
      earlierYears: 0
    });
    // what the bracket of the building holds is rent
    expect(rowOf(o).ofYear).toEqual({
      settled: 300,
      projected: 600,
      net: 300,
      netProjected: 600
    });
  });

  it('15/01/2027, view 2027: January’s rent and κοινόχρηστα are owed; December’s bill, both parts, is the earlier line', async () => {
    setClock(JAN_15);
    fixtureK();
    const o = await overviewOf(2027);
    expect(ofYearOf(o)).toEqual({
      settled: 0,
      left: 300,
      passThrough: { settled: 0, left: 60 },
      earlierYears: 360
    });
    const t = o.totals;
    expect(
      cents(t.ofYear.left + t.ofYear.passThrough.left + t.ofYear.earlierYears)
    ).toBe(cents(t.incomeOwed + t.passThrough.owed));
  });

  it('the stored months to come are not settled and not left: only the months that have come count', async () => {
    setClock(DEC_19);
    const tenant = fixtureK();
    // January is stored (ahead) and a payment recorded on it
    tenant.rents[2].payments = [pay(360, undefined, '10/12/2026')];
    tenant.rents[2].total.payment = 360;
    const o = await overviewOf(2027);
    expect(ofYearOf(o)).toEqual({
      settled: 0,
      left: 0,
      passThrough: { settled: 0, left: 0 },
      earlierYears: 360
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════
// 4. Per building, per owner: the division of what is settled and what is left
// ═══════════════════════════════════════════════════════════════════════════════════════
describe('two buildings, a co-owned apartment, a charge on the rent, an apartment nobody owns', () => {
  beforeEach(reset);

  it('15/01/2027, view 2026: each owner’s share of what is settled and of what is left, and the tax on the rent part of both', async () => {
    setClock(JAN_15);
    fixtureO();
    const o = await overviewOf(2026);
    // the apartment of ΑΛΦΑ / ΒΗΤΑ (60 / 40) bills 500 rent + 50 charge; January's 550 pays November
    const row = (name) => {
      const p = ownerOf(o, name).ofYear;
      return [p.income, p.incomeProjected, p.tax, p.taxProjected, p.net, p.netProjected];
    };
    expect(row(ALFA)).toEqual([330, 660, 42.75, 85.5, 287.25, 574.5]);
    expect(row(BITA)).toEqual([220, 440, 28.5, 57, 191.5, 383]);
    expect(row(GAMA)).toEqual([800, 800, 114, 114, 686, 686]);
    expect(row(UNASSIGNED)).toEqual([0, 400, 0, 57, 0, 343]);
    expect(o.perBuilding.map((b) => b.ofYear)).toEqual([
      { settled: 550, projected: 1100, net: 550, netProjected: 1100 },
      { settled: 800, projected: 1200, net: 800, netProjected: 1200 }
    ]);
    expect(ofYearOf(o)).toEqual({
      settled: 1350,
      left: 950,
      passThrough: { settled: 0, left: 0 },
      earlierYears: 0
    });
  });

  it('15/01/2027, view 2027: January left plus the estimate; the debt of 2026 is outside every bracket', async () => {
    setClock(JAN_15);
    fixtureO();
    const o = await overviewOf(2027);
    const row = (name) => {
      const p = ownerOf(o, name).ofYear;
      return [p.income, p.incomeProjected, p.tax, p.taxProjected, p.net, p.netProjected];
    };
    expect(row(ALFA)).toEqual([0, 3960, 0, 513, 0, 3447]);
    expect(row(BITA)).toEqual([0, 2640, 0, 342, 0, 2298]);
    expect(row(GAMA)).toEqual([0, 4800, 0, 684, 0, 4116]);
    expect(row(UNASSIGNED)).toEqual([0, 2400, 0, 342, 0, 2058]);
    expect(o.perBuilding.map((b) => b.ofYear)).toEqual([
      { settled: 0, projected: 6600, net: 0, netProjected: 6600 },
      { settled: 0, projected: 7200, net: 0, netProjected: 7200 }
    ]);
    expect(ofYearOf(o)).toEqual({
      settled: 0,
      left: 1150,
      passThrough: { settled: 0, left: 0 },
      earlierYears: 950
    });
    // the sums reconcile
    const sum = (list, pick) => cents(list.reduce((s, x) => s + pick(x), 0));
    expect(sum(o.perOwner, (p) => p.ofYear.income)).toBe(0);
    expect(sum(o.perBuilding, (b) => b.ofYear.projected)).toBe(
      sum(o.perOwner, (p) => p.ofYear.incomeProjected)
    );
  });

  it('an owner whose tenant pays a LATE year’s rent in the next year is listed with that rent, not dropped', async () => {
    setClock(JAN_15);
    // November and December unpaid; January's 600 pays both (nothing recorded in 2026)
    const tenant = tenantOf({
      name: 'ΔΟΚΙΜΗ ΔΕΛΤΑ',
      rents: ledgerOf([
        { y: 2026, m: 11 },
        { y: 2026, m: 12 },
        { y: 2027, m: 1, pays: [pay(600)] }
      ])
    });
    db.tenants = [tenant];
    db.buildings = [buildingOf([unitOf(tenant, [[ALFA, 100]])])];
    const o = await overviewOf(2026);
    // the figures that had nothing to say about it
    expect(o.totals.income).toBe(0);
    expect(o.totals.incomeOwed).toBe(0);
    expect(ofYearOf(o).settled).toBe(600);
    expect(ownerOf(o, ALFA).ofYear.income).toBe(600);
    expect(rowOf(o).ofYear.settled).toBe(600);
  });

  it('a tenant with no building: the row «Χωρίς κτίριο» carries settled; its brackets are what his months billed (no estimate)', async () => {
    setClock(JAN_15);
    const tenant = tenantOf({
      name: 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ',
      rents: ledgerOf([
        { y: 2026, m: 11 },
        { y: 2026, m: 12 },
        { y: 2027, m: 1, pays: [pay(600)] }
      ])
    });
    db.tenants = [tenant];
    db.buildings = [];
    const o = await overviewOf(2026);
    expect(o.perBuilding).toHaveLength(1);
    expect(o.perBuilding[0]).toMatchObject({ buildingId: '', collected: 0 });
    expect(o.perBuilding[0].ofYear).toEqual({
      settled: 600,
      projected: 600,
      net: 600,
      netProjected: 600
    });
    expect(ofYearOf(o).settled).toBe(600);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════
// 5. An overpayment carried across the year turn
// ═══════════════════════════════════════════════════════════════════════════════════════
describe('an overpayment carried across the year turn', () => {
  beforeEach(reset);
  const overpaid = () => {
    // 900 recorded in November pays November, December and January
    const tenant = tenantOf({
      rents: ledgerOf([
        { y: 2026, m: 11, pays: [pay(900)] },
        { y: 2026, m: 12 },
        { y: 2027, m: 1 }
      ])
    });
    db.tenants = [tenant];
    db.buildings = [buildingOf([unitOf(tenant, [[ALFA, 100]])])];
  };

  it('15/01/2027: January is paid out of the credit; 2027 holds its own month settled', async () => {
    setClock(JAN_15);
    overpaid();
    expect(ofYearOf(await overviewOf(2026))).toMatchObject({
      settled: 600,
      left: 0,
      earlierYears: 0
    });
    const o = await overviewOf(2027);
    expect(ofYearOf(o)).toEqual({
      settled: 300,
      left: 0,
      passThrough: { settled: 0, left: 0 },
      earlierYears: 0
    });
    expect(rowOf(o).ofYear).toEqual({
      settled: 300,
      projected: 3600,
      net: 300,
      netProjected: 3600
    });
    // the money was recorded in 2026: the cash figure of 2027 knows nothing of it
    expect(rowOf(o).collected).toBe(0);
  });

  it('19/12/2026: January has not come, the credit has paid nothing of it yet', async () => {
    setClock(DEC_19);
    overpaid();
    expect(ofYearOf(await overviewOf(2026))).toMatchObject({ settled: 600, left: 0 });
    expect(ofYearOf(await overviewOf(2027))).toEqual({
      settled: 0,
      left: 0,
      passThrough: { settled: 0, left: 0 },
      earlierYears: 0
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════
// 6. Random organisations (must-hold 5)
// ═══════════════════════════════════════════════════════════════════════════════════════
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

// One tenant's ledger across the year turn, with part / lump / late / over-payments and the entries
// of the payment window (`previousBalance`, rent, κοινόχρηστα, VAT). Returns what each month BILLED too,
// so that the answer can be checked against the bills, which no payment changes.
function randomLedger(rand) {
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const first = int(7, 12); // the lease begins between July and December 2026
  const last = 12 + int(1, 4); // …and the ledger is stored up to January … April 2027
  const rent = pick([300, 450, 500, 620.5]);
  const months = [];
  const billed = new Map(); // term → { income, passThrough }
  let balance = 0;
  for (let i = first; i <= last; i++) {
    const y = i > 12 ? 2027 : 2026;
    const m = i > 12 ? i - 12 : i;
    const building = rand() < 0.3 ? [] : rand() < 0.7 ? [pick([60, 40, 12.34])] : [40, 25.5];
    const charges = rand() < 0.15 ? pick([20, 35.5]) : 0;
    const vat = rand() < 0.1 ? 24 : 0;
    const extra = rand() < 0.08 ? 50 : 0;
    const bill = cents(
      rent + charges + building.reduce((s, a) => s + a, 0) + vat + extra
    );
    const owing = Math.max(0, cents(bill + balance));
    const pays = [];
    const how = pick(['none', 'none', 'part', 'whole', 'over', 'lump', 'late', 'named']);
    const day = `${two(int(1, 28))}/${two(m)}/${y}`;
    if (how === 'part' && owing > 0)
      pays.push(pay(Math.max(1, cents(owing * rand())), undefined, day));
    else if (how === 'whole' && owing > 0) pays.push(pay(owing, undefined, day));
    else if (how === 'over') pays.push(pay(cents(owing + pick([5, 80, 700])), undefined, day));
    else if (how === 'lump') pays.push(pay(cents(owing + bill * int(1, 3)), undefined, day));
    else if (how === 'late' && balance > 0)
      // the window's «Πριν» entry: it settles the oldest bill
      pays.push(pay(Math.max(1, cents(balance * rand())), alloc(['previousBalance', 1]), day));
    else if (how === 'named') {
      const style = pick(['rent', 'building', 'previous', 'vat']);
      const amount = pick([20, 100, 250]);
      const allocation =
        style === 'building' && building.length
          ? alloc(['buildingCharge', amount])
          : style === 'previous'
            ? alloc(['previousBalance', amount])
            : style === 'vat'
              ? alloc(['vat', amount])
              : alloc(['rent', amount]);
      pays.push(pay(amount, allocation, day));
    }
    for (const p of pays) if (p.allocation?.[0]?.category === 'previousBalance') p.allocation[0].amount = p.amount;
    months.push({ y, m, rent, charges, building, vat, extra, pays });
    billed.set(termOf(y, m), {
      income: cents(rent + charges + vat + extra),
      passThrough: cents(building.reduce((s, a) => s + a, 0))
    });
    const paid = cents(pays.reduce((s, p) => s + p.amount, 0));
    balance = cents(bill + balance - paid);
  }
  return { rents: ledgerOf(months), billed, rent, first, charges: 0 };
}

function randomOrganisation(rand) {
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const owners = [ALFA, BITA, GAMA];
  const tenants = [];
  const ledgers = [];
  const n = int(2, 4);
  for (let i = 0; i < n; i++) {
    const l = randomLedger(rand);
    ledgers.push(l);
    tenants.push(
      tenantOf({
        rents: l.rents,
        rent: l.rent,
        begin: `2026-${two(l.first)}-01`
      })
    );
  }
  const nBuildings = int(1, 2);
  const groups = Array.from({ length: nBuildings }, () => []);
  tenants.forEach((t) => {
    // one in six has no building at all
    if (rand() < 1 / 6) return;
    groups[int(0, nBuildings - 1)].push(t);
  });
  const buildings = groups
    .filter((g) => g.length)
    .map((g) =>
      buildingOf(
        g.map((t) => {
          const k = int(0, 3);
          if (k === 0) return unitOf(t, []);
          if (k === 1) return unitOf(t, [[owners[int(0, 2)], 100]]);
          const a = int(0, 2);
          return unitOf(t, [[owners[a], 60], [owners[(a + 1) % 3], 40]]);
        })
      )
    );
  return { tenants, buildings, ledgers };
}

// A payment that names a line (anything but «Πριν») on a row AFTER the view's year: incomeParts pays that
// line, the running account of owedbymonth.ts pours the same money on the oldest bill. The two agree in
// total, and can split differently between two years (a known case: it is not what this order fixes).
const namesALineAfter = (tenants, year) =>
  tenants.some((t) =>
    t.rents.some(
      (r) =>
        Math.floor(r.term / 1000000) > year &&
        r.payments.some((p) =>
          (p.allocation || []).some((a) => a.category !== 'previousBalance')
        )
    )
  );
const inCents = (n) => Math.round(n * 100);
const debtOf = (tenants, nowTerm) =>
  tenants.reduce(
    (sum, t) =>
      sum +
      [...owedByMonth(t.rents, nowTerm).values()].reduce(
        (s, v) => s + inCents(v),
        0
      ),
    0
  );

describe('random organisations', () => {
  beforeEach(reset);
  const ORGANISATIONS = 300;

  it('must-hold 5: the debt is split not changed; the years agree with each other; the brackets add up; the bills, which no payment changes, are what settled + left holds', async () => {
    const bad = [];
    const seen = { views: 0, whole: 0, rows: 0, excluded: 0, pairs: 0, today: 0 };
    for (let seed = 1; seed <= ORGANISATIONS; seed++) {
      const org = randomOrganisation(rng(seed));
      db.tenants = org.tenants;
      db.buildings = org.buildings;
      for (const [clock, nowTerm] of [
        [DEC_19, termOf(2026, 12)],
        [JAN_15, termOf(2027, 1)]
      ]) {
        setClock(clock);
        const orgYear = Math.floor(nowTerm / 1000000);
        const answers = {};
        for (const year of [2026, 2027, 2028]) {
          const o = await overviewOf(year);
          answers[year] = o;
          const t = o.totals;
          const oy = t.ofYear;
          const where = [seed, clock.slice(0, 10), year];
          const eq = (a, b, tol = 0.011) => Math.abs(a - b) <= tol;
          const leftOf = (x) => inCents(x.left) + inCents(x.passThrough.left);
          // (1) the same debt, split differently: exact, where the two accounts must agree
          const named = year < orgYear && namesALineAfter(org.tenants, year);
          seen.views += 1;
          if (named) seen.excluded += 1;
          else if (year >= orgYear) seen.whole += 1;
          else seen.rows += 1;
          if (
            !named &&
            leftOf(oy) + inCents(oy.earlierYears) !==
              inCents(t.incomeOwed) + inCents(t.passThrough.owed)
          )
            bad.push([...where, 'debt split', cents((leftOf(oy) + inCents(oy.earlierYears)) / 100), cents(t.incomeOwed + t.passThrough.owed)]);
          // the view of the organisation's year: the whole debt today, always
          if (year === orgYear) {
            seen.today += 1;
            if (leftOf(oy) + inCents(oy.earlierYears) !== debtOf(org.tenants, nowTerm))
              bad.push([...where, 'whole debt today', (leftOf(oy) + inCents(oy.earlierYears)) / 100, debtOf(org.tenants, nowTerm) / 100]);
          }
          // (2) what the bills of the year's months that have come hold: no payment is in it
          let income = 0;
          let passThrough = 0;
          for (const l of org.ledgers)
            for (const [term, b] of l.billed) {
              if (Math.floor(term / 1000000) !== year || term > nowTerm) continue;
              income += b.income;
              passThrough += b.passThrough;
            }
          if (!eq(oy.settled + oy.left, income, 0.02 * org.tenants.length))
            bad.push([...where, 'settled + left', cents(oy.settled + oy.left), cents(income)]);
          if (!eq(oy.passThrough.settled + oy.passThrough.left, passThrough, 0.02 * org.tenants.length))
            bad.push([...where, 'κοινόχρηστα settled + left', cents(oy.passThrough.settled + oy.passThrough.left), cents(passThrough)]);
          // (3) the brackets add up: what the months billed plus the estimate, not what is paid
          const card = inCents(oy.settled + oy.left) + inCents(t.projection.incomeEstimate);
          const byBuilding = o.perBuilding.reduce((s, b) => s + inCents(b.ofYear.projected), 0);
          if (byBuilding !== card)
            bad.push([...where, 'Σ buildings brackets', byBuilding / 100, card / 100]);
          // the owners' brackets are rounded one by one: no more than half a cent each from the card
          const byOwner = o.perOwner.reduce((s, p) => s + p.ofYear.incomeProjected, 0);
          if (Math.abs(byOwner - card / 100) > 0.005 * o.perOwner.length + 1e-6)
            bad.push([...where, 'Σ owners brackets', cents(byOwner), card / 100]);
          const slack = 0.02 * (o.perOwner.length + org.tenants.length + 1);
          const settledByBuilding = o.perBuilding.reduce((s, b) => s + b.ofYear.settled, 0);
          if (!eq(settledByBuilding, oy.settled, slack))
            bad.push([...where, 'Σ buildings settled', cents(settledByBuilding), oy.settled]);
          const settledByOwner = o.perOwner.reduce((s, p) => s + p.ofYear.income, 0);
          if (!eq(settledByOwner, oy.settled, slack))
            bad.push([...where, 'Σ owners settled', cents(settledByOwner), oy.settled]);
          // (4) nothing negative, nothing missing
          const figures = [oy.settled, oy.left, oy.passThrough.settled, oy.passThrough.left, oy.earlierYears];
          if (figures.some((x) => !Number.isFinite(x) || x < -0.005))
            bad.push([...where, 'a figure is negative', figures]);
          for (const b of o.perBuilding)
            if (!b.ofYear || Object.values(b.ofYear).some((x) => !Number.isFinite(x)))
              bad.push([...where, 'a building without its figures']);
          for (const p of o.perOwner)
            if (!p.ofYear || Object.values(p.ofYear).some((x) => !Number.isFinite(x)))
              bad.push([...where, 'an owner without his figures']);
        }
        // (5) two consecutive views at one clock: what is left on the months of the first is in the
        // earlier-years line of the next, whatever a payment named: never in two, never lost
        for (const year of [2027, 2028]) {
          const a = answers[year - 1].totals.ofYear;
          const b = answers[year].totals.ofYear;
          seen.pairs += 1;
          if (inCents(b.earlierYears) !== inCents(a.earlierYears) + inCents(a.left) + inCents(a.passThrough.left))
            bad.push([seed, clock.slice(0, 10), year, 'earlier years of a view', b.earlierYears, cents(a.earlierYears + a.left + a.passThrough.left)]);
        }
      }
    }
    expect(bad.slice(0, 8)).toEqual([]);
    // the sweep holds every kind of view
    expect(seen.views).toBe(ORGANISATIONS * 6);
    expect(seen.whole).toBeGreaterThan(1000);
    expect(seen.rows).toBeGreaterThan(80);
    expect(seen.excluded).toBeGreaterThan(40);
    expect(seen.today).toBe(ORGANISATIONS * 2);
    expect(seen.pairs).toBe(ORGANISATIONS * 4);
    // eslint-disable-next-line no-console
    console.log('IYO random sweep', JSON.stringify(seen));
  }, 300000);
});

describe('a payment that names a line of a later month', () => {
  beforeEach(reset);
  // December 2026 unpaid; January 2027 billed 300 and paid 300 with an allocation naming its rent
  const named = (allocation) => {
    const tenant = tenantOf({
      begin: '2026-12-01',
      rents: ledgerOf([
        { y: 2026, m: 12 },
        { y: 2027, m: 1, pays: [pay(300, allocation)] }
      ])
    });
    db.tenants = [tenant];
    db.buildings = [buildingOf([unitOf(tenant, [[ALFA, 100]])])];
  };

  it('15/01/2027, the payment names January’s rent: December stays unpaid, in 2026 and, as the earlier debt, in 2027', async () => {
    setClock(JAN_15);
    named(alloc(['rent', 300]));
    const y26 = await overviewOf(2026);
    expect(ofYearOf(y26)).toEqual({
      settled: 0,
      left: 300,
      passThrough: { settled: 0, left: 0 },
      earlierYears: 0
    });
    // what `nas` says of the same view: the running account paid December first
    expect(y26.totals.incomeOwed).toBe(0);
    const y27 = await overviewOf(2027);
    expect(ofYearOf(y27)).toEqual({
      settled: 300,
      left: 0,
      passThrough: { settled: 0, left: 0 },
      earlierYears: 300
    });
    // the two years agree with each other, and the year of the organisation holds the whole debt
    expect(y27.totals.incomeOwed).toBe(300);
  });

  it('the same payment naming nothing pays the oldest month: December is settled, January owed', async () => {
    setClock(JAN_15);
    named(undefined);
    expect(ofYearOf(await overviewOf(2026))).toMatchObject({ settled: 300, left: 0 });
    expect(ofYearOf(await overviewOf(2027))).toMatchObject({
      settled: 0,
      left: 300,
      earlierYears: 0
    });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════════════
// 7. AMENDMENT 1: a bracket is what the year's months BILLED plus the estimate; no payment moves it
// ═══════════════════════════════════════════════════════════════════════════════════════
// Every figure that holds a bracket, by name, so that the answer before and after can be compared:
// the owners' rent, tax and net brackets, each building's income and net brackets (the row of
// «Χωρίς κτίριο» included), and the card's «Σύνολο» of «Έσοδα» (what the months billed + the estimate).
// A row that appears only when money was recorded has zeros where the other answer has no row.
function bracketsOf(o) {
  const owners = {};
  for (const p of o.perOwner)
    owners[p.ownerName] = [
      p.ofYear.incomeProjected,
      p.ofYear.taxProjected,
      p.ofYear.netProjected
    ];
  const buildings = {};
  for (const b of o.perBuilding)
    buildings[b.buildingId] = [b.ofYear.projected, b.ofYear.netProjected];
  const oy = o.totals.ofYear;
  return {
    owners,
    buildings,
    card: cents(oy.settled + oy.left + o.totals.projection.incomeEstimate)
  };
}
function sameBrackets(a, b) {
  const bad = [];
  for (const kind of ['owners', 'buildings']) {
    for (const key of new Set([...Object.keys(a[kind]), ...Object.keys(b[kind])])) {
      const x = a[kind][key] || (kind === 'owners' ? [0, 0, 0] : [0, 0]);
      const y = b[kind][key] || (kind === 'owners' ? [0, 0, 0] : [0, 0]);
      if (x.some((v, i) => inCents(v) !== inCents(y[i]))) bad.push([kind, key.slice(-4), x, y]);
    }
  }
  if (inCents(a.card) !== inCents(b.card)) bad.push(['card', a.card, b.card]);
  return bad;
}

describe('a bracket stands still when only the paid / unpaid split of the same bills changes', () => {
  beforeEach(reset);
  // the reviewer's four sequences: November and December unpaid, then one payment of any cents
  const SEQUENCES = [
    ['300 + 60 at 50 / 50, a payment of 150,01', 300, [60], [[ALFA, 50], [BITA, 50]], 150.01],
    ['300 + 60 at 50 / 25 / 25, a payment of 150,01', 300, [60], [[ALFA, 50], [BITA, 25], [GAMA, 25]], 150.01],
    ['414 + 60 at 50 / 50, a payment of 150,09', 414, [60], [[ALFA, 50], [BITA, 50]], 150.09],
    ['412 at 50 / 25 / 25, a payment of 150,09', 412, [], [[ALFA, 50], [BITA, 25], [GAMA, 25]], 150.09]
  ];
  const world = (rent, building, owners, payment, recordedIn) => {
    reset(); // the same ids in the two worlds
    const tenant = tenantOf({
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      rent,
      rents: ledgerOf([
        { y: 2026, m: 11, rent, building },
        { y: 2026, m: 12, rent, building, pays: recordedIn === 'December' && payment ? [pay(payment)] : [] },
        { y: 2027, m: 1, rent, building, pays: recordedIn === 'January' && payment ? [pay(payment)] : [] }
      ])
    });
    db.tenants = [tenant];
    db.buildings = [buildingOf([unitOf(tenant, owners)])];
  };

  for (const [name, rent, building, owners, payment] of SEQUENCES) {
    for (const [recordedIn, clock] of [
      ['January', JAN_15],
      ['December', JAN_15],
      ['December', DEC_19]
    ]) {
      it(`${name}, recorded in ${recordedIn}, clock ${clock.slice(0, 10)}: every bracket of the view of 2026 and of 2027 is what it was`, async () => {
        setClock(clock);
        for (const year of [2026, 2027]) {
          world(rent, building, owners, 0, recordedIn);
          const before = await overviewOf(year);
          world(rent, building, owners, payment, recordedIn);
          const after = await overviewOf(year);
          expect([year, sameBrackets(bracketsOf(before), bracketsOf(after))]).toEqual([year, []]);
          if (year === 2026) {
            // the payment is real: what is outside the brackets moved
            expect(ofYearOf(after).settled).toBe(payment);
            expect(ofYearOf(before).settled).toBe(0);
          }
        }
      });
    }
  }

  it('the case of the review: 300 + 60 at 50 / 50, 150,01 in January: each owner’s rent bracket is 300,00, net 257,25, the card 600,00', async () => {
    setClock(JAN_15);
    world(300, [60], [[ALFA, 50], [BITA, 50]], 150.01, 'January');
    const o = await overviewOf(2026);
    for (const name of [ALFA, BITA]) {
      const p = ownerOf(o, name).ofYear;
      expect([p.incomeProjected, p.taxProjected, p.netProjected]).toEqual([300, 42.75, 257.25]);
    }
    expect(rowOf(o).ofYear).toMatchObject({ projected: 600, netProjected: 600 });
    expect(ofYearOf(o).settled + ofYearOf(o).left).toBe(600);
    // what is paid is outside the brackets: it follows the money
    expect(ofYearOf(o).settled).toBe(150.01);
    expect(ownerOf(o, ALFA).ofYear.income).toBe(75.01);
  });

  it('«Χωρίς κτίριο»: the bracket is the rent the months billed (no estimate), 600 before and after a payment of 300; settled 0 → 300', async () => {
    setClock(JAN_15);
    const standalone = (payment) => {
      reset();
      const tenant = tenantOf({
        name: 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ',
        rents: ledgerOf([
          { y: 2026, m: 11 },
          { y: 2026, m: 12 },
          { y: 2027, m: 1, pays: payment ? [pay(payment)] : [] }
        ])
      });
      db.tenants = [tenant];
      db.buildings = [];
    };
    standalone(0);
    const before = (await overviewOf(2026)).perBuilding[0];
    standalone(300);
    const after = (await overviewOf(2026)).perBuilding[0];
    expect(before.ofYear).toEqual({ settled: 0, projected: 600, net: 0, netProjected: 600 });
    expect(after.ofYear).toEqual({ settled: 300, projected: 600, net: 300, netProjected: 600 });
    // the field the row had before this order is what `nas` gives
    expect([before.collectedProjected, after.collectedProjected]).toEqual([0, 0]);
  });
});

// A world where only the PAYMENTS differ between two runs: the bills are drawn from one generator
// and the payments from another, so the same seed gives the same bills with and without payments.
// Shares as the landlord types them (halves, a quarter, thirds, 37,5 / 62,5, less than 100), rents
// and common charges with cents, any number of payments of any cents, on the months of the view
// and after them, default and naming a line.
const SHARES = [
  [[ALFA, 100]],
  [[ALFA, 50], [BITA, 50]],
  [[ALFA, 50], [BITA, 25], [GAMA, 25]],
  [[ALFA, 100 / 3], [BITA, 100 / 3], [GAMA, 100 / 3]],
  [[ALFA, 37.5], [BITA, 62.5]],
  [[ALFA, 40], [BITA, 20]],
  []
];
function randomBills(rand) {
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = (list) => list[Math.floor(rand() * list.length)];
  const first = int(7, 12);
  const last = 12 + int(1, 4);
  const rent = pick([300, 414, 412, 333.33, 620.55, 287.45, 99.99]);
  const charges = rand() < 0.3 ? pick([20.5, 35.55, 7.77]) : 0;
  const months = [];
  for (let i = first; i <= last; i++) {
    months.push({
      y: i > 12 ? 2027 : 2026,
      m: i > 12 ? i - 12 : i,
      rent,
      charges,
      building: rand() < 0.3 ? [] : rand() < 0.6 ? [pick([60, 12.34, 7.77, 99.99])] : [pick([40.1, 25.55]), pick([8.33, 0.01])],
      vat: rand() < 0.08 ? 24 : 0,
      extra: rand() < 0.06 ? 50.5 : 0
    });
  }
  return { months, rent, charges, first };
}
function randomPayments(rand, bills) {
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const pick = (list) => list[Math.floor(rand() * list.length)];
  return bills.months.map((m) => {
    const total = m.rent + m.charges + m.building.reduce((a, b) => a + b, 0) + m.vat + m.extra;
    const pays = [];
    const n = rand() < 0.4 ? 0 : int(1, 3);
    for (let k = 0; k < n; k++) {
      const amount = Math.max(0.01, cents(total * 1.6 * rand()));
      const style = pick(['default', 'default', 'default', 'rent', 'building', 'previous', 'vat']);
      const allocation =
        style === 'rent' ? alloc(['rent', amount]) :
        style === 'building' && m.building.length ? alloc(['buildingCharge', amount]) :
        style === 'previous' ? alloc(['previousBalance', amount]) :
        style === 'vat' ? alloc(['vat', amount]) : undefined;
      pays.push(pay(amount, allocation, `${two(int(1, 28))}/${two(m.m)}/${m.y}`));
    }
    return pays;
  });
}
function invariantOrganisation(seed, withPayments) {
  reset(); // the same ids with and without the payments
  const rand = rng(seed);
  const rand2 = rng(seed * 7919 + 13);
  const n = 2 + Math.floor(rand() * 3);
  const tenants = [];
  const units = [];
  for (let i = 0; i < n; i++) {
    const bills = randomBills(rand);
    const pays = randomPayments(rand2, bills);
    const tenant = tenantOf({
      rents: ledgerOf(bills.months.map((m, k) => ({ ...m, pays: withPayments ? pays[k] : [] }))),
      rent: bills.rent,
      begin: `2026-${two(bills.first)}-01`,
      expenses: bills.charges ? [{ amount: bills.charges }] : []
    });
    tenants.push(tenant);
    // one in six has no building at all
    units.push(rand() < 1 / 6 ? null : [Math.floor(rand() * 2), SHARES[Math.floor(rand() * SHARES.length)]]);
  }
  const groups = [[], []];
  tenants.forEach((t, i) => units[i] && groups[units[i][0]].push(unitOf(t, units[i][1])));
  return { tenants, buildings: groups.filter((g) => g.length).map((g) => buildingOf(g)) };
}

describe('random organisations: no bracket moves with a payment (amendment 1, must-hold 9)', () => {
  beforeEach(reset);
  const ORGANISATIONS = 300;

  it('owners’ rent, tax and net brackets, every row of perBuilding (the one of «Χωρίς κτίριο» too) and the card’s «Σύνολο»: identical with and without any payment', async () => {
    const bad = [];
    const seen = { views: 0, moved: 0, standalone: 0, shares: new Set(), worst: 0, cardRows: 0 };
    for (let seed = 1; seed <= ORGANISATIONS; seed++) {
      for (const clock of [DEC_19, JAN_15]) {
        setClock(clock);
        for (const year of [2026, 2027, 2028]) {
          const answers = [];
          for (const withPayments of [false, true]) {
            const org = invariantOrganisation(seed, withPayments);
            db.tenants = org.tenants;
            db.buildings = org.buildings;
            answers.push(await overviewOf(year));
            if (withPayments && year === 2026 && clock === JAN_15) {
              for (const b of org.buildings) for (const u of b.units) seen.shares.add(JSON.stringify(u.owners.map((x) => x.percentage)));
              if (org.buildings.reduce((n, b) => n + b.units.length, 0) < org.tenants.length) seen.standalone += 1;
            }
          }
          const [before, after] = answers;
          seen.views += 1;
          const diff = sameBrackets(bracketsOf(before), bracketsOf(after));
          if (diff.length) bad.push([seed, clock.slice(0, 10), year, diff.slice(0, 2)]);
          if (inCents(before.totals.ofYear.settled) !== inCents(after.totals.ofYear.settled)) seen.moved += 1;
          // the building rows add up to the card exactly; the owners' to within half a cent each
          const card = inCents(after.totals.ofYear.settled + after.totals.ofYear.left + after.totals.projection.incomeEstimate);
          const rows = after.perBuilding.reduce((s, b) => s + inCents(b.ofYear.projected), 0);
          if (rows !== card) bad.push([seed, clock.slice(0, 10), year, 'Σ rows', rows / 100, card / 100]);
          seen.cardRows += 1;
          const owners = after.perOwner.reduce((s, p) => s + p.ofYear.incomeProjected, 0);
          const gap = Math.abs(owners - card / 100);
          seen.worst = Math.max(seen.worst, gap / (0.005 * (after.perOwner.length || 1)));
          if (gap > 0.005 * after.perOwner.length + 1e-6) bad.push([seed, clock.slice(0, 10), year, 'Σ owners', cents(owners), card / 100]);
          // billed to the cent: settled + left is what the months billed, however it is split
          if (inCents(before.totals.ofYear.settled + before.totals.ofYear.left) !== inCents(after.totals.ofYear.settled + after.totals.ofYear.left))
            bad.push([seed, clock.slice(0, 10), year, 'settled + left moved']);
        }
      }
    }
    expect(bad.slice(0, 8)).toEqual([]);
    expect(seen.views).toBe(ORGANISATIONS * 6);
    // the sweep is real: payments move the money-following figures in most views, there are tenants of no
    // building, and every kind of share is there
    expect(seen.moved).toBeGreaterThan(400);
    expect(seen.standalone).toBeGreaterThan(30);
    expect(seen.shares.size).toBeGreaterThanOrEqual(7);
    // the owners' sum is never further from the card than half a cent per owner row
    expect(seen.worst).toBeLessThanOrEqual(1 + 1e-6);
    // eslint-disable-next-line no-console
    console.log('IYO bracket sweep', JSON.stringify({ ...seen, shares: seen.shares.size }));
  }, 300000);
});
