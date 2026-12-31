/* eslint-env node, jest */
/**
 * D1 (order L1B-ENGINE, owner 30/12/2026): a WHOLE expense that a closed rent holds in a MARKED
 * line (priced from its row, or a difference) is not deleted: its rows would go, and the engine
 * would give back its whole history on the next open rent. Refused (422) with the approved Greek
 * sentence; «Τερματισμός» (soft), an expense no closed rent holds, and one whose closed lines are
 * unmarked (stored before the marks) are deleted / ended as before. The harness is the one of
 * endExpenseAfterWhatIsRecorded.test.js (the real managers, the real engine, the real Building
 * model, the database stood in for). Synthetic data only, round amounts.
 */
import { jest } from '@jest/globals';

// The organisation's clock: the middle of December 2026 (December is the current month).
jest.useFakeTimers({
  now: new Date('2026-12-15T10:00:00Z'),
  doNotFake: [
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
  ]
});

const REALM = 'r1';
const BUILDING = 'aaaaaaaaaaaaaaaaaaaab001';
const EXP = 'aaaaaaaaaaaaaaaaaaaae001';
const NOV = 2026110100;
const DEC = 2026120100;
const JAN = 2027010100;
const FEB = 2027020100;
const P = [
  'aaaaaaaaaaaaaaaaaaaad001',
  'aaaaaaaaaaaaaaaaaaaad002',
  'aaaaaaaaaaaaaaaaaaaad003'
];
const TA = 'aaaaaaaaaaaaaaaaaaaaf001';
const TB = 'aaaaaaaaaaaaaaaaaaaaf002';

const state = {
  building: null,
  saves: 0,
  tenants: [],
  bills: [],
  billWrites: 0
};
let Building;
let bm;
let Contract;

const copy = (v) => JSON.parse(JSON.stringify(v));
const query = (get) => {
  const p = Promise.resolve().then(get);
  p.lean = async () => copy(get());
  p.select = () => query(get);
  p.sort = () => query(get);
  return p;
};
const tenantsFor = (q) => {
  const want = q?.['properties.propertyId'];
  const set = want?.$in
    ? new Set(want.$in.map(String))
    : want
      ? new Set([String(want)])
      : null;
  return state.tenants.filter(
    (t) =>
      (!q?._id || String(t._id) === String(q._id)) &&
      (!set || t.properties.some((p) => set.has(String(p.propertyId))))
  );
};
// As Mongo: `term: {$gte: n}` matches a NUMBER only, never the same month stored as text.
const termMatches = (cond, term) => {
  if (cond === undefined) return true;
  if (typeof cond !== 'object') return term === cond;
  if (typeof term !== 'number') return false;
  if (cond.$gte !== undefined && !(term >= cond.$gte)) return false;
  if (cond.$gt !== undefined && !(term > cond.$gt)) return false;
  return true;
};
const billsFor = (q) =>
  state.bills.filter(
    (b) =>
      (q.realmId === undefined || String(b.realmId) === String(q.realmId)) &&
      (q.buildingId === undefined ||
        String(b.buildingId) === String(q.buildingId)) &&
      (q.expenseId === undefined ||
        String(b.expenseId) === String(q.expenseId)) &&
      termMatches(q.term, b.term) &&
      // the hard delete's «has a payment» test
      (!q.$or ||
        (b.receipts || []).length > 0 ||
        !!b.paymentDate ||
        !!b.paymentProofUrl ||
        ['partial', 'paid'].includes(b.status))
  );
const billWrite = async () => {
  state.billWrites += 1;
  return {};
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
        findOne: () => query(() => state.building),
        find: () => query(() => [state.building.toObject()])
      }),
      Property: {
        find: () =>
          query(() =>
            P.map((_id, i) => ({ _id, realmId: REALM, name: `Δ${i + 1}` }))
          ),
        findOne: () => query(() => null)
      },
      Tenant: {
        find: (q) => query(() => tenantsFor(q)),
        findOne: (q) => query(() => tenantsFor(q)[0] || null),
        findOneAndUpdate: (q, u) =>
          query(() => {
            const t = state.tenants.find(
              (x) =>
                String(x._id) === String(q._id) &&
                Number(x.__v) === Number(q.__v)
            );
            if (!t) return null;
            t.rents = copy(u.$set.rents);
            t.__v += 1;
            return t;
          })
      },
      Bill: {
        find: (q) => query(() => billsFor(q)),
        findOne: (q) => query(() => billsFor(q)[0] || null),
        countDocuments: async (q) => billsFor(q).length,
        deleteMany: billWrite,
        deleteOne: billWrite,
        updateOne: billWrite,
        updateMany: billWrite,
        findOneAndUpdate: billWrite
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
  Contract = await import('../managers/contract.js');
});

afterEach(() => {
  jest.setSystemTime(new Date('2026-12-15T10:00:00Z'));
});

const garden = (extra = {}) => ({
  _id: EXP,
  name: 'Κήπος',
  type: 'garden',
  amount: 0,
  isVariable: true,
  allocationMethod: 'equal',
  isRecurring: true,
  startTerm: 2026090100,
  chargeOwnerWhenVacant: true,
  ...extra
});
const tenant = (_id, name, k) => ({
  _id,
  realmId: REALM,
  name,
  beginDate: '2026-09-01T00:00:00.000Z',
  endDate: '2027-08-31T00:00:00.000Z',
  frequency: 'months',
  vatRatio: 0,
  discount: 0,
  __v: 0,
  properties: [
    {
      propertyId: P[k],
      rent: 300,
      expenses: [],
      entryDate: '2026-09-01T00:00:00.000Z',
      exitDate: '2027-08-31T00:00:00.000Z',
      property: { _id: P[k], name: `Δ${k + 1}` }
    }
  ],
  rents: []
});
// The rents as the engine prices them from the building as it is stored now
async function price() {
  const { _attachTenantGroupsToBuildings } = await import(
    '../managers/occupantmanager.js'
  );
  for (const t of state.tenants) {
    const buildings = [state.building.toObject()];
    await _attachTenantGroupsToBuildings(REALM, buildings);
    const contract = {
      begin: t.beginDate,
      end: t.endDate,
      frequency: 'months',
      terms: 12,
      properties: t.properties,
      buildings,
      vatRate: 0,
      discount: 0,
      rents: t.rents
    };
    t.rents = copy(
      Contract.update(contract, {
        begin: t.beginDate,
        end: t.endDate,
        properties: t.properties,
        frequency: 'months'
      }).rents
    );
  }
}
const rentOf = (tid, term) =>
  state.tenants.find((t) => t._id === tid).rents.find((r) => r.term === term);
const linesOf = (tid, term) =>
  (rentOf(tid, term)?.buildingCharges || [])
    .filter((l) => String(l.expenseId) === EXP)
    .map((l) => l.amount);

// Three flats of 400 / 350 / 250‰, ΔΟΚΙΜΗ ΑΛΦΑ on the first, ΔΟΚΙΜΗ ΒΗΤΑ on the second, the
// third empty and its owner pays. `typed`: the months with 90 € typed (30 on each flat).
async function setup({ expense = garden(), typed = [DEC], bills = [] } = {}) {
  const doc = new Building({
    _id: BUILDING,
    realmId: REALM,
    name: 'ΟΔΟΣ ΑΛΦΑ 5',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 5', city: 'ΑΘΗΝΑ', zipCode: '10001' },
    units: [400, 350, 250].map((th, i) => ({
      atakNumber: `99970000${i}`,
      unitLabel: `Δ${i + 1}`,
      propertyId: P[i],
      isManaged: true,
      occupancyType: i === 2 ? 'vacant' : 'rented',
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
      monthlyCharges: typed.map((term) => ({
        term,
        expenseId: EXP,
        amount: 30,
        inputAmount: 90,
        description: 'Κήπος'
      }))
    })),
    expenses: [expense],
    ownerMonthlyExpenses: []
  });
  state.saves = 0;
  doc.save = async () => {
    state.saves += 1;
    return doc;
  };
  state.building = doc;
  state.bills = bills.map((b, i) => ({
    _id: `bill${i + 1}`,
    realmId: REALM,
    buildingId: BUILDING,
    expenseId: EXP,
    status: 'pending',
    totalAmount: 90,
    ...b
  }));
  state.billWrites = 0;
  state.tenants = [tenant(TA, 'ΔΟΚΙΜΗ ΑΛΦΑ', 0), tenant(TB, 'ΔΟΚΙΜΗ ΒΗΤΑ', 1)];
  for (const term of [NOV, DEC, JAN, FEB])
    await bm._recomputeVacantOwnerCharges(doc, REALM, term);
  await price();
  return doc;
}
const resOf = () => {
  const res = { body: null, code: 200 };
  res.json = (b) => ((res.body = b), res);
  res.status = (c) => ((res.code = c), res);
  return res;
};
async function end(mode = 'soft') {
  const res = resOf();
  try {
    await bm.removeExpense(
      {
        realm: { _id: REALM, locale: 'el' },
        params: { id: BUILDING, expenseId: EXP },
        query: { mode }
      },
      res
    );
  } catch (e) {
    return { code: e.status, body: { message: e.message } };
  }
  return res;
}

const endTerm = () => state.building.expenses.id(EXP).endTerm;
const D1 =
  'Η δαπάνη έχει χρεωθεί σε ενοίκια που έχουν κλείσει και δεν διαγράφεται. Τερματίστε την, ή διαγράψτε τους λογαριασμούς της έναν έναν.';
const stored = () => {
  const b = state.building.toObject();
  return copy({
    expenses: b.expenses.map((e) => String(e._id)),
    unitRows: b.units.map((u) => u.monthlyCharges),
    rents: state.tenants.map((t) => t.rents),
    bills: state.bills
  });
};

describe('D1 — the whole expense is deleted only when no closed rent holds a marked line of it', () => {
  it('November typed (30 on each flat) and closed: «Οριστική διαγραφή» is refused with the sentence, nothing changes', async () => {
    await setup({ typed: [NOV, DEC] });
    expect(linesOf(TA, NOV)).toEqual([30]);
    const before = stored();
    const r = await end('hard');
    expect(r.code).toBe(422);
    expect(r.body.message).toBe(D1);
    expect(stored()).toEqual(before);
    expect(state.saves).toBe(0);
    expect(state.billWrites).toBe(0);
  });

  it('only December (the open month) typed: deleted as before, its rows go', async () => {
    await setup({ typed: [DEC] });
    const r = await end('hard');
    expect(r.code).toBe(200);
    expect(state.building.expenses.id(EXP)).toBeNull();
    expect(
      state.building.toObject().units.flatMap((u) => u.monthlyCharges)
    ).toEqual([]);
  });

  it('November closed with lines stored WITHOUT the mark (before 26/12/2026): deleted as before', async () => {
    await setup({ typed: [NOV] });
    state.tenants.forEach((t) =>
      t.rents.forEach((r) =>
        (r.buildingCharges || []).forEach((l) => delete l.fromRow)
      )
    );
    const r = await end('hard');
    expect(r.code).toBe(200);
    expect(state.building.expenses.id(EXP)).toBeNull();
  });

  it('a closed rent holding a marked line of ANOTHER expense does not refuse this one', async () => {
    await setup({ typed: [NOV] });
    state.tenants.forEach((t) =>
      t.rents.forEach((r) =>
        (r.buildingCharges || []).forEach(
          (l) => (l.expenseId = 'aaaaaaaaaaaaaaaaaaaae999')
        )
      )
    );
    const r = await end('hard');
    expect(r.code).toBe(200);
  });

  it('«Τερματισμός» (soft) of the same expense behaves as today: ended, nothing deleted', async () => {
    await setup({ typed: [NOV, DEC] });
    const before = stored();
    const r = await end('soft');
    expect(r.code).toBe(200);
    expect(endTerm()).toBe(DEC);
    expect(stored().unitRows).toEqual(before.unitRows);
    expect(stored().rents).toEqual(before.rents);
  });

  it('a linked bill with a payment still refuses first, with its own sentence', async () => {
    await setup({ typed: [NOV, DEC], bills: [{ term: NOV, status: 'paid' }] });
    const r = await end('hard');
    expect(r.code).toBe(422);
    expect(r.body.message).toMatch(
      /^Η δαπάνη δεν μπορεί να διαγραφεί οριστικά: 1 συνδεδεμένος λογαριασμός/
    );
  });
});
