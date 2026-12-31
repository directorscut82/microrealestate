/* eslint-env node, jest */
/**
 * L1B-READERS (order 4a) R-A — a DIFFERENCE line holds no row, and the share says where it is.
 *
 * When a share's figure changes after its month has closed, the engine of order 6 will write
 * the difference on the tenant's next open rent, above or below 0, with ONE mark: `followsShare:
 * true` (carriedshares.ts isDifferenceLine). The readers of «where a share went»
 * (chargecarry.ts readLedgers → shareOutcomes → placeTenantShares; the statement's, the
 * confirm's and the take-back's answers) do not hand such a line to coverRows, and add two
 * fields to the share's answer, only when its key has one: `held` (what the key's lines priced
 * from a row and its difference lines hold) and `followed` ([{term, amount}] in term order).
 * Every other field is the main branch's answer for the ledger without its marked lines (the
 * frozen 22bbba21 copy in fixtures/). A line WITHOUT the mark: readersNoOp.test.js.
 * References: literals (the named cases of the preparation), the scans of
 * fixtures/readersLedgers.js (written from the order's words), the frozen copy.
 * Synthetic data only.
 */
import { placeTenantShares, shareOutcomes } from '../managers/chargecarry.js';
import * as MAIN from './fixtures/chargecarry.22bbba21.js';
import { computeBuildingExpenseBreakdown } from '../businesslogic/tasks/1_base.js';
import {
  DEC,
  NOV,
  buildingOf,
  ledgerInput,
  namedCases,
  pageRows,
  randomWorld,
  scanDifferences,
  scanFields,
  withoutTheMarked
} from './fixtures/readersLedgers.js';

const RANDOM = 20000;
const brief = (o) => [
  o.propertyId,
  o.tenantId,
  o.expenseId,
  o.amount,
  o.status,
  o.billedTerm,
  o.billedAmount,
  o.reason ?? null,
  o.held ?? null,
  o.followed ?? null
];
// (`followedNowhere`, L1B-ENDED: the lease has ended and no open rent follows a changed figure;
// checked against its own scan in leaseEndedSaysSo.test.js)
const withoutNew = (list) =>
  list.map(({ held: _h, followed: _f, followedNowhere: _n, ...rest }) => rest);

// the building page of a month, as the manager builds it (the engine's own breakdown)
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

describe('R-A the named cases (their difference lines carry the mark): what became of November’s share', () => {
  const C = namedCases();
  const nov = (key) => shareOutcomes(ledgerInput(C[key], NOV)).map(brief);
  const DECM16 = [{ term: DEC, amount: -16 }];

  it('A (−16 beside 20): billed 20 on November, held 4, followed by −16 on December', () => {
    expect(nov('A')).toEqual([
      ['p1', 't1', 'e1', 4, 'billed', NOV, 20, null, 4, DECM16]
    ]);
  });
  it('B (−50 beside 20): billed 70, held 20, followed by −50', () => {
    expect(nov('B')).toEqual([
      [
        'p1',
        't1',
        'e1',
        20,
        'billed',
        NOV,
        70,
        null,
        20,
        [{ term: DEC, amount: -50 }]
      ]
    ]);
  });
  it('C and C2 (the row set to 0, the row deleted): no share, as the main branch says', () => {
    expect(nov('C')).toEqual([]);
    expect(nov('C2')).toEqual([]);
  });
  it('D (two credits, two expenses, a repair between): each expense its own', () => {
    expect(nov('D')).toEqual([
      ['p1', 't1', 'e1', 4, 'billed', NOV, 20, null, 4, DECM16],
      [
        'p1',
        't1',
        'e2',
        20,
        'billed',
        NOV,
        30,
        null,
        20,
        [{ term: DEC, amount: -10 }]
      ]
    ]);
  });
  it('G (two tenants of one unit): the one who held it in November, on his own December', () => {
    expect(nov('G')).toEqual([
      ['p1', 't1', 'e1', 4, 'billed', NOV, 20, null, 4, DECM16]
    ]);
  });
  it('H (the only bill taken back: row 0): no share; H2 (one of two): held 10, −20', () => {
    expect(nov('H')).toEqual([]);
    expect(nov('H2')).toEqual([
      [
        'p1',
        't1',
        'e1',
        10,
        'billed',
        NOV,
        30,
        null,
        10,
        [{ term: DEC, amount: -20 }]
      ]
    ]);
  });
  it('the November page: the row says where it went and that it was followed', () => {
    const { rows, tenantTotal } = page(C.A, NOV);
    expect(
      rows
        .filter((r) => r.recipient === 'renter')
        .map((r) => [r.propertyId, r.amount, r.billing])
    ).toEqual([
      [
        'p1',
        4,
        [
          {
            tenantId: 't1',
            tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
            status: 'billed',
            billedTerm: NOV,
            billedAmount: 20,
            held: 4,
            followed: DECM16
          }
        ]
      ]
    ]);
    expect(tenantTotal).toBe(20);
  });
  it('rents stored out of term order: the same answer (the marked line never takes the row)', () => {
    const A = namedCases().A;
    A.tenants[0].rents.reverse();
    expect(shareOutcomes(ledgerInput(A, NOV)).map(brief)).toEqual([
      ['p1', 't1', 'e1', 4, 'billed', NOV, 20, null, 4, DECM16]
    ]);
  });
  it('December: no share of December has a difference line: no new field on its rows', () => {
    for (const key of ['A', 'B', 'D', 'G', 'H', 'H2']) {
      const out = shareOutcomes(ledgerInput(C[key], DEC));
      expect(out.filter((o) => 'held' in o || 'followed' in o)).toEqual([]);
    }
  });
});

describe('R-A random ledgers with the mark', () => {
  it(`${RANDOM} ledgers: \`held\` and \`followed\` of every share against the scan written in the test`, () => {
    let shares = 0;
    let withFields = 0;
    for (let seed = 1; seed <= RANDOM; seed++) {
      const world = randomWorld(seed, { mark: true });
      for (const term of world.months) {
        for (const o of shareOutcomes(
          ledgerInput(world, term, world.currentTerm)
        )) {
          shares++;
          const t = world.tenants.find((x) => x._id === o.tenantId);
          const want = scanFields(t, [o.propertyId, o.expenseId, term]);
          const got = {};
          if ('held' in o) got.held = o.held;
          if ('followed' in o) got.followed = o.followed;
          if (want.followed) withFields++;
          if (JSON.stringify(got) !== JSON.stringify(want)) {
            throw new Error(
              `seed ${seed} term ${term}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`
            );
          }
        }
      }
    }
    expect(shares).toBeGreaterThan(RANDOM);
    expect(withFields).toBeGreaterThan(RANDOM / 20);
  }, 120000);

  it(`${RANDOM} ledgers: every other field the main branch’s for the ledger without its marked lines`, () => {
    let marked = 0;
    let kept = 0;
    for (let seed = 1; seed <= RANDOM; seed++) {
      const world = randomWorld(seed, { mark: true });
      const bare = withoutTheMarked(world);
      marked += world.tenants.reduce(
        (n, t) => n + scanDifferences(t).length,
        0
      );
      for (const term of world.months) {
        const got = withoutNew(
          shareOutcomes(ledgerInput(world, term, world.currentTerm))
        );
        const want = MAIN.shareOutcomes(
          ledgerInput(bare, term, world.currentTerm)
        );
        if (JSON.stringify(got) !== JSON.stringify(want)) {
          throw new Error(
            `seed ${seed} term ${term}: ${JSON.stringify(got)} ≠ ${JSON.stringify(want)}`
          );
        }
        // the page's billing entries of the month itself (the rows moved in are R-B's)
        const args = (w) => ({
          ...ledgerInput(w, term, world.currentTerm),
          units: buildingOf(w).units,
          rows: pageRows(w, term),
          rowOfItsMonth: () => undefined
        });
        const own = (rows) =>
          rows
            .filter((r) => !r.forTerm)
            .map((r) => ({
              ...r,
              ...(r.billing ? { billing: withoutNew(r.billing) } : {})
            }));
        // L1B-WORDS (order 5): billing too when `followed`: a share whose every entry is billed
        // at its row's figure has no `billing` on the main branch («as shown»); with difference
        // lines that followed it, it keeps its entries (and says where they went)
        const rawRows = placeTenantShares(args(world)).rows.filter(
          (r) => !r.forTerm
        );
        const mine = own(rawRows);
        const theirs = own(MAIN.placeTenantShares(args(bare)).rows);
        const shown = mine.map((r, i) => {
          const followedHere =
            r.billing &&
            !theirs[i]?.billing &&
            rawRows[i].billing.some((e) => Array.isArray(e.followed));
          if (!followedHere) return r;
          for (const e of r.billing) {
            if (
              e.status !== 'billed' ||
              Math.abs((e.billedAmount ?? 0) - (Number(r.amount) || 0)) >= 0.005
            ) {
              throw new Error(
                `seed ${seed} term ${term}: kept a billing not as shown`
              );
            }
          }
          kept++;
          const { billing: _b, ...rest } = r;
          return rest;
        });
        if (JSON.stringify(shown) !== JSON.stringify(theirs)) {
          throw new Error(`seed ${seed} term ${term}: billing differs`);
        }
      }
    }
    expect(marked).toBeGreaterThan(RANDOM);
    // (the generator does reach shares whose difference lines net to their figure)
    expect(kept).toBeGreaterThan(0);
  }, 180000);
});
