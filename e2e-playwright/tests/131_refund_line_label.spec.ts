/**
 * A CREDIT CARRIED FROM ANOTHER MONTH, on the rents page (L1B-LABEL).
 *
 * When the bill of a month that is already closed for a tenant falls (or is deleted),
 * the difference reaches the tenant's next open month as a building line below 0, for
 * the month it is about. Every surface that names such a line says what it is — the
 * landlord's wording (30/12/2026):
 *
 *   «Κοινόχρηστο Ρεύμα (ΤΒ-131-Κτίριο - ΤΒ-131 Ρεύμα) · επιστροφή για Νοέμβριο 2026  −16,00 €»
 *
 * where a positive line carried in says «· για Νοέμβριο 2026». The app prints its
 * amount with the minus sign and the app's money format, and the lines still add up to
 * the month's amount.
 *
 * HOW THE CREDIT IS PLANTED. No code of the app writes such a line yet (the engine that
 * will is a later order), and the api refuses a negative row of a building. So, as the
 * repository's rule for seeding asks, it goes in through the database: a −16 € row of
 * this month on the tenant's unit beside the +20 € row made through the api; the api
 * then prices the tenant (an edit of the +20 € row, same amount), and the month it is
 * for — last month — is written on the stored −16 € line of this month's rent. The
 * month's figure is the api's own: 400 + 20 − 16 = 404 €.
 *
 * A SECOND TENANT holds the longest case of Greek (R2 of the review): a long expense name
 * and «· επιστροφή για Σεπτέμβριο …», hovered at 1280 × 800 with the text at 125 %: the
 * amounts and the total stay inside the box and the screen (the name is cut, «…»).
 *
 * Self-cleaning, by exact name, before and after the run; a record the api refuses to
 * remove fails the run. Every identifier is from the reserved synthetic bands.
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createLedgerTenant,
  forMonthLabel,
  LedgerTenant,
  monthlyBreakdownOf,
  monthRef,
  openRents,
  parseEuro,
  readRentRow,
  rentRow,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const SEARCH = 'ΤΒ-131';
const RENT = 400;
const OWN = 20;
const CREDIT = -16;
const CURRENT = monthRef(0);
const LAST_MONTH = monthRef(-1);
// the latest September before this month: the longest month name of Greek
const SEPTEMBER = monthRef(-((CURRENT.month - 9 + 12) % 12 || 12));
const LONG_NAME =
  'ΤΒ-131 κατανάλωση ηλεκτρικής ενέργειας για κοινόχρηστους διαδρόμους, κλιμακοστάσια, ανελκυστήρα και εξωτερικό φωτισμό';

const T = {
  tenant: 'ΤΒ-131-ΑΛΦΑ',
  property: 'ΤΒ-131-Διαμέρισμα',
  tenantB: 'ΤΒ-131-ΒΗΤΑ',
  propertyB: 'ΤΒ-131-Διαμέρισμα-Β',
  building: 'ΤΒ-131-Κτίριο',
  atakPrefix: '999131',
  expense: 'ΤΒ-131 Ρεύμα',
  billingId: '999131001'
};
const FIXTURES = {
  tenants: [T.tenant, T.tenantB],
  buildings: [T.building],
  properties: [T.property, T.propertyB]
};

const auth = (seed: LeaseSeed) => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});
/** One line of output of a mongo shell script, as JSON (the last line it prints). */
const mongoJson = (js: string) => {
  const out = mongoExec(js);
  if (out === null)
    throw new Error('no database to seed into (E2E_MONGO_SHELL)');
  return JSON.parse(out.trim().split('\n').pop() || 'null');
};

test.describe.configure({ timeout: 4 * 60_000 });

let seed: LeaseSeed;
let tenant: LedgerTenant;
let tenantB: LedgerTenant;
let building: BillBuilding;

async function unitIdOf(
  api: APIRequestContext,
  of: LedgerTenant
): Promise<string> {
  const r = await api.get(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}`,
    {
      headers: auth(seed)
    }
  );
  expect(r.status(), 'read the building').toBe(200);
  const units = (await r.json()).units as Array<{
    _id: string;
    propertyId: unknown;
  }>;
  const unit = units.find(
    (u) =>
      String((u.propertyId as { _id?: string })?._id ?? u.propertyId) ===
      of.propertyId
  );
  expect(unit, 'the unit of the tenant’s apartment').toBeTruthy();
  return unit!._id;
}

/**
 * One tenant's month: a +`own` € row through the api, a `credit` € row through the
 * database, the api pricing the tenant again, then the month the credit is for (and a
 * name, when given) written on the stored credit line.
 */
async function plant(
  api: APIRequestContext,
  of: LedgerTenant,
  rent: number,
  own: number,
  credit: number,
  forTerm: number,
  description?: string
): Promise<void> {
  const unitId = await unitIdOf(api, of);

  // the month's own share, through the api
  const posted = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/units/${unitId}/charges`,
    {
      headers: auth(seed),
      data: {
        term: CURRENT.term,
        amount: own,
        description: T.expense,
        expenseId: building.expenseId
      }
    }
  );
  expect(posted.status(), `the +${own} € row: ${await posted.text()}`).toBe(
    200
  );

  // the credit, through the database (the api refuses a negative row)
  const ownRowId = mongoJson(`
    var b = db.buildings.findOne({ _id: ObjectId('${building.buildingId}') });
    var u = b.units.filter(function (x) { return x._id.str === '${unitId}'; })[0];
    var row = u.monthlyCharges.filter(function (c) { return c.term === ${CURRENT.term} && c.amount === ${own}; })[0];
    db.buildings.updateOne(
      { _id: b._id, 'units._id': u._id },
      { $push: { 'units.$.monthlyCharges': { _id: ObjectId(), term: ${CURRENT.term}, amount: ${credit}, description: '${T.expense}', expenseId: ObjectId('${building.expenseId}') } } }
    );
    print(JSON.stringify(row._id.str));
  `);
  // the api prices the tenant again: an edit of the +20 € row that changes nothing
  const recompute = await api.patch(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/units/${unitId}/charges/${ownRowId}`,
    { headers: auth(seed), data: { amount: own } }
  );
  expect(recompute.status(), `recompute: ${await recompute.text()}`).toBe(200);

  // …and the month the credit is for, on the stored line
  const planted = mongoJson(`
    var t = db.occupants.findOne({ _id: ObjectId('${of.tenantId}') });
    var i = -1, j = -1;
    t.rents.forEach(function (r, ri) { if (r.term === ${CURRENT.term}) i = ri; });
    if (i >= 0) t.rents[i].buildingCharges.forEach(function (l, li) { if (l.amount === ${credit}) j = li; });
    if (i >= 0 && j >= 0) {
      var set = {}; set['rents.' + i + '.buildingCharges.' + j + '.forTerm'] = ${forTerm};
      ${description ? `set['rents.' + i + '.buildingCharges.' + j + '.description'] = ${JSON.stringify(description)};` : ''}
      db.occupants.updateOne({ _id: t._id }, { $set: set });
    }
    var r = db.occupants.findOne({ _id: t._id }).rents[i];
    print(JSON.stringify(r ? { lines: r.buildingCharges.map(function (l) { return [l.amount, l.forTerm || null]; }), grandTotal: r.total.grandTotal } : null));
  `);
  expect(planted, 'the stored rent of this month, after the plant').toEqual({
    lines: [
      [own, null],
      [credit, forTerm]
    ],
    grandTotal: rent + own + credit
  });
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

  tenant = await createLedgerTenant(api, seed, {
    tenantName: T.tenant,
    propertyName: T.property,
    afmFirst8: '99913101',
    rent: RENT,
    monthsBack: 0
  });
  tenantB = await createLedgerTenant(api, seed, {
    tenantName: T.tenantB,
    propertyName: T.propertyB,
    afmFirst8: '99913102',
    rent: 200,
    monthsBack: 0
  });
  building = await createBillBuilding(api, seed, {
    name: T.building,
    atakPrefix: T.atakPrefix,
    propertyIds: [tenant.propertyId, tenantB.propertyId],
    expenseName: T.expense,
    billingId: T.billingId,
    startTerm: SEPTEMBER.term
  });
  await plant(api, tenant, RENT, OWN, CREDIT, LAST_MONTH.term);
  await plant(api, tenantB, 200, 10, -30, SEPTEMBER.term, LONG_NAME);
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

test('the rents page names the credit a refund for its month, −16,00 €, and the month adds up', async ({
  page
}) => {
  await signIn(page);
  await openRents(page, seed.realmName, CURRENT, SEARCH);
  const row = await readRentRow(page, T.tenant);
  const lines = await monthlyBreakdownOf(page, T.tenant);
  const label = `Κοινόχρηστο Ρεύμα (${T.building} - ${T.expense})`;
  expect(
    lines.filter((l) => l.includes(T.expense)),
    'the building lines of this month: its own share, then the credit for last month'
  ).toEqual([
    `${label} 20,00 €`,
    `${label} · επιστροφή ${forMonthLabel(LAST_MONTH)} −16,00 €`
  ]);
  // the lines add up to the box's total and to the row's «Μηνιαίο ποσό»
  const amountOf = (l: string) =>
    parseEuro(l.slice(l.lastIndexOf(' ', l.length - 3) + 1));
  const total = lines.find((l) => l.startsWith('Σύνολο '));
  expect(total, 'the total of the box').toBeTruthy();
  const listed = lines.filter((l) => !l.startsWith('Σύνολο '));
  expect(listed).toHaveLength(3);
  expect(
    Math.round(listed.reduce((s, l) => s + amountOf(l), 0) * 100) / 100
  ).toBe(amountOf(total!));
  expect(amountOf(total!)).toBe(RENT + OWN + CREDIT);
  expect(row.monthly).toBe(RENT + OWN + CREDIT);
});

test('at 125 % text, a long name and September: every amount and the total stay inside the box and the screen', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  await openRents(page, seed.realmName, CURRENT, SEARCH);
  await readRentRow(page, T.tenantB);
  await page.evaluate(() =>
    document.documentElement.style.setProperty('font-size', '125%', 'important')
  );
  await rentRow(page, T.tenantB).locator('div.cursor-default').first().hover();
  const box = page.locator('[data-radix-popper-content-wrapper]').first();
  await expect(box.getByText('−30,00 €', { exact: true }).first()).toBeVisible({
    timeout: 15_000
  });
  // the box's opening animation over, so the measure is of where it rests
  await box.evaluate((el) =>
    Promise.all(
      el
        .getAnimations({ subtree: true })
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined))
    )
  );
  const measure = await box.evaluate((el) => {
    const outer = el.getBoundingClientRect();
    return {
      box: { left: outer.left, right: outer.right },
      width: window.innerWidth,
      rows: Array.from(el.querySelectorAll('div.flex.justify-between'))
        // (Radix repeats the content, hidden, for screen readers: role=tooltip)
        .filter((row) => !row.closest('[role=tooltip]'))
        .map((row) => {
          const amount = (
            row.lastElementChild as HTMLElement
          ).getBoundingClientRect();
          return {
            text: (row as HTMLElement).innerText.replace(/\s+/g, ' ').trim(),
            left: amount.left,
            right: amount.right
          };
        })
    };
  });
  expect(
    measure.box.left,
    'the box starts on the screen'
  ).toBeGreaterThanOrEqual(0);
  expect(measure.box.right, 'the box ends on the screen').toBeLessThanOrEqual(
    measure.width
  );
  expect(
    measure.rows.map((r) => r.text),
    'the lines of the box, the credit with its month'
  ).toEqual([
    'Ενοίκιο (ΤΒ-131-Διαμέρισμα-Β) 200,00 €',
    'Κοινόχρηστο Ρεύμα (ΤΒ-131-Κτίριο - ΤΒ-131 Ρεύμα) 10,00 €',
    `Κοινόχρηστο Ρεύμα (ΤΒ-131-Κτίριο - ${LONG_NAME}) · επιστροφή ${forMonthLabel(SEPTEMBER)} −30,00 €`,
    'Σύνολο 180,00 €'
  ]);
  for (const r of measure.rows) {
    expect(
      r.right,
      `«${r.text}»: its amount ends inside the box`
    ).toBeLessThanOrEqual(measure.box.right);
    expect(
      r.left,
      `«${r.text}»: its amount starts inside the box`
    ).toBeGreaterThanOrEqual(measure.box.left);
  }
});
