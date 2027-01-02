/**
 * ALBUM-2 — A BILL SENT AS SEVERAL PHOTOS IS STILL «OCR» IN THE BUILDING'S FILE BROWSER, and its
 * window shows ALL its pages, in the Greek app, at 1280 and at 390.
 *
 * The bot keeps a bill that arrived as several photos as ONE PDF of them, named
 * `photos-<first message>.pdf`. Its figures were read off pictures, so the file browser calls it what
 * a photo is called: the pill «OCR» («Άνοιγμα της σαρωμένης εικόνας»), the window
 * «Λογαριασμός · OCR», and the window shows its PICTURES, one under the other, not the PDF in a
 * frame (a phone's browser draws none there). A bill whose file is an ordinary PDF keeps «PDF» and its
 * frame.
 *
 * The bot's file is known by its PLACE, `tg-<N>/photos-<N>.pdf` (repair 3): only the bot writes
 * there (the api's albumFile.test.js), so the spec seeds that key on a Bill and gives the page the
 * file's bytes at the file service's door; the PDF is made the way the bot makes it (`picturesPdf`,
 * from small INVENTED pictures). Beside it, a PDF of HIS OWN that he named `photos-<digits>.pdf`,
 * attached through the app's own «attach-source» (the way «Εισαγωγή λογαριασμού» stores it, under
 * its bill's id): «PDF» and its frame. Seeded on the TEST organisation (TB-150-…, removed before
 * and after).
 *
 * RED on an app without billFileKind (the pill and the window of the photos say «PDF»).
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import { picturesPdf } from '../../services/api/src/managers/picturespdf';
import { albumPictures } from '../../services/api/src/__tests__/fixtures/albumPictures';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  createBillBuilding,
  monthRef,
  openBuildingMonth,
  removeLedgerFixtures,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL || '';
const MARK = 'TB-150';
const BUILDING = `${MARK} ΚΤΙΡΙΟ ΦΩΤΟΓΡΑΦΙΩΝ`;
const MESSAGE = 1500001;
// a front and two backs, in the order the PDF holds them
const PAGES = ['front', 'back', 'back2'] as const;
const month = monthRef(-1);
// two invented bills of the month, told apart by their amounts
const PHOTOS_BILL = { id: '64b00000000000000150a001', amount: '41,20' };
const PDF_BILL = { id: '64b00000000000000150a002', amount: '30,00' };
// (repair 3) a PDF of his own that he named as the bot names its file: uploaded, it lives under
// its bill's id, not in the bot's `tg-<N>/photos-<N>.pdf`, and stays «PDF»
const OWN_PDF_NAME = 'photos-1500002.pdf';

test.describe.configure({ mode: 'serial', timeout: 5 * 60_000 });

let api: APIRequestContext;
let seed: LeaseSeed;
let buildingId = '';
// the PDF of the bot's place and his own PDF's key (where the app stored it)
let photosPdf: Buffer = Buffer.alloc(0);
let ownPdf: Buffer = Buffer.alloc(0);
let photosKey = '';
let ownKey = '';
let ownStored = false;

const headers = () => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});
const clean = async () => {
  await removeLedgerFixtures(api, seed, { buildings: [BUILDING] });
  mongoExec(
    `db.bills.deleteMany({ realmId: '${seed.realmId}', ocrText: /^${MARK}/ })`
  );
};
/** The file attached to a bill under its own name: the stored key, or null without a bucket. */
async function attach(
  billId: string,
  name: string,
  buffer: Buffer
): Promise<string | null> {
  const r = await api.post(`${GATEWAY}/api/v2/bills/${billId}/attach-source`, {
    headers: headers(),
    multipart: { source: { name, mimeType: 'application/pdf', buffer } }
  });
  expect(r.status(), await r.text()).toBe(200);
  const body = await r.json();
  return body.archived ? body.pdfUrl : null;
}

test.beforeAll(async () => {
  api = await request.newContext();
  seed = await ensureSeedLease(api);
  await clean();
  const built = await createBillBuilding(api, seed, {
    name: BUILDING,
    atakPrefix: '915015',
    propertyIds: [],
    expenseName: `${MARK} Ρεύμα`,
    billingId: '999015001',
    startTerm: month.term
  });
  buildingId = built.buildingId;
  // the ordinary PDF on an expense of its own (a database may still hold one bill per expense and month)
  const second = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/expenses`,
    {
      headers: { ...headers(), 'Content-Type': 'application/json' },
      data: {
        name: `${MARK} Νερό`,
        type: 'water_common',
        amount: 0,
        isVariable: true,
        allocationMethod: 'general_thousandths',
        isRecurring: true,
        startTerm: month.term
      }
    }
  );
  expect([200, 201], await second.text()).toContain(second.status());
  const secondId = (
    (await second.json()).expenses as Array<{ _id: string; name: string }>
  ).find((e) => e.name === `${MARK} Νερό`)!._id;
  const inserted = mongoExec(`
    [['${PHOTOS_BILL.id}', 41.2, '${built.expenseId}'], ['${PDF_BILL.id}', 30, '${secondId}']].forEach(function (b) {
      db.bills.insert({ _id: ObjectId(b[0]), realmId: '${seed.realmId}', buildingId: '${buildingId}',
        expenseId: b[2], provider: 'deh', billingId: '999015001', totalAmount: b[1],
        term: ${month.term}, periodStart: new Date(${month.year}, ${month.month - 1}, 1),
        periodEnd: new Date(${month.year}, ${month.month}, 0), issueDate: new Date(${month.year}, ${month.month - 1}, 5),
        status: 'pending', ocrText: '${MARK} invented', createdDate: new Date(), updatedDate: new Date() });
    });
    print(db.bills.count({ realmId: '${seed.realmId}', ocrText: /^${MARK}/ }));
  `);
  test.skip(inserted === null, 'mongoExec unavailable');
  expect(String(inserted).trim().split('\n').pop(), String(inserted)).toBe('2');
  const pictures = albumPictures();
  photosPdf = picturesPdf(PAGES.map((name) => pictures[name]));
  // an ordinary PDF of his own (one page of the same kind), named as the bot names its file
  ownPdf = picturesPdf([pictures.front]);
  const prefix = `${seed.realmName}-${seed.realmId}/bills`;
  // the bot's place, which only the bot writes (its api test: albumFile.test.js): seeded as the key,
  // its bytes given to the page below
  photosKey = `${prefix}/tg-${MESSAGE}/photos-${MESSAGE}.pdf`;
  // his own PDF through the app's own upload (attach-source): under its bill's id
  const stored = await attach(PDF_BILL.id, OWN_PDF_NAME, ownPdf);
  ownStored = !!stored;
  ownKey = stored || `${prefix}/${PDF_BILL.id}/${OWN_PDF_NAME}`;
  expect(ownKey, 'his own file lives under its bill').toContain(
    `/${PDF_BILL.id}/${OWN_PDF_NAME}`
  );
  mongoExec(`
    db.bills.updateOne({ _id: ObjectId('${PHOTOS_BILL.id}') }, { $set: { pdfUrl: '${photosKey}' } });
    db.bills.updateOne({ _id: ObjectId('${PDF_BILL.id}') }, { $set: { pdfUrl: '${ownKey}' } });
  `);
});

test.afterAll(async () => {
  if (seed) await clean();
});

for (const [width, height] of [
  [1280, 900],
  [390, 844]
]) {
  test(`at ${width}: the bill of ${PAGES.length} photos says «OCR», its window «Λογαριασμός · OCR» with its pictures; his own PDF named ${OWN_PDF_NAME} «PDF» and its frame`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height });
    // the file at the bot's place (and his own, where no bucket could hold it): its bytes, as the
    // file service gives them
    await page.route('**/documents/by-key?*', (route) => {
      const key = new URL(route.request().url()).searchParams.get('key');
      const body =
        key === photosKey
          ? photosPdf
          : key === ownKey && !ownStored
            ? ownPdf
            : null;
      return body
        ? route.fulfill({ status: 200, contentType: 'application/pdf', body })
        : route.continue();
    });
    await signIn(page);
    await openBuildingMonth(page, seed.realmName, buildingId, month);
    const rowOf = (amount: string) =>
      page.locator('[data-cy=expenseRowBill]').filter({ hasText: amount });
    await expect(page.locator('[data-cy=expenseRowBill]')).toHaveCount(2, {
      timeout: 30_000
    });
    const photosPill = rowOf(PHOTOS_BILL.amount).locator(
      '[data-cy=billSourcePill]'
    );
    const pdfPill = rowOf(PDF_BILL.amount).locator('[data-cy=billSourcePill]');
    await expect(photosPill).toHaveText('OCR');
    await expect(photosPill).toHaveAttribute(
      'title',
      'Άνοιγμα της σαρωμένης εικόνας'
    );
    await expect(pdfPill).toHaveText('PDF');
    await expect(pdfPill).toHaveAttribute('title', 'Άνοιγμα του λογαριασμού');
    await page.screenshot({ path: `test-results/150-row-${width}.png` });

    await photosPill.click();
    const dialog = page.locator('[role=dialog]').first();
    await expect(dialog).toContainText('Λογαριασμός · OCR');
    // its PICTURES, one under the other, each drawn (a phone's browser draws no PDF in a frame)
    const pictures = dialog.locator('[data-cy=billPhotoPages] img');
    await expect(pictures, 'one picture per page').toHaveCount(PAGES.length, {
      timeout: 30_000
    });
    await expect
      .poll(
        () =>
          pictures.evaluateAll((all) =>
            all.map((i) => (i as HTMLImageElement).naturalWidth > 0)
          ),
        { timeout: 15_000 }
      )
      .toEqual(PAGES.map(() => true));
    await expect(
      dialog.locator('[data-cy=billPdfFrame]'),
      'no frame'
    ).toHaveCount(0);
    await page.screenshot({ path: `test-results/150-photos-${width}.png` });

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await pdfPill.click();
    await expect(page.locator('[role=dialog]').first()).toContainText(
      'Λογαριασμός · PDF'
    );
    await expect(
      page.locator('[role=dialog]').first().locator('[data-cy=billPdfFrame]')
    ).toHaveCount(1, { timeout: 30_000 });
  });
}
