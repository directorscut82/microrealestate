/* eslint-env node */
/**
 * OV2's walk, worked out here on its own, for the tests that compare the code with the code before it
 * (fixtures/ownermanager.ov1.ts, ownerstatement.ov1.ts): it reads only those frozen readers' lines
 * and their step 1 (the a0ed7363 netOwnerChargeOutstanding), never the code under test.
 *
 * For one owner's lines, building by building: step 1, then month by month up to U, oldest first,
 * what a month's lines hold above their worth after step 1 pays his unpaid lines of that building of
 * that month or an earlier one, oldest month first, then in the order given; what is left is carried
 * to the building's later months, up to U (never to another building; the lines are one owner's).
 * Lines after U neither give nor receive; a line of a month ≤ U never keeps a remainder below 0
 * (what step 1 left below 0 is what it holds above its worth). What is left at U is the building's
 * leftover.
 */
import { expect } from '@jest/globals';
import * as FrozenManager from './ownermanager.ov1.ts';
import * as FrozenStatement from './ownerstatement.ov1.ts';
import { orgTerm } from '../../utils/orgclock.ts';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function walk(lines, U) {
  const out = new Array(lines.length).fill(0);
  let met = false;
  const leftover = new Map();
  const byBuilding = new Map();
  lines.forEach((c, i) => {
    const b = c.buildingId == null ? '' : String(c.buildingId);
    if (!byBuilding.has(b)) byBuilding.set(b, []);
    byBuilding.get(b).push(i);
  });
  const termOf = (i) => Number(lines[i].term);
  for (const [building, idxs] of byBuilding) {
    const netted = FrozenStatement.netOwnerChargeOutstanding(idxs.map((i) => lines[i]));
    idxs.forEach((i, j) => (out[i] = netted.get(j) ?? 0));
    const months = [...new Set(idxs.map(termOf).filter((t) => t <= U))].sort((x, y) => x - y);
    let extra = 0;
    for (const m of months) {
      // a remainder below 0 that step 1 left on a line of the month is what it holds above its worth
      for (const i of idxs) {
        if (termOf(i) === m && out[i] < 0) {
          out[i] = 0;
          met = true;
        }
      }
      extra = idxs
        .filter((i) => termOf(i) === m)
        .reduce(
          (s, i) => r2(s + out[i] - r2((Number(lines[i].amount) || 0) - (Number(lines[i].paidAmount) || 0))),
          extra
        );
      const older = idxs.filter((i) => termOf(i) <= m).sort((x, y) => termOf(x) - termOf(y) || x - y);
      for (const i of older) {
        if (extra <= 0.005) break;
        if (out[i] <= 0.005) continue;
        const give = Math.min(out[i], extra);
        out[i] = r2(out[i] - give);
        extra = r2(extra - give);
        met = true;
      }
    }
    leftover.set(building, extra);
  }
  return { remainders: out, met, leftover };
}

/** What is still unpaid of each line, walked up to U (array aligned with `lines`). */
export const walkModel = (lines, U) => walk(lines, U).remainders;

/** Does an extra meet an unpaid line of the same building, of its own month or (carried) any other, up to
 *  U, or does the walk lift a remainder that step 1 left below 0 (either moves a figure of the code before)? */
export const extraMeetsUnpaid = (lines, U) => walk(lines, U).met;

/** What each building (its id, '' for none) holds above all of its debts at U, walked up to U. */
export const leftoverModel = (lines, U) => walk(lines, U).leftover;

/** Σ of an owner's lines of months ≤ U, walked up to U: his «Οφειλές» with U as today. */
export const owedModel = (lines, U) =>
  walkModel(lines, U).reduce((s, x, i) => (Number(lines[i].term) > U ? s : r2(s + x)), 0);

// ── the frozen-reader comparisons (ownerNamedTwiceOnTheList, ownerPaymentsFollowTheName) ──────────
// Those tests guard WHICH owner a payment is credited to, by comparing the code with copies of older
// code. Where an owner's extra meets an unpaid line of his in the same building (up to U), or where a
// synthetic id sits in two buildings (step 1 per building differs from the whole list's), his
// `outstanding`, `paid` and owed totals are left out of the comparison: they are asserted here
// against the walk model, then the code before OV2's figures stand in for them. Every other figure
// of every owner is compared as it was. Both marks are computed from the frozen reader's lines.

/** step 1 per building differs from step 1 over the whole list (one synthetic id in two buildings) */
export function crossBuildingStep1(lines) {
  const whole = FrozenStatement.netOwnerChargeOutstanding(lines);
  const byBuilding = new Map();
  lines.forEach((c, i) => {
    const b = c.buildingId == null ? '' : String(c.buildingId);
    if (!byBuilding.has(b)) byBuilding.set(b, []);
    byBuilding.get(b).push(i);
  });
  for (const idxs of byBuilding.values()) {
    const part = FrozenStatement.netOwnerChargeOutstanding(idxs.map((i) => lines[i]));
    if (idxs.some((i, j) => part.get(j) !== whole.get(i))) return true;
  }
  return false;
}
const markOf = (lines, U) =>
  crossBuildingStep1(lines) ? 'crossId' : extraMeetsUnpaid(lines, U) ? 'extra' : null;

/**
 * `current` = { aggregate, statement } readers of the code under test; returns the same two with the
 * marked owners' three figures checked and replaced, and `stats`: owner reads and distinct worlds
 * (building arrays) marked, per mark.
 */
export function walkAside(current) {
  const stats = { extra: 0, crossId: 0, extraWorlds: 0, crossIdWorlds: 0 };
  const seen = { extra: new WeakSet(), crossId: new WeakSet() };
  const count = (mark, buildings) => {
    stats[mark]++;
    if (!seen[mark].has(buildings)) {
      seen[mark].add(buildings);
      stats[`${mark}Worlds`]++;
    }
  };
  const aggregate = (buildings, occ, year, realm, upTo) => {
    const mine = current.aggregate(buildings, occ, year, realm, upTo);
    const was = FrozenManager._aggregateOwners(buildings, occ, year, realm, upTo);
    const whole = year
      ? FrozenManager._aggregateOwners(buildings, occ, undefined, realm, upTo)
      : was;
    const U = upTo ?? orgTerm();
    for (const [key, agg] of mine) {
      const lines = whole.get(key)?.charges || [];
      const mark = markOf(lines, U);
      if (!mark || !was.has(key)) continue;
      count(mark, buildings);
      const walked = walkModel(lines, U);
      const kept = lines
        .map((c, i) => [c, walked[i]])
        .filter(([c]) => !year || Math.floor(Number(c.term) / 1000000) === year);
      expect(agg.charges.map((c) => [c.ownerExpenseId, c.outstanding, c.paid])).toEqual(
        kept.map(([c, x]) => [c.ownerExpenseId, x, x <= 0.005])
      );
      expect(agg.totalOutstanding).toBe(
        kept
          .filter(([c]) => upTo === undefined || !(c.term > upTo))
          .reduce((s, [, x]) => r2(s + x), 0)
      );
      const ref = was.get(key);
      agg.charges.forEach((c, i) => {
        c.outstanding = ref.charges[i].outstanding;
        c.paid = ref.charges[i].paid;
      });
      agg.totalOutstanding = ref.totalOutstanding;
    }
    return mine;
  };
  const statement = (buildings, key, terms, occ, emptyTermsMeans) => {
    const mine = current.statement(buildings, key, terms, occ, emptyTermsMeans);
    const history = FrozenStatement.buildOwnerStatement(buildings, key, [], occ).charges;
    const requested = (terms || []).map(Number).filter((t) => Number.isFinite(t));
    const U = requested.length
      ? Math.max(...requested)
      : history.reduce((m, c) => (Number.isFinite(c.term) ? Math.max(m, c.term) : m), -Infinity);
    const mark = markOf(history, U);
    if (!mark) return mine;
    count(mark, buildings);
    const walked = walkModel(history, U);
    const want = (t) =>
      requested.length ? requested.includes(Number(t)) : emptyTermsMeans !== 'none';
    const kept = history.map((c, i) => [c, walked[i]]).filter(([c]) => want(c.term));
    expect(mine.charges.map((c) => [c.term, c.amount, c.outstanding, c.paid])).toEqual(
      kept.map(([c, x]) => [c.term, c.amount, x, x <= 0.005])
    );
    expect(mine.totals.outstanding).toBe(kept.reduce((s, [, x]) => r2(s + x), 0));
    const was = FrozenStatement.buildOwnerStatement(buildings, key, terms, occ, emptyTermsMeans);
    mine.charges.forEach((c, i) => {
      c.outstanding = was.charges[i].outstanding;
      c.paid = was.charges[i].paid;
    });
    mine.totals = { ...mine.totals, outstanding: was.totals.outstanding };
    return mine;
  };
  return { aggregate, statement, stats };
}
