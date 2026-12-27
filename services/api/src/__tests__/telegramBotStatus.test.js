/* eslint-env node, jest */
/**
 * ORDER ALIVE, A1 · A2 (the answer) · A3 · must-hold 5: the REAL poll pass (`scanTelegramInbox`)
 * with stand-in deps for Telegram (`getUpdates`) and the offsets, and the REAL recorder
 * (`managers/telegramstatus.ts` `notePoll`) over a stand-in database: what is stored after each
 * getUpdates, how often, the bell's one notice per run of failures, the answer Settings reads,
 * and the poll unharmed by anything the record does. Names, chats and tokens are invented.
 */
import { jest } from '@jest/globals';

const ORG = 'org-alfa-000000000001';
const BOT_A = '900000001:bot-of-the-alive-tests';
const TOKEN = BOT_A;
const REGENERATED_A = '900000001:regenerated-bot-of-the-alive-tests';
const BOT = '900000001'; // its number before «:»
const CHAT = '777';
const T0 = Date.parse('2026-12-26T19:23:00.000Z'); // 21:23 in Athens
const S = 1000;
const MIN = 60 * S;
const NOTICE =
  'Το bot Telegram δεν λαμβάνει μηνύματα από 26/12/2026 21:23. Όσα στέλνετε περιμένουν στο Telegram έως 24 ώρες. Ελέγξτε τις Ρυθμίσεις, ενότητα «Τρίτοι».';

// ── the stand-in database ────────────────────────────────────────────────────────────────
const db = {};
function resetDb() {
  Object.assign(db, { offsets: {}, notices: [], writes: 0, failWrites: false, hangWrites: false, warns: [], errors: [], token: TOKEN });
}
const q = (v) => ({ lean: async () => (v == null ? v : structuredClone(v)) });
const isDate = (v) => Object.prototype.toString.call(v) === '[object Date]' && Number.isFinite(v.getTime());
function apply(doc, update) {
  for (const [k, v] of Object.entries(update.$set || {})) doc[k] = v instanceof Date ? new Date(v) : v;
  for (const k of Object.keys(update.$unset || {})) delete doc[k];
}
// (A7b) a filter of one bot: the document is that bot's or has none; else, as the unique realmId
// does with an upsert, a duplicate key
const ofBot = (doc, filter) => {
  if (typeof filter.botId === 'string') return doc.botId === filter.botId;
  // { $exists: true, $ne: bot }: a document of ANOTHER bot (A7c's take-over)
  if (filter.botId?.$ne !== undefined) return doc.botId !== undefined && doc.botId !== filter.botId.$ne;
  return !filter.$or || doc.botId === undefined || doc.botId === filter.$or[0].botId;
};
const duplicate = () => Object.assign(new Error('E11000 duplicate key error collection: telegramoffsets index: realmId_1'), { code: 11000 });
const TelegramOffset = {
  findOne: ({ realmId }) => q(db.offsets[realmId] ?? null),
  findOneAndUpdate: (filter, update, opts = {}) => ({
    lean: async () => {
      if (db.failWrites) {
        db.writes++;
        throw new Error('not primary');
      }
      if (db.hangWrites) return new Promise(() => {});
      let doc = db.offsets[filter.realmId];
      const another = doc && !ofBot(doc, filter);
      if (another) doc = undefined;
      // `$type` as the database reads it: only 'date' matches a stored instant
      if (doc && filter.pollFailingSince && !(filter.pollFailingSince.$type === 'date' && isDate(doc.pollFailingSince))) doc = undefined;
      if (!doc && filter.pollFailingSince) return null;
      if (another && opts.upsert) throw duplicate();
      db.writes++; // a write that changes (or makes) the document
      const existed = !!doc;
      if (!doc) {
        if (!opts.upsert) return null;
        doc = db.offsets[filter.realmId] = { realmId: filter.realmId, lastUpdateId: 0 };
      }
      const before = structuredClone(doc);
      apply(doc, update);
      return structuredClone(opts.new ? doc : existed ? before : null);
    }
  }),
  updateOne: async (filter, update, opts = {}) => {
    db.offsetWrites = (db.offsetWrites || 0) + 1;
    if (db.failUpdates) throw new Error('not primary');
    const doc = db.offsets[filter.realmId];
    if (doc && !ofBot(doc, filter)) {
      if (opts.upsert) throw duplicate();
      return { matchedCount: 0 };
    }
    if (!doc && (!opts.upsert || filter.botId?.$ne !== undefined)) return { matchedCount: 0 };
    apply((db.offsets[filter.realmId] = doc || { realmId: filter.realmId, lastUpdateId: 0 }), update);
    return { matchedCount: 1 };
  }
};
const InboxItem = {
  create: async (doc) => {
    if (db.notices.some((n) => n.realmId === doc.realmId && n.dedupeKey === doc.dedupeKey)) {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    }
    db.notices.push(structuredClone(doc));
    return doc;
  },
  updateMany: async (f, update) => {
    let n = 0;
    for (const item of db.notices) {
      if (item.realmId !== f.realmId || item.kind !== f.kind || item.status !== f.status || item.notice.code !== f['notice.code']) continue;
      Object.assign(item, update.$set);
      item.resolvedKey = item.dedupeKey;
      delete item.dedupeKey;
      n++;
    }
    return { modifiedCount: n };
  }
};

let scanTelegramInbox;
let status;
beforeAll(async () => {
  await jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      TelegramOffset,
      InboxItem,
      // the organisation as stored: its token now (A7b)
      Realm: { find: () => q([]), findOne: () => q({ _id: ORG, thirdParties: { telegram: { selected: true, botToken: db.token, adminChatId: CHAT } } }) }
    },
    logger: {
      info() {},
      debug() {},
      warn: (m) => db.warns.push(String(m)),
      error: (m) => db.errors.push(String(m))
    },
    ServiceError: class extends Error {
      constructor(message, statusCode) {
        super(message);
        this.statusCode = statusCode;
      }
    },
    Crypto: { encrypt: (v) => v, decrypt: (v) => v },
    Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) },
    Middlewares: {},
    OwnerStatement: { LOIPOI_LABEL: 'ΛΟΙΠΟΙ' },
    BuildingProjection: {},
    ShareBasis: {},
    BillTerm: { billTermFitsExpense: () => ({ fits: true }), computeChargeTerm: () => 2026120100 }
  }));
  ({ scanTelegramInbox } = await import('../jobs/telegramInboxScanner.js'));
  status = await import('../managers/telegramstatus.js');
});

let clock;
let answer; // what the next getUpdates does
let handled;
beforeEach(() => {
  resetDb();
  status._clearPollState();
  clock = T0;
  answer = () => [];
  handled = [];
});
const flush = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};
const httpError = (code, data) =>
  Object.assign(new Error(`Request failed with status code ${code}`), { response: { status: code, data } });
const REFUSED_401 = () => httpError(401, { ok: false, error_code: 401, description: 'Unauthorized' });
const text = (id) => ({ update_id: id, message: { message_id: 500 + id, date: 0, chat: { id: Number(CHAT) }, from: { id: 1 }, text: 'ποιοι πλήρωσαν;' } });

/** One pass of the poller over the one organisation, at `clock`. */
async function pass(more = {}) {
  const r = await scanTelegramInbox({
    now: () => new Date(clock),
    findTelegramRealms: async () => [{ realmId: ORG, realmName: 'ΔΟΚΙΜΗ', botToken: TOKEN, adminChatId: CHAT }],
    getOffset: async (realmId) => db.offsets[realmId]?.lastUpdateId || 0,
    setOffset: async (realmId, id) => {
      db.offsets[realmId] = { ...(db.offsets[realmId] || { realmId }), lastUpdateId: id };
    },
    getUpdates: async () => answer(),
    handleVoiceCommand: async (_realm, msg) => {
      handled.push(msg.message_id);
      return true;
    },
    sendReply: async () => 1,
    ...more
  });
  await flush();
  return r;
}
const stored = () => db.offsets[ORG];

describe('A1: what the poller records after every getUpdates', () => {
  it('A1: a success stores the time of the last successful poll; nothing of a failure', async () => {
    await pass();
    expect(stored()).toEqual({ realmId: ORG, lastUpdateId: 0, lastPollAt: new Date(T0), botId: BOT });
  });

  it('A1: a failure stores what failed and when the run began; the next failure keeps the start; a success clears it', async () => {
    answer = () => {
      throw REFUSED_401();
    };
    await pass();
    expect(stored()).toMatchObject({ pollError: 'token', pollErrorStatus: 401, pollFailingSince: new Date(T0) });
    clock += 2 * MIN;
    answer = () => {
      throw httpError(500, { ok: false, error_code: 500 });
    };
    await pass();
    expect(stored()).toMatchObject({ pollError: 'http', pollErrorStatus: 500, pollFailingSince: new Date(T0) });
    clock += 2 * MIN;
    answer = () => {
      throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    };
    await pass();
    expect(stored()).toMatchObject({ pollError: 'network', pollFailingSince: new Date(T0) });
    expect(stored()).not.toHaveProperty('pollErrorStatus');
    clock += 2 * MIN;
    answer = () => [];
    await pass();
    expect(stored()).toEqual({ realmId: ORG, lastUpdateId: 0, lastPollAt: new Date(T0 + 6 * MIN), botId: BOT });
  });

  it('A1: a 404, a web page, a 429 are told apart: only Telegram\'s own 401 / 404 is the token', async () => {
    const cases = [
      [httpError(404, { ok: false, error_code: 404, description: 'Not Found' }), 'token', 404],
      [httpError(404, '<html>Not Found</html>'), 'http', 404],
      [httpError(429, { ok: false, error_code: 429, parameters: { retry_after: 3 } }), 'http', 429],
      [new Error('getUpdates: not a Telegram answer (HTTP 200, ok=false)'), 'network', undefined]
    ];
    for (const [err, kind, code] of cases) {
      status._clearPollState();
      answer = () => {
        throw err;
      };
      await pass();
      expect([stored().pollError, stored().pollErrorStatus]).toEqual([kind, code]);
    }
  });

  it('A1: a status write never moves lastUpdateId', async () => {
    db.offsets[ORG] = { realmId: ORG, lastUpdateId: 21 };
    await pass();
    expect(stored().lastUpdateId).toBe(21);
    clock += 2 * MIN;
    answer = () => {
      throw REFUSED_401();
    };
    await pass();
    expect(stored().lastUpdateId).toBe(21);
    clock += 2 * MIN;
    answer = () => [text(22), text(23)];
    await pass();
    expect(stored().lastUpdateId).toBe(23);
    expect(handled).toEqual([522, 523]);
  });

  it('A1: the same state is written at most once a minute; a changed state at once', async () => {
    for (const dt of [0, 25 * S, 25 * S, 9 * S]) {
      clock += dt;
      await pass();
    }
    expect(db.writes).toBe(1); // 0 s; 25 s, 50 s, 59 s: no
    clock += 2 * S;
    await pass();
    expect(db.writes).toBe(2); // 61 s
    answer = () => {
      throw REFUSED_401();
    };
    clock += 5 * S;
    await pass();
    expect(db.writes).toBe(3); // the state changed
    clock += 5 * S;
    await pass();
    expect(db.writes).toBe(3);
  });

  it('A1: ten idle minutes of 25-second long polls: 9 status writes', async () => {
    for (let t = 0; t <= 10 * MIN; t += 25 * S) {
      clock = T0 + t;
      await pass();
    }
    expect(db.writes).toBe(9);
  });

  it.each([[null], [''], [0], ['1798335411000'], ['2026-12-26T19:00:00Z']])(
    'A1: a run start stored as %p (not an instant) begins the run anew',
    async (v) => {
      db.offsets[ORG] = { realmId: ORG, lastUpdateId: 5, pollFailingSince: v, pollError: 'token' };
      answer = () => {
        throw REFUSED_401();
      };
      await pass();
      expect(stored()).toMatchObject({ lastUpdateId: 5, pollFailingSince: new Date(T0) });
    }
  );

  it('A1: a poll ended by the loop\'s stop records nothing', async () => {
    const stop = new AbortController();
    answer = () => {
      stop.abort();
      throw Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' });
    };
    await scanTelegramInbox(
      {
        now: () => new Date(clock),
        findTelegramRealms: async () => [{ realmId: ORG, realmName: 'ΔΟΚΙΜΗ', botToken: TOKEN, adminChatId: CHAT }],
        getOffset: async () => 0,
        setOffset: async () => {},
        getUpdates: async () => answer()
      },
      stop.signal
    );
    await flush();
    expect(db.writes).toBe(0);
  });
});

describe('must-hold 5: the poll as before, whatever the record does', () => {
  it('the database refusing the status write: the poll and its updates unharmed, logged once as a warning', async () => {
    db.failWrites = true;
    answer = () => [text(1), text(2)];
    const r = await pass();
    expect(r).toMatchObject({ realms: 1, updates: 2, errors: 0, stalled: 0 });
    expect(handled).toEqual([501, 502]);
    expect(stored().lastUpdateId).toBe(2);
    expect(db.warns).toEqual([expect.stringMatching(/^telegram-status: realm org-alfa-000000000001: the bot's state was not recorded: not primary$/)]);
    expect(db.errors).toEqual([]);
  });

  it('a status write that never answers does not delay the pass', async () => {
    db.hangWrites = true;
    answer = () => [text(1)];
    const r = await Promise.race([pass(), new Promise((resolve) => setTimeout(() => resolve('held'), 2000))]);
    expect(r).toMatchObject({ updates: 1, errors: 0 });
    expect(handled).toEqual([501]);
  });

  it('a recorder that throws at once, or rejects, changes nothing of the poll', async () => {
    for (const notePoll of [
      () => {
        throw new Error('at once');
      },
      async () => {
        throw new Error('later');
      },
      () => undefined
    ]) {
      handled = [];
      db.offsets = {};
      answer = () => [text(1)];
      const r = await pass({ notePoll });
      expect(r).toMatchObject({ updates: 1, errors: 0 });
      expect(handled).toEqual([501]);
    }
  });

  it('a failed poll still counts as an error of the pass, with its log line unchanged', async () => {
    answer = () => {
      throw REFUSED_401();
    };
    const r = await pass();
    expect(r).toMatchObject({ realms: 1, errors: 1 });
    expect(db.errors).toEqual([`telegram-inbox: realm ${ORG} poll failed: Request failed with status code 401`]);
  });
});

describe('A3: one bell notice per run of failures', () => {
  const failEveryMinute = async (minutes) => {
    answer = () => {
      throw REFUSED_401();
    };
    for (let i = 0; i < minutes; i++) {
      await pass();
      clock += MIN;
    }
  };

  it('A3: a run of failures gives ONE notice once it has lasted ten minutes, not one per poll', async () => {
    await failEveryMinute(10); // 0 … 9 min
    expect(db.notices).toEqual([]);
    await failEveryMinute(6); // 10 … 15 min
    expect(db.notices).toEqual([
      {
        realmId: ORG,
        source: 'system',
        status: 'pending',
        kind: 'notice',
        notice: { code: 'telegram-bot-down', message: NOTICE, link: '/settings/thirdparties' },
        dedupeKey: `telegram-bot-down:${ORG}:${T0}`,
        createdDate: new Date(T0 + 10 * MIN),
        updatedDate: new Date(T0 + 10 * MIN)
      }
    ]);
  });

  it('A3: dismissed, it stays dismissed for its run (an api restart too); a later run gets a new one', async () => {
    await failEveryMinute(11);
    db.notices[0].status = 'dismissed';
    status._clearPollState(); // the api restarted
    await failEveryMinute(3);
    expect(db.notices.map((n) => n.status)).toEqual(['dismissed']);
    answer = () => [];
    await pass();
    clock += MIN;
    await failEveryMinute(11);
    expect(db.notices.map((n) => [n.status, n.dedupeKey])).toEqual([
      ['dismissed', `telegram-bot-down:${ORG}:${T0}`],
      ['pending', `telegram-bot-down:${ORG}:${T0 + 15 * MIN}`]
    ]);
  });

  it('A3: the bot back: the run\'s notice ends by itself, as the notices of a condition that is over', async () => {
    await failEveryMinute(11);
    answer = () => [];
    await pass();
    expect(db.notices).toEqual([
      expect.objectContaining({ status: 'dismissed', autoResolved: true, resolvedKey: `telegram-bot-down:${ORG}:${T0}`, updatedDate: new Date(T0 + 11 * MIN) })
    ]);
    expect(db.notices[0]).not.toHaveProperty('dedupeKey');
  });

  it('A3: the notice holds no token', async () => {
    await failEveryMinute(11);
    expect(JSON.stringify(db.notices) + JSON.stringify(db.offsets) + db.warns + db.errors).not.toContain(TOKEN.split(':')[1]);
  });
});

describe('A2: the answer Settings reads (GET /telegram/status)', () => {
  const on = { thirdParties: { telegram: { selected: true, botToken: 'enc:x', adminChatId: CHAT } } };
  const at = (ms) => new Date(T0 + ms);
  it.each([
    ['Telegram off', { thirdParties: { telegram: { selected: false, botToken: 'enc:x' } } }, { lastPollAt: at(0) }, { state: 'off' }],
    ['no token', { thirdParties: { telegram: { selected: true, botToken: '' } } }, null, { state: 'off' }],
    ['no thirdParties at all', {}, null, { state: 'off' }],
    ['no offsets document', on, null, { state: 'never' }],
    ['an old document without the new fields', on, { realmId: ORG, lastUpdateId: 21, updatedDate: at(-MIN) }, { state: 'never' }],
    ['a poll 4:59 ago', on, { lastPollAt: at(-(5 * MIN - S)) }, { state: 'working', lastPollAt: at(-(5 * MIN - S)).toISOString() }],
    ['a poll 5:01 ago, no error: the poller silent', on, { lastPollAt: at(-(5 * MIN + S)) }, { state: 'silent', since: '26/12/2026 21:17' }],
    ['the token refused', on, { lastPollAt: at(-HOUR()), pollError: 'token', pollErrorStatus: 401, pollFailingSince: at(0) }, { state: 'refused', since: '26/12/2026 21:23' }],
    ['another failure', on, { pollError: 'http', pollErrorStatus: 500, pollFailingSince: at(0) }, { state: 'failing', since: '26/12/2026 21:23' }],
    ['no answer', on, { pollError: 'network', pollFailingSince: at(0) }, { state: 'failing', since: '26/12/2026 21:23' }],
    ['a stored kind nobody wrote', on, { pollError: 'zzz', pollFailingSince: at(0) }, { state: 'failing', since: '26/12/2026 21:23' }],
    ['a run start that is not an instant', on, { pollError: 'token', pollFailingSince: '', lastPollAt: at(0) }, { state: 'working', lastPollAt: at(0).toISOString() }],
    ['a last poll that is not an instant', on, { lastPollAt: 0 }, { state: 'never' }],
    ['a last poll as text', on, { lastPollAt: '2026-12-26T19:23:00Z' }, { state: 'never' }],
    ['a last poll null', on, { lastPollAt: null }, { state: 'never' }]
  ])('A2: %s', (_name, realm, doc, expected) => {
    expect(status.botStatusOf(realm, doc, at(0))).toEqual(expected);
  });
  function HOUR() {
    return 60 * MIN;
  }

  it('A2: a summer date is in the organisation\'s clock too (UTC+3)', () => {
    expect(status.botStatusOf(on, { pollError: 'token', pollFailingSince: new Date('2026-07-01T21:05:00Z') }).since).toBe('02/07/2026 00:05');
  });

  it('A2: an administrator reads his organisation\'s state, never the token; any other role is refused', async () => {
    db.offsets[ORG] = { realmId: ORG, lastUpdateId: 3, pollError: 'token', pollErrorStatus: 401, pollFailingSince: new Date(T0) };
    db.offsets['org-other'] = { realmId: 'org-other', lastUpdateId: 1, lastPollAt: new Date() };
    const realm = { _id: ORG, thirdParties: { telegram: { selected: true, botToken: TOKEN, adminChatId: CHAT } } };
    const res = { json: (b) => (res.body = b) };
    await status.status({ realm, user: { role: 'administrator' } }, res);
    expect(res.body).toEqual({ state: 'refused', since: '26/12/2026 21:23' });
    expect(JSON.stringify(res.body)).not.toContain(TOKEN.split(':')[1]);
    for (const role of ['renter', 'tenant', undefined]) {
      await expect(status.status({ realm, user: { role } }, res)).rejects.toMatchObject({ statusCode: 403 });
    }
  });
});

describe('D2: the bot as stored is its number, or a one-way mark: never a character of the token', () => {
  const MARK = /^h[0-9a-f]{12}$/;
  it.each([
    ['900000001:abc-def', '900000001'],
    ['900000001:abc-def\n', '900000001'],
    ['  900000001:abc-def  ', '900000001'],
    ['', null],
    ['   ', null],
    [null, null]
  ])('D2: %j → %j', (typed, bot) => {
    expect(status.botIdOf(typed)).toBe(bot);
  });

  it.each([['the-secret-half-of-a-token'], [':'], ['900000001:'], ['abc:def'], ['9000 0001:abc'], ['**********'], ['900000001: abc def']])(
    'D2: %j has no Telegram shape: a mark that holds nothing of it',
    (typed) => {
      const mark = status.botIdOf(typed);
      expect(mark).toMatch(MARK);
      for (const part of typed.split(/[:\s]/).filter((x) => x.length >= 3)) expect(mark).not.toContain(part);
      expect(status.botIdOf(` ${typed}\n`)).toBe(mark); // the same, typed with spaces or a newline
      expect(status.botIdOf(`${typed}x`)).not.toBe(mark);
    }
  );

  it('D2: a pass with a token of no shape: the stored document and the log hold nothing of it', async () => {
    const typed = 'the-secret-half-of-a-token';
    const realms = [{ realmId: ORG, realmName: 'ΔΟΚΙΜΗ', botToken: typed, adminChatId: CHAT }];
    db.token = typed;
    for (const answerOf of [() => [text(1)], () => Promise.reject(REFUSED_401()), () => []]) {
      await scanTelegramInbox({
        now: () => new Date(clock),
        findTelegramRealms: async () => realms,
        getUpdates: async () => answerOf(),
        handleVoiceCommand: async () => true
      });
      await flush();
      clock += 2 * MIN;
    }
    expect(stored().botId).toMatch(MARK);
    expect(JSON.stringify(db.offsets) + db.warns.join() + db.errors.join()).not.toContain('secret-half');
  });
});

describe('A7b: an offset is only ever written for the bot the organisation has now', () => {
  const TOKEN2 = '900000002:second-bot-of-the-alive-tests';
  const BOT2 = '900000002';
  let asked;
  beforeEach(() => {
    asked = [];
  });
  /** A pass with the REAL offsets (`_getOffset`, `_setOffset`); the organisation's token as stored when it begins. */
  async function realPass(updatesOf) {
    const realms = [{ realmId: ORG, realmName: 'ΔΟΚΙΜΗ', botToken: db.token, adminChatId: CHAT }];
    const r = await scanTelegramInbox({
      now: () => new Date(clock),
      findTelegramRealms: async () => realms,
      getUpdates: async (token, offset) => {
        asked.push([token.split(':')[0], offset]);
        return updatesOf(token, offset);
      },
      handleVoiceCommand: async (_realm, msg) => {
        handled.push(msg.message_id);
        return true;
      },
      sendReply: async () => 1
    });
    await flush();
    return r;
  }

  it('A7b: the save lands while the old bot\'s poll is held; its update moves nothing of the new bot, whose first message is answered', async () => {
    db.offsets[ORG] = { realmId: ORG, lastUpdateId: 500, botId: BOT };
    let release;
    const held = new Promise((resolve) => (release = resolve));
    const first = realPass(async (token) => {
      await held;
      return token === TOKEN ? [text(501)] : [];
    });
    await flush();
    expect(asked).toEqual([[BOT, 501]]); // bot 1's long poll, held
    // the save: bot 2's token stored, the reset of A7 with bot 2's number
    db.token = TOKEN2;
    await status.resetPollStatus(ORG, { offset: true, botId: BOT2 });
    release();
    await first;
    expect(handled).toEqual([1001]); // the old bot's message, handled by its pass as before
    expect(stored()).toEqual({ realmId: ORG, lastUpdateId: 0, botId: BOT2, updatedDate: expect.any(Date) });
    expect(status.botStatusOf({ thirdParties: { telegram: { selected: true, botToken: 'x' } } }, stored(), new Date(clock)).state).toBe('never');
    // the next pass polls bot 2 from its beginning
    asked = [];
    await realPass(async () => [text(1)]);
    expect(asked).toEqual([[BOT2, 1]]);
    expect(handled).toEqual([1001, 501]);
    expect(stored()).toMatchObject({ lastUpdateId: 1, botId: BOT2, lastPollAt: new Date(clock) });
  });

  it('A7b: one bot, many passes, a document from before (no bot): the offset advances as today; its first write adds the bot', async () => {
    db.offsets[ORG] = { realmId: ORG, lastUpdateId: 21 };
    await realPass(async () => [text(22), text(23)]);
    expect(stored()).toMatchObject({ lastUpdateId: 23, botId: BOT });
    clock += 2 * MIN;
    await realPass(async () => [text(24)]);
    clock += 2 * MIN;
    await realPass(async () => []);
    expect(asked).toEqual([
      [BOT, 22],
      [BOT, 24],
      [BOT, 25]
    ]);
    expect(handled).toEqual([522, 523, 524]); // none twice, none skipped
    expect(stored()).toMatchObject({ lastUpdateId: 24, botId: BOT });
  });

  it('A7b: a regenerated token of the same bot: the offset continues', async () => {
    db.offsets[ORG] = { realmId: ORG, lastUpdateId: 30, botId: BOT };
    db.token = REGENERATED_A;
    await realPass(async () => [text(31)]);
    expect(asked).toEqual([[BOT, 31]]);
    expect(stored()).toMatchObject({ lastUpdateId: 31, botId: BOT });
  });

  it('A7c: an idle first pass after a restore (the document another bot\'s, its id higher): taken over with 0; the next message answered, the stored id its own', async () => {
    db.offsets[ORG] = { realmId: ORG, lastUpdateId: 6, botId: BOT2, lastPollAt: new Date(T0 - 60 * MIN) };
    await realPass(async () => []);
    expect(stored()).toMatchObject({ lastUpdateId: 0, botId: BOT, lastPollAt: new Date(clock) });
    clock += MIN;
    await realPass(async (_token, offset) => (offset <= 5 ? [text(5)] : []));
    expect(asked).toEqual([
      [BOT, 1],
      [BOT, 1]
    ]);
    expect(handled).toEqual([505]);
    expect(stored()).toMatchObject({ lastUpdateId: 5, botId: BOT });
  });

  it('A7c: a document seeded with another bot and a higher id: idle passes, then the current bot\'s message answered', async () => {
    db.offsets[ORG] = { realmId: ORG, lastUpdateId: 950, botId: '900000077', pollError: 'token', pollFailingSince: new Date(T0 - 60 * MIN) };
    for (let i = 0; i < 3; i++) {
      await realPass(async () => []);
      clock += 2 * MIN;
    }
    expect(stored()).toEqual({ realmId: ORG, lastUpdateId: 0, botId: BOT, lastPollAt: expect.any(Date), updatedDate: expect.any(Date) });
    await realPass(async (_token, offset) => (offset <= 3 ? [text(3)] : []));
    expect(asked.map(([, offset]) => offset)).toEqual([1, 1, 1, 1]);
    expect(handled).toEqual([503]);
    expect(stored()).toMatchObject({ lastUpdateId: 3, botId: BOT });
  });

  it('A7c: the reset of a save failing (only logged): the new bot\'s next message is answered, the stored id its own', async () => {
    db.offsets[ORG] = { realmId: ORG, lastUpdateId: 500, botId: BOT };
    db.token = TOKEN2;
    db.failUpdates = true;
    await status.resetPollStatus(ORG, { offset: true, botId: BOT2 });
    db.failUpdates = false;
    expect(db.warns).toEqual([expect.stringMatching(/the bot's state was not reset/)]);
    expect(stored()).toMatchObject({ lastUpdateId: 500, botId: BOT });
    await realPass(async () => []);
    clock += MIN;
    await realPass(async (_token, offset) => (offset <= 1 ? [text(1)] : []));
    expect(asked).toEqual([
      [BOT2, 1],
      [BOT2, 1]
    ]);
    expect(handled).toEqual([501]);
    expect(stored()).toMatchObject({ lastUpdateId: 1, botId: BOT2 });
  });

  it('A7c: the offset write alone takes a document of another bot over: its number, the bot\'s own id, a fresh status', async () => {
    db.offsets[ORG] = { realmId: ORG, lastUpdateId: 700, botId: '900000077', pollError: 'http', pollErrorStatus: 500, pollFailingSince: new Date(T0) };
    const realms = [{ realmId: ORG, realmName: 'ΔΟΚΙΜΗ', botToken: db.token, adminChatId: CHAT }];
    await scanTelegramInbox({
      now: () => new Date(clock),
      findTelegramRealms: async () => realms,
      getUpdates: async () => [text(1), text(2)],
      notePoll: async () => {}, // no status write: the offset write alone
      handleVoiceCommand: async (_realm, msg) => {
        handled.push(msg.message_id);
        return true;
      }
    });
    await flush();
    expect(handled).toEqual([501, 502]);
    expect(stored()).toEqual({ realmId: ORG, lastUpdateId: 2, botId: BOT, updatedDate: expect.any(Date) });
  });

  it('A7b: a document of another bot (a backup restored): the bot of the organisation now starts from its beginning and takes it over', async () => {
    db.offsets[ORG] = { realmId: ORG, lastUpdateId: 900, botId: '900000077' };
    await realPass(async () => [text(1)]);
    expect(asked).toEqual([[BOT, 1]]);
    expect(handled).toEqual([501]);
    expect(stored()).toMatchObject({ lastUpdateId: 1, botId: BOT });
  });
});
