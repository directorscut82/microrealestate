/**
 * THE «ΜΗ ΑΝΑΓΝΩΣΙΜΟ» CARD SAYS THE TRUE REASON (order CARD, the owner's W3 of 26/12/2026), in
 * the Greek bell.
 *
 * A bill the bot cannot read ends as a card in the bell. Its title was «Μη αναγνώσιμο» for every
 * case, a restart included, and its sentence told a PDF to be sent as a PDF. Now, by the code
 * the scanner stores (`readReason`): an unsupported provider has its own title and is named
 * (C1), a reading cut by a restart has its own title (C2), a PDF of another provider (C3) and
 * a photo with no text (C4) have their own sentences; a row stored before the code, or with a
 * code the screen does not know, renders as before; the partly read card shows «—» for a part
 * not read (C5).
 *
 * The rows are seeded with DIRECT MONGO INSERTS (the repository's rule: a state the ingest
 * produces only from a real file), on the TEST organisation, each named TB-122-… so the cleanup
 * before and after the run can only remove these. The words are the owner's, letter for letter.
 */
import { Locator, Page, expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import { signIn } from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const MARK = 'TB-122';
const W = {
  c1Title: 'Μη υποστηριζόμενος πάροχος',
  c1Card:
    'Ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.',
  c2Title: 'Η ανάγνωση διακόπηκε',
  c3Card:
    'Δεν είναι λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA, τους οποίους διαβάζει η εφαρμογή. Αν είναι λογαριασμός άλλου παρόχου, καταχωρήστε τον χειροκίνητα στη δαπάνη.',
  c4Card:
    'Δεν διαβάστηκε κανένα κείμενο στη φωτογραφία. Στείλτε τον λογαριασμό ως αρχείο PDF ή μια καθαρότερη φωτογραφία.'
};
const TODAY = {
  title: 'Μη αναγνώσιμο',
  notSupported:
    'Ο πάροχος δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.',
  notRecognised:
    'Δεν αναγνωρίστηκε ως λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA. Αν είναι λογαριασμός, στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία.',
  interrupted:
    'Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας). Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.',
  failed:
    'Η ανάλυση απέτυχε απρόσμενα. Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.'
};

// file name → the stored row (a JS object literal for the mongo shell) → what the card says
const ROWS: { file: string; row: string; title: string; sentence: string }[] = [
  {
    file: `${MARK}-epa.pdf`,
    row: `{ readReason: 'notSupported', parseError: 'Ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα', parsed: { provider: 'epa' } }`,
    title: W.c1Title,
    sentence: W.c1Card
  },
  {
    file: `${MARK}-unnamed.pdf`,
    row: `{ readReason: 'notSupported', parseError: 'Μη υποστηριζόμενος πάροχος', parsed: {} }`,
    title: W.c1Title,
    sentence: TODAY.notSupported
  },
  {
    file: `${MARK}-restart.jpg`,
    row: `{ readReason: 'interrupted', parseError: '${TODAY.interrupted}', parsed: {} }`,
    title: W.c2Title,
    sentence: TODAY.interrupted
  },
  {
    file: `${MARK}-deya.pdf`,
    row: `{ readReason: 'otherProvider', parseError: 'Δεν αναγνωρίστηκε ο πάροχος', parsed: {} }`,
    title: TODAY.title,
    sentence: W.c3Card
  },
  {
    file: `${MARK}-blank.jpg`,
    row: `{ readReason: 'noText', parseError: 'Δεν αναγνωρίστηκε ο πάροχος', parsed: {} }`,
    title: TODAY.title,
    sentence: W.c4Card
  },
  {
    file: `${MARK}-note.txt`,
    row: `{ readReason: 'notRecognised', parseError: '${TODAY.failed}', parsed: {} }`,
    title: TODAY.title,
    sentence: TODAY.notRecognised
  },
  // old rows: as before
  {
    file: `${MARK}-old-restart.jpg`,
    row: `{ parseError: '${TODAY.interrupted}', parsed: {} }`,
    title: TODAY.title,
    sentence: TODAY.interrupted
  },
  {
    file: `${MARK}-old-failed.txt`,
    row: `{ parseError: '${TODAY.failed}', parsed: {} }`,
    title: TODAY.title,
    sentence: TODAY.failed
  },
  {
    file: `${MARK}-future.pdf`,
    row: `{ readReason: 'aCodeOfTomorrow', parseError: '${TODAY.failed}', parsed: {} }`,
    title: TODAY.title,
    sentence: TODAY.failed
  }
];
const PARTIAL = `${MARK}-partial.jpg`;

test.describe.configure({ mode: 'serial', timeout: 5 * 60_000 });
test.use({ viewport: { width: 1280, height: 900 } });

let seed: LeaseSeed;

const clean = () =>
  mongoExec(
    `db.inboxitems.deleteMany({ realmId: '${seed.realmId}', sourceFileName: /^${MARK}-/ })`
  );

function seedRow(file: string, row: string, n: number): void {
  mongoExec(`
    var d = { realmId: '${seed.realmId}', source: 'telegram', status: 'pending', kind: 'bill',
      sourceFileName: '${file}', telegramMessageId: NumberInt(${1220000 + n}),
      createdDate: new Date(Date.now() - ${n} * 1000), updatedDate: new Date() };
    var o = ${row};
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
  ROWS.forEach((r, i) => seedRow(r.file, r.row, i + 1));
  seedRow(
    PARTIAL,
    `{ readReason: 'partial', parseError: 'Δεν βρέθηκε αριθμός παροχής', parsed: { provider: 'deh', totalAmount: 50, missingFields: ['billingId', 'period'], textSource: 'image-ocr' } }`,
    ROWS.length + 1
  );
});
test.afterAll(() => {
  if (seed) clean();
});

test('every refused bill: its title and its sentence, in the Greek bell, Απόρριψη only', async ({
  page
}) => {
  const errors: string[] = [];
  // The deployed pages throw React's hydration errors (#418, #423, #425) on a first
  // load, whatever the page shows: spec 67 does not count them either (its lines
  // 34-49). A local production build does not throw them, so this was green on the
  // laptop and red on the NAS. Any OTHER page error still fails the test.
  page.on('pageerror', (e) => {
    if (/Minified React error #(418|423|425)/.test(e.message)) return;
    errors.push(e.message);
  });
  await signIn(page);
  const pop = await openBell(page);
  for (const r of ROWS) {
    const card = cardOf(pop, r.file);
    await expect(card, r.file).toHaveCount(1);
    // the card's first line: its title, before the «Telegram» badge
    await expect(card.locator('span').first(), r.file).toHaveText(r.title);
    await expect(card.locator('[data-cy=inboxRefusal]'), r.file).toHaveText(
      r.sentence
    );
    await expect(card.locator('button'), r.file).toHaveText(['Απόρριψη']);
  }
  expect(errors).toEqual([]);
});

test('the partly read card: «—» for the supply number and ONE «—» for the period', async ({
  page
}) => {
  await signIn(page);
  const pop = await openBell(page);
  // (the partly read card prints no file name: it is found by its reason)
  const card = pop
    .locator('[data-cy=inboxPartialCard]')
    .filter({
      hasText: 'Δεν διαβάστηκαν: ο αριθμός παροχής και η περίοδος κατανάλωσης.'
    })
    .filter({ hasText: '50,00' });
  await expect(card).toHaveCount(1);
  await expect(card.locator('dd')).toHaveText(['50,00 €', '—', '—']);
});
