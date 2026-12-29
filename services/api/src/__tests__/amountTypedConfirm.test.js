/* eslint-env node, jest */
/**
 * AMOUNT-G-2: a photographed bill whose amount was not kept (billparser/amounttotype.ts) is recorded
 * from its card with the amount the landlord TYPED: POST /inbox/:id/confirm takes `typedAmount`
 * (and, for ΕΥΔΑΠ, `typedPriorBalance`, «Προηγούμενες οφειλές», 0 when none) ONLY for a stored item
 * whose amount was not kept, validates them itself and refuses with the owner's sentences; the bill
 * it stores is the accepted bill's but for where its amounts came from; the copy check finds it
 * again by the rest of its identity (F-a), through the bell and through the window's confirm.
 * The in-memory harness is botCardConfirm.test.js's (billCopyAcrossForms.test.js's). Synthetic
 * data only: the 9990000xx band, invented names, round amounts.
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
const db = { bills: [], seq: 0, buildings: {}, posts: [], items: {}, built: 0, uploads: [] };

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
    // CARD-Q R10: how many Bill documents a request built (a stored bill charged as it is builds none)
    db.built += 1;
  }

  // as mongoose casts the schema's numbers (review of CARD-Q, third look): a figure that is no
  // number is refused, and so is a bill without a total; an empty text is no figure
  async validate() {
    await yieldNow();
    const none = (v) => v === undefined || v === null || v === '';
    const noNumber = (v) => !none(v) && (!['number', 'string'].includes(typeof v) || Number.isNaN(Number(v)));
    const bad = ['totalAmount', 'originalTotalAmount', 'chargeableAmount'].filter((k) => noNumber(this[k]));
    if (none(this.totalAmount)) bad.push('totalAmount (required)');
    if (bad.length) throw Object.assign(new Error(`Bill validation failed: ${bad.join(', ')}`), { name: 'ValidationError' });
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

  // the undo's delete (takeChargeBack): by its id and organisation (no bill here holds a payment)
  static async deleteOne(q) {
    await yieldNow();
    const at = db.bills.findIndex((b) => String(b._id) === String(q._id) && String(b.realmId) === String(q.realmId));
    if (at < 0) return { deletedCount: 0 };
    db.bills.splice(at, 1);
    return { deletedCount: 1 };
  }
  static async updateOne(q, u) {
    await yieldNow();
    const hit = db.bills.find((b) => matches(b, q));
    if (!hit) return { matchedCount: 0 };
    Object.assign(hit, u.$set || {});
    for (const k of Object.keys(u.$unset || {})) delete hit[k];
    return { matchedCount: 1 };
  }

  // the replace (R1: the mark goes with the new bill): stage 1 of the pipeline as mongo applies it
  // ($ifNull on the document before the stage, $$REMOVE drops the field), the status plainly
  static async findOneAndUpdate(filter, pipeline, opts) {
    await yieldNow();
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
        const [at, fallback] = v.$ifNull;
        const live = before[String(at).slice(1)];
        hit[k] = live === undefined || live === null ? fallback : live;
      } else hit[k] = v;
    }
    hit.status = 'pending';
    return new FakeBill(copyOf(hit));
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
    Realm: { findOne: () => query(null) },
    // the undo reads the rents that hold the month's lines: no tenant here holds one
    Tenant: { find: () => query([]) }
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
// the payment code's picture the parse draws (none, unless a test says so)
let drawn = {};
jest.unstable_mockModule('../managers/billparser/index.js', () => ({
  parseBillPdf: async () => parsed,
  generateIrisQr: async () => undefined,
  generatePaymentBarcode: async () => undefined,
  // BOTCARD F: billmanager draws the payment code through it (a stand-in names every export)
  paymentCodeOf: async () => drawn,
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
// B2 archival (CARD-Q R10): on only for a realm whose test says so; what was uploaded, by its key
jest.unstable_mockModule('../managers/billstorage.js', () => ({
  isEnabled: (c) => !!(c && c.keyId && c.applicationKey && c.endpoint && c.bucket),
  billObjectKey: (...parts) => parts.join('/'),
  downloadBuffer: async () => Buffer.from(''),
  uploadBuffer: async (_config, key) => {
    db.uploads.push(key);
  }
}));

const { confirmBills, parseBills, storedChargeOf } = await import('../managers/billmanager.js');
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

const RF = 'RF18999000000000000001';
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


// ── the items as the scanner stores them (telegramInboxScanner `_partialParsed`) ─────────────
const I2 = 'a00000000000000000000002';
const I3 = 'a00000000000000000000003';
const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const WATER_METER = 'A99E90001';
const readPower = (extra = {}) => ({
  provider: 'deh',
  billingId: '9 99977103-016',
  billingIdNormalized: '999977103016',
  periodStart: '2026-10-05T00:00:00.000Z',
  periodEnd: '2026-11-04T00:00:00.000Z',
  issueDate: '2026-12-05T00:00:00.000Z',
  dueDate: '2026-12-28T00:00:00.000Z',
  rfCode: RF,
  paymentCode: '000000110007',
  textSource: 'image-ocr',
  ocrText: 'ΔΕΗ ΟΔΟΣ ΑΛΦΑ 1',
  proposedTerm: DEC,
  ...extra
});
const readWater = (extra = {}) =>
  readPower({
    provider: 'eydap',
    billingId: WATER_METER,
    billingIdNormalized: WATER_METER,
    rfCode: undefined,
    paymentCode: undefined,
    ...extra
  });
// a bill whose amount was not kept: read in part, the amount alone missing, no figure stored
const typedItem = (id, parsed, expenseId = POWER) => ({
  _id: id,
  realmId: REALM,
  kind: 'bill',
  status: 'pending',
  readReason: 'partial',
  parseError: 'Δεν βρέθηκε ποσό πληρωμής',
  irisCodeBase64: PICTURE,
  paymentCodeKind: 'qr',
  parsed: { ...parsed, missingFields: ['totalAmount'] },
  suggestedMatch: { buildingId: BUILDING, expenseId, expenseName: 'ΔΟΚΙΜΗ' }
});
// the same bill read whole (the amount kept)
const keptItem = (id, parsed, expenseId = POWER) => ({
  _id: id,
  realmId: REALM,
  kind: 'bill',
  status: 'pending',
  irisCodeBase64: PICTURE,
  paymentCodeKind: 'qr',
  parsed,
  suggestedMatch: { buildingId: BUILDING, expenseId, expenseName: 'ΔΟΚΙΜΗ' }
});

async function bell(id, body = {}, expenseId = POWER) {
  const answer = {};
  await inboxManager.confirm(
    {
      realm: { _id: REALM, name: 'ΔΟΚΙΜΗ' },
      params: { id },
      body: { buildingId: BUILDING, expenseId, chargeThisMonth: true, ...body }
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
const refusal = async (id, body, expenseId) => {
  try {
    await bell(id, body, expenseId);
  } catch (err) {
    return { message: err.message, status: err.statusCode, el: err.el };
  }
  throw new Error('expected a refusal');
};
async function listed() {
  let out;
  await inboxManager.list({ realm: { _id: REALM } }, { json: (x) => (out = x) });
  return out;
}
// a stored bill as it compares: what it IS, not under which id it was written
const asBill = ({ _id, createdDate: _created, updatedDate: _updated, ...rest }) => rest;

const INVALID = 'Καταχωρίστε έγκυρο ποσό για αυτόν τον λογαριασμό.';
const READ_FROM_FILE = 'Το ποσό του λογαριασμού διαβάστηκε από το αρχείο και δεν συμπληρώνεται εδώ.';

beforeEach(() => {
  drawn = {};
  db.bills = [];
  db.seq = 0;
  db.posts = [];
  db.items = {};
  db.buildings = { [BUILDING]: freshBuilding() };
  db.built = 0;
  db.uploads = [];
});

describe('the bell records a bill whose amount was not kept with the amount typed on its card', () => {
  it('ΔΕΗ: the bill stored is the accepted bill\'s, but for where its amount came from', async () => {
    db.items[I1] = keptItem(I1, readPower({ totalAmount: 110 }));
    await bell(I1);
    const [accepted] = monthBills(POWER).map(asBill);
    const acceptedRows = rows(POWER);
    db.bills = [];
    db.posts = [];
    db.buildings = { [BUILDING]: freshBuilding() };
    db.items[I2] = typedItem(I2, readPower());
    // R4: the bell sends the text as typed
    const answer = await bell(I2, { typedAmount: '110,00' });
    expect(answer.body.saveFailed).toBeUndefined();
    const [{ amountTyped, ...typed }] = monthBills(POWER).map(asBill);
    // R1: the one field that says where its amount came from
    expect([amountTyped, accepted.amountTyped]).toEqual([true, undefined]);
    expect(typed).toEqual(accepted);
    expect(typed).toMatchObject({
      totalAmount: 110,
      originalTotalAmount: 110,
      paymentCode: '000000110007',
      rfCode: RF,
      irisCodeUrl: `data:image/png;base64,${PICTURE}`,
      identityKey: billIdentityKey(readPower({ totalAmount: 110 }))
    });
    expect(typed.chargeableAmount).toBeUndefined();
    expect(rows(POWER)).toEqual(acceptedRows);
    expect(rows(POWER)).toEqual([44, 38.5, 27.5]);
    // nothing of an amount is written on the item: undone, its card is empty again
    expect(db.items[I2].parsed.totalAmount).toBeUndefined();
    expect(db.items[I2].status).toBe('confirmed');
  });

  it('ΕΥΔΑΠ with 0 «Προηγούμενες οφειλές»: the tenants are charged the whole amount', async () => {
    db.items[I1] = typedItem(I1, readWater(), WATER);
    await bell(I1, { typedAmount: '100', typedPriorBalance: '0' }, WATER);
    const [bill] = monthBills(WATER);
    expect([bill.totalAmount, bill.chargeableAmount]).toEqual([100, 100]);
    expect(rows(WATER)).toEqual([40, 35, 25]);
  });

  it('ΕΥΔΑΠ with an earlier amount: the tenants are charged the amount less it', async () => {
    db.items[I1] = typedItem(I1, readWater(), WATER);
    await bell(I1, { typedAmount: 150, typedPriorBalance: 50 }, WATER);
    const [bill] = monthBills(WATER);
    expect([bill.totalAmount, bill.chargeableAmount]).toEqual([150, 100]);
    expect(rows(WATER)).toEqual([40, 35, 25]);
    // the same as a ΕΥΔΑΠ bill read whole with the same two figures
    const { amountTyped, ...typedBill } = asBill(bill);
    expect(amountTyped).toBe(true);
    db.bills = [];
    db.posts = [];
    db.buildings = { [BUILDING]: freshBuilding() };
    db.items[I2] = keptItem(I2, readWater({ totalAmount: 150, chargeableAmount: 100 }), WATER);
    await bell(I2, {}, WATER);
    expect(typedBill).toEqual(asBill(monthBills(WATER)[0]));
  });
});

describe('the bell\'s refusals of typed figures, each by its sentence; nothing written', () => {
  const nothingWritten = (id) => {
    expect(db.bills).toEqual([]);
    expect(db.posts).toEqual([]);
    expect(rows(POWER)).toEqual([null, null, null]);
    expect(db.items[id].status).toBe('pending');
  };

  it('an amount that is not valid, for a bill whose amount was not kept', async () => {
    db.items[I1] = typedItem(I1, readPower());
    for (const body of [
      {},
      { typedAmount: null },
      // R4: a text that is no amount as written in Greek
      { typedAmount: '1e2' },
      { typedAmount: '12abc34' },
      { typedAmount: '1,234' },
      { typedAmount: '-5' },
      { typedAmount: '12,3,4' },
      { typedAmount: '' },
      { typedAmount: 0 },
      { typedAmount: -110 },
      { typedAmount: 110.005 },
      { typedAmount: 1000000.01 },
      // ΔΕΗ states no earlier amount
      { typedAmount: 110, typedPriorBalance: 0 },
      // the amount of an accepted bill's card is no typed amount
      { totalAmount: 110 }
    ]) {
      expect(await refusal(I1, body)).toEqual({ message: INVALID, status: 422, el: true });
    }
    nothingWritten(I1);
  });

  it('ΕΥΔΑΠ: «Προηγούμενες οφειλές» required, and below the amount', async () => {
    db.items[I1] = typedItem(I1, readWater(), WATER);
    for (const body of [
      { typedAmount: 150 },
      { typedAmount: 150, typedPriorBalance: null },
      { typedAmount: 150, typedPriorBalance: '1e1' },
      { typedAmount: '150', typedPriorBalance: '' },
      { typedAmount: '150', typedPriorBalance: '150,00' },
      { typedAmount: 150, typedPriorBalance: 150 },
      { typedAmount: 150, typedPriorBalance: 200 },
      { typedAmount: 150, typedPriorBalance: -1 },
      { typedPriorBalance: 0 }
    ]) {
      expect(await refusal(I1, body, WATER)).toEqual({ message: INVALID, status: 422, el: true });
    }
    expect(db.bills).toEqual([]);
    expect(db.items[I1].status).toBe('pending');
  });

  it('typed figures for a bill whose amount WAS read: refused, the amount is the file\'s', async () => {
    db.items[I1] = keptItem(I1, readPower({ totalAmount: 110 }));
    for (const body of [{ typedAmount: 120 }, { typedPriorBalance: 0 }, { typedAmount: 110, totalAmount: 110 }]) {
      expect(await refusal(I1, body)).toEqual({ message: READ_FROM_FILE, status: 422, el: true });
    }
    nothingWritten(I1);
  });

  it('decided on the STORED item, never on what the screen sends: any other partly read bill stays refused', async () => {
    const others = [
      // the period not read too
      { ...typedItem(I1, readPower({ periodStart: undefined, periodEnd: undefined })), parsed: { ...readPower({ periodStart: undefined, periodEnd: undefined }), missingFields: ['totalAmount', 'period'] } },
      // a PDF's text layer
      typedItem(I1, readPower({ textSource: 'pdf-text' })),
      // no supply number
      typedItem(I1, readPower({ billingId: undefined, billingIdNormalized: undefined })),
      // NOVA
      typedItem(I1, readPower({ provider: 'nova' }))
    ];
    for (const item of others) {
      db.items[I1] = item;
      for (const body of [{ typedAmount: 110 }, { typedAmount: 110, typedPriorBalance: 0 }, {}]) {
        expect(await refusal(I1, body)).toEqual({ message: 'Δεν βρέθηκε ποσό πληρωμής', status: 422, el: true });
      }
    }
    nothingWritten(I1);
  });
});

// CARD-Q part 1: the amount the payment code carries is DERIVED wherever the code is sent to a screen
// (billparser/codeamount.ts `paymentCodeCentsOf`): the window's parse answer, read or to type, and the
// bell's list; a reading whose picture was not drawn carries none; nothing of it is stored.
describe('CARD-Q part 1: the code amount sent with the code, never stored', () => {
  const QR = { irisCodeBase64: PICTURE, paymentCodeKind: 'qr' };
  const parseOne = async () => {
    let out;
    await parseBills(
      { realm: { _id: REALM }, files: [{ buffer: Buffer.from('x'), originalname: 'tb.png' }] },
      { json: (x) => (out = x) }
    );
    return out[0];
  };
  const reading = readPower({ textSource: undefined, ocrText: undefined, proposedTerm: undefined });
  it('code amount derived: the window\'s parse of a read bill and of a bill to type carries it beside the picture', async () => {
    drawn = QR;
    parsed = { success: true, bill: { ...reading, totalAmount: 110 }, textSource: 'pdf-text', rawText: 'ΔΟΚΙΜΗ' };
    const read = await parseOne();
    parsed = {
      success: false,
      amountNotKept: true,
      error: 'Δεν βρέθηκε ποσό πληρωμής',
      detectedProvider: 'deh',
      textSource: 'image-ocr',
      rawText: 'ΔΟΚΙΜΗ',
      partial: { ...reading, missingFields: ['totalAmount'] }
    };
    const toType = await parseOne();
    expect([read.parsed.paymentCodeCents, toType.amountToType, toType.parsed.paymentCodeCents]).toEqual([11000, true, 11000]);
    // no picture drawn: none said
    drawn = {};
    expect((await parseOne()).parsed.paymentCodeCents).toBeUndefined();
  });
  it('code amount derived: the bell\'s list carries it for an item with a picture, from its stored reading', async () => {
    db.items[I1] = keptItem(I1, readPower({ totalAmount: 110 }));
    db.items[I2] = typedItem(I2, readWater({ paymentCode: '2026999000010002' + '000027587' + '20261228' + '09990004' }), WATER);
    db.items[I3] = { ...typedItem(I3, readPower()), irisCodeBase64: undefined };
    const list = await listed();
    const of = (id) => list.find((i) => i._id === id).paymentCodeCents;
    expect([of(I1), of(I2), of(I3)]).toEqual([11000, 27587, undefined]);
    // nothing of it is stored on the item or the bill
    expect('paymentCodeCents' in db.items[I1]).toBe(false);
    await bell(I1);
    expect(db.bills.map((b) => 'paymentCodeCents' in b)).toEqual([false]);
  });
});

describe('F-a: a bill recorded with a typed amount is found by the copy check when the same photo comes again', () => {
  it('the bell: the second item of the same photo is called a copy, and its confirm closes it on the stored bill', async () => {
    db.items[I1] = typedItem(I1, readPower());
    await bell(I1, { typedAmount: 110 });
    db.items[I2] = typedItem(I2, readPower());
    const second = (await listed()).find((i) => i._id === I2);
    expect([second.copy, second.existingAmounts]).toEqual([true, [110]]);
    // typed again, another figure: the same document, no second bill, nothing charged twice
    const answer = await bell(I2, { typedAmount: 111 });
    expect([answer.body.copy, answer.body.totalAmount, answer.body.confirmedAs]).toEqual([true, 110, 'copy']);
    expect(monthBills(POWER).length).toBe(1);
    expect(rows(POWER)).toEqual([44, 38.5, 27.5]);
  });

  it('another bill of the month (another period) is no copy of it', async () => {
    db.items[I1] = typedItem(I1, readPower());
    await bell(I1, { typedAmount: 110 });
    db.items[I2] = typedItem(I2, readPower({ periodStart: '2026-11-05T00:00:00.000Z', periodEnd: '2026-12-04T00:00:00.000Z' }));
    const second = (await listed()).find((i) => i._id === I2);
    expect(second.copy).toBeUndefined();
    expect(second.existingAmounts).toEqual([110]);
  });

  it('a bill accepted then, its amount not kept now: found by the amount it was read with', async () => {
    db.items[I1] = keptItem(I1, readPower({ totalAmount: 110 }));
    // its amount corrected on the card: the key keeps the amount as read
    await bell(I1, { totalAmount: 112 });
    db.items[I2] = typedItem(I2, readPower());
    const second = (await listed()).find((i) => i._id === I2);
    expect(second.copy).toBe(true);
  });

  it('the window\'s confirm: a typed card of a document already recorded with a typed amount is refused as a copy', async () => {
    const card = (typed) => ({
      buildingId: BUILDING,
      expenseId: POWER,
      expenseName: 'TB-Ρεύμα κοινόχρηστων',
      ...readPower({ textSource: undefined, ocrText: undefined, proposedTerm: undefined }),
      totalAmount: typed,
      term: DEC,
      amountTyped: true,
      chargeThisMonth: true
    });
    const [first] = await confirm(card(110));
    expect(first.saveFailed).toBeUndefined();
    const [again] = await confirm(card(111));
    expect([again.saveFailed, again.status]).toEqual([true, 409]);
    expect(String(again.copyOf)).toBe(String(first._id));
    expect(monthBills(POWER).length).toBe(1);
  });
});

// R6 (review of AMOUNT-G-2): what the bell's confirm obeys of the fields its card does not send, a
// `term` and another `expenseId`. Established on `nas` by the ACCEPTED item's cases (they run on the
// main branch unchanged); a typed item obeys exactly the same and nothing more.
describe('R6 parity: the fields the card does not send', () => {
  const OTHER_TERM = 2027010100;
  for (const [kind, item, body] of [
    ['an accepted item', (id) => keptItem(id, readPower({ totalAmount: 110 })), {}],
    ['a typed item', (id) => typedItem(id, readPower()), { typedAmount: 110 }]
  ]) {
    it(`R6 parity, ${kind}: a \`term\` sent with the request files and charges the bill under it`, async () => {
      db.items[I1] = item(I1);
      await bell(I1, { ...body, term: OTHER_TERM });
      expect(db.bills.map((b) => [b.expenseId, Number(b.term), b.totalAmount])).toEqual([[POWER, OTHER_TERM, 110]]);
      expect(rows(POWER, OTHER_TERM)).toEqual([44, 38.5, 27.5]);
      expect(rows(POWER)).toEqual([null, null, null]);
    });
    it(`R6 parity, ${kind}: another \`expenseId\` sent with the request files and charges the bill under it`, async () => {
      db.items[I1] = item(I1);
      await bell(I1, body, WATER);
      expect(db.bills.map((b) => [b.expenseId, Number(b.term), b.totalAmount])).toEqual([[WATER, DEC, 110]]);
      expect(rows(WATER)).toEqual([44, 38.5, 27.5]);
      expect(rows(POWER)).toEqual([null, null, null]);
    });
  }
});

// ── R1, R2 (review of AMOUNT-G-2), CARD-Q part 2: THE COPY TABLE ──────────────────────────────────────
// incoming {accepted (read), typed (to type)} × stored {accepted, typed, before (no mark, no key: a bill
// stored before AMOUNT-G-2)} × {the same total, another} × {ΔΕΗ with a payment code, ΔΕΗ without, ΕΥΔΑΠ}
// × {charged, not charged} × the switch {on, off} × the door {the window, the bell}: through the
// window's parse, the bell's list and the door's confirm («add» chosen). Every cell is stated: a copy or
// not; what its card is given (the STORED bill's figures, only over a bill stored with a typed amount
// and not charged: CARD-Q part 2); what the month is charged. A request sends the INCOMING document's
// own figures, as a screen of that document would: over such a bill they are not obeyed. The cells
// marked «[as on c8df4943]» (a stored bill without the mark, or with it and charged) run unchanged on
// the c8df4943 tree and give the same there.
describe('R1, R2: the copy table', () => {
  const STORED_TOTAL = 110;
  const OTHER_TOTAL = 120;
  // ΕΥΔΑΠ: what the tenants are charged of the stored bill, and of an incoming one (another share)
  const STORED_SHARE = 90;
  const shareOf = (sameTotal) => (sameTotal ? 80 : 100);
  const EYDAP_CODE = '2026999000010002' + '000011000' + '20261228' + '09990004';
  const PROVIDERS = {
    'ΔΕΗ, a payment code': { expenseId: POWER, eydap: false, withCode: true },
    'ΔΕΗ, no code': { expenseId: POWER, eydap: false, withCode: false },
    'ΕΥΔΑΠ, its payment string': { expenseId: WATER, eydap: true, withCode: true }
  };
  const docOf = (prov) =>
    (prov.eydap
      ? (x) => readWater({ billingId: SUPPLY_W, billingIdNormalized: SUPPLY_W, paymentCode: EYDAP_CODE, ...x })
      : readPower)({
      textSource: undefined,
      ocrText: undefined,
      proposedTerm: undefined,
      ...(prov.withCode ? {} : { rfCode: undefined, paymentCode: undefined })
    });
  const card = (prov, reading, totalAmount, extra) => ({
    buildingId: BUILDING,
    expenseId: prov.expenseId,
    expenseName: 'TB-ΔΟΚΙΜΗ',
    ...reading,
    totalAmount,
    term: DEC,
    ...extra
  });
  async function store(kind, prov, reading, charged) {
    const accepted = kind === 'accepted';
    const [row] = await confirm(
      card(prov, reading, STORED_TOTAL, {
        ...(accepted
          ? { identityKey: billIdentityKey({ ...reading, totalAmount: STORED_TOTAL }) }
          : { amountTyped: true }),
        ...(prov.eydap ? { chargeableAmount: STORED_SHARE } : {}),
        chargeThisMonth: charged
      })
    );
    expect(row.saveFailed).toBeUndefined();
    if (kind === 'before') {
      delete db.bills[0].amountTyped;
      delete db.bills[0].identityKey;
    }
  }
  const monthOf = (expenseId) =>
    Math.round(rows(expenseId).reduce((s, v) => s + (v || 0), 0) * 100) / 100;
  const seenOf = (row) => ({
    copy: row.copy === true,
    copyUncharged: row.copyUncharged === true,
    ofTyped: row.copyOfTyped === true,
    stored: row.storedFigures ?? null
  });
  async function windowParse(kind, prov, reading, total) {
    const provider = prov.eydap ? 'eydap' : 'deh';
    parsed =
      kind === 'accepted'
        ? {
            success: true,
            bill: { ...reading, totalAmount: total, ...(prov.eydap ? { chargeableAmount: shareOf(total === STORED_TOTAL) } : {}) },
            textSource: 'pdf-text',
            rawText: 'ΔΟΚΙΜΗ'
          }
        : {
            success: false,
            amountNotKept: true,
            error: 'Δεν βρέθηκε ποσό πληρωμής',
            detectedProvider: provider,
            textSource: 'image-ocr',
            rawText: 'ΔΟΚΙΜΗ',
            partial: { ...reading, missingFields: ['totalAmount'] }
          };
    let out;
    await parseBills(
      { realm: { _id: REALM }, files: [{ buffer: Buffer.from('x'), originalname: 'tb.png' }] },
      { json: (x) => (out = x) }
    );
    return seenOf((Array.isArray(out) ? out : out.results)[0]);
  }
  async function bellList(kind, prov, reading, total) {
    db.items[I2] =
      kind === 'accepted'
        ? keptItem(
            I2,
            { ...reading, textSource: 'pdf-text', proposedTerm: DEC, totalAmount: total, ...(prov.eydap ? { chargeableAmount: shareOf(total === STORED_TOTAL) } : {}) },
            prov.expenseId
          )
        : typedItem(I2, { ...reading, textSource: 'image-ocr', proposedTerm: DEC }, prov.expenseId);
    const it = (await listed()).find((i) => i._id === I2);
    delete db.items[I2];
    return seenOf(it);
  }
  // `proof`: the offer the card was given, sent back (CARD-Q R2), or none
  async function windowConfirm(kind, prov, reading, total, on, proof) {
    const share = prov.eydap ? { chargeableAmount: shareOf(total === STORED_TOTAL) } : {};
    const [row] = await confirm(
      card(prov, reading, total, {
        ...(kind === 'accepted'
          ? { identityKey: billIdentityKey({ ...reading, totalAmount: total }) }
          : { amountTyped: true }),
        ...share,
        chargeThisMonth: on,
        onOccupied: 'add',
        ...(proof ? { storedFigures: proof } : {})
      })
    );
    return row.saveFailed
      ? row.status === 409 && row.copyOf
        ? 'refused as a copy'
        : row.status === 409 && row.outdated === true
          ? 'refused: the card is out of date'
          : `refused ${row.status}`
      : row.existed
        ? 'the stored bill charged'
        : 'a second bill';
  }
  async function bellConfirm(kind, prov, reading, total, on, proof) {
    const share = shareOf(total === STORED_TOTAL);
    db.items[I3] =
      kind === 'accepted'
        ? keptItem(
            I3,
            { ...reading, textSource: 'pdf-text', proposedTerm: DEC, totalAmount: total, ...(prov.eydap ? { chargeableAmount: share } : {}) },
            prov.expenseId
          )
        : typedItem(I3, { ...reading, textSource: 'image-ocr', proposedTerm: DEC }, prov.expenseId);
    const typedFigures =
      kind === 'accepted'
        ? {}
        : { typedAmount: total, ...(prov.eydap ? { typedPriorBalance: total - share } : {}) };
    let answer;
    try {
      answer = await bell(
        I3,
        { ...typedFigures, chargeThisMonth: on, onOccupied: 'add', ...(proof ? { storedFigures: proof } : {}) },
        prov.expenseId
      );
    } catch (err) {
      return `refused ${err.statusCode}`;
    }
    if (answer.status === 409 && answer.body?.outdated === true) return 'refused: the card is out of date';
    return answer.body.confirmedAs === 'copy'
      ? 'closed as a copy'
      : answer.body.confirmedAs === 'charged'
        ? 'the stored bill charged'
        : answer.body.confirmedAs === 'created'
          ? 'a second bill'
          : JSON.stringify(answer.body.confirmedAs);
  }
  // what each cell must give
  // `proof` (CARD-Q R2), over a bill that offers its charge only: 'fits' (the offer sent back as it was
  // given), 'none' (an older client, or a card that was not given it), 'altered' (one cent more)
  function expected(incoming, stored, sameTotal, prov, charged, on, door, proof) {
    const copy = incoming === 'typed' || sameTotal || stored === 'typed';
    const storedOwn = prov.eydap ? STORED_SHARE : STORED_TOTAL;
    const before = charged ? storedOwn : 0;
    if (!copy) {
      const incomingOwn = prov.eydap ? shareOf(sameTotal) : OTHER_TOTAL;
      return { copy, copyUncharged: false, ofTyped: false, stored: null, confirm: 'a second bill', bills: 2, month: before + (on ? incomingOwn : 0) };
    }
    // V3 «charge later», as on `nas`, for an incoming ACCEPTED copy only (R2), of a bill stored
    // WITHOUT the mark (R11: decided by the stored bill alone)
    const later = incoming === 'accepted' && stored !== 'typed' && !charged;
    // CARD-Q part 2: over a bill stored with a TYPED amount and not charged, any copy, read or to type,
    // whatever its total and share: its card is given the stored bill's own figures, and the switch
    // on charges THEM (shown = charged)
    const offered = stored === 'typed' && !charged;
    const figures = offered
      ? prov.eydap
        ? { totalAmount: STORED_TOTAL, chargeableAmount: STORED_SHARE, priorBalance: STORED_TOTAL - STORED_SHARE }
        : { totalAmount: STORED_TOTAL }
      : null;
    const charges = (later || (offered && proof === 'fits')) && on;
    const outdated = offered && proof === 'altered';
    return {
      copy,
      copyUncharged: later || offered,
      ofTyped: stored === 'typed',
      stored: figures,
      confirm: charges
        ? 'the stored bill charged'
        : outdated
          ? 'refused: the card is out of date'
          : door === 'the window'
          ? 'refused as a copy'
          : 'closed as a copy',
      bills: 1,
      month: charges ? storedOwn : before
    };
  }
  for (const incoming of ['accepted', 'typed']) {
    for (const stored of ['accepted', 'typed', 'before']) {
      for (const sameTotal of [true, false]) {
        for (const [provName, prov] of Object.entries(PROVIDERS)) {
          for (const charged of [true, false]) {
            for (const on of [true, false]) {
              for (const door of ['the window', 'the bell']) {
                const offers = stored === 'typed' && !charged;
                for (const proof of offers ? ['fits', 'none', 'altered'] : [null]) {
                const want = expected(incoming, stored, sameTotal, prov, charged, on, door, proof);
                const asNas = stored !== 'typed' || charged ? ' [as on c8df4943]' : '';
                const title =
                  `copy table: incoming ${incoming} × stored ${stored}, ` +
                  `${sameTotal ? 'the same total' : 'another total'}, ${provName}, ` +
                  `${charged ? 'charged' : 'not charged'}, the switch ${on ? 'on' : 'off'}, ${door}: ` +
                  `${want.copy ? 'a copy' : 'another bill'}${want.stored ? ' given the stored figures' : ''}, ` +
                  (proof ? `the proof ${proof === 'fits' ? 'sent back as given' : proof === 'none' ? 'not sent' : 'altered'}, ` : '') +
                  `${want.confirm}, the month ${want.month}${asNas}`;
                it(title, async () => {
                  const reading = docOf(prov);
                  await store(stored, prov, reading, charged);
                  const total = sameTotal ? STORED_TOTAL : OTHER_TOTAL;
                  // (an incoming card to type carries no total until the landlord types one)
                  const seen = {
                    parse: await windowParse(incoming, prov, reading, total),
                    list: await bellList(incoming, prov, reading, total)
                  };
                  // CARD-Q R2: the offer carries the stored bill's id; the card sends it back
                  const offer = door === 'the window' ? seen.parse.stored : seen.list.stored;
                  const sent =
                    proof === 'fits'
                      ? offer
                      : proof === 'altered'
                        ? { ...offer, totalAmount: Math.round(offer.totalAmount * 100 + 1) / 100 }
                        : undefined;
                  const confirmed =
                    door === 'the window'
                      ? await windowConfirm(incoming, prov, reading, total, on, sent)
                      : await bellConfirm(incoming, prov, reading, total, on, sent);
                  const stored0 = want.stored ? { billId: String(db.bills[0]._id), ...want.stored } : null;
                  const shown = { copy: want.copy, copyUncharged: want.copyUncharged, ofTyped: want.ofTyped, stored: stored0 };
                  expect({
                    parse: seen.parse,
                    list: seen.list,
                    confirm: confirmed,
                    bills: monthBills(prov.expenseId).length,
                    month: monthOf(prov.expenseId)
                  }).toEqual({
                    parse: shown,
                    list: shown,
                    confirm: want.confirm,
                    bills: want.bills,
                    month: want.month
                  });
                });
                }
              }
            }
          }
        }
      }
    }
  }
  // R11: «charge later» of a bill stored WITHOUT the mark is nas's, nothing compared: an accepted bill
  // whose amount was EDITED on its card before it was stored (its key keeps the printed figure, T2)
  // is charged with its own amount when the original is read again with the charge on
  const P = (withCode) => PROVIDERS[withCode ? 'ΔΕΗ, a payment code' : 'ΔΕΗ, no code'];
  const EDITED = 125;
  for (const withCode of [true, false]) {
    for (const charged of [true, false]) {
      it(
        'copy table (nas): incoming accepted × stored accepted, the stored bill\'s amount edited before it was stored, ' +
          `${withCode ? 'a payment code' : 'no code'}, ${charged ? 'charged' : 'not charged'}: a copy, ` +
          `${charged ? 'refused as a copy' : 'the stored bill charged'}, the month ${EDITED}`,
        async () => {
          const prov = P(withCode);
          const reading = docOf(prov);
          const [row] = await confirm(
            card(prov, reading, EDITED, {
              identityKey: billIdentityKey({ ...reading, totalAmount: STORED_TOTAL }),
              chargeThisMonth: charged
            })
          );
          expect(row.saveFailed).toBeUndefined();
          const seen = {
            parse: await windowParse('accepted', prov, reading, STORED_TOTAL),
            list: await bellList('accepted', prov, reading, STORED_TOTAL)
          };
          const confirmed = await windowConfirm('accepted', prov, reading, STORED_TOTAL, true);
          expect({
            parse: seen.parse,
            list: seen.list,
            confirm: confirmed,
            bills: monthBills(POWER).map((b) => b.totalAmount),
            month: monthOf(POWER)
          }).toEqual({
            parse: { copy: true, copyUncharged: !charged, ofTyped: false, stored: null },
            list: { copy: true, copyUncharged: !charged, ofTyped: false, stored: null },
            confirm: charged ? 'refused as a copy' : 'the stored bill charged',
            bills: [EDITED],
            month: EDITED
          });
        }
      );
    }
  }
  it('copy table: another payment code of the same kind is another document, in both directions', async () => {
    const prov = P(true);
    const reading = docOf(prov);
    await store('typed', prov, reading, true);
    const other = { ...reading, paymentCode: '000000120005' };
    expect(await windowConfirm('accepted', prov, other, OTHER_TOTAL, true)).toBe('a second bill');
    db.bills = [];
    db.buildings = { [BUILDING]: freshBuilding() };
    await store('accepted', prov, reading, true);
    expect(await windowConfirm('typed', prov, other, OTHER_TOTAL, true)).toBe('a second bill');
  });
  it('copy table: another period is another document, in both directions', async () => {
    const prov = P(false);
    const reading = docOf(prov);
    const next = { ...reading, periodStart: '2026-11-04T00:00:00.000Z', periodEnd: '2026-12-04T00:00:00.000Z' };
    await store('typed', prov, reading, true);
    expect(await windowConfirm('accepted', prov, next, STORED_TOTAL, true)).toBe('a second bill');
    expect(await windowConfirm('typed', prov, { ...next, issueDate: '2026-12-06T00:00:00.000Z' }, 130, true)).toBe('a second bill');
  });
  it('R1: a typed card that replaces the month\'s one bill carries the mark; an accepted bill that replaces it drops it', async () => {
    const prov = P(false);
    const reading = docOf(prov);
    const earlier = { ...reading, periodStart: '2026-09-04T00:00:00.000Z', periodEnd: '2026-10-04T00:00:00.000Z' };
    await store('accepted', prov, earlier, true);
    const [typedRow] = await confirm(card(prov, reading, 105, { amountTyped: true, chargeThisMonth: true, onOccupied: 'replace' }));
    expect([typedRow.saveFailed, db.bills.length, db.bills[0].amountTyped]).toEqual([undefined, 1, true]);
    // the same document read whole: a copy of the bill typed then
    expect(await windowConfirm('accepted', prov, reading, STORED_TOTAL, true)).toBe('refused as a copy');
    const [acceptedRow] = await confirm(
      card(prov, earlier, 90, { identityKey: billIdentityKey({ ...earlier, totalAmount: 90 }), chargeThisMonth: true, onOccupied: 'replace' })
    );
    expect([acceptedRow.saveFailed, db.bills.length, db.bills[0].totalAmount, 'amountTyped' in db.bills[0]]).toEqual([undefined, 1, 90, false]);
  });
});

describe('R1, R2, R3 through the bell (review of AMOUNT-G-2)', () => {
  it('R2: 555,00 typed on the card of a copy of an uncharged 110,00: refused as a copy, nothing charged', async () => {
    db.items[I1] = keptItem(I1, readPower({ totalAmount: 110 }));
    await bell(I1, { chargeThisMonth: false });
    expect(rows(POWER)).toEqual([null, null, null]);
    db.items[I2] = typedItem(I2, readPower());
    const listedCopy = (await listed()).find((i) => i._id === I2);
    expect([listedCopy.copy, listedCopy.copyUncharged]).toEqual([true, undefined]);
    const answer = await bell(I2, { typedAmount: '555,00' });
    expect([answer.body.copy, answer.body.totalAmount, answer.body.confirmedAs]).toEqual([true, 110, 'copy']);
    expect(monthBills(POWER).map((b) => [b.totalAmount, b.chargedAmount])).toEqual([[110, 0]]);
    expect(rows(POWER)).toEqual([null, null, null]);
    expect(db.posts).toEqual([]);
  });
  it('R3: the card of a copy is closed by its «Καταχώρηση» with nothing typed, as the copy of an accepted item', async () => {
    db.items[I1] = typedItem(I1, readPower());
    await bell(I1, { typedAmount: '105,00' });
    db.items[I2] = typedItem(I2, readPower());
    const answer = await bell(I2, {});
    expect([answer.body.copy, answer.body.totalAmount, db.items[I2].status]).toEqual([true, 105, 'confirmed']);
    expect(monthBills(POWER).length).toBe(1);
    expect(rows(POWER)).toEqual([42, 36.75, 26.25]);
    // and any text, valid or not
    db.items[I3] = typedItem(I3, readPower());
    expect((await bell(I3, { typedAmount: '1e2' })).body.copy).toBe(true);
    expect(monthBills(POWER).length).toBe(1);
  });
  it('R1: typed 105,00, then the same document read whole (110,00): a copy at the bell, in both orders', async () => {
    db.items[I1] = typedItem(I1, readPower());
    await bell(I1, { typedAmount: '105,00' });
    db.items[I2] = keptItem(I2, readPower({ totalAmount: 110 }));
    expect((await listed()).find((i) => i._id === I2).copy).toBe(true);
    const answer = await bell(I2, { onOccupied: 'add' });
    expect([answer.body.copy, answer.body.totalAmount]).toEqual([true, 105]);
    expect(monthBills(POWER).map((b) => b.totalAmount)).toEqual([105]);
    expect(rows(POWER)).toEqual([42, 36.75, 26.25]);
    // the other order
    db.bills = [];
    db.posts = [];
    db.buildings = { [BUILDING]: freshBuilding() };
    db.items[I1] = keptItem(I1, readPower({ totalAmount: 110 }));
    await bell(I1);
    db.items[I2] = typedItem(I2, readPower());
    expect((await bell(I2, { typedAmount: '105,00', onOccupied: 'add' })).body.copy).toBe(true);
    expect(monthBills(POWER).map((b) => b.totalAmount)).toEqual([110]);
    expect(rows(POWER)).toEqual([44, 38.5, 27.5]);
  });
  // R11 (review of AMOUNT-G-2) as CARD-Q part 2 changed it (the owner's choice of 29/12/2026): over a bill
  // stored with a typed amount (the mark), a copy of it, read or typed, the same total or another and
  // the same share or another, is never charged with ITS figures; over one that was NOT charged, its
  // card is given the STORED bill's own figures (`storedFigures`) and, the switch on, the stored bill is
  // charged with them, once (shown = charged). Over one that was charged: a plain copy in every door.
  const windowCopy = (reading, extra = {}) =>
    confirm({
      buildingId: BUILDING,
      expenseId: POWER,
      ...reading,
      term: DEC,
      identityKey: billIdentityKey(reading),
      chargeThisMonth: true,
      ...extra
    });
  const read110 = () =>
    readPower({ textSource: undefined, ocrText: undefined, proposedTerm: undefined, totalAmount: 110 });
  const monthSum = (expenseId = POWER) =>
    Math.round(rows(expenseId).reduce((s, v) => s + (v || 0), 0) * 100) / 100;
  // CARD-Q R2: the offer of the stored bill (its id and figures) as the list and the parse give it,
  // which the card sends back as the proof of what it showed
  const offerOf = (bill, figures) => ({ billId: String(bill._id), ...figures });
  it('R11: a read bill over one stored with a typed amount and ANOTHER total, not charged (CARD-Q): its card is given the stored 105,00; the switch on charges 105,00, not the 110,00 read', async () => {
    db.items[I1] = typedItem(I1, readPower());
    await bell(I1, { typedAmount: '105,00', chargeThisMonth: false });
    db.items[I2] = keptItem(I2, readPower({ totalAmount: 110 }));
    const listedCopy = (await listed()).find((i) => i._id === I2);
    expect([listedCopy.copy, listedCopy.copyUncharged, listedCopy.copyOfTyped, listedCopy.storedFigures]).toEqual([
      true,
      true,
      true,
      offerOf(db.bills[0], { totalAmount: 105 })
    ]);
    const answer = await bell(I2, { chargeThisMonth: true, storedFigures: listedCopy.storedFigures });
    expect([answer.body.totalAmount, answer.body.confirmedAs]).toEqual([105, 'charged']);
    expect(monthBills(POWER).map((b) => [b.totalAmount, b.chargedAmount, b.amountTyped])).toEqual([[105, 105, true]]);
    expect(rows(POWER)).toEqual([42, 36.75, 26.25]);
    // then a plain copy: the window's confirm 409, the month's charge unchanged
    const [row] = await windowCopy(read110());
    expect([row.saveFailed, row.status, !!row.copyOf]).toEqual([true, 409, true]);
    expect((await windowCopy(read110(), { chargeThisMonth: false }))[0].status).toBe(409);
    expect(rows(POWER)).toEqual([42, 36.75, 26.25]);
  });
  it('R11: a read bill over one stored with a typed amount, the SAME total, not charged (CARD-Q): the switch off records and charges nothing; on, the stored bill charged once', async () => {
    db.items[I1] = typedItem(I1, readPower());
    await bell(I1, { typedAmount: '110,00', chargeThisMonth: false });
    db.items[I2] = keptItem(I2, readPower({ totalAmount: 110 }));
    const listedCopy = (await listed()).find((i) => i._id === I2);
    expect([listedCopy.copy, listedCopy.copyUncharged, listedCopy.copyOfTyped, listedCopy.storedFigures]).toEqual([
      true,
      true,
      true,
      offerOf(db.bills[0], { totalAmount: 110 })
    ]);
    // the switch off: the window 409, the bell closes it as a copy, nothing written
    const [off] = await windowCopy(read110(), { chargeThisMonth: false });
    expect([off.saveFailed, off.status, !!off.copyOf]).toEqual([true, 409, true]);
    const closed = await bell(I2, { chargeThisMonth: false });
    expect([closed.body.copy, closed.body.confirmedAs, db.items[I2].status]).toEqual([true, 'copy', 'confirmed']);
    expect(rows(POWER)).toEqual([null, null, null]);
    expect(db.posts).toEqual([]);
    // the switch on (the window): charged once, a second press charges nothing more
    const [on] = await windowCopy(read110(), { storedFigures: listedCopy.storedFigures });
    expect([on.saveFailed, on.existed, on.chargedStored]).toEqual([undefined, true, true]);
    const [again] = await windowCopy(read110(), { storedFigures: listedCopy.storedFigures });
    expect([again.saveFailed, again.status, again.outdated]).toEqual([true, 409, true]);
    expect(monthBills(POWER).map((b) => [b.totalAmount, b.chargedAmount, b.amountTyped])).toEqual([[110, 110, true]]);
    expect(rows(POWER)).toEqual([44, 38.5, 27.5]);
  });
  it('R11: a read bill over one stored with a typed amount, the SAME total, not charged (CARD-Q): only a stored bill that says it put 0 and holds figures of whole cents is charged from its copy', async () => {
    // the stored bill's fields as the database may hold them (raw, past the model)
    const shapes = [
      ['chargedAmount 0', {}, true],
      ['chargedAmount absent', { chargedAmount: '<absent>' }, false],
      ['chargedAmount null', { chargedAmount: null }, false],
      ["chargedAmount ''", { chargedAmount: '' }, false],
      ["chargedAmount '0' (text)", { chargedAmount: '0' }, false],
      ['chargedAmount 110 (charged)', { chargedAmount: 110 }, false],
      ["totalAmount '110' (text)", { totalAmount: '110' }, false],
      ['totalAmount 110.004', { totalAmount: 110.004 }, false],
      ['totalAmount 0', { totalAmount: 0 }, false],
      ['totalAmount null', { totalAmount: null }, false],
      ['a ΔΕΗ bill holding a share', { chargeableAmount: 100 }, false],
      ['chargeableAmount null', { chargeableAmount: null }, true]
    ];
    for (const [name, change, offered] of shapes) {
      db.bills = [];
      db.posts = [];
      db.buildings = { [BUILDING]: freshBuilding() };
      db.items[I1] = typedItem(I1, readPower());
      await bell(I1, { typedAmount: '110,00', chargeThisMonth: false });
      for (const [k, v] of Object.entries(change)) {
        if (v === '<absent>') delete db.bills[0][k];
        else db.bills[0][k] = v;
      }
      db.items[I2] = keptItem(I2, readPower({ totalAmount: 110 }));
      const listedCopy = (await listed()).find((i) => i._id === I2);
      delete db.items[I2];
      const [row] = await windowCopy(read110(), offered ? { storedFigures: listedCopy.storedFigures } : {});
      expect([
        name,
        listedCopy.copy,
        listedCopy.copyUncharged === true,
        listedCopy.storedFigures ?? null,
        row.saveFailed ? row.status : 'charged',
        monthSum()
      ]).toEqual([
        name,
        true,
        offered,
        offered ? offerOf(db.bills[0], { totalAmount: 110 }) : null,
        offered ? 'charged' : 409,
        offered ? 110 : name === 'chargedAmount 110 (charged)' ? 0 : 0
      ]);
    }
  });
  it('R11: ΕΥΔΑΠ, the same payable, another share than the one stored with a typed amount (CARD-Q, the second review\'s witness): the card shows 85,87, and 85,87 is charged', async () => {
    db.items[I1] = typedItem(I1, readWater(), WATER);
    // typed: 275,87 with 190,00 of earlier debts, the tenants' share 85,87 (not charged)
    await bell(I1, { typedAmount: '275,87', typedPriorBalance: '190,00', chargeThisMonth: false }, WATER);
    // read whole: the same payable, its own reading saying the tenants pay 75,87
    db.items[I2] = keptItem(I2, readWater({ totalAmount: 275.87, chargeableAmount: 75.87 }), WATER);
    const listedCopy = (await listed()).find((i) => i._id === I2);
    expect([listedCopy.copy, listedCopy.copyUncharged, listedCopy.copyOfTyped, listedCopy.storedFigures]).toEqual([
      true,
      true,
      true,
      offerOf(db.bills[0], { totalAmount: 275.87, chargeableAmount: 85.87, priorBalance: 190 })
    ]);
    const answer = await bell(I2, { chargeThisMonth: true, storedFigures: listedCopy.storedFigures }, WATER);
    expect(answer.body.confirmedAs).toBe('charged');
    expect(monthBills(WATER).map((b) => [b.totalAmount, b.chargeableAmount, b.chargedAmount, b.amountTyped])).toEqual([
      [275.87, 85.87, 85.87, true]
    ]);
    expect(monthSum(WATER)).toBe(85.87);
    expect(db.posts.map((p) => p.expenses.map((e) => e.amount))).toEqual([[85.87]]);
  });

  // CARD-Q part 2: what a request cannot change, once is once
  describe('CARD-Q part 2: the stored bill charged from its copy, with ITS figures, once', () => {
    const typedThenOff = async (provider = 'deh') => {
      if (provider === 'eydap') {
        db.items[I1] = typedItem(I1, readWater(), WATER);
        await bell(I1, { typedAmount: '275,87', typedPriorBalance: '190,00', chargeThisMonth: false }, WATER);
      } else {
        db.items[I1] = typedItem(I1, readPower());
        await bell(I1, { typedAmount: '105,00', chargeThisMonth: false });
      }
      expect(db.posts).toEqual([]);
    };
    // what the card of its copy was given and sends back (the offer's shape: the tests above)
    const shown = () =>
      offerOf(
        db.bills[0],
        db.bills[0].provider === 'eydap'
          ? { totalAmount: 275.87, chargeableAmount: 85.87, priorBalance: 190 }
          : { totalAmount: 105 }
      );
    it('CARD-Q once: two requests at the same moment (the window twice, the window and the bell) charge it once', async () => {
      await typedThenOff();
      const both = await Promise.all([
        windowCopy(read110(), { storedFigures: shown() }),
        windowCopy(read110(), { storedFigures: shown() })
      ]);
      expect(both.map(([r]) => (r.saveFailed ? r.status : 'charged')).sort()).toEqual([409, 'charged']);
      expect(monthSum()).toBe(105);
      db.bills = [];
      db.posts = [];
      db.buildings = { [BUILDING]: freshBuilding() };
      db.items = {};
      await typedThenOff();
      db.items[I2] = keptItem(I2, readPower({ totalAmount: 110 }));
      db.items[I3] = typedItem(I3, readPower());
      const proof = shown();
      const answers = await Promise.all([
        bell(I2, { chargeThisMonth: true, storedFigures: proof }),
        bell(I3, { chargeThisMonth: true, storedFigures: proof }),
        windowCopy(read110(), { storedFigures: proof })
      ]);
      // (R2: the later ones' proof no longer holds: the bill it showed is charged)
      const said = (a) => (a.body ? a.body.confirmedAs ?? (a.body.outdated ? 'out of date' : '?') : a[0].saveFailed ? (a[0].outdated ? 'out of date' : '?') : 'charged');
      expect(answers.map(said).sort()).toEqual(['charged', 'out of date', 'out of date']);
      expect(monthBills(POWER).map((b) => [b.totalAmount, b.chargedAmount])).toEqual([[105, 105]]);
      expect(monthSum()).toBe(105);
      expect(db.posts.length).toBe(1);
    });
    it('CARD-Q once: a second press of the same card under the bell charges nothing more', async () => {
      await typedThenOff();
      db.items[I2] = typedItem(I2, readPower());
      expect((await bell(I2, { chargeThisMonth: true, storedFigures: shown() })).body.confirmedAs).toBe('charged');
      expect((await refusal(I2, { chargeThisMonth: true, storedFigures: shown() })).status).toBe(404);
      expect(monthSum()).toBe(105);
      expect(db.posts.length).toBe(1);
    });
    it('CARD-Q request: the amounts a window request carries are not obeyed: the stored figures are charged (a typed card\'s figures that are no amount: refused without the proof, as every typed card; R6: with it, not even validated)', async () => {
      for (const extra of [
        { totalAmount: 999 },
        { totalAmount: 999, chargeableAmount: 1 },
        { amountTyped: false },
        { amountTyped: true, totalAmount: 120 },
        { amountTyped: true, totalAmount: '999,00' },
        { identityKey: undefined, totalAmount: 105.5 }
      ]) {
        db.bills = [];
        db.posts = [];
        db.buildings = { [BUILDING]: freshBuilding() };
        await typedThenOff();
        const [row] = await windowCopy(read110(), { ...extra, storedFigures: shown() });
        expect([JSON.stringify(extra), row.saveFailed, row.existed, monthBills(POWER).map((b) => [b.totalAmount, b.chargedAmount]), monthSum()]).toEqual([
          JSON.stringify(extra),
          undefined,
          true,
          [[105, 105]],
          105
        ]);
      }
      for (const extra of [{ amountTyped: true, totalAmount: 'abc' }, { amountTyped: true, totalAmount: 0 }]) {
        db.bills = [];
        db.posts = [];
        db.buildings = { [BUILDING]: freshBuilding() };
        await typedThenOff();
        // (R6: with the proof they are not even validated: the stored figures are charged; without it, 422)
        const [plain] = await windowCopy(read110(), extra);
        expect([JSON.stringify(extra), plain.saveFailed, plain.status, monthSum()]).toEqual([JSON.stringify(extra), true, 422, 0]);
        const [row] = await windowCopy(read110(), { ...extra, storedFigures: shown() });
        expect([JSON.stringify(extra), row.saveFailed, row.existed, monthSum()]).toEqual([JSON.stringify(extra), undefined, true, 105]);
      }
    });
    it('CARD-Q request: the figures a bell request carries are not obeyed: the stored figures are charged', async () => {
      for (const [kind, body] of [
        ['typed', { typedAmount: '999,00' }],
        ['typed', { typedAmount: 'abc' }],
        ['typed', { typedAmount: '999,00', typedPriorBalance: '0' }],
        ['read', { totalAmount: 999 }],
        ['read', { totalAmount: 999, chargeableAmount: 1 }]
      ]) {
        db.bills = [];
        db.posts = [];
        db.items = {};
        db.buildings = { [BUILDING]: freshBuilding() };
        await typedThenOff();
        db.items[I2] = kind === 'typed' ? typedItem(I2, readPower()) : keptItem(I2, readPower({ totalAmount: 110 }));
        let got;
        try {
          got = (await bell(I2, { chargeThisMonth: true, storedFigures: shown(), ...body })).body.confirmedAs;
        } catch (err) {
          got = `refused ${err.statusCode}`;
        }
        expect([kind, JSON.stringify(body), got, monthBills(POWER).map((b) => [b.totalAmount, b.chargedAmount]), monthSum()]).toEqual([
          kind,
          JSON.stringify(body),
          kind === 'read' && 'typedAmount' in body ? 'refused 422' : 'charged',
          [[105, 105]],
          105
        ]);
      }
    });
    it('CARD-Q ΕΥΔΑΠ through the bell, a copy to type: the stored share charged, whatever is typed', async () => {
      await typedThenOff('eydap');
      db.items[I2] = typedItem(I2, readWater(), WATER);
      const listedCopy = (await listed()).find((i) => i._id === I2);
      expect(listedCopy.storedFigures).toEqual(shown());
      const answer = await bell(
        I2,
        { chargeThisMonth: true, typedAmount: '280,00', typedPriorBalance: '0', storedFigures: listedCopy.storedFigures },
        WATER
      );
      expect(answer.body.confirmedAs).toBe('charged');
      expect(monthBills(WATER).map((b) => [b.totalAmount, b.chargeableAmount, b.chargedAmount])).toEqual([[275.87, 85.87, 85.87]]);
      expect(monthSum(WATER)).toBe(85.87);
    });
    it('CARD-Q after the charge: the same bill a third time is a plain copy, no figures, no charge', async () => {
      await typedThenOff();
      db.items[I2] = typedItem(I2, readPower());
      await bell(I2, { chargeThisMonth: true, storedFigures: shown() });
      db.items[I3] = keptItem(I3, readPower({ totalAmount: 110 }));
      const third = (await listed()).find((i) => i._id === I3);
      expect([third.copy, third.copyUncharged, third.copyOfTyped, third.storedFigures]).toEqual([true, undefined, true, undefined]);
      expect((await bell(I3, { chargeThisMonth: true })).body.confirmedAs).toBe('copy');
      expect(monthSum()).toBe(105);
    });
    // CARD-Q R2 (the lead's ruling on the first review): the charge is bound to what the card showed. A
    // proof that no longer holds is refused (`outdated`), nothing written, nothing charged, never a
    // new bill; without a proof a copy is a plain copy (the copy table's cells «the proof not sent»).
    const NEXT = 2027010100;
    const changes = [
      ['the stored bill deleted', () => (db.bills = []), {}],
      ['the stored amount corrected 105 → 133', () => (db.bills[0].totalAmount = 133), {}],
      ['the stored bill charged meanwhile', () => (db.bills[0].chargedAmount = 105), {}],
      ['the stored bill undone meanwhile (its record taken back)', async () => {
        await inboxManager.undoConfirm({ realm: { _id: REALM, name: 'ΔΟΚΙΜΗ' }, params: { id: I1 } }, { json() {} });
      }, {}],
      ['the stored bill replaced meanwhile (an accepted bill)', async () => {
        // (another document: its own issue day; the replace keeps the bill's id, not its mark)
        const other = { ...read110(), totalAmount: 120, issueDate: '2026-12-02T00:00:00.000Z' };
        const [row] = await confirm({ buildingId: BUILDING, expenseId: POWER, ...other, identityKey: billIdentityKey(other), term: DEC, onOccupied: 'replace', chargeThisMonth: false });
        expect([row.saveFailed, db.bills.length, db.bills[0].totalAmount, db.bills[0].amountTyped]).toEqual([undefined, 1, 120, undefined]);
      }, {}],
      ['the month changed on the card', () => {}, { term: NEXT }],
      ['the expense changed on the card', () => {}, { expenseId: WATER }],
      ['an echo with altered figures (one cent more)', () => {}, { proof: (o) => ({ ...o, totalAmount: 105.01 }) }],
      ['an echo with figures as text', () => {}, { proof: (o) => ({ ...o, totalAmount: '105' }) }],
      ['an echo with figures not of whole cents', () => {}, { proof: (o) => ({ ...o, totalAmount: 105.004 }) }],
      ['an echo that is no object', () => {}, { proof: () => 'yes' }],
      ['an echo with another bill\'s identity (a typed bill of the next month)', async () => {
        db.bills.push({ ...db.bills[0], _id: 'bill-next', term: NEXT, identityKey: undefined });
      }, { proof: (o) => ({ ...o, billId: 'bill-next' }) }],
      ['an echo with another bill\'s identity (another typed bill of the same month)', async () => {
        db.bills.push({ ...db.bills[0], _id: 'bill-other', periodStart: '2026-09-05T00:00:00.000Z', periodEnd: '2026-10-04T00:00:00.000Z', identityKey: undefined });
      }, { proof: (o) => ({ ...o, billId: 'bill-other' }) }],
      ['an echo naming a bill of another organisation', async () => {
        db.bills.push({ ...db.bills[0], _id: 'bill-foreign', realmId: 'r2' });
      }, { proof: (o) => ({ ...o, billId: 'bill-foreign' }) }]
    ];
    const after = () => ({
      bills: db.bills.map((b) => [String(b.realmId), Number(b.term), b.expenseId, b.totalAmount, b.chargedAmount]).sort(),
      posts: db.posts.length
    });
    for (const door of ['the window', 'the bell']) {
      for (const [name, change, how] of changes) {
        it(`R2 proof: a proof that no longer holds, ${door}, ${name}: refused (out of date), nothing recorded or charged`, async () => {
          await typedThenOff();
          const proof = (how.proof || ((o) => o))(shown());
          if (door === 'the bell') db.items[I2] = keptItem(I2, readPower({ totalAmount: 110 }));
          await change();
          const before = after();
          let said;
          if (door === 'the window') {
            const [row] = await windowCopy(read110(), {
              storedFigures: proof,
              ...(how.term ? { term: how.term } : {}),
              ...(how.expenseId ? { expenseId: how.expenseId } : {})
            });
            said = [row.saveFailed, row.status, row.outdated, row.el, 'copyOf' in row];
          } else {
            const answer = await bell(
              I2,
              { chargeThisMonth: true, storedFigures: proof, ...(how.term ? { term: how.term } : {}) },
              how.expenseId || POWER
            );
            said = [answer.status === 409, answer.status, answer.body.outdated, answer.body.el, 'copyOf' in answer.body];
            expect(db.items[I2].status).toBe('pending');
          }
          expect([name, said, after()]).toEqual([name, [true, 409, true, undefined, false], before]);
        });
      }
    }
    it('R2 proof: the bell, a card to type: the proof holds the figures it showed, nothing typed taken; a proof that no longer holds is refused', async () => {
      await typedThenOff();
      db.items[I2] = typedItem(I2, readPower());
      const proof = shown();
      db.bills[0].totalAmount = 133;
      const refused = await bell(I2, { chargeThisMonth: true, storedFigures: proof, typedAmount: '133,00' });
      expect([refused.status, refused.body.outdated, db.items[I2].status, monthSum(), db.bills.length]).toEqual([409, true, 'pending', 0, 1]);
      // figures that are none: refused the same way, nothing typed taken instead
      const none = await bell(I2, { chargeThisMonth: true, storedFigures: { ...proof, totalAmount: 'abc' }, typedAmount: '133,00' });
      expect([none.status, none.body.outdated, monthSum(), db.bills.length]).toEqual([409, true, 0, 1]);
    });
    // CARD-Q R6: a proof that fits is judged first: this document's amount, share and earlier debts are
    // neither validated nor used (the stored bill is charged with its own figures); without a proof, as on nas
    it('R6: a ΔΕΗ reading of 0,00 over a stored 105,00, the proof as given: charged 105,00 once, both doors; without it refused as on nas', async () => {
      for (const door of ['the window', 'the bell']) {
        db.bills = [];
        db.posts = [];
        db.items = {};
        db.buildings = { [BUILDING]: freshBuilding() };
        await typedThenOff();
        const zero = readPower({ textSource: undefined, ocrText: undefined, proposedTerm: undefined, totalAmount: 0 });
        if (door === 'the window') {
          const [plain] = await windowCopy(zero);
          expect([door, plain.saveFailed, plain.status, monthSum()]).toEqual([door, true, 422, 0]);
          const [row] = await windowCopy(zero, { storedFigures: shown() });
          expect([door, row.saveFailed, row.existed, row.chargedAmount]).toEqual([door, undefined, true, 105]);
        } else {
          db.items[I2] = keptItem(I2, readPower({ totalAmount: 0 }));
          expect([door, (await refusal(I2, { chargeThisMonth: true })).status]).toEqual([door, 422]);
          expect((await bell(I2, { chargeThisMonth: true, storedFigures: shown() })).body.confirmedAs).toBe('charged');
        }
        expect([door, monthBills(POWER).map((b) => [b.totalAmount, b.chargedAmount]), monthSum(), db.posts.length]).toEqual([door, [[105, 105]], 105, 1]);
      }
    });
    it('R6: an ΕΥΔΑΠ reading whose earlier debts exceed its payable (a share refused on its own) over a stored bill that fits: charged the stored 85,87, both doors', async () => {
      for (const door of ['the window', 'the bell']) {
        db.bills = [];
        db.posts = [];
        db.items = {};
        db.buildings = { [BUILDING]: freshBuilding() };
        await typedThenOff('eydap');
        const odd = { totalAmount: 275.87, chargeableAmount: -24.13 };
        if (door === 'the window') {
          const reading = readWater({ textSource: undefined, ocrText: undefined, proposedTerm: undefined, ...odd });
          const [row] = await confirm({ buildingId: BUILDING, expenseId: WATER, ...reading, term: DEC, identityKey: billIdentityKey(reading), chargeThisMonth: true, storedFigures: shown() });
          expect([door, row.saveFailed, row.existed]).toEqual([door, undefined, true]);
        } else {
          db.items[I2] = keptItem(I2, readWater(odd), WATER);
          expect((await bell(I2, { chargeThisMonth: true, storedFigures: shown() }, WATER)).body.confirmedAs).toBe('charged');
        }
        expect([door, monthBills(WATER).map((b) => [b.totalAmount, b.chargeableAmount, b.chargedAmount]), monthSum(WATER)]).toEqual([door, [[275.87, 85.87, 85.87]], 85.87]);
      }
    });
    // CARD-Q R8: the proof is EVERY figure the card shows, each a whole number of cents; keys not offered are ignored
    it('R8 proof: the earlier debts missing, altered or as text, a share of 85,870000001, an empty id: refused, nothing charged; a key not offered: ignored', async () => {
      const refusedWith = [
        ['the earlier debts missing', (o) => { const x = { ...o }; delete x.priorBalance; return x; }],
        ['the earlier debts altered', (o) => ({ ...o, priorBalance: 190.01 })],
        ['the earlier debts as text', (o) => ({ ...o, priorBalance: '190' })],
        ['the earlier debts null', (o) => ({ ...o, priorBalance: null })],
        ['the share missing', (o) => { const x = { ...o }; delete x.chargeableAmount; return x; }],
        ['a share of 85,870000001', (o) => ({ ...o, chargeableAmount: 85.870000001 })],
        ['an amount that is no number', (o) => ({ ...o, totalAmount: NaN })],
        ['an empty id', (o) => ({ ...o, billId: '' })]
      ];
      for (const [name, change] of refusedWith) {
        db.bills = [];
        db.posts = [];
        db.items = {};
        db.buildings = { [BUILDING]: freshBuilding() };
        await typedThenOff('eydap');
        db.items[I2] = keptItem(I2, readWater({ totalAmount: 275.87, chargeableAmount: 75.87 }), WATER);
        const answer = await bell(I2, { chargeThisMonth: true, storedFigures: change(shown()) }, WATER);
        expect([name, answer.status, answer.body.outdated, monthSum(WATER), db.posts.length]).toEqual([name, 409, true, 0, 0]);
      }
      for (const [name, provider, change] of [
        ['ΕΥΔΑΠ, a key not offered', 'eydap', (o) => ({ ...o, note: 'x', paymentCodeCents: 1 })],
        ['ΔΕΗ, a share and earlier debts it was not offered', 'deh', (o) => ({ ...o, chargeableAmount: 1, priorBalance: 2 })]
      ]) {
        db.bills = [];
        db.posts = [];
        db.items = {};
        db.buildings = { [BUILDING]: freshBuilding() };
        await typedThenOff(provider);
        const [expenseId, read] = provider === 'eydap' ? [WATER, readWater({ totalAmount: 275.87, chargeableAmount: 75.87 })] : [POWER, readPower({ totalAmount: 110 })];
        db.items[I2] = keptItem(I2, read, expenseId);
        const answer = await bell(I2, { chargeThisMonth: true, storedFigures: change(shown()) }, expenseId);
        expect([name, answer.body.confirmedAs, monthSum(expenseId)]).toEqual([name, 'charged', provider === 'eydap' ? 85.87 : 105]);
      }
    });
    // CARD-Q R9: where the charged figure comes from, told apart where it can be: the charging step itself
    it('R9 charging step: the stored bill of 85,87 with a fitting proof whose figures are then altered in memory to 99,99: 85,87 is charged', () => {
      const stored = { _id: 'bill-9', provider: 'eydap', totalAmount: 275.87, chargeableAmount: 85.87, amountTyped: true, chargedAmount: 0 };
      const proof = { billId: 'bill-9', totalAmount: 275.87, chargeableAmount: 85.87, priorBalance: 190 };
      expect(storedChargeOf(stored, proof)).toBe(85.87);
      proof.totalAmount = 99.99;
      proof.chargeableAmount = 99.99;
      proof.priorBalance = 0;
      expect(storedChargeOf(stored, proof)).toBe(85.87);
      expect(storedChargeOf({ ...stored, provider: 'deh', chargeableAmount: undefined, totalAmount: 105 }, { billId: 'bill-9', totalAmount: 99.99 })).toBe(105);
    });
    // CARD-Q R10 (the third review): once the proof fits, the confirm charges THAT stored bill with its own
    // figures and nothing else: no Bill is built or validated from the request, whatever its fields say
    const charged105 = () => [monthBills(POWER).map((b) => [b.totalAmount, b.chargedAmount]), monthSum(), db.posts.length, db.built];
    it('R10: a fitting proof, the window, the request\'s total as text, missing, negative, NaN, the share as text: the stored bill charged once with its own figures, no Bill built from the request', async () => {
      for (const extra of [
        { totalAmount: 'not an amount' },
        { totalAmount: 'not an amount', amountTyped: true },
        { totalAmount: undefined },
        { totalAmount: null },
        { totalAmount: -5 },
        { totalAmount: NaN },
        { totalAmount: { $gt: 0 } },
        { chargeableAmount: 'x' },
        { totalAmount: '', chargeableAmount: -1 }
      ]) {
        db.bills = [];
        db.posts = [];
        db.buildings = { [BUILDING]: freshBuilding() };
        await typedThenOff();
        db.built = 0;
        const [row] = await windowCopy(read110(), { ...extra, storedFigures: shown() });
        expect([String(Object.entries(extra)), row.saveFailed, row.chargeError, row.existed, row.chargedAmount, ...charged105()]).toEqual([
          String(Object.entries(extra)), undefined, undefined, true, 105, [[105, 105]], 105, 1, 0
        ]);
      }
    });
    it('R10: a fitting proof, the bell, the request\'s total as text, missing, negative: the stored bill charged once with its own figures, no Bill built from the request', async () => {
      for (const body of [{ totalAmount: 'not an amount' }, {}, { totalAmount: null }, { totalAmount: -5 }, { totalAmount: '' }]) {
        db.bills = [];
        db.posts = [];
        db.items = {};
        db.buildings = { [BUILDING]: freshBuilding() };
        await typedThenOff();
        db.items[I2] = keptItem(I2, readPower({ totalAmount: 110 }));
        db.built = 0;
        const answer = await bell(I2, { chargeThisMonth: true, storedFigures: shown(), ...body });
        expect([JSON.stringify(body), answer.body.confirmedAs, answer.body.chargeError, ...charged105()]).toEqual([
          JSON.stringify(body), 'charged', undefined, [[105, 105]], 105, 1, 0
        ]);
      }
    });
    it('R10: a proof sent with another month or another expense in the request: out of date in both doors, whatever the total; nothing built, recorded or charged', async () => {
      for (const door of ['the window', 'the bell']) {
        for (const extra of [{ term: NEXT }, { expenseId: WATER }, { term: NEXT, totalAmount: 'abc' }, { expenseId: WATER, totalAmount: undefined }]) {
          db.bills = [];
          db.posts = [];
          db.items = {};
          db.buildings = { [BUILDING]: freshBuilding() };
          await typedThenOff();
          db.built = 0;
          let said;
          if (door === 'the window') {
            const [row] = await windowCopy(read110(), { ...extra, storedFigures: shown() });
            said = [row.status, row.outdated];
          } else {
            db.items[I2] = keptItem(I2, readPower({ totalAmount: 110 }));
            const { expenseId, ...rest } = extra;
            const answer = await bell(I2, { chargeThisMonth: true, storedFigures: shown(), ...rest }, expenseId || POWER);
            said = [answer.status, answer.body.outdated];
          }
          expect([door, JSON.stringify(extra), said, db.bills.map((b) => [b.totalAmount, b.chargedAmount]), monthSum(), monthSum(WATER), db.posts.length, db.built]).toEqual([
            door, JSON.stringify(extra), [409, true], [[105, 0]], 0, 0, 0, 0
          ]);
        }
      }
    });
    it('R10: with B2 archival on, a fitting proof uploads nothing of the request (a new bill\'s picture is archived, as before)', async () => {
      const B2 = { keyId: 'k', applicationKey: 'a', endpoint: 'e.invalid', bucket: 'b' };
      const confirmB2 = async (...bills) => {
        let out;
        await confirmBills({ realm: { _id: REALM, name: 'ΔΟΚΙΜΗ', thirdParties: { b2: B2 } }, body: { bills } }, { json: (x) => (out = x) });
        return out;
      };
      await typedThenOff();
      const [row] = await confirmB2({
        buildingId: BUILDING, expenseId: POWER, ...read110(), term: DEC, identityKey: billIdentityKey(read110()),
        irisCodeBase64: PICTURE, chargeThisMonth: true, storedFigures: shown()
      });
      expect([row.chargedAmount, db.uploads, monthSum()]).toEqual([105, [], 105]);
      const other = { ...read110(), issueDate: '2027-01-05T00:00:00.000Z', dueDate: '2027-01-28T00:00:00.000Z' };
      const [fresh] = await confirmB2({ buildingId: BUILDING, expenseId: POWER, ...other, term: NEXT, identityKey: billIdentityKey(other), irisCodeBase64: PICTURE, chargeThisMonth: false });
      expect([fresh.saveFailed, db.uploads.length]).toEqual([undefined, 1]);
    });
    it('R2 proof: the switch off with the proof as given: a copy, as on nas (the window 409, the bell closes it)', async () => {
      await typedThenOff();
      const [row] = await windowCopy(read110(), { storedFigures: shown(), chargeThisMonth: false });
      expect([row.saveFailed, row.status, !!row.copyOf]).toEqual([true, 409, true]);
      db.items[I2] = keptItem(I2, readPower({ totalAmount: 110 }));
      const answer = await bell(I2, { chargeThisMonth: false, storedFigures: shown() });
      expect([answer.body.confirmedAs, monthSum(), db.posts.length]).toEqual(['copy', 0, 0]);
    });
  });
  it('R11 (nas): an accepted bill edited before it was stored, not charged: the original read again with the charge on charges the stored amount', async () => {
    db.items[I1] = keptItem(I1, readPower({ totalAmount: 60 }));
    // printed 60,00, its amount edited to 75,00 on the card, stored not charged
    await bell(I1, { totalAmount: 75, chargeThisMonth: false });
    db.items[I2] = keptItem(I2, readPower({ totalAmount: 60 }));
    const listedCopy = (await listed()).find((i) => i._id === I2);
    expect([listedCopy.copy, listedCopy.copyUncharged]).toEqual([true, true]);
    const answer = await bell(I2, { chargeThisMonth: true });
    expect(answer.body.confirmedAs).toBe('charged');
    expect(monthBills(POWER).map((b) => [b.totalAmount, b.chargedAmount])).toEqual([[75, 75]]);
    expect(rows(POWER)).toEqual([30, 26.25, 18.75]);
  });
  it('R11: a bill recorded with a typed amount and not charged is charged by undoing it and recording it again with the switch on', async () => {
    db.items[I1] = typedItem(I1, readPower());
    await bell(I1, { typedAmount: '105,00', chargeThisMonth: false });
    expect(rows(POWER)).toEqual([null, null, null]);
    let undone;
    await inboxManager.undoConfirm(
      { realm: { _id: REALM, name: 'ΔΟΚΙΜΗ' }, params: { id: I1 } },
      { json: (x) => (undone = x) }
    );
    expect([undone.ok, db.items[I1].status, db.bills.length]).toEqual([true, 'pending', 0]);
    const again = await bell(I1, { typedAmount: '105,00', chargeThisMonth: true });
    expect(again.body.confirmedAs).toBe('created');
    expect(monthBills(POWER).map((b) => [b.totalAmount, b.chargedAmount, b.amountTyped])).toEqual([[105, 105, true]]);
    expect(rows(POWER)).toEqual([42, 36.75, 26.25]);
  });
});

// R13 (review of AMOUNT-G-2): ONE check of typed figures for both doors (amounttotype.ts
// `typedFiguresOf`, which the bell's `typedAmountsOf` ends in): a request of the window marked
// `amountTyped` is refused unless its payable, and for ΕΥΔΑΠ the tenants' share, are amounts of whole
// cents (a text by `centsOfText`, or a number equal to itself rounded to cents), above 0, the payable
// not above the ceiling and the share not above the payable. An accepted card's request is checked
// exactly as on `nas`.
describe('R13: the window\'s confirm checks typed figures as the bell does', () => {
  const typedCard = (extra = {}) => ({
    buildingId: BUILDING,
    expenseId: POWER,
    expenseName: 'TB-Ρεύμα κοινόχρηστων',
    ...readPower({ textSource: undefined, ocrText: undefined, proposedTerm: undefined }),
    term: DEC,
    amountTyped: true,
    chargeThisMonth: true,
    ...extra
  });
  const waterCard = (extra = {}) =>
    typedCard({
      expenseId: WATER,
      expenseName: 'TB-Νερό κοινόχρηστο',
      ...readWater({ textSource: undefined, ocrText: undefined, proposedTerm: undefined }),
      ...extra
    });
  const refusedRow = (row) => [row.saveFailed, row.status, row.error];
  it('R13: figures that are no amount of whole cents are refused, 422, nothing stored or charged', async () => {
    for (const extra of [
      { totalAmount: 19.123 },
      { totalAmount: 1.230000001 },
      { totalAmount: 0 },
      { totalAmount: -5 },
      { totalAmount: 1000000.01 },
      { totalAmount: 'abc' },
      { totalAmount: '1e2' },
      { totalAmount: '12,345' },
      { totalAmount: null },
      { totalAmount: undefined },
      { totalAmount: true },
      // ΔΕΗ states no share of its own
      { totalAmount: 110, chargeableAmount: 100 }
    ]) {
      const [row] = await confirm(typedCard(extra));
      expect([JSON.stringify(extra), ...refusedRow(row)]).toEqual([JSON.stringify(extra), true, 422, INVALID]);
    }
    for (const extra of [
      { totalAmount: 19.12, chargeableAmount: 18.129 },
      { totalAmount: 100, chargeableAmount: 100.01 },
      { totalAmount: 100, chargeableAmount: 0 },
      { totalAmount: 100, chargeableAmount: -1 },
      { totalAmount: 100 },
      { totalAmount: 100, chargeableAmount: null },
      { totalAmount: 100, chargeableAmount: 'x' }
    ]) {
      const [row] = await confirm(waterCard(extra));
      expect([JSON.stringify(extra), ...refusedRow(row)]).toEqual([JSON.stringify(extra), true, 422, INVALID]);
    }
    expect(db.bills).toEqual([]);
    expect(db.posts).toEqual([]);
  });
  it('R13: a proper request is recorded as before (a number, or a text as written in Greek)', async () => {
    const [power] = await confirm(typedCard({ totalAmount: 110 }));
    const [water] = await confirm(waterCard({ totalAmount: '150,00', chargeableAmount: '100' }));
    expect([power.saveFailed, water.saveFailed]).toEqual([undefined, undefined]);
    expect(monthBills(POWER).map((b) => [b.totalAmount, b.chargeableAmount, b.amountTyped])).toEqual([[110, undefined, true]]);
    expect(monthBills(WATER).map((b) => [b.totalAmount, b.chargeableAmount, b.amountTyped])).toEqual([[150, 100, true]]);
    expect(rows(POWER)).toEqual([44, 38.5, 27.5]);
    expect(rows(WATER)).toEqual([40, 35, 25]);
  });
  it('R13 (nas): a request without the mark (an accepted card) is checked as on nas', async () => {
    const accepted = typedCard({ totalAmount: 19.123, chargeableAmount: undefined, amountTyped: undefined });
    const [row] = await confirm(accepted);
    expect(row.saveFailed).toBeUndefined();
    expect(monthBills(POWER).map((b) => b.totalAmount)).toEqual([19.123]);
  });
  it('R13: the bell takes a number only when it equals itself rounded to cents', async () => {
    db.items[I1] = typedItem(I1, readPower());
    expect(await refusal(I1, { typedAmount: 1.230000001 })).toEqual({ message: INVALID, status: 422, el: true });
    expect(db.bills).toEqual([]);
    const answer = await bell(I1, { typedAmount: 1.23 });
    expect(answer.body.saveFailed).toBeUndefined();
    expect(monthBills(POWER).map((b) => b.totalAmount)).toEqual([1.23]);
  });
});
