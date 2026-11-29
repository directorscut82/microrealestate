/**
 * Spec 82 — a second cash payment from a co-owner is not mistaken for a repeat (C8).
 *
 * A repeated submit of an owner payment is recognised by its content (owner, amount, date,
 * method, reference, the charges it pays). «Μετρητά» has no reference field, so two real cash
 * payments of the same amount on the same day by the same co-owner were ONE key and the second
 * was answered «…έχει ήδη καταγραφεί…» and not recorded. The note («Σημείωση») is now part of
 * the key (owner's decision 29/11/2026: «the note tells them apart»).
 *
 *   82.1 — a co-owner who owes €200 records €50 cash today (no note): one payment, paid +€50.
 *   82.2 — the same again WITH the note «δεύτερη δόση»: it IS recorded. Paid +€100 in all,
 *          two payments in the history, two different keys, the note stored. (On the code
 *          before the fix this second one is refused — that is where the spec is red.)
 *   82.3 — a third, identical to the second (same note): still recognised as a repeat —
 *          the Greek «…έχει ήδη καταγραφεί…» warning and the paid total does not move.
 *
 * Everything is driven through the Greek screen (`/landlord/el/...`). A DEDICATED building is
 * seeded by direct mongo insert (as spec 51 and 66 do: the API correctly refuses what a legacy
 * ledger looks like) and dropped afterwards; the test organisation only.
 */
import { Page, expect, request, test } from '@playwright/test';
import { getAccessToken } from './lib/api';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL || 'http://192.168.0.96:1350';
const REALM_NAME = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';
const TEST_EMAIL = process.env.TEST_EMAIL || '';
const TEST_PASSWORD = process.env.TEST_PASSWORD || '';

const B_NAME = 'E2E-SecondCash-Building';
const BID = 'aa0000000000000000000082';
const P1 = 'aa0000000000000000008201'; // ALPHA's unit
const P2 = 'aa0000000000000000008202'; // BETA's unit
const EXP_A = 'aa00000000000000000082a1';
const ALPHA = 'E2E82-Alpha';
const ALPHA_TAX = '999000082';
const BETA = 'E2E82-Beta';
const BETA_TAX = '999000083';
const ALPHA_KEY = `n:${ALPHA.toLowerCase()}|${ALPHA_TAX}`;

const YEAR = new Date().getFullYear();
const TERM = (YEAR - 1) * 1000000 + 110100; // last November: a past, payable charge
const CHARGE = 400; // co-owned 50/50: ALPHA owes 200, so three €50 payments all fit
const PAY = 50;
const NOTE = 'δεύτερη δόση';

const SHOT_DIR = '_second_cash';

let realmId = '';
let token = '';

test.describe.configure({ mode: 'serial', timeout: 4 * 60_000 });

function q(s: string) {
  return s.replace(/"/g, '\\"');
}

function seed() {
  return mongoExec(`
    var r = db.realms.findOne({name: "${q(REALM_NAME)}"});
    if (!r) { print("NO_REALM"); quit(); }
    var rid = String(r._id.valueOf());
    db.buildings.deleteOne({_id: ObjectId("${BID}")});
    db.buildings.insertOne({
      _id: ObjectId("${BID}"), realmId: rid, name: "${B_NAME}", atakPrefix: "E2E82",
      address: { street1: "T", city: "T", zipCode: "00000" },
      units: [
        { _id: ObjectId(), atakNumber: "E2E82-U1", isManaged: true, occupancyType: "owner_occupied", propertyId: "${P1}", generalThousandths: 500, surface: 50, monthlyCharges: [],
          owners: [{ type: "external", percentage: 50, name: "${ALPHA}", taxId: "${ALPHA_TAX}" }] },
        { _id: ObjectId(), atakNumber: "E2E82-U2", isManaged: true, occupancyType: "owner_occupied", propertyId: "${P2}", generalThousandths: 500, surface: 50, monthlyCharges: [],
          owners: [{ type: "external", percentage: 50, name: "${BETA}", taxId: "${BETA_TAX}" }] }
      ],
      expenses: [
        { _id: ObjectId("${EXP_A}"), name: "E2E82-Mgmt", type: "management_fee", amount: 0, allocationMethod: "equal", isRecurring: true, startTerm: ${TERM}, customAllocations: [], trackOwnerExpense: true, ownerAmount: 0 }
      ],
      ownerMonthlyExpenses: [
        { _id: ObjectId(), expenseId: "${EXP_A}", term: ${TERM}, amount: ${CHARGE}, source: "expense", description: "E2E82-Mgmt", paid: false, paidDate: null, payments: [] }
      ],
      createdDate: new Date(), updatedDate: new Date(), __v: 0
    });
    print(rid);
  `);
}

type Slices = {
  payCount: number;
  paySum: number;
  txnIds: (string | null)[];
  notes: string[];
  types: string[];
};

/** What is stored on the charge: how many payments, their sum, keys, notes, methods. */
function readSlices(): Slices | null {
  const out = mongoExec(`
    var b = db.buildings.findOne({_id: ObjectId("${BID}")});
    if (!b) { print("null"); quit(); }
    var e = (b.ownerMonthlyExpenses||[])[0];
    var ps = (e.payments||[]);
    print(JSON.stringify({
      payCount: ps.length,
      paySum: ps.reduce(function(s,p){return s+(Number(p.amount)||0)},0),
      txnIds: ps.map(function(p){return p.txnId||null}),
      notes: ps.map(function(p){return p.description||''}),
      types: ps.map(function(p){return p.type||''})
    }));
  `);
  if (!out || String(out).indexOf('null') === 0) return null;
  const line = String(out)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .pop()!;
  return JSON.parse(line) as Slices;
}

/** ALPHA as the API reports him: what he has paid and what he still owes. */
async function alpha(req: any) {
  const resp = await req.get(`${GATEWAY}/api/v2/owners`, {
    headers: { Authorization: `Bearer ${token}`, organizationid: realmId }
  });
  expect(resp.status(), await resp.text().catch(() => '')).toBe(200);
  const list = (await resp.json()) as Array<{
    ownerKey: string;
    totalPaid: number;
    totalOutstanding: number;
  }>;
  const a = list.find((o) => o.ownerKey === ALPHA_KEY);
  expect(a, 'the seeded co-owner is in /owners').toBeTruthy();
  return a!;
}

async function signInGreek(page: Page) {
  // `el` locale segment — the realm's actual language. Never /en.
  await page.goto('el/signin');
  await page.locator('input[name=email]').fill(TEST_EMAIL);
  await page.locator('input[name=password]').fill(TEST_PASSWORD);
  await page.locator('[data-cy=submit]').first().click();
  await expect
    .poll(() => new URL(page.url()).pathname, { timeout: 25_000 })
    .toMatch(/\/(firstaccess|dashboard)/);
}

async function openOwnerDetail(page: Page) {
  await page.goto(
    `el/${encodeURIComponent(REALM_NAME)}/owners/${encodeURIComponent(ALPHA_KEY)}`
  );
  // The page wrapper mounts while the query is still loading: wait for real content.
  await expect(page.getByText(/^Πληρωμές:/).first()).toBeVisible({
    timeout: 25_000
  });
}

/** Record €`amount` in «Μετρητά», dated today (the dialog's default), with `note` if given. */
async function recordCash(page: Page, amount: number, note?: string) {
  await page
    .getByRole('button', { name: /Καταχώρηση πληρωμής ιδιοκτήτη/ })
    .click();
  await page.getByRole('button', { name: /Προσθήκη καταβολής/ }).click();
  const amountInput = page.locator('[id="ownerPay.0.amount"]');
  await expect(amountInput).toBeVisible({ timeout: 10_000 });
  await amountInput.fill(String(amount));
  await page.locator('[role=dialog] button[role=combobox]').first().click();
  await page.getByRole('option', { name: 'Μετρητά' }).click();
  // «Μετρητά» has no reference field: that is the whole point.
  await expect(page.locator('[id="ownerPay.0.reference"]')).toHaveCount(0);
  if (note) {
    await page.getByRole('button', { name: 'Σημείωση', exact: true }).click();
    await page.locator('[id="ownerPay.0.description"]').fill(note);
  }
  const resp = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/owners/') &&
      r.url().includes('/payment') &&
      r.request().method() === 'POST',
    { timeout: 30_000 }
  );
  await page.getByRole('button', { name: /^Εκτέλεση$/ }).click();
  const r = await resp;
  expect(r.status(), 'payOwner POST status').toBe(200);
  return (await r.json()) as {
    allocatedTotal?: number;
    alreadyRecorded?: boolean;
    reconciledTotal?: number;
  };
}

test.beforeAll(async () => {
  const probe = mongoExec('print("ok")');
  test.skip(probe === null, 'portainer-token absent — cannot reach NAS mongo');
  if (!TEST_EMAIL || !TEST_PASSWORD) throw new Error('missing TEST creds');
  const apiCtx = await request.newContext();
  token = await getAccessToken(apiCtx);
  await apiCtx.dispose();
  const raw = seed();
  const lastLine = String(raw)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .pop()!;
  expect(lastLine).not.toBe('NO_REALM');
  realmId = (lastLine.match(/[a-f0-9]{24}/i) || [''])[0];
  expect(realmId, `realmId hex not found in: ${lastLine}`).toBeTruthy();
});

test.afterAll(async () => {
  mongoExec(
    `db.buildings.deleteOne({_id: ObjectId("${BID}")}); print("cleaned");`
  );
});

test('82.1 — the co-owner records €50 in cash today, no note: one payment', async ({
  page,
  request: req
}) => {
  const start = await alpha(req);
  expect(
    start.totalOutstanding,
    'the co-owner owes at least €150'
  ).toBeGreaterThanOrEqual(150);
  expect(start.totalPaid, 'nothing paid yet').toBeCloseTo(0, 2);

  await signInGreek(page);
  await openOwnerDetail(page);
  const body = await recordCash(page, PAY);
  expect(body.alreadyRecorded, 'a first payment is not a repeat').toBeFalsy();
  await expect(
    page.getByText(/Καταγράφηκε καταβολή\s*50/).first(),
    'Greek success toast with the amount'
  ).toBeVisible({ timeout: 15_000 });

  const stored = readSlices()!;
  expect(stored.payCount, 'one payment stored').toBe(1);
  expect(stored.paySum).toBeCloseTo(PAY, 2);
  expect(stored.types, 'in cash').toEqual(['cash']);
  expect((await alpha(req)).totalPaid, 'paid rose by €50').toBeCloseTo(PAY, 2);
});

test('82.2 — €50 in cash again, WITH the note «δεύτερη δόση»: it is recorded, not taken for a repeat', async ({
  page,
  request: req
}) => {
  const before = readSlices()!;
  expect(before.payCount, 'the €50 of 82.1').toBe(1);
  await signInGreek(page);
  await openOwnerDetail(page);

  const body = await recordCash(page, PAY, NOTE);
  expect(
    body.alreadyRecorded,
    'the server must not answer «already recorded» for a payment with a note of its own'
  ).toBeFalsy();
  expect(body.allocatedTotal, 'the whole €50 landed').toBeCloseTo(PAY, 2);
  await expect(
    page.getByText(/Καταγράφηκε καταβολή\s*50/).first(),
    'Greek success toast with the amount'
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByText(/έχει ήδη καταγραφεί|είχε ήδη καταγραφεί/),
    'no «already recorded» warning'
  ).toHaveCount(0);

  const stored = readSlices()!;
  expect(stored.payCount, 'two payments stored').toBe(2);
  expect(stored.paySum).toBeCloseTo(2 * PAY, 2);
  expect(stored.notes, 'the note is kept with its payment').toEqual(['', NOTE]);
  expect(new Set(stored.txnIds).size, 'two payments, two different keys').toBe(
    2
  );
  expect(stored.txnIds[0], 'the first key is the one of 82.1').toBe(
    before.txnIds[0]
  );
  expect((await alpha(req)).totalPaid, 'paid rose by €100 in all').toBeCloseTo(
    2 * PAY,
    2
  );

  await page.reload();
  const history = page.getByText('Ιστορικό πληρωμών');
  await expect(history).toBeVisible({ timeout: 25_000 });
  const rows = page.locator('div.text-xs', { hasText: B_NAME });
  await expect(rows, 'two payments in the history').toHaveCount(2);
  for (const i of [0, 1]) {
    await expect(
      rows.nth(i),
      `history line ${i + 1}: €50, in cash`
    ).toContainText('50,00');
    await expect(rows.nth(i)).toContainText('Μετρητά');
  }
  await expect(
    page.getByText(/Πληρωμές:\s*100,00/),
    'the paid total reads €100'
  ).toBeVisible();
  await page.screenshot({
    path: `${SHOT_DIR}/01_two_cash_payments_el.png`,
    fullPage: true
  });
});

test('82.3 — a third, identical to the second (same note), is still a repeat: warned, nothing recorded', async ({
  page,
  request: req
}) => {
  const before = readSlices()!;
  expect(before.payCount, 'the two payments of 82.1 and 82.2').toBe(2);
  const paidBefore = (await alpha(req)).totalPaid;
  await signInGreek(page);
  await openOwnerDetail(page);

  const body = await recordCash(page, PAY, NOTE);
  expect(body.alreadyRecorded, 'the server recognised the repeat').toBe(true);
  await expect(
    page.getByText(/έχει ήδη καταγραφεί/).first(),
    'Greek already-recorded warning'
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    page.getByText(/^Καταγράφηκε καταβολή/),
    'never a plain success toast for money that did not land'
  ).toHaveCount(0);
  await page.screenshot({
    path: `${SHOT_DIR}/02_repeat_warning_el.png`,
    fullPage: true
  });

  const stored = readSlices()!;
  expect(stored.payCount, 'still two payments').toBe(2);
  expect(stored.paySum).toBeCloseTo(2 * PAY, 2);
  expect(stored.txnIds, 'the same keys').toEqual(before.txnIds);
  expect(
    (await alpha(req)).totalPaid,
    'the paid total did not move'
  ).toBeCloseTo(paidBefore, 2);
});
