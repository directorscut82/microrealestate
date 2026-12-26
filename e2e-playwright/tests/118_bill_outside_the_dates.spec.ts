/**
 * A RECORDED BILL STAYS CHARGED WHATEVER ITS EXPENSE'S DATES (OUTOFRANGE-A, 26/12/2026).
 *
 * A bill recorded for a month before its expense's start is charged to the tenants (the bridge
 * writes the bill's rows and the engine bills every stored row). A later save of that month
 * from «Μηνιαία Καταχώρηση», of ANOTHER row, removed those rows and the tenants' line while the
 * bill still said it was charged; and the empty flat's share, listed under «ΙΔΙΟΚΤΗΤΕΣ», was
 * never written to the owner's account. Now the save keeps the rows a recorded bill stands for
 * and the owner's side of them is written like any month's.
 *
 * ONE BUILDING, TWO APARTMENTS (700 / 300 χιλιοστά), ONE TENANT on the first, the second empty
 * with its owner; «ΝΕΡΟ» variable since last month, «ΡΕΥΜΑ» variable from NEXT month with
 * «χρέωση ιδιοκτήτη για κενές»; the current month:
 *   1. a bill of 50 on ΡΕΥΜΑ is confirmed with «Χρέωση ενοικιαστών»: 35 / 15, the tenant 35;
 *   2. in the panel ΝΕΡΟ 10 is typed and saved: ΡΕΥΜΑ stays 35 / 15, the tenant 35, the bill
 *      charged 50; the empty flat's owner owes 15 for ΡΕΥΜΑ, once;
 *   3. the bill is deleted: its rows, the tenant's line and the owner's 15 go.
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
const NEXT = monthRef(1);
const F = {
  building: 'E2E-OUTA',
  atakPrefix: '999118',
  water: 'E2E-OUTA ΝΕΡΟ',
  power: 'E2E-OUTA ΡΕΥΜΑ',
  tenant: 'E2E-OUTA-Tenant',
  apartment: 'E2E-OUTA-Apt',
  empty: 'E2E-OUTA-Empty',
  owner: 'E2E-OUTA-Owner'
};
const FIXTURES = {
  tenants: [F.tenant],
  buildings: [F.building],
  properties: [F.apartment, F.empty]
};

test.describe.configure({ timeout: 5 * 60_000 });

let seed: LeaseSeed;
let tenant: LedgerTenant;
let building: BillBuilding; // `expenseId` is ΝΕΡΟ
let powerId: string;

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
/** The month's rows of an expense, apartment by apartment (amount / the figure). */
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
/** What the tenant's rent of this month bills for an expense, as the API holds it. */
async function tenantLine(api: APIRequestContext, expenseId: string) {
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
      .filter((l: { expenseId?: string }) => l.expenseId === expenseId)
      .reduce((s: number, l: { amount: number }) => s + Number(l.amount), 0)
  );
}
/** What the empty flat's owner is charged for ΡΕΥΜΑ this month, as his account lists it. */
async function ownerCharges(api: APIRequestContext) {
  const list = await api.get(`${GATEWAY}/api/v2/owners`, {
    headers: headers()
  });
  expect(list.status(), 'the owners').toBe(200);
  const body = await list.json();
  const owner = (Array.isArray(body) ? body : body.owners || []).find(
    (o: { name: string }) => o.name === F.owner
  );
  expect(owner, 'the empty flat’s owner is listed').toBeTruthy();
  const one = await api.get(
    `${GATEWAY}/api/v2/owners/${encodeURIComponent(owner.ownerKey)}`,
    { headers: headers() }
  );
  expect(one.status(), 'the owner').toBe(200);
  return ((await one.json()).charges || [])
    .filter(
      (c: { expenseId: string; term: number }) =>
        c.expenseId === powerId && Number(c.term) === CURRENT.term
    )
    .map((c: { amount: number }) => c.amount);
}
async function powerBill(api: APIRequestContext) {
  const r = await api.get(
    `${GATEWAY}/api/v2/bills?buildingId=${building.buildingId}&expenseId=${powerId}`,
    { headers: headers() }
  );
  expect(r.status(), 'the bills').toBe(200);
  const bills = await r.json();
  return Array.isArray(bills) ? bills : bills.bills || [];
}

const waterRow = (page: Page) =>
  page.locator(
    `[data-cy=tenantExpenseRow][data-expense="${building.expenseId}"]`
  );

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
    afmFirst8: '99900118',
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
    expenseName: F.water,
    billingId: '999118001',
    startTerm: monthRef(-1).term,
    expenseExtra: { type: 'water_common' }
  });
  const power = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/expenses`,
    {
      headers: headers(),
      data: {
        name: F.power,
        type: 'electricity_common',
        amount: 0,
        isVariable: true,
        allocationMethod: 'general_thousandths',
        isRecurring: true,
        startTerm: NEXT.term,
        chargeOwnerWhenVacant: true,
        billingId: '999118002'
      }
    }
  );
  expect([200, 201], `the second expense: ${await power.text()}`).toContain(
    power.status()
  );
  powerId = String(
    ((await power.json()).expenses || []).find(
      (e: { name: string }) => e.name === F.power
    )._id
  );
  // 700 / 300 χιλιοστά; the second apartment empty, with its owner (the second first: the
  // building's total may never pass 1.000‰ on the way)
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
          elevatorThousandths: thousandths,
          ...(i === 1
            ? {
                occupancyType: 'vacant',
                owners: [{ type: 'external', name: F.owner, percentage: 100 }]
              }
            : {})
        }
      }
    );
    expect(r.status(), `unit ${i + 1}: ${await r.text()}`).toBe(200);
  }
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

test('a bill for a month before its expense’s start: a save of another row keeps it charged, and its owner share is in his account', async ({
  page
}) => {
  const api = await request.newContext();

  // ── 1. the bill, charged to the tenants ──────────────────────────────────────────
  const confirmed = await api.post(`${GATEWAY}/api/v2/bills/confirm`, {
    headers: headers(),
    data: {
      bills: [
        {
          buildingId: building.buildingId,
          expenseId: powerId,
          expenseName: F.power,
          provider: 'deh',
          billingId: '999118002',
          totalAmount: 50,
          periodStart: isoDay(CURRENT.day(1)),
          periodEnd: isoDay(CURRENT.lastDay),
          issueDate: isoDay(CURRENT.day(1)),
          dueDate: isoDay(CURRENT.lastDay),
          term: CURRENT.term,
          rfCode: 'RF-E2E-OUTA',
          chargeThisMonth: true
        }
      ]
    },
    timeout: 180_000
  });
  expect(confirmed.status(), 'the bill is confirmed').toBe(200);
  const [bill] = await confirmed.json();
  expect(bill.charged, 'the bill was charged to the tenants').toBe(true);
  const charged = [['35/50'], ['15/50']];
  expect(await rowsOf(api, powerId), 'ΡΕΥΜΑ by χιλιοστά').toEqual(charged);
  expect(await tenantLine(api, powerId), 'the tenant’s ΡΕΥΜΑ').toBe(35);

  // ── 2. the panel: ΝΕΡΟ 10 typed and saved on its own icon ─────────────────────────
  await signIn(page);
  await openBuildingMonth(page, seed.realmName, building.buildingId, CURRENT);
  await waterRow(page).locator('input[inputmode=decimal]').fill('10');
  const posted = page.waitForResponse(
    (r) =>
      r.url().includes('/monthly-statement') && r.request().method() === 'POST',
    { timeout: 110_000 }
  );
  await waterRow(page).getByRole('button', { name: 'Αποθήκευση' }).click();
  expect((await posted).status(), 'the month is saved').toBe(200);
  expect(await rowsOf(api, building.expenseId)).toEqual([['7/10'], ['3/10']]);
  expect(
    await rowsOf(api, powerId),
    'the bill’s rows are not removed by a save of another row'
  ).toEqual(charged);
  expect(await tenantLine(api, powerId), 'the tenant’s ΡΕΥΜΑ').toBe(35);
  expect(
    (await powerBill(api)).map(
      (b: { chargedAmount: number }) => b.chargedAmount
    ),
    'the bill still says what it charged, and it is true'
  ).toEqual([50]);
  expect(
    await ownerCharges(api),
    'the empty flat’s share is in its owner’s account, once'
  ).toEqual([15]);

  // ── 3. the bill deleted: its charge is taken back everywhere ────────────────────
  const removed = await api.delete(`${GATEWAY}/api/v2/bills/${bill._id}`, {
    headers: headers(),
    timeout: 180_000
  });
  expect(removed.status(), `the bill is deleted: ${await removed.text()}`).toBe(
    200
  );
  expect(await rowsOf(api, powerId)).toEqual([[], []]);
  expect(await tenantLine(api, powerId)).toBe(0);
  expect(await ownerCharges(api)).toEqual([]);

  await api.dispose();
});
