/* eslint-env node, jest */
/**
 * F2V — «Επισκόπηση», «Ανά ιδιοκτήτη»: each owner's yearly projection holds his share of the
 * months to come.
 *
 * A building's bracket is collected + owed + the building's estimate for the months that have
 * not come. An owner's bracket holds the same three things; the estimate of each building,
 * for income and for owner expenses, is divided between that building's owners by what they
 * own (income: unit by unit, as the rent collected and owed is divided; owner expenses: by the
 * slices of the building's expense lines, or by what they own of the building when it has no
 * line yet). The estimate used to be handed out by the rent each owner had ALREADY collected
 * in the year (and by the expenses so far): nothing before the first payment, less than he
 * owns when his tenants pay late.
 *
 * The clock is fixed in every test (only `Date` moves), so nothing here depends on the month
 * the suite runs in. The collection `aggregate` answers what the pipeline of «Επισκόπηση» asks
 * for, by running its `$project` stage, so a field the code stops loading is missing here too.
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
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const round2 = (n) => Math.round(n * 100) / 100;
const hex = (n) => n.toString(16).padStart(4, '0');
const A = 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ';
const B = 'ΙΔΙΟΚΤΗΤΗΣ ΒΗΤΑ';
const C = 'ΙΔΙΟΚΤΗΤΗΣ ΓΑΜΑ';
const UNASSIGNED = 'Αδιάθετο';
// art. 40 par. 4 ΚΦΕ as N.5246/2025 has it (from 2026): 5 % deemed deduction, then 15 / 25 / 35 / 45 %
// with the edges at 12.000, 24.000 and 36.000 of the taxable amount
const rentalTax = (baseRent) => {
  const taxable = baseRent * 0.95;
  const t =
    taxable <= 12000
      ? taxable * 0.15
      : taxable <= 24000
        ? 1800 + (taxable - 12000) * 0.25
        : taxable <= 36000
          ? 4800 + (taxable - 24000) * 0.35
          : 9000 + (taxable - 36000) * 0.45;
  return round2(t);
};

// ── the data ───────────────────────────────────────────────────────────────────────────
// A tenant of one or more properties, with a ledger from `from` to `to` (months as [y, m]):
// each month carries in what the month before left. `paid(y, m, grandTotal)` is what the
// month's page holds as payment. `rent` is the sum of the properties' rents.
let seq = 0;
function tenantOf({
  props,
  from = [2027, 1],
  to = [2027, 12],
  paid = () => 0
}) {
  seq += 1;
  const rent = props.reduce((s, p) => s + p.rent, 0);
  // a property may carry a charge on its rent («δαπάνη επί ενοικίου»): part of the bill, not of the rent
  const charges = props
    .filter((p) => p.charge)
    .map((p) => ({ amount: p.charge }));
  const chargeSum = charges.reduce((s, c) => s + c.amount, 0);
  const rents = [];
  let balance = 0;
  for (let i = from[0] * 12 + from[1] - 1; i <= to[0] * 12 + to[1] - 1; i++) {
    const y = Math.floor(i / 12);
    const m = (i % 12) + 1;
    const grandTotal = round2(rent + chargeSum + balance);
    const payment = paid(y, m, grandTotal);
    rents.push({
      term: termOf(y, m),
      total: {
        preTaxAmount: rent,
        charges: chargeSum,
        vat: 0,
        balance,
        grandTotal,
        payment
      },
      preTaxAmounts: props.map((p) => ({ amount: p.rent })),
      charges: charges.map((c) => ({ ...c })),
      payments: payment
        ? [{ date: '05/01/2027', type: 'cash', amount: payment, reference: '' }]
        : []
    });
    balance = round2(grandTotal - payment);
  }
  return {
    _id: `aaaaaaaaaaaaaaaa${hex(seq)}`,
    realmId: REALM._id,
    name: `ΔΟΚΙΜΗ ${seq}`,
    beginDate: new Date(Date.UTC(from[0], from[1] - 1, 1)),
    endDate: new Date(Date.UTC(to[0], to[1], 0)),
    guaranty: 0,
    guarantyPayback: 0,
    properties: props.map((p) => ({
      propertyId: p.pid,
      rent: p.rent,
      expenses: p.charge ? [{ amount: p.charge }] : []
    })),
    rents
  };
}
const payUpTo =
  (lastMonth, year = 2027) =>
  (y, m, grandTotal) =>
    y < year || (y === year && m <= lastMonth) ? grandTotal : 0;

const pid = (n) => `bbbbbbbbbbbbbbbb${hex(n)}`;
let unitSeq = 0;
// units: [{ pid, owners: [[name, %], …], monthlyCharges? }]
function buildingOf(n, units, extra = {}) {
  return {
    _id: `cccccccccccccccc${hex(n)}`,
    realmId: REALM._id,
    name: `ΚΤΙΡΙΟ ${n}`,
    expenses: [],
    repairs: [],
    ownerMonthlyExpenses: [],
    ...extra,
    units: units.map((u) => {
      unitSeq += 1;
      return {
        _id: `dddddddddddddddd${hex(unitSeq)}`,
        propertyId: u.pid,
        isManaged: true,
        monthlyCharges: u.monthlyCharges || [],
        owners: u.owners.map(([name, percentage]) => ({ name, percentage }))
      };
    })
  };
}
// The fixed owner expense of a building: `amount` a month, every month of 2027, as the
// writer stores it (one row per unit and month, the unit's own slice of the amount)
const FIXED = {
  _id: 'eeeeeeeeeeeeeeee0001',
  name: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
  type: 'other',
  isVariable: false,
  isRecurring: true,
  allocationMethod: 'equal',
  startTerm: termOf(2027, 1),
  endTerm: termOf(2027, 12),
  trackOwnerExpense: true
};
const fixedExpense = (monthly) => ({
  ...FIXED,
  amount: monthly,
  ownerAmount: monthly
});
const fixedRows = (unitPid, amount, year = 2027) =>
  Array.from({ length: 12 }, (_, i) => ({
    _id: `ffffffffffffffff${hex(i + 1)}`,
    term: termOf(year, i + 1),
    amount,
    source: 'owner-fixed',
    expenseId: FIXED._id,
    propertyId: unitPid,
    payments: [],
    paid: false
  }));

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
});

beforeEach(() => {
  setClock('2027-01-15T10:00:00Z');
  db = { tenants: [], buildings: [] };
});
afterAll(() => {
  jest.useRealTimers();
});

async function overviewOf(year = 2027) {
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
const ownerOf = (o, name) => o.perOwner.find((p) => p.ownerName === name);
const buildingOf_ = (o, n) =>
  o.perBuilding.find((b) => b.name === `ΚΤΙΡΙΟ ${n}`);
const sum = (list, pick) => round2(list.reduce((s, x) => s + pick(x), 0));
// What the owner's / the building's bracket holds, as [first number, bracket]
const incomeOf = (p) => [p.income, p.incomeProjected];
const expensesOf = (p) => [p.ownerExpenses, p.ownerExpensesProjected];
const brackets = (o) => ({
  incomeOfBuildings: sum(o.perBuilding, (b) => b.collectedProjected),
  incomeOfOwners: sum(o.perOwner, (p) => p.incomeProjected),
  expensesOfBuildings: sum(o.perBuilding, (b) => b.ownerExpensesProjected),
  expensesOfOwners: sum(o.perOwner, (p) => p.ownerExpensesProjected)
});

// ── 1. the worked cases ────────────────────────────────────────────────────────────────
describe("an owner's bracket holds his share of the months to come", () => {
  it('rent 1.000, owners 60 / 40, 15/01/2027, January unpaid: the owners hold 7.200 and 4.800, nothing collected yet', async () => {
    db.tenants = [tenantOf({ props: [{ pid: pid(1), rent: 1000 }] })];
    db.buildings = [
      buildingOf(1, [
        {
          pid: pid(1),
          owners: [
            [A, 60],
            [B, 40]
          ]
        }
      ])
    ];
    const o = await overviewOf();
    const b = buildingOf_(o, 1);
    expect([b.collected, b.collectedProjected]).toEqual([0, 12000]);
    // 600 / 400 owed in January, then 11 months of the estimate by what each owns
    expect(incomeOf(ownerOf(o, A))).toEqual([0, 7200]);
    expect(incomeOf(ownerOf(o, B))).toEqual([0, 4800]);
  });

  it('the same at 15/06/2027, January–May collected, June unpaid: 3.000 (7.200) and 2.000 (4.800)', async () => {
    setClock('2027-06-15T10:00:00Z');
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }], paid: payUpTo(5) })
    ];
    db.buildings = [
      buildingOf(1, [
        {
          pid: pid(1),
          owners: [
            [A, 60],
            [B, 40]
          ]
        }
      ])
    ];
    const o = await overviewOf();
    expect(incomeOf(ownerOf(o, A))).toEqual([3000, 7200]);
    expect(incomeOf(ownerOf(o, B))).toEqual([2000, 4800]);
    expect(buildingOf_(o, 1).collectedProjected).toBe(12000);
  });

  it("two buildings, one tenant paid in full and one paid nothing: each owner holds his own building's bracket", async () => {
    setClock('2027-06-15T10:00:00Z');
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }], paid: payUpTo(6) }),
      tenantOf({ props: [{ pid: pid(2), rent: 1000 }] })
    ];
    db.buildings = [
      buildingOf(1, [{ pid: pid(1), owners: [[A, 100]] }]),
      buildingOf(2, [{ pid: pid(2), owners: [[B, 100]] }])
    ];
    const o = await overviewOf();
    // the tenant who paid: 6.000 collected + 6.000 to come; the one who did not: 6.000 owed + 6.000 to come
    expect(incomeOf(ownerOf(o, A))).toEqual([6000, 12000]);
    expect(incomeOf(ownerOf(o, B))).toEqual([0, 12000]);
    expect(ownerOf(o, A).incomeProjected).toBe(
      buildingOf_(o, 1).collectedProjected
    );
    expect(ownerOf(o, B).incomeProjected).toBe(
      buildingOf_(o, 2).collectedProjected
    );
  });

  it('an owner of two buildings holds the sum of his parts', async () => {
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }] }),
      tenantOf({ props: [{ pid: pid(2), rent: 600 }] })
    ];
    db.buildings = [
      buildingOf(1, [{ pid: pid(1), owners: [[A, 100]] }]),
      buildingOf(2, [
        {
          pid: pid(2),
          owners: [
            [A, 50],
            [B, 50]
          ]
        }
      ])
    ];
    const o = await overviewOf();
    // January owed: A 1.000 + 300, B 300; to come: A 11.000 + 3.300, B 3.300
    expect(incomeOf(ownerOf(o, A))).toEqual([0, 15600]);
    expect(incomeOf(ownerOf(o, B))).toEqual([0, 3600]);
    expect(buildingOf_(o, 1).collectedProjected).toBe(12000);
    expect(buildingOf_(o, 2).collectedProjected).toBe(7200);
  });

  it("the shares of a building can differ per unit: each unit's estimate goes to that unit's owners", async () => {
    // unit 1: rent 1.000, ΑΛΦΑ alone; unit 2: rent 500, ΑΛΦΑ 20 / ΒΗΤΑ 80
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }] }),
      tenantOf({ props: [{ pid: pid(2), rent: 500 }] })
    ];
    db.buildings = [
      buildingOf(1, [
        { pid: pid(1), owners: [[A, 100]] },
        {
          pid: pid(2),
          owners: [
            [A, 20],
            [B, 80]
          ]
        }
      ])
    ];
    const o = await overviewOf();
    // owed in January: A 1.000 + 100, B 400; to come: A 11.000 + 1.100, B 4.400
    expect(incomeOf(ownerOf(o, A))).toEqual([0, 13200]);
    expect(incomeOf(ownerOf(o, B))).toEqual([0, 4800]);
    expect(buildingOf_(o, 1).collectedProjected).toBe(18000);
  });

  it("a tenant of two buildings: each building's estimate is its own unit's", async () => {
    db.tenants = [
      tenantOf({
        props: [
          { pid: pid(1), rent: 700 },
          { pid: pid(2), rent: 300 }
        ]
      })
    ];
    db.buildings = [
      buildingOf(1, [{ pid: pid(1), owners: [[A, 100]] }]),
      buildingOf(2, [{ pid: pid(2), owners: [[B, 100]] }])
    ];
    const o = await overviewOf();
    // January's 1.000 is the first building's (a tenant's debt is his first building's) but
    // its owners' by the bill of each unit (700 / 300); the estimate of each building is its
    // own: 11 × 700 and 11 × 300
    expect(buildingOf_(o, 1).collectedProjected).toBe(1000 + 7700);
    expect(buildingOf_(o, 2).collectedProjected).toBe(3300);
    expect(incomeOf(ownerOf(o, A))).toEqual([0, 700 + 7700]);
    expect(incomeOf(ownerOf(o, B))).toEqual([0, 300 + 3300]);
  });
});

// ── 2. owner expenses ──────────────────────────────────────────────────────────────────
describe("an owner's expense bracket holds his share of the expenses to come", () => {
  it("a building's estimate goes by the slices of that building's own lines, not by the expenses of the whole year", async () => {
    // building 1: ΑΛΦΑ has one expense of 600 in January and nothing to come;
    // building 2: ΒΗΤΑ has 100 a month all year (100 in January, 1.100 more to come after it)
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }] }),
      tenantOf({ props: [{ pid: pid(2), rent: 1000 }] })
    ];
    db.buildings = [
      buildingOf(1, [{ pid: pid(1), owners: [[A, 100]] }], {
        ownerMonthlyExpenses: [
          {
            _id: 'ffffffffffffffffe001',
            term: termOf(2027, 1),
            amount: 600,
            source: 'expense',
            expenseId: 'eeeeeeeeeeeeeeee0009',
            propertyId: pid(1),
            payments: [],
            paid: false
          }
        ]
      }),
      buildingOf(2, [{ pid: pid(2), owners: [[B, 100]] }], {
        expenses: [fixedExpense(100)],
        ownerMonthlyExpenses: fixedRows(pid(2), 100)
      })
    ];
    const o = await overviewOf();
    expect(buildingOf_(o, 1).ownerExpensesProjected).toBe(600);
    expect(buildingOf_(o, 2).ownerExpensesProjected).toBe(100 + 1100);
    expect(expensesOf(ownerOf(o, A))).toEqual([600, 600]);
    expect(expensesOf(ownerOf(o, B))).toEqual([100, 1200]);
  });

  it("inside one building the months to come follow the owners' own slices of THEIR lines", async () => {
    // unit 1 books 75 a month, unit 2 books 25 a month and one expense of 300 in January:
    // so far (January) the owners hold 75 / 325
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }] }),
      tenantOf({ props: [{ pid: pid(2), rent: 1000 }] })
    ];
    db.buildings = [
      buildingOf(
        1,
        [
          { pid: pid(1), owners: [[A, 100]] },
          { pid: pid(2), owners: [[B, 100]] }
        ],
        {
          expenses: [fixedExpense(100)],
          ownerMonthlyExpenses: [
            ...fixedRows(pid(1), 75),
            ...fixedRows(pid(2), 25),
            {
              _id: 'ffffffffffffffffe002',
              term: termOf(2027, 1),
              amount: 300,
              source: 'expense',
              expenseId: 'eeeeeeeeeeeeeeee0009',
              propertyId: pid(2),
              payments: [],
              paid: false
            }
          ]
        }
      )
    ];
    const o = await overviewOf();
    // the 11 months to come are 11 × 75 and 11 × 25: each owner's own slice of them
    expect(expensesOf(ownerOf(o, A))).toEqual([75, 75 + 825]);
    expect(expensesOf(ownerOf(o, B))).toEqual([325, 325 + 275]);
    expect(buildingOf_(o, 1).ownerExpensesProjected).toBe(400 + 1100);
  });

  it('an owner of two buildings holds the sum of his parts of their estimates', async () => {
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }] }),
      tenantOf({ props: [{ pid: pid(2), rent: 1000 }] })
    ];
    db.buildings = [
      buildingOf(1, [{ pid: pid(1), owners: [[A, 100]] }], {
        expenses: [fixedExpense(100)],
        ownerMonthlyExpenses: fixedRows(pid(1), 100)
      }),
      buildingOf(
        2,
        [
          {
            pid: pid(2),
            owners: [
              [A, 50],
              [B, 50]
            ]
          }
        ],
        {
          expenses: [fixedExpense(40)],
          ownerMonthlyExpenses: fixedRows(pid(2), 40)
        }
      )
    ];
    const o = await overviewOf();
    // booked in January: A 100 + 20, B 20; to come: A 1.100 + 220, B 220
    expect(expensesOf(ownerOf(o, A))).toEqual([120, 120 + 1320]);
    expect(expensesOf(ownerOf(o, B))).toEqual([20, 20 + 220]);
    const t = brackets(o);
    expect(t.expensesOfOwners).toBeCloseTo(t.expensesOfBuildings, 1);
  });

  it('a building with an estimate and no expense line yet: by the slices of the owners of the apartment that bears it', async () => {
    // a variable expense with January entered (90) and nothing booked in the owners' ledger:
    // apartment 1 is let, apartment 2 is empty and the owners pay for it: 11 months to come at
    // the average, half of it (45) the empty apartment's = 495, shared 60 / 40 by its owners
    // (it was 990, the whole bill, shared by what the owners own)
    const variable = {
      ...FIXED,
      _id: 'eeeeeeeeeeeeeeee0002',
      name: 'ΔΟΚΙΜΗ ΜΕΤΑΒΛΗΤΟ',
      isVariable: true,
      chargeOwnerWhenVacant: true,
      amount: 0,
      ownerAmount: 0
    };
    db.tenants = [tenantOf({ props: [{ pid: pid(1), rent: 1000 }] })];
    db.buildings = [
      buildingOf(
        1,
        [
          {
            pid: pid(1),
            owners: [
              [A, 60],
              [B, 40]
            ],
            monthlyCharges: [
              {
                term: termOf(2027, 1),
                expenseId: variable._id,
                amount: 90,
                inputAmount: 90
              }
            ]
          },
          {
            pid: pid(2),
            owners: [
              [A, 60],
              [B, 40]
            ]
          }
        ],
        { expenses: [variable] }
      )
    ];
    const o = await overviewOf();
    expect(buildingOf_(o, 1).ownerExpensesProjected).toBe(495);
    expect(expensesOf(ownerOf(o, A))).toEqual([0, 297]);
    expect(expensesOf(ownerOf(o, B))).toEqual([0, 198]);
  });
});

// ── 3. hostile input ───────────────────────────────────────────────────────────────────
describe('hostile input', () => {
  it('a unit with no owners: its estimate goes to «Αδιάθετο», as its rent collected and owed does', async () => {
    // building 1: unit 1 (rent 1.000) has no owner, unit 2 (rent 200) is ΑΛΦΑ's; building 2: ΑΛΦΑ's, rent 500
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }] }),
      tenantOf({ props: [{ pid: pid(3), rent: 200 }] }),
      tenantOf({ props: [{ pid: pid(2), rent: 500 }] })
    ];
    db.buildings = [
      buildingOf(1, [
        { pid: pid(1), owners: [] },
        { pid: pid(3), owners: [[A, 100]] }
      ]),
      buildingOf(2, [{ pid: pid(2), owners: [[A, 100]] }])
    ];
    const o = await overviewOf();
    // 1.000 owed in January + 11.000 to come; ΑΛΦΑ: 12 × 200 + 12 × 500
    expect(incomeOf(ownerOf(o, UNASSIGNED))).toEqual([0, 12000]);
    expect(incomeOf(ownerOf(o, A))).toEqual([0, 2400 + 6000]);
    const t = brackets(o);
    expect(t.incomeOfOwners).toBe(t.incomeOfBuildings);
  });

  it('a tenant of no building has no estimate: nobody is handed a share of it', async () => {
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }], paid: payUpTo(1) }),
      tenantOf({ props: [{ pid: pid(9), rent: 700 }], paid: payUpTo(1) })
    ];
    db.buildings = [buildingOf(1, [{ pid: pid(1), owners: [[A, 100]] }])];
    const o = await overviewOf();
    expect(ownerOf(o, A).incomeProjected).toBe(12000);
    // the tenant who is in no building is paid up and has no estimate: «Αδιάθετο» holds what he paid
    expect(incomeOf(ownerOf(o, UNASSIGNED))).toEqual([700, 700]);
  });

  it('shares that do not add up to 100 are taken as proportions, as the rent is', async () => {
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }] }),
      tenantOf({ props: [{ pid: pid(2), rent: 1000 }] })
    ];
    db.buildings = [
      buildingOf(1, [
        {
          pid: pid(1),
          owners: [
            [A, 30],
            [B, 30]
          ]
        }
      ]),
      buildingOf(2, [
        {
          pid: pid(2),
          owners: [
            [B, 90],
            [C, 30]
          ]
        }
      ])
    ];
    const o = await overviewOf();
    // 30 / 30 → half each; 90 / 30 → three quarters / one quarter
    expect(ownerOf(o, A).incomeProjected).toBe(6000);
    expect(ownerOf(o, B).incomeProjected).toBe(6000 + 9000);
    expect(ownerOf(o, C).incomeProjected).toBe(3000);
    const t = brackets(o);
    expect(t.incomeOfOwners).toBe(t.incomeOfBuildings);
  });

  it('an owner with no income, nothing owed and no expense line yet still holds his share of the estimate', async () => {
    // the lease starts in February: January is not billed, nothing is collected or owed
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }], from: [2027, 2] })
    ];
    db.buildings = [buildingOf(1, [{ pid: pid(1), owners: [[A, 100]] }])];
    const o = await overviewOf();
    expect(o.perOwner).toHaveLength(1);
    expect(incomeOf(ownerOf(o, A))).toEqual([0, 11000]);
    expect(buildingOf_(o, 1).collectedProjected).toBe(11000);
  });

  it('a building with no estimate (no tenant, nothing to come) adds no owner and no figure', async () => {
    db.tenants = [];
    db.buildings = [buildingOf(1, [{ pid: pid(1), owners: [[A, 100]] }])];
    const o = await overviewOf();
    expect(o.perOwner).toEqual([]);
    expect(buildingOf_(o, 1).collectedProjected).toBe(0);
  });

  it('a view of a year gone has no months to come: the bracket is what was collected and what is owed', async () => {
    setClock('2027-01-15T10:00:00Z');
    db.tenants = [
      tenantOf({
        props: [{ pid: pid(1), rent: 1000 }],
        from: [2026, 1],
        paid: payUpTo(8, 2026)
      })
    ];
    db.buildings = [
      buildingOf(
        1,
        [
          {
            pid: pid(1),
            owners: [
              [A, 60],
              [B, 40]
            ]
          }
        ],
        {
          expenses: [fixedExpense(100)],
          ownerMonthlyExpenses: fixedRows(pid(1), 100, 2026)
        }
      )
    ];
    const o = await overviewOf(2026);
    // January–August paid, September–December owed (and January 2027 is not part of the view)
    expect(incomeOf(ownerOf(o, A))).toEqual([4800, 4800 + 2400]);
    expect(incomeOf(ownerOf(o, B))).toEqual([3200, 3200 + 1600]);
    expect(ownerOf(o, A).ownerExpensesProjected).toBe(
      ownerOf(o, A).ownerExpenses
    );
    expect(ownerOf(o, B).ownerExpensesProjected).toBe(
      ownerOf(o, B).ownerExpenses
    );
  });
});

// ── 3b. the projected tax ──────────────────────────────────────────────────────────────
// The rental tax on the base rent collected, still owed and to come (the estimate's charges on
// rent and the owed months' charges are not rent); it used to be the collected base rent scaled
// up by projected ÷ collected, which read 0 until the first payment of a year.
describe('the projected tax follows the projected income', () => {
  it('an owner with nothing collected and rent to come: the tax is on what is owed and what is to come', async () => {
    db.tenants = [tenantOf({ props: [{ pid: pid(1), rent: 1000 }] })];
    db.buildings = [buildingOf(1, [{ pid: pid(1), owners: [[A, 100]] }])];
    const o = await overviewOf();
    const a = ownerOf(o, A);
    // 1.000 owed in January + 11.000 to come = 12.000 of rent
    expect(a.tax).toBe(0);
    expect(a.taxProjected).toBe(rentalTax(12000));
    expect(a.taxProjected).toBe(1710);
    expect(a.netProjected).toBe(12000 - 1710);
    expect(a.net).toBe(0);
  });

  it('everything billed so far collected, rent only: the same tax as the old scaling gave', async () => {
    setClock('2027-06-15T10:00:00Z');
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }], paid: payUpTo(6) })
    ];
    db.buildings = [
      buildingOf(1, [
        {
          pid: pid(1),
          owners: [
            [A, 60],
            [B, 40]
          ]
        }
      ])
    ];
    const o = await overviewOf();
    for (const [name, collected, projected] of [
      [A, 3600, 7200],
      [B, 2400, 4800]
    ]) {
      const p = ownerOf(o, name);
      expect(incomeOf(p)).toEqual([collected, projected]);
      // the old scaling: base rent collected × projected ÷ collected (the bills hold rent only)
      expect(p.taxProjected).toBe(
        rentalTax(collected * (p.incomeProjected / p.income))
      );
      expect(p.taxProjected).toBe(rentalTax(projected));
    }
  });

  it('either side of a bracket edge (12.631,58 of rent a year): 12.600 and 12.720', async () => {
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1050 }] }),
      tenantOf({ props: [{ pid: pid(2), rent: 1060 }] })
    ];
    db.buildings = [
      buildingOf(1, [{ pid: pid(1), owners: [[A, 100]] }]),
      buildingOf(2, [{ pid: pid(2), owners: [[B, 100]] }])
    ];
    const o = await overviewOf();
    expect(ownerOf(o, A).incomeProjected).toBe(12600);
    expect(ownerOf(o, B).incomeProjected).toBe(12720);
    // 11.970 taxable at 15 %; 12.084 taxable: 12.000 at 15 % and 84 at 25 %
    expect(ownerOf(o, A).taxProjected).toBe(1795.5);
    expect(ownerOf(o, B).taxProjected).toBe(1821);
  });

  it('charges on rent are not taxed, on the part-paid month, on the unpaid months or in the estimate', async () => {
    // rent 1.000 + a charge of 200 a month; January part paid (600 of 1.200): 600 owed
    db.tenants = [
      tenantOf({
        props: [{ pid: pid(1), rent: 1000, charge: 200 }],
        paid: (y, m) => (m === 1 ? 600 : 0)
      })
    ];
    db.buildings = [buildingOf(1, [{ pid: pid(1), owners: [[A, 100]] }])];
    const o = await overviewOf();
    const a = ownerOf(o, A);
    // 600 collected + 600 owed + 11 × 1.200 to come, of which the rent is 5/6
    expect(incomeOf(a)).toEqual([600, 14400]);
    expect(a.tax).toBe(rentalTax(500));
    expect(a.taxProjected).toBe(rentalTax(500 + 500 + 11000));
    expect(a.taxProjected).toBe(1710);
    expect(a.netProjected).toBe(14400 - 1710);
  });

  it('nothing paid, charges on rent: the tax is on the rent of the owed month and of the months to come', async () => {
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000, charge: 200 }] })
    ];
    db.buildings = [buildingOf(1, [{ pid: pid(1), owners: [[A, 100]] }])];
    const o = await overviewOf();
    const a = ownerOf(o, A);
    expect(incomeOf(a)).toEqual([0, 14400]);
    expect(a.taxProjected).toBe(rentalTax(12000));
  });

  it('a view of a year gone: the tax is on what was collected and what is owed', async () => {
    db.tenants = [
      tenantOf({
        props: [{ pid: pid(1), rent: 1000 }],
        from: [2026, 1],
        paid: payUpTo(8, 2026)
      })
    ];
    db.buildings = [
      buildingOf(1, [
        {
          pid: pid(1),
          owners: [
            [A, 60],
            [B, 40]
          ]
        }
      ])
    ];
    const o = await overviewOf(2026);
    // January–August collected, September–December owed: nothing to come
    expect(ownerOf(o, A).tax).toBe(rentalTax(4800));
    expect(ownerOf(o, A).taxProjected).toBe(rentalTax(4800 + 2400));
    expect(ownerOf(o, B).tax).toBe(rentalTax(3200));
    expect(ownerOf(o, B).taxProjected).toBe(rentalTax(3200 + 1600));
  });

  it('a tenant of no building and a unit with no owner: their rent is taxed on «Αδιάθετο»', async () => {
    db.tenants = [
      tenantOf({ props: [{ pid: pid(1), rent: 1000 }], paid: payUpTo(1) }),
      tenantOf({ props: [{ pid: pid(2), rent: 500 }] })
    ];
    db.buildings = [buildingOf(1, [{ pid: pid(2), owners: [] }])];
    const o = await overviewOf();
    // 1.000 collected for the tenant of no building (no estimate); 500 owed + 11 × 500 for the unit of nobody
    expect(incomeOf(ownerOf(o, UNASSIGNED))).toEqual([1000, 7000]);
    expect(ownerOf(o, UNASSIGNED).taxProjected).toBe(rentalTax(7000));
  });
});

// ── 4. random organisations ────────────────────────────────────────────────────────────
function mulberry32(seed) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rand, list) => list[Math.floor(rand() * list.length)];
// Several buildings of one to four units; owners with different shares per unit (some
// summing to less or more than 100, some units with no owner at all); tenants who pay late,
// in part, in full or never; vacant units; a tenant of two units; fixed owner expenses
// booked for some units and variable ones with nothing booked yet.
function randomOrganisation(rand, { twoUnitTenant = true } = {}) {
  const names = [A, B, C, 'ΙΔΙΟΚΤΗΤΗΣ ΔΕΛΤΑ'];
  const buildings = [];
  const tenants = [];
  let next = 0;
  const lease = (props) => {
    const startIdx = 2026 * 12 + 2 + Math.floor(rand() * 12); // March 2026 … February 2027
    const length = 6 + Math.floor(rand() * 26);
    const endIdx = startIdx + length - 1;
    const how = rand();
    const portion = rand();
    return tenantOf({
      props,
      from: [Math.floor(startIdx / 12), (startIdx % 12) + 1],
      to: [Math.floor(endIdx / 12), (endIdx % 12) + 1],
      paid: (y, m, grandTotal) =>
        how < 0.25
          ? 0
          : how < 0.5
            ? 10 * Math.floor((grandTotal * portion) / 10)
            : how < 0.8
              ? grandTotal
              : y * 12 + m < startIdx + length / 2
                ? grandTotal
                : 0
    });
  };
  const nBuildings = 2 + Math.floor(rand() * 3);
  for (let n = 1; n <= nBuildings; n++) {
    const units = [];
    const rows = [];
    const expenses = [];
    const nUnits = 1 + Math.floor(rand() * 4);
    for (let u = 0; u < nUnits; u++) {
      next += 1;
      const owners = [];
      const k = Math.floor(rand() * 4); // 0 … 3 owners
      const used = new Set();
      for (let i = 0; i < k; i++) {
        const name = pick(rand, names);
        if (used.has(name)) continue;
        used.add(name);
        owners.push([name, 10 * (1 + Math.floor(rand() * 9))]);
      }
      units.push({ pid: pid(next), owners });
      if (rand() < 0.8) {
        tenants.push(
          lease([{ pid: pid(next), rent: 200 + 50 * Math.floor(rand() * 12) }])
        );
      }
      if (rand() < 0.4)
        rows.push(...fixedRows(pid(next), 10 * (1 + Math.floor(rand() * 8))));
    }
    if (rows.length)
      expenses.push(fixedExpense(10 * (1 + Math.floor(rand() * 20))));
    else if (rand() < 0.3) {
      // a variable expense with one month entered and nothing booked in the owners' ledger yet
      const variable = {
        ...FIXED,
        _id: 'eeeeeeeeeeeeeeee0002',
        name: 'ΔΟΚΙΜΗ ΜΕΤΑΒΛΗΤΟ',
        isVariable: true,
        amount: 0,
        ownerAmount: 0
      };
      expenses.push(variable);
      units[0].monthlyCharges = [
        {
          term: termOf(2027, 1),
          expenseId: variable._id,
          amount: 90,
          inputAmount: 90
        }
      ];
    }
    buildings.push(
      buildingOf(n, units, { expenses, ownerMonthlyExpenses: rows })
    );
  }
  // a tenant of the first two units of two buildings
  if (twoUnitTenant && rand() < 0.5 && buildings.length > 1) {
    const p1 = buildings[0].units[0].propertyId;
    const p2 = buildings[1].units[0].propertyId;
    const i1 = tenants.findIndex((t) => t.properties[0].propertyId === p1);
    const i2 = tenants.findIndex((t) => t.properties[0].propertyId === p2);
    if (i1 >= 0 && i2 >= 0) {
      tenants[i1] = lease([
        { pid: p1, rent: 300 },
        { pid: p2, rent: 400 }
      ]);
      tenants.splice(i2, 1);
    }
  }
  return { buildings, tenants };
}

describe('random organisations', () => {
  const ORGANISATIONS = 300;
  // every month of two years, so the year turns inside and both years are viewed
  const CLOCKS = Array.from({ length: 12 }, (_, i) => {
    const idx = 2026 * 12 + 6 + i; // July 2026 … June 2027
    return { y: Math.floor(idx / 12), m: (idx % 12) + 1 };
  });

  it('Σ owners = Σ buildings, for income and for owner expenses, and no owner holds less than his own first number', async () => {
    let checked = 0;
    for (let seed = 1; seed <= ORGANISATIONS; seed++) {
      const rand = mulberry32(seed);
      const org = randomOrganisation(rand);
      db.tenants = org.tenants;
      db.buildings = org.buildings;
      const c = CLOCKS[seed % CLOCKS.length];
      for (const clock of [c, CLOCKS[(seed * 7 + 3) % CLOCKS.length]]) {
        jest.setSystemTime(new Date(Date.UTC(clock.y, clock.m - 1, 15, 10)));
        for (const view of [clock.y, clock.y + 1]) {
          const o = await overviewOf(view);
          const where = `seed ${seed}, clock ${clock.m}/${clock.y}, view ${view}`;
          const t = brackets(o);
          // each figure is rounded to the cent on its own: allow a cent or two per owner
          const slack = 0.02 * (o.perOwner.length + 1);
          expect([
            where,
            Math.abs(t.incomeOfOwners - t.incomeOfBuildings) <= slack,
            t
          ]).toEqual([where, true, t]);
          expect([
            where,
            Math.abs(t.expensesOfOwners - t.expensesOfBuildings) <= slack,
            t
          ]).toEqual([where, true, t]);
          for (const p of o.perOwner) {
            expect([
              where,
              p.ownerName,
              p.incomeProjected >= p.income - 0.005
            ]).toEqual([where, p.ownerName, true]);
            expect([
              where,
              p.ownerName,
              p.ownerExpensesProjected >= p.ownerExpenses - 0.005
            ]).toEqual([where, p.ownerName, true]);
            // the bills hold rent only here: the tax is on all the rent the bracket holds
            expect([
              where,
              p.ownerName,
              Math.abs(p.taxProjected - rentalTax(p.incomeProjected)) <= 0.03,
              p.taxProjected >= p.tax - 0.005
            ]).toEqual([where, p.ownerName, true, true]);
          }
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(ORGANISATIONS * 4);
  }, 300000);

  it("an owner of one building holds exactly his building's bracket when he owns all of it", async () => {
    for (let seed = 1; seed <= 60; seed++) {
      const rand = mulberry32(9000 + seed);
      // (a tenant of two buildings owes his first building the whole debt, his owners the bill's parts)
      const org = randomOrganisation(rand, { twoUnitTenant: false });
      // one owner per building, all of it
      for (const [i, b] of org.buildings.entries()) {
        for (const u of b.units)
          u.owners = [{ name: `ΙΔΙΟΚΤΗΤΗΣ Κ${i + 1}`, percentage: 100 }];
      }
      db.tenants = org.tenants;
      db.buildings = org.buildings;
      const clock = CLOCKS[seed % CLOCKS.length];
      jest.setSystemTime(new Date(Date.UTC(clock.y, clock.m - 1, 15, 10)));
      const o = await overviewOf(clock.y);
      for (const [i, b] of org.buildings.entries()) {
        const row = buildingOf_(o, i + 1);
        const p = ownerOf(o, `ΙΔΙΟΚΤΗΤΗΣ Κ${i + 1}`);
        const where = `seed ${seed}, clock ${clock.m}/${clock.y}, building ${b.name}`;
        if (!p) {
          expect([
            where,
            row.collectedProjected,
            row.ownerExpensesProjected
          ]).toEqual([where, 0, 0]);
          continue;
        }
        expect([
          where,
          Math.abs(p.incomeProjected - row.collectedProjected) <= 0.02
        ]).toEqual([where, true]);
        expect([
          where,
          Math.abs(p.ownerExpensesProjected - row.ownerExpensesProjected) <=
            0.02
        ]).toEqual([where, true]);
      }
    }
  }, 300000);
});
