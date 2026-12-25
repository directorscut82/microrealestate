/* eslint-env node, jest */
/**
 * Per-file results that carry an error's text carry its mark.
 *
 * confirmBills and parseBills answer 200 with one row per bill / file; a row that failed
 * holds the caught error's text in `error`. A screen may print that text only when the
 * server says it wrote it in Greek — the row carries `el: true` for a refusal() and
 * NOTHING for any other error: a technical sentence of the database layer that quotes
 * Greek data («Bill validation failed: ocrText: Cast to string failed …») is not Greek.
 */
import { jest } from '@jest/globals';

let buildings; // buildingId -> the building, or an Error to throw, or null
let parseBillPdf;

jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: {
    Building: {
      // confirmBills reads `.findOne().lean()`, confirmPayment awaits `.findOne()` itself
      findOne: ({ _id }) => {
        const lean = async () => {
          const found = buildings[_id];
          if (found instanceof Error) throw found;
          return found ?? null;
        };
        return { lean, then: (resolve, reject) => lean().then(resolve, reject) };
      }
    },
    Bill: {}
  },
  Service: { getInstance: () => ({}) },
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
jest.unstable_mockModule('../managers/billparser/index.js', () => ({
  parseBillPdf: (...args) => parseBillPdf(...args),
  generateIrisQr: async () => undefined,
  generatePaymentBarcode: async () => undefined,
  // BOTCARD F: billmanager draws the payment code through it (a stand-in names every export)
  paymentCodeOf: async () => ({}),
  normalizeBillingId: (v) => v
}));

const { confirmBills, confirmPayment, parseBills } = await import(
  '../managers/billmanager.js'
);
const { refusal } = await import('../utils/refusal.js');

const EXPENSE_ID = 'e0000000000000000000000a';
const validBuilding = { _id: 'b-term', expenses: [{ _id: EXPENSE_ID }] };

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
  await parseBills(
    { realm: { _id: 'r1' }, files },
    { json: (x) => (out = x) }
  );
  return out;
}

const bill = (buildingId, extra = {}) => ({
  buildingId,
  expenseId: EXPENSE_ID,
  term: 2026070100,
  ...extra
});

beforeEach(() => {
  buildings = {};
});

describe('confirmBills: a failed row carries the mark of the error it holds', () => {
  it('a refusal() inside the loop → its row has el: true, with the text and the status', async () => {
    const [row] = await confirm([bill('b-missing')]);
    expect(row).toStrictEqual({
      saveFailed: true,
      status: 404,
      error: 'Το κτίριο δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.',
      el: true
    });
  });

  it('a refusal() on a missing expense is marked too (422 and 404 alike)', async () => {
    buildings['b-term'] = validBuilding;
    const [none] = await confirm([bill('b-term', { expenseId: '' })]);
    expect(none).toMatchObject({ saveFailed: true, status: 422, el: true });
    const [gone] = await confirm([bill('b-term', { expenseId: 'zzz' })]);
    expect(gone).toMatchObject({ saveFailed: true, status: 404, el: true });
  });

  it('a technical error that quotes Greek data → its row has no el key', async () => {
    buildings['b-crash'] = new Error(
      'Bill validation failed: ocrText: Cast to string failed for value "ΔΟΚΙΜΗ ΑΛΦΑ" (type Object) at path "ocrText"'
    );
    const [row] = await confirm([bill('b-crash')]);
    expect(row).toStrictEqual({
      saveFailed: true,
      status: undefined,
      error:
        'Bill validation failed: ocrText: Cast to string failed for value "ΔΟΚΙΜΗ ΑΛΦΑ" (type Object) at path "ocrText"'
    });
    expect('el' in row).toBe(false);
  });

  it('an English ServiceError that echoes Greek input → its row has no el key', async () => {
    buildings['b-term'] = validBuilding;
    const [row] = await confirm([bill('b-term', { term: 'Α' })]);
    expect(row.saveFailed).toBe(true);
    expect(row.status).toBe(422);
    expect(row.error).toBe('Invalid bill term (expected YYYYMMDDHH, got Α)');
    expect('el' in row).toBe(false);
  });

  it('is decided row by row: only the failed row that holds a refusal() is marked', async () => {
    buildings['b-crash'] = new TypeError('Cannot read properties of undefined');
    buildings['b-term'] = validBuilding;
    const rows = await confirm([
      bill('b-missing'),
      bill('b-crash'),
      bill('b-term', { term: 'x' })
    ]);
    expect(rows.map((r) => [r.saveFailed, r.status, r.el])).toEqual([
      [true, 404, true],
      [true, undefined, undefined],
      [true, 422, undefined]
    ]);
    expect(rows.slice(1).every((r) => !('el' in r))).toBe(true);
  });

  it('only the boolean true on the caught error marks the row', async () => {
    buildings['b-crash'] = Object.assign(new Error('Κάτι'), { el: 'true' });
    const [row] = await confirm([bill('b-crash')]);
    expect('el' in row).toBe(false);
  });
});

describe('parseBills: a failed file carries the mark of the text it holds', () => {
  const FALLBACK = 'Αποτυχία ανάλυσης λογαριασμού';
  const file = { originalname: 'ΔΟΚΙΜΗ.pdf', buffer: Buffer.from('x') };

  it('a refusal() thrown by the parser → el: true with its text', async () => {
    parseBillPdf = async () => {
      throw refusal('Κείμενο.', 422);
    };
    const [row] = await parse([file]);
    expect(row).toStrictEqual({
      filename: 'ΔΟΚΙΜΗ.pdf',
      success: false,
      error: 'Κείμενο.',
      el: true
    });
  });

  it('any other error → its message, no el key', async () => {
    parseBillPdf = async () => {
      throw new Error('Could not parse "ΔΟΚΙΜΗ": invalid PDF structure');
    };
    const [row] = await parse([file]);
    expect(row.error).toBe('Could not parse "ΔΟΚΙΜΗ": invalid PDF structure');
    expect('el' in row).toBe(false);
  });

  it('the literal Greek fallback, when IT is what is sent → el: true', async () => {
    parseBillPdf = async () => {
      throw new Error('');
    };
    const [row] = await parse([file]);
    expect(row.error).toBe(FALLBACK);
    expect(row.el).toBe(true);
    parseBillPdf = async () => {
      throw undefined; // eslint-disable-line no-throw-literal
    };
    const [bare] = await parse([file]);
    expect(bare.error).toBe(FALLBACK);
    expect(bare.el).toBe(true);
  });
});

describe('confirmPayment: a failed save of a repair receipt is an ordinary error', () => {
  const BUILDING_ID = 'b'.repeat(24);
  const REPAIR_ID = 'c'.repeat(24);
  // what the database layer says; it quotes what was typed
  const TAIL =
    'Building validation failed: repairs.0.receipts.0.ocrText: Cast to string failed for value "ΔΟΚΙΜΗ ΑΛΦΑ"';

  async function failure(saveError) {
    buildings[BUILDING_ID] = {
      repairs: { id: () => ({ _id: REPAIR_ID, actualCost: 100, receipts: [] }) },
      markModified() {},
      save: async () => {
        throw saveError;
      }
    };
    try {
      await confirmPayment(
        {
          realm: { _id: 'r1' },
          body: {
            payments: [
              { kind: 'repair', repairId: REPAIR_ID, buildingId: BUILDING_ID, amount: 10 }
            ]
          }
        },
        { json() {} }
      );
    } catch (err) {
      return err;
    }
    throw new Error('expected the receipt to fail');
  }

  it('answers with the Greek sentence and the library text, status 500, and NO el', async () => {
    const err = await failure(new Error(TAIL));
    expect(err.message).toBe(`Αποτυχία αποθήκευσης πληρωμής επισκευής: ${TAIL}`);
    expect(err.statusCode).toBe(500);
    expect(err.el).toBeUndefined();
    expect('el' in err).toBe(false);
  });

  it('also when the thing thrown has no message', async () => {
    const err = await failure('boom');
    expect(err.message).toBe('Αποτυχία αποθήκευσης πληρωμής επισκευής: boom');
    expect(err.statusCode).toBe(500);
    expect('el' in err).toBe(false);
  });
});
