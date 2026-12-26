/**
 * The expense form cannot state a contradiction with «Κυμαινόμενο ποσό» (order FORMWORDS, W4).
 *
 * With the switch on, «Ποσό» could still be typed (the api refuses that save since VARIABLE-1);
 * with «Σταθερό» the form showed «Ποσό» and the switch although the charge ignores the one and
 * the api refuses the other; and «Σταθερό» was missing from the method list of a new expense
 * until a «Ποσό» was typed. Now: the switch on locks «Ποσό» at 0 (F1); with «Σταθερό» neither is
 * shown and a new one is sent with amount 0, not κυμαινόμενο (F2); «Σταθερό» is offered at once
 * and withheld only while the switch is on (F3); an expense stored with a contradiction opens as
 * stored and the api's refusal says what to do (F5).
 *
 * A building of its own with three flats in the TEST organisation. Self-cleaning: the fixtures
 * (E2E-FORMCTL-…) are removed before and after the run.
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
const PREFIX = 'E2E-FORMCTL';
const ATAK = '999116';
const ADDRESS = { street1: 'ΟΔΟΣ ΑΛΦΑ 116', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' };
const CONTRADICTION = `${PREFIX}-ΚΥΜ-100`;
const NEW_FIXED = `${PREFIX}-ΝΕΟ-ΣΤΑΘΕΡΟ`;
const enc = encodeURIComponent;
const q = (s: string) => s.replace(/"/g, '\\"');

test.describe.configure({ mode: 'serial', timeout: 4 * 60_000 });

let api: APIRequestContext;
let token = '';
let realmId = '';
let buildingId = '';
const flats: string[] = [];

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

type Expense = {
  name: string;
  amount: number;
  isVariable?: boolean;
  allocationMethod: string;
  customAllocations?: Array<{ propertyId: string; value: number }>;
};
const storedOne = async (name: string) =>
  ((await must('get', `/buildings/${buildingId}`)).expenses as Expense[]).find(
    (e) => e.name === name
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
  for (const [i, label] of ['Δ1', 'Δ2', 'Δ3'].entries()) {
    const p = (
      await must('post', '/properties', {
        name: `${PREFIX}-${label}`,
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
      generalThousandths: [400, 350, 250][i]
    });
  }
  // A contradiction the api refuses since VARIABLE-1, so it goes straight into the database,
  // as an expense stored before then would be.
  const out = mongoExec(`
    var b = db.buildings.findOne({_id: ObjectId("${buildingId}")});
    db.buildings.updateOne({_id: b._id}, {$push: {expenses: {
      _id: ObjectId(), name: "${q(CONTRADICTION)}", type: "other", amount: 100,
      allocationMethod: "equal", isRecurring: true, isVariable: true,
      startTerm: ${monthRef(0).term}, customAllocations: [],
      trackOwnerExpense: false, ownerAmount: 0, chargeOwnerWhenVacant: false
    }}});
    print("seeded");
  `);
  expect(out, 'the contradiction is in the database').toContain('seeded');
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
  await expect(page.locator('[data-cy=addExpense]')).toBeVisible({
    timeout: 60_000
  });
}
const combo = (page: Page, i: number) =>
  dialog(page).getByRole('combobox').nth(i);
async function options(page: Page, i: number) {
  await combo(page, i).click();
  const list = page.getByRole('listbox');
  await expect(list).toBeVisible();
  const labels = (await list.getByRole('option').allInnerTexts()).map((t) =>
    t.trim()
  );
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  return labels;
}
async function choose(page: Page, i: number, option: string) {
  await combo(page, i).click();
  await page.getByRole('option', { name: option, exact: true }).click();
  await expect(combo(page, i)).toContainText(option);
}
async function newExpense(page: Page, name: string) {
  await page.locator('[data-cy=addExpense]').click();
  await expect(dialog(page)).toContainText('Προσθήκη Δαπάνης');
  await dialog(page).locator('#name').fill(name);
  await choose(page, 0, 'Λοιπά');
}

test('116 F3 — a new expense at «Ποσό» 0 offers «Σταθερό» at once; the switch on withholds it', async ({
  page
}) => {
  await openExpenses(page);
  await newExpense(page, `${PREFIX}-F3`);
  await expect(dialog(page).locator('#amount')).toHaveValue('0');
  expect(await options(page, 1)).toContain('Σταθερό');
  await choose(page, 1, 'Ισομερής');
  await dialog(page).locator('#isVariable').click();
  expect(await options(page, 1)).not.toContain('Σταθερό');
  await dialog(page).locator('#isVariable').click();
  expect(await options(page, 1)).toContain('Σταθερό');
  await page.keyboard.press('Escape');
});

test('116 F1 — the switch on locks «Ποσό» at 0; off gives back the amount, editable', async ({
  page
}) => {
  await openExpenses(page);
  await newExpense(page, `${PREFIX}-F1`);
  const amount = dialog(page).locator('#amount');
  await amount.fill('100');
  await choose(page, 1, 'Ισομερής');
  await dialog(page).locator('#isVariable').click();
  await expect(amount).toHaveValue('0');
  await expect(amount).not.toBeEditable();
  await dialog(page).locator('#isVariable').click();
  await expect(amount).toHaveValue('100');
  await expect(amount).toBeEditable();
  await page.keyboard.press('Escape');
});

test('116 F2 — «Σταθερό» shows neither «Ποσό» nor the switch; a new one is sent with amount 0, not κυμαινόμενο', async ({
  page
}) => {
  await openExpenses(page);
  await newExpense(page, NEW_FIXED);
  await choose(page, 1, 'Σταθερό');
  const figures = dialog(page).locator(
    'input[name^="customAllocations."][name$=".value"]'
  );
  await expect(figures).toHaveCount(3);
  for (const [i, v] of ['30', '20', '10'].entries())
    await figures.nth(i).fill(v);
  await expect(dialog(page).locator('#amount')).toHaveCount(0);
  await expect(dialog(page).locator('#isVariable')).toHaveCount(0);
  const post = page.waitForRequest(
    (r) => r.method() === 'POST' && /\/expenses$/.test(r.url())
  );
  await dialog(page)
    .getByRole('button', { name: 'Προσθήκη', exact: true })
    .click();
  const sent = (await post).postDataJSON();
  expect({ amount: sent.amount, isVariable: sent.isVariable }).toEqual({
    amount: 0,
    isVariable: false
  });
  await expect(dialog(page)).toHaveCount(0);
  await expect
    .poll(async () => {
      const e = await storedOne(NEW_FIXED);
      return e && [e.amount, e.isVariable, e.allocationMethod];
    })
    .toEqual([0, false, 'fixed']);
});

test('116 F5 — an expense stored κυμαινόμενο with 100 opens as stored; saved untouched it is refused and stays as it was', async ({
  page
}) => {
  const before = await storedOne(CONTRADICTION);
  await openExpenses(page);
  await page
    .getByRole('row')
    .filter({
      has: page.getByRole('cell', { name: CONTRADICTION, exact: true })
    })
    .getByRole('button', { name: 'Επεξεργασία' })
    .click();
  await expect(dialog(page).locator('#name')).toHaveValue(CONTRADICTION);
  await expect(dialog(page).locator('#isVariable')).toHaveAttribute(
    'aria-checked',
    'true'
  );
  await expect(dialog(page).locator('#amount')).toHaveValue('100');
  await expect(dialog(page).locator('#amount')).toBeEditable();
  const patch = page.waitForResponse(
    (r) => r.request().method() === 'PATCH' && /\/expenses/.test(r.url())
  );
  await dialog(page)
    .getByRole('button', { name: 'Ενημέρωση', exact: true })
    .click();
  expect((await patch).status()).toBe(422);
  await expect(
    page.getByText(
      'Μια δαπάνη με κυμαινόμενο ποσό δεν έχει σταθερό «Ποσό». Αφήστε το «Ποσό» 0 ή απενεργοποιήστε το «Κυμαινόμενο ποσό».'
    )
  ).toBeVisible();
  expect(await storedOne(CONTRADICTION)).toEqual(before);
});
