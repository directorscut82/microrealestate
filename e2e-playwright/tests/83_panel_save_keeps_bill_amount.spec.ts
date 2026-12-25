/**
 * AN AMOUNT RECORDED ON A FIXED EXPENSE SURVIVES THE SAVE OF THE MONTH («Έξοδα»).
 *
 * The «Μηνιαία Καταχώρηση» panel posts the VARIABLE expenses of a month; a fixed expense
 * is shown read-only and is never posted. A figure recorded on a fixed expense — a bill
 * of 150 € on an expense fixed at 100 € — is a row the rent engine bills INSTEAD of the
 * fixed amount (1_base.ts, `monthlyChargeExpenseIds`). The save used to remove every row
 * of the month before rebuilding the posted ones, so any later save of the month (a
 * figure typed for another expense) brought the tenant's line back to 100 € and nothing
 * said so.
 *
 * ONE BUILDING, ONE TENANT, TWO EXPENSES — «σταθερό» (100 €) and «μεταβλητό» — in the
 * current month:
 *   1. the tenant is billed the fixed 100 €;
 *   2. a bill of 150 € is confirmed on the fixed expense with «Χρέωση ενοικιαστών»
 *      (`POST /bills/confirm`, as the import dialog sends it): the tenant is billed 150 €;
 *   3. in the panel a figure is typed for the variable expense and saved: the tenant is
 *      billed 150 € and that figure — not 100 € and that figure — and the rents page
 *      shows the sum;
 *   4. another figure is typed and saved: the same.
 *
 * Self-cleaning: the tenant, the building (its bill goes with it) and the apartment are
 * removed before and after the run. Every identifier is from the reserved synthetic bands.
 */
import { expect, request, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  openBuildingMonth,
  openRents,
  readRentRow,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.GATEWAY_URL || 'http://192.168.0.96:1350';
const CURRENT = monthRef(0);
const F = {
  building: 'E2E-P1ROW',
  atakPrefix: '999831',
  fixed: 'E2E-P1ROW ΣΤΑΘΕΡΟ',
  variable: 'E2E-P1ROW ΜΕΤΑΒΛΗΤΟ',
  tenant: 'E2E-P1ROW-Tenant',
  apartment: 'E2E-P1ROW-Apt'
};
const FIXTURES = {
  tenants: [F.tenant],
  buildings: [F.building],
  properties: [F.apartment]
};
const RENT = 400;
const FIXED_AMOUNT = 100;
const BILL_AMOUNT = 150;

test.describe.configure({ timeout: 5 * 60_000 });

let seed: LeaseSeed;
let tenant: LedgerTenant;
let building: BillBuilding; // `expenseId` is the FIXED expense
let variableId: string;

const headers = () => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});
const isoDay = (ddmmyyyy: string) => ddmmyyyy.split('/').reverse().join('-');
const cents = (n: number) => Math.round(n * 100) / 100;

/** What the tenant's rent of this month bills for each expense, as the API holds it. */
async function billedFor(
  api: APIRequestContext
): Promise<Record<string, number>> {
  const r = await api.get(`${GATEWAY}/api/v2/rents/tenant/${tenant.tenantId}`, {
    headers: headers()
  });
  expect(r.status(), 'the tenant’s rents').toBe(200);
  const rents = ((await r.json()).rents || []) as Array<{
    term: number;
    buildingCharges?: Array<{ expenseId?: string; amount: number }>;
  }>;
  const rent = rents.find((x) => Number(x.term) === CURRENT.term);
  expect(rent, `the rent of ${CURRENT.ym}`).toBeTruthy();
  const label = (expenseId?: string) =>
    expenseId === building.expenseId
      ? 'fixed'
      : expenseId === variableId
        ? 'variable'
        : `other ${expenseId}`;
  const billed: Record<string, number> = {};
  for (const line of rent!.buildingCharges || []) {
    const key = label(line.expenseId);
    billed[key] = cents((billed[key] || 0) + Number(line.amount));
  }
  return billed;
}

const variableRow = (page: Page) =>
  page.locator(`[data-cy=tenantExpenseRow][data-expense="${variableId}"]`);

/** Type `amount` in the variable expense's row of the month and press its «Αποθήκευση». */
async function saveVariable(page: Page, amount: number): Promise<void> {
  const row = variableRow(page);
  await row.locator('input[inputmode=decimal]').fill(String(amount));
  const saved = page.waitForResponse(
    (r) =>
      r.url().includes('/monthly-statement') && r.request().method() === 'POST',
    { timeout: 110_000 }
  );
  await row.getByRole('button', { name: 'Αποθήκευση' }).click();
  expect((await saved).status(), 'the month is saved').toBe(200);
}

/** «Μηνιαίο ποσό» of the tenant on the rents page of the month, opened afresh. */
async function monthlyOnRentsPage(page: Page): Promise<number> {
  await openRents(page, seed.realmName, CURRENT, F.tenant);
  return (await readRentRow(page, F.tenant)).monthly;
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

  tenant = await createLedgerTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.apartment,
    afmFirst8: '99900083',
    rent: RENT,
    monthsBack: 1
  });
  building = await createBillBuilding(api, seed, {
    name: F.building,
    atakPrefix: F.atakPrefix,
    propertyIds: [tenant.propertyId],
    expenseName: F.fixed,
    billingId: '999831001',
    startTerm: monthRef(-1).term,
    expenseExtra: { type: 'cleaning', amount: FIXED_AMOUNT, isVariable: false }
  });
  const variable = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/expenses`,
    {
      headers: headers(),
      data: {
        name: F.variable,
        type: 'electricity_common',
        amount: 0,
        isVariable: true,
        allocationMethod: 'general_thousandths',
        isRecurring: true,
        startTerm: monthRef(-1).term
      }
    }
  );
  expect(
    [200, 201],
    `the variable expense: ${await variable.text().catch(() => '')}`
  ).toContain(variable.status());
  const created = ((await variable.json()).expenses || []).find(
    (e: { name: string }) => e.name === F.variable
  );
  expect(created, 'the variable expense is on the building').toBeTruthy();
  variableId = String(created._id);
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

test('a figure typed for the variable expense does not take back the amount recorded on the fixed one', async ({
  page
}) => {
  const api = await request.newContext();

  // ── 1. nothing recorded: the fixed amount is billed ────────────────────────────
  expect(await billedFor(api), 'the fixed amount, before any bill').toEqual({
    fixed: FIXED_AMOUNT
  });

  // ── 2. a bill of 150 € on the fixed expense, charged to the tenants ───────────
  const confirmed = await api.post(`${GATEWAY}/api/v2/bills/confirm`, {
    headers: headers(),
    data: {
      bills: [
        {
          buildingId: building.buildingId,
          expenseId: building.expenseId,
          expenseName: F.fixed,
          provider: 'deh',
          billingId: '999831001',
          totalAmount: BILL_AMOUNT,
          periodStart: isoDay(CURRENT.day(1)),
          periodEnd: isoDay(CURRENT.lastDay),
          issueDate: isoDay(CURRENT.day(1)),
          dueDate: isoDay(CURRENT.lastDay),
          term: CURRENT.term,
          rfCode: 'RF-E2E-P1ROW',
          chargeThisMonth: true
        }
      ]
    },
    timeout: 180_000
  });
  expect(confirmed.status(), 'the bill is confirmed').toBe(200);
  const [bill] = await confirmed.json();
  expect(
    { charged: bill.charged, chargeError: bill.chargeError },
    'the bill was charged to the tenants'
  ).toEqual({ charged: true, chargeError: undefined });
  expect(
    await billedFor(api),
    'the bill’s amount replaces the fixed one'
  ).toEqual({ fixed: BILL_AMOUNT });

  // ── 3. a figure is typed for the variable expense, in the panel ────────────────
  await signIn(page);
  await openBuildingMonth(page, seed.realmName, building.buildingId, CURRENT);
  await expect(
    variableRow(page).locator('input[inputmode=decimal]'),
    'nothing was typed for the variable expense yet'
  ).toHaveValue('');
  await expect(
    page.locator(
      `[data-cy=tenantExpenseRow][data-expense="${building.expenseId}"]`
    ),
    'the fixed expense’s line reads what the tenants are charged: 150 €, not its 100 €'
  ).toContainText(/150,00\s*€/);
  await saveVariable(page, 80);
  expect(
    await billedFor(api),
    'saved: the recorded 150 stays, and the typed figure is added'
  ).toEqual({ fixed: BILL_AMOUNT, variable: 80 });
  expect(
    await monthlyOnRentsPage(page),
    'the rents page: rent + 150 + 80'
  ).toBe(RENT + BILL_AMOUNT + 80);

  // ── 4. another figure, the page opened afresh ─────────────────────────────────
  await openBuildingMonth(page, seed.realmName, building.buildingId, CURRENT);
  await expect(
    variableRow(page).locator('input[inputmode=decimal]'),
    'the figure typed is the one the page shows'
  ).toHaveValue('80');
  await saveVariable(page, 95);
  expect(
    await billedFor(api),
    'saved again: still the recorded 150, and the new figure'
  ).toEqual({ fixed: BILL_AMOUNT, variable: 95 });
  expect(
    await monthlyOnRentsPage(page),
    'the rents page: rent + 150 + 95'
  ).toBe(RENT + BILL_AMOUNT + 95);

  await api.dispose();
});
