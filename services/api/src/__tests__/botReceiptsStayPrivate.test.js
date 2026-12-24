/* eslint-env node, jest */
/**
 * The bot's receipts (`botReceipts` on a tenant, written by rentmanager.ts
 * recordBotRentPayment together with the payment) are the bot's alone (EXEC-1a, B5):
 *  - the tenant routes that write a tenant from a request (POST /tenants, PATCH
 *    /tenants/:id: the request's fields are spread into the document / into `$set`)
 *    never take them from the request — not an empty array, not a value;
 *  - no response carries them: the tenant as the api serialises it
 *    (frontdata.toOccupantData: the tenants list, a tenant, the answers of the tenant
 *    writes), a month of the Rents list (frontdata.toRentData, which nests the tenant),
 *    and the tenant api's answer.
 * Mocked database (same harness as lifecycleUnsetGuards.test.js); invented data.
 */
import { jest } from '@jest/globals';

const TID = '64b0000000000000000000a1';
const REALM = { _id: '64b000000000000000000001' };
const RECEIPTS = [
  {
    dialogueId: 'dlg-ΙΔΙΩΤΙΚΟ',
    term: 2026120100,
    amountCents: 35000,
    type: 'transfer',
    date: '01/12/2026',
    at: new Date('2026-12-01T10:00:00Z'),
    beforeCents: -40000,
    afterCents: -5000,
    attribution: [{ category: 'rent', lineKey: 'preTax:0', amountCents: 35000 }]
  },
  // a dialogue the bot CLOSED without a payment (rentmanager.ts closeBotDialogue): as private
  { dialogueId: 'dlg-ΚΛΕΙΣΤΟ', closed: true, at: new Date('2026-12-02T10:00:00Z') }
];

let occupantManager;
let FD;
let tenantApi;
const m = {
  findOne: jest.fn(),
  findOneAndUpdate: jest.fn(),
  find: jest.fn(),
  create: jest.fn(),
  aggregate: jest.fn(),
  populated: null
};

beforeAll(async () => {
  class ServiceError extends Error {
    constructor(message, status) {
      super(message);
      this.statusCode = status;
    }
  }
  const OwnerStatement = await import('../../../common/src/utils/ownerstatement.ts');
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  const leanable = (val) => ({ lean: async () => val });
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Tenant: {
        findOne: (...a) => {
          const doc = m.findOne(...a);
          return { lean: async () => doc, populate: async () => m.populated };
        },
        findOneAndUpdate: (...a) => {
          const doc = m.findOneAndUpdate(...a);
          const p = Promise.resolve(doc);
          p.lean = async () => doc;
          return p;
        },
        find: (...a) => ({ ...leanable(m.find(...a)), populate: async () => [m.populated] }),
        create: async (doc) => {
          m.create(doc);
          return { ...doc, _id: TID };
        },
        exists: async () => true,
        aggregate: async (...a) => m.aggregate(...a),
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
  occupantManager = await import('../managers/occupantmanager.js');
  FD = await import('../managers/frontdata.js');
  tenantApi = await import('../../../tenantapi/src/controllers/tenants.ts');
});

const stored = () => ({
  _id: TID,
  realmId: REALM._id,
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  __v: 1,
  beginDate: new Date('2025-01-01T00:00:00Z'),
  endDate: new Date('2027-01-31T00:00:00Z'),
  properties: [],
  contacts: [{ contact: 'ΔΟΚΙΜΗ ΑΛΦΑ', email: 'dokimi@example.invalid', phone: '6900000000' }],
  rents: [
    {
      term: 2026120100,
      month: 12,
      year: 2026,
      total: { grandTotal: 400, payment: 350, balance: 0, preTaxAmount: 400, charges: 0, vat: 0 },
      payments: [{ amount: 350, date: '01/12/2026', type: 'transfer', reference: 'Telegram' }],
      discounts: [],
      debts: [],
      vats: []
    }
  ],
  botReceipts: RECEIPTS
});

const makeRes = () => {
  const res = { json: jest.fn(), status: jest.fn(), sendStatus: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
};
const carries = (v) => /botReceipts|dlg-ΙΔΙΩΤΙΚΟ|dlg-ΚΛΕΙΣΤΟ|"closed"/.test(JSON.stringify(v));

beforeEach(() => {
  jest.clearAllMocks();
  m.find.mockReturnValue([]);
  // the stored tenant a PATCH reads: no rent yet (a tenant with no apartment and paid
  // months is refused before the write), its receipts there
  m.findOne.mockReturnValue({ ...stored(), rents: [] });
  m.findOneAndUpdate.mockReturnValue({ ...stored(), __v: 2 });
  m.aggregate.mockReturnValue([stored()]);
});

describe('a tenant request never sets the receipts', () => {
  test.each([
    ['an empty array', []],
    ['other receipts', [{ dialogueId: 'dlg-ΞΕΝΟ', term: 2026120100, amountCents: 1 }]],
    ['a closed entry', [{ dialogueId: 'dlg-ΞΕΝΟ', closed: true, at: new Date('2026-12-02T10:00:00Z') }]],
    ['null', null]
  ])('PATCH /tenants/:id with %s: not in the update', async (_, value) => {
    const body = {
      _id: TID,
      __v: 1,
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      beginDate: '01/01/2025',
      endDate: '31/01/2027',
      properties: [],
      botReceipts: value
    };
    await occupantManager.update({ realm: REALM, params: { id: TID }, body }, makeRes());
    expect(m.findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [, update] = m.findOneAndUpdate.mock.calls[0];
    expect(carries(update)).toBe(false);
    expect(Object.keys(update)).not.toContain('$push');
  });

  // the review's shapes: a key that addresses a part of the receipts is a path of the `$set`
  const FORGED = {
    'botReceipts.0.dialogueId': 'dlg-ΞΕΝΟ',
    'botReceipts.0': { dialogueId: 'dlg-ΞΕΝΟ', term: 2026120100, amountCents: 1 },
    'botReceipts.1': { dialogueId: 'dlg-ΞΕΝΟ', term: 2026120100, amountCents: 1 },
    'botReceipts[0]': { dialogueId: 'dlg-ΞΕΝΟ' },
    'botReceipts[0].dialogueId': 'dlg-ΞΕΝΟ',
    BOTRECEIPTS: [{ dialogueId: 'dlg-ΞΕΝΟ' }],
    'BotReceipts.0.dialogueId': 'dlg-ΞΕΝΟ',
    botreceipts: []
  };
  test.each(Object.entries(FORGED))('PATCH /tenants/:id with the key %s: not in the update', async (key, value) => {
    const body = { _id: TID, __v: 1, name: 'ΔΟΚΙΜΗ ΑΛΦΑ', beginDate: '01/01/2025', endDate: '31/01/2027', properties: [], [key]: value };
    await occupantManager.update({ realm: REALM, params: { id: TID }, body }, makeRes());
    const [, update] = m.findOneAndUpdate.mock.calls[0];
    expect(Object.keys(update.$set).filter((k) => /botreceipts/i.test(k))).toEqual([]);
    expect(carries(update)).toBe(false);
  });
  test('PATCH /tenants/:id with a termination and every forged key at once: none in the update', async () => {
    const body = { _id: TID, __v: 1, name: 'ΔΟΚΙΜΗ ΑΛΦΑ', beginDate: '01/01/2025', endDate: '31/01/2027', terminationDate: '31/12/2026', properties: [], ...FORGED };
    await occupantManager.update({ realm: REALM, params: { id: TID }, body }, makeRes());
    const [, update] = m.findOneAndUpdate.mock.calls[0];
    expect(update.$set.terminationDate).toBeInstanceOf(Date);
    expect(carries(update)).toBe(false);
    expect(JSON.stringify(update)).not.toMatch(/ΞΕΝΟ/);
  });
  test('POST /tenants with every forged key: none in the created document', async () => {
    const body = { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', firstName: 'ΔΟΚΙΜΗ', lastName: 'ΒΗΤΑ', taxId: '999000018', beginDate: '01/01/2025', endDate: '31/01/2027', properties: [], ...FORGED };
    await occupantManager.add({ realm: REALM, body }, makeRes());
    expect(JSON.stringify(m.create.mock.calls[0][0])).not.toMatch(/botreceipts|ΞΕΝΟ/i);
  });

  test('POST /tenants with receipts: not in the created document', async () => {
    const body = {
      name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
      firstName: 'ΔΟΚΙΜΗ',
      lastName: 'ΒΗΤΑ',
      taxId: '999000018',
      beginDate: '01/01/2025',
      endDate: '31/01/2027',
      properties: [],
      botReceipts: RECEIPTS
    };
    await occupantManager.add({ realm: REALM, body }, makeRes());
    expect(m.create).toHaveBeenCalledTimes(1);
    expect(carries(m.create.mock.calls[0][0])).toBe(false);
  });
});

describe('no response carries the receipts', () => {
  test('the tenant as the api serialises it', () => {
    const out = FD.toOccupantData(stored());
    expect(out.name).toBe('ΔΟΚΙΜΗ ΑΛΦΑ');
    expect(carries(out)).toBe(false);
  });

  test('a month of the Rents list, which nests the tenant', () => {
    const t = stored();
    const out = FD.toRentData(t.rents[0], t, undefined, t.rents);
    expect(out.occupant.name).toBe('ΔΟΚΙΜΗ ΑΛΦΑ');
    expect(carries(out)).toBe(false);
  });

  test('the answer of PATCH /tenants/:id', async () => {
    const res = makeRes();
    await occupantManager.update(
      {
        realm: REALM,
        params: { id: TID },
        body: { _id: TID, __v: 1, name: 'ΔΟΚΙΜΗ ΑΛΦΑ', beginDate: '01/01/2025', endDate: '31/01/2027', properties: [] }
      },
      res
    );
    expect(res.json).toHaveBeenCalledTimes(1);
    expect(res.json.mock.calls[0][0].name).toBe('ΔΟΚΙΜΗ ΑΛΦΑ');
    expect(carries(res.json.mock.calls[0][0])).toBe(false);
  });

  test('the tenant api (one tenant and all of them)', async () => {
    m.populated = {
      ...stored(),
      realmId: { name: 'ΔΟΚΙΜΗ', addresses: [], contacts: [], currency: 'EUR', locale: 'el' },
      leaseId: { name: 'ΜΙΣΘΩΣΗ', timeRange: 'months' }
    };
    const one = makeRes();
    await tenantApi.getOneTenant({ user: { email: 'dokimi@example.invalid' }, params: { tenantId: TID } }, one);
    expect(one.json.mock.calls[0][0].results[0].tenant.name).toBe('ΔΟΚΙΜΗ ΑΛΦΑ');
    expect(carries(one.json.mock.calls[0][0])).toBe(false);
    const all = makeRes();
    await tenantApi.getAllTenants({ user: { email: 'dokimi@example.invalid' } }, all);
    expect(all.json.mock.calls[0][0].results).toHaveLength(1);
    expect(carries(all.json.mock.calls[0][0])).toBe(false);
  });
});
