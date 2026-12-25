/**
 * A TYPED MINUS IS NEVER CHARGED AS A PLUS, AND «1.234» IS ONE THOUSAND TWO HUNDRED AND
 * THIRTY-FOUR (order MONEYIN, 25/12/2026). Every typed amount of the bill card and of the
 * receipts window is read by one helper, which dropped a minus («-50» recorded a 50,00 €
 * bill and charged the tenants; a receipt of «-84,50» was recorded as paid) and read one
 * dot as a decimal point («1.234» stored as 1,234 € although the app prints one thousand
 * as «1.234,00 €»).
 *
 * Set-up: one building, flats of 400 / 350 / 250‰, the third vacant (its owner pays), an
 * invented 120,00 € ΔΕΗ bill issued this month and an invented bank receipt of its code.
 *   bill card «Ποσό» «-50»       → the card's refusal, no request to record, no bill
 *   bill card «Ποσό» «1.234»     → a bill of 1.234,00 €: 493,60 / 431,90 / owner 308,50
 *   receipt «Ποσό» «-84,50»      → the refusal, nothing recorded
 *   receipt «Ποσό» «1.234»       → 1.234,00 € recorded
 * Fixtures TB-109-…, synthetic (9990000xx tax numbers, ΟΔΟΣ ΑΛΦΑ / ΒΗΤΑ), the documents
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
  renderDehBill,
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
  building: 'TB-109-ΟΔΟΣ ΓΑΜΑ 9',
  expense: 'TB-109-Ρεύμα',
  tenantA: 'TB-109-Ενοικιαστής-Α',
  tenantB: 'TB-109-Ενοικιαστής-Β',
  flats: ['TB-109-Δ1', 'TB-109-Δ2', 'TB-109-Δ3']
};
const SUPPLY = '9 99910901-016';

// An invented, checksum-valid payment code (ISO 11649), of this spec's bill only.
const mod97 = (s: string) =>
  [...s].reduce((r, d) => (r * 10 + Number(d)) % 97, 0);
const letters = (s: string) =>
  [...s]
    .map((c) => (/[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c))
    .join('');
const rfOf = (ref: string) =>
  `RF${String(98 - mod97(letters(`${ref}RF00`))).padStart(2, '0')}${ref}`;
const RF = rfOf('99900000000000001091');

const BILL_REFUSED = 'Καταχωρίστε έγκυρο ποσό για tb-109-bill.pdf';
const RECEIPT_REFUSED =
  'Κάθε πληρωμή πρέπει να έχει ποσό μεγαλύτερο του μηδενός. Συμπληρώστε το ποσό της απόδειξης.';

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-109-'));
const euro = (n: number) =>
  `${n.toLocaleString('el-GR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const asRead = (text: string) =>
  text
    .split('\n')
    .map((l) => l.replace(/[\s\u00a0]+/g, ' ').trim())
    .filter(Boolean);
const onRent = `✓ στο ενοίκιο ${
  [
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
  ][CURRENT.month - 1]
} ${CURRENT.year}`;

test.describe.configure({ mode: 'serial', timeout: 6 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

const picture = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) });

let seed: LeaseSeed;
let tenants: { a: LedgerTenant; b: LedgerTenant };
let buildingId = '';
let expenseId = '';
let billPdf = '';
let receiptPdf = '';

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});

/** The bills stored for the expense, with their receipts, as the database holds them. */
function billsStored(): Array<{
  total: number;
  charged: number | null;
  receipts: number[];
}> {
  const out = mongo(`
    print(JSON.stringify(db.bills.find({ realmId: '${seed.realmId}', expenseId: '${expenseId}' })
      .sort({ createdDate: 1 }).toArray().map(function (b) {
        return { total: b.totalAmount, charged: b.chargedAmount === undefined ? null : b.chargedAmount,
                 receipts: (b.receipts || []).map(function (r) { return r.amount; }) };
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

/** Requests to an api path made by the page, counted from now. */
function countRequests(page: Page, part: string) {
  const seen: string[] = [];
  page.on('request', (q) => {
    if (q.method() === 'POST' && q.url().includes(part)) seen.push(q.url());
  });
  return seen;
}

async function openBuilding(page: Page) {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
}

/** «Εισαγωγή Λογαριασμού» → the bill → «Συνέχεια» → «Χρέωση ενοικιαστών» on → «Ποσό» typed. */
async function billCardWith(page: Page, typed: string): Promise<Locator> {
  await openBuilding(page);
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
  const sw = card
    .locator('label')
    .filter({ hasText: 'Χρέωση ενοικιαστών' })
    .locator('button[role=switch]');
  await sw.click();
  await expect(sw).toHaveAttribute('aria-checked', 'true');
  await card.locator('input[aria-label="Ποσό"]').fill(typed);
  return card;
}

/** «Αποδείξεις Πληρωμής» → the receipt → «Συνέχεια» → its bill proposed → «Ποσό» typed. */
async function receiptCardWith(page: Page, typed: string): Promise<Locator> {
  await openBuilding(page);
  await page.locator('[data-cy=paymentReceipt]').click();
  const dialog = page.locator('[role=dialog]');
  await dialog.locator('input[type=file]').setInputFiles([receiptPdf]);
  await dialog.locator('[data-cy=parseReceipts]').click();
  const card = dialog.locator('[data-cy=receiptCard]');
  await expect(card).toHaveCount(1, { timeout: 120_000 });
  await expect(
    card.locator('[data-cy=receiptCandidate][data-selected=true]'),
    'the bill of its code is proposed'
  ).toHaveCount(1);
  await card.locator('[data-cy=receiptAmount]').fill(typed);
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
    a: await tenant(NAME.tenantA, NAME.flats[0], '99900012'),
    b: await tenant(NAME.tenantB, NAME.flats[1], '99900013')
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
      atakPrefix: '999109',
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
          atakNumber: `99910900${i + 1}`,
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
        billingId: SUPPLY.replace(/\D/g, '').slice(0, 9),
        chargeOwnerWhenVacant: true
      }
    }
  );
  expect([200, 201], await e.text()).toContain(e.status());
  expenseId = (
    (await e.json()).expenses as Array<{ _id: string; name: string }>
  ).find((x) => x.name === NAME.expense)!._id;
  await api.dispose();

  billPdf = renderDehBill(WORK, 'tb-109-bill', {
    supply: SUPPLY,
    rf: RF,
    total: '120,00',
    periodFrom: monthRef(-2).day(5),
    periodTo: monthRef(-1).day(4),
    issue: CURRENT.day(Math.min(TODAY, 5)),
    due: NEXT.day(16)
  });
  execFileSync(
    process.execPath,
    [
      path.resolve(__dirname, '../tools/make-receipt-fixtures.mjs'),
      WORK,
      JSON.stringify([
        {
          name: 'tb-109-receipt',
          layout: 'alpha',
          params: {
            payee: 'ΔΕΗ',
            amount: '50,00',
            date: CURRENT.day(TODAY),
            time: '10:00',
            rf: RF,
            iban: '',
            ref: '9990010901'
          }
        }
      ])
    ],
    { stdio: 'pipe', timeout: 120_000 }
  );
  receiptPdf = path.join(WORK, 'tb-109-receipt.pdf');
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

test('bill card «Ποσό» «-50»: refused, nothing sent, no bill', async ({
  page
}) => {
  await signIn(page);
  const sent = countRequests(page, '/api/v2/bills/confirm');
  await billCardWith(page, '-50');
  await page.locator('[data-cy=confirmBills]').click();
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: BILL_REFUSED })
  ).toHaveCount(1);
  await picture(page, 'bill-minus-refused');
  await expect(page.locator('[data-cy=billImportCard]')).toHaveCount(1);
  expect(sent, 'no request to record').toEqual([]);
  expect(billsStored(), 'no bill').toEqual([]);
  expect(rowsOf(), 'nobody charged').toEqual({ a: null, b: null, owner: null });
});

test('bill card «Ποσό» «1.234»: a bill of 1.234,00 € → 493,60 / 431,90 / owner 308,50', async ({
  page
}) => {
  await signIn(page);
  await billCardWith(page, '1.234');
  const confirmed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/confirm') &&
      r.request().method() === 'POST',
    { timeout: 120_000 }
  );
  await page.locator('[data-cy=confirmBills]').click();
  expect((await confirmed).status(), 'the bill is confirmed').toBe(200);
  const result = page.locator('[data-cy=billImportResult]');
  await expect(result).toBeVisible({ timeout: 30_000 });
  await expect(result).toContainText(euro(1234));
  expect(
    (await result.locator('[data-cy=chargeOutcomeRow]').allInnerTexts()).map(
      asRead
    )
  ).toEqual([
    [`${NAME.flats[0]} · ${NAME.tenantA}`, euro(493.6), onRent],
    [`${NAME.flats[1]} · ${NAME.tenantB}`, euro(431.9), onRent]
  ]);
  await picture(page, 'bill-thousand-result');
  expect(billsStored()).toEqual([{ total: 1234, charged: 1234, receipts: [] }]);
  expect(rowsOf()).toEqual({ a: 493.6, b: 431.9, owner: 308.5 });
});

test('receipt «Ποσό» «-84,50»: refused, nothing recorded', async ({ page }) => {
  await signIn(page);
  await receiptCardWith(page, '-84,50');
  await page.locator('[data-cy=confirmPayment]').click();
  await expect(
    page.locator('[data-sonner-toast]').filter({ hasText: RECEIPT_REFUSED })
  ).toHaveCount(1, { timeout: 30_000 });
  await picture(page, 'receipt-minus-refused');
  expect(billsStored()).toEqual([{ total: 1234, charged: 1234, receipts: [] }]);
});

test('receipt «Ποσό» «1.234»: 1.234,00 € recorded', async ({ page }) => {
  await signIn(page);
  await receiptCardWith(page, '1.234');
  const recorded = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/confirm-payment') &&
      r.request().method() === 'POST',
    { timeout: 60_000 }
  );
  await page.locator('[data-cy=confirmPayment]').click();
  expect((await recorded).status()).toBe(200);
  await expect(page.locator('[role=dialog]')).toBeHidden({ timeout: 30_000 });
  await picture(page, 'receipt-thousand-recorded');
  expect(billsStored()).toEqual([
    { total: 1234, charged: 1234, receipts: [1234] }
  ]);
});
