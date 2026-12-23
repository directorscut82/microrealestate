/* eslint-env node, jest */
/**
 * FAST: the poller is a LONG poll run in a loop, not a short poll once a minute.
 *
 * Driven through the REAL loop (startTelegramInboxCron / stopTelegramInboxCron), the REAL
 * scanner deps and the REAL dialogue wiring, with:
 *   · a fake Telegram (axios) that holds a getUpdates open for the `timeout` it is given and
 *     answers the moment an update of its token arrives; it honours the request's own time
 *     limit and its abort signal like axios does, and it counts the requests open at once;
 *   · a fake mongo (the collections the deps read): one realm document per organisation;
 *   · fake timers (every timer and the Date), so minutes are counted, never waited.
 * Every test that starts the loop stops it (afterEach) and leaves no timer behind.
 * Names, chats and tokens are invented.
 */
import { jest } from '@jest/globals';

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const S = 1000;
const MIN = 60 * S;

// ── the fake Telegram ───────────────────────────────────────────────────────
const tg = {};
function resetTelegram() {
  Object.assign(tg, {
    updates: [], // { token, update }
    gets: [], // every getUpdates: { token, at, end, timeout, limit, signal, how }
    posts: [], // every POST: { method, at, body }
    log: [], // the order of everything: 'getUpdates' | the POST's method
    waiters: new Set(),
    openByToken: {},
    maxOpenByToken: 0,
    open: 0,
    maxOpen: 0,
    fail: null, // () => Error: getUpdates fails at once
    hang: false, // getUpdates never answers on its own
    trickle: false, // the headers came, the body never ends: only an abort ends it
    failFor: null, // { token: () => Error }: only that token's getUpdates fails
    answer: null, // () => an axios response, given at once (an answer that is not Telegram's)
    heldAnswer: null, // () => the axios response given when the hold ends (instead of an empty list)
    stream: null, // () => an update that arrives as each getUpdates is made
    seq: 900
  });
}
const httpError = (status, description) =>
  Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data: { ok: false, description } }
  });
const canceled = () => Object.assign(new Error('canceled'), { code: 'ERR_CANCELED', name: 'CanceledError' });

async function get(url, opts = {}) {
  const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(url);
  if (!m || m[2] !== 'getUpdates') throw new Error(`unexpected GET ${url}`);
  const token = m[1];
  const p = opts.params || {};
  const call = {
    token,
    at: Date.now(),
    end: null,
    offset: p.offset,
    timeout: p.timeout,
    limit: opts.timeout,
    signal: opts.signal,
    allowed: p.allowed_updates,
    how: null
  };
  tg.gets.push(call);
  tg.log.push('getUpdates');
  if (opts.signal?.aborted) {
    call.end = Date.now();
    call.how = 'aborted';
    throw canceled();
  }
  const fail = tg.failFor?.[token] || tg.fail;
  if (fail) {
    call.end = Date.now();
    call.how = 'failed';
    throw fail();
  }
  if (tg.answer) {
    call.end = Date.now();
    call.how = 'odd';
    return tg.answer();
  }
  if (tg.stream) tg.updates.push({ token, update: tg.stream() });
  tg.open++;
  tg.openByToken[token] = (tg.openByToken[token] || 0) + 1;
  tg.maxOpen = Math.max(tg.maxOpen, tg.open);
  tg.maxOpenByToken = Math.max(tg.maxOpenByToken, tg.openByToken[token]);
  return new Promise((resolve, reject) => {
    const timers = [];
    const waiter = { token, check: () => {} };
    const onAbort = () => finish('aborted', () => reject(canceled()));
    function finish(how, settle) {
      if (call.how) return;
      call.how = how;
      call.end = Date.now();
      timers.forEach(clearTimeout);
      tg.waiters.delete(waiter);
      opts.signal?.removeEventListener('abort', onAbort);
      tg.open--;
      tg.openByToken[token]--;
      settle();
    }
    const ready = () =>
      tg.updates.filter((x) => x.token === token && x.update.update_id >= p.offset).map((x) => structuredClone(x.update));
    waiter.check = () => {
      const r = ready();
      if (r.length) finish('answered', () => resolve({ data: { ok: true, result: r } }));
    };
    // Telegram holds the request `timeout` seconds, then answers an empty list
    if (!tg.hang && !tg.trickle) timers.push(setTimeout(() => finish('empty', () => resolve(tg.heldAnswer ? tg.heldAnswer() : { data: { ok: true, result: [] } })), (p.timeout || 0) * S));
    // the request's own time limit (axios `timeout`)
    if (opts.timeout && !tg.trickle) timers.push(setTimeout(() => finish('timed out', () => reject(Object.assign(new Error('timeout exceeded'), { code: 'ECONNABORTED' }))), opts.timeout));
    opts.signal?.addEventListener('abort', onAbort);
    tg.waiters.add(waiter);
    waiter.check();
  });
}
async function post(url, body) {
  const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(url);
  if (!m) throw new Error(`unexpected POST ${url}`);
  tg.posts.push({ method: m[2], at: Date.now(), body: structuredClone(body) });
  tg.log.push(m[2]);
  if (m[2] === 'sendMessage') return { data: { ok: true, result: { message_id: tg.seq++ } } };
  return { data: { ok: true, result: true } };
}
/** An update arrives at Telegram: an open long poll of its token answers at once. */
function arrive(token, update) {
  tg.updates.push({ token, update });
  for (const w of [...tg.waiters]) if (w.token === token) w.check();
  return Date.now();
}

// ── the fake mongo ──────────────────────────────────────────────────────────
const db = {};
function resetDb() {
  Object.assign(db, {
    realms: [],
    offsets: {},
    realmFinds: 0,
    realmFail: false,
    stalledFinds: 0,
    pendingReads: 0,
    logThrows: false,
    offsetWritesLost: false, // TelegramOffset.updateOne resolves without saving
    existsFail: false, // InboxItem.exists throws: the handling of an update fails
    pendingReadsAt: [],
    pendingDelayMs: 0,
    infos: [],
    errorLogs: []
  });
}
const realmDoc = (id, token, chat) => ({
  _id: id,
  name: `ΔΟΚΙΜΗ ${id}`,
  thirdParties: { telegram: { selected: true, botToken: token, adminChatId: chat } }
});
class Query {
  constructor(value) {
    this.value = value;
  }
  sort() {
    return this;
  }
  limit() {
    return this;
  }
  select() {
    return this;
  }
  async lean() {
    return structuredClone(this.value);
  }
}

let startTelegramInboxCron;
let stopTelegramInboxCron;
let runInboxPollOnce;
let _clearRetries;

beforeAll(async () => {
  await jest.unstable_mockModule('axios', () => ({ default: { get, post }, get, post }));
  await jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Realm: {
        find: () => {
          db.realmFinds++;
          if (db.realmFail) throw new Error('mongo down');
          return new Query(db.realms);
        },
        findOne: () => new Query(null)
      },
      TelegramOffset: {
        findOne: ({ realmId }) => new Query(db.offsets[realmId] ? { lastUpdateId: db.offsets[realmId] } : null),
        updateOne: async ({ realmId }, { $set }) => {
          if (db.offsetWritesLost) return { matchedCount: 0 };
          db.offsets[realmId] = $set.lastUpdateId;
          return { matchedCount: 1 };
        }
      },
      InboxItem: {
        find: (q) => {
          if (q.status === 'processing') db.stalledFinds++;
          return new Query([]);
        },
        findOne: (q) => {
          if (q.status === 'awaiting_confirmation') {
            db.pendingReads++;
            db.pendingReadsAt.push(Date.now());
            // a slow read: the records' sweep takes this long
            if (db.pendingDelayMs) {
              const delayed = new Query(null);
              delayed.lean = () => new Promise((r) => setTimeout(() => r(null), db.pendingDelayMs));
              return delayed;
            }
          }
          return new Query(null);
        },
        exists: async () => {
          if (db.existsFail) throw new Error('mongo blip');
          return null;
        },
        create: async (doc) => ({ ...doc, _id: 'item-1' }),
        updateOne: async () => ({ matchedCount: 0 })
      },
      Tenant: { find: () => new Query([]) },
      Building: { find: () => new Query([]), findOne: () => new Query(null) },
      Property: { find: () => new Query([]) },
      Bill: { find: () => new Query([]) }
    },
    logger: {
      info(m) {
        if (db.logThrows) throw new Error('the log is broken');
        db.infos.push(String(m));
      },
      warn() {},
      error(m) {
        db.errorLogs.push(String(m));
      },
      debug() {}
    },
    ServiceError: class extends Error {},
    Crypto: {
      encrypt: (v) => v,
      decrypt: (v) => {
        if (v === 'UNDECRYPTABLE') throw new Error('bad decrypt');
        return v;
      }
    },
    Service: {
      getInstance: () => ({ envConfig: { getValues: () => ({}) }, createServiceToken: async () => 't' })
    },
    Middlewares: {},
    OwnerStatement: { LOIPOI_LABEL: 'ΛΟΙΠΟΙ' },
    BuildingProjection: {},
    ShareBasis: {},
    BillTerm: { billTermFitsExpense: () => ({ fits: true }), computeChargeTerm: () => 2026120100 }
  }));
  ({ startTelegramInboxCron, stopTelegramInboxCron, runInboxPollOnce, _clearRetries } = await import(
    '../jobs/telegramInboxScanner.js'
  ));
});

beforeEach(() => {
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'queueMicrotask'] });
  resetTelegram();
  resetDb();
  _clearRetries();
});

afterEach(async () => {
  stopTelegramInboxCron();
  await jest.advanceTimersByTimeAsync(0); // the aborted pass ends
  expect(jest.getTimerCount()).toBe(0); // nothing left that would keep jest from exiting
  jest.useRealTimers();
});

const ORG_A = { id: 'org-a', token: 'tok-a', chat: '501' };
const ORG_B = { id: 'org-b', token: 'tok-b', chat: '502' };
const configure = (...orgs) => {
  db.realms = orgs.map((o) => realmDoc(o.id, o.token, o.chat));
};
let uid = 1;
const textUpdate = (org, text) => ({
  update_id: uid++,
  message: { message_id: 10 + uid, date: Math.floor(Date.now() / 1000), chat: { id: Number(org.chat) }, from: { id: 1 }, text }
});
const pressUpdate = (org) => ({
  update_id: uid++,
  callback_query: { id: `cq-${uid}`, from: { id: 1 }, message: { message_id: 7, chat: { id: Number(org.chat) } }, data: 'vc:abcdefgh:y' }
});
const tick = (ms) => jest.advanceTimersByTimeAsync(ms);
const getsOf = (token) => tg.gets.filter((g) => g.token === token);
/** Advance in small steps until `pred` holds; the fake time it took. */
async function until(pred, limitMs = 10 * MIN, step = 100) {
  const from = Date.now();
  while (!pred()) {
    if (Date.now() - from > limitMs) throw new Error('never happened');
    await tick(step);
  }
  return Date.now() - from;
}

// ── must-hold 1: an update is handled within 2 s; the next long poll opens within 1 s ──

describe('must-hold 1: the bot answers the moment the update arrives', () => {
  it('a message that arrives while the long poll is open is answered within 2 s, and the next long poll opens within 1 s', async () => {
    configure(ORG_A);
    startTelegramInboxCron();
    await tick(10 * S);
    expect(tg.open).toBe(1); // a long poll is open
    const arrived = arrive(ORG_A.token, textUpdate(ORG_A, 'καλημέρα'));
    await tick(2 * S);
    const reply = tg.posts.find((x) => x.method === 'sendMessage');
    expect(reply).toBeDefined();
    expect(reply.at - arrived).toBeLessThanOrEqual(2 * S);
    // the pass that handled it ended; the next long poll is open within 1 s
    const next = tg.gets.find((g) => g.at >= reply.at);
    expect(next).toBeDefined();
    expect(next.at - reply.at).toBeLessThanOrEqual(1 * S);
    expect(next.offset).toBe(db.offsets[ORG_A.id] + 1); // the update was passed by the offset
  });

  it('for one organisation the long poll is 25 s, its own limit 35 s, the update kinds as before, and it can be aborted', async () => {
    configure(ORG_A);
    startTelegramInboxCron();
    await tick(0);
    const [g] = tg.gets;
    expect(g.timeout).toBe(25);
    expect(g.limit).toBe(35 * S);
    expect(JSON.parse(g.allowed)).toEqual(['message', 'callback_query']);
    expect(g.offset).toBe(1);
    expect(g.signal).toBeDefined();
  });
});

// ── must-hold 2: idle for five minutes ──────────────────────────────────────

describe('must-hold 2: idle, about three long polls a minute', () => {
  it('five idle minutes: 10 to 16 getUpdates, never two open at once; the stalled sweep and the record sweep once a minute', async () => {
    configure(ORG_A);
    startTelegramInboxCron();
    await tick(5 * MIN);
    const n = getsOf(ORG_A.token).length;
    expect(n).toBeGreaterThanOrEqual(10);
    expect(n).toBeLessThanOrEqual(16);
    expect(tg.maxOpenByToken).toBe(1);
    // D: the start-up sweep plus one a minute
    expect(db.stalledFinds).toBeGreaterThanOrEqual(5);
    expect(db.stalledFinds).toBeLessThanOrEqual(6);
    // the voice sweep's reads of the pending records: on the minute, not after every pass
    expect(db.pendingReads).toBeGreaterThanOrEqual(4);
    expect(db.pendingReads).toBeLessThanOrEqual(6);
  });

  it('a pass started while one runs makes no request (one pass at a time)', async () => {
    configure(ORG_A);
    startTelegramInboxCron();
    await tick(1 * S);
    expect(tg.open).toBe(1);
    expect(await runInboxPollOnce()).toBeNull();
    expect(tg.gets).toHaveLength(1);
    expect(tg.maxOpenByToken).toBe(1);
  });

  it('with no organisation configured: one pass a minute', async () => {
    configure();
    startTelegramInboxCron();
    await tick(10 * MIN);
    // passes at 0, 1, 2 … 10 minutes; the voice sweep's lookup is skipped off the minute
    expect(db.realmFinds).toBeGreaterThanOrEqual(10);
    expect(db.realmFinds).toBeLessThanOrEqual(22);
    expect(tg.gets).toHaveLength(0);
  });
});

// ── must-hold 3: errors never make a hot loop ───────────────────────────────

const ERRORS = [
  ['Telegram 401', () => httpError(401, 'Unauthorized')],
  ['Telegram 409 (another getUpdates)', () => httpError(409, 'Conflict: terminated by other getUpdates request')],
  ['Telegram 502', () => httpError(502, 'Bad Gateway')],
  ['the network down', () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })]
];

describe('must-hold 3: under a lasting error the pause grows 5, 15, 30, 60 s; a clean pass resets it', () => {
  it.each(ERRORS)('%s for ten minutes: at most 4 + 10 passes; then a clean pass → the next pause is 0,5 s', async (_n, error) => {
    configure(ORG_A);
    tg.fail = error;
    startTelegramInboxCron();
    await tick(10 * MIN);
    const passes = tg.gets.length;
    expect(passes).toBeLessThanOrEqual(14);
    expect(passes).toBeGreaterThanOrEqual(10); // the loop goes on
    // the pauses between the first passes: 5, 15, 30, 60, 60 s
    const gaps = tg.gets.slice(1, 6).map((g, i) => g.at - tg.gets[i].end);
    expect(gaps).toEqual([5 * S, 15 * S, 30 * S, 60 * S, 60 * S]);
    tg.fail = null;
    await until(() => tg.gets.some((g) => g.how === 'empty')); // the first clean pass
    const clean = tg.gets.findIndex((g) => g.how === 'empty');
    await until(() => tg.gets.length > clean + 1);
    expect(tg.gets[clean + 1].at - tg.gets[clean].end).toBe(500);
    // and the clean pass reset the growth: the next error pauses 5 s again, not 60 s
    tg.fail = error;
    await until(() => tg.gets.some((g, i) => i > clean && g.how === 'failed'));
    const failed = tg.gets.findIndex((g, i) => i > clean && g.how === 'failed');
    await until(() => tg.gets.length > failed + 1);
    expect(tg.gets[failed + 1].at - tg.gets[failed].end).toBe(5 * S);
    tg.fail = null;
  });

  it('a realm lookup that throws, for ten minutes: at most 4 + 10 passes, then 0,5 s after a clean pass', async () => {
    configure(ORG_A);
    db.realmFail = true;
    startTelegramInboxCron();
    await tick(10 * MIN);
    expect(db.realmFinds).toBeLessThanOrEqual(14);
    expect(db.realmFinds).toBeGreaterThanOrEqual(10);
    db.realmFail = false;
    await until(() => tg.gets.some((g) => g.how === 'empty'));
    await until(() => tg.gets.length > 1);
    expect(tg.gets[1].at - tg.gets[0].end).toBe(500);
  });
});

// ── amendment H: no progress is an error ────────────────────────────────────

describe('H: a pass that received updates and left the stored offset where it was pauses like an error', () => {
  it('a setOffset that resolves without saving, for ten minutes: at most 4 + 10 passes, pauses 5, 15, 30, 60, 60, the update handled at most once per pass', async () => {
    configure(ORG_A);
    db.offsetWritesLost = true;
    startTelegramInboxCron();
    await tick(5 * S);
    arrive(ORG_A.token, textUpdate(ORG_A, 'καλημέρα')); // answered by the open long poll
    await tick(10 * MIN);
    const passes = tg.gets.filter((g) => g.how === 'answered');
    expect(passes.length).toBeLessThanOrEqual(14);
    expect(passes.length).toBeGreaterThanOrEqual(10);
    expect(passes.slice(1, 6).map((g, i) => g.at - passes[i].end)).toEqual([5 * S, 15 * S, 30 * S, 60 * S, 60 * S]);
    // each pass handled the update once: one reply between one getUpdates and the next
    const replies = tg.posts.filter((x) => x.method === 'sendMessage');
    expect(replies).toHaveLength(passes.length);
    passes.forEach((g, i) => {
      const nextAt = passes[i + 1]?.at ?? Infinity;
      expect(replies.filter((x) => x.at >= g.end && x.at < nextAt)).toHaveLength(1);
    });
    expect(db.offsets[ORG_A.id]).toBeUndefined(); // never saved
    db.offsetWritesLost = false;
  });

  it('an update held on purpose (the ACK protocol retries it) is already an error pass: 5, 15, 30, 60 s, then the placeholder passes it', async () => {
    configure(ORG_A);
    db.existsFail = true; // the dialogue's lookup fails: the update is not handled, the offset held
    startTelegramInboxCron();
    await tick(5 * S);
    const u = textUpdate(ORG_A, 'καλημέρα');
    arrive(ORG_A.token, u);
    await tick(2 * MIN);
    const passes = tg.gets.filter((g) => g.how === 'answered');
    // four failed attempts, the offset held; the fifth (MAX_UPDATE_RETRIES) records the placeholder
    expect(passes).toHaveLength(5);
    expect(passes.slice(1).map((g, i) => g.at - passes[i].end)).toEqual([5 * S, 15 * S, 30 * S, 60 * S]);
    expect(passes.map((g) => g.offset)).toEqual(Array(5).fill(passes[0].offset));
    expect(db.offsets[ORG_A.id]).toBe(u.update_id); // passed after the fifth
    db.existsFail = false;
  });
});

// ── FIX-1 P1: «clean» means Telegram answered as Telegram does ──────────────

const res = (data, status = 200) => ({ status, data });
const ODD = [
  ['an empty list at once (the poll not held)', () => res({ ok: true, result: [] })],
  ['200 ok:false', () => res({ ok: false, error_code: 500, description: 'Internal' })],
  ['200 ok:false with a list', () => res({ ok: false, result: [] })],
  ['a body that is not JSON', () => res('upstream connect error')],
  ['ok:true without result', () => res({ ok: true })],
  ['ok:true with an object result', () => res({ ok: true, result: {} })],
  ['an HTML page after a 302', () => res('<!DOCTYPE html><html><body>Sign in</body></html>')],
  ['a 204', () => res('', 204)]
];
const gapsOf = (gets, n = 5) => gets.slice(1, n + 1).map((g, i) => g.at - gets[i].end);

describe('P1: only Telegram\'s own answer, held, makes a clean pass', () => {
  it.each(ODD)('%s, for ten minutes: at most 4 + 10 passes, the pauses 5, 15, 30, 60, 60 s', async (_n, answer) => {
    configure(ORG_A);
    tg.answer = answer;
    startTelegramInboxCron();
    await tick(10 * MIN);
    expect(tg.gets.length).toBeLessThanOrEqual(14);
    expect(tg.gets.length).toBeGreaterThanOrEqual(10);
    expect(gapsOf(tg.gets)).toEqual([5 * S, 15 * S, 30 * S, 60 * S, 60 * S]);
    tg.answer = null;
  });

  it.each(ODD.slice(1))('%s after the full hold (a proxy that waits), for ten minutes: the pauses 5, 15, 30, 60, 60 s', async (_n, answer) => {
    configure(ORG_A);
    tg.heldAnswer = answer;
    startTelegramInboxCron();
    await tick(10 * MIN);
    expect(tg.gets.length).toBeLessThanOrEqual(14);
    expect(tg.gets.length).toBeGreaterThanOrEqual(8);
    expect(gapsOf(tg.gets)).toEqual([5 * S, 15 * S, 30 * S, 60 * S, 60 * S]);
    tg.heldAnswer = null;
  });

  it('an empty list at once beside an organisation whose token cannot be decrypted: the same pauses', async () => {
    db.realms = [realmDoc('org-x', 'UNDECRYPTABLE', '509'), realmDoc(ORG_A.id, ORG_A.token, ORG_A.chat)];
    tg.answer = ODD[0][1];
    startTelegramInboxCron();
    await tick(10 * MIN);
    expect(tg.gets.length).toBeLessThanOrEqual(14);
    expect(gapsOf(tg.gets)).toEqual([5 * S, 15 * S, 30 * S, 60 * S, 60 * S]);
    tg.answer = null;
  });

  it('a stream of real updates (each poll answers at once WITH an update, the offset moves) stays at 0,5 s', async () => {
    configure(ORG_A);
    tg.stream = () => textUpdate(ORG_A, 'καλημέρα');
    startTelegramInboxCron();
    await tick(1 * MIN);
    expect(tg.gets.length).toBeGreaterThan(100);
    expect(gapsOf(tg.gets, 50)).toEqual(Array(50).fill(500));
    expect(tg.posts.filter((x) => x.method === 'sendMessage')).toHaveLength(tg.gets.length - (tg.gets.at(-1).how ? 0 : 1));
    tg.stream = null;
  });
});

// ── FIX-1 P2: the loop's own deadline on every getUpdates ───────────────────

describe('P2: a body that trickles is cut at T + 10 s', () => {
  it('the headers came and the body never ends: the request is aborted at 35 s, an error logged, the next poll after 5 s', async () => {
    configure(ORG_A);
    tg.trickle = true;
    startTelegramInboxCron();
    await tick(36 * S);
    expect(tg.gets[0].how).toBe('aborted');
    expect(tg.gets[0].end - tg.gets[0].at).toBe(35 * S);
    expect(db.errorLogs.some((m) => /poll failed/.test(m))).toBe(true);
    tg.trickle = false;
    await until(() => tg.gets.length > 1);
    expect(tg.gets[1].at - tg.gets[0].end).toBe(5 * S);
  });
});

// ── FIX-1 P3: a minute tick during the records' sweep is not lost ────────────

describe('P3: the minute that comes during the records\' sweep is kept for the next clean pass', () => {
  it('a sweep running across t = 60 s: the records are read again by the next clean pass, not a minute later', async () => {
    configure(ORG_A);
    db.pendingDelayMs = 40 * S; // the sweep that starts at 25 s ends at 65 s
    startTelegramInboxCron();
    await tick(100 * S);
    expect(db.pendingReadsAt[0]).toBe(T0 + 25 * S);
    // the next clean pass ends at 90,5 s (65,5 + 25): it reads the records again
    expect(db.pendingReadsAt[1]).toBe(T0 + 90.5 * S);
    db.pendingDelayMs = 0;
    stopTelegramInboxCron();
    await tick(40 * S); // the second sweep's slow read ends
  });
});

// ── FIX-1 P4: a 429 says how long to wait ───────────────────────────────────

const tooMany = (retryAfter) => () =>
  Object.assign(httpError(429, `Too Many Requests: retry after ${retryAfter}`), {
    response: { status: 429, data: { ok: false, error_code: 429, parameters: { retry_after: retryAfter } } }
  });

describe('P4: 429 retry_after is honoured (the larger of the step and retry_after + 1 s, at most 10 minutes)', () => {
  it.each([
    [90, [91, 91, 91, 91, 91]],
    [20, [21, 21, 30, 60, 60]],
    [2, [5, 15, 30, 60, 60]]
  ])('retry_after %i s → the pauses %j s', async (ra, pauses) => {
    configure(ORG_A);
    tg.fail = tooMany(ra);
    startTelegramInboxCron();
    await tick(10 * MIN);
    expect(gapsOf(tg.gets)).toEqual(pauses.map((x) => x * S));
    tg.fail = null;
  });

  it('retry_after of an hour → 10 minutes', async () => {
    configure(ORG_A);
    tg.fail = tooMany(3600);
    startTelegramInboxCron();
    await tick(25 * MIN);
    expect(gapsOf(tg.gets, 2)).toEqual([10 * MIN, 10 * MIN]);
    tg.fail = null;
  });
});

// ── FIX-2 Q1: «early» with many organisations ───────────────────────────────

const orgs = (n) => Array.from({ length: n }, (_, i) => ({ id: `org-${i + 1}`, token: `tok-${i + 1}`, chat: String(600 + i) }));

describe('Q1: an empty list is early when sooner than max(T − 3, T / 2) s', () => {
  it.each([7, 9, 13])('%i organisations answering an empty list at once, for ten minutes: the ladder, at most 4 + 10 passes', async (n) => {
    const list = orgs(n);
    configure(...list);
    tg.answer = ODD[0][1];
    startTelegramInboxCron();
    await tick(10 * MIN);
    const first = getsOf(list[0].token);
    expect(first.length).toBeLessThanOrEqual(14);
    expect(first.length).toBeGreaterThanOrEqual(10);
    expect(gapsOf(first)).toEqual([5 * S, 15 * S, 30 * S, 60 * S, 60 * S]);
    expect(tg.gets.length).toBe(first.length * n); // every organisation in every pass
    tg.answer = null;
  });

  it('13 organisations whose empty answers are held their 1 s: clean passes, 0,5 s apart', async () => {
    const list = orgs(13);
    configure(...list);
    startTelegramInboxCron();
    await tick(1 * MIN);
    expect(tg.gets.slice(0, 13).map((g) => g.timeout)).toEqual(Array(13).fill(1));
    const first = getsOf(list[0].token);
    // a pass: 13 polls of 1 s, then the 0,5 s pause
    expect(gapsOf(first, 3).map((g) => g)).toEqual([12.5 * S, 12.5 * S, 12.5 * S]);
    expect(tg.gets[13].at - tg.gets[12].end).toBe(500);
  });
});

// ── FIX-2 Q2: retry_after read safely; one organisation's error never stops the next ──

const tooManyWith = (retryAfter) => () => {
  const e = new Error('Request failed with status code 429');
  e.response = { status: 429, data: { ok: false, error_code: 429, parameters: { retry_after: retryAfter } } };
  return e;
};
const throwingValue = { [Symbol.toPrimitive]() { throw new Error('no conversion'); }, valueOf() { throw new Error('no value'); } };

describe('Q2: retry_after counts only as a finite number or a text of digits; B is polled in the same pass', () => {
  it.each([
    ['an object whose conversion throws', 5, () => throwingValue],
    ['an array', 5, () => [90]],
    ['true', 5, () => true],
    ["'abc'", 5, () => 'abc'],
    ['NaN', 5, () => NaN],
    ['Infinity', 5, () => Infinity],
    ["'90'", 91, () => '90']
  ])('A answers 429 with retry_after %s: B polled in the same pass, the pause %i s', async (_n, pauseS, value) => {
    const ra = value();
    configure(ORG_A, ORG_B);
    tg.failFor = { [ORG_A.token]: tooManyWith(ra) };
    startTelegramInboxCron();
    await tick(30 * S);
    const [a1] = getsOf(ORG_A.token);
    const [b1] = getsOf(ORG_B.token);
    expect(b1).toBeDefined();
    expect(b1.at).toBe(a1.end); // right after A's failure, in the same pass
    expect(b1.how).toBe('empty'); // held its 12 s
    await tick(pauseS * S);
    const a2 = getsOf(ORG_A.token)[1];
    expect(a2.at - b1.end).toBe(pauseS * S);
    tg.failFor = null;
  });
});

// ── FIX-1 P5: the pass's log line says stalled ──────────────────────────────

describe('P5: the pass\'s log line counts the stalled organisations', () => {
  it('a pass whose stored offset did not move logs errors=0 stalled=1', async () => {
    configure(ORG_A);
    db.offsetWritesLost = true;
    startTelegramInboxCron();
    await tick(5 * S);
    arrive(ORG_A.token, textUpdate(ORG_A, 'καλημέρα'));
    await tick(1 * S);
    expect(db.infos.filter((m) => /^telegram-inbox: realms=/.test(m))).toEqual([
      expect.stringMatching(/ errors=0 stalled=1$/)
    ]);
    db.offsetWritesLost = false;
  });
});

// ── must-hold 4: a pass that throws, a request that never answers ───────────

describe('must-hold 4: nothing ends the loop', () => {
  it('a pass that throws (its own log throws) does not end the loop, and pauses like an error', async () => {
    configure(ORG_A);
    db.realmFail = true;
    startTelegramInboxCron();
    db.logThrows = true; // from the first pass's end on: runInboxPollOnce's own log throws
    await tick(10 * MIN);
    expect(db.realmFinds).toBeLessThanOrEqual(14);
    expect(db.realmFinds).toBeGreaterThanOrEqual(10);
    db.realmFail = false;
    db.logThrows = false;
    await until(() => tg.gets.length > 0);
  });

  it('a getUpdates that never answers ends by its own limit (35 s) and the loop goes on', async () => {
    configure(ORG_A);
    tg.hang = true;
    startTelegramInboxCron();
    await tick(36 * S);
    // the client's limit and the poll's own deadline (P2) fall at the same 35 s: either ends it
    expect(['timed out', 'aborted']).toContain(tg.gets[0].how);
    expect(tg.gets[0].end - tg.gets[0].at).toBe(35 * S);
    tg.hang = false;
    await until(() => tg.gets.length > 1);
    expect(tg.gets[1].at - tg.gets[0].end).toBe(5 * S); // an error: the first pause
  });
});

// ── must-hold 5: stop ────────────────────────────────────────────────────────

describe('must-hold 5: stop ends the loop at once', () => {
  it('the open long poll is aborted within 1 s, and no request follows', async () => {
    configure(ORG_A, ORG_B);
    startTelegramInboxCron();
    await tick(3 * S);
    expect(tg.open).toBe(1);
    const stoppedAt = Date.now();
    stopTelegramInboxCron();
    await tick(0);
    expect(tg.open).toBe(0);
    expect(tg.gets[0].how).toBe('aborted');
    expect(tg.gets[0].end - stoppedAt).toBeLessThan(1 * S);
    expect(jest.getTimerCount()).toBe(0);
    const made = tg.gets.length + tg.posts.length;
    await tick(10 * MIN);
    expect(tg.gets.length + tg.posts.length).toBe(made);
    expect(tg.gets).toHaveLength(1); // the second organisation was not polled after the stop
  });

  it('stopped during the pause: no further pass', async () => {
    configure(ORG_A);
    tg.fail = ERRORS[0][1];
    startTelegramInboxCron();
    await tick(1 * S); // the failed pass, now in its 5 s pause
    expect(tg.gets).toHaveLength(1);
    stopTelegramInboxCron();
    await tick(10 * MIN);
    expect(tg.gets).toHaveLength(1);
  });

  it('stopped and started again: still never two long polls of one token at once', async () => {
    configure(ORG_A);
    startTelegramInboxCron();
    await tick(2 * S);
    stopTelegramInboxCron();
    startTelegramInboxCron();
    await tick(2 * MIN);
    expect(tg.maxOpenByToken).toBe(1);
    expect(tg.gets.length).toBeGreaterThan(1);
  });
});

// ── must-hold 6: two organisations ──────────────────────────────────────────

describe('must-hold 6: two organisations share the 25 s', () => {
  it('T = 12 each; an update of the second, arriving just after its poll closed, is handled within 12 + 2 s', async () => {
    configure(ORG_A, ORG_B);
    startTelegramInboxCron();
    await until(() => getsOf(ORG_B.token).some((g) => g.end != null)); // B's first poll closed
    expect(tg.gets.map((g) => g.timeout)).toEqual([12, 12]);
    expect(tg.gets.map((g) => g.limit)).toEqual([22 * S, 22 * S]);
    await tick(100);
    const arrived = arrive(ORG_B.token, textUpdate(ORG_B, 'καλημέρα'));
    await until(() => tg.posts.some((x) => x.method === 'sendMessage'), 20 * S);
    const reply = tg.posts.find((x) => x.method === 'sendMessage');
    expect(reply.body.chat_id).toBe(Number(ORG_B.chat));
    expect(reply.at - arrived).toBeLessThanOrEqual(14 * S);
    expect(tg.maxOpen).toBe(1); // the organisations are polled one after the other
  });
});

// ── must-hold 8: the press is answered in the pass that receives it ─────────

describe('must-hold 8: a press is answered before the next getUpdates', () => {
  it('answerCallbackQuery goes out in the same pass, within 2 s of the press', async () => {
    configure(ORG_A);
    startTelegramInboxCron();
    await tick(5 * S);
    const before = tg.log.length;
    const pressed = arrive(ORG_A.token, pressUpdate(ORG_A));
    await tick(2 * S);
    const answer = tg.posts.find((x) => x.method === 'answerCallbackQuery');
    expect(answer).toBeDefined();
    expect(answer.at - pressed).toBeLessThanOrEqual(2 * S);
    const after = tg.log.slice(before);
    expect(after.indexOf('answerCallbackQuery')).toBeGreaterThanOrEqual(0);
    expect(after.indexOf('answerCallbackQuery')).toBeLessThan(after.indexOf('getUpdates'));
  });
});
