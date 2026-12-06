/**
 * WHAT OWNERS OWE TODAY: «Ιδιοκτήτες», one owner's page and the owners' export (order F2P).
 *
 * «Οφειλές» is what has come due and is not paid, as on «Ενοίκια»: the rows of every month
 * up to this one, the years before included; a month that has not come is never owed. The
 * list, the page's header and the export used to add EVERY stored row (the landlord's
 * buildings hold charges written months ahead), and the export held the year's rows only.
 * What is LISTED per month stays as it was: the page still opens next month and shows its
 * charge, and its payment window is still reachable.
 *
 * Two buildings of the test organisation, one unit and one owner each, rows seeded in the
 * database (the daily job never stores a month to come; a monthly-statement save can):
 *
 *   owner 1:  November of the YEAR BEFORE  50 €   (unpaid)
 *             this month                  120 €   (unpaid)
 *             next month                   70 €   (unpaid)
 *   owner 2:  next month only             60 €
 *
 * The list reads 0 € / 170 € «Οφειλές: 170,00 €» for owner 1 (it read 240 €) and «Χωρίς έξοδα
 * ιδιοκτήτη» for owner 2; the export of this year holds 50 € before January, 120 € on this
 * month, nothing on the next one, 170 € in all. Months are the clock's, in the local calendar.
 * Self-cleaning: both buildings are removed before and after.
 */
import { expect, request, test } from '@playwright/test';
import { getAccessToken } from './lib/api';
import {
  monthRef,
  parseEuro,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';
import { readSettlements } from './lib/settlements';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const REALM_NAME = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';

const OWNER_1 = { name: 'E2E88-Owner-Now', taxId: '999000088' };
const OWNER_2 = { name: 'E2E88-Owner-Later', taxId: '999000089' };
const B1 = 'aa0000000000000000008801';
const B2 = 'aa0000000000000000008802';
const P1 = 'aa0000000000000000008811';
const P2 = 'aa0000000000000000008812';

const THIS = monthRef(0);
const NEXT = monthRef(1);
const LAST_NOVEMBER = (THIS.year - 1) * 1000000 + 110100;
const OLD = 50;
const NOW = 120;
const LATER = 70;
const ONLY_LATER = 60;
const OWED = OLD + NOW;

const ownerKey = (o: { name: string; taxId: string }) =>
  `n:${o.name.toLowerCase()}|${o.taxId}`;

test.describe.configure({ mode: 'serial', timeout: 3 * 60_000 });

function building(
  id: string,
  name: string,
  property: string,
  owner: { name: string; taxId: string },
  rows: { term: number; amount: number }[]
) {
  const expense = id.slice(0, -2) + 'e1';
  return `
    db.buildings.insertOne({
      _id: ObjectId("${id}"), realmId: rid, name: "${name}", atakPrefix: "E2E88",
      address: { street1: "T", city: "T", zipCode: "00000" },
      units: [
        { _id: ObjectId(), atakNumber: "${name}-U1", isManaged: true, occupancyType: "owner_occupied", propertyId: "${property}", generalThousandths: 1000, surface: 60, monthlyCharges: [],
          owners: [{ type: "external", percentage: 100, name: "${owner.name}", taxId: "${owner.taxId}" }] }
      ],
      expenses: [
        { _id: ObjectId("${expense}"), name: "${name}-Fee", type: "management_fee", amount: 0, allocationMethod: "equal", isRecurring: true, startTerm: ${LAST_NOVEMBER}, customAllocations: [], trackOwnerExpense: true, ownerAmount: 0 }
      ],
      ownerMonthlyExpenses: [
        ${rows
          .map(
            (r) =>
              `{ _id: ObjectId(), expenseId: "${expense}", term: ${r.term}, amount: ${r.amount}, source: "expense", description: "${name}-Fee", paid: false, paidDate: null, payments: [] }`
          )
          .join(',\n        ')}
      ],
      createdDate: new Date(), updatedDate: new Date(), __v: 0
    });`;
}

function seed(): string {
  return String(
    mongoExec(`
    var r = db.realms.findOne({name: "${REALM_NAME.replace(/"/g, '\\"')}"});
    if (!r) { print("NO_REALM"); quit(); }
    var rid = String(r._id.valueOf());
    db.buildings.deleteMany({_id: {$in: [ObjectId("${B1}"), ObjectId("${B2}")]}});
    ${building(B1, 'E2E88-Bld-Now', P1, OWNER_1, [
      { term: LAST_NOVEMBER, amount: OLD },
      { term: THIS.term, amount: NOW },
      { term: NEXT.term, amount: LATER }
    ])}
    ${building(B2, 'E2E88-Bld-Later', P2, OWNER_2, [
      { term: NEXT.term, amount: ONLY_LATER }
    ])}
    print(rid);
  `)
  );
}

function removeBuildings() {
  mongoExec(
    `db.buildings.deleteMany({_id: {$in: [ObjectId("${B1}"), ObjectId("${B2}")]}}); print("cleaned");`
  );
}

let realmId = '';
let token = '';
const auth = () => ({
  Authorization: `Bearer ${token}`,
  organizationid: realmId
});

test.beforeAll(async () => {
  test.skip(mongoExec('print("ok")') === null, 'no way to seed the database');
  const lastLine = seed()
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .pop()!;
  expect(lastLine, 'the test organisation').not.toBe('NO_REALM');
  realmId = (lastLine.match(/[a-f0-9]{24}/i) || [''])[0];
  expect(realmId).toBeTruthy();
  const api = await request.newContext();
  token = await getAccessToken(api);
  await api.dispose();
});

test.afterAll(async () => {
  removeBuildings();
});

test.beforeEach(() => {
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
});

test('88.1 — the owners list as the api serves it: what has come, not what is stored', async () => {
  const api = await request.newContext();
  const r = await api.get(`${GATEWAY}/api/v2/owners`, { headers: auth() });
  expect(r.status()).toBe(200);
  const owners = (await r.json()) as Array<{
    name: string;
    totalAmount: number;
    totalPaid: number;
    totalOutstanding: number;
  }>;
  const of = (o: { name: string }) => owners.find((x) => x.name === o.name);
  expect(of(OWNER_1), 'owner 1').toMatchObject({
    totalAmount: OWED,
    totalPaid: 0,
    totalOutstanding: OWED
  });
  // only a month to come is stored: nothing has come
  expect(of(OWNER_2), 'owner 2').toMatchObject({
    totalAmount: 0,
    totalPaid: 0,
    totalOutstanding: 0
  });
  await api.dispose();
});

test('88.2 — «Ιδιοκτήτες» on the Greek screen: every item adds up, and says «Χωρίς έξοδα» when nothing has come', async ({
  page
}) => {
  await signIn(page);
  await page.goto(`el/${encodeURIComponent(REALM_NAME)}/owners`);
  await expect(page.locator('[data-cy=ownersPage]')).toBeVisible({
    timeout: 60_000
  });
  const card = (name: string) =>
    page.getByRole('row').filter({ hasText: name });
  const first = card(OWNER_1.name);
  await expect(first).toContainText('Οφειλές', { timeout: 30_000 });
  const money = (await first.innerText()).match(/\d[\d.]*,\d{2}/g) || [];
  // «Πληρωμένα έξοδα ιδιοκτήτη 0,00 € / 170,00 €» and the badge «Οφειλές: 170,00 €»
  expect(money.map(parseEuro)).toEqual([0, OWED, OWED]);

  const second = card(OWNER_2.name);
  await expect(second).toContainText('Χωρίς έξοδα ιδιοκτήτη');
  expect((await second.innerText()).match(/\d[\d.]*,\d{2}/g)).toBeNull();
});

test("88.3 — one owner's page: the header counts what has come, next month is still listed and opens", async ({
  page
}) => {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(REALM_NAME)}/owners/${encodeURIComponent(ownerKey(OWNER_1))}`
  );
  const root = page.locator('[data-cy=ownerDetailPage]');
  await expect(root).toBeVisible({ timeout: 60_000 });
  await expect(root.getByText('Πληρωμένα έξοδα ιδιοκτήτη')).toBeVisible();
  const header = root
    .locator('div.space-y-2')
    .filter({ hasText: 'Πληρωμές:' })
    .first();
  const text = await header.innerText();
  expect(
    (text.match(/\d[\d.]*,\d{2}/g) || []).map(parseEuro),
    'paid / total, «Πληρωμές», «Οφειλές»'
  ).toEqual([0, OWED, 0, OWED]);

  // this month shows its charge …
  await expect(root.getByText(/120,00/).first()).toBeVisible();
  // … and next month, which has not come, is still there to open
  await page.getByRole('button', { name: 'Επόμενος μήνας' }).click();
  await expect(
    root.getByText(`${String(NEXT.month).padStart(2, '0')}/${NEXT.year}`, {
      exact: true
    })
  ).toBeVisible();
  await expect(root.getByText(/70,00/).first()).toBeVisible();
});

test('88.4 — an owner whose only charge is next month: no «Οφειλές», yet the page and the payment window open', async ({
  page
}) => {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(REALM_NAME)}/owners/${encodeURIComponent(ownerKey(OWNER_2))}`
  );
  const root = page.locator('[data-cy=ownerDetailPage]');
  await expect(root).toBeVisible({ timeout: 60_000 });
  const pay = page.getByRole('button', {
    name: 'Καταχώρηση πληρωμής ιδιοκτήτη'
  });
  await expect(pay, 'the window lists next month: it opens').toBeEnabled();
  await pay.click();
  await expect(
    page.getByRole('dialog').getByText(/60,00/).first(),
    "next month's charge is in the window"
  ).toBeVisible({ timeout: 30_000 });
});

test('88.5 — the export of this year: the column of earlier years, this month, nothing of the months to come', async () => {
  const api = await request.newContext();
  const r = await api.get(
    `${GATEWAY}/api/v2/csv/owner-settlements/${THIS.year}`,
    { headers: auth() }
  );
  expect(r.status()).toBe(200);
  const sheet = await readSettlements(await r.body());
  await api.dispose();
  expect(
    sheet.col.earlier,
    'the column «Οφειλή προηγούμενων ετών»'
  ).toBeGreaterThan(0);
  // right before January's columns
  expect(sheet.col.paid[0]).toBe(sheet.col.earlier + 1);
  const row = sheet.rowOf(OWNER_1.name)!;
  expect(row, 'owner 1 in the file').toBeTruthy();
  expect(sheet.num(row, sheet.col.earlier)).toBe(OLD);
  for (let m = 1; m <= 12; m++) {
    expect(
      sheet.num(row, sheet.col.owed[m - 1]),
      `«Οφειλή» of month ${m}`
    ).toBe(m === THIS.month ? NOW : 0);
  }
  // «Σύνολο οφειλών» is what has come due: not the 70 € of next month
  expect(sheet.num(row, sheet.col.totalOwed)).toBe(OWED);
  expect(sheet.num(row, sheet.col.totalPaid)).toBe(0);
  // owner 2 is listed, as before, with nothing owed
  const later = sheet.rowOf(OWNER_2.name)!;
  expect(later, 'owner 2 in the file').toBeTruthy();
  expect(sheet.num(later, sheet.col.totalOwed)).toBe(0);
});

test('88.6 — the export of the year before: its November, nothing from earlier', async () => {
  const api = await request.newContext();
  const r = await api.get(
    `${GATEWAY}/api/v2/csv/owner-settlements/${THIS.year - 1}`,
    { headers: auth() }
  );
  expect(r.status()).toBe(200);
  const sheet = await readSettlements(await r.body());
  await api.dispose();
  const row = sheet.rowOf(OWNER_1.name)!;
  expect(row, 'owner 1 in the file').toBeTruthy();
  expect(sheet.num(row, sheet.col.earlier)).toBe(0);
  for (let m = 1; m <= 12; m++) {
    expect(
      sheet.num(row, sheet.col.owed[m - 1]),
      `«Οφειλή» of month ${m}`
    ).toBe(m === 11 ? OLD : 0);
  }
  expect(sheet.num(row, sheet.col.totalOwed)).toBe(OLD);
});
