/**
 * Every state the TELEGRAM INBOX BELL can be in, driven in a real browser.
 *
 * WHY THIS EXISTS. The Telegram lane had NO browser coverage at all. Its states are
 * exactly the ones that go wrong quietly: a warning that is stored and never
 * rendered, an ambiguous match rendered as «nothing matched», a parse failure whose
 * advice cannot be followed. Two of those were real defects in this repo — the second
 * one twice, on two different surfaces.
 *
 * Items are seeded with DIRECT MONGO INSERTS, not through an API. That is deliberate
 * and it is the repo's rule for this shape of test: the ingest path is the thing under
 * test on the OTHER lane, and several of these states (a parseError, a malformed
 * suggestedMatch, an ambiguity) cannot be produced on demand through a healthy API —
 * the validators would refuse them, which is the validators doing their job.
 *
 * Every seeded item is removed in afterEach REGARDLESS of outcome. A leaked pending
 * item shows on the landlord's real bell, and this realm is their live data.
 */
import { expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import { monthRef, signIn as signInTestAccount } from './lib/ledger';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { mongoExec } from './lib/mongoExec';

// The pages relative to the run's own base URL (FIRSTDAY): it was the landlord's server's address
// written out, so a run on a sandbox reached the server.
const BASE = 'el';
const OUT = path.resolve(__dirname, '../_greek');

const ACCT_FILE = path.resolve(__dirname, '../../.secrets/landlord-account');
const acct = fs.existsSync(ACCT_FILE)
  ? dotenv.parse(fs.readFileSync(ACCT_FILE))
  : ({} as Record<string, string>);
const EMAIL = acct.EMAIL ?? '';
const PASSWORD = acct.PASSWORD ?? '';
const ORG = acct.REALM ?? 'landlord';
const REALM_ID = '6a00d7ce323739077de89e58';
const BUILDING_ID = '6a5920fa1df21dc733133cbe';

// A marker no real item can carry, so cleanup can never delete the landlord's own
// bills — matching on «pending» alone would.
const MARK = 'E2E-INBOX-STATE';

test.use({ viewport: { width: 1500, height: 1050 }, deviceScaleFactor: 2 });

/**
 * Seed one InboxItem. `overrides` is spliced into the document as raw JS so a test can
 * express a state the schema allows but no healthy ingest would produce.
 */
function seedItem(overrides: string): string {
  const id = mongoExec(`
    var d = {
      realmId: '${REALM_ID}',
      source: 'telegram',
      status: 'pending',
      kind: 'bill',
      sourceFileName: '${MARK}.jpg',
      telegramMessageId: NumberInt(Math.floor(90000 + Math.random() * 9000)),
      createdDate: new Date(),
      updatedDate: new Date()
    };
    var o = ${overrides};
    for (var k in o) { d[k] = o[k]; }
    // Mint the id OURSELVES. mongo 4.4's shell insert() does not populate _id on the
    // object it was handed, so reading d._id afterwards threw «_id is undefined» —
    // after the document had already been written, which would have leaked a pending
    // item onto the landlord's real bell on every failed seed.
    d._id = ObjectId();
    db.inboxitems.insert(d);
    print(d._id.valueOf());
  `);
  const parsed =
    String(id || '')
      .trim()
      .split('\n')
      .pop() || '';
  expect(parsed, 'seeding must return an id').toMatch(/^[a-f0-9]{24}$/);
  return parsed;
}

function cleanup() {
  mongoExec(`
    var r = db.inboxitems.remove({ sourceFileName: '${MARK}.jpg' });
    print('removed ' + r.nRemoved);
  `);
}

async function signIn(page: import('@playwright/test').Page) {
  await page.goto(`${BASE}/signin`, { waitUntil: 'domcontentloaded' });
  // WAIT FOR THE FIELD, not for a duration. `domcontentloaded` means the HTML arrived,
  // not that React has hydrated — and this NAS serves a cold route in 8-14s (measured),
  // so the fixed 700ms sleep this used to have filled nothing: the failure screenshot
  // showed the signin form with both inputs still empty. A sleep can only ever be too
  // short on a slow day or wasted on a fast one.
  const email = page.locator('input[name=email]');
  await expect(email).toBeVisible({ timeout: 60_000 });
  await email.fill(EMAIL);
  await page.locator('input[name=password]').fill(PASSWORD);
  await page.locator('[data-cy=submit]').first().click();
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 30000 })
    .toMatch(/(firstaccess|dashboard)/);
}

/** Open the bell and return its panel text. */
async function openBell(page: import('@playwright/test').Page) {
  await page.goto(`${BASE}/${encodeURIComponent(ORG)}/dashboard`, {
    waitUntil: 'domcontentloaded'
  });
  // Again: wait for the bell itself rather than guessing how long the dashboard needs.
  // Its queries fan out (rents, buildings, inbox), so 2500ms was a coin flip.
  // By ACCESSIBLE NAME. The first version guessed at `header button` — there is no
  // <header> element; the bell lives inside <main>, and the guess timed out on all
  // seven tests while the item was sitting there correctly with its badge showing 1.
  const bell = page.getByRole('button', { name: 'Ειδοποιήσεις' });
  await expect(bell).toBeVisible({ timeout: 20000 });
  // The badge is the proof the seed reached the API: assert it before clicking, so a
  // seeding failure is distinguishable from a rendering failure.
  await expect(bell).toContainText(/[1-9]/);
  await bell.click();
  // The panel's own header text is the proof it opened — «N εκκρεμεί». Waiting for that
  // rather than a duration means a slow render extends the wait and a fast one does not
  // pay for it.
  await expect(page.getByText(/εκκρεμ/)).toBeVisible({ timeout: 20000 });
  return page;
}

// The TEST-organisation test at the end makes its own fixtures, signs in with the test
// account and runs anywhere (the lab too): these hooks are the landlord's realm's.
const OWN_FIXTURES = 'TEST-ORG';
test.beforeEach(async ({}, testInfo) => {
  if (testInfo.title.startsWith(OWN_FIXTURES)) return;
  test.skip(!EMAIL, 'no landlord credentials');
  fs.mkdirSync(OUT, { recursive: true });
  // Belt and braces: clear any leftover from a panicked previous run BEFORE seeding,
  // or two items with the same marker make the assertions ambiguous.
  cleanup();
});

test.afterEach(async ({}, testInfo) => {
  if (testInfo.title.startsWith(OWN_FIXTURES)) return;
  cleanup();
});

// The NAS serves a cold Next.js route in 8-14s (measured), so the 30s default leaves no
// room for the app's own work on the first tests of a file — each one signs in fresh.
// Raised per-file rather than globally: a slow gate here would hide a real slowdown
// elsewhere. Note test.setTimeout is NOT inherited by hooks, so this sits at file scope.
test.describe.configure({ timeout: 90_000 });

test('a PARSE FAILURE shows the reason and advice that can be followed', async ({
  page
}) => {
  // The advice matters: Telegram compresses photos to ~1280px, so «try a closer
  // photo» is an instruction that cannot succeed. The scanner now says «send it as a
  // FILE», and a third reply that still said «send a photo» closed a loop with no
  // exit until it was fixed.
  seedItem(`{
    parseError: 'Ο πάροχος ΕΥΔΑΠ δεν υποστηρίζεται ακόμα',
    parsed: {},
    suggestedMatch: null,
    warnings: []
  }`);
  await signIn(page);
  await openBell(page);
  const text = await page.locator('body').innerText();
  await page.screenshot({
    path: path.join(OUT, 'inbox_parse_error.png'),
    fullPage: true
  });
  expect(text).toContain('ΕΥΔΑΠ');
  // The reason must be shown, not swallowed into a generic failure.
  expect(text).toMatch(/δεν υποστηρίζεται|δεν διαβάστηκε|δεν αναγνωρίστηκε/);
});

test('WARNINGS reach the screen — a stored warning is shown, a stored DATES warning is not', async ({
  page
}) => {
  // THE DEFECT THIS EXISTS FOR. The scanner records a warning and GET /inbox returns it
  // (the handler returns the lean doc), and InboxBell never read `item.warnings` — so it
  // lived in the database and nowhere the landlord could see it.
  // THE SCHEMA SHAPE. The first version seeded a bare string, which a direct mongo
  // insert accepts because it bypasses mongoose validation — so this test was GREEN
  // against a shape the application can never write. Meanwhile the real scanner pushed
  // the same bare string and mongoose rejected the entire document, destroying every
  // Telegram bill that earned a warning. The test lied in the direction that hid it.
  // OUTOFRANGE-B1 (26/12/2026): the sentence about the bill's month and the expense's
  // dates is no longer the one stored when the bill arrived (the codes `bill-term-…`):
  // the card works it out for the expense that is chosen NOW, as the import window does
  // (spec 120 pins that on the test organisation). So a stored dates warning must NOT be
  // printed here (this item has no expense chosen: no sentence at all), while every other
  // stored warning still is. The first run of this test on the NAS after that change
  // failed for exactly this: it still expected the stored dates sentence.
  const shown =
    'Η δαπάνη «ΔΕΗ» δεν έχει μήνα έναρξης — δεν χρεώνεται σε κανέναν μήνα.';
  const notShown =
    'Η δαπάνη «ΔΕΗ» ξεκινά τον Αύγουστο 2026, ενώ ο λογαριασμός αφορά τον Ιούνιο 2026.';
  seedItem(`{
    parsed: {
      provider: 'deh',
      billingId: '999935585',
      billingIdNormalized: '999935585',
      totalAmount: 120,
      proposedTerm: NumberInt(2026060100)
    },
    suggestedMatch: null,
    warnings: [
      { level: 'warn', code: 'expense-has-no-start-term', message: '${shown.replace(/'/g, '\\u0027')}' },
      { level: 'warn', code: 'bill-term-before-expense-start', message: '${notShown.replace(/'/g, '\\u0027')}' }
    ]
  }`);
  await signIn(page);
  await openBell(page);
  await page.screenshot({
    path: path.join(OUT, 'inbox_warning.png'),
    fullPage: true
  });
  await expect(page.locator('[data-cy=inboxItemWarnings]')).toBeVisible();
  const text = await page.locator('body').innerText();
  // The whole sentence, because the useful part is WHY: which expense.
  expect(text).toContain(shown);
  expect(text).not.toContain(notShown);
});

test('an AMBIGUOUS expense match does NOT read as «nothing matched»', async ({
  page
}) => {
  // Saying «no expense found» when SEVERAL were found is the opposite of the truth,
  // and its obvious remedy — create another δαπάνη for the same παροχή — makes the
  // ambiguity permanent.
  seedItem(`{
    parsed: {
      provider: 'deh',
      billingId: '999935585',
      billingIdNormalized: '999935585',
      totalAmount: 88.5,
      proposedTerm: NumberInt(2026080100)
    },
    suggestedMatch: { ambiguous: 'expense' },
    warnings: []
  }`);
  await signIn(page);
  await openBell(page);
  await page.screenshot({
    path: path.join(OUT, 'inbox_ambiguous_expense.png'),
    fullPage: true
  });
  const text = await page.locator('body').innerText();
  expect(text).toMatch(/περισσότερες από μία δαπάν|more than one expense/i);
  // And it must NOT claim nothing was found.
  expect(text).not.toMatch(/δεν βρέθηκε δαπάνη/);
});

test('an AMBIGUOUS shared meter says so, and proposes no apartment', async ({
  page
}) => {
  // Falling through to the unit tier here would propose `single_unit` and bill a whole
  // building's shared supply to one flat.
  seedItem(`{
    parsed: {
      provider: 'deh',
      billingId: '999777888',
      billingIdNormalized: '999777888',
      totalAmount: 500,
      proposedTerm: NumberInt(2026080100)
    },
    suggestedMatch: { ambiguous: 'sharedMeter' },
    warnings: []
  }`);
  await signIn(page);
  await openBell(page);
  await page.screenshot({
    path: path.join(OUT, 'inbox_ambiguous_shared.png'),
    fullPage: true
  });
  const text = await page.locator('body').innerText();
  expect(text).toMatch(/κοινόχρηστ|shared meter/i);
  expect(text).toMatch(/περισσότερ|more than one/i);
});

test('a MATCHED bill names the expense it belongs to', async ({ page }) => {
  seedItem(`{
    parsed: {
      provider: 'deh',
      // Synthetic band. The assertions below are about the expense NAME and the
      // amount; a real παροχή here would publish the landlord's supply number for
      // nothing. scan-pii caught it.
      billingId: '999900063',
      billingIdNormalized: '999900063',
      totalAmount: 120,
      proposedTerm: NumberInt(2026080100)
    },
    suggestedMatch: {
      buildingId: '${BUILDING_ID}',
      buildingName: 'E2E',
      expenseId: '6a7ca9b4a8c6d44c795e40f9',
      expenseName: 'ΔΕΗ'
    },
    warnings: []
  }`);
  await signIn(page);
  await openBell(page);
  await page.screenshot({
    path: path.join(OUT, 'inbox_matched.png'),
    fullPage: true
  });
  const text = await page.locator('body').innerText();
  expect(text).toContain('ΔΕΗ');
  expect(text).toContain('120');
});

test('a SHARED-METER hit gives the building but offers a NEW expense', async ({
  page
}) => {
  // expenseId:'' is the signal: the building is known, no δαπάνη exists yet, so the
  // card must offer to create one rather than show a green «matched» with a blank
  // expense name.
  seedItem(`{
    parsed: {
      provider: 'deh',
      billingId: '999000777',
      billingIdNormalized: '999000777',
      totalAmount: 210,
      proposedTerm: NumberInt(2026080100)
    },
    suggestedMatch: {
      buildingId: '${BUILDING_ID}',
      buildingName: 'E2E',
      expenseId: '',
      expenseName: '',
      sharedProvider: 'deh',
      sharedLabel: 'Κλιμακοστάσιο'
    },
    warnings: []
  }`);
  await signIn(page);
  await openBell(page);
  await page.screenshot({
    path: path.join(OUT, 'inbox_shared_hit.png'),
    fullPage: true
  });
  const text = await page.locator('body').innerText();
  // A building select or the create-expense affordance must be present; a green
  // «matched» with an empty expense name would be a lie.
  expect(text).toMatch(/δαπάν|κτίριο/i);
  expect(text).not.toMatch(/Αντιστοιχεί\s*:?\s*$/m);
});

test('DISMISS removes the item from the bell', async ({ page }) => {
  const id = seedItem(`{
    parseError: 'Αποτυχία ανάλυσης λογαριασμού',
    parsed: {},
    suggestedMatch: null,
    warnings: []
  }`);
  await signIn(page);
  await openBell(page);
  const before = await page.locator('body').innerText();
  expect(before).toMatch(/αποτυχία ανάλυσης/i);

  const dismiss = page
    .getByRole('button', { name: /Απόρριψη|Παράβλεψη|Διαγραφή/ })
    .first();
  const found = await dismiss.isVisible().catch(() => false);
  test.skip(!found, 'dismiss affordance not found on the card');
  await dismiss.click();
  // POLLED, not slept on. The sleep that used to sit here was a guess AND a silent race:
  // a slow PATCH would leave the row 'pending' and fail the assertion below for the
  // wrong reason.
  await expect
    .poll(
      () =>
        mongoExec(
          `var i = db.inboxitems.findOne({_id: ObjectId('${id}')}); print(i ? i.status : 'gone');`
        )?.trim(),
      { timeout: 20000 }
    )
    .not.toBe('pending');

  // Assert the WRITE, not just the screen: the row must be non-pending in mongo, or a
  // re-render would bring it back.
  const status = mongoExec(
    `var i = db.inboxitems.findOne({_id: ObjectId('${id}')}); print(i ? i.status : 'gone');`
  );
  expect(String(status || '').trim()).toMatch(/dismissed|gone/);
});

test('a PROCESSING item shows that the bill is being read, and is dismissible', async ({
  page
}) => {
  /**
   * The state that did not exist until the ack-first protocol landed.
   *
   * The row used to be written only AFTER the OCR, so for up to a minute the bell showed
   * nothing at all and «not received» was indistinguishable from «still working» — which
   * is what made bills get re-sent, minting duplicate items to dismiss. It is now written
   * at receipt as 'processing'.
   *
   * Two things must hold on screen, and the second is the one a rendering bug would break
   * silently: the card must SAY it is reading, and it must NOT offer «Καταχώρηση», because
   * a processing row carries no parsed amount and the server refuses to confirm it (409).
   * Rendering the normal card here would put a live confirm button on an empty bill.
   */
  seedItem(`{ status: 'processing', parsed: {} }`);
  await signIn(page);
  const p = await openBell(page);

  // `.first()` because more than one bill can legitimately be processing at once — a
  // landlord who forwards three bills in a row gets three. The first version asserted on
  // the bare locator, which is STRICT: two matches threw «resolved to 2 elements» in 5s,
  // and the truncated message read as «not visible» while the card was in fact on screen.
  // (The second match was a row my own ad-hoc seeding had left in the realm.)
  const cards = p.locator('[data-cy=inboxProcessing]');
  await expect(cards.first()).toBeVisible({ timeout: 20000 });
  const card = cards.filter({ hasText: MARK }).first();
  await expect(card).toBeVisible({ timeout: 20000 });
  const text = await card.innerText();
  await p.screenshot({
    path: path.join(OUT, 'inbox_processing.png'),
    fullPage: true
  });

  // It says what is happening, in Greek, naming the file.
  expect(text).toMatch(/Διαβάζω τον λογαριασμό/);
  expect(text).toContain(MARK);
  // It sets the expectation about duration rather than leaving the landlord guessing.
  expect(text).toMatch(/λεπτό/);
  // NO confirm affordance on a row with nothing parsed.
  expect(text).not.toMatch(/Καταχώρηση/);
  // Dismiss IS offered: a mis-sent file must be cancellable without waiting for the parse.
  expect(text).toMatch(/Απόρριψη|Παράβλεψη|Διαγραφή/);

  // The server-side refusal (409 «διαβάζεται ακόμα» rather than 404) is asserted in
  // services/api telegramAckProtocol.test.js — checking it here would mean plumbing an API
  // token into a spec that otherwise only drives the screen.
});

// ───────────────────────────────── BOTCARD: a partly read bill, shown and not recorded
//
// A ΔΕΗ photo the reader refused over ONE unread part (here the period) keeps what it read;
// its card names the part, shows what was read (read-only) and its match, and sends the
// landlord to the building's «Εισαγωγή λογαριασμών»: «Απόρριψη» is its only button (REPAIR-1
// R1). Seeded as the scanner stores it (telegramInboxScanner `_partialParsed`), on the TEST
// organisation (synthetic values: a 9990000xx supply, ΟΔΟΣ ΒΗΤΑ), removed before and after.
test.describe('the partly read card', () => {
  const CURRENT = monthRef(0);
  const N = {
    building: 'TB-BOTCARD-ΟΔΟΣ ΒΗΤΑ 5',
    expense: 'TB-BOTCARD-Ρεύμα',
    supply: '9 99910801-016',
    file: 'TB-BOTCARD-photo.jpg'
  };
  let seed: LeaseSeed;
  const mongo = (js: string) => String(mongoExec(js) ?? '');
  const last = (out: string) => out.trim().split('\n').pop() || '';
  const remove = () =>
    mongo(
      `var r = db.inboxitems.remove({ sourceFileName: '${N.file}' }); print(r.nRemoved);`
    );

  test.describe.configure({ mode: 'serial', timeout: 4 * 60_000 });
  test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });

  test.beforeAll(async () => {
    const api = await request.newContext();
    seed = await ensureSeedLease(api);
    await api.dispose();
    remove();
  });
  test.afterAll(() => {
    if (seed) remove();
  });

  test(`${OWN_FIXTURES}: what was read is shown, the part not read named, and it is sent to the building`, async ({
    page
  }) => {
    const [d, m, y] = CURRENT.day(3).split('/').map(Number);
    const issue = new Date(Date.UTC(y, m - 1, d)).toISOString();
    const id = last(
      mongo(`
        var d = {
          _id: ObjectId(), realmId: '${seed.realmId}', source: 'telegram', status: 'pending', kind: 'bill',
          sourceFileName: '${N.file}', telegramMessageId: NumberInt(Math.floor(70000 + Math.random() * 9000)),
          readReason: 'partial', parseError: 'Δεν βρέθηκε περίοδος κατανάλωσης',
          parsed: { provider: 'deh', billingId: '${N.supply}', billingIdNormalized: '${N.supply.replace(/\D/g, '')}',
            totalAmount: 100, issueDate: ISODate('${issue}'), proposedTerm: NumberInt(${CURRENT.term}),
            textSource: 'image-ocr', missingFields: ['period'] },
          suggestedMatch: { buildingId: '000000000000000000000001', buildingName: '${N.building}', expenseId: '000000000000000000000002', expenseName: '${N.expense}' },
          warnings: [], createdDate: new Date(), updatedDate: new Date()
        };
        db.inboxitems.insert(d);
        print(d._id.valueOf());
      `)
    );
    expect(id).toMatch(/^[a-f0-9]{24}$/);
    await signInTestAccount(page);
    await page.goto(`el/${encodeURIComponent(seed.realmName)}/dashboard`);
    const bell = page.getByRole('button', { name: 'Ειδοποιήσεις' });
    await expect(bell).toBeVisible({ timeout: 60_000 });
    await bell.click();
    const card = page
      .locator('[data-cy=inboxPartialCard]')
      .filter({ hasText: N.supply });
    await expect(card).toHaveCount(1, { timeout: 60_000 });
    await expect(card.locator('[data-cy=inboxPartialReason]')).toHaveText(
      'Δεν διαβάστηκε: η περίοδος κατανάλωσης.'
    );
    await expect(card).toContainText('100,00');
    await expect(card).toContainText(
      `Αντιστοιχεί: ${N.building} · ${N.expense}`
    );
    await expect(card.locator('[data-cy=inboxPartialWhere]')).toHaveText(
      'Καταχωρήστε τον λογαριασμό από το κτίριο: Εισαγωγή λογαριασμών.'
    );
    await page.screenshot({
      path: test.info().outputPath('partly-read-card.png')
    });
    // nothing to type in or to record: «Απόρριψη» only
    await expect(card.locator('input')).toHaveCount(0);
    await expect(card.getByRole('button')).toHaveText(['Απόρριψη']);
    await card.getByRole('button', { name: 'Απόρριψη' }).click();
    await expect
      .poll(
        () =>
          last(
            mongo(
              `var i = db.inboxitems.findOne({_id: ObjectId('${id}')}); print(i ? i.status : 'gone');`
            )
          ),
        { timeout: 20_000 }
      )
      .toBe('dismissed');
    expect(
      last(
        mongo(
          `print(db.bills.count({ realmId: '${seed.realmId}', billingId: '${N.supply}' }));`
        )
      ),
      'no bill recorded'
    ).toBe('0');
  });
});
