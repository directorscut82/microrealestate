/* eslint-env node, jest */
/**
 * The overview of the rents page: «ΟΦΕΙΛΕΣ» adds up the remainder of every rent that still
 * owes (newBalance < 0), whatever its status, but counted only the rents with nothing paid —
 * four rents paid in part read «225,00 € · 0 ενοίκια». countOwing counts what the amount
 * adds up; every other field is what it always was.
 */
import { jest } from '@jest/globals';

let overviewOf;

beforeAll(async () => {
  // Same loading as expressNetOwed.test.js: the real common module, the DB collections inert.
  const real = await import('@microrealestate/common');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    ...real,
    Collections: {
      ...(real.Collections || {}),
      Tenant: { find: () => ({ lean: async () => [] }) }
    }
  }));
  ({ overviewOf } = await import('../managers/rentmanager.js'));
});

// What the reduce in _getRentsDataByTerm gave before countOwing existed.
const asItWas = (rents) => {
  const overview = {
    countAll: 0,
    countPaid: 0,
    countPartiallyPaid: 0,
    countNotPaid: 0,
    totalToPay: 0,
    totalPaid: 0,
    totalNotPaid: 0,
    totalCarriedBalance: 0
  };
  rents.reduce((acc, rent) => {
    if (rent.status === 'paid') {
      acc.countPaid++;
    } else if (rent.status === 'partiallypaid') {
      acc.countPartiallyPaid++;
    } else {
      acc.countNotPaid++;
    }
    acc.countAll++;
    acc.totalToPay += rent.totalToPay;
    acc.totalPaid += rent.payment;
    acc.totalNotPaid -= rent.newBalance < 0 ? rent.newBalance : 0;
    if (rent.balance > 0) {
      acc.totalCarriedBalance += rent.balance;
    }
    return acc;
  }, overview);
  return overview;
};

const rent = (status, newBalance, more = {}) => ({
  status,
  totalToPay: 100,
  payment: 100 + newBalance,
  newBalance,
  balance: 0,
  ...more
});

describe('overviewOf — the figures of the rents page header', () => {
  it('four rents paid in part and four paid in full: the amount and the count agree', () => {
    const rents = [
      rent('partiallypaid', -56),
      rent('partiallypaid', -57),
      rent('partiallypaid', -56),
      rent('partiallypaid', -56),
      ...[0, 0, 0, 0].map((b) => rent('paid', b))
    ];
    const o = overviewOf(rents);
    expect(o.totalNotPaid).toBe(225);
    expect(o.countOwing).toBe(4);
    expect(o.countNotPaid).toBe(0);
    expect(o.countPartiallyPaid).toBe(4);
    expect(o.countPaid).toBe(4);
    expect(o.countAll).toBe(8);
  });

  it('a rent with nothing paid and one paid in part both owe', () => {
    const o = overviewOf([rent('notpaid', -100), rent('partiallypaid', -40)]);
    expect(o.countOwing).toBe(2);
    expect(o.countNotPaid).toBe(1);
    expect(o.totalNotPaid).toBe(140);
  });

  it('counts to the cent: under half a cent does not, over it does', () => {
    expect(overviewOf([rent('partiallypaid', -0.004)]).countOwing).toBe(0);
    expect(overviewOf([rent('partiallypaid', -0.006)]).countOwing).toBe(1);
  });

  it('a rent in credit does not count and takes nothing off the amount', () => {
    const o = overviewOf([rent('paid', 12), rent('notpaid', -30)]);
    expect(o.countOwing).toBe(1);
    expect(o.totalNotPaid).toBe(30);
  });

  it('a rent settled by a later month still counts: its remainder is in the amount', () => {
    const o = overviewOf([rent('paid', -30)]);
    expect(o.totalNotPaid).toBe(30);
    expect(o.countOwing).toBe(1);
    expect(o.countPaid).toBe(1);
  });

  it('no rents: every field is 0', () => {
    expect(overviewOf([])).toEqual({
      countAll: 0,
      countPaid: 0,
      countPartiallyPaid: 0,
      countNotPaid: 0,
      countOwing: 0,
      totalToPay: 0,
      totalPaid: 0,
      totalNotPaid: 0,
      totalCarriedBalance: 0
    });
  });

  it('every field but countOwing is what the inline code gave (500 random lists)', () => {
    // mulberry32: the same 500 lists on every run
    let seed = 20260901;
    const random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = (list) => list[Math.floor(random() * list.length)];
    for (let i = 0; i < 500; i++) {
      const rents = Array.from({ length: Math.floor(random() * 12) }, () => ({
        status: pick(['paid', 'partiallypaid', 'notpaid', undefined]),
        totalToPay: Math.round(random() * 100000) / 100,
        payment: Math.round(random() * 100000) / 100,
        newBalance: pick([
          0,
          -0.004,
          -0.006,
          12,
          -30,
          Math.round((random() - 0.5) * 100000) / 100
        ]),
        balance: pick([0, 25.5, -10, Math.round((random() - 0.5) * 1000) / 100])
      }));
      const { countOwing, ...rest } = overviewOf(rents);
      expect(rest).toEqual(asItWas(rents));
      expect(countOwing).toBe(
        rents.filter((r) => r.newBalance < -0.005).length
      );
    }
  });
});
