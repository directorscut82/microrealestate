/* eslint-env node, jest */
/**
 * F2QO — «Επισκόπηση», «Έξοδα ιδιοκτήτη»: the first figure («έως <μήνα>») is the months that
 * have come, and the months to come are estimated once.
 *
 * The first figure used to be the whole year (the server's month-by-month figure of all twelve
 * months) under a header that says «up to <month>», and the estimate then added the fixed owner
 * amounts of the months to come AGAIN, while the shares of empty apartments for those months
 * were in the first figure only. So in January the first figure already held the whole year, and
 * the total came out larger than the year holds by the estimate of the months to come.
 *
 * For a view of year Y, END = the earlier of December of Y and the organisation's current month;
 * a year after the current one has no month that has come, a year before it has no month to
 * come. To date = the month-by-month figure of the months up to END (the figures of the analysis
 * block, the buildings, the owners and every `net` read it); the estimate = the same figure of
 * the months after END plus the average of the variable expenses with no typed amount.
 *
 * The clock is fixed in every test (only `Date` moves), so nothing here depends on the month
 * the suite runs in. The collection `aggregate` is a stand-in that returns the tenants as they
 * are: the figures under test are the owners', which the tenants only touch by who occupies
 * which unit in which month.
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
const D = 'ΙΔΙΟΚΤΗΤΗΣ ΔΕΛΤΑ';
// 15/01/2027 and 15/06/2027, 10:00 (UTC: the organisation's day is the same)
const JAN = '2027-01-15T10:00:00Z';
const JUN = '2027-06-15T10:00:00Z';

// ── the data ───────────────────────────────────────────────────────────────────────────
const pid = (n) => `bbbbbbbbbbbbbbbb${hex(n)}`;
let unitSeq = 0;
let tenantSeq = 0;
// owners: [[name, %], …]
const unitOf = (n, owners, extra = {}) => {
  unitSeq += 1;
  return {
    _id: `dddddddddddddddd${hex(unitSeq)}`,
    propertyId: pid(n),
    isManaged: true,
    monthlyCharges: [],
    owners: owners.map(([name, percentage]) => ({ name, percentage })),
    ...extra
  };
};
const buildingOf = (n, units, extra = {}) => ({
  _id: `cccccccccccccccc${hex(n)}`,
  realmId: REALM._id,
  name: `ΚΤΙΡΙΟ ${n}`,
  expenses: [],
  repairs: [],
  ownerMonthlyExpenses: [],
  units,
  ...extra
});
// A tenant of a unit from the first of `from` to the last of `to` ([year, month]); nobody's rent
const tenantOn = (n, from, to) => {
  tenantSeq += 1;
  return {
    _id: `aaaaaaaaaaaaaaaa${hex(tenantSeq)}`,
    realmId: REALM._id,
    name: `ΔΟΚΙΜΗ ${tenantSeq}`,
    beginDate: new Date(Date.UTC(from[0], from[1] - 1, 1)),
    endDate: new Date(Date.UTC(to[0], to[1], 0)),
    properties: [{ propertyId: pid(n), rent: 0, expenses: [] }],
    rents: []
  };
};
let expenseSeq = 0;
// A fixed owner expense: `ownerAmount` a month, recurring from `from` to `to` ([year, month])
const recurring = (
  ownerAmount,
  { from = [2027, 1], to = [2027, 12], amount = ownerAmount, ...extra } = {}
) => {
  expenseSeq += 1;
  return {
    _id: `eeeeeeeeeeeeeeee${hex(expenseSeq)}`,
    name: `ΔΟΚΙΜΗ ΕΞΟΔΟ ${expenseSeq}`,
    type: 'other',
    isVariable: false,
    isRecurring: true,
    allocationMethod: 'equal',
    startTerm: termOf(...from),
    endTerm: termOf(...to),
    trackOwnerExpense: true,
    amount,
    ownerAmount,
    ...extra
  };
};
const oneTime = (ownerAmount, at) =>
  recurring(ownerAmount, {
    from: at,
    to: at,
    isRecurring: false
  });
// A variable expense (κυμαινόμενο) of 2027; `typed` = what the landlord entered for January,
// February, … (the unit's statement figure) and the owner's row of each month
let rowSeq = 0;
const variable = () => {
  expenseSeq += 1;
  return {
    ...recurring(0, { amount: 0 }),
    _id: `eeeeeeeeeeeeeeee${hex(expenseSeq)}`,
    name: `ΔΟΚΙΜΗ ΜΕΤΑΒΛΗΤΟ ${expenseSeq}`,
    isVariable: true,
    // the owners pay for the empty apartments: with none of these let, the whole bill is theirs
    chargeOwnerWhenVacant: true
  };
};
const typedRows = (expense, unitPid, amounts, year = 2027) =>
  amounts.map((amount, i) => {
    rowSeq += 1;
    return {
      _id: `ffffffffffffffff${hex(rowSeq)}`,
      term: termOf(year, i + 1),
      amount,
      source: 'expense',
      expenseId: expense._id,
      propertyId: unitPid,
      payments: [],
      paid: false
    };
  });
const typedCharges = (expense, amounts, year = 2027) =>
  amounts.map((amount, i) => ({
    term: termOf(year, i + 1),
    expenseId: expense._id,
    amount,
    inputAmount: amount
  }));
const ownerFixedRows = (expense, unitPid, amount, months, year = 2027) =>
  months.map((m) => {
    rowSeq += 1;
    return {
      _id: `ffffffffffffffff${hex(rowSeq)}`,
      term: termOf(year, m),
      amount,
      source: 'owner-fixed',
      expenseId: expense._id,
      propertyId: unitPid,
      payments: [],
      paid: false
    };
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
        aggregate: async () => db.tenants,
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
  M.projection = BuildingProjection;
  M.dashboard = await import('../managers/dashboardmanager.js');
  M.building = await import('../managers/buildingmanager.js');
});

beforeEach(() => {
  setClock(JAN);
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
const buildingRow = (o, n) =>
  o.perBuilding.find((b) => b.name === `ΚΤΙΡΙΟ ${n}`);
const sum = (list, pick) => round2(list.reduce((s, x) => s + pick(x), 0));
// The three columns of «Έξοδα ιδιοκτήτη» in «Ετήσια προβολή»: έως · εκτίμηση υπόλοιπων μηνών · Σύνολο
const columns = (o) => [
  o.totals.ownerExpenses,
  o.totals.projection.ownerExpensesEstimate,
  round2(o.totals.ownerExpenses + o.totals.projection.ownerExpensesEstimate)
];
// What a building's / an owner's row holds: [first number, bracket]
const expensesOf = (p) => [p.ownerExpenses, p.ownerExpensesProjected];
const single = (n = 1, owners = [[A, 100]]) => unitOf(n, owners);

// ── 1. the worked cases ────────────────────────────────────────────────────────────────
describe('the first figure is the months that have come, the estimate the months to come', () => {
  it('a fixed owner amount of 100 a month for 2027, 15/01/2027: 100 | 1.100 | 1.200 (it printed 1.200 | 1.100 | 2.300)', async () => {
    db.buildings = [buildingOf(1, [single()], { expenses: [recurring(100)] })];
    const o = await overviewOf();
    expect(columns(o)).toEqual([100, 1100, 1200]);
    expect(expensesOf(buildingRow(o, 1))).toEqual([100, 1200]);
    expect(expensesOf(ownerOf(o, A))).toEqual([100, 1200]);
  });

  it('the same when the twelve months are stored rows of the ledger: 100 | 1.100 | 1.200', async () => {
    const e = recurring(100);
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [e],
        ownerMonthlyExpenses: ownerFixedRows(
          e,
          pid(1),
          100,
          [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
        )
      })
    ];
    const o = await overviewOf();
    expect(columns(o)).toEqual([100, 1100, 1200]);
    expect(expensesOf(ownerOf(o, A))).toEqual([100, 1200]);
  });

  it('every figure built on the first one reads the months that have come: the net, the analysis block, the lists', async () => {
    db.buildings = [buildingOf(1, [single()], { expenses: [recurring(100)] })];
    const o = await overviewOf();
    expect(o.totals.net).toBe(-100);
    expect(buildingRow(o, 1).net).toBe(-100);
    expect(buildingRow(o, 1).netProjected).toBe(-1200);
    expect(ownerOf(o, A).net).toBe(-100);
    expect(ownerOf(o, A).netProjected).toBe(-1200);
    expect(sum(o.katanomes.byCategory, (c) => c.amount)).toBe(100);
    expect(sum(o.katanomes.byLabel, (c) => c.amount)).toBe(100);
    expect(sum(o.katanomes.byOwner, (c) => c.amount)).toBe(100);
    expect(sum(o.katanomes.byBuilding, (c) => c.amount)).toBe(100);
  });

  it('the months of a chart are not cut: «monthly» and the paid figure keep the whole year', async () => {
    db.buildings = [buildingOf(1, [single()], { expenses: [recurring(100)] })];
    const o = await overviewOf();
    expect(o.monthly.map((m) => m.expense)).toEqual(Array(12).fill(100));
  });

  it('an apartment empty all year adds its share of every month: 150 | 1.650 | 1.800, the months to come included', async () => {
    db.tenants = [tenantOn(1, [2026, 1], [2028, 12])];
    db.buildings = [
      buildingOf(1, [unitOf(1, [[A, 100]]), unitOf(2, [[B, 100]])], {
        expenses: [recurring(100, { chargeOwnerWhenVacant: true })]
      })
    ];
    const o = await overviewOf();
    expect(columns(o)).toEqual([150, 1650, 1800]);
    // the fixed amount goes to both owners, the empty apartment's share to its own
    expect(expensesOf(ownerOf(o, A))).toEqual([50, 600]);
    expect(expensesOf(ownerOf(o, B))).toEqual([100, 1200]);
  });

  it('a variable expense typed 300 · 200 · 100 for January–March, 15/06/2027: to date 600, the estimate 9 × 200, «Σύνολο» 2.400', async () => {
    setClock(JUN);
    const v = variable();
    db.buildings = [
      buildingOf(
        1,
        [
          unitOf(1, [[A, 100]], {
            monthlyCharges: typedCharges(v, [300, 200, 100])
          })
        ],
        {
          expenses: [v],
          ownerMonthlyExpenses: typedRows(v, pid(1), [300, 200, 100])
        }
      )
    ];
    const o = await overviewOf();
    // April–December: the months with no typed amount, the passed ones (April–June) included
    expect(columns(o)).toEqual([600, 1800, 2400]);
    expect(expensesOf(buildingRow(o, 1))).toEqual([600, 2400]);
    expect(expensesOf(ownerOf(o, A))).toEqual([600, 2400]);
  });

  it('a one-time owner expense dated in a month to come is in the estimate, and in «to date» once its month has come', async () => {
    db.buildings = [
      buildingOf(1, [single()], { expenses: [oneTime(500, [2027, 3])] })
    ];
    expect(columns(await overviewOf())).toEqual([0, 500, 500]);
    setClock('2027-02-15T10:00:00Z');
    expect(columns(await overviewOf())).toEqual([0, 500, 500]);
    setClock('2027-03-15T10:00:00Z');
    expect(columns(await overviewOf())).toEqual([500, 0, 500]);
    setClock('2027-04-15T10:00:00Z');
    expect(columns(await overviewOf())).toEqual([500, 0, 500]);
  });

  it('a repair charged in a month to come is in the estimate until its month comes', async () => {
    const repair = {
      _id: 'rrrrrrrrrrrrrrrr0001',
      title: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ',
      chargeableTo: 'owner',
      estimatedCost: 700,
      actualCost: 700,
      chargeTerm: termOf(2027, 5),
      status: 'planned',
      affectedUnitIds: []
    };
    db.buildings = [buildingOf(1, [single()], { repairs: [repair] })];
    expect(columns(await overviewOf())).toEqual([0, 700, 700]);
    setClock('2027-05-02T10:00:00Z');
    expect(columns(await overviewOf())).toEqual([700, 0, 700]);
  });

  it('a view of a year gone has no months to come: the estimate is the variable part only', async () => {
    const v = variable();
    const fixed = recurring(100, { from: [2026, 1], to: [2026, 12] });
    const vOld = {
      ...v,
      startTerm: termOf(2026, 1),
      endTerm: termOf(2026, 12)
    };
    db.buildings = [
      buildingOf(
        1,
        [
          unitOf(1, [[A, 100]], {
            monthlyCharges: typedCharges(vOld, [300, 200, 100], 2026)
          })
        ],
        {
          expenses: [fixed, vOld],
          ownerMonthlyExpenses: typedRows(vOld, pid(1), [300, 200, 100], 2026)
        }
      )
    ];
    const o = await overviewOf(2026);
    // 12 × 100 and 600 typed; the 9 months with no typed amount: 9 × 200
    expect(columns(o)).toEqual([1800, 1800, 3600]);
    expect(expensesOf(ownerOf(o, A))).toEqual([1800, 3600]);
    // with no variable expense nothing is estimated for a year gone
    db.buildings = [buildingOf(1, [single()], { expenses: [fixed] })];
    expect(columns(await overviewOf(2026))).toEqual([1200, 0, 1200]);
  });

  it('a view of a year to come has no month that has come: to date 0, the estimate the whole year', async () => {
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [recurring(100, { from: [2028, 1], to: [2028, 12] })]
      })
    ];
    const o = await overviewOf(2028);
    expect(columns(o)).toEqual([0, 1200, 1200]);
    expect(expensesOf(buildingRow(o, 1))).toEqual([0, 1200]);
    expect(expensesOf(ownerOf(o, A))).toEqual([0, 1200]);
    expect(o.totals.net).toBe(0);
  });

  it('in December the months that have come are the whole year and nothing is left to estimate', async () => {
    setClock('2027-12-15T10:00:00Z');
    db.buildings = [buildingOf(1, [single()], { expenses: [recurring(100)] })];
    expect(columns(await overviewOf())).toEqual([1200, 0, 1200]);
  });

  it('two buildings: each building holds its own split and the total is their sum', async () => {
    db.buildings = [
      buildingOf(1, [single(1, [[A, 100]])], { expenses: [recurring(100)] }),
      buildingOf(2, [single(2, [[B, 100]])], {
        expenses: [recurring(40, { from: [2027, 1], to: [2027, 6] })]
      })
    ];
    const o = await overviewOf();
    expect(expensesOf(buildingRow(o, 1))).toEqual([100, 1200]);
    // January now, five months to come
    expect(expensesOf(buildingRow(o, 2))).toEqual([40, 240]);
    expect(columns(o)).toEqual([140, 1300, 1440]);
  });
});

// ── 2. the organisation's month, not the server's ──────────────────────────────────────
describe('the months that have come are counted by the organisation’s clock', () => {
  it('00:30 on 01/02/2027 in Athens is still 31/01 in UTC: February has come', async () => {
    setClock('2027-01-31T22:30:00Z');
    db.buildings = [buildingOf(1, [single()], { expenses: [recurring(100)] })];
    expect(columns(await overviewOf())).toEqual([200, 1000, 1200]);
  });

  it('00:30 on 01/01/2027 in Athens is still 31/12/2026 in UTC: 2027 has begun and 2026 is over', async () => {
    setClock('2026-12-31T22:30:00Z');
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [recurring(100, { from: [2026, 1], to: [2027, 12] })]
      })
    ];
    expect(columns(await overviewOf(2027))).toEqual([100, 1100, 1200]);
    expect(columns(await overviewOf(2026))).toEqual([1200, 0, 1200]);
  });
});

// ── 3. each owner's own slices ─────────────────────────────────────────────────────────
describe('an owner’s bracket holds his own slices of the months that have come and of those to come', () => {
  // ΑΛΦΑ's apartment is let until the end of February and empty from March: its share of the
  // expense is his from March on; ΒΗΤΑ's apartment is let throughout
  const twoOwners = () => {
    db.tenants = [
      tenantOn(1, [2026, 1], [2027, 2]),
      tenantOn(2, [2026, 1], [2028, 12])
    ];
    db.buildings = [
      buildingOf(1, [unitOf(1, [[A, 100]]), unitOf(2, [[B, 100]])], {
        expenses: [recurring(40, { chargeOwnerWhenVacant: true, amount: 100 })]
      })
    ];
  };

  it('the months to come are divided by what each owner holds of THEM, not by what he held so far', async () => {
    twoOwners();
    const o = await overviewOf();
    // January: the fixed 40 is shared 20 / 20. To come: February 20 / 20, then March–December
    // 20 + the empty apartment's 50 for ΑΛΦΑ, 20 for ΒΗΤΑ
    expect(expensesOf(ownerOf(o, A))).toEqual([20, 20 + 20 + 10 * 70]);
    expect(expensesOf(ownerOf(o, B))).toEqual([20, 20 + 20 + 10 * 20]);
    expect(columns(o)).toEqual([40, 940, 980]);
  });

  it('an apartment empty all year with co-owners 60 / 40: each holds his own slice of every month to come, not an equal half', async () => {
    // one apartment, empty all year; the expense's share of it is 150 a month and nothing else is owed
    db.buildings = [
      buildingOf(
        1,
        [
          unitOf(1, [
            [A, 60],
            [B, 40]
          ])
        ],
        {
          expenses: [
            recurring(0, {
              amount: 150,
              chargeOwnerWhenVacant: true,
              trackOwnerExpense: false
            })
          ]
        }
      )
    ];
    const o = await overviewOf();
    expect(columns(o)).toEqual([150, 1650, 1800]);
    // January 90 / 60, then 11 months of 90 / 60 to come
    expect(expensesOf(ownerOf(o, A))).toEqual([90, 1080]);
    expect(expensesOf(ownerOf(o, B))).toEqual([60, 720]);
  });

  it('Σ owners = Σ buildings, for the first figures and for the brackets', async () => {
    twoOwners();
    const o = await overviewOf();
    expect(sum(o.perOwner, (p) => p.ownerExpenses)).toBe(
      sum(o.perBuilding, (b) => b.ownerExpenses)
    );
    expect(sum(o.perOwner, (p) => p.ownerExpensesProjected)).toBe(
      sum(o.perBuilding, (b) => b.ownerExpensesProjected)
    );
  });

  it('the average of a variable expense goes by the slices of the building’s lines, as before; the months to come by their own', async () => {
    // fixed 100 a month on a unit of ΑΛΦΑ 60 / ΒΗΤΑ 40; a variable expense typed 90 for January
    // with nothing in the ledger: 11 × 90 = 990 to come, divided 60 / 40 by the slices of the lines
    const v = variable();
    db.buildings = [
      buildingOf(
        1,
        [
          unitOf(
            1,
            [
              [A, 60],
              [B, 40]
            ],
            { monthlyCharges: typedCharges(v, [90]) }
          )
        ],
        { expenses: [recurring(100), v] }
      )
    ];
    const o = await overviewOf();
    expect(columns(o)).toEqual([100, 1100 + 990, 2190]);
    expect(expensesOf(ownerOf(o, A))).toEqual([60, 60 + 660 + 594]);
    expect(expensesOf(ownerOf(o, B))).toEqual([40, 40 + 440 + 396]);
  });

  it('a building with nothing booked at all and a variable estimate: by what the owners own of it', async () => {
    const v = variable();
    db.buildings = [
      buildingOf(
        1,
        [
          unitOf(
            1,
            [
              [A, 60],
              [B, 40]
            ],
            { monthlyCharges: typedCharges(v, [90]) }
          )
        ],
        { expenses: [v] }
      )
    ];
    const o = await overviewOf();
    expect(columns(o)).toEqual([0, 990, 990]);
    expect(expensesOf(ownerOf(o, A))).toEqual([0, 594]);
    expect(expensesOf(ownerOf(o, B))).toEqual([0, 396]);
  });
});

// ── 4. hostile input ───────────────────────────────────────────────────────────────────
describe('hostile input', () => {
  const finite = (o) => {
    const figures = [
      ...columns(o),
      o.totals.net,
      ...o.perBuilding.flatMap((b) => [
        b.ownerExpenses,
        b.ownerExpensesProjected,
        b.net,
        b.netProjected
      ]),
      ...o.perOwner.flatMap((p) => [
        p.ownerExpenses,
        p.ownerExpensesProjected,
        p.net,
        p.netProjected
      ])
    ];
    return figures.every((n) => Number.isFinite(n));
  };

  it('a building with no expense: nothing, and no figure is broken', async () => {
    db.buildings = [buildingOf(1, [single()])];
    const o = await overviewOf();
    expect(columns(o)).toEqual([0, 0, 0]);
    expect(finite(o)).toBe(true);
  });

  it('no building at all', async () => {
    const o = await overviewOf();
    expect(columns(o)).toEqual([0, 0, 0]);
    expect(o.perBuilding).toEqual([]);
    expect(o.perOwner).toEqual([]);
  });

  it('an expense that ended before the view: nothing; one that starts after the view: nothing', async () => {
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [
          recurring(100, { from: [2025, 1], to: [2026, 11] }),
          recurring(100, { from: [2028, 3], to: [2028, 12] })
        ]
      })
    ];
    expect(columns(await overviewOf(2027))).toEqual([0, 0, 0]);
  });

  it('an expense that ends within the year and one that starts within it: the months of each, counted once', async () => {
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [
          recurring(100, { from: [2026, 1], to: [2027, 3] }),
          recurring(10, { from: [2027, 10], to: [2030, 1] })
        ]
      })
    ];
    // January now; February, March of the first and October–December of the second to come
    expect(columns(await overviewOf())).toEqual([100, 200 + 30, 330]);
  });

  it('a year far in the past and one far in the future: no figure is broken', async () => {
    db.buildings = [buildingOf(1, [single()], { expenses: [recurring(100)] })];
    for (const year of [1990, 2000, 2100, 9999]) {
      const o = await overviewOf(year);
      expect(finite(o)).toBe(true);
      expect(columns(o)).toEqual([0, 0, 0]);
    }
  });

  it('a term stored as text in a stored row is counted by its month, once', async () => {
    const e = recurring(100);
    const rows = ownerFixedRows(e, pid(1), 100, [1, 2, 3]);
    rows[0].term = String(rows[0].term);
    rows[2].term = String(rows[2].term);
    db.buildings = [
      buildingOf(1, [single()], { expenses: [e], ownerMonthlyExpenses: rows })
    ];
    const withText = columns(await overviewOf());
    db.buildings[0].ownerMonthlyExpenses.forEach(
      (r) => (r.term = Number(r.term))
    );
    // the same building with every term a number gives the same three columns
    expect(withText).toEqual(columns(await overviewOf()));
    expect(withText).toEqual([100, 1100, 1200]);
  });

  it('an owner with 0 % of a unit: his figures are zero, nobody else’s change, nothing is broken', async () => {
    db.buildings = [
      buildingOf(
        1,
        [
          unitOf(1, [
            [A, 100],
            [B, 0]
          ])
        ],
        { expenses: [recurring(100)] }
      )
    ];
    const o = await overviewOf();
    expect(finite(o)).toBe(true);
    expect(expensesOf(ownerOf(o, A))).toEqual([100, 1200]);
    const b = ownerOf(o, B);
    expect(b ? expensesOf(b) : [0, 0]).toEqual([0, 0]);
    // a unit whose only owner holds 0 %
    db.buildings = [
      buildingOf(1, [unitOf(1, [[A, 0]])], { expenses: [recurring(100)] })
    ];
    const z = await overviewOf();
    expect(finite(z)).toBe(true);
    expect(columns(z)).toEqual([100, 1100, 1200]);
  });

  it('a unit with no owner: its lines go to «Αδιάθετο» in both parts', async () => {
    db.buildings = [
      buildingOf(1, [unitOf(1, [])], { expenses: [recurring(100)] })
    ];
    const o = await overviewOf();
    expect(columns(o)).toEqual([100, 1100, 1200]);
    expect(expensesOf(ownerOf(o, 'Αδιάθετο'))).toEqual([100, 1200]);
  });

  it('GET /dashboard keeps the whole year in its figure', async () => {
    db.buildings = [buildingOf(1, [single()], { expenses: [recurring(100)] })];
    const res = {
      json: jest.fn(),
      send: jest.fn(),
      header: jest.fn(),
      status: jest.fn()
    };
    res.header.mockReturnValue(res);
    res.status.mockReturnValue(res);
    await M.dashboard.all({ realm: REALM, params: {}, query: {} }, res);
    const body = res.json.mock.calls[0][0];
    expect(body.overview.totalYearExpenses).toBe(1200);
    expect(body.expenses.map((m) => m.notPaid + m.paid)).toEqual(
      Array(12).fill(100)
    );
  });
});

// ── 5. random organisations ────────────────────────────────────────────────────────────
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
const monthIndex = (y, m) => y * 12 + m - 1;
const fromIndex = (i) => [Math.floor(i / 12), (i % 12) + 1];

// Buildings of one to four units with owners of different shares (a co-owner with 0 %, some summing to
// less or more than 100, some units with none); tenants whose leases end inside the years
// (the empty apartment's share appears from then on); fixed, one-time and variable expenses
// that start and end inside them; some months stored in the ledger, the rest computed; a
// repair; typed amounts of a variable expense in the first months of 2027.
function randomOrganisation(rand) {
  const names = [A, B, C, D];
  const buildings = [];
  const tenants = [];
  let next = 0;
  const nBuildings = 1 + Math.floor(rand() * 4);
  for (let n = 1; n <= nBuildings; n++) {
    const units = [];
    const expenses = [];
    let rows = [];
    const nUnits = 1 + Math.floor(rand() * 4);
    for (let u = 0; u < nUnits; u++) {
      next += 1;
      const owners = [];
      const used = new Set();
      const k = Math.floor(rand() * 4);
      for (let i = 0; i < k; i++) {
        const name = pick(rand, names);
        if (used.has(name)) continue;
        used.add(name);
        // a unit whose only owners hold 0 % is handed no share of an estimate that has no line yet
        // (as before this order); a co-owner with 0 % is
        owners.push([
          name,
          10 * Math.floor(rand() * 10) || (owners.length ? 0 : 10)
        ]);
      }
      units.push(unitOf(next, owners));
      if (rand() < 0.7) {
        const from = fromIndex(monthIndex(2026, 1) + Math.floor(rand() * 18));
        const to = fromIndex(monthIndex(2027, 1) + Math.floor(rand() * 30));
        tenants.push(tenantOn(next, from, to));
      }
    }
    const nExpenses = Math.floor(rand() * 4);
    for (let i = 0; i < nExpenses; i++) {
      const kind = rand();
      const ownerAmount = 10 * (1 + Math.floor(rand() * 20));
      const amount = rand() < 0.5 ? ownerAmount : ownerAmount + 100;
      const from = fromIndex(monthIndex(2026, 1) + Math.floor(rand() * 24));
      const to =
        rand() < 0.4
          ? [2030, 12]
          : fromIndex(monthIndex(from[0], from[1]) + Math.floor(rand() * 30));
      if (kind < 0.55) {
        const e = recurring(ownerAmount, {
          from,
          to,
          amount,
          chargeOwnerWhenVacant: rand() < 0.5
        });
        expenses.push(e);
        if (rand() < 0.3) {
          const stored = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].filter(
            () => rand() < 0.5
          );
          for (const u of units) {
            rows = rows.concat(
              ownerFixedRows(
                e,
                u.propertyId,
                Math.round(ownerAmount / units.length),
                stored
              )
            );
          }
        }
      } else if (kind < 0.8) {
        expenses.push(
          oneTime(
            ownerAmount,
            fromIndex(monthIndex(2026, 7) + Math.floor(rand() * 18))
          )
        );
      } else {
        const v = variable();
        const typed = Array.from(
          { length: 1 + Math.floor(rand() * 4) },
          () => 10 * (1 + Math.floor(rand() * 30))
        );
        v.__typed = typed;
        expenses.push(v);
        units[0].monthlyCharges = (units[0].monthlyCharges || []).concat(
          typedCharges(v, typed)
        );
        if (rand() < 0.5)
          rows = rows.concat(typedRows(v, units[0].propertyId, typed));
      }
    }
    const repairs =
      rand() < 0.2
        ? [
            {
              _id: `rrrrrrrrrrrrrrrr${hex(n)}`,
              title: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ',
              chargeableTo: 'owner',
              estimatedCost: 100 * (1 + Math.floor(rand() * 8)),
              actualCost: 100 * (1 + Math.floor(rand() * 8)),
              chargeTerm: termOf(
                ...fromIndex(monthIndex(2026, 6) + Math.floor(rand() * 20))
              ),
              status: 'planned',
              affectedUnitIds: []
            }
          ]
        : [];
    buildings.push(
      buildingOf(n, units, { expenses, ownerMonthlyExpenses: rows, repairs })
    );
  }
  return { buildings, tenants };
}

describe('random organisations', () => {
  const ORGANISATIONS = 300;
  // every month of two years, so the year turns inside and the view of the year before, of the
  // year and of the year after the clock's are all seen
  const CLOCKS = Array.from({ length: 12 }, (_, i) => {
    const idx = monthIndex(2026, 7) + i;
    return { y: Math.floor(idx / 12), m: (idx % 12) + 1 };
  });
  // The variable part of a building: the owners' part of the average of the last three typed months
  // of 2027 over the months of 2027 with no typed amount, as the estimate works it out (its values
  // are held to the real save path in variableEstimateMatchesTypedMonth.test.js)
  const variablePart = async (b, view, clock) =>
    (
      await M.building.computeVariableEstimate(
        REALM._id,
        b,
        M.projection.computeBuildingProjection(b, new Map(), view, {
          year: clock.y,
          month: clock.m
        }).variableEstimates
      )
    ).total;

  it('to date + estimate − variable part = the whole-year month-by-month figure; Σ owners = Σ buildings; nothing negative', async () => {
    let checked = 0;
    for (let seed = 1; seed <= ORGANISATIONS; seed++) {
      const rand = mulberry32(seed);
      const org = randomOrganisation(rand);
      db.tenants = org.tenants;
      db.buildings = org.buildings;
      const clocks = [
        CLOCKS[seed % CLOCKS.length],
        CLOCKS[(seed * 7 + 3) % CLOCKS.length]
      ];
      for (const clock of clocks) {
        jest.setSystemTime(new Date(Date.UTC(clock.y, clock.m - 1, 15, 10)));
        for (const view of [clock.y - 1, clock.y, clock.y + 1]) {
          const where = `seed ${seed}, clock ${clock.m}/${clock.y}, view ${view}`;
          const o = await overviewOf(view);
          // END: the months of the view up to the clock's month
          const end = view < clock.y ? 12 : view === clock.y ? clock.m : 0;
          let whole = 0;
          let toDate = 0;
          let variablePartOfAll = 0;
          for (const b of org.buildings) {
            const { owedByTerm } = await M.building.computeOwnerEksodaByMonth(
              REALM._id,
              b,
              view
            );
            let bWhole = 0;
            let bToDate = 0;
            for (const [term, owed] of owedByTerm) {
              bWhole += owed;
              if (Math.floor((Number(term) % 1000000) / 10000) <= end)
                bToDate += owed;
            }
            const vp = await variablePart(b, view, clock);
            const row = buildingRow(o, Number(b.name.slice(-1)));
            expect([where, b.name, row.ownerExpenses]).toEqual([
              where,
              b.name,
              round2(bToDate)
            ]);
            expect([
              where,
              b.name,
              Math.abs(row.ownerExpensesProjected - round2(bWhole + vp)) <=
                0.011
            ]).toEqual([where, b.name, true]);
            whole += bWhole;
            toDate += bToDate;
            variablePartOfAll += vp;
          }
          const [first, estimate] = columns(o);
          expect([where, first]).toEqual([where, round2(toDate)]);
          expect([
            where,
            Math.abs(first + estimate - variablePartOfAll - whole) <=
              0.02 * (org.buildings.length + 1)
          ]).toEqual([where, true]);
          // the dashboard's chart keeps every month
          expect([
            where,
            Math.abs(sum(o.monthly, (m) => m.expense) - whole) <=
              0.02 * (org.buildings.length + 1)
          ]).toEqual([where, true]);
          if (view < clock.y)
            expect([where, round2(estimate)]).toEqual([
              where,
              round2(variablePartOfAll)
            ]);
          if (view > clock.y) expect([where, first]).toEqual([where, 0]);
          // Σ owners = Σ buildings, for the first figures and the brackets
          const slack = 0.02 * (o.perOwner.length + 1);
          expect([
            where,
            Math.abs(
              sum(o.perOwner, (p) => p.ownerExpenses) -
                sum(o.perBuilding, (b) => b.ownerExpenses)
            ) <= slack
          ]).toEqual([where, true]);
          expect([
            where,
            Math.abs(
              sum(o.perOwner, (p) => p.ownerExpensesProjected) -
                sum(o.perBuilding, (b) => b.ownerExpensesProjected)
            ) <= slack
          ]).toEqual([where, true]);
          // nothing negative, no owner holds less than his own first figure
          for (const n of [first, estimate])
            expect([where, n >= 0]).toEqual([where, true]);
          for (const b of o.perBuilding) {
            expect([
              where,
              b.ownerExpenses >= 0,
              b.ownerExpensesProjected >= b.ownerExpenses - 0.005
            ]).toEqual([where, true, true]);
          }
          for (const p of o.perOwner) {
            expect([
              where,
              p.ownerName,
              p.ownerExpenses >= 0,
              p.ownerExpensesProjected >= p.ownerExpenses - 0.005
            ]).toEqual([where, p.ownerName, true, true]);
          }
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(ORGANISATIONS * 6);
  }, 600000);
});
