/* eslint-env node, jest */
/**
 * F2QB — the building page, «Ετήσια προβολή», row «Έξοδα ιδιοκτήτη», and the owner bar of the card
 * «Από 01/01/<έτος>»: `GET /buildings/:id` answers `ownerYear`, the page prints it.
 *
 * The page used to work the figures out in the browser: the whole year under «(έως <μήνα>)»,
 * «(εκτ.)» the literal 0, the owner portion of one-time expenses in no line, no knowledge of a
 * tenancy that ends in a month to come; its bar counted every stored month of the year and
 * nothing of earlier years. The answer now holds the figures «Επισκόπηση» uses:
 *   · toDate — the months that have come (the first number of the overview's bracket of the building)
 *   · toCome — the months after the current one, plus the average of the variable expenses with
 *     no typed amount (`variable`), so toDate + toCome is the bracket
 *   · expenses[] — one line per expense with its name; `other` — what has no expense (repairs, rows
 *     of an expense that is gone); `shares` — the empty and the owner-occupied apartments' shares;
 *     each with its toDate / toCome / total, adding up to the row in every column
 *   · owed — what the building's owners owe up to the current month, earlier years included, less
 *     their payments, netted as the owners' list nets it; paid — what was paid on the rows of
 *     this year's months that have come.
 *
 * The clock is fixed in every test (only `Date` moves), so nothing here depends on the month the
 * suite runs in.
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
  recurring(ownerAmount, { from: at, to: at, isRecurring: false });
// A variable expense (κυμαινόμενο) of 2027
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
// a recorded καταβολή on a row
const paying = (row, amount) => ({
  ...row,
  payments: [
    ...(row.payments || []),
    { amount, date: new Date(Date.UTC(2027, 0, 5)), type: 'transfer' }
  ]
});
const ALL_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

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
  M.dashboard = await import('../managers/dashboardmanager.js');
  M.building = await import('../managers/buildingmanager.js');
  M.owner = await import('../managers/ownermanager.js');
});

beforeEach(() => {
  setClock(JAN);
  db = { tenants: [], buildings: [] };
});
afterAll(() => {
  jest.useRealTimers();
});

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
// GET /buildings/:id of building n, as the page receives it
async function detailOf(n = 1) {
  const res = resOf();
  await M.building.one(
    {
      realm: REALM,
      params: { id: db.buildings.find((b) => b.name === `ΚΤΙΡΙΟ ${n}`)._id }
    },
    res
  );
  return res.json.mock.calls[0][0];
}
const ownerYearOf = async (n = 1) => (await detailOf(n)).ownerYear;
async function overviewOf(year = 2027) {
  const res = resOf();
  await M.dashboard.overview(
    { realm: REALM, params: { year: String(year) } },
    res
  );
  return res.json.mock.calls[0][0];
}
const buildingRow = (o, n) =>
  o.perBuilding.find((b) => b.name === `ΚΤΙΡΙΟ ${n}`);
const sum = (list, pick) => round2(list.reduce((s, x) => s + pick(x), 0));

// The three columns of a row of the card: «(έως <μήνα>)» · «(εκτ.)» · «Σύνολο»
const columns = (x) => [x.toDate, x.toCome, x.total];
const lineOf = (oy, expense) =>
  oy.expenses.find((l) => l.name === expense.name);
// What every sub-row of the card adds up to, in each column
const subRows = (oy) => [
  ...oy.expenses,
  oy.other,
  oy.shares.vacant,
  oy.shares.ownerResident
];
const sumOfSubRows = (oy) =>
  ['toDate', 'toCome', 'total'].map((c) => sum(subRows(oy), (l) => l[c]));
const single = (n = 1, owners = [[A, 100]]) => unitOf(n, owners);

// ── 1. the worked cases ────────────────────────────────────────────────────────────────
describe('the answer holds the months that have come, the estimate, and the lines of the card', () => {
  it('a fixed owner amount of 100 a month for 2027, 15/01/2027: 100 | 1.100 | 1.200, the organisation’s year and month', async () => {
    const e = recurring(100);
    db.buildings = [buildingOf(1, [single()], { expenses: [e] })];
    const oy = await ownerYearOf();
    expect([oy.year, oy.month]).toEqual([2027, 1]);
    expect(columns(oy)).toEqual([100, 1100, 1200]);
    expect(oy.variable).toBe(0);
    expect(oy.expenses).toEqual([
      {
        name: e.name,
        monthly: 100,
        months: 12,
        toDate: 100,
        toCome: 1100,
        total: 1200
      }
    ]);
    expect(columns(oy.other)).toEqual([0, 0, 0]);
    expect(columns(oy.shares.vacant)).toEqual([0, 0, 0]);
    expect(columns(oy.shares.ownerResident)).toEqual([0, 0, 0]);
  });

  it('the same when the twelve months are stored rows of the ledger', async () => {
    const e = recurring(100);
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [e],
        ownerMonthlyExpenses: ownerFixedRows(e, pid(1), 100, ALL_MONTHS)
      })
    ];
    const oy = await ownerYearOf();
    expect(columns(oy)).toEqual([100, 1100, 1200]);
    expect(columns(lineOf(oy, e))).toEqual([100, 1100, 1200]);
  });

  it('the sub-rows add up to the row in every column, and the row is the overview’s first number and bracket', async () => {
    const e = recurring(100);
    db.tenants = [tenantOn(1, [2026, 1], [2028, 12])];
    db.buildings = [
      buildingOf(1, [unitOf(1, [[A, 100]]), unitOf(2, [[B, 100]])], {
        expenses: [e, oneTime(75, [2027, 4])],
        repairs: [
          {
            _id: 'rrrrrrrrrrrrrrrr0001',
            title: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ',
            chargeableTo: 'owners',
            estimatedCost: 300,
            actualCost: 300,
            chargeTerm: termOf(2027, 6),
            status: 'planned',
            affectedUnitIds: []
          }
        ]
      })
    ];
    const oy = await ownerYearOf();
    expect(sumOfSubRows(oy)).toEqual(columns(oy));
    const o = await overviewOf();
    expect([oy.toDate, oy.total]).toEqual([
      buildingRow(o, 1).ownerExpenses,
      buildingRow(o, 1).ownerExpensesProjected
    ]);
  });

  it('an apartment empty all year: its share of every month is in «Μερίδια», the months to come included', async () => {
    const e = recurring(100, { chargeOwnerWhenVacant: true });
    db.tenants = [tenantOn(1, [2026, 1], [2028, 12])];
    db.buildings = [
      buildingOf(1, [unitOf(1, [[A, 100]]), unitOf(2, [[B, 100]])], {
        expenses: [e]
      })
    ];
    const oy = await ownerYearOf();
    expect(columns(oy)).toEqual([150, 1650, 1800]);
    expect(columns(lineOf(oy, e))).toEqual([100, 1100, 1200]);
    expect(columns(oy.shares.vacant)).toEqual([50, 550, 600]);
    expect(columns(oy.shares.ownerResident)).toEqual([0, 0, 0]);
    expect(sumOfSubRows(oy)).toEqual(columns(oy));
  });

  it('an owner-occupied apartment: its share is in the second part of «Μερίδια»', async () => {
    const e = recurring(100, { trackOwnerExpense: false });
    db.buildings = [
      buildingOf(
        1,
        [
          unitOf(1, [[A, 100]]),
          unitOf(2, [[B, 100]], { occupancyType: 'owner_occupied' })
        ],
        { expenses: [e] }
      )
    ];
    db.tenants = [tenantOn(1, [2026, 1], [2028, 12])];
    const oy = await ownerYearOf();
    expect(columns(oy.shares.ownerResident)).toEqual([50, 550, 600]);
    expect(columns(oy.shares.vacant)).toEqual([0, 0, 0]);
    expect(oy.expenses).toEqual([]);
    expect(columns(oy)).toEqual([50, 550, 600]);
  });

  it('a one-time owner expense has a line under its own name: in the estimate until its month comes, in «to date» from then on', async () => {
    const e = oneTime(500, [2027, 3]);
    db.buildings = [buildingOf(1, [single()], { expenses: [e] })];
    let oy = await ownerYearOf();
    expect(columns(oy)).toEqual([0, 500, 500]);
    expect(columns(lineOf(oy, e))).toEqual([0, 500, 500]);
    setClock('2027-03-15T10:00:00Z');
    oy = await ownerYearOf();
    expect(columns(lineOf(oy, e))).toEqual([500, 0, 500]);
    expect(columns(oy)).toEqual([500, 0, 500]);
    // a one-time expense has no «per month × months» to show
    expect(lineOf(oy, e).months).toBe(0);
  });

  it('a one-time owner portion that is stored in the ledger is in the same line', async () => {
    const e = oneTime(500, [2027, 1]);
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [e],
        ownerMonthlyExpenses: ownerFixedRows(e, pid(1), 500, [1])
      })
    ];
    const oy = await ownerYearOf();
    expect(columns(lineOf(oy, e))).toEqual([500, 0, 500]);
    expect(columns(oy.other)).toEqual([0, 0, 0]);
  });

  it('a variable expense typed 300 · 200 · 100 for January–March, 15/06/2027: its line holds 600 to date and the estimate 9 × 200', async () => {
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
    const oy = await ownerYearOf();
    expect(columns(oy)).toEqual([600, 1800, 2400]);
    expect(oy.variable).toBe(1800);
    expect(columns(lineOf(oy, v))).toEqual([600, 1800, 2400]);
    expect(lineOf(oy, v).months).toBe(0);
    expect(columns(oy.other)).toEqual([0, 0, 0]);
  });

  it('two variable expenses: each line holds its own estimate, and they add up to the row', async () => {
    const v1 = variable();
    const v2 = variable();
    db.buildings = [
      buildingOf(
        1,
        [
          unitOf(1, [[A, 100]], {
            monthlyCharges: [
              ...typedCharges(v1, [90]),
              ...typedCharges(v2, [10.01])
            ]
          })
        ],
        { expenses: [v1, v2] }
      )
    ];
    const oy = await ownerYearOf();
    expect(lineOf(oy, v1).toCome).toBe(990);
    expect(lineOf(oy, v2).toCome).toBe(110.11);
    expect(oy.variable).toBe(1100.11);
    expect(sumOfSubRows(oy)).toEqual(columns(oy));
  });

  it('the estimates of two variable expenses that do not add up to the cent are settled on one line, never lost', async () => {
    const v1 = variable();
    const v2 = variable();
    // 11 × 0,005 each: two halves of a cent that round up on their own and down together
    db.buildings = [
      buildingOf(
        1,
        [
          unitOf(1, [[A, 100]], {
            monthlyCharges: [
              ...typedCharges(v1, [0.455]),
              ...typedCharges(v2, [0.455])
            ]
          })
        ],
        { expenses: [v1, v2] }
      )
    ];
    const oy = await ownerYearOf();
    const o = await overviewOf();
    expect(oy.total).toBe(buildingRow(o, 1).ownerExpensesProjected);
    expect(sumOfSubRows(oy)).toEqual(columns(oy));
  });

  it('a repair charged in a month to come is «Λοιπά» to come, and «Λοιπά» to date once its month has come', async () => {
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
    let oy = await ownerYearOf();
    expect(columns(oy.other)).toEqual([0, 700, 700]);
    expect(oy.expenses).toEqual([]);
    expect(columns(oy)).toEqual([0, 700, 700]);
    setClock('2027-05-02T10:00:00Z');
    oy = await ownerYearOf();
    expect(columns(oy.other)).toEqual([700, 0, 700]);
  });

  it('a tenancy that ends in March: the empty apartment’s share starts in April, in the estimate in January and in «to date» from April on', async () => {
    const e = recurring(100, {
      chargeOwnerWhenVacant: true,
      trackOwnerExpense: false
    });
    db.tenants = [
      tenantOn(1, [2026, 1], [2028, 12]),
      tenantOn(2, [2026, 1], [2027, 3])
    ];
    db.buildings = [
      buildingOf(1, [unitOf(1, [[A, 100]]), unitOf(2, [[B, 100]])], {
        expenses: [e]
      })
    ];
    // January: nothing yet, April–December (9 × 50) to come
    let oy = await ownerYearOf();
    expect(columns(oy.shares.vacant)).toEqual([0, 450, 450]);
    // June: April, May, June have come
    setClock(JUN);
    oy = await ownerYearOf();
    expect(columns(oy.shares.vacant)).toEqual([150, 300, 450]);
    // the same year, whatever the month: the total does not move
    expect(oy.total).toBe(450);
  });

  it('owner rows stored ahead of the clock count as the months to come until their month has come', async () => {
    const e = recurring(100);
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [e],
        ownerMonthlyExpenses: ownerFixedRows(
          e,
          pid(1),
          100,
          [1, 2, 3, 4, 5, 6, 7, 8]
        )
      })
    ];
    const oy = await ownerYearOf();
    // January stored; February–August stored, September–December filled in
    expect(columns(oy)).toEqual([100, 1100, 1200]);
    setClock(JUN);
    expect(columns(await ownerYearOf())).toEqual([600, 600, 1200]);
  });

  it('«monthly × months» is the line’s own arithmetic: shown for a recurring expense that is whole, absent when a month differs', async () => {
    const e = recurring(100, { from: [2027, 4], to: [2027, 12] });
    db.buildings = [buildingOf(1, [single()], { expenses: [e] })];
    let oy = await ownerYearOf();
    expect([lineOf(oy, e).monthly, lineOf(oy, e).months]).toEqual([100, 9]);
    expect(lineOf(oy, e).total).toBe(900);
    // one month stored at another amount: the line is what is stored, its arithmetic no longer 100 × 9
    const rows = ownerFixedRows(e, pid(1), 100, [4, 5, 6, 7, 8, 9, 10, 11, 12]);
    rows[2].amount = 60;
    db.buildings = [
      buildingOf(1, [single()], { expenses: [e], ownerMonthlyExpenses: rows })
    ];
    oy = await ownerYearOf();
    expect(lineOf(oy, e).total).toBe(860);
    expect(lineOf(oy, e).monthly * lineOf(oy, e).months).not.toBe(
      lineOf(oy, e).total
    );
  });
});

// ── 2. the owner bar ───────────────────────────────────────────────────────────────────
describe('the owner bar: what the owners owe up to today, earlier years included; what was paid this year', () => {
  const ledger = () => {
    const e = recurring(100, { from: [2026, 1], to: [2027, 12] });
    const rows2026 = ownerFixedRows(e, pid(1), 100, ALL_MONTHS, 2026);
    const rows2027 = ownerFixedRows(e, pid(1), 100, ALL_MONTHS, 2027);
    return { e, rows2026, rows2027 };
  };
  // every month of 2026 paid but December; January 2027 unpaid; February–December of 2027 stored ahead
  const build = (mutate = (x) => x) => {
    const { e, rows2026, rows2027 } = ledger();
    const rows = mutate({
      rows2026: rows2026.map((r, i) => (i < 11 ? paying(r, 100) : r)),
      rows2027
    });
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [e],
        ownerMonthlyExpenses: [...rows.rows2026, ...rows.rows2027]
      })
    ];
  };

  it('a month of last year that is still owed counts in «Οφειλές», every month of this year that has come too; a month to come does not', async () => {
    build();
    const oy = await ownerYearOf();
    // December 2026 (100) + January 2027 (100); the eleven months to come are not owed
    expect(oy.owed).toBe(200);
    // only 2026 was paid: nothing is paid on this year's months that have come
    expect(oy.paid).toBe(0);
  });

  it('a payment on a row of last year lowers «Οφειλές» and is not in «Εξοφλημένα»', async () => {
    build((x) => ({
      ...x,
      rows2026: x.rows2026.map((r, i) => (i === 11 ? paying(r, 70) : r))
    }));
    const oy = await ownerYearOf();
    expect([oy.owed, oy.paid]).toEqual([130, 0]);
  });

  it('a payment on a row of this year’s months that has come lowers «Οφειλές» and is in «Εξοφλημένα»', async () => {
    build((x) => ({
      ...x,
      rows2027: x.rows2027.map((r, i) => (i === 0 ? paying(r, 40) : r))
    }));
    const oy = await ownerYearOf();
    expect([oy.owed, oy.paid]).toEqual([160, 40]);
  });

  it('a payment on a row of a month to come is neither: the month is not owed, and not settled yet', async () => {
    build((x) => ({
      ...x,
      rows2027: x.rows2027.map((r, i) => (i === 2 ? paying(r, 70) : r))
    }));
    const oy = await ownerYearOf();
    expect([oy.owed, oy.paid]).toEqual([200, 0]);
  });

  it('the bar’s second number is «Εξοφλημένα» + «Οφειλές»: a month that is paid in full is there even when nothing is owed', async () => {
    const e = recurring(100);
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [e],
        ownerMonthlyExpenses: [
          paying(ownerFixedRows(e, pid(1), 100, [1])[0], 100)
        ]
      })
    ];
    const oy = await ownerYearOf();
    expect([oy.paid, oy.owed]).toEqual([100, 0]);
  });

  it('owner rows only of months to come: nothing is owed, nothing is paid', async () => {
    const e = recurring(100);
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [e],
        ownerMonthlyExpenses: ownerFixedRows(e, pid(1), 100, [3, 4, 5])
      })
    ];
    const oy = await ownerYearOf();
    expect([oy.owed, oy.paid]).toEqual([0, 0]);
    // and the months to come are in the estimate
    expect(oy.toDate).toBe(100);
  });

  it('Σ «Οφειλές ιδιοκτητών» of the buildings = Σ «Οφειλές» of the owners’ list', async () => {
    const e1 = recurring(100, { from: [2026, 1], to: [2027, 12] });
    const e2 = recurring(60, { from: [2026, 6], to: [2027, 12] });
    db.buildings = [
      buildingOf(
        1,
        [
          unitOf(1, [[A, 100]]),
          unitOf(2, [
            [A, 60],
            [B, 40]
          ])
        ],
        {
          expenses: [e1],
          ownerMonthlyExpenses: [
            ...ownerFixedRows(e1, pid(1), 70, ALL_MONTHS, 2026).map((r, i) =>
              i % 3 === 0 ? paying(r, 25) : r
            ),
            ...ownerFixedRows(e1, pid(2), 30, [1, 2, 3, 12], 2026),
            ...ownerFixedRows(e1, pid(1), 70, [1, 2, 3], 2027),
            ...ownerFixedRows(e1, pid(2), 30, [1, 2, 3], 2027)
          ]
        }
      ),
      buildingOf(2, [single(3, [[B, 100]])], {
        expenses: [e2],
        ownerMonthlyExpenses: ownerFixedRows(
          e2,
          pid(3),
          60,
          [6, 7, 8, 9, 10, 11, 12],
          2026
        )
      })
    ];
    const res = resOf();
    await M.owner.all({ realm: REALM, query: {} }, res);
    const list = res.json.mock.calls[0][0];
    const first = await ownerYearOf(1);
    const second = await ownerYearOf(2);
    expect(round2(first.owed + second.owed)).toBe(
      sum(list, (p) => p.totalOutstanding)
    );
    expect(first.owed).toBeGreaterThan(0);
    expect(second.owed).toBeGreaterThan(0);
  });
});

// ── 3. the organisation's month and year, not the server's ─────────────────────────────
describe('the year and the month are the organisation’s', () => {
  it('00:30 on 01/01/2027 in Athens is still 31/12/2026 in UTC: the answer is of 2027, month 1', async () => {
    setClock('2026-12-31T22:30:00Z');
    const e = recurring(100, { from: [2026, 1], to: [2027, 12] });
    db.buildings = [buildingOf(1, [single()], { expenses: [e] })];
    const oy = await ownerYearOf();
    expect([oy.year, oy.month]).toEqual([2027, 1]);
    expect(columns(oy)).toEqual([100, 1100, 1200]);
  });

  it('00:30 on 01/02/2027 in Athens: February has come', async () => {
    setClock('2027-01-31T22:30:00Z');
    db.buildings = [buildingOf(1, [single()], { expenses: [recurring(100)] })];
    const oy = await ownerYearOf();
    expect(oy.month).toBe(2);
    expect(columns(oy)).toEqual([200, 1000, 1200]);
  });

  it('in December the months that have come are the whole year and nothing is left to estimate', async () => {
    setClock('2027-12-15T10:00:00Z');
    db.buildings = [buildingOf(1, [single()], { expenses: [recurring(100)] })];
    const oy = await ownerYearOf();
    expect(oy.month).toBe(12);
    expect(columns(oy)).toEqual([1200, 0, 1200]);
  });
});

// ── 4. hostile input ───────────────────────────────────────────────────────────────────
describe('hostile input', () => {
  it('a building with no expense and no owner row: zeros, no line, no bar', async () => {
    db.buildings = [buildingOf(1, [single()])];
    const oy = await ownerYearOf();
    expect(columns(oy)).toEqual([0, 0, 0]);
    expect(oy.expenses).toEqual([]);
    expect(columns(oy.other)).toEqual([0, 0, 0]);
    expect([oy.owed, oy.paid]).toEqual([0, 0]);
  });

  it('a building with no unit at all', async () => {
    db.buildings = [buildingOf(1, [], { expenses: [recurring(100)] })];
    const oy = await ownerYearOf();
    expect(columns(oy)).toEqual([100, 1100, 1200]);
    expect([oy.owed, oy.paid]).toEqual([0, 0]);
  });

  it('an expense deleted while its rows remain: its rows are «Λοιπά», and nothing is lost', async () => {
    const gone = recurring(100);
    const kept = recurring(10);
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [kept],
        ownerMonthlyExpenses: ownerFixedRows(gone, pid(1), 100, [1, 2, 3])
      })
    ];
    const oy = await ownerYearOf();
    // the rows of January–March are stored, the other months of the deleted expense have no row
    expect(columns(oy.other)).toEqual([100, 200, 300]);
    expect(oy.expenses.map((l) => l.name)).toEqual([kept.name]);
    expect(sumOfSubRows(oy)).toEqual(columns(oy));
  });

  it('a unit with no owner: its figures are counted as before, nothing owes, nothing is broken', async () => {
    const e = recurring(100);
    db.buildings = [buildingOf(1, [unitOf(1, [])], { expenses: [e] })];
    const oy = await ownerYearOf();
    expect(columns(oy)).toEqual([100, 1100, 1200]);
    expect([oy.owed, oy.paid]).toEqual([0, 0]);
  });

  it('an owner with 0 % of a unit', async () => {
    db.buildings = [
      buildingOf(1, [unitOf(1, [[A, 0]])], { expenses: [recurring(100)] })
    ];
    const oy = await ownerYearOf();
    expect(columns(oy)).toEqual([100, 1100, 1200]);
  });

  it('an expense that ended before the year and one that starts after it: nothing, no line', async () => {
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [
          recurring(100, { from: [2025, 1], to: [2026, 11] }),
          recurring(100, { from: [2028, 3], to: [2028, 12] })
        ]
      })
    ];
    const oy = await ownerYearOf();
    expect(columns(oy)).toEqual([0, 0, 0]);
    expect(oy.expenses).toEqual([]);
  });

  it('a stored row whose term is text is counted by its month, once', async () => {
    const e = recurring(100);
    const rows = ownerFixedRows(e, pid(1), 100, [1, 2, 3]);
    rows[0].term = String(rows[0].term);
    db.buildings = [
      buildingOf(1, [single()], { expenses: [e], ownerMonthlyExpenses: rows })
    ];
    expect(columns(await ownerYearOf())).toEqual([100, 1100, 1200]);
  });

  it('every figure of the answer is a finite number, whatever the data', async () => {
    const e = recurring(100, { ownerAmount: undefined, amount: undefined });
    db.buildings = [
      buildingOf(1, [single()], {
        expenses: [
          e,
          { ...recurring(5), startTerm: undefined, endTerm: undefined }
        ]
      })
    ];
    const oy = await ownerYearOf();
    const numbers = [
      ...columns(oy),
      oy.variable,
      oy.owed,
      oy.paid,
      ...subRows(oy).flatMap(columns)
    ];
    expect(numbers.every((n) => Number.isFinite(n))).toBe(true);
  });
});

// ── 5. what the answer does not touch ──────────────────────────────────────────────────
describe('the list route does not carry the field', () => {
  it('GET /buildings answers no ownerYear, and GET /buildings/:id keeps what it carried', async () => {
    db.buildings = [buildingOf(1, [single()], { expenses: [recurring(100)] })];
    const res = resOf();
    await M.building.all({ realm: REALM, params: {}, query: {} }, res);
    const list = res.json.mock.calls[0][0];
    expect(list).toHaveLength(1);
    expect('ownerYear' in list[0]).toBe(false);
    const detail = await detailOf();
    expect('ownerYear' in detail).toBe(true);
    for (const key of Object.keys(list[0])) expect(key in detail).toBe(true);
  });
});

// ── 6. random organisations ────────────────────────────────────────────────────────────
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

// Buildings of one to four units with owners of different shares (a co-owner with 0 %, some units
// with none); tenants whose leases end inside the years (the empty apartment's share appears from
// then on); fixed, one-time and variable expenses that start and end inside them; some months
// stored in the ledger — a few of them of 2026, a few paid in part or in full — the rest computed;
// a repair; typed amounts of a variable expense in the first months of 2027.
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
        owners.push([
          name,
          10 * Math.floor(rand() * 10) || (owners.length ? 0 : 10)
        ]);
      }
      units.push(
        unitOf(
          next,
          owners,
          rand() < 0.15 ? { occupancyType: 'owner_occupied' } : {}
        )
      );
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
          const stored = ALL_MONTHS.filter(() => rand() < 0.5);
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
        expenses.push(v);
        units[0].monthlyCharges = (units[0].monthlyCharges || []).concat(
          typedCharges(v, typed)
        );
        if (rand() < 0.5)
          rows = rows.concat(typedRows(v, units[0].propertyId, typed));
      }
    }
    // a few rows of 2026, some of them paid in part or in full, one a payment on a month to come
    if (expenses.length && rand() < 0.6) {
      const e = expenses[0];
      const old = ALL_MONTHS.filter(() => rand() < 0.4);
      rows = rows.concat(
        ownerFixedRows(
          e,
          units[0].propertyId,
          10 * (1 + Math.floor(rand() * 9)),
          old,
          2026
        )
      );
    }
    rows = rows.map((r) => {
      const x = rand();
      if (x < 0.15) return paying(r, r.amount);
      if (x < 0.3) return paying(r, Math.round(r.amount / 3));
      return r;
    });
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
  // every month of a year, so the year turns inside and every clock month is seen
  const CLOCKS = Array.from({ length: 12 }, (_, i) => {
    const idx = monthIndex(2026, 7) + i;
    return { y: Math.floor(idx / 12), m: (idx % 12) + 1 };
  });

  it('row = Σ sub-rows in every column; «Σύνολο» = the overview’s bracket; the bar adds up; Σ «Οφειλές» = the owners’ list', async () => {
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
        const where = `seed ${seed}, clock ${clock.m}/${clock.y}`;
        const o = await overviewOf(clock.y);
        const list = resOf();
        await M.owner.all({ realm: REALM, query: {} }, list);
        let owedOfBuildings = 0;
        for (const b of org.buildings) {
          const oy = await M.building.computeOwnerYear(REALM, b);
          const row = buildingRow(o, Number(b.name.slice(-1)));
          expect([where, b.name, oy.year, oy.month]).toEqual([
            where,
            b.name,
            clock.y,
            clock.m
          ]);
          // the overview's first number and bracket of the building
          expect([where, b.name, oy.toDate, oy.total]).toEqual([
            where,
            b.name,
            row.ownerExpenses,
            row.ownerExpensesProjected
          ]);
          // row = Σ sub-rows, in every column
          expect([where, b.name, sumOfSubRows(oy)]).toEqual([
            where,
            b.name,
            columns(oy)
          ]);
          // «Σύνολο» is the two columns
          expect([where, b.name, round2(oy.toDate + oy.toCome)]).toEqual([
            where,
            b.name,
            oy.total
          ]);
          for (const l of subRows(oy)) {
            expect([where, b.name, round2(l.toDate + l.toCome)]).toEqual([
              where,
              b.name,
              l.total
            ]);
          }
          // nothing negative
          for (const n of [
            oy.toDate,
            oy.toCome,
            oy.variable,
            oy.owed,
            oy.paid,
            ...subRows(oy).flatMap(columns)
          ])
            expect([where, b.name, n >= 0]).toEqual([where, b.name, true]);
          owedOfBuildings = round2(owedOfBuildings + oy.owed);
          checked += 1;
        }
        expect([where, owedOfBuildings]).toEqual([
          where,
          sum(list.json.mock.calls[0][0], (p) => p.totalOutstanding)
        ]);
      }
    }
    expect(checked).toBeGreaterThanOrEqual(ORGANISATIONS * 2);
  }, 600000);
});
