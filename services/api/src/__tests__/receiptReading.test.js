/**
 * ORDER RCPT — what a bank receipt says, read from the page and never from one bank's layout:
 * its amount, its PAYMENT date and its codes (RF, IBAN, the ΕΥΔΑΠ document number).
 *
 * The receipts go through the route the window «Αποδείξεις Πληρωμής» calls
 * (`parsePaymentReceipts`), with the PDF reader mocked to hand back the receipt's text: once
 * with its lines (as the OCR of a scan gives it) and once on one line (as a PDF's text layer
 * gives it). fixtures/receipt-a..c.txt are shaped like the receipts of three Greek banks —
 * their own printed labels, every value invented — and receipt-d.txt is a fourth, English
 * layout that resembles none of them. Every code, amount and date here is invented.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const state = { bills: [], buildings: [] };
// The receipt's text rides in the buffer; «ITEMS:» + JSON hands the reader a PDF text layer
// as pdfjs gives it, one item per printed run with its baseline (transform[5]).
const itemsOf = (s) =>
  s.startsWith('ITEMS:') ? JSON.parse(s.slice(6)) : [{ str: s }];

// The receipt's text rides in the uploaded buffer after «%PDF»; the reader returns it as the
// single text item of a one-page document.
jest.unstable_mockModule('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  getDocument: ({ data }) => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({
        getTextContent: async () => ({
          items: itemsOf(Buffer.from(data).toString('utf8').slice(4))
        })
      })
    })
  })
}));

jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: {
    Bill: {
      find: () => ({
        lean: async () =>
          state.bills.filter((b) => ['pending', 'partial'].includes(b.status))
      }),
      findOne: async () => null
    },
    Building: {
      find: () => ({ lean: async () => state.buildings }),
      findOne: async () => null
    }
  },
  Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) },
  Crypto: { encrypt: (v) => v, decrypt: (v) => v },
  BillTerm: {
    billTermFitsExpense: () => ({ fits: true }),
    billTermIsOutsideExpense: () => false,
    computeChargeTerm: () => undefined
  },
  logger: { error() {}, debug() {}, warn() {}, info() {} },
  ServiceError: class ServiceError extends Error {
    constructor(message, code) {
      super(message);
      this.statusCode = code;
    }
  }
}));

const { parsePaymentReceipts } = await import('../managers/billmanager.js');
const {
  receiptPaymentDate,
  RECEIPT_DUE_LABELS,
  RECEIPT_NEVER_LABELS,
  RECEIPT_TRANSACTION_LABELS
} = await import('../managers/billparser/matching.js');

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) =>
  fs.readFileSync(path.join(here, 'fixtures', name), 'utf8');
const oneLine = (text) => text.split('\n').join(' ');

const BUILDING = 'cccccccccccccccccccccccc';
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : undefined);

/** What the route answers for one receipt text. */
async function read(text) {
  let body;
  await parsePaymentReceipts(
    {
      realm: { _id: 'realm-1' },
      files: [
        {
          originalname: 'receipt.pdf',
          buffer: Buffer.from(`%PDF${text}`, 'utf8')
        }
      ]
    },
    { json: (x) => (body = x) }
  );
  return body[0];
}
const recognized = async (text) => {
  const r = (await read(text)).recognized;
  return {
    amount: r.amount,
    date: day(r.date),
    rfCodes: r.rfCodes,
    ibans: r.ibans
  };
};

let seq = 0;
function bill(o) {
  seq += 1;
  return {
    _id: `b${String(seq).padStart(23, '0')}`,
    realmId: 'realm-1',
    buildingId: BUILDING,
    expenseId: 'e1',
    provider: 'eydap',
    billingId: '999000001',
    status: 'pending',
    receipts: [],
    term: 2026010100,
    ocrText: 'ΕΥΔΑΠ ΛΟΓΑΡΙΑΣΜΟΣ ΥΔΡΕΥΣΗΣ',
    ...o
  };
}

beforeEach(() => {
  state.bills = [];
  state.buildings = [
    {
      _id: BUILDING,
      realmId: 'realm-1',
      name: 'ΔΟΚΙΜΗ ΚΤΙΡΙΟ',
      expenses: [{ _id: 'e1', name: 'ΔΟΚΙΜΗ ΝΕΡΟ' }],
      repairs: [],
      contractors: []
    }
  ];
});

describe('must-hold 3 — four layouts, amount, payment date and codes', () => {
  const ROWS = [
    {
      what: 'Alpha shape: date and time with a «καταχωρήσεως» label; the footer repeats it with one-digit day and month',
      file: 'receipt-a.txt',
      expected: {
        amount: 61.37,
        date: '2026-03-08',
        rfCodes: ['RF8799900000000000000411'],
        ibans: ['GR2101109999990000000000411']
      }
    },
    {
      what: 'Piraeus shape: one-digit day and month, no time',
      file: 'receipt-b.txt',
      expected: {
        amount: 88.4,
        date: '2026-02-03',
        rfCodes: ['RF6099900000000000000412'],
        ibans: ['GR9101109999990000000000412']
      }
    },
    {
      what: 'CrediaBank shape (ΕΥΔΑΠ): the due date printed later than the payment is not the payment date; no RF',
      file: 'receipt-c.txt',
      expected: {
        amount: 47.15,
        date: '2026-01-14',
        rfCodes: [],
        ibans: ['GR6401109999990000000000413']
      }
    },
    {
      what: 'a fourth bank, English labels, the due date first, dots, the amount with a decimal point',
      file: 'receipt-d.txt',
      expected: {
        amount: 52.6,
        date: '2026-02-09',
        rfCodes: ['RF0699900000000000000414'],
        ibans: ['GR3701109999990000000000414']
      }
    }
  ];
  for (const row of ROWS) {
    it(`${row.what} — as the OCR of a scan`, async () => {
      expect(await recognized(fixture(row.file))).toEqual(row.expected);
    });
    it(`${row.what} — as a PDF text layer (one line)`, async () => {
      expect(await recognized(oneLine(fixture(row.file)))).toEqual(
        row.expected
      );
    });
  }
});

describe('A1 + A2 — the payment date is read from what the page says', () => {
  const HEAD =
    'ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ\nΑΠΟΔΕΙΞΗ ΠΛΗΡΩΜΗΣ ΛΟΓΑΡΙΑΣΜΟΥ\nΠοσό: 10,00 EUR\n';
  const ROWS = [
    [
      'a one-digit day and month',
      'Ημερομηνία Καταχώρησης: 3/2/2026',
      '2026-02-03'
    ],
    ['dots, one digit', 'Executed on 9.2.2026', '2026-02-09'],
    ['dashes, two digits', 'Transaction date 09-02-2026', '2026-02-09'],
    [
      'a due date later than the payment date',
      'Ημερομηνία Λήξης: 27/01/2026\nΗμερομηνία Συναλλαγής: 14/01/2026',
      '2026-01-14'
    ],
    [
      'an expiry printed above a date the page ties to nothing: empty',
      'Valid until 30/01/2026\n14/01/2026',
      undefined
    ],
    [
      'a date after today is never the payment date',
      'Ημερομηνία Συναλλαγής: 14/01/2026\nΗμερομηνία Εκτύπωσης: 14/01/2099',
      '2026-01-14'
    ],
    [
      'only a date in the future: empty',
      'Transaction date 01/01/2099',
      undefined
    ],
    ['two dates with no label: empty', '05/03/2026\n06/03/2026', undefined],
    [
      'a time of day ties nothing (R2): two dates, empty',
      '05/03/2026 10:15\n06/03/2026',
      undefined
    ],
    [
      'a transaction label wins over a time of day',
      'Ημερομηνία Εκτύπωσης: 07/03/2026 09:00\nΗμερομηνία Συναλλαγής: 05/03/2026',
      '2026-03-05'
    ],
    ['one date with no label is taken', 'ΔΟΚΙΜΗ 05/03/2026', '2026-03-05'],
    [
      'a date glued to a longer number is not a date',
      'ΑΡ 105/03/2026 ΚΩΔ 05/03/20267',
      undefined
    ],
    [
      'the same, beside a real date',
      'ΑΡ 1205/03/2026\nΗμερομηνία 07/03/2026',
      '2026-03-07'
    ],
    [
      '31/02 is not a calendar day',
      'Ημερομηνία Συναλλαγής: 31/02/2026',
      undefined
    ],
    [
      'interleaved OCR: the value line before its label',
      'Ημερομηνία Λήξης\n: 27/01/2026\nΕπιλεγμένη Ημερομηνία Συναλλαγής\n: 0,00 EUR\n: 14/01/2026\nΗμερομηνία Συναλλαγής',
      '2026-01-14'
    ]
  ];
  for (const [what, lines, expected] of ROWS) {
    it(what, async () => {
      expect((await recognized(HEAD + lines)).date).toBe(expected);
    });
  }

  it('the organisation’s today decides what is the future (pure)', () => {
    const text = 'Ημερομηνία Συναλλαγής: 14/01/2026';
    expect(day(receiptPaymentDate(text, new Date('2026-01-14')))).toBe(
      '2026-01-14'
    );
    expect(receiptPaymentDate(text, new Date('2026-01-13'))).toBeUndefined();
  });

  it('the label lists hold the kinds, in Greek and English', () => {
    expect(RECEIPT_DUE_LABELS).toEqual(
      expect.arrayContaining(['ληξ', 'προθεσμ', 'due', 'expir'])
    );
    expect(RECEIPT_TRANSACTION_LABELS).toEqual(
      expect.arrayContaining([
        'ημερομηνια συναλλαγ',
        'ημερομηνια καταχωρ',
        'ημερομηνια εκτελεσ',
        'transaction date'
      ])
    );
    expect(RECEIPT_NEVER_LABELS).toEqual(
      expect.arrayContaining([
        'εκδοσ',
        'περιοδ',
        'γεννησ',
        'ισχυ',
        'εκτυπωσ',
        'issue',
        'period',
        'birth',
        'valid',
        'print',
        'statement'
      ])
    );
  });
});

// The reviewer's 25 invented date probes (review of 21b7e4ae, part b). Amendment 1, R2: an
// empty date is right when the page does not tie one to the payment; a wrong date never is.
// Each row: what the page says → the payment's day, or undefined (the landlord gives it).
describe('R2 — the date is the payment’s only when the page ties it', () => {
  const TODAY = new Date('2026-12-22');
  const PROBES = [
    [
      'execution vs value, print time, due and issue',
      'Executed on: 7.2.2024\nValue date 8.2.2024\nPrinted 9.2.2024 11:03\nBill issue 6.1.2024\nPayable by 24.2.2024',
      '2024-02-07'
    ],
    [
      'two transaction labels, two days: empty',
      'Payment executed: 7.2.2024\nBooking Date: 8.2.2024',
      undefined
    ],
    [
      'a value line under a non-label, over its transaction label',
      'QUARTZ RETAIL\nSettlement advice\n07-2-2024\nTransaction date\n09-2-2024\nCard expiry date',
      '2024-02-07'
    ],
    [
      'a date BEFORE its expiry label, same line: empty',
      'QUARTZ RETAIL\n09-2-2024 — Card expiry date',
      undefined
    ],
    [
      'a date BEFORE its transaction label, a print time: empty',
      '7/2/2024 Transaction date\n8/2/2024 09:00 Print date',
      undefined
    ],
    [
      'one flattened line of label + date pairs',
      'ΔΟΚΙΜΗ ΘΗΤΑ Κίνηση αποδεικτικού ημερομηνία συναλλαγής 7/2/2024 ημερομηνία αξίας 8/2/2024 ημερομηνία εκτύπωσης 9/2/2024 14:19 λήξη κάρτας 11/2/2024',
      '2024-02-07'
    ],
    [
      'a table header row and its value row flattened: empty',
      'Ημερομηνία συναλλαγής | Λήξη κάρτας | 7/2/2024 | 8/2/2024',
      undefined
    ],
    [
      // Lead ruling on R2: a transaction label line, its date, an issue label line, its date,
      // a birth label line, its date. The issue label line touches the first date, so nothing
      // ties it: empty (it read the payment's day on 21b7e4ae; empty is right, wrong never).
      'labels and values on alternating lines: empty',
      'Ημερομηνία χρέωσης\n 7/2/2024\nΗμερομηνία έκδοσης\n 3/1/2024\nΗμερομηνία γέννησης\n 9/6/1982',
      undefined
    ],
    ['only a period: empty', 'Περίοδος από 7/2/2024 έως 8/2/2024', undefined],
    ['only a date of birth: empty', 'Ημερομηνία γέννησης: 9/6/1982', undefined],
    ['only an issue date: empty', 'Bill issue date: 9/1/2024', undefined],
    ['only a print time: empty', 'Printed at 9/1/2024 09:03', undefined],
    ['one date, no label at all', '9/1/2024 09:03', '2024-01-09'],
    ['a two-digit year is not a date', 'Captured 7/2/24', undefined],
    ['a real leap day', 'Transaction date 29/2/2024', '2024-02-29'],
    ['not a leap day', 'Transaction date 29/2/2023', undefined],
    [
      'glued to digits on either side',
      'Reference 9944/2/2024 7/2/202434',
      undefined
    ],
    [
      'glued by hyphens inside a reference',
      'Reference 999-7-2-2024',
      undefined
    ],
    ['in the future', 'Transaction date 27/12/2026', undefined],
    [
      'two transaction days, a third with a time: empty',
      'Executed 7/2/2024\nProcessed 8/2/2024\n9/2/2024 11:30',
      undefined
    ],
    ['Greek, dots', 'Συναλλαγή: 7.2.2024', '2024-02-07'],
    ['Greek, dashes', 'Συναλλαγή: 7-2-2024', '2024-02-07'],
    ['the same day twice, no label', '[7/2/2024]\n(07/02/2024)', '2024-02-07'],
    [
      'only a due date and a print time: empty',
      'Due 7/2/2024 at 12:15\nPrint Date 8/2/2024 at 16:02',
      undefined
    ],
    [
      'a tied date, and a timed date tied to nothing',
      'Executed on 7/2/2024\n8/2/2024 11:00',
      '2024-02-07'
    ]
  ];
  for (const [what, text, expected] of PROBES) {
    it(what, () => {
      expect(day(receiptPaymentDate(text, TODAY))).toBe(expected);
    });
  }
  it('a time breaks a tie between two tied days, nothing more', () => {
    expect(
      day(
        receiptPaymentDate(
          'Ημερομηνία Συναλλαγής: 7/2/2024 10:15\nTransaction date 8/2/2024',
          TODAY
        )
      )
    ).toBe('2024-02-07');
  });
  it('a value alone under its label line, the next line not a label', () => {
    expect(
      day(
        receiptPaymentDate(
          'Ημερομηνία & Ώρα Συναλλαγής\n: 7/2/2024 20:54:03\nΣτοιχεία Συναλλαγής',
          TODAY
        )
      )
    ).toBe('2024-02-07');
  });
});

// The reviewer's forty date shapes of its second pass (invented). Amendment 2, S2 and the
// lead ruling on S2: a transaction label is a phrase of a CLOSED list that names the date or
// the time of the payment (or a past-tense verb of the payment right before the date); a
// heading or a transaction word without a date word is no label; a non-payment label AFTER a
// date on its line unties it unless another date follows that label.
describe('S2 — a transaction label is a date or time phrase of a closed list', () => {
  const TODAY = new Date('2026-12-23');
  const D = '2024-02-07';
  const SHAPES = [
    [
      'plain Greek',
      'Ημερομηνία συναλλαγής: 7/2/2024\nΗμερομηνία έκδοσης: 8/2/2024',
      D
    ],
    // Lead ruling on S2: a noun with words between it and «στις» is no phrase of the list.
    [
      'Greek execution noun, words between it and «στις»: empty',
      'Εκτέλεση οριστική στις 7/2/2024\nΗμερομηνία έκδοσης: 8/2/2024',
      undefined
    ],
    ['Greek uppercase dot', 'ΗΜΕΡΟΜΗΝΙΑ ΠΛΗΡΩΜΗΣ = 7.2.2024\nΛΗΞΗ 8.2.2024', D],
    [
      'Greek charge dash',
      'Ημερομηνία χρέωσης → 7-2-2024\nΗμερομηνία έκδοσης: 8-2-2024',
      D
    ],
    [
      'English posted brackets',
      'Posted on [07/02/2024]\nValidity 08/02/2024',
      D
    ],
    [
      'English transfer after em dash',
      'Transfer date — 7/2/2024\nPrint date 8/2/2024',
      D
    ],
    ['English debit pipe', 'Debit date | 07/02/2024\nExpiry 08/02/2024', D],
    // Lead ruling on S2: a verb with words between it and the date is no label.
    [
      'English verb, four words before «on»: empty',
      'Processed successfully as requested on 07/02/2024\nPrint date 08/02/2024',
      undefined
    ],
    // Logged by the lead: the label stands seven words before the date.
    [
      'the label seven words before the date: empty',
      'Transaction date for your latest confirmed online bank payment: 7/2/2024\nPrint date 8/2/2024',
      undefined
    ],
    [
      'Greek date below its only label',
      'Ημερομηνία Εξόφλησης\n  : 07/02/2024\nΔΟΚΙΜΗ ΕΤΑ\nΗμερομηνία έκδοσης: 8/2/2024',
      D
    ],
    [
      'English date above its only label',
      '07/02/2024\nTransaction date\nStatement date 8/2/2024',
      D
    ],
    [
      'below a label, with a time',
      'Date paid\n07/02/2024 9:45\nΠοσό\nExpiry 08/02/2024',
      D
    ],
    [
      'above a label, with a time',
      '09:28 7/2/2024\nPaid on\nExpiry 08/02/2024',
      D
    ],
    ['one day, no label', 'ΔΟΚΙΜΗ ΕΤΑ\n[7/2/2024]', D],
    ['one day twice, no label', 'ΔΟΚΙΜΗ ΕΤΑ\n7/2/2024\n07/02/2024', D],
    [
      'English, a time breaks the tie',
      'Executed on 07/02/2024 at 11:23\nPosted 08/02/2024',
      D
    ],
    [
      'Greek, a time breaks the tie',
      'Ημερομηνία συναλλαγής 07/02/2024 στις 11:23\nΗμερομηνία χρέωσης 08/02/2024',
      D
    ],
    [
      'a Greek verb, a colon',
      'Καταχωρήθηκε: 07/02/2024\nΗμερομηνία εκτός 07/02/2024\nΗμερομηνία ισχύος 08/02/2024',
      D
    ],
    [
      'a section heading under the timed value',
      'Ώρα συναλλαγής\n07/02/2024 11:05\nΣτοιχεία συναλλαγής\nΗμερομηνία εκτύπωσης 08/02/2024',
      D
    ],
    [
      'English, the OCR breaks before the colon',
      'Payment date\n: 07/02/2024\nTotal credited\nStatement date 08/02/2024',
      D
    ],
    [
      'two tied days, no time',
      'Debit Date 07/02/2024\nPosted Date 08/02/2024',
      undefined
    ],
    [
      'two tied days, both timed',
      'Debit Date 07/02/2024 07:30\nPosted Date 08/02/2024 07:31',
      undefined
    ],
    [
      'a tied day in the future, an expiry',
      'Payment Date 7/2/2099\nExpiry 08/02/2024',
      undefined
    ],
    [
      'a print label nearest before the date',
      'Payment date / Print date: 07/02/2024',
      undefined
    ],
    [
      'the transaction label moved to a footer',
      'Print date: 08/02/2024\nPayment date',
      undefined
    ],
    [
      'a Greek section heading over a printed date',
      'Στοιχεία Συναλλαγής\n08/02/2024\nΗμερομηνία έκδοσης 06/02/2024',
      undefined
    ],
    [
      '«Transaction Details» heading over a footer day',
      'Transaction Details\n08/02/2024\nStatement date 6/2/2024',
      undefined
    ],
    [
      '«Transaction details» before an unrelated date',
      'Transaction details — footer page 07/02/2024\nPrint date 08/02/2024',
      undefined
    ],
    [
      '«Transaction Reference» over a day',
      'Transaction Reference\n08/02/2024\nExpiry 06/02/2024',
      undefined
    ],
    [
      '«Transaction Amount» as a heading',
      'Transaction Amount\n08/02/2024\nPrint date 7/2/2024',
      undefined
    ],
    [
      '«Στοιχεία εκτέλεσης» heading',
      'Στοιχεία εκτέλεσης\n08/02/2024\nΗμερομηνία έκδοσης 06/02/2024',
      undefined
    ],
    [
      'a payment label, the date marked an expiry after it',
      'Payment date — 08/02/2024 is the Card Expiry Date',
      undefined
    ],
    [
      'a payment label, the date marked an issue date after it',
      'Payment Date — 08/02/2024 (Bill Issue Date)',
      undefined
    ],
    [
      'a lone date between its label and an issue label',
      'Payment date\n8/2/2024\nBill Issue Date',
      undefined
    ],
    ['letters glued before', 'Payment date ZX7/2/2024', undefined],
    ['letters glued after', 'Payment date 7/2/2024Κωδ', undefined],
    ['hyphens glued on both sides', 'Payment date N-7-2-2024-Z', undefined],
    ['only a print time', 'Printed on 08/02/2024 at 13:22', undefined],
    ['two bare dates and one time', '07/02/2024 08:31\n08/02/2024', undefined],
    [
      'a period and a birthday',
      'Περίοδος από 07/02/2024 έως 08/02/2024\nΗμερομηνία γέννησης 1/9/1981',
      undefined
    ],
    // The lead ruling's own examples.
    [
      'a row of pairs: transaction d1, expiry d2',
      'Transaction date 7/2/2024 Expiry date 8/2/2024',
      D
    ],
    [
      'd1, payment label d2, expiry label: nothing tied',
      '7/2/2024 Payment date 8/2/2024 Expiry date',
      undefined
    ],
    [
      'a value date is no transaction label',
      'Value date 7/2/2024\nPrint date 8/2/2024',
      undefined
    ],
    ['a verb with one connector', 'Paid on: 7/2/2024\nPrint date 8/2/2024', D],
    [
      'a verb with a word between it and the date',
      'Paid by card 7/2/2024\nPrint date 8/2/2024',
      undefined
    ],
    [
      'OCR damage inside a word (Latin letters in Greek)',
      'Ημερομηνiα Συναλλαγής: 7/2/2024\nΗμερομηνία έκδοσης: 8/2/2024',
      D
    ]
  ];
  for (const [what, text, expected] of SHAPES) {
    it(what, () => {
      expect(day(receiptPaymentDate(text, TODAY))).toBe(expected);
    });
  }
  it('the closed list is phrases, not stems', () => {
    expect(RECEIPT_TRANSACTION_LABELS).not.toContain('transaction');
    expect(RECEIPT_TRANSACTION_LABELS).not.toContain('εκτελεσ');
    expect(RECEIPT_TRANSACTION_LABELS).toEqual(
      expect.arrayContaining([
        'transaction date',
        'ημερομηνια συναλλαγ',
        'ωρα καταχωρ',
        'paid',
        'καταχωρηθηκε'
      ])
    );
  });
});

describe('R2 — a PDF text layer keeps its lines', () => {
  // The review's two shapes that a page flattened into one line read wrong: a date printed
  // BEFORE its label, the next row's label right after it.
  const layer = (rows) =>
    'ITEMS:' +
    JSON.stringify(
      rows.flatMap((row, i) =>
        row.map((str) => ({ str, transform: [1, 0, 0, 1, 50, 800 - 20 * i] }))
      )
    );
  it('a date before its transaction label, a print time on the next row: empty', async () => {
    const r = await recognized(
      layer([
        ['Settled amount EUR 83,36'],
        ['7/2/2024', 'Transaction date'],
        ['8/2/2024 09:00', 'Print date']
      ])
    );
    expect(r.date).toBeUndefined();
  });
  it('a value line under a non-label, over its transaction label: that day', async () => {
    const r = await recognized(
      layer([
        ['QUARTZ RETAIL'],
        ['70,67 EUR'],
        ['07-2-2024'],
        ['Transaction date'],
        ['09-2-2024'],
        ['Card expiry date']
      ])
    );
    expect(r.date).toBe('2024-02-07');
  });
  it('a label and its value printed as two runs of one row stay one line', async () => {
    const r = await recognized(
      layer([
        ['ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ ΑΠΟΔΕΙΞΗ'],
        ['Ημερομηνία Συναλλαγής:', '14/01/2026'],
        ['Ημερομηνία Λήξης:', '27/01/2026'],
        ['Ποσό:', '10,00 EUR']
      ])
    );
    expect(r.date).toBe('2026-01-14');
  });
});

describe('R7 — the chips show the receipt’s own words', () => {
  it('a word as the receipt prints it, never its transliteration, never the bare «RF»', async () => {
    state.bills = [
      bill({
        provider: 'deh',
        rfCode: 'RF8799900000000000000411',
        totalAmount: 80,
        ocrText: 'ΔΕΗ ΛΟΓΑΡΙΑΣΜΟΣ ΡΕΥΜΑΤΟΣ ΔΟΚΙΜΑΚΗΣ IBAN'
      }),
      bill({ provider: 'deh', totalAmount: 90, term: 2026020100 })
    ];
    const r = await read(
      'ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ\nΠληρωμή ΔΕΗ\nΔικαιούχος: Δοκιμάκης\nΚωδικός Πληρωμής (RF): RF8799900000000000000411\nIBAN GR2101109999990000000000411\nΠοσό 12,30 EUR'
    );
    const chips = r.candidates[0].matchedOn;
    expect(chips).toEqual(
      expect.arrayContaining(['RF8799900000000000000411', 'ΔΕΗ', 'Δοκιμάκης'])
    );
    expect(chips.filter((m) => /^[a-z]+$/.test(m))).toEqual([]);
    expect(chips.filter((m) => /^(rf|iban)$/i.test(m))).toEqual([]);
  });
});

describe('D1 — an RF is never an IBAN, and the broken-code checks still work', () => {
  const RF = 'RF8799900000000000000411';
  const IBAN = 'GR2101109999990000000000411';
  it('an RF is not returned among the IBANs', async () => {
    const r = await recognized(
      `ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ ΑΠΟΔΕΙΞΗ\nΚωδικός Πληρωμής: ${RF}\nΑπό: ${IBAN}\nΠοσό 10,00`
    );
    expect(r.rfCodes).toEqual([RF]);
    expect(r.ibans).toEqual([IBAN]);
  });
  it('a receipt with an RF and no IBAN has a valid long key and nothing to re-shoot', async () => {
    const r = (
      await read(`ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ ΑΠΟΔΕΙΞΗ\nΚωδικός Πληρωμής: ${RF}\nΠοσό 10,00`)
    ).recognized;
    expect(r.ibans).toEqual([]);
    expect(r.hasValidLongKey).toBe(true);
    expect(r.invalidLongKeys).toEqual([]);
  });
  it('a broken IBAN beside a valid RF is still offered for a re-shot', async () => {
    const r = (
      await read(
        `ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ ΑΠΟΔΕΙΞΗ\nΚωδικός Πληρωμής: ${RF}\nΑπό: GR2101109999990000000000418\nΠοσό 10,00`
      )
    ).recognized;
    expect(r.invalidLongKeys).toEqual(['iban']);
  });
  it('a broken RF alone is offered for a re-shot', async () => {
    const r = (
      await read(
        'ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ ΑΠΟΔΕΙΞΗ\nΚωδικός Πληρωμής: RF8799900000000000000418\nΠοσό 10,00'
      )
    ).recognized;
    expect(r.invalidLongKeys).toEqual(['rf']);
  });
});

describe('C — the ΕΥΔΑΠ document number is a strong key (lead ruling on §C)', () => {
  // A 41-digit payment string: document key (16) + amount in cents (9) + due YYYYMMDD (8)
  // + registry (8). Invented.
  const KEY_A = '2026999000000413';
  const KEY_B = '2026999000000521';
  const PS_A = `${KEY_A}000004715` + '20260127' + '09990001';
  const PS_B = `${KEY_B}000006190` + '20260127' + '09990002';
  const RECEIPT = (digits) =>
    `CrediaBank\nΑΠΟΔΕΙΞΗ ΣΥΝΑΛΛΑΓΗΣ\nΟργανισμός-Εταιρεία\n: ΕΥΔΑΠ\nΑριθμός Παραστατικού\n: ${digits}\nΠοσό Συναλλαγής\n: 33,33 EUR`;
  const strongOn = async (digits) => {
    state.bills = [
      bill({ paymentCode: PS_A, totalAmount: 47.15 }),
      bill({ paymentCode: PS_B, totalAmount: 61.9, term: 2026020100 })
    ];
    const r = await read(RECEIPT(digits));
    return r.candidates
      .filter((c) => c.strong)
      .map((c) => [
        c.billId === state.bills[0]._id ? 'A' : 'B',
        c.matchedOn[0]
      ]);
  };
  const ROWS = [
    ['a 16-digit run equal to the key', KEY_A, [['A', KEY_A]]],
    [
      'an 18-digit run beginning with the key (as printed, with its tail)',
      `${KEY_A}77`,
      [['A', KEY_A]]
    ],
    ['17 digits beginning with the key', `${KEY_A}7`, []],
    ['19 digits beginning with the key', `${KEY_A}777`, []],
    ['20 digits beginning with the key', `${KEY_A}7777`, []],
    [
      '18 digits whose first 16 differ in one digit',
      `2026999000000414${'77'}`,
      []
    ],
    ['the key inside a longer number', `77${KEY_A}77`, []],
    [
      '18 digits that contain the key from their second digit',
      `7${KEY_A}7`,
      []
    ],
    ['18 digits that contain the key from their third digit', `77${KEY_A}`, []],
    ['the whole 41-digit string', PS_A, [['A', KEY_A]]],
    ['the other bill’s document number', `${KEY_B}55`, [['B', KEY_B]]]
  ];
  for (const [what, digits, expected] of ROWS) {
    it(what, async () => {
      expect(await strongOn(digits)).toEqual(expected);
    });
  }
  it('R3: a ΔΕΗ bill with a 41-digit payment code gets no ΕΥΔΑΠ key', async () => {
    state.bills = [
      bill({ provider: 'deh', paymentCode: PS_A, totalAmount: 47.15 })
    ];
    for (const digits of [KEY_A, PS_A]) {
      const r = await read(RECEIPT(digits));
      expect(r.candidates.map((c) => [c.strong, c.proposed])).toEqual([
        [false, false]
      ]);
    }
  });
  it('R3: an ΕΥΔΑΠ bill whose payment code is not 41 digits gets no key', async () => {
    state.bills = [
      bill({ paymentCode: `${KEY_A}00000471`, totalAmount: 47.15 })
    ];
    const r = await read(RECEIPT(KEY_A));
    expect(r.candidates.map((c) => c.strong)).toEqual([false]);
  });
  it('the fixture receipt (CrediaBank shape) finds its ΕΥΔΑΠ bill strongly and proposes it', async () => {
    state.bills = [
      bill({ paymentCode: PS_A, totalAmount: 47.15 }),
      bill({ paymentCode: PS_B, totalAmount: 61.9, term: 2026020100 })
    ];
    const r = await read(fixture('receipt-c.txt'));
    const top = r.candidates[0];
    expect([top.billId, top.strong, top.proposed]).toEqual([
      state.bills[0]._id,
      true,
      true
    ]);
    expect(r.candidates.filter((c) => c.proposed)).toHaveLength(1);
  });
});
