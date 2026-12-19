/**
 * WHAT IS OWED TODAY WHEN THE YEAR TURNS: a building's card and the export «Καταβολές»
 * (order F2T).
 *
 * «Ανεξόφλητο» is what is owed today, as «Ενοίκια» shows it: every month that has come and
 * is not paid, the months of earlier years included; a month that has not come is never
 * unpaid. The card «Από 01/01/<έτος>» and the export used to add every month of the YEAR
 * (the ones that have not come included) and nothing of the years before, so on 1 January
 * the card forgot the debt of the year that ended and the export held the whole new year.
 *
 * One tenant of the test organisation, rent 500 €, alone in a building of one unit, on a
 * lease that began in November of the YEAR BEFORE and ends next month. Nothing is paid.
 * Whatever month the spec runs in, two billed months are in the year before, the months up
 * to this one have come, and the last month of the lease has not:
 *
 *   · the card's right foot reads «Ανεξόφλητο έως σήμερα» and holds this year's months that
 *     have come; the months of the year before are on the line «Οφειλή προηγούμενων ετών»
 *     under the bar (order IYB);
 *   · the export of this year has «Οφειλή προηγούμενων ετών» right before January's
 *     columns (2 × 500 €), a «Οφειλή» cell for each month that has come, none for the
 *     month that has not, and «Σύνολο οφειλών» = the whole debt;
 *   · the export of the year before holds those two months and nothing earlier.
 *
 * The months are the clock's, in the local calendar. Self-cleaning: the tenant, the
 * building and the apartment are removed before and after.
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
import { readSettlements } from './lib/settlements';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const RENT = 500;
const THIS_YEAR = monthRef(0).year;
// November of the year before … this month: the months that have come
const SINCE = -(new Date().getMonth() + 2);
const BILLED = Array.from({ length: -SINCE + 1 }, (_, i) =>
  monthRef(SINCE + i)
);
const LAST_YEAR_BILLED = BILLED.filter((m) => m.year === THIS_YEAR - 1);
const THIS_YEAR_BILLED = BILLED.filter((m) => m.year === THIS_YEAR);

const F = {
  tenant: 'E2E86-Turn-Tenant',
  apartment: 'E2E86-Turn-Apt',
  building: 'E2E86-Turn-Bld',
  afm: '99900086',
  atak: '860001'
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

async function exportOf(year: number) {
  const r = await api.get(`${GATEWAY}/api/v2/csv/settlements/${year}`, {
    headers: auth()
  });
  expect(r.status(), `export of ${year}`).toBe(200);
  const sheet = await readSettlements(await r.body());
  const row = sheet.rowOf(F.tenant);
  expect(row, `${F.tenant} in the export of ${year}`).toBeTruthy();
  return { sheet, row: row! };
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
  if (api) {
    await removeLedgerFixtures(api, seed, FIXTURES);
    await api.dispose();
  }
});

test.beforeEach(() => {
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
});

test('86.1 — the card says what is owed to date: this year’s months that have come, and the year before on its own line', async ({
  page
}) => {
  const owed = RENT * BILLED.length;
  const r = await api.get(`${GATEWAY}/api/v2/buildings/${buildingId}`, {
    headers: auth()
  });
  expect(r.status()).toBe(200);
  expect(
    (await r.json()).tenantRentYTD,
    'the card, as the api serves it'
  ).toEqual({
    collected: 0,
    owed,
    // order CC: the answer carries the κοινόχρηστα apart from the rent; this tenant has none
    passThrough: { collected: 0, owed: 0 }
  });

  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );
  const foot = page.getByText('Ανεξόφλητο έως σήμερα');
  await expect(foot, 'the right foot of the rent bar').toBeVisible({
    timeout: 60_000
  });
  expect(parseEuro((await foot.innerText()).split(':')[1])).toBe(
    RENT * THIS_YEAR_BILLED.length
  );
  const earlier = page.getByText('Οφειλή προηγούμενων ετών');
  await expect(earlier, 'the line of the year before').toHaveCount(1);
  expect(parseEuro((await earlier.innerText()).split(':')[1])).toBe(
    RENT * LAST_YEAR_BILLED.length
  );
});

test('86.2 — the export of this year: the column of earlier years, then the months that have come', async () => {
  const { sheet, row } = await exportOf(THIS_YEAR);
  expect(
    sheet.col.earlier,
    'the column «Οφειλή προηγούμενων ετών»'
  ).toBeGreaterThan(0);
  // right before January's columns
  expect(sheet.col.paid[0]).toBe(sheet.col.earlier + 1);
  expect(sheet.num(row, sheet.col.earlier)).toBe(
    RENT * LAST_YEAR_BILLED.length
  );
  for (let m = 1; m <= 12; m++) {
    const comes = THIS_YEAR_BILLED.some((b) => b.month === m);
    expect(
      sheet.num(row, sheet.col.owed[m - 1]),
      `«Οφειλή» of month ${m}`
    ).toBe(comes ? RENT : 0);
  }
  // «Σύνολο οφειλών» is the whole debt, not the whole year
  expect(sheet.num(row, sheet.col.totalOwed)).toBe(RENT * BILLED.length);
});

test('86.3 — the export of the year before: its two months, and nothing from earlier', async () => {
  const { sheet, row } = await exportOf(THIS_YEAR - 1);
  expect(
    sheet.col.earlier,
    'the column «Οφειλή προηγούμενων ετών»'
  ).toBeGreaterThan(0);
  expect(sheet.num(row, sheet.col.earlier)).toBe(0);
  for (let m = 1; m <= 12; m++) {
    const billed = LAST_YEAR_BILLED.some((b) => b.month === m);
    expect(
      sheet.num(row, sheet.col.owed[m - 1]),
      `«Οφειλή» of month ${m}`
    ).toBe(billed ? RENT : 0);
  }
  expect(sheet.num(row, sheet.col.totalOwed)).toBe(
    RENT * LAST_YEAR_BILLED.length
  );
});
