/* eslint-env node, jest */
/**
 * (ALBUM-2) A bill that arrived as several photos keeps ALL of them in its one file.
 *
 * The real scanner (its gathering, its reading of each photo on its own, its finishing write) against
 * the InboxItem stand-in of fixtures/albumStandIn.js; Telegram, the reader and the archive are
 * stand-ins that record their calls. The pictures are small INVENTED JPEGs (fixtures/albumPictures.js).
 * The file of a bill with more than one picture is ONE PDF of its pictures as they are (the photo
 * it was read from first, then the others in the order sent), each JPEG embedded as its own bytes;
 * a single photo's archive, a bill with one picture, a file that cannot be built or stored: as today.
 */
import { jest } from '@jest/globals';
import { createHash } from 'crypto';
import { makeInboxStandIn } from './fixtures/albumStandIn.js';
import { albumPictures } from './fixtures/albumPictures.js';

const JPEG = albumPictures();
// a second photo of the same bill: other bytes (a JPEG with a byte after its end), the same reading
JPEG['front-again'] = Buffer.concat([JPEG.front, Buffer.from([0])]);
JPEG.other = Buffer.concat([JPEG.front, Buffer.from([1])]);
// not a JPEG (what a picture the PDF cannot embed as it is would be)
JPEG.notjpeg = Buffer.from('GIF89a invented');

const BillTerm = await import('../../../common/src/utils/billterm.js');
const InboxItem = makeInboxStandIn();
const lines = [];
const logger = {
  info: (m) => lines.push(['info', String(m)]),
  warn: (m) => lines.push(['warn', String(m)]),
  error: (m) => lines.push(['error', String(m)]),
  debug() {}
};
// sharp decodes: it must never be asked to (a page of a decoded picture costs about 25 MB)
const sharp = jest.fn(() => {
  throw new Error('sharp was called');
});
jest.unstable_mockModule('sharp', () => ({ default: sharp }));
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
const mod = await import('../jobs/telegramInboxScanner.js');
const { picturesPdf, jpegHeader, PicturesPdfError } = await import('../managers/picturespdf.js');
const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');

const QUIET = 60;
const NOW = new Date('2026-12-20T10:00:00.000Z');
const REALM = { realmId: 'realm-a', realmName: 'ΔΟΚΙΜΗ ΑΛΦΑ', botToken: 'tok', adminChatId: '55' };

// ── the readings, by the picture's bytes ─────────────────────────────────────────────────────
const nameOfBytes = new Map(Object.entries(JPEG).map(([n, b]) => [createHash('sha256').update(b).digest('hex'), n]));
const nameOf = (b) => nameOfBytes.get(createHash('sha256').update(b).digest('hex'));
const full = (total, supply) => ({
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
    issueDate: new Date('2026-12-05T00:00:00Z')
  }
});
// a plain back: a document's text, nothing of a bill (it rides with the album's one bill)
const BACK = { success: false, detectedProvider: 'deh', textSource: 'image-ocr', rawText: 'ΔΕΗ '.repeat(100), partial: {} };
const READING = {
  front: full(100, '999000001'),
  'front-again': full(100, '999000001'),
  other: full(50, '999000002'),
  back: BACK,
  back2: BACK,
  notjpeg: BACK
};

const calls = { parseBill: [], archive: [], downloads: [] };
let refuseDownload = new Set();
let refusePdfArchive = false;
const deps = () => ({
  now: () => NOW,
  findTelegramRealms: async () => [REALM],
  getOffset: async () => 0,
  setOffset: async () => {},
  getUpdates: async () => pending.shift() || [],
  notePoll: async () => {},
  downloadFile: async (_t, fileId) => {
    calls.downloads.push(fileId);
    const name = fileId.split(':')[1];
    if (refuseDownload.has(name)) return null;
    return { buffer: Buffer.from(JPEG[name]), fileName: 'x' };
  },
  parseBill: async (b) => {
    calls.parseBill.push(nameOf(b));
    return READING[nameOf(b)];
  },
  findMatch: async () => null,
  findRecordedCopy: async () => null,
  tryRecapture: async () => false,
  // the archive: records what it is given; a key as the real one gives it
  archiveSource: async (...args) => {
    const [, key, name, buffer, contentType] = args;
    calls.archive.push({ key, name, buffer, contentType, argCount: args.length });
    if (refusePdfArchive && contentType === 'application/pdf') return null;
    return `ΔΟΚΙΜΗ_ΑΛΦΑ-realm-a/bills/${key}/${name}`;
  },
  sendReply: async () => 9000 + calls.archive.length,
  editReply: async () => {},
  handleVoiceCommand: undefined,
  extractPdfText: async () => ''
});
let pending = [];
let updateId = 700;
let messageId = 300;
function photo(name, group) {
  const id = ++messageId;
  return {
    update_id: ++updateId,
    message: {
      message_id: id,
      chat: { id: 55 },
      date: 1,
      photo: [{ file_id: `f:${name}:${id}`, file_size: 10 }],
      ...(group ? { media_group_id: group } : {})
    }
  };
}
async function send(...updates) {
  pending.push(updates);
  await mod.scanTelegramInbox(deps());
  await new Promise((r) => setTimeout(r, QUIET * 3));
  await mod._awaitParseQueue();
}
const rows = () => InboxItem.docs;
const pdfArchives = () => calls.archive.filter((a) => a.contentType === 'application/pdf');
/** What a PDF holds: its pages' sizes, in order, and where each picture's bytes sit in it. */
async function pagesOf(pdf) {
  const doc = await getDocument({ data: new Uint8Array(pdf) }).promise;
  const sizes = [];
  for (let i = 1; i <= doc.numPages; i++) sizes.push((await doc.getPage(i)).view.slice(2).map((v) => Math.round(v)));
  return { count: doc.numPages, sizes };
}
/** The pictures the PDF embeds, in the order of their streams, by their bytes. */
function embedded(pdf) {
  const found = [];
  for (const [name, bytes] of Object.entries(JPEG)) {
    const at = pdf.indexOf(bytes);
    if (at >= 0 && name !== 'front-again' && name !== 'other') found.push([at, name]);
  }
  // (a second photo of the bill shares the first one's bytes but one: found by its own last byte)
  for (const name of ['front-again', 'other']) {
    const at = pdf.indexOf(Buffer.concat([JPEG[name], Buffer.from('\nendstream')]));
    if (at >= 0) found.push([at, name]);
  }
  return found.sort((a, b) => a[0] - b[0]).map(([, n]) => n);
}
const A4 = 595;
const heightOf = (name) => {
  const { width, height } = jpegHeader(JPEG[name === 'front-again' ? 'front' : name]);
  return Math.round((595.28 * height) / width);
};

beforeAll(() => mod._setAlbumQuietMs(QUIET));
afterAll(() => mod._setAlbumQuietMs());
beforeEach(() => {
  InboxItem.reset();
  for (const k of Object.keys(calls)) calls[k] = [];
  refuseDownload = new Set();
  refusePdfArchive = false;
  pending = [];
  lines.length = 0;
  sharp.mockClear();
});

describe('picturesPdf: the pictures as they are, one page each, in the order given', () => {
  it('pdfjs opens N pages in the order given; each page embeds its picture\u2019s own bytes; sharp is never called', async () => {
    const pdf = picturesPdf([JPEG.front, JPEG.back, JPEG.back2]);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const { count, sizes } = await pagesOf(pdf);
    expect(count).toBe(3);
    expect(sizes).toEqual([[A4, heightOf('front')], [A4, heightOf('back')], [A4, heightOf('back2')]]);
    expect(embedded(pdf)).toEqual(['front', 'back', 'back2']);
    // each stream is the picture's bytes, whole (a hash of the stream against the picture's)
    const streams = [...pdf.toString('latin1').matchAll(/\/Length (\d+) >>\nstream\n/g)]
      .filter((m) => Number(m[1]) > 100)
      .map((m) => pdf.subarray(m.index + m[0].length, m.index + m[0].length + Number(m[1])));
    const hash = (b) => createHash('sha256').update(b).digest('hex');
    expect(streams.map(hash)).toEqual([JPEG.front, JPEG.back, JPEG.back2].map(hash));
    // the memory it costs: about the pictures' bytes
    expect(pdf.length).toBeLessThan(JPEG.front.length + JPEG.back.length + JPEG.back2.length + 2000);
    expect(sharp).not.toHaveBeenCalled();
  });

  it('what it cannot embed as it is throws: not a JPEG, a broken one, none', () => {
    expect(() => picturesPdf([JPEG.front, JPEG.notjpeg])).toThrow(PicturesPdfError);
    expect(() => picturesPdf([JPEG.front.subarray(0, 10)])).toThrow(PicturesPdfError);
    expect(() => picturesPdf([])).toThrow(PicturesPdfError);
    expect(jpegHeader(JPEG.back2)).toEqual({ width: 40, height: 40, components: 1 });
    expect(jpegHeader(JPEG.back)).toEqual({ width: 60, height: 80, components: 3 });
  });
});

describe('ALBUM-2: the file of a bill that has more than one picture is ONE PDF of them', () => {
  it('a front and its plain back: the PDF of [front, back], named photos-<first message>.pdf, carried as the row\u2019s file', async () => {
    const a = photo('front', 'g1');
    const b = photo('back', 'g1');
    await send(a, b);
    expect(rows()).toHaveLength(1);
    const [pdf] = pdfArchives();
    expect(calls.archive).toHaveLength(1);
    expect(pdf).toMatchObject({ key: `tg-${a.message.message_id}`, name: `photos-${a.message.message_id}.pdf`, argCount: 5 });
    expect(embedded(pdf.buffer)).toEqual(['front', 'back']);
    expect((await pagesOf(pdf.buffer)).count).toBe(2);
    expect(rows()[0]).toMatchObject({
      status: 'pending',
      sourcePdfUrl: `ΔΟΚΙΜΗ_ΑΛΦΑ-realm-a/bills/tg-${a.message.message_id}/photos-${a.message.message_id}.pdf`,
      sourceFileName: `photos-${a.message.message_id}.pdf`,
      sourceMimeType: 'application/pdf',
      // ALBUM-1's count and reading untouched
      photosWithoutBillDetails: 1,
      parsed: expect.objectContaining({ totalAmount: 100 })
    });
    expect(sharp).not.toHaveBeenCalled();
  });

  it('the back sent FIRST: the photo read first in the file, then the others in the order sent', async () => {
    const b = photo('back', 'g2');
    const a = photo('front', 'g2');
    const c = photo('back2', 'g2');
    await send(b, a, c);
    const [pdf] = pdfArchives();
    expect(embedded(pdf.buffer)).toEqual(['front', 'back', 'back2']);
    expect((await pagesOf(pdf.buffer)).sizes.map(([, h]) => h)).toEqual(['front', 'back', 'back2'].map(heightOf));
    expect(rows()[0]).toMatchObject({ photosWithoutBillDetails: 2, telegramFileId: `f:front:${a.message.message_id}` });
  });

  it('two photos of ONE bill read in full (one identity key): the PDF of both, the count absent as before', async () => {
    const a = photo('front', 'g3');
    const b = photo('front-again', 'g3');
    await send(a, b);
    expect(rows()).toHaveLength(1);
    const [pdf] = pdfArchives();
    expect(embedded(pdf.buffer)).toEqual(['front', 'front-again']);
    expect(rows()[0]).not.toHaveProperty('photosWithoutBillDetails');
  });

  it('as today: a single photo, a photo of an album alone, two bills of one album (each its own photo)', async () => {
    const single = photo('front');
    pending.push([single]);
    await mod.scanTelegramInbox(deps());
    await mod._awaitParseQueue();
    expect(calls.archive).toEqual([
      { key: `tg-${single.message.message_id}`, name: `photo-${single.message.message_id}.jpg`, buffer: JPEG.front, contentType: undefined, argCount: 4 }
    ]);
    expect(rows()[0]).toMatchObject({ sourceFileName: `photo-${single.message.message_id}.jpg`, sourceMimeType: 'image/jpeg' });
    calls.archive = [];
    InboxItem.reset();
    const alone = photo('front', 'g4');
    await send(alone);
    expect(calls.archive.map((x) => [x.name, x.argCount])).toEqual([[`photo-${alone.message.message_id}.jpg`, 4]]);
    calls.archive = [];
    InboxItem.reset();
    const x = photo('front', 'g5');
    const y = photo('other', 'g5');
    await send(x, y);
    expect(rows()).toHaveLength(2);
    expect(calls.archive.map((c) => [c.name, c.contentType])).toEqual([
      [`photo-${y.message.message_id}.jpg`, undefined],
      [`photo-${x.message.message_id}.jpg`, undefined]
    ]);
    expect(pdfArchives()).toEqual([]);
  });
});

describe('the layout of the file: what the landlord app takes its pictures out of (webapps/landlord/src/utils/billFileKind.js)', () => {
  it('picturesPdf of the three test pictures writes EXACTLY the bytes of the landlord\u2019s fixture (its reader picturesOfPhotosPdf is tested on them)', async () => {
    const { readFile } = await import('fs/promises');
    const fixture = await readFile(new URL('../../../../webapps/landlord/src/__tests__/fixtures/photosPdf.js', import.meta.url), 'utf8');
    const quoted = (name) => new RegExp(`${name} =\\s*'([^']+)'`).exec(fixture)?.[1];
    const pictures = [...(/PICTURES = \[([^\]]+)\]/.exec(fixture)?.[1] || '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
    const mine = albumPictures();
    expect(pictures).toEqual([mine.front, mine.back, mine.back2].map((b) => b.toString('base64')));
    // a change of the writer's layout fails here: change the reader with it
    expect(picturesPdf([mine.front, mine.back, mine.back2]).toString('base64')).toBe(quoted('PHOTOS_PDF'));
  });
});

describe('the PLACE of the file: what the landlord app reads as «photographs» (webapps/landlord/src/utils/billFileKind.js)', () => {
  const doc = (name) => {
    const id = ++messageId;
    return {
      update_id: ++updateId,
      message: {
        message_id: id,
        chat: { id: 55 },
        date: 1,
        document: { file_id: `f:front:${id}`, file_name: name, mime_type: 'application/pdf', file_size: 10 }
      }
    };
  };
  const once = async (update) => {
    pending.push([update]);
    await mod.scanTelegramInbox(deps());
    await mod._awaitParseQueue();
  };

  it('tg-<N>/photos-<N>.pdf, the same N: the same literal examples as the landlord\u2019s billFileKind.test.jsx', async () => {
    messageId = 300; // the album's first message is 301
    const a = photo('front', 'n1');
    await send(a, photo('back', 'n1'));
    const [pdf] = pdfArchives();
    expect([pdf.key, pdf.name]).toEqual(['tg-301', 'photos-301.pdf']);
    expect(rows()[0].sourcePdfUrl).toBe('ΔΟΚΙΜΗ_ΑΛΦΑ-realm-a/bills/tg-301/photos-301.pdf');
    // a single photo keeps its own name, which the landlord app reads as a picture
    InboxItem.reset();
    calls.archive = [];
    messageId = 300;
    await once(photo('front'));
    expect(calls.archive[0].name).toBe('photo-301.jpg');
  });

  it('a DOCUMENT sent as photos-<its own message id>.pdf is kept under another name: that place is the album\u2019s alone', async () => {
    messageId = 300;
    await once(doc('photos-301.pdf'));
    expect(calls.archive.map((c) => [c.key, c.name])).toEqual([['tg-301', 'document-photos-301.pdf']]);
    expect(rows()[0]).toMatchObject({
      sourceFileName: 'document-photos-301.pdf',
      sourcePdfUrl: 'ΔΟΚΙΜΗ_ΑΛΦΑ-realm-a/bills/tg-301/document-photos-301.pdf'
    });
    messageId = 302;
    // another message's number, or another name: kept as sent
    InboxItem.reset();
    calls.archive = [];
    await once(doc('photos-999.pdf'));
    await once(doc('bill.pdf'));
    expect(calls.archive.map((c) => [c.key, c.name])).toEqual([
      ['tg-303', 'photos-999.pdf'],
      ['tg-304', 'bill.pdf']
    ]);
    expect(mod._notTheAlbumsName('photos-7.pdf', 7)).toBe('document-photos-7.pdf');
    expect(mod._notTheAlbumsName('photos-7.pdf', 8)).toBe('photos-7.pdf');
  });
});

describe('a file that cannot be built or stored never loses the bill: the read photo is archived, as today', () => {
  it('a picture that is not a JPEG: the read photo archived, the bill and its count kept, said once in the log', async () => {
    const a = photo('front', 'h1');
    const b = photo('notjpeg', 'h1');
    await send(a, b);
    expect(calls.archive.map((c) => [c.name, c.contentType, c.argCount])).toEqual([[`photo-${a.message.message_id}.jpg`, undefined, 4]]);
    expect(calls.archive[0].buffer).toEqual(JPEG.front);
    expect(rows()[0]).toMatchObject({ status: 'pending', photosWithoutBillDetails: 1, sourceFileName: `photo-${a.message.message_id}.jpg`, sourceMimeType: 'image/jpeg' });
    const said = lines.filter(([level, m]) => level === 'warn' && /was not built/.test(m));
    expect(said).toHaveLength(1);
    expect(said[0][1]).not.toMatch(/tok|ΔΟΚΙΜΗ/);
  });

  it('the PDF not stored (the bucket refuses it): the read photo archived instead', async () => {
    refusePdfArchive = true;
    const a = photo('front', 'h2');
    await send(a, photo('back', 'h2'));
    expect(calls.archive.map((c) => [c.name, c.contentType])).toEqual([
      [`photos-${a.message.message_id}.pdf`, 'application/pdf'],
      [`photo-${a.message.message_id}.jpg`, undefined]
    ]);
    expect(rows()[0]).toMatchObject({
      sourcePdfUrl: `ΔΟΚΙΜΗ_ΑΛΦΑ-realm-a/bills/tg-${a.message.message_id}/photo-${a.message.message_id}.jpg`,
      sourceFileName: `photo-${a.message.message_id}.jpg`,
      photosWithoutBillDetails: 1
    });
  });
});

describe('a restart between the album\u2019s photos and its file: built once, or the read photo: never a half PDF', () => {
  const BEFORE = new Date(NOW.getTime() - 60_000);
  const startedRow = (over = {}) => ({
    realmId: 'realm-a',
    source: 'telegram',
    status: 'processing',
    kind: 'bill',
    parsed: {},
    sourceFileName: 'photo-401.jpg',
    sourceMimeType: 'image/jpeg',
    telegramMessageId: 401,
    telegramFileId: 'f:front:401',
    mediaGroupId: 'r1',
    albumPages: [
      { messageId: 401, fileId: 'f:front:401' },
      { messageId: 402, fileId: 'f:back:402' }
    ],
    readStartedAt: BEFORE,
    ackMessageId: 9001,
    ackChatId: '55',
    createdDate: BEFORE,
    updatedDate: BEFORE,
    ...over
  });
  const hooks = () => ({ deps: deps(), editReply: async () => {}, botTokenFor: async () => 'tok' });

  it('read again on all its pages: the PDF built ONCE', async () => {
    await InboxItem.create(startedRow());
    await mod.sweepStalledProcessing(NOW, 0, hooks());
    await mod._awaitParseQueue();
    expect(pdfArchives()).toHaveLength(1);
    expect(embedded(pdfArchives()[0].buffer)).toEqual(['front', 'back']);
    expect(rows()[0]).toMatchObject({ status: 'pending', sourceMimeType: 'application/pdf', photosWithoutBillDetails: 1 });
  });

  it('a page not given again: the read photo archived (no PDF without it)', async () => {
    refuseDownload = new Set(['back2']);
    await InboxItem.create(
      startedRow({
        albumPages: [
          { messageId: 401, fileId: 'f:front:401' },
          { messageId: 402, fileId: 'f:back:402' },
          { messageId: 403, fileId: 'f:back2:403' }
        ]
      })
    );
    await mod.sweepStalledProcessing(NOW, 0, hooks());
    await mod._awaitParseQueue();
    expect(pdfArchives()).toEqual([]);
    expect(calls.archive.map((c) => c.name)).toEqual(['photo-401.jpg']);
    expect(lines.filter(([level, m]) => level === 'warn' && /its file is its read photo/.test(m))).toHaveLength(1);
  });
});
