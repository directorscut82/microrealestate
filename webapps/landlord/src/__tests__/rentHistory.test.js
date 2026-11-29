import moment from 'moment';
import { priorBalanceBuckets, yearTotals } from '../utils/rentHistory';

// Every month of a tenant's ledger holds a RUNNING total: its own bill plus what the
// months before it left unpaid. Two places added those running totals to each other:
//   · the history window, the line under each year («Εισπραχθέντα … · Οφειλές …»);
//   · the rents page, the hover over «Προηγούμενο υπόλοιπο» (a line per earlier month).
// Rows below have the shape of `GET /rents/tenant/:id` (the history window) and of
// `GET /rents/:year/:month` (the hover: `balance` + `priorRents`), measured on the test
// organisation of the lab: `priorRents` is `[{ term, newBalance }]`, newBalance =
// payment − running total, only for months whose newBalance is not zero.

const round2 = (n) => Math.round(n * 100) / 100;
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;

// Consecutive calendar months from `year`/`month`, `count` of them.
const monthsFrom = (year, month, count) =>
  Array.from({ length: count }, (_, i) => {
    const m0 = month - 1 + i;
    return { year: year + Math.floor(m0 / 12), month: (m0 % 12) + 1 };
  });

// A ledger the way the server writes it (businesslogic/tasks/5_balance.ts): a month
// carries in what the month before it left unpaid.
//   months: [{ year, month, own, paid }]
function ledger(months) {
  const rows = [];
  let carried = 0;
  months.forEach(({ year, month, own, paid = 0 }) => {
    const totalAmount = round2(own + carried);
    rows.push({
      term: termOf(year, month),
      year,
      month,
      balance: carried,
      totalAmount,
      totalToPay: totalAmount,
      totalWithoutBalanceAmount: own,
      payment: paid,
      payments: paid ? [{ amount: paid }] : [],
      newBalance: paid - totalAmount,
      own
    });
    carried = round2(totalAmount - paid);
  });
  return rows;
}

// What rentmanager.ts sends with the row at `index`: the 24 months before it, those
// whose newBalance is not zero.
function priorRentsOf(rows, index) {
  return rows
    .slice(0, index)
    .slice(-24)
    .map((r) => ({ term: r.term, newBalance: r.payment - r.totalAmount }))
    .filter((r) => Math.abs(r.newBalance) >= 0.005);
}

const unpaid = (year, month, count, own = 500) =>
  monthsFrom(year, month, count).map((m) => ({ ...m, own }));

const NOV_2026 = 2026110100;
const amountsOf = (buckets) => buckets.map((b) => b.amount);
const sumOf = (buckets) => round2(buckets.reduce((s, b) => s + b.amount, 0));

describe('the line under a year of the history window', () => {
  it('four unpaid months of 500 owe 2.000, not 500 + 1.000 + 1.500 + 2.000', () => {
    const rows = ledger(unpaid(2026, 8, 4));
    expect(rows.map((r) => r.totalAmount)).toEqual([500, 1000, 1500, 2000]);
    expect(yearTotals(rows, '2026', NOV_2026)).toEqual({
      future: false,
      collected: 0,
      owed: 2000
    });
  });

  it('700 paid in September: 1.300 owed, 700 collected', () => {
    const rows = ledger([
      { year: 2026, month: 8, own: 500 },
      { year: 2026, month: 9, own: 500, paid: 700 },
      { year: 2026, month: 10, own: 500 },
      { year: 2026, month: 11, own: 500 }
    ]);
    expect(yearTotals(rows, 2026, NOV_2026)).toEqual({
      future: false,
      collected: 700,
      owed: 1300
    });
  });

  it('a year paid in full owes nothing and has collected what was paid', () => {
    const rows = ledger(unpaid(2026, 8, 4).map((m) => ({ ...m, paid: 500 })));
    expect(yearTotals(rows, '2026', NOV_2026)).toEqual({
      future: false,
      collected: 2000,
      owed: 0
    });
  });

  it('a credit (paid ahead) owes 0 and the payments count in full', () => {
    const rows = ledger(
      unpaid(2026, 8, 4).map((m, i) => ({ ...m, paid: i === 0 ? 2500 : 0 }))
    );
    // 2.500 paid on Aug 500 leaves a credit of 2.000 that the three months after it use
    expect(rows.map((r) => r.totalAmount)).toEqual([500, -1500, -1000, -500]);
    expect(yearTotals(rows, '2026', NOV_2026)).toEqual({
      future: false,
      collected: 2500,
      owed: 0
    });
  });

  it('a month paid in advance beyond its running total is collected in full', () => {
    const rows = ledger([
      { year: 2026, month: 10, own: 500, paid: 500 },
      { year: 2026, month: 11, own: 500, paid: 1200 }
    ]);
    // Nov's running total is 500 and 1.200 was paid on it
    expect(yearTotals(rows, '2026', NOV_2026).collected).toBe(1700);
  });

  it('the last month that has come is the greatest term, not the last element', () => {
    const rows = ledger(unpaid(2026, 8, 4));
    const [aug, sep, oct, nov] = rows;
    for (const order of [
      [nov, aug, oct, sep],
      [sep, nov, aug, oct],
      [oct, sep, aug, nov]
    ]) {
      expect(yearTotals(order, '2026', NOV_2026).owed).toBe(2000);
    }
  });

  it('months of the running year still to come are no debt; a payment on them is collected', () => {
    const rows = ledger([
      ...unpaid(2026, 8, 4),
      { year: 2026, month: 12, own: 500, paid: 200 }
    ]);
    expect(rows[4].totalAmount).toBe(2500);
    expect(yearTotals(rows, '2026', NOV_2026)).toEqual({
      future: false,
      collected: 200,
      owed: 2000
    });
    // …and with nothing recorded on it, a month to come adds nothing at all
    expect(yearTotals(ledger(unpaid(2026, 8, 5)), '2026', NOV_2026)).toEqual({
      future: false,
      collected: 0,
      owed: 2000
    });
  });

  it('a year with no month that has come owes nothing', () => {
    const rows = ledger([{ year: 2026, month: 12, own: 500 }]);
    expect(yearTotals(rows, '2026', NOV_2026)).toEqual({
      future: false,
      collected: 0,
      owed: 0
    });
  });

  it('a past year closed with what its last month left: the year before the running one', () => {
    const rows = ledger(unpaid(2025, 10, 6)); // Oct 2025 … Mar 2026
    expect(yearTotals(rows, '2025', NOV_2026)).toEqual({
      future: false,
      collected: 0,
      owed: 1500
    });
    expect(yearTotals(rows, '2026', NOV_2026)).toEqual({
      future: false,
      collected: 0,
      owed: 3000
    });
  });

  it('a future year has no figures; a year with no rows has nothing', () => {
    const rows = ledger([
      ...unpaid(2026, 8, 4),
      { year: 2027, month: 1, own: 500 }
    ]);
    expect(yearTotals(rows, '2027', NOV_2026)).toEqual({ future: true });
    expect(yearTotals(rows, '2025', NOV_2026)).toBeNull();
    expect(yearTotals([], '2026', NOV_2026)).toBeNull();
    expect(yearTotals(undefined, '2026', NOV_2026)).toBeNull();
  });

  it('amounts that are not finite numbers count as 0; a negative payment collects nothing', () => {
    const rows = [
      { term: 2026090100, totalAmount: 500, payment: null },
      { term: 2026100100, totalAmount: '', payment: 'abc' },
      { term: 2026110100, totalAmount: 'abc', payment: undefined }
    ];
    expect(yearTotals(rows, '2026', NOV_2026)).toEqual({
      future: false,
      collected: 0,
      owed: 0
    });
    expect(
      yearTotals(
        [
          { term: 2026100100, totalAmount: 500, payment: -50 },
          { term: 2026110100, totalAmount: Infinity, payment: NaN }
        ],
        '2026',
        NOV_2026
      )
    ).toEqual({ future: false, collected: 0, owed: 0 });
    // text that holds a figure is that figure, as Number(x) || 0 has always read it
    expect(
      yearTotals(
        [{ term: 2026110100, totalAmount: '500', payment: '200' }],
        '2026',
        NOV_2026
      )
    ).toEqual({ future: false, collected: 200, owed: 300 });
  });
});

describe('the hover over «Προηγούμενο υπόλοιπο»', () => {
  const hover = (rows, index) =>
    priorBalanceBuckets(priorRentsOf(rows, index), rows[index].balance);

  it('three unpaid months: 500 / 500 / 500 under a carried 1.500, not 500 / 1.000 / 1.500', () => {
    const rows = ledger(unpaid(2026, 8, 4));
    const priors = priorRentsOf(rows, 3);
    expect(priors.map((p) => p.newBalance)).toEqual([-500, -1000, -1500]);
    const buckets = priorBalanceBuckets(priors, rows[3].balance);
    expect(buckets.map((b) => b.label)).toEqual([
      'Aug 2026',
      'Sep 2026',
      'Oct 2026'
    ]);
    expect(amountsOf(buckets)).toEqual([500, 500, 500]);
    expect(sumOf(buckets)).toBe(rows[3].balance);
    expect(rows[3].balance).toBe(1500);
  });

  it('a part payment in the middle takes off what it paid: 500 / −300 under a carried 200', () => {
    const rows = ledger([
      { year: 2026, month: 8, own: 500 },
      { year: 2026, month: 9, own: 500, paid: 800 },
      { year: 2026, month: 10, own: 0 }
    ]);
    expect(rows[2].balance).toBe(200);
    const buckets = hover(rows, 2);
    expect(amountsOf(buckets)).toEqual([500, -300]);
    expect(sumOf(buckets)).toBe(200);
  });

  it('a month that ended at zero is absent from the list: only the months after it explain the carry', () => {
    const rows = ledger([
      { year: 2026, month: 8, own: 500 },
      { year: 2026, month: 9, own: 500, paid: 1000 }, // settles Aug and itself
      { year: 2026, month: 10, own: 500 },
      { year: 2026, month: 11, own: 500 }
    ]);
    expect(priorRentsOf(rows, 3).map((p) => p.term)).toEqual([
      2026080100, 2026100100
    ]);
    const buckets = hover(rows, 3);
    expect(buckets.map((b) => b.label)).toEqual(['Oct 2026']);
    expect(amountsOf(buckets)).toEqual([500]);
    expect(rows[3].balance).toBe(500);
  });

  it('a gap across a new year is no gap: December then January are consecutive', () => {
    const rows = ledger(unpaid(2026, 11, 4)); // Nov, Dec, Jan, Feb
    const buckets = hover(rows, 3);
    expect(buckets.map((b) => b.label)).toEqual([
      'Nov 2026',
      'Dec 2026',
      'Jan 2027'
    ]);
    expect(amountsOf(buckets)).toEqual([500, 500, 500]);
  });

  it('five months: two groups of three and two, each the sum of what its months added', () => {
    const rows = ledger(unpaid(2026, 7, 6)); // Jul … Dec, the row is Dec
    const buckets = hover(rows, 5);
    expect(buckets.map((b) => b.label)).toEqual([
      'Jul 2026 – Sep 2026',
      'Oct 2026 – Nov 2026'
    ]);
    expect(amountsOf(buckets)).toEqual([1500, 1000]);
    expect(sumOf(buckets)).toBe(rows[5].balance);
  });

  it('more than twelve months: groups of six', () => {
    const rows = ledger(unpaid(2025, 9, 15)); // Sep 2025 … Nov 2026; the row is Nov 2026
    const buckets = hover(rows, 14);
    expect(priorRentsOf(rows, 14)).toHaveLength(14);
    expect(buckets.map((b) => b.label)).toEqual([
      'Sep 2025 – Feb 2026',
      'Mar 2026 – Aug 2026',
      'Sep 2026 – Oct 2026'
    ]);
    expect(amountsOf(buckets)).toEqual([3000, 3000, 1000]);
    expect(sumOf(buckets)).toBe(rows[14].balance);
  });

  it('a last group of one month is labelled with that month alone', () => {
    const rows = ledger(unpaid(2025, 10, 14)); // Oct 2025 … Nov 2026; the row is Nov 2026
    const buckets = hover(rows, 13);
    expect(priorRentsOf(rows, 13)).toHaveLength(13);
    expect(buckets.map((b) => b.label)).toEqual([
      'Oct 2025 – Mar 2026',
      'Apr 2026 – Sep 2026',
      'Oct 2026'
    ]);
    expect(amountsOf(buckets)).toEqual([3000, 3000, 500]);
  });

  it('a list in no order is the same list in order', () => {
    const rows = ledger(unpaid(2026, 7, 6));
    const priors = priorRentsOf(rows, 5);
    const sorted = priorBalanceBuckets(priors, rows[5].balance);
    expect(sorted).not.toBeNull();
    for (const shuffled of [
      [...priors].reverse(),
      [priors[3], priors[0], priors[4], priors[2], priors[1]]
    ]) {
      expect(priorBalanceBuckets(shuffled, rows[5].balance)).toEqual(sorted);
    }
    const three = priorRentsOf(ledger(unpaid(2026, 8, 4)), 3);
    expect(
      amountsOf(priorBalanceBuckets([three[2], three[0], three[1]], 1500))
    ).toEqual([500, 500, 500]);
  });

  it('lines that cannot add up to the carried figure are not shown: the total alone', () => {
    const rows = ledger(unpaid(2026, 8, 4));
    const priors = priorRentsOf(rows, 3);
    // the ledger carries 1.700, the months explain 1.500
    expect(priorBalanceBuckets(priors, 1700)).toBeNull();
    // the carry is zero, the months say 1.500
    expect(priorBalanceBuckets(priors, 0)).toBeNull();
    // the list ends before the month right before the row (Oct is missing)
    expect(priorBalanceBuckets(priors.slice(0, 2), 1500)).toBeNull();
  });

  it('24 entries that do not explain the balance: the total alone', () => {
    const rows = ledger(unpaid(2024, 11, 25)); // Nov 2024 … Nov 2026
    const priors = priorRentsOf(rows, 24);
    expect(priors).toHaveLength(24);
    expect(priorBalanceBuckets(priors, rows[24].balance + 300)).toBeNull();
  });

  it('thirty unpaid months, as the server sends them (the last 24): the total alone, not a first line of 3.500', () => {
    const rows = ledger(unpaid(2024, 6, 31)); // Jun 2024 … Dec 2026
    const priors = priorRentsOf(rows, 30);
    expect(priors).toHaveLength(24);
    expect(priors[0].newBalance).toBe(-3500);
    expect(rows[30].balance).toBe(15000);
    expect(priorBalanceBuckets(priors, rows[30].balance)).toBeNull();
  });

  it('24 entries with a gap inside: lines for the months after the gap, adding up to the carry', () => {
    const rows = ledger([
      ...unpaid(2025, 1, 10), // Jan … Oct 2025, unpaid
      { year: 2025, month: 11, own: 500, paid: 5500 }, // settles all ten and itself
      ...unpaid(2025, 12, 15) // Dec 2025 … Feb 2027, unpaid; the row is the last, Feb 2027
    ]);
    expect(rows[25].term).toBe(2027020100);
    expect(rows[25].balance).toBe(7000);
    // not a list the server sends (it cuts at 24 MONTHS, so a gap leaves fewer than 24
    // entries): the browser must still read it right
    const priors = rows
      .slice(0, 25)
      .map((r) => ({ term: r.term, newBalance: r.payment - r.totalAmount }))
      .filter((r) => Math.abs(r.newBalance) >= 0.005);
    expect(priors).toHaveLength(24);
    const buckets = priorBalanceBuckets(priors, rows[25].balance);
    expect(buckets).not.toBeNull();
    expect(buckets.map((b) => b.label)).toEqual([
      'Dec 2025 – May 2026',
      'Jun 2026 – Nov 2026',
      'Dec 2026 – Jan 2027'
    ]);
    expect(amountsOf(buckets)).toEqual([3000, 3000, 1000]);
    expect(sumOf(buckets)).toBe(7000);
  });

  it('23 consecutive entries starting at the first: complete, so lines', () => {
    const rows = ledger(unpaid(2025, 1, 24)); // Jan 2025 … Dec 2026; the row is Dec 2026
    const priors = priorRentsOf(rows, 23);
    expect(priors).toHaveLength(23);
    const buckets = priorBalanceBuckets(priors, rows[23].balance);
    expect(amountsOf(buckets)).toEqual([3000, 3000, 3000, 2500]);
    expect(sumOf(buckets)).toBe(rows[23].balance);
  });

  it('a month that added nothing reads 0, never -0 (it would print «-0,00 €»)', () => {
    // 0.1 + 0.2 and 0.3: the same debt, 5e-17 apart
    const buckets = priorBalanceBuckets(
      [
        { term: 2026080100, newBalance: -(0.1 + 0.2) },
        { term: 2026090100, newBalance: -0.3 }
      ],
      0.3
    );
    expect(amountsOf(buckets)).toEqual([0.3, 0]);
  });

  it('no months at all: nothing to list, whatever the carry', () => {
    expect(priorBalanceBuckets([], 0)).toBeNull();
    expect(priorBalanceBuckets([], 300)).toBeNull();
    expect(priorBalanceBuckets(undefined, 300)).toBeNull();
  });

  it('labels are what the hover has always printed', () => {
    moment.locale('en');
    const rows = ledger(unpaid(2026, 8, 4));
    const [first] = hover(rows, 3);
    expect(first.key).toBe('2026080100');
    expect(first.label).toBe('Aug 2026');
  });
});

// ── random ledgers ─────────────────────────────────────────────────────────────

function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A ledger of 2–30 months with random bills and random payments (none, in full, in
// part, just the month's bill, more than is due).
function randomLedger(rand) {
  const count = 2 + Math.floor(rand() * 29);
  const bills = [0, 300, 450, 500, 700, 925.5, 1200];
  const payOften = rand();
  const months = monthsFrom(
    2024 + Math.floor(rand() * 2),
    1 + Math.floor(rand() * 12),
    count
  );
  let carried = 0;
  const filled = months.map(({ year, month }) => {
    const own = bills[Math.floor(rand() * bills.length)];
    const due = round2(own + carried);
    const pick = rand();
    let paid = 0;
    if (pick < payOften * 0.8) {
      const kind = rand();
      if (kind < 0.3) paid = Math.max(0, due);
      else if (kind < 0.6) paid = round2(Math.max(0, due) * rand());
      else if (kind < 0.85) paid = own;
      else paid = round2(Math.max(0, due) + rand() * 300);
    }
    carried = round2(due - paid);
    return { year, month, own, paid };
  });
  return ledger(filled);
}

describe('random ledgers: the lines add up to the carry, the year to the debt of today', () => {
  const RUNS = 600;
  const seen = { lines: 0, groupsOfSix: 0, gapped: 0, cut: 0, settledCarry: 0 };

  // What month `index` really added to the debt, run by run — the ledger's own
  // figures, with no telescoping: bill − paid.
  function oracle(rows, index) {
    const window = rows.slice(Math.max(0, index - 24), index);
    const run = [];
    for (let i = window.length - 1; i >= 0; i--) {
      const left = round2(window[i].totalAmount - window[i].payment);
      if (Math.abs(left) < 0.005) break;
      run.unshift(window[i]);
    }
    return { run, cut: run.length === 24 };
  }

  it(`holds on ${RUNS} ledgers`, () => {
    const rand = random(20261129);
    for (let n = 0; n < RUNS; n++) {
      const rows = randomLedger(rand);
      for (let index = 1; index < rows.length; index++) {
        const row = rows[index];
        const buckets = priorBalanceBuckets(
          priorRentsOf(rows, index),
          row.balance
        );
        const { run, cut } = oracle(rows, index);
        const what = `ledger ${n}, month ${index}`;

        if (buckets) {
          seen.lines++;
          expect([
            what,
            Math.abs(sumOf(buckets) - row.balance) < 0.005
          ]).toEqual([what, true]);
        }
        if (cut) {
          seen.cut++;
          expect([what, buckets]).toEqual([what, null]);
          continue;
        }
        if (run.length === 0) {
          expect([what, buckets]).toEqual([what, null]);
          if (row.balance === 0) seen.settledCarry++;
          continue;
        }
        // a complete list always explains the carry
        expect([what, buckets === null]).toEqual([what, false]);
        if (run.length < index) seen.gapped++;
        const added = run.map((r) => round2(r.own - r.payment));
        const chunk = run.length <= 3 ? 1 : run.length <= 12 ? 3 : 6;
        if (chunk === 6) seen.groupsOfSix++;
        const expected = [];
        for (let i = 0; i < added.length; i += chunk) {
          expected.push(
            round2(added.slice(i, i + chunk).reduce((s, a) => s + a, 0))
          );
        }
        // what each month (or group) added to the debt, by the ledger's own figures
        expect([what, amountsOf(buckets)]).toEqual([what, expected]);
      }
    }
    // the generator really reaches the cases this test is about
    expect(seen.lines).toBeGreaterThan(1000);
    expect(seen.groupsOfSix).toBeGreaterThan(20);
    expect(seen.gapped).toBeGreaterThan(200);
    expect(seen.cut).toBeGreaterThan(5);
    expect(seen.settledCarry).toBeGreaterThan(100);
  });

  it(`the year's debt is what its last month that has come leaves unpaid, on ${RUNS} ledgers`, () => {
    const rand = random(29112026);
    let checked = 0;
    for (let n = 0; n < RUNS; n++) {
      const rows = randomLedger(rand);
      const nowIndex = Math.floor(rand() * rows.length);
      const currentTerm = rows[nowIndex].term;
      const shuffled = [...rows].sort(() => rand() - 0.5);
      const years = [...new Set(rows.map((r) => r.year))];
      for (const year of years) {
        const totals = yearTotals(shuffled, String(year), currentTerm);
        const inYear = rows.filter((r) => r.year === year);
        if (Number(`${year}010100`) > currentTerm) {
          expect(totals).toEqual({ future: true });
          continue;
        }
        const come = inYear.filter((r) => r.term <= currentTerm);
        const last = come[come.length - 1];
        const owed = last
          ? Math.max(0, round2(last.totalAmount - last.payment))
          : 0;
        const collected = round2(inYear.reduce((s, r) => s + r.payment, 0));
        const what = `ledger ${n}, ${year}`;
        expect([what, totals.future]).toEqual([what, false]);
        expect([what, round2(totals.owed), round2(totals.collected)]).toEqual([
          what,
          owed,
          collected
        ]);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(600);
  });
});
