/* eslint-env node, jest */
/**
 * An expense re-divided among apartments: an owner's payment stays on HIS apartments (ORDER OV3B,
 * amendment 1).
 *
 * When the apartment an owner paid on leaves the division of an expense and he owns one of the new
 * apartments, his payment is moved onto the new rows (the migration queue of the two fills: the
 * monthly statement and the owner-fixed rows). It used to fill the new rows largest share first
 * whoever owned them (50 of A's shown as paid by C), and every part lost the payment's `txnId` (the
 * same payment typed again was recorded a second time). Now a tagged payment is drawn only for a row
 * of an apartment its payer owns (resolveOwnerTag over THAT apartment's owners), what is not drawn
 * goes back to the apartment it came from as a `credit` (the row the code already writes when the
 * payer owns none of the new apartments), and every part keeps the payment's `txnId`. An untagged
 * payment is drawn as before. Synthetic data only (ΑΦΜ 9990000xx).
 */
import { jest } from '@jest/globals';

const state = { building: null, buildings: [] };
let TENANTS = [];
let Building;
let buildingManager;
let _aggregateOwners;
let ownerKeyOf;
let committedSlicesForTxn;
let resolveOwnerTag;

beforeAll(async () => {
  ({ default: Building } = await import('../../../common/dist/collections/building.js'));
  class ServiceError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }
  const query = (v) => {
    const p = Promise.resolve(v);
    p.lean = async () => (typeof v === 'function' ? v() : v);
    p.select = () => query(v);
    return p;
  };
  const OwnerStatement = await import('../../../common/src/utils/ownerstatement.ts');
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  ({ resolveOwnerTag } = OwnerStatement);
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Building: Object.assign(function () {}, {
        findOne: () => query(state.building),
        find: () => query(state.buildings)
      }),
      Property: {
        findOne: () => query(null),
        find: () => query([]),
        findOneAndUpdate: () => query(null),
        updateOne: () => query(null)
      },
      Tenant: { find: () => query(() => TENANTS) },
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
  ({ _aggregateOwners, ownerKeyOf, committedSlicesForTxn } = await import(
    '../managers/ownermanager.js'
  ));
});

beforeEach(() => {
  TENANTS = [];
});

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const T = 2026060100;

// the persons
const A = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000031', percentage: 100 };
const B = { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', taxId: '999000032', percentage: 100 };
const C = { name: 'ΔΟΚΙΜΗ ΓΑΜΑ', taxId: '999000033', percentage: 100 };
const D = { name: 'ΔΟΚΙΜΗ ΔΕΛΤΑ', taxId: '999000034', percentage: 100 };
const half = (o) => ({ ...o, percentage: 50 });
const keyOf = (o) => ownerKeyOf(o);

// Mirror Mongoose's DocumentArray for the plain-object worlds: .pull(_id), and .push() gives an _id.
let seq = 0;
const omeArray = (initial = []) => {
  const arr = initial.map((x) => ({ _id: x._id || `ome_${++seq}`, ...x }));
  arr.pull = function (id) {
    const i = this.findIndex((e) => String(e._id) === String(id));
    if (i >= 0) this.splice(i, 1);
  };
  arr.push = function (row) {
    const withId = { _id: row._id || `ome_${++seq}`, ...row };
    Array.prototype.push.call(this, withId);
    return withId;
  };
  return arr;
};
const mkUnit = (propertyId, owners) => ({
  _id: `u_${propertyId}`,
  propertyId,
  isManaged: true,
  surface: 50,
  floor: 1,
  occupancyType: 'vacant',
  generalThousandths: 0,
  heatingThousandths: 0,
  elevatorThousandths: 0,
  monthlyCharges: omeArray([]),
  owners
});
const pay = (amount, owner, txnId, extra = {}) => ({
  amount,
  date: new Date('2026-06-15T00:00:00Z'),
  type: 'transfer',
  reference: `OV3B-ΑΝΑΦ-${txnId.slice(-3)}`,
  description: '',
  ownerKey: owner ? keyOf(owner) : null,
  txnId,
  ...extra
});

// ── worlds ────────────────────────────────────────────────────────────────────────────────────────
// owner-fixed: an owner-only amount of an expense, charged per apartment (the expense edit, the
// tenancy path)
const fxWorld = (units, alloc, ownerAmount = 100, startTerm = 2026010100) => ({
  _id: 'b_ov3b',
  realmId: 'r1',
  name: 'OV3B-ΚΤΙΡΙΟ',
  save: async function () {
    return this;
  },
  units: units.map(([pid, owners]) => mkUnit(pid, owners)),
  expenses: [
    {
      _id: 'w',
      name: 'OV3B Νερό',
      type: 'water_common',
      amount: 0,
      ...alloc,
      ownerAmount,
      trackOwnerExpense: true,
      isRecurring: true,
      startTerm
    }
  ],
  repairs: [],
  ownerMonthlyExpenses: omeArray([])
});
const single = (pid) => ({
  allocationMethod: 'single_unit',
  customAllocations: [{ propertyId: pid, value: 1 }]
});
const pct = (pairs) => ({
  allocationMethod: 'custom_percentage',
  customAllocations: pairs.map(([propertyId, value]) => ({ propertyId, value }))
});
const fxRow = (b, pid, term = T) =>
  b.ownerMonthlyExpenses.find(
    (r) => r.source === 'owner-fixed' && String(r.propertyId) === pid && Number(r.term) === term
  );
const redivide = async (b, alloc, term = T) => {
  Object.assign(b.expenses[0], alloc);
  await buildingManager._recomputeVacantOwnerCharges(b, 'r1', term);
};

// statement: a variable expense typed in «Μηνιαία Καταχώρηση», stored as a real Building document
const PID = {
  MA: 'aaaaaaaaaaaaaaaaaaab3001',
  MB: 'aaaaaaaaaaaaaaaaaaab3002',
  MG: 'aaaaaaaaaaaaaaaaaaab3003',
  MD: 'aaaaaaaaaaaaaaaaaaab3004'
};
const STB = 'aaaaaaaaaaaaaaaaaaab3000';
const STE = 'aaaaaaaaaaaaaaaaaaab3999';
const stWorld = (units, alloc, priorRows) => {
  const doc = new Building({
    _id: STB,
    realmId: 'r1',
    name: 'OV3B-ΚΤΙΡΙΟ',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' },
    units: units.map(([propertyId, owners], i) => ({
      atakNumber: `9998000000${i}`,
      propertyId,
      isManaged: true,
      occupancyType: 'vacant',
      generalThousandths: 250,
      heatingThousandths: 0,
      elevatorThousandths: 0,
      owners
    })),
    expenses: [
      {
        _id: STE,
        name: 'OV3B Ρεύμα',
        type: 'water_common',
        amount: 0,
        isVariable: true,
        ...alloc,
        isRecurring: true,
        startTerm: 2026010100
      }
    ],
    ownerMonthlyExpenses: priorRows.map((r) => ({
      expenseId: STE,
      term: T,
      source: 'expense',
      description: 'OV3B Ρεύμα',
      ...r
    }))
  });
  doc.save = async () => doc;
  state.building = doc;
  state.buildings = [doc];
  return doc;
};
const saveStatement = (amount, term = T) => {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return buildingManager.saveMonthlyStatement(
    {
      realm: { _id: 'r1', locale: 'el' },
      params: { id: STB },
      body: { term: String(term), ownerExpenses: [{ expenseId: STE, amount }] }
    },
    res
  );
};

// ── reading back ──────────────────────────────────────────────────────────────────────────────────
const plainOf = (b) => JSON.parse(JSON.stringify(b.toObject ? b.toObject() : b));
const rowsOf = (b, term = T) => plainOf(b).ownerMonthlyExpenses.filter((r) => Number(r.term) === term);
// [source, apartment, amount, [[cash, payer, txnId]]] — what the order calls «stored rows»
const view = (b, lettersOrFn, term = T) => {
  const letters = typeof lettersOrFn === 'function' ? lettersOrFn() : lettersOrFn;
  return rowsOf(b, term).map((r) => [
    r.source,
    r.propertyId ? Object.keys(PID).find((k) => PID[k] === r.propertyId) || r.propertyId : null,
    r2(r.amount),
    (r.payments || []).map((p) => [r2(p.amount), p.ownerKey ? letters[p.ownerKey] || p.ownerKey : null, p.txnId || null])
  ]);
};
// where the payments sit, whatever the order of the rows (a rebuilt row is pushed after a kept credit)
const placed = (v) => v.map((r) => JSON.stringify(r)).sort();
const lettersOf = (owners) => Object.fromEntries(Object.entries(owners).map(([l, o]) => [keyOf(o), l]));
const cashByTag = (rows) => {
  const by = {};
  for (const r of rows)
    for (const p of r.payments || []) {
      const k = p.ownerKey || '';
      by[k] = r2((by[k] || 0) + Number(p.amount));
    }
  return by;
};
const aggOf = (b, owner) => _aggregateOwners([plainOf(b)], new Set()).get(keyOf(owner));
// the owner page's «Ιστορικό πληρωμών»: every payment of every row the owner has a line on
// (ownermanager.one)
const historyOf = (b, owner) => {
  const plain = plainOf(b);
  const agg = _aggregateOwners([plain], new Set()).get(keyOf(owner));
  if (!agg) return [];
  return agg.charges.flatMap(
    (c) => (plain.ownerMonthlyExpenses.find((e) => String(e._id) === c.ownerExpenseId)?.payments || [])
  );
};
const replayed = (b, txnId, owner) => committedSlicesForTxn([plainOf(b)], txnId, keyOf(owner)).total;

// ══ must-hold 1: fx-own (owner-fixed, the expense edit) ═══════════════════════════════════════════
describe('owner-fixed: the expense moves from A\'s apartment to A\'s other one (30 %) and C\'s (70 %)', () => {
  const owners = { A, C, D };
  const build = async () => {
    const b = fxWorld(
      [
        ['MA', [A]],
        ['MB', [A]],
        ['MG', [C]],
        ['MD', [D]]
      ],
      single('MA')
    );
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    fxRow(b, 'MA').payments = [pay(50, A, 'OV3Bfxown0001')];
    await redivide(b, pct([['MB', 30], ['MG', 70]]));
    return b;
  };
  // read when a test runs (the owner keys need the module loaded in beforeAll)
  const L = () => lettersOf(owners);

  it('ΜΒ holds 30 of A\'s payment, the other 20 go back to ΜΑ as A\'s credit; ΜΓ holds nothing', async () => {
    const b = await build();
    expect(view(b, L)).toEqual([
      ['owner-fixed', 'MG', 70, []],
      ['owner-fixed', 'MB', 30, [[30, 'A', 'OV3Bfxown0001']]],
      ['credit', 'MA', 0, [[20, 'A', 'OV3Bfxown0001']]]
    ]);
  });

  it('every part keeps the payment\'s date, type, reference and description', async () => {
    const b = await build();
    const parts = rowsOf(b).flatMap((r) => r.payments || []);
    const src = pay(50, A, 'OV3Bfxown0001');
    for (const p of parts) {
      expect(new Date(p.date).toISOString()).toBe(src.date.toISOString());
      expect([p.type, p.reference, p.description]).toEqual([src.type, src.reference, src.description]);
    }
  });

  it('A: paid 50, owes 0; C: paid 0, owes 70; D: nothing — and the cash of each tag is the same', async () => {
    const b = await build();
    expect([aggOf(b, A).totalPaid, aggOf(b, A).totalOutstanding]).toEqual([50, 0]);
    expect([aggOf(b, C).totalPaid, aggOf(b, C).totalOutstanding]).toEqual([0, 70]);
    expect(cashByTag(rowsOf(b))).toEqual({ [keyOf(A)]: 50 });
  });

  it('C\'s and D\'s pages list no payment of A\'s and no line of a credit', async () => {
    const b = await build();
    expect(historyOf(b, C)).toEqual([]);
    expect(historyOf(b, D)).toEqual([]);
    expect(aggOf(b, C).charges.filter((c) => c.source === 'credit')).toEqual([]);
    expect((aggOf(b, D)?.charges || []).length).toBe(0);
    expect(historyOf(b, A).map((p) => r2(p.amount)).sort()).toEqual([20, 30]);
  });

  it('A\'s payment typed again (same txnId) is recognised as recorded in full', async () => {
    const b = await build();
    expect(replayed(b, 'OV3Bfxown0001', A)).toBe(50);
  });

  it('recomputed again with the same division (another edit, a tenancy change): nothing moves', async () => {
    const b = await build();
    const once = placed(view(b, L));
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    await redivide(b, pct([['MB', 30], ['MG', 70]]));
    expect(placed(view(b, L))).toEqual(once);
  });

  it('A\'s name corrected since he paid (same ΑΦΜ): his payment is still drawn for his apartment', async () => {
    const b = fxWorld(
      [
        ['MA', [A]],
        ['MB', [A]],
        ['MG', [C]],
        ['MD', [D]]
      ],
      single('MA')
    );
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    fxRow(b, 'MA').payments = [pay(50, A, 'OV3Bfxfix0001')];
    const A2 = { ...A, name: 'ΔΟΚΙΜΗ ΑΛΦΑΣ' };
    for (const u of b.units) if (u.owners[0] === A) u.owners = [A2];
    await redivide(b, pct([['MB', 30], ['MG', 70]]));
    expect(view(b, L)).toEqual([
      ['owner-fixed', 'MG', 70, []],
      ['owner-fixed', 'MB', 30, [[30, 'A', 'OV3Bfxfix0001']]],
      ['credit', 'MA', 0, [[20, 'A', 'OV3Bfxfix0001']]]
    ]);
    expect([aggOf(b, A2).totalPaid, aggOf(b, A2).totalOutstanding]).toEqual([50, 0]);
  });
});

// ══ must-hold 2: var-own («Μηνιαία Καταχώρηση» re-saved after the division changed) ═════════════
describe('statement: a variable expense re-saved after its division moved to A\'s other apartment and C\'s', () => {
  const owners = { A, C, D };
  const L = () => lettersOf(owners);
  const UNITS = [
    [PID.MA, [A]],
    [PID.MB, [A]],
    [PID.MG, [C]],
    [PID.MD, [D]]
  ];
  const build = async () => {
    const b = stWorld(UNITS, pct([[PID.MB, 30], [PID.MG, 70]]), [
      { amount: 100, propertyId: PID.MA, payments: [pay(50, A, 'OV3Bvarown001')] }
    ]);
    await saveStatement(100);
    return b;
  };

  it('ΜΒ holds 30 of A\'s payment, 20 are A\'s credit on ΜΑ, ΜΓ nothing; A paid 50 owes 0, C owes 70', async () => {
    const b = await build();
    expect(view(b, L)).toEqual([
      ['expense', 'MG', 70, []],
      ['expense', 'MB', 30, [[30, 'A', 'OV3Bvarown001']]],
      ['credit', 'MA', 0, [[20, 'A', 'OV3Bvarown001']]]
    ]);
    expect([aggOf(b, A).totalPaid, aggOf(b, A).totalOutstanding]).toEqual([50, 0]);
    expect([aggOf(b, C).totalPaid, aggOf(b, C).totalOutstanding]).toEqual([0, 70]);
    expect(historyOf(b, C)).toEqual([]);
    expect(historyOf(b, D)).toEqual([]);
    expect(replayed(b, 'OV3Bvarown001', A)).toBe(50);
  });

  it('saved a second time unchanged: the payment stays where it is', async () => {
    const b = await build();
    const once = placed(view(b, L));
    await saveStatement(100);
    expect(placed(view(b, L))).toEqual(once);
  });

  it('A\'s name corrected since he paid (same ΑΦΜ): his payment is still drawn for his apartment', async () => {
    const A2 = { ...A, name: 'ΔΟΚΙΜΗ ΑΛΦΑΣ' };
    const b = stWorld(
      [
        [PID.MA, [A2]],
        [PID.MB, [A2]],
        [PID.MG, [C]],
        [PID.MD, [D]]
      ],
      pct([[PID.MB, 30], [PID.MG, 70]]),
      [{ amount: 100, propertyId: PID.MA, payments: [pay(50, A, 'OV3Bvarfix001')] }]
    );
    await saveStatement(100);
    expect(view(b, L)).toEqual([
      ['expense', 'MG', 70, []],
      ['expense', 'MB', 30, [[30, 'A', 'OV3Bvarfix001']]],
      ['credit', 'MA', 0, [[20, 'A', 'OV3Bvarfix001']]]
    ]);
    expect([aggOf(b, A2).totalPaid, aggOf(b, A2).totalOutstanding]).toEqual([50, 0]);
  });
});

// ══ must-hold 3: a past month, re-derived by a tenancy change ════════════════════════════════════
describe('a past month re-derived when a tenant moves in later', () => {
  it('October\'s 50 stays A\'s (30 on ΜΒ, 20 credit on ΜΑ) with its txnId; ΜΓ\'s row holds nothing', async () => {
    const now = new Date();
    const at = (back) => {
      const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 15));
      return d.getUTCFullYear() * 1000000 + (d.getUTCMonth() + 1) * 10000 + 100;
    };
    const PAST = at(2);
    const b = fxWorld(
      [
        ['MA', [A]],
        ['MB', [A]],
        ['MG', [C]],
        ['MD', [D]]
      ],
      single('MA'),
      100,
      PAST
    );
    state.buildings = [b];
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', PAST);
    fxRow(b, 'MA', PAST).payments = [pay(50, A, 'OV3Bpast00001')];
    // the expense edit re-derives the current month only; the past month keeps its rows
    Object.assign(b.expenses[0], pct([['MB', 30], ['MG', 70]]));
    const begin = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const end = new Date(Date.UTC(now.getUTCFullYear() + 2, now.getUTCMonth(), 1));
    TENANTS = [
      { beginDate: begin, endDate: end, properties: [{ propertyId: 'MD', entryDate: begin, exitDate: end }] }
    ];
    await buildingManager.recomputeVacantOwnerForProperties('r1', ['MD']);
    const L = lettersOf({ A, C, D });
    expect(view(b, L, PAST)).toEqual([
      ['owner-fixed', 'MG', 70, []],
      ['owner-fixed', 'MB', 30, [[30, 'A', 'OV3Bpast00001']]],
      ['credit', 'MA', 0, [[20, 'A', 'OV3Bpast00001']]]
    ]);
    // a second tenancy change re-derives the month again: nothing moves
    const once = placed(view(b, L, PAST));
    await buildingManager.recomputeVacantOwnerForProperties('r1', ['MD']);
    expect(placed(view(b, L, PAST))).toEqual(once);
  });
});

// ══ must-hold 4: what did not change (rows as today's code writes them; the parts now carry txnId) ═
describe('what stays as it was', () => {
  it('fx-out: A owns none of the new apartments → his 50 is a credit on ΜΑ, verbatim (as today)', async () => {
    const b = fxWorld(
      [
        ['MA', [A]],
        ['MB', [B]],
        ['MG', [C]],
        ['MD', [D]]
      ],
      single('MA')
    );
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    fxRow(b, 'MA').payments = [pay(50, A, 'OV3Bfxout0001')];
    await redivide(b, pct([['MG', 30], ['MD', 70]]));
    expect(view(b, lettersOf({ A, B, C, D }))).toEqual([
      ['credit', 'MA', 0, [[50, 'A', 'OV3Bfxout0001']]],
      ['owner-fixed', 'MD', 70, []],
      ['owner-fixed', 'MG', 30, []]
    ]);
  });

  it('var-out: the same through the statement (a credit on ΜΑ written by the reattach pass, as today)', async () => {
    const b = stWorld(
      [
        [PID.MA, [A]],
        [PID.MB, [B]],
        [PID.MG, [C]],
        [PID.MD, [D]]
      ],
      pct([[PID.MG, 30], [PID.MD, 70]]),
      [{ amount: 100, propertyId: PID.MA, payments: [pay(50, A, 'OV3Bvarout001')] }]
    );
    await saveStatement(100);
    expect(view(b, lettersOf({ A, B, C, D }))).toEqual([
      ['expense', 'MD', 70, []],
      ['expense', 'MG', 30, []],
      ['credit', 'MA', 0, [[50, 'A', 'OV3Bvarout001']]]
    ]);
  });

  it('a retarget to the payer\'s own other apartment: his 100 flows onto it, now with its txnId', async () => {
    const b = fxWorld(
      [
        ['pA', [A]],
        ['pB', [A]]
      ],
      single('pA')
    );
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    fxRow(b, 'pA').payments = [pay(100, A, 'OV3Bownoth001')];
    await redivide(b, single('pB'));
    expect(view(b, lettersOf({ A }))).toEqual([['owner-fixed', 'pB', 100, [[100, 'A', 'OV3Bownoth001']]]]);
  });

  it('a retarget across distinct owners: BETA keeps her 100 as a credit on her apartment, ALPHA owes 100', async () => {
    const b = fxWorld(
      [
        ['p1', [A]],
        ['p2', [B]]
      ],
      single('p2')
    );
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    fxRow(b, 'p2').payments = [pay(100, B, 'OV3Bxowner01')];
    await redivide(b, single('p1'));
    expect(view(b, lettersOf({ A, B }))).toEqual([
      ['credit', 'p2', 0, [[100, 'B', 'OV3Bxowner01']]],
      ['owner-fixed', 'p1', 100, []]
    ]);
    expect(aggOf(b, A).totalOutstanding).toBe(100);
    expect(aggOf(b, B).totalPaid).toBe(100);
  });

  it('the statement re-saved with a lower figure, same division: the payment stays uncapped on its row', async () => {
    const b = stWorld([[PID.MA, [A]]], single(PID.MA), [
      { amount: 100, propertyId: PID.MA, payments: [pay(50, A, 'OV3Bresave001')] }
    ]);
    await saveStatement(40);
    expect(view(b, lettersOf({ A }))).toEqual([['expense', 'MA', 40, [[50, 'A', 'OV3Bresave001']]]]);
  });

  it('an UNTAGGED payment goes through the queue as before: largest share first (now with its txnId)', async () => {
    const b = fxWorld(
      [
        ['MA', [A]],
        ['MB', [A]],
        ['MG', [C]]
      ],
      single('MA')
    );
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    fxRow(b, 'MA').payments = [pay(50, null, 'OV3Buntag0001')];
    await redivide(b, pct([['MB', 30], ['MG', 70]]));
    expect(view(b, lettersOf({ A, C }))).toEqual([
      ['owner-fixed', 'MG', 70, [[50, null, 'OV3Buntag0001']]],
      ['owner-fixed', 'MB', 30, []]
    ]);
  });

  it('an untagged payment larger than every room: the rest stays a building-wide credit (as today)', async () => {
    const b = stWorld(
      [
        [PID.MA, [A]],
        [PID.MB, [A]],
        [PID.MG, [C]]
      ],
      pct([[PID.MB, 30], [PID.MG, 70]]),
      [{ amount: 150, propertyId: PID.MA, payments: [pay(150, null, 'OV3Buntag0002')] }]
    );
    await saveStatement(100);
    expect(view(b, lettersOf({ A, C }))).toEqual([
      ['expense', 'MG', 70, [[70, null, 'OV3Buntag0002']]],
      ['expense', 'MB', 30, [[30, null, 'OV3Buntag0002']]],
      ['credit', null, 0, [[50, null, 'OV3Buntag0002']]]
    ]);
  });

  it('a co-owned target (A 50 % + B 50 % own ΜΒ): A\'s payment fills ΜΒ up to its room, as today', async () => {
    const b = fxWorld(
      [
        ['MA', [A]],
        ['MB', [half(A), half(B)]],
        ['MG', [C]]
      ],
      single('MA')
    );
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    fxRow(b, 'MA').payments = [pay(50, A, 'OV3Bcoown0001')];
    await redivide(b, pct([['MB', 70], ['MG', 30]]));
    expect(view(b, lettersOf({ A, B, C }))).toEqual([
      ['owner-fixed', 'MB', 70, [[50, 'A', 'OV3Bcoown0001']]],
      ['owner-fixed', 'MG', 30, []]
    ]);
    expect(aggOf(b, A).totalPaid).toBe(50);
    expect(aggOf(b, B).totalPaid).toBe(0);
  });

  it('a tagged payment larger than its payer\'s new rooms: the rest is his credit on the apartment it came from (was building-wide)', async () => {
    const b = fxWorld(
      [
        ['MA', [A]],
        ['MB', [A]]
      ],
      single('MA')
    );
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    fxRow(b, 'MA').payments = [pay(100, A, 'OV3Bover00001')];
    b.expenses[0].ownerAmount = 60;
    await redivide(b, single('MB'));
    expect(view(b, lettersOf({ A }))).toEqual([
      ['owner-fixed', 'MB', 60, [[60, 'A', 'OV3Bover00001']]],
      ['credit', 'MA', 0, [[40, 'A', 'OV3Bover00001']]]
    ]);
  });
});

// ══ must-hold 5: two payers in one queue ═════════════════════════════════════════════════════════
describe('two payers of one apartment, its expense re-divided onto one apartment of each', () => {
  const check = (b) => {
    const L = lettersOf({ A, C });
    const v = view(b, L);
    const on = (src, apt) => v.find((r) => r[0] === src && r[1] === apt);
    expect(on(v[0][0], 'MG')[3]).toEqual([[20, 'C', 'OV3Btwo0000C1']]);
    expect(on(v[0][0], 'MB')[3]).toEqual([[30, 'A', 'OV3Btwo0000A1']]);
    expect(on('credit', 'MA')[3]).toEqual([[20, 'A', 'OV3Btwo0000A1']]);
    expect(v.length).toBe(3);
    const parts = rowsOf(b).flatMap((r) => r.payments || []);
    for (const p of parts) {
      const src = p.ownerKey === keyOf(A) ? pay(50, A, 'OV3Btwo0000A1') : pay(20, C, 'OV3Btwo0000C1', {
        date: new Date('2026-06-18T00:00:00Z'),
        reference: 'OV3B-ΑΝΑΦ-C'
      });
      expect([new Date(p.date).toISOString(), p.reference, p.txnId]).toEqual([
        src.date.toISOString(),
        src.reference,
        src.txnId
      ]);
    }
  };
  const payments = () => [
    pay(50, A, 'OV3Btwo0000A1'),
    pay(20, C, 'OV3Btwo0000C1', { date: new Date('2026-06-18T00:00:00Z'), reference: 'OV3B-ΑΝΑΦ-C' })
  ];

  it('owner-fixed: A\'s cash only on ΜΒ and his credit, C\'s only on ΜΓ, each with its own date, reference, txnId', async () => {
    const b = fxWorld(
      [
        ['MA', [half(A), half(C)]],
        ['MB', [A]],
        ['MG', [C]]
      ],
      single('MA')
    );
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    fxRow(b, 'MA').payments = payments();
    await redivide(b, pct([['MB', 30], ['MG', 70]]));
    check(b);
  });

  it('statement: the same', async () => {
    const b = stWorld(
      [
        [PID.MA, [half(A), half(C)]],
        [PID.MB, [A]],
        [PID.MG, [C]]
      ],
      pct([[PID.MB, 30], [PID.MG, 70]]),
      [{ amount: 100, propertyId: PID.MA, payments: payments() }]
    );
    await saveStatement(100);
    check(b);
  });
});

// ══ AMENDMENT 2: the division goes back and forth — one credit row per apartment ══════════════════════════
// ΜΑ → (ΜΒ 30 / ΜΓ 70) → ΜΑ → (ΜΒ 10 / ΜΓ 90): the 20 left on ΜΑ the first time and the 20 left the
// second time are two parts on ONE credit row of ΜΑ.
describe('the division goes back to A\'s apartment and away again', () => {
  const L = () => lettersOf({ A, C, D });
  const expected = (src, txn) => [
    ['credit', 'MA', 0, [[20, 'A', txn], [20, 'A', txn]]],
    [src, 'MG', 90, []],
    [src, 'MB', 10, [[10, 'A', txn]]]
  ];

  it('owner-fixed: one credit row on ΜΑ holding 20 + 20, ΜΒ 10 ← A 10, ΜΓ 90 empty', async () => {
    const b = fxWorld(
      [
        ['MA', [A]],
        ['MB', [A]],
        ['MG', [C]],
        ['MD', [D]]
      ],
      single('MA')
    );
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    fxRow(b, 'MA').payments = [pay(50, A, 'OV3Boscfx0001')];
    await redivide(b, pct([['MB', 30], ['MG', 70]]));
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    await redivide(b, single('MA'));
    await redivide(b, pct([['MB', 10], ['MG', 90]]));
    expect(view(b, L)).toEqual(expected('owner-fixed', 'OV3Boscfx0001'));
    expect(cashByTag(rowsOf(b))).toEqual({ [keyOf(A)]: 50 });
    expect(replayed(b, 'OV3Boscfx0001', A)).toBe(50);
    const once = placed(view(b, L));
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    expect(placed(view(b, L))).toEqual(once);
  });

  it('statement: the same', async () => {
    const b = stWorld(
      [
        [PID.MA, [A]],
        [PID.MB, [A]],
        [PID.MG, [C]],
        [PID.MD, [D]]
      ],
      single(PID.MA),
      [{ amount: 100, propertyId: PID.MA, payments: [pay(50, A, 'OV3Boscst0001')] }]
    );
    const resave = async (alloc) => {
      Object.assign(b.expenses[0], alloc);
      await saveStatement(100);
    };
    await resave(pct([[PID.MB, 30], [PID.MG, 70]]));
    await saveStatement(100);
    await resave(single(PID.MA));
    await resave(pct([[PID.MB, 10], [PID.MG, 90]]));
    expect(view(b, L)).toEqual(expected('expense', 'OV3Boscst0001'));
    expect(cashByTag(rowsOf(b))).toEqual({ [keyOf(A)]: 50 });
    expect(replayed(b, 'OV3Boscst0001', A)).toBe(50);
    const once = placed(view(b, L));
    await saveStatement(100);
    expect(placed(view(b, L))).toEqual(once);
  });
});

// ══ AMENDMENT 3: back to A's apartment, then on to A's third one ══════════════════════════════════════════
// ΜΑ 100 (A pays 50) → (ΜΒ 30 / ΜΓ 70) → ΜΑ → ΜΧ 100 %: the 20 stay A's credit on ΜΑ, ΜΧ holds 30;
// A owes 50 because his credit pays his other charge of the building and month (order OV2's
// reading); the writers keep the rows as they are.
describe('the division comes back to A\'s apartment, then moves to his third one', () => {
  const L = () => lettersOf({ A, C, D });
  const UNITS = (p) => [
    [p.MA, [A]],
    [p.MB, [A]],
    [p.MG, [C]],
    [p.MD, [A]]
  ];
  const check = (b, src, txn) => {
    expect(placed(view(b, L))).toEqual(
      placed([
        ['credit', 'MA', 0, [[20, 'A', txn]]],
        [src, 'MD', 100, [[30, 'A', txn]]]
      ])
    );
    const a = aggOf(b, A);
    expect([a.totalAmount, a.totalPaid, a.totalOutstanding]).toEqual([100, 50, 50]);
    expect(aggOf(b, C)?.totalPaid || 0).toBe(0);
    expect(replayed(b, txn, A)).toBe(50);
  };

  it('owner-fixed: A owes 50 (100 billed, 50 paid), nobody else is credited, the replay is recognised', async () => {
    const b = fxWorld(UNITS({ MA: 'MA', MB: 'MB', MG: 'MG', MD: 'MD' }), single('MA'));
    await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
    fxRow(b, 'MA').payments = [pay(50, A, 'OV3Bthirdfx01')];
    await redivide(b, pct([['MB', 30], ['MG', 70]]));
    await redivide(b, single('MA'));
    await redivide(b, single('MD'));
    check(b, 'owner-fixed', 'OV3Bthirdfx01');
  });

  it('statement: the same', async () => {
    const b = stWorld(UNITS(PID), single(PID.MA), [
      { amount: 100, propertyId: PID.MA, payments: [pay(50, A, 'OV3Bthirdst01')] }
    ]);
    for (const alloc of [pct([[PID.MB, 30], [PID.MG, 70]]), single(PID.MA), single(PID.MD)]) {
      Object.assign(b.expenses[0], alloc);
      await saveStatement(100);
    }
    check(b, 'expense', 'OV3Bthirdst01');
  });
});
// ══ must-hold 6: nothing is created or lost — random re-divisions ════════════════════════════════
// TODAY'S two fills (buildingmanager.ts at nas a0ed7363), kept as the reference: for a world with no
// tagged payment the code must still write exactly this (txnId aside, which today's queue dropped).
function todayQueue(payments) {
  const q = payments
    .map((p) => ({
      date: p.date,
      amount: r2(p.amount),
      type: p.type || 'transfer',
      reference: p.reference || '',
      description: p.description || '',
      ownerKey: p.ownerKey || null
    }))
    .filter((p) => p.amount > 0.005);
  return {
    take(room) {
      let left = r2(room);
      const out = [];
      while (left > 0.005 && q.length) {
        const head = q[0];
        const give = Math.min(head.amount, left);
        out.push({ ...head, amount: r2(give) });
        head.amount = r2(head.amount - give);
        left = r2(left - give);
        if (head.amount <= 0.005) q.shift();
      }
      return out;
    },
    remaining: () => q.map((p) => ({ ...p }))
  };
}
const carried = (r) =>
  (r?.payments || []).map((p) => ({
    date: p.date,
    amount: Number(p.amount) || 0,
    type: p.type || 'transfer',
    reference: p.reference || '',
    description: p.description || '',
    ownerKey: p.ownerKey || null
  }));
// prior: the rows of the expense in the term before the rewrite (stored order); ordered: the new
// rows [{pid, share}] in the order the fill visits them; keysOf(pid): the apartment's owner keys
function todayFill(source, prior, ordered, keysOf) {
  const out = [];
  const tail = [];
  const newPids = new Set(ordered.map((o) => o.pid));
  const targetKeys = new Set(ordered.flatMap((o) => keysOf(o.pid)));
  const own = new Map();
  const pool = [];
  for (const r of prior) {
    if (!r.propertyId) continue;
    if (newPids.has(r.propertyId)) {
      own.set(r.propertyId, r);
      continue;
    }
    const ps = carried(r);
    if (!ps.length) continue;
    const flowable = ps.every((p) => !p.ownerKey || resolveOwnerTag(p.ownerKey, targetKeys) !== null);
    if (flowable) pool.push(...ps);
    else (source === 'owner-fixed' ? out : tail).push({ source: 'credit', propertyId: r.propertyId, amount: 0, payments: ps });
  }
  const q = todayQueue(pool);
  for (const o of ordered) {
    const payments = carried(own.get(o.pid));
    const room = r2(o.share - payments.reduce((s, p) => s + p.amount, 0));
    if (room > 0.005) payments.push(...q.take(room));
    out.push({ source, propertyId: o.pid, amount: o.share, payments });
  }
  const left = q.remaining();
  if (left.length) out.push({ source: 'credit', propertyId: null, amount: 0, payments: left });
  return [...out, ...tail];
}
const shapeOf = (rows) =>
  rows.map((r) => [
    r.source,
    r.propertyId || null,
    r2(r.amount),
    (r.payments || []).map((p) => [
      r2(p.amount),
      p.ownerKey || null,
      new Date(p.date).toISOString(),
      p.type || 'transfer',
      p.reference || '',
      p.description || ''
    ])
  ]);

// a small deterministic generator (the failing seed is printed)
const rng = (seed) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const PERSONS = [
  { name: 'ΔΟΚΙΜΗ ΕΝΑ', taxId: '999000041' },
  { name: 'ΔΟΚΙΜΗ ΔΥΟ', taxId: '999000042' },
  { name: 'ΔΟΚΙΜΗ ΤΡΙΑ', taxId: '999000043' },
  { name: 'ΔΟΚΙΜΗ ΤΕΣΣΕΡΑ', taxId: '999000044' }
];
function randomWorld(rand, mode) {
  const pick = (n) => Math.floor(rand() * n);
  const n = 3 + pick(5);
  const pids = Array.from({ length: n }, (_, i) => `r${i}`);
  const units = pids.map((pid) => {
    const x = rand();
    const p1 = PERSONS[pick(4)];
    if (x < 0.55) return [pid, [{ ...p1, percentage: 100 }]];
    if (x < 0.85) {
      const p2 = PERSONS[(PERSONS.indexOf(p1) + 1 + pick(3)) % 4];
      return [pid, [{ ...p1, percentage: 50 }, { ...p2, percentage: 50 }]];
    }
    // an owner named twice (the form saved «Προσθήκη συνιδιοκτήτη» under the same name and ΑΦΜ)
    return [pid, [{ ...p1, percentage: 50 }, { ...p1, percentage: 50 }]];
  });
  const subset = (from, k) => {
    const s = [...from];
    for (let i = s.length - 1; i > 0; i--) {
      const j = pick(i + 1);
      [s[i], s[j]] = [s[j], s[i]];
    }
    return s.slice(0, k);
  };
  const division = (members) => {
    // distinct positive percentages that add up to 100
    const w = members.map((_, i) => 1 + i * 3 + pick(3));
    const tot = w.reduce((s, x) => s + x, 0);
    const v = w.map((x) => Math.floor((x * 100) / tot));
    v[v.length - 1] += 100 - v.reduce((s, x) => s + x, 0);
    return pct(members.map((pid, i) => [pid, v[i]]));
  };
  const first = subset(pids, 2 + pick(Math.min(4, n - 1)));
  const leaving = subset(first, 1 + pick(Math.min(4, first.length)));
  const staying = first.filter((p) => !leaving.includes(p));
  const extra = subset(
    pids.filter((p) => !first.includes(p)),
    pick(3)
  );
  let second = [...staying, ...extra];
  if (!second.length) second = [pids.find((p) => !leaving.includes(p)) || pids[0]];
  if (second.every((p) => leaving.includes(p))) second = [pids.find((p) => !first.includes(p)) || second[0]];
  const amount1 = r2(50 + rand() * 250);
  const amount2 = rand() < 0.5 ? amount1 : r2(20 + rand() * 300);
  const payOf = (pid, share, j, it) => {
    const owners = units.find((u) => u[0] === pid)[1];
    const tagged = mode === 'tagged' || (mode === 'mixed' && rand() < 0.6);
    const big = rand() < 0.2;
    return {
      amount: r2(big ? share * (1.5 + rand() * 2) : 0.5 + rand() * share),
      date: new Date(Date.UTC(2026, 5, 1 + pick(28))),
      type: ['transfer', 'cash', 'cheque'][pick(3)],
      reference: `R${it}-${j}`,
      description: rand() < 0.3 ? `Σ${j}` : '',
      ownerKey: tagged ? ownerKeyOf(owners[pick(owners.length)]) : null,
      txnId: `X${it}x${pid}x${j}x0000`
    };
  };
  // a later division: back to the first one, then on to a new one (an apartment may come and go)
  const third = subset(pids, 1 + pick(Math.min(4, n)));
  return { units, first, second: [...new Set(second)], third, division, amount1, amount2, payOf, pick };
}
// ownership of the new world (for (ii)), with the apartments' owner keys
const keysOfUnit = (units) => (pid) =>
  (units.find((u) => u[0] === pid)?.[1] || []).map((o) => ownerKeyOf(o)).filter(Boolean);
// what the random worlds exercised: a test that never moves a payment proves nothing
const seen = { taggedMoved: 0, taggedBackHome: 0, untaggedMoved: 0, buildingWide: 0, undrawnKeys: 0, undrawnKeysWithCredit: 0 };
function checkInvariants(before, after, keysOf, label) {
  // (i) Σ per tag conserved, the credit rows counted
  expect([label, cashByTag(after)]).toEqual([label, cashByTag(before)]);
  const src = new Map();
  const srcRow = new Map();
  for (const r of before)
    for (const p of r.payments || []) {
      src.set(p.txnId, p);
      srcRow.set(p.txnId, r);
    }
  const byTxn = {};
  for (const r of after) {
    for (const p of r.payments || []) {
      // (iii) every part's txnId is its source payment's, with that payment's identity
      const s = src.get(p.txnId);
      expect([label, !!s]).toEqual([label, true]);
      expect([label, p.ownerKey || null, new Date(p.date).toISOString(), p.type, p.reference, p.description || '']).toEqual([
        label,
        s.ownerKey || null,
        new Date(s.date).toISOString(),
        s.type,
        s.reference,
        s.description || ''
      ]);
      byTxn[p.txnId] = r2((byTxn[p.txnId] || 0) + Number(p.amount));
      const from = srcRow.get(p.txnId);
      if (!r.propertyId) seen.buildingWide++;
      else if (r.propertyId !== from.propertyId) seen[p.ownerKey ? 'taggedMoved' : 'untaggedMoved']++;
      else if (r.source === 'credit' && from.source !== 'credit' && r2(p.amount) < r2(s.amount)) seen.taggedBackHome++;
      if (!p.ownerKey) continue;
      // (ii) no tagged part on a row of an apartment its payer does not own; none building-wide
      expect([label, r.source, r.propertyId ? resolveOwnerTag(p.ownerKey, keysOf(r.propertyId)) !== null : 'building-wide']).toEqual([
        label,
        r.source,
        true
      ]);
    }
  }
  for (const [t, p] of src) expect([label, t, byTxn[t] || 0]).toEqual([label, t, r2(p.amount)]);
}
// One credit row per (expense, month, apartment) from the undrawn-part path (AMENDMENT 2): where an
// apartment's orphan row went through the queue in a re-division (every payer owns a new apartment,
// or the payment is untagged), the re-division leaves no more credit rows on its key than
// max(1, what it held before). An orphan that did not go through the queue is credited by the
// existing «owns none of the new apartments» path, left as it is: it is out of this count only.
function checkUndrawnCredit(prev, next, src, newPids, keysOf, label) {
  const targetKeys = newPids.flatMap((pid) => keysOf(pid));
  const credits = (rows, k) =>
    rows.filter((r) => r.source === 'credit' && r.propertyId && `${r.expenseId}|${r.term}|${r.propertyId}` === k).length;
  for (const r of prev) {
    if (r.source !== src || !r.propertyId || newPids.includes(r.propertyId)) continue;
    const ps = r.payments || [];
    if (!ps.length) continue;
    if (!ps.every((p) => !p.ownerKey || resolveOwnerTag(p.ownerKey, targetKeys) !== null)) continue;
    const k = `${r.expenseId}|${r.term}|${r.propertyId}`;
    const had = credits(prev, k);
    seen.undrawnKeys++;
    if (had > 0) seen.undrawnKeysWithCredit++;
    expect([label, k, credits(next, k) <= Math.max(1, had)]).toEqual([label, k, true]);
  }
}

describe('random re-divisions: nothing is created or lost, a tagged part stays on its payer\'s apartments', () => {
  const ROUNDS_FX = 3000;
  const ROUNDS_ST = 1000;
  const modes = ['tagged', 'untagged', 'mixed'];

  it(`owner-fixed (${ROUNDS_FX} worlds)`, async () => {
    for (let it = 0; it < ROUNDS_FX; it++) {
      const mode = modes[it % 3];
      const rand = rng(9001 + it);
      const w = randomWorld(rand, mode);
      const label = `fx seed ${9001 + it} ${mode}`;
      const b = fxWorld(w.units, w.division(w.first), w.amount1);
      await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
      let j = 0;
      for (const r of b.ownerMonthlyExpenses) {
        const k = w.pick(3);
        r.payments = Array.from({ length: k }, () => w.payOf(String(r.propertyId), r.amount, j++, it));
      }
      const before = rowsOf(b);
      b.expenses[0].ownerAmount = w.amount2;
      await redivide(b, w.division(w.second));
      const after = rowsOf(b);
      const keysOf = keysOfUnit(w.units);
      checkInvariants(before, after, keysOf, label);
      checkUndrawnCredit(before, after, 'owner-fixed', w.second, keysOf, label);
      if (mode === 'untagged') {
        const ordered = after
          .filter((r) => r.source === 'owner-fixed')
          .map((r) => ({ pid: r.propertyId, share: r2(r.amount) }));
        expect([label, shapeOf(after)]).toEqual([label, shapeOf(todayFill('owner-fixed', before, ordered, keysOf))]);
      }
      // recomputed again, unchanged: nothing moves
      await buildingManager._recomputeVacantOwnerCharges(b, 'r1', T);
      expect([label, placed(shapeOf(rowsOf(b)))]).toEqual([label, placed(shapeOf(after))]);
      // back to the first division, then on to a new one
      const second = rowsOf(b);
      await redivide(b, w.division(w.first));
      const back = rowsOf(b);
      checkInvariants(before, back, keysOf, `${label} back`);
      checkUndrawnCredit(second, back, 'owner-fixed', w.first, keysOf, `${label} back`);
      await redivide(b, w.division(w.third));
      checkInvariants(before, rowsOf(b), keysOf, `${label} third`);
      checkUndrawnCredit(back, rowsOf(b), 'owner-fixed', w.third, keysOf, `${label} third`);
    }
  });

  it(`statement (${ROUNDS_ST} worlds)`, async () => {
    for (let it = 0; it < ROUNDS_ST; it++) {
      const mode = modes[it % 3];
      const rand = rng(5003 + it);
      const w = randomWorld(rand, mode);
      const label = `st seed ${5003 + it} ${mode}`;
      const units = w.units.map(([pid, o]) => [`aaaaaaaaaaaaaaaaaaac${String(pid.slice(1)).padStart(4, '0')}`, o]);
      const P = (pid) => `aaaaaaaaaaaaaaaaaaac${String(pid.slice(1)).padStart(4, '0')}`;
      const division = (members) => {
        const d = w.division(members);
        return { ...d, customAllocations: d.customAllocations.map((c) => ({ ...c, propertyId: P(c.propertyId) })) };
      };
      const b = stWorld(units, division(w.first), []);
      await saveStatement(w.amount1);
      let j = 0;
      for (const r of b.ownerMonthlyExpenses) {
        const k = w.pick(3);
        const pid = `r${Number(String(r.propertyId).slice(-4))}`;
        r.payments = Array.from({ length: k }, () => w.payOf(pid, r.amount, j++, it));
      }
      const before = rowsOf(b);
      Object.assign(b.expenses[0], division(w.second));
      await saveStatement(w.amount2);
      const after = rowsOf(b);
      const keysOf = keysOfUnit(units);
      checkInvariants(before, after, keysOf, label);
      checkUndrawnCredit(before, after, 'expense', w.second.map(P), keysOf, label);
      if (mode === 'untagged') {
        const ordered = after
          .filter((r) => r.source === 'expense')
          .map((r) => ({ pid: r.propertyId, share: r2(r.amount) }));
        expect([label, shapeOf(after)]).toEqual([label, shapeOf(todayFill('expense', before, ordered, keysOf))]);
      }
      await saveStatement(w.amount2);
      expect([label, placed(shapeOf(rowsOf(b)))]).toEqual([label, placed(shapeOf(after))]);
      const second = rowsOf(b);
      Object.assign(b.expenses[0], division(w.first));
      await saveStatement(w.amount2);
      const back = rowsOf(b);
      checkInvariants(before, back, keysOf, `${label} back`);
      checkUndrawnCredit(second, back, 'expense', w.first.map(P), keysOf, `${label} back`);
      Object.assign(b.expenses[0], division(w.third));
      await saveStatement(w.amount2);
      checkInvariants(before, rowsOf(b), keysOf, `${label} third`);
      checkUndrawnCredit(back, rowsOf(b), 'expense', w.third.map(P), keysOf, `${label} third`);
    }
  });

  it('the worlds above moved tagged and untagged payments, split some back home and left some building-wide', () => {
    expect(seen.taggedMoved).toBeGreaterThan(500);
    expect(seen.taggedBackHome).toBeGreaterThan(100);
    expect(seen.untaggedMoved).toBeGreaterThan(500);
    expect(seen.buildingWide).toBeGreaterThan(100);
    // the one-credit count was reached, also where the apartment already held a credit
    expect(seen.undrawnKeys).toBeGreaterThan(1000);
    expect(seen.undrawnKeysWithCredit).toBeGreaterThan(100);
  });
});
