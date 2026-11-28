/**
 * A REPAIR THAT CHARGES TENANTS IS NOT PUT ON A MONTH THAT HAS ENDED.
 *
 * «Προσθήκη Επισκευής» lets the landlord pick the month the repair is charged, twelve
 * months back included. A month that is over is closed for every tenant: nothing is
 * added to its rent. Until 2026-11-28 a tenants' repair placed there was saved, the
 * window said «Η επισκευή προστέθηκε», and the tenants' shares reached no rent in any
 * month (when a tenant had paid that month, the server refused in English and the window
 * read «Κάτι πήγε στραβά»).
 *
 * THE RULE NOW (owner, 2026-11-22): the form refuses and says why, under «Μήνας
 * Χρέωσης», before anything is sent: «Ο <μήνας> έχει κλείσει για τους ενοικιαστές.
 * Διαλέξτε τον τρέχοντα ή έναν επόμενο μήνα.» (utils/repairMonth.js). This month is
 * accepted. An owners' repair may still be backdated (not driven here: jest holds it).
 *
 * Self-cleaning: the tenant, the building (its repairs go with it) and the apartment are
 * removed before and after the run. Every identifier is from the reserved synthetic bands.
 */
import { expect, Page, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createLedgerTenant,
  monthRef,
  removeLedgerFixtures,
  signIn
} from './lib/ledger';

const NAMES = {
  tenant: 'E2E-PASTREPAIR-Tenant',
  property: 'E2E-PASTREPAIR-Apt',
  building: 'E2E-PASTREPAIR-Building'
};
const FIXTURES = {
  tenants: [NAMES.tenant],
  buildings: [NAMES.building],
  properties: [NAMES.property]
};
const MONTHS = [
  'Ιανουάριος',
  'Φεβρουάριος',
  'Μάρτιος',
  'Απρίλιος',
  'Μάιος',
  'Ιούνιος',
  'Ιούλιος',
  'Αύγουστος',
  'Σεπτέμβριος',
  'Οκτώβριος',
  'Νοέμβριος',
  'Δεκέμβριος'
];
const LAST = monthRef(-1);
const THIS = monthRef(0);
const pad2 = (n: number) => String(n).padStart(2, '0');
/** A month as the «Μήνας Χρέωσης» list prints it: `10/2026`. */
const optionOf = (m: { month: number; year: number }) =>
  `${pad2(m.month)}/${m.year}`;
const REFUSAL = `Ο ${MONTHS[LAST.month - 1]} ${LAST.year} έχει κλείσει για τους ενοικιαστές. Διαλέξτε τον τρέχοντα ή έναν επόμενο μήνα.`;

let seed: LeaseSeed;
let building: BillBuilding;

/** The select under a label of the repair window. */
const selectUnder = (page: Page, label: string) =>
  page
    .locator('div.space-y-2')
    .filter({ has: page.getByText(label, { exact: true }) })
    .getByRole('combobox')
    .last();

test.beforeAll(async () => {
  test.setTimeout(3 * 60_000);
  if (!process.env.TEST_EMAIL || !process.env.TEST_PASSWORD) {
    throw new Error(
      'Missing TEST_EMAIL/TEST_PASSWORD. Expected .secrets/cypress-test-account.'
    );
  }
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  const tenant = await createLedgerTenant(api, seed, {
    tenantName: NAMES.tenant,
    propertyName: NAMES.property,
    afmFirst8: '99900008',
    rent: 100,
    monthsBack: 2
  });
  building = await createBillBuilding(api, seed, {
    name: NAMES.building,
    atakPrefix: '990081',
    propertyIds: [tenant.propertyId],
    expenseName: 'E2E-PASTREPAIR ΚΟΙΝΟΧΡΗΣΤΑ',
    billingId: '999000081',
    startTerm: monthRef(-2).term
  });
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

test('a tenants’ repair on last month is refused under the field; this month is accepted', async ({
  page
}) => {
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' && r.url().includes('/repairs')) {
      sent.push(`${r.method()} ${new URL(r.url()).pathname}`);
    }
  });

  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${building.buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=addRepair]').click();

  await page.locator('#title').fill('E2E-PASTREPAIR υδραυλικά');
  await page.locator('#actualCost').fill('300');
  await selectUnder(page, 'Χρέωση σε').click();
  await page.getByRole('option', { name: 'Ενοικιαστές', exact: true }).click();
  await selectUnder(page, 'Μήνας Χρέωσης').click();
  await page.getByRole('option', { name: optionOf(LAST), exact: true }).click();

  await page.locator('[data-cy=submitRepair]').click();
  await expect(page.locator('[data-cy=repairChargeTermError]')).toHaveText(
    REFUSAL
  );
  expect(sent, 'nothing is sent for a month that has ended').toEqual([]);

  // the same repair on this month goes through
  await selectUnder(page, 'Μήνας Χρέωσης').click();
  await page.getByRole('option', { name: optionOf(THIS), exact: true }).click();
  await expect(page.locator('[data-cy=repairChargeTermError]')).toHaveCount(0);
  const answered = page.waitForResponse(
    (r) =>
      r.url().includes(`/buildings/${building.buildingId}/repairs`) &&
      r.request().method() === 'POST',
    { timeout: 60_000 }
  );
  await page.locator('[data-cy=submitRepair]').click();
  expect([200, 201], 'the repair on this month').toContain(
    (await answered).status()
  );
  await expect(page.getByText('Η επισκευή προστέθηκε')).toBeVisible();
});
