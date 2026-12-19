/**
 * «ΕΠΙΣΚΟΠΗΣΗ», «Έξοδα ιδιοκτήτη»: «(έως <μήνα>)» IS THE MONTHS THAT HAVE COME, AND «Σύνολο»
 * IS THE YEAR ONCE (order F2QO).
 *
 * The first column printed the WHOLE year under a header that says «up to <month>», and the
 * estimate then added the fixed owner amounts of the months to come a second time.
 *
 * ONE building with a fixed owner amount of 100 € a month from January of this year to
 * December of the next (a vacant unit with no apartment: no share of anything else is
 * involved). Whatever the clock, with N the months of this year that have come:
 *   · the view of THIS year: «έως» holds 100 × N, the estimate 100 × (12 − N), «Σύνολο» the year,
 *     1.200 €, once;
 *   · the view of NEXT year: no month has come — «έως» holds 0, the estimate the whole year.
 *     (In December the first view cannot tell the old code from the new one; this one can.)
 *
 * Every figure is read before and after the fixture, so what the other fixtures of the
 * organisation hold does not matter, and read on the Greek screen (`el`), not only from the API.
 * Self-cleaning: the building is removed before and after the run.
 */
import { expect, request, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  monthRef,
  parseEuro,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const OWNER_AMOUNT = 100;
const NOW = monthRef(0);
const THIS_YEAR = NOW.year;
const NEXT_YEAR = THIS_YEAR + 1;
// the months of this year that have come, the current one included
const COME = NOW.month;
const TO_COME = 12 - COME;
const BUILDING = 'E2E89-OwnerExpenses';
const EXPENSE = 'E2E89-Fixed-Owner-Amount';
const FIXTURES = { buildings: [BUILDING] };

test.describe.configure({ timeout: 5 * 60_000 });

let seed: LeaseSeed;
let api: APIRequestContext;

const enc = encodeURIComponent;
const cents = (n: number) => Math.round(n * 100) / 100 + 0;
// the Overview prints expenses with a minus: what it shows, as the amount it stands for
const owed = (shown: number) => cents(-shown);
const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});
const termOf = (year: number, month: number) =>
  Number(`${year}${String(month).padStart(2, '0')}0100`);

type Overview = {
  totals: {
    ownerExpenses: number;
    net: number;
    ofYear: { settled: number; left: number };
    projection: { ownerExpensesEstimate: number };
  };
};

async function overviewOf(year: number): Promise<Overview> {
  const r = await api.get(`${GATEWAY}/api/v2/dashboard/overview/${year}`, {
    headers: auth()
  });
  expect(r.status(), `GET overview ${year}`).toBe(200);
  return r.json();
}

/** The three cells of a row of «Ετήσια προβολή», as the numbers the landlord reads. */
async function rowOf(page: Page, label: string): Promise<number[]> {
  const row = page
    .locator('table', {
      has: page.locator('th', { hasText: 'εκτίμηση υπόλοιπων μηνών' })
    })
    .locator('tr', { has: page.locator(`td:text-is("${label}")`) });
  await expect(row, `the row «${label}» of «Ετήσια προβολή»`).toHaveCount(1, {
    timeout: 60_000
  });
  const cells = row.locator('td');
  const texts = await cells.allInnerTexts();
  return texts.slice(1, 4).map(parseEuro);
}

async function openOverview(page: Page, year: number) {
  await page.goto(`el/${enc(seed.realmName)}/overview/${year}`);
  await expect(
    page.getByText('Ετήσια προβολή').first(),
    'the overview page'
  ).toBeVisible({ timeout: 60_000 });
}

let before: { thisYear: Overview; nextYear: Overview };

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
    nextYear: await overviewOf(NEXT_YEAR)
  };

  const building = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: auth(),
    data: {
      name: BUILDING,
      atakPrefix: '890000',
      address: { street1: 'ΟΔΟΣ ΒΗΤΑ 2', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect(
    [200, 201],
    `create building: ${await building.text().catch(() => '')}`
  ).toContain(building.status());
  const buildingId = (await building.json())._id as string;
  const unit = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/units`,
    {
      headers: auth(),
      data: {
        atakNumber: '89000001',
        isManaged: true,
        occupancyType: 'vacant',
        generalThousandths: 1000
      }
    }
  );
  expect(
    [200, 201],
    `create unit: ${await unit.text().catch(() => '')}`
  ).toContain(unit.status());
  const expense = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/expenses`,
    {
      headers: auth(),
      data: {
        name: EXPENSE,
        type: 'other',
        amount: OWNER_AMOUNT,
        ownerAmount: OWNER_AMOUNT,
        trackOwnerExpense: true,
        allocationMethod: 'general_thousandths',
        isRecurring: true,
        startTerm: termOf(THIS_YEAR, 1),
        endTerm: termOf(NEXT_YEAR, 12)
      }
    }
  );
  expect(
    [200, 201],
    `create expense: ${await expense.text().catch(() => '')}`
  ).toContain(expense.status());
});

test.afterAll(async () => {
  if (api) {
    await removeLedgerFixtures(api, seed, FIXTURES);
    await api.dispose();
  }
});

test('89.1 — this year: «έως» holds the months that have come, «Σύνολο» the year once', async ({
  page
}) => {
  const after = await overviewOf(THIS_YEAR);
  const first = cents(
    after.totals.ownerExpenses - before.thisYear.totals.ownerExpenses
  );
  const estimate = cents(
    after.totals.projection.ownerExpensesEstimate -
      before.thisYear.totals.projection.ownerExpensesEstimate
  );
  expect(first, 'totals.ownerExpenses: the months that have come').toBe(
    OWNER_AMOUNT * COME
  );
  expect(estimate, 'the estimate: the months to come, once').toBe(
    OWNER_AMOUNT * TO_COME
  );

  await signIn(page);
  await openOverview(page, THIS_YEAR);
  const [shownFirst, shownEstimate, shownTotal] = await rowOf(
    page,
    'Έξοδα ιδιοκτήτη'
  );
  // the row prints expenses with a minus
  expect(owed(shownFirst), '«Έξοδα ιδιοκτήτη», «(έως …)»').toBe(
    after.totals.ownerExpenses
  );
  expect(
    owed(shownEstimate),
    '«Έξοδα ιδιοκτήτη», «(εκτίμηση υπόλοιπων μηνών)»'
  ).toBe(after.totals.projection.ownerExpensesEstimate);
  // «Σύνολο» is the year, once: what the fixture adds to it is its twelve months
  const wasTotal = cents(
    before.thisYear.totals.ownerExpenses +
      before.thisYear.totals.projection.ownerExpensesEstimate
  );
  expect(
    cents(-shownTotal - wasTotal),
    '«Έξοδα ιδιοκτήτη», «Σύνολο»: the twelve months of the fixture'
  ).toBe(OWNER_AMOUNT * 12);
  // «Καθαρό κέρδος» adds up the same way: its first figure is what has come only
  const [netFirst, netEstimate, netTotal] = await rowOf(
    page,
    'Καθαρό κέρδος (προ φόρου)'
  );
  // what the year's months that have come billed (paid by now + unpaid), less the owner expenses
  expect(netFirst, '«Καθαρό κέρδος (προ φόρου)», «(έως …)»').toBe(
    cents(
      after.totals.ofYear.settled +
        after.totals.ofYear.left -
        after.totals.ownerExpenses
    )
  );
  expect(
    cents(netFirst + netEstimate),
    '«Καθαρό κέρδος (προ φόρου)» adds up'
  ).toBe(netTotal);
});

test('89.2 — next year: nothing has come, the estimate holds the whole year (in every month)', async ({
  page
}) => {
  const after = await overviewOf(NEXT_YEAR);
  expect(
    cents(after.totals.ownerExpenses - before.nextYear.totals.ownerExpenses),
    'totals.ownerExpenses: no month of next year has come'
  ).toBe(0);
  expect(
    cents(
      after.totals.projection.ownerExpensesEstimate -
        before.nextYear.totals.projection.ownerExpensesEstimate
    ),
    'the estimate: the twelve months of next year'
  ).toBe(OWNER_AMOUNT * 12);

  await signIn(page);
  await openOverview(page, NEXT_YEAR);
  const [shownFirst, shownEstimate, shownTotal] = await rowOf(
    page,
    'Έξοδα ιδιοκτήτη'
  );
  expect(owed(shownFirst), '«Έξοδα ιδιοκτήτη», «(έως …)»').toBe(
    after.totals.ownerExpenses
  );
  expect(
    owed(shownEstimate),
    '«Έξοδα ιδιοκτήτη», «(εκτίμηση υπόλοιπων μηνών)»'
  ).toBe(after.totals.projection.ownerExpensesEstimate);
  expect(cents(shownFirst + shownEstimate), '«Σύνολο» adds up').toBe(
    shownTotal
  );
});
