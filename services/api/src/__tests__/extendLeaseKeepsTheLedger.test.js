/* eslint-env node, jest */
/**
 * L1 — A LEASE THAT IS MADE LONGER KEEPS ITS LEDGER AND BILLS THE MONTHS IT ADDS
 * (POST /tenants/:id/extend-lease, the import's «Επέκταση»).
 *
 * What the landlord lost, measured on the code before the change:
 *   · the lease's BEGIN was set to the renewal PDF's own start, and the ledger of a tenant
 *     is `rents[]` from his begin to his end — so every month before the new begin left
 *     the ledger with the debt it carried (or the import was refused, 422, when one of
 *     those months held a payment);
 *   · the months the extension ADDED billed nothing: each apartment's own occupancy
 *     window (`properties[].exitDate`, and the `endDate` of its own expenses) stayed at
 *     the old end, and the engine bills a month only inside that window.
 *
 * The real `Contract.update` and the real engine run here; only the collections are
 * mocked (as lifecycleUnsetGuards.test.js does), and every assertion reads the update
 * document captured at the single `findOneAndUpdate`. Stored fixtures are what the
 * database holds: dates as `Date`, properties with the embedded `property`, `rent` and
 * `expenses[]`, and a `rents[]` ledger written by the real engine.
 *
 * The clock is pinned to 29/11/2026 (when the defect was measured) so that «closed
 * month» and «open month» mean the same thing on every day this suite runs.
 */
import { jest } from '@jest/globals';

const TID = '507f1f77bcf86cd799439011';
const REALM = { _id: 'realm123' };

let occupantManager;
let Contract;
const m = {
  findOne: jest.fn(),
  findOneAndUpdate: jest.fn(),
  find: jest.fn(),
  exists: jest.fn(),
  propertyFind: jest.fn(),
  buildingFind: jest.fn()
};

// Only `Date` moves: promises, timers and next-ticks of the managers keep running.
const ALL_BUT_DATE = [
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
];

beforeAll(async () => {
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
  const leanable = (val) => ({ lean: async () => val });
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Tenant: {
        findOne: (...a) => leanable(m.findOne(...a)),
        // extendLease awaits findOneAndUpdate(...).lean()
        findOneAndUpdate: (...a) => {
          const doc = m.findOneAndUpdate(...a);
          const p = Promise.resolve(doc);
          p.lean = async () => doc;
          return p;
        },
        find: (...a) => leanable(m.find(...a)),
        exists: (...a) => m.exists(...a),
        // _fetchTenants, to answer after the write: irrelevant to the assertions
        aggregate: async () => [
          { _id: TID, name: 'ΔΟΚΙΜΗ ΑΛΦΑ', properties: [], rents: [] }
        ],
        populate: async () => undefined
      },
      Property: { find: (...a) => leanable(m.propertyFind(...a)) },
      Building: { find: (...a) => leanable(m.buildingFind(...a)) },
      Lease: { exists: async () => true },
      ObjectId: class ObjectId {
        constructor(v) {
          this.v = v;
        }
        toString() {
          return String(this.v);
        }
      }
    },
    // unstable_mockModule replaces the WHOLE module: an export the graph consumes but
    // the factory omits is `undefined` at call time.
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
    Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) }
  }));
  // The sibling recomputes that follow the write live in buildingmanager.
  jest.unstable_mockModule('../managers/buildingmanager.js', () => ({
    recomputeVacantOwnerForProperties: async () => undefined,
    redistributeRepairsForProperties: async () => undefined
  }));
  occupantManager = await import('../managers/occupantmanager.js');
  Contract = await import('../managers/contract.js');
});

afterAll(() => {
  jest.useRealTimers();
});

function makeRes() {
  const res = { json: jest.fn(), status: jest.fn(), sendStatus: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({
    now: new Date('2026-11-29T10:00:00Z'),
    doNotFake: ALL_BUT_DATE
  });
  m.find.mockReturnValue([]); // no successor on the apartment
  m.propertyFind.mockReturnValue([]);
  m.buildingFind.mockReturnValue([]);
  m.findOneAndUpdate.mockReturnValue({ _id: TID, __v: 2 });
});

// ── fixtures ───────────────────────────────────────────────────────────────────────────
const D = (iso) => new Date(`${iso}T00:00:00Z`);
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const ddmmyyyy = (date) =>
  [
    String(date.getUTCDate()).padStart(2, '0'),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    date.getUTCFullYear()
  ].join('/');

/** One apartment of a tenant as the database stores it. */
const apartment = (id, rent, over = {}) => ({
  propertyId: id,
  property: { _id: id, name: `ΟΔΟΣ ΑΛΦΑ ${id}`, price: rent },
  rent,
  expenses: [],
  entryDate: D('2026-10-01'),
  exitDate: D('2026-12-31'),
  ...over
});

/** The ledger the engine writes when the tenant is saved: the real `Contract.create`. */
function storedLedger(begin, end, properties, payments = []) {
  let contract = Contract.create({
    begin,
    end,
    frequency: 'months',
    properties,
    buildings: [],
    rents: [],
    vatRate: 0,
    discount: 0
  });
  for (const { term, amount } of payments) {
    contract = Contract.payTerm(contract, term, {
      payments: [{ date: '29/11/2026', amount, type: 'cash', reference: '' }]
    });
  }
  return contract.rents;
}

/** A tenant as the database stores it. */
function tenantDoc({
  begin = D('2026-10-01'),
  end = D('2026-12-31'),
  properties = [apartment('P1', 500)],
  payments = [],
  withLedger = true
} = {}) {
  return {
    _id: TID,
    realmId: REALM._id,
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    __v: 1,
    taxId: '',
    leaseId: null,
    frequency: 'months',
    beginDate: begin,
    endDate: end,
    properties,
    rents: withLedger ? storedLedger(begin, end, properties, payments) : []
  };
}

const requestFor = (validityStart, validityEnd) => ({
  realm: REALM,
  params: { id: TID },
  body: { __v: 1, validityStart, validityEnd }
});

/** Run the real handler on `doc` and return the update document it wrote. */
async function extend(doc, validityStart, validityEnd, successors = []) {
  m.findOne.mockReturnValue(doc);
  m.find.mockReturnValue(successors);
  await occupantManager.extendLease(
    requestFor(validityStart, validityEnd),
    makeRes()
  );
  expect(m.findOneAndUpdate).toHaveBeenCalledTimes(1);
  return m.findOneAndUpdate.mock.calls[0][1];
}

const rentsOf = (update) => update.$set.rents;
const rentOn = (update, year, month) =>
  rentsOf(update).find((r) => r.term === termOf(year, month));
const propertyKeys = (update) =>
  Object.keys(update.$set)
    .filter((k) => k.startsWith('properties'))
    .sort();
/** What a month bills for rent, before anything it carried in. */
const billedIn = (update, year, month) =>
  rentOn(update, year, month)?.total?.preTaxAmount;

// ── the three renewals of the defect ────────────────────────────────────────────────────
describe('a renewal that starts after the old end (the usual one)', () => {
  it('keeps the lease begin, moves the apartment to the new end and bills every added month', async () => {
    const doc = tenantDoc(); // 01/10/2026 → 31/12/2026, 500 €, nothing paid
    const update = await extend(doc, '01/01/2027', '31/12/2027');

    // rule 1 — the begin is the stored begin, whatever the PDF's start says
    expect(update.$set.beginDate).toEqual(D('2026-10-01'));
    expect(update.$set.endDate).toEqual(D('2027-12-31'));

    // rules 3 and 6 — the apartment's own window follows, as date fields only
    expect(update.$set['properties.0.exitDate']).toEqual(D('2027-12-31'));
    expect(update.$set.properties).toBeUndefined();
    expect(propertyKeys(update)).toEqual(['properties.0.exitDate']);

    // the three old months are still in the ledger, with what they owed
    const terms = rentsOf(update).map((r) => r.term);
    expect(terms).toHaveLength(15);
    expect(terms[0]).toBe(termOf(2026, 10));
    expect(terms[14]).toBe(termOf(2027, 12));
    expect(billedIn(update, 2026, 10)).toBe(500);
    expect(billedIn(update, 2026, 11)).toBe(500);
    expect(billedIn(update, 2026, 12)).toBe(500);
    expect(rentOn(update, 2026, 12).total.grandTotal).toBe(1500);

    // the debt of 1.500 is carried into the first added month, and each of the twelve
    // added months bills its 500
    expect(rentOn(update, 2027, 1).total.balance).toBe(1500);
    for (let month = 1; month <= 12; month++) {
      expect(billedIn(update, 2027, month)).toBe(500);
    }
    expect(rentOn(update, 2027, 12).total.grandTotal).toBe(15 * 500);
  });

  it('is accepted when a month holds a payment, and the payment stays in the ledger', async () => {
    const doc = tenantDoc({
      payments: [{ term: termOf(2026, 11), amount: 1000 }]
    });
    const update = await extend(doc, '01/01/2027', '31/12/2027');

    expect(update.$set.beginDate).toEqual(D('2026-10-01'));
    const november = rentOn(update, 2026, 11);
    expect(november.total.payment).toBe(1000);
    expect(november.payments.map((p) => p.amount)).toEqual([1000]);
    // 1.500 owed − 1.000 paid = 500 carried into January
    expect(rentOn(update, 2027, 1).total.balance).toBe(500);
    for (let month = 1; month <= 12; month++) {
      expect(billedIn(update, 2027, month)).toBe(500);
    }
  });

  it('bills the added months when the PDF period starts at the original start', async () => {
    const doc = tenantDoc();
    const update = await extend(doc, '01/10/2026', '31/03/2027');

    expect(update.$set.beginDate).toEqual(D('2026-10-01'));
    expect(update.$set['properties.0.exitDate']).toEqual(D('2027-03-31'));
    expect(rentsOf(update)).toHaveLength(6);
    for (const month of [1, 2, 3]) {
      expect(billedIn(update, 2027, month)).toBe(500);
    }
    expect(rentOn(update, 2027, 1).total.balance).toBe(1500);
  });

  it('writes the same history, original start, unset and version as before', async () => {
    const doc = tenantDoc();
    const update = await extend(doc, '01/01/2027', '31/12/2027');

    const [filter] = m.findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({ _id: TID, realmId: REALM._id, __v: 1 });
    expect(update.$push.leaseHistory).toMatchObject({
      beginDate: D('2026-10-01'),
      endDate: D('2026-12-31')
    });
    expect(update.$set.originalLeaseStartDate).toEqual(D('2026-10-01'));
    expect(update.$unset).toEqual({ terminationDate: '' });
    expect(update.$inc).toEqual({ __v: 1 });
  });
});

// ── which apartments follow ─────────────────────────────────────────────────────────────
describe('which apartments follow the new end', () => {
  it('moves only the apartment that reached the old end; one that left earlier stays empty', async () => {
    const leaver = apartment('P1', 500, { exitDate: D('2026-10-31') });
    const stayer = apartment('P2', 300);
    const doc = tenantDoc({ properties: [leaver, stayer] });
    const update = await extend(doc, '01/01/2027', '31/03/2027');

    expect(update.$set['properties.1.exitDate']).toEqual(D('2027-03-31'));
    expect('properties.0.exitDate' in update.$set).toBe(false);
    expect(propertyKeys(update)).toEqual(['properties.1.exitDate']);
    for (const month of [1, 2, 3]) {
      const row = rentOn(update, 2027, month);
      expect(row.total.preTaxAmount).toBe(300);
      expect(row.preTaxAmounts.map((l) => l.amount)).toEqual([300]);
    }
  });

  it.each([
    ['another day of the old end’s month (15/12) follows', '2026-12-15', true],
    ['the last day of the old end’s month follows', '2026-12-31', true],
    ['the last day of the month before (30/11) does not', '2026-11-30', false],
    ['a window that ends after the old end’s month follows', '2027-01-15', true]
  ])('the month is the unit: %s', async (_name, exit, follows) => {
    const doc = tenantDoc({
      properties: [apartment('P1', 500, { exitDate: D(exit) })]
    });
    const update = await extend(doc, '01/01/2027', '31/12/2027');

    if (follows) {
      expect(update.$set['properties.0.exitDate']).toEqual(D('2027-12-31'));
      expect(billedIn(update, 2027, 12)).toBe(500);
    } else {
      expect('properties.0.exitDate' in update.$set).toBe(false);
      expect(billedIn(update, 2027, 12)).toBe(0);
    }
  });

  it('never changes an entry date, and leaves an apartment with no exit date without one', async () => {
    const noExit = apartment('P1', 500);
    delete noExit.exitDate;
    const lateEntry = apartment('P2', 300, { entryDate: D('2026-11-15') });
    const doc = tenantDoc({ properties: [noExit, lateEntry] });
    const update = await extend(doc, '01/01/2027', '31/12/2027');

    expect('properties.0.exitDate' in update.$set).toBe(false);
    expect(update.$set['properties.1.exitDate']).toEqual(D('2027-12-31'));
    expect(Object.keys(update.$set).some((k) => /entryDate/.test(k))).toBe(
      false
    );
  });

  it('writes the dates, and no ledger, for a tenant whose apartments carry no rent data', async () => {
    // rent 0: `_propertiesHaveRentData` is false, so no rents are regenerated (as before)
    const doc = tenantDoc({
      properties: [apartment('P1', 0)],
      withLedger: false
    });
    const update = await extend(doc, '01/01/2027', '31/12/2027');

    expect('rents' in update.$set).toBe(false);
    expect(update.$set.beginDate).toEqual(D('2026-10-01'));
    expect(update.$set.endDate).toEqual(D('2027-12-31'));
    expect(update.$set['properties.0.exitDate']).toEqual(D('2027-12-31'));
    expect(update.$set.properties).toBeUndefined();
  });
});

// ── an apartment's own expenses ─────────────────────────────────────────────────────────
describe('the expenses of an apartment that follows', () => {
  const expense = (title, amount, endDate) => ({
    title,
    amount,
    beginDate: D('2026-10-01'),
    endDate
  });

  it('moves the expense that ran to the end, bills it in the added months, and leaves one that ended earlier', async () => {
    const doc = tenantDoc({
      properties: [
        apartment('P1', 500, {
          expenses: [
            expense('ΔΟΚΙΜΗ ΑΛΦΑ', 40, D('2026-12-31')),
            expense('ΔΟΚΙΜΗ ΒΗΤΑ', 25, D('2026-11-30'))
          ]
        })
      ]
    });
    const update = await extend(doc, '01/01/2027', '31/03/2027');

    expect(update.$set['properties.0.expenses.0.endDate']).toEqual(
      D('2027-03-31')
    );
    expect('properties.0.expenses.1.endDate' in update.$set).toBe(false);
    expect(propertyKeys(update)).toEqual([
      'properties.0.exitDate',
      'properties.0.expenses.0.endDate'
    ]);
    expect(rentOn(update, 2026, 10).total.charges).toBe(65);
    for (const month of [1, 2, 3]) {
      const row = rentOn(update, 2027, month);
      expect(row.charges).toEqual([{ description: 'ΔΟΚΙΜΗ ΑΛΦΑ', amount: 40 }]);
      expect(row.total.charges).toBe(40);
    }
  });

  it('moves an expense that ended in the month of the apartment’s old exit, on any day', async () => {
    const doc = tenantDoc({
      properties: [
        apartment('P1', 500, {
          expenses: [expense('ΔΟΚΙΜΗ ΑΛΦΑ', 40, D('2026-12-15'))]
        })
      ]
    });
    const update = await extend(doc, '01/01/2027', '31/03/2027');

    expect(update.$set['properties.0.expenses.0.endDate']).toEqual(
      D('2027-03-31')
    );
    expect(rentOn(update, 2027, 3).total.charges).toBe(40);
  });

  it('leaves an expense with no end date alone, and the expenses of an apartment that left earlier', async () => {
    const open = {
      title: 'ΔΟΚΙΜΗ ΓΑΜΜΑ',
      amount: 10,
      beginDate: D('2026-10-01')
    };
    const doc = tenantDoc({
      properties: [
        apartment('P1', 500, { expenses: [open] }),
        apartment('P2', 200, {
          exitDate: D('2026-10-31'),
          expenses: [expense('ΔΟΚΙΜΗ ΔΕΛΤΑ', 15, D('2026-10-31'))]
        })
      ]
    });
    const update = await extend(doc, '01/01/2027', '31/03/2027');

    expect(propertyKeys(update)).toEqual(['properties.0.exitDate']);
  });

  // A charge of one month (an annual fee, a one-off repair share) begins and ends in that
  // month. When that month is the last one of the lease it is not a monthly charge that
  // reached the end: stretched over the added months it would bill every one of them.
  it.each([
    [
      'the first and the last day of the old end’s month',
      D('2026-12-01'),
      D('2026-12-31')
    ],
    ['two days of the old end’s month', D('2026-12-10'), D('2026-12-15')],
    ['the same day', D('2026-12-31'), D('2026-12-31')]
  ])(
    'leaves an expense of one month alone: %s',
    async (_name, beginDate, endDate) => {
      const doc = tenantDoc({
        properties: [
          apartment('P1', 500, {
            expenses: [{ title: 'ΔΟΚΙΜΗ ΑΛΦΑ', amount: 40, beginDate, endDate }]
          })
        ]
      });
      const update = await extend(doc, '01/01/2027', '31/03/2027');

      expect(propertyKeys(update)).toEqual(['properties.0.exitDate']);
      expect(rentOn(update, 2026, 12).total.charges).toBe(40);
      for (const month of [1, 2, 3]) {
        expect(rentOn(update, 2027, month).total.charges).toBe(0);
        expect(billedIn(update, 2027, month)).toBe(500);
      }
    }
  );

  // The window of an expense is a real span: its begin month is before its end month, or it
  // has no begin date. One whose dates are the wrong way round (a begin after the end, as old
  // data holds them) bills nothing and must go on billing nothing; stretching it over the
  // added months would start billing it.
  it.each([
    ['the wrong way round', D('2027-01-01'), D('2026-12-31')],
    ['a begin in the month after its end', D('2026-12-31'), D('2026-12-01')],
    ['a begin that is not a date', new Date('not a date'), D('2026-12-31')]
  ])('never moves an expense with %s', async (_name, beginDate, endDate) => {
    const doc = tenantDoc({
      properties: [
        apartment('P1', 500, {
          expenses: [{ title: 'ΔΟΚΙΜΗ ΑΛΦΑ', amount: 40, beginDate, endDate }]
        })
      ]
    });
    const update = await extend(doc, '01/01/2027', '31/03/2027');

    expect(propertyKeys(update)).toEqual(['properties.0.exitDate']);
    for (const month of [1, 2, 3]) {
      expect(rentOn(update, 2027, month).total.charges).toBe(0);
    }
  });

  it('still moves an expense of several months that ran to the end, and one with no begin date', async () => {
    const doc = tenantDoc({
      properties: [
        apartment('P1', 500, {
          expenses: [
            {
              title: 'ΔΟΚΙΜΗ ΑΛΦΑ',
              amount: 40,
              beginDate: D('2026-11-01'),
              endDate: D('2026-12-31')
            },
            { title: 'ΔΟΚΙΜΗ ΒΗΤΑ', amount: 25, endDate: D('2026-12-31') }
          ]
        })
      ]
    });
    const update = await extend(doc, '01/01/2027', '31/03/2027');

    expect(propertyKeys(update)).toEqual([
      'properties.0.exitDate',
      'properties.0.expenses.0.endDate',
      'properties.0.expenses.1.endDate'
    ]);
  });
});

// ── the extension must make the lease longer ────────────────────────────────────────────
describe('an extension makes the lease longer or it is refused', () => {
  it.each([
    ['the same day as the current end', '31/12/2026'],
    ['one day before the current end', '30/12/2026'],
    ['months before the current end', '30/06/2026', '01/01/2026']
  ])(
    'refuses an end on %s, with nothing written',
    async (_name, end, start = '01/10/2026') => {
      m.findOne.mockReturnValue(tenantDoc());
      const error = await occupantManager
        .extendLease(requestFor(start, end), makeRes())
        .then(
          () => null,
          (e) => e
        );

      expect(error).not.toBeNull();
      expect(error.status).toBe(422);
      expect(error.message).toBe(
        `Η νέα λήξη (${end}) πρέπει να είναι μετά τη σημερινή λήξη της μίσθωσης (31/12/2026).`
      );
      expect(m.findOneAndUpdate).not.toHaveBeenCalled();
    }
  );

  it('accepts an end one day after the current end', async () => {
    const update = await extend(tenantDoc(), '01/10/2026', '01/01/2027');
    expect(update.$set.endDate).toEqual(D('2027-01-01'));
    expect(update.$set['properties.0.exitDate']).toEqual(D('2027-01-01'));
    expect(billedIn(update, 2027, 1)).toBe(500);
  });

  it('still refuses a start that is not before the end, as before', async () => {
    m.findOne.mockReturnValue(tenantDoc());
    await expect(
      occupantManager.extendLease(
        requestFor('01/02/2027', '31/12/2026'),
        makeRes()
      )
    ).rejects.toThrow(/Η ημερομηνία λήξης πρέπει να είναι μετά την ημερομηνία έναρξης/);
    expect(m.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

// ── the guard against two tenants on one apartment sees the added months ─────────────────
describe('the double-occupancy guard', () => {
  const successor = (start) => ({
    _id: 'other-b',
    name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
    beginDate: D(start),
    endDate: D('2027-12-31'),
    properties: [{ propertyId: 'P1' }]
  });

  it('refuses an extension into the months a successor already holds', async () => {
    m.findOne.mockReturnValue(tenantDoc());
    m.find.mockReturnValue([successor('2027-02-01')]);
    await expect(
      occupantManager.extendLease(
        requestFor('01/01/2027', '31/12/2027'),
        makeRes()
      )
    ).rejects.toThrow(/είναι ήδη μισθωμένο στον ενοικιαστή/);
    expect(m.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('lets an extension that stops before the successor go through', async () => {
    const update = await extend(tenantDoc(), '01/01/2027', '31/01/2027', [
      successor('2027-02-01')
    ]);
    expect(update.$set.endDate).toEqual(D('2027-01-31'));
  });
});

// ── the building's equal split is read for the moved windows ────────────────────────────
describe('the buildings the tenant is billed through', () => {
  const unit = (propertyId) => ({
    _id: `unit-${propertyId}`,
    propertyId,
    atakNumber: '01234567890',
    isManaged: true,
    surface: 50,
    generalThousandths: 300,
    heatingThousandths: 0,
    elevatorThousandths: 0,
    owners: [],
    monthlyCharges: []
  });
  const building = {
    _id: 'bld-alpha',
    name: 'ΟΔΟΣ ΑΛΦΑ 1',
    units: [unit('P1'), unit('P2'), unit('P3')],
    expenses: [
      {
        _id: 'exp-koinoxrista',
        name: 'ΚΟΙΝΟΧΡΗΣΤΑ',
        type: 'cleaning_common',
        amount: 100,
        allocationMethod: 'equal',
        isRecurring: true,
        startTerm: 2020010100,
        customAllocations: []
      }
    ],
    address: {},
    blockStreets: [],
    contractors: [],
    repairs: []
  };
  // the other tenant of the building holds P3 through the whole renewal
  const neighbour = {
    _id: 'other-b',
    beginDate: D('2026-10-01'),
    endDate: D('2027-12-31'),
    properties: [
      {
        propertyId: 'P3',
        entryDate: D('2026-10-01'),
        exitDate: D('2027-12-31')
      }
    ]
  };

  // «equal» splits a charge between the TENANTS of the building: one who rents two of its
  // apartments is one party. The groups the building is read with carry each tenant's
  // windows; if ours still ended at the old end, the two apartments would be two empty
  // ones in the months the extension adds, and the charge would be split three ways.
  it('counts the tenant as one party of the equal split in the months the extension adds', async () => {
    const properties = [apartment('P1', 500), apartment('P2', 300)];
    const doc = tenantDoc({ properties, withLedger: false });
    doc.rents = Contract.create({
      begin: doc.beginDate,
      end: doc.endDate,
      frequency: 'months',
      properties,
      buildings: [
        {
          ...structuredClone(building),
          _tenantGroups: [
            {
              propertyIds: ['P1', 'P2'],
              properties: properties.map(
                ({ propertyId, entryDate, exitDate }) => ({
                  propertyId,
                  entryDate,
                  exitDate
                })
              ),
              beginDate: doc.beginDate,
              endDate: doc.endDate
            },
            {
              propertyIds: ['P3'],
              properties: neighbour.properties,
              beginDate: neighbour.beginDate,
              endDate: neighbour.endDate
            }
          ]
        }
      ],
      rents: [],
      vatRate: 0,
      discount: 0
    }).rents;
    m.buildingFind.mockReturnValueOnce([structuredClone(building)]);
    const update = await extend(doc, '01/01/2027', '31/12/2027', [neighbour]);

    // two parties, 50 each, in the months that were there and in the new ones
    for (const [year, month] of [
      [2026, 12],
      [2027, 1],
      [2027, 12]
    ]) {
      const label = `${month}/${year}`;
      expect([
        label,
        rentOn(update, year, month).buildingCharges.map((line) => line.amount)
      ]).toEqual([label, [50]]);
    }
  });
});

// ── a tenant stored without a begin date ────────────────────────────────────────────────
describe('a tenant stored without a begin date', () => {
  const withoutBegin = () => {
    const doc = tenantDoc({ withLedger: false });
    delete doc.beginDate;
    return doc;
  };

  it('keeps getting the renewal’s start, as before', async () => {
    const update = await extend(withoutBegin(), '01/01/2027', '31/12/2027');

    expect(update.$set.beginDate).toEqual(D('2027-01-01'));
    expect(update.$set.endDate).toEqual(D('2027-12-31'));
    expect('rents' in update.$set).toBe(false);
  });

  it('is guarded against a successor from the renewal’s start', async () => {
    m.findOne.mockReturnValue(withoutBegin());
    m.find.mockReturnValue([
      {
        _id: 'other-b',
        beginDate: D('2027-02-01'),
        endDate: D('2027-12-31'),
        properties: [{ propertyId: 'P1' }]
      }
    ]);
    await expect(
      occupantManager.extendLease(
        requestFor('01/01/2027', '31/12/2027'),
        makeRes()
      )
    ).rejects.toThrow(/είναι ήδη μισθωμένο στον ενοικιαστή/);
    expect(m.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

// ── what the call may not touch ─────────────────────────────────────────────────────────
describe('the stored document', () => {
  it('is not mutated by the call', async () => {
    const doc = tenantDoc({
      properties: [
        apartment('P1', 500, {
          expenses: [
            {
              title: 'ΔΟΚΙΜΗ ΑΛΦΑ',
              amount: 40,
              beginDate: D('2026-10-01'),
              endDate: D('2026-12-31')
            }
          ]
        }),
        apartment('P2', 300, { exitDate: D('2026-10-31') })
      ]
    });
    const before = structuredClone(doc);
    await extend(doc, '01/01/2027', '31/12/2027');
    expect(doc).toEqual(before);
  });
});

// ── the invariant, on random leases ─────────────────────────────────────────────────────
describe('on random leases', () => {
  // A small seeded generator: a failure names its seed, and the same seed gives the same lease.
  const generator = (seed) => {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
  };
  const monthIndexOf = (date) =>
    date.getUTCFullYear() * 12 + date.getUTCMonth();
  const dayIn = (index, day) =>
    new Date(Date.UTC(Math.floor(index / 12), index % 12, day));
  const lastDayOf = (index) =>
    new Date(Date.UTC(Math.floor(index / 12), (index % 12) + 1, 0));

  const CASES = 300;

  it(`never loses or cheapens a month and bills every added month exactly the apartments that followed (${CASES} leases)`, async () => {
    for (let seed = 1; seed <= CASES; seed++) {
      const random = generator(seed);
      const below = (n) => Math.floor(random() * n);

      const beginIndex = 2025 * 12 + below(24);
      const lengthInMonths = 1 + below(12);
      const endIndex = beginIndex + lengthInMonths - 1;
      const begin = dayIn(beginIndex, 1);
      const end =
        random() < 0.5 ? lastDayOf(endIndex) : dayIn(endIndex, 2 + below(27));

      const properties = [];
      for (let i = 0, n = 1 + below(3); i < n; i++) {
        const entryIndex = beginIndex + below(lengthInMonths);
        const exitIndex = entryIndex + below(endIndex - entryIndex + 1);
        const exitDate =
          exitIndex === endIndex
            ? end
            : random() < 0.5
              ? lastDayOf(exitIndex)
              : dayIn(exitIndex, 1 + below(28));
        properties.push(
          apartment(`P${i + 1}`, 100 + 50 * below(9), {
            entryDate: dayIn(entryIndex, 1),
            exitDate
          })
        );
      }
      const doc = tenantDoc({ begin, end, properties });
      const stored = structuredClone(doc);

      // an end that is strictly after the old one, in the old end's month or later
      let newEnd;
      do {
        const newEndIndex = endIndex + below(25);
        newEnd =
          random() < 0.5
            ? lastDayOf(newEndIndex)
            : dayIn(newEndIndex, 1 + below(28));
      } while (newEnd <= end);
      // the renewal's own start: the original one, or the day after the old end
      const dayAfter = new Date(end.getTime() + 86400000);
      const start = random() < 0.5 || dayAfter >= newEnd ? begin : dayAfter;

      jest.clearAllMocks();
      m.findOneAndUpdate.mockReturnValue({ _id: TID, __v: 2 });
      const update = await extend(doc, ddmmyyyy(start), ddmmyyyy(newEnd));
      const why = `seed ${seed}`;

      // the begin is the stored begin; the end is the new end
      expect([why, update.$set.beginDate]).toEqual([why, begin]);
      expect([why, update.$set.endDate]).toEqual([why, newEnd]);
      expect(doc).toEqual(stored);

      // no month that existed before is missing or cheaper
      const rents = rentsOf(update);
      for (const before of stored.rents) {
        const now = rents.find((r) => r.term === before.term);
        expect([why, before.term, !!now]).toEqual([why, before.term, true]);
        expect(now.total.preTaxAmount).toBeGreaterThanOrEqual(
          before.total.preTaxAmount
        );
        expect(now.total.grandTotal).toBeGreaterThanOrEqual(
          before.total.grandTotal
        );
      }

      // every added month bills exactly the rents of the apartments that reached the old end
      const followers = properties.filter(
        (p) => monthIndexOf(p.exitDate) >= endIndex
      );
      const owed = followers.reduce((sum, p) => sum + p.rent, 0);
      const added = rents.filter(
        (r) => r.term > Number(stored.rents[stored.rents.length - 1].term)
      );
      expect([why, added.length]).toEqual([
        why,
        monthIndexOf(newEnd) - endIndex
      ]);
      for (const row of added) {
        expect([why, row.term, row.total.preTaxAmount]).toEqual([
          why,
          row.term,
          owed
        ]);
      }

      // the dates written are exactly those of the followers, and nothing else of the apartments
      const expectedKeys = properties
        .map((p, i) =>
          monthIndexOf(p.exitDate) >= endIndex
            ? `properties.${i}.exitDate`
            : null
        )
        .filter(Boolean)
        .sort();
      expect([why, propertyKeys(update)]).toEqual([why, expectedKeys]);
      for (const key of expectedKeys) {
        expect(update.$set[key]).toEqual(newEnd);
      }
    }
  }, 240000);
});
