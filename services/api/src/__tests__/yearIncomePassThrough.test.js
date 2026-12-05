/* eslint-env node, jest */
/**
 * F1 · M1 — «Συνολικά έσοδα για το έτος» counts the part of a payment that pays EARLIER months
 * (allocation `previousBalance`), but that carried debt can hold an earlier month's «Έκτακτη
 * χρέωση» (and its VAT), which the same figure leaves out when it is paid in its own month.
 *
 * Rule under test: per tenant, walk the WHOLE ledger in month order; the unpaid remainder of each
 * earlier month is kept as two figures, its income part and its pass-through part (billed extra
 * charges and VAT); the `previousBalance` part of a payment pays them oldest month first, the
 * income part before the pass-through part inside each month; what lands on pass-through is not
 * income. At the end of each month the remainder of its own bill joins the list and the list is
 * brought down to the debt the ledger really carries into the next month.
 *
 * Rent 500 from September 2026, today 05/12/2026; the year is 2026.
 */
import { jest } from '@jest/globals';
import i18n from 'i18n';

const ALL_BUT_DATE = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout'
];
const TODAY = '2026-12-05T10:00:00Z';

const termOf = (y, m) => y * 1000000 + m * 10000 + 100;
const round2 = (n) => Math.round(n * 100) / 100;
const alloc = (...pairs) =>
  pairs.map(([category, amount]) => ({ category, amount }));
const pay = (amount, allocation, date = '05/12/2026') => ({
  date,
  type: 'cash',
  amount,
  ...(allocation ? { allocation } : {})
});

// A tenant's ledger as the server stores it: each month carries in what the month before left
// (`balance`), and `grandTotal` is the month's own bill plus that carry.
function ledgerOf(months) {
  let balance = 0;
  return months.map(
    ({
      y = 2026,
      m,
      rent = 500,
      charges = 0,
      extra = 0,
      vat = 0,
      discount = 0,
      pays = []
    }) => {
      const paid = round2(pays.reduce((s, p) => s + p.amount, 0));
      const grandTotal = round2(
        rent + charges + extra + vat - discount + balance
      );
      const row = {
        term: termOf(y, m),
        preTaxAmounts: [{ amount: rent }],
        charges: charges ? [{ amount: charges }] : [],
        debts: extra
          ? [{ description: 'ΔΟΚΙΜΗ', amount: extra, origin: 'settlement' }]
          : [],
        vats: vat ? [{ amount: vat }] : [],
        discounts: discount ? [{ amount: discount }] : [],
        payments: pays,
        total: {
          preTaxAmount: rent,
          charges,
          debts: extra,
          vat,
          discount,
          balance,
          grandTotal,
          payment: paid
        }
      };
      balance = round2(grandTotal - paid);
      return row;
    }
  );
}

const M = {};
const year = (...ledgers) =>
  M.dashboard._computeTotalYearRevenues(
    ledgers.map((rents) => ({ rents })),
    M.moment.utc('2026-01-01'),
    M.moment.utc('2026-12-31')
  );

// ── the collections `all()` reads ──────────────────────────────────────────────────────
let db;
const query = (v) => {
  const p = Promise.resolve(v);
  p.lean = async () => v;
  p.select = () => query(v);
  p.sort = () => query(v);
  p.limit = () => query(v);
  return p;
};
// What the tenants pipeline of `all()` asks the database for: the `rents` the `$filter` keeps,
// and the `ledger` the `$map` builds out of ALL the rents (only the fields it names).
const valueOf = (template, r) => {
  if (typeof template === 'string') {
    return template.startsWith('$$r.')
      ? template
          .slice(4)
          .split('.')
          .reduce((o, k) => o?.[k], r)
      : template;
  }
  if (template && typeof template === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(template)) {
      const x = valueOf(v, r);
      if (x !== undefined) out[k] = x;
    }
    return out;
  }
  return template;
};
function aggregate(pipeline) {
  const project = pipeline.find((s) => s.$project)?.$project;
  return db.tenants.map((tenant) => {
    const out = {
      _id: tenant._id,
      name: tenant.name,
      endDate: tenant.endDate,
      properties: tenant.properties,
      rents: tenant.rents
    };
    const kept = project?.rents?.$filter?.cond?.$in?.[1];
    if (kept)
      out.rents = tenant.rents.filter((r) =>
        kept.includes(String(r.term).slice(0, 4))
      );
    if (project && 'ledger' in project) {
      const map = project.ledger.$map;
      out.ledger = tenant.rents.map((r) => valueOf(map.in, r));
    }
    return out;
  });
}

beforeAll(async () => {
  i18n.configure({
    locales: ['en'],
    defaultLocale: 'en',
    objectNotation: false,
    updateFiles: false,
    syncFiles: false,
    staticCatalog: { en: {} }
  });
  class ServiceError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }
  const OwnerStatement = await import(
    '../../../common/src/utils/ownerstatement.ts'
  );
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  const BuildingProjection = await import(
    '../../../common/src/utils/buildingprojection.ts'
  );
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Tenant: { aggregate: async (pipeline) => aggregate(pipeline) },
      Building: { find: () => query([]) },
      Property: { find: () => query([]), countDocuments: async () => 1 },
      Bill: { find: () => query([]) }
    },
    BillTerm: {
      billTermFitsExpense: () => ({ fits: true }),
      billTermIsOutsideExpense: () => false,
      computeChargeTerm: () => undefined
    },
    logger: { info() {}, error() {}, warn() {}, debug() {} },
    ServiceError,
    OwnerStatement,
    ShareBasis,
    BuildingProjection,
    Pagination: {},
    Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) },
    Crypto: { encrypt: (v) => v, decrypt: (v) => v }
  }));
  jest.unstable_mockModule('../managers/occupantmanager.js', () => ({
    _attachTenantGroupsToBuildings: async () => {}
  }));
  M.moment = (await import('moment')).default;
  M.dashboard = await import('../managers/dashboardmanager.js');
});

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(TODAY), doNotFake: ALL_BUT_DATE });
  db = { tenants: [] };
});
afterAll(() => {
  jest.useRealTimers();
});

// ── 1. the reviewer's ledger and its neighbours ────────────────────────────────────────
describe("an earlier month's extra charge paid later is not rent income", () => {
  // September: rent 500 + extra charge 100, 1 paid (rent). October: rent 500, nothing paid.
  // November: 1.599 with the automatic allocation (1.099 previous balance + 500 rent).
  it("the reviewer's ledger: cash 1.600 is rent 1.500 + extra charge 100", () => {
    const ledger = ledgerOf([
      { m: 9, extra: 100, pays: [pay(1, alloc(['rent', 1]))] },
      { m: 10 },
      {
        m: 11,
        pays: [pay(1599, alloc(['previousBalance', 1099], ['rent', 500]))]
      }
    ]);
    expect(ledger[2].total.balance).toBe(1099);
    expect(year(ledger)).toBe(1500);
  });

  it('a part catch-up: 600 as previous balance settles September whole, its extra charge included', () => {
    const ledger = ledgerOf([
      { m: 9, extra: 100 },
      { m: 10 },
      { m: 11, pays: [pay(600, alloc(['previousBalance', 600]))] }
    ]);
    expect(year(ledger)).toBe(500);
  });

  it('the full catch-up of the same ledger (1.100) is 1.000', () => {
    const ledger = ledgerOf([
      { m: 9, extra: 100 },
      { m: 10 },
      { m: 11, pays: [pay(1100, alloc(['previousBalance', 1100]))] }
    ]);
    expect(year(ledger)).toBe(1000);
  });

  it("on a VAT lease: the rent's VAT and the extra charge with its VAT are all pass-through", () => {
    // As the sandbox stored it (24%): extra charge typed as 100 gross is 80,65 net + 19,36 VAT,
    // the rent's own VAT is 120; September's bill is 720,01, its rent 500.
    const ledger = ledgerOf([
      { m: 9, extra: 80.65, vat: 139.36, pays: [pay(1, alloc(['rent', 1]))] },
      { m: 10, vat: 120 },
      {
        m: 11,
        vat: 120,
        pays: [pay(1339.01, alloc(['previousBalance', 1339.01]))]
      }
    ]);
    expect(ledger[1].total.balance).toBe(719.01);
    // 1 + (1.339,01 − 220,01 − 120 on pass-through) = 1 + 999 = 1.000 of rent
    expect(year(ledger)).toBe(1000);
  });
});

describe('the order in which a payment settles the carried debt', () => {
  const catchUp = (amount) =>
    ledgerOf([
      { m: 9, extra: 100 },
      { m: 10 },
      { m: 11, pays: [pay(amount, alloc(['previousBalance', amount]))] }
    ]);

  it('inside a month the pass-through part is settled LAST', () => {
    expect(year(catchUp(300))).toBe(300); // all of it on September's rent
    expect(year(catchUp(550))).toBe(500); // 500 of rent, then 50 of the extra charge
  });

  it('the oldest month is settled first', () => {
    // September (rent 500 + extra 100) is older than October (500): 550 pays September's rent
    // and 50 of its extra charge. Newest first would put 500 on October and 50 on September's rent.
    expect(year(catchUp(550))).toBe(500);
    expect(year(catchUp(1100))).toBe(1000);
  });
});

describe('what the ledger really carries into the next month', () => {
  it('a payment without allocation, paid in October, has already settled part of September', () => {
    const ledger = ledgerOf([
      { m: 9, extra: 100 },
      { m: 10, pays: [pay(100)] }, // legacy: counted in full, as always
      { m: 11, pays: [pay(500, alloc(['previousBalance', 500]))] }
    ]);
    expect(ledger[2].total.balance).toBe(1000);
    // 100 (legacy, in full) + 400 (September's remaining 400 of rent, then its 100 of extra
    // charge: 100 of it is not income) = 500 of rent for 600 cash
    expect(year(ledger)).toBe(500);
  });

  it('a payment without allocation that overpays is counted in full; the credit is carried', () => {
    const ledger = ledgerOf([
      { m: 9, extra: 100, pays: [pay(700)] }, // 100 over: the carried balance is −100
      { m: 10, pays: [pay(400, alloc(['rent', 400]))] },
      { m: 11, pays: [pay(500, alloc(['rent', 500]))] }
    ]);
    expect(ledger[1].total.balance).toBe(-100);
    expect(year(ledger)).toBe(1600);
  });

  it("the part of a payment that pays the carried debt does not pay the month's own bill", () => {
    // October (rent 500 + extra charge 100) is itself paid 500 for September's debt; November
    // pays 550 of the 600 October still owes: 500 of rent and 50 of the extra charge.
    const ledger = ledgerOf([
      { m: 9 },
      { m: 10, extra: 100, pays: [pay(500, alloc(['previousBalance', 500]))] },
      { m: 11, pays: [pay(550, alloc(['previousBalance', 550]))] }
    ]);
    expect(ledger[2].total.balance).toBe(600);
    expect(year(ledger)).toBe(1000);
  });

  it('own-month allocations to the extra charge settle it: it is not found again later', () => {
    const ledger = ledgerOf([
      { m: 9, extra: 100, pays: [pay(100, alloc(['extracharge', 100]))] },
      { m: 10, pays: [pay(500, alloc(['previousBalance', 500]))] }
    ]);
    expect(ledger[1].total.balance).toBe(500);
    expect(year(ledger)).toBe(500);
  });

  it('own-month allocations to the VAT settle it too', () => {
    const ledger = ledgerOf([
      { m: 9, vat: 120, pays: [pay(120, alloc(['vat', 120]))] },
      { m: 10, vat: 120, pays: [pay(500, alloc(['previousBalance', 500]))] }
    ]);
    expect(ledger[1].total.balance).toBe(500);
    expect(year(ledger)).toBe(500);
  });

  it('own-month allocations to the rent leave the extra charge in the list', () => {
    const ledger = ledgerOf([
      { m: 9, extra: 100, pays: [pay(500, alloc(['rent', 500]))] },
      { m: 10, pays: [pay(100, alloc(['previousBalance', 100]))] }
    ]);
    expect(year(ledger)).toBe(500); // the 100 later paid is the extra charge
  });
});

describe('the walk covers every year; the sum covers the year', () => {
  it('a debt of two years ago, paid this year, is read against its own months', () => {
    const ledger = ledgerOf([
      { y: 2024, m: 9, extra: 100 },
      { y: 2024, m: 10 },
      {
        y: 2026,
        m: 1,
        pays: [pay(1100, alloc(['previousBalance', 1100]), '05/01/2026')]
      }
    ]);
    expect(ledger[2].total.balance).toBe(1100);
    expect(year(ledger)).toBe(1000);
  });

  it('only the payments dated in the year are summed', () => {
    const ledger = ledgerOf([
      {
        y: 2025,
        m: 9,
        extra: 100,
        pays: [
          pay(600, alloc(['rent', 500], ['extracharge', 100]), '05/09/2025')
        ]
      },
      { y: 2025, m: 10, pays: [pay(500, alloc(['rent', 500]), '05/10/2025')] },
      { y: 2026, m: 1, pays: [pay(500, alloc(['rent', 500]), '05/01/2026')] }
    ]);
    expect(year(ledger)).toBe(500);
  });

  it("a payment of an earlier year that settled the rent leaves only the extra charge for this year's", () => {
    const ledger = ledgerOf([
      { y: 2025, m: 9, extra: 100 },
      {
        y: 2025,
        m: 10,
        pays: [pay(500, alloc(['previousBalance', 500]), '05/10/2025')]
      },
      {
        y: 2026,
        m: 1,
        pays: [pay(100, alloc(['previousBalance', 100]), '05/01/2026')]
      }
    ]);
    expect(year(ledger)).toBe(0); // the 100 paid in January is the extra charge
  });

  it('the rows may be stored in any order', () => {
    const ledger = ledgerOf([
      { m: 9, extra: 100 },
      { m: 10 },
      { m: 11, pays: [pay(550, alloc(['previousBalance', 550]))] }
    ]);
    expect(year([...ledger].reverse())).toBe(year(ledger));
    expect(year([ledger[2], ledger[0], ledger[1]])).toBe(500);
  });
});

// ── 2. the figure does not move where nothing is pass-through ──────────────────────────
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const intIn = (rand, a, b) => a + Math.floor(rand() * (b - a + 1));
const pick = (rand, list) => list[Math.floor(rand() * list.length)];

// The arithmetic of ba4fe2ae, kept here as the reference: the part of a payment that
// pays earlier months counts whole.
function reference(tenants, begin, end) {
  if (!(tenants.length > 0)) return 0;
  const total = tenants.reduce((running, { rents = [] }) => {
    let sum = 0;
    rents.forEach((rent) => {
      (rent.payments || []).forEach((payment) => {
        if (!payment.date || Number(payment.amount) === 0) return;
        const when = M.moment.utc(payment.date, 'DD/MM/YYYY');
        if (!when.isBetween(begin, end, 'day', '[]')) return;
        const allocation = Array.isArray(payment.allocation)
          ? payment.allocation
          : null;
        if (allocation && allocation.length) {
          const nonRevenue = allocation.reduce(
            (s, a) =>
              new Set(['vat', 'extracharge', 'deposit']).has(
                String(a?.category || '')
              )
                ? s + (Number(a?.amount) || 0)
                : s,
            0
          );
          sum = sum + Math.max(0, (Number(payment.amount) || 0) - nonRevenue);
        } else {
          sum = sum + payment.amount;
        }
      });
    });
    return running + sum;
  }, 0);
  return Math.round((Number(total) || 0) * 100) / 100;
}

// A random tenant as the server would keep it, in whole cents so that nothing drifts.
// `lines(row)` are the owed lines in the server's own order; a payment is spread over them.
function randomLedger(rand, { passThrough, modes, finalPayoff = false }) {
  const count = intIn(rand, 2, 9);
  const startMonth = intIn(rand, 0, 11) + (rand() < 0.5 ? 0 : 12); // from 2025 or 2026
  const months = [];
  let carried = 0; // cents
  let incomeBilled = 0;
  for (let i = 0; i < count; i++) {
    const idx = startMonth + i;
    const y = 2025 + Math.floor(idx / 12);
    const m = (idx % 12) + 1;
    const rent = pick(rand, [30000, 45000, 50000, 72550]);
    const charges = rand() < 0.3 ? pick(rand, [2000, 3525]) : 0;
    const discount = rand() < 0.15 ? 2500 : 0;
    const extra =
      passThrough && rand() < 0.3 ? pick(rand, [10000, 8065, 4000]) : 0;
    const vat =
      passThrough && rand() < 0.3 ? pick(rand, [12000, 13936, 2450]) : 0;
    const own = rent + charges + extra + vat - discount;
    const lines = [
      ['previousBalance', Math.max(0, carried)],
      ['rent', rent],
      ['propertyCharge', charges],
      ['vat', vat],
      ['extracharge', extra]
    ].filter(([, a]) => a > 0);
    // the discount takes from the rent line, as grandTotal does
    const rentLine = lines.find(([c]) => c === 'rent');
    rentLine[1] -= discount;
    const payable = lines.reduce((s, [, a]) => s + a, 0);
    const mode = finalPayoff && i === count - 1 ? 'payoff' : pick(rand, modes);
    const payments = [];
    const dateOf = () =>
      pick(rand, ['05/03/2026', '15/06/2026', '20/11/2026', '02/02/2026']);
    const spread = (cents, ordered) => {
      const out = [];
      let left = cents;
      for (const [category, amount] of ordered) {
        const take = Math.min(left, amount);
        if (take > 0) out.push({ category, amount: take / 100 });
        left -= take;
      }
      return out;
    };
    const book = (cents, allocation) =>
      payments.push({
        date: dateOf(),
        type: 'cash',
        amount: cents / 100,
        ...(allocation ? { allocation } : {})
      });
    if (mode === 'auto' || mode === 'twice') {
      let left = Math.floor(rand() * payable);
      if (left > 0) book(left, spread(left, lines));
      if (mode === 'twice') {
        const rest = payable - left;
        const second = Math.floor(rand() * rest);
        if (second > 0) book(second, spread(second, spreadLeft(lines, left)));
      }
    } else if (mode === 'payoff') {
      if (payable > 0) book(payable, spread(payable, lines));
    } else if (mode === 'explicit') {
      const allocation = lines
        .map(([category, amount]) => [
          category,
          Math.floor(rand() * (amount + 1))
        ])
        .filter(([, a]) => a > 0)
        .map(([category, a]) => ({ category, amount: a / 100 }));
      const cents = allocation.reduce(
        (s, a) => s + Math.round(a.amount * 100),
        0
      );
      if (cents > 0) book(cents, allocation);
    } else if (mode === 'legacy') {
      const cents = Math.floor(rand() * payable);
      if (cents > 0) book(cents);
    } else if (mode === 'over') {
      const cents = payable + intIn(rand, 1, 20000);
      book(cents, rand() < 0.5 ? undefined : spread(payable, lines));
    }
    const paid = payments.reduce((s, p) => s + Math.round(p.amount * 100), 0);
    months.push({
      y,
      m,
      rent: rent / 100,
      charges: charges / 100,
      extra: extra / 100,
      vat: vat / 100,
      discount: discount / 100,
      pays: payments
    });
    incomeBilled += rent + charges - discount;
    carried = carried + own - paid;
  }
  return { rows: ledgerOf(months), incomeBilled: incomeBilled / 100 };
}
// What is left of each line after `paidCents` have been taken from them in order.
function spreadLeft(lines, paidCents) {
  let left = paidCents;
  return lines.map(([category, amount]) => {
    const take = Math.min(left, amount);
    left -= take;
    return [category, amount - take];
  });
}

describe('without an extra charge or VAT anywhere the figure is what it was', () => {
  it('equals the earlier arithmetic on 400 random ledgers (late, part, ahead, legacy, credits)', () => {
    const rand = prng(20261206);
    const modes = ['none', 'auto', 'twice', 'explicit', 'legacy', 'over'];
    const begin = M.moment.utc('2026-01-01');
    const end = M.moment.utc('2026-12-31');
    let mismatches = 0;
    let nonZero = 0;
    for (let n = 0; n < 400; n++) {
      const tenants = Array.from({ length: intIn(rand, 1, 3) }, () => ({
        rents: randomLedger(rand, { passThrough: false, modes }).rows
      }));
      const expected = reference(tenants, begin, end);
      if (expected > 0) nonZero++;
      if (
        M.dashboard._computeTotalYearRevenues(tenants, begin, end) !== expected
      )
        mismatches++;
    }
    expect(mismatches).toBe(0);
    expect(nonZero).toBeGreaterThan(300);
  });

  it('the reference does differ where an extra charge is paid later (the test can fail)', () => {
    const ledger = ledgerOf([
      { m: 9, extra: 100, pays: [pay(1, alloc(['rent', 1]))] },
      { m: 10 },
      {
        m: 11,
        pays: [pay(1599, alloc(['previousBalance', 1099], ['rent', 500]))]
      }
    ]);
    expect(
      reference(
        [{ rents: ledger }],
        M.moment.utc('2026-01-01'),
        M.moment.utc('2026-12-31')
      )
    ).toBe(1600);
  });
});

describe('once everything is paid, the income is the rent that was billed', () => {
  it('on 400 random ledgers with extra charges and VAT, any way of paying part', () => {
    const rand = prng(8675309);
    const modes = ['none', 'auto', 'twice', 'explicit'];
    const begin = M.moment.utc('2026-01-01');
    const end = M.moment.utc('2026-12-31');
    const wrong = [];
    for (let n = 0; n < 400; n++) {
      const { rows, incomeBilled } = randomLedger(rand, {
        passThrough: true,
        modes,
        finalPayoff: true
      });
      const got = M.dashboard._computeTotalYearRevenues(
        [{ rents: rows }],
        begin,
        end
      );
      if (got !== round2(incomeBilled))
        wrong.push({ n, got, expected: round2(incomeBilled) });
    }
    expect({ wrong: wrong.length, first: wrong.slice(0, 3) }).toEqual({
      wrong: 0,
      first: []
    });
  });
});

// ── 3. odd rows ────────────────────────────────────────────────────────────────────────
describe('rows that are not what the server writes', () => {
  const reviewers = () =>
    ledgerOf([
      { m: 9, extra: 100, pays: [pay(1, alloc(['rent', 1]))] },
      { m: 10 },
      {
        m: 11,
        pays: [pay(1599, alloc(['previousBalance', 1099], ['rent', 500]))]
      }
    ]);
  const asText = (v) =>
    Array.isArray(v)
      ? v.map(asText)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, asText(x)]))
        : typeof v === 'number'
          ? String(v)
          : v;

  it('amounts, terms and balances written as text give the same figure', () => {
    expect(year(asText(reviewers()))).toBe(1500);
  });

  it('never throws and never gives NaN', () => {
    const rows = reviewers();
    const odd = [
      [],
      [null],
      [undefined, 5, 'x', {}, []],
      [{ term: 2026090100 }],
      [
        {
          term: 2026090100,
          total: null,
          payments: [pay(100, alloc(['previousBalance', 100]))]
        }
      ],
      [
        {
          term: 2026090100,
          total: { grandTotal: 'abc', balance: 'x' },
          payments: 'x'
        }
      ],
      [
        { term: 'abc', total: { grandTotal: 600 }, payments: [pay(50, 'oops')] }
      ],
      [{ payments: [pay('abc', alloc(['previousBalance', 'abc']))] }],
      [
        { payments: [pay(NaN, alloc(['previousBalance', NaN], ['vat', null]))] }
      ],
      [
        {
          payments: [
            {
              amount: 100,
              date: '05/12/2026',
              allocation: [null, 7, { amount: 1 }]
            }
          ]
        }
      ],
      [
        {
          term: 2026090100,
          debts: 'x',
          vats: 5,
          total: { grandTotal: 100, vat: 'x' },
          payments: [pay(10, alloc(['previousBalance', 10]))]
        }
      ],
      // a carried credit
      ledgerOf([
        { m: 9, pays: [pay(900)] },
        { m: 10, pays: [pay(50, alloc(['previousBalance', 50]))] }
      ]),
      // the same month twice
      [...rows, ...rows],
      [rows[0], rows[0], rows[2]],
      // allocation larger than the payment, and than the debt
      ledgerOf([
        { m: 9, extra: 100 },
        { m: 10, pays: [pay(10, alloc(['previousBalance', 99999]))] }
      ])
    ];
    for (const rents of odd) {
      expect(() => year(rents)).not.toThrow();
      expect(Number.isFinite(year(rents))).toBe(true);
    }
    expect(
      Number.isFinite(
        M.dashboard._computeTotalYearRevenues(
          [{ rents: null }],
          M.moment.utc('2026-01-01'),
          M.moment.utc('2026-12-31')
        )
      )
    ).toBe(true);
    expect(
      M.dashboard._computeTotalYearRevenues(
        [],
        M.moment.utc('2026-01-01'),
        M.moment.utc('2026-12-31')
      )
    ).toBe(0);
  });

  it('a payment larger than the debt it was written against counts the rest as income', () => {
    const ledger = ledgerOf([
      { m: 9, extra: 100 },
      { m: 10, pays: [pay(700, alloc(['previousBalance', 700]))] }
    ]);
    expect(year(ledger)).toBe(600); // 100 of it pays the extra charge, the other 600 is income
  });

  it('a row without a carried balance does not bring the list down', () => {
    const rows = [
      {
        term: 2026090100,
        total: { grandTotal: 600 },
        debts: [{ amount: 100 }]
      },
      {
        term: 2026100100,
        total: { grandTotal: 1100 },
        payments: [pay(600, alloc(['previousBalance', 600]))]
      }
    ];
    expect(year(rows)).toBe(500); // the extra charge of September is still in the list
  });
});

// ── 4. the handler hands the function the whole ledger ─────────────────────────────────
describe('GET /dashboard', () => {
  const tenantWith = (rents) => ({
    _id: 'aaaaaaaaaaaaaaaaaaaa0101',
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    endDate: new Date('2028-08-31T00:00:00Z'),
    properties: [{ propertyId: 'aaaaaaaaaaaaaaaaaaaa0201' }],
    rents
  });
  const answer = async () => {
    const res = { json: jest.fn() };
    await M.dashboard.all({ realm: { _id: 'aaaaaaaaaaaaaaaaaaaa0001' } }, res);
    return res.json.mock.calls[0][0];
  };

  it('reads a debt of two years ago against its own months', async () => {
    db.tenants = [
      tenantWith(
        ledgerOf([
          { y: 2024, m: 9, extra: 100, vat: 120 },
          { y: 2024, m: 10 },
          {
            y: 2026,
            m: 1,
            pays: [pay(1220, alloc(['previousBalance', 1220]), '05/01/2026')]
          }
        ])
      )
    ];
    const out = await answer();
    expect(out.overview.totalYearRevenues).toBe(1000); // 1.220 − 100 extra charge − 120 VAT
  });

  // Money received this year is this year's income whichever month's page it was written
  // on. While only this year's and last year's rows were loaded, a payment written on an
  // older month was left out of the tile.
  it("counts a payment received this year on a month older than last year's", async () => {
    db.tenants = [
      tenantWith(
        ledgerOf([
          { y: 2024, m: 9, pays: [pay(500, undefined, '05/12/2026')] },
          { y: 2024, m: 10 }
        ])
      )
    ];
    const out = await answer();
    expect(out.overview.totalYearRevenues).toBe(500);
  });

  it('leaves out a payment received in an earlier year', async () => {
    db.tenants = [
      tenantWith(
        ledgerOf([
          { y: 2024, m: 9, pays: [pay(500, undefined, '05/12/2024')] },
          { y: 2026, m: 10, pays: [pay(300, undefined, '05/10/2026')] }
        ])
      )
    ];
    const out = await answer();
    expect(out.overview.totalYearRevenues).toBe(300);
  });

  it('does not hand the ledger out', async () => {
    db.tenants = [
      tenantWith(
        ledgerOf([
          { m: 9, extra: 100 },
          { m: 10, pays: [pay(100, alloc(['previousBalance', 100]))] }
        ])
      )
    ];
    const out = await answer();
    expect(JSON.stringify(out)).not.toMatch(/ledger/);
  });
});
