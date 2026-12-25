/**
 * A RECEIPT ALREADY RECORDED ON A BILL IS NAMED BEFORE IT IS RECORDED AGAIN (order RECEIPT2).
 *
 * In «Αποδείξεις Πληρωμής» the same receipt file was recorded on a 60 € bill and then again
 * on an 84,50 € bill with no word; both showed «Εξοφλημένο»: the duplicate test looked only at
 * the chosen bill's receipts. The owner decided: warn, name the other bill, then allow (one
 * payment can truly cover two bills). Read again, the receipt's card says, in the place of
 * «Δεν βρέθηκε βέβαιη αντιστοίχιση…», which bill holds it, nothing is pre-selected, and once
 * a bill is picked it is recorded as before; picked onto the bill that holds it, it is
 * skipped as before.
 *
 * Invented receipts (tools/make-receipt-fixtures.mjs) against invented bills in two buildings
 * of the TEST organisation. Fixtures E2E-RX2-…, removed before and after. Red on a build
 * without the order: the second read pre-selects the 84,50 € bill and says nothing.
 */
import { expect, request, test } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  monthRef,
  removeLedgerFixtures,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const BUILDING = 'E2E-RX2-ΟΔΟΣ ΓΑΜΑ 11';
const OTHER_BUILDING = 'E2E-RX2-ΟΔΟΣ ΒΗΤΑ 5';
const COMMON = 'E2E-RX2-Ρεύμα κοινόχρηστων';
const STORE = 'E2E-RX2-Ρεύμα αποθήκης';
const WATER = 'E2E-RX2-Νερό';
const WORK = path.resolve(__dirname, '../_receipt_on_another_bill');

// Invented, checksum-valid codes (ISO 11649 / 13616).
const mod97 = (s: string) =>
  [...s].reduce((r, d) => (r * 10 + Number(d)) % 97, 0);
const letters = (s: string) =>
  [...s]
    .map((c) => (/[A-Z]/.test(c) ? String(c.charCodeAt(0) - 55) : c))
    .join('');
const rfOf = (ref: string) =>
  `RF${String(98 - mod97(letters(`${ref}RF00`))).padStart(2, '0')}${ref}`;
const ibanOf = (bban: string) =>
  `GR${String(98 - mod97(letters(`${bban}GR00`))).padStart(2, '0')}${bban}`;
const RF_COMMON = rfOf('99900000000000001141');
const RF_WATER = rfOf('99900000000000001142');
const IBAN = ibanOf('01109999990000000001141');

const ISSUED = monthRef(-1);
const THIS = monthRef(0);
const PAID_ON = THIS.day(1); // «01/12/2026»
const MONTHS = [
  'Ιανουάριος',
  'Φεβρουάριος',
  'Μάρτιος',
  'Απρίλιος',
  'Μάιος',
  'Ιούνιος',
  'Ιούλιος',
  'Αύγουστος',
  'Σεπτέμβριος',
  'Οκτώβριος',
  'Νοέμβριος',
  'Δεκέμβριος'
];
const ISSUED_MONTH = `${MONTHS[ISSUED.month - 1]} ${ISSUED.year}`;
/** The approved line (art_af91235047), word for word. */
const lineFor = (bill: string, amount: string) =>
  `Η απόδειξη έχει ήδη καταγραφεί στον λογαριασμό ${bill}, ${ISSUED_MONTH} (${amount} € στις ${PAID_ON}). Επιλέξτε λογαριασμό μόνο αν η ίδια πληρωμή καλύπτει κι άλλον.`;

let seed: LeaseSeed;
let building: BillBuilding;
let other: BillBuilding;
const billIds: Record<string, string> = {};

test.describe.configure({ mode: 'serial', timeout: 6 * 60_000 });

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});

async function saveBill(
  api: import('@playwright/test').APIRequestContext,
  key: string,
  o: Record<string, unknown>
) {
  const first = ISSUED.day(1).split('/').reverse().join('-');
  const r = await api.post(`${GATEWAY}/api/v2/bills/confirm`, {
    headers: auth(),
    data: {
      bills: [
        {
          periodStart: first,
          periodEnd: first,
          issueDate: first,
          chargeThisMonth: false,
          provider: 'deh',
          term: ISSUED.term,
          ...o
        }
      ]
    }
  });
  expect(r.status(), `save bill ${key}: ${await r.text()}`).toBe(200);
  const body = await r.json();
  const saved = (body.saved || body)[0];
  billIds[key] = saved._id || saved.billId;
  expect(billIds[key], `bill ${key} saved`).toBeTruthy();
}

async function receiptsOf(): Promise<
  Record<string, Array<{ amount: number; date: string }>>
> {
  const api = await request.newContext();
  const r = await api.get(`${GATEWAY}/api/v2/bills`, { headers: auth() });
  expect(r.status()).toBe(200);
  const list = await r.json();
  await api.dispose();
  const bills = Array.isArray(list) ? list : list.items || list.bills || [];
  return Object.fromEntries(
    Object.entries(billIds).map(([k, id]) => [
      k,
      (bills.find((b: { _id: string }) => b._id === id)?.receipts || []).map(
        (x: { amount: number; date: string }) => ({
          amount: x.amount,
          date: String(x.date).slice(0, 10)
        })
      )
    ])
  );
}

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
  fs.mkdirSync(WORK, { recursive: true });
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, {
    buildings: [BUILDING, OTHER_BUILDING]
  });
  building = await createBillBuilding(api, seed, {
    name: BUILDING,
    atakPrefix: '999114',
    propertyIds: [],
    expenseName: COMMON,
    billingId: '999001141',
    startTerm: monthRef(-4).term
  });
  const store = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/expenses`,
    {
      headers: auth(),
      data: {
        name: STORE,
        type: 'electricity_common',
        amount: 0,
        isVariable: true,
        allocationMethod: 'equal',
        isRecurring: true,
        startTerm: monthRef(-4).term,
        billingId: '999001142'
      }
    }
  );
  expect(store.status()).toBe(200);
  const storeId = (await store.json()).expenses.find(
    (e: { name: string }) => e.name === STORE
  )._id;
  other = await createBillBuilding(api, seed, {
    name: OTHER_BUILDING,
    atakPrefix: '999115',
    propertyIds: [],
    expenseName: WATER,
    billingId: '999001143',
    startTerm: monthRef(-4).term
  });
  await saveBill(api, 'common60', {
    buildingId: building.buildingId,
    expenseId: building.expenseId,
    billingId: '999001141',
    rfCode: RF_COMMON,
    totalAmount: 60,
    ocrText: `ΔΕΗ ΛΟΓΑΡΙΑΣΜΟΣ ${RF_COMMON}`
  });
  await saveBill(api, 'store84', {
    buildingId: building.buildingId,
    expenseId: storeId,
    billingId: '999001142',
    totalAmount: 84.5,
    ocrText: 'ΔΕΗ ΛΟΓΑΡΙΑΣΜΟΣ ΑΠΟΘΗΚΗΣ'
  });
  await saveBill(api, 'water100', {
    buildingId: other.buildingId,
    expenseId: other.expenseId,
    billingId: '999001143',
    rfCode: RF_WATER,
    totalAmount: 100,
    ocrText: `ΔΕΗ ΛΟΓΑΡΙΑΣΜΟΣ ${RF_WATER}`
  });
  await api.dispose();

  const common = { iban: IBAN, payee: 'ΔΕΗ', date: PAID_ON };
  execFileSync(
    process.execPath,
    [
      path.resolve(__dirname, '../tools/make-receipt-fixtures.mjs'),
      WORK,
      JSON.stringify([
        {
          name: 'r-over',
          layout: 'alpha',
          params: {
            ...common,
            amount: '84,50',
            time: '10:15',
            rf: RF_COMMON,
            ref: '999000000000001141'
          }
        },
        // another receipt: the same amount, the same day, the same code
        {
          name: 'r-twin',
          layout: 'alpha',
          params: {
            ...common,
            amount: '84,50',
            time: '10:16',
            rf: RF_COMMON,
            ref: '999000000000001142'
          }
        },
        {
          name: 'r-part',
          layout: 'piraeus',
          params: {
            ...common,
            amount: '30,00',
            rf: RF_WATER,
            ref: '999000000000001143'
          }
        }
      ])
    ],
    { stdio: 'pipe', timeout: 120_000 }
  );
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, {
    buildings: [BUILDING, OTHER_BUILDING]
  });
  await api.dispose();
  fs.rmSync(WORK, { recursive: true, force: true });
});

async function openWindow(
  page: import('@playwright/test').Page,
  files: string[]
) {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${building.buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=paymentReceipt]').click();
  const dialog = page.locator('[role=dialog]');
  await dialog
    .locator('input[type=file]')
    .setInputFiles(files.map((f) => path.join(WORK, `${f}.pdf`)));
  await dialog.locator('[data-cy=parseReceipts]').click();
  await expect(dialog.locator('[data-cy=receiptCard]')).toHaveCount(
    files.length,
    { timeout: 120_000 }
  );
  return dialog;
}
const card = (dialog: import('@playwright/test').Locator, name: string) =>
  dialog.locator('[data-cy=receiptCard]').filter({ hasText: `${name}.pdf` });
const selectedOf = (c: import('@playwright/test').Locator) =>
  c.locator('[data-cy=receiptCandidate][data-selected=true]');
const toasts = (page: import('@playwright/test').Page) =>
  page.locator('[data-sonner-toast]');

test('read again, the receipt names the bill that holds it; picked onto another, it is recorded', async ({
  page
}) => {
  await signIn(page);
  const isoPaid = PAID_ON.split('/').reverse().join('-');

  // First read: its code proposes the 60 € bill; recorded there (overpaid, as in rx4).
  let dialog = await openWindow(page, ['r-over']);
  await expect(selectedOf(card(dialog, 'r-over'))).toContainText('60,00');
  await expect(
    card(dialog, 'r-over').locator('[data-cy=receiptAlreadyOn]')
  ).toHaveCount(0);
  await page.locator('[data-cy=confirmPayment]').click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });
  expect((await receiptsOf()).common60).toEqual([
    { amount: 84.5, date: isoPaid }
  ]);

  // Read again, with another receipt of the same amount, day and code beside it.
  dialog = await openWindow(page, ['r-over', 'r-twin']);
  const over = card(dialog, 'r-over');
  await expect(over.locator('[data-cy=receiptAlreadyOn]')).toHaveText(
    lineFor(`${BUILDING} · ${COMMON}`, '84,50')
  );
  await expect(over.locator('[data-cy=receiptNoProposal]')).toHaveCount(0);
  await expect(selectedOf(over)).toHaveCount(0);
  // the other receipt is not named: today's card
  const twin = card(dialog, 'r-twin');
  await expect(twin.locator('[data-cy=receiptAlreadyOn]')).toHaveCount(0);
  // (its code and amount propose the 84,50 € bill, as they did before the order)
  await expect(selectedOf(twin)).toContainText(STORE);
  await page.screenshot({ path: path.join(WORK, 'line.png') });
  await page
    .locator('[role=dialog] button', { hasText: 'Ακύρωση' })
    .first()
    .click();
  await expect(dialog).toBeHidden();

  // The receipt alone: the line, nothing to record until he picks.
  dialog = await openWindow(page, ['r-over']);
  const again = card(dialog, 'r-over');
  await expect(again.locator('[data-cy=receiptAlreadyOn]')).toHaveText(
    lineFor(`${BUILDING} · ${COMMON}`, '84,50')
  );
  await expect(page.locator('[data-cy=confirmPayment]')).toHaveCount(0);

  // He picks the 84,50 € bill: the line stays; it is recorded as before.
  await again
    .locator('[data-cy=receiptCandidate]')
    .filter({ hasText: STORE })
    .click();
  await expect(again.locator('[data-cy=receiptAlreadyOn]')).toBeVisible();
  await expect(page.locator('[data-cy=confirmPayment]')).toHaveText(/\(1\)$/);
  await page.locator('[data-cy=confirmPayment]').click();
  await expect(
    toasts(page).filter({ hasText: 'Καταχωρήθηκε 1 πληρωμή' })
  ).toHaveCount(1);
  const held = await receiptsOf();
  expect({ common60: held.common60, store84: held.store84 }).toEqual({
    common60: [{ amount: 84.5, date: isoPaid }],
    store84: [{ amount: 84.5, date: isoPaid }]
  });
});

test('the holder is part-paid and listed: named, not pre-selected; picked, the receipt is skipped as before', async ({
  page
}) => {
  await signIn(page);
  const isoPaid = PAID_ON.split('/').reverse().join('-');

  let dialog = await openWindow(page, ['r-part']);
  await expect(selectedOf(card(dialog, 'r-part'))).toContainText('100,00');
  await page.locator('[data-cy=confirmPayment]').click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });

  dialog = await openWindow(page, ['r-part']);
  const part = card(dialog, 'r-part');
  await expect(part.locator('[data-cy=receiptAlreadyOn]')).toHaveText(
    lineFor(`${OTHER_BUILDING} · ${WATER}`, '30,00')
  );
  await expect(selectedOf(part)).toHaveCount(0);
  await part
    .locator('[data-cy=receiptCandidate]')
    .filter({ hasText: WATER })
    .click();
  await page.locator('[data-cy=confirmPayment]').click();
  await expect(
    toasts(page).filter({
      hasText: '1 πληρωμή είχε ήδη καταγραφεί — παραλείφθηκε'
    })
  ).toHaveCount(1);
  expect((await receiptsOf()).water100).toEqual([
    { amount: 30, date: isoPaid }
  ]);
});
