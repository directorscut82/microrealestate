/**
 * A repair is re-divided: every owner payment stays its payer's, whole (order OV3A).
 *
 * A repair's owner rows are rebuilt on every edit of the repair (the form sends every field, so a
 * title edit does it) and the payments on them were poured back by amount: B's payment took A's
 * date and reference and lost its identity (typed again, it was recorded a second time), and a
 * co-owner's payment was dropped when the repair went to the tenant. Now:
 *  - two-edit: Μ1 (A 50 % / B 50 %) holds A's 50 and B's 30; the title is edited; each owner's
 *    «Ιστορικό πληρωμών» still shows each payment with its own date and reference, and each payment
 *    sent again is recognised (nothing added);
 *  - ia: Μ1 is rented, the repair goes from the owners to the tenants; A's 50 stays his: the
 *    «Ιδιοκτήτες» row shows him «50,00 € / 20,00 € Εξοφλημένα» (his 20 of X is paid by it), and his
 *    payment sent again is recognised.
 *
 * Built with the requests the screens send (buildings, apartments and owners, a lease and a tenant,
 * the repair, X = an owner-only charge of 40 on Μ1, the owners' payments, the repair form), in the
 * TEST organisation, in the current LOCAL month. Self-cleaning: the fixtures (E2E-OV3A-…) are
 * removed before and after the run.
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import { getAccessToken, makeValidGreekAFM } from './lib/api';
import {
  monthRef,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const REALM_NAME = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';
const PREFIX = 'E2E-OV3A';
const NOW = monthRef(0);
const ADDRESS = { street1: 'ΟΔΟΣ ΒΗΤΑ 98', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' };

type Owner = { type: string; name: string; taxId: string; percentage: number };
const owner = (name: string, taxId: string, percentage: number): Owner => ({
  type: 'external',
  name: `${PREFIX}-${name}`,
  taxId,
  percentage
});
// two worlds, three owners each (the 9990000xx band)
const W1 = {
  A: owner('ΑΛΦΑ-1', '999000043', 50),
  B: owner('ΒΗΤΑ-1', '999000055', 50),
  C: owner('ΓΑΜΑ-1', '999000067', 100)
};
const W2 = {
  A: owner('ΑΛΦΑ-2', '999000079', 50),
  B: owner('ΒΗΤΑ-2', '999000080', 50),
  C: owner('ΓΑΜΑ-2', '999000092', 100)
};
const REF = {
  A1: `${PREFIX}-ΑΝΑΦ-Α1`,
  B1: `${PREFIX}-ΑΝΑΦ-Β1`,
  A2: `${PREFIX}-ΑΝΑΦ-Α2`
};
const TXN: Record<string, string> = {
  [REF.A1]: 'E2EOV3AA10000001',
  [REF.B1]: 'E2EOV3AB10000001',
  [REF.A2]: 'E2EOV3AA20000001'
};

const ownerKey = (o: { name: string; taxId: string }) =>
  `n:${o.name.trim().toLowerCase()}|${o.taxId}`;
const enc = encodeURIComponent;
const q = (s: string) => s.replace(/"/g, '\\"');
const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const elDay = (iso: string) => iso.split('-').reverse().join('/');
// A pays today, B on the 1st of the month: two different dates (unless today is the 1st)
const DAY_A = isoDay(new Date());
const DAY_B = isoDay(new Date(NOW.year, NOW.month - 1, 1));

test.describe.configure({ mode: 'serial', timeout: 4 * 60_000 });

let api: APIRequestContext;
let token = '';
let realmId = '';
const world: Record<'w1' | 'w2', { buildingId: string; repairId: string }> = {
  w1: { buildingId: '', repairId: '' },
  w2: { buildingId: '', repairId: '' }
};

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
      db.occupants.deleteMany({realmId: rid, name: /^${PREFIX}-/});
      db.leases.deleteMany({realmId: rid, name: /^${PREFIX}-/});
    }
    print("cleaned");
  `);
}

async function must(
  method: 'post' | 'patch' | 'get',
  path: string,
  data?: unknown
) {
  const r = await api[method](`${GATEWAY}/api/v2${path}`, {
    headers: auth(),
    ...(data === undefined ? {} : { data })
  });
  expect(
    r.status(),
    `${method.toUpperCase()} ${path}: ${(await r.text()).slice(0, 300)}`
  ).toBeLessThan(300);
  return r.json();
}

// a payment as the owner payment window sends it (automatic mode); the same txnId when sent again
function pay(o: Owner, amount: number, date: string, reference: string) {
  return api.post(`${GATEWAY}/api/v2/owners/${enc(ownerKey(o))}/payment`, {
    headers: auth(),
    data: {
      payment: {
        date,
        amount,
        type: 'transfer',
        reference,
        description: '',
        txnId: TXN[reference]
      }
    }
  });
}

async function building(
  name: string,
  atak: string,
  owners: typeof W1
): Promise<{ id: string; m1: string }> {
  const id = (
    await must('post', '/buildings', {
      name: `${PREFIX}-${name}`,
      atakPrefix: atak,
      address: ADDRESS
    })
  )._id as string;
  const unit = async (label: string, n: number, unitOwners: Owner[]) => {
    const p = (
      await must('post', '/properties', {
        name: `${PREFIX}-${name}-${label}`,
        type: 'apartment',
        surface: 60,
        address: ADDRESS
      })
    )._id as string;
    await must('post', `/buildings/${id}/units`, {
      atakNumber: `${atak}00000${n}`,
      unitLabel: `${PREFIX}-${name}-${label}`,
      propertyId: p,
      occupancyType: 'vacant',
      isManaged: true,
      surface: 60,
      floor: 1,
      generalThousandths: 500,
      heatingThousandths: 500,
      elevatorThousandths: 500,
      owners: unitOwners
    });
    return p;
  };
  const m1 = await unit('Μ1', 1, [owners.A, owners.B]);
  await unit('Μ2', 2, [owners.C]);
  return { id, m1 };
}

// the repair form: RepairList.js sends the whole form, the repair's _id and the building's __v
const REPAIR = {
  description: '',
  category: 'plumbing',
  status: 'completed',
  urgency: 'normal',
  estimatedCost: 200,
  actualCost: 0,
  chargeableTo: 'owners',
  chargeOwnerWhenVacant: false,
  allocationMethod: 'general_thousandths',
  contractorId: '',
  completionDate: '',
  invoiceDocumentId: null,
  affectedUnitIds: [] as string[]
};
async function addRepair(buildingId: string, title: string) {
  const b = await must('post', `/buildings/${buildingId}/repairs`, {
    ...REPAIR,
    title,
    chargeTerm: NOW.term
  });
  return (b.repairs as Array<{ _id: string; title: string }>).find(
    (r) => r.title === title
  )!._id;
}
async function editRepair(
  w: { buildingId: string; repairId: string },
  changes: Record<string, unknown>
) {
  const b = await must('get', `/buildings/${w.buildingId}`);
  const r = (b.repairs as Array<Record<string, unknown>>).find(
    (x) => x._id === w.repairId
  )!;
  return must('patch', `/buildings/${w.buildingId}/repairs/${w.repairId}`, {
    ...REPAIR,
    title: r.title,
    status: r.status,
    estimatedCost: r.estimatedCost,
    chargeableTo: r.chargeableTo,
    chargeOwnerWhenVacant: r.chargeOwnerWhenVacant,
    allocationMethod: r.allocationMethod,
    chargeTerm: Number(r.chargeTerm),
    ...changes,
    _id: w.repairId,
    ...(typeof b.__v === 'number' ? { __v: b.__v } : {})
  });
}
// X: an owner-only charge of 40 on Μ1 this month (20 for each co-owner)
async function addX(buildingId: string, m1: string) {
  await must('post', `/buildings/${buildingId}/expenses`, {
    name: `${PREFIX}-ΔΑΠΑΝΗ-X`,
    type: 'cleaning',
    amount: 0,
    ownerAmount: 40,
    trackOwnerExpense: true,
    isRecurring: false,
    allocationMethod: 'single_unit',
    customAllocations: [{ propertyId: m1, value: 1 }],
    startTerm: NOW.term
  });
}

async function ownersList() {
  const list = (await must('get', '/owners')) as Array<{
    ownerKey: string;
    totalPaid: number;
    totalOutstanding: number;
  }>;
  return (o: Owner) => {
    const s = list.find((x) => x.ownerKey === ownerKey(o));
    return s ? [s.totalPaid, s.totalOutstanding] : null;
  };
}

test.beforeAll(async () => {
  test.skip(mongoExec('print("ok")') === null, 'no way to clean the database');
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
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

  // two-edit: A pays 50, B pays 30 on Μ1's row; then X; then the title is edited
  const k1 = await building('ΚΤΙΡΙΟ-1', '999981', W1);
  world.w1.buildingId = k1.id;
  world.w1.repairId = await addRepair(k1.id, `${PREFIX}-ΕΠΙΣΚΕΥΗ-1`);
  const a1 = await pay(W1.A, 50, DAY_A, REF.A1);
  expect(a1.status(), 'A pays 50').toBe(200);
  expect((await a1.json()).allocatedTotal).toBe(50);
  const b1 = await pay(W1.B, 30, DAY_B, REF.B1);
  expect(b1.status(), 'B pays 30').toBe(200);
  expect((await b1.json()).allocatedTotal).toBe(30);
  await addX(k1.id, k1.m1);
  await editRepair(world.w1, { title: `${PREFIX}-ΕΠΙΣΚΕΥΗ-1 ΣΩΛΗΝΑ` });

  // ia: Μ1 rented; A pays 50; X; then the repair goes from the owners to the tenants
  const k2 = await building('ΚΤΙΡΙΟ-2', '999982', W2);
  world.w2.buildingId = k2.id;
  const lease = await must('post', '/leases', {
    name: `${PREFIX}-ΜΙΣΘΩΣΗ`,
    description: 'E2E lease, one year',
    timeRange: 'months',
    numberOfTerms: 12
  });
  const tenantName = `${PREFIX}-ΕΝΟΙΚΟΣ`;
  await must('post', '/tenants', {
    name: tenantName,
    firstName: 'E2E',
    lastName: tenantName,
    taxId: makeValidGreekAFM('99900001'),
    isCompany: false,
    manager: tenantName,
    contacts: [
      {
        contact: tenantName,
        email: '',
        phone: '',
        phone1: '6900000000',
        phone2: ''
      }
    ],
    leaseId: lease._id,
    beginDate: NOW.day(1),
    endDate: monthRef(11).lastDay,
    properties: [{ propertyId: k2.m1, rent: 300, expenses: [] }]
  });
  world.w2.repairId = await addRepair(k2.id, `${PREFIX}-ΕΠΙΣΚΕΥΗ-2`);
  const a2 = await pay(W2.A, 50, DAY_A, REF.A2);
  expect(a2.status(), 'A pays 50').toBe(200);
  expect((await a2.json()).allocatedTotal).toBe(50);
  await addX(k2.id, k2.m1);
  await editRepair(world.w2, { chargeableTo: 'tenants' });
});

test.afterAll(async () => {
  removeFixtures();
  if (api) await api.dispose();
});

for (const [letter, who] of [
  ['A', W1.A],
  ['B', W1.B]
] as const) {
  test(`98.${letter === 'A' ? 1 : 2} — two-edit, ${letter}'s «Ιστορικό πληρωμών» after the title edit: each payment with its own date and reference`, async ({
    page
  }) => {
    await signIn(page);
    await page.goto(`el/${enc(REALM_NAME)}/owners/${enc(ownerKey(who))}`);
    const root = page.locator('[data-cy=ownerDetailPage]');
    await expect(root.getByText('Ιστορικό πληρωμών')).toHaveCount(1, {
      timeout: 60_000
    });
    // the row of Μ1 lists both payments made on it
    const lineA = root.locator('span.truncate', { hasText: REF.A1 });
    const lineB = root.locator('span.truncate', { hasText: REF.B1 });
    await expect(lineA).toHaveCount(1);
    await expect(lineB).toHaveCount(1);
    await expect(lineA).toContainText(elDay(DAY_A));
    await expect(lineB).toContainText(elDay(DAY_B));
    await expect(lineA.locator('xpath=..')).toContainText(/50,00\s*€/);
    await expect(lineB.locator('xpath=..')).toContainText(/30,00\s*€/);
  });
}

test('98.3 — two-edit: each payment sent again is recognised, nothing is added', async () => {
  const before = await ownersList();
  expect(before(W1.A), 'A paid 50, owes 20').toEqual([50, 20]);
  expect(before(W1.B), 'B paid 30, owes 40').toEqual([30, 40]);
  for (const [o, amount, day, ref] of [
    [W1.A, 50, DAY_A, REF.A1],
    [W1.B, 30, DAY_B, REF.B1]
  ] as const) {
    const again = await pay(o, amount, day, ref);
    expect(again.status(), `${ref} sent again`).toBe(200);
    const body = await again.json();
    expect(body.alreadyRecorded).toBe(true);
    expect(body.allocatedTotal).toBe(amount);
  }
  const after = await ownersList();
  expect(after(W1.A)).toEqual([50, 20]);
  expect(after(W1.B)).toEqual([30, 40]);
});

test('98.4 — ia, «Ιδιοκτήτες» after the repair went to the tenant: A paid 50,00 € and owes nothing; B owes his 20,00 €', async ({
  page
}) => {
  await signIn(page);
  await page.goto(`el/${enc(REALM_NAME)}/owners`);
  await expect(page.locator('[data-cy=ownersPage]')).toBeVisible({
    timeout: 60_000
  });
  // the list shows 21 rows a page: find the fixture's owners through its search box, whatever
  // else the TEST organisation holds
  await page.locator('[data-cy=globalSearchField]').fill(`${PREFIX}-`);
  await expect(page).toHaveURL(new RegExp(`search=${enc(`${PREFIX}-`)}`), {
    timeout: 30_000
  });
  const a = page.getByRole('row').filter({ hasText: W2.A.name });
  const b = page.getByRole('row').filter({ hasText: W2.B.name });
  await expect(a).toHaveCount(1);
  await expect(b).toHaveCount(1);
  await expect(a).toContainText(/50,00\s*€\s*\/\s*20,00\s*€/, {
    timeout: 30_000
  });
  // A's 30 above his 20 is his credit: the list draws the credit pill in place of «Εξοφλημένα»
  await expect(a).toContainText(/Πιστωτικό υπόλοιπο:\s*30,00\s*€/);
  await expect(a).not.toContainText('Εξοφλημένα');
  await expect(b).toContainText(/0,00\s*€\s*\/\s*20,00\s*€/);
  await expect(b).toContainText(/Οφειλές:\s*20,00\s*€/);
});

test("98.5 — ia: A's payment sent again is recognised, nothing is added", async () => {
  const again = await pay(W2.A, 50, DAY_A, REF.A2);
  expect(again.status(), 'the same payment again').toBe(200);
  const body = await again.json();
  expect(body.alreadyRecorded).toBe(true);
  expect(body.allocatedTotal).toBe(50);
  const after = await ownersList();
  expect(after(W2.A)).toEqual([50, 0]);
  expect(after(W2.B)).toEqual([0, 20]);
});
