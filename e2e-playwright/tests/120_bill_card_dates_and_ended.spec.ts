/**
 * A BILL FOR A MONTH OUTSIDE ITS EXPENSE'S DATES, AND AN EXPENSE THAT HAS ENDED (order
 * OUTOFRANGE-B1, the owner's O1 and O3 of 26/12/2026), on the import window's card.
 *
 * O1: the card warned only before an expense's start, and ended the sentence with «, γι'
 * αυτό δεν θα χρεωθεί σε κανέναν», which is false (a recorded bill IS charged to the
 * tenants of its month). Now it says the true half before the start, after the end, and
 * for a one-off of another month, in the approved words.
 * O3: an expense whose end month has passed was missing from «Έξοδο»; now it is offered
 * there, with its months, and can be chosen by hand (it is still matched to no bill by
 * itself: that comes back as an order of its own).
 *
 * Set-up: one building, three expenses (from next month; ended last month; a one-off of
 * last month), four invented ΔΕΗ bills issued this month (three carry those supply numbers,
 * one an unknown one). Nothing is recorded. Fixtures TB-120-…, synthetic, the documents
 * generated into a temporary folder; all of it removed before and after the run.
 */
import { Locator, Page, expect, request, test } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  monthRef,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const CURRENT = monthRef(0);
const PREV = monthRef(-1);
const NEXT = monthRef(1);
const TODAY = new Date().getDate();

// «τον …» takes the accusative, as the card writes it
const ACC = [
  'Ιανουάριο',
  'Φεβρουάριο',
  'Μάρτιο',
  'Απρίλιο',
  'Μάιο',
  'Ιούνιο',
  'Ιούλιο',
  'Αύγουστο',
  'Σεπτέμβριο',
  'Οκτώβριο',
  'Νοέμβριο',
  'Δεκέμβριο'
];
const acc = (m: { year: number; month: number }) =>
  `${ACC[m.month - 1]} ${m.year}`;

const NAME = {
  building: 'TB-120-ΟΔΟΣ ΑΛΦΑ 20',
  flat: 'TB-120-Δ1',
  before: 'TB-120-Ρεύμα από τον επόμενο',
  ended: 'TB-120-Ρεύμα που έληξε',
  oneOff: 'TB-120-Ρεύμα μόνο τον προηγούμενο'
};
const SUPPLY = {
  before: '999912001',
  ended: '999912002',
  oneOff: '999912003',
  none: '999912009'
};
const SENTENCE = {
  before: `Η δαπάνη «${NAME.before}» ξεκινά τον ${acc(NEXT)}, ενώ ο λογαριασμός αφορά τον ${acc(CURRENT)}.`,
  ended: `Η δαπάνη «${NAME.ended}» έληξε τον ${acc(PREV)}, ενώ ο λογαριασμός αφορά τον ${acc(CURRENT)}.`,
  oneOff: `Η δαπάνη «${NAME.oneOff}» αφορά τον ${acc(PREV)}, ενώ ο λογαριασμός αφορά τον ${acc(CURRENT)}.`
};

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-120-'));

test.describe.configure({ mode: 'serial', timeout: 6 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

let seed: LeaseSeed;
let buildingId = '';

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});
const rf = (ref: string) => {
  const s = (ref + 'RF00').replace(/[A-Z]/g, (c) =>
    String(c.charCodeAt(0) - 55)
  );
  let m = 0;
  for (const ch of s) m = (m * 10 + Number(ch)) % 97;
  return 'RF' + String(98 - m).padStart(2, '0') + ref;
};
const pdfOf = (key: keyof typeof SUPPLY) =>
  path.join(WORK, `tb-120-${key}.pdf`);

/** «Εισαγωγή λογαριασμών» → the bill → «Συνέχεια»: its card. */
async function cardOf(page: Page, key: keyof typeof SUPPLY): Promise<Locator> {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=importBill]').click();
  const dialog = page.locator('[role=dialog]');
  await dialog.locator('input[type=file]').setInputFiles([pdfOf(key)]);
  const parsed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/parse') &&
      r.request().method() === 'POST',
    { timeout: 150_000 }
  );
  await page.locator('[data-cy=parseBills]').click();
  expect((await parsed).status(), 'the bill is read').toBe(200);
  const card = dialog.locator('[data-cy=billImportCard]');
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  return card;
}
/** Every sentence of the card about an expense's dates. */
const datesSentences = async (card: Locator) =>
  (await card.locator('span').allInnerTexts())
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.startsWith('Η δαπάνη «'));

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: server and browser disagree.'
  );
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, {
    buildings: [NAME.building],
    properties: [NAME.flat]
  });
  const b = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: auth(),
    data: {
      name: NAME.building,
      atakPrefix: '999120',
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 20', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201], await b.text()).toContain(b.status());
  buildingId = (await b.json())._id;
  // one flat of 1000‰: a split by ‰ needs one
  const flat = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: auth(),
    data: {
      name: NAME.flat,
      type: 'apartment',
      price: 300,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 20', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201], await flat.text()).toContain(flat.status());
  const unit = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/units`,
    {
      headers: auth(),
      data: {
        atakNumber: '999120001',
        isManaged: true,
        occupancyType: 'vacant',
        propertyId: (await flat.json())._id,
        generalThousandths: 1000,
        heatingThousandths: 1000,
        elevatorThousandths: 1000,
        surface: 50,
        floor: 1
      }
    }
  );
  expect([200, 201], await unit.text()).toContain(unit.status());
  const expense = async (data: Record<string, unknown>) => {
    const e = await api.post(
      `${GATEWAY}/api/v2/buildings/${buildingId}/expenses`,
      {
        headers: auth(),
        data: {
          type: 'electricity_common',
          amount: 0,
          isVariable: true,
          allocationMethod: 'general_thousandths',
          isRecurring: true,
          ...data
        }
      }
    );
    expect([200, 201], await e.text()).toContain(e.status());
  };
  await expense({
    name: NAME.before,
    startTerm: NEXT.term,
    billingId: SUPPLY.before
  });
  await expense({
    name: NAME.ended,
    startTerm: monthRef(-6).term,
    endTerm: PREV.term,
    billingId: SUPPLY.ended
  });
  // the api refuses a one-off that is κυμαινόμενο
  await expense({
    name: NAME.oneOff,
    isRecurring: false,
    isVariable: false,
    amount: 70,
    startTerm: PREV.term,
    billingId: SUPPLY.oneOff
  });
  await api.dispose();

  const issue = CURRENT.day(Math.min(TODAY, 4));
  execFileSync(
    process.execPath,
    [
      path.resolve(__dirname, '../tools/make-bill-fixtures.mjs'),
      WORK,
      '--custom',
      JSON.stringify(
        (Object.keys(SUPPLY) as Array<keyof typeof SUPPLY>).map((key) => ({
          name: `tb-120-${key}`,
          kind: 'deh',
          params: {
            supply: `9 ${SUPPLY[key].slice(1)}-016`,
            rf: rf(`${SUPPLY[key].slice(1)}314159`),
            total: '50,00',
            periodFrom: PREV.day(4),
            periodTo: CURRENT.day(3),
            issue,
            due: NEXT.day(20),
            kwh: '200',
            nextRead: NEXT.day(25)
          }
        }))
      )
    ],
    { cwd: path.resolve(__dirname, '..'), stdio: 'pipe', timeout: 120_000 }
  );
});

test.afterAll(async () => {
  if (seed) {
    const api = await request.newContext();
    await removeLedgerFixtures(api, seed, {
      buildings: [NAME.building],
      properties: [NAME.flat]
    });
    await api.dispose();
  }
  fs.rmSync(WORK, { recursive: true, force: true });
});

test('before the start: the true half only, no «κανέναν»', async ({ page }) => {
  await signIn(page);
  const card = await cardOf(page, 'before');
  await expect(card).toContainText(NAME.before);
  expect(await datesSentences(card)).toEqual([SENTENCE.before]);
  await expect(card).not.toContainText('κανέναν');
});

test('a one-off of last month: the new sentence', async ({ page }) => {
  await signIn(page);
  const card = await cardOf(page, 'oneOff');
  await expect(card).toContainText(NAME.oneOff);
  expect(await datesSentences(card)).toEqual([SENTENCE.oneOff]);
});

test('an unknown supply number: «Έξοδο» offers the ended expense too, then «Δημιουργία νέας δαπάνης»', async ({
  page
}) => {
  await signIn(page);
  const card = await cardOf(page, 'none');
  const combos = card.locator('[role=combobox]');
  await combos.first().click();
  await page
    .locator('[role=listbox] [role=option]')
    .filter({ hasText: NAME.building })
    .first()
    .click();
  await expect(combos).toHaveCount(2);
  await combos.nth(1).click();
  const options = (
    await page
      .locator('[role=listbox]')
      .last()
      .locator('[role=option]')
      .allInnerTexts()
  ).map((s) => s.trim());
  // R6: an expense with an end month reads its first and last month after its name
  const mmyyyy = (m: { year: number; month: number }) =>
    `${String(m.month).padStart(2, '0')}/${m.year}`;
  expect(options).toEqual([
    NAME.before,
    `${NAME.ended} · ${mmyyyy(monthRef(-6))} – ${mmyyyy(PREV)}`,
    NAME.oneOff,
    'Δημιουργία νέας δαπάνης'
  ]);
  await page
    .locator('[role=listbox] [role=option]')
    .filter({ hasText: NAME.ended })
    .click();
  expect(await datesSentences(card)).toEqual([SENTENCE.ended]);
});
