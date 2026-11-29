/**
 * THE YEAR LINE OF THE HISTORY WINDOW AND THE HOVER OVER «ΠΡΟΗΓΟΥΜΕΝΟ ΥΠΟΛΟΙΠΟ» ADD UP.
 *
 * Every month of a tenant's ledger holds a RUNNING total: its own bill plus what the
 * months before it left unpaid. Two places added those running totals to each other:
 *   · the history window («Ιστορικό» → «Πρόγραμμα ενοικίων»), the line under each year:
 *     rent 500 for four months, nothing paid, read «Οφειλές: 5.000,00 €» (500 + 1.000 +
 *     1.500 + 2.000). He owes 2.000,00 €;
 *   · the hover over «Προηγούμενο υπόλοιπο» on the rents page listed each earlier month's
 *     running balance (500 / 1.000 / 1.500) under «Μεταφερόμενο 1.500,00 €».
 *
 * ONE tenant, rent 500 €, a lease that began three months before the current month, so
 * four months (the current one included), nothing paid:
 *   (1) the history window's line for the year reads «Οφειλές: 2.000,00 €» — per
 *       calendar year when the four months straddle a new year: each year owes what ITS
 *       last month that has come leaves unpaid. A year that has not begun has no figures;
 *   (2) the hover on the current month lists three lines of 500,00 € and
 *       «Μεταφερόμενο 1.500,00 €».
 *
 * The months come from the clock, in the LOCAL calendar the pages navigate by. Self-cleaning:
 * the tenant and the apartment are removed before and after the run, and the run fails if
 * one is left.
 */
import { expect, Page, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  createLedgerTenant,
  monthRef,
  openRents,
  removeLedgerFixtures,
  rentRow,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const RENT = 500;
const F = {
  tenant: 'E2E-HISTADD-Tenant',
  apartment: 'E2E-HISTADD-Apt'
};
const FIXTURES = { tenants: [F.tenant], properties: [F.apartment] };

// Three months before this one, and this one: four months, all of them come.
const COME = [monthRef(-3), monthRef(-2), monthRef(-1), monthRef(0)];
const CURRENT = monthRef(0);
// The lease runs twelve months from its first (createLedgerTenant), so the history
// window also lists the months to come, and the years they fall in.
const LEASE_MONTHS = Array.from({ length: 12 }, (_, i) => monthRef(-3 + i));
const LEASE_YEARS = [...new Set(LEASE_MONTHS.map((m) => m.year))];

// moment's Greek short months, as «MMM YYYY» prints them in the hover.
const EL_SHORT = [
  'Ιαν',
  'Φεβ',
  'Μαρ',
  'Απρ',
  'Μαϊ',
  'Ιουν',
  'Ιουλ',
  'Αυγ',
  'Σεπ',
  'Οκτ',
  'Νοε',
  'Δεκ'
];

test.describe.configure({ timeout: 5 * 60_000 });

let seed: LeaseSeed;

const enc = encodeURIComponent;

/** 2000 → «2.000,00 €», the way the Greek pages print money. */
function euro(n: number): string {
  const [whole, cents] = n.toFixed(2).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${cents} €`;
}

/** The text of an element as the landlord reads it: one line, one kind of space. */
const readable = (text: string) =>
  text
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** The names of this spec's fixtures that the realm still has (archived tenants included). */
async function leftOver(): Promise<string[]> {
  const api = await request.newContext();
  const headers = {
    Authorization: `Bearer ${seed.token}`,
    organizationid: seed.realmId
  };
  const left: string[] = [];
  for (const [resource, names] of [
    ['tenants?includeArchived=true', FIXTURES.tenants],
    ['properties', FIXTURES.properties]
  ] as const) {
    const r = await api.get(`${GATEWAY}/api/v2/${resource}`, { headers });
    expect(r.status(), `list ${resource}`).toBe(200);
    const body = await r.json();
    const rows = (Array.isArray(body) ? body : body.items || []) as Array<{
      name: string;
    }>;
    left.push(...rows.filter((x) => names.includes(x.name)).map((x) => x.name));
  }
  await api.dispose();
  return left;
}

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
  await createLedgerTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.apartment,
    afmFirst8: '99900082',
    rent: RENT,
    monthsBack: COME.length - 1
  });
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
  expect(await leftOver(), 'fixtures left in the realm').toEqual([]);
});

async function openCurrentRents(page: Page): Promise<void> {
  await signIn(page);
  await openRents(page, seed.realmName, CURRENT, F.tenant);
  await expect(
    rentRow(page, F.tenant),
    `the row of ${F.tenant} on ${CURRENT.ym}`
  ).toHaveCount(1, { timeout: 60_000 });
}

test('the history window: each year owes what its last month that has come leaves unpaid', async ({
  page
}) => {
  await openCurrentRents(page);
  await rentRow(page, F.tenant)
    .getByRole('button', { name: 'Ιστορικό', exact: true })
    .click();
  const window = page.getByRole('dialog');
  await expect(window.getByText(F.tenant, { exact: true })).toBeVisible({
    timeout: 60_000
  });

  for (const year of LEASE_YEARS) {
    const header = window.getByRole('button', {
      name: new RegExp(`^${year}\\b`)
    });
    await expect(header, `the line of ${year}`).toHaveCount(1);
    // Owed by the end of the year's last month that has come: 500 for each month since
    // the lease began, up to and including it. Nothing was paid.
    const cameInYear = COME.filter((m) => m.year === year);
    const expected = cameInYear.length
      ? `${year} Εισπραχθέντα: ${euro(0)} Οφειλές: ${euro(
          RENT * (COME.indexOf(cameInYear[cameInYear.length - 1]) + 1)
        )}`
      : // a year that has not begun has no figures
        `${year}`;
    await expect
      .poll(async () => readable(await header.innerText()), {
        message: `the line of ${year}`,
        timeout: 30_000
      })
      .toBe(expected);
  }
});

test('the hover over «Προηγούμενο υπόλοιπο»: what each earlier month added, adding up to «Μεταφερόμενο»', async ({
  page
}) => {
  await openCurrentRents(page);
  const trigger = rentRow(page, F.tenant)
    .locator('div.cursor-default')
    .filter({ hasText: 'Προηγούμενο υπόλοιπο' });
  await expect(trigger, '«Προηγούμενο υπόλοιπο» of the row').toHaveCount(1);
  await trigger.hover();
  const box = page.locator('[role=tooltip]').first();
  await expect(box, 'the hover box').toBeVisible({ timeout: 15_000 });

  const lines = await box
    .locator('div.flex.justify-between')
    .evaluateAll((els) => els.map((el) => (el as HTMLElement).innerText || ''));
  const prior = COME.slice(0, -1);
  expect(lines.map(readable)).toEqual([
    ...prior.map((m) => `${EL_SHORT[m.month - 1]} ${m.year} ${euro(RENT)}`),
    `Μεταφερόμενο ${euro(RENT * prior.length)}`
  ]);
});
