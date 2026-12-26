/* eslint-env node, jest */
/**
 * «Τερματισμός από τον τρέχοντα μήνα» ends an expense AFTER what is recorded (ORDER ENDEXP, B4).
 *
 * The soft end set the end month to last month and nothing else: a figure already typed (or a
 * bill) for this month stayed charged, and the expense left this month's panel, so the figure
 * could no longer be changed. The owner decided: never delete what is recorded; end after it.
 *   R1  the ending touches no unit row, owner row, rent line or bill;
 *   R2  the end month is the latest month, at or after the organisation's current one, that holds
 *       a unit row or a bill of the expense (any status; a month stored as text counts); none →
 *       the month before the current one, as before;
 *   R3  ending again never moves an existing end later; an earlier one is allowed;
 *   R4  the dialog is told which month first (`expenseEnding`): what the ending would do.
 * On the real managers, the real rent engine and the real Building model; the database stood
 * in for (its Bill find compares a number with a number only, as Mongo does). Synthetic data
 * only, round amounts.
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
// What the dialog is told before the choice
async function ending() {
  const res = resOf();
  await bm.expenseEnding(
    {
      realm: { _id: REALM, locale: 'el' },
      params: { id: BUILDING, expenseId: EXP },
      query: {}
    },
    res
  );
  return res.body;
}
// Everything stored the ending may not touch: every unit row, owner row, rent and bill.
const recorded = () => {
  const b = state.building.toObject();
  return copy({
    unitRows: b.units.map((u) => u.monthlyCharges),
    ownerRows: b.ownerMonthlyExpenses,
    rents: state.tenants.map((t) => t.rents),
    bills: state.bills
  });
};
const endTerm = () => state.building.expenses.id(EXP).endTerm;

// The dialog's read, then the ending; the end month, and — unless the ending is meant to stop the
// expense now — every unit row, owner row, rent and bill exactly as before. The read is checked
// last, so a test says first what the ending did.
async function endAndCheck(want, last, { untouched = true } = {}) {
  const before = recorded();
  const told = await ending().catch((e) => `no read: ${e.message}`);
  const r = await end();
  expect(r.code).toBe(200);
  expect(endTerm()).toBe(want);
  if (untouched) expect(recorded()).toEqual(before);
  else expect(recorded().unitRows).toEqual(before.unitRows);
  expect(recorded().bills).toEqual(before.bills);
  expect(state.billWrites).toBe(0);
  expect(told).toEqual({ endTerm: want, last });
}

describe('R1 + R2 — the end month follows what is recorded at or after this month; nothing recorded changes', () => {
  it('B4: 90 € typed for December → ends in December (stops from January)', async () => {
    await setup();
    expect(linesOf(TA, DEC)).toEqual([30]);
    expect(linesOf(TB, DEC)).toEqual([30]);
    await endAndCheck(DEC, DEC);
    expect(linesOf(TA, DEC)).toEqual([30]);
    expect(linesOf(TB, DEC)).toEqual([30]);
  });

  it('nothing recorded this month — a standing 100 € expense: as before, it ends last month and stops now', async () => {
    await setup({
      expense: garden({ amount: 100, isVariable: false }),
      typed: []
    });
    expect(linesOf(TA, DEC)).toEqual([33.33]);
    await endAndCheck(NOV, null, { untouched: false });
    expect(linesOf(TA, DEC)).toEqual([]);
  });

  it('nothing recorded this month — a variable expense with no figure: ends last month', async () => {
    await setup({ typed: [] });
    await endAndCheck(NOV, null);
  });

  it('a month before this one holds a figure: it does not count (ends last month)', async () => {
    await setup({ typed: [OCT, NOV] });
    await endAndCheck(NOV, null);
  });

  it.each([
    ['unpaid', { status: 'pending' }],
    [
      'paid with a receipt',
      {
        status: 'paid',
        paymentDate: '2026-12-10T00:00:00.000Z',
        receipts: [{ amount: 90, date: '2026-12-10T00:00:00.000Z' }]
      }
    ]
  ])(
    'a bill of December (%s) and no row: goes through, ends in December, the bill as it was',
    async (_label, bill) => {
      await setup({ typed: [], bills: [{ term: DEC, ...bill }] });
      await endAndCheck(DEC, DEC);
    }
  );

  it('a row in a LATER month (February): ends in February', async () => {
    await setup({ typed: [DEC, FEB] });
    await endAndCheck(FEB, FEB);
  });

  it('a bill in a LATER month (January) beside December’s row: ends in January', async () => {
    await setup({ typed: [DEC], bills: [{ term: JAN }] });
    await endAndCheck(JAN, JAN);
  });

  it('a bill whose month is stored as text (a restored backup) counts', async () => {
    await setup({ typed: [], bills: [{ term: String(JAN) }] });
    await endAndCheck(JAN, JAN);
  });

  it('a bill of another expense does not count', async () => {
    await setup({
      typed: [],
      bills: [{ term: JAN, expenseId: 'aaaaaaaaaaaaaaaaaaaae999' }]
    });
    await endAndCheck(NOV, null);
  });

  it('on the 1st of January in Athens (still 31/12 in UTC), January is this month', async () => {
    jest.setSystemTime(new Date('2026-12-31T22:30:00Z'));
    await setup({ typed: [DEC] });
    // December is last month now: its figure does not hold the expense
    await endAndCheck(DEC, null);
  });
});

describe('R3 — ending again never moves the end later', () => {
  it('ended in December (a figure), ended again in January: the end stays December', async () => {
    await setup();
    await end();
    expect(endTerm()).toBe(DEC);
    jest.setSystemTime(new Date('2027-01-15T10:00:00Z'));
    await endAndCheck(DEC, null);
  });

  it('ended with nothing recorded (November), ended again a month later: stays November', async () => {
    await setup({ typed: [] });
    await end();
    expect(endTerm()).toBe(NOV);
    jest.setSystemTime(new Date('2027-01-15T10:00:00Z'));
    await endAndCheck(NOV, null);
  });

  it('an ended expense whose later month holds a row (made since) is not given that later end', async () => {
    await setup({ typed: [], expense: garden({ endTerm: NOV }) });
    // a row of December, written after the ending (a restore, a direct write)
    for (const u of state.building.units)
      u.monthlyCharges.push({
        term: DEC,
        expenseId: EXP,
        amount: 30,
        inputAmount: 90,
        description: 'Κήπος'
      });
    await price();
    await endAndCheck(NOV, null);
  });

  it('ended with a figure, the figure emptied, ended again: the end moves one month earlier', async () => {
    await setup();
    await end();
    expect(endTerm()).toBe(DEC);
    // the panel saves December with the box emptied: its rows go, as the statement does
    const res = resOf();
    await bm.saveMonthlyStatement(
      {
        realm: { _id: REALM, locale: 'el' },
        params: { id: BUILDING },
        body: { term: String(DEC), expenses: [{ expenseId: EXP, amount: '' }] }
      },
      res
    );
    expect(res.code).toBe(200);
    expect(
      state.building.units.flatMap((u) =>
        u.monthlyCharges.filter((c) => c.term === DEC)
      )
    ).toEqual([]);
    await endAndCheck(NOV, null);
  });

  it('an end further away than what is recorded is brought earlier', async () => {
    await setup({ typed: [DEC], expense: garden({ endTerm: FEB }) });
    await endAndCheck(DEC, DEC);
  });
});

describe('must-hold 6 — the other shapes: nothing removed, nothing re-priced', () => {
  it('a one-off of December with its figure typed: ends in December; its charge as it was', async () => {
    await setup({ expense: garden({ isRecurring: false, startTerm: DEC }) });
    await endAndCheck(DEC, DEC);
    expect(linesOf(TA, DEC)).toEqual([30]);
  });

  it('a one-off of December at 90 € with nothing typed: ends last month, and its charge is still on the rents (a one-off ignores the end)', async () => {
    await setup({
      expense: garden({
        isRecurring: false,
        isVariable: false,
        amount: 90,
        startTerm: DEC
      }),
      typed: []
    });
    expect(linesOf(TA, DEC)).toEqual([30]);
    await endAndCheck(NOV, null);
    expect(linesOf(TA, DEC)).toEqual([30]);
  });

  it('an expense that starts in February with a row there: ends in February; nothing changes', async () => {
    await setup({ expense: garden({ startTerm: FEB }), typed: [FEB] });
    await endAndCheck(FEB, FEB);
  });

  it('an expense that starts in February with nothing recorded: ends before it starts (never charged)', async () => {
    await setup({ expense: garden({ startTerm: FEB }), typed: [] });
    await endAndCheck(NOV, null);
  });

  it('«Οριστική διαγραφή» is as it was: the rows and the bill go', async () => {
    await setup({ typed: [DEC], bills: [{ term: DEC }] });
    const r = await end('hard');
    expect(r.code).toBe(200);
    expect(state.building.expenses.length).toBe(0);
    expect(
      state.building.units.flatMap((u) => u.monthlyCharges.toObject())
    ).toEqual([]);
    expect(state.billWrites).toBe(1);
  });
});
