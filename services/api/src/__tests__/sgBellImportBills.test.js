/* eslint-env node, jest */
/**
 * What the bill manager says when a bill of the bell or of the import window is refused or
 * not read (wording sheet 4, rows 1, 2, 5 and the Greek file names): the sentence of each
 * refusal, its status, its mark (`el: true`), and the name of a Greek file as it was sent.
 * No rule, limit or status changes: every status here is the one the refusal had before.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const NBSP = '\u00a0';
const EXPENSE_ID = 'e0000000000000000000000a';

let buildings; // buildingId -> the building
let parseBillPdf;
let saveImpl;
let monthBills; // the bills the month already holds
const logged = [];

jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: {
    Building: {
      findOne: ({ _id }) => ({ lean: async () => buildings[_id] ?? null })
    },
    Bill: class Bill {
      constructor(doc) {
        Object.assign(this, doc);
        this._id = 'bill-1';
      }
      // TWOBILLS T1: confirmBills validates the bill before it writes anything
      async validate() {}

      async save() {
        return saveImpl(this);
      }
      toObject() {
        return { ...this };
      }

      // TWOBILLS: confirmBills reads the month's bills before it saves
      static find() {
        return { lean: async () => monthBills };
      }

      static findOne() {
        return { lean: async () => null };
      }
    }
  },
  Service: { getInstance: () => ({}) },
  Crypto: { encrypt: (v) => v, decrypt: (v) => v },
  BillTerm: {
    billTermFitsExpense: () => ({ fits: true }),
    billTermIsOutsideExpense: () => false,
    computeChargeTerm: () => undefined
  },
  logger: {
    error: (...args) => logged.push(args.join(' ')),
    debug() {},
    warn() {},
    info() {}
  },
  ServiceError: class ServiceError extends Error {
    constructor(message, code) {
      super(message);
      this.statusCode = code;
    }
  }
}));
jest.unstable_mockModule('../managers/billparser/index.js', () => ({
  parseBillPdf: (...args) => parseBillPdf(...args),
  generateIrisQr: async () => undefined,
  generatePaymentBarcode: async () => undefined,
  // BOTCARD F: billmanager draws the payment code through it (a stand-in names every export)
  paymentCodeOf: async () => ({}),
  normalizeBillingId: (v) => v
}));

const { confirmBills, parseBills } = await import('../managers/billmanager.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '../managers/billmanager.ts'), 'utf8');

async function confirm(bills) {
  let out;
  await confirmBills(
    { realm: { _id: 'r1', name: 'ΔΟΚΙΜΗ' }, body: { bills } },
    { json: (x) => (out = x) }
  );
  return out;
}

async function parse(files) {
  let out;
  await parseBills({ realm: { _id: 'r1' }, files }, { json: (x) => (out = x) });
  return out;
}

const validBill = (extra = {}) => ({
  buildingId: 'b-1',
  expenseId: EXPENSE_ID,
  term: 2026100100,
  totalAmount: 100,
  provider: 'deh',
  billingId: '999935585032',
  periodStart: '2026-09-25',
  periodEnd: '2026-10-23',
  ...extra
});

beforeEach(() => {
  logged.length = 0;
  buildings = {
    'b-1': { _id: 'b-1', expenses: [{ _id: EXPENSE_ID, name: 'ΔΕΗ κοινοχρήστων' }] }
  };
  saveImpl = async () => undefined;
  monthBills = [];
});

describe('item 1 (row 1): a second bill for the same month', () => {
  beforeEach(() => {
    saveImpl = async () => {
      throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
    };
  });

  it('says which expense has a bill for which month, marked, still a 409', async () => {
    const [row] = await confirm([validBill()]);
    expect(row).toStrictEqual({
      saveFailed: true,
      status: 409,
      error: 'Η δαπάνη «ΔΕΗ κοινοχρήστων» έχει ήδη λογαριασμό για τον Οκτώβριο 2026.',
      el: true
    });
  });

  it('the month holds another bill (read before saving): the same sentence, a 409, nothing saved', async () => {
    saveImpl = async () => {
      throw new Error('must not be saved');
    };
    monthBills = [{ _id: 'other', totalAmount: 50, billingId: '999935585032', term: 2026100100 }];
    const [row] = await confirm([validBill()]);
    expect(row).toStrictEqual({
      saveFailed: true,
      status: 409,
      error: 'Η δαπάνη «ΔΕΗ κοινοχρήστων» έχει ήδη λογαριασμό για τον Οκτώβριο 2026.',
      el: true,
      // the amounts that stand there (TWOBILLS T6)
      existingAmounts: [50]
    });
  });

  it('names the expense the bill is for, not another one of the building', async () => {
    buildings['b-1'].expenses = [
      { _id: 'e0000000000000000000000b', name: 'ΑΝΕΛΚΥΣΤΗΡΑΣ' },
      { _id: EXPENSE_ID, name: 'ΔΕΗ κοινοχρήστων' }
    ];
    const [row] = await confirm([validBill({ term: 2026120100 })]);
    expect(row.error).toBe('Η δαπάνη «ΔΕΗ κοινοχρήστων» έχει ήδη λογαριασμό για τον Δεκέμβριο 2026.');
  });

  it('the English line is gone, a non-duplicate error is not turned into this one', async () => {
    expect(source).not.toContain('A bill already exists for this period');
    saveImpl = async () => {
      throw new Error('connection lost');
    };
    const [row] = await confirm([validBill()]);
    expect(row.error).toBe('connection lost');
    expect('el' in row).toBe(false);
  });
});

describe('item 3 (row 5): an amount of nothing', () => {
  const ZERO = `Το ποσό του λογαριασμού είναι 0,00${NBSP}€, γι' αυτό δεν μπορεί να καταχωρηθεί.`;

  it.each([0, '0', 0.004])('%s → «0,00 €», marked, 422', async (totalAmount) => {
    const [row] = await confirm([validBill({ totalAmount })]);
    expect(row).toStrictEqual({ saveFailed: true, status: 422, error: ZERO, el: true });
  });

  it('a negative amount is said with its sign', async () => {
    const [row] = await confirm([validBill({ totalAmount: -5 })]);
    expect(row).toMatchObject({
      status: 422,
      el: true,
      error: `Το ποσό του λογαριασμού είναι -5,00${NBSP}€, γι' αυτό δεν μπορεί να καταχωρηθεί.`
    });
  });

  it('an amount that is not a number keeps the English line, unmarked (the parser never sends one)', async () => {
    for (const totalAmount of ['abc', undefined, NaN]) {
      const [row] = await confirm([validBill({ totalAmount })]);
      expect(row.status).toBe(422);
      expect(row.error).toBe(`Bill totalAmount must be a positive number (got ${totalAmount})`);
      expect('el' in row).toBe(false);
    }
  });

  it('a real amount is still saved', async () => {
    const [row] = await confirm([validBill({ totalAmount: 0.01 })]);
    expect(row.saveFailed).toBeUndefined();
  });
});

describe('item 4 (sheet 3 row 19 α): the amount to charge is too large', () => {
  it('the same approved sentence as the total, for chargeableAmount', async () => {
    const [row] = await confirm([validBill({ chargeableAmount: 1500000 })]);
    expect(row).toStrictEqual({
      saveFailed: true,
      status: 422,
      error: `Το ποσό του λογαριασμού (1.500.000,00${NBSP}€) ξεπερνά τα 1.000.000,00 €. Ελέγξτε μήπως διαβάστηκε λάθος.`,
      el: true
    });
  });

  it('the one for the total is the same sentence', async () => {
    const [row] = await confirm([validBill({ totalAmount: 2000000 })]);
    expect(row.error).toBe(
      `Το ποσό του λογαριασμού (2.000.000,00${NBSP}€) ξεπερνά τα 1.000.000,00 €. Ελέγξτε μήπως διαβάστηκε λάθος.`
    );
  });

  it('a negative or unreadable chargeableAmount keeps its English line', async () => {
    for (const chargeableAmount of [-1, 'abc']) {
      const [row] = await confirm([validBill({ chargeableAmount })]);
      expect(row.status).toBe(422);
      expect(row.error).toBe(
        `Bill chargeableAmount must be a non-negative number (got ${chargeableAmount})`
      );
      expect('el' in row).toBe(false);
    }
  });

  it('zero, and an amount above the total, are still legal', async () => {
    for (const chargeableAmount of [0, 500]) {
      const [row] = await confirm([validBill({ chargeableAmount })]);
      expect(row.saveFailed).toBeUndefined();
    }
  });
});

describe('item 5 (row 7 β): the building is gone', () => {
  it('the sentence of the sheet, marked, 404; no id in it', async () => {
    const [row] = await confirm([validBill({ buildingId: 'b-gone' })]);
    expect(row).toStrictEqual({
      saveFailed: true,
      status: 404,
      error: 'Το κτίριο δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.',
      el: true
    });
    expect(row.error).not.toContain('b-gone');
  });
});

describe('item 9: a file the parser did not read says why, in the api\'s Greek', () => {
  const file = { originalname: 'ΔΟΚΙΜΗ.pdf', buffer: Buffer.from('x') };

  it('a failed parse row is marked; the rest of the row is as it was', async () => {
    parseBillPdf = async () => ({ success: false, error: 'Δεν βρέθηκε αριθμός παροχής' });
    const [row] = await parse([file]);
    expect(row).toMatchObject({
      filename: 'ΔΟΚΙΜΗ.pdf',
      success: false,
      error: 'Δεν βρέθηκε αριθμός παροχής',
      el: true
    });
    expect(row.match).toBeNull();
    expect(row.ocrText).toBe('');
  });

  it('a library fault that throws is NOT marked (its text is English)', async () => {
    parseBillPdf = async () => {
      throw new Error('OCR busy (queue full); retry shortly');
    };
    const [row] = await parse([file]);
    expect(row.error).toBe('OCR busy (queue full); retry shortly');
    expect('el' in row).toBe(false);
  });

  it('a thrown refusal is marked, with its own Greek text', async () => {
    const { refusal } = await import('../utils/refusal.js');
    parseBillPdf = async () => {
      throw refusal('Το αρχείο PDF δεν ανοίγει.', 422);
    };
    const [row] = await parse([file]);
    expect(row).toStrictEqual({
      filename: 'ΔΟΚΙΜΗ.pdf',
      success: false,
      error: 'Το αρχείο PDF δεν ανοίγει.',
      el: true
    });
  });
});

describe('item 10: a Greek file name reads as it was named', () => {
  const greek = 'N1W-λογαριασμός.pdf';
  const asMulterGivesIt = Buffer.from(greek, 'utf8').toString('latin1');
  const file = { originalname: asMulterGivesIt, buffer: Buffer.from('x') };

  it('a file that throws', async () => {
    parseBillPdf = async () => {
      throw new Error('boom');
    };
    const [row] = await parse([file]);
    expect(row.filename).toBe(greek);
  });

  it('a file that is not read', async () => {
    parseBillPdf = async () => ({ success: false, error: 'Δεν αναγνωρίστηκε ο πάροχος' });
    const [row] = await parse([file]);
    expect(row.filename).toBe(greek);
  });

  it('a name that is not Latin-1 bytes, or is plain ASCII, is left alone', async () => {
    parseBillPdf = async () => ({ success: false, error: 'Δεν αναγνωρίστηκε ο πάροχος' });
    const rows = await parse([
      { originalname: 'ΔΟΚΙΜΗ.pdf', buffer: Buffer.from('x') },
      { originalname: 'SG-bill.pdf', buffer: Buffer.from('x') }
    ]);
    expect(rows.map((r) => r.filename)).toEqual(['ΔΟΚΙΜΗ.pdf', 'SG-bill.pdf']);
  });

  it('the log keeps the name as it arrived', async () => {
    parseBillPdf = async () => {
      throw new Error('boom');
    };
    await parse([file]);
    expect(logged.join('\n')).toContain(`parseBillPdf threw for ${asMulterGivesIt}`);
  });

  it('three places of the bills hand a name to the window; the receipts keep theirs (source)', () => {
    expect(source.split('filename: nameForText(file.originalname)')).toHaveLength(4);
    expect(source.split('filename: file.originalname')).toHaveLength(3);
    expect(source).toContain('`parseBillPdf threw for ${file.originalname}');
    expect(source).toContain('`parse-fail match lookup failed for ${file.originalname}');
    expect(source).toContain('`payment code generation failed for ${file.originalname}');
  });
});
