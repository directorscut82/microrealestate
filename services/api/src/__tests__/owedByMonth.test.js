/* eslint-env node, jest */
/**
 * F1 — what a month still owes is found by letting the money settle the OLDEST bill first,
 * on the whole ledger up to the current month (`owedByMonth`), not by subtracting from a
 * month's own bill the payment recorded on that very month.
 *
 * Rent 500 from September, today December. One payment of 1.500 on November: the ledger
 * and the «Ενοίκια» status read September and October as settled; the export, the
 * building's tile, «Επισκόπηση» and the tenant portal read each month as «its bill minus
 * the payment recorded ON it» and still showed them owed.
 *
 * The tenant api cannot import from this service and has no test runner: it carries its OWN
 * copy of the function (services/tenantapi/src/utils/owedbymonth.ts). Both copies are run
 * here through ONE file of ledgers, and the copy must contain the api's file character for
 * character, so the two cannot drift.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { owedByMonth } from '../managers/owedbymonth.js';
import { writeOffsAtTermination } from '../managers/writeoff.js';
import * as Portal from '../../../tenantapi/src/utils/owedbymonth.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LEDGERS = JSON.parse(
  fs.readFileSync(path.join(HERE, 'fixtures', 'owed-ledgers.json'), 'utf8')
);

const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const DEC = termOf(2026, 12);
const asObject = (map) => Object.fromEntries(map);
const sum = (map) =>
  Math.round([...map.values()].reduce((s, v) => s + v, 0) * 100) / 100;

// A ledger as the engine stores it: each month carries in what the month before left.
function chain({ start = [2026, 9], own, pay, carry = 0 }) {
  let balance = Math.round(carry * 100);
  return own.map((bill, i) => {
    const month = start[1] - 1 + i;
    const grand = Math.round(bill * 100) + balance;
    const payment = Math.round((pay[i] || 0) * 100);
    const row = {
      term: termOf(start[0] + Math.floor(month / 12), (month % 12) + 1),
      total: {
        grandTotal: grand / 100,
        balance: balance / 100,
        payment: payment / 100
      }
    };
    balance = grand - payment;
    return row;
  });
}

// The worked cases: rent 500 from September, today December.
const rent = (pay) => chain({ own: [500, 500, 500, 500], pay });
const WORKED = [
  ['S · 1.500 on November', [0, 0, 1500, 0], [0, 0, 0, 500]],
  ['C · 500 on each of September, October, November', [500, 500, 500, 0], [0, 0, 0, 500]],
  ['X · 2.000 on December', [0, 0, 0, 2000], [0, 0, 0, 0]],
  ['P · 1.000 on November', [0, 0, 1000, 0], [0, 0, 500, 500]],
  ['nothing paid', [0, 0, 0, 0], [500, 500, 500, 500]],
  ['700 on September (200 of it goes on to October)', [700, 0, 0, 0], [0, 300, 500, 500]]
];

describe.each([
  ['the api', owedByMonth],
  ['the tenant api', Portal.owedByMonth]
])('owedByMonth — %s', (_who, fn) => {
  describe('the worked cases (rent 500 from September, today December)', () => {
    it.each(WORKED)('%s', (_name, pay, owed) => {
      const answer = fn(rent(pay), DEC);
      expect(Object.values(asObject(answer))).toEqual(owed);
      expect([...answer.keys()]).toEqual([
        2026090100, 2026100100, 2026110100, 2026120100
      ]);
    });

    it('the debt of November and December, paid with 1.500 on January, today January', () => {
      const answer = fn(
        chain({ start: [2026, 11], own: [500, 500, 500], pay: [0, 0, 1500] }),
        termOf(2027, 1)
      );
      expect(asObject(answer)).toEqual({
        2026110100: 0,
        2026120100: 0,
        2027010100: 0
      });
    });
  });

  describe('a file of ledgers, the same for both copies', () => {
    it('holds at least thirty ledgers, the worked cases among them', () => {
      expect(LEDGERS.length).toBeGreaterThanOrEqual(30);
      const names = LEDGERS.map((l) => l.name).join('|');
      for (const k of ['S ·', 'C ·', 'X ·', 'P ·', 'nothing paid', '700 paid']) {
        expect(names).toContain(k);
      }
    });

    it.each(LEDGERS.map((l) => [l.name, l]))('%s', (_name, ledger) => {
      expect(asObject(fn(ledger.rents, ledger.nowTerm))).toEqual(
        ledger.expect
      );
    });
  });

  describe('hostile input', () => {
    it('answers nothing for no ledger, whatever it is', () => {
      for (const rents of [undefined, null, [], [null, undefined, 3, 'x']]) {
        expect(fn(rents, DEC).size).toBe(0);
      }
    });

    it('answers nothing when today is not a term', () => {
      for (const now of [undefined, null, NaN, 'x']) {
        expect(fn(rent([0, 0, 0, 0]), now).size).toBe(0);
      }
    });

    it('does not change the ledger it is given', () => {
      const rows = [rent([0, 0, 1500, 0])[3], ...rent([0, 0, 1500, 0]).slice(0, 3)];
      const before = JSON.stringify(rows);
      fn(rows, DEC);
      expect(JSON.stringify(rows)).toBe(before);
    });

    it('a month before the lease and a month at the lease are told apart by the term only', () => {
      const rows = rent([0, 0, 0, 0]);
      expect(fn(rows, termOf(2026, 8)).size).toBe(0);
      expect(asObject(fn(rows, termOf(2026, 9)))).toEqual({ 2026090100: 500 });
    });
  });
});

// A small seeded generator: the same ledgers on every run.
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const BILLS = [500, 500, 500, 725.5, 1240, 333.33, 0, -120, 99.99, 1000];
const PAYMENTS = [0, 0, 0, 500, 500, 250.25, 1000, 1500, 2000, 100, 725.5, 333.33];

function randomLedger(random, { chained }) {
  const n = 1 + Math.floor(random() * 14);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const own = Array.from({ length: n }, () => pick(BILLS));
  const pay = Array.from({ length: n }, () => (random() < 0.45 ? pick(PAYMENTS) : 0));
  if (chained) return chain({ start: [2025, 1 + Math.floor(random() * 12)], own, pay });
  // a ledger whose carried balances do not follow the month before
  return chain({ start: [2025, 1], own, pay }).map((row) => ({
    ...row,
    total: {
      ...row.total,
      balance: pick([0, 0, 250, -250, 1000]),
      grandTotal: Math.round((row.total.grandTotal + pick([0, 0, 40, -40])) * 100) / 100
    }
  }));
}

describe('owedByMonth — the two invariants, on random ledgers', () => {
  const RUNS = 600;

  it('a ledger that ends at today: the sum is what writing the debt off at termination takes', () => {
    const random = prng(20261205);
    let nonZero = 0;
    for (let i = 0; i < RUNS; i++) {
      const rents = randomLedger(random, { chained: i % 2 === 0 });
      const now = rents[rents.length - 1].term;
      const total = sum(owedByMonth(rents, now));
      expect(total).toBeCloseTo(writeOffsAtTermination(rents, now), 2);
      if (total > 0) nonZero++;
    }
    expect(nonZero).toBeGreaterThan(RUNS / 4);
  });

  it('a ledger whose carried balances follow: the sum is what the row at today still owes', () => {
    const random = prng(42);
    let nonZero = 0;
    for (let i = 0; i < RUNS; i++) {
      const rents = randomLedger(random, { chained: true });
      // today is any row; the rows after it are in the ledger and must not matter
      const at = Math.floor(random() * rents.length);
      const row = rents[at];
      const owedAtToday = Math.max(0, row.total.grandTotal - row.total.payment);
      const total = sum(owedByMonth(rents, row.term));
      expect(total).toBeCloseTo(owedAtToday, 2);
      if (total > 0) nonZero++;
    }
    expect(nonZero).toBeGreaterThan(RUNS / 4);
  });

  it('every month owes between nothing and its own bill, and the oldest is settled first', () => {
    const random = prng(7);
    for (let i = 0; i < RUNS; i++) {
      const rents = randomLedger(random, { chained: i % 2 === 0 });
      const now = rents[Math.floor(random() * rents.length)].term;
      const answer = owedByMonth(rents, now);
      const months = rents.filter((r) => r.term <= now);
      expect(answer.size).toBe(months.length);
      let moneyRanOut = false;
      for (const r of months) {
        const bill = Math.max(0, r.total.grandTotal - r.total.balance);
        const left = answer.get(r.term);
        expect(left).toBeGreaterThanOrEqual(0);
        expect(left).toBeLessThanOrEqual(bill + 0.005);
        expect(Math.round(left * 100) / 100).toBe(left);
        // once a month keeps some of its bill the money is gone: every later month keeps all of its own
        if (moneyRanOut) expect(left).toBeCloseTo(bill, 2);
        if (left > 0.005) moneyRanOut = true;
      }
    }
  });

  it('money recorded after today never lowers what is owed today', () => {
    const random = prng(99);
    for (let i = 0; i < RUNS; i++) {
      const rents = randomLedger(random, { chained: true });
      if (rents.length < 2) continue;
      const now = rents[0].term;
      const richer = rents.map((r, j) =>
        j === 0 ? r : { ...r, total: { ...r.total, payment: r.total.payment + 5000 } }
      );
      expect(asObject(owedByMonth(richer, now))).toEqual(
        asObject(owedByMonth(rents, now))
      );
    }
  });
});

describe('the tenant api\'s copy', () => {
  it('contains the api\'s file character for character', () => {
    const apiFile = fs.readFileSync(
      path.join(HERE, '..', 'managers', 'owedbymonth.ts'),
      'utf8'
    );
    const portalFile = fs.readFileSync(
      path.join(HERE, '..', '..', '..', 'tenantapi', 'src', 'utils', 'owedbymonth.ts'),
      'utf8'
    );
    expect(portalFile.startsWith(apiFile)).toBe(true);
  });

  it('imports nothing', () => {
    const portalFile = fs.readFileSync(
      path.join(HERE, '..', '..', '..', 'tenantapi', 'src', 'utils', 'owedbymonth.ts'),
      'utf8'
    );
    expect(portalFile).not.toMatch(/^\s*import\s/m);
    expect(portalFile).not.toMatch(/\brequire\(/);
  });
});

describe('the portal\'s status of a month', () => {
  const statuses = (pay, now = DEC) => {
    const rents = rent(pay);
    const left = Portal.owedByMonth(rents, now);
    return rents.map((r) => Portal.statusOf(r, left.get(r.term)));
  };

  it('S: September and October read paid once November took the whole catch-up', () => {
    expect(statuses([0, 0, 1500, 0])).toEqual(['paid', 'paid', 'paid', 'unpaid']);
  });

  it('C: each month paid on its own page reads paid', () => {
    expect(statuses([500, 500, 500, 0])).toEqual(['paid', 'paid', 'paid', 'unpaid']);
  });

  it('X: the express payment on the current month settles every month', () => {
    expect(statuses([0, 0, 0, 2000])).toEqual(['paid', 'paid', 'paid', 'paid']);
  });

  it('P: the month that keeps its whole bill is unpaid, the ones the money reached are paid', () => {
    expect(statuses([0, 0, 1000, 0])).toEqual(['paid', 'paid', 'unpaid', 'unpaid']);
  });

  it('a month that keeps part of its bill is partially paid', () => {
    expect(statuses([700, 0, 0, 0])).toEqual([
      'paid',
      'partially-paid',
      'unpaid',
      'unpaid'
    ]);
  });

  it('a month with nothing left is paid, and one cent left is not', () => {
    const bill = { term: 2026120100, total: { grandTotal: 500, balance: 0, payment: 0 } };
    expect(Portal.statusOf(bill, 0)).toBe('paid');
    expect(Portal.statusOf(bill, 0.005)).toBe('paid');
    expect(Portal.statusOf(bill, 0.01)).toBe('partially-paid');
    expect(Portal.statusOf(bill, 499.99)).toBe('partially-paid');
    expect(Portal.statusOf(bill, 500)).toBe('unpaid');
  });
});
