/* eslint-env node, jest */
/**
 * L1B-INCOME on 20.000 generated ledgers (fixtures/refundLedgers.js: cents and sub-cents, VAT of
 * each origin, discounts, carried credits and debts, damaged shapes, payments attributed as
 * rentmanager attributes them since L1B-OWED, credits arriving before and after the payments).
 * `REFUND_LEDGERS=<n>` runs fewer. The main branch's file is kept as it was at 53d13ea8
 * (fixtures/incomeparts.53d13ea8.ts) for the no-op and the controls.
 */
import { jest } from '@jest/globals';
import moment from 'moment';
import { M, setup } from './fixtures/refundIncomeHarness.js';
import { makeTwin } from './fixtures/twinIndependent.js';
// ledgers where two rows of one term break I2, on the main branch on the twin as here
const i2Main = [];
import {
  cents,
  generator,
  hasCredit,
  plan,
  termOf
} from './fixtures/refundLedgers.js';

const N = Number(process.env.REFUND_LEDGERS || 20000);
jest.setTimeout(900000);
let MAIN;
let L = [];
beforeAll(async () => {
  await setup();
  MAIN = await import('./fixtures/incomeparts.53d13ea8.ts');
  const G = generator(M.R);
  for (let seed = 1; seed <= N; seed++) {
    const P = plan(seed);
    const rows = G.ledgerOf(P);
    const terms = rows.map((r) => r.term);
    L.push({
      P,
      rows,
      credit: hasCredit(rows),
      bounds: [
        terms[0] - 100,
        terms[Math.floor(terms.length / 2)],
        terms[terms.length - 1],
        termOf(2027, 6)
      ],
      pair:
        P.months.some((m) => m.credits.length && m.pays.length) && !P.damage
          ? {
              before: G.ledgerOf(P, { arrival: 'before' }),
              after: G.ledgerOf(P, { arrival: 'after' }),
              cBefore: G.ledgerOf(P, { arrival: 'before', control: true }),
              cAfter: G.ledgerOf(P, { arrival: 'after', control: true })
            }
          : null
    });
  }
});
afterAll(() => {
  L = [];
});

const negativeRepair = (rows) =>
  rows.some((r) =>
    (r.buildingCharges || []).some(
      (l) => l?.type === 'repair' && cents(l?.amount) < 0
    )
  );
const ownBelow0 = (rows) =>
  rows.some((r) => {
    const gt = Number(r?.total?.grandTotal);
    return (
      r?.total &&
      Number.isFinite(gt) &&
      cents(gt - (Number(r.total.balance) || 0)) < 0
    );
  });

// The figures the order of events can move: incomeParts' (with each payment's own) and the tile
// of each year, read by `ip` (incomeparts) and by the tile on `rows`.
function readsOf(ip, rows, t) {
  const parts = ip.incomeParts(rows, t);
  const tenant = { _id: 't', name: 'ΔΟΚΙΜΗ', rents: rows, ledger: rows };
  const tiles = [2026, 2027].map((y) =>
    M.dashboard._computeTotalYearRevenues(
      [tenant],
      moment.utc(`${y}-01-01`),
      moment.utc(`${y}-12-31`).endOf('day'),
      t
    )
  );
  return { parts, tiles };
}
function moved(a, b) {
  let d = 0;
  const F = [
    'billedPassThrough',
    'cashPassThrough',
    'duePassThrough',
    'leftPassThrough',
    'owedPassThrough'
  ];
  a.parts.forEach((o, i) => {
    const p = b.parts[i];
    for (const f of F) d = Math.max(d, Math.abs(cents(o[f]) - cents(p[f])));
    for (const k of Object.keys(o.left))
      d = Math.max(d, Math.abs(cents(o.left[k]) - cents(p.left[k])));
    o.payments.forEach(
      (v, j) =>
        (d = Math.max(d, Math.abs(cents(v) - cents(p.payments[j] ?? 0))))
    );
  });
  a.tiles.forEach(
    (v, i) => (d = Math.max(d, Math.abs(cents(v) - cents(b.tiles[i]))))
  );
  return d;
}

describe('generated ledgers', () => {
  it('ledgers no-op: a ledger without a negative expense line reads as 53d13ea8, every field at four bounds', () => {
    let checked = 0;
    const bad = [];
    for (const { P, rows, credit, bounds } of L) {
      if (credit) continue;
      checked++;
      for (const t of bounds)
        if (
          JSON.stringify(M.IP.incomeParts(rows, t)) !==
          JSON.stringify(MAIN.incomeParts(rows, t))
        )
          bad.push([P.seed, t]);
    }
    expect(checked).toBeGreaterThan(N / 25);
    expect(bad).toEqual([]);
  });

  it('ledgers shown: without a credit line, «is there anything to show» answers as before (bars, card)', () => {
    // the old tests summed figures that were never below 0; the new ones ask whether any is not 0
    const bad = [];
    const any = (list) => list.some((v) => (Number(v) || 0) !== 0);
    for (const { P, rows, credit } of L) {
      if (credit) continue;
      const tenant = { _id: 't', name: 'ΔΟΚΙΜΗ', rents: rows, ledger: rows };
      for (const y of [2026, 2027]) {
        const months = M.dashboard._computeRevenues(
          [tenant],
          moment.utc(`${y}-01-01`),
          moment.utc(`${y}-12-31`).endOf('day'),
          moment.utc(`${y}-11-15`)
        );
        // the chart's month (YearFigures.js `hasMoney`): today's test, or something handed back;
        // a month without a credit line carries no `handedBack` at all
        for (const m of months)
          if (
            'handedBack' in m ||
            (m.notPaid !== 0 || m.paid !== 0) !==
              (m.notPaid !== 0 || m.paid !== 0 || (m.handedBack || 0) > 0)
          )
            bad.push([P.seed, y, m.month, 'bar']);
        const o = M.dashboard._passThroughOfYear(
          rows,
          y * 1000000 + 110100,
          y
        ).ofYear;
        const card = [
          o.settled,
          o.left,
          o.passThrough.settled,
          o.passThrough.left,
          o.earlierYears
        ];
        if (card.reduce((s, v) => s + v, 0) > 0 !== any(card))
          bad.push([P.seed, y, 'card']);
        const line = [
          o.passThrough.settled,
          o.passThrough.settled + o.passThrough.left
        ];
        if (line[1] > 0 !== any(line)) bad.push([P.seed, y, 'line']);
      }
    }
    expect(bad).toEqual([]);
  });
  it('ledgers truth: Σ billed pass-through = the building lines as stored, Σ billed income = the rest of the bills', () => {
    // outside the condition: a month whose own bill is below 0; a negative repair line; THE
    // DISCOUNT CUT (a discount takes the rent first, then the last building lines: a bill smaller
    // than its building lines bills less of them, as on the main branch)
    const out = {
      inside: 0,
      outside: { ownBelow0: 0, negativeRepair: 0, discountCut: 0 },
      off: []
    };
    const cut = (r) => {
      const gt = Number(r?.total?.grandTotal);
      if (!r?.total || !Number.isFinite(gt)) return false;
      const server = M.R._computeOwedLines(r).filter(
        (l) => l.category === 'buildingCharge' || l.category === 'repair'
      );
      const lanes = M.IP._buildingLanesOf(r);
      return (
        server.reduce((s, l) => s + cents(l.amount), 0) >
        lanes.reduce((s, l) => s + cents(l[1]), 0)
      );
    };
    for (const { P, rows, credit } of L) {
      if (!credit) continue;
      const why = ownBelow0(rows)
        ? 'ownBelow0'
        : negativeRepair(rows)
          ? 'negativeRepair'
          : rows.some(cut)
            ? 'discountCut'
            : '';
      if (why) {
        out.outside[why]++;
        continue;
      }
      out.inside++;
      const parts = M.IP.incomeParts(rows);
      let pt = 0;
      let lines = 0;
      let income = 0;
      let rest = 0;
      rows.forEach((r, i) => {
        const gt = Number(r?.total?.grandTotal);
        if (!r?.total || !Number.isFinite(gt)) return;
        const signed = (r.buildingCharges || []).reduce(
          (s, l) => s + cents(l?.amount),
          0
        );
        lines += signed;
        rest += cents(gt - (Number(r.total.balance) || 0)) - signed;
        pt += cents(parts[i].billedPassThrough);
        income += cents(parts[i].bill) - cents(parts[i].billedPassThrough);
      });
      // at cent precision exact; on a ledger in sub-cents a month's bill is rounded where its
      // lines are not: a cent per month at most (counted)
      if (P.sub && pt === lines && Math.abs(income - rest) <= rows.length) {
        if (income !== rest) out.subCentOff = (out.subCentOff || 0) + 1;
      } else if (pt !== lines || income !== rest)
        out.off.push([P.seed, pt - lines, income - rest]);
    }
    expect(out.inside).toBeGreaterThan(N / 3);
    expect(
      out.outside.ownBelow0 +
        out.outside.negativeRepair +
        out.outside.discountCut
    ).toBeGreaterThan(0);
    process.stdout.write(
      `truth: ${JSON.stringify({ ...out, off: out.off.length })}\n`
    );
    expect(out.off).toEqual([]);
  });

  it('ledgers identities: the owed pass-through at every bound, the cash split, the one pass', () => {
    const bad = [];
    const mainBreaks = [];
    for (const { P, rows, credit, bounds } of L) {
      for (const t of bounds) {
        const out = M.IP.incomeParts(rows, t);
        // what is owed is the twin's (incomeparts.ts): its excess is money too
        const owed = M.owed.owedByMonth(M.IP._twinOf(rows).rows, t);
        const order = out
          .filter((o) => o.term !== null)
          .sort((a, b) => a.term - b.term);
        let left = 0;
        let debt = 0;
        let counted = 0;
        const seenTerm = new Set();
        const i2 = [];
        for (const o of order) {
          if (
            o.owedPassThrough < 0 ||
            (!(o.term <= t) && o.owedPassThrough !== 0)
          )
            bad.push([P.seed, t, 'I1']);
          left += cents(o.leftPassThrough);
          // a term's debt once, however many rows it holds (owedByMonth answers per term)
          if (!seenTerm.has(o.term)) debt += cents(owed.get(o.term) || 0);
          seenTerm.add(o.term);
          counted += cents(o.owedPassThrough);
          if (o.term <= t && counted !== Math.min(left, debt)) i2.push(o.term);
        }
        // I2 as the main branch holds it on the twin: two rows of one term break it there too
        if (i2.length) {
          const twinRows = makeTwin(rows).rows;
          const main = MAIN.incomeParts(twinRows, t)
            .filter((o) => o.term !== null)
            .sort((a, b) => a.term - b.term);
          const seen = new Set();
          const mi2 = [];
          let l2 = 0;
          let d2 = 0;
          let c2 = 0;
          for (const o of main) {
            l2 += cents(o.leftPassThrough);
            if (!seen.has(o.term)) d2 += cents(owed.get(o.term) || 0);
            seen.add(o.term);
            c2 += cents(o.owedPassThrough);
            if (o.term <= t && c2 !== Math.min(l2, d2)) mi2.push(o.term);
          }
          if (JSON.stringify(i2) !== JSON.stringify(mi2))
            bad.push([P.seed, t, 'I2', i2, mi2]);
          else i2Main.push(P.seed);
        }
        out.forEach((o, i) => {
          const r = rows[i];
          const explained = (r.payments || []).reduce(
            (s, p) => s + cents(p?.amount),
            0
          );
          // I3: of the cash pass-through, what is not the excess handed back is the payments'
          if (r?.total && explained === cents(r.total.payment)) {
            const sp = o.payments.reduce((s, v) => s + cents(v), 0);
            if (
              cents(o.cashPassThrough) - cents(o.excessPassThrough ?? 0) !==
              sp
            )
              bad.push([P.seed, t, 'I3']);
          }
        });
        // I5: what is received and what is left add up to what was billed (no carried credit)
        const plain = rows.every(
          (r) => !(Number(r?.total?.balance) < 0) && !ownBelow0([r])
        );
        if (plain) {
          const sum = (f, parts) =>
            parts.reduce((s, o) => (o.term <= t ? s + cents(o[f]) : s), 0);
          const ok = (parts) =>
            sum('cashPassThrough', parts) + sum('leftPassThrough', parts) ===
            sum('billedPassThrough', parts);
          if (!ok(out)) {
            if (P.damage) mainBreaks.push([P.seed, credit]);
            else bad.push([P.seed, t, 'I5']);
          }
        }
      }
    }
    expect(bad).toEqual([]);
  });

  it('ledgers parity: the building lanes are the server’s building lines (order 1), but for the discount cut', () => {
    const bad = [];
    let cut = 0;
    for (const { P, rows } of L) {
      for (const r of rows) {
        const server = M.R._computeOwedLines(r)
          .filter(
            (l) => l.category === 'buildingCharge' || l.category === 'repair'
          )
          .map((l) => [l.lineKey, l.amount]);
        const lanes = M.IP._buildingLanesOf(r);
        if (JSON.stringify(server) === JSON.stringify(lanes)) continue;
        const gt = Number(r?.total?.grandTotal);
        // a row whose total holds no figure (damaged): read as on the main branch, counted apart
        if (!r?.total || !Number.isFinite(gt)) {
          cut++;
          continue;
        }
        const own = Number.isFinite(gt)
          ? cents(gt - (Number(r?.total?.balance) || 0))
          : 0;
        const expense = (r.buildingCharges || []).filter(
          (l) => l?.type !== 'repair'
        );
        const credit = expense.reduce(
          (s, l) => s + Math.max(0, -cents(l?.amount)),
          0
        );
        const positive = expense.reduce(
          (s, l) => s + Math.max(0, cents(l?.amount)),
          0
        );
        const excess = credit - Math.min(credit, positive);
        const asked = server.reduce((s, l) => s + cents(l[1]), 0);
        // the main branch's own cut: a bill (without the excess) smaller than its building lines
        if (asked > own + excess) cut++;
        else bad.push([P.seed, r.term]);
      }
    }
    expect(cut).toBeLessThan(N / 10);
    expect(bad).toEqual([]);
  });

  it('ledgers order: the order of events moves each figure, the tile and each payment’s own as it moves them on the twins', () => {
    // the twin is the main branch's reading: a credit before / after the month's payments moves the
    // figures exactly as the same two twins move them there (R18); the lowered-expense control on
    // the main branch is measured beside it and printed
    const s = {
      pairs: 0,
      differ: 0,
      twinDiffer: 0,
      control: 0,
      beyondControl: 0
    };
    const bad = [];
    for (const { P, pair, bounds } of L) {
      if (!pair) continue;
      const t = bounds[1];
      s.pairs++;
      const d = moved(
        readsOf(M.IP, pair.before, t),
        readsOf(M.IP, pair.after, t)
      );
      const tb = M.IP._twinOf(pair.before).rows;
      const ta = M.IP._twinOf(pair.after).rows;
      const dt = moved(readsOf(MAIN, tb, t), readsOf(MAIN, ta, t));
      const c = moved(
        readsOf(MAIN, pair.cBefore, t),
        readsOf(MAIN, pair.cAfter, t)
      );
      if (d) s.differ++;
      if (dt) s.twinDiffer++;
      if (c) s.control++;
      if (d > c) s.beyondControl++;
      if (d !== dt) bad.push([P.seed, d, dt]);
    }
    process.stdout.write(`order of events: ${JSON.stringify(s)}\n`);
    expect(s.pairs).toBeGreaterThan(N / 4);
    expect(bad).toEqual([]);
  });

  it('ledgers tile: over all years the tile counts what «Έσοδα» counts, where the main branch’s agree', () => {
    // where they agree on the main branch: no VAT, no extra charge, no damaged row
    const YEARS = [2026, 2027, 2028];
    const bad = [];
    let checked = 0;
    for (const { P, rows } of L) {
      if (
        P.damage ||
        rows.some((r) => cents(r?.total?.vat) || (r.debts || []).length)
      )
        continue;
      checked++;
      const tenant = { _id: 't', name: 'ΔΟΚΙΜΗ', rents: rows, ledger: rows };
      let tile = 0;
      let income = 0;
      for (const y of YEARS) {
        tile += cents(
          M.dashboard._computeTotalYearRevenues(
            [tenant],
            moment.utc(`${y}-01-01`),
            moment.utc(`${y}-12-31`).endOf('day'),
            termOf(2099, 1)
          )
        );
        const pt = M.dashboard._passThroughOfYear(rows, termOf(2099, 1), y);
        const paid = rows
          .filter((r) => Math.floor(r.term / 1000000) === y)
          .reduce((s, r) => s + (Number(r.total.payment) || 0), 0);
        income += cents(paid - pt.received);
      }
      if (tile !== income) bad.push([P.seed, tile - income]);
    }
    expect(checked).toBeGreaterThan(N / 10);
    expect(bad).toEqual([]);
  });
});
