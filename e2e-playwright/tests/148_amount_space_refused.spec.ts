/**
 * A SPACE THAT DOES NOT GROUP THOUSANDS IS NOT AN AMOUNT (order MONEY-SPACE).
 *
 * The app's amount reader (webapps/landlord utils/numberformat.js `parseGreekMoney`) threw every
 * space away before it read: «12 34» (was it 12,34?) was recorded as 1234 in every amount box,
 * a pasted «1.20 0,55» as 1.200,55. A space is read now only as the thousands separator of the
 * whole part, alone: «1 200» is 1200 as before, «12 34» is refused with the box's own refusal.
 *   «Μηνιαία Καταχώρηση», the month's box          «12 34» → marked, «Καταχωρίστε έγκυρο ποσό για
 *                                                     …», nothing sent, the month's shares: none
 *   the rent payment window's «Ποσό»              «12 34» → «Μη έγκυρη μορφή», nothing sent,
 *                                                     no payment
 * and in each the same box then with «1 200»: stored as 1200. At 1280 and 390 px.
 * On the code before the order «12 34» is stored as 1234 in both.
 *
 * Set-up, in the TEST organisation: a building of its own with three vacant flats of 400 / 350 /
 * 250 ‰ (their owner pays) and a «κυμαινόμενο» water expense per width; a tenant of its own
 * (ΤΒ-148-ΑΛΦΑ, rent 500). Removed before and after the run. Invented amounts only.
 */
import {
  APIRequestContext,
  Locator,
  Page,
  expect,
  request,
  test
} from '@playwright/test';
import { ensureSeedLease, getAccessToken, LeaseSeed } from './lib/api';
import {
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  openRents,
  removeLedgerFixtures,
  rentRow,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec, readRent } from './lib/mongoExec';
import { typeInto } from './lib/typing';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const REALM_NAME = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';
const PREFIX = 'ΤΒ-148';
const ADDRESS = { street1: 'ΟΔΟΣ ΓΑΜΑ 148', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' };
const SLIP = '12 34';
const WELL = '1 200';
const CURRENT = monthRef(0);
const WIDTHS = [1280, 390];
const INVALID = 'Μη έγκυρη μορφή';
const F = {
  tenant: `${PREFIX}-ΑΛΦΑ`,
  property: `${PREFIX}-Διαμέρισμα`,
  afm: '99900048'
};
const FIXTURES = { tenants: [F.tenant], properties: [F.property] };
const enc = encodeURIComponent;
const q = (s: string) => s.replace(/"/g, '\\"');
const water = (width: number) => `${PREFIX}-ΝΕΡΟ-${width}`;

// Not serial: each test stands on the fixtures of beforeAll, so one failing on the code before
// the order does not skip the others.
test.describe.configure({ timeout: 5 * 60_000 });

let api: APIRequestContext;
let token = '';
let realmId = '';
let buildingId = '';
const waterIds: Record<number, string> = {};
let seed: LeaseSeed;
let tenant: LedgerTenant;

const auth = () => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
  organizationid: realmId
});

/** This spec's building and its flats, removed; then counted: none may be left. */
function removeBuilding() {
  const out = mongoExec(`
    var r = db.realms.findOne({name: "${q(REALM_NAME)}"});
    var rid = String(r._id.valueOf());
    db.buildings.deleteMany({realmId: rid, name: /^${PREFIX}-ΚΤΙΡΙΟ/});
    db.properties.deleteMany({realmId: rid, name: /^${PREFIX}-Δ[0-9]/});
    print("left " + (db.buildings.count({realmId: rid, name: /^${PREFIX}-ΚΤΙΡΙΟ/}) +
      db.properties.count({realmId: rid, name: /^${PREFIX}-Δ[0-9]/})));
  `);
  expect(out, 'the database could not be cleaned').not.toBeNull();
  expect(String(out).trim().split('\n').pop(), 'fixtures left behind').toBe(
    'left 0'
  );
}

async function must(method: 'post' | 'get', urlPath: string, data?: unknown) {
  const r = await api[method](`${GATEWAY}/api/v2${urlPath}`, {
    headers: auth(),
    ...(data === undefined ? {} : { data })
  });
  expect(
    r.status(),
    `${method.toUpperCase()} ${urlPath}: ${(await r.text()).slice(0, 300)}`
  ).toBeLessThan(300);
  return r.json();
}

/** The shares of this month of one water expense, as the api answers them (null: none). */
async function waterShares(width: number): Promise<Array<number | null>> {
  const b = (await must('get', `/buildings/${buildingId}`)) as {
    units: Array<{
      monthlyCharges?: Array<{
        term: number;
        expenseId: string;
        amount: number;
      }>;
    }>;
  };
  return b.units.map(
    (u) =>
      (u.monthlyCharges || []).find(
        (c) =>
          Number(c.term) === CURRENT.term &&
          String(c.expenseId) === waterIds[width]
      )?.amount ?? null
  );
}
const inCents = (shares: Array<number | null>) =>
  shares.reduce((s: number, a) => s + Math.round((a ?? 0) * 100), 0);

/** The payments of this month of the spec's tenant, as stored. */
const stored = () =>
  (readRent(F.tenant, CURRENT.term)?.payments || []).map((p) =>
    Number(p.amount)
  );

/** The month's payments back to none, as the window does when its tiles are deleted. */
async function clearMonth() {
  const r = await api.patch(
    `${GATEWAY}/api/v2/rents/payment/${tenant.tenantId}/${CURRENT.term}`,
    {
      headers: {
        Authorization: `Bearer ${seed.token}`,
        organizationid: seed.realmId
      },
      data: {
        _id: tenant.tenantId,
        month: CURRENT.month,
        year: CURRENT.year,
        payments: [],
        description: ''
      }
    }
  );
  expect(r.status(), 'the month cleared').toBe(200);
}

/** The writes the page sends from now on. */
function writesOf(page: Page): string[] {
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' && r.url().includes('/api/v2/'))
      sent.push(`${r.method()} ${new URL(r.url()).pathname}`);
  });
  return sent;
}

/**
 * What a press led to: the write it would send ('sent', which the code before the order does),
 * or the refusal shown on the screen ('refused'), whichever comes first. Called BEFORE the
 * press, so that no write can go out before it listens; the press, then `await` it.
 */
function outcome(
  page: Page,
  write: (method: string, path: string) => boolean,
  refusal: Locator
) {
  const sent = page
    .waitForRequest((r) => write(r.method(), new URL(r.url()).pathname), {
      timeout: 60_000
    })
    .then(() => 'sent')
    .catch(() => 'nothing sent');
  return () =>
    Promise.race([
      sent,
      refusal
        .first()
        .waitFor({ state: 'visible', timeout: 60_000 })
        .then(() => 'refused')
        .catch(() => 'nothing shown')
    ]);
}

test.beforeAll(async () => {
  test.setTimeout(4 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: server and browser disagree.'
  );
  api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  removeBuilding();
  token = await getAccessToken(api);
  realmId = seed.realmId;

  buildingId = (
    await must('post', '/buildings', {
      name: `${PREFIX}-ΚΤΙΡΙΟ`,
      atakPrefix: '999148',
      address: ADDRESS
    })
  )._id;
  for (const [i, th] of [400, 350, 250].entries()) {
    const p = await must('post', '/properties', {
      name: `${PREFIX}-Δ${i + 1}`,
      type: 'apartment',
      surface: 60,
      address: ADDRESS
    });
    await must('post', `/buildings/${buildingId}/units`, {
      atakNumber: `99914800${i + 1}`,
      propertyId: p._id,
      occupancyType: 'vacant',
      isManaged: true,
      surface: 60,
      floor: i + 1,
      generalThousandths: th
    });
  }
  for (const width of WIDTHS) {
    const w = await must('post', `/buildings/${buildingId}/expenses`, {
      name: water(width),
      type: 'water_common',
      amount: 0,
      isVariable: true,
      isRecurring: true,
      allocationMethod: 'general_thousandths',
      chargeOwnerWhenVacant: true,
      startTerm: CURRENT.term
    });
    waterIds[width] = String(
      w.expenses.find((e: { name: string }) => e.name === water(width))._id
    );
  }
  tenant = await createLedgerTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.property,
    afmFirst8: F.afm,
    rent: 500,
    monthsBack: 0
  });
});

test.afterAll(async () => {
  try {
    if (api && seed) {
      if (tenant) await clearMonth().catch(() => {});
      await removeLedgerFixtures(api, seed, FIXTURES);
    }
    removeBuilding();
  } finally {
    if (api) await api.dispose();
  }
});

async function openPaymentWindow(page: Page, width: number) {
  if (width < 640) {
    // below 640 px the rents row hides its button: the dashboard's «Πληρωμή ενοικίου»
    await page.goto(`el/${enc(REALM_NAME)}/dashboard`);
    await page
      .getByRole('button', { name: 'Πληρωμή ενοικίου' })
      .first()
      .click();
    const dialog = page.locator('[role=dialog]');
    await expect(dialog).toBeVisible({ timeout: 60_000 });
    await dialog.getByRole('button', { name: 'Επιλέξτε ενοίκιο' }).click();
    await page.getByText(F.tenant, { exact: true }).last().click();
  } else {
    await openRents(page, REALM_NAME, CURRENT, F.tenant);
    await rentRow(page, F.tenant)
      .getByRole('button', { name: 'Καταχώρηση πληρωμής' })
      .click();
    await expect(page.locator('[role=dialog]')).toBeVisible({
      timeout: 60_000
    });
  }
  await page.locator('[data-cy="addNewPayment"]').click();
  const box = page.locator('input[name="payments.0.amount"]');
  await expect(box).toBeVisible();
  return box;
}

const isPaymentWrite = (method: string, path: string) =>
  method === 'PATCH' && path.includes('/rents/payment/');
const isMonthWrite = (method: string, path: string) =>
  method === 'POST' && path.includes('/monthly-statement');

for (const width of WIDTHS) {
  test(`148 P@${width} — «Μηνιαία Καταχώρηση»: «12 34» in the month box is refused, nothing stored; «1 200» is stored as 1200`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height: width < 640 ? 844 : 800 });
    await signIn(page);
    await page.goto(`el/${enc(REALM_NAME)}/buildings/${buildingId}`);
    await page.locator('[data-cy=expensesTab]').click({ timeout: 60_000 });
    const row = page.locator(
      `[data-cy=tenantExpenseRow][data-expense="${waterIds[width]}"]`
    );
    await expect(row).toHaveCount(1, { timeout: 60_000 });
    const box = row.locator('input');
    const sent = writesOf(page);
    await typeInto(box, SLIP);
    // listening before the press: on the code before the order it stores 1234
    const pressed = outcome(
      page,
      isMonthWrite,
      page.locator('[data-cy=amountRefused]')
    );
    await row.getByRole('button', { name: 'Αποθήκευση' }).click();
    const savedOrRefused = await pressed();
    await page.screenshot({
      path: test.info().outputPath(`month-box-slip-${width}.png`)
    });
    expect(await waterShares(width), 'nothing stored for the month').toEqual([
      null,
      null,
      null
    ]);
    expect(savedOrRefused, 'refused on the screen, not saved').toBe('refused');
    expect(sent, 'no statement written').toEqual([]);
    await expect(box).toHaveValue(SLIP);
    await expect(box).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('[data-cy=amountRefused]')).toHaveText(
      `Καταχωρίστε έγκυρο ποσό για ${water(width)}`
    );

    // the same box, the thousands grouped by a space: stored, the shares adding up to 1200
    await typeInto(box, WELL);
    await expect(box).toHaveAttribute('aria-invalid', 'false');
    const saved = page.waitForResponse(
      (r) => isMonthWrite(r.request().method(), new URL(r.url()).pathname),
      { timeout: 60_000 }
    );
    await row.getByRole('button', { name: 'Αποθήκευση' }).click();
    expect((await saved).status(), 'the month saved').toBe(200);
    await page.screenshot({
      path: test.info().outputPath(`month-box-well-${width}.png`)
    });
    const shares = await waterShares(width);
    expect(shares.every((s) => typeof s === 'number')).toBe(true);
    expect(inCents(shares), 'the month stored as 1200').toBe(120000);
  });

  test(`148 R@${width} — the rent payment window: «12 34» in «Ποσό» is refused with «${INVALID}», nothing stored; «1 200» is stored as 1200`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
    const errors: string[] = [];
    page.on('pageerror', (e) => {
      // the deployed pages' hydration errors on a first load, whatever they show
      if (!/Minified React error #(418|423|425)/.test(e.message))
        errors.push(e.message);
    });
    await clearMonth();
    await signIn(page);
    const box = await openPaymentWindow(page, width);
    const sent = writesOf(page);
    await typeInto(box, SLIP);
    const record = page
      .locator('[role=dialog]')
      .getByRole('button', { name: 'Εκτέλεση', exact: true });
    const refusal = box.locator('xpath=following-sibling::p[1]');
    // listening before the press: on the code before the order it records a payment of 1234
    const pressed = outcome(page, isPaymentWrite, refusal);
    await record.click();
    const sentOrRefused = await pressed();
    await page.screenshot({
      path: test.info().outputPath(`payment-slip-${width}.png`)
    });
    expect(stored(), 'no payment stored').toEqual([]);
    expect(sentOrRefused, 'refused on the screen, not sent').toBe('refused');
    expect(sent, 'no payment written').toEqual([]);
    await expect(refusal).toHaveText(INVALID);
    await expect(box).toHaveValue(SLIP);

    // the thousands grouped by a space: recorded as 1200
    await typeInto(box, WELL);
    const saved = page.waitForResponse(
      (r) => isPaymentWrite(r.request().method(), new URL(r.url()).pathname),
      { timeout: 60_000 }
    );
    await record.click();
    expect((await saved).status(), 'the payment saved').toBe(200);
    await expect.poll(stored, { timeout: 30_000 }).toEqual([1200]);
    await page.screenshot({
      path: test.info().outputPath(`payment-well-${width}.png`)
    });
    expect(errors, 'page errors').toEqual([]);
    await clearMonth();
  });
}
