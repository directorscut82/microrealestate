/* eslint-env node, jest */
/**
 * BUTTONS: the confirmation carries «Ναι» and «Όχι»; a press counts only on that message, in
 * the admin chat, while the command is pending; a typed or spoken yes counts only as the same
 * sender's very next message; the pending command is a RECORD (status awaiting_confirmation),
 * so it survives a restart and is stored once; after «Όχι» three buttons start the correction.
 * A command is validated only by an act bound to ITS confirmation; where two readings are
 * possible nothing is taken and the confirmation is shown again.
 *
 * Driven through the REAL scanner → router → dialogue, with the scanner's REAL voice wiring:
 *   · a fake Telegram (axios) that CHECKS every request against the Bot API shapes the order
 *     gives (the method, the required fields, callback_data at most 64 bytes) and fails the
 *     test on any other request;
 *   · a fake InboxItem store that answers like mongo: the unique keys refuse a duplicate with
 *     code 11000, a filter is matched whole, an update changes only what it matches;
 *   · the clock faked (Date only);
 *   · EVERY money manager a module whose every export throws: none may be reached.
 * A «restart» of the api is the dialogues in memory cleared (VS._clearAll()).
 * Names are invented.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { jest } from '@jest/globals';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MONEY_MANAGERS = [
  'rentmanager',
  'billmanager',
  'ownermanager',
  'buildingmanager',
  'inboxmanager',
  'accountingmanager'
];
const moneyCalls = [];
// (EXEC-1b-B1b) the scanner hands the dialogue the look at the ledger and the execution engine:
// stand-ins that record their calls (every other money export still throws). In a rehearsal the
// dialogue makes no look, no claim and no run.
const ENGINE_DOORS = { rentmanager: ['previewBotRentPayment'] };
const engineCalls = [];

// ── the fake InboxItem store ────────────────────────────────────────────────
const store = { rows: [], seq: 0, failWrites: 0, failCreates: 0, commitThenThrow: 0 };
const getPath = (doc, p) => p.split('.').reduce((o, k) => (o == null ? undefined : o[k]), doc);
const val = (v) => (v instanceof Date ? v.getTime() : v);
const same = (v, x) =>
  Array.isArray(v) ? v.some((e) => val(e) === val(x)) : v == null && x == null ? true : val(v) === val(x);
function holds(v, cond) {
  const isOps =
    cond && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond) &&
    Object.keys(cond).some((k) => k.startsWith('$'));
  if (!isOps) return same(v, cond);
  return Object.entries(cond).every(([op, x]) => {
    switch (op) {
      case '$in':
        return x.some((e) => same(v, e));
      case '$ne':
        return !same(v, x);
      case '$lt':
        return v != null && val(v) < val(x);
      case '$lte':
        return v != null && val(v) <= val(x);
      case '$gt':
        return v != null && val(v) > val(x);
      case '$gte':
        return v != null && val(v) >= val(x);
      case '$exists':
        return (v !== undefined) === !!x;
      case '$type':
        return typeof v === x;
      default:
        throw new Error(`fake store: the operator ${op} is not modelled`);
    }
  });
}
function matches(doc, q) {
  return Object.entries(q).every(([k, v]) => {
    if (k === '$or') return v.some((alt) => matches(doc, alt));
    if (k === '_id') return String(doc._id) === String(v);
    return holds(getPath(doc, k), v);
  });
}
// The unique keys of the InboxItem schema (services/common/src/collections/inboxItem.ts).
const UNIQUE = [
  ['realmId', 'telegramMessageId', (d) => typeof d.telegramMessageId === 'number'],
  ['realmId', 'dedupeKey', (d) => typeof d.dedupeKey === 'string'],
  ['realmId', 'voiceCommand.dialogueId', (d) => d.kind === 'voiceCommand' && typeof getPath(d, 'voiceCommand.dialogueId') === 'string']
];
const duplicate = (doc, except) =>
  UNIQUE.some(
    ([a, b, when]) =>
      when(doc) &&
      store.rows.some((r) => r !== except && when(r) && same(getPath(r, a), getPath(doc, a)) && same(getPath(r, b), getPath(doc, b)))
  );
const e11000 = () => Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
function writeFault() {
  if (store.failWrites > 0) {
    store.failWrites--;
    throw new Error('mongo down');
  }
}
function lostAnswer() {
  if (store.commitThenThrow > 0) {
    store.commitThenThrow--;
    throw new Error('the answer was lost after the write');
  }
}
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
    writeFault();
    if (store.failCreates > 0) {
      store.failCreates--;
      throw new Error('mongo down');
    }
    const row = { _id: String(++store.seq).padStart(24, '0'), ...structuredClone(doc) };
    if (duplicate(row)) throw e11000();
    store.rows.push(row);
    lostAnswer();
    return structuredClone(row);
  },
  updateOne: async (q, update, opts = {}) => {
    writeFault();
    if (opts.upsert) throw new Error('fake store: upsert is not modelled');
    const ops = Object.keys(update);
    if (ops.some((op) => !['$set', '$unset'].includes(op))) throw new Error(`fake store: ${ops} not modelled`);
    const at = store.rows.findIndex((r) => matches(r, q));
    if (at < 0) return { matchedCount: 0, modifiedCount: 0 };
    const next = structuredClone(store.rows[at]);
    for (const [k, v] of Object.entries(update.$set || {})) setPath(next, k, structuredClone(v));
    for (const k of Object.keys(update.$unset || {})) setPath(next, k, undefined);
    if (duplicate(next, store.rows[at])) throw e11000();
    store.rows[at] = next;
    lostAnswer();
    return { matchedCount: 1, modifiedCount: 1 };
  },
  find: (q) => new Query(store.rows.filter((r) => matches(r, q))),
  findOne: (q) => new Query(store.rows.filter((r) => matches(r, q)), true),
  exists: async (q) => (store.rows.some((r) => matches(r, q)) ? { _id: 'x' } : null),
  countDocuments: async (q) => store.rows.filter((r) => matches(r, q)).length
};

// ── the fake Telegram ───────────────────────────────────────────────────────
const VOICEASR = 'http://voiceasr.test';
const tg = {};
function resetTelegram() {
  Object.assign(tg, {
    updates: [],
    calls: [],
    violations: [],
    // Telegram numbers a chat's messages in ONE sequence, the sender's and the bot's alike
    seq: 101,
    refuseKeyboard: false,
    refuseAll: false,
    lateAnswer: false,
    failGetFile: 0,
    modes: [],
    recognize: () => ({ ok: false })
  });
}
const keysOk = (body, required, optional = []) =>
  body && typeof body === 'object' &&
  required.every((k) => body[k] !== undefined) &&
  Object.keys(body).every((k) => required.includes(k) || optional.includes(k));
function checkKeyboard(markup) {
  if (!keysOk(markup, ['inline_keyboard'])) return 'reply_markup must be { inline_keyboard }';
  const rows = markup.inline_keyboard;
  if (!Array.isArray(rows) || !rows.length || !rows.every((r) => Array.isArray(r) && r.length)) return 'inline_keyboard must be rows of buttons';
  for (const b of rows.flat()) {
    if (!keysOk(b, ['text', 'callback_data'])) return 'a button is { text, callback_data }';
    if (typeof b.text !== 'string' || !b.text) return 'a button needs a text';
    const n = Buffer.byteLength(String(b.callback_data), 'utf8');
    if (typeof b.callback_data !== 'string' || n < 1 || n > 64) return `callback_data must be 1-64 bytes (${n})`;
  }
  return null;
}
function check(method, body) {
  const isChat = (v) => typeof v === 'number' || (typeof v === 'string' && v !== '');
  switch (method) {
    case 'sendMessage': {
      if (!keysOk(body, ['chat_id', 'text', 'disable_web_page_preview'], ['reply_markup'])) return 'sendMessage body';
      if (!isChat(body.chat_id) || typeof body.text !== 'string' || !body.text) return 'sendMessage chat_id/text';
      if (body.disable_web_page_preview !== true) return 'sendMessage disable_web_page_preview';
      return body.reply_markup === undefined ? null : checkKeyboard(body.reply_markup);
    }
    case 'answerCallbackQuery':
      if (!keysOk(body, ['callback_query_id'], ['text'])) return 'answerCallbackQuery body';
      if (typeof body.callback_query_id !== 'string' || !body.callback_query_id) return 'callback_query_id';
      return body.text === undefined || (typeof body.text === 'string' && body.text) ? null : 'answer text';
    case 'editMessageReplyMarkup':
      if (!keysOk(body, ['chat_id', 'message_id', 'reply_markup'])) return 'editMessageReplyMarkup body';
      if (!isChat(body.chat_id) || typeof body.message_id !== 'number') return 'editMessageReplyMarkup ids';
      return JSON.stringify(body.reply_markup) === '{"inline_keyboard":[]}' ? null : 'the removal is { inline_keyboard: [] }';
    case 'editMessageText':
      if (!keysOk(body, ['chat_id', 'message_id', 'text'], ['disable_web_page_preview'])) return 'editMessageText body';
      return null;
    default:
      return `no such Bot API method in this order: ${method}`;
  }
}
const telegramError = (status) => Object.assign(new Error(`Request failed with status code ${status}`), { response: { status } });
async function post(url, body) {
  if (url.startsWith(`${VOICEASR}/recognize?mode=`)) {
    const mode = new URL(url).searchParams.get('mode');
    tg.modes.push(mode);
    return { data: tg.recognize(mode) };
  }
  const m = /^https:\/\/api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(url);
  if (!m) {
    tg.violations.push(`POST to an unknown address: ${url}`);
    throw new Error('unknown address');
  }
  const method = m[2];
  const bad = check(method, body);
  const call = { method, body: structuredClone(body) };
  tg.calls.push(call);
  if (bad) {
    tg.violations.push(`${method}: ${bad}`);
    throw telegramError(400);
  }
  if (method === 'sendMessage') {
    if (tg.refuseAll || (tg.refuseKeyboard && body.reply_markup)) {
      call.refused = true;
      throw telegramError(400);
    }
    call.messageId = tg.seq++;
    return { data: { ok: true, result: { message_id: call.messageId } } };
  }
  if (method === 'answerCallbackQuery' && tg.lateAnswer) {
    call.refused = true;
    throw telegramError(400);
  }
  return { data: { ok: true, result: true } };
}
async function get(url, opts = {}) {
  const m = /^https:\/\/api\.telegram\.org\/(file\/)?bot([^/]+)\/(.+)$/.exec(url);
  if (!m) {
    tg.violations.push(`GET to an unknown address: ${url}`);
    throw new Error('unknown address');
  }
  if (m[1]) return { data: Buffer.from('ogg') };
  if (m[3] === 'getFile' && tg.failGetFile > 0) {
    tg.failGetFile--;
    throw telegramError(502);
  }
  if (m[3] === 'getFile') return { data: { ok: true, result: { file_path: 'voice/n.oga', file_size: 10 } } };
  if (m[3] === 'getUpdates') {
    const p = opts.params || {};
    if (JSON.stringify(JSON.parse(p.allowed_updates || 'null')) !== '["message","callback_query"]') {
      tg.violations.push(`getUpdates allowed_updates: ${p.allowed_updates}`);
    }
    return { data: { ok: true, result: structuredClone(tg.updates.filter((u) => u.update_id >= p.offset)) } };
  }
  tg.violations.push(`GET ${m[3]}`);
  throw new Error('unknown method');
}

let scanTelegramInbox;
let runInboxPollOnce;
let _clearRetries;
let _awaitParseQueue;
let VS;
const tenants = [];

beforeAll(async () => {
  for (const m of MONEY_MANAGERS) {
    const src = fs.readFileSync(path.join(HERE, `../managers/${m}.ts`), 'utf8');
    const names = new Set();
    for (const x of src.matchAll(/^export\s+(?:async\s+)?function\s*\*?\s*(\w+)/gm)) names.add(x[1]);
    for (const x of src.matchAll(/^export\s+(?:const|let|var|class)\s+(\w+)/gm)) names.add(x[1]);
    for (const x of src.matchAll(/^export\s*\{([^}]*)\}/gm)) {
      for (const part of x[1].split(',')) {
        const n = part.trim().split(/\s+as\s+/).pop();
        if (n) names.add(n);
      }
    }
    await jest.unstable_mockModule(`../managers/${m}.js`, () => {
      const mod = {};
      for (const n of names) {
        if ((ENGINE_DOORS[m] || []).includes(n)) {
          mod[n] = async () => {
            engineCalls.push(`${m}.${n}`);
            return { refused: { code: 'ledger', text: 'stand-in' } };
          };
          continue;
        }
        mod[n] = () => {
          moneyCalls.push(`${m}.${n}`);
          throw new Error(`the dialogue reached a money manager: ${m}.${n}`);
        };
      }
      return mod;
    });
  }
  await jest.unstable_mockModule('../managers/botexecution.js', () => ({
    claim: async () => (engineCalls.push('botexecution.claim'), { state: 'gone' }),
    run: async () => (engineCalls.push('botexecution.run'), { state: 'lost' }),
    resume: async () => (engineCalls.push('botexecution.resume'), { taken: 0, settled: 0, retry: 0, lost: 0, found: 0 }),
    tell: async () => (engineCalls.push('botexecution.tell'), { told: 0, failed: 0, undeliverable: 0, noticed: 0 })
  }));
  await jest.unstable_mockModule('axios', () => ({ default: { get, post }, get, post }));
  await jest.unstable_mockModule('@microrealestate/common', () => {
    class ServiceError extends Error {
      constructor(message, statusCode) {
        super(message);
        this.statusCode = statusCode;
      }
    }
    return {
      Collections: {
        InboxItem,
        Tenant: { find: (q) => ({ select: () => ({ lean: async () => tenants.filter((t) => t.realmId === q.realmId) }) }) },
        Realm: { find: () => ({ lean: async () => [] }), findOne: () => ({ lean: async () => null }) },
        Building: { find: () => ({ lean: async () => [] }), findOne: () => ({ lean: async () => null }) },
        TelegramOffset: {},
        Property: { find: () => ({ lean: async () => [] }) },
        Bill: { find: () => ({ lean: async () => [] }) }
      },
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      ServiceError,
      Crypto: { encrypt: (v) => v, decrypt: (v) => v },
      Service: {
        getInstance: () => ({ envConfig: { getValues: () => ({ VOICEASR_URL: VOICEASR }) }, createServiceToken: async () => 't' })
      },
      Middlewares: {},
      OwnerStatement: { LOIPOI_LABEL: 'ΛΟΙΠΟΙ' },
      BuildingProjection: {},
      ShareBasis: {},
      BillTerm: { billTermFitsExpense: () => ({ fits: true }), computeChargeTerm: () => 2026120100 }
    };
  });
  ({ scanTelegramInbox, runInboxPollOnce, _clearRetries, _awaitParseQueue } = await import('../jobs/telegramInboxScanner.js'));
  VS = await import('../managers/voicesession.js');
});

// 22/12/2026 12:00 Athens.
const T0 = Date.parse('2026-12-22T10:00:00.000Z');
const MIN = 60 * 1000;
const REALM = { realmId: 'org-b', realmName: 'ΔΟΚΙΜΗ', botToken: 'tok', adminChatId: '777' };

beforeEach(() => {
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance'] });
  VS._clearAll();
  _clearRetries();
  moneyCalls.length = 0;
  engineCalls.length = 0;
  Object.assign(store, { rows: [], seq: 0, failWrites: 0, failCreates: 0, commitThenThrow: 0 });
  resetTelegram();
  tenants.length = 0;
  tenants.push(
    { _id: 'p6', name: 'ΘΗΤΑ ΩΜΕΓΑΣ', realmId: REALM.realmId },
    { _id: 'p4', name: 'ΔΟΚΙΜΗ ΣΙΓΜΑ', realmId: REALM.realmId }
  );
});

afterEach(() => {
  jest.useRealTimers();
  expect(tg.violations).toEqual([]);
  expect(moneyCalls).toEqual([]);
  // (EXEC-1b-B1b) no look at the ledger and no engine in a rehearsal (no command was ever in
  // EXECUTE mode: the poller's pass does not load the engine either)
  expect(engineCalls).toEqual([]);
});

const NB = '\u00a0';
const TAIL = 'Δοκιμαστική λειτουργία: δεν θα καταχωρηθεί τίποτα αυτόματα.';
const CONFIRM = (name, amount, month) =>
  `Επιβεβαιώστε: καταβολή ενοικίου — ${name}, ${amount}${NB}€, ${month}. Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά. ${TAIL}`;
const CONFIRM_PLAIN = (name, amount, month) =>
  `Επιβεβαιώστε: καταβολή ενοικίου — ${name}, ${amount}${NB}€, ${month}. Απαντήστε «ναι» ή «όχι» (γραπτά ή φωνητικά). ${TAIL}`;
const THETA_300 = CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026');
const D2 = 'Ποιον αφορά; Πείτε ή γράψτε το όνομα.';
const D3 = 'Ποιο είναι το ποσό; Πείτε σκέτο το ποσό (π.χ. «τριακόσια πενήντα») ή γράψτε το με ψηφία (π.χ. 350 ή 80,50).';
const D4 = 'Για ποιον μήνα;';
const D5 = 'Καταγράφηκε ως δείγμα επικύρωσης. (Δοκιμαστική λειτουργία — καμία καταβολή δεν καταχωρήθηκε στην εφαρμογή.)';
const D6 = 'Τι να διορθώσω; Στείλτε το σωστό στοιχείο — όνομα, ποσό ή μήνα (γραπτά ή φωνητικά).';
const D7 = 'Δεν το κατάλαβα. Γράψτε ή πείτε το σωστό όνομα, ποσό ή μήνα.';
const REFUSED = 'Η εντολή αυτή δεν είναι πια ενεργή.';
const DATA = /^vc:([A-Za-z0-9_-]{8,48}):([a-z])$/;

/** The chat of one organisation: messages and presses as Telegram delivers them. */
function chat() {
  const st = { offset: 0, nextId: 101, nextQ: 1, ids: [], realm: { ...REALM } };
  const deps = {
    now: () => new Date(),
    findTelegramRealms: async () => [st.realm],
    getOffset: async () => st.offset,
    setOffset: async (_r, id) => {
      st.offset = id;
    },
    // the bills lane of a photo, stubbed; the dialogue's wiring is the scanner's own
    hasInboxItem: async () => false,
    createInboxItem: async () => 'bill-1',
    updateInboxItem: async () => true,
    editReply: async () => {},
    downloadFile: async () => ({ buffer: Buffer.from('jpg'), fileName: 'photo.jpg' }),
    parseBill: async () => ({ success: false, message: 'Δεν διαβάστηκε.' }),
    findMatch: async () => null,
    tryRecapture: async () => false,
    archiveSource: async () => null,
    extractPdfText: async () => ''
  };
  const sender = (from) => (from === null ? {} : { from: { id: from } });
  // the update's number is the bot's offset; the message's is the chat's sequence
  const message = (fields, from = 1, date = Date.now(), chatId = 777) => {
    const uid = st.nextId++;
    // a fixture may name its own number (one Telegram would not give: FIX-3's edges)
    const id = fields.message_id ?? tg.seq++;
    st.ids.push(id);
    tg.updates.push({ update_id: uid, message: { message_id: id, date: Math.floor(date / 1000), chat: { id: chatId }, ...sender(from), ...fields } });
    return id;
  };
  const tick = async () => {
    const before = tg.calls.length;
    const r = await scanTelegramInbox(deps);
    await _awaitParseQueue();
    return { r, calls: tg.calls.slice(before) };
  };
  const c = {
    st,
    deps,
    tick,
    text: (text, from, date) => message({ text }, from, date),
    /** A message with any fields (a «reply», another chat). */
    raw: (fields, { from = 1, chatId = 777 } = {}) => message(fields, from, Date.now(), chatId),
    voice: (from) => message({ voice: { file_id: `v-${st.nextId}` } }, from),
    photo: (from) => message({ photo: [{ file_id: `ph-${st.nextId}`, file_size: 10 }] }, from),
    press(data, { messageId, chatId = 777, noMessage = false, id } = {}) {
      const uid = st.nextId++;
      const qid = id ?? `q${st.nextQ++}`;
      tg.updates.push({
        update_id: uid,
        callback_query: { id: qid, from: { id: 1 }, ...(noMessage ? {} : { message: { message_id: messageId, chat: { id: chatId } } }), data }
      });
      return qid;
    },
    async say(text, from, date) {
      c.text(text, from, date);
      const t = await tick();
      expect(t.r.errors).toBe(0);
      return t.calls;
    },
    async tap(data, opts) {
      c.press(data, opts);
      const t = await tick();
      expect(t.r.errors).toBe(0);
      return t.calls;
    },
    /** Telegram delivers again everything from this update on (its offset was not stored). */
    replayFrom(id) {
      st.offset = id - 1;
    }
  };
  return c;
}

/** The last message the bot sent with buttons: its id, its nonce and its buttons. */
function buttonsOf(call) {
  const rows = call.body.reply_markup.inline_keyboard;
  const parsed = rows.flat().map((b) => [b.text, DATA.exec(b.callback_data)]);
  for (const [, m] of parsed) expect(m).not.toBeNull();
  const nonces = new Set(parsed.map(([, m]) => m[1]));
  expect(nonces.size).toBe(1); // one nonce per message
  return { id: call.messageId, nonce: [...nonces][0], rows: rows.map((r) => r.map((b) => [b.text, DATA.exec(b.callback_data)[2]])) };
}
const lastButtons = () => buttonsOf(tg.calls.filter((x) => x.method === 'sendMessage' && x.body.reply_markup && x.messageId).at(-1));
const sent = (calls) => calls.filter((x) => x.method === 'sendMessage' && !x.refused).map((x) => x.body.text);
/** Each call as [method, its text (a message) or the message it edits (a removal); an answer: null]. */
const said = (calls) => calls.map((x) => [x.method, x.method === 'sendMessage' ? x.body.text : x.body.message_id ?? null]);
const rows = () => store.rows.filter((r) => r.kind === 'voiceCommand');
const brief = () =>
  rows().map((r) => ({
    status: r.status,
    person: r.voiceCommand.personName,
    amount: r.voiceCommand.amount,
    month: r.voiceCommand.month,
    year: r.voiceCommand.year
  }));
const restart = () => VS._clearAll();

// ── 1. the happy path ───────────────────────────────────────────────────────

describe('must-hold 1: a command → two buttons and a record → «Ναι» → ONE validated row', () => {
  it('the whole path through the scanner, the shapes Telegram receives, the record, the press', async () => {
    const c = chat();
    const cmd = c.text('ενοίκιο Θήτα 300 Αύγουστος');
    const t1 = await c.tick();
    expect(t1.r.errors).toBe(0);
    expect(sent(t1.calls)).toEqual([THETA_300]);
    const conf = buttonsOf(t1.calls[0]);
    expect(t1.calls[0].body.chat_id).toBe(777);
    expect(conf.rows).toEqual([[['Ναι', 'y'], ['Όχι', 'n']]]);
    // the record of the pending command
    expect(rows()).toHaveLength(1);
    const rec = rows()[0];
    expect(rec).toMatchObject({ realmId: REALM.realmId, source: 'telegram', kind: 'voiceCommand', status: 'awaiting_confirmation' });
    expect(rec.telegramMessageId).toBeUndefined();
    expect(rec.voiceCommand).toMatchObject({
      intent: 'rentPayment',
      personId: 'p6',
      personName: 'ΘΗΤΑ ΩΜΕΓΑΣ',
      amount: 300,
      amountSource: 'text',
      month: 8,
      year: 2026,
      telegramMessageIds: [cmd],
      nonce: conf.nonce,
      confirmationMessageId: conf.id,
      senderId: 1,
      asked: 'confirm'
    });
    expect(new Date(rec.voiceCommand.expiresAt).getTime()).toBe(T0 + 10 * MIN);
    expect(rec.voiceCommand.transcript).toEqual([{ text: 'ενοίκιο Θήτα 300 Αύγουστος', source: 'text' }]);

    const qid = c.press(`vc:${conf.nonce}:y`, { messageId: conf.id });
    const t2 = await c.tick();
    expect(t2.r.errors).toBe(0);
    // answered (no text), the buttons removed from the confirmation, the final sentence
    expect(said(t2.calls)).toEqual([
      ['answerCallbackQuery', null],
      ['editMessageReplyMarkup', conf.id],
      ['sendMessage', D5]
    ]);
    expect(t2.calls[0].body).toEqual({ callback_query_id: qid });
    expect(t2.calls[1].body).toEqual({ chat_id: 777, message_id: conf.id, reply_markup: { inline_keyboard: [] } });
    // ONE row: the record, now validated with the values the confirmation showed
    expect(brief()).toEqual([{ status: 'validated', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 300, month: 8, year: 2026 }]);
    expect(rows()[0].voiceCommand.outcome).toBe('validated');
    expect(VS.activeSession(REALM.realmId, Date.now())).toBeNull();
  });

  it('callback_data is vc:<nonce>:y|n, at most 64 bytes; the nonce is random, never the values', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    const a = lastButtons();
    // the same values confirmed again (the sender types a payment word that is no command)
    await c.say('πληρωμή λογαριασμού Θήτα 300 Αύγουστος');
    const b = lastButtons();
    expect(b.id).not.toBe(a.id);
    expect(b.nonce).not.toBe(a.nonce); // derived from the values, it would repeat
    expect(Buffer.byteLength(`vc:${a.nonce}:y`)).toBeLessThanOrEqual(64);
    expect(rows()[0].voiceCommand.nonce).toBe(b.nonce);
  });

  it('a typed «ναι» removes the confirmation\'s buttons too, with the confirmation\'s message id', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    const conf = lastButtons();
    expect(said(await c.say('ναι'))).toEqual([
      ['editMessageReplyMarkup', conf.id],
      ['sendMessage', D5]
    ]);
    expect(brief().map((r) => r.status)).toEqual(['validated']);
  });
});

// ── 2. B2: what a press must be bound to ────────────────────────────────────

describe('must-hold 2 (B2): a press counts only on its own message, in the admin chat, while pending', () => {
  const open = async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    return { c, conf: lastButtons() };
  };
  const refusedAndCleared = (calls, messageId) => {
    expect(said(calls)).toEqual([
      ['answerCallbackQuery', null],
      ['editMessageReplyMarkup', messageId]
    ]);
    expect(calls[0].body.text).toBe(REFUSED);
  };

  it('a press from another chat is skipped without an answer', async () => {
    const { c, conf } = await open();
    expect(await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id, chatId: 555 })).toEqual([]);
    expect(brief().map((r) => r.status)).toEqual(['awaiting_confirmation']);
  });

  it('an unknown nonce: refused, its buttons removed, nothing changes', async () => {
    const { c, conf } = await open();
    refusedAndCleared(await c.tap('vc:AAAAAAAAAAAA:y', { messageId: conf.id }), conf.id);
    expect(brief().map((r) => r.status)).toEqual(['awaiting_confirmation']);
  });

  it('the right nonce on another message id: refused', async () => {
    const { c, conf } = await open();
    refusedAndCleared(await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id + 50 }), conf.id + 50);
    expect(brief().map((r) => r.status)).toEqual(['awaiting_confirmation']);
  });

  it('a press after the outcome: refused, still one row', async () => {
    const { c, conf } = await open();
    await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id });
    refusedAndCleared(await c.tap(`vc:${conf.nonce}:n`, { messageId: conf.id }), conf.id);
    expect(brief().map((r) => r.status)).toEqual(['validated']);
  });

  it('the same press delivered twice: one validated row, the final sentence once', async () => {
    const { c, conf } = await open();
    c.press(`vc:${conf.nonce}:y`, { messageId: conf.id, id: 'q-same' });
    c.press(`vc:${conf.nonce}:y`, { messageId: conf.id, id: 'q-same' });
    const t = await c.tick();
    expect(t.r.errors).toBe(0);
    expect(sent(t.calls)).toEqual([D5]);
    expect(t.calls.filter((x) => x.method === 'answerCallbackQuery').map((x) => x.body.text ?? null)).toEqual([null, REFUSED]);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].status).toBe('validated');
  });

  it('two presses «Ναι» and «Όχι» in one batch: the first decides, one row', async () => {
    const { c, conf } = await open();
    c.press(`vc:${conf.nonce}:y`, { messageId: conf.id });
    c.press(`vc:${conf.nonce}:n`, { messageId: conf.id });
    await c.tick();
    expect(brief().map((r) => r.status)).toEqual(['validated']);
  });

  it('a press after the expiry (the limit and the grace passed): refused', async () => {
    const { c, conf } = await open();
    jest.setSystemTime(T0 + 13 * MIN + 1000);
    refusedAndCleared(await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id }), conf.id);
    expect(rows().filter((r) => r.status === 'validated')).toEqual([]);
  });

  it('a press made at the limit and fetched within the grace is still taken (it carries no time of its own)', async () => {
    const { c, conf } = await open();
    jest.setSystemTime(T0 + 11 * MIN);
    expect(sent(await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id }))).toEqual([D5]);
    expect(brief().map((r) => r.status)).toEqual(['validated']);
  });

  it('a press whose message is absent: refused, nothing to edit', async () => {
    const { c, conf } = await open();
    const calls = await c.tap(`vc:${conf.nonce}:y`, { noMessage: true });
    expect(said(calls)).toEqual([['answerCallbackQuery', null]]);
    expect(calls[0].body.text).toBe(REFUSED);
    expect(brief().map((r) => r.status)).toEqual(['awaiting_confirmation']);
    // (R8) passed by the offset like a message
    expect(c.st.offset).toBe(tg.updates.at(-1).update_id);
  });

  it('data that is not vc:<nonce>:y|n, or a correction key on the confirmation: refused', async () => {
    const { c, conf } = await open();
    refusedAndCleared(await c.tap(`vc:${conf.nonce}:x`, { messageId: conf.id }), conf.id);
    refusedAndCleared(await c.tap(`vc:${conf.nonce}:a`, { messageId: conf.id }), conf.id);
    refusedAndCleared(await c.tap('ναι', { messageId: conf.id }), conf.id);
    expect(brief().map((r) => r.status)).toEqual(['awaiting_confirmation']);
  });

  it('Telegram refuses a late answer: logged, the press still counts', async () => {
    const { c, conf } = await open();
    tg.lateAnswer = true;
    expect(sent(await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id }))).toEqual([D5]);
    expect(brief().map((r) => r.status)).toEqual(['validated']);
  });

  it('a failed save of the press: nothing answered, the retry stores ONE row', async () => {
    const { c, conf } = await open();
    store.failWrites = 1;
    c.press(`vc:${conf.nonce}:y`, { messageId: conf.id });
    const t1 = await c.tick();
    expect(t1.r.errors).toBe(1);
    expect(t1.calls).toEqual([]);
    const t2 = await c.tick();
    expect(sent(t2.calls)).toEqual([D5]);
    expect(brief().map((r) => r.status)).toEqual(['validated']);
  });
});

// ── 3. C3: a restart between the confirmation and the answer ────────────────

describe('must-hold 3 (C3): the api restarts between the confirmation and the answer', () => {
  /** The scenario's sends (buttons aside) and rows, with or without a restart at `cut`. */
  const run = async (steps, withRestart) => {
    VS._clearAll();
    Object.assign(store, { rows: [], seq: 0 });
    resetTelegram();
    const c = chat();
    const out = [];
    for (const step of steps) {
      if (step === 'restart') {
        if (withRestart) restart();
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const calls = await step(c);
      out.push(sent(calls));
    }
    return { out, rows: brief() };
  };
  const both = async (steps) => {
    const plain = await run(steps, false);
    const cut = await run(steps, true);
    expect(cut).toEqual(plain);
    return cut;
  };
  const cmd = (t) => (c) => c.say(t);
  const yes = (c) => {
    const b = lastButtons();
    return c.tap(`vc:${b.nonce}:y`, { messageId: b.id });
  };
  const no = (c) => {
    const b = lastButtons();
    return c.tap(`vc:${b.nonce}:n`, { messageId: b.id });
  };

  it('the press «Ναι»', async () => {
    const r = await both([cmd('ενοίκιο Θήτα 300 Αύγουστος'), 'restart', yes]);
    expect(r.out).toEqual([[THETA_300], [D5]]);
    expect(r.rows.map((x) => x.status)).toEqual(['validated']);
  });

  it('the press «Όχι»', async () => {
    const r = await both([cmd('ενοίκιο Θήτα 300 Αύγουστος'), 'restart', no]);
    expect(r.out).toEqual([[THETA_300], [D6]]);
    expect(r.rows.map((x) => x.status)).toEqual(['awaiting_confirmation']);
  });

  it('a typed «ναι» as the sender\'s next message', async () => {
    const r = await both([cmd('ενοίκιο Θήτα 300 Αύγουστος'), 'restart', cmd('ναι')]);
    expect(r.out).toEqual([[THETA_300], [D5]]);
    expect(r.rows.map((x) => x.status)).toEqual(['validated']);
  });

  it('a correction, then «ναι»', async () => {
    const r = await both([cmd('ενοίκιο Θήτα 300 Αύγουστος'), 'restart', cmd('350'), cmd('ναι')]);
    expect(r.out).toEqual([[THETA_300], [CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '350,00', 'Αύγουστος 2026')], [D5]]);
    expect(r.rows).toEqual([{ status: 'validated', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 350, month: 8, year: 2026 }]);
  });

  it('a replay of the command prompts nothing a second time', async () => {
    const replay = async (c) => {
      c.replayFrom(101);
      const t = await c.tick();
      expect(t.r.errors).toBe(0);
      return t.calls;
    };
    const r = await both([cmd('ενοίκιο Θήτα 300 Αύγουστος'), 'restart', replay, cmd('ναι')]);
    expect(r.out).toEqual([[THETA_300], [], [D5]]);
    expect(r.rows.map((x) => x.status)).toEqual(['validated']);
  });

  it('a replay of a command that replaced another prompts nothing a second time', async () => {
    const replayB = async (c) => {
      c.replayFrom(102);
      const t = await c.tick();
      expect(t.r.errors).toBe(0);
      return t.calls;
    };
    const r = await both([
      cmd('ενοίκιο Θήτα 300 Αύγουστος'),
      cmd('ενοίκιο Σίγμα 400 Ιούλιος'),
      'restart',
      replayB,
      cmd('ναι')
    ]);
    expect(r.out).toEqual([[THETA_300], [CONFIRM('ΔΟΚΙΜΗ ΣΙΓΜΑ', '400,00', 'Ιούλιος 2026')], [], [D5]]);
    expect(r.rows).toEqual([
      { status: 'abandoned', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 300, month: 8, year: 2026 },
      { status: 'validated', person: 'ΔΟΚΙΜΗ ΣΙΓΜΑ', amount: 400, month: 7, year: 2026 }
    ]);
  });

  it('a new confirmation after a restart retires the old buttons; a press on them is refused', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    const old = lastButtons();
    restart();
    const calls = await c.say('350');
    expect(said(calls)).toEqual([
      ['editMessageReplyMarkup', old.id],
      ['sendMessage', CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '350,00', 'Αύγουστος 2026')]
    ]);
    const now = lastButtons();
    expect(now.nonce).not.toBe(old.nonce);
    expect(rows()[0].voiceCommand).toMatchObject({ nonce: now.nonce, confirmationMessageId: now.id, amount: 350 });
    const refused = await c.tap(`vc:${old.nonce}:y`, { messageId: old.id });
    expect(refused[0].body.text).toBe(REFUSED);
    expect(rows().map((r) => r.status)).toEqual(['awaiting_confirmation']);
  });
});

// ── 4. D1 and D2: a typed or spoken yes is bound too ────────────────────────

describe('must-hold 4 (D1, D2): no validated row with the old values', () => {
  const noneValidated = () => expect(rows().filter((r) => r.status === 'validated')).toEqual([]);

  it('V3: an «οκ» after a photo of the sender validates nothing; the confirmation comes again', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    const first = lastButtons();
    c.photo(1);
    await c.tick();
    const calls = await c.say('οκ');
    expect(said(calls)).toEqual([
      ['editMessageReplyMarkup', first.id],
      ['sendMessage', THETA_300]
    ]);
    expect(lastButtons().nonce).not.toBe(first.nonce); // new buttons
    noneValidated();
    // the confirmation shown again: now his next message counts
    expect(sent(await c.say('οκ'))).toEqual([D5]);
    expect(brief().map((r) => r.status)).toEqual(['validated']);
  });

  it('V3b: a «ναι» of another sender validates nothing', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος', 1);
    expect(sent(await c.say('ναι', 2))).toEqual([THETA_300]);
    noneValidated();
    expect(sent(await c.say('ναι', 1))).toEqual([D5]);
  });

  it('a press is not a message: it does not use up the sender\'s yes', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    await c.tap('vc:AAAAAAAAAAAA:y', { messageId: 12345 });
    expect(sent(await c.say('ναι'))).toEqual([D5]);
  });

  it('a message with no sender is never a yes', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος', 1);
    expect(sent(await c.say('ναι', null))).toEqual([THETA_300]);
    noneValidated();
  });

  it('a yes after another text of his (an answer the bot did not understand) validates nothing', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    expect(sent(await c.say('μμμ'))).toEqual([D7]);
    expect(sent(await c.say('ναι'))).toEqual([THETA_300]);
    noneValidated();
  });

  it('a spoken yes of another sender validates nothing', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    tg.recognize = (mode) => ({ ok: true, mode, transcript: 'ΝΑΙ', value: mode === 'yesno' ? 'yes' : null, p: 0.97, lr: -10, accept: true, reason: 'rank', nFrames: 120, ms: 300 });
    c.voice(2);
    const t = await c.tick();
    expect(sent(t.calls)).toEqual([THETA_300]);
    noneValidated();
  });

  it('V2: «ναι αλλά 350» is a correction: the new confirmation shows 350', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    expect(sent(await c.say('ναι αλλά 350'))).toEqual([CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '350,00', 'Αύγουστος 2026')]);
    noneValidated();
    expect(rows()[0].voiceCommand.amount).toBe(350);
    expect(sent(await c.say('ναι'))).toEqual([D5]);
    expect(brief()).toEqual([{ status: 'validated', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 350, month: 8, year: 2026 }]);
  });

  it('V2: «ναι, για Ιούλιο» is a correction: the new confirmation shows July', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    expect(sent(await c.say('ναι, για Ιούλιο'))).toEqual([CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Ιούλιος 2026')]);
    noneValidated();
  });

  it('a yes that repeats what the confirmation shows is not a PLAIN yes: shown again (R3)', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    expect(sent(await c.say('ναι, 300 για Αύγουστο'))).toEqual([THETA_300]);
    noneValidated();
  });

  it('a spoken yes whose words hold a number its yes/no mode cannot read: nothing is taken', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    tg.recognize = (mode) => ({ ok: true, mode, transcript: 'ΝΑΙ ΑΛΛΑ ΤΡΙΑΚΟΣΙΑ ΠΕΝΗΝΤΑ', value: 'yes', p: 0.97, lr: -10, accept: true, reason: 'rank', nFrames: 120, ms: 300 });
    c.voice(1);
    const t = await c.tick();
    expect(sent(t.calls)).toEqual([THETA_300]);
    noneValidated();
  });
});

// ── 5. E: a correction started by a button ──────────────────────────────────

describe('must-hold 5 (E): «Όχι» → three buttons → «Ποσό» → a spoken amount in the amount mode', () => {
  it('the whole correction by buttons', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    const conf = lastButtons();
    const no = await c.tap(`vc:${conf.nonce}:n`, { messageId: conf.id });
    expect(said(no)).toEqual([
      ['answerCallbackQuery', null],
      ['editMessageReplyMarkup', conf.id],
      ['sendMessage', D6]
    ]);
    const fix = lastButtons();
    expect(fix.rows).toEqual([[['Όνομα', 'p'], ['Ποσό', 'a'], ['Μήνας', 'm']]]);
    expect(fix.nonce).not.toBe(conf.nonce);
    expect(rows()[0].voiceCommand).toMatchObject({ asked: 'whatToFix', nonce: fix.nonce, confirmationMessageId: fix.id, corrections: 1 });

    const amount = await c.tap(`vc:${fix.nonce}:a`, { messageId: fix.id });
    expect(said(amount)).toEqual([
      ['answerCallbackQuery', null],
      ['editMessageReplyMarkup', fix.id],
      ['sendMessage', D3]
    ]);
    expect(rows()[0].voiceCommand.asked).toBe('amount');

    tg.recognize = (mode) => ({ ok: true, mode, transcript: 'ΤΡΙΑΚΟΣΙΑ ΠΕΝΗΝΤΑ', value: 350, p: 0.97, lr: -10, accept: true, reason: 'rank', nFrames: 120, ms: 300 });
    c.voice(1);
    const t = await c.tick();
    expect(tg.modes).toEqual(['amount']); // V13: read in the amount mode
    expect(sent(t.calls)).toEqual([CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '350,00', 'Αύγουστος 2026')]);
    expect(rows()[0].voiceCommand).toMatchObject({ amount: 350, amountSource: 'voice', asked: 'confirm' });
    const again = lastButtons();
    expect(sent(await c.tap(`vc:${again.nonce}:y`, { messageId: again.id }))).toEqual([D5]);
    expect(brief()).toEqual([{ status: 'validated', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 350, month: 8, year: 2026 }]);
  });

  it('«Όνομα» and «Μήνας» ask their own questions', async () => {
    for (const [key, question, mode] of [
      ['p', D2, 'command'],
      ['m', D4, 'month']
    ]) {
      VS._clearAll();
      Object.assign(store, { rows: [], seq: 0 });
      resetTelegram();
      const c = chat();
      // eslint-disable-next-line no-await-in-loop
      await c.say('ενοίκιο Θήτα 300 Αύγουστος');
      const conf = lastButtons();
      // eslint-disable-next-line no-await-in-loop
      await c.tap(`vc:${conf.nonce}:n`, { messageId: conf.id });
      const fix = lastButtons();
      // eslint-disable-next-line no-await-in-loop
      expect(sent(await c.tap(`vc:${fix.nonce}:${key}`, { messageId: fix.id }))).toEqual([question]);
      tg.modes = [];
      tg.recognize = (m) => ({ ok: true, mode: m, transcript: 'ΙΟΥΛΙΟΣ', value: m === 'month' ? 7 : null, p: 0.97, lr: -10, accept: true, reason: 'rank', nFrames: 120, ms: 300 });
      c.voice(1);
      // eslint-disable-next-line no-await-in-loop
      await c.tick();
      expect(tg.modes).toEqual([mode]);
    }
  });

  it('a typed «όχι» brings the same three buttons; writing the correction directly still works', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    const conf = lastButtons();
    expect(said(await c.say('όχι'))).toEqual([
      ['editMessageReplyMarkup', conf.id],
      ['sendMessage', D6]
    ]);
    const fix = lastButtons();
    expect(fix.rows).toEqual([[['Όνομα', 'p'], ['Ποσό', 'a'], ['Μήνας', 'm']]]);
    expect(said(await c.say('400'))).toEqual([
      ['editMessageReplyMarkup', fix.id],
      ['sendMessage', CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '400,00', 'Αύγουστος 2026')]
    ]);
  });
});

// ── 6. A3: the keyboard refused ─────────────────────────────────────────────

describe('must-hold 6 (A3): Telegram refuses the keyboard', () => {
  it('the same confirmation goes once more without a keyboard and with today\'s sentence; a typed yes validates', async () => {
    const c = chat();
    tg.refuseKeyboard = true;
    c.text('ενοίκιο Θήτα 300 Αύγουστος');
    const t = await c.tick();
    expect(t.calls.map((x) => [x.method, !!x.body.reply_markup, !!x.refused])).toEqual([
      ['sendMessage', true, true],
      ['sendMessage', false, false]
    ]);
    expect(t.calls[1].body.text).toBe(CONFIRM_PLAIN('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Αύγουστος 2026'));
    expect(rows()[0].voiceCommand.nonce).toBeUndefined();
    tg.refuseKeyboard = false;
    expect(sent(await c.say('ναι'))).toEqual([D5]);
    expect(brief().map((r) => r.status)).toEqual(['validated']);
  });

  it('both refused: a «ναι» validates nothing', async () => {
    const c = chat();
    tg.refuseAll = true;
    c.text('ενοίκιο Θήτα 300 Αύγουστος');
    await c.tick();
    expect(tg.calls.map((x) => x.method)).toEqual(['sendMessage', 'sendMessage']);
    expect(rows()[0].voiceCommand).toMatchObject({ confirmationDelivered: false });
    tg.refuseAll = false;
    const again = await c.say('ναι');
    expect(sent(again)).toEqual([THETA_300]);
    expect(again.find((x) => x.method === 'sendMessage').body.reply_markup).toBeDefined(); // with a keyboard first
    expect(rows().filter((r) => r.status === 'validated')).toEqual([]);
    expect(sent(await c.say('ναι'))).toEqual([D5]); // delivered now: his next «ναι» validates
  });
});

// ── 7. C4: the sweep reads the records ──────────────────────────────────────

describe('must-hold 7 (C4): an expired record becomes abandoned, its buttons removed', () => {
  it('waits the limit plus the grace, then abandons the record and removes its buttons', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    const conf = lastButtons();
    jest.setSystemTime(T0 + 12 * MIN);
    await runInboxPollOnce(c.deps);
    expect(rows().map((r) => r.status)).toEqual(['awaiting_confirmation']);
    jest.setSystemTime(T0 + 13 * MIN);
    const before = tg.calls.length;
    await runInboxPollOnce(c.deps);
    expect(said(tg.calls.slice(before))).toEqual([['editMessageReplyMarkup', conf.id]]);
    expect(brief()).toEqual([{ status: 'abandoned', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 300, month: 8, year: 2026 }]);
    expect(rows()[0].voiceCommand.outcome).toBe('abandoned');
    // (EXEC-1b-B1b) no command was ever in EXECUTE mode here: the pass does not even load the engine
    expect(engineCalls).toEqual([]);
  });

  it('after a restart too: the sweep reads the record, not the memory', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    restart();
    jest.setSystemTime(T0 + 13 * MIN);
    await runInboxPollOnce(c.deps);
    expect(rows().map((r) => r.status)).toEqual(['abandoned']);
  });

  it('a message written after the limit finds no dialogue, and the record is closed', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    restart();
    jest.setSystemTime(T0 + 11 * MIN);
    const calls = await c.say('ναι');
    expect(sent(calls)).toHaveLength(1); // the bills lane's answer to a text it cannot use
    expect(rows().map((r) => r.status)).toEqual(['abandoned']);
  });
});

// ── the record is stored once ───────────────────────────────────────────────

describe('C1/C2: one row per dialogue, from its first confirmation on', () => {
  it('a question, the confirmation, a correction, «Όχι», a correction, «Ναι»: one row throughout', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300');
    expect(rows()).toEqual([]); // nothing is written before the first confirmation
    await c.say('Αύγουστος');
    await c.say('Ιούλιος');
    const conf = lastButtons();
    await c.tap(`vc:${conf.nonce}:n`, { messageId: conf.id });
    await c.say('320');
    const last = lastButtons();
    await c.tap(`vc:${last.nonce}:y`, { messageId: last.id });
    expect(brief()).toEqual([{ status: 'validated', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 320, month: 7, year: 2026 }]);
    expect(rows()[0].voiceCommand.telegramMessageIds).toEqual(c.st.ids);
  });

  it('the first write commits and its answer is lost: the retry stores no second row and asks nothing again', async () => {
    const c = chat();
    store.commitThenThrow = 1;
    c.text('ενοίκιο Θήτα 300 Αύγουστος');
    expect((await c.tick()).r.errors).toBe(1);
    const retry = await c.tick();
    expect(sent(retry.calls)).toEqual([]);
    expect(rows()).toHaveLength(1);
  });

  it('a command that replaces another writes its outcome into the old record', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    const old = lastButtons();
    const calls = await c.say('ενοίκιο Σίγμα 400 Ιούλιος');
    expect(said(calls)[0]).toEqual(['editMessageReplyMarkup', old.id]);
    expect(brief().map((r) => r.status)).toEqual(['abandoned', 'awaiting_confirmation']);
    expect(rows()[0].telegramMessageId).toBe(c.st.ids[1]); // keyed on the message that replaced it (Z3)
  });
});

// ── the guard, behaviourally (lead ruling on the guard) ─────────────────────

describe('B9 for the buttons: every money manager throws; a press path reaches none', () => {
  it('a command → the confirmation with buttons → «Ναι» → validated; and «Όχι» → a correction → a new confirmation → «Ναι»', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    let b = lastButtons();
    await c.tap(`vc:${b.nonce}:y`, { messageId: b.id });
    expect(rows().map((r) => r.status)).toEqual(['validated']);

    await c.say('ενοίκιο Σίγμα 400 Ιούλιος');
    b = lastButtons();
    await c.tap(`vc:${b.nonce}:n`, { messageId: b.id });
    await c.say('450');
    b = lastButtons();
    await c.tap(`vc:${b.nonce}:y`, { messageId: b.id });
    expect(brief()).toEqual([
      { status: 'validated', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 300, month: 8, year: 2026 },
      { status: 'validated', person: 'ΔΟΚΙΜΗ ΣΙΓΜΑ', amount: 450, month: 7, year: 2026 }
    ]);
    expect(moneyCalls).toEqual([]);
  });
});

// ── FIX-1: after the review ─────────────────────────────────────────────────

describe('FIX-1 R1: a yes counts only when written after the confirmation reached the chat', () => {
  const noneValidated = () => expect(rows().filter((r) => r.status === 'validated')).toEqual([]);
  it('the command and «ναι» in ONE batch: the yes was written before the bot answered', async () => {
    const c = chat();
    c.text('ενοίκιο Θήτα 300 Αύγουστος');
    c.text('ναι');
    const t = await c.tick();
    expect(t.r.errors).toBe(0);
    expect(sent(t.calls)).toEqual([THETA_300, THETA_300]);
    noneValidated();
    expect(sent(await c.say('ναι'))).toEqual([D5]); // written after: validated
  });
  it('after a correction, a yes queued before the NEW confirmation is not taken', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    c.text('350');
    c.text('ναι');
    const t = await c.tick();
    expect(sent(t.calls)).toEqual([CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '350,00', 'Αύγουστος 2026'), CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '350,00', 'Αύγουστος 2026')]);
    noneValidated();
    expect(sent(await c.say('ναι'))).toEqual([D5]);
    expect(brief()).toEqual([{ status: 'validated', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 350, month: 8, year: 2026 }]);
  });
  it('a yes that is a «reply» to the OLD confirmation after a correction is not taken; one to the live one is', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    const old = lastButtons();
    await c.say('350');
    const live = lastButtons();
    c.raw({ text: 'ναι', reply_to_message: { message_id: old.id } });
    expect(sent((await c.tick()).calls)).toEqual([CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '350,00', 'Αύγουστος 2026')]);
    noneValidated();
    c.raw({ text: 'ναι', reply_to_message: { message_id: lastButtons().id } });
    expect(sent((await c.tick()).calls)).toEqual([D5]);
    expect(live.id).toBeLessThan(lastButtons().id);
  });
});

describe('FIX-1 R2: from the first confirmation on the record is the truth', () => {
  it('the correction 350 is stored and its answer lost: the replay is silent, «ναι» validates 350', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    store.commitThenThrow = 1;
    c.text('350');
    expect((await c.tick()).r.errors).toBe(1);
    expect(sent((await c.tick()).calls)).toEqual([]); // the retry of «350»: swallowed
    expect(sent(await c.say('ναι'))).toEqual([D5]);
    expect(brief()).toEqual([{ status: 'validated', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 350, month: 8, year: 2026 }]);
  });
  it('a failed turn of a recorded dialogue drops the memory: the record is what is left', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    store.commitThenThrow = 1;
    c.text('350');
    expect((await c.tick()).r.errors).toBe(1);
    expect(VS.activeSession(REALM.realmId, Date.now())).toBeNull();
  });
  it('the first confirmation is stored and its answer lost: the stale memory is dropped, «ναι» validates', async () => {
    const c = chat();
    expect(sent(await c.say('ενοίκιο Θήτα 300'))).toEqual([D4]); // in memory only
    store.commitThenThrow = 1;
    c.text('Αύγουστος');
    expect((await c.tick()).r.errors).toBe(1);
    expect(sent((await c.tick()).calls)).toEqual([]); // the retry: the record holds it
    expect(sent(await c.say('ναι'))).toEqual([D5]);
    expect(brief().map((r) => r.status)).toEqual(['validated']);
  });
  it('the write fails before it commits: the retry runs the correction again from the record', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    store.failWrites = 1;
    c.text('350');
    expect((await c.tick()).r.errors).toBe(1);
    expect(sent((await c.tick()).calls)).toEqual([CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '350,00', 'Αύγουστος 2026')]);
    expect(sent(await c.say('ναι'))).toEqual([D5]);
    expect(brief()).toEqual([{ status: 'validated', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 350, month: 8, year: 2026 }]);
  });
});

describe('FIX-1 R3: only a PLAIN yes validates', () => {
  const noneValidated = () => expect(rows().filter((r) => r.status === 'validated')).toEqual([]);
  it.each([['ναι αλλά 0'], ['ναι αν θέλεις'], ['δεν είναι σωστό'], ['ναι όχι'], ['ναι 300'], ['ναι Θήτα'], ['ναι αλλά όχι τώρα']])(
    'typed «%s»: the confirmation shown again, nothing validated',
    async (answer) => {
      const c = chat();
      await c.say('ενοίκιο Θήτα 300 Αύγουστος');
      expect(sent(await c.say(answer))).toEqual([THETA_300]);
      noneValidated();
    }
  );
  it.each([['ναι'], ['Ναι, ευχαριστώ!'], ['ναι.'], ['NAI'], ['οκ'], ['εντάξει'], ['yes'], ['ναι ναι']])(
    'typed «%s»: validated',
    async (answer) => {
      const c = chat();
      await c.say('ενοίκιο Θήτα 300 Αύγουστος');
      expect(sent(await c.say(answer))).toEqual([D5]);
    }
  );
  it.each([
    ['ΝΑΙ ΟΧΙ', [THETA_300]],
    ['ΝΑΙ ΛΑΘΟΣ', [THETA_300]],
    ['ΝΑΙ', [D5]]
  ])('spoken, the verdict yes and the transcript «%s»', async (transcript, expected) => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    tg.recognize = (mode) => ({ ok: true, mode, transcript, value: mode === 'yesno' ? 'yes' : null, p: 0.97, lr: -10, accept: true, reason: 'rank', nFrames: 120, ms: 300 });
    c.voice(1);
    expect(sent((await c.tick()).calls)).toEqual(expected);
  });
});

describe('FIX-2: a spoken yes that names another piece is a correction (D2), not a yes', () => {
  const spoken = (c, transcript) => {
    tg.recognize = (mode) => ({ ok: true, mode, transcript, value: mode === 'yesno' ? 'yes' : null, p: 0.97, lr: -10, accept: true, reason: 'rank', nFrames: 120, ms: 300 });
    c.voice(1);
    return c.tick();
  };
  it.each([
    // (EARS-B) a month read out of the spoken correction is asked again before the confirmation
    ['ΝΑΙ ΓΙΑ ΙΟΥΛΙΟ', CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '300,00', 'Ιούλιος 2026'), { person: 'ΘΗΤΑ ΩΜΕΓΑΣ', month: 7 }, 'Ιούλιος'],
    ['ΝΑΙ ΣΙΓΜΑ', CONFIRM('ΔΟΚΙΜΗ ΣΙΓΜΑ', '300,00', 'Αύγουστος 2026'), { person: 'ΔΟΚΙΜΗ ΣΙΓΜΑ', month: 8 }, null]
  ])('«%s»: nothing validated, a new confirmation with the piece', async (transcript, confirmation, slots, monthAnswer) => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    const first = lastButtons();
    expect(tg.modes).toEqual([]);
    const t = await spoken(c, transcript);
    expect(tg.modes).toEqual(['yesno']);
    if (monthAnswer) {
      expect(sent(t.calls)).toEqual([D4]);
      expect(sent(await c.say(monthAnswer))).toEqual([confirmation]);
    } else expect(sent(t.calls)).toEqual([confirmation]);
    expect(lastButtons().nonce).not.toBe(first.nonce);
    expect(rows().filter((r) => r.status === 'validated')).toEqual([]);
    expect(brief()[0]).toMatchObject({ status: 'awaiting_confirmation', ...slots });
  });
  // FIX-3 F2: «ΝΑΙ ΑΥΓΟΥΣΤΟ» (the shown month) is not a plain yes: shown again, below
  it.each([['ΝΑΙ'], ['ΝΑΙ ΣΩΣΤΑ']])('«%s»: validated', async (transcript) => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    expect(sent((await spoken(c, transcript)).calls)).toEqual([D5]);
    expect(brief()).toEqual([{ status: 'validated', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 300, month: 8, year: 2026 }]);
  });
});

describe('FIX-1 R4: a voice note that could not be heard uses up the sender\'s yes', () => {
  it('confirmation → the recogniser unreachable → «ναι» → shown again', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    tg.recognize = () => {
      throw new Error('voiceasr down');
    };
    c.voice(1);
    expect(sent((await c.tick()).calls)).toEqual([
      'Η φωνητική αναγνώριση δεν είναι διαθέσιμη αυτή τη στιγμή. Γράψτε την εντολή ή δοκιμάστε αργότερα.'
    ]);
    expect(sent(await c.say('ναι'))).toEqual([THETA_300]);
    expect(rows().filter((r) => r.status === 'validated')).toEqual([]);
  });
});

describe('FIX-1 R5: the record holds its chat; a yes or a press counts only there', () => {
  it('the record stores the chat', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    expect(rows()[0].voiceCommand.chatId).toBe('777');
  });
  it.each([['after a restart', true], ['with the dialogue in memory', false]])(
    'the admin chat changed (%s): the old chat\'s command is abandoned, never answered; nothing validated',
    async (_name, withRestart) => {
      const c = chat();
      await c.say('ενοίκιο Θήτα 300 Αύγουστος');
      if (withRestart) restart();
      c.st.realm = { ...REALM, adminChatId: '888' };
      c.raw({ text: 'ναι' }, { chatId: 888 });
      const t = await c.tick();
      expect(t.r.errors).toBe(0);
      expect(t.calls.filter((x) => String(x.body.chat_id) === '777')).toEqual([]);
      expect(rows().map((r) => r.status)).toEqual(['abandoned']);
    }
  );
  it('a press in the new admin chat on the old chat\'s confirmation is refused', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    const conf = lastButtons();
    restart();
    c.st.realm = { ...REALM, adminChatId: '888' };
    const calls = await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id, chatId: 888 });
    expect(calls[0].body.text).toBe(REFUSED);
    expect(rows().filter((r) => r.status === 'validated')).toEqual([]);
  });
});

describe('FIX-1 R6: a command that replaced another is not lost when its turn fails', () => {
  it('A pending → B: A abandoned, B\'s confirmation sent, B\'s record not written → the retry: B pending', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    store.failCreates = 1;
    c.text('ενοίκιο Σίγμα 400 Ιούλιος');
    expect((await c.tick()).r.errors).toBe(1);
    const retry = await c.tick();
    expect(retry.r.errors).toBe(0);
    expect(sent(retry.calls)).toEqual([CONFIRM('ΔΟΚΙΜΗ ΣΙΓΜΑ', '400,00', 'Ιούλιος 2026')]);
    expect(brief()).toEqual([
      { status: 'abandoned', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 300, month: 8, year: 2026 },
      { status: 'awaiting_confirmation', person: 'ΔΟΚΙΜΗ ΣΙΓΜΑ', amount: 400, month: 7, year: 2026 }
    ]);
    expect(sent(await c.say('ναι'))).toEqual([D5]);
  });
});

describe('FIX-1 R7: the bills lane never waits for the dialogue', () => {
  it('a pending command, the write of the used-up yes fails, the sender\'s photo: ingested, no error, offset past it', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    store.failWrites = 1;
    c.photo(1);
    const t = await c.tick();
    expect(t.r).toMatchObject({ ingested: 1, errors: 0 });
    expect(c.st.offset).toBe(tg.updates.at(-1).update_id);
  });
});

// ── FIX-3: one rule for a typed or spoken yes ───────────────────────────────

describe('FIX-3 F1: a typed or spoken answer counts only as THE VERY NEXT message of the chat after the confirmation', () => {
  const noneValidated = () => expect(rows().filter((r) => r.status === 'validated')).toEqual([]);
  const open = async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    return { c, conf: lastButtons() };
  };
  it('a voice note whose download fails five times, then «ναι» → shown again', async () => {
    const { c } = await open();
    tg.failGetFile = 5;
    c.voice(1);
    for (let i = 0; i < 5; i++) expect((await c.tick()).r.errors).toBe(1); // the fifth skips it
    expect(sent(await c.say('ναι'))).toEqual([THETA_300]);
    noneValidated();
  });
  it('a PDF from the sender, a restart, then «ναι» → shown again', async () => {
    const { c } = await open();
    c.raw({ document: { file_id: 'pdf-1', file_name: 'logariasmos.pdf', mime_type: 'application/pdf' } });
    expect((await c.tick()).r.errors).toBe(0);
    restart();
    expect(sent(await c.say('ναι'))).toEqual([THETA_300]);
    noneValidated();
  });
  it('a restart, a PDF from the sender, then «ναι» → shown again', async () => {
    const { c } = await open();
    restart();
    c.raw({ document: { file_id: 'pdf-2', file_name: 'logariasmos.pdf', mime_type: 'application/pdf' } });
    expect((await c.tick()).r.errors).toBe(0);
    expect(sent(await c.say('ναι'))).toEqual([THETA_300]);
    noneValidated();
  });
  it('a correction «350» whose record write is skipped after five failures, then «ναι» → not validated', async () => {
    const { c } = await open();
    store.failWrites = 5;
    c.text('350');
    for (let i = 0; i < 5; i++) expect((await c.tick()).r.errors).toBe(1);
    const calls = await c.say('ναι');
    expect(sent(calls)).not.toContain(D5);
    noneValidated();
  });
  it('a sticker from ANOTHER person between → shown again', async () => {
    const { c } = await open();
    c.raw({ sticker: { file_id: 'st-1' } }, { from: 2 });
    await c.tick();
    expect(sent(await c.say('ναι'))).toEqual([THETA_300]);
    noneValidated();
  });
  it('the yes as the very next message → validated (holds)', async () => {
    const { c, conf } = await open();
    expect(c.text('ναι')).toBe(conf.id + 1);
    expect(sent((await c.tick()).calls)).toEqual([D5]);
  });
  it.each([
    ['the confirmation\'s own number', 0],
    ['the number after the next', 2]
  ])('a yes with %s → not validated', async (_name, delta) => {
    const { c, conf } = await open();
    c.raw({ text: 'ναι', message_id: conf.id + delta });
    expect(sent((await c.tick()).calls)).toEqual([THETA_300]);
    noneValidated();
  });
  it('a yes that quotes another chat\'s message (external_reply) → shown again', async () => {
    const { c, conf } = await open();
    c.raw({ text: 'ναι', external_reply: { origin: { type: 'user', date: 1 }, chat: { id: 555 }, message_id: conf.id } });
    expect(sent((await c.tick()).calls)).toEqual([THETA_300]);
    noneValidated();
  });
  it('a photo or a document writes nothing of the dialogue', async () => {
    const { c } = await open();
    const before = JSON.stringify(rows());
    c.photo(1);
    expect((await c.tick()).r).toMatchObject({ ingested: 1, errors: 0 });
    expect(JSON.stringify(rows())).toBe(before);
  });
});

describe('FIX-3 F2: plain, for both modalities', () => {
  const noneValidated = () => expect(rows().filter((r) => r.status === 'validated')).toEqual([]);
  it.each([['σωστό;'], ['σωστό?'], ['σωστά;'], ['ναι;'], ['ναι?'], ['ναι\u037e'], ['ναι？']])(
    'typed «%s» is a question: shown again',
    async (answer) => {
      const c = chat();
      await c.say('ενοίκιο Θήτα 300 Αύγουστος');
      expect(sent(await c.say(answer))).toEqual([THETA_300]);
      noneValidated();
    }
  );
  it.each([['ΝΑΙ ΙΟΥΛΙΟ Η ΑΥΓΟΥΣΤΟ'], ['ΝΑΙ ΣΙΓΜΑ Η ΘΗΤΑ'], ['ΝΑΙ 3ο5'], ['ΝΑΙ ΟΧΙ ΣΙΓΜΑ'], ['ΝΑΙ ΑΥΓΟΥΣΤΟ']])(
    'spoken yes with the transcript «%s»: the confirmation shown again unchanged',
    async (transcript) => {
      const c = chat();
      await c.say('ενοίκιο Θήτα 300 Αύγουστος');
      tg.recognize = (mode) => ({ ok: true, mode, transcript, value: mode === 'yesno' ? 'yes' : null, p: 0.97, lr: -10, accept: true, reason: 'rank', nFrames: 120, ms: 300 });
      c.voice(1);
      expect(sent((await c.tick()).calls)).toEqual([THETA_300]);
      noneValidated();
      expect(brief()[0]).toMatchObject({ person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 300, month: 8 });
    }
  );
});

describe('FIX-3 F3: the replacing command, when the old one\'s write commits and its answer is lost', () => {
  it('pending A → B: A\'s abandonment commits, its answer lost → the retry: B pending, one prompt for B', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    store.commitThenThrow = 1;
    c.text('ενοίκιο Σίγμα 400 Ιούλιος');
    const t1 = await c.tick();
    expect(t1.r.errors).toBe(1);
    const t2 = await c.tick();
    expect(t2.r.errors).toBe(0);
    expect([...sent(t1.calls), ...sent(t2.calls)]).toEqual([CONFIRM('ΔΟΚΙΜΗ ΣΙΓΜΑ', '400,00', 'Ιούλιος 2026')]);
    expect(brief()).toEqual([
      { status: 'abandoned', person: 'ΘΗΤΑ ΩΜΕΓΑΣ', amount: 300, month: 8, year: 2026 },
      { status: 'awaiting_confirmation', person: 'ΔΟΚΙΜΗ ΣΙΓΜΑ', amount: 400, month: 7, year: 2026 }
    ]);
  });
});

// ── FIX-4: a yes is returned by one statement, guarded by the plain test ────

describe('FIX-4: matchYesNo\'s yes is never returned as it is', () => {
  const noneValidated = () => expect(rows().filter((r) => r.status === 'validated')).toEqual([]);
  const after = async (answer) => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    const calls = await c.say(answer);
    return { c, calls };
  };
  // «νaι» below has a LATIN «a»: the whole-text transliteration reads a yes, the words do not
  it('«νaι thanks αλλά 350» (Latin a) → a correction to 350, nothing validated', async () => {
    const { calls } = await after('ν\u0061ι thanks αλλά 350');
    expect(sent(calls)).toEqual([CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '350,00', 'Αύγουστος 2026')]);
    noneValidated();
  });
  it.each([['ν\u0061ι please do not record this'], ['ν\u0061ι if certain'], ['ν\u0061ι thanks?'], ['ν\u0061ι thanks;'], ['ν\u0061ι thanks\u037e'], ['ν\u0061ι thanks？']])(
    '«%s» (Latin a) → shown again, nothing validated',
    async (answer) => {
      const { calls } = await after(answer);
      expect(sent(calls)).toEqual([THETA_300]);
      noneValidated();
    }
  );
});

describe('FIX-4: a plain yes in decomposed Unicode (NFD) is a plain yes', () => {
  const FORMS = ['ναι εντάξει', 'ναι μάλιστα', 'εντάξει ναι', 'ναι, εντάξει'].map((t) => t.normalize('NFD'));
  it('the forms really are decomposed', () => {
    for (const t of FORMS) expect(t).not.toBe(t.normalize('NFC'));
  });
  it.each(FORMS.map((t) => [t]))('typed «%s» → validated', async (answer) => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    expect(sent(await c.say(answer))).toEqual([D5]);
  });
  it.each(FORMS.map((t) => [t]))('spoken, the transcript «%s» → validated', async (transcript) => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 300 Αύγουστος');
    tg.recognize = (mode) => ({ ok: true, mode, transcript, value: mode === 'yesno' ? 'yes' : null, p: 0.97, lr: -10, accept: true, reason: 'rank', nFrames: 120, ms: 300 });
    c.voice(1);
    expect(sent((await c.tick()).calls)).toEqual([D5]);
  });
});
