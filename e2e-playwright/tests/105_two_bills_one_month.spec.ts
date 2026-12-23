/**
 * TWO BILLS OF ONE SUPPLY IN ONE MONTH — both kept, both charged (order TWOBILLS,
 * 23/12/2026). The landlord's ΔΕΗ sends two bills of one supply issued in the same month
 * (two periods). The month used to hold ONE bill: the second was refused, or with
 * «Αντικατάσταση» it overwrote the first and its charge, and the same file given twice
 * looked like another bill. Now the month's figure of the expense is the SUM of the bills
 * that were charged, a second bill is added only when the landlord chooses «Προσθήκη», the
 * same bill again is refused as a copy, and a replace is offered only with one bill there.
 *
 * Set-up (the census's): one building, flats of 400 / 350 / 250‰, the third vacant (its
 * owner pays). Bill A 120,00 and bill B 60,00 of one supply, both issued this month: the
 * month's 180,00 → 72,00 / 63,00 to the two tenants, 45,00 to the owner.
 * Each group has its OWN expense (its own supply), so the groups do not share a month:
 *   ADD      A, then B with «Προσθήκη» (must-hold 1), then a third bill (no replace with two)
 *   REPLACE  A, then B with «Αντικατάσταση» (must-hold 2)
 *   COPY     A twice in one batch, A again alone, a double submit (must-hold 3)
 *   BELL     the same through the bell, and a copy in the bell (must-hold 4)
 *
 * Every fixture is named TB-105-…, synthetic (9990000xx tax numbers, ΟΔΟΣ ΑΛΦΑ / ΒΗΤΑ),
 * the bills are generated for the day the spec runs into a temporary folder, and all of
 * it is removed before and after the run.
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
/** A mongo shell script's printed output (the lab's or the NAS's database). */
const mongo = (js: string) => String(mongoExec(js) ?? '');
const CURRENT = monthRef(0);
const LAST = monthRef(-1);
const NEXT = monthRef(1);

const NAME = {
  building: 'TB-105-ΟΔΟΣ ΓΑΜΑ 7',
  tenantA: 'TB-105-Ενοικιαστής-Α',
  tenantB: 'TB-105-Ενοικιαστής-Β',
  flats: ['TB-105-Δ1', 'TB-105-Δ2', 'TB-105-Δ3']
};
const MARK = 'TB-105-bell';
const GROUPS = {
  add: { expense: 'TB-105-Ρεύμα Α', supply: '9 99910501-016' },
  replace: { expense: 'TB-105-Ρεύμα Β', supply: '9 99910502-016' },
  copy: { expense: 'TB-105-Ρεύμα Γ', supply: '9 99910503-016' },
  bell: { expense: 'TB-105-Ρεύμα Δ', supply: '9 99910504-016' },
  together: { expense: 'TB-105-Ρεύμα Ε', supply: '9 99910505-016' },
  later: { expense: 'TB-105-Ρεύμα ΣΤ', supply: '9 99910506-016' }
} as const;
type Group = keyof typeof GROUPS;

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-105-'));
const body = (printed: string) => printed.replace(/\D/g, '').slice(0, 9);
const euro = (n: number) => `${n.toFixed(2).replace('.', ',')} €`;

const COPY_REFUSED = `Ο λογαριασμός αυτός έχει ήδη καταχωρηθεί για τον ${accusative(CURRENT)}.`;
const COPY_CARD = 'Ο λογαριασμός φαίνεται να έχει καταχωρηθεί ήδη';
const ADD = 'Προσθήκη ως επιπλέον λογαριασμός του μήνα';
const REPLACE = 'Αντικατάσταση υπάρχοντος λογαριασμού';
const CHOOSE = 'Επιλέξτε προσθήκη ή αντικατάσταση.';
const OCCUPIED = 'Υπάρχει ήδη λογαριασμός για αυτή την περίοδο — Υπάρχον ποσό:';

function accusative(m: { month: number; year: number }) {
  const names = [
    'Ιανουάριο',
    'Φεβρουάριο',
    'Μάρτιο',
    'Απρίλιο',
    'Μάιο',
    'Ιούνιο',
    'Ιούλιο',
    'Αύγουστο',
    'Σεπτέμβριο',
    'Οκτώβριο',
    'Νοέμβριο',
    'Δεκέμβριο'
  ];
  return `${names[m.month - 1]} ${m.year}`;
}
function genitive(m: { month: number; year: number }) {
  const names = [
    'Ιανουαρίου',
    'Φεβρουαρίου',
    'Μαρτίου',
    'Απριλίου',
    'Μαΐου',
    'Ιουνίου',
    'Ιουλίου',
    'Αυγούστου',
    'Σεπτεμβρίου',
    'Οκτωβρίου',
    'Νοεμβρίου',
    'Δεκεμβρίου'
  ];
  return `${names[m.month - 1]} ${m.year}`;
}
const onRent = `✓ στο ενοίκιο ${genitive(CURRENT)}`;

test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

/** A picture of what the landlord sees, kept with the run's results. */
const picture = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage });

let seed: LeaseSeed;
let tenants: { a: LedgerTenant; b: LedgerTenant };
let vacantId = '';
let buildingId = '';
const expenseOf: Record<Group, string> = {
  add: '',
  replace: '',
  copy: '',
  bell: '',
  together: '',
  later: ''
};
const pdf: Record<string, string> = {};

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});

/** Bill A (120) and B (60) of a group's supply, both issued this month, two periods. */
function billsOf(group: Group) {
  const supply = GROUPS[group].supply;
  const issueA = Math.min(new Date().getDate(), 5);
  const common = { supply, due: NEXT.day(16) };
  return {
    A: {
      ...common,
      rf: 'RF33999000000000000000300',
      total: '120,00',
      periodFrom: monthRef(-2).day(5),
      periodTo: LAST.day(4),
      issue: CURRENT.day(issueA)
    },
    B: {
      ...common,
      rf: 'RF33999000000000000000300',
      total: '60,00',
      periodFrom: LAST.day(4),
      periodTo: LAST.lastDay,
      issue: CURRENT.day(Math.min(new Date().getDate(), issueA + 1))
    },
    C: {
      ...common,
      rf: 'RF33999000000000000000300',
      total: '30,00',
      periodFrom: LAST.day(20),
      periodTo: LAST.lastDay,
      issue: CURRENT.day(1)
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

/** The bills stored for a group's expense, as the database holds them. */
function billsStored(
  group: Group
): Array<{ total: number; chargeable: number | null; charged: number | null }> {
  const out = mongo(`
    print(JSON.stringify(db.bills.find({ realmId: '${seed.realmId}', expenseId: '${expenseOf[group]}' })
      .sort({ createdDate: 1 }).toArray().map(function (b) {
        return { total: b.totalAmount, chargeable: b.chargeableAmount === undefined ? null : b.chargeableAmount,
                 charged: b.chargedAmount === undefined ? null : b.chargedAmount };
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

/** «Έξοδα» → «Εισαγωγή Λογαριασμού» → the files → «Συνέχεια»; the window, once read. */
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

/** Switch on «Χρέωση ενοικιαστών» on one card. */
async function chargeOn(card: Locator) {
  const label = card.locator('label').filter({ hasText: 'Χρέωση ενοικιαστών' });
  const sw = label.locator('button[role=switch]');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
}

/** «Επιβεβαίωση Εισαγωγής»; the app's answer, one row per bill. */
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

const asRead = (text: string) =>
  text
    .split('\n')
    .map((l) => l.replace(/[\s\u00a0]+/g, ' ').trim())
    .filter(Boolean);

/** What the window's result says of the shares, and its other lines. */
async function resultSaid(page: Page) {
  const result = page.locator('[data-cy=billImportResult]');
  await expect(result).toBeVisible({ timeout: 30_000 });
  return {
    shares: (
      await result.locator('[data-cy=chargeOutcomeRow]').allInnerTexts()
    ).map(asRead),
    notCharged: (
      await result.locator('[data-cy=shareNotCharged]').allInnerTexts()
    ).map((t) => asRead(t).join(' ')),
    total: (await result.locator('[data-cy=monthTotal]').allInnerTexts()).map(
      (t) => asRead(t).join(' ')
    )
  };
}

async function closeResult(page: Page) {
  await page.locator('[data-cy=closeBillImport]').click();
  await expect(page.locator('[role=dialog]')).toBeHidden();
}

/** Confirm through the API (what the window sends), for the cases no screen can make. */
async function confirmByApi(
  api: APIRequestContext,
  group: Group,
  bill: 'A' | 'B',
  extra: object
) {
  const b = billsOf(group)[bill];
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
          billingId: b.supply,
          totalAmount: Number(b.total.replace(',', '.')),
          periodStart: iso(b.periodFrom),
          periodEnd: iso(b.periodTo),
          issueDate: iso(b.issue),
          dueDate: iso(b.due),
          term: CURRENT.term,
          rfCode: b.rf,
          ...extra
        }
      ]
    }
  });
  expect(r.status()).toBe(200);
  return ((await r.json()) as Array<Record<string, any>>)[0];
}

function seedBellItem(group: Group, bill: 'A' | 'B'): string {
  const b = billsOf(group)[bill];
  const iso = (ddmmyyyy: string) => {
    const [d, m, y] = ddmmyyyy.split('/').map(Number);
    return `ISODate('${new Date(Date.UTC(y, m - 1, d)).toISOString()}')`;
  };
  const out = mongo(`
    var d = {
      _id: ObjectId(),
      realmId: '${seed.realmId}',
      source: 'telegram',
      status: 'pending',
      kind: 'bill',
      sourceFileName: '${MARK}.pdf',
      telegramMessageId: NumberInt(Math.floor(70000 + Math.random() * 9000)),
      parsed: {
        provider: 'deh',
        billingId: '${b.supply}',
        billingIdNormalized: '${b.supply.replace(/\D/g, '')}',
        totalAmount: ${Number(b.total.replace(',', '.'))},
        periodStart: ${iso(b.periodFrom)},
        periodEnd: ${iso(b.periodTo)},
        issueDate: ${iso(b.issue)},
        dueDate: ${iso(b.due)},
        rfCode: '${b.rf}',
        proposedTerm: NumberInt(${CURRENT.term})
      },
      suggestedMatch: {
        buildingId: '${buildingId}',
        buildingName: '${NAME.building}',
        expenseId: '${expenseOf[group]}',
        expenseName: '${GROUPS[group].expense}'
      },
      warnings: [],
      createdDate: new Date(),
      updatedDate: new Date()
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

async function openBellCard(page: Page, supply: string): Promise<Locator> {
  await page.goto(`el/${encodeURIComponent(seed.realmName)}/dashboard`);
  const bell = page.getByRole('button', { name: 'Ειδοποιήσεις' });
  await expect(bell).toBeVisible({ timeout: 60_000 });
  await bell.click();
  const card = page
    .locator('[data-cy=inboxBillCard]')
    .filter({ hasText: supply });
  await expect(card).toHaveCount(1, { timeout: 60_000 });
  return card;
}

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
    a: await tenant(NAME.tenantA, NAME.flats[0], '99900010'),
    b: await tenant(NAME.tenantB, NAME.flats[1], '99900011')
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
      atakPrefix: '999105',
      address: { street1: 'ΟΔΟΣ ΒΗΤΑ 2', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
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
          atakNumber: `99910500${i + 1}`,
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

  for (const group of [
    'add',
    'replace',
    'copy',
    'together',
    'later'
  ] as Group[]) {
    const bills = billsOf(group);
    pdf[`${group}A`] = renderDehBill(WORK, `${group}-A`, bills.A);
    pdf[`${group}B`] = renderDehBill(WORK, `${group}-B`, bills.B);
  }
  pdf.addC = renderDehBill(WORK, 'add-C', billsOf('add').C);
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
test('A, then B with «Προσθήκη»: both kept, the month’s 180,00 → 72,00 / 63,00 / 45,00', async ({
  page
}) => {
  await signIn(page);
  let dialog = await openImport(page, [pdf.addA]);
  await chargeOn(dialog.locator('[data-cy=billImportCard]'));
  await confirmImport(page);
  await closeResult(page);
  expect(rowsOf('add'), 'after A alone').toEqual({ a: 48, b: 42, owner: 30 });

  dialog = await openImport(page, [pdf.addB]);
  const card = dialog.locator('[data-cy=billImportCard]');
  // the line names what is there, and the card asks — none chosen, not confirmable
  await expect(card.locator('[data-cy=monthOccupied]')).toContainText(
    `${OCCUPIED} ${euro(120)}`
  );
  await expect(card.locator('[data-cy=occupiedAdd]')).not.toBeChecked();
  await expect(card.locator('[data-cy=occupiedReplace]')).not.toBeChecked();
  await expect(card).toContainText(ADD);
  await expect(card).toContainText(REPLACE);
  await expect(card.locator('[data-cy=occupiedNeedsChoice]')).toHaveText(
    CHOOSE
  );
  await expect(
    page.locator('[data-cy=confirmBills]'),
    'no confirm until a choice'
  ).toHaveCount(0);
  await picture(page, 'upload-card-choice');
  await card.locator('[data-cy=occupiedAdd]').check();
  await expect(card.locator('[data-cy=occupiedNeedsChoice]')).toHaveCount(0);
  await chargeOn(card);
  const [row] = await confirmImport(page);
  expect({ sum: row.monthSum, bills: row.monthBills }).toEqual({
    sum: 180,
    bills: 2
  });

  expect(await resultSaid(page), 'the result card').toEqual({
    shares: [
      [`${NAME.flats[0]} · ${NAME.tenantA}`, euro(72), onRent],
      [`${NAME.flats[1]} · ${NAME.tenantB}`, euro(63), onRent]
    ],
    notCharged: [],
    total: [`Σύνολο μήνα για τη δαπάνη: ${euro(180)} (2 λογαριασμοί).`]
  });
  await picture(page, 'result-card-total');
  await closeResult(page);

  // the building page: EVERY bill of the expense and month, with its amount (A5)
  await openBuildingMonth(page, seed.realmName, buildingId, CURRENT);
  const ofRow = page.locator(
    `div:has(> [data-cy=tenantExpenseRow][data-expense="${expenseOf.add}"]) [data-cy=expenseRowBill]`
  );
  await expect(ofRow).toHaveCount(2);
  expect((await ofRow.allInnerTexts()).map((t) => asRead(t)[0])).toEqual([
    euro(120),
    euro(60)
  ]);
  // the whole page: the app scrolls inside its own panel, so the window is made tall
  await page.setViewportSize({ width: 1440, height: 2600 });
  await picture(page, 'building-page-two-bills');
  await page.setViewportSize({ width: 1440, height: 900 });

  expect(billsStored('add').map((b) => [b.total, b.charged])).toEqual([
    [120, 120],
    [60, 60]
  ]);
  expect(rowsOf('add'), 'the rows of the month').toEqual({
    a: 72,
    b: 63,
    owner: 45
  });
  expect(
    [rentHolds(tenants.a, 'add'), rentHolds(tenants.b, 'add')],
    'what the rents hold'
  ).toEqual([72, 63]);
});

// ──────────────────────────────────────────────────────── must-hold 2 (two bills there)
test('with two bills there a replace is not offered, and is refused', async ({
  page
}) => {
  await signIn(page);
  const dialog = await openImport(page, [pdf.addC]);
  const card = dialog.locator('[data-cy=billImportCard]');
  await expect(card.locator('[data-cy=monthOccupied]')).toContainText(
    `${OCCUPIED} ${euro(120)}, ${euro(60)}`
  );
  await expect(card).toContainText(ADD);
  await expect(card.locator('[data-cy=occupiedReplace]')).toHaveCount(0);
  await expect(card).not.toContainText(REPLACE);

  const api = await request.newContext();
  const refused = await confirmByApi(api, 'add', 'B', {
    totalAmount: 30,
    onOccupied: 'replace',
    chargeThisMonth: true
  });
  await api.dispose();
  expect(refused).toMatchObject({ saveFailed: true, status: 409 });
  expect(refused.error).toBe(
    `Η δαπάνη «${GROUPS.add.expense}» έχει ήδη λογαριασμό για τον ${accusative(CURRENT)}.`
  );
  expect(billsStored('add')).toHaveLength(2);
  expect(rowsOf('add')).toEqual({ a: 72, b: 63, owner: 45 });
});

// ─────────────────────────────────────────────────────── must-hold 2 (one bill there)
test('B with «Αντικατάσταση» (one bill there): as today, 24,00 / 21,00 / 15,00, and B’s chargeable', async ({
  page
}) => {
  await signIn(page);
  let dialog = await openImport(page, [pdf.replaceA]);
  await chargeOn(dialog.locator('[data-cy=billImportCard]'));
  await confirmImport(page);
  await closeResult(page);

  dialog = await openImport(page, [pdf.replaceB]);
  const card = dialog.locator('[data-cy=billImportCard]');
  await card.locator('[data-cy=occupiedReplace]').check();
  await chargeOn(card);
  const [row] = await confirmImport(page);
  expect({ sum: row.monthSum, bills: row.monthBills }).toEqual({
    sum: 60,
    bills: 1
  });
  const said = await resultSaid(page);
  expect(said.total, 'one bill: no total line').toEqual([]);
  await closeResult(page);
  expect(billsStored('replace')).toEqual([
    { total: 60, chargeable: null, charged: 60 }
  ]);
  expect(rowsOf('replace')).toEqual({ a: 24, b: 21, owner: 15 });
});

// ─────────────────────────────────────────────────────────────── must-hold 3
test('the copy: A twice in one batch, A again alone, a double submit — one bill, one charge', async ({
  page
}) => {
  await signIn(page);
  let dialog = await openImport(page, [pdf.copyA, pdf.copyA]);
  const cards = dialog.locator('[data-cy=billImportCard]');
  // the second card is a copy of the first (the key the parse computed): it says so
  // and is not sent (T5)
  await expect(cards.nth(1).locator('[data-cy=billCopy]')).toHaveText(
    COPY_CARD
  );
  await expect(cards.nth(1).locator('[data-cy=occupiedAdd]')).toHaveCount(0);
  await chargeOn(cards.nth(0));
  await chargeOn(cards.nth(1));
  await expect(page.locator('[data-cy=confirmBills]')).toContainText('(1)');
  const answer = await confirmImport(page);
  expect(answer.map((r) => (r.saveFailed ? r.error : 'saved'))).toEqual([
    'saved'
  ]);
  await closeResult(page);
  expect(billsStored('copy')).toHaveLength(1);
  expect(rowsOf('copy')).toEqual({ a: 48, b: 42, owner: 30 });

  dialog = await openImport(page, [pdf.copyA]);
  const card = dialog.locator('[data-cy=billImportCard]');
  await expect(card.locator('[data-cy=billCopy]')).toHaveText(COPY_CARD);
  await expect(card.locator('[data-cy=occupiedAdd]')).toHaveCount(0);
  await expect(
    page.locator('[data-cy=confirmBills]'),
    'a copy cannot be confirmed'
  ).toHaveCount(0);
  await picture(page, 'upload-card-copy');
  await page.keyboard.press('Escape');

  // two requests of one confirm at once: one bill (the unique key), the other a copy
  const api = await request.newContext();
  const both = await Promise.all([
    confirmByApi(api, 'copy', 'B', {
      onOccupied: 'add',
      chargeThisMonth: true
    }),
    confirmByApi(api, 'copy', 'B', { onOccupied: 'add', chargeThisMonth: true })
  ]);
  await api.dispose();
  expect(both.filter((r) => r.saveFailed).map((r) => r.error)).toEqual([
    COPY_REFUSED
  ]);
  expect(billsStored('copy').map((b) => b.total)).toEqual([120, 60]);
  expect(rowsOf('copy')).toEqual({ a: 72, b: 63, owner: 45 });
});

// ─────────────────────────────────────── T5: the landlord's two bills, uploaded together
test('A and B of one supply and month in ONE upload: «Προσθήκη» on the second → both kept, both cards say 180,00 € (2)', async ({
  page
}) => {
  await signIn(page);
  const dialog = await openImport(page, [pdf.togetherA, pdf.togetherB]);
  const cards = dialog.locator('[data-cy=billImportCard]');
  // the first card is new; the later one knows the earlier one of this import
  await expect(cards.nth(0).locator('[data-cy=monthOccupied]')).toHaveCount(0);
  await expect(cards.nth(1).locator('[data-cy=monthInThisImport]')).toHaveText(
    `Άλλος λογαριασμός αυτής της εισαγωγής είναι για την ίδια δαπάνη και μήνα (${euro(120)}).`
  );
  await expect(cards.nth(1).locator('[data-cy=occupiedAdd]')).not.toBeChecked();
  await expect(cards.nth(1).locator('[data-cy=occupiedReplace]')).toHaveCount(
    0
  );
  await expect(
    cards.nth(1).locator('[data-cy=occupiedNeedsChoice]')
  ).toHaveText('Επιλέξτε προσθήκη για να καταχωρηθεί.');
  await chargeOn(cards.nth(0));
  await chargeOn(cards.nth(1));
  await expect(page.locator('[data-cy=confirmBills]')).toContainText('(1)');
  await cards.nth(1).scrollIntoViewIfNeeded();
  await cards.nth(1).screenshot({
    path: test.info().outputPath('together-review-second-card.png')
  });
  await cards.nth(1).locator('[data-cy=occupiedAdd]').check();
  await expect(page.locator('[data-cy=confirmBills]')).toContainText('(2)');
  const answer = await confirmImport(page);
  expect(answer.map((r) => (r.saveFailed ? r.error : 'saved'))).toEqual([
    'saved',
    'saved'
  ]);
  const result = page.locator('[data-cy=billImportResult]');
  await expect(result.locator('[data-cy=importedBill]')).toHaveCount(2);
  await expect(result.locator('[data-cy=monthTotal]')).toHaveText([
    `Σύνολο μήνα για τη δαπάνη: ${euro(180)} (2 λογαριασμοί).`,
    `Σύνολο μήνα για τη δαπάνη: ${euro(180)} (2 λογαριασμοί).`
  ]);
  await picture(page, 'together-result', true);
  await closeResult(page);
  expect(billsStored('together').map((b) => [b.total, b.charged])).toEqual([
    [120, 120],
    [60, 60]
  ]);
  expect(rowsOf('together')).toEqual({ a: 72, b: 63, owner: 45 });
});

// ──────────────────────────────────── V3: «charge later», as the deployed app allows it
test('A stored with the charge off; A again with the charge on → one bill, 48,00 / 42,00 / 30,00', async ({
  page
}) => {
  await signIn(page);
  let dialog = await openImport(page, [pdf.laterA]);
  await confirmImport(page);
  await expect(dialog, 'no charge: the window closes').toBeHidden({
    timeout: 30_000
  });
  expect(billsStored('later')).toEqual([
    { total: 120, chargeable: null, charged: 0 }
  ]);

  dialog = await openImport(page, [pdf.laterA]);
  const card = dialog.locator('[data-cy=billImportCard]');
  await expect(card.locator('[data-cy=billCopy]')).toHaveText(COPY_CARD);
  await expect(card.locator('[data-cy=billCopyUncharged]')).toHaveText(
    'Ο λογαριασμός έχει καταχωρηθεί χωρίς χρέωση ενοικιαστών.'
  );
  await expect(
    page.locator('[data-cy=confirmBills]'),
    'the switch off: not confirmable'
  ).toHaveCount(0);
  await card.scrollIntoViewIfNeeded();
  await card.screenshot({
    path: test.info().outputPath('later-copy-card-off.png')
  });
  await chargeOn(card);
  await expect(page.locator('[data-cy=confirmBills]')).toContainText('(1)');
  await card.screenshot({
    path: test.info().outputPath('later-copy-card-on.png')
  });
  const [row] = await confirmImport(page);
  expect(row).toMatchObject({
    chargedStored: true,
    charged: true,
    monthSum: 120
  });
  const said = await resultSaid(page);
  expect(said.shares).toEqual([
    [`${NAME.flats[0]} · ${NAME.tenantA}`, euro(48), onRent],
    [`${NAME.flats[1]} · ${NAME.tenantB}`, euro(42), onRent]
  ]);
  await picture(page, 'later-result');
  await closeResult(page);
  expect(billsStored('later')).toEqual([
    { total: 120, chargeable: null, charged: 120 }
  ]);
  expect(rowsOf('later')).toEqual({ a: 48, b: 42, owner: 30 });
});

// ─────────────────────────────────────────────────────────────── must-hold 4
test('the bell: B’s card shows the line and the choice; «Προσθήκη» → 72,00 / 63,00 / 45,00; a copy closes', async ({
  page
}) => {
  const supply = GROUPS.bell.supply;
  await signIn(page);

  const first = seedBellItem('bell', 'A');
  let card = await openBellCard(page, supply);
  await expect(card.locator('[data-cy=monthOccupied]')).toHaveCount(0);
  await card.locator('button[role=switch]').click();
  await card.getByRole('button', { name: 'Καταχώρηση' }).click();
  await expect(page.locator('[data-cy=inboxConfirmedCard]')).toHaveCount(1, {
    timeout: 60_000
  });
  expect(itemStatus(first)).toBe('confirmed');
  expect(rowsOf('bell')).toEqual({ a: 48, b: 42, owner: 30 });

  const second = seedBellItem('bell', 'B');
  card = await openBellCard(page, supply);
  await expect(card.locator('[data-cy=monthOccupied]')).toContainText(
    `${OCCUPIED} ${euro(120)}`
  );
  await expect(card).toContainText(ADD);
  await expect(card).toContainText(REPLACE);
  await expect(card.locator('[data-cy=occupiedNeedsChoice]')).toHaveText(
    CHOOSE
  );
  const record = card.getByRole('button', { name: 'Καταχώρηση' });
  await expect(record, 'waits for the choice').toBeDisabled();
  await picture(page, 'bell-card-choice');
  await card.locator('[data-cy=occupiedAdd]').check();
  await expect(record).toBeEnabled();
  await card.locator('button[role=switch]').click();
  await record.click();
  const recorded = page.locator('[data-cy=inboxConfirmedCard]');
  await expect(recorded).toHaveCount(1, { timeout: 60_000 });
  await expect(recorded.locator('[data-cy=monthTotal]')).toHaveText(
    `Σύνολο μήνα για τη δαπάνη: ${euro(180)} (2 λογαριασμοί).`
  );
  expect(
    (await recorded.locator('[data-cy=chargeOutcomeRow]').allInnerTexts())
      .map(asRead)
      .map((r) => r.slice(0, 2))
  ).toEqual([
    [`${NAME.flats[0]} · ${NAME.tenantA}`, euro(72)],
    [`${NAME.flats[1]} · ${NAME.tenantB}`, euro(63)]
  ]);
  await picture(page, 'bell-recorded-total');
  expect(itemStatus(second)).toBe('confirmed');
  expect(rowsOf('bell')).toEqual({ a: 72, b: 63, owner: 45 });

  const copy = seedBellItem('bell', 'A');
  card = await openBellCard(page, supply);
  await expect(card.locator('[data-cy=billCopy]')).toHaveText(COPY_CARD);
  await picture(page, 'bell-card-copy');
  await card.locator('button[role=switch]').click();
  await card.getByRole('button', { name: 'Καταχώρηση' }).click();
  const closed = page.locator('[data-cy=inboxConfirmedCard]');
  await expect(closed.locator('[data-cy=billCopy]')).toHaveText(COPY_CARD, {
    timeout: 60_000
  });
  expect(itemStatus(copy)).toBe('confirmed');
  expect(billsStored('bell')).toHaveLength(2);
  expect(rowsOf('bell'), 'nothing charged twice').toEqual({
    a: 72,
    b: 63,
    owner: 45
  });
});
