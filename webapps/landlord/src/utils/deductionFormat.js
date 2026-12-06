import { minusUnlessZero } from './numberformat';

// The sign before the amount of a row whose convention is «a cost reads as a deduction»; the amount
// itself is printed as its absolute value. A cost reads «−», a negative cost (an estimate that
// lowers the expected cost) reads «+», and what shows as 0,00 has no sign: the figures of the row
// add up as printed (−1.000 + 40 = −960).
export const deductionSign = (value) => {
  const minus = minusUnlessZero(value);
  return minus && Number(value) < 0 ? '+' : minus;
};
