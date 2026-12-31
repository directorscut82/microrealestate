/**
 * A CLOSED MONTH FOLLOWS A BILL THAT CHANGED (order L1B-ENGINE, 31/12/2026).
 *
 * A tenant's month that is paid in full is closed: it is never priced again. Until now, a bill
 * of that month that changed afterwards — a second bill added, the figure lowered, the bill
 * taken back — left the paid month as it was and reached no rent: the tenant never paid the
 * rise, or never got the fall back. Now the difference goes on his next open rent, as one line
 * «· για <μήνας>» (a charge) or «· επιστροφή για <μήνας>» (a refund). And a whole expense that
 * a closed rent holds can no longer be deleted (its history would be given back at once).
 *
 * Through the ordinary screens, on this month (paid in full in the set-up):
 *   A  a second bill of the month, through the upload window → next month: + its share;
 *   B  the month's figure lowered in the building's «Μηνιαία Καταχώρηση» → next month: − the fall;
 *   C  the month's bill deleted in the same panel → next month: − the bill;
 *   D1 «Οριστική διαγραφή» of an expense that the paid month holds → refused, the sentence shown.
 * On the main branch before this order each of them fails for the reason its title names.
 *
 * Every fixture is named TB-137-…, synthetic (9990000xx tax numbers, ΟΔΟΣ ΑΛΦΑ / ΒΗΤΑ), one flat
 * per building (the tenant's share is the whole figure); the bill is generated for the day the
 * spec runs into a temporary folder, and all of it is removed before and after the run.
 */
import { expect, request, test } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createLedgerTenant,
  forMonthLabel,
  LedgerTenant,
  ledgerOf,
  monthlyBreakdownOf,
  monthRef,
  openBuildingMonth,
  openRents,
  payByApi,
  removeLedgerFixtures,
  renderDehBill,
  saveStatement,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const mongo = (js: string) => String(mongoExec(js) ?? '');
const CURRENT = monthRef(0);
const LAST = monthRef(-1);
const NEXT = monthRef(1);

type Case = 'A' | 'B' | 'C' | 'D1';
const CASES: Record<Case, { afm: string; supply: string }> = {
  A: { afm: '99900137', supply: '9 99913701-016' },
  B: { afm: '99900138', supply: '9 99913702-016' },
  C: { afm: '99900139', supply: '9 99913703-016' },
  D1: { afm: '99900140', supply: '9 99913704-016' }
};
const nameOf = (k: Case) => ({
  tenant: `TB-137-${k}-ΔΟΚΙΜΗ`,
  flat: `TB-137-${k}-Διαμέρισμα`,
  building: `TB-137-${k}-ΟΔΟΣ ΓΑΜΑ`,
  expense: `TB-137-${k} Ρεύμα`
});
const digits = (supply: string) => supply.replace(/\D/g, '').slice(0, 9);
const D1_SENTENCE =
  'Η δαπάνη έχει χρεωθεί σε ενοίκια που έχουν κλείσει και δεν διαγράφεται. Τερματίστε την, ή διαγράψτε τους λογαριασμούς της έναν έναν.';
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-137-'));

// not serial: on the main branch each test fails for its own reason, and the others still run
test.describe.configure({ timeout: 8 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

let seed: LeaseSeed;
const tenants = {} as Record<Case, LedgerTenant>;
const buildings = {} as Record<Case, BillBuilding>;
const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});
const picture = (page: import('@playwright/test').Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) });

// The lines a tenant's rent of a month holds for his building's expense: [amount, the month
// it is for, the mark of a difference line]
function linesOf(
  k: Case,
  term: number
): Array<[number, number | null, boolean]> {
  const out = mongo(`
    var t = db.occupants.findOne({_id: ObjectId('${tenants[k].tenantId}')});
    var r = (t.rents || []).filter(function (r) { return Number(r.term) === ${term}; })[0];
    print(JSON.stringify(((r && r.buildingCharges) || []).filter(function (c) {
      return String(c.expenseId) === '${buildings[k].expenseId}';
    }).map(function (c) { return [c.amount, c.forTerm === undefined ? null : c.forTerm, c.followsShare === true]; })));
  `);
  return JSON.parse(out.trim().split('\n').pop() || '[]');
}

// A bill of this month through the API, as the upload window sends it (the set-up's first bill)
async function confirmByApi(
  k: Case,
  amount: number,
  day: number,
  extra: object = {}
) {
  const api = await request.newContext();
  const iso = (ddmmyyyy: string) => {
    const [d, m, y] = ddmmyyyy.split('/').map(Number);
    return new Date(Date.UTC(y, m - 1, d)).toISOString();
  };
  const r = await api.post(`${GATEWAY}/api/v2/bills/confirm`, {
    headers: auth(),
    data: {
      bills: [
        {
          buildingId: buildings[k].buildingId,
          expenseId: buildings[k].expenseId,
          expenseName: nameOf(k).expense,
          provider: 'deh',
          billingId: CASES[k].supply,
          totalAmount: amount,
          periodStart: iso(LAST.day(day)),
          periodEnd: iso(LAST.day(day + 5)),
          issueDate: iso(CURRENT.day(1)),
          dueDate: iso(NEXT.day(16)),
          term: CURRENT.term,
          chargeThisMonth: true,
          ...extra
        }
      ]
    }
  });
  expect(r.status(), await r.text()).toBe(200);
  await api.dispose();
}

// This month paid in full: closed
async function payTheMonth(k: Case) {
  const api = await request.newContext();
  const month = (await ledgerOf(api, seed, tenants[k].tenantId)).months.find(
    (m) => m.term === CURRENT.term
  );
  await payByApi(api, seed, tenants[k].tenantId, CURRENT, month!.totalToPay);
  await api.dispose();
}

async function removeFixtures(
  api: import('@playwright/test').APIRequestContext
) {
  const all = Object.keys(CASES) as Case[];
  await removeLedgerFixtures(api, seed, {
    tenants: all.map((k) => nameOf(k).tenant),
    buildings: all.map((k) => nameOf(k).building),
    properties: all.map((k) => nameOf(k).flat)
  });
}

test.beforeAll(async () => {
  test.setTimeout(6 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: server and browser disagree.'
  );
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeFixtures(api);
  for (const k of Object.keys(CASES) as Case[]) {
    tenants[k] = await createLedgerTenant(api, seed, {
      tenantName: nameOf(k).tenant,
      propertyName: nameOf(k).flat,
      afmFirst8: CASES[k].afm,
      rent: 300,
      monthsBack: 1
    });
    buildings[k] = await createBillBuilding(api, seed, {
      name: nameOf(k).building,
      atakPrefix: `9991${37 + Object.keys(CASES).indexOf(k)}`,
      propertyIds: [tenants[k].propertyId],
      expenseName: nameOf(k).expense,
      billingId: digits(CASES[k].supply),
      startTerm: LAST.term
    });
  }
  // this month's first bill or figure, then this month paid in full
  await confirmByApi('A', 100, 2);
  await saveStatement(api, seed, buildings.B, CURRENT.term, 36);
  await confirmByApi('C', 20, 2);
  await saveStatement(api, seed, buildings.D1, CURRENT.term, 20);
  await api.dispose();
  for (const k of Object.keys(CASES) as Case[]) await payTheMonth(k);
  expect(linesOf('A', CURRENT.term)).toEqual([[100, null, false]]);
  expect(linesOf('B', CURRENT.term)).toEqual([[36, null, false]]);
  expect(linesOf('C', CURRENT.term)).toEqual([[20, null, false]]);
});

test.afterAll(async () => {
  if (seed) {
    const api = await request.newContext();
    await removeFixtures(api);
    await api.dispose();
  }
  fs.rmSync(WORK, { recursive: true, force: true });
});

// The next month's lines on the rents page, as the landlord reads them in the box of «Μηνιαίο ποσό»
async function nextMonthLines(page: import('@playwright/test').Page, k: Case) {
  await openRents(page, seed.realmName, NEXT, nameOf(k).tenant);
  return monthlyBreakdownOf(page, nameOf(k).tenant);
}

test('137.A — a second bill of this month, added through the upload window after the month was paid: next month bills its 16,00 € «· για <μήνας>» (before: next month held nothing of it)', async ({
  page
}) => {
  const pdf = renderDehBill(WORK, 'A-second', {
    supply: CASES.A.supply,
    rf: 'RF33999000000000000013701',
    total: '16,00',
    periodFrom: LAST.day(10),
    periodTo: LAST.day(20),
    issue: CURRENT.day(Math.min(new Date().getDate(), 3)),
    due: NEXT.day(16)
  });
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildings.A.buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=importBill]').click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[type=file]').setInputFiles(pdf);
  const parsed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/parse') &&
      r.request().method() === 'POST',
    { timeout: 150_000 }
  );
  await page.locator('[data-cy=parseBills]').click();
  expect((await parsed).status(), 'the bill is read').toBe(200);
  const card = dialog.locator('[data-cy=billImportCard]');
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  // the month already holds a bill of this supply: the second is ADDED to it
  await card.locator('[data-cy=occupiedAdd]').check();
  const sw = card
    .locator('label')
    .filter({ hasText: 'Χρέωση ενοικιαστών' })
    .locator('button[role=switch]');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  const confirmed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/confirm') &&
      r.request().method() === 'POST',
    { timeout: 120_000 }
  );
  await page.locator('[data-cy=confirmBills]').click();
  expect((await confirmed).status(), 'the bill is confirmed').toBe(200);
  await picture(page, 'A-upload-result');
  await page.locator('[data-cy=closeBillImport]').click();
  expect(
    linesOf('A', CURRENT.term),
    'the paid month keeps what it billed'
  ).toEqual([[100, null, false]]);
  expect(linesOf('A', NEXT.term), 'next month: the difference, marked').toEqual(
    [[16, CURRENT.term, true]]
  );
  const lines = await nextMonthLines(page, 'A');
  expect(
    lines.filter(
      (l) => l.includes(`· ${forMonthLabel(CURRENT)}`) && l.includes('16,00 €')
    ),
    `next month's lines: ${JSON.stringify(lines)}`
  ).toHaveLength(1);
});

test('137.B — this month’s figure lowered 36 → 20 in «Μηνιαία Καταχώρηση» after the month was paid: next month gives back −16,00 € «· επιστροφή για <μήνας>» (before: nothing given back)', async ({
  page
}) => {
  await signIn(page);
  await openBuildingMonth(
    page,
    seed.realmName,
    buildings.B.buildingId,
    CURRENT
  );
  const row = page.locator(
    `[data-cy=tenantExpenseRow][data-expense="${buildings.B.expenseId}"]`
  );
  await row.locator('input').fill('20');
  const saved = page.waitForResponse(
    (r) =>
      r.url().includes('/monthly-statement') && r.request().method() === 'POST',
    { timeout: 60_000 }
  );
  await row.getByRole('button', { name: 'Αποθήκευση' }).click();
  expect((await saved).status(), 'the month is saved').toBe(200);
  expect(linesOf('B', CURRENT.term)).toEqual([[36, null, false]]);
  expect(linesOf('B', NEXT.term), 'next month: the refund, marked').toEqual([
    [-16, CURRENT.term, true]
  ]);
  const lines = await nextMonthLines(page, 'B');
  expect(
    lines.filter(
      (l) =>
        l.includes(`· επιστροφή ${forMonthLabel(CURRENT)}`) &&
        l.includes('−16,00 €')
    ),
    `next month's lines: ${JSON.stringify(lines)}`
  ).toHaveLength(1);
});

test('137.C — this month’s bill deleted in «Μηνιαία Καταχώρηση» after the month was paid: next month gives back −20,00 € «· επιστροφή για <μήνας>» (before: the paid 20 € stayed)', async ({
  page
}) => {
  await signIn(page);
  await openBuildingMonth(
    page,
    seed.realmName,
    buildings.C.buildingId,
    CURRENT
  );
  const bill = page.locator(
    `[data-cy=tenantExpenseRow][data-expense="${buildings.C.expenseId}"] + [data-cy=expenseRowBills] [data-cy=expenseRowBill]`
  );
  await expect(bill).toHaveCount(1);
  await bill.locator('[data-cy=billDelete]').click();
  const deleted = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/') && r.request().method() === 'DELETE',
    { timeout: 60_000 }
  );
  await bill.locator('[data-cy=billDeleteConfirm]').click();
  expect((await deleted).status(), 'the bill is deleted').toBe(200);
  await picture(page, 'C-after-delete');
  expect(linesOf('C', CURRENT.term)).toEqual([[20, null, false]]);
  expect(linesOf('C', NEXT.term), 'next month: the refund, marked').toEqual([
    [-20, CURRENT.term, true]
  ]);
  const lines = await nextMonthLines(page, 'C');
  expect(
    lines.filter(
      (l) =>
        l.includes(`· επιστροφή ${forMonthLabel(CURRENT)}`) &&
        l.includes('−20,00 €')
    ),
    `next month's lines: ${JSON.stringify(lines)}`
  ).toHaveLength(1);
});

test('137.D1 — «Οριστική διαγραφή» of an expense that the paid month holds: refused with the sentence, the expense stays (before: deleted)', async ({
  page
}) => {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildings.D1.buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  const row = page.locator('tr', { hasText: nameOf('D1').expense });
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: 'Διαγραφή' }).click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible();
  const refused = page.waitForResponse(
    (r) => r.url().includes('/expenses/') && r.request().method() === 'DELETE',
    { timeout: 60_000 }
  );
  await dialog.getByText('Οριστική διαγραφή', { exact: true }).click();
  expect((await refused).status(), 'the delete is refused').toBe(422);
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: D1_SENTENCE })
  ).toBeVisible({
    timeout: 15_000
  });
  await picture(page, 'D1-toast');
  await page.keyboard.press('Escape');
  const api = await request.newContext();
  const b = await (
    await api.get(`${GATEWAY}/api/v2/buildings/${buildings.D1.buildingId}`, {
      headers: auth()
    })
  ).json();
  await api.dispose();
  expect(
    (b.expenses as Array<{ _id: string }>).map((e) => e._id),
    'the expense is still there'
  ).toEqual([buildings.D1.expenseId]);
  expect(linesOf('D1', CURRENT.term)).toEqual([[20, null, false]]);
  expect(linesOf('D1', NEXT.term)).toEqual([]);
});
