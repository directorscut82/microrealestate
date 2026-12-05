/**
 * A WRITE-OFF AT TERMINATION IS THE SERVER'S OWN ENTRY, AND THE PAYMENT WINDOW LEAVES IT ALONE
 * (order T1b).
 *
 * The «Τερματισμός» window used to write the debt off from the browser, as the month's
 * «settlement discount», one payment request per month, and then terminate with another
 * request. A month's settlement discount is what every save in the payment window REPLACES,
 * so on a month that already held a discount or an extra charge the write-off either wiped
 * them (the lease ended owing the extra charge) or was merged into the payment's discount
 * (and from then on every save of that month in the payment window was refused: «Total
 * promo (350) cannot exceed rent grand total of 200»). Now the termination request carries
 * `writeOffUnpaid` and the server writes the debt off itself, as a discount line of its own
 * kind, in the same save.
 *
 * Two tenants of the test organisation, rent 500 €, a lease that began two months ago
 * (three months billed: 1.500 €):
 *
 *   · «part paid»   the first month paid 200 € with a discount of 100 € and an extra charge
 *                   of 50 € on the payment (250 € still owed). Terminated with the box
 *                   ticked: the month keeps the payment, the discount and the extra charge
 *                   and gets a write-off of 250 €; the lease ends owing nothing. Then, in
 *                   the PAYMENT WINDOW: the month is opened and saved unchanged (nothing is
 *                   refused, nothing changes), and a late payment of 100 € is recorded —
 *                   the write-off is still there and the month is in credit by 100 €.
 *   · «discounted»  the second month holds a month-level discount of 100 € and an extra
 *                   charge of 50 €, with their notes. Terminated with the box ticked: the
 *                   month keeps both, with their notes, and gets a write-off of 450 €; the
 *                   lease ends owing nothing (it used to end owing the 50 €).
 *
 * In both, the window sends ONE request, the termination, and no payment request.
 *
 * The months are the clock's, in the local calendar (the one the browser reads).
 * Self-cleaning: the tenants and the apartments are removed before and after the run (a
 * tenant that holds a write-off is taken out of the test organisation's database by id).
 */
import { expect, Page, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  createLedgerTenant,
  ledgerOf,
  monthRef,
  openRents,
  recordPayment,
  removeLedgerFixtures,
  rentRow,
  saveMonthByApi,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const RENT = 500;
const MONTHS_BACK = 2;
const FIRST = monthRef(-2);
const SECOND = monthRef(-1);
const CURRENT = monthRef(0);
const WRITE_OFF_NOTE =
  'Λογιστική διαγραφή οφειλής κατά τον τερματισμό μίσθωσης';

const PART_PAID = {
  tenant: 'E2E-WOFF84-PartPaid',
  apartment: 'E2E-WOFF84-Apt1'
};
const DISCOUNTED = {
  tenant: 'E2E-WOFF84-Discounted',
  apartment: 'E2E-WOFF84-Apt2'
};
const FIXTURES = {
  tenants: [PART_PAID.tenant, DISCOUNTED.tenant],
  properties: [PART_PAID.apartment, DISCOUNTED.apartment]
};

test.describe.configure({ timeout: 5 * 60_000 });

let seed: LeaseSeed;
const tenantIds: Record<string, string> = {};

const cents = (n: number) => Math.round(n * 100) / 100 + 0;
const pad2 = (n: number) => String(n).padStart(2, '0');
const today = () => {
  const d = new Date();
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
};
const GATEWAY = process.env.NAS_GATEWAY_URL as string;

/** The rows of a tenant's ledger exactly as the server returns them. */
async function rowsOf(tenantId: string) {
  const api = await request.newContext();
  const r = await api.get(`${GATEWAY}/api/v2/rents/tenant/${tenantId}`, {
    headers: {
      Authorization: `Bearer ${seed.token}`,
      organizationid: seed.realmId
    }
  });
  expect(r.status(), `ledger of ${tenantId}`).toBe(200);
  const body = await r.json();
  await api.dispose();
  return ((body.rents || []) as Array<Record<string, any>>).sort(
    (a, b) => Number(a.term) - Number(b.term)
  );
}

/** The window «Τερματισμός» of a tenant, the date of today typed in. */
async function openTerminateWindow(page: Page, tenantId: string) {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/tenants/${tenantId}`
  );
  await page.getByRole('button', { name: 'Τερματισμός' }).first().click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible();
  const now = new Date();
  await dialog
    .locator('#terminationDate')
    .fill(
      `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
    );
  return dialog;
}

/** Tick the write-off, press «Τερματισμός», and answer what the window sent. */
async function terminateWithWriteOff(page: Page, tenantId: string) {
  const dialog = await openTerminateWindow(page, tenantId);
  const offer = dialog
    .locator('label')
    .filter({ hasText: 'Διαγράψτε λογιστικά τα' });
  await expect(offer, 'the write-off offer').toHaveCount(1, {
    timeout: 30_000
  });
  await offer.locator('input[type=checkbox]').check();
  const sent: Array<{ url: string; body: any }> = [];
  page.on('request', (r) => {
    if (r.method() === 'PATCH') {
      let body: any = null;
      try {
        body = r.postDataJSON();
      } catch {
        body = null;
      }
      sent.push({ url: r.url(), body });
    }
  });
  const terminated = page.waitForResponse(
    (r) =>
      r.url().includes(`/api/v2/tenants/${tenantId}`) &&
      r.request().method() === 'PATCH',
    { timeout: 120_000 }
  );
  await dialog
    .getByRole('button', { name: 'Τερματισμός', exact: true })
    .click();
  const response = await terminated;
  expect(
    response.status(),
    `the termination is saved: ${await response.text().catch(() => '')}`
  ).toBe(200);
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  return sent;
}

test.beforeAll(async () => {
  test.setTimeout(4 * 60_000);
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

  const partPaid = await createLedgerTenant(api, seed, {
    tenantName: PART_PAID.tenant,
    propertyName: PART_PAID.apartment,
    afmFirst8: '99900007',
    rent: RENT,
    monthsBack: MONTHS_BACK
  });
  tenantIds.partPaid = partPaid.tenantId;
  // The first month: 200 € paid, with a discount of 100 € and an extra charge of 50 € on the payment.
  const paid = await saveMonthByApi(api, seed, partPaid.tenantId, FIRST, {
    payments: [
      {
        amount: 200,
        date: today(),
        type: 'cash',
        reference: 'E2E',
        promo: 100,
        notepromo: 'ΠΑΛΙΑ ΕΚΠΤΩΣΗ',
        extracharge: 50,
        noteextracharge: 'ΠΑΛΙΑ ΧΡΕΩΣΗ'
      }
    ]
  });
  expect(paid.status(), await paid.text().catch(() => '')).toBe(200);

  const discounted = await createLedgerTenant(api, seed, {
    tenantName: DISCOUNTED.tenant,
    propertyName: DISCOUNTED.apartment,
    afmFirst8: '99900008',
    rent: RENT,
    monthsBack: MONTHS_BACK
  });
  tenantIds.discounted = discounted.tenantId;
  // The second month: a month-level discount of 100 € and an extra charge of 50 €, with notes.
  const seeded = await saveMonthByApi(api, seed, discounted.tenantId, SECOND, {
    payments: [],
    promo: 100,
    notepromo: 'ΠΑΛΙΑ ΕΚΠΤΩΣΗ',
    extracharge: 50,
    noteextracharge: 'ΠΑΛΙΑ ΧΡΕΩΣΗ'
  });
  expect(seeded.status(), await seeded.text().catch(() => '')).toBe(200);
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

test('«part paid»: the write-off keeps the payment, its discount and its extra charge; the payment window saves the month unchanged and takes a late payment, and the write-off stays', async ({
  page
}) => {
  const tenantId = tenantIds.partPaid;
  const api = await request.newContext();
  const before = await ledgerOf(api, seed, tenantId);
  // 500 − 100 + 50 − 200 = 250 owed on the first month; the other two are 500 each
  expect(
    cents(before.months[0].totalToPay - before.months[0].payment),
    'owed on the first month'
  ).toBe(250);

  await signIn(page);
  const sent = await terminateWithWriteOff(page, tenantId);

  // ONE request, the termination, asking the server to write off; no payment request
  expect(
    sent.filter((s) => s.url.includes('/rents/payment/')),
    'payment requests'
  ).toEqual([]);
  const terminations = sent.filter((s) => s.url.includes('/tenants/'));
  expect(terminations, 'terminations').toHaveLength(1);
  expect(terminations[0].body?.writeOffUnpaid, 'the flag').toBe(true);

  // The ledger the server holds: the first month keeps what it held and gets 250 more
  const after = await ledgerOf(api, seed, tenantId);
  console.log(`[84] «part paid» after: ${JSON.stringify(after.months)}`);
  expect(after.terminated, 'the lease is ended').toBe(true);
  expect(
    after.months.map((m) => m.term),
    'the months that stay'
  ).toEqual([FIRST.term, SECOND.term, CURRENT.term]);
  expect(after.months[0].payment, 'the payment is untouched').toBe(200);
  expect(
    after.months[0].discount,
    'the discount of 100 and the write-off of 250'
  ).toBe(350);
  expect(
    after.months.map((m) => cents(m.totalToPay - m.payment)),
    'what each month still owes'
  ).toEqual([0, 0, 0]);
  const rows = await rowsOf(tenantId);
  expect(rows[0].extracharge, 'the extra charge is still on the month').toBe(
    50
  );
  expect(rows[0].notepromo, 'both notes are on the month').toContain(
    WRITE_OFF_NOTE
  );
  expect(rows[0].notepromo).toContain('ΠΑΛΙΑ ΕΚΠΤΩΣΗ');

  // The PAYMENT WINDOW, on the written-off month: saved unchanged (it used to be refused,
  // «Total promo (350) …»), nothing changes.
  await openRents(page, seed.realmName, FIRST, PART_PAID.tenant);
  await rentRow(page, PART_PAID.tenant)
    .getByRole('button', { name: 'Καταχώρηση πληρωμής' })
    .click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible();
  await dialog
    .locator('button')
    .filter({ hasText: /Εκτέλεση/ })
    .first()
    .click();
  await expect(dialog, 'the unchanged save closes the window').toBeHidden({
    timeout: 30_000
  });
  await expect(
    page.locator('[data-sonner-toast]', {
      hasText: /cannot exceed|δεν μπορεί/
    }),
    'no refusal'
  ).toHaveCount(0);
  expect(
    (await ledgerOf(api, seed, tenantId)).months,
    'nothing changed'
  ).toEqual(after.months);

  // The same request the window sends for it — the saved payment echoed back with the tenant
  // version — is accepted too.
  const row0 = rows[0];
  const echoed = await saveMonthByApi(api, seed, tenantId, FIRST, {
    __v: row0._tenantVersion ?? (await rowsOf(tenantId))[0]._tenantVersion,
    payments: row0.payments
  });
  expect(echoed.status(), await echoed.text().catch(() => '')).toBe(200);
  expect(
    (await ledgerOf(api, seed, tenantId)).months,
    'still nothing changed'
  ).toEqual(after.months);

  // A late payment of 100 € through the window
  await page.reload();
  await recordPayment(page, PART_PAID.tenant, 100);
  const late = await ledgerOf(api, seed, tenantId);
  await api.dispose();
  console.log(
    `[84] «part paid» after the late payment: ${JSON.stringify(late.months)}`
  );
  expect(late.months[0].payment, 'paid 200 + 100').toBe(300);
  expect(late.months[0].discount, 'the write-off is still there').toBe(350);
  expect(
    cents(late.months[0].newBalance),
    'the month is in credit by 100'
  ).toBe(100);
});

test('«discounted»: the month keeps its discount, its extra charge and their notes, gets a write-off of 450, and the lease ends owing nothing', async ({
  page
}) => {
  const tenantId = tenantIds.discounted;
  const api = await request.newContext();
  await signIn(page);
  const sent = await terminateWithWriteOff(page, tenantId);

  expect(
    sent.filter((s) => s.url.includes('/rents/payment/')),
    'payment requests'
  ).toEqual([]);
  expect(
    sent.filter((s) => s.url.includes('/tenants/')),
    'terminations'
  ).toHaveLength(1);

  const rows = await rowsOf(tenantId);
  await api.dispose();
  console.log(
    `[84] «discounted» rows after: ${JSON.stringify(
      rows.map((r) => ({
        term: r.term,
        promo: r.promo,
        extracharge: r.extracharge,
        totalToPay: r.totalToPay,
        newBalance: r.newBalance
      }))
    )}`
  );
  expect(rows.map((r) => Number(r.term))).toEqual([
    FIRST.term,
    SECOND.term,
    CURRENT.term
  ]);
  const second = rows[1];
  // 100 discount + 450 write-off, the 50 extra charge, and both notes
  expect(second.promo, 'discount and write-off together').toBe(550);
  expect(second.extracharge, 'the extra charge is still there').toBe(50);
  expect(second.notepromo).toContain('ΠΑΛΙΑ ΕΚΠΤΩΣΗ');
  expect(second.notepromo).toContain(WRITE_OFF_NOTE);
  expect(second.noteextracharge).toContain('ΠΑΛΙΑ ΧΡΕΩΣΗ');
  expect(
    rows.map((r) => cents(Number(r.totalToPay) - Number(r.payment))),
    'what each month still owes'
  ).toEqual([0, 0, 0]);
  expect(
    cents(Number(rows[rows.length - 1].newBalance)),
    'the lease ends owing nothing'
  ).toBe(0);
});
