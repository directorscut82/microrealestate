/* eslint-env node, jest */
/**
 * The ledger's door for the bot (EXEC-1a): PREVIEW and RECORD of one rent payment.
 *
 * `_updateByTerm`, the one writer of rent payments, is split into COMPUTE and COMMIT; the
 * payment window and the express payment run them with the e-mail status read between
 * them exactly as before. `previewBotRentPayment` answers a QUOTE (or a refusal with a
 * Greek text) and never writes; `recordBotRentPayment` looks for the dialogue's receipt
 * first, computes again, compares every part of the quote, and writes the payment and
 * the receipt in ONE conditional update.
 *
 * Runs the REAL rentmanager → Contract.payTerm → rent engine against a stand-in for the
 * database that answers reads with copies and applies a conditional update the way
 * mongo does for the conditions these writes use (version, archived, termination date,
 * «no receipt of this dialogue»). Fixtures are invented.
 */
import { jest } from '@jest/globals';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

let rentManager;
let Contract;
let orgNow;
let TenantModel;

const REALM_ID = '64b000000000000000000001';
const TID = '64b0000000000000000000a1';
const OTHER = '64b0000000000000000000b2';

// a copy that keeps every kind, as the store does (NaN, Infinity, dates)
const copy = (v) => (v === undefined ? v : structuredClone(v));

// ── the stand-in database ──────────────────────────────────────────────────────────
let TENANTS; // id → stored document
let events; // what was read / written, in order
let writes; // { filter, update }
let beforeWrite; // a hook: runs just before a conditional update is applied
let readHook; // a hook: runs on every Tenant.findOne of one tenant
let receiptHook; // a hook: runs on every look-up of a dialogue's receipt
// an invented key, as the api's CIPHER_KEY
const INVENTED = 'ΔΟΚΙΜΗ ΑΛΦΑ';
let emailCalls;
let BUILDINGS; // what Building.find answers

function matches(doc, filter) {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '_id' || key === 'realmId') {
      if (String(doc[key]) !== String(cond)) return false;
    } else if (key === '__v') {
      if ((doc.__v ?? null) !== (cond ?? null)) return false;
    } else if (key === 'archived') {
      if (cond && cond.$ne === true ? doc.archived === true : doc.archived !== cond)
        return false;
    } else if (key === 'terminationDate') {
      const stored = doc.terminationDate ? new Date(doc.terminationDate).getTime() : null;
      const wanted = cond ? new Date(cond).getTime() : null;
      if (stored !== wanted) return false;
    } else if (key === 'botReceipts.dialogueId') {
      if ((doc.botReceipts || []).some((r) => r.dialogueId === cond.$ne)) return false;
    } else {
      throw new Error(`the stand-in does not know the condition ${key}`);
    }
  }
  return true;
}

beforeAll(async () => {
  const real = await import('@microrealestate/common');
  TenantModel = real.Collections.Tenant;
  jest.unstable_mockModule('axios', () => ({
    default: {
      get: async (url) => {
        events.push('email');
        emailCalls.push(url);
        return { data: [] };
      }
    }
  }));
  jest.unstable_mockModule('@microrealestate/common', () => ({
    ...real,
    Collections: {
      ...(real.Collections || {}),
      Realm: {
        findOne: (q) => ({
          lean: async () =>
            String(q._id) === REALM_ID ? { _id: REALM_ID, name: 'ΔΟΚΙΜΗ' } : null
        })
      },
      Tenant: {
        findOne: (q) => ({
          lean: async () => {
            if (q['botReceipts.dialogueId'] !== undefined) {
              events.push('receipt');
              const holder = Object.values(TENANTS).find(
                (t) =>
                  String(t.realmId) === String(q.realmId) &&
                  (t.botReceipts || []).some((r) => r.dialogueId === q['botReceipts.dialogueId'])
              );
              // what the look-up read; a hook runs AFTER it, as a write landing just after
              const answer = holder ? copy(holder) : null;
              if (receiptHook) await receiptHook();
              return answer;
            }
            events.push('read');
            if (readHook) readHook();
            const doc = TENANTS[String(q._id)];
            return doc && String(doc.realmId) === String(q.realmId) ? copy(doc) : null;
          }
        }),
        find: (q) => ({
          lean: async () => {
            events.push('find');
            return Object.values(TENANTS)
              .filter((t) => String(t.realmId) === String(q.realmId))
              .filter((t) => !q._id || q._id.$in?.map(String).includes(String(t._id)) ||
                (q._id.$ne !== undefined && String(t._id) !== String(q._id.$ne)))
              .map(copy);
          }
        }),
        findOneAndUpdate: (filter, update) => ({
          lean: async () => {
            events.push('write');
            writes.push({ filter: copy(filter), update: copy(update) });
            if (beforeWrite) beforeWrite();
            const doc = TENANTS[String(filter._id)];
            if (!doc || !matches(doc, filter)) return null;
            const next = copy(doc);
            // `$set` / `$push` of whole fields and of dotted paths, as mongo applies them
            const at = (path) => {
              const keys = path.split('.');
              let o = next;
              for (const k of keys.slice(0, -1)) {
                if (o[k] === undefined) o[k] = {};
                o = o[k];
              }
              return [o, keys[keys.length - 1]];
            };
            for (const [path, value] of Object.entries(update.$set || {})) {
              const [o, k] = at(path);
              o[k] = copy(value);
            }
            for (const [path, value] of Object.entries(update.$push || {})) {
              if (path === 'botReceipts') continue;
              const [o, k] = at(path);
              o[k] = [...(o[k] || []), copy(value)];
            }
            if (update.$inc?.__v) next.__v = (next.__v || 0) + update.$inc.__v;
            if (update.$push?.botReceipts) {
              const id = update.$push.botReceipts.dialogueId;
              // the unique index over (organisation, botReceipts.dialogueId)
              const taken = Object.values(TENANTS).some(
                (t) =>
                  String(t._id) !== String(next._id) &&
                  String(t.realmId) === String(next.realmId) &&
                  (t.botReceipts || []).some((r) => r.dialogueId === id)
              );
              if (taken) throw Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
              next.botReceipts = [...(next.botReceipts || []), copy(update.$push.botReceipts)];
            }
            TENANTS[String(filter._id)] = next;
            return copy(next);
          }
        })
      },
      Building: {
        find: () => ({
          lean: async () => {
            events.push('buildings');
            return copy(BUILDINGS);
          }
        })
      }
    },
    Service: {
      getInstance: () => ({
        envConfig: { getValues: () => ({ EMAILER_URL: 'http://emailer', CIPHER_KEY: INVENTED }) }
      })
    }
  }));
  rentManager = await import('../managers/rentmanager.js');
  Contract = await import('../managers/contract.js');
  ({ orgNow } = await import('../utils/orgclock.js'));
});

let m0, termOf, CURRENT, PREVIOUS, NEXT, TODAY;
beforeEach(() => {
  m0 = orgNow().startOf('month');
  termOf = (mo) => Number(`${mo.format('YYYYMM')}0100`);
  CURRENT = termOf(m0);
  PREVIOUS = termOf(m0.clone().subtract(1, 'months'));
  NEXT = termOf(m0.clone().add(1, 'months'));
  TODAY = orgNow().format('DD/MM/YYYY');
  events = [];
  writes = [];
  emailCalls = [];
  beforeWrite = null;
  readHook = null;
  receiptHook = null;
  BUILDINGS = [];
  TENANTS = {};
});

// A tenant at 400 a month, months -1, 0 and +1. `current` overrides the stored row of
// this month (payments and total); everything is invented.
function row(offset, extra = {}) {
  const mo = m0.clone().add(offset, 'months');
  return {
    term: termOf(mo),
    month: Number(mo.format('MM')),
    year: Number(mo.format('YYYY')),
    preTaxAmounts: [{ description: 'Ενοίκιο', amount: 400 }],
    charges: [],
    buildingCharges: [],
    discounts: [],
    debts: [],
    vats: [],
    payments: [],
    description: '',
    total: { preTaxAmount: 400, charges: 0, vat: 0, discount: 0, debts: 0, balance: 0, grandTotal: 400, payment: 0 },
    ...extra
  };
}
// A tenant at 400 a month from last month for a year; its ledger is the engine's own
// (Contract.create), the months before `paidThrough` paid in full.
function tenant(over = {}) {
  const { paidThrough = CURRENT, ...rest } = over;
  const beginDate = m0.clone().subtract(1, 'months').toDate();
  const endDate = m0.clone().add(12, 'months').endOf('month').toDate();
  const t = {
    _id: TID,
    __v: 3,
    realmId: REALM_ID,
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    frequency: 'months',
    beginDate,
    endDate,
    discount: 0,
    properties: [
      { propertyId: 'p1', rent: 400, expenses: [], entryDate: beginDate, exitDate: endDate, property: { name: 'ΟΔΟΣ ΑΛΦΑ 1' } }
    ],
    ...rest
  };
  if (!rest.rents) {
    t.rents = copy(
      Contract.create({
        begin: t.beginDate,
        end: t.endDate,
        frequency: 'months',
        properties: t.properties,
        buildings: copy(BUILDINGS),
        vatRate: t.vatRatio,
        discount: t.discount || 0,
        rents: [],
        autoPayThroughTerm: paidThrough
      }).rents
    );
  }
  return t;
}
// The payment window's save of a month of the stored tenant (the real writer).
async function save(payments, { term = CURRENT, ...rest } = {}) {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  await rentManager.updateByTerm(
    {
      realm: { _id: REALM_ID },
      headers: {},
      params: { id: TID, term: String(term) },
      body: { _id: TID, __v: TENANTS[TID].__v, payments, ...rest }
    },
    res
  );
  events = [];
  writes = [];
  emailCalls = [];
}
const put = (t) => {
  TENANTS[String(t._id)] = copy(t);
  return t;
};
const storedMonth = (term = CURRENT) => TENANTS[TID].rents.find((r) => r.term === term);
const preview = (over = {}) =>
  rentManager.previewBotRentPayment(REALM_ID, {
    tenantId: TID,
    term: CURRENT,
    amountCents: 35000,
    type: 'transfer',
    ...over
  });
const record = (quote, dialogueId = 'dlg-1') =>
  rentManager.recordBotRentPayment(REALM_ID, { dialogueId, quote });

// ── A. the split: no change for the payment window and the express payment ─────────
describe('A — the window and express run COMPUTE, the e-mail read, COMMIT, in that order', () => {
  const response = () => {
    const res = { json: jest.fn(), status: jest.fn() };
    res.status.mockReturnValue(res);
    return res;
  };

  test('the window: reads, then the e-mail status, then the one conditional write', async () => {
    put(tenant());
    const res = response();
    await rentManager.updateByTerm(
      {
        realm: { _id: REALM_ID },
        headers: { authorization: 'Bearer x' },
        params: { id: TID, term: String(CURRENT) },
        body: { _id: TID, __v: 3, payments: [{ amount: 100, date: TODAY, type: 'cash', reference: '' }] }
      },
      res
    );
    expect(events).toEqual(['read', 'buildings', 'email', 'write']);
    expect(emailCalls).toEqual([`http://emailer/status/${CURRENT}`]);
    expect(writes).toHaveLength(1);
    expect(writes[0].filter).toEqual({ _id: TID, realmId: REALM_ID, __v: 3 });
    expect(Object.keys(writes[0].update).sort()).toEqual(['$inc', '$set']);
    expect(writes[0].update.$inc).toEqual({ __v: 1 });
    expect(Object.keys(writes[0].update.$set)).toEqual(['rents']);
    const answer = res.json.mock.calls[0][0];
    expect(answer.payment).toBe(100);
    expect(answer.newBalance).toBe(-300);
    expect(answer._tenantVersion).toBe(4);
    expect(answer.occupant.botReceipts).toBeUndefined();
    expect(TENANTS[TID].botReceipts).toBeUndefined();
  });

  test('the window: a write that matches nothing is the same 409 as before', async () => {
    put(tenant());
    beforeWrite = () => {
      TENANTS[TID].__v = 9;
    };
    await expect(
      rentManager.updateByTerm(
        {
          realm: { _id: REALM_ID },
          headers: {},
          params: { id: TID, term: String(CURRENT) },
          body: { _id: TID, payments: [{ amount: 100, date: TODAY, type: 'cash', reference: '' }] }
        },
        response()
      )
    ).rejects.toMatchObject({
      statusCode: 409,
      message: 'Payment conflict: another update was made simultaneously. Please retry.'
    });
  });

  const windowSave = (body) =>
    rentManager.updateByTerm(
      {
        realm: { _id: REALM_ID },
        headers: {},
        params: { id: TID, term: String(CURRENT) },
        body: { _id: TID, payments: [{ amount: 100, date: TODAY, type: 'cash', reference: '' }], ...body }
      },
      response()
    );
  const STALE =
    'This tenant was modified since you loaded the page (a payment may have been recorded elsewhere). Reload and try again.';

  test('ORDER: a stale version is refused before the pricing, the e-mail read and the write', async () => {
    put(tenant());
    await expect(windowSave({ __v: 2 })).rejects.toMatchObject({ statusCode: 409, message: STALE });
    expect(events).toEqual(['read']);
    expect(emailCalls).toHaveLength(0);
  });

  test('ORDER: a refusal of the pricing comes before the e-mail read and the write', async () => {
    put(tenant({ beginDate: m0.clone().add(1, 'months').toDate() }));
    await expect(windowSave({ __v: 3 })).rejects.toMatchObject({ statusCode: 422 });
    expect(events).toEqual(['read', 'buildings']);
    expect(emailCalls).toHaveLength(0);
  });

  test('a tenant with an empty entry among its rents and a stale version: the 409, as before', async () => {
    const t = tenant();
    t.rents = [null, ...t.rents];
    put(t);
    await expect(windowSave({ __v: 2 })).rejects.toMatchObject({ statusCode: 409, message: STALE });
    expect(writes).toHaveLength(0);
  });

  test('express: reads, the e-mail status, the write — with its snapshot version', async () => {
    put(tenant());
    const res = response();
    await rentManager.bulkExpressPayment(
      {
        realm: { _id: REALM_ID },
        headers: {},
        body: { items: [{ tenantId: TID, term: String(CURRENT), monthly: true }] }
      },
      res
    );
    expect(events).toEqual(['find', 'read', 'buildings', 'email', 'write']);
    expect(writes[0].filter).toEqual({ _id: TID, realmId: REALM_ID, __v: 3 });
    expect(res.json.mock.calls[0][0].results[0]).toMatchObject({ amount: 400, skipped: false });
    expect(storedMonth().payments.map((p) => p.amount)).toEqual([400]);
  });
});

// ── B1. the quote ─────────────────────────────────────────────────────────────────
describe('B1 — PREVIEW answers the quote and never writes', () => {
  test('every field of the quote', async () => {
    put(
      tenant({
        botReceipts: [
          { dialogueId: 'old', term: CURRENT, amountCents: 1000, type: 'cash', date: TODAY, at: new Date(Date.now() - 2 * 3600e3), beforeCents: 0, afterCents: 0, attribution: [] },
          { dialogueId: 'older', term: CURRENT, amountCents: 2000, type: 'cash', date: TODAY, at: new Date(Date.now() - 25 * 3600e3), beforeCents: 0, afterCents: 0, attribution: [] },
          { dialogueId: 'other-month', term: PREVIOUS, amountCents: 3000, type: 'cash', date: TODAY, at: new Date(), beforeCents: 0, afterCents: 0, attribution: [] },
          { dialogueId: 'future', term: CURRENT, amountCents: 4000, type: 'cash', date: TODAY, at: new Date(Date.now() + 3600e3), beforeCents: 0, afterCents: 0, attribution: [] }
        ]
      })
    );
    const before = copy(TENANTS[TID]);
    const answer = await preview();
    expect(answer).toEqual({
      quote: {
        tenantId: TID,
        label: 'ΔΟΚΙΜΗ ΑΛΦΑ · ΟΔΟΣ ΑΛΦΑ 1',
        term: CURRENT,
        amountCents: 35000,
        type: 'transfer',
        date: TODAY,
        version: 3,
        beforeCents: -40000,
        afterCents: -5000,
        attribution: [{ category: 'rent', lineKey: 'preTax:0', amountCents: 35000 }],
        archived: false,
        terminationDate: null,
        monthly: true,
        recentReceipts: [
          { amountCents: 1000, at: new Date(before.botReceipts[0].at).toISOString() }
        ],
        seal: expect.stringMatching(/^[0-9a-f]{64}$/)
      }
    });
    expect(answer.quote.seal).toBe(rentManager._botSealOf(REALM_ID, answer.quote));
    expect(writes).toHaveLength(0);
    expect(emailCalls).toHaveLength(0);
    expect(TENANTS[TID]).toEqual(before);
  });

  test('more than owed: the after is a credit; a termination date is quoted', async () => {
    put(tenant({ terminationDate: m0.clone().add(2, 'months').endOf('month').startOf('day').toDate() }));
    const { quote } = await preview({ amountCents: 50000, type: 'cash' });
    expect(quote.beforeCents).toBe(-40000);
    expect(quote.afterCents).toBe(10000);
    expect(quote.type).toBe('cash');
    expect(quote.terminationDate).toBe(new Date(TENANTS[TID].terminationDate).toISOString());
  });

  test('a month carrying arrears: the money goes to the older debt first', async () => {
    put(tenant({ paidThrough: PREVIOUS })); // last month: nothing paid
    const { quote } = await preview({ amountCents: 50000 });
    expect(quote.beforeCents).toBe(-80000);
    expect(quote.afterCents).toBe(-30000);
    expect(quote.attribution).toEqual([
      { category: 'previousBalance', lineKey: 'previousBalance', amountCents: 40000 },
      { category: 'rent', lineKey: 'preTax:0', amountCents: 10000 }
    ]);
  });
});

// ── B2. the refusals ──────────────────────────────────────────────────────────────
describe('B2 — every refusal, its code and its Greek text, in order', () => {
  const refusedWith = async (code, over, setup) => {
    put(setup ? setup(tenant()) : tenant());
    const answer = await preview(over);
    expect(answer.refused?.code).toBe(code);
    expect(answer.refused.text).toMatch(/[Α-Ωα-ωά-ώ]/);
    expect(answer.refused.text).not.toMatch(/[A-Za-z]{4,}/);
    expect(writes).toHaveLength(0);
    return answer.refused.text;
  };

  test('notStarted: a month after the organisation\'s current one', async () => {
    const text = await refusedWith('notStarted', { term: NEXT });
    expect(text).toMatch(/^Ο .+ δεν έχει αρχίσει ακόμη, γι' αυτό δεν δέχεται καταβολή\.$/);
  });
  test('noMonth: no row of the term (before the lease, after its end or termination)', async () => {
    const text = await refusedWith('noMonth', {}, (t) => ({ ...t, rents: [t.rents[0]] }));
    expect(text).toMatch(/^Ο ενοικιαστής δεν έχει ενοίκιο για τον .+ \d{4}\.$/);
    await refusedWith('noMonth', { tenantId: OTHER });
    await refusedWith('noMonth', { term: 'abc' });
  });
  test('notMonthly', async () => {
    await refusedWith('notMonthly', {}, (t) => ({ ...t, frequency: 'weeks' }));
  });
  test('archived; a terminated tenant WITH a row is taken', async () => {
    await refusedWith('archived', {}, (t) => ({ ...t, archived: true }));
    put(tenant({ terminationDate: m0.clone().endOf('month').startOf('day').toDate() }));
    expect((await preview()).quote).toBeDefined();
  });
  test('amount: whole cents, ≥ 1, ≤ the writer\'s cap', async () => {
    for (const amountCents of [0, -100, 10.5, '100', NaN, 1000000001]) {
      await refusedWith('amount', { amountCents });
    }
    put(tenant());
    expect((await preview({ amountCents: 1 })).quote).toBeDefined();
    expect((await preview({ amountCents: 1000000000 })).quote).toBeDefined();
  });
  test('type: cash, transfer or cheque only', async () => {
    for (const type of ['levy', '', 'BITCOIN', undefined]) await refusedWith('type', { type });
    for (const type of ['cash', 'transfer', 'cheque']) {
      put(tenant());
      expect((await preview({ type })).quote.type).toBe(type);
    }
  });
  test('full: the month holds 20 payments; 19 takes one more', async () => {
    const pay = (i) => ({ amount: 10, date: TODAY, type: 'cash', reference: `R${i}` });
    put(tenant());
    await save(Array.from({ length: 20 }, (_, i) => pay(i)));
    const before = copy(TENANTS[TID]);
    expect((await preview({ amountCents: 1000 })).refused.code).toBe('full');
    expect(TENANTS[TID]).toEqual(before);
    put(tenant());
    await save(Array.from({ length: 19 }, (_, i) => pay(i)));
    const { quote } = await preview({ amountCents: 1000 });
    expect(quote.beforeCents).toBe(-21000);
    expect(quote.afterCents).toBe(-20000);
  });
  test('sameLabel: another tenant record with the same name and properties', async () => {
    put({ ...tenant(), _id: OTHER, rents: [] });
    await refusedWith('sameLabel');
    TENANTS[OTHER].properties = [{ propertyId: 'p2', property: { name: 'ΟΔΟΣ ΒΗΤΑ 2' } }];
    expect((await preview()).quote).toBeDefined();
  });
  test('notAppendable: the save would drop a month-level discount, an extra charge and a note', async () => {
    const text = await refusedWith('notAppendable', {}, (t) => {
      t.rents[1] = row(0, {
        discounts: [{ origin: 'settlement', description: 'ΕΚΠΤΩΣΗ', amount: 55 }],
        debts: [{ origin: 'settlement', description: 'ΕΠΙΠΛΕΟΝ', amount: 12 }],
        description: 'ΣΗΜΕΙΩΣΗ ΜΗΝΑ',
        total: { ...row(0).total, discount: 55, debts: 12, grandTotal: 357 }
      });
      return t;
    });
    expect(text).toMatch(/Καταχωρήστε την καταβολή στην εφαρμογή\.$/);
  });
  test('ledger: a refusal of the computation in English becomes Greek; a Greek one is kept', async () => {
    // a stored discount above the month's total: the writer's own 422, in English
    await refusedWith('ledger', {}, (t) => {
      t.rents[1] = row(0, { payments: [{ amount: 10, date: TODAY, type: 'cash', reference: '', promo: 1000 }] });
      return t;
    });
    // a row outside the lease: the writer's Greek refusal
    const text = await refusedWith('ledger', {}, (t) => ({ ...t, beginDate: m0.clone().add(1, 'months').toDate() }));
    expect(text).toMatch(/είναι εκτός της διάρκειας της μίσθωσης/);
  });
  test('ORDER: notStarted before noMonth, notMonthly before archived, amount before type, type before full', async () => {
    put({ ...tenant(), rents: [] });
    expect((await preview({ term: NEXT })).refused.code).toBe('notStarted');
    put(tenant({ frequency: 'weeks', archived: true }));
    expect((await preview({ amountCents: 0, type: 'x' })).refused.code).toBe('notMonthly');
    put(tenant({ archived: true }));
    expect((await preview({ amountCents: 0, type: 'x' })).refused.code).toBe('archived');
    put(tenant());
    expect((await preview({ amountCents: 0, type: 'x' })).refused.code).toBe('amount');
  });
  test('a tenant saved between PREVIEW\'s read and COMPUTE\'s: read again, then quoted', async () => {
    put(tenant());
    let reads = 0;
    readHook = () => {
      reads++;
      if (reads === 2) TENANTS[TID].__v = 4;
    };
    const { quote } = await preview();
    expect(quote.version).toBe(4);
  });
  test('a tenant saved at every read: refused ledger, with a Greek text', async () => {
    put(tenant());
    readHook = () => {
      TENANTS[TID].__v += 1;
    };
    const { refused } = await preview();
    expect(refused.code).toBe('ledger');
    expect(refused.text).toMatch(/άλλαξε την ίδια στιγμή/);
  });
});

// ── B3. nothing already on the month changes ──────────────────────────────────────
describe('B3 / Y1 — the write may change A1 to A4 only; everything else is compared', () => {
  const T = 2026010100;
  const P = 2025120100;
  const L = 2026020100;
  const added = { amount: 50, date: '02/01/2026', type: 'transfer' };
  const month = (term, extra = {}) => ({
    term,
    preTaxAmounts: [{ description: 'Ενοίκιο', amount: 400 }],
    charges: [],
    buildingCharges: [{ description: 'ΚΑΘΑΡΙΟΤΗΤΑ', amount: 60, type: 'cleaning', propertyId: 'p1', expenseId: 'e1' }],
    discounts: [{ origin: 'contract', description: 'Discount', amount: 1 }],
    debts: [],
    vats: [{ origin: 'contract', description: 'Ενοίκιο T.V.A. (24%)', amount: 96, rate: 0.24 }],
    payments: [],
    description: '',
    total: { preTaxAmount: 400, charges: 0, vat: 96, discount: 1, debts: 0, balance: 0, grandTotal: 555, payment: 0 },
    ...extra
  });
  const STORED_PAYMENT = { amount: 100, date: '01/01/2026', type: 'cash', reference: 'Α1', description: 'ΣΗΜ', promo: 5, notepromo: 'ΕΚΠ', extracharge: 7, noteextracharge: 'ΧΡ', allocation: [{ category: 'rent', lineKey: 'preTax:0', amount: 100 }] };
  const NEW_PAYMENT = { date: '02/01/2026', amount: 50, type: 'transfer', reference: 'Telegram', description: '', promo: 0, notepromo: '', extracharge: 0, noteextracharge: '', allocation: [{ category: 'rent', lineKey: 'preTax:0', amount: 50 }] };
  const stored = () => [
    month(P, { payments: [{ ...STORED_PAYMENT, date: '01/12/2025' }], total: { ...month(P).total, payment: 100 } }),
    month(T, { payments: [copy(STORED_PAYMENT)], total: { ...month(T).total, payment: 100 } }),
    month(L)
  ];
  // the ledger the computation hands over for the append: A1 to A4 and nothing else
  const computed = () => {
    const r = stored();
    r[1].payments.push(copy(NEW_PAYMENT));
    r[1].total.payment = 150;
    r[2].total.balance = -50;
    r[2].total.grandTotal = 505;
    return r;
  };
  const diff = (after, before = stored()) => rentManager._botAppendOnlyDiff(before, after, T, added);

  test('A1 to A4 alone: accepted', () => {
    expect(diff(computed())).toBeNull();
  });
  test.each([
    ['an earlier month', 'rents.0.preTaxAmounts.0.amount', (r) => { r[0].preTaxAmounts[0].amount = 401; }],
    ['an earlier month\'s payment', 'rents.0.payments.0.reference', (r) => { r[0].payments[0].reference = ''; }],
    ['the month\'s base line (priced again)', 'rents.1.preTaxAmounts.0.amount', (r) => { r[1].preTaxAmounts[0].amount = 500; }],
    ['the month\'s contract discount', 'rents.1.discounts.0.amount', (r) => { r[1].discounts[0].amount = 2; }],
    ['the month\'s contract VAT', 'rents.1.vats.0.amount', (r) => { r[1].vats[0].amount = 97; }],
    ['the month\'s grand total', 'rents.1.total.grandTotal', (r) => { r[1].total.grandTotal = 556; }],
    ['the month\'s carried balance', 'rents.1.total.balance', (r) => { r[1].total.balance = 1; }],
    ['the month\'s note', 'rents.1.description', (r) => { r[1].description = 'ΑΛΛΗ'; }],
    ['a later month\'s contract discount', 'rents.2.discounts.0.amount', (r) => { r[2].discounts[0].amount = 2; }],
    ['a later month\'s building line', 'rents.2.buildingCharges.0.amount', (r) => { r[2].buildingCharges[0].amount = 61; }],
    ['a later month\'s total paid', 'rents.2.total.payment', (r) => { r[2].total.payment = 1; }],
    ['a key the code does not know, added', 'rents.2.extra', (r) => { r[2].extra = 'Χ'; }],
    ['a month\'s count', 'rents.length', (r) => { r.pop(); }]
  ])('%s changed → refused at %s', (_, path, change) => {
    const after = computed();
    change(after);
    expect(diff(after)).toBe(path);
  });
  test.each([
    ['amount', 100.01],
    ['date', '03/01/2026'],
    ['reference', ''],
    ['description', 'ΑΛΛΗ'],
    ['promo', 0],
    ['notepromo', ''],
    ['extracharge', 0],
    ['noteextracharge', '']
  ])('a stored payment\'s %s changed → refused', (field, value) => {
    const after = computed();
    after[1].payments[0][field] = value;
    expect(diff(after)).toBe(`rents.1.payments.0.${field}`);
  });
  test('A4: a stored payment\'s empty type may become transfer in the month of the term, nothing else', () => {
    const before = stored();
    before[1].payments[0].type = '';
    const after = computed();
    after[1].payments[0].type = 'transfer';
    expect(diff(after, before)).toBeNull();
    after[1].payments[0].type = 'cash';
    expect(diff(after, before)).toBe('rents.1.payments.0.type');
    const later = stored();
    later[2].payments = [{ ...STORED_PAYMENT, type: '' }];
    const out = computed();
    out[2].payments = [{ ...STORED_PAYMENT, type: 'transfer' }];
    expect(diff(out, later)).toBe('rents.2.payments.0.type');
    const kept = computed();
    kept[1].payments[0].type = 'transfer';
    expect(diff(kept)).toBe('rents.1.payments.0.type');
  });
  test('A4: an empty stored attribution may be filled in the month of the term; a non-empty one stays exactly', () => {
    for (const empty of [undefined, null, '', []]) {
      const before = stored();
      if (empty === undefined) delete before[1].payments[0].allocation;
      else before[1].payments[0].allocation = empty;
      expect(diff(computed(), before)).toBeNull();
    }
    const after = computed();
    after[1].payments[0].allocation = [{ category: 'previousBalance', lineKey: 'previousBalance', amount: 100 }];
    expect(diff(after)).toBe('rents.1.payments.0.allocation.0.category');
  });
  test('A4: an empty stored field may come out empty in another spelling or as 0', () => {
    const before = stored();
    before[1].payments[0].reference = null;
    before[1].description = null;
    const after = computed();
    after[1].payments[0].reference = '';
    expect(diff(after, before)).toBeNull();
    after[1].payments[0].reference = 'Χ';
    expect(diff(after, before)).toBe('rents.1.payments.0.reference');
  });
  test.each([
    ['a text kept as text, not a number', (p) => { p.allocation = [{ category: 'rent', lineKey: 'preTax:0', amount: '100' }]; }, (p) => { p.allocation = [{ category: 'rent', lineKey: 'preTax:0', amount: 100 }]; }, 'rents.1.payments.0.allocation.0.amount'],
    ['a field of a line kept', (p) => { p.allocation = [{ category: 'rent', lineKey: 'preTax:0', amount: 100, source: 'Ε' }]; }, (p) => { p.allocation = [{ category: 'rent', lineKey: 'preTax:0', amount: 100 }]; }, 'rents.1.payments.0.allocation.0.source'],
    ['an object kept an object', (p) => { p.allocation = { category: 'rent', amount: 100 }; }, (p) => { p.allocation = [{ category: 'rent', lineKey: 'preTax:0', amount: 100 }]; }, 'rents.1.payments.0.allocation'],
    ['an object with the keys of a list kept an object', (p) => { p.allocation = { 0: { category: 'rent', lineKey: 'preTax:0', amount: 100 } }; }, (p) => { p.allocation = [{ category: 'rent', lineKey: 'preTax:0', amount: 100 }]; }, 'rents.1.payments.0.allocation']
  ])('a non-empty attribution: %s → refused', (_, storedAs, outAs, path) => {
    const before = stored();
    storedAs(before[1].payments[0]);
    const after = computed();
    outAs(after[1].payments[0]);
    expect(diff(after, before)).toBe(path);
  });
  test('A1: a stored payment dropped, or two payments appended → refused', () => {
    const dropped = computed();
    dropped[1].payments.splice(0, 1);
    expect(diff(dropped)).toBe('rents.1.payments.length');
    const two = computed();
    two[1].payments.push(copy(NEW_PAYMENT));
    expect(diff(two)).toBe('rents.1.payments.length');
  });
  test.each([
    ['amount', 51],
    ['date', '01/01/2026'],
    ['type', 'cash'],
    ['reference', ''],
    ['description', 'ΣΗΜ'],
    ['promo', 1],
    ['extracharge', 1],
    ['unknown', 'Χ']
  ])('A1: the new payment is not exactly the bot\'s one (%s) → refused', (field, value) => {
    const after = computed();
    after[1].payments[1][field] = value;
    expect(diff(after)).toBe(`rents.1.payments.1.${field}`);
  });
  test('A2: the month\'s total paid moves by exactly the new payment', () => {
    const after = computed();
    after[1].total.payment = 150.01;
    expect(diff(after)).toBe('rents.1.total.payment');
  });
  test('A3: a later month may move its balance and grand total; an earlier one may not', () => {
    const after = computed();
    after[0].total.balance = 5;
    expect(diff(after)).toBe('rents.0.total.balance');
  });

  test('a month note the save would replace: refused through PREVIEW, nothing written', async () => {
    const t = tenant();
    t.rents[1] = row(0, { description: 'ΣΗΜΕΙΩΣΗ ΜΗΝΑ' });
    put(t);
    expect((await preview()).refused.code).toBe('notAppendable');
    expect(writes).toHaveLength(0);
  });
  test('a stored cents amount the save would round (10,555): refused', async () => {
    const t = tenant();
    t.rents[1] = row(0, { payments: [{ amount: 10.555, date: TODAY, type: 'cash', reference: '', allocation: [{ category: 'rent', lineKey: 'preTax:0', amount: 10.555 }] }], total: { ...row(0).total, payment: 10.555 } });
    put(t);
    expect((await preview()).refused.code).toBe('notAppendable');
  });
  test('three stored payments of every kind go through unchanged', async () => {
    put(tenant({ paidThrough: PREVIOUS }));
    // a hand attribution, a per-payment discount, cash with a note: saved by the window
    await save([
      { amount: 50, date: TODAY, type: 'transfer', reference: 'ΑΡ1', allocation: [{ category: 'rent', lineKey: 'preTax:0', amount: 50 }] },
      { amount: 30, date: TODAY, type: 'cheque', reference: '', promo: 10, notepromo: 'ΕΚΠΤΩΣΗ' },
      { amount: 20, date: TODAY, type: 'cash', reference: '', description: 'ΜΕΤΡΗΤΑ ΣΤΟ ΧΕΡΙ' }
    ]);
    const stored = copy(storedMonth());
    const { quote } = await preview({ amountCents: 10000 });
    expect(quote.beforeCents).toBe(-69000);
    expect(quote.afterCents).toBe(-59000);
    const answer = await record(quote);
    expect(answer.state).toBe('recorded');
    const m = storedMonth();
    expect(m.payments.map((p) => [p.amount, p.type, p.reference, p.description, p.promo])).toEqual([
      [50, 'transfer', 'ΑΡ1', '', 0],
      [30, 'cheque', '', '', 10],
      [20, 'cash', '', 'ΜΕΤΡΗΤΑ ΣΤΟ ΧΕΡΙ', 0],
      [100, 'transfer', 'Telegram', '', 0]
    ]);
    expect(m.payments.slice(0, 3)).toEqual(stored.payments);
    expect(m.description).toBe('ΜΕΤΡΗΤΑ ΣΤΟ ΧΕΡΙ');
    expect(m.discounts).toEqual(stored.discounts);
  });
});

// ── X4. nothing stored changes in ANY month ───────────────────────────────────────
describe('X4 / Y1 — the reviewers\' ledgers', () => {
  test('the review\'s case: a later open month with an old standalone settlement VAT line → notAppendable, nothing written', async () => {
    const t = tenant({ vatRatio: 0.24 });
    t.rents[2] = row(1, {
      vats: [{ origin: 'settlement', description: 'ΠΑΛΙΑ ΡΥΘΜΙΣΗ T.V.A. (24%)', amount: 5, rate: 0.24 }],
      total: { ...row(1).total, vat: 5, grandTotal: 405 }
    });
    put(t);
    const before = copy(TENANTS[TID]);
    expect((await preview({ amountCents: 1000 })).refused.code).toBe('notAppendable');
    expect(writes).toHaveLength(0);
    expect(TENANTS[TID]).toEqual(before);
  });

  test('the review\'s case: a stored attribution whose amount is text → notAppendable', async () => {
    const t = tenant();
    t.rents[1] = row(0, { payments: [{ amount: 100, date: TODAY, type: 'cash', reference: '', allocation: [{ category: 'rent', lineKey: 'preTax:0', amount: '100' }] }], total: { ...row(0).total, payment: 100 } });
    put(t);
    expect((await preview()).refused.code).toBe('notAppendable');
  });

  test('a payment on a closed month: the later month keeps each kind of its settlement exactly', async () => {
    put(tenant({ vatRatio: 0.24 }));
    // the current month saved by the window: a payment with a discount, an extra charge and a note
    await rentManager.updateByTerm(
      {
        realm: { _id: REALM_ID },
        headers: {},
        params: { id: TID, term: String(CURRENT) },
        body: { _id: TID, __v: 3, payments: [{ amount: 100, date: TODAY, type: 'cash', reference: 'Ρ1', description: 'ΣΗΜΕΙΩΣΗ', promo: 10, notepromo: 'ΕΚΠΤΩΣΗ', extracharge: 20, noteextracharge: 'ΧΡΕΩΣΗ' }] }
      },
      { json: () => {}, status: () => ({}) }
    );
    const kept = (m) => ({ payments: m.payments, discounts: m.discounts.filter((d) => d.origin !== 'contract'), debts: m.debts, vats: m.vats.filter((v) => v.origin === 'settlement'), description: m.description });
    const laterBefore = copy(kept(storedMonth(CURRENT)));
    expect(laterBefore.vats).toHaveLength(2);
    const { quote } = await preview({ term: PREVIOUS, amountCents: 5000 });
    expect((await record(quote)).state).toBe('recorded');
    expect(kept(storedMonth(CURRENT))).toEqual(laterBefore);
    expect(storedMonth(CURRENT).total.balance).toBe(-50);
  });
});

// ── Y1: the reviewers' ledgers, unknown keys, and an invariant over random ledgers ──
describe('Y1 — nothing but A1 to A4 changes, on real computations', () => {
  test('a discount without an origin in the month → notAppendable, nothing written', async () => {
    put(tenant());
    storedMonth().discounts.push({ description: 'ΠΑΛΙΑ ΕΚΠΤΩΣΗ', amount: 11.7 });
    storedMonth().total.discount = 11.7;
    storedMonth().total.grandTotal = 388.3;
    const before = copy(TENANTS[TID]);
    expect((await preview()).refused.code).toBe('notAppendable');
    expect(TENANTS[TID]).toEqual(before);
  });
  test('a later open month whose stored contract discount the pricing would change → notAppendable', async () => {
    put(tenant({ discount: 10 }));
    TENANTS[TID].discount = 17; // the lease's discount since the months were priced
    const before = copy(TENANTS[TID]);
    expect((await preview({ term: PREVIOUS, amountCents: 1000 })).refused.code).toBe('notAppendable');
    expect(TENANTS[TID]).toEqual(before);
  });
  test('a stored reference: null and a month note: null → recorded, both still empty', async () => {
    put(tenant());
    await save([{ amount: 100, date: TODAY, type: 'cash', reference: '' }]);
    storedMonth().payments[0].reference = null;
    storedMonth().description = null;
    const { quote } = await preview({ amountCents: 1000 });
    expect((await record(quote)).state).toBe('recorded');
    expect([null, undefined, '']).toContain(storedMonth().payments[0].reference);
    expect([null, undefined, '']).toContain(storedMonth().description);
  });
  test('an attribution stored as an object → notAppendable', async () => {
    put(tenant());
    await save([{ amount: 100, date: TODAY, type: 'cash', reference: '' }]);
    storedMonth().payments[0].allocation = { category: 'rent', amount: 100 };
    expect((await preview({ amountCents: 1000 })).refused.code).toBe('notAppendable');
  });
  test.each([
    ['the month', (m) => { m.extra = 'Χ'; }],
    ['a payment', (m) => { m.payments[0].extra = 'Χ'; }],
    ['a line', (m) => { m.preTaxAmounts[0].extra = 'Χ'; }]
  ])('a key the schema does not declare, at the level of %s: kept in an earlier month, notAppendable in the month of the term', async (_, add) => {
    put(tenant());
    await save([{ amount: 100, date: TODAY, type: 'cash', reference: '' }]);
    await save([{ amount: 400, date: TODAY, type: 'cash', reference: '' }], { term: PREVIOUS });
    add(storedMonth());
    const before = copy(TENANTS[TID]);
    expect((await preview({ amountCents: 1000 })).refused.code).toBe('notAppendable');
    expect(TENANTS[TID]).toEqual(before);
    // the same key on the month BEFORE the one paid: untouched, kept
    put(tenant());
    await save([{ amount: 400, date: TODAY, type: 'cash', reference: '' }], { term: PREVIOUS });
    add(storedMonth(PREVIOUS));
    const kept = copy(storedMonth(PREVIOUS));
    const { quote } = await preview({ amountCents: 1000 });
    expect((await record(quote)).state).toBe('recorded');
    expect(storedMonth(PREVIOUS)).toEqual(kept);
  });

  // An independent statement of A1 to A4, for the invariant.
  const isEmpty = (v, attribution) => v === undefined || v === null || v === '' || (attribution && Array.isArray(v) && v.length === 0);
  function same(b, a, key) {
    const attribution = key === 'allocation';
    if (isEmpty(b, attribution)) return isEmpty(a, attribution) || a === 0;
    if (Array.isArray(b)) return Array.isArray(a) && a.length === b.length && b.every((x, i) => same(x, a[i], String(i)));
    if (b && typeof b === 'object') {
      if (!a || typeof a !== 'object' || Array.isArray(a)) return false;
      return [...new Set([...Object.keys(b), ...Object.keys(a)])].every((k) => same(b[k], a[k], k));
    }
    return b === a;
  }
  const without = (m, keys) => { const c = copy(m); keys.forEach(([o, k]) => { const x = o ? c[o] : c; if (x) delete x[k]; }); return c; };
  function onlyA1toA4(before, after, term, cents) {
    if (before.length !== after.length) return false;
    const t = before.findIndex((r) => r && r.term === term);
    return before.every((b, i) => {
      const a = after[i];
      if (i < t) return same(b, a);
      if (i > t) return same(without(b, [['total', 'balance'], ['total', 'grandTotal']]), without(a, [['total', 'balance'], ['total', 'grandTotal']]));
      const old = b.payments || [];
      if (a.payments.length !== old.length + 1) return false;
      const okPayments = old.every((p, j) => {
        const q = a.payments[j];
        const keys = [...new Set([...Object.keys(p), ...Object.keys(q)])];
        return keys.every((k) =>
          (k === 'allocation' && isEmpty(p[k], true)) || (k === 'type' && isEmpty(p[k]) && q[k] === 'transfer') || same(p[k], q[k], k));
      });
      const last = a.payments[old.length];
      const okNew = Math.round(last.amount * 100) === cents && last.reference === 'Telegram' && last.description === '';
      const okPaid = Math.round(((b.total.payment || 0) + cents / 100) * 100) === Math.round(a.total.payment * 100);
      return okPayments && okNew && okPaid && same(without(b, [[null, 'payments'], ['total', 'payment']]), without(a, [[null, 'payments'], ['total', 'payment']]));
    });
  }
  test('INVARIANT over 300 random ledgers (ordinary, and with one random field damaged): after RECORD the stored ledger differs only by A1 to A4, or nothing was written', async () => {
    let seed = 20261223;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
    const leaves = (v, path = []) =>
      v && typeof v === 'object' ? Object.keys(v).flatMap((k) => [[...path, k], ...leaves(v[k], [...path, k])]) : [];
    const tally = { recorded: 0, refused: 0, threw: 0 };
    for (let n = 0; n < 300; n++) {
      TENANTS = {};
      put(tenant({ paidThrough: pick([PREVIOUS, CURRENT]), vatRatio: pick([undefined, 0.24]), discount: pick([0, 0, 15]) }));
      const pays = Math.floor(rnd() * 3);
      if (pays) {
        await save(Array.from({ length: pays }, (_, i) => ({ amount: 10 + i, date: TODAY, type: pick(['cash', 'transfer', 'cheque']), reference: pick(['', 'Ρ']), description: pick(['', 'ΣΗΜ']), promo: pick([0, 0, 5]), notepromo: 'Ε', extracharge: pick([0, 0, 3]), noteextracharge: 'Χ' })));
      }
      const term = pick([PREVIOUS, CURRENT]);
      if (n % 2 === 1) {
        // one random field damaged anywhere in the stored ledger
        const path = pick(leaves(TENANTS[TID].rents));
        const parent = path.slice(0, -1).reduce((o, k) => o[k], TENANTS[TID].rents);
        const key = path[path.length - 1];
        const value = parent[key];
        const damage = pick(['bump', 'text', 'drop', 'null', 'extra']);
        if (damage === 'bump' && typeof value === 'number') parent[key] = value + 1;
        else if (damage === 'text' && typeof value === 'number') parent[key] = String(value);
        else if (damage === 'drop') delete parent[key];
        else if (damage === 'null') parent[key] = null;
        else if (value && typeof value === 'object' && !Array.isArray(value)) value.extra = 'Χ';
        else parent[key] = typeof value === 'string' ? `${value}Χ` : 'Χ';
      }
      // as a store holds it (a hole left in a list reads back as null)
      TENANTS[TID] = copy(TENANTS[TID]);
      const before = copy(TENANTS[TID]);
      const cents = 100 + Math.floor(rnd() * 50000);
      let answer;
      try {
        const p = await preview({ term, amountCents: cents });
        answer = p.quote ? await record(p.quote, `dlg-${n}`) : { state: 'refused' };
      } catch {
        answer = { state: 'threw' };
      }
      tally[answer.state === 'recorded' ? 'recorded' : answer.state === 'threw' ? 'threw' : 'refused']++;
      if (answer.state === 'recorded') {
        expect(onlyA1toA4(before.rents, TENANTS[TID].rents, term, cents)).toBe(true);
      } else {
        expect(TENANTS[TID].rents).toEqual(before.rents);
      }
    }
    expect(tally.threw).toBe(0);
    expect(tally.recorded).toBeGreaterThan(100);
    expect(tally.refused).toBeGreaterThan(30);
  });
});

// ── Y2: two quotes compared in the seal's form ─────────────────────────────────────
describe('Y2 — a quote whose nested keys come back in another order is the same quote', () => {
  const reversed = (o) => Object.fromEntries(Object.entries(o).reverse());
  test.each([
    ['an attribution line', (q) => ({ ...q, attribution: q.attribution.map(reversed) })],
    ['a recent receipt', (q) => ({ ...q, recentReceipts: q.recentReceipts.map(reversed) })],
    ['the quote itself', (q) => reversed(q)]
  ])('keys of %s in reverse order → recorded', async (_, reorder) => {
    put(tenant({ botReceipts: [{ dialogueId: 'old', term: CURRENT, amountCents: 1000, type: 'cash', date: TODAY, at: new Date(Date.now() - 3600e3).toISOString(), beforeCents: 0, afterCents: 0, attribution: [] }] }));
    const { quote } = await preview();
    expect(quote.recentReceipts).toHaveLength(1);
    expect((await record(reorder(quote))).state).toBe('recorded');
  });
});

// ── FIX-4: the bot's update names its paths; the store read as stored ─────────────
describe('Z1 to Z5 — what the bot writes, and the ledgers it will not write to', () => {
  test('Z1: the update holds only the named paths (and never `$set rents`)', async () => {
    put(tenant());
    // a month after the term that moves (its carried balance), one that is the same
    const { quote } = await preview({ term: PREVIOUS, amountCents: 5000 });
    writes = [];
    expect((await record(quote, 'dlg-z1')).state).toBe('recorded');
    const { update } = writes[0];
    expect(Object.keys(update).sort()).toEqual(['$inc', '$push', '$set']);
    expect(update.$inc).toEqual({ __v: 1 });
    expect(Object.keys(update.$push).sort()).toEqual(['botReceipts', 'rents.0.payments']);
    const sets = Object.keys(update.$set);
    expect(sets).toContain('rents.0.total.payment');
    expect(sets.every((k) => /^rents\.0\.total\.payment$|^rents\.([1-9]\d*)\.total\.(balance|grandTotal)$/.test(k))).toBe(true);
    expect(sets).toContain('rents.1.total.balance');
    expect(update.$set.rents).toBeUndefined();
    expect(update.$push['rents.0.payments']).toMatchObject({ amount: 50, reference: 'Telegram' });
  });
  test('Z1: what a save would normalise is not written (an older payment\'s missing attribution, an empty type, null)', async () => {
    put(tenant());
    await save([{ amount: 100, date: TODAY, type: 'cash', reference: '' }]);
    const p0 = storedMonth().payments[0];
    delete p0.allocation;
    p0.type = '';
    p0.reference = null;
    const before = copy(storedMonth().payments[0]);
    const { quote } = await preview({ amountCents: 1000 });
    expect((await record(quote)).state).toBe('recorded');
    expect(storedMonth().payments[0]).toEqual(before);
    expect(storedMonth().payments).toHaveLength(2);
  });
  test.each([
    ['the month\'s note', (m) => { m.description = NaN; }],
    ['a payment\'s promo', (m) => { m.payments[0].promo = NaN; }],
    ['the month\'s total paid', (m) => { m.total.payment = NaN; }],
    ['the month\'s total paid, Infinity', (m) => { m.total.payment = Infinity; }],
    ['a later month\'s balance', (m, t) => { t.rents[2].total.balance = NaN; }]
  ])('Z2: a NaN or an Infinity in %s → notAppendable, nothing written', async (_, damage) => {
    put(tenant());
    await save([{ amount: 100, date: TODAY, type: 'cash', reference: '' }]);
    damage(storedMonth(), TENANTS[TID]);
    const before = copy(TENANTS[TID]);
    expect((await preview({ amountCents: 1000 })).refused.code).toBe('notAppendable');
    expect(TENANTS[TID]).toEqual(before);
  });
  test('Z2: an earlier payment that holds a date → recorded, the date untouched', async () => {
    put(tenant());
    storedMonth(PREVIOUS).payments[0].confirmedAt = new Date('2026-01-02T10:00:00Z');
    const { quote } = await preview({ amountCents: 1000 });
    expect((await record(quote)).state).toBe('recorded');
    const kept = storedMonth(PREVIOUS).payments[0].confirmedAt;
    expect(Object.prototype.toString.call(kept)).toBe('[object Date]');
    expect(kept.toISOString()).toBe('2026-01-02T10:00:00.000Z');
  });
  test.each([
    ['January stored after December', (t) => { t.rents.push(t.rents.splice(2, 1)[0]); }],
    ['a month doubled', (t) => { t.rents.splice(2, 0, copy(t.rents[2])); }],
    ['an empty entry', (t) => { t.rents.splice(3, 0, null); }],
    ['a term stored as text', (t) => { t.rents[3].term = String(t.rents[3].term); }],
    ['payments stored as null', (t) => { t.rents[3].payments = null; }]
  ])('Z3: %s → notAppendable, nothing written', async (_, damage) => {
    put(tenant());
    damage(TENANTS[TID]);
    const before = copy(TENANTS[TID]);
    expect((await preview({ amountCents: 1000 })).refused.code).toBe('notAppendable');
    expect(TENANTS[TID]).toEqual(before);
  });
  test.each([
    ['a month doubled', [2026010100, 2026010100, 2026020100]],
    ['a month stored out of order', [2026020100, 2026010100, 2026030100]]
  ])('Z3 at the level of the check: %s → refused even when the computation would agree', (_, terms) => {
    const added = { amount: 50, date: '02/01/2026', type: 'transfer' };
    const before = terms.map((term) => ({ term, payments: [], total: { payment: 0, balance: 0, grandTotal: 400 } }));
    const after = copy(before);
    const t = before.findIndex((m) => m.term === 2026010100);
    after[t].payments = [{ date: '02/01/2026', amount: 50, type: 'transfer', reference: 'Telegram', description: '', promo: 0, notepromo: '', extracharge: 0, noteextracharge: '', allocation: [] }];
    after[t].total.payment = 50;
    expect(rentManager._botAppendOnlyDiff(before, after, 2026010100, added)).toBe('rents.order');
  });

  test('Z5: a TypeError of the pricing on the stored tenant → refused ledger, in PREVIEW and in RECORD', async () => {
    put(tenant());
    const { quote } = await preview({ amountCents: 1000 });
    TENANTS[TID].properties = [null];
    TENANTS[TID].properties.push(...tenant().properties);
    const before = copy(TENANTS[TID]);
    expect((await preview({ amountCents: 1000 })).refused.code).toBe('ledger');
    expect(await record(quote)).toMatchObject({ state: 'refused', code: 'ledger' });
    expect(TENANTS[TID]).toEqual(before);
  });
});

// ── the real copy's case: an open month priced before a key of its lines existed ─────
describe('Y1 — a stored open month whose building-charge line lacks a key the pricing writes', () => {
  const building = () => ({
    _id: 'b1',
    name: 'ΚΤΙΡΙΟ ΑΛΦΑ',
    units: [{ _id: 'u1', propertyId: 'p1', isManaged: true, surface: 80, generalThousandths: 1000, heatingThousandths: 0, elevatorThousandths: 0, owners: [], monthlyCharges: [] }],
    expenses: [{ _id: 'e1', name: 'ΚΑΘΑΡΙΟΤΗΤΑ', type: 'cleaning', amount: 60, allocationMethod: 'general_thousandths', isRecurring: true, startTerm: 2020010100, customAllocations: [] }],
    repairs: [],
    contractors: []
  });
  // the ledger as the app stores it: the current month saved once by the window
  async function stored() {
    BUILDINGS = [building()];
    put(tenant());
    await rentManager.updateByTerm(
      { realm: { _id: REALM_ID }, headers: {}, params: { id: TID, term: String(CURRENT) }, body: { _id: TID, __v: 3, payments: [{ amount: 10, date: TODAY, type: 'cash', reference: '' }] } },
      { json: () => {}, status: () => ({}) }
    );
    const line = storedMonth(CURRENT).buildingCharges[0];
    expect(line.propertyId).toBe('p1');
    return TENANTS[TID];
  }

  test('with the key: quoted, and recorded', async () => {
    await stored();
    const { quote } = await preview({ amountCents: 1000 });
    expect(quote.afterCents).toBe(quote.beforeCents + 1000);
    expect((await record(quote)).state).toBe('recorded');
  });

  test('A5: without its identifiers (a month priced before 29a1b92e): quoted, recorded, and the lines are left exactly as stored', async () => {
    await stored();
    for (const l of [storedMonth(CURRENT).buildingCharges[0], TENANTS[TID].rents[2].buildingCharges[0]]) {
      delete l.propertyId;
      delete l.expenseId;
    }
    const before = copy(TENANTS[TID].rents);
    const { quote } = await preview({ amountCents: 1000 });
    expect(quote.afterCents).toBe(quote.beforeCents + 1000);
    expect((await record(quote)).state).toBe('recorded');
    const after = TENANTS[TID].rents;
    // Z1/Z4: tolerated by the check, not written
    expect(after.map((r) => r.buildingCharges)).toEqual(before.map((r) => r.buildingCharges));
    expect('propertyId' in after[1].buildingCharges[0]).toBe(false);
  });

  test('A5: in a LATER open month, paying an earlier one: quoted', async () => {
    await stored();
    delete TENANTS[TID].rents[2].buildingCharges[0].propertyId;
    expect((await preview({ term: PREVIOUS, amountCents: 1000 })).quote).toBeDefined();
  });

  test.each([
    ['a stored propertyId that would change', (l) => { l.propertyId = 'p9'; }],
    ['no propertyId AND another amount', (l) => { delete l.propertyId; l.amount = 59; }],
    ['a stored expenseId that would change', (l) => { l.expenseId = 'e9'; }],
    ['no identifiers AND another amount', (l) => { delete l.propertyId; delete l.expenseId; l.amount = 59; }],
    ['an absent amount (not an identifier)', (l) => { delete l.amount; }],
    ['an absent description (not an identifier)', (l) => { delete l.description; }],
    ['an absent type (not an identifier)', (l) => { delete l.type; }]
  ])('not A5: %s → notAppendable in PREVIEW and in RECORD, nothing written', async (_, damage) => {
    await stored();
    const { quote } = await preview({ amountCents: 1000 });
    expect(storedMonth(CURRENT).buildingCharges[0].expenseId).toBe('e1');
    damage(storedMonth(CURRENT).buildingCharges[0]);
    const before = copy(TENANTS[TID]);
    writes = [];
    expect((await preview({ amountCents: 1000 })).refused.code).toBe('notAppendable');
    expect(await record(quote)).toMatchObject({ state: 'refused', code: 'notAppendable' });
    expect(writes).toHaveLength(0);
    expect(TENANTS[TID]).toEqual(before);
  });

  test('a month whose payments are stored as a text: notAppendable in PREVIEW and in RECORD, nothing written', async () => {
    put(tenant());
    const { quote } = await preview({ amountCents: 1000 });
    storedMonth().payments = 'Χ';
    const before = copy(TENANTS[TID]);
    expect((await preview({ amountCents: 1000 })).refused.code).toBe('notAppendable');
    expect(await record(quote)).toMatchObject({ state: 'refused', code: 'notAppendable' });
    expect(TENANTS[TID]).toEqual(before);
  });

  test('not A5: a building line added or removed → notAppendable', async () => {
    await stored();
    storedMonth(CURRENT).buildingCharges = [];
    expect((await preview({ amountCents: 1000 })).refused.code).toBe('notAppendable');
    await stored();
    storedMonth(CURRENT).buildingCharges.push({ ...storedMonth(CURRENT).buildingCharges[0] });
    expect((await preview({ amountCents: 1000 })).refused.code).toBe('notAppendable');
  });

  test('A5 at the level of the walk: only that key, only absent, only a value, only on a building line', () => {
    const T = 2026010100;
    const added = { amount: 50, date: '02/01/2026', type: 'transfer' };
    const line = { description: 'Κ', amount: 60, type: 'cleaning', expenseId: 'e1' };
    const month = (l, extra = {}) => ({ term: T, buildingCharges: [l], charges: [{ ...l }], payments: [], total: { payment: 0 }, ...extra });
    const out = (l, where = 'buildingCharges', from = line) => {
      const m = month(from);
      m[where] = [l];
      m.payments = [{ date: '02/01/2026', amount: 50, type: 'transfer', reference: 'Telegram', description: '', promo: 0, notepromo: '', extracharge: 0, noteextracharge: '', allocation: [] }];
      m.total = { payment: 50 };
      return [m];
    };
    const diff = (before, after) => rentManager._botAppendOnlyDiff(before, after, T, added);
    expect(diff([month(line)], out({ ...line, propertyId: 'p1' }))).toBeNull();
    expect(diff([month({ ...line, propertyId: 'p1' })], out({ ...line, propertyId: 'p2' }))).toBe('rents.0.buildingCharges.0.propertyId');
    expect(diff([month({ ...line, propertyId: null })], out({ ...line, propertyId: 'p1' }))).toBe('rents.0.buildingCharges.0.propertyId');
    expect(diff([month(line)], out({ ...line, propertyId: 'p1', unitId: 'u1' }))).toBe('rents.0.buildingCharges.0.unitId');
    const old = { description: 'Κ', amount: 60, type: 'repair' };
    expect(diff([month(old)], out({ ...old, propertyId: 'p1', repairId: 'r1' }, 'buildingCharges', old))).toBeNull();
    expect(diff([month({ ...old, repairId: 'r1' })], out({ ...old, propertyId: 'p1', repairId: 'r2' }, 'buildingCharges', { ...old, repairId: 'r1' }))).toBe('rents.0.buildingCharges.0.repairId');
    expect(diff([month(old)], out({ ...old, propertyId: 'p1', expenseId: 'e1', amount: 61 }, 'buildingCharges', old))).toBe('rents.0.buildingCharges.0.amount');
    expect(diff([month(line)], out({ ...line, propertyId: 'p1' }, 'charges'))).toBe('rents.0.charges.0.propertyId');
  });
});

// ── B4. RECORD ────────────────────────────────────────────────────────────────────
describe('B4 — RECORD writes the quote, once, or nothing', () => {
  test('recorded: one conditional write that also pushes the receipt', async () => {
    put(tenant());
    const { quote } = await preview();
    events = [];
    writes = [];
    const answer = await record(quote, 'dlg-ΑΛΦΑ');
    expect(answer.state).toBe('recorded');
    expect(events).toEqual(['receipt', 'read', 'find', 'read', 'buildings', 'write']);
    expect(emailCalls).toHaveLength(0);
    expect(writes).toHaveLength(1);
    expect(writes[0].filter).toEqual({
      _id: TID,
      realmId: REALM_ID,
      __v: 3,
      archived: { $ne: true },
      terminationDate: null,
      'botReceipts.dialogueId': { $ne: 'dlg-ΑΛΦΑ' }
    });
    expect(Object.keys(writes[0].update).sort()).toEqual(['$inc', '$push', '$set']);
    expect(writes[0].update.$inc).toEqual({ __v: 1 });
    const pushed = writes[0].update.$push.botReceipts;
    expect(pushed).toEqual({
      dialogueId: 'dlg-ΑΛΦΑ',
      // (EXEC-2) its payment names the dialogue
      named: true,
      term: CURRENT,
      amountCents: 35000,
      type: 'transfer',
      date: TODAY,
      at: expect.anything(),
      beforeCents: -40000,
      afterCents: -5000,
      attribution: [{ category: 'rent', lineKey: 'preTax:0', amountCents: 35000 }]
    });
    expect(Object.prototype.toString.call(pushed.at)).toBe('[object Date]');
    expect(Math.abs(new Date(pushed.at).getTime() - Date.now())).toBeLessThan(60e3);
    // the receipt as the returned document holds it
    expect(answer.receipt).toEqual(TENANTS[TID].botReceipts[0]);
    expect(TENANTS[TID].botReceipts).toHaveLength(1);
    expect(TENANTS[TID].__v).toBe(4);
    const m = storedMonth();
    expect(m.payments).toEqual([
      expect.objectContaining({ amount: 350, date: TODAY, type: 'transfer', reference: 'Telegram', description: '', allocation: [{ category: 'rent', lineKey: 'preTax:0', amount: 350 }], dialogueId: 'dlg-ΑΛΦΑ' })
    ]);
    expect(m.total.payment - m.total.grandTotal).toBe(-50);
  });

  test('a termination date as quoted is in the filter', async () => {
    const end = m0.clone().add(2, 'months').endOf('month').startOf('day').toDate();
    put(tenant({ terminationDate: end }));
    const { quote } = await preview();
    await record(quote);
    expect(new Date(writes[0].filter.terminationDate).getTime()).toBe(end.getTime());
    expect(TENANTS[TID].botReceipts).toHaveLength(1);
  });

  test('already: the same dialogue again → its receipt, nothing else is done', async () => {
    put(tenant());
    const { quote } = await preview();
    const first = await record(quote);
    events = [];
    writes = [];
    const second = await record(quote);
    expect(second).toEqual({ state: 'already', receipt: first.receipt });
    expect(events).toEqual(['receipt']);
    expect(writes).toHaveLength(0);
    expect(storedMonth().payments).toHaveLength(1);
  });

  test('already: found first even when the payment was edited and deleted in the window since', async () => {
    put(tenant());
    const { quote } = await preview();
    const first = await record(quote);
    TENANTS[TID].rents[1] = row(0);
    TENANTS[TID].__v += 2;
    expect(await record(quote)).toEqual({ state: 'already', receipt: first.receipt });
    expect(TENANTS[TID].botReceipts).toEqual([first.receipt]);
  });

  test('another dialogue on a quote the first one used → changed, nothing written', async () => {
    put(tenant());
    const { quote } = await preview();
    await record(quote, 'dlg-1');
    writes = [];
    const answer = await record(quote, 'dlg-2');
    expect(answer.state).toBe('refused');
    expect(answer.code).toBe('changed');
    expect(answer.text).toBe('Δεν καταχωρήθηκε: τα στοιχεία άλλαξαν από την επιβεβαίωση. Στείλτε ξανά την εντολή.');
    expect(writes).toHaveLength(0);
    expect(storedMonth().payments).toHaveLength(1);
  });

  test.each([
    ['version', (q) => ({ ...q, version: 2 })],
    ['date', (q) => ({ ...q, date: '01/01/2000' })],
    ['label', (q) => ({ ...q, label: 'ΔΟΚΙΜΗ ΒΗΤΑ' })],
    ['beforeCents', (q) => ({ ...q, beforeCents: q.beforeCents + 1 })],
    ['afterCents', (q) => ({ ...q, afterCents: q.afterCents + 1 })],
    ['attribution', (q) => ({ ...q, attribution: [{ ...q.attribution[0], lineKey: 'previousBalance' }] })],
    ['terminationDate', (q) => ({ ...q, terminationDate: new Date(0).toISOString() })],
    ['recentReceipts', (q) => ({ ...q, recentReceipts: [{ amountCents: 1, at: new Date().toISOString() }] })],
    ['archived', (q) => ({ ...q, archived: true })],
    ['monthly', (q) => ({ ...q, monthly: false })]
  ])('a quote whose %s was changed after PREVIEW does not verify → refused quote, nothing written', async (part, tamper) => {
    put(tenant());
    const { quote } = await preview();
    writes = [];
    events = [];
    const answer = await record(tamper(quote));
    // Y3: the seal is checked before anything but the receipt look-ups
    expect(events).toEqual(['receipt', 'receipt']);
    expect(answer).toEqual({
      state: 'refused',
      code: 'quote',
      text: 'Η επιβεβαίωση δεν είναι έγκυρη. Στείλτε ξανά την εντολή.'
    });
    expect(writes).toHaveLength(0);
    expect(rentManager._botQuoteDiff(tamper(quote), quote)).toBe(part);
  });

  test.each([
    ['the type', (q) => ({ ...q, type: 'cheque' })],
    ['the term (two paid months with equal figures)', (q) => ({ ...q, term: PREVIOUS })],
    ['no seal', (q) => { const { seal: _s, ...rest } = q; return rest; }],
    ['another organisation\'s seal', (q) => ({ ...q, seal: rentManager._botSealOf('64b000000000000000000009', q) })]
  ])('the review\'s cases: %s → refused quote, nothing written', async (_, tamper) => {
    const t = tenant();
    t.rents[1] = row(0, { payments: [{ amount: 400, date: TODAY, type: 'transfer', reference: '', allocation: [{ category: 'rent', lineKey: 'preTax:0', amount: 400 }] }], total: { ...row(0).total, payment: 400 } });
    put(t);
    const { quote } = await preview({ amountCents: 10000 });
    const before = copy(TENANTS[TID]);
    expect((await record(tamper(quote))).code).toBe('quote');
    expect(TENANTS[TID]).toEqual(before);
  });

  test('a sealed quote verifies in another process with the same key (a restart)', () => {
    const q = { tenantId: TID, label: 'Λ', term: CURRENT, amountCents: 1, type: 'cash', date: TODAY, version: 1, beforeCents: 0, afterCents: 1, attribution: [{ category: 'rent', lineKey: 'preTax:0', amountCents: 1 }], archived: false, terminationDate: null, monthly: true, recentReceipts: [] };
    // recomputed here from the key alone, as a fresh process would
    const key = crypto.createHmac('sha256', INVENTED).update('microrealestate:bot-rent-quote-seal:v1').digest();
    const canonical = JSON.stringify([REALM_ID, TID, 'Λ', CURRENT, 1, 'cash', TODAY, 1, 0, 1, [['rent', 'preTax:0', 1]], false, null, true, []]);
    expect(rentManager._botSealOf(REALM_ID, q)).toBe(crypto.createHmac('sha256', key).update(canonical).digest('hex'));
  });

  test('another tenant\'s genuine quote with a dialogue id that has paid → refused quote, nothing written', async () => {
    put(tenant());
    put({ ...tenant(), _id: OTHER, name: 'ΔΟΚΙΜΗ ΒΗΤΑ' });
    const first = (await preview()).quote;
    const second = (await preview({ tenantId: OTHER })).quote;
    expect((await record(first, 'dlg-1')).state).toBe('recorded');
    const before = copy(TENANTS[OTHER]);
    expect(await record(second, 'dlg-1')).toMatchObject({ state: 'refused', code: 'quote' });
    expect(TENANTS[OTHER]).toEqual(before);
  });

  test('two tenants at once with one dialogue id, 10 runs: one payment in all', async () => {
    for (let i = 0; i < 10; i++) {
      TENANTS = {};
      put(tenant());
      put({ ...tenant(), _id: OTHER, name: 'ΔΟΚΙΜΗ ΒΗΤΑ' });
      const a = (await preview()).quote;
      const b = (await preview({ tenantId: OTHER })).quote;
      const answers = await Promise.all([record(a, `dlg-${i}`), record(b, `dlg-${i}`)]);
      expect(answers.map((x) => x.state).sort()).toEqual(['recorded', 'refused']);
      expect(answers.find((x) => x.state === 'refused').code).toBe('quote');
      const paidMonths = [TID, OTHER].map((id) => TENANTS[id].rents[1].payments.length);
      expect(paidMonths.sort()).toEqual([0, 1]);
    }
  });

  test('the unique index over the organisation and the dialogue is declared', () => {
    const index = TenantModel.schema
      .indexes()
      .find(([fields]) => fields['botReceipts.dialogueId'] === 1);
    expect(index).toEqual([
      { realmId: 1, 'botReceipts.dialogueId': 1 },
      expect.objectContaining({ unique: true, partialFilterExpression: { 'botReceipts.dialogueId': { $exists: true } } })
    ]);
  });

  test('the ledger changed since PREVIEW in the version alone (a save that changed nothing else) → changed, nothing written', async () => {
    put(tenant());
    const { quote } = await preview({ amountCents: 30000 });
    TENANTS[TID].__v += 1;
    expect(rentManager._botQuoteDiff(quote, (await preview({ amountCents: 30000 })).quote)).toBe('version');
    writes = [];
    expect(await record(quote)).toMatchObject({ state: 'refused', code: 'changed' });
    expect(writes).toHaveLength(0);
  });

  test.each([
    ['the tenant\'s rent (the open month would be priced again)', (t) => { t.properties[0].rent = 500; }],
    ['the stored lines of the month (same total)', (t) => {
      t.rents[1].preTaxAmounts = [{ description: 'Α', amount: 100 }, { description: 'Β', amount: 300 }];
    }]
  ])('Y1: since PREVIEW, %s changed with the same version → notAppendable, nothing written (the bot never prices a month again)', async (_, change) => {
    put(tenant());
    const { quote } = await preview({ amountCents: 30000 });
    change(TENANTS[TID]);
    writes = [];
    expect(await record(quote)).toMatchObject({ state: 'refused', code: 'notAppendable' });
    expect(writes).toHaveLength(0);
  });

  test('X3: a second worker of the same dialogue that previews after the first one\'s write → already, never full', async () => {
    put(tenant());
    await save(Array.from({ length: 19 }, (_, i) => ({ amount: 10, date: TODAY, type: 'cash', reference: `R${i}` })));
    const { quote } = await preview({ amountCents: 1000 });
    let firstWorker = null;
    let lookups = 0;
    receiptHook = async () => {
      lookups++;
      // the second worker has looked for the receipt (none yet): the first one writes now
      if (lookups === 1) {
        receiptHook = null;
        firstWorker = await record(quote, 'dlg-19');
      }
    };
    const second = await record(quote, 'dlg-19');
    expect(firstWorker.state).toBe('recorded');
    expect(second).toEqual({ state: 'already', receipt: firstWorker.receipt });
    expect(storedMonth().payments).toHaveLength(20);
    expect(TENANTS[TID].botReceipts).toHaveLength(1);
  });

  test('X3: every refusal looks for the receipt once more first', async () => {
    put(tenant());
    const { quote } = await preview();
    let lookups = 0;
    receiptHook = async () => {
      lookups++;
      if (lookups === 1) {
        // the dialogue's payment lands between the first look-up and the seal check
        TENANTS[TID].botReceipts = [{ dialogueId: 'dlg-x', term: CURRENT, amountCents: 35000 }];
        TENANTS[TID].archived = true;
      }
    };
    expect(await record(quote, 'dlg-x')).toMatchObject({ state: 'already', receipt: { dialogueId: 'dlg-x' } });
  });

  test('every part of the quote is compared', () => {
    const q = {
      tenantId: TID, label: 'Λ', term: CURRENT, amountCents: 1, type: 'cash', date: TODAY, version: 1,
      beforeCents: 0, afterCents: 1, attribution: [], archived: false, terminationDate: null,
      monthly: true, recentReceipts: []
    };
    expect(rentManager._botQuoteDiff(q, q)).toBeNull();
    for (const [part, value] of Object.entries({
      tenantId: OTHER, label: 'Μ', term: PREVIOUS, amountCents: 2, type: 'transfer', date: '01/01/2000',
      version: 2, beforeCents: 1, afterCents: 2, attribution: [{ category: 'rent', lineKey: 'preTax:0', amountCents: 1 }],
      archived: true, terminationDate: 'x', monthly: false, recentReceipts: [{ amountCents: 1, at: 'x' }]
    })) {
      expect(rentManager._botQuoteDiff({ ...q, [part]: value }, q)).toBe(part);
    }
  });

  test('a payment added in the window between PREVIEW and RECORD → changed', async () => {
    put(tenant());
    const { quote } = await preview();
    const m = storedMonth();
    m.payments.push({ amount: 50, date: TODAY, type: 'cash', reference: '', allocation: [{ category: 'rent', lineKey: 'preTax:0', amount: 50 }] });
    m.total.payment = 50;
    TENANTS[TID].__v += 1;
    writes = [];
    expect(await record(quote)).toMatchObject({ state: 'refused', code: 'changed' });
    expect(writes).toHaveLength(0);
  });

  test('another bot receipt on the month since PREVIEW → changed', async () => {
    put(tenant({ __v: 3 }));
    const { quote } = await preview();
    TENANTS[TID].botReceipts = [{ dialogueId: 'x', term: CURRENT, amountCents: 1, type: 'cash', date: TODAY, at: new Date().toISOString(), beforeCents: 0, afterCents: 0, attribution: [] }];
    expect(await record(quote)).toMatchObject({ state: 'refused', code: 'changed' });
  });

  test('archived, or terminated, or no longer eligible since PREVIEW → refused, nothing written', async () => {
    put(tenant());
    const { quote } = await preview();
    TENANTS[TID].archived = true;
    expect(await record(quote)).toMatchObject({ state: 'refused', code: 'archived' });
    TENANTS[TID].archived = false;
    TENANTS[TID].terminationDate = m0.clone().add(3, 'months').toDate().toISOString();
    expect(await record(quote)).toMatchObject({ state: 'refused', code: 'changed' });
    expect(TENANTS[TID].rents[1].payments).toHaveLength(0);
  });

  test('archived between the computation and the write (no new version) → the filter refuses', async () => {
    put(tenant());
    const { quote } = await preview();
    beforeWrite = () => {
      TENANTS[TID].archived = true;
    };
    expect(await record(quote)).toMatchObject({ state: 'refused', code: 'changed' });
    expect(storedMonth().payments).toHaveLength(0);
    expect(TENANTS[TID].botReceipts).toBeUndefined();
  });

  test('a termination set between the computation and the write (no new version) → refused', async () => {
    put(tenant());
    const { quote } = await preview();
    beforeWrite = () => {
      TENANTS[TID].terminationDate = m0.clone().endOf('month').toDate().toISOString();
    };
    expect(await record(quote)).toMatchObject({ state: 'refused', code: 'changed' });
    expect(storedMonth().payments).toHaveLength(0);
  });

  test('this dialogue\'s receipt written between the computation and the write → already, ONE payment', async () => {
    put(tenant());
    const { quote } = await preview();
    const theirs = { dialogueId: 'dlg-1', term: CURRENT, amountCents: 35000, type: 'transfer', date: TODAY, at: new Date().toISOString(), beforeCents: -40000, afterCents: -5000, attribution: [] };
    beforeWrite = () => {
      // what another worker's write of the same dialogue left (the stand-in keeps the
      // version so that only the receipt's condition can refuse the write)
      TENANTS[TID].botReceipts = [theirs];
      TENANTS[TID].rents[1].payments = [{ amount: 350 }];
    };
    expect(await record(quote, 'dlg-1')).toEqual({ state: 'already', receipt: theirs });
    expect(TENANTS[TID].botReceipts).toEqual([theirs]);
    expect(TENANTS[TID].rents[1].payments).toHaveLength(1);
  });

  test('another write lands between the computation and the write → changed', async () => {
    put(tenant());
    const { quote } = await preview();
    beforeWrite = () => {
      TENANTS[TID].__v += 1;
    };
    expect(await record(quote)).toMatchObject({ state: 'refused', code: 'changed' });
  });

  test('a bad dialogue id or quote: refused, nothing read or written', async () => {
    put(tenant());
    const { quote } = await preview();
    events = [];
    expect((await record(quote, '')).state).toBe('refused');
    expect((await rentManager.recordBotRentPayment(REALM_ID, { dialogueId: 'd' })).state).toBe('refused');
    expect(events).toEqual([]);
  });

  test('a database error is thrown (the outcome is not known)', async () => {
    put(tenant());
    const { quote } = await preview();
    beforeWrite = () => {
      throw new Error('connection lost');
    };
    await expect(record(quote)).rejects.toThrow('connection lost');
  });

  test('X6: a missing organisation is a Greek refusal, not a thrown error', async () => {
    const text = 'Η εφαρμογή δεν δέχεται αυτή την καταβολή από το bot. Καταχωρήστε την στην εφαρμογή.';
    for (const id of ['64b000000000000000000009', 'not-an-id']) {
      expect(
        await rentManager.previewBotRentPayment(id, { tenantId: TID, term: CURRENT, amountCents: 1, type: 'cash' })
      ).toEqual({ refused: { code: 'ledger', text } });
      expect(await rentManager.recordBotRentPayment(id, { dialogueId: 'd', quote: {} })).toEqual({
        state: 'refused',
        code: 'ledger',
        text
      });
    }
  });
});

// ── nothing calls the door yet ────────────────────────────────────────────────────
describe('7 — no route and no Telegram file names the two functions', () => {
  const SRC = path.resolve(process.cwd(), 'src');
  const files = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? e.name === '__tests__' || e.name === '__mocks__'
          ? []
          : files(path.join(dir, e.name))
        : /\.(ts|js)$/.test(e.name)
          ? [path.join(dir, e.name)]
          : []
    );

  // (EXEC-1b-B1b, on purpose) the scanner hands PREVIEW to the dialogue; RECORD stays the engine's
  test('only rentmanager.ts, the execution engine and the Telegram scanner call or import them', () => {
    const naming = files(SRC).filter((f) =>
      /(previewBotRentPayment|recordBotRentPayment)\s*\(|import[^;]*BotRentPayment/.test(
        fs.readFileSync(f, 'utf8')
      )
    );
    expect(naming.map((f) => path.relative(SRC, f))).toEqual([
      'jobs/telegramInboxScanner.ts',
      'managers/botexecution.ts',
      'managers/rentmanager.ts'
    ]);
  });

  test('routes.ts and the dialogue do not name them; the scanner names PREVIEW only', () => {
    for (const f of ['routes.ts', 'managers/voicesession.ts', 'jobs/voicecommandhandler.ts']) {
      const text = fs.readFileSync(path.join(SRC, f), 'utf8');
      expect(text).not.toMatch(/BotRentPayment/);
    }
    const scanner = fs.readFileSync(path.join(SRC, 'jobs/telegramInboxScanner.ts'), 'utf8');
    expect([...new Set(scanner.match(/\w*BotRentPayment\w*/g))].sort()).toEqual(['_previewBotRentPayment', 'previewBotRentPayment']);
  });
});

// ── EXEC-1b-B1a (FIX-1): the dialogue shows the payment writer's own Greek refusal ────
describe('the dialogue in EXECUTE mode, on the real preview', () => {
  test('a month outside the lease: the writer\'s sentence and four buttons; a correction → T2 of the real quote', async () => {
    const { handleVoiceCommand } = await import('../jobs/voicecommandhandler.js');
    const { monthYear } = await import('../utils/greektext.js');
    const NOMINATIVE = ['Ιανουάριος', 'Φεβρουάριος', 'Μάρτιος', 'Απρίλιος', 'Μάιος', 'Ιούνιος', 'Ιούλιος', 'Αύγουστος', 'Σεπτέμβριος', 'Οκτώβριος', 'Νοέμβριος', 'Δεκέμβριος'];
    // the lease begins this month; the stored ledger still holds last month
    put({ ...tenant(), beginDate: m0.toDate() });
    const stored = copy(TENANTS[TID]);
    const sent = [];
    let pending = null;
    let n = 100;
    const deps = {
      now: () => new Date(),
      newId: () => 'dlg-real',
      downloadFileById: async () => null,
      recognize: async () => null,
      peopleForRealm: async () => [{ id: TID, name: 'ΔΟΚΙΜΗ ΑΛΦΑ' }],
      sendReply: async (_t, _c, text, buttons) => {
        sent.push({ text, buttons: buttons ? buttons.map((b) => b.text) : null, data: buttons?.[0]?.data, id: ++n });
        return n;
      },
      saveSample: async (s) => {
        pending = s.outcome ? null : copy(s);
        return true;
      },
      sampleExists: async () => false,
      removeButtons: async () => {},
      answerPress: async () => {},
      pendingSession: async () => (pending ? { ...copy(pending), recorded: true } : null),
      executeMode: async () => true,
      previewPayment: (realmId, input) => rentManager.previewBotRentPayment(realmId, input)
    };
    const realm = { realmId: REALM_ID, botToken: 'tok' };
    const say = (text) =>
      handleVoiceCommand(realm, { message_id: ++n, date: Math.floor(Date.now() / 1000), chat: { id: 777 }, from: { id: 1 }, text }, deps);
    const last = m0.clone().subtract(1, 'months');
    await say(`ενοίκιο Δοκιμή 350 ${NOMINATIVE[last.month()]} μεταφορά`);
    expect(sent.map((s) => [s.text, s.buttons])).toEqual([
      [`Ο ${monthYear(PREVIOUS)} είναι εκτός της διάρκειας της μίσθωσης, γι' αυτό δεν δέχεται καταβολή.`, ['Όνομα', 'Ποσό', 'Μήνας', 'Μέθοδος']]
    ]);
    expect(writes).toHaveLength(0);
    expect(TENANTS[TID]).toEqual(stored);
    // the dialogue is open: «Μήνας», then a month inside the lease
    const nonce = /^vc:([^:]+):/.exec(sent[0].data)[1];
    await handleVoiceCommand(realm, { press: { id: 'q1', from: { id: 1 }, message: { message_id: sent[0].id, chat: { id: 777 } }, data: `vc:${nonce}:m` } }, deps);
    expect(sent.at(-1).text).toBe('Για ποιον μήνα;');
    await say(NOMINATIVE[m0.month()]);
    const t2 = sent.at(-1).text.split('\n');
    const real = await preview({ amountCents: 35000, type: 'transfer' });
    expect(t2.slice(0, 4)).toEqual([
      'Επιβεβαιώστε την καταβολή ενοικίου:',
      real.quote.label,
      `350,00\u00a0€ · ${monthYear(CURRENT)} · μεταφορά`,
      `Ημερομηνία καταβολής: ${TODAY}`
    ]);
    expect(pending.quote).toMatchObject({ tenantId: TID, term: CURRENT, amountCents: 35000, type: 'transfer', seal: real.quote.seal });
    expect(writes).toHaveLength(0);
  });
});
