/**
 * The building page, «Ετήσια προβολή», row «Έξοδα ιδιοκτήτη», and the owner bar of the card
 * «Από 01/01/<έτος>» (order F2QB): the page PRINTS what the server answers for the building —
 * the months that have come under «(έως <μήνα>)», the estimate of the rest under «(εκτ.)», the
 * two added under «Σύνολο», line by line — and the bar counts this year's months: what the owners
 * still owe for earlier years is the line «Οφειλή προηγούμενων ετών» under it (order OB).
 *
 * It used to print the whole year under «(έως <μήνα>)», a literal 0 under «(εκτ.)», no line for
 * the owner portion of a one-time expense, and a bar made of this year's stored rows only: a
 * row of last year that nobody paid was in no figure of the page.
 *
 * ONE building of the test organisation, seeded in the database (the API rightly refuses a row
 * of last year and a unit with a named owner on its own terms): one apartment of one owner, a
 * fixed owner amount of 100 a month from January of this year to December of the next, a
 * one-time owner expense of 75 in the current month, and one owner row of December of last year,
 * 300, that nobody has paid. With N the months of this year that have come (this month
 * included), whatever month the suite runs in:
 *   · the fixed expense: 100 × N | 100 × (12 − N) | 1.200
 *   · the one-time expense: 75 | 0 | 75   (its own line, under its own name)
 *   · «Έξοδα ιδιοκτήτη»: the two added, with the minus of a cost; «Καθαρό» the same, negative
 *   · the answer's `owed` is the owner's «Οφειλές» of the owners' list — the 300 of last year in
 *     it; on the bar «Οφειλές ιδιοκτητών» is this year's (`thisYear.owed`: 0, the fixture stores no
 *     owner row of this year), «Εξοφλημένα» 0, the figure beside the bar their sum, and the line
 *     «Οφειλή προηγούμενων ετών» the 300 of last year
 * Each is read on the Greek screen (`el`), beside the building's own answer.
 *
 * Self-cleaning: the building is removed before and after the run.
 */
import { expect, request, test } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import { ensureSeed } from './lib/api';
import type { SeedHandles } from './lib/api';
import { mongoExec } from './lib/mongoExec';
import {
  monthRef,
  parseEuro,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const BID = 'aa0000000000000000000090';
const BUILDING = 'E2E90-OwnerYear';
const FIXED = 'E2E90-Fixed';
const ONE_TIME = 'E2E90-OneTime';
const OWNER = 'E2E90-Owner';
const FIXED_AMOUNT = 100;
const ONE_TIME_AMOUNT = 75;
const LAST_YEAR_AMOUNT = 300;
const NOW = monthRef(0);
// the months of this year that have come, the current one included
const COME = NOW.month;
const TO_COME = 12 - COME;

test.describe.configure({ mode: 'serial', timeout: 3 * 60_000 });

let seed: SeedHandles;
let api: APIRequestContext;
const enc = encodeURIComponent;
const q = (s: string) => s.replace(/"/g, '\\"');
const cents = (n: number) => Math.round(n * 100) / 100 + 0;
// the card prints a cost with a minus; a zero has none
const cost = (n: number) => cents(-n);
const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});

function seedBuilding() {
  const lastYearTerm = Number(`${NOW.year - 1}120100`);
  return mongoExec(`
    var r = db.realms.findOne({name: "${q(seed.realmName)}"});
    if (!r) { print("NO_REALM"); quit(); }
    var rid = String(r._id.valueOf());
    db.buildings.deleteOne({_id: ObjectId("${BID}")});
    db.buildings.insertOne({
      _id: ObjectId("${BID}"), realmId: rid, name: "${BUILDING}", atakPrefix: "E2E90",
      address: { street1: "ΟΔΟΣ ΒΗΤΑ 90", city: "ΔΟΚΙΜΑΙ", zipCode: "00000" },
      units: [
        { _id: ObjectId(), atakNumber: "E2E90-U1", isManaged: true, occupancyType: "vacant",
          propertyId: "aa0000000000000000009001", generalThousandths: 1000,
          heatingThousandths: 0, elevatorThousandths: 0, surface: 60, monthlyCharges: [],
          owners: [{ name: "${OWNER}", taxId: "999000090", percentage: 100, type: "external" }] }
      ],
      expenses: [
        { _id: ObjectId("aa0000000000000000009011"), name: "${FIXED}", type: "other",
          amount: ${FIXED_AMOUNT}, ownerAmount: ${FIXED_AMOUNT}, trackOwnerExpense: true,
          allocationMethod: "general_thousandths", isRecurring: true,
          startTerm: ${NOW.year}010100, endTerm: ${NOW.year + 1}120100,
          customAllocations: [], chargeOwnerWhenVacant: false },
        { _id: ObjectId("aa0000000000000000009012"), name: "${ONE_TIME}", type: "other",
          amount: ${ONE_TIME_AMOUNT}, ownerAmount: ${ONE_TIME_AMOUNT}, trackOwnerExpense: true,
          allocationMethod: "general_thousandths", isRecurring: false,
          startTerm: ${NOW.term}, endTerm: ${NOW.term},
          customAllocations: [], chargeOwnerWhenVacant: false }
      ],
      repairs: [],
      ownerMonthlyExpenses: [
        { _id: ObjectId(), expenseId: "aa0000000000000000009011", term: ${lastYearTerm},
          amount: ${LAST_YEAR_AMOUNT}, source: "expense", description: "${FIXED}",
          payments: [], paid: false, paidDate: null }
      ],
      createdDate: new Date(), updatedDate: new Date(), __v: 0
    });
    print("seeded");
  `);
}

function removeBuilding() {
  mongoExec(
    `db.buildings.deleteOne({_id: ObjectId("${BID}")}); print("cleaned");`
  );
}

type OwnerYear = {
  year: number;
  month: number;
  toDate: number;
  toCome: number;
  total: number;
  expenses: Array<{
    name: string;
    toDate: number;
    toCome: number;
    total: number;
  }>;
  owed: number;
  paid: number;
  // absent on an api before order OB
  thisYear: { year: number; owed: number; earlierYears: number };
};
async function ownerYearOfApi(): Promise<OwnerYear> {
  const r = await api.get(`${GATEWAY}/api/v2/buildings/${BID}`, {
    headers: auth()
  });
  expect(r.status(), 'GET the building').toBe(200);
  return (await r.json()).ownerYear;
}
// what the owners' list says the one owner of the fixture owes today, earlier years included
async function ownerOwedOfList(): Promise<number> {
  const r = await api.get(`${GATEWAY}/api/v2/owners`, { headers: auth() });
  expect(r.status(), 'GET the owners').toBe(200);
  const list = (await r.json()) as Array<{
    name: string;
    totalOutstanding: number;
  }>;
  const mine = list.filter((o) => o.name === OWNER);
  expect(mine, 'the owner of the fixture is in the list').toHaveLength(1);
  return mine[0].totalOutstanding;
}

/** The projection table of the card «Ετήσια προβολή» (the one with the column «Σύνολο»). */
const projection = (page: Page) =>
  page
    .locator('table')
    .filter({ has: page.locator('th', { hasText: /^Σύνολο$/ }) })
    .first();

/** The three cells of a row of the card, as the numbers the landlord reads. */
async function rowOf(page: Page, label: string): Promise<number[]> {
  // a line that opens (▸) carries its chevron in the same cell: match the text, not the cell
  const row = projection(page).locator('tr', {
    has: page.locator('td', { hasText: label })
  });
  await expect(row, `the row «${label}» of «Ετήσια προβολή»`).toHaveCount(1, {
    timeout: 60_000
  });
  const texts = await row.locator('td').allInnerTexts();
  return texts.slice(1, 4).map(parseEuro);
}

async function openBuilding(page: Page) {
  await page.goto(`el/${enc(seed.realmName)}/buildings/${BID}`);
  await expect(page.locator('[data-cy=overviewTab]')).toBeVisible({
    timeout: 60_000
  });
  await expect(
    page.getByText('Ετήσια προβολή').first(),
    'the card «Ετήσια προβολή»'
  ).toBeVisible({ timeout: 60_000 });
}

async function readCard(page: Page) {
  // the headline row first: the table fills in after the first paint
  const owner = await rowOf(page, 'Έξοδα ιδιοκτήτη');
  return {
    owner,
    fixed: await rowOf(page, FIXED),
    oneTime: await rowOf(page, ONE_TIME),
    net: await rowOf(page, 'Καθαρό')
  };
}

test.beforeAll(async () => {
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
  test.skip(
    mongoExec('print("ok")') === null,
    'No access to the mongo of the stack: the fixture is seeded in the database.'
  );
  if (!process.env.TEST_EMAIL || !process.env.TEST_PASSWORD) {
    throw new Error(
      'Missing TEST_EMAIL/TEST_PASSWORD. Expected .secrets/cypress-test-account.'
    );
  }
  api = await request.newContext();
  seed = await ensureSeed(api);
  removeBuilding();
  const out = seedBuilding();
  expect(String(out), 'seed the building').toContain('seeded');
});

test.afterAll(async () => {
  if (api) {
    removeBuilding();
    await api.dispose();
  }
});

test('90.1 — «Έξοδα ιδιοκτήτη»: the months that have come, the estimate of the rest, the year once — line by line', async ({
  page
}) => {
  const answer = await ownerYearOfApi();
  expect([answer.year, answer.month], 'the answer is of this month').toEqual([
    NOW.year,
    NOW.month
  ]);
  // what the server answers: the fixed expense for every month, the one-time one in its month
  expect([answer.toDate, answer.toCome, answer.total]).toEqual([
    cents(FIXED_AMOUNT * COME + ONE_TIME_AMOUNT),
    cents(FIXED_AMOUNT * TO_COME),
    cents(FIXED_AMOUNT * 12 + ONE_TIME_AMOUNT)
  ]);

  await signIn(page);
  await openBuilding(page);
  const card = await readCard(page);
  // the row prints a cost with a minus
  expect(card.owner, '«Έξοδα ιδιοκτήτη»').toEqual([
    cost(FIXED_AMOUNT * COME + ONE_TIME_AMOUNT),
    cost(FIXED_AMOUNT * TO_COME),
    cost(FIXED_AMOUNT * 12 + ONE_TIME_AMOUNT)
  ]);
  expect(card.fixed, `«${FIXED}»`).toEqual([
    cents(FIXED_AMOUNT * COME),
    cents(FIXED_AMOUNT * TO_COME),
    cents(FIXED_AMOUNT * 12)
  ]);
  // the owner portion of a one-time expense has a line of its own, under its own name
  expect(card.oneTime, `«${ONE_TIME}»`).toEqual([
    ONE_TIME_AMOUNT,
    0,
    ONE_TIME_AMOUNT
  ]);
  // the lines add up to the row in every column
  for (let i = 0; i < 3; i++)
    expect(
      cents(card.fixed[i] + card.oneTime[i]),
      `the lines add up to the row, column ${i + 1}`
    ).toBe(cost(card.owner[i]));
  // «Καθαρό» follows in every column: this building lets nothing
  expect(card.net, '«Καθαρό»').toEqual(card.owner);

  // the header month is the organisation's: «(έως <μήνα>)» of the answer's month
  const MONTHS = [
    'Ιανουαρίου',
    'Φεβρουαρίου',
    'Μαρτίου',
    'Απριλίου',
    'Μαΐου',
    'Ιουνίου',
    'Ιουλίου',
    'Αυγούστου',
    'Σεπτεμβρίου',
    'Οκτωβρίου',
    'Νοεμβρίου',
    'Δεκεμβρίου'
  ];
  await expect(
    projection(page).locator('th').nth(1),
    'the month of the header'
  ).toHaveText(`(έως ${MONTHS[answer.month - 1]})`);
});

test('90.2 — the owner bar: «Οφειλές ιδιοκτητών» is this year’s, the unpaid row of last year is the line «Οφειλή προηγούμενων ετών»', async ({
  page
}) => {
  const answer = await ownerYearOfApi();
  const listed = await ownerOwedOfList();
  // what the owners' list says the owner owes today is what the answer says
  expect(answer.owed, 'the building’s owed = the owner’s «Οφειλές»').toBe(
    listed
  );
  expect(answer.paid, 'nothing is paid').toBe(0);
  // the answer tells this year's months from the earlier years: the fixture stores no owner row of
  // this year, so nothing of this year is owed and the row of last year is the earlier years
  expect(answer.thisYear, 'the answer carries `thisYear`').toBeDefined();
  const thisYear = answer.thisYear;
  expect(
    [thisYear.year, thisYear.owed, thisYear.earlierYears],
    'this year owes nothing; last year’s row is the earlier years'
  ).toEqual([NOW.year, 0, LAST_YEAR_AMOUNT]);
  expect(
    cents(thisYear.owed + thisYear.earlierYears),
    'the two add up to `owed`'
  ).toBe(answer.owed);

  await signIn(page);
  await openBuilding(page);
  const owed = page.getByText(/Οφειλές ιδιοκτητών:\s*[\d.,]+\s*€/).first();
  await expect(owed, 'the bar is drawn: last year is owed').toBeVisible({
    timeout: 60_000
  });
  expect(
    parseEuro((await owed.innerText()).split(':')[1]),
    '«Οφειλές ιδιοκτητών» is this year’s'
  ).toBe(thisYear.owed);
  const paid = page.getByText(/Εξοφλημένα:\s*[\d.,]+\s*€/).first();
  expect(
    parseEuro((await paid.innerText()).split(':')[1]),
    '«Εξοφλημένα»'
  ).toBe(0);
  // «0,00 € / <paid + this year's owed>»: the figure beside the bar is their sum
  const beside = page.getByText(/^[\d.,]+\s*€\s*\/\s*[\d.,]+\s*€$/).first();
  const [first, second] = (await beside.innerText())
    .split('/')
    .map((s) => parseEuro(s));
  expect([first, second], 'paid / (paid + this year’s owed)').toEqual([
    0,
    cents(answer.paid + thisYear.owed)
  ]);
  // the row of last year: the line under the bar
  const earlier = page
    .getByText(/Οφειλή προηγούμενων ετών:\s*[\d.,]+\s*€/)
    .first();
  await expect(earlier, 'the line of the earlier years').toBeVisible();
  expect(
    parseEuro((await earlier.innerText()).split(':')[1]),
    '«Οφειλή προηγούμενων ετών» is last year’s row'
  ).toBe(LAST_YEAR_AMOUNT);
});

test('90.3 — the figures hold after the page is left and opened again', async ({
  page
}) => {
  await signIn(page);
  await openBuilding(page);
  const before = await readCard(page);
  await page.goto(`el/${enc(seed.realmName)}/buildings`);
  await page.waitForTimeout(1000);
  await openBuilding(page);
  expect(await readCard(page), 'the same figures after a refetch').toEqual(
    before
  );
  await expect(
    page.getByText(/Οφειλές ιδιοκτητών:\s*[\d.,]+\s*€/).first()
  ).toBeVisible({ timeout: 60_000 });
});
