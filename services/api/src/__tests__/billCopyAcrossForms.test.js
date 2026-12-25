/* eslint-env node, jest */
/**
 * BILLCOPY — the same bill sent as a PDF and as a photo is ONE bill (order BILLCOPY, 25/12/2026).
 *
 * The two readers give one document two payment codes: a ΕΥΔΑΠ PDF's text the 18-digit
 * document number, its photo the 41-digit payment string; a ΔΕΗ photo that loses its RF
 * none. The identity key ends with that code, so every comparison said «another bill» and
 * the card offered «Προσθήκη»: the tenants were charged twice. Each place that compares
 * identities now asks `sameBillDocument`: the upload window's parse probe, the confirm, the
 * bell's card and the bell's confirm (the bot's path). A genuine second bill of the month
 * (another total, or two codes of one kind that differ) is still a second bill.
 * Synthetic data only: the 9990000xx band, invented names, round amounts.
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

// ── ONE ΕΥΔΑΠ bill of 300 € (100 € of the period + 200 € arrears), as each reader reads it ──
const DOC_NUMBER = '202699900001000203';
// the 41-digit string: document number without its tail, cents, due date, registry
const PAYMENT_STRING = '2026999000010002' + '000030000' + '20261228' + '99900001';
const water = (extra = {}) => ({
  buildingId: BUILDING,
  expenseId: WATER,
  expenseName: 'TB-Νερό κοινόχρηστο',
  provider: 'eydap',
  billingId: SUPPLY_W,
  totalAmount: 300,
  chargeableAmount: 100,
  periodStart: '2026-09-02T00:00:00.000Z',
  periodEnd: '2026-11-30T00:00:00.000Z',
  issueDate: '2026-12-04T00:00:00.000Z',
  dueDate: '2026-12-28T00:00:00.000Z',
  term: DEC,
  chargeThisMonth: true,
  ...extra
});
const waterPdf = (x) => water({ paymentCode: DOC_NUMBER, ...x });
const waterPhoto = (x) => water({ paymentCode: PAYMENT_STRING, ...x });
// ANOTHER ΕΥΔΑΠ document of the same day and total: its number, and its 41-digit string
const DOC_B = '202699900001000304';
const PAYMENT_B = '2026999000010003' + '000030000' + '20261228' + '99900001';

// ── ONE ΔΕΗ bill of 120 €: the PDF reads its RF, the photo loses it ──
const RF = 'RF18999000000000000001';
const power = (extra = {}) => ({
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
  term: DEC,
  chargeThisMonth: true,
  ...extra
});
const powerPdf = (x) => power({ rfCode: RF, ...x });
const powerPhoto = (x) => power({ ...x });

/** As the upload window sends a card: its fields and the key its parse computed. */
const asSent = (bill, extra = {}) => ({ ...bill, identityKey: billIdentityKey(bill), ...extra });

async function confirm(...bills) {
  let out;
  await confirmBills(
    { realm: { _id: REALM, name: 'ΔΟΚΙΜΗ' }, body: { bills } },
    { json: (x) => (out = x) }
  );
  return out;
}

/** The month's figure of an expense and each unit's row, as the building holds them. */
const figure = (expenseId) =>
  db.buildings[BUILDING].units[0].monthlyCharges.find(
    (c) => Number(c.term) === DEC && c.expenseId === expenseId
  )?.inputAmount;
const rows = (expenseId) =>
  db.buildings[BUILDING].units.map(
    (u) =>
      u.monthlyCharges.find((c) => Number(c.term) === DEC && c.expenseId === expenseId)
        ?.amount ?? null
  );
const monthBills = (expenseId) =>
  db.bills.filter((b) => Number(b.term) === DEC && b.expenseId === expenseId);

const COPY = 'Ο λογαριασμός αυτός έχει ήδη καταχωρηθεί για τον Δεκέμβριο 2026.';

// the four orders: each form first, then the other
const PAIRS = [
  ['ΕΥΔΑΠ PDF, then its photo', waterPdf, waterPhoto, WATER, 100, [40, 35, 25]],
  ['ΕΥΔΑΠ photo, then its PDF', waterPhoto, waterPdf, WATER, 100, [40, 35, 25]],
  ['ΔΕΗ PDF, then its photo without the RF', powerPdf, powerPhoto, POWER, 120, [48, 42, 30]],
  ['ΔΕΗ photo without the RF, then its PDF', powerPhoto, powerPdf, POWER, 120, [48, 42, 30]]
];
// a genuine second bill of the month, for each form that came first
const GENUINE = [
  ['ΕΥΔΑΠ: another document number', waterPdf, () => water({ paymentCode: '202699900001000304' }), WATER],
  [
    'ΕΥΔΑΠ: another 41-digit string',
    waterPhoto,
    () => water({ paymentCode: '2026999000010003' + '000030000' + '20261228' + '99900001' }),
    WATER
  ],
  ['ΕΥΔΑΠ: another total', waterPdf, () => waterPhoto({ totalAmount: 400 }), WATER],
  ['ΔΕΗ: another RF', powerPdf, () => power({ rfCode: 'RF18999000000000000002' }), POWER],
  ['ΔΕΗ: another period', powerPdf, () => powerPhoto({ periodEnd: '2026-11-05T00:00:00.000Z' }), POWER],
  // R1: two ΕΥΔΑΠ documents of one day and total, each in the other form
  ['ΕΥΔΑΠ: A’s PDF there, B’s photo', waterPdf, () => waterPhoto({ paymentCode: PAYMENT_B }), WATER],
  ['ΕΥΔΑΠ: A’s photo there, B’s PDF', waterPhoto, () => waterPdf({ paymentCode: DOC_B }), WATER]
];

// The review's finding 1: A recorded WITHOUT charge, B (another document) added WITH charge,
// then B's photo: it is B's copy (charged), never A's — nothing more is charged.
async function aUnchargedThenBCharged() {
  const [a] = await confirm(asSent(waterPdf({ chargeThisMonth: false })));
  const [b] = await confirm(asSent(waterPdf({ paymentCode: DOC_B }), { onOccupied: 'add' }));
  expect(figure(WATER)).toBe(100);
  expect(db.posts).toHaveLength(1);
  return { a, b };
}
const photoOfB = () => waterPhoto({ paymentCode: PAYMENT_B });
const expectNothingMore = (a) => {
  expect(monthBills(WATER)).toHaveLength(2);
  expect(db.bills.find((x) => x._id === a._id).chargedAmount).toBe(0);
  expect(figure(WATER)).toBe(100);
  expect(rows(WATER)).toEqual([40, 35, 25]);
};
// Two stored bills that a reading matches and neither exactly (two RFs, the photo none):
// no copy, the landlord decides.
async function twoThatMatch() {
  await confirm(asSent(powerPdf()));
  await confirm(asSent(powerPdf({ rfCode: 'RF18999000000000000002' }), { onOccupied: 'add' }));
  expect(monthBills(POWER)).toHaveLength(2);
}

beforeEach(() => {
  db.bills = [];
  db.seq = 0;
  db.posts = [];
  db.items = {};
  db.buildings = { [BUILDING]: freshBuilding() };
});

// ─────────────────────────────────────────────────────────── the upload window's parse
describe('the parse probe — the card is told it is a copy', () => {
  const file = { originalname: 'TB.pdf', buffer: Buffer.from('x') };
  async function parse(bill) {
    parsed = {
      success: true,
      rawText: '',
      bill: {
        provider: bill.provider,
        billingId: bill.billingId,
        billingIdNormalized: String(bill.billingId).replace(/[\s\-.]/g, ''),
        totalAmount: bill.totalAmount,
        chargeableAmount: bill.chargeableAmount,
        periodStart: new Date(bill.periodStart),
        periodEnd: new Date(bill.periodEnd),
        issueDate: new Date(bill.issueDate),
        dueDate: new Date(bill.dueDate),
        rfCode: bill.rfCode,
        paymentCode: bill.paymentCode
      }
    };
    let out;
    await parseBills({ realm: { _id: REALM }, files: [file] }, { json: (x) => (out = x) });
    return out[0];
  }

  it.each(PAIRS)('%s: a copy', async (_, first, second) => {
    await confirm(asSent(first()));
    const r = await parse(second());
    expect(r.copy).toBe(true);
    // the key it returns is the one this reading computes (the stored key is unchanged)
    expect(r.identityKey).toBe(billIdentityKey(second()));
  });

  it.each(GENUINE)('%s: not a copy', async (_, first, second) => {
    await confirm(asSent(first()));
    const r = await parse(second());
    expect(r.copy).toBeUndefined();
    expect(r.existingAmounts).toHaveLength(1);
  });

  it('a copy of a bill stored WITHOUT charge: the card may still charge it', async () => {
    await confirm(asSent(waterPdf({ chargeThisMonth: false })));
    const r = await parse(waterPhoto());
    expect(r).toMatchObject({ copy: true, copyUncharged: true });
  });

  it('A uncharged, B charged, B’s photo: the copy of B, which is charged — not A’s', async () => {
    await aUnchargedThenBCharged();
    const r = await parse(photoOfB());
    expect(r.copy).toBe(true);
    expect(r.copyUncharged).toBeUndefined();
  });

  it('two stored bills match and neither exactly: not a copy, both amounts shown', async () => {
    await twoThatMatch();
    const r = await parse(powerPhoto());
    expect(r.copy).toBeUndefined();
    expect(r.existingAmounts).toEqual([120, 120]);
  });
});

// ───────────────────────────────────────────────────────────────────── the confirm
describe('the confirm — nothing more is charged', () => {
  it.each(PAIRS)(
    '%s: refused as the copy, the month and each row unchanged',
    async (_, first, second, expense, monthFigure, unitRows) => {
      const [saved] = await confirm(asSent(first()));
      expect(figure(expense)).toBe(monthFigure);
      expect(rows(expense)).toEqual(unitRows);
      // as the window sends it, and with no key at all (a request built by hand)
      for (const again of [asSent(second(), { onOccupied: 'add' }), { ...second(), onOccupied: 'add' }]) {
        const [r] = await confirm(again);
        expect(r).toMatchObject({ saveFailed: true, status: 409, error: COPY, copyOf: saved._id });
      }
      expect(monthBills(expense)).toHaveLength(1);
      expect(db.posts).toHaveLength(1);
      expect(figure(expense)).toBe(monthFigure);
      expect(rows(expense)).toEqual(unitRows);
    }
  );

  it.each(GENUINE)('%s: still a second bill on «Προσθήκη»', async (_, first, second, expense) => {
    await confirm(asSent(first()));
    const [r] = await confirm(asSent(second(), { onOccupied: 'add' }));
    expect(r.saveFailed).toBeUndefined();
    expect(monthBills(expense)).toHaveLength(2);
  });

  it('the PDF and its photo in ONE upload: the first stored and charged once, the second the copy', async () => {
    const [first, second] = await confirm(
      asSent(waterPdf()),
      asSent(waterPhoto(), { onOccupied: 'add' })
    );
    expect(first.saveFailed).toBeUndefined();
    expect(second).toMatchObject({ saveFailed: true, status: 409, error: COPY, copyOf: first._id });
    expect(monthBills(WATER)).toHaveLength(1);
    expect(db.posts).toHaveLength(1);
    expect(figure(WATER)).toBe(100);
    expect(rows(WATER)).toEqual([40, 35, 25]);
  });

  it('the PDF stored WITHOUT charge, its photo with the switch on: the stored bill charged once', async () => {
    await confirm(asSent(waterPdf({ chargeThisMonth: false })));
    expect(db.posts).toHaveLength(0);
    const [r] = await confirm(asSent(waterPhoto()));
    expect(r).toMatchObject({ chargedStored: true, charged: true, totalAmount: 300 });
    expect(monthBills(WATER)).toHaveLength(1);
    expect(figure(WATER)).toBe(100);
    // and once only: a third reading is the copy
    const [again] = await confirm(asSent(waterPhoto()));
    expect(again).toMatchObject({ saveFailed: true, error: COPY });
    expect(db.posts).toHaveLength(1);
    expect(rows(WATER)).toEqual([40, 35, 25]);
  });

  it('a bill stored by the code live before this change (its key ends with a code): a copy', async () => {
    db.bills.push({
      _id: 'live-1',
      realmId: REALM,
      buildingId: BUILDING,
      expenseId: WATER,
      provider: 'eydap',
      billingId: SUPPLY_W,
      totalAmount: 300,
      chargeableAmount: 100,
      periodStart: new Date('2026-09-02T00:00:00Z'),
      periodEnd: new Date('2026-11-30T00:00:00Z'),
      issueDate: new Date('2026-12-04T00:00:00Z'),
      term: DEC,
      paymentCode: DOC_NUMBER,
      identityKey: `${SUPPLY_W}|2026-12-04|2026-09-02|2026-11-30|30000|${DOC_NUMBER}`,
      chargedAmount: 100,
      status: 'pending',
      receipts: []
    });
    const [r] = await confirm(asSent(waterPhoto(), { onOccupied: 'add' }));
    expect(r).toMatchObject({ saveFailed: true, status: 409, error: COPY, copyOf: 'live-1' });
    expect(db.posts).toHaveLength(0);
  });

  it('A uncharged, B charged, B’s photo with the switch on: refused as B’s copy, A not charged', async () => {
    const { a, b } = await aUnchargedThenBCharged();
    for (const again of [asSent(photoOfB()), asSent(photoOfB(), { onOccupied: 'add' })]) {
      const [r] = await confirm(again);
      expect(r).toMatchObject({ saveFailed: true, status: 409, error: COPY, copyOf: b._id });
    }
    expect(db.posts).toHaveLength(1);
    expectNothingMore(a);
  });

  it('two stored bills match and neither exactly: another bill — «Προσθήκη» adds it', async () => {
    await twoThatMatch();
    const [none] = await confirm(asSent(powerPhoto()));
    expect(none).toMatchObject({ saveFailed: true, status: 409, existingAmounts: [120, 120] });
    expect(none.copyOf).toBeUndefined();
    const [added] = await confirm(asSent(powerPhoto(), { onOccupied: 'add' }));
    expect(added.saveFailed).toBeUndefined();
    expect(monthBills(POWER)).toHaveLength(3);
  });
});

// ──────────────────────────────────────────────── the bell: its card and its confirm
describe('the bell — the bot’s path', () => {
  const item = (bill) => ({
    _id: I1,
    realmId: REALM,
    kind: 'bill',
    status: 'pending',
    parsed: { ...bill, proposedTerm: DEC },
    suggestedMatch: { buildingId: BUILDING, expenseId: bill.expenseId }
  });
  async function list() {
    let out;
    await inboxManager.list({ realm: { _id: REALM } }, { json: (x) => (out = x) });
    return out[0];
  }
  async function bellConfirm(bill, body = {}) {
    const answer = {};
    await inboxManager.confirm(
      {
        realm: { _id: REALM, name: 'ΔΟΚΙΜΗ' },
        params: { id: I1 },
        body: { buildingId: BUILDING, expenseId: bill.expenseId, chargeThisMonth: true, ...body }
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

  it.each(PAIRS)('%s: the card is the copy card', async (_, first, second) => {
    await confirm(asSent(first()));
    db.items[I1] = item(second());
    const it = await list();
    expect(it.copy).toBe(true);
    expect(it.copyUncharged).toBeUndefined();
  });

  it('the copy of a bill stored WITHOUT charge: the card may still charge it', async () => {
    await confirm(asSent(powerPdf({ chargeThisMonth: false })));
    db.items[I1] = item(powerPhoto());
    expect(await list()).toMatchObject({ copy: true, copyUncharged: true });
  });

  it.each(GENUINE)('%s: the card is not a copy', async (_, first, second) => {
    await confirm(asSent(first()));
    db.items[I1] = item(second());
    const it = await list();
    expect(it.copy).toBeUndefined();
    expect(it.existingAmounts).toHaveLength(1);
  });

  it.each(PAIRS)(
    '%s: «Καταχώρηση» closes the item on the stored bill, nothing more charged',
    async (_, first, second, expense, monthFigure, unitRows) => {
      const [saved] = await confirm(asSent(first()));
      db.items[I1] = item(second());
      const answer = await bellConfirm(second(), { onOccupied: 'add' });
      expect(answer.body).toMatchObject({ _id: saved._id, copy: true });
      expect(db.items[I1].status).toBe('confirmed');
      expect(monthBills(expense)).toHaveLength(1);
      expect(db.posts).toHaveLength(1);
      expect(figure(expense)).toBe(monthFigure);
      expect(rows(expense)).toEqual(unitRows);
    }
  );

  it.each(GENUINE)('%s: «Προσθήκη» from the card adds it', async (_, first, second, expense) => {
    await confirm(asSent(first()));
    db.items[I1] = item(second());
    const answer = await bellConfirm(second(), { onOccupied: 'add' });
    expect(answer.status).toBeUndefined();
    expect(monthBills(expense)).toHaveLength(2);
  });

  it('A uncharged, B charged, B’s photo: the copy card of B (charged), closed on B, A untouched', async () => {
    const { a, b } = await aUnchargedThenBCharged();
    db.items[I1] = item(photoOfB());
    const it = await list();
    expect(it.copy).toBe(true);
    expect(it.copyUncharged).toBeUndefined();
    const answer = await bellConfirm(photoOfB());
    expect(answer.body).toMatchObject({ _id: b._id, copy: true });
    expect(db.items[I1].status).toBe('confirmed');
    expect(db.posts).toHaveLength(1);
    expectNothingMore(a);
  });

  it('two stored bills match and neither exactly: not a copy card; with no choice the 409', async () => {
    await twoThatMatch();
    db.items[I1] = item(powerPhoto());
    const it = await list();
    expect(it.copy).toBeUndefined();
    expect(it.existingAmounts).toEqual([120, 120]);
    const answer = await bellConfirm(powerPhoto());
    expect(answer.status).toBe(409);
    expect(db.items[I1].status).toBe('pending');
  });
});
