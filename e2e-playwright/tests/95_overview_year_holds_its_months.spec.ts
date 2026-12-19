/**
 * «ΕΠΙΣΚΟΠΗΣΗ»: A YEAR HOLDS ITS OWN MONTHS; WHAT TENANTS OWE FROM EARLIER YEARS HAS ITS OWN LINE
 * (order IYO).
 *
 * The card «Ετήσια προβολή» used to print rent that was already due under «(εκτίμηση υπόλοιπων
 * μηνών)», and from January it counted last year's unpaid rent inside the new year's total. The
 * answer now carries `ofYear` (totals, per building, per owner) and the page reads it:
 *   «Έσοδα»  (έως …) = what the months of the year that have come billed, split under it into
 *            «Εισπραχθέντα» and «Ανεξόφλητο έως σήμερα»; the estimate column holds the estimate
 *            of the months to come alone; «Οφειλή προηγούμενων ετών» is a line of its own.
 *
 * ONE tenant, rent 700 €, a lease of twenty-four months that began on 01/11 of LAST YEAR and
 * that nobody ever paid (a tenant with no building: the estimate does not move). Whatever the
 * date this runs on, two months of his are in last year (November, December) and every month of
 * this year up to the current one has come:
 *   · the view of THIS year: `ofYear.earlierYears` grows by two months' bills, `ofYear.left` by the
 *     months of this year that have come, `ofYear.settled` by nothing; the debt is split, not
 *     changed: left + passThrough.left + earlierYears = incomeOwed + passThrough.owed;
 *   · the view of LAST year: `ofYear.left` grows by the two months, `earlierYears` by nothing;
 *   · the Greek page of this year prints the answer: the «Έσοδα» row, its two sub-rows and the line.
 * Every figure is read before and after, so what the other fixtures of the organisation hold does
 * not matter. Self-cleaning: the tenant, the apartment and the lease are removed before and after
 * the run, and the run fails if anything named E2E-IYO is left.
 */
import { expect, request, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { ensureSeed, makeValidGreekAFM, SeedHandles } from './lib/api';
import {
  monthRef,
  parseEuro,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

test.describe.configure({ timeout: 5 * 60_000 });

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const RENT = 700;
const NOW = monthRef(0);
const THIS_YEAR = NOW.year;
const LAST_YEAR = THIS_YEAR - 1;
// 01/11 of last year is MONTHS_BACK months ago
const MONTHS_BACK = NOW.month + 1;
const MONTHS_OF_THIS_YEAR = NOW.month;

const F = {
  tenant: 'E2E-IYO-Tenant',
  apartment: 'E2E-IYO-Apt',
  lease: 'E2E-IYO-Lease'
};
const FIXTURES = { tenants: [F.tenant], properties: [F.apartment] };

let seed: SeedHandles & { leaseId: string };
let api: APIRequestContext;

const enc = encodeURIComponent;
const cents = (n: number) => Math.round(n * 100) / 100 + 0;
const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});

type Overview = {
  totals: {
    income: number;
    incomeOwed: number;
    passThrough: { received: number; owed: number; estimate: number };
    projection: { incomeEstimate: number };
    ofYear: {
      settled: number;
      left: number;
      passThrough: { settled: number; left: number };
      earlierYears: number;
    };
  };
};

async function overviewOf(year: number): Promise<Overview> {
  const r = await api.get(`${GATEWAY}/api/v2/dashboard/overview/${year}`, {
    headers: auth()
  });
  expect(r.status(), `GET overview ${year}`).toBe(200);
  return r.json();
}

/** The fixtures this spec leaves behind, by exact name: tenant, apartment, lease. */
async function leftovers(): Promise<string[]> {
  const out: string[] = [];
  for (const [resource, names] of [
    ['tenants?includeArchived=true', [F.tenant]],
    ['properties', [F.apartment]],
    ['leases', [F.lease]]
  ] as const) {
    const r = await api.get(`${GATEWAY}/api/v2/${resource}`, {
      headers: auth()
    });
    expect(r.status(), `list ${resource}`).toBe(200);
    const body = await r.json();
    const list: Array<{ name: string }> = Array.isArray(body)
      ? body
      : body.items || [];
    for (const item of list)
      if ((names as readonly string[]).includes(item.name)) out.push(item.name);
  }
  return out;
}

async function removeFixtures(): Promise<void> {
  await removeLedgerFixtures(api, { ...seed }, FIXTURES);
  const leases = await api.get(`${GATEWAY}/api/v2/leases`, {
    headers: auth()
  });
  expect(leases.status(), 'list leases').toBe(200);
  for (const lease of (await leases.json()) as Array<{
    _id: string;
    name: string;
  }>) {
    if (lease.name !== F.lease) continue;
    const gone = await api.delete(`${GATEWAY}/api/v2/leases/${lease._id}`, {
      headers: auth()
    });
    expect(gone.status(), `delete lease ${F.lease}`).toBe(200);
  }
}

/** What the page prints in the row of the table «Ετήσια προβολή» whose first cell is `label`. */
async function rowOnPage(page: Page, label: string): Promise<number[]> {
  const row = page
    .locator('table', {
      has: page.locator('th', { hasText: 'εκτίμηση υπόλοιπων μηνών' })
    })
    // a plain cell, or (the two rows under «Έσοδα») a cell whose label sits beside its dot
    .locator('tr', {
      has: page.locator(
        `td:text-is("${label}"), td:has(> div > span:text-is("${label}"))`
      )
    });
  await expect(row, `the row «${label}» of «Ετήσια προβολή»`).toHaveCount(1, {
    timeout: 60_000
  });
  const texts = await row.locator('td').allInnerTexts();
  return texts.slice(1, 4).map((t) => (t.trim() === '' ? NaN : parseEuro(t)));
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
  const handles = await ensureSeed(api);
  seed = { ...handles, leaseId: '' };
  await removeFixtures();
  before = {
    thisYear: await overviewOf(THIS_YEAR),
    lastYear: await overviewOf(LAST_YEAR)
  };

  // a lease of twenty-four months: the shared «E2E-Lease» is a one-year lease, and a lease that began
  // on 01/11 of last year must still run on the last day of this year, whatever today is
  const lease = await api.post(`${GATEWAY}/api/v2/leases`, {
    headers: auth(),
    data: {
      name: F.lease,
      description: 'E2E lease, two years',
      timeRange: 'months',
      numberOfTerms: 24
    }
  });
  expect(
    [200, 201],
    `create lease: ${await lease.text().catch(() => '')}`
  ).toContain(lease.status());
  seed.leaseId = ((await lease.json()) as { _id: string })._id;

  const property = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: auth(),
    data: {
      name: F.apartment,
      type: 'apartment',
      price: RENT,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect(
    [200, 201],
    `create property: ${await property.text().catch(() => '')}`
  ).toContain(property.status());
  const propertyId = ((await property.json()) as { _id: string })._id;

  const tenant = await api.post(`${GATEWAY}/api/v2/tenants`, {
    headers: auth(),
    data: {
      name: F.tenant,
      firstName: 'E2E',
      lastName: F.tenant,
      taxId: makeValidGreekAFM('99900009'),
      isCompany: false,
      manager: F.tenant,
      contacts: [
        {
          contact: F.tenant,
          email: '',
          phone: '',
          phone1: '6900000000',
          phone2: ''
        }
      ],
      leaseId: seed.leaseId,
      beginDate: monthRef(-MONTHS_BACK).day(1),
      endDate: monthRef(-MONTHS_BACK + 23).lastDay,
      properties: [{ propertyId, rent: RENT, expenses: [] }]
    }
  });
  expect(
    [200, 201],
    `create tenant: ${await tenant.text().catch(() => '')}`
  ).toContain(tenant.status());
});

test.afterAll(async () => {
  if (!api) return;
  await removeFixtures();
  expect(await leftovers(), 'nothing named E2E-IYO is left').toEqual([]);
  await api.dispose();
});

test('95.1 — the view of this year: last year’s two months are the earlier debt, this year’s months that have come are owed', async () => {
  const after = await overviewOf(THIS_YEAR);
  const was = before.thisYear.totals.ofYear;
  const now = after.totals.ofYear;
  expect(
    cents(now.earlierYears - was.earlierYears),
    'ofYear.earlierYears: November and December of last year'
  ).toBe(RENT * 2);
  expect(
    cents(now.left - was.left),
    'ofYear.left: the months of this year that have come'
  ).toBe(RENT * MONTHS_OF_THIS_YEAR);
  expect(cents(now.settled - was.settled), 'ofYear.settled: nobody paid').toBe(
    0
  );
  expect(
    cents(now.passThrough.left - was.passThrough.left),
    'no κοινόχρηστα'
  ).toBe(0);
  // what the cash figures say of him, which this order does not move
  expect(
    cents(after.totals.incomeOwed - before.thisYear.totals.incomeOwed),
    'totals.incomeOwed: every month that has come, of both years'
  ).toBe(RENT * (2 + MONTHS_OF_THIS_YEAR));
  expect(cents(after.totals.income - before.thisYear.totals.income)).toBe(0);
  // the debt is split, not changed
  expect(
    cents(now.left + now.passThrough.left + now.earlierYears),
    'left + passThrough.left + earlierYears'
  ).toBe(cents(after.totals.incomeOwed + after.totals.passThrough.owed));
});

test('95.2 — the view of last year: the two months are its own unpaid rent, nothing is earlier', async () => {
  const after = await overviewOf(LAST_YEAR);
  const was = before.lastYear.totals.ofYear;
  const now = after.totals.ofYear;
  expect(cents(now.left - was.left), 'ofYear.left: November and December').toBe(
    RENT * 2
  );
  expect(
    cents(now.earlierYears - was.earlierYears),
    'ofYear.earlierYears: nothing before last year'
  ).toBe(0);
  expect(cents(now.settled - was.settled)).toBe(0);
  expect(
    cents(now.left + now.passThrough.left + now.earlierYears),
    'left + passThrough.left + earlierYears'
  ).toBe(cents(after.totals.incomeOwed + after.totals.passThrough.owed));
});

test('95.3 — the Greek page of this year prints it: «Έσοδα», «Εισπραχθέντα», «Ανεξόφλητο έως σήμερα» and «Οφειλή προηγούμενων ετών»', async ({
  page
}) => {
  const after = await overviewOf(THIS_YEAR);
  const { settled, left, earlierYears } = after.totals.ofYear;
  const estimate = after.totals.projection.incomeEstimate;
  expect(
    earlierYears,
    'his two months are in the line, whatever else the organisation holds'
  ).toBeGreaterThanOrEqual(RENT * 2);

  await signIn(page);
  await openOverview(page, THIS_YEAR);

  // «Έσοδα»: the months that have come | the estimate alone | the sum
  const [first, second, total] = await rowOnPage(page, 'Έσοδα');
  expect(first, '«Έσοδα», «(έως …)»: billed to date').toBe(
    cents(settled + left)
  );
  expect(
    second,
    '«Έσοδα», «(εκτίμηση υπόλοιπων μηνών)»: the estimate alone'
  ).toBe(estimate);
  expect(total, '«Έσοδα», «Σύνολο»').toBe(cents(settled + left + estimate));

  // the two rows under it, in the first column only
  const [paid, paidSecond, paidThird] = await rowOnPage(page, 'Εισπραχθέντα');
  expect(paid, '«Εισπραχθέντα»').toBe(settled);
  expect([paidSecond, paidThird], 'nothing in the other columns').toEqual([
    NaN,
    NaN
  ]);
  const [owed, owedSecond, owedThird] = await rowOnPage(
    page,
    'Ανεξόφλητο έως σήμερα'
  );
  expect(owed, '«Ανεξόφλητο έως σήμερα»').toBe(left);
  expect([owedSecond, owedThird], 'nothing in the other columns').toEqual([
    NaN,
    NaN
  ]);

  // the debt of earlier years: a line of its own, outside the total
  const line = page.locator('[data-cy="overviewEarlierYears"]');
  await expect(line, 'the line «Οφειλή προηγούμενων ετών»').toHaveCount(1, {
    timeout: 60_000
  });
  const text = (await line.innerText()).replace(/\s+/g, ' ').trim();
  expect(text.startsWith('Οφειλή προηγούμενων ετών:'), text).toBe(true);
  expect(parseEuro(text.split(':')[1]), 'its amount').toBe(earlierYears);
});
