/* eslint-env node, jest */
/**
 * The owner of an empty (or owner-occupied) flat pays what the month holds (ORDER OWNERSIDE, B5).
 *
 * A bill of 60 € recorded on a fixed 100 € expense writes each flat's row of the month (20 €),
 * and the rent engine and the breakdown bill that row INSTEAD of the expense's amount
 * (1_base.ts: `monthlyChargeExpenseIds`, `overridden`). The owner's row was computed from the
 * expense's amount (33,34 €) whenever a local rule did not call the expense variable, so the
 * owner was charged what the tenants were not. `_recomputeVacantOwnerCharges` now takes the
 * unit's stored row(s) of the expense and month when there is one, else the computed share.
 *
 * On the real managers, the real engine (`computeBuildingExpenseBreakdown`) and the real
 * Building model; the database stood in for. Synthetic data only, round amounts.
 */
import { jest } from '@jest/globals';

const TERM = 2026120100;
const REALM = 'r1';
const state = { buildings: [] };
let TENANTS = [];
let Building;
let bm;
let breakdownOf;

const query = (get) => {
  const p = Promise.resolve().then(get);
  p.lean = async () => get();
  p.select = () => query(get);
  return p;
};
const tenantsFor = (q) => {
  const want = q?.['properties.propertyId'];
  const set = want?.$in
    ? new Set(want.$in.map(String))
    : want
      ? new Set([String(want)])
      : null;
  return TENANTS.filter(
    (t) => !set || t.properties.some((p) => set.has(String(p.propertyId)))
  );
};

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
  const OwnerStatement = await import(
    '../../../common/src/utils/ownerstatement.ts'
  );
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Building: Object.assign(function () {}, {
        findOne: () => query(() => state.buildings[0] || null),
        find: () => query(() => state.buildings)
      }),
      Property: {
        find: () => query(() => []),
        findOne: () => query(() => null)
      },
      Tenant: {
        find: (q) => query(() => tenantsFor(q)),
        findOne: () => query(() => null)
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
  bm = await import('../managers/buildingmanager.js');
  ({ computeBuildingExpenseBreakdown: breakdownOf } = await import(
    '../businesslogic/tasks/1_base.js'
  ));
});

beforeEach(() => {
  state.buildings = [];
  TENANTS = [];
});

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const P = [
  'aaaaaaaaaaaaaaaaaaaad001',
  'aaaaaaaaaaaaaaaaaaaad002',
  'aaaaaaaaaaaaaaaaaaaad003'
];
const EXP = 'aaaaaaaaaaaaaaaaaaaae001';
const EXP2 = 'aaaaaaaaaaaaaaaaaaaae002';
const tenantOn = (k, name) => ({
  _id: `aaaaaaaaaaaaaaaaaaaaf00${k}`,
  name,
  beginDate: new Date('2026-09-01'),
  endDate: new Date('2027-08-31'),
  properties: [{ propertyId: P[k] }]
});

// Three flats of 400 / 350 / 250 ‰; the first two rented, the third empty, its owner pays.
function building({ expenses, third = 'vacant' } = {}) {
  const doc = new Building({
    _id: 'aaaaaaaaaaaaaaaaaaaab001',
    realmId: REALM,
    name: 'ΟΔΟΣ ΑΛΦΑ 5',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 5', city: 'ΑΘΗΝΑ', zipCode: '10001' },
    units: [400, 350, 250].map((th, i) => ({
      atakNumber: `99970000${i}`,
      unitLabel: `Δ${i + 1}`,
      propertyId: P[i],
      isManaged: true,
      occupancyType: i === 2 ? third : 'rented',
      surface: 50,
      floor: i + 1,
      generalThousandths: th,
      heatingThousandths: th,
      elevatorThousandths: th,
      owners: [
        {
          type: 'external',
          name: `ΔΟΚΙΜΗ ΙΔΙΟΚΤΗΤΗΣ ${i + 1}`,
          taxId: `99900005${i}`,
          percentage: 100
        }
      ],
      monthlyCharges: []
    })),
    expenses: expenses || [fixed()],
    ownerMonthlyExpenses: []
  });
  doc.save = async () => doc;
  state.buildings = [doc];
  TENANTS = [tenantOn(0, 'ΔΟΚΙΜΗ ΑΛΦΑ'), tenantOn(1, 'ΔΟΚΙΜΗ ΒΗΤΑ')];
  return doc;
}
const fixed = (extra = {}) => ({
  _id: EXP,
  name: 'Καθαριότητα',
  type: 'cleaning',
  amount: 100,
  allocationMethod: 'equal',
  isRecurring: true,
  startTerm: 2026090100,
  chargeOwnerWhenVacant: true,
  ...extra
});
// the rows a bill (or the month panel) writes: one per flat, `share` each
function rows(doc, shares, expenseId = EXP, term = TERM) {
  doc.units.forEach((u, i) => {
    if (shares[i] === undefined) return;
    const inputAmount = r2(shares.reduce((s, x) => s + (Number(x) || 0), 0));
    u.monthlyCharges.push({
      term,
      expenseId,
      amount: shares[i],
      inputAmount,
      description: 'Καθαριότητα'
    });
  });
}
const ownerRows = (doc, expenseId = EXP, term = TERM) =>
  doc.ownerMonthlyExpenses
    .filter((e) => String(e.expenseId) === expenseId && Number(e.term) === term)
    .map((e) => ({
      propertyId: String(e.propertyId),
      amount: e.amount,
      source: e.source
    }));
// What the breakdown says the owner of a flat owes for the expense and month (the engine's rows)
async function breakdownOwner(doc, propertyId, expenseId = EXP, term = TERM) {
  const view = doc.toObject();
  const { _attachTenantGroupsToBuildings } = await import(
    '../managers/occupantmanager.js'
  );
  await _attachTenantGroupsToBuildings(REALM, [view]);
  const occupied = new Set(
    TENANTS.flatMap((t) => t.properties.map((p) => String(p.propertyId)))
  );
  view.units.forEach(
    (u) =>
      (u.tenant = occupied.has(String(u.propertyId))
        ? { name: 'ΔΟΚΙΜΗ' }
        : null)
  );
  return r2(
    breakdownOf(view, term)
      .rows.filter(
        (r) =>
          r.recipient === 'owner' &&
          r.ownerBilled &&
          r.expenseId === expenseId &&
          r.propertyId === propertyId
      )
      .reduce((s, r) => s + r.amount, 0)
  );
}
const recompute = (doc, term = TERM) =>
  bm._recomputeVacantOwnerCharges(doc, REALM, term);

describe('the owner of an empty flat pays the month as the tenants do', () => {
  it('a 60 € bill on the fixed 100 €: the owner 20, as the tenants and the breakdown', async () => {
    const doc = building();
    rows(doc, [20, 20, 20]);
    await recompute(doc);
    expect(ownerRows(doc)).toEqual([
      { propertyId: P[2], amount: 20, source: 'vacant' }
    ]);
    expect(await breakdownOwner(doc, P[2])).toBe(20);
  });

  it('variable 120 typed, then fixed 100 again: the row of 40 stays the owner’s 40', async () => {
    const doc = building({ expenses: [fixed({ isVariable: false })] });
    rows(doc, [40, 40, 40]);
    await recompute(doc);
    expect(ownerRows(doc)).toEqual([
      { propertyId: P[2], amount: 40, source: 'vacant' }
    ]);
    expect(await breakdownOwner(doc, P[2])).toBe(40);
  });

  it('a fixed expense with no row: 33,34 as before', async () => {
    const doc = building();
    await recompute(doc);
    expect(ownerRows(doc)).toEqual([
      { propertyId: P[2], amount: 33.34, source: 'vacant' }
    ]);
    expect(await breakdownOwner(doc, P[2])).toBe(33.34);
  });

  it('an owner-occupied flat: its row too (owner-resident)', async () => {
    const doc = building({
      third: 'owner_occupied',
      expenses: [fixed({ chargeOwnerWhenVacant: false })]
    });
    rows(doc, [20, 20, 20]);
    await recompute(doc);
    expect(ownerRows(doc)).toEqual([
      { propertyId: P[2], amount: 20, source: 'owner-resident' }
    ]);
    expect(await breakdownOwner(doc, P[2])).toBe(20);
  });

  it('a row of 0: the owner owes nothing, as the breakdown says', async () => {
    const doc = building();
    rows(doc, [20, 20, 0]);
    await recompute(doc);
    expect(ownerRows(doc)).toEqual([]);
    expect(await breakdownOwner(doc, P[2])).toBe(0);
  });

  it('a row of 0 after the owner paid: nothing owed, his payment kept on a settled row', async () => {
    const doc = building();
    await recompute(doc);
    const row = doc.ownerMonthlyExpenses.find((e) => e.source === 'vacant');
    row.payments.push({
      date: new Date('2026-12-10'),
      amount: 33.34,
      type: 'cash',
      ownerKey: 'n:δοκιμη ιδιοκτητησ 3|999000052'
    });
    rows(doc, [20, 20, 0]);
    await recompute(doc);
    expect(await breakdownOwner(doc, P[2])).toBe(0);
    expect(
      doc.ownerMonthlyExpenses
        .filter((e) => String(e.expenseId) === EXP)
        .map((e) => ({
          amount: e.amount,
          source: e.source,
          paid: e.paid,
          payments: e.payments.map((p) => [p.amount, p.ownerKey])
        }))
    ).toEqual([
      {
        amount: 33.34,
        source: 'vacant',
        paid: true,
        payments: [[33.34, 'n:δοκιμη ιδιοκτητησ 3|999000052']]
      }
    ]);
  });
  it('two rows of one expense and month (two bills): summed, as the engine and the breakdown', async () => {
    const doc = building({
      expenses: [
        fixed({
          amount: 0,
          isVariable: true,
          allocationMethod: 'general_thousandths'
        })
      ]
    });
    rows(doc, [40, 35, 25]);
    rows(doc, [20, 17.5, 12.5]);
    await recompute(doc);
    expect(ownerRows(doc)).toEqual([
      { propertyId: P[2], amount: 37.5, source: 'vacant' }
    ]);
    expect(await breakdownOwner(doc, P[2])).toBe(37.5);
  });

  it('a row below 0 is billed to nobody: the breakdown leaves it out, the owner too', async () => {
    const doc = building();
    rows(doc, [20, 20, -5]);
    rows(doc, [undefined, undefined, 25]);
    await recompute(doc);
    expect(ownerRows(doc)).toEqual([
      { propertyId: P[2], amount: 25, source: 'vacant' }
    ]);
    expect(await breakdownOwner(doc, P[2])).toBe(25);
  });
  it('the flag off: an empty flat’s row is not billed to its owner', async () => {
    const doc = building({
      expenses: [fixed({ chargeOwnerWhenVacant: false })]
    });
    rows(doc, [20, 20, 20]);
    await recompute(doc);
    expect(ownerRows(doc)).toEqual([]);
  });

  // Every stored shape, with and without a row: the owner follows what the breakdown bills.
  it.each([
    ['fixed 100, equal', {}, 33.34, 20],
    [
      'amount 0, equal (legacy variable)',
      { amount: 0, isVariable: undefined },
      0,
      20
    ],
    ['isVariable with an amount of 100', { isVariable: true }, 33.34, 20],
    [
      'isVariable on a «Σταθερό» allocation',
      {
        amount: 0,
        isVariable: true,
        allocationMethod: 'fixed',
        customAllocations: P.map((p) => ({ propertyId: p, value: 30 }))
      },
      30,
      20
    ],
    [
      'amount 0 on a «Σταθερό» allocation (legacy)',
      {
        amount: 0,
        allocationMethod: 'fixed',
        customAllocations: P.map((p) => ({ propertyId: p, value: 30 }))
      },
      30,
      20
    ]
  ])(
    '%s: no row → the computed share, a row → the row',
    async (_what, extra, noRow, withRow) => {
      let doc = building({ expenses: [fixed(extra)] });
      await recompute(doc);
      expect(r2(ownerRows(doc).reduce((s, r) => s + r.amount, 0))).toBe(noRow);
      expect(await breakdownOwner(doc, P[2])).toBe(noRow);
      doc = building({ expenses: [fixed(extra)] });
      rows(doc, [withRow, withRow, withRow]);
      await recompute(doc);
      expect(ownerRows(doc)).toEqual([
        { propertyId: P[2], amount: withRow, source: 'vacant' }
      ]);
      expect(await breakdownOwner(doc, P[2])).toBe(withRow);
    }
  );

  // The estimate of the months with nothing typed stamps the average only on the expenses the
  // projection plans for: those `Utils.isVariableExpense` (with their monthly cost) calls variable
  // and whose owner side is tracked. A plain fixed amount with no row is not one: nothing is
  // stamped for it and it adds nothing to the estimate.
  it('a plain fixed amount with no row adds nothing to the estimate of the variable months', async () => {
    const { computeBuildingProjection } = await import(
      '../../../common/dist/utils/buildingprojection.js'
    );
    const doc = building({
      expenses: [
        fixed({ trackOwnerExpense: true, isVariable: false }),
        fixed({
          _id: EXP2,
          name: 'Ρεύμα',
          type: 'electricity_common',
          amount: 0,
          isVariable: true,
          trackOwnerExpense: true,
          allocationMethod: 'general_thousandths'
        })
      ]
    });
    rows(doc, [40, 35, 25], EXP2, 2026100100);
    const plans = computeBuildingProjection(doc.toObject(), new Map(), 2026, {
      year: 2026,
      month: 10
    }).variableEstimates;
    expect(plans.map((p) => p.expenseId)).toEqual([EXP2]);
    const estimate = await bm.computeVariableEstimate(REALM, doc, plans);
    expect(estimate.byExpense.has(EXP)).toBe(false);
    // the variable one: its average 100 × 250 ‰ on the empty flat, for September, November and December
    expect(estimate.byExpense.get(EXP2)).toBe(75);
    expect(estimate.total).toBe(75);
    expect(ownerRows(doc)).toEqual([]);
  });
  it('a payment recorded on the owner’s row survives the row changing to the month’s figure', async () => {
    const doc = building();
    await recompute(doc);
    const row = doc.ownerMonthlyExpenses.find((e) => e.source === 'vacant');
    row.payments.push({
      date: new Date('2026-12-10'),
      amount: 33.34,
      type: 'cash',
      ownerKey: 'n:δοκιμη ιδιοκτητησ 3|999000052'
    });
    rows(doc, [20, 20, 20]);
    await recompute(doc);
    const paid = doc.ownerMonthlyExpenses
      .filter((e) => String(e.expenseId) === EXP)
      .flatMap((e) => e.payments || [])
      .reduce((s, p) => s + p.amount, 0);
    expect(r2(paid)).toBe(33.34);
    expect(ownerRows(doc)).toEqual([
      { propertyId: P[2], amount: 20, source: 'vacant' }
    ]);
  });
});

// Random histories: bills and typed figures on fixed and variable expenses, switches of the
// variable flag, occupancy changes and owner payments between the steps. After every step, for
// every month and empty (or owner-occupied) flat, the owner's row equals the breakdown's owner
// line, and no recorded owner payment is lost: it stays on a row, a row kept only for its
// payments being a settled one (its amount what was paid).
describe('random histories', () => {
  const TERMS = [2026110100, 2026120100, 2027010100];
  const TH = [400, 350, 250];
  // mulberry32: every bit of the draw is usable (the low bits of a plain LCG alternate, which
  // left half the kinds of step never drawn)
  let seed = 20261225;
  const rnd = (n) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
  const pick = (a) => a[rnd(a.length)];
  const isVariableNow = (e) => e.isVariable === true;

  it('the owner’s row = the breakdown’s owner line, and every owner payment stays', async () => {
    const kinds = {
      typedFixed: 0,
      typedVariable: 0,
      billFixed: 0,
      billVariable: 0,
      variableSwitch: 0,
      occupancy: 0,
      ownerPayment: 0,
      vacantFlag: 0
    };
    let compared = 0;
    for (let world = 0; world < 40; world++) {
      const doc = building({
        expenses: [
          fixed({ isVariable: false }),
          fixed({
            _id: EXP2,
            name: 'Ρεύμα',
            type: 'electricity_common',
            amount: 0,
            isVariable: true,
            allocationMethod: 'general_thousandths'
          })
        ]
      });
      let recorded = 0;
      const history = [];
      for (let step = 0; step < 12; step++) {
        const term = pick(TERMS);
        const exp = doc.expenses[rnd(2)];
        const kind = pick([
          'typed',
          'bill',
          'switch',
          'occupancy',
          'payment',
          'flag'
        ]);
        const total = pick([0, 30, 60, 90, 120]);
        const shares = TH.map((t) => r2((total * t) / 1000));
        if (kind === 'typed') {
          // a typed figure: the month's rows of the expense, replaced as a statement writes them
          for (const u of doc.units) {
            u.monthlyCharges = u.monthlyCharges.filter(
              (c) =>
                !(
                  Number(c.term) === term &&
                  String(c.expenseId) === String(exp._id)
                )
            );
          }
          rows(doc, shares, String(exp._id), term);
          kinds[isVariableNow(exp) ? 'typedVariable' : 'typedFixed'] += 1;
          history.push(`typed ${exp.name} ${term} ${total}`);
        } else if (kind === 'bill') {
          // one more bill of the month, beside the rows already there
          rows(doc, shares, String(exp._id), term);
          kinds[isVariableNow(exp) ? 'billVariable' : 'billFixed'] += 1;
          history.push(`bill ${exp.name} ${term} ${total}`);
        } else if (kind === 'switch') {
          // the variable switch, with the amount the form sends
          const toVariable = !isVariableNow(exp);
          const amount = toVariable ? 0 : pick([50, 100, 150]);
          exp.set({ isVariable: toVariable, amount });
          kinds.variableSwitch += 1;
          history.push(
            `switch ${exp.name} variable=${toVariable} amount=${amount}`
          );
        } else if (kind === 'occupancy') {
          if (rnd(2)) {
            // the second flat empties or is rented again
            TENANTS = TENANTS.some((t) => t.properties[0].propertyId === P[1])
              ? TENANTS.filter((t) => t.properties[0].propertyId !== P[1])
              : [...TENANTS, tenantOn(1, 'ΔΟΚΙΜΗ ΒΗΤΑ')];
            history.push(`flat 2 ${TENANTS.length === 2 ? 'rented' : 'empty'}`);
          } else {
            // the owner of the third flat moves in or out
            const u = doc.units[2];
            u.occupancyType =
              u.occupancyType === 'owner_occupied'
                ? 'vacant'
                : 'owner_occupied';
            history.push(`flat 3 ${u.occupancyType}`);
          }
          kinds.occupancy += 1;
        } else if (kind === 'payment') {
          // an owner payment on one of the owner's charges
          const row = pick(
            doc.ownerMonthlyExpenses.filter(
              (e) =>
                (e.source === 'vacant' || e.source === 'owner-resident') &&
                e.amount > 0
            )
          );
          if (row) {
            const amount = pick([5, 10, 20, 40]);
            row.payments.push({
              date: new Date('2026-12-10'),
              amount,
              type: 'cash'
            });
            recorded = r2(recorded + amount);
            kinds.ownerPayment += 1;
            history.push(
              `owner pays ${amount} on ${row.description} ${row.term} ${String(row.propertyId).slice(-1)}`
            );
          }
        } else {
          exp.set({ chargeOwnerWhenVacant: !exp.chargeOwnerWhenVacant });
          kinds.vacantFlag += 1;
          history.push(`flag ${exp.name} ${exp.chargeOwnerWhenVacant}`);
        }
        for (const t of TERMS) await recompute(doc, t);
        const paid = r2(
          doc.ownerMonthlyExpenses
            .flatMap((e) => e.payments || [])
            .reduce((s, p) => s + p.amount, 0)
        );
        expect({ history, paid }).toEqual({ history, paid: recorded });
        const occupied = new Set(
          TENANTS.map((t) => t.properties[0].propertyId)
        );
        for (const t of TERMS) {
          for (const e of doc.expenses) {
            for (const p of P.filter((x) => !occupied.has(x))) {
              const held = doc.ownerMonthlyExpenses.filter(
                (o) =>
                  (o.source === 'vacant' || o.source === 'owner-resident') &&
                  String(o.expenseId) === String(e._id) &&
                  Number(o.term) === t &&
                  String(o.propertyId) === p
              );
              const owed = r2(held.reduce((s, o) => s + o.amount, 0));
              const line = await breakdownOwner(doc, p, String(e._id), t);
              const where = { history, t, e: e.name, p: p.slice(-1) };
              if (line > 0) {
                expect({ ...where, owed }).toEqual({ ...where, owed: line });
                compared += 1;
              } else {
                // nothing is owed this month: a row left is one kept for its payments, settled
                const settled = held.map((o) => [
                  o.amount,
                  r2((o.payments || []).reduce((s, x) => s + x.amount, 0))
                ]);
                expect({ ...where, settled }).toEqual({
                  ...where,
                  settled: settled.map(([, paidHere]) => [paidHere, paidHere])
                });
                expect(settled.every(([, paidHere]) => paidHere > 0)).toBe(
                  true
                );
              }
            }
          }
        }
      }
    }
    console.log(
      'OWNERSIDE random histories, steps of each kind:',
      JSON.stringify(kinds)
    );
    for (const [kind, n] of Object.entries(kinds))
      expect({ kind, atLeast20: n >= 20 }).toEqual({ kind, atLeast20: true });
    expect(compared).toBeGreaterThan(300);
  });
});
