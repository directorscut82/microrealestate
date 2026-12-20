/**
 * What was paid for an owner's line of an apartment stays with that line (order TAGF).
 *
 * Every owner payment is tagged with the key its payer had that day (his name and ΑΦΜ). When the
 * ΑΦΜ on his line was corrected in the unit form, the tag matched nobody: the «Ιδιοκτήτες» list and
 * his page divided his payment between the apartment's owners (A and B both read 40,00 € paid),
 * and the same payment typed again in the window was recorded a second time. Now:
 *  - 100.1  A pays 50,00 € in the owner payment window (B has paid 30,00 €);
 *  - 100.2  A's ΑΦΜ is corrected in «Επεξεργασία Μονάδας»: the list reads A 50,00 € / 70,00 €
 *           «Οφειλές: 20,00 €» and B 30,00 € / 70,00 € «Οφειλές: 40,00 €»; A's page the same;
 *  - 100.3  the repair's title is edited (its rows are re-divided): the same figures;
 *  - 100.4  A types the same payment again in the window on his page: the Greek «έχει ήδη
 *           καταγραφεί» warning, nothing recorded.
 *
 * Μ1 is owned A 50 % / B 50 %; a repair of 100 for the owners and, recorded after the payments, an
 * owner-only charge of 40 on Μ1 (A 20 / B 20). Built with the requests the screens send, in the TEST
 * organisation, in the current LOCAL month. Self-cleaning: the fixtures (E2E-TAGF-…) are removed
 * before and after the run.
 */
import {
  APIRequestContext,
  Page,
  expect,
  request,
  test
} from '@playwright/test';
import { getAccessToken } from './lib/api';
import {
  monthRef,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const REALM_NAME = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';
const PREFIX = 'E2E-TAGF';
const NOW = monthRef(0);
const ADDRESS = { street1: 'ΟΔΟΣ ΓΑΜΑ 100', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' };

type Owner = { name: string; taxId: string; percentage: number };
const A: Owner = { name: `${PREFIX}-ΑΛΦΑ`, taxId: '999000061', percentage: 50 };
const A_FIXED: Owner = { ...A, taxId: '999000062' };
const B: Owner = { name: `${PREFIX}-ΒΗΤΑ`, taxId: '999000063', percentage: 50 };
const ownerKey = (o: Owner) => `n:${o.name.trim().toLowerCase()}|${o.taxId}`;
const enc = encodeURIComponent;
const q = (s: string) => s.replace(/"/g, '\\"');
// a figure as the screen prints it (its spaces may be non-breaking)
const rx = (s: string) => new RegExp(s.replace(/ /g, '\\s*'));
// the owner rows as the unit form keeps them
const formOwner = (o: Owner) => ({ ...o, phone: '', email: '', iban: '' });

test.describe.configure({ mode: 'serial', timeout: 4 * 60_000 });

let api: APIRequestContext;
let token = '';
let realmId = '';
let buildingId = '';
let repairId = '';
let m1 = '';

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

async function must(
  method: 'post' | 'patch' | 'get',
  path: string,
  data?: unknown
) {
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

// the repair form: RepairList.js sends the whole form, the repair's _id and the building's __v
const REPAIR = {
  description: '',
  category: 'plumbing',
  status: 'completed',
  urgency: 'normal',
  estimatedCost: 100,
  actualCost: 0,
  chargeableTo: 'owners',
  chargeOwnerWhenVacant: false,
  allocationMethod: 'equal',
  contractorId: '',
  completionDate: '',
  invoiceDocumentId: null,
  affectedUnitIds: [] as string[]
};

// what the owners list (the api the «Ιδιοκτήτες» page reads) says of an owner: [paid, owes]
async function figures(o: Owner) {
  const list = (await must('get', '/owners')) as Array<{
    ownerKey: string;
    totalPaid: number;
    totalOutstanding: number;
  }>;
  const s = list.find((x) => x.ownerKey === ownerKey(o));
  return s ? [s.totalPaid, s.totalOutstanding] : null;
}

// the «Ιδιοκτήτες» list in Greek, narrowed to the fixture through its search box
async function expectOwnersList(
  page: Page,
  rows: Array<[Owner, string, string]>
) {
  await page.goto(`el/${enc(REALM_NAME)}/owners`);
  await expect(page.locator('[data-cy=ownersPage]')).toBeVisible({
    timeout: 60_000
  });
  await page.locator('[data-cy=globalSearchField]').fill(`${PREFIX}-`);
  await expect(page).toHaveURL(new RegExp(`search=${enc(`${PREFIX}-`)}`), {
    timeout: 30_000
  });
  for (const [o, paidOfCharged, owes] of rows) {
    const row = page
      .getByRole('row')
      .filter({ has: page.locator(`:text-is("${o.name}")`) });
    await expect(row, `the row of ${o.name}`).toHaveCount(1, {
      timeout: 30_000
    });
    // the «paid / charged» cell, whole (the unit count is the cell before it)
    const paidCell = row
      .getByRole('cell')
      .filter({ hasText: /€\s*\/\s*[\d.,]+\s*€/ });
    await expect(paidCell).toHaveCount(1);
    await expect(paidCell).toHaveText(
      new RegExp(`^\\s*${rx(paidOfCharged).source}\\s*$`)
    );
    await expect(row).toContainText(rx(`Οφειλές: ${owes}`));
  }
}
async function expectOwnerPage(
  page: Page,
  o: Owner,
  paid: string,
  owes: string
) {
  await page.goto(`el/${enc(REALM_NAME)}/owners/${enc(ownerKey(o))}`);
  const root = page.locator('[data-cy=ownerDetailPage]');
  await expect(root).toBeVisible({ timeout: 60_000 });
  await expect(root).toContainText(rx(`Πληρωμές: ${paid}`), {
    timeout: 30_000
  });
  await expect(root).toContainText(rx(`Οφειλές: ${owes}`));
}
// one payment in the owner payment window: amount only, every other field as the window opens
// (today, transfer, no reference), so the same payment typed again carries the same identity
async function payInTheWindow(page: Page, amount: number) {
  await page
    .getByRole('button', { name: 'Καταχώρηση πληρωμής ιδιοκτήτη' })
    .click();
  await page.getByRole('button', { name: 'Προσθήκη καταβολής' }).click();
  const input = page.locator('[id="ownerPay.0.amount"]');
  await expect(input).toBeVisible({ timeout: 10_000 });
  await input.fill(String(amount));
  const answered = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/owners/') &&
      r.url().includes('/payment') &&
      r.request().method() === 'POST',
    { timeout: 30_000 }
  );
  await page.getByRole('button', { name: 'Εκτέλεση', exact: true }).click();
  const r = await answered;
  expect(r.status(), 'the payment request').toBe(200);
  return (await r.json()) as {
    allocatedTotal?: number;
    alreadyRecorded?: boolean;
  };
}

test.beforeAll(async () => {
  test.skip(mongoExec('print("ok")') === null, 'no way to clean the database');
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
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
      atakPrefix: '999100',
      address: ADDRESS
    })
  )._id as string;
  m1 = (
    await must('post', '/properties', {
      name: `${PREFIX}-Μ1`,
      type: 'apartment',
      surface: 60,
      address: ADDRESS
    })
  )._id as string;
  await must('post', `/buildings/${buildingId}/units`, {
    atakNumber: '99910000001',
    unitLabel: `${PREFIX}-Μ1`,
    propertyId: m1,
    occupancyType: 'vacant',
    isManaged: true,
    surface: 60,
    floor: 1,
    generalThousandths: 500,
    heatingThousandths: 500,
    elevatorThousandths: 500,
    owners: [formOwner(A), formOwner(B)]
  });
  const b = await must('post', `/buildings/${buildingId}/repairs`, {
    ...REPAIR,
    title: `${PREFIX}-ΕΠΙΣΚΕΥΗ`,
    chargeTerm: NOW.term
  });
  repairId = (b.repairs as Array<{ _id: string; title: string }>).find(
    (r) => r.title === `${PREFIX}-ΕΠΙΣΚΕΥΗ`
  )!._id;
  // B pays 30 (as his window sends it, automatic)
  const pb = await api.post(
    `${GATEWAY}/api/v2/owners/${enc(ownerKey(B))}/payment`,
    {
      headers: auth(),
      data: {
        payment: {
          date: NOW.day(1),
          amount: 30,
          type: 'transfer',
          reference: `${PREFIX}-ΑΝΑΦ-B`,
          description: '',
          txnId: 'E2ETAGFB0000001'
        }
      }
    }
  );
  expect(pb.status(), 'B pays 30').toBe(200);
});

test.afterAll(async () => {
  removeFixtures();
  if (api) await api.dispose();
});

test('100.1 — A pays 50,00 € in the owner payment window', async ({ page }) => {
  await signIn(page);
  await page.goto(`el/${enc(REALM_NAME)}/owners/${enc(ownerKey(A))}`);
  await expect(page.locator('[data-cy=ownerDetailPage]')).toBeVisible({
    timeout: 60_000
  });
  const body = await payInTheWindow(page, 50);
  expect(body.alreadyRecorded).toBeFalsy();
  expect(body.allocatedTotal).toBe(50);
  // recorded after the payments: an owner-only charge of 40 on Μ1, 20 for each co-owner
  await must('post', `/buildings/${buildingId}/expenses`, {
    name: `${PREFIX}-ΔΑΠΑΝΗ-X`,
    type: 'cleaning',
    amount: 0,
    ownerAmount: 40,
    trackOwnerExpense: true,
    isRecurring: false,
    allocationMethod: 'single_unit',
    customAllocations: [{ propertyId: m1, value: 1 }],
    startTerm: NOW.term
  });
  expect(await figures(A), 'A paid 50, owes 20').toEqual([50, 20]);
  expect(await figures(B), 'B paid 30, owes 40').toEqual([30, 40]);
});

test("100.2 — A's ΑΦΜ corrected in «Επεξεργασία Μονάδας»: the list and his page keep his 50,00 € and B's 30,00 €", async ({
  page
}) => {
  await signIn(page);
  await page.goto(`el/${enc(REALM_NAME)}/buildings/${buildingId}`);
  await page.locator('[data-cy=unitsTab]').click();
  const row = page.locator('[data-cy=buildingUnitRow]');
  await expect(row).toHaveCount(1, { timeout: 60_000 });
  await row.getByRole('button', { name: 'Επεξεργασία' }).click();
  const taxId = page.locator('input[name="owners.0.taxId"]');
  await expect(taxId).toHaveValue(A.taxId, { timeout: 30_000 });
  await taxId.fill(A_FIXED.taxId);
  const saved = page.waitForResponse(
    (r) =>
      r.url().includes(`/buildings/${buildingId}/units/`) &&
      r.request().method() === 'PATCH',
    { timeout: 60_000 }
  );
  await page.getByRole('button', { name: 'Ενημέρωση', exact: true }).click();
  expect((await saved).status(), 'the save of the unit').toBe(200);

  await expectOwnersList(page, [
    [A_FIXED, '50,00 € / 70,00 €', '20,00 €'],
    [B, '30,00 € / 70,00 €', '40,00 €']
  ]);
  await expectOwnerPage(page, A_FIXED, '50,00 €', '20,00 €');
});

test("100.3 — the repair's title edited: the same figures", async ({
  page
}) => {
  const b = await must('get', `/buildings/${buildingId}`);
  const r = (b.repairs as Array<Record<string, unknown>>).find(
    (x) => x._id === repairId
  )!;
  await must('patch', `/buildings/${buildingId}/repairs/${repairId}`, {
    ...REPAIR,
    title: `${PREFIX}-ΕΠΙΣΚΕΥΗ ΣΩΛΗΝΑ`,
    status: r.status,
    estimatedCost: r.estimatedCost,
    chargeableTo: r.chargeableTo,
    chargeOwnerWhenVacant: r.chargeOwnerWhenVacant,
    allocationMethod: r.allocationMethod,
    chargeTerm: Number(r.chargeTerm),
    _id: repairId,
    ...(typeof b.__v === 'number' ? { __v: b.__v } : {})
  });
  await signIn(page);
  await expectOwnersList(page, [
    [A_FIXED, '50,00 € / 70,00 €', '20,00 €'],
    [B, '30,00 € / 70,00 €', '40,00 €']
  ]);
  await expectOwnerPage(page, A_FIXED, '50,00 €', '20,00 €');
});

test('100.4 — A types the same payment again in the window on his page: nothing is recorded', async ({
  page
}) => {
  await signIn(page);
  await page.goto(`el/${enc(REALM_NAME)}/owners/${enc(ownerKey(A_FIXED))}`);
  await expect(page.locator('[data-cy=ownerDetailPage]')).toBeVisible({
    timeout: 60_000
  });
  const body = await payInTheWindow(page, 50);
  expect(
    body.alreadyRecorded,
    'recognised as the payment already recorded'
  ).toBe(true);
  await expect(
    page.getByText(/έχει ήδη καταγραφεί/).first(),
    'the Greek warning'
  ).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/^Καταγράφηκε καταβολή/)).toHaveCount(0);
  expect(await figures(A_FIXED), 'A still paid 50, owes 20').toEqual([50, 20]);
  expect(await figures(B), 'B still paid 30, owes 40').toEqual([30, 40]);
});
