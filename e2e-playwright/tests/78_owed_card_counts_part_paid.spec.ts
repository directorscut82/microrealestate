/**
 * THE CARD «ΟΦΕΙΛΕΣ» COUNTS THE RENTS ITS AMOUNT ADDS UP.
 *
 * The card on «Ενοίκια» added up the remainder of every rent that still owes, and counted
 * only the rents with nothing paid: four rents paid in part read «ΟΦΕΙΛΕΣ 225,00 € · 0
 * ενοίκια», and the dashboard's bar for the same money opened an empty list.
 *
 * The realm holds other tenants, so the card is read BEFORE the fixture exists and AFTER
 * it has paid part of this month's rent. ONE tenant, rent 400 €, this month, 150 € paid
 * by the API:
 *   · the count is one higher than it was, and the amount is higher by exactly the 250 €
 *     still unpaid;
 *   · the list `?statuses=notpaid,partiallypaid` (what the dashboard bar now opens) holds
 *     the tenant's row once.
 *
 * Self-cleaning: the tenant and the apartment are removed before and after the run, and the
 * run fails if one is left.
 */
import { expect, request, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  createLedgerTenant,
  monthRef,
  parseEuro,
  payByApi,
  removeLedgerFixtures,
  rentRow,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const CURRENT = monthRef(0);
const RENT = 400;
const PAID = 150;
const F = {
  tenant: 'E2E-OWEDCOUNT-Tenant',
  apartment: 'E2E-OWEDCOUNT-Apt'
};
const FIXTURES = { tenants: [F.tenant], properties: [F.apartment] };

test.describe.configure({ timeout: 5 * 60_000 });

let seed: LeaseSeed;

const enc = encodeURIComponent;
const cents = (n: number) => Math.round(n * 100) / 100 + 0;

/** The names of this spec's fixtures that the realm still has (archived tenants included). */
async function leftOver(): Promise<string[]> {
  const api = await request.newContext();
  const headers = {
    Authorization: `Bearer ${seed.token}`,
    organizationid: seed.realmId
  };
  const left: string[] = [];
  for (const [resource, names] of [
    ['tenants?includeArchived=true', FIXTURES.tenants],
    ['properties', FIXTURES.properties]
  ] as const) {
    const r = await api.get(`${GATEWAY}/api/v2/${resource}`, { headers });
    expect(r.status(), `list ${resource}`).toBe(200);
    const body = await r.json();
    const rows = (Array.isArray(body) ? body : body.items || []) as Array<{
      name: string;
    }>;
    left.push(...rows.filter((x) => names.includes(x.name)).map((x) => x.name));
  }
  await api.dispose();
  return left;
}

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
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
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
  expect(await leftOver(), 'fixtures left in the realm').toEqual([]);
});

/** The card «ΟΦΕΙΛΕΣ» of the rents page: its amount and the «N ενοίκια» next to it. */
function owedCard(page: Page) {
  const card = page
    .locator('div.flex-col.gap-0\\.5')
    .filter({ has: page.locator('span.uppercase', { hasText: 'Οφειλές' }) });
  return {
    amount: card.locator('div.items-baseline > span').first(),
    count: card.locator('div.items-baseline > span').last()
  };
}

async function readCard(
  page: Page
): Promise<{ amount: number; count: number }> {
  const card = owedCard(page);
  await expect(card.amount, 'the card «ΟΦΕΙΛΕΣ»').toHaveCount(1);
  const count = (await card.count.innerText()).match(/(\d+)\s*ενοίκι/);
  expect(count, 'the card says «N ενοίκια»').not.toBeNull();
  return {
    amount: parseEuro(await card.amount.innerText()),
    count: Number(count![1])
  };
}

test('«ΟΦΕΙΛΕΣ» counts the rent paid in part, and the list the dashboard bar opens shows it', async ({
  page
}) => {
  const api = await request.newContext();
  await signIn(page);
  await page.goto(`el/${enc(seed.realmName)}/rents/${CURRENT.ym}`);
  const before = await readCard(page);

  const created = await createLedgerTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.apartment,
    afmFirst8: '99900080',
    rent: RENT,
    monthsBack: 0
  });
  await payByApi(api, seed, created.tenantId, CURRENT, PAID);

  await page.goto(`el/${enc(seed.realmName)}/rents/${CURRENT.ym}`);
  const card = owedCard(page);
  await expect
    .poll(async () => parseEuro(await card.amount.innerText()), {
      message: 'the amount of «ΟΦΕΙΛΕΣ» is higher by the unpaid part',
      timeout: 60_000
    })
    .toBe(cents(before.amount + RENT - PAID));
  const after = await readCard(page);
  expect(cents(after.amount - before.amount), 'the unpaid part').toBe(
    RENT - PAID
  );
  expect(after.count, 'the rents «ΟΦΕΙΛΕΣ» counts').toBe(before.count + 1);

  await page.goto(
    `el/${enc(seed.realmName)}/rents/${CURRENT.ym}?statuses=notpaid,partiallypaid`
  );
  await expect(
    rentRow(page, F.tenant),
    'the tenant paid in part is in the list «Οφειλές» opens'
  ).toHaveCount(1, { timeout: 60_000 });
  await api.dispose();
});
