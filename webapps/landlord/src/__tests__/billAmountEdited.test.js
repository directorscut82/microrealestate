/**
 * WHAT IS DIVIDED IS WHAT THE CARD SAYS (order NOVA, amendment N5).
 *
 * A bill with a previous balance (ΕΥΔΑΠ, NOVA) states what is to be PAID and what THIS
 * bill charges; the card shows the first in «Ποσό» and a note that the tenants are
 * charged only the second. The rule of the import window, one function for the note and
 * for the figure sent to the api:
 *   · «Ποσό» equal to the amount the app read → this bill's amount is divided, note shown;
 *   · «Ποσό» changed → the typed amount is divided, the note is not shown (not true then);
 *   · the read amount typed back → the first state again.
 * Compared in CENTS, not as text. Invented amounts: 50,00 to pay, 40,00 this bill.
 */
import { amountEdited } from '../utils/billExpensePrefill';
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

describe('the window uses it for BOTH the note and the figure it sends', () => {
  const fs = require('fs');
  const path = require('path');
  const dialog = fs.readFileSync(
    path.join(__dirname, '../components/buildings/BillImportDialog.js'),
    'utf8'
  );

  it('the note: shown only while «Ποσό» is the amount read', () => {
    expect(dialog).toMatch(
      /const edited = amountEdited\(amountOverride, parsed\.totalAmount\);\s*const hasArrears = priorBalance > 0\.005 && !edited;/
    );
  });

  it('the figure sent: this bill’s amount only while «Ποσό» is the amount read', () => {
    expect(dialog).toMatch(
      /chargeableAmount: amountEdited\(\s*amountOverrides\[r\._uid\],\s*r\.parsed\.totalAmount\s*\)\s*\?\s*undefined\s*:\s*r\.parsed\.chargeableAmount/
    );
  });
});

/** The shares the api stores for the three states, on invented thousandths 400 / 350 / 250. */
describe('the shares that follow', () => {
  // What the confirm sends to be divided: this bill's 40 while «Ποσό» is the read 50,
  // else the typed figure (the dialog sends no chargeableAmount, so the api divides it).
  const sent = (typed) =>
    amountEdited(typed, READ) ? parseGreekMoney(typed) : 40;
  const shares = (amount) =>
    [400, 350, 250].map((t) => Math.round(amount * t) / 1000);

  it('untouched → 16 / 14 / 10 of this bill’s 40', () => {
    expect(shares(sent(undefined))).toEqual([16, 14, 10]);
  });
  it('changed to 45 → 18 / 15,75 / 11,25 of the typed 45', () => {
    expect(shares(sent('45,00'))).toEqual([18, 15.75, 11.25]);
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
