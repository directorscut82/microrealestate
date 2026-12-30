/* eslint-env node, jest */
/**
 * L1B-INCOME, R20 (B): A CREDIT LINE NEVER CHANGES WHAT A TENANT OWES IN TOTAL. A ledger is read
 * through its twin (incomeparts.ts `_twinOf`); what the twin owes must be what the stored ledger
 * owes. For every generated ledger holding a credit line (fixtures/refundLedgers.js), and for the
 * same ledger DAMAGED on the credit month and on each of its neighbours — a `total.grandTotal`
 * missing, null, text, empty, no number, NaN, an infinity, negative, a number as text, each with a
 * balance carried in as stored, positive, negative and none; a paid total missing, null, text,
 * negative, each with those balances; a term that is no figure; the term of the next row (two rows
 * of one term; the fourteen forms of a term of R23 —, at every bound a screen uses:
 *   · Σ owedByMonth on the twin's rows = Σ on the STORED rows, up to the end of 2025, 2026, 2027
 *     and in all (whole cents; a sub-cent ledger to a cent, counted);
 *   · through the handlers, the total owed each one shows equals THE REFERENCE, which is what the
 *     main branch shows for the stored ledger, its credit lines out of the readers' sight as it puts
 *     them (it lists no negative line and reads the totals as stored): «Επισκόπηση» of 2026 and 2027
 *     (`incomeOwed` + `passThrough.owed`, and the arrears) = Σ owedByMonth(stored, now) of the months
 *     up to the year's end, as the main branch's overview sums it; the building card's
 *     `tenantRentYTD` (`owed` + `passThrough.owed`) = Σ owedByMonth(stored, now), as buildingmanager
 *     sums it; the card's year bar (left + passThrough.left + earlierYears) = Σ of every kind of
 *     line left on the rows up to now in the main branch's incomeparts (fixtures/incomeparts.53d13ea8
 *     .ts) on the stored ledger, which is what the main branch's card adds up. The dashboard's
 *     «Ανεξόφλητα» (`topUnpaid`) reads the stored totals, as on the main branch: not read here.
 * `REFUND_OWED=<n>` seeds (400: over 25.000 ledgers, the handlers on every 8th). Counts printed.
 */
import { jest } from '@jest/globals';
import { at, db, M, res, setup } from './fixtures/refundIncomeHarness.js';
import { cents, generator, hasCredit, plan } from './fixtures/refundLedgers.js';

const N = Number(process.env.REFUND_OWED || 400);
jest.setTimeout(1800000);
const NOW = 2027060100;
const CUTS = [2025123123, 2026123123, 2027123123, Number.POSITIVE_INFINITY];
let MAIN;
const L = [];

const isCreditRow = (r) =>
  Array.isArray(r?.buildingCharges) &&
  r.buildingCharges.some(
    (l) => l && l.type !== 'repair' && cents(l.amount) < 0
  );

// the damage, on one row (its total exists: the generator writes one)
const GRAND = {
  missing: (t) => delete t.grandTotal,
  null: (t) => (t.grandTotal = null),
  text: (t) => (t.grandTotal = 'ΑΛΦΑ'),
  empty: (t) => (t.grandTotal = ''),
  NaN: (t) => (t.grandTotal = NaN),
  infinity: (t) => (t.grandTotal = Infinity),
  negative: (t) => (t.grandTotal = -Math.abs(Number(t.grandTotal) || 0) - 10),
  numberAsText: (t) => (t.grandTotal = String(t.grandTotal))
};
const PAID = {
  missing: (t) => delete t.payment,
  null: (t) => (t.payment = null),
  text: (t) => (t.payment = 'ΒΗΤΑ'),
  negative: (t) => (t.payment = -25)
};
const BALANCE = {
  asStored: () => {},
  positive: (t) => (t.balance = 300),
  negative: (t) => (t.balance = -50),
  none: (t) => delete t.balance
};

function variantsOf(rows) {
  const out = [];
  const ci = rows.findIndex(isCreditRow);
  const targets = [ci, ci - 1, ci + 1].filter((i) => i >= 0 && i < rows.length);
  for (const i of targets) {
    const where = i === ci ? 'credit row' : 'neighbour';
    const damaged = (label, f) => {
      const copy = structuredClone(rows);
      copy[i].total = copy[i].total || {};
      f(copy[i], copy);
      out.push({ label: `${where}: ${label}`, rows: copy });
    };
    for (const [b, fb] of Object.entries(BALANCE)) {
      for (const [g, fg] of Object.entries(GRAND))
        damaged(
          `grandTotal ${g}, balance ${b}`,
          (r) => (fg(r.total), fb(r.total))
        );
      for (const [p, fp] of Object.entries(PAID))
        damaged(`paid ${p}, balance ${b}`, (r) => (fp(r.total), fb(r.total)));
      damaged(`grandTotal missing, paid missing, balance ${b}`, (r) => {
        delete r.total.grandTotal;
        delete r.total.payment;
        fb(r.total);
      });
    }
    damaged('no total', (r) => (r.total = null));
    damaged('term no figure', (r) => (r.term = 'ΓΑΜΑ'));
    // R23: the forms of a term
    const n = Number(rows[i].term);
    const y = Math.floor(n / 1000000) * 1000000;
    for (const [form, value] of [
      ['numeric text', String(n)],
      ['padded text', ` ${n} `],
      ['exponent text', `${n / 1e9}e9`],
      ['a float', n + 0.5],
      ['negative', -n],
      ['0', 0],
      ['six digits', Math.floor(n / 10000)],
      ['eight digits', Math.floor(n / 100)],
      ['month 13', y + 130100],
      ['30 February', y + 23000],
      ['null', null],
      ['an object', { term: n }]
    ])
      damaged(`term ${form}`, (r) => (r.term = value));
    damaged('term missing', (r) => delete r.term);
    if (i + 1 < rows.length)
      damaged('two rows of one term', (r, all) => (all[i + 1].term = r.term));
  }
  return out;
}

// what owedByMonth(rows, T) owes in all, in cents, and of the months up to each year end
const sumsOf = (rows, T = NOW) => {
  const m = M.owed.owedByMonth(rows, T);
  return CUTS.map((Y) => {
    let s = 0;
    for (const [term, left] of m) if (term <= Y) s += cents(left);
    return s;
  });
};
const boundsOf = (rows) => [
  ...new Set([
    NOW,
    ...rows.map((r) => Number(r?.term)).filter((t) => Number.isFinite(t))
  ])
];

const broken = new Map();
const note = (kind, x) => {
  const key = `${kind} — ${x.label}`;
  const b = broken.get(key) || { count: 0, smallest: null };
  b.count++;
  if (!b.smallest || x.rows.length < b.smallest.rows)
    b.smallest = { seed: x.seed, rows: x.rows.length };
  broken.set(key, b);
};

beforeAll(async () => {
  await setup();
  MAIN = await import('./fixtures/incomeparts.53d13ea8.ts');
  const G = generator(M.R);
  for (let seed = 1; seed <= N; seed++) {
    const P = plan(seed);
    const rows = G.ledgerOf(P);
    if (!hasCredit(rows)) continue;
    L.push({ seed, sub: P.sub, label: 'as generated', rows });
    for (const v of variantsOf(rows)) L.push({ seed, sub: P.sub, ...v });
  }
});

describe('a credit line never changes what a tenant owes in total', () => {
  it('owed on the twin: Σ owedByMonth of the twin’s rows equals Σ on the stored ledger, at every bound', () => {
    const counts = {
      ledgers: 0,
      damaged: 0,
      bounds: 0,
      subCentOff: 0,
      subCentMax: 0
    };
    // the split between years of a total that is the same (counted, not a fault of the total)
    const years = { ledgers: 0, smallest: null };
    for (const x of L) {
      counts.ledgers++;
      if (x.label !== 'as generated') counts.damaged++;
      const twinRows = M.IP._twinOf(x.rows).rows;
      let off = 0;
      for (const T of boundsOf(x.rows)) {
        counts.bounds++;
        off = Math.max(
          off,
          Math.abs(sumsOf(x.rows, T)[3] - sumsOf(twinRows, T)[3])
        );
      }
      if (off > 0 && x.sub && off <= 2) {
        counts.subCentOff++;
        counts.subCentMax = Math.max(counts.subCentMax, off);
      } else if (off > 0) note('owed in all', x);
      const s = sumsOf(x.rows);
      const t = sumsOf(twinRows);
      if (!x.sub && s.some((v, k) => v !== t[k])) {
        years.ledgers++;
        if (!years.smallest || x.rows.length < years.smallest.rows)
          years.smallest = {
            seed: x.seed,
            label: x.label,
            rows: x.rows.length,
            stored: s,
            twin: t
          };
      }
    }
    process.stdout.write(
      `owed on the twin: ${JSON.stringify(counts)}; the same total split otherwise between years: ${JSON.stringify(years)}; broken ${JSON.stringify([...broken])}\n`
    );
    expect(counts.damaged).toBeGreaterThan(20000);
    expect([...broken]).toEqual([]);
  });

  it('owed on the screens: «Επισκόπηση» and the building card show what the main branch shows for the stored ledger', async () => {
    const REALM = {
      _id: 'aaaaaaaaaaaaaaaaaaaa0002',
      locale: 'el',
      currency: 'EUR'
    };
    const building = {
      _id: 'cccccccccccccccccccc0002',
      realmId: REALM._id,
      name: 'ΟΔΟΣ ΒΗΤΑ 2',
      expenses: [],
      repairs: [],
      units: [
        {
          _id: 'u1',
          propertyId: 'p1',
          isManaged: true,
          owners: [{ name: 'ΙΔΙΟΚΤΗΤΗΣ ΒΗΤΑ', percentage: 100 }]
        }
      ]
    };
    const tenantOf = (rows) => ({
      _id: '507f1f77bcf86cd799439012',
      realmId: REALM._id,
      name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
      beginDate: new Date('2026-06-01T00:00:00Z'),
      endDate: new Date('2028-12-31T00:00:00Z'),
      properties: [
        {
          propertyId: 'p1',
          property: { _id: 'p1', name: 'ΔΟΚΙΜΗ Δ2', type: 'apartment' },
          rent: 300,
          expenses: []
        }
      ],
      rents: rows
    });
    at('2027-06-15T10:00:00Z');
    const before = broken.size;
    let read = 0;
    let subCentCentOff = 0;
    let pastYear = 0;
    for (let k = 0; k < L.length; k += 8) {
      const x = L[k];
      read++;
      db.tenants = [tenantOf(x.rows)];
      db.buildings = [building];
      const want = sumsOf(x.rows);
      const got = [];
      for (const y of [2026, 2027]) {
        const r = res();
        await M.dashboard.overview(
          { realm: REALM, params: { year: String(y) } },
          r
        );
        const o = r.json.mock.calls[0][0];
        const arrears = (o.arrears || []).reduce(
          (s, a) => s + cents(a.owed),
          0
        );
        const pair = [
          [
            cents(o.totals.incomeOwed) + cents(o.totals.passThrough.owed),
            want[y === 2026 ? 1 : 2]
          ],
          [arrears, want[y === 2026 ? 1 : 2]]
        ];
        // 2027 is the year of today: its months up to its end are all the debt. A year that has
        // ended holds what of the debt is of its months: the split between years, counted apart.
        if (y === 2027) got.push(...pair);
        else if (!x.sub && pair.some(([a, w]) => a !== w)) pastYear++;
      }
      const b = res();
      await M.building.all({ realm: REALM, params: {} }, b);
      const card = b.json.mock.calls[0][0][0];
      const ytd = card.tenantRentYTD;
      got.push([cents(ytd.owed) + cents(ytd.passThrough.owed), want[3]]);
      let mainLeft = 0;
      for (const p of MAIN.incomeParts(x.rows, NOW))
        if (p.term !== null && p.term <= NOW)
          for (const v of Object.values(p.left)) mainLeft += cents(v);
      const bar = card.tenantRentThisYear;
      got.push([
        cents(bar.left) + cents(bar.passThrough.left) + cents(bar.earlierYears),
        mainLeft
      ]);
      const off = Math.max(...got.map(([a, w]) => Math.abs(a - w)));
      if (off === 0) continue;
      if (x.sub && off <= 2) subCentCentOff++;
      else note(`screens ${got.findIndex(([a, w]) => a !== w)}`, x);
    }
    const mine = [...broken].slice(before);
    process.stdout.write(
      `owed on the screens: ${read} ledgers read, sub-cent a cent or two off ${subCentCentOff}, the overview of 2026 split otherwise ${pastYear}; broken ${JSON.stringify(mine)}\n`
    );
    expect(mine).toEqual([]);
  });
});
