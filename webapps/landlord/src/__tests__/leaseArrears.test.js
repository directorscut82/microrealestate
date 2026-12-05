import moment from 'moment';
import fs from 'fs';
import path from 'path';
import {
  creditAtTermination,
  currentYearMonth,
  recordedAfterTermination,
  refundAboveDeposit,
  terminateLease,
  unpaidAtTermination,
  unpaidByMonth
} from '../utils/leaseArrears';
import { unpaidAtTerminationOnNas } from './leaseArrearsOnNas';

// The terminate window asks «how much does this tenant still owe, and on which
// months?» so it can offer to write that off. It used to ask each month's row
// on its own (own bill minus what was paid on that row beyond its carried
// balance). A row cannot answer that: arrears are normally settled on a LATER
// month's page, so the earlier row keeps saying "unpaid". Measured on the app
// with three tenants who really owed 800 / 1.300 / 400 €: the window offered
// 1.200 / 1.600 / 1.200 €, and writing that off left a phantom credit or was
// refused half way through.

const round2 = (n) => Math.round(n * 100) / 100;

// A ledger as the API returns it once carried balances add up: each month
// carries in what the month before it left unpaid.
function ledger(months, firstTerm = 2026010100) {
  const rows = [];
  let carried = 0;
  months.forEach(({ own, paid = 0 }, i) => {
    const totalToPay = round2(own + carried);
    rows.push({
      term: firstTerm + i * 10000,
      balance: carried,
      totalToPay,
      payment: paid,
      payments: paid ? [{ amount: paid }] : []
    });
    carried = round2(totalToPay - paid);
  });
  return rows;
}

const unpaid = (rows) => unpaidByMonth(rows).map((m) => m.unpaid);
const stillOwedOnLastRow = (rows) => {
  const last = rows[rows.length - 1];
  return Math.max(0, round2(last.totalToPay - last.payment));
};
const sum = (xs) => round2(xs.reduce((s, x) => s + x, 0));

describe('unpaidByMonth', () => {
  it('nothing paid: every month owes its own bill', () => {
    const rows = ledger([
      { own: 400 },
      { own: 400 },
      { own: 400 },
      { own: 400 }
    ]);
    expect(unpaid(rows)).toEqual([400, 400, 400, 400]);
    expect(sum(unpaid(rows))).toBe(1600);
  });

  it('arrears settled on a later month are not counted again on the earlier one', () => {
    // January unpaid; in February the tenant pays January and February together.
    const rows = ledger([
      { own: 400 },
      { own: 400, paid: 800 },
      { own: 400 },
      { own: 400 }
    ]);
    // The per-row reading said [400, 0, 400, 400] = 1.200.
    expect(unpaid(rows)).toEqual([0, 0, 400, 400]);
    expect(sum(unpaid(rows))).toBe(stillOwedOnLastRow(rows));
  });

  it('a part payment settles the oldest debt first', () => {
    const rows = ledger([
      { own: 400 },
      { own: 400, paid: 300 },
      { own: 400 },
      { own: 400 }
    ]);
    expect(unpaid(rows)).toEqual([100, 400, 400, 400]);
    expect(sum(unpaid(rows))).toBe(1300);
    expect(sum(unpaid(rows))).toBe(stillOwedOnLastRow(rows));
  });

  it('months paid in advance on an earlier month are settled', () => {
    const rows = ledger([
      { own: 400, paid: 1200 },
      { own: 400 },
      { own: 400 },
      { own: 400 }
    ]);
    expect(unpaid(rows)).toEqual([0, 0, 0, 400]);
    expect(sum(unpaid(rows))).toBe(stillOwedOnLastRow(rows));
  });

  it('a tenant in credit owes nothing, never a negative amount', () => {
    const rows = ledger([{ own: 400, paid: 2000 }, { own: 400 }, { own: 400 }]);
    expect(unpaid(rows)).toEqual([0, 0, 0]);
  });

  it('a payment on the latest month still settles the oldest month first', () => {
    const rows = ledger([
      { own: 400 },
      { own: 400 },
      { own: 400, paid: 500 },
      { own: 400 }
    ]);
    expect(unpaid(rows)).toEqual([0, 300, 400, 400]);
    expect(sum(unpaid(rows))).toBe(stillOwedOnLastRow(rows));
  });

  it('a month already discounted owes only what is left of its own bill', () => {
    // March's bill was written down to 150 (a 250 discount is inside its total).
    const rows = ledger([{ own: 400, paid: 400 }, { own: 400 }, { own: 150 }]);
    expect(unpaidByMonth(rows).map((m) => m.own)).toEqual([400, 400, 150]);
    expect(unpaid(rows)).toEqual([0, 400, 150]);
  });

  it('a discount larger than a month’s bill counts in the tenant’s favour', () => {
    const rows = ledger([{ own: 400 }, { own: -100 }, { own: 400 }]);
    expect(unpaid(rows)).toEqual([300, 0, 400]);
    expect(sum(unpaid(rows))).toBe(stillOwedOnLastRow(rows));
  });

  it('cents are kept exact', () => {
    const rows = ledger([
      { own: 123.45 },
      { own: 123.45, paid: 0.01 },
      { own: 99.99, paid: 100 }
    ]);
    expect(unpaid(rows)).toEqual([23.44, 123.45, 99.99]);
    expect(sum(unpaid(rows))).toBe(stillOwedOnLastRow(rows));
  });

  it('is in month order whatever order the rows arrive in, and reports each term', () => {
    const rows = ledger([{ own: 400 }, { own: 400, paid: 800 }, { own: 400 }]);
    const shuffled = [rows[2], rows[0], rows[1]].map((r) => ({
      ...r,
      term: String(r.term)
    }));
    expect(unpaidByMonth(shuffled)).toEqual([
      { term: 2026010100, own: 400, unpaid: 0 },
      { term: 2026020100, own: 400, unpaid: 0 },
      { term: 2026030100, own: 400, unpaid: 400 }
    ]);
  });

  it('copes with nothing, and with rows that carry no amounts', () => {
    expect(unpaidByMonth(undefined)).toEqual([]);
    expect(unpaidByMonth([])).toEqual([]);
    expect(
      unpaidByMonth([null, { term: 2026010100 }, { term: 'x', totalToPay: 5 }])
    ).toEqual([{ term: 2026010100, own: 0, unpaid: 0 }]);
  });

  it('a row whose total holds no figure owes nothing and credits nothing', () => {
    // A damaged row: it carried 400 in and its total is missing. Read as «total 0»
    // it would count as 400 in the tenant's favour and settle January.
    const rows = [
      { term: 2026010100, balance: 0, totalToPay: 400, payment: 0 },
      { term: 2026020100, balance: 400, payment: 0 },
      { term: 2026030100, balance: 400, totalToPay: null, payment: 0 },
      { term: 2026040100, balance: 400, totalToPay: '', payment: 0 }
    ];
    expect(unpaid(rows)).toEqual([400, 0, 0, 0]);
    // A total that arrives as text is a figure.
    expect(
      unpaid([
        { term: 2026010100, balance: 100, totalToPay: '500', payment: 0 }
      ])
    ).toEqual([400]);
  });

  it('always adds up to what the last month still owes (500 random ledgers)', () => {
    // Small deterministic generator: the test must fail the same way every run.
    let seed = 20261122;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let n = 0; n < 500; n++) {
      const months = Array.from({ length: 1 + Math.floor(rnd() * 12) }, () => ({
        own: round2(rnd() < 0.1 ? -rnd() * 80 : 50 + rnd() * 600),
        paid: rnd() < 0.45 ? 0 : round2(rnd() * 1500)
      }));
      const rows = ledger(months);
      const result = unpaidByMonth(rows);
      expect(sum(result.map((m) => m.unpaid))).toBeCloseTo(
        stillOwedOnLastRow(rows),
        2
      );
      result.forEach((m) => {
        expect(m.unpaid).toBeGreaterThanOrEqual(0);
        expect(m.unpaid).toBeLessThanOrEqual(Math.max(0, m.own) + 0.001);
      });
    }
  });
});

// January to April 2026 are 202601…202604 as the dialog's «termination month».
const JAN = 202601;
const FEB = 202602;
const APR = 202604;

describe('unpaidAtTermination', () => {
  it('splits what is unpaid into the months that stay and the months that are deleted', () => {
    const rows = ledger([
      { own: 400 },
      { own: 400 },
      { own: 400 },
      { own: 400 }
    ]);
    expect(unpaidAtTermination(rows, FEB)).toEqual({
      kept: { months: 2, amount: 800 },
      dropped: { months: 2, amount: 800 }
    });
  });

  it('with no date picked yet, everything stays', () => {
    const rows = ledger([{ own: 400 }, { own: 400 }]);
    expect(unpaidAtTermination(rows, null)).toEqual({
      kept: { months: 2, amount: 800 },
      dropped: { months: 0, amount: 0 }
    });
  });

  it('months settled through a later payment are not unpaid on either side', () => {
    const rows = ledger([
      { own: 400 },
      { own: 400, paid: 800 },
      { own: 400 },
      { own: 400 }
    ]);
    expect(unpaidAtTermination(rows, APR)).toEqual({
      kept: { months: 2, amount: 800 },
      dropped: { months: 0, amount: 0 }
    });
  });

  it('a month after the termination that an earlier overpayment covers is not a deleted debt', () => {
    // 1.000 on January: February is covered and March owes 200. Row by row the
    // window said «2 μήνες … 800,00 €» would be deleted.
    const rows = ledger([{ own: 400, paid: 1000 }, { own: 400 }, { own: 400 }]);
    expect(unpaidAtTermination(rows, JAN)).toEqual({
      kept: { months: 0, amount: 0 },
      dropped: { months: 1, amount: 200 }
    });
  });

  it('a credit on a month the termination deletes pays for nothing that stays', () => {
    // January owes 400. February's own bill is −100 (a standing discount on a month
    // with no rent): it shows 300 in total, and it is deleted by a termination in
    // January. January still owes its 400 — read over the whole ledger the window
    // said 300, wrote 300 off, and the lease ended owing 100.
    const rows = ledger([{ own: 400 }, { own: -100 }]);
    expect(unpaidAtTermination(rows, JAN)).toEqual({
      kept: { months: 1, amount: 400 },
      dropped: { months: 0, amount: 0 }
    });
    // With February kept, its 100 does count: that is what the ledger will show.
    expect(unpaidAtTermination(rows, FEB)).toEqual({
      kept: { months: 1, amount: 300 },
      dropped: { months: 0, amount: 0 }
    });
  });

  it('a payment on a month the termination deletes settles that month, not the ones that stay', () => {
    // January and February unpaid, 800 paid on March's page, termination in February.
    // The window said nothing was unpaid up to the termination and that March, the
    // month that IS paid, was an unpaid month about to be deleted.
    const rows = ledger([{ own: 400 }, { own: 400 }, { own: 400, paid: 800 }]);
    expect(unpaidAtTermination(rows, FEB)).toEqual({
      kept: { months: 2, amount: 800 },
      dropped: { months: 0, amount: 0 }
    });
  });

  it('what stays unpaid is what the last month that stays still shows (300 random ledgers)', () => {
    let seed = 20261125;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let n = 0; n < 300; n++) {
      const rows = ledger(
        Array.from({ length: 2 + Math.floor(rnd() * 10) }, () => ({
          own: round2(rnd() < 0.15 ? -rnd() * 90 : 50 + rnd() * 600),
          paid: rnd() < 0.5 ? 0 : round2(rnd() * 1200)
        }))
      );
      const cutIndex = Math.floor(rnd() * rows.length);
      const cut = Math.floor(rows[cutIndex].term / 10000);
      const lastKept = rows[cutIndex];
      const { kept, dropped } = unpaidAtTermination(rows, cut);
      expect(kept.amount).toBeCloseTo(
        Math.max(0, round2(lastKept.totalToPay - lastKept.payment)),
        2
      );
      // …and both sides together never claim more than the bills there are.
      expect(dropped.amount).toBeGreaterThanOrEqual(0);
      expect(kept.amount + dropped.amount).toBeLessThanOrEqual(
        rows.reduce(
          (sum, r) => sum + Math.max(0, r.totalToPay - r.balance),
          0
        ) + 0.001
      );
    }
  });

  it('copes with no ledger', () => {
    expect(unpaidAtTermination(undefined, APR)).toEqual({
      kept: { months: 0, amount: 0 },
      dropped: { months: 0, amount: 0 }
    });
  });
});

describe('recordedAfterTermination', () => {
  const rows = ledger([{ own: 400 }, { own: 400 }, { own: 400, paid: 400 }]);
  const quiet = () =>
    ledger([{ own: 400, paid: 400 }, { own: 400 }, { own: 400 }]);

  it('is true when a month after the termination is paid', () => {
    expect(recordedAfterTermination(rows, FEB)).toBe(true);
    expect(recordedAfterTermination(rows, JAN)).toBe(true);
  });

  // The server refuses to delete a month that carries any of these
  // (services/api/src/managers/contract.ts `_isPayment`).
  it.each([
    ['a discount', { promo: 30 }],
    ['an extra charge', { extracharge: 30 }],
    ['a note', { description: 'agreed by phone' }],
    ['a payment', { payments: [{ amount: 0.01 }] }]
  ])('is true when a month after the termination carries %s', (_what, on) => {
    const later = quiet();
    Object.assign(later[2], on);
    expect(recordedAfterTermination(later, JAN)).toBe(true);
    expect(recordedAfterTermination(later, FEB)).toBe(true);
    expect(recordedAfterTermination(later, 202603)).toBe(false);
  });

  it('is false when the months after the termination carry nothing', () => {
    expect(recordedAfterTermination(quiet(), JAN)).toBe(false);
    // amounts of nothing are nothing
    const zeros = quiet();
    Object.assign(zeros[2], {
      promo: 0,
      extracharge: 0,
      description: '',
      payments: [{ amount: 0 }]
    });
    expect(recordedAfterTermination(zeros, JAN)).toBe(false);
  });

  it('is false when the paid month is the termination month or before it', () => {
    expect(recordedAfterTermination(rows, 202603)).toBe(false);
    expect(recordedAfterTermination(rows, APR)).toBe(false);
    expect(recordedAfterTermination(undefined, APR)).toBe(false);
  });
});

// The write-off is the server's: the window sends the termination, once, and asks for it
// with `writeOffUnpaid` (the server's side: services/api/src/__tests__/writeOffAtTermination.test.js).
describe('terminateLease', () => {
  const tenant = { _id: 'tenant-1', terminationDate: '30/11/2026', __v: 4 };

  it('with the box ticked it sends the tenant once, with the flag', async () => {
    const terminate = jest.fn().mockResolvedValue('terminated');

    const answer = await terminateLease({
      tenant,
      writeOff: true,
      io: { terminate }
    });

    expect(answer).toBe('terminated');
    expect(terminate).toHaveBeenCalledTimes(1);
    expect(terminate).toHaveBeenCalledWith({ ...tenant, writeOffUnpaid: true });
  });

  it('with the box not ticked it sends the tenant as it is, no flag', async () => {
    const terminate = jest.fn().mockResolvedValue('terminated');

    await terminateLease({ tenant, writeOff: false, io: { terminate } });

    expect(terminate).toHaveBeenCalledTimes(1);
    expect(terminate.mock.calls[0][0]).toBe(tenant);
    expect(terminate.mock.calls[0][0]).not.toHaveProperty('writeOffUnpaid');
  });

  it('whatever the server refuses reaches the caller untouched, and nothing else was sent', async () => {
    const refused = Object.assign(new Error('refused'), {
      response: { status: 409 }
    });
    const terminate = jest.fn().mockRejectedValue(refused);

    await expect(
      terminateLease({ tenant, writeOff: true, io: { terminate } })
    ).rejects.toBe(refused);
    expect(terminate).toHaveBeenCalledTimes(1);
  });
});

// ── Only the months that have come ────────────────────────────────────────────────────────
// A termination dated in the future used to write off, and to count, every month up
// to it — rent that was not due yet — and its «after the termination» line counted every
// month to the end of the lease. Now both read the months that stay AND have come (up
// to the browser's own month), and after the termination only the months that have come.
// Every «now» below is given: none of these tests reads the clock, but the two that say so.

// `count` rows of a ledger from `firstYearMonth` (YYYYMM), month by month on the real
// calendar (the `ledger` helper adds 10000 to the term, which is right inside one year
// only), each with the `newBalance` the API gives it: what was paid less what it totals.
const calendarTerm = (firstYearMonth, i) => {
  const index =
    Math.floor(firstYearMonth / 100) * 12 + (firstYearMonth % 100) - 1 + i;
  return (Math.floor(index / 12) * 100 + (index % 12) + 1) * 10000 + 100;
};
const calendar = (firstYearMonth, months) =>
  ledger(months).map((row, i) => ({
    ...row,
    term: calendarTerm(firstYearMonth, i),
    newBalance: round2(row.payment - row.totalToPay)
  }));
const unpaidRent = (count, own = 500) =>
  Array.from({ length: count }, () => ({ own }));

describe('only the months that have come', () => {
  const NOV = 202611;
  const none = { months: 0, amount: 0 };
  // July 2026 … June 2027 at 500 €, nothing paid; «today» is in November.
  const lease = calendar(202607, unpaidRent(12));
  const lines = (cut, now = NOV, rows = lease) =>
    unpaidAtTermination(rows, cut, now);

  it('a termination in the future: the first line is the months that have come, the second line has nothing', () => {
    // July to November are due (five months); December to February are not due yet.
    expect(lines(202702)).toEqual({
      kept: { months: 5, amount: 2500 },
      dropped: none
    });
    expect(lines(202706)).toEqual({
      kept: { months: 5, amount: 2500 },
      dropped: none
    });
  });

  it('a termination this month: the same five months, and nothing after it', () => {
    expect(lines(NOV)).toEqual({
      kept: { months: 5, amount: 2500 },
      dropped: none
    });
  });

  it('a termination in the past: the months after it that have come, not the ones to come', () => {
    expect(lines(202609)).toEqual({
      kept: { months: 3, amount: 1500 },
      dropped: { months: 2, amount: 1000 }
    });
    expect(lines(202607)).toEqual({
      kept: { months: 1, amount: 500 },
      dropped: { months: 4, amount: 2000 }
    });
    expect(lines(202610)).toEqual({
      kept: { months: 4, amount: 2000 },
      dropped: { months: 1, amount: 500 }
    });
  });

  it('with no date picked yet, the months that have come', () => {
    expect(lines(null)).toEqual({
      kept: { months: 5, amount: 2500 },
      dropped: none
    });
    expect(lines(undefined)).toEqual({
      kept: { months: 5, amount: 2500 },
      dropped: none
    });
  });

  it.each([
    // [what, first month of the lease, today, termination month, kept, dropped]
    ['December, termination in March', 202609, 202612, 202703, 4, 0],
    ['December, termination in December', 202609, 202612, 202612, 4, 0],
    ['December, termination in November', 202609, 202612, 202611, 3, 1],
    [
      'January, termination in December of the year before',
      202610,
      202701,
      202612,
      3,
      1
    ],
    ['January, termination in January', 202610, 202701, 202701, 4, 0],
    ['January, termination in March', 202610, 202701, 202703, 4, 0],
    ['January, termination in October', 202610, 202701, 202610, 1, 3]
  ])('across the year: %s', (_what, first, now, cut, kept, dropped) => {
    const rows = calendar(first, unpaidRent(12));
    expect(lines(cut, now, rows)).toEqual({
      kept: kept ? { months: kept, amount: kept * 500 } : none,
      dropped: dropped ? { months: dropped, amount: dropped * 500 } : none
    });
  });

  it('money recorded on a month that stays but has not come pays what the ledger puts it against', () => {
    // 1.200 € were paid on January's page. The ledger carries what July to December left unpaid
    // into January's total, so that payment faces it: it settles July, August and 200 € of
    // September, however far from today January is. Only what is still unpaid on the months
    // that have come is counted: September's 300 €, October and November.
    const rows = calendar(
      202607,
      unpaidRent(12).map((m, i) => (i === 6 ? { ...m, paid: 1200 } : m))
    );
    expect(lines(202702, NOV, rows)).toEqual({
      kept: { months: 3, amount: 1300 },
      dropped: none
    });
    // the same payment on a month that has come settles the same months
    const paidInOctober = calendar(
      202607,
      unpaidRent(12).map((m, i) => (i === 3 ? { ...m, paid: 1200 } : m))
    );
    expect(lines(202702, NOV, paidInOctober).kept).toEqual({
      months: 3,
      amount: 1300
    });
  });

  it('a month that has not come is never counted, even when its money is', () => {
    // 4.000 € on December's page, lease from September, termination at the end of January,
    // «today» in November: September to November are paid by it, December and January are not
    // yet due. Nothing is unpaid that has come.
    const rows = calendar(202609, [
      ...unpaidRent(3),
      { own: 500, paid: 4000 },
      ...unpaidRent(2)
    ]);
    expect(lines(202701, NOV, rows)).toEqual({ kept: none, dropped: none });
    // 300 € only: September owes 200, October and November 500 each — December and January are not counted
    const little = calendar(202609, [
      ...unpaidRent(3),
      { own: 500, paid: 300 },
      ...unpaidRent(2)
    ]);
    expect(lines(202701, NOV, little)).toEqual({
      kept: { months: 3, amount: 1200 },
      dropped: none
    });
  });

  it('a credit on a month that stays but has not come settles the oldest bills, as every credit does', () => {
    // December's own bill is −100 (a discount on a month with no rent): it is money in the
    // tenant's favour, and it settles July's bill first.
    const rows = calendar(202607, [
      ...unpaidRent(5),
      { own: -100 },
      ...unpaidRent(6)
    ]);
    expect(lines(202702, NOV, rows).kept).toEqual({ months: 5, amount: 2400 });
  });

  it('an overpayment on a month that has come covers the months after the termination that have come, and only those', () => {
    // 1.300 € on July's page, termination in July: August is covered and September owes 200;
    // October and November have come and owe; December to June have not come.
    const rows = calendar(
      202607,
      unpaidRent(12).map((m, i) => (i === 0 ? { ...m, paid: 1300 } : m))
    );
    expect(lines(202607, NOV, rows)).toEqual({
      kept: none,
      dropped: { months: 3, amount: 1200 }
    });
  });

  it('the month of the browser is the one used when no «now» is given', () => {
    // The one test here that reads the clock: the ledger is built from it, so it holds on
    // any day of any year.
    const first = Number(moment().subtract(4, 'months').format('YYYYMM'));
    const cut = Number(moment().add(3, 'months').format('YYYYMM'));
    const rows = calendar(first, unpaidRent(12));
    expect(currentYearMonth()).toBe(Number(moment().format('YYYYMM')));
    expect(unpaidAtTermination(rows, cut)).toEqual({
      kept: { months: 5, amount: 2500 },
      dropped: none
    });
  });

  // The figures are the window's alone now. Ledgers from nothing paid to money everywhere,
  // random terminations and random «now»: the first line is what the months that have come
  // still owe read as ONE account; a credit in the sentence means nothing is offered; and
  // once every month has come it is the line the window showed on nas.
  it('on random ledgers, random terminations and random «now» (400 runs): the first line is what the months that have come leave unpaid, a credit means nothing offered, and with every month come it is the one on nas', () => {
    let seed = 20261129;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    for (let n = 0; n < 400; n++) {
      const length = 2 + Math.floor(rnd() * 13);
      const nowIndex = Math.floor(rnd() * (length + 2));
      const cutIndex = Math.floor(rnd() * (length + 2));
      const rows = calendar(
        202601,
        Array.from({ length }, (_, i) => ({
          own: round2(50 + rnd() * 600),
          paid:
            (i <= cutIndex || rnd() < 0.05) && rnd() < 0.5
              ? round2(rnd() * 900)
              : 0
        }))
      );
      const at = (i) => Math.floor(calendarTerm(202601, i) / 10000);
      const now = at(nowIndex);
      const cut = at(cutIndex);
      const where = `ledger ${n}: ${length} months, now ${nowIndex}, termination ${cutIndex}`;

      // the first line: what is still unpaid on the months that stay and have come
      const unpaidThatCame = unpaidByMonth(
        rows.filter((r) => Math.floor(r.term / 10000) <= cut)
      ).filter((m) => m.unpaid > 0.005 && Math.floor(m.term / 10000) <= now);
      expect([
        where,
        unpaidAtTermination(rows, cut, now).kept.months,
        unpaidAtTermination(rows, cut, now).kept.amount
      ]).toEqual([
        where,
        unpaidThatCame.length,
        round2(unpaidThatCame.reduce((sum, m) => sum + m.unpaid, 0))
      ]);
      // a credit in the sentence ⇒ nothing is offered
      if (creditAtTermination(rows, cut) > 0) {
        expect([where, unpaidAtTermination(rows, cut, now).kept]).toEqual([
          where,
          none
        ]);
      }
      // when every month has come, all of it is the one on nas
      if (rows.every((r) => Math.floor(r.term / 10000) <= now)) {
        expect([where, unpaidAtTermination(rows, cut, now)]).toEqual([
          where,
          unpaidAtTerminationOnNas(rows, cut)
        ]);
      }
    }
  });
});

// ── the ledgers the server's write-off is tested on ──────────────────────────────────────
// services/api/src/__tests__/fixtures/writeoff-ledgers.json: ≥ 40 ledgers (credits, advance
// payments, part payments, discounts, VAT) with the rows the API returns for each and the
// amount the window offers for it. The server's test writes off from the SAME file and finds
// the same amounts: what the window offers is what the server writes.
describe('the window offers, on the shared ledgers, the amount the server writes off', () => {
  const LEDGERS = JSON.parse(
    fs.readFileSync(
      path.resolve(
        __dirname,
        '../../../../services/api/src/__tests__/fixtures/writeoff-ledgers.json'
      ),
      'utf8'
    )
  ).ledgers;
  const yearMonthOf = (iso) =>
    Number(iso.slice(0, 4)) * 100 + Number(iso.slice(5, 7));

  it('there are at least 40, with rows', () => {
    expect(LEDGERS.length).toBeGreaterThanOrEqual(40);
    LEDGERS.forEach((l) =>
      expect([l.name, l.rows.length > 0]).toEqual([l.name, true])
    );
  });

  it.each(LEDGERS.map((l) => [l.name, l]))('%s', (_name, ledgerCase) => {
    const kept = unpaidAtTermination(
      ledgerCase.rows,
      yearMonthOf(ledgerCase.termination),
      yearMonthOf(ledgerCase.now)
    ).kept;
    expect(kept).toEqual(ledgerCase.offered);
  });
});

describe('refundAboveDeposit', () => {
  // The server's rule (services/api/src/managers/occupantmanager.ts, `_validateOccupantPayload`):
  // `guarantyPayback > guaranty`, both read as numbers. The window sends the whole tenant
  // copy, so the deposit is the copy's `guaranty`: when the body names one (null and '' too)
  // it is `Number(guaranty)`, when it names none the stored one is used, which for this
  // copy is none = 0. A deposit that is no number is not compared at all: the server
  // refuses it for what it is, in its own words.
  it.each([
    ['300 on a deposit of 100', 300, 100, true],
    ['100 on a deposit of 100', 100, 100, false],
    ['one cent above the deposit', 100.01, 100, true],
    ['one cent below the deposit', 99.99, 100, false],
    ['nothing on nothing', 0, 0, false],
    ['nothing on a deposit of 100', 0, 100, false],
    ['an empty refund is nothing', '', 100, false],
    ['a deposit that is text holding a number', 150, '100', true],
    ['… and not above it', 100, '100', false]
  ])('%s', (_what, refund, deposit, above) => {
    expect(refundAboveDeposit(refund, deposit)).toBe(above);
  });

  it('a deposit that is missing is none: any refund is above it', () => {
    expect(refundAboveDeposit(0.01, undefined)).toBe(true);
    expect(refundAboveDeposit(0, undefined)).toBe(false);
  });

  it('a deposit that is null or empty text reads as 0, as the server reads it', () => {
    expect(refundAboveDeposit(0.01, null)).toBe(true);
    expect(refundAboveDeposit(0, null)).toBe(false);
    expect(refundAboveDeposit(1, '')).toBe(true);
    expect(refundAboveDeposit(0, '')).toBe(false);
  });

  it('a deposit that is not a number is not compared: the server refuses it in its own words', () => {
    expect(refundAboveDeposit(500, 'abc')).toBe(false);
    expect(refundAboveDeposit(500, NaN)).toBe(false);
    expect(refundAboveDeposit(500, Infinity)).toBe(false);
  });

  it('a refund that is not a number is not above anything', () => {
    expect(refundAboveDeposit(NaN, 100)).toBe(false);
    expect(refundAboveDeposit('abc', 100)).toBe(false);
    expect(refundAboveDeposit(-5, 100)).toBe(false);
  });
});

describe('creditAtTermination', () => {
  // Rent 500, September to December 2026; rows as the API gives them (`newBalance` = paid
  // less the month's total, which includes what it carried in).
  const SEP = 202609;
  const NOV = 202611;
  const OVER120 = calendar(SEP, [
    { own: 500, paid: 500 },
    { own: 500, paid: 500 },
    { own: 500, paid: 620 },
    { own: 500 }
  ]);
  const AHEAD_NOV = calendar(SEP, [
    { own: 500, paid: 500 },
    { own: 500, paid: 500 },
    { own: 500, paid: 2000 },
    { own: 500 }
  ]);
  const EARLYDEBT = calendar(SEP, [
    { own: 500 },
    { own: 500 },
    { own: 500, paid: 1700 },
    { own: 500 }
  ]);
  const MIDPAY = calendar(SEP, [
    { own: 500 },
    { own: 500, paid: 1200 },
    { own: 500 },
    { own: 500 }
  ]);

  it('five tenants, the last month that stays decides', () => {
    expect(creditAtTermination(OVER120, NOV)).toBe(120);
    // three months paid ahead: November, December and January are paid, 1.500 € remain
    expect(creditAtTermination(AHEAD_NOV, NOV)).toBe(1500);
    // two months in debt and then one payment that covered them and a little more
    expect(creditAtTermination(EARLYDEBT, NOV)).toBe(200);
    // in credit after October, owing after November: no line
    expect(creditAtTermination(MIDPAY, NOV)).toBe(0);
    // a tenant who owes
    expect(creditAtTermination(calendar(SEP, unpaidRent(4)), NOV)).toBe(0);
  });

  it('the figure follows the date: it is read from the last row that stays for THAT date', () => {
    expect(creditAtTermination(MIDPAY, 202610)).toBe(200);
    expect(creditAtTermination(MIDPAY, NOV)).toBe(0);
    expect(creditAtTermination(OVER120, 202610)).toBe(0);
    expect(creditAtTermination(OVER120, NOV)).toBe(120);
    // December owes 380: the last row of the ledger is not the one that decides
    expect(creditAtTermination(OVER120, 202612)).toBe(0);
    // and the credit after December is not the one after November
    expect(creditAtTermination(AHEAD_NOV, 202612)).toBe(1000);
  });

  it('a termination date in the future: the last month that stays, whether it has come or not', () => {
    // October's page took 3.000 €: November, December and January are paid ahead.
    const ahead = calendar(SEP, [
      { own: 500, paid: 500 },
      { own: 500, paid: 3000 },
      ...unpaidRent(3)
    ]);
    expect(creditAtTermination(ahead, 202612)).toBe(1500);
  });

  it('a credit of less than half a cent is no credit', () => {
    const row = (newBalance) => [
      { term: 2026110100, totalToPay: 500, payment: 500, newBalance }
    ];
    expect(creditAtTermination(row(0.004), NOV)).toBe(0);
    expect(creditAtTermination(row(0.005), NOV)).toBe(0);
    expect(creditAtTermination(row(0.006), NOV)).toBe(0.01);
    expect(creditAtTermination(row(-120), NOV)).toBe(0);
    expect(creditAtTermination(row(0), NOV)).toBe(0);
  });

  it('says nothing when it cannot tell', () => {
    expect(creditAtTermination(OVER120, null)).toBe(0);
    expect(creditAtTermination(OVER120, undefined)).toBe(0);
    expect(creditAtTermination(undefined, NOV)).toBe(0);
    expect(creditAtTermination([], NOV)).toBe(0);
    // no month stays
    expect(creditAtTermination(OVER120, 202601)).toBe(0);
    // a row that names no figure
    expect(creditAtTermination([{ term: 2026110100 }], NOV)).toBe(0);
    expect(
      creditAtTermination([{ term: 2026110100, newBalance: 'soon' }], NOV)
    ).toBe(0);
  });

  it('reads the rows in month order, and a figure that arrives as text', () => {
    const shuffled = [OVER120[3], OVER120[1], OVER120[2], OVER120[0]];
    expect(creditAtTermination(shuffled, NOV)).toBe(120);
    const text = OVER120.map((r) => ({
      ...r,
      newBalance: String(r.newBalance)
    }));
    expect(creditAtTermination(text, NOV)).toBe(120);
  });
});
