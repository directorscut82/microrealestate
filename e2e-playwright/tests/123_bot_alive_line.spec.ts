/**
 * THE BOT'S LINE IN SETTINGS (order ALIVE, 27/12/2026), through the Greek app.
 * Under «Chat ID διαχειριστή» of Ρυθμίσεις › Τρίτοι one line says whether the landlord's Telegram
 * bot is alive, from what the poller records on the organisation's `telegramoffsets` document
 * (managers/telegramstatus.ts): working / the token refused / another failure / no poll yet / the
 * poller silent; nothing when the SAVED settings have Telegram off. Each state is seeded straight
 * into the database and the page read again.
 *
 * SAFE ON THE REAL INSTALLATION:
 * - it refuses to run, before any write, on any organisation but CYPRESS-TEST-DO-NOT-USE;
 * - before any write it takes the organisation's `thirdParties.telegram` and its offsets document;
 *   `afterAll` (only when that was taken) puts both back exactly and asserts they are back;
 * - the stored token it seeds is NOT a token (it cannot be deciphered): the poller skips the
 *   organisation, so no bot runs and nothing overwrites the seeded state; recording stays off.
 * Invented values only.
 */
import { expect, Page, test } from '@playwright/test';
import { signIn } from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const TEST_ORG = 'CYPRESS-TEST-DO-NOT-USE';
const ORG = process.env.TEST_ORG_NAME || '';
const mongo = (js: string) => String(mongoExec(js) ?? '').trim();
const lastLine = (out: string) => out.split('\n').pop() || '';

// the owner's words (W4), character for character
const WORKING_NOW =
  'Το bot λειτουργεί. Τελευταία επικοινωνία με το Telegram πριν από λίγα δευτερόλεπτα.';
const REFUSED =
  'Το bot δεν επικοινωνεί με το Telegram από 26/12/2026 21:23. Το Telegram δεν δέχεται το token. Ελέγξτε το «Token bot».';
const FAILING =
  'Το bot δεν επικοινωνεί με το Telegram από 26/12/2026 21:23 (σφάλμα σύνδεσης).';
const NEVER = 'Το bot δεν έχει επικοινωνήσει ακόμα με το Telegram.';
const SILENT = 'Το bot δεν επικοινωνεί με το Telegram από 26/12/2026 21:23.';
// 21:23 in Athens
const AT = "new Date('2026-12-26T19:23:00Z')";

let realmId = '';
/** mongo-shell source of what is put back: `tg` (thirdParties.telegram) and `off` (the document). */
let snapshot: string | null = null;

const line = (page: Page) => page.locator('[data-cy=telegramBotStatus]');

/** The organisation's Telegram settings: on with a stored «token» no poller can use, or off. */
function settings(on: boolean): void {
  mongo(`
    db.realms.updateOne({ _id: ObjectId('${realmId}') }, { $set: { 'thirdParties.telegram': {
      selected: ${on}, botToken: 'E2E-123-not-a-token', adminChatId: '777', recordRentPayments: false } } });
  `);
}
/** The offsets document as the poller would have left it (`null`: none at all). */
function offsets(fields: string | null): void {
  mongo(`
    db.telegramoffsets.deleteMany({ realmId: '${realmId}' });
    ${fields === null ? '' : `db.telegramoffsets.insertOne(Object.assign({ realmId: '${realmId}', lastUpdateId: 21 }, ${fields}));`}
  `);
}
async function openSettings(page: Page): Promise<void> {
  await page.goto(`el/${encodeURIComponent(TEST_ORG)}/settings/thirdparties`);
  await expect(page.locator('[data-cy=voiceSamplesCard]')).toBeVisible({
    timeout: 60_000
  });
}
async function says(page: Page, words: string): Promise<void> {
  await openSettings(page);
  await expect(line(page)).toHaveCount(1);
  await expect(line(page)).toHaveText(words);
  // right under the chat id
  await expect(
    page
      .locator('#telegramAdminChatId')
      .locator('xpath=..')
      .locator('xpath=following-sibling::*[1]')
  ).toHaveAttribute('data-cy', 'telegramBotStatus');
}

test.describe.configure({ mode: 'serial', timeout: 3 * 60_000 });
test.use({ viewport: { width: 1280, height: 900 } });

test.beforeAll(() => {
  expect(ORG, `this spec writes only to ${TEST_ORG}`).toBe(TEST_ORG);
  realmId = lastLine(
    mongo(`
      var r = db.realms.find({ name: '${TEST_ORG}' }).toArray();
      print(r.length === 1 ? r[0]._id.str : 'organisations named so: ' + r.length);
    `)
  );
  expect(realmId, `exactly one ${TEST_ORG}`).toMatch(/^[0-9a-f]{24}$/);
  const taken = lastLine(
    mongo(`// SNAPSHOT
      var r = db.realms.findOne({ _id: ObjectId('${realmId}') });
      var tg = r.thirdParties && r.thirdParties.telegram;
      var off = db.telegramoffsets.findOne({ realmId: '${realmId}' });
      print('var tg = ' + (tg === undefined ? 'undefined' : tojson(tg, '', true)) + '; var off = ' + (off === null ? 'null' : tojson(off, '', true)) + ';');
    `)
  );
  expect(taken, 'the snapshot was read').toMatch(/^var tg = /);
  snapshot = taken;
  settings(true);
});

test.afterAll(() => {
  if (snapshot === null) return;
  const out = mongo(`${snapshot}
    var id = ObjectId('${realmId}');
    if (tg === undefined) db.realms.updateOne({ _id: id }, { $unset: { 'thirdParties.telegram': '' } });
    else db.realms.updateOne({ _id: id }, { $set: { 'thirdParties.telegram': tg } });
    db.telegramoffsets.deleteMany({ realmId: '${realmId}' });
    if (off !== null) db.telegramoffsets.insertOne(off);
    var nowTg = db.realms.findOne({ _id: id }).thirdParties.telegram;
    var nowOff = db.telegramoffsets.findOne({ realmId: '${realmId}' });
    print((tg === undefined ? nowTg === undefined : bsonWoCompare({ x: nowTg }, { x: tg }) === 0) &&
      (off === null ? nowOff === null : bsonWoCompare(nowOff, off) === 0) ? 'restored' : 'differs');
  `);
  expect(lastLine(out), 'the settings and the offsets are put back').toBe(
    'restored'
  );
});

test('no offsets document: «no poll yet», muted', async ({ page }) => {
  offsets(null);
  await signIn(page);
  await says(page, NEVER);
  await expect(line(page).locator('svg')).toHaveCount(0);
});

test('an offsets document of before (no new field): «no poll yet»', async ({
  page
}) => {
  offsets(`{ updatedDate: ${AT} }`);
  await signIn(page);
  await says(page, NEVER);
});

test('a successful poll just now: working, with its mark', async ({ page }) => {
  offsets('{ lastPollAt: new Date() }');
  await signIn(page);
  await says(page, WORKING_NOW);
  await expect(line(page).locator('svg')).toHaveCount(1);
});

test('Telegram refused the token since 21:23: the second line, with its mark', async ({
  page
}) => {
  offsets(
    `{ lastPollAt: new Date(${AT}.getTime() - 60000), pollError: 'token', pollErrorStatus: 401, pollFailingSince: ${AT} }`
  );
  await signIn(page);
  await says(page, REFUSED);
  await expect(line(page).locator('svg')).toHaveCount(1);
});

test('another failure since 21:23: the third line', async ({ page }) => {
  offsets(
    `{ pollError: 'http', pollErrorStatus: 500, pollFailingSince: ${AT} }`
  );
  await signIn(page);
  await says(page, FAILING);
});

test('no error and no success for over five minutes: the poller silent', async ({
  page
}) => {
  offsets(`{ lastPollAt: ${AT} }`);
  await signIn(page);
  await says(page, SILENT);
});

test('Telegram off as saved: no line, no error on the page', async ({
  page
}) => {
  offsets(
    `{ pollError: 'token', pollErrorStatus: 401, pollFailingSince: ${AT} }`
  );
  settings(false);
  await signIn(page);
  await page.goto(`el/${encodeURIComponent(TEST_ORG)}/settings/thirdparties`);
  await expect(page.locator('[data-cy=thirdpartiesPage]')).toBeVisible({
    timeout: 60_000
  });
  // the switch turned on and not saved: still no line
  await page
    .locator('div.text-xl:text-is("Ειδοποιήσεις Telegram")')
    .locator('xpath=..')
    .getByRole('switch')
    .click();
  await expect(page.locator('#telegramAdminChatId')).toBeVisible();
  await expect(line(page)).toHaveCount(0);
  settings(true);
});
