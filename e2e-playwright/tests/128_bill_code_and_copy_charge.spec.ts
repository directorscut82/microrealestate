/**
 * THE CARDS OF UTILITY BILLS, THREE CHOICES OF THE OWNER (order CARD-Q, 29/12/2026, from real pictures).
 *  1. Under the payment code the card says the amount the code carries, only when it is not the
 *     amount on the card: «Ο κωδικός πληρωμής αφορά 100,00 €.» (what is scanned pays the code's figure,
 *     whatever was typed).
 *  2. A bill recorded with a TYPED amount and not charged is charged from the card of its copy: the
 *     card shows the STORED bill's figures, read-only, and the charge switch; what is charged is what
 *     the card shows, once.
 *  3. The upload window's copy of a bill to type holds no box.
 *
 * Set-up: one building, flats of 400 / 350 / 250‰, the third vacant (its owner pays), an invented ΔΕΗ
 * photo issued this month that prints its total 110,00 ONCE (the generator's `totalInTable: false`:
 * not confirmed, typed on its card) and its amount code «000000100,00 3» (the code drawn carries 100,00).
 *   the card to type          → no line; 105,00 typed → «Ο κωδικός πληρωμής αφορά 100,00 €.»; 100,00 → none
 *   105,00 recorded, switch off → the bill 105,00 stored, marked typed, nothing charged
 *   the same photo again      → «Ποσό 105,00 €» of the stored bill, no box, the switch; recorded with it
 *                               on: 42 / 36,75 / the owner 26,25, the bill charged 105,00, once
 *   the same photo a third time → a plain copy: no figures, no switch, nothing to record
 * Fixtures TB-128-…, synthetic (9990000xx tax numbers, ΟΔΟΣ ΑΛΦΑ / ΓΑΜΑ), the photo generated into a
 * temporary folder; all of it removed before and after the run. The photo is read by the recogniser.
 */
import { Locator, Page, expect, request, test } from '@playwright/test';
import { execFileSync } from 'child_process';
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
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const mongo = (js: string) => String(mongoExec(js) ?? '');
const CURRENT = monthRef(0);
const NEXT = monthRef(1);
const TODAY = new Date().getDate();

const NAME = {
  building: 'TB-128-ΟΔΟΣ ΓΑΜΑ 28',
  expense: 'TB-128-Ρεύμα',
  tenantA: 'TB-128-Ενοικιαστής-Α',
  tenantB: 'TB-128-Ενοικιαστής-Β',
  flats: ['TB-128-Δ1', 'TB-128-Δ2', 'TB-128-Δ3']
};
const SUPPLY = '999912802';
const FILE = 'tb-128-deh.png';
const euro = (n: number) => `${n.toFixed(2).replace('.', ',')} €`;

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-128-'));

test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

const picture = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) });

let seed: LeaseSeed;
let tenants: { a: LedgerTenant; b: LedgerTenant };
let buildingId = '';
let expenseId = '';
let photo = '';

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});
const rf = (ref: string) => {
  const s = (ref + 'RF00').replace(/[A-Z]/g, (c) =>
    String(c.charCodeAt(0) - 55)
  );
  let m = 0;
  for (const ch of s) m = (m * 10 + Number(ch)) % 97;
  return 'RF' + String(98 - m).padStart(2, '0') + ref;
};

/** The bills stored for the expense, as the database holds them. */
function billsStored(): Array<{
  total: number;
  typed: boolean;
  charged: number | null;
}> {
  const out = mongo(`
    print(JSON.stringify(db.bills.find({ realmId: '${seed.realmId}', expenseId: '${expenseId}' })
      .toArray().map(function (b) {
        return { total: b.totalAmount, typed: b.amountTyped === true,
                 charged: b.chargedAmount === undefined ? null : b.chargedAmount };
      })));
  `);
  return JSON.parse(out.trim().split('\n').pop() || '[]');
}

/** The month's rows of the expense: the two flats' shares and the owner's. */
function rowsOf(): {
  a: number | null;
  b: number | null;
  owner: number | null;
} {
  const out = mongo(`
    var b = db.buildings.findOne({_id: ObjectId('${buildingId}')});
    var at = function (pid) {
      var u = (b.units || []).filter(function (x) { return String(x.propertyId) === pid; })[0];
      var c = ((u && u.monthlyCharges) || []).filter(function (c) {
        return Number(c.term) === ${CURRENT.term} && String(c.expenseId) === '${expenseId}';
      })[0];
      return c ? c.amount : null;
    };
    var o = (b.ownerMonthlyExpenses || []).filter(function (c) {
      return Number(c.term) === ${CURRENT.term} && String(c.expenseId) === '${expenseId}';
    })[0];
    print(JSON.stringify({ a: at('${tenants.a.propertyId}'), b: at('${tenants.b.propertyId}'), owner: o ? o.amount : null }));
  `);
  return JSON.parse(out.trim().split('\n').pop() || '{}');
}

/** What each tenant's rent of the month holds for the expense. */
function rentsHold(): { a: number | null; b: number | null } {
  const out = mongo(`
    var at = function (tid) {
      var t = db.occupants.findOne({_id: ObjectId(tid)});
      var r = ((t && t.rents) || []).filter(function (r) { return Number(r.term) === ${CURRENT.term}; })[0];
      var sum = null;
      ((r && r.buildingCharges) || []).forEach(function (c) {
        if (String(c.expenseId) === '${expenseId}') sum = (sum || 0) + c.amount;
      });
      return sum;
    };
    print(JSON.stringify({ a: at('${tenants.a.tenantId}'), b: at('${tenants.b.tenantId}') }));
  `);
  return JSON.parse(out.trim().split('\n').pop() || '{}');
}

/** The requests to record a bill, counted from now. */
function confirmsSent(page: Page) {
  const seen: Array<Record<string, unknown>> = [];
  page.on('request', (q) => {
    if (q.method() === 'POST' && q.url().includes('/api/v2/bills/confirm')) {
      seen.push(...((JSON.parse(q.postData() || '{}').bills || []) as never[]));
    }
  });
  return seen;
}

/** «Εισαγωγή λογαριασμών» → the photo → «Συνέχεια»: its card. */
async function billCard(page: Page, file = photo): Promise<Locator> {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=importBill]').click();
  const dialog = page.locator('[role=dialog]');
  await dialog.locator('input[type=file]').setInputFiles([file]);
  const parsed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/parse') &&
      r.request().method() === 'POST',
    { timeout: 240_000 }
  );
  await page.locator('[data-cy=parseBills]').click();
  const answer = await parsed;
  expect(answer.status(), 'the photo is read').toBe(200);
  const card = dialog.locator('[data-cy=billImportCard]');
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  return card;
}

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: server and browser disagree.'
  );
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, {
    tenants: [NAME.tenantA, NAME.tenantB],
    buildings: [NAME.building],
    properties: NAME.flats
  });
  const tenant = (tenantName: string, propertyName: string, afm: string) =>
    createLedgerTenant(api, seed, {
      tenantName,
      propertyName,
      afmFirst8: afm,
      rent: 300,
      monthsBack: 1
    });
  tenants = {
    a: await tenant(NAME.tenantA, NAME.flats[0], '99900037'),
    b: await tenant(NAME.tenantB, NAME.flats[1], '99900038')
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
  const vacantId = (await vacant.json())._id;
  const b = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: auth(),
    data: {
      name: NAME.building,
      atakPrefix: '999128',
      address: { street1: 'ΟΔΟΣ ΓΑΜΑ 27', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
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
          atakNumber: `99912800${i + 1}`,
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
  const e = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/expenses`,
    {
      headers: auth(),
      data: {
        name: NAME.expense,
        type: 'electricity_common',
        amount: 0,
        isVariable: true,
        allocationMethod: 'general_thousandths',
        isRecurring: true,
        startTerm: monthRef(-1).term,
        billingId: SUPPLY,
        chargeOwnerWhenVacant: true
      }
    }
  );
  expect([200, 201], await e.text()).toContain(e.status());
  expenseId = (
    (await e.json()).expenses as Array<{ _id: string; name: string }>
  ).find((x) => x.name === NAME.expense)!._id;
  await api.dispose();

  // the invented ΔΕΗ photo: its total 110,00 printed once (beside «Συνολικό ποσό πληρωμής»: the amount
  // is typed on its card), its amount code «000000100,00 3» (the code drawn of it carries 100,00)
  execFileSync(
    process.execPath,
    [
      path.resolve(__dirname, '../tools/make-bill-fixtures.mjs'),
      WORK,
      '--custom',
      JSON.stringify([
        {
          name: 'tb-128-deh',
          kind: 'deh',
          params: {
            supply: `9 ${SUPPLY.slice(1)}-016`,
            rf: rf(`${SUPPLY.slice(1)}128128`),
            total: '110,00',
            totalInTable: false,
            amountCode: '000000100,00 3',
            periodFrom: monthRef(-1).day(4),
            periodTo: CURRENT.day(Math.min(TODAY, 3)),
            issue: CURRENT.day(Math.min(TODAY, 4)),
            due: NEXT.day(20),
            kwh: '300',
            nextRead: NEXT.day(25)
          }
        }
      ])
    ],
    { cwd: path.resolve(__dirname, '..'), stdio: 'pipe', timeout: 120_000 }
  );
  photo = path.join(WORK, FILE);
});

test.afterAll(async () => {
  if (seed) {
    const api = await request.newContext();
    await removeLedgerFixtures(api, seed, {
      tenants: [NAME.tenantA, NAME.tenantB],
      buildings: [NAME.building],
      properties: NAME.flats
    });
    await api.dispose();
  }
  fs.rmSync(WORK, { recursive: true, force: true });
});

test('the code line, then a bill typed and not charged is charged from the card of its copy, once', async ({
  page
}) => {
  await signIn(page);
  const sent = confirmsSent(page);
  const card = await billCard(page);
  const amount = card.locator('input[aria-label="Ποσό"]');
  const line = card.locator('[data-cy=codeAmount]');
  const record = page.locator('[data-cy=confirmBills]');

  // 1. the card to type, its code drawn: nothing said before an amount is typed
  await expect(card.locator('[data-cy=amountNotRead]')).toHaveText(
    'Δεν διαβάστηκε: το ποσό.'
  );
  await expect(card.locator('img[alt]')).toHaveCount(1);
  await expect(line).toHaveCount(0);
  await amount.fill('105,00');
  await expect(line).toHaveText('Ο κωδικός πληρωμής αφορά 100,00 €.');
  await picture(page, 'code-105');
  await amount.fill('100,00');
  await expect(line).toHaveCount(0);
  await amount.fill('105,00');
  await expect(line).toHaveCount(1);

  // recorded with the switch off: stored, marked typed, nothing charged
  const confirmed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/confirm') &&
      r.request().method() === 'POST',
    { timeout: 120_000 }
  );
  await record.click();
  expect((await confirmed).status(), 'the bill is recorded').toBe(200);
  await expect(page.locator('[role=dialog]')).toHaveCount(0);
  expect(billsStored()).toEqual([{ total: 105, typed: true, charged: 0 }]);
  expect(rowsOf()).toEqual({ a: null, b: null, owner: null });

  // 1b. (R2 of the review) the copy's card opened, the switch on, the stored bill deleted meanwhile:
  // pressed, nothing is recorded or charged, no bill is created; the card is drawn again as it now is
  // (a card to type), with the owner's one sentence. Recorded again with the switch off for what follows.
  const stale = await billCard(page);
  await expect(stale.locator('[data-cy=storedFigures]')).toContainText(
    '105,00 €'
  );
  await stale
    .locator('label')
    .filter({ hasText: 'Χρέωση ενοικιαστών' })
    .locator('button[role=switch]')
    .click();
  const storedId = mongo(
    `print(db.bills.findOne({ realmId: '${seed.realmId}', expenseId: '${expenseId}' })._id.str)`
  )
    .trim()
    .split('\n')
    .pop();
  const api = await request.newContext();
  const gone = await api.delete(`${GATEWAY}/api/v2/bills/${storedId}`, {
    headers: auth()
  });
  expect(gone.status(), 'the stored bill is deleted').toBe(200);
  await api.dispose();
  expect(billsStored()).toEqual([]);
  const refused = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/confirm') &&
      r.request().method() === 'POST',
    { timeout: 120_000 }
  );
  const askedAgain = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/parse') &&
      r.request().method() === 'POST',
    { timeout: 240_000 }
  );
  await record.click();
  const [row] = await (await refused).json();
  expect([row.saveFailed, row.status, row.outdated]).toEqual([true, 409, true]);
  await askedAgain;
  await expect(stale.locator('[data-cy=storedFigures]')).toHaveCount(0);
  await expect(stale.locator('input[aria-label="Ποσό"]')).toHaveCount(1);
  await expect(
    page
      .locator('[data-sonner-toast]')
      .filter({ hasText: /Αποθηκεύτηκαν|Αποτυχία|εισήχθησαν/ })
  ).toHaveCount(0);
  await expect(
    page.locator('[data-sonner-toast]').filter({
      hasText:
        'Ο λογαριασμός άλλαξε στο μεταξύ. Ελέγξτε την κάρτα και δοκιμάστε πάλι.'
    })
  ).toHaveCount(1);
  await picture(page, 'stale-card-asked-again');
  expect(billsStored()).toEqual([]);
  expect(rowsOf()).toEqual({ a: null, b: null, owner: null });
  await stale.locator('input[aria-label="Ποσό"]').fill('105,00');
  const again = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/confirm') &&
      r.request().method() === 'POST',
    { timeout: 120_000 }
  );
  await record.click();
  expect((await again).status()).toBe(200);
  await expect(page.locator('[role=dialog]')).toHaveCount(0);
  expect(billsStored()).toEqual([{ total: 105, typed: true, charged: 0 }]);

  // 2. the same photo again: the stored bill's figures, no box, the switch; recorded only with it on
  const copy = await billCard(page);
  await expect(copy.locator('[data-cy=billCopy]')).toHaveCount(1);
  await expect(copy.locator('[data-cy=billCopyUncharged]')).toHaveCount(1);
  await expect(copy.locator('[data-cy=storedFigures]')).toContainText(
    '105,00 €'
  );
  await expect(copy.locator('input')).toHaveCount(0);
  await expect(copy.locator('[data-cy=codeAmount]')).toHaveText(
    'Ο κωδικός πληρωμής αφορά 100,00 €.'
  );
  await expect(record).toHaveCount(0);
  await picture(page, 'copy-before-switch');
  await copy
    .locator('label')
    .filter({ hasText: 'Χρέωση ενοικιαστών' })
    .locator('button[role=switch]')
    .click();
  await expect(record).toBeEnabled();
  await picture(page, 'copy-switch-on');
  const charged = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/confirm') &&
      r.request().method() === 'POST',
    { timeout: 120_000 }
  );
  await record.click();
  expect((await charged).status(), 'the stored bill is charged').toBe(200);
  await expect(page.locator('[data-cy=billImportResult]')).toBeVisible({
    timeout: 30_000
  });
  await picture(page, 'copy-charged');
  expect(sent.length).toBe(4);
  expect(billsStored()).toEqual([{ total: 105, typed: true, charged: 105 }]);
  expect(rowsOf()).toEqual({ a: 42, b: 36.75, owner: 26.25 });
  expect(rentsHold()).toEqual({ a: 42, b: 36.75 });
  await page.keyboard.press('Escape');

  // 3. a third time: a plain copy
  const third = await billCard(page);
  await expect(third.locator('[data-cy=billCopy]')).toHaveCount(1);
  await expect(third.locator('[data-cy=storedFigures]')).toHaveCount(0);
  await expect(third.locator('button[role=switch]')).toHaveCount(0);
  await expect(third.locator('input')).toHaveCount(0);
  await expect(record).toHaveCount(0);
  await picture(page, 'third-plain-copy');
  expect(sent.length).toBe(4);
  expect(billsStored()).toEqual([{ total: 105, typed: true, charged: 105 }]);
  expect(rowsOf()).toEqual({ a: 42, b: 36.75, owner: 26.25 });
});
