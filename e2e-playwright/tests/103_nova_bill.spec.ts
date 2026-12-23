/**
 * THE APP READS A NOVA BILL (order NOVA).
 *
 * A NOVA (telephone) bill was answered «Δεν αναγνωρίστηκε ο πάροχος» and could not be saved.
 * Two months of ONE connection, as the landlord gets them, through the Greek upload window
 * («Έξοδα» → «Εισαγωγή Λογαριασμού»):
 *   · NOVA-1, issued LAST month: 40,00 € to pay, all of it this bill's own charge;
 *   · NOVA-2, issued THIS month, with 10,00 € of NOVA-1 left unpaid: 50,00 € to pay, of which
 *     only this bill's 40,00 € is divided between the tenants.
 * A building of two let apartments in equal shares with one κοινόχρηστο telephone δαπάνη keyed
 * on the bill's CONTRACT number (what the create-expense prefill stores from the first bill):
 * both bills must find that δαπάνη by the key alone, and each tenant's share must be 20,00 €
 * from each bill, never 25,00 € from NOVA-2's 50,00 €.
 *
 * The bills are INVENTED (tools/make-bill-fixtures.mjs, kind «nova», the same template as the
 * fixed nova-1 / nova-2) and dated for the day the spec runs. TEST organisation only; fixtures
 * E2E-NOVA-…, removed before and after. Red on a build without the NOVA parser: the parse
 * answers «Δεν αναγνωρίστηκε ο πάροχος» and the window offers no confirm.
 */
import { expect, request, test } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  chargeSwitchLabel,
  createBillBuilding,
  createLedgerTenant,
  expectRowAddsUp,
  importBillAndChargeTenants,
  monthRef,
  onRentOf,
  openRents,
  readRentRow,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const RENT = 300;
const SEARCH = 'E2E-NOVA';
const CONTRACT = '99900037';
const NAMES = {
  building: 'E2E-NOVA-Κτίριο',
  expense: 'E2E-NOVA Τηλέφωνο κοινοχρήστων',
  tenants: ['E2E-NOVA-ΕνοικιαστήςΑ', 'E2E-NOVA-ΕνοικιαστήςΒ'],
  properties: ['E2E-NOVA-ΔιαμέρισμαΑ', 'E2E-NOVA-ΔιαμέρισμαΒ']
};
const FIXTURES = {
  tenants: NAMES.tenants,
  buildings: [NAMES.building],
  properties: NAMES.properties
};

const LAST_MONTH = monthRef(-1);
const CURRENT = monthRef(0);
const NEXT = monthRef(1);
const dot = (ddmmyyyy: string) => ddmmyyyy.replace(/\//g, '.');

const WORK = path.resolve(__dirname, '../_nova_bill');

test.describe.configure({ mode: 'serial', timeout: 6 * 60_000 });

let seed: LeaseSeed;
let building: BillBuilding;
const pdf = { first: '', second: '' };

/** Render the two invented bills of the connection, dated for today. */
function renderNovaBills(): void {
  const root = path.resolve(__dirname, '..');
  const common = { contract: CONTRACT, fixed: '30,00', fees: '2,00' };
  execFileSync(
    process.execPath,
    [
      path.join(root, 'tools/make-bill-fixtures.mjs'),
      WORK,
      '--custom',
      JSON.stringify([
        {
          name: 'nova-first',
          kind: 'nova',
          params: {
            ...common,
            account: '9990003001',
            invoiced: LAST_MONTH.day(1),
            issue: LAST_MONTH.day(2),
            periodFrom: dot(monthRef(-2).day(1)),
            periodTo: dot(monthRef(-2).lastDay),
            due: dot(LAST_MONTH.day(20)),
            vat: '8,00'
          }
        },
        {
          name: 'nova-second',
          kind: 'nova',
          params: {
            ...common,
            account: '9990003002',
            invoiced: CURRENT.day(1),
            issue: CURRENT.day(1),
            periodFrom: dot(LAST_MONTH.day(1)),
            periodTo: dot(LAST_MONTH.lastDay),
            due: dot(NEXT.day(20)),
            extras: '5,00',
            vat: '3,00',
            previous: '10,00',
            previousDue: dot(LAST_MONTH.day(20))
          }
        }
      ])
    ],
    { cwd: root, timeout: 120_000, stdio: 'pipe' }
  );
  pdf.first = path.join(WORK, 'nova-first.pdf');
  pdf.second = path.join(WORK, 'nova-second.pdf');
}

/** What the app reads from a bill, through the same route the window uses. */
async function parseThroughApi(file: string) {
  const api = await request.newContext();
  const r = await api.post(`${GATEWAY}/api/v2/bills/parse`, {
    headers: {
      Authorization: `Bearer ${seed.token}`,
      organizationid: seed.realmId
    },
    multipart: {
      bills: {
        name: path.basename(file),
        mimeType: 'application/pdf',
        buffer: fs.readFileSync(file)
      }
    }
  });
  expect(r.status(), 'POST /bills/parse').toBe(200);
  const [row] = await r.json();
  await api.dispose();
  return row;
}

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
  fs.mkdirSync(WORK, { recursive: true });
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  const a = await createLedgerTenant(api, seed, {
    tenantName: NAMES.tenants[0],
    propertyName: NAMES.properties[0],
    afmFirst8: '99900071',
    rent: RENT,
    monthsBack: 3
  });
  const b = await createLedgerTenant(api, seed, {
    tenantName: NAMES.tenants[1],
    propertyName: NAMES.properties[1],
    afmFirst8: '99900072',
    rent: RENT,
    monthsBack: 3
  });
  building = await createBillBuilding(api, seed, {
    name: NAMES.building,
    atakPrefix: '999103',
    propertyIds: [a.propertyId, b.propertyId],
    expenseName: NAMES.expense,
    billingId: CONTRACT,
    startTerm: monthRef(-3).term,
    expenseExtra: { type: 'telecom_common' }
  });
  await api.dispose();
  renderNovaBills();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
  // The invented bills this spec rendered (and its picture), nothing else.
  fs.rmSync(WORK, { recursive: true, force: true });
});

test('the app names both bills NOVA, reads them fully and finds the δαπάνη by the contract number', async () => {
  for (const [file, expected] of [
    [
      pdf.first,
      {
        totalAmount: 40,
        chargeableAmount: 40,
        priorBalance: undefined,
        term: LAST_MONTH.term
      }
    ],
    [
      pdf.second,
      {
        totalAmount: 50,
        chargeableAmount: 40,
        priorBalance: 10,
        term: CURRENT.term
      }
    ]
  ] as const) {
    const row = await parseThroughApi(file);
    expect(
      {
        success: row.success,
        error: row.error ?? null,
        provider: row.parsed?.provider
      },
      'the provider the app names'
    ).toEqual({ success: true, error: null, provider: 'nova' });
    expect(
      {
        billingId: row.parsed.billingId,
        totalAmount: row.parsed.totalAmount,
        chargeableAmount: row.parsed.chargeableAmount,
        priorBalance: row.parsed.priorBalance,
        term: Number(row.parsed.proposedTerm),
        hasRf: /^RF\d{23}$/.test(row.parsed.rfCode || ''),
        paymentCodeKind: row.parsed.paymentCodeKind,
        matchedExpense: row.match?.expenseId
      },
      'what the app read, and the δαπάνη it found'
    ).toEqual({
      billingId: CONTRACT,
      ...expected,
      hasRf: true,
      paymentCodeKind: 'barcode',
      matchedExpense: building.expenseId
    });
  }
});

test('both bills are confirmed in the Greek window; each tenant pays 20,00 € of each, never a share of the previous balance', async ({
  page
}) => {
  await signIn(page);
  await openRents(page, seed.realmName, CURRENT, SEARCH);
  const before = Object.fromEntries(
    await Promise.all(
      NAMES.tenants.map(async (n) => [n, await readRentRow(page, n)])
    )
  );

  // NOVA-1: last month is over, so each share goes on this month's rent.
  const first = await importBillAndChargeTenants(
    page,
    seed.realmName,
    building.buildingId,
    pdf.first,
    '40,00'
  );
  expect(first.switchLabel, 'the switch names the bill’s month').toBe(
    chargeSwitchLabel(LAST_MONTH)
  );
  expect(
    (first.bill.chargeOutcome || [])
      .map((o) => [o.tenantName, o.billedTerm, o.billedAmount])
      .sort(),
    'where each share of NOVA-1 went'
  ).toEqual(NAMES.tenants.map((n) => [n, CURRENT.term, 20]).sort());

  // NOVA-2: the card shows 50,00 € to pay and says that 10,00 € of it is the earlier
  // balance, which the tenants are not charged.
  const second = await importBillAndChargeTenants(
    page,
    seed.realmName,
    building.buildingId,
    pdf.second,
    '50,00'
  );
  expect(second.switchLabel).toBe(chargeSwitchLabel(CURRENT));
  expect(
    second.windowSaid.shares,
    'what the window says of each share'
  ).toEqual([
    [
      `${NAMES.properties[0]} · ${NAMES.tenants[0]}`,
      '20,00 €',
      onRentOf(CURRENT)
    ],
    [
      `${NAMES.properties[1]} · ${NAMES.tenants[1]}`,
      '20,00 €',
      onRentOf(CURRENT)
    ]
  ]);
  expect(
    (second.bill.chargeOutcome || [])
      .map((o) => [o.tenantName, o.billedTerm, o.billedAmount])
      .sort(),
    'where each share of NOVA-2 went'
  ).toEqual(NAMES.tenants.map((n) => [n, CURRENT.term, 20]).sort());

  // The rents page: 40,00 € more this month for each tenant (20,00 + 20,00), not 45,00.
  await openRents(page, seed.realmName, CURRENT, SEARCH);
  for (const name of NAMES.tenants) {
    const after = await readRentRow(page, name);
    expectRowAddsUp(after, `${name}, this month, after both bills`);
    expect(
      {
        name,
        more: Math.round((after.monthly - before[name].monthly) * 100) / 100
      },
      'the two NOVA shares on this month’s rent'
    ).toEqual({ name, more: 40 });
  }
});

test('the card of a NOVA bill with a previous balance, in Greek', async ({
  page
}) => {
  await signIn(page);
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${building.buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=importBill]').click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible();
  // The hint names the providers the app reads, and only those.
  await expect(dialog).toContainText(
    'λογαριασμοί ΔΕΗ, ΕΥΔΑΠ, NOVA, σκαναρισμένοι ή φωτογραφημένοι'
  );
  await expect(dialog).not.toContainText('ΔΕΥΑ');
  await dialog.locator('input[type=file]').setInputFiles(pdf.second);
  await page.locator('[data-cy=parseBills]').click();
  await expect(
    dialog.locator('input[inputmode="decimal"]').first()
  ).toHaveValue('50,00', {
    timeout: 110_000
  });
  await expect(dialog).toContainText('NOVA ·');
  await expect(dialog).toContainText(
    'Ο λογαριασμός περιλαμβάνει 10,00 € από προηγούμενη περίοδο. Οι ενοικιαστές χρεώνονται μόνο τα 40,00 € της τρέχουσας.'
  );
  // The payment barcode the bill prints (a Code 39 of its RF), not ΔΕΗ's IRIS QR.
  await expect(dialog.getByAltText('Barcode πληρωμής')).toBeVisible();
  await expect(dialog).toContainText('Σαρώστε για πληρωμή');
  await expect(dialog).not.toContainText('Σαρώστε για πληρωμή (IRIS)');
  // The same bill was confirmed and charged by the test before: its card is a COPY
  // (TWOBILLS, rule A4), which says so and cannot be confirmed again.
  await expect(dialog).toContainText(
    'Ο λογαριασμός φαίνεται να έχει καταχωρηθεί ήδη'
  );
  await expect(dialog.locator('[data-cy=confirmBills]')).toHaveCount(0);
  await page.screenshot({
    path: path.join(WORK, 'nova-card.png'),
    fullPage: true
  });
});
