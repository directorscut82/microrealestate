/* eslint-env node, jest */
/**
 * L1B-ENDED (order 6c) — A CHANGED BILL OF A PAID MONTH SAYS SO WHEN THE LEASE HAS ENDED.
 *
 * The engine (order 6) puts «the row today − what the marked lines hold» on the tenant's first
 * OPEN rent. With no open rent left (the lease has ended) nothing takes it, and the screens said
 * nothing. Now:
 *   1. a share (chargecarry.ts `shareOutcomes`, and the page's billing, `placeTenantShares`)
 *      carries `followedNowhere: { amount }` = its figure − what the lines of its key that carry
 *      a mark (priced from a row, or a difference line) hold on ALL the tenant's rents, sign kept,
 *      only when a line covers it, no rent of the tenant is open and the key has a marked line;
 *   2. a take-back's CLOSED entry (billmanager.ts `rentLinesHeldOf`) counts the closed rents'
 *      difference lines in what they keep and names the last closed rent holding a line of the
 *      key; it carries `followedTo` = the key's difference line on the OPEN rent, or, with no rent
 *      open and a marked line of the key, `followedNowhere: 'leaseEnded'`; an OPEN entry neither;
 *   3. without those fields every answer is the engine branch's (the frozen 5076144c copy).
 * References: literals, the scan written below from the order's words, the frozen copy.
 * Synthetic data only.
 */
import { placeTenantShares, shareOutcomes } from '../managers/chargecarry.js';
import { rentLinesHeldOf } from '../managers/billmanager.js';
import * as BASE from './fixtures/chargecarry.5076144c.js';
import {
  DEC,
  NOV,
  buildingOf,
  closedBefore,
  diff,
  ledgerInput,
  line,
  pageRows,
  randomWorld,
  rent,
  row,
  scanLines,
  tenantOf,
  withoutLeaseEnded
} from './fixtures/readersLedgers.js';

const JAN = 2027010100;
const RANDOM = 10000;
const ENDED_NOV = [['p1', '2026-11-01', '2026-11-30']];
const ENDED_DEC = [['p1', '2026-11-01', '2026-12-31']];
const LEASE = [['p1', '2026-11-01', '2027-10-31']];
const world = (rows, windows, rents) => ({
  expenses: [
    {
      _id: 'e1',
      name: 'ΔΟΚΙΜΗ Ρεύμα',
      type: 'electricity_common',
      amount: 0,
      allocationMethod: 'general_thousandths',
      isRecurring: true,
      isVariable: true,
      startTerm: 2026010100,
      customAllocations: []
    }
  ],
  units: [{ propertyId: 'p1', thousandths: 1000, rows, holder: 't1' }],
  tenants: [tenantOf('t1', 'ΔΟΚΙΜΗ ΑΛΦΑ', windows, rents)]
});
const nowhereOf = (w, term, current = DEC) =>
  shareOutcomes(ledgerInput(w, term, current)).map(
    (o) => o.followedNowhere ?? null
  );
const page = (w, term, current = DEC) =>
  placeTenantShares({
    ...ledgerInput(w, term, current),
    units: buildingOf(w).units,
    rows: pageRows(w, term),
    rowOfItsMonth: () => undefined
  });

describe('1. the share: named cases', () => {
  it('F: November paid at 36, lowered to 20, the lease ended 30/11: −16 given back on no rent', () => {
    const w = world([row(NOV, 20)], ENDED_NOV, [rent(NOV, [line(36)], true)]);
    expect(nowhereOf(w, NOV)).toEqual([{ amount: -16 }]);
    const placed = page(w, NOV);
    expect(placed.rows[0].billing).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        status: 'billed',
        billedTerm: NOV,
        billedAmount: 36,
        followedNowhere: { amount: -16 }
      }
    ]);
  });
  it('raised to 50: +14 charged on no rent (the sign is kept)', () => {
    const w = world([row(NOV, 50)], ENDED_NOV, [rent(NOV, [line(36)], true)]);
    expect(nowhereOf(w, NOV)).toEqual([{ amount: 14 }]);
  });
  it('a difference line on a closed rent counts: 20 + 10 held, the row now 50 → +20', () => {
    const w = world([row(NOV, 50)], ENDED_DEC, [
      rent(NOV, [line(20)], true),
      rent(DEC, [diff(10, { forTerm: NOV })], true)
    ]);
    expect(nowhereOf(w, NOV)).toEqual([{ amount: 20 }]);
  });
  it('an open rent is left (December, unpaid): nothing — the engine bills it there', () => {
    const w = world([row(NOV, 20)], LEASE, [
      rent(NOV, [line(36)], true),
      rent(DEC, [], false)
    ]);
    expect(nowhereOf(w, NOV)).toEqual([null]);
    expect(
      page(w, NOV).rows[0].billing.some((b) => 'followedNowhere' in b)
    ).toBe(false);
  });
  it('the share’s own month is open: nothing', () => {
    const w = world([row(DEC, 20)], ENDED_DEC, [rent(DEC, [line(36)], false)]);
    expect(nowhereOf(w, DEC)).toEqual([null]);
  });
  it('a line without the mark (stored before the engine): nothing', () => {
    const bare = line(36);
    delete bare.fromRow;
    const w = world([row(NOV, 20)], ENDED_NOV, [rent(NOV, [bare], true)]);
    expect(nowhereOf(w, NOV)).toEqual([null]);
  });
  it('the figure did not change: nothing, and the row needs no word', () => {
    const w = world([row(NOV, 36)], ENDED_NOV, [rent(NOV, [line(36)], true)]);
    expect(nowhereOf(w, NOV)).toEqual([null]);
    expect(page(w, NOV).rows[0].billing).toBeUndefined();
  });
});

describe('2. the take-back: named cases', () => {
  const units = new Set(['p1']);
  const held = (w, current) =>
    rentLinesHeldOf(w.tenants, units, 'e1', NOV, closedBefore(current));
  const entry = (more) => ({
    tenantId: 't1',
    tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    propertyId: 'p1',
    amount: 0,
    closed: true,
    ...more
  });
  it('b2: November 20 + December paid holding +10, the 10 bill taken back → January −10: December keeps 30, followed to January −10', () => {
    const w = world([row(NOV, 20)], LEASE, [
      rent(NOV, [line(20)], true),
      rent(DEC, [diff(10, { forTerm: NOV })], true),
      rent(JAN, [diff(-10, { forTerm: NOV })], false)
    ]);
    const got = held(w, JAN);
    expect(got).toEqual([
      entry({
        term: DEC,
        held: 30,
        followed: [
          { term: DEC, amount: 10 },
          { term: JAN, amount: -10 }
        ],
        followedTo: { term: JAN, amount: -10 }
      })
    ]);
    // what takeChargeBack makes of it: min(held − the row now, what the take-back lowered)
    expect(Math.min(got[0].held - 20, 10)).toBe(10);
  });
  it('b2, the lease ended 31/12: December keeps 30, followed by no rent', () => {
    const w = world([row(NOV, 20)], ENDED_DEC, [
      rent(NOV, [line(20)], true),
      rent(DEC, [diff(10, { forTerm: NOV })], true)
    ]);
    expect(held(w, JAN)).toEqual([
      entry({
        term: DEC,
        held: 30,
        followed: [{ term: DEC, amount: 10 }],
        followedNowhere: 'leaseEnded'
      })
    ]);
  });
  it('H, the lease ended 30/11, the only bill taken back: November keeps 20, followed by no rent', () => {
    const w = world([], ENDED_NOV, [rent(NOV, [line(20)], true)]);
    expect(held(w, DEC)).toEqual([
      entry({ term: NOV, held: 20, followedNowhere: 'leaseEnded' })
    ]);
  });
  it('an OPEN entry never carries either field', () => {
    const w = world([], ENDED_NOV, [rent(NOV, [line(20)], false)]);
    expect(held(w, NOV)).toEqual([
      entry({ term: NOV, held: 20, closed: false })
    ]);
  });
  it('a line without the mark: no `followedNowhere`', () => {
    const bare = line(20);
    delete bare.fromRow;
    const w = world([], ENDED_NOV, [rent(NOV, [bare], true)]);
    expect(held(w, DEC)).toEqual([entry({ term: NOV, held: 20 })]);
  });
});

// the scan, from the order's words: the key's lines carrying a mark, on all the tenant's rents
const cents = (v) => Math.round((Number(v) || 0) * 100);
function wantNowhere(t, o, term, isClosed) {
  if (o.status !== 'billed' && o.status !== 'moved') return null; // no line covers it
  if ((t.rents || []).some((r) => r && !isClosed(r))) return null; // a rent is open
  const marked = scanLines(t).filter(
    (l) =>
      l.key[0] === o.propertyId &&
      l.key[1] === o.expenseId &&
      l.key[2] === term &&
      (l.priced || l.difference)
  );
  if (!marked.length) return null;
  const d = cents(o.amount) - marked.reduce((s, l) => s + l.cents, 0);
  return d === 0 ? null : { amount: d / 100 };
}

describe('1 and 3, random ledgers', () => {
  it(`${RANDOM} ledgers with the mark and ${RANDOM} without: \`followedNowhere\` against the scan; without it, the engine branch's answers`, () => {
    const seen = { below: 0, above: 0, openLeft: 0, shares: 0 };
    for (const mark of [true, false])
      for (let seed = 1; seed <= RANDOM; seed++) {
        const w = randomWorld(seed, { mark });
        const isClosed = closedBefore(w.currentTerm);
        for (const term of w.months) {
          const input = ledgerInput(w, term, w.currentTerm);
          const got = shareOutcomes(input);
          for (const o of got) {
            seen.shares++;
            const t = w.tenants.find((x) => x._id === o.tenantId);
            const want = wantNowhere(t, o, term, isClosed);
            if (
              JSON.stringify(o.followedNowhere ?? null) !== JSON.stringify(want)
            )
              throw new Error(
                `seed ${seed} mark ${mark} term ${term}: ${JSON.stringify(o)} ≠ ${JSON.stringify(want)}`
              );
            if (want && want.amount < 0) seen.below++;
            if (want && want.amount > 0) seen.above++;
            if (
              !want &&
              (t.rents || []).some((r) => r && !isClosed(r)) &&
              wantNowhere(
                { ...t, rents: t.rents.filter((r) => r && isClosed(r)) },
                o,
                term,
                isClosed
              )
            )
              seen.openLeft++;
          }
          const stripped = got.map(({ followedNowhere: _n, ...rest }) => rest);
          if (
            JSON.stringify(stripped) !==
            JSON.stringify(BASE.shareOutcomes(input))
          )
            throw new Error(
              `seed ${seed} mark ${mark} term ${term}: shareOutcomes`
            );
          const args = {
            ...input,
            units: buildingOf(w).units,
            rows: pageRows(w, term),
            rowOfItsMonth: () => undefined
          };
          if (
            JSON.stringify(withoutLeaseEnded(placeTenantShares(args))) !==
            JSON.stringify(BASE.placeTenantShares(args))
          )
            throw new Error(
              `seed ${seed} mark ${mark} term ${term}: placeTenantShares`
            );
        }
      }
    // every branch is reached
    expect(seen.below).toBeGreaterThan(RANDOM / 20);
    expect(seen.above).toBeGreaterThan(RANDOM / 20);
    expect(seen.openLeft).toBeGreaterThan(RANDOM / 20);
    expect(seen.shares).toBeGreaterThan(RANDOM);
  }, 240000);
});
