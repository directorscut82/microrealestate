/* eslint-env node, jest */
/**
 * EXEC-1b-B2 (E): the bot's switch for recording rent payments
 * (`thirdParties.telegram.recordRentPayments`) is checked by `POST /realms` as `PATCH /realms/:id`
 * checks it: a boolean, or not sent; anything else is refused with 422 and the same sentence,
 * before anything is stored. Synthetic organisation and e-mail only.
 */
import { jest } from '@jest/globals';

const saved = [];
let realmManager;

beforeAll(async () => {
  class ServiceError extends Error {
    constructor(message, statusCode) {
      super(message);
      this.statusCode = statusCode;
    }
  }
  class Realm {
    constructor(body) {
      Object.assign(this, structuredClone(body));
    }
    async save() {
      saved.push(structuredClone({ ...this }));
      return this;
    }
  }
  Realm.findOne = () => ({ lean: async () => null });
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: { Realm },
    ServiceError,
    Crypto: { encrypt: (v) => `enc_${v}`, decrypt: (v) => v },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    Middlewares: {}
  }));
  realmManager = await import('../managers/realmmanager.js');
});

beforeEach(() => {
  saved.length = 0;
});

const MESSAGE = 'thirdParties.telegram.recordRentPayments must be a boolean';
const ME = 'dokimi.alfa@example.invalid';
const created = (recordRentPayments) => ({
  user: { email: ME },
  realms: [],
  body: {
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    locale: 'el',
    currency: 'EUR',
    thirdParties: { telegram: { selected: true, recordRentPayments } }
  }
});
const answer = () => {
  const res = { body: undefined };
  res.json = (b) => {
    res.body = b;
    return res;
  };
  res.status = () => res;
  return res;
};

describe('POST /realms: the switch is a boolean or not sent', () => {
  it.each([['true'], [1], [0], [null], [{ $ne: false }], [['true']]])(
    '%p: 422 with the sentence of PATCH, nothing stored',
    async (v) => {
      await expect(realmManager.add(created(v), answer())).rejects.toMatchObject({
        statusCode: 422,
        message: MESSAGE
      });
      expect(saved).toEqual([]);
    }
  );

  it.each([[true], [false]])('%p: stored as it was sent', async (v) => {
    const res = answer();
    await realmManager.add(created(v), res);
    expect(saved).toHaveLength(1);
    expect(saved[0].thirdParties.telegram.recordRentPayments).toBe(v);
  });

  it('not sent: the organisation is created without it', async () => {
    const req = created(undefined);
    delete req.body.thirdParties.telegram.recordRentPayments;
    await realmManager.add(req, answer());
    expect(saved).toHaveLength(1);
    expect('recordRentPayments' in saved[0].thirdParties.telegram).toBe(false);
  });

  it('no Telegram settings at all: created as today', async () => {
    const req = created(undefined);
    delete req.body.thirdParties;
    await realmManager.add(req, answer());
    expect(saved).toHaveLength(1);
  });
});

describe('PATCH /realms/:id refuses the same values with the same sentence', () => {
  const updated = (recordRentPayments) => ({
    realm: { _id: 'org-b' },
    user: { role: 'administrator' },
    body: {
      _id: 'org-b',
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      locale: 'el',
      currency: 'EUR',
      members: [],
      thirdParties: { telegram: { selected: true, recordRentPayments } }
    }
  });
  it.each([['true'], [1], [0], [null], [{ $ne: false }], [['true']]])('%p: 422', async (v) => {
    await expect(realmManager.update(updated(v), answer())).rejects.toMatchObject({
      statusCode: 422,
      message: MESSAGE
    });
  });
});
