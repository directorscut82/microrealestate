/**
 * A BANK RECEIPT IS PUT ON ITS OWN BILL, OR ON NONE (order RCPT).
 *
 * The window «Αποδείξεις Πληρωμής» pre-selected the FIRST candidate of every receipt, a weak
 * one too: a receipt whose bill is not in the app was recorded on another bill with one click,
 * and a part payment of one of two bills that share a payment code picked one of them. A
 * date with a one-digit day or month was not read, the ΕΥΔΑΠ document number was not a key,
 * an RF was listed as an IBAN and the amount read «19.99».
 *
 * Invented receipts (tools/make-receipt-fixtures.mjs: three bank-shaped layouts with their
 * printed labels and every value invented) against invented bills in a building of the TEST
 * organisation: two ΔΕΗ bills of one supply (one RF), an ΕΥΔΑΠ bill with a 41-digit payment
 * string, all issued two months ago. Fixtures E2E-RCPT-…, removed before and after. Red on a
 * build without the order: the window pre-selects the first candidate and shows no line that
 * nothing is proposed.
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
const BUILDING = 'E2E-RCPT-Κτίριο';
const LONG_EXPENSE =
  'E2E-RCPT Ηλεκτρικό ρεύμα κοινόχρηστων χώρων, κλιμακοστασίου και ανελκυστήρα';
const WATER_EXPENSE = 'E2E-RCPT Νερό';
const WORK = path.resolve(__dirname, '../_receipt_finds_its_bill');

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
const RF_SUPPLY = rfOf('99900000000000000861');
const RF_FOREIGN = rfOf('99900000000000000869');
const RF_C = rfOf('99900000000000000863');
const IBAN = ibanOf('01109999990000000000861');
const DOC_KEY = '2026999000000861';
const PAYMENT_STRING = `${DOC_KEY}000004715` + '20991231' + '09990861';

const ISSUED = monthRef(-2);
const THIS = monthRef(0);
// The 1st of this month, written as a bank prints it with no leading zeros («1/12/2026»).
const [, MM, YYYY] = THIS.day(1).split('/');
const PAID_ON = `1/${Number(MM)}/${YYYY}`;
const PAID_ON_SHOWN = THIS.day(1); // «01/12/2026» in the window's date field

let seed: LeaseSeed;
let building: BillBuilding;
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
  const r = await api.post(`${GATEWAY}/api/v2/bills/confirm`, {
    headers: auth(),
    data: {
      bills: [
        {
          buildingId: building.buildingId,
          periodStart: ISSUED.day(1).split('/').reverse().join('-'),
          periodEnd: ISSUED.day(1).split('/').reverse().join('-'),
          issueDate: ISSUED.day(1).split('/').reverse().join('-'),
          chargeThisMonth: false,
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

async function receiptsOf(
  api: import('@playwright/test').APIRequestContext
): Promise<Record<string, Array<{ amount: number; date: string }>>> {
  const r = await api.get(`${GATEWAY}/api/v2/bills`, { headers: auth() });
  expect(r.status()).toBe(200);
  const list = await r.json();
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
  await removeLedgerFixtures(api, seed, { buildings: [BUILDING] });
  building = await createBillBuilding(api, seed, {
    name: BUILDING,
    atakPrefix: '999104',
    propertyIds: [],
    expenseName: LONG_EXPENSE,
    billingId: '999000861',
    startTerm: monthRef(-4).term
  });
  const water = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/expenses`,
    {
      headers: auth(),
      data: {
        name: WATER_EXPENSE,
        type: 'water_common',
        amount: 0,
        isVariable: true,
        allocationMethod: 'equal',
        isRecurring: true,
        startTerm: monthRef(-4).term
      }
    }
  );
  expect(water.status()).toBe(200);
  const waterId = (await water.json()).expenses.find(
    (e: { name: string }) => e.name === WATER_EXPENSE
  )._id;
  const deh = {
    expenseId: building.expenseId,
    provider: 'deh',
    billingId: '999000861',
    rfCode: RF_SUPPLY,
    ocrText: `ΔΕΗ ΛΟΓΑΡΙΑΣΜΟΣ ${RF_SUPPLY} ΟΔΟΣ ΓΑΜΑ`
  };
  await saveBill(api, 'dehA', {
    ...deh,
    totalAmount: 74.2,
    term: monthRef(-3).term
  });
  await saveBill(api, 'dehB', { ...deh, totalAmount: 58.9, term: ISSUED.term });
  await saveBill(api, 'eydap', {
    expenseId: waterId,
    provider: 'eydap',
    billingId: '999000862',
    totalAmount: 47.15,
    paymentCode: PAYMENT_STRING,
    term: ISSUED.term,
    ocrText: 'ΕΥΔΑΠ ΛΟΓΑΡΙΑΣΜΟΣ ΥΔΡΕΥΣΗΣ'
  });
  await saveBill(api, 'billC', {
    expenseId: waterId,
    provider: 'deh',
    billingId: '999000863',
    rfCode: RF_C,
    totalAmount: 36.8,
    term: monthRef(-3).term,
    ocrText: `ΔΕΗ ΛΟΓΑΡΙΑΣΜΟΣ ${RF_C}`
  });
  await api.dispose();

  const common = { iban: IBAN, ref: '999000000000000861' };
  execFileSync(
    process.execPath,
    [
      path.resolve(__dirname, '../tools/make-receipt-fixtures.mjs'),
      WORK,
      JSON.stringify([
        {
          name: 'r-foreign',
          layout: 'alpha',
          params: {
            ...common,
            payee: 'ΔΕΗ',
            amount: '19,99',
            date: PAID_ON,
            time: '10:15',
            rf: RF_FOREIGN
          }
        },
        {
          name: 'r-part',
          layout: 'piraeus',
          params: {
            ...common,
            payee: 'ΔΕΗ',
            amount: '30,00',
            date: PAID_ON,
            rf: RF_SUPPLY
          }
        },
        {
          name: 'r-exact',
          layout: 'credia',
          params: {
            ...common,
            payee: 'ΔΕΗ',
            amount: '58,90',
            date: PAID_ON,
            time: '20:10:05',
            rf: RF_SUPPLY
          }
        },
        {
          name: 'r-eydap',
          layout: 'credia',
          params: {
            ...common,
            payee: 'ΕΥΔΑΠ',
            amount: '47,15',
            date: PAID_ON,
            time: '20:12:40',
            docNumber: `${DOC_KEY}55`,
            due: '31/12/2099'
          }
        },
        {
          name: 'r-nodate',
          layout: 'other',
          params: {
            ...common,
            payee: 'ΔΟΚΙΜΗ',
            amount: '13,57',
            date: '01/01/2099'
          }
        },
        {
          name: 'r-own-nodate',
          layout: 'other',
          params: {
            ...common,
            payee: 'ΔΕΗ',
            amount: '74,20',
            date: '01/01/2099',
            rf: RF_SUPPLY
          }
        },
        {
          name: 'r-good',
          layout: 'piraeus',
          params: {
            ...common,
            payee: 'ΔΕΗ',
            amount: '36,80',
            date: PAID_ON,
            rf: RF_C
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
  await removeLedgerFixtures(api, seed, { buildings: [BUILDING] });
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
    {
      timeout: 120_000
    }
  );
  return dialog;
}
const card = (dialog: import('@playwright/test').Locator, name: string) =>
  dialog.locator('[data-cy=receiptCard]').filter({ hasText: `${name}.pdf` });
const selectedOf = (c: import('@playwright/test').Locator) =>
  c.locator('[data-cy=receiptCandidate][data-selected=true]');

test('each receipt is proposed its own bill, or none; only those are recorded', async ({
  page
}) => {
  await signIn(page);
  const dialog = await openWindow(page, [
    'r-foreign',
    'r-part',
    'r-exact',
    'r-eydap',
    'r-nodate'
  ]);

  // A code that belongs to no bill: listed, nothing selected, the line says so.
  const foreign = card(dialog, 'r-foreign');
  await expect(
    foreign.locator('[data-cy=receiptCandidate]').first()
  ).toBeVisible();
  await expect(selectedOf(foreign)).toHaveCount(0);
  await expect(foreign.locator('[data-cy=receiptNoProposal]')).toHaveText(
    'Δεν βρέθηκε βέβαιη αντιστοίχιση. Επιλέξτε λογαριασμό ή επισκευή.'
  );
  // The amount as the app writes money; the RF on its line only.
  await expect(foreign.locator('[data-cy=receiptAmount]')).toHaveValue('19,99');
  await expect(foreign.locator('[data-cy=receiptRf]')).toContainText(
    RF_FOREIGN
  );
  await expect(foreign.locator('[data-cy=receiptIban]')).toContainText(IBAN);
  await expect(foreign.locator('[data-cy=receiptIban]')).not.toContainText(
    'RF'
  );

  // Two bills of one supply and a part payment: nothing proposed. The one-digit date is read.
  const part = card(dialog, 'r-part');
  await expect(selectedOf(part)).toHaveCount(0);
  await expect(part.locator('[data-cy=receiptNoProposal]')).toBeVisible();
  await expect(part.locator('[data-cy=receiptDate] button')).toHaveText(
    PAID_ON_SHOWN
  );

  // The exact amount proposes its bill, and only it.
  const exact = card(dialog, 'r-exact');
  await expect(selectedOf(exact)).toHaveCount(1);
  await expect(selectedOf(exact)).toContainText('58,90');

  // The ΕΥΔΑΠ receipt finds its bill by the document number; the due date is not the payment's.
  const eydap = card(dialog, 'r-eydap');
  await expect(selectedOf(eydap)).toHaveCount(1);
  await expect(selectedOf(eydap)).toContainText(WATER_EXPENSE);
  await expect(
    selectedOf(eydap).locator('[data-cy=receiptChip]').first()
  ).toHaveText(DOC_KEY);
  await expect(eydap.locator('[data-cy=receiptDate] button')).toHaveText(
    PAID_ON_SHOWN
  );

  // No date read (its only date is in the future): the field is marked and says why.
  const nodate = card(dialog, 'r-nodate');
  await expect(nodate).toContainText('Συμπληρώστε την ημερομηνία πληρωμής.');
  await expect(nodate.locator('[data-cy=receiptDate] button')).toHaveClass(
    /border-destructive/
  );
  // A date is chosen in the calendar: the mark goes. (No bill picked: still not recorded.)
  await nodate.locator('[data-cy=receiptDate] button').click();
  await page
    .locator('button[name="day"]:not([disabled])')
    .filter({ hasText: /^10$/ })
    .first()
    .click();
  await expect(nodate.locator('[data-cy=receiptDate] button')).toHaveText(
    /^10\//
  );
  await expect(nodate).not.toContainText(
    'Συμπληρώστε την ημερομηνία πληρωμής.'
  );

  // Two receipts can be recorded: the two with a proposed bill and a date.
  const confirmButton = page.locator('[data-cy=confirmPayment]');
  await expect(confirmButton).toHaveText(/\(2\)/);
  await confirmButton.click();
  // The three receipts that were not sent stay in the window (amendment 1, R5).
  await expect(dialog.locator('[data-cy=receiptCard]')).toHaveCount(3);
  await expect(card(dialog, 'r-exact')).toHaveCount(0);
  await expect(card(dialog, 'r-eydap')).toHaveCount(0);

  const api = await request.newContext();
  const isoPaid = PAID_ON_SHOWN.split('/').reverse().join('-');
  expect(
    await receiptsOf(api),
    'what each bill holds after the confirm'
  ).toEqual({
    dehA: [],
    dehB: [{ amount: 58.9, date: isoPaid }],
    eydap: [{ amount: 47.15, date: isoPaid }],
    billC: []
  });
  await api.dispose();
});

test('a receipt with nothing proposed can be recorded only after a pick', async ({
  page
}) => {
  await signIn(page);
  const dialog = await openWindow(page, ['r-foreign']);
  const foreign = card(dialog, 'r-foreign');
  await expect(selectedOf(foreign)).toHaveCount(0);
  await expect(page.locator('[data-cy=confirmPayment]')).toHaveCount(0);

  // Pick a bill: now it can be recorded — but not without a date.
  await foreign.locator('[data-cy=receiptCandidate]').first().click();
  await expect(page.locator('[data-cy=confirmPayment]')).toHaveText(/\(1\)/);
  await expect(foreign.locator('[data-cy=receiptNoProposal]')).toHaveCount(0);
  await page.screenshot({ path: path.join(WORK, 'picked.png') });
  await page
    .locator('[role=dialog] button', { hasText: 'Ακύρωση' })
    .first()
    .click();

  const api = await request.newContext();
  expect(
    Object.values(await receiptsOf(api))
      .flat()
      .some((r) => r.amount === 19.99),
    'the foreign receipt recorded nowhere'
  ).toBe(false);
  await api.dispose();
});

test('a receipt that was not sent stays in the window; its date chosen, it is recorded and the window closes', async ({
  page
}) => {
  await signIn(page);
  const dialog = await openWindow(page, ['r-own-nodate', 'r-good']);
  const own = card(dialog, 'r-own-nodate');
  // Its bill is proposed (the one open bill of its code), but the page ties no date to it.
  await expect(selectedOf(own)).toHaveCount(1);
  await expect(own).toContainText('Συμπληρώστε την ημερομηνία πληρωμής.');
  // Bill C is listed on this card too (they share words); the landlord writes the amount.
  await expect(
    own.locator('[data-cy=receiptCandidate]').filter({ hasText: '36,80' })
  ).toHaveCount(1);
  await own.locator('[data-cy=receiptAmount]').fill('74,2');
  const confirmButton = page.locator('[data-cy=confirmPayment]');
  await expect(confirmButton).toHaveText(/\(1\)/);
  await confirmButton.click();

  // The card that stays is matched again (amendment 2, S3): bill C, now paid, is gone; what
  // the landlord gave is kept.
  await expect(
    own.locator('[data-cy=receiptCandidate]').filter({ hasText: '36,80' })
  ).toHaveCount(0);
  await expect(own.locator('[data-cy=receiptAmount]')).toHaveValue('74,2');
  await expect(selectedOf(own)).toHaveCount(1);

  // One recorded; the window stays open with the receipt that was not sent, still marked.
  await expect(dialog.locator('[data-cy=receiptCard]')).toHaveCount(1);
  await expect(card(dialog, 'r-own-nodate')).toBeVisible();
  await expect(own.locator('[data-cy=receiptDate] button')).toHaveClass(
    /border-destructive/
  );
  await expect(confirmButton).toHaveCount(0);

  // A date chosen in the calendar: it can be recorded, and the window closes.
  await own.locator('[data-cy=receiptDate] button').click();
  await page
    .locator('button[name="day"]:not([disabled])')
    .filter({ hasText: /^10$/ })
    .first()
    .click();
  await expect(confirmButton).toHaveText(/\(1\)/);
  await confirmButton.click();
  await expect(dialog).toBeHidden({ timeout: 60_000 });

  const api = await request.newContext();
  const isoPaid = PAID_ON_SHOWN.split('/').reverse().join('-');
  const isoChosen = THIS.day(10).split('/').reverse().join('-');
  const held = await receiptsOf(api);
  expect(
    { dehA: held.dehA, billC: held.billC },
    'what the two bills hold'
  ).toEqual({
    dehA: [{ amount: 74.2, date: isoChosen }],
    billC: [{ amount: 36.8, date: isoPaid }]
  });
  await api.dispose();
});
