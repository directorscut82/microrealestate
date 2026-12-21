/**
 * AN OWNER'S CREDIT IS SHOWN (order SHOW): the list's pills, his page's lines, the building card.
 *
 * Since order CARRY what an owner paid above a building's charges stays there as his credit
 * («Πιστωτικό υπόλοιπο»). The screens used to say nothing of it: an owner 50 ahead read «Εξοφλημένα»
 * and «Οφειλές: —». Two owners of the census, on last month and this month (LOCAL calendar; last
 * month may be of last year, the figures below do not depend on it):
 *   (c) «Κτίριο ΑΛΦΑ»: this month 100, 100 paid on it, then saved again at 50 → 50 ahead there;
 *       «Κτίριο ΒΗΤΑ»: last month 100, unpaid → owes 100 there. Never netted.
 *   (b) one building: last month 100 paid 100, this month 100 paid 100 then saved at 50 → 50 ahead.
 * Built with the requests the screens send (apartment, building, unit with its owner, a variable
 * owner expense, «Μηνιαία Καταχώρηση → Αποθήκευση», the payment window's «Συγκεκριμένη χρέωση», the
 * re-save), then READ in Greek. TEST organisation only; fixtures E2E-SHOW-…, removed before and after.
 */
import {
  APIRequestContext,
  Page,
  expect,
  request,
  test
} from '@playwright/test';
import { getAccessToken, makeValidGreekAFM } from './lib/api';
import {
  monthRef,
  parseEuro,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const REALM_NAME = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';

const PREFIX = 'E2E-SHOW-';
const C = {
  name: 'E2E-SHOW-Ιδιοκτήτης Γ',
  taxId: makeValidGreekAFM('99900008')
};
const B = {
  name: 'E2E-SHOW-Ιδιοκτήτης Β',
  taxId: makeValidGreekAFM('99900009')
};
const keyOf = (o: { name: string; taxId: string }) =>
  `n:${o.name.toLowerCase()}|${o.taxId}`;
const ALFA = 'E2E-SHOW-Κτίριο ΑΛΦΑ';
const BETA = 'E2E-SHOW-Κτίριο ΒΗΤΑ';
const ONE = 'E2E-SHOW-Κτίριο Β';
// an owner ahead in one building (last month) and owing in another (this month): the first is renamed
// to a long unbroken word in 101.8
const L = {
  name: 'E2E-SHOW-Ιδιοκτήτης Λ',
  taxId: makeValidGreekAFM('99900010')
};
const AHEAD = 'E2E-SHOW-Κτίριο Μ';
const OWING = 'E2E-SHOW-Κτίριο Ν';
const LONG_NAME = `E2E-SHOW-${'Ω'.repeat(200)}`;

const PREV = monthRef(-1);
const THIS = monthRef(0);

test.describe.configure({ mode: 'serial', timeout: 4 * 60_000 });

let api: APIRequestContext;
let realmId = '';
let token = '';
const ids: Record<string, string> = {};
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
  ).filter((x) => x.name.startsWith(PREFIX))) {
    const r = await api.delete(`${GATEWAY}/api/v2/buildings/${b._id}`, {
      headers: headers()
    });
    expect(
      r.status(),
      `delete ${b.name}: ${await r.text().catch(() => '')}`
    ).toBe(200);
  }
  const properties = await api.get(`${GATEWAY}/api/v2/properties`, {
    headers: headers()
  });
  expect(properties.status()).toBe(200);
  for (const p of (
    (await properties.json()) as Array<{ _id: string; name: string }>
  ).filter((x) => x.name.startsWith(PREFIX))) {
    const r = await api.delete(`${GATEWAY}/api/v2/properties/${p._id}`, {
      headers: headers()
    });
    expect(
      r.status(),
      `delete ${p.name}: ${await r.text().catch(() => '')}`
    ).toBe(200);
  }
}

let atak = 0;
/** an apartment, its building, the unit with its one owner at 100 %, a variable owner expense */
async function makeBuilding(
  name: string,
  owner: { name: string; taxId: string }
) {
  atak += 1;
  const property = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: headers(),
    data: {
      name: `${name}-Διαμέρισμα`,
      type: 'apartment',
      price: 0,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΒΗΤΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201]).toContain(property.status());
  const propertyId = (await property.json())._id as string;
  const building = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: headers(),
    data: {
      name,
      atakPrefix: `99910${atak}`,
      address: { street1: 'ΟΔΟΣ ΒΗΤΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201]).toContain(building.status());
  const buildingId = (await building.json())._id as string;
  const unit = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/units`,
    {
      headers: headers(),
      data: {
        atakNumber: `9991000000${atak}`,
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
            name: owner.name,
            taxId: owner.taxId,
            percentage: 100
          }
        ]
      }
    }
  );
  expect([200, 201], await unit.text().catch(() => '')).toContain(
    unit.status()
  );
  const expenseName = `${name}-Κοινόχρηστα`;
  const expense = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/expenses`,
    {
      headers: headers(),
      data: {
        name: expenseName,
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
  ).find((e) => e.name === expenseName)!._id;
  return { buildingId, expenseId, expenseName };
}
type Fx = Awaited<ReturnType<typeof makeBuilding>>;

/** «Μηνιαία Καταχώρηση» → «Αποθήκευση» of one month (BuildingExpensePanel.handleSaveRow) */
async function saveMonth(fx: Fx, term: number, ownerAmount: number) {
  const r = await api.post(
    `${GATEWAY}/api/v2/buildings/${fx.buildingId}/monthly-statement`,
    {
      headers: headers(),
      data: {
        term,
        expenses: [
          {
            expenseId: fx.expenseId,
            amount: 0,
            description: fx.expenseName,
            allocationMethod: 'general_thousandths'
          }
        ],
        ownerExpenses: [
          {
            expenseId: fx.expenseId,
            amount: ownerAmount,
            description: fx.expenseName
          }
        ]
      }
    }
  );
  expect(r.status(), `save ${term}: ${await r.text().catch(() => '')}`).toBe(
    200
  );
}

/** the payment window, «Συγκεκριμένη χρέωση»: `amount` on his line of `term` in the building */
async function payOn(
  owner: { name: string; taxId: string },
  fx: Fx,
  term: number,
  amount: number
) {
  const key = encodeURIComponent(keyOf(owner));
  const page = await api.get(`${GATEWAY}/api/v2/owners/${key}`, {
    headers: headers()
  });
  expect(page.status()).toBe(200);
  const line = (
    (await page.json()).charges as Array<{
      term: number;
      buildingId: string;
      ownerExpenseId: string;
    }>
  ).find((c) => c.term === term && c.buildingId === fx.buildingId)!;
  const paid = await api.post(`${GATEWAY}/api/v2/owners/${key}/payment`, {
    headers: headers(),
    data: {
      payment: {
        date: THIS.day(1),
        amount,
        type: 'transfer',
        reference: '',
        description: 'E2E-SHOW',
        txnId: `E2E-SHOW-${Date.now()}-${term}-${fx.buildingId.slice(-4)}`,
        allocation: [{ ownerExpenseId: line.ownerExpenseId, amount }]
      }
    }
  });
  expect(paid.status(), await paid.text().catch(() => '')).toBe(200);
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

  // (c)
  const alfa = await makeBuilding(ALFA, C);
  const beta = await makeBuilding(BETA, C);
  ids.alfa = alfa.buildingId;
  await saveMonth(alfa, THIS.term, 100);
  await payOn(C, alfa, THIS.term, 100);
  await saveMonth(alfa, THIS.term, 50);
  await saveMonth(beta, PREV.term, 100);
  // (b)
  const one = await makeBuilding(ONE, B);
  await saveMonth(one, PREV.term, 100);
  await payOn(B, one, PREV.term, 100);
  await saveMonth(one, THIS.term, 100);
  await payOn(B, one, THIS.term, 100);
  await saveMonth(one, THIS.term, 50);
  // the owner of 101.8
  const ahead = await makeBuilding(AHEAD, L);
  const owing = await makeBuilding(OWING, L);
  ids.ahead = ahead.buildingId;
  await saveMonth(ahead, PREV.term, 100);
  await payOn(L, ahead, PREV.term, 100);
  await saveMonth(ahead, PREV.term, 50);
  await saveMonth(owing, THIS.term, 100);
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

const clean = (s: string) =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** «Ιδιοκτήτες», narrowed by the search box to his row: «paid / total» and the pills */
async function listRow(page: Page, owner: { name: string }) {
  await signIn(page);
  await page.goto(`el/${encodeURIComponent(REALM_NAME)}/owners`);
  const search = page.getByPlaceholder('Αναζήτηση');
  await expect(search).toBeVisible({ timeout: 60_000 });
  await search.fill(owner.name);
  const row = page
    .getByRole('row')
    .filter({ has: page.locator(`:text-is("${owner.name}")`) });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  return row;
}

test('101.1 — «Ιδιοκτήτες», (c): 100,00 € / 150,00 €, «Οφειλές: 100,00 €» AND «Πιστωτικό υπόλοιπο: 50,00 €»', async ({
  page
}) => {
  const row = await listRow(page, C);
  const pills = row.locator('[data-owner-state]');
  await expect(pills).toHaveCount(2);
  expect((await pills.allInnerTexts()).map(clean)).toEqual([
    'Οφειλές: 100,00 €',
    'Πιστωτικό υπόλοιπο: 50,00 €'
  ]);
  expect(
    await pills.evaluateAll((ps) =>
      ps.map((p) => p.getAttribute('data-owner-state'))
    )
  ).toEqual(['outstanding', 'credit']);
  const money = row.locator('td').nth(-2);
  expect(
    ((await money.innerText()).match(/\d[\d.]*,\d{2}/g) || []).map(parseEuro)
  ).toEqual([100, 150]);
});

test('101.2 — «Ιδιοκτήτες», (b): 200,00 € / 150,00 €, ONE pill «Πιστωτικό υπόλοιπο: 50,00 €», no «Εξοφλημένα»', async ({
  page
}) => {
  const row = await listRow(page, B);
  const pills = row.locator('[data-owner-state]');
  await expect(pills).toHaveCount(1);
  expect(clean(await pills.innerText())).toBe('Πιστωτικό υπόλοιπο: 50,00 €');
  await expect(row.getByText('Εξοφλημένα', { exact: true })).toHaveCount(0);
  const money = row.locator('td').nth(-2);
  expect(
    ((await money.innerText()).match(/\d[\d.]*,\d{2}/g) || []).map(parseEuro)
  ).toEqual([200, 150]);
});

/** his page's card «Πληρωμένα έξοδα ιδιοκτήτη» */
async function header(page: Page, owner: { name: string; taxId: string }) {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(REALM_NAME)}/owners/${encodeURIComponent(keyOf(owner))}`
  );
  const root = page.locator('[data-cy=ownerDetailPage]');
  const card = root
    .locator('div.p-5')
    .filter({ has: page.locator(':text-is("Πληρωμένα έξοδα ιδιοκτήτη")') });
  await expect(card).toHaveCount(1, { timeout: 60_000 });
  return card;
}

test('101.3 — his page, (c): «Οφειλές: 100,00 €», «Πιστωτικό υπόλοιπο: 50,00 €», one line per building', async ({
  page
}) => {
  const card = await header(page, C);
  // the card as it reads, every line of it: the debt, the credit beside it, then the two buildings
  expect(clean(await card.innerText())).toBe(
    'ΠΛΗΡΩΜΕΝΑ ΕΞΟΔΑ ΙΔΙΟΚΤΗΤΗ 100,00 € / 150,00 € Πληρωμές: 100,00 € Οφειλές: 100,00 € ' +
      `Πιστωτικό υπόλοιπο: 50,00 € ${ALFA} · Πιστωτικό υπόλοιπο: 50,00 € ${BETA} · Οφειλές: 100,00 €`
  );
  const lines = card.locator('[data-owner-building]');
  await expect(lines).toHaveCount(2);
  expect((await lines.allInnerTexts()).map(clean)).toEqual([
    `${ALFA} · Πιστωτικό υπόλοιπο: 50,00 €`,
    `${BETA} · Οφειλές: 100,00 €`
  ]);
});

test('101.4 — his page, (b): the credit line in place of «Οφειλές: —», no building line', async ({
  page
}) => {
  const card = await header(page, B);
  expect(clean(await card.innerText())).toBe(
    'ΠΛΗΡΩΜΕΝΑ ΕΞΟΔΑ ΙΔΙΟΚΤΗΤΗ 200,00 € / 150,00 € Πληρωμές: 200,00 € Πιστωτικό υπόλοιπο: 50,00 €'
  );
  await expect(card.locator('[data-owner-building]')).toHaveCount(0);
});

test('101.5 — ΑΛΦΑ’s card of (c): 100,00 € / 50,00 €, «Εξοφλημένα: 100,00 €», «Οφειλές ιδιοκτητών: 0,00 €», the credit line', async ({
  page
}) => {
  await signIn(page);
  await page.goto(`el/${encodeURIComponent(REALM_NAME)}/buildings/${ids.alfa}`);
  const label = page.getByText(/^Από \d\d\/\d\d\/\d{4}$/i);
  await expect(label, 'the label of the card').toHaveCount(1, {
    timeout: 60_000
  });
  const head = page.locator('div.flex.items-baseline', {
    hasText: 'Έξοδα ιδιοκτητών'
  });
  await expect(head).toHaveCount(1);
  expect(
    ((await head.innerText()).match(/\d[\d.]*,\d{2}/g) || []).map(parseEuro)
  ).toEqual([100, 50]);
  const card = page.locator('div.p-5').filter({ has: label });
  await expect(card).toHaveCount(1);
  expect(clean(await card.innerText())).toBe(
    `ΑΠΟ 01/01/${THIS.year} Έξοδα ιδιοκτητών 100,00 € / 50,00 € Εξοφλημένα: 100,00 € ` +
      'Οφειλές ιδιοκτητών: 0,00 € ● Πιστωτικό υπόλοιπο: 50,00 €'
  );
  const credit = page.locator('[data-owner-credit]');
  await expect(credit).toHaveCount(1);
  expect(clean(await credit.innerText())).toBe('● Πιστωτικό υπόλοιπο: 50,00 €');
});

/** the two pills of his row, as the browser lays them out */
async function pillBoxes(row: import('@playwright/test').Locator) {
  const debt = await row
    .locator('[data-owner-state="outstanding"]')
    .boundingBox();
  const credit = await row.locator('[data-owner-state="credit"]').boundingBox();
  expect(debt && credit, 'both pills are drawn').toBeTruthy();
  return { debt: debt!, credit: credit! };
}

test('101.6 — 390 px, (c): the two pills one above the other, «Οφειλές» first, each label on one line', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const row = await listRow(page, C);
  const { debt, credit } = await pillBoxes(row);
  expect(Math.round(credit.x)).toBe(Math.round(debt.x));
  expect(credit.y).toBeGreaterThanOrEqual(debt.y + debt.height);
  // a one-line pill is about 21 px high; a wrapped label would double it
  for (const b of [debt, credit]) expect(b.height).toBeLessThan(30);
});

test('101.7 — 1440 px, (c) with short names: the two pills share one line, «Οφειλές» first', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const row = await listRow(page, C);
  const { debt, credit } = await pillBoxes(row);
  expect(Math.round(credit.y)).toBe(Math.round(debt.y));
  expect(credit.x).toBeGreaterThan(debt.x + debt.width);
});

test('101.8 — 390 px: a building renamed to a long unbroken word: its line wraps inside the summary card, which follows the page column', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await signIn(page);
  const open = async () => {
    await page.goto(
      `el/${encodeURIComponent(REALM_NAME)}/owners/${encodeURIComponent(keyOf(L))}`
    );
    const card = page
      .locator('[data-cy=ownerDetailPage] div.p-5')
      .filter({ has: page.locator(':text-is("Πληρωμένα έξοδα ιδιοκτήτη")') });
    await expect(card).toHaveCount(1, { timeout: 60_000 });
    await expect(card.locator('[data-owner-building]')).toHaveCount(2);
    return card;
  };
  // the document is not compared: «Ιστορικό πληρωμών» prints the building's name too and widens the
  // page column on the live code as well
  await open();
  const renamed = await api.patch(`${GATEWAY}/api/v2/buildings/${ids.ahead}`, {
    headers: headers(),
    data: { name: LONG_NAME }
  });
  expect(renamed.status(), await renamed.text().catch(() => '')).toBe(200);
  const card = await open();
  const line = card
    .locator('[data-owner-building]')
    .filter({ hasText: 'Πιστωτικό υπόλοιπο' });
  await expect(line).toHaveCount(1);
  // the whole name, the label and the amount: nothing cut
  expect(clean(await line.innerText())).toBe(
    `${LONG_NAME} · Πιστωτικό υπόλοιπο: 50,00 €`
  );
  const [client, scroll] = await card.evaluate((e) => [
    e.clientWidth,
    e.scrollWidth
  ]);
  // it follows the page column, as the contact card beside it does: it never sets it
  const contact = page
    .locator('[data-cy=ownerDetailPage] div.p-5')
    .filter({ has: page.locator(':text-is("IBAN")') });
  await expect(contact).toHaveCount(1);
  expect(client).toBe(await contact.evaluate((e) => e.clientWidth));
  // nothing inside the card is wider than the card
  expect(scroll).toBeLessThanOrEqual(client);
  const cardBox = await card.boundingBox();
  const amount = await line.locator('.whitespace-nowrap').boundingBox();
  expect(amount!.x + amount!.width).toBeLessThanOrEqual(
    cardBox!.x + cardBox!.width
  );
});
