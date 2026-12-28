/* eslint-env node, jest */
/**
 * EXEC-1b-B1a: the dialogue in EXECUTE mode, up to the confirmation. A fourth piece (how the
 * rent was paid: exact words, taken out of the text first), a look at the ledger before the
 * yes is asked, a confirmation made of the quote's figures, the ledger's refusals with four
 * correction buttons, and a record that keeps the mode, the method, the spoken flag and the
 * quote through a restart. A yes still ends as a rehearsal's does.
 *
 * Driven through the REAL scanner → router → dialogue with the scanner's REAL voice wiring (the
 * harness of voiceButtons.test.js: a fake Telegram that checks the Bot API shapes, a fake
 * InboxItem store, every money manager throwing). The mode and the look are handed in by a
 * PROBE WIRING (the scanner's own deps plus `executeMode` and `previewPayment`, a stand-in): the
 * scanner itself hands neither, and a test pins that. Names and figures are invented.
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
let realHandler;
const tenants = [];

// ── the probe: EXECUTE mode and the stand-in look at the ledger ─────────────
const PROBE = { on: false, keys: [], looks: [], answer: null, execute: async () => true };
let seals = 0;
const LABELS = {
  p6: 'ΘΗΤΑ ΩΜΕΓΑΣ · Δ1',
  p4: 'ΔΟΚΙΜΗ ΣΙΓΜΑ · Δ2',
  p7: 'ΕΠΙΤΑΓΗΣ ΑΝΝΑ · Δ3',
  p8: 'ΤΡΑΠΕΖΑΝΗΣ ΝΙΚΟΣ · Δ4',
  p9: 'ΚΑΠΠΑ ΜΑΡΙΑ · Δ5'
};
/** A quote as the ledger seals one: the month owed 350,00 before (synthetic figures). */
const quoteOf = (input, over = {}) => ({
  tenantId: input.tenantId,
  label: LABELS[input.tenantId] ?? input.tenantId,
  term: input.term,
  amountCents: input.amountCents,
  type: input.type,
  date: '22/12/2026',
  version: 3,
  beforeCents: -35000,
  afterCents: input.amountCents - 35000,
  attribution: [{ category: 'rent', lineKey: 'preTax:0', amountCents: input.amountCents }],
  archived: false,
  terminationDate: null,
  monthly: true,
  recentReceipts: [],
  seal: `seal-${++seals}`,
  ...over
});
async function preview(realmId, input) {
  PROBE.looks.push({ realmId, ...input });
  return PROBE.answer ? PROBE.answer(input) : { quote: quoteOf(input) };
}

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
        mod[n] = () => {
          moneyCalls.push(`${m}.${n}`);
          throw new Error(`the dialogue reached a money manager: ${m}.${n}`);
        };
      }
      return mod;
    });
  }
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
  // THE PROBE WIRING: the scanner's own voice wiring, as it is, handed to the dialogue; with
  // PROBE.on the organisation is in EXECUTE mode and the look at the ledger is a stand-in.
  // (EXEC-1b-B1b) This suite pins the dialogue UP TO the confirmation: the probe hands it no
  // execution engine, so a yes ends as it did in B1a; the act is voiceDialogueAct.test.js's.
  realHandler = await import('../jobs/voicecommandhandler.js');
  jest.unstable_mockModule('../jobs/voicecommandhandler.js', () => ({
    ...realHandler,
    handleVoiceCommand: (realm, input, deps) => {
      PROBE.keys = Object.keys(deps);
      return realHandler.handleVoiceCommand(
        realm,
        input,
        PROBE.on
          ? {
              ...deps,
              executeMode: (realmId) => PROBE.execute(realmId),
              previewPayment: preview,
              claim: undefined,
              run: undefined,
              tell: undefined,
              executedCommand: undefined
            }
          : deps
      );
    }
  }));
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
  Object.assign(store, { rows: [], seq: 0, failWrites: 0, failCreates: 0, commitThenThrow: 0 });
  resetTelegram();
  tenants.length = 0;
  tenants.push(
    { _id: 'p6', name: 'ΘΗΤΑ ΩΜΕΓΑΣ', realmId: REALM.realmId },
    { _id: 'p4', name: 'ΔΟΚΙΜΗ ΣΙΓΜΑ', realmId: REALM.realmId },
    { _id: 'p7', name: 'ΕΠΙΤΑΓΗΣ ΑΝΝΑ', realmId: REALM.realmId },
    { _id: 'p8', name: 'ΤΡΑΠΕΖΑΝΗΣ ΝΙΚΟΣ', realmId: REALM.realmId }
  );
  Object.assign(PROBE, { on: false, keys: [], looks: [], answer: null, execute: async () => true });
  seals = 0;
});

afterEach(() => {
  jest.useRealTimers();
  expect(tg.violations).toEqual([]);
  expect(moneyCalls).toEqual([]);
});

const NB = '\u00a0';
const TAIL = 'Δοκιμαστική λειτουργία: δεν θα καταχωρηθεί τίποτα αυτόματα.';
const CONFIRM = (name, amount, month) =>
  `Επιβεβαιώστε: καταβολή ενοικίου — ${name}, ${amount}${NB}€, ${month}. Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά. ${TAIL}`;
const D2 = 'Ποιον αφορά; Πείτε ή γράψτε το όνομα.';
const D3 = 'Ποιο είναι το ποσό; Πείτε σκέτο το ποσό (π.χ. «τριακόσια πενήντα») ή γράψτε το με ψηφία (π.χ. 350 ή 80,50).';
const D5 = 'Καταγράφηκε ως δείγμα επικύρωσης. (Δοκιμαστική λειτουργία — καμία καταβολή δεν καταχωρήθηκε στην εφαρμογή.)';
const D6 = 'Τι να διορθώσω; Στείλτε το σωστό στοιχείο — όνομα, ποσό ή μήνα (γραπτά ή φωνητικά).';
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
const restart = () => VS._clearAll();

// ── the texts of this order ─────────────────────────────────────────────────
const T1 = 'Μέθοδος πληρωμής:';
const T11 = 'Τι να διορθώσω; Στείλτε το σωστό στοιχείο: όνομα, ποσό, μήνα ή μέθοδο πληρωμής (γραπτά ή φωνητικά).';
const R10 = 'Η εφαρμογή δεν δέχεται αυτή την καταβολή από το bot. Καταχωρήστε την στην εφαρμογή.';
const LAST_TYPED = 'Θα καταχωρηθεί στα Ενοίκια. Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά.';
const LAST_SPOKEN = 'Θα καταχωρηθεί στα Ενοίκια μόλις πατήσετε «Ναι». Για διόρθωση πατήστε «Όχι».';
const LAST_PLAIN = 'Απαντήστε «ναι» ή «όχι» (γραπτά ή φωνητικά).';
const BILLS_LANE = /^Έλαβα το μήνυμα, αλλά δεν αναγνώρισα εντολή\./;
const eur = (s) => `${s}${NB}€`;
/** T2 as the order writes it, line by line. */
const T2 = ({ label = 'ΘΗΤΑ ΩΜΕΓΑΣ · Δ1', amount, month = 'Δεκέμβριος 2026', method, date = '22/12/2026', before, after, previous, last = LAST_TYPED }) =>
  [
    'Επιβεβαιώστε την καταβολή ενοικίου:',
    label,
    `${eur(amount)} · ${month} · ${method}`,
    `Ημερομηνία καταβολής: ${date}`,
    before,
    after,
    ...(previous ? [`Από αυτά, ${eur(previous)} καλύπτουν προηγούμενο υπόλοιπο.`] : []),
    last
  ].join('\n');
/** T2 of the stand-in quote: 350,00 owed before; the amount paid against it. */
const T2_OF = (amount, method, over = {}) => {
  const after = Math.round(Number(amount.replace('.', '').replace(',', '.')) * 100) - 35000;
  const fmt = (c) => new Intl.NumberFormat('el', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(c / 100);
  return T2({
    amount,
    method,
    before: `Χρεωστικό υπόλοιπο τώρα: ${eur('350,00')}`,
    after:
      after < 0
        ? `Μετά την καταβολή: χρεωστικό υπόλοιπο ${eur(fmt(-after))}`
        : after > 0
          ? `Μετά την καταβολή: πιστωτικό υπόλοιπο ${eur(fmt(after))}`
          : `Μετά την καταβολή: υπόλοιπο ${eur('0,00')}`,
    ...over
  });
};
const CONFIRM_KEYS = [[['Ναι', 'y'], ['Όχι', 'n']]];
const FIX4 = [[['Όνομα', 'p'], ['Ποσό', 'a'], ['Μήνας', 'm'], ['Μέθοδος', 'h']]];
const FIX3 = [[['Όνομα', 'p'], ['Ποσό', 'a'], ['Μήνας', 'm']]];
const METHOD_KEYS = [[['Μεταφορά', 't'], ['Μετρητά', 'c'], ['Επιταγή', 'q']]];
const DEC = 'Δεκέμβριος 2026';
/** Press the button of the bot's last keyboard that carries this label. */
async function tapLabel(c, label) {
  const b = lastButtons();
  const key = b.rows.flat().find(([t]) => t === label)?.[1];
  expect({ label, key: !!key }).toEqual({ label, key: true });
  return c.tap(`vc:${b.nonce}:${key}`, { messageId: b.id });
}
const heardAs = (transcript, value = null) => (mode) => ({
  ok: true,
  mode,
  transcript,
  value,
  p: 0.97,
  lr: -10,
  accept: true,
  reason: 'rank',
  nFrames: 120,
  ms: 300
});
async function sayVoice(c, transcript, value) {
  tg.recognize = heardAs(transcript, value);
  c.voice();
  const t = await c.tick();
  expect(t.r.errors).toBe(0);
  return t.calls;
}
const record = () => rows().at(-1);
const REHEARSAL_KEYS = [
  'intent', 'personId', 'personName', 'personConfidence', 'amount', 'amountSource', 'month', 'year',
  'transcript', 'telegramFileIds', 'telegramMessageIds', 'decodes', 'corrections', 'outcome',
  'dialogueId', 'asked', 'nonce', 'confirmationMessageId', 'senderId', 'expiresAt',
  'confirmationDelivered', 'chatId'
];

// ── 9. NOT REACHABLE: the scanner hands neither the mode nor the look ────────

describe('must-hold 9: with the scanner\'s real wiring nothing changes', () => {
  // (EXEC-1b-B1b, on purpose) the scanner hands the mode, the look and the engine; B1a: the eleven
  it('the dialogue is handed the eleven keys and those of EXECUTE mode; without the switch the mode is off', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    expect(PROBE.keys).toEqual([
      'now', 'newId', 'downloadFileById', 'recognize', 'peopleForRealm', 'sendReply',
      'saveSample', 'sampleExists', 'removeButtons', 'answerPress', 'pendingSession',
      'executeMode', 'previewPayment', 'claim', 'run', 'tell', 'executedCommand',
      // (WHOPAID) the reader of the month's rows for «ποιοι πλήρωσαν;»
      'rentsOfMonth',
      // (EXEC-2) the undo of a payment the bot recorded
      'previewUndo', 'undoPayment'
    ]);
    expect(record().voiceCommand.mode).toBeUndefined();
  });

  it('a rent command with «μετρητά» is today\'s rehearsal, word for word (the released answers)', async () => {
    const c = chat();
    let calls = await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    expect(sent(calls)).toEqual([CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '350,00', DEC)]);
    expect(lastButtons().rows).toEqual(CONFIRM_KEYS);
    expect(Object.keys(record().voiceCommand)).toEqual(REHEARSAL_KEYS);
    expect(sent(await tapLabel(c, 'Ναι'))).toEqual([D5]);
    // the released code reads «επιταγή» as the tenant ΕΠΙΤΑΓΗΣ: so does the real wiring today
    calls = await c.say('ενοίκιο 362 Δεκέμβριος επιταγή');
    expect(sent(calls)).toEqual([CONFIRM('ΕΠΙΤΑΓΗΣ ΑΝΝΑ', '362,00', DEC)]);
    expect(sent(await tapLabel(c, 'Ναι'))).toEqual([D5]);
    // and the everyday forms with a method word are no command
    for (const m of ['Θήτα 368 Δεκέμβριος μετρητά', 'πλήρωσε ο Θήτα 366 Δεκέμβριος μετρητά']) {
      const n = rows().length;
      const said1 = sent(await c.say(m));
      expect(said1).toHaveLength(1);
      expect(said1[0]).toMatch(BILLS_LANE);
      expect(rows()).toHaveLength(n);
    }
    expect(PROBE.looks).toEqual([]);
  });
});

// ── 2. the method words ─────────────────────────────────────────────────────

describe('must-hold 2: the seven words, taken out before the name is looked for', () => {
  const WORDS = [
    ['μετρητά', 'cash', 'metrhta'],
    ['μετρητοίς', 'cash', 'metrhtois'],
    ['τράπεζα', 'transfer', 'trapeza'],
    ['κατάθεση', 'transfer', 'katathesh'],
    ['μεταφορά', 'transfer', 'metafora'],
    ['έμβασμα', 'transfer', 'emvasma'],
    ['επιταγή', 'cheque', 'epitagh']
  ];
  const people = () => tenants.map((t) => ({ id: t._id, name: t.name }));
  const read = (text) => {
    const r = VS.extractSlots({ text, source: 'text' }, people(), T0, { methods: true });
    return { command: VS.isCommand(r), intent: r.intent, person: r.person?.id, amount: r.amount?.value, month: r.month, year: r.year, method: r.method };
  };
  const BASE = ['ενοίκιο', 'Θήτα', '350', 'Δεκέμβριος'];
  const without = () => read(BASE.join(' '));
  it('the reading without a word', () => {
    expect(without()).toEqual({ command: true, intent: 'rentPayment', person: 'p6', amount: 350, month: 12, year: 2026, method: undefined });
  });
  for (const [word, method, latin] of WORDS) {
    for (const form of [word, word.toUpperCase(), latin, `${latin.toUpperCase()},`]) {
      for (const at of [0, 2, 4]) {
        it(`«${form}» at ${at} → the same tenant, amount and month, and ${method}`, () => {
          const ws = [...BASE];
          ws.splice(at, 0, form);
          expect(read(ws.join(' '))).toEqual({ ...without(), method });
        });
      }
    }
  }
  it('a whole greeklish command keeps its reading', () => {
    expect(read('enoikio thita 350 dekemvrios metafora')).toEqual({ ...without(), method: 'transfer' });
  });
  it('no fuzzy match: a look-alike is no method, and a name stays a name', () => {
    expect(read('ενοίκιο Επιταγής 350 Δεκέμβριος')).toMatchObject({ command: true, person: 'p7', method: undefined });
    expect(read('ενοίκιο Επιταγής 350 Δεκέμβριος μετρητά')).toMatchObject({ command: true, person: 'p7', method: 'cash' });
    expect(read('ενοίκιο Θήτα 350 Δεκέμβριος μετρητοί')).toMatchObject({ method: undefined });
    expect(read('ενοίκιο Θήτα 350 Δεκέμβριος επιταγές')).toMatchObject({ method: undefined });
  });
  it('two methods: none taken; the same method twice: taken', () => {
    const r = VS.extractSlots({ text: 'ενοίκιο Θήτα 350 Δεκέμβριος μετρητά επιταγή', source: 'text' }, people(), T0, { methods: true });
    expect([r.method, r.methodTie, r.person?.id]).toEqual([undefined, true, 'p6']);
    expect(read('ενοίκιο Θήτα 350 Δεκέμβριος τράπεζα μεταφορά').method).toBe('transfer');
  });
  it('(Y2) a taken word leaves its sentence marks: a question stays a question', () => {
    expect(read('πλήρωσε ο Θήτα 350 Δεκέμβριος μετρητά;')).toMatchObject({ command: false, method: 'cash' });
    expect(read('ενοίκιο Θήτα 350 μετρητά; Δεκέμβριος')).toMatchObject({ command: false, method: 'cash' });
    expect(read('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά.')).toMatchObject({ command: true, person: 'p6', method: 'cash' });
  });
  it('in a rehearsal (no mode) the words are not taken out: today\'s reading', () => {
    const r = VS.extractSlots({ text: 'Θήτα 368 Δεκέμβριος μετρητά', source: 'text' }, people(), T0);
    expect([VS.isCommand(r), r.method]).toEqual([false, undefined]);
  });

  describe('the census\'s cases, through the bot', () => {
    beforeEach(() => {
      PROBE.on = true;
    });
    it('«ενοίκιο 362 Δεκέμβριος επιταγή» with a tenant ΕΠΙΤΑΓΗΣ: no tenant taken from the word', async () => {
      const c = chat();
      expect(sent(await c.say('ενοίκιο 362 Δεκέμβριος επιταγή'))).toEqual([D2]);
      expect(sent(await c.say('Θήτα'))).toEqual([T2_OF('362,00', 'επιταγή')]);
    });
    it('«πλήρωσε ο Θήτα 366 Δεκέμβριος μετρητά» is a command', async () => {
      const c = chat();
      expect(sent(await c.say('πλήρωσε ο Θήτα 366 Δεκέμβριος μετρητά'))).toEqual([T2_OF('366,00', 'μετρητά')]);
    });
    it('«Θήτα 368 Δεκέμβριος μετρητά» is a command', async () => {
      const c = chat();
      expect(sent(await c.say('Θήτα 368 Δεκέμβριος μετρητά'))).toEqual([T2_OF('368,00', 'μετρητά')]);
    });
    it('a tenant whose name looks like a method word is found by his name', async () => {
      const c = chat();
      expect(sent(await c.say('ενοίκιο Επιταγής 350 Δεκέμβριος κατάθεση'))).toEqual([
        T2_OF('350,00', 'μεταφορά', { label: 'ΕΠΙΤΑΓΗΣ ΑΝΝΑ · Δ3' })
      ]);
      expect(PROBE.looks.map((l) => [l.tenantId, l.type])).toEqual([['p7', 'transfer']]);
    });
    it('two methods → T1 asked', async () => {
      const c = chat();
      expect(sent(await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά επιταγή'))).toEqual([T1]);
      expect(PROBE.looks).toEqual([]);
    });
  });
});

// ── 3. T1 ───────────────────────────────────────────────────────────────────

describe('must-hold 3: «Μέθοδος πληρωμής:» is asked last, with three buttons', () => {
  beforeEach(() => {
    PROBE.on = true;
  });
  it('asked after the other pieces', async () => {
    const c = chat();
    expect(sent(await c.say('ενοίκιο Θήτα Δεκέμβριος'))).toEqual([D3]);
    expect(sent(await c.say('350'))).toEqual([T1]);
    expect(lastButtons().rows).toEqual(METHOD_KEYS);
    expect(record().voiceCommand).toMatchObject({ mode: 'execute', asked: 'method' });
  });
  for (const [label, word, type] of [
    ['Μεταφορά', 'μεταφορά', 'transfer'],
    ['Μετρητά', 'μετρητά', 'cash'],
    ['Επιταγή', 'επιταγή', 'cheque']
  ]) {
    it(`the button «${label}» → the look with ${type} → T2`, async () => {
      const c = chat();
      await c.say('ενοίκιο Θήτα 350 Δεκέμβριος');
      const t1 = lastButtons();
      const calls = await tapLabel(c, label);
      expect(said(calls)).toEqual([
        ['answerCallbackQuery', null],
        ['editMessageReplyMarkup', t1.id],
        ['sendMessage', T2_OF('350,00', word)]
      ]);
      expect(PROBE.looks).toEqual([{ realmId: REALM.realmId, tenantId: 'p6', term: 2026120100, amountCents: 35000, type }]);
      expect(lastButtons().rows).toEqual(CONFIRM_KEYS);
    });
  }
  it('a typed exact word', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος');
    expect(sent(await c.say('Μετρητά'))).toEqual([T2_OF('350,00', 'μετρητά')]);
    expect(record().voiceCommand.spoken).toBeUndefined();
  });
  it('a spoken exact word: the piece was spoken', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος');
    expect(sent(await sayVoice(c, 'ΚΑΤΑΘΕΣΗ'))).toEqual([T2_OF('350,00', 'μεταφορά', { last: LAST_SPOKEN })]);
    expect(tg.modes).toEqual(['command']);
    expect(record().voiceCommand.spoken).toBe(true);
  });
  it('anything else asks T1 again', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος');
    for (const m of ['με μετρητά', 'μετρητοί', '400', 'ναι', 'όχι']) {
      expect([m, sent(await c.say(m))]).toEqual([m, [T1]]);
    }
    expect(record().voiceCommand).toMatchObject({ amount: 350, asked: 'method' });
    expect(PROBE.looks).toEqual([]);
  });
  it('a method button at another stage, or with an old nonce, is refused as today\'s presses are', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος');
    const t1 = lastButtons();
    await tapLabel(c, 'Μετρητά');
    const t2 = lastButtons();
    const refusedOf = (calls) => calls.filter((x) => x.method === 'answerCallbackQuery').map((x) => x.body.text);
    // the confirmation's own nonce with a method's key
    expect(refusedOf(await c.tap(`vc:${t2.nonce}:c`, { messageId: t2.id }))).toEqual([REFUSED]);
    // the old T1's buttons
    expect(refusedOf(await c.tap(`vc:${t1.nonce}:q`, { messageId: t1.id }))).toEqual([REFUSED]);
    // «Μέθοδος» is not a key of a rehearsal correction
    expect(refusedOf(await c.tap(`vc:${t2.nonce}:h`, { messageId: t2.id }))).toEqual([REFUSED]);
    expect(record().voiceCommand).toMatchObject({ method: 'cash', asked: 'confirm', nonce: t2.nonce });
  });
});

// ── 4. T2 ───────────────────────────────────────────────────────────────────

describe('must-hold 4: T2, every line from the quote', () => {
  const q = (over) => ({
    tenantId: 'p6',
    label: 'ΘΗΤΑ ΩΜΕΓΑΣ · Δ1, Δ2',
    term: 2026120100,
    amountCents: 35000,
    type: 'transfer',
    date: '23/12/2026',
    beforeCents: 0,
    afterCents: 0,
    attribution: [],
    ...over
  });
  const t2 = (quote, spoken = false) => {
    const r = VS.quoteConfirm({ slots: {}, quote, spoken });
    return [r.say, r.plain, r.keyboard, r.asked];
  };
  const lines = (label, amountLine, date, before, after, extra, last) =>
    ['Επιβεβαιώστε την καταβολή ενοικίου:', label, amountLine, `Ημερομηνία καταβολής: ${date}`, before, after, ...extra, last].join('\n');
  it('owes before, owes after; a label with «·» and two apartments; transfer', () => {
    const quote = q({ beforeCents: -50000, afterCents: -15000 });
    const body = (last) =>
      lines('ΘΗΤΑ ΩΜΕΓΑΣ · Δ1, Δ2', `${eur('350,00')} · Δεκέμβριος 2026 · μεταφορά`, '23/12/2026', `Χρεωστικό υπόλοιπο τώρα: ${eur('500,00')}`, `Μετά την καταβολή: χρεωστικό υπόλοιπο ${eur('150,00')}`, [], last);
    expect(t2(quote)).toEqual([body(LAST_TYPED), body(LAST_PLAIN), 'confirm', 'confirm']);
    expect(t2(quote, true)).toEqual([body(LAST_SPOKEN), body(LAST_PLAIN), 'confirm', 'confirm']);
  });
  it('nothing before, a credit after; cash; a thousand', () => {
    const quote = q({ amountCents: 123456, type: 'cash', beforeCents: 0, afterCents: 123456, term: 2027010100 });
    expect(t2(quote)[0]).toBe(
      lines('ΘΗΤΑ ΩΜΕΓΑΣ · Δ1, Δ2', `${eur('1.234,56')} · Ιανουάριος 2027 · μετρητά`, '23/12/2026', `Υπόλοιπο τώρα: ${eur('0,00')}`, `Μετά την καταβολή: πιστωτικό υπόλοιπο ${eur('1.234,56')}`, [], LAST_TYPED)
    );
  });
  it('a credit before, nothing after; cheque; the previous-balance line only when the attribution puts money on it', () => {
    const base = { type: 'cheque', beforeCents: 2000, afterCents: 0 };
    const body = (extra) =>
      lines('ΘΗΤΑ ΩΜΕΓΑΣ · Δ1, Δ2', `${eur('350,00')} · Δεκέμβριος 2026 · επιταγή`, '23/12/2026', `Πιστωτικό υπόλοιπο τώρα: ${eur('20,00')}`, `Μετά την καταβολή: υπόλοιπο ${eur('0,00')}`, extra, LAST_TYPED);
    expect(t2(q(base))[0]).toBe(body([]));
    expect(t2(q({ ...base, attribution: [{ category: 'rent', lineKey: 'preTax:0', amountCents: 35000 }, { category: 'previousBalance', lineKey: 'previousBalance', amountCents: 0 }] }))[0]).toBe(body([]));
    expect(
      t2(q({ ...base, attribution: [{ category: 'previousBalance', lineKey: 'previousBalance', amountCents: 12000 }, { category: 'rent', lineKey: 'preTax:0', amountCents: 23000 }] }))[0]
    ).toBe(body([`Από αυτά, ${eur('120,00')} καλύπτουν προηγούμενο υπόλοιπο.`]));
  });
  it('through the bot: sent with buttons, the quote stored whole on the record', async () => {
    PROBE.on = true;
    PROBE.answer = (input) => ({ quote: quoteOf(input, { beforeCents: -60000, afterCents: -25000, attribution: [{ category: 'previousBalance', lineKey: 'previousBalance', amountCents: 25000 }, { category: 'rent', lineKey: 'preTax:0', amountCents: 10000 }] }) });
    const c = chat();
    const calls = await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    expect(sent(calls)).toEqual([
      T2({ amount: '350,00', method: 'μετρητά', before: `Χρεωστικό υπόλοιπο τώρα: ${eur('600,00')}`, after: `Μετά την καταβολή: χρεωστικό υπόλοιπο ${eur('250,00')}`, previous: '250,00' })
    ]);
    expect(lastButtons().rows).toEqual(CONFIRM_KEYS);
    expect(record().voiceCommand.quote).toEqual(quoteOf({ tenantId: 'p6', term: 2026120100, amountCents: 35000, type: 'cash' }, { seal: 'seal-1', beforeCents: -60000, afterCents: -25000, attribution: [{ category: 'previousBalance', lineKey: 'previousBalance', amountCents: 25000 }, { category: 'rent', lineKey: 'preTax:0', amountCents: 10000 }] }));
  });
  it('through the bot without buttons (Telegram refuses them): the same lines, the plain last line', async () => {
    PROBE.on = true;
    tg.refuseKeyboard = true;
    const c = chat();
    expect(sent(await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά'))).toEqual([T2_OF('350,00', 'μετρητά', { last: LAST_PLAIN })]);
    expect(record().voiceCommand).toMatchObject({ confirmationDelivered: true, asked: 'confirm' });
    // (EXEC-1b-B1b, C) the record names THIS confirmation by its nonce, buttons or not; that they
    // were refused is its own fact (B1a: no nonce)
    expect(record().voiceCommand.nonce).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(record().voiceCommand.buttonsDelivered).toBe(false);
  });
  it('a yes still ends as a rehearsal does', async () => {
    PROBE.on = true;
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    expect(sent(await tapLabel(c, 'Ναι'))).toEqual([D5]);
    expect(record()).toMatchObject({ status: 'validated', voiceCommand: { outcome: 'validated', mode: 'execute' } });
    expect(moneyCalls).toEqual([]);
  });
});

// ── 5. the refusals ─────────────────────────────────────────────────────────

describe('must-hold 5: a refusal → its sentence and four correction buttons; a throw → R10', () => {
  const SENTENCES = {
    notStarted: 'Ο Ιανουάριος 2027 δεν έχει αρχίσει ακόμη, γι\' αυτό δεν δέχεται καταβολή.',
    noMonth: 'Ο ενοικιαστής δεν έχει ενοίκιο για τον Μάρτιο 2025.',
    notMonthly: 'Η μίσθωση του ενοικιαστή δεν είναι μηνιαία. Καταχωρήστε την καταβολή στην εφαρμογή.',
    archived: 'Ο ενοικιαστής είναι αρχειοθετημένος. Καταχωρήστε την καταβολή στην εφαρμογή.',
    amount: 'Το ποσό πρέπει να είναι από 0,01 € έως 10.000.000,00 €.',
    type: 'Η μέθοδος πληρωμής πρέπει να είναι μετρητά, μεταφορά ή επιταγή.',
    full: 'Ο Δεκέμβριος 2026 έχει ήδη 20 καταβολές, όσες δέχεται ένας μήνας. Καταχωρήστε την καταβολή στην εφαρμογή.',
    sameLabel: 'Υπάρχει κι άλλος ενοικιαστής με το ίδιο όνομα και τα ίδια ακίνητα. Καταχωρήστε την καταβολή στην εφαρμογή.',
    notAppendable: 'Ο ενοικιαστής έχει παλαιότερες καταχωρήσεις που το bot δεν μπορεί να κρατήσει όπως είναι. Καταχωρήστε την καταβολή στην εφαρμογή.',
    ledger: R10
  };
  it('the ledger\'s own sentences are the approved ones (rentmanager `_botText`)', () => {
    const src = fs.readFileSync(path.join(HERE, '../managers/rentmanager.ts'), 'utf8');
    const body = src.slice(src.indexOf('function _botText('), src.indexOf('const BOT_TEXT_RACE'));
    const lit = (s) => s.replace('Ιανουάριος 2027', '${month}').replace('Δεκέμβριος 2026', '${month}').replace('Μάρτιο 2025', '${monthAcc}');
    for (const [code, text] of Object.entries(SENTENCES)) {
      const quoted = /\$\{/.test(lit(text)) ? `\`${lit(text)}\`` : `'${text.replace(/'/g, "\\'")}'`;
      expect([code, body.includes(quoted)]).toEqual([code, true]);
    }
    expect(body).toContain("'Δεν καταχωρήθηκε: τα στοιχεία άλλαξαν από την επιβεβαίωση. Στείλτε ξανά την εντολή.'");
    expect(body).toContain("'Η επιβεβαίωση δεν είναι έγκυρη. Στείλτε ξανά την εντολή.'");
  });
  beforeEach(() => {
    PROBE.on = true;
  });
  for (const [code, text] of Object.entries(SENTENCES)) {
    it(`${code}: ONE message, the four buttons; a correction → a new look → T2`, async () => {
      let refuse = true;
      PROBE.answer = (input) => (refuse ? { refused: { code, text } } : { quote: quoteOf(input) });
      const c = chat();
      const calls = await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
      expect(sent(calls)).toEqual([text]);
      expect(lastButtons().rows).toEqual(FIX4);
      expect(record().voiceCommand).toMatchObject({ asked: 'whatToFix', mode: 'execute', method: 'cash' });
      expect(record().voiceCommand.quote).toBeUndefined();
      refuse = false;
      expect(sent(await c.say('400'))).toEqual([T2_OF('400,00', 'μετρητά')]);
      expect(PROBE.looks.map((l) => l.amountCents)).toEqual([35000, 40000]);
    });
  }
  it('a throw of the look: R10 with the buttons, no crash, the dialogue still open; «Μέθοδος» asks T1', async () => {
    let fail = true;
    PROBE.answer = (input) => {
      if (fail) throw new Error('the ledger is down');
      return { quote: quoteOf(input) };
    };
    const c = chat();
    expect(sent(await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά'))).toEqual([R10]);
    expect(lastButtons().rows).toEqual(FIX4);
    expect(VS.activeSession(REALM.realmId, Date.now())).not.toBeNull();
    fail = false;
    expect(sent(await tapLabel(c, 'Μέθοδος'))).toEqual([T1]);
    expect(sent(await tapLabel(c, 'Επιταγή'))).toEqual([T2_OF('350,00', 'επιταγή')]);
  });
});

// ── 6. a correction after a confirmation ────────────────────────────────────

describe('must-hold 6: a correction after T2 → a new look, a new message, a new nonce', () => {
  beforeEach(() => {
    PROBE.on = true;
  });
  it('«Όχι» → T11 with four buttons → «Ποσό» → 400 → a new quote; the old buttons removed', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    const first = lastButtons();
    const sealOne = record().voiceCommand.quote.seal;
    let calls = await tapLabel(c, 'Όχι');
    expect(said(calls)).toEqual([['answerCallbackQuery', null], ['editMessageReplyMarkup', first.id], ['sendMessage', T11]]);
    expect(lastButtons().rows).toEqual(FIX4);
    expect(record().voiceCommand.quote).toBeUndefined();
    const fix = lastButtons();
    calls = await tapLabel(c, 'Ποσό');
    expect(sent(calls)).toEqual([D3]);
    calls = await c.say('400');
    expect(sent(calls)).toEqual([T2_OF('400,00', 'μετρητά')]);
    const second = lastButtons();
    expect(second.nonce).not.toBe(first.nonce);
    expect(second.id).not.toBe(first.id);
    expect(fix.id).not.toBe(second.id);
    const q = record().voiceCommand.quote;
    expect([q.amountCents, q.seal === sealOne, record().voiceCommand.nonce]).toEqual([40000, false, second.nonce]);
    expect(PROBE.looks.map((l) => l.amountCents)).toEqual([35000, 40000]);
  });
  it('a typed correction at T2 («ναι αλλά 400»), and one that carries a method word', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    const first = lastButtons();
    let calls = await c.say('ναι αλλά 400');
    expect(said(calls)).toEqual([['editMessageReplyMarkup', first.id], ['sendMessage', T2_OF('400,00', 'μετρητά')]]);
    calls = await c.say('επιταγή');
    expect(sent(calls)).toEqual([T2_OF('400,00', 'επιταγή')]);
    expect(record().voiceCommand.quote).toMatchObject({ amountCents: 40000, type: 'cheque' });
    expect(PROBE.looks.map((l) => [l.amountCents, l.type])).toEqual([[35000, 'cash'], [40000, 'cash'], [40000, 'cheque']]);
  });
  it('a typed «όχι» → T11; then a correction with the same pieces still makes a new look', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    expect(sent(await c.say('όχι'))).toEqual([T11]);
    expect(sent(await c.say('350'))).toEqual([T2_OF('350,00', 'μετρητά')]);
    expect(PROBE.looks).toHaveLength(2);
  });
  it('a confirmation shown again (an unclear yes) keeps its quote: no new look', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    const seal = record().voiceCommand.quote.seal;
    expect(sent(await c.say('ναι 350'))).toEqual([T2_OF('350,00', 'μετρητά')]);
    expect([PROBE.looks.length, record().voiceCommand.quote.seal]).toEqual([1, seal]);
  });
});

// ── 7. a restart between any two messages ───────────────────────────────────

describe('must-hold 7: a restart between any two messages', () => {
  beforeEach(() => {
    PROBE.on = true;
  });
  const STEPS = [
    ['say', 'ενοίκιο 350 Δεκέμβριος'],
    ['say', 'Θήτα'],
    ['voice', 'ΜΕΤΡΗΤΑ'],
    ['tap', 'Όχι'],
    ['say', '400'],
    ['tap', 'Ναι']
  ];
  const stateOf = () => {
    const vc = record().voiceCommand;
    return { status: record().status, asked: vc.asked, mode: vc.mode, method: vc.method, spoken: vc.spoken, amount: vc.amount, quote: vc.quote && { amountCents: vc.quote.amountCents, seal: vc.quote.seal } };
  };
  async function scenario(cut) {
    VS._clearAll();
    Object.assign(store, { rows: [], seq: 0 });
    resetTelegram();
    Object.assign(PROBE, { looks: [] });
    seals = 0;
    const c = chat();
    const out = [];
    for (let i = 0; i < STEPS.length; i++) {
      if (i === cut) {
        const before = stateOf();
        restart();
        // the dialogue rebuilt from the record is the one that was in memory
        const rebuilt = VS.sessionFromRecord(record());
        expect({ mode: rebuilt.mode, method: rebuilt.slots.method, asked: rebuilt.asked, spoken: rebuilt.spoken, quote: rebuilt.quote && { amountCents: rebuilt.quote.amountCents, seal: rebuilt.quote.seal } }).toEqual({
          mode: before.mode,
          method: before.method,
          asked: before.asked,
          spoken: before.spoken,
          quote: before.quote
        });
      }
      const [kind, arg] = STEPS[i];
      const calls = kind === 'say' ? await c.say(arg) : kind === 'voice' ? await sayVoice(c, arg) : await tapLabel(c, arg);
      out.push([arg, sent(calls), stateOf()]);
    }
    return out;
  }
  it('the run without a restart', async () => {
    const run = await scenario(-1);
    expect(run.map(([a, s]) => [a, s])).toEqual([
      ['ενοίκιο 350 Δεκέμβριος', [D2]],
      ['Θήτα', [T1]],
      ['ΜΕΤΡΗΤΑ', [T2_OF('350,00', 'μετρητά', { last: LAST_SPOKEN })]],
      ['Όχι', [T11]],
      ['400', [T2_OF('400,00', 'μετρητά', { last: LAST_SPOKEN })]],
      ['Ναι', [D5]]
    ]);
    // before the confirmation the record holds no quote
    expect(run.slice(0, 2).map(([, , st]) => [st.asked, st.mode, st.quote])).toEqual([
      ['person', 'execute', undefined],
      ['method', 'execute', undefined]
    ]);
  });
  for (let cut = 1; cut < STEPS.length; cut++) {
    it(`a restart before «${STEPS[cut][1]}»: the same answers and the same record`, async () => {
      const plain = await scenario(-1);
      const cutRun = await scenario(cut);
      expect(cutRun).toEqual(plain);
    });
  }
  it('the tenants of a tie are kept: «2» after a restart picks', async () => {
    tenants.push({ _id: 'p9', name: 'ΚΑΠΠΑ ΜΑΡΙΑ', realmId: REALM.realmId }, { _id: 'p10', name: 'ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ', realmId: REALM.realmId });
    const c = chat();
    expect(sent(await c.say('ενοίκιο Κάππα 350 Δεκέμβριος μετρητά'))).toEqual([`${D2}\n1. ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ\n2. ΚΑΠΠΑ ΜΑΡΙΑ`]);
    expect(record().voiceCommand.candidates).toEqual([{ id: 'p10', name: 'ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ' }, { id: 'p9', name: 'ΚΑΠΠΑ ΜΑΡΙΑ' }]);
    restart();
    expect(sent(await c.say('2'))).toEqual([T2_OF('350,00', 'μετρητά', { label: 'ΚΑΠΠΑ ΜΑΡΙΑ · Δ5' })]);
  });
  it('a record before the confirmation is abandoned by the sweep at its limit, its buttons removed', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος');
    const t1 = lastButtons();
    expect(record().voiceCommand.quote).toBeUndefined();
    restart();
    jest.setSystemTime(T0 + 12 * MIN);
    await runInboxPollOnce(c.deps);
    expect(rows().map((r) => r.status)).toEqual(['awaiting_confirmation']);
    jest.setSystemTime(T0 + 13 * MIN);
    const before = tg.calls.length;
    await runInboxPollOnce(c.deps);
    expect(said(tg.calls.slice(before))).toEqual([['editMessageReplyMarkup', t1.id]]);
    expect(rows().map((r) => [r.status, r.voiceCommand.outcome])).toEqual([['abandoned', 'abandoned']]);
  });
  it('a spoken yes does not set the flag; a typed piece does not either', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    expect(sent(await sayVoice(c, 'ΟΧΙ', 'no'))).toEqual([T11]);
    expect(sent(await c.say('400'))).toEqual([T2_OF('400,00', 'μετρητά')]);
    expect(record().voiceCommand.spoken).toBeUndefined();
  });
});

// ── 8. other intents, and the mode following the intent ─────────────────────

describe('must-hold 8: another intent in an EXECUTE organisation is today\'s rehearsal', () => {
  beforeEach(() => {
    PROBE.on = true;
  });
  const COMMON = (amount) => CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', amount, DEC).replace('καταβολή ενοικίου', 'πληρωμή κοινοχρήστων');
  it('a method word in it is taken out (it stays a command) and not used; «Όχι» → three buttons', async () => {
    const c = chat();
    expect(sent(await c.say('Θήτα κοινόχρηστα μετρητά 40 Δεκέμβριος'))).toEqual([COMMON('40,00')]);
    expect(lastButtons().rows).toEqual(CONFIRM_KEYS);
    // (X5) the organisation answers true: its records keep the spoken flag, whatever the intent
    expect(Object.keys(record().voiceCommand)).toEqual([...REHEARSAL_KEYS, 'executeOrg', 'spoken']);
    expect(sent(await tapLabel(c, 'Όχι'))).toEqual([D6]);
    expect(lastButtons().rows).toEqual(FIX3);
    expect(PROBE.looks).toEqual([]);
  });
  it('rent → another intent: the mode and the quote leave the record; a restart; a rehearsal\'s yes', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    const first = lastButtons();
    expect(record().voiceCommand).toMatchObject({ mode: 'execute', method: 'cash' });
    expect(sent(await c.say('κοινόχρηστα 350'))).toEqual([COMMON('350,00')]);
    expect(lastButtons().nonce).not.toBe(first.nonce);
    expect(Object.keys(record().voiceCommand)).toEqual([...REHEARSAL_KEYS, 'executeOrg', 'spoken']);
    restart();
    expect(sent(await c.say('ναι'))).toEqual([D5]);
    expect(record().status).toBe('validated');
    expect(record().voiceCommand.mode).toBeUndefined();
  });
  it('another intent → rent: the dialogue becomes EXECUTE, T1, a restart, the button, T2', async () => {
    const c = chat();
    expect(sent(await c.say('κοινόχρηστα Θήτα 40 Δεκέμβριος'))).toEqual([COMMON('40,00')]);
    expect(sent(await c.say('ενοίκιο 40'))).toEqual([T1]);
    expect(record().voiceCommand).toMatchObject({ mode: 'execute', asked: 'method', intent: 'rentPayment' });
    restart();
    expect(sent(await tapLabel(c, 'Μετρητά'))).toEqual([
      T2_OF('40,00', 'μετρητά')
    ]);
  });
  it('a rehearsal record stays byte for byte as today (its field list)', async () => {
    PROBE.on = false;
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος');
    expect(Object.keys(record().voiceCommand)).toEqual(REHEARSAL_KEYS);
    await tapLabel(c, 'Όχι');
    expect(Object.keys(record().voiceCommand)).toEqual(REHEARSAL_KEYS);
    // and an EXECUTE record adds exactly the fields of the mode (EXEC-1b-B1b: `buttonsDelivered`)
    PROBE.on = true;
    await c.say('ενοίκιο Θήτα 360 Δεκέμβριος μετρητά');
    expect(Object.keys(record().voiceCommand)).toEqual([
      ...REHEARSAL_KEYS, 'executeOrg', 'spoken', 'mode', 'method', 'candidates', 'buttonsDelivered', 'quote'
    ]);
  });
});

// ── 1. the corpus through an EXECUTE-mode organisation ──────────────────────

const CORPUS = fs.readFileSync(path.join(HERE, 'voiceDialogueCorpus.test.js'), 'utf8');
const literalOf = (start, end) => {
  const at = CORPUS.indexOf(start);
  return new Function(`return ${CORPUS.slice(at + start.length - 1, CORPUS.indexOf(end, at) + 2)}`)();
};
const CORPUS_ROWS = literalOf('const ROWS = [', '\n];');
const CORPUS_SETS = literalOf('const SETS = {', '\n};');
const CORPUS_NOW = new Date('2026-12-22T10:00:00.000Z');

/** The corpus's own run (voiceDialogueCorpus.test.js), the organisation in EXECUTE mode. */
async function runExecute(row, { answerT1 = true, append = '' } = {}) {
  const people = CORPUS_SETS[row.people].map((name, i) => ({ id: `${row.people}-${i + 1}`, name }));
  const lanes = [];
  const samples = [];
  const updates = [];
  const voice = [...(row.voice || [])];
  const said = [];
  let offset = 0;
  let id = 100;
  // (WHOPAID) the month «ποιοι πλήρωσαν;» asked about, and the one the last answer was for
  let asking = null;
  let answered = null;
  const heard = (mode, s) => {
    // (EARS-A2) a row's truncation margin, when it gives one, as the corpus's own recogniser does
    const [transcript, value, accept = true, truncMargin] = Array.isArray(s) ? s : [s, null];
    return { ok: true, mode, transcript, value, p: accept ? 0.97 : 0.4, lr: accept ? -10 : -300, accept, reason: accept ? 'rank' : 'low_lr', nFrames: 120, ms: 300, ...(truncMargin !== undefined ? { truncMargin } : {}) };
  };
  const voiceDeps = {
    now: () => CORPUS_NOW,
    newId: () => `s-${id}`,
    downloadFileById: async () => Buffer.from('ogg'),
    recognize: async (_a, mode) => heard(mode, voice.shift()),
    peopleForRealm: async () => people,
    sendReply: async (_t, _c, text) => {
      lanes.push(asking ? 'whopaid' : 'dialogue');
      if (asking) [answered, asking] = [asking, null];
      said.push(text);
      return id + 0.5;
    },
    saveSample: async (s, terminal) => {
      samples.push({ outcome: s.outcome, terminal, ids: [...s.messageIds], s });
    },
    sampleExists: async (_r, mid) => samples.some((x) => x.terminal === mid || x.ids.includes(mid)),
    executeMode: async () => true,
    previewPayment: async (_r, input) => ({ quote: quoteOf(input) }),
    rentsOfMonth: async (_r, year, month) => {
      asking = [month, year];
      return [];
    }
  };
  const deps = {
    now: () => CORPUS_NOW,
    findTelegramRealms: async () => [{ realmId: 'org-c', realmName: 'ΔΟΚΙΜΗ', botToken: 'tok', adminChatId: '777' }],
    getOffset: async () => offset,
    setOffset: async (_r, u) => {
      offset = u;
    },
    getUpdates: async (_t, from) => updates.filter((u) => u.update_id >= from),
    sendReply: async () => {
      lanes.push('bills');
      return 2;
    },
    hasInboxItem: async () => false,
    handleVoiceCommand: (realm, msg) => realHandler.handleVoiceCommand(realm, msg, voiceDeps)
  };
  const send = async (m) => {
    id++;
    updates.push({
      update_id: id,
      message: {
        message_id: id,
        date: Math.floor(CORPUS_NOW.getTime() / 1000),
        chat: { id: 777 },
        ...(m?.from === null ? {} : { from: { id: m?.from ?? 1 } }),
        ...(m === null ? { voice: { file_id: `v${id}` } } : { text: typeof m === 'object' ? m.text : m })
      }
    });
    const r = await scanTelegramInbox(deps);
    expect(r.errors).toBe(0);
  };
  for (let i = 0; i < row.msgs.length; i++) {
    const m = row.msgs[i];
    await send(append && typeof m === 'string' ? m + append : m);
    const s = VS.activeSession('org-c', CORPUS_NOW.getTime());
    // the method asked in the middle of a row: answered by its button's word, typed
    if (answerT1 && i < row.msgs.length - 1 && s?.asked === 'method') {
      await send('μεταφορά');
    }
  }
  const stored = samples.map((x) => x.outcome);
  if (lanes[lanes.length - 1] === 'bills') return { got: ['text'] };
  const s = VS.activeSession('org-c', CORPUS_NOW.getTime());
  const slots = s ? s.slots : samples.length ? samples[samples.length - 1].s.slots : {};
  const kind = s ? (s.asked === 'whatToFix' ? 'fix' : s.asked) : samples[samples.length - 1]?.outcome;
  const state = [kind, slots.person ? slots.person.name : null, slots.amount ? slots.amount.value : null, slots.month ?? null, slots.year ?? null, s ? stored : stored.slice(0, -1)];
  return {
    // (WHOPAID) the question answered: its month and year, and the open dialogue as it stays
    got: lanes[lanes.length - 1] === 'whopaid' ? ['whoPaid', ...answered, ...(s ? state : [])] : state,
    intent: slots.intent,
    method: slots.method,
    last: said.at(-1)
  };
}
const holdsMethodWord = (row) =>
  [...row.msgs, ...(row.voice || []).map((v) => (Array.isArray(v) ? v[0] : v))].some(
    (m) => m && GM.words(typeof m === 'object' ? m.text || '' : m).some((w) => GM.methodOfWord(w))
  );
let GM;
beforeAll(async () => {
  GM = await import('../utils/greekmatch.js');
});

describe('must-hold 1: the 502 corpus rows through an EXECUTE-mode organisation', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: CORPUS_NOW, doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance'] });
  });
  it('holds the rows', () => {
    expect(CORPUS_ROWS.length).toBeGreaterThan(400);
  });
  it.each(CORPUS_ROWS.map((r) => [r.id, r]))('%s: the same tenant, amount, month and year', async (_id, row) => {
    if (holdsMethodWord(row)) return; // a row WITH a method word is read differently by design
    const { got, intent, method, last } = await runExecute(row);
    const want = [...row.want];
    // a rent command whose other pieces are all there asks how it was paid (when not told)
    if (want[0] === 'confirm' && intent === 'rentPayment' && !method) {
      want[0] = 'method';
      expect(last).toBe(T1);
    }
    expect(got).toEqual(want);
  });
  it('the rows read with a method word are few and named', () => {
    expect(CORPUS_ROWS.filter(holdsMethodWord).map((r) => r.id)).toEqual([]);
  });
});

describe('must-hold 2: forty everyday sentences with a method word stay no command', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: CORPUS_NOW, doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance'] });
  });
  const SENTENCES = CORPUS_ROWS.filter((r) => r.want.length === 1 && r.want[0] === 'text' && r.msgs.length === 1 && typeof r.msgs[0] === 'string').slice(0, 40);
  it('there are forty', () => {
    expect(SENTENCES).toHaveLength(40);
  });
  it.each(SENTENCES.map((r, i) => [r, ['μετρητά', 'επιταγή', 'μεταφορά', 'κατάθεση'][i % 4]]).map(([r, w]) => [`${r.id} + «${w}»`, r, w]))('%s', async (_name, row, word) => {
    expect((await runExecute(row, { append: ` ${word}` })).got).toEqual(['text']);
  });
});

// ── FIX-1 (the review of 91d9cfbc) ──────────────────────────────────────────

const HINT_EXECUTE = 'Δεν το κατάλαβα. Γράψτε ή πείτε το σωστό όνομα, ποσό, μήνα ή μέθοδο πληρωμής.';
const HINT = 'Δεν το κατάλαβα. Γράψτε ή πείτε το σωστό όνομα, ποσό ή μήνα.';
const refusalsOf = (calls) => calls.filter((x) => x.method === 'answerCallbackQuery').map((x) => x.body.text ?? null);

/** A new chat in the same test: the dialogues, the records and the fake Telegram emptied. */
function freshChat() {
  VS._clearAll();
  Object.assign(store, { rows: [], seq: 0, failWrites: 0 });
  resetTelegram();
}

describe('Y1: the organisation\'s answer is fixed for the life of a dialogue', () => {
  beforeEach(() => {
    PROBE.on = true;
  });
  const OFF = {
    false: () => {
      PROBE.execute = async () => false;
    },
    throw: () => {
      PROBE.execute = async () => {
        throw new Error('the switch could not be read');
      };
    },
    absent: () => {
      PROBE.on = false;
    }
  };
  const ON = () => {
    PROBE.on = true;
    PROBE.execute = async () => true;
  };
  /** A message whose turn may fail (a write refused once): Telegram delivers it again. */
  async function sayRetried(c, text) {
    c.text(text);
    let calls = [];
    for (let i = 0; i < 3; i++) {
      const t = await c.tick();
      calls = calls.concat(t.calls);
      if (!t.r.errors) break;
    }
    return calls;
  }
  const live = () => rows().filter((r) => r.status === 'awaiting_confirmation');
  for (const [how, off] of Object.entries(OFF)) {
    for (const withRestart of [false, true]) {
      for (const failOnce of [false, true]) {
        it(`T2, then the answer ${how}${withRestart ? ', a restart' : ''}${failOnce ? ', the abandonment write failing once' : ''}: «ναι» → over, nothing validated, the yes answered as a yes with no dialogue`, async () => {
          const c = chat();
          await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
          const t2 = lastButtons();
          if (withRestart) restart();
          off();
          if (failOnce) store.failWrites = 1;
          const calls = await sayRetried(c, 'ναι');
          const texts = sent(calls);
          expect(texts).toHaveLength(1);
          expect(texts[0]).toMatch(BILLS_LANE);
          expect(said(calls).filter(([m]) => m === 'editMessageReplyMarkup')).toEqual([['editMessageReplyMarkup', t2.id]]);
          expect(rows().map((r) => [r.status, r.voiceCommand.outcome])).toEqual([['abandoned', 'abandoned']]);
          expect(VS.activeSession(REALM.realmId, Date.now())).toBeNull();
          // the switch back: the old buttons stay dead
          ON();
          expect(refusalsOf(await c.tap(`vc:${t2.nonce}:y`, { messageId: t2.id }))).toEqual([REFUSED]);
          expect(rows().filter((r) => r.status === 'validated')).toEqual([]);
        });
      }
    }
  }
  for (const [stage, setup, label, key] of [
    ['T1', (c) => c.say('ενοίκιο Θήτα 350 Δεκέμβριος'), 'Μετρητά', 'c'],
    ['T2', (c) => c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά'), 'Ναι', 'y'],
    ['T11', async (c) => {
      await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
      await tapLabel(c, 'Όχι');
    }, 'Μέθοδος', 'h']
  ]) {
    for (const withRestart of [false, true]) {
      it(`a press on ${stage}'s «${label}» after the answer changed, then changed back, then again: refused both times${withRestart ? ' (a restart)' : ''}`, async () => {
        const c = chat();
        await setup(c);
        const b = lastButtons();
        if (withRestart) restart();
        OFF.false();
        expect(refusalsOf(await c.tap(`vc:${b.nonce}:${key}`, { messageId: b.id }))).toEqual([REFUSED]);
        expect(record().status).toBe('abandoned');
        expect(live()).toEqual([]);
        if (withRestart) restart();
        ON();
        expect(refusalsOf(await c.tap(`vc:${b.nonce}:${key}`, { messageId: b.id }))).toEqual([REFUSED]);
        expect(rows().map((r) => r.status)).toEqual(['abandoned']);
        expect(sent(tg.calls).filter((t) => !t.startsWith('Επιβεβαιώστε') && t !== T1 && t !== T11)).toEqual([]);
      });
    }
  }
  it('off → on → «ναι»: nothing validated, no record with an EXECUTE mode and no method', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    OFF.false();
    expect(sent(await c.say('ναι'))[0]).toMatch(BILLS_LANE);
    ON();
    expect(sent(await c.say('ναι'))[0]).toMatch(BILLS_LANE);
    expect(rows().map((r) => r.status)).toEqual(['abandoned']);
    expect(rows().filter((r) => r.status === 'validated' || (r.status === 'awaiting_confirmation' && r.voiceCommand.mode))).toEqual([]);
  });
  it('a rehearsal dialogue whose organisation turns EXECUTE: over, never promoted', async () => {
    PROBE.on = false;
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος');
    ON();
    expect(sent(await c.say('ναι'))[0]).toMatch(BILLS_LANE);
    expect(rows().map((r) => [r.status, r.voiceCommand.mode])).toEqual([['abandoned', undefined]]);
    expect(PROBE.looks).toEqual([]);
    // a command now starts a dialogue in the organisation's mode of now
    expect(sent(await c.say('ενοίκιο Θήτα 360 Δεκέμβριος'))).toEqual([T1]);
  });
  it('a record that is no longer pending: nothing sent, nothing written, the dialogue gone', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    await tapLabel(c, 'Όχι');
    record().status = 'executing';
    const before = structuredClone(record());
    OFF.false();
    const calls = await c.say('400');
    expect(said(calls).filter(([m]) => m === 'sendMessage')).toEqual([]);
    expect(record()).toEqual(before);
    expect(VS.activeSession(REALM.realmId, Date.now())).toBeNull();
  });
  it('at expiry the dialogue is abandoned as always', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    restart();
    OFF.false();
    jest.setSystemTime(T0 + 13 * MIN);
    await runInboxPollOnce(c.deps);
    expect(record().status).toBe('abandoned');
  });

  it('THE INVARIANT: 300 random sequences in which the answer flips at random points', async () => {
    let seed = 20261224;
    const rnd = (n) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n); // the high bits: an LCG's low bits cycle
    };
    const SAY = ['ενοίκιο Θήτα 350 Δεκέμβριος μετρητά', 'ενοίκιο Θήτα 360 Δεκέμβριος', 'ναι', 'όχι', '400', 'μετρητά', 'όχι, επιταγή', 'ενοίκιο Κάππα 300 Δεκέμβριος'];
    let validated = 0;
    let flips = 0;
    const statuses = {};
    for (let n = 0; n < 300; n++) {
      freshChat();
      jest.setSystemTime(T0);
      let answer = rnd(2) === 0;
      ON();
      PROBE.execute = async () => answer;
      const c = chat();
      const seen = new Map(); // dialogue id → the answers its acts met
      const liveIds = () => {
        const ids = new Set(rows().filter((r) => r.status === 'awaiting_confirmation').map((r) => r.voiceCommand.dialogueId));
        const s = VS.activeSession(REALM.realmId, Date.now());
        if (s) ids.add(s.id);
        return ids;
      };
      const note = (ids) => {
        for (const id of ids) seen.set(id, new Set([...(seen.get(id) || []), answer]));
      };
      for (let step = 0; step < 8; step++) {
        const act = rnd(10);
        if (act === 0) {
          answer = !answer;
          flips++;
          continue;
        }
        if (act === 1) {
          restart();
          continue;
        }
        const before = liveIds();
        note(before);
        const from = tg.calls.length;
        if (act === 2) {
          jest.setSystemTime(Date.now() + 13 * MIN);
          await runInboxPollOnce(c.deps);
        } else if (act === 3 && tg.calls.some((x) => x.method === 'sendMessage' && x.body.reply_markup && x.messageId)) {
          const b = lastButtons();
          const [, key] = b.rows.flat()[rnd(b.rows.flat().length)];
          c.press(`vc:${b.nonce}:${key}`, { messageId: b.id });
          await c.tick();
        } else {
          c.text(SAY[rnd(SAY.length)]);
          await c.tick();
        }
        note(liveIds());
        // no reply on behalf of a dialogue that is over: a new keyboard belongs to a live record
        for (const x of tg.calls.slice(from)) {
          if (x.method !== 'sendMessage' || !x.body.reply_markup || !x.messageId) continue;
          const nonce = DATA.exec(x.body.reply_markup.inline_keyboard[0][0].callback_data)[1];
          const owner = rows().find((r) => r.voiceCommand.nonce === nonce);
          if (owner) expect([n, step, owner.status]).not.toEqual([n, step, 'abandoned']);
        }
      }
      for (const r of rows()) statuses[r.status] = (statuses[r.status] || 0) + 1;
      for (const r of rows().filter((x) => x.status === 'validated')) {
        validated++;
        expect([n, r.voiceCommand.dialogueId, [...(seen.get(r.voiceCommand.dialogueId) || [])].length]).toEqual([n, r.voiceCommand.dialogueId, 1]);
      }
    }
    // the sequences did flip and did validate
    console.log('Y1 invariant', JSON.stringify({ flips, validated, statuses }));
    expect(flips).toBeGreaterThan(100);
    expect(validated).toBeGreaterThan(10);
  }, 120_000);
});

describe('Y2: one function says what a method word is', () => {
  const people = () => tenants.map((t) => ({ id: t._id, name: t.name }));
  const reading = (text, methods) => VS.extractSlots({ text, source: 'text' }, people(), T0, methods ? { methods: true } : {});
  const pieces = (r) => ({ command: VS.isCommand(r), intent: r.intent, person: r.person?.id, amount: r.amount?.value, month: r.month, year: r.year });
  const WORDS = [
    ['μετρητά', 'cash', 'metrhta'],
    ['μετρητοίς', 'cash', 'metrhtois'],
    ['τράπεζα', 'transfer', 'trapeza'],
    ['κατάθεση', 'transfer', 'katathesh'],
    ['μεταφορά', 'transfer', 'metafora'],
    ['έμβασμα', 'transfer', 'emvasma'],
    ['επιταγή', 'cheque', 'epitagh']
  ];
  const SEPARATORS = [',', '-', '–', '—', '/', '(', ')', '[', ']', '«', '»', '"', "'"];
  const MARKS = ['', '.', ';', '?', '!'];
  const BASE = ['ενοίκιο', 'Θήτα', '350', 'Δεκέμβριος'];
  const at = (i, piece) => {
    const ws = [...BASE];
    ws.splice(i, 0, piece);
    return ws.join(' ');
  };
  let checked = 0;
  for (const [word, method, latin] of WORDS) {
    for (const form of [word, latin]) {
      it(`«${form}» with every separator before, after and both, each sentence mark, 3 places`, () => {
        // the text with the word's piece replaced by its sentence marks, and the method: then the
        // reading is that of this text (checked on readings for one separator of each side)
        const same = (x) => x.replace(/\s+/g, ' ').trim();
        const wrong = [];
        for (const sep of SEPARATORS) {
          for (const [pre, post] of [[sep, ''], ['', sep], [sep, sep]]) {
            for (const mark of MARKS) {
              for (const i of [0, 2, 4]) {
                const text = at(i, `${pre}${form}${post}${mark}`);
                const taken = VS.takeMethods(text);
                if (same(taken.text) !== same(at(i, mark)) || [...taken.found].join() !== method) wrong.push(text);
                if (sep === '«') {
                  const r = reading(text, true);
                  if (JSON.stringify([pieces(r), r.method]) !== JSON.stringify([pieces(reading(at(i, mark), true)), method])) wrong.push(`reading: ${text}`);
                }
                checked++;
              }
            }
          }
        }
        expect(wrong).toEqual([]);
      });
      it(`«${form}» glued inside one piece: read exactly as the released code reads it`, () => {
        const glued = [`Θήτα—${form}`, `350€—${form}`, `${form}€`, `${form}@`, `350${form}`, `€${form}`, `;${form}`];
        for (const piece of glued) {
          for (const i of [0, 2, 4]) {
            const text = piece.startsWith('Θήτα') ? BASE.join(' ').replace('Θήτα', piece) : at(i, piece);
            const r = reading(text, true);
            expect([text, r.method, r.methodTie]).toEqual([text, undefined, undefined]);
            expect([text, pieces(r)]).toEqual([text, pieces(reading(text, false))]);
          }
        }
      });
    }
  }
  it('the matrix: 7 words × 2 forms × 13 separators × 3 sides × 5 marks × 3 places', () => {
    expect(checked).toBe(8190);
  });
  it('composed and decomposed accents alike; the reviewer\'s shapes', () => {
    expect(reading('ενοίκιο Θήτα 350 Δεκέμβριος μετρητα\u0301', true).method).toBe('cash');
    for (const text of ['ενοίκιο Θήτα 350€—μετρητά Δεκέμβριος', 'ενοίκιο Φιλη\u0301—μετρητά 350 Δεκέμβριος']) {
      expect([text, reading(text, true).method, pieces(reading(text, true))]).toEqual([text, undefined, pieces(reading(text, false))]);
    }
    expect(pieces(reading('ενοίκιο Θήτα 350 μετρητά; Δεκέμβριος', true)).command).toBe(false);
    expect(pieces(reading('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά;', true)).command).toBe(false);
  });
  it('the same answers from T1: «μετρητά€» and «μετρητά@» asked again, «μετρητά.» and «(μετρητά)» cash', async () => {
    PROBE.on = true;
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος');
    expect(sent(await c.say('μετρητά€'))).toEqual([T1]);
    expect(sent(await c.say('μετρητά@'))).toEqual([T1]);
    expect(sent(await c.say('μετρητά.'))).toEqual([T2_OF('350,00', 'μετρητά')]);
    freshChat();
    const d = chat();
    await d.say('ενοίκιο Θήτα 360 Δεκέμβριος');
    expect(sent(await d.say('(μετρητά)'))).toEqual([T2_OF('360,00', 'μετρητά')]);
  });
  it('the early check reads the text without the method words: «απόδοση μετρητά ιδιοκτήτη» is a command', async () => {
    PROBE.on = true;
    const c = chat();
    expect(sent(await c.say('απόδοση μετρητά ιδιοκτήτη'))).toEqual([D2]);
  });
});

describe('Y3 and Y4', () => {
  beforeEach(() => {
    PROBE.on = true;
  });
  it('Y3: «όχι, επιταγή» → a correction: cheque, a new look', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    expect(sent(await c.say('όχι, επιταγή'))).toEqual([T2_OF('350,00', 'επιταγή')]);
    expect(PROBE.looks.map((l) => l.type)).toEqual(['cash', 'cheque']);
  });
  it('Y3: a spoken «όχι επιταγή» → cheque, the spoken footer', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    expect(sent(await sayVoice(c, 'ΟΧΙ ΕΠΙΤΑΓΗ', 'no'))).toEqual([T2_OF('350,00', 'επιταγή', { last: LAST_SPOKEN })]);
  });
  it('Y3: «όχι 400 επιταγή» → 400 by cheque; «όχι 400 μετρητά επιταγή» → T1, the 400 kept', async () => {
    let c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    expect(sent(await c.say('όχι 400 επιταγή'))).toEqual([T2_OF('400,00', 'επιταγή')]);
    freshChat();
    c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    expect(sent(await c.say('όχι 400 μετρητά επιταγή'))).toEqual([T1]);
    expect(VS.activeSession(REALM.realmId, Date.now()).slots).toMatchObject({ amount: { value: 400 } });
  });
  it('Y3: a plain «όχι» stays T11; and the released code answers «όχι 400» with T11 too', async () => {
    let c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    expect(sent(await c.say('όχι'))).toEqual([T11]);
    PROBE.on = false;
    freshChat();
    c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος');
    expect(sent(await c.say('όχι 400'))).toEqual([D6]);
  });
  it('Y4: a voice note from which no piece was taken (two methods) does not set the flag', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    await tapLabel(c, 'Όχι');
    expect(sent(await sayVoice(c, 'ΜΕΤΑΦΟΡΑ ΕΠΙΤΑΓΗ'))).toEqual([T1]);
    expect(sent(await c.say('μετρητά'))).toEqual([T2_OF('350,00', 'μετρητά')]);
    expect(record().voiceCommand.spoken).toBeUndefined();
  });
  it('Y4: a refused spoken amount does not set it either', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    await tapLabel(c, 'Όχι');
    await tapLabel(c, 'Ποσό');
    tg.recognize = (mode) => ({ ok: true, mode, transcript: 'ΤΡΙΑΚΟΣΙΑ', value: null, p: 0.4, lr: -300, accept: false, reason: 'low_lr', nFrames: 120, ms: 300 });
    c.voice();
    await c.tick();
    expect(sent(await c.say('350'))).toEqual([T2_OF('350,00', 'μετρητά')]);
  });
});

describe('X3, X4, X5, X6', () => {
  beforeEach(() => {
    PROBE.on = true;
  });
  it('X3: after a tie, «2 μετρητά» → tenant number 2, cash', async () => {
    tenants.push({ _id: 'p9', name: 'ΚΑΠΠΑ ΜΑΡΙΑ', realmId: REALM.realmId }, { _id: 'p10', name: 'ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ', realmId: REALM.realmId });
    const c = chat();
    expect(sent(await c.say('ενοίκιο Κάππα 350 Δεκέμβριος'))).toEqual([`${D2}\n1. ΚΑΠΠΑ ΓΕΩΡΓΙΟΣ\n2. ΚΑΠΠΑ ΜΑΡΙΑ`]);
    expect(sent(await c.say('2 μετρητά'))).toEqual([T2_OF('350,00', 'μετρητά', { label: 'ΚΑΠΠΑ ΜΑΡΙΑ · Δ5' })]);
  });
  it('X4: «Όχι» → «Ποσό» → «400 επιταγή» → a cheque of 400', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    await tapLabel(c, 'Όχι');
    await tapLabel(c, 'Ποσό');
    expect(sent(await c.say('400 επιταγή'))).toEqual([T2_OF('400,00', 'επιταγή')]);
    expect(record().voiceCommand.quote).toMatchObject({ amountCents: 40000, type: 'cheque' });
  });
  it('X4: «400 μετρητά επιταγή» at T2 → T1, the amount kept, the old confirmation dead at once', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    const t2 = lastButtons();
    const calls = await c.say('400 μετρητά επιταγή');
    expect(said(calls)).toEqual([['editMessageReplyMarkup', t2.id], ['sendMessage', T1]]);
    expect(record().voiceCommand).toMatchObject({ amount: 400, asked: 'method' });
    expect(record().voiceCommand.method).toBeUndefined();
    expect(record().voiceCommand.quote).toBeUndefined();
    expect(refusalsOf(await c.tap(`vc:${t2.nonce}:y`, { messageId: t2.id }))).toEqual([REFUSED]);
    expect(sent(await c.say('ναι'))).toEqual([T1]);
    expect(rows().filter((r) => r.status === 'validated')).toEqual([]);
  });
  it('X4: «μεταφορά επιταγή» alone at T2 → T1', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    expect(sent(await c.say('μεταφορά επιταγή'))).toEqual([T1]);
    expect(sent(await tapLabel(c, 'Επιταγή'))).toEqual([T2_OF('350,00', 'επιταγή')]);
  });
  it('X5: the same amount spoken again → the spoken footer', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    await tapLabel(c, 'Όχι');
    await tapLabel(c, 'Ποσό');
    expect(sent(await sayVoice(c, 'ΤΡΙΑΚΟΣΙΑ ΠΕΝΗΝΤΑ', 350))).toEqual([T2_OF('350,00', 'μετρητά', { last: LAST_SPOKEN })]);
    expect(record().voiceCommand.spoken).toBe(true);
  });
  for (const withRestart of [false, true]) {
    it(`X5: rent → another intent → ${withRestart ? 'a restart → ' : ''}rent again: the spoken footer`, async () => {
      const c = chat();
      expect(sent(await c.say('ενοίκιο Θήτα Δεκέμβριος μετρητά'))).toEqual([D3]);
      expect(sent(await sayVoice(c, 'ΤΡΙΑΚΟΣΙΑ ΠΕΝΗΝΤΑ', 350))).toEqual([T2_OF('350,00', 'μετρητά', { last: LAST_SPOKEN })]);
      await c.say('κοινόχρηστα 350');
      expect(record().voiceCommand.spoken).toBe(true);
      if (withRestart) restart();
      expect(sent(await c.say('ενοίκιο 350'))).toEqual([T1]);
      expect(sent(await c.say('μετρητά'))).toEqual([T2_OF('350,00', 'μετρητά', { last: LAST_SPOKEN })]);
    });
  }
  it('X5: a rehearsal organisation\'s record stays byte for byte, a voice note too', async () => {
    PROBE.on = false;
    const c = chat();
    await c.say('ενοίκιο Θήτα Δεκέμβριος');
    await sayVoice(c, 'ΤΡΙΑΚΟΣΙΑ ΠΕΝΗΝΤΑ', 350);
    expect(Object.keys(record().voiceCommand)).toEqual(REHEARSAL_KEYS);
  });
  it('X6: after T11, a message that corrects nothing gets the hint that names the method', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    await tapLabel(c, 'Όχι');
    expect(sent(await c.say('άκυρο'))).toEqual([HINT_EXECUTE]);
  });
  it('X6: a rehearsal keeps today\'s hint', async () => {
    PROBE.on = false;
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος');
    await tapLabel(c, 'Όχι');
    expect(sent(await c.say('άκυρο'))).toEqual([HINT]);
  });
  it('a refusal with no sentence of its own → R10', async () => {
    PROBE.answer = () => ({ refused: { code: 'ledger' } });
    const c = chat();
    expect(sent(await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά'))).toEqual([R10]);
    expect(lastButtons().rows).toEqual(FIX4);
  });
});

// ── FIX-3 ───────────────────────────────────────────────────────────────────

describe('Z1: a failed abandonment leaves nothing in memory; Z2: the criterion, pinned', () => {
  const setAnswer = (yes) => {
    PROBE.on = true;
    PROBE.execute = async () => yes;
  };
  /** One message whose first delivery fails on a write; between the two, `between()`. */
  async function failedThenRetried(c, text, between) {
    store.failWrites = 1;
    c.text(text);
    const first = await c.tick();
    expect(first.r.errors).toBeGreaterThan(0);
    between();
    const again = await c.tick();
    expect(again.r.errors).toBe(0);
    return again.calls;
  }
  for (const begin of [true, false]) {
    for (const withRestart of [false, true]) {
      it(`Z1: begun ${begin ? 'EXECUTE' : 'a rehearsal'}, the answer changes, «400», the ending's write fails, the answer changes back${withRestart ? ', a restart' : ''}: the retried «400» gives a live confirmation whose «Ναι» validates`, async () => {
        setAnswer(begin);
        const c = chat();
        await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
        setAnswer(!begin);
        const calls = await failedThenRetried(c, '400', () => {
          setAnswer(begin);
          if (withRestart) restart();
        });
        expect(sent(calls)).toEqual([begin ? T2_OF('400,00', 'μετρητά') : CONFIRM('ΘΗΤΑ ΩΜΕΓΑΣ', '400,00', DEC)]);
        expect(record().status).toBe('awaiting_confirmation');
        expect(sent(await tapLabel(c, 'Ναι'))).toEqual([D5]);
        expect(rows().map((r) => r.status)).toEqual(['validated']);
      });
    }
  }
  it('Z2 (a): the answer changes → «ναι» → the ending\'s write fails → the answer changes back → the retried «ναι»: validated', async () => {
    setAnswer(true);
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    setAnswer(false);
    const calls = await failedThenRetried(c, 'ναι', () => setAnswer(true));
    expect(sent(calls)).toEqual([D5]);
    expect(rows().map((r) => r.status)).toEqual(['validated']);
  });
  it('Z2 (b): the answer changes, nothing is sent, an expiry pass before the time limit, the answer changes back → «Ναι»: validated', async () => {
    setAnswer(true);
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Δεκέμβριος μετρητά');
    setAnswer(false);
    jest.setSystemTime(T0 + MIN);
    await runInboxPollOnce(c.deps);
    expect(record().status).toBe('awaiting_confirmation');
    setAnswer(true);
    expect(sent(await tapLabel(c, 'Ναι'))).toEqual([D5]);
    expect(record().status).toBe('validated');
  });
});
