/* eslint-env node, jest */
/**
 * HARNESS Part A: the Telegram address is a setting of the deployment.
 *
 * Every Telegram address of the api (the scanner's seven calls, the inbox's download of an
 * original) and of the emailer (a message, a document) is built on `TELEGRAM_API_URL` when it
 * is set, else on https://api.telegram.org. The bot's token travels in the path of every one
 * of them, so a value is taken only when it is https, or plain http to this machine; anything
 * else is refused, logged once, and the default used.
 *
 * Driven through the REAL code and the REAL axios. Its requests are answered by a capturing
 * adapter (and the emailer's fetch by a capturing stand-in): nothing leaves the machine.
 * Must-hold 4 alone sends them on, to the fake Telegram (e2e-playwright/tools/
 * fake-telegram.mjs, a child process on 127.0.0.1), through the shared library's REAL logging
 * interceptors, and reads every line logged for the token. Tokens, chats and names are
 * invented.
 */
import { jest } from '@jest/globals';
import path from 'path';
import http from 'http';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.resolve(HERE, '../../../../e2e-playwright/tools/fake-telegram.mjs');
const THIS_FILE = fileURLToPath(import.meta.url);
// in the shape of a real token (<bot id>:<secret>), the shape the log redaction knows
const BOT = '7000:fake-bot-of-the-tests';
const SECRET = BOT.split(':')[1];
const DEFAULT = 'https://api.telegram.org';

// ── what the code sees ──────────────────────────────────────────────────────────────────
const lines = []; // every line logged, by the services' logger and the http interceptors
const logAs = (level) => (m) => lines.push([level, String(m)]);
const logger = { info: logAs('info'), warn: logAs('warn'), error: logAs('error'), debug: logAs('debug') };
const envValues = {}; // the service's environment config
const REALM = { _id: 'org-t', name: 'ΔΟΚΙΜΗ', thirdParties: { telegram: { selected: true, botToken: BOT, adminChatId: '501' } } };
const ITEM = { _id: '0000000000000000000000a1', realmId: 'org-t', kind: 'bill', telegramFileId: 'F2', sourceFileName: 'ΔΟΚΙΜΗ.pdf' };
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

// ── the capturing adapter: every request, as the full address axios would send ─────────────
const sent = [];
// and the options each was sent with (what decides where the request may go, and for how long)
const options = [];
const optionsOf = (c) => ({
  timeout: c.timeout,
  maxRedirects: 'maxRedirects' in c ? c.maxRedirects : 'absent',
  proxy: 'proxy' in c ? c.proxy : 'absent',
  responseType: c.responseType,
  maxContentLength: c.maxContentLength,
  maxBodyLength: c.maxBodyLength,
  signal: !!c.signal,
  contentType: c.headers?.['Content-Type'] ?? null,
  data: c.data ?? null
});
let axios;
let realAdapter;
const FILES = { F1: 'photos/file_1.jpg', F2: 'documents/file_2.pdf' };
async function capture(config) {
  sent.push(`${config.method.toUpperCase()} ${axios.getUri(config)}`);
  options.push(optionsOf(config));
  const url = config.url;
  const data = /\/file\/bot/.test(url)
    ? Buffer.from('%PDF')
    : /\/getUpdates$/.test(url)
      ? { ok: true, result: [] }
      : /\/getFile$/.test(url)
        ? { ok: true, result: { file_path: FILES[config.params.file_id], file_size: 4 } }
        : /\/sendMessage$/.test(url)
          ? { ok: true, result: { message_id: 5 } }
          : { ok: true, result: true };
  return { data, status: 200, statusText: 'OK', headers: {}, config, request: {} };
}
const realFetch = globalThis.fetch;
async function captureFetch(url, init = {}) {
  sent.push(`POST ${url}`);
  options.push({ fetch: Object.keys(init).sort(), method: init.method, redirect: init.redirect ?? null });
  return { status: 200, json: async () => ({ ok: true, result: { message_id: 6 } }) };
}

let scanner;
let inbox;
let emailer;
let telegramurl;

beforeAll(async () => {
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Realm: { find: () => new Query([]), findOne: () => new Query(REALM) },
      InboxItem: {
        find: () => new Query([]),
        findOne: () => new Query(ITEM),
        exists: async () => null,
        updateOne: async () => ({ matchedCount: 0 })
      },
      TelegramOffset: { findOne: () => new Query(null), updateOne: async () => ({ matchedCount: 1 }) },
      Tenant: { find: () => new Query([]) },
      Building: { find: () => new Query([]), findOne: () => new Query(null) },
      Property: { find: () => new Query([]) },
      Bill: { find: () => new Query([]) }
    },
    logger,
    ServiceError: class extends Error {},
    Crypto: { encrypt: (v) => v, decrypt: (v) => v },
    Service: { getInstance: () => ({ envConfig: { getValues: () => envValues } }) },
    Middlewares: {},
    OwnerStatement: { LOIPOI_LABEL: 'ΛΟΙΠΟΙ' },
    BuildingProjection: {},
    ShareBasis: {},
    BillTerm: { billTermFitsExpense: () => ({ fits: true }), computeChargeTerm: () => 2026120100 }
  }));
  // the shared library's own logger, which its http interceptors write to
  jest.unstable_mockModule('../../../common/src/utils/logger.js', () => ({ default: logger }));
  jest.unstable_mockModule('../managers/billmanager.js', () => ({ confirmBills: async () => ({}), takeChargeBack: async () => null }));
  jest.unstable_mockModule('../managers/billidentity.js', () => ({ findDuplicateBillByIdentity: async () => null, billIdentityKey: () => '', storedCopyOf: (key, stored) => (key ? stored.find((b) => b.identityKey === key) : undefined), sameBillDocument: () => false, storedIdentityOf: (b) => b?.identityKey || '' }));
  jest.unstable_mockModule('../managers/buildingmanager.js', () => ({ buildE9Preview: async () => ({}) }));
  jest.unstable_mockModule('../managers/pdfimportmanager.js', () => ({ classifyAgainstExisting: async () => ({}), extractTextFromPdf: async () => '' }));
  axios = (await import('axios')).default;
  realAdapter = axios.defaults.adapter;
  scanner = await import('../jobs/telegramInboxScanner.js');
  inbox = await import('../managers/inboxmanager.js');
  emailer = await import('../../../emailer/src/telegram.js');
  const httpInterceptors = (await import('../../../common/src/utils/httpinterceptors.js')).default;
  httpInterceptors();
});

beforeEach(() => {
  delete process.env.TELEGRAM_API_URL;
  delete envValues.TELEGRAM_API_URL;
  sent.length = 0;
  options.length = 0;
  lines.length = 0;
  axios.defaults.adapter = capture;
  globalThis.fetch = captureFetch;
});
afterAll(() => {
  axios.defaults.adapter = realAdapter;
  globalThis.fetch = realFetch;
  delete process.env.TELEGRAM_API_URL;
});

const telegramUrl = async () => {
  telegramurl ??= await import('../utils/telegramurl.js');
  return telegramurl;
};

/** Every Telegram call of the api and the emailer, once each. */
async function everyCall({ fileA = 'F1' } = {}) {
  const deps = scanner._defaultDeps();
  await deps.getUpdates(BOT, 1, 25).catch(() => {});
  await deps.downloadFile(BOT, fileA).catch(() => {});
  const id = await deps.sendReply(BOT, 501, 'ΔΟΚΙΜΗ');
  await deps.editReply(BOT, 501, id, 'ΔΟΚΙΜΗ ΑΛΦΑ');
  // a press on no pending command: refused — answered, its buttons removed
  await deps.handleVoiceCommand(
    { realmId: 'org-t', realmName: 'ΔΟΚΙΜΗ', botToken: BOT, adminChatId: '501' },
    { press: { id: 'cq-1', from: { id: 1 }, message: { message_id: 7, chat: { id: 501 } }, data: 'nothing' } }
  );
  await inbox.getOriginal({ realm: { _id: 'org-t' }, params: { id: ITEM._id } }, { setHeader() {}, send() {} }).catch(() => {});
  await emailer.sendTelegram('org-t', 'ΔΟΚΙΜΗ', '501').catch(() => {});
  await emailer.sendTelegramDocument('org-t', 'ΔΟΚΙΜΗ', THIS_FILE, '501').catch(() => {});
}

/** The addresses of everyCall, on `base`. */
const on = (base) => [
  `GET ${base}/bot${BOT}/getUpdates?offset=1&allowed_updates=[%22message%22,%22callback_query%22]&timeout=25`,
  `GET ${base}/bot${BOT}/getFile?file_id=F1`,
  `GET ${base}/file/bot${BOT}/photos/file_1.jpg`,
  `POST ${base}/bot${BOT}/sendMessage`,
  `POST ${base}/bot${BOT}/editMessageText`,
  `POST ${base}/bot${BOT}/answerCallbackQuery`,
  `POST ${base}/bot${BOT}/editMessageReplyMarkup`,
  `GET ${base}/bot${BOT}/getFile?file_id=F2`,
  `GET ${base}/file/bot${BOT}/documents/file_2.pdf`,
  `POST ${base}/bot${BOT}/sendMessage`,
  `POST ${base}/bot${BOT}/sendDocument`
];
// The options of those requests on `nas` (read from it, 23/12/2026): no redirect or proxy option.
const json = (o) => JSON.stringify(o);
const ax = (timeout, more = {}) => ({
  timeout,
  maxRedirects: 'absent',
  proxy: 'absent',
  responseType: undefined,
  maxContentLength: -1,
  maxBodyLength: -1,
  signal: false,
  contentType: null,
  data: null,
  ...more
});
const TODAY_OPTIONS = [
  ax(35000, { signal: true }),
  ax(15000),
  ax(60000, { responseType: 'arraybuffer', maxContentLength: 6291456 }),
  ax(15000, { contentType: 'application/json', data: json({ chat_id: 501, text: 'ΔΟΚΙΜΗ', disable_web_page_preview: true }) }),
  ax(15000, { contentType: 'application/json', data: json({ chat_id: 501, message_id: 5, text: 'ΔΟΚΙΜΗ ΑΛΦΑ', disable_web_page_preview: true }) }),
  ax(15000, { contentType: 'application/json', data: json({ callback_query_id: 'cq-1', text: 'Η εντολή αυτή δεν είναι πια ενεργή.' }) }),
  ax(15000, { contentType: 'application/json', data: json({ chat_id: 501, message_id: 7, reply_markup: { inline_keyboard: [] } }) }),
  ax(15000),
  ax(30000, { responseType: 'arraybuffer' }),
  ax(20000, { contentType: 'application/json', data: json({ chat_id: '501', text: 'ΔΟΚΙΜΗ', disable_web_page_preview: true }) }),
  { fetch: ['body', 'method', 'signal'], method: 'POST', redirect: null }
];
/** The same with a configured base: no redirect, no proxy (axios); a redirect is an error (fetch). */
const CONFIGURED_OPTIONS = TODAY_OPTIONS.map((o) =>
  o.fetch ? { fetch: ['body', 'method', 'redirect', 'signal'], method: 'POST', redirect: 'error' } : { ...o, maxRedirects: 0, proxy: false }
);
const refusals = () => lines.filter(([, m]) => /TELEGRAM_API_URL/.test(m));

// ── A4 / must-hold 1 ──────────────────────────────────────────────────────────────────────

describe('A4: with TELEGRAM_API_URL absent every request is what it was, character by character', () => {
  it('the seven calls of the scanner, the inbox download, the two of the emailer', async () => {
    await everyCall();
    expect(sent).toEqual([
      'GET https://api.telegram.org/bot7000:fake-bot-of-the-tests/getUpdates?offset=1&allowed_updates=[%22message%22,%22callback_query%22]&timeout=25',
      'GET https://api.telegram.org/bot7000:fake-bot-of-the-tests/getFile?file_id=F1',
      'GET https://api.telegram.org/file/bot7000:fake-bot-of-the-tests/photos/file_1.jpg',
      'POST https://api.telegram.org/bot7000:fake-bot-of-the-tests/sendMessage',
      'POST https://api.telegram.org/bot7000:fake-bot-of-the-tests/editMessageText',
      'POST https://api.telegram.org/bot7000:fake-bot-of-the-tests/answerCallbackQuery',
      'POST https://api.telegram.org/bot7000:fake-bot-of-the-tests/editMessageReplyMarkup',
      'GET https://api.telegram.org/bot7000:fake-bot-of-the-tests/getFile?file_id=F2',
      'GET https://api.telegram.org/file/bot7000:fake-bot-of-the-tests/documents/file_2.pdf',
      'POST https://api.telegram.org/bot7000:fake-bot-of-the-tests/sendMessage',
      'POST https://api.telegram.org/bot7000:fake-bot-of-the-tests/sendDocument'
    ]);
    expect(refusals()).toEqual([]);
    expect(options).toEqual(TODAY_OPTIONS);
  });
});

// ── A1: one place builds every address ─────────────────────────────────────────────────────

describe('A1: set, every address is built on it', () => {
  it('from the environment: all eleven requests go to the fake, the rest of each address unchanged', async () => {
    process.env.TELEGRAM_API_URL = 'http://127.0.0.1:9999';
    await everyCall();
    expect(sent).toEqual(on('http://127.0.0.1:9999'));
    expect(options).toEqual(CONFIGURED_OPTIONS);
    expect(refusals()).toEqual([]);
  });

  it('from the service\'s environment config, before the environment', async () => {
    envValues.TELEGRAM_API_URL = 'https://example.org';
    process.env.TELEGRAM_API_URL = 'http://127.0.0.1:9999';
    await everyCall();
    expect(sent).toEqual(on('https://example.org'));
    expect(options).toEqual(CONFIGURED_OPTIONS);
  });

  it('a trailing slash is ignored', async () => {
    process.env.TELEGRAM_API_URL = 'http://localhost:8941/';
    await everyCall();
    expect(sent).toEqual(on('http://localhost:8941'));
  });
});

// ── A2 / must-hold 3: safe by construction ───────────────────────────────────────────────────

const REFUSED = [
  ['plain http to another host', 'http://example.org'],
  ['ftp', 'ftp://example.org'],
  ['ftp to this machine', 'ftp://127.0.0.1:9999'],
  ['an empty text', ''],
  ['a path and a query', 'https://example.org/x?y=1'],
  ['a path', 'https://example.org/telegram'],
  ['a query', 'https://example.org?y=1'],
  ['a fragment', 'https://example.org#y'],
  ['credentials', 'https://someone:pw@example.org'],
  ['a host that only begins like this machine', 'http://localhost.example.org'],
  ['another loopback address', 'http://127.0.0.2:9999'],
  ['not an address', 'api.telegram.org'],
  ['spaces', 'not an address'],
  ['a look-alike of Telegram (a Cyrillic а)', 'https://api.telegr\u0430m.org'],
  ['its punycode', 'https://api.xn--telegrm-7fg.org'],
  ['a punycode host', 'https://xn--80ak6aa92e.com'],
  ['a full-width localhost', 'http://\uff4c\uff4f\uff43\uff41\uff4c\uff48\uff4f\uff53\uff54:8941'],
  ['ideographic full stops', 'http://127\u30020\u30020\u30021:8941']
];
const TAKEN = [
  ['http://127.0.0.1:9999', 'http://127.0.0.1:9999'],
  ['https://example.org', 'https://example.org'],
  ['https://example.org/', 'https://example.org'],
  ['http://localhost:8941', 'http://localhost:8941'],
  ['http://[::1]:8941', 'http://[::1]:8941'],
  ['https://example.org:8443', 'https://example.org:8443'],
  ['HTTPS://EXAMPLE.ORG', 'https://example.org']
];

describe('A2 / must-hold 3: only https, or http to this machine, is taken', () => {
  it.each(REFUSED)('%s (%j) → the default is used, and ONE line is logged', async (_n, value) => {
    process.env.TELEGRAM_API_URL = value;
    const { telegramApiBase } = await telegramUrl();
    expect(telegramApiBase()).toBe(DEFAULT);
    // one line per service, whatever the number of calls: an error naming the setting and the
    // default (the api's here; the emailer, a service of its own, decides at its first call)
    const line = ['error', expect.stringMatching(/^telegram: TELEGRAM_API_URL refused .*: using https:\/\/api\.telegram\.org$/)];
    expect(refusals()).toEqual([line]);
    await everyCall();
    await everyCall();
    expect(sent).toEqual([...on(DEFAULT), ...on(DEFAULT)]);
    expect(options).toEqual([...TODAY_OPTIONS, ...TODAY_OPTIONS]);
    expect(refusals()).toEqual([line, line]);
  });

  it.each(TAKEN)('%j is taken, as %j', async (value, base) => {
    process.env.TELEGRAM_API_URL = value;
    const { telegramApiBase } = await telegramUrl();
    expect(telegramApiBase()).toBe(base);
    await everyCall();
    expect(sent).toEqual(on(base));
    expect(refusals()).toEqual([]);
  });

  it('the refusal is logged when the poller starts, before its first request', async () => {
    process.env.TELEGRAM_API_URL = 'http://example.net:8941';
    scanner.startTelegramInboxCron();
    const atStart = refusals();
    scanner.stopTelegramInboxCron();
    await new Promise((r) => setTimeout(r, 50)); // the first pass (no organisation) ends
    expect(atStart).toEqual([['error', expect.stringMatching(/^telegram: TELEGRAM_API_URL refused/)]]);
    expect(refusals()).toHaveLength(1);
  });

  it('the refused value itself is not repeated in the log (it may carry credentials)', async () => {
    process.env.TELEGRAM_API_URL = 'https://someone:pw-of-the-tests@example.org/x';
    const { telegramApiBase } = await telegramUrl();
    telegramApiBase();
    expect(refusals()).toHaveLength(1);
    expect(lines.some(([, m]) => m.includes('pw-of-the-tests'))).toBe(false);
  });
});

// ── H1: the token stays on the configured origin ─────────────────────────────────────────────

/** A server on this machine; `hits` holds the address of every request it received. */
async function localServer(handle) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    req.resume();
    req.on('end', () => handle(req, res));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    hits,
    close: () =>
      new Promise((r) => {
        server.closeAllConnections();
        server.close(r);
      })
  };
}
/** Answers as Telegram would (the requests of everyCall succeed). */
function telegramLike(req, res) {
  const path = req.url.split('?')[0];
  if (/^\/file\/bot/.test(path)) {
    res.writeHead(200, { 'content-type': 'application/octet-stream' });
    return res.end('%PDF');
  }
  const result = /\/getUpdates$/.test(path)
    ? []
    : /\/getFile$/.test(path)
      ? { file_path: 'photos/file_1.jpg', file_size: 4 }
      : /\/(sendMessage|sendDocument)$/.test(path)
        ? { message_id: 5 }
        : true;
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ ok: true, result }));
}
/** The real adapter and the real fetch, and nothing reached but `base` (the redirect aside). */
let guard = null;
function onlyTo(base) {
  axios.defaults.adapter = realAdapter;
  guard = axios.interceptors.request.use((c) => {
    if (!axios.getUri(c).startsWith(`${base}/`)) throw new Error(`refused: ${axios.getUri(c)} is not ${base}`);
    return c;
  });
  globalThis.fetch = (url, init) => {
    if (!String(url).startsWith(`${base}/`)) throw new Error(`refused: ${url} is not ${base}`);
    return realFetch(url, init);
  };
}
const PROXY_VARS = ['http_proxy', 'HTTP_PROXY', 'https_proxy', 'HTTPS_PROXY', 'no_proxy', 'NO_PROXY'];

describe('H1: with a configured base, no request follows a redirect or goes through a proxy', () => {
  const servers = [];
  const saved = {};
  beforeEach(() => PROXY_VARS.forEach((k) => (saved[k] = process.env[k])));
  afterEach(async () => {
    if (guard !== null) axios.interceptors.request.eject(guard);
    guard = null;
    for (const k of PROXY_VARS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    await Promise.all(servers.splice(0).map((x) => x.close()));
  });

  it('a 307 to another host: that host receives nothing (axios and the emailer\'s fetch)', async () => {
    const other = await localServer(telegramLike);
    const base = await localServer((req, res) => {
      res.writeHead(307, { location: `${other.url}${req.url}` });
      res.end();
    });
    servers.push(other, base);
    process.env.TELEGRAM_API_URL = base.url;
    onlyTo(base.url);
    await everyCall();
    expect(base.hits.map((h) => h.split('?')[0].split('/').pop())).toEqual([
      'getUpdates',
      'getFile',
      'sendMessage',
      'sendMessage', // the edit of no message is a new one
      'answerCallbackQuery',
      'editMessageReplyMarkup',
      'getFile',
      'sendMessage',
      'sendDocument'
    ]);
    expect(other.hits).toEqual([]);
    // the redirect is real: followed by a request that is not Telegram's
    await realFetch(`${base.url}/not-telegram`);
    expect(other.hits).toEqual(['/not-telegram']);
  });

  it('http_proxy set: the proxy receives nothing (axios; Node 20\'s fetch reads no proxy variable)', async () => {
    const proxy = await localServer((req, res) => {
      res.writeHead(502);
      res.end();
    });
    const base = await localServer(telegramLike);
    servers.push(proxy, base);
    PROXY_VARS.forEach((k) => delete process.env[k]);
    process.env.http_proxy = process.env.HTTP_PROXY = proxy.url;
    process.env.TELEGRAM_API_URL = base.url;
    onlyTo(base.url);
    await everyCall();
    expect(base.hits.length).toBe(11);
    expect(proxy.hits).toEqual([]);
    // the variable is live: a request that is not Telegram's goes through the proxy
    await axios.get(`${base.url}/not-telegram`).catch(() => {});
    expect(proxy.hits).toEqual([`${base.url}/not-telegram`]);
  });
});

// ── H3: no token in any error text — by value, not by shape ─────────────────────────────────

const REF = 'reference 42:abcdefghijklmnopqrstuvwxyz failed'; // the shape of a token, not this one
describe('H3 must-hold 1: unset, a text that does not hold the request\'s token is what nas writes', () => {
  it('every Telegram line of the api and the emailer, and both thrown texts, character for character', async () => {
    const failure = (config) =>
      Object.assign(new Error(REF), { config, response: { status: 400, data: { ok: false, error_code: 400, description: REF } } });
    axios.defaults.adapter = async (config) => {
      throw failure(config);
    };
    globalThis.fetch = async () => ({ status: 400, json: async () => ({ ok: false, error_code: 400, description: REF }) });
    const deps = scanner._defaultDeps();
    const realm = { realmId: 'org-t', realmName: 'ΔΟΚΙΜΗ', botToken: BOT, adminChatId: '501' };
    await deps.sendReply(BOT, 501, 'ΔΟΚΙΜΗ');
    await deps.editReply(BOT, 501, 5, 'ΔΟΚΙΜΗ');
    await deps.handleVoiceCommand(realm, { press: { id: 'cq-1', from: { id: 1 }, message: { message_id: 7, chat: { id: 501 } }, data: 'nothing' } });
    const pass = { findTelegramRealms: async () => [realm], getOffset: async () => 0, setOffset: async () => {} };
    await scanner.scanTelegramInbox(pass);
    const photo = { update_id: 9, message: { message_id: 12, chat: { id: 501 }, from: { id: 1 }, photo: [{ file_id: 'F1' }] } };
    await scanner.scanTelegramInbox({ ...pass, hasInboxItem: async () => false, getUpdates: async () => [photo] });
    scanner._clearRetries();
    const thrown = [];
    await emailer.sendTelegram('org-t', 'ΔΟΚΙΜΗ', '501').catch((e) => thrown.push(e.message));
    await emailer.sendTelegramDocument('org-t', 'ΔΟΚΙΜΗ', THIS_FILE, '501').catch((e) => thrown.push(e.message));
    // what `nas` writes (this test passes on its three files unchanged)
    expect(lines.filter(([, m]) => /^(telegram-inbox:|Telegram )/.test(m))).toEqual([
      ['warn', `telegram-inbox: reply failed: ${REF}`],
      ['warn', `telegram-inbox: edit of message 5 failed, sending a new one: ${REF}`],
      ['warn', `telegram-inbox: reply failed: ${REF}`],
      ['warn', `telegram-inbox: press cq-1 not answered: ${REF}`],
      ['warn', `telegram-inbox: buttons of message 7 not removed: ${REF}`],
      ['error', `telegram-inbox: realm org-t poll failed: ${REF}`],
      ['error', `telegram-inbox: update 9 (realm org-t) failed (attempt 1/5): ${REF}`],
      ['warn', 'telegram-inbox: realm org-t received 1 update(s) but its stored offset stayed at 0 — pausing as after an error'],
      ['error', `Telegram to 501 failed: ${REF}`],
      ['error', `Telegram document to 501 failed: ${REF}`]
    ]);
    expect(thrown).toEqual([`Telegram failed: ${REF}`, `Telegram failed: ${REF}`]);
  });
});

describe('H3: a Telegram error text is logged and thrown without the token', () => {
  const servers = [];
  afterEach(async () => {
    if (guard !== null) axios.interceptors.request.eject(guard);
    guard = null;
    await Promise.all(servers.splice(0).map((x) => x.close()));
  });

  it.each([
    ['the request\'s path', (path) => `Bad Request: no chat for POST ${path}`],
    ['the bare token', () => `Bad Request: the token ${BOT} is not allowed here`],
    ['the token URL-encoded (%3A)', () => `Bad Request: ${BOT.replace(':', '%3A')}`],
    ['the token URL-encoded (%3a)', () => `Bad Request: ${BOT.replace(':', '%3a')}`],
    ['the secret alone', () => `Bad Request: secret ${SECRET} refused`],
    ['the token twice', () => `Bad Request: ${BOT} and again ${BOT}`],
    ['the token inside JSON', (path) => JSON.stringify({ token: BOT, path })]
  ])('the emailer, a 400 whose description holds %s: neither the log nor the thrown message holds it', async (_n, describe) => {
    const base = await localServer((req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error_code: 400, description: describe(req.url) }));
    });
    servers.push(base);
    process.env.TELEGRAM_API_URL = base.url;
    onlyTo(base.url);
    const thrown = [];
    await emailer.sendTelegram('org-t', 'ΔΟΚΙΜΗ', '501').catch((e) => thrown.push(e.message));
    await emailer.sendTelegramDocument('org-t', 'ΔΟΚΙΜΗ', THIS_FILE, '501').catch((e) => thrown.push(e.message));
    expect(base.hits).toHaveLength(2);
    expect(thrown).toHaveLength(2);
    const logged = lines.filter(([, m]) => /^Telegram (document )?to 501 failed/.test(m)).map(([, m]) => m);
    expect(logged).toHaveLength(2);
    for (const text of [...thrown, ...logged]) {
      expect(text).not.toContain(SECRET);
      // the whole token is one «<redacted>»: no bot id is left beside it, plain or encoded
      expect(text).not.toMatch(/7000(:|%3A|%3a)/);
      expect(text).toMatch(/<redacted>/);
    }
  });

  it('a token echoed as message_id: the emailer\'s two success lines do not hold it', async () => {
    const base = await localServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: { message_id: req.url.endsWith('/sendDocument') ? SECRET : BOT } }));
    });
    servers.push(base);
    process.env.TELEGRAM_API_URL = base.url;
    onlyTo(base.url);
    await emailer.sendTelegram('org-t', 'ΔΟΚΙΜΗ', '501');
    await emailer.sendTelegramDocument('org-t', 'ΔΟΚΙΜΗ', THIS_FILE, '501');
    expect(lines.filter(([, m]) => /^Telegram (document )?sent to 501/.test(m))).toEqual([
      ['info', 'Telegram sent to 501: <redacted>'],
      ['info', 'Telegram document sent to 501: <redacted>']
    ]);
  });

  it('a description that is not a text (its conversion throws): logged and thrown as «(unreadable)»', async () => {
    const base = await localServer((req, res) => {
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error_code: 400, description: { toString: 1, valueOf: 1 } }));
    });
    servers.push(base);
    process.env.TELEGRAM_API_URL = base.url;
    onlyTo(base.url);
    const thrown = [];
    await emailer.sendTelegram('org-t', 'ΔΟΚΙΜΗ', '501').catch((e) => thrown.push(e.message));
    await emailer.sendTelegramDocument('org-t', 'ΔΟΚΙΜΗ', THIS_FILE, '501').catch((e) => thrown.push(e.message));
    expect(thrown).toEqual(['Telegram failed: (unreadable)', 'Telegram failed: (unreadable)']);
    expect(lines.filter(([, m]) => /^Telegram (document )?to 501 failed/.test(m))).toEqual([
      ['error', 'Telegram to 501 failed: (unreadable)'],
      ['error', 'Telegram document to 501 failed: (unreadable)']
    ]);
  });

  it('the scanner\'s lines that print what the server answered: a callback id, a file_id, a message id', async () => {
    axios.defaults.adapter = async (config) => {
      if (/\/getFile$/.test(config.url)) {
        return { data: { ok: true, result: { file_path: 'photos/x.jpg', file_size: 7_000_000 } }, status: 200, statusText: 'OK', headers: {}, config };
      }
      throw Object.assign(new Error('Request failed with status code 400'), { config });
    };
    const deps = scanner._defaultDeps();
    const realm = { realmId: 'org-t', realmName: 'ΔΟΚΙΜΗ', botToken: BOT, adminChatId: '501' };
    await deps.handleVoiceCommand(realm, { press: { id: `q-${BOT}`, from: { id: 1 }, message: { message_id: 7, chat: { id: 501 } }, data: 'nothing' } });
    await deps.downloadFile(BOT, `F-${SECRET}`);
    await deps.editReply(BOT, 501, BOT, 'ΔΟΚΙΜΗ');
    const api = lines.filter(([, m]) => m.startsWith('telegram-inbox:')).map(([, m]) => m);
    expect(api).toEqual([
      'telegram-inbox: press q-<redacted> not answered: Request failed with status code 400',
      'telegram-inbox: buttons of message 7 not removed: Request failed with status code 400',
      'telegram-inbox: file F-<redacted> too big (7000000 bytes) — skipped',
      'telegram-inbox: edit of message <redacted> failed, sending a new one: Request failed with status code 400',
      'telegram-inbox: reply failed: Request failed with status code 400'
    ]);
  });

  it('the api\'s Telegram lines: an error whose text holds the address is logged without the token', async () => {
    // a client whose error names the address it failed to reach (node-fetch's do)
    axios.defaults.adapter = async (config) => {
      throw Object.assign(new Error(`request to ${axios.getUri(config)} failed, reason: socket hang up`), { config });
    };
    const deps = scanner._defaultDeps();
    const realm = { realmId: 'org-t', realmName: 'ΔΟΚΙΜΗ', botToken: BOT, adminChatId: '501' };
    await deps.sendReply(BOT, 501, 'ΔΟΚΙΜΗ'); // reply failed
    await deps.editReply(BOT, 501, 5, 'ΔΟΚΙΜΗ'); // edit failed, then reply failed
    await deps.handleVoiceCommand(realm, { press: { id: 'cq-1', from: { id: 1 }, message: { message_id: 7, chat: { id: 501 } }, data: 'nothing' } });
    const pass = { findTelegramRealms: async () => [realm], getOffset: async () => 0, setOffset: async () => {} };
    await scanner.scanTelegramInbox(pass); // poll failed
    const photo = { update_id: 9, message: { message_id: 12, chat: { id: 501 }, from: { id: 1 }, photo: [{ file_id: 'F1' }] } };
    await scanner.scanTelegramInbox({ ...pass, hasInboxItem: async () => false, getUpdates: async () => [photo] }); // update failed (the download)
    scanner._clearRetries();
    const api = lines.filter(([, m]) => m.startsWith('telegram-inbox:')).map(([, m]) => m);
    expect(api.filter((m) => m.includes('/bot<redacted>/'))).toHaveLength(7);
    expect(api.filter((m) => m.includes(SECRET))).toEqual([]);
  });
});

// ── must-hold 4: the token in no log line, with the fake as the base ────────────────────────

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

describe('must-hold 4: with the fake as the base, the token is in no log line', () => {
  let fake;
  beforeAll(async () => {
    fake = await startFake();
  });
  afterAll(() => fake?.child.kill('SIGTERM'));
  afterEach(() => {
    if (guard !== null) axios.interceptors.request.eject(guard);
    guard = null;
  });

  it('every request reaches the fake; each is logged as /bot<redacted>/; no line holds the token', async () => {
    process.env.TELEGRAM_API_URL = fake.url;
    axios.defaults.adapter = realAdapter;
    // nothing but the fake may be reached, whatever the code under test does
    guard = axios.interceptors.request.use((c) => {
      if (!axios.getUri(c).startsWith(`${fake.url}/`)) throw new Error(`refused: ${axios.getUri(c)} is not the fake`);
      return c;
    });
    globalThis.fetch = (url, init) => {
      if (!String(url).startsWith(`${fake.url}/`)) throw new Error(`refused: ${url} is not the fake`);
      return realFetch(url, init);
    };
    const ctl = async (what, body) =>
      (await realFetch(`${fake.url}/_control/${what}`, { method: 'POST', body: JSON.stringify(body) })).json();
    // the files the two downloads ask for exist on the fake
    const photo = await ctl('photo', { chatId: 501, bytesBase64: Buffer.from('jpg').toString('base64') });
    const doc = await ctl('document', { chatId: 501, bytesBase64: Buffer.from('%PDF').toString('base64'), fileName: 'ΔΟΚΙΜΗ.pdf' });
    ITEM.telegramFileId = doc.fileId;
    try {
      await everyCall({ fileA: photo.fileId });
    } finally {
      ITEM.telegramFileId = 'F2';
    }

    const port = fake.url.split(':').pop();
    const requests = lines
      .filter(([level, m]) => level === 'info' && /^(GET|POST) \S+$/.test(m))
      .map(([, m]) => m.replace(port, 'P'));
    expect(requests).toEqual([
      'GET http://127.0.0.1:P/bot<redacted>/getUpdates',
      'GET http://127.0.0.1:P/bot<redacted>/getFile',
      'GET http://127.0.0.1:P/file/bot<redacted>/photos/file_1.jpg',
      'POST http://127.0.0.1:P/bot<redacted>/sendMessage',
      'POST http://127.0.0.1:P/bot<redacted>/editMessageText',
      'POST http://127.0.0.1:P/bot<redacted>/answerCallbackQuery',
      'POST http://127.0.0.1:P/bot<redacted>/editMessageReplyMarkup',
      'GET http://127.0.0.1:P/bot<redacted>/getFile',
      'GET http://127.0.0.1:P/file/bot<redacted>/documents/file_2.pdf',
      'POST http://127.0.0.1:P/bot<redacted>/sendMessage'
    ]);
    // they reached the fake: the bot's two messages and the edit are in its outbox
    const { outbox } = await ctl('outbox', {});
    expect(outbox.map((x) => x.method)).toEqual(['sendMessage', 'editMessageText', 'sendMessage']);
    expect(lines.length).toBeGreaterThan(requests.length);
    expect(lines.filter(([, m]) => m.includes(SECRET))).toEqual([]);
  });
});
