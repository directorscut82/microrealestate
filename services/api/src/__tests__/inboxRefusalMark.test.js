/* eslint-env node, jest */
/**
 * Confirming an inbox card runs confirmBills and rethrows the failed row as an HTTP error.
 * The error is a refusal() only when the row says it is (`el: true`): a row that holds a
 * technical sentence (a database error quoting Greek data) must not be turned into a
 * «Greek» refusal on the way. The literal Greek fallback, when it is what is sent, is one.
 */
import { jest } from '@jest/globals';

const ITEM_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const BUILDING_ID = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const EXPENSE_ID = 'cccccccccccccccccccccccc';

let row; // what the mocked confirmBills puts in its answer

jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: {
    InboxItem: {
      findOne: () => ({
        lean: async () => ({
          _id: ITEM_ID,
          realmId: 'r1',
          kind: 'bill',
          status: 'pending',
          parsed: { provider: 'other', totalAmount: 10 }
        })
      }),
      updateOne: async () => ({ matchedCount: 1 })
    },
    Realm: { findOne: () => ({ lean: async () => null }) }
  },
  Crypto: { decrypt: (v) => v, encrypt: (v) => v },
  ServiceError: class ServiceError extends Error {
    constructor(message, code) {
      super(message);
      this.statusCode = code;
    }
  },
  logger: { info() {}, warn() {}, error() {}, debug() {} }
}));
jest.unstable_mockModule('../managers/billmanager.js', () => ({
  confirmBills: async (_req, res) => {
    res.json([row]);
  },
  takeChargeBack: async () => null
}));
jest.unstable_mockModule('../managers/billidentity.js', () => ({
  findDuplicateBillByIdentity: async () => null,
  billIdentityKey: () => '',
  storedCopyOf: (key, stored) => (key ? stored.find((b) => b.identityKey === key) : undefined),
  // AMOUNT-G-2 (R1): billparser/amounttotype.ts imports these too (a stand-in names every export)
  sameBillDocument: () => false,
  storedIdentityOf: (b) => b?.identityKey || ''
}));
jest.unstable_mockModule('../managers/buildingmanager.js', () => ({
  buildE9Preview: async () => ({})
}));
jest.unstable_mockModule('../managers/pdfimportmanager.js', () => ({
  classifyAgainstExisting: async () => ({})
}));

const inboxManager = await import('../managers/inboxmanager.js');

async function confirmWith(failedRow) {
  row = failedRow;
  try {
    await inboxManager.confirm(
      {
        realm: { _id: 'r1' },
        params: { id: ITEM_ID },
        body: { buildingId: BUILDING_ID, expenseId: EXPENSE_ID }
      },
      { json() {} }
    );
  } catch (err) {
    return err;
  }
  throw new Error('expected the confirmation to be refused');
}

describe('inbox confirm rethrows a failed row with the mark the row carries', () => {
  it('a row marked el: true → a marked refusal with its text and status', async () => {
    const err = await confirmWith({
      saveFailed: true,
      status: 404,
      error: 'Το κτίριο δεν βρέθηκε',
      el: true
    });
    expect(err.message).toBe('Το κτίριο δεν βρέθηκε');
    expect(err.statusCode).toBe(404);
    expect(err.el).toBe(true);
  });

  it('a technical row that quotes Greek data → the same text and status, NOT marked', async () => {
    const text =
      'Bill validation failed: ocrText: Cast to string failed for value "ΔΟΚΙΜΗ ΑΛΦΑ" (type Object) at path "ocrText"';
    const err = await confirmWith({ saveFailed: true, status: 422, error: text });
    expect(err.message).toBe(text);
    expect(err.statusCode).toBe(422);
    expect(err.el).toBeUndefined();
    expect('el' in err).toBe(false);
  });

  it('a row with no status keeps the 500 of today, marked or not', async () => {
    const technical = await confirmWith({ saveFailed: true, error: 'E11000' });
    expect([technical.message, technical.statusCode, technical.el]).toEqual([
      'E11000',
      500,
      undefined
    ]);
    const greek = await confirmWith({
      saveFailed: true,
      error: 'Κείμενο.',
      el: true
    });
    expect([greek.message, greek.statusCode, greek.el]).toEqual([
      'Κείμενο.',
      500,
      true
    ]);
  });

  it('a row with no text → the Greek fallback, as a marked refusal', async () => {
    for (const failed of [
      { saveFailed: true },
      { saveFailed: true, error: '' },
      undefined
    ]) {
      const err = await confirmWith(failed);
      expect(err.message).toBe('Η αποθήκευση του λογαριασμού απέτυχε');
      expect(err.statusCode).toBe(500);
      expect(err.el).toBe(true);
    }
  });

  it('only the boolean true on the row marks the refusal', async () => {
    const err = await confirmWith({
      saveFailed: true,
      status: 422,
      error: 'Κάτι',
      el: 'true'
    });
    expect(err.el).toBeUndefined();
  });
});
