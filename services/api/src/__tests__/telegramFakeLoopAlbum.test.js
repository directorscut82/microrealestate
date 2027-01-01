/* eslint-env node, jest */
/**
 * (ALBUM-1 must hold 15) The REAL scanner loop against the repository's fake Telegram, in the form of
 * telegramFakeLoop.test.js: an album of a bill and its plain back is ONE row and ONE message (today's
 * ack, edited once to W1, then into today's outcome); a single photo beside it is read as today.
 *
 * startTelegramInboxCron with the real axios and the real Telegram wiring; Telegram is
 * e2e-playwright/tools/fake-telegram.mjs (its control `album`), a child process on 127.0.0.1.
 * The database is the InboxItem stand-in of fixtures/albumStandIn.js. The reader hands back what
 * it read of the INVENTED pages (fixtures/albumReads.json): the real parsers and the real second
 * reader read each photo on its own. Nothing else is reached. Every name and figure is invented.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { makeInboxStandIn } from './fixtures/albumStandIn.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE = path.resolve(HERE, '../../../../e2e-playwright/tools/fake-telegram.mjs');
const READS = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures/albumReads.json'), 'utf8'));
const BOT = '7003:fake-bot-of-the-album';
const SECRET = BOT.split(':')[1];
const CHAT = 777;
const ORG = 'org-album';
const NB = '\u00a0';
const ACK_PHOTO = 'Ελήφθη η φωτογραφία — τη διαβάζω τώρα…';
const W1 = 'Ελήφθησαν 2 φωτογραφίες. Τις διαβάζω ως έναν λογαριασμό…';
// the bill's outcome, and its second line: the plain back stayed with it (the owner's words, 02/01/2027)
const ALBUM_OUTCOME = `Ελήφθη ο λογαριασμός (85,30${NB}€) — εκκρεμεί επιβεβαίωση στις ειδοποιήσεις της εφαρμογής.
1 φωτογραφία χωρίς στοιχεία λογαριασμού φυλάχτηκε ως σελίδα του. Αν ήταν άλλος λογαριασμός, στείλτε την ξανά μόνη της.`;

const db = { realms: [], offsets: {} };
const InboxItem = makeInboxStandIn();
const lines = [];
const logAs = (level) => (m) => lines.push([level, String(m)]);
const logger = { info: logAs('info'), warn: logAs('warn'), error: logAs('error'), debug: logAs('debug') };
const q = (rows, one) => ({ lean: async () => (one ? rows[0] ?? null : rows), limit() { return this; }, sort() { return this; }, select() { return this; } });

const readOf = (buf) => {
  const r = READS[String(buf).replace(/^page:/, '')];
  if (!r) throw new Error('no stored reading of this picture');
  return { text: r.text, layout: r.layout };
};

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
const b64 = (name) => Buffer.from(`page:${name}`).toString('base64');

let scanner;
const requested = [];
beforeAll(async () => {
  fake = await startFake();
  process.env.TELEGRAM_API_URL = fake.url;
  const BillTerm = await import('../../../common/src/utils/billterm.js');
  jest.unstable_mockModule('../managers/billparser/ocr.js', () => ({
    ocrImage: async (buf) => readOf(buf).text,
    ocrImageLines: async (buf) => readOf(buf),
    rasterizePdfToImages: async () => [],
    ocrImageWithBoxes: async () => ({ lines: [], origWidth: 0, origHeight: 0 }),
    recropAndOcr: async () => ''
  }));
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Realm: { find: () => q(db.realms), findOne: (f) => q(db.realms.filter((r) => r._id === f._id), true) },
      TelegramOffset: {
        findOne: ({ realmId }) => q(db.offsets[realmId] != null ? [{ lastUpdateId: db.offsets[realmId] }] : [], true),
        updateOne: async ({ realmId }, { $set }) => {
          db.offsets[realmId] = $set.lastUpdateId;
          return { matchedCount: 1 };
        }
      },
      InboxItem,
      Tenant: { find: () => q([]) },
      Building: { find: () => q([]), findOne: () => q([], true) },
      Property: { find: () => q([]) },
      Bill: { find: () => q([]) }
    },
    logger,
    ServiceError: class extends Error {},
    Crypto: { encrypt: (v) => v, decrypt: (v) => v },
    Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) },
    Middlewares: {},
    OwnerStatement: { LOIPOI_LABEL: 'ΛΟΙΠΟΙ' },
    BuildingProjection: {},
    ShareBasis: {},
    BillTerm
  }));
  jest.unstable_mockModule('../../../common/src/utils/logger.js', () => ({ default: logger }));
  const axios = (await import('axios')).default;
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
  scanner?._setAlbumQuietMs?.();
  delete process.env.TELEGRAM_API_URL;
  fake?.child.kill('SIGTERM');
});

describe('ALBUM-1 must hold 15: the real loop, an album and a single photo, through the fake Telegram', () => {
  it('a bill and its plain back sent together → ONE row, ONE message (ack → W1 → the outcome); a single photo as today', async () => {
    db.realms = [{ _id: ORG, name: 'ΔΟΚΙΜΗ', thirdParties: { telegram: { selected: true, botToken: BOT, adminChatId: String(CHAT) } } }];
    scanner._setAlbumQuietMs?.(400);
    scanner.startTelegramInboxCron();
    await until(async () => (await control('status')).polls === 1, 'the loop holds a long poll open');

    const album = await control('album', {
      chatId: CHAT,
      fromId: 1,
      items: [
        { kind: 'photo', bytesBase64: b64('K-deh-front') },
        { kind: 'photo', bytesBase64: b64('back-deh-plain') }
      ]
    });
    expect(album.ok).toBe(true);
    const ack = album.messageIds[1] + 1;
    await until(async () => (await chat()).some((m) => m.messageId === ack && m.text === ALBUM_OUTCOME), 'the album\u2019s outcome');
    await until(async () => InboxItem.docs.every((r) => r.status === 'pending'), 'the row finished');

    const single = await control('photo', { chatId: CHAT, fromId: 1, bytesBase64: b64('E-deh-full') });
    const singleOutcome = `Ελήφθη ο λογαριασμός (64,30${NB}€) — εκκρεμεί επιβεβαίωση στις ειδοποιήσεις της εφαρμογής.`;
    await until(async () => (await chat()).some((m) => m.text === singleOutcome), 'the single photo\u2019s outcome');
    await until(async () => InboxItem.docs.length === 2 && InboxItem.docs.every((r) => r.status === 'pending'), 'its row');
    await until(async () => (await control('status')).polls === 1, 'the next long poll');
    const errors = lines.filter(([level]) => level === 'error');
    scanner.stopTelegramInboxCron();

    // the chat as the person reads it: the album's two photos, ONE message of the bot; the single photo and its answer
    expect((await chat()).map((m) => [m.messageId, m.who, m.text])).toEqual([
      [album.messageIds[0], 'user', null],
      [album.messageIds[1], 'user', null],
      [ack, 'bot', ALBUM_OUTCOME],
      [single.messageId, 'user', null],
      [single.messageId + 1, 'bot', singleOutcome]
    ]);
    // what the bot sent: the ack, ONE edit to W1, the outcome; then the single photo's ack and outcome
    const { outbox } = await control('outbox');
    expect(outbox.map((x) => [x.method, x.messageId, x.text])).toEqual([
      ['sendMessage', ack, ACK_PHOTO],
      ['editMessageText', ack, W1],
      ['editMessageText', ack, ALBUM_OUTCOME],
      ['sendMessage', single.messageId + 1, ACK_PHOTO],
      ['editMessageText', single.messageId + 1, singleOutcome]
    ]);
    // the rows: ONE for the album (its two pages, the front's reading), today's for the photo
    const [a, s] = InboxItem.docs;
    expect(a).toMatchObject({
      status: 'pending',
      telegramMessageId: album.messageIds[0],
      mediaGroupId: album.mediaGroupId,
      albumPages: album.messageIds.map((messageId, k) => ({ messageId, fileId: album.fileIds[k] })),
      photosWithoutBillDetails: 1,
      parsed: expect.objectContaining({ billingIdNormalized: '999977407016', totalAmount: 85.3, proposedTerm: 2026120100 })
    });
    expect(s).toMatchObject({ status: 'pending', telegramMessageId: single.messageId, parsed: expect.objectContaining({ totalAmount: 64.3 }) });
    for (const f of ['mediaGroupId', 'albumPages', 'readStartedAt', 'photosWithoutBillDetails']) expect(s).not.toHaveProperty(f);
    // the offset passed every update
    expect(db.offsets[ORG]).toBe(single.updateId);
    // nothing left the machine, the token is in no log line, no error was logged
    expect(requested.filter((u) => !u.startsWith(`${fake.url}/`))).toEqual([]);
    expect(lines.filter(([, m]) => m.includes(SECRET))).toEqual([]);
    expect(errors).toEqual([]);
  });
});
