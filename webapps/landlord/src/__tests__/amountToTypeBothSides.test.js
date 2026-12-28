/**
 * AMOUNT-G-2: the screens' side of ONE rule (the api's is billparser/amounttotype.ts, held to the
 * same table by services/api/src/__tests__/amountToTypeBothSides.test.js): which bill is typed on
 * its card (utils/inboxReason.js), and what its boxes hold (utils/billExpensePrefill.js typedBill:
 * the monthly panel's reading of an amount box, more than 0, at most 1.000.000).
 */
import { amountToType, amountToTypeOf } from '../utils/inboxReason';
import { typedAmountText, typedBill } from '../utils/billExpensePrefill';

const fs = require('fs');
const path = require('path');

const CASES = JSON.parse(
  fs.readFileSync(
    path.join(
      __dirname,
      '../../../../services/api/src/__tests__/fixtures/amountToType.cases.json'
    ),
    'utf8'
  )
);
const shapeOf = (p) => {
  const out = { ...CASES.base, ...p };
  for (const k of Object.keys(out)) if (out[k] === '<absent>') delete out[k];
  return out;
};

describe('the rule, on the stored shapes of the table (screens)', () => {
  for (const c of CASES.rule) {
    it(`${c.name}: ${c.expected ? 'typed on its card' : 'not'}`, () => {
      expect(amountToTypeOf(shapeOf(c.p))).toBe(c.expected);
    });
  }
  it('the bell: only an item the bot read in part', () => {
    const parsed = shapeOf({});
    expect(amountToType({ readReason: 'partial', parsed })).toBe(true);
    for (const readReason of [undefined, null, '', 'notSupported', 'partialNotCompletable']) {
      expect(amountToType({ readReason, parsed })).toBe(false);
    }
    expect(amountToType({ readReason: 'partial' })).toBe(false);
    expect(amountToType(null)).toBe(false);
  });
});

describe('what the boxes hold (typedBill), the same table', () => {
  for (const c of CASES.typed) {
    it(`${c.name}`, () => {
      const got = typedBill(c.provider, c.amount, c.prior);
      expect(got.ready).toBe(c.expected.ready);
      expect(got.refused).toBe(c.expected.refused);
      expect(got.totalAmount).toBe(c.expected.totalAmount);
      expect(got.chargeableAmount).toBe(c.expected.chargeableAmount);
      expect(got.prior).toBe(c.expected.prior);
    });
  }
  it('a box never typed is empty, not refused', () => {
    expect(typedBill('deh', undefined, undefined)).toMatchObject({ ready: false, refused: null });
    expect(typedBill('eydap', undefined, undefined)).toMatchObject({ ready: false, refused: null });
  });
  it('what a ready card sends is what the table says the server records', () => {
    for (const c of CASES.typed.filter((x) => x.sent)) {
      const got = typedBill(c.provider, c.amount, c.prior);
      const sent = {
        typedAmount: got.totalAmount,
        ...(c.provider === 'eydap' ? { typedPriorBalance: got.prior } : {})
      };
      expect(sent).toEqual(c.sent);
    }
  });
});

// R4 (review of AMOUNT-G-2): the ONE reading of a typed box's text, the server's centsOfText's table
describe('R4: the text of a box, as an amount is written in Greek (screens)', () => {
  for (const c of CASES.text) {
    it(`«${c.text}»: ${c.cents === 'invalid' ? 'no amount' : c.cents === null ? 'nothing typed' : c.cents}`, () => {
      const got = typedAmountText(c.text);
      if (c.cents === 'invalid') expect(got).toBeNaN();
      else if (c.cents === null) expect(got).toBeNull();
      else expect(Math.round(got * 100)).toBe(c.cents);
    });
  }
  it('a box that holds no amount as written in Greek is refused, whatever the shared reader would make of it', () => {
    for (const c of CASES.text.filter((x) => x.cents === 'invalid')) {
      expect([c.text, typedBill('deh', c.text, '').refused]).toEqual([c.text, 'amount']);
      expect([c.text, typedBill('eydap', '100', c.text).refused]).toEqual([c.text, 'prior']);
    }
  });
});
