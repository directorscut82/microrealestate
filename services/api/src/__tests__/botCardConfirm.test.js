/* eslint-env node, jest */
/**
 * BOTCARD (25/12/2026), the bell's confirm (POST /inbox/:id/confirm → confirmBills): a partly
 * read ΔΕΗ bill is shown, never recorded from the bell (REPAIR-1 R1: completing it on the card
 * opened money holes; the landlord records it from the building); a bill recorded from the
 * bell stores its payment code as one recorded from the upload window (must-hold 8); a bill
 * read in full is confirmed as before.
 * The in-memory harness is billCopyAcrossForms.test.js's. Synthetic data only.
 */
import { jest } from '@jest/globals';

const REALM = 'r1';
const BUILDING = 'b0000000000000000000000b';
const WATER = 'e0000000000000000000000a';
const POWER = 'e0000000000000000000000b';
const DEC = 2026120100;
const SUPPLY_W = '999900047';
const SUPPLY_P = '999977103016';
const I1 = 'a00000000000000000000001';

// ── an in-memory Bill collection, as far as confirmBills, parseBills and the inbox use it ──
const db = { bills: [], seq: 0, buildings: {}, posts: [], items: {} };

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
const yieldNow = () => new Promise((r) => setImmediate(r));

class FakeBill {
  constructor(doc) {
    Object.assign(this, doc);
    if (!this._id) this._id = `bill-${++db.seq}`;
  }

  async validate() {
    await yieldNow();
  }

  // the unique partial index on the identity, exactly as stored (it is not changed)
  async save() {
    await this.validate();
    const others = db.bills.filter((b) => b._id !== this._id && sameMonth(b, this));
    if (
      typeof this.identityKey === 'string' &&
      others.some((b) => b.identityKey === this.identityKey)
    ) {
      throw Object.assign(new Error('E11000 duplicate key'), {
        code: 11000,
        keyPattern: { realmId: 1, buildingId: 1, expenseId: 1, term: 1, identityKey: 1 }
      });
    }
    const stored = copyOf(this);
    const at = db.bills.findIndex((b) => b._id === this._id);
    if (at >= 0) db.bills[at] = stored;
    else db.bills.push(stored);
  }

  toObject() {
    return copyOf(this);
  }

  static find(q) {
    return {
      lean: async () => {
        await yieldNow();
        return db.bills.filter((b) => matches(b, q)).map(copyOf);
      }
    };
  }

  static findOne(q) {
    return {
      lean: async () => {
        const hit = db.bills.find((b) => matches(b, q));
        return hit ? copyOf(hit) : null;
      }
    };
  }

  static async updateOne(q, u) {
    await yieldNow();
    const hit = db.bills.find((b) => matches(b, q));
    if (!hit) return { matchedCount: 0 };
    Object.assign(hit, u.$set || {});
    for (const k of Object.keys(u.$unset || {})) delete hit[k];
    return { matchedCount: 1 };
  }
}

const query = (value) => ({ lean: async () => value });

jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: {
    Building: {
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

// The statement route the bridge calls: one row per unit, expense and month, its share of
// the month's figure by the unit's thousandths.
jest.unstable_mockModule('axios', () => ({
  default: {
    post: async (url, body) => {
      const id = /buildings\/([^/]+)\/monthly-statement/.exec(url)[1];
      const building = db.buildings[id];
      db.posts.push(structuredClone(body));
      await yieldNow();
      building.__v = (building.__v || 0) + 1;
      const outcome = [];
      for (const entry of body.expenses) {
        for (const unit of building.units) {
          unit.monthlyCharges = unit.monthlyCharges.filter(
            (c) => !(Number(c.term) === Number(body.term) && c.expenseId === entry.expenseId)
          );
          if (entry.amount === 0) continue;
          const share = Math.round(entry.amount * unit.generalThousandths) / 1000;
          unit.monthlyCharges.push({
            term: body.term,
            expenseId: entry.expenseId,
            amount: share,
            inputAmount: entry.amount,
            description: entry.description
          });
          if (!unit.tenant) continue;
          outcome.push({
            propertyId: unit.propertyId,
            tenantId: unit.tenant,
            tenantName: unit.tenant,
            expenseId: entry.expenseId,
            term: body.term,
            amount: share,
            status: 'billed',
            billedTerm: body.term,
            billedAmount: share
          });
        }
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

const { confirmBills } = await import('../managers/billmanager.js');
const { billIdentityKey } = await import('../managers/billidentity.js');
const inboxManager = await import('../managers/inboxmanager.js');

function freshBuilding() {
  return {
    _id: BUILDING,
    realmId: REALM,
    name: 'TB-ΟΔΟΣ ΓΑΜΑ 7',
    expenses: [
      {
        _id: WATER,
        name: 'TB-Νερό κοινόχρηστο',
        billingId: SUPPLY_W,
        allocationMethod: 'general_thousandths'
      },
      {
        _id: POWER,
        name: 'TB-Ρεύμα κοινόχρηστων',
        billingId: SUPPLY_P,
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


// ── ONE ΔΕΗ bill of 120 €: its PDF read in full; its photo with one period day misread ──
const RF = 'RF18999000000000000001';
const powerPdf = (extra = {}) => ({
  buildingId: BUILDING,
  expenseId: POWER,
  expenseName: 'TB-Ρεύμα κοινόχρηστων',
  provider: 'deh',
  billingId: '9 99977103-016',
  totalAmount: 120,
  periodStart: '2026-10-05T00:00:00.000Z',
  periodEnd: '2026-11-04T00:00:00.000Z',
  issueDate: '2026-12-05T00:00:00.000Z',
  dueDate: '2026-12-28T00:00:00.000Z',
  rfCode: RF,
  term: DEC,
  chargeThisMonth: true,
  ...extra
});
const asSent = (bill, extra = {}) => ({ ...bill, identityKey: billIdentityKey(bill), ...extra });
async function confirm(...bills) {
  let out;
  await confirmBills(
    { realm: { _id: REALM, name: 'ΔΟΚΙΜΗ' }, body: { bills } },
    { json: (x) => (out = x) }
  );
  return out;
}
const rows = (expenseId, term = DEC) =>
  db.buildings[BUILDING].units.map(
    (u) =>
      u.monthlyCharges.find((c) => Number(c.term) === term && c.expenseId === expenseId)
        ?.amount ?? null
  );
const monthBills = (expenseId, term = DEC) =>
  db.bills.filter((b) => Number(b.term) === term && b.expenseId === expenseId);

/** The bell item of the photo as the scanner stores it (telegramInboxScanner `_partialParsed`). */
const partialItem = ({ parsed = {}, missing = ['period'] } = {}) => ({
  _id: I1,
  realmId: REALM,
  kind: 'bill',
  status: 'pending',
  readReason: 'partial',
  parseError: 'Δεν βρέθηκε περίοδος κατανάλωσης',
  parsed: {
    provider: 'deh',
    billingId: '9 99977103-016',
    billingIdNormalized: '999977103016',
    totalAmount: 120,
    issueDate: '2026-12-05T00:00:00.000Z',
    dueDate: '2026-12-28T00:00:00.000Z',
    proposedTerm: DEC,
    missingFields: missing,
    ...parsed
  },
  suggestedMatch: { buildingId: BUILDING, expenseId: POWER, expenseName: 'TB-Ρεύμα κοινόχρηστων' }
});
// what the card sends once its period is typed (the date inputs' days)
const COMPLETED = { periodStart: '2026-10-05', periodEnd: '2026-11-04' };

async function bellConfirm(body = {}) {
  const answer = {};
  await inboxManager.confirm(
    {
      realm: { _id: REALM, name: 'ΔΟΚΙΜΗ' },
      params: { id: I1 },
      body: { buildingId: BUILDING, expenseId: POWER, chargeThisMonth: true, ...body }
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
  return answer;
}
const refusedWith = async (body) => {
  try {
    await bellConfirm(body);
  } catch (err) {
    return { message: err.message, status: err.statusCode, el: err.el };
  }
  throw new Error('expected a refusal');
};

beforeEach(() => {
  db.bills = [];
  db.seq = 0;
  db.posts = [];
  db.items = {};
  db.buildings = { [BUILDING]: freshBuilding() };
});

describe('R1 — a partly read bill is shown in the bell, never recorded from it', () => {
  it('its confirm is refused with the reader\'s own reason, whatever is sent; nothing written', async () => {
    db.items[I1] = partialItem();
    for (const body of [{}, COMPLETED, { ...COMPLETED, totalAmount: 120, onOccupied: 'replace' }]) {
      expect(await refusedWith(body)).toEqual({
        message: 'Δεν βρέθηκε περίοδος κατανάλωσης',
        status: 422,
        el: true
      });
    }
    expect(db.bills).toEqual([]);
    expect(db.posts).toEqual([]);
    expect(rows(POWER)).toEqual([null, null, null]);
    expect(db.items[I1].status).toBe('pending');
  });
});

describe('must-hold 8 — a bill recorded from the bell stores its payment code as one from the window', () => {
  it('the same picture on the two stored bills', async () => {
    const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const pdf = powerPdf({ paymentCode: '000000120003' });
    // through the window: its parse's picture comes back with the card
    const [byWindow] = await confirm(asSent(pdf, { irisCodeBase64: PICTURE }));
    const windowBill = db.bills.find((b) => b._id === byWindow._id);
    db.bills = [];
    db.posts = [];
    db.buildings = { [BUILDING]: freshBuilding() };
    // through the bot: the scanner stored the same picture on the item
    db.items[I1] = {
      _id: I1,
      realmId: REALM,
      kind: 'bill',
      status: 'pending',
      irisCodeBase64: PICTURE,
      paymentCodeKind: 'qr',
      parsed: { ...pdf, billingIdNormalized: '999977103016', proposedTerm: DEC },
      suggestedMatch: { buildingId: BUILDING, expenseId: POWER }
    };
    await bellConfirm({});
    const [bellBill] = monthBills(POWER);
    // (confirmBills stores the picture as an inline data URI in `irisCodeUrl`, B2 off)
    const codeFields = (b) => ({ irisCodeUrl: b.irisCodeUrl, rfCode: b.rfCode, paymentCode: b.paymentCode });
    expect(codeFields(bellBill)).toEqual(codeFields(windowBill));
    expect(bellBill.irisCodeUrl).toBe(`data:image/png;base64,${PICTURE}`);
  });
});

describe('a bill read in full: its confirm as before', () => {
  it('no period sent is no refusal (its period is the one read), and the identity is the reading\'s', async () => {
    const pdf = powerPdf();
    db.items[I1] = {
      _id: I1,
      realmId: REALM,
      kind: 'bill',
      status: 'pending',
      parsed: { ...pdf, billingIdNormalized: '999977103016', proposedTerm: DEC },
      suggestedMatch: { buildingId: BUILDING, expenseId: POWER }
    };
    const answer = await bellConfirm({ totalAmount: 100 });
    expect(answer.body.saveFailed).toBeUndefined();
    const [bill] = monthBills(POWER);
    expect(bill.totalAmount).toBe(100);
    expect(bill.identityKey).toBe(billIdentityKey(pdf));
  });
});
