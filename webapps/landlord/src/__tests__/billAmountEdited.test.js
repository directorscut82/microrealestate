/**
 * WHAT IS DIVIDED IS WHAT THE CARD SAYS (order NOVA, amendment N5; order BILLAMOUNT, the
 * owner's decision D2 of 25/12/2026).
 *
 * A bill with a previous balance (ΕΥΔΑΠ, NOVA) states what is to be PAID and what THIS
 * bill charges; the card shows the first in «Ποσό» and a note that the tenants are
 * charged only the second. The rule of the import window, one function for the note and
 * for the figure sent to the api (`chargeableOf`):
 *   · «Ποσό» equal to the amount the app read → this bill's amount is divided, note shown;
 *   · «Ποσό» changed → the typed amount minus the previous balance the read kept apart is
 *     divided, and the note stays with that figure (D2; it used to disappear, and the
 *     whole typed amount, the previous balance included, was divided);
 *   · the read amount typed back → the first state again.
 * Compared in CENTS, not as text. Invented amounts: 50,00 to pay, 40,00 this bill.
 */
import { amountEdited, chargeableOf } from '../utils/billExpensePrefill';
import { parseGreekMoney } from '../utils/numberformat';

const READ = 50;

describe('amountEdited — has the landlord changed «Ποσό» from the amount read?', () => {
  it('untouched: not changed', () => {
    expect(amountEdited(undefined, READ)).toBe(false);
  });

  it.each(['50', '50,00', '50.00', ' 50,0 ', '50,0010'])(
    'the read amount typed back as «%s»: not changed',
    (typed) => {
      expect(amountEdited(typed, READ)).toBe(false);
    }
  );

  it('«50,001» is refused, not read as the amount (order MONEYIN, R3)', () => {
    // One comma and exactly three digits cannot be told apart, so it is refused, not guessed.
    expect(parseGreekMoney('50,001')).toBeNaN();
    expect(amountEdited('50,001', READ)).toBe(true);
  });

  it.each(['45,00', '40,00', '50,01', '1.050,00'])('«%s»: changed', (typed) => {
    expect(amountEdited(typed, READ)).toBe(true);
  });

  it.each(['', '   '])(
    'emptied «%s»: NOT a change — the amount as read (the confirm sends the read amount)',
    (typed) => {
      expect(amountEdited(typed, READ)).toBe(false);
    }
  );

  it('an unreadable value «abc» is a change (the confirm refuses it)', () => {
    expect(amountEdited('abc', READ)).toBe(true);
  });
});

describe('the window uses ONE function for BOTH the note and the figure it sends', () => {
  const fs = require('fs');
  const path = require('path');
  const dialog = fs.readFileSync(
    path.join(__dirname, '../components/buildings/BillImportDialog.js'),
    'utf8'
  );

  it('the note: its figure is chargeableOf’s, shown while there is one (BILLAMOUNT: was «only while «Ποσό» is the amount read»)', () => {
    expect(dialog).toMatch(
      /const arrearsCurrent = chargeableOf\(amountOverride, parsed\)\.note;\s*const hasArrears = priorBalance > 0\.005 && arrearsCurrent !== null;/
    );
    expect(dialog).toMatch(/current: formatNumber\(arrearsCurrent\)/);
  });

  it('the figure sent: chargeableOf’s (BILLAMOUNT: was «undefined once «Ποσό» is changed»)', () => {
    expect(dialog).toMatch(
      /chargeableAmount: chargeableOf\(amountOverrides\[r\._uid\], r\.parsed\)\s*\.chargeableAmount,/
    );
  });
});

/** The shares the api stores for the three states, on invented thousandths 400 / 350 / 250. */
describe('the shares that follow', () => {
  // What the confirm sends to be divided: this bill's 40 while «Ποσό» is the read 50; a
  // changed figure minus the 10 the read kept apart (D2).
  const READ_BILL = {
    totalAmount: READ,
    chargeableAmount: 40,
    priorBalance: 10
  };
  const sent = (typed) => chargeableOf(typed, READ_BILL).chargeableAmount;
  const shares = (amount) =>
    [400, 350, 250].map((t) => Math.round(amount * t) / 1000);

  it('untouched → 16 / 14 / 10 of this bill’s 40', () => {
    expect(shares(sent(undefined))).toEqual([16, 14, 10]);
  });
  it('changed to 45 → 14 / 12,25 / 8,75 of the typed 45 less the 10 apart (BILLAMOUNT: was 18 / 15,75 / 11,25 of the whole 45)', () => {
    expect(shares(sent('45,00'))).toEqual([14, 12.25, 8.75]);
  });
  it('emptied → 16 / 14 / 10, the untouched state, never 20 / 17,50 / 12,50', () => {
    expect(shares(sent(''))).toEqual([16, 14, 10]);
  });
  it('the read 50 typed back → 16 / 14 / 10 again, never 20 / 17,50 / 12,50', () => {
    expect(shares(sent('50,00'))).toEqual([16, 14, 10]);
  });
});

describe('the card names a missing date in Greek, not by its code (N3)', () => {
  const fs = require('fs');
  const path = require('path');
  const dialog = fs.readFileSync(
    path.join(__dirname, '../components/buildings/BillImportDialog.js'),
    'utf8'
  );
  const el = JSON.parse(
    fs.readFileSync(
      path.join(__dirname, '../../locales/el/common.json'),
      'utf8'
    )
  );
  const at = dialog.indexOf('const MISSING_FIELD_LABEL');
  const map = Object.fromEntries(
    [
      ...dialog
        .slice(at, dialog.indexOf('};', at))
        .matchAll(/^\s*(\w+):\s*'([^']+)'/gm)
    ].map((m) => [m[1], m[2]])
  );

  it.each([
    ['issueDate', 'Ημερομηνία έκδοσης'],
    ['dueDate', 'Ημερομηνία λήξης']
  ])('«%s» is listed as «%s»', (code, greek) => {
    expect(el[map[code]]).toBe(greek);
  });
});

// MONEY-TEXT (order of 30/12/2026): the accepted card's «Ποσό» was read with a letter or a
// sign stripped out («12abc34» sent 1234, «50o» was the amount read). It is a text that is no
// amount now, as «-50» is: a change, which the confirm refuses.
describe('MONEY-TEXT — «Ποσό» with a letter or a sign: unreadable, as «-50»', () => {
  const PRIOR_BILL = { totalAmount: READ, chargeableAmount: 40, priorBalance: 10 };
  it.each(['1o0', '12abc34', '1e2', '12,5o', '50o', '50,00x', '5Ο', '50ο', '+50', '50%', '5€0', '€€50'])(
    '«%s»: no amount, a change, nothing apart sent — as «-50»',
    (typed) => {
      expect(parseGreekMoney(typed)).toBeNaN();
      expect(amountEdited(typed, READ)).toBe(true);
      expect(chargeableOf(typed, PRIOR_BILL)).toEqual(chargeableOf('-50', PRIOR_BILL));
    }
  );
  it.each(['50 €', '€ 50', '€50', ' 50,00\u00a0€ '])(
    'the read amount typed back as «%s»: not changed, as before',
    (typed) => {
      expect(amountEdited(typed, READ)).toBe(false);
    }
  );
  it('the window\u2019s confirm reads the box with parseGreekMoney and refuses what is not a number', () => {
    const dialog = require('fs').readFileSync(
      require('path').join(__dirname, '../components/buildings/BillImportDialog.js'),
      'utf8'
    );
    expect(dialog).toMatch(/return parseGreekMoney\(raw\);/);
    expect(dialog).toMatch(/!Number\.isFinite\(v\) \|\|/);
  });
});

// MONEY-GROUP (order of 02/01/2027): the accepted card's «Ποσό» with a broken grouping was read
// with every dot removed («1.2.3,45» sent 123,45). It is no amount now, as «-50» is.
describe('MONEY-GROUP — «Ποσό» with a broken grouping: unreadable, as «-50»', () => {
  const PRIOR_BILL = { totalAmount: READ, chargeableAmount: 40, priorBalance: 10 };
  it.each(['1.2.3,45', '12.34,56', '1.2345,6', '0.123,45', '1,2,3.45', '12,34.56', '5.0,00'])(
    'MONEY-GROUP «%s»: no amount, a change, nothing apart sent — as «-50»',
    (typed) => {
      expect(parseGreekMoney(typed)).toBeNaN();
      expect(amountEdited(typed, READ)).toBe(true);
      expect(chargeableOf(typed, PRIOR_BILL)).toEqual(chargeableOf('-50', PRIOR_BILL));
    }
  );
  it.each(['50,00', '50.00', '50', ' 50,00 € '])(
    'MONEY-GROUP the read amount typed back as «%s»: not changed, as before',
    (typed) => {
      expect(amountEdited(typed, READ)).toBe(false);
    }
  );
});

// MONEY-SPACE (order of 02/01/2027): «12 34» on the accepted card was read as 1234 (the space thrown
// away). It is no amount now, as «-50» is: a change, which the confirm refuses.
describe('MONEY-SPACE — «Ποσό» with a space that does not group: unreadable, as «-50»', () => {
  const PRIOR_BILL = { totalAmount: READ, chargeableAmount: 40, priorBalance: 10 };
  it.each(['12 34', '5 0', '50 ,00', '1.20 0,55'])(
    'MONEY-SPACE «%s»: no amount, a change, nothing apart sent — as «-50»',
    (typed) => {
      expect(parseGreekMoney(typed)).toBeNaN();
      expect(amountEdited(typed, READ)).toBe(true);
      expect(chargeableOf(typed, PRIOR_BILL)).toEqual(chargeableOf('-50', PRIOR_BILL));
    }
  );
});
