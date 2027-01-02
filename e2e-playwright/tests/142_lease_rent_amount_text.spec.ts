/**
 * THE LEASE FORM READS «1.200» AS ONE THOUSAND TWO HUNDRED (order NUMBERBOX-L).
 *
 * The tenant page's «Μίσθωση» tab: «Ενοίκιο», «Εγγύηση», the refund of a terminated lease and a
 * recurring expense's «Ποσό» were <input type="number">, and the browser rewrote what the
 * landlord typed: «1.200» typed as the rent was saved as a rent of 1,20 € for every month (and
 * «1.200,50» as 1,2005). They are text boxes now, read as the app's other amount boxes read a
 * typed amount.
 *
 *   142.1  at 1280   142.2  at 390 (a phone)
 * Each: the lease opened and saved untouched → the stored figures unchanged (a deposit of
 * three decimals and an expense with cents included); «1.200» typed in «Ενοίκιο» and saved →
 * the stored rent is 1200 and the box shows «1200» (at 1280 the lease card «1.200,00 €» too);
 * «1.2.3,45» → «Μη έγκυρη μορφή» under «Ενοίκιο», no request, the stored rent unchanged.
 * On the code before the order: 1.2 is stored for «1.200».
 *
 * A lease, a property and a tenant of its own in the TEST organisation (ΤΒ-142-ΑΛΦΑ), put into
 * the database directly and removed before and after. Synthetic data only.
 */
import { expect, Page, request, test } from '@playwright/test';
import { ensureSeed, makeValidGreekAFM, SeedHandles } from './lib/api';
import { signIn } from './lib/ledger';
import { mongoExec, readTenant } from './lib/mongoExec';

const F = {
  tenant: 'ΤΒ-142-ΑΛΦΑ',
  property: 'ΤΒ-142-Διαμέρισμα',
  lease: 'ΤΒ-142-Μίσθωση',
  afm: makeValidGreekAFM('99900043')
};
const STORED = { rent: 500, guaranty: 1000.125, expense: 30.25 };
const INVALID = 'Μη έγκυρη μορφή';

let seed: SeedHandles;
let tenantId: string;

test.describe.configure({ timeout: 4 * 60_000 });

const js = (v: unknown) => JSON.stringify(v);
function removeFixtures() {
  const out = mongoExec(`
    var realmId = ${js(seed.realmId)};
    var n = db.occupants.deleteMany({ realmId: realmId, name: ${js(F.tenant)} }).deletedCount
      + db.properties.deleteMany({ realmId: realmId, name: ${js(F.property)} }).deletedCount
      + db.leases.deleteMany({ realmId: realmId, name: ${js(F.lease)} }).deletedCount;
    print(n);
  `);
  expect(out, 'the lab’s mongo (lab spec) is needed').not.toBeNull();
}
// A monthly lease of twelve months from the first of this month (UTC midnights, as the api
// stores dates), one apartment, no payment.
function seedFixtures(): string {
  const now = new Date();
  const begin = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1));
  const end = new Date(Date.UTC(now.getFullYear(), now.getMonth() + 12, 0));
  const out = mongoExec(`
    var realmId = ${js(seed.realmId)};
    var begin = new Date(${js(begin.toISOString())});
    var end = new Date(${js(end.toISOString())});
    var lid = new ObjectId(), pid = new ObjectId(), tid = new ObjectId();
    db.leases.insertOne({ _id: lid, realmId: realmId, name: ${js(F.lease)}, numberOfTerms: 12,
      timeRange: 'months', active: true, stepperMode: false, __v: 0 });
    var property = { realmId: realmId, type: 'apartment', name: ${js(F.property)}, surface: 50,
      price: ${STORED.rent}, address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' },
      altAtakNumbers: [], energyCertificate: { expiryNoticesSent: [] }, __v: 0 };
    db.properties.insertOne(Object.assign({ _id: pid }, property));
    db.occupants.insertOne({ _id: tid, realmId: realmId, name: ${js(F.tenant)},
      firstName: 'ΔΟΚΙΜΗ', lastName: 'ΑΛΦΑ', taxId: ${js(F.afm)}, isCompany: false,
      manager: ${js(F.tenant)}, contacts: [{ contact: ${js(F.tenant)}, phone: '', phone1: '6900000000', phone2: '', email: '' }],
      reference: 'TB142', leaseId: lid.str, beginDate: begin, endDate: end, frequency: 'months',
      properties: [{ propertyId: pid.str, property: Object.assign({ _id: pid.str }, property),
        rent: ${STORED.rent}, entryDate: begin, exitDate: end,
        expenses: [{ title: 'ΚΟΙΝΟΧΡΗΣΤΑ', amount: ${STORED.expense}, beginDate: begin, endDate: end }] }],
      rents: [], stepperMode: false, archived: false, coTenants: [], leaseHistory: [],
      contract: '', discount: 0, guaranty: ${STORED.guaranty}, vatRatio: 0, __v: 0 });
    print(tid.str);
  `);
  const id = (out || '').match(/[a-f0-9]{24}/)?.[0];
  expect(id, 'the tenant seeded').toBeTruthy();
  return id as string;
}
const stored = () => {
  const t = readTenant(seed.realmId, F.tenant);
  return {
    rent: Number(t?.properties?.[0]?.rent),
    guaranty: Number(t?.guaranty),
    expense: Number(t?.properties?.[0]?.expenses?.[0]?.amount)
  };
};

test.beforeAll(async () => {
  const api = await request.newContext();
  seed = await ensureSeed(api);
  await api.dispose();
});
test.beforeEach(() => {
  removeFixtures();
  tenantId = seedFixtures();
});
test.afterAll(() => {
  if (seed) removeFixtures();
});

async function openLease(page: Page) {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/tenants/${tenantId}`
  );
  await page.waitForLoadState('networkidle');
  await page.getByRole('tab', { name: 'Μίσθωση' }).click();
  await page.getByRole('button', { name: 'Επεξεργασία' }).first().click();
  await page.getByRole('button', { name: 'Συνέχεια', exact: true }).click();
  // on a phone the question is a drawer that slides away: the form is reached once it is gone
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const rent = page.locator('[id="properties.0.rent"]');
  await expect(rent).toBeEnabled({ timeout: 60_000 });
  return rent;
}
async function saveLease(page: Page) {
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === 'PATCH' &&
      r.url().includes(`/tenants/${tenantId}`)
  );
  await page.getByRole('tabpanel').locator('[data-cy="submit"]').click();
  expect((await saved).status(), 'the lease saved').toBe(200);
}

for (const [n, width] of [
  ['142.1', 1280],
  ['142.2', 390]
] as const) {
  test(`${n} — at ${width} px: untouched the stored figures stay, «1.200» is stored as 1200, «1.2.3,45» is refused with «${INVALID}»`, async ({
    page
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => {
      if (!/Minified React error #(418|423|425)/.test(e.message))
        errors.push(e.message);
    });
    const patches: string[] = [];
    page.on('request', (r) => {
      if (r.method() === 'PATCH' && r.url().includes('/tenants/'))
        patches.push(r.postData() || '');
    });
    await page.setViewportSize({ width, height: width < 640 ? 844 : 900 });
    await signIn(page);

    // opened and saved with nothing typed: the stored figures, exactly
    await openLease(page);
    await saveLease(page);
    await expect.poll(stored, { timeout: 30_000 }).toEqual(STORED);

    // «1.200», key by key, as he types it
    let rent = await openLease(page);
    await rent.fill('');
    await rent.pressSequentially('1.200');
    await saveLease(page);
    await expect.poll(() => stored().rent, { timeout: 30_000 }).toBe(1200);
    expect(stored().guaranty).toBe(STORED.guaranty);
    expect(stored().expense).toBe(STORED.expense);
    await expect(rent).toHaveValue('1200', { timeout: 30_000 });
    if (width >= 768)
      await expect(page.getByText(/^1\.200,00\s€$/).first()).toBeVisible();

    // «1.2.3,45»: refused under the box, nothing sent, the stored rent as it was
    patches.length = 0;
    rent = await openLease(page);
    await rent.fill('');
    await rent.pressSequentially('1.2.3,45');
    await page.getByRole('tabpanel').locator('[data-cy="submit"]').click();
    // the refusal is the form's own: once it shows, the save has stopped before any request
    await expect(rent.locator('xpath=following-sibling::p[1]')).toHaveText(
      INVALID
    );
    await expect(rent).toHaveValue('1.2.3,45');
    expect(patches, 'no request for a refused text').toEqual([]);
    expect(stored().rent, 'the stored rent unchanged').toBe(1200);
    expect(errors, 'page errors').toEqual([]);
  });
}
