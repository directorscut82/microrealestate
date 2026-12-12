/* eslint-env node, jest */
/**
 * SM1 · B — lists ordered by ONE figure keep a fixed order among rows that have the same figure.
 *
 * Several lists of the dashboard and the overview are sorted by a single number and nothing else,
 * so two rows with the same number came out in whatever order the database returned them (three
 * leases ending the same day, swapped between two loads). Each list below is driven through its
 * real handler with the SAME rows fed in different input orders — forward, reversed, rotated,
 * shuffled — and must answer the same, in this order: the number as before, then the row's name
 * (plain string comparison), then its id as text where the row carries one. The rows that differ
 * on the number are where they were.
 *
 * The collections are mocked; so is the per-building owner-expense engine of buildingmanager, to
 * hand the overview the exact lines whose totals tie. Synthetic data only.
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

const REALM = {
  _id: 'aaaaaaaaaaaaaaaaaaaa0001',
  locale: 'en',
  currency: 'EUR'
};
const hex = (n) => n.toString(16).padStart(4, '0');
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const round2 = (n) => Math.round(n * 100) / 100;
const owner = (x) => `ΙΔΙΟΚΤΗΤΗΣ ${x}`;

// ── the collections ─────────────────────────────────────────────────────────────────────
const state = { tenants: [], buildings: [], properties: [], eksoda: new Map() };
const query = (v) => {
  const p = Promise.resolve(v);
  p.lean = async () => v;
  p.select = () => query(v);
  p.sort = () => query(v);
  p.limit = () => query(v);
  return p;
};
const noEksoda = () => ({
  owedByTerm: new Map(),
  paidByTerm: new Map(),
  owedByKind: new Map(),
  detailByTerm: new Map()
});
// The lines the owner-expense engine hands the overview for one month of one building
const eksodaOf = (lines, term = termOf(2027, 2)) => ({
  owedByTerm: new Map([[term, round2(lines.reduce((s, l) => s + l.owed, 0))]]),
  paidByTerm: new Map(),
  owedByKind: new Map(),
  detailByTerm: new Map([[term, lines]])
});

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
        aggregate: async () =>
          state.tenants.map((t) => ({ ...t, ledger: t.rents })),
        find: () => query(state.tenants),
        findOne: () => query(null),
        exists: async () => null
      },
      Building: {
        find: () => query(state.buildings),
        findOne: () => query(state.buildings[0] ?? null)
      },
      Property: {
        find: () => query(state.properties),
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
  jest.unstable_mockModule('../managers/buildingmanager.js', () => ({
    computeOwnerEksodaByMonth: async (_realmId, b) =>
      state.eksoda.get(String(b._id)) ?? noEksoda(),
    computeVariableEstimate: async () => ({
      total: 0,
      byExpense: new Map(),
      lines: []
    })
  }));
  M.dashboard = await import('../managers/dashboardmanager.js');
});

beforeEach(() => {
  setClock('2027-06-15T10:00:00Z');
  state.tenants = [];
  state.buildings = [];
  state.properties = [];
  state.eksoda = new Map();
});
afterAll(() => {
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
const dashboardOf = () => answer(M.dashboard.all, {});
const overviewOf = () =>
  answer(M.dashboard.overview, { params: { year: '2027' } });

// ── the same rows in different input orders ─────────────────────────────────────────────
const seeded = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const shuffled = (list, seed) => {
  const r = seeded(seed);
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
};
const rotated = (list, by) => [...list.slice(by), ...list.slice(0, by)];
const ORDERS = [
  (l) => l,
  (l) => [...l].reverse(),
  (l) => rotated(l, 1),
  (l) => rotated(l, Math.floor(l.length / 2)),
  (l) => shuffled(l, 11),
  (l) => shuffled(l, 29),
  (l) => shuffled(l, 71)
];
/** Feeds `rows` in every order to `put`, reads the list each time; all the answers must be one. */
async function inEveryOrder(rows, put, read) {
  const answers = [];
  for (const order of ORDERS) {
    put(order(rows));
    answers.push(await read());
  }
  for (const other of answers.slice(1)) expect(other).toEqual(answers[0]);
  return answers[0];
}

// ── the data ────────────────────────────────────────────────────────────────────────────
// A tenant of one property with a ledger of 2027; `paidThrough` months are paid in full.
function tenantOf({
  n,
  name,
  pid,
  rent = 500,
  paidThrough = 0,
  endDate = '2029-12-31',
  ...extra
}) {
  const rents = [];
  let balance = 0;
  for (let m = 1; m <= 12; m++) {
    const grandTotal = round2(rent + balance);
    const payment = m <= paidThrough ? grandTotal : 0;
    rents.push({
      term: termOf(2027, m),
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
        ? [{ date: '05/01/2027', type: 'cash', amount: payment, reference: '' }]
        : []
    });
    balance = round2(grandTotal - payment);
  }
  return {
    _id: `aaaaaaaaaaaaaaaa${hex(n)}`,
    realmId: REALM._id,
    name,
    beginDate: new Date('2025-01-01T00:00:00Z'),
    endDate: new Date(`${endDate}T00:00:00Z`),
    properties: [{ propertyId: pid, rent, expenses: [] }],
    rents,
    ...extra
  };
}
const pid = (n) => `bbbbbbbbbbbbbbbb${hex(n)}`;
const bid = (n) => `cccccccccccccccc${hex(n)}`;
const building = (n, name, units = [], extra = {}) => ({
  _id: bid(n),
  realmId: REALM._id,
  name,
  expenses: [],
  repairs: [],
  ownerMonthlyExpenses: [],
  units: units.map(([propertyId, ownerName], i) => ({
    _id: `dddddddddddddddd${hex(n * 10 + i)}`,
    propertyId,
    isManaged: true,
    monthlyCharges: [],
    owners: [{ name: ownerName, percentage: 100 }]
  })),
  ...extra
});

describe('the harness', () => {
  it('feeds the rows in orders that really differ', () => {
    const rows = [1, 2, 3, 4, 5, 6];
    const seen = new Set(ORDERS.map((o) => o(rows).join()));
    expect(seen.size).toBeGreaterThanOrEqual(5);
  });
});

// ── ≈473 · the top five unpaid: biggest debt first ──────────────────────────────────────
describe('GET /dashboard · topUnpaid', () => {
  // seven tenants owe the same 3.000 (June's rent and the five months before it); one owes
  // more, one less; two of them carry the same name
  const NAMES = ['ΑΛΦΑ', 'ΑΛΦΑ', 'ΒΗΤΑ', 'ΓΑΜΑ', 'ΔΕΛΤΑ', 'ΕΨΙΛΟΝ', 'ΖΗΤΑ'];
  const rows = [
    ...NAMES.map((x, i) =>
      tenantOf({ n: i + 1, name: `ΔΟΚΙΜΗ ${x}`, pid: pid(i + 1) })
    ),
    tenantOf({ n: 8, name: 'ΔΟΚΙΜΗ ΗΤΑ', pid: pid(8), rent: 900 }),
    tenantOf({ n: 9, name: 'ΔΟΚΙΜΗ ΘΗΤΑ', pid: pid(9), rent: 100 })
  ];

  it('rows with the same debt: by name, then by id; the bigger debt is first, the cut at five is the same', async () => {
    const got = await inEveryOrder(
      rows,
      (list) => (state.tenants = list),
      async () =>
        (await dashboardOf()).topUnpaid.map((r) => [
          r.tenant.name,
          r.tenant._id,
          r.balance
        ])
    );
    expect(got).toEqual([
      ['ΔΟΚΙΜΗ ΗΤΑ', `aaaaaaaaaaaaaaaa${hex(8)}`, 5400],
      ['ΔΟΚΙΜΗ ΑΛΦΑ', `aaaaaaaaaaaaaaaa${hex(1)}`, 3000],
      ['ΔΟΚΙΜΗ ΑΛΦΑ', `aaaaaaaaaaaaaaaa${hex(2)}`, 3000],
      ['ΔΟΚΙΜΗ ΒΗΤΑ', `aaaaaaaaaaaaaaaa${hex(3)}`, 3000],
      ['ΔΟΚΙΜΗ ΓΑΜΑ', `aaaaaaaaaaaaaaaa${hex(4)}`, 3000]
    ]);
  });
});

// ── ≈873, ≈915 · what expires in the next days: the nearest first ───────────────────────
describe('GET /dashboard · expiries', () => {
  const lease = (n, name, endDate) => ({
    _id: `aaaaaaaaaaaaaaaa${hex(n)}`,
    realmId: REALM._id,
    name,
    endDate: new Date(`${endDate}T00:00:00Z`),
    properties: [{ propertyId: pid(n) }],
    rents: []
  });

  it('≈873 leases ending the same day: by name, then by tenant id; the others are where they were', async () => {
    const rows = [
      lease(1, 'ΔΟΚΙΜΗ ΓΑΜΑ', '2027-06-30'),
      lease(2, 'ΔΟΚΙΜΗ ΑΛΦΑ', '2027-06-30'),
      lease(3, 'ΔΟΚΙΜΗ ΑΛΦΑ', '2027-06-30'),
      lease(4, 'ΔΟΚΙΜΗ ΒΗΤΑ', '2027-06-30'),
      lease(5, 'ΔΟΚΙΜΗ ΔΕΛΤΑ', '2027-07-10'),
      lease(6, 'ΔΟΚΙΜΗ ΒΗΤΑ', '2027-07-10'),
      lease(7, 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ', '2027-06-20'),
      // a row with no name compares as the empty string: first among its day, and nothing throws
      lease(8, undefined, '2027-06-30')
    ];
    const got = await inEveryOrder(
      rows,
      (list) => (state.tenants = list),
      async () =>
        (await dashboardOf()).expiries.leases.map((l) => [
          l.name,
          l.tenantId,
          l.daysLeft
        ])
    );
    const id = (n) => `aaaaaaaaaaaaaaaa${hex(n)}`;
    expect(got).toEqual([
      ['ΔΟΚΙΜΗ ΕΨΙΛΟΝ', id(7), 5],
      [undefined, id(8), 15],
      ['ΔΟΚΙΜΗ ΑΛΦΑ', id(2), 15],
      ['ΔΟΚΙΜΗ ΑΛΦΑ', id(3), 15],
      ['ΔΟΚΙΜΗ ΒΗΤΑ', id(4), 15],
      ['ΔΟΚΙΜΗ ΓΑΜΑ', id(1), 15],
      ['ΔΟΚΙΜΗ ΒΗΤΑ', id(6), 25],
      ['ΔΟΚΙΜΗ ΔΕΛΤΑ', id(5), 25]
    ]);
  });

  const cert = (n, name, issueDate) => ({
    _id: `bbbbbbbbbbbbbbbb${hex(n)}`,
    name,
    energyCertificate: { issueDate: new Date(`${issueDate}T00:00:00Z`) }
  });

  it('≈915 certificates expiring the same day: by name, then by property id; the others are where they were', async () => {
    // issued five years before the day they expire
    const rows = [
      cert(1, 'ΟΔΟΣ ΓΑΜΑ 1', '2022-07-01'),
      cert(2, 'ΟΔΟΣ ΑΛΦΑ 1', '2022-07-01'),
      cert(3, 'ΟΔΟΣ ΒΗΤΑ 1', '2022-07-01'),
      cert(4, 'ΟΔΟΣ ΒΗΤΑ 1', '2022-07-01'),
      cert(5, 'ΟΔΟΣ ΑΛΦΑ 2', '2022-08-01'),
      cert(6, 'ΟΔΟΣ ΒΗΤΑ 2', '2022-08-01'),
      cert(7, 'ΟΔΟΣ ΔΕΛΤΑ 1', '2022-06-20'),
      cert(8, undefined, '2022-07-01')
    ];
    const got = await inEveryOrder(
      rows,
      (list) => (state.properties = list),
      async () =>
        (await dashboardOf()).expiries.energyCertificates.map((c) => [
          c.name,
          c.propertyId,
          c.daysLeft
        ])
    );
    const id = (n) => `bbbbbbbbbbbbbbbb${hex(n)}`;
    expect(got).toEqual([
      ['ΟΔΟΣ ΔΕΛΤΑ 1', id(7), 5],
      [undefined, id(8), 16],
      ['ΟΔΟΣ ΑΛΦΑ 1', id(2), 16],
      ['ΟΔΟΣ ΒΗΤΑ 1', id(3), 16],
      ['ΟΔΟΣ ΒΗΤΑ 1', id(4), 16],
      ['ΟΔΟΣ ΓΑΜΑ 1', id(1), 16],
      ['ΟΔΟΣ ΑΛΦΑ 2', id(5), 47],
      ['ΟΔΟΣ ΒΗΤΑ 2', id(6), 47]
    ]);
  });
});

// ── ≈1098 · the lines of a month's expense tooltip: the biggest owed first ──────────────
describe('GET /dashboard · expenses[].breakdown', () => {
  const line = (ownerName, category, label, owed) => ({
    ownerName,
    category,
    label,
    owed,
    paid: 0
  });

  it('lines with the same amount owed: by label, building, owner, category; the bigger amount is first', async () => {
    // two buildings, each with its own lines of February 2027
    const north = {
      b: building(1, 'ΚΤΙΡΙΟ ΒΗΤΑ'),
      lines: [
        line(owner('ΒΗΤΑ'), 'water', 'ΝΕΡΟ', 100),
        line(owner('ΑΛΦΑ'), 'electricity', 'ΡΕΥΜΑ', 100),
        line(owner('ΑΛΦΑ'), 'water', 'ΝΕΡΟ', 100),
        line(owner('ΑΛΦΑ'), 'cleaning', 'ΚΑΘΑΡΙΟΤΗΤΑ', 250)
      ]
    };
    const south = {
      b: building(2, 'ΚΤΙΡΙΟ ΑΛΦΑ'),
      lines: [
        line(owner('ΒΗΤΑ'), 'water', 'ΝΕΡΟ', 100),
        line(owner('ΓΑΜΑ'), 'water', 'ΝΕΡΟ', 100),
        line(owner('ΑΛΦΑ'), 'water', 'ΝΕΡΟ', 100),
        line(owner('ΑΛΦΑ'), 'heating', 'ΝΕΡΟ', 100)
      ]
    };
    const got = await inEveryOrder(
      [north, south],
      (list) => {
        // the order of the buildings, and the order of the lines inside each
        state.buildings = list.map((r) => r.b);
        state.eksoda = new Map(
          list.map((r, i) => [
            r.b._id,
            eksodaOf(ORDERS[(i + 3) % ORDERS.length](r.lines))
          ])
        );
      },
      async () => {
        const feb = (await dashboardOf()).expenses.find(
          (m) => m.month === '022027'
        );
        return feb.breakdown.map((l) => [
          l.label,
          l.buildingName,
          l.ownerName,
          l.category,
          l.owed
        ]);
      }
    );
    expect(got).toEqual([
      ['ΚΑΘΑΡΙΟΤΗΤΑ', 'ΚΤΙΡΙΟ ΒΗΤΑ', owner('ΑΛΦΑ'), 'cleaning', 250],
      ['ΝΕΡΟ', 'ΚΤΙΡΙΟ ΑΛΦΑ', owner('ΑΛΦΑ'), 'heating', 100],
      ['ΝΕΡΟ', 'ΚΤΙΡΙΟ ΑΛΦΑ', owner('ΑΛΦΑ'), 'water', 100],
      ['ΝΕΡΟ', 'ΚΤΙΡΙΟ ΑΛΦΑ', owner('ΒΗΤΑ'), 'water', 100],
      ['ΝΕΡΟ', 'ΚΤΙΡΙΟ ΑΛΦΑ', owner('ΓΑΜΑ'), 'water', 100],
      ['ΝΕΡΟ', 'ΚΤΙΡΙΟ ΒΗΤΑ', owner('ΑΛΦΑ'), 'water', 100],
      ['ΝΕΡΟ', 'ΚΤΙΡΙΟ ΒΗΤΑ', owner('ΒΗΤΑ'), 'water', 100],
      ['ΡΕΥΜΑ', 'ΚΤΙΡΙΟ ΒΗΤΑ', owner('ΑΛΦΑ'), 'electricity', 100]
    ]);
  });
});

// ── the overview ────────────────────────────────────────────────────────────────────────
describe('GET /dashboard/overview/2027', () => {
  it('≈1562 repair cost by building: the dearest first, equal costs by building name', async () => {
    const repair = (cost) => ({
      status: 'planned',
      urgency: 'normal',
      actualCost: cost
    });
    const rows = [
      building(1, 'ΚΤΙΡΙΟ ΓΑΜΑ', [], { repairs: [repair(1000)] }),
      building(2, 'ΚΤΙΡΙΟ ΑΛΦΑ', [], { repairs: [repair(1000)] }),
      building(3, 'ΚΤΙΡΙΟ ΒΗΤΑ', [], { repairs: [repair(400), repair(600)] }),
      building(4, 'ΚΤΙΡΙΟ ΔΕΛΤΑ', [], { repairs: [repair(2500)] }),
      building(5, 'ΚΤΙΡΙΟ ΖΗΤΑ', [], { repairs: [repair(300)] })
    ];
    const got = await inEveryOrder(
      rows,
      (list) => (state.buildings = list),
      async () =>
        (await overviewOf()).repairs.byBuilding.map((r) => [
          r.name,
          r.cost,
          r.count
        ])
    );
    expect(got).toEqual([
      ['ΚΤΙΡΙΟ ΔΕΛΤΑ', 2500, 1],
      ['ΚΤΙΡΙΟ ΑΛΦΑ', 1000, 1],
      ['ΚΤΙΡΙΟ ΒΗΤΑ', 1000, 2],
      ['ΚΤΙΡΙΟ ΓΑΜΑ', 1000, 1],
      ['ΚΤΙΡΙΟ ΖΗΤΑ', 300, 1]
    ]);
  });

  // Five buildings, each with the owner expense of one owner in February: three of them 100, one
  // 250, one 40. The owners Α and Γ have each a paying tenant (3.000 collected in six months).
  const fixture = () => {
    const lines = [
      [1, 'ΚΤΙΡΙΟ ΓΑΜΑ', owner('ΓΑΜΑ'), 'water', 'ΝΕΡΟ', 100],
      [2, 'ΚΤΙΡΙΟ ΑΛΦΑ', owner('ΑΛΦΑ'), 'electricity', 'ΡΕΥΜΑ', 100],
      [3, 'ΚΤΙΡΙΟ ΒΗΤΑ', owner('ΒΗΤΑ'), 'cleaning', 'ΚΑΘΑΡΙΟΤΗΤΑ', 100],
      [4, 'ΚΤΙΡΙΟ ΔΕΛΤΑ', owner('ΔΕΛΤΑ'), 'heating', 'ΘΕΡΜΑΝΣΗ', 250],
      [5, 'ΚΤΙΡΙΟ ΕΨΙΛΟΝ', owner('ΕΨΙΛΟΝ'), 'other', 'ΛΟΙΠΑ', 40]
    ];
    const buildings = lines.map(
      ([n, name, ownerName, category, label, owed]) => {
        // the first two buildings hold an apartment each, rented and paid up to June
        const units = n <= 2 ? [[pid(n), ownerName]] : [];
        const b = building(n, name, units);
        state.eksoda.set(
          b._id,
          eksodaOf([{ ownerName, category, label, owed, paid: 0 }])
        );
        return b;
      }
    );
    const tenants = [1, 2].map((n) =>
      tenantOf({ n, name: `ΔΟΚΙΜΗ ${n}`, pid: pid(n), paidThrough: 6 })
    );
    return { buildings, tenants };
  };

  it('≈1862 owners by income: equal income by name; the richer first, the poorer last', async () => {
    const { buildings, tenants } = fixture();
    state.tenants = tenants;
    const got = await inEveryOrder(
      buildings,
      (list) => (state.buildings = list),
      async () =>
        (await overviewOf()).perOwner.map((p) => [p.ownerName, p.income])
    );
    // Α and Γ collected 3.000 each; the three others nothing
    expect(got).toEqual([
      [owner('ΑΛΦΑ'), 3000],
      [owner('ΓΑΜΑ'), 3000],
      [owner('ΒΗΤΑ'), 0],
      [owner('ΔΕΛΤΑ'), 0],
      [owner('ΕΨΙΛΟΝ'), 0]
    ]);
  });

  it('≈1867 the expense breakdowns (category, label, owner): equal amounts by label', async () => {
    const { buildings, tenants } = fixture();
    state.tenants = tenants;
    const got = await inEveryOrder(
      buildings,
      (list) => (state.buildings = list),
      async () => {
        const k = (await overviewOf()).katanomes;
        return {
          byCategory: k.byCategory.map((x) => [x.label, x.amount]),
          byLabel: k.byLabel.map((x) => [x.label, x.amount]),
          byOwner: k.byOwner.map((x) => [x.label, x.amount])
        };
      }
    );
    expect(got).toEqual({
      byCategory: [
        ['heating', 250],
        ['cleaning', 100],
        ['electricity', 100],
        ['water', 100],
        ['other', 40]
      ],
      byLabel: [
        ['ΘΕΡΜΑΝΣΗ', 250],
        ['ΚΑΘΑΡΙΟΤΗΤΑ', 100],
        ['ΝΕΡΟ', 100],
        ['ΡΕΥΜΑ', 100],
        ['ΛΟΙΠΑ', 40]
      ],
      byOwner: [
        [owner('ΔΕΛΤΑ'), 250],
        [owner('ΑΛΦΑ'), 100],
        [owner('ΒΗΤΑ'), 100],
        [owner('ΓΑΜΑ'), 100],
        [owner('ΕΨΙΛΟΝ'), 40]
      ]
    });
  });

  it('≈1916 owner expenses by building: equal amounts by building name', async () => {
    const { buildings, tenants } = fixture();
    state.tenants = tenants;
    const got = await inEveryOrder(
      buildings,
      (list) => (state.buildings = list),
      async () =>
        (await overviewOf()).katanomes.byBuilding.map((x) => [
          x.label,
          x.amount
        ])
    );
    expect(got).toEqual([
      ['ΚΤΙΡΙΟ ΔΕΛΤΑ', 250],
      ['ΚΤΙΡΙΟ ΑΛΦΑ', 100],
      ['ΚΤΙΡΙΟ ΒΗΤΑ', 100],
      ['ΚΤΙΡΙΟ ΓΑΜΑ', 100],
      ['ΚΤΙΡΙΟ ΕΨΙΛΟΝ', 40]
    ]);
  });

  it('≈1919 arrears: the biggest first, equal debts by tenant name, the cut at ten is the same', async () => {
    // twelve tenants owe 3.000 (six months of 500), one 5.400, one 600
    const rows = [
      ...Array.from({ length: 12 }, (_, i) =>
        tenantOf({
          n: i + 1,
          name: `ΔΟΚΙΜΗ ${String(i + 1).padStart(2, '0')}`,
          pid: pid(i + 1)
        })
      ),
      tenantOf({ n: 13, name: 'ΔΟΚΙΜΗ ΜΕΓΑΛΟ', pid: pid(13), rent: 900 }),
      tenantOf({ n: 14, name: 'ΔΟΚΙΜΗ ΜΙΚΡΟ', pid: pid(14), rent: 100 })
    ];
    const got = await inEveryOrder(
      rows,
      (list) => (state.tenants = list),
      async () => (await overviewOf()).arrears.map((a) => [a.name, a.owed])
    );
    expect(got).toEqual([
      ['ΔΟΚΙΜΗ ΜΕΓΑΛΟ', 5400],
      ...Array.from({ length: 9 }, (_, i) => [
        `ΔΟΚΙΜΗ ${String(i + 1).padStart(2, '0')}`,
        3000
      ])
    ]);
  });

  it("the comparison of names is plain (code units), not the locale's", async () => {
    // by the code units «Z» comes before «a»; by a locale's collation after it
    const rows = [
      tenantOf({ n: 1, name: 'ΔΟΚΙΜΗ alpha', pid: pid(1) }),
      tenantOf({ n: 2, name: 'ΔΟΚΙΜΗ Zeta', pid: pid(2) }),
      tenantOf({ n: 3, name: 'ΔΟΚΙΜΗ beta', pid: pid(3) })
    ];
    const got = await inEveryOrder(
      rows,
      (list) => (state.tenants = list),
      async () => (await overviewOf()).arrears.map((a) => a.name)
    );
    expect(got).toEqual(['ΔΟΚΙΜΗ Zeta', 'ΔΟΚΙΜΗ alpha', 'ΔΟΚΙΜΗ beta']);
  });
});
