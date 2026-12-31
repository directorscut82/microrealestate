/**
 * THE MONTH CARD READS A REFUND AS THE YEAR'S BARS DO (order L1B-CARD).
 *
 * A month can hold a credit line: a building line below 0, the refund of a month whose bill fell
 * after it had closed (the engine that writes it is a later order). The dashboard's card
 * «Αναλυτική Κατάσταση μήνα …» reads such a month through its twin, as the year's bars and
 * «Επισκόπηση» already do: the refund comes off the month's shared charges, and what they
 * cannot absorb is rent received — the landlord's decision of 31/12/2026, «count it as rent
 * received (300,00 / 30,00)»:
 *   B  rent 300, Ρεύμα 20, a refund of 50: no «Κοινόχρηστα» below 0, 30 of the rent received,
 *      and «Εισπράξεις» counts those 30 (the month's `handedBack`) beside the money recorded;
 *   K  the same month with a refund of 16, paid 304 (rent 300, Ρεύμα 4): the hover box of
 *      «Κοινόχρηστα» reads 4,00 € owed and 4,00 € received (before: 20,00 € / 20,00 €).
 * Before this order the card listed the lines without the refund and hid a type below 0.
 *
 * HOW THE REFUND IS PLANTED. No code of the app writes such a line yet, so it goes in through
 * the database on THIS month's rent (with K's payment and its attribution), after the last save
 * that prices that rent: a later save of the month (a payment, a statement) would price it again
 * and take the planted line away. This spec saves nothing after planting.
 *
 * The card shows the whole organisation's month: its figures are read against the server's
 * answer for the month; the tenants' rows by their exact names. Self-cleaning, by exact name,
 * before and after the run. Synthetic data only.
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  removeLedgerFixtures,
  saveStatement,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const CURRENT = monthRef(0);
const LAST_MONTH = monthRef(-1);
const MMYYYY = `${String(CURRENT.month).padStart(2, '0')}${CURRENT.year}`;
const B = {
  tenant: 'ΤΒ-134-ΒΗΤΑ',
  property: 'ΤΒ-134-Διαμέρισμα-Β',
  building: 'ΤΒ-134-Κτίριο-Β',
  atakPrefix: '999136',
  expense: 'ΤΒ-134 Ρεύμα Β',
  billingId: '999134001',
  afm: '99900034'
};
const K = {
  tenant: 'ΤΒ-134-ΚΑΠΑ',
  property: 'ΤΒ-134-Διαμέρισμα-Κ',
  building: 'ΤΒ-134-Κτίριο-Κ',
  atakPrefix: '999137',
  expense: 'ΤΒ-134 Ρεύμα Κ',
  billingId: '999134002',
  afm: '99900035'
};
const FIXTURES = {
  tenants: [B.tenant, K.tenant],
  buildings: [B.building, K.building],
  properties: [B.property, K.property]
};
const auth = (seed: LeaseSeed) => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});

let seed: LeaseSeed;

// this month's rent of `tenant`: a refund for last month (the engine's shape) and, for K, the
// payment of the month with its attribution — through the database, nothing saved after
function plant(
  tenant: LedgerTenant,
  building: BillBuilding,
  fx: typeof B,
  amount: number,
  payment?: { amount: number; rent: number; building: number }
) {
  const pay = payment
    ? `, 'rents.$[r].payments': { amount: ${payment.amount}, date: '${CURRENT.day(15)}', type: 'cash', reference: 'ΤΒ-134',
         allocation: [ { category: 'rent', lineKey: 'preTax:0', amount: ${payment.rent} },
                       { category: 'buildingCharge', lineKey: 'building:0', amount: ${payment.building} } ] }`
    : '';
  const out = mongoExec(`
    var r = db.occupants.updateOne(
      { _id: ObjectId('${tenant.tenantId}') },
      { $push: { 'rents.$[r].buildingCharges': {
          description: '${fx.expense}', amount: ${amount}, buildingName: '${fx.building}',
          type: 'electricity_common', propertyId: '${tenant.propertyId}',
          expenseId: '${building.expenseId}', forTerm: ${LAST_MONTH.term}, fromRow: true }${pay} },
        $inc: { 'rents.$[r].total.grandTotal': ${amount}, 'rents.$[r].total.payment': ${payment ? payment.amount : 0} } },
      { arrayFilters: [{ 'r.term': ${CURRENT.term} }] }
    );
    print(r.modifiedCount);
  `);
  expect(out, 'planted through the database').not.toBeNull();
  expect(String(out).trim().split(/\s+/).pop(), 'one rent holds it').toBe('1');
}

async function makeMonth(api: APIRequestContext, fx: typeof B) {
  const tenant = await createLedgerTenant(api, seed, {
    tenantName: fx.tenant,
    propertyName: fx.property,
    afmFirst8: fx.afm,
    rent: 300,
    monthsBack: 1
  });
  const building = await createBillBuilding(api, seed, {
    name: fx.building,
    atakPrefix: fx.atakPrefix,
    propertyIds: [tenant.propertyId],
    expenseName: fx.expense,
    billingId: fx.billingId,
    startTerm: LAST_MONTH.term
  });
  // this month's own share, 20 €, through the api
  await saveStatement(api, seed, building, CURRENT.term, 20);
  return { tenant, building };
}

test.describe.configure({ timeout: 5 * 60_000 });

test.beforeAll(async () => {
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
  if (!process.env.TEST_EMAIL || !process.env.TEST_PASSWORD) {
    throw new Error(
      'Missing TEST_EMAIL/TEST_PASSWORD. Expected .secrets/cypress-test-account.'
    );
  }
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  const b = await makeMonth(api, B);
  plant(b.tenant, b.building, B, -50);
  const k = await makeMonth(api, K);
  plant(k.tenant, k.building, K, -16, { amount: 304, rent: 300, building: 4 });
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

type Month = {
  month: string;
  paid: number;
  handedBack?: number;
  baseRent: number;
  charges: number;
  buildingChargesByType: Record<string, number>;
  tenants: Array<{
    name: string;
    buildingChargesByType: Record<string, number>;
    paidByBucket: Record<string, number>;
  }>;
};
async function thisMonth(): Promise<Month> {
  const api = await request.newContext();
  const r = await api.get(`${GATEWAY}/api/v2/dashboard`, {
    headers: auth(seed)
  });
  expect(r.status(), 'the dashboard').toBe(200);
  const body = await r.json();
  await api.dispose();
  return (body.revenues as Month[]).find((m) => m.month === MMYYYY)!;
}
const euro = (n: number) =>
  new Intl.NumberFormat('el-GR', { style: 'currency', currency: 'EUR' })
    .format(n)
    .replace(/\s/g, ' ');
const space = (s: string) => s.replace(/[\s\u00a0]+/g, ' ').trim();

test('134.1 — the api: B’s month has no «Κοινόχρηστα» below 0 and 30 of its rent received; K’s Ρεύμα owes 4 and received 4', async () => {
  const month = await thisMonth();
  const b = month.tenants.find((t) => t.name === B.tenant)!;
  const k = month.tenants.find((t) => t.name === K.tenant)!;
  expect(
    [b.buildingChargesByType, b.paidByBucket],
    'B: the refund’s excess, 30, is rent received'
  ).toEqual([{ electricity_common: 0 }, { rent: 30 }]);
  expect(
    [k.buildingChargesByType, k.paidByBucket],
    'K: Ρεύμα 20 − 16 = 4, paid 4'
  ).toEqual([
    { electricity_common: 4 },
    { rent: 300, 'building:electricity_common': 4 }
  ]);
  expect(
    month.handedBack ?? 0,
    'the month’s refund handed back holds B’s 30'
  ).toBeGreaterThanOrEqual(30);
});

test('134.2 — the card (el): «Εισπράξεις» is the money recorded plus the refund’s rent, and K’s hover box reads 4,00 € / 4,00 €', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const month = await thisMonth();
  await signIn(page);
  await page.goto(`el/${encodeURIComponent(seed.realmName)}/dashboard`);
  const title = page
    .getByText('Αναλυτική Κατάσταση μήνα', { exact: false })
    .first();
  await expect(title, 'the month card').toBeVisible({ timeout: 60_000 });
  const card = title.locator(
    'xpath=ancestor::div[contains(@class,"rounded")][1]'
  );
  const owed =
    month.baseRent +
    month.charges +
    Object.values(month.buildingChargesByType).reduce((s, v) => s + v, 0);
  const received =
    Math.round((month.paid + (month.handedBack || 0)) * 100) / 100;
  const legend = async (label: string) =>
    space(
      await card
        .getByText(label, { exact: false })
        .first()
        .locator('xpath=../..')
        .innerText()
    );
  expect(
    await legend('Οφειλές:'),
    '«Οφειλές»: the month’s bill as the card adds it'
  ).toBe(`Οφειλές: ${space(euro(owed))}`);
  expect(
    await legend('Εισπράξεις:'),
    '«Εισπράξεις»: the money recorded plus the refund’s rent (handedBack)'
  ).toBe(`Εισπράξεις: ${space(euro(received))}`);
  // the hover box of «Κοινόχρηστα»: K's row
  const sectors = card.locator('path.recharts-sector');
  await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  // the chart is drawn after the figures: wait for its slices, and for their animation
  await expect(sectors.first(), 'the chart’s slices').toBeAttached({
    timeout: 30_000
  });
  await page.waitForTimeout(1500);
  let row: string[] | null = null;
  const seen: string[] = [];
  // a slice can be a few pixels wide: the pointer goes to the middle of its lowest edge, and the
  // slice is given the pointer's events itself; every slice in turn, up to three rounds
  for (let round = 0; round < 3 && !row; round++) {
    for (let i = 0; i < (await sectors.count()) && !row; i++) {
      const slice = sectors.nth(i);
      const bb = await slice.boundingBox();
      if (bb)
        await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height - 1.5);
      await slice.dispatchEvent('mouseover', { bubbles: true });
      await slice.dispatchEvent('mousemove', { bubbles: true });
      // the box follows the pointer: read it once it has come
      await page.waitForTimeout(400);
      const tip = page.locator('.recharts-tooltip-wrapper').first();
      const text = (await tip.innerText().catch(() => '')) || '';
      seen.push(`${i}:${text.trim().slice(0, 40).replace(/\n/g, ' ')}`);
      if (!/^Κοινόχρηστα/.test(text.trim())) continue;
      row = await tip
        .locator('tbody tr', { hasText: K.tenant })
        .first()
        .evaluate((tr) =>
          Array.from(tr.querySelectorAll('td')).map(
            (td) => (td as HTMLElement).innerText
          )
        )
        .catch(() => null);
    }
  }
  expect(
    row,
    `K’s row in the hover box of «Κοινόχρηστα» (${seen.join(' / ')})`
  ).not.toBeNull();
  expect(row!.slice(1).map(space), 'K: owed / received').toEqual([
    '4,00 €',
    '4,00 €'
  ]);
});
