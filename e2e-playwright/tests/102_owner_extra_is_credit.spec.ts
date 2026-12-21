/**
 * WHAT AN OWNER PAYS ABOVE HIS CHARGES IS KEPT AS HIS CREDIT IN ONE BUILDING (order WIN).
 *
 * The payment window («Καταχώρηση πληρωμής ιδιοκτήτη») paid every listed line and dropped the rest:
 * 150 typed by an owner who owed 100 recorded 100 and said so, and an owner who owed nothing could not
 * open it. Now the window names the extra before «Εκτέλεση», asks an owner in two or more buildings
 * which building keeps it, and records the whole payment. Last month and this month are the LOCAL
 * calendar (last month may be of last year; the figures do not depend on it):
 *   (c) «Κτίριο ΑΛΦΑ»: this month 100, 100 paid, saved again at 50 → 50 ahead; «Κτίριο ΒΗΤΑ»: last month
 *       100 unpaid. 150 typed in «Αυτόματα».
 *   (b) one building: last month 100 paid; next month 30 to come. 60 typed.
 *   (s) one building, settled; (f) two buildings, settled. 40 typed.
 * Built with the requests the screens send, then driven and READ in Greek. TEST organisation only;
 * fixtures E2E-WIN-…, removed before and after.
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

const PREFIX = 'E2E-WIN-';
const person = (name: string, digits: string) => ({
  name: `${PREFIX}${name}`,
  taxId: makeValidGreekAFM(digits)
});
const W = person('Ιδιοκτήτης Ω', '99900021');
const B = person('Ιδιοκτήτης Β', '99900022');
const S = person('Ιδιοκτήτης Σ', '99900023');
const F = person('Ιδιοκτήτης Φ', '99900024');
type Owner = { name: string; taxId: string };
const keyOf = (o: Owner) => `n:${o.name.toLowerCase()}|${o.taxId}`;
const ALFA = `${PREFIX}Κτίριο ΑΛΦΑ`;
const BETA = `${PREFIX}Κτίριο ΒΗΤΑ`;

const PREV = monthRef(-1);
const THIS = monthRef(0);
const NEXT = monthRef(1);
const EXTRA_LINE = (amount: string) =>
  `${amount} χωρίς κατανομή σε γραμμή (καταγράφεται ως πίστωση)`;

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
async function makeBuilding(name: string, owner: Owner) {
  atak += 1;
  const address = { street1: 'ΟΔΟΣ ΓΑΜΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' };
  const property = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: headers(),
    data: {
      name: `${name}-Διαμέρισμα`,
      type: 'apartment',
      price: 0,
      surface: 50,
      address
    }
  });
  expect([200, 201]).toContain(property.status());
  const propertyId = (await property.json())._id as string;
  const building = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: headers(),
    data: { name, atakPrefix: `99920${atak}`, address }
  });
  expect([200, 201]).toContain(building.status());
  const buildingId = (await building.json())._id as string;
  const unit = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/units`,
    {
      headers: headers(),
      data: {
        atakNumber: `9992000000${atak}`,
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

/** «Μηνιαία Καταχώρηση» → «Αποθήκευση» of one month */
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
/** his page, as the api answers it */
async function ownerOf(o: Owner) {
  const r = await api.get(
    `${GATEWAY}/api/v2/owners/${encodeURIComponent(keyOf(o))}`,
    { headers: headers() }
  );
  expect(r.status()).toBe(200);
  return r.json();
}
/** «Συγκεκριμένη χρέωση»: `amount` on his line of `term` in the building */
async function payOn(o: Owner, fx: Fx, term: number, amount: number) {
  const line = (
    (await ownerOf(o)).charges as Array<{
      term: number;
      buildingId: string;
      ownerExpenseId: string;
    }>
  ).find((c) => c.term === term && c.buildingId === fx.buildingId)!;
  const paid = await api.post(
    `${GATEWAY}/api/v2/owners/${encodeURIComponent(keyOf(o))}/payment`,
    {
      headers: headers(),
      data: {
        payment: {
          date: THIS.day(1),
          amount,
          type: 'transfer',
          reference: '',
          description: 'E2E-WIN',
          txnId: `E2E-WIN-${Date.now()}-${term}-${fx.buildingId.slice(-4)}`,
          allocation: [{ ownerExpenseId: line.ownerExpenseId, amount }]
        }
      }
    }
  );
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
  const alfa = await makeBuilding(ALFA, W);
  const beta = await makeBuilding(BETA, W);
  ids.alfa = alfa.buildingId;
  await saveMonth(alfa, THIS.term, 100);
  await payOn(W, alfa, THIS.term, 100);
  await saveMonth(alfa, THIS.term, 50);
  await saveMonth(beta, PREV.term, 100);
  // (b)
  const one = await makeBuilding(`${PREFIX}Κτίριο Β`, B);
  ids.one = one.buildingId;
  await saveMonth(one, PREV.term, 100);
  await payOn(B, one, PREV.term, 100);
  await saveMonth(one, NEXT.term, 30);
  // (s)
  const s = await makeBuilding(`${PREFIX}Κτίριο Σ`, S);
  ids.s = s.buildingId;
  await saveMonth(s, PREV.term, 100);
  await payOn(S, s, PREV.term, 100);
  // (f)
  const f1 = await makeBuilding(`${PREFIX}Κτίριο Φ1`, F);
  await makeBuilding(`${PREFIX}Κτίριο Φ2`, F);
  await saveMonth(f1, PREV.term, 100);
  await payOn(F, f1, PREV.term, 100);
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

/** the requests «Εκτέλεση» sends and their answers' statuses */
function watchPayments(page: Page) {
  const sent: Array<{
    body: { payment: Record<string, unknown> };
    status?: number;
  }> = [];
  page.on('request', (q) => {
    if (
      q.method() === 'POST' &&
      /\/owners\/[^/]+\/payment$/.test(new URL(q.url()).pathname)
    )
      sent.push({ body: q.postDataJSON() });
  });
  page.on('response', (r) => {
    if (
      r.request().method() === 'POST' &&
      /\/owners\/[^/]+\/payment$/.test(new URL(r.url()).pathname)
    ) {
      const s = sent.find((x) => x.status === undefined);
      if (s) s.status = r.status();
    }
  });
  return sent;
}
/** his page, the window opened, one draft with `amount` typed and a reference */
async function openWindow(
  page: Page,
  o: Owner,
  amount: number,
  reference: string
) {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(REALM_NAME)}/owners/${encodeURIComponent(keyOf(o))}`
  );
  const open = page.getByRole('button', {
    name: 'Καταχώρηση πληρωμής ιδιοκτήτη'
  });
  await expect(open).toBeEnabled({ timeout: 60_000 });
  await open.click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Προσθήκη καταβολής' }).click();
  await dialog.locator('[id="ownerPay.0.amount"]').fill(String(amount));
  await dialog.locator('[id="ownerPay.0.reference"]').fill(reference);
  return dialog;
}
const buildingSelect = (page: Page) =>
  page
    .getByRole('dialog')
    .locator('div.space-y-1')
    .filter({ has: page.locator('label:text-is("Κτίριο")') });
const toasts = (page: Page) => page.locator('[data-sonner-toast]');

test('102.1 — (c), 150 in «Αυτόματα»: 50,00 € χωρίς κατανομή, «Κτίριο» asked; ΑΛΦΑ keeps it; the list, his page; typed again: recognised', async ({
  page
}) => {
  const sent = watchPayments(page);
  const dialog = await openWindow(page, W, 150, 'E2E-WIN-150');
  // the top line: ΑΛΦΑ's credit, as on his page
  await expect(dialog.locator('[data-owner-building]')).toHaveCount(1);
  expect(clean(await dialog.locator('[data-owner-building]').innerText())).toBe(
    `${ALFA} · Πιστωτικό υπόλοιπο: 50,00 €`
  );
  await expect(dialog.locator('[data-owner-extra]')).toHaveCount(1);
  expect(clean(await dialog.locator('[data-owner-extra]').innerText())).toBe(
    EXTRA_LINE('50,00 €')
  );
  const select = buildingSelect(page);
  await expect(select).toHaveCount(1);
  await expect(select.getByRole('combobox')).toHaveText('Επιλέξτε κτίριο');
  // «Εκτέλεση» with no building: refused, nothing sent
  await dialog.getByRole('button', { name: 'Εκτέλεση' }).click();
  await expect(toasts(page).filter({ hasText: 'Επιλέξτε κτίριο' })).toHaveCount(
    1
  );
  expect(sent).toHaveLength(0);
  // the options: his two buildings, by name
  await select.getByRole('combobox').click();
  const options = page.getByRole('option');
  await expect(options).toHaveCount(2);
  expect((await options.allInnerTexts()).map(clean)).toEqual([ALFA, BETA]);
  await page.getByRole('option', { name: ALFA }).click();
  await expect(select.getByRole('combobox')).toHaveText(ALFA);
  await dialog.getByRole('button', { name: 'Εκτέλεση' }).click();
  await expect(
    toasts(page).filter({ hasText: 'Καταγράφηκε καταβολή 150,00 €' })
  ).toHaveCount(1, { timeout: 30_000 });
  expect(sent).toHaveLength(1);
  expect(sent[0].status).toBe(200);
  expect([
    sent[0].body.payment.amount,
    sent[0].body.payment.allocation,
    sent[0].body.payment.creditBuildingId
  ]).toEqual([150, undefined, ids.alfa]);

  // «Ιδιοκτήτες», his row through the search box: 250 / 150, ONE pill «Πιστωτικό υπόλοιπο: 100,00 €»
  await page.goto(`el/${encodeURIComponent(REALM_NAME)}/owners`);
  const search = page.getByPlaceholder('Αναζήτηση');
  await expect(search).toBeVisible({ timeout: 60_000 });
  await search.fill(W.name);
  const row = page
    .getByRole('row')
    .filter({ has: page.locator(`:text-is("${W.name}")`) });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  const pills = row.locator('[data-owner-state]');
  await expect(pills).toHaveCount(1);
  expect(clean(await pills.innerText())).toBe('Πιστωτικό υπόλοιπο: 100,00 €');
  expect(
    (
      (await row.locator('td').nth(-2).innerText()).match(/\d[\d.]*,\d{2}/g) ||
      []
    ).map(parseEuro)
  ).toEqual([250, 150]);

  // his page: the credit line of this month and the payment in «Ιστορικό πληρωμών»
  await page.goto(
    `el/${encodeURIComponent(REALM_NAME)}/owners/${encodeURIComponent(keyOf(W))}`
  );
  const root = page.locator('[data-cy=ownerDetailPage]');
  const credit = root.locator('div.flex-wrap').filter({
    has: page.locator('span.break-words', { hasText: 'Πίστωση από καταβολή' })
  });
  await expect(credit).toHaveCount(1, { timeout: 60_000 });
  // the label, its unit after it, then «—» (nothing charged) and «Εξοφλημένο»
  expect(clean(await credit.locator('span.break-words').innerText())).toMatch(
    /^Λοιπά \(Πίστωση από καταβολή\) — Όροφος 1 — ΚΕΝΟ — \d+$/
  );
  expect(clean(await credit.locator('span.ml-auto').innerText())).toBe(
    '— Εξοφλημένο'
  );
  const history = root
    .locator('div.text-xs')
    .filter({ hasText: 'E2E-WIN-150' });
  await expect(history).toHaveCount(2);
  expect(
    (await history.allInnerTexts())
      .map((t) => parseEuro((t.match(/\d[\d.]*,\d{2}/g) || []).pop() || ''))
      .sort((a, b) => a - b)
  ).toEqual([50, 100]);
  // the api: 100 on ΒΗΤΑ's line, one credit row of 50 in ΑΛΦΑ
  const after = await ownerOf(W);
  const credits = (
    after.charges as Array<{
      source: string;
      buildingId: string;
      term: number;
      paidAmount: number;
    }>
  ).filter((c) => c.source === 'credit');
  expect(credits.map((c) => [c.buildingId, c.term, c.paidAmount])).toEqual([
    [ids.alfa, THIS.term, 50]
  ]);
  expect([after.totalOutstanding, after.totalCredit]).toEqual([0, 100]);

  // the same 150 typed again: recognised, nothing written
  const again = await openWindow(page, W, 150, 'E2E-WIN-150');
  await buildingSelect(page).getByRole('combobox').click();
  await page.getByRole('option', { name: ALFA }).click();
  await again.getByRole('button', { name: 'Εκτέλεση' }).click();
  await expect(
    toasts(page).filter({
      hasText: 'Αυτή ακριβώς η καταβολή έχει ήδη καταγραφεί'
    })
  ).toHaveCount(1, { timeout: 30_000 });
  expect(sent).toHaveLength(2);
  expect(sent[1].status).toBe(200);
  const same = await ownerOf(W);
  expect([same.totalPaid, same.totalCredit]).toEqual([after.totalPaid, 100]);
});

test('102.2 — (b), one building, 60 against 30 to come: 30,00 € χωρίς κατανομή, no «Κτίριο»; 30 on next month, 30 his credit', async ({
  page
}) => {
  const sent = watchPayments(page);
  const dialog = await openWindow(page, B, 60, 'E2E-WIN-60');
  expect(clean(await dialog.locator('[data-owner-extra]').innerText())).toBe(
    EXTRA_LINE('30,00 €')
  );
  await expect(buildingSelect(page)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Εκτέλεση' }).click();
  await expect(
    toasts(page).filter({ hasText: 'Καταγράφηκε καταβολή 60,00 €' })
  ).toHaveCount(1, { timeout: 30_000 });
  expect(
    sent.map((s) => [
      s.status,
      s.body.payment.amount,
      s.body.payment.creditBuildingId
    ])
  ).toEqual([[200, 60, undefined]]);
  const after = await ownerOf(B);
  const lines = (
    after.charges as Array<{
      source: string;
      buildingId: string;
      term: number;
      paidAmount: number;
    }>
  )
    .filter((c) => c.term >= THIS.term)
    .map((c) => [c.source, c.term, c.paidAmount])
    .sort();
  expect(lines).toEqual(
    [
      ['credit', THIS.term, 30],
      ['expense', NEXT.term, 30]
    ].sort()
  );
});

test('102.3 — an owner who owes NOTHING: the button opens; 40 typed reads 40,00 €; one building: his credit; two: «Κτίριο» asked', async ({
  page
}) => {
  const sent = watchPayments(page);
  const dialog = await openWindow(page, S, 40, 'E2E-WIN-40');
  await expect(
    dialog.getByText('Δεν υπάρχουν εκκρεμείς χρεώσεις ιδιοκτήτη.')
  ).toHaveCount(1);
  expect(clean(await dialog.locator('[data-owner-extra]').innerText())).toBe(
    EXTRA_LINE('40,00 €')
  );
  await expect(buildingSelect(page)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Εκτέλεση' }).click();
  await expect(
    toasts(page).filter({ hasText: 'Καταγράφηκε καταβολή 40,00 €' })
  ).toHaveCount(1, { timeout: 30_000 });
  expect(sent.map((s) => s.status)).toEqual([200]);
  expect((await ownerOf(S)).totalCredit).toBe(40);
  // two buildings, settled: the select
  const two = await openWindow(page, F, 40, 'E2E-WIN-40F');
  expect(clean(await two.locator('[data-owner-extra]').innerText())).toBe(
    EXTRA_LINE('40,00 €')
  );
  await expect(buildingSelect(page)).toHaveCount(1);
  await expect(buildingSelect(page).getByRole('combobox')).toHaveText(
    'Επιλέξτε κτίριο'
  );
});
