/**
 * A PHOTOGRAPHED BILL WHOSE AMOUNT WAS NOT CONFIRMED IS FINISHED ON ITS CARD (order AMOUNT-G-2,
 * the owner's choice α of 28/12/2026). Since AMOUNT-G a photographed ΔΕΗ / ΕΥΔΑΠ bill keeps its
 * amount only when a second reader confirms it; one it does not confirm used to be a red card
 * with no field and nothing to record, «Καταχωρήστε τον από το κτίριο» sending the landlord back
 * to the very window he was in. Now the window's card is the card of a bill to record: «Ποσό»
 * empty and required, the record action shown and unavailable until a valid amount is typed;
 * the bill is recorded with the typed amount and charged as any bill.
 *
 * Set-up: one building, flats of 400 / 350 / 250‰, the third vacant (its owner pays), an
 * invented ΔΕΗ photo issued this month that prints its total ONCE (the generator's
 * `totalInTable: false`: one source, not confirmed).
 *   the card                  → «Δεν διαβάστηκε: το ποσό.», «Ποσό» empty, «Επιβεβαίωση
 *                               Εισαγωγής» unavailable; nothing pre-filled
 *   «Ποσό» 0,00               → «Καταχωρίστε έγκυρο ποσό για …», still unavailable, nothing sent
 *   «Ποσό» 100,00, recorded   → the bill 100,00 stored; 40 / 35 / the owner 25; the month's
 *                               panel lists it and the tenants' rents hold their shares
 *   «Διαγραφή» in the panel   → the bill and its charges gone
 * Fixtures TB-127-…, synthetic (9990000xx tax numbers, ΟΔΟΣ ΑΛΦΑ / ΓΑΜΑ), the photo generated
 * into a temporary folder; all of it removed before and after the run. The photo is read by the
 * recogniser: the parse takes up to a minute or two on a slow machine.
 */
import { Locator, Page, expect, request, test } from '@playwright/test';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ensureSeedLease, LeaseSeed } from './lib/api';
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
const NEXT = monthRef(1);
const TODAY = new Date().getDate();

const NAME = {
  building: 'TB-127-ΟΔΟΣ ΓΑΜΑ 27',
  expense: 'TB-127-Ρεύμα',
  tenantA: 'TB-127-Ενοικιαστής-Α',
  tenantB: 'TB-127-Ενοικιαστής-Β',
  flats: ['TB-127-Δ1', 'TB-127-Δ2', 'TB-127-Δ3']
};
const SUPPLY = '999912701';
const FILE = 'tb-127-deh.png';
const REFUSED = `Καταχωρίστε έγκυρο ποσό για ${NAME.expense}`;
const euro = (n: number) => `${n.toFixed(2).replace('.', ',')} €`;

const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-127-'));

test.describe.configure({ mode: 'serial', timeout: 8 * 60_000 });
test.use({ viewport: { width: 1440, height: 900 } });

const picture = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`${name}.png`) });

let seed: LeaseSeed;
let tenants: { a: LedgerTenant; b: LedgerTenant };
let buildingId = '';
let expenseId = '';
let photo = '';
// the parse's answer for the photo (R15 gives its card a payment code)
let lastParse: Array<Record<string, any>> = [];

const auth = () => ({
  Authorization: `Bearer ${seed.token}`,
  'Content-Type': 'application/json',
  organizationid: seed.realmId
});
const rf = (ref: string) => {
  const s = (ref + 'RF00').replace(/[A-Z]/g, (c) =>
    String(c.charCodeAt(0) - 55)
  );
  let m = 0;
  for (const ch of s) m = (m * 10 + Number(ch)) % 97;
  return 'RF' + String(98 - m).padStart(2, '0') + ref;
};

/** The bills stored for the expense, as the database holds them. */
function billsStored(): Array<{ total: number; chargeable: number | null }> {
  const out = mongo(`
    print(JSON.stringify(db.bills.find({ realmId: '${seed.realmId}', expenseId: '${expenseId}' })
      .toArray().map(function (b) {
        return { total: b.totalAmount,
                 chargeable: b.chargeableAmount === undefined ? null : b.chargeableAmount };
      })));
  `);
  return JSON.parse(out.trim().split('\n').pop() || '[]');
}

/** The month's rows of the expense: the two flats' shares and the owner's. */
function rowsOf(): {
  a: number | null;
  b: number | null;
  owner: number | null;
} {
  const out = mongo(`
    var b = db.buildings.findOne({_id: ObjectId('${buildingId}')});
    var at = function (pid) {
      var u = (b.units || []).filter(function (x) { return String(x.propertyId) === pid; })[0];
      var c = ((u && u.monthlyCharges) || []).filter(function (c) {
        return Number(c.term) === ${CURRENT.term} && String(c.expenseId) === '${expenseId}';
      })[0];
      return c ? c.amount : null;
    };
    var o = (b.ownerMonthlyExpenses || []).filter(function (c) {
      return Number(c.term) === ${CURRENT.term} && String(c.expenseId) === '${expenseId}';
    })[0];
    print(JSON.stringify({ a: at('${tenants.a.propertyId}'), b: at('${tenants.b.propertyId}'), owner: o ? o.amount : null }));
  `);
  return JSON.parse(out.trim().split('\n').pop() || '{}');
}

/** What each tenant's rent of the month holds for the expense. */
function rentsHold(): { a: number | null; b: number | null } {
  const out = mongo(`
    var at = function (tid) {
      var t = db.occupants.findOne({_id: ObjectId(tid)});
      var r = ((t && t.rents) || []).filter(function (r) { return Number(r.term) === ${CURRENT.term}; })[0];
      var sum = null;
      ((r && r.buildingCharges) || []).forEach(function (c) {
        if (String(c.expenseId) === '${expenseId}') sum = (sum || 0) + c.amount;
      });
      return sum;
    };
    print(JSON.stringify({ a: at('${tenants.a.tenantId}'), b: at('${tenants.b.tenantId}') }));
  `);
  return JSON.parse(out.trim().split('\n').pop() || '{}');
}

/** The requests to record a bill, counted from now. */
function confirmsSent(page: Page) {
  const seen: Array<Record<string, unknown>> = [];
  page.on('request', (q) => {
    if (q.method() === 'POST' && q.url().includes('/api/v2/bills/confirm')) {
      seen.push(...((JSON.parse(q.postData() || '{}').bills || []) as never[]));
    }
  });
  return seen;
}

/** «Εισαγωγή λογαριασμών» → the photo → «Συνέχεια»: its card. */
async function billCard(page: Page, file = photo): Promise<Locator> {
  await page.goto(
    `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
  );
  await page.locator('[data-cy=expensesTab]').click();
  await page.locator('[data-cy=importBill]').click();
  const dialog = page.locator('[role=dialog]');
  await dialog.locator('input[type=file]').setInputFiles([file]);
  const parsed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/parse') &&
      r.request().method() === 'POST',
    { timeout: 240_000 }
  );
  await page.locator('[data-cy=parseBills]').click();
  const answer = await parsed;
  expect(answer.status(), 'the photo is read').toBe(200);
  if (file === photo) lastParse = await answer.json();
  const card = dialog.locator('[data-cy=billImportCard]');
  await expect(card).toHaveCount(1, { timeout: 30_000 });
  return card;
}

test.beforeAll(async () => {
  test.setTimeout(5 * 60_000);
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: server and browser disagree.'
  );
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, {
    tenants: [NAME.tenantA, NAME.tenantB],
    buildings: [NAME.building],
    properties: NAME.flats
  });
  const tenant = (tenantName: string, propertyName: string, afm: string) =>
    createLedgerTenant(api, seed, {
      tenantName,
      propertyName,
      afmFirst8: afm,
      rent: 300,
      monthsBack: 1
    });
  tenants = {
    a: await tenant(NAME.tenantA, NAME.flats[0], '99900027'),
    b: await tenant(NAME.tenantB, NAME.flats[1], '99900028')
  };
  const vacant = await api.post(`${GATEWAY}/api/v2/properties`, {
    headers: auth(),
    data: {
      name: NAME.flats[2],
      type: 'apartment',
      price: 300,
      surface: 50,
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
    }
  });
  expect([200, 201]).toContain(vacant.status());
  const vacantId = (await vacant.json())._id;
  const b = await api.post(`${GATEWAY}/api/v2/buildings`, {
    headers: auth(),
    data: {
      name: NAME.building,
      atakPrefix: '999127',
      address: { street1: 'ΟΔΟΣ ΓΑΜΑ 27', city: 'ΔΟΚΙΜΑΙ', zipCode: '00000' }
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
          atakNumber: `99912700${i + 1}`,
          isManaged: true,
          occupancyType: 'rented',
          propertyId,
          generalThousandths: th,
          heatingThousandths: th,
          elevatorThousandths: th,
          surface: 50,
          floor: i + 1
        }
      }
    );
    expect([200, 201], await u.text()).toContain(u.status());
  }
  const e = await api.post(
    `${GATEWAY}/api/v2/buildings/${buildingId}/expenses`,
    {
      headers: auth(),
      data: {
        name: NAME.expense,
        type: 'electricity_common',
        amount: 0,
        isVariable: true,
        allocationMethod: 'general_thousandths',
        isRecurring: true,
        startTerm: monthRef(-1).term,
        billingId: SUPPLY,
        chargeOwnerWhenVacant: true
      }
    }
  );
  expect([200, 201], await e.text()).toContain(e.status());
  expenseId = (
    (await e.json()).expenses as Array<{ _id: string; name: string }>
  ).find((x) => x.name === NAME.expense)!._id;
  await api.dispose();

  // the invented ΔΕΗ photo, its total printed once (beside «Συνολικό ποσό πληρωμής»)
  execFileSync(
    process.execPath,
    [
      path.resolve(__dirname, '../tools/make-bill-fixtures.mjs'),
      WORK,
      '--custom',
      JSON.stringify([
        {
          name: 'tb-127-deh',
          kind: 'deh',
          params: {
            supply: `9 ${SUPPLY.slice(1)}-016`,
            rf: rf(`${SUPPLY.slice(1)}127127`),
            total: '110,00',
            totalInTable: false,
            periodFrom: monthRef(-1).day(4),
            periodTo: CURRENT.day(Math.min(TODAY, 3)),
            issue: CURRENT.day(Math.min(TODAY, 4)),
            due: NEXT.day(20),
            kwh: '300',
            nextRead: NEXT.day(25)
          }
        }
      ])
    ],
    { cwd: path.resolve(__dirname, '..'), stdio: 'pipe', timeout: 120_000 }
  );
  photo = path.join(WORK, FILE);
});

test.afterAll(async () => {
  if (seed) {
    removeEydapItem();
    const api = await request.newContext();
    await removeLedgerFixtures(api, seed, {
      tenants: [NAME.tenantA, NAME.tenantB],
      buildings: [NAME.building],
      properties: NAME.flats
    });
    await api.dispose();
  }
  fs.rmSync(WORK, { recursive: true, force: true });
});

test('the card: «Ποσό» empty and required; refused while invalid; recorded with the typed amount; deleted', async ({
  page
}) => {
  await signIn(page);
  const sent = confirmsSent(page);
  const card = await billCard(page);
  const amount = card.locator('input[aria-label="Ποσό"]');
  const record = page.locator('[data-cy=confirmBills]');

  // the card of a bill to record, nothing pre-filled
  await expect(card.locator('[data-cy=amountNotRead]')).toHaveText(
    'Δεν διαβάστηκε: το ποσό.'
  );
  await expect(card).toContainText(NAME.expense);
  await expect(amount).toHaveValue('');
  await expect(amount).toHaveAttribute('required', '');
  await expect(record).toBeVisible();
  await expect(record).toBeDisabled();
  await picture(page, 'card-empty');

  // an invalid amount: the panel's sentence, still unavailable, nothing sent
  await amount.fill('0,00');
  await expect(card.locator('[data-cy=amountRefused]')).toHaveText(REFUSED);
  await expect(record).toBeDisabled();
  await picture(page, 'card-invalid');
  expect(sent, 'nothing sent while invalid').toEqual([]);
  expect(billsStored(), 'no bill while invalid').toEqual([]);

  // a valid amount: recorded as typed, charged as any bill
  await amount.fill('100,00');
  await expect(card.locator('[data-cy=amountRefused]')).toHaveCount(0);
  await expect(record).toBeEnabled();
  await expect(record).toHaveText('Επιβεβαίωση Εισαγωγής (1)');
  await card
    .locator('label')
    .filter({ hasText: 'Χρέωση ενοικιαστών' })
    .locator('button[role=switch]')
    .click();
  const confirmed = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/confirm') &&
      r.request().method() === 'POST',
    { timeout: 120_000 }
  );
  await record.click();
  expect((await confirmed).status(), 'the bill is recorded').toBe(200);
  await expect(page.locator('[data-cy=billImportResult]')).toBeVisible({
    timeout: 30_000
  });
  await picture(page, 'recorded');
  expect(sent.length).toBe(1);
  expect(sent[0]).toMatchObject({
    totalAmount: 100,
    amountTyped: true,
    chargeThisMonth: true
  });
  expect(billsStored()).toEqual([{ total: 100, chargeable: null }]);
  expect(rowsOf()).toEqual({ a: 40, b: 35, owner: 25 });
  expect(rentsHold()).toEqual({ a: 40, b: 35 });

  // R1 (review of AMOUNT-G-2): the same document again as its PDF, whose text reads 110,00: called
  // a copy of the bill typed then, never offered as another bill of the month
  const again = await billCard(
    page,
    path.join(WORK, FILE.replace(/\.png$/, '.pdf'))
  );
  await expect(again.locator('[data-cy=billCopy]')).toHaveCount(1);
  await expect(again.locator('[data-cy=monthOccupied]')).toHaveCount(0);
  // R11: the bill stored was recorded with a TYPED amount: a copy of it is never charged from its card
  await expect(again.locator('button[role=switch]')).toHaveCount(0);
  await expect(page.locator('[data-cy=confirmBills]')).toHaveCount(0);
  await picture(page, 'copy-as-pdf');
  expect(sent.length).toBe(1);
  expect(billsStored()).toEqual([{ total: 100, chargeable: null }]);

  // the month's panel lists it; «Διαγραφή» takes it and its charges back
  await page.keyboard.press('Escape');
  await openBuildingMonth(page, seed.realmName, buildingId, CURRENT);
  const listed = page.locator(
    `[data-cy=tenantExpenseRow][data-expense="${expenseId}"] + [data-cy=expenseRowBills] [data-cy=expenseRowBill]`
  );
  await expect(listed).toHaveCount(1);
  await expect(listed).toContainText(euro(100));
  await picture(page, 'panel');
  await listed.locator('[data-cy=billDelete]').click();
  const deleted = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/bills/') && r.request().method() === 'DELETE',
    { timeout: 60_000 }
  );
  await listed.locator('[data-cy=billDeleteConfirm]').click();
  expect((await deleted).status(), 'the bill is deleted').toBe(200);
  await expect(listed).toHaveCount(0);
  expect(billsStored()).toEqual([]);
  expect(rowsOf()).toEqual({ a: null, b: null, owner: null });
  expect(rentsHold()).toEqual({ a: null, b: null });
});

// R15 (review of AMOUNT-G-2): a card to type with a payment code, in a 768 px window with the text
// at 150 %: the code goes above the fields when they have no room beside it, so the box and its «€»
// lie whole inside the card. The invented photo prints no code the reader takes: the parse's answer
// is given the barcode kind and a one-pixel picture (the card's layout depends on the kind, not on
// the picture).
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
test('a card to type with a barcode, a 768 px window, the text at 150 %: the box and its «€» inside the card', async ({
  page
}) => {
  await signIn(page);
  // the photo's own answer, read by the first test, with the code
  const rows = lastParse.map((r) =>
    r.parsed
      ? {
          ...r,
          parsed: {
            ...r.parsed,
            irisCodeBase64: PIXEL,
            paymentCodeKind: 'barcode'
          }
        }
      : r
  );
  expect(rows.filter((r) => r.amountToType === true)).toHaveLength(1);
  await page.route('**/api/v2/bills/parse', (route) =>
    route.fulfill({ json: rows })
  );
  const card = await billCard(page);
  await expect(card.locator('img[alt]')).toHaveCount(1);
  await card.locator('input[aria-label="Ποσό"]').fill('1.234,56');
  await page.setViewportSize({ width: 768, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '150%';
  });
  const whole = await card.evaluate((el) => {
    const c = el.getBoundingClientRect();
    const g = el.querySelector('[data-typed-group]')!;
    const i = g.querySelector('input')!.getBoundingClientRect();
    const e = g.lastElementChild!.getBoundingClientRect();
    return {
      box: i.left >= c.left - 0.5 && i.right <= c.right + 0.5,
      euro: e.right <= c.right + 0.5
    };
  });
  await picture(page, 'card-barcode-768-150');
  expect(whole, 'the box and its «€» inside the card').toEqual({
    box: true,
    euro: true
  });
  expect(billsStored()).toEqual([]);
});

// R12 (review of AMOUNT-G-2): whether a typed box's label sits beside it or above it is decided from
// the card's own width (a CSS rule), never from a measurement the decision moves: at 390 px with the
// text at 125 % the review saw the ΕΥΔΑΠ bell card's label switch 35 times in 36 frames.
const EYDAP_FILE = 'tb-127-eydap.png';
const EYDAP_SUPPLY = '9990127-01';
const isoDay = (m: { year: number; month: number }, d: number) =>
  `${m.year}-${String(m.month).padStart(2, '0')}-${String(d).padStart(2, '0')}T00:00:00.000Z`;
const removeEydapItem = () =>
  mongo(
    `db.inboxitems.deleteMany({ realmId: '${seed.realmId}', sourceFileName: '${EYDAP_FILE}' })`
  );
test('the ΕΥΔΑΠ bell card at 390 px, the text at 125 %: its labels in one place on 30 consecutive frames', async ({
  page
}) => {
  removeEydapItem();
  // a bill the bot read whole but for its amount, as it stores one (invented)
  mongo(`db.inboxitems.insertOne({
    realmId: '${seed.realmId}', kind: 'bill', source: 'telegram', status: 'pending',
    readReason: 'partial', parseError: 'Δεν βρέθηκε ποσό πληρωμής',
    parsed: { provider: 'eydap', billingId: '${EYDAP_SUPPLY}', billingIdNormalized: '${EYDAP_SUPPLY.replace('-', '')}',
      periodStart: ISODate('${isoDay(monthRef(-1), 4)}'), periodEnd: ISODate('${isoDay(CURRENT, Math.min(TODAY, 3))}'),
      textSource: 'image-ocr', missingFields: ['totalAmount'], proposedTerm: ${CURRENT.term} },
    suggestedMatch: { buildingId: '${buildingId}', expenseId: '${expenseId}', buildingName: '${NAME.building}', expenseName: '${NAME.expense}' },
    createdDate: new Date(), sourceFileName: '${EYDAP_FILE}' })`);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page);
    await page.goto(
      `el/${encodeURIComponent(seed.realmName)}/buildings/${buildingId}`
    );
    await page
      .getByRole('button', { name: /ειδοποιήσεις/i })
      .first()
      .click();
    const card = page.locator('[data-cy=inboxBillCard]', {
      hasText: EYDAP_SUPPLY
    });
    await expect(card.locator('[data-cy=typedPriorBalance]')).toBeVisible();
    await card.locator('[data-cy=typedAmount]').fill('1.234,57');
    await card.locator('[data-cy=typedPriorBalance]').fill('1.234,5');
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '125%';
    });
    // the bell's opening animation ended (a transform: it scales every place it is read from)
    await page.waitForFunction(() =>
      document.getAnimations().every((a) => a.playState !== 'running')
    );
    // each typed label's and box's place in their list, on 30 consecutive animation frames
    const frames = await card.evaluate(
      (el) =>
        new Promise<string[]>((done) => {
          const seen: string[] = [];
          const at = (n: Element, dl: DOMRect) => {
            const r = n.getBoundingClientRect();
            return [
              Math.round((r.left - dl.left) * 10) / 10,
              Math.round((r.top - dl.top) * 10) / 10
            ];
          };
          const step = () => {
            seen.push(
              JSON.stringify(
                [...el.querySelectorAll('[data-typed-group]')].map((g) => {
                  const dl = g.closest('dl')!.getBoundingClientRect();
                  const dt = g.closest('dd')!.previousElementSibling!;
                  return [...at(dt, dl), ...at(g, dl)];
                })
              )
            );
            if (seen.length === 30) done(seen);
            else requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
        })
    );
    expect(frames).toHaveLength(30);
    expect(JSON.parse(frames[0])).toHaveLength(2);
    expect(
      new Set(frames).size,
      `the labels stay where they are: ${[...new Set(frames)].join(' / ')}`
    ).toBe(1);
    // what was typed, and where, survives
    await expect(card.locator('[data-cy=typedPriorBalance]')).toHaveValue(
      '1.234,5'
    );
    await expect(card.locator('[data-cy=typedPriorBalance]')).toBeFocused();
    await picture(page, 'eydap-bell-390-125');
  } finally {
    removeEydapItem();
  }
});
