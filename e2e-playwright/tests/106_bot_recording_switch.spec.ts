/**
 * THE BOT'S RECORDING SWITCH IN SETTINGS (order EXEC-1b-B2, 25/12/2026), through the Greek app.
 * The landlord's Telegram bot records a rent payment he confirms only when the organisation's
 * switch `thirdParties.telegram.recordRentPayments` is on. The switch is a row of the Telegram
 * section of «Υπηρεσίες τρίτων» (S1, S2), saved by itself the moment it is flipped (EXEC-1b-B3); the
 * commands list under it says what the SAVED switch does (S3, S4) and each row's pill what the
 * command did (S5); the bell shows the bot's two notices with their glyphs.
 *
 * SAFE ON THE REAL INSTALLATION: this spec turns a money switch on, so
 * - it refuses to run, before any write, on any organisation but CYPRESS-TEST-DO-NOT-USE;
 * - before any write it takes the organisation's WHOLE `thirdParties` (the form's save writes the
 *   other providers too); a stored bot token stops it there, writing nothing: a bot that can read
 *   the organisation must never see recording on;
 * - the section is turned on WITHOUT a token (no poller reads an organisation without one);
 * - `afterAll` (only when the snapshot was taken) first puts `thirdParties` back exactly as it was,
 *   but for a switch that was on, which comes back OFF; then it removes the seeded rows, even when
 *   the restore failed; then it asserts the switch is not on, the settings equal the snapshot and
 *   no seeded row is left.
 * WHAT IT CANNOT DO: a run that is killed after the «on» test, or whose restore itself fails, leaves
 * the switch on in the test organisation. That organisation has no bot token, so no poller reads
 * it, and the next run starts by removing the switch.
 * The seeded command rows carry `settledAt` two days back and `lookedAt` now: the live poller's
 * pass resolves an `unknown` command it has not looked at for an hour (botexecution.ts), and on
 * 25/12 it turned the seeded «Προς έλεγχο» row into «Δεν καταχωρήθηκε» between two tests.
 * Command rows and bell rows are seeded straight into the database (the only writer of either is a
 * whole Telegram dialogue), each carrying the marker below. Invented names and amounts.
 */
import { expect, Locator, Page, test } from '@playwright/test';
import { signIn } from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

// the one organisation this spec may write to
const TEST_ORG = 'CYPRESS-TEST-DO-NOT-USE';
const ORG = process.env.TEST_ORG_NAME || '';
const MARK = 'E2E-106';
const mongo = (js: string) => String(mongoExec(js) ?? '').trim();
const lastLine = (out: string) => out.split('\n').pop() || '';

const S1 = 'Καταχώρηση καταβολών ενοικίου από το bot';
const S2 =
  'Όταν είναι ενεργό, μια καταβολή ενοικίου που επιβεβαιώνετε στο Telegram καταχωρείται στα Ενοίκια. Όταν είναι ανενεργό, οι εντολές καταγράφονται μόνο ως δείγματα.';
const S3 = 'Εντολές στο bot';
const S4 =
  'Οι καταβολές ενοικίου που επιβεβαιώνετε καταχωρούνται στα Ενοίκια. Οι υπόλοιπες εντολές καταγράφονται ως δείγματα.';
const TODAY_TITLE = 'Φωνητικές εντολές (δοκιμαστική λειτουργία)';
const TODAY_HELPER =
  'Οι εντολές που στέλνετε στο bot καταγράφονται ως δείγματα επικύρωσης. Καμία καταβολή δεν καταχωρείται αυτόματα σε αυτή τη φάση.';

// one seeded command row per pill: [name, executionState or none, the pill]
const ROWS: [string, string | null, string][] = [
  [`${MARK} ΚΑΠΠΑ`, 'recorded', 'Καταχωρήθηκε'],
  [`${MARK} ΛΑΜΔΑ`, 'already', 'Καταχωρήθηκε'],
  [`${MARK} ΜΙ`, 'refused', 'Δεν καταχωρήθηκε'],
  [`${MARK} ΝΙ`, 'unknown', 'Προς έλεγχο'],
  [`${MARK} ΞΙ`, null, 'Επικυρώθηκε']
];
const UNKNOWN_TEXT = `Δεν επιβεβαιώθηκε αν καταχωρήθηκε η καταβολή: ${MARK} ΝΙ, 100,00 €, Δεκέμβριος 2026. Ελέγξτε τα Ενοίκια του μήνα.`;
const UNDELIVERABLE_TEXT = `Καταχωρήθηκε στα Ενοίκια ${MARK} ΚΑΠΠΑ 50,00 € · Δεκέμβριος 2026 · μεταφορά`;

let realmId = '';
/** `thirdParties` before the run as mongo-shell source (`tojson`), `undefined` when absent; null
 *  while not taken: then nothing was written and nothing is put back. */
let snapshot: string | null = null;

/** The switch and the section as stored: `{ selected, rrp }` (rrp: 'absent' when not stored). */
function stored(): { selected: unknown; rrp: unknown } {
  return JSON.parse(
    lastLine(
      mongo(`
        var t = (db.realms.findOne({ _id: ObjectId('${realmId}') }).thirdParties || {}).telegram || {};
        print(JSON.stringify({ selected: t.selected, rrp: t.recordRentPayments === undefined ? 'absent' : t.recordRentPayments }));
      `)
    )
  );
}

function removeSeeds(): void {
  mongo(`// REMOVE-SEEDS
    db.inboxitems.remove({ realmId: '${realmId}', sourceFileName: '${MARK}' });
    db.inboxitems.remove({ realmId: '${realmId}', dedupeKey: { $in: ['${MARK}:unknown', '${MARK}:undeliverable'] } });
  `);
}

function seed(): void {
  const rows = ROWS.map(
    ([name, state], i) => `{
      realmId: '${realmId}', source: 'telegram', kind: 'voiceCommand', status: 'validated',
      sourceFileName: '${MARK}',
      voiceCommand: {
        intent: 'rentPayment', personId: 'e2e-106-${i}', personName: '${name}', personConfidence: 1,
        amount: ${100 - i * 10}, amountSource: 'text', month: 12, year: 2026,
        transcript: [{ text: 'ενοίκιο', source: 'text' }], telegramFileIds: [], decodes: [],
        corrections: 0, outcome: 'validated'${state ? `, mode: 'execute', execution: { state: '${state}', settledAt: new Date(Date.now() - 172800000), lookedAt: new Date() }` : ''}
      },
      createdDate: new Date(Date.now() - ${i} * 60000), updatedDate: new Date()
    }`
  );
  const nl = 'String.fromCharCode(10)';
  const out = mongo(`
    db.inboxitems.insertMany([${rows.join(',')}]);
    var undeliverable = ['✓ Καταχωρήθηκε στα Ενοίκια', '${MARK} ΚΑΠΠΑ', '50,00 € · Δεκέμβριος 2026 · μεταφορά'].join(${nl});
    db.inboxitems.insertMany([
      { realmId: '${realmId}', source: 'system', kind: 'notice', status: 'pending',
        notice: { code: 'bot-payment-unknown', message: '${UNKNOWN_TEXT}', link: '/rents/2026.12' },
        dedupeKey: '${MARK}:unknown', createdDate: new Date(), updatedDate: new Date() },
      { realmId: '${realmId}', source: 'system', kind: 'notice', status: 'pending',
        notice: { code: 'bot-payment-undeliverable', message: undeliverable, link: '/rents/2026.12' },
        dedupeKey: '${MARK}:undeliverable', createdDate: new Date(), updatedDate: new Date() }
    ]);
    print('seeded=' + db.inboxitems.count({ realmId: '${realmId}', $or: [{ sourceFileName: '${MARK}' }, { dedupeKey: /^${MARK}:/ }] }));
  `);
  expect(lastLine(out), 'the seeds landed').toBe(`seeded=${ROWS.length + 2}`);
}

/** mongo-shell source: `snap` = the snapshot, a switch that was on turned off (the exception). */
const snapAsRestored = () => `
  var snap = ${snapshot};
  if (snap && snap.telegram && snap.telegram.recordRentPayments === true) snap.telegram.recordRentPayments = false;
`;

/** `thirdParties` exactly as the snapshot (an absent one stays absent), the switch never on. */
function restore(): void {
  const out = mongo(`${snapAsRestored()}
    var id = ObjectId('${realmId}');
    if (snap === undefined) db.realms.updateOne({ _id: id }, { $unset: { thirdParties: '' } });
    else db.realms.updateOne({ _id: id }, { $set: { thirdParties: snap } });
    print('restored');
  `);
  expect(lastLine(out), 'the settings are put back').toBe('restored');
}

/** 'equal' when `thirdParties` is the snapshot (but for the exception). */
function asSnapshot(): string {
  return lastLine(
    mongo(`${snapAsRestored()}
      var now = db.realms.findOne({ _id: ObjectId('${realmId}') }).thirdParties;
      print(snap === undefined ? (now === undefined ? 'equal' : 'differs') : bsonWoCompare({ x: now }, { x: snap }) === 0 ? 'equal' : 'differs');
    `)
  );
}

async function openSettings(page: Page): Promise<void> {
  await page.goto(`el/${encodeURIComponent(TEST_ORG)}/settings/thirdparties`);
  await expect(page.locator('[data-cy=voiceSamplesCard]')).toBeVisible({
    timeout: 60_000
  });
}
const recordSwitch = (page: Page) =>
  page.locator('#telegramRecordRentPayments');
const sectionSwitch = (page: Page) =>
  page
    .locator('div.text-xl:text-is("Ειδοποιήσεις Telegram")')
    .locator('xpath=..')
    .getByRole('switch');
const card = (page: Page) => page.locator('[data-cy=voiceSamplesCard]');
const cardTitle = (page: Page) => card(page).locator(':scope > div').nth(0);
const cardHelper = (page: Page) => card(page).locator(':scope > div').nth(1);
function seededRow(page: Page, name: string): Locator {
  return card(page)
    .locator('[data-cy=voiceSampleRow]')
    .filter({ hasText: name });
}
/** Flips the bot's switch and waits for the save it makes by itself (no «Αποθήκευση»). */
async function flip(page: Page): Promise<void> {
  const answered = page.waitForResponse(
    (r) =>
      r.request().method() === 'PATCH' && /\/api\/v2\/realms\//.test(r.url())
  );
  await recordSwitch(page).click();
  expect((await answered).status(), 'the flip is saved').toBe(200);
}
async function save(page: Page): Promise<void> {
  const answered = page.waitForResponse(
    (r) =>
      r.request().method() === 'PATCH' && /\/api\/v2\/realms\//.test(r.url())
  );
  await page.locator('[data-cy=submit]').click();
  expect((await answered).status(), 'the save is accepted').toBe(200);
}

test.describe.configure({ mode: 'serial', timeout: 5 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

test.beforeAll(() => {
  // (a) the one organisation, before any write
  expect(ORG, `this spec writes only to ${TEST_ORG}`).toBe(TEST_ORG);
  realmId = lastLine(
    mongo(`
      var r = db.realms.find({ name: '${TEST_ORG}' }).toArray();
      print(r.length === 1 ? r[0]._id.str : 'organisations named so: ' + r.length);
    `)
  );
  expect(realmId, `exactly one ${TEST_ORG}`).toMatch(/^[0-9a-f]{24}$/);
  // (b) the whole thirdParties and whether a bot token is stored, in one read
  const [token, taken] = mongo(`// SNAPSHOT
    var r = db.realms.findOne({ _id: ObjectId('${realmId}') });
    var t = r.thirdParties && r.thirdParties.telegram;
    print(t && typeof t.botToken === 'string' && t.botToken.length > 0 ? 'token' : 'no token');
    print(r.thirdParties === undefined ? 'undefined' : tojson(r.thirdParties, '', true));
  `)
    .split('\n')
    .slice(-2);
  expect(
    token,
    `${TEST_ORG} has a Telegram bot token stored: this spec turns recording on and that bot could act on it. Nothing was written; remove the token to run it.`
  ).toBe('no token');
  expect(taken, 'the snapshot was read').toBeTruthy();
  snapshot = taken;

  removeSeeds();
  // the section on, no token (no poller reads an organisation without one), the switch never stored
  mongo(`
    db.realms.updateOne(
      { _id: ObjectId('${realmId}') },
      { $set: { 'thirdParties.telegram.selected': true }, $unset: { 'thirdParties.telegram.recordRentPayments': '' } }
    );
  `);
  expect(stored()).toEqual({ selected: true, rrp: 'absent' });
  seed();
});

test.afterAll(() => {
  if (snapshot === null) return; // not taken: nothing was written
  try {
    restore();
  } finally {
    removeSeeds();
  }
  // THE GUARD: recording is never left on, and the settings are as they were
  expect(stored().rrp, 'the switch is not on after the run').not.toBe(true);
  expect(asSnapshot(), 'thirdParties as before the run').toBe('equal');
  expect(
    lastLine(
      mongo(
        `print(db.inboxitems.count({ realmId: '${realmId}', $or: [{ sourceFileName: '${MARK}' }, { dedupeKey: /^${MARK}:/ }] }))`
      )
    ),
    'no seeded row is left'
  ).toBe('0');
});

test("off: the switch shows S1 and S2, the list today's title; the rows their pills", async ({
  page
}) => {
  await signIn(page);
  await openSettings(page);
  await expect(recordSwitch(page)).toHaveAttribute('aria-checked', 'false');
  await expect(
    page.locator('label[for="telegramRecordRentPayments"]')
  ).toHaveText(S1);
  await expect(page.getByText(S2, { exact: true })).toHaveCount(1);
  await expect(cardTitle(page)).toHaveText(TODAY_TITLE);
  await expect(cardHelper(page)).toHaveText(TODAY_HELPER);
  for (const [name, , pill] of ROWS) {
    await expect(seededRow(page, name)).toHaveCount(1);
    await expect(
      seededRow(page, name).locator(':scope > div').last()
    ).toHaveText(pill);
  }
});

test('on by the flip alone (no «Αποθήκευση»), a reload: still on; the list shows S3 and S4, the pills as before', async ({
  page
}) => {
  await signIn(page);
  await openSettings(page);
  await flip(page);
  await expect(recordSwitch(page)).toHaveAttribute('aria-checked', 'true');
  await expect(cardTitle(page)).toHaveText(S3);
  expect(stored()).toEqual({ selected: true, rrp: true });
  await page.reload();
  await expect(card(page)).toBeVisible({ timeout: 60_000 });
  await expect(recordSwitch(page)).toHaveAttribute('aria-checked', 'true');
  await expect(cardTitle(page)).toHaveText(S3);
  await expect(cardHelper(page)).toHaveText(S4);
  for (const [name, , pill] of ROWS) {
    await expect(
      seededRow(page, name).locator(':scope > div').last()
    ).toHaveText(pill);
  }
});

test('the Telegram section off and saved: the stored switch is kept, and back when the section is on', async ({
  page
}) => {
  await signIn(page);
  await openSettings(page);
  await sectionSwitch(page).click();
  await expect(recordSwitch(page)).toHaveCount(0);
  await save(page);
  expect(stored()).toEqual({ selected: false, rrp: true });
  await page.reload();
  await expect(sectionSwitch(page)).toHaveAttribute('aria-checked', 'false', {
    timeout: 60_000
  });
  await sectionSwitch(page).click();
  await expect(recordSwitch(page)).toHaveAttribute('aria-checked', 'true');
  await save(page);
  expect(stored()).toEqual({ selected: true, rrp: true });
});

test("off by the flip alone, a reload: off, today's title and helper", async ({
  page
}) => {
  await signIn(page);
  await openSettings(page);
  await expect(recordSwitch(page)).toHaveAttribute('aria-checked', 'true');
  await flip(page);
  expect(stored()).toEqual({ selected: true, rrp: false });
  await page.reload();
  await expect(card(page)).toBeVisible({ timeout: 60_000 });
  await expect(recordSwitch(page)).toHaveAttribute('aria-checked', 'false');
  await expect(cardTitle(page)).toHaveText(TODAY_TITLE);
  await expect(cardHelper(page)).toHaveText(TODAY_HELPER);
});

test('the bell: the two notices, «Άνοιγμα» to the month, «Απόρριψη»', async ({
  page
}) => {
  await signIn(page);
  await openSettings(page);
  const bell = page.getByRole('button', { name: 'Ειδοποιήσεις' });
  const notice = (text: string) =>
    page
      .locator('[data-radix-popper-content-wrapper] div.p-4')
      .filter({ hasText: text });
  await bell.click();
  await expect(notice(UNKNOWN_TEXT)).toHaveCount(1);
  await expect(notice(UNDELIVERABLE_TEXT)).toHaveCount(1);
  await expect(notice(UNKNOWN_TEXT).locator('div.leading-relaxed')).toHaveText(
    UNKNOWN_TEXT
  );
  const open = notice(UNKNOWN_TEXT).getByRole('link', { name: 'Άνοιγμα' });
  await expect(open).toHaveAttribute(
    'href',
    new RegExp(`/${encodeURIComponent(TEST_ORG)}/rents/2026\\.12$`)
  );
  await open.click();
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 60_000 })
    .toMatch(/\/rents\/2026\.12$/);
  await bell.click();
  await notice(UNDELIVERABLE_TEXT)
    .getByRole('button', { name: 'Απόρριψη' })
    .click();
  await expect(notice(UNDELIVERABLE_TEXT)).toHaveCount(0);
  await expect
    .poll(() =>
      lastLine(
        mongo(
          `print(db.inboxitems.findOne({ realmId: '${realmId}', dedupeKey: '${MARK}:undeliverable' }).status)`
        )
      )
    )
    .not.toBe('pending');
});
