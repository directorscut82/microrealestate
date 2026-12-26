/**
 * «ΚΥΜΑΙΝΟΜΕΝΟ ΠΟΣΟ»: THE SHAPES THAT SAY TWO THINGS ARE REFUSED (order VARIABLE-1, 25/12/2026).
 *   B10  the switch on with a «Ποσό» of 100 (the panel showed a box, the rent was charged the
 *        100): the api now refuses it in Greek, and nothing is stored
 *   B9   an expense made from a bill's card is stored κυμαινόμενο (it was stored with the switch
 *        off at 0 €: next month no box, and only another bill could charge it)
 *
 * Set-up: one building, flats of 400 / 350 / 250‰, the third empty (its owner pays). Every
 * fixture is named TB-113-…, synthetic (9990000xx tax numbers, ΟΔΟΣ ΑΛΦΑ / ΒΗΤΑ), removed
 * before and after the run.
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureSeedLease, LeaseSeed, makeValidGreekAFM } from './lib/api';
import {
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  removeLedgerFixtures,
  renderDehBill,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const CURRENT = monthRef(0);
const LAST = monthRef(-1);
const NEXT = monthRef(1);
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-113-'));

const NAME = {
  building: 'TB-113-ΟΔΟΣ ΓΑΜΑ 6',
  tenantA: 'TB-113-Ενοικιαστής-Α',
  tenantB: 'TB-113-Ενοικιαστής-Β',
  owner: 'TB-113-Ιδιοκτήτης',
  flats: ['TB-113-Δ1', 'TB-113-Δ2', 'TB-113-Δ3'],
  refused: 'TB-113-Ασανσέρ',
  card: 'TB-113-ΔΕΗ'
};
const OWNER_TAX_ID = makeValidGreekAFM('99900033');
const CARD_SUPPLY = '9 99911301-016';
const V2A =
  'Μια δαπάνη με κυμαινόμενο ποσό δεν έχει σταθερό «Ποσό». Αφήστε το «Ποσό» 0 ή απενεργοποιήστε το «Κυμαινόμενο ποσό».';

// Each case stands alone: a red one must not skip the others.
test.describe.configure({ timeout: 8 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

let seed: LeaseSeed;
let tenants: { a: LedgerTenant; b: LedgerTenant };
let vacantId = '';
let buildingId = '';
let billPdf = '';

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});

async function removeFixtures(api: APIRequestContext) {
  await removeLedgerFixtures(api, seed, {
    tenants: [NAME.tenantA, NAME.tenantB],
    buildings: [NAME.building],
    properties: NAME.flats
  });
}

test.beforeAll(async () => {
  test.setTimeout(6 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: server and browser disagree.'
  );
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeFixtures(api);
  const tenant = (tenantName: string, propertyName: string, afm: string) =>
    createLedgerTenant(api, seed, {
      tenantName,
      propertyName,
      afmFirst8: afm,
      rent: 300,
      monthsBack: 1
    });
  tenants = {
    a: await tenant(NAME.tenantA, NAME.flats[0], '99900034'),
    b: await tenant(NAME.tenantB, NAME.flats[1], '99900035')
  };
  const vacant = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: auth(),
    data: {
      name: NAME.flats[2],
      type: 'apartment',
      price: 300,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201]).toContain(vacant.status());
  vacantId = (await vacant.json())._id;
  const b = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: auth(),
    data: {
      name: NAME.building,
      atakPrefix: '999113',
      address: { street1: 'ΟΔΟΣ ΒΗΤΑ 6', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201], await b.text()).toContain(b.status());
  buildingId = (await b.json())._id;
  const flats: Array<[string, number]> = [
    [tenants.a.propertyId, 400],
    [tenants.b.propertyId, 350],
    [vacantId, 250]
  ];
  for (const [i, [propertyId, th]] of flats.entries()) {
    const u = await api.post(
      `${GATEWAY}/api/v2/buildings/${buildingId}/units`,
      {
        headers: auth(),
        data: {
          atakNumber: `99911300${i + 1}`,
          isManaged: true,
          occupancyType: 'rented',
          propertyId,
          generalThousandths: th,
          heatingThousandths: th,
          elevatorThousandths: th,
          surface: 50,
          floor: i + 1,
          owners: [
            {
              type: 'external',
              name: NAME.owner,
              percentage: 100,
              taxId: OWNER_TAX_ID
            }
          ]
        }
      }
    );
    expect([200, 201], await u.text()).toContain(u.status());
  }
  await api.dispose();
  billPdf = renderDehBill(WORK, 'tb-113-deh', {
    supply: CARD_SUPPLY,
    rf: 'RF33999000000000000000113',
    total: '60,00',
    periodFrom: LAST.day(2),
    periodTo: LAST.day(28),
    issue: CURRENT.day(1),
    due: NEXT.day(16)
  });
});

test.afterAll(async () => {
  if (seed) {
    const api = await request.newContext();
    await removeFixtures(api);
    await api.dispose();
  }
  fs.rmSync(WORK, { recursive: true, force: true });
});

// ─────────────────────────────────────────────────────────────── B10 (V2a)
test('the switch on with a «Ποσό» of 100 is refused, in Greek, and nothing is stored', async () => {
  const api = await request.newContext();
  const r = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/expenses`,
    {
      headers: auth(),
      data: {
        name: NAME.refused,
        type: 'elevator',
        amount: 100,
        isVariable: true,
        allocationMethod: 'equal',
        isRecurring: true,
        startTerm: CURRENT.term,
        chargeOwnerWhenVacant: true
      }
    }
  );
  expect(r.status(), 'refused').toBe(422);
  expect(await r.json()).toMatchObject({ el: true, message: V2A });
  const g = await (
    await api.get(`${GATEWAY}/api/v2/buildings/${buildingId}`, {
      headers: auth()
    })
  ).json();
  expect(
    g.expenses.filter((x: { name: string }) => x.name === NAME.refused),
    'nothing stored'
  ).toHaveLength(0);
  await api.dispose();
});

// ─────────────────────────────────────────────────────────────── B9 (V3)
test('an expense made from a bill’s card is stored κυμαινόμενο, at 0 €', async ({
  page
}) => {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=importBill]').click();
  const dialog = page.locator('[role=dialog]').first();
  await dialog.locator('input[type=file]').setInputFiles([billPdf]);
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
  const combos = card.locator('[role=combobox]');
  if ((await combos.first().innerText()).includes('Επιλέξτε κτίριο')) {
    await combos.first().click();
    await page
      .locator('[role=listbox]')
      .last()
      .locator('[role=option]')
      .filter({ hasText: NAME.building })
      .click();
  }
  // The expense select is drawn only once a building is chosen: until then `.last()` is the
  // building select, whose list holds no «Δημιουργία νέας δαπάνης» (the NAS run of 26/12).
  const expenseSelect = card.locator('[role=combobox]').last();
  await expect(expenseSelect).not.toContainText(NAME.building);
  await expenseSelect.click();
  await page
    .locator('[role=listbox]')
    .last()
    .locator('[role=option]')
    .filter({ hasText: 'Δημιουργία νέας δαπάνης' })
    .click();
  const form = page
    .getByRole('dialog')
    .filter({ hasText: 'Προσθήκη Δαπάνης' })
    .last();
  await expect(form).toBeVisible();
  await expect(
    form.locator('#isVariable'),
    '«Κυμαινόμενο ποσό» comes up on'
  ).toHaveAttribute('aria-checked', 'true');
  await expect(form.locator('#amount')).toHaveValue('0');
  await form.locator('#name').fill(NAME.card);
  await page.screenshot({ path: path.join(WORK, '113-card-form.png') });
  const saved = page.waitForResponse(
    (r) =>
      /\/api\/v2\/buildings\/[^/]+\/expenses$/.test(r.url()) &&
      r.request().method() === 'POST',
    { timeout: 30_000 }
  );
  await form.getByRole('button', { name: 'Προσθήκη', exact: true }).click();
  expect((await saved).status(), 'the expense is saved').toBe(200);
  const api = await request.newContext();
  const g = await (
    await api.get(`${GATEWAY}/api/v2/buildings/${buildingId}`, {
      headers: auth()
    })
  ).json();
  const made = g.expenses.filter((x: { name: string }) => x.name === NAME.card);
  expect(made, 'one expense made from the card').toHaveLength(1);
  expect(made[0]).toMatchObject({
    isVariable: true,
    amount: 0,
    isRecurring: true
  });
  await api.dispose();
});
