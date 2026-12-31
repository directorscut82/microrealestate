/**
 * WHERE A DIFFERENCE WENT (order L1B-WORDS, 5).
 *
 * When the figure of a share changes after its month has closed for the tenant, the difference
 * goes on a later rent as a DIFFERENCE line, above or below 0 (the engine that writes it is a
 * later order). The screens now say where it went — the landlord decided both from the real
 * pictures on 31/12/2026:
 *
 *   135.1 the building page, under the row: «✓ επιστροφή 16,00 € στο ενοίκιο <next month>», and
 *         the flat's header is what this month's rent holds: 20,00 € above a row of 4,00 €;
 *   135.2 a flat whose month holds its own 20 € (billed and paid, the row since lowered to 10)
 *         and a refund of −16 €: the header 4,00 €, what the rent holds (before: −6,00 €);
 *   135.3 the upload window, a second bill of 10 € for last month after its share was paid: the
 *         10 € is on this month's rent as a difference line — «✓ η διαφορά 10,00 € στο ενοίκιο
 *         <this month>», and NOT the red «Δεν χρεώθηκαν 10,00 €: ο μήνας είχε ήδη κλείσει»;
 *   135.4 the take-back of a bill whose share stayed on a closed rent, a refund followed it:
 *         under the ⚠ sentence, «Επιστρέφεται στο ενοίκιο <next month>.» (no amount).
 *
 * On the main branch before this order every one of them is red: no such line, the header as the
 * sum of the rows, the red sentence, no second sentence.
 *
 * NOTHING IS PLANTED (L1B-ENGINE, repair 3): the engine of order 6 writes the difference lines
 * itself, so each state is reached through the ordinary handlers — a figure typed or a bill
 * saved, the month paid, then the figure changed — and the engine bills the difference on the
 * tenant's first open rent (as spec 137 does). A line planted beside it was billed twice.
 * Self-cleaning, by exact name. Synthetic data only.
 */
import {
  APIRequestContext,
  expect,
  Page,
  request,
  test
} from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureSeedLease, LeaseSeed, makeValidGreekAFM } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createLedgerTenant,
  LedgerTenant,
  ledgerOf,
  monthRef,
  MonthRef,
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
const LAST = monthRef(-1);
const CURRENT = monthRef(0);
const NEXT = monthRef(1);
// «Δεκεμβρίου 2026», as the sentences name a month
const genitive = (m: MonthRef) => onRentOf(m).replace('✓ στο ενοίκιο ', '');
const EXPENSE = 'ΤΒ-135 Ρεύμα';
const F = {
  R: {
    tenant: 'ΤΒ-135-ΑΛΦΑ',
    property: 'ΤΒ-135-Διαμέρισμα-Α',
    building: 'ΤΒ-135-Κτίριο-Α',
    atak: '999351',
    supply: '9 99935101-016',
    afm: '99900051'
  },
  R2: {
    tenant: 'ΤΒ-135-ΒΗΤΑ',
    property: 'ΤΒ-135-Διαμέρισμα-Β',
    building: 'ΤΒ-135-Κτίριο-Β',
    atak: '999352',
    supply: '9 99935201-016',
    afm: '99900052'
  },
  X: {
    tenant: 'ΤΒ-135-ΓΑΜΑ',
    property: 'ΤΒ-135-Διαμέρισμα-Γ',
    building: 'ΤΒ-135-Κτίριο-Γ',
    atak: '999353',
    supply: '9 99935301-016',
    afm: '99900053'
  },
  H: {
    tenant: 'ΤΒ-135-ΔΕΛΤΑ',
    property: 'ΤΒ-135-Διαμέρισμα-Δ',
    building: 'ΤΒ-135-Κτίριο-Δ',
    atak: '999354',
    supply: '9 99935401-016',
    afm: '99900054'
  }
};
type Key = keyof typeof F;
const FIXTURES = {
  tenants: Object.values(F).map((f) => f.tenant),
  buildings: Object.values(F).map((f) => f.building),
  properties: Object.values(F).map((f) => f.property)
};
const supplyBody = (printed: string) => printed.replace(/\D/g, '').slice(0, 9);
const WORK = path.join(os.tmpdir(), 'e2e-135');
const auth = (seed: LeaseSeed) => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});

let seed: LeaseSeed;
const tenant = {} as Record<Key, LedgerTenant>;
const building = {} as Record<Key, BillBuilding>;
let billB = '';

// a flat, as the properties page adds one
async function propertyOf(api: APIRequestContext, key: Key) {
  const r = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: auth(seed),
    data: {
      name: F[key].property,
      type: 'apartment',
      price: 300,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201], `the flat of ${key}`).toContain(r.status());
  return String((await r.json())._id);
}
// a tenant on that flat from last month, for a year, as the tenant form adds one
async function tenantOn(
  api: APIRequestContext,
  key: Key,
  propertyId: string
): Promise<LedgerTenant> {
  const r = await api.post(`${GATEWAY}/api/v2/tenants`, {
    headers: auth(seed),
    data: {
      name: F[key].tenant,
      firstName: 'E2E',
      lastName: F[key].tenant,
      taxId: makeValidGreekAFM(F[key].afm),
      isCompany: false,
      manager: F[key].tenant,
      contacts: [
        {
          contact: F[key].tenant,
          email: '',
          phone1: '6900000000',
          phone: '',
          phone2: ''
        }
      ],
      leaseId: seed.leaseId,
      beginDate: LAST.day(1),
      endDate: monthRef(10).lastDay,
      properties: [{ propertyId, rent: 300, expenses: [] }]
    }
  });
  expect([200, 201], `the tenant of ${key}`).toContain(r.status());
  return {
    tenantId: String((await r.json())._id),
    tenantName: F[key].tenant,
    propertyId,
    propertyName: F[key].property
  };
}
// the amounts a tenant's rent of a month holds for its building's expense (read only)
function linesOf(key: Key, month: MonthRef): number[] {
  const out = mongoExec(`
    var t = db.occupants.findOne({_id: ObjectId('${tenant[key].tenantId}')});
    var r = (t.rents || []).filter(function (r) { return Number(r.term) === ${month.term}; })[0];
    print(JSON.stringify(((r && r.buildingCharges) || []).filter(function (c) {
      return String(c.expenseId) === '${building[key].expenseId}';
    }).map(function (c) { return c.amount; })));
  `);
  return JSON.parse(
    String(out ?? '')
      .trim()
      .split('\n')
      .pop() || '[]'
  );
}
async function due(api: APIRequestContext, key: Key, month: MonthRef) {
  const m = (await ledgerOf(api, seed, tenant[key].tenantId)).months.find(
    (x) => x.term === month.term
  );
  return Math.round(((m?.totalToPay ?? 0) - (m?.payment ?? 0)) * 100) / 100;
}
// a bill of last month through the api, as the upload window sends it
async function confirmLastMonthBill(
  api: APIRequestContext,
  key: Key,
  amount: number,
  n: number
) {
  const r = await api.post(`${GATEWAY}/api/v2/bills/confirm`, {
    headers: auth(seed),
    data: {
      bills: [
        {
          buildingId: building[key].buildingId,
          expenseId: building[key].expenseId,
          expenseName: EXPENSE,
          provider: 'deh',
          billingId: F[key].supply,
          totalAmount: amount,
          chargeableAmount: amount,
          periodStart: `${LAST.year}-${String(LAST.month).padStart(2, '0')}-01`,
          periodEnd: `${LAST.year}-${String(LAST.month).padStart(2, '0')}-05`,
          issueDate: `${LAST.year}-${String(LAST.month).padStart(2, '0')}-06`,
          dueDate: `${CURRENT.year}-${String(CURRENT.month).padStart(2, '0')}-20`,
          term: LAST.term,
          chargeThisMonth: true,
          onOccupied: 'add',
          identityKey: `TB135-${key}-${n}`
        }
      ]
    }
  });
  expect(r.status(), `the bill of ${key}`).toBe(200);
  const [bill] = (await r.json()) as Array<Record<string, unknown>>;
  expect(bill.saveFailed, JSON.stringify(bill)).toBeUndefined();
  return String(bill._id);
}

test.describe.configure({ timeout: 5 * 60_000 });

test.beforeAll(async () => {
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  for (const key of ['R', 'H'] as Key[]) {
    tenant[key] = await createLedgerTenant(api, seed, {
      tenantName: F[key].tenant,
      propertyName: F[key].property,
      afmFirst8: F[key].afm,
      rent: 300,
      monthsBack: key === 'R' ? 0 : 1
    });
    building[key] = await createBillBuilding(api, seed, {
      name: F[key].building,
      atakPrefix: F[key].atak,
      propertyIds: [tenant[key].propertyId],
      expenseName: EXPENSE,
      billingId: supplyBody(F[key].supply),
      startTerm: key === 'R' ? CURRENT.term : LAST.term
    });
  }
  // R2 and X: last month's figure is recorded BEFORE the tenant is added, so that last month's
  // own rent is priced from its row and holds it (a month that is over when its row first
  // appears is carried, whole, onto the first open month instead)
  for (const key of ['R2', 'X'] as Key[]) {
    const propertyId = await propertyOf(api, key);
    building[key] = await createBillBuilding(api, seed, {
      name: F[key].building,
      atakPrefix: F[key].atak,
      propertyIds: [propertyId],
      expenseName: EXPENSE,
      billingId: supplyBody(F[key].supply),
      startTerm: LAST.term
    });
    if (key === 'R2')
      await saveStatement(api, seed, building.R2, LAST.term, 20);
    else await confirmLastMonthBill(api, 'X', 20, 1);
    tenant[key] = await tenantOn(api, key, propertyId);
    expect(
      linesOf(key, LAST),
      `${key}: last month's own rent holds its share`
    ).toEqual([20]);
  }
  // R: this month 20, paid; its row then lowered to 4 (the closed rent keeps 20): the engine
  // bills −16 on next month
  await saveStatement(api, seed, building.R, CURRENT.term, 20);
  await payByApi(
    api,
    seed,
    tenant.R.tenantId,
    CURRENT,
    await due(api, 'R', CURRENT)
  );
  await saveStatement(api, seed, building.R, CURRENT.term, 4);
  // R2: last month 20 (paid), lowered to 4: the engine bills −16 on this month; this month 20,
  // paid as it holds with that refund (4 €); the row then 10 (the −10 goes on next month)
  await payByApi(
    api,
    seed,
    tenant.R2.tenantId,
    LAST,
    await due(api, 'R2', LAST)
  );
  await saveStatement(api, seed, building.R2, LAST.term, 4);
  await saveStatement(api, seed, building.R2, CURRENT.term, 20);
  await payByApi(
    api,
    seed,
    tenant.R2.tenantId,
    CURRENT,
    await due(api, 'R2', CURRENT)
  );
  await saveStatement(api, seed, building.R2, CURRENT.term, 10);
  // X: last month's bill of 20 € on last month's rent, paid (last month closed); this month
  // open, where the engine will bill a second bill's difference
  await payByApi(api, seed, tenant.X.tenantId, LAST, await due(api, 'X', LAST));
  // H: last month paid first, then its bill of 20 € (carried onto this month's rent); this
  // month paid as it holds: the take-back's 20 € stays there, and the engine gives it back on
  // next month
  await payByApi(api, seed, tenant.H.tenantId, LAST, await due(api, 'H', LAST));
  await confirmLastMonthBill(api, 'H', 20, 1);
  await payByApi(
    api,
    seed,
    tenant.H.tenantId,
    CURRENT,
    await due(api, 'H', CURRENT)
  );
  fs.mkdirSync(WORK, { recursive: true });
  billB = renderDehBill(WORK, 'tb135-x-second', {
    supply: F.X.supply,
    rf: 'RF33999000000000000001350',
    total: '10,00',
    periodFrom: LAST.day(1),
    periodTo: LAST.day(5),
    issue: LAST.day(6),
    due: CURRENT.day(20)
  });
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

const said = (text: string) => text.replace(/[\s\u00a0]+/g, ' ').trim();
async function headerAndLines(page: Page, tenantName: string) {
  const table = page.locator('table', { hasText: tenantName }).first();
  await expect(table, `the «Χρεώσεις» of ${tenantName}`).toBeVisible({
    timeout: 60_000
  });
  const header = table
    .locator('tbody tr')
    .filter({ hasText: tenantName })
    .first()
    .locator('td')
    .last();
  return {
    header: said(await header.innerText()),
    followed: (
      await table.locator('[data-cy=shareFollowed]').allInnerTexts()
    ).map(said)
  };
}

test('135.1 — the building page: «✓ επιστροφή 16,00 € στο ενοίκιο <next month>» under the row, and the flat’s header 20,00 €, what this month’s rent holds (before: no such line, 4,00 €)', async ({
  page
}) => {
  await signIn(page);
  await openBuildingMonth(page, seed.realmName, building.R.buildingId, CURRENT);
  expect(await headerAndLines(page, F.R.tenant)).toEqual({
    header: '20,00 €',
    followed: [`✓ επιστροφή 16,00 € στο ενοίκιο ${genitive(NEXT)}`]
  });
});

test('135.2 — the flat’s header with its own 20 € billed (the row since 10) and the refund of −16 €: 4,00 €, what the rent holds (before: −6,00 €)', async ({
  page
}) => {
  await signIn(page);
  await openBuildingMonth(
    page,
    seed.realmName,
    building.R2.buildingId,
    CURRENT
  );
  expect((await headerAndLines(page, F.R2.tenant)).header).toBe('4,00 €');
});

test('135.3 — the upload window: a second bill of 10 € for last month says «✓ η διαφορά 10,00 € στο ενοίκιο <this month>», and no red «Δεν χρεώθηκαν» (before: the red sentence, no such line)', async ({
  page
}) => {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${building.X.buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=importBill]').click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[type=file]').setInputFiles(billB);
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
  await card
    .locator('label')
    .filter({ hasText: 'Χρέωση ενοικιαστών' })
    .locator('button[role=switch]')
    .click();
  const confirmed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/confirm') &&
      r.request().method() === 'POST',
    { timeout: 120_000 }
  );
  await page.locator('[data-cy=confirmBills]').click();
  expect((await confirmed).status(), 'the bill is saved').toBe(200);
  const result = page.locator('[data-cy=billImportResult]');
  await expect(result).toBeVisible({ timeout: 30_000 });
  const text = said(await result.innerText());
  expect(text, 'no red «not charged» sentence').not.toContain('Δεν χρεώθηκαν');
  expect(
    (await result.locator('[data-cy=outcomeFollowed]').allInnerTexts()).map(
      said
    )
  ).toEqual([`✓ η διαφορά 10,00 € στο ενοίκιο ${genitive(CURRENT)}`]);
});

test('135.4 — the take-back: under the ⚠ sentence, «Επιστρέφεται στο ενοίκιο <next month>.», no amount (before: the ⚠ sentence alone)', async ({
  page
}) => {
  await signIn(page);
  await openBuildingMonth(page, seed.realmName, building.H.buildingId, LAST);
  await page.locator('[data-cy=billDelete]').first().click();
  const deleted = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/') && r.request().method() === 'DELETE',
    { timeout: 120_000 }
  );
  await page.locator('[data-cy=billDeleteConfirm]').first().click();
  expect((await deleted).status(), 'the bill is deleted').toBe(200);
  const kept = page.locator('[data-cy=keptOnRents]').first();
  await expect(kept).toBeVisible({ timeout: 30_000 });
  expect(said(await kept.innerText())).toBe(
    `⚠ Η χρέωση 20,00 € του/της ${F.H.tenant} έμεινε στο ενοίκιο ${genitive(CURRENT)}: ο μήνας έχει κλείσει. Επιστρέφεται στο ενοίκιο ${genitive(NEXT)}.`
  );
});
