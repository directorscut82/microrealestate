/* eslint-env node, jest */
/**
 * A PAID MONTH KEEPS WHAT IT WAS BILLED FROM (L1B-ENGINE, repairs 1 and 2; the lead, 31/12/2026).
 * The engine bills on the next open rent what a closed month's rows changed by. The statement's
 * save rebuilt a month's rows on the PRESENT thousandths, method, vacancies and dates whenever it
 * was saved, and cleared the rows of an expense not in force any more that it did not post, so
 * saving a paid month again moved money although no figure changed (the reviews: −3,32 € and
 * +3,36 € after a thousandths edit; −100 € after Ρεύμα was made fixed from January and December
 * was saved with Νερό alone). Now (buildingmanager.ts `_rowsKeptAsStored`, the one gate of
 * `rowsToRemove`): the rows of an expense and month that a closed rent of a tenant of the
 * building holds in a marked line are removed or rebuilt ONLY when the save posts a DIFFERENT
 * figure for that expense (0 included; a bill's save and its take-back post one). Posted with
 * the figure they were built from (`inputAmount`), or not posted at all, they stay as stored.
 *
 * The real managers and the real engine, the database stood in for (the harness of
 * expenseDeleteHeldByClosedRents.test.js). References: literals, the rows as stored before the
 * save, and the scan written below over the rows and the rents. Synthetic data, round figures.
 */
import { jest } from '@jest/globals';

jest.useFakeTimers({
  now: new Date('2026-11-15T10:00:00Z'),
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
const POWER = 'aaaaaaaaaaaaaaaaaaaae001';
const WATER = 'aaaaaaaaaaaaaaaaaaaae002';
const OCT = 2026100100;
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

const CLOCK = {
  [OCT]: '2026-10-15T10:00:00Z',
  [NOV]: '2026-11-15T10:00:00Z',
  [DEC]: '2026-12-15T10:00:00Z',
  [JAN]: '2027-01-15T10:00:00Z',
  [FEB]: '2027-02-15T10:00:00Z'
};
const clockAt = (term) => jest.setSystemTime(new Date(CLOCK[term]));
const expenseOf = (_id, name, type, allocationMethod) => ({
  _id,
  name,
  type,
  amount: 0,
  isVariable: true,
  allocationMethod,
  isRecurring: true,
  startTerm: 2026090100,
  chargeOwnerWhenVacant: true
});
const tenant = (_id, name, k, from = '2026-09-01') => ({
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
      entryDate: `${from}T00:00:00.000Z`,
      exitDate: '2027-08-31T00:00:00.000Z',
      property: { _id: P[k], name: `Δ${k + 1}` }
    }
  ],
  rents: []
});
const contractOf = (t, buildings) => ({
  begin: t.beginDate,
  end: t.endDate,
  frequency: 'months',
  terms: 12,
  properties: t.properties,
  buildings,
  vatRate: 0,
  discount: 0,
  rents: t.rents
});
async function hydrated() {
  const { _attachTenantGroupsToBuildings } = await import(
    '../managers/occupantmanager.js'
  );
  const buildings = [state.building.toObject()];
  await _attachTenantGroupsToBuildings(REALM, buildings);
  return buildings;
}
// The rents as the engine prices them from the building as it is stored now (what every save of
// a unit, a tenant or the building does)
async function price() {
  const buildings = await hydrated();
  for (const t of state.tenants) {
    t.rents = copy(
      Contract.update(contractOf(t, buildings), {
        begin: t.beginDate,
        end: t.endDate,
        properties: t.properties,
        frequency: 'months'
      }).rents
    );
  }
}
// The month paid in full by the tenant (the payment window)
async function pay(tid, term) {
  const t = state.tenants.find((x) => x._id === tid);
  const r = t.rents.find((x) => x.term === term);
  const due =
    Math.round((r.total.grandTotal - (r.total.payment || 0)) * 100) / 100;
  if (due <= 0) return;
  const buildings = await hydrated();
  t.rents = copy(
    Contract.payTerm(contractOf(t, buildings), String(term), {
      payments: [
        ...(r.payments || []),
        {
          amount: due,
          type: 'cash',
          date: `15/${String(term).slice(4, 6)}/${String(term).slice(0, 4)}`,
          reference: ''
        }
      ]
    }).rents
  );
}
const resOf = () => {
  const res = { body: null, code: 200 };
  res.json = (b) => ((res.body = b), res);
  res.status = (c) => ((res.code = c), res);
  return res;
};
// «Αποθήκευση» of the month's «Μηνιαία Καταχώρηση»: every variable expense with its figure
// (`bill`: the bill bridge's own call, its expense only)
async function save(term, figures, { bill = false } = {}) {
  const res = resOf();
  await bm.saveMonthlyStatement(
    {
      realm: { _id: REALM, locale: 'el' },
      params: { id: BUILDING },
      body: {
        term: String(term),
        expenses: figures.map(([expenseId, amount]) => ({ expenseId, amount })),
        ...(bill ? { onlyPosted: true } : {})
      },
      ...(bill ? { user: { type: 'service' } } : {})
    },
    res
  );
  expect(res.code).toBe(200);
}
// Three flats of `th` thousandths, ΔΟΚΙΜΗ ΑΛΦΑ on Δ1, ΔΟΚΙΜΗ ΒΗΤΑ on Δ2, Δ3 empty (its owner pays)
async function setup({
  th = [333, 333, 333],
  tenants,
  thirdRented = false
} = {}) {
  const doc = new Building({
    _id: BUILDING,
    realmId: REALM,
    name: 'ΟΔΟΣ ΑΛΦΑ 5',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 5', city: 'ΑΘΗΝΑ', zipCode: '10001' },
    units: th.map((x, i) => ({
      atakNumber: `99970000${i}`,
      unitLabel: `Δ${i + 1}`,
      propertyId: P[i],
      isManaged: true,
      occupancyType: i === 2 && !thirdRented ? 'vacant' : 'rented',
      surface: 50,
      floor: i + 1,
      generalThousandths: x,
      heatingThousandths: x,
      elevatorThousandths: x,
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
    expenses: [
      expenseOf(POWER, 'Ρεύμα', 'electricity_common', 'general_thousandths'),
      expenseOf(WATER, 'Νερό', 'water_common', 'equal')
    ],
    ownerMonthlyExpenses: []
  });
  doc.save = async () => {
    state.saves += 1;
    return doc;
  };
  state.building = doc;
  state.bills = [];
  state.tenants = tenants || [
    tenant(TA, 'ΔΟΚΙΜΗ ΑΛΦΑ', 0),
    tenant(TB, 'ΔΟΚΙΜΗ ΒΗΤΑ', 1)
  ];
  await price();
}
// The thousandths edited (the unit's form): the units' weights, then the rents re-priced
async function weights(th) {
  state.building.units.forEach((u, i) => {
    u.generalThousandths = th[i];
    u.heatingThousandths = th[i];
    u.elevatorThousandths = th[i];
  });
  await price();
}
const rowsOf = (term) =>
  copy(
    state.building
      .toObject()
      .units.map((u) => u.monthlyCharges.filter((c) => c.term === term))
  );
const differenceLines = () =>
  state.tenants.flatMap((t) =>
    t.rents.flatMap((r) =>
      (r.buildingCharges || [])
        .filter((l) => l.followsShare === true)
        .map((l) => [
          t.name,
          r.term,
          l.expenseId === POWER ? 'Ρεύμα' : 'Νερό',
          l.amount,
          l.forTerm
        ])
    )
  );
const closedRents = () =>
  copy(
    state.tenants.map((t) =>
      t.rents.filter((r) =>
        Contract.isClosedRent(r, Contract.currentTermOf('months'))
      )
    )
  );
// The scan: for every key (flat, expense, month) of a closed month of a tenant who has an open
// rent, and that his closed rents hold in a MARKED line (priced from a row, or a difference: what
// the engine follows), what the marked lines of all his rents hold for it = the flat's rows of it
// today. (A fixed expense priced live has no row and no mark: it is not followed.)
const cents = (v) => Math.round((Number(v) || 0) * 100);
const marked = (l) => l.fromRow === true || l.followsShare === true;
function scanPerKey() {
  const wrong = [];
  const current = Contract.currentTermOf('months');
  for (const t of state.tenants) {
    if (!t.rents.some((r) => !Contract.isClosedRent(r, current))) continue;
    const closed = t.rents.filter((r) => Contract.isClosedRent(r, current));
    for (const p of t.properties) {
      const unit = state.building.units.find(
        (u) => u.propertyId === p.propertyId
      );
      const from =
        Number(String(p.entryDate).slice(0, 7).replace('-', '')) * 10000 + 100;
      for (const r of closed) {
        const m = r.term;
        if (m < from) continue; // the window does not hold the month: not followed
        for (const e of [POWER, WATER]) {
          const ofKey = (x) =>
            (x.buildingCharges || []).filter(
              (l) =>
                marked(l) &&
                l.propertyId === p.propertyId &&
                l.expenseId === e &&
                (l.forTerm ?? x.term) === m
            );
          if (!closed.some((x) => ofKey(x).length)) continue;
          const rows = unit.monthlyCharges
            .filter((c) => c.term === m && String(c.expenseId) === e)
            .reduce((s, c) => s + cents(c.amount), 0);
          const held = t.rents
            .flatMap(ofKey)
            .reduce((s, l) => s + cents(l.amount), 0);
          if (rows !== held)
            wrong.push(
              `${t.name} ${e === POWER ? 'Ρεύμα' : 'Νερό'} ${m}: rows ${rows} held ${held}`
            );
        }
      }
    }
  }
  return wrong;
}

// The rows of an expense split `figure` over the weights `th`: they add up to it, and each is
// within a cent of its exact part
const splitOk = (rows, e, figure, th) => {
  const of = rows.map((u) =>
    u.filter((c) => c.expenseId === e).map((c) => c.amount)
  );
  const all = th.reduce((s, x) => s + x, 0);
  return (
    of.every((x) => x.length === 1) &&
    cents(of.reduce((s, x) => s + x[0], 0)) === cents(figure) &&
    of.every((x, i) => Math.abs(x[0] - (figure * th[i]) / all) <= 0.01)
  );
};
// a flat's electricity row after − before
const rowDiff = (before, after, i) => {
  const one = (rows) =>
    rows[i].filter((c) => c.expenseId === POWER)[0]?.amount || 0;
  return (cents(one(after)) - cents(one(before))) / 100;
};

// November (100,01 € of electricity on 333/333/333‰, 29,99 € of water split equally) saved and
// paid by both tenants; December saved and left open
async function novemberPaid(options) {
  await setup(options);
  clockAt(NOV);
  await save(NOV, [
    [POWER, 100.01],
    [WATER, 29.99]
  ]);
  await pay(TA, NOV);
  await pay(TB, NOV);
  clockAt(DEC);
  await price();
  await save(DEC, [
    [POWER, 100.01],
    [WATER, 29.99]
  ]);
}

describe('must-hold 1 — the reviewer’s case: the same figure saved again moves nothing', () => {
  it('the thousandths edited to 300/367/333, November saved again with 100,01 €: November’s rows byte for byte as stored, no line on any rent', async () => {
    await novemberPaid();
    const rows = rowsOf(NOV);
    expect(splitOk(rows, POWER, 100.01, [333, 333, 333])).toBe(true);
    const closed = closedRents();
    await weights([300, 367, 333]);
    await save(NOV, [
      [POWER, 100.01],
      [WATER, 29.99]
    ]);
    expect(rowsOf(NOV)).toEqual(rows);
    expect(differenceLines()).toEqual([]);
    expect(closedRents()).toEqual(closed);
    expect(scanPerKey()).toEqual([]);
  });
  it('the method changed (electricity on 400/350/250‰ now split equally), November saved again: nothing moves', async () => {
    await novemberPaid({ th: [400, 350, 250] });
    const rows = rowsOf(NOV);
    state.building.expenses.id(POWER).allocationMethod = 'equal';
    await price();
    await save(NOV, [
      [POWER, 100.01],
      [WATER, 29.99]
    ]);
    expect(rowsOf(NOV)).toEqual(rows);
    expect(differenceLines()).toEqual([]);
  });
  it('the rows posted in the other order, a figure as text: nothing moves', async () => {
    await novemberPaid();
    const rows = rowsOf(NOV);
    await weights([300, 367, 333]);
    await save(NOV, [
      [WATER, '29.99'],
      [POWER, '100.01']
    ]);
    expect(rowsOf(NOV)).toEqual(rows);
    expect(differenceLines()).toEqual([]);
  });
});

describe('must-hold 2 — case D corrected: a unit’s dates corrected after its month was paid', () => {
  it('ΔΟΚΙΜΗ ΒΗΤΑ rents Δ2 and Δ3 (water split equally: 2 parties); his entry on Δ3 corrected to December, November saved again with the same figures: NO line for anyone (re-split, Δ3 would be a third party in November and ΔΟΚΙΜΗ ΑΛΦΑ’s water would fall: the engine’s case D had «+5» for the other tenant)', async () => {
    const b = tenant(TB, 'ΔΟΚΙΜΗ ΒΗΤΑ', 1);
    b.properties.push({ ...tenant(TB, 'ΔΟΚΙΜΗ ΒΗΤΑ', 2).properties[0] });
    await novemberPaid({
      thirdRented: true,
      tenants: [tenant(TA, 'ΔΟΚΙΜΗ ΑΛΦΑ', 0), b]
    });
    const rows = rowsOf(NOV);
    state.tenants[1].properties[1].entryDate = '2026-12-01T00:00:00.000Z';
    await price();
    await save(NOV, [
      [POWER, 100.01],
      [WATER, 29.99]
    ]);
    expect(rowsOf(NOV)).toEqual(rows);
    expect(differenceLines()).toEqual([]);
  });
});

describe('must-hold 3 — a real change still follows, split on the present weights', () => {
  it('November 100,01 → 116,01 after the thousandths were edited: the rows rebuilt on 300/367/333, the differences on December', async () => {
    await novemberPaid();
    const before = rowsOf(NOV);
    await weights([300, 367, 333]);
    await save(NOV, [
      [POWER, 116.01],
      [WATER, 29.99]
    ]);
    const after = rowsOf(NOV);
    expect(splitOk(after, POWER, 116.01, [300, 367, 333])).toBe(true);
    // each tenant: his flat's row now − the row his paid November was billed from; water
    // unchanged and kept as stored
    expect(differenceLines()).toEqual([
      ['ΔΟΚΙΜΗ ΑΛΦΑ', DEC, 'Ρεύμα', rowDiff(before, after, 0), NOV],
      ['ΔΟΚΙΜΗ ΒΗΤΑ', DEC, 'Ρεύμα', rowDiff(before, after, 1), NOV]
    ]);
    expect(
      rowsOf(NOV).map((u) => u.filter((c) => c.expenseId === WATER))
    ).toEqual(before.map((u) => u.filter((c) => c.expenseId === WATER)));
    expect(scanPerKey()).toEqual([]);
  });
  it('a second bill (the bill bridge: 100,01 + 50,00) and its take-back: followed, then given back', async () => {
    await novemberPaid();
    const before = rowsOf(NOV);
    await save(NOV, [[POWER, 150.01]], { bill: true });
    const after = rowsOf(NOV);
    expect(splitOk(after, POWER, 150.01, [333, 333, 333])).toBe(true);
    expect(differenceLines()).toEqual([
      ['ΔΟΚΙΜΗ ΑΛΦΑ', DEC, 'Ρεύμα', rowDiff(before, after, 0), NOV],
      ['ΔΟΚΙΜΗ ΒΗΤΑ', DEC, 'Ρεύμα', rowDiff(before, after, 1), NOV]
    ]);
    expect(scanPerKey()).toEqual([]);
    await save(NOV, [[POWER, 100.01]], { bill: true });
    expect(differenceLines()).toEqual([]);
    expect(scanPerKey()).toEqual([]);
  });
});

describe('must-hold 4 — a month nobody has paid is re-split as on the main branch', () => {
  it('December (open) 100,01 € on 333/333/333, the thousandths edited, December saved again: its rows on 300/367/333, ids kept; the open rents follow', async () => {
    await novemberPaid();
    const before = rowsOf(DEC);
    await weights([300, 367, 333]);
    await save(DEC, [
      [POWER, 100.01],
      [WATER, 29.99]
    ]);
    const after = rowsOf(DEC);
    expect(splitOk(after, POWER, 100.01, [300, 367, 333])).toBe(true);
    expect(
      after.flatMap((u) =>
        u.filter((c) => c.expenseId === POWER).map((c) => c.inputAmount)
      )
    ).toEqual([100.01, 100.01, 100.01]);
    // the main branch's rebuild keeps each share's `_id` (statementRowIdentity)
    expect(after.map((u) => u.map((c) => c._id))).toEqual(
      before.map((u) => u.map((c) => c._id))
    );
    const dec = (tid) =>
      state.tenants
        .find((t) => t._id === tid)
        .rents.find((r) => r.term === DEC)
        .buildingCharges.filter((l) => l.expenseId === POWER)
        .map((l) => l.amount);
    const powerRow = (i) =>
      after[i].filter((c) => c.expenseId === POWER).map((c) => c.amount);
    expect([dec(TA), dec(TB)]).toEqual([powerRow(0), powerRow(1)]);
    expect(differenceLines()).toEqual([]);
  });
});

// ── REPAIR 2: nothing but a posted, different figure may touch a paid month's rows ──────────
// December: Ρεύμα 100 € and Νερό 20 €, typed and paid by both tenants; the clock in January
async function decemberPaid() {
  await setup();
  clockAt(DEC);
  await save(DEC, [
    [POWER, 100],
    [WATER, 20]
  ]);
  await pay(TA, DEC);
  await pay(TB, DEC);
  clockAt(JAN);
  await price();
}
// the expense's form, saved (what it stores), then the rents re-priced as its save does
async function editExpense(e, changes) {
  Object.assign(state.building.expenses.id(e), changes);
  await price();
}
const powerOfJanuary = () =>
  state.tenants.map((t) =>
    t.rents
      .find((r) => r.term === JAN)
      .buildingCharges.filter((l) => l.expenseId === POWER)
      .map((l) => [l.amount, l.forTerm ?? null])
  );

describe('repair 2, must-hold 1 — the reviewer’s second case', () => {
  it('Ρεύμα made fixed, 5 €, from January («Χρέωση μόνο από τον τρέχοντα μήνα»); December’s panel saved with Νερό alone, unchanged: December’s Ρεύμα row byte for byte, NO line, January holds its 5 € alone', async () => {
    await decemberPaid();
    const rows = rowsOf(DEC);
    await editExpense(POWER, { isVariable: false, amount: 5, startTerm: JAN });
    await save(DEC, [[WATER, 20]]);
    expect(rowsOf(DEC)).toEqual(rows);
    expect(differenceLines()).toEqual([]);
    // the fixed 5 € split on 333/333/333: each tenant's share of January, nothing for December
    const jan = powerOfJanuary();
    expect(jan.map((x) => x.length)).toEqual([1, 1]);
    expect(
      jan.every(
        ([[amount, forTerm]]) =>
          amount > 1.6 && amount < 1.7 && forTerm === null
      )
    ).toBe(true);
    expect(scanPerKey()).toEqual([]);
  });
});

describe('repair 2, must-hold 2 — its neighbours: no row of a paid key changes, no line', () => {
  it('Ρεύμα ended in November (before the paid December), December saved with Νερό alone', async () => {
    await decemberPaid();
    const rows = rowsOf(DEC);
    await editExpense(POWER, { endTerm: NOV });
    await save(DEC, [[WATER, 20]]);
    expect(rowsOf(DEC)).toEqual(rows);
    expect(differenceLines()).toEqual([]);
  });
  it('Ρεύμα made fixed (from its first month) and back to variable; December saved each time as the panel posts it', async () => {
    await decemberPaid();
    const rows = rowsOf(DEC);
    await editExpense(POWER, { isVariable: false, amount: 5 });
    await save(DEC, [[WATER, 20]]);
    expect(rowsOf(DEC)).toEqual(rows);
    expect(differenceLines()).toEqual([]);
    await editExpense(POWER, { isVariable: true, amount: 0 });
    await save(DEC, [
      [POWER, 100],
      [WATER, 20]
    ]);
    expect(rowsOf(DEC)).toEqual(rows);
    expect(differenceLines()).toEqual([]);
  });
  it('December’s panel saved with NO expense posted, and with each one alone', async () => {
    await decemberPaid();
    const rows = rowsOf(DEC);
    await editExpense(POWER, { startTerm: JAN });
    await editExpense(WATER, { endTerm: NOV });
    for (const posted of [[], [[POWER, 100]], [[WATER, 20]]]) {
      await save(DEC, posted);
      expect(rowsOf(DEC)).toEqual(rows);
      expect(differenceLines()).toEqual([]);
    }
  });
});

describe('repair 2, must-hold 3 — what must still move', () => {
  it('a different figure for Ρεύμα, not in force for December any more (80 €): rebuilt, −20 followed', async () => {
    await decemberPaid();
    const before = rowsOf(DEC);
    await editExpense(POWER, { isVariable: false, amount: 5, startTerm: JAN });
    await save(DEC, [
      [POWER, 80],
      [WATER, 20]
    ]);
    const after = rowsOf(DEC);
    // the main branch's save: an expense not in force has no share this month, its rows go
    const powerRows = after.flatMap((u) =>
      u.filter((c) => c.expenseId === POWER)
    );
    const lines = differenceLines();
    // what moves is what the rows changed by, per tenant (row after − row before)
    expect(lines).toEqual(
      [0, 1]
        .map((i) => [
          ['ΔΟΚΙΜΗ ΑΛΦΑ', 'ΔΟΚΙΜΗ ΒΗΤΑ'][i],
          JAN,
          'Ρεύμα',
          rowDiff(before, after, i),
          DEC
        ])
        .filter((l) => l[3] !== 0)
    );
    expect(
      powerRows.length === 0 || splitOk(after, POWER, 80, [333, 333, 333])
    ).toBe(true);
    expect(scanPerKey()).toEqual([]);
  });
  it('0 posted for Ρεύμα in force: its rows go, each tenant’s December share given back', async () => {
    await decemberPaid();
    const before = rowsOf(DEC);
    await save(DEC, [
      [POWER, 0],
      [WATER, 20]
    ]);
    expect(
      rowsOf(DEC).flatMap((u) => u.filter((c) => c.expenseId === POWER))
    ).toEqual([]);
    expect(differenceLines()).toEqual([
      ['ΔΟΚΙΜΗ ΑΛΦΑ', JAN, 'Ρεύμα', rowDiff(before, rowsOf(DEC), 0), DEC],
      ['ΔΟΚΙΜΗ ΒΗΤΑ', JAN, 'Ρεύμα', rowDiff(before, rowsOf(DEC), 1), DEC]
    ]);
    expect(differenceLines().every((l) => l[3] < 0)).toBe(true);
    expect(scanPerKey()).toEqual([]);
  });
});

describe('repair 2, must-hold 4 — a month nobody has paid: as on the main branch', () => {
  it('December (open) typed 100 + 20; Ρεύμα from January; December saved with Νερό alone: Ρεύμα’s rows cleared, the open rents lose it', async () => {
    await setup();
    clockAt(DEC);
    await save(DEC, [
      [POWER, 100],
      [WATER, 20]
    ]);
    await editExpense(POWER, { startTerm: JAN });
    await save(DEC, [[WATER, 20]]);
    // literal rows: Νερό alone, 20 € split equally over the three flats
    expect(
      rowsOf(DEC).map((u) =>
        u.map((c) => [c.expenseId === POWER ? 'Ρεύμα' : 'Νερό', c.inputAmount])
      )
    ).toEqual([[['Νερό', 20]], [['Νερό', 20]], [['Νερό', 20]]]);
    const dec = state.tenants.map((t) =>
      t.rents
        .find((r) => r.term === DEC)
        .buildingCharges.filter((l) => l.expenseId === POWER)
    );
    expect(dec).toEqual([[], []]);
    expect(differenceLines()).toEqual([]);
  });
});

describe('must-hold 5 — 400 random histories through the real save', () => {
  it('figures typed and changed, the thousandths, the method, the dates and the kind (variable ↔ fixed) edited, months saved again unchanged with all, some or none of their expenses, months paid, the clock run: after every step the scan holds per key and no closed month changes', async () => {
    const count = {
      steps: 0,
      resaves: 0,
      closedResaves: 0,
      edits: 0,
      changes: 0,
      subsets: 0,
      dates: 0,
      kinds: 0,
      followed: 0
    };
    const bad = [];
    for (let n = 0; n < 400; n++) {
      let seed = 104729 * (n + 1);
      const rnd = () =>
        (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
      const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
      clockAt(OCT);
      await setup({
        th: [pick([300, 333, 400]), pick([333, 350, 367]), pick([250, 333])]
      });
      const figure = (term, e) => {
        const row = state.building.units
          .flatMap((u) => u.monthlyCharges)
          .find((c) => c.term === term && String(c.expenseId) === e);
        return row ? row.inputAmount : 0;
      };
      const months = [OCT, NOV, DEC, JAN, FEB];
      let today = 0;
      const trail = [];
      // each new month gets its figures, as the landlord types them
      const typeTheMonth = (m) =>
        save(m, [
          [POWER, pick([20, 45.5, 100.01])],
          [WATER, pick([0, 29.99, 45.5])]
        ]);
      await typeTheMonth(OCT);
      for (let step = 0; step < 10; step++) {
        const current = months[today];
        const closedBefore = closedRents();
        const linesBefore = JSON.stringify(differenceLines());
        // the (month, expense) that a closed rent holds in a marked line, and their rows
        const held = [
          ...new Set(
            closedBefore.flatMap((rents) =>
              rents.flatMap((x) =>
                (x.buildingCharges || [])
                  .filter((l) => marked(l) && l.expenseId)
                  .map((l) => `${l.forTerm ?? x.term}|${l.expenseId}`)
              )
            )
          )
        ];
        const heldRows = () =>
          JSON.stringify(
            held.map((k) => {
              const [m, e] = k.split('|');
              return rowsOf(Number(m))
                .flat()
                .filter((c) => String(c.expenseId) === e)
                .sort((x, y) => String(x._id).localeCompare(String(y._id)));
            })
          );
        const rowsBefore = heldRows();
        const r = rnd();
        // the expenses a save posts: both, one, or none (the panel posts the variable ones in
        // force; a bill's save its own)
        const posted = () =>
          pick([[POWER, WATER], [POWER, WATER], [POWER], [WATER], []]);
        if (r < 0.18) {
          const m = pick(months.slice(0, today + 1));
          const e = pick([POWER, WATER]);
          const f = pick([0, 20, 45.5, 100.01, 116.01]);
          const others = posted().filter((x) => x !== e);
          await save(m, [[e, f], ...others.map((x) => [x, figure(m, x)])]);
          trail.push(`${String(m).slice(4, 6)}${e === POWER ? 'P' : 'W'}=${f}`);
          count.changes++;
        } else if (r < 0.38) {
          const m = pick(months.slice(0, today + 1));
          const which = posted();
          await save(
            m,
            which.map((x) => [x, figure(m, x)])
          );
          trail.push(
            `resave${String(m).slice(4, 6)}${which.length === 2 ? '' : `[${which.map((x) => (x === POWER ? 'P' : 'W')).join('')}]`}`
          );
          count.resaves++;
          if (which.length < 2) count.subsets++;
          if (
            closedBefore.some((rents) => rents.some((x) => x.term === m)) &&
            rowsOf(m).some((u) => u.length)
          )
            count.closedResaves++;
        } else if (r < 0.48) {
          await weights([
            pick([300, 333, 400]),
            pick([333, 350, 367]),
            pick([250, 333])
          ]);
          trail.push('weights');
          count.edits++;
        } else if (r < 0.52) {
          const exp = state.building.expenses.id(POWER);
          exp.allocationMethod =
            exp.allocationMethod === 'equal' ? 'general_thousandths' : 'equal';
          await price();
          trail.push('method');
          count.edits++;
        } else if (r < 0.62) {
          // the expense's dates edited: it starts later, or ends earlier, or back as it was
          const e = pick([POWER, WATER]);
          const exp = state.building.expenses.id(e);
          const how = pick(['start', 'end', 'back']);
          if (how === 'start') exp.startTerm = pick([NOV, DEC, JAN, FEB]);
          else if (how === 'end') exp.endTerm = pick([OCT, NOV, DEC]);
          else {
            exp.startTerm = 2026090100;
            exp.endTerm = undefined;
          }
          await price();
          trail.push(`dates${e === POWER ? 'P' : 'W'}-${how}`);
          count.edits++;
          count.dates++;
        } else if (r < 0.67) {
          // variable ↔ fixed (5 € a month)
          const exp = state.building.expenses.id(POWER);
          if (exp.isVariable === false) {
            exp.isVariable = true;
            exp.amount = 0;
          } else {
            exp.isVariable = false;
            exp.amount = 5;
          }
          await price();
          trail.push('kind');
          count.edits++;
          count.kinds++;
        } else if (r < 0.86) {
          const tid = pick([TA, TB]);
          await pay(tid, current);
          trail.push(`pay${tid === TA ? 'A' : 'B'}`);
        } else if (today < months.length - 1) {
          today++;
          clockAt(months[today]);
          await price();
          await typeTheMonth(months[today]);
          trail.push('month');
        }
        count.steps++;
        const where = `#${n}.${step} ${trail.join(' ')}`;
        const wrong = scanPerKey();
        if (wrong.length && bad.length < 6) bad.push(`${where}: ${wrong[0]}`);
        // ONLY A CHANGED FIGURE MOVES MONEY: a month saved again with its figures, the thousandths
        // or the method edited, a payment, the clock: no difference line is written or changed
        const kind = trail[trail.length - 1] || '';
        if (
          /^(resave|weights|method|dates|kind|pay)/.test(kind) &&
          JSON.stringify(differenceLines()) !== linesBefore &&
          bad.length < 6
        )
          bad.push(`moved ${where}: ${JSON.stringify(differenceLines())}`);
        // A PAID MONTH KEEPS WHAT IT WAS BILLED FROM: the rows of an expense and month that a closed
        // rent holds in a marked line change only when a figure is posted for it
        if (!/^\d/.test(kind) && heldRows() !== rowsBefore && bad.length < 6)
          bad.push(`re-split ${where}`);
        // a month that was closed before the step is the same after it
        const now = state.tenants.map((t) => t.rents);
        closedBefore.forEach((rents, i) =>
          rents.forEach((was) => {
            const is = now[i].find((x) => x.term === was.term);
            if (JSON.stringify(is) !== JSON.stringify(was) && bad.length < 6)
              bad.push(`frozen ${where} ${was.term}`);
          })
        );
        count.followed += differenceLines().length > 0 ? 1 : 0;
      }
    }
    process.stdout.write(
      `paid month keeps its split, random: ${JSON.stringify(count)}\n`
    );
    expect(bad).toEqual([]);
    expect(count.resaves).toBeGreaterThan(400);
    expect(count.edits).toBeGreaterThan(400);
    expect(count.closedResaves).toBeGreaterThan(200);
    expect(count.followed).toBeGreaterThan(100);
    expect(count.subsets).toBeGreaterThan(200);
    expect(count.dates).toBeGreaterThan(200);
    expect(count.kinds).toBeGreaterThan(100);
  }, 600000);
});
