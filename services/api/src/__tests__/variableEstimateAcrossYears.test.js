/* eslint-env node, jest */
/**
 * VE2 — a variable expense's estimate carries on across the turn of the year.
 *
 * The estimate of a variable expense's months with no typed amount is the owners' part of the
 * AVERAGE of its last three typed months. That average looked only at the months typed in the
 * year shown, so every January it read 0 until the first amount of the new year was typed — while
 * the fixed owner amounts, the empty apartments' shares and the income estimate went on.
 *
 * The rule: for a view of year Y the average is the mean of the last three typed months up to
 * December of Y, of whatever year; a month typed after Y is never used for Y. The months the
 * estimate stands for (the active months of Y with no typed amount), the owners' part and the
 * actuals are not touched: only the window of the average moves.
 *
 * The clock is fixed in every test (only `Date` moves). The tenants are the collection's
 * stand-in: who occupies which apartment in which month is what the figures depend on.
 */
import { jest } from '@jest/globals';
import i18n from 'i18n';

// Only `Date` moves: promises, timers and next-ticks keep running.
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
const setClock = (iso) =>
  jest.useFakeTimers({ now: new Date(iso), doNotFake: ALL_BUT_DATE });

const REALM = {
  _id: 'aaaaaaaaaaaaaaaaaaaa0001',
  locale: 'en',
  currency: 'EUR'
};
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const round2 = (n) => Math.round(n * 100) / 100;
const hex = (n) => n.toString(16).padStart(4, '0');
const A = 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ';
// 15/01/2027, 10:00 (UTC: the organisation's day is the same)
const JAN = '2027-01-15T10:00:00Z';
const JUN = '2027-06-15T10:00:00Z';

// ── the data ───────────────────────────────────────────────────────────────────────────
const pid = (n) => `bbbbbbbbbbbbbbbb${hex(n)}`;
let unitSeq = 0;
let tenantSeq = 0;
let expenseSeq = 0;
let rowSeq = 0;
const unitOf = (n, owners = [[A, 100]], extra = {}) => {
  unitSeq += 1;
  return {
    _id: `dddddddddddddddd${hex(unitSeq)}`,
    propertyId: pid(n),
    isManaged: true,
    monthlyCharges: [],
    owners: owners.map(([name, percentage]) => ({ name, percentage })),
    ...extra
  };
};
const buildingOf = (n, units, extra = {}) => ({
  _id: `cccccccccccccccc${hex(n)}`,
  realmId: REALM._id,
  name: `ΚΤΙΡΙΟ ${n}`,
  expenses: [],
  repairs: [],
  ownerMonthlyExpenses: [],
  units,
  ...extra
});
// A tenant of apartment n from the first of `from` to the last of `to` ([year, month])
const tenantOn = (n, from = [2025, 1], to = [2028, 12]) => {
  tenantSeq += 1;
  return {
    _id: `aaaaaaaaaaaaaaaa${hex(tenantSeq)}`,
    realmId: REALM._id,
    name: `ΔΟΚΙΜΗ ${tenantSeq}`,
    beginDate: new Date(Date.UTC(from[0], from[1] - 1, 1)),
    endDate: new Date(Date.UTC(to[0], to[1], 0)),
    properties: [{ propertyId: pid(n), rent: 0, expenses: [] }],
    rents: []
  };
};
// A variable expense (κυμαινόμενο) running from January 2025 to December 2027, the owners paying
// for the empty apartments (`chargeOwnerWhenVacant`)
const variable = (extra = {}) => {
  expenseSeq += 1;
  return {
    _id: `eeeeeeeeeeeeeeee${hex(expenseSeq)}`,
    name: `ΔΟΚΙΜΗ ΜΕΤΑΒΛΗΤΟ ${expenseSeq}`,
    type: 'other',
    isVariable: true,
    isRecurring: true,
    allocationMethod: 'equal',
    startTerm: termOf(2025, 1),
    endTerm: termOf(2027, 12),
    trackOwnerExpense: true,
    chargeOwnerWhenVacant: true,
    amount: 0,
    ownerAmount: 0,
    ...extra
  };
};
// `{ 10: 300, 11: 200 }` → the twelve months of a year, null where nothing is typed
const months = (byMonth) =>
  Array.from({ length: 12 }, (_, i) => byMonth[i + 1] ?? null);

// What the app holds of months typed for an expense split EQUALLY over the apartments `ns`: the
// share of each apartment in its `monthlyCharges`, and the share of every empty apartment
// (`emptyNs`) as a stored 'vacant' row — the owner charge of that month. `byYear` is
// `{ year: { month: amount } }`.
const typedOf = (v, byYear, ns, emptyNs) => {
  const charges = new Map(ns.map((n) => [n, []]));
  const rows = [];
  for (const [year, byMonth] of Object.entries(byYear)) {
    months(byMonth).forEach((amount, i) => {
      if (amount === null) return;
      const term = termOf(Number(year), i + 1);
      const share = round2(amount / ns.length);
      for (const n of ns) {
        charges
          .get(n)
          .push({ term, expenseId: v._id, amount: share, inputAmount: amount });
      }
      for (const n of emptyNs) {
        rowSeq += 1;
        rows.push({
          _id: `ffffffffffffffff${hex(rowSeq)}`,
          term,
          amount: share,
          source: 'vacant',
          expenseId: v._id,
          propertyId: pid(n),
          payments: [],
          paid: false
        });
      }
    });
  }
  return { charges, rows };
};
// Five apartments of one owner, `emptyNs` of them with no tenant all along, the typed months of `v`
const fiveApartments = (v, byYear, emptyNs = [4, 5], extra = {}) => {
  const ns = [1, 2, 3, 4, 5];
  const t = typedOf(v, byYear, ns, emptyNs);
  db.tenants = ns.filter((n) => !emptyNs.includes(n)).map((n) => tenantOn(n));
  db.buildings = [
    buildingOf(
      1,
      ns.map((n) => unitOf(n, [[A, 100]], { monthlyCharges: t.charges.get(n) })),
      { expenses: [v], ownerMonthlyExpenses: t.rows, ...extra }
    )
  ];
};

// ── the collections ────────────────────────────────────────────────────────────────────
let db;
const query = (v) => {
  const p = Promise.resolve(v);
  p.lean = async () => v;
  p.select = () => query(v);
  p.sort = () => query(v);
  p.limit = () => query(v);
  return p;
};

const M = {};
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
      Tenant: {
        aggregate: async () => db.tenants,
        find: () => query(db.tenants),
        findOne: () => query(null),
        exists: async () => null
      },
      Building: {
        find: () => query(db.buildings),
        findOne: (q) =>
          query(
            db.buildings.find((b) => String(b._id) === String(q?._id)) ?? null
          )
      },
      Property: {
        find: () => query([]),
        findOne: () => query(null),
        countDocuments: async () => 1
      },
      Bill: { find: () => query([]) },
      ObjectId: class {
        constructor(v) {
          this.v = v;
        }
      }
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
  // The tenant groups as the real function builds them (occupantmanager.ts): one per tenant, with
  // the windows of the lease and of each apartment — "equal" divides by them, month by month
  jest.unstable_mockModule('../managers/occupantmanager.js', () => ({
    _attachTenantGroupsToBuildings: async (realmId, buildings) => {
      for (const b of buildings) {
        const ids = new Set(
          (b.units || []).map((u) => String(u.propertyId)).filter(Boolean)
        );
        b._tenantGroups = db.tenants.flatMap((t) => {
          const owned = (t.properties || [])
            .filter((p) => p.propertyId && ids.has(String(p.propertyId)))
            .map((p) => ({
              propertyId: String(p.propertyId),
              entryDate: p.entryDate || null,
              exitDate: p.exitDate || null
            }))
            .sort((a, b2) => a.propertyId.localeCompare(b2.propertyId));
          if (!owned.length) return [];
          return [
            {
              propertyIds: owned.map((o) => o.propertyId),
              properties: owned,
              beginDate: t.beginDate || null,
              endDate: t.endDate || null,
              terminationDate: t.terminationDate || null
            }
          ];
        });
      }
    }
  }));
  M.projection = BuildingProjection;
  M.dashboard = await import('../managers/dashboardmanager.js');
  M.building = await import('../managers/buildingmanager.js');
});

beforeEach(() => {
  setClock(JAN);
  db = { tenants: [], buildings: [] };
});
afterAll(() => {
  jest.useRealTimers();
});

const resOf = () => {
  const res = {
    json: jest.fn(),
    send: jest.fn(),
    header: jest.fn(),
    status: jest.fn()
  };
  res.header.mockReturnValue(res);
  res.status.mockReturnValue(res);
  return res;
};
async function overviewOf(year = 2027) {
  const res = resOf();
  await M.dashboard.overview(
    { realm: REALM, params: { year: String(year) } },
    res
  );
  return res.json.mock.calls[0][0];
}
// GET /buildings/:id of building 1, as the page receives it
async function ownerYearOf() {
  const res = resOf();
  await M.building.one({ realm: REALM, params: { id: db.buildings[0]._id } }, res);
  return res.json.mock.calls[0][0].ownerYear;
}
const ownerOf = (o, name) => o.perOwner.find((p) => p.ownerName === name);
const sum = (list, pick) => round2(list.reduce((s, x) => s + pick(x), 0));
// «Έξοδα ιδιοκτήτη» in «Ετήσια προβολή»: έως · εκτίμηση υπόλοιπων μηνών · Σύνολο
const columns = (o) => [
  o.totals.ownerExpenses,
  o.totals.projection.ownerExpensesEstimate,
  round2(o.totals.ownerExpenses + o.totals.projection.ownerExpensesEstimate)
];
// What a building's / an owner's row holds: [first number, bracket]
const expensesOf = (p) => [p.ownerExpenses, p.ownerExpensesProjected];
// The three columns of a row of the card of the building
const cardColumns = (x) => [x.toDate, x.toCome, x.total];
const lineOf = (oy, expense) => oy.expenses.find((l) => l.name === expense.name);
// Σ owners = Σ buildings, in the first figure and in the bracket
const expectOwnersAddUp = (o) => {
  expect(sum(o.perOwner, (p) => p.ownerExpenses)).toBeCloseTo(
    sum(o.perBuilding, (b) => b.ownerExpenses),
    2
  );
  expect(sum(o.perOwner, (p) => p.ownerExpensesProjected)).toBeCloseTo(
    sum(o.perBuilding, (b) => b.ownerExpensesProjected),
    2
  );
};

// ── 1. the window of the average, on the projection itself ─────────────────────────────
// One apartment, one variable expense; `typedRows` is [[year, month, amount], …]. A row has the
// typed figure in `inputAmount`, as the monthly statement writes it.
const rowsOf = (v, typedRows) =>
  typedRows.map(([year, month, amount]) => ({
    term: termOf(year, month),
    expenseId: v._id,
    amount,
    inputAmount: amount
  }));
const projectionOf = (v, charges, year, extra = {}) =>
  M.projection.computeBuildingProjection(
    {
      units: [{ propertyId: pid(1), monthlyCharges: charges }],
      expenses: [v],
      ...extra
    },
    new Map(),
    year,
    { year, month: 1 }
  );
const termsOf = (year, from = 1, to = 12) =>
  Array.from({ length: to - from + 1 }, (_, i) => termOf(year, from + i));

describe('the average is of the last three typed months up to December of the year shown', () => {
  it('nothing typed in the year, October–December of the year before 300 · 200 · 100: the average is 200 for all twelve months (it was none)', () => {
    const v = variable();
    const r = projectionOf(
      v,
      rowsOf(v, [
        [2026, 10, 300],
        [2026, 11, 200],
        [2026, 12, 100]
      ]),
      2027
    );
    expect(r.variableEstimates).toEqual([
      { expenseId: v._id, average: 200, terms: termsOf(2027) }
    ]);
    expect(r.variableOwnerProjected).toBe(2400);
    // none of it is spent: the months of the year before are not the year's actuals
    expect(r.annualOwnerExpenses).toBe(2400);
    expect(r.annualOwnerExpensesProjected).toBe(2400);
  });

  it('two months of the year before and January typed 500: the last three are November, December, January — eleven months', () => {
    const v = variable();
    const r = projectionOf(
      v,
      rowsOf(v, [
        [2026, 10, 900],
        [2026, 11, 200],
        [2026, 12, 100],
        [2027, 1, 500]
      ]),
      2027
    );
    const average = (200 + 100 + 500) / 3;
    expect(r.variableEstimates).toEqual([
      { expenseId: v._id, average, terms: termsOf(2027, 2, 12) }
    ]);
    expect(r.variableOwnerProjected).toBe(round2(average * 11));
    // January's 500 is the year's own actual; the months of the year before are not
    expect(r.annualOwnerExpenses).toBe(round2(500 + average * 11));
  });

  it('one month of the year before and two of this year: the last three straddle the turn', () => {
    const v = variable();
    const r = projectionOf(
      v,
      rowsOf(v, [
        [2026, 11, 999],
        [2026, 12, 600],
        [2027, 1, 100],
        [2027, 2, 200]
      ]),
      2027
    );
    expect(r.variableEstimates).toEqual([
      { expenseId: v._id, average: 300, terms: termsOf(2027, 3, 12) }
    ]);
    expect(r.variableOwnerProjected).toBe(3000);
  });

  it('three months typed in the year: the months of the year before no longer count — the estimate is exactly what it was', () => {
    const v = variable();
    const r = projectionOf(
      v,
      rowsOf(v, [
        [2026, 10, 900],
        [2026, 11, 900],
        [2026, 12, 900],
        [2027, 1, 100],
        [2027, 2, 200],
        [2027, 3, 300]
      ]),
      2027
    );
    expect(r.variableEstimates).toEqual([
      { expenseId: v._id, average: 200, terms: termsOf(2027, 4, 12) }
    ]);
    expect(r.variableOwnerProjected).toBe(1800);
  });

  it('more than three typed in the year: the last three of them, by month, whatever order the rows came in', () => {
    const v = variable();
    const r = projectionOf(
      v,
      rowsOf(v, [
        [2027, 4, 400],
        [2027, 1, 100],
        [2027, 3, 300],
        [2027, 2, 200],
        [2026, 12, 900]
      ]),
      2027
    );
    // the last three by month: February, March, April
    expect(r.variableEstimates[0].average).toBe(300);
    expect(r.variableEstimates[0].terms).toEqual(termsOf(2027, 5, 12));
  });

  it('a view of the year before never uses a month typed after it', () => {
    const v = variable();
    const typed = [
      [2026, 10, 300],
      [2026, 11, 200],
      [2026, 12, 100],
      [2027, 1, 500]
    ];
    const r = projectionOf(v, rowsOf(v, typed), 2026);
    expect(r.variableEstimates).toEqual([
      { expenseId: v._id, average: 200, terms: termsOf(2026, 1, 9) }
    ]);
    expect(r.variableOwnerProjected).toBe(1800);
    // and the same building seen from 2027 does use the January
    const next = projectionOf(v, rowsOf(v, typed), 2027);
    expect(next.variableEstimates[0].average).toBe((200 + 100 + 500) / 3);
  });

  it('typed only after the year shown: no estimate for it', () => {
    const v = variable();
    const r = projectionOf(
      v,
      rowsOf(v, [
        [2027, 1, 300],
        [2027, 2, 200],
        [2027, 3, 100]
      ]),
      2026
    );
    expect(r.variableEstimates).toEqual([]);
    expect(r.variableOwnerProjected).toBe(0);
    expect(r.annualOwnerExpenses).toBe(0);
  });

  it('typed only in 2025, viewed for 2027: its 2025 months are the last three — there is no age limit, by the rule', () => {
    // «every estimate carries on from what is known»: how old what is known is does not matter
    const v = variable();
    const typed = rowsOf(v, [
      [2025, 10, 300],
      [2025, 11, 200],
      [2025, 12, 100]
    ]);
    for (const year of [2026, 2027]) {
      const r = projectionOf(v, typed, year);
      expect(r.variableEstimates).toEqual([
        { expenseId: v._id, average: 200, terms: termsOf(year) }
      ]);
      expect(r.variableOwnerProjected).toBe(2400);
    }
  });

  it('an expense that starts in 2027 with nothing typed: none', () => {
    const v = variable({ startTerm: termOf(2027, 1) });
    const r = projectionOf(v, [], 2027);
    expect(r.variableEstimates).toEqual([]);
    expect(r.variableOwnerProjected).toBe(0);
  });

  it('an expense that ended in 2026 has no active month in 2027 to estimate, whatever was typed', () => {
    const v = variable({ endTerm: termOf(2026, 12) });
    const r = projectionOf(
      v,
      rowsOf(v, [
        [2026, 10, 300],
        [2026, 11, 200],
        [2026, 12, 100]
      ]),
      2027
    );
    expect(r.variableEstimates).toEqual([]);
    expect(r.variableOwnerProjected).toBe(0);
  });

  it('only the rows of the expense itself count: another expense’s months of the year before are not its average', () => {
    const v = variable();
    const other = variable();
    const typed = [
      ...rowsOf(v, [[2026, 12, 100]]),
      ...rowsOf(other, [
        [2026, 10, 900],
        [2026, 11, 900],
        [2026, 12, 900]
      ])
    ];
    const r = projectionOf(v, typed, 2027, { expenses: [v, other] });
    const mine = r.variableEstimates.find((p) => p.expenseId === v._id);
    expect(mine.average).toBe(100);
    expect(r.variableEstimates.find((p) => p.expenseId === other._id).average).toBe(
      900
    );
  });
});

// ── 2. the worked cases, through «Επισκόπηση» and the card of the building ──────────────
describe('5 apartments, 2 empty all along: what the landlord sees', () => {
  const OCT_DEC_2026 = { 10: 300, 11: 200, 12: 100 };

  it('15/01/2027, October–December 300 · 200 · 100, nothing typed in 2027: the estimate is 12 × 200 × 2/5 = 960 (it was 0)', async () => {
    const v = variable();
    fiveApartments(v, { 2026: OCT_DEC_2026 });
    const o = await overviewOf();
    expect(columns(o)).toEqual([0, 960, 960]);
    expect(expensesOf(o.perBuilding[0])).toEqual([0, 960]);
    expect(expensesOf(ownerOf(o, A))).toEqual([0, 960]);
    expectOwnersAddUp(o);
    // the card says the same
    const oy = await ownerYearOf();
    expect(oy.variable).toBe(960);
    expect(cardColumns(oy)).toEqual([0, 960, 960]);
    expect(cardColumns(lineOf(oy, v))).toEqual([0, 960, 960]);
    expect(oy.toDate).toBe(o.totals.ownerExpenses);
    expect(oy.toCome).toBe(o.totals.projection.ownerExpensesEstimate);
  });

  it('15/02/2027: the same estimate (February has no typed amount either)', async () => {
    setClock('2027-02-15T10:00:00Z');
    const v = variable();
    fiveApartments(v, { 2026: OCT_DEC_2026 });
    expect(columns(await overviewOf())).toEqual([0, 960, 960]);
  });

  it('then January typed 500: the average of November, December, January is 266,67 — eleven months', async () => {
    const v = variable();
    fiveApartments(v, { 2026: OCT_DEC_2026, 2027: { 1: 500 } });
    const o = await overviewOf();
    // January's 500 shares: 100 each, the two empty apartments' 200 are to date. The 11 months
    // with no typed amount: the statement divides 266,67 in five as it does a typed month — 53,33
    // four times and the last cents on the last apartment, 53,35 — so the two empty ones hold
    // 53,33 + 53,35 = 106,68 a month, 11 × 106,68
    expect(columns(o)).toEqual([200, 1173.48, 1373.48]);
    expect((await ownerYearOf()).variable).toBe(1173.48);
  });

  it('three months typed in 2027: the months of 2026 no longer count', async () => {
    setClock(JUN);
    const v = variable();
    // 900 · 900 · 900 before the turn would make the average 450 if they counted
    fiveApartments(v, {
      2026: { 10: 900, 11: 900, 12: 900 },
      2027: { 1: 100, 2: 200, 3: 300 }
    });
    const o = await overviewOf();
    // to date 2/5 × 600; April–December 9 × 200 × 2/5
    expect(columns(o)).toEqual([240, 720, 960]);
    expect((await ownerYearOf()).variable).toBe(720);
  });

  it('a view of 2026 never uses the month typed in 2027', async () => {
    const v = variable();
    fiveApartments(v, { 2026: OCT_DEC_2026, 2027: { 1: 500 } });
    const o = await overviewOf(2026);
    // January–September 2026: 9 × 200 × 2/5, the average of the three months typed in 2026
    expect(o.totals.projection.ownerExpensesEstimate).toBe(720);
  });

  it('typed only in 2025, viewed at 15/01/2027: its 2025 months are the last three (no age limit)', async () => {
    const v = variable();
    fiveApartments(v, { 2025: OCT_DEC_2026 });
    expect(columns(await overviewOf())).toEqual([0, 960, 960]);
  });

  it('an expense that starts in 2027 with nothing typed: 0, as before', async () => {
    const v = variable({ startTerm: termOf(2027, 1) });
    fiveApartments(v, {});
    expect(columns(await overviewOf())).toEqual([0, 0, 0]);
    expect((await ownerYearOf()).variable).toBe(0);
  });

  it('every apartment let: the owners pay none of the average bill, across the turn too', async () => {
    const v = variable();
    fiveApartments(v, { 2026: OCT_DEC_2026 }, []);
    expect(columns(await overviewOf())).toEqual([0, 0, 0]);
    expect((await ownerYearOf()).variable).toBe(0);
  });

  it('the owners’ part follows each month’s tenancy: an apartment that falls empty in April is the owners’ from April', async () => {
    const v = variable();
    fiveApartments(v, { 2026: OCT_DEC_2026 }, [4, 5]);
    // apartment 3 is let until the end of March 2027
    db.tenants = db.tenants.filter(
      (t) => t.properties[0].propertyId !== pid(3)
    );
    db.tenants.push(tenantOn(3, [2025, 1], [2027, 3]));
    const o = await overviewOf();
    // January–March 3 × 80; April–December 9 × 120
    expect(columns(o)).toEqual([0, 240 + 1080, 1320]);
  });
});

// ── 3. hostile input ───────────────────────────────────────────────────────────────────
describe('hostile input', () => {
  it('no typed month anywhere: no estimate, nothing breaks', async () => {
    const v = variable();
    fiveApartments(v, {});
    const o = await overviewOf();
    expect(columns(o)).toEqual([0, 0, 0]);
    expect((await ownerYearOf()).variable).toBe(0);
  });

  it('typed months only after the year shown: the estimate of that year is 0', async () => {
    setClock(JUN);
    const v = variable();
    fiveApartments(v, { 2027: { 1: 300, 2: 200, 3: 100 } });
    const o = await overviewOf(2026);
    expect(o.totals.projection.ownerExpensesEstimate).toBe(0);
  });

  it('a term stored as text is the month it names, in the year it names', () => {
    const v = variable();
    const asText = (rows) => rows.map((r) => ({ ...r, term: String(r.term) }));
    const typed = rowsOf(v, [
      [2026, 10, 300],
      [2026, 11, 200],
      [2026, 12, 100],
      [2028, 1, 9000]
    ]);
    const r = projectionOf(v, asText(typed), 2027);
    expect(r.variableEstimates).toEqual([
      { expenseId: v._id, average: 200, terms: termsOf(2027) }
    ]);
    // and as figures
    expect(projectionOf(v, typed, 2027).variableEstimates).toEqual(
      r.variableEstimates
    );
  });

  it('amounts and terms stored as text give the same figures through the overview', async () => {
    const v = variable();
    fiveApartments(v, { 2026: { 10: 300, 11: 200, 12: 100 } });
    for (const unit of db.buildings[0].units) {
      unit.monthlyCharges = unit.monthlyCharges.map((c) => ({
        ...c,
        term: String(c.term),
        amount: String(c.amount),
        inputAmount: String(c.inputAmount)
      }));
    }
    expect(columns(await overviewOf())).toEqual([0, 960, 960]);
  });

  it('a row with no term, or with a term that is no number, is no typed month', () => {
    const v = variable();
    const typed = [
      ...rowsOf(v, [
        [2026, 11, 200],
        [2026, 12, 100]
      ]),
      { expenseId: v._id, amount: 9000, inputAmount: 9000 },
      { expenseId: v._id, term: 'abc', amount: 9000, inputAmount: 9000 },
      { expenseId: v._id, term: 0, amount: 9000, inputAmount: 9000 },
      { expenseId: v._id, term: null, amount: 9000, inputAmount: 9000 }
    ];
    const r = projectionOf(v, typed, 2027);
    expect(r.variableEstimates).toEqual([
      { expenseId: v._id, average: 150, terms: termsOf(2027) }
    ]);
    expect(Number.isFinite(r.variableOwnerProjected)).toBe(true);
  });

  it('two rows of one month (one per apartment): one typed month, at the figure typed — not two months', () => {
    const v = variable();
    // November and December typed over two apartments: each row holds a share, `inputAmount` the figure
    const apartment = (n) => ({
      propertyId: pid(n),
      monthlyCharges: [
        { term: termOf(2026, 11), expenseId: v._id, amount: 100, inputAmount: 200 },
        { term: termOf(2026, 12), expenseId: v._id, amount: 50, inputAmount: 100 },
        { term: termOf(2027, 1), expenseId: v._id, amount: 250, inputAmount: 500 }
      ]
    });
    const r = M.projection.computeBuildingProjection(
      { units: [apartment(1), apartment(2)], expenses: [v] },
      new Map(),
      2027,
      { year: 2027, month: 1 }
    );
    expect(r.variableEstimates[0].average).toBe((200 + 100 + 500) / 3);
    expect(r.variableEstimates[0].terms).toEqual(termsOf(2027, 2, 12));
  });

  it('a month typed as 0 is a typed month: the average takes it in, across the turn too', () => {
    const v = variable();
    // October 300, November 0, December 120 → 140
    const r = projectionOf(
      v,
      rowsOf(v, [
        [2026, 10, 300],
        [2026, 11, 0],
        [2026, 12, 120]
      ]),
      2027
    );
    expect(r.variableEstimates[0].average).toBe(140);
    expect(r.variableOwnerProjected).toBe(1680);
  });

  it('only zeros typed: no estimate and no NaN', () => {
    const v = variable();
    const r = projectionOf(
      v,
      rowsOf(v, [
        [2026, 11, 0],
        [2026, 12, 0]
      ]),
      2027
    );
    expect(r.variableEstimates).toEqual([]);
    expect(r.variableOwnerProjected).toBe(0);
    expect(Number.isFinite(r.annualOwnerExpenses)).toBe(true);
  });

  it('a building with no unit: nothing, and nothing breaks', async () => {
    db.buildings = [buildingOf(1, [], { expenses: [variable()] })];
    expect(columns(await overviewOf())).toEqual([0, 0, 0]);
  });
});
