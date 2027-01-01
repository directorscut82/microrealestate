/* eslint-env node, jest */
/**
 * (ALBUM-1) A restart and an album. The start-up sweep keeps its once-only counter (REREAD):
 *  - an album row that still gathered (no `readStartedAt`) is opened again: its pages are given
 *    again by their file ids, the quiet window armed, and the rest of the album joins as Telegram
 *    delivers it again (its offsets were not stored);
 *  - an album row whose reading had begun is read again on ALL its pages, once.
 * The real sweep, scanner and queue, against the InboxItem stand-in of fixtures/albumStandIn.js;
 * Telegram and the reader are stand-ins. Every name, chat, code and amount is invented.
 */
import { jest } from '@jest/globals';
import { makeInboxStandIn } from './fixtures/albumStandIn.js';

const BillTerm = await import('../../../common/src/utils/billterm.js');
const InboxItem = makeInboxStandIn();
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
  logger: { info() {}, warn() {}, error() {}, debug() {} },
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

const QUIET = 80;
const NOW = new Date('2026-12-20T10:00:00.000Z');
const BEFORE = new Date(NOW.getTime() - 60_000);
const REALM = { realmId: 'realm-a', realmName: 'ΔΟΚΙΜΗ ΑΛΦΑ', botToken: 'tok', adminChatId: '55' };
const NB = '\u00a0';
const W1 = (n) => `Ελήφθησαν ${n} φωτογραφίες. Τις διαβάζω ως έναν λογαριασμό…`;
const W2 = 'Η ανάγνωση διακόπηκε από επανεκκίνηση. Τη διαβάζω ξανά…';
// the second line of a bill's message when a photo with nothing of a bill stays with it (the owner's words, 02/01/2027)
const WITH1 = (outcome) =>
  `${outcome}\n1 φωτογραφία χωρίς στοιχεία λογαριασμού φυλάχτηκε ως σελίδα του. Αν ήταν άλλος λογαριασμός, στείλτε την ξανά μόνη της.`;
const PENDING = (amount) => `Ελήφθη ο λογαριασμός (${amount}) — εκκρεμεί επιβεβαίωση στις ειδοποιήσεις της εφαρμογής.`;
const INTERRUPTED =
  'Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας). Θα το βρείτε στις ειδοποιήσεις. Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.';

const nameOf = (b) => String(b).replace(/^pic:/, '');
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
// a plain back of the bill: a document's text, nothing of a bill (it rides with the album's one bill)
const BACK = { success: false, detectedProvider: 'deh', textSource: 'image-ocr', rawText: 'ΔΕΗ '.repeat(100), partial: {} };
let ALONE = {};
// each photo read on its own: p1 / c1 / front are bills, back / p2 plain backs
const readingOf = (n) => ALONE[n] ?? (n === 'p1' || n === 'front' ? full(100, '999000001') : n === 'p2' || n === 'back' ? BACK : full(50, '999000001'));
const calls = { parseBill: [], downloads: [] };
let chatLog = [];
let pending = [];
let offset = 0;
let nextBotMessage = 9500;

const deps = () => ({
  now: () => NOW,
  findTelegramRealms: async () => [REALM],
  getOffset: async () => offset,
  setOffset: async (_r, id) => {
    offset = id;
  },
  getUpdates: async () => pending.shift() || [],
  notePoll: async () => {},
  downloadFile: async (_t, fileId) => {
    calls.downloads.push(fileId);
    return { buffer: Buffer.from(`pic:${fileId.split(':')[1]}`), fileName: 'x' };
  },
  parseBill: async (b) => {
    calls.parseBill.push(nameOf(b));
    return readingOf(nameOf(b));
  },
  findMatch: async () => null,
  findRecordedCopy: async () => null,
  tryRecapture: async () => false,
  archiveSource: async () => null,
  sendReply: async (_t, _c, text) => {
    const id = ++nextBotMessage;
    chatLog.push(['send', id, text]);
    return id;
  },
  editReply: async (_t, _c, id, text) => {
    chatLog.push(['edit', id, text]);
  },
  handleVoiceCommand: undefined,
  extractPdfText: async () => ''
});
const hooks = () => ({ deps: deps(), editReply: deps().editReply, botTokenFor: async () => 'tok' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function settled() {
  await sleep(QUIET * 3);
  await mod._awaitParseQueue();
}
const page = (name, id) => ({ messageId: id, fileId: `f:${name}:${id}` });
/** An album's row as the tick wrote it and a dead process left it. */
function albumRow(over = {}) {
  const pages = over.albumPages ?? [page('p1', 201)];
  return {
    realmId: 'realm-a',
    source: 'telegram',
    status: 'processing',
    kind: 'bill',
    parsed: {},
    sourceFileName: `photo-${pages[0].messageId}.jpg`,
    sourceMimeType: 'image/jpeg',
    telegramMessageId: pages[0].messageId,
    telegramFileId: pages[0].fileId,
    mediaGroupId: 'ga',
    albumPages: pages,
    ackMessageId: 9001,
    ackChatId: '55',
    createdDate: BEFORE,
    updatedDate: BEFORE,
    ...over
  };
}
const photoUpdate = (name, id, group = 'ga') => ({
  update_id: 700 + id,
  message: { message_id: id, chat: { id: 55 }, photo: [{ file_id: `f:${name}:${id}`, file_size: 1 }], media_group_id: group }
});

beforeAll(() => mod._setAlbumQuietMs?.(QUIET));
afterAll(() => mod._setAlbumQuietMs?.());
beforeEach(() => {
  InboxItem.reset();
  ALONE = {};
  for (const k of Object.keys(calls)) calls[k] = [];
  chatLog = [];
  pending = [];
  offset = 0;
});

describe('ALBUM-1 must hold 6: a restart between two photos, and a restart during the reading', () => {
  it('a restart between two photos: the album gathers again, page 2 joins it, ONE card (W2 → W1 → the outcome)', async () => {
    await InboxItem.create(albumRow());
    await mod.sweepStalledProcessing(NOW, 0, hooks());
    expect(InboxItem.docs[0]).toMatchObject({ status: 'processing', readAttempts: 1 });
    expect(InboxItem.docs[0]).not.toHaveProperty('readStartedAt');
    pending.push([photoUpdate('p2', 203)]);
    await mod.scanTelegramInbox(deps());
    await settled();
    expect(InboxItem.docs).toHaveLength(1);
    expect(InboxItem.docs[0].albumPages.map((p) => p.messageId)).toEqual([201, 203]);
    expect(calls.parseBill).toEqual(['p1', 'p2']);
    expect(chatLog).toEqual([
      ['edit', 9001, W2],
      ['edit', 9001, W1(2)],
      ['edit', 9001, WITH1(PENDING(`100,00${NB}€`))]
    ]);
    expect(InboxItem.docs[0]).toMatchObject({ status: 'pending', readAttempts: 1, photosWithoutBillDetails: 1 });
  });

  it('page 2 delivered before the start-up sweep opened the album: the poller holds it, ONE reading', async () => {
    await InboxItem.create(albumRow());
    pending.push([photoUpdate('p2', 203)]);
    await mod.scanTelegramInbox(deps());
    // the sweep that comes after finds the row held by this process and leaves it
    await mod.sweepStalledProcessing(NOW, 0, hooks());
    await settled();
    expect(InboxItem.docs).toHaveLength(1);
    expect(calls.parseBill).toEqual(['p1', 'p2']);
    // page 1 was not held by this process: given again by its file id
    expect(calls.downloads).toContain('f:p1:201');
    expect(chatLog.map(([, , t]) => t)).toEqual([W1(2), WITH1(PENDING(`100,00${NB}€`))]);
  });

  it('a restart during the reading: read again ONCE, on all its pages; a second restart gives today\u2019s sentence', async () => {
    await InboxItem.create(albumRow({ albumPages: [page('p1', 201), page('p2', 202)], readStartedAt: BEFORE }));
    await mod.sweepStalledProcessing(NOW, 0, hooks());
    await mod._awaitParseQueue();
    expect(calls.downloads.sort()).toEqual(['f:p1:201', 'f:p2:202']);
    expect(calls.parseBill).toEqual(['p1', 'p2']);
    expect(chatLog).toEqual([
      ['edit', 9001, W2],
      ['edit', 9001, WITH1(PENDING(`100,00${NB}€`))]
    ]);
    expect(InboxItem.docs[0]).toMatchObject({ status: 'pending', readAttempts: 1, photosWithoutBillDetails: 1 });

    // the same row cut again (its counter says it was read again once): today's sentence, no reading
    InboxItem.reset();
    chatLog = [];
    calls.parseBill = [];
    await InboxItem.create(albumRow({ albumPages: [page('p1', 201), page('p2', 202)], readStartedAt: BEFORE, readAttempts: 1 }));
    await mod.sweepStalledProcessing(NOW, 0, hooks());
    await mod._awaitParseQueue();
    expect(calls.parseBill).toEqual([]);
    expect(InboxItem.docs[0]).toMatchObject({ status: 'pending', readReason: 'interrupted' });
    expect(chatLog).toEqual([['edit', 9001, INTERRUPTED]]);
  });

  it('a restart during the reading of a bill kept with its LATER page (a back sent first): each page read from its own picture', async () => {
    // the row of an album's other bill: keyed by its first page's message (the back), kept with the front's file
    await InboxItem.create(
      albumRow({
        albumPages: [page('back', 301), page('front', 302)],
        telegramMessageId: 301,
        telegramFileId: 'f:front:302',
        readStartedAt: BEFORE
      })
    );
    await mod.sweepStalledProcessing(NOW, 0, hooks());
    await mod._awaitParseQueue();
    // the sweep gave the kept file again; the back is given again by its own file id
    expect(calls.downloads).toEqual(['f:front:302', 'f:back:301']);
    expect(calls.parseBill).toEqual(['back', 'front']);
    expect(InboxItem.docs[0]).toMatchObject({ status: 'pending', readAttempts: 1, photosWithoutBillDetails: 1 });
  });

  it('a restart during the reading of two bills, after the second\u2019s row was written: two rows, no third', async () => {
    ALONE = { c1: full(58, '999000011'), c2: full(76, '999000022') };
    await InboxItem.create(albumRow({ albumPages: [page('c1', 201), page('c2', 202)], readStartedAt: BEFORE }));
    await InboxItem.create(
      albumRow({ albumPages: [page('c2', 202)], readStartedAt: BEFORE, ackMessageId: 9002, createdDate: NOW, updatedDate: BEFORE })
    );
    await mod.sweepStalledProcessing(NOW, 0, hooks());
    await mod._awaitParseQueue();
    expect(InboxItem.docs).toHaveLength(2);
    expect(InboxItem.docs.map((r) => [r.telegramMessageId, r.status, r.parsed.totalAmount])).toEqual([
      [201, 'pending', 58],
      [202, 'pending', 76]
    ]);
    expect(chatLog.filter(([k]) => k === 'send')).toEqual([]);
  });
});
