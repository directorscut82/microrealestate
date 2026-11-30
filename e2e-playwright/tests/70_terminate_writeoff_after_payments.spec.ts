/**
 * ENDING A LEASE WITH «ΛΟΓΙΣΤΙΚΗ ΔΙΑΓΡΑΦΗ» WHEN THE TENANT HAS PAID PART OF WHAT WAS OWED.
 *
 * The «Τερματισμός» window shows what is still unpaid up to the termination date and
 * offers to write it off as a recorded discount. It used to work that out month by
 * month, each row on its own — and a row cannot tell that it was settled through a
 * payment recorded on ANOTHER month's page. Three tenants, rent 400 €, a lease that
 * began three months ago (four months billed = 1.600 €), each having paid differently:
 *
 *   · «catch-up»   800 € on the second month's page: the first two months are settled.
 *                  Really owed: 800 €. The window used to offer 1.200 €.
 *   · «part»       300 € on the second month's page.
 *                  Really owed: 1.300 €. The window used to offer 1.600 €.
 *   · «ahead»      1.200 € on the first month's page: three months are settled.
 *                  Really owed: 400 €. The window used to offer 1.200 €.
 *
 * Writing off more than is owed is not a rounding matter: since 2026-11 a write-off on
 * an older month reaches the months after it (spec 68), so the surplus came out the far
 * end as a credit the tenant had never paid — or the third write-off was refused and the
 * lease was left half written off and not terminated (both watched on the campaign
 * harness before this spec was written).
 *
 * What this spec pins, through the real window:
 *   · the amount offered is exactly what is really owed, and the months it names are
 *     the ones still unpaid when every payment settles the oldest month first;
 *   · after «Τερματισμός» the recorded discounts add up to that amount;
 *   · the last month of the lease owes NOTHING and is owed nothing: no debt, no credit.
 *
 * The tenant who paid nothing is spec 51 (T2).
 *
 * And three more, for what the window decides on its own (order T1a):
 *
 *   · «future date»  500 € a month, a lease that began three months ago, nothing paid,
 *                    ended three months AHEAD with the box ticked. Only the months that
 *                    have come are written off; the three months up to the termination
 *                    that are not due yet keep their bills, and the first line names the
 *                    months that have come — there is no «after the termination» line.
 *   · «refund above the deposit»
 *                    nothing paid, 1.600 € owed, and a deposit refund typed although no
 *                    deposit is held. Pressing «Τερματισμός» sends NOTHING (it used to
 *                    write the four months off first and only then be refused): the
 *                    toast says why, with both amounts, the ledger is as it was and the
 *                    lease runs. Once the refund is corrected the SAME window ends the
 *                    lease, each month written off exactly once.
 *   · «credit»       a tenant who paid every month and the current one 120 € too much:
 *                    the window says so, above the refund field, and says nothing when
 *                    the termination date is moved to a month that leaves no credit.
 *
 * The months are the clock's, in the local calendar (the one the browser reads), so
 * the spec reads the same on any day and across a year end.
 *
 * Self-cleaning: the tenants and the apartments are removed before and after the run.
 */
import { expect, Page, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  createLedgerTenant,
  LedgerMonth,
  ledgerOf,
  monthRef,
  parseEuro,
  payByApi,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const RENT = 400;
const MONTHS_BACK = 3;
const CURRENT = monthRef(0);

interface Shape {
  key: string;
  tenant: string;
  apartment: string;
  /** The one payment the tenant has made: on which month's page, and how much. */
  paidOn: number;
  paid: number;
  /** What is really owed up to today, and on how many months it sits (oldest paid first). */
  owed: number;
  unpaidMonths: number;
}

const SHAPES: Shape[] = [
  {
    key: 'catch-up',
    tenant: 'E2E-TERMPAY-CatchUp',
    apartment: 'E2E-TERMPAY-Apt1',
    paidOn: -2,
    paid: 800,
    owed: 800,
    unpaidMonths: 2
  },
  {
    key: 'part',
    tenant: 'E2E-TERMPAY-Part',
    apartment: 'E2E-TERMPAY-Apt2',
    paidOn: -2,
    paid: 300,
    owed: 1300,
    unpaidMonths: 4
  },
  {
    key: 'ahead',
    tenant: 'E2E-TERMPAY-Ahead',
    apartment: 'E2E-TERMPAY-Apt3',
    paidOn: -3,
    paid: 1200,
    owed: 400,
    unpaidMonths: 1
  }
];
const REFUSED = {
  tenant: 'E2E-TERMPAY-Refused',
  apartment: 'E2E-TERMPAY-Apt4',
  owed: RENT * (MONTHS_BACK + 1)
};
const FUTURE = {
  tenant: 'E2E-TERMPAY-Future',
  apartment: 'E2E-TERMPAY-Apt5',
  rent: 500,
  /** How many months after today the lease is ended. */
  ahead: 3
};
const CREDIT = {
  tenant: 'E2E-TERMPAY-Credit',
  apartment: 'E2E-TERMPAY-Apt6',
  /** What the current month was paid beyond what the tenant owed. */
  over: 120
};
const FIXTURES = {
  tenants: [
    ...SHAPES.map((s) => s.tenant),
    REFUSED.tenant,
    FUTURE.tenant,
    CREDIT.tenant
  ],
  properties: [
    ...SHAPES.map((s) => s.apartment),
    REFUSED.apartment,
    FUTURE.apartment,
    CREDIT.apartment
  ]
};

// The three tenants who paid are one story, told in order; every test after them stands on its own
// tenant, so that a red one on the deployed code does not hide the others (serial mode skips the rest).
test.describe.configure({ timeout: 5 * 60_000 });

let seed: LeaseSeed;
const tenantIds: Record<string, string> = {};

// `+ 0` only turns a rounded -0 into 0, which `toBe(0)` would otherwise refuse.
const cents = (n: number) => Math.round(n * 100) / 100 + 0;
const pad2 = (n: number) => String(n).padStart(2, '0');
/** «31/03/2027» → «2027-03-31», what a date input takes. */
const isoOf = (ddmmyyyy: string) => ddmmyyyy.split('/').reverse().join('-');

/** Everything billed up to this month minus everything paid: what the tenant really owes. */
function reallyOwed(months: LedgerMonth[]): number {
  const kept = months.filter((m) => m.term <= CURRENT.term);
  return cents(
    kept.reduce((sum, m) => sum + (m.totalToPay - m.balance) - m.payment, 0)
  );
}

async function openTerminateWindow(
  page: Page,
  tenantId: string,
  /** The termination date as a date input takes it; today when not given. */
  isoDate?: string
) {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/tenants/${tenantId}`
  );
  await page.getByRole('button', { name: 'Τερματισμός' }).first().click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible();
  const today = new Date();
  await dialog
    .locator('#terminationDate')
    .fill(
      isoDate ??
        `${today.getFullYear()}-${pad2(today.getMonth() + 1)}-${pad2(today.getDate())}`
    );
  return dialog;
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
  for (const [i, shape] of SHAPES.entries()) {
    const created = await createLedgerTenant(api, seed, {
      tenantName: shape.tenant,
      propertyName: shape.apartment,
      afmFirst8: `9990000${i + 4}`,
      rent: RENT,
      monthsBack: MONTHS_BACK
    });
    tenantIds[shape.key] = created.tenantId;
    await payByApi(
      api,
      seed,
      created.tenantId,
      monthRef(shape.paidOn),
      shape.paid
    );
  }
  const refused = await createLedgerTenant(api, seed, {
    tenantName: REFUSED.tenant,
    propertyName: REFUSED.apartment,
    afmFirst8: '99900000',
    rent: RENT,
    monthsBack: MONTHS_BACK
  });
  tenantIds.refused = refused.tenantId;
  const future = await createLedgerTenant(api, seed, {
    tenantName: FUTURE.tenant,
    propertyName: FUTURE.apartment,
    afmFirst8: '99900001',
    rent: FUTURE.rent,
    monthsBack: MONTHS_BACK
  });
  tenantIds.future = future.tenantId;
  // Every month paid, and the current one 120 € too much: a credit of 120 €.
  const credit = await createLedgerTenant(api, seed, {
    tenantName: CREDIT.tenant,
    propertyName: CREDIT.apartment,
    afmFirst8: '99900002',
    rent: RENT,
    monthsBack: MONTHS_BACK
  });
  tenantIds.credit = credit.tenantId;
  for (let back = MONTHS_BACK; back >= 1; back--) {
    await payByApi(api, seed, credit.tenantId, monthRef(-back), RENT);
  }
  await payByApi(api, seed, credit.tenantId, CURRENT, RENT + CREDIT.over);
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

test.describe('after payments', () => {
  test.describe.configure({ mode: 'serial' });
  for (const shape of SHAPES) {
    test(`«${shape.key}»: the window offers ${shape.owed} €, writes off exactly that, and the lease ends owing nothing`, async ({
      page
    }) => {
      const tenantId = tenantIds[shape.key];
      const api = await request.newContext();

      // The starting point, from the server: four months billed, one payment.
      const before = await ledgerOf(api, seed, tenantId);
      expect(
        reallyOwed(before.months),
        'really owed before, from the ledger'
      ).toBe(shape.owed);
      expect(before.terminated, 'the lease is running').toBe(false);

      await signIn(page);
      const dialog = await openTerminateWindow(page, tenantId);

      // What the window says is still unpaid up to the termination, and what it offers.
      const keptLine = dialog.getByText(/μέχρι τον τερματισμό —/);
      await expect(
        keptLine,
        'the «unpaid up to the termination» line'
      ).toHaveCount(1, { timeout: 30_000 });
      const keptText = (await keptLine.innerText()).replace(/\s+/g, ' ');
      const offer = dialog
        .locator('label')
        .filter({ hasText: 'Διαγράψτε λογιστικά τα' });
      await expect(offer, 'the write-off offer').toHaveCount(1);
      const offerText = (await offer.innerText()).replace(/\s+/g, ' ');
      console.log(`[70] «${shape.key}» window: ${keptText} | ${offerText}`);

      const kept = keptText.match(
        /^(\d+) μήν(?:ες μένουν ανεξόφλητοι|ας μένει ανεξόφλητος) μέχρι τον τερματισμό — ([\d.]+,\d{2})\s*€/
      );
      expect(
        kept,
        `the line reads as a count and an amount: «${keptText}»`
      ).toBeTruthy();
      expect(
        { months: Number(kept![1]), amount: parseEuro(kept![2]) },
        'unpaid up to the termination, as the window states it'
      ).toEqual({ months: shape.unpaidMonths, amount: shape.owed });
      const offered = offerText.match(
        /Διαγράψτε λογιστικά τα ([\d.]+,\d{2})\s*€/
      );
      expect(offered, `the offer names an amount: «${offerText}»`).toBeTruthy();
      expect(parseEuro(offered![1]), 'the amount offered for write-off').toBe(
        shape.owed
      );

      // Accept the write-off and end the lease.
      await offer.locator('input[type=checkbox]').check();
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

      // The ledger the server now holds.
      const after = await ledgerOf(api, seed, tenantId);
      await api.dispose();
      console.log(
        `[70] «${shape.key}» ledger after: ${JSON.stringify(after.months)}`
      );
      expect(after.terminated, 'the lease is ended').toBe(true);
      expect(
        after.months.filter((m) => m.term > CURRENT.term),
        'months after the termination are gone'
      ).toEqual([]);
      expect(
        cents(after.months.reduce((sum, m) => sum + m.discount, 0)),
        'the recorded write-offs add up to what was really owed'
      ).toBe(shape.owed);
      expect(
        after.months.filter((m) => m.discount > 0).length,
        'months that carry a write-off'
      ).toBe(shape.unpaidMonths);
      expect(
        cents(after.months.reduce((sum, m) => sum + m.payment, 0)),
        'what the tenant paid is untouched'
      ).toBe(shape.paid);
      // No clamp: a credit here would be money the tenant never paid.
      expect(
        cents(after.months[after.months.length - 1].newBalance),
        'the last month of the lease: nothing owed, nothing in credit'
      ).toBe(0);
      expect(reallyOwed(after.months), 'really owed after').toBe(0);
    });
  }
});

/** The one written-off month, `n` months after this one: its figures as the ledger holds them. */
const monthOf = (months: LedgerMonth[], offset: number) =>
  months.find((m) => m.term === monthRef(offset).term);

test('«future date»: only the months that have come are written off, the rest up to the termination keep their bills', async ({
  page
}) => {
  const tenantId = tenantIds.future;
  const api = await request.newContext();
  const comeMonths = MONTHS_BACK + 1;
  const owed = FUTURE.rent * comeMonths;
  const before = await ledgerOf(api, seed, tenantId);
  expect(reallyOwed(before.months), 'really owed before').toBe(owed);

  await signIn(page);
  const dialog = await openTerminateWindow(
    page,
    tenantId,
    isoOf(monthRef(FUTURE.ahead).lastDay)
  );

  // The first line names the months that have come, not the ones up to the termination…
  const keptLine = dialog.getByText(/μέχρι τον τερματισμό —/);
  await expect(keptLine, 'the «unpaid up to the termination» line').toHaveCount(
    1,
    { timeout: 30_000 }
  );
  const keptText = (await keptLine.innerText()).replace(/\s+/g, ' ');
  const kept = keptText.match(
    /^(\d+) μήν(?:ες μένουν ανεξόφλητοι|ας μένει ανεξόφλητος) μέχρι τον τερματισμό — ([\d.]+,\d{2})\s*€/
  );
  expect(
    kept,
    `the line reads as a count and an amount: «${keptText}»`
  ).toBeTruthy();
  expect(
    { months: Number(kept![1]), amount: parseEuro(kept![2]) },
    'unpaid up to the termination, as the window states it'
  ).toEqual({ months: comeMonths, amount: owed });
  // …and the months after the termination that have not come are no debt to delete
  await expect(
    dialog.getByText(/ΜΕΤΑ την ημερομηνία τερματισμού/),
    'the «after the termination» line'
  ).toHaveCount(0);
  const offer = dialog
    .locator('label')
    .filter({ hasText: 'Διαγράψτε λογιστικά τα' });
  await expect(offer, 'the write-off offer').toHaveCount(1);
  const offered = (await offer.innerText()).match(
    /Διαγράψτε λογιστικά τα ([\d.]+,\d{2})\s*€/
  );
  expect(parseEuro(offered![1]), 'the amount offered for write-off').toBe(owed);

  await offer.locator('input[type=checkbox]').check();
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

  const after = await ledgerOf(api, seed, tenantId);
  await api.dispose();
  console.log(
    `[70] «future date» ledger after: ${JSON.stringify(after.months)}`
  );
  expect(after.terminated, 'the lease is ended').toBe(true);
  const come = after.months.filter((m) => m.term <= CURRENT.term);
  const later = after.months.filter((m) => m.term > CURRENT.term);
  expect(
    come.map((m) => m.discount),
    'what each month that has come carries as a write-off'
  ).toEqual(come.map(() => FUTURE.rent));
  expect(
    cents(come[come.length - 1].newBalance),
    'the current month: nothing owed, nothing in credit'
  ).toBe(0);
  // The months up to the termination that are not due yet stay, unchanged…
  expect(
    later.map((m) => m.term),
    'the months after today that stay'
  ).toEqual([1, 2, 3].map((n) => monthRef(n).term));
  expect(
    later.map((m) => m.discount),
    'nothing is written off on them'
  ).toEqual([0, 0, 0]);
  expect(
    later.map((m) => cents(m.totalToPay - m.balance)),
    'they still bill their rent'
  ).toEqual([FUTURE.rent, FUTURE.rent, FUTURE.rent]);
  // …and what comes after the termination is gone
  expect(
    monthOf(after.months, FUTURE.ahead + 1),
    'the month after the termination'
  ).toBeUndefined();
});

test('«refund above the deposit»: nothing is sent, the toast says why, and the same window then ends the lease', async ({
  page
}) => {
  const tenantId = tenantIds.refused;
  const api = await request.newContext();
  const before = await ledgerOf(api, seed, tenantId);
  expect(reallyOwed(before.months), 'really owed before').toBe(REFUSED.owed);

  await signIn(page);
  const dialog = await openTerminateWindow(page, tenantId);
  const offer = dialog
    .locator('label')
    .filter({ hasText: 'Διαγράψτε λογιστικά τα' });
  await expect(offer, 'the write-off offer').toHaveCount(1, {
    timeout: 30_000
  });
  const box = offer.locator('input[type=checkbox]');
  await box.check();
  // No deposit is held on this lease, so any refund is more than the deposit.
  await dialog.locator('#guarantyPayback').fill('100');

  const patches: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'PATCH') patches.push(r.url());
  });
  const submit = dialog.getByRole('button', {
    name: 'Τερματισμός',
    exact: true
  });

  // First press: the window refuses by itself — nothing is written off, nothing is sent.
  await submit.click();
  const toast = page.locator('[data-sonner-toast]', {
    hasText:
      /Το ποσό επιστροφής εγγύησης \(100,00\s*€\) δεν μπορεί να ξεπερνά την εγγύηση \(0,00\s*€\)\./
  });
  await expect(toast, 'the toast with both amounts').toHaveCount(1, {
    timeout: 30_000
  });
  await page.waitForLoadState('networkidle');
  expect(patches, 'PATCH requests sent by the first press').toEqual([]);
  const refused = await ledgerOf(api, seed, tenantId);
  expect(refused.months, 'the ledger is as it was').toEqual(before.months);
  expect(refused.terminated, 'the lease runs').toBe(false);
  await expect(dialog, 'the window stays open').toBeVisible();
  await expect(box, 'the box stays ticked').toBeChecked();
  await expect(offer, 'the offer is the same').toHaveCount(1);

  // The landlord corrects the refund and presses again: the same window ends the lease.
  await dialog.locator('#guarantyPayback').fill('0');
  const answered = page.waitForResponse(
    (r) =>
      r.url().includes(`/api/v2/tenants/${tenantId}`) &&
      r.request().method() === 'PATCH',
    { timeout: 120_000 }
  );
  await submit.click();
  const second = await answered;
  expect(
    second.status(),
    `the second press ends the lease: ${await second.text().catch(() => '')}`
  ).toBe(200);
  await expect(dialog).toBeHidden({ timeout: 60_000 });

  // Each month that has come was written off once, and the termination came last.
  const writeOffs = patches.filter((u) => u.includes('/rents/payment/'));
  expect(writeOffs, 'one write-off per month').toHaveLength(MONTHS_BACK + 1);
  expect(new Set(writeOffs).size, 'no month twice').toBe(writeOffs.length);
  expect(
    patches.filter((u) => u.includes('/tenants/')),
    'one termination'
  ).toHaveLength(1);

  const after = await ledgerOf(api, seed, tenantId);
  await api.dispose();
  console.log(
    `[70] «refund above the deposit» ledger after: ${JSON.stringify(after.months)}`
  );
  expect(after.terminated, 'the lease is ended').toBe(true);
  // Each month written off once: four months of exactly its rent.
  expect(
    after.months.map((m) => m.discount),
    'what each month carries as a write-off'
  ).toEqual(after.months.map(() => RENT));
  expect(
    cents(after.months[after.months.length - 1].newBalance),
    'the last month of the lease: nothing owed, nothing in credit'
  ).toBe(0);
});

test('«credit»: the window says the tenant ends in credit, above the refund field, and only when he does', async ({
  page
}) => {
  const tenantId = tenantIds.credit;
  const api = await request.newContext();
  const before = await ledgerOf(api, seed, tenantId);
  await api.dispose();
  expect(
    cents(monthOf(before.months, 0)!.newBalance),
    'the current month ends in credit'
  ).toBe(CREDIT.over);

  await signIn(page);
  const dialog = await openTerminateWindow(page, tenantId);
  const patches: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'PATCH') patches.push(r.url());
  });
  const line = dialog.getByText(/πιστωτικό υπόλοιπο/);
  await expect(line, 'the credit line').toHaveCount(1, { timeout: 30_000 });
  const text = (await line.innerText()).replace(/\s+/g, ' ');
  console.log(`[70] «credit» window: ${text}`);
  expect(text).toMatch(
    /^Ο ενοικιαστής έχει πιστωτικό υπόλοιπο 120,00 €\. Λάβετέ το υπόψη στην επιστροφή της εγγύησης\.$/
  );

  // Above the refund field and below the date field
  const above = async (selector: string) =>
    (await dialog.locator(selector).boundingBox())!.y;
  const lineY = (await line.boundingBox())!.y;
  expect(
    await above('#terminationDate'),
    'the date field is above it'
  ).toBeLessThan(lineY);
  expect(lineY, 'it is above the refund field').toBeLessThan(
    await above('#guarantyPayback')
  );
  // Information only: the refund is not filled in for the landlord
  await expect(dialog.locator('#guarantyPayback')).toHaveValue('');

  // A date that leaves no credit (the end of last month: paid to the cent): no line
  await dialog.locator('#terminationDate').fill(isoOf(monthRef(-1).lastDay));
  await expect(line, 'the credit line for last month').toHaveCount(0);
  // and back
  await dialog.locator('#terminationDate').fill(isoOf(CURRENT.lastDay));
  await expect(line, 'the credit line again').toHaveCount(1);
  expect(patches, 'nothing is sent').toEqual([]);
});
