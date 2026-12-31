/* eslint-env node, jest */
/**
 * L1B-READERS (order 4a) R-C — after a take-back, what a closed rent kept of the bill
 * (billmanager.ts `rentLinesHeldOf`, behind `rentLinesHolding`): a DIFFERENCE line (`followsShare:
 * true`, carriedshares.ts isDifferenceLine; written only by the engine of order 6) is no part
 * of what a rent kept; it is named on the first closed entry of its tenant and unit
 * (`followed`, in term order): the KEY's lines, every change of the figure, not this bill's part.
 * L1B-ENDED (order 6c): on a CLOSED entry, what the closed rents keep includes their difference
 * lines (the entry then names the last closed rent holding a line of the key); `followedTo` is the
 * key's difference line on an OPEN rent (where this take-back went), and with no open rent left
 * and a line of the key carrying a mark, `followedNowhere: 'leaseEnded'`.
 * References: literals, and the main branch's rentLinesHolding written out in
 * fixtures/readersLedgers.js, on the ledger without its marked lines. Synthetic data only.
 */
import { rentLinesHeldOf } from '../managers/billmanager.js';
import {
  DEC,
  NOV,
  closedBefore,
  line,
  mainHeld,
  namedCases,
  randomWorld,
  rent,
  scanDifferences,
  scanLines,
  tenantOf,
  withoutTheMarked
} from './fixtures/readersLedgers.js';

const RANDOM = 20000;
const held = (world, term = NOV, expenseId = 'e1', current = DEC) =>
  rentLinesHeldOf(
    world.tenants,
    new Set(world.units.map((u) => u.propertyId)),
    expenseId,
    term,
    closedBefore(current)
  );

describe('R-C the named cases', () => {
  const C = namedCases();
  const entry = (h, followed, more = {}) => ({
    tenantId: 't1',
    tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    propertyId: 'p1',
    term: NOV,
    amount: 0,
    held: h,
    closed: true,
    ...(followed ? { followed } : {}),
    ...more
  });
  // L1B-ENDED: where this take-back went, the key's difference line on the open rent
  const to = (term, amount) => ({ followedTo: { term, amount } });
  it('A: November keeps 20; −16 followed on December', () => {
    expect(held(C.A)).toEqual([
      entry(20, [{ term: DEC, amount: -16 }], to(DEC, -16))
    ]);
  });
  it('H (the only bill taken back): November keeps 20; −20 followed on December', () => {
    expect(held(C.H)).toEqual([
      entry(20, [{ term: DEC, amount: -20 }], to(DEC, -20))
    ]);
  });
  it('H2 (one of two bills): November keeps 30; −20 followed', () => {
    expect(held(C.H2)).toEqual([
      entry(30, [{ term: DEC, amount: -20 }], to(DEC, -20))
    ]);
  });
  it('the other expense of D: its own difference line only', () => {
    expect(held(C.D, NOV, 'e2')).toEqual([
      entry(30, [{ term: DEC, amount: -10 }], to(DEC, -10))
    ]);
  });
  it('G: the tenant who held the unit in November', () => {
    expect(held(C.G)).toEqual([
      entry(20, [{ term: DEC, amount: -16 }], to(DEC, -16))
    ]);
  });
  it('the lease ended in November (no later rent): 20 kept, followed by no rent', () => {
    const L = {
      units: [{ propertyId: 'p1' }],
      tenants: [
        tenantOf(
          't1',
          'ΔΟΚΙΜΗ ΑΛΦΑ',
          [['p1', '2026-11-01', '2026-11-30']],
          [rent(NOV, [line(20)], true)]
        )
      ]
    };
    expect(held(L)).toEqual([
      entry(20, undefined, { followedNowhere: 'leaseEnded' })
    ]);
  });
});

describe('R-C random ledgers with the mark', () => {
  it(`${RANDOM} ledgers: the main branch’s entries for the ledger without its marked lines, plus \`followed\`, \`followedTo\`, \`followedNowhere\` and the closed difference lines`, () => {
    let named = 0;
    const ended = { to: 0, nowhere: 0, closedDiff: 0 };
    for (let seed = 1; seed <= RANDOM; seed++) {
      const world = randomWorld(seed, { mark: true });
      const bare = withoutTheMarked(world);
      const units = new Set(world.units.map((u) => u.propertyId));
      const isClosed = closedBefore(world.currentTerm);
      for (const term of world.months)
        for (const e of world.expenses) {
          const got = rentLinesHeldOf(
            world.tenants,
            units,
            e._id,
            term,
            isClosed
          );
          const want = mainHeld(bare.tenants, units, e._id, term, isClosed);
          // `followed`: on the first closed entry of each tenant and unit
          const seen = new Set();
          for (const w of want) {
            if (!w.closed || seen.has(`${w.tenantId}|${w.propertyId}`))
              continue;
            seen.add(`${w.tenantId}|${w.propertyId}`);
            const t = world.tenants.find((x) => x._id === w.tenantId);
            const f = scanDifferences(t)
              .filter(
                (l) =>
                  l.key[0] === w.propertyId &&
                  l.key[1] === e._id &&
                  l.key[2] === term
              )
              .map((l, at) => ({ l, at }))
              .sort((a, b) => a.l.rentTerm - b.l.rentTerm || a.at - b.at)
              .map(({ l }) => ({ term: l.rentTerm, amount: l.cents / 100 }));
            if (f.length) {
              w.followed = f;
              named++;
            }
          }
          // L1B-ENDED, the scan: per CLOSED entry, the key's difference lines on closed rents
          // add to what is kept (and the entry names the last such rent); the last one on an
          // open rent is `followedTo`; else, no rent open and a marked line of the key:
          // `followedNowhere`
          for (const w of want) {
            if (!w.closed) continue;
            const t = world.tenants.find((x) => x._id === w.tenantId);
            const rentAt = (rt) => t.rents.find((r) => Number(r?.term) === rt);
            const ofKey = scanDifferences(t)
              .filter(
                (l) =>
                  l.key[0] === w.propertyId &&
                  l.key[1] === e._id &&
                  l.key[2] === term
              )
              .map((l, at) => ({ l, at }))
              .sort((a, b) => a.l.rentTerm - b.l.rentTerm || a.at - b.at)
              .map(({ l }) => l);
            for (const l of ofKey.filter(
              (x) => rentAt(x.rentTerm) && isClosed(rentAt(x.rentTerm))
            )) {
              w.held = Math.round((w.held + l.cents / 100) * 100) / 100;
              if (l.rentTerm > w.term) w.term = l.rentTerm;
              ended.closedDiff++;
            }
            const open = ofKey.filter(
              (x) => rentAt(x.rentTerm) && !isClosed(rentAt(x.rentTerm))
            );
            const marked = scanLines(t).some(
              (l) =>
                l.key[0] === w.propertyId &&
                l.key[1] === e._id &&
                l.key[2] === term &&
                (l.priced || l.difference)
            );
            if (open.length) {
              const last = open[open.length - 1];
              w.followedTo = { term: last.rentTerm, amount: last.cents / 100 };
              ended.to++;
            } else if (marked && !t.rents.some((r) => r && !isClosed(r))) {
              w.followedNowhere = 'leaseEnded';
              ended.nowhere++;
            }
          }
          if (JSON.stringify(got) !== JSON.stringify(want)) {
            throw new Error(
              `seed ${seed} term ${term} ${e._id}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`
            );
          }
        }
    }
    expect(named).toBeGreaterThan(RANDOM / 20);
    // every branch of the scan is reached
    expect(ended.to).toBeGreaterThan(RANDOM / 50);
    expect(ended.nowhere).toBeGreaterThan(RANDOM / 50);
    expect(ended.closedDiff).toBeGreaterThan(RANDOM / 50);
  }, 180000);
});
