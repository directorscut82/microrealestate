/**
 * AN AMOUNT BOX NO LONGER READS ANOTHER AMOUNT OUT OF A BROKEN GROUPING (order MONEY-GROUP).
 *
 * The app's amount reader (webapps/landlord utils/numberformat.js `parseGreekMoney`) took the last
 * of a dot and a comma for the decimal mark and removed EVERY other one, whatever it grouped:
 * «1.2.3,45» was 123,45, stored without a word. What is before the decimal mark must group in
 * threes now; a broken grouping is refused as a typed minus is, and «1.234,56» is read as before.
 *   «Μηνιαία Καταχώρηση», the month's box        «1.2.3,45» → marked, said why, nothing sent,
 *                                                  the month's shares read back: none
 *   «Προσθήκη Δαπάνης», «Ποσό»                    «1.2.3,45» → «Μη έγκυρη μορφή», nothing sent
 *   «Εισαγωγή λογαριασμών», the accepted card's    «1.2.3,45» → the confirm refuses
 *   «Ποσό»                                         («Καταχωρίστε έγκυρο ποσό για …»), no bill
 * and in each the same box then with «1.234,56»: stored as 1234,56. At 1280 and 390 px.
 * The review of the first build (repair 1): a recurring expense of 4.321,87 edited, «4.3.21,87»
 * typed, «Κυμαινόμενο ποσό» on and off: the switch forgot a text the reader refuses and left
 * 0, which «Ενημέρωση» stored. The text comes back and is refused; «4.321,87» comes back and is
 * saved. (On the code before the order «4.3.21,87» is read as 4321,87 and saved.)
 * On the code before the order the month box stores 123,45 (49,38 / 43,21 / 30,86), the form
 * an expense of 123,45 and the card a bill of 123,45.
 *
 * Set-up, in the TEST organisation: a building of its own, three vacant flats of 400 / 350 /
 * 250 ‰ (their owner pays), a «κυμαινόμενο» water expense per width and an electricity expense of
 * an invented ΔΕΗ supply; the bill generated into a temporary folder (tools/make-bill-fixtures.mjs,
 * read from its text). Fixtures ΤΒ-140-…, removed before and after the run. Invented amounts.
 */
import {
  APIRequestContext,
  Locator,
  Page,
  expect,
  request,
  test
} from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { getAccessToken } from './lib/api';
import {
  monthRef,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const REALM_NAME = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';
const PREFIX = 'ΤΒ-140';
const ADDRESS = { street1: 'ΟΔΟΣ ΓΑΜΑ 140', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' };
const POWER = `${PREFIX}-ΡΕΥΜΑ`;
const SUPPLY = '999914002';
const FILE = 'tb-140-deh.pdf';
const SLIP = '1.2.3,45';
const WELL = '1.234,56';
const CURRENT = monthRef(0);
const NEXT = monthRef(1);
const TODAY = new Date().getDate();
const WIDTHS = [1280, 390];
const enc = encodeURIComponent;
const q = (s: string) => s.replace(/"/g, '\\"');
const water = (width: number) => `${PREFIX}-ΝΕΡΟ-${width}`;
const typedExpense = (width: number) => `${PREFIX}-ΔΑΠΑΝΗ-${width}`;
const steady = (width: number) => `${PREFIX}-ΣΤΑΘΕΡΗ-${width}`;
const STEADY_AMOUNT = 4321.87;
const STEADY_SLIP = '4.3.21,87';
const STEADY_WELL = '4.321,87';

// Not serial: each test stands on the fixtures of beforeAll, so one failing on the code before
// the order does not skip the others.
test.describe.configure({ timeout: 5 * 60_000 });

let api: APIRequestContext;
let token = '';
let realmId = '';
let buildingId = '';
const waterIds: Record<number, string> = {};
const steadyIds: Record<number, string> = {};
let billPdf = '';
// the folder of the generated bill: made in beforeAll, removed in afterAll
let WORK = '';

const auth = () => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
  organizationid: realmId
});

/** The bills stored under this spec's buildings, removed; with `all`, the rest of its records too. */
function removeFixtures(all = true) {
  const out = mongoExec(`
    var r = db.realms.findOne({name: "${q(REALM_NAME)}"});
    var rid = String(r._id.valueOf());
    var own = db.buildings.find({realmId: rid, name: /^${PREFIX}-/}).toArray()
      .map(function (b) { return b._id; });
    var ids = own.map(function (id) { return String(id.valueOf()); }).concat(own);
    db.bills.deleteMany({realmId: rid, buildingId: {$in: ids}});
    ${
      all
        ? `db.buildings.deleteMany({realmId: rid, name: /^${PREFIX}-/});
    db.properties.deleteMany({realmId: rid, name: /^${PREFIX}-/});
    print("left " + (db.buildings.count({realmId: rid, name: /^${PREFIX}-/}) +
      db.properties.count({realmId: rid, name: /^${PREFIX}-/}) +
      db.bills.count({realmId: rid, buildingId: {$in: ids}})));`
        : `print("left " + db.bills.count({realmId: rid, buildingId: {$in: ids}}));`
    }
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

type Stored = {
  units: Array<{
    monthlyCharges?: Array<{ term: number; expenseId: string; amount: number }>;
  }>;
  expenses: Array<{ name: string; amount: number }>;
};

/** The shares of this month of one water expense, as the api answers them (null: none). */
async function waterShares(width: number): Promise<Array<number | null>> {
  const b: Stored = await must('get', `/buildings/${buildingId}`);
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

/** The stored amounts of the expenses of one name. */
async function expensesNamed(name: string): Promise<number[]> {
  const b: Stored = await must('get', `/buildings/${buildingId}`);
  return b.expenses.filter((e) => e.name === name).map((e) => e.amount);
}

/** The bills of this spec's building, as the api lists them. */
async function billsStored(): Promise<number[]> {
  const r = await api.get(`${GATEWAY}/api/v2/bills`, { headers: auth() });
  expect(r.status()).toBe(200);
  const list = await r.json();
  const bills = Array.isArray(list) ? list : list.items || list.bills || [];
  return bills
    .filter((b: { buildingId: string }) => String(b.buildingId) === buildingId)
    .map((b: { totalAmount: number }) => b.totalAmount);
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
 * What a press led to: the answer to the write it would send ('sent', which the code before the
 * order does), or the refusal shown on the screen ('refused'), whichever comes first. Called
 * BEFORE the press, so that no answer can come before it listens; the press, then `await` it.
 */
function outcome(page: Page, write: RegExp, refusal: Locator) {
  const answered = page
    .waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        write.test(new URL(r.url()).pathname),
      { timeout: 60_000 }
    )
    .then(() => 'sent')
    .catch(() => 'no answer');
  return () =>
    Promise.race([
      answered,
      refusal
        .first()
        .waitFor({ state: 'visible', timeout: 60_000 })
        .then(() => 'refused')
        .catch(() => 'nothing shown')
    ]);
}

async function openExpenses(page: Page, width: number) {
  await page.setViewportSize({ width, height: width < 600 ? 844 : 800 });
  await signIn(page);
  await page.goto(`el/${enc(REALM_NAME)}/buildings/${buildingId}`);
  await page.locator('[data-cy=expensesTab]').click({ timeout: 60_000 });
  await expect(
    page.locator(`[data-expense="${waterIds[width]}"]`).first()
  ).toBeVisible({ timeout: 60_000 });
}

test.beforeAll(async () => {
  test.setTimeout(4 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: server and browser disagree.'
  );
  removeFixtures();
  WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-140-'));
  api = await request.newContext();
  token = await getAccessToken(api);
  const realms = await api.get(`${GATEWAY}/api/v2/realms`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  expect(realms.status(), 'list the organisations').toBe(200);
  realmId = (
    (await realms.json()) as Array<{ _id: string; name: string }>
  ).find((r) => r.name === REALM_NAME)!._id;
  expect(realmId, 'the test organisation').toBeTruthy();

  buildingId = (
    await must('post', '/buildings', {
      name: `${PREFIX}-ΚΤΙΡΙΟ`,
      atakPrefix: '999140',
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
      atakNumber: `99914000${i + 1}`,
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
    const f = await must('post', `/buildings/${buildingId}/expenses`, {
      name: steady(width),
      type: 'cleaning',
      amount: STEADY_AMOUNT,
      isVariable: false,
      isRecurring: true,
      allocationMethod: 'general_thousandths',
      chargeOwnerWhenVacant: true,
      startTerm: CURRENT.term
    });
    steadyIds[width] = String(
      f.expenses.find((e: { name: string }) => e.name === steady(width))._id
    );
  }
  await must('post', `/buildings/${buildingId}/expenses`, {
    name: POWER,
    type: 'electricity_common',
    amount: 0,
    isVariable: true,
    isRecurring: true,
    allocationMethod: 'general_thousandths',
    billingId: SUPPLY,
    chargeOwnerWhenVacant: true,
    startTerm: monthRef(-1).term
  });

  // the invented ΔΕΗ bill of this month, its total 110,00 read from its text
  const rf = (ref: string) => {
    const s = (ref + 'RF00').replace(/[A-Z]/g, (c) =>
      String(c.charCodeAt(0) - 55)
    );
    let m = 0;
    for (const ch of s) m = (m * 10 + Number(ch)) % 97;
    return `RF${String(98 - m).padStart(2, '0')}${ref}`;
  };
  execFileSync(
    process.execPath,
    [
      path.resolve(__dirname, '../tools/make-bill-fixtures.mjs'),
      WORK,
      '--custom',
      JSON.stringify([
        {
          name: 'tb-140-deh',
          kind: 'deh',
          params: {
            supply: `9 ${SUPPLY.slice(1)}-016`,
            rf: rf(`${SUPPLY.slice(1)}140140`),
            total: '110,00',
            periodFrom: monthRef(-1).day(4),
            periodTo: CURRENT.day(Math.min(TODAY, 3)),
            issue: CURRENT.day(Math.min(TODAY, 4)),
            due: NEXT.day(20),
            kwh: '300',
            nextRead: NEXT.day(25)
          }
        }
      ])
    ],
    { cwd: path.resolve(__dirname, '..'), stdio: 'pipe', timeout: 120_000 }
  );
  billPdf = path.join(WORK, FILE);
});

test.afterAll(async () => {
  try {
    removeFixtures();
  } finally {
    // also when the cleanup of the database fails
    if (api) await api.dispose();
    if (WORK) fs.rmSync(WORK, { recursive: true, force: true });
  }
});

for (const width of WIDTHS) {
  test(`140 P@${width} — «Μηνιαία Καταχώρηση»: «1.2.3,45» in the month box is refused, nothing stored; «1.234,56» is stored as 1234,56`, async ({
    page
  }) => {
    await openExpenses(page, width);
    const sent = writesOf(page);
    const row = page.locator(
      `[data-cy=tenantExpenseRow][data-expense="${waterIds[width]}"]`
    );
    const box = row.locator('input');
    await box.fill('');
    await box.pressSequentially(SLIP);
    await expect(box).toHaveValue(SLIP);
    // listening before the press: on the code before the order it stores 123,45
    const pressed = outcome(
      page,
      /\/monthly-statement/,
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
    // refused as a typed minus is: the box marked, the sentence under its row
    await expect(box).toHaveValue(SLIP);
    await expect(box).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('[data-cy=amountRefused]')).toHaveText(
      `Καταχωρίστε έγκυρο ποσό για ${water(width)}`
    );
    await page.locator('[data-cy=amountRefused]').scrollIntoViewIfNeeded();
    await page.screenshot({
      path: test.info().outputPath(`month-box-slip-refused-${width}.png`)
    });

    // the same box, a real grouping: stored, the shares adding up to 1234,56
    await box.fill('');
    await box.pressSequentially(WELL);
    await expect(box).toHaveAttribute('aria-invalid', 'false');
    const saved = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        /\/monthly-statement/.test(new URL(r.url()).pathname),
      { timeout: 60_000 }
    );
    await row.getByRole('button', { name: 'Αποθήκευση' }).click();
    expect((await saved).status(), 'the month saved').toBeLessThan(300);
    await page.screenshot({
      path: test.info().outputPath(`month-box-well-${width}.png`)
    });
    const shares = await waterShares(width);
    expect(shares.every((s) => typeof s === 'number')).toBe(true);
    expect(inCents(shares), 'the month stored as 1234,56').toBe(123456);
  });

  test(`140 F@${width} — «Προσθήκη Δαπάνης»: «1.2.3,45» in «Ποσό» is refused, nothing sent; «1.234,56» is stored as 1234,56`, async ({
    page
  }) => {
    await openExpenses(page, width);
    const name = typedExpense(width);
    const dialog = page.getByRole('dialog');
    const choose = async (i: number, option: string) => {
      await dialog.getByRole('combobox').nth(i).click();
      await page.getByRole('option', { name: option, exact: true }).click();
      await expect(dialog.getByRole('combobox').nth(i)).toContainText(option);
    };
    await page.locator('[data-cy=addExpense]').click();
    await expect(dialog).toContainText('Προσθήκη Δαπάνης');
    await dialog.locator('#name').fill(name);
    await choose(0, 'Κοινόχρηστο Ρεύμα');
    await choose(1, 'Γενικά Χιλιοστά');
    const amount = dialog.locator('#amount');
    await amount.fill('');
    await amount.pressSequentially(SLIP);
    const sent = writesOf(page);
    const add = dialog.getByRole('button', { name: 'Προσθήκη', exact: true });
    // listening before the press: on the code before the order it adds an expense of 123,45
    const pressed = outcome(
      page,
      /\/expenses$/,
      dialog.getByText('Μη έγκυρη μορφή', { exact: true })
    );
    await add.click();
    const addedOrRefused = await pressed();
    await page.screenshot({
      path: test.info().outputPath(`expense-form-slip-${width}.png`)
    });
    expect(await expensesNamed(name), 'no expense stored').toEqual([]);
    expect(addedOrRefused, 'refused on the screen, not added').toBe('refused');
    expect(sent, 'no expense written').toEqual([]);
    await expect(amount).toHaveValue(SLIP);
    await expect(amount).toHaveAttribute('aria-invalid', 'true');

    await amount.fill('');
    await amount.pressSequentially(WELL);
    const post = page.waitForRequest(
      (r) => r.method() === 'POST' && /\/expenses$/.test(r.url())
    );
    await add.click();
    expect((await post).postDataJSON().amount).toBe(1234.56);
    await expect(dialog).toHaveCount(0);
    await page.screenshot({
      path: test.info().outputPath(`expense-form-well-${width}.png`)
    });
    expect(await expensesNamed(name), 'the expense stored as 1234,56').toEqual([
      1234.56
    ]);
  });

  test(`140 B@${width} — an accepted bill card: «1.2.3,45» in «Ποσό», the confirm refuses, no bill stored; «1.234,56» is stored as 1234,56`, async ({
    page
  }) => {
    removeFixtures(false);
    await openExpenses(page, width);
    await page.locator('[data-cy=importBill]').click();
    const dialog = page.locator('[role=dialog]');
    await dialog.locator('input[type=file]').setInputFiles([billPdf]);
    const parsed = page.waitForResponse(
      (r) =>
        r.url().includes('/api/v2/bills/parse') &&
        r.request().method() === 'POST',
      { timeout: 150_000 }
    );
    await dialog.locator('[data-cy=parseBills]').click();
    expect((await parsed).status(), 'the bill is read').toBe(200);
    const card = dialog.locator('[data-cy=billImportCard]');
    await expect(card).toHaveCount(1, { timeout: 30_000 });
    const amount = card.locator('input[aria-label="Ποσό"]');
    await expect(amount).toHaveValue('110,00');
    const sent = writesOf(page);
    await amount.fill('');
    await amount.pressSequentially(SLIP);
    await expect(amount).toHaveValue(SLIP);
    const toast = page.locator(
      `[data-sonner-toast] :text-is("Καταχωρίστε έγκυρο ποσό για ${FILE}")`
    );
    // listening before the press: on the code before the order it records a bill of 123,45
    const pressed = outcome(page, /\/bills\/confirm$/, toast);
    await page.locator('[data-cy=confirmBills]').click();
    const recordedOrRefused = await pressed();
    await page.screenshot({
      path: test.info().outputPath(`bill-card-slip-${width}.png`)
    });
    expect(await billsStored(), 'no bill stored').toEqual([]);
    expect(recordedOrRefused, 'refused on the screen, not recorded').toBe(
      'refused'
    );
    expect(
      sent.filter((s) => s.startsWith('POST') && s.endsWith('/bills/confirm')),
      'no bill sent to be recorded'
    ).toEqual([]);
    await expect(toast).toBeVisible();
    await expect(card).toHaveCount(1);
    await expect(amount).toHaveValue(SLIP);
    await page.waitForTimeout(600);
    await page.screenshot({
      path: test.info().outputPath(`bill-card-slip-refused-${width}.png`)
    });

    await amount.fill('');
    await amount.pressSequentially(WELL);
    const confirmed = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        /\/bills\/confirm$/.test(new URL(r.url()).pathname),
      { timeout: 60_000 }
    );
    await page.locator('[data-cy=confirmBills]').click();
    expect((await confirmed).status(), 'the bill recorded').toBeLessThan(300);
    await page.screenshot({
      path: test.info().outputPath(`bill-card-well-${width}.png`)
    });
    expect(await billsStored(), 'a bill of 1234,56 stored').toEqual([1234.56]);
  });
  test(`140 V@${width} — «Κυμαινόμενο ποσό» on and off over «4.3.21,87» in a stored 4.321,87: the text back, refused, nothing stored; «4.321,87» comes back and is saved`, async ({
    page
  }) => {
    await openExpenses(page, width);
    const dialog = page.getByRole('dialog');
    const openEdit = async () => {
      await page
        .getByRole('row')
        .filter({ hasText: steady(width) })
        .first()
        .getByRole('button', { name: 'Επεξεργασία' })
        .click();
      await expect(dialog.locator('#amount')).toHaveValue('4321,87');
    };
    const flip = async () => {
      await dialog.locator('#isVariable').click();
      await expect(dialog.locator('#amount')).toHaveValue('0');
      await dialog.locator('#isVariable').click();
    };
    const steadyAmount = async () => (await expensesNamed(steady(width)))[0];
    const update = dialog.getByRole('button', {
      name: 'Ενημέρωση',
      exact: true
    });
    const amount = dialog.locator('#amount');
    await openEdit();
    await amount.fill('');
    await amount.pressSequentially(STEADY_SLIP);
    await flip();
    await page.screenshot({
      path: test.info().outputPath(`switch-slip-${width}.png`)
    });
    const sent = writesOf(page);
    // listening before the press: the first build sends 0 here, the code before the order 4321,87
    const patched = page
      .waitForRequest(
        (r) =>
          r.method() === 'PATCH' &&
          r.url().includes(`/expenses/${steadyIds[width]}`),
        { timeout: 60_000 }
      )
      .then((r) => `sent ${JSON.stringify(r.postDataJSON().amount)}`)
      .catch(() => 'no request');
    const refusal = dialog.getByText('Μη έγκυρη μορφή', { exact: true });
    const pressed = Promise.race([
      patched,
      refusal
        .waitFor({ state: 'visible', timeout: 60_000 })
        .then(() => 'refused')
        .catch(() => 'nothing shown')
    ]);
    await update.click();
    const sentOrRefused = await pressed;
    await page.waitForTimeout(500);
    await page.screenshot({
      path: test.info().outputPath(`switch-slip-refused-${width}.png`)
    });
    expect(await steadyAmount(), 'the stored 4.321,87 kept').toBe(
      STEADY_AMOUNT
    );
    expect(sentOrRefused, 'refused on the screen, not sent').toBe('refused');
    expect(sent, 'no expense written').toEqual([]);
    await expect(amount).toHaveValue(STEADY_SLIP);
    await expect(amount).toHaveAttribute('aria-invalid', 'true');

    // a real amount: back after the switch, and saved
    await amount.fill('');
    await amount.pressSequentially(STEADY_WELL);
    await flip();
    await expect(amount).toHaveValue(STEADY_WELL);
    await page.screenshot({
      path: test.info().outputPath(`switch-well-${width}.png`)
    });
    const saved = page.waitForRequest(
      (r) =>
        r.method() === 'PATCH' &&
        r.url().includes(`/expenses/${steadyIds[width]}`),
      { timeout: 60_000 }
    );
    await update.click();
    expect((await saved).postDataJSON().amount).toBe(STEADY_AMOUNT);
    await expect(dialog).toHaveCount(0);
    expect(await steadyAmount(), 'saved as 4.321,87').toBe(STEADY_AMOUNT);
  });
}
