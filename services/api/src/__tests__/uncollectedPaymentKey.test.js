/* eslint-env node, jest */
/**
 * A cover payment pressed twice after a lost answer is recorded ONCE (order COVER-KEY).
 *
 * «Καταβολή κάλυψης» sends a key (`txnId`) with each submit, and `addUncollectedPayment` looked for
 * it among the stored rows to answer a replay with `alreadyRecorded` — but the rows it appended
 * never carried it, so a second press after a lost answer appended the payment again (the
 * endpoint is append-only: no screen takes a row back). Now every row of a keyed submit stores
 * the key.
 *
 * On the real manager and the real Building model; the database is stood in for: the building is
 * kept as a stored document, every `findOne` hydrates a fresh copy of it, and `save` refuses a copy
 * whose version is no longer the stored one (as `optimisticConcurrency` makes Mongo refuse it) —
 * so two requests read before either saves behave as two real ones. Synthetic data, round amounts.
 */
import { jest } from '@jest/globals';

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
const BUILDING = 'aaaaaaaaaaaaaaaaaaaac401';
const P1 = 'aaaaaaaaaaaaaaaaaaaad401';
const P2 = 'aaaaaaaaaaaaaaaaaaaad402';
const NOV = 2026110100;
const DEC = 2026120100;
const KEY = 'unc-0123456789abcdef';
const OTHER = 'unc-fedcba9876543210';

const copy = (v) => JSON.parse(JSON.stringify(v));
const state = { stored: null, saves: 0, gate: null, logs: [] };
let Building;
let bm;

const query = (get) => {
  const p = Promise.resolve().then(get);
  p.lean = async () => copy(await get());
  p.select = () => query(get);
  p.sort = () => query(get);
  return p;
};
// a fresh document of what is stored now, whose save is refused once the stored version moved on
const loaded = () => {
  const doc = Building.hydrate(copy(state.stored));
  doc.save = async () => {
    if (doc.__v !== state.stored.__v) {
      const e = new Error('No matching document found');
      e.name = 'VersionError';
      throw e;
    }
    const next = copy(doc.toObject());
    next.__v = state.stored.__v + 1;
    state.stored = next;
    state.saves += 1;
    return doc;
  };
  return doc;
};
// `gate`: n requests read the building before any of them goes on (requests «at the same time»)
const findBuilding = async () => {
  const doc = loaded();
  if (state.gate) {
    const g = state.gate;
    g.arrived += 1;
    if (g.arrived >= g.n) g.open();
    await g.opened;
  }
  return doc;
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
  const log = (...a) => state.logs.push(a.map(String).join(' '));
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Building: Object.assign(function () {}, {
        findOne: () => query(findBuilding),
        find: () => query(() => [copy(state.stored)]),
        findOneAndUpdate: (q, u) =>
          query(() => {
            Object.assign(state.stored, copy(u.$set || {}));
            return copy(state.stored);
          }),
        exists: async () => true
      }),
      Property: {
        find: () =>
          query(() =>
            [P1, P2].map((_id, i) => ({
              _id,
              realmId: REALM,
              name: `Δ${i + 1}`
            }))
          ),
        findOne: () => query(() => null)
      },
      Tenant: {
        find: () => query(() => []),
        findOne: () => query(() => null)
      },
      Bill: {
        find: () => query(() => []),
        findOne: () => query(() => null),
        countDocuments: async () => 0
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
    logger: { info: log, error: log, warn: log, debug: log },
    ServiceError,
    OwnerStatement,
    ShareBasis,
    Pagination: {},
    Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) },
    Crypto: { encrypt: (v) => v, decrypt: (v) => v }
  }));
  bm = await import('../managers/buildingmanager.js');
});

// Two empty flats; a cleaning of 300 € in November and 200 € in December charged to nobody
// (the owner is not charged while a flat is empty): 500 € uncollected in the year.
function setup(rows = []) {
  const unit = (propertyId, i) => ({
    atakNumber: `99970040${i}`,
    unitLabel: `Δ${i + 1}`,
    propertyId,
    isManaged: true,
    occupancyType: 'vacant',
    surface: 50,
    floor: i + 1,
    generalThousandths: 500,
    heatingThousandths: 0,
    elevatorThousandths: 0,
    monthlyCharges: []
  });
  const expense = (term, amount) => ({
    name: 'Καθαριότητα',
    type: 'cleaning',
    amount,
    allocationMethod: 'general_thousandths',
    isRecurring: false,
    startTerm: term,
    endTerm: term,
    chargeOwnerWhenVacant: false
  });
  const doc = new Building({
    _id: BUILDING,
    realmId: REALM,
    name: 'ΟΔΟΣ ΑΛΦΑ 7',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 7', city: 'ΑΘΗΝΑ', zipCode: '10001' },
    units: [P1, P2].map(unit),
    expenses: [expense(NOV, 300), expense(DEC, 200)],
    ownerMonthlyExpenses: [],
    uncollectedPayments: rows
  });
  state.stored = copy(doc.toObject());
  state.stored.__v = 0;
  state.saves = 0;
  state.gate = null;
  state.logs = [];
}

const resOf = () => {
  const res = { body: null, code: 200 };
  res.json = (b) => ((res.body = b), res);
  res.status = (c) => ((res.code = c), res);
  return res;
};
async function cover(body) {
  const res = resOf();
  try {
    await bm.addUncollectedPayment(
      {
        realm: { _id: REALM, locale: 'el' },
        params: { id: BUILDING },
        body: { term: DEC, date: '2026-12-15', reference: 'ΑΠ-1', ...body }
      },
      res
    );
  } catch (e) {
    return { code: e.status, body: { message: e.message } };
  }
  return res;
}
const rows = () =>
  state.stored.uncollectedPayments.map((p) => ({
    term: p.term,
    amount: p.amount,
    txnId: p.txnId
  }));
const figures = (res) => copy(res.body.uncollected);

describe('a keyed cover payment keeps its key', () => {
  it('the rows of a keyed submit store its key: 100 € lands on November', async () => {
    setup();
    const res = await cover({ amount: 100, txnId: KEY });
    expect(res.code).toBe(200);
    expect(res.body.alreadyRecorded).toBeUndefined();
    expect(rows()).toEqual([{ term: NOV, amount: 100, txnId: KEY }]);
    expect(figures(res)).toEqual({
      total: 500,
      paidTotal: 100,
      outstanding: 400
    });
  });

  it('spread over two months and a surplus: EVERY row of the submit carries the key', async () => {
    setup();
    const res = await cover({ amount: 600, txnId: KEY });
    expect(res.code).toBe(200);
    expect(rows()).toEqual([
      { term: NOV, amount: 300, txnId: KEY },
      { term: DEC, amount: 200, txnId: KEY },
      { term: DEC, amount: 100, txnId: KEY }
    ]);
  });

  it('the same submit again (a second press after a lost answer): nothing written, «alreadyRecorded», the figures of one press', async () => {
    setup();
    const first = await cover({ amount: 350, txnId: KEY });
    const stored = copy(state.stored);
    const saves = state.saves;
    const again = await cover({ amount: 350, txnId: KEY });
    expect(again.code).toBe(200);
    expect(again.body.alreadyRecorded).toBe(true);
    expect(state.saves).toBe(saves);
    expect(state.stored.uncollectedPayments).toEqual(
      stored.uncollectedPayments
    );
    expect(state.stored.__v).toBe(stored.__v);
    expect(rows()).toEqual([
      { term: NOV, amount: 300, txnId: KEY },
      { term: DEC, amount: 50, txnId: KEY }
    ]);
    expect(figures(again)).toEqual(figures(first));
    expect(figures(again)).toEqual({
      total: 500,
      paidTotal: 350,
      outstanding: 150
    });
  });

  it('a replay is known by its key whatever else it says (another amount, date, reference): nothing written', async () => {
    setup();
    await cover({ amount: 100, txnId: KEY });
    const again = await cover({
      amount: 200,
      date: '2026-12-16',
      reference: 'ΑΠ-2',
      txnId: KEY
    });
    expect(again.body.alreadyRecorded).toBe(true);
    expect(rows()).toEqual([{ term: NOV, amount: 100, txnId: KEY }]);
  });

  it('a submit with no key: as before, rows with no key, and a repeat appends again', async () => {
    setup();
    const a = await cover({ amount: 100 });
    const b = await cover({ amount: 100 });
    expect([a.code, b.code]).toEqual([200, 200]);
    expect(b.body.alreadyRecorded).toBeUndefined();
    expect(rows()).toEqual([
      { term: NOV, amount: 100, txnId: null },
      { term: NOV, amount: 100, txnId: null }
    ]);
  });

  it.each([['short'], ['has a space'], ['x'.repeat(81)], ['ΚΛΕΙΔΙ-ΕΛΛΗΝΙΚΑ']])(
    'a malformed key «%s» is refused with 422, nothing written',
    async (txnId) => {
      setup();
      const res = await cover({ amount: 100, txnId });
      expect(res.code).toBe(422);
      expect(rows()).toEqual([]);
    }
  );

  it('two genuine payments of the same amount on the same day, each with its own key: two payments', async () => {
    setup();
    const a = await cover({ amount: 100, txnId: KEY });
    const b = await cover({ amount: 100, txnId: OTHER });
    expect(a.body.alreadyRecorded).toBeUndefined();
    expect(b.body.alreadyRecorded).toBeUndefined();
    expect(rows()).toEqual([
      { term: NOV, amount: 100, txnId: KEY },
      { term: NOV, amount: 100, txnId: OTHER }
    ]);
    expect(figures(b)).toEqual({
      total: 500,
      paidTotal: 200,
      outstanding: 300
    });
  });

  it('a row stored before the key was kept (no key) is never taken for a keyed submit', async () => {
    setup([
      {
        term: NOV,
        amount: 100,
        date: new Date('2026-12-01'),
        reference: 'ΑΠ-1',
        txnId: null
      }
    ]);
    const res = await cover({ amount: 100, txnId: KEY });
    expect(res.body.alreadyRecorded).toBeUndefined();
    expect(rows()).toEqual([
      { term: NOV, amount: 100, txnId: null },
      { term: NOV, amount: 100, txnId: KEY }
    ]);
  });

  it('two requests with the same key at the same time: one payment stored, the other refused with 409, a third press «alreadyRecorded»', async () => {
    setup();
    let open;
    state.gate = { n: 2, arrived: 0, opened: new Promise((r) => (open = r)) };
    state.gate.open = open;
    const both = await Promise.all([
      cover({ amount: 100, txnId: KEY }),
      cover({ amount: 100, txnId: KEY })
    ]);
    state.gate = null;
    expect(both.map((r) => r.code).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.code === 409).body.message).toBe(
      'Το κτίριο τροποποιήθηκε από άλλο παράθυρο. Φορτώστε ξανά τη σελίδα και δοκιμάστε πάλι.'
    );
    expect(rows()).toEqual([{ term: NOV, amount: 100, txnId: KEY }]);
    const third = await cover({ amount: 100, txnId: KEY });
    expect(third.body.alreadyRecorded).toBe(true);
    expect(rows()).toEqual([{ term: NOV, amount: 100, txnId: KEY }]);
  });

  it('the key is never written to a log', async () => {
    setup();
    await cover({ amount: 100, txnId: KEY });
    await cover({ amount: 100, txnId: KEY });
    await cover({ amount: 100, txnId: 'bad key!' });
    expect(
      state.logs.filter((l) => l.includes(KEY) || l.includes('bad key!'))
    ).toEqual([]);
  });
});

describe('the other writers of a building keep the key', () => {
  it('an edit of the building (PATCH, whatever its body says of the payments) and an added contractor (a save of the whole document) leave the rows and their key; the replay still answers «alreadyRecorded»', async () => {
    setup();
    await cover({ amount: 100, txnId: KEY });
    const before = copy(state.stored.uncollectedPayments);
    const patched = resOf();
    await bm.update(
      {
        realm: { _id: REALM, locale: 'el' },
        params: { id: BUILDING },
        body: { name: 'ΟΔΟΣ ΑΛΦΑ 9', uncollectedPayments: [] }
      },
      patched
    );
    expect(state.stored.name).toBe('ΟΔΟΣ ΑΛΦΑ 9');
    const contractor = resOf();
    await bm.addContractor(
      {
        realm: { _id: REALM, locale: 'el' },
        params: { id: BUILDING },
        body: {
          name: 'ΔΟΚΙΜΗ ΣΥΝΕΡΓΕΙΟ',
          specialty: 'plumbing',
          phone: '6900000000'
        }
      },
      contractor
    );
    expect(state.stored.contractors).toHaveLength(1);
    expect(state.stored.uncollectedPayments).toEqual(before);
    const again = await cover({ amount: 100, txnId: KEY });
    expect(again.body.alreadyRecorded).toBe(true);
    expect(rows()).toEqual([{ term: NOV, amount: 100, txnId: KEY }]);
  });
});
