/* eslint-env node, jest */
/**
 * Order IYC — a month's bar on the dashboard chart says how much of THAT month's own rent is paid
 * by now, whenever the money came, the oldest unpaid month first (as «Ενοίκια», the building's bar
 * and the overview count it).
 *
 * Through `_computeRevenues`. The answer GAINS fields and loses none: per tenant row
 * `incomeBilled` (the row's own bill without the κοινόχρηστα) and `incomeSettled` (what of it is
 * paid by now); per month `incomeBilled`, `incomeSettled`, `incomeLeft` — the sums of its rows.
 * The money RECORDED on a month stays in `paid` / `incomePaid` (the tile and the cash flow read it).
 *
 * The ledgers are built as the engine stores them: each month carries in what the month before left
 * (`balance`; negative = credit), `grandTotal` is the month's own bill plus that carry, `payment`
 * is the money recorded on it. Rent 300 unless a case says otherwise.
 */
import moment from 'moment';
import { _computeRevenues } from '../managers/dashboardmanager.js';
import { incomeParts } from '../managers/incomeparts.js';
import { owedByMonth } from '../managers/owedbymonth.js';

const termOf = (y, m) => y * 1000000 + m * 10000 + 100;
const two = (n) => String(n).padStart(2, '0');
const round2 = (n) => Math.round(n * 100) / 100;
const inCents = (n) => Math.round(n * 100);

function ledgerOf(months) {
  let balance = 0;
  return months.map(
    ({
      y = 2026,
      m,
      rent = 300,
      charges = 0,
      building = [],
      repairs = [],
      vat = 0,
      extra = 0,
      discount = 0,
      pays = []
    }) => {
      const payments = pays.map((p) => ({
        date: `15/${two(m)}/${y}`,
        type: 'transfer',
        ...p
      }));
      const paid = round2(payments.reduce((s, p) => s + p.amount, 0));
      const bill = round2(
        rent +
          charges +
          building.reduce((s, a) => s + a, 0) +
          repairs.reduce((s, a) => s + a, 0) +
          vat +
          extra -
          discount
      );
      const row = {
        term: termOf(y, m),
        preTaxAmounts: [{ amount: rent }],
        charges: charges ? [{ amount: charges }] : [],
        buildingCharges: [
          ...building.map((amount, i) => ({
            amount,
            type: i % 2 ? 'cleaning' : 'insurance',
            description: `ΔΟΚΙΜΗ ${i}`
          })),
          ...repairs.map((amount) => ({
            amount,
            type: 'repair',
            description: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ'
          }))
        ],
        vats: vat ? [{ amount: vat }] : [],
        debts: extra ? [{ amount: extra }] : [],
        payments,
        total: {
          preTaxAmount: rent,
          grandTotal: round2(bill + balance),
          balance,
          vat,
          payment: paid
        }
      };
      balance = round2(bill + balance - paid);
      return row;
    }
  );
}

const tenantOf = (name, rents) => ({ _id: name, name, rents, ledger: rents });

// The chart as the dashboard asks for it: the year of `now` unless a case needs another span.
function chartOf(tenants, now, { from, to } = {}) {
  const at = moment.utc(now);
  return _computeRevenues(
    tenants,
    moment.utc(from ?? `${at.year()}-01-01`),
    moment.utc(to ?? `${at.year()}-12-31`),
    at
  );
}
const monthOf = (answer, y, m) =>
  answer.find((x) => x.month === `${two(m)}${y}`);
const rowOf = (month, name) => month.tenants.find((t) => t.name === name);
// [billed, settled, left] of a month, [billed, settled] of a row
const barOf = (month) => [
  month.incomeBilled,
  month.incomeSettled,
  month.incomeLeft
];
const rowBarOf = (row) => [row.incomeBilled, row.incomeSettled];

const NAMING_BUILDING = (amount) => [
  { category: 'buildingCharge', lineKey: 'building:0', amount }
];
const BEFORE = (amount) => [{ category: 'previousBalance', amount }];

// November and December unpaid, then 300 recorded on December: it pays November, the oldest month.
const lateRent = (extra = {}, pays) =>
  ledgerOf([
    { m: 11, ...extra },
    { m: 12, pays: pays ?? [{ amount: 300 }], ...extra }
  ]);

describe('a month’s bar: how much of THAT month’s rent is paid by now', () => {
  it('a payment recorded on December pays November, the oldest month: November 300 of 300, December 0 of 300', () => {
    const answer = chartOf([tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', lateRent())], '2026-12-19');
    const nov = monthOf(answer, 2026, 11);
    const dec = monthOf(answer, 2026, 12);
    expect(barOf(nov)).toEqual([300, 300, 0]);
    expect(barOf(dec)).toEqual([300, 0, 300]);
    expect(rowBarOf(rowOf(nov, 'ΔΟΚΙΜΗ ΑΛΦΑ'))).toEqual([300, 300]);
    expect(rowBarOf(rowOf(dec, 'ΔΟΚΙΜΗ ΑΛΦΑ'))).toEqual([300, 0]);
  });

  it('the same when the payment is a «previousBalance» entry (the window’s «Πριν»)', () => {
    const rents = lateRent({}, [{ amount: 300, allocation: BEFORE(300) }]);
    const answer = chartOf([tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', rents)], '2026-12-19');
    expect(barOf(monthOf(answer, 2026, 11))).toEqual([300, 300, 0]);
    expect(barOf(monthOf(answer, 2026, 12))).toEqual([300, 0, 300]);
  });

  it('with κοινόχρηστα 60 on both months the figures are the same: the rent only', () => {
    const rents = lateRent({ building: [60] });
    const answer = chartOf([tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', rents)], '2026-12-19');
    expect(barOf(monthOf(answer, 2026, 11))).toEqual([300, 300, 0]);
    expect(barOf(monthOf(answer, 2026, 12))).toEqual([300, 0, 300]);
    // the 60 of November's bill is not on any bar: still owed, as κοινόχρηστα
    expect(rents[0].total.grandTotal).toBe(360);
  });

  it('a repair share the tenant pays is a building line too: on no bar', () => {
    const rents = lateRent({ building: [60], repairs: [40] });
    const answer = chartOf([tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', rents)], '2026-12-19');
    expect(barOf(monthOf(answer, 2026, 11))).toEqual([300, 300, 0]);
    expect(barOf(monthOf(answer, 2026, 12))).toEqual([300, 0, 300]);
    expect(rents[0].total.grandTotal).toBe(400);
  });

  it('300 more recorded in January 2027 (the clock moved): December 300 of 300, January 0 of 300', () => {
    const rents = ledgerOf([
      { m: 11 },
      { m: 12, pays: [{ amount: 300 }] },
      { y: 2027, m: 1, pays: [{ amount: 300 }] }
    ]);
    const span = { from: '2026-11-01', to: '2027-01-31' };
    const answer = chartOf(
      [tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', rents)],
      '2027-01-15',
      span
    );
    expect(barOf(monthOf(answer, 2026, 11))).toEqual([300, 300, 0]);
    expect(barOf(monthOf(answer, 2026, 12))).toEqual([300, 300, 0]);
    expect(barOf(monthOf(answer, 2027, 1))).toEqual([300, 0, 300]);
  });

  it('…the year of January as the dashboard draws it: «Ενοίκια 2027» holds January only, 0 of 300', () => {
    const rents = ledgerOf([
      { y: 2026, m: 11 },
      { y: 2026, m: 12, pays: [{ amount: 300 }] },
      { y: 2027, m: 1, pays: [{ amount: 300 }] }
    ]);
    const answer = chartOf([tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', rents)], '2027-01-15');
    expect(answer.map((x) => x.month.slice(2))).toEqual(Array(12).fill('2027'));
    expect(barOf(monthOf(answer, 2027, 1))).toEqual([300, 0, 300]);
    expect(barOf(monthOf(answer, 2027, 2))).toEqual([0, 0, 0]);
  });

  it('January 2027 with κοινόχρηστα 60: the second 300 pays November’s 60 first, then 240 of December’s rent', () => {
    const rents = ledgerOf([
      { m: 11, building: [60] },
      { m: 12, building: [60], pays: [{ amount: 300 }] },
      { y: 2027, m: 1, building: [60], pays: [{ amount: 300 }] }
    ]);
    const span = { from: '2026-11-01', to: '2027-01-31' };
    const answer = chartOf(
      [tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', rents)],
      '2027-01-15',
      span
    );
    expect(barOf(monthOf(answer, 2026, 11))).toEqual([300, 300, 0]);
    expect(barOf(monthOf(answer, 2026, 12))).toEqual([300, 240, 60]);
    expect(barOf(monthOf(answer, 2027, 1))).toEqual([300, 0, 300]);
  });

  it('a part payment: 100 of 300 on November is 100 settled, 200 left; December stays 0 of 300', () => {
    const rents = ledgerOf([{ m: 11, pays: [{ amount: 100 }] }, { m: 12 }]);
    const answer = chartOf([tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', rents)], '2026-12-19');
    expect(barOf(monthOf(answer, 2026, 11))).toEqual([300, 100, 200]);
    expect(barOf(monthOf(answer, 2026, 12))).toEqual([300, 0, 300]);
    expect(rowBarOf(rowOf(monthOf(answer, 2026, 11), 'ΔΟΚΙΜΗ ΑΛΦΑ'))).toEqual([
      300, 100
    ]);
  });

  it('an overpayment: 400 on 300, then 200 on the next 300 — both months read 300 of 300', () => {
    const rents = ledgerOf([
      { m: 11, pays: [{ amount: 400 }] },
      { m: 12, pays: [{ amount: 200 }] }
    ]);
    const answer = chartOf([tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', rents)], '2026-12-19');
    expect(barOf(monthOf(answer, 2026, 11))).toEqual([300, 300, 0]);
    expect(barOf(monthOf(answer, 2026, 12))).toEqual([300, 300, 0]);
  });

  it('a credit with no later month to pay yet is on no bar: no bar is longer than its month’s rent', () => {
    const one = ledgerOf([{ m: 12, pays: [{ amount: 500 }] }]);
    const a = chartOf([tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', one)], '2026-12-19');
    expect(barOf(monthOf(a, 2026, 12))).toEqual([300, 300, 0]);
    // a payment of 1000 on December: November and December are paid, 400 of it is on no bar
    const two2 = ledgerOf([{ m: 11 }, { m: 12, pays: [{ amount: 1000 }] }]);
    const b = chartOf([tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', two2)], '2026-12-19');
    expect(barOf(monthOf(b, 2026, 11))).toEqual([300, 300, 0]);
    expect(barOf(monthOf(b, 2026, 12))).toEqual([300, 300, 0]);
  });

  it('a month covered by an earlier overpayment reads paid, rent of rent', () => {
    // 700 on November (rent 300): 400 of credit pays December, and 100 of January's
    const rents = ledgerOf([
      { m: 11, pays: [{ amount: 700 }] },
      { m: 12 },
      { y: 2027, m: 1 }
    ]);
    const span = { from: '2026-11-01', to: '2027-01-31' };
    const answer = chartOf(
      [tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', rents)],
      '2027-01-15',
      span
    );
    expect(barOf(monthOf(answer, 2026, 12))).toEqual([300, 300, 0]);
    expect(barOf(monthOf(answer, 2027, 1))).toEqual([300, 100, 200]);
  });

  it('a payment that NAMES the lines of December while November is unpaid pays December’s lines: November 0 of 300, December 300 of 300', () => {
    const rents = ledgerOf([
      { m: 11, building: [60] },
      {
        m: 12,
        building: [60],
        pays: [
          {
            amount: 360,
            allocation: [
              { category: 'rent', amount: 300 },
              ...NAMING_BUILDING(60)
            ]
          }
        ]
      }
    ]);
    const answer = chartOf([tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', rents)], '2026-12-19');
    const nov = monthOf(answer, 2026, 11);
    const dec = monthOf(answer, 2026, 12);
    expect(barOf(nov)).toEqual([300, 0, 300]);
    expect(barOf(dec)).toEqual([300, 300, 0]);
    // each bar holds within its own rent (must-hold 2) and all of it together equals what the
    // debt screens add up: the oldest bill is owed 0 there, the newest 360 (of which 60 κοινόχρηστα),
    // 300 of rent in all
    const parts = incomeParts(rents, termOf(2026, 12));
    const owed = owedByMonth(rents, termOf(2026, 12));
    const debtRent = parts.reduce(
      (s, p) => s + (owed.get(p.term) - p.owedPassThrough),
      0
    );
    expect(round2(debtRent)).toBe(nov.incomeLeft + dec.incomeLeft);
  });

  it('two tenants: a month’s three figures are the sums of its rows', () => {
    const a = tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', lateRent({ building: [60] }));
    const b = tenantOf(
      'ΔΟΚΙΜΗ ΒΗΤΑ',
      ledgerOf([
        { m: 11, rent: 500, pays: [{ amount: 200 }] },
        { m: 12, rent: 500, pays: [{ amount: 100 }] }
      ])
    );
    const answer = chartOf([a, b], '2026-12-19');
    const nov = monthOf(answer, 2026, 11);
    const dec = monthOf(answer, 2026, 12);
    expect(rowBarOf(rowOf(nov, 'ΔΟΚΙΜΗ ΒΗΤΑ'))).toEqual([500, 300]);
    expect(rowBarOf(rowOf(dec, 'ΔΟΚΙΜΗ ΒΗΤΑ'))).toEqual([500, 0]);
    expect(barOf(nov)).toEqual([800, 600, 200]);
    expect(barOf(dec)).toEqual([800, 0, 800]);
    for (const month of [nov, dec]) {
      const sum = (pick) =>
        round2(month.tenants.reduce((s, t) => s + pick(t), 0));
      expect(month.incomeBilled).toBe(sum((t) => t.incomeBilled));
      expect(month.incomeSettled).toBe(sum((t) => t.incomeSettled));
      expect(month.incomeLeft).toBe(
        sum((t) => round2(t.incomeBilled - t.incomeSettled))
      );
    }
  });
});

describe('the answer keeps every figure it had', () => {
  // The numbers `nas` gives for these ledgers, before the change: the fields the tile, the cash flow
  // and the month card read stay as they were.
  const oldFigures = (month) => ({
    paid: month.paid,
    notPaid: month.notPaid,
    incomePaid: month.incomePaid,
    incomeNotPaid: month.incomeNotPaid,
    tenants: month.tenants.map((t) => ({
      name: t.name,
      paid: t.paid,
      due: t.due,
      incomePaid: t.incomePaid,
      incomeDue: t.incomeDue
    }))
  });
  const ofTenant = (rents) => [tenantOf('ΔΟΚΙΜΗ ΑΛΦΑ', rents)];

  it('the late payment: the money stays on the month it was recorded on', () => {
    const answer = chartOf(ofTenant(lateRent()), '2026-12-19');
    expect(oldFigures(monthOf(answer, 2026, 11))).toEqual({
      paid: 0,
      notPaid: 300,
      incomePaid: 0,
      incomeNotPaid: 300,
      tenants: [
        {
          name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
          paid: 0,
          due: 300,
          incomePaid: 0,
          incomeDue: 300
        }
      ]
    });
    expect(oldFigures(monthOf(answer, 2026, 12))).toEqual({
      paid: 300,
      notPaid: 0,
      incomePaid: 300,
      incomeNotPaid: 0,
      tenants: [
        {
          name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
          paid: 300,
          due: 600,
          incomePaid: 300,
          incomeDue: 300
        }
      ]
    });
  });

  it('the late payment with κοινόχρηστα 60: the rent part and the whole figures', () => {
    const answer = chartOf(
      ofTenant(lateRent({ building: [60] })),
      '2026-12-19'
    );
    expect(oldFigures(monthOf(answer, 2026, 11))).toEqual({
      paid: 0,
      notPaid: 360,
      incomePaid: 0,
      incomeNotPaid: 300,
      tenants: [
        {
          name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
          paid: 0,
          due: 360,
          incomePaid: 0,
          incomeDue: 300
        }
      ]
    });
    expect(oldFigures(monthOf(answer, 2026, 12))).toEqual({
      paid: 300,
      notPaid: 60,
      incomePaid: 300,
      incomeNotPaid: 0,
      tenants: [
        {
          name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
          paid: 300,
          due: 720,
          incomePaid: 300,
          incomeDue: 300
        }
      ]
    });
  });

  it('the overpayment: 400 on 300, then 200 on the next 300', () => {
    const rents = ledgerOf([
      { m: 11, pays: [{ amount: 400 }] },
      { m: 12, pays: [{ amount: 200 }] }
    ]);
    const answer = chartOf(ofTenant(rents), '2026-12-19');
    expect(oldFigures(monthOf(answer, 2026, 11))).toEqual({
      paid: 400,
      notPaid: 0,
      incomePaid: 400,
      incomeNotPaid: 0,
      tenants: [
        {
          name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
          paid: 400,
          due: 300,
          incomePaid: 400,
          incomeDue: 300
        }
      ]
    });
    expect(oldFigures(monthOf(answer, 2026, 12))).toEqual({
      paid: 200,
      notPaid: 0,
      incomePaid: 200,
      incomeNotPaid: 0,
      tenants: [
        {
          name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
          paid: 200,
          due: 200,
          incomePaid: 200,
          incomeDue: 200
        }
      ]
    });
  });
});

describe('incomeparts: the row’s own bill', () => {
  it('`bill` is the row’s own bill (its total without what it carried in), never negative', () => {
    const rents = ledgerOf([
      { m: 11, building: [60], pays: [{ amount: 1000 }] },
      { m: 12, building: [60] }
    ]);
    const parts = incomeParts(rents, termOf(2026, 12));
    // December carries a credit of 640 in: its grandTotal is smaller, its bill is not
    expect(rents[1].total.grandTotal).toBe(-280);
    expect(parts.map((p) => [p.bill, p.billedPassThrough])).toEqual([
      [360, 60],
      [360, 60]
    ]);
    const discounted = ledgerOf([{ m: 12, rent: 300 }]);
    discounted[0].total.grandTotal = -50;
    expect(incomeParts(discounted, termOf(2026, 12))[0].bill).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// Random ledgers: the two properties every ledger must keep.
//   2. per row and per month 0 ≤ left ≤ billed, settled + left = billed, a month = the sum of its rows;
//   3. over ALL the rows that have come, Σ income left = Σ (owedByMonth − owedPassThrough), the
//      debt screens' figure; and when no payment names a line, month by month.

function rng(seed) {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// One ledger of 6–30 months with a year turn inside it. `names` tells whether a payment names a line.
function randomLedger(rand) {
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
  const n = int(6, 30);
  const january = int(1, n - 1); // index of the first January 2026 month… counted back from it
  const months = [];
  let rent = int(200, 900);
  let balance = 0;
  // half of the ledgers hold no payment that names a line, the other half may
  const mayName = rand() < 0.5;
  let names = false;
  for (let i = 0; i < n; i++) {
    const at = i - january; // months since January 2026
    const y = 2026 + Math.floor(at / 12);
    const m = (((at % 12) + 12) % 12) + 1;
    if (rand() < 0.15) rent = int(200, 900);
    const r = rand();
    const building =
      r < 0.25 ? [] : r < 0.7 ? [int(1, 90)] : [int(1, 45), int(1, 45)];
    // the other lines a bill can hold: charged with the rent, VAT, an extra charge, a discount
    const charges = rand() < 0.15 ? int(5, 40) : 0;
    const vat = rand() < 0.1 ? int(5, 60) : 0;
    const extra = rand() < 0.08 ? int(5, 50) : 0;
    const discount = rand() < 0.05 ? int(1, Math.round(rent * 1.3)) : 0;
    const bill =
      rent +
      charges +
      building.reduce((s, a) => s + a, 0) +
      vat +
      extra -
      discount;
    const owing = Math.max(0, round2(bill + balance));
    const pays = [];
    const kinds = rand() < 0.2 ? 2 : 1;
    for (let k = 0; k < kinds; k++) {
      const p = rand();
      if (p < 0.28) continue; // none
      if (p < 0.4) {
        if (owing > 0) pays.push({ amount: owing }); // exact
      } else if (p < 0.55)
        pays.push({
          amount: Math.max(1, round2(owing * (0.1 + 0.8 * rand())))
        });
      // part
      else if (p < 0.65)
        pays.push({ amount: round2(owing + Math.max(0, bill) * int(1, 3)) }); // lump: several months
      else if (p < 0.73)
        pays.push({ amount: round2(owing + int(1, 500)) }); // overpayment
      else if (p < 0.85) {
        // the window's «Πριν» entry: alone (it settles the oldest bill), or with the rest named to the rent
        const owedBefore = Math.max(0, balance);
        if (owedBefore > 0 && rand() < 0.5) {
          const amount = Math.max(1, Math.round(owedBefore * rand()));
          pays.push({ amount, allocation: BEFORE(amount) });
        } else if (mayName) {
          const amount = int(20, Math.max(21, Math.round(bill + 200)));
          const before = Math.min(amount, owedBefore);
          pays.push({
            amount,
            allocation: [
              ...(before > 0 ? BEFORE(before) : []),
              ...(amount - before > 0
                ? [{ category: 'rent', amount: amount - before }]
                : [])
            ]
          });
          if (amount - before > 0) names = true;
        } else {
          pays.push({ amount: int(20, Math.max(21, Math.round(bill + 200))) });
        }
      } else if (p < 0.93 && building.length && mayName) {
        const amount = int(1, building[0]);
        pays.push({ amount, allocation: NAMING_BUILDING(amount) });
        names = true;
      } else if (mayName) {
        const amount = int(1, rent);
        pays.push({ amount, allocation: [{ category: 'rent', amount }] });
        names = true;
      } else {
        pays.push({ amount: int(1, rent) });
      }
    }
    const paid = round2(pays.reduce((s, x) => s + x.amount, 0));
    months.push({ y, m, rent, charges, building, vat, extra, discount, pays });
    balance = round2(bill + balance - paid);
  }
  return { rents: ledgerOf(months), names };
}

describe('random ledgers: every bar holds within its month’s rent, and the chart agrees with the debt screens', () => {
  const SEEDS = 500;

  it(`${SEEDS} seeds × 2 tenants × 2 clocks: must-hold 2 (per row, per month) and 3 (the sums, and month by month when no payment names a line)`, () => {
    const bad = [];
    let named = 0;
    let unnamed = 0;
    let monthByMonth = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const rand = rng(seed);
      const ledgers = [randomLedger(rand), randomLedger(rand)];
      const tenants = ledgers.map((l, i) =>
        tenantOf(`ΔΟΚΙΜΗ ${i + 1}`, l.rents)
      );
      const last = ledgers[0].rents[ledgers[0].rents.length - 1].term;
      const first = ledgers[0].rents[0].term;
      const termMoment = (t) => moment.utc(String(t), 'YYYYMMDDHH');
      // two clocks: after every month of the first ledger, and in the middle of it
      const middle =
        ledgers[0].rents[Math.floor(rand() * ledgers[0].rents.length)];
      for (const nowTerm of [last, middle.term]) {
        const now = termMoment(nowTerm).add(10, 'days');
        // the dashboard's own year, and the span of the whole ledger
        const spans = [
          undefined,
          {
            from: termMoment(Math.min(first, ledgers[1].rents[0].term)).format(
              'YYYY-MM-DD'
            ),
            to: termMoment(
              Math.max(last, ledgers[1].rents[ledgers[1].rents.length - 1].term)
            )
              .endOf('month')
              .format('YYYY-MM-DD')
          }
        ];
        for (const span of spans) {
          const answer = chartOf(tenants, now, span);
          for (const month of answer) {
            const where = [seed, nowTerm, month.month];
            const sum = (pick) =>
              inCents(month.tenants.reduce((s, t) => s + pick(t), 0));
            if (
              inCents(month.incomeBilled) !== sum((t) => t.incomeBilled) ||
              inCents(month.incomeSettled) !== sum((t) => t.incomeSettled) ||
              inCents(month.incomeLeft) !==
                sum((t) => round2(t.incomeBilled - t.incomeSettled))
            )
              bad.push([...where, 'month is not the sum of its rows']);
            if (
              inCents(month.incomeSettled) + inCents(month.incomeLeft) !==
              inCents(month.incomeBilled)
            )
              bad.push([...where, 'settled + left ≠ billed']);
            if (month.incomeLeft < 0 || month.incomeLeft > month.incomeBilled)
              bad.push([...where, 'month left out of [0, billed]']);
            for (const row of month.tenants) {
              if (
                row.incomeSettled < 0 ||
                row.incomeSettled > row.incomeBilled ||
                !Number.isFinite(row.incomeBilled) ||
                !Number.isFinite(row.incomeSettled)
              )
                bad.push([
                  ...where,
                  row.name,
                  'row out of [0, billed]',
                  row.incomeBilled,
                  row.incomeSettled
                ]);
            }
          }
          if (!span) continue;
          // must-hold 3, over the whole span: only the rows that have come
          tenants.forEach((tenant, i) => {
            const parts = incomeParts(tenant.rents, nowTerm);
            const owed = owedByMonth(tenant.rents, nowTerm);
            let chart = 0;
            let debt = 0;
            tenant.rents.forEach((rent, index) => {
              if (rent.term > nowTerm) return;
              const month = monthOf(
                answer,
                Number(String(rent.term).slice(0, 4)),
                Number(String(rent.term).slice(4, 6))
              );
              const row = rowOf(month, tenant.name);
              const left = inCents(row.incomeBilled - row.incomeSettled);
              const rowDebt =
                inCents(owed.get(rent.term) ?? 0) -
                inCents(parts[index].owedPassThrough);
              chart += left;
              debt += rowDebt;
              if (!ledgers[i].names) {
                monthByMonth++;
                if (left !== rowDebt)
                  bad.push([
                    seed,
                    nowTerm,
                    rent.term,
                    tenant.name,
                    'month by month',
                    left,
                    rowDebt
                  ]);
              }
            });
            if (ledgers[i].names) named++;
            else unnamed++;
            if (chart !== debt)
              bad.push([
                seed,
                nowTerm,
                tenant.name,
                'Σ income left ≠ Σ debt rent',
                chart,
                debt
              ]);
          });
        }
      }
    }
    expect(bad.slice(0, 8)).toEqual([]);
    // the sweep really holds both kinds of ledger
    expect(named).toBeGreaterThan(200);
    expect(unnamed).toBeGreaterThan(100);
    expect(monthByMonth).toBeGreaterThan(1000);
  });
});
