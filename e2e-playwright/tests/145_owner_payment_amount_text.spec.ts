/**
 * THE OWNER'S PAYMENT READS «1.200» AS ONE THOUSAND TWO HUNDRED (order NUMBERBOX-3).
 *
 * «Καταχώρηση πληρωμής ιδιοκτήτη»: «Ποσό» and the custom split's line boxes were
 * <input type="number">, and the browser rewrote what the landlord typed: «1.200» was recorded as
 * 1,20 € (and «1.200,50» as 1,20 €, a custom line «1.200,50» as 1,20 € with the rest kept as his
 * credit). They are text boxes now, read as the app's other amount boxes read a typed amount.
 *
 *   145.1  at 1280   145.2  at 390 (a phone)
 * Each: «1.200» typed and recorded → the stored payment is 1200 and his page reads «Πληρωμές:
 * 1.200,00 €»; «1.2.3,45» → «Μη έγκυρη μορφή» under «Ποσό», no request, nothing more stored; then
 * (the charges as seeded again) a custom line «1.200,50» with «2.000» → 1200.5 stored on that charge.
 * On the code before the order: 1.2 is stored for «1.200».
 *
 * A building and an owner of its own in the TEST organisation (ΤΒ145-Αλφα, 999000045, two charges
 * of 1.500,00 €), put into the database directly and removed before and after. Synthetic data only.
 */
import { expect, Page, test } from '@playwright/test';
import { signIn } from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const REALM_NAME = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';
const BID = 'aa0000000000000000000145';
const EXP = 'aa00000000000000000145a1';
const OWNER = 'ΤΒ145-Αλφα';
const TAX = '999000045';
const KEY = `n:${OWNER.toLowerCase()}|${TAX}`;
const YEAR = new Date().getFullYear();
const NOV = (YEAR - 1) * 1000000 + 110100;
const DEC = (YEAR - 1) * 1000000 + 120100;
const INVALID = 'Μη έγκυρη μορφή';

test.describe.configure({ timeout: 4 * 60_000 });

function seed() {
  const out = mongoExec(`
    var r = db.realms.findOne({ name: ${JSON.stringify(REALM_NAME)} });
    if (!r) { print("NO_REALM"); quit(); }
    db.buildings.deleteOne({ _id: ObjectId("${BID}") });
    var charge = function (term) {
      return { _id: ObjectId(), expenseId: "${EXP}", term: term, amount: 1500, source: "expense",
        description: "ΤΒ145-Διαχείριση", paid: false, paidDate: null, payments: [] };
    };
    db.buildings.insertOne({
      _id: ObjectId("${BID}"), realmId: String(r._id.valueOf()), name: "ΤΒ145-Κτίριο", atakPrefix: "TB145",
      address: { street1: "ΟΔΟΣ ΑΛΦΑ 1", city: "ΔΟΚΙΜΑΙ", zipCode: "00000" },
      units: [{ _id: ObjectId(), atakNumber: "TB145-U1", isManaged: true, occupancyType: "owner_occupied",
        propertyId: "aa0000000000000000014501", generalThousandths: 1000, surface: 50, monthlyCharges: [],
        owners: [{ type: "external", percentage: 100, name: ${JSON.stringify(OWNER)}, taxId: "${TAX}" }] }],
      expenses: [{ _id: ObjectId("${EXP}"), name: "ΤΒ145-Διαχείριση", type: "management_fee", amount: 0,
        allocationMethod: "equal", isRecurring: true, startTerm: ${NOV}, customAllocations: [],
        trackOwnerExpense: true, ownerAmount: 0 }],
      ownerMonthlyExpenses: [charge(${NOV}), charge(${DEC})],
      createdDate: new Date(), updatedDate: new Date(), __v: 0
    });
    print("seeded");
  `);
  expect(out, 'the lab’s mongo (lab spec) is needed').toContain('seeded');
}
function removeFixtures() {
  mongoExec(
    `db.buildings.deleteOne({ _id: ObjectId("${BID}") }); print("removed");`
  );
}
/** The payments stored on each of his two charges (the seeded ones, by month). */
function stored(): { nov: number[]; dec: number[] } {
  const out = mongoExec(`
    var b = db.buildings.findOne({ _id: ObjectId("${BID}") });
    var of = function (term) {
      var e = (b.ownerMonthlyExpenses || []).find(function (x) { return x.term === term && x.source === "expense"; });
      return ((e && e.payments) || []).map(function (p) { return Number(p.amount); });
    };
    print(JSON.stringify({ nov: of(${NOV}), dec: of(${DEC}) }));
  `);
  return JSON.parse(String(out).trim().split('\n').pop() as string);
}

test.beforeEach(() => seed());
test.afterAll(() => removeFixtures());

async function openOwner(page: Page) {
  await page.goto(
    `el/${encodeURIComponent(REALM_NAME)}/owners/${encodeURIComponent(KEY)}`
  );
  await expect(page.getByText(/^Πληρωμές:/).first()).toBeVisible({
    timeout: 60_000
  });
}
async function openWindow(page: Page) {
  await page
    .getByRole('button', { name: /Καταχώρηση πληρωμής ιδιοκτήτη/ })
    .click();
  await page.getByRole('button', { name: 'Προσθήκη καταβολής' }).click();
  const amount = page.locator('[id="ownerPay.0.amount"]');
  await expect(amount).toBeVisible({ timeout: 10_000 });
  return amount;
}
const record = (page: Page) =>
  page.getByRole('button', { name: 'Εκτέλεση', exact: true }).click();
const recorded = (page: Page) =>
  page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      r.url().includes('/owners/') &&
      r.url().includes('/payment')
  );

for (const [n, width] of [
  ['145.1', 1280],
  ['145.2', 390]
] as const) {
  test(`${n} — at ${width} px: «1.200» is recorded as 1.200,00 €, «1.2.3,45» is refused with «${INVALID}», a custom line «1.200,50» is stored as 1200.5`, async ({
    page
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => {
      if (!/Minified React error #(418|423|425)/.test(e.message))
        errors.push(e.message);
    });
    const posts: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'POST' && /\/owners\/.*\/payment/.test(r.url()))
        posts.push(r.postData() || '');
    });
    await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
    await signIn(page);

    // «1.200», key by key, as he types it
    await openOwner(page);
    let amount = await openWindow(page);
    await amount.pressSequentially('1.200');
    let answer = recorded(page);
    await record(page);
    expect((await answer).status(), 'the payment recorded').toBe(200);
    await expect
      .poll(stored, { timeout: 30_000 })
      .toEqual({ nov: [1200], dec: [] });
    await expect(
      page.getByText(/^Πληρωμές:\s*1\.200,00\s€/).first()
    ).toBeVisible({
      timeout: 30_000
    });

    // «1.2.3,45»: refused under the box, no request, nothing more stored
    posts.length = 0;
    amount = await openWindow(page);
    await amount.pressSequentially('1.2.3,45');
    await record(page);
    // the press is refused by the window itself, before any request: its toast says so
    await expect(
      page.locator('[data-sonner-toast]').getByText(INVALID, { exact: true })
    ).toBeVisible();
    await expect(amount.locator('xpath=following-sibling::p[1]')).toHaveText(
      INVALID
    );
    await expect(amount).toHaveValue('1.2.3,45');
    expect(posts, 'no request for a refused text').toEqual([]);
    expect(stored(), 'nothing more stored').toEqual({ nov: [1200], dec: [] });

    // a custom line «1.200,50» of «2.000», on the charges as seeded
    seed();
    await openOwner(page);
    amount = await openWindow(page);
    await amount.pressSequentially('2.000');
    await page.getByRole('button', { name: 'Προσαρμοσμένη κατανομή' }).click();
    await page
      .locator('[role=dialog] input[placeholder]:not([id])')
      .first()
      .pressSequentially('1.200,50');
    answer = recorded(page);
    await record(page);
    expect((await answer).status(), 'the split payment recorded').toBe(200);
    await expect
      .poll(stored, { timeout: 30_000 })
      .toEqual({ nov: [1200.5], dec: [] });
    expect(errors, 'page errors').toEqual([]);
  });
}
