/**
 * A CHANGED BILL OF A PAID MONTH SAYS SO WHEN THE LEASE HAS ENDED (order L1B-ENDED, 31/12/2026).
 *
 * The engine (L1B order 6) bills the difference of a bill that changed after its month was paid
 * on the tenant's next open rent. When the lease ends with that month no open rent is left:
 * the difference reaches no rent, and until now no screen said so. Now each one says it:
 *   L  the month's figure lowered 36 → 20 in «Μηνιαία Καταχώρηση»: the row reads
 *      «⚠ δεν επιστράφηκε, η μίσθωση έχει λήξει»;
 *   T  the month's only bill taken back in the same panel: «Η μίσθωση του/της … έχει λήξει:
 *      τα 20,00 € δεν επιστρέφονται σε κανένα ενοίκιο.»;
 *   A  a second bill of the month through the upload window: its list reads
 *      «⚠ η διαφορά δεν χρεώθηκε, η μίσθωση έχει λήξει».
 * Each tenant's lease runs from last month to the end of this month, and this month is paid in
 * full in the set-up: no rent of his is open. On a branch without this order each test fails for
 * the reason its title names.
 *
 * Every fixture is named TB-139-…, synthetic (9990000xx tax numbers, ΟΔΟΣ ΓΑΜΑ), one flat per
 * building (the tenant's share is the whole figure); the bill is generated for the day the spec
 * runs into a temporary folder, and all of it is removed before and after the run.
 */
import { expect, request, test } from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureSeedLease, LeaseSeed, makeValidGreekAFM } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createDatedTenant,
  LedgerTenant,
  ledgerOf,
  monthRef,
  onRentOf,
  openBuildingMonth,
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

type Case = 'L' | 'T' | 'A' | 'S';
const CASES: Record<Case, { afm: string; supply: string }> = {
  L: { afm: '99900141', supply: '9 99913901-016' },
  T: { afm: '99900142', supply: '9 99913902-016' },
  A: { afm: '99900143', supply: '9 99913903-016' },
  S: { afm: '99900144', supply: '9 99913904-016' }
};
// L, T, A: a lease that ends with this month; S: a lease that goes on (repair 1)
const ENDED: Case[] = ['L', 'T', 'A'];
// «Δεκεμβρίου 2026», as the sentences name a month
const genitive = (m: import('./lib/ledger').MonthRef) =>
  onRentOf(m).replace('✓ στο ενοίκιο ', '');
const nameOf = (k: Case) => ({
  tenant: `TB-139-${k}-ΔΟΚΙΜΗ`,
  flat: `TB-139-${k}-Διαμέρισμα`,
  building: `TB-139-${k}-ΟΔΟΣ ΓΑΜΑ`,
  expense: `TB-139-${k} Ρεύμα`
});
const digits = (supply: string) => supply.replace(/\D/g, '').slice(0, 9);
const BELOW = '⚠ δεν επιστράφηκε, η μίσθωση έχει λήξει';
const ABOVE = '⚠ η διαφορά δεν χρεώθηκε, η μίσθωση έχει λήξει';
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-139-'));

// not serial: on a branch without this order each test fails for its own reason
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
// the whole page, not the viewport: the «L» picture was cut above the sentence the test asserts
const picture = (page: import('@playwright/test').Page, name: string) =>
  page.screenshot({
    path: test.info().outputPath(`${name}.png`),
    fullPage: true
  });
const textOf = async (loc: import('@playwright/test').Locator) =>
  ((await loc.textContent()) || '').replace(/[\s\u00a0]+/g, ' ').trim();

// The terms of the tenant's rents, and the lines his rent of a month holds for the expense:
// [amount, the month it is for, the mark of a difference line]
function rentsOf(k: Case): {
  terms: number[];
  lines: (term: number) => unknown;
} {
  const out = mongo(`
    var t = db.occupants.findOne({_id: ObjectId('${tenants[k].tenantId}')});
    print(JSON.stringify((t.rents || []).map(function (r) {
      return [Number(r.term), (r.buildingCharges || []).filter(function (c) {
        return String(c.expenseId) === '${buildings[k].expenseId}';
      }).map(function (c) { return [c.amount, c.forTerm === undefined ? null : c.forTerm, c.followsShare === true]; })];
    })));
  `);
  const rents = JSON.parse(out.trim().split('\n').pop() || '[]') as Array<
    [number, unknown]
  >;
  return {
    terms: rents.map((r) => r[0]).sort(),
    lines: (term: number) => (rents.find((r) => r[0] === term) || [0, []])[1]
  };
}

async function confirmByApi(k: Case, amount: number, month = CURRENT) {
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
          periodStart: iso(LAST.day(2)),
          periodEnd: iso(LAST.day(7)),
          issueDate: iso(CURRENT.day(1)),
          dueDate: iso(NEXT.day(16)),
          term: month.term,
          chargeThisMonth: true
        }
      ]
    }
  });
  expect(r.status(), await r.text()).toBe(200);
  await api.dispose();
}

async function payTheMonth(k: Case, of = CURRENT, short = 0) {
  const api = await request.newContext();
  const month = (await ledgerOf(api, seed, tenants[k].tenantId)).months.find(
    (m) => m.term === of.term
  );
  await payByApi(api, seed, tenants[k].tenantId, of, month!.totalToPay - short);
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
  for (const k of ENDED) {
    // the lease ends with this month: no rent of his after it
    tenants[k] = await createDatedTenant(api, seed, {
      tenantName: nameOf(k).tenant,
      propertyName: nameOf(k).flat,
      afmFirst8: CASES[k].afm,
      rent: 300,
      begin: LAST,
      end: CURRENT,
      markPastPaid: false
    });
    buildings[k] = await createBillBuilding(api, seed, {
      name: nameOf(k).building,
      atakPrefix: `9991${41 + Object.keys(CASES).indexOf(k)}`,
      propertyIds: [tenants[k].propertyId],
      expenseName: nameOf(k).expense,
      billingId: digits(CASES[k].supply),
      startTerm: LAST.term
    });
  }
  // this month's figure or first bill, then this month paid in full
  await saveStatement(api, seed, buildings.L, CURRENT.term, 36);
  await confirmByApi('T', 20);
  await confirmByApi('A', 100);
  // S: last month's bill of 20 € is recorded BEFORE the tenant is added, so that last month's
  // own rent holds it (a month that is over when its row first appears is carried onto the
  // first open month instead); the lease goes on; last month paid, this month 300 € with
  // 290 € recorded
  const flat = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: auth(),
    data: {
      name: nameOf('S').flat,
      type: 'apartment',
      price: 300,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΓΑΜΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201]).toContain(flat.status());
  const flatId = String((await flat.json())._id);
  buildings.S = await createBillBuilding(api, seed, {
    name: nameOf('S').building,
    atakPrefix: '999144',
    propertyIds: [flatId],
    expenseName: nameOf('S').expense,
    billingId: digits(CASES.S.supply),
    startTerm: LAST.term
  });
  await confirmByApi('S', 20, LAST);
  const made = await api.post(`${GATEWAY}/api/v2/tenants`, {
    headers: auth(),
    data: {
      name: nameOf('S').tenant,
      firstName: 'E2E',
      lastName: nameOf('S').tenant,
      taxId: makeValidGreekAFM(CASES.S.afm),
      isCompany: false,
      manager: nameOf('S').tenant,
      contacts: [
        {
          contact: nameOf('S').tenant,
          email: '',
          phone1: '6900000000',
          phone: '',
          phone2: ''
        }
      ],
      leaseId: seed.leaseId,
      beginDate: LAST.day(1),
      endDate: monthRef(10).lastDay,
      properties: [{ propertyId: flatId, rent: 300, expenses: [] }]
    }
  });
  expect([200, 201]).toContain(made.status());
  tenants.S = {
    tenantId: String((await made.json())._id),
    tenantName: nameOf('S').tenant,
    propertyId: flatId,
    propertyName: nameOf('S').flat
  };
  await api.dispose();
  expect(rentsOf('S').lines(LAST.term), 'S: last month holds its bill').toEqual(
    [[20, null, false]]
  );
  await payTheMonth('S', LAST);
  await payTheMonth('S', CURRENT, 10);
  for (const k of ENDED) await payTheMonth(k);
  for (const k of ENDED)
    expect(rentsOf(k).terms, `${k}: no rent after this month`).toEqual([
      LAST.term,
      CURRENT.term
    ]);
  expect(rentsOf('L').lines(CURRENT.term)).toEqual([[36, null, false]]);
  expect(rentsOf('T').lines(CURRENT.term)).toEqual([[20, null, false]]);
  expect(rentsOf('A').lines(CURRENT.term)).toEqual([[100, null, false]]);
});

test.afterAll(async () => {
  if (seed) {
    const api = await request.newContext();
    await removeFixtures(api);
    await api.dispose();
  }
  fs.rmSync(WORK, { recursive: true, force: true });
});

test('139.L — this month’s figure lowered 36 → 20 after it was paid, the lease ending with it: the row says «⚠ δεν επιστράφηκε, η μίσθωση έχει λήξει» (before: «✓ χρεώθηκε» and nothing of the 16 €)', async ({
  page
}) => {
  await signIn(page);
  await openBuildingMonth(
    page,
    seed.realmName,
    buildings.L.buildingId,
    CURRENT
  );
  const row = page.locator(
    `[data-cy=tenantExpenseRow][data-expense="${buildings.L.expenseId}"]`
  );
  await row.locator('input').fill('20');
  const saved = page.waitForResponse(
    (r) =>
      r.url().includes('/monthly-statement') && r.request().method() === 'POST',
    { timeout: 60_000 }
  );
  await row.getByRole('button', { name: 'Αποθήκευση' }).click();
  expect((await saved).status(), 'the month is saved').toBe(200);
  expect(rentsOf('L').lines(CURRENT.term), 'the paid month keeps 36').toEqual([
    [36, null, false]
  ]);
  expect(rentsOf('L').terms, 'no rent takes the 16 €').toEqual([
    LAST.term,
    CURRENT.term
  ]);
  // the building page of the month, read fresh
  await openBuildingMonth(
    page,
    seed.realmName,
    buildings.L.buildingId,
    CURRENT
  );
  const said = page.locator('[data-cy=shareNowhere]');
  await expect(said, 'the row says the lease has ended').toHaveCount(1, {
    timeout: 15_000
  });
  expect(await textOf(said)).toBe(BELOW);
  await expect(said).toHaveClass(/text-oxide/);
  await picture(page, 'L-building-page');
});

test('139.T — this month’s only bill taken back after it was paid, the lease ending with it: «Η μίσθωση του/της … έχει λήξει: τα 20,00 € δεν επιστρέφονται σε κανένα ενοίκιο.» (before: the closed-month sentence alone)', async ({
  page
}) => {
  await signIn(page);
  await openBuildingMonth(
    page,
    seed.realmName,
    buildings.T.buildingId,
    CURRENT
  );
  const bill = page.locator(
    `[data-cy=tenantExpenseRow][data-expense="${buildings.T.expenseId}"] + [data-cy=expenseRowBills] [data-cy=expenseRowBill]`
  );
  await expect(bill).toHaveCount(1);
  await bill.locator('[data-cy=billDelete]').click();
  const deleted = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/') && r.request().method() === 'DELETE',
    { timeout: 60_000 }
  );
  await bill.locator('[data-cy=billDeleteConfirm]').click();
  expect((await deleted).status(), 'the bill is taken back').toBe(200);
  const kept = page.locator('[data-cy=keptOnRent]');
  await expect(kept).toHaveCount(1, { timeout: 15_000 });
  await expect(kept.locator('[data-cy=keptNowhere]')).toHaveCount(1);
  expect(await textOf(kept.locator('[data-cy=keptNowhere]'))).toBe(
    `Η μίσθωση του/της ${nameOf('T').tenant} έχει λήξει: τα 20,00 € δεν επιστρέφονται σε κανένα ενοίκιο.`
  );
  await expect(kept.locator('[data-cy=keptFollowed]')).toHaveCount(0);
  await picture(page, 'T-take-back');
  expect(rentsOf('T').lines(CURRENT.term), 'the paid month keeps 20').toEqual([
    [20, null, false]
  ]);
  expect(rentsOf('T').terms).toEqual([LAST.term, CURRENT.term]);
});

test('139.A — a second bill of this month through the upload window after it was paid, the lease ending with it: its list says «⚠ η διαφορά δεν χρεώθηκε, η μίσθωση έχει λήξει» (before: «✓ στο ενοίκιο …» alone)', async ({
  page
}) => {
  const pdf = renderDehBill(WORK, 'A-second', {
    supply: CASES.A.supply,
    rf: 'RF33999000000000000013901',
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
  const said = dialog.locator('[data-cy=outcomeNowhere]');
  await expect(said, 'the list says the lease has ended').toHaveCount(1, {
    timeout: 15_000
  });
  expect(await textOf(said)).toBe(ABOVE);
  await picture(page, 'A-upload-result');
  expect(rentsOf('A').lines(CURRENT.term), 'the paid month keeps 100').toEqual([
    [100, null, false]
  ]);
  expect(rentsOf('A').terms).toEqual([LAST.term, CURRENT.term]);
});

test('139.S — a lease that goes on, last month paid with its bill of 20 €, this month 300 € with 290 € recorded, the bill taken back: the refund of −20 € settles this month, and the panel says «⚠ Η χρέωση 20,00 € … έμεινε στο ενοίκιο <last month>: ο μήνας έχει κλείσει.» and «Επιστρέφεται στο ενοίκιο <this month>.» (before this repair: nothing said)', async ({
  page
}) => {
  await signIn(page);
  await openBuildingMonth(page, seed.realmName, buildings.S.buildingId, LAST);
  const bill = page.locator(
    `[data-cy=tenantExpenseRow][data-expense="${buildings.S.expenseId}"] + [data-cy=expenseRowBills] [data-cy=expenseRowBill]`
  );
  await expect(bill).toHaveCount(1);
  await bill.locator('[data-cy=billDelete]').click();
  const deleted = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/') && r.request().method() === 'DELETE',
    { timeout: 60_000 }
  );
  await bill.locator('[data-cy=billDeleteConfirm]').click();
  expect((await deleted).status(), 'the bill is taken back').toBe(200);
  expect(rentsOf('S').lines(CURRENT.term), 'this month: the refund').toEqual([
    [-20, LAST.term, true]
  ]);
  const kept = page.locator('[data-cy=keptOnRent]');
  await expect(kept).toHaveCount(1, { timeout: 15_000 });
  expect((await kept.innerText()).replace(/[\s\u00a0]+/g, ' ').trim()).toBe(
    `⚠ Η χρέωση 20,00 € του/της ${nameOf('S').tenant} έμεινε στο ενοίκιο ${genitive(LAST)}: ο μήνας έχει κλείσει. Επιστρέφεται στο ενοίκιο ${genitive(CURRENT)}.`
  );
  await picture(page, 'S-take-back');
});
