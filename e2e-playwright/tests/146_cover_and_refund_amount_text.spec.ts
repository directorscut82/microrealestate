/**
 * «ΚΑΤΑΒΟΛΗ ΚΑΛΥΨΗΣ» AND THE DEPOSIT REFUND READ «1.200» AS ONE THOUSAND TWO HUNDRED (order NUMBERBOX-4A).
 *
 * Both amount boxes were <input type="number">: the browser rewrote what the landlord typed
 * before the window read it. «1.200» was recorded as 1,20 € — a building's coverage payment
 * (which no screen can take back) and the deposit refund of a termination alike. The boxes are
 * text boxes now, read as the app's other amount boxes read a typed amount: «1.200» is
 * 1.200,00 €, and a text that is not an amount is refused with «Μη έγκυρη μορφή», nothing sent.
 *
 *   146a / 146b  at 1280 / 390: the building's «Καταβολή κάλυψης», «1.200» typed key by key →
 *                  stored 1200, and the building's card says «Έξοδα 1.200,00 € / 5.000,00 €»;
 *                  then «1.2.3,45», and «1.20 0,55» (a stray space) → «Μη έγκυρη μορφή», no
 *                  request, nothing more stored.
 *   146c / 146d  at 1280 / 390: «Τερματισμός μίσθωσης» with a deposit of 2.000 €, the refund
 *                  «1.200» → the lease ends with a refund of 1200 stored; on a second tenant
 *                  «1.2.3,45», and «1.200,550» (a third decimal digit) → «Μη έγκυρη μορφή», no
 *                  request, the lease runs.
 * On the code before the order: 1.2 is stored for «1.200», in both windows.
 *
 * Fixtures of its own in the TEST organisation (a building ΤΒ-146-ΚΤΙΡΙΟ with 5.000 € of
 * vacant-unit expenses this month, seeded through mongo; four tenants ΤΒ-146-ΑΛΦΑ … -ΔΕΛΤΑ),
 * removed before and after. Synthetic data only.
 */
import { expect, Page, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec, readTenant } from './lib/mongoExec';
import { typeInto } from './lib/typing';

const CURRENT = monthRef(0);
const INVALID = 'Μη έγκυρη μορφή';
const BID = 'aa0000000000000000000146';
const P1 = 'aa0000000000000000014601';
const EX = 'aa00000000000000000146e1';
const B_NAME = 'ΤΒ-146-ΚΤΙΡΙΟ';
const TENANTS = [
  { tenant: 'ΤΒ-146-ΑΛΦΑ', property: 'ΤΒ-146-Διαμέρισμα-1', afm: '99900001' },
  { tenant: 'ΤΒ-146-ΒΗΤΑ', property: 'ΤΒ-146-Διαμέρισμα-2', afm: '99900002' },
  { tenant: 'ΤΒ-146-ΓΑΜΑ', property: 'ΤΒ-146-Διαμέρισμα-3', afm: '99900003' },
  { tenant: 'ΤΒ-146-ΔΕΛΤΑ', property: 'ΤΒ-146-Διαμέρισμα-4', afm: '99900005' }
];
const FIXTURES = {
  tenants: TENANTS.map((t) => t.tenant),
  properties: TENANTS.map((t) => t.property)
};

let seed: LeaseSeed;
const tenants: LedgerTenant[] = [];

test.describe.configure({ timeout: 4 * 60_000 });

function seedBuilding() {
  mongoExec(`
    db.buildings.deleteOne({_id: ObjectId("${BID}")});
    db.buildings.insertOne({
      _id: ObjectId("${BID}"),
      realmId: "${seed.realmId}",
      name: "${B_NAME}",
      atakPrefix: "TB146",
      address: { street1: "ΟΔΟΣ ΑΛΦΑ 1", city: "ΔΟΚΙΜΑΙ", zipCode: "00000" },
      units: [
        { _id: ObjectId(), atakNumber: "TB146-U1", isManaged: true, occupancyType: "vacant", propertyId: "${P1}", generalThousandths: 1000, heatingThousandths: 0, elevatorThousandths: 0, surface: 50, monthlyCharges: [] }
      ],
      expenses: [
        { _id: ObjectId("${EX}"), name: "ΤΒ-146-ΚΑΘΑΡΙΟΤΗΤΑ", type: "cleaning", amount: 5000, allocationMethod: "single_unit", isRecurring: false, startTerm: ${CURRENT.term}, endTerm: ${CURRENT.term}, customAllocations: [{ propertyId: "${P1}", value: 5000 }], chargeOwnerWhenVacant: false }
      ],
      contractors: [], repairs: [], ownerMonthlyExpenses: [], uncollectedPayments: [],
      createdDate: new Date(), updatedDate: new Date(), __v: 0
    });
    print("seeded");
  `);
}
const coverStored = (): number[] =>
  JSON.parse(
    mongoExec(`
      var b = db.buildings.findOne({_id: ObjectId("${BID}")});
      print(JSON.stringify(((b && b.uncollectedPayments) || []).map(function (p) { return p.amount; })));
    `) || '[]'
  );
const clearCover = () =>
  mongoExec(
    `db.buildings.updateOne({_id: ObjectId("${BID}")}, {$set: {uncollectedPayments: []}}); print("cleared");`
  );

test.beforeAll(async () => {
  test.setTimeout(3 * 60_000);
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  for (const t of TENANTS) {
    const created = await createLedgerTenant(api, seed, {
      tenantName: t.tenant,
      propertyName: t.property,
      afmFirst8: t.afm,
      rent: 500,
      monthsBack: 0
    });
    mongoExec(
      `db.occupants.updateOne({_id: ObjectId("${created.tenantId}")}, {$set: {guaranty: 2000}}); print("ok");`
    );
    tenants.push(created);
  }
  await api.dispose();
  seedBuilding();
});

test.afterAll(async () => {
  mongoExec(
    `db.buildings.deleteOne({_id: ObjectId("${BID}")}); print("cleaned");`
  );
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

function watch(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => {
    if (!/Minified React error #(418|423|425)/.test(e.message))
      errors.push(e.message);
  });
  const sent: string[] = [];
  page.on('request', (r) => {
    if (
      (r.method() === 'POST' && r.url().includes('/uncollected-payment')) ||
      (r.method() === 'PATCH' && /\/api\/v2\/tenants\//.test(r.url()))
    )
      sent.push(r.postData() || '');
  });
  return { errors, sent };
}

async function openCover(page: Page) {
  await page.goto(`el/${encodeURIComponent(seed.realmName)}/buildings/${BID}`);
  await page
    .getByRole('button', { name: 'Καταβολή κάλυψης', exact: true })
    .click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  // the amount is the window's first box (the date is a button, the reference comes after)
  return { dialog, box: dialog.locator('input').first() };
}

for (const [n, width] of [
  ['146a', 1280],
  ['146b', 390]
] as const) {
  test(`${n} — at ${width} px, «Καταβολή κάλυψης»: «1.200» is recorded as 1.200,00 €, «1.2.3,45» and «1.20 0,55» are refused with «${INVALID}»`, async ({
    page
  }) => {
    test.skip(
      !serverAndBrowserAgreeOnTheMonth(),
      'the server and the browser are in different months (the first hours of a month)'
    );
    await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
    const { errors, sent } = watch(page);
    clearCover();
    try {
      await signIn(page);

      // «1.200», key by key, as he types it
      let { dialog, box } = await openCover(page);
      await typeInto(box, '1.200');
      const saved = page.waitForResponse(
        (r) =>
          r.request().method() === 'POST' &&
          r.url().includes('/uncollected-payment')
      );
      await dialog
        .getByRole('button', { name: 'Εκτέλεση', exact: true })
        .click();
      expect([200, 201], 'the payment saved').toContain((await saved).status());
      expect(JSON.parse(sent[0]).amount, 'the amount sent').toBe(1200);
      await expect.poll(coverStored, { timeout: 30_000 }).toEqual([1200]);
      await expect(dialog).toBeHidden();
      await page.reload();
      const card = page
        .locator('div.p-5')
        .filter({ hasText: 'Ακάλυπτα έξοδα' })
        .last();
      await expect(card).toContainText(/1\.200,00\s€\s\/\s5\.000,00\s€/, {
        timeout: 60_000
      });
      await expect(card).toContainText(
        /Μη εισπραχθέντα υπόλοιπα:\s3\.800,00\s€/
      );

      // «1.2.3,45»: refused, nothing sent, nothing stored, what he typed still in the box
      sent.length = 0;
      ({ dialog, box } = await openCover(page));
      await typeInto(box, '1.2.3,45');
      await dialog
        .getByRole('button', { name: 'Εκτέλεση', exact: true })
        .click();
      await expect(dialog.locator('p.text-destructive')).toHaveText(INVALID);
      await expect(box).toHaveValue('1.2.3,45');
      expect(sent, 'no request for a refused text').toEqual([]);
      expect(coverStored(), 'nothing more stored').toEqual([1200]);

      // «1.20 0,55» pasted (a stray space): refused as well, in a window opened again
      ({ dialog, box } = await openCover(page));
      await typeInto(box, '1.20 0,55');
      await dialog
        .getByRole('button', { name: 'Εκτέλεση', exact: true })
        .click();
      await expect(dialog.locator('p.text-destructive')).toHaveText(INVALID);
      expect(sent, 'no request for a stray space').toEqual([]);
      expect(coverStored(), 'nothing more stored').toEqual([1200]);
      expect(errors, 'page errors').toEqual([]);
    } finally {
      clearCover();
    }
  });
}

async function openTerminate(page: Page, t: LedgerTenant) {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/tenants/${t.tenantId}`
  );
  await page.getByRole('button', { name: 'Τερματισμός' }).first().click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  const now = new Date();
  const pad = (x: number) => String(x).padStart(2, '0');
  await dialog
    .locator('#terminationDate')
    .fill(
      `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
    );
  return { dialog, box: dialog.locator('#guarantyPayback') };
}

for (const [n, width, i] of [
  ['146c', 1280, 0],
  ['146d', 390, 2]
] as const) {
  test(`${n} — at ${width} px, «Τερματισμός μίσθωσης»: a refund typed «1.200» is stored as 1200, «1.2.3,45» and «1.200,550» are refused with «${INVALID}»`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
    const { errors, sent } = watch(page);
    const [ended, kept] = [tenants[i], tenants[i + 1]];
    await signIn(page);

    // «1.200» on a deposit of 2.000 €: the window says 800,00 € still held, 1200 is stored
    let { dialog, box } = await openTerminate(page, ended);
    await typeInto(box, '1.200');
    await expect
      .soft(dialog.getByText(/^Παρακρατούμενη εγγύηση: 800,00\s€\./))
      .toBeVisible();
    const saved = page.waitForResponse(
      (r) =>
        r.request().method() === 'PATCH' &&
        r.url().includes(`/tenants/${ended.tenantId}`)
    );
    await dialog
      .getByRole('button', { name: 'Τερματισμός', exact: true })
      .click();
    expect((await saved).status(), 'the lease terminated').toBe(200);
    expect(JSON.parse(sent[0]).guarantyPayback, 'the refund sent').toBe(1200);
    await expect
      .poll(() => readTenant(seed.realmId, ended.tenantName)?.guarantyPayback, {
        timeout: 30_000
      })
      .toBe(1200);

    // «1.2.3,45» on another tenant: refused under the box, no request, the lease runs
    sent.length = 0;
    ({ dialog, box } = await openTerminate(page, kept));
    await typeInto(box, '1.2.3,45');
    await dialog
      .getByRole('button', { name: 'Τερματισμός', exact: true })
      .click();
    await expect(dialog.locator('p.text-destructive')).toHaveText(INVALID);
    await expect(box).toHaveValue('1.2.3,45');
    expect(sent, 'no request for a refused text').toEqual([]);
    expect(
      readTenant(seed.realmId, kept.tenantName)?.terminationDate
    ).toBeFalsy();

    // «1.200,550» (a third decimal digit): refused as well, in a window opened again
    ({ dialog, box } = await openTerminate(page, kept));
    await typeInto(box, '1.200,550');
    await dialog
      .getByRole('button', { name: 'Τερματισμός', exact: true })
      .click();
    await expect(dialog.locator('p.text-destructive')).toHaveText(INVALID);
    expect(sent, 'no request for a third decimal digit').toEqual([]);
    expect(
      readTenant(seed.realmId, kept.tenantName)?.terminationDate
    ).toBeFalsy();
    expect(errors, 'page errors').toEqual([]);
  });
}
