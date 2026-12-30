/**
 * A CREDIT LINE IS PASS-THROUGH HANDED BACK, NEVER LESS RENT (order L1B-INCOME).
 *
 * A negative building line on a rent (a building's bill fell after the month it was for had
 * closed) lowers what passes through to the providers and never the rent income. What the month's
 * expense lines cannot absorb is pass-through handed back, so «Κοινόχρηστα ενοικιαστών» may read
 * below 0: on «Επισκόπηση» its line «Εισπραχθέντα −…», and on the building card «Από 01/01/<έτος>»
 * the line shown with its minus (the landlord's decisions of 30/12/2026). Before this the income
 * split left a negative line out (the overview's figure did not move) and the card hid a line that
 * was not above 0.
 *
 * ONE tenant (ΤΒ-132) alone in ONE building; this month's rent carries a credit line
 * planted THROUGH THE DATABASE (no engine writes one yet): a credit larger than everything the
 * organisation's tenants paid for shared charges this year, so that the year's line reads below 0
 * whatever the other fixtures hold, on a rent 300 € larger than it (the month's own bill stays above
 * 0). Self-cleaning, before and after; the run fails if anything
 * named ΤΒ-132 is left.
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const CURRENT = monthRef(0);
const THIS_YEAR = Math.floor(CURRENT.term / 1000000);
const F = {
  tenant: 'ΤΒ-132 ΔΟΚΙΜΗ ΑΛΦΑ',
  apartment: 'ΤΒ-132 ΔΙΑΜΕΡΙΣΜΑ',
  building: 'ΤΒ-132 ΟΔΟΣ ΑΛΦΑ 1',
  expense: 'ΤΒ-132 Κοινόχρηστο Ρεύμα',
  afm: '99900013',
  atakPrefix: '132132',
  billingId: 'TB1320000001'
};
// EXACT COVER: rent 300 − a credit of 300, nothing paid
const X = {
  tenant: 'ΤΒ-132 ΔΟΚΙΜΗ ΒΗΤΑ',
  apartment: 'ΤΒ-132 ΔΙΑΜΕΡΙΣΜΑ Β',
  building: 'ΤΒ-132 ΟΔΟΣ ΒΗΤΑ 2',
  expense: 'ΤΒ-132 Κοινόχρηστο Νερό',
  afm: '99900014',
  atakPrefix: '132133',
  billingId: 'TB1320000002'
};
// A REFUND BESIDE AN UNPAID REPAIR: rent 300 + a repair share of 50 − a credit of 50, nothing paid
const Y = {
  tenant: 'ΤΒ-132 ΔΟΚΙΜΗ ΓΑΜΑ',
  apartment: 'ΤΒ-132 ΔΙΑΜΕΡΙΣΜΑ Γ',
  building: 'ΤΒ-132 ΟΔΟΣ ΓΑΜΑ 3',
  expense: 'ΤΒ-132 Κοινόχρηστο Θέρμανση',
  afm: '99900015',
  atakPrefix: '132134',
  billingId: 'TB1320000003'
};
const FIXTURES = {
  tenants: [F.tenant, X.tenant, Y.tenant],
  buildings: [F.building, X.building, Y.building],
  properties: [F.apartment, X.apartment, Y.apartment]
};
// a credit line on this month's rent, through the database: the bill falls by it
function plantCredit(tenantId: string, amount: number, description: string) {
  const out = mongoExec(`
    var r = db.occupants.updateOne(
      { _id: ObjectId('${tenantId}') },
      { $push: { 'rents.$[r].buildingCharges': { amount: ${-amount}, type: 'electricity_common', description: '${description}' } },
        $inc: { 'rents.$[r].total.grandTotal': ${-amount} } },
      { arrayFilters: [{ 'r.term': ${CURRENT.term} }] }
    );
    print(r.modifiedCount);
  `);
  expect(out, 'the credit line planted through the database').not.toBeNull();
  expect(
    String(out).trim().split(/\s+/).pop(),
    'one rent holds the credit line'
  ).toBe('1');
}
const LABEL = 'Κοινόχρηστα ενοικιαστών';
const enc = encodeURIComponent;
const cents = (n: number) => Math.round(n * 100) / 100 + 0;
function euroText(n: number): string {
  const [whole, decimals] = Math.abs(n).toFixed(2).split('.');
  return `${n < 0 ? '−' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${decimals} €`;
}
// escaped for a pattern; a space matches any space (the app prints a no-break space before €)
const escape = (s: string) =>
  s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s\\u00a0]');

let api: APIRequestContext;
let seed: LeaseSeed;
let tenant: LedgerTenant;
let building: BillBuilding;
let before: number;
let credit: number;
let beforeLeft: number;
// literal figures: a credit of 5.000 on a rent of 5.300 (the month's own bill stays above 0)
const CREDIT = 5000;
const RENT = 5300;
// the exact cover's credit, on a rent of the same 300
const EXACT = 300;
// the refund beside an unpaid repair: 50 handed back, 50 still owed
const BESIDE = 50;
let exact: LedgerTenant;
let exactBuilding: BillBuilding;
let repaired: LedgerTenant;
let repairedBuilding: BillBuilding;
let rent: number;

const headers = () => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});
async function getJson(path: string) {
  const r = await api.get(`${GATEWAY}/api/v2${path}`, { headers: headers() });
  expect(r.status(), path).toBe(200);
  return r.json();
}
const yearLine = async (): Promise<{ settled: number; left: number }> =>
  (await getJson(`/dashboard/overview/${THIS_YEAR}`)).totals.ofYear.passThrough;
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
    left.push(...rows.map((x) => x.name).filter((n) => n.startsWith('ΤΒ-132')));
  }
  return left;
}

test.describe.configure({ timeout: 5 * 60_000 });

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
  expect(
    await leftOver(),
    'fixtures of an earlier run, after the clean-up'
  ).toEqual([]);

  const was = await yearLine();
  before = was.settled;
  beforeLeft = was.left;
  // the credit is larger than everything received for shared charges this year, so that the
  // year's line goes below 0; a fixture holding more cannot run this spec
  expect(
    before,
    'shared charges received this year, before the credit'
  ).toBeLessThan(CREDIT - 100);
  credit = CREDIT;
  rent = RENT;

  tenant = await createLedgerTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.apartment,
    afmFirst8: F.afm,
    rent,
    monthsBack: 0
  });
  building = await createBillBuilding(api, seed, {
    name: F.building,
    atakPrefix: F.atakPrefix,
    propertyIds: [tenant.propertyId],
    expenseName: F.expense,
    billingId: F.billingId,
    startTerm: CURRENT.term
  });
  plantCredit(tenant.tenantId, credit, F.expense);

  exact = await createLedgerTenant(api, seed, {
    tenantName: X.tenant,
    propertyName: X.apartment,
    afmFirst8: X.afm,
    rent: 300,
    monthsBack: 0
  });
  exactBuilding = await createBillBuilding(api, seed, {
    name: X.building,
    atakPrefix: X.atakPrefix,
    propertyIds: [exact.propertyId],
    expenseName: X.expense,
    billingId: X.billingId,
    startTerm: CURRENT.term
  });
  plantCredit(exact.tenantId, 300, X.expense);

  repaired = await createLedgerTenant(api, seed, {
    tenantName: Y.tenant,
    propertyName: Y.apartment,
    afmFirst8: Y.afm,
    rent: 300,
    monthsBack: 0
  });
  repairedBuilding = await createBillBuilding(api, seed, {
    name: Y.building,
    atakPrefix: Y.atakPrefix,
    propertyIds: [repaired.propertyId],
    expenseName: Y.expense,
    billingId: Y.billingId,
    startTerm: CURRENT.term
  });
  // the repair share first (+50), then the credit (−50): the bill stays 300
  const out = mongoExec(`
    var r = db.occupants.updateOne(
      { _id: ObjectId('${repaired.tenantId}') },
      { $push: { 'rents.$[r].buildingCharges': { $each: [
          { amount: 50, type: 'repair', description: 'ΤΒ-132 ΕΠΙΣΚΕΥΗ' },
          { amount: -50, type: 'electricity_common', description: '${Y.expense}' } ] } },
        $inc: { 'rents.$[r].total.grandTotal': 0 } },
      { arrayFilters: [{ 'r.term': ${CURRENT.term} }] }
    );
    print(r.modifiedCount);
  `);
  expect(
    String(out).trim().split(/\s+/).pop(),
    'the repair and the credit planted'
  ).toBe('1');
});

test.afterAll(async () => {
  if (!api) return;
  await removeLedgerFixtures(api, seed, FIXTURES);
  const left = await leftOver();
  await api.dispose();
  expect(left, 'fixtures left in the organisation').toHaveLength(0);
});

test('132.1 — the api: the credit is pass-through handed back, the rent income stays whole', async () => {
  const after = await yearLine();
  expect(
    cents(after.settled - before),
    'the year’s shared charges received fell by the credit'
  ).toBe(-(CREDIT + EXACT + BESIDE)); // both credits of this spec: 5.000 and the exact cover's 300
  expect(after.settled, 'the year’s line is below 0').toBeLessThan(0);
  const card = (await getJson(`/buildings/${building.buildingId}`))
    .tenantRentThisYear;
  expect(
    card.passThrough,
    'the card’s figures: the credit handed back, nothing owed'
  ).toEqual({
    settled: -credit,
    left: 0
  });
  // the rent is whole: the credit paid this much of this month's rent, the rest is owed
  expect(
    [card.settled, card.left],
    'the card’s rent: received / still owed'
  ).toEqual([credit, rent - credit]);
});

test('132.2 — «Επισκόπηση» (el): the line under «Κοινόχρηστα ενοικιαστών» reads «Εισπραχθέντα −…»', async ({
  page
}) => {
  await signIn(page);
  await page.goto(`el/${enc(seed.realmName)}/overview/${THIS_YEAR}`);
  const line = page.locator('[data-cy=overviewCommonChargesLine]');
  await expect(line, 'the line under the row').toBeVisible({ timeout: 60_000 });
  await expect(line).toHaveText(
    new RegExp(
      // the app's minus (U+2212), the figures of BEFORE the credit less the literal credit
      `^Εισπραχθέντα −${escape(euroText(cents(CREDIT + EXACT + BESIDE - before)))}\\s*·\\s*Ανεξόφλητο έως σήμερα ${escape(euroText(beforeLeft + BESIDE))}$`
    )
  );
  await expect(
    page.getByText(LABEL, { exact: true }),
    `the row «${LABEL}»`
  ).toHaveCount(1);
});

test('132.3 — the building card (el): the line «Κοινόχρηστα ενοικιαστών» is shown with its minus', async ({
  page
}) => {
  await signIn(page);
  await page.goto(`el/${enc(seed.realmName)}/buildings/${building.buildingId}`);
  await expect(
    page.getByText('Ανεξόφλητο έως σήμερα').first(),
    'the card'
  ).toBeVisible({
    timeout: 60_000
  });
  const label = page.getByText(LABEL, { exact: true });
  await expect(label, `the line «${LABEL}»`).toHaveCount(1, {
    timeout: 60_000
  });
  const text = await label.evaluate((el) =>
    (el.parentElement?.textContent || '').replace(/\s+/g, ' ').trim()
  );
  expect(text).toBe(
    `${LABEL}${euroText(-credit)} / ${euroText(-credit)}`.replace(/\s+/g, ' ')
  );
});

test('132.4 — EXACT COVER (el): rent 300 − a credit of 300, nothing paid: the month and the card are shown', async ({
  page
}) => {
  // the dashboard's month holds the tenant's rent, received through the credit (no money recorded)
  const dash = await getJson('/dashboard');
  const month = (dash.revenues || []).find(
    (m: { month: string }) =>
      m.month === `${String(CURRENT.month).padStart(2, '0')}${THIS_YEAR}`
  );
  const row = (month?.tenants || []).find(
    (t: { name: string }) => t.name === X.tenant
  );
  expect(
    row && [row.paid, row.incomePaid, row.incomeBilled, row.incomeSettled],
    'the month’s row: nothing recorded, 300 of rent received and settled'
  ).toEqual([0, 300, 300, 300]);
  await signIn(page);
  for (const [width, height] of [
    [1280, 800],
    [390, 844]
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(
      `el/${enc(seed.realmName)}/buildings/${exactBuilding.buildingId}`
    );
    const bar = page.getByText('Εισπράξεις ενοικίων', { exact: true });
    await expect(bar, `the card’s rent bar at ${width}`).toHaveCount(1, {
      timeout: 60_000
    });
    const label = page.getByText(LABEL, { exact: true });
    await expect(label, `the line «${LABEL}» at ${width}`).toHaveCount(1, {
      timeout: 60_000
    });
    const text = await label.evaluate((el) =>
      (el.parentElement?.textContent || '').replace(/\s+/g, ' ').trim()
    );
    expect(text).toBe(`${LABEL}−300,00 € / −300,00 €`);
  }
});

test('132.5 — A REFUND BESIDE AN UNPAID REPAIR (el): the card reads «−50,00 € / 0,00 €» at 1280 and 390', async ({
  page
}) => {
  const card = (await getJson(`/buildings/${repairedBuilding.buildingId}`))
    .tenantRentThisYear;
  expect(
    card.passThrough,
    'the card’s figures: 50 handed back, the repair’s 50 still owed'
  ).toEqual({
    settled: -50,
    left: 50
  });
  await signIn(page);
  for (const [width, height] of [
    [1280, 800],
    [390, 844]
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(
      `el/${enc(seed.realmName)}/buildings/${repairedBuilding.buildingId}`
    );
    const label = page.getByText(LABEL, { exact: true });
    await expect(label, `the line «${LABEL}» at ${width}`).toHaveCount(1, {
      timeout: 60_000
    });
    const text = await label.evaluate((el) =>
      (el.parentElement?.textContent || '').replace(/\s+/g, ' ').trim()
    );
    expect(text).toBe(`${LABEL}−50,00 € / 0,00 €`);
  }
});
