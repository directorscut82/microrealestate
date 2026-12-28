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

const { confirmBills, parseBills } = await import('../managers/billmanager.js');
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
  db.bills = [];
  db.seq = 0;
  db.posts = [];
  db.items = {};
  db.buildings = { [BUILDING]: freshBuilding() };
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

// ── R1, R2 (review of AMOUNT-G-2): THE COPY TABLE ───────────────────────────────────────────────────
// incoming {accepted, typed} × stored {accepted, typed, before (no mark, no key: a bill stored before
// this change)} × {the same total, another} × {a payment code, none} × {charged, not charged}: through
// the window's parse, the bell's list and the window's confirm (the charge on, «add» chosen). Every
// cell is stated: a copy or not, and what the month is charged. The cells of an incoming ACCEPTED bill
// over a stored accepted or older bill run unchanged on `nas` (their titles say «(nas)») and give
// the same there.
describe('R1, R2: the copy table', () => {
  const STORED_TOTAL = 110;
  const OTHER_TOTAL = 120;
  const docOf = (withCode) =>
    readPower({
      textSource: undefined,
      ocrText: undefined,
      proposedTerm: undefined,
      ...(withCode ? {} : { rfCode: undefined, paymentCode: undefined })
    });
  const card = (reading, totalAmount, extra) => ({
    buildingId: BUILDING,
    expenseId: POWER,
    expenseName: 'TB-Ρεύμα κοινόχρηστων',
    ...reading,
    totalAmount,
    term: DEC,
    ...extra
  });
  async function store(kind, reading, charged) {
    const accepted = kind === 'accepted';
    const [row] = await confirm(
      card(reading, STORED_TOTAL, {
        ...(accepted
          ? { identityKey: billIdentityKey({ ...reading, totalAmount: STORED_TOTAL }) }
          : { amountTyped: true }),
        chargeThisMonth: charged
      })
    );
    expect(row.saveFailed).toBeUndefined();
    if (kind === 'before') {
      delete db.bills[0].amountTyped;
      delete db.bills[0].identityKey;
    }
  }
  const month = () => rows(POWER).reduce((s, v) => s + (v || 0), 0);
  async function windowParse(kind, reading, total) {
    parsed =
      kind === 'accepted'
        ? { success: true, bill: { ...reading, totalAmount: total }, textSource: 'pdf-text', rawText: 'ΔΕΗ' }
        : {
            success: false,
            amountNotKept: true,
            error: 'Δεν βρέθηκε ποσό πληρωμής',
            detectedProvider: 'deh',
            textSource: 'image-ocr',
            rawText: 'ΔΕΗ',
            partial: { ...reading, missingFields: ['totalAmount'] }
          };
    let out;
    await parseBills(
      { realm: { _id: REALM }, files: [{ buffer: Buffer.from('x'), originalname: 'tb.png' }] },
      { json: (x) => (out = x) }
    );
    const row = (Array.isArray(out) ? out : out.results)[0];
    return { copy: row.copy === true, copyUncharged: row.copyUncharged === true, ofTyped: row.copyOfTyped === true };
  }
  async function bellList(kind, reading, total) {
    db.items[I2] =
      kind === 'accepted'
        ? keptItem(I2, { ...reading, textSource: 'pdf-text', proposedTerm: DEC, totalAmount: total })
        : typedItem(I2, { ...reading, textSource: 'image-ocr', proposedTerm: DEC });
    const it = (await listed()).find((i) => i._id === I2);
    delete db.items[I2];
    return { copy: it.copy === true, copyUncharged: it.copyUncharged === true, ofTyped: it.copyOfTyped === true };
  }
  async function windowConfirm(kind, reading, total) {
    const [row] = await confirm(
      card(reading, total, {
        ...(kind === 'accepted'
          ? { identityKey: billIdentityKey({ ...reading, totalAmount: total }) }
          : { amountTyped: true }),
        chargeThisMonth: true,
        onOccupied: 'add'
      })
    );
    return row.saveFailed
      ? row.status === 409 && row.copyOf
        ? 'refused as a copy'
        : `refused ${row.status}`
      : row.existed
        ? 'the stored bill charged'
        : 'a second bill';
  }
  // what each cell must give
  function expected(incoming, stored, sameTotal, charged) {
    const copy = incoming === 'typed' || sameTotal || stored === 'typed';
    const before = charged ? STORED_TOTAL : 0;
    if (!copy) {
      return { copy, copyUncharged: false, ofTyped: false, confirm: 'a second bill', bills: 2, month: before + OTHER_TOTAL };
    }
    // V3 «charge later», as on `nas`, for an incoming ACCEPTED copy only (R2), of a bill stored
    // WITHOUT the mark (R11: decided by the stored bill alone; over one stored with a typed amount,
    // whatever its total, never: a plain copy)
    const later = incoming === 'accepted' && stored !== 'typed' && !charged;
    return {
      copy,
      copyUncharged: later,
      // R11: a copy of a bill stored with the mark offers no charge at all (no switch on its card)
      ofTyped: stored === 'typed',
      confirm: later ? 'the stored bill charged' : 'refused as a copy',
      bills: 1,
      month: STORED_TOTAL * (charged || later ? 1 : 0)
    };
  }
  for (const incoming of ['accepted', 'typed']) {
    for (const stored of ['accepted', 'typed', 'before']) {
      for (const sameTotal of [true, false]) {
        for (const withCode of [true, false]) {
          for (const charged of [true, false]) {
            const want = expected(incoming, stored, sameTotal, charged);
            const nas = incoming === 'accepted' && stored !== 'typed' ? ' (nas)' : '';
            const title =
              `copy table${nas}: incoming ${incoming} × stored ${stored}, ` +
              `${sameTotal ? 'the same total' : 'another total'}, ${withCode ? 'a payment code' : 'no code'}, ` +
              `${charged ? 'charged' : 'not charged'}: ${want.copy ? 'a copy' : 'another bill'}, ${want.confirm}, the month ${want.month}`;
            it(title, async () => {
              const reading = docOf(withCode);
              await store(stored, reading, charged);
              const total = sameTotal ? STORED_TOTAL : OTHER_TOTAL;
              // (an incoming card to type carries no total until the landlord types one)
              const seen = {
                parse: await windowParse(incoming, reading, total),
                list: await bellList(incoming, reading, total)
              };
              const confirmed = await windowConfirm(incoming, reading, total);
              expect({
                parse: seen.parse,
                list: seen.list,
                confirm: confirmed,
                bills: monthBills(POWER).length,
                month: Math.round(month() * 100) / 100
              }).toEqual({
                parse: { copy: want.copy, copyUncharged: want.copyUncharged, ofTyped: want.ofTyped },
                list: { copy: want.copy, copyUncharged: want.copyUncharged, ofTyped: want.ofTyped },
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
  // R11: «charge later» of a bill stored WITHOUT the mark is nas's, nothing compared: an accepted bill
  // whose amount was EDITED on its card before it was stored (its key keeps the printed figure, T2)
  // is charged with its own amount when the original is read again with the charge on
  const EDITED = 125;
  for (const withCode of [true, false]) {
    for (const charged of [true, false]) {
      it(
        'copy table (nas): incoming accepted × stored accepted, the stored bill\'s amount edited before it was stored, ' +
          `${withCode ? 'a payment code' : 'no code'}, ${charged ? 'charged' : 'not charged'}: a copy, ` +
          `${charged ? 'refused as a copy' : 'the stored bill charged'}, the month ${EDITED}`,
        async () => {
          const reading = docOf(withCode);
          const [row] = await confirm(
            card(reading, EDITED, {
              identityKey: billIdentityKey({ ...reading, totalAmount: STORED_TOTAL }),
              chargeThisMonth: charged
            })
          );
          expect(row.saveFailed).toBeUndefined();
          const seen = {
            parse: await windowParse('accepted', reading, STORED_TOTAL),
            list: await bellList('accepted', reading, STORED_TOTAL)
          };
          const confirmed = await windowConfirm('accepted', reading, STORED_TOTAL);
          expect({
            parse: seen.parse,
            list: seen.list,
            confirm: confirmed,
            bills: monthBills(POWER).map((b) => b.totalAmount),
            month: Math.round(month() * 100) / 100
          }).toEqual({
            parse: { copy: true, copyUncharged: !charged, ofTyped: false },
            list: { copy: true, copyUncharged: !charged, ofTyped: false },
            confirm: charged ? 'refused as a copy' : 'the stored bill charged',
            bills: [EDITED],
            month: EDITED
          });
        }
      );
    }
  }
  it('copy table: another payment code of the same kind is another document, in both directions', async () => {
    const reading = docOf(true);
    await store('typed', reading, true);
    const other = { ...reading, paymentCode: '000000120005' };
    expect(await windowConfirm('accepted', other, OTHER_TOTAL)).toBe('a second bill');
    db.bills = [];
    db.buildings = { [BUILDING]: freshBuilding() };
    await store('accepted', reading, true);
    expect(await windowConfirm('typed', other, OTHER_TOTAL)).toBe('a second bill');
  });
  it('copy table: another period is another document, in both directions', async () => {
    const reading = docOf(false);
    const next = { ...reading, periodStart: '2026-11-04T00:00:00.000Z', periodEnd: '2026-12-04T00:00:00.000Z' };
    await store('typed', reading, true);
    expect(await windowConfirm('accepted', next, STORED_TOTAL)).toBe('a second bill');
    expect(await windowConfirm('typed', { ...next, issueDate: '2026-12-06T00:00:00.000Z' }, 130)).toBe('a second bill');
  });
  it('R1: a typed card that replaces the month\'s one bill carries the mark; an accepted bill that replaces it drops it', async () => {
    const reading = docOf(false);
    const earlier = { ...reading, periodStart: '2026-09-04T00:00:00.000Z', periodEnd: '2026-10-04T00:00:00.000Z' };
    await store('accepted', earlier, true);
    const [typedRow] = await confirm(card(reading, 105, { amountTyped: true, chargeThisMonth: true, onOccupied: 'replace' }));
    expect([typedRow.saveFailed, db.bills.length, db.bills[0].amountTyped]).toEqual([undefined, 1, true]);
    // the same document read whole: a copy of the bill typed then
    expect(await windowConfirm('accepted', reading, STORED_TOTAL)).toBe('refused as a copy');
    const [acceptedRow] = await confirm(
      card(earlier, 90, { identityKey: billIdentityKey({ ...earlier, totalAmount: 90 }), chargeThisMonth: true, onOccupied: 'replace' })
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
  // R11 (review of AMOUNT-G-2): «charge later» is decided by the STORED bill alone. Over a bill stored
  // with a typed amount (the mark), never: every copy of it, read or typed, the same total or another
  // and the same share or another, is a plain copy in every door.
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
  it('R11: a read bill over one stored with a typed amount and ANOTHER total, not charged: a plain copy, never charged', async () => {
    db.items[I1] = typedItem(I1, readPower());
    await bell(I1, { typedAmount: '105,00', chargeThisMonth: false });
    db.items[I2] = keptItem(I2, readPower({ totalAmount: 110 }));
    const listedCopy = (await listed()).find((i) => i._id === I2);
    expect([listedCopy.copy, listedCopy.copyUncharged, listedCopy.copyOfTyped]).toEqual([true, undefined, true]);
    const answer = await bell(I2, { chargeThisMonth: true });
    expect([answer.body.copy, answer.body.totalAmount, answer.body.confirmedAs]).toEqual([true, 105, 'copy']);
    expect(monthBills(POWER).map((b) => [b.totalAmount, b.chargedAmount])).toEqual([[105, 0]]);
    expect(rows(POWER)).toEqual([null, null, null]);
    // the window's confirm: 409, the month's charge unchanged
    const [row] = await windowCopy(readPower({ textSource: undefined, ocrText: undefined, proposedTerm: undefined, totalAmount: 110 }));
    expect([row.saveFailed, row.status, !!row.copyOf]).toEqual([true, 409, true]);
    expect(rows(POWER)).toEqual([null, null, null]);
  });
  it('R11: a read bill over one stored with a typed amount, the SAME total, not charged: a plain copy, nothing charged', async () => {
    db.items[I1] = typedItem(I1, readPower());
    await bell(I1, { typedAmount: '110,00', chargeThisMonth: false });
    db.items[I2] = keptItem(I2, readPower({ totalAmount: 110 }));
    const listedCopy = (await listed()).find((i) => i._id === I2);
    expect([listedCopy.copy, listedCopy.copyUncharged, listedCopy.copyOfTyped]).toEqual([true, undefined, true]);
    const answer = await bell(I2, { chargeThisMonth: true });
    expect([answer.body.copy, answer.body.totalAmount, answer.body.confirmedAs]).toEqual([true, 110, 'copy']);
    expect(monthBills(POWER).map((b) => [b.totalAmount, b.chargedAmount])).toEqual([[110, 0]]);
    const [row] = await windowCopy(readPower({ textSource: undefined, ocrText: undefined, proposedTerm: undefined, totalAmount: 110 }));
    expect([row.saveFailed, row.status, !!row.copyOf]).toEqual([true, 409, true]);
    expect(rows(POWER)).toEqual([null, null, null]);
    expect(db.posts).toEqual([]);
  });
  it('R11: ΕΥΔΑΠ, the same payable, another share than the one stored with a typed amount: a plain copy, the month unchanged', async () => {
    db.items[I1] = typedItem(I1, readWater(), WATER);
    // typed: 275,87 with 190,00 of earlier debts, the tenants' share 85,87 (not charged)
    await bell(I1, { typedAmount: '275,87', typedPriorBalance: '190,00', chargeThisMonth: false }, WATER);
    // read whole: the same payable, its card saying the tenants pay 75,87
    db.items[I2] = keptItem(I2, readWater({ totalAmount: 275.87, chargeableAmount: 75.87 }), WATER);
    const listedCopy = (await listed()).find((i) => i._id === I2);
    expect([listedCopy.copy, listedCopy.copyUncharged, listedCopy.copyOfTyped]).toEqual([true, undefined, true]);
    const answer = await bell(I2, { chargeThisMonth: true }, WATER);
    expect([answer.body.copy, answer.body.confirmedAs]).toEqual([true, 'copy']);
    expect(monthBills(WATER).map((b) => [b.totalAmount, b.chargeableAmount, b.chargedAmount])).toEqual([[275.87, 85.87, 0]]);
    expect(rows(WATER)).toEqual([null, null, null]);
    expect(db.posts).toEqual([]);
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
