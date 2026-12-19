/**
 * THE κοινόχρηστα A TENANT PAYS ARE NOT THE OWNER'S INCOME (order CC).
 *
 * A month's bill holds the rent and, for a tenant of a building, the κοινόχρηστα: the
 * `buildingCharges[]` lines for the building's shared expenses (a ΔΕΗ bill of the stairwell…). The
 * landlord passes that money on to the providers, so it is not his income. A payment covers the
 * rent first, then the expenses charged with the rent, then the building charges, then VAT; the
 * figures that say «income» count the rent only and the κοινόχρηστα are shown apart:
 *   · «Επισκόπηση»: `totals.income`, `totals.incomeOwed` — rent only; `totals.passThrough
 *     {received, owed, estimate}` — the κοινόχρηστα; the card «ΕΤΗΣΙΑ ΠΡΟΒΟΛΗ» gets the muted row
 *     «Κοινόχρηστα ενοικιαστών» and its note;
 *   · the building: `tenantRentYTD {collected, owed, passThrough {collected, owed}}`; its card
 *     «ΑΠΟ 01/01/<έτος>» gets the muted line «Κοινόχρηστα ενοικιαστών» (received / billed);
 *   · the dashboard's «Συνολικά έσοδα για το έτος» (`overview.totalYearRevenues`) — rent only.
 * WHAT THE TENANT OWES stays the whole bill: `arrears[]` of the overview and the tenant's rent row.
 *
 * ONE tenant (rent 500 €) alone in ONE building of one unit; the month's statement of the building
 * charges him 60 € of an expense, so his bill for this month is 560 €. He pays 530 € on that month,
 * in the payment window's default «auto» way (no allocation): 500 € cover the rent and 30 € the
 * κοινόχρηστα, which still owe 30 €.
 *
 * Every figure is read before and after, so what the other fixtures of the organisation hold does
 * not matter (the building is the spec's own, so its figures are also checked as they are).
 * Self-cleaning: the tenant, the building (its statement goes with it) and the apartment are
 * removed before and after the run, and the run asserts nothing named E2E91- is left.
 *
 * The two tests that open the Greek screens read the rows the screens grew with this change: they
 * need the landlord frontend of the tree under test.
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
  BillBuilding,
  createBillBuilding,
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  parseEuro,
  payByApi,
  removeLedgerFixtures,
  saveStatement,
  serverAndBrowserAgreeOnTheMonth,
  signIn,
  tenantSharesFor
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const RENT = 500;
const COMMON = 60;
const PAYMENT = 530;
// the payment is in the server's order: the rent first, then the κοινόχρηστα
const ON_RENT = RENT;
const ON_COMMON = PAYMENT - RENT;
const CURRENT = monthRef(0);
const THIS_YEAR = CURRENT.year;

const F = {
  tenant: 'E2E91-CommonCharges-Tenant',
  apartment: 'E2E91-CommonCharges-Apt',
  building: 'E2E91-CommonCharges-Bld',
  expense: 'E2E91-Κοινόχρηστα ΔΕΗ',
  atakPrefix: '999911',
  billingId: '999911001',
  afm: '99900091'
};
const FIXTURES = {
  tenants: [F.tenant],
  buildings: [F.building],
  properties: [F.apartment]
};

const LABEL = 'Κοινόχρηστα ενοικιαστών';
const NOTE =
  'Δεν υπολογίζονται στα έσοδα: καλύπτουν τα κοινά έξοδα των κτιρίων.';

test.describe.configure({ timeout: 5 * 60_000 });

let api: APIRequestContext;
let seed: LeaseSeed;
let tenant: LedgerTenant;
let building: BillBuilding;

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

async function getJson(path: string) {
  const r = await api.get(`${GATEWAY}/api/v2${path}`, { headers: auth() });
  expect(r.status(), `GET ${path}`).toBe(200);
  return r.json();
}

/** «1.234,56 €», as the page prints an amount (whitespace is normalised by the matchers). */
function euroText(n: number): string {
  const [whole, decimals] = Math.abs(n).toFixed(2).split('.');
  return `${n < 0 ? '−' : ''}${whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${decimals} €`;
}

// ── what the api says ──────────────────────────────────────────────────────────────

interface OverviewFigures {
  income: number;
  incomeOwed: number;
  received: number;
  owed: number;
  estimate: number;
  /** What the year's months that have come billed on κοινόχρηστα: paid by now + unpaid (`ofYear`). */
  billedToDate: number;
  /** The tenant's entry in `arrears[]` (the list is the ten biggest debts); null = not listed. */
  arrears: number | null;
}

async function overviewOf(): Promise<OverviewFigures> {
  const body = await getJson(`/dashboard/overview/${THIS_YEAR}`);
  const totals = body.totals || {};
  const listed = ((body.arrears || []) as Array<{ name: string; owed: number }>)
    .filter((a) => a.name === F.tenant)
    .map((a) => cents(a.owed));
  return {
    income: cents(num(totals.income)),
    incomeOwed: cents(num(totals.incomeOwed)),
    received: cents(num(totals.passThrough?.received)),
    owed: cents(num(totals.passThrough?.owed)),
    estimate: cents(num(totals.passThrough?.estimate)),
    billedToDate: cents(
      num(totals.ofYear?.passThrough?.settled) +
        num(totals.ofYear?.passThrough?.left)
    ),
    arrears: listed.length ? listed[0] : null
  };
}

interface Tile {
  collected: number;
  owed: number;
  passThrough: { collected: number; owed: number };
}

async function tileOf(): Promise<Tile> {
  const body = await getJson(`/buildings/${building.buildingId}`);
  const ytd = body.tenantRentYTD || {};
  return {
    collected: cents(num(ytd.collected)),
    owed: cents(num(ytd.owed)),
    passThrough: {
      collected: cents(num(ytd.passThrough?.collected)),
      owed: cents(num(ytd.passThrough?.owed))
    }
  };
}

async function yearRevenueOf(): Promise<number> {
  const body = await getJson('/dashboard');
  return cents(num(body.overview?.totalYearRevenues));
}

interface RentRow {
  grandTotal: number;
  payment: number;
  /** Σ `buildingCharges[].amount` of the month. */
  buildingCharges: number;
}

/** The tenant's rent row of this month, as the rents api holds it. */
async function rowOf(): Promise<RentRow> {
  const body = await getJson(`/rents/tenant/${tenant.tenantId}`);
  const rent = ((body.rents || []) as Array<Record<string, any>>).find(
    (r) => Number(r.term) === CURRENT.term
  );
  expect(rent, `the rent of ${CURRENT.ym}`).toBeTruthy();
  return {
    // the rents api flattens the stored `total.grandTotal` / `total.payment` (frontdata.ts)
    grandTotal: cents(num(rent!.totalToPay)),
    payment: cents(num(rent!.payment)),
    buildingCharges: cents(
      ((rent!.buildingCharges || []) as Array<{ amount: number }>).reduce(
        (sum, line) => sum + (Number(line.amount) || 0),
        0
      )
    )
  };
}

interface Snapshot {
  overview: OverviewFigures;
  tile: Tile;
  yearRevenue: number;
  row: RentRow;
}

async function snapshot(): Promise<Snapshot> {
  return {
    overview: await overviewOf(),
    tile: await tileOf(),
    yearRevenue: await yearRevenueOf(),
    row: await rowOf()
  };
}

// ── the run ────────────────────────────────────────────────────────────────────────

/** The overview as it was before the fixture existed (the tenant has no entry yet). */
let beforeFixture: OverviewFigures;
/** After the statement billed him, before the payment. */
let billed: Snapshot;
let afterPayment: Promise<{ before: Snapshot; after: Snapshot }> | undefined;

/**
 * The payment, made once, by the first test that needs it: the figures read right before and right
 * after it. A test that fails does not keep the others from seeing the same payment.
 */
function paid() {
  afterPayment ??= (async () => {
    const before = await snapshot();
    // «auto»: no allocation, as the payment window's default sends it
    await payByApi(api, seed, tenant.tenantId, CURRENT, PAYMENT);
    return { before, after: await snapshot() };
  })();
  return afterPayment;
}

/** The names of this spec's fixtures that the organisation still has (archived tenants included). */
async function leftOver(): Promise<string[]> {
  const left: string[] = [];
  for (const resource of [
    'tenants?includeArchived=true',
    'buildings',
    'properties'
  ]) {
    const body = await getJson(`/${resource}`);
    const rows = (Array.isArray(body) ? body : body.items || []) as Array<{
      name: string;
    }>;
    left.push(...rows.map((x) => x.name).filter((n) => n.startsWith('E2E91-')));
  }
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
  api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  expect(
    await leftOver(),
    'fixtures of an earlier run, after the clean-up'
  ).toEqual([]);

  beforeFixture = await overviewOf();

  // the lease begins this month: this month's row is the tenant's only bill
  tenant = await createLedgerTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.apartment,
    afmFirst8: F.afm,
    rent: RENT,
    monthsBack: 0
  });
  building = await createBillBuilding(api, seed, {
    name: F.building,
    atakPrefix: F.atakPrefix,
    propertyIds: [tenant.propertyId],
    expenseName: F.expense,
    billingId: F.billingId,
    startTerm: CURRENT.term
  });

  // The month's statement: the expense of the building costs 60 € this month and the tenant, the
  // only one in the building (1000 thousandths), is billed all of it on this month's rent.
  const outcome = await saveStatement(
    api,
    seed,
    building,
    CURRENT.term,
    COMMON
  );
  expect(
    outcome.map((o) => [o.tenantName, o.status, o.billedTerm, o.billedAmount]),
    'the statement billed the tenant on this month’s rent'
  ).toEqual([[F.tenant, 'billed', CURRENT.term, COMMON]]);
  expect(
    await tenantSharesFor(api, seed, building.buildingId, CURRENT.term),
    'the building’s «Χρεώσεις»'
  ).toEqual({ [F.tenant]: COMMON });

  billed = await snapshot();
  // the bill holds the κοινόχρηστο line: the rest of this spec reads figures on it
  expect(
    billed.row,
    'the tenant’s bill of this month, before any payment'
  ).toEqual({
    grandTotal: RENT + COMMON,
    payment: 0,
    buildingCharges: COMMON
  });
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

test('91.1 — billed, nothing paid: the rent is income owed, the κοινόχρηστα are pass-through owed', async () => {
  // «Επισκόπηση»: the rent of the new tenant is income still owed, his 60 € are not
  expect
    .soft(
      delta(billed.overview.incomeOwed, beforeFixture.incomeOwed),
      '«Επισκόπηση» totals.incomeOwed (old server: +560)'
    )
    .toBe(RENT);
  expect
    .soft(
      delta(billed.overview.owed, beforeFixture.owed),
      '«Επισκόπηση» totals.passThrough.owed (old server: undefined)'
    )
    .toBe(COMMON);
  expect
    .soft(
      delta(billed.overview.income, beforeFixture.income),
      '«Επισκόπηση» totals.income'
    )
    .toBe(0);
  expect
    .soft(
      delta(billed.overview.received, beforeFixture.received),
      '«Επισκόπηση» totals.passThrough.received (old server: undefined)'
    )
    .toBe(0);
  // the building is the spec's own: its figures as they are
  expect
    .soft(
      billed.tile,
      'the building’s tenantRentYTD (old server: owed 560, no passThrough)'
    )
    .toEqual({
      collected: 0,
      owed: RENT,
      passThrough: { collected: 0, owed: COMMON }
    });
  // what the tenant owes is the whole bill
  expect
    .soft(billed.overview.arrears, '«Επισκόπηση» arrears[]: his whole bill')
    .toBe(RENT + COMMON);
});

test('91.2 — «Επισκόπηση»: 530 € paid count 500 € as income and 30 € as κοινόχρηστα', async () => {
  const { before, after } = await paid();
  const o = { before: before.overview, after: after.overview };

  expect
    .soft(
      delta(o.after.income, o.before.income),
      'totals.income: cash received on the year’s rows (old server: +530)'
    )
    .toBe(ON_RENT);
  expect
    .soft(
      delta(o.after.received, o.before.received),
      'totals.passThrough.received (old server: undefined)'
    )
    .toBe(ON_COMMON);
  expect
    .soft(
      delta(o.after.incomeOwed, o.before.incomeOwed),
      'totals.incomeOwed: the rent is paid, nothing of it is owed (old server: −530)'
    )
    .toBe(-RENT);
  expect
    .soft(
      delta(o.after.owed, o.before.owed),
      'totals.passThrough.owed (old server: undefined)'
    )
    .toBe(-ON_COMMON);
  // 60 € billed, 30 € still owed after the payment — against the organisation before the tenant
  expect
    .soft(
      delta(o.after.owed, beforeFixture.owed),
      'the κοινόχρηστα still owed: 30 € after the payment, against 60 € before it'
    )
    .toBe(COMMON - ON_COMMON);
  // the two kinds of «owed» together are the debt: it fell by the whole payment
  expect
    .soft(
      delta(
        o.after.incomeOwed + o.after.owed,
        o.before.incomeOwed + o.before.owed
      ),
      'incomeOwed + passThrough.owed fell by the whole 530 €'
    )
    .toBe(-PAYMENT);
});

test('91.3 — the building: collected and owed are the rent; the κοινόχρηστα have their own pair', async () => {
  const { before, after } = await paid();
  expect
    .soft(
      delta(after.tile.collected, before.tile.collected),
      'tenantRentYTD.collected (old server: +530)'
    )
    .toBe(ON_RENT);
  expect
    .soft(
      delta(after.tile.owed, before.tile.owed),
      'tenantRentYTD.owed (old server: −530)'
    )
    .toBe(-RENT);
  expect
    .soft(
      delta(
        after.tile.passThrough.collected,
        before.tile.passThrough.collected
      ),
      'tenantRentYTD.passThrough.collected (old server: undefined)'
    )
    .toBe(ON_COMMON);
  expect
    .soft(
      delta(after.tile.passThrough.owed, before.tile.passThrough.owed),
      'tenantRentYTD.passThrough.owed (old server: undefined)'
    )
    .toBe(-ON_COMMON);
  // the building is the spec's own, so the tile as it is
  expect
    .soft(after.tile, 'the building’s tenantRentYTD after the payment')
    .toEqual({
      collected: RENT,
      owed: 0,
      passThrough: { collected: ON_COMMON, owed: COMMON - ON_COMMON }
    });
});

test('91.4 — the dashboard tile «Συνολικά έσοδα για το έτος» counts the rent only', async () => {
  const { before, after } = await paid();
  expect(
    delta(after.yearRevenue, before.yearRevenue),
    'overview.totalYearRevenues (old server: +530)'
  ).toBe(ON_RENT);
});

test('91.5 — what the tenant owes stays the whole bill: the debt moved by the whole 530 €', async () => {
  const { before, after } = await paid();
  // his entry in the list of debts: 560 € before, 30 € after
  expect
    .soft(before.overview.arrears, 'arrears[]: his bill before the payment')
    .toBe(RENT + COMMON);
  expect
    .soft(after.overview.arrears, 'arrears[]: what is left after the payment')
    .toBe(RENT + COMMON - PAYMENT);
  // the rent row: the bill is the same, the payment is whole, the κοινόχρηστα line is still there
  expect.soft(before.row, 'the rent row before the payment').toEqual({
    grandTotal: RENT + COMMON,
    payment: 0,
    buildingCharges: COMMON
  });
  expect.soft(after.row, 'the rent row after the payment').toEqual({
    grandTotal: RENT + COMMON,
    payment: PAYMENT,
    buildingCharges: COMMON
  });
});

// ── the Greek screens ──────────────────────────────────────────────────────────────

test('91.6 — «Επισκόπηση» (el): the muted row «Κοινόχρηστα ενοικιαστών» and its note', async ({
  page
}) => {
  await paid();
  const { overview } = await snapshot();
  expect(
    overview.received,
    'the row has something to show'
  ).toBeGreaterThanOrEqual(ON_COMMON);

  await signIn(page);
  await page.goto(`el/${enc(seed.realmName)}/overview/${THIS_YEAR}`);
  await expect(
    page.getByText('Ληξιπρόθεσμες οφειλές ανά ενοικιαστή').first(),
    'the overview page'
  ).toBeVisible({ timeout: 60_000 });

  // the row, once, and the note under it
  const label = page.getByText(LABEL, { exact: true });
  await expect(label, `the row «${LABEL}»`).toHaveCount(1, { timeout: 60_000 });
  await expect(page.getByText(NOTE, { exact: true }), 'its note').toHaveCount(
    1
  );

  // billed to date (paid + unpaid) | the estimate alone | total: the three figures of the other rows
  const cells = label.locator('xpath=ancestor::tr[1]').locator('td');
  await expect(cells, 'the label and the three figures').toHaveCount(4);
  const total = cents(overview.billedToDate + overview.estimate);
  await expect(cells.nth(1), 'first figure: billed to date').toHaveText(
    euroText(overview.billedToDate)
  );
  await expect(cells.nth(2), 'second figure: the estimate alone').toHaveText(
    euroText(overview.estimate)
  );
  await expect(cells.nth(3), 'third figure: total').toHaveText(euroText(total));
  // the same figure, read as a number: the api's, whatever else the organisation holds
  expect(parseEuro(await cells.nth(1).innerText())).toBe(overview.billedToDate);
});

/** The text of the line that holds the label: the first ancestor of the label with an amount in it. */
async function lineOfLabel(page: Page): Promise<string> {
  return page.getByText(LABEL, { exact: true }).evaluate((el) => {
    let node: Element | null = el;
    while (node && !/€/.test(node.textContent || '')) node = node.parentElement;
    return (node?.textContent || '').replace(/\s+/g, ' ').trim();
  });
}

test('91.7 — the building page (el): the line «Κοινόχρηστα ενοικιαστών» reads received / billed', async ({
  page
}) => {
  await paid();
  const tile = await tileOf();
  // the figures of the line are the api's: received, and billed = received + still owed
  expect(tile.passThrough, 'the api’s figures for the line').toEqual({
    collected: ON_COMMON,
    owed: COMMON - ON_COMMON
  });

  await signIn(page);
  await page.goto(`el/${enc(seed.realmName)}/buildings/${building.buildingId}`);
  const foot = page.getByText('Ανεξόφλητο έως σήμερα');
  await expect(foot, 'the right foot of the rent bar').toBeVisible({
    timeout: 60_000
  });
  // the rent bar is the rent only: 500 € collected, nothing of the rent owed (old server: 30,00 €)
  expect(
    parseEuro((await foot.innerText()).split(':')[1]),
    'the rent bar’s «Ανεξόφλητο έως σήμερα»'
  ).toBe(0);

  await expect(
    page.getByText(LABEL, { exact: true }),
    `the line «${LABEL}»`
  ).toHaveCount(1, { timeout: 60_000 });
  const billedAll = cents(tile.passThrough.collected + tile.passThrough.owed);
  const figures = `${euroText(tile.passThrough.collected)} / ${euroText(billedAll)}`;
  expect(await lineOfLabel(page), 'the line: received / billed').toMatch(
    new RegExp(
      `^${LABEL}:?\\s*${figures.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
    )
  );
});
