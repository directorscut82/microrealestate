/**
 * AN OWNER'S EXTRA PAYS HIS OLDER UNPAID CHARGE IN THE SAME BUILDING (order OV2).
 *
 * The landlord's example, on last month and this month (LOCAL calendar, so it does not depend on
 * the day it runs): last month's owner charge 100 is unpaid; this month's was 100, he paid 100 on
 * it, and this month was then saved again at 50 («Μηνιαία Καταχώρηση»). He has paid 100 for
 * charges worth 150: he owes 50. Every screen used to say 100.
 *
 * Built with the requests the screens send (apartment, building, unit with its owner, a variable
 * owner expense, «Μηνιαία Καταχώρηση → Αποθήκευση» twice, the payment window's «Συγκεκριμένη
 * χρέωση», the re-save), then READ in Greek: the «Ιδιοκτήτες» row («Οφειλές: 50,00 €»), the owner
 * page (last month's line «50,00 € πληρωμένα · 50,00 € οφειλόμενα»), the building card
 * («Οφειλές ιδιοκτητών: 50,00 €») and the payment window's row of last month (100 / 50 / 50).
 * TEST organisation only; fixtures E2E-OV2-…, removed before and after.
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
  name: 'E2E-OV2-Ιδιοκτήτης',
  taxId: makeValidGreekAFM('99900009')
};
const OWNER_KEY = `n:${OWNER.name.toLowerCase()}|${OWNER.taxId}`;
const BUILDING = 'E2E-OV2-Κτίριο';
const PROPERTY = 'E2E-OV2-Διαμέρισμα';
const EXPENSE = 'E2E-OV2-Κοινόχρηστα width';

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
      atakPrefix: '999096',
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
        atakNumber: '99909600001',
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
  await saveMonth(expenseId, THIS.term, 100);
  // the payment window, «Συγκεκριμένη χρέωση»: 100 on this month
  const owner = await api.get(
    `${GATEWAY}/api/v2/owners/${encodeURIComponent(OWNER_KEY)}`,
    {
      headers: headers()
    }
  );
  expect(owner.status()).toBe(200);
  const thisMonth = (
    (await owner.json()).charges as Array<{
      term: number;
      ownerExpenseId: string;
    }>
  ).find((c) => c.term === THIS.term)!;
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
          description: 'E2E-OV2',
          txnId: `E2E-OV2-${Date.now()}`,
          allocation: [
            { ownerExpenseId: thisMonth.ownerExpenseId, amount: 100 }
          ]
        }
      }
    }
  );
  expect(paid.status(), await paid.text().catch(() => '')).toBe(200);
  // this month saved again at 50, after it was paid
  await saveMonth(expenseId, THIS.term, 50);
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

test('96.1 — «Ιδιοκτήτες»: paid 100 of 150, «Οφειλές: 50,00 €»', async ({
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

test("96.2 — the owner page: last month's line is half settled by this month's extra", async ({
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
  const header = root
    .locator('div.space-y-2')
    .filter({ hasText: 'Πληρωμές:' })
    .first();
  expect(
    ((await header.innerText()).match(/\d[\d.]*,\d{2}/g) || []).map(parseEuro)
  ).toEqual([100, 150, 100, 50]);
  await page.getByRole('button', { name: 'Προηγούμενος μήνας' }).click();
  await expect(
    root.getByText(`${pad2(PREV.month)}/${PREV.year}`, { exact: true })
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

test('96.3 — the building card: «Οφειλές ιδιοκτητών: 50,00 €»', async ({
  page
}) => {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(REALM_NAME)}/buildings/${buildingId}`
  );
  // The bar counts this year's months (order OB): in January last month is of last year, and its
  // 50 is the line «Οφειλή προηγούμενων ετών» under the bar instead.
  if (PREV.year === THIS.year) {
    await expect(page.getByText(/Οφειλές ιδιοκτητών:\s*50,00\s*€/)).toBeVisible(
      { timeout: 60_000 }
    );
  } else {
    await expect(page.getByText(/Οφειλές ιδιοκτητών:\s*0,00\s*€/)).toBeVisible({
      timeout: 60_000
    });
    await expect(
      page.getByText(/Οφειλή προηγούμενων ετών:\s*50,00\s*€/)
    ).toBeVisible();
  }
  await expect(page.getByText(/Εξοφλημένα:\s*100,00\s*€/)).toBeVisible();
});

test("96.4 — the payment window: last month's row reads 100,00 € / 50,00 € / 50,00 €", async ({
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
    dialog.getByText(`${pad2(PREV.month)}/${PREV.year}`, { exact: true })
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

test("96.5 — at tablet (768 px) and phone (390 px) width last month's line with its badge stays inside the screen and its card", async ({
  page
}) => {
  await page.setViewportSize({ width: 768, height: 900 });
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(REALM_NAME)}/owners/${encodeURIComponent(OWNER_KEY)}`
  );
  const root = page.locator('[data-cy=ownerDetailPage]');
  await expect(root.getByText('Πληρωμένα έξοδα ιδιοκτήτη')).toBeVisible({
    timeout: 60_000
  });
  await page.getByRole('button', { name: 'Προηγούμενος μήνας' }).click();
  const money = root
    .locator('span')
    .filter({ hasText: 'πληρωμένα' })
    .filter({ hasText: 'οφειλόμενα' })
    .last();
  await expect(money).toBeVisible();
  // the badge is the last piece of the line's money column
  const badgeRight = await money.evaluate(
    (el) => (el.lastElementChild || el).getBoundingClientRect().right
  );
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth
  }));
  expect(scrollWidth, 'the page does not scroll sideways').toBeLessThanOrEqual(
    clientWidth + 1
  );
  expect(badgeRight, "the badge's right edge").toBeLessThanOrEqual(768);

  // At phone width (390 px) the page is already wider than the screen because of other cards
  // (payment history, apartments, documents: on live too). The «ΧΡΕΩΣΕΙΣ» card alone must hold
  // its line: shown alone, its badge goes under the amount and ends inside the card.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(money).toBeVisible();
  const edges = await money.evaluate((el) => {
    const card = el.closest('div.rounded-lg') as HTMLElement;
    const body = card.parentElement as HTMLElement;
    for (const section of Array.from(body.children) as HTMLElement[]) {
      if (section !== card) section.style.display = 'none';
    }
    return {
      badge: (el.lastElementChild || el).getBoundingClientRect().right,
      card: card.getBoundingClientRect().right
    };
  });
  expect(
    edges.badge,
    "the badge's right edge, inside the card"
  ).toBeLessThanOrEqual(edges.card);
});
