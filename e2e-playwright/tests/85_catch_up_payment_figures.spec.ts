/**
 * A PAYMENT THAT COVERS SEVERAL MONTHS, followed to the figures of the export, the building's
 * tile, «Επισκόπηση» and the year's income (order F1).
 *
 * The ledger is one running account and the «Ενοίκια» page reads it that way: one payment
 * recorded on a month can pay the months before it. The accounting export «Καταβολές», a
 * building's tile, «Επισκόπηση» and the dashboard's yearly income read each month as «its
 * own bill minus the payment recorded ON it», so after such a payment they kept calling the
 * earlier months owed, and the yearly income left out the part that paid them.
 *
 * Two tenants of the test organisation, rent 500 €, each alone in a building of one unit, a
 * lease that began three months ago (four months billed: 2.000 €):
 *
 *   · S  ONE payment of 1.500 € on the third month's page (the month before this one).
 *        The three months it covers owe nothing; this month still owes 500 €.
 *   · P  ONE payment of 1.000 € on the same page, against 1.500 € owed: the two oldest
 *        months are paid, the third and this month still owe 500 € each (1.000 € in all).
 *
 * Every figure is read before and after the payment, so what the other fixtures of the
 * organisation hold does not matter. The months are the clock's, in the local calendar. In
 * January and February some of the months fall in the year before, and the tile and the
 * overview only hold the current year's rows: the expectation counts the months that are.
 * Self-cleaning: the tenants, the buildings and the apartments are removed before and after.
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  payByApi,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const RENT = 500;
// The months that have come: three months ago … this month.
const BILLED = [monthRef(-3), monthRef(-2), monthRef(-1), monthRef(0)];
const PAID_ON = BILLED[2];
const THIS_YEAR = monthRef(0).year;
const inThisYear = (months: typeof BILLED) =>
  months.filter((m) => m.year === THIS_YEAR).length;

const S = {
  tenant: 'E2E85-S-CatchUp',
  apartment: 'E2E85-S-Apt',
  building: 'E2E85-S-Bld',
  afm: '99900084',
  atak: '850001'
};
const P = {
  tenant: 'E2E85-P-Partial',
  apartment: 'E2E85-P-Apt',
  building: 'E2E85-P-Bld',
  afm: '99900085',
  atak: '850002'
};
const FIXTURES = {
  tenants: [S.tenant, P.tenant],
  buildings: [S.building, P.building],
  properties: [S.apartment, P.apartment]
};

test.describe.configure({ timeout: 5 * 60_000 });

let api: APIRequestContext;
let seed: LeaseSeed;
const fixture: Record<string, LedgerTenant & { buildingId: string }> = {};

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});
const cents = (n: number) => Math.round(n * 100) / 100 + 0;

async function getJson(path: string) {
  const r = await api.get(`${GATEWAY}/api/v2${path}`, { headers: auth() });
  expect(r.status(), `GET ${path}`).toBe(200);
  return r.json();
}

/** One tenant, one apartment, one building holding that apartment as its only unit. */
async function createFixture(f: typeof S) {
  const tenant = await createLedgerTenant(api, seed, {
    tenantName: f.tenant,
    propertyName: f.apartment,
    afmFirst8: f.afm,
    rent: RENT,
    monthsBack: 3
  });
  const building = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: auth(),
    data: {
      name: f.building,
      atakPrefix: f.atak,
      address: { street1: 'ΟΔΟΣ ΒΗΤΑ 2', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect(
    [200, 201],
    `create ${f.building}: ${await building.text()}`
  ).toContain(building.status());
  const buildingId = (await building.json())._id as string;
  const unit = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/units`,
    {
      headers: auth(),
      data: {
        atakNumber: `${f.atak}001`,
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
    `create unit of ${f.building}: ${await unit.text()}`
  ).toContain(unit.status());
  fixture[f.tenant] = { ...tenant, buildingId };
}

/** What the tenant's «Οφειλή» cell of each billed month holds in the export (empty = 0). */
async function exportedOwed(tenantName: string) {
  const owed: number[] = [];
  const sheets = new Map<number, ExcelJS.Worksheet>();
  for (const month of BILLED) {
    if (!sheets.has(month.year)) {
      const r = await api.get(
        `${GATEWAY}/api/v2/csv/settlements/${month.year}`,
        {
          headers: auth()
        }
      );
      expect(r.status(), `export of ${month.year}`).toBe(200);
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(await r.body());
      sheets.set(month.year, wb.worksheets[0]);
    }
    const sheet = sheets.get(month.year)!;
    let row: ExcelJS.Row | undefined;
    sheet.eachRow((candidate, n) => {
      if (n > 1 && String(candidate.getCell(1).value) === tenantName) {
        row = candidate;
      }
    });
    expect(row, `${tenantName} in the export of ${month.year}`).toBeTruthy();
    // six identification columns, then a (paid, owed) pair for each month of the year
    const cell = row!.getCell(6 + 2 * (month.month - 1) + 2).value;
    owed.push(cell === null || cell === undefined ? 0 : cents(Number(cell)));
  }
  return owed;
}

/** Every figure the order names, as the api serves it now. */
async function figuresOf(f: typeof S) {
  const { buildingId } = fixture[f.tenant];
  const building = await getJson(`/buildings/${buildingId}`);
  const overview = await getJson(`/dashboard/overview/${THIS_YEAR}`);
  const dashboard = await getJson('/dashboard');
  return {
    tile: building.tenantRentYTD as { collected: number; owed: number },
    incomeOwed: cents(overview.totals.incomeOwed),
    income: cents(overview.totals.income),
    yearIncome: cents(dashboard.overview.totalYearRevenues),
    exported: await exportedOwed(f.tenant)
  };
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
  await createFixture(S);
  await createFixture(P);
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

test("85.1 — S: 1.500 € on one month's page pays the three months it covers, in every figure", async () => {
  const before = await figuresOf(S);
  // nothing paid yet: all four months are owed in the export
  expect(before.exported).toEqual([RENT, RENT, RENT, RENT]);

  await payByApi(api, seed, fixture[S.tenant].tenantId, PAID_ON, 1500);
  const after = await figuresOf(S);

  // the export: «Οφειλή» is empty for the three months the money reached; this month owes
  expect
    .soft(after.exported, 'the export, month by month')
    .toEqual([0, 0, 0, RENT]);

  // the building's tile and «Επισκόπηση» hold the rows of the current year
  const settled = inThisYear(BILLED.slice(0, 3));
  expect
    .soft(cents(after.tile.owed - before.tile.owed), 'the building tile, owed')
    .toBe(-RENT * settled);
  expect
    .soft(
      cents(after.incomeOwed - before.incomeOwed),
      '«Επισκόπηση», incomeOwed'
    )
    .toBe(-RENT * settled);

  // the year's income counts the whole 1.500 €, by the date of the payment
  expect
    .soft(
      cents(after.yearIncome - before.yearIncome),
      'Συνολικά έσοδα για το έτος'
    )
    .toBe(1500);
});

test('85.2 — P: 1.000 € against 1.500 € owed pays the two oldest months; 1.000 € is still owed', async () => {
  const before = await figuresOf(P);
  expect(before.exported).toEqual([RENT, RENT, RENT, RENT]);

  await payByApi(api, seed, fixture[P.tenant].tenantId, PAID_ON, 1000);
  const after = await figuresOf(P);

  // the two oldest months are paid, the month it was recorded on and this month are not:
  // 1.000 € owed in all
  expect
    .soft(after.exported, 'the export, month by month')
    .toEqual([0, 0, RENT, RENT]);
  expect
    .soft(cents(after.exported.reduce((sum, v) => sum + v, 0)), 'owed in all')
    .toBe(1000);

  const settled = inThisYear(BILLED.slice(0, 2));
  expect
    .soft(cents(after.tile.owed - before.tile.owed), 'the building tile, owed')
    .toBe(-RENT * settled);
  expect
    .soft(
      cents(after.incomeOwed - before.incomeOwed),
      '«Επισκόπηση», incomeOwed'
    )
    .toBe(-RENT * settled);

  // the whole 1.000 € is rent of earlier months, received: it counts
  expect
    .soft(
      cents(after.yearIncome - before.yearIncome),
      'Συνολικά έσοδα για το έτος'
    )
    .toBe(1000);
});
