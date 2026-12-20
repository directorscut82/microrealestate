/* eslint-env node, jest */
/**
 * OV1 — an owner named twice in one apartment has his payment counted ONCE on the «Ιδιοκτήτες» list.
 *
 * «Μονάδες → Επεξεργασία → Προσθήκη συνιδιοκτήτη» saves the remaining 10 % under the first owner's
 * name and ΑΦΜ: A 50 % + B 40 % + A 10 %. The owner statement already treats A as ONE owner of 60 %
 * (billed the sum of his slices, his payments counted once). The list used to credit a payment
 * tagged with his key IN FULL to each of his slices («paid 120» for a payment of 60), and its
 * payment window saw each slice as a charge of its own, so a payment of 60 on the row was refused.
 * The list now shows ONE line per stored row for him, equal to the statement's.
 *
 * It meets RK (d0edd109: a payment's tag that is no current key resolves to the row's one current
 * owner with the same ΑΦΜ). Both hold together:
 *   - a tag is the payer's when it resolves to him (RK), and his payments are counted once on his one
 *     line (this order); the check «every tagged euro maps to a current owner» counts each owner once;
 *   - a payment that matches nobody (no tag, or a tag that resolves to nobody) is divided among the
 *     parties that have a line of an apartment where an owner is named twice, to the cent;
 *   - everything for an apartment where nobody is named twice answers EXACTLY as d0edd109 does. That
 *     code is in fixtures/ownermanager.rk.ts and fixtures/ownerstatement.rk.ts, verbatim: the rows of
 *     such apartments are compared with it, per owner and per line (compareWithD0, fixtures/
 *     ownerRowsHarness.js), in organisations of our own AND in the worlds of RK's generator.
 *
 * Synthetic data only: ΔΟΚΙΜΗ names, tax numbers of the 9990000xx band.
 */
import { Collections, OwnerStatement, Service } from '@microrealestate/common';
import * as OwnerManager from '../managers/ownermanager.ts';
import * as StatementData from '../../../pdfgenerator/data/owner_statement/index.js';
import {
  A,
  B,
  KEY_A,
  KEY_B,
  REALM_ID,
  CURRENT,
  D0,
  building,
  cash,
  compareWithD0,
  duplicateApartments,
  ownerKeysOfRow,
  prng,
  r2,
  randomOrg,
  row,
  rowsAccountFor,
  rowsWithout,
  tagStatus,
  termOf
} from './fixtures/ownerRowsHarness.js';
import { makeWorld } from './fixtures/ownerRandomWorld.js';
import { walkAside } from './fixtures/ownerWalkModel.js';
import * as NasManager from './fixtures/ownermanager.nas.ts';
import * as NasStatement from './fixtures/ownerstatement.nas.ts';

// ── the collections ────────────────────────────────────────────────────────────────────
const ORIGINAL = {};
let buildings = [];
beforeAll(() => {
  ORIGINAL.realm = Collections.Realm.findById;
  ORIGINAL.building = Collections.Building.find;
  ORIGINAL.tenant = Collections.Tenant.find;
  ORIGINAL.service = Service.getInstance;
  Collections.Realm.findById = () => ({
    lean: async () => ({
      _id: REALM_ID,
      name: 'ΔΟΚΙΜΗ ΟΡΓΑΝΙΣΜΟΣ',
      isCompany: false,
      contacts: [
        { name: 'ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ', phone1: '6900000000', email: '' }
      ],
      addresses: []
    })
  });
  Collections.Building.find = () => ({ lean: async () => buildings });
  Collections.Tenant.find = () => ({ lean: async () => [] });
  Service.getInstance = () => ({
    envConfig: { getValues: () => ({ TEMPLATES_DIRECTORY: '/tmp/templates' }) }
  });
});
afterAll(() => {
  Collections.Realm.findById = ORIGINAL.realm;
  Collections.Building.find = ORIGINAL.building;
  Collections.Tenant.find = ORIGINAL.tenant;
  Service.getInstance = ORIGINAL.service;
});
beforeEach(() => {
  buildings = [];
});

// ── the fixtures ───────────────────────────────────────────────────────────────────────
const NOV = termOf(2026, 11);
const DEC = termOf(2026, 12);
// A 50 % + B 40 % + A 10 %: the form's «Προσθήκη συνιδιοκτήτη» saves the rest under A's name
const TWICE = [
  { ...A, percentage: 50 },
  { ...B, percentage: 40 },
  { ...A, percentage: 10 }
];

/** «Ιδιοκτήτες»: the list's own figures for one owner, up to the month `upTo` */
const listOf = (ownerKey, upTo, bs = buildings) =>
  OwnerManager._aggregateOwners(bs, new Set(), undefined, undefined, upTo).get(
    ownerKey
  );

/** The statement's pages (as the PDF's data carries them) for one owner */
async function pagesOf(term, ownerKey) {
  const data = await StatementData.get({ ownerKey, term, realmId: REALM_ID });
  return data.tenant.rents.map((r) => ({ term: r.term, ...r.total }));
}
const lastPage = async (ownerKey) => {
  const pages = await pagesOf('2026,2027', ownerKey);
  return pages[pages.length - 1];
};
/** The statement's totals over every month, as the e-mail body and the SMS read them */
const statementTotals = (ownerKey, bs = buildings) =>
  OwnerStatement.buildOwnerStatement(bs, ownerKey, [], new Set()).totals;

// ── 1. the cases: list = statement, apartment A 50 % + B 40 % + A 10 %, a charge of 100 ─

describe('an owner named twice (A 50 % + B 40 % + A 10 %), a charge of 100: A is billed 60', () => {
  // [what is on the row, what the list shows A: paid, owes]
  const cases = [
    ['no payment', [], {}, 0, 60],
    ['tagged 60', [cash(60, KEY_A)], {}, 60, 0],
    ['tagged 50', [cash(50, KEY_A)], {}, 50, 10],
    ['tagged 30', [cash(30, KEY_A)], {}, 30, 30],
    [
      'tagged 30 + 20 (two payments)',
      [cash(30, KEY_A), cash(20, KEY_A)],
      {},
      50,
      10
    ],
    ['untagged 100 (the whole row)', [cash(100)], {}, 60, 0],
    ['untagged 60: his part is 36', [cash(60)], {}, 36, 24],
    ['ticked paid, no cash', [], { paid: true }, 60, 0]
  ];
  it.each(cases)('%s', async (_name, payments, extra, paid, owes) => {
    buildings = [building([row(NOV, 100, payments, extra)], TWICE)];
    const list = listOf(KEY_A, NOV);
    expect([list.totalAmount, list.totalPaid, list.totalOutstanding]).toEqual([
      60,
      paid,
      owes
    ]);
    // ONE line for the stored row, not one per slice
    expect(list.charges).toHaveLength(1);
    expect(list.charges[0].amount).toBe(60);
    expect([list.charges[0].paidAmount, list.charges[0].outstanding]).toEqual([
      paid,
      owes
    ]);
    // what the payments grid sums to is the header's figure, payments shown once (a ticked row has none)
    const grid = list.charges[0].payments.reduce((s, p) => r2(s + p.amount), 0);
    expect(grid).toBe(payments.length ? paid : 0);
    // …and the statement's last page and totals say the same
    expect((await lastPage(KEY_A)).newBalance).toBe(owes);
    expect(statementTotals(KEY_A)).toEqual({
      amount: 60,
      paid,
      outstanding: owes
    });
  });

  it('B is billed 40 and is untouched by A’s payment', async () => {
    buildings = [building([row(NOV, 100, [cash(30, KEY_A)])], TWICE)];
    const b = listOf(KEY_B, NOV);
    expect(b.charges).toHaveLength(1);
    expect([b.totalAmount, b.totalPaid, b.totalOutstanding]).toEqual([
      40, 0, 40
    ]);
    expect((await lastPage(KEY_B)).newBalance).toBe(40);
  });

  it('what the page of the owner shows for the row: ONE charge with his two slices named in its split', () => {
    buildings = [building([row(NOV, 100)], TWICE)];
    const [line] = listOf(KEY_A, NOV).charges;
    expect(line.coOwners.map((s) => [s.name, s.percentage, s.amount])).toEqual([
      [A.name, 50, 50],
      [B.name, 40, 40],
      [A.name, 10, 10]
    ]);
  });

  it('a credit row beside the re-opened liability (a cancelled-and-restored charge) counts his part once', async () => {
    // the liability is open again (100); the money of the first payment (100, untagged) is kept
    // on an inert credit row: A's part of it is 60 and settles his 60
    const credit = row(NOV, 0, [cash(100)], { source: 'credit', paid: false });
    buildings = [building([row(NOV, 100), credit], TWICE)];
    const list = listOf(KEY_A, NOV);
    expect([list.totalAmount, list.totalPaid, list.totalOutstanding]).toEqual([
      60, 60, 0
    ]);
    expect(list.charges.filter((c) => c.source === 'credit')).toHaveLength(1);
    expect((await lastPage(KEY_A)).newBalance).toBe(0);
    expect(statementTotals(KEY_A)).toEqual({
      amount: 60,
      paid: 60,
      outstanding: 0
    });
  });

  it('a credit row of money tagged with his key counts it once', async () => {
    const credit = row(NOV, 0, [cash(40, KEY_A)], {
      source: 'credit',
      paid: false
    });
    buildings = [building([row(NOV, 100), credit], TWICE)];
    const list = listOf(KEY_A, NOV);
    expect([list.totalAmount, list.totalPaid, list.totalOutstanding]).toEqual([
      60, 40, 20
    ]);
    expect((await lastPage(KEY_A)).newBalance).toBe(20);
    expect(statementTotals(KEY_A)).toEqual({
      amount: 60,
      paid: 40,
      outstanding: 20
    });
  });
});

describe('A 40 + A 40 + B 20, A pays 80', () => {
  const owners = [
    { ...A, percentage: 40 },
    { ...A, percentage: 40 },
    { ...B, percentage: 20 }
  ];
  it('one line 80 / 80 / 0, totalPaid 80; B owes 20', async () => {
    buildings = [building([row(NOV, 100, [cash(80, KEY_A)])], owners)];
    const a = listOf(KEY_A, NOV);
    expect(a.charges).toHaveLength(1);
    expect([
      a.charges[0].amount,
      a.charges[0].paidAmount,
      a.charges[0].outstanding
    ]).toEqual([80, 80, 0]);
    expect([a.totalAmount, a.totalPaid, a.totalOutstanding]).toEqual([
      80, 80, 0
    ]);
    const b = listOf(KEY_B, NOV);
    expect([b.totalAmount, b.totalPaid, b.totalOutstanding]).toEqual([
      20, 0, 20
    ]);
    expect((await lastPage(KEY_A)).newBalance).toBe(0);
  });
});

describe('an owner named three times (30 + 20 + 10 % of the row, B 40 %)', () => {
  const owners = [
    { ...A, percentage: 30 },
    { ...B, percentage: 40 },
    { ...A, percentage: 20 },
    { ...A, percentage: 10 }
  ];
  it('one line of 60; a tagged 25 leaves 35', async () => {
    buildings = [building([row(NOV, 100, [cash(25, KEY_A)])], owners)];
    const a = listOf(KEY_A, NOV);
    expect(a.charges).toHaveLength(1);
    expect([a.totalAmount, a.totalPaid, a.totalOutstanding]).toEqual([
      60, 25, 35
    ]);
    expect((await lastPage(KEY_A)).newBalance).toBe(35);
  });
});
/** the request the window sends, against a live copy of the building; returns the building after */
async function post(rows, body, ownerKey = KEY_A, owners = TWICE) {
  const live = (() => {
    const plain = building(rows, owners);
    Object.assign(rows, {
      id: (rowId) => rows.find((r) => String(r._id) === String(rowId)) ?? null
    });
    return {
      ...plain,
      toObject: () => JSON.parse(JSON.stringify(plain)),
      save: async () => {}
    };
  })();
  const find = Collections.Building.find;
  Collections.Building.find = () => {
    const p = Promise.resolve([live]);
    p.lean = async () => [live.toObject()];
    return p;
  };
  try {
    await OwnerManager.pay(
      {
        realm: { _id: REALM_ID },
        params: { ownerKey },
        body: { payment: body }
      },
      { json: () => {}, status: () => ({ json: () => {} }) }
    );
  } finally {
    Collections.Building.find = find;
  }
  return live.toObject();
}


describe('an owner named once is unchanged', () => {
  it('A 60 % + B 40 %: each his own line, a tagged payment credited to its payer only', () => {
    buildings = [
      building(
        [row(NOV, 100, [cash(30, KEY_A)])],
        [
          { ...A, percentage: 60 },
          { ...B, percentage: 40 }
        ]
      )
    ];
    const a = listOf(KEY_A, NOV);
    const b = listOf(KEY_B, NOV);
    expect([a.totalAmount, a.totalPaid, a.totalOutstanding]).toEqual([
      60, 30, 30
    ]);
    expect([b.totalAmount, b.totalPaid, b.totalOutstanding]).toEqual([
      40, 0, 40
    ]);
    const { seen, diffs } = compareWithD0(buildings, NOV);
    expect(diffs).toEqual([]);
    expect([seen.rows.size, seen.owners]).toEqual([1, 2]);
  });
});

// ── 2. a payer's name corrected after he paid (RK) in an apartment that names an owner twice ──
// The seven shapes four review passes found. Each is run through BOTH codes: d0edd109 (RK, fixtures/
// *.rk.ts) and this tree. Where this commit differs from d0edd109 on a row with no duplicate it is a
// defect; on a row with a duplicate the difference is the point and is stated in the test.
const B_NOW = { name: 'ΔΟΚΙΜΗ ΒΗΤΑ ΔΙΟΡΘΩΜΕΝΟ', taxId: B.taxId };
const A_NOW = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ ΔΙΟΡΘΩΜΕΝΟ', taxId: A.taxId };
const KEY_B_NOW = OwnerStatement.ownerKeyOf(B_NOW);
const KEY_A_NOW = OwnerStatement.ownerKeyOf(A_NOW);
const KEY_REST = OwnerStatement.loipoiKey('b1', 'p1');
const realm = { _id: REALM_ID, locale: 'el', currency: 'EUR' };

/** the building card (the owners' bar), as ownerBarOfBuilding sums it, for either reader */
const cardOf = (impl, b) => {
  let owed = 0;
  let paid = 0;
  for (const agg of impl
    .aggregate([b], new Set(), undefined, undefined, NOV)
    .values()) {
    owed = r2(owed + agg.totalOutstanding);
    for (const c of agg.charges) {
      if (c.term > NOV || Math.floor(c.term / 1000000) !== 2026) continue;
      paid = r2(paid + c.paidAmount);
    }
  }
  return { owed, paid };
};
/**
 * What a reader shows of an organisation: per named owner [billed, paid, owes] of the list and of his
 * statement, how many lines he has, what the building card says, and Σ paid over every line of every
 * owner (the rest's included): the cash the lines hold.
 */
const figures = (impl, bs, who) => {
  const list = impl.aggregate(bs, new Set(), undefined, undefined, NOV);
  const out = { list: {}, statement: {}, lines: {}, card: cardOf(impl, bs[0]) };
  for (const [name, key] of Object.entries(who)) {
    const agg = list.get(key);
    out.list[name] = agg
      ? [agg.totalAmount, agg.totalPaid, agg.totalOutstanding]
      : null;
    out.lines[name] = agg ? agg.charges.length : 0;
    const st = impl.statement(bs, key, [], new Set());
    out.statement[name] = [st.totals.amount, st.totals.paid, st.totals.outstanding];
  }
  out.held = [...list.values()].reduce((s, agg) => r2(s + agg.totalPaid), 0);
  return out;
};

describe('the shapes the reviews found, d0edd109 against this commit', () => {
  const owners25 = [
    { ...A, percentage: 25 },
    { ...A, percentage: 25 },
    { ...B_NOW, percentage: 50 }
  ];
  const who = { A: KEY_A, B: KEY_B_NOW };

  it('(a) A 25 + A 25 + B 50, each pays 25, B renamed: 50 recorded, 50 held, each in his own line', async () => {
    buildings = [
      building([row(NOV, 100, [cash(25, KEY_A), cash(25, KEY_B)])], owners25)
    ];
    // d0edd109 credited A's 25 to each of his two entries: 75 held of 50 recorded
    expect(figures(D0, buildings, who)).toEqual({
      list: { A: [50, 50, 0], B: [50, 25, 25] },
      statement: { A: [50, 25, 25], B: [50, 25, 25] },
      lines: { A: 2, B: 1 },
      card: { owed: 25, paid: 75 },
      held: 75
    });
    expect(figures(CURRENT, buildings, who)).toEqual({
      list: { A: [50, 25, 25], B: [50, 25, 25] },
      statement: { A: [50, 25, 25], B: [50, 25, 25] },
      lines: { A: 1, B: 1 },
      card: { owed: 50, paid: 50 },
      held: 50
    });
    expect(
      await OwnerManager.ownerBarOfBuilding(REALM_ID, realm, buildings[0], 2026, NOV)
    ).toEqual({ owed: 50, paid: 50 });
    expect((await lastPage(KEY_A)).newBalance).toBe(25);
    expect((await lastPage(KEY_B_NOW)).newBalance).toBe(25);
  });

  it('(b) A 25 + A 25, B 30, rest 20; A and B pay 25 each, B renamed: A 25, B 25 (owes 5), the rest 0 — 50 held', () => {
    buildings = [
      building(
        [row(NOV, 100, [cash(25, KEY_A), cash(25, KEY_B)])],
        [
          { ...A, percentage: 25 },
          { ...B_NOW, percentage: 30 },
          { ...A, percentage: 25 }
        ]
      )
    ];
    const w = { ...who, rest: KEY_REST };
    expect(figures(D0, buildings, w)).toEqual({
      list: { A: [50, 50, 0], B: [30, 25, 5], rest: [20, 0, 20] },
      statement: { A: [50, 25, 25], B: [30, 25, 5], rest: [20, 0, 20] },
      lines: { A: 2, B: 1, rest: 1 },
      card: { owed: 25, paid: 75 },
      held: 75
    });
    expect(figures(CURRENT, buildings, w)).toEqual({
      list: { A: [50, 25, 25], B: [30, 25, 5], rest: [20, 0, 20] },
      statement: { A: [50, 25, 25], B: [30, 25, 5], rest: [20, 0, 20] },
      lines: { A: 1, B: 1, rest: 1 },
      card: { owed: 50, paid: 50 },
      held: 50
    });
  });

  it('(c) the same at 0,29 each: 0,58 recorded, 0,58 held', () => {
    buildings = [
      building(
        [row(NOV, 100, [cash(0.29, KEY_A), cash(0.29, KEY_B)])],
        [
          { ...A, percentage: 25 },
          { ...B_NOW, percentage: 30 },
          { ...A, percentage: 25 }
        ]
      )
    ];
    const w = { ...who, rest: KEY_REST };
    expect(figures(D0, buildings, w).held).toBe(0.87);
    const now = figures(CURRENT, buildings, w);
    expect(now.held).toBe(0.58);
    expect(now.list).toEqual({
      A: [50, 0.29, 49.71],
      B: [30, 0.29, 29.71],
      rest: [20, 0, 20]
    });
    expect(now.statement).toEqual(now.list);
    expect(now.card).toEqual({ owed: 99.42, paid: 0.58 });
  });

  it('(d) named once, 25 / 75, 1,14 paid by the 75 % owner whose name was corrected: all 1,14 is his — exactly as d0edd109 gives it', () => {
    buildings = [
      building(
        [row(NOV, 100, [cash(1.14, KEY_B)])],
        [
          { ...A, percentage: 25 },
          { ...B_NOW, percentage: 75 }
        ]
      )
    ];
    const was = figures(D0, buildings, who);
    expect(was.list).toEqual({ A: [25, 0, 25], B: [75, 1.14, 73.86] });
    expect(figures(CURRENT, buildings, who)).toEqual(was);
    expect(was.held).toBe(1.14);
    const { diffs, seen } = compareWithD0(buildings, NOV);
    expect(diffs).toEqual([]);
    expect(seen.rows.size).toBe(1);
  });

  it('(e) a building-wide row, A / B 25 % each, 0,02 paid by A whose name was corrected: all 0,02 is A’s — exactly as d0edd109 gives it', () => {
    buildings = [
      building(
        [
          row(NOV, 100, [cash(0.02, KEY_A)], {
            propertyId: null,
            expenseId: 'ex',
            source: 'expense'
          })
        ],
        [
          { ...A_NOW, percentage: 25 },
          { ...B, percentage: 25 }
        ]
      )
    ];
    const w = { A: KEY_A_NOW, B: KEY_B };
    const was = figures(D0, buildings, w);
    expect(was.list).toEqual({ A: [25, 0.02, 24.98], B: [25, 0, 25] });
    expect(figures(CURRENT, buildings, w)).toEqual(was);
    expect(compareWithD0(buildings, NOV).diffs).toEqual([]);
  });

  it('(f) shape (b), the statement then re-saved WITHOUT the charge: a credit row holding 50 — 50 held, A 25 and B 25', () => {
    buildings = [
      building(
        [
          row(NOV, 0, [cash(25, KEY_A), cash(25, KEY_B)], {
            source: 'credit',
            paid: false
          })
        ],
        [
          { ...A, percentage: 25 },
          { ...B_NOW, percentage: 30 },
          { ...A, percentage: 25 }
        ]
      )
    ];
    const w = { ...who, rest: KEY_REST };
    // d0edd109: A's 25 once per entry (50), B 25: 75 held of 50 recorded
    expect(figures(D0, buildings, w).held).toBe(75);
    const now = figures(CURRENT, buildings, w);
    expect(now.held).toBe(50);
    // a credit row has no billed amount: what was paid stays as a credit to its payer
    expect(now.list.A[1]).toBe(25);
    expect(now.list.B[1]).toBe(25);
    expect(now.statement.A).toEqual(now.list.A);
    expect(now.statement.B).toEqual(now.list.B);
    expect(now.lines).toEqual({ A: 1, B: 1, rest: 0 });
  });

  it('(g) shape (a), then A pays the 25 the page shows: he owes 0, 75 recorded, 75 held', async () => {
    const rows = [row(NOV, 100, [cash(25, KEY_A), cash(25, KEY_B)])];
    // d0edd109 shows A as owing nothing (25 credited to each entry): there is no 25 to pay
    expect(
      D0.aggregate(
        [building(rows, owners25)],
        new Set(),
        undefined,
        undefined,
        NOV
      )
        .get(KEY_A)
        .charges.map((c) => c.outstanding)
    ).toEqual([0, 0]);
    const page = listOf(KEY_A, NOV, [building(rows, owners25)]);
    expect([page.totalPaid, page.totalOutstanding]).toEqual([25, 25]);
    const after = await post(
      rows,
      { amount: 25, date: '15/12/2026', type: 'cash' },
      KEY_A,
      owners25
    );
    expect(
      after.ownerMonthlyExpenses[0].payments.map((p) => [p.amount, p.ownerKey])
    ).toEqual([
      [25, KEY_A],
      [25, KEY_B],
      [25, KEY_A]
    ]);
    const now = figures(CURRENT, [after], who);
    expect(now.list).toEqual({ A: [50, 50, 0], B: [50, 25, 25] });
    expect(now.statement).toEqual(now.list);
    expect(now.held).toBe(75);
    expect(now.lines).toEqual({ A: 1, B: 1 });
  });
});

// ── 2b. a payment that matches nobody, in an apartment that names an owner twice ─────────
describe('a payer nobody knows (no tag, or a tag that resolves to nobody), an owner named twice', () => {
  const GONE = OwnerStatement.ownerKeyOf({ name: 'ΔΟΚΙΜΗ ΠΡΩΗΝ', taxId: '999000029' });
  const lines = (bs) => {
    const list = CURRENT.aggregate(bs, new Set(), undefined, undefined, NOV);
    const out = {};
    for (const [name, key] of Object.entries({ A: KEY_A, B: KEY_B, rest: KEY_REST })) {
      const agg = list.get(key);
      if (agg) out[name] = [agg.totalAmount, agg.totalPaid, agg.totalOutstanding];
    }
    return out;
  };

  it('the check that every recorded payment can be credited counts an owner named twice ONCE: A pays 25, a stranger 25, on A 25 + A 25 + B 50', () => {
    buildings = [
      building(
        [row(NOV, 100, [cash(25, KEY_A), cash(25, GONE)])],
        [
          { ...A, percentage: 25 },
          { ...A, percentage: 25 },
          { ...B, percentage: 50 }
        ]
      )
    ];
    // d0edd109 counted A's 25 once per entry (50 ≥ 50): «all tagged money is matched», and the stranger's 25
    // was credited to nobody: A paid 50 of 50, B 0
    expect(
      figures(D0, buildings, { A: KEY_A, B: KEY_B }).list
    ).toEqual({ A: [50, 50, 0], B: [50, 0, 50] });
    // now the 50 is divided by share, to the cent: 25 each
    expect(lines(buildings)).toEqual({ A: [50, 25, 25], B: [50, 25, 25] });
  });

  it('A 25 + A 25, B 30, rest 20; A pays 25, a stranger 25: the 50 is divided A 25, B 15, the rest 10 — all of it is there', () => {
    buildings = [
      building(
        [row(NOV, 100, [cash(25, KEY_A), cash(25, GONE)])],
        [
          { ...A, percentage: 25 },
          { ...B, percentage: 30 },
          { ...A, percentage: 25 }
        ]
      )
    ];
    expect(lines(buildings)).toEqual({
      A: [50, 25, 25],
      B: [30, 15, 15],
      rest: [20, 10, 10]
    });
    expect(statementTotals(KEY_A)).toEqual({ amount: 50, paid: 25, outstanding: 25 });
    expect(statementTotals(KEY_REST)).toEqual({ amount: 20, paid: 10, outstanding: 10 });
  });

  it('A 25 + A 25, B 50; 0,29 from A and 0,29 from a stranger: 0,58 divided 0,29 each', () => {
    buildings = [
      building(
        [row(NOV, 100, [cash(0.29, KEY_A), cash(0.29, GONE)])],
        [
          { ...A, percentage: 25 },
          { ...B, percentage: 50 },
          { ...A, percentage: 25 }
        ]
      )
    ];
    expect(lines(buildings)).toEqual({ A: [50, 0.29, 49.71], B: [50, 0.29, 49.71] });
  });

  it('one person under two spellings (his name corrected in ONE of his two entries): two keys, one ΑΦΜ — a payment tagged with a third spelling resolves to neither, and is divided by share', () => {
    const old = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ ΠΑΛΑΙΟ', taxId: A.taxId };
    const third = OwnerStatement.ownerKeyOf({ name: 'ΔΟΚΙΜΗ ΑΛΦΑ ΤΡΙΤΟ', taxId: A.taxId });
    const KEY_OLD = OwnerStatement.ownerKeyOf(old);
    buildings = [
      building(
        [row(NOV, 100, [cash(50, third)])],
        [
          { ...A, percentage: 25 },
          { ...old, percentage: 25 },
          { ...B, percentage: 50 }
        ]
      )
    ];
    // two different keys: nobody is named twice here, so this is d0edd109's answer to the cent
    expect(tagStatus(third, [KEY_A, KEY_OLD, KEY_B])).toBe('nobody');
    const w = { A: KEY_A, old: KEY_OLD, B: KEY_B };
    const was = figures(D0, buildings, w);
    expect(was.list).toEqual({ A: [25, 12.5, 12.5], old: [25, 12.5, 12.5], B: [50, 25, 25] });
    expect(figures(CURRENT, buildings, w)).toEqual(was);
    expect(compareWithD0(buildings, NOV).diffs).toEqual([]);
    // a payment tagged with the spelling one entry still carries is that entry's, and his alone
    buildings = [
      building(
        [row(NOV, 100, [cash(25, KEY_OLD)])],
        [
          { ...A, percentage: 25 },
          { ...old, percentage: 25 },
          { ...B, percentage: 50 }
        ]
      )
    ];
    expect(figures(CURRENT, buildings, w).list).toEqual({
      A: [25, 0, 25],
      old: [25, 25, 0],
      B: [50, 0, 50]
    });
    expect(figures(CURRENT, buildings, w)).toEqual(figures(D0, buildings, w));
  });

  it('A 10 % + A 0 %, B 20 %, C 70 % (a three-way tie of cents, cash 0,12): the cents go in the row’s own order — 0,01 / 0,03 / 0,08, on the list and on the statements', () => {
    const C = { name: 'ΔΟΚΙΜΗ ΓΑΜΑ', taxId: '999000013' };
    const KEY_C = OwnerStatement.ownerKeyOf(C);
    buildings = [
      building(
        [row(NOV, 1, [cash(0.12, GONE)])],
        [
          { ...A, percentage: 10 },
          { ...B, percentage: 20 },
          { ...C, percentage: 70 },
          { ...A, percentage: 0 }
        ]
      )
    ];
    const paid = [KEY_A, KEY_B, KEY_C].map((k) => {
      const a = listOf(k, NOV);
      const st = statementTotals(k);
      expect([st.amount, st.paid, st.outstanding]).toEqual([
        a.totalAmount,
        a.totalPaid,
        a.totalOutstanding
      ]);
      return a.totalPaid;
    });
    expect(paid).toEqual([0.01, 0.03, 0.08]);
    expect(r2(paid.reduce((s, x) => s + x, 0))).toBe(0.12);
  });
});


describe('OwnerStatement.cashPartsOfRow', () => {
  const parties = (restAmount) => [
    { ownerKey: 'a', amount: 25 },
    { ownerKey: 'b', amount: 25 },
    { ownerKey: 'a', amount: 25 },
    { ownerKey: '', amount: restAmount, isRest: true }
  ];
  it('is for a row where an owner key appears in more than one slice, and for no other', () => {
    const once = [
      { ownerKey: 'a', amount: 50 },
      { ownerKey: 'b', amount: 50 }
    ];
    expect(OwnerStatement.cashPartsOfRow(1, once, true)).toBeNull();
    expect(OwnerStatement.cashPartsOfRow(1, once, false)).toBeNull();
    expect(OwnerStatement.cashPartsOfRow(1, parties(25), true)).not.toBeNull();
  });
  it('divides among the parties that have a line: the rest bucket only on an apartment’s row', () => {
    expect(OwnerStatement.cashPartsOfRow(1, parties(25), true)).toEqual([
      0.25, 0.25, 0.25, 0.25
    ]);
    // a building-wide row has no «Λοιποί» line: nothing goes where no line shows it
    expect(OwnerStatement.cashPartsOfRow(1, parties(25), false)).toEqual([
      0.34, 0.33, 0.33, 0
    ]);
  });
});

describe('OwnerStatement.divideByShare', () => {
  const divide = OwnerStatement.divideByShare;

  it('adds up to the cash, to the cent, and no part is more than a cent from its exact share (5000 random divisions)', () => {
    const rnd = prng(20261213);
    for (let k = 0; k < 5000; k++) {
      const parties = 1 + Math.floor(rnd() * 6);
      const shares = Array.from(
        { length: parties },
        () => (1 + Math.floor(rnd() * 100000)) / 100
      );
      const cash = (1 + Math.floor(rnd() * 200000)) / 100;
      const total = shares.reduce((s, x) => s + x, 0);
      const parts = divide(cash, shares);
      expect(parts).toHaveLength(parties);
      expect(r2(parts.reduce((s, x) => s + x, 0))).toBe(cash);
      parts.forEach((x, i) => {
        expect(Math.abs(x - (cash * shares[i]) / total)).toBeLessThan(
          0.0100001
        );
        expect(x).toBe(r2(x));
      });
    }
  });

  it('the cents left go to the largest remainders, a tie to the party that comes first', () => {
    expect(divide(0.01, [1, 1, 1])).toEqual([0.01, 0, 0]);
    expect(divide(0.02, [1, 1, 1])).toEqual([0.01, 0.01, 0]);
    expect(divide(0.58, [25, 50, 25])).toEqual([0.15, 0.29, 0.14]);
    expect(divide(10, [33.33, 33.33, 33.34])).toEqual([3.33, 3.33, 3.34]);
    expect(divide(0.05, [1, 2])).toEqual([0.02, 0.03]);
    // exact remainders 20 / 40 / 40 (float subtraction used to break this tie): B before C
    expect(divide(0.12, [10, 20, 70])).toEqual([0.01, 0.03, 0.08]);
  });

  it('a negative cash is divided as its size; no cash or no shares give nothing', () => {
    expect(divide(-0.01, [1, 1])).toEqual([-0.01, 0]);
    expect(divide(-20, [60, 40])).toEqual([-12, -8]);
    expect(divide(0, [1, 2])).toEqual([0, 0]);
    expect(divide(10, [0, 0])).toEqual([0, 0]);
    expect(divide(10, [])).toEqual([]);
  });
});

// ── 3. the payment window on such a row ─────────────────────────────────────────────────
describe('the payment window (POST /owners/:ownerKey/payment) on a row of an owner named twice', () => {
  const list = (b) => listOf(KEY_A, DEC, [b]);

  it('Αυτόματα: 60 is accepted, lands as ONE payment on the row, and leaves him owing 0', async () => {
    const after = await post([row(NOV, 100)], {
      amount: 60,
      date: '15/12/2026',
      type: 'cash'
    });
    // the stored payment carries A's key, and his statement's page of November reads paid 60
    expect(
      after.ownerMonthlyExpenses[0].payments.map((p) => [p.amount, p.ownerKey])
    ).toEqual([[60, KEY_A]]);
    const a = list(after);
    expect([a.totalAmount, a.totalPaid, a.totalOutstanding]).toEqual([
      60, 60, 0
    ]);
    buildings = [after];
    const page = (await pagesOf('2026', KEY_A)).find((p) => p.term === NOV);
    expect([page.subTotal, page.payment, page.newBalance]).toEqual([60, 60, 0]);
  });

  it('Συγκεκριμένη χρέωση: 60 on his row is accepted and leaves him owing 0', async () => {
    const r = row(NOV, 100);
    const after = await post([r], {
      amount: 60,
      date: '15/12/2026',
      type: 'cash',
      allocation: [{ ownerExpenseId: r._id, amount: 60 }]
    });
    const a = list(after);
    expect([a.totalPaid, a.totalOutstanding]).toEqual([60, 0]);
  });

  it('Συγκεκριμένη χρέωση: 61 is refused (422), as the cap refuses an over-payment of a line', async () => {
    const r = row(NOV, 100);
    await expect(
      post([r], {
        amount: 61,
        date: '15/12/2026',
        type: 'cash',
        allocation: [{ ownerExpenseId: r._id, amount: 61 }]
      })
    ).rejects.toMatchObject({
      statusCode: 422,
      message: expect.stringContaining('exceeds its outstanding (€60)')
    });
  });

  it('Προσαρμοσμένη κατανομή: 60 on his row and 30 on the next month, in one payment of 90', async () => {
    const r1 = row(NOV, 100);
    const r2row = row(DEC, 100);
    const after = await post([r1, r2row], {
      amount: 90,
      date: '15/12/2026',
      type: 'cash',
      allocation: [
        { ownerExpenseId: r1._id, amount: 60 },
        { ownerExpenseId: r2row._id, amount: 30 }
      ]
    });
    const a = list(after);
    expect([a.totalAmount, a.totalPaid, a.totalOutstanding]).toEqual([
      120, 90, 30
    ]);
    expect(
      a.charges.map((c) => [c.term, c.amount, c.paidAmount, c.outstanding])
    ).toEqual([
      [NOV, 60, 60, 0],
      [DEC, 60, 30, 30]
    ]);
  });

  it('the same payment sent again (same id) after it landed is answered «already recorded» and is not recorded twice (RK’s replay check meets the merged line)', async () => {
    const rows = [row(NOV, 100)];
    const body = {
      amount: 60,
      date: '15/12/2026',
      type: 'cash',
      txnId: 'txn-ov1-0000001'
    };
    const first = await post(rows, body);
    expect(first.ownerMonthlyExpenses[0].payments.map((p) => p.amount)).toEqual([60]);
    // the retry: 60 of 60 are committed under this id, nothing is left to record
    const again = await post(rows, body);
    expect(again.ownerMonthlyExpenses[0].payments.map((p) => p.amount)).toEqual([60]);
    const a = list(again);
    expect([a.totalPaid, a.totalOutstanding]).toEqual([60, 0]);
  });

  it('the payment window lists ONE line for the row (what it caps)', () => {
    buildings = [building([row(NOV, 100)], TWICE)];
    const a = listOf(KEY_A, NOV);
    const owed = a.charges.filter((c) => c.outstanding > 0.005);
    expect(owed.map((c) => c.outstanding)).toEqual([60]);
    expect(new Set(owed.map((c) => c.ownerExpenseId)).size).toBe(owed.length);
  });
});

// ── 4. random organisations ─────────────────────────────────────────────────────────────
const ORGS = 700;
const NOW = termOf(2027, 2);
const unitOfRow = (b, r) => (b.units || []).find((u) => u.propertyId === r.propertyId);

describe('random organisations', () => {
  // OV2: an owner's extra pays his older unpaid lines of the building. Where it meets one (or one
  // synthetic id sits in two buildings), his outstanding / paid / owed totals are checked against the
  // walk model and left out of the comparison with the older code (fixtures/ownerWalkModel.js).
  const ORIGINAL_CURRENT = { ...CURRENT };
  const aside = walkAside(ORIGINAL_CURRENT);
  beforeAll(() => {
    CURRENT.aggregate = aside.aggregate;
    CURRENT.statement = aside.statement;
  });
  afterAll(() => {
    Object.assign(CURRENT, ORIGINAL_CURRENT);
    process.stdout.write(`[ownerNamedTwiceOnTheList] OV2 walk left aside (random organisations): ${JSON.stringify(aside.stats)}\n`);
  });
  it('EVERY row of EVERY apartment where nobody is named twice answers as d0edd109 does: per owner and per line, on the list and on the statements, to the cent', () => {
    const seen = {
      orgs: 0,
      apartments: 0,
      dupApartments: 0,
      rowsCompared: 0,
      linesCompared: 0,
      ownersCompared: 0,
      statements: 0,
      statementLines: 0,
      nobodyTag: 0,
      resolvedTag: 0,
      untagged: 0,
      rest: 0,
      buildingWide: 0,
      credit: 0,
      cents: 0,
      ticked: 0,
      twoSpellings: 0
    };
    const failures = [];
    for (let seed = 1; seed <= ORGS; seed++) {
      buildings = randomOrg(seed);
      seen.orgs++;
      const dup = duplicateApartments(buildings);
      seen.apartments += buildings.reduce((s, b) => s + b.units.length, 0);
      seen.dupApartments += dup.size;
      const { seen: s, diffs } = compareWithD0(buildings, NOW);
      if (diffs.length && failures.length < 4) failures.push(`seed ${seed}: ${diffs[0]}`);
      seen.rowsCompared += s.rows.size;
      seen.linesCompared += s.lines;
      seen.ownersCompared += s.owners;
      seen.statements += s.statements;
      seen.statementLines += s.statementLines;
      for (const b of buildings) {
        for (const u of b.units) {
          const keys = u.owners.map((o) => OwnerStatement.ownerKeyOf(o));
          const taxIds = u.owners.map((o) => o.taxId);
          if (!dup.has(u.propertyId) && new Set(keys).size !== new Set(taxIds).size) seen.twoSpellings++;
        }
        for (const r of b.ownerMonthlyExpenses) {
          if (dup.has(r.propertyId)) continue;
          const unit = unitOfRow(b, r);
          const status = (r.payments || []).map((p) =>
            p.ownerKey ? tagStatus(p.ownerKey, ownerKeysOfRow(b, r)) : 'untagged'
          );
          if (status.includes('nobody')) seen.nobodyTag++;
          if (status.includes('resolved')) seen.resolvedTag++;
          if (status.includes('untagged')) seen.untagged++;
          if (r.propertyId === null) seen.buildingWide++;
          if (r.source === 'credit') seen.credit++;
          if ((r.payments || []).some((p) => p.amount !== Math.round(p.amount))) seen.cents++;
          if (r.paid === true && !(r.payments || []).length) seen.ticked++;
          if (
            unit &&
            OwnerStatement.ownerSlicesOf(unit.owners, r.amount).some((sl) => sl.isRest)
          ) {
            seen.rest++;
          }
        }
      }
    }
    expect(failures).toEqual([]);
    // the generator really exercises what it claims to
    expect(seen.orgs).toBe(ORGS);
    expect(seen.apartments).toBeGreaterThan(1000);
    expect(seen.dupApartments).toBeGreaterThan(200);
    expect(seen.rowsCompared).toBeGreaterThan(2000);
    expect(seen.linesCompared).toBeGreaterThan(3500);
    expect(seen.statements).toBeGreaterThan(1500);
    expect(seen.nobodyTag).toBeGreaterThan(100);
    expect(seen.resolvedTag).toBeGreaterThan(100);
    expect(seen.untagged).toBeGreaterThan(100);
    expect(seen.rest).toBeGreaterThan(100);
    expect(seen.buildingWide).toBeGreaterThan(100);
    expect(seen.credit).toBeGreaterThan(30);
    expect(seen.cents).toBeGreaterThan(100);
    expect(seen.ticked).toBeGreaterThan(30);
    expect(seen.twoSpellings).toBeGreaterThan(20);
    process.stdout.write(`[ownerNamedTwiceOnTheList] no duplicate, as d0edd109: ${JSON.stringify(seen)}\n`);
  }, 240000);

  it('EVERY row where an owner is named twice: its lines hold the cash recorded on it, exactly, on the list AND on the statements; the list is the statement', () => {
    const seen = {
      orgs: 0,
      rows: 0,
      cash: 0,
      ticked: 0,
      withRest: 0,
      credit: 0,
      overpaid: 0,
      zeroPercent: 0,
      nobodyTag: 0,
      resolvedTag: 0,
      untagged: 0,
      creditWithRest: 0,
      owners: 0
    };
    const failures = [];
    for (let seed = 1; seed <= ORGS; seed++) {
      buildings = randomOrg(seed);
      seen.orgs++;
      const dup = duplicateApartments(buildings);
      const { seen: s, diffs } = rowsAccountFor(buildings, NOW, {
        only: (b, r) => dup.has(r.propertyId)
      });
      if (diffs.length && failures.length < 4) failures.push(`seed ${seed}: ${diffs[0]}`);
      seen.rows += s.rows;
      seen.cash += s.cash;
      seen.ticked += s.ticked;
      seen.owners += s.owners;
      for (const b of buildings) {
        for (const r of b.ownerMonthlyExpenses) {
          if (!dup.has(r.propertyId)) continue;
          const unit = unitOfRow(b, r);
          const slices = OwnerStatement.ownerSlicesOf(unit.owners, r.amount);
          const hasRest = OwnerStatement.ownerSlicesOf(unit.owners, 100).some((sl) => sl.isRest);
          const total = (r.payments || []).reduce((x, p) => r2(x + p.amount), 0);
          if (hasRest) seen.withRest++;
          if (r.source === 'credit') {
            seen.credit++;
            if (hasRest) seen.creditWithRest++;
          }
          if (total > r.amount) seen.overpaid++;
          if (slices.some((sl) => sl.amount === 0)) seen.zeroPercent++;
          const status = (r.payments || []).map((p) =>
            p.ownerKey ? tagStatus(p.ownerKey, ownerKeysOfRow(b, r)) : 'untagged'
          );
          if (status.includes('nobody')) seen.nobodyTag++;
          if (status.includes('resolved')) seen.resolvedTag++;
          if (status.includes('untagged')) seen.untagged++;
        }
      }
    }
    expect(failures).toEqual([]);
    // the generator really exercises what it claims to
    expect(seen.rows).toBeGreaterThan(800);
    expect(seen.cash).toBeGreaterThan(500);
    expect(seen.ticked).toBeGreaterThan(40);
    expect(seen.withRest).toBeGreaterThan(150);
    expect(seen.credit).toBeGreaterThan(60);
    expect(seen.creditWithRest).toBeGreaterThan(10);
    expect(seen.overpaid).toBeGreaterThan(30);
    expect(seen.zeroPercent).toBeGreaterThan(40);
    expect(seen.nobodyTag).toBeGreaterThan(80);
    expect(seen.resolvedTag).toBeGreaterThan(80);
    expect(seen.untagged).toBeGreaterThan(80);
    process.stdout.write(`[ownerNamedTwiceOnTheList] duplicate rows account for their cash: ${JSON.stringify(seen)}\n`);
  }, 240000);
});

// ── 5. RK's worlds: the seeds of its F1–F4 (fixtures/ownerRandomWorld.js) ───────────────────
// ownerPaymentsFollowTheName.test.js (b) compares only `committed` in the worlds below where an
// apartment names an owner twice. They are compared HERE, with d0edd109, line by line.
describe("RK's worlds (the seeds of its families F1–F4)", () => {
  // OV2: an owner's extra pays his older unpaid lines of the building. Where it meets one (or one
  // synthetic id sits in two buildings), his outstanding / paid / owed totals are checked against the
  // walk model and left out of the comparison with the older code (fixtures/ownerWalkModel.js).
  const ORIGINAL_CURRENT = { ...CURRENT };
  const aside = walkAside(ORIGINAL_CURRENT);
  beforeAll(() => {
    CURRENT.aggregate = aside.aggregate;
    CURRENT.statement = aside.statement;
  });
  afterAll(() => {
    Object.assign(CURRENT, ORIGINAL_CURRENT);
    process.stdout.write(`[ownerNamedTwiceOnTheList] OV2 walk left aside (RK's worlds): ${JSON.stringify(aside.stats)}\n`);
  });
  const FAMILIES = ['F1', 'F2', 'F3', 'F4'];
  const PER_FAMILY = Math.max(
    20,
    Math.round(750 * (Number(process.env.OWNER_WORLDS_SCALE) || 1))
  );
  const stats = { worlds: 0, dupWorlds: 0, dupApartments: 0, lines: 0, ownersCompared: 0, rows: 0, differences: 0 };
  for (const family of FAMILIES) {
    it(`${family}: ${PER_FAMILY} worlds — no duplicate: every line as d0edd109; duplicate rows: their lines hold their cash, list = statement`, () => {
      const failures = [];
      let dupWorlds = 0;
      for (let i = 0; i < PER_FAMILY; i++) {
        const seed = (FAMILIES.indexOf(family) + 41) * 1000003 + i;
        const world = makeWorld(seed, { family });
        const dup = duplicateApartments(world.buildings);
        stats.worlds++;
        if (dup.size) {
          dupWorlds++;
          stats.dupWorlds++;
          stats.dupApartments += dup.size;
        }
        const a = compareWithD0(world.buildings, undefined);
        stats.lines += a.seen.lines;
        stats.ownersCompared += a.seen.owners;
        const b = rowsAccountFor(world.buildings, undefined, {
          only: (_b, r) => dup.has(r.propertyId),
          ownerTotals: false
        });
        stats.rows += b.seen.rows;
        for (const d of [...a.diffs, ...b.diffs]) {
          stats.differences++;
          if (failures.length < 4) failures.push(`seed ${seed} ${family}: ${d}`);
        }
      }
      expect(failures).toEqual([]);
      expect(dupWorlds).toBeGreaterThan(0);
    }, 240000);
  }
  it('rows are independent: for the code before RK, d0edd109 and this tree, the kept rows read the same in the whole world and in the filtered one, and each owner’s totals are the sum of his kept lines (the premise of RK’s block (b))', () => {
    const readers = {
      nas: (bs, key) => [NasManager._aggregateOwners(bs, new Set(), undefined, undefined, undefined), NasStatement.buildOwnerStatement(bs, key, [], new Set())],
      d0edd109: (bs, key) => [D0.aggregate(bs, new Set(), undefined, undefined, undefined), D0.statement(bs, key, [], new Set())],
      now: (bs, key) => [CURRENT.aggregate(bs, new Set(), undefined, undefined, undefined), CURRENT.statement(bs, key, [], new Set())]
    };
    const seen = { worlds: 0, readers: 0, owners: 0, lines: 0, statements: 0, differences: 0 };
    const failures = [];
    for (const [fi, family] of FAMILIES.entries()) {
      for (let i = 0; i < Math.round(PER_FAMILY / 3); i++) {
        const world = makeWorld((fi + 41) * 1000003 + i, { family });
        const twice = duplicateApartments(world.buildings);
        const { buildings: kept } = rowsWithout(world.buildings, (_b, r) => twice.has(r.propertyId));
        const keptIds = new Set(kept.flatMap((b) => b.ownerMonthlyExpenses.map((r) => String(r._id))));
        const keptKeys = new Set(kept.flatMap((b) => b.ownerMonthlyExpenses.map((r) => `${b._id}|${r.propertyId}|${r.term}|${r.source}|${r.expenseId}`)));
        seen.worlds++;
        for (const [name, read] of Object.entries(readers)) {
          const [whole] = read(world.buildings, 'x');
          const [part] = read(kept, 'x');
          seen.readers++;
          const owners = [...part.keys()];
          // the «Λοιποί ιδιοκτήτες» line of an apartment exists only while a row of it does: a left-out apartment's goes with its rows
          const named = (m) => [...m.keys()].filter((k) => !k.startsWith('loipoi:'));
          if (
            JSON.stringify(named(part)) !== JSON.stringify(named(whole)) ||
            owners.some((k) => !whole.has(k))
          ) {
            seen.differences++;
            if (failures.length < 4) failures.push(`${name} seed ${world.seed}: the owners of the list differ`);
            continue;
          }
          for (const key of owners) {
            const inWhole = whole.get(key).charges.filter((c) => keptIds.has(c.ownerExpenseId));
            const inPart = part.get(key).charges;
            seen.owners++;
            seen.lines += inPart.length;
            let sum = [0, 0, 0];
            for (const c of inPart) sum = [r2(sum[0] + c.amount), r2(sum[1] + c.paidAmount), r2(sum[2] + c.outstanding)];
            const a = part.get(key);
            if (JSON.stringify(inWhole) !== JSON.stringify(inPart) || JSON.stringify([a.totalAmount, a.totalPaid, a.totalOutstanding]) !== JSON.stringify(sum)) {
              seen.differences++;
              if (failures.length < 4) failures.push(`${name} seed ${world.seed} ${key}: kept lines or totals differ`);
            }
          }
          // one statement of the world, whole against filtered, on the lines of the kept rows
          const key = owners[(world.seed + 7) % Math.max(1, owners.length)];
          if (key) {
            const [, sWhole] = read(world.buildings, key);
            const [, sPart] = read(kept, key);
            seen.statements++;
            const keep = (c) => keptKeys.has(`${c.buildingId}|${c.propertyId}|${c.term}|${c.source}|${c.expenseId}`);
            // (a line's `basis`, the calc-basis text of the PDF, reads the other rows of the same expense:
            // it is not a figure, and both readers are given the same world in RK's block (b))
            const noBasis = ({ basis: _basis, ...c }) => c;
            if (JSON.stringify(sWhole.charges.filter(keep).map(noBasis)) !== JSON.stringify(sPart.charges.map(noBasis))) {
              seen.differences++;
              if (failures.length < 4) failures.push(`${name} seed ${world.seed} ${key}: the statement's kept lines differ`);
            }
          }
        }
      }
    }
    process.stdout.write(`[ownerNamedTwiceOnTheList] row independence: ${JSON.stringify(seen)}\n`);
    expect(failures).toEqual([]);
    expect(seen.differences).toBe(0);
    expect(seen.lines).toBeGreaterThan(20000);
  }, 240000);

  it('every world of the four families was read', () => {
    process.stdout.write(`[ownerNamedTwiceOnTheList] RK's worlds: ${JSON.stringify(stats)}\n`);
    expect(stats.worlds).toBe(FAMILIES.length * PER_FAMILY);
    expect(stats.dupApartments).toBeGreaterThan(0);
    expect(stats.differences).toBe(0);
  });
});
