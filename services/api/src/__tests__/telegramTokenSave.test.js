/* eslint-env node, jest */
/**
 * ORDER ALIVE, A4 · A5 · A6: the REAL `update` (PATCH /realms/:id) and `add` (POST /realms) of an
 * organisation, with a stand-in Telegram (fetch) and a stand-in database. A new or changed token is
 * asked of Telegram (`getMe`) before anything is stored: refused only on Telegram's own 401 / 404,
 * saved as before when Telegram cannot be reached or answers anything else. A token of a bot that
 * another organisation with Telegram on uses is refused first. No token in a log, an error or an
 * answer. Names, chats and tokens are invented; nothing reaches the real Telegram.
 */
import { jest } from '@jest/globals';

const ME = 'dokimi.alfa@example.invalid';
const ORG = 'org-alfa-000000000001';
const TWIN = 'org-beta-000000000002';
const BOT_A = '900000001:bot-of-the-alive-tests';
const TOKEN = BOT_A; // the bot «900000001»
const REGENERATED = '900000001:bot-regenerated-for-alive'; // the same bot, a new token
const OTHER = '900000002:other-bot-for-alive'; // another bot
const PLACEHOLDER = '**********';
const REFUSED = 'Το Telegram δεν αναγνωρίζει αυτό το token bot.';
const SHARED =
  'Αυτό το bot Telegram χρησιμοποιείται ήδη από άλλον οργανισμό. Κάθε οργανισμός χρειάζεται δικό του bot. Δημιουργήστε ένα με το @BotFather.';

const enc = (v) => `enc:${v}`;
const db = { realms: [], saved: [], sets: [], resets: [], dismissed: [] };
const lines = [];
const logAs = (level) => (m) => lines.push([level, String(m)]);

// ── the stand-in Telegram: fetch ─────────────────────────────────────────────────────────
const tg = { calls: [], mode: 'ok' };
const json = (status, body) => ({ status, json: async () => body });
const page = (status) => ({
  status,
  json: async () => {
    throw new SyntaxError('Unexpected token < in JSON');
  }
});
globalThis.fetch = async (url, opts = {}) => {
  const m = /^https:\/\/api\.telegram\.org\/bot(.*)\/getMe$/s.exec(String(url));
  if (!m) throw new Error(`refused: only Telegram's getMe may be asked here (${String(url).length} characters)`);
  tg.calls.push({ token: m[1], signal: opts.signal });
  switch (tg.mode) {
    case 'ok':
      return json(200, { ok: true, result: { id: 900000001, is_bot: true } });
    case '401':
      return json(401, { ok: false, error_code: 401, description: 'Unauthorized' });
    case '404':
      return json(404, { ok: false, error_code: 404, description: 'Not Found' });
    case '429':
      return json(429, { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 5 } });
    case '500':
      return json(500, { ok: false, error_code: 500, description: 'Internal Server Error' });
    case 'page200':
      return page(200);
    case 'page404':
      return page(404);
    case 'down':
      throw Object.assign(new TypeError(`fetch failed ${url}`), { cause: { code: 'ECONNREFUSED' } });
    case 'silent':
      // no answer: only the request's own time limit ends it
      return new Promise((resolve, reject) =>
        opts.signal.addEventListener('abort', () => reject(Object.assign(new Error(`aborted ${url}`), { name: 'TimeoutError' })))
      );
    default:
      throw new Error('no mode');
  }
};

// ── the stand-in database ────────────────────────────────────────────────────────────────
const lean = (v) => ({ lean: async () => structuredClone(v) });
function storedDoc(realm) {
  const stored = structuredClone(realm);
  return {
    ...structuredClone(realm),
    toObject: () => structuredClone(stored),
    set(v) {
      db.sets.push(structuredClone(v));
      this._next = structuredClone(v);
    },
    async save() {
      const next = { ...this._next, _id: realm._id };
      // the schema declares no `botTokenUpdated`: mongoose drops it
      if (next.thirdParties?.telegram) delete next.thirdParties.telegram.botTokenUpdated;
      db.saved.push(structuredClone(next));
      const i = db.realms.findIndex((r) => r._id === realm._id);
      if (i >= 0) db.realms[i] = structuredClone(next);
      return structuredClone(next);
    }
  };
}
class Realm {
  constructor(body) {
    Object.assign(this, structuredClone(body));
    this._id = this._id || 'org-new-000000000003';
  }
  async save() {
    db.saved.push(structuredClone({ ...this }));
    return this;
  }
}
Realm.findOne = async ({ _id }) => {
  const r = db.realms.find((x) => x._id === _id);
  return r ? storedDoc(r) : null;
};
Realm.find = (filter) =>
  lean(
    db.realms.filter(
      (r) => r._id !== filter._id.$ne && r.thirdParties?.telegram?.selected === filter['thirdParties.telegram.selected']
    )
  );

let realmManager;
beforeAll(async () => {
  class ServiceError extends Error {
    constructor(message, statusCode) {
      super(message);
      this.statusCode = statusCode;
    }
  }
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Realm,
      Account: { find: () => lean([]) },
      TelegramOffset: {
        updateOne: async (filter, update) => {
          db.resets.push({ filter, update });
          return { matchedCount: 1 };
        }
      },
      InboxItem: {
        updateMany: async (filter) => {
          db.dismissed.push(filter);
          return { modifiedCount: 0 };
        }
      }
    },
    ServiceError,
    Crypto: {
      encrypt: enc,
      decrypt: (v) => {
        if (!String(v).startsWith('enc:')) throw new Error('bad decrypt');
        return String(v).slice(4);
      }
    },
    logger: { info: logAs('info'), warn: logAs('warn'), error: logAs('error'), debug: logAs('debug') },
    Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) },
    Middlewares: {}
  }));
  delete process.env.TELEGRAM_API_URL;
  realmManager = await import('../managers/realmmanager.js');
});

const realmOf = (id, telegram, more = {}) => ({
  _id: id,
  name: `ΔΟΚΙΜΗ ${id.slice(4, 8).toUpperCase()}`,
  locale: 'el',
  currency: 'EUR',
  members: [{ email: ME, role: 'administrator' }],
  applications: [],
  thirdParties: telegram ? { telegram } : {},
  ...more
});
beforeEach(() => {
  Object.assign(db, { realms: [], saved: [], sets: [], resets: [], dismissed: [] });
  lines.length = 0;
  tg.calls.length = 0;
  tg.mode = 'ok';
});

/** PATCH /realms/:id of ORG as the form sends it: `telegram` the form's Telegram part. */
async function save(telegram, { body = {}, id = ORG } = {}) {
  const stored = db.realms.find((r) => r._id === id);
  const req = {
    realm: { _id: id, name: stored.name, applications: [] },
    realms: [{ _id: { toString: () => id }, name: stored.name }],
    user: { email: ME, role: 'administrator' },
    body: {
      ...structuredClone(stored),
      ...(telegram ? { thirdParties: { ...(stored.thirdParties || {}), telegram } } : {}),
      ...body
    }
  };
  const res = { json: (b) => (res.body = b), status: () => res };
  try {
    await realmManager.update(req, res);
    return { status: 200, body: res.body };
  } catch (err) {
    return { status: err.statusCode, message: err.message, el: err.el };
  }
}
const typed = (token, more = {}) => ({ selected: true, botToken: token, botTokenUpdated: true, adminChatId: '777', ...more });
const storedTelegram = (id = ORG) => db.realms.find((r) => r._id === id).thirdParties?.telegram;
const everything = () => JSON.stringify({ lines, saved: db.saved, sets: db.sets });

describe('A4: a new or changed token is asked of Telegram when it is saved', () => {
  beforeEach(() => db.realms.push(realmOf(ORG, { selected: false })));

  it.each([['401'], ['404']])('A4: Telegram refuses the token (%s): 409 with the sentence, nothing of the save stored', async (mode) => {
    tg.mode = mode;
    const r = await save(typed(TOKEN), { body: { name: 'ΔΟΚΙΜΗ ΑΛΛΑΓΗ', companyInfo: { name: 'ΔΟΚΙΜΗ ΕΠΕ' } } });
    expect(r).toEqual({ status: 409, message: REFUSED, el: true });
    expect(db.sets).toEqual([]);
    expect(db.saved).toEqual([]);
    expect(storedTelegram()).toEqual({ selected: false });
    expect(db.realms[0].name).toBe('ΔΟΚΙΜΗ ALFA');
    expect(tg.calls.map((c) => c.token)).toEqual([TOKEN]);
  });

  it('A4: a good token: saved (ciphered), one call, at the address of the poller, with a time limit', async () => {
    const r = await save(typed(TOKEN));
    expect(r.status).toBe(200);
    expect(storedTelegram()).toMatchObject({ selected: true, botToken: enc(TOKEN), adminChatId: '777' });
    expect(tg.calls).toHaveLength(1);
    expect(tg.calls[0].signal).toBeInstanceOf(AbortSignal);
    expect(r.body.thirdParties.telegram.botToken).toBe(PLACEHOLDER);
  });

  it.each([['down'], ['429'], ['500'], ['page200'], ['page404']])(
    'A4: Telegram cannot be reached or answers otherwise (%s): saved as today',
    async (mode) => {
      tg.mode = mode;
      const r = await save(typed(TOKEN));
      expect(r.status).toBe(200);
      expect(storedTelegram().botToken).toBe(enc(TOKEN));
      expect(lines.filter(([level]) => level === 'warn').map(([, m]) => m)).toEqual([
        expect.stringMatching(/^telegram: a bot token was saved unchecked: /)
      ]);
    }
  );

  it(
    'A4: no answer within the limit: saved after about five seconds',
    async () => {
      tg.mode = 'silent';
      const from = Date.now();
      const r = await save(typed(TOKEN));
      expect(r.status).toBe(200);
      expect(storedTelegram().botToken).toBe(enc(TOKEN));
      expect(Date.now() - from).toBeGreaterThanOrEqual(4900);
      expect(Date.now() - from).toBeLessThan(8000);
    },
    12_000
  );

  it('A4: a save that leaves the token as it was asks nothing (no flag, the same token typed again, the dots)', async () => {
    await save(typed(TOKEN));
    tg.calls.length = 0;
    expect((await save({ selected: true, botToken: PLACEHOLDER, botTokenUpdated: false, adminChatId: '778' })).status).toBe(200);
    expect((await save(typed(TOKEN, { adminChatId: '779' }))).status).toBe(200);
    expect((await save(typed(PLACEHOLDER, { adminChatId: '780' }))).status).toBe(200);
    expect((await save(undefined, { body: { name: 'ΔΟΚΙΜΗ ΑΛΛΗ' } })).status).toBe(200);
    expect(tg.calls).toEqual([]);
    // the dots never replace the stored token
    expect(storedTelegram()).toMatchObject({ botToken: enc(TOKEN), adminChatId: '780' });
  });

  it('A4: an empty token asks nothing and is stored empty, as today', async () => {
    expect((await save(typed(''))).status).toBe(200);
    expect(tg.calls).toEqual([]);
    expect(storedTelegram().botToken).toBe('');
  });

  it('A4: a token of spaces, without «:», or ending in a newline is asked like any other: Telegram decides', async () => {
    tg.mode = '404';
    for (const t of ['   ', 'nocolonatall', `${TOKEN}\n`]) {
      const r = await save(typed(t));
      expect(r).toEqual({ status: 409, message: REFUSED, el: true });
    }
    expect(tg.calls.map((c) => c.token)).toEqual(['   ', 'nocolonatall', `${TOKEN}\n`]);
    expect(db.saved).toEqual([]);
    tg.mode = 'ok';
    expect((await save(typed(`${TOKEN}\n`))).status).toBe(200);
    expect(storedTelegram().botToken).toBe(enc(`${TOKEN}\n`));
  });
});

describe('A5: one bot, one organisation', () => {
  beforeEach(() => {
    db.realms.push(realmOf(ORG, { selected: false }));
    db.realms.push(realmOf(TWIN, { selected: true, botToken: enc(TOKEN), adminChatId: '888' }));
  });

  it('A5: the token of a bot another organisation uses: 409 with the sentence, nothing stored, Telegram not asked', async () => {
    const r = await save(typed(TOKEN), { body: { name: 'ΔΟΚΙΜΗ ΑΛΛΑΓΗ' } });
    expect(r).toEqual({ status: 409, message: SHARED, el: true });
    expect(db.sets).toEqual([]);
    expect(db.saved).toEqual([]);
    expect(tg.calls).toEqual([]);
    // which organisation holds it is never said
    expect(r.message).not.toMatch(/BETA|888|org-beta/);
  });

  it('A5: a regenerated token of the same bot is refused too', async () => {
    expect(await save(typed(REGENERATED))).toEqual({ status: 409, message: SHARED, el: true });
  });

  it('A5: a token of another bot is saved', async () => {
    expect((await save(typed(OTHER))).status).toBe(200);
    expect(storedTelegram().botToken).toBe(enc(OTHER));
  });

  it('A5: the twin switched off: saved', async () => {
    db.realms[1].thirdParties.telegram.selected = false;
    expect((await save(typed(TOKEN))).status).toBe(200);
  });

  it('A5: the organisation saving its own token again is never its own twin', async () => {
    expect((await save(typed(OTHER))).status).toBe(200);
    expect((await save(typed(OTHER), { body: { name: 'ΔΟΚΙΜΗ ΑΛΛΗ' } })).status).toBe(200);
    // and the twin saving ITS token again
    expect((await save(typed(TOKEN, { adminChatId: '889' }), { id: TWIN })).status).toBe(200);
  });

  it('A5: a regenerated token of its OWN bot is saved: an organisation is never its own twin', async () => {
    db.realms[1].thirdParties.telegram.selected = false;
    expect((await save(typed(TOKEN))).status).toBe(200);
    expect((await save(typed(REGENERATED))).status).toBe(200);
    expect(storedTelegram().botToken).toBe(enc(REGENERATED));
    expect(tg.calls).toHaveLength(2);
  });

  it('A5: switching on beside a twin that is on, with a stored token of the same bot: refused', async () => {
    db.realms[0].thirdParties.telegram = { selected: false, botToken: enc(REGENERATED), adminChatId: '777' };
    const r = await save({ selected: true, botToken: PLACEHOLDER, botTokenUpdated: false, adminChatId: '777' });
    expect(r).toEqual({ status: 409, message: SHARED, el: true });
    expect(storedTelegram().selected).toBe(false);
    expect(tg.calls).toEqual([]);
  });

  it('A5: a save beside a twin while switched off is not refused (an organisation off is not counted)', async () => {
    expect((await save(typed(OTHER, { selected: false }))).status).toBe(200);
  });

  it('A5: an organisation already sharing keeps saving its other settings', async () => {
    db.realms[0].thirdParties.telegram = { selected: true, botToken: enc(TOKEN), adminChatId: '777' };
    const r = await save({ selected: true, botToken: PLACEHOLDER, botTokenUpdated: false, adminChatId: '777' }, { body: { name: 'ΔΟΚΙΜΗ ΑΛΛΗ' } });
    expect(r.status).toBe(200);
    expect(db.realms[0].name).toBe('ΔΟΚΙΜΗ ΑΛΛΗ');
    expect(tg.calls).toEqual([]);
  });

  it('A5: a twin whose stored token cannot be read is not counted', async () => {
    db.realms[1].thirdParties.telegram.botToken = 'not-ciphered';
    expect((await save(typed(TOKEN))).status).toBe(200);
  });

  it('A5: two organisations saving the same new token at the same moment: both saved (no unique index is asked for)', async () => {
    db.realms[1].thirdParties.telegram = { selected: false };
    const [a, b] = await Promise.all([save(typed(OTHER)), save(typed(OTHER), { id: TWIN })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    // the next save of either that touches the token or the switch is refused
    expect(await save(typed(`${OTHER.split(':')[0]}:fake-other-bot-regenerated`))).toEqual({ status: 409, message: SHARED, el: true });
  });

  it('D2: the same token of no shape in two organisations is one bot: refused; the stored state and the log hold nothing of it', async () => {
    const shapeless = 'the-secret-half-of-a-token';
    db.realms[1].thirdParties.telegram.botToken = enc(shapeless);
    tg.mode = 'down';
    expect(await save(typed(shapeless))).toEqual({ status: 409, message: SHARED, el: true });
    db.realms[1].thirdParties.telegram.selected = false;
    expect((await save(typed(shapeless))).status).toBe(200);
    expect(db.resets).toEqual([
      { filter: { realmId: ORG }, update: { $unset: expect.any(Object), $set: { lastUpdateId: 0, updatedDate: expect.any(Date), botId: expect.stringMatching(/^h[0-9a-f]{12}$/) } } }
    ]);
    expect(JSON.stringify(db.resets) + JSON.stringify(lines)).not.toContain('secret-half');
  });

  it('A5: POST /realms with the token of a twin: refused, nothing stored', async () => {
    const req = {
      user: { email: ME },
      realms: [],
      body: { name: 'ΔΟΚΙΜΗ ΝΕΑ', locale: 'el', currency: 'EUR', thirdParties: { telegram: typed(REGENERATED) } }
    };
    await expect(realmManager.add(req, { json: () => {} })).rejects.toMatchObject({ statusCode: 409, message: SHARED });
    tg.mode = '401';
    req.body.thirdParties.telegram = typed(OTHER);
    await expect(realmManager.add(req, { json: () => {} })).rejects.toMatchObject({ statusCode: 409, message: REFUSED });
    expect(db.saved).toEqual([]);
  });
});

describe('the recorded state after a save, and A6', () => {
  beforeEach(() => db.realms.push(realmOf(ORG, { selected: false, botToken: enc(TOKEN), adminChatId: '777' })));

  const STATUS = { lastPollAt: 1, pollError: 1, pollErrorStatus: 1, pollFailingSince: 1 };
  const offsetWrites = () => db.resets.filter((r) => r.update.$set && 'lastUpdateId' in r.update.$set);

  it('A7: a token of ANOTHER bot: the stored offset goes with the old bot (0), the state starts afresh', async () => {
    db.realms[0].thirdParties.telegram.selected = true;
    expect((await save(typed(OTHER))).status).toBe(200);
    expect(db.resets).toEqual([
      { filter: { realmId: ORG }, update: { $unset: STATUS, $set: { lastUpdateId: 0, updatedDate: expect.any(Date), botId: '900000002' } } }
    ]);
    // and a token typed where none was stored: whatever offset is stored is of an unknown bot
    db.realms[0].thirdParties.telegram.botToken = '';
    db.resets.length = 0;
    expect((await save(typed(TOKEN))).status).toBe(200);
    expect(offsetWrites()).toHaveLength(1);
  });

  it('A7: a regenerated token of the SAME bot, the same token, a save not touching the token: the offset untouched', async () => {
    db.realms[0].thirdParties.telegram.selected = true;
    expect((await save(typed(REGENERATED))).status).toBe(200);
    expect(db.resets).toEqual([{ filter: { realmId: ORG }, update: { $unset: STATUS } }]);
    expect((await save(typed(REGENERATED))).status).toBe(200);
    expect((await save({ selected: true, botToken: PLACEHOLDER, botTokenUpdated: false, adminChatId: '778' })).status).toBe(200);
    expect((await save(undefined, { body: { name: 'ΔΟΚΙΜΗ ΑΛΛΗ' } })).status).toBe(200);
    expect(offsetWrites()).toEqual([]);
  });

  it('A7: a refused save (A4, A5) resets nothing, the offset neither', async () => {
    db.realms[0].thirdParties.telegram.selected = true;
    tg.mode = '401';
    expect((await save(typed(OTHER))).status).toBe(409);
    tg.mode = 'ok';
    db.realms.push(realmOf(TWIN, { selected: true, botToken: enc('900000003:bot-of-the-twin-alive'), adminChatId: '888' }));
    expect((await save(typed('900000003:bot-of-the-twin-again'))).status).toBe(409);
    expect(db.resets).toEqual([]);
  });

  it('a changed token or Telegram switched on resets the recorded state of the bot; an unrelated save does not', async () => {
    const unset = { $unset: { lastPollAt: 1, pollError: 1, pollErrorStatus: 1, pollFailingSince: 1 } };
    await save({ selected: true, botToken: PLACEHOLDER, botTokenUpdated: false, adminChatId: '777' });
    expect(db.resets).toEqual([{ filter: { realmId: ORG }, update: unset }]);
    await save({ selected: true, botToken: PLACEHOLDER, botTokenUpdated: false, adminChatId: '778' });
    await save(undefined, { body: { name: 'ΔΟΚΙΜΗ ΑΛΛΗ' } });
    expect(db.resets).toHaveLength(1);
    await save(typed(OTHER));
    expect(db.resets).toHaveLength(2);
    // a refused save resets nothing
    tg.mode = '401';
    await save(typed(REGENERATED));
    expect(db.resets).toHaveLength(2);
  });

  it('A6: no token, whole or in part, in a log line, an error, an answer or a stored document', async () => {
    const answers = [];
    for (const mode of ['401', 'down', 'silent', 'ok']) {
      tg.mode = mode;
      if (mode === 'silent') continue; // timed in A4
      answers.push(await save(typed(mode === 'ok' ? REGENERATED : TOKEN)));
    }
    db.realms.push(realmOf(TWIN, { selected: true, botToken: enc(OTHER), adminChatId: '888' }));
    answers.push(await save(typed(OTHER)));
    const text = JSON.stringify(answers) + JSON.stringify(lines);
    for (const t of [TOKEN, REGENERATED, OTHER]) {
      expect(text).not.toContain(t.split(':')[1]);
      expect(text).not.toContain(t);
    }
    // stored only ciphered
    expect(everything().replace(/enc:[^"]*/g, '')).not.toMatch(/bot-of-the-alive|regenerated-for-alive|other-bot-for-alive/);
  });
});
