/* eslint-env node, jest */
// What each unit's `monthlyCharges` hold after «Μηνιαία Καταχώρηση» is saved — pinned.
//
// The unit's share of a typed figure was worked out inline in `saveMonthlyStatement`. The estimate
// of the months with no typed amount (ORDER VE) needs the very same share, so those lines were
// moved into one function both call. A move must change nothing: these are the rows the save
// stored BEFORE the move, case by case — every allocation method the statement can meet, the
// tenant groups of «equal» (a tenant of two apartments is ONE party), the correction of a
// variable expense saved with «fixed», and a method posted in the entry itself.
//
// Real Building schema (@microrealestate/common as built), the real handler, no database.
import { jest } from '@jest/globals';

const TERM = 2027030100;
const BUILDING = 'aaaaaaaaaaaaaaaaaaaa6002';
const P = [1, 2, 3, 4].map((n) => `aaaaaaaaaaaaaaaaaaaa600${n + 2}`);
const THOUSANDTHS = [100, 200, 300, 400];
const SURFACE = [20, 30, 50, 100];

const expense = (n, extra) => ({
  _id: `aaaaaaaaaaaaaaaaaaaa700${n}`,
  name: `ΔΟΚΙΜΗ ΕΞΟΔΟ ${n}`,
  type: 'other',
  isRecurring: true,
  isVariable: true,
  amount: 0,
  startTerm: 2027010100,
  ...extra
});
const X = {
  equal: expense(1, { allocationMethod: 'equal' }),
  thousandths: expense(2, { allocationMethod: 'general_thousandths' }),
  surface: expense(3, { allocationMethod: 'by_surface' }),
  // a variable expense saved with «fixed»: the typed total is split as «equal»
  fixedAtZero: expense(4, {
    allocationMethod: 'fixed',
    customAllocations: [{ propertyId: P[0], value: 80 }]
  }),
  // «fixed» with an amount of its own keeps its allocation
  fixedWithAmount: expense(5, {
    allocationMethod: 'fixed',
    isVariable: false,
    amount: 60,
    customAllocations: [
      { propertyId: P[0], value: 10 },
      { propertyId: P[1], value: 50 }
    ]
  }),
  ratio: expense(6, {
    allocationMethod: 'custom_ratio',
    customAllocations: [
      { propertyId: P[0], value: 1 },
      { propertyId: P[1], value: 1 },
      { propertyId: P[2], value: 2 }
    ]
  })
};

let buildingManager;
let Building;
const state = { building: null, tenants: [] };

beforeAll(async () => {
  ({ default: Building } = await import(
    '../../../common/dist/collections/building.js'
  ));
  class ServiceError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }
  const query = (v) => {
    const p = Promise.resolve(v);
    p.lean = async () => v;
    p.select = () => query(v);
    return p;
  };
  const OwnerStatement = await import(
    '../../../common/src/utils/ownerstatement.ts'
  );
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Building: Object.assign(function () {}, {
        findOne: () => query(state.building),
        find: () => query([state.building])
      }),
      Property: {
        findOne: () => query(null),
        find: () => query([]),
        findOneAndUpdate: () => query(null),
        updateOne: () => query(null)
      },
      // the tenants are read with a projection (who holds which unit, from when to when); the
      // rent recompute of the save reads them whole, and has none to recompute here
      Tenant: {
        find: (filter, projection) => query(projection ? state.tenants : [])
      },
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
    Pagination: {},
    Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) },
    Crypto: { encrypt: (v) => v, decrypt: (v) => v }
  }));
  buildingManager = await import('../managers/buildingmanager.js');
});

// Four apartments: the first two are one tenant's, the third another's, the fourth is empty
function store() {
  state.tenants = [
    {
      _id: 'aaaaaaaaaaaaaaaaaaaa8001',
      beginDate: new Date(Date.UTC(2026, 0, 1)),
      endDate: new Date(Date.UTC(2028, 11, 31)),
      properties: [{ propertyId: P[0] }, { propertyId: P[1] }]
    },
    {
      _id: 'aaaaaaaaaaaaaaaaaaaa8002',
      beginDate: new Date(Date.UTC(2026, 0, 1)),
      endDate: new Date(Date.UTC(2028, 11, 31)),
      properties: [{ propertyId: P[2] }]
    }
  ];
  const doc = new Building({
    _id: BUILDING,
    realmId: 'r1',
    name: 'Building 1',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' },
    units: P.map((propertyId, i) => ({
      atakNumber: `9997000000${i}`,
      propertyId,
      isManaged: true,
      occupancyType: 'vacant',
      generalThousandths: THOUSANDTHS[i],
      heatingThousandths: 0,
      elevatorThousandths: 0,
      surface: SURFACE[i],
      owners: [{ name: 'ΒΗΤΑ', percentage: 100 }],
      monthlyCharges: []
    })),
    expenses: Object.values(X)
  });
  doc.save = async () => doc;
  state.building = doc;
  return doc;
}
const makeRes = () => {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
};
const save = (entries, term = TERM) =>
  buildingManager.saveMonthlyStatement(
    {
      realm: { _id: 'r1', locale: 'el' },
      params: { id: BUILDING },
      body: { term: String(term), expenses: entries }
    },
    makeRes()
  );
// what each apartment holds of the expense after the save: [amount, inputAmount, description]
const heldBy = (key) =>
  state.building.units.map((u) =>
    u.monthlyCharges
      .filter((c) => c.expenseId === X[key]._id)
      .map((c) => [c.term, c.amount, c.inputAmount, c.description])
  );
// the figure typed, as the rows hold it (inputAmount is the whole typed figure on every row)
const rowOf = (key, amount, typedFigure) => [
  TERM,
  amount,
  typedFigure,
  X[key].name
];

describe('the share of each unit in a typed figure is what the save stored before the move', () => {
  it('equal: one share per PARTY — a tenant of two apartments is one party; the empty apartment is its own', async () => {
    store();
    await save([{ expenseId: X.equal._id, amount: 100 }]);
    // 3 parties (the tenant of apartments 1 + 2, the tenant of 3, the empty 4): 33,33 · 33,33 · 33,34;
    // apartment 2 carries nothing (its tenant's share is on apartment 1)
    expect(heldBy('equal')).toEqual([
      [rowOf('equal', 33.33, 100)],
      [],
      [rowOf('equal', 33.33, 100)],
      [rowOf('equal', 33.34, 100)]
    ]);
  });

  it('general thousandths: each unit its thousandths of the figure; the last unit takes the cents', async () => {
    store();
    await save([{ expenseId: X.thousandths._id, amount: 100 }]);
    expect(heldBy('thousandths')).toEqual([
      [rowOf('thousandths', 10, 100)],
      [rowOf('thousandths', 20, 100)],
      [rowOf('thousandths', 30, 100)],
      [rowOf('thousandths', 40, 100)]
    ]);
  });

  it('by surface: each unit its square metres of the figure', async () => {
    store();
    await save([{ expenseId: X.surface._id, amount: 90.01 }]);
    // 90,01 × 20 / 200 = 9,001 · × 30 / 200 = 13,5015 · × 50 / 200 = 22,5025; the last takes the rest
    expect(heldBy('surface')).toEqual([
      [rowOf('surface', 9, 90.01)],
      [rowOf('surface', 13.5, 90.01)],
      [rowOf('surface', 22.5, 90.01)],
      [rowOf('surface', 45.01, 90.01)]
    ]);
  });

  it('custom ratio 1 : 1 : 2 over three units: the figure in those proportions', async () => {
    store();
    await save([{ expenseId: X.ratio._id, amount: 80 }]);
    expect(heldBy('ratio')).toEqual([
      [rowOf('ratio', 20, 80)],
      [rowOf('ratio', 20, 80)],
      [rowOf('ratio', 40, 80)],
      []
    ]);
  });

  it('«fixed» on an expense with no amount of its own (a variable one): the typed total is split as «equal»', async () => {
    store();
    await save([{ expenseId: X.fixedAtZero._id, amount: 100 }]);
    expect(heldBy('fixedAtZero')).toEqual([
      [rowOf('fixedAtZero', 33.33, 100)],
      [],
      [rowOf('fixedAtZero', 33.33, 100)],
      [rowOf('fixedAtZero', 33.34, 100)]
    ]);
  });

  it('«fixed» on an expense with an amount of its own keeps its own allocation', async () => {
    store();
    await save([{ expenseId: X.fixedWithAmount._id, amount: 100 }]);
    expect(heldBy('fixedWithAmount')).toEqual([
      [rowOf('fixedWithAmount', 10, 100)],
      [rowOf('fixedWithAmount', 50, 100)],
      [],
      []
    ]);
  });

  it('a method posted in the entry itself wins over the expense’s', async () => {
    store();
    await save([
      {
        expenseId: X.equal._id,
        amount: 100,
        allocationMethod: 'general_thousandths'
      }
    ]);
    expect(heldBy('equal')).toEqual([
      [rowOf('equal', 10, 100)],
      [rowOf('equal', 20, 100)],
      [rowOf('equal', 30, 100)],
      [rowOf('equal', 40, 100)]
    ]);
  });

  it('the description of the entry names the row; the figure is stamped whole on every row', async () => {
    store();
    await save([
      {
        expenseId: X.thousandths._id,
        amount: 50,
        description: 'ΔΟΚΙΜΗ ΛΟΓΑΡΙΑΣΜΟΣ'
      }
    ]);
    const held = state.building.units.map((u) =>
      u.monthlyCharges.map((c) => [c.amount, c.inputAmount, c.description])
    );
    expect(held).toEqual([
      [[5, 50, 'ΔΟΚΙΜΗ ΛΟΓΑΡΙΑΣΜΟΣ']],
      [[10, 50, 'ΔΟΚΙΜΗ ΛΟΓΑΡΙΑΣΜΟΣ']],
      [[15, 50, 'ΔΟΚΙΜΗ ΛΟΓΑΡΙΑΣΜΟΣ']],
      [[20, 50, 'ΔΟΚΙΜΗ ΛΟΓΑΡΙΑΣΜΟΣ']]
    ]);
  });
});

// Who is a party of «equal» is read for the month the statement is FOR, not for the clock's month.
describe('the share is worked out for the month of the statement, whatever month the clock says', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('one tenant of two apartments until March: a statement of 200 for JUNE, saved in December 2026, gives each of the five apartments 40', async () => {
    // Only `Date` moves: promises, timers and next-ticks keep running.
    jest.useFakeTimers({
      now: new Date('2026-12-15T10:00:00Z'),
      doNotFake: [
        'hrtime',
        'nextTick',
        'performance',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'setInterval',
        'clearInterval',
        'setTimeout',
        'clearTimeout'
      ]
    });
    const five = [...P, 'aaaaaaaaaaaaaaaaaaaa6007'];
    const lease = (id, ns, to) => ({
      _id: id,
      beginDate: new Date(Date.UTC(2026, 0, 1)),
      endDate: to,
      properties: ns.map((n) => ({ propertyId: five[n] }))
    });
    state.tenants = [
      // apartments 1 and 2: one tenant, who is gone from April
      lease(
        'aaaaaaaaaaaaaaaaaaaa8011',
        [0, 1],
        new Date(Date.UTC(2027, 2, 31))
      ),
      lease('aaaaaaaaaaaaaaaaaaaa8012', [2], new Date(Date.UTC(2028, 11, 31))),
      lease('aaaaaaaaaaaaaaaaaaaa8013', [3], new Date(Date.UTC(2028, 11, 31)))
    ];
    const doc = new Building({
      _id: BUILDING,
      realmId: 'r1',
      name: 'Building 1',
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' },
      units: five.map((propertyId, i) => ({
        atakNumber: `9997000001${i}`,
        propertyId,
        isManaged: true,
        occupancyType: 'vacant',
        generalThousandths: 200,
        heatingThousandths: 0,
        elevatorThousandths: 0,
        surface: 50,
        owners: [{ name: 'ΒΗΤΑ', percentage: 100 }],
        monthlyCharges: []
      })),
      expenses: [X.equal]
    });
    doc.save = async () => doc;
    state.building = doc;
    const JUNE = 2027060100;
    await save([{ expenseId: X.equal._id, amount: 200 }], JUNE);
    // in June the tenant of 1 and 2 is gone: five parties, 40 each. With the party count of the
    // clock's month (December: four parties, apartments 1 and 2 one of them) it would be 50, 0, 50, 50, 50
    expect(
      doc.units.map((u) =>
        u.monthlyCharges.filter((c) => c.term === JUNE).map((c) => c.amount)
      )
    ).toEqual([[40], [40], [40], [40], [40]]);
  });
});
