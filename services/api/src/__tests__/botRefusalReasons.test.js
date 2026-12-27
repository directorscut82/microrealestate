/* eslint-env node, jest */
/**
 * CARD (27/12/2026) — a bill the bot cannot read says the TRUE reason, the same in the chat and
 * in the bell, on the REAL scanner (`_refusalOf`, `_refusalChatText`, the catch of the parse
 * worker, the start-up sweep; every outside call injected, the shared library stood in for).
 *   C1  an unsupported provider is named when its name is known (ΕΠΑ), no amount kept;
 *   C2  a reading cut by a restart is stored with its own code («interrupted»);
 *   C3  a PDF with its own text (300 characters or more) of no provider the app reads is not
 *       told «send it as a PDF»; a scanned PDF keeps today's sentence;
 *   C4  a photo in which no letter or digit was read says so;
 *   C6  a file that is neither a PDF nor a picture is «not recognised», a failure of the reader
 *       keeps today's sentence;
 *   and which files end as a card to record, a partly read card or a refusal does not move.
 * The words are the owner's (26/12/2026), compared letter for letter. Synthetic data only.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { jest } from '@jest/globals';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EL = JSON.parse(
  fs.readFileSync(
    path.resolve(HERE, '../../../../webapps/landlord/locales/el/common.json'),
    'utf8'
  )
);

const REALM = { realmId: 'realm-1', realmName: 'ΔΟΚΙΜΗ', botToken: 'tok', adminChatId: '55' };
const NOW = new Date('2026-12-20T10:00:00.000Z');
const PAGE_BREAK = '\n--- PAGE BREAK ---\n';
const PHOTO =
  ' Το Telegram συμπιέζει τις φωτογραφίες — στείλτε το ίδιο αρχείο ως ΑΡΧΕΙΟ (συνημμένο) για πλήρη ανάλυση.';

// THE OWNER'S WORDS (page «The bot and bills: five wordings to approve», W3, 26/12/2026)
const W = {
  c1Card: 'Ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.',
  c1Chat: 'Ελήφθη, αλλά ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.',
  c1Title: 'Μη υποστηριζόμενος πάροχος',
  c2Title: 'Η ανάγνωση διακόπηκε',
  c3Card: 'Δεν είναι λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA, τους οποίους διαβάζει η εφαρμογή. Αν είναι λογαριασμός άλλου παρόχου, καταχωρήστε τον χειροκίνητα στη δαπάνη.',
  c3Chat: 'Ελήφθη, αλλά δεν είναι λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA, τους οποίους διαβάζει η εφαρμογή. Αν είναι λογαριασμός άλλου παρόχου, καταχωρήστε τον χειροκίνητα στη δαπάνη.',
  c4Card: 'Δεν διαβάστηκε κανένα κείμενο στη φωτογραφία. Στείλτε τον λογαριασμό ως αρχείο PDF ή μια καθαρότερη φωτογραφία.',
  c4Chat: 'Ελήφθη, αλλά δεν διαβάστηκε κανένα κείμενο στη φωτογραφία. Στείλτε τον λογαριασμό ως αρχείο PDF ή μια καθαρότερη φωτογραφία.'
};
// TODAY'S WORDS, which every other case keeps
const TODAY = {
  notSupportedChat: 'Ελήφθη, αλλά ο πάροχος δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.',
  notSupportedCard: 'Ο πάροχος δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.',
  notRecognisedChat: 'Ελήφθη, αλλά δεν αναγνωρίστηκε ως λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA. Αν είναι λογαριασμός, στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία.',
  failed: 'Η ανάλυση απέτυχε απρόσμενα. Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.',
  interrupted: 'Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας). Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.',
  interruptedChat: 'Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας). Θα το βρείτε στις ειδοποιήσεις. Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.'
};
const failedChat = (photo) =>
  `Ελήφθη, αλλά δεν διαβάστηκε (${TODAY.failed}).${photo ? PHOTO : ''} Θα το βρείτε στις ειδοποιήσεις για χειροκίνητη καταχώρηση.`;
// the chat says «Ελήφθη, αλλά» before the bell's sentence
const chatOf = (bell) => `Ελήφθη, αλλά ${bell.charAt(0).toLocaleLowerCase('el')}${bell.slice(1)}`;

// a text of exactly n characters that are not white space, of no provider
const textOf = (n) => {
  const words = [];
  let c = 0;
  while (c + 8 <= n) {
    words.push('ΕΠΙΣΤΟΛΗ');
    c += 8;
  }
  if (n - c) words.push('Α'.repeat(n - c));
  return words.join(' \n ');
};
const BILL_TEXT = `ΔΕΗ Αριθμός παροχής 9 99977003-016 Περίοδος κατανάλωσης 04/1/2026 ${'ΛΟΓΑΡΙΑΣΜΟΣ ΚΑΤΑΝΑΛΩΣΗΣ '.repeat(20)}`;
const RECEIPT_TEXT = `ΔΕΗ Α.Ε. — ΑΠΟΔΕΙΞΗ ΠΛΗΡΩΜΗΣ Αριθμός παροχής 9 99977003-016 Ποσό πληρωμής *120,00€ ${'Κρατήστε την απόδειξη για χρήση στην επικοινωνία σας. '.repeat(8)}`;

// the first bytes of the files a landlord may send
const BYTES = {
  pdf: Buffer.from('%PDF-1.4\n%âãÏÓ\n1 0 obj'),
  jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]),
  png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]),
  webp: Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ')]),
  gif: Buffer.from('GIF89a\x01\x00\x01\x00', 'latin1'),
  tiff: Buffer.from([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0]),
  heic: Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypheic')]),
  // ISO media: a still picture by its brand (bytes 8..11), a video or a sound by any other
  avif: Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from('ftypavif')]),
  heif: Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmif1')]),
  mp4: Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypisom')]),
  mov: Buffer.concat([Buffer.from([0, 0, 0, 0x14]), Buffer.from('ftypqt  ')]),
  m4a: Buffer.concat([Buffer.from([0, 0, 0, 0x20]), Buffer.from('ftypM4A ')]),
  threegp: Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftyp3gp4')]),
  txt: Buffer.from('ΣΗΜΕΙΩΣΗ ΔΟΚΙΜΗΣ: αγορά λαμπτήρων για τη σκάλα.\n'),
  zip: Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0]),
  empty: Buffer.alloc(0),
  // a tiny text that starts like a PDF's name, not like its bytes
  pdfWord: Buffer.from('PDF ΔΟΚΙΜΗΣ')
};

let scanTelegramInbox;
let _awaitParseQueue;
let _refusalOf;
let _refusalChatText;
let sweepStalledProcessing;
let INBOX = [];

beforeAll(async () => {
  await jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      InboxItem: {
        find: (q) => ({
          limit: () => ({
            lean: async () =>
              INBOX.filter((d) => d.status === q.status && (!q.updatedDate || d.updatedDate < q.updatedDate.$lt))
          })
        }),
        // honours the whole filter: the sweep's `status: 'processing'` guard can say no
        updateOne: async (filter, update) => {
          const row = INBOX.find((d) =>
            // (a field asked as null matches an absent one, as the database does: the sweep's
            // counter guard of REREAD)
            Object.entries(filter).every(([k, v]) =>
              k === '_id' ? String(d._id) === String(v) : v === null ? d[k] == null : d[k] === v
            )
          );
          if (row) Object.assign(row, update.$set);
          return { matchedCount: row ? 1 : 0 };
        },
        findOne: () => ({ lean: async () => null }),
        exists: async () => null
      },
      Realm: { find: () => ({ lean: async () => [] }) },
      Building: {
        find: () => ({ lean: async () => [] }),
        findOne: () => ({ lean: async () => ({ expenses: [{ _id: 'e1', name: 'TB-Ρεύμα', startTerm: 2026010100 }] }) })
      },
      TelegramOffset: {},
      Property: { find: () => ({ lean: async () => [] }) },
      Tenant: { find: () => ({ lean: async () => [] }) },
      Bill: { find: () => ({ lean: async () => [] }), findOne: () => ({ lean: async () => null }) }
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    ServiceError: class ServiceError extends Error {},
    Crypto: { encrypt: (v) => v, decrypt: (v) => v },
    Service: {
      getInstance: () => ({ envConfig: { getValues: () => ({}) }, createServiceToken: async () => 't' })
    },
    Middlewares: {},
    OwnerStatement: { LOIPOI_LABEL: 'ΛΟΙΠΟΙ' },
    BuildingProjection: {},
    ShareBasis: {},
    BillTerm: {
      billTermFitsExpense: () => ({ fits: true }),
      computeChargeTerm: (bill) => {
        const d = bill?.issueDate || bill?.periodEnd;
        if (!d) return undefined;
        const dt = new Date(d);
        return dt.getUTCFullYear() * 1000000 + (dt.getUTCMonth() + 1) * 10000 + 100;
      }
    }
  }));
  const mod = await import('../jobs/telegramInboxScanner.js');
  scanTelegramInbox = mod.scanTelegramInbox;
  _awaitParseQueue = mod._awaitParseQueue;
  _refusalOf = mod._refusalOf;
  _refusalChatText = mod._refusalChatText;
  sweepStalledProcessing = mod.sweepStalledProcessing;
});

/** One message through the real poller and parse worker: what the row and the chat say. */
async function send({ parseResult, parseThrows, photo = false, bytes = BYTES.jpeg, document } = {}) {
  const state = { created: [], edits: [], matchCalls: [] };
  const message = {
    message_id: 1001,
    date: Math.floor(NOW.getTime() / 1000),
    chat: { id: 55 },
    ...(photo
      ? { photo: [{ file_id: 'p1', file_size: 10 }] }
      : { document: document || { file_id: 'f1', file_name: 'bill.jpg', mime_type: 'image/jpeg' } })
  };
  await scanTelegramInbox({
    now: () => NOW,
    findTelegramRealms: async () => [REALM],
    getOffset: async () => 0,
    setOffset: async () => {},
    getUpdates: async () => [{ update_id: 7, message }],
    downloadFile: async () => ({ buffer: bytes, fileName: 'x' }),
    parseBill: async () => {
      if (parseThrows) throw parseThrows;
      return parseResult;
    },
    findMatch: async (realmId, id) => {
      state.matchCalls.push(id);
      return { buildingId: 'b1', buildingName: 'TB-ΟΔΟΣ ΓΑΜΑ 7', expenseId: 'e1', expenseName: 'TB-Ρεύμα' };
    },
    findRecordedCopy: async () => null,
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
    sendReply: async () => 9001,
    editReply: async (_t, _c, _id, text) => {
      state.edits.push(text);
    }
  });
  await _awaitParseQueue();
  return { row: state.created[0], chat: state.edits[state.edits.length - 1], state };
}

// what the reader returns (billparser/index.ts parseBillPdf) for each kind of file
const epa = (extra = {}) => ({
  success: false,
  error: 'Ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα',
  rawText: `ΦΥΣΙΚΟ ΑΕΡΙΟ ΕΠΑ Φυσικό Αέριο ΠΟΣΟ ΠΛΗΡΩΜΗΣ 55,40 ${'ΚΑΤΑΝΑΛΩΣΗ '.repeat(30)}`,
  textSource: 'pdf-text',
  detectedProvider: 'epa',
  partial: { totalAmount: 55.4, rfCode: 'RF18999000000000000001', issueDate: new Date('2026-12-08T00:00:00Z') },
  ...extra
});
const noProvider = (rawText, textSource, partial = {}) => ({
  success: false,
  error: 'Δεν αναγνωρίστηκε ο πάροχος',
  rawText,
  textSource,
  partial
});

describe('C1 — an unsupported provider: its own title, named when known, no amount', () => {
  it('C1 ΕΠΑ by PDF and by photo: named in the chat and in the bell, only the provider kept', async () => {
    for (const photo of [false, true]) {
      const { row, chat, state } = await send({ parseResult: epa(photo ? { textSource: 'image-ocr' } : {}), photo });
      expect(row.readReason).toBe('notSupported');
      // nothing read is kept: no amount, no code, no date; nothing matched
      expect(row.parsed).toEqual({ provider: 'epa' });
      expect(state.matchCalls).toEqual([]);
      expect(row.parseError).toBe('Ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα');
      // no sentence about photos: a better photo of a gas bill does not help
      expect(chat).toBe(W.c1Chat);
    }
    expect(EL['The provider {{provider}} is not supported yet. Record the bill manually in the expense.'].replace('{{provider}}', 'ΕΠΑ')).toBe(W.c1Card);
    expect(W.c1Chat).toBe(chatOf(W.c1Card));
    expect(EL['Unsupported provider']).toBe(W.c1Title);
  });

  it.each([
    ['the reader names none («Μη υποστηριζόμενος πάροχος»)', { detectedProvider: undefined, error: 'Μη υποστηριζόμενος πάροχος' }],
    ['a provider code the name table does not hold', { detectedProvider: 'heron', error: 'Ο πάροχος HERON δεν υποστηρίζεται ακόμα' }],
    ['a code that is a name of every object («constructor»)', { detectedProvider: 'constructor', error: 'Μη υποστηριζόμενος πάροχος' }],
    ['«__proto__»', { detectedProvider: '__proto__', error: 'Μη υποστηριζόμενος πάροχος' }],
    ['an empty code', { detectedProvider: '', error: 'Μη υποστηριζόμενος πάροχος' }],
    ['a very long code', { detectedProvider: 'x'.repeat(5000), error: 'Μη υποστηριζόμενος πάροχος' }],
    ['null', { detectedProvider: null, error: 'Μη υποστηριζόμενος πάροχος' }],
    ['a code in capitals', { detectedProvider: 'EPA', error: 'Μη υποστηριζόμενος πάροχος' }]
  ])('C1 the name not known (%s): today\'s two sentences, nothing kept', async (_, extra) => {
    const { row, chat } = await send({ parseResult: epa(extra) });
    expect(row.readReason).toBe('notSupported');
    expect(row.parsed).toEqual({});
    expect(chat).toBe(TODAY.notSupportedChat);
    expect(chat).toBe(chatOf(EL['The provider is not supported yet. Record the bill manually in the expense.']));
  });

  it('C1 the chat\'s sentence of a refusal by its code', () => {
    expect(_refusalChatText({ reason: 'notSupported', provider: 'epa' }, { photo: true })).toBe(W.c1Chat);
    expect(_refusalChatText({ reason: 'notSupported' }, { photo: true })).toBe(TODAY.notSupportedChat);
    expect(_refusalChatText({ reason: 'notSupported', provider: 'toString' }, {})).toBe(TODAY.notSupportedChat);
    expect(_refusalOf(epa())).toEqual({ reason: 'notSupported', provider: 'epa' });
  });
});

describe('C3 — a PDF with its own text of no provider the app reads', () => {
  it('C3 300 characters of its own text: «Δεν είναι λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA…», not «send it as a PDF»', async () => {
    const { row, chat } = await send({
      parseResult: noProvider(textOf(300), 'pdf-text', { totalAmount: 120 }),
      bytes: BYTES.pdf,
      document: { file_id: 'f1', file_name: 'deya.pdf', mime_type: 'application/pdf' }
    });
    expect(row.readReason).toBe('otherProvider');
    expect(row.parsed).toEqual({});
    expect(chat).toBe(W.c3Chat);
    expect(chat).not.toMatch(/αρχείο PDF/);
    expect(EL['Not a ΔΕΗ, ΕΥΔΑΠ or NOVA bill, which the app reads. If it is a bill of another provider, record it manually in the expense.']).toBe(W.c3Card);
    expect(W.c3Chat).toBe(chatOf(W.c3Card));
  });

  it.each([
    ['299 characters of its own text', noProvider(textOf(299), 'pdf-text')],
    ['299 characters and page breaks (a break is not text)', noProvider(textOf(299) + PAGE_BREAK + PAGE_BREAK, 'pdf-text')],
    ['a SCANNED PDF of 2,000 characters read by OCR', noProvider(textOf(2000), 'pdf-ocr')],
    ['a photo of 2,000 characters', noProvider(textOf(2000), 'image-ocr')],
    ['no route reported (an old reader)', noProvider(textOf(2000), undefined)],
    ['a ΔΕΗ receipt with its own text (not in this order: W3 c)', { ...noProvider(RECEIPT_TEXT, 'pdf-text', { totalAmount: 120, billingIdNormalized: '999977003016', missingFields: ['period'] }), detectedProvider: 'deh', error: 'Δεν βρέθηκε περίοδος κατανάλωσης' }]
  ])('C3 today\'s sentence for %s', async (_, parseResult) => {
    const { row, chat } = await send({ parseResult, bytes: BYTES.pdf });
    expect(row.readReason).toBe('notRecognised');
    expect(chat).toBe(TODAY.notRecognisedChat);
  });

  it('C3 the rule on its boundary, by the real _refusalOf', () => {
    expect(_refusalOf(noProvider(textOf(300), 'pdf-text'))).toEqual({ reason: 'otherProvider' });
    expect(_refusalOf(noProvider(textOf(299), 'pdf-text'))).toEqual({ reason: 'notRecognised' });
    // a ΕΥΔΑΠ PDF read in part keeps its own reason
    expect(
      _refusalOf({ ...noProvider(textOf(400), 'pdf-text', { missingFields: ['totalAmount'] }), detectedProvider: 'eydap' })
    ).toEqual({ reason: 'partialNotCompletable', provider: 'eydap' });
    expect(_refusalChatText({ reason: 'otherProvider' }, { photo: true })).toBe(W.c3Chat);
  });
});

describe('C4 — a photo in which no text was read', () => {
  it('C4 a photo with not one letter or digit: «Δεν διαβάστηκε κανένα κείμενο…», then the sentence about photos', async () => {
    const { row, chat } = await send({ parseResult: noProvider('', 'image-ocr'), photo: true });
    expect(row.readReason).toBe('noText');
    expect(row.parsed).toEqual({});
    expect(chat).toBe(W.c4Chat + PHOTO);
    expect(EL['No text was read in the photo. Send the bill as a PDF file or a clearer photo.']).toBe(W.c4Card);
    expect(W.c4Chat).toBe(chatOf(W.c4Card));
  });

  it.each([
    ['white space only', ' \n \t '],
    ['marks only', '— · – ,. |'],
    ['null', null],
    ['absent', undefined]
  ])('C4 a picture whose text is %s is a photo with no text', (_, rawText) => {
    expect(_refusalOf(noProvider(rawText, 'image-ocr'))).toEqual({ reason: 'noText' });
  });

  it('C4 a picture sent as a FILE: the same sentence, without the sentence about compressed photos', async () => {
    const { row, chat } = await send({ parseResult: noProvider('', 'image-ocr') });
    expect(row.readReason).toBe('noText');
    expect(chat).toBe(W.c4Chat);
  });

  it.each([
    ['only digits', '4071 2093 5562'],
    ['one digit', '7'],
    ['three letters', 'ΑΒΓ'],
    ['one Latin letter', 'x']
  ])('C4 a photo with some text read (%s): today\'s sentence', async (_, rawText) => {
    const { row, chat } = await send({ parseResult: noProvider(rawText, 'image-ocr'), photo: true });
    expect(row.readReason).toBe('notRecognised');
    expect(chat).toBe(TODAY.notRecognisedChat + PHOTO);
  });

  it('C4 a scanned PDF with no text: today\'s sentence (it is no photo)', async () => {
    const { row, chat } = await send({ parseResult: noProvider('', 'pdf-ocr'), bytes: BYTES.pdf });
    expect(row.readReason).toBe('notRecognised');
    expect(chat).toBe(TODAY.notRecognisedChat);
  });
});

describe('C6 — a file that is neither a PDF nor a picture', () => {
  const unsupported = new Error('Input buffer contains unsupported image format');
  it.each([
    ['a .txt', BYTES.txt, { file_id: 'f1', file_name: 'note.txt', mime_type: 'text/plain' }],
    ['a .zip', BYTES.zip, { file_id: 'f1', file_name: 'notes.zip', mime_type: 'application/zip' }],
    ['a .docx (a zip)', BYTES.zip, { file_id: 'f1', file_name: 'letter.docx' }],
    ['an empty file', BYTES.empty, { file_id: 'f1', file_name: 'empty.txt' }],
    ['a text file named .pdf', BYTES.txt, { file_id: 'f1', file_name: 'bill.pdf', mime_type: 'application/pdf' }],
    ['a text that begins with «PDF»', BYTES.pdfWord, { file_id: 'f1', file_name: 'x.txt' }],
    ['an .mp4 (ISO media, a video)', BYTES.mp4, { file_id: 'f1', file_name: 'RV-video.mp4', mime_type: 'video/mp4' }],
    ['a .mov (ISO media, a video)', BYTES.mov, { file_id: 'f1', file_name: 'RV-video.mov', mime_type: 'video/quicktime' }],
    ['an .m4a (ISO media, a sound)', BYTES.m4a, { file_id: 'f1', file_name: 'note.m4a', mime_type: 'audio/mp4' }],
    ['a .3gp (ISO media, a video)', BYTES.threegp, { file_id: 'f1', file_name: 'clip.3gp' }]
  ])('C6 %s: today\'s «δεν αναγνωρίστηκε…», no sentence in brackets', async (_, bytes, document) => {
    const { row, chat } = await send({ parseThrows: unsupported, bytes, document });
    expect(row.readReason).toBe('notRecognised');
    expect(row.parsed).toEqual({});
    expect(chat).toBe(TODAY.notRecognisedChat);
    expect(chat).not.toMatch(/\(|απρόσμενα/);
  });

  it.each([
    ['a PDF', BYTES.pdf, false],
    ['a JPEG', BYTES.jpeg, false],
    ['a PNG', BYTES.png, false],
    ['a WEBP', BYTES.webp, false],
    ['a GIF', BYTES.gif, false],
    ['a TIFF', BYTES.tiff, false],
    ['a HEIC (ISO media, a picture)', BYTES.heic, false],
    ['an AVIF (ISO media, a picture)', BYTES.avif, false],
    ['a HEIF «mif1» (ISO media, a picture)', BYTES.heif, false],
    ['a photo', BYTES.jpeg, true]
  ])('C6 a failure inside the reader on %s keeps today\'s sentence', async (_, bytes, photo) => {
    const { row, chat } = await send({ parseThrows: new Error('the OCR ran out of memory'), bytes, photo });
    expect(row.readReason).toBeUndefined();
    expect(row.parseError).toBe(TODAY.failed);
    expect(chat).toBe(failedChat(photo));
  });
});

describe('C2 — a reading cut by a restart: a stored code', () => {
  it('C2 the sweep stores «interrupted»; its sentence and the chat\'s stay as today', async () => {
    const edits = [];
    INBOX = [
      { _id: 'i1', status: 'processing', kind: 'bill', ackMessageId: 5, ackChatId: '55', updatedDate: new Date(NOW.getTime() - 60000) },
      { _id: 'i2', status: 'pending', kind: 'bill', parseError: 'x', updatedDate: new Date(NOW.getTime() - 60000) }
    ];
    const released = await sweepStalledProcessing(NOW, 0, {
      botTokenFor: async () => 'tok',
      editReply: async (_t, _c, _m, text) => {
        edits.push(text);
      }
    });
    expect(released).toBe(1);
    expect(INBOX[0]).toMatchObject({ status: 'pending', readReason: 'interrupted', parseError: TODAY.interrupted });
    expect(edits).toEqual([TODAY.interruptedChat]);
    // a row the sweep does not release is not touched
    expect(INBOX[1].readReason).toBeUndefined();
    expect(EL['Reading interrupted']).toBe(W.c2Title);
  });
});

describe('must-hold 3 — what can be recorded does not move', () => {
  it('a full read, a partly read ΔΕΗ bill and every refusal keep today\'s kind of card', async () => {
    const full = await send({
      parseResult: {
        success: true,
        rawText: BILL_TEXT,
        textSource: 'pdf-text',
        bill: {
          provider: 'deh',
          billingId: '9 99977003-016',
          billingIdNormalized: '999977003016',
          totalAmount: 120,
          periodStart: new Date('2026-10-05T00:00:00Z'),
          periodEnd: new Date('2026-11-04T00:00:00Z'),
          issueDate: new Date('2026-12-12T00:00:00Z')
        }
      }
    });
    expect(full.row.parseError).toBeUndefined();
    expect('readReason' in full.row).toBe(false);
    expect(full.row.parsed.totalAmount).toBe(120);

    const partial = await send({
      parseResult: {
        success: false,
        error: 'Δεν βρέθηκε περίοδος κατανάλωσης',
        rawText: BILL_TEXT,
        textSource: 'pdf-text',
        detectedProvider: 'deh',
        partial: { billingId: '9 99977003-016', billingIdNormalized: '999977003016', totalAmount: 120, missingFields: ['period'] }
      }
    });
    expect(partial.row.readReason).toBe('partial');
    expect(partial.row.parsed.totalAmount).toBe(120);

    // each refusal keeps no amount and stays a refusal (a parseError: the confirm refuses it)
    for (const r of [
      await send({ parseResult: epa() }),
      await send({ parseResult: noProvider(textOf(300), 'pdf-text', { totalAmount: 120 }), bytes: BYTES.pdf }),
      await send({ parseResult: noProvider('', 'image-ocr', { totalAmount: 120 }), photo: true }),
      await send({ parseThrows: new Error('x'), bytes: BYTES.txt })
    ]) {
      expect(r.row.parseError).toBeTruthy();
      expect(r.row.parsed.totalAmount).toBeUndefined();
      expect(r.state.matchCalls).toEqual([]);
    }
  });
});
