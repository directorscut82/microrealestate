/* eslint-env node, jest */
/**
 * L1B-READERS (order 4a) R-B — the building page of a month lists a DIFFERENCE line with its
 * sign: `sharesMovedInto` lists a moved-in share above 0, as the main branch did, and a line
 * carrying the mark (`followsShare: true`, carriedshares.ts isDifferenceLine; written only by the
 * engine of order 6) whatever its sign, so the rows of the month and `tenantTotal` are what the
 * tenants' rents hold: a refund with its minus.
 * KEPT APART ON PURPOSE (chargecarry.ts `isListedMovedIn`): the landlord was asked about the
 * row; with the main branch's filter back, only THIS file and spec 133 fail.
 * References: literals (the named cases of the preparation), the frozen 22bbba21 copy and a
 * scan of the rent's own lines written here. Synthetic data only.
 */
import { placeTenantShares, sharesMovedInto } from '../managers/chargecarry.js';
import * as MAIN from './fixtures/chargecarry.22bbba21.js';
import { computeBuildingExpenseBreakdown } from '../businesslogic/tasks/1_base.js';
import {
  DEC,
  NOV,
  buildingOf,
  carriesTheMark,
  namedCases,
  pageRows,
  randomWorld,
  withoutTheMarked
} from './fixtures/readersLedgers.js';

const RANDOM = 20000;
const cents = (v) => Math.round((Number(v) || 0) * 100);

function page(world, term) {
  const hydrated = buildingOf(world);
  return placeTenantShares({
    term,
    currentTerm: DEC,
    buildingName: hydrated.name,
    units: hydrated.units,
    expenseIds: hydrated.expenses.map((e) => e._id),
    billedLiveNames: [],
    rows: computeBuildingExpenseBreakdown(hydrated, term).rows,
    tenants: world.tenants,
    rowOfItsMonth: (forTerm, propertyId, expenseId) =>
      computeBuildingExpenseBreakdown(hydrated, forTerm).rows.find(
        (r) => r.propertyId === propertyId && r.expenseId === expenseId
      )
  });
}
const renter = (rows) =>
  rows
    .filter((r) => r.recipient === 'renter')
    .map((r) => [
      r.propertyId,
      r.recipientName,
      r.amount,
      r.forTerm ?? null,
      r.groupKey ?? null
    ]);

describe('R-B the named cases: December’s page lists each refund with its minus', () => {
  const C = namedCases();
  const A = 'ΔΟΚΙΜΗ ΑΛΦΑ';
  const cases = [
    [
      'A (−16 beside 20)',
      'A',
      [
        ['p1', A, 20, null, null],
        ['p1', A, -16, NOV, 'p1']
      ],
      4
    ],
    [
      'B (−50 beside 20)',
      'B',
      [
        ['p1', A, 20, null, null],
        ['p1', A, -50, NOV, 'p1']
      ],
      -30
    ],
    ['C (−40 alone, the row 0)', 'C', [['p1', A, -40, NOV, 'p1']], -40],
    ['C2 (−40 alone, the row deleted)', 'C2', [['p1', A, -40, NOV, 'p1']], -40],
    [
      'D (two refunds, a repair between: the repair is no row of the page)',
      'D',
      [
        ['p1', A, 20, null, null],
        ['p1', A, 25, null, null],
        ['p1', A, -16, NOV, 'p1'],
        ['p1', A, -10, NOV, 'p1']
      ],
      19
    ],
    [
      'G (the refund of a unit the tenant has left: a group of his own)',
      'G',
      [
        ['p1', 'ΔΟΚΙΜΗ ΒΗΤΑ', 20, null, null],
        ['p2', A, 20, null, null],
        ['p1', A, -16, NOV, 'p1|t1']
      ],
      24
    ],
    [
      'H (the only bill taken back)',
      'H',
      [
        ['p1', A, 20, null, null],
        ['p1', A, -20, NOV, 'p1']
      ],
      0
    ],
    [
      'H2 (one of two bills taken back)',
      'H2',
      [
        ['p1', A, 20, null, null],
        ['p1', A, -20, NOV, 'p1']
      ],
      0
    ]
  ];
  it.each(cases)('%s', (_name, key, rows, total) => {
    const out = page(C[key], DEC);
    expect(renter(out.rows)).toEqual(rows);
    expect(out.tenantTotal).toBe(total);
  });
  it('the refund row keeps the name and the type of its line, and no calculation of its month', () => {
    const refund = page(C.A, DEC).rows.find((r) => r.amount < 0);
    expect([refund.expenseName, refund.expenseType, refund.basis]).toEqual([
      'ΔΟΚΙΜΗ Ρεύμα',
      'electricity_common',
      { kind: 'none' }
    ]);
  });
  it('without the mark, the same −16 is not listed (as the main branch)', () => {
    const W = withoutTheMarked(C.A);
    W.tenants[0].rents[1].buildingCharges.push({
      ...C.A.tenants[0].rents[1].buildingCharges[1],
      followsShare: undefined
    });
    expect(renter(page(W, DEC).rows)).toEqual([['p1', A, 20, null, null]]);
  });
});

describe('R-B random ledgers with the mark: against the rent’s own lines', () => {
  it(`${RANDOM} ledgers: the list is the main branch’s plus every difference line, in the rent’s order`, () => {
    let listed = 0;
    for (let seed = 1; seed <= RANDOM; seed++) {
      const world = randomWorld(seed, { mark: true });
      const units = world.units.map((u) => u.propertyId);
      for (const term of world.months) {
        const got = sharesMovedInto({
          term,
          propertyIds: units,
          tenants: world.tenants
        });
        // the scan: the first rent of the term of each tenant (as the main branch reads it), its
        // lines for an earlier month of the units, above 0 or carrying the mark
        const want = [];
        for (const t of world.tenants) {
          const r = t.rents.find((x) => Number(x?.term) === term);
          for (const l of r?.buildingCharges || []) {
            if (
              !l ||
              !Number.isInteger(l.forTerm) ||
              !l.expenseId ||
              !units.includes(String(l.propertyId ?? ''))
            )
              continue;
            const amount = cents(l.amount) / 100;
            if (!(amount > 0 || carriesTheMark(l))) continue;
            want.push([
              String(t._id),
              String(l.propertyId),
              String(l.expenseId),
              l.forTerm,
              amount
            ]);
          }
        }
        const list = got.map((m) => [
          m.tenantId,
          m.propertyId,
          m.expenseId,
          m.forTerm,
          m.amount
        ]);
        listed += want.filter((w) => w[4] < 0).length;
        if (JSON.stringify(list) !== JSON.stringify(want)) {
          throw new Error(
            `seed ${seed} term ${term}: ${JSON.stringify(list)} ≠ ${JSON.stringify(want)}`
          );
        }
      }
    }
    expect(listed).toBeGreaterThan(RANDOM / 10);
  }, 120000);

  it(`${RANDOM} ledgers: tenantTotal is the main branch’s for the ledger without the marked lines, plus what they hold`, () => {
    for (let seed = 1; seed <= RANDOM; seed++) {
      const world = randomWorld(seed, { mark: true });
      const bare = withoutTheMarked(world);
      const units = world.units.map((u) => u.propertyId);
      for (const term of world.months) {
        const args = (w) => ({
          term,
          currentTerm: world.currentTerm,
          buildingName: 'ΔΟΚΙΜΗ ΟΔΟΣ ΑΛΦΑ 1',
          units: buildingOf(w).units,
          expenseIds: w.expenses.map((e) => e._id),
          billedLiveNames: [],
          rows: pageRows(w, term),
          tenants: w.tenants,
          rowOfItsMonth: () => undefined
        });
        let marked = 0;
        for (const t of world.tenants) {
          const r = t.rents.find((x) => Number(x?.term) === term);
          for (const l of r?.buildingCharges || [])
            if (carriesTheMark(l) && units.includes(String(l.propertyId)))
              marked += cents(l.amount);
        }
        const got = cents(placeTenantShares(args(world)).tenantTotal);
        const want =
          cents(MAIN.placeTenantShares(args(bare)).tenantTotal) + marked;
        if (got !== want)
          throw new Error(`seed ${seed} term ${term}: ${got} ≠ ${want}`);
      }
    }
  }, 180000);
});
