/**
 * An expense re-divided among apartments: an owner's payment stays on HIS apartments (order OV3B).
 *
 * An owner-only amount of 100 a month is charged to apartment ΜΑ (owner A); A pays 50. The expense
 * is then charged ΜΒ 30 % (A's other apartment) and ΜΓ 70 % (owner C's). A's 50 used to be moved
 * onto ΜΓ, the largest share, whoever owned it: «Ιδιοκτήτες» showed C «50,00 € / 70,00 €» and A's
 * payment in C's «Ιστορικό πληρωμών»; and the payment lost its identity, so the same payment typed
 * again was recorded a second time. Now ΜΒ holds 30 of A's payment and the other 20 are A's credit
 * on ΜΑ: A «50,00 € / 30,00 € Εξοφλημένα», C «0,00 € / 70,00 € Οφειλές: 70,00 €», C's page lists
 * no payment, and A's payment sent again is recognised as already recorded.
 *
 * Built with the requests the screens send (the building, its apartments and owners, the
 * expense, the owner's payment, the expense edit), in the TEST organisation, in the current LOCAL
 * month. Self-cleaning: the fixtures (E2E-OV3B-…) are removed before and after the run.
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import { getAccessToken } from './lib/api';
import {
  monthRef,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const REALM_NAME = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';
const PREFIX = 'E2E-OV3B';
const A = {
  type: 'external',
  name: `${PREFIX}-ΑΛΦΑ`,
  taxId: '999000971',
  percentage: 100
};
const C = {
  type: 'external',
  name: `${PREFIX}-ΓΑΜΑ`,
  taxId: '999000973',
  percentage: 100
};
const D = {
  type: 'external',
  name: `${PREFIX}-ΔΕΛΤΑ`,
  taxId: '999000974',
  percentage: 100
};
const NOW = monthRef(0);
const TXN = 'E2EOV3BA00000001';
const ADDRESS = { street1: 'ΟΔΟΣ ΑΛΦΑ 97', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' };

const ownerKey = (o: { name: string; taxId: string }) =>
  `n:${o.name.trim().toLowerCase()}|${o.taxId}`;
const enc = encodeURIComponent;
const q = (s: string) => s.replace(/"/g, '\\"');

test.describe.configure({ mode: 'serial', timeout: 3 * 60_000 });

let api: APIRequestContext;
let token = '';
let realmId = '';
let buildingId = '';

const auth = () => ({
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
  organizationid: realmId
});

function removeFixtures() {
  mongoExec(`
    var r = db.realms.findOne({name: "${q(REALM_NAME)}"});
    if (r) {
      var rid = String(r._id.valueOf());
      db.buildings.deleteMany({realmId: rid, name: /^${PREFIX}-/});
      db.properties.deleteMany({realmId: rid, name: /^${PREFIX}-/});
    }
    print("cleaned");
  `);
}

async function must(method: 'post' | 'patch', path: string, data: unknown) {
  const r = await api[method](`${GATEWAY}/api/v2${path}`, {
    headers: auth(),
    data
  });
  expect(
    r.status(),
    `${method.toUpperCase()} ${path}: ${(await r.text()).slice(0, 300)}`
  ).toBeLessThan(300);
  return r.json();
}

// the owner's payment as the payment window sends it (the same txnId when it is sent again)
function payA() {
  const d = new Date();
  const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return api.post(`${GATEWAY}/api/v2/owners/${enc(ownerKey(A))}/payment`, {
    headers: auth(),
    data: {
      payment: {
        date,
        amount: 50,
        type: 'transfer',
        reference: `${PREFIX}-ΑΝΑΦ`,
        description: '',
        txnId: TXN
      }
    }
  });
}

async function ownersOfApi() {
  const r = await api.get(`${GATEWAY}/api/v2/owners`, { headers: auth() });
  expect(r.status(), 'GET the owners').toBe(200);
  const list = (await r.json()) as Array<{
    ownerKey: string;
    totalPaid: number;
    totalOutstanding: number;
  }>;
  const of = (o: { name: string; taxId: string }) =>
    list.find((x) => x.ownerKey === ownerKey(o));
  return { A: of(A), C: of(C) };
}

test.beforeAll(async () => {
  test.skip(mongoExec('print("ok")') === null, 'no way to clean the database');
  removeFixtures();
  api = await request.newContext();
  token = await getAccessToken(api);
  const realms = await api.get(`${GATEWAY}/api/v2/realms`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  expect(realms.status(), 'list the organisations').toBe(200);
  realmId = (
    (await realms.json()) as Array<{ _id: string; name: string }>
  ).find((r) => r.name === REALM_NAME)!._id;
  expect(realmId, 'the test organisation').toBeTruthy();

  buildingId = (
    await must('post', '/buildings', {
      name: `${PREFIX}-ΚΤΙΡΙΟ`,
      atakPrefix: '999970',
      address: ADDRESS
    })
  )._id;
  const unit = async (label: string, atak: string, owner: typeof A) => {
    const p = (
      await must('post', '/properties', {
        name: `${PREFIX}-${label}`,
        type: 'apartment',
        surface: 60,
        address: ADDRESS
      })
    )._id;
    await must('post', `/buildings/${buildingId}/units`, {
      atakNumber: atak,
      unitLabel: `${PREFIX}-${label}`,
      propertyId: p,
      occupancyType: 'vacant',
      isManaged: true,
      surface: 60,
      floor: 1,
      generalThousandths: 250,
      heatingThousandths: 250,
      elevatorThousandths: 250,
      owners: [owner]
    });
    return p as string;
  };
  const MA = await unit('ΜΑ', '999970000001', A);
  const MB = await unit('ΜΒ', '999970000002', A);
  const MG = await unit('ΜΓ', '999970000003', C);
  await unit('ΜΔ', '999970000004', D);
  const name = `${PREFIX}-ΔΑΠΑΝΗ`;
  const b = await must('post', `/buildings/${buildingId}/expenses`, {
    name,
    type: 'cleaning',
    amount: 0,
    ownerAmount: 100,
    trackOwnerExpense: true,
    isRecurring: true,
    allocationMethod: 'single_unit',
    customAllocations: [{ propertyId: MA, value: 1 }],
    startTerm: NOW.term
  });
  const expenseId = (b.expenses as Array<{ _id: string; name: string }>).find(
    (e) => e.name === name
  )!._id;
  const first = await payA();
  expect(first.status(), 'A pays 50').toBe(200);
  expect((await first.json()).allocatedTotal).toBe(50);
  await must('patch', `/buildings/${buildingId}/expenses/${expenseId}`, {
    allocationMethod: 'custom_percentage',
    customAllocations: [
      { propertyId: MB, value: 30 },
      { propertyId: MG, value: 70 }
    ]
  });
});

test.afterAll(async () => {
  removeFixtures();
  if (api) await api.dispose();
});

test.beforeEach(() => {
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
});

test('97.1 — «Ιδιοκτήτες»: A has paid his 50 and owes nothing; C has paid nothing and owes 70', async ({
  page
}) => {
  await signIn(page);
  await page.goto(`el/${enc(REALM_NAME)}/owners`);
  await expect(page.locator('[data-cy=ownersPage]')).toBeVisible({
    timeout: 60_000
  });
  const a = page.getByRole('row').filter({ hasText: A.name });
  const c = page.getByRole('row').filter({ hasText: C.name });
  await expect(a).toHaveCount(1);
  await expect(c).toHaveCount(1);
  await expect(a).toContainText(/50,00\s*€\s*\/\s*30,00\s*€/, {
    timeout: 30_000
  });
  // A's 20 above ΜΒ's 30 is his credit: the list draws the credit pill in place of «Εξοφλημένα»
  await expect(a).toContainText(/Πιστωτικό υπόλοιπο:\s*20,00\s*€/);
  await expect(a).not.toContainText('Εξοφλημένα');
  await expect(c).toContainText(/0,00\s*€\s*\/\s*70,00\s*€/);
  await expect(c).toContainText(/Οφειλές:\s*70,00\s*€/);
});

test("97.2 — C's page: «Πληρωμές: 0,00 €», «Οφειλές: 70,00 €», and no «Ιστορικό πληρωμών»", async ({
  page
}) => {
  await signIn(page);
  await page.goto(`el/${enc(REALM_NAME)}/owners/${enc(ownerKey(C))}`);
  const root = page.locator('[data-cy=ownerDetailPage]');
  await expect(root.getByText(/Οφειλές:\s*70,00\s*€/).first()).toBeVisible({
    timeout: 60_000
  });
  await expect(root.getByText(/Πληρωμές:\s*0,00\s*€/).first()).toBeVisible();
  await expect(root.getByText('Ιστορικό πληρωμών')).toHaveCount(0);
  await expect(root.getByText(`${PREFIX}-ΑΝΑΦ`)).toHaveCount(0);
});

test("97.3 — A's payment sent again is recognised as recorded: nothing is added", async ({
  page
}) => {
  const again = await payA();
  expect(again.status(), 'the same payment again').toBe(200);
  const body = await again.json();
  expect(body.alreadyRecorded).toBe(true);
  expect(body.allocatedTotal).toBe(50);
  const owners = await ownersOfApi();
  expect([owners.A?.totalPaid, owners.A?.totalOutstanding]).toEqual([50, 0]);
  expect([owners.C?.totalPaid, owners.C?.totalOutstanding]).toEqual([0, 70]);

  await signIn(page);
  await page.goto(`el/${enc(REALM_NAME)}/owners/${enc(ownerKey(A))}`);
  const root = page.locator('[data-cy=ownerDetailPage]');
  await expect(root.getByText(/Πληρωμές:\s*50,00\s*€/).first()).toBeVisible({
    timeout: 60_000
  });
  await expect(root.getByText('Ιστορικό πληρωμών')).toHaveCount(1);
  // two parts of the one payment: 30 on ΜΒ, 20 on ΜΑ — no third line
  await expect(root.getByText(`${PREFIX}-ΑΝΑΦ`)).toHaveCount(2);
});
