/**
 * SAVING A MONTH WRITES ONLY WHAT WAS SENT (STATEMENT, 26/12/2026 — B8, B6).
 *
 * The «Μηνιαία Καταχώρηση» panel sent EVERY variable row of the month on any save icon,
 * and the bill bridge posted every expense of the month with the bill; the server split
 * each row it was sent again by today's method. So after an expense's method changed,
 * a save of ANOTHER row, or a bill on ANOTHER expense, re-split the first expense's
 * recorded rows (70 / 30 became 50 / 50) and re-priced the tenants' rents. Now the panel
 * sends the pressed row and the rows whose box was changed, and the bridge the bill's
 * expense only.
 *
 * ONE BUILDING, TWO APARTMENTS (700 / 300 χιλιοστά), ONE TENANT on the first, two variable
 * expenses «ΘΕΡΜΑΝΣΗ» (χιλιοστά) and «ΑΝΕΛΚΥΣΤΗΡΑΣ» (ισομερής), the current month:
 *   1. ΘΕΡΜΑΝΣΗ 100 and ΑΝΕΛΚΥΣΤΗΡΑΣ 50 are recorded: 70 / 30 and 25 / 25;
 *   2. ΘΕΡΜΑΝΣΗ's method becomes «Ισομερής»: its rows stay 70 / 30 (the change rewrites none);
 *   3. in the panel ΑΝΕΛΚΥΣΤΗΡΑΣ 60 is typed and saved: the request carries that row only,
 *      ΘΕΡΜΑΝΣΗ stays 70 / 30 and the tenant is still billed 70 for it;
 *   4. a bill of 80 on ΑΝΕΛΚΥΣΤΗΡΑΣ is confirmed with «Χρέωση ενοικιαστών»: the same.
 *
 * Self-cleaning: the tenant, the building (its bill goes with it) and the apartments are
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
  building: 'E2E-MSAVE',
  atakPrefix: '999117',
  heating: 'E2E-MSAVE ΘΕΡΜΑΝΣΗ',
  lift: 'E2E-MSAVE ΑΝΕΛΚΥΣΤΗΡΑΣ',
  tenant: 'E2E-MSAVE-Tenant',
  apartment: 'E2E-MSAVE-Apt',
  empty: 'E2E-MSAVE-Empty'
};
const FIXTURES = {
  tenants: [F.tenant],
  buildings: [F.building],
  properties: [F.apartment, F.empty]
};

test.describe.configure({ timeout: 5 * 60_000 });

let seed: LeaseSeed;
let tenant: LedgerTenant;
let building: BillBuilding; // `expenseId` is ΘΕΡΜΑΝΣΗ
let liftId: string;

const headers = () => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});
const isoDay = (ddmmyyyy: string) => ddmmyyyy.split('/').reverse().join('-');
const cents = (n: number) => Math.round(n * 100) / 100;

async function stored(api: APIRequestContext) {
  const r = await api.get(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}`,
    {
      headers: headers()
    }
  );
  expect(r.status(), 'the building').toBe(200);
  return r.json();
}
/** The month's rows of an expense, apartment by apartment (amount / the figure typed). */
async function rowsOf(api: APIRequestContext, expenseId: string) {
  const b = await stored(api);
  return [...b.units]
    .sort((x: { floor: number }, y: { floor: number }) => x.floor - y.floor)
    .map((u: { monthlyCharges?: Array<Record<string, unknown>> }) =>
      (u.monthlyCharges || [])
        .filter(
          (c) =>
            Number(c.term) === CURRENT.term && String(c.expenseId) === expenseId
        )
        .map((c) => `${c.amount}/${c.inputAmount}`)
    );
}
/** What the tenant's rent of this month bills for ΘΕΡΜΑΝΣΗ, as the API holds it. */
async function tenantHeating(api: APIRequestContext): Promise<number> {
  const r = await api.get(`${GATEWAY}/api/v2/rents/tenant/${tenant.tenantId}`, {
    headers: headers()
  });
  expect(r.status(), 'the tenant’s rents').toBe(200);
  const rent = ((await r.json()).rents || []).find(
    (x: { term: number }) => Number(x.term) === CURRENT.term
  );
  expect(rent, `the rent of ${CURRENT.ym}`).toBeTruthy();
  return cents(
    (rent.buildingCharges || [])
      .filter(
        (l: { expenseId?: string; forTerm?: number }) =>
          l.expenseId === building.expenseId && !l.forTerm
      )
      .reduce((s: number, l: { amount: number }) => s + Number(l.amount), 0)
  );
}

const liftRow = (page: Page) =>
  page.locator(`[data-cy=tenantExpenseRow][data-expense="${liftId}"]`);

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
    afmFirst8: '99900117',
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
    expenseName: F.heating,
    billingId: '999117001',
    startTerm: monthRef(-1).term,
    expenseExtra: { type: 'heating' }
  });
  const lift = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/expenses`,
    {
      headers: headers(),
      data: {
        name: F.lift,
        type: 'elevator',
        amount: 0,
        isVariable: true,
        allocationMethod: 'equal',
        isRecurring: true,
        startTerm: monthRef(-1).term,
        billingId: '999117002'
      }
    }
  );
  expect([200, 201], `the second expense: ${await lift.text()}`).toContain(
    lift.status()
  );
  liftId = String(
    ((await lift.json()).expenses || []).find(
      (e: { name: string }) => e.name === F.lift
    )._id
  );
  // 700 / 300 χιλιοστά: a split by χιλιοστά and an equal split differ (the second apartment
  // first: the building's total may never pass 1.000‰ on the way)
  const b = await stored(api);
  const units = [...b.units].sort(
    (x: { floor: number }, y: { floor: number }) => x.floor - y.floor
  );
  for (const i of [1, 0]) {
    const unit = units[i];
    const thousandths = [700, 300][i];
    const r = await api.patch(
      `${GATEWAY}/api/v2/buildings/${building.buildingId}/units/${unit._id}`,
      {
        headers: headers(),
        data: {
          ...unit,
          monthlyCharges: undefined,
          generalThousandths: thousandths,
          heatingThousandths: thousandths,
          elevatorThousandths: thousandths
        }
      }
    );
    expect(r.status(), `the χιλιοστά of unit ${i + 1}: ${await r.text()}`).toBe(
      200
    );
  }
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

test('after a method change, a save of another row and a bill on another expense leave the first expense’s rows and the rent', async ({
  page
}) => {
  const api = await request.newContext();

  // ── 1. the month recorded ──────────────────────────────────────────────────────
  const saved = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/monthly-statement`,
    {
      headers: headers(),
      data: {
        term: CURRENT.term,
        expenses: [
          { expenseId: building.expenseId, amount: 100 },
          { expenseId: liftId, amount: 50 }
        ]
      }
    }
  );
  expect(saved.status(), `the month recorded: ${await saved.text()}`).toBe(200);
  const heating = ['70/100', '30/100'].map((r) => [r]);
  expect(await rowsOf(api, building.expenseId), 'ΘΕΡΜΑΝΣΗ by χιλιοστά').toEqual(
    heating
  );
  expect(await rowsOf(api, liftId), 'ΑΝΕΛΚΥΣΤΗΡΑΣ equal').toEqual([
    ['25/50'],
    ['25/50']
  ]);
  expect(await tenantHeating(api), 'the tenant’s ΘΕΡΜΑΝΣΗ').toBe(70);

  // ── 2. ΘΕΡΜΑΝΣΗ's method becomes «Ισομερής» ─────────────────────────────────────
  const b = await stored(api);
  const th = b.expenses.find(
    (e: { _id: string }) => e._id === building.expenseId
  );
  const changed = await api.patch(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/expenses/${building.expenseId}`,
    {
      headers: headers(),
      data: { ...th, allocationMethod: 'equal', __v: b.__v }
    }
  );
  expect(changed.status(), `the method changed: ${await changed.text()}`).toBe(
    200
  );
  expect(
    await rowsOf(api, building.expenseId),
    'the change itself rewrites no recorded row'
  ).toEqual(heating);

  // ── 3. the panel: ΑΝΕΛΚΥΣΤΗΡΑΣ 60 typed and saved on its own icon ────────────────
  await signIn(page);
  await openBuildingMonth(page, seed.realmName, building.buildingId, CURRENT);
  await liftRow(page).locator('input[inputmode=decimal]').fill('60');
  const posted = page.waitForResponse(
    (r) =>
      r.url().includes('/monthly-statement') && r.request().method() === 'POST',
    { timeout: 110_000 }
  );
  await liftRow(page).getByRole('button', { name: 'Αποθήκευση' }).click();
  const response = await posted;
  expect(response.status(), 'the month is saved').toBe(200);
  const body = JSON.parse(response.request().postData() || '{}');
  expect(
    (body.expenses || []).map((e: { expenseId: string; amount: number }) => [
      e.expenseId,
      e.amount
    ]),
    'the request carries the pressed row only'
  ).toEqual([[liftId, 60]]);
  expect(body.ownerExpenses, 'no owner row was changed').toBeUndefined();
  expect(
    await rowsOf(api, building.expenseId),
    'ΘΕΡΜΑΝΣΗ is not split again by the other row’s save'
  ).toEqual(heating);
  expect(await rowsOf(api, liftId)).toEqual([['30/60'], ['30/60']]);
  expect(await tenantHeating(api), 'the tenant’s ΘΕΡΜΑΝΣΗ').toBe(70);

  // ── 4. a bill of 80 on ΑΝΕΛΚΥΣΤΗΡΑΣ, charged to the tenants ──────────────────────
  const confirmed = await api.post(`${GATEWAY}/api/v2/bills/confirm`, {
    headers: headers(),
    data: {
      bills: [
        {
          buildingId: building.buildingId,
          expenseId: liftId,
          expenseName: F.lift,
          provider: 'deh',
          billingId: '999117002',
          totalAmount: 80,
          periodStart: isoDay(CURRENT.day(1)),
          periodEnd: isoDay(CURRENT.lastDay),
          issueDate: isoDay(CURRENT.day(1)),
          dueDate: isoDay(CURRENT.lastDay),
          term: CURRENT.term,
          rfCode: 'RF-E2E-MSAVE',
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
  expect(await rowsOf(api, liftId), 'the bill’s own expense').toEqual([
    ['40/80'],
    ['40/80']
  ]);
  expect(
    await rowsOf(api, building.expenseId),
    'ΘΕΡΜΑΝΣΗ is not split again by a bill on another expense'
  ).toEqual(heating);
  expect(await tenantHeating(api), 'the tenant’s ΘΕΡΜΑΝΣΗ').toBe(70);

  await api.dispose();
});
