/**
 * AN AMOUNT BOX NO LONGER READS ANOTHER AMOUNT OUT OF A TEXT WITH LETTERS (order MONEY-TEXT).
 *
 * The app's amount reader (webapps/landlord utils/numberformat.js `parseGreekMoney`) removed
 * every character that is not a digit, a dot or a comma before it read: «1o0» (the letter o for
 * a zero) was 10,00 and «12abc34» 1.234,00, stored without a word. Such a text is refused now as
 * a typed minus is.
 *   «Μηνιαία Καταχώρηση», the month's box «1o0» → marked, said why, nothing sent, the month's
 *                                                  shares read back through the api: none
 *   «Εισαγωγή λογαριασμών», the accepted card's «Ποσό» «12abc34» → the confirm refuses
 *                                                  («Καταχωρίστε έγκυρο ποσό για …»), no bill
 * On the code before the order the first stores 10 (4 / 3,50 / 2,50) and the second a bill of
 * 1.234,00.
 *
 * Set-up, in the TEST organisation: a building of its own, three vacant flats of 400 / 350 /
 * 250 ‰ (their owner pays), a «κυμαινόμενο» water expense and an electricity expense of an
 * invented ΔΕΗ supply; the bill generated into a temporary folder (tools/make-bill-fixtures.mjs,
 * read from its text). Fixtures ΤΒ-129-…, removed before and after the run. Invented amounts.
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
const PREFIX = 'ΤΒ-129';
const ADDRESS = { street1: 'ΟΔΟΣ ΓΑΜΑ 129', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' };
const WATER = `${PREFIX}-ΝΕΡΟ`;
const POWER = `${PREFIX}-ΡΕΥΜΑ`;
const SUPPLY = '999912902';
const FILE = 'tb-129-deh.pdf';
const CURRENT = monthRef(0);
const NEXT = monthRef(1);
const TODAY = new Date().getDate();
const enc = encodeURIComponent;
const q = (s: string) => s.replace(/"/g, '\\"');

// Not serial: each test stands on the fixtures of beforeAll, so the month box failing on the code
// before the order does not skip the bill card's.
test.describe.configure({ timeout: 5 * 60_000 });
test.use({ viewport: { width: 1280, height: 800 } });

let api: APIRequestContext;
let token = '';
let realmId = '';
let buildingId = '';
let waterId = '';
let billPdf = '';
// the folder of the generated bill: made in beforeAll, removed in afterAll
let WORK = '';

const auth = () => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
  organizationid: realmId
});

/**
 * Removes this spec's own records: its buildings (ΤΒ-129-…), the bills stored under them, its
 * flats; then counts the same records and fails the run when one is left or it cannot clean.
 */
function removeFixtures() {
  const out = mongoExec(`
    var r = db.realms.findOne({name: "${q(REALM_NAME)}"});
    var rid = String(r._id.valueOf());
    var own = db.buildings.find({realmId: rid, name: /^${PREFIX}-/}).toArray()
      .map(function (b) { return b._id; });
    var ids = own.map(function (id) { return String(id.valueOf()); }).concat(own);
    db.bills.deleteMany({realmId: rid, buildingId: {$in: ids}});
    db.buildings.deleteMany({realmId: rid, name: /^${PREFIX}-/});
    db.properties.deleteMany({realmId: rid, name: /^${PREFIX}-/});
    print("left " + (db.buildings.count({realmId: rid, name: /^${PREFIX}-/}) +
      db.properties.count({realmId: rid, name: /^${PREFIX}-/}) +
      db.bills.count({realmId: rid, buildingId: {$in: ids}})));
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

/** The water shares of this month, as the api answers them (null: none). */
async function waterShares(): Promise<Array<number | null>> {
  const b = await must('get', `/buildings/${buildingId}`);
  return (
    b.units as Array<{
      monthlyCharges?: Array<{
        term: number;
        expenseId: string;
        amount: number;
      }>;
    }>
  ).map(
    (u) =>
      (u.monthlyCharges || []).find(
        (c) =>
          Number(c.term) === CURRENT.term && String(c.expenseId) === waterId
      )?.amount ?? null
  );
}

/** The bills of this spec's supply, as the api lists them. */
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

async function openExpenses(page: Page) {
  await signIn(page);
  await page.goto(`el/${enc(REALM_NAME)}/buildings/${buildingId}`);
  await page.locator('[data-cy=expensesTab]').click({ timeout: 60_000 });
  await expect(page.locator(`[data-expense="${waterId}"]`).first()).toBeVisible(
    {
      timeout: 60_000
    }
  );
}

test.beforeAll(async () => {
  test.setTimeout(4 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: server and browser disagree.'
  );
  removeFixtures();
  WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-129-'));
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
      atakPrefix: '999129',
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
      atakNumber: `99912900${i + 1}`,
      propertyId: p._id,
      occupancyType: 'vacant',
      isManaged: true,
      surface: 60,
      floor: i + 1,
      generalThousandths: th
    });
  }
  const w = await must('post', `/buildings/${buildingId}/expenses`, {
    name: WATER,
    type: 'water_common',
    amount: 0,
    isVariable: true,
    isRecurring: true,
    allocationMethod: 'general_thousandths',
    chargeOwnerWhenVacant: true,
    startTerm: CURRENT.term
  });
  waterId = String(
    w.expenses.find((e: { name: string }) => e.name === WATER)._id
  );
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
          name: 'tb-129-deh',
          kind: 'deh',
          params: {
            supply: `9 ${SUPPLY.slice(1)}-016`,
            rf: rf(`${SUPPLY.slice(1)}129129`),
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

test('129 P — «Μηνιαία Καταχώρηση»: «1o0» in the month box is refused, nothing stored', async ({
  page
}) => {
  await openExpenses(page);
  const sent = writesOf(page);
  const box = page.locator(
    `[data-cy=tenantExpenseRow][data-expense="${waterId}"] input`
  );
  await box.fill('');
  await box.pressSequentially('1o0');
  await expect(box).toHaveValue('1o0');
  // listening before the press: on the code before the order it stores 10 (4 / 3,50 / 2,50)
  const pressed = outcome(
    page,
    /\/monthly-statement/,
    page.locator('[data-cy=amountRefused]')
  );
  await page
    .locator(`[data-cy=tenantExpenseRow][data-expense="${waterId}"]`)
    .getByRole('button', { name: 'Αποθήκευση' })
    .click();
  const savedOrRefused = await pressed();
  await page.screenshot({ path: test.info().outputPath('month-box-1o0.png') });
  expect(await waterShares(), 'nothing stored for the month').toEqual([
    null,
    null,
    null
  ]);
  expect(savedOrRefused, 'refused on the screen, not saved').toBe('refused');
  expect(sent, 'no statement written').toEqual([]);
  // refused as a typed minus is: the box marked, the sentence under its row
  await expect(box).toHaveValue('1o0');
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('[data-cy=amountRefused]')).toHaveText(
    `Καταχωρίστε έγκυρο ποσό για ${WATER}`
  );
});

test('129 B — an accepted bill card: «12abc34» in «Ποσό», the confirm refuses, no bill stored', async ({
  page
}) => {
  await openExpenses(page);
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
  await expect(
    card.locator(`:text-is("${POWER} · ${PREFIX}-ΚΤΙΡΙΟ")`).first()
  ).toBeVisible();
  const amount = card.locator('input[aria-label="Ποσό"]');
  await expect(amount).toHaveValue('110,00');
  const sent = writesOf(page);
  await amount.fill('');
  await amount.pressSequentially('12abc34');
  await expect(amount).toHaveValue('12abc34');
  const toast = page.locator(
    `[data-sonner-toast] :text-is("Καταχωρίστε έγκυρο ποσό για ${FILE}")`
  );
  // listening before the press: on the code before the order it records a bill of 1.234,00
  const pressed = outcome(page, /\/bills\/confirm$/, toast);
  await page.locator('[data-cy=confirmBills]').click();
  const recordedOrRefused = await pressed();
  await page.screenshot({
    path: test.info().outputPath('bill-card-12abc34.png')
  });
  expect(await billsStored(), 'no bill stored').toEqual([]);
  expect(recordedOrRefused, 'refused on the screen, not recorded').toBe(
    'refused'
  );
  expect(
    sent.filter((s) => s.startsWith('POST') && s.endsWith('/bills/confirm')),
    'no bill sent to be recorded'
  ).toEqual([]);
  // refused as a typed minus is: the window's toast, the card still there
  await expect(toast).toBeVisible();
  await expect(card).toHaveCount(1);
  await expect(amount).toHaveValue('12abc34');
});
