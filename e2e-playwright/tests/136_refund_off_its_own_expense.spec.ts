/**
 * A REFUND COMES OFF ITS OWN EXPENSE'S LINE FIRST (order L1B-OWNEXP, 6-pre).
 *
 * A month can hold refunds (credit lines: building lines below 0, for an earlier month whose bill
 * fell after it had closed; the engine that writes them is a later order). A month with Ρεύμα 20 €
 * and Νερό 25 € of its own and two refunds, −16 € for Ρεύμα and −10 € for Νερό, owes 319 €; the
 * payment window lists its lines — and the server attributes a payment to those same lines. Each
 * refund now comes off the line of ITS OWN expense first:
 *
 *   136.1 the payment window, «Προσαρμοσμένη κατανομή», lists Ρεύμα «οφειλόμενα: 4,00 €» and
 *         Νερό «οφειλόμενα: 15,00 €» (before: Ρεύμα not listed, Νερό 19,00 €).
 *
 * HOW THE REFUNDS ARE PLANTED: as specs 132 and 134 plant them, through the database, in the
 * engine's shape with THE MARK of a difference line (`followsShare: true`), on this month's rent,
 * after the last save that prices it. This spec saves nothing after planting (the window is
 * closed without «Εκτέλεση»). Self-cleaning, by exact name. Synthetic data only.
 */
import { expect, request, test } from '@playwright/test';
import { ensureSeedLease, LeaseSeed } from './lib/api';
import {
  BillBuilding,
  createBillBuilding,
  createLedgerTenant,
  LedgerTenant,
  monthRef,
  openRents,
  removeLedgerFixtures,
  rentRow,
  serverAndBrowserAgreeOnTheMonth,
  signIn
} from './lib/ledger';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const CURRENT = monthRef(0);
const LAST_MONTH = monthRef(-1);
const F = {
  tenant: 'ΤΒ-136-ΑΛΦΑ',
  property: 'ΤΒ-136-Διαμέρισμα-Α',
  building: 'ΤΒ-136-Κτίριο-Α',
  atakPrefix: '999361',
  power: 'ΤΒ-136 Ρεύμα',
  water: 'ΤΒ-136 Νερό',
  afm: '99900061'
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

let seed: LeaseSeed;
let tenant: LedgerTenant;
let building: BillBuilding;
let waterId = '';

// a refund for last month on this month's rent, through the database, with the mark
function plantRefund(
  expenseId: string,
  name: string,
  type: string,
  amount: number
) {
  const out = mongoExec(`
    var r = db.occupants.updateOne(
      { _id: ObjectId('${tenant.tenantId}') },
      { $push: { 'rents.$[r].buildingCharges': {
          description: '${name}', amount: ${amount}, buildingName: '${F.building}',
          type: '${type}', propertyId: '${tenant.propertyId}', expenseId: '${expenseId}',
          forTerm: ${LAST_MONTH.term}, fromRow: true, followsShare: true } },
        $inc: { 'rents.$[r].total.grandTotal': ${amount} } },
      { arrayFilters: [{ 'r.term': ${CURRENT.term} }] }
    );
    print(r.modifiedCount);
  `);
  expect(
    String(out).trim().split(/\s+/).pop(),
    `the refund of ${name} planted`
  ).toBe('1');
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
    monthsBack: 0
  });
  building = await createBillBuilding(api, seed, {
    name: F.building,
    atakPrefix: F.atakPrefix,
    propertyIds: [tenant.propertyId],
    expenseName: F.power,
    billingId: 'TB136-P',
    startTerm: CURRENT.term
  });
  const water = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/expenses`,
    {
      headers: auth(seed),
      data: {
        name: F.water,
        type: 'water_common',
        amount: 0,
        isVariable: true,
        allocationMethod: 'general_thousandths',
        isRecurring: true,
        startTerm: CURRENT.term,
        billingId: 'TB136-W'
      }
    }
  );
  expect([200, 201], 'the expense Νερό').toContain(water.status());
  waterId = (
    (await water.json()).expenses as Array<{ _id: string; name: string }>
  ).find((e) => e.name === F.water)!._id;
  // this month's own shares: Ρεύμα 20 €, Νερό 25 €
  const saved = await api.post(
    `${GATEWAY}/api/v2/buildings/${building.buildingId}/monthly-statement`,
    {
      headers: auth(seed),
      data: {
        term: CURRENT.term,
        expenses: [
          { expenseId: building.expenseId, amount: 20 },
          { expenseId: waterId, amount: 25 }
        ]
      }
    }
  );
  expect(saved.status(), 'the month’s statement').toBe(200);
  plantRefund(building.expenseId, F.power, 'electricity_common', -16);
  plantRefund(waterId, F.water, 'water_common', -10);
  await api.dispose();
});

test.afterAll(async () => {
  if (!seed) return;
  const api = await request.newContext();
  await removeLedgerFixtures(api, seed, FIXTURES);
  await api.dispose();
});

test('136.1 — the payment window lists «Ρεύμα 4,00 €» and «Νερό 15,00 €»: each refund off its own expense’s line (before: Ρεύμα not listed, Νερό 19,00 €)', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page);
  await openRents(page, seed.realmName, CURRENT, F.tenant);
  const row = rentRow(page, F.tenant);
  await expect(row, 'the tenant’s row').toBeVisible({ timeout: 60_000 });
  await row.getByRole('button', { name: 'Καταχώρηση πληρωμής' }).click();
  const dialog = page.locator('[role=dialog]');
  await expect(dialog).toBeVisible();
  await page.locator('[data-cy="addNewPayment"]').click();
  await page.locator('input[name="payments.0.amount"]').fill('319');
  await page.locator('[data-cy="allocMode-0-custom"]').click();
  // each line of «Προσαρμοσμένη κατανομή»: its name and «οφειλόμενα: …»
  const lines = await dialog
    .locator('[data-cy^="allocCustom-0-"]')
    .evaluateAll((inputs) =>
      inputs.map((input) => {
        let el = input.parentElement;
        while (el && !/οφειλόμενα/.test(el.textContent || ''))
          el = el.parentElement;
        return (el?.textContent || '').replace(/[\s\u00a0]+/g, ' ').trim();
      })
    );
  const owedOf = (expense: string) =>
    lines
      .filter((l) => l.includes(expense))
      .map((l) => (l.match(/οφειλόμενα: ([\d.,]+ €)/) || [])[1]);
  expect(
    { power: owedOf(F.power), water: owedOf(F.water) },
    `the window’s lines: ${lines.join(' / ')}`
  ).toEqual({ power: ['4,00 €'], water: ['15,00 €'] });
});
