/* eslint-env node, jest */
/**
 * (ALBUM-2) GET /inbox/:id/original of a bill whose file is ONE PDF of its photos.
 *
 * The archive gives the PDF as the PDF. Without the archive (the bucket not set, its object gone)
 * the original falls back, as today, to Telegram's copy of the photo the bill was read from: a JPEG,
 * which must be said as a JPEG (not served under the row's PDF type and name). Every other row is
 * served exactly as today.
 */
import { jest } from '@jest/globals';

class ServiceError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

const PDF = Buffer.from('%PDF-1.4 invented');
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
let state;
const ITEM_ID = '64b000000000000000000001';

beforeAll(async () => {
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      InboxItem: {
        findOne: (q) => ({
          lean: async () => (q._id === ITEM_ID && q.realmId === 'realm-a' ? state.item : null)
        })
      },
      Realm: {
        findOne: () => ({
          lean: async () => ({ _id: 'realm-a', thirdParties: { b2: state.b2, telegram: { botToken: 'tok' } } })
        })
      }
    },
    Crypto: { decrypt: (v) => v, encrypt: (v) => v },
    ServiceError,
    logger: { info() {}, warn() {}, error() {}, debug() {} }
  }));
  jest.unstable_mockModule('../managers/billstorage.js', () => ({
    isEnabled: (b2) => !!b2,
    downloadBuffer: async () => state.archived,
    uploadBuffer: async () => null,
    billObjectKey: () => ''
  }));
  jest.unstable_mockModule('axios', () => ({
    default: {
      get: async (url) =>
        /getFile/.test(url) ? { data: { result: { file_path: 'photos/file_1.jpg' } } } : { data: state.telegram }
    }
  }));
  jest.unstable_mockModule('../managers/billmanager.js', () => ({
    confirmBills: async () => ({ status: 200 }),
    takeChargeBack: async () => null
  }));
  jest.unstable_mockModule('../managers/billidentity.js', () => ({
    findDuplicateBillByIdentity: async () => null,
    billIdentityKey: () => '',
    storedCopyOf: () => undefined,
    sameBillDocument: () => false,
    storedIdentityOf: (b) => b?.identityKey || ''
  }));
  jest.unstable_mockModule('../managers/buildingmanager.js', () => ({ buildE9Preview: async () => ({}) }));
  jest.unstable_mockModule('../managers/pdfimportmanager.js', () => ({ classifyAgainstExisting: async () => ({}) }));
});

async function original(item, { b2 = null, archived = null, telegram = null } = {}) {
  state = { item: { realmId: 'realm-a', kind: 'bill', telegramMessageId: 401, telegramFileId: 'f1', ...item }, b2, archived, telegram };
  const { getOriginal } = await import('../managers/inboxmanager.js');
  const headers = {};
  let body;
  await getOriginal(
    { realm: { _id: 'realm-a' }, params: { id: ITEM_ID } },
    { setHeader: (k, v) => (headers[k] = v), send: (b) => (body = b), end: (b) => (body = b) }
  );
  return { type: headers['Content-Type'], disposition: headers['Content-Disposition'], body };
}
const ALBUM = { sourceFileName: 'photos-401.pdf', sourceMimeType: 'application/pdf', sourcePdfUrl: 'R-1/bills/tg-401/photos-401.pdf' };

describe('the original of a bill of several photos', () => {
  it('from the archive: the PDF, as a PDF named photos-<message>.pdf', async () => {
    const got = await original(ALBUM, { b2: { bucket: 'b' }, archived: PDF });
    expect(got.type).toBe('application/pdf');
    expect(got.disposition).toContain('photos-401.pdf');
    expect(Buffer.compare(Buffer.from(got.body), PDF)).toBe(0);
  });

  it('without the archive: Telegram\u2019s photo, said as a JPEG named photo-<message>.jpg', async () => {
    const got = await original(ALBUM, { b2: null, telegram: JPEG });
    expect(got.type).toBe('image/jpeg');
    expect(got.disposition).toContain('photo-401.jpg');
    expect(Buffer.compare(Buffer.from(got.body), JPEG)).toBe(0);
  });
});

describe('every other row: as today', () => {
  it('a single photo, a PDF file, without the archive', async () => {
    const photo = await original({ sourceFileName: 'photo-5.jpg', sourceMimeType: 'image/jpeg' }, { telegram: JPEG });
    expect([photo.type, photo.disposition]).toEqual(['image/jpeg', "attachment; filename*=UTF-8''photo-5.jpg"]);
    const file = await original({ sourceFileName: 'bill.pdf', sourceMimeType: 'application/pdf' }, { telegram: PDF });
    expect([file.type, file.disposition]).toEqual(['application/pdf', "attachment; filename*=UTF-8''bill.pdf"]);
  });
});
