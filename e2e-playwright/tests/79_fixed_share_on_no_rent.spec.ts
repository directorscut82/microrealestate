/**
 * A SHARE THAT NO RENT HOLDS, on the building's page of a month that was closed before
 * the expense existed.
 *
 * An expense with a FIXED amount is priced from the building for any month, so the
 * building's «Χρεώσεις» listed its share on a month that was over — although that
 * month's rent had been closed before the expense was added, and never held a line for
 * it (DEFERRED_DECISIONS D-10). The owner decided (2026-11-28) that such a share is NOT
 * billed; the page now reads each share of a closed month back from that month's rent
 * and says «⚠ δεν χρεώθηκε» where the rent holds none.
 *
 * ONE building, one rented apartment. The tenant's lease began two months ago, so last
 * month is over. A fixed monthly expense (50 €) is added today, starting two months back:
 *
 *   · last month's «Χρεώσεις» lists the share and says «⚠ δεν χρεώθηκε»; the month's
 *     tenant total (the API's answer) leaves it out;
 *   · this month's «Χρεώσεις» lists the same share and says nothing: this month is open,
 *     and its rent holds the share;
 *   · the tenant's rents hold it on THIS month only.
 *
 * Self-cleaning: tenant, building and apartment are removed before and after the run, and
 * the run fails if one is left.
 */
import { expect, request, test } from '@playwright/test';
import path from 'path';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createLedgerTenant,
  monthlyBreakdownOf,
  monthRef,
  openBuildingMonth,
  openRents,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  shareBillingLines,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const RENT = 400;
const SHARE = 50;
const SEARCH = 'E2E-NOTBILLED';

const LAST_MONTH = monthRef(-1);
const CURRENT = monthRef(0);

const F = {
  tenant: 'E2E-NOTBILLED-Tenant',
  apartment: 'E2E-NOTBILLED-Apt',
  building: 'E2E-NOTBILLED-Building',
  expense: 'E2E-NOTBILLED Ασφάλιση'
};
const FIXTURES = {
  tenants: [F.tenant],
  buildings: [F.building],
  properties: [F.apartment]
};
const SHOTS = path.resolve(__dirname, '../_not_billed');

test.describe.configure({ timeout: 5 * 60_000 });

let seed: LeaseSeed;
let building: BillBuilding;

/** The names of this spec's fixtures that the realm still has (archived tenants included). */
async function leftOver(): Promise<string[]> {
  const api = await request.newContext();
  const headers = {
    Authorization: `Bearer ${seed.token}`,
    organizationid: seed.realmId
  };
  const left: string[] = [];
  for (const [resource, names] of [
    ['tenants?includeArchived=true', FIXTURES.tenants],
    ['buildings', FIXTURES.buildings],
    ['properties', FIXTURES.properties]
  ] as const) {
    const r = await api.get(`${GATEWAY}/api/v2/${resource}`, { headers });
    expect(r.status(), `list ${resource}`).toBe(200);
    const body = await r.json();
    const rows = (Array.isArray(body) ? body : body.items || []) as Array<{
      name: string;
    }>;
    left.push(...rows.filter((x) => names.includes(x.name)).map((x) => x.name));
  }
  await api.dispose();
  return left;
}

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
  if (!process.env.TEST_EMAIL || !process.env.TEST_PASSWORD) {
    throw new Error(
      'Missing TEST_EMAIL/TEST_PASSWORD. Expected .secrets/cypress-test-account.'
    );
  }
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);

  const tenant = await createLedgerTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.apartment,
    afmFirst8: '99900079',
    rent: RENT,
    monthsBack: 2
  });
  // The expense comes AFTER the rents of the two earlier months were written: a closed
  // rent is never priced again, so only this month's rent takes the share.
  building = await createBillBuilding(api, seed, {
    name: F.building,
    atakPrefix: '999791',
    propertyIds: [tenant.propertyId],
    expenseName: F.expense,
    billingId: '',
    startTerm: monthRef(-2).term,
    expenseExtra: {
      type: 'insurance',
      amount: SHARE,
      isVariable: false,
      allocationMethod: 'equal',
      billingId: undefined
    }
  });
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
  expect(await leftOver(), 'fixtures left in the realm').toEqual([]);
});

/** What the building's own answer says about a month: the renter rows and the tenant total. */
async function breakdownOf(term: number) {
  const api = await request.newContext();
  const r = await api.get(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/expense-breakdown?term=${term}`,
    {
      headers: {
        Authorization: `Bearer ${seed.token}`,
        organizationid: seed.realmId
      }
    }
  );
  expect(r.status(), 'expense breakdown').toBe(200);
  const body = await r.json();
  await api.dispose();
  return {
    rows: (body.rows as Array<Record<string, unknown>>).filter(
      (row) => row.recipient === 'renter'
    ),
    tenantTotal: body.tenantTotal as number
  };
}

test('last month: the share is listed and says «⚠ δεν χρεώθηκε»; this month: the same share, no warning', async ({
  page
}) => {
  await signIn(page);

  // LAST MONTH — over, and closed before the expense existed
  await openBuildingMonth(
    page,
    seed.realmName,
    building.buildingId,
    LAST_MONTH
  );
  await expect(
    page.getByText(F.expense).first(),
    'last month lists the share of the expense'
  ).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => shareBillingLines(page), {
      message: 'what last month’s «Χρεώσεις» says about the share',
      timeout: 30_000
    })
    .toEqual([['oxide', '⚠ δεν χρεώθηκε']]);
  await page.screenshot({
    path: path.join(SHOTS, 'last-month.png'),
    fullPage: true
  });
  const last = await breakdownOf(LAST_MONTH.term);
  expect(
    last.rows.map((row) => [row.expenseName, row.amount]),
    'last month lists the share at the building’s figure'
  ).toEqual([[F.expense, SHARE]]);
  expect(
    last.tenantTotal,
    'last month’s tenant total leaves the share out'
  ).toBe(0);

  // THIS MONTH — open: priced from the building, and the rent holds it
  await openBuildingMonth(page, seed.realmName, building.buildingId, CURRENT);
  await expect(
    page.getByText(F.expense).first(),
    'this month lists the share of the expense'
  ).toBeVisible({ timeout: 30_000 });
  await expect(
    page.locator('[data-cy=shareBilling]'),
    'this month says nothing about the share'
  ).toHaveCount(0);
  await page.screenshot({
    path: path.join(SHOTS, 'this-month.png'),
    fullPage: true
  });
  const now = await breakdownOf(CURRENT.term);
  expect(
    now.rows.map((row) => [row.expenseName, row.amount, row.billing]),
    'this month lists the same share'
  ).toEqual([[F.expense, SHARE, undefined]]);
  expect(now.tenantTotal, 'this month’s tenant total counts the share').toBe(
    SHARE
  );
});

test('the tenant’s rents hold the share on this month only', async ({
  page
}) => {
  await signIn(page);
  await openRents(page, seed.realmName, LAST_MONTH, SEARCH);
  const last = await monthlyBreakdownOf(page, F.tenant);
  expect(
    last.filter((line) => line.includes(F.expense)),
    'the building lines of last month’s rent'
  ).toEqual([]);

  await openRents(page, seed.realmName, CURRENT, SEARCH);
  const now = await monthlyBreakdownOf(page, F.tenant);
  const lines = now.filter((line) => line.includes(F.expense));
  expect(lines, 'the building lines of this month’s rent').toHaveLength(1);
  expect(lines[0], 'this month’s line is the share').toContain('50,00 €');
});
