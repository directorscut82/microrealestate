/* eslint-env node, jest */
// What saving «Μηνιαία Καταχώρηση» does to the month's stored rows it does NOT post.
//
// The panel posts the VARIABLE expenses of a month; a fixed expense is shown read-only
// and is never posted. A row of a unit-month on a fixed expense is what the engine
// bills INSTEAD of the fixed amount (1_base.ts: `monthlyChargeExpenseIds`) — a bill of
// 150 € on an expense fixed at 100 € is such a row. The save used to remove every row
// of the month that had an expense, posted or not, so the next save of the month
// brought the tenant's line back to 100 €.
//
// Real Building schema (@microrealestate/common as built), the real handler, the real
// rent engine, no database.
import { jest } from '@jest/globals';

const TERM = 2026100100;
const NOV = 2026110100;
const BUILDING = 'aaaaaaaaaaaaaaaaaaaa4002';
const PROPERTY_A = 'aaaaaaaaaaaaaaaaaaaa4001';
const PROPERTY_B = 'aaaaaaaaaaaaaaaaaaaa4003';

// the expenses of the test building, as the database holds them
const X = {
  fixed: {
    _id: 'aaaaaaaaaaaaaaaaaaaa5001',
    name: 'Fixed cleaning',
    type: 'cleaning',
    amount: 100,
    allocationMethod: 'general_thousandths',
    isRecurring: true,
    startTerm: 2026010100
  },
  variable: {
    _id: 'aaaaaaaaaaaaaaaaaaaa5002',
    name: 'Variable power',
    type: 'electricity_common',
    amount: 0,
    isVariable: true,
    allocationMethod: 'general_thousandths',
    isRecurring: true,
    startTerm: 2026010100
  },
  // ended in August: not in force in October
  ended: {
    _id: 'aaaaaaaaaaaaaaaaaaaa5003',
    name: 'Ended lift',
    type: 'elevator',
    amount: 60,
    allocationMethod: 'general_thousandths',
    isRecurring: true,
    startTerm: 2026010100,
    endTerm: 2026080100
  },
  // starts in December: not in force in October
  later: {
    _id: 'aaaaaaaaaaaaaaaaaaaa5004',
    name: 'Later garden',
    type: 'garden',
    amount: 40,
    allocationMethod: 'general_thousandths',
    isRecurring: true,
    startTerm: 2026120100
  }
};
const id = (key) => X[key]._id;
const UNKNOWN = 'aaaaaaaaaaaaaaaaaaaa5099'; // names no expense of the building

let buildingManager;
let BL;
let Building;
const state = { saves: 0, bills: [] };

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
  const OwnerStatement = await import('../../../common/src/utils/ownerstatement.ts');
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');

  // Every export the manager imports, one by one (a factory that spreads the real
  // module carries the real singletons: see test-running-guide.md).
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Building: Object.assign(function () {}, {
        findOne: () => query(state.building),
        find: () => query([state.building])
      }),
      Property: {
        findOne: () => query({ _id: PROPERTY_A, realmId: 'r1', buildingId: BUILDING }),
        find: () => query([{ _id: PROPERTY_A, realmId: 'r1', buildingId: BUILDING }]),
        findOneAndUpdate: () => query(null),
        updateOne: () => query(null)
      },
      Tenant: { find: () => query([]) },
      // the bills of the month (OUTOFRANGE-A: a recorded bill keeps the rows it stands for)
      Bill: { find: () => query(state.bills) },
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
  BL = await import('../businesslogic/index.js');
});

// A building as the database holds it. `units` is [[propertyId, rows], …] — every unit
// has the same χιλιοστά, so a unit's share of an amount is the amount / the unit count.
function store(units, expenses = Object.values(X)) {
  const doc = new Building({
    _id: BUILDING,
    realmId: 'r1',
    name: 'Building 1',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' },
    units: units.map(([propertyId, monthlyCharges], i) => ({
      atakNumber: `9997000000${i}`,
      propertyId,
      isManaged: true,
      occupancyType: 'vacant',
      generalThousandths: 1000 / units.length,
      heatingThousandths: 0,
      elevatorThousandths: 0,
      owners: [{ name: 'ΒΗΤΑ', percentage: 100 }],
      monthlyCharges
    })),
    expenses
  });
  state.saves = 0;
  state.bills = [];
  doc.save = async () => {
    state.saves += 1;
    return doc;
  };
  state.building = doc;
  return doc;
}
// the row a bill, or an earlier save, left on an expense
const row = (key, amount, extra = {}) => ({
  term: TERM,
  amount,
  inputAmount: amount,
  description: X[key].name,
  expenseId: id(key),
  ...extra
});
// a unit's rows as they are stored now, as plain data
const rowsOf = (n = 0) =>
  state.building.units[n].monthlyCharges.map((c) =>
    JSON.parse(JSON.stringify(c.toObject()))
  );
const rowsOn = (key, n = 0) => rowsOf(n).filter((c) => c.expenseId === id(key));
const makeRes = () => {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
};
const save = (expenses, term = TERM) =>
  buildingManager.saveMonthlyStatement(
    {
      realm: { _id: 'r1', locale: 'el' },
      params: { id: BUILDING },
      body: { term: String(term), expenses }
    },
    makeRes()
  );
const post = (key, amount) => ({ expenseId: id(key), amount });

// What the rent engine bills a tenant of the unit for October, built from the building
// as it is stored now: the lines of the month itself (not shares carried in from another).
const engineLines = (propertyId = PROPERTY_A) => {
  const contract = {
    begin: new Date('2026-07-01'),
    end: new Date('2027-06-30'),
    frequency: 'months',
    properties: [
      {
        propertyId,
        rent: 500,
        expenses: [],
        entryDate: new Date('2026-07-01'),
        exitDate: new Date('2027-06-30'),
        property: { name: 'ΑΚΙΝΗΤΟ ΑΛΦΑ' }
      }
    ],
    buildings: [state.building.toObject()],
    rents: []
  };
  return BL.computeRent(contract, '01/10/2026 00:00', null).buildingCharges.filter(
    (l) => !l.forTerm
  );
};
// …summed by expense. The id is read in lower case: two lines of one expense whose ids
// differ only in letter case are still two lines of ONE expense.
const billedIn = (propertyId) => {
  const billed = {};
  for (const l of engineLines(propertyId)) {
    const key = String(l.expenseId).toLowerCase();
    billed[key] = Math.round(((billed[key] || 0) + l.amount) * 100) / 100;
  }
  return billed;
};

describe('a save keeps the rows of the expenses it does not post', () => {
  it.each([
    ['a share marked to be carried', { carry: true }],
    ['a share from before the mark', {}]
  ])(
    'the row on a fixed expense stays as it is while the variable one is rebuilt (%s)',
    async (_what, mark) => {
      store([[PROPERTY_A, [row('fixed', 150, mark), row('variable', 20, mark)]]]);
      const before = rowsOf();
      expect(before[0]).toMatchObject({ amount: 150, inputAmount: 150, ...mark });
      await save([post('variable', 80)]);
      // the fixed expense is not posted: its row is exactly what was stored
      expect(rowsOf()[0]).toEqual(before[0]);
      expect(rowsOn('fixed')).toEqual([before[0]]);
      // the variable one is replaced by what was posted; it keeps its id and its mark
      expect(rowsOn('variable')).toEqual([
        { ...before[1], amount: 80, inputAmount: 80 }
      ]);
    }
  );

  it('an empty list of expenses removes nothing that is in force this month', async () => {
    store([[PROPERTY_A, [row('fixed', 150, { carry: true }), row('variable', 20)]]]);
    const before = rowsOf();
    await save([]);
    expect(rowsOf()).toEqual(before);
  });

  it.each([
    ['0', { amount: 0 }],
    ['no figure at all', {}]
  ])('an expense posted with %s loses its rows and gets none; the fixed row stays', async (_what, figure) => {
    store([[PROPERTY_A, [row('fixed', 150, { carry: true }), row('variable', 20)]]]);
    const [fixed] = rowsOf();
    await save([{ expenseId: id('variable'), ...figure }]);
    expect(rowsOf()).toEqual([fixed]);
  });

  // (OUTOFRANGE-A: «go» holds for rows no recorded bill stands for; those a bill stands for
  // stay, below)
  it('rows of an expense that ended, one that has not started (no bill recorded for them), and an id that names no expense go, posted or not', async () => {
    store([
      [
        PROPERTY_A,
        [
          row('ended', 60),
          row('later', 40),
          { ...row('fixed', 1), expenseId: UNKNOWN },
          { ...row('fixed', 2), expenseId: 'e-old' },
          row('fixed', 150, { carry: true })
        ]
      ]
    ]);
    const kept = rowsOn('fixed');
    await save([post('variable', 80)]);
    expect(rowsOf().filter((c) => c.expenseId !== id('variable'))).toEqual(kept);
    // the same with nothing posted
    store([
      [PROPERTY_A, [row('ended', 60), row('later', 40), row('fixed', 150, { carry: true })]]
    ]);
    await save([]);
    expect(rowsOf().map((c) => c.expenseId)).toEqual([id('fixed')]);
  });

  it('rows of an expense that ended and of one that has not started stay while a bill recorded with a charge stands for them; posted, they are replaced', async () => {
    const recorded = (key, amount) => ({
      _id: `b-${key}`,
      realmId: 'r1',
      buildingId: BUILDING,
      expenseId: id(key),
      term: TERM,
      totalAmount: amount,
      chargedAmount: amount
    });
    store([
      [
        PROPERTY_A,
        [row('ended', 60), row('later', 40), row('fixed', 150, { carry: true })]
      ]
    ]);
    state.bills = [recorded('ended', 60), recorded('later', 40)];
    const before = rowsOf();
    await save([post('variable', 80)]);
    expect(rowsOf().filter((c) => c.expenseId !== id('variable'))).toEqual(
      before
    );
    await save([]);
    expect(rowsOf().filter((c) => c.expenseId !== id('variable'))).toEqual(
      before
    );
    // the bill's own save (its charge changed or taken back) names its expense: replaced
    await save([post('later', 0)]);
    expect(rowsOf().map((c) => c.expenseId)).toEqual([
      id('ended'),
      id('fixed'),
      id('variable')
    ]);
  });

  it('rows of other months, a manual charge and a repair charge stay; an ambiguous legacy row goes', async () => {
    // two expenses called alike: a row of that name with no expense cannot be told apart
    const twins = [
      X.fixed,
      { ...X.variable, _id: 'aaaaaaaaaaaaaaaaaaaa5011', name: 'Twin' },
      { ...X.variable, _id: 'aaaaaaaaaaaaaaaaaaaa5012', name: 'Twin' }
    ];
    store(
      [
        [
          PROPERTY_A,
          [
            { term: TERM, amount: 9, description: 'Twin' },
            { term: TERM, amount: 7, description: 'By hand' },
            { term: TERM, amount: 30, description: 'Repair: Roof', repairId: 'r-1' },
            { ...row('fixed', 150), term: NOV },
            row('fixed', 150)
          ]
        ]
      ],
      twins
    );
    const [, manual, repair, november, fixed] = rowsOf();
    await save([]);
    expect(rowsOf()).toEqual([manual, repair, november, fixed]);
  });

  it('a unit whose rows hold no fixed row is not given one, and the other unit keeps its own', async () => {
    store([
      [PROPERTY_A, [row('fixed', 150, { carry: true })]],
      [PROPERTY_B, [row('variable', 10)]]
    ]);
    const [a] = rowsOf(0);
    await save([post('variable', 80)]);
    expect(rowsOf(0).filter((c) => c.expenseId === id('fixed'))).toEqual([a]);
    expect(rowsOn('fixed', 1)).toEqual([]);
    // 80 shared by two units
    expect(rowsOf(1).map((c) => [c.expenseId, c.amount, c.inputAmount])).toEqual([
      [id('variable'), 40, 80]
    ]);
  });

  it.each([
    ['marked', { carry: true }],
    ['from before the mark', {}]
  ])(
    'a fixed expense that IS posted (as a bill does) is replaced; the row keeps its id and its mark (%s)',
    async (_what, mark) => {
      store([[PROPERTY_A, [row('fixed', 150, mark)]]]);
      const [before] = rowsOf();
      await save([post('fixed', 180)]);
      expect(rowsOf()).toEqual([{ ...before, amount: 180, inputAmount: 180 }]);
    }
  );

  it('the id of a stored row is compared as the building stores it: in upper case it is still the posted expense', async () => {
    store([[PROPERTY_A, [row('fixed', 150, { expenseId: id('fixed').toUpperCase() })]]]);
    await save([post('fixed', 180)]);
    expect(rowsOf().map((c) => [c.expenseId, c.inputAmount])).toEqual([
      [id('fixed'), 180]
    ]);
  });

  it('a stored id in upper case does not make a row of an expense in force go; it is kept with the expense’s own id and nothing else of it changes', async () => {
    store([[PROPERTY_A, [row('fixed', 150, { carry: true, expenseId: id('fixed').toUpperCase() })]]]);
    const [before] = rowsOf();
    await save([post('variable', 80)]);
    expect(rowsOf().filter((c) => c.expenseId !== id('variable'))).toEqual([
      { ...before, expenseId: id('fixed') }
    ]);
  });

  it('a row of ANOTHER month is not touched, whatever the letter case of its id', async () => {
    store([
      [PROPERTY_A, [{ ...row('fixed', 150), term: NOV, expenseId: id('fixed').toUpperCase() }]]
    ]);
    const before = rowsOf();
    await save([post('variable', 80)]);
    expect(rowsOf().filter((c) => c.term === NOV)).toEqual(before);
  });
});

// What the rent engine bills after the save: one unit, one tenant, October.
describe('the engine after the save bills what the landlord recorded', () => {
  it('150 on the fixed expense, then a figure typed for the variable one: 150 and that figure, not 100, not 250', async () => {
    store([[PROPERTY_A, [row('fixed', 150, { carry: true })]]]);
    // before any save: the row wins over the fixed amount
    expect(billedIn()).toEqual({ [id('fixed')]: 150 });
    await save([post('variable', 80)]);
    expect(billedIn()).toEqual({
      [id('fixed')]: 150,
      [id('variable')]: 80
    });
    // saved again with another figure: nothing drifts
    await save([post('variable', 95)]);
    expect(billedIn()).toEqual({
      [id('fixed')]: 150,
      [id('variable')]: 95
    });
  });

  // The save finds a row's expense by `expenses.id()`, which reads an id in another
  // letter case; the engine compares the TEXT. A kept row left with its id in another case
  // was billed together with the live expense (150 + 50) and no later save cleared it.
  it('a row stored with the id in another letter case is billed INSTEAD of the live expense, after the save and after the next', async () => {
    store([
      [PROPERTY_A, [row('fixed', 150, { carry: true, expenseId: id('fixed').toUpperCase() })]],
      [PROPERTY_B, []]
    ]);
    const [stored] = rowsOf();
    await save([post('variable', 80)]);
    // the unit that holds the row: 150, not 150 + 50
    expect(billedIn(PROPERTY_A)).toEqual({
      [id('fixed')]: 150,
      [id('variable')]: 40
    });
    // the other unit: the live 50
    expect(billedIn(PROPERTY_B)).toEqual({
      [id('fixed')]: 50,
      [id('variable')]: 40
    });
    await save([post('variable', 95)]);
    expect(rowsOf()[0]._id).toBe(stored._id);
    expect(billedIn(PROPERTY_A)).toEqual({ [id('fixed')]: 150, [id('variable')]: 47.5 });
  });

  it('the variable figure cleared: the recorded 150 is still what is billed', async () => {
    store([[PROPERTY_A, [row('fixed', 150, { carry: true }), row('variable', 80)]]]);
    await save([post('variable', 0)]);
    expect(billedIn()).toEqual({
      [id('fixed')]: 150
    });
  });
});

// The rule, on buildings nobody wrote by hand. Reproducible: a fixed seed.
describe('on random buildings, a save replaces what it posts and nothing else that is in force', () => {
  const mulberry32 = (a) => () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const RUNS = 400;

  // the kinds of expense a building holds, as the database stores them
  const kinds = [
    { amount: 100, isVariable: false, startTerm: 2026010100 }, // fixed
    { amount: 0, isVariable: true, startTerm: 2026010100 }, // variable
    { amount: 60, startTerm: 2026010100, endTerm: 2026080100 }, // ended
    { amount: 40, startTerm: 2026120100 }, // not started
    { amount: 25, isRecurring: false, startTerm: TERM }, // one-off, this month
    { amount: 25, isRecurring: false, startTerm: NOV } // one-off, another month
  ];
  const activeKinds = new Set([0, 1, 4]);

  it(`holds on ${RUNS} of them`, async () => {
    let checkedKept = 0;
    let checkedGone = 0;
    let checkedRebuilt = 0;
    let checkedRespelled = 0;
    let checkedEngine = 0;
    for (let run = 0; run < RUNS; run++) {
      const rnd = mulberry32(run + 1);
      const pick = (n) => Math.floor(rnd() * n);
      const unitCount = 1 + pick(4);
      const expenseCount = 2 + pick(5);
      const expenses = Array.from({ length: expenseCount }, (_, i) => {
        const kind = pick(kinds.length);
        return {
          _id: `aaaaaaaaaaaaaaaaaaaa6${String(i).padStart(3, '0')}`,
          name: `Expense ${i}`,
          type: 'other',
          allocationMethod: 'general_thousandths',
          isRecurring: true,
          ...kinds[kind],
          kind
        };
      });
      // an expense's id as a row may hold it: exact, in upper case, or in mixed case
      const spelled = (expenseId) => {
        const r = rnd();
        if (r < 0.2) return expenseId.toUpperCase();
        if (r < 0.35) return [...expenseId].map((ch, i) => (i % 2 ? ch : ch.toUpperCase())).join('');
        return expenseId;
      };
      // rows of the month: any expense, an id that names none, other months, a manual
      // charge, a repair charge. Stored figures end in .5, posted ones are whole.
      const units = Array.from({ length: unitCount }, (_, u) => {
        const rows = [];
        for (const e of expenses) {
          if (rnd() < 0.5) {
            rows.push({
              term: TERM,
              amount: 100 + pick(90) + 0.5,
              inputAmount: 100 + pick(90) + 0.5,
              description: e.name,
              expenseId: spelled(e._id),
              ...(rnd() < 0.5 ? { carry: true } : {})
            });
          }
          if (rnd() < 0.1) {
            rows.push({ term: NOV, amount: 150.5, description: e.name, expenseId: spelled(e._id) });
          }
        }
        if (rnd() < 0.3) {
          rows.push({
            term: TERM,
            amount: 120.5,
            description: 'Stale',
            expenseId: rnd() < 0.5 ? 'aaaaaaaaaaaaaaaaaaaa6999' : 'e-gone'
          });
        }
        if (rnd() < 0.3) rows.push({ term: TERM, amount: 7.5, description: 'By hand' });
        if (rnd() < 0.3) {
          rows.push({ term: TERM, amount: 30.5, description: 'Repair: Roof', repairId: 'r-1' });
        }
        return [`aaaaaaaaaaaaaaaaaaaa7${String(u).padStart(3, '0')}`, rows];
      });
      const doc = store(
        units,
        expenses.map(({ kind: _kind, ...e }) => e)
      );
      const before = units.map((_, u) => rowsOf(u));
      // a random subset is posted, with whole amounts (0 clears)
      const posted = new Map();
      for (const e of expenses) {
        if (rnd() < 0.5) posted.set(e._id, pick(4) === 0 ? 0 : 1 + pick(90));
      }
      await save(
        [...posted].map(([expenseId, amount]) => ({ expenseId, amount }))
      );

      for (let u = 0; u < unitCount; u++) {
        const after = rowsOf(u);
        // the rows that stay: as they were, but for an id in another letter case, which
        // is written exact (the engine matches a row to its expense by the text)
        const mustStay = [];
        for (const c of before[u]) {
          if (c.term !== TERM || c.repairId || !c.expenseId) {
            mustStay.push([c, c]);
            continue;
          }
          const e = expenses.find((x) => x._id === c.expenseId.toLowerCase());
          if (e && activeKinds.has(e.kind) && !posted.has(e._id)) {
            mustStay.push([c, { ...c, expenseId: e._id }]);
          }
        }
        for (const [was, want] of mustStay) {
          expect(after).toContainEqual(want);
          checkedKept++;
          if (want.expenseId !== was.expenseId) checkedRespelled++;
        }
        // …and nothing else survives, but the rows built from what was posted
        const rest = after.filter((c) => !mustStay.some(([m]) => m._id === c._id));
        for (const c of rest) {
          const e = expenses.find((x) => x._id === c.expenseId);
          expect(e).toBeDefined();
          expect(posted.get(e._id)).toBeGreaterThan(0);
          expect(c.inputAmount).toBe(posted.get(e._id));
          expect(c.term).toBe(TERM);
          checkedRebuilt++;
        }
        // one rebuilt row per posted figure, and none for a cleared or unposted one
        for (const e of expenses) {
          const built = rest.filter((c) => c.expenseId === e._id);
          expect(built).toHaveLength(posted.get(e._id) > 0 ? 1 : 0);
        }
        checkedGone += before[u].length - mustStay.length;
        // …and the engine bills no expense of this unit's month twice: a row that stays
        // is billed INSTEAD of its expense, never together with it
        const perExpense = {};
        for (const l of engineLines(units[u][0]).filter((x) => x.expenseId)) {
          const key = String(l.expenseId).toLowerCase();
          perExpense[key] = (perExpense[key] || 0) + 1;
        }
        for (const [expense, n] of Object.entries(perExpense)) {
          expect({ unit: u, expense, lines: n }).toEqual({ unit: u, expense, lines: 1 });
        }
        checkedEngine++;
      }
      expect(doc.units).toHaveLength(unitCount);
    }
    // the generator really exercised every branch
    expect(checkedKept).toBeGreaterThan(500);
    expect(checkedGone).toBeGreaterThan(500);
    expect(checkedRebuilt).toBeGreaterThan(300);
    expect(checkedRespelled).toBeGreaterThan(100);
    expect(checkedEngine).toBeGreaterThan(800);
  }, 120000);
});
