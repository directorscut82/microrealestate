import currencyCodes from 'currency-codes';
import getSymbolFromCurrency from 'currency-symbol-map';
import i18n from '../../i18n';
export const formatNumber = (
  locale = 'en',
  currency = 'EUR',
  value,
  minimumFractionDigits = 2
) => {
  return Intl.NumberFormat(locale, {
    style: 'currency',
    currency: currency,
    minimumFractionDigits
  }).format(value);
};

// A bare number as the organisation's locale writes it («0,00» in Greek): no currency sign.
export const formatDecimal = (locale = 'en', value, fractionDigits = 2) =>
  Intl.NumberFormat(locale, {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits
  }).format(value);

// The currency tokens this app prints money with (formatNumber: «€», «$», «US$», «EUR», «F CFA»…),
// in each of its languages (i18n.js, the languages of the organisation form) and for each
// currency the organisation form offers (LandlordForm.js: the currency-codes data that has a
// symbol) or this runtime lists. Built once, on first need. Any other currency is printed by
// its code: CODE_FIRST / CODE_LAST below.
let printedTokens = null;
const currencyTokens = () => {
  if (!printedTokens) {
    const codes = new Set([
      ...currencyCodes.data
        .filter(({ code }) => getSymbolFromCurrency(code))
        .map(({ code }) => code),
      ...(Intl.supportedValuesOf ? Intl.supportedValuesOf('currency') : [])
    ]);
    const tokens = new Set();
    for (const locale of i18n.locales) {
      for (const currency of codes) {
        Intl.NumberFormat(locale, { style: 'currency', currency })
          .formatToParts(1234.56)
          .forEach(
            ({ type, value }) => type === 'currency' && tokens.add(value)
          );
      }
    }
    printedTokens = [...tokens];
  }
  return printedTokens;
};

const FIGURES = /^[\d.,\s]*$/;
// A currency printed by its code, a space between it and the figures («1.234,56 XAU», «XCG 1,234.56»).
const CODE_FIRST = /^[A-Z]{3}(\s[\d.,\s]*)$/;
const CODE_LAST = /^([\d.,\s]*\s)[A-Z]{3}$/;
// The figures of a typed amount: the text itself when it holds only digits, dots, commas and
// spaces; without its currency token when ONE such token, or code, is at its very start or end;
// else null.
const figuresOf = (text) => {
  const body = text.trim();
  if (FIGURES.test(body)) return body;
  for (const token of currencyTokens()) {
    const rest = body.startsWith(token)
      ? body.slice(token.length)
      : body.endsWith(token)
        ? body.slice(0, -token.length)
        : null;
    if (rest !== null && FIGURES.test(rest)) return rest;
  }
  const code = CODE_FIRST.exec(body) || CODE_LAST.exec(body);
  return code ? code[1] : null;
};
// A whole part grouped by spaces (an ordinary, a no-break, a narrow no-break or a thin one): a
// first group not beginning with 0, then groups of three; after it a comma and its decimals (as
// French money is printed, three for a currency that has them) or a dot and one or two, never
// a dot and three («1 200.000»: a second grouping, not a decimal mark).
const SPACE_GROUPED =
  /^[1-9]\d{0,2}([ \u00a0\u202f\u2009]\d{3})+(,\d+|\.\d{1,2})?$/;
// The decimals as typed, which the number does not keep: «1.200,550» has three. None after
// dots that group thousands («1.234»).
const typedDecimals = (text) => {
  const s = (figuresOf(String(text)) || '').replace(/\s/g, '');
  const mark = Math.max(s.lastIndexOf(','), s.lastIndexOf('.'));
  if (mark < 0 || (s.indexOf(',') < 0 && /^[1-9]\d{0,2}(\.\d{3})+$/.test(s)))
    return 0;
  return s.length - 1 - mark;
};
// Parse a human-typed money string into a number, handling BOTH the Greek
// grouped format ("1.234,56") and the English one ("1,234.56"): whichever
// separator is rightmost is the decimal separator, the other is a thousands
// separator to strip. NOT a mirror of the server's parseGreekMoney
// (services/api/src/managers/billparser/matching.ts): that one reads PRINTED bills;
// this one reads what a person TYPED, so a sign is refused rather than dropped
// (a credit note «-50» was recorded as +50) and «1.234» is one thousand two
// hundred and thirty-four, as the app prints it (order MONEYIN). Returns NaN for
// unparseable input. O1 (destructive-write audit
// 2026-07): the receipt dialog previously did parseFloat(x.replace(',','.')),
// which turned "1.234,56" into "1.234.56" → 1.234 (a ~1000x understated
// payment recorded silently).
export const parseGreekMoney = (raw) => {
  const text = String(raw == null ? '' : raw);
  // A minus or a dash of any kind, or parentheses: a negative amount, never charged as +.
  if (/[-\u2010-\u2014\u2212\uFE63\uFF0D()]/.test(text)) return NaN;
  // Anything else but digits, dots, commas, spaces and ONE currency token as this app prints
  // money at the very start or end (a letter, an exponent, «+», a second token): not a number,
  // never stripped out and read («1o0» was 10, «12abc34» 1234; order MONEY-TEXT).
  const figures = figuresOf(text);
  if (figures === null) return NaN;
  // A space inside the figures groups the thousands of the whole part, alone, or it is not an
  // amount: «12 34» was read as 1234 and «1.20 0,55» as 1200,55 (order MONEY-SPACE).
  const inner = figures.trim();
  if (/\s/.test(inner) && !SPACE_GROUPED.test(inner)) return NaN;
  let s = inner.replace(/\s/g, '');
  if (!s) return NaN;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  // Both marks: the last is the decimal one, and what is before it must group in threes by the
  // other, as «1.234» must below; a leading 0 is never a group. «1.2.3,45» was 123,45 and
  // «12.34,56» 1234,56 (order MONEY-GROUP).
  if (lastComma >= 0 && lastDot >= 0) {
    const whole = s.slice(0, Math.max(lastComma, lastDot));
    const grouped =
      lastComma > lastDot
        ? /^[1-9]\d{0,2}(\.\d{3})+$/.test(whole)
        : /^[1-9]\d{0,2}(,\d{3})+$/.test(whole);
    if (!grouped) return NaN;
  }
  // Dots grouping threes, no comma: thousands. A leading 0 is never a group («0.500»).
  if (lastComma < 0 && /^[1-9]\d{0,2}(\.\d{3})+$/.test(s)) {
    return Number(s.replace(/\./g, ''));
  }
  // «1,234»: Greek 1,234 or English 1234 cannot be told apart, and money has no
  // third decimal.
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

// An amount box (the expense form, the monthly panel) as the landlord typed it: what
// parseGreekMoney reads, and money has cents, so a third decimal is not a number either.
// An emptied box is null: what it means is the caller's (0 in the form, «no figure this
// month» in the panel), never a refusal.
export const readMoneyBox = (text) => {
  if (String(text == null ? '' : text).trim() === '') return null;
  const n = parseGreekMoney(text);
  // Money has cents as TYPED too: «1.200,550» or «0,100» is no amount, though its number
  // has two decimals (order MONEY-SPACE).
  if (typedDecimals(text) > 2) return NaN;
  // The shortest decimal writing of the number: «50.55», never «50.549999…»; an amount
  // below a cent is written «1e-7».
  return /^\d+(\.\d{1,2})?$/.test(String(n)) ? n : NaN;
};

// What an amount box shows for a stored number: plain, no grouping, a decimal comma in
// Greek, so that readMoneyBox reads it back as the same number.
export const formatMoneyBox = (locale, value) => {
  if (typeof value !== 'number') return value ?? '';
  return /^el/i.test(locale || '')
    ? String(value).replace('.', ',')
    : String(value);
};
// A payment's amount box (the rent payment window): the text as readMoneyBox reads it, with
// a minus before the figures kept as a minus, so that «-5» is refused by the form's minimum
// as it was when the box was a number box; a number passes as it is; emptied: undefined.
// NaN: a text that is not an amount («1.2.3,45», «1e3», «-» alone). A figure below one cent
// («0,001») is kept, so that the form's minimum says why, as it did.
export const readAmountBox = (v) => {
  if (typeof v !== 'string') return v ?? undefined;
  const text = v.trim();
  if (text === '') return undefined;
  const minus = /^[-\u2010-\u2014\u2212]\s*/.exec(text);
  const figures = minus ? text.slice(minus[0].length) : text;
  let n = readMoneyBox(figures);
  if (n === null) return NaN;
  if (Number.isNaN(n)) {
    const below = parseGreekMoney(figures);
    if (below > 0 && below < 0.01) n = below;
  }
  return minus && !Number.isNaN(n) ? -n : n;
};
// An amount box whose emptied box means 0 (the lease form: the rent, the deposit, the refund, a
// recurring expense): readAmountBox, with an emptied box, or a stored null, read as 0, as the
// number box's `z.coerce.number()` read them.
export const readAmountBoxOrZero = (v) =>
  v === null || (typeof v === 'string' && v.trim() === '')
    ? 0
    : readAmountBox(v);
// The minus sign printed before a magnitude: none when the amount shows as
// 0,00 — «−0,00 €» is a negative zero.
export const minusUnlessZero = (value) =>
  Math.round(Math.abs(Number(value) || 0) * 100) === 0 ? '' : '−';
