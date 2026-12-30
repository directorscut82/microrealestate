/* eslint-env node, jest */
/**
 * L1B-INCOME, R18: ONE ORACLE, THE TWIN. A ledger holding a credit line's excess reads as the main
 * branch reads its twin (incomeparts.ts `_twinOf`: the expense lines netted in place; the bill and
 * the paid total higher by the excess; the month's first payment one of the excess, dated the
 * first day of its term, naming the month's own lines in the order a payment pays them): every
 * income figure is the twin's, every pass-through figure the twin's minus the excess, what is owed
 * the twin's. On generated ledgers (fixtures/refundLedgers.js), the credit arriving as planned,
 * before the month's payments and after them. `REFUND_TWINS=<n>` seeds are generated (4.000: over
 * 5.000 ledgers holding an excess, the three orders counted apart; damaged ledgers left out, read
 * as the main branch reads them).
 */
import { jest } from '@jest/globals';
import moment from 'moment';
import { at, db, M, res, setup } from './fixtures/refundIncomeHarness.js';
import { cents, generator, plan } from './fixtures/refundLedgers.js';
import { makeTwin } from './fixtures/twinIndependent.js';

const N = Number(process.env.REFUND_TWINS || 4000);
jest.setTimeout(1800000);
const r2 = (n) => Math.round(n * 100) / 100;
let MAIN;
const L = [];
const NOW = 2027060100;
beforeAll(async () => {
  await setup();
  MAIN = await import('./fixtures/incomeparts.53d13ea8.ts');
  const G = generator(M.R);
  for (let seed = 1; seed <= N; seed++) {
    const P = plan(seed);
    const versions = [['plan', G.ledgerOf(P)]];
    if (P.months.some((m) => m.credits.length && m.pays.length))
      versions.push(
        ['before', G.ledgerOf(P, { arrival: 'before' })],
        ['after', G.ledgerOf(P, { arrival: 'after' })]
      );
    // R23: the term forms, on the credit month (the forms that keep a twin) and on a neighbour
    // (every form), on every 8th seed
    if (seed % 8 === 0) {
      const rows = versions[0][1];
      const ci = rows.findIndex((r) =>
        (r?.buildingCharges || []).some(
          (l) =>
            l && l.type !== 'repair' && Math.round(Number(l.amount) * 100) < 0
        )
      );
      if (ci >= 0) {
        const t = Number(rows[ci].term);
        const formOf = (term, n) => [
          String(n),
          ` ${n} `,
          `${n / 1e9}e9`,
          n + 0.5,
          -n,
          0,
          Math.floor(n / 10000),
          Math.floor(n / 100),
          Math.floor(n / 1000000) * 1000000 + 130100,
          Math.floor(n / 1000000) * 1000000 + 23000,
          null,
          undefined,
          { term }
        ];
        const withTerm = (i, term) => {
          const copy = structuredClone(rows);
          if (term === undefined) delete copy[i].term;
          else copy[i].term = term;
          return copy;
        };
        formOf(t, t)
          .slice(0, 3)
          .forEach((f, k) =>
            versions.push([`term form ${k}`, withTerm(ci, f)])
          );
        const ni = ci + 1 < rows.length ? ci + 1 : ci - 1;
        if (ni >= 0) {
          const n = Number(rows[ni].term);
          formOf(n, n).forEach((f, k) =>
            versions.push([`neighbour term form ${k}`, withTerm(ni, f)])
          );
        }
      }
    }
    for (const [arrival, rows] of versions) {
      // the twin of the tests is the reviewer's (fixtures/twinIndependent.js), not the product's
      const { rows: twin, excesses: excess } = makeTwin(rows);
      if (excess.some((e) => e > 0))
        L.push({
          seed,
          arrival,
          rows,
          twin,
          excess,
          sub: P.sub,
          damaged: !!P.damage,
          dup: !!P.dup,
          termForm: arrival.includes('term form')
        });
    }
  }
});

// Two answers alike: every figure to the cent; on a ledger in sub-cents, to a cent (a reader sums
// raw floats there, on the main branch as here: a bill higher by the excess can round the other way).
function alike(a, b, sub) {
  if (typeof a === 'number' && typeof b === 'number')
    return sub ? Math.abs(a - b) <= 0.0100001 : r2(a) === r2(b);
  if (a instanceof Map) return alike([...a.entries()], [...b.entries()], sub);
  if (Array.isArray(a))
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => alike(v, b[i], sub))
    );
  if (a && typeof a === 'object')
    return (
      !!b &&
      typeof b === 'object' &&
      Object.keys({ ...a, ...b }).every((k) => alike(a[k], b[k], sub))
    );
  return a === b;
}
const subCentOff = { bars: 0, handlers: 0 };
const ytdOwed = { differ: 0, max: 0 };

// the pass-through figures of a reader's answer, less the excess of the rows they sum
const lessOf = (L1, pick) =>
  r2(L1.excess.reduce((s, e, i) => (pick(L1.rows[i]) ? s + e : s), 0) / 100);
const yearOf = (r) => Math.floor(Number(r.term) / 1000000);

describe('the twin', () => {
  it('twin oracle: incomeParts reads as the main branch reads the twin, at every bound', () => {
    expect(L.length).toBeGreaterThan(5000);
    const bad = [];
    for (const x of L) {
      const terms = x.rows.map((r) => r.term);
      for (const t of [
        terms[0] - 100,
        terms[Math.floor(terms.length / 2)],
        terms[terms.length - 1],
        NOW,
        Infinity
      ]) {
        const got = M.IP.incomeParts(x.rows, t);
        const want = MAIN.incomeParts(x.twin, t).map((o, i) => {
          const e = x.excess[i];
          if (!e) return o;
          const less = (v) => (Math.round(v * 100) - e) / 100;
          return {
            ...o,
            bill: less(o.bill),
            billedPassThrough: less(o.billedPassThrough),
            cashPassThrough: less(o.cashPassThrough),
            duePassThrough: less(o.duePassThrough),
            excessPassThrough: less(o.payments[0]),
            payments: o.payments.slice(1)
          };
        });
        if (JSON.stringify(got) !== JSON.stringify(want))
          bad.push([x.seed, x.arrival, t]);
      }
    }
    expect(bad).toEqual([]);
  });

  it('twin oracle: the bars, the tile and «Επισκόπηση» of each year read as on the twin', () => {
    const bad = [];
    for (const x of L) {
      for (const y of [2026, 2027]) {
        const begin = moment.utc(`${y}-01-01`);
        const end = moment.utc(`${y}-12-31`).endOf('day');
        const now = moment
          .utc(String(NOW).slice(0, 8), 'YYYYMMDD')
          .add(14, 'days');
        const read = (rows) => {
          const tenant = {
            _id: 't',
            name: 'ΔΟΚΙΜΗ',
            rents: rows,
            ledger: rows
          };
          return {
            bars: M.dashboard
              ._computeRevenues([tenant], begin, end, now)
              .map((m) => [
                m.month,
                m.incomeBilled,
                m.incomeSettled,
                m.incomeLeft,
                m.incomePaid,
                m.incomeNotPaid,
                (m.tenants || []).map((t) => [
                  t.incomePaid,
                  t.incomeDue,
                  t.incomeBilled,
                  t.incomeSettled
                ])
              ]),
            tile: M.dashboard._computeTotalYearRevenues(
              [tenant],
              begin,
              end,
              NOW
            ),
            pt: M.dashboard._passThroughOfYear(rows, NOW, y)
          };
        };
        const got = read(x.rows);
        const want = read(x.twin);
        // pass-through: the twin's less the excess of the rows each figure sums
        want.pt.received = r2(
          want.pt.received - lessOf(x, (r) => yearOf(r) === y)
        );
        want.pt.ofYear.passThrough.settled = r2(
          want.pt.ofYear.passThrough.settled -
            lessOf(x, (r) => yearOf(r) === y && Number(r.term) <= NOW)
        );
        for (const [term, v] of want.pt.cashByTerm) {
          want.pt.cashByTerm.set(
            term,
            r2(v - lessOf(x, (r) => Number(r.term) === term))
          );
        }
        if (!alike(got, want, x.sub)) bad.push([x.seed, x.arrival, y]);
        else if (x.sub && !alike(got, want, false)) subCentOff.bars++;
      }
    }
    expect(bad).toEqual([]);
  });

  it('twin oracle: the handlers (owners, buildings, the card, «Επισκόπηση») read as on the twin', async () => {
    const REALM = {
      _id: 'aaaaaaaaaaaaaaaaaaaa0001',
      locale: 'el',
      currency: 'EUR'
    };
    const tenantOf = (rows) => ({
      _id: '507f1f77bcf86cd799439011',
      realmId: REALM._id,
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      beginDate: new Date('2026-06-01T00:00:00Z'),
      endDate: new Date('2028-12-31T00:00:00Z'),
      properties: [
        {
          propertyId: 'p1',
          property: { _id: 'p1', name: 'ΔΟΚΙΜΗ Δ1', type: 'apartment' },
          rent: 300,
          expenses: []
        }
      ],
      rents: rows
    });
    const building = {
      _id: 'cccccccccccccccccccc0001',
      realmId: REALM._id,
      name: 'ΟΔΟΣ ΑΛΦΑ 1',
      expenses: [],
      repairs: [],
      units: [
        {
          _id: 'u1',
          propertyId: 'p1',
          isManaged: true,
          owners: [{ name: 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ', percentage: 100 }]
        }
      ]
    };
    at('2027-06-15T10:00:00Z');
    const answersOf = async (rows) => {
      db.tenants = [tenantOf(rows)];
      db.buildings = [building];
      const out = {};
      for (const y of [2026, 2027]) {
        const r = res();
        await M.dashboard.overview(
          { realm: REALM, params: { year: String(y) } },
          r
        );
        const o = r.json.mock.calls[0][0];
        out[y] = {
          totals: o.totals,
          monthly: o.monthly,
          perBuilding: o.perBuilding,
          perOwner: o.perOwner,
          arrears: o.arrears
        };
      }
      const b = res();
      await M.building.all({ realm: REALM, params: {} }, b);
      const card = b.json.mock.calls[0][0][0];
      out.card = { ytd: card.tenantRentYTD, thisYear: card.tenantRentThisYear };
      return out;
    };
    const bad = [];
    for (const x of L) {
      const got = await answersOf(x.rows);
      const want = await answersOf(x.twin);
      for (const y of [2026, 2027]) {
        const w = want[y].totals;
        const ofY = (r) => yearOf(r) === y;
        w.passThrough.received = r2(w.passThrough.received - lessOf(x, ofY));
        w.ofYear.passThrough.settled = r2(
          w.ofYear.passThrough.settled -
            lessOf(x, (r) => ofY(r) && Number(r.term) <= NOW)
        );
      }
      const cy = (r) => yearOf(r) === 2027;
      want.card.ytd.passThrough.collected = r2(
        want.card.ytd.passThrough.collected - lessOf(x, cy)
      );
      want.card.thisYear.passThrough.settled = r2(
        want.card.thisYear.passThrough.settled -
          lessOf(x, (r) => cy(r) && Number(r.term) <= NOW)
      );
      // the card's `tenantRentYTD.owed` (read by an older client only) is buildingmanager's
      // owedByMonth on the STORED ledger: not the twin's; counted apart
      if (r2(got.card.ytd.owed) !== r2(want.card.ytd.owed)) {
        ytdOwed.differ++;
        ytdOwed.max = Math.max(
          ytdOwed.max,
          Math.abs(r2(got.card.ytd.owed - want.card.ytd.owed))
        );
      }
      got.card.ytd.owed = want.card.ytd.owed;
      if (!alike(got, want, x.sub)) bad.push([x.seed, x.arrival]);
      else if (x.sub && !alike(got, want, false)) subCentOff.handlers++;
    }
    expect(bad).toEqual([]);
  });

  it('twin oracle: sub-cent ledgers, a cent at most (the count is printed)', () => {
    process.stdout.write(
      `twins: ${L.length} ledgers, ${L.filter((x) => x.dup).length} with two rows of one term, ${L.filter((x) => x.damaged).length} damaged, ${L.filter((x) => x.termForm).length} with a term form (R23); sub-cent answers a cent off: ${JSON.stringify(subCentOff)} of ${L.filter((x) => x.sub).length}; card ytd owed off the twin: ${JSON.stringify(ytdOwed)}\n`
    );
    expect(L.filter((x) => x.sub).length).toBeGreaterThan(0);
  });

  it('twin of the product: _twinOf builds the reviewer’s twin, field by field, on whole-cent ledgers', () => {
    const G = generator(M.R);
    let checked = 0;
    for (let seed = 1; seed <= N; seed++) {
      const P = plan(seed);
      if (P.sub) continue;
      const rows = G.ledgerOf(P);
      const mine = M.IP._twinOf(rows);
      const his = makeTwin(rows);
      expect([seed, mine.excess]).toEqual([seed, his.excesses]);
      expect(mine.rows).toEqual(his.rows);
      checked++;
    }
    expect(checked).toBeGreaterThan(N / 2);
  });

  it('twin oracle: the twin of a ledger without a credit line is the ledger', () => {
    for (let seed = 1; seed <= 500; seed++) {
      const rows = generator(M.R).ledgerOf(plan(seed));
      if (
        rows.some((r) =>
          (r.buildingCharges || []).some((l) => cents(l?.amount) < 0)
        )
      )
        continue;
      expect(M.IP._twinOf(rows).rows).toEqual(rows);
    }
  });
});
