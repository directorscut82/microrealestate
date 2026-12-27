/* eslint-env node, jest */
/**
 * BOTCARD (25/12/2026) — a bill sent to the bot, on the REAL scanner (the telegram suites'
 * way: every outside call injected, the shared library stood in for).
 *   A  a ΔΕΗ BILL the reader refused over ONE unread part keeps what it read (the provider,
 *      the amount, the supply, the dates, the code), the reason, and is matched to its
 *      expense as a full read is — to be SHOWN: it is recorded from the building (REPAIR-1
 *      R1); a document not shown to be a bill (a long receipt) is «not recognised»; a ΕΥΔΑΠ /
 *      NOVA bill read in part keeps nothing (its partial holds only what is OWED);
 *   C  one reason, the same in the chat and in the bell (the bell's Greek is the landlord
 *      app's locale, read here), and a copy of a recorded bill of ITS month is told so (R4);
 *   E  no message of the bot holds a tax number, also inside a name read wrong (R2);
 *   F  the payment code picture, by the upload window's function; ΕΥΔΑΠ's only from its
 *      41-digit payment string (R3).
 * Synthetic data only: the 9990000xx band, invented names, round amounts.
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
const NBSP = '\u00a0';
const DEC = 2026120100;
const TAX_ID = '999000043';
// what a whole bill's text is (billparser `looksLikeFullBillText`: 300 characters and more)
const BILL_TEXT = `ΔΕΗ Αριθμός παροχής 9 99977003-016 Περίοδος κατανάλωσης 04/1/2026 ${'ΛΟΓΑΡΙΑΣΜΟΣ ΚΑΤΑΝΑΛΩΣΗΣ '.repeat(20)}`;
// the review's long receipt: a supply, an amount, no period — evidence of payment, not a bill
const RECEIPT_TEXT = `ΔΕΗ Α.Ε. — ΑΠΟΔΕΙΞΗ ΠΛΗΡΩΜΗΣ Η συναλλαγή ολοκληρώθηκε επιτυχώς. Αριθμός παροχής 9 99977003-016 Ποσό πληρωμής *120,00€ ${'Κρατήστε την απόδειξη για χρήση στην επικοινωνία σας. '.repeat(8)}`;
// stored bills the default copy look reads (Collections.Bill.find, by its term)
let STORED = [];
const SHORT_TEXT = 'ΔΕΗ ΑΠΟΔΕΙΞΗ ΠΛΗΡΩΜΗΣ 120,00';
const MATCH = {
  buildingId: 'b1',
  buildingName: 'TB-ΟΔΟΣ ΓΑΜΑ 7',
  expenseId: 'e1',
  expenseName: 'TB-Ρεύμα κοινόχρηστων'
};

let scanTelegramInbox;
let _awaitParseQueue;
let _refusalChatText;
let paymentCodeOf;
let billIdentityKey;
let _withoutTaxNumbers;

beforeAll(async () => {
  await jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      InboxItem: {
        find: () => ({ limit: () => ({ lean: async () => [] }) }),
        updateOne: async () => ({ matchedCount: 1 }),
        findOne: () => ({ lean: async () => null }),
        exists: async () => null
      },
      Realm: { find: () => ({ lean: async () => [] }) },
      Building: {
        find: () => ({ lean: async () => [] }),
        // the matched expense, active since January 2026: no term warning
        findOne: () => ({
          lean: async () => ({ expenses: [{ _id: 'e1', name: MATCH.expenseName, startTerm: 2026010100 }] })
        })
      },
      TelegramOffset: {},
      Property: { find: () => ({ lean: async () => [] }) },
      Tenant: { find: () => ({ lean: async () => [] }) },
      Bill: {
        find: (q) => ({ lean: async () => STORED.filter((b) => Number(b.term) === Number(q.term)) }),
        findOne: () => ({ lean: async () => null })
      }
    },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    ServiceError: class ServiceError extends Error {},
    Crypto: { encrypt: (v) => v, decrypt: (v) => v },
    Service: {
      getInstance: () => ({
        envConfig: { getValues: () => ({}) },
        createServiceToken: async () => 't'
      })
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
  _refusalChatText = mod._refusalChatText;
  _withoutTaxNumbers = mod._withoutTaxNumbers;
  ({ paymentCodeOf } = await import('../managers/billparser/index.js'));
  ({ billIdentityKey } = await import('../managers/billidentity.js'));
});

// every text the scanner sent in this file (E: none may hold a tax number)
const SENT = [];

/** One message through the real poller and parse worker; what the row and the chat say. */
async function send({
  parseResult,
  photo = false,
  match = MATCH,
  recordedCopy = null,
  copyFails = false,
  realCopyLook = false,
  document,
  pdfText = '',
  lease
} = {}) {
  const state = { created: [], edits: [], replies: [], matchCalls: [], copyCalls: [] };
  const message = {
    message_id: 1001,
    date: Math.floor(NOW.getTime() / 1000),
    chat: { id: 55 },
    ...(photo
      ? { photo: [{ file_id: 'p1', file_size: 10 }] }
      : { document: document || { file_id: 'f1', file_name: 'bill.jpg', mime_type: 'image/jpeg' } })
  };
  const deps = {
    now: () => NOW,
    findTelegramRealms: async () => [REALM],
    getOffset: async () => 0,
    setOffset: async () => {},
    getUpdates: async () => [{ update_id: 7, message }],
    downloadFile: async () => ({ buffer: Buffer.from('x'), fileName: 'bill.jpg' }),
    parseBill: async () => parseResult,
    findMatch: async (realmId, billingIdNormalized) => {
      state.matchCalls.push(billingIdNormalized);
      return match;
    },
    ...(realCopyLook
      ? {}
      : {
          findRecordedCopy: async (realmId, at, parsed) => {
            state.copyCalls.push({ at, parsed });
            if (copyFails) throw new Error('the database is down');
            return recordedCopy;
          }
        }),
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
    extractPdfText: async () => pdfText,
    parseLeaseText: () => lease,
    parseE9Text: () => null,
    classifyLease: async () => ({ kind: 'new', matchedTenantId: null }),
    archiveSource: async () => null,
    sendReply: async (_t, _c, text) => {
      state.replies.push(text);
      SENT.push(text);
      return 9001;
    },
    editReply: async (_t, _c, _id, text) => {
      state.edits.push(text);
      SENT.push(text);
    }
  };
  await scanTelegramInbox(deps);
  await _awaitParseQueue();
  return { row: state.created[0], chat: state.edits[state.edits.length - 1], state };
}

// ── what the readers return (billparser/index.ts parseBillPdf), invented figures ──
const dehPartial = (partial, error = 'Δεν βρέθηκε περίοδος κατανάλωσης', rawText = BILL_TEXT) => ({
  success: false,
  error,
  rawText,
  textSource: 'image-ocr',
  detectedProvider: 'deh',
  partial
});
// the census's photo: the amount, the supply, the issue and due days, the RF read; one period day misread
const PERIOD_UNREAD = {
  billingId: '9 99977003-016',
  billingIdNormalized: '999977003016',
  totalAmount: 120,
  issueDate: new Date('2026-12-12T00:00:00Z'),
  dueDate: new Date('2027-01-08T00:00:00Z'),
  rfCode: 'RF18999000000000000001',
  missingFields: ['period']
};
const FULL = {
  success: true,
  rawText: BILL_TEXT,
  bill: {
    provider: 'deh',
    billingId: '9 99977003-016',
    billingIdNormalized: '999977003016',
    totalAmount: 120,
    periodStart: new Date('2026-10-05T00:00:00Z'),
    periodEnd: new Date('2026-11-04T00:00:00Z'),
    issueDate: new Date('2026-12-12T00:00:00Z'),
    rfCode: 'RF18999000000000000001'
  }
};

// the bell's sentence of a code (InboxBell: these keys), as the Greek landlord reads it
const BELL = {
  notSupported: EL['The provider is not supported yet. Record the bill manually in the expense.'],
  notSupportedNamed: (provider) =>
    EL['The provider {{provider}} is not supported yet. Record the bill manually in the expense.'].replace('{{provider}}', provider),
  otherProvider:
    EL['Not a ΔΕΗ, ΕΥΔΑΠ or NOVA bill, which the app reads. If it is a bill of another provider, record it manually in the expense.'],
  noText: EL['No text was read in the photo. Send the bill as a PDF file or a clearer photo.'],
  notRecognised:
    EL['Not recognised as a ΔΕΗ, ΕΥΔΑΠ or NOVA bill. If it is a bill, send it as a PDF file or a clearer photo.'],
  partialNotCompletable: (provider) =>
    EL[
      'The {{provider}} bill was only partly read. Send it as a PDF file or a clearer photo, or record it manually in the expense.'
    ].replace('{{provider}}', provider)
};
const PHOTO =
  ' Το Telegram συμπιέζει τις φωτογραφίες — στείλτε το ίδιο αρχείο ως ΑΡΧΕΙΟ (συνημμένο) για πλήρη ανάλυση.';
// the chat says «Ελήφθη, αλλά» before the bell's sentence
const chatOf = (bell) => `Ελήφθη, αλλά ${bell.charAt(0).toLocaleLowerCase('el')}${bell.slice(1)}`;

describe('A — a ΔΕΗ bill read in part keeps what was read', () => {
  it('the census photo (a period day misread): amount, supply, dates, code and reason kept; matched; no period', async () => {
    const { row, state } = await send({ parseResult: dehPartial(PERIOD_UNREAD), photo: true });
    expect(row.status).toBe('pending');
    expect(row.readReason).toBe('partial');
    expect(row.parseError).toBe('Δεν βρέθηκε περίοδος κατανάλωσης');
    expect(row.parsed).toMatchObject({
      provider: 'deh',
      billingId: '9 99977003-016',
      billingIdNormalized: '999977003016',
      totalAmount: 120,
      issueDate: PERIOD_UNREAD.issueDate,
      dueDate: PERIOD_UNREAD.dueDate,
      rfCode: PERIOD_UNREAD.rfCode,
      proposedTerm: DEC,
      missingFields: ['period']
    });
    expect(row.parsed.periodStart).toBeUndefined();
    expect(row.parsed.periodEnd).toBeUndefined();
    expect(state.matchCalls).toEqual(['999977003016']);
    expect(row.suggestedMatch).toEqual(MATCH);
    // a bill not read in full is not looked up as a copy at the bot (its period is unknown)
    expect(state.copyCalls).toEqual([]);
  });

  it('an inverted period (ΔΕΗ names no missing field): the period is the missing part, its days dropped', async () => {
    const { row } = await send({
      parseResult: dehPartial(
        {
          ...PERIOD_UNREAD,
          periodStart: new Date('2026-11-04T00:00:00Z'),
          periodEnd: new Date('2026-10-05T00:00:00Z'),
          missingFields: []
        },
        'Μη έγκυρες ημερομηνίες περιόδου κατανάλωσης'
      )
    });
    expect(row.readReason).toBe('partial');
    expect(row.parsed.missingFields).toEqual(['period']);
    expect(row.parsed.periodStart).toBeUndefined();
  });

  it('only the supply unread (amount and period read): partial, nothing to match it by', async () => {
    const { row, state } = await send({
      parseResult: dehPartial(
        {
          totalAmount: 75.4,
          periodStart: new Date('2026-10-05T00:00:00Z'),
          periodEnd: new Date('2026-11-04T00:00:00Z'),
          issueDate: new Date('2026-12-12T00:00:00Z'),
          missingFields: ['billingId']
        },
        'Δεν βρέθηκε αριθμός παροχής'
      )
    });
    expect(row.readReason).toBe('partial');
    expect(row.parsed.missingFields).toEqual(['billingId']);
    expect(row.parsed.totalAmount).toBe(75.4);
    expect(state.matchCalls).toEqual([]);
    expect(row.suggestedMatch).toBeNull();
  });

  it.each([
    [
      'a receipt (no supply, no period)',
      dehPartial({ totalAmount: 120, rfCode: 'RF18999000000000000001', missingFields: ['billingId', 'period'] }, 'Δεν βρέθηκε αριθμός παροχής')
    ],
    [
      'the review\'s long receipt (a supply and an amount, no consumption period)',
      dehPartial({ billingId: '9 99977003-016', billingIdNormalized: '999977003016', totalAmount: 120, missingFields: ['period'] }, 'Δεν βρέθηκε περίοδος κατανάλωσης', RECEIPT_TEXT)
    ],
    [
      'a short text (a zoom, a receipt) even with one part unread',
      dehPartial(PERIOD_UNREAD, 'Δεν βρέθηκε περίοδος κατανάλωσης', SHORT_TEXT)
    ],
    ['only an amount', dehPartial({ totalAmount: 120, missingFields: ['billingId', 'period'] }, 'Δεν βρέθηκε αριθμός παροχής')],
    [
      'a letter (no provider)',
      { success: false, error: 'Δεν αναγνωρίστηκε ο πάροχος', rawText: BILL_TEXT, partial: { totalAmount: 120 } }
    ]
  ])('%s: nothing read — no amount kept, no match', async (_, parseResult) => {
    const { row, state } = await send({ parseResult });
    expect(row.readReason).toBe('notRecognised');
    expect(row.parsed).toEqual({});
    expect(state.matchCalls).toEqual([]);
  });

  it('a ΕΥΔΑΠ bill with a previous balance read in part: never a card to complete, nothing to charge', async () => {
    const { row, state } = await send({
      parseResult: {
        success: false,
        error: 'Ο λογαριασμός ΕΥΔΑΠ διαβάστηκε μερικώς (λείπει: period)',
        rawText: BILL_TEXT,
        detectedProvider: 'eydap',
        // ΠΛΗΡΩΤΕΟ 300 = 100 of the period + 200 of arrears: the partial holds only the 300
        partial: { billingId: '999900047', billingIdNormalized: '999900047', totalAmount: 300, missingFields: ['period'] }
      }
    });
    expect(row.readReason).toBe('partialNotCompletable');
    expect(row.parsed).toEqual({ provider: 'eydap' });
    expect(row.parsed.totalAmount).toBeUndefined();
    expect(state.matchCalls).toEqual([]);
  });
});

describe('C — one reason, the same in the chat and in the bell', () => {
  it('gas (the parser names a provider the app does not read): named as the app writes it (CARD C1)', async () => {
    const { row, chat } = await send({
      parseResult: { success: false, error: 'Ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα', rawText: BILL_TEXT, detectedProvider: 'epa', partial: {} },
      photo: true
    });
    expect(row.readReason).toBe('notSupported');
    expect(row.parsed).toEqual({ provider: 'epa' });
    expect(chat).toBe(
      'Ελήφθη, αλλά ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.'
    );
    expect(BELL.notSupportedNamed('ΕΠΑ')).toBe(
      'Ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.'
    );
    expect(chat).toBe(chatOf(BELL.notSupportedNamed('ΕΠΑ')));
  });

  it('an unsupported provider whose name is not known: today\'s two sentences (CARD C1)', async () => {
    const { row, chat } = await send({
      parseResult: { success: false, error: 'Μη υποστηριζόμενος πάροχος', rawText: BILL_TEXT, partial: {} },
      photo: true
    });
    expect(row.readReason).toBe('notSupported');
    expect(row.parsed).toEqual({});
    expect(chat).toBe(
      'Ελήφθη, αλλά ο πάροχος δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.'
    );
    expect(BELL.notSupported).toBe(
      'Ο πάροχος δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.'
    );
    expect(chat).toBe(chatOf(BELL.notSupported));
  });

  it('CARD C3, C4, C6: a PDF\'s own text of no provider read, a photo with no text, a file that is neither', async () => {
    const pdf = await send({
      parseResult: { success: false, error: 'Δεν αναγνωρίστηκε ο πάροχος', rawText: BILL_TEXT.replace(/ΔΕΗ/g, 'ΔΕΥΑ'), textSource: 'pdf-text', partial: {} }
    });
    expect(pdf.row.readReason).toBe('otherProvider');
    expect(pdf.chat).toBe(chatOf(BELL.otherProvider));
    const blank = await send({ parseResult: { success: false, error: 'Δεν αναγνωρίστηκε ο πάροχος', rawText: '', textSource: 'image-ocr', partial: {} }, photo: true });
    expect(blank.row.readReason).toBe('noText');
    expect(blank.chat).toBe(chatOf(BELL.noText) + PHOTO);
    // note.txt: the default download is the letter «x», neither a PDF nor a picture; the reader throws
    const note = await send({ parseResult: { then: (_, fail) => fail(new Error('Input buffer contains unsupported image format')) } });
    expect(note.row.readReason).toBe('notRecognised');
    expect(note.chat).toBe(chatOf(BELL.notRecognised));
  });

  it('nothing recognised (a letter): never «a better photo will not help», never «record the bill»', async () => {
    const letter = { success: false, error: 'Δεν αναγνωρίστηκε ο πάροχος', rawText: BILL_TEXT, partial: {} };
    const file = await send({ parseResult: letter });
    expect(file.row.readReason).toBe('notRecognised');
    expect(file.chat).toBe(
      'Ελήφθη, αλλά δεν αναγνωρίστηκε ως λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA. Αν είναι λογαριασμός, στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία.'
    );
    expect(file.chat).toBe(chatOf(BELL.notRecognised));
    // a photo: the sentence about Telegram compressing photos follows, in the chat only
    const photo = await send({ parseResult: letter, photo: true });
    expect(photo.chat).toBe(chatOf(BELL.notRecognised) + PHOTO);
    for (const said of [file.chat, photo.chat, BELL.notRecognised]) {
      expect(said).not.toMatch(/Καλύτερη φωτογραφία δεν θα βοηθήσει|καταχωρήστε τον λογαριασμό/i);
    }
  });

  it('a receipt of a recorded bill is «not recognised», not «record the bill»', async () => {
    const { chat } = await send({
      parseResult: dehPartial({ totalAmount: 120, missingFields: ['billingId', 'period'] }, 'Δεν βρέθηκε αριθμός παροχής', SHORT_TEXT)
    });
    expect(chat).toBe(chatOf(BELL.notRecognised));
  });

  it('a ΕΥΔΑΠ / NOVA bill read in part: its own reason, with the provider and no English field name', async () => {
    for (const [provider, label] of [['eydap', 'ΕΥΔΑΠ'], ['nova', 'NOVA']]) {
      const { row, chat } = await send({
        parseResult: {
          success: false,
          error: `Ο λογαριασμός ${label} διαβάστηκε μερικώς (λείπει: totalAmount)`,
          rawText: BILL_TEXT,
          detectedProvider: provider,
          partial: { missingFields: ['totalAmount'] }
        },
        photo: true
      });
      expect(row.readReason).toBe('partialNotCompletable');
      expect(chat).toBe(
        `Ελήφθη ο λογαριασμός ${label}, αλλά διαβάστηκε μόνο εν μέρει. Στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία, ή καταχωρήστε τον χειροκίνητα στη δαπάνη.${PHOTO}`
      );
      expect(BELL.partialNotCompletable(label)).toBe(
        `Ο λογαριασμός ${label} διαβάστηκε μόνο εν μέρει. Στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία, ή καταχωρήστε τον χειροκίνητα στη δαπάνη.`
      );
      expect(chat).toBe(`Ελήφθη ο λογαριασμός ${label}, αλλά ${BELL.partialNotCompletable(label).replace(/^Ο λογαριασμός \S+ /, '')}${PHOTO}`);
      expect(chat).not.toMatch(/totalAmount|period|billingId/);
    }
  });

  it('partly read: the amount and the part not read, the same parts the card names', async () => {
    const { chat } = await send({ parseResult: dehPartial(PERIOD_UNREAD), photo: true });
    expect(chat).toBe(
      `Ελήφθη ο λογαριασμός (120,00${NBSP}€), αλλά δεν διαβάστηκε η περίοδος κατανάλωσης. Καταχωρήστε τον από το κτίριο, στην Εισαγωγή λογαριασμών.`
    );
    // the bell's card names the same part, through the same words
    expect(EL['the consumption period']).toBe('η περίοδος κατανάλωσης');
    expect(EL['Not read: {{part}}.']).toBe('Δεν διαβάστηκε: {{part}}.');
    // …and where it is recorded, as the chat says
    expect(EL['Record the bill from the building: Import Bills.']).toBe(
      'Καταχωρήστε τον λογαριασμό από το κτίριο: Εισαγωγή λογαριασμών.'
    );
  });

  it('partly read, two parts, the amount among them: no amount in brackets, «δεν διαβάστηκαν»', () => {
    expect(_refusalChatText({ reason: 'partial', missing: ['totalAmount', 'period'] }, { amount: undefined })).toBe(
      'Ελήφθη ο λογαριασμός, αλλά δεν διαβάστηκαν το ποσό και η περίοδος κατανάλωσης. Καταχωρήστε τον από το κτίριο, στην Εισαγωγή λογαριασμών.'
    );
    expect(_refusalChatText({ reason: 'partial', missing: ['totalAmount'] }, {})).toBe(
      'Ελήφθη ο λογαριασμός, αλλά δεν διαβάστηκε το ποσό. Καταχωρήστε τον από το κτίριο, στην Εισαγωγή λογαριασμών.'
    );
    expect(_refusalChatText({ reason: 'partial', missing: ['billingId'] }, { amount: 75.4 })).toBe(
      `Ελήφθη ο λογαριασμός (75,40${NBSP}€), αλλά δεν διαβάστηκε ο αριθμός παροχής. Καταχωρήστε τον από το κτίριο, στην Εισαγωγή λογαριασμών.`
    );
    // every part the chat names is the bell's word for it
    for (const key of ['the amount', 'the consumption period', 'the supply number']) {
      expect(
        _refusalChatText({ reason: 'partial', missing: ['billingId', 'totalAmount', 'period'] }, {})
      ).toContain(EL[key]);
    }
    expect(EL['{{list}} and {{last}}']).toBe('{{list}} και {{last}}');
  });

  it('a copy of a recorded bill: «έχει ήδη καταχωρηθεί», never «εκκρεμεί επιβεβαίωση»', async () => {
    const { row, chat, state } = await send({
      parseResult: FULL,
      recordedCopy: { totalAmount: 120, term: DEC }
    });
    expect(chat).toBe(`Ελήφθη. Ο λογαριασμός αυτός έχει ήδη καταχωρηθεί (120,00${NBSP}€, Δεκέμβριος 2026).`);
    // looked up in the matched expense's month, with the bill as read
    expect(state.copyCalls).toHaveLength(1);
    expect(state.copyCalls[0].at).toEqual({ buildingId: 'b1', expenseId: 'e1' });
    expect(state.copyCalls[0].parsed.proposedTerm).toBe(DEC);
    // the card as today: a pending bill card, no reason
    expect(row.parseError).toBeUndefined();
    expect(row.readReason).toBeUndefined();
  });

  it('a full read that is no copy: as before', async () => {
    const { row, chat } = await send({ parseResult: FULL });
    expect(chat).toBe(
      `Ελήφθη ο λογαριασμός (120,00${NBSP}€) — εκκρεμεί επιβεβαίωση στις ειδοποιήσεις της εφαρμογής.`
    );
    expect('readReason' in row).toBe(false);
    expect(row.parsed.missingFields).toBeUndefined();
  });

  it('R4: «έχει ήδη καταχωρηθεί» only for a copy in ITS month; another month\'s look-alike is no proof', async () => {
    const key = billIdentityKey(FULL.bill);
    STORED = [{ _id: 'b1', term: DEC, totalAmount: 120, identityKey: key }];
    expect((await send({ parseResult: FULL, realCopyLook: true })).chat).toBe(
      `Ελήφθη. Ο λογαριασμός αυτός έχει ήδη καταχωρηθεί (120,00${NBSP}€, Δεκέμβριος 2026).`
    );
    // November's €90 bill of the same supply and RF (the review's case 8): the December one is pending
    STORED = [{ _id: 'b2', term: 2026110100, totalAmount: 90, identityKey: key, rfCode: FULL.bill.rfCode }];
    expect((await send({ parseResult: FULL, realCopyLook: true })).chat).toBe(
      `Ελήφθη ο λογαριασμός (120,00${NBSP}€) — εκκρεμεί επιβεβαίωση στις ειδοποιήσεις της εφαρμογής.`
    );
    STORED = [];
  });

  it('a failed copy look does not lose the bill', async () => {
    const { row, chat } = await send({ parseResult: FULL, copyFails: true });
    expect(row.status).toBe('pending');
    expect(row.parseError).toBeUndefined();
    expect(chat).toMatch(/εκκρεμεί επιβεβαίωση/);
  });
});

describe('F — the payment code\'s picture, drawn by the upload window\'s own function', () => {
  const withCode = {
    ...FULL,
    textSource: 'pdf-text',
    bill: { ...FULL.bill, rfCode: 'RF22999314159265358979301', paymentCode: '000000120003' }
  };
  it('a ΔΕΗ bill with its RF and amount code: the IRIS QR the window draws, its kind, the route that read it', async () => {
    const { row } = await send({ parseResult: withCode });
    const drawn = await paymentCodeOf(withCode.bill);
    expect(drawn.paymentCodeKind).toBe('qr');
    expect(row.irisCodeBase64).toBe(drawn.irisCodeBase64);
    expect(row.paymentCodeKind).toBe('qr');
    expect(row.parsed.textSource).toBe('pdf-text');
  });
  it('a ΕΥΔΑΠ bill: the barcode of its payment string', async () => {
    const eydap = {
      success: true,
      rawText: BILL_TEXT,
      textSource: 'image-ocr',
      bill: { ...FULL.bill, provider: 'eydap', rfCode: undefined, paymentCode: '20260009990009090000275872027010509990002' }
    };
    const { row } = await send({ parseResult: eydap });
    expect(row.paymentCodeKind).toBe('barcode');
    expect(row.irisCodeBase64).toBe((await paymentCodeOf(eydap.bill)).irisCodeBase64);
  });
  it('R3: a ΕΥΔΑΠ PDF gives its 18-digit document number, not the payment string: no barcode', async () => {
    const DOCUMENT_NUMBER = '202600099900090905';
    expect(await paymentCodeOf({ provider: 'eydap', paymentCode: DOCUMENT_NUMBER })).toEqual({});
    const eydapPdf = {
      success: true,
      rawText: BILL_TEXT,
      textSource: 'pdf-text',
      bill: { ...FULL.bill, provider: 'eydap', rfCode: undefined, paymentCode: DOCUMENT_NUMBER }
    };
    const { row } = await send({ parseResult: eydapPdf });
    expect(row.irisCodeBase64).toBeUndefined();
    expect(row.paymentCodeKind).toBeUndefined();
  });

  it('no amount code: no picture (the window draws none); a partly read bill: none either', async () => {
    expect((await send({ parseResult: FULL })).row.irisCodeBase64).toBeUndefined();
    const partly = await send({
      parseResult: dehPartial({ ...PERIOD_UNREAD, paymentCode: '000000120003' })
    });
    expect(partly.row.irisCodeBase64).toBeUndefined();
    expect(partly.row.parsed.textSource).toBe('image-ocr');
  });
});

describe('E — no message of the bot holds a tax number', () => {
  it('a lease: the tenant is named, his tax number is not', async () => {
    const { row, chat } = await send({
      document: { file_id: 'f2', file_name: 'misthotirio.pdf', mime_type: 'application/pdf' },
      pdfText: 'ΑΠΟΔΕΙΞΗ ΥΠΟΒΟΛΗΣ ΔΗΛΩΣΗΣ ΠΛΗΡΟΦΟΡΙΑΚΩΝ ΣΤΟΙΧΕΙΩΝ ΜΙΣΘΩΣΗΣ ΑΚΙΝΗΤΗΣ ΠΕΡΙΟΥΣΙΑΣ',
      lease: {
        tenants: [{ name: 'ΔΟΚΙΜΗ ΒΗΤΑ', taxId: TAX_ID }],
        properties: [{ address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' } }],
        totalMonthlyRent: 300
      }
    });
    expect(row.kind).toBe('leaseImport');
    expect(chat).toBe(
      'Ελήφθη το μισθωτήριο (ΔΟΚΙΜΗ ΒΗΤΑ) — ανοίξτε τις ειδοποιήσεις της εφαρμογής για έλεγχο και εισαγωγή. Δεν καταχωρήθηκε τίποτα αυτόματα.'
    );
    // the bell's own title keeps it: it is not sent to Telegram
    expect(row.importDoc.summary.title).toBe(`ΔΟΚΙΜΗ ΒΗΤΑ · ΑΦΜ ${TAX_ID}`);
  });

  it('R2: a name the lease reader got wrong (two tenants, «Α.Φ.Μ: » with a space) carries no tax number to the chat', async () => {
    const wrong = `ΔΟΚΙΜΗ ΒΗΤΑ (Α.Φ.Μ: ${TAX_ID}) A/A 2 ΟΝΟΜΑΤΕΠΩΝΥΜΟ/ΕΠΩΝΥΜΙΑ ΔΟΚΙΜΗ ΓΑΜΑ`;
    const { chat } = await send({
      document: { file_id: 'f3', file_name: 'lease-two.pdf', mime_type: 'application/pdf' },
      pdfText: 'ΑΠΟΔΕΙΞΗ ΥΠΟΒΟΛΗΣ ΔΗΛΩΣΗΣ ΠΛΗΡΟΦΟΡΙΑΚΩΝ ΣΤΟΙΧΕΙΩΝ ΜΙΣΘΩΣΗΣ ΑΚΙΝΗΤΗΣ ΠΕΡΙΟΥΣΙΑΣ',
      lease: { tenants: [{ name: wrong, taxId: '999000018' }], properties: [{ address: { street1: 'ΟΔΟΣ ΑΛΦΑ 12' } }] }
    });
    expect(chat).toBe(
      'Ελήφθη το μισθωτήριο (ΔΟΚΙΜΗ ΒΗΤΑ A/A 2 ΟΝΟΜΑΤΕΠΩΝΥΜΟ/ΕΠΩΝΥΜΙΑ ΔΟΚΙΜΗ ΓΑΜΑ) — ανοίξτε τις ειδοποιήσεις της εφαρμογής για έλεγχο και εισαγωγή. Δεν καταχωρήθηκε τίποτα αυτόματα.'
    );
    // the rule, on the shapes a tax number takes; RF codes, supply numbers, amounts and dates stay
    expect(_withoutTaxNumbers('ΔΟΚΙΜΗ ΑΛΦΑ (ΑΦΜ Δηλούντος:999000018) Ποσοστό 100')).toBe('ΔΟΚΙΜΗ ΑΛΦΑ Ποσοστό 100');
    expect(_withoutTaxNumbers(`ΔΟΚΙΜΗ ΒΗΤΑ · ΑΦΜ ${TAX_ID}`)).toBe('ΔΟΚΙΜΗ ΒΗΤΑ ·');
    expect(_withoutTaxNumbers(`ΔΟΚΙΜΗ ${TAX_ID} ΒΗΤΑ`)).toBe('ΔΟΚΙΜΗ ΒΗΤΑ');
    const kept = `RF22999314159265358979301 · 9 99977103-016 · 1.250,50${NBSP}€ · 05/12/2026 · 6900000000`;
    expect(_withoutTaxNumbers(kept)).toBe(kept);
  });

  it('every sentence the scanner sent in this file', () => {
    expect(SENT.length).toBeGreaterThan(15);
    for (const text of SENT) {
      expect({ text, taxNumber: /ΑΦΜ|Α\.Φ\.Μ|\b9990000\d\d\b/.test(text) }).toEqual({ text, taxNumber: false });
    }
  });
});
