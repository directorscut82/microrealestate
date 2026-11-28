/**
 * A UNIT IS NOT TAKEN AWAY FROM AN APARTMENT THAT A TENANT RENTS.
 *
 * In «Επεξεργασία Μονάδας» the landlord can set «Συνδεδεμένο ακίνητο» to «(μη
 * συνδεδεμένο)». Until 2026-11-28 that was saved for a rented apartment too, with no
 * warning. The rent engine bills the building's charges through the unit, so the
 * tenant's building lines stopped, his share was charged to nobody (the other units kept
 * their own shares) and nothing on any screen said so.
 *
 * THE RULE NOW (owner, 2026-11-28): the save is refused while a tenant rents the
 * apartment, now or from a later month, and the window says why:
 * «Το ακίνητο είναι μισθωμένο. Η αποσύνδεση θα σταματούσε τις χρεώσεις του ενοικιαστή
 * για το κτίριο.» (buildingmanager.ts `updateUnit`, `_rentedFromTermOn`; the window shows
 * a reason the server gives in Greek: utils/serverReason.js).
 *
 *   1. the window: the change is refused (422), the reason is on the screen in Greek,
 *      and the unit is still linked;
 *   2. the control: once nobody rents the apartment, the same change is accepted.
 *
 * Self-cleaning: the tenant, the building and the apartment are removed before and after
 * the run. Every identifier is from the reserved synthetic bands.
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  removeLedgerFixtures,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const NAMES = {
  tenant: 'E2E-UNLINK-Tenant',
  property: 'E2E-UNLINK-Apt',
  building: 'E2E-UNLINK-Building'
};
const FIXTURES = {
  tenants: [NAMES.tenant],
  buildings: [NAMES.building],
  properties: [NAMES.property]
};
const REFUSAL =
  'Το ακίνητο είναι μισθωμένο. Η αποσύνδεση θα σταματούσε τις χρεώσεις του ενοικιαστή για το κτίριο.';

let seed: LeaseSeed;
let tenant: LedgerTenant;
let building: BillBuilding;

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId,
  'Content-Type': 'application/json'
});

/** The one unit of the building, as the API holds it. */
async function storedUnit(api: APIRequestContext) {
  const answer = await api.get(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}`,
    { headers: auth() }
  );
  expect(answer.status(), 'the building').toBe(200);
  const units = (await answer.json()).units as Array<{
    _id: string;
    propertyId?: string;
  }>;
  expect(units.length, 'units of the building').toBe(1);
  return units[0];
}

test.describe.configure({ mode: 'serial' });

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
  tenant = await createLedgerTenant(api, seed, {
    tenantName: NAMES.tenant,
    propertyName: NAMES.property,
    afmFirst8: '99900007',
    rent: 100,
    monthsBack: 1
  });
  building = await createBillBuilding(api, seed, {
    name: NAMES.building,
    atakPrefix: '990080',
    propertyIds: [tenant.propertyId],
    expenseName: 'E2E-UNLINK ΚΟΙΝΟΧΡΗΣΤΑ',
    billingId: '999000080',
    startTerm: monthRef(-1).term
  });
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

test('the window refuses to unlink a rented apartment, and says why', async ({
  page
}) => {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${building.buildingId}`
  );
  await page.locator('[data-cy=unitsTab]').click();
  const row = page.locator('[data-cy=buildingUnitRow]');
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'Επεξεργασία' }).click();

  await page.locator('#propertyId').click();
  await page.getByRole('option', { name: '(μη συνδεδεμένο)' }).click();
  const answered = page.waitForResponse(
    (r) =>
      r.url().includes(`/buildings/${building.buildingId}/units/`) &&
      r.request().method() === 'PATCH',
    { timeout: 60_000 }
  );
  await page.getByRole('button', { name: 'Ενημέρωση', exact: true }).click();
  expect((await answered).status(), 'the save of the unit').toBe(422);
  await expect(page.getByText(REFUSAL)).toBeVisible();

  const api = await request.newContext();
  expect(
    (await storedUnit(api)).propertyId,
    'the unit is still linked to the rented apartment'
  ).toBe(tenant.propertyId);
  await api.dispose();
});

test('once nobody rents the apartment, the same change is accepted', async () => {
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, { tenants: [NAMES.tenant] });
  const unit = await storedUnit(api);
  const answer = await api.patch(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/units/${unit._id}`,
    { headers: auth(), data: { ...unit, propertyId: '' } }
  );
  expect(answer.status(), await answer.text().catch(() => '')).toBe(200);
  expect((await storedUnit(api)).propertyId || '', 'the unit is unlinked').toBe(
    ''
  );
  await api.dispose();
});
