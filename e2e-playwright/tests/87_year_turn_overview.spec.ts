/**
 * «ΕΠΙΣΚΟΠΗΣΗ» SAYS WHAT IS OWED TODAY WHEN THE YEAR TURNS (order F2O).
 *
 * The overview summed the months of the year viewed, the ones that have not come included, and
 * nothing of earlier years; its list «Ληξιπρόθεσμες οφειλές ανά ενοικιαστή» held each tenant's
 * latest month only. «Unpaid» is what is owed TODAY, as «Ενοίκια» shows it: every month that has
 * come and is not paid, the months of earlier years included.
 *
 * ONE tenant, rent 2.500 €, a lease of twelve months that began in JULY OF THE PREVIOUS YEAR,
 * nothing paid (a standalone tenant: no building, so the estimate of the remaining months does
 * not move). Whatever the clock, six of his months are in the previous year and the rest up to
 * the current month in this one:
 *   · the view of THIS year: the list holds his whole debt (every month that has come), and
 *     «Έσοδα» «(εκτίμηση υπόλοιπων μηνών)» is higher by exactly that;
 *   · the view of the year BEFORE: the list holds the six months of that year, up to December.
 *
 * Every figure is read before and after, so what the other fixtures of the organisation hold
 * does not matter. Read on the Greek screen (`el`), not only from the API.
 * Self-cleaning: the tenant and the apartment are removed before and after the run.
 */
import { expect, request, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  createLedgerTenant,
  monthRef,
  parseEuro,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const RENT = 2500;
const NOW = monthRef(0);
const THIS_YEAR = NOW.year;
const LAST_YEAR = THIS_YEAR - 1;
// July of the previous year is MONTHS_BACK months ago; the lease runs twelve months from there
const MONTHS_BACK = NOW.month + 5;
// the months of the lease that have come: July … December of last year, January … now
const MONTHS_OWED = Math.min(NOW.month + 6, 12);
const MONTHS_OWED_LAST_YEAR = 6;
const F = { tenant: 'E2E87-YearTurn', apartment: 'E2E87-YearTurn-Apt' };
const FIXTURES = { tenants: [F.tenant], properties: [F.apartment] };

test.describe.configure({ timeout: 5 * 60_000 });

let seed: LeaseSeed;
let api: APIRequestContext;

const enc = encodeURIComponent;
const cents = (n: number) => Math.round(n * 100) / 100 + 0;
const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});

type Overview = {
  totals: { incomeOwed: number; projection: { incomeEstimate: number } };
};

async function overviewOf(year: number): Promise<Overview> {
  const r = await api.get(`${GATEWAY}/api/v2/dashboard/overview/${year}`, {
    headers: auth()
  });
  expect(r.status(), `GET overview ${year}`).toBe(200);
  return r.json();
}

/** What «Ετήσια προβολή» prints in «Έσοδα» under «(εκτίμηση υπόλοιπων μηνών)». */
async function estimateCell(page: Page): Promise<number> {
  const cell = page
    .locator('table', {
      has: page.locator('th', { hasText: 'εκτίμηση υπόλοιπων μηνών' })
    })
    .locator('tr', { has: page.locator('td:text-is("Έσοδα")') })
    .locator('td')
    .nth(2);
  await expect(cell, 'the projection table of «Ετήσια προβολή»').toHaveCount(
    1,
    {
      timeout: 60_000
    }
  );
  return parseEuro(await cell.innerText());
}

/** The tenant's line under «Ληξιπρόθεσμες οφειλές ανά ενοικιαστή»: the amount printed on it. */
function arrearsLine(page: Page) {
  return page
    .locator('div.my-2')
    .filter({ has: page.locator(`span:text-is("${F.tenant}")`) })
    .locator('span.w-20');
}

async function openOverview(page: Page, year: number) {
  await page.goto(`el/${enc(seed.realmName)}/overview/${year}`);
  await expect(
    page.getByText('Ληξιπρόθεσμες οφειλές ανά ενοικιαστή').first(),
    'the overview page'
  ).toBeVisible({ timeout: 60_000 });
}

let before: { thisYear: Overview; lastYear: Overview };

test.beforeAll(async () => {
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
  if (!process.env.TEST_EMAIL || !process.env.TEST_PASSWORD) {
    throw new Error(
      'Missing TEST_EMAIL/TEST_PASSWORD. Expected .secrets/cypress-test-account.'
    );
  }
  api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  before = {
    thisYear: await overviewOf(THIS_YEAR),
    lastYear: await overviewOf(LAST_YEAR)
  };
  await createLedgerTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.apartment,
    afmFirst8: '99900087',
    rent: RENT,
    monthsBack: MONTHS_BACK
  });
});

test.afterAll(async () => {
  if (api) {
    await removeLedgerFixtures(api, seed, FIXTURES);
    await api.dispose();
  }
});

test('87.1 — months unpaid in the previous year are owed in the new one: the list and «Έσοδα» say so', async ({
  page
}) => {
  const after = await overviewOf(THIS_YEAR);
  expect(
    cents(after.totals.incomeOwed - before.thisYear.totals.incomeOwed),
    'totals.incomeOwed: every month that has come, of both years'
  ).toBe(RENT * MONTHS_OWED);
  // a standalone tenant is not in the estimate of the months to come
  expect(
    cents(
      after.totals.projection.incomeEstimate -
        before.thisYear.totals.projection.incomeEstimate
    ),
    'the estimate of the months to come'
  ).toBe(0);

  await signIn(page);
  await openOverview(page, THIS_YEAR);
  // his line is his WHOLE debt, not the latest month's 2.500 €
  await expect(
    arrearsLine(page),
    'his line under «Ληξιπρόθεσμες οφειλές ανά ενοικιαστή»'
  ).toHaveCount(1, { timeout: 60_000 });
  expect(
    parseEuro(await arrearsLine(page).innerText()),
    'the amount on his line'
  ).toBe(RENT * MONTHS_OWED);
  // «Έσοδα · (εκτίμηση υπόλοιπων μηνών)» = the estimate of the months to come, alone: what is owed
  // is in the first column (this year's months) and on the line of the earlier years
  expect(
    await estimateCell(page),
    '«Έσοδα», «(εκτίμηση υπόλοιπων μηνών)»'
  ).toBe(cents(after.totals.projection.incomeEstimate));
});

test('87.2 — the view of the year before ends in December: six months, not the latest one', async ({
  page
}) => {
  const after = await overviewOf(LAST_YEAR);
  expect(
    cents(after.totals.incomeOwed - before.lastYear.totals.incomeOwed),
    'totals.incomeOwed of the year before'
  ).toBe(RENT * MONTHS_OWED_LAST_YEAR);

  await signIn(page);
  await openOverview(page, LAST_YEAR);
  await expect(arrearsLine(page), 'his line').toHaveCount(1, {
    timeout: 60_000
  });
  expect(parseEuro(await arrearsLine(page).innerText())).toBe(
    RENT * MONTHS_OWED_LAST_YEAR
  );
});
