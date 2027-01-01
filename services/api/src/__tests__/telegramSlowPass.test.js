/* eslint-env node, jest */
/**
 * BOTLIMIT: a read of the bot's path that WAITS (a lock, a slow disk) is not cut — a time limit
 * would turn «slow» into «failed», and an update that fails five times is set aside — it is
 * SAID in the log: a pass that runs for 2 minutes is logged by a timer, naming where it waits,
 * again every 2 minutes, and its end once. Nothing else changes: the message is handled once,
 * when the read answers; no attempt is counted; nothing is set aside.
 *
 * The fakes are those of telegramFastPoll.test.js (a fake Telegram, a fake mongo whose read of
 * the pending command can be made to wait, fake timers), with the error lines kept, and a gate
 * that holds every answer of the fake mongo. Names, chats and tokens are invented.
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
    gets: [], // every getUpdates: { token, at, end, how }
    posts: [], // every POST: { method, at, body }
    waiters: new Set(),
    open: 0,
    maxOpen: 0,
    fail: null, // () => Error: getUpdates fails at once
    seq: 900
  });
}
const canceled = () => Object.assign(new Error('canceled'), { code: 'ERR_CANCELED', name: 'CanceledError' });

async function get(url, opts = {}) {
  const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(url);
  if (!m || m[2] !== 'getUpdates') throw new Error(`unexpected GET ${url}`);
  const token = m[1];
  const p = opts.params || {};
  const call = { token, at: Date.now(), end: null, how: null };
  tg.gets.push(call);
  if (opts.signal?.aborted) {
    call.end = Date.now();
    call.how = 'aborted';
    throw canceled();
  }
  if (tg.fail) {
    call.end = Date.now();
    call.how = 'failed';
    throw tg.fail();
  }
  tg.open++;
  tg.maxOpen = Math.max(tg.maxOpen, tg.open);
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
      settle();
    }
    const ready = () =>
      tg.updates.filter((x) => x.token === token && x.update.update_id >= p.offset).map((x) => structuredClone(x.update));
    waiter.check = () => {
      const r = ready();
      if (r.length) finish('answered', () => resolve({ data: { ok: true, result: r } }));
    };
    // Telegram holds the request `timeout` seconds, then answers an empty list
    timers.push(setTimeout(() => finish('empty', () => resolve({ data: { ok: true, result: [] } })), (p.timeout || 0) * S));
    // the request's own time limit (axios `timeout`)
    if (opts.timeout) {
      timers.push(
        setTimeout(() => finish('timed out', () => reject(Object.assign(new Error('timeout exceeded'), { code: 'ECONNABORTED' }))), opts.timeout)
      );
    }
    opts.signal?.addEventListener('abort', onAbort);
    tg.waiters.add(waiter);
    waiter.check();
  });
}
async function post(url, body) {
  const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(url);
  if (!m) throw new Error(`unexpected POST ${url}`);
  tg.posts.push({ method: m[2], at: Date.now(), body: structuredClone(body) });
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
    calls: [], // every call: { what, at }
    gate: null, // a promise every answer waits for (a database that answers nothing)
    release: null, // opens the gate
    pendingDelayMs: 0, // the read of the pending command waits this long
    engineLookDelayMs: 0, // the engine's first look (the confirmed commands) waits this long
    infoThrows: null, // a pattern: an info line that matches it throws
    errorThrows: null, // a pattern: an error line that matches it throws
    infos: [],
    errorLogs: [],
    errorsAt: [], // when each error line was written
    created: []
  });
}
/** Holds every answer of the fake mongo until the returned function is called. */
function holdTheDatabase() {
  let open;
  db.gate = new Promise((r) => (open = r));
  db.release = () => {
    db.gate = null;
    db.release = null;
    open();
  };
  return db.release;
}
const note = (what) => db.calls.push({ what, at: Date.now() });
const realmDoc = (id, token, chat) => ({
  _id: id,
  name: `ΔΟΚΙΜΗ ${id}`,
  thirdParties: { telegram: { selected: true, botToken: token, adminChatId: chat } }
});
class Query {
  constructor(value, delayMs = 0) {
    this.value = value;
    this.delayMs = delayMs;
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
    if (db.gate) await db.gate;
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    return structuredClone(this.value);
  }
}
const answered = async (what, value) => {
  note(what);
  if (db.gate) await db.gate;
  return value;
};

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
          note('Realm.find');
          return new Query(db.realms);
        },
        findOne: () => {
          note('Realm.findOne');
          return new Query(null);
        }
      },
      TelegramOffset: {
        findOne: ({ realmId }) => {
          note('TelegramOffset.findOne');
          return new Query(db.offsets[realmId] ? { lastUpdateId: db.offsets[realmId] } : null);
        },
        updateOne: async ({ realmId }, { $set }) => {
          await answered('TelegramOffset.updateOne');
          db.offsets[realmId] = $set.lastUpdateId;
          return { matchedCount: 1 };
        }
      },
      InboxItem: {
        find: (q) => {
          // the minute's sweep of stalled rows has its own timer: it is told apart
          note(q.status === 'processing' ? 'the sweep' : 'InboxItem.find');
          return new Query([]);
        },
        findOne: (q) => {
          note('InboxItem.findOne');
          // a slow read: the pending command's, the first read of a dialogue turn
          return new Query(null, q.status === 'awaiting_confirmation' ? db.pendingDelayMs : 0);
        },
        exists: async (q) => {
          // the engine's first look, at every pass while no command was ever in EXECUTE mode
          if (q?.['voiceCommand.mode'] === 'execute' && db.engineLookDelayMs) {
            await new Promise((r) => setTimeout(r, db.engineLookDelayMs));
          }
          return answered('InboxItem.exists', null);
        },
        create: async (doc) => {
          await answered('InboxItem.create');
          db.created.push(doc);
          return { ...doc, _id: 'item-1' };
        },
        updateOne: () => answered('InboxItem.updateOne', { matchedCount: 0 })
      },
      Tenant: { find: () => new Query([]) },
      Building: { find: () => new Query([]), findOne: () => new Query(null) },
      Property: { find: () => new Query([]) },
      Bill: { find: () => new Query([]) }
    },
    logger: {
      info(m) {
        if (db.infoThrows?.test(String(m))) throw new Error('the log is broken');
        db.infos.push(String(m));
      },
      warn() {},
      error(m) {
        if (db.errorThrows?.test(String(m))) throw new Error('the log is broken');
        db.errorLogs.push(String(m));
        db.errorsAt.push(Date.now());
      },
      debug() {}
    },
    ServiceError: class extends Error {},
    Crypto: { encrypt: (v) => v, decrypt: (v) => v },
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
  // a pass still waiting (a test that stopped half-way) ends here: the loop's guard is the
  // module's, and a pass left running would silence the next test
  db.release?.();
  db.pendingDelayMs = 0;
  db.engineLookDelayMs = 0;
  await jest.advanceTimersByTimeAsync(10 * MIN);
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
const tick = (ms) => jest.advanceTimersByTimeAsync(ms);
const sent = () => tg.posts.filter((p) => p.method === 'sendMessage');
const slowLines = () => db.errorLogs.filter((m) => /the pass has been running/.test(m));
const endLines = () => db.errorLogs.filter((m) => /the pass ended after/.test(m));
const tooMany = () =>
  Object.assign(new Error('Request failed with status code 429'), {
    response: { status: 429, data: { ok: false, description: 'Too Many Requests', parameters: { retry_after: 600 } } }
  });

// first: it must hold on today's code too
describe('BOTLIMIT 2: an ordinary pass is never logged', () => {
  it('ten idle minutes of long polls, and a message answered at once: no line', async () => {
    configure(ORG_A, ORG_B);
    startTelegramInboxCron();
    await tick(3 * MIN);
    arrive(ORG_A.token, textUpdate(ORG_A, 'καλημέρα'));
    await tick(7 * MIN);
    expect(sent()).toHaveLength(1);
    expect(tg.gets.length).toBeGreaterThan(40); // the long polls went on, one after the other
    expect(slowLines()).toHaveLength(0);
    expect(endLines()).toHaveLength(0);
  });

  it('a read of 100 s: slow, under two minutes, no line', async () => {
    configure(ORG_A);
    db.pendingDelayMs = 100 * S;
    startTelegramInboxCron();
    await tick(1 * S);
    arrive(ORG_A.token, textUpdate(ORG_A, 'καλημέρα'));
    await tick(99 * S);
    expect(sent()).toHaveLength(0); // still waiting
    db.pendingDelayMs = 0;
    await tick(5 * MIN);
    expect(sent()).toHaveLength(1);
    expect(slowLines()).toHaveLength(0);
    expect(endLines()).toHaveLength(0);
  });
});

describe('BOTLIMIT 1: a read that waits five minutes is said, not cut', () => {
  it('lines at 2 and 4 minutes naming the update, the end once; the message answered once after the read; no attempt counted, nothing set aside', async () => {
    configure(ORG_A);
    db.pendingDelayMs = 5 * MIN;
    startTelegramInboxCron();
    await tick(10 * S);
    const update = textUpdate(ORG_A, 'καλημέρα');
    arrive(ORG_A.token, update);
    await tick(1 * MIN);
    expect(slowLines()).toHaveLength(0);
    await tick(70 * S); // 2 min 20 s: the pass started ~2 min 10 s ago, and the watch looks every 15 s
    expect(slowLines()).toHaveLength(1);
    expect(slowLines()[0]).toContain(`realm ${ORG_A.id}: update ${update.update_id}`);
    expect(slowLines()[0]).toMatch(/running for 1[23]\d s, /);
    db.pendingDelayMs = 0; // the read already waiting keeps its 5 minutes; the pass's later reads are fast
    expect(sent()).toHaveLength(0);
    await tick(2 * MIN);
    expect(slowLines()).toHaveLength(2);
    expect(slowLines()[1]).toMatch(/running for 2[34]\d s, /); // the seconds measured, not the threshold
    await tick(2 * MIN); // the read answers at 5 min 10 s
    expect(sent()).toHaveLength(1);
    expect(endLines()).toHaveLength(1);
    expect(endLines()[0]).toMatch(/^telegram-inbox: the pass ended after 3\d\d s$/);
    expect(db.errorLogs.filter((m) => /failed \(attempt/.test(m))).toHaveLength(0);
    expect(db.created).toHaveLength(0); // no placeholder
    expect(db.offsets[ORG_A.id]).toBe(update.update_id); // passed by the offset, once
    // a pass that ended is not watched any more, even through a long pause (Telegram's 429 asks ten minutes)
    tg.fail = tooMany;
    await tick(8 * MIN);
    expect(slowLines()).toHaveLength(2);
    expect(endLines()).toHaveLength(1);
    expect(sent()).toHaveLength(1);
  });
});

describe('BOTLIMIT 3: the line needs no database answer', () => {
  it('every answer of the database waits: the line comes from the timer alone, with no token and no text of the message', async () => {
    configure(ORG_A);
    startTelegramInboxCron();
    await tick(1 * S);
    const release = holdTheDatabase();
    const update = textUpdate(ORG_A, 'καλημέρα ΔΟΚΙΜΗ');
    arrive(ORG_A.token, update);
    await tick(1 * MIN);
    const calls = db.calls.length;
    const requests = tg.gets.length + tg.posts.length;
    await tick(80 * S);
    expect(slowLines()).toEqual([
      expect.stringMatching(
        new RegExp(`^telegram-inbox: the pass has been running for 1[23]\\d s, at realm ${ORG_A.id}: update ${update.update_id}$`)
      )
    ]);
    expect(slowLines()[0]).not.toMatch(/tok-a|καλημέρα|ΔΟΚΙΜΗ/);
    // meanwhile only the minute's sweep of stalled rows asked the database (its own timer), Telegram nothing
    expect(db.calls.slice(calls).filter((c) => c.what !== 'the sweep')).toEqual([]);
    expect(tg.gets.length + tg.posts.length).toBe(requests);
    release();
    await tick(1 * MIN);
    expect(sent()).toHaveLength(1);
    expect(endLines()).toHaveLength(1);
  });
});

describe('BOTLIMIT 4: the watch survives a stop and a start of the loop', () => {
  it('stopped and started again while a pass waits: one line at 2 and at 4 minutes, the end once, never a second long poll', async () => {
    configure(ORG_A, ORG_B);
    db.pendingDelayMs = 5 * MIN;
    startTelegramInboxCron();
    await tick(1 * S);
    const update = textUpdate(ORG_A, 'καλημέρα');
    arrive(ORG_A.token, update);
    await tick(30 * S);
    db.pendingDelayMs = 0;
    stopTelegramInboxCron();
    startTelegramInboxCron();
    startTelegramInboxCron(); // a second start changes nothing
    // the new loop's passes find the waiting one running: they poll nothing, and must not
    // restart its clock
    await tick(2 * MIN);
    expect(slowLines()).toHaveLength(1);
    expect(slowLines()[0]).toMatch(/running for 1[23]\d s, at realm org-a: update /);
    await tick(2 * MIN);
    expect(slowLines()).toHaveLength(2);
    expect(tg.maxOpen).toBe(1);
    await tick(2 * MIN); // the read answers at 5 min 1 s
    expect(sent()).toHaveLength(1);
    expect(endLines()).toHaveLength(1);
    await tick(5 * MIN);
    expect(slowLines()).toHaveLength(2);
    expect(endLines()).toHaveLength(1);
    expect(tg.maxOpen).toBe(1);
  });
});

describe('BOTLIMIT 5: a pass that throws', () => {
  it('a waiting pass that ends in a throw: the end once, nothing through the pauses that follow', async () => {
    configure(ORG_A);
    db.pendingDelayMs = 3 * MIN;
    startTelegramInboxCron();
    await tick(1 * S);
    arrive(ORG_A.token, textUpdate(ORG_A, 'καλημέρα'));
    await tick(2 * MIN + 20 * S);
    expect(slowLines()).toHaveLength(1);
    db.pendingDelayMs = 0;
    db.infoThrows = /^telegram-inbox: realms=/; // the pass's own summary throws: the pass throws
    await tick(1 * MIN);
    expect(db.errorLogs.filter((m) => /top-level failure/.test(m))).toHaveLength(1);
    expect(endLines()).toHaveLength(1);
    tg.fail = tooMany; // and the pauses after it grow
    await tick(10 * MIN);
    expect(slowLines()).toHaveLength(1);
    expect(endLines()).toHaveLength(1);
  });
});

describe('BOTLIMIT 6: the watch itself', () => {
  it('its timer does not keep the process alive, and a log line that throws does not escape it', async () => {
    const setIntervalSpy = jest.spyOn(globalThis, 'setInterval');
    try {
      configure(ORG_A);
      db.pendingDelayMs = 5 * MIN;
      startTelegramInboxCron();
      const watches = setIntervalSpy.mock.calls.map((c, i) => [c[1], i]).filter(([ms]) => ms < 60 * S);
      expect(watches).toHaveLength(1); // the watch: the only timer beside the minute's
      expect(setIntervalSpy.mock.results[watches[0][1]].value.hasRef()).toBe(false);
      await tick(1 * S);
      arrive(ORG_A.token, textUpdate(ORG_A, 'καλημέρα'));
      db.errorThrows = /the pass has been running/;
      await expect(tick(3 * MIN)).resolves.not.toThrow();
      db.errorThrows = null;
      db.pendingDelayMs = 0;
      await tick(3 * MIN);
      expect(sent()).toHaveLength(1); // the pass went on and the bot answered
      expect(endLines()).toHaveLength(1);
    } finally {
      setIntervalSpy.mockRestore();
    }
  });
});

// A pass run by hand while the loop polls no organisation: the loop's own passes are empty, and
// this one is watched as any pass is. Its work is injected (the reading of a bill, the replies).
const photoUpdate = (org) => ({
  update_id: uid++,
  message: {
    message_id: 10 + uid,
    date: Math.floor(Date.now() / 1000),
    chat: { id: Number(org.chat) },
    from: { id: 1 },
    photo: [{ file_id: `file-${uid}`, file_size: 1000 }]
  }
});
const realmOf = (org) => ({ realmId: org.id, botToken: org.token, adminChatId: org.chat });

describe('BOTLIMIT 7: a pass held by the full bill-reading queue', () => {
  it('seven bills: the line names the queue and claims nothing of the other replies, which go on meanwhile', async () => {
    startTelegramInboxCron();
    await tick(1 * S);
    const bills = Array.from({ length: 7 }, () => photoUpdate(ORG_A));
    const edits = [];
    let rows = 0;
    let acks = 0;
    let offset = 0;
    const pass = runInboxPollOnce({
      findTelegramRealms: async () => [realmOf(ORG_A)],
      getOffset: async () => offset,
      setOffset: async (_realm, value) => {
        offset = value;
      },
      getUpdates: async () => bills,
      handleVoiceCommand: async () => false,
      tryRecapture: undefined,
      hasInboxItem: async () => false,
      downloadFile: async () => ({ buffer: Buffer.from('ΔΟΚΙΜΗ'), fileName: 'photo.jpg' }),
      createInboxItem: async () => `item-${++rows}`,
      sendReply: async () => ++acks,
      editReply: async (_token, _chat, id) => {
        edits.push({ id, at: Date.now() });
      },
      // about 50 s to read each bill, as the OCR of one page
      parseBill: () => new Promise((r) => setTimeout(() => r({ success: false, error: 'ΔΟΚΙΜΗ' }), 50 * S)),
      archiveSource: undefined,
      updateInboxItem: async () => true
    });
    await tick(135 * S); // the pass started 1 s after the watch: it looks at 135 s
    // the sixth bill finds four waiting behind the one being read: the pass waits for the queue
    expect(slowLines()).toEqual([
      expect.stringMatching(
        new RegExp(
          `^telegram-inbox: the pass has been running for 1[23]\\d s, at realm ${ORG_A.id}: update ${bills[5].update_id}, waiting for the bill-reading queue$`
        )
      )
    ]);
    const lineAt = db.errorsAt[db.errorLogs.indexOf(slowLines()[0])];
    await tick(40 * S);
    // the queue answered the third bill after the line, in the same pass
    expect(edits.filter((e) => e.at > lineAt)).toHaveLength(1);
    expect(endLines()).toHaveLength(0);
    await tick(1 * MIN); // the wait gives up at 180 s and the pass ends
    expect(await pass).toEqual(expect.objectContaining({ updates: 7, ingested: 7 }));
    expect(endLines()).toHaveLength(1);
  });
});

describe('BOTLIMIT 8: a pass that waits in the confirmed commands', () => {
  it('the line names the confirmed commands', async () => {
    configure(ORG_A);
    startTelegramInboxCron();
    await tick(1 * S); // the start's own look at the engine is over
    db.engineLookDelayMs = 3 * MIN; // the pass's look, after its long poll, waits
    await tick(2 * MIN + 30 * S);
    expect(slowLines()).toEqual([
      expect.stringMatching(/^telegram-inbox: the pass has been running for 1[23]\d s, at the confirmed commands$/)
    ]);
    db.engineLookDelayMs = 0;
    await tick(1 * MIN);
    expect(endLines()).toHaveLength(1);
  });
});

describe('BOTLIMIT 9: the end line', () => {
  it('an end line that throws does not change what the pass returns', async () => {
    startTelegramInboxCron();
    await tick(1 * S);
    let answer;
    let first = true;
    const pass = runInboxPollOnce({
      // the pass's own lookup waits; the voice sweep's, after it, does not
      findTelegramRealms: () => (first ? ((first = false), new Promise((r) => (answer = r))) : Promise.resolve([]))
    });
    await tick(2 * MIN + 20 * S);
    expect(slowLines()).toHaveLength(1);
    db.errorThrows = /the pass ended/;
    answer([]);
    await tick(1 * S);
    await expect(pass).resolves.toEqual(expect.objectContaining({ realms: 0, errors: 0 }));
  });
});
