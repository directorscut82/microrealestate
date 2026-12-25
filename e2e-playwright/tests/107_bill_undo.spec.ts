/**
 * A BILL'S CHARGE TAKEN BACK (order BILLUNDO-A, 25/12/2026). A bill recorded with its charge
 * on charges each flat's share to its tenant's rent of that month. Nothing took that charge
 * back: «Αντικατάσταση» with the charge off kept it (and a later bill then charged the month
 * twice over), a deleted bill left it, and a wrong «Καταχώρηση» could not be undone. Now:
 *   M2     150 replaced by 80 with the switch off → the old charge is removed, the window
 *          says so; then 120 added with the switch on → the month holds 120 (must-hold 1)
 *   PANEL  «Διαγραφή» of a bill alone in its OPEN month → its rows, the owner's line and
 *          the rent lines go; of the 50 of 60 + 50 → the month holds 60 (must-hold 2)
 *   BELL   «Αναίρεση» right after «Καταχώρηση» → the rents are as before, the card is back;
 *          recorded again it charges once (must-hold 3)
 *
 * Set-up (the census's): one building, flats of 400 / 350 / 250‰, the third vacant (its
 * owner pays). Each group has its OWN expense (its own supply). Every fixture is named
 * TB-107-…, synthetic (9990000xx tax numbers, ΟΔΟΣ ΑΛΦΑ / ΒΗΤΑ); the bills are generated
 * for the day the spec runs into a temporary folder, and all of it is removed before and
 * after the run.
 */
import {
  APIRequestContext,
  expect,
  Locator,
  Page,
  request,
  test
} from '@playwright/test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  openBuildingMonth,
  removeLedgerFixtures,
  renderDehBill,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const mongo = (js: string) => String(mongoExec(js) ?? '');
const CURRENT = monthRef(0);
const LAST = monthRef(-1);
const NEXT = monthRef(1);

const NAME = {
  building: 'TB-107-ΟΔΟΣ ΓΑΜΑ 9',
  tenantA: 'TB-107-Ενοικιαστής-Α',
  tenantB: 'TB-107-Ενοικιαστής-Β',
  flats: ['TB-107-Δ1', 'TB-107-Δ2', 'TB-107-Δ3']
};
const MARK = 'TB-107-bell';
const GROUPS = {
  m2: { expense: 'TB-107-Ρεύμα Α', supply: '9 99910701-016' },
  del: { expense: 'TB-107-Ρεύμα Β', supply: '9 99910702-016' },
  two: { expense: 'TB-107-Ρεύμα Γ', supply: '9 99910703-016' },
  bell: { expense: 'TB-107-Ρεύμα Δ', supply: '9 99910704-016' }
} as const;
type Group = keyof typeof GROUPS;

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-107-'));
const body = (printed: string) => printed.replace(/\D/g, '').slice(0, 9);
const euro = (n: number) => `${n.toFixed(2).replace('.', ',')} €`;
const TAKEN_BACK = 'Η χρέωση του προηγούμενου λογαριασμού αφαιρέθηκε.';
const UNDO_ASK =
  'Να αναιρεθεί η καταχώρηση; Ο λογαριασμός διαγράφεται και η χρέωσή του αφαιρείται από τα ενοίκια.';
const UNDONE = '↩ Η καταχώρηση αναιρέθηκε.';
const deleteAsk = (amount: number) =>
  `Να διαγραφεί ο λογαριασμός ${euro(amount)}; Η χρέωσή του αφαιρείται από τα ενοίκια.`;

test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

const picture = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage });

let seed: LeaseSeed;
let tenants: { a: LedgerTenant; b: LedgerTenant };
let vacantId = '';
let buildingId = '';
const expenseOf: Record<Group, string> = { m2: '', del: '', two: '', bell: '' };
const pdf: Record<string, string> = {};

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});

/** Three bills of a group's supply, all issued this month, three periods. */
function billsOf(group: Group) {
  const supply = GROUPS[group].supply;
  const today = new Date().getDate();
  const common = { supply, due: NEXT.day(16), rf: 'RF33999000000000000000300' };
  return {
    A: {
      ...common,
      total: '150,00',
      periodFrom: monthRef(-2).day(5),
      periodTo: LAST.day(4),
      issue: CURRENT.day(Math.min(today, 3))
    },
    B: {
      ...common,
      total: '80,00',
      periodFrom: LAST.day(4),
      periodTo: LAST.day(20),
      issue: CURRENT.day(Math.min(today, 4))
    },
    C: {
      ...common,
      total: '120,00',
      periodFrom: LAST.day(20),
      periodTo: LAST.lastDay,
      issue: CURRENT.day(Math.min(today, 5))
    }
  };
}

/** The month's rows of a group's expense: the two flats' shares and the owner's. */
function rowsOf(group: Group): {
  a: number | null;
  b: number | null;
  owner: number | null;
} {
  const out = mongo(`
    var b = db.buildings.findOne({_id: ObjectId('${buildingId}')});
    var at = function (pid) {
      var u = (b.units || []).filter(function (x) { return String(x.propertyId) === pid; })[0];
      var c = ((u && u.monthlyCharges) || []).filter(function (c) {
        return Number(c.term) === ${CURRENT.term} && String(c.expenseId) === '${expenseOf[group]}';
      })[0];
      return c ? c.amount : null;
    };
    var o = (b.ownerMonthlyExpenses || []).filter(function (c) {
      return Number(c.term) === ${CURRENT.term} && String(c.expenseId) === '${expenseOf[group]}';
    })[0];
    print(JSON.stringify({ a: at('${tenants.a.propertyId}'), b: at('${tenants.b.propertyId}'), owner: o ? o.amount : null }));
  `);
  return JSON.parse(out.trim().split('\n').pop() || '{}');
}

/** The bills stored for a group's expense: [total, what it charged]. */
function billsStored(group: Group): Array<[number, number | null]> {
  const out = mongo(`
    print(JSON.stringify(db.bills.find({ realmId: '${seed.realmId}', expenseId: '${expenseOf[group]}' })
      .sort({ createdDate: 1 }).toArray().map(function (b) {
        return [b.totalAmount, b.chargedAmount === undefined ? null : b.chargedAmount];
      })));
  `);
  return JSON.parse(out.trim().split('\n').pop() || '[]');
}

/** What a tenant's rent of this month holds for a group's expense. */
function rentHolds(tenant: LedgerTenant, group: Group): number | null {
  const out = mongo(`
    var t = db.occupants.findOne({_id: ObjectId('${tenant.tenantId}')});
    var r = (t.rents || []).filter(function (r) { return Number(r.term) === ${CURRENT.term}; })[0];
    var sum = null;
    ((r && r.buildingCharges) || []).forEach(function (c) {
      if (String(c.expenseId) === '${expenseOf[group]}') sum = (sum || 0) + c.amount;
    });
    print(JSON.stringify(sum));
  `);
  return JSON.parse(out.trim().split('\n').pop() || 'null');
}

/** Each tenant's rent of this month as the Rents list reads it: its total and its lines. */
function rentsOfTheMonth(): unknown {
  const out = mongo(`
    print(JSON.stringify(['${tenants.a.tenantId}', '${tenants.b.tenantId}'].map(function (id) {
      var t = db.occupants.findOne({_id: ObjectId(id)});
      var r = (t.rents || []).filter(function (r) { return Number(r.term) === ${CURRENT.term}; })[0];
      return { total: r.total, lines: (r.buildingCharges || []).map(function (c) { return [String(c.expenseId), c.amount]; }) };
    })));
  `);
  return JSON.parse(out.trim().split('\n').pop() || 'null');
}

async function openImport(page: Page, files: string[]): Promise<Locator> {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=importBill]').click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[type=file]').setInputFiles(files);
  const parsed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/parse') &&
      r.request().method() === 'POST',
    { timeout: 150_000 }
  );
  await page.locator('[data-cy=parseBills]').click();
  expect((await parsed).status(), 'the bills are read').toBe(200);
  await expect(dialog.locator('[data-cy=billImportCard]')).toHaveCount(
    files.length,
    {
      timeout: 30_000
    }
  );
  return dialog;
}

async function chargeOn(card: Locator) {
  const sw = card
    .locator('label')
    .filter({ hasText: 'Χρέωση ενοικιαστών' })
    .locator('button[role=switch]');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
}

async function confirmImport(page: Page) {
  const confirmed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/confirm') &&
      r.request().method() === 'POST',
    { timeout: 120_000 }
  );
  await page.locator('[data-cy=confirmBills]').click();
  const response = await confirmed;
  expect(response.status(), 'the bills are confirmed').toBe(200);
  return (await response.json()) as Array<Record<string, any>>;
}

async function closeResult(page: Page) {
  await page.locator('[data-cy=closeBillImport]').click();
  await expect(page.locator('[role=dialog]')).toBeHidden();
}

/** Confirm through the API what the window sends: a bill of `amount` with its own period. */
async function confirmByApi(
  group: Group,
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
          buildingId,
          expenseId: expenseOf[group],
          expenseName: GROUPS[group].expense,
          provider: 'deh',
          billingId: GROUPS[group].supply,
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
  expect(r.status()).toBe(200);
  const row = ((await r.json()) as Array<Record<string, any>>)[0];
  await api.dispose();
  expect(row.saveFailed, JSON.stringify(row)).toBeUndefined();
  return row;
}

function seedBellItem(group: Group): string {
  const b = billsOf(group).C;
  const iso = (ddmmyyyy: string) => {
    const [d, m, y] = ddmmyyyy.split('/').map(Number);
    return `ISODate('${new Date(Date.UTC(y, m - 1, d)).toISOString()}')`;
  };
  const out = mongo(`
    var d = {
      _id: ObjectId(), realmId: '${seed.realmId}', source: 'telegram', status: 'pending', kind: 'bill',
      sourceFileName: '${MARK}.pdf', telegramMessageId: NumberInt(Math.floor(80000 + Math.random() * 9000)),
      parsed: {
        provider: 'deh', billingId: '${b.supply}', billingIdNormalized: '${b.supply.replace(/\D/g, '')}',
        totalAmount: 100, periodStart: ${iso(b.periodFrom)}, periodEnd: ${iso(b.periodTo)},
        issueDate: ${iso(b.issue)}, dueDate: ${iso(b.due)}, rfCode: '${b.rf}', proposedTerm: NumberInt(${CURRENT.term})
      },
      suggestedMatch: { buildingId: '${buildingId}', buildingName: '${NAME.building}', expenseId: '${expenseOf[group]}', expenseName: '${GROUPS[group].expense}' },
      warnings: [], createdDate: new Date(), updatedDate: new Date()
    };
    db.inboxitems.insert(d);
    print(d._id.valueOf());
  `);
  return out.trim().split('\n').pop() || '';
}
const itemStatus = (id: string) =>
  mongo(
    `var i = db.inboxitems.findOne({_id: ObjectId('${id}')}); print(i ? i.status : 'gone');`
  )
    .trim()
    .split('\n')
    .pop();

async function openBell(page: Page) {
  await page.goto(`el/${encodeURIComponent(seed.realmName)}/dashboard`);
  const bell = page.getByRole('button', { name: 'Ειδοποιήσεις' });
  await expect(bell).toBeVisible({ timeout: 60_000 });
  await bell.click();
}

/** The bills listed under an expense's row of the month panel (the list right after the row). */
const billsListed = (page: Page, group: Group) =>
  page.locator(
    `[data-cy=tenantExpenseRow][data-expense="${expenseOf[group]}"] + [data-cy=expenseRowBills] [data-cy=expenseRowBill]`
  );

async function removeFixtures(api: APIRequestContext) {
  mongo(
    `var r = db.inboxitems.remove({ sourceFileName: '${MARK}.pdf' }); print(r.nRemoved);`
  );
  await removeLedgerFixtures(api, seed, {
    tenants: [NAME.tenantA, NAME.tenantB],
    buildings: [NAME.building],
    properties: NAME.flats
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
  const tenant = (tenantName: string, propertyName: string, afm: string) =>
    createLedgerTenant(api, seed, {
      tenantName,
      propertyName,
      afmFirst8: afm,
      rent: 300,
      monthsBack: 1
    });
  tenants = {
    a: await tenant(NAME.tenantA, NAME.flats[0], '99900020'),
    b: await tenant(NAME.tenantB, NAME.flats[1], '99900021')
  };
  const vacant = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: auth(),
    data: {
      name: NAME.flats[2],
      type: 'apartment',
      price: 300,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201]).toContain(vacant.status());
  vacantId = (await vacant.json())._id;
  const b = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: auth(),
    data: {
      name: NAME.building,
      atakPrefix: '999107',
      address: { street1: 'ΟΔΟΣ ΒΗΤΑ 3', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201], await b.text()).toContain(b.status());
  buildingId = (await b.json())._id;
  const flats: Array<[string, number]> = [
    [tenants.a.propertyId, 400],
    [tenants.b.propertyId, 350],
    [vacantId, 250]
  ];
  for (const [i, [propertyId, th]] of flats.entries()) {
    const u = await api.post(
      `${GATEWAY}/api/v2/buildings/${buildingId}/units`,
      {
        headers: auth(),
        data: {
          atakNumber: `99910700${i + 1}`,
          isManaged: true,
          occupancyType: 'rented',
          propertyId,
          generalThousandths: th,
          heatingThousandths: th,
          elevatorThousandths: th,
          surface: 50,
          floor: i + 1
        }
      }
    );
    expect([200, 201], await u.text()).toContain(u.status());
  }
  for (const group of Object.keys(GROUPS) as Group[]) {
    const e = await api.post(
      `${GATEWAY}/api/v2/buildings/${buildingId}/expenses`,
      {
        headers: auth(),
        data: {
          name: GROUPS[group].expense,
          type: 'electricity_common',
          amount: 0,
          isVariable: true,
          allocationMethod: 'general_thousandths',
          isRecurring: true,
          startTerm: LAST.term,
          billingId: body(GROUPS[group].supply),
          chargeOwnerWhenVacant: true
        }
      }
    );
    expect([200, 201], await e.text()).toContain(e.status());
    expenseOf[group] = (
      (await e.json()).expenses as Array<{ _id: string; name: string }>
    ).find((x) => x.name === GROUPS[group].expense)!._id;
  }
  await api.dispose();
  const bills = billsOf('m2');
  for (const k of ['A', 'B', 'C'] as const)
    pdf[k] = renderDehBill(WORK, `m2-${k}`, bills[k]);
});

test.afterAll(async () => {
  if (seed) {
    const api = await request.newContext();
    await removeFixtures(api);
    await api.dispose();
  }
  fs.rmSync(WORK, { recursive: true, force: true });
});

// ─────────────────────────────────────────────────────────────── must-hold 1
test('150 replaced by 80 with the switch off: the old charge is removed; 120 added on → the month holds 120', async ({
  page
}) => {
  await signIn(page);
  let dialog = await openImport(page, [pdf.A]);
  await chargeOn(dialog.locator('[data-cy=billImportCard]'));
  await confirmImport(page);
  await closeResult(page);
  expect(rowsOf('m2'), 'after 150').toEqual({ a: 60, b: 52.5, owner: 37.5 });

  dialog = await openImport(page, [pdf.B]);
  let card = dialog.locator('[data-cy=billImportCard]');
  await card.locator('[data-cy=occupiedReplace]').check();
  const [replaced] = await confirmImport(page);
  expect(replaced).toMatchObject({
    totalAmount: 80,
    chargedAmount: 0,
    chargeTakenBack: true
  });
  const said = page.locator(
    '[data-cy=billImportResult] [data-cy=chargeTakenBack]'
  );
  await expect(said).toHaveText(TAKEN_BACK);
  await picture(page, 'H-upload-result-replace-without-charge');
  await closeResult(page);
  expect(billsStored('m2')).toEqual([[80, 0]]);
  expect(rowsOf('m2'), 'the old charge removed').toEqual({
    a: null,
    b: null,
    owner: null
  });
  expect([rentHolds(tenants.a, 'm2'), rentHolds(tenants.b, 'm2')]).toEqual([
    null,
    null
  ]);

  dialog = await openImport(page, [pdf.C]);
  card = dialog.locator('[data-cy=billImportCard]');
  await card.locator('[data-cy=occupiedAdd]').check();
  await chargeOn(card);
  const [added] = await confirmImport(page);
  expect({ sum: added.monthSum, bills: added.monthBills }).toEqual({
    sum: 120,
    bills: 1
  });
  await closeResult(page);
  expect(billsStored('m2')).toEqual([
    [80, 0],
    [120, 120]
  ]);
  expect(rowsOf('m2'), 'the month holds 120').toEqual({
    a: 48,
    b: 42,
    owner: 30
  });
  expect([rentHolds(tenants.a, 'm2'), rentHolds(tenants.b, 'm2')]).toEqual([
    48, 42
  ]);
});

// ─────────────────────────────────────────────────────────────── must-hold 2
test('the month panel: «Διαγραφή» of a bill alone in its open month takes its charge back; of the 50 of 60 + 50 → 60', async ({
  page
}) => {
  await confirmByApi('del', 120, 2);
  expect(rowsOf('del')).toEqual({ a: 48, b: 42, owner: 30 });
  await signIn(page);
  await openBuildingMonth(page, seed.realmName, buildingId, CURRENT);
  const one = billsListed(page, 'del');
  await expect(one, 'a month with ONE bill lists it').toHaveCount(1);
  await expect(one.locator('[data-cy=billDelete]')).toHaveText('Διαγραφή');
  await page.setViewportSize({ width: 1440, height: 2600 });
  await picture(page, 'G-panel-one-bill');
  await one.locator('[data-cy=billDelete]').click();
  await expect(one.locator('[data-cy=billDeleteAsk] span.min-w-0')).toHaveText(
    deleteAsk(120)
  );
  await expect(one.locator('[data-cy=billDeleteAsk] button')).toHaveText([
    'Άκυρο',
    'Διαγραφή'
  ]);
  await picture(page, 'G-panel-delete-question');
  const deleted = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/') && r.request().method() === 'DELETE',
    { timeout: 60_000 }
  );
  await one.locator('[data-cy=billDeleteConfirm]').click();
  expect((await deleted).status(), 'the bill is deleted').toBe(200);
  await expect(billsListed(page, 'del')).toHaveCount(0);
  expect(billsStored('del')).toEqual([]);
  expect(rowsOf('del'), 'rows and the owner’s line gone').toEqual({
    a: null,
    b: null,
    owner: null
  });
  expect(
    [rentHolds(tenants.a, 'del'), rentHolds(tenants.b, 'del')],
    'both rent lines gone'
  ).toEqual([null, null]);

  await confirmByApi('two', 60, 2);
  await confirmByApi('two', 50, 10, { onOccupied: 'add' });
  expect(rowsOf('two')).toEqual({ a: 44, b: 38.5, owner: 27.5 });
  await openBuildingMonth(page, seed.realmName, buildingId, CURRENT);
  const two = billsListed(page, 'two');
  await expect(two).toHaveCount(2);
  await picture(page, 'G-panel-two-bills');
  const fifty = two.filter({ hasText: euro(50) });
  await fifty.locator('[data-cy=billDelete]').click();
  await expect(
    fifty.locator('[data-cy=billDeleteAsk] span.min-w-0')
  ).toHaveText(deleteAsk(50));
  const gone = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/') && r.request().method() === 'DELETE',
    { timeout: 60_000 }
  );
  await fifty.locator('[data-cy=billDeleteConfirm]').click();
  expect((await gone).status()).toBe(200);
  await expect(billsListed(page, 'two')).toHaveCount(1);
  await picture(page, 'G-panel-after-delete');
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(billsStored('two')).toEqual([[60, 60]]);
  expect(rowsOf('two'), 'the month holds 60').toEqual({
    a: 24,
    b: 21,
    owner: 15
  });
  expect([rentHolds(tenants.a, 'two'), rentHolds(tenants.b, 'two')]).toEqual([
    24, 21
  ]);
});

// ─────────────────────────────────────────────────────────────── must-hold 3
test('the bell: «Αναίρεση» right after «Καταχώρηση» → the rents as before, the card back; recorded again it charges once', async ({
  page
}) => {
  const supply = GROUPS.bell.supply;
  const before = rentsOfTheMonth();
  const item = seedBellItem('bell');
  await signIn(page);
  await openBell(page);
  let card = page
    .locator('[data-cy=inboxBillCard]')
    .filter({ hasText: supply });
  await expect(card).toHaveCount(1, { timeout: 60_000 });
  await card.locator('button[role=switch]').click();
  await card.getByRole('button', { name: 'Καταχώρηση' }).click();
  const recorded = page.locator('[data-cy=inboxConfirmedCard]');
  await expect(recorded).toHaveCount(1, { timeout: 60_000 });
  expect(rowsOf('bell')).toEqual({ a: 40, b: 35, owner: 25 });
  await expect(recorded.locator('[data-cy=inboxConfirmedUndo]')).toHaveText(
    'Αναίρεση'
  );
  await picture(page, 'F-bell-recorded-card');
  await recorded.locator('[data-cy=inboxConfirmedUndo]').click();
  await expect(recorded.locator('[data-cy=inboxUndoAsk] .text-sm')).toHaveText(
    UNDO_ASK
  );
  await expect(recorded.locator('[data-cy=inboxUndoAsk] button')).toHaveText([
    'Άκυρο',
    'Αναίρεση'
  ]);
  await picture(page, 'F-bell-undo-question');
  const undone = page.waitForResponse(
    (r) =>
      r.url().includes(`/api/v2/inbox/${item}/undo-confirm`) &&
      r.request().method() === 'POST',
    { timeout: 60_000 }
  );
  await recorded.locator('[data-cy=inboxUndoConfirm]').click();
  expect((await undone).status(), 'the recording is undone').toBe(200);
  await expect(page.locator('[data-cy=inboxConfirmedCard]')).toHaveCount(0);
  card = page.locator('[data-cy=inboxBillCard]').filter({ hasText: supply });
  await expect(card, 'the card is back').toHaveCount(1);
  await expect(page.locator('[data-cy=inboxUndone]')).toHaveText(UNDONE);
  await picture(page, 'F-bell-after-undo');
  expect(itemStatus(item)).toBe('pending');
  expect(billsStored('bell')).toEqual([]);
  expect(rowsOf('bell')).toEqual({ a: null, b: null, owner: null });
  expect(
    rentsOfTheMonth(),
    'the month’s rents, figure for figure, as before the confirm'
  ).toEqual(before);

  await card.locator('button[role=switch]').click();
  await card.getByRole('button', { name: 'Καταχώρηση' }).click();
  await expect(page.locator('[data-cy=inboxConfirmedCard]')).toHaveCount(1, {
    timeout: 60_000
  });
  expect(itemStatus(item)).toBe('confirmed');
  expect(billsStored('bell')).toEqual([[100, 100]]);
  expect(rowsOf('bell'), 'charged once').toEqual({ a: 40, b: 35, owner: 25 });
  expect([rentHolds(tenants.a, 'bell'), rentHolds(tenants.b, 'bell')]).toEqual([
    40, 35
  ]);
});
