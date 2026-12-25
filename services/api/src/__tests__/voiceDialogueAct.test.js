/* eslint-env node, jest */
/**
 * EXEC-1b-B1b: THE CONFIRMING ACT. In an organisation whose switch
 * (`thirdParties.telegram.recordRentPayments`) is exactly true, a confirmed rent command records
 * the payment: the act (a press on «Ναι», or a yes that counts as it) is CLAIMED by the execution
 * engine, RUN (RECORD and SETTLE) and TOLD; RESUME and TELL on every pass of the poller.
 *
 * Driven through the REAL scanner → router → dialogue with the scanner's REAL wiring and the REAL
 * engine (botexecution.ts), over a fake InboxItem store that answers like mongo for the filters
 * and updates used, and a fake Telegram that checks the Bot API shapes and keeps the chat as a
 * person reads it. The ledger's three bot functions are a stand-in ledger (one receipt per
 * dialogue, as the real one's conditional write); every other export of a money manager throws.
 * The real ledger and the real database are the sandbox runs' (the order's must-holds through
 * the bot). Names and figures are invented.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { jest } from '@jest/globals';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MONEY_MANAGERS = ['rentmanager', 'billmanager', 'ownermanager', 'buildingmanager', 'inboxmanager', 'accountingmanager'];
const moneyCalls = [];

// ── the fake InboxItem store ────────────────────────────────────────────────
const store = { rows: [], seq: 0, failWhen: [] };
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
      case '$nin':
        return !x.some((e) => same(v, e));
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
function setPath(doc, p, v) {
  const keys = p.split('.');
  let o = doc;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  o[keys.at(-1)] = v;
}
/** A write that matches a fault (`{ when(filter, update), commit, times }`) fails, before or after it lands. */
function fault(q, u) {
  const f = store.failWhen.find((x) => x.times > 0 && x.when(q, u || {}));
  if (!f) return null;
  f.times--;
  return f;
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
  then(ok, ko) {
    return this.lean().then(ok, ko);
  }
}
const InboxItem = {
  create: async (doc) => {
    const f = fault(doc, null);
    if (f && !f.commit) throw new Error('mongo down');
    const row = { _id: String(++store.seq).padStart(24, '0'), ...structuredClone(doc) };
    if (duplicate(row)) throw e11000();
    store.rows.push(row);
    if (f) throw new Error('the answer was lost after the write');
    return structuredClone(row);
  },
  updateOne: async (q, update) => {
    const f = fault(q, update);
    if (f && !f.commit) throw new Error('mongo down');
    const ops = Object.keys(update);
    if (ops.some((op) => !['$set', '$unset', '$inc', '$addToSet'].includes(op))) throw new Error(`fake store: ${ops} not modelled`);
    const at = store.rows.findIndex((r) => matches(r, q));
    if (at < 0) return { matchedCount: 0, modifiedCount: 0 };
    const next = structuredClone(store.rows[at]);
    for (const [k, v] of Object.entries(update.$set || {})) setPath(next, k, structuredClone(v));
    for (const k of Object.keys(update.$unset || {})) setPath(next, k, undefined);
    for (const [k, v] of Object.entries(update.$inc || {})) setPath(next, k, (getPath(next, k) || 0) + v);
    for (const [k, v] of Object.entries(update.$addToSet || {})) {
      const list = getPath(next, k) || [];
      if (!list.includes(v)) setPath(next, k, [...list, v]);
    }
    if (duplicate(next, store.rows[at])) throw e11000();
    store.rows[at] = next;
    if (f) throw new Error('the answer was lost after the write');
    return { matchedCount: 1, modifiedCount: 1 };
  },
  find: (q) => new Query(store.rows.filter((r) => matches(r, q))),
  findOne: (q) => new Query(store.rows.filter((r) => matches(r, q)), true),
  exists: async (q) => (store.rows.some((r) => matches(r, q)) ? { _id: 'x' } : null),
  countDocuments: async (q) => store.rows.filter((r) => matches(r, q)).length
};

// ── the stand-in ledger (rentmanager's three bot functions) ─────────────────
const LABELS = { p6: 'ΘΗΤΑ ΩΜΕΓΑΣ · Δ1', p7: 'ΚΑΠΠΑ ΜΑΡΙΑ · Δ2' };
const ledger = { tenants: {}, faults: { record: [], close: [] }, calls: [] };
const DAY = 24 * 60 * 60 * 1000;
const tenantOf = (id) => (ledger.tenants[id] ??= { owedCents: 35000, version: 1, receipts: [] });
/** The bot payments of a dialogue: at most ONE, whatever fails or repeats. */
const paidBy = (dialogueId) =>
  Object.values(ledger.tenants).flatMap((t) => t.receipts.filter((r) => r.dialogueId === dialogueId && !r.closed));
const allPayments = () => Object.values(ledger.tenants).flatMap((t) => t.receipts.filter((r) => !r.closed));
const sealOf = (q) => `seal:${JSON.stringify({ ...q, seal: undefined })}`;
async function previewBotRentPayment(realmId, input) {
  ledger.calls.push('preview');
  const t = tenantOf(input.tenantId);
  if (ledger.refuse) return { refused: ledger.refuse };
  const now = Date.now();
  const quote = {
    tenantId: input.tenantId,
    label: LABELS[input.tenantId] ?? input.tenantId,
    term: input.term,
    amountCents: input.amountCents,
    type: input.type,
    date: '22/12/2026',
    version: t.version,
    beforeCents: -t.owedCents,
    afterCents: input.amountCents - t.owedCents,
    attribution: [{ category: 'rent', lineKey: 'preTax:0', amountCents: input.amountCents }],
    archived: false,
    terminationDate: null,
    monthly: true,
    recentReceipts: t.receipts
      .filter((r) => !r.closed && r.term === input.term && r.at > now - DAY && r.at <= now)
      .map((r) => ({ amountCents: r.amountCents, at: new Date(r.at).toISOString() }))
  };
  quote.seal = sealOf(quote);
  return { quote };
}
const receiptOf = (r) => ({ ...r, at: new Date(r.at) });
async function recordBotRentPayment(realmId, { dialogueId, quote }) {
  ledger.calls.push('record');
  const f = ledger.faults.record.shift();
  if (f === 'before') throw new Error('mongo down');
  const t = tenantOf(quote.tenantId);
  const own = t.receipts.find((r) => r.dialogueId === dialogueId);
  if (own) return own.closed ? { state: 'refused', code: 'changed', text: 'changed' } : { state: 'already', receipt: receiptOf(own) };
  if (quote.seal !== sealOf(quote)) return { state: 'refused', code: 'quote', text: 'Η επιβεβαίωση δεν είναι έγκυρη. Στείλτε ξανά την εντολή.' };
  if (t.version !== quote.version) {
    return { state: 'refused', code: 'changed', text: 'Δεν καταχωρήθηκε: τα στοιχεία άλλαξαν από την επιβεβαίωση. Στείλτε ξανά την εντολή.' };
  }
  const r = {
    dialogueId,
    named: true,
    term: quote.term,
    amountCents: quote.amountCents,
    type: quote.type,
    date: quote.date,
    at: Date.now(),
    beforeCents: quote.beforeCents,
    afterCents: quote.afterCents,
    attribution: quote.attribution
  };
  t.receipts.push(r);
  t.owedCents -= quote.amountCents;
  t.version++;
  if (f === 'after') throw new Error('the answer was lost after the write');
  return { state: 'recorded', receipt: receiptOf(r) };
}
async function closeBotDialogue(realmId, { dialogueId, quote }) {
  ledger.calls.push('close');
  if (ledger.faults.close.shift() === 'throw') throw new Error('mongo down');
  const t = tenantOf(quote.tenantId);
  const own = t.receipts.find((r) => r.dialogueId === dialogueId);
  if (own) return own.closed ? { state: 'closed' } : { state: 'paid', receipt: receiptOf(own) };
  t.receipts.push({ dialogueId, closed: true, at: Date.now() });
  return { state: 'closed' };
}
// (EXEC-2) the undo: the receipt marked, the payment taken back, at most once
const undoLook = (dialogueId) => {
  const t = Object.values(ledger.tenants).find((x) => x.receipts.some((r) => r.dialogueId === dialogueId && !r.closed));
  const r = t?.receipts.find((x) => x.dialogueId === dialogueId);
  if (!r) return { refused: { state: 'refused', code: 'none' } };
  if (r.undone) return { refused: { state: 'already', receipt: receiptOf(r), afterCents: -t.owedCents } };
  // (R1) a receipt that does not say its payment names the dialogue: never taken back
  if (r.named !== true) return { refused: { state: 'refused', code: 'changed' } };
  if (!(Date.now() - r.at < DAY)) return { refused: { state: 'refused', code: 'expired' } };
  if (ledger.changed.includes(dialogueId)) return { refused: { state: 'refused', code: 'changed' } };
  return { t, r };
};
async function previewBotUndo(realmId, { dialogueId }) {
  ledger.calls.push('previewUndo');
  const { refused, t, r } = undoLook(dialogueId);
  return refused ?? { state: 'ask', receipt: receiptOf(r), afterCents: -(t.owedCents + r.amountCents) };
}
async function undoBotRentPayment(realmId, { dialogueId }) {
  ledger.calls.push('undo');
  const f = ledger.faults.undo.shift();
  if (f === 'before') throw new Error('mongo down');
  const { refused, t, r } = undoLook(dialogueId);
  if (refused) return refused;
  r.undone = true;
  t.owedCents += r.amountCents;
  t.version++;
  if (f === 'after') throw new Error('the answer was lost after the write');
  return { state: 'undone', receipt: receiptOf(r), afterCents: -t.owedCents };
}
const LEDGER_DOORS = { previewBotRentPayment, recordBotRentPayment, closeBotDialogue, previewBotUndo, undoBotRentPayment };

// ── the fake Telegram ───────────────────────────────────────────────────────
const VOICEASR = 'http://voiceasr.test';
const tg = {};
function resetTelegram() {
  Object.assign(tg, {
    updates: [],
    calls: [],
    violations: [],
    // one sequence of numbers per chat, the person's and the bot's messages alike
    seq: 101,
    messages: new Map(), // the bot's messages: id → { text, buttons }
    refuseKeyboard: 0,
    failSend: 0,
    editFails: [], // the descriptions of the next editMessageText refusals
    lateAnswer: false,
    recognize: () => ({ ok: false })
  });
}
const keysOk = (body, required, optional = []) =>
  body && typeof body === 'object' && required.every((k) => body[k] !== undefined) &&
  Object.keys(body).every((k) => required.includes(k) || optional.includes(k));
function check(method, body) {
  switch (method) {
    case 'sendMessage':
      if (!keysOk(body, ['chat_id', 'text', 'disable_web_page_preview'], ['reply_markup'])) return 'sendMessage body';
      return typeof body.text === 'string' && body.text ? null : 'sendMessage text';
    case 'answerCallbackQuery':
      return keysOk(body, ['callback_query_id'], ['text']) ? null : 'answerCallbackQuery body';
    case 'editMessageReplyMarkup':
      if (!keysOk(body, ['chat_id', 'message_id', 'reply_markup'])) return 'editMessageReplyMarkup body';
      return JSON.stringify(body.reply_markup) === '{"inline_keyboard":[]}' ? null : 'the removal is { inline_keyboard: [] }';
    case 'editMessageText':
      // (EXEC-2) the recorded payment's message gains its «Αναίρεση» button with the edit
      return keysOk(body, ['chat_id', 'message_id', 'text'], ['disable_web_page_preview', 'reply_markup']) ? null : 'editMessageText body';
    default:
      return `no such Bot API method here: ${method}`;
  }
}
const refusal = (status, description) =>
  Object.assign(new Error(`Request failed with status code ${status}`), { response: { status, data: { ok: false, description } } });
const NOT_MODIFIED = 'Bad Request: message is not modified: specified new message content and reply markup are exactly the same';
async function post(url, body) {
  if (url.startsWith(`${VOICEASR}/recognize?mode=`)) return { data: tg.recognize(new URL(url).searchParams.get('mode')) };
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
    throw refusal(400, bad);
  }
  if (method === 'sendMessage') {
    if (tg.failSend > 0 || (tg.refuseKeyboard > 0 && body.reply_markup)) {
      if (tg.failSend > 0) tg.failSend--;
      else tg.refuseKeyboard--;
      call.refused = true;
      throw refusal(502, 'Bad Gateway');
    }
    call.messageId = tg.seq++;
    tg.messages.set(call.messageId, { text: body.text, buttons: body.reply_markup?.inline_keyboard ?? null });
    return { data: { ok: true, result: { message_id: call.messageId } } };
  }
  if (method === 'editMessageText') {
    const said = tg.editFails.shift();
    if (said) {
      call.refused = true;
      throw said === 'down' ? Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) : refusal(400, said);
    }
    const msg = tg.messages.get(body.message_id);
    if (!msg) {
      call.refused = true;
      throw refusal(400, 'Bad Request: message to edit not found');
    }
    const buttons = body.reply_markup?.inline_keyboard ?? null;
    if (msg.text === body.text && JSON.stringify(msg.buttons) === JSON.stringify(buttons)) {
      call.refused = true;
      throw refusal(400, NOT_MODIFIED);
    }
    // Telegram drops the keyboard of a message whose text is edited without one
    Object.assign(msg, { text: body.text, buttons });
    return { data: { ok: true, result: { message_id: body.message_id } } };
  }
  if (method === 'editMessageReplyMarkup') {
    const msg = tg.messages.get(body.message_id);
    if (msg) msg.buttons = null;
    return { data: { ok: true, result: true } };
  }
  if (method === 'answerCallbackQuery' && tg.lateAnswer) {
    call.refused = true;
    throw refusal(400, 'Bad Request: query is too old');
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
  if (m[3] === 'getFile') return { data: { ok: true, result: { file_path: 'voice/n.oga', file_size: 10 } } };
  if (m[3] === 'getUpdates') {
    const p = opts.params || {};
    return { data: { ok: true, result: structuredClone(tg.updates.filter((u) => u.update_id >= p.offset)) } };
  }
  tg.violations.push(`GET ${m[3]}`);
  throw new Error('unknown method');
}

// the organisation's Telegram settings as the database holds them (TELL reads its bot NOW)
const realmDoc = { value: null };
// (EXEC-1b-B2b) the bot's switch is the STORED organisation's: the object the wiring's read returns
const setSwitch = (v) => {
  const t = realmDoc.value.thirdParties.telegram;
  if (v === undefined) delete t.recordRentPayments;
  else t.recordRentPayments = v;
};
const switchNow = () => realmDoc.value.thirdParties.telegram.recordRentPayments;
const tenants = [];
let scanTelegramInbox;
let runInboxPollOnce;
let _clearRetries;
let _awaitParseQueue;
let VS;
let realmManager;
let inboxManager;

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
    // the samples list runs for real (H)
    if (m === 'inboxmanager') continue;
    await jest.unstable_mockModule(`../managers/${m}.js`, () => {
      const mod = {};
      for (const n of names) {
        mod[n] =
          m === 'rentmanager' && LEDGER_DOORS[n]
            ? LEDGER_DOORS[n]
            : () => {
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
        // the wiring's switch: awaited through the model; TELL's bot: lean
        Realm: {
          find: () => ({ lean: async () => [] }),
          findOne: () => {
            const lean = async () => structuredClone(realmDoc.value);
            return { lean, then: (ok, ko) => lean().then(ok, ko) };
          }
        },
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
  realmManager = await import('../managers/realmmanager.js');
  inboxManager = await import('../managers/inboxmanager.js');
});

// 22/12/2026 12:00 Athens.
const T0 = Date.parse('2026-12-22T10:00:00.000Z');
const SEC = 1000;
const MIN = 60 * SEC;
const REALM = { realmId: 'org-b', realmName: 'ΔΟΚΙΜΗ', botToken: 'tok', adminChatId: '777' };
const SENDER = 1;
const OTHER = 2;

beforeEach(() => {
  jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'queueMicrotask', 'hrtime', 'performance'] });
  VS._clearAll();
  _clearRetries();
  moneyCalls.length = 0;
  Object.assign(store, { rows: [], seq: 0, failWhen: [] });
  Object.assign(ledger, { tenants: {}, faults: { record: [], close: [], undo: [] }, calls: [], refuse: null, changed: [] });
  resetTelegram();
  realmDoc.value = { _id: 'org-b', thirdParties: { telegram: { selected: true, botToken: 'tok', adminChatId: '777', recordRentPayments: true } } };
  tenants.length = 0;
  tenants.push(
    { _id: 'p6', name: 'ΘΗΤΑ ΩΜΕΓΑΣ', realmId: REALM.realmId },
    { _id: 'p7', name: 'ΚΑΠΠΑ ΜΑΡΙΑ', realmId: REALM.realmId }
  );
});

afterEach(() => {
  jest.useRealTimers();
  expect(tg.violations).toEqual([]);
  // every other money export still throws: none was reached
  expect(moneyCalls).toEqual([]);
});

// ── the texts of this order (character for character) ──────────────────────
const NB = '\u00a0';
const eur = (s) => `${s}${NB}€`;
const T3 = ({ label = 'ΘΗΤΑ ΩΜΕΓΑΣ · Δ1', amount, method = 'μεταφορά', after }) =>
  ['✓ Καταχωρήθηκε στα Ενοίκια', label, `${eur(amount)} · Δεκέμβριος 2026 · ${method} · 22/12/2026`, after].join('\n');
const OWES = (s) => `Χρεωστικό υπόλοιπο μετά την καταβολή: ${eur(s)}`;
const ZERO = `Υπόλοιπο μετά την καταβολή: ${eur('0,00')}`;
const CREDIT = (s) => `Πιστωτικό υπόλοιπο μετά την καταβολή: ${eur(s)}`;
const T7 = ({ label = 'ΘΗΤΑ ΩΜΕΓΑΣ · Δ1', amount, method = 'μεταφορά' }) =>
  ['✓ Η καταβολή αυτή έχει ήδη καταχωρηθεί.', label, `${eur(amount)} · Δεκέμβριος 2026 · ${method} · 22/12/2026`].join('\n');
const T6 = '✗ Δεν καταχωρήθηκε: τα στοιχεία άλλαξαν από την επιβεβαίωση. Στείλτε ξανά την εντολή.';
const T12 = '✗ Δεν καταχωρήθηκε: η εφαρμογή δεν μπόρεσε να αποθηκεύσει την καταβολή. Στείλτε ξανά την εντολή.';
const T9 = (amount, label = 'ΘΗΤΑ ΩΜΕΓΑΣ · Δ1') =>
  `Δεν επιβεβαιώθηκε αν καταχωρήθηκε η καταβολή: ${label}, ${eur(amount)}, Δεκέμβριος 2026. Ελέγξτε τα Ενοίκια του μήνα.`;
const T5 = 'Πατήστε το κουμπί για να καταχωρηθεί.';
const T8 = 'Η εντολή αυτή εκτελείται.';
const T10 = "Δεν στάλθηκαν τα κουμπιά επιβεβαίωσης, γι' αυτό η εντολή δεν θα καταχωρηθεί. Στείλτε την ξανά.";
const T4_LINE = (amount, at) => `Προσοχή: το bot κατέγραψε ήδη ${eur(amount)} για αυτόν τον μήνα στις ${at}.`;
const T4_LAST = 'Θα καταχωρηθεί δεύτερη καταβολή μόλις πατήσετε «Ναι, και δεύτερη».';
const LAST_TYPED = 'Θα καταχωρηθεί στα Ενοίκια. Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά.';
const LAST_SPOKEN = 'Θα καταχωρηθεί στα Ενοίκια μόλις πατήσετε «Ναι». Για διόρθωση πατήστε «Όχι».';
const REFUSED = 'Η εντολή αυτή δεν είναι πια ενεργή.';
const D5 = 'Καταγράφηκε ως δείγμα επικύρωσης. (Δοκιμαστική λειτουργία — καμία καταβολή δεν καταχωρήθηκε στην εφαρμογή.)';
const REHEARSAL_CONFIRM = (amount) =>
  `Επιβεβαιώστε: καταβολή ενοικίου — ΘΗΤΑ ΩΜΕΓΑΣ, ${eur(amount)}, Δεκέμβριος 2026. Πατήστε «Ναι» ή «Όχι», ή απαντήστε γραπτά ή φωνητικά. Δοκιμαστική λειτουργία: δεν θα καταχωρηθεί τίποτα αυτόματα.`;
const BILLS_LANE = /^Έλαβα το μήνυμα, αλλά δεν αναγνώρισα εντολή\./;
const DATA = /^vc:([A-Za-z0-9_-]{8,48}):([a-z])$/;

// ── the chat ────────────────────────────────────────────────────────────────
function chat(realm = REALM) {
  const st = { offset: 0, nextId: 101, nextQ: 1, realm: { ...realm } };
  const deps = {
    now: () => new Date(),
    findTelegramRealms: async () => [st.realm],
    getOffset: async () => st.offset,
    setOffset: async (_r, id) => {
      st.offset = id;
    },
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
  const message = (fields, from = SENDER) => {
    const uid = st.nextId++;
    const id = tg.seq++;
    tg.updates.push({
      update_id: uid,
      message: { message_id: id, date: Math.floor(Date.now() / 1000), chat: { id: 777 }, ...(from === null ? {} : { from: { id: from } }), ...fields }
    });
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
    text: (text, from) => message({ text }, from),
    voice: (from) => message({ voice: { file_id: `v-${st.nextId}` } }, from),
    press(data, { messageId, from = SENDER, id } = {}) {
      const uid = st.nextId++;
      const qid = id ?? `q${st.nextQ++}`;
      tg.updates.push({
        update_id: uid,
        callback_query: { id: qid, ...(from === null ? {} : { from: { id: from } }), message: { message_id: messageId, chat: { id: 777 } }, data }
      });
      return qid;
    },
    async say(text, from) {
      c.text(text, from);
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
    /** One pass of the poller (its scan, then RESUME and TELL), at `at`. */
    async pass(at) {
      if (at != null) jest.setSystemTime(at);
      const before = tg.calls.length;
      await runInboxPollOnce(deps);
      return tg.calls.slice(before);
    },
    replayFrom(updateId) {
      st.offset = updateId - 1;
    }
  };
  return c;
}

function buttonsOf(call) {
  const rows = call.body.reply_markup.inline_keyboard;
  const parsed = rows.flat().map((b) => [b.text, DATA.exec(b.callback_data)]);
  const nonces = new Set(parsed.map(([, m]) => m[1]));
  expect(nonces.size).toBe(1);
  return { id: call.messageId, nonce: [...nonces][0], rows: rows.map((r) => r.map((b) => [b.text, DATA.exec(b.callback_data)[2]])) };
}
// the dialogue's buttons (`vc:`), not the undo's (`vu:`, EXEC-2)
const dialogueButtons = (x) => x.method === 'sendMessage' && x.body.reply_markup && x.messageId && x.body.reply_markup.inline_keyboard.flat().every((b) => DATA.test(b.callback_data));
const lastButtons = () => buttonsOf(tg.calls.filter(dialogueButtons).at(-1));
async function tapLabel(c, label, opts = {}) {
  const b = lastButtons();
  const key = b.rows.flat().find(([t]) => t === label)?.[1];
  expect({ label, key: !!key }).toEqual({ label, key: true });
  return c.tap(`vc:${b.nonce}:${key}`, { messageId: b.id, ...opts });
}
const sent = (calls) => calls.filter((x) => x.method === 'sendMessage' && !x.refused).map((x) => x.body.text);
const said = (calls) =>
  calls.filter((x) => !x.refused).map((x) => [x.method, x.method === 'sendMessage' || x.method === 'editMessageText' ? x.body.text : x.body.message_id ?? x.body.text ?? null]);
const answers = (calls) => calls.filter((x) => x.method === 'answerCallbackQuery').map((x) => x.body.text ?? null);
const commands = () => store.rows.filter((r) => r.kind === 'voiceCommand');
const record = () => commands().at(-1);
const notices = () => store.rows.filter((r) => r.kind === 'notice');
const heardAs = (transcript, value = null) => (mode) => ({ ok: true, mode, transcript, value, p: 0.97, lr: -10, accept: true, reason: 'rank', nFrames: 120, ms: 300 });
async function sayVoice(c, transcript, value) {
  tg.recognize = heardAs(transcript, value);
  c.voice();
  const t = await c.tick();
  expect(t.r.errors).toBe(0);
  return t.calls;
}
const COMMAND = 'ενοίκιο Θήτα 350 Δεκέμβριος μεταφορά';

// ── 2. THE WHOLE PATH ───────────────────────────────────────────────────────
describe('must-hold 2: a confirmed rent command records the payment, once, and tells it', () => {
  it('a press on «Ναι»: the confirmation message itself becomes T3; one receipt; validated, recorded, told', async () => {
    const c = chat();
    const conf = (await c.say(COMMAND)).find((x) => x.method === 'sendMessage');
    expect(conf.body.text.split('\n').at(-1)).toBe(LAST_TYPED);
    const calls = await tapLabel(c, 'Ναι');
    expect(said(calls)).toEqual([
      ['answerCallbackQuery', null],
      ['editMessageText', T3({ amount: '350,00', after: ZERO })]
    ]);
    expect(calls.find((x) => x.method === 'editMessageText').body.message_id).toBe(conf.messageId);
    // the chat: the same message, its confirmation's buttons gone, «Αναίρεση» in their place (EXEC-2)
    expect(tg.messages.get(conf.messageId)).toEqual({
      text: T3({ amount: '350,00', after: ZERO }),
      buttons: [[{ text: 'Αναίρεση', callback_data: `vu:${record().voiceCommand.nonce}:u` }]]
    });
    const r = record();
    expect(paidBy(r.voiceCommand.dialogueId)).toHaveLength(1);
    expect(r.status).toBe('validated');
    expect(r.voiceCommand.outcome).toBe('validated');
    expect(r.voiceCommand.execution).toMatchObject({ state: 'recorded', told: 'yes', actId: 'q1' });
  });

  it('a typed «ναι»: a NEW message T3, and the confirmation\'s buttons removed', async () => {
    const c = chat();
    const conf = (await c.say(COMMAND)).find((x) => x.method === 'sendMessage');
    const calls = await c.say('ναι');
    expect(said(calls)).toEqual([
      ['sendMessage', T3({ amount: '350,00', after: ZERO })],
      ['editMessageReplyMarkup', conf.messageId]
    ]);
    expect(tg.messages.get(conf.messageId).buttons).toBeNull();
    expect(record().voiceCommand.execution).toMatchObject({ state: 'recorded', told: 'yes', actId: String(conf.messageId + 1) });
    expect(allPayments()).toHaveLength(1);
  });

  it.each([
    ['owes', 50000, '350,00', OWES('150,00')],
    ['exact', 35000, '350,00', ZERO],
    ['a credit', 30000, '350,00', CREDIT('50,00')]
  ])('T3\'s last line: the month %s after the payment', async (_shape, owed, amount, after) => {
    tenantOf('p6').owedCents = owed;
    const c = chat();
    await c.say(COMMAND);
    expect(said(await tapLabel(c, 'Ναι')).at(-1)).toEqual(['editMessageText', T3({ amount, after })]);
  });

  it('a spoken yes counts as the button when nothing of the command was spoken', async () => {
    const c = chat();
    await c.say(COMMAND);
    const calls = await sayVoice(c, 'ναι', 'yes');
    expect(sent(calls)).toEqual([T3({ amount: '350,00', after: ZERO })]);
    expect(allPayments()).toHaveLength(1);
  });
});

// ── 1. THE SWITCH ───────────────────────────────────────────────────────────
describe('must-hold 1: the switch off (absent, false, not exactly true): the released behaviour', () => {
  it.each([['absent', undefined], ['false', false], ['the text «true», answered uncast (this stand-in does not cast; through the real model it is ON: botSwitchAtOnce)', 'true']])('%s: today\'s rehearsal, no look, no engine', async (_n, value) => {
    setSwitch(value);
    const c = chat();
    expect(sent(await c.say('ενοίκιο Θήτα 350 Δεκέμβριος'))).toEqual([REHEARSAL_CONFIRM('350,00')]);
    expect(sent(await tapLabel(c, 'Ναι'))).toEqual([D5]);
    expect(sent(await c.say('ενοίκιο Θήτα 351 Δεκέμβριος'))).toEqual([REHEARSAL_CONFIRM('351,00')]);
    expect(sent(await c.say('ναι'))).toEqual([D5]);
    expect(ledger.calls).toEqual([]);
    expect(commands().every((r) => r.voiceCommand.mode === undefined && r.voiceCommand.execution === undefined)).toBe(true);
    // and the poller's pass does not even load the engine: nothing for it
    await c.pass(T0 + MIN);
    expect(ledger.calls).toEqual([]);
  });

  it('the scanner reads the switch from the STORED organisation when asked, through the model, as exactly true', async () => {
    const src = fs.readFileSync(path.join(HERE, '../jobs/telegramInboxScanner.ts'), 'utf8');
    expect(src).not.toMatch(/recordRentPayments: tg\.recordRentPayments/);
    expect(src).not.toMatch(/realm\.recordRentPayments/);
    expect(src).toMatch(
      /executeMode: async \(realmId\) => \{\s*const stored: any = await Collections\.Realm\.findOne\(\s*\{ _id: realmId \},\s*\{ 'thirdParties\.telegram\.recordRentPayments': 1 \}\s*\);\s*return stored\?\.thirdParties\?\.telegram\?\.recordRentPayments === true;\s*\}/
    );
  });

  it('another intent in an EXECUTE organisation: today\'s rehearsal, no look, no engine', async () => {
    const c = chat();
    const conf = sent(await c.say('κοινόχρηστα Θήτα 40 Δεκέμβριος'));
    expect(conf[0]).toMatch(/^Επιβεβαιώστε: πληρωμή κοινοχρήστων — ΘΗΤΑ ΩΜΕΓΑΣ/);
    expect(sent(await tapLabel(c, 'Ναι'))).toEqual([D5]);
    expect(ledger.calls).toEqual([]);
    expect(allPayments()).toEqual([]);
  });
});

// ── 3. ACCEPT ───────────────────────────────────────────────────────────────
describe('must-hold 3: when a yes or a press becomes the act', () => {
  it('another sender\'s press, or one with no sender: refused, the buttons stay, nothing recorded; then the sender\'s press records', async () => {
    const c = chat();
    await c.say(COMMAND);
    const conf = lastButtons();
    for (const from of [OTHER, null]) {
      const calls = await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id, from });
      expect(said(calls)).toEqual([['answerCallbackQuery', REFUSED]]);
      expect(tg.messages.get(conf.id).buttons).not.toBeNull();
    }
    // and its «Όχι» too (a press counts only from the sender)
    expect(said(await c.tap(`vc:${conf.nonce}:n`, { messageId: conf.id, from: OTHER }))).toEqual([['answerCallbackQuery', REFUSED]]);
    expect(ledger.calls).toEqual(['preview']);
    expect(record().status).toBe('awaiting_confirmation');
    expect(said(await tapLabel(c, 'Ναι')).at(-1)).toEqual(['editMessageText', T3({ amount: '350,00', after: ZERO })]);
    expect(allPayments()).toHaveLength(1);
  });

  // (B2, E) three refusals of the act, through the whole path
  it('a command with no sender: a press with no sender is refused too, the buttons stay, nothing claimed', async () => {
    const c = chat();
    await c.say(COMMAND, null);
    const conf = lastButtons();
    expect(record().voiceCommand.senderId).toBeUndefined();
    const calls = await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id, from: null });
    expect(said(calls)).toEqual([['answerCallbackQuery', REFUSED]]);
    expect(tg.messages.get(conf.id).buttons).not.toBeNull();
    expect(record().status).toBe('awaiting_confirmation');
    expect(record().voiceCommand.execution).toBeUndefined();
    expect(ledger.calls).toEqual(['preview']);
    expect(allPayments()).toEqual([]);
  });

  it('a press whose nonce is not the confirmation\'s: refused, nothing claimed; the confirmation still holds the act', async () => {
    const c = chat();
    await c.say(COMMAND);
    const conf = lastButtons();
    const other = `${conf.nonce[0] === 'A' ? 'B' : 'A'}${conf.nonce.slice(1)}`;
    expect(answers(await c.tap(`vc:${other}:y`, { messageId: conf.id }))).toEqual([REFUSED]);
    expect(record().status).toBe('awaiting_confirmation');
    expect(record().voiceCommand.execution).toBeUndefined();
    expect(store.rows.some((r) => r.status === 'executing')).toBe(false);
    expect(ledger.calls).toEqual(['preview']);
    expect(allPayments()).toEqual([]);
    // the command's own yes is still the act: one payment
    expect(sent(await c.say('ναι'))).toEqual([T3({ amount: '350,00', after: ZERO })]);
    expect(allPayments()).toHaveLength(1);
  });

  it('a press from another chat than the command\'s: refused, nothing claimed', async () => {
    const c = chat();
    await c.say(COMMAND);
    const conf = lastButtons();
    const fromChat = (chatId) =>
      tg.updates.push({
        update_id: c.st.nextId++,
        callback_query: { id: `q-chat-${chatId}`, from: { id: SENDER }, message: { message_id: conf.id, chat: { id: chatId } }, data: `vc:${conf.nonce}:y` }
      });
    // a chat that is not the organisation's: not even answered
    fromChat(778);
    let t = await c.tick();
    expect(t.r.errors).toBe(0);
    expect(said(t.calls)).toEqual([]);
    // the organisation's chat changed to that one since the confirmation: the dialogue's own refuses it
    c.st.realm.adminChatId = '778';
    fromChat(778);
    t = await c.tick();
    expect(t.r.errors).toBe(0);
    expect(answers(t.calls)).toEqual([REFUSED]);
    expect(record().status).toBe('awaiting_confirmation');
    expect(record().voiceCommand.execution).toBeUndefined();
    expect(ledger.calls).toEqual(['preview']);
    expect(allPayments()).toEqual([]);
  });

  it('a spoken piece: a typed and a spoken yes show the confirmation again with T5; then the press records', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα Δεκέμβριος μεταφορά');
    const shown = sent(await sayVoice(c, 'τριακόσια πενήντα', 350))[0];
    expect(shown.split('\n').at(-1)).toBe(LAST_SPOKEN);
    const typed = sent(await c.say('ναι'));
    expect(typed).toEqual([`${shown}\n${T5}`]);
    const spoken = sent(await sayVoice(c, 'ναι', 'yes'));
    expect(spoken).toEqual([`${shown}\n${T5}`]);
    expect(ledger.calls).toEqual(['preview']);
    expect(allPayments()).toEqual([]);
    expect(said(await tapLabel(c, 'Ναι')).at(-1)).toEqual(['editMessageText', T3({ amount: '350,00', after: ZERO })]);
    expect(allPayments()).toHaveLength(1);
  });

  it('T4 after a first bot payment of the month: «Ναι, και δεύτερη» records the second, a plain yes does not', async () => {
    const c = chat();
    await c.say(COMMAND);
    await tapLabel(c, 'Ναι');
    jest.setSystemTime(T0 + 5 * MIN);
    const second = sent(await c.say('ενοίκιο Θήτα 100 Δεκέμβριος μετρητά'))[0];
    const lines = second.split('\n');
    expect(lines.slice(-2)).toEqual([T4_LINE('350,00', '22/12 12:00'), T4_LAST]);
    expect(lastButtons().rows).toEqual([[['Ναι, και δεύτερη', 'y'], ['Όχι', 'n']]]);
    // a typed yes: the confirmation again, with T5, nothing recorded
    expect(sent(await c.say('ναι'))).toEqual([`${second}\n${T5}`]);
    expect(allPayments()).toHaveLength(1);
    expect(said(await tapLabel(c, 'Ναι, και δεύτερη')).at(-1)).toEqual([
      'editMessageText',
      T3({ amount: '100,00', method: 'μετρητά', after: CREDIT('100,00') })
    ]);
    expect(allPayments()).toHaveLength(2);
  });

  it('T10: only the button counts and the confirmation shown again cannot carry it: the dialogue ends, nothing recorded', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα Δεκέμβριος μεταφορά');
    await sayVoice(c, 'τριακόσια πενήντα', 350);
    const conf = lastButtons();
    tg.refuseKeyboard = 1;
    expect(sent(await c.say('ναι'))).toEqual([T10]);
    expect(record().status).toBe('abandoned');
    expect(tg.messages.get(conf.id).buttons).toBeNull();
    expect(said(await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id }))[0]).toEqual(['answerCallbackQuery', REFUSED]);
    expect(allPayments()).toEqual([]);
    expect(ledger.calls).toEqual(['preview']);
  });

  it('the organisation\'s answer changed at the act: the dialogue is over, nothing recorded', async () => {
    const c = chat();
    await c.say(COMMAND);
    setSwitch(false);
    expect(answers(await tapLabel(c, 'Ναι'))).toEqual([REFUSED]);
    expect(record().status).toBe('abandoned');
    await c.say(COMMAND.replace('350', '351'));
    setSwitch(true);
    // the rehearsal dialogue is over: a yes with no dialogue
    expect(sent(await c.say('ναι'))[0]).toMatch(BILLS_LANE);
    expect(allPayments()).toEqual([]);
    expect(ledger.calls).toEqual(['preview']);
  });

  it('(EXEC-1b-B2b) the switch stored off between the confirmation and a typed «ναι»: the dialogue is over, nothing recorded', async () => {
    const c = chat();
    await c.say(COMMAND);
    setSwitch(false);
    const calls = await c.say('ναι');
    expect(record().status).toBe('abandoned');
    // the dialogue is over: a yes with no dialogue
    expect(sent(calls)).toHaveLength(1);
    expect(sent(calls)[0]).toMatch(BILLS_LANE);
    expect(allPayments()).toEqual([]);
    expect(ledger.calls).toEqual(['preview']);
  });

  it('a confirmation whose buttons were refused: the record names it by its nonce; a typed yes still records', async () => {
    const c = chat();
    tg.refuseKeyboard = 1;
    const conf = (await c.say(COMMAND)).filter((x) => x.method === 'sendMessage' && !x.refused);
    expect(conf).toHaveLength(1);
    expect(record().voiceCommand).toMatchObject({ buttonsDelivered: false, confirmationDelivered: true });
    expect(record().voiceCommand.nonce).toMatch(/^[A-Za-z0-9_-]{12}$/);
    const calls = await c.say('ναι');
    // a new message, and no removal of buttons that never came
    expect(said(calls)).toEqual([['sendMessage', T3({ amount: '350,00', after: ZERO })]]);
    expect(allPayments()).toHaveLength(1);
  });
});

// ── 4. THE FAILURE TABLE ────────────────────────────────────────────────────
const claimWrite = (q, u) => u.$set?.status === 'executing';
const settleWrite = (q, u) => u.$set?.status === 'validated' && u.$set?.['voiceCommand.execution.state'] !== undefined;
const restart = () => VS._clearAll();

describe('must-hold 4: the failure table, one fault per row, then a restart: recorded, refused or unknown, told; ONE payment at most', () => {
  it('the claim\'s write fails: pending; the update\'s retry claims and records', async () => {
    const c = chat();
    await c.say(COMMAND);
    store.failWhen.push({ when: claimWrite, times: 1 });
    const conf = lastButtons();
    c.press(`vc:${conf.nonce}:y`, { messageId: conf.id });
    expect((await c.tick()).r.errors).toBe(1);
    expect(record().status).toBe('awaiting_confirmation');
    restart();
    const calls = (await c.tick()).calls;
    expect(said(calls).at(-1)).toEqual(['editMessageText', T3({ amount: '350,00', after: ZERO })]);
    expect(allPayments()).toHaveLength(1);
  });

  it('the claim landed, its answer was lost: the same act again goes on when due (T8 before), RESUME finishes; one payment', async () => {
    const c = chat();
    await c.say(COMMAND);
    store.failWhen.push({ when: claimWrite, times: 1, commit: true });
    const conf = lastButtons();
    c.press(`vc:${conf.nonce}:y`, { messageId: conf.id, id: 'q-same' });
    expect((await c.tick()).r.errors).toBe(1);
    expect(record().status).toBe('executing');
    restart();
    // the retry 5 s later: the job is not due yet
    jest.setSystemTime(T0 + 5 * SEC);
    expect(answers((await c.tick()).calls)).toEqual([T8]);
    // RESUME after 15 s
    const calls = await c.pass(T0 + 20 * SEC);
    expect(said(calls)).toEqual([['editMessageText', T3({ amount: '350,00', after: ZERO })]]);
    expect(record().voiceCommand.execution).toMatchObject({ state: 'recorded', told: 'yes' });
    expect(allPayments()).toHaveLength(1);
  });

  it('RECORD throws before its write: executing; RESUME records it; one payment', async () => {
    const c = chat();
    await c.say(COMMAND);
    ledger.faults.record.push('before');
    expect(said(await tapLabel(c, 'Ναι'))).toEqual([['answerCallbackQuery', null]]);
    expect(record().status).toBe('executing');
    restart();
    expect(said(await c.pass(T0 + 4 * SEC))).toEqual([]);
    expect(said(await c.pass(T0 + 10 * SEC)).at(-1)).toEqual(['editMessageText', T3({ amount: '350,00', after: ZERO })]);
    expect(allPayments()).toHaveLength(1);
  });

  it('the write landed, its answer was lost: RESUME finds the receipt → `already`, the original figures told; one payment', async () => {
    const c = chat();
    await c.say(COMMAND);
    ledger.faults.record.push('after');
    await tapLabel(c, 'Ναι');
    restart();
    const calls = await c.pass(T0 + 10 * SEC);
    expect(said(calls)).toEqual([['editMessageText', T7({ amount: '350,00' })]]);
    expect(record().voiceCommand.execution).toMatchObject({ state: 'already', told: 'yes', figures: { amountCents: 35000, afterCents: 0 } });
    expect(allPayments()).toHaveLength(1);
  });

  it('SETTLE\'s write fails: executing with the receipt; RESUME → `already`; one payment', async () => {
    const c = chat();
    await c.say(COMMAND);
    store.failWhen.push({ when: settleWrite, times: 1 });
    await tapLabel(c, 'Ναι');
    expect(record().status).toBe('executing');
    restart();
    expect(said(await c.pass(T0 + 20 * SEC)).at(-1)).toEqual(['editMessageText', T7({ amount: '350,00' })]);
    expect(allPayments()).toHaveLength(1);
  });

  it('RECORD keeps throwing: ten tries spaced, then closed → `refused failed`, T12; nothing recorded', async () => {
    const c = chat();
    await c.say(COMMAND);
    ledger.faults.record.push(...Array(20).fill('before'));
    await tapLabel(c, 'Ναι');
    let at = T0;
    for (let i = 0; i < 12; i++) {
      at += 61 * SEC;
      await c.pass(at);
    }
    expect(ledger.calls.filter((x) => x === 'record')).toHaveLength(10);
    expect(record().voiceCommand.execution).toMatchObject({ state: 'refused', code: 'failed', told: 'yes' });
    expect(tg.messages.get(record().voiceCommand.confirmationMessageId).text).toBe(T12);
    expect(allPayments()).toEqual([]);
    expect(notices()).toEqual([]);
  });

  it('RECORD and its close keep throwing: `unknown`, T9 in the chat and ONE bell row; resolved when the tenant can be written', async () => {
    const c = chat();
    await c.say(COMMAND);
    ledger.faults.record.push(...Array(20).fill('before'));
    ledger.faults.close.push(...Array(5).fill('throw'));
    await tapLabel(c, 'Ναι');
    let at = T0;
    for (let i = 0; i < 12; i++) {
      at += 61 * SEC;
      await c.pass(at);
    }
    const r = record();
    expect(r.voiceCommand.execution).toMatchObject({ state: 'unknown', told: 'yes', noticed: ['unknown'] });
    expect(tg.messages.get(r.voiceCommand.confirmationMessageId).text).toBe(T9('350,00'));
    expect(notices().map((n) => [n.notice, n.dedupeKey, n.status])).toEqual([
      [{ code: 'bot-payment-unknown', message: T9('350,00'), link: '/rents/2026.12' }, `bot-payment-unknown:${r.voiceCommand.dialogueId}`, 'pending']
    ]);
    // must-hold 7: no second row on a second pass
    await c.pass((at += 61 * SEC));
    expect(notices()).toHaveLength(1);
    // the tenant can be written again: the close decides (closed: refused failed, told again)
    for (let i = 0; i < 3; i++) await c.pass((at += 61 * SEC));
    expect(record().voiceCommand.execution).toMatchObject({ state: 'refused', code: 'failed', told: 'yes' });
    expect(tg.messages.get(r.voiceCommand.confirmationMessageId).text).toBe(T12);
    expect(allPayments()).toEqual([]);
    expect(notices()).toHaveLength(1);
  });

  it('a refusal at the act: «✗ Δεν καταχωρήθηκε.» and the refusal\'s sentence; `changed`: T6', async () => {
    const c = chat();
    await c.say(COMMAND);
    // the tenant changed between the confirmation and the act
    tenantOf('p6').version++;
    expect(said(await tapLabel(c, 'Ναι')).at(-1)).toEqual(['editMessageText', T6]);
    await c.say(COMMAND.replace('350', '352'));
    const q = record().voiceCommand.quote;
    // a quote that no longer verifies (any other code): its own sentence after the mark
    store.rows.at(-1).voiceCommand.quote = { ...q, seal: `seal:${JSON.stringify({ ...q, amountCents: 1, seal: undefined })}` };
    expect(said(await c.say('ναι'))[0]).toEqual(['sendMessage', '✗ Δεν καταχωρήθηκε. Η επιβεβαίωση δεν είναι έγκυρη. Στείλτε ξανά την εντολή.']);
    expect(allPayments()).toEqual([]);
  });
});

describe('G: RESUME and TELL on every pass, also after a scan that had errors', () => {
  it('a scan whose update fails: the pass still resumes the claimed act and tells it', async () => {
    const c = chat();
    await c.say(COMMAND);
    ledger.faults.record.push('before');
    await tapLabel(c, 'Ναι');
    expect(record().status).toBe('executing');
    // the next update of the organisation fails (its write refused): the scan has an error
    c.text('ενοίκιο Κάππα 200 Δεκέμβριος επιταγή');
    store.failWhen.push({ when: (doc) => doc.kind === 'voiceCommand' && doc.status === 'awaiting_confirmation' && doc.voiceCommand?.personId === 'p7', times: 1 });
    jest.setSystemTime(T0 + 10 * SEC);
    const before = tg.calls.length;
    const r = await runInboxPollOnce(c.deps);
    expect(r.errors).toBe(1);
    expect(said(tg.calls.slice(before)).filter(([m]) => m === 'editMessageText')).toEqual([['editMessageText', T3({ amount: '350,00', after: ZERO })]]);
    expect(commands().find((x) => x.voiceCommand.personId === 'p6').voiceCommand.execution.state).toBe('recorded');
  });
});

describe('F: a bell row that could not be written is asked again', () => {
  it('the insert fails: not noticed; the next pass writes ONE row', async () => {
    const c = chat();
    await c.say(COMMAND);
    tg.editFails.push(...Array(10).fill('down'));
    await tapLabel(c, 'Ναι');
    store.failWhen.push({ when: (doc) => doc.kind === 'notice', times: 1 });
    let at = T0;
    for (let i = 0; i < 12 && commands()[0].voiceCommand.execution.told !== 'undeliverable'; i++) await c.pass((at += 61 * SEC));
    const r = commands()[0];
    expect(r.voiceCommand.execution.told).toBe('undeliverable');
    expect(notices()).toHaveLength(0);
    expect(r.voiceCommand.execution.noticed || []).toEqual([]);
    await c.pass((at += 61 * SEC));
    expect(notices()).toHaveLength(1);
    expect(commands()[0].voiceCommand.execution.noticed).toEqual(['undeliverable']);
  });
});

// ── 5. TELL ─────────────────────────────────────────────────────────────────
describe('must-hold 5: TELL', () => {
  it('«message is not modified» counts as told', async () => {
    const c = chat();
    await c.say(COMMAND);
    tg.editFails.push(NOT_MODIFIED);
    await tapLabel(c, 'Ναι');
    expect(record().voiceCommand.execution.told).toBe('yes');
    expect(sent(tg.calls)).toHaveLength(1);
  });

  it.each([['Bad Request: message to edit not found'], ["Bad Request: message can't be edited"]])('«%s» → ONE new message instead', async (why) => {
    const c = chat();
    await c.say(COMMAND);
    tg.editFails.push(why);
    const calls = await tapLabel(c, 'Ναι');
    expect(sent(calls)).toEqual([T3({ amount: '350,00', after: ZERO })]);
    expect(record().voiceCommand.execution.told).toBe('yes');
  });

  it('another failure: told on a later pass, with the engine\'s spacing; ten failures → undeliverable and ONE bell row', async () => {
    const c = chat();
    await c.say(COMMAND);
    tg.editFails.push(...Array(10).fill('down'));
    await tapLabel(c, 'Ναι');
    expect(record().voiceCommand.execution).toMatchObject({ told: 'no', tellTries: 1 });
    // not before its wait
    expect(said(await c.pass(T0 + 5 * SEC))).toEqual([]);
    let at = T0;
    for (let i = 0; i < 12; i++) await c.pass((at += 61 * SEC));
    const r = record();
    expect(r.voiceCommand.execution).toMatchObject({ told: 'undeliverable', tellTries: 10, noticed: ['undeliverable'] });
    expect(notices().map((n) => n.notice)).toEqual([{ code: 'bot-payment-undeliverable', message: T3({ amount: '350,00', after: ZERO }), link: '/rents/2026.12' }]);
    await c.pass((at += 61 * SEC));
    expect(notices()).toHaveLength(1);
    expect(allPayments()).toHaveLength(1);
  });

  it('Telegram down during the act and back later: the outcome arrives', async () => {
    const c = chat();
    await c.say(COMMAND);
    tg.editFails.push('down', 'down');
    await tapLabel(c, 'Ναι');
    await c.pass(T0 + 11 * SEC);
    expect(said(await c.pass(T0 + 45 * SEC))).toEqual([['editMessageText', T3({ amount: '350,00', after: ZERO })]]);
    expect(record().voiceCommand.execution.told).toBe('yes');
  });

  it('no bot token or chat any more (the stored switch kept): nothing is sent, the telling is tried again', async () => {
    const c = chat();
    await c.say(COMMAND);
    // (EXEC-1b-B2b) the switch stays stored on (the act is not refused); the bot to tell with is gone
    realmDoc.value = { _id: 'org-b', thirdParties: { telegram: { recordRentPayments: true } } };
    await tapLabel(c, 'Ναι');
    expect(record().voiceCommand.execution).toMatchObject({ state: 'recorded', told: 'no', tellTries: 1 });
    expect(tg.calls.filter((x) => x.method === 'editMessageText')).toEqual([]);
  });
});

// ── 6. REPLAYS ──────────────────────────────────────────────────────────────
describe('must-hold 6: replays', () => {
  it('the same press delivered again: its outcome again, one payment', async () => {
    const c = chat();
    await c.say(COMMAND);
    const conf = lastButtons();
    const uid = c.st.nextId;
    await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id, id: 'q-x' });
    c.replayFrom(uid);
    // the message is the outcome already: the edit again is «not modified», told
    const calls = (await c.tick()).calls;
    expect(said(calls)).toEqual([['answerCallbackQuery', null]]);
    expect(calls.filter((x) => x.method === 'editMessageText')).toHaveLength(1);
    expect(allPayments()).toHaveLength(1);
    expect(ledger.calls.filter((x) => x === 'record')).toHaveLength(1);
  });

  it('the same yes delivered again: its outcome told once more, one payment', async () => {
    const c = chat();
    await c.say(COMMAND);
    const uid = c.st.nextId;
    await c.say('ναι');
    c.replayFrom(uid);
    const calls = (await c.tick()).calls;
    expect(sent(calls)).toEqual([T3({ amount: '350,00', after: ZERO })]);
    expect(allPayments()).toHaveLength(1);
  });

  it('a second press while the first is being recorded: T8; a press after the outcome: refused', async () => {
    const c = chat();
    await c.say(COMMAND);
    ledger.faults.record.push('before');
    const conf = lastButtons();
    await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id });
    expect(record().status).toBe('executing');
    expect(answers(await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id }))).toEqual([T8]);
    expect(answers(await c.tap(`vc:${conf.nonce}:n`, { messageId: conf.id }))).toEqual([T8]);
    // another sender meanwhile: refused, nothing more
    expect(answers(await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id, from: OTHER }))).toEqual([REFUSED]);
    await c.pass(T0 + 10 * SEC);
    expect(record().voiceCommand.execution.state).toBe('recorded');
    const after = await c.tap(`vc:${conf.nonce}:y`, { messageId: conf.id });
    expect(answers(after)).toEqual([REFUSED]);
    expect(allPayments()).toHaveLength(1);
  });
});

// ── 7. NOTICES (with 4 above) ───────────────────────────────────────────────
describe('must-hold 7: the bell row of an `unknown` opens the month', () => {
  it('its link is the Rents page of the quote\'s month', async () => {
    const c = chat();
    await c.say('ενοίκιο Θήτα 350 Νοέμβριος μεταφορά');
    ledger.faults.record.push(...Array(20).fill('before'));
    ledger.faults.close.push(...Array(20).fill('throw'));
    await tapLabel(c, 'Ναι');
    let at = T0;
    for (let i = 0; i < 12; i++) await c.pass((at += 61 * SEC));
    expect(notices().map((n) => n.notice.link)).toEqual(['/rents/2026.11']);
  });
});

// ── 8. THE INVARIANT ────────────────────────────────────────────────────────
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
describe('must-hold 8: THE INVARIANT over random sequences', () => {
  it('200 sequences: at most one payment per dialogue, each told `recorded`/`already` has its receipt, none for a rehearsal or a refused act, nothing left executing once the faults end', async () => {
    const seen = { paid: 0, refused: 0, rehearsals: 0, undone: 0 };
    const MOVES = ['command', 'command2', 'press', 'yes', 'no', 'other', 'voiceyes', 'replay', 'restart', 'flip', 'fault', 'pass', 'edit', 'tgdown', 'intent',
      // (EXEC-2) the undo: «Αναίρεση», the typed word, the question's two buttons, its faults
      'undoPress', 'undoWord', 'undoYes', 'undoNo', 'undoFault', 'undoBoth', 'undoBoth', 'undoBoth'];
    for (let seed = 1; seed <= 200; seed++) {
      const rnd = prng(seed);
      const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
      VS._clearAll();
      _clearRetries();
      Object.assign(store, { rows: [], seq: 0, failWhen: [] });
      Object.assign(ledger, { tenants: {}, faults: { record: [], close: [], undo: [] }, calls: [], refuse: null, changed: [] });
      resetTelegram();
      let at = T0;
      jest.setSystemTime(at);
      setSwitch(true);
      const c = chat();
      const switchAt = new Map(); // dialogue → the switch when its act was claimed
      // a claim is seen at the tick or the pass that made it (the switch is flipped only between them)
      const observe = () => {
        for (const r of commands()) {
          if (r.voiceCommand.execution && !switchAt.has(r.voiceCommand.dialogueId)) {
            switchAt.set(r.voiceCommand.dialogueId, switchNow());
          }
        }
      };
      for (let step = 0; step < 26; step++) {
        at += Math.floor(rnd() * 20) * SEC;
        jest.setSystemTime(at);
        const move = pick(MOVES);
        try {
          if (move === 'command') c.text(`ενοίκιο Θήτα ${300 + Math.floor(rnd() * 3)} Δεκέμβριος ${pick(['μεταφορά', 'μετρητά', ''])}`);
          else if (move === 'command2') c.text('ενοίκιο Κάππα 200 Δεκέμβριος επιταγή');
          else if (move === 'intent') c.text('κοινόχρηστα Θήτα 40 Δεκέμβριος');
          else if (move === 'press' || move === 'other' || move === 'no') {
            const b = tg.calls.filter(dialogueButtons).at(-1);
            if (b) {
              const bb = buttonsOf(b);
              const key = move === 'no' ? 'n' : bb.rows.flat()[0][1];
              c.press(`vc:${bb.nonce}:${key}`, { messageId: bb.id, from: move === 'other' ? OTHER : SENDER });
            }
          } else if (move === 'undoPress' || move === 'undoYes' || move === 'undoNo' || move === 'undoBoth') {
            const want = move === 'undoYes' ? 'y' : move === 'undoNo' ? 'n' : 'u';
            const lastWith = (key) =>
              tg.calls
                .filter((x) => !x.refused && (x.messageId || x.method === 'editMessageText') && x.body.reply_markup?.inline_keyboard.flat().some((k) => UDATA.exec(k.callback_data)?.[2] === key))
                .map((x) => ({ ...x, messageId: x.messageId ?? x.body.message_id }))
                .at(-1);
            // «Αναίρεση», then at once the question's «Ναι, αναίρεση»
            if (move === 'undoBoth') {
              const o = lastWith('u');
              if (o) {
                c.press(o.body.reply_markup.inline_keyboard.flat()[0].callback_data, { messageId: o.messageId });
                await c.tick();
              }
            }
            const key = move === 'undoBoth' ? 'y' : want;
            const b = lastWith(key);
            if (b) {
              const data = b.body.reply_markup.inline_keyboard.flat().find((k) => UDATA.exec(k.callback_data)?.[2] === key).callback_data;
              c.press(data, { messageId: b.messageId });
            }
          } else if (move === 'undoWord') c.text('αναίρεση');
          else if (move === 'undoFault') ledger.faults.undo.push(pick(['before', 'after']));
          else if (move === 'yes') c.text('ναι');
          else if (move === 'voiceyes') {
            tg.recognize = heardAs('ναι', 'yes');
            c.voice();
          } else if (move === 'replay') c.replayFrom(Math.max(1, c.st.nextId - 1 - Math.floor(rnd() * 3)));
          else if (move === 'restart') VS._clearAll();
          else if (move === 'flip') setSwitch(!switchNow());
          else if (move === 'fault') {
            const k = pick(['claim', 'claimLost', 'settle', 'record', 'recordLost', 'close']);
            if (k === 'claim') store.failWhen.push({ when: claimWrite, times: 1 });
            if (k === 'claimLost') store.failWhen.push({ when: claimWrite, times: 1, commit: true });
            if (k === 'settle') store.failWhen.push({ when: settleWrite, times: 1 });
            if (k === 'record') ledger.faults.record.push('before');
            if (k === 'recordLost') ledger.faults.record.push('after');
            if (k === 'close') ledger.faults.close.push('throw');
          } else if (move === 'edit') tenantOf('p6').version++;
          else if (move === 'tgdown') tg.editFails.push('down');
          await c.tick();
          observe();
          if (move === 'pass') {
            await c.pass(at);
            observe();
          }
        } catch (err) {
          throw new Error(`seed ${seed} step ${step} (${move}): ${err.message}`);
        }
      }
      // the faults end: every claimed act converges and is told
      store.failWhen.length = 0;
      ledger.faults.record.length = 0;
      ledger.faults.close.length = 0;
      ledger.faults.undo.length = 0;
      tg.editFails.length = 0;
      for (let i = 0; i < 25; i++) {
        await c.pass((at += 61 * SEC));
        observe();
      }
      const where = `seed ${seed}`;
      for (const r of commands()) {
        const vc = r.voiceCommand;
        const paid = paidBy(vc.dialogueId);
        expect({ where, paid: paid.length <= 1 }).toEqual({ where, paid: true });
        expect({ where, executing: r.status }).not.toEqual({ where, executing: 'executing' });
        if (vc.mode !== 'execute' || !vc.execution) {
          expect({ where, rehearsalPaid: paid.length }).toEqual({ where, rehearsalPaid: 0 });
          seen.rehearsals++;
          continue;
        }
        if (vc.execution.state === 'refused') seen.refused++;
        else seen.paid++;
        // (EXEC-2) taken back at most once, and the record says so only when the ledger does
        expect({ where, undone: paid.filter((x) => x.undone).length <= 1 }).toEqual({ where, undone: true });
        if (vc.execution.state === 'undone') {
          seen.undone++;
          expect({ where, ledgerUndone: paid.length === 1 && paid[0].undone === true }).toEqual({ where, ledgerUndone: true });
        }
        expect({ where, switchOn: switchAt.get(vc.dialogueId) }).toEqual({ where, switchOn: true });
        expect({ where, state: ['recorded', 'already', 'refused', 'undone'].includes(vc.execution.state) }).toEqual({ where, state: true });
        if (vc.execution.state === 'refused') expect({ where, refusedPaid: paid.length }).toEqual({ where, refusedPaid: 0 });
        else expect({ where, receipt: paid.length }).toEqual({ where, receipt: 1 });
        expect({ where, told: vc.execution.told }).toEqual({ where, told: 'yes' });
        // only what the confirmation showed
        if (paid.length) expect({ where, amount: paid[0].amountCents }).toEqual({ where, amount: vc.quote.amountCents });
      }
      // every payment belongs to a dialogue claimed with the switch on
      for (const p of allPayments()) expect({ where, of: switchAt.get(p.dialogueId) }).toEqual({ where, of: true });
    }
    // guard the guard: the sequences did record, refuse and rehearse
    expect(seen.paid).toBeGreaterThan(50);
    expect(seen.refused).toBeGreaterThan(5);
    expect(seen.rehearsals).toBeGreaterThan(50);
    expect(seen.undone).toBeGreaterThan(10);
  }, 240_000);
});

// ── A, H, I ─────────────────────────────────────────────────────────────────
describe('A: the switch in the settings request', () => {
  const req = (recordRentPayments) => ({
    realm: { _id: 'org-b' },
    user: { role: 'administrator' },
    body: { _id: 'org-b', name: 'ΔΟΚΙΜΗ', locale: 'el', currency: 'EUR', members: [], thirdParties: { telegram: { selected: true, recordRentPayments } } }
  });
  it.each([['true'], [1], [null], [{ $ne: false }]])('%p: 422, as `selected` is validated', async (v) => {
    await expect(realmManager.update(req(v), {})).rejects.toMatchObject({
      statusCode: 422,
      message: 'thirdParties.telegram.recordRentPayments must be a boolean'
    });
  });
  it.each([[true], [false], [undefined]])('%p passes this check', async (v) => {
    let err = null;
    try {
      await realmManager.update(req(v), { json() {}, status() { return this; } });
    } catch (e) {
      err = e;
    }
    expect(err?.message).not.toBe('thirdParties.telegram.recordRentPayments must be a boolean');
  });
  it('the schema and the type declare it', () => {
    const schema = fs.readFileSync(path.join(HERE, '../../../common/src/collections/realm.ts'), 'utf8');
    expect(schema).toMatch(/adminChatId: String,[\s\S]{0,300}recordRentPayments: Boolean/);
    const types = fs.readFileSync(path.join(HERE, '../../../../types/src/common/collections.ts'), 'utf8');
    expect(types).toMatch(/recordRentPayments\?: boolean;/);
  });
});

describe('H: the samples list shows the act\'s state, nothing else of it', () => {
  it('an executed command: `executionState`; the pending and the executing ones are not listed', async () => {
    const c = chat();
    await c.say(COMMAND);
    await tapLabel(c, 'Ναι');
    let body;
    await inboxManager.listVoiceSamples({ realm: { _id: 'org-b' } }, { json: (b) => (body = b) });
    expect(body.items).toHaveLength(1);
    expect(body.items[0].executionState).toBe('recorded');
    expect(JSON.stringify(body)).not.toMatch(/seal|attempt|figures|quote/);
    expect(body.stats).toMatchObject({ total: 1, validated: 1 });
  });
});

describe('I: a failed ending of a dialogue that has no record keeps the session in memory', () => {
  it('a rehearsal before its confirmation, the answer flips, the abandonment\'s write fails, the answer flips back: the retry goes on', async () => {
    setSwitch(false);
    const c = chat();
    expect(sent(await c.say('ενοίκιο Θήτα Δεκέμβριος'))[0]).toMatch(/^Ποιο είναι το ποσό/);
    expect(commands()).toEqual([]);
    setSwitch(true);
    store.failWhen.push({ when: (doc) => doc.kind === 'voiceCommand' && doc.status === 'abandoned', times: 1 });
    c.text('350');
    expect((await c.tick()).r.errors).toBe(1);
    setSwitch(false);
    expect(sent((await c.tick()).calls)).toEqual([REHEARSAL_CONFIRM('350,00')]);
    expect(VS.activeSession('org-b', Date.now())?.slots.amount?.value).toBe(350);
  });
});

describe('the texts are the order\'s and the order\'s only', () => {
  it('voicesession holds T3 to T12 character for character', () => {
    const src = fs.readFileSync(path.join(HERE, '../managers/voicesession.ts'), 'utf8');
    for (const t of [T5, T8, T10, '✓ Καταχωρήθηκε στα Ενοίκια', '✓ Η καταβολή αυτή έχει ήδη καταχωρηθεί.', T6, T12, T4_LAST]) {
      expect({ t, found: src.includes(t) }).toEqual({ t, found: true });
    }
    expect(VS.unknownText({ label: 'Λ', amountCents: 35000, term: 2026120100 })).toBe(
      `Δεν επιβεβαιώθηκε αν καταχωρήθηκε η καταβολή: Λ, ${eur('350,00')}, Δεκέμβριος 2026. Ελέγξτε τα Ενοίκια του μήνα.`
    );
  });
});

// ── EXEC-2: THE UNDO, through the scanner, the dialogue and the engine ─────────────
const UNDO_Q = ({ label = 'ΘΗΤΑ ΩΜΕΓΑΣ · Δ1', amount = '350,00', method = 'μεταφορά', after }) =>
  ['Να αναιρεθεί η καταβολή;', label, `${eur(amount)} · Δεκέμβριος 2026 · ${method} · 22/12/2026`, after].join('\n');
const UNDONE = ({ label = 'ΘΗΤΑ ΩΜΕΓΑΣ · Δ1', amount = '350,00', method = 'μεταφορά', now }) =>
  ['↩ Αναιρέθηκε η καταβολή', label, `${eur(amount)} · Δεκέμβριος 2026 · ${method} · 22/12/2026`, now].join('\n');
const U_OWES = (s) => `Μετά την αναίρεση: χρεωστικό υπόλοιπο ${eur(s)}`;
const U_CREDIT = (s) => `Μετά την αναίρεση: πιστωτικό υπόλοιπο ${eur(s)}`;
const U_ZERO = `Μετά την αναίρεση: υπόλοιπο ${eur('0,00')}`;
const NOW_OWES = (s) => `Χρεωστικό υπόλοιπο τώρα: ${eur(s)}`;
const U_KEPT = 'Η καταβολή έμεινε όπως ήταν.';
const U_LATE = 'Η αναίρεση από το bot γίνεται μέσα σε 24 ώρες από την καταχώρηση. Διορθώστε την καταβολή από τα Ενοίκια.';
const U_CHANGED = '✗ Δεν αναιρέθηκε: η καταβολή άλλαξε στα Ενοίκια. Διορθώστε την εκεί.';
const U_ALREADY = 'Η καταβολή έχει ήδη αναιρεθεί.';
const U_NONE = 'Δεν υπάρχει καταβολή του bot τις τελευταίες 24 ώρες.';
const U_FAILED = '✗ Δεν αναιρέθηκε: η εφαρμογή δεν μπόρεσε να αποθηκεύσει την αλλαγή. Δοκιμάστε ξανά.';
const UDATA = /^vu:([A-Za-z0-9_-]{8,48}):([uyn])$/;
const undone = (dialogueId) => paidBy(dialogueId).filter((r) => r.undone).length;
/** The bot's message (by id) as the chat shows it: its text and its buttons' labels and keys. */
const shown = (id) => {
  const m = tg.messages.get(id);
  return { text: m.text, buttons: m.buttons && m.buttons.flat().map((b) => [b.text, UDATA.exec(b.callback_data)?.[2] ?? b.callback_data]) };
};
/** The last message of the bot that carries the undo's buttons. */
const lastUndo = () => {
  const call = tg.calls.filter((x) => x.messageId && x.body.reply_markup?.inline_keyboard.flat().some((b) => UDATA.test(b.callback_data))).at(-1);
  const [b] = call.body.reply_markup.inline_keyboard.flat();
  return { id: call.messageId, nonce: UDATA.exec(b.callback_data)[1] };
};
async function recorded(c, { typed = false } = {}) {
  const conf = (await c.say(COMMAND)).find((x) => x.method === 'sendMessage');
  if (typed) await c.say('ναι');
  else await tapLabel(c, 'Ναι');
  const outcome = typed ? tg.calls.filter((x) => x.method === 'sendMessage' && x.messageId).at(-1).messageId : conf.messageId;
  expect(record().voiceCommand.execution).toMatchObject({ state: 'recorded', told: 'yes', outcomeMessageId: outcome });
  return { outcome, nonce: record().voiceCommand.nonce, dialogueId: record().voiceCommand.dialogueId };
}

describe('EXEC-2 must-hold 1, 3: «Αναίρεση» → the question → «Ναι, αναίρεση»: taken back, told', () => {
  it('the press: the question (a new message, two buttons), then the question becomes the outcome and «Αναίρεση» goes', async () => {
    const c = chat();
    const { outcome, nonce, dialogueId } = await recorded(c);
    expect(shown(outcome).buttons).toEqual([['Αναίρεση', 'u']]);
    let calls = await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    expect(said(calls)).toEqual([['answerCallbackQuery', null], ['sendMessage', UNDO_Q({ after: U_OWES('350,00') })]]);
    const q = lastUndo();
    expect(shown(q.id)).toEqual({ text: UNDO_Q({ after: U_OWES('350,00') }), buttons: [['Ναι, αναίρεση', 'y'], ['Όχι', 'n']] });
    calls = await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(said(calls)).toEqual([
      ['answerCallbackQuery', null],
      ['editMessageText', UNDONE({ now: NOW_OWES('350,00') })],
      ['editMessageReplyMarkup', outcome]
    ]);
    expect(shown(q.id)).toEqual({ text: UNDONE({ now: NOW_OWES('350,00') }), buttons: null });
    expect(shown(outcome).buttons).toBeNull();
    expect(undone(dialogueId)).toBe(1);
    expect(record().voiceCommand.execution).toMatchObject({ state: 'undone', undoActId: 'q3', undoMessageId: q.id, told: 'yes' });
  });

  it.each([
    ['owes', 50000, U_OWES('500,00')],
    ['zero', 0, U_ZERO],
    ['a credit', -10000, U_CREDIT('100,00')]
  ])('the question\'s last line: after the undo the month %s', async (_n, owed, after) => {
    tenantOf('p6').owedCents = owed;
    const c = chat();
    const { outcome, nonce } = await recorded(c);
    expect(sent(await c.tap(`vu:${nonce}:u`, { messageId: outcome }))).toEqual([UNDO_Q({ after })]);
  });

  it('«Όχι»: «Η καταβολή έμεινε όπως ήταν.», the question\'s buttons go, «Αναίρεση» stays; nothing written', async () => {
    const c = chat();
    const { outcome, nonce, dialogueId } = await recorded(c);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    const calls = await c.tap(`vu:${q.nonce}:n`, { messageId: q.id });
    expect(said(calls)).toEqual([['answerCallbackQuery', null], ['sendMessage', U_KEPT], ['editMessageReplyMarkup', q.id]]);
    expect(shown(outcome).buttons).toEqual([['Αναίρεση', 'u']]);
    expect(undone(dialogueId)).toBe(0);
    expect(ledger.calls).not.toContain('undo');
    expect(record().voiceCommand.execution.state).toBe('recorded');
  });

  it('a typed «ναι» recorded it: the NEW message carries «Αναίρεση» and loses it after the undo', async () => {
    const c = chat();
    const { outcome, nonce } = await recorded(c, { typed: true });
    expect(shown(outcome).buttons).toEqual([['Αναίρεση', 'u']]);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(shown(outcome).buttons).toBeNull();
    expect(shown(q.id).text).toBe(UNDONE({ now: NOW_OWES('350,00') }));
  });

  it('the switch turned off since: «Αναίρεση» still takes it back', async () => {
    const c = chat();
    const { outcome, nonce, dialogueId } = await recorded(c);
    setSwitch(false);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(undone(dialogueId)).toBe(1);
  });
});

describe('EXEC-2 must-hold 3: the refusals, each with its sentence; nothing written', () => {
  it('24 hours after the payment: at «Αναίρεση» and at «Ναι, αναίρεση»; «Αναίρεση» goes', async () => {
    const c = chat();
    const { outcome, nonce, dialogueId } = await recorded(c);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    paidBy(dialogueId)[0].at -= DAY;
    let calls = await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(said(calls)).toEqual([['answerCallbackQuery', null], ['sendMessage', U_LATE], ['editMessageReplyMarkup', q.id], ['editMessageReplyMarkup', outcome]]);
    expect(undone(dialogueId)).toBe(0);
    resetTelegram();
    tg.messages.set(outcome, { text: 'x', buttons: [[{ text: 'Αναίρεση', callback_data: `vu:${nonce}:u` }]] });
    calls = await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    expect(said(calls)).toEqual([['answerCallbackQuery', null], ['sendMessage', U_LATE], ['editMessageReplyMarkup', outcome]]);
    expect(record().voiceCommand.execution.state).toBe('recorded');
  });

  it('the payment changed in Rents: «✗ Δεν αναιρέθηκε: η καταβολή άλλαξε…»; at the yes the question\'s buttons go, «Αναίρεση» stays', async () => {
    const c = chat();
    const { outcome, nonce, dialogueId } = await recorded(c);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    ledger.changed.push(dialogueId);
    const calls = await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(said(calls)).toEqual([['answerCallbackQuery', null], ['sendMessage', U_CHANGED], ['editMessageReplyMarkup', q.id]]);
    expect(shown(outcome).buttons).toEqual([['Αναίρεση', 'u']]);
    expect(sent(await c.tap(`vu:${nonce}:u`, { messageId: outcome }))).toEqual([U_CHANGED]);
    expect(undone(dialogueId)).toBe(0);
  });

  it('already taken back: «Η καταβολή έχει ήδη αναιρεθεί.», «Αναίρεση» goes', async () => {
    const c = chat();
    const { outcome, nonce } = await recorded(c);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    tg.messages.get(outcome).buttons = [[{ text: 'Αναίρεση', callback_data: `vu:${nonce}:u` }]];
    const calls = await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    expect(said(calls)).toEqual([['answerCallbackQuery', null], ['sendMessage', U_ALREADY], ['editMessageReplyMarkup', outcome]]);
    expect(ledger.calls.filter((x) => x === 'undo')).toHaveLength(1);
  });

  it('«αναίρεση» with no bot payment in the last 24 hours: «Δεν υπάρχει καταβολή του bot τις τελευταίες 24 ώρες.»', async () => {
    const c = chat();
    expect(sent(await c.say('αναίρεση'))).toEqual([U_NONE]);
    await recorded(c);
    jest.setSystemTime(T0 + DAY + MIN);
    expect(sent(await c.say('Αναίρεση'))).toEqual([U_NONE]);
    expect(ledger.calls).not.toContain('undo');
  });

  it('the write could not be made: «✗ Δεν αναιρέθηκε: η εφαρμογή δεν μπόρεσε…», the question\'s buttons STAY; the next press takes it back', async () => {
    const c = chat();
    const { outcome, nonce, dialogueId } = await recorded(c);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    ledger.faults.undo.push('before');
    const calls = await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(said(calls)).toEqual([['answerCallbackQuery', null], ['sendMessage', U_FAILED]]);
    expect(shown(q.id).buttons).toEqual([['Ναι, αναίρεση', 'y'], ['Όχι', 'n']]);
    expect(undone(dialogueId)).toBe(0);
    await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(undone(dialogueId)).toBe(1);
    expect(shown(q.id).text).toBe(UNDONE({ now: NOW_OWES('350,00') }));
  });
});

describe('EXEC-2 (R2): the question is ONE decision, stored on the command', () => {
  it('«Όχι», then the old «Ναι, αναίρεση» (a second device, a late answer): refused, nothing written; a new question still undoes', async () => {
    const c = chat();
    const { outcome, nonce, dialogueId } = await recorded(c);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    await c.tap(`vu:${q.nonce}:n`, { messageId: q.id });
    // the same button's data sent again
    let calls = await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(answers(calls)).toEqual([REFUSED]);
    expect(calls.filter((x) => x.method === 'sendMessage')).toEqual([]);
    expect(ledger.calls).not.toContain('undo');
    expect(undone(dialogueId)).toBe(0);
    expect(answers(await c.tap(`vu:${q.nonce}:n`, { messageId: q.id }))).toEqual([REFUSED]);
    // a restart: the stored decision still decides
    VS._clearAll();
    expect(answers(await c.tap(`vu:${q.nonce}:y`, { messageId: q.id }))).toEqual([REFUSED]);
    expect(undone(dialogueId)).toBe(0);
    // «Αναίρεση» again: a new question, a new nonce, and its yes takes it back
    calls = await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q2 = lastUndo();
    expect(q2.nonce).not.toBe(q.nonce);
    await c.tap(`vu:${q2.nonce}:y`, { messageId: q2.id });
    expect(undone(dialogueId)).toBe(1);
    expect(shown(q2.id).text).toBe(UNDONE({ now: NOW_OWES('350,00') }));
  });

  it('«Αναίρεση» pressed again, or «αναίρεση» typed, while the question waits: no second question, no new text', async () => {
    const c = chat();
    const { outcome, nonce } = await recorded(c);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    const again = await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    expect(said(again)).toEqual([['answerCallbackQuery', null]]);
    expect(said(await c.say('αναίρεση'))).toEqual([]);
    expect(record().voiceCommand.execution.undoQuestion).toMatchObject({ nonce: q.nonce, state: 'open', messageId: q.id });
    // the open question answers
    await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(undone(record().voiceCommand.dialogueId)).toBe(1);
  });

  it('a question Telegram did not take is no question: «Αναίρεση» asks again', async () => {
    const c = chat();
    const { outcome, nonce } = await recorded(c);
    tg.failSend = 1;
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    expect(record().voiceCommand.execution.undoQuestion).toBeUndefined();
    expect(sent(await c.tap(`vu:${nonce}:u`, { messageId: outcome }))).toEqual([UNDO_Q({ after: U_OWES('350,00') })]);
  });
});

describe('EXEC-2 must-hold 4: replays — one removal, the outcome told', () => {
  it('the same press delivered again: the outcome again (not modified), one undo', async () => {
    const c = chat();
    const { outcome, nonce } = await recorded(c);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    const uid = c.st.nextId;
    await c.tap(`vu:${q.nonce}:y`, { messageId: q.id, id: 'q-same' });
    c.replayFrom(uid);
    const calls = (await c.tick()).calls;
    // the outcome told again: the edit is «not modified», «Αναίρεση» is taken off again (harmless)
    expect(said(calls)).toEqual([['answerCallbackQuery', null], ['editMessageReplyMarkup', outcome]]);
    expect(calls.filter((x) => x.method === 'editMessageText')).toHaveLength(1);
    expect(ledger.calls.filter((x) => x === 'undo')).toHaveLength(1);
    expect(shown(q.id).text).toBe(UNDONE({ now: NOW_OWES('350,00') }));
  });

  it('a second press (another id): «Η καταβολή έχει ήδη αναιρεθεί.», nothing more written', async () => {
    const c = chat();
    const { outcome, nonce, dialogueId } = await recorded(c);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(sent(await c.tap(`vu:${q.nonce}:y`, { messageId: q.id }))).toEqual([U_ALREADY]);
    expect(undone(dialogueId)).toBe(1);
    expect(ledger.calls.filter((x) => x === 'undo')).toHaveLength(1);
  });

  it('the ledger\'s write landed and its answer was lost: «could not», then the next press tells «↩ Αναιρέθηκε» (the first time it could be told)', async () => {
    const c = chat();
    const { outcome, nonce, dialogueId } = await recorded(c);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    ledger.faults.undo.push('after');
    expect(sent(await c.tap(`vu:${q.nonce}:y`, { messageId: q.id }))).toEqual([U_FAILED]);
    expect(undone(dialogueId)).toBe(1);
    await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(shown(q.id).text).toBe(UNDONE({ now: NOW_OWES('350,00') }));
    expect(undone(dialogueId)).toBe(1);
    expect(record().voiceCommand.execution.state).toBe('undone');
  });

  it('a restart between the write and the answer (the record\'s write fails): the update is retried, the outcome told once, one undo', async () => {
    const c = chat();
    const { outcome, nonce, dialogueId } = await recorded(c);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    store.failWhen.push({ when: (qq, u) => u?.$set?.['voiceCommand.execution.state'] === 'undone', times: 1 });
    c.press(`vu:${q.nonce}:y`, { messageId: q.id });
    expect((await c.tick()).r.errors).toBe(1);
    VS._clearAll();
    expect(undone(dialogueId)).toBe(1);
    expect(record().voiceCommand.execution.state).toBe('recorded');
    // the update comes again
    const calls = (await c.tick()).calls;
    expect(said(calls)).toEqual([['answerCallbackQuery', null], ['editMessageText', UNDONE({ now: NOW_OWES('350,00') })], ['editMessageReplyMarkup', outcome]]);
    expect(record().voiceCommand.execution.state).toBe('undone');
    expect(ledger.calls.filter((x) => x === 'undo')).toHaveLength(2);
    expect(undone(dialogueId)).toBe(1);
  });
});

describe('EXEC-2 must-hold 5, 7: «αναίρεση» typed; a payment recorded before this order', () => {
  it('the most recent bot payment of the last 24 hours; with two, the most recent; then the one before it', async () => {
    const c = chat();
    const first = await recorded(c);
    jest.setSystemTime(T0 + MIN);
    await c.say('ενοίκιο Κάππα 200 Δεκέμβριος επιταγή');
    await tapLabel(c, 'Ναι');
    const second = record().voiceCommand.dialogueId;
    let calls = await c.say('αναίρεση');
    expect(sent(calls)).toEqual([UNDO_Q({ label: 'ΚΑΠΠΑ ΜΑΡΙΑ · Δ2', amount: '200,00', method: 'επιταγή', after: U_OWES('350,00') })]);
    let q = lastUndo();
    await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(undone(second)).toBe(1);
    calls = await c.say('ΑΝΑΙΡΕΣΗ.');
    expect(sent(calls)).toEqual([UNDO_Q({ after: U_OWES('350,00') })]);
    q = lastUndo();
    await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    expect(undone(first.dialogueId)).toBe(1);
    expect(sent(await c.say('αναίρεση'))).toEqual([U_NONE]);
  });

  it('beside an open dialogue: answered, the dialogue and its buttons stay as they were', async () => {
    const c = chat();
    await recorded(c);
    await c.say('ενοίκιο Κάππα 200 Δεκέμβριος επιταγή');
    const conf = lastButtons();
    const pending = structuredClone(record());
    expect(sent(await c.say('αναίρεση'))[0]).toMatch(/^Να αναιρεθεί η καταβολή;/);
    expect(record()).toEqual(pending);
    expect(tg.messages.get(conf.id).buttons).not.toBeNull();
  });

  it('(R1) a payment recorded before this order (its receipt not named): «αναίρεση» → «η καταβολή άλλαξε», nothing written', async () => {
    const c = chat();
    const { outcome, dialogueId } = await recorded(c);
    // as the released code left it: no «Αναίρεση» on the message, no message noted, the receipt not named
    tg.messages.get(outcome).buttons = null;
    delete store.rows.find((r) => r.voiceCommand?.dialogueId === dialogueId).voiceCommand.execution.outcomeMessageId;
    delete paidBy(dialogueId)[0].named;
    expect(sent(await c.say('αναίρεση'))).toEqual([U_CHANGED]);
    expect(ledger.calls).not.toContain('undo');
    expect(undone(dialogueId)).toBe(0);
  });

  it('the commands list: «undone»', async () => {
    const c = chat();
    const { outcome, nonce } = await recorded(c);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    await c.tap(`vu:${q.nonce}:y`, { messageId: q.id });
    let body;
    await inboxManager.listVoiceSamples({ realm: { _id: 'org-b' } }, { json: (b) => (body = b) });
    expect(body.items[0].executionState).toBe('undone');
    expect(JSON.stringify(body)).not.toMatch(/undoActId|undoMessageId|outcomeMessageId|figures/);
  });
});

describe('EXEC-2 must-hold 6: WHO — the command\'s sender, in the command\'s chat', () => {
  it('another person\'s press on «Αναίρεση» or on «Ναι, αναίρεση»: refused as the act refuses, the buttons stay, nothing written', async () => {
    const c = chat();
    const { outcome, nonce, dialogueId } = await recorded(c);
    expect(answers(await c.tap(`vu:${nonce}:u`, { messageId: outcome, from: OTHER }))).toEqual([REFUSED]);
    expect(answers(await c.tap(`vu:${nonce}:u`, { messageId: outcome, from: null }))).toEqual([REFUSED]);
    expect(shown(outcome).buttons).toEqual([['Αναίρεση', 'u']]);
    await c.tap(`vu:${nonce}:u`, { messageId: outcome });
    const q = lastUndo();
    expect(answers(await c.tap(`vu:${q.nonce}:y`, { messageId: q.id, from: OTHER }))).toEqual([REFUSED]);
    expect(shown(q.id).buttons).toEqual([['Ναι, αναίρεση', 'y'], ['Όχι', 'n']]);
    expect(undone(dialogueId)).toBe(0);
    expect(ledger.calls).not.toContain('undo');
  });

  it('another person\'s «αναίρεση»: none of his; another chat: not answered by the scanner', async () => {
    const c = chat();
    const { dialogueId } = await recorded(c);
    expect(sent(await c.say('αναίρεση', OTHER))).toEqual([U_NONE]);
    expect(sent(await c.say('αναίρεση', null))).toEqual([U_NONE]);
    // the admin chat changed: the old chat's command is not this chat's
    c.st.realm.adminChatId = '778';
    tg.updates.push({ update_id: c.st.nextId++, message: { message_id: tg.seq++, date: Math.floor(Date.now() / 1000), chat: { id: 778 }, from: { id: SENDER }, text: 'αναίρεση' } });
    expect(sent((await c.tick()).calls)).toEqual([U_NONE]);
    expect(undone(dialogueId)).toBe(0);
  });

  it('an unknown nonce: refused, its buttons go', async () => {
    const c = chat();
    await recorded(c);
    const calls = await c.tap('vu:nonce-unknown:u', { messageId: 999 });
    expect(answers(calls)).toEqual([REFUSED]);
    expect(ledger.calls).not.toContain('previewUndo');
  });
});

describe('EXEC-2: the texts are the order\'s', () => {
  it('voicesession holds every sentence of the undo character for character', () => {
    const src = fs.readFileSync(path.join(HERE, '../managers/voicesession.ts'), 'utf8');
    for (const t of [U_KEPT, U_LATE, U_CHANGED, U_ALREADY, U_NONE, U_FAILED, 'Να αναιρεθεί η καταβολή;', '↩ Αναιρέθηκε η καταβολή', "'Αναίρεση'", "'Ναι, αναίρεση'"]) {
      expect({ t, found: src.includes(t) }).toEqual({ t, found: true });
    }
  });
});
