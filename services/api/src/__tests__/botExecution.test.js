/* eslint-env node, jest */
/**
 * THE EXECUTION ENGINE of a confirmed bot command (EXEC-1b-A, botexecution.ts):
 * CLAIM → RECORD → SETTLE → TELL, with RESUME from the records alone.
 *
 * Every row of the design's failure table is a test with ONE injected fault and then a
 * «restart» (a fresh `resume`: the engine keeps nothing in memory), then the invariant
 * over random sequences. RECORD is the REAL `recordBotRentPayment` (and the payment
 * window the real `updateByTerm`) over the real rent engine.
 *
 * Two databases, the same tests:
 *  - by default a stand-in that answers like mongo for the filters and updates these
 *    writers use (compare-and-set by the whole filter, the unique indexes over the
 *    organisation and the dialogue), and that stores an InboxItem the way mongoose would:
 *    cast through the REAL schema, so an undeclared path is dropped as strict mode drops it;
 *  - with BOT_EXEC_MONGO=mongodb://127.0.0.1:<port>/lab_<sandbox>, a lab sandbox's REAL
 *    mongo, in its TEST organisation only (fixtures are created and removed by the run).
 * Faults are injected around the writes (the record's updateOne, the ledger's
 * findOneAndUpdate) and RECORD's first read, the same way on both. Invented data.
 */
import { jest } from '@jest/globals';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REAL = process.env.BOT_EXEC_MONGO || '';
const TEST_ORG = 'CYPRESS-TEST-DO-NOT-USE';
const PREFIX = 'engtest-';
const MARK = 'ΔΟΚΙΜΗ ΜΗΧΑΝΗ';

let C; // the Collections the engine and the ledger see
let RealInboxItem;
let RealTenant;
let engine;
let rentManager;
let Contract;
let orgNow;
let mongoose;
let REALM_ID;

// ── the stand-in database ──────────────────────────────────────────────────────────
const isOid = (v) => !!v && typeof v === 'object' && typeof v.toHexString === 'function';
// a date of any realm (structuredClone and the driver make dates of the outer realm)
const isDate = (v) => Object.prototype.toString.call(v) === '[object Date]';
const plain = (v) => {
  if (isDate(v)) return new Date(v.getTime());
  if (isOid(v)) return v.toHexString();
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v)) if (x !== undefined) out[k] = plain(x);
    return out;
  }
  return v;
};
const norm = (v) => (isDate(v) ? `D${v.getTime()}` : isOid(v) ? v.toHexString() : v);
const eq = (a, b) => {
  if (b === null) return a === null || a === undefined;
  const [x, y] = [norm(a), norm(b)];
  if (x && typeof x === 'object' && y && typeof y === 'object') {
    return JSON.stringify(x) === JSON.stringify(y);
  }
  return x === y;
};
const typeOf = (v) =>
  v === null
    ? 'null'
    : Array.isArray(v)
      ? 'array'
      : isDate(v)
        ? 'date'
        : typeof v === 'object'
          ? 'object'
          : typeof v === 'boolean'
            ? 'bool'
            : typeof v;
function valuesAt(v, parts) {
  if (!parts.length) return [v];
  if (Array.isArray(v) && !/^\d+$/.test(parts[0])) return v.flatMap((x) => valuesAt(x, parts));
  if (v === null || v === undefined || typeof v !== 'object') return [undefined];
  return valuesAt(v[parts[0]], parts.slice(1));
}
const cmp = (a, b) => (norm(a) < norm(b) ? -1 : norm(a) > norm(b) ? 1 : 0);
function holds(doc, at, cond) {
  const vals = valuesAt(doc, at.split('.'));
  const cands = vals.flatMap((v) => (Array.isArray(v) ? [v, ...v] : [v]));
  const ops =
    cond &&
    typeof cond === 'object' &&
    !Array.isArray(cond) &&
    !isDate(cond) &&
    !isOid(cond) &&
    Object.keys(cond).length > 0 &&
    Object.keys(cond).every((k) => k.startsWith('$'));
  if (!ops) return cands.some((c) => eq(c, cond));
  return Object.entries(cond).every(([op, x]) => {
    switch (op) {
      case '$ne':
        return !cands.some((c) => eq(c, x));
      case '$in':
        return cands.some((c) => x.some((y) => eq(c, y)));
      case '$nin':
        return !cands.some((c) => x.some((y) => eq(c, y)));
      case '$exists':
        return vals.some((v) => v !== undefined) === !!x;
      case '$type':
        return cands.some((c) => typeOf(c) === x);
      case '$lt':
        return cands.some((c) => c != null && cmp(c, x) < 0);
      case '$lte':
        return cands.some((c) => c != null && cmp(c, x) <= 0);
      case '$gt':
        return cands.some((c) => c != null && cmp(c, x) > 0);
      case '$gte':
        return cands.some((c) => c != null && cmp(c, x) >= 0);
      default:
        throw new Error(`the stand-in does not model ${op}`);
    }
  });
}
function matches(doc, filter) {
  return Object.entries(filter || {}).every(([k, c]) => {
    if (k === '$or') return c.some((f) => matches(doc, f));
    if (k === '$and') return c.every((f) => matches(doc, f));
    if (k.startsWith('$')) throw new Error(`the stand-in does not model ${k}`);
    return holds(doc, k, c);
  });
}
const getPath = (doc, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);
function setPath(doc, p, value) {
  const keys = p.split('.');
  let o = doc;
  keys.slice(0, -1).forEach((k, i) => {
    if (o[k] === undefined || o[k] === null) o[k] = /^\d+$/.test(keys[i + 1]) ? [] : {};
    o = o[k];
  });
  o[keys[keys.length - 1]] = value;
}
function unsetPath(doc, p) {
  const keys = p.split('.');
  const o = getPath(doc, keys.slice(0, -1).join('.')) ?? (keys.length === 1 ? doc : undefined);
  if (o && typeof o === 'object') delete o[keys[keys.length - 1]];
}
function applyUpdate(doc, u, copy) {
  for (const k of Object.keys(u)) {
    if (!['$set', '$inc', '$push', '$addToSet', '$unset'].includes(k)) {
      throw new Error(`the stand-in does not model the update ${k}`);
    }
  }
  for (const [p, v] of Object.entries(u.$set || {})) setPath(doc, p, copy(v));
  for (const [p, v] of Object.entries(u.$inc || {})) setPath(doc, p, (getPath(doc, p) || 0) + v);
  for (const [p, v] of Object.entries(u.$push || {})) setPath(doc, p, [...(getPath(doc, p) || []), copy(v)]);
  for (const [p, v] of Object.entries(u.$addToSet || {})) {
    const list = getPath(doc, p) || [];
    setPath(doc, p, list.some((x) => eq(x, v)) ? list : [...list, copy(v)]);
  }
  for (const p of Object.keys(u.$unset || {})) unsetPath(doc, p);
}
const sorter = (spec) => (a, b) => {
  for (const [k, dir] of Object.entries(spec || {})) {
    const c = cmp(getPath(a, k), getPath(b, k));
    if (c) return c * (dir < 0 ? -1 : 1);
  }
  return 0;
};
class Query {
  constructor(rows, copy) {
    this.rows = rows;
    this.copy = copy;
  }
  sort(spec) {
    this.rows = [...this.rows].sort(sorter(spec));
    return this;
  }
  limit(n) {
    this.rows = this.rows.slice(0, n);
    return this;
  }
  select() {
    return this;
  }
  async lean() {
    return this.rows.map(this.copy);
  }
}
const dupKey = () => Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
/**
 * One collection of the stand-in. `cast` stores a document as the real model would;
 * `unique(doc, other)` is true when two documents collide on a unique index.
 */
function standIn({ cast = (d) => d, copy = (d) => structuredClone(d), unique = () => false }) {
  const rows = [];
  const store = (next, at) => {
    const doc = cast(next);
    if (rows.some((r, i) => i !== at && unique(doc, r))) throw dupKey();
    if (at < 0) rows.push(doc);
    else rows[at] = doc;
    return doc;
  };
  const one = (f) => rows.findIndex((r) => matches(r, f));
  return {
    rows,
    find: (f) => new Query(rows.filter((r) => matches(r, f)), copy),
    findOne: (f) => {
      const q = new Query(rows.filter((r) => matches(r, f)), copy);
      return {
        sort(spec) {
          q.sort(spec);
          return this;
        },
        select() {
          return this;
        },
        lean: async () => (await q.lean())[0] ?? null
      };
    },
    countDocuments: async (f) => rows.filter((r) => matches(r, f)).length,
    exists: async (f) => (one(f) >= 0 ? { _id: rows[one(f)]._id } : null),
    create: async (doc) => copy(store(copy(doc), -1)),
    updateOne: async (f, u) => {
      const at = one(f);
      if (at < 0) return { matchedCount: 0, modifiedCount: 0 };
      const next = copy(rows[at]);
      applyUpdate(next, u, copy);
      store(next, at);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    updateMany: async (f, u) => {
      let n = 0;
      for (let i = 0; i < rows.length; i++) {
        if (!matches(rows[i], f)) continue;
        const next = copy(rows[i]);
        applyUpdate(next, u, copy);
        store(next, i);
        n++;
      }
      return { matchedCount: n, modifiedCount: n };
    },
    findOneAndUpdate: (f, u, opts = {}) => ({
      lean: async () => {
        const at = one(f);
        if (at < 0) return null;
        const before = copy(rows[at]);
        const next = copy(rows[at]);
        applyUpdate(next, u, copy);
        const saved = store(next, at);
        return copy(opts.new ? saved : before);
      }
    }),
    deleteMany: async (f) => {
      const keep = rows.filter((r) => !matches(r, f));
      const n = rows.length - keep.length;
      rows.splice(0, rows.length, ...keep);
      return { deletedCount: n };
    }
  };
}
const sameDialogue = (a, b) =>
  typeof a.voiceCommand?.dialogueId === 'string' &&
  String(a.realmId) === String(b.realmId) &&
  a.voiceCommand.dialogueId === b.voiceCommand?.dialogueId;
const sameReceipt = (a, b) =>
  String(a.realmId) === String(b.realmId) &&
  (a.botReceipts || []).some((x) => (b.botReceipts || []).some((y) => x.dialogueId === y.dialogueId));

// ── faults, injected the same way on both databases ───────────────────────────────────
const FAULTS = [];
const CALLS = {};
const RESTORE = [];
/** at: 'InboxItem.updateOne' | 'Tenant.findOneAndUpdate' | 'Realm.findOne'; phase: before | after */
function fault(at, phase, { times = 1, match, hold } = {}) {
  const f = { at, phase, times, match, hold, tripped: 0 };
  FAULTS.push(f);
  return f;
}
function instrument(name, method, chained) {
  const model = C[name];
  const original = model[method];
  const at = `${name}.${method}`;
  const pick = (phase, args) =>
    FAULTS.find((f) => f.at === at && f.phase === phase && f.times > 0 && (!f.match || f.match(...args)));
  const trip = async (f) => {
    f.times--;
    f.tripped++;
    if (f.hold) await f.hold();
    else throw new Error(`injected fault: ${at} ${f.phase}`);
  };
  const around = async (args, inner) => {
    CALLS[at] = (CALLS[at] || 0) + 1;
    // RECORD computes its quote again, and only that looks at the other tenants (for a
    // tenant of the same name): one per RECORD that got there
    if (at === 'Tenant.find') CALLS.RECORD = (CALLS.RECORD || 0) + 1;
    const before = pick('before', args);
    if (before) await trip(before);
    const answer = await inner();
    const after = pick('after', args);
    if (after) await trip(after);
    return answer;
  };
  model[method] = chained
    ? (...args) => ({ lean: () => around(args, () => original.apply(model, args).lean()) })
    : (...args) => around(args, () => original.apply(model, args));
  RESTORE.push(() => {
    model[method] = original;
  });
}
/** A pause: `reached` resolves when the call gets there, the call goes on after `release()`. */
function pause() {
  let reach;
  let release;
  const reached = new Promise((r) => (reach = r));
  const gate = new Promise((r) => (release = r));
  return {
    reached,
    release,
    hold: async () => {
      reach();
      await gate;
    }
  };
}
// the RECORDs that got as far as their computation once the fixtures are seeded
const recordCalls = () => CALLS.RECORD || 0;

// ── set-up ──────────────────────────────────────────────────────────────────────────
const tenantsMade = [];
let TENANT_STORE;
let INBOX_STORE;
const INVENTED_KEY = 'ΔΟΚΙΜΗ ΑΛΦΑ';

beforeAll(async () => {
  const real = await import('@microrealestate/common');
  RealInboxItem = real.Collections.InboxItem;
  RealTenant = real.Collections.Tenant;
  jest.unstable_mockModule('axios', () => ({
    default: { get: async () => ({ data: [] }), post: async () => ({ data: {} }) }
  }));
  const service = {
    getInstance: () => ({
      envConfig: { getValues: () => ({ EMAILER_URL: 'http://127.0.0.1:9', CIPHER_KEY: INVENTED_KEY }) }
    })
  };
  if (REAL) {
    const dbName = new URL(REAL).pathname.slice(1);
    if (!/^lab_/.test(dbName)) throw new Error('BOT_EXEC_MONGO must name a lab sandbox database');
    jest.unstable_mockModule('@microrealestate/common', () => ({ ...real, Service: service }));
    mongoose = (await import('mongoose')).default;
    await mongoose.connect(REAL);
    C = real.Collections;
    const realm = await C.Realm.findOne({ name: TEST_ORG }).lean();
    if (!realm) throw new Error(`no organisation ${TEST_ORG} in ${dbName}`);
    REALM_ID = String(realm._id);
    await cleanReal();
  } else {
    REALM_ID = '64b000000000000000000e01';
    INBOX_STORE = standIn({
      cast: (d) => plain(new RealInboxItem(d).toObject()),
      copy: plain,
      unique: sameDialogue
    });
    TENANT_STORE = standIn({ unique: sameReceipt });
    C = {
      ...real.Collections,
      InboxItem: INBOX_STORE,
      Tenant: TENANT_STORE,
      Realm: {
        findOne: (q) => ({
          lean: async () => (String(q._id) === REALM_ID ? { _id: REALM_ID, name: TEST_ORG } : null)
        })
      },
      Building: { find: () => ({ lean: async () => [] }) }
    };
    jest.unstable_mockModule('@microrealestate/common', () => ({ ...real, Collections: C, Service: service }));
  }
  instrument('InboxItem', 'updateOne', false);
  instrument('Tenant', 'findOneAndUpdate', true);
  instrument('Tenant', 'findOne', true);
  instrument('Tenant', 'updateOne', false);
  instrument('Tenant', 'find', true);
  instrument('InboxItem', 'findOne', true);
  instrument('Realm', 'findOne', true);
  rentManager = await import('../managers/rentmanager.js');
  Contract = await import('../managers/contract.js');
  ({ orgNow } = await import('../utils/orgclock.js'));
  engine = await import('../managers/botexecution.js');
});

async function cleanReal() {
  await C.InboxItem.collection.deleteMany({
    realmId: REALM_ID,
    'voiceCommand.dialogueId': { $regex: `^${PREFIX}` }
  });
  await C.Tenant.collection.deleteMany({ realmId: REALM_ID, name: { $regex: `^${MARK}` } });
}

afterAll(async () => {
  RESTORE.forEach((r) => r());
  if (REAL) {
    await cleanReal();
    await mongoose.disconnect();
  }
});

let m0, termOf, CURRENT, PREVIOUS;
// every test begins with no command and no fixture tenant: RESUME and TELL read every record
beforeEach(async () => {
  m0 = orgNow().startOf('month');
  termOf = (mo) => Number(`${mo.format('YYYYMM')}0100`);
  CURRENT = termOf(m0);
  PREVIOUS = termOf(m0.clone().subtract(1, 'months'));
  FAULTS.length = 0;
  if (REAL) await cleanReal();
  else {
    INBOX_STORE.rows.length = 0;
    TENANT_STORE.rows.length = 0;
  }
});

// ── fixtures ─────────────────────────────────────────────────────────────────────────
let tenantSeq = 0;
/** A tenant at 400 a month from `monthsBack` months ago for a year after this one. */
async function freshTenant({ monthsBack = 1 } = {}) {
  tenantSeq++;
  const id = crypto.randomBytes(12).toString('hex');
  const beginDate = m0.clone().subtract(monthsBack, 'months').toDate();
  const endDate = m0.clone().add(12, 'months').endOf('month').toDate();
  const t = {
    _id: id,
    __v: 1,
    realmId: REALM_ID,
    name: `${MARK} ${tenantSeq}`,
    frequency: 'months',
    beginDate,
    endDate,
    discount: 0,
    archived: false,
    properties: [
      {
        propertyId: `p-eng-${tenantSeq}`,
        rent: 400,
        expenses: [],
        entryDate: beginDate,
        exitDate: endDate,
        property: { name: `ΟΔΟΣ ΑΛΦΑ ${tenantSeq}` }
      }
    ]
  };
  t.rents = structuredClone(
    Contract.create({
      begin: beginDate,
      end: endDate,
      frequency: 'months',
      properties: t.properties,
      buildings: [],
      discount: 0,
      rents: [],
      autoPayThroughTerm: PREVIOUS
    }).rents
  );
  if (REAL) {
    await C.Tenant.collection.insertOne({ ...t, _id: new mongoose.Types.ObjectId(id) });
  } else {
    await TENANT_STORE.create(t);
  }
  tenantsMade.push(id);
  return id;
}
const tenantDoc = (id) => C.Tenant.findOne({ _id: id, realmId: REALM_ID }, null).lean();
const botPayments = (t) =>
  (t.rents || []).flatMap((r) => r.payments || []).filter((p) => p.reference === 'Telegram').length;
// the dialogue's RECEIPTS (a closed entry is not one), and its closed entries
const receiptsOf = (t, dialogueId) =>
  (t.botReceipts || []).filter((r) => r.dialogueId === dialogueId && r.closed !== true);
const closedOf = (t, dialogueId) =>
  (t.botReceipts || []).filter((r) => r.dialogueId === dialogueId && r.closed === true);

let msgSeq = 1000;
/** The pending command of one dialogue, as the next order's dialogue will store it. */
async function pendingCommand(
  tenantId,
  { amountCents = 10000, type = 'transfer', term = CURRENT, mode = 'execute', quote = true } = {}
) {
  const preview = await rentManager.previewBotRentPayment(REALM_ID, { tenantId, term, amountCents, type });
  if (!preview.quote) throw new Error(`PREVIEW refused: ${JSON.stringify(preview)}`);
  const dialogueId = `${PREFIX}${crypto.randomUUID()}`;
  const nonce = crypto.randomBytes(9).toString('base64url');
  msgSeq += 2;
  await C.InboxItem.create({
    realmId: REALM_ID,
    source: 'telegram',
    kind: 'voiceCommand',
    status: 'awaiting_confirmation',
    createdDate: new Date(),
    updatedDate: new Date(),
    voiceCommand: {
      intent: 'rentPayment',
      personId: tenantId,
      personName: MARK,
      personConfidence: 1,
      amount: amountCents / 100,
      amountSource: 'text',
      month: Number(String(term).slice(4, 6)),
      year: Number(String(term).slice(0, 4)),
      transcript: [{ text: 'ενοίκιο ΔΟΚΙΜΗ', source: 'text' }],
      telegramFileIds: [],
      telegramMessageIds: [msgSeq],
      decodes: [],
      corrections: 0,
      dialogueId,
      asked: 'confirm',
      nonce,
      confirmationMessageId: msgSeq + 1,
      senderId: 900000001,
      expiresAt: new Date(Date.now() + 10 * 60_000),
      confirmationDelivered: true,
      chatId: '777',
      ...(mode ? { mode } : {}),
      ...(quote ? { quote: preview.quote } : {})
    }
  });
  return { dialogueId, nonce, quote: preview.quote, tenantId };
}
const recordOf = (dialogueId) =>
  C.InboxItem.findOne({ realmId: REALM_ID, kind: 'voiceCommand', 'voiceCommand.dialogueId': dialogueId }).lean();
const at = (t0, ms) => new Date(t0.getTime() + ms);

/** The payment window's save of a month: the stored payments as the window sends them back, changed. */
async function windowSave(tenantId, change, term = CURRENT) {
  const t = await tenantDoc(tenantId);
  const month = t.rents.find((r) => r.term === term);
  const stored = (month.payments || [])
    .filter((p) => Number(p.amount) > 0)
    .map((p) => ({
      amount: p.amount,
      date: p.date,
      type: p.type || 'transfer',
      reference: p.reference || '',
      description: p.description || '',
      promo: p.promo || 0,
      notepromo: p.notepromo || '',
      extracharge: p.extracharge || 0,
      noteextracharge: p.noteextracharge || '',
      allocation: p.allocation || []
    }));
  const payments = change(stored);
  const res = { json: () => {}, status: () => res };
  await rentManager.updateByTerm(
    {
      realm: { _id: REALM_ID },
      headers: {},
      params: { id: tenantId, term: String(term) },
      body: { _id: tenantId, __v: t.__v, payments }
    },
    res
  );
}
const today = () => orgNow().format('DD/MM/YYYY');
const windowPays = (tenantId, amount = 30, term = CURRENT) =>
  windowSave(tenantId, (ps) => [...ps, { amount, date: today(), type: 'cash', reference: 'ΤΑΜΕΙΟ', description: '' }], term);

const SEND_OK = { send: async () => true, notify: async () => {} };

/** A command claimed and RECORDed to its end. */
async function settledCommand(tenantId, opts) {
  const cmd = await pendingCommand(tenantId, opts);
  const t0 = new Date();
  const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-1' }, t0);
  const ran = await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, t0);
  return { ...cmd, t0, ran };
}

// ── the record's new paths ─────────────────────────────────────────────────────────────
describe('the record: every new path is declared (strict mode drops an undeclared one)', () => {
  test('the tenant\'s closed entry survives the tenant\'s schema (W1)', () => {
    const at = new Date('2026-12-02T10:00:00Z');
    const doc = plain(
      new RealTenant({ realmId: REALM_ID, name: MARK, botReceipts: [{ dialogueId: 'd', closed: true, at }] }).toObject()
    );
    expect(doc.botReceipts[0]).toMatchObject({ dialogueId: 'd', closed: true, at });
  });
  test('mode, the quote whole, and every part of the execution survive the schema', async () => {
    const tenantId = await freshTenant();
    const { quote } = await pendingCommand(tenantId);
    const execution = {
      actId: '7001',
      attempt: 'a-1',
      claimedAt: new Date('2026-12-01T10:00:00Z'),
      tries: 2,
      triedAt: new Date('2026-12-01T10:00:20Z'),
      state: 'refused',
      code: 'changed',
      text: 'κείμενο',
      figures: {
        term: CURRENT,
        amountCents: 10000,
        type: 'transfer',
        date: '01/12/2026',
        at: new Date('2026-12-01T10:00:10Z'),
        beforeCents: -40000,
        afterCents: -30000,
        attribution: [{ category: 'rent', lineKey: 'preTax:0', amountCents: 10000 }]
      },
      settledAt: new Date('2026-12-01T10:00:30Z'),
      lookedAt: new Date('2026-12-01T10:01:30Z'),
      told: 'undeliverable',
      toldAt: new Date('2026-12-01T10:01:00Z'),
      tellTries: 10,
      tellTriedAt: new Date('2026-12-01T10:09:00Z'),
      noticed: ['unknown', 'undeliverable']
    };
    const doc = plain(
      new RealInboxItem({
        realmId: REALM_ID,
        source: 'telegram',
        kind: 'voiceCommand',
        status: 'executing',
        voiceCommand: { dialogueId: 'd', mode: 'execute', quote, execution }
      }).toObject()
    );
    expect(doc.status).toBe('executing');
    expect(doc.voiceCommand.mode).toBe('execute');
    expect(doc.voiceCommand.quote).toEqual(quote);
    expect(doc.voiceCommand.execution).toEqual(execution);
    // the stored quote is still the quote PREVIEW sealed
    expect(rentManager._botSealOf(REALM_ID, doc.voiceCommand.quote)).toBe(quote.seal);
  });
});

// ── E1 to E4, row by row of the failure table ─────────────────────────────────────────
describe('must-hold 1 — the claim\'s write throws: the record is pending; the same act claims: one payment', () => {
  test('one fault before the claim\'s write, then the act again', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const t0 = new Date();
    fault('InboxItem.updateOne', 'before', { match: (f, u) => u?.$set?.status === 'executing' });
    const act = { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-1' };
    await expect(engine.claim(REALM_ID, act, t0)).rejects.toThrow('injected fault');
    const pending = await recordOf(cmd.dialogueId);
    expect(pending.status).toBe('awaiting_confirmation');
    expect(pending.voiceCommand.execution).toBeUndefined();
    // a restart changes nothing
    expect(await engine.resume(at(t0, 60_000))).toMatchObject({ taken: 0 });
    const claimed = await engine.claim(REALM_ID, act, at(t0, 1000));
    expect(claimed.state).toBe('claimed');
    expect(await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, at(t0, 1000))).toMatchObject({
      state: 'settled',
      execution: { state: 'recorded' }
    });
    const t = await tenantDoc(tenantId);
    expect(botPayments(t)).toBe(1);
    expect(receiptsOf(t, cmd.dialogueId)).toHaveLength(1);
  });
});

describe('must-hold 2 (W3) — the claim lands, its answer is lost: the same act again at once is `busy`, after the wait it goes on', () => {
  test('one fault after the claim\'s write; the act again at once: busy, nothing written; after 15 s: claimed; the first attempt is stopped', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const t0 = new Date();
    fault('InboxItem.updateOne', 'after', { match: (f, u) => u?.$set?.status === 'executing' });
    const act = { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-1' };
    await expect(engine.claim(REALM_ID, act, t0)).rejects.toThrow('injected fault');
    const landed = await recordOf(cmd.dialogueId);
    expect(landed.status).toBe('executing');
    expect(landed.voiceCommand.execution).toMatchObject({ actId: 'press-1', tries: 0 });
    const first = landed.voiceCommand.execution.attempt;
    // a job in progress: the same act at once, and up to its wait, writes nothing
    expect(await engine.claim(REALM_ID, act, at(t0, 500))).toEqual({ state: 'busy' });
    expect(await engine.claim(REALM_ID, act, at(t0, 14_999))).toEqual({ state: 'busy' });
    expect(await recordOf(cmd.dialogueId)).toEqual(landed);
    const again = await engine.claim(REALM_ID, act, at(t0, 15_000));
    expect(again.state).toBe('claimed');
    expect(again.attempt).not.toBe(first);
    // a worker under the lost answer's attempt writes nothing
    expect(await engine.run(REALM_ID, cmd.dialogueId, first, at(t0, 15_000))).toEqual({ state: 'lost' });
    expect(await engine.run(REALM_ID, cmd.dialogueId, again.attempt, at(t0, 15_100))).toMatchObject({
      state: 'settled',
      execution: { state: 'recorded', actId: 'press-1' }
    });
    const t = await tenantDoc(tenantId);
    expect(botPayments(t)).toBe(1);
    expect(receiptsOf(t, cmd.dialogueId)).toHaveLength(1);
  });

  test('replays of the same act after each failure, the clock held: no try is made before its wait', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const t0 = new Date();
    fault('Tenant.findOneAndUpdate', 'before', { times: 20 });
    const act = { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-1' };
    const claimed = await engine.claim(REALM_ID, act, t0);
    expect(await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, t0)).toEqual({ state: 'retry' });
    const calls = recordCalls();
    for (let i = 0; i < 12; i++) {
      const a = await engine.claim(REALM_ID, act, t0);
      expect(a).toEqual({ state: 'busy' });
    }
    expect(recordCalls()).toBe(calls);
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution.tries).toBe(1);
  });
});

describe('W2 — the same act is held to the same conditions as its first claim', () => {
  test.each([
    ['another nonce', () => ({ nonce: 'AAAAAAAAAAAA' })],
    ['a nonce of another length', () => ({ nonce: 'BBBBBBBBBBBBBBBBBBBB' })]
  ])('%s: `gone`, the executing record byte for byte unchanged', async (_, change) => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const t0 = new Date();
    const act = { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-1' };
    expect((await engine.claim(REALM_ID, act, t0)).state).toBe('claimed');
    const before = await recordOf(cmd.dialogueId);
    // even when its job would be due
    expect(await engine.claim(REALM_ID, { ...act, ...change(cmd) }, at(t0, 60_000))).toEqual({ state: 'gone' });
    expect(await recordOf(cmd.dialogueId)).toEqual(before);
  });
});

describe('must-hold 3 — RECORD throws before its write', () => {
  test.each([1, 3])('%i time(s): `executing`, no receipt; RESUME records, after its waits', async (n) => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const t0 = new Date();
    fault('Tenant.findOneAndUpdate', 'before', { times: n });
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'm-55' }, t0);
    expect(await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, t0)).toEqual({ state: 'retry' });
    let r = await recordOf(cmd.dialogueId);
    expect(r.status).toBe('executing');
    expect(r.voiceCommand.execution.tries).toBe(1);
    expect(receiptsOf(await tenantDoc(tenantId), cmd.dialogueId)).toHaveLength(0);
    // the waits between tries: 5 s, 15 s
    let now = t0;
    const waits = [5_000, 15_000, 30_000];
    for (let i = 1; i <= n; i++) {
      const wait = waits[i - 1];
      expect(await engine.resume(at(now, wait - 1))).toMatchObject({ taken: 0 });
      now = at(now, wait);
      const pass = await engine.resume(now);
      expect(pass.taken).toBe(1);
      expect(pass[i < n ? 'retry' : 'settled']).toBe(1);
    }
    r = await recordOf(cmd.dialogueId);
    expect(r.status).toBe('validated');
    expect(r.voiceCommand.execution).toMatchObject({ state: 'recorded', tries: n, told: 'no' });
    const t = await tenantDoc(tenantId);
    expect(botPayments(t)).toBe(1);
    expect(receiptsOf(t, cmd.dialogueId)).toHaveLength(1);
  });

  test('a payment made in the window meanwhile: settled `refused` `changed`, nothing recorded by the bot', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const t0 = new Date();
    fault('Tenant.findOneAndUpdate', 'before');
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'm-55' }, t0);
    expect(await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, t0)).toEqual({ state: 'retry' });
    await windowPays(tenantId, 50);
    expect(await engine.resume(at(t0, 5_000))).toMatchObject({ taken: 1, settled: 1 });
    const r = await recordOf(cmd.dialogueId);
    expect(r.status).toBe('validated');
    expect(r.voiceCommand.execution).toMatchObject({
      state: 'refused',
      code: 'changed',
      text: 'Δεν καταχωρήθηκε: τα στοιχεία άλλαξαν από την επιβεβαίωση. Στείλτε ξανά την εντολή.'
    });
    expect(r.voiceCommand.execution.figures).toBeUndefined();
    const t = await tenantDoc(tenantId);
    expect(botPayments(t)).toBe(0);
    expect(receiptsOf(t, cmd.dialogueId)).toHaveLength(0);
    // W1: the refusal was settled only after the dialogue was closed on the tenant
    expect(closedOf(t, cmd.dialogueId)).toHaveLength(1);
    // an END: nothing more is tried
    const calls = recordCalls();
    await engine.resume(at(t0, 3_600_000));
    expect(recordCalls()).toBe(calls);
  });
});

describe('must-hold 4 — RECORD\'s write lands and its answer is lost', () => {
  test('`executing` with the receipt; RESUME: `already`, settled with the ORIGINAL receipt\'s figures; one payment', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId, { amountCents: 10000 });
    const t0 = new Date();
    fault('Tenant.findOneAndUpdate', 'after');
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'm-56' }, t0);
    expect(await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, t0)).toEqual({ state: 'retry' });
    expect((await recordOf(cmd.dialogueId)).status).toBe('executing');
    const [receipt] = receiptsOf(await tenantDoc(tenantId), cmd.dialogueId);
    expect(receipt).toMatchObject({ amountCents: 10000, beforeCents: cmd.quote.beforeCents, afterCents: cmd.quote.afterCents });
    // the month changes meanwhile: what is told is still what the bot did
    await windowPays(tenantId, 30);
    expect(await engine.resume(at(t0, 5_000))).toMatchObject({ taken: 1, settled: 1 });
    const r = await recordOf(cmd.dialogueId);
    expect(r.voiceCommand.execution.state).toBe('already');
    expect(r.voiceCommand.execution.figures).toEqual({
      term: receipt.term,
      amountCents: receipt.amountCents,
      type: receipt.type,
      date: receipt.date,
      at: receipt.at,
      beforeCents: receipt.beforeCents,
      afterCents: receipt.afterCents,
      attribution: receipt.attribution.map(({ category, lineKey, amountCents }) => ({ category, lineKey, amountCents }))
    });
    const t = await tenantDoc(tenantId);
    expect(botPayments(t)).toBe(1);
    expect(receiptsOf(t, cmd.dialogueId)).toHaveLength(1);
  });
});

describe('must-hold 5 — SETTLE\'s write throws', () => {
  const isSettle = (f, u) => u?.$set?.status === 'validated';
  test('before it lands: `executing`, the receipt there; RESUME after 15 s: `already`, settled; one payment', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const t0 = new Date();
    fault('InboxItem.updateOne', 'before', { match: isSettle });
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'm-57' }, t0);
    expect(await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, t0)).toEqual({ state: 'retry' });
    expect((await recordOf(cmd.dialogueId)).status).toBe('executing');
    expect(await engine.resume(at(t0, 14_999))).toMatchObject({ taken: 0 });
    expect(await engine.resume(at(t0, 15_000))).toMatchObject({ taken: 1, settled: 1 });
    const r = await recordOf(cmd.dialogueId);
    expect(r.voiceCommand.execution).toMatchObject({ state: 'already', told: 'no', tries: 0 });
    const t = await tenantDoc(tenantId);
    expect(botPayments(t)).toBe(1);
    expect(receiptsOf(t, cmd.dialogueId)).toHaveLength(1);
  });

  test('after it lands (its answer lost): settled `recorded`; RESUME has nothing to do; one payment', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const t0 = new Date();
    fault('InboxItem.updateOne', 'after', { match: isSettle });
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'm-57' }, t0);
    expect(await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, t0)).toEqual({ state: 'retry' });
    const calls = recordCalls();
    expect(await engine.resume(at(t0, 60_000))).toMatchObject({ taken: 0 });
    expect(recordCalls()).toBe(calls);
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution.state).toBe('recorded');
    expect(botPayments(await tenantDoc(tenantId))).toBe(1);
  });
});

describe('must-hold 6 — two workers on one claim: exactly one settles, the other answers `lost`', () => {
  // where the first worker is slow, and whether the takeover's own write waits for it
  const variants = [
    { name: 'slow at its first read', at: 'Realm.findOne', phase: 'before' },
    { name: 'slow before its write', at: 'Tenant.findOneAndUpdate', phase: 'before' },
    { name: 'slow after its write landed', at: 'Tenant.findOneAndUpdate', phase: 'after' },
    { name: 'both slow before the write, the first released first', at: 'Tenant.findOneAndUpdate', phase: 'before', second: true }
  ];
  const runs = Array.from({ length: 10 }, (_, i) => [i + 1, variants[i % variants.length]]);
  test.each(runs)('run %i: %o', async (_, v) => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId, { amountCents: 5000 + 100 * Number(_) });
    const t0 = new Date();
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-9' }, t0);
    expect(claimed.state).toBe('claimed');
    const first = pause();
    fault(v.at, v.phase, { hold: first.hold });
    const slow = engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, t0);
    // the first worker gets there (and is held), or the test fails now rather than waits
    expect(await Promise.race([first.reached.then(() => 'held'), slow.then((a) => a.state)])).toBe('held');
    let takeover;
    if (v.second) {
      const second = pause();
      fault(v.at, v.phase, { hold: second.hold });
      takeover = engine.resume(at(t0, 16_000));
      expect(await Promise.race([second.reached.then(() => 'held'), takeover.then(() => 'done')])).toBe('held');
      first.release();
      expect(await slow).toEqual({ state: 'lost' });
      second.release();
      expect(await takeover).toMatchObject({ taken: 1, settled: 1 });
    } else {
      takeover = await engine.resume(at(t0, 16_000));
      expect(takeover).toMatchObject({ taken: 1, settled: 1 });
      first.release();
      expect(await slow).toEqual({ state: 'lost' });
    }
    const r = await recordOf(cmd.dialogueId);
    expect(r.status).toBe('validated');
    expect(['recorded', 'already']).toContain(r.voiceCommand.execution.state);
    const t = await tenantDoc(tenantId);
    expect(botPayments(t)).toBe(1);
    expect(receiptsOf(t, cmd.dialogueId)).toHaveLength(1);
  });
});

describe('must-hold 7 — `send` fails: told stays `no`, tried again with the spacing', () => {
  test('the third try succeeds: told `yes`, no notice', async () => {
    const tenantId = await freshTenant();
    const { dialogueId, ran } = await settledCommand(tenantId);
    expect(ran.state).toBe('settled');
    const t0 = new Date();
    const sent = [];
    let failures = 2;
    const notify = jest.fn();
    const send = async (rec) => {
      sent.push(rec.voiceCommand.execution.state);
      if (failures-- > 0) throw new Error('Telegram refused');
      return true;
    };
    expect(await engine.tell(t0, { send, notify })).toMatchObject({ failed: 1 });
    expect((await recordOf(dialogueId)).voiceCommand.execution).toMatchObject({ told: 'no', tellTries: 1 });
    // 10 s, then 30 s
    expect(await engine.tell(at(t0, 9_999), { send, notify })).toMatchObject({ told: 0, failed: 0 });
    expect(await engine.tell(at(t0, 10_000), { send, notify })).toMatchObject({ failed: 1 });
    expect(await engine.tell(at(t0, 39_999), { send, notify })).toMatchObject({ told: 0, failed: 0 });
    expect(await engine.tell(at(t0, 40_000), { send, notify })).toMatchObject({ told: 1 });
    expect(sent).toEqual(['recorded', 'recorded', 'recorded']);
    expect((await recordOf(dialogueId)).voiceCommand.execution).toMatchObject({ told: 'yes', tellTries: 2 });
    await engine.tell(at(t0, 3_600_000), { send, notify });
    expect(sent).toHaveLength(3);
    expect(notify).not.toHaveBeenCalled();
  });

  test('ten failures: `undeliverable` and ONE notice', async () => {
    const tenantId = await freshTenant();
    const { dialogueId } = await settledCommand(tenantId);
    const notify = jest.fn(async () => {});
    const send = jest.fn(async () => false);
    let now = new Date();
    for (let i = 0; i < 10; i++) {
      await engine.tell(now, { send, notify });
      now = at(now, 60_000);
    }
    expect(send).toHaveBeenCalledTimes(10);
    const r = await recordOf(dialogueId);
    expect(r.voiceCommand.execution).toMatchObject({ told: 'undeliverable', tellTries: 10, noticed: ['undeliverable'] });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][1]).toBe('undeliverable');
    expect(notify.mock.calls[0][0].voiceCommand.dialogueId).toBe(dialogueId);
    for (let i = 0; i < 3; i++) await engine.tell(at(now, i * 3_600_000), { send, notify });
    expect(send).toHaveBeenCalledTimes(10);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  test('a notice that throws is asked again, then given once', async () => {
    const tenantId = await freshTenant();
    const { dialogueId } = await settledCommand(tenantId);
    let now = new Date();
    for (let i = 0; i < 10; i++) {
      await engine.tell(now, { send: async () => false, notify: async () => { throw new Error('bell down'); } });
      now = at(now, 60_000);
    }
    expect((await recordOf(dialogueId)).voiceCommand.execution.noticed || []).toEqual([]);
    const notify = jest.fn(async () => {});
    await engine.tell(now, { send: async () => true, notify });
    await engine.tell(at(now, 1), { send: async () => true, notify });
    expect(notify).toHaveBeenCalledTimes(1);
  });
});

describe('must-hold 8 (W1) — ten failed tries: closed on the tenant → `refused failed`; the close failing too → `unknown`, told, ONE notice', () => {
  const WAITS = [5_000, 15_000, 30_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000];
  const isClose = (f, u) => u?.$push?.botReceipts?.closed === true;
  async function tenThrows(tenantId, { lastLands = false, closeFails = false } = {}) {
    const cmd = await pendingCommand(tenantId);
    let now = new Date();
    fault('Tenant.findOneAndUpdate', 'before', { times: lastLands ? 9 : 10 });
    if (lastLands) fault('Tenant.findOneAndUpdate', 'after');
    if (closeFails) fault('Tenant.updateOne', 'before', { times: 1000, match: isClose });
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-3' }, now);
    const before = recordCalls();
    expect(await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, now)).toEqual({ state: 'retry' });
    for (const wait of WAITS) {
      expect(await engine.resume(at(now, wait - 1))).toMatchObject({ taken: 0 });
      now = at(now, wait);
      await engine.resume(now);
    }
    expect(recordCalls() - before).toBe(10);
    const r = await recordOf(cmd.dialogueId);
    expect(r.status).toBe('validated');
    const state = lastLands ? 'already' : closeFails ? 'unknown' : 'refused';
    expect(r.voiceCommand.execution).toMatchObject({ state, tries: 10, told: 'no' });
    return { ...cmd, now, before };
  }
  // the write of an earlier try that the database applies late (its answer was an error):
  // the same writer, called once more from here
  const lateWrite = (cmd) => rentManager.recordBotRentPayment(REALM_ID, { dialogueId: cmd.dialogueId, quote: cmd.quote });

  test('ten failures, the close written: `refused` `failed`, closed on the tenant, told, no notice; RECORD never again', async () => {
    const tenantId = await freshTenant();
    const { dialogueId, now, before } = await tenThrows(tenantId);
    const r = await recordOf(dialogueId);
    expect(r.voiceCommand.execution.code).toBe('failed');
    expect(r.voiceCommand.execution.text).toBeUndefined();
    const t = await tenantDoc(tenantId);
    expect(closedOf(t, dialogueId)).toHaveLength(1);
    expect(botPayments(t)).toBe(0);
    const send = jest.fn(async () => true);
    const notify = jest.fn(async () => {});
    await engine.tell(now, { send, notify });
    expect(send.mock.calls.map(([rec]) => rec.voiceCommand.execution.state)).toEqual(['refused']);
    expect(notify).not.toHaveBeenCalled();
    // a payment can no longer happen: RECORD of its quote answers `changed`
    expect(await lateWrite({ dialogueId, quote: r.voiceCommand.quote })).toMatchObject({ state: 'refused', code: 'changed' });
    expect(botPayments(await tenantDoc(tenantId))).toBe(0);
    for (const h of [1, 25, 49]) await engine.resume(at(now, h * 3_600_000));
    // the late RECORD stopped at its first look (the closed entry), before any computation
    expect(recordCalls() - before).toBe(10);
  });

  test('the close failing too, no receipt ever: still `unknown` after 24 hours and after 48; RECORD called ten times and never again', async () => {
    const tenantId = await freshTenant();
    const { dialogueId, now, before } = await tenThrows(tenantId, { closeFails: true });
    const send = jest.fn(async () => true);
    const notify = jest.fn(async () => {});
    await engine.tell(now, { send, notify });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].voiceCommand.execution.state).toBe('unknown');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][1]).toBe('unknown');
    for (const h of [1, 23, 24, 25, 48, 49]) {
      await engine.resume(at(now, h * 3_600_000));
      await engine.tell(at(now, h * 3_600_000), { send, notify });
      const r = await recordOf(dialogueId);
      expect(r.voiceCommand.execution.state).toBe('unknown');
    }
    expect(recordCalls() - before).toBe(10);
    expect(send).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(botPayments(await tenantDoc(tenantId))).toBe(0);
  });

  test('a receipt that appears within 24 hours: `recorded`, told again; ONE notice; one payment', async () => {
    const tenantId = await freshTenant();
    const cmd = await tenThrows(tenantId, { closeFails: true });
    const told = [];
    const send = async (rec) => {
      told.push(rec.voiceCommand.execution.state);
      return true;
    };
    const notify = jest.fn(async () => {});
    await engine.tell(cmd.now, { send, notify });
    expect(await lateWrite(cmd)).toMatchObject({ state: 'recorded' });
    expect(await engine.resume(at(cmd.now, 2 * 3_600_000))).toMatchObject({ found: 1 });
    let r = await recordOf(cmd.dialogueId);
    const [receipt] = receiptsOf(await tenantDoc(tenantId), cmd.dialogueId);
    expect(r.voiceCommand.execution).toMatchObject({
      state: 'recorded',
      told: 'no',
      figures: { amountCents: receipt.amountCents, beforeCents: receipt.beforeCents, afterCents: receipt.afterCents }
    });
    await engine.tell(at(cmd.now, 2 * 3_600_000 + 1), { send, notify });
    expect(told).toEqual(['unknown', 'recorded']);
    expect(notify).toHaveBeenCalledTimes(1);
    r = await recordOf(cmd.dialogueId);
    expect(r.voiceCommand.execution).toMatchObject({ state: 'recorded', told: 'yes' });
    // ten RECORDs by the engine, and the late write
    expect(recordCalls() - cmd.before).toBe(11);
    await engine.resume(at(cmd.now, 30 * 3_600_000));
    expect(recordCalls() - cmd.before).toBe(11);
    expect(botPayments(await tenantDoc(tenantId))).toBe(1);
  });

  test('the tenth write landed: the close finds the payment, `already`, no `unknown` told or noticed', async () => {
    const tenantId = await freshTenant();
    const { dialogueId, now } = await tenThrows(tenantId, { lastLands: true });
    const send = jest.fn(async () => true);
    const notify = jest.fn(async () => {});
    await engine.tell(now, { send, notify });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0].voiceCommand.execution.state).toBe('already');
    expect(notify).not.toHaveBeenCalled();
    expect(receiptsOf(await tenantDoc(tenantId), dialogueId)).toHaveLength(1);
    expect(botPayments(await tenantDoc(tenantId))).toBe(1);
  });

  test('V1: a receipt that appears only after 24 hours is found too (no end in time): `recorded`', async () => {
    const tenantId = await freshTenant();
    const cmd = await tenThrows(tenantId, { closeFails: true });
    await lateWrite(cmd);
    expect(await engine.resume(at(cmd.now, 24 * 3_600_000 + 1))).toMatchObject({ found: 1 });
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution.state).toBe('recorded');
  });

  test('an outcome rewritten while it was being told is told again (the mark is of what was told)', async () => {
    const tenantId = await freshTenant();
    const cmd = await tenThrows(tenantId, { closeFails: true });
    await lateWrite(cmd);
    const told = [];
    const send = async (rec) => {
      told.push(rec.voiceCommand.execution.state);
      // RESUME finds the receipt while Telegram is being asked
      if (told.length === 1) await engine.resume(at(cmd.now, 60_000));
      return true;
    };
    await engine.tell(cmd.now, { send, notify: async () => {} });
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution).toMatchObject({ state: 'recorded', told: 'no' });
    await engine.tell(at(cmd.now, 61_000), { send, notify: async () => {} });
    expect(told).toEqual(['unknown', 'recorded']);
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution.told).toBe('yes');
  });
});

describe('must-hold 9 — another act and the same act around the settle', () => {
  test('another act while `executing` → busy; after the settle → gone; the same act → done; nothing written', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const t0 = new Date();
    const mine = { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-A' };
    const other = { ...mine, actId: 'msg-77' };
    const claimed = await engine.claim(REALM_ID, mine, t0);
    let before = await recordOf(cmd.dialogueId);
    expect(await engine.claim(REALM_ID, other, at(t0, 100))).toEqual({ state: 'busy' });
    // and when the job would be due: another act never goes on with it
    expect(await engine.claim(REALM_ID, other, at(t0, 60_000))).toEqual({ state: 'busy' });
    expect(await recordOf(cmd.dialogueId)).toEqual(before);
    await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, at(t0, 200));
    before = await recordOf(cmd.dialogueId);
    expect(await engine.claim(REALM_ID, other, at(t0, 300))).toEqual({ state: 'gone' });
    const done = await engine.claim(REALM_ID, mine, at(t0, 400));
    expect(done.state).toBe('done');
    expect(done.execution).toEqual(before.voiceCommand.execution);
    expect(done.execution.state).toBe('recorded');
    expect(await recordOf(cmd.dialogueId)).toEqual(before);
    expect(botPayments(await tenantDoc(tenantId))).toBe(1);
  });
});

describe('must-hold 10 — not a pending command in EXECUTE mode with a quote: `gone`, RECORD never called', () => {
  test.each([
    ['a rehearsal record', { mode: null }, {}],
    ['a record without a quote', { quote: false }, {}],
    ['another organisation\'s id', {}, { realm: '64b0000000000000000000ff' }],
    ['another nonce', {}, { nonce: 'AAAAAAAAAAAA' }]
  ])('%s', async (_, opts, act) => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId, opts);
    const before = await recordOf(cmd.dialogueId);
    const calls = recordCalls();
    const t0 = new Date();
    const answer = await engine.claim(
      act.realm || REALM_ID,
      { dialogueId: cmd.dialogueId, nonce: act.nonce || cmd.nonce, actId: 'press-1' },
      t0
    );
    expect(answer).toEqual({ state: 'gone' });
    await engine.resume(at(t0, 3_600_000));
    await engine.tell(at(t0, 3_600_000), SEND_OK);
    expect(recordCalls()).toBe(calls);
    expect(await recordOf(cmd.dialogueId)).toEqual(before);
    expect(botPayments(await tenantDoc(tenantId))).toBe(0);
  });
});

describe('the waits of RESUME are computed from the record', () => {
  test('a claim nobody ran is taken over 15 s after it, not before', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const t0 = new Date();
    await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-1' }, t0);
    expect(await engine.resume(at(t0, 14_999))).toMatchObject({ taken: 0 });
    expect((await recordOf(cmd.dialogueId)).status).toBe('executing');
    expect(await engine.resume(at(t0, 15_000))).toMatchObject({ taken: 1, settled: 1 });
    expect(botPayments(await tenantDoc(tenantId))).toBe(1);
  });

  test('a takeover\'s write that fails leaves the record to the next pass', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const t0 = new Date();
    await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-1' }, t0);
    fault('InboxItem.updateOne', 'after', { match: (f, u) => !!u?.$set?.['voiceCommand.execution.attempt'] });
    expect(await engine.resume(at(t0, 15_000))).toMatchObject({ taken: 0 });
    expect((await recordOf(cmd.dialogueId)).status).toBe('executing');
    expect(await engine.resume(at(t0, 30_000))).toMatchObject({ taken: 1, settled: 1 });
    expect(botPayments(await tenantDoc(tenantId))).toBe(1);
  });
});

// ── FIX-1 (after the review) ───────────────────────────────────────────────────────────────────
const CHANGED_TEXT = 'Δεν καταχωρήθηκε: τα στοιχεία άλλαξαν από την επιβεβαίωση. Στείλτε ξανά την εντολή.';
const isClose = (f, u) => u?.$push?.botReceipts?.closed === true;
const ledgerOf = (t) => {
  const { botReceipts: _receipts, ...rest } = t;
  return rest;
};

describe('W1a/b — closeBotDialogue: the dialogue\'s fate is decided on the tenant, paid or closed', () => {
  const close = (cmd, dialogueId = cmd.dialogueId, quote = cmd.quote) =>
    rentManager.closeBotDialogue(REALM_ID, { dialogueId, quote });
  const record = (cmd) => rentManager.recordBotRentPayment(REALM_ID, { dialogueId: cmd.dialogueId, quote: cmd.quote });

  test('closed: ONE entry {dialogueId, closed, at}; nothing else of the tenant written, not the version; again: closed, still one', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const before = await tenantDoc(tenantId);
    expect(await close(cmd)).toEqual({ state: 'closed' });
    const after = await tenantDoc(tenantId);
    expect(ledgerOf(after)).toEqual(ledgerOf(before));
    expect(closedOf(after, cmd.dialogueId)).toHaveLength(1);
    expect(closedOf(after, cmd.dialogueId)[0]).toMatchObject({ dialogueId: cmd.dialogueId, closed: true });
    expect(isDate(closedOf(after, cmd.dialogueId)[0].at)).toBe(true);
    expect(await close(cmd)).toEqual({ state: 'closed' });
    expect(await tenantDoc(tenantId)).toEqual(after);
  });

  test('RECORD after a close: `refused` `changed`, nothing written', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    await close(cmd);
    const before = await tenantDoc(tenantId);
    expect(await record(cmd)).toEqual({ state: 'refused', code: 'changed', text: CHANGED_TEXT });
    expect(await tenantDoc(tenantId)).toEqual(before);
    expect(botPayments(before)).toBe(0);
  });

  test('a close after a payment: `paid` with the receipt, nothing written', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const paid = await record(cmd);
    expect(paid.state).toBe('recorded');
    const before = await tenantDoc(tenantId);
    const answer = await close(cmd);
    expect(answer.state).toBe('paid');
    expect(answer.receipt).toEqual(receiptsOf(before, cmd.dialogueId)[0]);
    expect(await tenantDoc(tenantId)).toEqual(before);
  });

  test('a quote that does not verify, or the dialogue\'s entry on ANOTHER tenant: `refused` `quote`, nothing written', async () => {
    const a = await freshTenant();
    const b = await freshTenant();
    const onA = await pendingCommand(a);
    const onB = await pendingCommand(b);
    expect((await record(onB)).state).toBe('recorded');
    const before = await tenantDoc(a);
    expect(await close(onA, onA.dialogueId, { ...onA.quote, amountCents: onA.quote.amountCents + 1 })).toMatchObject({
      state: 'refused',
      code: 'quote'
    });
    expect(await close(onA, onB.dialogueId)).toMatchObject({ state: 'refused', code: 'quote' });
    expect(await tenantDoc(a)).toEqual(before);
  });

  test('ten closes at once: one entry', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const answers = await Promise.all(Array.from({ length: 10 }, () => close(cmd)));
    expect(answers).toEqual(Array(10).fill({ state: 'closed' }));
    expect(closedOf(await tenantDoc(tenantId), cmd.dialogueId)).toHaveLength(1);
  });

  test.each(Array.from({ length: 10 }, (_, i) => [i + 1]))('a close and a RECORD at once, run %i: exactly one of the payment or the closed entry', async (n) => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId, { amountCents: 1000 + n });
    const [closed, recorded] =
      n % 2 ? await Promise.all([close(cmd), record(cmd)]) : (await Promise.all([record(cmd), close(cmd)])).reverse();
    const t = await tenantDoc(tenantId);
    const paid = receiptsOf(t, cmd.dialogueId).length;
    expect(paid + closedOf(t, cmd.dialogueId).length).toBe(1);
    expect(botPayments(t)).toBe(paid);
    expect(closed.state).toBe(paid ? 'paid' : 'closed');
    expect(recorded.state).toBe(paid ? 'recorded' : 'refused');
  });

  test('PREVIEW after a close of ANOTHER dialogue on the tenant: the same quote; the closed entry is no receipt', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const ask = { tenantId, term: CURRENT, amountCents: 10000, type: 'transfer' };
    const first = await rentManager.previewBotRentPayment(REALM_ID, ask);
    await close(cmd, `${PREFIX}other`);
    expect(await rentManager.previewBotRentPayment(REALM_ID, ask)).toEqual(first);
    // the closed entry is no recent receipt of the month
    expect(first.quote.recentReceipts).toEqual([]);
  });
});

describe('W1c/d — a worker held while another goes on: never a payment under `refused`', () => {
  // the quote was made, and the first worker computed its payment, the day before. Both days
  // lie in the month the test asks for (CURRENT): the 15th and the 16th of it, at noon. From the
  // real «now», on the 1st of a month «the day before» was last month, and PREVIEW rightly
  // refused the month that had not begun yet (NEWYEAR, 01/01/2027).
  const DAY = 24 * 3_600_000;
  const yesterday = () =>
    jest.useFakeTimers({
      now: m0.clone().add(14, 'days').add(12, 'hours').valueOf(),
      doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance']
    });
  afterEach(() => jest.useRealTimers());

  test.each(Array.from({ length: 10 }, (_, i) => [i + 1]))('A held before the ledger\'s write, the day changed for B: B closes first → `refused`; A\'s write changes nothing, A `lost` (run %i)', async (n) => {
    const tenantId = await freshTenant();
    yesterday();
    const cmd = await pendingCommand(tenantId, { amountCents: 2000 + n });
    const t0 = new Date();
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-A' }, t0);
    const held = pause();
    fault('Tenant.findOneAndUpdate', 'before', { hold: held.hold });
    const a = engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, t0);
    expect(await Promise.race([held.reached.then(() => 'held'), a.then((x) => x.state)])).toBe('held');
    jest.setSystemTime(Date.now() + DAY);
    const before = await tenantDoc(tenantId);
    expect(await engine.resume(at(t0, 16_000))).toMatchObject({ taken: 1, settled: 1 });
    held.release();
    expect(await a).toEqual({ state: 'lost' });
    const r = await recordOf(cmd.dialogueId);
    expect(r.voiceCommand.execution).toMatchObject({ state: 'refused', code: 'changed' });
    const t = await tenantDoc(tenantId);
    expect(ledgerOf(t)).toEqual(ledgerOf(before));
    expect(botPayments(t)).toBe(0);
    expect(closedOf(t, cmd.dialogueId)).toHaveLength(1);
  });

  test.each(Array.from({ length: 10 }, (_, i) => [i + 1]))('A held before the ledger\'s write, the day changed for B: A\'s write lands first → B\'s close answers `paid` → `already` (run %i)', async (n) => {
    const tenantId = await freshTenant();
    yesterday();
    const cmd = await pendingCommand(tenantId, { amountCents: 3000 + n });
    const t0 = new Date();
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-A' }, t0);
    const heldA = pause();
    fault('Tenant.findOneAndUpdate', 'before', { hold: heldA.hold });
    const a = engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, t0);
    expect(await Promise.race([heldA.reached.then(() => 'held'), a.then((x) => x.state)])).toBe('held');
    jest.setSystemTime(Date.now() + DAY);
    const heldB = pause();
    fault('Tenant.updateOne', 'before', { match: isClose, hold: heldB.hold });
    const b = engine.resume(at(t0, 16_000));
    expect(await Promise.race([heldB.reached.then(() => 'held'), b.then(() => 'done')])).toBe('held');
    heldA.release();
    expect(await a).toEqual({ state: 'lost' });
    heldB.release();
    expect(await b).toMatchObject({ taken: 1, settled: 1 });
    const r = await recordOf(cmd.dialogueId);
    expect(r.voiceCommand.execution.state).toBe('already');
    const t = await tenantDoc(tenantId);
    expect(botPayments(t)).toBe(1);
    expect(receiptsOf(t, cmd.dialogueId)).toHaveLength(1);
    expect(closedOf(t, cmd.dialogueId)).toHaveLength(0);
    expect(r.voiceCommand.execution.figures.amountCents).toBe(3000 + n);
  });

  test.each([['before', 'its first read'], ['after', 'just after its first read']])('A held %s (%s), B through ten failures: B closes → `refused failed`; A released: no payment', async (phase) => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    let now = new Date();
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-A' }, now);
    const held = pause();
    fault('InboxItem.findOne', phase, {
      match: (q) => q?.['voiceCommand.execution.attempt'] === claimed.attempt,
      hold: held.hold
    });
    const a = engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, now);
    expect(await Promise.race([held.reached.then(() => 'held'), a.then((x) => x.state)])).toBe('held');
    fault('Tenant.findOneAndUpdate', 'before', { times: 10 });
    now = at(now, 15_000);
    await engine.resume(now);
    for (const wait of [5_000, 15_000, 30_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000]) {
      now = at(now, wait);
      await engine.resume(now);
    }
    const r = await recordOf(cmd.dialogueId);
    expect(r.voiceCommand.execution).toMatchObject({ state: 'refused', code: 'failed', tries: 10 });
    const calls = recordCalls();
    held.release();
    const answer = await a;
    expect(answer.state).toBe('lost');
    if (phase === 'before') expect(recordCalls()).toBe(calls);
    const t = await tenantDoc(tenantId);
    expect(botPayments(t)).toBe(0);
    expect(closedOf(t, cmd.dialogueId)).toHaveLength(1);
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution.state).toBe('refused');
  });

  test('the close of a refusal throws: one try counted, RECORD again later is safe; then closed → `refused`', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    const t0 = new Date();
    await windowPays(tenantId, 20);
    fault('Tenant.updateOne', 'before', { match: isClose });
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-1' }, t0);
    expect(await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, t0)).toEqual({ state: 'retry' });
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution).toMatchObject({ tries: 1 });
    expect(closedOf(await tenantDoc(tenantId), cmd.dialogueId)).toHaveLength(0);
    expect(await engine.resume(at(t0, 5_000))).toMatchObject({ taken: 1, settled: 1 });
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution).toMatchObject({ state: 'refused', code: 'changed' });
    expect(closedOf(await tenantDoc(tenantId), cmd.dialogueId)).toHaveLength(1);
  });
});

describe('W4 — a job goes on from the record as the takeover wrote it', () => {
  test('RESUME read `tries: 9` and is held; the running worker fails its tenth and its settle: no eleventh RECORD, whoever continues', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    let now = new Date();
    fault('Tenant.findOneAndUpdate', 'before', { times: 10 });
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-1' }, now);
    const before = recordCalls();
    await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, now);
    for (const wait of [5_000, 15_000, 30_000, 60_000, 60_000, 60_000, 60_000, 60_000]) {
      now = at(now, wait);
      await engine.resume(now);
    }
    const nine = await recordOf(cmd.dialogueId);
    expect(nine.voiceCommand.execution.tries).toBe(9);
    // RESUME, its job due, held at its takeover
    const held = pause();
    fault('InboxItem.updateOne', 'before', {
      match: (f, u) => !!u?.$set?.['voiceCommand.execution.attempt'] && !u?.$inc,
      hold: held.hold
    });
    const late = engine.resume(at(now, 60_000));
    expect(await Promise.race([held.reached.then(() => 'held'), late.then(() => 'done')])).toBe('held');
    // the running worker: its tenth try fails, the close is written, its settle's write fails
    fault('InboxItem.updateOne', 'before', { match: (f, u) => u?.$set?.status === 'validated' });
    expect(await engine.run(REALM_ID, cmd.dialogueId, nine.voiceCommand.execution.attempt, at(now, 60_000))).toEqual({ state: 'retry' });
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution.tries).toBe(10);
    held.release();
    await late;
    await engine.resume(at(now, 10 * 60_000));
    expect(recordCalls() - before).toBe(10);
    const r = await recordOf(cmd.dialogueId);
    expect(r.voiceCommand.execution).toMatchObject({ state: 'refused', code: 'failed', tries: 10 });
    expect(botPayments(await tenantDoc(tenantId))).toBe(0);
  });
});

describe('W6 — the settle and the telling', () => {
  test('the settle writes `outcome: validated`, and answers the execution as stored', async () => {
    const tenantId = await freshTenant();
    const { dialogueId, ran } = await settledCommand(tenantId);
    const r = await recordOf(dialogueId);
    expect(r.voiceCommand.outcome).toBe('validated');
    expect(ran.execution).toEqual(r.voiceCommand.execution);
  });

  test('TELL counts only a write that matched (two passes at once: one counts it)', async () => {
    const tenantId = await freshTenant();
    const { dialogueId } = await settledCommand(tenantId);
    const now = new Date();
    let inner;
    const send = async () => {
      if (!inner) inner = engine.tell(now, { send: async () => true, notify: async () => {} });
      await inner;
      return true;
    };
    const outer = await engine.tell(now, { send, notify: async () => {} });
    expect((await inner).told + outer.told).toBe(1);
    expect((await recordOf(dialogueId)).voiceCommand.execution.told).toBe('yes');
  });
});
// ── FIX-2: an `unknown` is resolved by the close ──────────────────────────────────────────────────────────
describe('V2 — an `unknown` never stays: RESUME resolves it by the close', () => {
  const TRIES = [5_000, 15_000, 30_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000];
  /**
   * The review's order: A is held after its last read and before the ledger call; B fails ten
   * ledger calls AND its close throws, so B stores `unknown` with nothing on the tenant; then
   * the database recovers (the faults end).
   */
  async function heldWhileUnknown(n) {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId, { amountCents: 4000 + n });
    let now = new Date();
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-A' }, now);
    const held = pause();
    fault('InboxItem.findOne', 'after', {
      match: (q) => q?.['voiceCommand.execution.attempt'] === claimed.attempt,
      hold: held.hold
    });
    const a = engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, now);
    expect(await Promise.race([held.reached.then(() => 'held'), a.then((x) => x.state)])).toBe('held');
    fault('Tenant.findOneAndUpdate', 'before', { times: 10 });
    fault('Tenant.updateOne', 'before', { times: 1, match: isClose });
    now = at(now, 15_000);
    await engine.resume(now);
    for (const wait of TRIES) {
      now = at(now, wait);
      await engine.resume(now);
    }
    const r = await recordOf(cmd.dialogueId);
    expect(r.voiceCommand.execution).toMatchObject({ state: 'unknown', tries: 10 });
    const t = await tenantDoc(tenantId);
    expect(t.botReceipts || []).toEqual([]);
    FAULTS.length = 0;
    return { cmd, tenantId, a, held, now };
  }
  const telling = () => {
    const told = [];
    return { told, send: async (rec) => told.push(rec.voiceCommand.execution.state) > 0, notify: async () => {} };
  };

  test.each(Array.from({ length: 10 }, (_, i) => [i + 1]))('a. A released FIRST: its payment lands; the next RESUME → `recorded` with the receipt\'s figures; told twice; ONE payment (run %i)', async (n) => {
    const { cmd, tenantId, a, held, now } = await heldWhileUnknown(n);
    const tell = telling();
    await engine.tell(now, tell);
    held.release();
    expect(await a).toEqual({ state: 'lost' });
    const [receipt] = receiptsOf(await tenantDoc(tenantId), cmd.dialogueId);
    expect(receipt.amountCents).toBe(4000 + n);
    expect(await engine.resume(at(now, 60_000))).toMatchObject({ found: 1 });
    const r = await recordOf(cmd.dialogueId);
    expect(r.voiceCommand.execution).toMatchObject({ state: 'recorded', told: 'no', figures: { amountCents: receipt.amountCents, beforeCents: receipt.beforeCents, afterCents: receipt.afterCents } });
    await engine.tell(at(now, 61_000), tell);
    expect(tell.told).toEqual(['unknown', 'recorded']);
    const t = await tenantDoc(tenantId);
    expect(botPayments(t)).toBe(1);
    expect(closedOf(t, cmd.dialogueId)).toEqual([]);
  });

  test.each(Array.from({ length: 10 }, (_, i) => [i + 1]))('b. RESUME FIRST: the close succeeds → `refused failed`; A released: its write matches nothing, A `lost`; NO payment (run %i)', async (n) => {
    const { cmd, tenantId, a, held, now } = await heldWhileUnknown(n);
    expect(await engine.resume(at(now, 60_000))).toMatchObject({ found: 1 });
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution).toMatchObject({ state: 'refused', code: 'failed', told: 'no' });
    const before = await tenantDoc(tenantId);
    held.release();
    expect(await a).toEqual({ state: 'lost' });
    const t = await tenantDoc(tenantId);
    expect(t).toEqual(before);
    expect(botPayments(t)).toBe(0);
    expect(closedOf(t, cmd.dialogueId)).toHaveLength(1);
    const tell = telling();
    await engine.tell(at(now, 61_000), tell);
    expect(tell.told).toEqual(['refused']);
  });

  test('c. the close keeps throwing: still `unknown` after 24 hours and after 48, tried every minute for a day, then every hour; then it succeeds: resolved', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    let now = new Date();
    fault('Tenant.findOneAndUpdate', 'before', { times: 10 });
    const failing = fault('Tenant.updateOne', 'before', { times: 100_000, match: isClose });
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-1' }, now);
    await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, now);
    for (const wait of TRIES) {
      now = at(now, wait);
      await engine.resume(now);
    }
    const S = (await recordOf(cmd.dialogueId)).voiceCommand.execution.settledAt;
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution.state).toBe('unknown');
    const closes = () => failing.tripped;
    const start = closes();
    // every 30 s for two hours: a close every minute
    for (let k = 1; k <= 240; k++) await engine.resume(at(S, k * 30_000));
    expect(closes() - start).toBe(120);
    // from 24 hours on, every 10 minutes up to 48 hours: a close every hour
    const mid = closes();
    for (let j = 0; j <= 144; j++) await engine.resume(at(S, 24 * 3_600_000 + j * 600_000));
    expect(closes() - mid).toBe(25);
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution.state).toBe('unknown');
    const calls = recordCalls();
    failing.times = 0;
    expect(await engine.resume(at(S, 49 * 3_600_000))).toMatchObject({ found: 1 });
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution).toMatchObject({ state: 'refused', code: 'failed' });
    expect(recordCalls()).toBe(calls);
    expect(closedOf(await tenantDoc(tenantId), cmd.dialogueId)).toHaveLength(1);
  });

  test('d. the tenant deleted meanwhile: `refused` with the ledger\'s code; told', async () => {
    const tenantId = await freshTenant();
    const cmd = await pendingCommand(tenantId);
    let now = new Date();
    fault('Tenant.findOneAndUpdate', 'before', { times: 10 });
    fault('Tenant.updateOne', 'before', { times: 1, match: isClose });
    const claimed = await engine.claim(REALM_ID, { dialogueId: cmd.dialogueId, nonce: cmd.nonce, actId: 'press-1' }, now);
    await engine.run(REALM_ID, cmd.dialogueId, claimed.attempt, now);
    for (const wait of TRIES) {
      now = at(now, wait);
      await engine.resume(now);
    }
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution.state).toBe('unknown');
    if (REAL) await C.Tenant.collection.deleteOne({ _id: new mongoose.Types.ObjectId(tenantId) });
    else TENANT_STORE.rows.splice(TENANT_STORE.rows.findIndex((t) => String(t._id) === tenantId), 1);
    expect(await engine.resume(at(now, 60_000))).toMatchObject({ found: 1 });
    const r = await recordOf(cmd.dialogueId);
    expect(r.voiceCommand.execution).toMatchObject({
      state: 'refused',
      code: 'ledger',
      text: 'Η εφαρμογή δεν δέχεται αυτή την καταβολή από το bot. Καταχωρήστε την στην εφαρμογή.',
      told: 'no'
    });
    const tell = telling();
    await engine.tell(at(now, 61_000), tell);
    expect(tell.told).toEqual(['refused']);
    expect((await recordOf(cmd.dialogueId)).voiceCommand.execution.told).toBe('yes');
  });
});
describe('E6 — nothing reaches the engine', () => {
  // (EXEC-1b-B1b, on purpose) the Telegram scanner hands the engine to the dialogue and runs its pass
  test('no file under services/api/src imports botexecution but the engine\'s tests and the Telegram scanner', () => {
    const root = path.resolve(HERE, '..');
    const files = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|js|cjs|mjs)$/.test(e.name)) files.push(p);
      }
    };
    walk(root);
    const importers = files
      // an import (static or dynamic), a re-export or a require of the module (a mention in a string is not one)
      .filter((f) =>
        /(\b(?:import|export)\b[^;]*?\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*)['"][^'"]*botexecution(\.[jt]s)?['"]/i.test(
          fs.readFileSync(f, 'utf8').replace(/^\s*(\/\/|\*).*$/gm, '')
        )
      )
      .map((f) => path.relative(root, f))
      .sort();
    expect(importers).toEqual([
      '__tests__/botExecution.test.js',
      '__tests__/botExecutionReaders.test.js',
      // (EXEC-2) the undo's door and engine, run together
      '__tests__/botUndo.test.js',
      'jobs/telegramInboxScanner.ts'
    ]);
  });
});

// ── must-hold 12: THE INVARIANT ─────────────────────────────────────────────────────────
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

describe('must-hold 12 — the invariant over random sequences', () => {
  const SEQUENCES = Number(process.env.BOT_EXEC_SEQUENCES || 300);
  const SEED = Number(process.env.BOT_EXEC_SEED || 20261224);

  test(`${SEQUENCES} sequences over three tenants: at most one payment per dialogue, every claim ends, every outcome told`, async () => {
    const rnd = prng(SEED);
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const chance = (p) => rnd() < p;
    const tenants = [];
    for (let i = 0; i < 3; i++) tenants.push(await freshTenant({ monthsBack: 24 }));
    const terms = Array.from({ length: 25 }, (_, i) => termOf(m0.clone().subtract(i, 'months')));
    const dialogues = [];
    const stats = { claimed: 0, busy: 0, done: 0, gone: 0, lost: 0, faults: 0, windows: 0, twoWorkers: 0, refusedPreview: 0 };
    let now = new Date();
    // dialogues whose every RECORD throws (→ unknown) and whose every telling fails (→ undeliverable)
    const doomed = [];
    const mute = new Set();
    const resetFaults = () => {
      FAULTS.length = 0;
      FAULTS.push(...doomed);
    };
    const send = async (rec) => {
      if (mute.has(rec.voiceCommand.dialogueId)) return false;
      if (chance(0.3)) {
        if (chance(0.5)) throw new Error('Telegram refused');
        return false;
      }
      return true;
    };
    const notices = [];
    const notify = async (rec, kind) => {
      notices.push(`${rec.voiceCommand.dialogueId}:${kind}`);
    };
    const observe = async () => {
      const byId = new Map(dialogues.map((d) => [d.dialogueId, d]));
      const records = await C.InboxItem.find({ realmId: REALM_ID, kind: 'voiceCommand' }).lean();
      for (const r of records) {
        const d = byId.get(r.voiceCommand?.dialogueId);
        const state = r.voiceCommand?.execution?.state;
        if (!d) continue;
        if (state === 'unknown') d.sawUnknown = true;
        // V1: an `unknown` ends as `recorded` (paid first) or `refused` (closed first), never `already`
        if (d.sawUnknown && state && !['unknown', 'recorded', 'refused'].includes(state)) {
          throw new Error(`${d.dialogueId}: unknown became ${state}`);
        }
      }
    };
    // a fault on one write of the engine or of RECORD, before or after it
    const randomFault = () => {
      if (!chance(0.35)) return;
      stats.faults++;
      fault(
        pick(['InboxItem.updateOne', 'Tenant.findOneAndUpdate', 'Tenant.updateOne', 'Realm.findOne']),
        pick(['before', 'after'])
      );
    };
    const windowStep = async (tenantId) => {
      stats.windows++;
      const term = pick(terms.slice(0, 3));
      try {
        if (chance(0.6)) await windowPays(tenantId, pick([10, 20, 30]), term);
        else {
          await windowSave(tenantId, (ps) => {
            const i = ps.findIndex((p) => p.reference !== 'Telegram');
            return i < 0 ? ps : ps.filter((_, j) => j !== i);
          }, term);
        }
      } catch (error) {
        // a full month (20 payments) or a 409 of a concurrent write: the window says so
        if (!error?.statusCode) throw error;
      }
    };

    for (let s = 0; s < SEQUENCES; s++) {
      resetFaults();
      const tenantId = pick(tenants);
      const rehearsal = chance(0.08);
      const noQuote = !rehearsal && chance(0.04);
      let cmd;
      try {
        cmd = await pendingCommand(tenantId, {
          amountCents: pick([1000, 2000, 3000, 5000, 10000]),
          type: pick(['cash', 'transfer', 'cheque']),
          term: pick(terms),
          mode: rehearsal ? null : 'execute',
          quote: !noQuote
        });
      } catch (error) {
        if (!/PREVIEW refused/.test(error.message)) throw error;
        stats.refusedPreview++;
        continue;
      }
      const d = { ...cmd, rehearsal, noQuote, claimedOnce: false, attempts: [] };
      dialogues.push(d);
      if (chance(0.05)) {
        d.doomed = true;
        doomed.push({
          // RECORD's first look for the receipt, or its write
          ...(chance(0.5)
            ? { at: 'Tenant.findOne', match: (q) => q?.['botReceipts.dialogueId'] === cmd.dialogueId }
            : {
                at: 'Tenant.findOneAndUpdate',
                match: (filter) => filter?.['botReceipts.dialogueId']?.$ne === cmd.dialogueId
              }),
          phase: 'before',
          times: Infinity,
          tripped: 0
        });
      }
      if (chance(0.05)) mute.add(cmd.dialogueId);
      const acts = ['press-' + s, 'msg-' + s];
      const steps = 2 + Math.floor(rnd() * 7);
      for (let k = 0; k < steps; k++) {
        now = new Date(now.getTime() + Math.floor(rnd() * 20_000));
        resetFaults();
        // a command is mostly claimed first; some never are
        const step =
          k === 0 && chance(0.8)
            ? 'claim'
            : pick(['claim', 'claim', 'claim', 'run', 'run', 'resume', 'resume', 'window', 'tell', 'two']);
        try {
          if (step === 'claim') {
            randomFault();
            const a = await engine.claim(REALM_ID, { dialogueId: d.dialogueId, nonce: d.nonce, actId: pick(acts) }, now);
            stats[a.state]++;
            if (a.state === 'claimed') {
              d.claimedOnce = true;
              d.attempts.push(a.attempt);
            }
          } else if (step === 'run' && d.attempts.length) {
            randomFault();
            const a = await engine.run(REALM_ID, d.dialogueId, pick(d.attempts), now);
            if (a.state === 'lost') stats.lost++;
          } else if (step === 'resume') {
            randomFault();
            await engine.resume(now);
          } else if (step === 'window') {
            await windowStep(tenantId);
          } else if (step === 'tell') {
            randomFault();
            await engine.tell(now, { send, notify });
          } else if (step === 'two' && d.attempts.length) {
            stats.twoWorkers++;
            const slow = pause();
            const hold = fault(pick(['Realm.findOne', 'Tenant.findOneAndUpdate']), pick(['before', 'after']), {
              hold: slow.hold
            });
            const first = engine.run(REALM_ID, d.dialogueId, d.attempts[d.attempts.length - 1], now);
            const reached = await Promise.race([slow.reached.then(() => true), first.then(() => false)]);
            // only the first worker is slow: the takeover never waits on the same pause
            hold.times = 0;
            const beside = engine.resume(new Date(now.getTime() + 16_000));
            if (reached && chance(0.5)) await windowStep(tenantId);
            slow.release();
            await Promise.all([first, beside]);
          }
        } catch (error) {
          if (!/injected fault/.test(error.message)) throw error;
        }
        resetFaults();
        await observe();
      }
    }

    // until nothing moves: restarts and tells, with Telegram still failing at random; first with
    // the doomed dialogues' faults still there (their outcome `unknown`), then with every
    // injected fault ended
    const drain = async () => {
      for (let i = 0; i < 400; i++) {
        now = new Date(now.getTime() + 61_000);
        const r = await engine.resume(now);
        const t = await engine.tell(now, { send, notify });
        await observe();
        const moving = r.taken + r.found + t.told + t.failed + t.undeliverable + t.noticed;
        if (!moving && i > 20) break;
      }
    };
    resetFaults();
    await drain();
    const unknownWhileFaulty = (await C.InboxItem.find({ realmId: REALM_ID, kind: 'voiceCommand' }).lean()).filter(
      (r) => r.voiceCommand?.execution?.state === 'unknown'
    ).length;
    doomed.length = 0;
    resetFaults();
    await drain();

    // THE INVARIANT
    const ts = await Promise.all(tenants.map(tenantDoc));
    const holders = (dialogueId) => ts.flatMap((t) => receiptsOf(t, dialogueId).map(() => String(t._id)));
    const closers = (dialogueId) => ts.flatMap((t) => closedOf(t, dialogueId).map(() => String(t._id)));
    const ends = { recorded: 0, already: 0, refused: 0, unknown: 0, pending: 0, undeliverable: 0 };
    for (const d of dialogues) {
      const r = await recordOf(d.dialogueId);
      const ex = r.voiceCommand.execution;
      const held = holders(d.dialogueId);
      expect(held.length + closers(d.dialogueId).length).toBeLessThanOrEqual(1);
      expect(r.status).not.toBe('executing');
      if (d.rehearsal || d.noQuote) {
        expect(r.status).toBe('awaiting_confirmation');
        expect(held).toEqual([]);
      }
      if (r.status === 'awaiting_confirmation') {
        expect(ex).toBeUndefined();
        expect(held).toEqual([]);
        ends.pending++;
        continue;
      }
      expect(r.status).toBe('validated');
      ends[ex.state]++;
      if (ex.state === 'recorded' || ex.state === 'already') {
        expect(held).toEqual([d.tenantId]);
      }
      // W1: no record settled `refused` or `unknown` has a payment of its dialogue, and every
      // `refused` (its quote verifies) has its closed entry, on the quote's tenant
      if (ex.state === 'refused' || ex.state === 'unknown') expect(held).toEqual([]);
      if (ex.state === 'refused') expect(closers(d.dialogueId)).toEqual([d.tenantId]);
      // its every RECORD threw: never a payment; closed (at the latest once the faults ended) → `refused`
      if (d.doomed) expect(ex.state).toBe('refused');
      expect(['yes', 'undeliverable']).toContain(ex.told);
      if (mute.has(d.dialogueId)) expect(ex.told).toBe('undeliverable');
      if (ex.told === 'undeliverable') ends.undeliverable++;
      if (d.sawUnknown) expect(['recorded', 'refused']).toContain(ex.state);
      // notices are AT LEAST once (the notifier is idempotent by dialogue and kind)
      if (ex.told === 'undeliverable') {
        expect(notices.filter((n) => n === `${d.dialogueId}:undeliverable`).length).toBeGreaterThanOrEqual(1);
      }
    }
    // one bot payment per receipt, on every tenant
    for (const t of ts) expect(botPayments(t)).toBe((t.botReceipts || []).filter((r) => r.closed !== true).length);
    const receipts = ts.reduce((n, t) => n + (t.botReceipts || []).filter((r) => r.closed !== true).length, 0);
    const closedEntries = ts.reduce((n, t) => n + (t.botReceipts || []).filter((r) => r.closed === true).length, 0);
    // the run's numbers, for the record of the run
    // eslint-disable-next-line no-console
    console.log(
      `invariant (${REAL ? 'real mongo' : 'stand-in'}, seed ${SEED}): ${dialogues.length} dialogues, ` +
        `ends ${JSON.stringify(ends)}, unknown while the faults lasted ${unknownWhileFaulty}, seen unknown ${dialogues.filter((d) => d.sawUnknown).length}, ` +
        `receipts ${receipts}, closed ${closedEntries}, steps ${JSON.stringify(stats)}, notices ${notices.length}`
    );
    expect(ends.recorded + ends.already).toBeGreaterThan(0);
    expect(ends.refused).toBeGreaterThan(0);
    // V2e: once the faults have ended, no record is `unknown`
    expect(ends.unknown).toBe(0);
    expect(unknownWhileFaulty).toBeGreaterThan(0);
  }, 900_000);
});
