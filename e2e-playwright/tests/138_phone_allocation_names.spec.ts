/**
 * THE CUSTOM SPLIT SHOWS EACH LINE'S NAME WHOLE (order PHONE-ALLOC).
 *
 * In the payment window («Εισαγωγή διακανονισμού ενοικίου»), «Εφαρμογή σε» → «Προσαρμοσμένη
 * κατανομή» lists one row per line the tenant owes: its name, «οφειλόμενα: …» and a field for the
 * amount. The names were cut: on a phone two shared charges of one month both read
 * «Κοινόχρηστο…», and the landlord typed an amount into a field he could not name. Now below
 * 640 px the name has a row of its own above «οφειλόμενα» and the field, and from 640 px up it
 * wraps inside its column; nothing is cut.
 *
 *   138.1 at 360, 390, 430, 768 and 1280 px, with the text at 100 % and 150 %: every name shown
 *         whole (its text is the whole label; nothing cut, nothing over its neighbour); the two
 *         shared charges («Κοινόχρηστο Ρεύμα …», «Κοινόχρηστο Νερό …») read differently; the
 *         line carried from last month shows its name and its month;
 *   138.2 on a phone (390 × 844), the window opened as a phone opens it (Επισκόπηση →
 *         «Πληρωμή ενοικίου»): the last line's field can be scrolled above the window's buttons
 *         and takes an amount;
 *   138.3 a custom split typed and saved («Εκτέλεση»): the payment is stored with the amounts
 *         as typed, line by line.
 * On the main branch 138.1 is red: the names are cut, the two shared charges read the same.
 *
 * The month holds the rent, three shared charges, a share carried in from last month (its bill
 * saved after last month was paid) and a repair (planted through the database after the month's
 * last save, as the engine stores one). Self-cleaning, by exact name. Synthetic data only.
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
  ledgerOf,
  monthRef,
  MonthRef,
  payByApi,
  removeLedgerFixtures,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const CURRENT = monthRef(0);
const LAST_MONTH = monthRef(-1);
const F = {
  tenant: 'ΤΒ-138-ΑΛΦΑ',
  property: 'ΤΒ-138-Διαμέρισμα 3ου ορόφου',
  building: 'ΤΒ-138 ΟΔΟΣ ΑΛΦΑ 12 ΚΑΙ ΓΑΜΑ 3',
  atakPrefix: '999381',
  power: 'Ρεύμα κοινόχρηστων χώρων και κλιμακοστασίου',
  water: 'Νερό κοινόχρηστων χώρων και κήπου',
  cleaning: 'Καθαριότητα κλιμακοστασίου εβδομαδιαία',
  repair: 'Επισκευή θυροτηλεφώνου εισόδου πολυκατοικίας',
  afm: '99900081'
};
const FIXTURES = {
  tenants: [F.tenant],
  buildings: [F.building],
  properties: [F.property]
};
const auth = (seed: LeaseSeed) => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});
const EL_ACCUSATIVE = [
  'Ιανουάριο',
  'Φεβρουάριο',
  'Μάρτιο',
  'Απρίλιο',
  'Μάιο',
  'Ιούνιο',
  'Ιούλιο',
  'Αύγουστο',
  'Σεπτέμβριο',
  'Οκτώβριο',
  'Νοέμβριο',
  'Δεκέμβριο'
];
const forMonth = (m: MonthRef) => `για ${EL_ACCUSATIVE[m.month - 1]} ${m.year}`;

let seed: LeaseSeed;
let tenant: LedgerTenant;
let building: BillBuilding;
const expenseIds: Record<string, string> = {};

async function addExpense(api: APIRequestContext, name: string, type: string) {
  const r = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/expenses`,
    {
      headers: auth(seed),
      data: {
        name,
        type,
        amount: 0,
        isVariable: true,
        allocationMethod: 'general_thousandths',
        isRecurring: true,
        startTerm: LAST_MONTH.term,
        billingId: `TB138-${type}`
      }
    }
  );
  expect([200, 201], `the expense ${name}`).toContain(r.status());
  return (
    (await r.json()).expenses as Array<{ _id: string; name: string }>
  ).find((e) => e.name === name)!._id;
}
async function statement(
  api: APIRequestContext,
  term: number,
  entries: Array<[string, number]>
) {
  const r = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/monthly-statement`,
    {
      headers: auth(seed),
      data: {
        term,
        expenses: entries.map(([k, amount]) => ({
          expenseId: expenseIds[k],
          amount
        }))
      }
    }
  );
  expect(r.status(), `the statement of ${term}`).toBe(200);
}

test.describe.configure({ timeout: 5 * 60_000 });

test.beforeAll(async () => {
  test.skip(
    !serverAndBrowserAgreeOnTheMonth(),
    'Month boundary: the server (UTC) and the browser (local time) disagree on which month is current.'
  );
  const api = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  tenant = await createLedgerTenant(api, seed, {
    tenantName: F.tenant,
    propertyName: F.property,
    afmFirst8: F.afm,
    rent: 300,
    monthsBack: 1
  });
  building = await createBillBuilding(api, seed, {
    name: F.building,
    atakPrefix: F.atakPrefix,
    propertyIds: [tenant.propertyId],
    expenseName: F.power,
    billingId: 'TB138-electricity',
    startTerm: LAST_MONTH.term
  });
  expenseIds.power = building.expenseId;
  expenseIds.water = await addExpense(api, F.water, 'water_common');
  expenseIds.cleaning = await addExpense(api, F.cleaning, 'cleaning');
  // last month paid; its water saved after that: it goes on this month's rent («· για …»)
  const last = (await ledgerOf(api, seed, tenant.tenantId)).months.find(
    (m) => m.term === LAST_MONTH.term
  )!;
  await payByApi(api, seed, tenant.tenantId, LAST_MONTH, last.totalToPay);
  await statement(api, LAST_MONTH.term, [['water', 18]]);
  await statement(api, CURRENT.term, [
    ['power', 24],
    ['water', 31],
    ['cleaning', 15]
  ]);
  // a repair on this month's rent, after its last save
  const out = mongoExec(`
    var r = db.occupants.updateOne(
      { _id: ObjectId('${tenant.tenantId}') },
      { $push: { 'rents.$[r].buildingCharges': {
          description: '${F.repair}', amount: 40, buildingName: '${F.building}', type: 'repair' } },
        $inc: { 'rents.$[r].total.grandTotal': 40 } },
      { arrayFilters: [{ 'r.term': ${CURRENT.term} }] }
    );
    print(r.modifiedCount);
  `);
  expect(String(out).trim().split(/\s+/).pop(), 'the repair planted').toBe('1');
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

// the payment window as a phone opens it: Επισκόπηση → «Πληρωμή ενοικίου» → the tenant
async function openWindow(page: Page, amount: number) {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  await page.goto(`el/${encodeURIComponent(seed.realmName)}/dashboard`);
  await page.getByRole('button', { name: 'Πληρωμή ενοικίου' }).first().click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible({ timeout: 60_000 });
  await dialog.getByRole('button', { name: 'Επιλέξτε ενοίκιο' }).click();
  await page.getByText(F.tenant, { exact: true }).last().click();
  await page.locator('[data-cy="addNewPayment"]').click();
  await page.locator('input[name="payments.0.amount"]').fill(String(amount));
  await page.locator('[data-cy="allocMode-0-custom"]').click();
  await expect(page.locator('[data-cy^="allocCustom-0-"]')).toHaveCount(6);
  return dialog;
}
// each row of «Προσαρμοσμένη κατανομή»: the name's full label and what is shown, whether a part
// of it is cut, and whether the name's box lies over «οφειλόμενα» or the field of its row
async function readNames(page: Page) {
  return page.locator('[data-cy^="allocCustom-0-"]').evaluateAll((inputs) =>
    inputs.map((input) => {
      const row = input.parentElement as HTMLElement;
      const box = row.querySelector('[title]') as HTMLElement;
      const others = Array.from(row.children).filter(
        (c) => c !== box
      ) as HTMLElement[];
      const cut = [box, ...Array.from(box.querySelectorAll('span'))].some(
        (el) =>
          (el as HTMLElement).scrollWidth > (el as HTMLElement).clientWidth + 1
      );
      const b = box.getBoundingClientRect();
      const over = others.some((o) => {
        const r = o.getBoundingClientRect();
        return (
          b.left < r.right - 1 &&
          r.left < b.right - 1 &&
          b.top < r.bottom - 1 &&
          r.top < b.bottom - 1
        );
      });
      const space = (s: string) => s.replace(/[\s\u00a0]+/g, ' ').trim();
      return {
        label: space(box.title),
        shown: space(box.innerText),
        cut,
        over
      };
    })
  );
}

test('138.1 — every name whole at 360, 390, 430, 768 and 1280 px, at 100 % and 150 % text; the two shared charges differ; the carried line shows its month', async ({
  page
}) => {
  await openWindow(page, 400);
  const failures: string[] = [];
  for (const width of [360, 390, 430, 768, 1280]) {
    for (const size of ['100%', '150%']) {
      await page.setViewportSize({ width, height: width < 640 ? 844 : 800 });
      await page.evaluate((s) => {
        document.documentElement.style.fontSize = s === '100%' ? '' : s;
      }, size);
      await page.waitForTimeout(300);
      for (const n of await readNames(page)) {
        // (the carried line's month is a part of its own: the text between them is not compared)
        if (
          n.shown.replace(/ /g, '') !== n.label.replace(/ /g, '') ||
          n.cut ||
          n.over
        )
          failures.push(
            `${width}/${size}: «${n.shown}»${n.cut ? ' cut' : ''}${n.over ? ' over its neighbour' : ''}`
          );
      }
    }
  }
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
  expect(failures, 'names not shown whole').toEqual([]);
  await page.setViewportSize({ width: 390, height: 844 });
  const names = (await readNames(page)).map((n) => n.shown);
  const shared = names.filter(
    (n) => n.startsWith('Κοινόχρηστο ') && !n.includes('για ')
  );
  expect(
    shared,
    'the two shared charges, each whole and different'
  ).toHaveLength(2);
  expect(shared[0].slice(0, 9)).toBe(shared[1].slice(0, 9));
  expect(shared[0]).not.toBe(shared[1]);
  expect(
    names.filter(
      (n) => n.includes(F.water) && n.endsWith(forMonth(LAST_MONTH))
    ),
    'the carried line: its name and its month'
  ).toHaveLength(1);
});

test('138.2 — on a phone the last line’s field scrolls above the window’s buttons and takes an amount', async ({
  page
}) => {
  const dialog = await openWindow(page, 400);
  const last = page.locator('[data-cy^="allocCustom-0-"]').last();
  await last.scrollIntoViewIfNeeded();
  const field = (await last.boundingBox())!;
  const buttons = (await dialog
    .getByRole('button', { name: 'Εκτέλεση', exact: true })
    .last()
    .boundingBox())!;
  const cancel = (await dialog
    .getByRole('button', { name: 'Ακύρωση', exact: true })
    .last()
    .boundingBox())!;
  expect(
    field.y + field.height,
    'the field ends above «Ακύρωση» and «Εκτέλεση»'
  ).toBeLessThanOrEqual(Math.min(buttons.y, cancel.y) + 0.5);
  await last.fill('40');
  await expect(last).toHaveValue('40');
});

test('138.3 — a custom split typed and saved is stored as typed, line by line', async ({
  page
}) => {
  const dialog = await openWindow(page, 400);
  const fields = page.locator('[data-cy^="allocCustom-0-"]');
  const typed = [300, 24, 31, 15, 18, 12];
  const keys: string[] = [];
  for (let i = 0; i < typed.length; i++) {
    await fields.nth(i).fill(String(typed[i]));
    keys.push(
      ((await fields.nth(i).getAttribute('data-cy')) || '').replace(
        'allocCustom-0-',
        ''
      )
    );
  }
  const saved = page.waitForResponse(
    (r) =>
      r.url().includes('/api/v2/rents/payment/') &&
      r.request().method() === 'PATCH',
    { timeout: 60_000 }
  );
  await dialog.getByRole('button', { name: 'Εκτέλεση' }).click();
  expect((await saved).status(), 'the payment is saved').toBe(200);
  const out = mongoExec(`
    var t = db.occupants.findOne({ _id: ObjectId('${tenant.tenantId}') });
    var r = t.rents.filter(function (x) { return x.term === ${CURRENT.term}; })[0];
    print(JSON.stringify((r.payments || []).map(function (p) { return (p.allocation || []).map(function (a) { return [a.lineKey, a.amount]; }); })));
  `);
  const stored = JSON.parse(String(out).trim().split('\n').pop() || '[]');
  expect(stored, 'one payment, its allocation as typed').toEqual([
    keys.map((k, i) => [k, typed[i]])
  ]);
});
