/* eslint-env node, jest */
/**
 * F2O — «Επισκόπηση» says what is owed TODAY when the year turns.
 *
 * «Unpaid» is what is owed today, as «Ενοίκια» shows it: every month that has come and is not
 * paid, the months of earlier years included. A month that has not come is never unpaid; it is
 * counted once, in the estimate. For a view of year Y the months counted are those up to the
 * earlier of December of Y and the current month (END):
 *   - `totals.incomeOwed` = what the months up to END still owe, the whole ledger of every tenant;
 *   - the arrears list = per tenant that same sum, largest first;
 *   - per building and per owner the owed part of every figure comes from the same amounts.
 *
 * The clock is fixed in every test (only `Date` moves); nothing here depends on the month the
 * suite runs in. The collection `aggregate` answers what the pipeline of «Επισκόπηση» asks for,
 * by running its `$project` stage, so a field the code stops loading is missing here too.
 */
import { jest } from '@jest/globals';
import i18n from 'i18n';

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

const REALM = { _id: 'aaaaaaaaaaaaaaaaaaaa0001', locale: 'en', currency: 'EUR' };
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const round2 = (n) => Math.round(n * 100) / 100;
const hex = (n) => n.toString(16).padStart(4, '0');

// ── a tenant's ledger, as the server stores it ─────────────────────────────────────────
// Each month carries in what the month before left; `grandTotal` is the month's own bill plus
// that carry. `months` is [{ y, m, rent, adjust, pay, bills }]:
//   adjust  — added to the rent (negative beyond the rent = a credit month)
//   pay     — a number, or (grandTotal, own) => number
//   bills   — [amount, …] one per property (default [rent])
function ledgerOf(months) {
  let balance = 0;
  return months.map(({ y, m, rent = 500, adjust = 0, pay = 0, bills }) => {
    const own = rent + adjust;
    const grandTotal = round2(own + balance);
    const paid = typeof pay === 'function' ? pay(grandTotal, own) : pay;
    const row = {
      term: termOf(y, m),
      total: {
        preTaxAmount: rent,
        charges: 0,
        vat: 0,
        balance,
        grandTotal,
        payment: paid
      },
      preTaxAmounts: (bills || [rent]).map((amount) => ({ amount })),
      charges: [],
      payments: paid
        ? [{ date: '05/01/2026', type: 'cash', amount: paid, reference: '' }]
        : []
    };
    balance = round2(grandTotal - paid);
    return row;
  });
}
// [from, to] inclusive, as [year, month] pairs → [{ y, m }, …]
function span([y0, m0], [y1, m1]) {
  const out = [];
  for (let i = y0 * 12 + m0 - 1; i <= y1 * 12 + m1 - 1; i++) {
    out.push({ y: Math.floor(i / 12), m: (i % 12) + 1 });
  }
  return out;
}
const rowsFor = (from, to, over = {}, each = {}) =>
  ledgerOf(
    span(from, to).map((mo, i) => ({
      ...mo,
      ...over,
      ...(typeof each === 'function' ? each(mo, i) : each[`${mo.y}-${mo.m}`])
    }))
  );

let tenantSeq = 0;
function tenantOf({ name, rents, properties, begin, end, ...rest }) {
  tenantSeq += 1;
  const id = `aaaaaaaaaaaaaaaa${hex(tenantSeq)}`;
  const props = properties || [
    { propertyId: `bbbbbbbbbbbbbbbb${hex(tenantSeq)}`, rent: 500, expenses: [] }
  ];
  return {
    _id: id,
    realmId: REALM._id,
    name: name || `ΔΟΚΙΜΗ ${tenantSeq}`,
    beginDate: begin || new Date('2025-01-01T00:00:00Z'),
    endDate: end || new Date('2029-12-31T00:00:00Z'),
    guaranty: 0,
    guarantyPayback: 0,
    properties: props,
    rents,
    ...rest
  };
}
// One building per tenant, one unit per property, one owner (100%) unless told otherwise
function buildingsFor(tenants, owners = {}) {
  return tenants.map((t, i) => ({
    _id: `cccccccccccccccc${hex(i + 1)}`,
    realmId: REALM._id,
    name: `ΚΤΙΡΙΟ ${i + 1}`,
    expenses: [],
    repairs: [],
    units: t.properties.map((p, j) => ({
      _id: `dddddddddddddddd${hex(i * 10 + j + 1)}`,
      propertyId: p.propertyId,
      isManaged: true,
      owners: owners[`${i}:${j}`] || [
        { name: `ΙΔΙΟΚΤΗΤΗΣ ${i + 1}`, percentage: 100 }
      ]
    }))
  }));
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
// The part of MongoDB's expression language the overview's `$project` uses.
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
    if (e.$substrBytes) {
      const [s, from, len] = evalExpr(e.$substrBytes, vars);
      return String(s).substr(from, len);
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
  const project = pipeline.find((s) => s.$project)?.$project || {};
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
  M.dashboard = await import('../managers/dashboardmanager.js');
  M.owedByMonth = (await import('../managers/owedbymonth.js')).owedByMonth;
});

beforeEach(() => {
  setClock('2027-01-15T10:00:00Z');
  db = { tenants: [], buildings: [] };
});
afterAll(() => {
  jest.useRealTimers();
});

async function overviewOf(year) {
  const res = {
    json: jest.fn(),
    send: jest.fn(),
    header: jest.fn(),
    status: jest.fn()
  };
  res.header.mockReturnValue(res);
  res.status.mockReturnValue(res);
  await M.dashboard.overview(
    { realm: REALM, params: { year: String(year) } },
    res
  );
  return res.json.mock.calls[0][0];
}
const sum = (list, pick) => round2(list.reduce((s, x) => s + pick(x), 0));
const owedOf = (o, name) => o.arrears.find((a) => a.name === name)?.owed;
// What the building / the owner holds in brackets beyond what was collected
const bracketOwed = (b) => round2(b.collectedProjected - b.collected);
const ownerBracketOwed = (p) => round2(p.incomeProjected - p.income);

// ── 1. the worked cases ────────────────────────────────────────────────────────────────
describe('a month that has not come is never unpaid', () => {
  it('rent 500, lease 2027, January paid, February not: 500 is owed on 15/02/2027', async () => {
    setClock('2027-02-15T10:00:00Z');
    db.tenants = [
      tenantOf({
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        rents: rowsFor([2027, 1], [2027, 12], {}, { '2027-1': { pay: 500 } })
      })
    ];
    const o = await overviewOf(2027);
    expect(o.totals.income).toBe(500);
    expect(o.totals.incomeOwed).toBe(500);
    expect(o.arrears).toEqual([{ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', owed: 500 }]);
  });

  it('the months of the year before are owed in the new year: lease from September 2026, nothing paid, 15/01/2027', async () => {
    db.tenants = [
      tenantOf({
        name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
        rents: rowsFor([2026, 9], [2027, 12])
      })
    ];
    const y2027 = await overviewOf(2027);
    expect(y2027.totals.incomeOwed).toBe(2500);
    expect(y2027.arrears).toEqual([{ name: 'ΔΟΚΙΜΗ ΒΗΤΑ', owed: 2500 }]);
    // the view of 2026 ends in December: January's bill is not part of it
    const y2026 = await overviewOf(2026);
    expect(y2026.totals.incomeOwed).toBe(2000);
    expect(y2026.arrears).toEqual([{ name: 'ΔΟΚΙΜΗ ΒΗΤΑ', owed: 2000 }]);
  });

  it('a payment recorded on a month that has not come settles nothing today', async () => {
    // 2.000 paid on March, today January: September–January (2.500) are all still owed
    db.tenants = [
      tenantOf({
        name: 'ΔΟΚΙΜΗ ΓΑΜΑ',
        rents: rowsFor([2026, 9], [2027, 6], {}, { '2027-3': { pay: 2000 } })
      })
    ];
    const o = await overviewOf(2027);
    expect(o.totals.incomeOwed).toBe(2500);
    expect(o.totals.income).toBe(2000);
  });

  it('the current month counts: the year turned 15 days ago and January is owed too', async () => {
    setClock('2027-01-01T10:00:00Z');
    db.tenants = [
      tenantOf({ name: 'ΔΟΚΙΜΗ ΔΕΛΤΑ', rents: rowsFor([2026, 12], [2027, 12]) })
    ];
    expect((await overviewOf(2027)).totals.incomeOwed).toBe(1000);
    expect((await overviewOf(2026)).totals.incomeOwed).toBe(500);
  });

  it('a past year ends in December; the money of later months still pays its months', async () => {
    // Nov + Dec 2026 owed, 1.000 paid on February 2027: the 2026 months are settled by it
    setClock('2027-02-10T10:00:00Z');
    db.tenants = [
      tenantOf({
        name: 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ',
        rents: rowsFor([2026, 11], [2027, 2], {}, { '2027-2': { pay: 1000 } })
      })
    ];
    expect((await overviewOf(2026)).totals.incomeOwed).toBe(0);
    // January and February are what is left: 1.000 owed today
    const o = await overviewOf(2027);
    expect(o.totals.incomeOwed).toBe(1000);
    expect(o.arrears).toEqual([{ name: 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ', owed: 1000 }]);
  });
});

// ── 2. the arrears list ────────────────────────────────────────────────────────────────
describe('the arrears list shows each tenant\'s whole debt', () => {
  it('largest first, 10 at most, nobody who owes nothing', async () => {
    // twelve tenants, tenant k rents for k × 100 from November 2026, nothing paid; 15/01/2027
    // → three months each. The 13th pays his bills as they come.
    const tenants = Array.from({ length: 12 }, (_, i) =>
      tenantOf({
        name: `ΔΟΚΙΜΗ ${i + 1}`,
        rents: rowsFor([2026, 11], [2027, 3], { rent: (i + 1) * 100 })
      })
    );
    tenants.push(
      tenantOf({
        name: 'ΔΟΚΙΜΗ ΕΠΙΜΕΛΗΣ',
        rents: rowsFor([2026, 11], [2027, 3], {}, (_mo, _i) => ({
          pay: (grandTotal) => Math.max(0, grandTotal)
        }))
      })
    );
    db.tenants = tenants;
    const o = await overviewOf(2027);
    expect(o.arrears.map((a) => a.owed)).toEqual([
      3600, 3300, 3000, 2700, 2400, 2100, 1800, 1500, 1200, 900
    ]);
    expect(o.arrears[0].name).toBe('ΔΟΚΙΜΗ 12');
    expect(o.arrears.some((a) => a.name === 'ΔΟΚΙΜΗ ΕΠΙΜΕΛΗΣ')).toBe(false);
    // the headline is every tenant's debt, the list is cut at ten
    expect(o.totals.incomeOwed).toBe(3 * 100 * (12 * 13) / 2);
  });
});

// ── 3. random ledgers ──────────────────────────────────────────────────────────────────
function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// Late, part, in full, only the month's own bill, ahead; credit and extra months; leases that
// cross two year turns (March 2025 … October 2026 start, 8 … 37 months long)
function randomTenant(rand, n) {
  const start = 2025 * 12 + 2 + Math.floor(rand() * 20);
  const length = 8 + Math.floor(rand() * 30);
  const rent = 200 + 50 * Math.floor(rand() * 15);
  const months = Array.from({ length }, (_, i) => {
    const idx = start + i;
    const u = rand();
    const adjust =
      u < 0.08
        ? -rent - 50 * (1 + Math.floor(rand() * 4))
        : u < 0.16
          ? 50 * (1 + Math.floor(rand() * 4))
          : 0;
    const how = rand();
    const portion = rand();
    const extra = rent * (1 + Math.floor(rand() * 3));
    return {
      y: Math.floor(idx / 12),
      m: (idx % 12) + 1,
      rent,
      adjust,
      pay: (grandTotal, own) =>
        how < 0.28
          ? 0
          : how < 0.45
            ? 10 * Math.floor((Math.max(0, grandTotal) * portion) / 10)
            : how < 0.75
              ? Math.max(0, grandTotal)
              : how < 0.9
                ? Math.max(0, own)
                : Math.max(0, grandTotal) + extra
    };
  });
  const first = months[0];
  const last = months[months.length - 1];
  return tenantOf({
    name: `ΔΟΚΙΜΗ Τ${n}`,
    rents: ledgerOf(months),
    begin: new Date(Date.UTC(first.y, first.m - 1, 1)),
    end: new Date(Date.UTC(last.y, last.m, 0))
  });
}
// The debt of the last month that has come, from the running account: what the tenant owes
// today (what «Ενοίκια» shows him for the current month). Independent of owedbymonth.ts.
const debtToday = (rents, nowTerm) => {
  const last = rents
    .filter((r) => r.term <= nowTerm)
    .sort((a, b) => a.term - b.term)
    .pop();
  return last ? Math.max(0, round2(last.total.grandTotal - last.total.payment)) : 0;
};
// The oldest bill first, from the money of every month up to now: also independent
function leftByMonth(rents, nowTerm) {
  const upto = rents.filter((r) => r.term <= nowTerm).sort((a, b) => a.term - b.term);
  let money = 0;
  for (const r of upto) {
    const own = r.total.grandTotal - r.total.balance;
    money += r.total.payment + Math.max(0, -own);
  }
  const left = new Map();
  for (const r of upto) {
    const bill = Math.max(0, r.total.grandTotal - r.total.balance);
    const used = Math.min(bill, money);
    money -= used;
    left.set(r.term, round2((left.get(r.term) || 0) + bill - used));
  }
  return left;
}

describe('random ledgers', () => {
  const SEEDS = 100; // × 5 tenants = 500 ledgers, each read at 12 clocks
  const CLOCKS = Array.from({ length: 12 }, (_, i) => {
    const idx = 2026 * 12 + 6 + i; // July 2026 … June 2027: the year turns inside
    return { y: Math.floor(idx / 12), m: (idx % 12) + 1 };
  });

  it('incomeOwed = Σ arrears = Σ owedByMonth = the debt of the current month, at every clock', async () => {
    let checked = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rand = mulberry32(seed);
      db.tenants = Array.from({ length: 5 }, (_, n) => randomTenant(rand, n));
      for (const c of CLOCKS) {
        jest.setSystemTime(new Date(Date.UTC(c.y, c.m - 1, 15, 10)));
        const nowTerm = termOf(c.y, c.m);
        const o = await overviewOf(c.y);
        const debts = db.tenants.map((t) => debtToday(t.rents, nowTerm));
        const viaOwedByMonth = round2(
          db.tenants.reduce(
            (s, t) =>
              s + [...M.owedByMonth(t.rents, nowTerm).values()].reduce((a, b) => a + b, 0),
            0
          )
        );
        const where = `seed ${seed}, clock ${c.m}/${c.y}`;
        expect([where, o.totals.incomeOwed]).toEqual([where, round2(debts.reduce((a, b) => a + b, 0))]);
        expect([where, sum(o.arrears, (a) => a.owed)]).toEqual([where, o.totals.incomeOwed]);
        expect([where, viaOwedByMonth]).toEqual([where, o.totals.incomeOwed]);
        // each tenant's line is his own debt
        for (const [i, t] of db.tenants.entries()) {
          expect([where, t.name, owedOf(o, t.name) ?? 0]).toEqual([where, t.name, debts[i]]);
        }
        checked += db.tenants.length;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(400);
  });

  it('a view of an earlier year counts the months up to its December, a later year what is owed today', async () => {
    for (let seed = 1; seed <= 40; seed++) {
      const rand = mulberry32(1000 + seed);
      db.tenants = Array.from({ length: 5 }, (_, n) => randomTenant(rand, n));
      for (const c of [CLOCKS[1], CLOCKS[7], CLOCKS[11]]) {
        jest.setSystemTime(new Date(Date.UTC(c.y, c.m - 1, 15, 10)));
        const nowTerm = termOf(c.y, c.m);
        for (const view of [c.y - 2, c.y - 1, c.y + 1, c.y + 3]) {
          const end = Math.min(termOf(view, 12), nowTerm);
          const expected = round2(
            db.tenants.reduce(
              (s, t) =>
                s +
                [...leftByMonth(t.rents, nowTerm)]
                  .filter(([term]) => term <= end)
                  .reduce((a, [, v]) => a + v, 0),
              0
            )
          );
          const where = `seed ${seed}, clock ${c.m}/${c.y}, view ${view}`;
          const o = await overviewOf(view);
          expect([where, o.totals.incomeOwed]).toEqual([where, expected]);
          expect([where, sum(o.arrears, (a) => a.owed)]).toEqual([where, expected]);
        }
      }
    }
  });

  it('on the last month of the year every building and every owner holds the same owed part', async () => {
    // December: nothing is left to estimate, so what a bracket holds beyond what was
    // collected is what is owed
    for (let seed = 1; seed <= 15; seed++) {
      const rand = mulberry32(5000 + seed);
      db.tenants = Array.from({ length: 5 }, (_, n) => randomTenant(rand, n));
      db.buildings = buildingsFor(db.tenants);
      for (const year of [2026, 2027]) {
        jest.setSystemTime(new Date(Date.UTC(year, 11, 15, 10)));
        const o = await overviewOf(year);
        const where = `seed ${seed}, December ${year}`;
        expect([where, sum(o.perBuilding, bracketOwed)]).toEqual([where, o.totals.incomeOwed]);
        expect([where, sum(o.perOwner, ownerBracketOwed)]).toEqual([where, o.totals.incomeOwed]);
      }
    }
  });
});

// ── 4. buildings and owners ────────────────────────────────────────────────────────────
describe('per building and per owner', () => {
  it('the months that have not come are in the estimate once: lease to December 2027, 15/01/2027', async () => {
    db.tenants = [
      tenantOf({
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        begin: new Date('2026-09-01T00:00:00Z'),
        end: new Date('2027-12-31T00:00:00Z'),
        rents: rowsFor([2026, 9], [2027, 12])
      })
    ];
    db.buildings = buildingsFor(db.tenants);
    const o = await overviewOf(2027);
    expect(o.totals.incomeOwed).toBe(2500);
    // the estimate of February–December (11 × 500) is the only thing beyond what is owed
    expect(o.totals.projection.incomeEstimate).toBe(5500);
    expect(o.perBuilding).toHaveLength(1);
    expect(o.perBuilding[0].collected).toBe(0);
    expect(o.perBuilding[0].collectedProjected).toBe(2500 + 5500);
    // the sole owner holds the owed part plus the whole of his building's estimate
    expect(o.perOwner).toHaveLength(1);
    expect(o.perOwner[0].incomeProjected).toBe(8000);
    expect(o.perOwner[0].incomeProjected).toBe(o.perBuilding[0].collectedProjected);
  });

  it('a debt of the year before goes to the owners by the bill each month carried', async () => {
    // one tenant, two units: 600 in building 1 (owner ΑΛΦΑ), 400 in building 2 (ΑΛΦΑ 50, ΒΗΤΑ 50);
    // lease October 2026 – January 2027, nothing paid; today 15/01/2027
    db.tenants = [
      tenantOf({
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        properties: [
          { propertyId: 'bbbbbbbbbbbbbbbb0001', rent: 600, expenses: [] },
          { propertyId: 'bbbbbbbbbbbbbbbb0002', rent: 400, expenses: [] }
        ],
        end: new Date('2027-01-31T00:00:00Z'),
        rents: rowsFor([2026, 10], [2027, 1], { rent: 1000, bills: [600, 400] })
      })
    ];
    db.buildings = [
      {
        _id: 'cccccccccccccccc0001',
        realmId: REALM._id,
        name: 'ΚΤΙΡΙΟ ΑΛΦΑ',
        expenses: [],
        repairs: [],
        units: [
          {
            _id: 'dddddddddddddddd0001',
            propertyId: 'bbbbbbbbbbbbbbbb0001',
            isManaged: true,
            owners: [{ name: 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ', percentage: 100 }]
          }
        ]
      },
      {
        _id: 'cccccccccccccccc0002',
        realmId: REALM._id,
        name: 'ΚΤΙΡΙΟ ΒΗΤΑ',
        expenses: [],
        repairs: [],
        units: [
          {
            _id: 'dddddddddddddddd0002',
            propertyId: 'bbbbbbbbbbbbbbbb0002',
            isManaged: true,
            owners: [
              { name: 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ', percentage: 50 },
              { name: 'ΙΔΙΟΚΤΗΤΗΣ ΒΗΤΑ', percentage: 50 }
            ]
          }
        ]
      }
    ];
    const ownerOwed = (o, name) =>
      ownerBracketOwed(o.perOwner.find((p) => p.ownerName === name));
    const buildingOwed = (o, name) =>
      bracketOwed(o.perBuilding.find((b) => b.name === name));

    const y2027 = await overviewOf(2027);
    expect(y2027.totals.incomeOwed).toBe(4000);
    expect(y2027.totals.projection.incomeEstimate).toBe(0);
    // 60 % of every month's bill is the first unit's, 40 % the second's (half of it ΒΗΤΑ's)
    expect(ownerOwed(y2027, 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ')).toBe(3200);
    expect(ownerOwed(y2027, 'ΙΔΙΟΚΤΗΤΗΣ ΒΗΤΑ')).toBe(800);
    // a tenant's debt is a building's: his first building
    expect(buildingOwed(y2027, 'ΚΤΙΡΙΟ ΑΛΦΑ')).toBe(4000);
    expect(buildingOwed(y2027, 'ΚΤΙΡΙΟ ΒΗΤΑ')).toBe(0);

    const y2026 = await overviewOf(2026);
    expect(y2026.totals.incomeOwed).toBe(3000);
    expect(ownerOwed(y2026, 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ')).toBe(2400);
    expect(ownerOwed(y2026, 'ΙΔΙΟΚΤΗΤΗΣ ΒΗΤΑ')).toBe(600);
    expect(buildingOwed(y2026, 'ΚΤΙΡΙΟ ΑΛΦΑ')).toBe(3000);
  });

  it('last year\'s months go to the owners by what THEY billed, not by the rents the lease form holds now', async () => {
    // two apartments of different owners, 900 / 100; November and December unpaid; the lease
    // form then changes the rents to 100 / 900 from January, January unpaid; today 15/01/2027
    db.tenants = [
      tenantOf({
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        properties: [
          { propertyId: 'bbbbbbbbbbbbbbbb0001', rent: 100, expenses: [] },
          { propertyId: 'bbbbbbbbbbbbbbbb0002', rent: 900, expenses: [] }
        ],
        end: new Date('2027-01-31T00:00:00Z'),
        rents: rowsFor(
          [2026, 11],
          [2027, 1],
          { rent: 1000, bills: [900, 100] },
          { '2027-1': { bills: [100, 900] } }
        )
      })
    ];
    db.buildings = ['ΑΛΦΑ', 'ΒΗΤΑ'].map((name, i) => ({
      _id: `cccccccccccccccc000${i + 1}`,
      realmId: REALM._id,
      name: `ΚΤΙΡΙΟ ${name}`,
      expenses: [],
      repairs: [],
      units: [
        {
          _id: `dddddddddddddddd000${i + 1}`,
          propertyId: `bbbbbbbbbbbbbbbb000${i + 1}`,
          isManaged: true,
          owners: [{ name: `ΙΔΙΟΚΤΗΤΗΣ ${name}`, percentage: 100 }]
        }
      ]
    }));
    const ownerOwed = (o, name) =>
      ownerBracketOwed(o.perOwner.find((p) => p.ownerName === name));

    const y2027 = await overviewOf(2027);
    expect(y2027.totals.incomeOwed).toBe(3000);
    // ΑΛΦΑ: 900 + 900 + 100; ΒΗΤΑ: 100 + 100 + 900 (by today's rents it would be 300 / 2.700)
    expect(ownerOwed(y2027, 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ')).toBe(1900);
    expect(ownerOwed(y2027, 'ΙΔΙΟΚΤΗΤΗΣ ΒΗΤΑ')).toBe(1100);

    const y2026 = await overviewOf(2026);
    expect(y2026.totals.incomeOwed).toBe(2000);
    expect(ownerOwed(y2026, 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ')).toBe(1800);
    expect(ownerOwed(y2026, 'ΙΔΙΟΚΤΗΤΗΣ ΒΗΤΑ')).toBe(200);
  });
});

// ── 5. hostile input ───────────────────────────────────────────────────────────────────
describe('hostile ledgers', () => {
  it('no row up to now, rows only in the future, no rows at all: nothing is owed', async () => {
    db.tenants = [
      tenantOf({ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', rents: rowsFor([2027, 3], [2027, 12]) }),
      tenantOf({
        name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
        rents: rowsFor([2027, 3], [2027, 12], {}, { '2027-4': { pay: 500 } })
      }),
      tenantOf({ name: 'ΔΟΚΙΜΗ ΓΑΜΑ', rents: [] }),
      tenantOf({ name: 'ΔΟΚΙΜΗ ΔΕΛΤΑ', rents: undefined })
    ];
    const o = await overviewOf(2027);
    expect(o.totals.incomeOwed).toBe(0);
    expect(o.arrears).toEqual([]);
    expect(o.totals.income).toBe(500);
  });

  it('a term stored as text is read as the month it names', async () => {
    const rents = rowsFor([2026, 11], [2027, 1]).map((r) => ({
      ...r,
      term: String(r.term)
    }));
    db.tenants = [tenantOf({ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', rents })];
    db.buildings = buildingsFor(db.tenants);
    const o = await overviewOf(2027);
    expect(o.totals.incomeOwed).toBe(1500);
    expect(o.arrears).toEqual([{ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', owed: 1500 }]);
    // 1.500 owed + 5.500, his share of the eleven months to come
    expect(round2(ownerBracketOwed(o.perOwner[0]) - o.totals.projection.incomeEstimate)).toBe(1500);
    expect((await overviewOf(2026)).totals.incomeOwed).toBe(1000);
  });

  it('two rows of one month add up once, for the tenant, the building and the owner', async () => {
    const [nov, dec] = rowsFor([2026, 11], [2026, 12]);
    db.tenants = [
      tenantOf({
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        end: new Date('2026-12-31T00:00:00Z'),
        rents: [nov, dec, { ...dec }]
      })
    ];
    db.buildings = buildingsFor(db.tenants);
    const owedByTerm = M.owedByMonth(db.tenants[0].rents, termOf(2027, 1));
    const expected = round2([...owedByTerm.values()].reduce((a, b) => a + b, 0));
    expect(expected).toBeGreaterThan(0);
    const o = await overviewOf(2027);
    expect(o.totals.incomeOwed).toBe(expected);
    expect(o.arrears).toEqual([{ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', owed: expected }]);
    expect(bracketOwed(o.perBuilding[0])).toBe(expected);
    expect(ownerBracketOwed(o.perOwner[0])).toBe(expected);
  });

  it('a tenant terminated last year with debt still owes it: no row this year', async () => {
    setClock('2027-03-10T10:00:00Z');
    db.tenants = [
      tenantOf({
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        end: new Date('2026-12-31T00:00:00Z'),
        terminationDate: new Date('2026-12-31T00:00:00Z'),
        rents: rowsFor([2026, 8], [2026, 12], {}, { '2026-8': { pay: 500 } })
      })
    ];
    db.buildings = buildingsFor(db.tenants);
    const o = await overviewOf(2027);
    expect(o.totals.incomeOwed).toBe(2000);
    expect(o.arrears).toEqual([{ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', owed: 2000 }]);
    expect(bracketOwed(o.perBuilding[0])).toBe(2000);
    expect(ownerBracketOwed(o.perOwner[0])).toBe(2000);
    // what he paid last year is not this year's income
    expect(o.totals.income).toBe(0);
    expect(o.perOwner[0].income).toBe(0);
    // and in the view of the year he left: the same debt
    expect((await overviewOf(2026)).totals.incomeOwed).toBe(2000);
  });

  it('a year before any lease owes nothing; a year to come shows what is owed today', async () => {
    db.tenants = [
      tenantOf({ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', rents: rowsFor([2026, 9], [2027, 12]) })
    ];
    const before = await overviewOf(2019);
    expect(before.totals.incomeOwed).toBe(0);
    expect(before.arrears).toEqual([]);
    const future = await overviewOf(2030);
    expect(future.totals.incomeOwed).toBe(2500);
    expect(future.arrears).toEqual([{ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', owed: 2500 }]);
  });
});
