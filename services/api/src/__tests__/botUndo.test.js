/* eslint-env node, jest */
/**
 * EXEC-2 (BOTUNDO): the payment the bot recorded for a dialogue is taken back, for 24 hours.
 *
 * The ledger's door `undoBotRentPayment` (and the read-only `previewBotUndo`) removes exactly
 * the payment the dialogue's receipt describes, through the SAME COMPUTE / COMMIT as a save of
 * that month by the payment window with that payment left out, in ONE conditional write that
 * also marks the receipt (`undone`, `undoneAt`). The engine (botexecution.ts `previewUndo`,
 * `undo`) reads the command's record, calls the door and settles the record (`undone`).
 *
 * Runs the REAL rentmanager → Contract.payTerm → rent engine and the REAL engine against a
 * stand-in for the database (tenants, and the commands' records) that answers reads with copies
 * and applies the conditional updates these writes use the way mongo does. Fixtures invented.
 */
import { jest } from '@jest/globals';

let rentManager;
let engine;
let FD;
let orgNow;

const REALM_ID = '64b000000000000000000001';
const TID = '64b0000000000000000000a1';
const DAY = 24 * 60 * 60 * 1000;

const copy = (v) => (v === undefined ? v : structuredClone(v));

// ── the stand-in database: tenants ─────────────────────────────────────────────────
let TENANTS;
let writes;
let tenantFaults; // the next tenant writes: 'before' (nothing lands) | 'after' (it lands, the answer is lost)
let BUILDINGS;
let beforeWrite; // runs just before a tenant write is applied
let buildingsDelayMs; // how long the pricing's read of the buildings takes

const ne = (v, x) => v !== x && !(x === null && v === undefined);
function elemHolds(r, cond) {
  return Object.entries(cond).every(([k, v]) => {
    if (v && typeof v === 'object' && '$ne' in v) return ne(r?.[k], v.$ne);
    if (v && typeof v === 'object' && '$gt' in v) return r?.[k] != null && new Date(r[k]).getTime() > new Date(v.$gt).getTime();
    return r?.[k] === v;
  });
}
function matches(doc, filter) {
  for (const [key, cond] of Object.entries(filter)) {
    if (key === '_id' || key === 'realmId') {
      if (String(doc[key]) !== String(cond)) return false;
    } else if (key === '__v') {
      if ((doc.__v ?? null) !== (cond ?? null)) return false;
    } else if (key === 'archived') {
      if (cond && cond.$ne === true ? doc.archived === true : doc.archived !== cond) return false;
    } else if (key === 'terminationDate') {
      const stored = doc.terminationDate ? new Date(doc.terminationDate).getTime() : null;
      const wanted = cond ? new Date(cond).getTime() : null;
      if (stored !== wanted) return false;
    } else if (key === 'botReceipts.dialogueId') {
      if ((doc.botReceipts || []).some((r) => r.dialogueId === cond.$ne)) return false;
    } else if (key === 'botReceipts') {
      if (!(doc.botReceipts || []).some((r) => elemHolds(r, cond.$elemMatch))) return false;
    } else {
      throw new Error(`the stand-in does not know the condition ${key}`);
    }
  }
  return true;
}
function applyTenantUpdate(doc, filter, update) {
  const next = copy(doc);
  const at = (path) => {
    const keys = path.split('.');
    let o = next;
    for (const k of keys.slice(0, -1)) {
      if (o[k] === undefined) o[k] = {};
      o = o[k];
    }
    return [o, keys[keys.length - 1]];
  };
  // the positional `$`: the first receipt the filter's $elemMatch matched
  const position = filter.botReceipts?.$elemMatch
    ? (next.botReceipts || []).findIndex((r) => elemHolds(r, filter.botReceipts.$elemMatch))
    : -1;
  for (const [raw, value] of Object.entries(update.$set || {})) {
    if (raw.includes('.$.') && position < 0) throw new Error('a positional update without its match');
    const [o, k] = at(raw.replace('.$.', `.${position}.`));
    o[k] = copy(value);
  }
  for (const [path, value] of Object.entries(update.$push || {})) {
    if (path === 'botReceipts') continue;
    const [o, k] = at(path);
    o[k] = [...(o[k] || []), copy(value)];
  }
  if (update.$inc?.__v) next.__v = (next.__v || 0) + update.$inc.__v;
  if (update.$push?.botReceipts) next.botReceipts = [...(next.botReceipts || []), copy(update.$push.botReceipts)];
  return next;
}

// ── the stand-in database: the commands' records (InboxItem) ───────────────────────
const store = { rows: [], seq: 0, faults: [] };
const getPath = (doc, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);
const val = (v) => (v instanceof Date ? v.getTime() : v);
const same = (v, x) => (v == null && x == null ? true : val(v) === val(x));
function holds(v, cond) {
  const isOps = cond && typeof cond === 'object' && !(cond instanceof Date) && Object.keys(cond).some((k) => k.startsWith('$'));
  if (!isOps) return same(v, cond);
  return Object.entries(cond).every(([op, x]) => {
    switch (op) {
      case '$in':
        return x.some((e) => same(v, e));
      case '$ne':
        return !same(v, x);
      case '$nin':
        return !x.some((e) => same(v, e));
      case '$gt':
        return v != null && val(v) > val(x);
      case '$type':
        return typeof v === x;
      default:
        throw new Error(`fake store: the operator ${op} is not modelled`);
    }
  });
}
const rowMatches = (doc, q) => Object.entries(q).every(([k, v]) => holds(getPath(doc, k), v));
function setPath(doc, p, v) {
  const keys = p.split('.');
  let o = doc;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  o[keys.at(-1)] = v;
}
class Query {
  constructor(rows, one = false) {
    this.rows = rows;
    this.one = one;
  }
  sort(spec) {
    const [[k, dir]] = Object.entries(spec);
    this.rows = [...this.rows].sort((a, b) => (val(getPath(a, k)) > val(getPath(b, k)) ? dir : -dir));
    return this;
  }
  limit(n) {
    this.rows = this.rows.slice(0, n);
    return this;
  }
  async lean() {
    const out = structuredClone(this.rows);
    return this.one ? out[0] ?? null : out;
  }
}
const InboxItem = {
  updateOne: async (q, update) => {
    const f = store.faults.find((x) => x.times > 0 && x.when(q, update));
    if (f) f.times--;
    if (f && !f.commit) throw new Error('mongo down');
    const i = store.rows.findIndex((r) => rowMatches(r, q));
    if (i < 0) return { matchedCount: 0, modifiedCount: 0 };
    const next = structuredClone(store.rows[i]);
    for (const [k, v] of Object.entries(update.$set || {})) setPath(next, k, structuredClone(v));
    for (const k of Object.keys(update.$unset || {})) setPath(next, k, undefined);
    for (const [k, v] of Object.entries(update.$inc || {})) setPath(next, k, (getPath(next, k) || 0) + v);
    store.rows[i] = next;
    if (f) throw new Error('the answer was lost after the write');
    return { matchedCount: 1, modifiedCount: 1 };
  },
  find: (q) => new Query(store.rows.filter((r) => rowMatches(r, q))),
  findOne: (q) => new Query(store.rows.filter((r) => rowMatches(r, q)), true)
};

beforeAll(async () => {
  const real = await import('@microrealestate/common');
  jest.unstable_mockModule('axios', () => ({ default: { get: async () => ({ data: [] }) } }));
  jest.unstable_mockModule('@microrealestate/common', () => ({
    ...real,
    Collections: {
      ...(real.Collections || {}),
      InboxItem,
      Realm: {
        findOne: (q) => ({ lean: async () => (String(q._id) === REALM_ID ? { _id: REALM_ID, name: 'ΔΟΚΙΜΗ' } : null) })
      },
      Tenant: {
        findOne: (q) => ({
          lean: async () => {
            if (q['botReceipts.dialogueId'] !== undefined) {
              const holder = Object.values(TENANTS).find(
                (t) =>
                  String(t.realmId) === String(q.realmId) &&
                  (t.botReceipts || []).some((r) => r.dialogueId === q['botReceipts.dialogueId'])
              );
              return holder ? copy(holder) : null;
            }
            const doc = TENANTS[String(q._id)];
            return doc && String(doc.realmId) === String(q.realmId) ? copy(doc) : null;
          }
        }),
        find: (q) => ({
          lean: async () =>
            Object.values(TENANTS)
              .filter((t) => String(t.realmId) === String(q.realmId))
              .filter((t) => !q._id || (q._id.$ne !== undefined && String(t._id) !== String(q._id.$ne)))
              .map(copy)
        }),
        findOneAndUpdate: (filter, update) => ({
          lean: async () => {
            writes.push({ filter: copy(filter), update: copy(update) });
            if (beforeWrite) beforeWrite();
            const fault = tenantFaults.shift();
            if (fault === 'before') throw new Error('mongo down');
            const doc = TENANTS[String(filter._id)];
            if (!doc || !matches(doc, filter)) {
              if (fault === 'after') throw new Error('the answer was lost');
              return null;
            }
            const next = applyTenantUpdate(doc, filter, update);
            TENANTS[String(filter._id)] = next;
            if (fault === 'after') throw new Error('the answer was lost after the write');
            return copy(next);
          }
        })
      },
      Building: {
        find: () => ({
          lean: async () => {
            if (buildingsDelayMs) await new Promise((r) => setTimeout(r, buildingsDelayMs));
            return copy(BUILDINGS);
          }
        })
      }
    },
    Service: {
      getInstance: () => ({ envConfig: { getValues: () => ({ EMAILER_URL: 'http://emailer', CIPHER_KEY: 'ΔΟΚΙΜΗ ΑΛΦΑ' }) } })
    }
  }));
  rentManager = await import('../managers/rentmanager.js');
  engine = await import('../managers/botexecution.js');
  FD = await import('../managers/frontdata.js');
  ({ orgNow } = await import('../utils/orgclock.js'));
});

let m0, termOf, CURRENT, PREVIOUS, TODAY, Contract;
beforeAll(async () => {
  Contract = await import('../managers/contract.js');
});
beforeEach(() => {
  m0 = orgNow().startOf('month');
  termOf = (mo) => Number(`${mo.format('YYYYMM')}0100`);
  CURRENT = termOf(m0);
  PREVIOUS = termOf(m0.clone().subtract(1, 'months'));
  TODAY = orgNow().format('DD/MM/YYYY');
  TENANTS = {};
  writes = [];
  tenantFaults = [];
  beforeWrite = null;
  buildingsDelayMs = 0;
  BUILDINGS = [];
  Object.assign(store, { rows: [], seq: 0, faults: [] });
});

// A tenant at 400 a month from last month for a year; its ledger the engine's own, the
// months before `paidThrough` paid in full. Invented.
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
  t.rents = copy(
    Contract.create({
      begin: t.beginDate,
      end: t.endDate,
      frequency: 'months',
      properties: t.properties,
      buildings: [],
      vatRate: t.vatRatio,
      discount: 0,
      rents: [],
      autoPayThroughTerm: paidThrough
    }).rents
  );
  return t;
}
const put = (t) => {
  TENANTS[String(t._id)] = copy(t);
  return t;
};
const month = (term = CURRENT) => TENANTS[TID].rents.find((r) => r.term === term);
// the month's payments as the payment window sends them back (PaymentTabs `_normalizedRentPayments`)
const windowPayments = (term = CURRENT) =>
  (month(term).payments || [])
    .filter((p) => Number(p?.amount) > 0)
    .map((p) => ({
      amount: Number(p.amount) || 0,
      date: p.date || '',
      type: p.type || 'transfer',
      reference: p.reference || '',
      description: p.description || '',
      promo: Number(p.promo) || 0,
      notepromo: p.notepromo || '',
      extracharge: Number(p.extracharge) || 0,
      noteextracharge: p.noteextracharge || '',
      allocation: Array.isArray(p.allocation) ? p.allocation : []
    }));
// The payment window's save of a month (the real writer).
async function save(payments, term = CURRENT) {
  const res = { json: () => {}, status: () => res };
  await rentManager.updateByTerm(
    {
      realm: { _id: REALM_ID },
      headers: {},
      params: { id: TID, term: String(term) },
      body: { _id: TID, __v: TENANTS[TID].__v, payments }
    },
    res
  );
}
// the Rents list, figure for figure, of every month
const figures = () =>
  TENANTS[TID].rents.map((r) => {
    const d = FD.toRentData(r);
    return { term: d.term, balance: d.balance, newBalance: d.newBalance, payment: d.payment, totalAmount: d.totalAmount, total: r.total };
  });
const paymentsOf = (term = CURRENT) => (month(term).payments || []).map(({ amount, date, type, reference }) => ({ amount, date, type, reference }));
const receiptOf = (dialogueId) => TENANTS[TID].botReceipts.find((r) => r.dialogueId === dialogueId);

let SEQ = 0;
/** The bot records one payment for a new dialogue (PREVIEW, RECORD): the dialogue's id. */
async function botPay(amountCents, { term = CURRENT, type = 'transfer' } = {}) {
  const dialogueId = `dlg-${++SEQ}`;
  const p = await rentManager.previewBotRentPayment(REALM_ID, { tenantId: TID, term, amountCents, type });
  if (!p.quote) throw new Error(`no quote: ${JSON.stringify(p)}`);
  const r = await rentManager.recordBotRentPayment(REALM_ID, { dialogueId, quote: p.quote });
  if (r.state !== 'recorded') throw new Error(`not recorded: ${JSON.stringify(r)}`);
  return dialogueId;
}
const undo = (dialogueId) => rentManager.undoBotRentPayment(REALM_ID, { dialogueId });

// ── 1. the money: the Rents list after the undo is the Rents list before the payment ──
describe('must-hold 1: after the undo every month is, figure for figure, what it was before the payment', () => {
  test.each([
    ['a tenant who owed', () => put(tenant({ paidThrough: PREVIOUS })), 35000, CURRENT],
    ['one the payment paid in full', () => put(tenant()), 40000, CURRENT],
    ['one it left in credit carried into the next month', () => put(tenant()), 50000, CURRENT],
    ['a month with VAT', () => put(tenant({ vatRatio: 0.24 })), 20000, CURRENT],
    [
      'a month whose later months are closed (paid)',
      async () => {
        put(tenant({ paidThrough: PREVIOUS }));
        await save([{ amount: 800, date: TODAY, type: 'cash', reference: 'Α1' }]); // this month pays both
      },
      10000,
      PREVIOUS
    ]
  ])('%s', async (_shape, seed, amountCents, term) => {
    await seed();
    const before = figures();
    const beforePayments = paymentsOf(term);
    const dialogueId = await botPay(amountCents, { term });
    expect(figures()).not.toEqual(before);
    // the payment the bot wrote names its dialogue
    expect(month(term).payments.at(-1)).toMatchObject({ amount: amountCents / 100, reference: 'Telegram', dialogueId });
    // the payment window's save of that month without the bot's payment, on a copy
    const recorded = copy(TENANTS);
    await save(windowPayments(term).slice(0, -1), term);
    const byTheWindow = copy(TENANTS[TID].rents);
    TENANTS = recorded;
    writes = [];

    const answer = await undo(dialogueId);
    expect(answer).toMatchObject({ state: 'undone' });
    expect(figures()).toEqual(before);
    expect(paymentsOf(term)).toEqual(beforePayments);
    expect(TENANTS[TID].rents).toEqual(byTheWindow);
    // the balance it answers is the month's as the Rents list shows it now
    expect(answer.afterCents).toBe(Math.round(FD.toRentData(month(term)).newBalance * 100));
  });
});

// ── the conditional write ───────────────────────────────────────────────────────────
describe('the door: ONE conditional write takes the payment out and marks the receipt', () => {
  test('the write: the version, not archived, the termination date, a receipt of this dialogue not undone; the rents and the receipt', async () => {
    put(tenant());
    const dialogueId = await botPay(35000);
    const version = TENANTS[TID].__v;
    writes = [];
    expect((await undo(dialogueId)).state).toBe('undone');
    expect(writes).toHaveLength(1);
    expect(writes[0].filter).toEqual({
      _id: TID,
      realmId: REALM_ID,
      __v: version,
      archived: { $ne: true },
      terminationDate: null,
      botReceipts: { $elemMatch: { dialogueId, closed: { $ne: true }, undone: { $ne: true }, at: { $gt: expect.anything() } } }
    });
    // the 24 hours at the moment of the write
    expect(Math.abs(new Date(writes[0].filter.botReceipts.$elemMatch.at.$gt).getTime() - (Date.now() - DAY))).toBeLessThan(60e3);
    expect(Object.keys(writes[0].update.$set).sort()).toEqual(['botReceipts.$.undone', 'botReceipts.$.undoneAt', 'rents']);
    expect(writes[0].update.$inc).toEqual({ __v: 1 });
    expect(receiptOf(dialogueId)).toMatchObject({ undone: true, amountCents: 35000 });
    expect(Object.prototype.toString.call(receiptOf(dialogueId).undoneAt)).toBe('[object Date]');
    expect(TENANTS[TID].__v).toBe(version + 1);
  });

  test('twice: the second answers `already`, nothing written', async () => {
    put(tenant());
    const dialogueId = await botPay(35000);
    expect((await undo(dialogueId)).state).toBe('undone');
    const after = copy(TENANTS);
    writes = [];
    expect(await undo(dialogueId)).toMatchObject({ state: 'already' });
    expect(writes).toHaveLength(0);
    expect(TENANTS).toEqual(after);
  });

  test('a lost answer: the write landed and threw; the next call is `already`; ONE payment removed', async () => {
    put(tenant());
    const before = figures();
    const dialogueId = await botPay(35000);
    tenantFaults.push('after');
    await expect(undo(dialogueId)).rejects.toThrow();
    expect(figures()).toEqual(before);
    expect(await undo(dialogueId)).toMatchObject({ state: 'already', afterCents: -40000 });
    expect(figures()).toEqual(before);
  });

  test('a write that did not land throws; nothing changed; the next call undoes', async () => {
    put(tenant());
    const dialogueId = await botPay(35000);
    const recorded = copy(TENANTS);
    tenantFaults.push('before');
    await expect(undo(dialogueId)).rejects.toThrow('mongo down');
    expect(TENANTS).toEqual(recorded);
    expect((await undo(dialogueId)).state).toBe('undone');
  });

  test('another write between the read and the write: the write matches nothing, read again (the other bot payment stays, named)', async () => {
    put(tenant({ paidThrough: PREVIOUS }));
    const dialogueId = await botPay(35000);
    // what a second bot payment of the month leaves, landing just before the undo's write
    const recorded = copy(TENANTS);
    const other = await botPay(1000);
    const landed = copy(TENANTS[TID]);
    TENANTS = recorded;
    beforeWrite = () => {
      beforeWrite = null;
      TENANTS[TID] = copy(landed);
    };
    writes = [];
    const answer = await undo(dialogueId);
    expect(answer.state).toBe('undone');
    expect(writes).toHaveLength(2);
    expect(paymentsOf()).toEqual([{ amount: 10, date: TODAY, type: 'transfer', reference: 'Telegram' }]);
    expect(month().payments[0].dialogueId).toBe(other);
  });
});

// ── the refusals: nothing written ──────────────────────────────────────────────────
describe('the refusals: nothing is written', () => {
  const refused = async (dialogueId, code) => {
    const kept = copy(TENANTS);
    writes = [];
    expect(await rentManager.previewBotUndo(REALM_ID, { dialogueId })).toEqual({ state: 'refused', code });
    expect(await undo(dialogueId)).toEqual({ state: 'refused', code });
    expect(writes).toHaveLength(0);
    expect(TENANTS).toEqual(kept);
  };

  test('24 hours after the receipt: expired; a minute before them: undone', async () => {
    put(tenant());
    const dialogueId = await botPay(35000);
    receiptOf(dialogueId).at = new Date(Date.now() - DAY - 1000);
    await refused(dialogueId, 'expired');
    receiptOf(dialogueId).at = new Date(Date.now() - DAY + 60_000);
    expect((await undo(dialogueId)).state).toBe('undone');
  });

  test('R3: a confirmation read a moment before the 24 hours and written after them writes nothing: expired', async () => {
    put(tenant());
    const dialogueId = await botPay(35000);
    const kept = copy(TENANTS[TID].rents);
    receiptOf(dialogueId).at = new Date(Date.now() - DAY + 40);
    // the pricing between the read and the write takes longer than what is left of the 24 hours
    buildingsDelayMs = 120;
    writes = [];
    expect(await undo(dialogueId)).toEqual({ state: 'refused', code: 'expired' });
    expect(writes).toHaveLength(1);
    expect(TENANTS[TID].rents).toEqual(kept);
    expect(receiptOf(dialogueId).undone).toBeUndefined();
  });

  test.each([
    ['its amount edited in the window', (p) => ({ ...p, amount: p.amount + 1 })],
    ['its date edited in the window', (p) => ({ ...p, date: '01/' + p.date.slice(3) })],
    ['its method edited in the window', (p) => ({ ...p, type: 'cash' })],
    ['a note added to it in the window', (p) => ({ ...p, description: 'ΣΗΜΕΙΩΣΗ' })]
  ])('changed: %s', async (_what, edit) => {
    put(tenant());
    const dialogueId = await botPay(35000);
    const payments = windowPayments();
    await save([...payments.slice(0, -1), edit(payments.at(-1))]);
    await refused(dialogueId, 'changed');
  });

  test('changed: deleted in the window', async () => {
    put(tenant());
    const dialogueId = await botPay(35000);
    await save(windowPayments().slice(0, -1));
    await refused(dialogueId, 'changed');
  });

  test('changed: the tenant archived; the lease terminated before that month', async () => {
    put(tenant());
    const dialogueId = await botPay(35000);
    TENANTS[TID].archived = true;
    await refused(dialogueId, 'changed');
    TENANTS[TID].archived = false;
    TENANTS[TID].terminationDate = m0.clone().subtract(1, 'days').toDate();
    await refused(dialogueId, 'changed');
  });

  test('already: undone before; none: a dialogue that recorded nothing, or one closed without a payment', async () => {
    put(tenant());
    const dialogueId = await botPay(35000);
    expect((await undo(dialogueId)).state).toBe('undone');
    const kept = copy(TENANTS);
    expect((await rentManager.previewBotUndo(REALM_ID, { dialogueId })).state).toBe('already');
    expect(TENANTS).toEqual(kept);
    await refused('dlg-nothing', 'none');
    TENANTS[TID].botReceipts.push({ dialogueId: 'dlg-closed', closed: true, at: new Date() });
    await refused('dlg-closed', 'none');
  });
});

// ── which payment ───────────────────────────────────────────────────────────────────
describe('only the payment this dialogue\'s receipt describes', () => {
  test('two dialogues, the same amount: each takes back its own (by the name on the payment), then the other', async () => {
    put(tenant({ paidThrough: PREVIOUS }));
    const before = figures();
    const a = await botPay(10000);
    const b = await botPay(10000);
    expect(month().payments.map((p) => p.dialogueId)).toEqual([a, b]);
    expect(receiptOf(a).named).toBe(true);
    expect((await undo(b)).state).toBe('undone');
    expect(paymentsOf()).toHaveLength(1);
    // the undo's save of the month keeps the names of the bot's other payments
    expect(month().payments[0].dialogueId).toBe(a);
    expect((await undo(a)).state).toBe('undone');
    expect(figures()).toEqual(before);
  });

  test('R1: a receipt not named (written before this order): changed, nothing written, even with its payment standing alone as written', async () => {
    put(tenant());
    const dialogueId = await botPay(35000);
    delete month().payments.at(-1).dialogueId;
    delete receiptOf(dialogueId).named;
    const kept = copy(TENANTS);
    writes = [];
    expect(await rentManager.previewBotUndo(REALM_ID, { dialogueId })).toEqual({ state: 'refused', code: 'changed' });
    expect(await undo(dialogueId)).toEqual({ state: 'refused', code: 'changed' });
    // named on the payment but not on the receipt: changed too
    month().payments.at(-1).dialogueId = dialogueId;
    expect(await undo(dialogueId)).toEqual({ state: 'refused', code: 'changed' });
    expect(writes).toHaveLength(0);
    delete month().payments.at(-1).dialogueId;
    expect(TENANTS).toEqual(kept);
  });

  test('never another dialogue\'s payment: A\'s deleted in the window, B\'s alike stands (named, or no longer named)', async () => {
    put(tenant({ paidThrough: PREVIOUS }));
    const a = await botPay(10000);
    // the window deletes A's payment
    await save(windowPayments().slice(0, -1));
    const b = await botPay(10000);
    expect(await undo(a)).toEqual({ state: 'refused', code: 'changed' });
    // a window save since: B's payment names no dialogue any more; A's undo still cannot take it
    await save([...windowPayments(), { amount: 5, date: TODAY, type: 'cash', reference: 'Λ1' }]);
    expect(month().payments.some((p) => p.dialogueId)).toBe(false);
    expect(await undo(a)).toEqual({ state: 'refused', code: 'changed' });
    expect(paymentsOf().filter((p) => p.reference === 'Telegram')).toHaveLength(1);
    // B's own undo: A's receipt has no payment alike left to claim, but A still claims one: changed too
    expect(await undo(b)).toEqual({ state: 'refused', code: 'changed' });
  });

  test('a named receipt: after a window save of the month (it keeps no name) only «changed», even when the payment stands as the bot wrote it', async () => {
    put(tenant({ paidThrough: PREVIOUS }));
    const dialogueId = await botPay(35000);
    await save([...windowPayments(), { amount: 20, date: TODAY, type: 'cash', reference: 'Λ1' }]);
    expect(month().payments.some((p) => p.dialogueId)).toBe(false);
    writes = [];
    expect(await undo(dialogueId)).toEqual({ state: 'refused', code: 'changed' });
    expect(writes).toHaveLength(0);
  });

  test('a named receipt: the bot\'s payment deleted and the landlord\'s own alike typed «Telegram» → changed, the landlord\'s stays', async () => {
    put(tenant({ paidThrough: PREVIOUS }));
    const dialogueId = await botPay(10000);
    await save([{ amount: 100, date: TODAY, type: 'transfer', reference: 'Telegram' }]);
    expect(await undo(dialogueId)).toEqual({ state: 'refused', code: 'changed' });
    expect(paymentsOf()).toEqual([{ amount: 100, date: TODAY, type: 'transfer', reference: 'Telegram' }]);
  });

  test('R1: the review\'s case: a receipt not named, the bot\'s payment deleted, the landlord\'s own alike typed «Telegram» → changed, the landlord\'s stays', async () => {
    put(tenant({ paidThrough: PREVIOUS }));
    const dialogueId = await botPay(10000);
    delete receiptOf(dialogueId).named;
    await save([{ amount: 100, date: TODAY, type: 'transfer', reference: 'Telegram' }]);
    expect(await undo(dialogueId)).toEqual({ state: 'refused', code: 'changed' });
    expect(paymentsOf()).toEqual([{ amount: 100, date: TODAY, type: 'transfer', reference: 'Telegram' }]);
  });
});

describe('after the undo', () => {
  test('an undone receipt is no «recent bot payment»; a second bot payment beside a named one records', async () => {
    put(tenant({ paidThrough: PREVIOUS }));
    const a = await botPay(10000);
    // a second payment of the month while the first names its dialogue: appended, nothing else changed
    const b = await botPay(10000);
    let { quote } = await rentManager.previewBotRentPayment(REALM_ID, { tenantId: TID, term: CURRENT, amountCents: 100, type: 'cash' });
    expect(quote.recentReceipts).toHaveLength(2);
    expect((await undo(a)).state).toBe('undone');
    ({ quote } = await rentManager.previewBotRentPayment(REALM_ID, { tenantId: TID, term: CURRENT, amountCents: 100, type: 'cash' }));
    expect(quote.recentReceipts).toHaveLength(1);
    // a dialogue that paid and was taken back never pays again
    expect(receiptOf(a).undone).toBe(true);
    void b;
  });

  test('PREVIEW of the undo writes nothing and answers the balance the undo leaves', async () => {
    put(tenant({ paidThrough: PREVIOUS }));
    const dialogueId = await botPay(35000);
    const kept = copy(TENANTS);
    writes = [];
    const look = await rentManager.previewBotUndo(REALM_ID, { dialogueId });
    expect(look).toMatchObject({ state: 'ask', afterCents: -80000 });
    expect(look.receipt).toMatchObject({ dialogueId, amountCents: 35000 });
    expect(writes).toHaveLength(0);
    expect(TENANTS).toEqual(kept);
    expect((await undo(dialogueId)).afterCents).toBe(-80000);
  });
});

// ── the engine: the command's record follows ───────────────────────────────────────
const P = 'voiceCommand.execution';
/** A command confirmed in EXECUTE mode and recorded by the REAL engine (claim, run). */
async function command(amountCents, { term = CURRENT, senderId = 1, chatId = '777' } = {}) {
  const n = ++SEQ;
  const dialogueId = `dlg-${n}`;
  const nonce = `nonce-${String(n).padStart(6, '0')}`;
  const p = await rentManager.previewBotRentPayment(REALM_ID, { tenantId: TID, term, amountCents, type: 'transfer' });
  if (!p.quote) throw new Error(`no quote: ${JSON.stringify(p)}`);
  store.rows.push({
    _id: String(++store.seq).padStart(24, '0'),
    realmId: REALM_ID,
    kind: 'voiceCommand',
    status: 'awaiting_confirmation',
    voiceCommand: { dialogueId, nonce, mode: 'execute', senderId, chatId, quote: p.quote }
  });
  const now = new Date();
  const c = await engine.claim(REALM_ID, { dialogueId, nonce, actId: `q-${n}` }, now);
  const ran = c.state === 'claimed' ? await engine.run(REALM_ID, dialogueId, c.attempt, now) : c;
  return { dialogueId, nonce, ran };
}
const rec = (dialogueId) => store.rows.find((r) => r.voiceCommand.dialogueId === dialogueId);
let MSG = 900;
let lastLook = null; // what the last question's look answered
/** The command's question: the one waiting for its answer, else a new one asked and delivered (its nonce). */
async function asked(nonce) {
  const r = store.rows.find((x) => x.voiceCommand.nonce === nonce);
  const q = r?.voiceCommand.execution?.undoQuestion;
  if (q && (q.state === 'open' || q.state === 'yes')) return q.nonce;
  const look = await engine.previewUndo(REALM_ID, { nonce }, new Date());
  lastLook = look;
  if (look.state !== 'ask') return `none-${nonce}`;
  const stored = await engine.undo(REALM_ID, { key: 'q', undoNonce: look.undoNonce, nonce, messageId: ++MSG }, new Date());
  if (stored.state !== 'asked') throw new Error(`not asked: ${stored.state}`);
  return look.undoNonce;
}
const yes = async (nonce, actId, messageId, now = new Date()) =>
  engine.undo(REALM_ID, { key: 'y', undoNonce: await asked(nonce), actId, messageId }, now);

describe('the engine: previewUndo and undo', () => {
  test('undo: the record becomes `undone` (when, by which press, the balance), to be told; the same press again: undone; another: already', async () => {
    put(tenant({ paidThrough: PREVIOUS }));
    const before = figures();
    const { dialogueId, nonce, ran } = await command(35000);
    expect(ran.state).toBe('settled');
    rec(dialogueId).voiceCommand.execution.told = 'yes';
    const look = await engine.previewUndo(REALM_ID, { nonce }, new Date());
    expect(look).toMatchObject({ state: 'ask', dialogueId, nonce, senderId: 1, chatId: '777', label: 'ΔΟΚΙΜΗ ΑΛΦΑ · ΟΔΟΣ ΑΛΦΑ 1', afterCents: -80000 });
    expect(look.figures).toMatchObject({ amountCents: 35000, term: CURRENT, type: 'transfer', date: TODAY });
    const now = new Date();
    expect(await yes(nonce, 'q-u1', 901, now)).toMatchObject({ state: 'undone', again: false, dialogueId });
    expect(figures()).toEqual(before);
    expect(rec(dialogueId).voiceCommand.execution).toMatchObject({
      state: 'undone',
      undoneAt: now,
      undoActId: 'q-u1',
      undoMessageId: 901,
      undoAfterCents: -80000,
      told: 'no',
      tellTries: 0
    });
    expect(await yes(nonce, 'q-u1', 901, new Date())).toMatchObject({ state: 'undone', again: true });
    expect(await yes(nonce, 'q-u2', 902, new Date())).toMatchObject({ state: 'already' });
    expect(await engine.previewUndo(REALM_ID, { nonce }, new Date())).toMatchObject({ state: 'refused', code: 'already' });
    expect(figures()).toEqual(before);
  });

  test('the record\'s write fails after the ledger\'s: a throw; the same press again settles it from the ledger (`already` there), told once', async () => {
    put(tenant());
    const before = figures();
    const { dialogueId, nonce } = await command(35000);
    store.faults.push({ when: (q, u) => u.$set?.[`${P}.state`] === 'undone', times: 1 });
    await expect(yes(nonce, 'q-u1', 901, new Date())).rejects.toThrow('mongo down');
    expect(figures()).toEqual(before);
    expect(rec(dialogueId).voiceCommand.execution.state).toBe('recorded');
    // its question is still the one: «Αναίρεση» opens no second one; its yes settles the record
    expect((await engine.previewUndo(REALM_ID, { nonce }, new Date())).state).toBe('open');
    expect(await yes(nonce, 'q-u1', 901, new Date())).toMatchObject({ state: 'undone', again: false });
    expect(figures()).toEqual(before);
  });

  test('the ledger\'s write fails: `failed`, the record unchanged; the write landed and its answer was lost: the next press tells «undone»', async () => {
    put(tenant());
    const { dialogueId, nonce } = await command(35000);
    tenantFaults.push('before');
    expect(await yes(nonce, 'q-u1', 901, new Date())).toMatchObject({ state: 'failed' });
    expect(rec(dialogueId).voiceCommand.execution.state).toBe('recorded');
    tenantFaults.push('after');
    expect(await yes(nonce, 'q-u2', 901, new Date())).toMatchObject({ state: 'failed' });
    expect(receiptOf(dialogueId).undone).toBe(true);
    expect(await yes(nonce, 'q-u3', 901, new Date())).toMatchObject({ state: 'undone', again: false });
    expect(rec(dialogueId).voiceCommand.execution.undoActId).toBe('q-u3');
  });

  test('a refusal of the door: the record unchanged (expired, changed)', async () => {
    put(tenant());
    const { dialogueId, nonce } = await command(35000);
    await asked(nonce);
    receiptOf(dialogueId).at = new Date(Date.now() - DAY - 1);
    expect(await yes(nonce, 'q-u1', 1, new Date())).toMatchObject({ state: 'refused', code: 'expired' });
    // the refusal ended the question: the next «Αναίρεση» is a new one
    expect(rec(dialogueId).voiceCommand.execution.undoQuestion.state).toBe('refused');
    receiptOf(dialogueId).at = new Date();
    await asked(nonce);
    await save(windowPayments().slice(0, -1));
    expect(await yes(nonce, 'q-u2', 1, new Date())).toMatchObject({ state: 'refused', code: 'changed' });
    expect(await engine.previewUndo(REALM_ID, { nonce }, new Date())).toMatchObject({ state: 'refused', code: 'changed' });
    expect(rec(dialogueId).voiceCommand.execution.state).toBe('recorded');
  });

  test('«αναίρεση» typed: the sender\'s most recent bot payment of the last 24 hours in this chat; an undone one is not one', async () => {
    put(tenant({ paidThrough: PREVIOUS }));
    const first = await command(10000);
    const second = await command(20000);
    await command(5000, { senderId: 2 });
    await command(6000, { chatId: '778' });
    const latest = (senderId = 1, chatId = '777', now = new Date()) => engine.previewUndo(REALM_ID, { senderId, chatId }, now);
    expect(await latest()).toMatchObject({ state: 'ask', dialogueId: second.dialogueId });
    expect((await yes(second.nonce, 'm-1', 1, new Date())).state).toBe('undone');
    expect(await latest()).toMatchObject({ state: 'ask', dialogueId: first.dialogueId });
    expect(await latest(3)).toEqual({ state: 'refused', code: 'none' });
    expect(await latest(1, '779')).toEqual({ state: 'refused', code: 'none' });
    expect(await latest(1, '777', new Date(Date.now() + DAY + 1000))).toEqual({ state: 'refused', code: 'none' });
  });

  test('R2: «Όχι» closes the question for good: a «Ναι, αναίρεση» after it is refused and writes nothing; a new question can be asked', async () => {
    put(tenant());
    const before = figures();
    const { dialogueId, nonce } = await command(35000);
    const recorded = figures();
    const u = await asked(nonce);
    expect(await engine.undo(REALM_ID, { key: 'n', undoNonce: u }, new Date())).toEqual({ state: 'kept' });
    expect(rec(dialogueId).voiceCommand.execution.undoQuestion).toMatchObject({ nonce: u, state: 'no' });
    writes = [];
    // two devices, a delayed answer, a repeat: the old question's «Ναι» and «Όχι»
    expect(await engine.undo(REALM_ID, { key: 'y', undoNonce: u, actId: 'q-late', messageId: 1 }, new Date())).toEqual({ state: 'closed' });
    expect(await engine.undo(REALM_ID, { key: 'n', undoNonce: u }, new Date())).toEqual({ state: 'closed' });
    expect(writes).toHaveLength(0);
    expect(figures()).toEqual(recorded);
    expect(receiptOf(dialogueId).undone).toBeUndefined();
    expect(rec(dialogueId).voiceCommand.execution.state).toBe('recorded');
    // «Αναίρεση» again: a NEW question, whose yes takes it back
    const look = await engine.previewUndo(REALM_ID, { nonce }, new Date());
    expect(look.state).toBe('ask');
    expect(look.undoNonce).not.toBe(u);
    expect(await yes(nonce, 'q-2', 2)).toMatchObject({ state: 'undone' });
    expect(figures()).toEqual(before);
  });

  test('R2: a question waits for its answer: «Αναίρεση» again (or the typed word) opens no second one; a second question stored at once is none', async () => {
    put(tenant());
    const { nonce } = await command(35000);
    const u = await asked(nonce);
    const open = await engine.previewUndo(REALM_ID, { nonce }, new Date());
    expect(open).toMatchObject({ state: 'open', questionMessageId: MSG });
    expect(await engine.previewUndo(REALM_ID, { senderId: 1, chatId: '777' }, new Date())).toMatchObject({ state: 'open' });
    // two looks before either question was stored: the second one is none
    expect(await engine.undo(REALM_ID, { key: 'q', undoNonce: 'another-question', nonce, messageId: 999 }, new Date())).toEqual({ state: 'open' });
    expect(await engine.undo(REALM_ID, { key: 'y', undoNonce: 'another-question', actId: 'q', messageId: 999 }, new Date())).toEqual({ state: 'gone' });
    // «Ναι» and «Όχι» at once: the first decides (here the yes); the «Όχι» after it is refused
    expect(await yes(nonce, 'q-y', MSG)).toMatchObject({ state: 'undone' });
    expect(await engine.undo(REALM_ID, { key: 'n', undoNonce: u }, new Date())).toEqual({ state: 'closed' });
  });

  test('a nonce that is no executed command: gone; a refused command: gone', async () => {
    put(tenant());
    expect(await engine.previewUndo(REALM_ID, { nonce: 'nonce-none' }, new Date())).toEqual({ state: 'gone' });
    expect(await yes('nonce-none', 'q', 1, new Date())).toEqual({ state: 'gone' });
    const { dialogueId, nonce } = await command(35000);
    rec(dialogueId).voiceCommand.execution.state = 'refused';
    expect(await yes(nonce, 'q', 1, new Date())).toEqual({ state: 'gone' });
  });
});

// ── 2. the random sequences ──────────────────────────────────────────────────────────
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const four = (p) => `${p.amount}|${p.date}|${p.type}|${p.reference}`;

describe('must-hold 2: THE INVARIANT over random sequences', () => {
  test('commands, undos, repeats, faults at every write, window adds / edits / deletes: the ledger is the standing payments saved by the window; one undo per receipt; never a payment not the dialogue\'s', async () => {
    const seen = { undone: 0, refused: 0, failed: 0, already: 0, closed: 0 };
    for (let seed = 1; seed <= 80; seed++) {
      const rnd = prng(seed);
      const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
      TENANTS = {};
      Object.assign(store, { rows: [], seq: 0, faults: [] });
      tenantFaults = [];
      const INITIAL = put(tenant({ paidThrough: PREVIOUS }));
      // the month's standing payments, in their stored order: who they are of, edited or not
      let model = [];
      const cmds = [];
      const removedFor = new Map();
      let landlord = 0;
      for (let step = 0; step < 14; step++) {
        const where = `seed ${seed} step ${step}`;
        const move = pick(['command', 'command', 'undo', 'undo', 'undo', 'repeat', 'add', 'alike', 'edit', 'delete', 'faultLedger', 'faultRecord', 'no', 'lateYes']);
        try {
          if (move === 'command') {
            if (model.length >= 15) continue;
            const c = await command(pick([10000, 10000, 20000]));
            cmds.push({ ...c, acts: [], declined: [] });
            if (TENANTS[TID].botReceipts?.some((r) => r.dialogueId === c.dialogueId)) {
              const p = month().payments.at(-1);
              model.push({ ...p, owner: c.dialogueId, edited: false });
            }
          } else if (move === 'add' || move === 'alike') {
            const bot = model.find((p) => p.reference === 'Telegram');
            const p =
              move === 'alike' && bot
                ? { amount: bot.amount, date: bot.date, type: bot.type, reference: 'Telegram' }
                : { amount: pick([5, 10, 15]), date: TODAY, type: 'cash', reference: `Λ${++landlord}` };
            if (model.length >= 15) continue;
            await save([...windowPayments(), { ...p, allocation: [] }]);
            model = model.map((x) => ({ ...x }));
            model.push({ ...p, owner: 'landlord', edited: false });
          } else if ((move === 'edit' || move === 'delete') && model.length) {
            const i = Math.floor(rnd() * model.length);
            const payments = windowPayments();
            if (move === 'edit') {
              payments[i] = { ...payments[i], amount: payments[i].amount + 1 };
              model[i] = { ...model[i], amount: model[i].amount + 1, edited: true };
            } else {
              payments.splice(i, 1);
              model.splice(i, 1);
            }
            await save(payments);
          } else if (move === 'no' && cmds.length) {
            // «Όχι» on the command's question (asked first when none waits)
            const c = pick(cmds);
            const u = await asked(c.nonce);
            const kept = await engine.undo(REALM_ID, { key: 'n', undoNonce: u }, new Date());
            if (kept.state === 'kept') c.declined.push(u);
          } else if (move === 'lateYes' && cmds.some((x) => x.declined.length)) {
            // a «Ναι, αναίρεση» of a question answered «Όχι»: refused, nothing written
            const c = pick(cmds.filter((x) => x.declined.length));
            const before = copy(TENANTS);
            const answer = await engine.undo(REALM_ID, { key: 'y', undoNonce: pick(c.declined), actId: `late-${step}`, messageId: 1 }, new Date());
            // `gone` once a newer question of the command replaced it: refused the same way
            expect({ where, refused: ['closed', 'gone'].includes(answer.state) }).toEqual({ where, refused: true });
            expect({ where, same: JSON.stringify(TENANTS) === JSON.stringify(before) }).toEqual({ where, same: true });
            seen.closed++;
          } else if (['undo', 'repeat', 'faultLedger', 'faultRecord'].includes(move) && cmds.length) {
            const c = pick(cmds);
            const actId = move === 'repeat' && c.acts.length ? c.acts.at(-1) : `a-${seed}-${step}`;
            c.acts.push(actId);
            if (move === 'faultLedger') tenantFaults.push(pick(['before', 'after']));
            if (move === 'faultRecord') store.faults.push({ when: (q, u) => u.$set?.[`${P}.state`] === 'undone', times: 1, commit: rnd() < 0.5 });
            lastLook = null;
            const before = copy(month().payments);
            const wasUndone = !!TENANTS[TID].botReceipts?.find((r) => r.dialogueId === c.dialogueId)?.undone;
            let answer;
            try {
              answer = await yes(c.nonce, actId, 900 + step, new Date());
            } catch {
              answer = { state: 'threw' };
            }
            tenantFaults = [];
            store.faults = [];
            // a refusal at the question («Αναίρεση») counts as one at the yes
            if (answer.state === 'gone' && lastLook?.state === 'refused') seen.refused++;
            else if (seen[answer.state] !== undefined) seen[answer.state]++;
            const after = month().payments;
            const removed = before.length - after.length;
            expect({ where, removed: removed === 0 || removed === 1 }).toEqual({ where, removed: true });
            if (removed === 1) {
              const receipt = TENANTS[TID].botReceipts.find((r) => r.dialogueId === c.dialogueId);
              expect({ where, undone: receipt.undone, wasUndone }).toEqual({ where, undone: true, wasUndone: false });
              removedFor.set(c.dialogueId, (removedFor.get(c.dialogueId) || 0) + 1);
              // the one taken out: the payment naming the dialogue, else the only one alike naming none
              // a named receipt: only the payment naming the dialogue
              const k = before.findIndex((p) => p.dialogueId === c.dialogueId);
              expect({ where, named: k >= 0 }).toEqual({ where, named: true });
              expect({ where, after: after.map(four) }).toEqual({ where, after: before.filter((_, i) => i !== k).map(four) });
              // it is the dialogue's own payment, as the bot wrote it: never the landlord's, never another's
              expect({ where, owner: model[k].owner, edited: model[k].edited }).toEqual({ where, owner: c.dialogueId, edited: false });
              model.splice(k, 1);
            }
            // the press that did nothing to a standing payment of its own may not say it did, unless it was undone before
            if (answer.state === 'undone' && removed === 0) {
              const receipt = TENANTS[TID].botReceipts.find((r) => r.dialogueId === c.dialogueId);
              expect({ where, undone: receipt?.undone }).toEqual({ where, undone: true });
            }
            // a standing payment still naming the dialogue, with no fault: taken back
            if (move === 'undo' && before.some((p) => p.dialogueId === c.dialogueId)) {
              expect({ where, answer: answer.state, removed }).toEqual({ where, answer: 'undone', removed: 1 });
            }
          }
        } catch (err) {
          throw new Error(`${where} (${move}): ${err.message}`);
        }
        // THE LEDGER: what the payment window saves for the payments that stand, figure for figure
        expect({ where, payments: paymentsOf() }).toEqual({ where, payments: model.map(({ amount, date, type, reference }) => ({ amount, date, type, reference })) });
        const now = TENANTS;
        TENANTS = { [TID]: copy(INITIAL) };
        await save(model.map(({ amount, date, type, reference }) => ({ amount, date, type, reference, description: '', allocation: [] })));
        const oracle = figures();
        TENANTS = now;
        expect({ where, figures: figures() }).toEqual({ where, figures: oracle });
      }
      for (const [d, n] of removedFor) expect({ seed, d, n }).toEqual({ seed, d, n: 1 });
      // the record says `undone` only when the ledger does
      for (const r of store.rows) {
        if (r.voiceCommand.execution?.state === 'undone') {
          expect({ seed, d: r.voiceCommand.dialogueId, undone: receiptOf(r.voiceCommand.dialogueId).undone }).toMatchObject({ undone: true });
        }
      }
    }
    // guard the guard
    expect(seen.undone).toBeGreaterThan(40);
    expect(seen.refused).toBeGreaterThan(10);
    expect(seen.failed).toBeGreaterThan(3);
    expect(seen.already).toBeGreaterThan(3);
    expect(seen.closed).toBeGreaterThan(3);
  }, 240_000);
});
