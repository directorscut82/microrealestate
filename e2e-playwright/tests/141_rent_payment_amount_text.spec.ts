/**
 * THE RENT PAYMENT WINDOW READS «1.200» AS ONE THOUSAND TWO HUNDRED (order NUMBERBOX-1).
 *
 * «Ποσό» of a new payment was <input type="number">: the browser rewrote what the landlord typed
 * before the window read it. «1.200» was recorded as 1,20 € (the browser's number 1.2), and
 * «1.2.3,45» as 1,23 € (the browser dropped the second dot). The box is a text box now, read as
 * the app's other amount boxes read a typed amount: «1.200» is 1.200,00 €, and a text that is
 * not an amount is refused with «Μη έγκυρη μορφή», nothing sent.
 *
 *   141.1  at 1280: the rents row's «Καταχώρηση πληρωμής»
 *   141.2  at 390: the dashboard's «Πληρωμή ενοικίου» (below 640 px the row hides that button)
 * Each: «1.200» typed key by key → the preview names 1.200,00 €, the stored payment is 1200, and
 * the row reads «Καταβολή 1.200,00 €»; then «1.2.3,45» → «Μη έγκυρη μορφή» under «Ποσό», no
 * request, nothing stored. Every payment recorded is removed again.
 * On the code before the order: 1.2 is stored for «1.200» (and 1.23 for «1.2.3,45»).
 *
 * A tenant of its own in the TEST organisation (ΤΒ-141-ΑΛΦΑ, rent 500), removed before and after.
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
  removeLedgerFixtures,
  rentRow,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { readRent } from './lib/mongoExec';
import { typeInto } from './lib/typing';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const CURRENT = monthRef(0);
const F = {
  tenant: 'ΤΒ-141-ΑΛΦΑ',
  property: 'ΤΒ-141-Διαμέρισμα',
  afm: '99900041'
};
const FIXTURES = { tenants: [F.tenant], properties: [F.property] };
const INVALID = 'Μη έγκυρη μορφή';

let seed: LeaseSeed;
let tenant: LedgerTenant;

// Not serial: 141.2 runs when 141.1 fails on the code before the order.
test.describe.configure({ timeout: 4 * 60_000 });

test.beforeAll(async () => {
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  tenant = await createLedgerTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.property,
    afmFirst8: F.afm,
    rent: 500,
    monthsBack: 0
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

const stored = () =>
  (readRent(F.tenant, CURRENT.term)?.payments || []).map((p) =>
    Number(p.amount)
  );

async function openWindow(page: Page, width: number) {
  await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
  await signIn(page);
  if (width < 640) {
    await page.goto(`el/${encodeURIComponent(seed.realmName)}/dashboard`);
    await page
      .getByRole('button', { name: 'Πληρωμή ενοικίου' })
      .first()
      .click();
    const dialog = page.locator('[role=dialog]');
    await expect(dialog).toBeVisible({ timeout: 60_000 });
    await dialog.getByRole('button', { name: 'Επιλέξτε ενοίκιο' }).click();
    await page.getByText(F.tenant, { exact: true }).last().click();
  } else {
    await openRents(page, seed.realmName, CURRENT, F.tenant);
    await rentRow(page, F.tenant)
      .getByRole('button', { name: 'Καταχώρηση πληρωμής' })
      .click();
    await expect(page.locator('[role=dialog]')).toBeVisible({
      timeout: 60_000
    });
  }
  await page.locator('[data-cy="addNewPayment"]').click();
  const box = page.locator('input[name="payments.0.amount"]');
  await expect(box).toBeVisible();
  return box;
}

const record = (page: Page) =>
  page
    .locator('[role=dialog]')
    .getByRole('button', { name: 'Εκτέλεση', exact: true })
    .click();

for (const [n, width] of [
  ['141.1', 1280],
  ['141.2', 390]
] as const) {
  test(`${n} — at ${width} px: «1.200» is recorded as 1.200,00 €, «1.2.3,45» is refused with «${INVALID}»`, async ({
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
      await clearMonth(api);

      // «1.200», key by key, as he types it
      let box = await openWindow(page, width);
      await typeInto(box, '1.200');
      // soft: on the code before the order the window goes on to record what it read
      await expect
        .soft(page.getByText('Προεπισκόπηση μετά την πληρωμή των 1.200,00 €'))
        .toBeVisible();
      const saved = page.waitForResponse(
        (r) =>
          r.request().method() === 'PATCH' &&
          r.url().includes('/rents/payment/')
      );
      await record(page);
      expect((await saved).status(), 'the payment saved').toBe(200);
      await expect.poll(stored, { timeout: 30_000 }).toEqual([1200]);
      await openRents(page, seed.realmName, CURRENT, F.tenant);
      await expect
        .poll(
          async () =>
            (await rentRow(page, F.tenant).innerText()).replace(/\s+/g, ' '),
          {
            timeout: 30_000
          }
        )
        .toMatch(/Καταβολή 1\.200,00 €/);
      await clearMonth(api);

      // «1.2.3,45»: refused, nothing sent, nothing stored, what he typed still in the box
      patches.length = 0;
      box = await openWindow(page, width);
      await typeInto(box, '1.2.3,45');
      await record(page);
      await expect(box.locator('xpath=following-sibling::p[1]')).toHaveText(
        INVALID
      );
      await expect(box).toHaveValue('1.2.3,45');
      await page.waitForTimeout(2000);
      expect(patches, 'no request for a refused text').toEqual([]);
      expect(stored(), 'nothing stored').toEqual([]);
      expect(errors, 'page errors').toEqual([]);
    } finally {
      await clearMonth(api).catch(() => {});
      await api.dispose();
    }
  });
}
