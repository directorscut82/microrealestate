/* eslint-env node, jest */
/**
 * A co-owner's payments stay his when his name is corrected — through the paths that REBUILD the
 * owner rows (a monthly statement saved, an owner-fixed amount re-targeted, a repair
 * re-distributed). Each used to ask «is the tag one of the current owners' keys?» by exact
 * equality: a payment tagged with a key the owner no longer has was left behind as a credit (or its
 * tag erased on a repair row); now a tag that resolves (resolveOwnerTag: the same ΑΦΜ) is the
 * current owner's. The tag stored is never rewritten. A tag that resolves to nobody behaves as it
 * did. Synthetic data only (ΑΦΜ 9990000xx).
 */
import { jest } from '@jest/globals';

const BUILDING = 'aaaaaaaaaaaaaaaaaaaa6002';
const PA = 'aaaaaaaaaaaaaaaaaaaa6001';
const PB = 'aaaaaaaaaaaaaaaaaaaa6003';
const EXPENSE = 'aaaaaaaaaaaaaaaaaaaa7001';
const TERM = 2026100100;

const state = { building: null };
let Building;
let buildingManager;
let _aggregateOwners;
let ownerKeyOf;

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
    p.lean = async () => v;
    p.select = () => query(v);
    return p;
  };
  const OwnerStatement = await import('../../../common/src/utils/ownerstatement.ts');
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Building: Object.assign(function () {}, {
        findOne: () => query(state.building),
        find: () => query([state.building])
      }),
      Property: {
        findOne: () => query({ _id: PA, realmId: 'r1', buildingId: BUILDING }),
        find: () => query([{ _id: PA, realmId: 'r1', buildingId: BUILDING }]),
        findOneAndUpdate: () => query(null),
        updateOne: () => query(null)
      },
      Tenant: { find: () => query([]) },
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
  ({ _aggregateOwners, ownerKeyOf } = await import('../managers/ownermanager.js'));
});

// the persons of the cases: A's name is corrected (same ΑΦΜ); G is somebody else
const A = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000011', percentage: 100 };
const A_FIXED = { ...A, name: 'ΔΟΚΙΜΗ ΑΛΦΑΣ' };
const A_OTHER_TAX = { ...A_FIXED, taxId: '999000019' };
// sorts before A's key: the owner a building-wide row falls back to when a tag matches nobody
const G = { name: 'ΔΟΚΙΜΗ ΑΒΓΔ', taxId: '999000013', percentage: 100 };

// Mirror Mongoose's DocumentArray for the plain-object cases: .pull(_id), and .push() gives an _id.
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
const mkUnit = (propertyId, extra = {}) => ({
  _id: `u_${propertyId}`,
  propertyId,
  isManaged: true,
  surface: 50,
  generalThousandths: 0,
  heatingThousandths: 0,
  elevatorThousandths: 0,
  monthlyCharges: omeArray([]),
  ...extra
});
const sum = (row) => (row?.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0);
const plainOf = (b) => JSON.parse(JSON.stringify(b));
const paidOf = (b, owner) =>
  _aggregateOwners([plainOf(b)], new Set()).get(ownerKeyOf(owner))?.totalPaid;

// ── an owner-fixed amount re-targeted: the payer's money follows him ──────────────────────────────
describe('an owner-fixed amount is re-targeted to another apartment of the same person', () => {
  const T = 2026060100;
  const retarget = async (apartmentOwners) => {
    const building = {
      _id: 'b_rk1',
      realmId: 'r1',
      name: 'RK-ΚΤΙΡΙΟ',
      units: [
        mkUnit('pA', { owners: [A], occupancyType: 'vacant' }),
        mkUnit('pB', { owners: [A], occupancyType: 'vacant' })
      ],
      expenses: [
        {
          _id: 'w',
          name: 'Νερό',
          type: 'water_common',
          amount: 0,
          allocationMethod: 'single_unit',
          customAllocations: [{ propertyId: 'pA', value: 1 }],
          ownerAmount: 100,
          trackOwnerExpense: true,
          isRecurring: true,
          startTerm: 2026010100
        }
      ],
      repairs: [],
      ownerMonthlyExpenses: omeArray([])
    };
    await buildingManager._recomputeVacantOwnerCharges(building, 'r1', T);
    const rowA = building.ownerMonthlyExpenses.find(
      (r) => r.source === 'owner-fixed' && String(r.propertyId) === 'pA'
    );
    // the owner paid his 100 on pA under the key of the day
    rowA.payments = [
      { amount: 100, date: '15/06/2026', type: 'transfer', ownerKey: ownerKeyOf(A) }
    ];
    // the name (and maybe more) is corrected on both apartments, then the amount is re-targeted
    for (const u of building.units) u.owners = apartmentOwners;
    building.expenses[0].customAllocations = [{ propertyId: 'pB', value: 1 }];
    await buildingManager._recomputeVacantOwnerCharges(building, 'r1', T);
    return building;
  };

  it('the name corrected: his 100 moves onto the new apartment\'s row, still tagged as he paid it; nothing is left behind', async () => {
    const building = await retarget([A_FIXED]);
    const rows = building.ownerMonthlyExpenses.filter((r) => Number(r.term) === T);
    expect(rows.filter((r) => r.source === 'credit')).toEqual([]);
    const live = rows.filter((r) => r.source === 'owner-fixed');
    expect(live.map((r) => String(r.propertyId))).toEqual(['pB']);
    expect(sum(live[0])).toBe(100);
    expect(live[0].payments.map((p) => p.ownerKey)).toEqual([ownerKeyOf(A)]);
    expect(paidOf(building, A_FIXED)).toBe(100);
  });

  it('the ΑΦΜ corrected as well (the tag resolves to nobody): as before, his money stays a credit on the old apartment', async () => {
    const building = await retarget([A_OTHER_TAX]);
    const rows = building.ownerMonthlyExpenses.filter((r) => Number(r.term) === T);
    const credit = rows.filter((r) => r.source === 'credit');
    expect(credit.map((r) => String(r.propertyId))).toEqual(['pA']);
    expect(sum(credit[0])).toBe(100);
    const live = rows.filter((r) => r.source === 'owner-fixed');
    expect(live.map((r) => sum(r))).toEqual([0]);
  });
});

// ── a repair re-distributed: the stale tag is kept, not erased ────────────────────────────────────
describe('a repair\'s owner rows are rebuilt after the payer\'s name was corrected', () => {
  const T = 2026060100;
  const redistribute = async (owners) => {
    const building = {
      _id: 'b_rk2',
      realmId: 'r1',
      name: 'RK-ΚΤΙΡΙΟ',
      save: async function () {
        return this;
      },
      toObject: function () {
        return this;
      },
      units: [
        mkUnit('s1', { generalThousandths: 500, owners: [A_FIXED], occupancyType: 'vacant' }),
        mkUnit('s2', { generalThousandths: 500, owners: [G], occupancyType: 'vacant' })
      ],
      expenses: [],
      contractors: [],
      repairs: [],
      ownerMonthlyExpenses: omeArray([])
    };
    const repair = {
      _id: 'rkRepair',
      title: 'Στέγη',
      chargeableTo: 'owners',
      tenantSharePercentage: 0,
      allocationMethod: 'general_thousandths',
      chargeOwnerWhenVacant: false,
      actualCost: 200,
      chargeTerm: T,
      status: 'completed'
    };
    building.repairs = [repair];
    // the repair as it was before the correction: a lump of 200 with A's payment, tagged by his old key
    building.ownerMonthlyExpenses.push({
      expenseId: 'rkRepair',
      term: T,
      amount: 200,
      source: 'repair',
      propertyId: null,
      description: 'Repair: Στέγη',
      paid: false,
      payments: [{ amount: 100, date: '06/06/2026', type: 'transfer', ownerKey: ownerKeyOf(A) }]
    });
    building.units[0].owners = owners;
    await buildingManager._distributeRepairCharge(building, repair, 'r1');
    return building;
  };

  it('A\'s payment is placed on A\'s own apartment and keeps the tag it was recorded with', async () => {
    const building = await redistribute([A_FIXED]);
    const repairRows = building.ownerMonthlyExpenses.filter((r) => r.source === 'repair');
    const mine = repairRows.find((r) => String(r.propertyId) === 's1');
    const his = repairRows.find((r) => String(r.propertyId) === 's2');
    expect(sum(mine)).toBe(100);
    expect(mine.payments.map((p) => p.ownerKey)).toEqual([ownerKeyOf(A)]);
    expect(sum(his)).toBe(0);
    expect(paidOf(building, A_FIXED)).toBe(100);
    expect(paidOf(building, G)).toBe(0);
  });

  it('the ΑΦΜ corrected as well: the payment is not recognised, as before (it is placed without a tag)', async () => {
    const building = await redistribute([A_OTHER_TAX]);
    const placed = building.ownerMonthlyExpenses
      .filter((r) => r.source === 'repair')
      .flatMap((r) => r.payments || []);
    expect(placed.length).toBeGreaterThan(0);
    expect(placed.every((p) => !p.ownerKey)).toBe(true);
  });
});

// ── a monthly statement saved: an apartment that leaves the allocation ───────────────────────────
describe('a monthly statement is saved and an amount no longer reaches the apartment where the payer paid', () => {
  const store = (owners) => {
    const doc = new Building({
      _id: BUILDING,
      realmId: 'r1',
      name: 'RK-ΚΤΙΡΙΟ',
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' },
      units: [PA, PB].map((propertyId, i) => ({
        atakNumber: `9997000000${i}`,
        propertyId,
        isManaged: true,
        occupancyType: 'vacant',
        generalThousandths: 500,
        heatingThousandths: 0,
        elevatorThousandths: 0,
        owners
      })),
      expenses: [
        {
          _id: EXPENSE,
          name: 'Νερό',
          type: 'water_common',
          amount: 0,
          isVariable: true,
          // from now on the amount goes to the second apartment only
          allocationMethod: 'single_unit',
          customAllocations: [{ propertyId: PB, value: 1 }],
          isRecurring: true,
          startTerm: 2026010100
        }
      ],
      // what the first apartment was billed last time, and the 100 its owner paid, tagged by his key of the day
      ownerMonthlyExpenses: [
        {
          expenseId: EXPENSE,
          term: TERM,
          amount: 100,
          source: 'expense',
          propertyId: PA,
          description: 'Νερό',
          paid: true,
          payments: [
            { amount: 100, date: new Date('2026-10-05'), type: 'transfer', ownerKey: ownerKeyOf(A) }
          ]
        }
      ]
    });
    doc.save = async () => doc;
    state.building = doc;
    return doc;
  };
  const save = () => {
    const res = { json: jest.fn(), status: jest.fn() };
    res.status.mockReturnValue(res);
    return buildingManager.saveMonthlyStatement(
      {
        realm: { _id: 'r1', locale: 'el' },
        params: { id: BUILDING },
        body: { term: String(TERM), ownerExpenses: [{ expenseId: EXPENSE, amount: 100 }] }
      },
      res
    );
  };
  const rows = () =>
    state.building.ownerMonthlyExpenses.map((r) => JSON.parse(JSON.stringify(r.toObject())));

  it('the name corrected: the payment follows him onto the apartment that is billed, still tagged as recorded', async () => {
    store([A_FIXED]);
    await save();
    const all = rows();
    expect(all.filter((r) => r.source === 'credit')).toEqual([]);
    const live = all.filter((r) => r.source === 'expense');
    expect(live.map((r) => r.propertyId)).toEqual([PB]);
    expect(sum(live[0])).toBe(100);
    expect(live[0].payments.map((p) => p.ownerKey)).toEqual([ownerKeyOf(A)]);
  });

  it('the ΑΦΜ corrected as well: as before, his money stays a credit on the apartment he paid', async () => {
    store([A_OTHER_TAX]);
    await save();
    const all = rows();
    const credit = all.filter((r) => r.source === 'credit');
    expect(credit.map((r) => r.propertyId)).toEqual([PA]);
    expect(sum(credit[0])).toBe(100);
    expect(all.filter((r) => r.source === 'expense').map((r) => sum(r))).toEqual([0]);
  });
});
