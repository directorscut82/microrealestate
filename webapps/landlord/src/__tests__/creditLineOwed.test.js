/**
 * L1B-OWED, the payment window's side: a NEGATIVE building line on a month (a credit: a
 * building's bill fell after the month it is for had closed) is no line to pay
 * (utils/paymentAllocation.js `_ownLines`, read by computeOwedLines, listsWholeBill and
 * owedLinesOf). Its sum comes off the month's positive expense lines in stored order, then off
 * its other own lines in the order a payment fills them, then off what the month carries in;
 * a line brought to 0 is not listed; a repair line is never a credit. What the expense lines
 * cannot absorb is read as a carried credit: off the other own lines, then off the previous
 * balance; on a month that bills VAT off no line. Before this, a month of
 * 300 + 20 − 16 was not «whole» and, paid 304 in full, still listed 16 € owed.
 *
 * The same table as the server's (services/api/src/__tests__/creditLineOwed.test.js, which
 * also checks each `row` against what the api sends): fixtures/creditLine.cases.json.
 */
import {
  autoSpreadAllocation,
  computeOwedLines,
  listsWholeBill,
  owedLinesOf
} from '../utils/paymentAllocation';
import { expressOwed } from '../utils/expressOwed';

const fs = require('fs');
const path = require('path');

const { cases: CASES } = JSON.parse(
  fs.readFileSync(
    path.join(
      __dirname,
      '../../../../services/api/src/__tests__/fixtures/creditLine.cases.json'
    ),
    'utf8'
  )
);
const row = (c) => JSON.parse(JSON.stringify(c.row));
const amounts = (lines) => lines.map((l) => [l.lineKey, l.amount]);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const total = (lines) =>
  r2(lines.reduce((s, l) => s + (Number(l.amount) || 0), 0));

describe('the table: the owed lines of a month holding a credit line (window)', () => {
  it.each(CASES.map((c) => [c.name, c]))('window lines: %s', (_name, c) => {
    expect(amounts(computeOwedLines(row(c)))).toEqual(c.window);
  });

  it.each(CASES.map((c) => [c.name, c]))('whole bill: %s', (_name, c) => {
    expect(listsWholeBill(row(c))).toBe(c.whole);
  });

  it.each(CASES.filter((c) => c.pays).map((c) => [c.name, c]))(
    'window attribution of a payment: %s',
    (_name, c) => {
      for (const p of c.pays) {
        const allocation = autoSpreadAllocation(p.amount, owedLinesOf(row(c), []));
        expect(allocation.map((a) => [a.lineKey, a.amount])).toEqual(p.window);
        if (p.windowAfter) {
          expect(
            amounts(owedLinesOf(row(c), [{ amount: p.amount, allocation }]))
          ).toEqual(p.windowAfter);
        }
      }
    }
  );

  it.each(CASES.filter((c) => c.full !== undefined).map((c) => [c.name, c]))(
    'window: a payment of the whole bill leaves nothing owed: %s',
    (_name, c) => {
      const r = row(c);
      expect(r.totalToPay).toBe(c.full);
      const lines = owedLinesOf(r, []);
      expect(total(lines)).toBe(c.full);
      const saved = [
        { amount: c.full, allocation: autoSpreadAllocation(c.full, lines) }
      ];
      expect(total(owedLinesOf(r, saved))).toBe(0);
      // …and with no attribution saved at all
      expect(total(owedLinesOf(r, [{ amount: c.full }]))).toBe(0);
    }
  );

  it('(a) 304 paid on 300 + 20 − 16 in two payments, either attributed or not: nothing owed', () => {
    const c = CASES.find((x) => x.name.startsWith('(a) a credit of 16'));
    const r = row(c);
    const first = { amount: 100, allocation: autoSpreadAllocation(100, owedLinesOf(r, [])) };
    expect(amounts(owedLinesOf(r, [first]))).toEqual([
      ['preTax:0', 200],
      ['building:0', 4]
    ]);
    const second = {
      amount: 204,
      allocation: autoSpreadAllocation(204, owedLinesOf(r, [first]))
    };
    expect(second.allocation.map((a) => [a.lineKey, a.amount])).toEqual([
      ['preTax:0', 200],
      ['building:0', 4]
    ]);
    expect(total(owedLinesOf(r, [first, second]))).toBe(0);
    expect(total(owedLinesOf(r, [{ amount: 100 }, { amount: 204 }]))).toBe(0);
  });

  it('(a) a payment saved BEFORE the credit arrived, attributed to the whole 20: nothing owed', () => {
    const c = CASES.find((x) => x.name.startsWith('(a) a credit of 16'));
    const saved = [
      {
        amount: 312,
        allocation: [
          { category: 'rent', lineKey: 'preTax:0', amount: 300 },
          { category: 'buildingCharge', lineKey: 'building:0', amount: 12 }
        ]
      }
    ];
    expect(total(owedLinesOf(row(c), saved))).toBe(0);
  });

  it('(g) a month that bills VAT keeps the window’s VAT rule: attributions only', () => {
    const c = CASES.find((x) => x.name.startsWith('(g) a month that bills VAT:'));
    const saved = [
      {
        amount: 150,
        allocation: [{ category: 'rent', lineKey: 'preTax:0', amount: 100 }]
      }
    ];
    expect(amounts(owedLinesOf(row(c), saved))).toEqual([
      ['preTax:0', 200],
      ['building:0', 4]
    ]);
  });

  it('a row whose building lines are not a list lists none', () => {
    const c = CASES.find((x) => x.name.startsWith('(a) a credit of 16'));
    for (const buildingCharges of [undefined, null, 'x', {}]) {
      const r = { ...row(c), buildingCharges, totalToPay: 300 };
      expect(amounts(computeOwedLines(r))).toEqual([['preTax:0', 300]]);
    }
  });
});

// R3b: the express drawer offers what the server records (`_expressNetOwed`, the same
// table: the api's creditLineOwed.test.js checks the server's side and each row).
describe('the express drawer (utils/expressOwed.js)', () => {
  const { expressCases: EXPRESS_CASES } = JSON.parse(
    fs.readFileSync(
      path.join(
        __dirname,
        '../../../../services/api/src/__tests__/fixtures/creditLine.cases.json'
      ),
      'utf8'
    )
  );
  it.each(EXPRESS_CASES.map((c) => [c.name, c]))('express drawer: %s', (_name, c) => {
    const { monthly, carry } = expressOwed(JSON.parse(JSON.stringify(c.row)));
    expect({ monthlyOwed: monthly, previousOwed: carry }).toEqual(c.express);
  });
});

const SHARED = JSON.parse(
  fs.readFileSync(
    path.join(
      __dirname,
      '../../../../services/api/src/__tests__/fixtures/creditLine.cases.json'
    ),
    'utf8'
  )
);

// R5: a rent WITHOUT a credit line is read exactly as on the main branch, at the
// half-cent edges of what it carries in too (the main branch's answers are pinned in the
// table from 5cb1e4c9's own paymentAllocation.js).
describe('half a cent carried in, no credit line: as on the main branch', () => {
  it.each(SHARED.subCentCases.map((c) => [c.name, c]))('half-cent edge: %s', (_name, c) => {
    const r = () => JSON.parse(JSON.stringify(c.row));
    expect(amounts(computeOwedLines(r()))).toEqual(c.main.lines);
    expect(listsWholeBill(r())).toBe(c.main.whole);
    expect(amounts(owedLinesOf(r(), [{ amount: 100 }]))).toEqual(c.main.owed);
  });
});

// R6: on a month that bills VAT a credit line the expense lines absorb reads exactly as the
// same month with its expense lines netted and no credit line, before and after every
// saved payment (the window has no VAT line there, as on the main branch).
describe('a VAT month reads as its twin', () => {
  it.each(SHARED.vatCases.map((c) => [c.name, c]))('VAT month: %s', (_name, c) => {
    const r = (x) => JSON.parse(JSON.stringify(x));
    expect(amounts(owedLinesOf(r(c.row), r(c.saved)))).toEqual(c.window);
    expect(amounts(owedLinesOf(r(c.twinRow), r(c.saved)))).toEqual(c.window);
  });
});

// R7: the excess of a credit line is taken off the lines only where they hold the month's
// whole bill (the condition of a carried credit); any other month reads as its twin.
describe('a month whose lines are not its whole bill', () => {
  it.each(SHARED.notWholeCases.map((c) => [c.name, c]))('not whole: %s', (_name, c) => {
    const r = (x) => JSON.parse(JSON.stringify(x));
    expect(listsWholeBill(r(c.row))).toBe(c.whole);
    expect(amounts(computeOwedLines(r(c.row)))).toEqual(c.window);
    if (!c.whole) {
      expect(amounts(computeOwedLines(r(c.twinRow)))).toEqual(c.window);
    }
  });
});

// R9: a rent holding sub-cent figures (none is stored; the engine writes cents) lists ROUNDED
// lines against a ROUNDED total, so it can read a cent off what the screen shows, on the main
// branch as with this change. Pinned as what it is.
describe('a sub-cent rent with a credit line', () => {
  it.each(SHARED.subCentCreditCases.map((c) => [c.name, c]))('sub-cent rent: %s', (_name, c) => {
    const r = () => JSON.parse(JSON.stringify(c.row));
    expect(Math.round(c.row.totalToPay * 100) / 100).toBe(c.shown);
    expect(listsWholeBill(r())).toBe(c.whole);
    expect(amounts(computeOwedLines(r()))).toEqual(c.window);
    const { monthly, carry } = expressOwed(JSON.parse(JSON.stringify(c.expressRow)));
    expect({ monthlyOwed: monthly, previousOwed: carry }).toEqual(c.express);
  });
});
