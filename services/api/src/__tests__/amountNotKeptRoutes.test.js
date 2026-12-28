/* eslint-env node, jest */
/**
 * AMOUNT-G (D1, D3): a bill whose amount the second reader did not confirm IS a bill, its amount
 * to be typed. Every caller that decides «a bill, which bill, which expense» from the parse takes
 * it the road the accepted bill takes, ending in the card of a bill whose amount was not read:
 *   - the window (`parseBills`): matched to the SAME expense as the accepted bill, by every number
 *     it printed (a ΕΥΔΑΠ expense recorded by its account number), no amount;
 *   - the bot: the row of a bill read in part (`partial`, the amount named), matched as the
 *     accepted bill, nothing of an amount stored; a short ΔΕΗ reading too (no length gate);
 *   - the re-capture of a receipt's code: a photographed bill is ingested, never taken for the
 *     re-shot.
 * The REAL parseBillPdf runs (the recogniser stubbed: the lines and boxes of an invented page), the
 * REAL matcher, scanner and window; the organisation is in memory. Synthetic data only: the
 * 9990000xx band, invented names, round amounts.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { jest } from '@jest/globals';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OCR = fs.readFileSync(path.join(HERE, 'fixtures/eydap-ocr.synthetic.txt'), 'utf8');
const STRING = '20269990000100020000075872026060309990001';
const R1 = 'r1';

// ── the recogniser: the next photo's lines and boxes ───────────────────────────────────
let PAGE = { text: '', layout: [] };
jest.unstable_mockModule('../managers/billparser/ocr.js', () => ({
  ocrImage: async () => PAGE.text,
  ocrImageLines: async () => PAGE,
  rasterizePdfToImages: async () => [],
  ocrImageWithBoxes: async () => ({ lines: [], origWidth: 0, origHeight: 0 }),
  recropAndOcr: async () => ''
}));

// ── the organisation, in memory ─────────────────────────────────────────────────────────
// the ΕΥΔΑΠ expense was recorded by the bill's ACCOUNT number, not by its meter (the primary)
const BUILDING = {
  _id: 'b0000000000000000000a001',
  realmId: R1,
  name: 'ΟΔΟΣ ΑΛΦΑ 1',
  expenses: [
    { _id: 'e0000000000000000000a001', name: 'ΔΟΚΙΜΗ Νερό', type: 'water_common', billingId: '99900011122 003', startTerm: 2026010100 },
    { _id: 'e0000000000000000000a002', name: 'ΔΟΚΙΜΗ Ρεύμα', type: 'electricity_common', billingId: '999977001', startTerm: 2026010100 }
  ],
  units: [],
  sharedMeters: []
};
const query = (v) => ({ lean: async () => structuredClone(v) });
const real = await import('@microrealestate/common');
let STORED = [];
jest.unstable_mockModule('@microrealestate/common', () => ({
  ...real,
  Collections: {
    Building: {
      find: (q) => query(q?.realmId === R1 ? [BUILDING] : []),
      findOne: () => query(BUILDING)
    },
    // AMOUNT-G-2 (F-a): the bills a month holds (none unless a test stores one), as the copy check asks
    Bill: {
      find: (q) =>
        query(
          STORED.filter(
            (b) => String(b.expenseId) === String(q?.expenseId) && Number(b.term) === Number(q?.term)
          )
        ),
      findOne: () => query(null),
      distinct: async () => []
    },
    InboxItem: {},
    Realm: { find: () => query([]) },
    TelegramOffset: {},
    Property: { find: () => query([]) },
    Tenant: { find: () => query([]) }
  },
  logger: { info() {}, warn() {}, error() {}, debug() {} }
}));

const { parseBillPdf } = await import('../managers/billparser/index.js');
const { parseBills } = await import('../managers/billmanager.js');
const scanner = await import('../jobs/telegramInboxScanner.js');
const { billIdentityKey } = await import('../managers/billidentity.js');
const recapture = await import('../managers/recapturesession.js');

// ── the invented pages ─────────────────────────────────────────────────────────────────
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const box = (x, y, w = 140, h = 20) => ({ points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] });
function layoutOf(text, placed = []) {
  const lines = text.split('\n');
  const L = lines.map((_, i) => box(40, 40 * i + 20, 300));
  for (const [s, n, b] of placed) L[lines.flatMap((l, i) => (l === s ? [i] : []))[n]] = b;
  return L;
}
const MONEYBOX = [['ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :', 0, box(440, 3000, 150)], ['75,87', 2, box(1150, 3003, 60)]];
const SUBTOTAL = [['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 0, box(40, 3100, 260)], ['75,87', 1, box(700, 3102, 60)]];
// ΕΥΔΑΠ: both amounts on their rows (kept), or the subtotal with no row (the amount not kept)
const WATER_KEPT = { text: OCR, layout: layoutOf(OCR, [...MONEYBOX, ...SUBTOTAL]) };
const WATER_DEMOTED = { text: OCR, layout: layoutOf(OCR, MONEYBOX) };
// ΔΕΗ: a short reading (well under 300 characters) printing its total once: today reads 100,00
const DEH_ONE = ['ΔΕΗ Α.Ε.', 'Αριθμός παροχής', '9 99977001-016', 'Περίοδος κατανάλωσης 09/05/2026 - 09/06/2026',
  'ΕΞΟΦΛΗΣΗ ΕΩΣ', '15/07/2026', 'Συνολικό ποσό πληρωμής', '*100,00€'].join('\n');
const ELECTRIC_DEMOTED = {
  text: DEH_ONE,
  layout: layoutOf(DEH_ONE, [['Συνολικό ποσό πληρωμής', 0, box(40, 3000, 260)], ['*100,00€', 0, box(1600, 3001, 90)]])
};
const read = async (page) => {
  PAGE = page;
  return parseBillPdf(PNG);
};

async function windowRow(page) {
  PAGE = page;
  let out;
  await parseBills({ realm: { _id: R1 }, files: [{ buffer: PNG, originalname: 'tb-bill.png' }] }, { json: (x) => (out = x) });
  return (Array.isArray(out) ? out : out.results)[0];
}

describe('the readings themselves', () => {
  it('kept, and not kept: the same bill, its amount alone removed', async () => {
    const kept = await read(WATER_KEPT);
    const demoted = await read(WATER_DEMOTED);
    expect([kept.success, kept.bill.paymentCode]).toEqual([true, STRING]);
    expect([demoted.success, demoted.amountNotKept, demoted.partial.paymentCode]).toEqual([false, true, STRING]);
    const electric = await read(ELECTRIC_DEMOTED);
    expect([electric.success, electric.amountNotKept, electric.partial.billingIdNormalized]).toEqual([false, true, '999977001016']);
    expect(electric.rawText.replace(/\s/g, '').length).toBeLessThan(300);
  });
});

describe('the window (parseBills): a demoted bill is matched to the same expense as the accepted one', () => {
  it('a demoted ΕΥΔΑΠ bill keeps its match by the account number, and its payment code; no amount', async () => {
    const kept = await windowRow(WATER_KEPT);
    expect(kept.success).toBe(true);
    expect(kept.match).toEqual({
      buildingId: BUILDING._id,
      buildingName: BUILDING.name,
      expenseId: 'e0000000000000000000a001',
      expenseName: 'ΔΟΚΙΜΗ Νερό'
    });
    const demoted = await windowRow(WATER_DEMOTED);
    expect(demoted.success).toBe(false);
    // AMOUNT-G-2: the card of a bill to record, its amount typed: what was read, never an amount
    expect(demoted.amountToType).toBe(true);
    for (const k of ['totalAmount', 'chargeableAmount', 'priorBalance']) expect(demoted.parsed[k]).toBeUndefined();
    expect(demoted.match).toEqual(kept.match);
    expect([demoted.unitMatch, demoted.sharedMeterMatch]).toEqual([kept.unitMatch, kept.sharedMeterMatch]);
    expect(demoted.partial.paymentCode).toBe(kept.parsed.paymentCode);
    expect(demoted.partial.missingFields).toEqual(['totalAmount']);
    for (const k of ['totalAmount', 'chargeableAmount', 'priorBalance']) expect(demoted.partial[k]).toBeUndefined();
  });

  it('AMOUNT-G-2: a ΕΥΔΑΠ photo whose amount the first reader did not read at all: the same card to type it on', async () => {
    // every amount label lost: today reads the bill whole but for its amount (no second reader asked)
    const UNREAD = OCR.split('\n').filter((l) => !/ΠΛΗΡΩΤΕΟ|ΜΕΡΙΚΟ|ΠΟΣΟ ΠΛΗΡ|ΑΠΟ\s|ΠΙΣΤΩΤΙΚΟ|ΚΕΡΜΑΤΑ|ΥΠΕΡ\s+ΤΡΙΤΩΝ/.test(l) && l !== STRING).join('\n');
    const row = await windowRow({ text: UNREAD, layout: layoutOf(UNREAD) });
    expect([row.success, row.amountNotKept, row.partial.missingFields, row.amountToType]).toEqual([false, undefined, ['totalAmount'], true]);
    for (const k of ['totalAmount', 'chargeableAmount', 'priorBalance']) expect(row.parsed[k]).toBeUndefined();
  });
  it('a demoted ΔΕΗ bill: matched by its supply number, as when accepted', async () => {
    const demoted = await windowRow(ELECTRIC_DEMOTED);
    expect([demoted.success, demoted.match?.expenseId, demoted.partial.totalAmount]).toEqual([false, 'e0000000000000000000a002', undefined]);
  });
});

// ── the bot, through the real poller and parse worker (the telegram suites' way) ─────────
const REALM = { realmId: R1, realmName: 'ΔΟΚΙΜΗ', botToken: 'tok', adminChatId: '55' };
const NOW = new Date('2026-07-20T10:00:00.000Z');
async function send(page, { recordedCopy = false } = {}) {
  PAGE = page;
  const state = { created: [], edits: [], replies: [] };
  const message = { message_id: 1001, date: Math.floor(NOW.getTime() / 1000), chat: { id: 55 }, photo: [{ file_id: 'p1', file_size: 10 }] };
  const real = scanner._defaultDeps();
  await scanner.scanTelegramInbox({
    now: () => NOW,
    findTelegramRealms: async () => [REALM],
    getOffset: async () => 0,
    setOffset: async () => {},
    getUpdates: async () => [{ update_id: 7, message }],
    downloadFile: async () => ({ buffer: PNG, fileName: 'bill.png' }),
    parseBill: parseBillPdf,
    findMatch: real.findMatch,
    // AMOUNT-G-2 (F-a): the poller's own copy check where a test asks for it (it reads STORED)
    findRecordedCopy: recordedCopy ? real.findRecordedCopy : async () => null,
    hasInboxItem: async () => false,
    createInboxItem: async (doc) => {
      const row = { _id: `item-${state.created.length + 1}`, ...doc };
      state.created.push(row);
      return row._id;
    },
    updateInboxItem: async (id, patch) => {
      Object.assign(state.created.find((r) => r._id === id), patch);
      return true;
    },
    tryRecapture: async () => false,
    extractPdfText: async () => '',
    parseLeaseText: () => null,
    parseE9Text: () => null,
    classifyLease: async () => ({ kind: 'new', matchedTenantId: null }),
    archiveSource: async () => null,
    sendReply: async (_t, _c, text) => {
      state.replies.push(text);
      return 9001;
    },
    editReply: async (_t, _c, _id, text) => {
      state.edits.push(text);
    }
  });
  await scanner._awaitParseQueue();
  return { row: state.created[0], chat: state.edits[state.edits.length - 1] };
}
// AMOUNT-G-2: the owner's sentence (28/12/2026): the bill waits under the bell, its amount typed there
const AMOUNT_NOT_READ =
  'Ελήφθη ο λογαριασμός, αλλά δεν διαβάστηκε το ποσό. Εκκρεμεί επιβεβαίωση στις ειδοποιήσεις της εφαρμογής.';

describe('the bot: a demoted bill is not taken for «not a bill»', () => {
  it('a demoted ΕΥΔΑΠ photo: a bill read in part, the amount named, matched as the accepted one, nothing chargeable', async () => {
    const kept = await send(WATER_KEPT);
    expect(kept.row.parseError).toBeUndefined();
    expect(kept.row.suggestedMatch?.expenseId).toBe('e0000000000000000000a001');
    const { row, chat } = await send(WATER_DEMOTED);
    expect([row.status, row.readReason]).toEqual(['pending', 'partial']);
    expect(row.parsed).toMatchObject({ provider: 'eydap', paymentCode: STRING, missingFields: ['totalAmount'] });
    expect([row.parsed.totalAmount, row.parsed.chargeableAmount]).toEqual([undefined, undefined]);
    expect(row.suggestedMatch).toEqual(kept.row.suggestedMatch);
    expect(chat).toBe(AMOUNT_NOT_READ);
  });

  it('a demoted short ΔΕΗ photo: the card of the amount not read, not «not recognised»', async () => {
    const { row, chat } = await send(ELECTRIC_DEMOTED);
    expect([row.readReason, row.parsed.provider, row.parsed.billingIdNormalized]).toEqual(['partial', 'deh', '999977001016']);
    expect(row.parsed.totalAmount).toBeUndefined();
    expect(row.suggestedMatch?.expenseId).toBe('e0000000000000000000a002');
    expect(chat).toBe(AMOUNT_NOT_READ);
    expect(scanner._refusalOf(await read(ELECTRIC_DEMOTED))).toEqual({ reason: 'partial', missing: ['totalAmount'] });
  });

  it('the re-capture path: a photographed demoted bill is a bill to ingest, never the re-shot of a code', async () => {
    // the session's clock is the process's (activeSessionForRealm reads Date.now())
    const at = Date.now();
    const msgDate = Math.floor(at / 1000) + 5;
    for (const page of [ELECTRIC_DEMOTED, WATER_DEMOTED]) {
      recapture._clearAll();
      recapture.startSession(R1, 'rf', at, 'tb-unbound');
      PAGE = page;
      expect(await scanner._defaultDeps().tryRecapture(REALM, PNG, msgDate)).toBe(false);
      expect(recapture.getSession('tb-unbound', at)?.status).toBe('waiting');
    }
    // bound to ANOTHER bill: the demoted ΔΕΗ bill is not that bill (its supply number is read)
    recapture._clearAll();
    recapture.startSession(R1, 'rf', at, 'tb-bound', '999999999016');
    PAGE = ELECTRIC_DEMOTED;
    expect(await scanner._defaultDeps().tryRecapture(REALM, PNG, msgDate)).toBe(false);
    recapture._clearAll();
  });
});

// ── AMOUNT-G-2 (F-a): the copy check of a bill whose amount was not kept ──────────────────────────
// The bill of its month, stored as confirmBills stores it: keyed by the amount it was recorded with
// (the amount as read when it was accepted then; the TYPED amount when it was typed on its card).
const storedFor = (parsed, term, totalAmount) => ({
  _id: 'bill-1',
  realmId: R1,
  buildingId: BUILDING._id,
  expenseId: 'e0000000000000000000a002',
  term,
  totalAmount,
  identityKey: billIdentityKey({ ...parsed, totalAmount })
});
const COPY_SAID = /^Ελήφθη\. Ο λογαριασμός αυτός έχει ήδη καταχωρηθεί \(/;

describe('F-a: the same photo of a bill already recorded is called a copy, before any «amount not read»', () => {
  afterEach(() => {
    STORED = [];
  });

  it('the bot, through the poller\'s own copy check: recorded when accepted, and recorded with a typed amount', async () => {
    const first = await send(ELECTRIC_DEMOTED, { recordedCopy: true });
    expect(first.chat).toBe(AMOUNT_NOT_READ);
    const term = Number(first.row.parsed.proposedTerm);
    // recorded then with the amount the reader read (100,00), and recorded with a typed amount (95,00)
    for (const [amount, said] of [[100, /100,00\s€/], [95, /95,00\s€/]]) {
      STORED = [storedFor(first.row.parsed, term, amount)];
      const again = await send(ELECTRIC_DEMOTED, { recordedCopy: true });
      expect(again.chat).toMatch(COPY_SAID);
      expect(again.chat).toMatch(said);
      expect(again.row.readReason).toBe('partial');
    }
    // another bill of that month (another period) is no copy
    STORED = [{ ...storedFor(first.row.parsed, term, 95), identityKey: billIdentityKey({ ...first.row.parsed, periodStart: '2026-04-09T00:00:00.000Z', totalAmount: 95 }) }];
    expect((await send(ELECTRIC_DEMOTED, { recordedCopy: true })).chat).toBe(AMOUNT_NOT_READ);
  });

  it('the window: its card says the month holds this very bill', async () => {
    const first = await windowRow(ELECTRIC_DEMOTED);
    expect([first.amountToType, first.copy]).toEqual([true, undefined]);
    STORED = [storedFor(first.parsed, Number(first.parsed.proposedTerm), 95)];
    const again = await windowRow(ELECTRIC_DEMOTED);
    expect([again.amountToType, again.copy, again.existingAmounts]).toEqual([true, true, [95]]);
  });
});

describe('a bill read in part for another reason: as before', () => {
  // the period not read: today's partial, its amount read and shown; no card to type it on (a reading
  // long enough not to be taken for «not a bill», as a real page is)
  const NO_PERIOD = [
    ...DEH_ONE.replace('Περίοδος κατανάλωσης 09/05/2026 - 09/06/2026', 'Περίοδος κατανάλωσης').split('\n'),
    ...Array.from({ length: 6 }, (_, i) => `ΟΔΟΣ ΑΛΦΑ ${i + 1} ΑΘΗΝΑ ΔΟΚΙΜΗ ΑΛΦΑ ΣΤΟΙΧΕΙΑ ΠΕΛΑΤΗ ΠΑΡΟΧΗΣ ΚΑΙ ΛΟΓΑΡΙΑΣΜΟΥ`)
  ].join('\n');
  const PAGE_NO_PERIOD = { text: NO_PERIOD, layout: layoutOf(NO_PERIOD) };

  it('the bot\'s reply and the window\'s card', async () => {
    const { row, chat } = await send(PAGE_NO_PERIOD);
    expect(chat.replace(/\s/g, ' ')).toBe(
      'Ελήφθη ο λογαριασμός (100,00 €), αλλά δεν διαβάστηκε η περίοδος κατανάλωσης. Καταχωρήστε τον από το κτίριο, στην Εισαγωγή λογαριασμών.'
    );
    expect(row.parsed.missingFields).toEqual(['period']);
    const card = await windowRow(PAGE_NO_PERIOD);
    expect([card.success, card.amountToType, card.parsed]).toEqual([false, undefined, undefined]);
  });
});
