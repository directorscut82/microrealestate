/* eslint-env node, jest */
/**
 * An owner's name is corrected (the ΑΦΜ stays): nobody's figure moves.
 *
 * A payment on an owner-ledger row carries `ownerKey`, the key its payer had the day it was
 * recorded: `n:<name>|<ΑΦΜ>`. When the NAME is corrected later the tag equals no current key, and
 * the readers (`_aggregateOwners`, `buildOwnerStatement`, `committedSlicesForTxn`) lose the
 * attribution: the row's cash is divided among the apartment's owners by share.
 *
 * (a) THE INVARIANT — for thousands of seeded random worlds (fixtures/ownerRandomWorld.js), the
 *     NAME of one owner who has an ΑΦΜ is corrected, in every entry of every unit or in one
 *     apartment only, and every figure of every reader is the same, person by person (matched
 *     by ΑΦΜ), to the cent, with no tolerance.
 * (b) MUST-HOLD 2 — where no tag resolves (every tag is a current key, or nobody's), every
 *     answer is IDENTICAL to the code on `nas` (fixtures/*.nas.ts, copies taken with git show).
 *
 * A failing assertion prints the seed: `makeWorld(seed, { family })` rebuilds the world.
 */
import { isDeepStrictEqual } from 'node:util';
import { OwnerStatement } from '@microrealestate/common';
import * as OwnerManager from '../managers/ownermanager.ts';
import * as NasManager from './fixtures/ownermanager.nas.ts';
import * as NasStatement from './fixtures/ownerstatement.nas.ts';
import {
  TERMS,
  SHAPES,
  FLAVORS,
  countResolvableTags,
  deepCopy,
  firstDiff,
  keyOf,
  makeOccupied,
  makeRng,
  makeWorld,
  renameCandidates,
  renamePerson,
  renamedNameOf
} from './fixtures/ownerRandomWorld.js';
import { duplicateApartments, onFallbackPath, rowsWithout } from './fixtures/ownerRowsHarness.js';
import { walkAside } from './fixtures/ownerWalkModel.js';

const say = (line) => process.stdout.write(`[ownerPaymentsFollowTheName] ${line}\n`);
const round = (n) => Math.round((Number(n) || 0) * 100) / 100;
const SLOW = 240000;
// OWNER_WORLDS_SCALE=0.2 runs a fifth of the worlds (a quick look); the committed run is 1
const SCALE = Number(process.env.OWNER_WORLDS_SCALE) || 1;
const N = (n) => Math.max(20, Math.round(n * SCALE));
const AT_LEAST = (n) => Math.floor(N(n) * 0.97);
const TXNS = ['T1', 'T2', 'T3', 'T4', 'TX'];
const isLoipoi = (k) => String(k).startsWith('loipoi:');

// ── the two sets of readers ────────────────────────────────────────────────────────────────
const CURRENT = {
  aggregate: (...args) => OwnerManager._aggregateOwners(...args),
  statement: (...args) => OwnerStatement.buildOwnerStatement(...args),
  committed: (...args) => OwnerManager.committedSlicesForTxn(...args)
};
const NAS = {
  aggregate: (...args) => NasManager._aggregateOwners(...args),
  statement: (...args) => NasStatement.buildOwnerStatement(...args),
  committed: (...args) => NasManager.committedSlicesForTxn(...args)
};

// ownerBarOfBuilding's summation, line for line (managers/ownermanager.ts, after the aggregate)
function barOf(impl, building, occupiedKeys, year, upToTerm) {
  const owners = impl.aggregate([building], occupiedKeys, undefined, undefined, upToTerm);
  let owed = 0;
  let paid = 0;
  for (const agg of owners.values()) {
    owed = round(owed + agg.totalOutstanding);
    for (const c of agg.charges) {
      if (c.term > upToTerm || Math.floor(c.term / 1000000) !== year) continue;
      paid = round(paid + c.paidAmount);
    }
  }
  return { owed, paid };
}

// the parameters a world is read with: a function of its seed, so the seed rebuilds the case
function caseContext(world) {
  const R = makeRng(world.seed ^ 0x5bd1e995);
  return {
    occ: R.chance(0.6) ? new Set() : makeOccupied(world, R),
    year: R.chance(0.3) ? R.pick([2025, 2026]) : undefined,
    upToTerm: R.chance(0.5) ? R.pick(TERMS) : undefined,
    barYear: R.pick([2025, 2026]),
    barTerm: R.pick(TERMS),
    term: R.pick(TERMS),
    more: R
  };
}

// One state of a world, read through the CURRENT code, each answer once (the readers are slow).
function readerOf(buildings, ctx) {
  const memo = new Map();
  const once = (k, f) => {
    if (!memo.has(k)) memo.set(k, f());
    return memo.get(k);
  };
  return {
    agg: () => once('agg', () => CURRENT.aggregate(buildings, ctx.occ, ctx.year, undefined, ctx.upToTerm)),
    stmt: (key, terms = []) => once(`s|${key}|${terms}`, () => CURRENT.statement(buildings, key, terms, ctx.occ)),
    bar: (i) => once(`b${i}`, () => barOf(CURRENT, buildings[i], ctx.occ, ctx.barYear, ctx.barTerm)),
    committed: (t, k) => once(`c|${t}|${k}`, () => CURRENT.committed(buildings, t, k))
  };
}

// ── comparison of what a person was shown: names and keys are not figures ───────────────────
const stripSlice = ({ ownerKey: _key, name: _name, ...rest }) => rest;
const normCharge = (c) => {
  const { coOwnerNames: _names, coOwners, ...rest } = c;
  return coOwners ? { ...rest, coOwners: coOwners.map(stripSlice) } : rest;
};
const figOfAgg = (a) => ({
  totals: [a.totalAmount, a.totalPaid, a.totalOutstanding],
  taxId: a.taxId,
  memberId: a.memberId,
  percentage: a.percentage,
  unitCount: a.unitCount,
  buildingIds: [...a.buildingIds].sort(),
  charges: a.charges.map(normCharge)
});
const normStatement = (s) => ({
  hasOwner: !!s.owner,
  taxId: s.owner ? s.owner.taxId : null,
  charges: s.charges.map(normCharge),
  totals: s.totals
});
const matchIdOf = (agg) => {
  const tax = String(agg.taxId || '').trim();
  return tax ? `tax:${tax}` : `key:${agg.ownerKey}`;
};
const byMatchId = (aggMap) => {
  const out = new Map();
  for (const agg of aggMap.values()) {
    const id = matchIdOf(agg);
    if (!out.has(id)) out.set(id, []);
    out.get(id).push(agg);
  }
  return out;
};
// the lines of a person as a multiset: his lines of two keys have no common order
const canonical = (lines) =>
  lines
    .map((c) => [JSON.stringify(c), c])
    .sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))
    .map((x) => x[1]);
const sumLines = (lines) => {
  const t = { amount: 0, paid: 0, outstanding: 0 };
  for (const c of lines) {
    t.amount = round(t.amount + c.amount);
    t.paid = round(t.paid + c.paidAmount);
    t.outstanding = round(t.outstanding + c.outstanding);
  }
  return t;
};
const keyedOwnersUnits = (world) =>
  new Set(
    world.buildings.flatMap((b) =>
      b.units.filter((u) => u.owners.some((e) => keyOf(e))).map((u) => String(u.propertyId))
    )
  );
// the buildings whose bar is read: those where the person owns a unit, and one more
function barsToRead(world, chosen, R) {
  const mine = [];
  world.buildings.forEach((b, i) => {
    if (b.units.some((u) => chosen.units.includes(String(u.propertyId)))) mine.push(i);
  });
  const others = world.buildings.map((_, i) => i).filter((i) => !mine.includes(i));
  if (others.length) mine.push(R.pick(others));
  return mine;
}

// The statements are the slow reader: they are read for every owner of the list that has a unit
// in a building of the corrected person (a correction cannot reach a row of another building:
// the list, which is compared for everybody, would show it), and for one owner elsewhere.
function statementKeys(world, chosen, bAgg, R) {
  const mineIds = new Set(
    world.buildings.filter((b) => b.units.some((u) => chosen.units.includes(String(u.propertyId)))).map((b) => b._id)
  );
  const near = [];
  const far = [];
  for (const [k, a] of bAgg) ([...a.buildingIds].some((id) => mineIds.has(id)) ? near : far).push(k);
  return far.length ? [...near, R.pick(far)] : near;
}

// ── (a) one world: correct a name, compare every reader ──────────────────────────────────────
function compareEverywhere(before, after, ctx, rename, chosen, world, note) {
  const oldKey = chosen.keys[0];
  const mapKey = (k) => (chosen.keys.includes(k) ? rename.newKey : k);
  const bAgg = before.agg();
  const aAgg = after.agg();
  const bIds = byMatchId(bAgg);
  const aIds = byMatchId(aAgg);
  if (!isDeepStrictEqual([...bIds.keys()], [...aIds.keys()])) {
    note('aggregate', `the list holds other persons: ${bIds.size} vs ${aIds.size}`);
  } else {
    for (const [id, [b1]] of bIds) {
      const fb = figOfAgg(b1);
      const fa = figOfAgg(aIds.get(id)[0]);
      if (!isDeepStrictEqual(fb, fa)) {
        note('aggregate', `${b1.ownerKey} ${firstDiff(fb, fa)}`);
        break;
      }
    }
  }
  // every person's statement, the ΛΟΙΠΟΙ ones included
  for (const k of statementKeys(world, chosen, bAgg, ctx.more)) {
    const sb = normStatement(before.stmt(k));
    const sa = normStatement(after.stmt(mapKey(k)));
    if (!isDeepStrictEqual(sb, sa)) {
      note('statement', `${k} ${firstDiff(sb, sa)}`);
      break;
    }
  }
  {
    const sb = normStatement(before.stmt(oldKey, [ctx.term]));
    const sa = normStatement(after.stmt(rename.newKey, [ctx.term]));
    if (!isDeepStrictEqual(sb, sa)) note('statement', `${oldKey} for the term ${ctx.term} ${firstDiff(sb, sa)}`);
  }
  for (const i of barsToRead(world, chosen, ctx.more)) {
    const xb = before.bar(i);
    const xa = after.bar(i);
    if (!isDeepStrictEqual(xb, xa)) {
      note('bar', `building ${i}: owed ${xb.owed} paid ${xb.paid} vs owed ${xa.owed} paid ${xa.paid}`);
      break;
    }
  }
  outer: for (const k of bAgg.keys()) {
    if (isLoipoi(k)) continue;
    for (const t of TXNS) {
      const cb = before.committed(t, k);
      const ca = after.committed(t, mapKey(k));
      if (!isDeepStrictEqual(cb, ca)) {
        note('committed', `${t} for ${k}: total ${cb.total} vs ${ca.total}`);
        break outer;
      }
      // the key he had still recognises what it recognised: the stored tags equal it
      const co = after.committed(t, k);
      if (!isDeepStrictEqual(cb, co)) {
        note('committed', `${t} under the key ${k} he had: total ${cb.total} vs ${co.total}`);
        break outer;
      }
    }
  }
}

function compareOnlyUnit(before, after, ctx, rename, chosen, world, note) {
  // A row of an apartment with owners is read from that apartment's owners alone. The others
  // (building-wide rows, a unit without owners) are read from the building's owners, and when one
  // person becomes two keys of one building the building has one owner more: no tag matter.
  const scoped = keyedOwnersUnits(world);
  const mine = (c) => c.propertyId && scoped.has(String(c.propertyId));
  const bAgg = before.agg();
  const aAgg = after.agg();
  const bIds = byMatchId(bAgg);
  const aIds = byMatchId(aAgg);
  if (!isDeepStrictEqual([...bIds.keys()].sort(), [...aIds.keys()].sort())) {
    note('aggregate', 'the list holds other persons');
    return;
  }
  const linesOf = (aggs) => canonical(aggs.flatMap((a) => a.charges.filter(mine).map(normCharge)));
  for (const [id, bs] of bIds) {
    const lb = linesOf(bs);
    const la = linesOf(aIds.get(id));
    if (!isDeepStrictEqual(lb, la)) {
      note('aggregate', `${bs[0].ownerKey} (${id}), rows of apartments: ${firstDiff(lb, la)}`);
      break;
    }
    const sb = sumLines(lb);
    const sa = sumLines(la);
    if (!isDeepStrictEqual(sb, sa)) {
      note('aggregate', `${bs[0].ownerKey} (${id}), Σ of rows of apartments: ${firstDiff(sb, sa)}`);
      break;
    }
  }
  const stLines = (reader, aggs) =>
    canonical(aggs.flatMap((a) => reader.stmt(a.ownerKey).charges.filter(mine).map(normCharge)));
  const readKeys = new Set(statementKeys(world, chosen, bAgg, ctx.more));
  for (const [id, bs] of bIds) {
    if (isLoipoi(bs[0].ownerKey) || !bs.some((a) => readKeys.has(a.ownerKey))) continue;
    const lb = stLines(before, bs);
    const la = stLines(after, aIds.get(id));
    if (!isDeepStrictEqual(lb, la)) {
      note('statement', `${bs[0].ownerKey} (${id}), rows of apartments: ${firstDiff(lb, la)}`);
      break;
    }
  }
  // The key he had recognises every slice recorded under it, as before (the stored tags equal it); the
  // key he has now recognises those of the apartments where it replaced the old one, no more.
  const oldKey = chosen.keys[0];
  for (const t of TXNS) {
    const cb = before.committed(t, oldKey);
    const co = after.committed(t, oldKey);
    if (!isDeepStrictEqual(cb, co)) {
      note('committed', `${t}: under the old key total ${cb.total} vs ${co.total}`);
      break;
    }
    if (rename.newKey === oldKey) continue;
    const cn = after.committed(t, rename.newKey);
    const strays = [...cn.byCharge].filter(([id, amt]) => cb.byCharge.get(id) !== amt);
    if (strays.length) {
      note('committed', `${t}: under the new key ${strays.length} charge(s) the old key did not hold`);
      break;
    }
  }
}

// One world, both ways of correcting a name. Returns { everywhere, onlyUnit }: null (nobody to
// rename) or { hadTagged, diffs, person, taxId }.
function renameWorld(seed, control, untag) {
  const world = makeWorld(seed, { family: 'free' });
  if (untag) {
    for (const b of world.buildings) {
      for (const r of b.ownerMonthlyExpenses) {
        for (const p of r.payments) {
          delete p.ownerKey;
          delete p.txnId;
        }
      }
    }
  }
  const ctx = caseContext(world);
  const before = readerOf(world.buildings, ctx);
  const out = {};
  for (const mode of ['everywhere', 'onlyUnit']) {
    const R = makeRng(seed ^ (mode === 'everywhere' ? 0x27d4eb2f : 0x165667b1));
    let cands = renameCandidates(world);
    if (mode === 'onlyUnit') cands = cands.filter((c) => c.units.length >= 2);
    // the second way costs as much as the first: it runs on every third world
    if (mode === 'onlyUnit' && seed % 3) cands = [];
    if (!cands.length) {
      out[mode] = null;
      continue;
    }
    const tagged = cands.filter((c) => c.tagged > 0);
    const chosen = tagged.length && R.chance(0.85) ? R.pick(tagged) : R.pick(cands);
    const after = deepCopy(world);
    const taxId = String(chosen.person.taxId).trim();
    // the control "corrects" the name to itself, or to another spelling with the same key
    const newName = control
      ? R.chance(0.5)
        ? chosen.person.name
        : ` ${chosen.person.name.toLowerCase()} `
      : renamedNameOf(chosen.person);
    const rename = renamePerson(
      after,
      taxId,
      newName,
      mode === 'everywhere' ? { everywhere: true } : { onlyUnit: R.pick(chosen.units) }
    );
    const afterReader = readerOf(after.buildings, ctx);
    const diffs = [];
    const note = (reader, text) => diffs.push({ reader, text });
    if (mode === 'everywhere') compareEverywhere(before, afterReader, ctx, rename, chosen, world, note);
    else compareOnlyUnit(before, afterReader, ctx, rename, chosen, world, note);
    out[mode] = { hadTagged: chosen.tagged > 0, diffs, person: chosen.person.name.trim(), taxId };
  }
  return out;
}

function runRenames({ baseSeed, wanted, control = false, untag = false }) {
  const T = {};
  for (const mode of ['everywhere', 'onlyUnit']) {
    T[mode] = { evaluated: 0, hadTagged: 0, red: 0, byReader: {}, failures: [] };
  }
  const started = Date.now();
  for (let i = 0; T.everywhere.evaluated < wanted && i < wanted * 2; i++) {
    const seed = baseSeed * 1000003 + i;
    const res = renameWorld(seed, control, untag);
    for (const mode of ['everywhere', 'onlyUnit']) {
      const r = res[mode];
      if (!r) continue;
      const t = T[mode];
      t.evaluated++;
      if (r.hadTagged) t.hadTagged++;
      if (r.diffs.length) {
        t.red++;
        for (const d of r.diffs) t.byReader[d.reader] = (t.byReader[d.reader] || 0) + 1;
        if (t.failures.length < 6) {
          t.failures.push(
            `seed=${seed} (${mode}${control ? ', control' : ''}${untag ? ', untagged' : ''}) ${r.person}/${r.taxId}: [${r.diffs[0].reader}] ${r.diffs[0].text}`
          );
        }
      }
    }
  }
  T.seconds = (Date.now() - started) / 1000;
  return T;
}

describe("correcting only the NAME of an owner who has an ΑΦΜ changes nobody's figures", () => {
  // OV2: an owner's extra pays his older unpaid lines of the building. Where it meets one (or one
  // synthetic id sits in two buildings), his outstanding / paid / owed totals are checked against the
  // walk model and left out of the comparison (fixtures/ownerWalkModel.js). An owner whose name is
  // corrected in ONE apartment only is two keys: his extra no longer reaches the other one's lines.
  const ORIGINAL_CURRENT = { ...CURRENT };
  const aside = walkAside(ORIGINAL_CURRENT);
  beforeAll(() => {
    CURRENT.aggregate = aside.aggregate;
    CURRENT.statement = aside.statement;
  });
  afterAll(() => {
    Object.assign(CURRENT, ORIGINAL_CURRENT);
    say(`OV2 walk left aside (rename): ${JSON.stringify(aside.stats)}`);
  });
  const TOTAL = {
    everywhere: { n: 0, tagged: 0, red: 0, byReader: {} },
    onlyUnit: { n: 0, tagged: 0, red: 0, byReader: {} }
  };

  for (const baseSeed of [11, 12, 13, 14]) {
    it(`a correction in every entry, and in one apartment only (seed block ${baseSeed}, ${N(750)} worlds)`, () => {
      const T = runRenames({ baseSeed, wanted: N(750) });
      const failures = [];
      for (const mode of ['everywhere', 'onlyUnit']) {
        const t = T[mode];
        TOTAL[mode].n += t.evaluated;
        TOTAL[mode].tagged += t.hadTagged;
        TOTAL[mode].red += t.red;
        for (const [k, v] of Object.entries(t.byReader)) {
          TOTAL[mode].byReader[k] = (TOTAL[mode].byReader[k] || 0) + v;
        }
        say(
          `${mode} block ${baseSeed}: ${t.evaluated} worlds, the renamed owner had tagged payments in ${t.hadTagged}, figures moved in ${t.red} ${JSON.stringify(t.byReader)} (${T.seconds.toFixed(1)} s for both)`
        );
        expect(t.evaluated).toBeGreaterThanOrEqual(mode === 'everywhere' ? N(750) : AT_LEAST(200));
        expect(t.hadTagged / t.evaluated).toBeGreaterThanOrEqual(0.3);
        failures.push(...t.failures);
      }
      expect(failures).toEqual([]);
    }, SLOW);
  }

  it('harness control: a "correction" to the same name, or to another spelling of it, changes nothing', () => {
    const T = runRenames({ baseSeed: 31, wanted: N(120), control: true });
    for (const mode of ['everywhere', 'onlyUnit']) {
      say(`control ${mode}: ${T[mode].evaluated} worlds, ${T[mode].red} differ (${T.seconds.toFixed(1)} s for both)`);
      expect(T[mode].evaluated).toBeGreaterThanOrEqual(mode === 'everywhere' ? N(120) : 10);
      expect(T[mode].failures).toEqual([]);
    }
  }, SLOW);

  // With no tag on any payment a rename cannot reach a figure, in the code of today either: what
  // the invariant finds in the other runs is the tags, and only the tags.
  it('harness control: with no payment tagged, a real correction of a name changes nothing, even today', () => {
    const T = runRenames({ baseSeed: 32, wanted: N(120), untag: true });
    for (const mode of ['everywhere', 'onlyUnit']) {
      say(`untagged ${mode}: ${T[mode].evaluated} worlds, ${T[mode].red} differ (${T.seconds.toFixed(1)} s for both)`);
      expect(T[mode].evaluated).toBeGreaterThanOrEqual(mode === 'everywhere' ? N(120) : 10);
      expect(T[mode].failures).toEqual([]);
    }
  }, SLOW);

  afterAll(() => {
    for (const mode of ['everywhere', 'onlyUnit']) {
      const T = TOTAL[mode];
      if (!T.n) continue;
      say(
        `TOTAL ${mode}: ${T.n} worlds, the renamed owner had tagged payments in ${T.tagged} (${((100 * T.tagged) / T.n).toFixed(1)} %), figures moved in ${T.red} ${JSON.stringify(T.byReader)}`
      );
    }
  });
});

// ── (b) one world: the current readers against the copies of nas ──────────────────────────────
// OV1: the rows this order answers differently from nas are left out of the comparison, with the rest of
// their obligation, for BOTH readers: the rows of an apartment that names an owner twice (ONE line for him on
// the list since that order; nas has one per entry). `committed` reads the whole world. They are compared
// with the copy of d0edd109 (fixtures/*.rk.ts) by ownerNamedTwiceOnTheList.test.js.
function leftOut(world) {
  const twice = duplicateApartments(world.buildings);
  return rowsWithout(world.buildings, (_b, r) => twice.has(r.propertyId));
}
function nasCase(world, index, K) {
  const ctx = caseContext(world);
  const R = ctx.more;
  const B = world.buildings;
  const diffs = [];
  const note = (reader, text) => diffs.push({ reader, text });
  const sameMap = (m1, m2) => isDeepStrictEqual(m1, m2) && isDeepStrictEqual([...m1.keys()], [...m2.keys()]);
  // the list is asked all-time with no occupancy, or with occupiedKeys, a year and a month, in turn
  const [occ, year, upTo] = index % 2 ? [ctx.occ, ctx.year, ctx.upToTerm] : [new Set(), undefined, undefined];
  const mn = CURRENT.aggregate(K, occ, year, undefined, upTo);
  const first = NAS.aggregate(K, occ, year, undefined, upTo);
  // the reference copy is the code before order SHOW: it does not know these two fields of the aggregate
  const omitShow = (m) =>
    new Map(
      [...m].map(([k, a]) => {
        const rest = { ...a };
        delete rest.creditByBuilding;
        delete rest.owedByBuilding;
        return [k, rest];
      })
    );
  if (!sameMap(omitShow(mn), first)) note('aggregate', `year ${year} upTo ${upTo}: ${firstDiff(omitShow(mn), first)}`);
  const aggKeys = [...first.keys()];
  const tags = [
    ...new Set(B.flatMap((b) => b.ownerMonthlyExpenses.flatMap((r) => r.payments.map((p) => p.ownerKey).filter(Boolean))))
  ];
  // every owner of the list, the ΛΟΙΠΟΙ ones included, a building-wide ΛΟΙΠΟΙ key, and a stale tag
  const stmtKeys = [...new Set([...aggKeys, `loipoi:b:${B[0]._id}`, ...R.shuffle(tags).slice(0, 1)])];
  // the ways to ask, in turn: terms [] or one term, occupiedKeys omitted or given (and 'none')
  const ways = [
    (impl, k) => impl.statement(K, k, []),
    (impl, k) => impl.statement(K, k, [ctx.term], ctx.occ),
    (impl, k) => impl.statement(K, k, [ctx.term]),
    (impl, k) => impl.statement(K, k, [], ctx.occ),
    (impl, k) => impl.statement(K, k, [ctx.term], ctx.occ, 'none')
  ];
  for (let i = 0; i < stmtKeys.length; i++) {
    const way = (index + i) % ways.length;
    const k = stmtKeys[i];
    const sn = ways[way](CURRENT, k);
    const sr = ways[way](NAS, k);
    if (!isDeepStrictEqual(sn, sr)) {
      note('statement', `${k} (way ${way}): ${firstDiff(sn, sr)}`);
      break;
    }
  }
  {
    const i = R.int(0, B.length - 1);
    const xn = barOf(CURRENT, K[i], ctx.occ, ctx.barYear, ctx.barTerm);
    const xr = barOf(NAS, K[i], ctx.occ, ctx.barYear, ctx.barTerm);
    if (!isDeepStrictEqual(xn, xr)) note('bar', `building ${i}: ${firstDiff(xn, xr)}`);
  }
  committedLoop: for (const k of [...aggKeys.filter((x) => !isLoipoi(x)), ...tags.slice(0, 3)]) {
    for (const t of TXNS) {
      const cn = CURRENT.committed(B, t, k);
      const cr = NAS.committed(B, t, k);
      if (!isDeepStrictEqual(cn, cr)) {
        note('committed', `${t} for ${k}: ${firstDiff(cn, cr)}`);
        break committedLoop;
      }
    }
  }
  return diffs;
}

describe('where no tag resolves, every answer equals the code on nas', () => {
  // OV2: an owner's extra pays his older unpaid lines of the building. Where it meets one (or one
  // synthetic id sits in two buildings), his outstanding / paid / owed totals are checked against the
  // walk model and left out of the comparison (fixtures/ownerWalkModel.js). An owner whose name is
  // corrected in ONE apartment only is two keys: his extra no longer reaches the other one's lines.
  const ORIGINAL_CURRENT = { ...CURRENT };
  const aside = walkAside(ORIGINAL_CURRENT);
  beforeAll(() => {
    CURRENT.aggregate = aside.aggregate;
    CURRENT.statement = aside.statement;
  });
  afterAll(() => {
    Object.assign(CURRENT, ORIGINAL_CURRENT);
    say(`OV2 walk left aside (no tag resolves): ${JSON.stringify(aside.stats)}`);
  });
  const FAMILIES = ['F1', 'F2', 'F3', 'F4'];
  const PER_FAMILY = N(750);
  const stats = { worlds: 0, rows: 0, payments: 0, tagged: 0, shapes: {}, flavors: {}, mutations: {} };

  for (const family of FAMILIES) {
    it(`${family}: ${PER_FAMILY} worlds`, () => {
      const failures = [];
      let differing = 0;
      let resolvable = 0;
      const left = { lostRows: 0, removed: 0, compared: 0, fallbackKept: 0 };
      const byReader = {};
      const started = Date.now();
      for (let i = 0; i < PER_FAMILY; i++) {
        const seed = (FAMILIES.indexOf(family) + 41) * 1000003 + i;
        const world = makeWorld(seed, { family });
        resolvable += countResolvableTags(world);
        stats.worlds++;
        stats.rows += world.meta.rows;
        for (const b of world.buildings) {
          for (const r of b.ownerMonthlyExpenses) {
            for (const p of r.payments) {
              stats.payments++;
              if (p.ownerKey) stats.tagged++;
            }
          }
        }
        for (const [k, v] of Object.entries(world.meta.shapes)) stats.shapes[k] = (stats.shapes[k] || 0) + v;
        for (const [k, v] of Object.entries(world.meta.flavors)) stats.flavors[k] = (stats.flavors[k] || 0) + v;
        for (const m of world.meta.mutations) stats.mutations[m] = (stats.mutations[m] || 0) + 1;
        const out = leftOut(world);
        if (out.removed) left.lostRows++;
        left.removed += out.removed;
        if (out.buildings.some((b) => b.ownerMonthlyExpenses.length)) left.compared++;
        for (const b of out.buildings) for (const r of b.ownerMonthlyExpenses) if (onFallbackPath(b, r)) left.fallbackKept++;
        const diffs = nasCase(world, i, out.buildings);
        if (diffs.length) {
          differing++;
          for (const d of diffs) byReader[d.reader] = (byReader[d.reader] || 0) + 1;
          if (failures.length < 6) {
            failures.push(`seed=${seed} family=${family}: [${diffs[0].reader}] ${diffs[0].text}`);
          }
        }
      }
      say(
        `${family}: ${PER_FAMILY} worlds in ${((Date.now() - started) / 1000).toFixed(1)} s, ${differing} differ from nas ${JSON.stringify(byReader)}; left out: worlds that lost rows ${left.lostRows}, rows removed ${left.removed}, worlds compared with a row left ${left.compared}, kept cash-bearing fallback rows ${left.fallbackKept}`
      );
      expect(resolvable).toBe(0); // the harness: this family holds no tag the fix could resolve
      expect(failures).toEqual([]);
      // OV1: the rows left out are visible and cannot quietly grow; «no tag resolves» is still exercised
      expect(left.lostRows).toBeGreaterThan(0);
      expect(left.removed).toBeGreaterThan(0);
      expect(left.compared).toBeGreaterThanOrEqual(0.6 * PER_FAMILY);
      expect(left.fallbackKept).toBeGreaterThan(0);
    }, SLOW);
  }

  it('harness: every shape of apartment, every kind of payment and every mutation was exercised', () => {
    say(`(b) coverage: ${stats.worlds} worlds, ${stats.rows} rows, ${stats.payments} payments (${stats.tagged} tagged)`);
    say(`shapes ${JSON.stringify(stats.shapes)}`);
    say(`flavors ${JSON.stringify(stats.flavors)}`);
    say(`mutations ${JSON.stringify(stats.mutations)}`);
    expect(stats.worlds).toBe(FAMILIES.length * PER_FAMILY);
    expect(stats.worlds).toBeGreaterThanOrEqual(N(3000));
    for (const s of SHAPES) expect(stats.shapes[s] || 0).toBeGreaterThan(0);
    for (const f of FLAVORS.filter((x) => x !== 'departed')) expect(stats.flavors[f] || 0).toBeGreaterThan(0);
    for (const m of ['changeTax', 'replacePayer', 'removePayer', 'renameNoTax', 'changeMember', 'ghostTags', 'ambiguous']) {
      expect(stats.mutations[m] || 0).toBeGreaterThan(0);
    }
    expect(stats.tagged / stats.payments).toBeGreaterThan(0.4);
  });
});
