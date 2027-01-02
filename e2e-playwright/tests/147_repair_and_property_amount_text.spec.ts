/**
 * A REPAIR'S COSTS AND A PROPERTY'S RENT READ «1.200» AS ONE THOUSAND TWO HUNDRED (order NUMBERBOX-4B).
 *
 * The repair form's «Εκτιμώμενο Κόστος» / «Πραγματικό Κόστος» and the property form's «Ενοίκιο»
 * were <input type="number">: the browser rewrote what the landlord typed before the form read it.
 * «1.200» was stored as 1,20 € (the browser's number 1.2) and «1.200,50» as 1,2005 (the browser
 * dropped the comma). They are text boxes now, read as the app's other amount boxes read a typed
 * amount: «1.200» is 1.200,00 €, and a text that is not an amount is refused with «Μη έγκυρη μορφή»,
 * nothing sent.
 *
 *   147.1  at 1280 · 147.2 at 390, each:
 *     a new repair's «Εκτιμώμενο Κόστος» typed «1.200» key by key → stored 1200, and the repairs
 *     list reads «1.200,00 €»; «1.2.3,45» → «Μη έγκυρη μορφή» under the box, no request, nothing
 *     stored; the property's «Ενοίκιο» typed «1.200,50» → stored 1200.5, the card reads «1.200,50 €».
 * On the code before the order: 1.2 is stored for «1.200» (and 1.2005 for «1.200,50»).
 *
 * A building and a property of its own in the TEST organisation (ΤΒ-147-*), seeded straight into
 * the database and removed before and after. Synthetic data only.
 */
import { expect, Page, request, test } from '@playwright/test';
import { ensureSeed, SeedHandles } from './lib/api';
import { signIn } from './lib/ledger';
import { mongoExec, readBuilding } from './lib/mongoExec';

const INVALID = 'Μη έγκυρη μορφή';
const F = {
  building: 'ΤΒ-147-ΚΤΙΡΙΟ',
  property: 'ΤΒ-147-ΔΙΑΜΕΡΙΣΜΑ'
};
const enc = encodeURIComponent;

let seed: SeedHandles;
let ids: { pid: string; bid: string };

test.describe.configure({ timeout: 4 * 60_000 });

const removeFixtures = () =>
  mongoExec(`
    db.buildings.deleteMany({realmId: "${seed.realmId}", name: "${F.building}"});
    db.properties.deleteMany({realmId: "${seed.realmId}", name: "${F.property}"});
  `);

test.beforeAll(async () => {
  const api = await request.newContext();
  seed = await ensureSeed(api);
  await api.dispose();
  removeFixtures();
  const out = mongoExec(`
    var pid = ObjectId();
    var bid = ObjectId();
    var address = {street1: "ΟΔΟΣ ΑΛΦΑ 1", city: "ΑΘΗΝΑ", zipCode: "10000"};
    db.properties.insertOne({_id: pid, realmId: "${seed.realmId}", type: "apartment",
      name: "${F.property}", price: 500, address: address});
    db.buildings.insertOne({_id: bid, realmId: "${seed.realmId}", name: "${F.building}",
      atakPrefix: "999147", address: address,
      units: [{_id: ObjectId(), atakNumber: "99914700001", propertyId: pid.str, floor: 1,
        surface: 80, generalThousandths: 1000, heatingThousandths: 1000,
        elevatorThousandths: 1000, rightType: "full", isManaged: true,
        occupancyType: "vacant", parkingAssignedTo: [], monthlyCharges: [],
        owners: [{type: "external", percentage: 100, name: "ΔΟΚΙΜΗ ΑΛΦΑ", taxId: "999000047"}]}],
      repairs: [], expenses: [], contractors: [], ownerMonthlyExpenses: [], sharedMeters: [],
      __v: 0});
    print(JSON.stringify({pid: pid.str, bid: bid.str}));
  `);
  ids = JSON.parse(out || 'null');
  expect(ids?.bid, 'the fixtures are seeded').toBeTruthy();
});

test.afterAll(() => {
  if (seed) removeFixtures();
});

const storedRepair = (title: string) =>
  (readBuilding(seed.realmId, F.building)?.repairs || []).find(
    (r: { title: string }) => r.title === title
  );
const storedPrice = () => {
  const out = mongoExec(
    `print(JSON.stringify(db.properties.findOne({_id: ObjectId("${ids.pid}")}).price));`
  );
  return out === null ? null : Number(JSON.parse(out));
};

async function openNewRepair(page: Page, title: string) {
  await page.goto(`el/${enc(seed.realmName)}/buildings/${ids.bid}`);
  await page.locator('[data-cy=expensesTab]').click();
  await page
    .getByRole('button', { name: 'Προσθήκη Επισκευής' })
    .first()
    .click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  await dialog.locator('#title').fill(title);
  return dialog.locator('#estimatedCost');
}

for (const [n, width] of [
  ['147.1', 1280],
  ['147.2', 390]
] as const) {
  test(`${n} — at ${width} px: a repair's cost «1.200» is stored 1200, «1.2.3,45» is refused with «${INVALID}»; a rent «1.200,50» is stored 1200.5`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
    const errors: string[] = [];
    page.on('pageerror', (e) => {
      if (!/Minified React error #(418|423|425)/.test(e.message))
        errors.push(e.message);
    });
    const writes: string[] = [];
    page.on('request', (r) => {
      if (
        ['POST', 'PATCH'].includes(r.method()) &&
        /\/api\/v2\/(buildings\/[^/]+\/repairs|properties\/)/.test(r.url())
      )
        writes.push(`${r.method()} ${r.postData() || ''}`);
    });
    await signIn(page);

    // «1.200», key by key, as he types it
    const title = `ΤΒ-147-${width}`;
    let box = await openNewRepair(page, title);
    await box.pressSequentially('1.200');
    await expect(box).toHaveValue('1.200');
    const added = page.waitForResponse(
      (r) => r.request().method() === 'POST' && /\/repairs$/.test(r.url())
    );
    await page.locator('[data-cy=submitRepair]').click();
    expect((await added).status(), 'the repair saved').toBe(200);
    await expect
      .poll(() => storedRepair(title)?.estimatedCost, { timeout: 30_000 })
      .toBe(1200);
    await expect(page.locator('[role=dialog]')).toBeHidden();
    const row = page.locator('tr', { hasText: title });
    await expect(row).toHaveCount(1);
    await expect(row.locator('td').nth(4)).toHaveText('1.200,00 €');

    // «1.2.3,45»: refused, nothing sent, nothing stored, what he typed still in the box
    writes.length = 0;
    const refusedTitle = `ΤΒ-147-${width}-ΑΡΝΗΣΗ`;
    box = await openNewRepair(page, refusedTitle);
    await box.pressSequentially('1.2.3,45');
    // soft: on the code before the order the browser has already rewritten it («1.2345»)
    await expect.soft(box).toHaveValue('1.2.3,45');
    await page.locator('[data-cy=submitRepair]').click();
    await expect(box.locator('xpath=following-sibling::p[1]')).toHaveText(
      INVALID
    );
    await expect(box).toHaveValue('1.2.3,45');
    expect(writes, 'no request for a refused text').toEqual([]);
    expect(storedRepair(refusedTitle), 'nothing stored').toBeUndefined();
    await page.keyboard.press('Escape');
    await expect(page.locator('[role=dialog]')).toBeHidden();

    // the property's rent «1.200,50»
    mongoExec(
      `db.properties.updateOne({_id: ObjectId("${ids.pid}")}, {$set: {price: 500}});`
    );
    await page.goto(`el/${enc(seed.realmName)}/properties/${ids.pid}`);
    const rent = page.locator('#rent');
    await expect(rent).toHaveValue('500', { timeout: 60_000 });
    await rent.fill('');
    await rent.pressSequentially('1.200,50');
    // soft: on the code before the order the browser has already dropped the comma («1.20050»)
    await expect.soft(rent).toHaveValue('1.200,50');
    const saved = page.waitForResponse(
      (r) =>
        r.request().method() === 'PATCH' &&
        r.url().includes(`/properties/${ids.pid}`)
    );
    await page.locator('[data-cy=submit]').click();
    expect((await saved).status(), 'the property saved').toBe(200);
    await expect.poll(storedPrice, { timeout: 30_000 }).toBe(1200.5);
    await expect(page.getByText('1.200,50 €', { exact: true })).toHaveCount(1);
    await expect(rent).toHaveValue('1200,5');
    expect(errors, 'page errors').toEqual([]);
  });
}
