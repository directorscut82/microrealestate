/**
 * WHAT A TYPED AMOUNT MEANS (order MONEYIN).
 *
 * Every money box that reads typed text goes through `parseGreekMoney` (the bill card's
 * «Ποσό», the receipts window's «Ποσό»). The rules:
 *   R1 a sign anywhere (a minus or a dash of any kind, or parentheses) → not a number: a
 *      credit note typed «-50» must be refused, never recorded as +50;
 *   R2 no comma, dots grouping digits in threes → thousands: «1.234» is 1234, the way the
 *      app itself prints one thousand («1.234,00 €»);
 *   R3 no dot, one comma then exactly three digits («1,234») → not a number: Greek 1,234
 *      or English one thousand cannot be told apart, and money has no third decimal;
 *   R4 everything else as before.
 * Invented amounts only.
 */
import { amountEdited } from '../utils/billExpensePrefill';
import {
  formatMoneyBox,
  parseGreekMoney,
  readMoneyBox
} from '../utils/numberformat';

const NAN = 'NaN';
const read = (text) => {
  const n = parseGreekMoney(text);
  return Number.isNaN(n) ? NAN : n;
};

describe('R1 — a sign means «not a number»', () => {
  it.each([
    '-50',
    '-84,50',
    '- 50',
    '50-',
    '50-60',
    '−50',
    '\u201050',
    '\u201150',
    '\u201250',
    '–50',
    '—50',
    '\uFE6350',
    '\uFF0D50',
    '(50)',
    '(84,50 €)',
    '( 1.234,56 )',
    '-0,00',
    '-1.234',
    '-1.234,56',
    '-1,234.56',
    '50 €-'
  ])('«%s» → NaN', (text) => {
    expect(read(text)).toBe(NAN);
  });

  it('«+50» stays as before: 50 (a plus does not flip a charge)', () => {
    expect(read('+50')).toBe(50);
  });
});

describe('R2 — no comma: dots grouping digits in threes are thousands', () => {
  it.each([
    ['1.234', 1234],
    ['12.345', 12345],
    ['123.456', 123456],
    ['12.345.678', 12345678],
    ['1.000', 1000],
    ['50.001', 50001],
    ['1.234 €', 1234],
    [' 1.234 ', 1234]
  ])('«%s» → %s', (text, n) => {
    expect(read(text)).toBe(n);
  });

  it.each([
    ['50.5', 50.5],
    ['50.50', 50.5],
    ['1234.5', 1234.5],
    ['0.5', 0.5],
    ['0.50', 0.5],
    // a first group starting with 0 is never a thousands group: a decimal as before
    ['0.500', 0.5],
    ['0.050', 0.05],
    ['0.123', 0.123],
    ['1234.567', 1234.567]
  ])('anything else with one dot stays a decimal: «%s» → %s', (text, n) => {
    expect(read(text)).toBe(n);
  });
});

describe('R3 — no dot: one comma then exactly three digits is «not a number»', () => {
  it.each(['1,234', '50,001', '999,999', '1,234 €'])('«%s» → NaN', (text) => {
    expect(read(text)).toBe(NAN);
  });

  it.each([
    ['0,500', 0.5],
    ['0,005', 0.005],
    ['0,004', 0.004],
    ['1234,567', 1234.567]
  ])(
    'a leading 0 or four digits before the comma stays as before: «%s» → %s',
    (text, n) => {
      expect(read(text)).toBe(n);
    }
  );

  it('«1,234,567» stays as before: NaN', () => {
    expect(read('1,234,567')).toBe(NAN);
  });
});

describe('R4 — everything else as before', () => {
  it.each([
    ['120,00', 120],
    ['1.234,56', 1234.56],
    ['1,234.56', 1234.56],
    ['50,5', 50.5],
    ['50,50', 50.5],
    ['120,00 €', 120],
    ['  120,00  ', 120],
    ['1 234,56', 1234.56],
    ['50', 50],
    ['0', 0],
    ['50,0010', 50.001]
  ])('«%s» → %s', (text, n) => {
    expect(read(text)).toBe(n);
  });

  it.each(['', '   ', 'abc', '€', null, undefined])('«%s» → NaN', (text) => {
    expect(read(text)).toBe(NAN);
  });
});

describe('the bill card: a text that is now NaN is an edit, which the confirm refuses', () => {
  it.each(['-50', '1,234', '50,001', '(50)'])(
    'amountEdited(«%s», 50) → true',
    (text) => {
      expect(amountEdited(text, 50)).toBe(true);
    }
  );
  it('«50.001» is fifty thousand and one: an edit too', () => {
    expect(amountEdited('50.001', 50)).toBe(true);
  });
});

describe('random round-trip', () => {
  // A small seeded generator, so a failure names the same amount on every run.
  let seed = 20261225;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const group = (intPart, sep) =>
    String(intPart).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  // cents from 1 to 999999999 (0,01 to 9.999.999,99); every tenth one under 1,00 €
  const randomCents = () =>
    rnd() < 0.1
      ? 1 + Math.floor(rnd() * 99)
      : 1 + Math.floor(rnd() * 999999999);

  const printings = (cents) => {
    const intPart = Math.floor(cents / 100);
    const dec2 = String(cents % 100).padStart(2, '0');
    const out = [];
    for (const grouped of [false, true]) {
      const gi = grouped ? group(intPart, '.') : String(intPart);
      const ei = grouped ? group(intPart, ',') : String(intPart);
      out.push([`${gi},${dec2}`, cents]);
      out.push([`${ei}.${dec2}`, cents]);
      if (cents % 10 === 0) {
        out.push([`${gi},${dec2[0]}`, cents]);
        out.push([`${ei}.${dec2[0]}`, cents]);
      }
      if (cents % 100 === 0) out.push([gi, cents]);
    }
    return out;
  };

  it('every amount printed the Greek way or the English way with decimals reads back as itself', () => {
    const wrong = [];
    for (let i = 0; i < 4000; i++) {
      for (const [text, cents] of printings(randomCents())) {
        const n = parseGreekMoney(text);
        if (
          !(Math.round(n * 100) === cents && Math.abs(n * 100 - cents) < 1e-6)
        )
          wrong.push(`${text} → ${n}`);
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  it('the amounts under 1,00 € the edges touch read back too', () => {
    expect(['0,50', '0.50', '0,5', '0.5', '0,01', '0.01'].map(read)).toEqual([
      0.5, 0.5, 0.5, 0.5, 0.01, 0.01
    ]);
  });

  it('every printed amount with a sign is NaN', () => {
    const SIGNS = [
      '-',
      '\u2212',
      '\u2010',
      '\u2011',
      '\u2012',
      '\u2013',
      '\u2014',
      '\uFE63',
      '\uFF0D'
    ];
    const wrong = [];
    for (let i = 0; i < 1000; i++) {
      for (const [text] of printings(randomCents())) {
        const sign = SIGNS[Math.floor(rnd() * SIGNS.length)];
        for (const signed of [
          `${sign}${text}`,
          `${sign} ${text} €`,
          `${text}${sign}`,
          `(${text})`
        ]) {
          if (!Number.isNaN(parseGreekMoney(signed))) wrong.push(signed);
        }
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  });
});

// NUMBOX: the amount boxes of the expense form and of the monthly panel. What a box reads
// (`readMoneyBox`: parseGreekMoney, and money has cents) and what it shows for a stored
// number (`formatMoneyBox`: read back as the same number).
describe('readMoneyBox — what an amount box reads', () => {
  it.each([
    ['1.234', 1234],
    ['1.234,56', 1234.56],
    ['1234,56', 1234.56],
    ['50,5', 50.5],
    ['50.5', 50.5],
    ['0,5', 0.5],
    ['0,50', 0.5],
    ['100', 100],
    ['0', 0],
    ['10.000.000', 10000000]
  ])('«%s» → %p', (text, n) => {
    expect(readMoneyBox(text)).toBe(n);
  });

  it.each([
    '0,005',
    '50,555',
    '1.234,567',
    '1,234',
    '12,345',
    '-50',
    '−50',
    '(50)',
    'abc',
    '0,0000001'
  ])('«%s» → not a number', (text) => {
    expect(readMoneyBox(text)).toBeNaN();
  });

  it.each(['', '   '])(
    'an emptied box («%s») is the caller’s, not a refusal',
    (text) => {
      expect(readMoneyBox(text)).toBeNull();
    }
  );
});

describe('formatMoneyBox — what a box shows for a stored number', () => {
  const STORED = [100, 50.5, 1234.56, 0.5, 0, 10000000, 1.234, 1.23456];
  it.each(STORED)('%p: plain, a decimal comma in Greek, no grouping', (n) => {
    expect(formatMoneyBox('el', n)).toBe(String(n).replace('.', ','));
  });
  it.each(STORED)('%p: a point in the other languages', (n) => {
    for (const locale of ['en', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR']) {
      expect(formatMoneyBox(locale, n)).toBe(String(n));
    }
  });
  it.each([100, 50.5, 1234.56, 0.5, 0, 10000000])(
    '%p shown is read back as itself',
    (n) => {
      expect(readMoneyBox(formatMoneyBox('el', n))).toBe(n);
      expect(readMoneyBox(formatMoneyBox('en', n))).toBe(n);
    }
  );
  it('nothing stored: an empty box', () => {
    expect(formatMoneyBox('el', undefined)).toBe('');
    expect(formatMoneyBox('el', null)).toBe('');
    expect(formatMoneyBox('el', '')).toBe('');
  });
});
