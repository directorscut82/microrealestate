/**
 * A CORRECTED «ΠΟΣΟ» KEEPS THE PREVIOUS BALANCE APART (order BILLAMOUNT, the owner's
 * decision D2 of 25/12/2026). A ΕΥΔΑΠ bill of 275,87 € carries 200,00 € from an earlier
 * period; the import window's card charged the tenants only this period's 75,87 € and said
 * so — until «Ποσό» was corrected, even by one cent: then the note disappeared and the
 * tenants were charged the whole typed amount, the previous balance included. Now the
 * typed amount is the bill's total, the tenants pay it minus the previous balance, and the
 * note stays with that figure.
 *
 * Set-up: one building, flats of 400 / 350 / 250‰, the third vacant (its owner pays), an
 * invented ΕΥΔΑΠ bill issued this month (the generator's lines, 75,87 € this period,
 * 275,87 € to pay).
 *   «Ποσό» emptied, left        → the box shows 275,87 again
 *   «Ποσό» 200,00 / 150         → the card's refusal, no request to record, no bill
 *   «Ποσό» 275,87 typed back    → the request of the untouched card
 *   «Ποσό» 275,88               → the note with 75,88 €; stored total 275,88, chargeable
 *                                 75,88; 30,35 / 26,56 / the owner 18,97
 * Fixtures TB-111-…, synthetic (9990000xx tax numbers, ΟΔΟΣ ΑΛΦΑ / ΒΗΤΑ), the document
 * generated into a temporary folder; all of it removed before and after the run.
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
  building: 'TB-111-ΟΔΟΣ ΓΑΜΑ 11',
  expense: 'TB-111-Νερό',
  tenantA: 'TB-111-Ενοικιαστής-Α',
  tenantB: 'TB-111-Ενοικιαστής-Β',
  flats: ['TB-111-Δ1', 'TB-111-Δ2', 'TB-111-Δ3']
};
const METER = 'A99E11101';
const FILE = 'tb-111-eydap.pdf';
const REFUSED = `Καταχωρίστε έγκυρο ποσό για ${FILE}`;
const NOTE = (current: string) =>
  `Ο λογαριασμός περιλαμβάνει 200,00 € από προηγούμενη περίοδο. Οι ενοικιαστές χρεώνονται μόνο τα ${current} της τρέχουσας.`;

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-111-'));

test.describe.configure({ mode: 'serial', timeout: 6 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

const picture = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) });

let seed: LeaseSeed;
let tenants: { a: LedgerTenant; b: LedgerTenant };
let buildingId = '';
let expenseId = '';
let billPdf = '';

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});

/** The bills stored for the expense, as the database holds them. */
function billsStored(): Array<{ total: number; chargeable: number | null }> {
  const out = mongo(`
    print(JSON.stringify(db.bills.find({ realmId: '${seed.realmId}', expenseId: '${expenseId}' })
      .sort({ createdDate: 1 }).toArray().map(function (b) {
        return { total: b.totalAmount,
                 chargeable: b.chargeableAmount === undefined ? null : b.chargeableAmount };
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

/** The rent of the month: this expense's line on each tenant's rent. */
function rentLinesOf(): { a: number | null; b: number | null } {
  const out = mongo(`
    var at = function (tid) {
      var t = db.occupants.findOne({_id: ObjectId(tid)});
      var r = ((t && t.rents) || []).filter(function (r) { return Number(r.term) === ${CURRENT.term}; })[0];
      var c = ((r && r.buildingCharges) || []).filter(function (c) {
        return String(c.description || '').indexOf('${NAME.expense}') >= 0;
      });
      return c.length ? c.reduce(function (s, x) { return s + x.amount; }, 0) : null;
    };
    print(JSON.stringify({ a: at('${tenants.a.tenantId}'), b: at('${tenants.b.tenantId}') }));
  `);
  return JSON.parse(out.trim().split('\n').pop() || '{}');
}

/** The bills the page asked to record, counted from now. */
function confirmsSent(page: Page) {
  const seen: Array<Record<string, unknown>> = [];
  page.on('request', (q) => {
    if (q.method() === 'POST' && q.url().includes('/api/v2/bills/confirm')) {
      seen.push(...((JSON.parse(q.postData() || '[]').bills || []) as never[]));
    }
  });
  return seen;
}

/** «Εισαγωγή Λογαριασμού» → the bill → «Συνέχεια» → «Χρέωση ενοικιαστών» on. */
async function billCard(page: Page): Promise<Locator> {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=importBill]').click();
  const dialog = page.locator('[role=dialog]');
  await dialog.locator('input[type=file]').setInputFiles([billPdf]);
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
  await expect(card, 'the untouched card says so').toContainText(
    NOTE('75,87 €')
  );
  const sw = card
    .locator('label')
    .filter({ hasText: 'Χρέωση ενοικιαστών' })
    .locator('button[role=switch]');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  return card;
}
const amountBox = (card: Locator) => card.locator('input[aria-label="Ποσό"]');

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
    a: await tenant(NAME.tenantA, NAME.flats[0], '99900014'),
    b: await tenant(NAME.tenantB, NAME.flats[1], '99900015')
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
      atakPrefix: '999111',
      address: { street1: 'ΟΔΟΣ ΒΗΤΑ 11', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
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
          atakNumber: `99911100${i + 1}`,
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
        type: 'water_common',
        amount: 0,
        isVariable: true,
        allocationMethod: 'general_thousandths',
        isRecurring: true,
        startTerm: monthRef(-1).term,
        billingId: METER,
        chargeOwnerWhenVacant: true
      }
    }
  );
  expect([200, 201], await e.text()).toContain(e.status());
  expenseId = (
    (await e.json()).expenses as Array<{ _id: string; name: string }>
  ).find((x) => x.name === NAME.expense)!._id;
  await api.dispose();

  // The generator's ΕΥΔΑΠ lines (75,87 this period) with 200,00 from an earlier period.
  const due = NEXT.day(5);
  const yyyymmdd = due.split('/').reverse().join('');
  execFileSync(
    process.execPath,
    [
      path.resolve(__dirname, '../tools/make-bill-fixtures.mjs'),
      WORK,
      '--custom',
      JSON.stringify([
        {
          name: 'tb-111-eydap',
          kind: 'eydap',
          params: {
            account: '99911101299 009',
            registry: '9991110-99',
            meter: METER,
            route: '17',
            tariff: 'B1',
            prevRead: '6100',
            currRead: '6152',
            usage: '52',
            days: '91',
            issue: CURRENT.day(Math.min(TODAY, 4)),
            due,
            periodFrom: monthRef(-3).day(1),
            periodTo: monthRef(-1).lastDay,
            docNumber: '2026 0009 9911 1011 05',
            subtotal: '75,87',
            payable: '275,87',
            paymentString: `2026000999111011000027587${yyyymmdd}09991110`
          }
        }
      ])
    ],
    { cwd: path.resolve(__dirname, '..'), stdio: 'pipe', timeout: 120_000 }
  );
  billPdf = path.join(WORK, FILE);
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

test('«Ποσό» emptied: on leaving, the box shows the amount read again', async ({
  page
}) => {
  await signIn(page);
  const card = await billCard(page);
  await amountBox(card).fill('');
  await amountBox(card).blur();
  await expect(amountBox(card)).toHaveValue('275,87');
  await expect(card).toContainText(NOTE('75,87 €'));
});

test('«Ποσό» 200,00 and 150, not above the previous balance: refused, nothing sent, no bill', async ({
  page
}) => {
  await signIn(page);
  const sent = confirmsSent(page);
  const card = await billCard(page);
  for (const typed of ['200,00', '150']) {
    await amountBox(card).fill(typed);
    await page.locator('[data-cy=confirmBills]').click();
    await expect(
      page.locator('[data-sonner-toast]').filter({ hasText: REFUSED }).first()
    ).toBeVisible();
    await expect(card).toHaveCount(1);
  }
  await picture(page, 'refused');
  expect(sent, 'no request to record').toEqual([]);
  expect(billsStored(), 'no bill').toEqual([]);
});

test('«Ποσό» typed back to 275,87: the request of the untouched card', async ({
  page
}) => {
  await signIn(page);
  // Nothing is recorded here: the requests are held back.
  await page.route('**/api/v2/bills/confirm', (r) => r.abort());
  const sent = confirmsSent(page);
  const untouched = await billCard(page);
  await page.locator('[data-cy=confirmBills]').click();
  await expect.poll(() => sent.length).toBe(1);
  await page.keyboard.press('Escape');
  const typedBack = await billCard(page);
  await amountBox(typedBack).fill('275,88');
  await amountBox(typedBack).fill('275,87');
  await expect(typedBack).toContainText(NOTE('75,87 €'));
  await page.locator('[data-cy=confirmBills]').click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[0]).toMatchObject({
    totalAmount: 275.87,
    chargeableAmount: 75.87
  });
  expect(sent[1]).toEqual(sent[0]);
  expect(billsStored(), 'no bill').toEqual([]);
});

test('«Ποσό» 275,88: the note with 75,88 €; stored 275,88 / 75,88; 30,35 / 26,56 / owner 18,97', async ({
  page
}) => {
  await signIn(page);
  const card = await billCard(page);
  await amountBox(card).fill('275,88');
  await expect(card).toContainText(NOTE('75,88 €'));
  await picture(page, 'edited-note');
  const confirmed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/confirm') &&
      r.request().method() === 'POST',
    { timeout: 120_000 }
  );
  await page.locator('[data-cy=confirmBills]').click();
  expect((await confirmed).status(), 'the bill is confirmed').toBe(200);
  await expect(page.locator('[data-cy=billImportResult]')).toBeVisible({
    timeout: 30_000
  });
  await picture(page, 'edited-result');
  expect(billsStored()).toEqual([{ total: 275.88, chargeable: 75.88 }]);
  expect(rowsOf()).toEqual({ a: 30.35, b: 26.56, owner: 18.97 });
  expect(rentLinesOf()).toEqual({ a: 30.35, b: 26.56 });
});
