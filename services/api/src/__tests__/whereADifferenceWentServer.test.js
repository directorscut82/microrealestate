/* eslint-env node, jest */
/**
 * L1B-WORDS (order 5) — the server's two changes for the screens that say where a difference
 * went (chargecarry.ts):
 *   (6) a share whose `held` / `followed` say where difference lines followed it keeps its
 *       `billing` on the building page even when every entry is billed at its row's figure
 *       (`asShown`): lines that net to the figure (−10 on one rent, +10 on another) are still
 *       said; a row of the page that shows a difference line carries the reader's flag
 *       `differenceLine: true` (the mark `followsShare` of the stored line, under its own name);
 *   and nothing else: for a ledger holding no line with the mark, every answer is, byte for
 *   byte, the main branch's before this order (the frozen b0480bc7 copy in fixtures/).
 * References: literal stored ledgers (fixtures/readersLedgers.js), the stored lines' mark, the
 * frozen copy. Synthetic data only.
 */
import * as MAIN from './fixtures/chargecarry.b0480bc7.js';
import {
  DEC,
  NOV,
  OCT,
  buildingOf,
  diff,
  ledgerInput,
  line,
  pageRows,
  randomWorld,
  rent,
  row,
  tenantOf
} from './fixtures/readersLedgers.js';
import { placeTenantShares, sharesMovedInto } from '../managers/chargecarry.js';
import { E1, withoutLeaseEnded } from './fixtures/readersLedgers.js';

const LEASE = [['p1', '2026-10-01', '2027-09-30']];
const world = (rows, rents) => ({
  expenses: [E1],
  units: [{ propertyId: 'p1', thousandths: 1000, rows, holder: 't1' }],
  tenants: [tenantOf('t1', 'ΔΟΚΙΜΗ ΑΛΦΑ', LEASE, rents)],
  months: [OCT, NOV, DEC],
  currentTerm: DEC
});
const args = (w, term) => ({
  ...ledgerInput(w, term, w.currentTerm),
  units: buildingOf(w).units,
  rows: pageRows(w, term),
  rowOfItsMonth: () => undefined
});

describe('(6) a share whose difference lines net to its figure still says where they went', () => {
  // October: 20 billed and paid; its row lowered to 10 (−10 on November, paid), then back
  // to 20 (+10 on December): the key's lines hold 20 − 10 + 10 = 20, its row's figure
  const NET = () =>
    world(
      [row(OCT, 20)],
      [
        rent(OCT, [line(20)], true),
        rent(NOV, [diff(-10, { forTerm: OCT })], true),
        rent(DEC, [diff(10, { forTerm: OCT })])
      ]
    );
  it('October’s row keeps `billing`, with `held` 20 and both lines in `followed`', () => {
    const [own] = placeTenantShares(args(NET(), OCT)).rows;
    expect(own.amount).toBe(20);
    expect(own.billing).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        status: 'billed',
        billedTerm: OCT,
        billedAmount: 20,
        held: 20,
        followed: [
          { term: NOV, amount: -10 },
          { term: DEC, amount: 10 }
        ]
      }
    ]);
    // the main branch said nothing of them: the row «as shown»
    expect(MAIN.placeTenantShares(args(NET(), OCT)).rows[0].billing).toBe(
      undefined
    );
  });
  it('the same share with no difference line: «as shown», no `billing`, as before', () => {
    const w = world([row(OCT, 20)], [rent(OCT, [line(20)], true)]);
    expect(placeTenantShares(args(w, OCT)).rows[0].billing).toBe(undefined);
    expect(JSON.stringify(placeTenantShares(args(w, OCT)))).toBe(
      JSON.stringify(MAIN.placeTenantShares(args(w, OCT)))
    );
  });
});

describe('(6) the reader’s flag `differenceLine` on a row that shows a difference line', () => {
  // December holds its own 20, the −16 for November (a difference line) and 30 carried in
  // for October (a carried share, no mark)
  const W = () =>
    world(
      [row(NOV, 4), row(DEC, 20)],
      [
        rent(OCT, [], true),
        rent(NOV, [line(20)], true),
        rent(DEC, [
          line(20),
          diff(-16, { forTerm: NOV }),
          line(30, { forTerm: OCT })
        ])
      ]
    );
  it('the −16 for November carries it; the carried 30 and December’s own row do not', () => {
    const rows = placeTenantShares(args(W(), DEC)).rows.map((r) => [
      r.amount,
      r.forTerm ?? null,
      r.differenceLine ?? null
    ]);
    expect(rows).toEqual([
      [20, null, null],
      [-16, NOV, true],
      [30, OCT, null]
    ]);
    expect(
      sharesMovedInto({
        term: DEC,
        propertyIds: ['p1'],
        tenants: W().tenants
      }).map((s) => [s.amount, s.differenceLine ?? null])
    ).toEqual([
      [-16, true],
      [30, null]
    ]);
  });
});

describe('a ledger holding no line with the mark: byte for byte the main branch before this order', () => {
  const RANDOM = 5000;
  it(`${RANDOM} ledgers: placeTenantShares and sharesMovedInto`, () => {
    for (let seed = 1; seed <= RANDOM; seed++) {
      const w = randomWorld(seed);
      for (const term of w.months) {
        const a = args(w, term);
        const units = w.units.map((u) => u.propertyId);
        // (L1B-ENDED's `followedNowhere` left out: checked against its own scan in
        // leaseEndedSaysSo.test.js)
        const mine = JSON.stringify(withoutLeaseEnded(placeTenantShares(a)));
        if (mine !== JSON.stringify(MAIN.placeTenantShares(a)))
          throw new Error(`seed ${seed} term ${term}: placeTenantShares`);
        if (/"differenceLine"/.test(mine))
          throw new Error(`seed ${seed} term ${term}: a new field`);
        const moved = { term, propertyIds: units, tenants: w.tenants };
        if (
          JSON.stringify(sharesMovedInto(moved)) !==
          JSON.stringify(MAIN.sharesMovedInto(moved))
        )
          throw new Error(`seed ${seed} term ${term}: sharesMovedInto`);
      }
    }
  }, 120000);
});
