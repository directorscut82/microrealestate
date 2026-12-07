/* eslint-env node, jest */
/**
 * CLK — the figures that say «what has come» read Greece's clock, and a year that has not
 * started is all «to come».
 *
 * The api runs in UTC, the landlord lives in Greece: for the first two hours of a day (three in
 * summer) the server's day is yesterday, and on the 1st its month is last month. The figures
 * that count «the months that have come» cut at the ORGANISATION's month, but four reads beside
 * them took the server's: the overview's income estimate and its `isCurrentYear` (rows b, a),
 * `GET /dashboard` (row c) and the building card's rent bar (row d). On one screen February
 * counted as come AND as to come; the cards titled «Ενοίκια 2027» printed 2026's money.
 *
 * Every read is driven through its real handler against mocked collections, with the clock
 * moved by jest's fake timers (Date only). The process is made a UTC one (`utcProcess`) — the
 * host's own zone, which the gate leaves as it is, would otherwise make a read of the server's
 * LOCAL year agree with Greece's. Nothing here depends on the day the suite runs.
 */
import { jest } from '@jest/globals';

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

// The server's calendar is UTC: its local getters answer as the UTC ones do.
const LOCAL_GETTERS = [
  'FullYear',
  'Month',
  'Date',
  'Day',
  'Hours',
  'Minutes',
  'Seconds',
  'Milliseconds'
];
function utcProcess() {
  const proto = Date.prototype;
  const saved = LOCAL_GETTERS.map((g) => [g, proto[`get${g}`]]);
  const offset = proto.getTimezoneOffset;
  for (const g of LOCAL_GETTERS) proto[`get${g}`] = proto[`getUTC${g}`];
  proto.getTimezoneOffset = () => 0;
  return () => {
    for (const [g, fn] of saved) proto[`get${g}`] = fn;
    proto.getTimezoneOffset = offset;
  };
}

const REALM = { _id: 'aaaaaaaaaaaaaaaaaaaa0001', locale: 'en', currency: 'EUR' };
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const round2 = (n) => Math.round(n * 100) / 100;
const hex = (n) => n.toString(16).padStart(4, '0');
const A = 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ';

// ── the organisation: one building, two units, two tenants ─────────────────────────────
// T1 rents ΟΔΟΣ ΑΛΦΑ 1 at 500 from 2025 to 2029. 2026 paid in full; January 2027 paid 200.
// T2 rents ΟΔΟΣ ΑΛΦΑ 2 at 400 until 31/01/2027. 2026 paid in full; January 2027 not paid.
// The owner has one fixed expense of 100 a month in 2027 (nothing in 2026).
const PID1 = `bbbbbbbbbbbbbbbb${hex(1)}`;
const PID2 = `bbbbbbbbbbbbbbbb${hex(2)}`;
const BID = `cccccccccccccccc${hex(1)}`;
const EID = `eeeeeeeeeeeeeeee${hex(1)}`;

const paidOn = (year, month) => `05/${String(month).padStart(2, '0')}/${year}`;
// [from, to] inclusive as [year, month]; `paid(year, month)` is what the month's page records
function ledgerOf(from, to, rent, paid) {
  let balance = 0;
  const rows = [];
  for (let i = from[0] * 12 + from[1] - 1; i <= to[0] * 12 + to[1] - 1; i++) {
    const year = Math.floor(i / 12);
    const month = (i % 12) + 1;
    const grandTotal = round2(rent + balance);
    const payment = paid(year, month);
    rows.push({
      term: termOf(year, month),
      total: {
        preTaxAmount: rent,
        charges: 0,
        vat: 0,
        balance,
        grandTotal,
        payment
      },
      preTaxAmounts: [{ amount: rent }],
      charges: [],
      payments: payment
        ? [
            {
              date: paidOn(year, month),
              type: 'cash',
              amount: payment,
              reference: ''
            }
          ]
        : []
    });
    balance = round2(grandTotal - payment);
  }
  return rows;
}

const T1 = {
  _id: `aaaaaaaaaaaaaaaa${hex(1)}`,
  realmId: REALM._id,
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  beginDate: new Date('2025-01-01T00:00:00Z'),
  endDate: new Date('2029-12-31T00:00:00Z'),
  properties: [{ propertyId: PID1, rent: 500, expenses: [] }],
  rents: ledgerOf([2026, 1], [2027, 12], 500, (y) => (y === 2026 ? 500 : 0))
};
// January 2027: 200 paid
T1.rents.find((r) => r.term === termOf(2027, 1)).total.payment = 200;
T1.rents.find((r) => r.term === termOf(2027, 1)).payments = [
  { date: paidOn(2027, 1), type: 'cash', amount: 200, reference: '' }
];
const T2 = {
  _id: `aaaaaaaaaaaaaaaa${hex(2)}`,
  realmId: REALM._id,
  name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
  beginDate: new Date('2026-02-01T00:00:00Z'),
  endDate: new Date('2027-01-31T00:00:00Z'),
  properties: [{ propertyId: PID2, rent: 400, expenses: [] }],
  rents: ledgerOf([2026, 2], [2027, 1], 400, (y) => (y === 2026 ? 400 : 0))
};

const building = () => ({
  _id: BID,
  realmId: REALM._id,
  name: 'ΚΤΙΡΙΟ ΑΛΦΑ',
  expenses: [
    {
      _id: EID,
      name: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
      type: 'other',
      isVariable: false,
      isRecurring: true,
      allocationMethod: 'equal',
      startTerm: termOf(2027, 1),
      endTerm: termOf(2027, 12),
      trackOwnerExpense: true,
      amount: 100,
      ownerAmount: 100
    }
  ],
  repairs: [],
  ownerMonthlyExpenses: [],
  units: [PID1, PID2].map((propertyId, i) => ({
    _id: `dddddddddddddddd${hex(i + 1)}`,
    propertyId,
    isManaged: true,
    monthlyCharges: [],
    owners: [{ name: A, percentage: 100 }]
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
// What the pipelines ask for: `rents` of the years its filter names, `ledger` the whole ledger.
const yearsIn = (cond) =>
  new Set(
    (JSON.stringify(cond ?? {}).match(/"(?:19|20)\d\d"/g) || []).map((s) =>
      s.slice(1, -1)
    )
  );
function aggregate(pipeline) {
  const project = pipeline.find((s) => s.$project)?.$project || {};
  const years = yearsIn(project.rents?.$filter?.cond);
  return db.tenants.map((t) => ({
    ...t,
    ledger: t.rents,
    rents: years.size
      ? t.rents.filter((r) => years.has(String(r.term).slice(0, 4)))
      : t.rents
  }));
}

const M = {};
// The managers, loaded for an organisation whose zone is `zone` (the default when undefined).
async function load(zone) {
  if (zone === undefined) delete process.env.ORG_TIMEZONE;
  else process.env.ORG_TIMEZONE = zone;
  jest.resetModules();
  const i18n = (await import('i18n')).default;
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
        countDocuments: async () => 2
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
  M.projection = BuildingProjection;
  M.dashboard = await import('../managers/dashboardmanager.js');
  M.building = await import('../managers/buildingmanager.js');
}

let restoreProcess;
beforeAll(() => {
  restoreProcess = utcProcess();
});
afterAll(() => {
  jest.useRealTimers();
  restoreProcess();
  delete process.env.ORG_TIMEZONE;
});
beforeEach(() => {
  db = { tenants: [T1, T2], buildings: [building()] };
});
afterEach(() => {
  jest.useRealTimers();
});

const answer = async (handler, req) => {
  const res = {
    json: jest.fn(),
    send: jest.fn(),
    header: jest.fn(),
    status: jest.fn()
  };
  res.header.mockReturnValue(res);
  res.status.mockReturnValue(res);
  await handler({ realm: REALM, params: {}, query: {}, ...req }, res);
  return res.json.mock.calls[0][0];
};
const overviewOf = (year) =>
  answer(M.dashboard.overview, { params: { year: String(year) } });
const dashboardOf = () => answer(M.dashboard.all, {});
const cardOf = () => answer(M.building.one, { params: { id: BID } });

/** Every answer the four reads give, for the clock set by the caller. */
async function figures(years) {
  const ov = {};
  for (const y of years) ov[y] = await overviewOf(y);
  return { dashboard: await dashboardOf(), overview: ov, card: await cardOf() };
}
const incomeEstimate = (o) => o.totals.projection.incomeEstimate;

// ── 1. the process is the server: UTC ──────────────────────────────────────────────────
describe('the harness', () => {
  it('the process is in UTC: 00:30 on 01/01/2027 in Athens is 22:30 on 31/12/2026 here', () => {
    setClock('2026-12-31T22:30:00Z');
    expect(new Date().getFullYear()).toBe(2026);
    expect(new Date().getMonth()).toBe(11);
    expect(new Date().getHours()).toBe(22);
    expect(new Date().getTimezoneOffset()).toBe(0);
  });
});

// ── 2. the same day, two hours, one set of answers ─────────────────────────────────────
// [label, the moments of one Athens day: 00:30 first, 10:00 last, the year of the day,
//  income estimate of its overview, the months it still has to come]
const DAYS = [
  {
    label: '01/01/2027 (winter, UTC+2)',
    moments: ['2026-12-31T22:30:00Z', '2027-01-01T08:00:00Z'],
    year: 2027,
    // T1 11 months (Feb–Dec); T2's only month of 2027 is January: come
    estimate: 5500
  },
  {
    label: '01/02/2027 (winter, UTC+2)',
    moments: ['2027-01-31T22:30:00Z', '2027-02-01T08:00:00Z'],
    year: 2027,
    estimate: 5000
  },
  {
    label: '01/07/2027 (summer, UTC+3): 00:30, 02:30, 10:00',
    moments: [
      '2027-06-30T21:30:00Z',
      '2027-06-30T23:30:00Z',
      '2027-07-01T07:00:00Z'
    ],
    year: 2027,
    // July has come: T1's Aug–Dec, 5 months
    estimate: 2500
  }
];

describe('the organisation in Athens (ORG_TIMEZONE unset)', () => {
  beforeAll(async () => {
    await load();
  });

  describe.each(DAYS)('$label', ({ moments, year, estimate }) => {
    it('every answer of the day is the same at every hour of it (rows a, b, c, d)', async () => {
      const answers = [];
      for (const at of moments) {
        setClock(at);
        answers.push(await figures([year - 1, year]));
      }
      const last = answers[answers.length - 1];
      for (const early of answers.slice(0, -1)) {
        expect(early.overview).toEqual(last.overview);
        expect(early.dashboard).toEqual(last.dashboard);
        expect(early.card).toEqual(last.card);
      }
    });

    it('row b: the income estimate is the rent of the months still to come, at every hour', async () => {
      for (const at of moments) {
        setClock(at);
        expect(incomeEstimate(await overviewOf(year))).toBe(estimate);
      }
    });

    it('row a: the year of the day is the current one, the year before is not, at every hour', async () => {
      for (const at of moments) {
        setClock(at);
        expect((await overviewOf(year)).isCurrentYear).toBe(true);
        expect((await overviewOf(year - 1)).isCurrentYear).toBe(false);
        expect((await overviewOf(year + 1)).isCurrentYear).toBe(false);
      }
    });
  });

  describe('01/01/2027', () => {
    const [night, morning] = DAYS[0].moments;

    it('row c: the dashboard of 00:30 is the dashboard of 2027 — its year, its expenses, its top unpaid, its 30 days', async () => {
      for (const at of [night, morning]) {
        setClock(at);
        const d = await dashboardOf();
        // 2027's payments (T1's 200 in January), not 2026's 6.000 + 4.400
        expect(d.overview.totalYearRevenues).toBe(200);
        // the owner's 100 a month for the twelve months of 2027
        expect(d.overview.totalYearExpenses).toBe(1200);
        expect(d.revenues.map((r) => r.month)).toEqual(
          Array.from({ length: 12 }, (_, i) => `${String(i + 1).padStart(2, '0')}2027`)
        );
        // January's rent: T2 400 (nothing paid), T1 300 (200 of 500 paid)
        expect(d.topUnpaid.map((t) => t.balance)).toEqual([400, 300]);
        // the lease that ends on 31/01 is 30 days away, inside the 30-day horizon
        expect(d.expiries.leases.map((l) => l.daysLeft)).toEqual([30]);
      }
    });

    it('row d: the rent bar of the building card counts the payments of 2027', async () => {
      for (const at of [night, morning]) {
        setClock(at);
        const c = await cardOf();
        expect(c.tenantRentYTD.collected).toBe(200);
      }
    });

    it('the view of 2026 has nothing to come, and 2027 is the current year', async () => {
      setClock(night);
      const y2026 = await overviewOf(2026);
      expect(incomeEstimate(y2026)).toBe(0);
      expect(y2026.isCurrentYear).toBe(false);
    });
  });

  describe('01/02/2027: February is come or to come, never both', () => {
    const [night, morning] = DAYS[1].moments;
    it('00:30 and 10:00 hold February in «owed» and not in the estimate', async () => {
      for (const at of [night, morning]) {
        setClock(at);
        const o = await overviewOf(2027);
        // 12 months of T1 = 6.000; January and February have come (1.000), 10 months remain
        expect(incomeEstimate(o)).toBe(5000);
        expect(o.isCurrentYear).toBe(true);
      }
    });
  });

  // A lease's end is a day (UTC midnight); «today» is a moment of the day. Compared by the day, a
  // lease that ends today is listed at every hour of it.
  describe('the lease-expiry list of GET /dashboard is compared by the day', () => {
    const leaseEnding = (n, name, end) => ({
      ...T2,
      _id: `aaaaaaaaaaaaaaaa${hex(10 + n)}`,
      name,
      endDate: new Date(`${end}T00:00:00Z`),
      properties: [
        { propertyId: `bbbbbbbbbbbbbbbb${hex(10 + n)}`, rent: 0, expenses: [] }
      ],
      rents: []
    });

    it('on 31/01/2027, at 10:00 and at 23:30: the lease that ends today (0 days) and the one in 30 days are listed, the one in 31 is not', async () => {
      db.tenants = [
        leaseEnding(1, 'ΔΟΚΙΜΗ ΓΑΜΑ', '2027-01-31'),
        leaseEnding(2, 'ΔΟΚΙΜΗ ΔΕΛΤΑ', '2027-03-02'),
        leaseEnding(3, 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ', '2027-03-03')
      ];
      for (const at of ['2027-01-31T08:00:00Z', '2027-01-31T21:30:00Z']) {
        setClock(at);
        const d = await dashboardOf();
        expect(d.expiries.leases.map((l) => [l.name, l.daysLeft])).toEqual([
          ['ΔΟΚΙΜΗ ΓΑΜΑ', 0],
          ['ΔΟΚΙΜΗ ΔΕΛΤΑ', 30]
        ]);
      }
    });
  });

  // ── a year that has not started is all «to come»; a year gone has nothing to come ─────
  describe('the year of the view against the clock', () => {
    it('a view of next year: the estimate is the rent of that year\'s active months (T1 12 × 500)', async () => {
      setClock('2027-01-15T10:00:00Z');
      expect(incomeEstimate(await overviewOf(2028))).toBe(6000);
    });

    it('a view of 2027 opened in December 2026: T1 12 × 500 + T2 1 × 400, none of them come', async () => {
      setClock('2026-12-15T10:00:00Z');
      const o = await overviewOf(2027);
      expect(incomeEstimate(o)).toBe(6400);
      expect(o.isCurrentYear).toBe(false);
    });

    it('the estimate sits on the building and on the owner too: the totals are the sum of both', async () => {
      setClock('2026-12-15T10:00:00Z');
      const o = await overviewOf(2027);
      const sumOf = (list, pick) => round2(list.reduce((s, x) => s + pick(x), 0));
      expect(sumOf(o.perBuilding, (b) => b.collectedProjected - b.collected)).toBe(6400);
      expect(sumOf(o.perOwner, (p) => p.incomeProjected - p.income)).toBe(6400);
    });

    it('a view of last year has no estimate', async () => {
      setClock('2027-01-15T10:00:00Z');
      expect(incomeEstimate(await overviewOf(2026))).toBe(0);
    });

    it('a year far ahead and a year far back: finite figures, an estimate only where a lease is active', async () => {
      setClock('2027-01-15T10:00:00Z');
      for (const y of [1990, 2100, 9999]) {
        const o = await overviewOf(y);
        expect(Number.isFinite(incomeEstimate(o))).toBe(true);
        expect(incomeEstimate(o)).toBe(0);
        expect(o.isCurrentYear).toBe(false);
      }
    });
  });
});

// ── 3. an organisation in UTC: both clocks agree, nothing changes ──────────────────────
describe('the organisation in UTC (ORG_TIMEZONE=UTC)', () => {
  beforeAll(async () => {
    await load('UTC');
  });

  it('22:30 UTC on 31/12/2026 is still 2026 for every read, as the server says', async () => {
    setClock('2026-12-31T22:30:00Z');
    const f = await figures([2026, 2027]);
    expect(f.overview[2026].isCurrentYear).toBe(true);
    expect(f.overview[2027].isCurrentYear).toBe(false);
    // 2027 has not started: all of it is to come (T1 12 × 500 + T2 1 × 400)
    expect(incomeEstimate(f.overview[2027])).toBe(6400);
    expect(incomeEstimate(f.overview[2026])).toBe(0);
    // the dashboard of 2026: its payments, its months
    expect(f.dashboard.overview.totalYearRevenues).toBe(10400);
    expect(f.dashboard.overview.totalYearExpenses).toBe(0);
    expect(f.dashboard.revenues[0].month).toBe('012026');
    // the rent bar: 2026's payments
    expect(f.card.tenantRentYTD.collected).toBe(10400);
  });
});

// ── 4. the rule of the projection, on its own ──────────────────────────────────────────
describe('computeBuildingProjection: the months that have elapsed', () => {
  const tenants = new Map([
    [PID1, { rent: 500, expenses: [], beginDate: '01/01/2025', endDate: '31/12/2029' }],
    [PID2, { rent: 400, expenses: [], beginDate: '01/02/2026', endDate: '31/01/2027' }]
  ]);
  // an owner expense of 100 a month that has been running since 2026
  const fixed = {
    _id: EID,
    name: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
    isRecurring: true,
    isVariable: false,
    allocationMethod: 'equal',
    startTerm: termOf(2026, 1),
    trackOwnerExpense: true,
    amount: 100,
    ownerAmount: 100
  };
  const b = {
    units: [{ propertyId: PID1 }, { propertyId: PID2 }],
    expenses: [fixed],
    ownerMonthlyExpenses: []
  };
  const run = (year, nowYm) =>
    M.projection.computeBuildingProjection(b, tenants, year, nowYm);

  beforeAll(async () => {
    await load();
  });

  it('the clock\'s own year: the months up to the clock\'s month have elapsed (as before)', () => {
    const r = run(2027, { year: 2027, month: 4 });
    // T1 8 months to come (May–Dec); T2's only month (January) has come
    expect(r.annualIncomeProjected).toBe(4000);
    expect(r.fixedOwnerRemaining).toBe(800);
    expect(r.annualOwnerExpensesProjected).toBe(800);
    expect(r.annualIncome).toBe(6400);
  });

  it('a year after the clock\'s: no month has elapsed, every active month is to come', () => {
    // the expense runs since 01/2026, so it is in the clock's term for both
    for (const nowYm of [
      { year: 2026, month: 12 },
      { year: 2026, month: 1 }
    ]) {
      const r = run(2027, nowYm);
      expect(r.annualIncomeProjected).toBe(6400);
      expect(r.fixedOwnerRemaining).toBe(1200);
      expect(r.annualOwnerExpensesProjected).toBe(1200);
      expect(r.annualIncome).toBe(6400);
      expect(r.annualOwnerExpenses).toBe(1200);
    }
    // however far ahead the view is
    expect(run(2027, { year: 2020, month: 6 }).annualIncomeProjected).toBe(6400);
    expect(run(2099, { year: 2026, month: 12 }).annualIncomeProjected).toBe(0);
  });

  it('a year before the clock\'s: all twelve have elapsed, nothing is to come (as before)', () => {
    for (const nowYm of [
      { year: 2027, month: 1 },
      { year: 2030, month: 12 }
    ]) {
      const r = run(2026, nowYm);
      expect(r.annualIncomeProjected).toBe(0);
      expect(r.fixedOwnerRemaining).toBe(0);
      expect(r.annualOwnerExpensesProjected).toBe(0);
    }
  });

  it('a lease that starts inside the year: its months are to come in the year ahead, from its first month on', () => {
    const late = new Map([
      [PID1, { rent: 500, expenses: [], beginDate: '01/09/2027', endDate: '31/12/2029' }]
    ]);
    const only = { units: [{ propertyId: PID1 }], expenses: [], ownerMonthlyExpenses: [] };
    expect(
      M.projection.computeBuildingProjection(only, late, 2027, { year: 2026, month: 12 })
        .annualIncomeProjected
    ).toBe(2000);
    expect(
      M.projection.computeBuildingProjection(only, late, 2027, { year: 2027, month: 10 })
        .annualIncomeProjected
    ).toBe(1000);
  });
});
