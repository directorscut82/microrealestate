/**
 * The amount boxes of the expense form and of the monthly panel read what a Greek landlord types
 * (order NUMBOX).
 *
 * «Ποσό» of the expense form and the month's box of «Μηνιαία Καταχώρηση» were browser number
 * inputs: Chromium in Greek turned a typed «1.234» into one euro twenty-three, «1.234,56» into
 * 1,23456, and the panel sent a typed minus to the server. They are text boxes read by
 * readMoneyBox: «1.234» is 1234, «1,234», «12,345» and a sign are refused before any request.
 *
 * Built with the requests the screens send (a building of its own, three apartments at
 * 400 / 350 / 250 ‰, a «κυμαινόμενο» water expense), in the TEST organisation. Self-cleaning: the
 * fixtures (E2E-NUMBOX-…) are removed before and after the run. Round synthetic amounts only.
 */
import {
  APIRequestContext,
  expect,
  Page,
  request,
  test
} from '@playwright/test';
import { getAccessToken } from './lib/api';
import { monthRef, signIn } from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const REALM_NAME = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';
const PREFIX = 'E2E-NUMBOX';
const ATAK = '999110';
const ADDRESS = { street1: 'ΟΔΟΣ ΓΑΜΑ 110', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' };
const WATER = `${PREFIX}-ΝΕΡΟ`;
const TYPED = `${PREFIX}-ΧΙΛΙΑ`;
const REFUSED = `${PREFIX}-ΑΡΝΗΣΗ`;
const STORED = `${PREFIX}-ΑΠΟΘΗΚΕΥΜΕΝΟ`;
const enc = encodeURIComponent;
const q = (s: string) => s.replace(/"/g, '\\"');

// Not serial: each test stands on the fixtures of beforeAll, so a failure on the deployed code
// (the «1.234» of the form) does not skip the panel's.
test.describe.configure({ timeout: 4 * 60_000 });

let api: APIRequestContext;
let token = '';
let realmId = '';
let buildingId = '';
let waterId = '';
const flats: string[] = [];
const term = monthRef(0).term;

const auth = () => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
  organizationid: realmId
});

function removeFixtures() {
  mongoExec(`
    var r = db.realms.findOne({name: "${q(REALM_NAME)}"});
    if (r) {
      var rid = String(r._id.valueOf());
      db.buildings.deleteMany({realmId: rid, name: /^${PREFIX}-/});
      db.properties.deleteMany({realmId: rid, name: /^${PREFIX}-/});
    }
    print("cleaned");
  `);
}

async function must(method: 'post' | 'get', path: string, data?: unknown) {
  const r = await api[method](`${GATEWAY}/api/v2${path}`, {
    headers: auth(),
    ...(data === undefined ? {} : { data })
  });
  expect(
    r.status(),
    `${method.toUpperCase()} ${path}: ${(await r.text()).slice(0, 300)}`
  ).toBeLessThan(300);
  return r.json();
}

type Building = {
  expenses: Array<{ _id: string; name: string; amount: number }>;
  units: Array<{
    propertyId: string;
    monthlyCharges?: Array<{
      term: number;
      expenseId: string;
      amount: number;
      inputAmount?: number;
    }>;
  }>;
};
const building = async (): Promise<Building> =>
  must('get', `/buildings/${buildingId}`);
const waterShares = async () =>
  (await building()).units.map(
    (u) =>
      (u.monthlyCharges || []).find(
        (c) => c.term === term && String(c.expenseId) === waterId
      )?.amount ?? null
  );

test.beforeAll(async () => {
  test.skip(mongoExec('print("ok")') === null, 'no way to clean the database');
  removeFixtures();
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
      atakPrefix: ATAK,
      address: ADDRESS
    })
  )._id;
  for (const [i, th] of [400, 350, 250].entries()) {
    const p = (
      await must('post', '/properties', {
        name: `${PREFIX}-Δ${i + 1}`,
        type: 'apartment',
        surface: 60,
        address: ADDRESS
      })
    )._id as string;
    flats.push(p);
    await must('post', `/buildings/${buildingId}/units`, {
      atakNumber: `${ATAK}00${i + 1}`,
      propertyId: p,
      occupancyType: 'vacant',
      isManaged: true,
      surface: 60,
      floor: i + 1,
      generalThousandths: th
    });
  }
  const b = await must('post', `/buildings/${buildingId}/expenses`, {
    name: WATER,
    type: 'water_common',
    amount: 0,
    isVariable: true,
    isRecurring: true,
    allocationMethod: 'general_thousandths',
    chargeOwnerWhenVacant: true,
    startTerm: term
  });
  waterId = String(
    b.expenses.find((e: { name: string }) => e.name === WATER)._id
  );
  await must('post', `/buildings/${buildingId}/expenses`, {
    name: STORED,
    type: 'cleaning',
    amount: 1234.5,
    isVariable: false,
    isRecurring: true,
    allocationMethod: 'general_thousandths',
    startTerm: term
  });
});

test.afterAll(async () => {
  removeFixtures();
  if (api) await api.dispose();
});

const dialog = (page: Page) => page.getByRole('dialog');
async function openExpenses(page: Page) {
  await signIn(page);
  await page.goto(`el/${enc(REALM_NAME)}/buildings/${buildingId}`);
  await page.locator('[data-cy=expensesTab]').click({ timeout: 60_000 });
  await expect(page.locator(`[data-expense="${waterId}"]`).first()).toBeVisible(
    { timeout: 60_000 }
  );
}
const combo = (page: Page, i: number) =>
  dialog(page).getByRole('combobox').nth(i);
async function choose(page: Page, i: number, option: string) {
  await combo(page, i).click();
  await page.getByRole('option', { name: option, exact: true }).click();
  await expect(combo(page, i)).toContainText(option);
}
async function openAdd(page: Page, name: string, typed: string) {
  await page.locator('[data-cy=addExpense]').click();
  await expect(dialog(page)).toContainText('Προσθήκη Δαπάνης');
  await dialog(page).locator('#name').fill(name);
  await choose(page, 0, 'Κοινόχρηστο Ρεύμα');
  await choose(page, 1, 'Γενικά Χιλιοστά');
  await dialog(page).locator('#amount').fill('');
  await dialog(page).locator('#amount').pressSequentially(typed);
}
const waterBox = (page: Page) =>
  page.locator(`[data-cy=tenantExpenseRow][data-expense="${waterId}"] input`);
const watchWrites = (page: Page) => {
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.method() !== 'GET' && /\/buildings\//.test(r.url()))
      sent.push(`${r.method()} ${r.url()}`);
  });
  return sent;
};

test('110 F1 — «Ποσό» «1.234» is one thousand two hundred and thirty-four, sent as a number', async ({
  page
}) => {
  await openExpenses(page);
  await openAdd(page, TYPED, '1.234');
  await expect(dialog(page).locator('#amount')).toHaveAttribute(
    'inputmode',
    'decimal'
  );
  const post = page.waitForRequest(
    (r) => r.method() === 'POST' && /\/expenses$/.test(r.url())
  );
  await dialog(page)
    .getByRole('button', { name: 'Προσθήκη', exact: true })
    .click();
  expect((await post).postDataJSON().amount).toBe(1234);
  await expect(dialog(page)).toHaveCount(0);
  await expect(
    page.getByRole('row').filter({ hasText: TYPED }).first()
  ).toContainText('1.234,00');
  expect(
    (await building()).expenses.find((e) => e.name === TYPED)?.amount
  ).toBe(1234);
});

test('110 F2 — «1,234», «12,345» and «-50» are refused in the form, nothing is sent', async ({
  page
}) => {
  await openExpenses(page);
  const sent = watchWrites(page);
  for (const [typed, sentence] of [
    ['1,234', 'Μη έγκυρη μορφή'],
    ['12,345', 'Μη έγκυρη μορφή'],
    ['-50', 'Πολύ μικρό']
  ]) {
    await openAdd(page, REFUSED, typed);
    await dialog(page)
      .getByRole('button', { name: 'Προσθήκη', exact: true })
      .click();
    await expect(
      dialog(page).getByText(sentence, { exact: true })
    ).toBeVisible();
    await dialog(page).getByRole('button', { name: 'Ακύρωση' }).click();
    await expect(dialog(page)).toHaveCount(0);
  }
  await page.waitForTimeout(1000);
  expect(sent, 'no expense written').toEqual([]);
  expect(
    (await building()).expenses.filter((e) => e.name === REFUSED)
  ).toHaveLength(0);
});

test('110 F3 — a stored 1234,5 opened and saved untouched is sent back as 1234.5', async ({
  page
}) => {
  await openExpenses(page);
  await page
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name: STORED, exact: true }) })
    .getByRole('button', { name: 'Επεξεργασία' })
    .click();
  await expect(dialog(page).locator('#amount')).toHaveValue('1234,5');
  const patch = page.waitForRequest(
    (r) => r.method() === 'PATCH' && /\/expenses/.test(r.url())
  );
  await dialog(page)
    .getByRole('button', { name: 'Ενημέρωση', exact: true })
    .click();
  expect((await patch).postDataJSON().amount).toBe(1234.5);
});

test('110 P1 — the month box «1.234»: 1234 sent, shares 493,60 / 431,90 / 308,50', async ({
  page
}) => {
  await openExpenses(page);
  await expect(waterBox(page)).toHaveAttribute('inputmode', 'decimal');
  await waterBox(page).fill('');
  await waterBox(page).pressSequentially('1.234');
  const save = page.waitForRequest(
    (r) => r.method() === 'POST' && /monthly-statement/.test(r.url())
  );
  await page
    .locator(`[data-cy=tenantExpenseRow][data-expense="${waterId}"]`)
    .getByRole('button', { name: 'Αποθήκευση' })
    .click();
  const body = (await save).postDataJSON();
  expect(
    body.expenses.find((e: { expenseId: string }) => e.expenseId === waterId)
      .amount
  ).toBe(1234);
  await expect.poll(waterShares).toEqual([493.6, 431.9, 308.5]);
});

test('110 P2 — the month box «-50» and «1,234»: marked, said why, the month not saved', async ({
  page
}) => {
  await openExpenses(page);
  const before = await waterShares();
  const sent = watchWrites(page);
  for (const typed of ['-50', '1,234']) {
    await waterBox(page).fill('');
    await waterBox(page).pressSequentially(typed);
    await expect(waterBox(page)).toHaveValue(typed);
    await expect(waterBox(page)).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('[data-cy=amountRefused]')).toHaveText(
      `Καταχωρίστε έγκυρο ποσό για ${WATER}`
    );
    await page
      .locator(`[data-cy=tenantExpenseRow][data-expense="${waterId}"]`)
      .getByRole('button', { name: 'Αποθήκευση' })
      .click();
  }
  await page.waitForTimeout(1500);
  expect(sent, 'no statement written').toEqual([]);
  expect(await waterShares()).toEqual(before);
});
