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
  let s = text.replace(/[^\d.,]/g, '');
  if (!s) return NaN;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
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
// The minus sign printed before a magnitude: none when the amount shows as
// 0,00 — «−0,00 €» is a negative zero.
export const minusUnlessZero = (value) =>
  Math.round(Math.abs(Number(value) || 0) * 100) === 0 ? '' : '−';
