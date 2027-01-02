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
 *   R4 everything else as before;
 *   R5 (order MONEY-TEXT) apart from spaces of every kind and ONE euro sign at the very start
 *      or end, nothing but digits, dots and commas: a letter of any alphabet, an exponent,
 *      «+», «%», «/», an apostrophe, a second euro sign or one in the middle → not a number.
 *      It used to be stripped out before reading: «1o0» was 10, «12abc34» 1234.
 * Invented amounts only.
 */
import { amountEdited, typedAmountText } from '../utils/billExpensePrefill';
import { formatSeedAmount } from '../components/buildings/BillReadFields';
import { amountSent, amountShown } from '../utils/receiptWindow';
import {
  formatMoneyBox,
  formatNumber,
  parseGreekMoney,
  readAmountBoxOrZero,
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

  it('«+50» is not a number either (MONEY-TEXT: a plus is a sign the box does not read)', () => {
    expect(read('+50')).toBe(NAN);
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

// ── MONEY-TEXT (order of 30/12/2026) ────────────────────────────────────────────────────
// Every kind of space JavaScript's \s knows (the white space of Unicode's Zs, the tab and
// line breaks, the byte-order mark): what «spaces of every kind» means here.
const SPACES = [
  '\t', '\n', '\v', '\f', '\r', ' ', '\u00a0', '\u1680', '\u2000', '\u2001', '\u2002',
  '\u2003', '\u2004', '\u2005', '\u2006', '\u2007', '\u2008', '\u2009', '\u200a', '\u2028',
  '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff'
];
// MONEY-SPACE: the four of them that group thousands inside the figures (ordinary, no-break,
// narrow no-break, thin); any other is white space only around them.
const GROUPING_SPACES = [' ', '\u00a0', '\u202f', '\u2009'];

describe('R5 — a text with anything but digits, dots, commas, spaces and one currency token at an end is not a number', () => {
  it.each([
    // the order's four slips of the hand
    '1o0',
    '12abc34',
    '1e2',
    '12,5o',
    // Latin letters
    'l00',
    'O50',
    '5O',
    '1E2',
    '1,2e3',
    'x50',
    'Infinity',
    'NaN',
    '0x10',
    // Greek letters (an omicron for a zero, a capital epsilon for an exponent)
    '1ο0',
    '12,5ο',
    'Ο100',
    '50α',
    '1Ε2',
    '50 ευρώ',
    'ευρώ 50',
    'Ω',
    // signs
    '+50',
    '50+',
    '50%',
    '1/2',
    "1'234,50",
    '1’234,50',
    '50#',
    '50*',
    '50_',
    '50=',
    // a code glued to the figures, in small letters, of two or four letters; a token twice or
    // in the middle
    '12ABC',
    'ABC12',
    '1OOO',
    '12 abc',
    '12 ABCD',
    'ABCD 12',
    'AB 12',
    '12 AB',
    'XAU 12 XAU',
    '12 XAU €',
    'EUR 12 EUR',
    '€ 12 $',
    '12 € 5',
    '1.234 USD,56',
    '12 EUR€',
    '12 eur',
    // euro signs: a second one, one in the middle
    '€€50',
    '50€€',
    '€50€',
    '€ 50 €',
    '5€0',
    '50 € 0',
    '1.2€34',
    // other digits and invisible characters are not ours either
    '٥٠',
    '５０',
    '50\u200b',
    '\u200b50'
  ])('«%s» → NaN', (text) => {
    expect(read(text)).toBe(NAN);
  });

  it.each([
    ['12 €', 12],
    ['€ 12', 12],
    ['€12', 12],
    ['12€', 12],
    ['  12 €  ', 12],
    [' € 12 ', 12],
    ['1 234,50', 1234.5],
    ['1\u00a0234,50', 1234.5],
    ['1\u2009234,50', 1234.5],
    ['1\u202f234,50', 1234.5],
    ['\t50\n', 50],
    ['€\u00a01.234,56', 1234.56],
    ['1.234,56\u00a0€', 1234.56],
    ['1,234.56 €', 1234.56],
    // the app's own printed money in another currency or language (R1 of the review)
    ['1.234,56 $', 1234.56],
    ['EUR 1.234,56', 1234.56],
    ['50 EUR', 50],
    ['EUR 50', 50],
    ['$50', 50],
    ['£50', 50],
    ['US$ 12', 12],
    ['12 $US', 12],
    ['1.234,56 JP¥', 1234.56],
    ['1\u202f234,56 F\u202fCFA', 1234.56],
    ['R$\u00a01.234,56', 1234.56],
    // a currency the app has no sign for, printed by its code (R4 of the second review)
    ['1.234,56 XAU', 1234.56],
    ['XCG 1,234.56', 1234.56],
    ['12 ABC', 12],
    ['ABC 12', 12],
    ['12\u00a0XQZ', 12],
    ['XQZ\u202f1.234,56', 1234.56]
  ])('spaces of every kind and one currency token at an end are read as before: «%s» → %s', (text, n) => {
    expect(read(text)).toBe(n);
  });

  it.each(SPACES.map((s) => [s.codePointAt(0).toString(16)]))(
    'a space U+%s between the figures is read as before when it is one of the four that group thousands (MONEY-SPACE: any other, NaN); around them, as before',
    (hex) => {
      const s = String.fromCodePoint(parseInt(hex, 16));
      expect(read(`1${s}234,50`)).toBe(GROUPING_SPACES.includes(s) ? 1234.5 : NAN);
      expect(read(`${s}50${s}€${s}`)).toBe(50);
    }
  );

  it('the list of spaces is every character \\s matches, no more and no fewer', () => {
    const matched = [];
    for (let cp = 0; cp <= 0xffff; cp++) {
      if (/\s/.test(String.fromCharCode(cp))) matched.push(String.fromCharCode(cp));
    }
    expect(matched).toEqual(SPACES);
  });

  it.each(['1o0', '12abc34', '1e2', '12,5o', '+50', '5€0'])(
    'readMoneyBox «%s» → not a number (the boxes of the form and the panel)',
    (text) => {
      expect(readMoneyBox(text)).toBeNaN();
    }
  );
});

// The function of `nas` (b159c6dd), frozen here: what every text read before this order.
const nasParseGreekMoney = (raw) => {
  const text = String(raw == null ? '' : raw);
  if (/[-\u2010-\u2014\u2212\uFE63\uFF0D()]/.test(text)) return NaN;
  let s = text.replace(/[^\d.,]/g, '');
  if (!s) return NaN;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma < 0 && /^[1-9]\d{0,2}(\.\d{3})+$/.test(s)) {
    return Number(s.replace(/\./g, ''));
  }
  if (lastDot < 0 && /^[1-9]\d{0,2},\d{3}$/.test(s)) return NaN;
  if (lastComma > lastDot) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else if (lastDot > lastComma) {
    s = s.replace(/,/g, '');
  } else {
    s = s.replace(',', '.');
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : NaN;
};

// The app's languages and the currencies an organisation can have, as the organisation form
// lists them (LandlordForm.js), and the runtime's own currencies.
const fs = require('fs');
const path = require('path');
const cc = require('currency-codes');
const getSymbolFromCurrency = require('currency-symbol-map');
const LANDLORD_FORM = fs.readFileSync(
  path.join(__dirname, '../components/organization/LandlordForm.js'),
  'utf8'
);
const FORM_LANGUAGES = [
  ...LANDLORD_FORM.slice(
    LANDLORD_FORM.indexOf('const languages = ['),
    LANDLORD_FORM.indexOf('];', LANDLORD_FORM.indexOf('const languages = ['))
  ).matchAll(/value: '([^']+)'/g)
].map((m) => m[1]);
const CURRENCIES = [
  ...new Set([
    ...cc.data.filter(({ code }) => getSymbolFromCurrency(code)).map(({ code }) => code),
    ...Intl.supportedValuesOf('currency')
  ])
];
// Every currency token the app prints, found by taking the printed number out of its printed
// money (not by the function's own way of building them).
const TOKENS = (() => {
  const out = new Set();
  for (const locale of FORM_LANGUAGES) {
    const figures = new Intl.NumberFormat(locale, { minimumFractionDigits: 2 }).format(1234.56);
    for (const currency of CURRENCIES) {
      out.add(formatNumber(locale, currency, 1234.56).replace(figures, '').trim());
    }
  }
  return [...out];
})();

describe('R5 — the currency tokens come from the app’s own lists', () => {
  it('the languages of the organisation form are the app’s languages (i18n.js)', () => {
    expect([...FORM_LANGUAGES].sort()).toEqual([...require('../../i18n').locales].sort());
  });
  it('the organisation form still offers the currency-codes data that has a symbol', () => {
    expect(LANDLORD_FORM).toMatch(
      /\.\.\.cc\.data\s*\.reduce\(\(acc, \{ code, currency \}\) => \{\s*const symbol = getSymbolFromCurrency\(code\);\s*if \(symbol\) \{/
    );
  });
  it('the table: six languages, every currency, over 200 tokens, none of one Latin letter', () => {
    expect(FORM_LANGUAGES).toHaveLength(6);
    expect(CURRENCIES.length).toBeGreaterThan(160);
    expect(TOKENS.length).toBeGreaterThan(200);
    expect(TOKENS.filter((t) => /^[A-Za-z]$/.test(t) || t === '')).toEqual([]);
  });
});

describe('R5 — a currency the organisation form does not offer is printed by its code and read back', () => {
  it.each(['XAU', 'XCG', 'XQZ'])('%s, in every language, 0,5 / 12 / 1.234,56 / 1.234.567,89', (currency) => {
    const wrong = [];
    for (const locale of FORM_LANGUAGES) {
      for (const value of [0.5, 12, 1234.56, 1234567.89]) {
        const text = formatNumber(locale, currency, value);
        if (parseGreekMoney(text) !== value) wrong.push(`${locale} «${text}»`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('R5 — a sign that holds a dot (French «Cg.») is read as the money printed', () => {
  it('«1 234,56 Cg.» → 1234.56 (the main branch read 123456 out of it)', () => {
    const text = '1\u202f234,56\u00a0Cg.';
    expect(read(text)).toBe(1234.56);
    expect(nasParseGreekMoney(text)).toBe(123456);
  });
});

describe('R5 — the app’s own printed money reads back, every language × every currency', () => {
  it.each([0.5, 12, 1234.56, 1234567.89])('formatNumber(language, currency, %p) → itself', (value) => {
    const wrong = [];
    let read = 0;
    for (const locale of FORM_LANGUAGES) {
      for (const currency of CURRENCIES) {
        const text = formatNumber(locale, currency, value);
        const { maximumFractionDigits } = new Intl.NumberFormat(locale, {
          style: 'currency',
          currency,
          minimumFractionDigits: 2
        }).resolvedOptions();
        const f = 10 ** maximumFractionDigits;
        if (parseGreekMoney(text) !== Math.round(value * f) / f) wrong.push(`${locale} ${currency} «${text}»`);
        read++;
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(read).toBe(FORM_LANGUAGES.length * CURRENCIES.length);
  });
  it.each([
    '1o0',
    '12abc34',
    '1e2',
    '12,5o',
    '12ABC',
    '1OOO',
    '12 abc',
    '12 ABCD',
    'AB 12',
    'EUR 12 EUR',
    '12 € 5'
  ])(
    'the slips stay refused: «%s» → NaN',
    (text) => {
      expect(read(text)).toBe(NAN);
    }
  );
});

// What may stand around the figures, said character by character: digits, dots, commas and
// spaces, and ONE token of TOKENS at the very start or the very end. The figures, or null.
const figuresAllowed = (text) => {
  const isFigure = (c) => SPACES.includes(c) || '0123456789.,'.includes(c);
  if ([...text].every(isFigure)) return text;
  const body = text.trim();
  for (const t of TOKENS) {
    if (body.startsWith(t) && [...body.slice(t.length)].every(isFigure)) return body.slice(t.length);
    if (body.endsWith(t) && [...body.slice(0, body.length - t.length)].every(isFigure))
      return body.slice(0, body.length - t.length);
  }
  // or three capital Latin letters, a space between them and the figures
  const capital = (c) => c >= 'A' && c <= 'Z';
  const chars = [...body];
  if (chars.length > 3 && chars.slice(0, 3).every(capital) && SPACES.includes(chars[3]) && chars.slice(3).every(isFigure))
    return chars.slice(3).join('');
  const n = chars.length;
  if (n > 3 && chars.slice(n - 3).every(capital) && SPACES.includes(chars[n - 4]) && chars.slice(0, n - 3).every(isFigure))
    return chars.slice(0, n - 3).join('');
  return null;
};

// MONEY-GROUP, said group by group: with both a dot and a comma among the figures, the last of
// them is the decimal mark, and what is before it is a first group of one to three digits not
// beginning with 0, then one or more groups of exactly three digits, each after the OTHER mark.
// Anything else with both marks is a broken grouping (true); one mark or none: false.
const groupingBroken = (figures) => {
  const s = String(figures).replace(/[^\d.,]/g, '');
  if (!s.includes('.') || !s.includes(',')) return false;
  const decimal = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
  const other = decimal === '.' ? ',' : '.';
  const [first, ...rest] = s.slice(0, s.lastIndexOf(decimal)).split(other);
  const digits = (g) => g.length > 0 && [...g].every((c) => c >= '0' && c <= '9');
  const grouped =
    rest.length > 0 &&
    digits(first) &&
    first.length <= 3 &&
    first[0] !== '0' &&
    rest.every((g) => digits(g) && g.length === 3);
  return !grouped;
};

// MONEY-SPACE, said character by character: with the outer white space off, white space inside
// the figures must be one of the four grouping spaces, each between groups of the whole part (a
// first one of one to three digits not beginning with 0, then exactly three), with no dot or
// comma among them; after the last group nothing, a comma and one or more digits, or a dot and
// one or two. Anything else with white space inside: true; none inside: false.
const spacingBroken = (figures) => {
  const chars = [...String(figures).trim()];
  if (!chars.some((c) => SPACES.includes(c))) return false;
  const isDigit = (c) => c >= '0' && c <= '9';
  const at = chars.findIndex((c) => c === '.' || c === ',');
  const whole = at < 0 ? chars : chars.slice(0, at);
  const tail = at < 0 ? [] : chars.slice(at);
  const groups = [''];
  for (const c of whole) {
    if (GROUPING_SPACES.includes(c)) groups.push('');
    else if (isDigit(c)) groups[groups.length - 1] += c;
    else return true;
  }
  const [first, ...rest] = groups;
  if (
    !rest.length ||
    !(first.length >= 1 && first.length <= 3 && first[0] !== '0') ||
    !rest.every((g) => g.length === 3)
  )
    return true;
  if (!tail.length) return false;
  const decimals = tail.slice(1);
  if (!decimals.length || !decimals.every(isDigit)) return true;
  return tail[0] === '.' && decimals.length > 2;
};

describe('R5 — nothing else reads differently: the function of `nas` against this one', () => {
  let seed = 20261230;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const DIGITS = '0123456789'.split('');
  // what a hand can slip to: Latin and Greek letters, an exponent, signs, other digits, three
  // capitals that are no currency, a currency token in the middle
  const OTHER = [
    ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''),
    ...'αβγδεζηθικλμνξοπρστυφχψωΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩάέήίόύώ'.split(''),
    'e', 'E', 'ο', 'Ο', 'o', 'O', 'l', 'I',
    '+', '%', '/', "'", '’', '`', '#', '$', '£', '*', '_', '=', ';', ':', '!', '?',
    '-', '−', '(', ')', '€', '\u200b', '٥', '５', '\u0085',
    'ABC', 'QQQ', 'EUX', 'eur', 'usd', 'ABCD', 'AB', 'xau'
  ];
  // a text of digits, dots, commas and spaces, a currency token at an end (or both) now and then
  const allowedText = () => {
    const n = Math.floor(rnd() * 12);
    let s = '';
    for (let i = 0; i < n; i++) {
      const r = rnd();
      s += r < 0.7 ? pick(DIGITS) : r < 0.8 ? '.' : r < 0.9 ? ',' : pick(SPACES);
    }
    const r = rnd();
    const sp = () => (rnd() < 0.5 ? '' : pick(SPACES));
    const code = () =>
      [0, 1, 2].map(() => String.fromCharCode(65 + Math.floor(rnd() * 26))).join('');
    if (r < 0.15) s = `${pick(TOKENS)}${sp()}${s}`;
    else if (r < 0.3) s = `${s}${sp()}${pick(TOKENS)}`;
    else if (r < 0.36) s = `${code()}${pick(SPACES)}${s}`;
    else if (r < 0.42) s = `${s}${pick(SPACES)}${code()}`;
    else if (r < 0.45) s = `${pick(TOKENS)}${s}${pick(TOKENS)}`;
    if (rnd() < 0.2) s = `${sp()}${s}${sp()}`;
    return s;
  };
  // the same with one to three other characters (or a token) slipped in anywhere
  const slipped = () => {
    let s = allowedText();
    const k = 1 + Math.floor(rnd() * 3);
    for (let i = 0; i < k; i++) {
      const at = Math.floor(rnd() * (s.length + 1));
      s = s.slice(0, at) + (rnd() < 0.2 ? pick(TOKENS) : pick(OTHER)) + s.slice(at);
    }
    return s;
  };

  it('20.000 texts: around the figures only one currency token at an end, read as `nas` read the figures (a broken grouping, MONEY-GROUP, or a space that does not group thousands, MONEY-SPACE: NaN); any other text NaN', () => {
    const wrong = [];
    let allowed = 0;
    let withToken = 0;
    let other = 0;
    let readBefore = 0;
    for (let i = 0; i < 20000; i++) {
      const text = i % 2 ? slipped() : allowedText();
      const now = parseGreekMoney(text);
      const figures = figuresAllowed(text);
      if (figures !== null) {
        allowed++;
        if (figures !== text) withToken++;
        if (
          !Object.is(
            now,
            groupingBroken(figures) || spacingBroken(figures)
              ? NaN
              : nasParseGreekMoney(figures)
          )
        )
          wrong.push(JSON.stringify(text));
      } else {
        other++;
        if (!Number.isNaN(nasParseGreekMoney(text))) readBefore++;
        if (!Number.isNaN(now)) wrong.push(JSON.stringify(text));
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    // the generator really gives every kind, and texts that `nas` read as another amount
    expect(allowed).toBeGreaterThan(8000);
    expect(withToken).toBeGreaterThan(3000);
    expect(other).toBeGreaterThan(8000);
    expect(readBefore).toBeGreaterThan(3000);
  });
});

describe('R5 — every text the app itself puts into these boxes still reads', () => {
  let seed = 20261231;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  // 0,00 to 10.000.000,00 in cents, every fifth one under 10,00 €
  const randomCents = () =>
    rnd() < 0.2
      ? Math.floor(rnd() * 1000)
      : Math.floor(rnd() * 1000000001);
  const amounts = () => {
    const out = [0, 0.01, 0.5, 1234.56, 10000000];
    for (let i = 0; i < 3000; i++) out.push(randomCents() / 100);
    return out;
  };

  it('a stored number shown by formatMoneyBox (the form «Ποσό», ExpenseFormDialog.js:650/673; the month box, BuildingExpensePanel.js:365)', () => {
    const wrong = [];
    for (const n of [...amounts(), 1.234, 1.23456, 50.555]) {
      for (const locale of ['el', 'en', 'fr-FR']) {
        const text = formatMoneyBox(locale, n);
        if (!Object.is(parseGreekMoney(text), nasParseGreekMoney(text))) wrong.push(text);
        if (Math.round(n * 100) / 100 === n && readMoneyBox(text) !== n) wrong.push(text);
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  it('the read amount shown on an accepted bill card (formatSeedAmount, BillReadFields.js:66, its «Ποσό» box)', () => {
    const wrong = [];
    for (const n of amounts()) {
      const text = formatSeedAmount(n);
      if (Math.round(parseGreekMoney(text) * 100) !== Math.round(n * 100)) wrong.push(text);
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  it('a receipt’s read amount (amountShown, receiptWindow.js:36, PaymentReceiptDialog.js:468) is sent as itself', () => {
    const wrong = [];
    for (const n of amounts()) {
      const text = amountShown(n);
      if (amountSent(text) !== n) wrong.push(text);
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  it('a text the card’s own reader takes (typedAmountText, handed on at paymentCodeAmount.js:38) reads the same', () => {
    const wrong = [];
    for (const n of amounts()) {
      const [int, dec] = n.toFixed(2).split('.');
      const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
      for (const text of [`${int},${dec}`, `${grouped},${dec}`, `${int}.${dec}`, ` ${grouped},${dec} €`, `${grouped}`]) {
        const typed = typedAmountText(text);
        if (!Number.isFinite(typed)) continue;
        if (parseGreekMoney(text) !== typed) wrong.push(text);
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  });
});

describe('R5 — what is handed to the function that is not a text', () => {
  it.each([
    [0, 0],
    [50.5, 50.5],
    [1234.56, 1234.56],
    [null, NAN],
    [undefined, NAN],
    ['', NAN],
    [NaN, NAN],
    // a number JavaScript writes with an exponent is no amount (it was 121 and 1)
    [1e21, NAN],
    [1e-7, NAN]
  ])('%p → %p', (value, n) => {
    expect(read(value)).toBe(n);
  });
});

// ── MONEY-GROUP (order of 02/01/2027) ────────────────────────────────────────────────────
// With both a dot and a comma, the reader took the last one for the decimal mark and removed
// EVERY other one, whatever it grouped: «1.2.3,45» was 123,45, «12.34,56» 1.234,56, and in the
// mirror «1,2,3.45» 123,45. What is before the decimal mark must group in threes now (a first
// group of one to three digits not beginning with 0), as «1.234» already had to; else NaN.
// The reference is the function of `nas` (69504927), frozen in fixtures/. Invented amounts only.
const today = require('./fixtures/numberformat.69504927');

describe('MONEY-GROUP — a broken Greek grouping before the comma is not a number', () => {
  it.each([
    ['1.2.3,45', 123.45],
    ['1.23,45', 123.45],
    ['1.2,5', 12.5],
    ['1.2345,6', 12345.6],
    ['1234.567,89', 1234567.89],
    ['1.234.56,78', 123456.78],
    ['.234,5', 234.5],
    ['1.,5', 1.5],
    ['1..234,5', 1234.5],
    ['1.234.,5', 1234.5],
    ['1.2.3,45 €', 123.45],
    ['€ 1.2345,6', 12345.6],
    ['1 2.3,45', 123.45]
  ])('MONEY-GROUP Greek slip «%s» → NaN (today %p)', (text, before) => {
    expect(today.parseGreekMoney(text)).toBe(before);
    expect(read(text)).toBe(NAN);
    expect(readMoneyBox(text)).toBeNaN();
  });
  it.each([
    ['0.123,45', 123.45],
    ['01.234,56', 1234.56],
    ['00.500,5', 500.5],
    ['0.000,5', 0.5]
  ])('MONEY-GROUP a leading 0 is never a Greek group: «%s» → NaN (today %p)', (text, before) => {
    expect(today.parseGreekMoney(text)).toBe(before);
    expect(read(text)).toBe(NAN);
  });
  it.each([
    ['12.34,56', 1234.56],
    ['1.23.45,6', 12345.6],
    ['123.45,67', 12345.67]
  ])('MONEY-GROUP groups of two are no Greek grouping: «%s» → NaN (today %p)', (text, before) => {
    expect(today.parseGreekMoney(text)).toBe(before);
    expect(read(text)).toBe(NAN);
  });
  it.each([
    ['1,2.3,45', NaN],
    ['1.234,5,6', NaN]
  ])('MONEY-GROUP a comma before the last comma: «%s» → NaN (today %p too)', (text) => {
    expect(read(text)).toBe(NAN);
  });
});

describe('MONEY-GROUP — the mirror: a broken English grouping before the dot is not a number', () => {
  it.each([
    ['1,2,3.45', 123.45],
    ['1,23.45', 123.45],
    ['1,2345.6', 12345.6],
    ['1234,567.89', 1234567.89],
    [',234.5', 234.5],
    ['1,.5', 1.5],
    ['1,2,3.45 €', 123.45]
  ])('MONEY-GROUP English slip «%s» → NaN (today %p)', (text, before) => {
    expect(today.parseGreekMoney(text)).toBe(before);
    expect(read(text)).toBe(NAN);
  });
  it.each([
    ['0,123.45', 123.45],
    ['01,234.56', 1234.56]
  ])('MONEY-GROUP a leading 0 is never an English group: «%s» → NaN (today %p)', (text, before) => {
    expect(today.parseGreekMoney(text)).toBe(before);
    expect(read(text)).toBe(NAN);
  });
  it.each([
    ['12,34.56', 1234.56],
    ['1,23,45.6', 12345.6]
  ])('MONEY-GROUP groups of two are no English grouping: «%s» → NaN (today %p)', (text, before) => {
    expect(today.parseGreekMoney(text)).toBe(before);
    expect(read(text)).toBe(NAN);
  });
});

describe('MONEY-GROUP — one separator alone, or none: read as today', () => {
  it.each([
    ['1.234', 1234],
    ['12.345.678', 12345678],
    ['12,5', 12.5],
    ['12.5', 12.5],
    ['0,5', 0.5],
    ['0.500', 0.5],
    ['1.23', 1.23],
    ['12.34', 12.34],
    ['123.45', 123.45],
    ['1234,567', 1234.567],
    ['1.2.3', NaN],
    ['1,234', NaN],
    ['1,2,3', NaN],
    ['50', 50],
    ['1.234 €', 1234],
    ['12,5 €', 12.5]
  ])('MONEY-GROUP one mark «%s» → %p, as today', (text, n) => {
    expect(Object.is(today.parseGreekMoney(text), n)).toBe(true);
    expect(Object.is(parseGreekMoney(text), n)).toBe(true);
  });
  it.each([
    ['1.234,56', 1234.56],
    ['12.345.678,90', 12345678.9],
    ['1.234,5', 1234.5],
    ['1.234,567', 1234.567],
    ['1,234.56', 1234.56],
    ['1,234,567.89', 1234567.89],
    ['1.234,56 €', 1234.56],
    ['€ 1,234.56', 1234.56]
  ])('MONEY-GROUP a real grouping «%s» → %p, as today', (text, n) => {
    expect(today.parseGreekMoney(text)).toBe(n);
    expect(parseGreekMoney(text)).toBe(n);
  });
});

describe('MONEY-GROUP — must-hold 1: over every text of up to 8 characters of «0123.,», today’s number or NaN', () => {
  // the 2.015.539 texts, and each again with « €» after it
  const ALPHABET = '0123.,';
  const everyText = (visit) => {
    const walk = (t) => {
      visit(t);
      if (t.length < 8) for (const c of ALPHABET) walk(t + c);
    };
    walk('');
  };
  it('MONEY-GROUP the space: exactly today’s number, or NaN where the grouping before the decimal mark is broken', () => {
    const wrong = [];
    let texts = 0;
    let same = 0;
    let refused = 0;
    everyText((t) => {
      for (const text of [t, `${t} €`]) {
        texts++;
        const before = today.parseGreekMoney(text);
        const now = parseGreekMoney(text);
        const expected = !Number.isNaN(before) && groupingBroken(t) ? NaN : before;
        if (!Object.is(now, expected)) wrong.push(`${JSON.stringify(text)}: ${now} (today ${before})`);
        else if (Object.is(now, before)) same++;
        else refused++;
      }
    });
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(texts).toBe(2 * 2015539);
    // the space holds many texts that today's reader read as another number
    expect(refused).toBeGreaterThan(100000);
    expect(same + refused).toBe(texts);
  }, 120000);
});

describe('MONEY-GROUP — must-hold 2: nothing well-formed is newly refused', () => {
  let seed = 20270102;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const group = (int, sep) => String(int).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  const dressed = (t) => [t, ` ${t} `, `${t} €`, `€ ${t}`, `${t}\u00a0€`, `€${t}`];
  // [text, the number it means]
  const wellFormed = () => {
    const out = [];
    const ints = [0, 1, 9, 10, 99, 100, 999, 1000, 1234, 9999, 10000, 123456, 1000000, 12345678];
    for (let i = 0; i < 400; i++) ints.push(Math.floor(rnd() * 100000000));
    for (const int of ints) {
      out.push([String(int), int]);
      for (const d of ['0', '5', '9', '00', '05', '50', '99']) {
        const n = Number(`${int}.${d}`);
        out.push([`${int},${d}`, n], [`${int}.${d}`, n]);
        if (int >= 1000) out.push([`${group(int, '.')},${d}`, n], [`${group(int, ',')}.${d}`, n]);
      }
      if (int >= 1000) out.push([group(int, '.'), int]);
    }
    return out;
  };
  it('MONEY-GROUP digits, one decimal mark, Greek and English grouping, with a token and spaces: as today', () => {
    const wrong = [];
    let read = 0;
    for (const [bare, n] of wellFormed()) {
      for (const text of dressed(bare)) {
        read++;
        const now = parseGreekMoney(text);
        if (now !== n || now !== today.parseGreekMoney(text)) wrong.push(`${JSON.stringify(text)} → ${now}`);
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(read).toBeGreaterThan(50000);
  });
  it('MONEY-GROUP what formatMoneyBox writes for a stored number is read as today, and back as itself', () => {
    const wrong = [];
    const stored = [1.234, 1.23456, 50.555, 1e-7];
    for (let c = 0; c <= 1000000; c++) stored.push(c / 100);
    for (let i = 0; i < 20000; i++) stored.push(Math.floor(rnd() * 1000000001) / 100);
    for (const n of stored) {
      for (const locale of ['el', 'en']) {
        const text = formatMoneyBox(locale, n);
        if (!Object.is(parseGreekMoney(text), today.parseGreekMoney(text))) wrong.push(text);
        if (!Object.is(readMoneyBox(text), today.readMoneyBox(text))) wrong.push(text);
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  }, 60000);
});

describe('readAmountBoxOrZero — an amount box whose emptied box is 0 (the lease form, NUMBERBOX-L)', () => {
  it.each([
    ['', 0],
    ['   ', 0],
    [null, 0],
    [0, 0],
    [1200.5, 1200.5],
    [0.1 + 0.2, 0.1 + 0.2],
    ['1.200', 1200],
    ['1.200,50', 1200.5],
    ['1.234,56 €', 1234.56],
    ['1.5', 1.5],
    ['0,001', 0.001],
    ['-5', -5],
    ['1.2.3,45', NaN],
    ['1e3', NaN],
    ['1,234', NaN],
    ['333,333', NaN],
    [undefined, undefined]
  ])('%p is read as %p', (v, n) => {
    expect(readAmountBoxOrZero(v)).toBe(n);
  });
});

// ── MONEY-SPACE (order of 02/01/2027) ────────────────────────────────────────────────────
// The reader threw every space away before it read («12 34» was 1234, a pasted «1.20 0,55»
// 1.200,55), and an amount box counted the decimals of the number, not of the text («1.200,550»
// was 1.200,55). A space inside the figures groups the thousands of the whole part, alone, or
// the text is not an amount; an amount box takes at most two decimal digits AS TYPED. The
// reference is the function of `nas` (858918f7), frozen in fixtures/. Invented amounts only.
const nas858 = require('./fixtures/numberformat.858918f7');
const { readAmountBox } = require('../utils/numberformat');
const NARROW = '\u202f';
const THIN = '\u2009';
const NBSP = '\u00a0';

describe('MONEY-SPACE R1 — a space inside the figures groups thousands, or it is not an amount', () => {
  it.each([
    ['1 200', 1200],
    ['1 200,50', 1200.5],
    ['1 200,5', 1200.5],
    ['12 345 678', 12345678],
    ['123 456', 123456],
    ['1 234.56', 1234.56],
    ['€ 1 200', 1200],
    ['1 200 €', 1200],
    ['  1 200  ', 1200],
    [`1${NBSP}200`, 1200],
    [`1 234${NBSP}567,89`, 1234567.89]
  ])('MONEY-SPACE R1 a space that groups thousands: «%s» → %p, as today', (text, n) => {
    expect(nas858.parseGreekMoney(text)).toBe(n);
    expect(read(text)).toBe(n);
    expect(readMoneyBox(text)).toBe(n);
  });
  it.each([
    ['12 34', 1234],
    ['1 2', 12],
    ['1 200 50', 120050],
    ['12 3', 123],
    ['1 2345', 12345],
    ['1234 567', 1234567],
    ['0 500', 500],
    ['1  200', 1200],
    ['1 200,', 1200],
    ['1\t200', 1200],
    ['1\u2007200', 1200],
    ['12 34 €', 1234]
  ])('MONEY-SPACE R1 a space that does not group thousands: «%s» → NaN (today %p)', (text, before) => {
    expect(nas858.parseGreekMoney(text)).toBe(before);
    expect(read(text)).toBe(NAN);
    expect(readMoneyBox(text)).toBeNaN();
  });
  it.each([
    ['1.20 0,55', 1200.55],
    ['1 ,5', 1.5],
    ['1, 5', 1.5],
    ['1,5 0', 1.5],
    ['1 200.000', 1200],
    ['1.234 567', 1.234567],
    ['1.2 34,8', 1234.8],
    ['1. 200', 1200]
  ])('MONEY-SPACE R1 a space beside a dot or a comma: «%s» → NaN (today %p)', (text, before) => {
    expect(nas858.parseGreekMoney(text)).toBe(before);
    expect(read(text)).toBe(NAN);
  });
  it.each([
    ['12 34 56', 123456],
    ['1 23 456', 123456],
    ['1 234 56,78', 123456.78]
  ])('MONEY-SPACE R1 groups of two by spaces: «%s» → NaN (today %p)', (text, before) => {
    expect(nas858.parseGreekMoney(text)).toBe(before);
    expect(read(text)).toBe(NAN);
  });
  it.each([
    [`1${NARROW}200`, 1200],
    [`1${NARROW}234,56`, 1234.56],
    [`12${NARROW}345${NARROW}678,90`, 12345678.9],
    [`1${THIN}200`, 1200],
    [`1${THIN}234,56`, 1234.56]
  ])('MONEY-SPACE R1 the narrow and the thin space group thousands too: «%s» → %p', (text, n) => {
    expect(read(text)).toBe(n);
    expect(readMoneyBox(text)).toBe(n);
  });
  it.each([0.5, 12, 1234.56, 1234567.89, 1000, 999999.99])(
    'MONEY-SPACE R1 French money as the app prints it is read: formatNumber(fr-FR, EUR, %p)',
    (n) => {
      const text = formatNumber('fr-FR', 'EUR', n);
      expect(read(text)).toBe(n);
      expect(readMoneyBox(text)).toBe(n);
    }
  );
});

describe('MONEY-SPACE R2 — an amount box takes at most two decimal digits as typed', () => {
  it.each([
    ['1234,560', 1234.56],
    ['1.200,550', 1200.55],
    ['1200.550', 1200.55],
    ['0,100', 0.1],
    ['0.500', 0.5],
    ['1 234,560', 1234.56],
    ['1,234.560', 1234.56],
    ['12,3400', 12.34],
    ['1234,560 €', 1234.56]
  ])('MONEY-SPACE R2 a third decimal digit as typed: readMoneyBox «%s» → NaN (today %p)', (text, before) => {
    expect(nas858.readMoneyBox(text)).toBe(before);
    expect(readMoneyBox(text)).toBeNaN();
    expect(readAmountBox(text)).toBeNaN();
  });
  it.each([
    ['1234,5', 1234.5],
    ['1234,50', 1234.5],
    ['1.234,5', 1234.5],
    ['1.234,05', 1234.05],
    ['0,05', 0.05],
    ['1.234', 1234],
    ['12.345.678', 12345678],
    ['50', 50],
    ['1 200,50', 1200.5]
  ])('MONEY-SPACE R2 one or two decimals, or none: readMoneyBox «%s» → %p, as today', (text, n) => {
    expect(nas858.readMoneyBox(text)).toBe(n);
    expect(readMoneyBox(text)).toBe(n);
  });
  it('MONEY-SPACE R2 a NUMBER handed on is untouched, and below a cent is kept for the minimum to say why (readAmountBox)', () => {
    expect(readAmountBox(1234.567)).toBe(1234.567);
    expect(readAmountBox(1.23456)).toBe(1.23456);
    expect(readAmountBox('0,001')).toBe(0.001);
    expect(readAmountBoxOrZero('')).toBe(0);
  });
  it('MONEY-SPACE R2 the shared reader itself keeps a third decimal (three-decimal currencies, as today)', () => {
    expect(parseGreekMoney('1234,560')).toBe(1234.56);
    expect(parseGreekMoney('1.234,567')).toBe(1234.567);
  });
});

describe('MONEY-SPACE — must-hold 1: never another number, spaces of four kinds in every position', () => {
  // every text of up to 7 characters over «0123.,» and a space; a text with spaces once for each of
  // the four grouping spaces (all its spaces that one), and each again with « €» after it
  const KINDS = [' ', NBSP, NARROW, THIN];
  const ALPHABET = '0123.,_';
  it('MONEY-SPACE the space: today’s number or NaN, NaN only for a space that does not group or a third decimal as typed', () => {
    const wrong = [];
    const c = { texts: 0, same: 0, refused: 0, boxSame: 0, boxRefused: 0 };
    const visit = (t) => {
      const variants = t.includes('_') ? KINDS.map((k) => t.split('_').join(k)) : [t];
      for (const v of variants) {
        for (const text of [v, `${v} €`]) {
          c.texts++;
          const before = nas858.parseGreekMoney(text);
          const now = parseGreekMoney(text);
          const expected = spacingBroken(v) ? NaN : before;
          if (!Object.is(now, expected)) wrong.push(`parse ${JSON.stringify(text)}: ${now} (today ${before})`);
          else if (Object.is(now, before)) c.same++;
          else c.refused++;
          const boxBefore = nas858.readMoneyBox(text);
          const boxNow = readMoneyBox(text);
          if (!Object.is(boxNow, boxBefore)) {
            if (!Number.isNaN(boxNow)) wrong.push(`box ${JSON.stringify(text)}: ${boxNow} (today ${boxBefore})`);
            else c.boxRefused++;
          } else c.boxSame++;
        }
      }
    };
    const walk = (p) => {
      visit(p);
      if (p.length < 7) for (const ch of ALPHABET) walk(p + ch);
    };
    walk('');
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(c.texts).toBe(5670862);
    expect(c.refused).toBe(1534464);
    expect(c.boxRefused).toBe(1237568);
  }, 180000);
});

describe('MONEY-SPACE — must-hold 2: everything the app writes is read as today', () => {
  let seed = 20270103;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const LOCALES = ['el', 'en', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR'];
  it('MONEY-SPACE formatMoneyBox: every cent from 0 to 10.000,00 and a sample above, six locales', () => {
    const wrong = [];
    const stored = [];
    for (let cents = 0; cents <= 1000000; cents++) stored.push(cents / 100);
    for (let i = 0; i < 20000; i++) stored.push(Math.floor(rnd() * 1000000001) / 100);
    for (const n of stored) {
      for (const locale of ['el', 'en']) {
        // formatMoneyBox writes el one way and every other locale the other
        const text = formatMoneyBox(locale, n);
        if (readMoneyBox(text) !== n || readAmountBox(text) !== n) wrong.push(text);
      }
    }
    expect(LOCALES.map((l) => formatMoneyBox(l, 1234.5))).toEqual([
      '1234,5', '1234.5', '1234.5', '1234.5', '1234.5', '1234.5'
    ]);
    expect(wrong.slice(0, 10)).toEqual([]);
  }, 120000);
  it('MONEY-SPACE formatNumber with the currency, six locales, thousands and cents: the same number as today', () => {
    const wrong = [];
    const values = [0.01, 0.5, 12, 999.99, 1000, 1234.56, 12345.6, 999999.99, 1234567.89, 10000000];
    for (let i = 0; i < 200; i++) values.push(Math.floor(rnd() * 1000000001) / 100);
    let read2 = 0;
    for (const locale of LOCALES) {
      for (const currency of CURRENCIES) {
        for (const n of values) {
          const text = formatNumber(locale, currency, n);
          read2++;
          if (!Object.is(parseGreekMoney(text), nas858.parseGreekMoney(text))) wrong.push(`${locale} ${currency} «${text}»`);
          if (currency === 'EUR' && (parseGreekMoney(text) !== n || readMoneyBox(text) !== n)) wrong.push(`${locale} «${text}»`);
        }
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(read2).toBeGreaterThan(200000);
  }, 120000);
  it('MONEY-SPACE the texts the app puts into a box from a read bill or receipt: as today', () => {
    // formatSeedAmount (a bill card's read «Ποσό»), amountShown (a receipt's read amount), also for a
    // read with three decimals
    const wrong = [];
    for (const n of [0.005, 12.345, 110, 1234.567, 1234.56, 99999.999, 1000000]) {
      for (const text of [formatSeedAmount(n), amountShown(n)]) {
        if (!Object.is(parseGreekMoney(text), nas858.parseGreekMoney(text))) wrong.push(text);
        if (!Object.is(amountSent(text), nas858.parseGreekMoney(text))) wrong.push(`sent ${text}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});

describe('MONEY-SPACE — must-hold 3: well-formed typed amounts read as today', () => {
  let seed = 20270104;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const group = (int, sep) => String(int).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  const dressed = (t) => [t, ` ${t} `, `${t} €`, `€ ${t}`, `${t}${NBSP}€`, `€${t}`];
  it('MONEY-SPACE digits, one decimal mark with one or two decimals, dot, comma or space grouping, outer spaces, a token: as today', () => {
    const wrong = [];
    let count = 0;
    const ints = [0, 1, 9, 10, 99, 100, 999, 1000, 1234, 9999, 10000, 123456, 1000000, 12345678];
    for (let i = 0; i < 300; i++) ints.push(Math.floor(rnd() * 100000000));
    for (const int of ints) {
      const forms = [[String(int), int]];
      if (int >= 1000) {
        forms.push([group(int, '.'), int]);
        for (const s of [' ', NBSP, NARROW, THIN]) forms.push([group(int, s), int]);
      }
      for (const d of ['0', '5', '9', '00', '05', '50', '99']) {
        const n = Number(`${int}.${d}`);
        forms.push([`${int},${d}`, n], [`${int}.${d}`, n]);
        if (int >= 1000) {
          forms.push([`${group(int, '.')},${d}`, n], [`${group(int, ',')}.${d}`, n]);
          for (const s of [' ', NBSP, NARROW, THIN]) forms.push([`${group(int, s)},${d}`, n]);
        }
      }
      for (const [bare, n] of forms) {
        for (const text of dressed(bare)) {
          count++;
          if (readMoneyBox(text) !== n || nas858.readMoneyBox(text) !== n) wrong.push(`${JSON.stringify(text)} → ${readMoneyBox(text)}`);
        }
      }
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(count).toBeGreaterThan(100000);
  });
});
