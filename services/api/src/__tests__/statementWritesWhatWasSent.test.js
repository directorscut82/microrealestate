/* eslint-env node, jest */
// STATEMENT (order of 26/12/2026, B6 / B8): saving a month writes what it was sent.
//
// The owner side of «Μηνιαία Καταχώρηση» removed EVERY owner row of the month of source
// `expense` (and the building-wide credits) whenever `ownerExpenses` was present, and rebuilt
// only the ones it was sent: an owner figure saved for one expense re-split the others, and
// an empty list removed them all. The bill bridge posted EVERY expense of the month with the
// bill, so a bill on one expense re-split the others by today's method (40 / 35 / 25 became
// 33,33 each after a method change). Now: the owner side removes and rebuilds only the owner
// rows of the expenses it names; the bridge posts the bill's expense only.
//
// Real Building schema (@microrealestate/common as built), the real handler, the real bridge
// entries, the real owner helpers; no database. Synthetic data only.
import { jest } from '@jest/globals';
import fs from 'node:fs';

const TERM = 2026100100;
const NOV = 2026110100;
const BUILDING = 'aaaaaaaaaaaaaaaaaaaa8002';
const P = [
  'aaaaaaaaaaaaaaaaaaaa8101',
  'aaaaaaaaaaaaaaaaaaaa8102',
  'aaaaaaaaaaaaaaaaaaaa8103'
];

// the expenses of the test building, as the database holds them
const variable = (_id, name, extra = {}) => ({
  _id,
  name,
  type: 'other',
  amount: 0,
  isVariable: true,
  allocationMethod: 'general_thousandths',
  isRecurring: true,
  startTerm: 2026010100,
  ...extra
});
const H = 'aaaaaaaaaaaaaaaaaaaa8201'; // ΔΟΚΙΜΗ Θέρμανση: tenants and owners
const L = 'aaaaaaaaaaaaaaaaaaaa8202'; // ΔΟΚΙΜΗ Ανελκυστήρας: tenants and owners
const W = 'aaaaaaaaaaaaaaaaaaaa8203'; // ΔΟΚΙΜΗ Νερό: tenants only, an empty flat's share to its owner
const EXPENSES = [
  variable(H, 'ΔΟΚΙΜΗ Θέρμανση', { trackOwnerExpense: true, ownerAmount: 0 }),
  variable(L, 'ΔΟΚΙΜΗ Ανελκυστήρας', {
    allocationMethod: 'equal',
    trackOwnerExpense: true,
    ownerAmount: 0
  }),
  variable(W, 'ΔΟΚΙΜΗ Νερό', { chargeOwnerWhenVacant: true })
];
const NAME = Object.fromEntries(EXPENSES.map((e) => [e._id, e.name]));

let bm;
let billmanager;
let ownermanager;
let OwnerStatement;
let BL;
let buildRowsForTerm;
let Building;
const state = { bills: [], posts: [] };
// A stored bill matched against a query of the bill code (equality, $exists, $in, $nin).
const sameKeys = (doc, q) =>
  Object.entries(q || {}).every(([k, v]) => {
    const have = doc[k];
    if (v === null) return have == null;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if ('$exists' in v) return (have !== undefined) === v.$exists;
      if ('$in' in v) return v.$in.includes(have ?? null);
      if ('$nin' in v) return !v.$nin.includes(have);
    }
    return String(have) === String(v);
  });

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
  OwnerStatement = await import('../../../common/src/utils/ownerstatement.ts');
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  // Every export the managers import, one by one (a factory that spreads the real module
  // carries the real singletons: see test-running-guide.md).
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Building: Object.assign(function () {}, {
        // `.lean()` gives the building as it is stored (`state.raw` when a test stored one raw)
        findOne: () => {
          const p = query(state.building);
          p.lean = async () => state.raw || state.building;
          return p;
        },
        find: () => query([state.building])
      }),
      Property: {
        findOne: () => query(null),
        find: () => query([]),
        findOneAndUpdate: () => query(null),
        updateOne: () => query(null)
      },
      Tenant: { find: () => query([]) },
      Bill: {
        find: (q) => query(state.bills.filter((b) => sameKeys(b, q))),
        findOne: (q) => query(state.bills.find((b) => sameKeys(b, q)) || null),
        updateOne: async (q, u) => {
          const hit = state.bills.find((b) => sameKeys(b, q));
          if (hit) Object.assign(hit, u.$set || {});
          return { matchedCount: hit ? 1 : 0 };
        },
        deleteOne: async (q) => {
          const before = state.bills.length;
          state.bills = state.bills.filter((b) => !sameKeys(b, q));
          return { deletedCount: before - state.bills.length };
        }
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
    Service: {
      getInstance: () => ({
        envConfig: { getValues: () => ({ PORT: 1 }) },
        createServiceToken: async () => 'token'
      })
    },
    Crypto: { encrypt: (v) => v, decrypt: (v) => v }
  }));
  // The bridge's self-call to the statement route, answered by the real handler.
  jest.unstable_mockModule('axios', () => ({
    default: {
      post: async (url, body) => {
        state.posts.push(JSON.parse(JSON.stringify(body)));
        const res = makeRes();
        await bm.saveMonthlyStatement(
          {
            realm: { _id: 'r1', locale: 'el' },
            // the bridge's own call: a service token
            user: { type: 'service', role: 'administrator', realmId: 'r1' },
            params: { id: /buildings\/([^/]+)\//.exec(url)[1] },
            body
          },
          res
        );
        return { data: res.json.mock.calls[0][0] };
      }
    }
  }));
  bm = await import('../managers/buildingmanager.js');
  billmanager = await import('../managers/billmanager.js');
  ownermanager = await import('../managers/ownermanager.js');
  BL = await import('../businesslogic/index.js');
  // The panel's own row builder (webapps/landlord/src/utils/monthRows.js, with the two files it
  // imports), loaded from its source: the landlord package is not `type: module`, so jest would
  // load it as CommonJS and find no export (as commonChargesNotIncome.test.js loads its window).
  const landlord = (file) =>
    fs
      .readFileSync(
        new URL(
          `../../../../webapps/landlord/src/utils/${file}`,
          import.meta.url
        ),
        'utf8'
      )
      .replace(/^import .*$/gm, '')
      .replace(/^export /gm, '');
  ({ buildRowsForTerm } = new Function(
    `${['variableExpense.js', 'expenseRows.js', 'monthRows.js'].map(landlord).join('\n')}\nreturn { buildRowsForTerm };`
  )());
});

// ── the building ───────────────────────────────────────────────────────────────────────
const tRow = (expenseId, amount, inputAmount, term = TERM) => ({
  term,
  amount,
  inputAmount,
  description: NAME[expenseId],
  expenseId
});
const oRow = (expenseId, i, amount, extra = {}) => ({
  term: TERM,
  expenseId,
  amount,
  propertyId: P[i],
  description: NAME[expenseId],
  source: 'expense',
  ...extra
});
const payment = (amount, reference) => ({
  date: new Date('2026-10-15T00:00:00Z'),
  amount,
  type: 'transfer',
  reference
});
// The month as two saves left it: Θέρμανση 100 by χιλιοστά (40 / 35 / 25) on the tenants, and
// owner figures Θέρμανση 100 (40 / 35 / 25), Ανελκυστήρας 30 (10 each).
const MONTH = () => ({
  units: [0, 1, 2].map((i) => [
    tRow(H, [40, 35, 25][i], 100),
    tRow(L, 20, 60),
    tRow(H, [40, 35, 25][i], 100, NOV)
  ]),
  owners: [
    oRow(H, 0, 40, { payments: [payment(40, 'ΔΟΚΙΜΗ-Π1')], paid: true }),
    oRow(H, 1, 35, { paid: true, paidDate: new Date('2026-10-20T00:00:00Z') }),
    oRow(H, 2, 25, { payments: [payment(10, 'ΔΟΚΙΜΗ-Π2')] }),
    oRow(L, 0, 10),
    oRow(L, 1, 10, { payments: [payment(10, 'ΔΟΚΙΜΗ-Π3')], paid: true }),
    oRow(L, 2, 10),
    // what an earlier save of Θέρμανση left for a payment it could not place
    {
      term: TERM,
      expenseId: H,
      amount: 0,
      propertyId: null,
      description: NAME[H],
      source: 'credit',
      payments: [payment(5, 'ΔΟΚΙΜΗ-Π4')]
    }
  ]
});

function store({ units, owners }, expenses = EXPENSES) {
  const doc = new Building({
    _id: BUILDING,
    realmId: 'r1',
    name: 'ΔΟΚΙΜΗ ΚΤΙΡΙΟ',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' },
    units: units.map((monthlyCharges, i) => ({
      atakNumber: `9998000000${i}`,
      propertyId: P[i],
      isManaged: true,
      occupancyType: 'vacant',
      generalThousandths: [400, 350, 250][i],
      heatingThousandths: 0,
      elevatorThousandths: 0,
      owners: [
        {
          name: `ΔΟΚΙΜΗ ΙΔΙΟΚΤΗΤΗΣ ${i + 1}`,
          taxId: `99900008${i}`,
          percentage: 100
        }
      ],
      monthlyCharges
    })),
    ownerMonthlyExpenses: owners,
    expenses
  });
  doc.save = async () => doc;
  state.building = doc;
  state.raw = null;
  return doc;
}
const plain = (x) => JSON.parse(JSON.stringify(x.toObject ? x.toObject() : x));
const tenantRows = () =>
  state.building.units.map((u) => u.monthlyCharges.map(plain));
const ownerRows = () => state.building.ownerMonthlyExpenses.map(plain);
const ownerRowsOf = (expenseId, sources = ['expense', 'credit']) =>
  ownerRows().filter(
    (o) =>
      o.term === TERM && o.expenseId === expenseId && sources.includes(o.source)
  );
const tenantRowsOf = (expenseId, term = TERM) =>
  tenantRows().map((rows) =>
    rows.filter((c) => c.expenseId === expenseId && c.term === term)
  );
// every recorded owner payment of the month, by its reference
const paymentsOf = () =>
  ownerRows()
    .filter((o) => o.term === TERM)
    .flatMap((o) => (o.payments || []).map((p) => `${p.reference} ${p.amount}`))
    .sort();
const makeRes = () => {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
};
// A save as the panel sends it (a signed-in landlord), or with `user` the bridge's service call.
const save = (body, user = { type: 'user', role: 'administrator' }) =>
  bm.saveMonthlyStatement(
    {
      realm: { _id: 'r1', locale: 'el' },
      user,
      params: { id: BUILDING },
      body: { term: String(TERM), ...body }
    },
    makeRes()
  );
const entry = (expenseId, amount) => ({
  expenseId,
  amount,
  description: NAME[expenseId]
});
const methodOf = (expenseId, allocationMethod) => {
  state.building.expenses.id(expenseId).allocationMethod = allocationMethod;
};

// ── S2 ─────────────────────────────────────────────────────────────────────────────────
describe('S2 — the owners’ side rewrites the owner rows of the expenses it names, and only those', () => {
  it('an owner figure saved for Ανελκυστήρας leaves Θέρμανση’s owner rows, their payments and its credit as they are', async () => {
    store(MONTH());
    const heating = ownerRowsOf(H);
    await save({ expenses: [], ownerExpenses: [entry(L, 60)] });
    expect(ownerRowsOf(H)).toEqual(heating);
    // Ανελκυστήρας rebuilt from 60, by its own method; Δ2's paid 10 is carried onto its 20
    expect(
      ownerRowsOf(L).map((o) => [
        o.propertyId,
        o.amount,
        (o.payments || []).map((p) => p.reference)
      ])
    ).toEqual([
      [P[0], 20, []],
      [P[1], 20, ['ΔΟΚΙΜΗ-Π3']],
      [P[2], 20, []]
    ]);
    expect(paymentsOf()).toEqual(
      ['ΔΟΚΙΜΗ-Π1 40', 'ΔΟΚΙΜΗ-Π2 10', 'ΔΟΚΙΜΗ-Π3 10', 'ΔΟΚΙΜΗ-Π4 5'].sort()
    );
  });

  it('the empty list removes nothing', async () => {
    store(MONTH());
    const before = ownerRows();
    await save({ expenses: [], ownerExpenses: [] });
    expect(ownerRows()).toEqual(before);
  });

  it('a paid owner row whose expense was not sent keeps its payment and its paid state, after a method change too', async () => {
    store(MONTH());
    methodOf(H, 'equal');
    const [d1, d2] = ownerRowsOf(H, ['expense']);
    await save({ expenses: [], ownerExpenses: [entry(L, 90)] });
    const [a1, a2] = ownerRowsOf(H, ['expense']);
    expect(a1).toEqual(d1); // 40 paid by a payment
    expect(a2).toEqual(d2); // 35 marked paid by hand
    expect([a1.paid, a2.paid, a2.paidDate]).toEqual([
      true,
      true,
      '2026-10-20T00:00:00.000Z'
    ]);
  });

  it('the expense it names: rebuilt, its payments carried as before (a same figure keeps them on their flats)', async () => {
    store(MONTH());
    await save({ expenses: [], ownerExpenses: [entry(H, 100)] });
    expect(
      ownerRowsOf(H).map((o) => [
        o.source,
        o.propertyId,
        o.amount,
        o.paid,
        (o.payments || []).map((p) => p.reference)
      ])
    ).toEqual([
      ['expense', P[0], 40, true, ['ΔΟΚΙΜΗ-Π1']],
      // the building-wide credit's 5 goes, as it always did, onto the largest share with room
      // for it: Δ2's, whose paid flag was set by hand with no payment behind it
      ['expense', P[1], 35, false, ['ΔΟΚΙΜΗ-Π4']],
      ['expense', P[2], 25, false, ['ΔΟΚΙΜΗ-Π2']]
    ]);
    expect(ownerRowsOf(L)).toHaveLength(3);
    expect(paymentsOf()).toEqual(
      ['ΔΟΚΙΜΗ-Π1 40', 'ΔΟΚΙΜΗ-Π2 10', 'ΔΟΚΙΜΗ-Π3 10', 'ΔΟΚΙΜΗ-Π4 5'].sort()
    );
  });

  it('the expense it names with 0: its rows go, what was paid on them stays as credits; the others stay', async () => {
    store(MONTH());
    const lift = ownerRowsOf(L);
    await save({ expenses: [], ownerExpenses: [entry(H, 0)] });
    expect(ownerRowsOf(L)).toEqual(lift);
    expect(
      ownerRowsOf(H).map((o) => [
        o.source,
        o.amount,
        (o.payments || []).map((p) => p.reference)
      ])
    ).toEqual([
      ['credit', 0, ['ΔΟΚΙΜΗ-Π1']],
      ['credit', 0, ['ΔΟΚΙΜΗ-Π2']],
      ['credit', 0, ['ΔΟΚΙΜΗ-Π4']]
    ]);
    expect(paymentsOf()).toEqual(
      ['ΔΟΚΙΜΗ-Π1 40', 'ΔΟΚΙΜΗ-Π2 10', 'ΔΟΚΙΜΗ-Π3 10', 'ΔΟΚΙΜΗ-Π4 5'].sort()
    );
  });

  it('no ownerExpenses at all: the owners’ side is not touched (as before)', async () => {
    store(MONTH());
    const before = ownerRowsOf(H).concat(ownerRowsOf(L));
    await save({ expenses: [entry(W, 30)] });
    expect(ownerRowsOf(H).concat(ownerRowsOf(L))).toEqual(before);
  });
});

// ── B8, the tenants' side: after a method change, a save of another row ────────────────
describe('B8 — after a method change, a save that does not name the expense leaves its rows', () => {
  it('Θέρμανση 40 / 35 / 25 stays when Ανελκυστήρας is saved (this month and a closed one)', async () => {
    store(MONTH());
    methodOf(H, 'equal');
    const now = tenantRowsOf(H);
    const closed = tenantRowsOf(H, NOV);
    await save({ expenses: [entry(L, 90)] });
    expect(tenantRowsOf(H)).toEqual(now);
    expect(tenantRowsOf(H, NOV)).toEqual(closed);
  });

  it('Θέρμανση’s own row saved: split again by today’s method (the one re-split left)', async () => {
    store(MONTH());
    methodOf(H, 'equal');
    await save({ expenses: [entry(H, 100)] });
    expect(tenantRowsOf(H).map((r) => r.map((c) => c.amount))).toEqual([
      [33.33],
      [33.33],
      [33.34]
    ]);
  });
});

// ── S3 ─────────────────────────────────────────────────────────────────────────────────
// What the bridge posts for a bill (`bridgeChargeToStatement`: `{ term, expenses, onlyPosted }`;
// that it does is pinned by «R1 — through the bridge itself» below).
const bill = (expenseId, amount) =>
  save(
    {
      expenses: billmanager.buildStatementEntries(
        state.building.toObject(),
        expenseId,
        amount,
        NAME[expenseId],
        TERM
      ),
      onlyPosted: true
    },
    { type: 'service', role: 'administrator', realmId: 'r1' }
  );

describe('S3 — the bill bridge posts the bill’s expense only', () => {
  it('the entries: the bill’s expense with the month’s figure, nothing else', () => {
    store(MONTH());
    expect(
      billmanager.buildStatementEntries(
        state.building.toObject(),
        L,
        75,
        NAME[L],
        TERM
      )
    ).toEqual([{ expenseId: L, amount: 75, description: NAME[L] }]);
    expect(
      billmanager.buildStatementEntries(
        state.building.toObject(),
        W,
        0,
        NAME[W],
        TERM
      )
    ).toEqual([{ expenseId: W, amount: 0, description: NAME[W] }]);
  });

  it.each([
    ['recorded', [50]],
    ['a second bill added (the month’s sum)', [50, 80]],
    ['replaced', [50, 70]],
    ['deleted, undone', [50, 0]]
  ])(
    'a bill on Ανελκυστήρας %s after Θέρμανση’s method changed: Θέρμανση’s rows and owner rows identical',
    async (_what, sums) => {
      store(MONTH());
      methodOf(H, 'equal');
      const heating = [tenantRowsOf(H), tenantRowsOf(H, NOV), ownerRowsOf(H)];
      for (const sum of sums) await bill(L, sum);
      expect([tenantRowsOf(H), tenantRowsOf(H, NOV), ownerRowsOf(H)]).toEqual(
        heating
      );
      // the bill's own expense: what the month's figure gives by its method, as a save of that
      // figure alone gives it (the bridge posted the same entry for it before)
      const last = sums[sums.length - 1];
      const lift = tenantRowsOf(L).map((r) =>
        r.map((c) => [c.amount, c.inputAmount])
      );
      store(MONTH());
      methodOf(H, 'equal');
      await save({ expenses: [entry(L, last)] });
      expect(lift).toEqual(
        tenantRowsOf(L).map((r) => r.map((c) => [c.amount, c.inputAmount]))
      );
      expect(lift.flat().length).toBe(last > 0 ? 3 : 0);
    }
  );
});

// ── REPAIR R1: a bill changes the rows of its own expense and nothing else ────────────────────
// An expense that starts in November with October rows: a bill recorded on it for October (the
// window allows it, with its charge on). A bill on ANOTHER October expense removed those rows
// once it no longer posted every expense of the month.
const S = 'aaaaaaaaaaaaaaaaaaaa8205';
const withLaterExpense = () => {
  NAME[S] = 'ΔΟΚΙΜΗ Αποθήκη';
  const month = MONTH();
  month.units.forEach((rows, i) =>
    rows.push(tRow(S, [22, 19.25, 13.75][i], 55))
  );
  return store(month, [...EXPENSES, variable(S, NAME[S], { startTerm: NOV })]);
};
describe('R1 — a bill on another expense leaves the rows of an expense not in force that month', () => {
  it.each([
    ['recorded', [80]],
    ['replaced', [80, 70]],
    ['deleted', [80, 0]]
  ])(
    'a bill on Ανελκυστήρας %s: the out-of-force expense’s rows identical',
    async (_what, sums) => {
      withLaterExpense();
      const later = tenantRowsOf(S);
      expect(later.flat()).toHaveLength(3);
      for (const sum of sums) await bill(L, sum);
      expect(tenantRowsOf(S)).toEqual(later);
    }
  );

  it('R6: `onlyPosted` from a signed-in caller is ignored: the save clears as the panel’s does', async () => {
    withLaterExpense();
    state.building.expenses.id(L).trackOwnerExpense = false;
    await save({ expenses: [entry(L, 80)], onlyPosted: true });
    expect(tenantRowsOf(S)).toEqual([[], [], []]);
    expect(ownerRowsOf(L, ['expense'])).toEqual([]);
  });

  it('a save from the panel still clears them, as it always did', async () => {
    withLaterExpense();
    await save({ expenses: [entry(L, 80)] });
    expect(tenantRowsOf(S)).toEqual([[], [], []]);
  });

  it('an expense that no longer exists: a bill’s save clears its rows, as it always did', async () => {
    withLaterExpense();
    state.building.expenses.pull(S);
    await bill(L, 80);
    expect(tenantRowsOf(S)).toEqual([[], [], []]);
  });

  it('through the bridge itself (a bill’s charge taken back): it posts its own expense with onlyPosted, the other rows identical', async () => {
    withLaterExpense();
    const later = tenantRowsOf(S);
    const heating = tenantRowsOf(H);
    const bills = {
      realmId: 'r1',
      buildingId: BUILDING,
      expenseId: L,
      term: TERM,
      status: 'pending'
    };
    state.bills = [
      {
        ...bills,
        _id: 'aaaaaaaaaaaaaaaaaaaa9001',
        totalAmount: 40,
        chargedAmount: 40
      },
      {
        ...bills,
        _id: 'aaaaaaaaaaaaaaaaaaaa9002',
        totalAmount: 20,
        chargedAmount: 20
      }
    ];
    state.posts = [];
    await billmanager.takeChargeBack('r1', 'aaaaaaaaaaaaaaaaaaaa9001', 'zero');
    expect(state.posts).toEqual([
      {
        term: TERM,
        expenses: [{ expenseId: L, amount: 20, description: NAME[L] }],
        onlyPosted: true
      }
    ]);
    expect(tenantRowsOf(S)).toEqual(later);
    expect(tenantRowsOf(H)).toEqual(heating);
    expect(tenantRowsOf(L).map((r) => r.map((c) => c.inputAmount))).toEqual([
      [20],
      [20],
      [20]
    ]);
  });
});

// ── REPAIR R2: an owner figure whose box is gone is removed by the panel's save, as on nas ────
// Ανελκυστήρας holds owner rows of 10 each (Δ2's paid by Π3). Once its expense no longer takes a
// typed owner figure that month the panel shows no box for it; the next save from the panel
// removes those rows (the payment kept as a credit), as every panel save did on nas. A bill's save
// does not (it never did), and Θέρμανση's owner rows, whose box is shown, stay as stored.
describe('R2 — owner rows whose box the panel no longer shows', () => {
  const lift = () =>
    ownerRowsOf(L, ['expense', 'credit', 'owner-fixed']).map((o) => [
      o.source,
      o.propertyId && o.propertyId.slice(-1),
      o.amount,
      (o.payments || []).map((p) => p.reference)
    ]);
  const goneWithCredit = [['credit', '2', 0, ['ΔΟΚΙΜΗ-Π3']]];
  const expenseOf = (id) => state.building.expenses.id(id);
  it.each([
    [
      'owner tracking turned off',
      () => (expenseOf(L).trackOwnerExpense = false)
    ],
    [
      'the expense ended before the month',
      () => (expenseOf(L).endTerm = 2026090100)
    ],
    ['the expense deleted', () => state.building.expenses.pull(L)]
  ])(
    '%s, then a save of a tenants’ row: removed, the payment a credit; Θέρμανση’s as stored',
    async (_what, change) => {
      store(MONTH());
      const heating = ownerRowsOf(H);
      change();
      await save({ expenses: [entry(W, 30)] });
      expect(lift()).toEqual(goneWithCredit);
      expect(ownerRowsOf(H)).toEqual(heating);
    }
  );

  it('owner tracking turned off, then a save of another owner row: removed, the payment a credit', async () => {
    store(MONTH());
    expenseOf(L).trackOwnerExpense = false;
    await save({ expenses: [], ownerExpenses: [entry(H, 100)] });
    expect(lift()).toEqual(goneWithCredit);
  });

  it('changed to «Σταθερό» 36 for the owners: after a save the owners owe 12 each, once', async () => {
    store(MONTH());
    Object.assign(expenseOf(L), { isVariable: false, ownerAmount: 36 });
    await save({ expenses: [entry(W, 30)] });
    expect(lift()).toEqual([
      ...goneWithCredit,
      ['owner-fixed', '1', 12, []],
      ['owner-fixed', '2', 12, []],
      ['owner-fixed', '3', 12, []]
    ]);
  });

  it('a bill’s save cleans no owner row (it never did)', async () => {
    store(MONTH());
    expenseOf(L).trackOwnerExpense = false;
    const before = ownerRowsOf(L);
    await bill(W, 40);
    expect(ownerRowsOf(L)).toEqual(before);
  });
});

// ── REPAIR2 R4: what the panel shows and what a save keeps are one answer, for every shape ──
// Every shape a stored expense can have (isRecurring true/false/null/absent/0/1/'' · isVariable
// true/false/null/absent · trackOwnerExpense true/false/null/absent · ownerAmount and amount
// 0/36/null/absent/'36' · «Σταθερό» or «Ισομερής» · before its start, in force, its end month,
// after its end), stored RAW with typed owner rows for October: the building is read through the
// real `GET /buildings/:id` handler, the panel's own row builder (utils/monthRows.js) says
// whether it shows an owner box, and a save of ANOTHER row (a tenants' one) must keep the
// expense's typed owner rows exactly when the box is shown.
describe('R4 — the grid: the panel’s owner box and the save agree on every stored shape', () => {
  const ABSENT = Symbol('absent');
  const values = {
    isRecurring: [true, false, null, ABSENT, 0, 1, ''],
    isVariable: [true, false, null, ABSENT],
    trackOwnerExpense: [true, false, null, ABSENT],
    ownerAmount: [0, 36, null, ABSENT, '36'],
    amount: [0, 36, null, ABSENT, '36'],
    allocationMethod: ['fixed', 'equal'],
    months: [
      ['before its start', { startTerm: NOV }],
      ['in force', { startTerm: 2026010100 }],
      ['its end month', { startTerm: 2026010100, endTerm: TERM }],
      ['after its end', { startTerm: 2026010100, endTerm: 2026090100 }]
    ]
  };
  const shapes = [];
  for (const isRecurring of values.isRecurring)
    for (const isVariable of values.isVariable)
      for (const trackOwnerExpense of values.trackOwnerExpense)
        for (const ownerAmount of values.ownerAmount)
          for (const amount of values.amount)
            for (const allocationMethod of values.allocationMethod)
              for (const [month, terms] of values.months) {
                const fields = {
                  isRecurring,
                  isVariable,
                  trackOwnerExpense,
                  ownerAmount,
                  amount
                };
                const shape = { type: 'other', allocationMethod, ...terms };
                for (const [k, v] of Object.entries(fields))
                  if (v !== ABSENT) shape[k] = v;
                if (allocationMethod === 'fixed') {
                  shape.customAllocations = P.map((propertyId) => ({
                    propertyId,
                    value: 12
                  }));
                }
                shapes.push({
                  label: JSON.stringify({ ...fields, allocationMethod, month }),
                  shape
                });
              }
  // a few shapes per building: the save removes rows one by one, so a big building is slow
  const PER_BUILDING = 20;
  const hex = (n) => n.toString(16).padStart(24, '0');

  it(`${shapes.length} shapes: no shape differs`, async () => {
    expect(shapes).toHaveLength(7 * 4 * 4 * 5 * 5 * 2 * 4);
    const differ = [];
    let shown = 0;
    for (let from = 0; from < shapes.length; from += PER_BUILDING) {
      const batch = shapes.slice(from, from + PER_BUILDING).map((s, i) => ({
        ...s,
        _id: hex(0xe00000 + from + i)
      }));
      const raw = {
        _id: BUILDING,
        realmId: 'r1',
        name: 'ΔΟΚΙΜΗ ΚΤΙΡΙΟ',
        address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' },
        __v: 3,
        units: P.map((propertyId, i) => ({
          _id: hex(0xd00000 + i),
          atakNumber: `9998000000${i}`,
          propertyId,
          isManaged: true,
          occupancyType: 'vacant',
          generalThousandths: [400, 350, 250][i],
          owners: [
            {
              name: `ΔΟΚΙΜΗ ΙΔΙΟΚΤΗΤΗΣ ${i + 1}`,
              taxId: `99900008${i}`,
              percentage: 100
            }
          ],
          monthlyCharges: []
        })),
        expenses: [
          ...batch.map((s, i) => ({
            _id: s._id,
            name: `ΔΟΚΙΜΗ ${from + i}`,
            ...s.shape
          })),
          { ...EXPENSES[2], _id: W }
        ],
        ownerMonthlyExpenses: batch.flatMap((s, i) =>
          P.map((propertyId, u) => ({
            _id: hex(0xc00000 + 3 * (from + i) + u),
            term: TERM,
            expenseId: s._id,
            amount: 10,
            propertyId,
            description: `ΔΟΚΙΜΗ ${from + i}`,
            source: 'expense',
            payments: [],
            paid: false,
            paidDate: null
          }))
        )
      };
      // as the driver stores it, and as mongoose reads it back (defaults filled, values cast)
      state.raw = JSON.parse(JSON.stringify(raw));
      const doc = Building.hydrate(JSON.parse(JSON.stringify(raw)));
      doc.save = async () => doc;
      state.building = doc;
      // what the panel reads: the real GET /buildings/:id answer, through JSON
      const res = makeRes();
      await bm.one(
        { realm: { _id: 'r1', locale: 'el' }, params: { id: BUILDING } },
        res
      );
      const answer = JSON.parse(JSON.stringify(res.json.mock.calls[0][0]));
      // the answer is the record as stored, not as mongoose fills it in (no default, no cast)
      expect(answer.expenses).toEqual(state.raw.expenses);
      const boxes = new Set(
        buildRowsForTerm(answer, String(TERM), true)
          .filter((r) => r.kind === 'variable')
          .map((r) => r.expenseId)
      );
      // a save of another row: the tenants' «ΔΟΚΙΜΗ Νερό»
      await save({ expenses: [entry(W, 30)] });
      for (const s of batch) {
        const rows = state.building.ownerMonthlyExpenses.filter(
          (o) => String(o.expenseId) === s._id && o.source === 'expense'
        );
        const kept = rows.length === 3 && rows.every((o) => o.amount === 10);
        if (boxes.has(s._id)) shown++;
        if (kept !== boxes.has(s._id))
          differ.push({ shape: s.label, box: boxes.has(s._id), kept });
      }
    }
    expect(differ).toEqual([]);
    // the grid holds both answers
    expect(shown).toBeGreaterThan(500);
    expect(shapes.length - shown).toBeGreaterThan(1000);
  }, 600000);
});

// What the rent engine bills a tenant of Δ1 for October, from the building as it is stored now:
// the lines of the month itself.
const engineLines = () =>
  BL.computeRent(
    {
      begin: new Date('2026-07-01'),
      end: new Date('2027-06-30'),
      frequency: 'months',
      properties: [
        {
          propertyId: P[0],
          rent: 500,
          expenses: [],
          entryDate: new Date('2026-07-01'),
          exitDate: new Date('2027-06-30'),
          property: { name: 'ΔΟΚΙΜΗ Δ1' }
        }
      ],
      buildings: [state.building.toObject()],
      rents: []
    },
    '01/10/2026 00:00',
    null
  ).buildingCharges.filter((l) => !l.forTerm);

// The bill types of 2026-08 (newExpenseTypesReachMoneySurfaces.test.js «Surface 3»): their bill
// is posted alone, and the month's other expense keeps its rows because the save keeps what it
// is not sent.
describe('a bill on a new-type expense (single_unit): the sibling identical', () => {
  const NEW = 'aaaaaaaaaaaaaaaaaaaa8204';
  it.each([
    'electricity_private',
    'water_private',
    'gas_private',
    'telecom_private',
    'telecom_common'
  ])(
    '%s: Θέρμανση’s rows, inputAmount and its line on the rent as before the bill',
    async (type) => {
      NAME[NEW] = 'ΔΟΚΙΜΗ Λογαριασμός Δ1';
      store(MONTH(), [
        ...EXPENSES,
        variable(NEW, NAME[NEW], {
          type,
          allocationMethod: 'single_unit',
          customAllocations: [{ propertyId: P[0], value: 0 }]
        })
      ]);
      methodOf(H, 'equal');
      const heating = () => [
        tenantRowsOf(H),
        engineLines()
          .filter((l) => String(l.expenseId) === H)
          .map((l) => l.amount)
      ];
      const before = heating();
      expect(before[1]).toEqual([40]);
      await bill(NEW, 87.4);
      expect(heating()).toEqual(before);
      // the bill's own: the whole figure on Δ1
      expect(
        tenantRowsOf(NEW).map((r) => r.map((c) => [c.amount, c.inputAmount]))
      ).toEqual([[[87.4, 87.4]], [], []]);
    }
  );
});

// ── must-hold 6: random histories ──────────────────────────────────────────────────────
// Typed figures, bills, method changes, χιλιοστά changes, owner payments and hand-set paid
// flags between the steps; saves of one row, of several, from a stale copy. After each save:
// a row of an expense the request did not name is exactly as it was, and every recorded owner
// payment is still on a row of the month. Reproducible: a fixed seed.
describe('random histories on the real model', () => {
  const mulberry32 = (a) => () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const RUNS = 200;
  const STEPS = 12;
  const METHODS = ['general_thousandths', 'equal'];

  it(`a row no request named never changes, and no recorded payment is lost (${RUNS} histories)`, async () => {
    const seen = {
      saves: 0,
      bills: 0,
      ownerSaves: 0,
      keptTenant: 0,
      keptOwner: 0,
      payments: 0,
      settings: 0,
      cleaned: 0
    };
    for (let run = 0; run < RUNS; run++) {
      const rnd = mulberry32(run + 101);
      const pick = (n) => Math.floor(rnd() * n);
      const expenses = EXPENSES.map((e) => ({
        ...e,
        allocationMethod: METHODS[pick(2)],
        trackOwnerExpense: rnd() < 0.7,
        chargeOwnerWhenVacant: rnd() < 0.5
      }));
      store({ units: [[], [], []], owners: [] }, expenses);
      const ids = expenses.map((e) => e._id);
      // what the panel shows a box for this month: the tenants' (in force) and the owners'
      const active = (id) => {
        const e = state.building.expenses.id(id);
        return (
          !!e &&
          (!e.endTerm ||
            Math.floor(e.endTerm / 10000) >= Math.floor(TERM / 10000))
        );
      };
      const ownerBox = (id) =>
        active(id) && !!state.building.expenses.id(id)?.trackOwnerExpense;
      const snapshots = [];
      let reference = 0;
      for (let step = 0; step < STEPS; step++) {
        const doc = state.building;
        const op = pick(7);
        if (op === 6) {
          // the expense's owner tracking switched, or the expense ended before the month / again
          // in force: the panel then shows (or no longer shows) its boxes
          const e = doc.expenses.id(ids[pick(ids.length)]);
          if (rnd() < 0.5) e.trackOwnerExpense = !e.trackOwnerExpense;
          else e.endTerm = e.endTerm ? undefined : 2026090100;
          seen.settings++;
          continue;
        }
        if (op === 0) {
          methodOf(ids[pick(ids.length)], METHODS[pick(2)]);
          continue;
        }
        if (op === 1) {
          doc.units[pick(3)].generalThousandths = 100 + pick(500);
          continue;
        }
        if (op === 2) {
          // an owner payment (the row's paid state derived as the payment window derives it),
          // or an unpaid row with no payment marked paid by hand
          const rows = doc.ownerMonthlyExpenses.filter(
            (o) =>
              o.term === TERM &&
              o.amount > 0 &&
              !o.paid &&
              ['expense', 'vacant'].includes(o.source)
          );
          if (!rows.length) continue;
          const o = rows[pick(rows.length)];
          if (rnd() < 0.3 && !o.payments.length) {
            o.paid = true;
            o.paidDate = new Date('2026-10-21T00:00:00Z');
          } else {
            reference += 1;
            o.payments.push(
              payment(
                Math.max(1, Math.round(o.amount * rnd())),
                `ΔΟΚΙΜΗ-${reference}`
              )
            );
            ownermanager.recomputeOwnerExpensePaid(o);
          }
          continue;
        }
        // a save: the panel's (one row, several, from a stale copy) or a bill's
        const tenantsBefore = tenantRows();
        const ownersBefore = ownerRows();
        const paymentsBefore = paymentsOf();
        snapshots.push(doc.toObject());
        let tenantNamed = new Set();
        let ownerNamed = new Set();
        if (op === 3) {
          const e = ids[pick(ids.length)];
          const sum = pick(4) === 0 ? 0 : 10 + pick(190);
          await bill(e, sum);
          tenantNamed = new Set([e]);
          seen.bills++;
        } else {
          // the figures sent: typed now, or as a copy fetched some steps ago held them
          const stale = op === 5 ? snapshots[pick(snapshots.length)] : null;
          const figureOf = (e) => {
            if (stale) {
              const r = stale.units[0].monthlyCharges.find(
                (c) => c.term === TERM && c.expenseId === e
              );
              if (r) return r.inputAmount;
            }
            return pick(5) === 0 ? 0 : 10 + pick(190);
          };
          const tenants = ids.filter((e) => active(e) && rnd() < 0.4);
          const owners = ids.filter((e) => ownerBox(e) && rnd() < 0.4);
          const body = { expenses: tenants.map((e) => entry(e, figureOf(e))) };
          if (owners.length || rnd() < 0.2) {
            body.ownerExpenses = owners.map((e) => entry(e, figureOf(e)));
            seen.ownerSaves++;
          }
          await save(body);
          tenantNamed = new Set(tenants);
          ownerNamed = new Set(owners);
          seen.saves++;
        }
        // the tenants' rows of an expense not named: as they were — but for an expense not in
        // force that month, whose rows a save from the panel clears (a bill's keeps them), unless
        // recorded bills hold that month (OUTOFRANGE-A: the bills an earlier test left on the
        // month are still stored; common billHeldMonths)
        const isBill = op === 3;
        const heldBefore = OwnerStatement.billHeldMonths(state.bills, [
          snapshots[snapshots.length - 1]
        ]);
        const recorded = (expenseId) =>
          heldBefore.has(OwnerStatement.billHeldKey(BUILDING, expenseId, TERM));
        const tenantsAfter = tenantRows();
        for (let u = 0; u < 3; u++) {
          const kept = tenantsBefore[u].filter(
            (c) =>
              !tenantNamed.has(c.expenseId) &&
              (isBill || active(c.expenseId) || recorded(c.expenseId))
          );
          expect({
            run,
            step,
            u,
            rows: tenantsAfter[u].filter((c) => !tenantNamed.has(c.expenseId))
          }).toEqual({
            run,
            step,
            u,
            rows: kept
          });
          seen.keptTenant += kept.length;
        }
        // the owners' rows (entered figures, credits) of an expense not named: as they were;
        // an empty flat's share of an expense whose tenants' rows were not named: the same figure
        const ownersAfter = ownerRows();
        const unnamedOwner = (o) =>
          ['expense', 'credit'].includes(o.source) &&
          !ownerNamed.has(o.expenseId) &&
          (isBill || ownerBox(o.expenseId));
        expect({ run, step, rows: ownersAfter.filter(unnamedOwner) }).toEqual({
          run,
          step,
          rows: ownersBefore.filter(unnamedOwner)
        });
        seen.keptOwner += ownersBefore.filter(unnamedOwner).length;
        // after a save from the panel no typed owner row is left whose box the panel cannot show
        if (!isBill) {
          const stale = (rows) =>
            rows.filter(
              (o) => o.source === 'expense' && !ownerBox(o.expenseId)
            );
          seen.cleaned += stale(ownersBefore).length;
          expect({ run, step, stale: stale(ownersAfter) }).toEqual({
            run,
            step,
            stale: []
          });
        }
        const vacant = (rows) =>
          rows
            .filter(
              (o) =>
                o.source === 'vacant' &&
                !tenantNamed.has(o.expenseId) &&
                active(o.expenseId)
            )
            .map(({ _id, ...o }) => o);
        expect({ run, step, vacant: vacant(ownersAfter) }).toEqual({
          run,
          step,
          vacant: vacant(ownersBefore)
        });
        // no recorded owner payment lost (nor made up)
        expect({ run, step, payments: paymentsOf() }).toEqual({
          run,
          step,
          payments: paymentsBefore
        });
        seen.payments += paymentsBefore.length;
      }
    }
    // the generator really exercised every branch
    expect(seen.bills).toBeGreaterThan(100);
    expect(seen.saves).toBeGreaterThan(300);
    expect(seen.ownerSaves).toBeGreaterThan(100);
    expect(seen.keptTenant).toBeGreaterThan(500);
    expect(seen.keptOwner).toBeGreaterThan(200);
    expect(seen.payments).toBeGreaterThan(200);
    expect(seen.settings).toBeGreaterThan(100);
    expect(seen.cleaned).toBeGreaterThan(30);
  }, 240000);
});
