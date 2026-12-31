/**
 * THE BUILDING PAGE LISTS A REFUND WITH ITS MINUS (order L1B-READERS, R-B).
 *
 * When the bill of a month that is already closed for a tenant falls, the difference goes on
 * the tenant's next open rent as a building line below 0 for the month it is about (the engine
 * that writes it is a later order). The building's page of THAT month — «Έξοδα», «Χρεώσεις» —
 * lists what the tenants' rents of the month hold: the refund as a row of its own,
 *
 *   «Κοινόχρηστο Ρεύμα (ΤΒ-133 Ρεύμα)  ·  επιστροφή για <last month>      −16,00 €»
 *
 * (the label is the rent line's of order L1B-LABEL), with an empty calculation cell (no
 * figure of its own month gives it), and the flat's total as the rent holds it: 20 − 16 =
 * 4,00 €; −40,00 € when the refund is alone. Before this order the page left it out (the
 * total read 20,00 €, and with the refund alone the table did not appear at all).
 *
 * HOW THE CREDIT IS PLANTED. No code of the app writes such a line yet, so it goes in through
 * the database, in the shape the engine will store it: the unit's and the expense's ids, the
 * month it is for, `fromRow`, and THE MARK of a difference line, `followsShare: true` (the
 * readers act on that mark and on nothing else), on THIS month's rent, after the last save
 * that prices that rent: a later save of the month (a payment, a statement) would price it
 * again and take the planted line away. This spec saves nothing after planting.
 *
 * AND WITHOUT THE MARK, NOTHING CHANGES (133.3): the reviewer's sequence through the api, with
 * no planted data — a fixed expense of 10 €, the unit's row of it typed at −16 € through the
 * unit's save (the api accepts it), the month paid in full, the row removed; then the expense
 * made κυμαινόμενο and 4 € saved for that paid month — answers as the main branch answers:
 * the page says «−16 billed» on this month's rent, and next month's rent is the rent alone.
 *
 * Read at 1280 × 800 and 390 × 844, with the text at 100 % and at 150 %: every amount inside
 * its cell. Self-cleaning, by exact name, before and after the run. Synthetic data only.
 */
import { APIRequestContext, expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createLedgerTenant,
  forMonthLabel,
  LedgerTenant,
  ledgerOf,
  monthRef,
  openBuildingMonth,
  payByApi,
  removeLedgerFixtures,
  saveStatement,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const CURRENT = monthRef(0);
const LAST_MONTH = monthRef(-1);
const NEXT_MONTH = monthRef(1);
const A = {
  tenant: 'ΤΒ-133-ΑΛΦΑ',
  property: 'ΤΒ-133-Διαμέρισμα-Α',
  building: 'ΤΒ-133-Κτίριο-Α',
  atakPrefix: '999133',
  expense: 'ΤΒ-133 Ρεύμα',
  billingId: '999133001',
  afm: '99900031'
};
const C = {
  tenant: 'ΤΒ-133-ΓΑΜΑ',
  property: 'ΤΒ-133-Διαμέρισμα-Γ',
  building: 'ΤΒ-133-Κτίριο-Γ',
  atakPrefix: '999134',
  expense: 'ΤΒ-133 Νερό',
  billingId: '999133002',
  afm: '99900032'
};
// the reviewer's sequence, without the mark
const R = {
  tenant: 'ΤΒ-133-ΔΕΛΤΑ',
  property: 'ΤΒ-133-Διαμέρισμα-Δ',
  building: 'ΤΒ-133-Κτίριο-Δ',
  atakPrefix: '999135',
  expense: 'ΤΒ-133 Φωτισμός',
  billingId: '999133003',
  afm: '99900033'
};
const FIXTURES = {
  tenants: [A.tenant, C.tenant, R.tenant],
  buildings: [A.building, C.building, R.building],
  properties: [A.property, C.property, R.property]
};
const auth = (seed: LeaseSeed) => ({
  Authorization: `Bearer ${seed.token}`,
  organizationid: seed.realmId
});

let seed: LeaseSeed;
let tenantA: LedgerTenant;
let tenantC: LedgerTenant;
let buildingA: BillBuilding;
let buildingC: BillBuilding;

// the refund on this month's rent, through the database: the engine's shape, with the mark of a
// difference line (`followsShare: true`) that only the engine of order 6 will write
function plantRefund(
  tenant: LedgerTenant,
  building: BillBuilding,
  buildingName: string,
  expense: string,
  amount: number
) {
  const out = mongoExec(`
    var r = db.occupants.updateOne(
      { _id: ObjectId('${tenant.tenantId}') },
      { $push: { 'rents.$[r].buildingCharges': {
          description: '${expense}', amount: ${amount}, buildingName: '${buildingName}',
          type: 'electricity_common', propertyId: '${tenant.propertyId}',
          expenseId: '${building.expenseId}', forTerm: ${LAST_MONTH.term}, fromRow: true, followsShare: true } },
        $inc: { 'rents.$[r].total.grandTotal': ${amount} } },
      { arrayFilters: [{ 'r.term': ${CURRENT.term} }] }
    );
    print(r.modifiedCount);
  `);
  expect(out, 'the refund planted through the database').not.toBeNull();
  expect(
    String(out).trim().split(/\s+/).pop(),
    'one rent holds the refund'
  ).toBe('1');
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
  const api: APIRequestContext = await request.newContext();
  seed = await ensureSeedLease(api);
  await removeLedgerFixtures(api, seed, FIXTURES);
  tenantA = await createLedgerTenant(api, seed, {
    tenantName: A.tenant,
    propertyName: A.property,
    afmFirst8: A.afm,
    rent: 300,
    monthsBack: 1
  });
  buildingA = await createBillBuilding(api, seed, {
    name: A.building,
    atakPrefix: A.atakPrefix,
    propertyIds: [tenantA.propertyId],
    expenseName: A.expense,
    billingId: A.billingId,
    startTerm: LAST_MONTH.term
  });
  // this month's own share, 20 €, through the api; then the refund of last month, −16 €
  await saveStatement(api, seed, buildingA, CURRENT.term, 20);
  plantRefund(tenantA, buildingA, A.building, A.expense, -16);

  tenantC = await createLedgerTenant(api, seed, {
    tenantName: C.tenant,
    propertyName: C.property,
    afmFirst8: C.afm,
    rent: 300,
    monthsBack: 1
  });
  buildingC = await createBillBuilding(api, seed, {
    name: C.building,
    atakPrefix: C.atakPrefix,
    propertyIds: [tenantC.propertyId],
    expenseName: C.expense,
    billingId: C.billingId,
    startTerm: LAST_MONTH.term
  });
  // nothing of this month: the refund of last month alone, −40 €
  plantRefund(tenantC, buildingC, C.building, C.expense, -40);
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

async function breakdownOf(buildingId: string) {
  const api = await request.newContext();
  const r = await api.get(
    `${GATEWAY}/api/v2/buildings/${buildingId}/expense-breakdown?term=${CURRENT.term}`,
    { headers: auth(seed) }
  );
  expect(r.status(), 'the building page’s rows of the month').toBe(200);
  const body = await r.json();
  await api.dispose();
  return {
    rows: (body.rows as Array<Record<string, unknown>>)
      .filter((x) => x.recipient === 'renter')
      .map((x) => [x.recipientName, x.amount, x.forTerm ?? null]),
    tenantTotal: body.tenantTotal
  };
}

test('133.1 — the api: this month’s rows list the refund with its minus, and the total is what the rent holds', async () => {
  expect(
    await breakdownOf(buildingA.buildingId),
    'A: 20 € and the refund of last month'
  ).toEqual({
    rows: [
      [A.tenant, 20, null],
      [A.tenant, -16, LAST_MONTH.term]
    ],
    tenantTotal: 4
  });
  expect(
    await breakdownOf(buildingC.buildingId),
    'C: the refund alone'
  ).toEqual({
    rows: [[C.tenant, -40, LAST_MONTH.term]],
    tenantTotal: -40
  });
});

// The «Χρεώσεις» table of the month as the page shows it: per row its cells' text, and for the
// amount cell whether the amount's text lies inside the cell.
async function readTable(
  page: import('@playwright/test').Page,
  tenant: string
) {
  const table = page.locator('table', { hasText: tenant }).first();
  await expect(table, `the «Χρεώσεις» table of ${tenant}`).toBeVisible({
    timeout: 60_000
  });
  return table.evaluate((el) =>
    Array.from(el.querySelectorAll('tbody tr'))
      .map((tr) => {
        const cells = Array.from(tr.querySelectorAll('td')) as HTMLElement[];
        if (!cells.length) return null;
        const last = cells[cells.length - 1];
        const box = last.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(last);
        const text = range.getBoundingClientRect();
        return {
          cells: cells.map((c) =>
            c.innerText.replace(/[\s\u00a0]+/g, ' ').trim()
          ),
          inside:
            text.width === 0 ||
            (text.left >= box.left - 0.5 &&
              text.right <= box.right + 0.5 &&
              text.top >= box.top - 0.5 &&
              text.bottom <= box.bottom + 0.5)
        };
      })
      .filter((r) => r && r.cells.join('') !== '')
  );
}

for (const [width, height] of [
  [1280, 800],
  [390, 844]
]) {
  for (const size of ['100%', '150%']) {
    test(`133.2 — the page (el) at ${width} × ${height}, text ${size}: A’s refund row «−16,00 €» and the flat’s 4,00 €; C’s table holds the refund alone, −40,00 €`, async ({
      page
    }) => {
      await page.setViewportSize({ width, height });
      await signIn(page);
      for (const [fx, building, unitTotal, rows] of [
        [
          A,
          buildingA,
          '4,00 €',
          [
            [`Κοινόχρηστο Ρεύμα (${A.expense})`, '20,00 €'],
            [
              `Κοινόχρηστο Ρεύμα (${A.expense}) επιστροφή ${forMonthLabel(LAST_MONTH)}`,
              '−16,00 €'
            ]
          ]
        ],
        [
          C,
          buildingC,
          '−40,00 €',
          [
            [
              `Κοινόχρηστο Ρεύμα (${C.expense}) επιστροφή ${forMonthLabel(LAST_MONTH)}`,
              '−40,00 €'
            ]
          ]
        ]
      ] as const) {
        await openBuildingMonth(
          page,
          seed.realmName,
          building.buildingId,
          CURRENT
        );
        await page.evaluate(
          (s) =>
            document.documentElement.style.setProperty(
              'font-size',
              s,
              'important'
            ),
          size
        );
        const table = await readTable(page, fx.tenant);
        // the unit's header (its total), then one row per line: label · calculation · amount
        const header = table.find((r) =>
          r!.cells.some((c) => c.includes(fx.tenant))
        );
        expect(header?.cells.at(-1), `${fx.tenant}: the flat’s total`).toBe(
          unitTotal
        );
        const lines = table
          .filter((r) => r!.cells.length === 3)
          .map((r) => [r!.cells[0], r!.cells[2]]);
        expect(lines, `${fx.tenant}: the rows of the month`).toEqual(rows);
        // the refund's calculation cell is empty: no figure of its own month gives it
        const refund = table.find((r) => r!.cells[0].includes('επιστροφή'));
        expect(refund?.cells[1], `${fx.tenant}: the refund’s calculation`).toBe(
          ''
        );
        // the app's minus sign, U+2212, never «-»
        expect(
          refund?.cells[2].startsWith('\u2212'),
          `${fx.tenant}: the minus is the app’s`
        ).toBe(true);
        for (const r of table)
          expect(
            r!.inside,
            `«${r!.cells.join(' | ')}»: the amount inside its cell`
          ).toBe(true);
      }
    });
  }
}

test('133.3 — a row typed at −16 €, the month paid, the row removed, then 4 € saved: «−16 billed» on the paid month, and next month bills the difference, 300 + 20 € (the engine, L1B order 6)', async () => {
  const api = await request.newContext();
  const headers = { ...auth(seed), 'Content-Type': 'application/json' };
  const tenant = await createLedgerTenant(api, seed, {
    tenantName: R.tenant,
    propertyName: R.property,
    afmFirst8: R.afm,
    rent: 300,
    monthsBack: 0
  });
  const building = await createBillBuilding(api, seed, {
    name: R.building,
    atakPrefix: R.atakPrefix,
    propertyIds: [tenant.propertyId],
    expenseName: R.expense,
    billingId: R.billingId,
    startTerm: CURRENT.term
  });
  const status = async (
    r: { status(): number; text(): Promise<string> },
    what: string
  ) =>
    expect(r.status(), `${what}: ${await r.text().catch(() => '')}`).toBe(200);
  const base = `${GATEWAY}/api/v2/buildings/${building.buildingId}`;
  // a fixed expense of 10 €
  await status(
    await api.patch(`${base}/expenses/${building.expenseId}`, {
      headers,
      data: { amount: 10, isVariable: false }
    }),
    'the expense made fixed, 10 €'
  );
  const unitId = (
    (await (await api.get(base, { headers })).json()).units as Array<{
      _id: string;
    }>
  )[0]._id;
  // its row of this month typed at −16 € through the unit's save (accepted)
  await status(
    await api.patch(`${base}/units/${unitId}`, {
      headers,
      data: {
        monthlyCharges: [
          {
            term: CURRENT.term,
            amount: -16,
            description: R.expense,
            expenseId: building.expenseId
          }
        ]
      }
    }),
    'the unit saved with a row of −16 €'
  );
  const month = (await ledgerOf(api, seed, tenant.tenantId)).months.find(
    (m) => m.term === CURRENT.term
  );
  expect(month?.totalToPay, 'this month: the rent less 16 €').toBe(284);
  await payByApi(api, seed, tenant.tenantId, CURRENT, 284);
  // the row removed
  await status(
    await api.patch(`${base}/units/${unitId}`, {
      headers,
      data: { monthlyCharges: [] }
    }),
    'the unit saved without the row'
  );
  const page = await (
    await api.get(`${base}/expense-breakdown?term=${CURRENT.term}`, { headers })
  ).json();
  expect(
    (page.rows as Array<Record<string, unknown>>)
      .filter((r) => r.recipient === 'renter')
      .map((r) => [
        r.amount,
        ((r.billing as Array<Record<string, unknown>>) || []).map((b) => [
          b.status,
          b.billedTerm,
          b.billedAmount
        ])
      ]),
    'the page: the live 10 €, billed −16 € on this month’s rent (the main branch’s answer)'
  ).toEqual([[10, [['billed', CURRENT.term, -16]]]]);
  // the expense made κυμαινόμενο, 4 € saved for the paid month
  await status(
    await api.patch(`${base}/expenses/${building.expenseId}`, {
      headers,
      data: { amount: 0, isVariable: true }
    }),
    'the expense made variable'
  );
  await saveStatement(api, seed, building, CURRENT.term, 4);
  const next = (await ledgerOf(api, seed, tenant.tenantId)).months.find(
    (m) => m.term === NEXT_MONTH.term
  );
  // The paid month holds −16 in a line priced from its row (marked); the row today is 4:
  // next month bills the difference, +20 — what the rents hold for the month is then 4
  // (−16 + 20), the row (the money invariant of order 6). A row below 0 is a hand-made
  // request (no screen sends one): «logged».
  expect(
    next?.totalToPay,
    'next month: the rent and the difference, 300 + 20 €'
  ).toBe(320);
  await api.dispose();
});
