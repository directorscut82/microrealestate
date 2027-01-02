/**
 * A COVER PAYMENT PRESSED TWICE AFTER A LOST ANSWER IS RECORDED ONCE (order COVER-KEY).
 *
 * «Καταβολή κάλυψης» sends a key with each payment and sends the SAME key again when he presses
 * «Εκτέλεση» a second time. The server looked for that key among the stored payments but never
 * stored it with the payment, so when the answer was lost after the server had saved (the network
 * dropped), the second press recorded the payment a second time: the building's covered figure
 * doubled, and no screen can take a cover payment back.
 *
 *   149a  at 1280: 100 € typed; the first press is saved by the server and its answer dropped
 *          before the browser reads it; the second press (the same key) → the window warns
 *          «Αυτή η καταβολή κάλυψης έχει ήδη καταγραφεί. Για να καταγράψετε ξεχωριστή, αλλάξτε την
 *          αναφορά ή την ημερομηνία.», ONE payment of 100 is stored, and the
 *          building's card says «100,00 € / 500,00 €» and «Μη εισπραχθέντα υπόλοιπα: 400,00 €»;
 *          and the window does not also say «Καταγράφηκε καταβολή …».
 *   149b  at 1280, the landlord's ruling (02/01/2027): a second GENUINE payment of the same amount
 *          on the same day with no reference is refused with that sentence, ONE payment stored;
 *          the same with a reference is recorded: TWO payments, the card «200,00 € / 500,00 €».
 * On the code before the order: two payments of 100 are stored (200,00 € / 500,00 €).
 *
 * A building of its own in the TEST organisation (ΤΒ-149-ΚΤΙΡΙΟ, one empty flat, a cleaning of
 * 500 € this month charged to nobody), seeded through mongo and removed before and after.
 * Synthetic data only.
 */
import { expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import { monthRef, signIn } from './lib/ledger';
import { mongoExec } from './lib/mongoExec';
import { typeInto } from './lib/typing';

const CURRENT = monthRef(0);
const BID = 'aa0000000000000000000149';
const P1 = 'aa0000000000000000014901';
const EX = 'aa00000000000000000149e1';
const ALREADY =
  'Αυτή η καταβολή κάλυψης έχει ήδη καταγραφεί. Για να καταγράψετε ξεχωριστή, αλλάξτε την αναφορά ή την ημερομηνία.';

let seed: LeaseSeed;

test.describe.configure({ timeout: 3 * 60_000 });

const removeBuilding = () =>
  mongoExec(
    `db.buildings.deleteOne({_id: ObjectId("${BID}")}); print("removed");`
  );

test.beforeAll(async () => {
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await api.dispose();
  removeBuilding();
  mongoExec(`
    db.buildings.insertOne({
      _id: ObjectId("${BID}"),
      realmId: "${seed.realmId}",
      name: "ΤΒ-149-ΚΤΙΡΙΟ",
      atakPrefix: "TB149",
      address: { street1: "ΟΔΟΣ ΓΑΜΑ 3", city: "ΔΟΚΙΜΑΙ", zipCode: "00000" },
      units: [
        { _id: ObjectId(), atakNumber: "TB149-U1", isManaged: true, occupancyType: "vacant", propertyId: "${P1}", generalThousandths: 1000, heatingThousandths: 0, elevatorThousandths: 0, surface: 50, monthlyCharges: [] }
      ],
      expenses: [
        { _id: ObjectId("${EX}"), name: "ΤΒ-149-ΚΑΘΑΡΙΟΤΗΤΑ", type: "cleaning", amount: 500, allocationMethod: "single_unit", isRecurring: false, startTerm: ${CURRENT.term}, endTerm: ${CURRENT.term}, customAllocations: [{ propertyId: "${P1}", value: 500 }], chargeOwnerWhenVacant: false }
      ],
      contractors: [], repairs: [], ownerMonthlyExpenses: [], uncollectedPayments: [],
      createdDate: new Date(), updatedDate: new Date(), __v: 0
    });
    print("seeded");
  `);
});

test.afterAll(() => {
  removeBuilding();
});

const storedAmounts = (): number[] =>
  JSON.parse(
    mongoExec(`
      var b = db.buildings.findOne({_id: ObjectId("${BID}")});
      print(JSON.stringify(((b && b.uncollectedPayments) || []).map(function (p) { return p.amount; })));
    `) || '[]'
  );

const clearRows = () =>
  mongoExec(
    `db.buildings.updateOne({_id: ObjectId("${BID}")}, {$set: {uncollectedPayments: []}}); print("cleared");`
  );

test('149a — at 1280 px: the first answer lost after the server saved, the second press records nothing more and says so', async ({
  page
}) => {
  clearRows();
  await page.setViewportSize({ width: 1280, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (e) => {
    if (!/Minified React error #(418|423|425)/.test(e.message))
      errors.push(e.message);
  });
  // The first request reaches the server and is saved; its answer never reaches the browser.
  const keys: string[] = [];
  let firstSaved = 0;
  await page.route('**/uncollected-payment', async (route) => {
    keys.push(JSON.parse(route.request().postData() || '{}').txnId);
    if (keys.length === 1) {
      firstSaved = (await route.fetch()).status();
      await route.abort('connectionreset');
    } else {
      await route.continue();
    }
  });

  await signIn(page);
  await page.goto(`el/${encodeURIComponent(seed.realmName)}/buildings/${BID}`);
  await page
    .getByRole('button', { name: 'Καταβολή κάλυψης', exact: true })
    .click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  await typeInto(dialog.locator('input').first(), '100');
  const record = dialog.getByRole('button', { name: 'Εκτέλεση', exact: true });

  await record.click();
  await expect.poll(() => firstSaved, { timeout: 30_000 }).toBe(200);
  await expect.poll(storedAmounts, { timeout: 30_000 }).toEqual([100]);
  // the window did not hear the answer: it is still open, and he presses again
  await expect(record).toBeEnabled();
  await expect(dialog).toBeVisible();

  const second = page.waitForResponse(
    (r) =>
      r.request().method() === 'POST' &&
      r.url().includes('/uncollected-payment')
  );
  await record.click();
  const answer = await second;
  expect(answer.status(), 'the second press answered').toBe(200);
  expect(keys, 'both presses sent one key').toHaveLength(2);
  expect(keys[1]).toBe(keys[0]);
  expect((await answer.json()).alreadyRecorded, 'the server knew it').toBe(
    true
  );
  await expect(
    page.locator('[data-sonner-toast]').getByText(ALREADY, { exact: true })
  ).toBeVisible();
  // the window says only that: no «Καταγράφηκε καταβολή …» for a payment it did not record now
  // (the window raised both toasts in the same step, so the warning shown means the other was)
  await expect(
    page.locator('[data-sonner-toast]').getByText(/^Καταγράφηκε καταβολή/)
  ).toHaveCount(0);
  expect(storedAmounts(), 'ONE payment stored').toEqual([100]);

  await expect(dialog).toBeHidden();
  await page.reload();
  const card = page
    .locator('div.p-5')
    .filter({ hasText: 'Ακάλυπτα έξοδα' })
    .last();
  await expect(card).toContainText(/100,00\s€\s\/\s500,00\s€/, {
    timeout: 60_000
  });
  await expect(card).toContainText(/Μη εισπραχθέντα υπόλοιπα:\s400,00\s€/);
  expect(errors, 'page errors').toEqual([]);
});

test('149b — at 1280 px: a second payment of the same amount on the same day is refused without a reference, and recorded with one', async ({
  page
}) => {
  clearRows();
  await page.setViewportSize({ width: 1280, height: 900 });
  const errors: string[] = [];
  page.on('pageerror', (e) => {
    if (!/Minified React error #(418|423|425)/.test(e.message))
      errors.push(e.message);
  });
  await signIn(page);
  await page.goto(`el/${encodeURIComponent(seed.realmName)}/buildings/${BID}`);
  const dialog = page.locator('[role=dialog]');
  // the window opened on the building's card, 100 typed, a reference or none, «Εκτέλεση»
  const pay = async (reference: string) => {
    await page
      .getByRole('button', { name: 'Καταβολή κάλυψης', exact: true })
      .click();
    await expect(dialog).toBeVisible({ timeout: 60_000 });
    await typeInto(dialog.locator('input').first(), '100');
    if (reference) await typeInto(dialog.locator('input').nth(1), reference);
    const answered = page.waitForResponse(
      (r) =>
        r.request().method() === 'POST' &&
        r.url().includes('/uncollected-payment')
    );
    await dialog.getByRole('button', { name: 'Εκτέλεση', exact: true }).click();
    const answer = await answered;
    expect(answer.status()).toBe(200);
    await expect(dialog).toBeHidden();
    return (await answer.json()).alreadyRecorded === true;
  };
  const toast = (text: string | RegExp) =>
    page.locator('[data-sonner-toast]').getByText(text, { exact: true });

  expect(await pay(''), 'the first payment is fresh').toBe(false);
  await expect(toast(/^Καταγράφηκε καταβολή 100,00\s€$/)).toBeVisible();
  await expect.poll(storedAmounts, { timeout: 30_000 }).toEqual([100]);

  // the same amount, the same day, no reference: refused, and the window says how
  await page.reload();
  expect(await pay(''), 'the same again is a repeat').toBe(true);
  await expect(toast(ALREADY)).toBeVisible();
  expect(storedAmounts(), 'ONE payment stored').toEqual([100]);

  // a reference makes it a separate payment
  await page.reload();
  expect(await pay('ΑΠ-2'), 'with a reference it is fresh').toBe(false);
  await expect.poll(storedAmounts, { timeout: 30_000 }).toEqual([100, 100]);
  await page.reload();
  const card = page
    .locator('div.p-5')
    .filter({ hasText: 'Ακάλυπτα έξοδα' })
    .last();
  await expect(card).toContainText(/200,00\s€\s\/\s500,00\s€/, {
    timeout: 60_000
  });
  await expect(card).toContainText(/Μη εισπραχθέντα υπόλοιπα:\s300,00\s€/);
  expect(errors, 'page errors').toEqual([]);
});
