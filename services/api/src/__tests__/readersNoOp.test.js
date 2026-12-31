/* eslint-env node, jest */
/**
 * L1B-READERS (order 4a) — NOTHING CHANGES FOR A LEDGER WITHOUT A LINE CARRYING THE MARK, which
 * only the engine (order 6, 1_base.ts `_carriedInto`) writes.
 *
 * The readers act on one mark, `followsShare: true` on a building line of a rent (carriedshares.ts
 * isDifferenceLine), and on nothing else. So:
 *   1. one source of the app writes the mark, once: the engine (a line of code that sets
 *      `followsShare`);
 *   2. the engine's functions are untouched: `coverRows` and `liveShareOutcomes` are, word for
 *      word, the main branch's (the frozen 22bbba21 copies in fixtures/: its logic under a
 *      provenance header, import paths adjusted);
 *   3. for 20.000 random ledgers holding everything BUT the mark — lines below 0, lines of one
 *      key on several rents, lines for an earlier month of any sign, priced from a row or not,
 *      two rows of one key, rents in any order, two rents of one term, text and garbage
 *      amounts, a unit id holding «|» — every answer of the changed readers is the main
 *      branch's, byte for byte, and no new field appears.
 * References: the source tree, the frozen copies, and (the take-back) the main branch's
 * rentLinesHolding written out in fixtures/readersLedgers.js. Synthetic data only.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { coverRows } from '../businesslogic/carriedshares.js';
import {
  liveShareOutcomes,
  placeTenantShares,
  shareOutcomes,
  sharesMovedInto
} from '../managers/chargecarry.js';
import { rentLinesHeldOf } from '../managers/billmanager.js';
import * as MAIN from './fixtures/chargecarry.22bbba21.js';
import * as MAIN_CS from './fixtures/carriedshares.22bbba21.js';
import {
  buildingOf,
  closedBefore,
  isUnmarked,
  ledgerInput,
  mainHeld,
  pageRows,
  randomWorld,
  withoutLeaseEnded
} from './fixtures/readersLedgers.js';
import { followedOf } from '../businesslogic/carriedshares.js';

const RANDOM = 20000;
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../../..');

describe('the mark: only the engine writes it', () => {
  it('one source of the app sets `followsShare`, once: the engine (1_base.ts `_carriedInto`, L1B order 6), comments aside', () => {
    const roots = ['services', 'webapps', 'types/src'].map((r) =>
      path.join(REPO, r)
    );
    const writers = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (
          [
            'node_modules',
            'dist',
            '.next',
            '__tests__',
            '__mocks__',
            'locales'
          ].includes(e.name)
        )
          continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(ts|tsx|js|jsx|mjs|cjs|ejs)$/.test(e.name)) {
          const code = fs
            .readFileSync(p, 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/(^|[^:'"])\/\/.*$/gm, '$1');
          // an object key `followsShare:` (not the type's `followsShare?:`), an assignment, a $set path
          const found = code.match(
            /\bfollowsShare\s*:|\.followsShare\s*=[^=]|['"`][\w.$[\]]*\.?followsShare['"`]\s*:/gm
          );
          if (found) writers.push(`${path.relative(REPO, p)} ×${found.length}`);
        }
      }
    };
    roots.forEach(walk);
    expect(writers).toEqual([
      'services/api/src/businesslogic/tasks/1_base.ts ×1'
    ]);
  });
});

describe('the engine’s functions are the main branch’s, word for word', () => {
  const sourceOf = (file, name) => {
    const text = fs.readFileSync(file, 'utf8');
    const at = text.indexOf(`export function ${name}`);
    expect(at).toBeGreaterThan(-1);
    return text.slice(at, text.indexOf('\n}\n', at) + 2);
  };
  it('coverRows', () => {
    expect(
      sourceOf(
        path.join(HERE, '../businesslogic/carriedshares.ts'),
        'coverRows'
      )
    ).toBe(
      sourceOf(
        path.join(HERE, 'fixtures/carriedshares.22bbba21.ts'),
        'coverRows'
      )
    );
  });
  it('liveShareOutcomes', () => {
    expect(
      sourceOf(
        path.join(HERE, '../managers/chargecarry.ts'),
        'liveShareOutcomes'
      )
    ).toBe(
      sourceOf(
        path.join(HERE, 'fixtures/chargecarry.22bbba21.ts'),
        'liveShareOutcomes'
      )
    );
  });
});

describe('a ledger holding everything but the mark: byte for byte the main branch', () => {
  it(`${RANDOM} ledgers: shareOutcomes, placeTenantShares, sharesMovedInto, liveShareOutcomes, the take-back, coverRows`, () => {
    let shapes = { negative: 0, later: 0, twoOfATerm: 0, text: 0 };
    for (let seed = 1; seed <= RANDOM; seed++) {
      const world = randomWorld(seed);
      expect(isUnmarked(world)).toBe(true);
      const same = (a, b, what, term) => {
        // L1B-ENDED (order 6c) answers one more thing on a line priced from a row (`fromRow`),
        // not a difference line: the lease has ended and no open rent follows a changed figure
        // (`followedNowhere`). Left out here, checked against its own scan in
        // leaseEndedSaysSo.test.js; every other byte stays the main branch's.
        const x = JSON.stringify(a, (k, v) =>
          k === 'followedNowhere' ? undefined : v
        );
        if (x !== JSON.stringify(b))
          throw new Error(`seed ${seed} term ${term}: ${what}`);
        // the take-back's entries have always had `held`: only `followed` is new there
        if (
          (what === 'the take-back' ? /"followed"/ : /"held"|"followed"/).test(
            x
          )
        )
          throw new Error(`seed ${seed} term ${term}: ${what} has a new field`);
      };
      const units = world.units.map((u) => u.propertyId);
      for (const t of world.tenants) {
        const terms = t.rents.map((r) => r.term);
        if (new Set(terms).size < terms.length) shapes.twoOfATerm++;
        for (const r of t.rents)
          for (const l of r.buildingCharges) {
            if (!l) continue;
            if (Number(l.amount) < 0) shapes.negative++;
            if (Number.isInteger(l.forTerm)) shapes.later++;
            if (typeof l.amount === 'string') shapes.text++;
          }
        // the readers' own walk of the ledger: nothing is a difference line
        expect(followedOf(t.rents).followed.size).toBe(0);
      }
      for (const term of world.months) {
        const input = ledgerInput(world, term, world.currentTerm);
        same(
          shareOutcomes(input),
          MAIN.shareOutcomes(input),
          'shareOutcomes',
          term
        );
        const rows = pageRows(world, term);
        same(
          [...liveShareOutcomes({ ...input, rows }).values()],
          [...MAIN.liveShareOutcomes({ ...input, rows }).values()],
          'liveShareOutcomes',
          term
        );
        same(
          sharesMovedInto({ term, propertyIds: units, tenants: world.tenants }),
          MAIN.sharesMovedInto({
            term,
            propertyIds: units,
            tenants: world.tenants
          }),
          'sharesMovedInto',
          term
        );
        const args = {
          ...input,
          units: buildingOf(world).units,
          rows,
          rowOfItsMonth: () => undefined
        };
        same(
          withoutLeaseEnded(placeTenantShares(args)),
          MAIN.placeTenantShares(args),
          'placeTenantShares',
          term
        );
        const isClosed = closedBefore(world.currentTerm);
        for (const e of world.expenses)
          same(
            rentLinesHeldOf(
              world.tenants,
              new Set(units),
              e._id,
              term,
              isClosed
            ),
            mainHeld(world.tenants, new Set(units), e._id, term, isClosed),
            'the take-back',
            term
          );
      }
      // coverRows on each tenant's lines and the rows of its units, as readLedgers asks it
      for (const t of world.tenants) {
        const rowsOf = world.units.flatMap((u) =>
          u.rows.map((r, i) => ({
            propertyId: u.propertyId,
            expenseId: r.expenseId,
            month: r.term,
            marked: true,
            description: r.description,
            buildingName: 'ΔΟΚΙΜΗ ΟΔΟΣ ΑΛΦΑ 1',
            created: `${u.propertyId}-${String(i).padStart(3, '0')}`,
            amount: r.amount
          }))
        );
        const held = MAIN_CS.heldLinesOf(t.rents);
        const live = new Set(world.expenses.map((e) => e._id));
        const answer = (out) => ({
          covered: [...out.covered.entries()].map(([r, l]) => [
            r.created,
            held.indexOf(l)
          ]),
          unsure: [...out.unsure].map((r) => r.created)
        });
        same(
          answer(coverRows(rowsOf, held, live)),
          answer(MAIN_CS.coverRows(rowsOf, held, live)),
          'coverRows',
          0
        );
      }
    }
    // the generator did hold the shapes it says it holds
    expect(Object.values(shapes).every((n) => n > 100)).toBe(true);
  }, 240000);
});
