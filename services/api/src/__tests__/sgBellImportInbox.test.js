/* eslint-env node, jest */
/**
 * The bell's two buttons on a notification that is gone (wording sheet 4, row 7 α): the
 * sentence says the notification is no longer there and what to do, it is marked as Greek
 * of the api, and the status is the 404 it was. The two endpoints that are not the bell's
 * buttons (the import payload, the original file) keep their sentence.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ITEM_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
let matched = 0; // how many rows the dismiss touched

jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: {
    InboxItem: {
      findOne: () => ({ lean: async () => null }),
      exists: async () => null,
      updateOne: async () => ({ matchedCount: matched })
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
  confirmBills: async () => {},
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
const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '../managers/inboxmanager.ts'), 'utf8');

const req = { realm: { _id: 'r1' }, params: { id: ITEM_ID }, body: {} };
async function refused(call) {
  try {
    await call(req, { json() {} });
  } catch (err) {
    return err;
  }
  throw new Error('expected a refusal');
}

describe('a notification that is no longer there', () => {
  it('«Απόρριψη» of one that was already handled: the new sentence, marked, 404', async () => {
    matched = 0;
    const err = await refused(inboxManager.dismiss);
    expect(err.message).toBe('Η ειδοποίηση δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.');
    expect(err.statusCode).toBe(404);
    expect(err.el).toBe(true);
  });

  it('«Καταχώρηση» of one that is gone: the same sentence, marked, 404', async () => {
    const err = await refused(inboxManager.confirm);
    expect(err.message).toBe('Η ειδοποίηση δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.');
    expect(err.statusCode).toBe(404);
    expect(err.el).toBe(true);
  });

  it('a dismiss that did touch a row answers ok', async () => {
    matched = 1;
    let out;
    await inboxManager.dismiss(req, { json: (x) => (out = x) });
    expect(out).toEqual({ ok: true });
  });

  it('a row still being read is still «διαβάζεται ακόμα» (409), not «δεν υπάρχει»', async () => {
    const common = await import('@microrealestate/common');
    const was = common.Collections.InboxItem.exists;
    common.Collections.InboxItem.exists = async () => ({ _id: ITEM_ID });
    try {
      const err = await refused(inboxManager.confirm);
      expect(err.message).toBe('Το αρχείο διαβάζεται ακόμα — δοκιμάστε σε λίγο.');
      expect(err.statusCode).toBe(409);
    } finally {
      common.Collections.InboxItem.exists = was;
    }
  });

  it('the import payload and the original file are not the bell\'s buttons: they keep their sentence (source)', () => {
    const count = (text) =>
      (source.match(new RegExp(`refusal\\(\\s*'${text}',\\s*404\\s*\\)`, 'g')) || []).length;
    expect(count('Το στοιχείο εισερχομένων δεν βρέθηκε')).toBe(2);
    // (confirm, dismiss and, since BILLUNDO, the undo of a confirm: the bell's three buttons)
    expect(count('Η ειδοποίηση δεν υπάρχει πια\\. Φορτώστε ξανά τη σελίδα\\.')).toBe(3);
  });

  it('the import payload still answers its own sentence', async () => {
    const err = await refused(inboxManager.getImportPayload);
    expect(err.message).toBe('Το στοιχείο εισερχομένων δεν βρέθηκε');
    expect(err.statusCode).toBe(404);
  });
});
