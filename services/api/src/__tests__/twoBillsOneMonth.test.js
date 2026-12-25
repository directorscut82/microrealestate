/* eslint-env node, jest */
/**
 * TWOBILLS — several bills of one supply in one month (order TWOBILLS, 23/12/2026).
 *
 * A month of an expense used to hold ONE bill (a unique index): a second bill of the same
 * supply in that month was refused, or with «Αντικατάσταση» took the first one's place and
 * its charge, and the same file given twice looked like another bill. Now:
 *   A1  every bill stores an identity made only of what the document prints; a unique
 *       partial index on it makes a double submit store one bill;
 *   A2  a bill whose identity equals one stored in that month is a copy: refused (409);
 *   A3  another bill in an occupied month is added only on «add», replaced only on
 *       «replace» and only when the month holds exactly one bill;
 *   B   the month's figure of the expense is the SUM of what the month's bills charged,
 *       computed from the bills (a bill stored before the change is read by the legacy
 *       rule), and the answer says the sum and the number of bills in it.
 * Synthetic data only: the 9990000xx band, invented names, round amounts.
 */
import { jest } from '@jest/globals';

const REALM = 'r1';
const BUILDING = 'b0000000000000000000000a';
const EXPENSE = 'e0000000000000000000000a';
const DEC = 2026120100;
const SUPPLY = '999977103016';
const I1 = 'a00000000000000000000001';
const I2 = 'a00000000000000000000002';
const I3 = 'a00000000000000000000003';
const I9 = 'a00000000000000000000009';

// ── an in-memory Bill collection, as far as confirmBills and parseBills use it ──────────
const db = { bills: [], seq: 0, buildings: {}, posts: [], closed: {}, items: {} };

const plain = (doc) => {
  const out = {};
  for (const [k, v] of Object.entries(doc)) {
    if (v !== undefined && typeof v !== 'function') out[k] = v;
  }
  return out;
};
const copyOf = (doc) => structuredClone(plain(doc));
const sameMonth = (a, b) =>
  String(a.realmId) === String(b.realmId) &&
  String(a.buildingId) === String(b.buildingId) &&
  String(a.expenseId) === String(b.expenseId) &&
  Number(a.term) === Number(b.term);
const matches = (doc, q) =>
  Object.entries(q).every(([k, v]) => {
    if (v && typeof v === 'object' && '$exists' in v) {
      return (doc[k] !== undefined) === v.$exists;
    }
    if (k === 'term') return Number(doc[k]) === Number(v);
    return String(doc[k]) === String(v);
  });

// Every database step yields to the other requests first, as a real database does: two
// confirms started together interleave at each step unless something orders them.
const yieldNow = () => new Promise((r) => setImmediate(r));

class FakeBill {
  constructor(doc) {
    Object.assign(this, doc);
    if (!this._id) this._id = `bill-${++db.seq}`;
  }

  // what mongoose's validation refuses before any write: a date that cannot be cast
  async validate() {
    await yieldNow();
    for (const k of ['periodStart', 'periodEnd', 'issueDate', 'dueDate']) {
      if (this[k] instanceof Date && Number.isNaN(this[k].getTime())) {
        throw Object.assign(new Error(`Bill validation failed: ${k}: Cast to date failed`), {
          name: 'ValidationError'
        });
      }
    }
  }

  async save() {
    await this.validate();
    // what the indexes refuse, as mongo says it (`keyPattern`): the unique partial key on
    // the identity, and — when the database still holds it — the old unique month key
    const others = db.bills.filter((b) => b._id !== this._id && sameMonth(b, this));
    const month = { realmId: 1, buildingId: 1, expenseId: 1, term: 1 };
    if (db.oldUniqueIndex && others.length) {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000, keyPattern: month });
    }
    if (
      typeof this.identityKey === 'string' &&
      others.some((b) => b.identityKey === this.identityKey)
    ) {
      throw Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
        keyPattern: { ...month, identityKey: 1 }
      });
    }
    const stored = copyOf(this);
    const at = db.bills.findIndex((b) => b._id === this._id);
    if (at >= 0) db.bills[at] = stored;
    else db.bills.push(stored);
    // (`db.loseAck`: the write committed, its answer is lost)
    if (db.loseAck) {
      db.loseAck = false;
      throw new Error('connection closed before the answer');
    }
  }

  toObject() {
    return copyOf(this);
  }

  static find(q) {
    return {
      lean: async () => {
        await yieldNow();
        // (`db.blindOnce`: a write of ANOTHER process lands between this read and the save)
        if (db.blindOnce) {
          db.blindOnce = false;
          return [];
        }
        // (`db.failNthRead`: the n-th read of the month from now fails)
        if (db.failNthRead) {
          db.failNthRead -= 1;
          if (db.failNthRead === 0) throw new Error('connection reset');
        }
        // (`db.failReadAfterPost`: the first read after the statement was sent fails)
        if (db.failReadAfterPost !== undefined && db.posts.length > db.failReadAfterPost) {
          db.failReadAfterPost = undefined;
          throw new Error('connection reset');
        }
        // (`db.failAfterInsert`: the database answers an error once the bill is written)
        if (db.failAfterInsert && db.bills.length > db.failAfterInsert) {
          db.failAfterInsert = 0;
          throw new Error('connection reset');
        }
        return db.bills.filter((b) => matches(b, q)).map(copyOf);
      }
    };
  }

  // a service start's index sync: the old unique month index is dropped
  static async syncIndexes() {
    db.syncs += 1;
    if (db.syncThrows) throw Object.assign(new Error('not allowed'), { code: 13 });
    // two index builds at once: the second is refused, as mongo does
    if (db.syncRunning) throw Object.assign(new Error('index build in progress'), { code: 276 });
    db.syncRunning = true;
    await yieldNow();
    await yieldNow();
    db.oldUniqueIndex = false;
    db.syncRunning = false;
  }

  static findOne(q) {
    return {
      lean: async () => {
        if (db.lookupFails) {
          db.lookupFails = false;
          throw new Error('connection reset');
        }
        const hit = db.bills.find((b) => matches(b, q));
        return hit ? copyOf(hit) : null;
      }
    };
  }

  static async updateOne(q, u) {
    await yieldNow();
    if (db.updateFails) {
      db.updateFails = false;
      throw new Error('write refused');
    }
    const hit = db.bills.find((b) => matches(b, q));
    if (!hit) return { matchedCount: 0 };
    Object.assign(hit, u.$set || {});
    for (const k of Object.keys(u.$unset || {})) delete hit[k];
    return { matchedCount: 1 };
  }

  // The replace: an aggregation-pipeline update. Stage 1 is applied as mongo would
  // ($ifNull on the document before the stage, $$REMOVE drops the field); stage 2 (the
  // payment status) is out of this file's subject and is computed plainly.
  static async findOneAndUpdate(filter, pipeline, opts) {
    await yieldNow();
    db.pipelines = (db.pipelines || 0) + 1;
    let hit = db.bills.find((b) => matches(b, filter));
    if (!hit) {
      if (!opts?.upsert) return null;
      hit = { ...filter };
      db.bills.push(hit);
    }
    const before = { ...hit };
    for (const [k, v] of Object.entries(pipeline[0].$set)) {
      if (v === '$$REMOVE') delete hit[k];
      else if (v && typeof v === 'object' && Array.isArray(v.$ifNull)) {
        const [path, fallback] = v.$ifNull;
        const live = before[String(path).slice(1)];
        hit[k] = live === undefined || live === null ? fallback : live;
      } else hit[k] = v;
    }
    const paid = (hit.receipts || []).reduce((s, r) => s + (r.amount || 0), 0);
    hit.status = paid > 0.005 ? (paid + 0.005 >= hit.totalAmount ? 'paid' : 'partial') : 'pending';
    if (db.loseAck) {
      db.loseAck = false;
      throw new Error('connection closed before the answer');
    }
    return new FakeBill(copyOf(hit));
  }
}

const query = (value) => ({ lean: async () => value });

jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: {
    Building: {
      // (as mongoose casts an id: the same 24 hex digits in any case are the same id)
      findOne: ({ _id }) => {
        const hit = db.buildings[String(_id).toLowerCase()];
        return query(hit ? structuredClone(hit) : null);
      },
      find: () => query(Object.values(db.buildings).map((b) => structuredClone(b)))
    },
    Bill: FakeBill,
    InboxItem: {
      find: () => ({
        sort: () => query(Object.values(db.items).filter((i) => i.status === 'pending'))
      }),
      findOne: (q) =>
        query(
          Object.values(db.items).find(
            (i) => String(i._id) === String(q._id) && (!q.status || i.status === q.status)
          ) || null
        ),
      exists: async () => null,
      updateOne: async (q, u) => {
        const it = db.items[q._id];
        if (!it) return { matchedCount: 0 };
        Object.assign(it, u.$set || {});
        return { matchedCount: 1 };
      }
    },
    // BILLUNDO: a take-back reads the tenants' closed rents (none here)
    Tenant: { find: () => query([]) },
    Realm: { findOne: () => query(null) }
  },
  Service: {
    getInstance: () => ({
      envConfig: { getValues: () => ({ PORT: 1 }) },
      createServiceToken: async () => 'token'
    })
  },
  Crypto: { encrypt: (v) => v, decrypt: (v) => v },
  BillTerm: {
    billTermFitsExpense: () => ({ fits: true }),
    billTermIsOutsideExpense: () => false,
    computeChargeTerm: (b) => {
      const d = new Date(b?.issueDate || b?.periodEnd);
      return d.getUTCFullYear() * 1000000 + (d.getUTCMonth() + 1) * 10000 + 100;
    }
  },
  logger: { error() {}, debug() {}, warn() {}, info() {} },
  ServiceError: class ServiceError extends Error {
    constructor(message, code) {
      super(message);
      this.statusCode = code;
    }
  }
}));

let parsed; // what the parser reads off the next file
jest.unstable_mockModule('../managers/billparser/index.js', () => ({
  parseBillPdf: async () => parsed,
  generateIrisQr: async () => undefined,
  generatePaymentBarcode: async () => undefined,
  // BOTCARD F: billmanager draws the payment code through it (a stand-in names every export)
  paymentCodeOf: async () => ({}),
  normalizeBillingId: (v) => String(v).replace(/[\s\-.]/g, '')
}));

// The statement route the bridge calls (buildingmanager saveMonthlyStatement), as far as
// this file needs it: one row per unit, expense and month, its share of the figure by the
// unit's thousandths; and what each tenant's rent HOLDS — a tenant whose month is closed
// (`db.closed`) keeps the line his rent took when it closed (carriedshares.ts coverRows).
jest.unstable_mockModule('axios', () => ({
  default: {
    post: async (url, body) => {
      const id = /buildings\/([^/]+)\/monthly-statement/.exec(url)[1];
      const building = db.buildings[id];
      db.posts.push(structuredClone(body));
      // the building's version: a statement read before another one was written loses
      const version = building.__v || 0;
      await yieldNow();
      if (db.conflicts > 0 || (building.__v || 0) !== version) {
        db.conflicts = Math.max(0, (db.conflicts || 0) - 1);
        throw Object.assign(new Error('Request failed with status code 409'), {
          response: { status: 409, data: { message: 'Το κτίριο τροποποιήθηκε' } }
        });
      }
      if (db.savedThen503) {
        db.savedThen503 = false;
        db.after503 = true;
      }
      if (db.bridgeFails) {
        throw Object.assign(new Error('Request failed with status code 422'), {
          response: { status: 422, data: { message: 'statement refused' } }
        });
      }
      building.__v = version + 1;
      const outcome = [];
      for (const entry of body.expenses) {
        for (const unit of building.units) {
          unit.monthlyCharges = unit.monthlyCharges.filter(
            (c) => !(Number(c.term) === Number(body.term) && c.expenseId === entry.expenseId)
          );
          // (`db.roundStatement`: the statement rounds the figure to the cent, and a
          // figure of 0 is stored as no rows, as buildingmanager does)
          const figureOf = db.roundStatement ? Math.round(entry.amount * 100) / 100 : entry.amount;
          if (figureOf === 0) continue;
          const share = Math.round(figureOf * unit.generalThousandths) / 1000;
          unit.monthlyCharges.push({
            term: body.term,
            expenseId: entry.expenseId,
            amount: share,
            inputAmount: db.roundStatement ? Math.round(entry.amount * 100) / 100 : entry.amount,
            description: entry.description
          });
          if (!unit.tenant) continue;
          const held = db.closed[unit.propertyId] ?? share;
          outcome.push({
            propertyId: unit.propertyId,
            tenantId: unit.tenant,
            tenantName: unit.tenant,
            expenseId: entry.expenseId,
            term: body.term,
            amount: share,
            status: 'billed',
            billedTerm: body.term,
            billedAmount: held
          });
        }
      }
      if (db.after503) {
        db.after503 = false;
        throw Object.assign(new Error('Request failed with status code 503'), {
          response: { status: 503, data: { message: SAVED_503, el: true } }
        });
      }
      return { data: { statementOutcome: outcome } };
    }
  }
}));
jest.unstable_mockModule('../managers/buildingmanager.js', () => ({
  buildE9Preview: async () => ({})
}));
jest.unstable_mockModule('../managers/pdfimportmanager.js', () => ({
  classifyAgainstExisting: async () => ({})
}));

const { confirmBills, parseBills } = await import('../managers/billmanager.js');
const { billIdentityKey } = await import('../managers/billidentity.js');
const inboxManager = await import('../managers/inboxmanager.js');

// ── the building of the census: 400 / 350 / 250‰, the third vacant (its owner pays) ─────
function freshBuilding() {
  return {
    _id: BUILDING,
    realmId: REALM,
    name: 'TB-ΟΔΟΣ ΓΑΜΑ 7',
    expenses: [
      {
        _id: EXPENSE,
        name: 'TB-Ρεύμα κοινόχρηστων',
        billingId: SUPPLY,
        allocationMethod: 'general_thousandths'
      }
    ],
    units: [
      { propertyId: 'p1', tenant: 'ΔΟΚΙΜΗ ΑΛΦΑ', generalThousandths: 400, monthlyCharges: [] },
      { propertyId: 'p2', tenant: 'ΔΟΚΙΜΗ ΒΗΤΑ', generalThousandths: 350, monthlyCharges: [] },
      { propertyId: 'p3', generalThousandths: 250, monthlyCharges: [] }
    ]
  };
}

const A = (extra = {}) => ({
  buildingId: BUILDING,
  expenseId: EXPENSE,
  expenseName: 'TB-Ρεύμα κοινόχρηστων',
  provider: 'deh',
  billingId: '9 99977103-016',
  totalAmount: 120,
  periodStart: '2026-10-05T00:00:00.000Z',
  periodEnd: '2026-11-04T00:00:00.000Z',
  issueDate: '2026-12-05T00:00:00.000Z',
  dueDate: '2026-12-28T00:00:00.000Z',
  term: DEC,
  chargeThisMonth: true,
  ...extra
});
const B = (extra = {}) =>
  A({
    totalAmount: 60,
    periodStart: '2026-11-04T00:00:00.000Z',
    periodEnd: '2026-12-03T00:00:00.000Z',
    issueDate: '2026-12-20T00:00:00.000Z',
    dueDate: '2027-01-12T00:00:00.000Z',
    ...extra
  });
const C = (extra = {}) =>
  A({
    totalAmount: 30,
    periodStart: '2026-12-03T00:00:00.000Z',
    periodEnd: '2026-12-21T00:00:00.000Z',
    issueDate: '2026-12-22T00:00:00.000Z',
    ...extra
  });

async function confirm(...bills) {
  let out;
  await confirmBills(
    { realm: { _id: REALM, name: 'ΔΟΚΙΜΗ' }, body: { bills } },
    { json: (x) => (out = x) }
  );
  return out;
}

/** A bill as the database holds it TODAY (before this change): no identity, no charge. */
function legacyBill(bill, extra = {}) {
  const doc = {
    _id: `legacy-${++db.seq}`,
    realmId: REALM,
    buildingId: bill.buildingId,
    expenseId: bill.expenseId,
    provider: bill.provider,
    billingId: bill.billingId,
    totalAmount: bill.totalAmount,
    originalTotalAmount: bill.totalAmount,
    periodStart: new Date(bill.periodStart),
    periodEnd: new Date(bill.periodEnd),
    issueDate: new Date(bill.issueDate),
    dueDate: new Date(bill.dueDate),
    term: bill.term,
    status: 'pending',
    receipts: [],
    createdDate: new Date('2026-12-06T09:00:00Z'),
    updatedDate: new Date('2026-12-06T09:00:00Z'),
    ...extra
  };
  db.bills.push(doc);
  return doc;
}

/** The month's figure of the expense as the building holds it (`inputAmount`). */
const figure = () =>
  db.buildings[BUILDING].units[0].monthlyCharges.find(
    (c) => Number(c.term) === DEC && c.expenseId === EXPENSE
  )?.inputAmount;
const rows = () =>
  db.buildings[BUILDING].units.map(
    (u) =>
      u.monthlyCharges.find((c) => Number(c.term) === DEC && c.expenseId === EXPENSE)
        ?.amount ?? null
  );
/** Put a figure on the month as the building's month panel does (by hand). */
function figureByHand(amount) {
  for (const u of db.buildings[BUILDING].units) {
    u.monthlyCharges = [
      {
        term: DEC,
        expenseId: EXPENSE,
        amount: Math.round(amount * u.generalThousandths) / 1000,
        inputAmount: amount,
        description: 'TB-Ρεύμα κοινόχρηστων'
      }
    ];
  }
}
const monthBills = () =>
  db.bills.filter((b) => Number(b.term) === DEC && b.expenseId === EXPENSE);

const COPY = 'Ο λογαριασμός αυτός έχει ήδη καταχωρηθεί για τον Δεκέμβριο 2026.';
const SAVED_503 =
  'Τα ποσά του μήνα αποθηκεύτηκαν, αλλά το ενοίκιο 1 μονάδας δεν ενημερώθηκε. Αποθηκεύστε ξανά για να ενημερωθεί.';
const OCCUPIED =
  'Η δαπάνη «TB-Ρεύμα κοινόχρηστων» έχει ήδη λογαριασμό για τον Δεκέμβριο 2026.';

beforeEach(() => {
  db.bills = [];
  db.seq = 0;
  db.posts = [];
  db.closed = {};
  db.items = {};
  db.pipelines = 0;
  db.oldUniqueIndex = false;
  db.syncs = 0;
  db.syncThrows = false;
  db.conflicts = 0;
  db.bridgeFails = false;
  db.blindOnce = false;
  db.loseAck = false;
  db.updateFails = false;
  db.failNthRead = 0;
  db.failReadAfterPost = undefined;
  db.lookupFails = false;
  db.roundStatement = false;
  db.failAfterInsert = 0;
  db.savedThen503 = false;
  db.after503 = false;
  db.syncRunning = false;
  db.buildings = { [BUILDING]: freshBuilding() };
});

// ─────────────────────────────────────────────────────────────────────────── A1
describe('A1 — the identity of a bill is what the document prints', () => {
  it('the normalised supply, the issue day, the period, the total in cents', () => {
    expect(billIdentityKey(A())).toBe(
      '999977103016|2026-12-05|2026-10-05|2026-11-04|12000|'
    );
    expect(billIdentityKey(A({ rfCode: 'RF33 9990 0000' }))).toBe(
      '999977103016|2026-12-05|2026-10-05|2026-11-04|12000|RF3399900000'
    );
    expect(billIdentityKey(A({ rfCode: 'RF1', paymentCode: '000000120 7' }))).toBe(
      '999977103016|2026-12-05|2026-10-05|2026-11-04|12000|0000001207'
    );
  });

  it('never a value the server fills in: the month, the dates of the record, the status', () => {
    const a = A();
    expect(
      billIdentityKey({
        ...a,
        term: 2027010100,
        createdDate: new Date(),
        updatedDate: new Date(),
        status: 'paid',
        chargedAmount: 7,
        _id: 'x'
      })
    ).toBe(billIdentityKey(a));
  });

  it('an absent part is empty; a bill with no dates still has a key from its supply and total', () => {
    expect(billIdentityKey(A({ issueDate: undefined }))).toBe(
      '999977103016||2026-10-05|2026-11-04|12000|'
    );
    expect(
      billIdentityKey({ billingId: SUPPLY, totalAmount: 120 })
    ).toBe('999977103016||||12000|');
  });

  it('a bill without a total has NO identity (empty): it is never a copy', () => {
    expect(billIdentityKey({ billingId: SUPPLY })).toBe('');
    expect(billIdentityKey({ billingId: SUPPLY, totalAmount: 'abc' })).toBe('');
  });

  it('a total that differs by a cent is another bill', () => {
    expect(billIdentityKey(A({ totalAmount: 120.01 }))).not.toBe(billIdentityKey(A()));
  });

  it('every bill written stores its identity and what it charged', async () => {
    await confirm(A());
    expect(monthBills()).toHaveLength(1);
    expect(monthBills()[0].identityKey).toBe(billIdentityKey(A()));
    expect(monthBills()[0].chargedAmount).toBe(120);
  });

  it('a bill that prints no issue day, given twice: the second is refused as a copy', async () => {
    const [first] = await confirm(A({ issueDate: undefined }));
    const [again] = await confirm(A({ issueDate: undefined, onOccupied: 'add' }));
    expect(again).toMatchObject({ saveFailed: true, status: 409, error: COPY, copyOf: first._id });
    expect(monthBills()).toHaveLength(1);
  });

  it('a double submit of one confirm stores ONE bill (the unique key), the other is told it is a copy', async () => {
    const [[first], [second]] = await Promise.all([confirm(A()), confirm(A())]);
    expect(monthBills()).toHaveLength(1);
    const kept = monthBills()[0];
    const answers = [first, second];
    expect(answers.filter((r) => !r.saveFailed)).toHaveLength(1);
    expect(answers.find((r) => r.saveFailed)).toStrictEqual({
      saveFailed: true,
      status: 409,
      error: COPY,
      el: true,
      copyOf: kept._id
    });
    // a duplicate on the identity is a copy: the indexes are not touched
    expect(db.syncs).toBe(0);
  });

  it('the schema: a PLAIN index on the month, a UNIQUE PARTIAL one on the identity', async () => {
    const real = await import('mongoose');
    const mongoose = real.default || real;
    const Bill = (await import('../../../common/src/collections/bill.ts')).default;
    const indexes = Bill.schema.indexes();
    const monthKey = indexes.find(
      ([f]) => JSON.stringify(f) === JSON.stringify({ realmId: 1, buildingId: 1, expenseId: 1, term: 1 })
    );
    expect(monthKey).toBeTruthy();
    expect(monthKey[1]?.unique).toBeFalsy();
    const identity = indexes.find(
      ([f]) =>
        JSON.stringify(f) ===
        JSON.stringify({ realmId: 1, buildingId: 1, expenseId: 1, term: 1, identityKey: 1 })
    );
    expect(identity?.[1]).toMatchObject({
      unique: true,
      partialFilterExpression: { identityKey: { $type: 'string' } }
    });
    expect(Bill.schema.path('identityKey')).toBeTruthy();
    expect(Bill.schema.path('chargedAmount')).toBeTruthy();
    expect(mongoose).toBeTruthy();
  });
});

// ─────────────────────────────────────────────────────────────────────────── A2
describe('A2 — the same bill given again is a copy, whatever else the request says', () => {
  it.each([
    ['with no word', {}],
    ['with «add»', { onOccupied: 'add' }],
    ['with «replace»', { onOccupied: 'replace' }],
    ['with the old replaceExisting', { replaceExisting: true }]
  ])('%s: refused 409 with the sentence, nothing written, nothing charged', async (_w, extra) => {
    const [saved] = await confirm(A());
    const posts = db.posts.length;
    const [row] = await confirm(A(extra));
    expect(row).toStrictEqual({
      saveFailed: true,
      status: 409,
      error: COPY,
      el: true,
      copyOf: saved._id
    });
    expect(monthBills()).toHaveLength(1);
    expect(db.posts).toHaveLength(posts);
    expect(db.pipelines).toBe(0);
    expect(figure()).toBe(120);
  });

  it('a bill stored before this change (no identity) is compared by the same parts, read from its fields', async () => {
    const old = legacyBill(A());
    // (charged by the legacy rule: the month's figure is its amount — V3 charges an
    // UNcharged copy instead)
    figureByHand(120);
    const [row] = await confirm(A({ onOccupied: 'add' }));
    expect(row).toMatchObject({ saveFailed: true, status: 409, error: COPY, copyOf: old._id });
    expect(monthBills()).toHaveLength(1);
    expect(db.posts).toHaveLength(0);
  });

  it('the same file twice in ONE batch: one bill, one charge, the second row is the copy', async () => {
    const [first, second] = await confirm(A(), A());
    expect(first.saveFailed).toBeUndefined();
    expect(second).toMatchObject({ saveFailed: true, status: 409, error: COPY, el: true });
    expect(monthBills()).toHaveLength(1);
    expect(db.posts).toHaveLength(1);
    expect(rows()).toEqual([48, 42, 30]);
  });

  it('a copy of a bill of ANOTHER month is not this check (another month keeps its own bill)', async () => {
    await confirm(A({ term: 2026110100 }));
    const [row] = await confirm(A());
    expect(row.saveFailed).toBeUndefined();
    expect(db.bills).toHaveLength(2);
  });

  it('the bell: a copy closes the item and returns the stored bill; nothing is charged twice', async () => {
    const [saved] = await confirm(A());
    db.items[I1] = {
      _id: I1,
      realmId: REALM,
      kind: 'bill',
      status: 'pending',
      parsed: { ...A(), proposedTerm: DEC }
    };
    let out;
    await inboxManager.confirm(
      {
        realm: { _id: REALM, name: 'ΔΟΚΙΜΗ' },
        params: { id: I1 },
        body: { buildingId: BUILDING, expenseId: EXPENSE, chargeThisMonth: true }
      },
      { json: (x) => (out = x) }
    );
    expect(db.items[I1].status).toBe('confirmed');
    expect(out).toMatchObject({ _id: saved._id, copy: true });
    expect(monthBills()).toHaveLength(1);
    expect(db.posts).toHaveLength(1);
  });

  it('the bell: ANOTHER bill of an occupied month with no choice → the 409, the item stays pending', async () => {
    await confirm(A());
    db.items[I2] = {
      _id: I2,
      realmId: REALM,
      kind: 'bill',
      status: 'pending',
      parsed: { ...B(), proposedTerm: DEC }
    };
    const answer = {};
    await inboxManager.confirm(
      {
        realm: { _id: REALM },
        params: { id: I2 },
        body: { buildingId: BUILDING, expenseId: EXPENSE, chargeThisMonth: true }
      },
      {
        status(code) {
          answer.status = code;
          return this;
        },
        json(x) {
          answer.body = x;
        }
      }
    );
    // T6: the 409 carries the amounts that stand there, so the card can offer the choice
    expect(answer).toEqual({
      status: 409,
      body: { status: 409, message: OCCUPIED, el: true, existingAmounts: [120] }
    });
    expect(db.items[I2].status).toBe('pending');
  });

  it('the bell: «add» from the card adds the bill', async () => {
    await confirm(A());
    db.items[I3] = {
      _id: I3,
      realmId: REALM,
      kind: 'bill',
      status: 'pending',
      parsed: { ...B(), proposedTerm: DEC }
    };
    let out;
    await inboxManager.confirm(
      {
        realm: { _id: REALM },
        params: { id: I3 },
        body: {
          buildingId: BUILDING,
          expenseId: EXPENSE,
          chargeThisMonth: true,
          onOccupied: 'add'
        }
      },
      { json: (x) => (out = x) }
    );
    expect(db.items[I3].status).toBe('confirmed');
    expect(out).toMatchObject({ charged: true, monthSum: 180, monthBills: 2 });
    expect(rows()).toEqual([72, 63, 45]);
  });
});

// ─────────────────────────────────────────────────────────────────────────── A3
describe('A3 — another bill in an occupied month is kept only on the landlord’s word', () => {
  it('with neither «add» nor «replace»: the 409 and the sentence of today, nothing written', async () => {
    await confirm(A());
    const [row] = await confirm(B());
    expect(row).toStrictEqual({
      saveFailed: true,
      status: 409,
      error: OCCUPIED,
      el: true,
      existingAmounts: [120]
    });
    expect(monthBills()).toHaveLength(1);
    expect(figure()).toBe(120);
  });

  it('a word the server does not know is no word', async () => {
    await confirm(A());
    const [row] = await confirm(B({ onOccupied: 'both' }));
    expect(row.error).toBe(OCCUPIED);
    expect(monthBills()).toHaveLength(1);
  });

  it('«add»: both bills are stored', async () => {
    await confirm(A());
    const [row] = await confirm(B({ onOccupied: 'add' }));
    expect(row.saveFailed).toBeUndefined();
    expect(monthBills().map((b) => b.totalAmount).sort()).toEqual([120, 60].sort());
  });

  it('«replace» with ONE bill there: as today, one bill holding B', async () => {
    const [a] = await confirm(A());
    const [row] = await confirm(B({ onOccupied: 'replace' }));
    expect(row.saveFailed).toBeUndefined();
    expect(monthBills()).toHaveLength(1);
    expect(monthBills()[0]).toMatchObject({ _id: a._id, totalAmount: 60 });
    expect(rows()).toEqual([24, 21, 15]);
  });

  it('the old replaceExisting still means «replace»', async () => {
    await confirm(A());
    await confirm(B({ replaceExisting: true }));
    expect(monthBills()).toHaveLength(1);
    expect(monthBills()[0].totalAmount).toBe(60);
  });

  it('«replace» with TWO bills there: refused like today’s 409, nothing changed', async () => {
    await confirm(A());
    await confirm(B({ onOccupied: 'add' }));
    const [row] = await confirm(C({ onOccupied: 'replace' }));
    expect(row).toStrictEqual({
      saveFailed: true,
      status: 409,
      error: OCCUPIED,
      el: true,
      existingAmounts: [120, 60]
    });
    expect(db.pipelines).toBe(0);
    expect(monthBills().map((b) => b.totalAmount).sort()).toEqual([120, 60].sort());
    expect(figure()).toBe(180);
  });

  it('an empty month takes the bill with any word, or none', async () => {
    const [row] = await confirm(A({ onOccupied: 'add' }));
    expect(row.saveFailed).toBeUndefined();
    expect(monthBills()).toHaveLength(1);
  });
});

// ───────────────────────────────────────────────────────────────────────── B1, B2
describe('B1/B2 — the month’s figure is the sum of the bills that were charged', () => {
  it('A then B with «add», both charged: the figure 180, the rows 72 / 63 / 45', async () => {
    await confirm(A());
    expect(figure()).toBe(120);
    expect(rows()).toEqual([48, 42, 30]);
    await confirm(B({ onOccupied: 'add' }));
    expect(figure()).toBe(180);
    expect(rows()).toEqual([72, 63, 45]);
    expect(monthBills().map((b) => b.chargedAmount).sort()).toEqual([120, 60].sort());
  });

  it('computed from the bills, never «the figure that is there plus this one»', async () => {
    await confirm(A());
    figureByHand(500);
    await confirm(B({ onOccupied: 'add' }));
    expect(figure()).toBe(180);
  });

  it('a bill’s chargeable amount is what it puts in, else its total', async () => {
    await confirm(A({ chargeableAmount: 100 }));
    await confirm(B({ onOccupied: 'add', chargeableAmount: 50 }));
    expect(figure()).toBe(150);
    expect(monthBills().map((b) => b.chargedAmount).sort()).toEqual([100, 50].sort());
  });

  it('a bill recorded with the charge OFF puts 0: the rows stay A’s; a later bill C charged sums A and C', async () => {
    await confirm(A());
    const [b] = await confirm(B({ onOccupied: 'add', chargeThisMonth: false }));
    expect(b.charged).toBeUndefined();
    expect(monthBills()).toHaveLength(2);
    expect(monthBills().find((x) => x.totalAmount === 60).chargedAmount).toBe(0);
    expect(rows()).toEqual([48, 42, 30]);
    const [c] = await confirm(C({ onOccupied: 'add' }));
    expect(figure()).toBe(150);
    expect(c).toMatchObject({ monthSum: 150, monthBills: 2 });
  });

  it('the bridge re-sends the other expenses of the month and sends the SUM for this one', async () => {
    await confirm(A());
    await confirm(B({ onOccupied: 'add' }));
    expect(db.posts.at(-1).expenses).toEqual([
      { expenseId: EXPENSE, amount: 180, description: 'TB-Ρεύμα κοινόχρηστων' }
    ]);
  });
});

// ─────────────────────────────────────────────────────────────────────────── B3
describe('B3 — a bill stored before this change (today’s stored shape)', () => {
  it('charged (the month’s figure equals its amount to the cent): counted, and the finding is written on it', async () => {
    const old = legacyBill(A());
    figureByHand(120);
    const [row] = await confirm(B({ onOccupied: 'add' }));
    expect(row).toMatchObject({ charged: true, monthSum: 180, monthBills: 2 });
    expect(figure()).toBe(180);
    expect(rows()).toEqual([72, 63, 45]);
    expect(db.bills.find((b) => b._id === old._id).chargedAmount).toBe(120);
  });

  it('the figure was changed by hand before B: the old bill is not counted, the figure becomes B’s alone', async () => {
    const old = legacyBill(A());
    figureByHand(100);
    const [row] = await confirm(B({ onOccupied: 'add' }));
    expect(row).toMatchObject({ monthSum: 60, monthBills: 1 });
    expect(figure()).toBe(60);
    expect(db.bills.find((b) => b._id === old._id).chargedAmount).toBe(0);
  });

  it('a cent apart is not equal', async () => {
    legacyBill(A());
    figureByHand(120.01);
    await confirm(B({ onOccupied: 'add' }));
    expect(figure()).toBe(60);
  });

  it('a month with no figure at all: the old bill was not charged', async () => {
    legacyBill(A());
    await confirm(B({ onOccupied: 'add' }));
    expect(figure()).toBe(60);
  });

  it('its chargeable amount, when it has one, is what is compared and counted', async () => {
    legacyBill(A(), { chargeableAmount: 50 });
    figureByHand(50);
    await confirm(B({ onOccupied: 'add' }));
    expect(figure()).toBe(110);
  });

  it('read once: a later bill reads what was written, not the figure again', async () => {
    const old = legacyBill(A());
    figureByHand(120);
    await confirm(B({ onOccupied: 'add', chargeThisMonth: false }));
    expect(db.bills.find((b) => b._id === old._id).chargedAmount).toBe(120);
    await confirm(C({ onOccupied: 'add' }));
    expect(figure()).toBe(150);
  });
});

// ─────────────────────────────────────────────────────────────────────────── B4
describe('B4 — a replace writes the new bill’s values and its chargeable amount', () => {
  it('charge on: the stored chargeable is B’s (none), the charged amount B’s, the sum follows', async () => {
    await confirm(A({ chargeableAmount: 100 }));
    expect(figure()).toBe(100);
    await confirm(B({ onOccupied: 'replace' }));
    const [only] = monthBills();
    expect(only.totalAmount).toBe(60);
    expect('chargeableAmount' in only).toBe(false);
    expect(only.chargedAmount).toBe(60);
    expect(only.identityKey).toBe(billIdentityKey(B()));
    expect(figure()).toBe(60);
  });

  it('charge on, B states its own chargeable amount: that is stored and charged', async () => {
    await confirm(A());
    await confirm(B({ onOccupied: 'replace', chargeableAmount: 40 }));
    const [only] = monthBills();
    expect(only).toMatchObject({ totalAmount: 60, chargeableAmount: 40, chargedAmount: 40 });
    expect(figure()).toBe(40);
  });

  it('charge off: the old charge is taken back (BILLUNDO B), the bill charges nothing', async () => {
    await confirm(A());
    await confirm(B({ onOccupied: 'replace', chargeThisMonth: false, chargeableAmount: 40 }));
    const [only] = monthBills();
    expect(only).toMatchObject({ totalAmount: 60, chargeableAmount: 40, chargedAmount: 0 });
    expect(figure()).toBeUndefined();
  });
});

// ─────────────────────────────────────────────────────────────────────────── B5
describe('B5 — the answer says the month’s sum and the number of bills in it', () => {
  it('one bill: its own figure, one bill', async () => {
    const [row] = await confirm(A());
    expect(row).toMatchObject({ charged: true, monthSum: 120, monthBills: 1 });
  });

  it('two: the sum and two; each tenant’s outcome is what his rent holds', async () => {
    await confirm(A());
    const [row] = await confirm(B({ onOccupied: 'add' }));
    expect(row).toMatchObject({ monthSum: 180, monthBills: 2 });
    expect(
      row.chargeOutcome.map((o) => [o.propertyId, o.amount, o.billedAmount])
    ).toEqual([
      ['p1', 72, 72],
      ['p2', 63, 63]
    ]);
  });

  it('a tenant whose month was closed holds less than his share: the outcome says so (billedAmount)', async () => {
    await confirm(A());
    db.closed.p1 = 48; // his December rent was paid with A's share on it
    const [row] = await confirm(B({ onOccupied: 'add' }));
    expect(row.chargeOutcome.find((o) => o.propertyId === 'p1')).toMatchObject({
      amount: 72,
      billedAmount: 48
    });
  });
});

// ─────────────────────────────────────────────── must-hold 11 (the index of a copy)
describe('a database copy made before this change still holds the old unique index', () => {
  it('the first second bill repairs it once, is stored, and is charged once', async () => {
    await confirm(A());
    db.oldUniqueIndex = true; // restored under the running api
    const posts = db.posts.length;
    const [row] = await confirm(B({ onOccupied: 'add' }));
    expect(row).toMatchObject({ charged: true, monthSum: 180, monthBills: 2 });
    expect(db.syncs).toBe(1);
    expect(monthBills()).toHaveLength(2);
    expect(db.posts).toHaveLength(posts + 1);
    expect(rows()).toEqual([72, 63, 45]);
    // repaired: the next one needs nothing
    await confirm(C({ onOccupied: 'add' }));
    expect(db.syncs).toBe(1);
  });

  it('the repair fails: today’s 409 and sentence, nothing stored, nothing charged', async () => {
    await confirm(A());
    db.oldUniqueIndex = true;
    db.syncThrows = true;
    const posts = db.posts.length;
    const [row] = await confirm(B({ onOccupied: 'add' }));
    expect(row).toStrictEqual({
      saveFailed: true,
      status: 409,
      error: OCCUPIED,
      el: true,
      existingAmounts: [120]
    });
    expect(db.syncs).toBe(1);
    expect(monthBills()).toHaveLength(1);
    expect(db.posts).toHaveLength(posts);
  });
});

// ───────────────────────────────────────────────────────── must-hold 9 (the repeat)
describe('the same confirm repeated after its answer was lost', () => {
  it('is refused as a copy; the figure is unchanged', async () => {
    await confirm(A());
    await confirm(B({ onOccupied: 'add' }));
    const posts = db.posts.length;
    const [again] = await confirm(B({ onOccupied: 'add' }));
    expect(again).toMatchObject({ saveFailed: true, status: 409, error: COPY });
    expect(db.posts).toHaveLength(posts);
    expect(figure()).toBe(180);
    expect(monthBills()).toHaveLength(2);
  });

  it('also for a bill stored before this change, after the legacy rule wrote on it', async () => {
    legacyBill(A());
    figureByHand(120);
    await confirm(B({ onOccupied: 'add' }));
    const [again] = await confirm(B({ onOccupied: 'add' }));
    expect(again.error).toBe(COPY);
    expect(figure()).toBe(180);
  });
});

// ─────────────────────────────────────────────────────── the upload window's parse
describe('parse — what the card is told about the month', () => {
  const file = { originalname: 'TB-A.pdf', buffer: Buffer.from('x') };
  const read = (bill) => ({
    success: true,
    rawText: '',
    bill: {
      provider: 'deh',
      billingId: bill.billingId,
      billingIdNormalized: SUPPLY,
      totalAmount: bill.totalAmount,
      periodStart: new Date(bill.periodStart),
      periodEnd: new Date(bill.periodEnd),
      issueDate: new Date(bill.issueDate),
      dueDate: new Date(bill.dueDate)
    }
  });
  async function parse(bill) {
    parsed = read(bill);
    let out;
    await parseBills({ realm: { _id: REALM }, files: [file] }, { json: (x) => (out = x) });
    return out[0];
  }

  it('an empty month: nothing there, no copy', async () => {
    const r = await parse(A());
    expect(r.existingAmount).toBeUndefined();
    expect(r.existingAmounts).toBeUndefined();
    expect(r.copy).toBeUndefined();
  });

  it('A there, B read: every amount there, not a copy', async () => {
    await confirm(A());
    const r = await parse(B());
    expect(r.existingAmount).toBe(120);
    expect(r.existingAmounts).toEqual([120]);
    expect(r.copy).toBeUndefined();
  });

  it('A there, A read again: a copy', async () => {
    await confirm(A());
    const r = await parse(A());
    expect(r.copy).toBe(true);
  });

  it('two there: both amounts', async () => {
    await confirm(A());
    await confirm(B({ onOccupied: 'add' }));
    const r = await parse(C());
    expect(r.existingAmounts.sort()).toEqual([120, 60].sort());
  });
});

// ────────────────────────────────────────────────────────────── the bell's list
describe('GET /inbox — what the bell card is told about the month', () => {
  const item = (bill) => ({
    _id: I9,
    realmId: REALM,
    kind: 'bill',
    status: 'pending',
    parsed: { ...bill, proposedTerm: DEC },
    suggestedMatch: { buildingId: BUILDING, expenseId: EXPENSE }
  });
  async function list() {
    let out;
    await inboxManager.list({ realm: { _id: REALM } }, { json: (x) => (out = x) });
    return out[0];
  }

  it('an empty month: nothing said', async () => {
    db.items[I9] = item(B());
    const it = await list();
    expect(it.existingAmounts).toBeUndefined();
    expect(it.copy).toBeUndefined();
  });

  it('another bill there: its amount, not a copy', async () => {
    await confirm(A());
    db.items[I9] = item(B());
    const it = await list();
    expect(it.existingAmounts).toEqual([120]);
    expect(it.copy).toBeUndefined();
  });

  it('the same bill there: a copy', async () => {
    await confirm(A());
    db.items[I9] = item(A());
    expect((await list()).copy).toBe(true);
  });
});

// ════════════════════════════════════════════ after the review (FIX-1, 23/12/2026)
// ─────────────────────────────────────────────────────────────── T1: one at a time
describe('T1 — one confirm of a building at a time, and no half-written confirm', () => {
  it('two different bills at once on an empty month, no word: one stored, the other 409 occupied', async () => {
    const [[a], [b]] = await Promise.all([confirm(A()), confirm(B())]);
    expect(monthBills()).toHaveLength(1);
    expect([a, b].filter((r) => r.saveFailed).map((r) => r.error)).toEqual([OCCUPIED]);
  });

  it('from A=120, «add» 60 and «add» 33,33 at once: three bills, 213,33 → 85,33 / 74,67 / 53,33', async () => {
    await confirm(A());
    const C3333 = C({ totalAmount: 33.33, onOccupied: 'add' });
    const [[b], [c]] = await Promise.all([confirm(B({ onOccupied: 'add' })), confirm(C3333)]);
    expect([b.chargeError, c.chargeError]).toEqual([undefined, undefined]);
    expect(monthBills()).toHaveLength(3);
    expect(figure()).toBe(213.33);
    expect(rows()).toEqual([85.332, 74.6655, 53.3325].map((n) => Math.round(n * 1000) / 1000));
  });

  it('«add» 60 racing «replace» 33,33: the figure is the sum of what is stored', async () => {
    await confirm(A());
    await Promise.all([
      confirm(B({ onOccupied: 'add' })),
      confirm(C({ totalAmount: 33.33, onOccupied: 'replace' }))
    ]);
    const stored = monthBills().reduce((s, b) => s + b.chargedAmount, 0);
    expect(figure()).toBe(Math.round(stored * 100) / 100);
  });

  it('a refused confirm leaves a legacy bill untouched; then 99 by hand and a valid «add» 60 → 24 / 21 / 15', async () => {
    const old = legacyBill(A());
    figureByHand(120);
    const [refused] = await confirm(
      B({ onOccupied: 'add', issueDate: '', dueDate: 'not-a-date' })
    );
    expect(refused.saveFailed).toBe(true);
    expect('chargedAmount' in db.bills.find((x) => x._id === old._id)).toBe(false);
    expect(monthBills()).toHaveLength(1);
    figureByHand(99);
    await confirm(B({ onOccupied: 'add' }));
    expect(figure()).toBe(60);
    expect(rows()).toEqual([24, 21, 15]);
  });

  it('a bridge that fails: the new bill says it put 0, the answer says the charge failed, the next add sums without it', async () => {
    await confirm(A());
    db.bridgeFails = true;
    const [b] = await confirm(B({ onOccupied: 'add' }));
    expect(b.chargeError).toBeTruthy();
    expect(monthBills().find((x) => x.totalAmount === 60).chargedAmount).toBe(0);
    db.bridgeFails = false;
    await confirm(C({ onOccupied: 'add' }));
    expect(figure()).toBe(150);
  });

  it('a replace whose bridge fails: the bill says again what it had put in', async () => {
    await confirm(A());
    db.bridgeFails = true;
    await confirm(B({ onOccupied: 'replace' }));
    expect(monthBills()[0]).toMatchObject({ totalAmount: 60, chargedAmount: 120 });
    expect(figure()).toBe(120);
  });

  it('a version conflict of the building is tried again (up to three times, the sum read again)', async () => {
    await confirm(A());
    db.conflicts = 2;
    const posts = db.posts.length;
    const [b] = await confirm(B({ onOccupied: 'add' }));
    expect(b).toMatchObject({ charged: true, monthSum: 180 });
    expect(db.posts.length - posts).toBe(3);
    expect(figure()).toBe(180);
    db.conflicts = 3;
    const [c] = await confirm(C({ onOccupied: 'add' }));
    expect(c.chargeError).toBeTruthy();
    expect(monthBills().find((x) => x.totalAmount === 30).chargedAmount).toBe(0);
    expect(figure()).toBe(180);
  });

  it('the same document stored by another process after the lookup: the copy answer, the indexes not touched', async () => {
    const [first] = await confirm(A());
    db.blindOnce = true;
    const [again] = await confirm(A({ onOccupied: 'add' }));
    expect(again).toMatchObject({ saveFailed: true, status: 409, error: COPY, copyOf: first._id });
    expect(db.syncs).toBe(0);
    expect(monthBills()).toHaveLength(1);
  });

  it('the old unique index present and two adds at once: both stored, one sync', async () => {
    await confirm(A());
    db.oldUniqueIndex = true;
    await Promise.all([confirm(B({ onOccupied: 'add' })), confirm(C({ onOccupied: 'add' }))]);
    expect(monthBills()).toHaveLength(3);
    expect(db.syncs).toBe(1);
    expect(figure()).toBe(210);
  });
});

// ───────────────────────────────────────────────── T2: the document as it was read
describe('T2 — the identity is of the document as the parser read it', () => {
  it('confirmed with the amount edited to 121, then the same paper again: a copy, one bill of 121', async () => {
    const readKey = billIdentityKey(A());
    await confirm(A({ totalAmount: 121, identityKey: readKey }));
    expect(monthBills()).toEqual([expect.objectContaining({ totalAmount: 121, identityKey: readKey })]);
    const [again] = await confirm(A({ identityKey: readKey, onOccupied: 'add' }));
    expect(again).toMatchObject({ saveFailed: true, status: 409, error: COPY });
    expect(monthBills()).toHaveLength(1);
    expect(figure()).toBe(121);
  });

  it('two documents alike but for the payment code they print are two bills', async () => {
    await confirm(A({ paymentCode: '000000120 3' }));
    const [b] = await confirm(A({ paymentCode: '000000120 9' }));
    expect(b).toMatchObject({ saveFailed: true, error: OCCUPIED });
    const [added] = await confirm(A({ paymentCode: '000000120 9', onOccupied: 'add' }));
    expect(added.saveFailed).toBeUndefined();
    expect(monthBills()).toHaveLength(2);
  });

  it('the parse returns the key it computed from what it read', async () => {
    parsed = {
      success: true,
      rawText: '',
      bill: {
        provider: 'deh',
        billingId: '9 99977103-016',
        billingIdNormalized: SUPPLY,
        totalAmount: 120,
        periodStart: new Date('2026-10-05T00:00:00Z'),
        periodEnd: new Date('2026-11-04T00:00:00Z'),
        issueDate: new Date('2026-12-05T00:00:00Z'),
        rfCode: 'RF33'
      }
    };
    let out;
    await parseBills(
      { realm: { _id: REALM }, files: [{ originalname: 'TB.pdf', buffer: Buffer.from('x') }] },
      { json: (x) => (out = x) }
    );
    expect(out[0].identityKey).toBe('999977103016|2026-12-05|2026-10-05|2026-11-04|12000|RF33');
  });

  it('the bell: a key sent with the request is ignored, the item’s reading decides', async () => {
    await confirm(A());
    db.items[I3] = {
      _id: I3,
      realmId: REALM,
      kind: 'bill',
      status: 'pending',
      parsed: { ...B(), proposedTerm: DEC }
    };
    const answer = {};
    await inboxManager.confirm(
      {
        realm: { _id: REALM },
        params: { id: I3 },
        body: {
          buildingId: BUILDING,
          expenseId: EXPENSE,
          chargeThisMonth: true,
          identityKey: billIdentityKey(A())
        }
      },
      {
        status(code) {
          answer.status = code;
          return this;
        },
        json(x) {
          answer.body = x;
        }
      }
    );
    // not closed as a copy of A: another bill, which needs the landlord's choice
    expect(answer.status).toBe(409);
    expect(answer.body.message).toBe(OCCUPIED);
    expect(db.items[I3].status).toBe('pending');
  });
});

// ──────────────────────────────────────────────────── T3: added first, rounded once
describe('T3 — the sum is added first and the statement route rounds it', () => {
  it('one bill sends exactly its own amount (as on nas): 0,005', async () => {
    await confirm(A({ totalAmount: 120, chargeableAmount: 0.005 }));
    expect(db.posts.at(-1).expenses[0].amount).toBe(0.005);
  });

  it('0,004 + 0,004 → 0,008 sent', async () => {
    await confirm(A({ chargeableAmount: 0.004 }));
    await confirm(B({ chargeableAmount: 0.004, onOccupied: 'add' }));
    expect(db.posts.at(-1).expenses[0].amount).toBe(0.008);
  });
});

// ─────────────────────────────────────────────────── T4: the counts of the answer
describe('T4 — the answer carries the bills stored and the bills charged', () => {
  it('A stored with the charge off, B added with it on: 60, one charged of two stored', async () => {
    await confirm(A({ chargeThisMonth: false }));
    const [b] = await confirm(B({ onOccupied: 'add' }));
    expect(b).toMatchObject({ monthSum: 60, monthBills: 1, monthStored: 2 });
  });
});

// ════════════════════════════════════════ after the second review (FIX-2, 23/12/2026)
describe('U1 — the bill says it was charged only when the month’s figure holds it', () => {
  it('the statement saved and then answered 503: the figure 180, both bills charged, the answer «charged» with the error', async () => {
    await confirm(A());
    db.savedThen503 = true;
    const [b] = await confirm(B({ onOccupied: 'add' }));
    expect(figure()).toBe(180);
    expect(monthBills().map((x) => x.chargedAmount).sort()).toEqual([120, 60].sort());
    expect(b).toMatchObject({
      charged: true,
      chargeRequested: true,
      statementError: SAVED_503,
      statementErrorEl: true,
      monthSum: 180
    });
    expect(b.saveFailed).toBeUndefined();
    expect(b.chargeError).toBeUndefined();
  });

  it('a replace in that state: the replaced bill says 60', async () => {
    await confirm(A());
    db.savedThen503 = true;
    await confirm(B({ onOccupied: 'replace' }));
    expect(figure()).toBe(60);
    expect(monthBills()).toEqual([expect.objectContaining({ totalAmount: 60, chargedAmount: 60 })]);
  });

  it('an error between the insert and the bridge: stored with 0, «stored, not charged», the next add sums without it', async () => {
    await confirm(A());
    db.failAfterInsert = db.bills.length;
    const [b] = await confirm(B({ onOccupied: 'add' }));
    expect(b.saveFailed).toBeUndefined();
    expect(b).toMatchObject({ chargeRequested: true, chargeError: 'connection reset' });
    expect(monthBills().find((x) => x.totalAmount === 60).chargedAmount).toBe(0);
    expect(figure()).toBe(120);
    await confirm(C({ onOccupied: 'add' }));
    expect(figure()).toBe(150);
  });

  it('the bridge refused before any save: a new bill 0, a replaced one what it had (holds)', async () => {
    await confirm(A());
    db.bridgeFails = true;
    const [b] = await confirm(B({ onOccupied: 'add' }));
    expect(b.charged).toBeUndefined();
    expect(b.chargeError).toBeTruthy();
    expect(monthBills().find((x) => x.totalAmount === 60).chargedAmount).toBe(0);
    expect(figure()).toBe(120);
  });
});

describe('U2 — one building has one name', () => {
  it('«add» 60 on the id and «add» 33,33 on its upper-case form at once, from 120: three bills under one id, 213,33', async () => {
    await confirm(A());
    await Promise.all([
      confirm(B({ onOccupied: 'add' })),
      confirm(C({ totalAmount: 33.33, onOccupied: 'add', buildingId: BUILDING.toUpperCase() }))
    ]);
    expect(db.bills.map((b) => b.buildingId)).toEqual([BUILDING, BUILDING, BUILDING]);
    expect(monthBills()).toHaveLength(3);
    expect(figure()).toBe(213.33);
  });

  it('an expense id in another case is the same expense', async () => {
    await confirm(A());
    const [b] = await confirm(B({ onOccupied: 'add', expenseId: EXPENSE.toUpperCase() }));
    expect(b.saveFailed).toBeUndefined();
    expect(monthBills()).toHaveLength(2);
    expect(figure()).toBe(180);
  });
});

describe('U3 — a copy by either key', () => {
  it('the same reading sent with a malformed key: a copy', async () => {
    await confirm(A());
    const [again] = await confirm(A({ identityKey: 'garbage', onOccupied: 'add' }));
    expect(again).toMatchObject({ saveFailed: true, status: 409, error: COPY });
    expect(monthBills()).toHaveLength(1);
    expect(figure()).toBe(120);
  });

  it('the same fields sent with a well-formed key of another reading: a copy by the fields', async () => {
    await confirm(A());
    const other = billIdentityKey(A({ rfCode: 'RF99' }));
    const [again] = await confirm(A({ identityKey: other, onOccupied: 'add' }));
    expect(again).toMatchObject({ saveFailed: true, status: 409, error: COPY });
    expect(monthBills()).toHaveLength(1);
  });

  it('a well-formed key sent is the one stored; a malformed one is not', async () => {
    const key = billIdentityKey(A());
    await confirm(A({ totalAmount: 121, identityKey: key }));
    expect(monthBills()[0].identityKey).toBe(key);
    await confirm(B({ identityKey: 'garbage', onOccupied: 'add' }));
    expect(monthBills()[1].identityKey).toBe(billIdentityKey(B()));
  });
});

describe('U4 — one index repair at a time in the process', () => {
  it('the old index present, two adds at once on TWO buildings: both stored, one repair', async () => {
    const OTHER = 'b0000000000000000000000b';
    db.buildings[OTHER] = { ...freshBuilding(), _id: OTHER };
    await confirm(A());
    await confirm(A({ buildingId: OTHER }));
    db.oldUniqueIndex = true;
    const [[x], [y]] = await Promise.all([
      confirm(B({ onOccupied: 'add' })),
      confirm(B({ onOccupied: 'add', buildingId: OTHER }))
    ]);
    expect([x.saveFailed, y.saveFailed]).toEqual([undefined, undefined]);
    expect(db.bills).toHaveLength(4);
    expect(db.syncs).toBe(1);
  });
});

describe('U5 — the month’s numbers are in the answer also with the charge off', () => {
  it('120 on, then 60 off with «Προσθήκη»: 120, one charged of two', async () => {
    await confirm(A());
    const [b] = await confirm(B({ onOccupied: 'add', chargeThisMonth: false }));
    expect(b).toMatchObject({ monthSum: 120, monthBills: 1, monthStored: 2 });
  });
});

// ═════════════════════════════════════ after the third review (FIX-3, 23/12/2026)
describe('V1 — the read-back: no rows is a figure of 0, half a cent is inside', () => {
  it('120 charged, replaced by a bill of 60 with chargeable 0: charged, 0, no rows; then add 33,33 → 13,33 / 11,67 / 8,33', async () => {
    await confirm(A());
    const [r] = await confirm(B({ onOccupied: 'replace', chargeableAmount: 0 }));
    expect(r).toMatchObject({ charged: true });
    expect(r.chargeError).toBeUndefined();
    expect(monthBills()).toEqual([expect.objectContaining({ totalAmount: 60, chargedAmount: 0 })]);
    expect(rows()).toEqual([null, null, null]);
    await confirm(C({ totalAmount: 33.33, onOccupied: 'add' }));
    expect(figure()).toBe(33.33);
  });

  it('a FIRST bill with chargeable 0: charged, no failure reported', async () => {
    const [r] = await confirm(A({ chargeableAmount: 0 }));
    expect(r).toMatchObject({ charged: true });
    expect(r.chargeError).toBeUndefined();
  });

  it('one bill of 0,005 (stored by the statement as 0,01): charged with 0,005; then add 33,33 → 33,335 sent', async () => {
    db.roundStatement = true;
    const [r] = await confirm(A({ chargeableAmount: 0.005 }));
    expect(r).toMatchObject({ charged: true });
    expect(monthBills()[0].chargedAmount).toBe(0.005);
    await confirm(C({ totalAmount: 33.33, onOccupied: 'add' }));
    expect(db.posts.at(-1).expenses[0].amount).toBe(33.335);
    expect(figure()).toBe(33.34);
  });

  it('0,004 then 0,004: both counted, 0,008 sent', async () => {
    db.roundStatement = true;
    await confirm(A({ chargeableAmount: 0.004 }));
    await confirm(B({ chargeableAmount: 0.004, onOccupied: 'add' }));
    expect(monthBills().map((x) => x.chargedAmount)).toEqual([0.004, 0.004]);
    expect(db.posts.at(-1).expenses[0].amount).toBe(0.008);
  });
});

describe('V2 — a write that committed while its answer was lost', () => {
  it.each([
    ['an add', async () => confirm(A()), () => B({ onOccupied: 'add' })],
    ['a first bill', async () => {}, () => A()],
    ['a replace', async () => confirm(A()), () => B({ onOccupied: 'replace' })]
  ])('%s: the bill in the answer, chargeError, never saveFailed', async (_w, before, bill) => {
    await before();
    db.loseAck = true;
    const [r] = await confirm(bill());
    expect(r.saveFailed).toBeUndefined();
    expect(r.chargeError).toBeTruthy();
    expect(r._id).toBeTruthy();
  });
});

describe('V3 — «charge later»: the same bill again with the charge on charges a stored bill that was not', () => {
  it('A stored with the charge off; A again with it on → one bill, 48 / 42 / 30; again → a copy', async () => {
    await confirm(A({ chargeThisMonth: false }));
    const [r] = await confirm(A({ identityKey: billIdentityKey(A()) }));
    expect(r).toMatchObject({ chargedStored: true, charged: true, monthSum: 120 });
    expect(monthBills()).toEqual([expect.objectContaining({ chargedAmount: 120 })]);
    expect(rows()).toEqual([48, 42, 30]);
    const [again] = await confirm(A());
    expect(again).toMatchObject({ saveFailed: true, status: 409, error: COPY });
  });

  it('with the charge off it stays a copy', async () => {
    await confirm(A({ chargeThisMonth: false }));
    const [r] = await confirm(A({ chargeThisMonth: false }));
    expect(r).toMatchObject({ saveFailed: true, error: COPY });
  });

  it('A charged and B stored uncharged → B again with the charge on → 72 / 63 / 45, two bills', async () => {
    await confirm(A());
    await confirm(B({ onOccupied: 'add', chargeThisMonth: false }));
    const [r] = await confirm(B({ identityKey: billIdentityKey(B()) }));
    expect(r).toMatchObject({ chargedStored: true, charged: true, monthSum: 180 });
    expect(monthBills()).toHaveLength(2);
    expect(rows()).toEqual([72, 63, 45]);
  });

  it('«stored, not charged» because the building had no units; units added; again with the charge on → charged', async () => {
    const units = db.buildings[BUILDING].units;
    db.buildings[BUILDING].units = [];
    const [first] = await confirm(A());
    expect(first.chargeError).toBeTruthy();
    db.buildings[BUILDING].units = units;
    const [r] = await confirm(A({ identityKey: billIdentityKey(A()) }));
    expect(r).toMatchObject({ chargedStored: true, charged: true });
    expect(monthBills()).toEqual([expect.objectContaining({ chargedAmount: 120 })]);
  });

  it('the bell: a copy item of an uncharged bill, the charge on → the stored bill charged, the item closed', async () => {
    await confirm(A({ chargeThisMonth: false }));
    db.items[I1] = {
      _id: I1,
      realmId: REALM,
      kind: 'bill',
      status: 'pending',
      parsed: { ...A(), proposedTerm: DEC },
      suggestedMatch: { buildingId: BUILDING, expenseId: EXPENSE }
    };
    let listed;
    await inboxManager.list({ realm: { _id: REALM } }, { json: (x) => (listed = x) });
    expect(listed[0]).toMatchObject({ copy: true, copyUncharged: true });
    let out;
    await inboxManager.confirm(
      {
        realm: { _id: REALM },
        params: { id: I1 },
        body: { buildingId: BUILDING, expenseId: EXPENSE, chargeThisMonth: true }
      },
      { json: (x) => (out = x) }
    );
    expect(out).toMatchObject({ chargedStored: true, charged: true });
    expect(db.items[I1].status).toBe('confirmed');
    expect(monthBills()).toHaveLength(1);
    expect(rows()).toEqual([48, 42, 30]);
  });

  it('the parse says the copy’s stored bill was not charged', async () => {
    await confirm(A({ chargeThisMonth: false }));
    parsed = {
      success: true,
      rawText: '',
      bill: {
        provider: 'deh',
        billingId: '9 99977103-016',
        billingIdNormalized: SUPPLY,
        totalAmount: 120,
        periodStart: new Date('2026-10-05T00:00:00Z'),
        periodEnd: new Date('2026-11-04T00:00:00Z'),
        issueDate: new Date('2026-12-05T00:00:00Z')
      }
    };
    let out;
    await parseBills(
      { realm: { _id: REALM }, files: [{ originalname: 'TB.pdf', buffer: Buffer.from('x') }] },
      { json: (x) => (out = x) }
    );
    expect(out[0]).toMatchObject({ copy: true, copyUncharged: true });
  });
});

describe('V4 — the turn is given back on every way out', () => {
  it('a lost answer whose look-up fails too: the next confirm of the building runs', async () => {
    await confirm(A());
    db.loseAck = true;
    db.lookupFails = true; // the look-up after the lost answer fails too
    const [lost] = await confirm(B({ onOccupied: 'add' }));
    expect(lost.saveFailed).toBe(true);
    const next = await Promise.race([
      confirm(C({ onOccupied: 'add' })),
      new Promise((r) => setTimeout(() => r('stuck'), 2000))
    ]);
    expect(next).not.toBe('stuck');
  });
});

// ════════════════════════════════════ after the fourth review (FIX-4, 23/12/2026)
describe('W1 — «charge later» only for the bill the document is', () => {
  // two bills of one supply and month, alike but for the total (the reviewer's PDFs)
  const A1 = (x) => A({ chargeThisMonth: false, ...x });
  const B1 = (x) => A({ totalAmount: 60, chargeThisMonth: false, ...x });

  it('A and B uncharged; B again edited to 120, switch on → B charged with its own 60, A untouched', async () => {
    await confirm(A1());
    await confirm(B1({ onOccupied: 'add' }));
    const [r] = await confirm(
      B1({ totalAmount: 120, identityKey: billIdentityKey(B1()), chargeThisMonth: true })
    );
    expect(r).toMatchObject({ chargedStored: true, charged: true, totalAmount: 60 });
    expect(monthBills().map((b) => [b.totalAmount, b.chargedAmount])).toEqual([
      [120, 0],
      [60, 60]
    ]);
    expect(rows()).toEqual([24, 21, 15]);
  });

  it('only A stored uncharged; another document edited to A’s values, switch on → refused as a copy, nothing charged', async () => {
    // (BILLCOPY: A prints a code of the kind the request's reading contradicts; an A with
    // no code would be this very document read with its RF, charged once by «charge later»)
    const [a] = await confirm(A1({ rfCode: 'RF33' }));
    const [r] = await confirm(
      A({ identityKey: billIdentityKey(A({ rfCode: 'RF77' })), onOccupied: 'add' })
    );
    expect(r).toMatchObject({ saveFailed: true, status: 409, error: COPY, copyOf: a._id });
    expect(db.posts).toHaveLength(0);
    expect(monthBills()[0].chargedAmount).toBe(0);
  });

  it('a request with no key equal to an uncharged stored bill, switch on → refused as a copy', async () => {
    await confirm(A1());
    const [r] = await confirm(A());
    expect(r).toMatchObject({ saveFailed: true, error: COPY });
    expect(db.posts).toHaveLength(0);
  });
});

describe('W3 — a bill that existed before the request is never answered «not stored»', () => {
  const key = () => billIdentityKey(A());
  it('the legacy mark failing in the charge-later path: «stored, not charged»', async () => {
    legacyBill(A());
    db.updateFails = true;
    const [r] = await confirm(A({ identityKey: key() }));
    expect(r.saveFailed).toBeUndefined();
    expect(r).toMatchObject({ chargeRequested: true, chargeError: 'write refused' });
  });

  it('a read failing in the charge-later path: «stored, not charged»', async () => {
    await confirm(A({ chargeThisMonth: false }));
    db.failNthRead = 2; // the month's read after the copy was found (the others' sum)
    const [r] = await confirm(A({ identityKey: key() }));
    expect(r.saveFailed).toBeUndefined();
    expect(r.chargeError).toBeTruthy();
  });

  it('the bell: never a 500', async () => {
    await confirm(A({ chargeThisMonth: false }));
    db.items[I1] = {
      _id: I1,
      realmId: REALM,
      kind: 'bill',
      status: 'pending',
      parsed: { ...A(), proposedTerm: DEC }
    };
    db.bridgeFails = true;
    let out;
    await inboxManager.confirm(
      {
        realm: { _id: REALM },
        params: { id: I1 },
        body: { buildingId: BUILDING, expenseId: EXPENSE, chargeThisMonth: true }
      },
      { json: (x) => (out = x) }
    );
    expect(out).toMatchObject({ chargedStored: true, chargeRequested: true });
    expect(out.chargeError).toBeTruthy();
    expect(out.saveFailed).toBeUndefined();
  });
});

describe('W4 — the month’s numbers are read last and may fail alone', () => {
  it('the charge done, that read failing: «charged», no chargeError, no numbers', async () => {
    db.failReadAfterPost = 0;
    const [r] = await confirm(A());
    expect(r).toMatchObject({ charged: true });
    expect(r.chargeError).toBeUndefined();
    expect(r.monthSum).toBeUndefined();
    expect(monthBills()[0].chargedAmount).toBe(120);
  });

  it('… also for a stored bill charged later', async () => {
    await confirm(A({ chargeThisMonth: false }));
    db.failReadAfterPost = db.posts.length;
    const [r] = await confirm(A({ identityKey: billIdentityKey(A()) }));
    expect(r).toMatchObject({ charged: true, chargedStored: true });
    expect(r.chargeError).toBeUndefined();
  });
});

// ═════════════════════════════════════ after the fifth review (FIX-5, 23/12/2026)
describe('FIX-5 — every answer of the charge-later path says the bill existed before', () => {
  it('a failed charge later (the legacy mark refused): the existing bill, chargeError, existed', async () => {
    legacyBill(A());
    db.updateFails = true;
    const [r] = await confirm(A({ identityKey: billIdentityKey(A()) }));
    expect(r).toMatchObject({ existed: true, chargeError: 'write refused' });
    expect(r.saveFailed).toBeUndefined();
  });

  it('charged later: existed (and chargedStored); an ordinary new bill: neither', async () => {
    await confirm(A({ chargeThisMonth: false }));
    const [r] = await confirm(A({ identityKey: billIdentityKey(A()) }));
    expect(r).toMatchObject({ existed: true, chargedStored: true, charged: true });
    const [n] = await confirm(B({ onOccupied: 'add' }));
    expect(n.existed).toBeUndefined();
  });
});
