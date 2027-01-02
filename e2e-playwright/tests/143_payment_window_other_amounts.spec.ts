/**
 * THE PAYMENT WINDOW'S OTHER AMOUNT BOXES READ «1.200» AS ONE THOUSAND TWO HUNDRED (order NUMBERBOX-2).
 *
 * A new payment's «Έκπτωση» / «Έκτακτη χρέωση», a saved payment's boxes and the custom split's
 * lines were <input type="number">: the browser rewrote what the landlord typed. A saved payment
 * edited to «1.200» was stored as 1,20 €, a discount of «1.200,50» as 1.2005, and a custom line of
 * «1.200,50» made «Εκτέλεση» do nothing at all (the browser's step check, no word in Greek).
 * They are text boxes now, read as «Ποσό» is.
 *
 *   143.1 / 143.2  at 1280 (the rents row) and 390 (the dashboard's «Πληρωμή ενοικίου»):
 *     a saved payment of 100 edited to «1.200»            → stored 1200
 *     a payment of «1.500» with a custom line «1.200,50»   → the live line says 1.200,50 € of
 *                                                            1.500,00 €; stored in the allocation
 *     a payment of «100» with a discount of «1.200,50»     → stored discount 1200.5
 *     a discount of «1.2.3,45»                             → «Μη έγκυρη μορφή» under it, no request
 * On the code before the order: 1.2 stored; the custom split sends nothing; 1.2005 stored; a
 * request with 1.2345.
 *
 * A tenant of its own in the TEST organisation (ΤΒ-143-ΑΛΦΑ, rent 500, three months unpaid, so the
 * month carries 1.500 from before), removed before and after; every payment removed again.
 * Synthetic data only.
 */
import {
  APIRequestContext,
  expect,
  Page,
  request,
  test
} from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  openRents,
  payByApi,
  removeLedgerFixtures,
  rentRow,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { readRent } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const CURRENT = monthRef(0);
const F = {
  tenant: 'ΤΒ-143-ΑΛΦΑ',
  property: 'ΤΒ-143-Διαμέρισμα',
  afm: '99900043'
};
const FIXTURES = { tenants: [F.tenant], properties: [F.property] };
const INVALID = 'Μη έγκυρη μορφή';
// soft: on the code before the order each case goes on to the next, so that every one of them
// says what it stores there
const softExpect = expect.configure({ soft: true });

let seed: LeaseSeed;
let tenant: LedgerTenant;

// Not serial: 143.2 runs when 143.1 fails on the code before the order.
test.describe.configure({ timeout: 5 * 60_000 });

test.beforeAll(async () => {
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  tenant = await createLedgerTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.property,
    afmFirst8: F.afm,
    rent: 500,
    monthsBack: 3
  });
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

// The month's payments back to none, as the window does when its tiles are deleted.
async function clearMonth(api: APIRequestContext) {
  const r = await api.patch(
    `${GATEWAY}/api/v2/rents/payment/${tenant.tenantId}/${CURRENT.term}`,
    {
      headers: {
        Authorization: `Bearer ${seed.token}`,
        organizationid: seed.realmId
      },
      data: {
        _id: tenant.tenantId,
        month: CURRENT.month,
        year: CURRENT.year,
        payments: [],
        description: ''
      }
    }
  );
  expect(r.status(), 'the month cleared').toBe(200);
}

const payments = () => readRent(F.tenant, CURRENT.term)?.payments || [];

async function openWindow(page: Page, width: number) {
  await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
  await signIn(page);
  if (width < 640) {
    await page.goto(`el/${encodeURIComponent(seed.realmName)}/dashboard`);
    await page
      .getByRole('button', { name: 'Πληρωμή ενοικίου' })
      .first()
      .click();
    const dialog = page.locator('[role=dialog][vaul-drawer]');
    await expect(dialog).toBeVisible({ timeout: 60_000 });
    await dialog.getByRole('button', { name: 'Επιλέξτε ενοίκιο' }).click();
    await page.getByText(F.tenant, { exact: true }).last().click();
  } else {
    await openRents(page, seed.realmName, CURRENT, F.tenant);
    await rentRow(page, F.tenant)
      .getByRole('button', { name: 'Καταχώρηση πληρωμής' })
      .click();
  }
  const dialog = page.locator('[role=dialog][vaul-drawer]');
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  return dialog;
}
async function newPayment(page: Page, amount: string) {
  await page.locator('[data-cy="addNewPayment"]').click();
  const box = page.locator('input[name="payments.0.amount"]');
  await box.pressSequentially(amount);
  return box;
}
// the window's request and its answer; null when none came (on the code before the order the
// custom split sends nothing)
function savedOnce(page: Page) {
  return page
    .waitForResponse(
      (r) =>
        r.request().method() === 'PATCH' && r.url().includes('/rents/payment/'),
      { timeout: 20_000 }
    )
    .catch(() => null);
}
const record = (page: Page) =>
  page
    .locator('[role=dialog]')
    .getByRole('button', { name: 'Εκτέλεση', exact: true })
    .click();

for (const [n, width] of [
  ['143.1', 1280],
  ['143.2', 390]
] as const) {
  test(`${n} — at ${width} px: a saved payment, a custom line and a discount read «1.200» / «1.200,50»; «1.2.3,45» in a discount is refused`, async ({
    page
  }) => {
    test.skip(
      !serverAndBrowserAgreeOnTheMonth(),
      'the server and the browser are in different months (the first hours of a month)'
    );
    const errors: string[] = [];
    page.on('pageerror', (e) => {
      if (!/Minified React error #(418|423|425)/.test(e.message))
        errors.push(e.message);
    });
    const patches: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && r.url().includes('/rents/payment/'))
        patches.push(r.postData() || '');
    });
    const api = await request.newContext();
    try {
      // a saved payment of 100, edited to «1.200»
      await clearMonth(api);
      await payByApi(api, seed, tenant.tenantId, CURRENT, 100);
      let dialog = await openWindow(page, width);
      await page.locator('[data-cy="editSavedPayment-0"]').click();
      const tile = page.locator('[data-cy="savedPayment-0"]');
      const tileAmount = tile
        // the amount box, a text box here or the number box of the code before the order
        .locator('input[inputmode="decimal"], input[type="number"]')
        .first();
      await expect(tileAmount).toHaveValue('100');
      await tileAmount.fill('');
      await tileAmount.pressSequentially('1.200');
      await tile.getByRole('button', { name: 'Εφαρμογή αλλαγών' }).click();
      let saved = savedOnce(page);
      await record(page);
      expect.soft((await saved)?.status(), 'the edit saved').toBe(200);
      await softExpect
        .poll(() => payments().map((p) => p.amount), { timeout: 30_000 })
        .toEqual([1200]);
      await clearMonth(api);

      // «1.200,50» with a custom line of «1.200,50» (the month carries 1.500 from before)
      patches.length = 0;
      dialog = await openWindow(page, width);
      await newPayment(page, '1.200,50');
      await dialog.locator('[data-cy="allocMode-0-custom"]').click();
      const line = dialog.locator('[data-cy^="allocCustom-0-previousBalance"]');
      await line.pressSequentially('1.200,50');
      await expect
        .soft(dialog.getByText(/^Κατανεμήθηκε:/))
        .toHaveText('Κατανεμήθηκε: 1.200,50 € / 1.200,50 €');
      saved = savedOnce(page);
      await record(page);
      expect.soft((await saved)?.status(), 'the custom split saved').toBe(200);
      await softExpect
        .poll(
          () =>
            payments().map((p) => [
              p.amount,
              (p.allocation || []).map((a) => a.amount)
            ]),
          { timeout: 30_000 }
        )
        .toEqual([[1200.5, [1200.5]]]);
      softExpect(
        patches.map((b) =>
          JSON.parse(b).payments.map(
            (p: { amount: number; allocation?: { amount: number }[] }) => [
              p.amount,
              (p.allocation || []).map((a) => a.amount)
            ]
          )
        ),
        'what was sent'
      ).toEqual([[[1200.5, [1200.5]]]]);
      await clearMonth(api);

      // «100» with a discount of «1.200,50»
      dialog = await openWindow(page, width);
      await newPayment(page, '100');
      await dialog
        .getByRole('button', { name: 'Έκπτωση', exact: true })
        .click();
      await page
        .locator('[id="payments.0.promo"]')
        .pressSequentially('1.200,50');
      saved = savedOnce(page);
      await record(page);
      expect.soft((await saved)?.status(), 'the discount saved').toBe(200);
      await softExpect
        .poll(() => payments().map((p) => [p.amount, Number(p.promo)]), {
          timeout: 30_000
        })
        .toEqual([[100, 1200.5]]);
      await clearMonth(api);

      // a discount of «1.2.3,45»: refused, no request, nothing stored
      patches.length = 0;
      dialog = await openWindow(page, width);
      await newPayment(page, '100');
      await dialog
        .getByRole('button', { name: 'Έκπτωση', exact: true })
        .click();
      const promo = page.locator('[id="payments.0.promo"]');
      await promo.pressSequentially('1.2.3,45');
      await record(page);
      await expect(promo.locator('xpath=following-sibling::p[1]')).toHaveText(
        INVALID
      );
      await expect(promo).toHaveValue('1.2.3,45');
      expect(patches, 'no request for a refused discount').toEqual([]);
      expect(payments(), 'nothing stored').toEqual([]);
      expect(errors, 'page errors').toEqual([]);
    } finally {
      await clearMonth(api).catch(() => {});
      await api.dispose();
    }
  });
}
