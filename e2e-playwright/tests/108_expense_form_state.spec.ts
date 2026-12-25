/**
 * The expense form opens with what it should, never with what was last looked at (order EXPFORM).
 *
 * The building page mounts ONE expense dialog for «Προσθήκη Δαπάνης» and the pencil, and its form
 * outlived a close. After an expense was merely opened and cancelled, «Προσθήκη Δαπάνης» came up
 * filled with it and one press created a duplicate that charged the tenants twice; Escape kept
 * unsaved typing for the next opening; an edit showed 0 / 0 for its per-unit figures after an
 * expense of another method was opened; changing «Τύπος» picked «Ισομερής» by its place in a list.
 *
 * Built with the requests the screens send (a building of its own, two apartments, a «Σταθερό» of
 * 40 + 35 and an «Ισομερής» of 100), in the TEST organisation. Self-cleaning: the fixtures
 * (E2E-EXPFORM-…) are removed before and after the run.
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
const PREFIX = 'E2E-EXPFORM';
const ATAK = '999108';
const ADDRESS = { street1: 'ΟΔΟΣ ΓΑΜΑ 108', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' };
const FIXED = `${PREFIX}-ΣΤΑΘΕΡΟ`;
const EQUAL = `${PREFIX}-ΙΣΟΜΕΡΗΣ`;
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
  _id: string;
  name: string;
  amount: number;
  allocationMethod: string;
  customAllocations?: Array<{ propertyId: string; value: number }>;
};
const stored = async (): Promise<Expense[]> =>
  (await must('get', `/buildings/${buildingId}`)).expenses;
const shape = (e: Expense) => ({
  name: e.name,
  amount: e.amount,
  allocationMethod: e.allocationMethod,
  customAllocations: (e.customAllocations || []).map((a) => [
    String(a.propertyId),
    a.value
  ])
});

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
  for (const [i, label] of ['Δ1', 'Δ2'].entries()) {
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
      generalThousandths: 500
    });
  }
  const startTerm = monthRef(0).term;
  await must('post', `/buildings/${buildingId}/expenses`, {
    name: FIXED,
    type: 'other',
    amount: 75,
    isRecurring: true,
    allocationMethod: 'fixed',
    customAllocations: [
      { propertyId: flats[0], value: 40 },
      { propertyId: flats[1], value: 35 }
    ],
    startTerm
  });
  await must('post', `/buildings/${buildingId}/expenses`, {
    name: EQUAL,
    type: 'other',
    amount: 100,
    isRecurring: true,
    allocationMethod: 'equal',
    startTerm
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
  await expect(page.getByRole('row').filter({ hasText: FIXED })).toHaveCount(
    1,
    {
      timeout: 60_000
    }
  );
}
async function pencil(page: Page, name: string) {
  await page
    .getByRole('row')
    .filter({ has: page.getByRole('cell', { name, exact: true }) })
    .getByRole('button', { name: 'Επεξεργασία' })
    .click();
  await expect(dialog(page).locator('#name')).toHaveValue(name);
}
const combo = (page: Page, i: number) =>
  dialog(page).getByRole('combobox').nth(i);
async function choose(page: Page, i: number, option: string) {
  await combo(page, i).click();
  await page.getByRole('option', { name: option, exact: true }).click();
  await expect(combo(page, i)).toContainText(option);
}
const allocations = (page: Page) =>
  dialog(page).locator('input[name^="customAllocations."][name$=".value"]');

test('108 B1 — pencil, «Ακύρωση», «Προσθήκη Δαπάνης»: an empty form, and «Προσθήκη» creates no second expense', async ({
  page
}) => {
  const before = await stored();
  await openExpenses(page);
  await pencil(page, FIXED);
  await dialog(page).getByRole('button', { name: 'Ακύρωση' }).click();
  await expect(dialog(page)).toHaveCount(0);
  await page.locator('[data-cy=addExpense]').click();
  await expect(dialog(page)).toContainText('Προσθήκη Δαπάνης');
  await expect(dialog(page).locator('#name')).toHaveValue('');
  await expect(allocations(page)).toHaveCount(0);
  const posts: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && /\/expenses$/.test(r.url()))
      posts.push(r.url());
  });
  await dialog(page)
    .getByRole('button', { name: 'Προσθήκη', exact: true })
    .click();
  await expect(dialog(page).getByText('Απαιτείται').first()).toBeVisible();
  await page.waitForTimeout(1500);
  expect(posts, 'no expense is sent').toEqual([]);
  expect((await stored()).map(shape)).toEqual(before.map(shape));
});

test('108 B17 + B13 — Escape forgets the typing; the «Σταθερό» opened after the «Ισομερής» shows and saves its per-unit figures', async ({
  page
}) => {
  const before = await stored();
  await openExpenses(page);
  await pencil(page, EQUAL);
  await dialog(page).locator('#amount').fill('777');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await pencil(page, EQUAL);
  await expect(dialog(page).locator('#amount')).toHaveValue('100');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await pencil(page, FIXED);
  await expect(allocations(page)).toHaveCount(2);
  await expect(allocations(page).nth(0)).toHaveValue('40');
  await expect(allocations(page).nth(1)).toHaveValue('35');
  const patch = page.waitForRequest(
    (r) => r.method() === 'PATCH' && /\/expenses/.test(r.url())
  );
  await dialog(page)
    .getByRole('button', { name: 'Ενημέρωση', exact: true })
    .click();
  const sent = (await patch).postDataJSON();
  expect(sent.customAllocations.map((a: { value: number }) => a.value)).toEqual(
    [40, 35]
  );
  await expect(dialog(page)).toHaveCount(0);
  await expect
    .poll(async () => (await stored()).map(shape))
    .toEqual(before.map(shape));
});

test('108 B14 — «Κοινόχρηστο Ρεύμα / Γενικά Χιλιοστά» → «Ρεύμα διαμερίσματος» gives «Συγκεκριμένη μονάδα» with no unit, → «Θέρμανση» gives no method', async ({
  page
}) => {
  await openExpenses(page);
  await page.locator('[data-cy=addExpense]').click();
  await choose(page, 0, 'Κοινόχρηστο Ρεύμα');
  await choose(page, 1, 'Γενικά Χιλιοστά');
  await choose(page, 0, 'Ρεύμα διαμερίσματος');
  await expect(combo(page, 1)).toHaveText('Συγκεκριμένη μονάδα');
  await expect(combo(page, 2)).toHaveText('Επιλογή μονάδας');
  await choose(page, 0, 'Κοινόχρηστο Ρεύμα');
  await choose(page, 1, 'Γενικά Χιλιοστά');
  await choose(page, 0, 'Θέρμανση');
  await expect(combo(page, 1)).toHaveText('Επιλέξτε μέθοδο κατανομής');
});
