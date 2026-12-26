/**
 * A BILL OUTSIDE ITS EXPENSE'S DATES IS LISTED IN ITS MONTH (OUTOFRANGE-B2, 26/12/2026).
 *
 * On a building's «Έξοδα» tab, a bill of the chosen month whose expense is not charged that
 * month showed only as a red notice saying it reaches no one (false: its rows are billed to
 * the tenants) and had no line in «Μηνιαία Καταχώρηση»: no paid state, no «Διαγραφή», and
 * the panel's total missed it. Approved by the owner: the notice goes; the bill is listed
 * under its expense as a read-only row, the month's stored figure, with the bill's line
 * under it as under any row; the month's totals count it.
 *
 * ONE BUILDING, TWO APARTMENTS (500 / 500), ONE TENANT on the first, the current month:
 *   «ΑΡΓΟΤΕΡΑ» starts next month, a bill of 50 on it recorded WITH «Χρέωση ενοικιαστών»;
 *   «ΧΩΡΙΣ ΧΡΕΩΣΗ» starts next month, a bill of 40 on it recorded WITHOUT;
 *   «ΤΩΡΑ» is in force, nothing recorded.
 *   1. the panel: no notice; both rows, read-only, under them their bill's line; the total 50;
 *   2. «Διαγραφή» of the uncharged bill: the bill and its row go;
 *   3. «Διαγραφή» of the charged bill: its row, its rows of the month and the tenant's rent
 *      line go.
 *
 * Self-cleaning: the tenant, the building (its bills go with it) and the apartments are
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
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.GATEWAY_URL || 'http://192.168.0.96:1350';
const CURRENT = monthRef(0);
const F = {
  building: 'E2E-OOR',
  atakPrefix: '999119',
  now: 'E2E-OOR ΤΩΡΑ',
  later: 'E2E-OOR ΑΡΓΟΤΕΡΑ',
  uncharged: 'E2E-OOR ΧΩΡΙΣ ΧΡΕΩΣΗ',
  tenant: 'E2E-OOR-Tenant',
  apartment: 'E2E-OOR-Apt',
  empty: 'E2E-OOR-Empty'
};
const FIXTURES = {
  tenants: [F.tenant],
  buildings: [F.building],
  properties: [F.apartment, F.empty]
};

test.describe.configure({ timeout: 5 * 60_000 });

let seed: LeaseSeed;
let tenant: LedgerTenant;
let building: BillBuilding; // `expenseId` is ΤΩΡΑ
const ids: Record<'later' | 'uncharged', string> = { later: '', uncharged: '' };

const headers = () => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});
const isoDay = (ddmmyyyy: string) => ddmmyyyy.split('/').reverse().join('-');

async function stored(api: APIRequestContext) {
  const r = await api.get(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}`,
    { headers: headers() }
  );
  expect(r.status(), 'the building').toBe(200);
  return r.json();
}
/** How many rows of an expense the month holds, over the building's apartments. */
async function monthRowsOf(api: APIRequestContext, expenseId: string) {
  const b = await stored(api);
  return (b.units || []).flatMap(
    (u: { monthlyCharges?: Array<Record<string, unknown>> }) =>
      (u.monthlyCharges || []).filter(
        (c) =>
          Number(c.term) === CURRENT.term && String(c.expenseId) === expenseId
      )
  ).length;
}
/** What the tenant's rent of this month bills for an expense. */
async function rentLineOf(api: APIRequestContext, expenseId: string) {
  const r = await api.get(`${GATEWAY}/api/v2/rents/tenant/${tenant.tenantId}`, {
    headers: headers()
  });
  expect(r.status(), 'the tenant’s rents').toBe(200);
  const rent = ((await r.json()).rents || []).find(
    (x: { term: number }) => Number(x.term) === CURRENT.term
  );
  expect(rent, `the rent of ${CURRENT.ym}`).toBeTruthy();
  return (rent.buildingCharges || [])
    .filter((l: { expenseId?: string }) => l.expenseId === expenseId)
    .reduce((s: number, l: { amount: number }) => s + Number(l.amount), 0);
}
async function confirmBill(
  api: APIRequestContext,
  expenseId: string,
  expenseName: string,
  billingId: string,
  totalAmount: number,
  chargeThisMonth: boolean
) {
  const r = await api.post(`${GATEWAY}/api/v2/bills/confirm`, {
    headers: headers(),
    data: {
      bills: [
        {
          buildingId: building.buildingId,
          expenseId,
          expenseName,
          provider: 'deh',
          billingId,
          totalAmount,
          periodStart: isoDay(CURRENT.day(1)),
          periodEnd: isoDay(CURRENT.lastDay),
          issueDate: isoDay(CURRENT.day(1)),
          dueDate: isoDay(CURRENT.lastDay),
          term: CURRENT.term,
          rfCode: `RF-E2E-OOR-${billingId}`,
          chargeThisMonth
        }
      ]
    },
    timeout: 180_000
  });
  expect(r.status(), `the bill of ${totalAmount} is confirmed`).toBe(200);
  return (await r.json())[0];
}

const rowOf = (page: Page, expenseId: string) =>
  page.locator(`[data-cy=tenantExpenseRow][data-expense="${expenseId}"]`);
const blockOf = (page: Page, expenseId: string) =>
  page
    .locator('[data-cy=expenseRowBlock]')
    .filter({ has: rowOf(page, expenseId) });
const linesOf = (page: Page, expenseId: string) =>
  blockOf(page, expenseId).locator('[data-cy=expenseRowBill]');
// the figure beside «ΕΝΟΙΚΙΑΣΤΕΣ» of the month's panel
const tenantsTotal = (page: Page) =>
  page
    .locator('span.uppercase', { hasText: /^Ενοικιαστές$/ })
    .first()
    .locator('xpath=following-sibling::span[1]');

async function deleteFromPanel(page: Page, expenseId: string) {
  const line = linesOf(page, expenseId);
  await line.locator('[data-cy=billDelete]').click();
  const deleted = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/') && r.request().method() === 'DELETE',
    { timeout: 60_000 }
  );
  await line.locator('[data-cy=billDeleteConfirm]').click();
  expect((await deleted).status(), 'the bill is deleted').toBe(200);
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
    afmFirst8: '99900119',
    rent: 400,
    monthsBack: 1
  });
  const empty = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: headers(),
    data: {
      name: F.empty,
      type: 'apartment',
      price: 400,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201], 'the empty apartment').toContain(empty.status());
  building = await createBillBuilding(api, seed, {
    name: F.building,
    atakPrefix: F.atakPrefix,
    propertyIds: [tenant.propertyId, (await empty.json())._id as string],
    expenseName: F.now,
    billingId: '999119001',
    startTerm: monthRef(-1).term
  });
  for (const [key, name, billingId] of [
    ['later', F.later, '999119002'],
    ['uncharged', F.uncharged, '999119003']
  ] as const) {
    const r = await api.post(
      `${GATEWAY}/api/v2/buildings/${building.buildingId}/expenses`,
      {
        headers: headers(),
        data: {
          name,
          type: 'electricity_common',
          amount: 0,
          isVariable: true,
          allocationMethod: 'general_thousandths',
          isRecurring: true,
          startTerm: monthRef(1).term,
          billingId
        }
      }
    );
    expect([200, 201], `the expense ${name}: ${await r.text()}`).toContain(
      r.status()
    );
    ids[key] = String(
      ((await r.json()).expenses || []).find(
        (e: { name: string }) => e.name === name
      )._id
    );
  }
  const charged = await confirmBill(
    api,
    ids.later,
    F.later,
    '999119002',
    50,
    true
  );
  expect(charged.charged, 'the bill of 50 was charged').toBe(true);
  await confirmBill(api, ids.uncharged, F.uncharged, '999119003', 40, false);
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

test('a bill outside its expense’s dates: listed read-only under its expense, counted, and deleted from there', async ({
  page
}) => {
  const api = await request.newContext();
  expect(await monthRowsOf(api, ids.later), 'the charged bill’s rows').toBe(2);
  expect(await rentLineOf(api, ids.later), 'on the tenant’s rent').toBe(25);
  expect(await monthRowsOf(api, ids.uncharged), 'the uncharged bill').toBe(0);

  // ── 1. the panel ───────────────────────────────────────────────────────────────
  await signIn(page);
  await openBuildingMonth(page, seed.realmName, building.buildingId, CURRENT);
  await expect(page.locator('[data-cy=orphanBillWarning]')).toHaveCount(0);
  await expect(page.getByText('δεν φτάνει σε κανέναν')).toHaveCount(0);
  await expect(page.locator('[data-cy=tenantExpenseRow]')).toHaveCount(3);
  for (const id of [ids.later, ids.uncharged]) {
    await expect(rowOf(page, id), 'listed once').toHaveCount(1);
    await expect(rowOf(page, id).locator('input'), 'no box').toHaveCount(0);
    await expect(rowOf(page, id).locator('button'), 'no icon').toHaveCount(0);
    await expect(linesOf(page, id), 'its bill’s line').toHaveCount(1);
    await expect(linesOf(page, id).locator('[data-cy=billDelete]')).toHaveText(
      'Διαγραφή'
    );
  }
  await expect(rowOf(page, ids.later)).toContainText('50,00 €');
  await expect(linesOf(page, ids.later)).toContainText('50,00 €');
  await expect(linesOf(page, ids.later)).toContainText('Απλήρωτο');
  // recorded without charge: nothing stored, the row reads as any read-only row at 0
  await expect(rowOf(page, ids.uncharged).locator('span.w-28')).toHaveText('—');
  await expect(linesOf(page, ids.uncharged)).toContainText('40,00 €');
  await expect(linesOf(page, ids.uncharged)).toContainText('Απλήρωτο');
  await expect(tenantsTotal(page), 'ΕΝΟΙΚΙΑΣΤΕΣ counts the row').toHaveText(
    '50,00 €'
  );

  // ── 2. «Διαγραφή» of the uncharged bill ────────────────────────────────────────
  await deleteFromPanel(page, ids.uncharged);
  await expect(rowOf(page, ids.uncharged), 'the row goes').toHaveCount(0, {
    timeout: 30_000
  });
  await expect(rowOf(page, ids.later)).toHaveCount(1);

  // ── 3. «Διαγραφή» of the charged bill ──────────────────────────────────────────
  await deleteFromPanel(page, ids.later);
  await expect(rowOf(page, ids.later), 'the row goes').toHaveCount(0, {
    timeout: 30_000
  });
  await expect(page.locator('[data-cy=tenantExpenseRow]')).toHaveCount(1);
  expect(await monthRowsOf(api, ids.later), 'its rows of the month').toBe(0);
  expect(await rentLineOf(api, ids.later), 'the tenant’s rent line').toBe(0);
  await api.dispose();
});
