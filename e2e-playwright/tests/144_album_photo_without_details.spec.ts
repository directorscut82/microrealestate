/**
 * ALBUM-1, repair 3 — A PHOTO WITH NO BILL DETAILS STAYS WITH THE BILL, AND THE CARD SAYS SO (the
 * owner's answer, 02/01/2027), in the Greek bell.
 *
 * A photo of an album that carries nothing of a bill (a plain back) is kept as a page of the
 * album's one bill: no card of its own. The bill's card says it, under its title, in its muted meta
 * line: «+1 φωτογραφία χωρίς στοιχεία λογαριασμού», for two or more the plural; a card with no
 * such photo says nothing. At 1280 and at 390 (the line wraps; no button leaves the card).
 *
 * The rows are seeded with DIRECT MONGO INSERTS the way the album stores them (the count in
 * `photosWithoutBillDetails`), on the TEST organisation, each named TB-144-… so the cleanup
 * before and after the run can only remove these. The words are the owner's, letter for letter.
 */
import { Locator, Page, expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import { signIn } from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const MARK = 'TB-144';
const ONE = '+1 φωτογραφία χωρίς στοιχεία λογαριασμού';
const TWO = '+2 φωτογραφίες χωρίς στοιχεία λογαριασμού';
const REFUSED =
  'Δεν αναγνωρίστηκε ως λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA. Αν είναι λογαριασμός, στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία.';

// file name → its count, as the album stores it (none: the field absent, as for a single photo)
const ROWS: { file: string; count?: number; line: string | null }[] = [
  { file: `${MARK}-one.jpg`, count: 1, line: ONE },
  { file: `${MARK}-two.jpg`, count: 2, line: TWO },
  { file: `${MARK}-zero.jpg`, count: 0, line: null },
  { file: `${MARK}-none.jpg`, line: null }
];
// a bill read in full, its card found by its amount (invented)
const FULL_AMOUNT = '41,20';

test.describe.configure({ mode: 'serial', timeout: 5 * 60_000 });

let seed: LeaseSeed;

const clean = () =>
  mongoExec(
    `db.inboxitems.deleteMany({ realmId: '${seed.realmId}', sourceFileName: /^${MARK}-/ })`
  );

function seedRow(file: string, fields: string, n: number): void {
  mongoExec(`
    var d = { realmId: '${seed.realmId}', source: 'telegram', status: 'pending', kind: 'bill',
      sourceFileName: '${file}', telegramMessageId: NumberInt(${1440000 + n}),
      mediaGroupId: '14400000000000${n}', createdDate: new Date(Date.now() - ${n} * 1000), updatedDate: new Date() };
    var o = ${fields};
    for (var k in o) { d[k] = o[k]; }
    db.inboxitems.insert(d);
  `);
}

async function openBell(page: Page): Promise<Locator> {
  await page.goto(`el/${encodeURIComponent(seed.realmName)}/dashboard`);
  const bell = page.getByRole('button', { name: 'Ειδοποιήσεις' });
  await bell.waitFor({ state: 'visible', timeout: 60_000 });
  await bell.click();
  const pop = page.locator('[data-radix-popper-content-wrapper]').first();
  await pop.waitFor({ state: 'visible', timeout: 15_000 });
  return pop;
}
const cardOf = (pop: Locator, file: string) =>
  pop.locator('div.p-4.border-b').filter({ hasText: file }).first();

test.beforeAll(async () => {
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  clean();
  ROWS.forEach((r, i) =>
    seedRow(
      r.file,
      `{ readReason: 'notRecognised', parseError: 'Δεν βρέθηκε περίοδος κατανάλωσης', parsed: {}${
        r.count === undefined
          ? ''
          : `, photosWithoutBillDetails: NumberInt(${r.count})`
      } }`,
      i + 1
    )
  );
  seedRow(
    `${MARK}-full.jpg`,
    `{ parsed: { provider: 'deh', billingId: '999000144', billingIdNormalized: '999000144', totalAmount: 41.2,
        periodStart: new Date('2026-11-01T00:00:00Z'), periodEnd: new Date('2026-11-30T00:00:00Z'),
        issueDate: new Date('2026-12-05T00:00:00Z'), proposedTerm: NumberInt(2026120100), textSource: 'image-ocr' },
      suggestedMatch: null, warnings: [], photosWithoutBillDetails: NumberInt(1) }`,
    ROWS.length + 1
  );
});
test.afterAll(() => {
  if (seed) clean();
});

for (const [width, height] of [
  [1280, 900],
  [390, 844]
]) {
  test(`at ${width}: the line for 1 and for 2 under the card's title, nothing for 0 or none; no button leaves the card`, async ({
    page
  }) => {
    const errors: string[] = [];
    // The deployed pages throw React's hydration errors (#418, #423, #425) on a first load,
    // whatever the page shows (spec 67, its lines 34-49); any OTHER page error fails the test.
    page.on('pageerror', (e) => {
      if (/Minified React error #(418|423|425)/.test(e.message)) return;
      errors.push(e.message);
    });
    await page.setViewportSize({ width, height });
    await signIn(page);
    const pop = await openBell(page);
    for (const r of ROWS) {
      const card = cardOf(pop, r.file);
      await expect(card, r.file).toHaveCount(1);
      await expect(card.locator('[data-cy=inboxRefusal]'), r.file).toHaveText(
        REFUSED
      );
      const line = card.locator('[data-cy=inboxAlbumPhotos]');
      if (r.line) {
        await expect(line, r.file).toHaveText(r.line);
        // in the card's muted meta line, right under its title
        await expect(line, r.file).toHaveClass(
          /text-\[11px\].*text-muted-foreground/
        );
        // the line inside the card, and the card's button inside it too
        const [c, l, b] = await Promise.all([
          card.boundingBox(),
          line.boundingBox(),
          card.locator('button').last().boundingBox()
        ]);
        expect(l!.x + l!.width, r.file).toBeLessThanOrEqual(
          c!.x + c!.width + 0.5
        );
        expect(b!.x + b!.width, r.file).toBeLessThanOrEqual(
          c!.x + c!.width + 0.5
        );
      } else {
        await expect(line, r.file).toHaveCount(0);
      }
    }
    // a bill read in full: the same line under its title
    const full = pop
      .locator('[data-cy=inboxBillCard]')
      .filter({ hasText: FULL_AMOUNT })
      .first();
    await expect(full).toHaveCount(1);
    await expect(full.locator('[data-cy=inboxAlbumPhotos]')).toHaveText(ONE);
    await page.screenshot({ path: `test-results/144-bell-${width}.png` });
    expect(errors).toEqual([]);
  });
}
