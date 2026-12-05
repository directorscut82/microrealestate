import { expect, test } from '@playwright/test';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { mongoExec } from './lib/mongoExec';

/**
 * Step 5b: terminate-with-money-open. Creates a tenant who genuinely owes rent,
 * opens the terminate dialog, and reads the Greek figures on screen.
 */
const BASE = process.env.GATEWAY_URL || 'http://192.168.0.96:1350';
const ACCOUNT_FILE = path.resolve(__dirname, '../../.secrets/landlord-account');
const account: Record<string, string> = fs.existsSync(ACCOUNT_FILE)
  ? dotenv.parse(fs.readFileSync(ACCOUNT_FILE))
  : {};
const EMAIL = process.env.LANDLORD_EMAIL || account.EMAIL || '';
const PASSWORD = process.env.LANDLORD_PASSWORD || account.PASSWORD || '';
const REALM = process.env.LANDLORD_REALM || account.REALM || 'landlord';
const STAMP = String(Date.now()).slice(-6);

let token = '';
let orgId = '';
const propIds: string[] = [];
const tenantIds: string[] = [];

async function api(method: string, route: string, body?: unknown) {
  const res = await fetch(`${BASE}/api/v2${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Origin: BASE,
      Authorization: `Bearer ${token}`,
      ...(orgId ? { organizationId: orgId } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const txt = await res.text();
  let json: any = null;
  try {
    json = txt ? JSON.parse(txt) : null;
  } catch {
    json = txt;
  }
  return { status: res.status, json };
}

function syntheticTaxId(): string {
  const digits = [9, 9, 9, 0, 0, 0, 0, 2];
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += digits[i] * Math.pow(2, 8 - i);
  return digits.join('') + String((sum % 11) % 10);
}

test.beforeAll(async () => {
  const r = await fetch(`${BASE}/api/v2/authenticator/landlord/signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify({ email: EMAIL, password: PASSWORD })
  });
  token = (await r.json()).accessToken;
  expect(token).toBeTruthy();
  const realms = await (
    await fetch(`${BASE}/api/v2/realms`, {
      headers: { Authorization: `Bearer ${token}`, Origin: BASE }
    })
  ).json();
  orgId = ((realms || []).find((x: any) => x.name === REALM) || realms[0])._id;
});

test.afterAll(async () => {
  // T2's write-off leaves a recorded discount on 4 months, and DELETE /tenants
  // refuses a tenant whose rents carry money ("some rents have been paid") —
  // that guard is correct, so the first version of this teardown leaked 5
  // tenants + 5 properties into the live realm. Strip every promo/discount and
  // payment first, then delete; properties only release once no tenant refers
  // to them.
  // This spec writes to the landlord's own realm, under names that are new on every
  // run: a fixture it could not remove is never removed by a later run either. So a
  // failed removal stops the run instead of scrolling past in the log.
  const leftBehind: string[] = [];
  for (const id of tenantIds) {
    const ledger = await api('GET', `/rents/tenant/${id}`);
    const dirty = (ledger.json?.rents || []).filter(
      (r: any) =>
        Number(r.discount) > 0 ||
        Number(r.promo) > 0 ||
        (r.payments || []).length > 0
    );
    for (const r of dirty) {
      const term = String(r.term);
      await api('PATCH', `/rents/payment/${id}/${term}`, {
        _id: id,
        month: Number(term.slice(4, 6)),
        year: Number(term.slice(0, 4)),
        payments: [],
        description: '',
        extracharge: 0,
        noteextracharge: '',
        promo: 0,
        notepromo: ''
      });
    }
    const r = await api('DELETE', `/tenants/${id}`);
    if (r.status !== 200) {
      // A write-off at termination is the server's own entry since edbd9636: no request
      // removes it, so the tenant it sits on cannot be deleted through the api. This
      // run's own fixture goes by its id, and only under the name this spec gave it.
      const removed = /^[0-9a-f]{24}$/.test(id)
        ? (
            mongoExec(
              `print(db.occupants.deleteOne({_id: ObjectId("${id}"), name: /^E2E-(TERM|WOFF|SING|ADV)-/}).deletedCount)`
            ) || ''
          ).trim()
        : '0';
      if (removed !== '1')
        leftBehind.push(
          `tenant ${id}: ${r.status} ${JSON.stringify(r.json).slice(0, 90)}`
        );
    }
  }
  for (const id of propIds) {
    const r = await api('DELETE', `/properties/${id}`);
    if (r.status !== 200)
      leftBehind.push(
        `property ${id}: ${r.status} ${JSON.stringify(r.json).slice(0, 90)}`
      );
  }
  expect(
    leftBehind,
    'fixtures this run could not remove from the realm'
  ).toEqual([]);
});

test('T1 terminating with unpaid rent shows the open money and offers a write-off', async ({
  page
}) => {
  // A lease that STARTED last year and runs into next year, never paid → real
  // arrears both before and after any termination date in between.
  const prop = await api('POST', '/properties', {
    name: `E2E-TERM-PROP-${STAMP}`,
    type: 'apartment',
    surface: 60,
    rent: 400,
    address: { street1: 'ΟΔΟΣ ΔΟΚΙΜΗΣ 2', zipCode: '11111', city: 'ΔΟΚΙΜΗ' }
  });
  expect(prop.status, JSON.stringify(prop.json)).toBe(200);
  propIds.push(prop.json._id);

  // The lease began in the YEAR BEFORE and the cut is in it: only months that have come
  // are counted and written off, and a cut in this year is a future month for part of it.
  const y = new Date().getFullYear() - 1;
  const tenant = await api('POST', '/tenants', {
    name: `E2E-TERM-${STAMP}`,
    isCompany: false,
    firstName: 'E2E',
    lastName: `TERM-${STAMP}`,
    taxId: syntheticTaxId(),
    beginDate: `01/01/${y}`,
    endDate: `31/12/${y + 2}`,
    guaranty: 800,
    properties: [{ propertyId: prop.json._id, rent: 400 }]
  });
  expect(tenant.status, JSON.stringify(tenant.json)).toBe(200);
  tenantIds.push(tenant.json._id);

  await page.goto(`${BASE}/landlord/el/signin`, {
    waitUntil: 'domcontentloaded'
  });
  await page.getByLabel(/Email/i).fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.getByRole('button', { name: /Σύνδεση/ }).click();
  await page.waitForURL(/\/landlord\/el\/(?!signin)/, { timeout: 45000 });

  await page.goto(`${BASE}/landlord/el/${REALM}/tenants/${tenant.json._id}`, {
    waitUntil: 'domcontentloaded'
  });
  await page.waitForLoadState('networkidle');

  await page
    .getByRole('button', { name: /Τερματισμός/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible({ timeout: 15000 });

  // Pick a termination date mid-lease so there are unpaid months on BOTH sides.
  await dialog.locator('#terminationDate').fill(`${y}-06-30`);
  await page.waitForTimeout(1200);

  await expect(dialog.getByText(/Οφειλές που παραμένουν/)).toBeVisible({
    timeout: 10000
  });
  // The wording is the one in locales/el/common.json since the 2026-08-09 rewrite of
  // these warnings (1fbceb32); the patterns here still quoted the text it replaced.
  await expect(
    dialog.getByText(/μένουν ανεξόφλητοι μέχρι τον τερματισμό/)
  ).toBeVisible();
  await expect(
    dialog.getByText(/ΜΕΤΑ την ημερομηνία τερματισμού/)
  ).toBeVisible();
  await expect(dialog.getByText(/Παρακρατούμενη εγγύηση/)).toBeVisible();
  await expect(dialog.getByText(/Διαγράψτε λογιστικά τα/)).toBeVisible();

  // The FIGURE must be right, not merely present. `totalToPay` includes the
  // carried balance, so a naive per-month sum overstates the debt (measured
  // 6,5x on live data). The engine's own authority is -newBalance at the cut
  // term; assert the panel agrees with it.
  const ledger = await api('GET', `/rents/tenant/${tenant.json._id}`);
  const rents = (ledger.json?.rents || [])
    .slice()
    .sort((a: any, b: any) => a.term - b.term);
  const cutTerm = Number(`${y}06`);
  const keptRents = rents.filter(
    (r: any) => Math.floor(Number(r.term) / 10000) <= cutTerm
  );
  const last = keptRents[keptRents.length - 1];
  const engineKept =
    Math.round(Math.max(0, -(Number(last?.newBalance) || 0)) * 100) / 100;
  expect(
    engineKept,
    'the fixture must actually owe money up to the cut'
  ).toBeGreaterThan(0);

  const panel = await dialog
    .getByText(/μένουν ανεξόφλητοι μέχρι τον τερματισμό/)
    .innerText();
  console.log('ENGINE_KEPT', engineKept, '| PANEL_TEXT', panel);
  // Greek locale renders 1.336,00 € — normalise to a comparable number.
  const shown = (panel.match(/([\d.,]+)\s*€/) || [])[1] || '';
  const shownNum = Number(shown.replace(/\./g, '').replace(',', '.'));
  expect(
    shownNum,
    `panel showed ${shown} for engine ${engineKept}`
  ).toBeCloseTo(engineKept, 2);

  await page.screenshot({ path: '/tmp/t1-terminate-open-money.png' });
});

test('T2 the write-off records a settlement discount and clears the arrears', async ({
  page
}) => {
  // Independent fixture: T1's tenant is untouched so its panel assertions stay
  // reproducible. Same shape — a year-long unpaid lease with a deposit.
  const prop = await api('POST', '/properties', {
    name: `E2E-WOFF-PROP-${STAMP}`,
    type: 'apartment',
    surface: 55,
    rent: 300,
    address: { street1: 'ΟΔΟΣ ΒΗΤΑ 3', zipCode: '11111', city: 'ΔΟΚΙΜΗ' }
  });
  expect(prop.status, JSON.stringify(prop.json)).toBe(200);
  propIds.push(prop.json._id);

  // Last year's months, for the reason given in T1: the cut must be a month that has come.
  const y = new Date().getFullYear() - 1;
  const tenant = await api('POST', '/tenants', {
    name: `E2E-WOFF-${STAMP}`,
    isCompany: false,
    firstName: 'E2E',
    lastName: `WOFF-${STAMP}`,
    taxId: syntheticTaxId(),
    beginDate: `01/01/${y}`,
    endDate: `31/12/${y + 1}`,
    guaranty: 300,
    properties: [{ propertyId: prop.json._id, rent: 300 }]
  });
  expect(tenant.status, JSON.stringify(tenant.json)).toBe(200);
  tenantIds.push(tenant.json._id);

  const cutTerm = Number(`${y}04`);
  const before = await api('GET', `/rents/tenant/${tenant.json._id}`);
  const bRents = (before.json?.rents || [])
    .slice()
    .sort((a: any, b: any) => a.term - b.term)
    .filter((r: any) => Math.floor(Number(r.term) / 10000) <= cutTerm);
  const engineBefore =
    Math.round(
      Math.max(0, -(Number(bRents[bRents.length - 1]?.newBalance) || 0)) * 100
    ) / 100;
  expect(
    engineBefore,
    'the fixture must owe money up to the cut'
  ).toBeGreaterThan(0);
  console.log('ARREARS_BEFORE', engineBefore);

  await page.goto(`${BASE}/landlord/el/signin`, {
    waitUntil: 'domcontentloaded'
  });
  await page.getByLabel(/Email/i).fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.getByRole('button', { name: /Σύνδεση/ }).click();
  await page.waitForURL(/\/landlord\/el\/(?!signin)/, { timeout: 45000 });

  await page.goto(`${BASE}/landlord/el/${REALM}/tenants/${tenant.json._id}`, {
    waitUntil: 'domcontentloaded'
  });
  await page.waitForLoadState('networkidle');
  await page
    .getByRole('button', { name: /Τερματισμός/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible({ timeout: 15000 });
  await dialog.locator('#terminationDate').fill(`${y}-04-30`);
  await page.waitForTimeout(1200);

  // Tick the write-off, then terminate.
  const box = dialog.locator('input[type="checkbox"]').first();
  await expect(box).toBeVisible({ timeout: 10000 });
  await box.check();
  await expect(box).toBeChecked();
  // The window used to add a caveat here («…το μεταφερόμενο υπόλοιπο των επόμενων
  // μηνών δεν ανακαθορίζεται…») because the carried balance of later months was not
  // rebuilt. It is rebuilt now (step 4 below asserts the result), so the caveat is
  // gone from the window.
  await page.screenshot({ path: '/tmp/t2-writeoff-ticked.png' });
  await dialog.getByRole('button', { name: /^Τερματισμός$/ }).click();

  await expect(dialog).toBeHidden({ timeout: 30000 });
  await page.waitForTimeout(2500);

  // PRIMARY ARTIFACT: the ledger the server wrote.
  const after = await api('GET', `/rents/tenant/${tenant.json._id}`);
  const aRents = (after.json?.rents || [])
    .slice()
    .sort((a: any, b: any) => a.term - b.term);

  // 1. The termination landed.
  expect(
    after.json?.occupant?.terminationDate,
    'termination must be recorded'
  ).toBeTruthy();

  // 2. Months after the cut are gone (Contract.create truncates at the cut).
  const past = aRents.filter(
    (r: any) => Math.floor(Number(r.term) / 10000) > cutTerm
  );
  console.log('MONTHS_AFTER_CUT_REMAINING', past.length);
  expect(past.length, 'terminating truncates the series at the cut').toBe(0);

  // 3. The write-off is RECORDED as a discount, not silently dropped.
  const discounted = aRents.filter((r: any) => Number(r.discount) > 0);
  const totalDiscount =
    Math.round(
      discounted.reduce(
        (s: number, r: any) => s + (Number(r.discount) || 0),
        0
      ) * 100
    ) / 100;
  console.log(
    'DISCOUNTED_MONTHS',
    discounted.length,
    'TOTAL_DISCOUNT',
    totalDiscount,
    'NOTES',
    JSON.stringify(aRents.map((r: any) => r.notepromo).filter(Boolean))
  );
  expect(
    discounted.length,
    'the write-off must record a discount'
  ).toBeGreaterThan(0);

  // 4. Each written-off month is settled, AND nothing is left carried. A write-off
  //    on an older month reaches the months after it (Contract.payTerm: a closed
  //    month keeps what it billed, but what it carries in follows the month before
  //    it), so after writing off every open month the tenant's last month owes
  //    nothing. Until 2026-11 the carried balance of later months was not rebuilt
  //    and the trailing total stayed at the old figure — the write-off looked as
  //    if it had failed.
  const writtenOff = aRents.filter((r: any) => Number(r.discount) > 0);
  for (const r of writtenOff) {
    const own =
      Math.round(
        ((Number(r.totalToPay) || 0) - (Number(r.balance) || 0)) * 100
      ) / 100;
    expect(
      own,
      `month ${r.term} own charge must be settled by the write-off (was ${own})`
    ).toBeLessThan(0.02);
  }
  expect(
    Math.round(
      writtenOff.reduce(
        (s: number, r: any) => s + (Number(r.discount) || 0),
        0
      ) * 100
    ) / 100,
    'the recorded discount must equal the arrears the panel offered to write off'
  ).toBeCloseTo(engineBefore, 2);

  // No clamp at zero: a positive figure here would be a CREDIT, money the tenant never
  // paid (the write-off of a tenant who has paid part of it is spec 70). `+ 0` only
  // turns a rounded -0 into 0.
  const last = aRents[aRents.length - 1];
  const balanceAfter =
    Math.round((Number(last?.newBalance) || 0) * 100) / 100 + 0;
  console.log('BALANCE_AFTER', balanceAfter);
  expect(
    balanceAfter,
    'after the write-off the last month owes nothing and is owed nothing'
  ).toBe(0);
  for (const r of aRents) {
    expect(
      Math.round((Number(r.balance) || 0) * 100) / 100,
      `month ${r.term} must carry nothing in from the months before it`
    ).toBe(0);
    expect(
      Math.round((Number(r.totalToPay) || 0) * 100) / 100,
      `month ${r.term} must have nothing left to pay`
    ).toBe(0);
  }

  await page.screenshot({ path: '/tmp/t2-writeoff-done.png' });
});

test('T3 a single unpaid month renders GREEK SINGULAR, not "1 ανεξόφλητοι μήνες"', async ({
  page
}) => {
  // Regression for a defect proven in the browser: the count strings had no
  // _one sibling, so next-translate fell through to the plural and rendered
  // «1 ανεξόφλητοι μήνες» — a numeral 1 against a plural adjective+noun. The app
  // already had 15 _one/_other families; these two keys just ignored the
  // convention. A lease that began last month, cut at the end of last month, gives
  // exactly one kept month and one dropped month (this one: it has come, next month
  // has not), exercising BOTH singular branches at once.
  const prop = await api('POST', '/properties', {
    name: `E2E-SING-PROP-${STAMP}`,
    type: 'apartment',
    surface: 45,
    rent: 250,
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', zipCode: '11111', city: 'ΔΟΚΙΜΗ' }
  });
  expect(prop.status, JSON.stringify(prop.json)).toBe(200);
  propIds.push(prop.json._id);

  // The lease must still be RUNNING: a lease whose endDate is in the past shows
  // «Τερματισμένο» and has no Τερματισμός button at all (observed on screen).
  const now = new Date();
  const yy = now.getFullYear();
  const nextMonth = new Date(yy, now.getMonth() + 2, 0); // last day of next month
  const lastMonth = new Date(yy, now.getMonth() - 1, 1); // first day of last month
  const endDate = `${String(nextMonth.getDate()).padStart(2, '0')}/${String(
    nextMonth.getMonth() + 1
  ).padStart(2, '0')}/${nextMonth.getFullYear()}`;

  const tenant = await api('POST', '/tenants', {
    name: `E2E-SING-${STAMP}`,
    isCompany: false,
    firstName: 'E2E',
    lastName: `SING-${STAMP}`,
    taxId: syntheticTaxId(),
    beginDate: `01/${String(lastMonth.getMonth() + 1).padStart(2, '0')}/${lastMonth.getFullYear()}`,
    endDate,
    guaranty: 250,
    properties: [{ propertyId: prop.json._id, rent: 250 }]
  });
  expect(tenant.status, JSON.stringify(tenant.json)).toBe(200);
  tenantIds.push(tenant.json._id);

  await page.goto(`${BASE}/landlord/el/signin`, {
    waitUntil: 'domcontentloaded'
  });
  await page.getByLabel(/Email/i).fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.getByRole('button', { name: /Σύνδεση/ }).click();
  await page.waitForURL(/\/landlord\/el\/(?!signin)/, { timeout: 45000 });
  await page.goto(`${BASE}/landlord/el/${REALM}/tenants/${tenant.json._id}`, {
    waitUntil: 'domcontentloaded'
  });
  await page.waitForLoadState('networkidle');
  await page
    .getByRole('button', { name: /Τερματισμός/ })
    .first()
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible({ timeout: 15000 });

  // Cut at the end of LAST month → 1 kept (last month), 1 dropped (this month).
  const cut = new Date(yy, now.getMonth(), 0);
  await dialog
    .locator('#terminationDate')
    .fill(
      `${cut.getFullYear()}-${String(cut.getMonth() + 1).padStart(2, '0')}-${String(cut.getDate()).padStart(2, '0')}`
    );
  await page.waitForTimeout(1500);

  // The whole warning panel (the parent of its title) — both sentences are in it.
  const panelText = await dialog
    .getByText('Οφειλές που παραμένουν σε αυτή τη μίσθωση')
    .locator('xpath=..')
    .innerText();
  console.log('SINGULAR_PANEL', JSON.stringify(panelText));

  // The bug, stated as an assertion: a plural must never follow "1" — in the wording
  // these sentences have had since the 2026-08-09 rewrite (1fbceb32).
  expect(panelText, 'plural must not follow the numeral 1').not.toMatch(
    /\b1 μήνες/
  );
  expect(panelText).toMatch(/1 μήνας μένει ανεξόφλητος μέχρι τον τερματισμό/);
  expect(panelText).toMatch(
    /1 μήνας μένει ανεξόφλητος ΜΕΤΑ την ημερομηνία τερματισμού/
  );

  await page.screenshot({ path: '/tmp/t3-singular.png' });
});

test('T4 the advance-payment warning renders a real Greek plural, not «1 μήνα/ες»', async ({
  page
}) => {
  // The banner is gated to monthsAhead 1..3 (PaymentTabs.js:712), so count=1 —
  // paying NEXT month in advance — is the common case, and it used to render
  // «απέχει 1 μήνα/ες στο μέλλον». «/ες» is not a valid ending for μήνας at any
  // count, so this string was never grammatical. Drive the real dialog at
  // count=1 and read what the landlord sees.
  const prop = await api('POST', '/properties', {
    name: `E2E-ADV-PROP-${STAMP}`,
    type: 'apartment',
    surface: 40,
    rent: 200,
    address: { street1: 'ΟΔΟΣ ΓΑΜΑ 5', zipCode: '11111', city: 'ΔΟΚΙΜΗ' }
  });
  expect(prop.status, JSON.stringify(prop.json)).toBe(200);
  propIds.push(prop.json._id);

  const now = new Date();
  const y = now.getFullYear();
  const tenant = await api('POST', '/tenants', {
    name: `E2E-ADV-${STAMP}`,
    isCompany: false,
    firstName: 'E2E',
    lastName: `ADV-${STAMP}`,
    taxId: syntheticTaxId(),
    beginDate: `01/01/${y}`,
    endDate: `31/12/${y + 1}`,
    properties: [{ propertyId: prop.json._id, rent: 200 }]
  });
  expect(tenant.status, JSON.stringify(tenant.json)).toBe(200);
  tenantIds.push(tenant.json._id);

  await page.goto(`${BASE}/landlord/el/signin`, {
    waitUntil: 'domcontentloaded'
  });
  await page.getByLabel(/Email/i).fill(EMAIL);
  await page.locator('input[type="password"]').fill(PASSWORD);
  await page.getByRole('button', { name: /Σύνδεση/ }).click();
  await page.waitForURL(/\/landlord\/el\/(?!signin)/, { timeout: 45000 });

  // The banner lives inside PaymentTabs, which renders in the payment DIALOG —
  // not a page route. Open next month's rents grid and launch the payment drawer
  // for this tenant, which is what a landlord actually does. It carries a
  // data-cy="futureTermBanner" hook, so assert on that rather than scraping body
  // text (a body-text 'not.toContain' would pass vacuously if the banner never
  // rendered — which is exactly what the first version of this test did).
  const next = new Date(y, now.getMonth() + 1, 1);
  const nm = String(next.getMonth() + 1).padStart(2, '0');
  await page.goto(
    `${BASE}/landlord/el/${REALM}/rents/${next.getFullYear()}.${nm}`,
    { waitUntil: 'domcontentloaded' }
  );
  await page.waitForLoadState('networkidle');

  // Rows are flex DIVs, not table rows (RentTable.js:532), so scope to the
  // smallest div that contains BOTH the tenant name and the trigger. The trigger
  // itself is aria-label={t('Record payment')} = «Καταχώρηση πληρωμής»
  // (RentTable.js:538) — «Καταβολή» in the grid is only a column label.
  const row = page
    .locator('div')
    .filter({ hasText: `E2E-ADV-${STAMP}` })
    .filter({ has: page.getByRole('button', { name: 'Καταχώρηση πληρωμής' }) })
    .last();
  await expect(row, 'the tenant must appear in next month grid').toBeVisible({
    timeout: 25000
  });
  await row
    .getByRole('button', { name: 'Καταχώρηση πληρωμής' })
    .first()
    .click();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible({ timeout: 15000 });

  const banner = dialog.locator('[data-cy="futureTermBanner"]');
  await expect(
    banner,
    'the advance-payment banner must render at count=1'
  ).toBeVisible({
    timeout: 15000
  });
  const text = await banner.innerText();
  console.log('ADVANCE_BANNER', JSON.stringify(text));

  // The defect, as an assertion — plus the positive form so this cannot pass
  // vacuously.
  expect(text, 'the slash-inflection hack must be gone').not.toContain(
    'μήνα/ες'
  );
  expect(text).toMatch(/απέχει 1 μήνα στο μέλλον/);

  await page.screenshot({ path: '/tmp/t4-advance.png' });
});
