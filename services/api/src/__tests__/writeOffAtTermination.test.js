/* eslint-env node, jest */
/**
 * T1b — A WRITE-OFF AT TERMINATION IS THE SERVER'S OWN ENTRY, MADE IN THE SAME STEP AS THE
 * TERMINATION (PATCH /tenants/:id with `writeOffUnpaid: true`).
 *
 * What the owner lost, measured on the window that wrote the debt off from the BROWSER (one
 * payment request per month, then a termination):
 *   · a month holding a month-level discount and an extra charge lost both, and the lease
 *     ended owing the extra charge although everything was «written off»;
 *   · a month part paid WITH a discount on the payment had the write-off merged into that
 *     discount, and from then on EVERY save of the month in the payment window was refused
 *     («Total promo (350) cannot exceed rent grand total of 200»);
 *   · a written-off month opened in the payment window and saved lost its write-off;
 *   · a termination refused after the first write-off left a running lease with months
 *     written off.
 *
 * The real `occupantmanager.update`, `rentmanager.updateByTerm`, `Contract` and the engine
 * run here; only the collections are mocked, as a single in-memory tenant that honours the
 * `__v` filter, so a request can be followed by the next one on what the first one stored.
 *
 * The clock is pinned to 30/11/2026 (the day the defect was measured): «now» is November.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import _ from 'lodash';
import i18n from 'i18n';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TID = '507f1f77bcf86cd799439011';
const REALM = { _id: 'realm123' };
const DESCRIPTION = 'Λογιστική διαγραφή οφειλής κατά τον τερματισμό μίσθωσης';

let occupantManager;
let rentManager;
let accountingManager;
let Contract;
let FD;

// The stored tenant: what the database holds. `writes` keeps every update document.
const DB = { doc: null, aggregate: null };
const writes = [];
// A query: awaited as it is, or through `.lean()`.
const leanable = (value) =>
  Object.assign(Promise.resolve(value), { lean: async () => value });

// Only `Date` moves: promises, timers and next-ticks keep running.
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
const setNow = (iso) => jest.setSystemTime(new Date(iso));

beforeAll(async () => {
  // the accounting handler calls i18n.__; an in-memory catalog echoes the key
  i18n.configure({
    locales: ['en'],
    defaultLocale: 'en',
    objectNotation: false,
    updateFiles: false,
    syncFiles: false,
    staticCatalog: { en: {} }
  });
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
      Tenant: {
        findOne: () => leanable(_.cloneDeep(DB.doc)),
        // the express settlement reads its tenants by id; every other `find` is a search for
        // neighbours on the same apartment
        find: (filter) =>
          leanable(filter?._id?.$in ? [_.cloneDeep(DB.doc)] : []),
        exists: async () => true,
        // Mongo's `findOneAndUpdate` with the `__v` filter both managers use. A filter that
        // does not match answers null — the managers turn that into their 409.
        findOneAndUpdate: (filter, update) => {
          writes.push({ filter, update: _.cloneDeep(update) });
          let result = null;
          if (
            DB.doc &&
            String(filter._id) === TID &&
            (filter.__v === undefined || filter.__v === DB.doc.__v)
          ) {
            for (const [key, value] of Object.entries(update.$set || {})) {
              _.set(DB.doc, key, _.cloneDeep(value));
            }
            for (const key of Object.keys(update.$unset || {})) {
              _.unset(DB.doc, key);
            }
            for (const [key, by] of Object.entries(update.$inc || {})) {
              DB.doc[key] = (DB.doc[key] || 0) + by;
            }
            result = _.cloneDeep(DB.doc);
          }
          const promise = Promise.resolve(result);
          promise.lean = async () => result;
          return promise;
        },
        aggregate: async () => DB.aggregate || [_.cloneDeep(DB.doc)],
        populate: async () => undefined
      },
      Property: { find: () => leanable([]) },
      Building: { find: () => leanable([]) },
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
    // unstable_mockModule replaces the WHOLE module: an export the graph consumes but the
    // factory omits is `undefined` at call time.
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
  // The sibling recomputes that follow the termination live in buildingmanager.
  jest.unstable_mockModule('../managers/buildingmanager.js', () => ({
    recomputeVacantOwnerForProperties: async () => undefined,
    redistributeRepairsForProperties: async () => undefined
  }));
  occupantManager = await import('../managers/occupantmanager.js');
  rentManager = await import('../managers/rentmanager.js');
  accountingManager = await import('../managers/accountingmanager.js');
  Contract = await import('../managers/contract.js');
  FD = await import('../managers/frontdata.js');
});

afterAll(() => {
  jest.useRealTimers();
});

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers({
    now: new Date('2026-11-30T10:00:00Z'),
    doNotFake: ALL_BUT_DATE
  });
  writes.length = 0;
  DB.doc = null;
  DB.aggregate = null;
});

// ── fixtures ───────────────────────────────────────────────────────────────────────────
const D = (iso) => new Date(`${iso}T00:00:00Z`);
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const apartment = (id, rent, begin, end) => ({
  propertyId: id,
  property: { _id: id, name: `ΟΔΟΣ ΑΛΦΑ ${id}`, price: rent },
  rent,
  expenses: [],
  entryDate: begin,
  exitDate: end
});

/** A lease as the app stores it: the real `Contract.create`, then the months paid. */
function storedTenant({
  begin = D('2026-09-01'),
  end = D('2027-08-31'),
  rent = 500,
  vat = 0,
  steps = [],
  guaranty = 0
} = {}) {
  const properties = [apartment('P1', rent, begin, end)];
  let contract = Contract.create({
    begin,
    end,
    frequency: 'months',
    properties,
    buildings: [],
    rents: [],
    vatRate: vat,
    discount: 0
  });
  for (const step of steps) {
    contract = Contract.payTerm(contract, step.term, settlementsOf(step));
  }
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
    vatRatio: vat,
    discount: 0,
    guaranty,
    guarantyPayback: 0,
    properties,
    contacts: [],
    rents: contract.rents
  };
}

/** What a seed step says, as the engine's settlements. Amounts are NET of VAT. */
function settlementsOf({
  pay = [],
  payments: given,
  promo = 0,
  extracharge = 0,
  debts,
  discounts
}) {
  const payments =
    given ||
    (Array.isArray(pay) ? pay : [pay])
      .filter((amount) => amount > 0)
      .map((amount) => ({
        date: '01/12/2026',
        amount,
        type: 'cash',
        reference: ''
      }));
  return {
    payments,
    discounts:
      discounts ||
      (promo > 0
        ? [{ origin: 'settlement', description: 'ΕΚΠΤΩΣΗ', amount: promo }]
        : []),
    debts:
      debts ||
      (extracharge > 0
        ? [
            {
              origin: 'settlement',
              description: 'ΕΚΤΑΚΤΗ ΧΡΕΩΣΗ',
              amount: extracharge
            }
          ]
        : []),
    description: ''
  };
}

const makeRes = () => {
  const res = { json: jest.fn(), status: jest.fn(), sendStatus: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
};

/** The body the terminate window sends: the tenant as GET /tenants/:id returns it. */
function terminationBody(doc, date, extra = {}) {
  return {
    ...FD.toOccupantData(_.cloneDeep(doc)),
    terminationDate: date,
    guarantyPayback: 0,
    ...extra
  };
}

/** PATCH /tenants/:id. Resolves `{ status, body }`; a refusal resolves its status. */
async function patchTenant(body) {
  const res = makeRes();
  try {
    await occupantManager.update(
      { realm: REALM, params: { id: TID }, body },
      res
    );
  } catch (error) {
    return { status: error.status || 500, message: error.message };
  }
  return { status: 200, body: res.json.mock.calls[0]?.[0] };
}

/** PATCH /rents/payment/:id/:term — what the payment window sends. */
async function saveMonth(term, body) {
  const res = makeRes();
  try {
    await rentManager.updateByTerm(
      {
        realm: REALM,
        headers: {},
        params: { id: TID, term: String(term) },
        body: { _id: TID, ...body }
      },
      res
    );
  } catch (error) {
    return { status: error.status || 500, message: error.message };
  }
  return { status: 200, body: res.json.mock.calls[0]?.[0] };
}

const rentsOf = () => DB.doc.rents;
const rentOn = (year, month) =>
  rentsOf().find((r) => r.term === termOf(year, month));
const writeOffLines = (rent) =>
  (rent?.discounts || []).filter((d) => d.origin === 'writeoff');
const owed = (rent) => round2(rent.total.grandTotal - rent.total.payment);
const termsOf = () => rentsOf().map((r) => r.term);

const endsOwing = () => owed(rentsOf()[rentsOf().length - 1]);

/** The row the payment window shows for a month (GET /rents/:year/:month). */
// (`toRentData` reverses the occupant's `rents` in place: hand it a copy.)
const rowOf = (year, month) => {
  const occupant = _.cloneDeep(DB.doc);
  return FD.toRentData(
    _.cloneDeep(rentOn(year, month)),
    occupant,
    undefined,
    occupant.rents
  );
};

/** What the payment window sends for a month when the landlord changes nothing. */
const unchangedSave = (row) => ({
  month: row.month,
  year: row.year,
  __v: row._tenantVersion,
  payments: row.payments
});

const NOTE_PROMO = 'ΠΑΛΙΑ ΕΚΠΤΩΣΗ';
const NOTE_EXTRA = 'ΠΑΛΙΑ ΧΡΕΩΣΗ';
const cash = (amount, date = '01/12/2026', over = {}) => ({
  date,
  amount,
  type: 'cash',
  reference: '',
  ...over
});

/** September part paid WITH a discount and an extra charge on the payment, as the window records it. */
const septemberPaid200 = {
  term: termOf(2026, 9),
  payments: [
    cash(200, '01/09/2026', {
      description: '',
      promo: 100,
      notepromo: NOTE_PROMO,
      extracharge: 50,
      noteextracharge: NOTE_EXTRA,
      allocation: [{ category: 'rent', lineKey: 'preTax:0', amount: 200 }]
    })
  ],
  discounts: [{ origin: 'settlement', description: NOTE_PROMO, amount: 100 }],
  debts: [{ origin: 'settlement', description: NOTE_EXTRA, amount: 50 }]
};
const writeOff = (amount) => ({
  origin: 'writeoff',
  description: DESCRIPTION,
  amount
});

// ── the worked examples of the order (rent 500, lease Sep–Aug, today November) ────────
describe('the termination writes the debt off itself (D5)', () => {
  it('a. nothing paid, termination 30/11: Sep, Oct and Nov are written off, the lease ends owing 0', async () => {
    DB.doc = storedTenant();
    const answer = await patchTenant(
      terminationBody(DB.doc, '30/11/2026', { writeOffUnpaid: true })
    );

    expect(answer.status).toBe(200);
    expect(termsOf()).toEqual([
      termOf(2026, 9),
      termOf(2026, 10),
      termOf(2026, 11)
    ]);
    // today the flag is ignored: the lease ends owing 1.500
    expect(endsOwing()).toBe(0);
    for (const month of [9, 10, 11]) {
      const rent = rentOn(2026, month);
      expect(writeOffLines(rent)).toEqual([writeOff(500)]);
      expect(rent.total.grandTotal).toBe(0);
    }
    expect(answer.body.writtenOff).toEqual({ months: 3, amount: 1500 });
  });

  it('b. termination 31/01 (future): the same three lines; December and January stay billed and owed (1.000)', async () => {
    DB.doc = storedTenant();
    const answer = await patchTenant(
      terminationBody(DB.doc, '31/01/2027', { writeOffUnpaid: true })
    );

    expect(answer.status).toBe(200);
    expect(termsOf()).toHaveLength(5);
    expect(endsOwing()).toBe(1000);
    for (const month of [9, 10, 11]) {
      expect(writeOffLines(rentOn(2026, month))).toEqual([writeOff(500)]);
      expect(owed(rentOn(2026, month))).toBe(0);
    }
    // a month that has not come is never written off
    expect(writeOffLines(rentOn(2026, 12))).toEqual([]);
    expect(writeOffLines(rentOn(2027, 1))).toEqual([]);
    expect(owed(rentOn(2026, 12))).toBe(500);
    expect(answer.body.writtenOff).toEqual({ months: 3, amount: 1500 });
  });

  it('c. 4.000 paid on December, termination 31/01: nothing is written off; the lease ends in credit 1.500', async () => {
    DB.doc = storedTenant({ steps: [{ term: termOf(2026, 12), pay: 4000 }] });
    const answer = await patchTenant(
      terminationBody(DB.doc, '31/01/2027', { writeOffUnpaid: true })
    );

    expect(answer.status).toBe(200);
    for (const rent of rentsOf()) expect(writeOffLines(rent)).toEqual([]);
    expect(endsOwing()).toBe(-1500);
    expect(answer.body.writtenOff).toEqual({ months: 0, amount: 0 });
  });

  it('d. 300 paid on December, termination 31/01: W = 1.200 → Sep 500, Oct 500, Nov 200; ends owing 1.000 (December + January)', async () => {
    DB.doc = storedTenant({ steps: [{ term: termOf(2026, 12), pay: 300 }] });
    const answer = await patchTenant(
      terminationBody(DB.doc, '31/01/2027', { writeOffUnpaid: true })
    );

    expect(answer.status).toBe(200);
    expect(endsOwing()).toBe(1000);
    expect(writeOffLines(rentOn(2026, 9))).toEqual([writeOff(500)]);
    expect(writeOffLines(rentOn(2026, 10))).toEqual([writeOff(500)]);
    expect(writeOffLines(rentOn(2026, 11))).toEqual([writeOff(200)]);
    expect(writeOffLines(rentOn(2026, 12))).toEqual([]);
    expect(answer.body.writtenOff).toEqual({ months: 3, amount: 1200 });
  });

  it('e. October holds a month-level discount 100 and an extra charge 50: it keeps both lines and their notes and gets a write-off of 450; the lease ends owing 0', async () => {
    DB.doc = storedTenant();
    const seeded = await saveMonth(termOf(2026, 10), {
      promo: 100,
      notepromo: NOTE_PROMO,
      extracharge: 50,
      noteextracharge: NOTE_EXTRA,
      payments: []
    });
    expect(seeded.status).toBe(200);
    expect(owed(rentOn(2026, 10))).toBe(950); // 500 carried from September + 500 − 100 + 50

    const answer = await patchTenant(
      terminationBody(DB.doc, '30/11/2026', { writeOffUnpaid: true })
    );

    expect(answer.status).toBe(200);
    // today the write-off replaces both and the lease ends owing 50 (and, here, September
    // and November are not written off at all: the flag is ignored)
    expect(endsOwing()).toBe(0);
    const october = rentOn(2026, 10);
    expect(october.discounts).toEqual([
      { origin: 'settlement', description: NOTE_PROMO, amount: 100 },
      writeOff(450)
    ]);
    expect(october.debts).toEqual([
      { origin: 'settlement', description: NOTE_EXTRA, amount: 50 }
    ]);
    expect(rowOf(2026, 10).noteextracharge).toBe(`${NOTE_EXTRA}\n`);
    expect(writeOffLines(rentOn(2026, 9))).toEqual([writeOff(500)]);
    expect(writeOffLines(rentOn(2026, 11))).toEqual([writeOff(500)]);
    expect(answer.body.writtenOff).toEqual({ months: 3, amount: 1450 });
  });

  it('f. September paid 200 with a payment discount 100 and an extra 50: it keeps all three and gets a write-off of 250; later saves of it are accepted and keep the write-off', async () => {
    DB.doc = storedTenant();
    const seeded = await saveMonth(termOf(2026, 9), {
      payments: septemberPaid200.payments
    });
    expect(seeded.status).toBe(200);
    expect(owed(rentOn(2026, 9))).toBe(250); // 500 − 100 + 50 − 200

    const answer = await patchTenant(
      terminationBody(DB.doc, '30/11/2026', { writeOffUnpaid: true })
    );
    expect(answer.status).toBe(200);
    expect(endsOwing()).toBe(0);
    const september = rentOn(2026, 9);
    expect(september.payments).toHaveLength(1);
    expect(september.payments[0]).toMatchObject({
      amount: 200,
      promo: 100,
      notepromo: NOTE_PROMO,
      extracharge: 50,
      noteextracharge: NOTE_EXTRA
    });
    expect(september.discounts).toEqual([
      { origin: 'settlement', description: NOTE_PROMO, amount: 100 },
      writeOff(250)
    ]);
    expect(september.debts).toEqual([
      { origin: 'settlement', description: NOTE_EXTRA, amount: 50 }
    ]);
    expect(september.total.grandTotal).toBe(200);

    // today: «Total promo (350) cannot exceed rent grand total of 200», from then on, on
    // every save of the month. Now: an unchanged save answers 200 and changes nothing.
    const before = _.cloneDeep(rentsOf());
    const unchanged = await saveMonth(
      termOf(2026, 9),
      unchangedSave(rowOf(2026, 9))
    );
    expect(unchanged.status).toBe(200);
    expect(unchanged.body.totalAmount).toBe(200);
    expect(rentsOf()).toEqual(before);

    // a late payment of 100 keeps the write-off and leaves the month in credit 100
    const late = await saveMonth(termOf(2026, 9), {
      ...unchangedSave(rowOf(2026, 9)),
      payments: [...rowOf(2026, 9).payments, cash(100, '30/11/2026')]
    });
    expect(late.status).toBe(200);
    expect(writeOffLines(rentOn(2026, 9))).toEqual([writeOff(250)]);
    expect(rentOn(2026, 9).total.payment).toBe(300);
    expect(owed(rentOn(2026, 9))).toBe(-100);
  });

  it('g. VAT 24 %: the line is net, its gross is what was written off, the VAT follows as for a settlement discount, the lease ends owing 0,00', async () => {
    DB.doc = storedTenant({ vat: 0.24 });
    expect(rentOn(2026, 9).total.grandTotal).toBe(620);
    const answer = await patchTenant(
      terminationBody(DB.doc, '30/11/2026', { writeOffUnpaid: true })
    );

    expect(answer.status).toBe(200);
    expect(endsOwing()).toBe(0);
    for (const month of [9, 10, 11]) {
      const rent = rentOn(2026, month);
      const [line] = writeOffLines(rent);
      expect(writeOffLines(rent)).toHaveLength(1);
      expect(line.amount).toBe(500);
      expect(round2(line.amount * 1.24)).toBe(620);
      expect(rent.total.grandTotal).toBe(0);
    }
    // the same month with a SETTLEMENT discount of the same net amount: same VAT, same totals
    const reference = Contract.payTerm(
      Contract.create({
        begin: D('2026-09-01'),
        end: D('2027-08-31'),
        frequency: 'months',
        properties: [apartment('P1', 500, D('2026-09-01'), D('2027-08-31'))],
        buildings: [],
        rents: [],
        vatRate: 0.24,
        discount: 0
      }),
      termOf(2026, 9),
      {
        discounts: [{ origin: 'settlement', description: 'x', amount: 500 }]
      }
    ).rents[0];
    const september = rentOn(2026, 9);
    expect(september.total).toEqual(reference.total);
    expect(september.vats.map((v) => v.amount)).toEqual(
      reference.vats.map((v) => v.amount)
    );
    expect(answer.body.writtenOff).toEqual({ months: 3, amount: 1860 });
  });

  it('a month that already holds a write-off and is still owed gets a SECOND line, never a merge', async () => {
    // September: 150 written off before, 100 paid; 500 − 150 − 100 = 250 still owed
    DB.doc = storedTenant({
      steps: [
        {
          term: termOf(2026, 9),
          payments: [cash(100, '01/09/2026')],
          discounts: [writeOff(150)]
        }
      ]
    });
    expect(owed(rentOn(2026, 9))).toBe(250);

    const answer = await patchTenant(
      terminationBody(DB.doc, '30/09/2026', { writeOffUnpaid: true })
    );

    expect(answer.status).toBe(200);
    expect(writeOffLines(rentOn(2026, 9))).toEqual([
      writeOff(150),
      writeOff(250)
    ]);
    expect(endsOwing()).toBe(0);
    expect(answer.body.writtenOff).toEqual({ months: 1, amount: 250 });
  });

  it('a VAT lease part paid: the cents of the VAT rounding do not leave a month owing or in credit', async () => {
    DB.doc = storedTenant({
      vat: 0.24,
      steps: [{ term: termOf(2026, 9), pay: 300 }]
    });
    const answer = await patchTenant(
      terminationBody(DB.doc, '30/11/2026', { writeOffUnpaid: true })
    );

    expect(answer.status).toBe(200);
    for (const rent of rentsOf()) expect(owed(rent)).toBe(0);
    expect(answer.body.writtenOff.amount).toBe(1560); // 320 + 620 + 620
  });
});

// ── D3: the payment save can neither create, replace nor remove a write-off ─────────────
describe('a write-off stored on a month survives every save of the month (D3)', () => {
  // September as the termination leaves it: paid 200 (discount 100, extra 50 on the payment),
  // written off 250. Seeded straight into the engine, so these tests do not depend on D5.
  const withWriteOff = (over = {}) =>
    storedTenant({
      steps: [
        {
          ...septemberPaid200,
          discounts: [...septemberPaid200.discounts, writeOff(250)],
          ...over
        }
      ]
    });

  it('the seeded month is what the termination leaves: 200 to pay, 200 paid', () => {
    DB.doc = withWriteOff();
    expect(rentOn(2026, 9).total.grandTotal).toBe(200);
    expect(writeOffLines(rentOn(2026, 9))).toEqual([writeOff(250)]);
  });

  it('a payment added: the write-off is still there, the month is in credit by the new payment', async () => {
    DB.doc = withWriteOff();
    const answer = await saveMonth(termOf(2026, 9), {
      ...unchangedSave(rowOf(2026, 9)),
      payments: [...rowOf(2026, 9).payments, cash(10, '30/11/2026')]
    });

    expect(answer.status).toBe(200);
    expect(writeOffLines(rentOn(2026, 9))).toEqual([writeOff(250)]);
    expect(rentOn(2026, 9).total.grandTotal).toBe(200);
    expect(owed(rentOn(2026, 9))).toBe(-10);
  });

  it('an unchanged save is accepted (it was refused with «Total promo (350) …») and changes nothing', async () => {
    DB.doc = withWriteOff();
    const before = _.cloneDeep(rentsOf());
    const answer = await saveMonth(
      termOf(2026, 9),
      unchangedSave(rowOf(2026, 9))
    );

    expect(answer.status).toBe(200);
    expect(rentsOf()).toEqual(before);
  });

  it('a save that removes every payment keeps the write-off (the payment’s own discount and extra charge go with it, as before)', async () => {
    DB.doc = withWriteOff();
    const answer = await saveMonth(termOf(2026, 9), {
      month: 9,
      year: 2026,
      payments: []
    });

    expect(answer.status).toBe(200);
    expect(writeOffLines(rentOn(2026, 9))).toEqual([writeOff(250)]);
    expect(rentOn(2026, 9).discounts).toHaveLength(1);
    expect(rentOn(2026, 9).debts).toEqual([]);
    expect(rentOn(2026, 9).total.grandTotal).toBe(250);
  });

  it('an express payment on the month keeps the write-off and settles what is left', async () => {
    DB.doc = storedTenant({
      steps: [
        {
          term: termOf(2026, 9),
          payments: [cash(100, '01/09/2026')],
          discounts: [writeOff(250)]
        }
      ]
    });
    expect(owed(rentOn(2026, 9))).toBe(150);
    const res = makeRes();
    await rentManager.bulkExpressPayment(
      {
        realm: REALM,
        headers: {},
        body: {
          items: [
            { tenantId: TID, term: String(termOf(2026, 9)), monthly: true }
          ]
        }
      },
      res
    );

    expect(res.json.mock.calls[0][0].results[0].failed).toBeFalsy();
    expect(writeOffLines(rentOn(2026, 9))).toEqual([writeOff(250)]);
    expect(owed(rentOn(2026, 9))).toBe(0);
  });

  it('a request cannot create a write-off: a body that names `discounts` or `origin` anywhere changes nothing', async () => {
    const plain = {
      payments: [cash(100, '01/12/2026', { promo: 0 })]
    };
    DB.doc = storedTenant();
    const stored = _.cloneDeep(DB.doc);
    const first = await saveMonth(termOf(2026, 9), plain);
    expect(first.status).toBe(200);
    const expected = _.cloneDeep(rentsOf());

    DB.doc = _.cloneDeep(stored);
    const second = await saveMonth(termOf(2026, 9), {
      origin: 'writeoff',
      discounts: [writeOff(300)],
      debts: [{ origin: 'writeoff', description: 'x', amount: 5 }],
      writeoff: 300,
      writeOffUnpaid: true,
      payments: [
        {
          ...plain.payments[0],
          origin: 'writeoff',
          discounts: [writeOff(200)]
        }
      ]
    });
    expect(second.status).toBe(200);
    for (const rent of rentsOf()) expect(writeOffLines(rent)).toEqual([]);
    // the month-level `promo` is a settlement discount, whatever else is sent
    expect(rentsOf().map((r) => r.discounts)).toEqual(
      expected.map((r) => r.discounts)
    );
    expect(rentsOf().map((r) => r.total)).toEqual(expected.map((r) => r.total));
  });

  it('a month-level promo is a settlement discount, never a write-off', async () => {
    DB.doc = storedTenant();
    const answer = await saveMonth(termOf(2026, 9), {
      promo: 450,
      notepromo: NOTE_PROMO,
      payments: []
    });

    expect(answer.status).toBe(200);
    expect(rentOn(2026, 9).discounts).toEqual([
      { origin: 'settlement', description: NOTE_PROMO, amount: 450 }
    ]);
    expect(writeOffLines(rentOn(2026, 9))).toEqual([]);
  });

  it('a write-off on a later open month survives a payment on an earlier one (the replay of the months after it)', async () => {
    // September, October and November written off, as the termination leaves them
    DB.doc = storedTenant({
      steps: [9, 10, 11].map((month) => ({
        term: termOf(2026, month),
        discounts: [writeOff(500)]
      }))
    });
    expect(writeOffLines(rentOn(2026, 11))).toEqual([writeOff(500)]);

    const answer = await saveMonth(termOf(2026, 9), {
      ...unchangedSave(rowOf(2026, 9)),
      payments: [cash(100, '30/11/2026')]
    });

    expect(answer.status).toBe(200);
    expect(writeOffLines(rentOn(2026, 9))).toEqual([writeOff(500)]);
    expect(writeOffLines(rentOn(2026, 11))).toEqual([writeOff(500)]);
    // 100 paid on a month already written off is a credit that the later months follow
    expect(owed(rentOn(2026, 9))).toBe(-100);
    expect(rentOn(2026, 10).total.balance).toBe(-100);
  });
});

// ── D2: everywhere a settlement discount is read, a write-off is read the same way ──────
describe('a written-off month is read as a month with a settlement discount (D2)', () => {
  // September, October and November written off, the lease still running: seeded straight
  // into the engine, so these tests do not depend on the termination (D5).
  const seeded = () => {
    DB.doc = storedTenant({
      steps: [9, 10, 11].map((month) => ({
        term: termOf(2026, month),
        discounts: [writeOff(500)]
      }))
    });
    expect(writeOffLines(rentOn(2026, 11))).toEqual([writeOff(500)]);
  };

  it('the row says it: promo and note are the write-off, gross (RentDetails adds them up)', () => {
    seeded();
    const row = rowOf(2026, 9);

    expect(row.promo).toBe(500);
    expect(row.notepromo).toBe(`${DESCRIPTION}\n`);
    expect(row.totalAmount).toBe(0);
    expect(row.discounts).toEqual([writeOff(500)]);
  });

  it('the tenant is one who has payments', () => {
    seeded();

    expect(FD.toOccupantData(_.cloneDeep(DB.doc)).hasPayments).toBe(true);
  });

  it('the accounting notes carry the write-off like any settlement discount', async () => {
    seeded();
    DB.aggregate = [
      {
        _id: TID,
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        reference: '',
        beginDate: D('2026-09-01'),
        endDate: D('2027-08-31'),
        terminationDate: D('2026-11-30'),
        guaranty: 0,
        guarantyPayback: 0,
        properties: [{ _id: 'P1', name: 'ΟΔΟΣ ΑΛΦΑ 1', type: 'apartment' }],
        rents: rentsOf().map((r) => ({
          year: r.year,
          month: r.month,
          payments: r.payments,
          total: r.total,
          description: r.description,
          discounts: r.discounts,
          debts: r.debts
        }))
      }
    ];
    const res = makeRes();
    await accountingManager.all(
      {
        realm: { _id: REALM._id, locale: 'en', currency: 'EUR' },
        params: { year: '2026' }
      },
      res
    );

    const [{ notesByMonth }] = res.json.mock.calls[0][0].settlements;
    expect(notesByMonth[8].notepromo).toBe(DESCRIPTION);
    expect(notesByMonth[10].notepromo).toBe(DESCRIPTION);
  });

  it('an edit of the lease that terminates it on the 30th keeps the write-off of the current month (the rebuild replays it)', async () => {
    seeded();
    const answer = await patchTenant(terminationBody(DB.doc, '30/11/2026'));

    expect(answer.status).toBe(200);
    expect(writeOffLines(rentOn(2026, 11))).toEqual([writeOff(500)]);
    expect(endsOwing()).toBe(0);
  });

  it('a termination earlier than a written-off month is refused: that month holds recorded money', async () => {
    seeded();
    const before = JSON.stringify(DB.doc);
    const refused = await patchTenant(terminationBody(DB.doc, '31/10/2026'));

    expect(refused.status).toBe(422);
    expect(refused.message).toMatch(/^Υπάρχουν καταβολές σε μήνες εκτός/);
    expect(JSON.stringify(DB.doc)).toBe(before);
  });

  it('an end date before a written-off month is refused with the paid-month sentence', async () => {
    seeded();
    const body = terminationBody(DB.doc, '');
    const refused = await patchTenant({
      ...body,
      endDate: '31/10/2026',
      properties: body.properties.map((p) => ({ ...p, exitDate: '31/10/2026' }))
    });

    expect(refused.status).toBe(422);
    expect(refused.message).toBe(
      '1 μήνας με καταβολή μένει εκτός της νέας ημερομηνίας λήξης. Διαγράψτε πρώτα αυτή την καταβολή.'
    );
  });

  it('a change of the lease frequency is refused: the ledger holds recorded money', async () => {
    seeded();
    const refused = await patchTenant({
      ...terminationBody(DB.doc, ''),
      frequency: 'weeks'
    });

    expect(refused.status).toBe(422);
    expect(refused.message).toMatch(/άλλο τύπο προγράμματος/);
  });

  it('an edit that leaves the apartment without a rent is refused: it would wipe the ledger', async () => {
    seeded();
    const body = terminationBody(DB.doc, '');
    body.properties = body.properties.map((p) => _.omit(p, 'rent'));
    const refused = await patchTenant(body);

    expect(refused.status).toBe(422);
    expect(refused.message).toMatch(/χρειάζεται ενοίκιο και ημερομηνίες/);
    expect(rentsOf()).toHaveLength(12);
  });

  it('the tenant cannot be deleted: its ledger holds recorded money', async () => {
    seeded();
    const res = makeRes();
    let thrown;
    try {
      await occupantManager.remove(
        { realm: REALM, params: { ids: TID }, query: {} },
        res
      );
    } catch (error) {
      thrown = error;
    }

    expect(thrown?.status).toBe(422);
    expect(thrown?.message).toMatch(/some rents have been paid/);
  });
});

// ── the pure function and the pooled arithmetic (ported from the window) ───────────────
describe('writeOffsAtTermination: what the months that have come leave unpaid, ONE account', () => {
  let WriteOff;
  beforeAll(async () => {
    WriteOff = await import('../managers/writeoff.js');
  });

  const rent = (term, grandTotal, payment = 0, balance = 0) => ({
    term,
    total: { grandTotal, payment, balance }
  });

  it('is nothing for a ledger with nothing unpaid, and for no ledger', () => {
    expect(WriteOff.writeOffsAtTermination([], termOf(2026, 11))).toBe(0);
    expect(
      WriteOff.writeOffsAtTermination(
        [rent(termOf(2026, 9), 500, 500), rent(termOf(2026, 10), 500, 500)],
        termOf(2026, 11)
      )
    ).toBe(0);
  });

  it('counts every euro on any staying month, oldest bill first (example d), and only the months that have come', () => {
    const rents = [
      rent(termOf(2026, 9), 500),
      rent(termOf(2026, 10), 1000, 0, 500),
      rent(termOf(2026, 11), 1500, 0, 1000),
      rent(termOf(2026, 12), 2000, 300, 1500),
      rent(termOf(2027, 1), 2200, 0, 1700)
    ];
    // own bills 500 each (grandTotal − carried-in); 300 paid on December pays September first
    expect(WriteOff.writeOffsAtTermination(rents, termOf(2026, 11))).toBe(1200);
    // October as «now»: December's money still pays September, only two months have come
    expect(WriteOff.writeOffsAtTermination(rents, termOf(2026, 10))).toBe(700);
  });

  it('a credit on a staying month, even one that has not come, pays the oldest bills', () => {
    const rents = [
      rent(termOf(2026, 9), 500),
      rent(termOf(2026, 10), 1000, 0, 500),
      rent(termOf(2026, 11), 1500, 4000, 1000)
    ];
    expect(WriteOff.writeOffsAtTermination(rents, termOf(2026, 11))).toBe(0);
  });

  it('is read in month order whatever the order of the rows, and from figures stored as text', () => {
    const rents = [
      rent(termOf(2026, 10), 1000, 0, 500),
      {
        term: termOf(2026, 9),
        total: { grandTotal: '500', payment: '0', balance: '0' }
      }
    ];
    expect(WriteOff.writeOffsAtTermination(rents, termOf(2026, 11))).toBe(1000);
  });

  it('a month that has not come is never counted, a month of the same calendar month is', () => {
    const rents = [
      rent(termOf(2026, 11), 500),
      rent(termOf(2026, 12), 1000, 0, 500)
    ];
    expect(WriteOff.writeOffsAtTermination(rents, termOf(2026, 11))).toBe(500);
    expect(WriteOff.writeOffsAtTermination(rents, termOf(2026, 10))).toBe(0);
  });
});

describe('the description is the Greek the window used to write', () => {
  it('is, character for character, the value of «Written off on lease termination» in locales/el', async () => {
    const locale = JSON.parse(
      fs.readFileSync(
        path.resolve(
          HERE,
          '../../../../webapps/landlord/locales/el/common.json'
        ),
        'utf8'
      )
    );
    const WriteOff = await import('../managers/writeoff.js');

    expect(locale['Written off on lease termination']).toBe(DESCRIPTION);
    expect(WriteOff.WRITE_OFF_DESCRIPTION).toBe(DESCRIPTION);
    expect(WriteOff.WRITE_OFF_ORIGIN).toBe('writeoff');
  });
});

// ── a refused termination writes nothing ───────────────────────────────────────────────
describe('every refusal leaves the stored tenant byte-identical, with the flag set (D5)', () => {
  const flagged = (doc, date, extra = {}) =>
    terminationBody(doc, date, { writeOffUnpaid: true, ...extra });

  it('a refund above the deposit: the same 422 as without the flag, nothing stored', async () => {
    DB.doc = storedTenant({ guaranty: 300 });
    const before = JSON.stringify(DB.doc);

    const refused = await patchTenant(
      flagged(DB.doc, '30/11/2026', { guarantyPayback: 400 })
    );

    expect(refused.status).toBe(422);
    expect(refused.message.replace(/\u00a0/g, ' ')).toBe(
      'Το ποσό επιστροφής εγγύησης (400,00 €) δεν μπορεί να ξεπερνά την εγγύηση (300,00 €).'
    );
    expect(JSON.stringify(DB.doc)).toBe(before);
    expect(writes).toHaveLength(0);
  });

  it.each([
    ['after the end of the lease', '31/12/2027'],
    ['on the first day of the lease', '01/09/2026']
  ])('a termination %s: 422, nothing stored', async (_where, date) => {
    DB.doc = storedTenant();
    const before = JSON.stringify(DB.doc);

    const refused = await patchTenant(flagged(DB.doc, date));

    expect(refused.status).toBe(422);
    expect(refused.message).toMatch(/out of the contract time frame/);
    expect(JSON.stringify(DB.doc)).toBe(before);
    expect(writes).toHaveLength(0);
  });

  it('a payment on a month after the termination month: 422, nothing stored', async () => {
    DB.doc = storedTenant({ steps: [{ term: termOf(2026, 12), pay: 500 }] });
    const before = JSON.stringify(DB.doc);

    const refused = await patchTenant(flagged(DB.doc, '30/11/2026'));

    expect(refused.status).toBe(422);
    expect(refused.message).toMatch(/^Υπάρχουν καταβολές σε μήνες εκτός/);
    expect(JSON.stringify(DB.doc)).toBe(before);
    expect(writes).toHaveLength(0);
  });

  it('a contact with an invalid phone number: 422, nothing stored', async () => {
    DB.doc = storedTenant();
    const before = JSON.stringify(DB.doc);

    const refused = await patchTenant(
      flagged(DB.doc, '30/11/2026', { contacts: [{ phone1: 'abc' }] })
    );

    expect(refused.status).toBe(422);
    expect(JSON.stringify(DB.doc)).toBe(before);
    expect(writes).toHaveLength(0);
  });

  it('a tenant saved elsewhere since the window read it (version conflict, 409): nothing stored, the write-offs are not kept', async () => {
    DB.doc = storedTenant();
    DB.doc.__v = 2; // saved elsewhere: the body below carries version 1
    const before = JSON.stringify(DB.doc);

    const refused = await patchTenant(
      flagged(DB.doc, '30/11/2026', { __v: 1 })
    );

    expect(refused.status).toBe(409);
    expect(JSON.stringify(DB.doc)).toBe(before);
  });

  it('a retry of the same request after success finds nothing unpaid and adds nothing', async () => {
    DB.doc = storedTenant();
    const first = await patchTenant(flagged(DB.doc, '30/11/2026'));
    expect(first.status).toBe(200);
    const stored = _.cloneDeep(rentsOf());

    const again = await patchTenant(flagged(DB.doc, '30/11/2026'));

    expect(again.status).toBe(200);
    expect(rentsOf()).toEqual(stored);
    expect(again.body.writtenOff).toEqual({ months: 0, amount: 0 });
  });

  it('the flag means true and nothing else: «true», 1 and an object are ignored; so is the flag without a termination date', async () => {
    for (const flag of ['true', 1, {}, null, 'yes']) {
      DB.doc = storedTenant();
      const answer = await patchTenant(
        terminationBody(DB.doc, '30/11/2026', { writeOffUnpaid: flag })
      );
      expect(answer.status).toBe(200);
      expect(answer.body.writtenOff).toBeUndefined();
      for (const rent of rentsOf()) expect(writeOffLines(rent)).toEqual([]);
    }

    DB.doc = storedTenant();
    const noDate = await patchTenant(
      terminationBody(DB.doc, '', { writeOffUnpaid: true })
    );
    expect(noDate.status).toBe(200);
    expect(noDate.body.writtenOff).toBeUndefined();
    expect(rentsOf()).toHaveLength(12);
    for (const rent of rentsOf()) expect(writeOffLines(rent)).toEqual([]);
  });

  it('the flag is not stored on the tenant', async () => {
    DB.doc = storedTenant();
    await patchTenant(flagged(DB.doc, '30/11/2026'));

    expect(DB.doc.writeOffUnpaid).toBeUndefined();
    expect(writes[0].update.$set.writeOffUnpaid).toBeUndefined();
  });
});

// ── the invariants, on random ledgers ──────────────────────────────────────────────────
// A port of the window's arithmetic (leaseArrears.js `settle`), written here on its own:
// every euro on any staying month pays the oldest unpaid bill first.
function pooledUnpaid(rents) {
  const months = [...rents]
    .sort((a, b) => a.term - b.term)
    .map((r) => ({
      term: r.term,
      own: round2(r.total.grandTotal - (Number(r.total.balance) || 0)),
      paid: round2(r.total.payment)
    }));
  let available = round2(
    months.reduce((sum, m) => sum + m.paid + Math.max(0, -m.own), 0)
  );
  return months.map((m) => {
    const bill = Math.max(0, m.own);
    const settled = Math.min(bill, available);
    available = round2(available - settled);
    return { term: m.term, unpaid: round2(bill - settled) };
  });
}
const yearMonthOf = (term) => Math.floor(term / 10000);
const NOW_YM = 202611;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A random lease with random money on it, and a random termination date inside it. */
function randomCase(seed) {
  const rnd = mulberry32(seed);
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const beginMonth = 4 + Math.floor(rnd() * 7); // May … November 2026
  const length = 6 + Math.floor(rnd() * 9);
  const rent = pick([300, 450, 500, 650, 1200]);
  const vat = pick([0, 0, 0.24, 0.13]);
  const monthOf = (i) => {
    const index = beginMonth + i;
    return { year: 2026 + Math.floor(index / 12), month: (index % 12) + 1 };
  };
  const first = monthOf(0);
  const last = monthOf(length - 1);
  const lastDay = new Date(Date.UTC(last.year, last.month, 0)).getUTCDate();
  const begin = D(`${first.year}-${String(first.month).padStart(2, '0')}-01`);
  const end = D(
    `${last.year}-${String(last.month).padStart(2, '0')}-${lastDay}`
  );
  // the termination: in a month of the lease after the first, on a random day of it
  const terminationIndex = 1 + Math.floor(rnd() * (length - 1));
  const t = monthOf(terminationIndex);
  const tLastDay = new Date(Date.UTC(t.year, t.month, 0)).getUTCDate();
  const day = 1 + Math.floor(rnd() * tLastDay);
  const terminationDate = `${String(day).padStart(2, '0')}/${String(t.month).padStart(2, '0')}/${t.year}`;
  const gross = round2(rent * (1 + vat));
  const steps = [];
  const refuse = rnd() < 0.12; // money AFTER the termination month: the request is refused
  for (let i = 0; i < length; i++) {
    if (i > terminationIndex && !(refuse && i === terminationIndex + 1))
      continue;
    const m = monthOf(i);
    const step = { term: termOf(m.year, m.month) };
    const roll = rnd();
    if (roll < 0.2) step.pay = [gross];
    else if (roll < 0.35) step.pay = [round2(gross * rnd())];
    else if (roll < 0.42) step.pay = [round2(gross * (1 + rnd() * 5))];
    else if (roll < 0.47)
      step.pay = [round2(gross * rnd()), round2(gross * rnd())];
    if (rnd() < 0.12) step.promo = round2(rent * rnd() * 0.3);
    if (rnd() < 0.12) step.extracharge = round2(rent * rnd() * 0.3);
    if (step.pay || step.promo || step.extracharge) steps.push(step);
  }
  return {
    seed,
    begin,
    end,
    rent,
    vat,
    steps,
    terminationDate,
    terminationIndex
  };
}

describe('the invariants of a write-off, on 250 random ledgers', () => {
  it('after the request: nothing the months that have come leave unpaid, nothing written after now, every old line kept, the new lines add up to W, a second request changes nothing', async () => {
    let accepted = 0;
    let refused = 0;
    let withWriteOff = 0;
    for (let seed = 1; seed <= 250; seed++) {
      const c = randomCase(seed);
      const what = `seed ${seed}`;
      DB.doc = storedTenant({
        begin: c.begin,
        end: c.end,
        rent: c.rent,
        vat: c.vat,
        steps: c.steps
      });
      const before = _.cloneDeep(DB.doc);
      const answer = await patchTenant(
        terminationBody(DB.doc, c.terminationDate, { writeOffUnpaid: true })
      );

      if (answer.status !== 200) {
        // a refusal (money after the termination month) stores nothing
        expect([what, answer.status]).toEqual([what, 422]);
        expect([what, JSON.stringify(DB.doc)]).toEqual([
          what,
          JSON.stringify(before)
        ]);
        refused++;
        continue;
      }
      accepted++;
      const after = rentsOf();

      // 1. what the months that have come leave unpaid, as ONE account: nothing
      for (const m of pooledUnpaid(after).filter(
        (m) => yearMonthOf(m.term) <= NOW_YM
      )) {
        expect([what, m.term, m.unpaid]).toEqual([what, m.term, 0]);
      }
      // 2. no month after «now» holds a write-off
      for (const rent of after) {
        if (yearMonthOf(rent.term) > NOW_YM) {
          expect([what, rent.term, writeOffLines(rent)]).toEqual([
            what,
            rent.term,
            []
          ]);
        }
      }
      // 3. every line that was stored before is still there, unchanged
      for (const old of before.rents) {
        const now = after.find((r) => r.term === old.term);
        if (!now) continue; // a month after the termination
        expect([what, old.term, now.payments]).toEqual([
          what,
          old.term,
          old.payments
        ]);
        expect([what, old.term, now.description]).toEqual([
          what,
          old.term,
          old.description
        ]);
        for (const line of old.discounts) {
          expect(now.discounts).toContainEqual(line);
        }
        for (const line of old.debts) expect(now.debts).toContainEqual(line);
      }
      // 4. the new write-off lines, gross, add up to W: what the months up to now left
      //    unpaid on the terminated ledger, as one account
      const terminated = Contract.update(
        {
          begin: before.beginDate,
          end: before.endDate,
          frequency: 'months',
          properties: before.properties,
          buildings: [],
          vatRate: before.vatRatio,
          discount: 0,
          rents: before.rents
        },
        {
          begin: before.beginDate,
          end: before.endDate,
          termination: new Date(
            Date.UTC(
              Number(c.terminationDate.slice(6)),
              Number(c.terminationDate.slice(3, 5)) - 1,
              Number(c.terminationDate.slice(0, 2))
            )
          ),
          properties: before.properties,
          frequency: 'months'
        }
      );
      const expected = round2(
        pooledUnpaid(terminated.rents)
          .filter((m) => yearMonthOf(m.term) <= NOW_YM)
          .reduce((sum, m) => sum + m.unpaid, 0)
      );
      // what the new lines took off the months' own bills: the discount total up, the VAT
      // total down (read from the stored totals, not from a formula of its own)
      const written = round2(
        after.reduce((sum, rent) => {
          const old = before.rents.find((r) => r.term === rent.term);
          if (!old) return sum;
          return (
            sum +
            (rent.total.discount - old.total.discount) -
            (rent.total.vat - old.total.vat)
          );
        }, 0)
      );
      expect([what, written]).toEqual([what, expected]);
      expect([what, answer.body.writtenOff.amount]).toEqual([what, expected]);
      if (expected > 0) withWriteOff++;

      // 5. a second identical request changes nothing
      const stored = _.cloneDeep(rentsOf());
      const second = await patchTenant(
        terminationBody(DB.doc, c.terminationDate, { writeOffUnpaid: true })
      );
      expect([what, second.status]).toEqual([what, 200]);
      expect([what, rentsOf()]).toEqual([what, stored]);
      expect([what, second.body.writtenOff.amount]).toEqual([what, 0]);
    }
    // the sample is not empty on either side
    expect(accepted).toBeGreaterThan(150);
    expect(refused).toBeGreaterThan(5);
    expect(withWriteOff).toBeGreaterThan(80);
  });
});

// ── the window and the server offer and write the same amount (the shared ledgers) ─────
// fixtures/writeoff-ledgers.json is read by this test AND by the window's
// (webapps/landlord/src/__tests__/leaseArrears.test.js). Each ledger is a recipe, the rows
// the API returns for it, and the amount the window offers for its termination month.
const LEDGER_FILE = path.resolve(HERE, 'fixtures/writeoff-ledgers.json');
const LEDGERS = JSON.parse(fs.readFileSync(LEDGER_FILE, 'utf8'));
const ymOfIso = (iso) =>
  Number(iso.slice(0, 4)) * 100 + Number(iso.slice(5, 7));
const ddmmyyyyOfIso = (iso) =>
  `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

function ledgerDoc(l) {
  return storedTenant({
    begin: D(l.lease.begin),
    end: D(l.lease.end),
    rent: l.lease.rent,
    vat: l.lease.vat,
    steps: l.steps.map((s) => ({
      term: Number(`${s.term}0100`),
      pay: s.pay,
      promo: s.promo,
      extracharge: s.extracharge
    }))
  });
}

/** The rows `GET /rents/tenant/:id` returns, reduced to what the window reads. */
function rowsOfDoc(doc) {
  const occupantLess = _.cloneDeep(doc.rents);
  return doc.rents.map((rent) => {
    const row = FD.toRentData(
      _.cloneDeep(rent),
      undefined,
      undefined,
      occupantLess
    );
    return {
      term: row.term,
      balance: row.balance,
      totalToPay: row.totalToPay,
      payment: row.payment,
      newBalance: row.newBalance
    };
  });
}

/** What the window offers: the months up to the termination month, as ONE account, up to now. */
function offeredBy(rows, cutYm, nowYm) {
  const kept = rows.filter((r) => yearMonthOf(r.term) <= cutYm);
  const unpaid = pooledUnpaid(
    kept.map((r) => ({
      term: r.term,
      total: {
        grandTotal: r.totalToPay,
        balance: r.balance,
        payment: r.payment
      }
    }))
  ).filter((m) => yearMonthOf(m.term) <= nowYm && m.unpaid > 0.005);
  return {
    months: unpaid.length,
    amount: round2(unpaid.reduce((sum, m) => sum + m.unpaid, 0))
  };
}

const regenerate = process.env.WRITEOFF_LEDGERS_REGEN === '1';
(regenerate ? it : it.skip)(
  'REGENERATE the rows and the offered amount of fixtures/writeoff-ledgers.json',
  () => {
    for (const l of LEDGERS.ledgers) {
      setNow(`${l.now}T10:00:00Z`);
      l.rows = rowsOfDoc(ledgerDoc(l));
      l.offered = offeredBy(l.rows, ymOfIso(l.termination), ymOfIso(l.now));
    }
    const text = JSON.stringify(LEDGERS, null, 1).replace(
      /\{\s+"term": (\d+),\s+"balance": ([^,\s]+),\s+"totalToPay": ([^,\s]+),\s+"payment": ([^,\s]+),\s+"newBalance": ([^\s]+)\s+\}/g,
      '{ "term": $1, "balance": $2, "totalToPay": $3, "payment": $4, "newBalance": $5 }'
    );
    fs.writeFileSync(LEDGER_FILE, `${text}\n`);
  }
);

describe('the amount the window offers is the amount the server writes off (parity, shared ledgers)', () => {
  it('there are at least 40 ledgers, each with rows and an offered amount', () => {
    expect(LEDGERS.ledgers.length).toBeGreaterThanOrEqual(40);
    for (const l of LEDGERS.ledgers) {
      expect([l.name, l.rows.length > 0]).toEqual([l.name, true]);
      expect([l.name, typeof l.offered?.amount]).toEqual([l.name, 'number']);
    }
    // the sample is not one-sided: some ledgers owe nothing, some owe on several months
    expect(LEDGERS.ledgers.some((l) => l.offered.amount === 0)).toBe(true);
    expect(LEDGERS.ledgers.some((l) => l.offered.months >= 3)).toBe(true);
  });

  it.each(LEDGERS.ledgers.map((l) => [l.name, l]))('%s', async (_name, l) => {
    setNow(`${l.now}T10:00:00Z`);
    DB.doc = ledgerDoc(l);
    // the rows are what the engine returns, so the window reads what the app serves
    expect(rowsOfDoc(DB.doc)).toEqual(l.rows);
    expect(offeredBy(l.rows, ymOfIso(l.termination), ymOfIso(l.now))).toEqual(
      l.offered
    );

    const answer = await patchTenant(
      terminationBody(DB.doc, ddmmyyyyOfIso(l.termination), {
        writeOffUnpaid: true
      })
    );

    expect(answer.status).toBe(200);
    // W, as the server works it out, is the window's offered amount
    expect(answer.body.writtenOff.amount).toBe(l.offered.amount);
    // and once written, the months that have come leave nothing unpaid
    for (const m of pooledUnpaid(rentsOf()).filter(
      (m) => yearMonthOf(m.term) <= ymOfIso(l.now)
    )) {
      expect(m.unpaid).toBe(0);
    }
  });
});
