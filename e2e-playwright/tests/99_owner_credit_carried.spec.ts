/**
 * WHAT AN OWNER PAID AHEAD IN A BUILDING PAYS THAT BUILDING'S LATER CHARGES (order CARRY).
 *
 * Example (f) of the census, on last month and this month (LOCAL calendar, so it does not depend on
 * the day it runs; last month may be of last year): last month's owner charge was 100, he paid 100 on
 * it, and last month was then saved again at 50 («Μηνιαία Καταχώρηση»); this month's 100 is unpaid.
 * He has paid 100 for charges worth 150: he owes 50. Every screen used to say 100 (the 50 he was
 * ahead was forgotten at the end of last month).
 *
 * Built with the requests the screens send (apartment, building, unit with its owner, a variable
 * owner expense, «Μηνιαία Καταχώρηση → Αποθήκευση», the payment window's «Συγκεκριμένη χρέωση», the
 * re-save), then READ in Greek: the «Ιδιοκτήτες» row («Οφειλές: 50,00 €»), the owner page (this
 * month's line «100,00 € 50,00 € πληρωμένα · 50,00 € οφειλόμενα») and the payment window's row of
 * this month (100 / 50 / 50). TEST organisation only; fixtures E2E-CARRY-…, removed before and after.
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import { getAccessToken, makeValidGreekAFM } from './lib/api';
import {
  monthRef,
  parseEuro,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const REALM_NAME = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';

const OWNER = {
  name: 'E2E-CARRY-Ιδιοκτήτης',
  taxId: makeValidGreekAFM('99900007')
};
const OWNER_KEY = `n:${OWNER.name.toLowerCase()}|${OWNER.taxId}`;
const BUILDING = 'E2E-CARRY-Κτίριο';
const PROPERTY = 'E2E-CARRY-Διαμέρισμα';
const EXPENSE = 'E2E-CARRY-Κοινόχρηστα';

const PREV = monthRef(-1);
const THIS = monthRef(0);
const pad2 = (n: number) => String(n).padStart(2, '0');

test.describe.configure({ mode: 'serial', timeout: 3 * 60_000 });

let api: APIRequestContext;
let realmId = '';
let token = '';
let buildingId = '';
const headers = () => ({
  Authorization: `Bearer ${token}`,
  organizationid: realmId,
  'Content-Type': 'application/json'
});

async function removeFixtures() {
  const buildings = await api.get(`${GATEWAY}/api/v2/buildings`, {
    headers: headers()
  });
  expect(buildings.status()).toBe(200);
  for (const b of (
    (await buildings.json()) as Array<{ _id: string; name: string }>
  ).filter((x) => x.name === BUILDING)) {
    const r = await api.delete(`${GATEWAY}/api/v2/buildings/${b._id}`, {
      headers: headers()
    });
    expect(
      r.status(),
      `delete ${BUILDING}: ${await r.text().catch(() => '')}`
    ).toBe(200);
  }
  const properties = await api.get(`${GATEWAY}/api/v2/properties`, {
    headers: headers()
  });
  expect(properties.status()).toBe(200);
  for (const p of (
    (await properties.json()) as Array<{ _id: string; name: string }>
  ).filter((x) => x.name === PROPERTY)) {
    const r = await api.delete(`${GATEWAY}/api/v2/properties/${p._id}`, {
      headers: headers()
    });
    expect(
      r.status(),
      `delete ${PROPERTY}: ${await r.text().catch(() => '')}`
    ).toBe(200);
  }
}

/** «Μηνιαία Καταχώρηση» → «Αποθήκευση» of one month (BuildingExpensePanel.handleSaveRow) */
async function saveMonth(expenseId: string, term: number, ownerAmount: number) {
  const r = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/monthly-statement`,
    {
      headers: headers(),
      data: {
        term,
        expenses: [
          {
            expenseId,
            amount: 0,
            description: EXPENSE,
            allocationMethod: 'general_thousandths'
          }
        ],
        ownerExpenses: [
          { expenseId, amount: ownerAmount, description: EXPENSE }
        ]
      }
    }
  );
  expect(r.status(), `save ${term}: ${await r.text().catch(() => '')}`).toBe(
    200
  );
}

test.beforeAll(async () => {
  api = await request.newContext();
  token = await getAccessToken(api);
  const realms = await api.get(`${GATEWAY}/api/v2/realms`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  expect(realms.status()).toBe(200);
  const realm = (
    (await realms.json()) as Array<{ _id: string; name: string }>
  ).find((r) => r.name === REALM_NAME);
  expect(realm, 'the test organisation').toBeTruthy();
  realmId = realm!._id;
  await removeFixtures();

  const property = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: headers(),
    data: {
      name: PROPERTY,
      type: 'apartment',
      price: 0,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201]).toContain(property.status());
  const propertyId = (await property.json())._id as string;
  const building = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: headers(),
    data: {
      name: BUILDING,
      atakPrefix: '999099',
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201]).toContain(building.status());
  buildingId = (await building.json())._id as string;
  const unit = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/units`,
    {
      headers: headers(),
      data: {
        atakNumber: '99909900001',
        propertyId,
        isManaged: true,
        occupancyType: 'vacant',
        generalThousandths: 1000,
        heatingThousandths: 1000,
        elevatorThousandths: 1000,
        surface: 50,
        floor: 1,
        owners: [
          {
            type: 'external',
            name: OWNER.name,
            taxId: OWNER.taxId,
            percentage: 100
          }
        ]
      }
    }
  );
  expect([200, 201], await unit.text().catch(() => '')).toContain(
    unit.status()
  );
  const expense = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/expenses`,
    {
      headers: headers(),
      data: {
        name: EXPENSE,
        type: 'other',
        allocationMethod: 'general_thousandths',
        amount: 0,
        isRecurring: true,
        isVariable: true,
        trackOwnerExpense: true,
        ownerAmount: 0,
        chargeOwnerWhenVacant: false,
        customAllocations: [],
        startTerm: PREV.term
      }
    }
  );
  expect([200, 201]).toContain(expense.status());
  const expenseId = (
    (await expense.json()).expenses as Array<{ _id: string; name: string }>
  ).find((e) => e.name === EXPENSE)!._id;

  await saveMonth(expenseId, PREV.term, 100);
  // the payment window, «Συγκεκριμένη χρέωση»: 100 on last month
  const owner = await api.get(
    `${GATEWAY}/api/v2/owners/${encodeURIComponent(OWNER_KEY)}`,
    {
      headers: headers()
    }
  );
  expect(owner.status()).toBe(200);
  const lastMonth = (
    (await owner.json()).charges as Array<{
      term: number;
      ownerExpenseId: string;
    }>
  ).find((c) => c.term === PREV.term)!;
  const paid = await api.post(
    `${GATEWAY}/api/v2/owners/${encodeURIComponent(OWNER_KEY)}/payment`,
    {
      headers: headers(),
      data: {
        payment: {
          date: THIS.day(1),
          amount: 100,
          type: 'transfer',
          reference: '',
          description: 'E2E-CARRY',
          txnId: `E2E-CARRY-${Date.now()}`,
          allocation: [
            { ownerExpenseId: lastMonth.ownerExpenseId, amount: 100 }
          ]
        }
      }
    }
  );
  expect(paid.status(), await paid.text().catch(() => '')).toBe(200);
  // last month saved again at 50, after it was paid; this month's 100 is unpaid
  await saveMonth(expenseId, PREV.term, 50);
  await saveMonth(expenseId, THIS.term, 100);
});

test.afterAll(async () => {
  await removeFixtures();
  await api.dispose();
});

test.beforeEach(() => {
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
});

test('99.1 — «Ιδιοκτήτες»: paid 100 of 150, «Οφειλές: 50,00 €»', async ({
  page
}) => {
  await signIn(page);
  await page.goto(`el/${encodeURIComponent(REALM_NAME)}/owners`);
  const row = page.getByRole('row').filter({ hasText: OWNER.name });
  await expect(row).toContainText('Οφειλές', { timeout: 60_000 });
  const money = ((await row.innerText()).match(/\d[\d.]*,\d{2}/g) || []).map(
    parseEuro
  );
  expect(money).toEqual([100, 150, 50]);
});

test("99.2 — the owner page: this month's line is half settled by last month's extra", async ({
  page
}) => {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(REALM_NAME)}/owners/${encodeURIComponent(OWNER_KEY)}`
  );
  const root = page.locator('[data-cy=ownerDetailPage]');
  await expect(root.getByText('Πληρωμένα έξοδα ιδιοκτήτη')).toBeVisible({
    timeout: 60_000
  });
  await expect(
    root.getByText(`${pad2(THIS.month)}/${THIS.year}`, { exact: true })
  ).toBeVisible();
  // the line's money column: its amount, then the partial badge
  const money = root
    .locator('span')
    .filter({ hasText: 'πληρωμένα' })
    .filter({ hasText: 'οφειλόμενα' })
    .last();
  await expect(money).toBeVisible();
  expect((await money.innerText()).replace(/\s+/g, ' ').trim()).toBe(
    '100,00 € 50,00 € πληρωμένα · 50,00 € οφειλόμενα'
  );
});

test("99.3 — the payment window: this month's row reads 100,00 € / 50,00 € / 50,00 €", async ({
  page
}) => {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(REALM_NAME)}/owners/${encodeURIComponent(OWNER_KEY)}`
  );
  const open = page.getByRole('button', {
    name: 'Καταχώρηση πληρωμής ιδιοκτήτη'
  });
  await expect(open).toBeEnabled({ timeout: 60_000 });
  await open.click();
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByText(`${pad2(THIS.month)}/${THIS.year}`, { exact: true })
  ).toBeVisible({
    timeout: 30_000
  });
  const line = dialog
    .locator('div')
    .filter({ hasText: EXPENSE })
    .filter({ hasText: /€/ })
    .last();
  expect(
    ((await line.innerText()).match(/\d[\d.]*,\d{2}/g) || []).map(parseEuro)
  ).toEqual([100, 50, 50]);
});
