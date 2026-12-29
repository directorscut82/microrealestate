/**
 * CARD-Q part 1: the screens' side of ONE table (services/api/src/__tests__/fixtures/codeAmount.cases.json):
 * the api says the amount a bill's payment code carries (billparser/codeamount.ts, proved by the api's
 * codeAmount.test.js on the same `code` cases); the card says «Ο κωδικός πληρωμής αφορά …» under the
 * code only when that amount is known and is not, to the cent, the amount on the card
 * (utils/paymentCodeAmount.js): the typed one when it is a valid amount, the one in the window's box
 * of an accepted card, the one shown read-only, or the STORED one on the card of a copy that charges
 * it. For ΕΥΔΑΠ «Ποσό» (the payable), never what the tenants pay.
 */
import { amountOnCard, codeAmountSaid } from '../utils/paymentCodeAmount';

const fs = require('fs');
const path = require('path');

const CASES = JSON.parse(
  fs.readFileSync(
    path.join(
      __dirname,
      '../../../../services/api/src/__tests__/fixtures/codeAmount.cases.json'
    ),
    'utf8'
  )
);
const codeCents = (name) => CASES.code.find((c) => c.name === name).cents;
// the card of each kind, as BillReadFields is given it
const cardOf = (card) =>
  card.kind === 'typing'
    ? { typing: true, amountOverride: card.text }
    : card.kind === 'window'
      ? { amountOverride: card.text, read: card.read }
      : card.kind === 'readOnly'
        ? { readOnly: true, read: card.read }
        : { readOnly: true, read: card.read, stored: card.stored };

describe('the line under the payment code (screens), the table', () => {
  for (const c of CASES.line) {
    it(`code line: ${c.name}: ${c.said === null ? 'no line' : `«αφορά» ${c.said} cents`}`, () => {
      expect(codeAmountSaid(codeCents(c.code), amountOnCard(cardOf(c.card)))).toBe(c.said);
    });
  }
  it('code line: the table says the line and no line, for every kind of card', () => {
    for (const kind of ['typing', 'window', 'readOnly', 'stored']) {
      const of = CASES.line.filter((c) => c.card.kind === kind);
      expect([kind, of.some((c) => c.said !== null), of.some((c) => c.said === null)]).toEqual([kind, true, true]);
    }
  });
  it('code line: an amount of the code that is no whole number of cents says nothing', () => {
    for (const cents of [undefined, null, NaN, -1, 100.5, '10000', Infinity]) {
      expect(codeAmountSaid(cents, 105)).toBeNull();
    }
  });
  it('code line: a card with no amount says nothing', () => {
    for (const amount of [undefined, null, NaN, Infinity]) {
      expect(codeAmountSaid(10000, amount)).toBeNull();
    }
  });
  it('code line: a read 0,00 is the card\'s amount (R4): said under a code of 100,00, and not under a code of 0,00', () => {
    expect([codeAmountSaid(10000, 0), codeAmountSaid(0, 0)]).toEqual([10000, null]);
    expect([
      amountOnCard({ readOnly: true, read: 0 }),
      amountOnCard({ read: 0 }),
      amountOnCard({ read: 0, amountOverride: '' }),
      amountOnCard({ readOnly: true, read: null }),
      amountOnCard({ readOnly: true, read: undefined }),
      amountOnCard({ readOnly: true, read: '' })
    ]).toEqual([0, 0, 0, null, null, null]);
  });
  it('code line: the accepted card\'s box holds no amount for a text that is none as written (R4: no new warning), and is read as nas reads it', () => {
    for (const text of ['1e2', '12a', '€100', '1 000,00', '-5', '1,234']) {
      expect([text, amountOnCard({ read: 100, amountOverride: text })]).toEqual([text, null]);
    }
    for (const [text, n] of [['12', 12], ['100,5', 100.5], ['1.234,56', 1234.56], ['1.234', 1234], ['100.50', 100.5], ['100 €', 100], ['0,00', 0]]) {
      expect([text, amountOnCard({ read: 100, amountOverride: text })]).toEqual([text, n]);
    }
  });
});
