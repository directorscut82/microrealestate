/**
 * A BILL FINDS THE EXPENSE ITS SUPPLY NUMBER WAS RECORDED ON BEFORE (order KNOWN,
 * 26/12/2026). A bill whose supply number no expense carries arrives unmatched: the
 * landlord picks the building and an existing expense by hand and records it. Nothing
 * remembered the number, so the next bill of that supply asked again, every month. Now the
 * matcher, where its answer is «none», asks which expense already holds a RECORDED bill of
 * that number (one live expense → the match). Nothing is written onto the expense.
 *   MATCH   bill A chosen by hand and recorded; bill B of the next month arrives with
 *           «Έξοδο» already filled, and recorded with the switch on it charges the
 *           expense's tenants as any matched bill (must-hold 1)
 *   DELETE  the earlier bill deleted from the month panel: the next bill is unmatched
 *           again (must-hold 4)
 *   BELL    B's card in the bell, its target taken from A's recorded bill (seeded as the bot
 *           writes it, marked): one press records and charges once; with A deleted from the
 *           month panel, the card asks for the destination (repair 1, R2)
 *   COPY    the same file again once it is recorded: now matched, so the card calls it a
 *           copy, and a confirm of it is refused; the tenants are charged once (must-hold 3)
 *
 * Set-up: one building, flats of 400 / 350 / 250‰, the third vacant (its owner pays); two
 * expenses that carry NO supply number. Every fixture is named TB-121-…, synthetic
 * (9990000xx tax numbers, ΟΔΟΣ ΑΛΦΑ / ΒΗΤΑ); the bills are generated for the day the spec
 * runs into a temporary folder, and all of it is removed before and after the run.
 */
import { expect, Locator, Page, request, test } from '@playwright/test';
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
  building: 'TB-121-ΟΔΟΣ ΑΛΦΑ 21',
  tenantA: 'TB-121-Ενοικιαστής-Α',
  tenantB: 'TB-121-Ενοικιαστής-Β',
  flats: ['TB-121-Δ1', 'TB-121-Δ2', 'TB-121-Δ3']
};
const GROUPS = {
  match: { expense: 'TB-121-Ρεύμα Α', supply: '9 99912151-016' },
  del: { expense: 'TB-121-Ρεύμα Β', supply: '9 99912152-016' },
  copy: { expense: 'TB-121-Ρεύμα Γ', supply: '9 99912153-016' },
  bell: { expense: 'TB-121-Ρεύμα Δ', supply: '9 99912154-016' },
  stale: { expense: 'TB-121-Ρεύμα Ε', supply: '9 99912155-016' }
} as const;
type Group = keyof typeof GROUPS;

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-121-'));
const today = new Date().getDate();

test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

const picture = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) });

let seed: LeaseSeed;
let tenants: { a: LedgerTenant; b: LedgerTenant };
let vacantId = '';
let buildingId = '';
const expenseOf: Record<Group, string> = {
  match: '',
  del: '',
  copy: '',
  bell: '',
  stale: ''
};
const MARK = 'TB-121-bell';
const pdf: Record<string, string> = {};

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});

/** Bill A issued last month, bill B this month: two months of one supply. */
function billsOf(group: Group) {
  const common = {
    supply: GROUPS[group].supply,
    rf: 'RF33999000000000000000300'
  };
  return {
    A: {
      ...common,
      total: '100,00',
      periodFrom: monthRef(-2).day(4),
      periodTo: LAST.day(3),
      issue: LAST.day(5),
      due: LAST.day(25)
    },
    B: {
      ...common,
      total: '50,00',
      periodFrom: LAST.day(3),
      periodTo: CURRENT.day(Math.min(today, 2)),
      issue: CURRENT.day(Math.min(today, 3)),
      due: NEXT.day(16)
    }
  };
}

/** The month's rows of a group's expense: the two flats' shares and the owner's. */
function rowsOf(group: Group, term: number) {
  const out = mongo(`
    var b = db.buildings.findOne({_id: ObjectId('${buildingId}')});
    var at = function (pid) {
      var u = (b.units || []).filter(function (x) { return String(x.propertyId) === pid; })[0];
      var c = ((u && u.monthlyCharges) || []).filter(function (c) {
        return Number(c.term) === ${term} && String(c.expenseId) === '${expenseOf[group]}';
      })[0];
      return c ? c.amount : null;
    };
    var o = (b.ownerMonthlyExpenses || []).filter(function (c) {
      return Number(c.term) === ${term} && String(c.expenseId) === '${expenseOf[group]}';
    })[0];
    print(JSON.stringify({ a: at('${tenants.a.propertyId}'), b: at('${tenants.b.propertyId}'), owner: o ? o.amount : null }));
  `);
  return JSON.parse(out.trim().split('\n').pop() || '{}');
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

/** «Έξοδα» → «Εισαγωγή Λογαριασμού» → the file → «Συνέχεια»: its card. */
async function openImport(page: Page, file: string): Promise<Locator> {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=importBill]').click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[type=file]').setInputFiles([file]);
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
  return card;
}

/** The card's target line: «Έξοδο <expense> · <building>», or nothing when unmatched. */
const targetLine = (card: Locator, group: Group) =>
  card.locator('span.font-medium', {
    hasText: `${GROUPS[group].expense} · ${NAME.building}`
  });

/** An unmatched card: the building, then the expense, chosen by hand. */
async function chooseByHand(page: Page, card: Locator, group: Group) {
  const combos = card.locator('[role=combobox]');
  if (!(await combos.first().innerText()).includes(NAME.building)) {
    await combos.first().click();
    await page
      .locator('[role=listbox] [role=option]')
      .filter({ hasText: NAME.building })
      .first()
      .click();
  }
  await expect(combos).toHaveCount(2);
  await combos.nth(1).click();
  await page
    .locator('[role=listbox] [role=option]')
    .filter({ hasText: GROUPS[group].expense })
    .first()
    .click();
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
  expect(response.status(), 'the bill is confirmed').toBe(200);
  const rows = (await response.json()) as Array<Record<string, any>>;
  expect(rows[0].error, JSON.stringify(rows[0])).toBeUndefined();
  // a bill recorded without a charge closes the window by itself; with one, its result
  // stays until «Κλείσιμο»
  const dialog = page.locator('[role=dialog]');
  const result = page.locator('[data-cy=closeBillImport]');
  await expect(dialog.or(result).first()).toBeVisible();
  await expect
    .poll(
      async () => (await result.isVisible()) || !(await dialog.isVisible()),
      {
        timeout: 30_000
      }
    )
    .toBe(true);
  if (await result.isVisible()) await result.click();
  await expect(dialog).toBeHidden();
  return rows[0];
}

/** The bills listed under an expense's row of the month panel. */
const billsListed = (page: Page, group: Group) =>
  page.locator(
    `[data-cy=tenantExpenseRow][data-expense="${expenseOf[group]}"] + [data-cy=expenseRowBills] [data-cy=expenseRowBill]`
  );

async function removeFixtures() {
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, {
    tenants: [NAME.tenantA, NAME.tenantB],
    buildings: [NAME.building],
    properties: NAME.flats
  });
  // the bills of a removed building (their numbers would be known bills of the next run)
  mongo(
    `var r = db.bills.remove({ realmId: '${seed.realmId}', billingId: { $in: ${JSON.stringify(Object.values(GROUPS).map((g) => g.supply))} } }); print(r.nRemoved);`
  );
  mongo(
    `var r = db.inboxitems.remove({ sourceFileName: '${MARK}.pdf' }); print(r.nRemoved);`
  );
  await api.dispose();
}

test.beforeAll(async () => {
  test.setTimeout(6 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: server and browser disagree.'
  );
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeFixtures();
  const tenant = (tenantName: string, propertyName: string, afm: string) =>
    createLedgerTenant(api, seed, {
      tenantName,
      propertyName,
      afmFirst8: afm,
      rent: 300,
      monthsBack: 2
    });
  tenants = {
    a: await tenant(NAME.tenantA, NAME.flats[0], '99900040'),
    b: await tenant(NAME.tenantB, NAME.flats[1], '99900041')
  };
  const vacant = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: auth(),
    data: {
      name: NAME.flats[2],
      type: 'apartment',
      price: 300,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 21', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201]).toContain(vacant.status());
  vacantId = (await vacant.json())._id;
  const b = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: auth(),
    data: {
      name: NAME.building,
      atakPrefix: '999123',
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 21', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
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
          atakNumber: `99912300${i + 1}`,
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
    // NO supply number on the expense: the landlord never typed it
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
          startTerm: monthRef(-2).term,
          chargeOwnerWhenVacant: true
        }
      }
    );
    expect([200, 201], await e.text()).toContain(e.status());
    expenseOf[group] = (
      (await e.json()).expenses as Array<{ _id: string; name: string }>
    ).find((x) => x.name === GROUPS[group].expense)!._id;
    const bills = billsOf(group);
    for (const k of ['A', 'B'] as const) {
      pdf[`${group}-${k}`] = renderDehBill(
        WORK,
        `tb-121-${group}-${k}`,
        bills[k]
      );
    }
  }
  await api.dispose();
});

test.afterAll(async () => {
  if (seed) await removeFixtures();
  fs.rmSync(WORK, { recursive: true, force: true });
});

// ─────────────────────────────────────────────────────────────── must-hold 1
test('bill A chosen by hand and recorded; bill B arrives matched, and charges the expense’s tenants', async ({
  page
}) => {
  await signIn(page);
  let card = await openImport(page, pdf['match-A']);
  await expect(
    targetLine(card, 'match'),
    'an unknown supply: unmatched'
  ).toHaveCount(0);
  await picture(page, 'A-first-bill-unmatched');
  await chooseByHand(page, card, 'match');
  await confirmImport(page);
  expect(billsStored('match'), 'A recorded, not charged').toEqual([[100, 0]]);

  card = await openImport(page, pdf['match-B']);
  await expect(
    targetLine(card, 'match'),
    'the next bill of the supply: «Έξοδο» already filled'
  ).toHaveCount(1);
  await expect(
    card.locator('[role=combobox]'),
    'nothing to choose'
  ).toHaveCount(0);
  await picture(page, 'B-next-bill-matched');
  await chargeOn(card);
  await confirmImport(page);
  expect(billsStored('match')).toEqual([
    [100, 0],
    [50, 50]
  ]);
  expect(rowsOf('match', CURRENT.term), 'the month of B: 50 by ‰').toEqual({
    a: 20,
    b: 17.5,
    owner: 12.5
  });
  expect([
    rentHolds(tenants.a, 'match'),
    rentHolds(tenants.b, 'match')
  ]).toEqual([20, 17.5]);
  // nothing was written onto the expense: it still carries no supply number
  const carried = mongo(`
    var b = db.buildings.findOne({_id: ObjectId('${buildingId}')});
    var e = b.expenses.filter(function (x) { return x._id.valueOf() === '${expenseOf.match}'; })[0];
    print(JSON.stringify(e.billingId === undefined ? null : e.billingId));
  `);
  expect(JSON.parse(carried.trim().split('\n').pop() || '"?"')).toBeNull();
});

// ─────────────────────────────────────────────────────────────── must-hold 4
test('the earlier bill deleted from the month panel: the next bill is unmatched again', async ({
  page
}) => {
  await signIn(page);
  let card = await openImport(page, pdf['del-A']);
  await chooseByHand(page, card, 'del');
  await confirmImport(page);
  expect(billsStored('del')).toEqual([[100, 0]]);

  card = await openImport(page, pdf['del-B']);
  await expect(targetLine(card, 'del'), 'known while A stands').toHaveCount(1);
  await page
    .locator('[role=dialog] button', { hasText: 'Ακύρωση' })
    .first()
    .click();
  await expect(page.locator('[role=dialog]')).toBeHidden();

  await openBuildingMonth(page, seed.realmName, buildingId, LAST);
  const listed = billsListed(page, 'del');
  await expect(listed).toHaveCount(1);
  await listed.locator('[data-cy=billDelete]').click();
  const deleted = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/') && r.request().method() === 'DELETE',
    { timeout: 60_000 }
  );
  await listed.locator('[data-cy=billDeleteConfirm]').click();
  expect((await deleted).status(), 'A is deleted').toBe(200);
  expect(billsStored('del')).toEqual([]);

  card = await openImport(page, pdf['del-B']);
  await expect(targetLine(card, 'del'), 'A gone: unmatched again').toHaveCount(
    0
  );
  await picture(page, 'C-after-delete-unmatched');
});

// ─────────────────────────────────────────────────────────────── must-hold 3
test('the same file again once recorded: matched, called a copy, refused; charged once', async ({
  page
}) => {
  await signIn(page);
  let card = await openImport(page, pdf['copy-A']);
  await chooseByHand(page, card, 'copy');
  await chargeOn(card);
  const first = await confirmImport(page);
  expect(billsStored('copy')).toEqual([[100, 100]]);
  const charged = rowsOf('copy', LAST.term);
  expect(charged, 'A charged by ‰').toEqual({ a: 40, b: 35, owner: 25 });

  card = await openImport(page, pdf['copy-A']);
  await expect(targetLine(card, 'copy'), 'the same file: matched').toHaveCount(
    1
  );
  await expect(card.locator('[data-cy=billCopy]')).toBeVisible();
  await picture(page, 'D-same-file-a-copy');
  // what the window would send for it: refused as a copy
  const api = await request.newContext();
  const r = await api.post(`${GATEWAY}/api/v2/bills/confirm`, {
    headers: auth(),
    data: {
      bills: [
        {
          buildingId,
          expenseId: expenseOf.copy,
          expenseName: GROUPS.copy.expense,
          provider: 'deh',
          billingId: first.billingId,
          totalAmount: first.totalAmount,
          periodStart: first.periodStart,
          periodEnd: first.periodEnd,
          issueDate: first.issueDate,
          dueDate: first.dueDate,
          term: first.term,
          rfCode: first.rfCode,
          identityKey: first.identityKey,
          chargeThisMonth: true
        }
      ]
    }
  });
  expect(r.status()).toBe(200);
  const [row] = (await r.json()) as Array<Record<string, any>>;
  expect(row.status, JSON.stringify(row)).toBe(409);
  await api.dispose();
  expect(billsStored('copy'), 'one bill').toEqual([[100, 100]]);
  expect(rowsOf('copy', LAST.term), 'charged once').toEqual(charged);
});

// ─────────────────────────────────────────────────────────────── repair 1, R2 (the bell)
/** B in the bell as the bot writes it when A's recorded bill gave its expense: marked. */
function seedBellItem(group: Group): string {
  const b = billsOf(group).B;
  const iso = (ddmmyyyy: string) => {
    const [d, m, y] = ddmmyyyy.split('/').map(Number);
    return `ISODate('${new Date(Date.UTC(y, m - 1, d)).toISOString()}')`;
  };
  const supply = GROUPS[group].supply;
  const out = mongo(`
    var d = {
      _id: ObjectId(), realmId: '${seed.realmId}', source: 'telegram', status: 'pending', kind: 'bill',
      sourceFileName: '${MARK}.pdf', telegramMessageId: NumberInt(Math.floor(90000 + Math.random() * 9000)),
      parsed: {
        provider: 'deh', billingId: '${supply}', billingIdNormalized: '${supply.replace(/\D/g, '')}',
        totalAmount: 50, periodStart: ${iso(b.periodFrom)}, periodEnd: ${iso(b.periodTo)},
        issueDate: ${iso(b.issue)}, dueDate: ${iso(b.due)}, rfCode: '${b.rf}', proposedTerm: NumberInt(${CURRENT.term})
      },
      suggestedMatch: { buildingId: '${buildingId}', buildingName: '${NAME.building}', expenseId: '${expenseOf[group]}',
        expenseName: '${GROUPS[group].expense}', recordedBillKeys: ['${supply.replace(/\D/g, '')}'] },
      warnings: [], createdDate: new Date(), updatedDate: new Date()
    };
    db.inboxitems.insert(d);
    print(d._id.valueOf());
  `);
  return out.trim().split('\n').pop() || '';
}
async function bellCard(page: Page, group: Group): Promise<Locator> {
  await page.goto(`el/${encodeURIComponent(seed.realmName)}/dashboard`);
  const bell = page.getByRole('button', { name: 'Ειδοποιήσεις' });
  await expect(bell).toBeVisible({ timeout: 60_000 });
  await bell.click();
  const card = page
    .locator('[data-cy=inboxBillCard]')
    .filter({ hasText: GROUPS[group].supply });
  await expect(card).toHaveCount(1, { timeout: 60_000 });
  return card;
}

test('the bell: B matched by A’s recorded bill — one press records it and charges once', async ({
  page
}) => {
  await signIn(page);
  const card = await openImport(page, pdf['bell-A']);
  await chooseByHand(page, card, 'bell');
  await confirmImport(page);
  expect(billsStored('bell')).toEqual([[100, 0]]);
  seedBellItem('bell');
  const b = await bellCard(page, 'bell');
  await expect(b).toContainText(
    `Αντιστοιχεί: ${NAME.building} · ${GROUPS.bell.expense}`
  );
  await expect(b.locator('[role=combobox]')).toHaveCount(0);
  await picture(page, 'E-bell-matched');
  await b.locator('button[role=switch]').click();
  await b.getByRole('button', { name: 'Καταχώρηση' }).click();
  await expect(page.locator('[data-cy=inboxConfirmedCard]')).toHaveCount(1, {
    timeout: 60_000
  });
  expect(billsStored('bell')).toEqual([
    [100, 0],
    [50, 50]
  ]);
  expect(rowsOf('bell', CURRENT.term), 'charged once').toEqual({
    a: 20,
    b: 17.5,
    owner: 12.5
  });
});

test('the bell: A deleted from the month panel — B’s card asks for the destination; chosen, it records once', async ({
  page
}) => {
  await signIn(page);
  const card = await openImport(page, pdf['stale-A']);
  await chooseByHand(page, card, 'stale');
  await confirmImport(page);
  seedBellItem('stale');
  let b = await bellCard(page, 'stale');
  await expect(b).toContainText('Αντιστοιχεί');
  await page.keyboard.press('Escape');

  await openBuildingMonth(page, seed.realmName, buildingId, LAST);
  const listed = billsListed(page, 'stale');
  await expect(listed).toHaveCount(1);
  await listed.locator('[data-cy=billDelete]').click();
  const deleted = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/') && r.request().method() === 'DELETE',
    { timeout: 60_000 }
  );
  await listed.locator('[data-cy=billDeleteConfirm]').click();
  expect((await deleted).status(), 'A is deleted').toBe(200);
  expect(billsStored('stale')).toEqual([]);

  b = await bellCard(page, 'stale');
  await expect(b).not.toContainText('Αντιστοιχεί');
  await expect(b).toContainText(
    'Δεν βρέθηκε δαπάνη με αυτόν τον αριθμό παροχής'
  );
  await expect(b.getByRole('button', { name: 'Καταχώρηση' })).toBeDisabled();
  await picture(page, 'F-bell-asks-after-delete');
  await chooseByHand(page, b, 'stale');
  await b.getByRole('button', { name: 'Καταχώρηση' }).click();
  await expect(page.locator('[data-cy=inboxConfirmedCard]')).toHaveCount(1, {
    timeout: 60_000
  });
  expect(billsStored('stale')).toEqual([[50, 0]]);
});
