/* eslint-env node, jest */
/**
 * HARNESS must-hold 2: the REAL scanner loop, against the fake Telegram.
 *
 * startTelegramInboxCron with the real axios (and the shared library's real logging
 * interceptors), the real dialogue and its real Telegram wiring. Telegram is
 * e2e-playwright/tools/fake-telegram.mjs, a child process on 127.0.0.1, reached through
 * TELEGRAM_API_URL. The database is an in-memory stand-in (the one of voiceButtons.test.js:
 * a filter is matched whole, an update changes only what it matches), cut to what the loop
 * reads. A person says «ενοίκιο …» through the control door, presses «Ναι», and the chat is
 * read back as they would read it. Nothing else is reached. Names, chats and the token are
 * invented.
 */
import { jest } from '@jest/globals';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.resolve(HERE, '../../../../e2e-playwright/tools/fake-telegram.mjs');
const BOT = '7002:fake-bot-of-the-loop';
const SECRET = BOT.split(':')[1];
const CHAT = 777;
const ORG = 'org-h';
const NB = '\u00a0';
const D5 = 'Καταγράφηκε ως δείγμα επικύρωσης. (Δοκιμαστική λειτουργία — καμία καταβολή δεν καταχωρήθηκε στην εφαρμογή.)';

// ── the in-memory stand-in of the database ──────────────────────────────────────────────
const db = { realms: [], offsets: {}, items: [], tenants: [], seq: 0 };
const getPath = (doc, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);
const val = (v) => (v instanceof Date ? v.getTime() : v);
const same = (v, x) => (Array.isArray(v) ? v.some((e) => val(e) === val(x)) : v == null && x == null ? true : val(v) === val(x));
function holds(v, cond) {
  const ops = cond && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond) && Object.keys(cond).some((k) => k.startsWith('$'));
  if (!ops) return same(v, cond);
  return Object.entries(cond).every(([op, x]) => {
    if (op === '$in') return x.some((e) => same(v, e));
    if (op === '$lt') return v != null && val(v) < val(x);
    throw new Error(`stand-in: the operator ${op} is not modelled`);
  });
}
const matches = (doc, q) =>
  Object.entries(q).every(([k, v]) => (k === '$or' ? v.some((alt) => matches(doc, alt)) : k === '_id' ? String(doc._id) === String(v) : holds(getPath(doc, k), v)));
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
  select() {
    return this;
  }
  async lean() {
    const out = structuredClone(this.rows);
    return this.one ? out[0] ?? null : out;
  }
}
const InboxItem = {
  create: async (doc) => {
    const row = { _id: String(++db.seq).padStart(24, '0'), ...structuredClone(doc) };
    db.items.push(row);
    return structuredClone(row);
  },
  updateOne: async (q, update) => {
    const row = db.items.find((r) => matches(r, q));
    if (!row) return { matchedCount: 0, modifiedCount: 0 };
    for (const [k, v] of Object.entries(update.$set || {})) setPath(row, k, structuredClone(v));
    return { matchedCount: 1, modifiedCount: 1 };
  },
  find: (q) => new Query(db.items.filter((r) => matches(r, q))),
  findOne: (q) => new Query(db.items.filter((r) => matches(r, q)), true),
  exists: async (q) => (db.items.some((r) => matches(r, q)) ? { _id: 'x' } : null)
};

const lines = [];
const logAs = (level) => (m) => lines.push([level, String(m)]);
const logger = { info: logAs('info'), warn: logAs('warn'), error: logAs('error'), debug: logAs('debug') };

// ── the fake Telegram ───────────────────────────────────────────────────────────────────
let fake;
function startFake() {
  const child = spawn(process.execPath, [FAKE, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  return new Promise((resolve, reject) => {
    let out = '';
    child.stdout.on('data', (c) => {
      out += c;
      const m = /fake-telegram listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
      if (m) resolve({ url: m[1], child });
    });
    child.once('exit', (code) => reject(new Error(`the fake Telegram exited (${code})`)));
  });
}
const control = async (what, body = {}) =>
  (await fetch(`${fake.url}/_control/${what}`, { method: 'POST', body: JSON.stringify(body) })).json();
const chat = async () => (await control('chat', { chatId: CHAT })).chat;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(pred, what, limitMs = 15_000) {
  const from = Date.now();
  for (;;) {
    const v = await pred();
    if (v) return v;
    if (Date.now() - from > limitMs) throw new Error(`never happened: ${what}`);
    await sleep(50);
  }
}

let axios;
let scanner;
const requested = []; // every address axios was asked for

beforeAll(async () => {
  fake = await startFake();
  process.env.TELEGRAM_API_URL = fake.url;
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Realm: { find: () => new Query(db.realms), findOne: (q) => new Query(db.realms.filter((r) => r._id === q._id), true) },
      TelegramOffset: {
        findOne: ({ realmId }) => new Query(db.offsets[realmId] != null ? [{ lastUpdateId: db.offsets[realmId] }] : [], true),
        updateOne: async ({ realmId }, { $set }) => {
          db.offsets[realmId] = $set.lastUpdateId;
          return { matchedCount: 1 };
        }
      },
      InboxItem,
      Tenant: { find: (q) => new Query(db.tenants.filter((t) => t.realmId === q.realmId)) },
      Building: { find: () => new Query([]), findOne: () => new Query([], true) },
      Property: { find: () => new Query([]) },
      Bill: { find: () => new Query([]) }
    },
    logger,
    ServiceError: class extends Error {},
    Crypto: { encrypt: (v) => v, decrypt: (v) => v },
    Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) },
    Middlewares: {},
    OwnerStatement: { LOIPOI_LABEL: 'ΛΟΙΠΟΙ' },
    BuildingProjection: {},
    ShareBasis: {},
    BillTerm: { billTermFitsExpense: () => ({ fits: true }), computeChargeTerm: () => 2026120100 }
  }));
  jest.unstable_mockModule('../../../common/src/utils/logger.js', () => ({ default: logger }));
  axios = (await import('axios')).default;
  scanner = await import('../jobs/telegramInboxScanner.js');
  const httpInterceptors = (await import('../../../common/src/utils/httpinterceptors.js')).default;
  httpInterceptors();
  // registered last, so it runs first: nothing but the fake may be reached
  axios.interceptors.request.use((c) => {
    const at = axios.getUri(c);
    requested.push(at);
    if (!at.startsWith(`${fake.url}/`)) throw new Error(`refused: ${at} is not the fake`);
    return c;
  });
});

afterAll(async () => {
  scanner?.stopTelegramInboxCron();
  delete process.env.TELEGRAM_API_URL;
  fake?.child.kill('SIGTERM');
});

describe('must-hold 2: the real loop, the dialogue and a press, through the fake Telegram', () => {
  it('«ενοίκιο …» said → the confirmation with «Ναι» «Όχι» → «Ναι» pressed → answered, the buttons removed, the outcome', async () => {
    db.realms = [{ _id: ORG, name: 'ΔΟΚΙΜΗ', thirdParties: { telegram: { selected: true, botToken: BOT, adminChatId: String(CHAT) } } }];
    db.tenants = [
      { _id: 'p6', name: 'ΘΗΤΑ ΩΜΕΓΑΣ', realmId: ORG },
      { _id: 'p4', name: 'ΔΟΚΙΜΗ ΣΙΓΜΑ', realmId: ORG }
    ];
    scanner.startTelegramInboxCron();
    await until(async () => (await control('status')).polls === 1, 'the loop holds a long poll open');

    const said = await control('say', { chatId: CHAT, fromId: 1, text: 'ενοίκιο Θήτα 300 Αύγουστος' });
    const confirmation = await until(async () => (await chat()).find((m) => m.who === 'bot' && m.buttons), 'the confirmation');
    expect(confirmation.buttons).toEqual([['Ναι', 'Όχι']]);
    const pressed = await control('press', { chatId: CHAT, fromId: 1, messageId: confirmation.messageId, text: 'Ναι' });
    expect(pressed.ok).toBe(true);
    await until(async () => (await chat()).length === 3, 'the outcome');
    await until(async () => (await control('status')).polls === 1, 'the next long poll');
    const errors = lines.filter(([level]) => level === 'error');
    scanner.stopTelegramInboxCron(); // aborts the open long poll (logged as an error from here on)

    // the chat as the person reads it: the numbers rise by one, the buttons are gone
    const read = await chat();
    expect(read.map((m) => [m.messageId, m.who, m.text, m.buttons])).toEqual([
      [said.messageId, 'user', 'ενοίκιο Θήτα 300 Αύγουστος', null],
      [said.messageId + 1, 'bot', expect.stringMatching(new RegExp(`^Επιβεβαιώστε: καταβολή ενοικίου — ΘΗΤΑ ΩΜΕΓΑΣ, 300,00${NB}€, Αύγουστος \\d{4}\\. Πατήστε «Ναι» ή «Όχι»`)), null],
      [said.messageId + 2, 'bot', D5, null]
    ]);
    // what the bot sent: the confirmation with its buttons, the press answered, the buttons removed, the outcome
    const { outbox } = await control('outbox');
    expect(outbox.map((x) => [x.method, x.messageId])).toEqual([
      ['sendMessage', said.messageId + 1],
      ['answerCallbackQuery', said.messageId + 1],
      ['editMessageReplyMarkup', said.messageId + 1],
      ['sendMessage', said.messageId + 2]
    ]);
    expect(outbox[0].buttons).toEqual([
      [
        { text: 'Ναι', data: expect.stringMatching(/^vc:[A-Za-z0-9_-]{8,48}:y$/) },
        { text: 'Όχι', data: expect.stringMatching(/^vc:[A-Za-z0-9_-]{8,48}:n$/) }
      ]
    ]);
    expect(outbox[1].callbackQueryId).toBe(pressed.callbackQueryId);
    expect(outbox[2].buttons).toBeNull();
    // the dialogue's record: one sample, validated with what the confirmation showed
    expect(db.items.map((r) => [r.kind, r.status, r.voiceCommand.personName, r.voiceCommand.amount, r.voiceCommand.month])).toEqual([
      ['voiceCommand', 'validated', 'ΘΗΤΑ ΩΜΕΓΑΣ', 300, 8]
    ]);
    // the offset passed both updates
    expect(db.offsets[ORG]).toBe(pressed.updateId);
    // no request left the machine, and the token is in no log line
    expect(requested.length).toBeGreaterThanOrEqual(6);
    expect(requested.filter((u) => !u.startsWith(`${fake.url}/bot${BOT}/`))).toEqual([]);
    expect(lines.filter(([, m]) => m.includes(SECRET))).toEqual([]);
    expect(lines.some(([, m]) => m === `GET ${fake.url}/bot<redacted>/getUpdates`)).toBe(true);
    expect(errors).toEqual([]);
  });
});
