/* eslint-env node, jest */
/**
 * (ALBUM-1) The photos of one album are gathered into ONE row and read as one document.
 *
 * The real scanner (`scanTelegramInbox`, its real dedup, join, start of the reading, row writes,
 * parse queue and finishing write) against a stand-in of the InboxItem collection that answers
 * `findOneAndUpdate` / `$addToSet` / `$exists` / `$type` / dotted array paths as mongo does
 * (fixtures/albumStandIn.js). Telegram, the reader, the matcher and the archive are stand-ins
 * that record their calls. The quiet window is shortened through the test seam. Every name,
 * chat, code and amount is invented.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { makeInboxStandIn } from './fixtures/albumStandIn.js';

const READS = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/albumReads.json'), 'utf8'));

const BillTerm = await import('../../../common/src/utils/billterm.js');
const InboxItem = makeInboxStandIn();
const lines = [];
const logger = {
  info: (m) => lines.push(['info', String(m)]),
  warn: (m) => lines.push(['warn', String(m)]),
  error: (m) => lines.push(['error', String(m)]),
  debug() {}
};
jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: {
    InboxItem,
    Realm: { find: () => ({ lean: async () => [] }), findOne: () => ({ lean: async () => null }) },
    Building: { find: () => ({ lean: async () => [] }), findOne: () => ({ lean: async () => null }) },
    TelegramOffset: {},
    Property: { find: () => ({ lean: async () => [] }) },
    Tenant: { find: () => ({ lean: async () => [] }) },
    Bill: { find: () => ({ lean: async () => [] }) }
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
// the reader, for the albums of INVENTED pages read by the real parsers (REAL): what it read of each
jest.unstable_mockModule('../managers/billparser/ocr.js', () => {
  const readOf = (buf) => {
    const r = READS[String(buf).replace(/^pic:/, '')];
    if (!r) throw new Error('no stored reading of this picture');
    return { text: r.text, layout: r.layout };
  };
  return {
    ocrImage: async (buf) => readOf(buf).text,
    ocrImageLines: async (buf) => readOf(buf),
    rasterizePdfToImages: async () => [],
    ocrImageWithBoxes: async () => ({ lines: [], origWidth: 0, origHeight: 0 }),
    recropAndOcr: async () => ''
  };
});
const mod = await import('../jobs/telegramInboxScanner.js');
const { parseBillPdf } = await import('../managers/billparser/index.js');

const QUIET = 80;
const NOW = new Date('2026-12-20T10:00:00.000Z');
const REALM = { realmId: 'realm-a', realmName: 'ΔΟΚΙΜΗ ΑΛΦΑ', botToken: 'tok', adminChatId: '55' };
const ACK_PHOTO = 'Ελήφθη η φωτογραφία — τη διαβάζω τώρα…';
const ACK_FILE = 'Ελήφθη το αρχείο — το διαβάζω τώρα…';
const W1 = (n) => `Ελήφθησαν ${n} φωτογραφίες. Τις διαβάζω ως έναν λογαριασμό…`;
const CANCELLED =
  'Ελήφθη, αλλά η καταχώρηση ακυρώθηκε στο μεταξύ (απορρίφθηκε ή διακόπηκε). Στείλτε τον λογαριασμό ξανά αν τον χρειάζεστε.';
const PENDING = (amount) => `Ελήφθη ο λογαριασμός (${amount}) — εκκρεμεί επιβεβαίωση στις ειδοποιήσεις της εφαρμογής.`;
const NB = '\u00a0';
// the second line of a bill's message when photos with nothing of a bill stay with it (the owner's words, 02/01/2027)
const LINE1 = '1 φωτογραφία χωρίς στοιχεία λογαριασμού φυλάχτηκε ως σελίδα του. Αν ήταν άλλος λογαριασμός, στείλτε την ξανά μόνη της.';
const LINE = (n) =>
  n === 1 ? LINE1 : `${n} φωτογραφίες χωρίς στοιχεία λογαριασμού φυλάχτηκαν ως σελίδες του. Αν κάποια ήταν άλλος λογαριασμός, στείλτε την ξανά μόνη της.`;
const WITH = (outcome, n) => `${outcome}\n${LINE(n)}`;

// ── the readings: a page's picture names it (its bytes are «pic:<name>») ─────────────────────
const nameOf = (b) => String(b).replace(/^[\s\S]*?pic:/, '');
const full = (total, supply = '999000001') => ({
  success: true,
  detectedProvider: 'deh',
  textSource: 'image-ocr',
  rawText: 'ΔΕΗ '.repeat(100),
  bill: {
    provider: 'deh',
    billingId: supply,
    billingIdNormalized: supply,
    totalAmount: total,
    periodStart: new Date('2026-11-01T00:00:00Z'),
    periodEnd: new Date('2026-11-30T00:00:00Z'),
    issueDate: new Date('2026-12-05T00:00:00Z'),
    rfCode: undefined
  }
});
// a plain back of the bill: a document's text, nothing of a bill (it rides with the album's one bill)
const BACK = {
  success: false,
  error: 'Δεν βρέθηκε αριθμός παροχής',
  detectedProvider: 'deh',
  textSource: 'image-ocr',
  rawText: 'ΔΕΗ '.repeat(100),
  partial: { missingFields: ['billingId', 'totalAmount', 'period'] }
};
// what each picture reads (alone: no reading is ever made of two): an album's first page (p1, q1,
// x1) is its bill, its other pages plain backs, any other photo a bill of 50
let ALONE = {};
const readingOf = (n) => ALONE[n] ?? (/^[pqx]1$/.test(n) ? full(100) : /^[pqx]\d+$/.test(n) ? BACK : full(50));
// the real parsers on the stored reads of the INVENTED pages (fixtures/albumReads.json)
let REAL = false;
// the recorded bill a reading is a copy of (BOTCARD C), when a test sets one
let COPY = null;
let MATCH = null;
let gate = null; // a reading held until the test lets it go
const calls = { parseBill: [], archived: [], downloads: [], voice: [] };
let chatLog = [];
let nextBotMessage = 9000;
let offset = 0;
let offsets = [];
let pending = [];

const deps = () => ({
  now: () => NOW,
  findTelegramRealms: async () => [REALM],
  getOffset: async () => offset,
  setOffset: async (_r, id) => {
    offset = id;
    offsets.push(id);
  },
  getUpdates: async () => pending.shift() || [],
  notePoll: async () => {},
  downloadFile: async (_t, fileId) => {
    calls.downloads.push(fileId);
    const name = fileId.split(':')[1];
    // (the 36 MP picture is a JPEG by its first bytes: its failure is a picture's)
    const jpeg = name === 'large-front' ? Buffer.from([0xff, 0xd8, 0xff]) : Buffer.alloc(0);
    return { buffer: Buffer.concat([jpeg, Buffer.from(`pic:${name}`)]), fileName: 'x' };
  },
  parseBill: async (b) => {
    calls.parseBill.push(nameOf(b));
    if (gate) await gate;
    // a reader that throws on a picture (as the real one did on a 36 MP JPEG)
    if (nameOf(b) === 'boom') throw new Error('the reader failed');
    if (nameOf(b) === 'large-front') throw new RangeError('Invalid typed array length');
    return REAL ? parseBillPdf(b) : readingOf(nameOf(b));
  },
  findMatch: async () => MATCH,
  findRecordedCopy: async () => COPY,
  tryRecapture: async () => false,
  archiveSource: async (_realm, key, _name, buffer) => {
    calls.archived.push([key, nameOf(buffer)]);
    return null;
  },
  sendReply: async (_t, _c, text) => {
    const id = ++nextBotMessage;
    chatLog.push(['send', id, text]);
    return id;
  },
  editReply: async (_t, _c, id, text) => {
    chatLog.push(['edit', id, text]);
  },
  handleVoiceCommand: async (_realm, msg) => {
    if (!msg.voice) return false;
    calls.voice.push(msg.message_id);
    return true;
  },
  extractPdfText: async () => ''
});

let updateId = 500;
let messageId = 100;
function photo(name, { group, chat = 55, caption } = {}) {
  const id = ++messageId;
  return {
    update_id: ++updateId,
    message: {
      message_id: id,
      chat: { id: chat },
      date: 1,
      photo: [{ file_id: `small:${name}:${id}`, file_size: 1 }, { file_id: `f:${name}:${id}`, file_size: 10 }],
      ...(group ? { media_group_id: group } : {}),
      ...(caption ? { caption } : {})
    }
  };
}
function pdf(name, { group } = {}) {
  const id = ++messageId;
  return {
    update_id: ++updateId,
    message: {
      message_id: id,
      chat: { id: 55 },
      date: 1,
      document: { file_id: `f:${name}:${id}`, file_name: `${name}.pdf`, mime_type: 'application/pdf', file_size: 10 },
      ...(group ? { media_group_id: group } : {})
    }
  };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** One pass of the poller over these updates. */
async function scan(...updates) {
  pending.push(updates);
  return mod.scanTelegramInbox(deps());
}
/** The album is quiet, and every reading has ended. */
async function settled() {
  await sleep(QUIET * 3);
  await mod._awaitParseQueue();
}
const rows = () => InboxItem.docs;
const texts = () => chatLog.map(([, , t]) => t);

beforeAll(() => mod._setAlbumQuietMs?.(QUIET));
afterAll(() => mod._setAlbumQuietMs?.());
beforeEach(() => {
  InboxItem.reset();
  ALONE = {};
  REAL = false;
  COPY = null;
  MATCH = null;
  gate = null;
  for (const k of Object.keys(calls)) calls[k] = [];
  chatLog = [];
  offset = 0;
  offsets = [];
  pending = [];
  lines.length = 0;
});

describe('ALBUM-1 must hold 1: a photo without media_group_id and every file, byte for byte as today', () => {
  // The chat and the row as `nas` (d3a14058) gives them: this table passes on nas and after.
  const CASES = [
    {
      name: 'a photo read in full',
      send: () => photo('one'),
      alone: { one: full(50) },
      chat: () => [['send', ACK_PHOTO], ['edit', PENDING(`50,00${NB}€`)]],
      row: (m) => ({ sourceFileName: `photo-${m}.jpg`, sourceMimeType: 'image/jpeg', telegramFileId: `f:one:${m}` })
    },
    {
      name: 'a photo in which nothing was read',
      send: () => photo('blank'),
      alone: { blank: { success: false, error: 'Δεν αναγνωρίστηκε ο πάροχος', textSource: 'image-ocr', rawText: '', partial: {} } },
      chat: () => [
        ['send', ACK_PHOTO],
        [
          'edit',
          'Ελήφθη, αλλά δεν διαβάστηκε κανένα κείμενο στη φωτογραφία. Στείλτε τον λογαριασμό ως αρχείο PDF ή μια καθαρότερη φωτογραφία. Το Telegram συμπιέζει τις φωτογραφίες — στείλτε το ίδιο αρχείο ως ΑΡΧΕΙΟ (συνημμένο) για πλήρη ανάλυση.'
        ]
      ],
      row: (m) => ({ sourceFileName: `photo-${m}.jpg`, readReason: 'noText' })
    },
    {
      name: 'a photo with a caption',
      send: () => photo('cap', { caption: 'Ρεύμα' }),
      alone: { cap: full(50) },
      chat: () => [['send', ACK_PHOTO], ['edit', PENDING(`50,00${NB}€`)]],
      row: (m) => ({ sourceFileName: `photo-${m}.jpg` })
    },
    {
      name: 'a PDF file',
      send: () => pdf('doc'),
      alone: { doc: full(70) },
      chat: () => [['send', ACK_FILE], ['edit', PENDING(`70,00${NB}€`)]],
      row: (m) => ({ sourceFileName: 'doc.pdf', sourceMimeType: 'application/pdf', telegramFileId: `f:doc:${m}` })
    },
    {
      name: 'a PDF file of an album of files',
      send: () => pdf('docg', { group: '777000111' }),
      alone: { docg: full(70) },
      chat: () => [['send', ACK_FILE], ['edit', PENDING(`70,00${NB}€`)]],
      row: () => ({ sourceFileName: 'docg.pdf', sourceMimeType: 'application/pdf' })
    }
  ];
  // the fields today's row carries, no more (a field written undefined is not written)
  const TODAY_KEYS = [
    '_id', 'ackChatId', 'ackMessageId', 'createdDate', 'kind', 'parsed', 'realmId', 'source', 'sourceFileName',
    'sourceMimeType', 'status', 'suggestedMatch', 'telegramFileId', 'telegramMessageId', 'updatedDate', 'warnings'
  ];
  it.each(CASES)('$name: read at once; the same chat, the same row, no new field', async (c) => {
    ALONE = c.alone;
    const u = c.send();
    const m = u.message.message_id;
    const r = await scan(u);
    // read at once: no quiet window to wait for
    await mod._awaitParseQueue();
    expect(r).toMatchObject({ updates: 1, ingested: 1, errors: 0 });
    expect(chatLog.map(([kind, , text]) => [kind, text])).toEqual(c.chat(m));
    expect(chatLog[1][1]).toBe(chatLog[0][1]);
    expect(rows()).toHaveLength(1);
    const [row] = rows();
    const keys = Object.keys(row).filter((k) => row[k] !== undefined).sort();
    expect(keys.filter((k) => !TODAY_KEYS.includes(k))).toEqual(
      c.row(m).readReason ? ['parseError', 'readReason'] : []
    );
    expect(keys).not.toEqual(expect.arrayContaining(['mediaGroupId']));
    for (const f of ['mediaGroupId', 'albumPages', 'readStartedAt']) expect(row).not.toHaveProperty(f);
    expect(row).toMatchObject({
      realmId: 'realm-a',
      source: 'telegram',
      status: 'pending',
      kind: 'bill',
      telegramMessageId: m,
      ackMessageId: chatLog[0][1],
      ackChatId: '55',
      createdDate: NOW,
      ...c.row(m)
    });
    expect(calls.parseBill).toHaveLength(1);
    expect(offsets.at(-1)).toBe(u.update_id);
  });
});

describe('ALBUM-1: an album of photos is ONE row and ONE message', () => {
  it('one group in one poll (a bill and its plain back): one row, the ack edited ONCE to W1, then into the outcome; each photo read on its own', async () => {
    const a = photo('p1', { group: 'g1' });
    const b = photo('p2', { group: 'g1' });
    const r = await scan(a, b);
    expect(r).toMatchObject({ updates: 2, ingested: 2, errors: 0 });
    // gathering: nothing read yet, one message
    expect(calls.parseBill).toEqual([]);
    expect(texts()).toEqual([ACK_PHOTO]);
    await settled();
    // every photo read on its own, one after the other, as a single photo is read
    expect(calls.parseBill).toEqual(['p1', 'p2']);
    const ack = chatLog[0][1];
    expect(chatLog).toEqual([
      ['send', ack, ACK_PHOTO],
      ['edit', ack, W1(2)],
      ['edit', ack, WITH(PENDING(`100,00${NB}€`), 1)]
    ]);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      status: 'pending',
      telegramMessageId: a.message.message_id,
      telegramFileId: `f:p1:${a.message.message_id}`,
      mediaGroupId: 'g1',
      albumPages: [
        { messageId: a.message.message_id, fileId: `f:p1:${a.message.message_id}` },
        { messageId: b.message.message_id, fileId: `f:p2:${b.message.message_id}` }
      ],
      readStartedAt: expect.any(Date),
      parsed: expect.objectContaining({ totalAmount: 100 })
    });
    // the file kept in this part: the album's first picture
    expect(calls.archived).toEqual([[`tg-${a.message.message_id}`, 'p1']]);
    // must hold 8: the offset passed each update as it was handled
    expect(offsets).toEqual([a.update_id, b.update_id]);
  });

  it('split over two polls: the same one row, one reading', async () => {
    const a = photo('p1', { group: 'g2' });
    const b = photo('p2', { group: 'g2' });
    await scan(a);
    await scan(b);
    await settled();
    expect(rows()).toHaveLength(1);
    expect(calls.parseBill).toEqual(['p1', 'p2']);
    expect(texts()).toEqual([ACK_PHOTO, W1(2), WITH(PENDING(`100,00${NB}€`), 1)]);
  });

  it('the quiet window starts again at every page: three pages, each less than the window after the one before', async () => {
    mod._setAlbumQuietMs?.(300);
    try {
      const a = photo('p1', { group: 'g3' });
      const b = photo('p2', { group: 'g3' });
      const c = photo('p3', { group: 'g3' });
      await scan(a);
      await sleep(180);
      await scan(b);
      await sleep(180);
      await scan(c);
      await sleep(900);
      await mod._awaitParseQueue();
      expect(rows()).toHaveLength(1);
      expect(calls.parseBill).toEqual(['p1', 'p2', 'p3']);
      expect(texts()).toEqual([ACK_PHOTO, W1(3), WITH(PENDING(`100,00${NB}€`), 2)]);
    } finally {
      mod._setAlbumQuietMs?.(QUIET);
    }
  });

  it('a page delivered again, while gathering and after the reading: no second row, no message', async () => {
    const a = photo('p1', { group: 'g4' });
    const b = photo('p2', { group: 'g4' });
    await scan(a, b);
    const r1 = await scan(b);
    expect(r1).toMatchObject({ skipped: 1, errors: 0 });
    await settled();
    const r2 = await scan(a, b);
    expect(r2).toMatchObject({ skipped: 2, errors: 0 });
    await settled();
    expect(rows()).toHaveLength(1);
    expect(texts()).toEqual([ACK_PHOTO, W1(2), WITH(PENDING(`100,00${NB}€`), 1)]);
    expect(calls.parseBill).toEqual(['p1', 'p2']);
  });

  it('the same photo twice in one album: one picture, read as today, the ack not edited to W1', async () => {
    const a = photo('same', { group: 'g5' });
    const b = photo('same', { group: 'g5' });
    await scan(a, b);
    await settled();
    expect(calls.parseBill).toEqual(['same']);
    expect(texts()).toEqual([ACK_PHOTO, PENDING(`50,00${NB}€`)]);
    expect(rows()).toHaveLength(1);
    // the two messages stay on the row: either one delivered again finds it
    expect(rows()[0].albumPages.map((p) => p.messageId)).toEqual([a.message.message_id, b.message.message_id]);
  });

  it('the same photo twice among others: the others and it once', async () => {
    await scan(photo('x1', { group: 'g6' }), photo('x2', { group: 'g6' }), photo('x1', { group: 'g6' }));
    await settled();
    expect(calls.parseBill).toEqual(['x1', 'x2']);
    expect(texts()).toEqual([ACK_PHOTO, W1(2), WITH(PENDING(`100,00${NB}€`), 1)]);
  });

  it('a photo with a group id alone: read when quiet, with the single photo\u2019s sentences', async () => {
    const a = photo('solo', { group: 'g7' });
    await scan(a);
    await mod._awaitParseQueue();
    expect(calls.parseBill).toEqual([]);
    await settled();
    expect(calls.parseBill).toEqual(['solo']);
    expect(texts()).toEqual([ACK_PHOTO, PENDING(`50,00${NB}€`)]);
    expect(rows()[0]).toMatchObject({ mediaGroupId: 'g7', status: 'pending' });
  });

  it('a late page, after the reading began: its own row and its own reading', async () => {
    let release;
    gate = new Promise((r) => (release = r));
    ALONE = { p3: full(50) };
    const a = photo('p1', { group: 'g8' });
    const b = photo('p2', { group: 'g8' });
    const c = photo('p3', { group: 'g8' });
    try {
      await scan(a, b);
      await sleep(QUIET * 3);
      // the album is being read
      expect(calls.parseBill).toEqual(['p1']);
      expect(rows()[0]).toMatchObject({ status: 'processing', readStartedAt: expect.any(Date) });
      await scan(c);
    } finally {
      release();
      gate = null;
    }
    await settled();
    expect(rows()).toHaveLength(2);
    expect(rows()[0].albumPages).toHaveLength(2);
    expect(rows()[1]).toMatchObject({ telegramMessageId: c.message.message_id, mediaGroupId: 'g8', status: 'pending' });
    expect(calls.parseBill).toEqual(['p1', 'p2', 'p3']);
    expect(texts()).toEqual([ACK_PHOTO, W1(2), ACK_PHOTO, WITH(PENDING(`100,00${NB}€`), 1), PENDING(`50,00${NB}€`)]);
  });

  it('a page that joins while the album\u2019s reading begins (its join first): read with the others, nothing cancelled', async () => {
    let release;
    const held = new Promise((r) => (release = r));
    // the start of the reading held until the test lets it go: the compare-and-set as the real one
    const startAlbumRead = async (itemId) => {
      await held;
      const row = await InboxItem.findOneAndUpdate(
        { _id: itemId, status: 'processing', readStartedAt: { $exists: false } },
        { $set: { readStartedAt: new Date() } },
        { new: true }
      ).lean();
      if (!row) return null;
      const pages = [...row.albumPages].sort((x, y) => x.messageId - y.messageId);
      return { messageIds: pages.map((x) => x.messageId), fileIds: pages.map((x) => x.fileId) };
    };
    const a = photo('p1', { group: 'g14' });
    const b = photo('p2', { group: 'g14' });
    pending.push([a, b]);
    await mod.scanTelegramInbox({ ...deps(), startAlbumRead });
    // the quiet window has passed: the reading is beginning (held)
    await sleep(QUIET * 2);
    const c = photo('p3', { group: 'g14' });
    pending.push([c]);
    await mod.scanTelegramInbox({ ...deps(), startAlbumRead });
    release();
    await settled();
    expect(rows()).toHaveLength(1);
    expect(calls.parseBill).toEqual(['p1', 'p2', 'p3']);
    expect(texts()).toEqual([ACK_PHOTO, W1(3), WITH(PENDING(`100,00${NB}€`), 2)]);
  });

  it('dismissed while it gathers: not read, today\u2019s sentence of a reading cancelled meanwhile', async () => {
    const a = photo('p1', { group: 'g9' });
    await scan(a, photo('p2', { group: 'g9' }));
    rows()[0].status = 'dismissed';
    await settled();
    expect(calls.parseBill).toEqual([]);
    expect(texts()).toEqual([ACK_PHOTO, CANCELLED]);
    expect(rows()).toHaveLength(1);
    expect(rows()[0].status).toBe('dismissed');
  });

  it('an album from another chat: nothing (no row, no message, no download)', async () => {
    const r = await scan(photo('p1', { group: 'g10', chat: 66 }), photo('p2', { group: 'g10', chat: 66 }));
    await settled();
    expect(r).toMatchObject({ skipped: 2 });
    expect(rows()).toEqual([]);
    expect(chatLog).toEqual([]);
    expect(calls.downloads).toEqual([]);
  });

  it('an album of files: each file as today (its own row, its own message, read at once)', async () => {
    ALONE = { d1: full(70), d2: full(80) };
    await scan(pdf('d1', { group: 'g11' }), pdf('d2', { group: 'g11' }));
    await mod._awaitParseQueue();
    expect(calls.parseBill).toEqual(['d1', 'd2']);
    expect(rows()).toHaveLength(2);
    for (const row of rows()) expect(row).not.toHaveProperty('mediaGroupId');
    // (each read at once, as its message is handled: the order of the four depends on the queue)
    expect([...texts()].sort()).toEqual([ACK_FILE, ACK_FILE, PENDING(`70,00${NB}€`), PENDING(`80,00${NB}€`)].sort());
  });

  it('a photo, then a voice note a second after: the voice reaches the dialogue, the album is read', async () => {
    const a = photo('p1', { group: 'g12' });
    await scan(a);
    const v = { update_id: ++updateId, message: { message_id: ++messageId, chat: { id: 55 }, voice: { file_id: 'v:1' } } };
    await scan(v);
    await settled();
    expect(calls.voice).toEqual([v.message.message_id]);
    expect(calls.parseBill).toEqual(['p1']);
    expect(rows()).toHaveLength(1);
    expect(texts()).toEqual([ACK_PHOTO, PENDING(`100,00${NB}€`)]);
  });

  it('eleven pages: ten in the album\u2019s row, the eleventh read on its own', async () => {
    const pages = Array.from({ length: 11 }, (_, k) => photo(`q${k + 1}`, { group: 'g13' }));
    await scan(...pages);
    await settled();
    expect(rows()).toHaveLength(2);
    expect(rows()[0].albumPages).toHaveLength(10);
    expect(rows()[1]).toMatchObject({ telegramMessageId: pages[10].message.message_id, albumPages: [expect.any(Object)] });
    expect(calls.parseBill).toEqual(pages.map((_, k) => `q${k + 1}`));
    expect(texts().filter((t) => t === W1(10))).toHaveLength(1);
  });
});

describe('ALBUM-1: the bills of an album (its rows, its messages, the file kept)', () => {
  it('the two ΔΕΗ halves + a blurred photo of another bill: three rows, each photo its own sentence, as nas', async () => {
    REAL = true;
    const a = photo('A-deh-p1', { group: 'r2' });
    const b = photo('A-deh-p2', { group: 'r2' });
    const c = photo('other-bill-blurred', { group: 'r2' });
    await scan(a, b, c);
    await settled();
    expect(calls.parseBill).toEqual(['A-deh-p1', 'A-deh-p2', 'other-bill-blurred']);
    expect(rows().map((r) => [r.telegramMessageId, r.readReason, r.albumPages.map((p) => p.messageId)])).toEqual([
      [a.message.message_id, 'notRecognised', [a.message.message_id, b.message.message_id, c.message.message_id]],
      [b.message.message_id, 'notRecognised', [b.message.message_id]],
      [c.message.message_id, 'noText', [c.message.message_id]]
    ]);
    const NOT_RECOGNISED =
      'Ελήφθη, αλλά δεν αναγνωρίστηκε ως λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA. Αν είναι λογαριασμός, στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία. Το Telegram συμπιέζει τις φωτογραφίες — στείλτε το ίδιο αρχείο ως ΑΡΧΕΙΟ (συνημμένο) για πλήρη ανάλυση.';
    expect(texts()).toEqual([
      ACK_PHOTO,
      W1(3),
      ACK_PHOTO,
      NOT_RECOGNISED,
      ACK_PHOTO,
      'Ελήφθη, αλλά δεν διαβάστηκε κανένα κείμενο στη φωτογραφία. Στείλτε τον λογαριασμό ως αρχείο PDF ή μια καθαρότερη φωτογραφία. Το Telegram συμπιέζει τις φωτογραφίες — στείλτε το ίδιο αρχείο ως ΑΡΧΕΙΟ (συνημμένο) για πλήρη ανάλυση.',
      NOT_RECOGNISED
    ]);
  });

  it('two albums gathering at once in one organisation never mix their pages', async () => {
    const p1 = photo('p1', { group: 'm1' });
    const q1 = photo('q1', { group: 'm2' });
    const p2 = photo('p2', { group: 'm1' });
    const q2 = photo('q2', { group: 'm2' });
    await scan(p1, q1, p2, q2);
    await settled();
    expect(rows().map((r) => [r.mediaGroupId, r.albumPages.map((x) => x.messageId)])).toEqual([
      ['m1', [p1.message.message_id, p2.message.message_id]],
      ['m2', [q1.message.message_id, q2.message.message_id]]
    ]);
    expect([...calls.parseBill].sort()).toEqual(['p1', 'p2', 'q1', 'q2']);
    expect(texts().filter((t) => t === W1(2))).toHaveLength(2);
  });

  it('two complete bills: two rows, two messages (the album\u2019s, and one new), each card its own', async () => {
    ALONE = { c1: full(58, '999000011'), c2: full(76, '999000022') };
    const a = photo('c1', { group: 'h1' });
    const b = photo('c2', { group: 'h1' });
    await scan(a, b);
    await settled();
    expect(rows()).toHaveLength(2);
    expect(rows().map((r) => [r.telegramMessageId, r.parsed.totalAmount, r.status])).toEqual([
      [a.message.message_id, 58, 'pending'],
      [b.message.message_id, 76, 'pending']
    ]);
    const [first, , second] = chatLog;
    expect(chatLog.map(([k, , t]) => [k, t])).toEqual([
      ['send', ACK_PHOTO],
      ['edit', W1(2)],
      ['send', ACK_PHOTO],
      ['edit', PENDING(`76,00${NB}€`)],
      ['edit', PENDING(`58,00${NB}€`)]
    ]);
    expect(rows()[0].ackMessageId).toBe(first[1]);
    expect(rows()[1]).toMatchObject({
      ackMessageId: second[1],
      mediaGroupId: 'h1',
      readStartedAt: expect.any(Date),
      albumPages: [{ messageId: b.message.message_id, fileId: `f:c2:${b.message.message_id}` }]
    });
    expect(calls.archived.map(([, n]) => n)).toEqual(['c2', 'c1']);
    // its page delivered again finds its row
    const r = await scan(b);
    expect(r).toMatchObject({ skipped: 1 });
  });

  it('the front read in full with its back SENT FIRST: one row, kept with the front\u2019s picture', async () => {
    ALONE = {
      back: { success: false, detectedProvider: 'deh', textSource: 'image-ocr', rawText: 'ΔΕΗ '.repeat(100), partial: { missingFields: ['billingId'] } },
      front: full(85)
    };
    const a = photo('back', { group: 'h2' });
    const b = photo('front', { group: 'h2' });
    await scan(a, b);
    await settled();
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({
      telegramMessageId: a.message.message_id,
      telegramFileId: `f:front:${b.message.message_id}`,
      parsed: expect.objectContaining({ totalAmount: 85 })
    });
    expect(calls.archived).toEqual([[`tg-${a.message.message_id}`, 'front']]);
    expect(texts()).toEqual([ACK_PHOTO, W1(2), WITH(PENDING(`85,00${NB}€`), 1)]);
  });
});

describe('repair 3 (the owner\u2019s answer, 02/01/2027): a photo with nothing of a bill STAYS with the bill, and the app SAYS SO', () => {
  const NOT_RECOGNISED =
    'Ελήφθη, αλλά δεν αναγνωρίστηκε ως λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA. Αν είναι λογαριασμός, στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία. Το Telegram συμπιέζει τις φωτογραφίες — στείλτε το ίδιο αρχείο ως ΑΡΧΕΙΟ (συνημμένο) για πλήρη ανάλυση.';
  const AMOUNT_TO_TYPE = 'Ελήφθη ο λογαριασμός, αλλά δεν διαβάστηκε το ποσό. Εκκρεμεί επιβεβαίωση στις ειδοποιήσεις της εφαρμογής.';
  const FAILED =
    'Ελήφθη, αλλά δεν διαβάστηκε (Η ανάλυση απέτυχε απρόσμενα. Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.). Το Telegram συμπιέζει τις φωτογραφίες — στείλτε το ίδιο αρχείο ως ΑΡΧΕΙΟ (συνημμένο) για πλήρη ανάλυση. Θα το βρείτε στις ειδοποιήσεις για χειροκίνητη καταχώρηση.';
  const lineCount = () => chatLog.filter(([, , t]) => /χωρίς στοιχεία λογαριασμού/.test(t)).length;

  it('the count stored: 1 for a bill and its plain back, 2 for two backs; ABSENT for an album with none and for a single photo', async () => {
    await scan(photo('p1', { group: 'c1' }), photo('p2', { group: 'c1' }));
    await settled();
    expect(rows()[0].photosWithoutBillDetails).toBe(1);
    InboxItem.reset();
    await scan(photo('p1', { group: 'c2' }), photo('p2', { group: 'c2' }), photo('p3', { group: 'c2' }));
    await settled();
    expect(rows()[0].photosWithoutBillDetails).toBe(2);
    InboxItem.reset();
    ALONE = { c1: full(58, '999000011'), c2: full(76, '999000022') };
    await scan(photo('c1', { group: 'c3' }), photo('c2', { group: 'c3' }));
    await settled();
    expect(rows()).toHaveLength(2);
    for (const r of rows()) expect(r).not.toHaveProperty('photosWithoutBillDetails');
    InboxItem.reset();
    await scan(photo('one'));
    await mod._awaitParseQueue();
    expect(rows()[0]).not.toHaveProperty('photosWithoutBillDetails');
  });

  it('the chat: the line for 1 and for 2, letter for letter, under the outcome in the SAME message, once', async () => {
    await scan(photo('p1', { group: 'c4' }), photo('p2', { group: 'c4' }));
    await settled();
    const ack = chatLog[0][1];
    expect(chatLog).toEqual([
      ['send', ack, ACK_PHOTO],
      ['edit', ack, W1(2)],
      ['edit', ack, `${PENDING(`100,00${NB}€`)}\n1 φωτογραφία χωρίς στοιχεία λογαριασμού φυλάχτηκε ως σελίδα του. Αν ήταν άλλος λογαριασμός, στείλτε την ξανά μόνη της.`]
    ]);
    chatLog = [];
    await scan(photo('p1', { group: 'c5' }), photo('p2', { group: 'c5' }), photo('p3', { group: 'c5' }));
    await settled();
    expect(chatLog.at(-1)[2]).toBe(
      `${PENDING(`100,00${NB}€`)}\n2 φωτογραφίες χωρίς στοιχεία λογαριασμού φυλάχτηκαν ως σελίδες του. Αν κάποια ήταν άλλος λογαριασμός, στείλτε την ξανά μόνη της.`
    );
    expect(lineCount()).toBe(1);
  });

  it('every outcome says it: recorded already (a copy), refused, the amount not read', async () => {
    COPY = { totalAmount: 100, term: 2026120100 };
    MATCH = { buildingId: 'b1', buildingName: 'ΔΟΚΙΜΗ', expenseId: 'e1', expenseName: 'Ρεύμα' };
    await scan(photo('p1', { group: 'c6' }), photo('p2', { group: 'c6' }));
    await settled();
    expect(texts().at(-1)).toBe(WITH(`Ελήφθη. Ο λογαριασμός αυτός έχει ήδη καταχωρηθεί (100,00${NB}€, Δεκέμβριος 2026).`, 1));
    COPY = null;
    MATCH = null;
    chatLog = [];
    REAL = true;
    await scan(photo('A-deh-p1', { group: 'c7' }), photo('back-deh-plain', { group: 'c7' }));
    await settled();
    expect(texts()).toEqual([ACK_PHOTO, W1(2), WITH(NOT_RECOGNISED, 1)]);
    chatLog = [];
    await scan(photo('B-eydap-p1', { group: 'c8' }), photo('back-eydap-plain', { group: 'c8' }));
    await settled();
    expect(texts()).toEqual([ACK_PHOTO, W1(2), WITH(AMOUNT_TO_TYPE, 1)]);
    expect(rows().map((r) => r.photosWithoutBillDetails)).toEqual([1, 1, 1]);
  });

  it('that photo then sent ALONE is read alone, as any single photo (its own outcome, no line, no count)', async () => {
    REAL = true;
    await scan(photo('back-deh-plain'));
    await mod._awaitParseQueue();
    expect(texts()).toEqual([ACK_PHOTO, NOT_RECOGNISED]);
    expect(rows()[0]).toMatchObject({ readReason: 'notRecognised', status: 'pending' });
    expect(rows()[0]).not.toHaveProperty('photosWithoutBillDetails');
  });

  it('two bills and a plain back: three outcomes, no line anywhere', async () => {
    ALONE = { c1: full(58, '999000011'), c2: full(76, '999000022') };
    await scan(photo('c1', { group: 'c9' }), photo('c2', { group: 'c9' }), photo('p2', { group: 'c9' }));
    await settled();
    expect(rows()).toHaveLength(3);
    expect(lineCount()).toBe(0);
    for (const r of rows()) expect(r).not.toHaveProperty('photosWithoutBillDetails');
  });

  it.each([
    // (not a picture by its bytes: today's «not recognised», as for this file alone)
    ['a reader that throws', 'boom', () => NOT_RECOGNISED],
    // a JPEG: today's «the reading failed unexpectedly», as for this photo alone
    ['a 36 MP JPEG the reader fails on', 'large-front', () => FAILED]
  ])('one photo whose reading throws (%s) is its own outcome; the other photo\u2019s result is kept', async (_, bad, said) => {
    const a = photo('p1', { group: 'e1' });
    const b = photo(bad, { group: 'e1' });
    await scan(a, b);
    await settled();
    expect(rows().map((r) => [r.telegramMessageId, r.status, r.parsed.totalAmount, r.parseError])).toEqual([
      [a.message.message_id, 'pending', 100, undefined],
      [b.message.message_id, 'pending', undefined, 'Η ανάλυση απέτυχε απρόσμενα. Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.']
    ]);
    expect(texts()).toEqual([ACK_PHOTO, W1(2), ACK_PHOTO, said(), PENDING(`100,00${NB}€`)]);
    // the album's own page the one that failed: the same, the other way round
    InboxItem.reset();
    chatLog = [];
    const c = photo(bad, { group: 'e2' });
    const d = photo('p1', { group: 'e2' });
    await scan(c, d);
    await settled();
    expect(rows().map((r) => [r.telegramMessageId, r.parsed.totalAmount ?? null])).toEqual([
      [c.message.message_id, null],
      [d.message.message_id, 100]
    ]);
    expect(texts()).toEqual([ACK_PHOTO, W1(2), ACK_PHOTO, PENDING(`100,00${NB}€`), said()]);
    // a plain back does not ride beside a photo that failed: whose page it is cannot be known
    InboxItem.reset();
    chatLog = [];
    await scan(photo('p1', { group: 'e3' }), photo(bad, { group: 'e3' }), photo('p2', { group: 'e3' }));
    await settled();
    expect(rows()).toHaveLength(3);
    expect(lineCount()).toBe(0);
  });

  it.each(['boom', 'large-front'])('the failed photo\u2019s row and message are what that photo (%s) gives sent alone', async (bad) => {
    const single = photo(bad);
    await scan(single);
    await mod._awaitParseQueue();
    const alone = { text: texts().at(-1), row: rows()[0] };
    InboxItem.reset();
    chatLog = [];
    const a = photo('p1', { group: 'e4' });
    const b = photo(bad, { group: 'e4' });
    await scan(a, b);
    await settled();
    const inAlbum = rows().find((r) => r.telegramMessageId === b.message.message_id);
    expect(texts()[3]).toBe(alone.text);
    const shape = (r) => ({ status: r.status, parsed: r.parsed, parseError: r.parseError, readReason: r.readReason, suggestedMatch: r.suggestedMatch, warnings: r.warnings });
    expect(shape(inAlbum)).toEqual(shape(alone.row));
  });
});
