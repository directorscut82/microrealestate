/* eslint-env node, jest */
/**
 * A repair is re-divided: every owner payment stays its payer's, whole, and nothing is dropped
 * (ORDER OV3A).
 *
 * A repair's owner rows are rebuilt on every edit of the repair (the form sends every field, so a
 * title edit does it) and on every tenancy change in the building, and the payments recorded on
 * them are poured back (`_applyRepairPaymentPool`). They were poured back by amount only: every
 * part took the FIRST payment's date and reference and lost its `txnId` (the same payment typed
 * again was recorded a second time), a co-owner's payment was dropped when his share went to the
 * tenant, or became a credit with no payer that the list divided between the co-owners. Now a
 * tagged payment keeps its payer, its `txnId`, date, type, reference and description on every
 * part, lands only on rows of apartments its payer owns (first the apartment it was paid on), and
 * what does not fit stays his as a `credit` on the apartment it was paid on. An untagged payment
 * (older data) goes where today's code put it when it preserves (`preserveOverpayAsCredit` = true):
 * a copy of that code is kept below and compared on thousands of random re-divisions.
 *
 * The doors are the real ones: `updateRepair` (the repair form), `redistributeRepairsForProperties`
 * (what a tenant moving in / out / a lease change calls) and `updateUnit` (the occupancy switch),
 * on the real Building schema; the payments go through the real `pay`; the read side is
 * `_aggregateOwners`. Synthetic data only (ΑΦΜ 9990000xx).
 */
import { jest } from '@jest/globals';
import moment from 'moment';

const state = { building: null, buildings: [] };
let TENANTS = [];
let Building;
let bm;
let om;
let OwnerStatement;
let stableOwnerTxnId;

const query = (v) => {
  const p = Promise.resolve(typeof v === 'function' ? v() : v);
  p.lean = async () => (typeof v === 'function' ? v() : v);
  p.select = () => query(v);
  return p;
};
// the tenants the occupancy readers see, honouring a `properties.propertyId` filter
const tenantsFor = (q) => {
  const want = q?.['properties.propertyId'];
  const set = want?.$in ? new Set(want.$in.map(String)) : want ? new Set([String(want)]) : null;
  return TENANTS.filter((t) => !set || t.properties.some((p) => set.has(String(p.propertyId))));
};

beforeAll(async () => {
  ({ default: Building } = await import('../../../common/dist/collections/building.js'));
  class ServiceError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
      this.statusCode = status;
    }
  }
  OwnerStatement = await import('../../../common/src/utils/ownerstatement.ts');
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Building: Object.assign(function () {}, {
        findOne: () => query(() => state.building),
        find: () => query(() => state.buildings),
        findById: () => query(() => state.building),
        exists: () => query(() => !!state.building),
        findOneAndUpdate: () => query(() => state.building)
      }),
      Property: {
        findOne: () => query(null),
        find: () => query([]),
        findOneAndUpdate: () => query(null),
        updateOne: () => query(null)
      },
      Tenant: {
        find: (q) => query(() => tenantsFor(q)),
        findOne: () => query(null),
        findOneAndUpdate: () => query(null),
        updateOne: () => query(null)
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
  om = await import('../managers/ownermanager.js');
  ({ stableOwnerTxnId } = await import('../utils/ownerpaymenttxn.js'));
});

beforeEach(() => {
  TENANTS = [];
});

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
// the current month: a past month is frozen and is not re-divided at all
const TERM = Number(moment.utc().startOf('month').format('YYYYMMDDHH'));
const NEXT_TERM = Number(moment.utc().startOf('month').add(1, 'month').format('YYYYMMDDHH'));
// two days a payment can carry, neither in the future
const DAY1 = moment.utc().startOf('month').subtract(3, 'day').format('YYYY-MM-DD');
const DAY2 = moment.utc().startOf('month').format('YYYY-MM-DD');

// ── the standard fixture: Μ1 owned A 50 % / B 50 %, Μ2 owned C; a repair of 200 ──────────────────────
const BID = 'aaaaaaaaaaaaaaaaaaab3a01';
const M1 = 'aaaaaaaaaaaaaaaaaaab3a11';
const M2 = 'aaaaaaaaaaaaaaaaaaab3a12';
const M3 = 'aaaaaaaaaaaaaaaaaaab3a13';
const U1 = 'aaaaaaaaaaaaaaaaaaab3a21';
const U2 = 'aaaaaaaaaaaaaaaaaaab3a22';
const U3 = 'aaaaaaaaaaaaaaaaaaab3a23';
const RID = 'aaaaaaaaaaaaaaaaaaab3a31';
const XID = 'aaaaaaaaaaaaaaaaaaab3a41';
const TNT = 'aaaaaaaaaaaaaaaaaaab3a51';
const A = { type: 'external', name: 'OV3A ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000043', percentage: 50 };
const B = { type: 'external', name: 'OV3A ΔΟΚΙΜΗ ΒΗΤΑ', taxId: '999000055', percentage: 50 };
const C = { type: 'external', name: 'OV3A ΔΟΚΙΜΗ ΓΑΜΑ', taxId: '999000067', percentage: 100 };
const keyOf = (o) => om.ownerKeyOf(o);

const unitOf = (_id, propertyId, n, owners, thousandths, occupancyType = 'vacant') => ({
  _id,
  atakNumber: `9998300000${n}`,
  unitLabel: `OV3A Μ${n}`,
  propertyId,
  isManaged: true,
  occupancyType,
  surface: 60,
  floor: 1,
  generalThousandths: thousandths,
  heatingThousandths: thousandths,
  elevatorThousandths: thousandths,
  owners,
  monthlyCharges: []
});
const tenantOn = (propertyId) => ({
  _id: TNT,
  realmId: 'r1',
  name: 'OV3A ΕΝΟΙΚΟΣ',
  beginDate: new Date('2025-01-01T00:00:00Z'),
  endDate: new Date('2028-12-31T00:00:00Z'),
  terminationDate: null,
  rents: [],
  properties: [
    {
      propertyId,
      entryDate: new Date('2025-01-01T00:00:00Z'),
      exitDate: new Date('2028-12-31T00:00:00Z')
    }
  ]
});

// The building as addRepair leaves it: the repair divided, nothing paid.
async function world({
  m1Owners = [A, B],
  three = false,
  chargeableTo = 'owners',
  chargeOwnerWhenVacant = false,
  rentedM1 = false
} = {}) {
  const units = [
    unitOf(U1, M1, 1, m1Owners, 500),
    unitOf(U2, M2, 2, [C], three ? 300 : 500)
  ];
  if (three) units.push(unitOf(U3, M3, 3, [{ ...A, percentage: 100 }], 200, 'owner_occupied'));
  const doc = new Building({
    _id: BID,
    realmId: 'r1',
    name: 'OV3A ΚΤΙΡΙΟ',
    atakPrefix: '99983',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΑΘΗΝΑ', zipCode: '10001' },
    units,
    expenses: [],
    repairs: [
      {
        _id: RID,
        title: 'OV3A επισκευή',
        description: '',
        category: 'plumbing',
        status: 'completed',
        urgency: 'normal',
        estimatedCost: 200,
        actualCost: 0,
        chargeableTo,
        tenantSharePercentage: chargeableTo === 'split' ? 50 : undefined,
        chargeOwnerWhenVacant,
        allocationMethod: 'general_thousandths',
        chargeTerm: TERM,
        affectedUnitIds: []
      }
    ],
    ownerMonthlyExpenses: []
  });
  doc.save = async () => doc;
  state.building = doc;
  state.buildings = [doc];
  if (rentedM1) TENANTS = [tenantOn(M1)];
  await bm._distributeRepairCharge(doc, doc.repairs[0], 'r1');
  return doc;
}

const res = () => {
  const r = { body: null, code: 200 };
  r.json = (b) => ((r.body = b), r);
  r.status = (c) => ((r.code = c), r);
  return r;
};
// a payment as the owner payment window sends it (automatic mode; its own idempotency id)
const typed = (owner, amount, date, reference) => {
  const base = { date, amount, type: 'transfer', reference, description: '' };
  return { ...base, txnId: stableOwnerTxnId(keyOf(owner), base) };
};
async function pay(owner, payment) {
  const r = res();
  try {
    await om.pay({ realm: { _id: 'r1', locale: 'el' }, params: { ownerKey: keyOf(owner) }, body: { payment } }, r);
  } catch (e) {
    return { code: e.status || 500, message: e.message };
  }
  return { code: r.code, already: !!r.body?.alreadyRecorded, allocated: r.body?.allocatedTotal };
}
// X: an owner-fixed charge of 40 on Μ1 this month (A 20 / B 20, unpaid), recorded AFTER the payments
async function addX(doc) {
  doc.expenses.push({
    _id: XID,
    name: 'OV3A δαπάνη X',
    type: 'cleaning',
    amount: 0,
    ownerAmount: 40,
    trackOwnerExpense: true,
    isRecurring: false,
    allocationMethod: 'single_unit',
    customAllocations: [{ propertyId: M1, value: 1 }],
    startTerm: TERM
  });
  await bm._recomputeVacantOwnerCharges(doc, 'r1', TERM);
}
// the repair form (RepairList.js onSubmit: the whole form + _id), with some fields changed
async function editRepair(doc, changes) {
  const r = doc.repairs[0].toObject();
  const body = {
    title: r.title,
    description: r.description || '',
    category: r.category,
    status: r.status,
    urgency: r.urgency || 'normal',
    estimatedCost: r.estimatedCost,
    actualCost: r.actualCost || 0,
    chargeableTo: r.chargeableTo,
    tenantSharePercentage: r.chargeableTo === 'split' ? r.tenantSharePercentage : undefined,
    chargeOwnerWhenVacant: !!r.chargeOwnerWhenVacant,
    allocationMethod: r.allocationMethod,
    chargeTerm: Number(r.chargeTerm),
    contractorId: '',
    completionDate: '',
    invoiceDocumentId: null,
    affectedUnitIds: (r.affectedUnitIds || []).map(String),
    _id: RID,
    ...changes
  };
  if (body.chargeableTo === 'split' && body.tenantSharePercentage === undefined) body.tenantSharePercentage = 50;
  const out = res();
  await bm.updateRepair({ realm: { _id: 'r1', locale: 'el' }, params: { id: BID, repairId: RID }, body }, out);
  return out.code;
}
// a tenancy door: the tenants change, then what occupantmanager calls for the apartments touched
async function tenancy(tenants, propertyIds) {
  TENANTS = tenants;
  await bm.redistributeRepairsForProperties('r1', propertyIds);
}
async function occupancy(unitId, occupancyType) {
  const out = res();
  await bm.updateUnit({ realm: { _id: 'r1', locale: 'el' }, params: { id: BID, unitId }, body: { occupancyType } }, out);
  return out.code;
}

// stored rows of the repair: [source, apartment, amount, [cash, payer, txnId, date, reference]]
const LETTER = () => ({ [keyOf(A)]: 'A', [keyOf(B)]: 'B', [keyOf(C)]: 'C' });
const APT = { [M1]: 'Μ1', [M2]: 'Μ2', [M3]: 'Μ3' };
const plain = () => JSON.parse(JSON.stringify(state.building.toObject()));
function rowsOfRepair() {
  const L = LETTER();
  return plain()
    .ownerMonthlyExpenses.filter((e) => String(e.expenseId) === RID)
    .map((e) => ({
      source: e.source,
      apt: APT[e.propertyId] || '(κτίριο)',
      amount: r2(e.amount),
      pays: (e.payments || []).map((p) => ({
        amount: r2(p.amount),
        payer: p.ownerKey ? L[p.ownerKey] || p.ownerKey : null,
        txnId: p.txnId || null,
        date: p.date ? new Date(p.date).toISOString().slice(0, 10) : null,
        reference: p.reference,
        type: p.type,
        description: p.description
      }))
    }));
}
const cashOf = (letter) =>
  r2(
    plain()
      .ownerMonthlyExpenses.flatMap((e) => e.payments || [])
      .filter((p) => (LETTER()[p.ownerKey] || null) === letter)
      .reduce((s, p) => s + p.amount, 0)
  );
// what the owners list shows for an owner, and what he owes of the repair
function ownerLine(owner) {
  const map = om._aggregateOwners([plain()], new Set());
  const agg = map.get(keyOf(owner));
  if (!agg) return null;
  const s = om._serializeOwnerSummary(agg);
  const repairOwed = r2(
    agg.charges.filter((c) => String(c.expenseId) === RID).reduce((t, c) => t + (Number(c.outstanding) || 0), 0)
  );
  return { amount: r2(s.totalAmount), paid: r2(s.totalPaid), owed: r2(s.totalOutstanding), repairOwed };
}
const identity = (p, letter, extra = {}) => ({
  payer: letter,
  txnId: p.txnId,
  date: p.date,
  reference: p.reference,
  type: 'transfer',
  description: '',
  ...extra
});

describe('must-hold 1 — two-edit: two payers, the repair title edited', () => {
  it('Μ1 keeps 50 A and 30 B, each with its own date, reference and txnId; each typed again is recognised', async () => {
    await world();
    const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
    const pb = typed(B, 30, DAY1, 'OV3A-ΑΝΑΦ-B');
    expect((await pay(A, pa)).code).toBe(200);
    expect((await pay(B, pb)).code).toBe(200);
    await addX(state.building);
    expect(await editRepair(state.building, { title: 'OV3A επισκευή σωλήνα' })).toBe(200);
    const m1 = rowsOfRepair().filter((r) => r.apt === 'Μ1');
    expect(m1).toEqual([
      {
        source: 'repair',
        apt: 'Μ1',
        amount: 100,
        pays: [
          { amount: 50, ...identity(pa, 'A') },
          { amount: 30, ...identity(pb, 'B') }
        ]
      }
    ]);
    // the same payments typed again: recognised, nothing recorded
    expect(await pay(A, pa)).toMatchObject({ code: 200, already: true });
    expect(await pay(B, pb)).toMatchObject({ code: 200, already: true });
    expect([cashOf('A'), cashOf('B')]).toEqual([50, 30]);
  });
});

describe('must-hold 2 — ia: Μ1 rented, the repair turned from the owners to the tenants', () => {
  it('A keeps his 50 as a credit on Μ1 with its identity; his X is paid by it; typed again it is recognised', async () => {
    await world({ rentedM1: true });
    const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
    expect((await pay(A, pa)).code).toBe(200);
    await addX(state.building);
    expect(await editRepair(state.building, { chargeableTo: 'tenants' })).toBe(200);
    const rows = rowsOfRepair();
    expect(rows.filter((r) => r.source !== 'credit')).toEqual([]);
    expect(rows.filter((r) => r.source === 'credit')).toEqual([
      { source: 'credit', apt: 'Μ1', amount: 0, pays: [{ amount: 50, ...identity(pa, 'A') }] }
    ]);
    expect(cashOf('A')).toBe(50);
    expect(ownerLine(A)).toMatchObject({ amount: 20, paid: 50, owed: 0 });
    expect(ownerLine(B)).toMatchObject({ amount: 20, paid: 0, owed: 20 });
    expect(await pay(A, pa)).toMatchObject({ code: 200, already: true });
    expect(cashOf('A')).toBe(50);
  });
});

describe('must-hold 3 — ia3: A also owns Μ3, one payment of 90 (50 on Μ1, 40 on Μ3)', () => {
  it('Μ3 keeps 40, the 50 of Μ1 is his credit on Μ1, the same txnId on both; nothing lost', async () => {
    await world({ three: true, rentedM1: true });
    const pa = typed(A, 90, DAY2, 'OV3A-ΑΝΑΦ-A');
    expect((await pay(A, pa)).code).toBe(200);
    // the precondition: his one payment sits on two apartments
    expect(rowsOfRepair().filter((r) => r.pays.length).map((r) => [r.apt, r.pays[0].amount])).toEqual([
      ['Μ1', 50],
      ['Μ3', 40]
    ]);
    await addX(state.building);
    expect(await editRepair(state.building, { chargeableTo: 'tenants' })).toBe(200);
    const rows = rowsOfRepair();
    expect(rows.filter((r) => r.apt === 'Μ3')).toEqual([
      { source: 'repair-vacant', apt: 'Μ3', amount: 40, pays: [{ amount: 40, ...identity(pa, 'A') }] }
    ]);
    expect(rows.filter((r) => r.source === 'credit')).toEqual([
      { source: 'credit', apt: 'Μ1', amount: 0, pays: [{ amount: 50, ...identity(pa, 'A') }] }
    ]);
    expect(cashOf('A')).toBe(90);
    expect(await pay(A, pa)).toMatchObject({ code: 200, already: true });
  });
});

describe('must-hold 4 — A\'s row disappears through a tenancy door or the vacant switch', () => {
  const vacantRepair = { chargeableTo: 'tenants', chargeOwnerWhenVacant: true };
  const doors = {
    ib: async () => tenancy([tenantOn(M1)], [M1]),
    rm: async () => expect(await editRepair(state.building, { affectedUnitIds: [U2] })).toBe(200),
    flag: async () => expect(await editRepair(state.building, { chargeOwnerWhenVacant: false })).toBe(200),
    lease: async () => {
      // the lease began next year; its beginning moved to this month: Μ1 is now rented
      TENANTS = [{ ...tenantOn(M1), beginDate: new Date(`${moment.utc().year() + 1}-01-01T00:00:00Z`), properties: [{ ...tenantOn(M1).properties[0], entryDate: new Date(`${moment.utc().year() + 1}-01-01T00:00:00Z`) }] }];
      await tenancy([tenantOn(M1)], [M1]);
    }
  };
  for (const [name, door] of Object.entries(doors)) {
    it(`${name}: a credit on Μ1 ← 50 of A; the list shows A paid 50, B paid 0`, async () => {
      await world(vacantRepair);
      const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
      expect((await pay(A, pa)).code).toBe(200);
      await addX(state.building);
      await door();
      expect(rowsOfRepair().filter((r) => r.source === 'credit')).toEqual([
        { source: 'credit', apt: 'Μ1', amount: 0, pays: [{ amount: 50, ...identity(pa, 'A') }] }
      ]);
      expect(ownerLine(A).paid).toBe(50);
      expect(ownerLine(B).paid).toBe(0);
    });
  }
  it('twice: Μ1 owned A 30 % + A 20 % + B 50 %; a tenant moves in: the credit is A\'s', async () => {
    await world({ ...vacantRepair, m1Owners: [{ ...A, percentage: 30 }, { ...A, percentage: 20 }, B] });
    const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
    expect((await pay(A, pa)).code).toBe(200);
    await addX(state.building);
    await tenancy([tenantOn(M1)], [M1]);
    expect(rowsOfRepair().filter((r) => r.source === 'credit')).toEqual([
      { source: 'credit', apt: 'Μ1', amount: 0, pays: [{ amount: 50, ...identity(pa, 'A') }] }
    ]);
    expect(ownerLine(A).paid).toBe(50);
    expect(ownerLine(B).paid).toBe(0);
  });
});

describe('must-hold 5 — ib3: a tenant moves into Μ1, A paid 90 (50 on Μ1, 40 on Μ3)', () => {
  it('the credit is on Μ1, where it was paid', async () => {
    await world({ three: true, chargeableTo: 'tenants', chargeOwnerWhenVacant: true });
    const pa = typed(A, 90, DAY2, 'OV3A-ΑΝΑΦ-A');
    expect((await pay(A, pa)).code).toBe(200);
    await tenancy([tenantOn(M1)], [M1]);
    const rows = rowsOfRepair();
    expect(rows.filter((r) => r.source === 'credit')).toEqual([
      { source: 'credit', apt: 'Μ1', amount: 0, pays: [{ amount: 50, ...identity(pa, 'A') }] }
    ]);
    expect(rows.filter((r) => r.apt === 'Μ3').map((r) => r.pays)).toEqual([[{ amount: 40, ...identity(pa, 'A') }]]);
    expect(cashOf('A')).toBe(90);
  });
});

describe('must-hold 6 — two-ten: two payers, a tenant moves into Μ1', () => {
  it('A\'s 50 and B\'s 30 each stay their payer\'s, each with its own date and reference', async () => {
    await world({ chargeableTo: 'tenants', chargeOwnerWhenVacant: true });
    const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
    const pb = typed(B, 30, DAY1, 'OV3A-ΑΝΑΦ-B');
    expect((await pay(A, pa)).code).toBe(200);
    expect((await pay(B, pb)).code).toBe(200);
    await addX(state.building);
    await tenancy([tenantOn(M1)], [M1]);
    const credits = rowsOfRepair().filter((r) => r.source === 'credit');
    expect(credits.flatMap((r) => r.pays.map((p) => [r.apt, p]))).toEqual([
      ['Μ1', { amount: 50, ...identity(pa, 'A') }],
      ['Μ1', { amount: 30, ...identity(pb, 'B') }]
    ]);
    expect(ownerLine(A).paid).toBe(50);
    expect(ownerLine(B).paid).toBe(30);
    expect(await pay(A, pa)).toMatchObject({ code: 200, already: true });
    expect(await pay(B, pb)).toMatchObject({ code: 200, already: true });
  });
});

describe('must-hold 7 — split: Μ1 rented, A 50 and B 50 paid, the repair split 50 %', () => {
  it('B\'s 50 is not dropped: it is his credit on Μ1; A and B each owe 0 of the repair', async () => {
    await world({ rentedM1: true });
    const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
    const pb = typed(B, 50, DAY1, 'OV3A-ΑΝΑΦ-B');
    expect((await pay(A, pa)).code).toBe(200);
    expect((await pay(B, pb)).code).toBe(200);
    await addX(state.building);
    expect(await editRepair(state.building, { chargeableTo: 'split', tenantSharePercentage: 50 })).toBe(200);
    const rows = rowsOfRepair();
    expect(rows.filter((r) => r.apt === 'Μ1')).toEqual([
      { source: 'repair', apt: 'Μ1', amount: 50, pays: [{ amount: 50, ...identity(pa, 'A') }] },
      { source: 'credit', apt: 'Μ1', amount: 0, pays: [{ amount: 50, ...identity(pb, 'B') }] }
    ]);
    expect([cashOf('A'), cashOf('B')]).toEqual([50, 50]);
    expect(ownerLine(A).repairOwed).toBe(0);
    expect(ownerLine(B).repairOwed).toBe(0);
    expect(await pay(B, pb)).toMatchObject({ code: 200, already: true });
    expect(cashOf('B')).toBe(50);
  });
});

describe('must-hold 8 — the rows and amounts as live, each payment with its identity, recognised', () => {
  const cases = {
    cut: { door: () => editRepair(state.building, { estimatedCost: 60 }), rows: [['repair', 'Μ1', 30, 30], ['repair', 'Μ2', 30, 0], ['credit', 'Μ1', 0, 20]] },
    raise: { door: () => editRepair(state.building, { estimatedCost: 300 }), rows: [['repair', 'Μ1', 150, 50], ['repair', 'Μ2', 150, 0]] },
    month: { door: () => editRepair(state.building, { chargeTerm: NEXT_TERM }), rows: [['repair', 'Μ1', 100, 50], ['repair', 'Μ2', 100, 0]] },
    'rm-own': { door: () => editRepair(state.building, { affectedUnitIds: [U2] }), rows: [['repair', 'Μ1', 100, 50], ['repair', 'Μ2', 100, 0]] }
  };
  for (const [name, c] of Object.entries(cases)) {
    it(name, async () => {
      await world();
      const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
      expect((await pay(A, pa)).code).toBe(200);
      await addX(state.building);
      expect(await c.door()).toBe(200);
      const rows = rowsOfRepair();
      expect(rows.map((r) => [r.source, r.apt, r.amount, r2(r.pays.reduce((s, p) => s + p.amount, 0))])).toEqual(c.rows);
      for (const p of rows.flatMap((r) => r.pays)) expect(p).toEqual({ amount: p.amount, ...identity(pa, 'A') });
      expect(await pay(A, pa)).toMatchObject({ code: 200, already: true });
      expect(cashOf('A')).toBe(50);
    });
  }
  const vacantCases = {
    add: {
      setup: { chargeableTo: 'tenants', chargeOwnerWhenVacant: true },
      before: () => editRepair(state.building, { affectedUnitIds: [U1] }),
      door: () => editRepair(state.building, { affectedUnitIds: [U1, U2] }),
      rows: [['repair-vacant', 'Μ1', 100, 50], ['repair-vacant', 'Μ2', 100, 0]]
    },
    occ: {
      setup: { chargeableTo: 'tenants', chargeOwnerWhenVacant: true },
      door: () => occupancy(U1, 'owner_occupied'),
      rows: [['repair-vacant', 'Μ1', 100, 50], ['repair-vacant', 'Μ2', 100, 0]]
    }
  };
  for (const [name, c] of Object.entries(vacantCases)) {
    it(name, async () => {
      await world(c.setup);
      if (c.before) expect(await c.before()).toBe(200);
      const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
      expect((await pay(A, pa)).code).toBe(200);
      await addX(state.building);
      expect(await c.door()).toBe(200);
      const rows = rowsOfRepair();
      expect(rows.map((r) => [r.source, r.apt, r.amount, r2(r.pays.reduce((s, p) => s + p.amount, 0))])).toEqual(c.rows);
      for (const p of rows.flatMap((r) => r.pays)) expect(p).toEqual({ amount: p.amount, ...identity(pa, 'A') });
      expect(await pay(A, pa)).toMatchObject({ code: 200, already: true });
    });
  }
  it('term: Μ1\'s tenant terminated; C\'s 40 on Μ2 keeps its identity and is recognised', async () => {
    await world({ chargeableTo: 'tenants', chargeOwnerWhenVacant: true, rentedM1: true });
    const pc = typed(C, 40, DAY1, 'OV3A-ΑΝΑΦ-C');
    expect((await pay(C, pc)).code).toBe(200);
    const lastMonthEnd = new Date(moment.utc().startOf('month').subtract(1, 'day').toISOString());
    await tenancy([{ ...tenantOn(M1), terminationDate: lastMonthEnd }], [M1]);
    const rows = rowsOfRepair();
    expect(rows.map((r) => [r.source, r.apt, r.amount])).toEqual([
      ['repair-vacant', 'Μ1', 100],
      ['repair-vacant', 'Μ2', 100]
    ]);
    expect(rows[1].pays).toEqual([{ amount: 40, ...identity(pc, 'C') }]);
    expect(await pay(C, pc)).toMatchObject({ code: 200, already: true });
  });
  it('rename: A\'s name corrected on Μ1 (same ΑΦΜ), then the cost edited: the old tag kept, recognised under the new key', async () => {
    await world();
    const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
    expect((await pay(A, pa)).code).toBe(200);
    const renamed = { ...A, name: 'OV3A ΔΟΚΙΜΗ ΑΛΦΑ ΔΙΟΡΘ' };
    state.building.units[0].owners = [renamed, B];
    expect(await editRepair(state.building, { estimatedCost: 240 })).toBe(200);
    const m1 = rowsOfRepair().find((r) => r.apt === 'Μ1');
    expect(m1.amount).toBe(120);
    expect(m1.pays).toEqual([{ amount: 50, ...identity(pa, 'A') }]);
    // typed again on the page of the corrected name: the window derives the id from the NEW key
    const { txnId: _old, ...base } = pa;
    void _old;
    const again = { ...base, txnId: stableOwnerTxnId(keyOf(renamed), base) };
    expect(await pay(renamed, again)).toMatchObject({ code: 200, already: true });
  });
});

describe('must-hold 9 — inout: a tenant moves into Μ1 and is deleted again', () => {
  it('the credit stays A\'s and nets the re-opened Μ1 row for A only: A owes 0 of the repair, B owes 50', async () => {
    await world({ chargeableTo: 'tenants', chargeOwnerWhenVacant: true });
    const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
    expect((await pay(A, pa)).code).toBe(200);
    await tenancy([tenantOn(M1)], [M1]);
    await tenancy([], [M1]);
    const rows = rowsOfRepair();
    expect(rows.filter((r) => r.source === 'credit')).toEqual([
      { source: 'credit', apt: 'Μ1', amount: 0, pays: [{ amount: 50, ...identity(pa, 'A') }] }
    ]);
    expect(ownerLine(A).repairOwed).toBe(0);
    expect(ownerLine(B).repairOwed).toBe(50);
  });
});

describe('must-hold 10 — cancel, delete, cancel then un-cancel: as before (the credit in place)', () => {
  it('cancel keeps the payment verbatim in place; un-cancel leaves the credit and opens fresh rows', async () => {
    await world();
    const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
    expect((await pay(A, pa)).code).toBe(200);
    expect(await editRepair(state.building, { status: 'cancelled' })).toBe(200);
    expect(rowsOfRepair()).toEqual([
      { source: 'credit', apt: 'Μ1', amount: 0, pays: [{ amount: 50, ...identity(pa, 'A') }] }
    ]);
    expect(await editRepair(state.building, { status: 'completed' })).toBe(200);
    expect(rowsOfRepair()).toEqual([
      { source: 'credit', apt: 'Μ1', amount: 0, pays: [{ amount: 50, ...identity(pa, 'A') }] },
      { source: 'repair', apt: 'Μ1', amount: 100, pays: [] },
      { source: 'repair', apt: 'Μ2', amount: 100, pays: [] }
    ]);
    expect(await pay(A, pa)).toMatchObject({ code: 200, already: true });
  });
});

// ── amendment A: a payment whose payer matches no current owner (an ORPHAN) ───────────────────────
// A's tax number is corrected after he paid: his tag resolves to nobody. The reader divides a whole
// row between the apartment's owners when it holds cash with no known payer, and live kept such an
// apartment's cash together, so the list read 40 / 40 after any re-pour. It must still.
describe('amendment A — an orphan payment is kept and read as live reads it', () => {
  const A_FIXED = { ...A, taxId: '999000018' };
  const setup = async ({ chargeableTo = 'owners', chargeOwnerWhenVacant = false } = {}) => {
    await world({ chargeableTo, chargeOwnerWhenVacant });
    const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
    const pb = typed(B, 30, DAY1, 'OV3A-ΑΝΑΦ-B');
    expect((await pay(A, pa)).code).toBe(200);
    expect((await pay(B, pb)).code).toBe(200);
    await addX(state.building);
    // the tax number corrected on the apartment (the unit form), after the payment
    state.building.units[0].owners = [A_FIXED, B];
    expect([ownerLine(A_FIXED).paid, ownerLine(B).paid]).toEqual([40, 40]);
    return { pa, pb };
  };
  const title = () => editRepair(state.building, { title: 'OV3A επισκευή σωλήνα' });
  const moveIn = () => tenancy([tenantOn(M1)], [M1]);
  const paidAB = () => [ownerLine(A_FIXED).paid, ownerLine(B).paid];
  const allCash = () => r2(plain().ownerMonthlyExpenses.flatMap((e) => e.payments || []).reduce((s, p) => s + p.amount, 0));
  const replays = async ({ pa, pb }) => {
    // B's payment typed again: recognised
    expect(await pay(B, pb)).toMatchObject({ code: 200, already: true });
    // A's, typed again by the corrected owner (the window derives the id from his new key): no
    // more than live records for the same steps
    const { txnId: _t, ...base } = pa;
    void _t;
    return pay(A_FIXED, { ...base, txnId: stableOwnerTxnId(keyOf(A_FIXED), base) });
  };

  // A's retype under his corrected key is not recognised (another ΑΦΜ): it is a new payment, and since
  // order WIN what his lines do not take is kept as his credit, one row of source 'credit'
  const retypedId = (pa) => {
    const { txnId: _t, ...base } = pa;
    void _t;
    return stableOwnerTxnId(keyOf(A_FIXED), base);
  };
  const slicesOf = (txnId) =>
    plain().ownerMonthlyExpenses.flatMap((e) =>
      (e.payments || [])
        .filter((x) => x.txnId === txnId)
        .map((x) => ({ source: e.source, amount: e.amount, hasExpenseId: !!e.expenseId, paid: x.amount, tag: x.ownerKey }))
    );
  it('a title edit: the list reads 40 / 40, as live; nothing lost; B recognised; A’s retype (not recognised) records 50: 30 on his line, 20 as his credit', async () => {
    const p = await setup();
    expect(await title()).toBe(200);
    expect(paidAB()).toEqual([40, 40]);
    expect(allCash()).toBe(80);
    expect(await replays(p)).toEqual({ code: 200, already: false, allocated: 50 });
    const credit = slicesOf(retypedId(p.pa)).filter((x) => x.source === 'credit');
    expect(credit).toEqual([{ source: 'credit', amount: 0, hasExpenseId: true, paid: 20, tag: keyOf(A_FIXED) }]);
    expect(r2(slicesOf(retypedId(p.pa)).filter((x) => x.source !== 'credit').reduce((s, x) => s + x.paid, 0))).toBe(30);
    expect(allCash()).toBe(130);
  });
  it('a tenant moves in: 40 / 40, as live; nothing lost; A’s retype (not recognised, nothing owed) is paid ahead: 50 as his credit', async () => {
    const p = await setup({ chargeableTo: 'tenants', chargeOwnerWhenVacant: true });
    await moveIn();
    expect(paidAB()).toEqual([40, 40]);
    expect(allCash()).toBe(80);
    const a = await replays(p);
    expect(a).toEqual({ code: 200, already: false, allocated: 50 });
    expect(slicesOf(retypedId(p.pa))).toEqual([{ source: 'credit', amount: 0, hasExpenseId: true, paid: 50, tag: keyOf(A_FIXED) }]);
    expect(allCash()).toBe(130);
  });
  it('a title edit, then a tenant moves in: 40 / 40 after each step', async () => {
    const p = await setup({ chargeableTo: 'tenants', chargeOwnerWhenVacant: true });
    expect(await title()).toBe(200);
    expect(paidAB()).toEqual([40, 40]);
    await moveIn();
    expect(paidAB()).toEqual([40, 40]);
    expect(allCash()).toBe(80);
    expect(await pay(B, p.pb)).toMatchObject({ code: 200, already: true });
  });
  it('a tenant moves in, then a title edit: 40 / 40 after each step', async () => {
    const p = await setup({ chargeableTo: 'tenants', chargeOwnerWhenVacant: true });
    await moveIn();
    expect(paidAB()).toEqual([40, 40]);
    expect(await title()).toBe(200);
    expect(paidAB()).toEqual([40, 40]);
    expect(allCash()).toBe(80);
    expect(await pay(B, p.pb)).toMatchObject({ code: 200, already: true });
  });
  it('stays as live: one payer on the co-owned row (25 / 25), a sole owner (70)', async () => {
    await world();
    const pa = typed(A, 50, DAY2, 'OV3A-ΑΝΑΦ-A');
    expect((await pay(A, pa)).code).toBe(200);
    state.building.units[0].owners = [A_FIXED, B];
    expect(await title()).toBe(200);
    expect(paidAB()).toEqual([25, 25]);
    // a sole owner: Μ2's C pays 70, his tax number is corrected, the title edited: all 70 his
    const C_FIXED = { ...C, taxId: '999000020' };
    const pc = typed(C, 70, DAY2, 'OV3A-ΑΝΑΦ-C');
    expect((await pay(C, pc)).code).toBe(200);
    state.building.units[1].owners = [C_FIXED];
    expect(await title()).toBe(200);
    expect(ownerLine(C_FIXED).paid).toBe(70);
  });
});

// ── must-hold 11: thousands of random re-divisions ────────────────────────────────────────────────
// TODAY'S POOL — the reference. `_applyRepairPaymentPool` and its capture as they were on `nas`
// 786c8be4 (before this order), comments and types taken out, nothing else changed. An untagged
// payment must land exactly where this code puts it when it preserves (`preserveOverpayAsCredit`
// = true): same rows, same amounts, same untagged credit.
const logger = { info() {}, warn() {} };
let ownerKeyOf;
let resolveOwnerTag;
let recomputeOwnerExpensePaid;
beforeAll(() => {
  ({ ownerKeyOf, recomputeOwnerExpensePaid } = om);
  ({ resolveOwnerTag } = OwnerStatement);
});
function todayCapture(building, repairIdStr) {
  const _round = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const OWNER_KEY = '__owner__';
  const propKeyOf = (e) => (e.propertyId ? String(e.propertyId) : OWNER_KEY);
  const paidByProp = new Map();
  const flagByProp = new Map();
  let paymentTemplate = null;
  const isRepairOwnerRow = (e) =>
    (e.source === 'repair' || e.source === 'repair-vacant') && e.expenseId && String(e.expenseId) === repairIdStr;
  const paymentsByProp = new Map();
  for (const e of building.ownerMonthlyExpenses || []) {
    if (isRepairOwnerRow(e)) {
      const k = propKeyOf(e);
      let rowPaidSum = 0;
      for (const p of Array.isArray(e.payments) ? e.payments : []) {
        const amt = Number(p && p.amount) || 0;
        if (amt > 0) {
          rowPaidSum += amt;
          paidByProp.set(k, _round((paidByProp.get(k) || 0) + amt));
          const lst = paymentsByProp.get(k) || [];
          lst.push({
            date: p.date,
            amount: _round(amt),
            type: p.type || 'transfer',
            reference: p.reference || '',
            description: p.description || '',
            ownerKey: p.ownerKey || null
          });
          paymentsByProp.set(k, lst);
          if (!paymentTemplate) paymentTemplate = p;
        }
      }
      if (rowPaidSum <= 0.005 && e.paid === true) {
        const prev = flagByProp.get(k);
        flagByProp.set(k, {
          amount: _round((prev?.amount || 0) + (Number(e.amount) || 0)),
          date: prev?.date || e.paidDate || null
        });
      }
    }
  }
  const mkPoolPayment = (amount) => ({
    date: paymentTemplate?.date || 'no template',
    amount: Math.round(amount * 100) / 100,
    type: paymentTemplate?.type || 'transfer',
    reference: paymentTemplate?.reference || '',
    description: paymentTemplate?.description || ''
  });
  return { paidByProp, paymentsByProp, flagByProp, mkPoolPayment };
}
function todayPool(building, repairIdStr, term, paidByProp, paymentsByProp, flagByProp, mkPoolPayment, droppableByProp = new Map(), preserveOverpayAsCredit = false) {
    const _round = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const OWNER_KEY = '__owner__';
    const omeArr = building.ownerMonthlyExpenses;
    const liveRows = omeArr.filter((e) => (e.source === 'repair' || e.source === 'repair-vacant') &&
        String(e.expenseId) === repairIdStr);
    const keyOf = (row) => row.propertyId ? String(row.propertyId) : OWNER_KEY;
    const remainingByProp = new Map();
    for (const [k, v] of paidByProp)
        remainingByProp.set(k, _round(v));
    const _placedByBucket = new Map();
    let _passZeroDropped = 0;
    {
        const unitKeysOf = new Map();
        for (const row of liveRows) {
            if (!row.propertyId || unitKeysOf.has(String(row.propertyId)))
                continue;
            const unit = (building.units || []).find((u) => String(u.propertyId) === String(row.propertyId));
            unitKeysOf.set(String(row.propertyId), (unit?.owners || []).map((o) => ownerKeyOf(o)).filter(Boolean));
        }
        const rowsForTag = new Map();
        const rowsOfTag = (tag) => {
            const known = rowsForTag.get(tag);
            if (known)
                return known;
            const rows = liveRows.filter((row) => row.propertyId &&
                resolveOwnerTag(tag, unitKeysOf.get(String(row.propertyId)) || []) !==
                    null);
            rowsForTag.set(tag, rows);
            return rows;
        };
        const paidByTag = new Map();
        const bucketsByTag = new Map();
        for (const [bucket, pays] of paymentsByProp) {
            for (const p of pays) {
                const tag = p.ownerKey ? String(p.ownerKey) : null;
                if (!tag)
                    continue;
                if (rowsOfTag(tag).length === 0)
                    continue;
                paidByTag.set(tag, _round((paidByTag.get(tag) || 0) + p.amount));
                const bm = bucketsByTag.get(tag) || new Map();
                bm.set(bucket, _round((bm.get(bucket) || 0) + p.amount));
                bucketsByTag.set(tag, bm);
            }
        }
        for (const [tag, totalPaid] of paidByTag) {
            const targets = rowsOfTag(tag);
            let toPlace = _round(totalPaid);
            for (const row of targets) {
                if (toPlace <= 0.005)
                    break;
                const rowAmount = Number(row.amount) || 0;
                const already = (Array.isArray(row.payments) ? row.payments : []).reduce((s, x) => s + (Number(x && x.amount) || 0), 0);
                const room = _round(rowAmount - already);
                if (room <= 0.005)
                    continue;
                const apply = Math.min(room, toPlace);
                row.payments = [
                    ...(Array.isArray(row.payments) ? row.payments : []),
                    { ...mkPoolPayment(apply), ownerKey: tag }
                ];
                recomputeOwnerExpensePaid(row);
                toPlace = _round(toPlace - apply);
            }
            const bm = bucketsByTag.get(tag);
            if (toPlace > 0.005) {
                let dropBudget = 0;
                if (!preserveOverpayAsCredit) {
                    for (const [bkt, paidIntoBkt] of bm)
                        dropBudget = _round(dropBudget + Math.min(droppableByProp.get(bkt) || 0, paidIntoBkt));
                }
                const toDrop = Math.min(_round(toPlace), _round(dropBudget));
                const toPreserve = _round(toPlace - toDrop);
                if (toDrop > 0.005) {
                    let d = toDrop;
                    for (const [bkt, paidIntoBkt] of bm) {
                        if (d <= 0.005)
                            break;
                        const avail = Math.min(droppableByProp.get(bkt) || 0, paidIntoBkt);
                        const take = Math.min(avail, d);
                        if (take > 0.005) {
                            droppableByProp.set(bkt, _round((droppableByProp.get(bkt) || 0) - take));
                            d = _round(d - take);
                        }
                    }
                    _passZeroDropped = _round(_passZeroDropped + toDrop);
                }
                if (toPreserve > 0.005) {
                    omeArr.push({
                        expenseId: repairIdStr,
                        term,
                        amount: 0,
                        propertyId: String(targets[0].propertyId),
                        source: 'credit',
                        description: 'Repair credit (κατάλοιπο καταβολής): ' + repairIdStr,
                        payments: [{ ...mkPoolPayment(toPreserve), ownerKey: tag }],
                        paid: true,
                        paidDate: new Date()
                    });
                }
            }
            for (const [bkt, amt] of bm)
                _placedByBucket.set(bkt, _round((_placedByBucket.get(bkt) || 0) + amt));
        }
        for (const [bucket, consumed] of _placedByBucket) {
            remainingByProp.set(bucket, _round((remainingByProp.get(bucket) || 0) - consumed));
        }
    }
    for (const row of liveRows) {
        const k = keyOf(row);
        const rem = remainingByProp.get(k) || 0;
        if (rem <= 0.005)
            continue;
        const rowAmount = Number(row.amount) || 0;
        if (rowAmount <= 0.005)
            continue;
        const already = (Array.isArray(row.payments) ? row.payments : []).reduce((s, p) => s + (Number(p && p.amount) || 0), 0);
        const room = _round(rowAmount - already);
        if (room <= 0.005)
            continue;
        const apply = Math.min(room, rem);
        row.payments = [
            ...(Array.isArray(row.payments) ? row.payments : []),
            mkPoolPayment(apply)
        ];
        recomputeOwnerExpensePaid(row);
        remainingByProp.set(k, _round(rem - apply));
    }
    const sameOwner = (a, b) => {
        if (!a || !b)
            return false;
        if (a.memberId && b.memberId)
            return String(a.memberId) === String(b.memberId);
        const an = String(a.name || '')
            .trim()
            .toLowerCase();
        const bn = String(b.name || '')
            .trim()
            .toLowerCase();
        if (!an || !bn || an !== bn)
            return false;
        const at = String(a.taxId || '').trim();
        const bt = String(b.taxId || '').trim();
        if (at && bt)
            return at === bt;
        return true;
    };
    const dedupOwners = (owners) => {
        const out = [];
        for (const o of owners)
            if (!out.some((x) => sameOwner(x, o)))
                out.push(o);
        return out;
    };
    const buildingOwners = dedupOwners((building.units || []).flatMap((u) => (u.owners || [])));
    const canonicalBuildingOwner = buildingOwners.length > 0
        ? [...buildingOwners].sort((x, y) => ownerKeyOf(x) < ownerKeyOf(y) ? -1 : 1)[0]
        : null;
    const ownersOf = (k) => {
        if (k === OWNER_KEY)
            return canonicalBuildingOwner ? [canonicalBuildingOwner] : [];
        const unit = (building.units || []).find((u) => String(u.propertyId) === String(k));
        return dedupOwners(((unit && unit.owners) || []));
    };
    const rowOwners = (row) => row.propertyId
        ? ownersOf(String(row.propertyId))
        : canonicalBuildingOwner
            ? [canonicalBuildingOwner]
            : [];
    const sameAttributedOwner = (src, dst) => {
        if (dst.length === 0)
            return true;
        if (src.length !== dst.length)
            return false;
        const used = new Array(src.length).fill(false);
        for (const d of dst) {
            const i = src.findIndex((s, idx) => !used[idx] && sameOwner(s, d));
            if (i < 0)
                return false;
            used[i] = true;
        }
        return true;
    };
    const leftoverByProp = new Map();
    for (const [k, rem] of remainingByProp) {
        if (rem <= 0.005)
            continue;
        const srcOwners = ownersOf(k);
        let left = _round(rem);
        for (const row of liveRows) {
            if (left <= 0.005)
                break;
            if (!sameAttributedOwner(srcOwners, rowOwners(row)))
                continue;
            const rowAmount = Number(row.amount) || 0;
            const already = (Array.isArray(row.payments) ? row.payments : []).reduce((s, p) => s + (Number(p && p.amount) || 0), 0);
            const room = _round(rowAmount - already);
            if (room <= 0.005)
                continue;
            const apply = Math.min(room, left);
            row.payments = [
                ...(Array.isArray(row.payments) ? row.payments : []),
                mkPoolPayment(apply)
            ];
            recomputeOwnerExpensePaid(row);
            left = _round(left - apply);
        }
        if (left > 0.005)
            leftoverByProp.set(k, _round(left));
    }
    for (const [k, flag] of flagByProp) {
        if (!flag || flag.amount <= 0.005)
            continue;
        let matchedExact = false;
        for (const row of liveRows) {
            if (keyOf(row) !== k)
                continue;
            const hasCash = Array.isArray(row.payments) &&
                row.payments.some((p) => Number(p && p.amount) > 0);
            if (hasCash)
                continue;
            if (Math.abs((Number(row.amount) || 0) - flag.amount) <= 0.005) {
                row.paid = true;
                row.paidDate = flag.date || new Date();
                matchedExact = true;
                break;
            }
        }
        if (!matchedExact && k === OWNER_KEY) {
            let budget = _round(flag.amount);
            for (const row of liveRows) {
                if (budget <= 0.005)
                    break;
                if (!row.propertyId)
                    continue;
                if (row.source !== 'repair')
                    continue;
                const hasCash = Array.isArray(row.payments) &&
                    row.payments.some((p) => Number(p && p.amount) > 0);
                if (hasCash || row.paid === true)
                    continue;
                const amt = Number(row.amount) || 0;
                if (amt <= 0.005)
                    continue;
                row.paid = true;
                row.paidDate = flag.date || new Date();
                budget = _round(budget - amt);
            }
        }
    }
    let dropped = 0;
    let preserved = 0;
    for (const [k, left] of leftoverByProp) {
        if (left <= 0.005)
            continue;
        const dropBudget = preserveOverpayAsCredit
            ? 0
            : droppableByProp.get(k) || 0;
        const toDrop = Math.min(_round(left), _round(dropBudget));
        const toPreserve = _round(left - toDrop);
        if (toPreserve > 0.005) {
            omeArr.push({
                expenseId: repairIdStr,
                term,
                amount: 0,
                propertyId: k === OWNER_KEY ? null : k,
                source: 'credit',
                description: 'Repair credit (κατάλοιπο καταβολής): ' + repairIdStr,
                payments: [mkPoolPayment(toPreserve)],
                paid: true,
                paidDate: new Date()
            });
            preserved = _round(preserved + toPreserve);
        }
        if (toDrop > 0.005)
            dropped = _round(dropped + toDrop);
    }
    if (_passZeroDropped > 0.005)
        dropped = _round(dropped + _passZeroDropped);
    if (preserved > 0.005) {
        logger.info(`repair ${repairIdStr} term ${term}: preserved ${preserved} of recorded owner καταβολή as a source:'credit' remnant (liability removed/shrunk by un-cancel or chargeOwnerWhenVacant flip — recorded money must survive).`);
    }
    if (dropped > 0.005) {
        logger.warn(`repair ${repairIdStr} term ${term}: owner overpayment of ${dropped} exceeds the current owner liability after a charge transition; surplus dropped (no owner carry-forward ledger — matches payOwner auto-mode surplus handling).`);
    }
}

// ── the random worlds (plain objects: thousands of runs) ─────────────────────────────────────────
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const PEOPLE = [
  { type: 'external', name: 'OV3A ΤΥΧΗ ΑΛΦΑ', taxId: '999000079' },
  { type: 'external', name: 'OV3A ΤΥΧΗ ΒΗΤΑ', taxId: '999000080' },
  { type: 'external', name: 'OV3A ΤΥΧΗ ΓΑΜΑ', taxId: '999000092' },
  { type: 'external', name: 'OV3A ΤΥΧΗ ΔΕΛΤΑ', taxId: '999000043' }
];
let rseq = 0;
const plainArray = (initial = []) => {
  const arr = initial.map((x) => ({ _id: x._id || `rw_${++rseq}`, ...x }));
  arr.pull = function (id) {
    const i = this.findIndex((e) => String(e._id) === String(id));
    if (i >= 0) this.splice(i, 1);
  };
  arr.push = function (row) {
    const withId = { _id: row._id || `rw_${++rseq}`, ...row };
    Array.prototype.push.call(this, withId);
    return withId;
  };
  return arr;
};
const withMethods = (data) => {
  data.ownerMonthlyExpenses = plainArray(data.ownerMonthlyExpenses);
  for (const u of data.units) u.monthlyCharges = plainArray(u.monthlyCharges);
  data.save = async function () {
    return this;
  };
  data.toObject = function () {
    return this;
  };
  return data;
};
const cloneWorld = (b) =>
  withMethods(
    structuredClone({
      ...b,
      save: undefined,
      toObject: undefined,
      ownerMonthlyExpenses: Array.from(b.ownerMonthlyExpenses),
      units: b.units.map((u) => ({ ...u, monthlyCharges: Array.from(u.monthlyCharges) }))
    })
  );
const RW = 'rw_repair';
const iso = (d) => (d ? new Date(d).toISOString() : null);
const partOf = (p) => ({
  amount: r2(p.amount),
  date: iso(p.date),
  type: p.type || 'transfer',
  reference: p.reference || '',
  description: p.description || '',
  ownerKey: p.ownerKey || null,
  txnId: p.txnId || null
});
const normRows = (b) =>
  b.ownerMonthlyExpenses
    .filter((e) => String(e.expenseId) === RW)
    .map((e) => ({
      source: e.source,
      propertyId: e.propertyId ? String(e.propertyId) : null,
      term: Number(e.term),
      amount: r2(e.amount),
      paid: !!e.paid,
      payments: (e.payments || []).map(partOf)
    }));
const isLive = (e) => e.source === 'repair' || e.source === 'repair-vacant';
const tenantRow = (pid) => ({
  _id: `t_${pid}`,
  realmId: 'r1',
  beginDate: new Date('2026-01-01T00:00:00Z'),
  endDate: new Date('2027-12-31T00:00:00Z'),
  terminationDate: null,
  rents: [],
  properties: [{ propertyId: pid, entryDate: new Date('2026-01-01T00:00:00Z'), exitDate: new Date('2027-12-31T00:00:00Z') }]
});

function randomWorld(rand, tagged) {
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const n = 2 + Math.floor(rand() * 3);
  const units = [];
  for (let i = 0; i < n; i++) {
    const a = pick(PEOPLE);
    const others = PEOPLE.filter((p) => p !== a);
    const owners = rand() < 0.35 ? [{ ...a, percentage: 50 }, { ...pick(others), percentage: 50 }] : [{ ...a, percentage: 100 }];
    const th = pick([100, 150, 200, 250, 300, 400, 500]);
    units.push({
      _id: `ru_${i}`,
      propertyId: `rp_${i}`,
      isManaged: true,
      occupancyType: rand() < 0.15 ? 'owner_occupied' : 'vacant',
      surface: 50,
      floor: 1,
      generalThousandths: th,
      heatingThousandths: th,
      elevatorThousandths: th,
      owners,
      monthlyCharges: []
    });
  }
  const chargeableTo = pick(['owners', 'tenants', 'split']);
  const repair = {
    _id: RW,
    title: 'OV3A τυχαία',
    status: 'completed',
    chargeableTo,
    tenantSharePercentage: chargeableTo === 'split' ? pick([25, 50, 75]) : chargeableTo === 'tenants' ? 100 : 0,
    chargeOwnerWhenVacant: rand() < 0.6,
    allocationMethod: pick(['general_thousandths', 'equal']),
    actualCost: pick([60, 100, 200, 300, 250.5]),
    chargeTerm: TERM,
    affectedUnitIds: rand() < 0.2 ? [pick(units)._id] : []
  };
  const building = withMethods({
    _id: 'b_rw',
    realmId: 'r1',
    name: 'OV3A ΤΥΧΑΙΟ',
    units,
    expenses: [],
    contractors: [],
    repairs: [repair],
    ownerMonthlyExpenses: []
  });
  const occupied = new Set(units.filter((u) => u.occupancyType === 'vacant' && rand() < 0.3).map((u) => u.propertyId));
  return { building, occupied, tagged };
}
// payments on the rows as pay() leaves them (each row up to its amount); some tagged, some split over
// two rows of the same payer (one txnId), a bare paid flag, an older credit
function payRandomly(rand, w) {
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const b = w.building;
  const unitOf = (pid) => b.units.find((u) => u.propertyId === pid);
  const made = [];
  for (const row of b.ownerMonthlyExpenses.filter((e) => isLive(e) && e.expenseId === RW)) {
    if (rand() < 0.35) {
      if (rand() < 0.15) row.paid = true; // a bare flag (setOwnerExpensePaid)
      continue;
    }
    let left = r2(row.amount);
    const k = 1 + Math.floor(rand() * 2);
    for (let j = 0; j < k && left > 0.005; j++) {
      const amount = Math.max(0.01, r2(left * (j === k - 1 && rand() < 0.5 ? 1 : rand())));
      left = r2(left - amount);
      const owners = unitOf(row.propertyId)?.owners || [];
      const tagIt = w.tagged && owners.length && rand() < 0.75;
      const owner = tagIt ? pick(owners) : null;
      const reuse = owner ? made.find((m) => m.ownerKey === ownerKeyOf(owner) && rand() < 0.3) : null;
      const s = ++rseq;
      const p = reuse
        ? { ...reuse, amount }
        : {
            amount,
            date: new Date(Date.UTC(2026, 10, 1 + Math.floor(rand() * 28))),
            type: pick(['transfer', 'cash', 'cheque']),
            reference: `OV3A-R${s}`,
            description: rand() < 0.3 ? `σημ ${s}` : '',
            ownerKey: owner ? ownerKeyOf(owner) : null,
            txnId: owner ? `own-ov3a${s}` : null
          };
      if (owner && !reuse) made.push(p);
      row.payments = [...(row.payments || []), p];
    }
    recomputeOwnerExpensePaid(row);
  }
  // older data: a building-wide lump of the repair (before the per-apartment rows), with cash
  if (rand() < 0.1) {
    const owner = w.tagged ? pick(pick(b.units).owners) : null;
    const s = ++rseq;
    const lump = {
      expenseId: RW,
      term: TERM,
      amount: 40,
      propertyId: null,
      source: 'repair',
      description: 'Repair: OV3A τυχαία',
      payments: [{ amount: r2(1 + rand() * 39), date: new Date(Date.UTC(2026, 9, 9)), type: 'transfer', reference: `OV3A-L${s}`, description: '', ownerKey: owner ? ownerKeyOf(owner) : null, txnId: owner ? `own-ov3al${s}` : null }]
    };
    recomputeOwnerExpensePaid(lump);
    b.ownerMonthlyExpenses.push(lump);
  }
  if (rand() < 0.15) {
    const u = pick(b.units);
    const owner = w.tagged ? pick(u.owners) : null;
    const s = ++rseq;
    b.ownerMonthlyExpenses.push({
      expenseId: RW,
      term: TERM,
      amount: 0,
      propertyId: u.propertyId,
      source: 'credit',
      description: 'Repair credit (κατάλοιπο καταβολής): ' + RW,
      payments: [{ amount: 7, date: new Date(Date.UTC(2026, 9, 3)), type: 'transfer', reference: `OV3A-C${s}`, description: '', ownerKey: owner ? ownerKeyOf(owner) : null, txnId: owner ? `own-ov3ac${s}` : null }],
      paid: true,
      paidDate: new Date(Date.UTC(2026, 9, 3))
    });
  }
}
// one door: a field of the repair edited, or the occupancy of an apartment changed (the tenancy
// doors run with preserveOverpayAsCredit = true, as redistributeRepairsForProperties does)
function randomDoor(rand, w) {
  const pick = (xs) => xs[Math.floor(rand() * xs.length)];
  const b = w.building;
  const r = b.repairs[0];
  const kind = pick(['title', 'cost', 'chargeable', 'flag', 'method', 'affected', 'month', 'tenancy', 'occupancy']);
  let preserve = false;
  if (kind === 'title') r.title = `${r.title} ε`;
  if (kind === 'cost') r.actualCost = pick([60, 100, 200, 300, 250.5, 33.33]);
  if (kind === 'chargeable') {
    r.chargeableTo = pick(['owners', 'tenants', 'split']);
    r.tenantSharePercentage = r.chargeableTo === 'split' ? pick([25, 50, 75]) : r.chargeableTo === 'tenants' ? 100 : 0;
  }
  if (kind === 'flag') r.chargeOwnerWhenVacant = !r.chargeOwnerWhenVacant;
  if (kind === 'method') r.allocationMethod = r.allocationMethod === 'equal' ? 'general_thousandths' : 'equal';
  if (kind === 'affected') r.affectedUnitIds = rand() < 0.5 ? [] : [pick(b.units)._id];
  if (kind === 'month') r.chargeTerm = Number(r.chargeTerm) === TERM ? NEXT_TERM : TERM;
  if (kind === 'tenancy') {
    const u = pick(b.units.filter((x) => x.occupancyType !== 'owner_occupied').concat(b.units.slice(0, 1)));
    if (w.occupied.has(u.propertyId)) w.occupied.delete(u.propertyId);
    else w.occupied.add(u.propertyId);
    preserve = true;
  }
  if (kind === 'occupancy') {
    const u = pick(b.units);
    if (u.occupancyType === 'owner_occupied') u.occupancyType = 'vacant';
    else {
      u.occupancyType = 'owner_occupied';
      w.occupied.delete(u.propertyId);
    }
    preserve = true;
  }
  return { kind, preserve };
}
const pour = async (b, occupied, preserve) => {
  TENANTS = Array.from(occupied).map(tenantRow);
  await bm._distributeRepairCharge(b, b.repairs[0], 'r1', preserve);
};
const partsOf = (b) =>
  b.ownerMonthlyExpenses
    .filter((e) => String(e.expenseId) === RW)
    .flatMap((e) => (e.payments || []).map((p) => ({ row: e, p: partOf(p) })));
const sortedJson = (xs) => xs.map((x) => JSON.stringify(x)).sort();

describe('must-hold 11 — random re-divisions', () => {
  it('untagged payments land where today\'s preserving code puts them; tagged ones keep payer, identity and every cent', async () => {
    const rand = mulberry32(20261220);
    const stats = { worlds: 0, pours: 0, untaggedCompared: 0, withTagged: 0, noop: 0, withOrphan: 0, paidCompared: 0, paidDiffer: 0, paidDifferOneApartmentEach: 0 };
    let smallestDiffer = null;
    // the list's paid per owner of a building
    const paidOf = (b) => {
      const m = new Map();
      for (const [k, agg] of om._aggregateOwners([JSON.parse(JSON.stringify(b))], new Set())) m.set(k, r2(agg.totalPaid));
      return m;
    };
    const fail = (msg, ctx) => {
      throw new Error(`${msg} (world ${stats.worlds}, pour ${stats.pours}) ${JSON.stringify(ctx).slice(0, 1500)}`);
    };
    for (let world = 0; world < 2400; world++) {
      stats.worlds = world;
      const w = randomWorld(rand, rand() < 0.7);
      await pour(w.building, w.occupied, false);
      payRandomly(rand, w);
      // an ORPHAN: one owner's tax number corrected after he paid (his tags then match nobody)
      if (w.tagged && rand() < 0.7) {
        const owners = [...new Set(w.building.units.flatMap((u) => u.owners.map((o) => o.taxId)))];
        const victim = owners[Math.floor(rand() * owners.length)];
        const fixed = { '999000079': '999000006', '999000080': '999000018', '999000092': '999000020', '999000043': '999000031' }[victim];
        for (const u of w.building.units) u.owners = u.owners.map((o) => (o.taxId === victim ? { ...o, taxId: fixed } : o));
      }
      const rounds = 1 + Math.floor(rand() * 3);
      for (let round = 0; round < rounds; round++) {
        const { kind, preserve } = randomDoor(rand, w);
        const before = cloneWorld(w.building);
        const after = cloneWorld(w.building);
        await pour(after, w.occupied, preserve);
        stats.pours++;
        const beforeParts = partsOf(before);
        const afterParts = partsOf(after);
        const anyTagged = beforeParts.some((x) => x.p.ownerKey);
        if (anyTagged) stats.withTagged++;
        const ownerKeys = before.units.flatMap((u) => u.owners.map((o) => ownerKeyOf(o)));
        const orphan = (tag) => !!tag && resolveOwnerTag(tag, ownerKeys) === null;
        const anyOrphan = beforeParts.some((x) => isLive(x.row) && orphan(x.p.ownerKey));
        if (anyOrphan) stats.withOrphan++;
        // nothing is dropped: Σ per payment (txnId) and Σ of the untagged, to the cent
        const sumBy = (xs, f) => xs.reduce((m, x) => m.set(f(x), r2((m.get(f(x)) || 0) + x.p.amount)), new Map());
        // (an orphan is poured, and written, as untagged cash is)
        const keyFn = (x) => (x.p.ownerKey && !orphan(x.p.ownerKey) ? `${x.p.ownerKey}#${x.p.txnId}` : 'unknown');
        const sb = sumBy(beforeParts, keyFn);
        const sa = sumBy(afterParts, keyFn);
        for (const [k, v] of sb) if (Math.abs((sa.get(k) || 0) - v) > 0.005) fail(`cash of ${k} ${v} → ${sa.get(k) || 0}`, { kind, rows: normRows(after) });
        for (const [k, v] of sa) if (!sb.has(k)) fail(`new cash ${k} ${v}`, { kind });
        // identity: every tagged part = its source payment, with its tag; on a row of an apartment its payer owns
        const sourceOf = new Map(beforeParts.filter((x) => x.p.txnId).map((x) => [x.p.txnId, x.p]));
        const sourceApts = new Map();
        for (const x of beforeParts.filter((y) => y.p.txnId)) {
          if (!sourceApts.has(x.p.txnId)) sourceApts.set(x.p.txnId, new Set());
          sourceApts.get(x.p.txnId).add(String(x.row.propertyId));
        }
        const existingCredit = new Set(before.ownerMonthlyExpenses.filter((e) => e.source === 'credit').map((e) => String(e._id)));
        for (const { row, p } of afterParts) {
          if (orphan(p.ownerKey)) continue;
          if (!p.txnId) {
            if (p.ownerKey) fail('a tagged part without its txnId', { kind, p });
            continue;
          }
          const src = sourceOf.get(p.txnId);
          if (!src) fail('a part of no payment', { kind, p });
          const { amount: _a, ...id } = p;
          const { amount: _b, ...srcId } = src;
          void _a;
          void _b;
          if (JSON.stringify(id) !== JSON.stringify(srcId)) fail('a part with another identity', { kind, p, src });
          if (isLive(row)) {
            const unit = w.building.units.find((u) => u.propertyId === row.propertyId);
            const keys = (unit?.owners || []).map((o) => ownerKeyOf(o));
            if (resolveOwnerTag(p.ownerKey, keys) === null) fail('a tagged part on an apartment its payer does not own', { kind, row: row.propertyId, p });
          } else if (
            !existingCredit.has(String(row._id)) &&
            !sourceApts.get(p.txnId).has(String(row.propertyId)) &&
            // a part of the building-wide lump: on an apartment of his, or building-wide
            !(sourceApts.get(p.txnId).has('null') &&
              (row.propertyId === null ||
                resolveOwnerTag(p.ownerKey, (w.building.units.find((u) => u.propertyId === row.propertyId)?.owners || []).map((o) => ownerKeyOf(o))) !== null))
          ) {
            fail('the rest of a payment on an apartment it was not paid on', { kind, row: row.propertyId, p });
          }
        }
        // a live row holds no more than its amount
        for (const e of after.ownerMonthlyExpenses.filter((x) => isLive(x) && x.expenseId === RW)) {
          const cash = r2((e.payments || []).reduce((s, p) => s + p.amount, 0));
          if (cash > r2(e.amount) + 0.005) fail('a row holds more than its amount', { kind, e: normRows(after) });
        }
        // a re-pour that changes nothing leaves every tagged payment where it was, identical
        if (kind === 'title') {
          stats.noop++;
          // (a part of an older building-wide lump is moved onto the apartments: not counted)
          const tagged = (xs) => sortedJson(xs.filter((x) => x.p.ownerKey && !orphan(x.p.ownerKey) && isLive(x.row) && x.row.propertyId).map((x) => [String(x.row.propertyId), x.row.source, x.p]));
          const left = tagged(afterParts);
          for (const t of tagged(beforeParts)) {
            const i = left.indexOf(t);
            if (i < 0) fail('a title edit moved a payment', { t, a: left });
            left.splice(i, 1);
          }
        }
        // a second identical re-pour changes no payment
        const again = cloneWorld(after);
        await pour(again, w.occupied, preserve);
        // (untagged cash has no identity of its own: today's code pools it per apartment and writes
        // it with ONE template, so a row's untagged parts may be merged; what it holds of it, and the
        // date and reference it is written with, may not change)
        const repeatView = (b) =>
          sortedJson(
            normRows(b).map((row) => ({
              ...row,
              payments: row.payments.filter((p) => p.ownerKey),
              untagged: r2(row.payments.filter((p) => !p.ownerKey).reduce((t, p) => t + p.amount, 0)),
              untaggedAs: [...new Set(row.payments.filter((p) => !p.ownerKey).map(({ amount: _x, ...id }) => (void _x, JSON.stringify(id))))].sort()
            }))
          );
        if (JSON.stringify(repeatView(again)) !== JSON.stringify(repeatView(after))) fail('a second identical re-pour changed the rows', { kind, a: normRows(after), b: normRows(again) });
        // today's code run with preserveOverpayAsCredit = true: the reference
        const reference = async () => {
          const ref = cloneWorld(before);
          const maps = todayCapture(ref, RW);
          for (const e of ref.ownerMonthlyExpenses.filter((x) => isLive(x) && x.expenseId === RW)) {
            e.payments = [];
            e.paid = false;
          }
          await pour(ref, w.occupied, preserve);
          todayPool(ref, RW, Number(ref.repairs[0].chargeTerm), maps.paidByProp, maps.paymentsByProp, maps.flagByProp, maps.mkPoolPayment, new Map(), true);
          return ref;
        };
        // no tag at all: the stored rows are the reference's
        if (!anyTagged) {
          stats.untaggedCompared++;
          const ref = await reference();
          if (JSON.stringify(normRows(after)) !== JSON.stringify(normRows(ref))) fail('untagged: not where today\'s preserving code puts it', { kind, ours: normRows(after), today: normRows(ref) });
        }
        // a world that holds an orphan: every owner's paid on the list against the reference's. They
        // differ where Pass 0 places a payer's part home first (rule 5) and today's pool FIFO over
        // his rows: counted and logged, not asserted (the lead's decision, amendment A)
        if (anyOrphan) {
          stats.paidCompared++;
          const ours = paidOf(after);
          const today = paidOf(await reference());
          const keys = new Set([...ours.keys(), ...today.keys()]);
          if ([...keys].some((k) => Math.abs((ours.get(k) || 0) - (today.get(k) || 0)) > 0.005)) {
            stats.paidDiffer++;
            const aptsOf = new Map();
            for (const u of before.units) for (const o of u.owners) aptsOf.set(o.taxId, (aptsOf.get(o.taxId) || 0) + 1);
            if ([...aptsOf.values()].every((n) => n === 1)) stats.paidDifferOneApartmentEach++;
            const size = beforeParts.length + before.units.length;
            if (!smallestDiffer || size < smallestDiffer.size)
              smallestDiffer = { size, kind, ours: Object.fromEntries(ours), today: Object.fromEntries(today), before: normRows(before), units: before.units.map((u) => [u.propertyId, u.occupancyType, u.owners.map((o) => [o.taxId, o.percentage])]), occupied: [...w.occupied] };
          }
        }
        w.building = after;
      }
    }
    // eslint-disable-next-line no-console
    console.log(`OV3A random: ${JSON.stringify(stats)}`);
    // eslint-disable-next-line no-console
    if (smallestDiffer) console.log(`OV3A smallest world whose paid differs: ${JSON.stringify(smallestDiffer)}`);
    expect(stats.pours).toBeGreaterThan(3500);
    expect(stats.withTagged).toBeGreaterThan(2000);
    expect(stats.untaggedCompared).toBeGreaterThan(1200);
    expect(stats.withOrphan).toBeGreaterThan(500);
  }, 600000);
});
