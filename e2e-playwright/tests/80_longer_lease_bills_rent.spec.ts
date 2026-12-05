/**
 * A LEASE THAT IS MADE LONGER BILLS RENT FOR THE MONTHS IT ADDS.
 *
 * A landlord renews a lease in one of two ways, and until 2026-11 both lost rent without
 * a word:
 *
 *   · the import of the renewal PDF with the strategy «Επέκταση»
 *     (`POST /tenants/:id/extend-lease`): the lease's begin was moved to the renewal's own
 *     start — the months before it left the ledger with the debt they carried, or the
 *     import was refused when one of them held a payment — and the months it added billed
 *     nothing, because each apartment's own occupancy window stayed at the old end;
 *   · the tenant's form, tab «Μίσθωση»: a later «Ημερομηνία λήξης» left the apartment's
 *     «Λήξη εγκατάστασης» at the old date, showed «… μήνες αυτής της μίσθωσης θα
 *     χρεωθούν 0 €» and saved anyway.
 *
 * THE RULE NOW: an extension never moves the begin, is refused unless it makes the lease
 * longer, and carries along every apartment (and its own expenses) whose window reached
 * the old end; one the landlord made narrower on purpose stays as it was, and the form
 * still says so. The form moves the same windows when a lease date is changed.
 *
 *   1. «renewal after the old end»: three unpaid months, renewed for a year → the old
 *      months and their 1.500 € stay, the first added month shows 500 € and the debt;
 *   2. «a paid-up tenant can be renewed»: the same, with every old month paid (the
 *      import was refused before);
 *   3. «the form»: a later end date, nothing else touched → no «θα χρεωθούν 0 €» box,
 *      and after the save the added months bill 500 € and the schedule lists «Ενοίκιο»;
 *   4. «a narrower window stays»: the new end is TYPED, month first and then the year, and
 *      the month passes through the apartment's own date; an apartment that leaves two
 *      months early keeps its date and its box, and bills nothing in the added months;
 *   5. «not longer is refused»: an end on the current end → 422, nothing written.
 *
 * The leases of these tenants are billed by the month (a «years» lease would change the
 * tenant's frequency when the form saves). Self-cleaning: tenants, apartments and the
 * lease are removed before and after the run; tax numbers are from the reserved band.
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
  createDatedTenant,
  editTenant,
  ledgerOf,
  LedgerMonth,
  MonthRef,
  monthRef,
  openRents,
  readRentRow,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const RENT = 500;
const SEARCH = 'E2E-LONGERLEASE';
const NAMES = {
  renewal: `${SEARCH}-Renewal`,
  paid: `${SEARCH}-Paid`,
  form: `${SEARCH}-Form`,
  narrow: `${SEARCH}-Narrow`,
  refused: `${SEARCH}-Refused`,
  oneTime: `${SEARCH}-OneTime`,
  stopped: `${SEARCH}-Stopped`
};
const AFM_FIRST8 = {
  renewal: '99900050',
  paid: '99900051',
  form: '99900052',
  narrow: '99900053',
  refused: '99900054',
  oneTime: '99900055',
  stopped: '99900056'
};
const LEASE_NAME = `${SEARCH}-12m`;

/** The months as the schedule prints them (the nominative of moment's Greek locale). */
const GREEK_MONTHS = [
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
const FIXTURES = {
  tenants: Object.values(NAMES),
  properties: Object.values(NAMES).map((name) => `${name}-Apt`)
};

// Not serial: each test owns its tenant, and a red one must not hide the others.
test.describe.configure({ timeout: 5 * 60_000 });

let seed: LeaseSeed;
const tenantIds: Record<string, string> = {};

const auth = (s: LeaseSeed) => ({
  Authorization: `Bearer ${s.token}`,
  'Content-Type': 'application/json',
  organizationid: s.realmId
});

/** `31/12/2027` → `2027-12-31`, the way a date input holds it. */
const inputDate = (ddmmyyyy: string) => ddmmyyyy.split('/').reverse().join('-');

/** What a month bills for its own rent, before anything it carried in. */
const ownRent = (month: LedgerMonth) =>
  Math.round((month.totalToPay - month.balance) * 100) / 100;

const monthsOf = (from: number, to: number): MonthRef[] =>
  Array.from({ length: to - from + 1 }, (_, i) => monthRef(from + i));

interface StoredTenant {
  __v: number;
  taxId: string;
  beginDate: string;
  endDate: string;
  leaseHistory?: unknown[];
  properties: Array<{
    entryDate: string;
    exitDate: string;
    expenses?: Array<{ beginDate: string; endDate: string }>;
  }>;
}

async function readTenant(
  api: APIRequestContext,
  id: string
): Promise<StoredTenant> {
  const r = await api.get(`${GATEWAY}/api/v2/tenants/${id}`, {
    headers: auth(seed)
  });
  expect(r.status(), `read tenant ${id}`).toBe(200);
  return (await r.json()) as StoredTenant;
}

/** The import's «Επέκταση», as the dialog sends it. */
async function extendLease(
  api: APIRequestContext,
  key: keyof typeof NAMES,
  validityStart: string,
  validityEnd: string
) {
  const tenant = await readTenant(api, tenantIds[key]);
  return api.post(`${GATEWAY}/api/v2/tenants/${tenantIds[key]}/extend-lease`, {
    headers: auth(seed),
    data: {
      __v: tenant.__v,
      validityStart,
      validityEnd,
      declarationNumber: `E2E-LONGER-${key}`,
      tenants: [{ name: NAMES[key], taxId: tenant.taxId }]
    }
  });
}

async function ensureMonthsLease(api: APIRequestContext): Promise<string> {
  const list = await api.get(`${GATEWAY}/api/v2/leases`, {
    headers: auth(seed)
  });
  expect(list.status(), 'list leases').toBe(200);
  const found = ((await list.json()) as Array<{ _id: string; name: string }>)
    .filter((lease) => lease.name === LEASE_NAME)
    .pop();
  if (found) return found._id;
  const created = await api.post(`${GATEWAY}/api/v2/leases`, {
    headers: auth(seed),
    data: {
      name: LEASE_NAME,
      description: 'E2E',
      numberOfTerms: 12,
      timeRange: 'months',
      active: true
    }
  });
  expect(
    [200, 201],
    `create lease: ${await created.text().catch(() => '')}`
  ).toContain(created.status());
  return ((await created.json()) as { _id: string })._id;
}

/** A three-month lease that ended last month, one apartment at RENT. */
async function createEndedLease(
  api: APIRequestContext,
  key: keyof typeof NAMES,
  markPastPaid: boolean
) {
  const created = await createDatedTenant(api, seed, {
    tenantName: NAMES[key],
    propertyName: `${NAMES[key]}-Apt`,
    afmFirst8: AFM_FIRST8[key],
    rent: RENT,
    begin: monthRef(-3),
    end: monthRef(-1),
    markPastPaid
  });
  tenantIds[key] = created.tenantId;
}

/**
 * A lease with one monthly expense of 40 € over all of it. The expense is added after the
 * tenant is created, and a month that is over keeps what it was billed: the leases here
 * begin in `from`, so that no month of the expense is over.
 */
async function createWithExpense(
  api: APIRequestContext,
  key: 'oneTime' | 'stopped',
  from: number,
  to: number
) {
  const created = await createDatedTenant(api, seed, {
    tenantName: NAMES[key],
    propertyName: `${NAMES[key]}-Apt`,
    afmFirst8: AFM_FIRST8[key],
    rent: RENT,
    begin: monthRef(from),
    end: monthRef(to),
    markPastPaid: false
  });
  tenantIds[key] = created.tenantId;
  await editTenant(api, seed, created.tenantId, (body) => {
    (body.properties[0] as unknown as { expenses: unknown[] }).expenses = [
      {
        title: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        amount: 40,
        beginDate: monthRef(from).day(1),
        endDate: monthRef(to).lastDay
      }
    ];
  });
}

/** What every month of the ledger bills as expenses, by term. */
async function chargesOf(api: APIRequestContext, tenantId: string) {
  const r = await api.get(`${GATEWAY}/api/v2/rents/tenant/${tenantId}`, {
    headers: auth(seed)
  });
  expect(r.status(), `ledger of ${tenantId}`).toBe(200);
  const rents = ((await r.json()).rents || []) as Array<{
    term: number;
    charges?: Array<{ amount: number }>;
  }>;
  return rents
    .sort((a, b) => a.term - b.term)
    .map((m) => ({
      term: m.term,
      charges: (m.charges || []).map((c) => c.amount)
    }));
}

/** The tenant's page → «Επεξεργασία» → «Συνέχεια» → tab «Μίσθωση». */
async function openLeaseForm(page: Page, tenantId: string) {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/tenants/${tenantId}`
  );
  await page.getByRole('button', { name: 'Επεξεργασία', exact: true }).click();
  await page.getByRole('button', { name: 'Συνέχεια', exact: true }).click();
  await page.getByRole('tab', { name: 'Μίσθωση', exact: true }).click();
  await expect(
    page.getByLabel('Ημερομηνία λήξης', { exact: true })
  ).toBeVisible();
}

/** «Ημερομηνίες μεταβίβασης εντός μίσθωσης»: open when the window is not the lease's. */
async function showOccupancyDates(page: Page) {
  const ends = page.getByLabel('Λήξη εγκατάστασης', { exact: true });
  if (!(await ends.isVisible())) {
    await page.locator('[data-cy=customizeDates-0]').click();
  }
  await expect(ends).toBeVisible();
}

const zeroBillBox = (page: Page) =>
  page.getByText(/αυτής της μίσθωσης θα (χρεωθούν|χρεωθεί) 0 €/);

/** «Αποθήκευση» of the lease form, and the answer of the server. */
async function saveLeaseForm(page: Page) {
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === 'PATCH' &&
      /\/api\/v2\/tenants\/[0-9a-f]{24}$/.test(r.url())
  );
  await page
    .locator('form')
    .filter({ has: page.locator('#endDate') })
    .getByRole('button', { name: 'Αποθήκευση', exact: true })
    .click();
  expect((await saved).status(), 'the tenant form is saved').toBe(200);
}

test.beforeAll(async () => {
  test.setTimeout(4 * 60_000);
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
  const base = await ensureSeedLease(api);
  seed = base;
  await removeLedgerFixtures(api, seed, FIXTURES);
  seed = { ...base, leaseId: await ensureMonthsLease(api) };
  await createEndedLease(api, 'renewal', false);
  await createEndedLease(api, 'paid', true);
  await createEndedLease(api, 'refused', false);
  const form = await createDatedTenant(api, seed, {
    tenantName: NAMES.form,
    propertyName: `${NAMES.form}-Apt`,
    afmFirst8: AFM_FIRST8.form,
    rent: RENT,
    begin: monthRef(-1),
    end: monthRef(2),
    markPastPaid: false
  });
  tenantIds.form = form.tenantId;
  // NEXT calendar year, January to December; the apartment leaves on 31/10, two months
  // before the end: the case of a window that was made narrower on purpose. Next year, not
  // this one: a month that has closed keeps what it billed, so in December a lease of this
  // year would keep November's rent after the window is narrowed, whatever the form does.
  const narrow = await createDatedTenant(api, seed, {
    tenantName: NAMES.narrow,
    propertyName: `${NAMES.narrow}-Apt`,
    afmFirst8: AFM_FIRST8.narrow,
    rent: RENT,
    begin: monthRef(13 - monthRef(0).month),
    end: monthRef(24 - monthRef(0).month),
    markPastPaid: false
  });
  tenantIds.narrow = narrow.tenantId;
  await createWithExpense(api, 'oneTime', 0, 2);
  await createWithExpense(api, 'stopped', 0, 2);
  await editTenant(api, seed, tenantIds.narrow, (body) => {
    body.properties.forEach(
      (p) => (p.exitDate = monthRef(22 - monthRef(0).month).lastDay)
    );
  });
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  const leases = await api.get(`${GATEWAY}/api/v2/leases`, {
    headers: auth(seed)
  });
  for (const lease of (
    (await leases.json()) as Array<{
      _id: string;
      name: string;
    }>
  ).filter(({ name }) => name === LEASE_NAME)) {
    await api.delete(`${GATEWAY}/api/v2/leases/${lease._id}`, {
      headers: auth(seed)
    });
  }
  await api.dispose();
});

test('«renewal after the old end»: the old months and their debt stay, the added months bill rent', async ({
  page
}) => {
  const api = await request.newContext();
  const before = await readTenant(api, tenantIds.renewal);
  const answer = await extendLease(
    api,
    'renewal',
    monthRef(0).day(1),
    monthRef(11).lastDay
  );
  expect(
    answer.status(),
    `the renewal is accepted: ${await answer.text().catch(() => '')}`
  ).toBe(200);

  const after = await readTenant(api, tenantIds.renewal);
  expect(after.beginDate, 'the begin of the lease did not move').toBe(
    before.beginDate
  );
  expect(after.endDate, 'the end is the renewal’s end').toBe(
    monthRef(11).lastDay
  );
  expect(after.properties[0].exitDate, 'the apartment follows the end').toBe(
    monthRef(11).lastDay
  );

  const { months } = await ledgerOf(api, seed, tenantIds.renewal);
  expect(
    months.map((m) => m.term),
    'the three old months, then the twelve added ones'
  ).toEqual(monthsOf(-3, 11).map((m) => m.term));
  expect(
    months.slice(0, 3).map((m) => m.totalToPay),
    'the old months still owe what they owed'
  ).toEqual([RENT, RENT * 2, RENT * 3]);
  expect(
    months.slice(3).map(ownRent),
    'each added month bills the rent'
  ).toEqual(Array(12).fill(RENT));
  await api.dispose();

  await signIn(page);
  await openRents(page, seed.realmName, monthRef(0), SEARCH);
  const row = await readRentRow(page, NAMES.renewal);
  expect(
    {
      monthly: row.monthly,
      previousBalance: row.previousBalance,
      totalDue: row.totalDue
    },
    'the first added month on the rents page: the rent, and the three months owed'
  ).toEqual({
    monthly: RENT,
    previousBalance: RENT * 3,
    totalDue: RENT * 4
  });
});

test('«a paid-up tenant can be renewed»: the months that were paid stay paid, the added months bill rent', async ({
  page
}) => {
  const api = await request.newContext();
  const answer = await extendLease(
    api,
    'paid',
    monthRef(0).day(1),
    monthRef(11).lastDay
  );
  expect(
    answer.status(),
    `the renewal is accepted: ${await answer.text().catch(() => '')}`
  ).toBe(200);

  const { months } = await ledgerOf(api, seed, tenantIds.paid);
  expect(months.map((m) => m.term)).toEqual(
    monthsOf(-3, 11).map((m) => m.term)
  );
  expect(
    months.slice(0, 3).map((m) => m.payment),
    'the three paid months keep their payment'
  ).toEqual([RENT, RENT, RENT]);
  expect(
    months.slice(3).map(ownRent),
    'each added month bills the rent'
  ).toEqual(Array(12).fill(RENT));
  await api.dispose();

  await signIn(page);
  await openRents(page, seed.realmName, monthRef(0), SEARCH);
  const row = await readRentRow(page, NAMES.paid);
  expect(
    { monthly: row.monthly, previousBalance: row.previousBalance },
    'the first added month: the rent, and nothing owed from before'
  ).toEqual({ monthly: RENT, previousBalance: 0 });
});

test('«the form»: a later end date moves the apartment with it, and the added months bill rent', async ({
  page
}) => {
  const newEnd = monthRef(5).lastDay;
  await signIn(page);
  await openLeaseForm(page, tenantIds.form);

  // opening the form changes nothing
  await expect(zeroBillBox(page)).toHaveCount(0);

  await page
    .getByLabel('Ημερομηνία λήξης', { exact: true })
    .fill(inputDate(newEnd));
  await showOccupancyDates(page);
  await expect(
    page.getByLabel('Λήξη εγκατάστασης', { exact: true }),
    'the apartment’s occupancy ends with the lease'
  ).toHaveValue(inputDate(newEnd));
  await expect(
    zeroBillBox(page),
    'nothing is going to be billed 0 €'
  ).toHaveCount(0);
  await saveLeaseForm(page);

  const api = await request.newContext();
  const stored = await readTenant(api, tenantIds.form);
  expect(stored.endDate).toBe(newEnd);
  expect(stored.properties[0].exitDate).toBe(newEnd);
  const { months } = await ledgerOf(api, seed, tenantIds.form);
  expect(
    months.map((m) => m.term),
    'the three added months are in the ledger'
  ).toEqual(monthsOf(-1, 5).map((m) => m.term));
  expect(months.map(ownRent), 'and each bills the rent').toEqual(
    Array(7).fill(RENT)
  );
  await api.dispose();

  // the tenant's schedule: «Ενοίκιο» on the first added month
  await page.getByRole('button', { name: 'Πρόγραμμα', exact: true }).click();
  const firstAdded = monthRef(3);
  const year = String(firstAdded.year);
  const card = page
    .locator('div.cursor-pointer')
    .filter({ hasText: GREEK_MONTHS[firstAdded.month - 1] })
    .filter({ hasText: year });
  if ((await card.count()) === 0) {
    await page.getByRole('button', { name: new RegExp(`^${year}`) }).click();
  }
  await expect(card.first()).toContainText('Ενοίκιο');
});

test('«a narrower window stays»: typing the new end, month first, leaves an apartment that leaves early where it is', async ({
  page
}) => {
  // The apartment leaves on 31/10 and the lease's end 31/12 is changed to 31/10 of the next
  // year the way a date is typed: the month first (the field holds 31/10 of the SAME year, which
  // is exactly the apartment's own date), then the year digit by digit. None of those steps
  // may take the apartment along: it left, and a tenant must not be billed a year for it.
  const year = monthRef(0).year + 1; // the lease's year: see the fixture
  const exit = `${year}-10-31`;
  await signIn(page);
  await openLeaseForm(page, tenantIds.narrow);

  // opened as stored: the warning is already there, for the two months it bills 0 €
  await expect(zeroBillBox(page)).toContainText('2 μήνες');

  const end = page.getByLabel('Ημερομηνία λήξης', { exact: true });
  await end.focus(); // the day segment, el-GR order: dd/mm/yyyy
  await end.press('ArrowRight');
  await end.pressSequentially('10');
  await expect(end, 'the month is typed').toHaveValue(exit);
  await end.press('ArrowRight');
  await end.pressSequentially(String(year + 1));
  await expect(end, 'the year is typed').toHaveValue(`${year + 1}-10-31`);
  await expect(
    zeroBillBox(page),
    'the months the lease gained are unbilled too'
  ).toContainText('12 μήνες');
  await showOccupancyDates(page);
  await expect(
    page.getByLabel('Λήξη εγκατάστασης', { exact: true }),
    'the apartment still leaves when it was set to'
  ).toHaveValue(exit);
  await saveLeaseForm(page);

  const api = await request.newContext();
  const stored = await readTenant(api, tenantIds.narrow);
  expect(stored.endDate).toBe(`31/10/${year + 1}`);
  expect(stored.properties[0].exitDate).toBe(`31/10/${year}`);
  const { months } = await ledgerOf(api, seed, tenantIds.narrow);
  expect(months.length, 'January of its year to October of the next one').toBe(
    22
  );
  expect(
    months.map(ownRent),
    'it bills until the month it leaves, and 0 € in every month after'
  ).toEqual([...Array(10).fill(RENT), ...Array(12).fill(0)]);
  await api.dispose();
});

test('«not longer is refused»: an end on the current end is a 422 and nothing is written', async () => {
  const api = await request.newContext();
  const before = await readTenant(api, tenantIds.refused);
  const answer = await extendLease(
    api,
    'refused',
    before.beginDate,
    before.endDate
  );
  expect(
    answer.status(),
    'an extension that does not make the lease longer'
  ).toBe(422);
  expect(await answer.text()).toContain(
    `Η νέα λήξη (${before.endDate}) πρέπει να είναι μετά τη σημερινή λήξη της μίσθωσης (${before.endDate}).`
  );

  const after = await readTenant(api, tenantIds.refused);
  expect(after.__v, 'the version').toBe(before.__v);
  expect(after.beginDate).toBe(before.beginDate);
  expect(after.endDate).toBe(before.endDate);
  expect((after.leaseHistory || []).length, 'no history entry').toBe(
    (before.leaseHistory || []).length
  );
  await api.dispose();
});

test('«a charge made one-time»: moving the lease begin afterwards does not stretch it over the months added', async ({
  page
}) => {
  await signIn(page);
  await openLeaseForm(page, tenantIds.oneTime);
  // «Εφάπαξ»: the charge becomes the first day of the lease only
  await page.getByRole('combobox').filter({ hasText: 'Μηνιαίο' }).click();
  await page.getByRole('option', { name: 'Εφάπαξ', exact: true }).click();
  // the lease now begins three months earlier
  await page
    .getByLabel('Ημερομηνία έναρξης', { exact: true })
    .fill(inputDate(monthRef(-3).day(1)));
  await saveLeaseForm(page);

  const api = await request.newContext();
  const months = (await chargesOf(api, tenantIds.oneTime)).filter(
    (m) => m.term >= monthRef(-3).term
  );
  expect(
    months.map((m) => m.term),
    'the lease now runs from three months ago to two months ahead'
  ).toEqual(monthsOf(-3, 2).map((m) => m.term));
  expect(
    months.map((m) => m.charges),
    'the charge is billed once, in the month it was set to'
  ).toEqual([[], [], [], [40], [], []]);
  await api.dispose();
});

test('«an apartment typed by hand»: the lease end can be moved without taking the apartment’s expenses beyond it', async ({
  page
}) => {
  const exit = monthRef(3).lastDay;
  await signIn(page);
  await openLeaseForm(page, tenantIds.stopped);
  await showOccupancyDates(page);
  // the landlord sets the apartment's exit himself, a month after the lease's end
  await page
    .getByLabel('Λήξη εγκατάστασης', { exact: true })
    .fill(inputDate(exit));
  await page
    .getByLabel('Ημερομηνία λήξης', { exact: true })
    .fill(inputDate(monthRef(5).lastDay));
  // the save is accepted: no expense ends after its apartment does
  await saveLeaseForm(page);

  const api = await request.newContext();
  const stored = await readTenant(api, tenantIds.stopped);
  expect(stored.endDate).toBe(monthRef(5).lastDay);
  expect(stored.properties[0].exitDate).toBe(exit);
  expect(
    stored.properties[0].expenses?.map((e) => e.endDate),
    'the expense still ends where it did'
  ).toEqual([monthRef(2).lastDay]);
  await api.dispose();
});
