import { deductionSign } from '../utils/deductionFormat';

describe('the sign of a row that reads a cost as a deduction', () => {
  it.each([
    [1000, '−'],
    [0.01, '−'],
    [0.005, '−'],
    [0, ''],
    [0.004, ''],
    [-0.004, ''],
    [undefined, ''],
    [null, ''],
    [NaN, ''],
    [-0.005, '+'],
    [-0.01, '+'],
    [-40, '+'],
    [-1234.56, '+']
  ])('%p → «%s»', (value, sign) => {
    expect(deductionSign(value)).toBe(sign);
  });
});
