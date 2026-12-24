/* eslint-env node, jest */
/**
 * E5 of the execution engine (EXEC-1b-A): nothing but the engine touches, lists or counts
 * a command between its claim and its settled outcome (status `executing`).
 *
 * An `executing` record, made by the engine's own CLAIM, is put beside the organisation's
 * other rows; then every reader and writer that could meet it runs through its REAL code:
 * the voice wiring of the scanner (a press on its buttons, a typed yes, the sweep of the
 * pending commands, the sweep of the dialogues in memory, `_saveVoiceSample` of its
 * dialogue), the stalled-item sweep, the bell's list, the samples list and its counts, a
 * confirm and a dismiss on its id. After each one the record is unchanged and it is in no
 * list and no count. And with no `executing` record every one of them answers as today.
 *
 * The database: the stand-in of botExecution.test.js (the real InboxItem schema casts every
 * write), or with BOT_EXEC_MONGO a lab sandbox's real mongo, TEST organisation only.
 * Telegram is a fake that accepts everything. Invented data.
 */
import { jest } from '@jest/globals';
import crypto from 'crypto';

const REAL = process.env.BOT_EXEC_MONGO || '';
const TEST_ORG = 'CYPRESS-TEST-DO-NOT-USE';
const PREFIX = 'engtest-readers-';

let C;
let RealInboxItem;
let engine;
let inbox;
let scanner;
let VS;
let mongoose;
let REALM_ID;
let INBOX_STORE;
const telegram = [];

// ── the stand-in (as in botExecution.test.js) ──────────────────────────────────────────
const isOid = (v) => !!v && typeof v === 'object' && typeof v.toHexString === 'function';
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
const eq = (a, b) => (b === null ? a === null || a === undefined : norm(a) === norm(b));
function valuesAt(v, parts) {
  if (!parts.length) return [v];
  if (Array.isArray(v)) return v.flatMap((x) => valuesAt(x, parts));
  if (v === null || v === undefined || typeof v !== 'object') return [undefined];
  return valuesAt(v[parts[0]], parts.slice(1));
}
const cmp = (a, b) => (norm(a) < norm(b) ? -1 : norm(a) > norm(b) ? 1 : 0);
function holds(doc, at, cond) {
  const vals = valuesAt(doc, at.split('.'));
  const cands = vals.flatMap((v) => (Array.isArray(v) ? [v, ...v] : [v]));
  const ops =
    cond && typeof cond === 'object' && !Array.isArray(cond) && !isDate(cond) && !isOid(cond) &&
    Object.keys(cond).length > 0 && Object.keys(cond).every((k) => k.startsWith('$'));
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
        return cands.some((c) => typeof c === x);
      case '$lt':
        return cands.some((c) => c != null && cmp(c, x) < 0);
      case '$lte':
        return cands.some((c) => c != null && cmp(c, x) <= 0);
      case '$gt':
        return cands.some((c) => c != null && cmp(c, x) > 0);
      default:
        throw new Error(`the stand-in does not model ${op}`);
    }
  });
}
const matches = (doc, filter) =>
  Object.entries(filter || {}).every(([k, c]) =>
    k === '$or' ? c.some((f) => matches(doc, f)) : holds(doc, k, c)
  );
const getPath = (doc, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);
function setPath(doc, p, value) {
  const keys = p.split('.');
  let o = doc;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  o[keys[keys.length - 1]] = value;
}
class Query {
  constructor(rows) {
    this.rows = rows;
  }
  sort(spec) {
    const [[k, dir]] = Object.entries(spec);
    this.rows = [...this.rows].sort((a, b) => cmp(getPath(a, k), getPath(b, k)) * (dir < 0 ? -1 : 1));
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
    return this.rows.map(plain);
  }
}
function inboxStandIn() {
  const rows = [];
  const cast = (d) => plain(new RealInboxItem(d).toObject());
  const taken = (doc, except) =>
    typeof doc.voiceCommand?.dialogueId === 'string' &&
    rows.some(
      (r) => r !== except && String(r.realmId) === String(doc.realmId) && r.voiceCommand?.dialogueId === doc.voiceCommand.dialogueId
    );
  const update = async (f, u, many) => {
    let n = 0;
    for (let i = 0; i < rows.length; i++) {
      if (!matches(rows[i], f)) continue;
      const next = plain(rows[i]);
      for (const k of Object.keys(u)) if (!['$set', '$inc', '$unset'].includes(k)) throw new Error(`the stand-in does not model ${k}`);
      for (const [p, v] of Object.entries(u.$set || {})) setPath(next, p, plain(v));
      for (const [p, v] of Object.entries(u.$inc || {})) setPath(next, p, (getPath(next, p) || 0) + v);
      rows[i] = cast(next);
      n++;
      if (!many) break;
    }
    return { matchedCount: n, modifiedCount: n };
  };
  return {
    rows,
    find: (f) => new Query(rows.filter((r) => matches(r, f))),
    findOne: (f) => {
      const q = new Query(rows.filter((r) => matches(r, f)));
      return {
        sort(s) {
          q.sort(s);
          return this;
        },
        lean: async () => (await q.lean())[0] ?? null
      };
    },
    countDocuments: async (f) => rows.filter((r) => matches(r, f)).length,
    exists: async (f) => (rows.some((r) => matches(r, f)) ? { _id: 'x' } : null),
    create: async (doc) => {
      const row = cast(plain(doc));
      if (taken(row)) throw Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
      rows.push(row);
      return plain(row);
    },
    updateOne: (f, u) => update(f, u, false),
    updateMany: (f, u) => update(f, u, true)
  };
}

// ── set-up ──────────────────────────────────────────────────────────────────────────
beforeAll(async () => {
  const real = await import('@microrealestate/common');
  RealInboxItem = real.Collections.InboxItem;
  let messageId = 5000;
  const post = async (url, body) => {
    telegram.push({ method: url.split('/').pop(), body });
    return { data: { ok: true, result: { message_id: ++messageId } } };
  };
  const get = async () => ({ data: { ok: true, result: [] } });
  await jest.unstable_mockModule('axios', () => ({ default: { get, post }, get, post }));
  const service = {
    getInstance: () => ({
      envConfig: { getValues: () => ({ EMAILER_URL: 'http://127.0.0.1:9', CIPHER_KEY: 'ΔΟΚΙΜΗ ΑΛΦΑ' }) }
    })
  };
  if (REAL) {
    const dbName = new URL(REAL).pathname.slice(1);
    if (!/^lab_/.test(dbName)) throw new Error('BOT_EXEC_MONGO must name a lab sandbox database');
    jest.unstable_mockModule('@microrealestate/common', () => ({ ...real, Service: service }));
    mongoose = (await import('mongoose')).default;
    await mongoose.connect(REAL);
    C = real.Collections;
    REALM_ID = String((await C.Realm.findOne({ name: TEST_ORG }).lean())._id);
  } else {
    REALM_ID = '64b000000000000000000e02';
    INBOX_STORE = inboxStandIn();
    const people = [{ _id: '64b0000000000000000e0b01', name: 'ΔΟΚΙΜΗ ΑΛΦΑ', realmId: REALM_ID }];
    C = {
      ...real.Collections,
      InboxItem: INBOX_STORE,
      Tenant: {
        find: (q) => new Query(people.filter((t) => t.realmId === q.realmId))
      }
    };
    jest.unstable_mockModule('@microrealestate/common', () => ({ ...real, Collections: C, Service: service }));
  }
  engine = await import('../managers/botexecution.js');
  inbox = await import('../managers/inboxmanager.js');
  scanner = await import('../jobs/telegramInboxScanner.js');
  VS = await import('../managers/voicesession.js');
});

const clean = async () => {
  if (REAL) {
    await C.InboxItem.collection.deleteMany({ realmId: REALM_ID, 'voiceCommand.dialogueId': { $regex: `^${PREFIX}` } });
    await C.InboxItem.collection.deleteMany({ realmId: REALM_ID, sourceFileName: `${PREFIX}sample` });
  } else {
    INBOX_STORE.rows.length = 0;
  }
};
beforeEach(async () => {
  await clean();
  VS._clearAll();
  scanner._clearRetries();
  telegram.length = 0;
});
afterAll(async () => {
  await clean();
  if (REAL) await mongoose.disconnect();
});

const REALM = () => ({ realmId: REALM_ID, realmName: 'ΔΟΚΙΜΗ', botToken: 'tok', adminChatId: '777' });
const T0 = new Date('2026-12-22T10:00:00.000Z');
const CONFIRMATION = 7002;
const SENDER = 900000001;

// the organisation's other voice rows: a sample of each outcome (and nothing else of the bell)
const SAMPLES = [
  ['validated', 'validated', 0],
  ['validated', 'validated', 2],
  ['dismissed', 'rejected', 0],
  ['abandoned', 'abandoned', 1]
];
async function seedSamples() {
  for (const [status, outcome, corrections] of SAMPLES) {
    await C.InboxItem.create({
      realmId: REALM_ID,
      source: 'telegram',
      kind: 'voiceCommand',
      status,
      sourceFileName: `${PREFIX}sample`,
      createdDate: new Date(T0.getTime() - 3_600_000),
      updatedDate: new Date(T0.getTime() - 3_600_000),
      voiceCommand: { intent: 'rentPayment', personName: 'ΔΟΚΙΜΗ ΑΛΦΑ', amount: 100, month: 11, corrections, outcome, transcript: [] }
    });
  }
}

/** A pending command in EXECUTE mode, claimed by the engine: `executing`. */
async function executingRecord({ claim = true } = {}) {
  const dialogueId = `${PREFIX}${crypto.randomUUID()}`;
  const nonce = crypto.randomBytes(9).toString('base64url');
  await C.InboxItem.create({
    realmId: REALM_ID,
    source: 'telegram',
    kind: 'voiceCommand',
    status: 'awaiting_confirmation',
    createdDate: T0,
    updatedDate: T0,
    voiceCommand: {
      intent: 'rentPayment',
      personId: '64b0000000000000000e0b01',
      personName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      personConfidence: 1,
      amount: 100,
      amountSource: 'text',
      month: 12,
      year: 2026,
      transcript: [{ text: 'ενοίκιο ΔΟΚΙΜΗ ΑΛΦΑ 100 Δεκέμβριος', source: 'text' }],
      telegramFileIds: [],
      telegramMessageIds: [CONFIRMATION - 1],
      decodes: [],
      corrections: 0,
      dialogueId,
      asked: 'confirm',
      nonce,
      confirmationMessageId: CONFIRMATION,
      senderId: SENDER,
      // past its time: every sweep would take a pending record like it
      expiresAt: new Date(T0.getTime() - 3_600_000),
      confirmationDelivered: true,
      chatId: '777',
      mode: 'execute',
      quote: {
        tenantId: '64b0000000000000000e0b01',
        label: 'ΔΟΚΙΜΗ ΑΛΦΑ · ΟΔΟΣ ΑΛΦΑ 1',
        term: 2026120100,
        amountCents: 10000,
        type: 'transfer',
        date: '22/12/2026',
        version: 1,
        beforeCents: -40000,
        afterCents: -30000,
        attribution: [{ category: 'rent', lineKey: 'preTax:0', amountCents: 10000 }],
        archived: false,
        terminationDate: null,
        monthly: true,
        recentReceipts: [],
        seal: 'a'.repeat(64)
      }
    }
  });
  if (claim) {
    const answer = await engine.claim(REALM_ID, { dialogueId, nonce, actId: 'press-1' }, T0);
    expect(answer.state).toBe('claimed');
  }
  return { dialogueId, nonce, record: () => recordOf(dialogueId) };
}
const recordOf = (dialogueId) =>
  C.InboxItem.findOne({ realmId: REALM_ID, kind: 'voiceCommand', 'voiceCommand.dialogueId': dialogueId }).lean();
const call = async (fn, params = {}) => {
  const res = {
    body: null,
    json(b) {
      this.body = b;
    },
    status() {
      return this;
    }
  };
  await fn({ realm: { _id: REALM_ID }, params, body: {}, headers: {} }, res);
  return res.body;
};
const handle = (input) => scanner._defaultDeps().handleVoiceCommand(REALM(), input);
const message = (id, text) => ({
  message_id: id,
  date: Math.floor(T0.getTime() / 1000),
  from: { id: SENDER },
  chat: { id: 777 },
  text
});

// what the samples card shows today: every voice row of the organisation but a pending command
const TODAY_STATS = {
  total: SAMPLES.length,
  validated: 2,
  rejected: 1,
  abandoned: 1,
  validatedLe1: 1
};

describe('E5 — an `executing` record: after each reader and writer it is unchanged, in no list and no count', () => {
  test('the engine made it: status `executing`, claimed by the act', async () => {
    const cmd = await executingRecord();
    const r = await cmd.record();
    expect(r.status).toBe('executing');
    expect(r.voiceCommand.execution).toMatchObject({ actId: 'press-1', tries: 0 });
  });

  test('the samples list and its counts: not listed, not counted (as if it were not there)', async () => {
    await seedSamples();
    const before = await call(inbox.listVoiceSamples);
    expect(before.stats).toEqual(TODAY_STATS);
    const cmd = await executingRecord();
    const snapshot = await cmd.record();
    const during = await call(inbox.listVoiceSamples);
    expect(during).toEqual(before);
    expect(during.items).toHaveLength(SAMPLES.length);
    expect(await cmd.record()).toEqual(snapshot);
  });

  test('the bell\'s list: not in it', async () => {
    const cmd = await executingRecord();
    const snapshot = await cmd.record();
    const list = await call(inbox.list);
    expect(list.filter((i) => i.voiceCommand?.dialogueId === cmd.dialogueId)).toEqual([]);
    expect(await cmd.record()).toEqual(snapshot);
  });

  test('a confirm and a dismiss on its id: refused as today, nothing written', async () => {
    const cmd = await executingRecord();
    const snapshot = await cmd.record();
    const id = String(snapshot._id);
    await expect(call(inbox.confirm, { id })).rejects.toMatchObject({ statusCode: 404 });
    await expect(call(inbox.dismiss, { id })).rejects.toMatchObject({ statusCode: 404 });
    expect(await cmd.record()).toEqual(snapshot);
  });

  // (EXEC-1b-B1b, on purpose) the press meets the engine's claim: `busy`, answered T8 (EXEC-1b-A: refused)
  test('a press on its buttons (`pendingSession` by its nonce): «Η εντολή αυτή εκτελείται.», nothing written', async () => {
    const cmd = await executingRecord();
    const snapshot = await cmd.record();
    expect(
      await handle({
        press: {
          id: 'cb-1',
          data: `vc:${cmd.nonce}:y`,
          from: { id: SENDER },
          message: { message_id: CONFIRMATION, chat: { id: 777 } }
        }
      })
    ).toBe(true);
    expect(telegram.find((t) => t.method === 'answerCallbackQuery').body.text).toBe('Η εντολή αυτή εκτελείται.');
    expect(await cmd.record()).toEqual(snapshot);
  });

  test('a typed yes after its confirmation (`pendingSession` of the organisation): no dialogue is rebuilt from it', async () => {
    const cmd = await executingRecord();
    const snapshot = await cmd.record();
    expect(await handle(message(CONFIRMATION + 1, 'ναι'))).toBe(false);
    expect(telegram).toEqual([]);
    expect(await cmd.record()).toEqual(snapshot);
  });

  test('its dialogue still in memory answers yes (`_saveVoiceSample` of its dialogue): nothing written, nothing said', async () => {
    const cmd = await executingRecord();
    const snapshot = await cmd.record();
    // the dialogue as it stood at the confirmation, in memory beside its claimed record
    const live = VS.sessionFromRecord({ ...snapshot, status: 'awaiting_confirmation' });
    live.expiresAt = T0.getTime() + 600_000;
    VS.restoreSession(REALM_ID, live);
    expect(await handle(message(CONFIRMATION + 1, 'ναι'))).toBe(true);
    expect(telegram.filter((t) => t.method === 'sendMessage')).toEqual([]);
    expect(await cmd.record()).toEqual(snapshot);
  });

  test('the sweep of the pending commands and of the dialogues in memory (`_sweepAbandonedVoiceSessions`)', async () => {
    const cmd = await executingRecord();
    const snapshot = await cmd.record();
    // in memory: its dialogue as restored from the record, and one that never knew of the record
    const restored = VS.sessionFromRecord({ ...snapshot, status: 'awaiting_confirmation' });
    VS.restoreSession(REALM_ID, restored);
    const future = new Date(T0.getTime() + 24 * 3_600_000);
    const overrides = {
      now: () => future,
      findTelegramRealms: async () => [REALM()],
      getOffset: async () => 0,
      setOffset: async () => {},
      getUpdates: async () => []
    };
    // (EXEC-1b-B1b, on purpose) the pass now runs RESUME too: the engine, and only the engine,
    // goes on with the job (its attempt, its tries); the sweeps leave everything else as it was
    const apartFromTheEngine = (r) => {
      const { updatedDate: _u, ...rest } = r;
      const { attempt: _a, triedAt: _d, tries: _t, ...execution } = r.voiceCommand.execution;
      return { ...rest, voiceCommand: { ...r.voiceCommand, execution } };
    };
    expect(await scanner.runInboxPollOnce(overrides)).toMatchObject({ errors: 0 });
    expect(apartFromTheEngine(await cmd.record())).toEqual(apartFromTheEngine(snapshot));
    expect((await cmd.record()).voiceCommand.execution.tries).toBe(1);
    const unrecorded = { ...VS.sessionFromRecord({ ...snapshot, status: 'awaiting_confirmation' }), recorded: false };
    VS.restoreSession(REALM_ID, unrecorded);
    expect(await scanner.runInboxPollOnce(overrides)).toMatchObject({ errors: 0 });
    expect(apartFromTheEngine(await cmd.record())).toEqual(apartFromTheEngine(snapshot));
    // the sweep of the pending commands, alone
    const afterThePasses = await cmd.record();
    expect(await handle({ expire: true })).toBe(true);
    expect(await cmd.record()).toEqual(afterThePasses);
    expect(telegram).toEqual([]);
  });

  test('the stalled-item sweep', async () => {
    const cmd = await executingRecord();
    const snapshot = await cmd.record();
    if (!REAL) {
      // on a sandbox's copy of real data the sweep would touch the other organisation's rows
      expect(await scanner.sweepStalledProcessing(new Date(T0.getTime() + 24 * 3_600_000), 0, { botTokenFor: async () => null })).toBe(0);
    }
    expect(await cmd.record()).toEqual(snapshot);
  });

  test('the inbox TTL index does not reach it (it reaps `pending` rows only)', () => {
    const ttl = RealInboxItem.schema.indexes().find(([, o]) => o.expireAfterSeconds);
    expect(ttl[1].partialFilterExpression).toEqual({ status: 'pending' });
  });
});

describe('with no `executing` record every reader answers as today', () => {
  test('W5: nine stored rows, one of them without a status: the samples list gives the items, total and counts of the released filter', async () => {
    const rows = [
      ['validated', 'validated', 0],
      ['validated', 'validated', 2],
      ['dismissed', 'rejected', 0],
      ['abandoned', 'abandoned', 1],
      ['awaiting_confirmation', undefined, 0],
      ['pending', 'validated', 0],
      ['confirmed', 'abandoned', 0],
      [null, 'validated', 1],
      [undefined, 'validated', 0]
    ];
    for (const [i, [status, outcome, corrections]] of rows.entries()) {
      const doc = {
        realmId: REALM_ID,
        source: 'telegram',
        kind: 'voiceCommand',
        ...(status !== undefined ? { status } : {}),
        sourceFileName: `${PREFIX}sample`,
        createdDate: new Date(T0.getTime() - i * 60_000),
        updatedDate: T0,
        voiceCommand: { intent: 'rentPayment', personName: 'ΔΟΚΙΜΗ ΑΛΦΑ', amount: 100, month: 11, corrections, ...(outcome ? { outcome } : {}), transcript: [] }
      };
      // stored as it is, past the schema's default: a row written before it, or by hand
      if (REAL) await C.InboxItem.collection.insertOne(doc);
      else INBOX_STORE.rows.push(plain({ _id: crypto.randomBytes(12).toString('hex'), ...doc }));
    }
    // the released filter, asked of the same rows
    const released = { realmId: REALM_ID, kind: 'voiceCommand', status: { $ne: 'awaiting_confirmation' } };
    const count = (more = {}) => C.InboxItem.countDocuments({ ...released, ...more });
    const want = {
      total: await count(),
      validated: await count({ 'voiceCommand.outcome': 'validated' }),
      rejected: await count({ 'voiceCommand.outcome': 'rejected' }),
      abandoned: await count({ 'voiceCommand.outcome': 'abandoned' }),
      validatedLe1: await count({ 'voiceCommand.outcome': 'validated', 'voiceCommand.corrections': { $lte: 1 } })
    };
    expect(want.total).toBe(8);
    const got = await call(inbox.listVoiceSamples);
    expect(got.stats).toEqual(want);
    const ids = (await C.InboxItem.find(released).lean()).map((r) => String(r._id)).sort();
    expect(got.items.map((i) => String(i._id)).sort()).toEqual(ids);
  });
  test('the samples card counts every voice row but a pending command', async () => {
    await seedSamples();
    const pending = await executingRecord({ claim: false });
    expect((await call(inbox.listVoiceSamples)).stats).toEqual(TODAY_STATS);
    expect((await pending.record()).status).toBe('awaiting_confirmation');
  });

  test('its dialogue in memory answers yes to a PENDING record whose mode the wiring does not give: the dialogue is over, the yes answered as a yes with no dialogue', async () => {
    const pending = await executingRecord({ claim: false });
    const live = VS.sessionFromRecord(await pending.record());
    live.expiresAt = T0.getTime() + 600_000;
    VS.restoreSession(REALM_ID, live);
    // a yes with no dialogue is not the dialogue's: the caller answers it as today
    expect(await handle(message(CONFIRMATION + 1, 'ναι'))).toBe(false);
    const after = await pending.record();
    expect([after.status, after.voiceCommand.outcome]).toEqual(['abandoned', 'abandoned']);
    expect(telegram.filter((t) => t.method === 'sendMessage')).toEqual([]);
    expect(telegram.filter((t) => t.method === 'editMessageReplyMarkup').map((t) => t.body.message_id)).toEqual([CONFIRMATION]);
    expect(VS.activeSession(REALM_ID, T0.getTime())).toBeNull();
  });
  test('a pending command is still rebuilt from its record by a press, as before', async () => {
    const pending = await executingRecord({ claim: false });
    const r = await pending.record();
    // the record is past its time: the press is refused for that, after `pendingSession` found it
    await handle({
      press: { id: 'cb-2', data: `vc:${pending.nonce}:y`, from: { id: SENDER }, message: { message_id: CONFIRMATION, chat: { id: 777 } } }
    });
    expect((await pending.record()).status).toBe(r.status);
    // and the sweep of the pending commands abandons it, as today
    await handle({ expire: true });
    expect((await pending.record()).status).toBe('abandoned');
  });
});
