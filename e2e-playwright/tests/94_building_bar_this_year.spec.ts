/**
 * THE BUILDING'S RENT BAR COUNTS THIS YEAR'S MONTHS; EARLIER YEARS' DEBT HAS A LINE OF ITS OWN
 * (order IYB).
 *
 * The card «Από 01/01/<έτος>» of a building used to add everything owed today, the years before
 * included, into the bar of THIS year: from January it disagreed with the yearly card beside it.
 * Now the bar counts this year's months that have come (what of their rent is paid by now and what is
 * unpaid today), and what tenants still owe from earlier years is one line under it, «Οφειλή
 * προηγούμενων ετών». The answer of the building carries the figures in `tenantRentThisYear`, a
 * sibling of `tenantRentYTD`, which keeps every figure it had.
 *
 * Right at ANY date: one tenant of the test organisation, rent 500 €, alone in a building of one unit,
 * on a lease that began on 01/11 of LAST year and runs to next month. Nothing is ever paid. Whatever
 * month the spec runs in, two billed months are in the year before and the months of this year up to
 * this one have come:
 *
 *   · through the api: `earlierYears` = those two months' bills, `left` = this year's months that
 *     have come × the rent, `settled` = 0, and the whole debt is the same money as in the tile
 *     (`left + passThrough.left + earlierYears` = `owed + passThrough.owed`);
 *   · through the Greek page: the card's label with this year, the bar 0 of this year's months, its
 *     foot, and the new line with the two months.
 *
 * Self-cleaning: the tenant, the building and the apartment are removed before and after, and the
 * run asserts nothing named E2E-IYB is left.
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  createDatedTenant,
  LedgerTenant,
  monthRef,
  parseEuro,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const RENT = 500;
const THIS_YEAR = monthRef(0).year;
// November of the year before … this month: the months that have come
const SINCE = -(new Date().getMonth() + 2);
const BILLED = Array.from({ length: -SINCE + 1 }, (_, i) =>
  monthRef(SINCE + i)
);
const LAST_YEAR_MONTHS = BILLED.filter((m) => m.year === THIS_YEAR - 1).length;
const THIS_YEAR_MONTHS = BILLED.filter((m) => m.year === THIS_YEAR).length;

const F = {
  tenant: 'E2E-IYB-Tenant',
  apartment: 'E2E-IYB-Apt',
  building: 'E2E-IYB-Bld',
  afm: '99900094',
  atak: '940001'
};
const FIXTURES = {
  tenants: [F.tenant],
  buildings: [F.building],
  properties: [F.apartment]
};

test.describe.configure({ timeout: 5 * 60_000 });

let api: APIRequestContext;
let seed: LeaseSeed;
let tenant: LedgerTenant;
let buildingId = '';

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});

async function getJson(path: string) {
  const r = await api.get(`${GATEWAY}/api/v2${path}`, { headers: auth() });
  expect(r.status(), `GET ${path}`).toBe(200);
  return r.json();
}

async function leftOver(): Promise<string[]> {
  const left: string[] = [];
  for (const resource of [
    'tenants?includeArchived=true',
    'buildings',
    'properties'
  ]) {
    const body = await getJson(`/${resource}`);
    const rows = (Array.isArray(body) ? body : body.items || []) as Array<{
      name: string;
    }>;
    left.push(
      ...rows.map((x) => x.name).filter((n) => n.startsWith('E2E-IYB'))
    );
  }
  return left;
}

test.beforeAll(async () => {
  if (!process.env.TEST_EMAIL || !process.env.TEST_PASSWORD) {
    throw new Error(
      'Missing TEST_EMAIL/TEST_PASSWORD. Expected .secrets/cypress-test-account.'
    );
  }
  api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  expect(
    await leftOver(),
    'fixtures of an earlier run, after the clean-up'
  ).toEqual([]);
  tenant = await createDatedTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.apartment,
    afmFirst8: F.afm,
    rent: RENT,
    begin: monthRef(SINCE),
    end: monthRef(1),
    markPastPaid: false
  });
  const building = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: auth(),
    data: {
      name: F.building,
      atakPrefix: F.atak,
      address: { street1: 'ΟΔΟΣ ΒΗΤΑ 2', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect(
    [200, 201],
    `create ${F.building}: ${await building.text()}`
  ).toContain(building.status());
  buildingId = (await building.json())._id as string;
  const unit = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/units`,
    {
      headers: auth(),
      data: {
        atakNumber: `${F.atak}001`,
        isManaged: true,
        occupancyType: 'rented',
        propertyId: tenant.propertyId,
        generalThousandths: 1000,
        heatingThousandths: 1000,
        elevatorThousandths: 1000,
        surface: 50,
        floor: 1
      }
    }
  );
  expect(
    [200, 201],
    `create unit of ${F.building}: ${await unit.text()}`
  ).toContain(unit.status());
});

test.afterAll(async () => {
  if (!api) return;
  await removeLedgerFixtures(api, seed, FIXTURES);
  const left = await leftOver();
  await api.dispose();
  expect(left, 'fixtures left in the organisation').toHaveLength(0);
});

test.beforeEach(() => {
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
});

test('94.1 — the api: this year’s months and the earlier years apart, the whole debt the same money', async () => {
  const building = await getJson(`/buildings/${buildingId}`);
  const year = building.tenantRentThisYear;
  expect(year, 'tenantRentThisYear on the building').toBeTruthy();
  expect(year.year, 'the organisation’s year').toBe(THIS_YEAR);
  // nothing was paid: this year's months that have come are all unpaid, the two of the year before
  // are a debt of their own
  expect(year.settled, 'settled').toBe(0);
  expect(year.left, 'left: this year’s months that have come').toBe(
    RENT * THIS_YEAR_MONTHS
  );
  expect(year.earlierYears, 'earlierYears: the two months of last year').toBe(
    RENT * LAST_YEAR_MONTHS
  );
  expect(year.passThrough, 'no κοινόχρηστα in this building').toEqual({
    settled: 0,
    left: 0
  });

  // the tile keeps every figure it had: the whole debt, and the same money as the two parts
  const tile = building.tenantRentYTD;
  expect(tile, 'the tile, as it always was').toEqual({
    collected: 0,
    owed: RENT * BILLED.length,
    passThrough: { collected: 0, owed: 0 }
  });
  expect(
    year.left + year.passThrough.left + year.earlierYears,
    'must-hold 1: the same debt, split'
  ).toBe(tile.owed + tile.passThrough.owed);

  // the list of buildings says the same
  const list = (await getJson('/buildings')) as Array<{
    _id: string;
    tenantRentThisYear: unknown;
  }>;
  expect(list.find((b) => b._id === buildingId)?.tenantRentThisYear).toEqual(
    year
  );
});

test('94.2 — the Greek card: the label’s year, the bar of this year’s months, the line of earlier years', async ({
  page
}) => {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );

  const label = page.getByText(/^Από \d\d\/\d\d\/\d{4}$/i);
  await expect(label, 'the label of the card').toHaveCount(1, {
    timeout: 60_000
  });
  await expect(label).toHaveText(`Από 01/01/${THIS_YEAR}`, {
    ignoreCase: true
  });

  // the bar: nothing is paid of this year's months that have come
  const thisYearsRent = RENT * THIS_YEAR_MONTHS;
  const head = page.locator('div.flex.items-baseline', {
    hasText: 'Εισπράξεις ενοικίων'
  });
  await expect(head, 'the head of the rent bar').toHaveCount(1);
  const [paid, total] = (
    (await head.innerText()).match(
      /(\d[\d.]*,\d\d)\s*€\s*\/\s*(\d[\d.]*,\d\d)\s*€/
    ) || ['', '', '']
  ).slice(1);
  expect(parseEuro(paid), 'the bar: settled').toBe(0);
  expect(parseEuro(total), 'the bar: settled + left').toBe(thisYearsRent);

  const foot = page.getByText('Ανεξόφλητο έως σήμερα');
  await expect(foot, 'the right foot of the rent bar').toBeVisible();
  expect(
    parseEuro((await foot.innerText()).split(':')[1]),
    'the foot: this year’s months only'
  ).toBe(thisYearsRent);
  const collected = page.getByText('Εισπραχθέντα:');
  expect(parseEuro((await collected.innerText()).split(':')[1])).toBe(0);

  // the new line: the two months of last year, on a line of their own
  const earlier = page.getByText('Οφειλή προηγούμενων ετών');
  await expect(earlier, 'the line of earlier years').toHaveCount(1);
  expect(
    parseEuro((await earlier.innerText()).split(':')[1]),
    'the line: the months of the year before'
  ).toBe(RENT * LAST_YEAR_MONTHS);
});
