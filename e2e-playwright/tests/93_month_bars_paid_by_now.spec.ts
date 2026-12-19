/**
 * A MONTH'S BAR ON THE YEAR CHART SAYS HOW MUCH OF THAT MONTH'S RENT IS PAID BY NOW (order IYC).
 *
 * The dashboard card «Ενοίκια {έτος}» compared the money RECORDED on a month with that month's rent,
 * so after a late payment the wrong month looked paid. Now a bar is the month's own rent: the dark
 * part is what of it is paid by now, whenever the money came, the oldest unpaid month first (as
 * «Ενοίκια», the building's bar and the overview count it); the light part is what is not.
 *
 * ONE tenant of the test organisation, rent 500 €, whose lease began last month: last month and this
 * month are billed and nothing is paid. Then ONE month's rent is recorded on THIS month. It pays last
 * month, the oldest, so:
 *   · this month: nothing of its rent is paid, all 500 € of it is left;
 *   · last month (when it is in the same year): all of its rent is paid, nothing is left.
 * In January «last month» is December of the year before and the chart holds this year only: this
 * month's figures are then the whole check.
 *
 * Other tenants of the organisation are on the same months of the chart, so a figure is read on the
 * fixture's OWN row, and a month's totals as the difference before / after the payment. The Greek
 * screen (the legend, this month's hover box) is compared with what the api answers for the month.
 * The months are the clock's, in the local calendar.
 * Self-cleaning: the tenant and the apartment are removed before and after the run, and the run
 * asserts nothing named E2E-IYC is left.
 */
import {
  APIRequestContext,
  expect,
  Page,
  request,
  test
} from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  parseEuro,
  payByApi,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const RENT = 500;
const THIS = monthRef(0);
const LAST = monthRef(-1);
const LAST_IN_THIS_YEAR = LAST.year === THIS.year;

const F = {
  tenant: 'E2E-IYC-Late-Tenant',
  apartment: 'E2E-IYC-Late-Apt',
  afm: '99900093'
};
const FIXTURES = { tenants: [F.tenant], properties: [F.apartment] };

test.describe.configure({ timeout: 5 * 60_000 });

let api: APIRequestContext;
let seed: LeaseSeed;
let tenant: LedgerTenant;

const enc = encodeURIComponent;
const cents = (n: number) => Math.round(n * 100) / 100 + 0;
// A figure the server did not send is NaN, so an assertion on it fails with the figure's name
// instead of the whole test dying on a TypeError.
const num = (v: unknown) => (typeof v === 'number' ? v : NaN);
const delta = (after: number, before: number) => cents(after - before);

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});

/** «1.234,56 €», as the page prints an amount. */
function euroText(n: number): string {
  const [whole, decimals] = Math.abs(n).toFixed(2).split('.');
  return `${n < 0 ? '−' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${decimals} €`;
}

// ── what the api says ──────────────────────────────────────────────────────────────

interface Figures {
  /** the month's totals over every tenant of the organisation */
  billed: number;
  settled: number;
  left: number;
  recorded: number;
  /** the fixture's own row; NaN where the server did not send it */
  row: { billed: number; settled: number; recorded: number } | null;
}

async function figuresOf(month: {
  month: number;
  year: number;
}): Promise<Figures> {
  const r = await api.get(`${GATEWAY}/api/v2/dashboard`, { headers: auth() });
  expect(r.status(), 'GET /dashboard').toBe(200);
  const key = `${String(month.month).padStart(2, '0')}${month.year}`;
  const m = ((await r.json()).revenues as Array<Record<string, any>>).find(
    (x) => x.month === key
  );
  expect(m, `the chart holds ${key}`).toBeTruthy();
  const own = (m!.tenants as Array<Record<string, unknown>>).find(
    (t) => t.name === F.tenant
  );
  return {
    billed: cents(num(m!.incomeBilled)),
    settled: cents(num(m!.incomeSettled)),
    left: cents(num(m!.incomeLeft)),
    recorded: cents(num(m!.incomePaid)),
    row: own
      ? {
          billed: cents(num(own.incomeBilled)),
          settled: cents(num(own.incomeSettled)),
          recorded: cents(num(own.incomePaid))
        }
      : null
  };
}

interface Snapshot {
  now: Figures;
  last: Figures | null;
}

async function snapshot(): Promise<Snapshot> {
  return {
    now: await figuresOf(THIS),
    last: LAST_IN_THIS_YEAR ? await figuresOf(LAST) : null
  };
}

/** The names of this spec's fixtures that the organisation still has (archived tenants included). */
async function leftOver(): Promise<string[]> {
  const left: string[] = [];
  for (const resource of ['tenants?includeArchived=true', 'properties']) {
    const r = await api.get(`${GATEWAY}/api/v2/${resource}`, {
      headers: auth()
    });
    expect(r.status(), `GET ${resource}`).toBe(200);
    const body = await r.json();
    const rows = (Array.isArray(body) ? body : body.items || []) as Array<{
      name: string;
    }>;
    left.push(
      ...rows.map((x) => x.name).filter((n) => n.startsWith('E2E-IYC'))
    );
  }
  return left;
}

// ── the run ────────────────────────────────────────────────────────────────────────

/** Billed, nothing paid. */
let before: Snapshot;
/** After one month's rent is recorded on THIS month. */
let after: Snapshot;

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
  api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  expect(
    await leftOver(),
    'fixtures of an earlier run, after the clean-up'
  ).toEqual([]);

  // the lease began last month: last month and this month are billed, nothing is paid
  tenant = await createLedgerTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.apartment,
    afmFirst8: F.afm,
    rent: RENT,
    monthsBack: 1
  });
  before = await snapshot();
  // one month's rent, recorded on THIS month: it pays last month, the oldest unpaid
  await payByApi(api, seed, tenant.tenantId, THIS, RENT);
  after = await snapshot();
});

test.afterAll(async () => {
  if (!api) return;
  await removeLedgerFixtures(api, seed, FIXTURES);
  const left = await leftOver();
  await api.dispose();
  expect(left, 'fixtures left in the organisation').toHaveLength(0);
});

test.beforeEach(() => {
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
});

// ── tests ──────────────────────────────────────────────────────────────────────────

test('93.1 — this month: none of its rent is paid by now, all of it is left, whatever was recorded on it', async () => {
  // the fixture's own row, before and after the payment: the month's own rent, nothing of it settled
  expect
    .soft(before.now.row, 'the tenant’s row of this month, before the payment')
    .toEqual({ billed: RENT, settled: 0, recorded: 0 });
  expect
    .soft(
      after.now.row,
      'the tenant’s row of this month, after the payment (old server: no figures)'
    )
    .toEqual({ billed: RENT, settled: 0, recorded: RENT });
  // the month's totals did not move: the money went to last month
  expect
    .soft(
      delta(after.now.settled, before.now.settled),
      'incomeSettled of this month, after − before'
    )
    .toBe(0);
  expect
    .soft(
      delta(after.now.left, before.now.left),
      'incomeLeft of this month, after − before'
    )
    .toBe(0);
  expect
    .soft(
      delta(after.now.billed, before.now.billed),
      'incomeBilled of this month, after − before'
    )
    .toBe(0);
  // a month's header is the sum of its rows: the fixture's row is part of it
  expect
    .soft(after.now.billed, 'incomeBilled holds the fixture’s rent')
    .toBeGreaterThanOrEqual(RENT);
  expect
    .soft(cents(after.now.settled + after.now.left), 'settled + left = billed')
    .toBe(after.now.billed);
});

test('93.2 — last month, when it is in this year: all of its rent is paid by now, nothing is left', async () => {
  test.skip(
    !LAST_IN_THIS_YEAR,
    'January: last month is in the year before, and the chart holds this year only'
  );
  expect
    .soft(
      before.last?.row,
      'the tenant’s row of last month, before the payment'
    )
    .toEqual({ billed: RENT, settled: 0, recorded: 0 });
  expect
    .soft(
      after.last?.row,
      'the tenant’s row of last month, after the payment (old server: no figures)'
    )
    .toEqual({ billed: RENT, settled: RENT, recorded: 0 });
  expect
    .soft(
      delta(after.last!.settled, before.last!.settled),
      'incomeSettled of last month, after − before'
    )
    .toBe(RENT);
  expect
    .soft(
      delta(after.last!.left, before.last!.left),
      'incomeLeft of last month, after − before'
    )
    .toBe(-RENT);
  expect
    .soft(
      delta(after.last!.billed, before.last!.billed),
      'incomeBilled of last month, after − before'
    )
    .toBe(0);
});

test('93.3 — the money RECORDED stays where it was recorded: on this month', async () => {
  expect
    .soft(
      delta(after.now.recorded, before.now.recorded),
      'incomePaid of this month, after − before'
    )
    .toBe(RENT);
  if (LAST_IN_THIS_YEAR) {
    expect
      .soft(
        delta(after.last!.recorded, before.last!.recorded),
        'incomePaid of last month, after − before'
      )
      .toBe(0);
  }
});

// ── the Greek screen ───────────────────────────────────────────────────────────────

/** The card «Ενοίκια {έτος}»: the one that holds its legend. */
function yearCard(page: Page) {
  return page
    .locator('div.rounded-lg, div[class*="card"]')
    .filter({ has: page.getByText(`Ενοίκια ${THIS.year}`, { exact: true }) })
    .last();
}

test('93.4 — the screen (el): the legend «Ανεξόφλητο έως σήμερα» / «Εισπραχθέντα», and this month’s hover box', async ({
  page
}) => {
  await signIn(page);
  await page.goto(`el/${enc(seed.realmName)}/dashboard`);
  const card = yearCard(page);
  await expect(card, `the card «Ενοίκια ${THIS.year}»`).toBeVisible({
    timeout: 60_000
  });

  // the legend: two texts, the light swatch first, and none of the old ones
  const legend = card.locator('div.flex.items-center.gap-1\\.5');
  await expect(legend, 'the legend’s two entries').toHaveText(
    ['Ανεξόφλητο έως σήμερα', 'Εισπραχθέντα'],
    { timeout: 60_000 }
  );
  await expect(
    card.getByText('τρέχοντος μήνα'),
    'the old legend text'
  ).toHaveCount(0);
  await expect(card.getByText('Εισπράξεις'), 'the old legend text').toHaveCount(
    0
  );

  // hover this month's category: the tooltip of the card
  const tick = card
    .locator('.recharts-yAxis .recharts-cartesian-axis-tick')
    .nth(THIS.month - 1);
  await expect(tick, 'this month on the chart’s axis').toBeVisible({
    timeout: 60_000
  });
  // the chart is below the fold: the mouse only reaches what is in the viewport
  await tick.scrollIntoViewIfNeeded();
  const t = (await tick.boundingBox())!;
  const area = (await card.locator('.recharts-wrapper').boundingBox())!;
  const at = { x: area.x + area.width / 2, y: t.y + t.height / 2 };
  await page.mouse.move(at.x - 20, at.y);
  await page.mouse.move(at.x, at.y, { steps: 4 });
  const box = card.locator('.recharts-tooltip-wrapper');
  await expect(box, 'the hover box').toBeVisible({ timeout: 15_000 });
  await expect(box, 'the month in the box’s title').toContainText(
    String(THIS.year)
  );

  // the header is the dark figure of the month, the second line the light one, in the api's words
  const lines = (await box.locator('div.font-mono').allInnerTexts()).map((s) =>
    s
      .replace(/\u00a0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  );
  const collected = lines.find((l) => l.startsWith('Εισπραχθέντα'));
  expect(
    collected,
    `the line «Εισπραχθέντα» of the hover box: ${JSON.stringify(lines)}`
  ).toBeTruthy();
  expect(
    parseEuro(collected!.replace('Εισπραχθέντα', '')),
    'the dark figure'
  ).toBe(after.now.settled);
  const owed = lines.find((l) => l.startsWith('Ανεξόφλητο έως σήμερα'));
  expect(
    owed,
    `the line «Ανεξόφλητο έως σήμερα» of the hover box: ${JSON.stringify(lines)}`
  ).toBeTruthy();
  expect(
    parseEuro(owed!.replace('Ανεξόφλητο έως σήμερα', '')),
    'the light figure'
  ).toBe(after.now.left);
  // the fixture's row: none of this month's own rent is paid — however much was recorded on it
  const own = lines.find((l) => l.startsWith(F.tenant));
  expect(
    own,
    `the tenant’s row in the hover box: ${JSON.stringify(lines)}`
  ).toBeTruthy();
  expect(
    own!.replace(F.tenant, '').trim(),
    'the tenant’s row: paid / rent'
  ).toBe(`${euroText(0)} / ${euroText(RENT)}`);
});
