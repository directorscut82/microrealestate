/**
 * «ΤΕΡΜΑΤΙΣΜΟΣ» ENDS AN EXPENSE AFTER WHAT IS RECORDED (order ENDEXP, 26/12/2026).
 *   B4   a variable expense with 90 € typed for this month: the dialog says it stops from NEXT
 *        month and why («Ο <μήνας> έχει ήδη καταχώρηση…»); after the ending the end month is
 *        this month, every unit row, owner row and rent is exactly as before, and this month's
 *        panel still shows the box with 90 (it used to stop last month and leave the panel)
 *   NONE a variable expense with nothing recorded: today's two lines, and it stops this month
 *
 * Set-up: one building, flats of 400 / 350 / 250‰, the third empty (its owner pays). Every
 * fixture is named TB-115-…, synthetic (9990000xx tax numbers, ΟΔΟΣ ΑΛΦΑ / ΒΗΤΑ), removed
 * before and after the run.
 */
import {
  APIRequestContext,
  expect,
  Page,
  request,
  test
} from '@playwright/test';
import { ensureSeedLease, LeaseSeed, makeValidGreekAFM } from './lib/api';
import {
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  openBuildingMonth,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const mongo = (js: string) => String(mongoExec(js) ?? '');
const CURRENT = monthRef(0);
const LAST = monthRef(-1);
const NEXT = monthRef(1);

const NAME = {
  building: 'TB-115-ΟΔΟΣ ΓΑΜΑ 8',
  tenantA: 'TB-115-Ενοικιαστής-Α',
  tenantB: 'TB-115-Ενοικιαστής-Β',
  owner: 'TB-115-Ιδιοκτήτης',
  flats: ['TB-115-Δ1', 'TB-115-Δ2', 'TB-115-Δ3'],
  typed: 'TB-115-Κήπος',
  none: 'TB-115-Νερό'
};
const OWNER_TAX_ID = makeValidGreekAFM('99900036');
const ACCUSATIVE = [
  'Ιανουάριο',
  'Φεβρουάριο',
  'Μάρτιο',
  'Απρίλιο',
  'Μάιο',
  'Ιούνιο',
  'Ιούλιο',
  'Αύγουστο',
  'Σεπτέμβριο',
  'Οκτώβριο',
  'Νοέμβριο',
  'Δεκέμβριο'
];
const NOMINATIVE = [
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
const TODAY_TITLE = 'Τερματισμός από τον τρέχοντα μήνα';
const TODAY_HELPER =
  'Διατηρεί τις ιστορικές χρεώσεις. Σταματά να ισχύει από αυτόν τον μήνα.';

test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

let seed: LeaseSeed;
let tenants: { a: LedgerTenant; b: LedgerTenant };
let vacantId = '';
let buildingId = '';
const expenseOf: Record<'typed' | 'none', string> = { typed: '', none: '' };

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});

/** Everything stored the ending may not touch: the building's unit rows and owner rows, and both tenants' rents. */
function recorded(): string {
  const out = mongo(`
    var b = db.buildings.findOne({_id: ObjectId('${buildingId}')});
    var rows = (b.units || []).map(function (u) { return u.monthlyCharges || []; });
    var rents = ['${tenants.a.tenantId}', '${tenants.b.tenantId}'].map(function (id) {
      return (db.occupants.findOne({_id: ObjectId(id)}).rents || []);
    });
    print(JSON.stringify({ rows: rows, owner: b.ownerMonthlyExpenses || [], rents: rents }));
  `);
  return out.trim().split('\n').pop() || '';
}
async function endTermOf(api: APIRequestContext, kind: 'typed' | 'none') {
  const r = await api.get(`${GATEWAY}/api/v2/buildings/${buildingId}`, {
    headers: auth()
  });
  expect(r.status()).toBe(200);
  const e = ((await r.json()).expenses as Array<any>).find(
    (x) => x._id === expenseOf[kind]
  );
  return e?.endTerm ?? null;
}
async function ownerPage(api: APIRequestContext): Promise<string> {
  const r = await api.get(
    `${GATEWAY}/api/v2/owners/${encodeURIComponent(
      `n:${NAME.owner.toLowerCase()}|${OWNER_TAX_ID}`
    )}`,
    { headers: auth() }
  );
  expect(r.status(), 'the owner’s page').toBe(200);
  return JSON.stringify((await r.json()).charges || []);
}
/** «Διαγραφή» on the expense's row: the dialog, once the server has said which month. */
async function openDelete(page: Page, name: string) {
  const row = page
    .locator('tbody tr')
    .filter({ has: page.locator('td', { hasText: name }) })
    .first();
  const told = page.waitForResponse(
    (r) => /\/expenses\/[^/]+\/ending$/.test(r.url()),
    { timeout: 30_000 }
  );
  await row.getByRole('button', { name: 'Διαγραφή' }).click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible();
  await told.catch(() => null);
  const first = dialog.locator('button[type=button]').first();
  await expect(first).toBeEnabled({ timeout: 30_000 });
  return first;
}

async function removeFixtures(api: APIRequestContext) {
  await removeLedgerFixtures(api, seed, {
    tenants: [NAME.tenantA, NAME.tenantB],
    buildings: [NAME.building],
    properties: NAME.flats
  });
}

test.beforeAll(async () => {
  test.setTimeout(6 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: server and browser disagree.'
  );
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeFixtures(api);
  const tenant = (tenantName: string, propertyName: string, afm: string) =>
    createLedgerTenant(api, seed, {
      tenantName,
      propertyName,
      afmFirst8: afm,
      rent: 300,
      monthsBack: 1
    });
  tenants = {
    a: await tenant(NAME.tenantA, NAME.flats[0], '99900038'),
    b: await tenant(NAME.tenantB, NAME.flats[1], '99900039')
  };
  const vacant = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: auth(),
    data: {
      name: NAME.flats[2],
      type: 'apartment',
      price: 300,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 8', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201]).toContain(vacant.status());
  vacantId = (await vacant.json())._id;
  const b = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: auth(),
    data: {
      name: NAME.building,
      atakPrefix: '999115',
      address: { street1: 'ΟΔΟΣ ΒΗΤΑ 8', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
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
          atakNumber: `99911500${i + 1}`,
          isManaged: true,
          occupancyType: 'rented',
          propertyId,
          generalThousandths: th,
          heatingThousandths: th,
          elevatorThousandths: th,
          surface: 50,
          floor: i + 1,
          owners: [
            {
              type: 'external',
              name: NAME.owner,
              percentage: 100,
              taxId: OWNER_TAX_ID
            }
          ]
        }
      }
    );
    expect([200, 201], await u.text()).toContain(u.status());
  }
  for (const kind of ['typed', 'none'] as const) {
    const e = await api.post(
      `${GATEWAY}/api/v2/buildings/${buildingId}/expenses`,
      {
        headers: auth(),
        data: {
          name: NAME[kind],
          type: kind === 'typed' ? 'garden' : 'water_common',
          amount: 0,
          isVariable: true,
          allocationMethod: 'equal',
          isRecurring: true,
          startTerm: LAST.term,
          chargeOwnerWhenVacant: true
        }
      }
    );
    expect([200, 201], await e.text()).toContain(e.status());
    expenseOf[kind] = (
      (await e.json()).expenses as Array<{ _id: string; name: string }>
    ).find((y) => y.name === NAME[kind])!._id;
  }
  const typed = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/monthly-statement`,
    {
      headers: auth(),
      data: {
        term: CURRENT.term,
        expenses: [{ expenseId: expenseOf.typed, amount: 90 }]
      }
    }
  );
  expect(typed.status(), await typed.text()).toBe(200);
  await api.dispose();
});

test.afterAll(async () => {
  if (seed) {
    const api = await request.newContext();
    await removeFixtures(api);
    await api.dispose();
  }
});

test('B4: 90 € typed this month — the dialog names next month; after the ending nothing recorded changed and this month’s box still holds 90', async ({
  page
}) => {
  const api = await request.newContext();
  const before = recorded();
  expect(before, 'the 30 € shares of this month').toContain('"amount":30');
  const ownerBefore = await ownerPage(api);
  await signIn(page);
  await openBuildingMonth(page, seed.realmName, buildingId, CURRENT);
  const first = await openDelete(page, NAME.typed);
  await expect(first.locator('span').first()).toHaveText(
    `Τερματισμός από τον ${ACCUSATIVE[NEXT.month - 1]} ${NEXT.year}`
  );
  await expect(first.locator('span').nth(1)).toHaveText(
    `Ο ${NOMINATIVE[CURRENT.month - 1]} ${CURRENT.year} έχει ήδη καταχώρηση και μένει όπως είναι. Για να αφαιρέσετε και τη χρέωσή του, αδειάστε πρώτα το ποσό του ή διαγράψτε τον λογαριασμό του στη «Μηνιαία Καταχώρηση».`
  );
  await page.screenshot({
    path: test.info().outputPath('dialog-recorded.png')
  });
  const answered = page.waitForResponse(
    (r) =>
      r.url().includes(`/expenses/${expenseOf.typed}?mode=soft`) &&
      r.request().method() === 'DELETE',
    { timeout: 60_000 }
  );
  await first.click();
  expect((await answered).status()).toBe(200);
  expect(await endTermOf(api, 'typed'), 'it ends with this month').toBe(
    CURRENT.term
  );
  expect(recorded(), 'unit rows, owner rows, rents: as before').toBe(before);
  expect(await ownerPage(api), 'the owner’s page: as before').toBe(ownerBefore);
  // this month's panel: the box is still there, with its 90
  await openBuildingMonth(page, seed.realmName, buildingId, CURRENT);
  const box = page
    .locator('[data-cy=tenantExpenseRow]')
    .filter({ hasText: NAME.typed })
    .locator('input');
  await expect(box).toHaveValue(/^90([,.]0+)?$/, { timeout: 30_000 });
  await api.dispose();
});

test('nothing recorded: today’s two lines, and it stops this month', async ({
  page
}) => {
  const api = await request.newContext();
  await signIn(page);
  await openBuildingMonth(page, seed.realmName, buildingId, CURRENT);
  const first = await openDelete(page, NAME.none);
  await expect(first.locator('span').first()).toHaveText(TODAY_TITLE);
  await expect(first.locator('span').nth(1)).toHaveText(TODAY_HELPER);
  const answered = page.waitForResponse(
    (r) =>
      r.url().includes(`/expenses/${expenseOf.none}?mode=soft`) &&
      r.request().method() === 'DELETE',
    { timeout: 60_000 }
  );
  await first.click();
  expect((await answered).status()).toBe(200);
  expect(await endTermOf(api, 'none')).toBe(LAST.term);
  await api.dispose();
});
