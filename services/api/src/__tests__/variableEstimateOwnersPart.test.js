/* eslint-env node, jest */
/**
 * VE — the estimate of a variable expense's missing months is the OWNERS' part.
 *
 * A variable expense (κυμαινόμενο) has no amount of its own: the landlord types each month's bill.
 * For the months of the year with no typed amount the overview («Έξοδα ιδιοκτήτη» · εκτίμηση υπόλοιπων
 * μηνών) and the building card («(εκτ.)») estimate the average of the last three typed months — and
 * counted ALL of it as the owners' cost, while a typed month is divided: the shares of let apartments
 * are the tenants', and only those of empty or owner-occupied ones become owner charges.
 *
 * The estimate of a missing month is now what the app would record as owner charges for that expense
 * and month had the average been typed: the server's own derivation (the share of every apartment in
 * the typed figure, then `_recomputeVacantOwnerCharges`) run on a copy that is never saved. Only the
 * shares of empty and owner-occupied apartments are in it: the owner amount (`ownerAmount`) is in the
 * month-by-month figure of EVERY active month, typed or not, and is counted there once.
 *
 * The clock is fixed in every test (only `Date` moves), so nothing here depends on the month the
 * suite runs in. The tenants are the collection's stand-in: who occupies which apartment in which
 * month is what the figures under test depend on.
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
const B = 'ΙΔΙΟΚΤΗΤΗΣ ΒΗΤΑ';
const UNASSIGNED = 'Αδιάθετο';
// 15/06/2027, 10:00 (UTC: the organisation's day is the same)
const JUN = '2027-06-15T10:00:00Z';

// ── the data ───────────────────────────────────────────────────────────────────────────
const pid = (n) => `bbbbbbbbbbbbbbbb${hex(n)}`;
let unitSeq = 0;
let tenantSeq = 0;
let expenseSeq = 0;
let rowSeq = 0;
// owners: [[name, %], …]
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
const tenantOn = (n, from = [2026, 1], to = [2028, 12]) => {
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
// A variable expense (κυμαινόμενο) of 2027 split over the apartments, the owners paying for the
// empty ones (`chargeOwnerWhenVacant`)
const variable = (extra = {}) => {
  expenseSeq += 1;
  return {
    _id: `eeeeeeeeeeeeeeee${hex(expenseSeq)}`,
    name: `ΔΟΚΙΜΗ ΜΕΤΑΒΛΗΤΟ ${expenseSeq}`,
    type: 'other',
    isVariable: true,
    isRecurring: true,
    allocationMethod: 'equal',
    startTerm: termOf(2027, 1),
    endTerm: termOf(2027, 12),
    trackOwnerExpense: true,
    chargeOwnerWhenVacant: true,
    amount: 0,
    ownerAmount: 0,
    ...extra
  };
};
// A fixed owner expense: `ownerAmount` a month for the year
const fixed = (ownerAmount, extra = {}) => {
  expenseSeq += 1;
  return {
    _id: `eeeeeeeeeeeeeeee${hex(expenseSeq)}`,
    name: `ΔΟΚΙΜΗ ΕΞΟΔΟ ${expenseSeq}`,
    type: 'other',
    isVariable: false,
    isRecurring: true,
    allocationMethod: 'equal',
    startTerm: termOf(2027, 1),
    endTerm: termOf(2027, 12),
    trackOwnerExpense: true,
    amount: ownerAmount,
    ownerAmount,
    ...extra
  };
};

// What the app holds of months typed for an expense split EQUALLY over the apartments `ns`:
// the share of each apartment in its `monthlyCharges`, and the share of every empty apartment
// (`emptyNs`) as a stored 'vacant' row — the owner charge of that month. `amounts[i]` is month i + 1.
const typed = (v, amounts, ns, emptyNs, year = 2027) => {
  const charges = new Map(ns.map((n) => [n, []]));
  const rows = [];
  amounts.forEach((amount, i) => {
    if (amount === null) return;
    const term = termOf(year, i + 1);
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
  return { charges, rows };
};
// Five apartments of one owner, `emptyNs` of them with no tenant all year, the typed months of `v`
const fiveApartments = (
  v,
  amounts,
  emptyNs = [4, 5],
  { owners, extra } = {}
) => {
  const ns = [1, 2, 3, 4, 5];
  const t = typed(v, amounts, ns, emptyNs);
  db.tenants = ns.filter((n) => !emptyNs.includes(n)).map((n) => tenantOn(n));
  db.buildings = [
    buildingOf(
      1,
      ns.map((n) =>
        unitOf(n, owners?.[n] ?? [[A, 100]], {
          monthlyCharges: t.charges.get(n)
        })
      ),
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
  setClock(JUN);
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
// GET /buildings/:id of building n, as the page receives it
async function ownerYearOf(n = 1) {
  const res = resOf();
  await M.building.one(
    {
      realm: REALM,
      params: { id: db.buildings.find((b) => b.name === `ΚΤΙΡΙΟ ${n}`)._id }
    },
    res
  );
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
// The three columns of a row of the card of the building: «(έως <μήνα>)» · «(εκτ.)» · «Σύνολο»
const cardColumns = (x) => [x.toDate, x.toCome, x.total];
const lineOf = (oy, expense) =>
  oy.expenses.find((l) => l.name === expense.name);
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

// ── 1. the worked cases ────────────────────────────────────────────────────────────────
describe('the estimate of the missing months is the owners’ part of the average bill', () => {
  it('5 apartments, 2 empty all year, January–March typed 300 · 200 · 100, 15/06/2027: to date 120 + 80 + 40, estimate 9 × 200 × 2/5 = 720 (it was 1.800)', async () => {
    const v = variable();
    fiveApartments(v, [300, 200, 100]);
    const o = await overviewOf();
    expect(columns(o)).toEqual([240, 720, 960]);
    expect(expensesOf(o.perBuilding[0])).toEqual([240, 960]);
    expect(expensesOf(ownerOf(o, A))).toEqual([240, 960]);
    expect(o.totals.projection.ownerExpensesEstimate).toBe(720);
    expectOwnersAddUp(o);
  });

  it('the building card says the same: (εκτ.) 720 on the line of the expense, the typed months’ shares in «κενές μονάδες»', async () => {
    const v = variable();
    fiveApartments(v, [300, 200, 100]);
    const oy = await ownerYearOf();
    expect(oy.variable).toBe(720);
    expect(cardColumns(oy)).toEqual([240, 720, 960]);
    expect(cardColumns(lineOf(oy, v))).toEqual([0, 720, 720]);
    expect(cardColumns(oy.shares.vacant)).toEqual([240, 0, 240]);
    // the card and the overview print one figure
    const o = await overviewOf();
    expect(oy.toDate).toBe(o.totals.ownerExpenses);
    expect(oy.toCome).toBe(o.totals.projection.ownerExpensesEstimate);
  });

  it('every apartment let: the owners pay none of the average bill, the estimate is 0', async () => {
    const v = variable();
    fiveApartments(v, [300, 200, 100], []);
    const o = await overviewOf();
    expect(columns(o)).toEqual([0, 0, 0]);
    expect((await ownerYearOf()).variable).toBe(0);
  });

  it('an apartment that becomes empty in September: its share counts from September only', async () => {
    const v = variable();
    fiveApartments(v, [300, 200, 100], []);
    // the fifth apartment is let until the end of August
    db.tenants = db.tenants.filter(
      (t) => t.properties[0].propertyId !== pid(5)
    );
    db.tenants.push(tenantOn(5, [2026, 1], [2027, 8]));
    const o = await overviewOf();
    // September–December: 4 months × 200 / 5
    expect(columns(o)).toEqual([0, 160, 160]);
  });

  it('allocation by thousandths: the empty apartments’ thousandths of the average, 9 × 200 × 350 / 1.000 = 630', async () => {
    const v = variable({ allocationMethod: 'general_thousandths' });
    const ns = [1, 2, 3, 4, 5];
    const thousandths = [100, 150, 200, 250, 300];
    db.tenants = [2, 3, 5].map((n) => tenantOn(n));
    // January–March typed 300 · 200 · 100 on the thousandths, apartments 1 and 4 (100 + 250) empty
    const rows = [];
    const charges = new Map(ns.map((n) => [n, []]));
    [300, 200, 100].forEach((amount, i) => {
      ns.forEach((n, k) => {
        const share = round2((amount * thousandths[k]) / 1000);
        charges.get(n).push({
          term: termOf(2027, i + 1),
          expenseId: v._id,
          amount: share,
          inputAmount: amount
        });
        if (n === 1 || n === 4) {
          rowSeq += 1;
          rows.push({
            _id: `ffffffffffffffff${hex(rowSeq)}`,
            term: termOf(2027, i + 1),
            amount: share,
            source: 'vacant',
            expenseId: v._id,
            propertyId: pid(n),
            payments: [],
            paid: false
          });
        }
      });
    });
    db.buildings = [
      buildingOf(
        1,
        ns.map((n, k) =>
          unitOf(n, [[A, 100]], {
            generalThousandths: thousandths[k],
            monthlyCharges: charges.get(n)
          })
        ),
        { expenses: [v], ownerMonthlyExpenses: rows }
      )
    ];
    const o = await overviewOf();
    // to date 350/1.000 of 300 + 200 + 100 = 210; estimate 9 × 70
    expect(columns(o)).toEqual([210, 630, 840]);
  });

  it('the owner amount of the expense is counted ONCE, in the month-by-month figure: «Σύνολο» equals the figure with the average typed in every missing month', async () => {
    // a variable expense with an owner amount of 30 a month and 2 of 5 apartments empty
    const v = variable({ ownerAmount: 30 });
    fiveApartments(v, [300, 200, 100]);
    const o = await overviewOf();
    // to date: 30 × 6 (January–June, no stored row: the figure's own fill) + 240 typed shares;
    // to come: 30 × 6 (July–December) + the average's empty shares for the 9 missing months
    expect(o.totals.ownerExpenses).toBe(180 + 240);
    expect(o.totals.projection.ownerExpensesEstimate).toBe(180 + 720);
    // the year as it is with the average typed in all of April–December: 12 × 30 of the owner amount,
    // the 240 of the typed months and 9 × 80 of the average's empty shares
    expect(columns(o)[2]).toBe(12 * 30 + 240 + 720);
    expect((await ownerYearOf()).variable).toBe(720);
  });

  it('chargeOwnerWhenVacant off: the empty apartments’ shares are the tenants’ side’s loss, not the owners’ cost', async () => {
    const v = variable({ chargeOwnerWhenVacant: false });
    fiveApartments(v, [300, 200, 100]);
    // the typed months hold no owner row either: nothing is owed on them
    db.buildings[0].ownerMonthlyExpenses = [];
    const o = await overviewOf();
    expect(columns(o)).toEqual([0, 0, 0]);
  });

  it('an owner-occupied apartment pays its share of the average whatever the flag says', async () => {
    const v = variable({ chargeOwnerWhenVacant: false });
    fiveApartments(v, [300, 200, 100], [5]);
    db.buildings[0].units[4].occupancyType = 'owner_occupied';
    db.buildings[0].ownerMonthlyExpenses = [];
    const o = await overviewOf();
    // 9 months × 200 / 5; the typed months of the apartment are not stored here
    expect(o.totals.projection.ownerExpensesEstimate).toBe(360);
    expect(cardColumns(lineOf(await ownerYearOf(), v))[1]).toBe(360);
  });

  it('one more month typed: the average moves to the last three and that month leaves the estimate', async () => {
    const v = variable();
    // January–March 300 · 200 · 100, April 150: the average is (200 + 100 + 150) / 3 = 150
    fiveApartments(v, [300, 200, 100, 150]);
    const o = await overviewOf();
    // to date 240 + April's 60; the 8 missing months May–December: 8 × 150 × 2/5
    expect(columns(o)).toEqual([300, 480, 780]);
  });

  it('two co-owners 60 / 40 of an empty apartment get 60 / 40 of its estimated share, not an equal half', async () => {
    const v = variable();
    const t = typed(v, [100], [1], [1]);
    db.buildings = [
      buildingOf(
        1,
        [
          unitOf(
            1,
            [
              [A, 60],
              [B, 40]
            ],
            { monthlyCharges: t.charges.get(1) }
          )
        ],
        { expenses: [v], ownerMonthlyExpenses: t.rows }
      )
    ];
    const o = await overviewOf();
    // 11 months with no typed amount × 100, the apartment is empty
    expect(columns(o)).toEqual([100, 1100, 1200]);
    expect(expensesOf(ownerOf(o, A))).toEqual([60, 60 + 660]);
    expect(expensesOf(ownerOf(o, B))).toEqual([40, 40 + 440]);
    expectOwnersAddUp(o);
  });

  it('an expense split by «fixed» with no amount of its own: the average typed becomes rows, and the owner follows them as the tenants do', async () => {
    // saved with «fixed» and no amount of its own, as the old forms allowed: with nothing typed the
    // empty apartments' owner owes their 30 + 20 of the allocation; a figure typed is split equally
    // (the statement's rule for «fixed» with no amount) and the rows it writes are billed instead,
    // to the tenants and to the owner alike: the average 200 → 40 + 40, so each of the 9 months
    // with nothing typed (April–December) adds 80 − 50 = 30 to the estimate
    const v = variable({
      allocationMethod: 'fixed',
      customAllocations: [
        { propertyId: pid(4), value: 30 },
        { propertyId: pid(5), value: 20 }
      ]
    });
    fiveApartments(v, [300, 200, 100], [4, 5], {
      extra: { ownerMonthlyExpenses: [] }
    });
    const o = await overviewOf();
    expect(columns(o)).toEqual([300, 570, 870]);
    expect((await ownerYearOf()).variable).toBe(270);
  });

  it('the building it is run on is left exactly as it is: nothing changed, nothing to save', async () => {
    const v = variable();
    fiveApartments(v, [300, 200, 100]);
    const building = db.buildings[0];
    const before = JSON.stringify(building);
    const plans = M.projection.computeBuildingProjection(
      building,
      new Map(),
      2027,
      { year: 2027, month: 6 }
    ).variableEstimates;
    const estimate = await M.building.computeVariableEstimate(
      REALM._id,
      building,
      plans
    );
    expect(estimate.total).toBe(720);
    expect(JSON.stringify(building)).toBe(before);
  });

  it('each owner holds the slices of HIS apartments, not a proportion of the building’s lines', async () => {
    // apartment 1 (A) let, apartment 2 (B) empty; January typed 100 over the two
    const v = variable();
    const t = typed(v, [100], [1, 2], [2]);
    db.tenants = [tenantOn(1)];
    db.buildings = [
      buildingOf(
        1,
        [
          unitOf(1, [[A, 100]], { monthlyCharges: t.charges.get(1) }),
          unitOf(2, [[B, 100]], { monthlyCharges: t.charges.get(2) })
        ],
        { expenses: [v, fixed(100)], ownerMonthlyExpenses: t.rows }
      )
    ];
    const o = await overviewOf();
    // the fixed 100 a month is shared equally by the two owners (the building's owners); the
    // average bill's empty share, 11 × 50, is B's alone
    const a = ownerOf(o, A);
    const b = ownerOf(o, B);
    expect(b.ownerExpensesProjected - a.ownerExpensesProjected).toBeCloseTo(
      50 + 11 * 50,
      2
    );
    expectOwnersAddUp(o);
  });
});

// ── 1b. a month typed, paid on the owners' side, then cleared ────────────────────────────
// «Μηνιαία Καταχώρηση» keeps what was recorded as paid when its month is cleared: the owner rows
// stay at the amount paid. The month has no typed amount, and the month-by-month figure already
// holds that much for it; typing the average there would record less, so that month's part of the
// estimate is NEGATIVE — and stays so down to every total, bracket and card.
describe('a month typed, paid and cleared: its part of the estimate is the change typing the average makes', () => {
  const owners = {
    4: [[A, 100]],
    5: [[B, 100]]
  };
  // the owner row of an empty apartment, holding what was paid on it
  const paidRow = (v, n, month, amount, paid = amount) => {
    rowSeq += 1;
    return {
      _id: `ffffffffffffffff${hex(rowSeq)}`,
      term: termOf(2027, month),
      amount,
      source: 'vacant',
      expenseId: v._id,
      propertyId: pid(n),
      payments: [
        {
          amount: paid,
          date: new Date(Date.UTC(2027, month - 1, 15)),
          type: 'transfer'
        }
      ],
      paid: true
    };
  };
  // January–March typed 200 each, April typed 300 (the two empty apartments' shares, 60 each,
  // PAID) and then cleared: the two paid rows stay at 60
  const cleared = () => {
    const v = variable();
    fiveApartments(v, [200, 200, 200], [4, 5], { owners });
    db.buildings[0].ownerMonthlyExpenses.push(
      paidRow(v, 4, 4, 60),
      paidRow(v, 5, 4, 60)
    );
    return v;
  };
  // …and the average, 200, typed for April: its shares are 40 + 40, the payments stay on the rows
  const typedAgain = () => {
    const v = variable();
    fiveApartments(v, [200, 200, 200, 200], [4, 5], { owners });
    for (const r of db.buildings[0].ownerMonthlyExpenses.filter(
      (x) => x.term === termOf(2027, 4)
    )) {
      r.payments = [
        {
          amount: 60,
          date: new Date(Date.UTC(2027, 3, 15)),
          type: 'transfer'
        }
      ];
      r.paid = true;
    }
    return v;
  };

  it('the overview: 360 | 600 | 960 before the average is typed for April, 320 | 640 | 960 after — the total does not move', async () => {
    cleared();
    let o = await overviewOf();
    // April: 40 + 40 would be recorded where 60 + 60 stand (−40), May–December 8 × 80
    expect(columns(o)).toEqual([360, 600, 960]);
    expect(expensesOf(o.perBuilding[0])).toEqual([360, 960]);
    typedAgain();
    o = await overviewOf();
    expect(columns(o)).toEqual([320, 640, 960]);
    expect(expensesOf(o.perBuilding[0])).toEqual([320, 960]);
  });

  it('each owner holds the change in HIS apartment: A and B 180 | 480 before, 160 | 480 after', async () => {
    cleared();
    let o = await overviewOf();
    expect(expensesOf(ownerOf(o, A))).toEqual([180, 480]);
    expect(expensesOf(ownerOf(o, B))).toEqual([180, 480]);
    expectOwnersAddUp(o);
    typedAgain();
    o = await overviewOf();
    expect(expensesOf(ownerOf(o, A))).toEqual([160, 480]);
    expect(expensesOf(ownerOf(o, B))).toEqual([160, 480]);
    expectOwnersAddUp(o);
  });

  it('the building card: (εκτ.) 600 → 640 and the row 960 both times, the line of the expense with it', async () => {
    const v = cleared();
    let oy = await ownerYearOf();
    expect(oy.variable).toBe(600);
    expect(cardColumns(oy)).toEqual([360, 600, 960]);
    expect(cardColumns(lineOf(oy, v))).toEqual([0, 600, 600]);
    typedAgain();
    oy = await ownerYearOf();
    expect(oy.variable).toBe(640);
    expect(cardColumns(oy)).toEqual([320, 640, 960]);
  });

  it('a month that is all the estimate has: it is NEGATIVE, in the total, the building, the owners and the card', async () => {
    // the expense runs January–April; January–March typed 100 (the empty apartments hold 20 + 20
    // a month); April typed 500 (100 + 100, paid) and cleared: 200 stands in April where the
    // average would record 40
    const v = variable({ endTerm: termOf(2027, 4) });
    fiveApartments(v, [100, 100, 100], [4, 5], { owners });
    db.buildings[0].ownerMonthlyExpenses.push(
      paidRow(v, 4, 4, 100),
      paidRow(v, 5, 4, 100)
    );
    const o = await overviewOf();
    expect(columns(o)).toEqual([320, -160, 160]);
    expect(expensesOf(o.perBuilding[0])).toEqual([320, 160]);
    expect(expensesOf(ownerOf(o, A))).toEqual([160, 80]);
    expect(expensesOf(ownerOf(o, B))).toEqual([160, 80]);
    expectOwnersAddUp(o);
    const oy = await ownerYearOf();
    expect(oy.variable).toBe(-160);
    expect(cardColumns(oy)).toEqual([320, -160, 160]);
    expect(cardColumns(lineOf(oy, v))).toEqual([0, -160, -160]);
  });
});

// ── 2. hostile input ───────────────────────────────────────────────────────────────────
describe('hostile input', () => {
  const finite = (o) =>
    [
      ...columns(o),
      ...o.perBuilding.flatMap((b) => [
        b.ownerExpenses,
        b.ownerExpensesProjected
      ]),
      ...o.perOwner.flatMap((p) => [p.ownerExpenses, p.ownerExpensesProjected])
    ].every((n) => Number.isFinite(n));

  it('an expense with no typed month: no estimate, as before', async () => {
    const v = variable();
    fiveApartments(v, []);
    const o = await overviewOf();
    expect(columns(o)).toEqual([0, 0, 0]);
    expect(finite(o)).toBe(true);
  });

  it('typed months only in the last year: the average carries on from them — 12 × 200 on two empty apartments (VE2; it was 0)', async () => {
    const v = variable({ startTerm: termOf(2026, 1) });
    const t = typed(v, [300, 200, 100], [1, 2], [1, 2], 2026);
    db.buildings = [
      buildingOf(
        1,
        [1, 2].map((n) =>
          unitOf(n, [[A, 100]], { monthlyCharges: t.charges.get(n) })
        ),
        { expenses: [v], ownerMonthlyExpenses: t.rows }
      )
    ];
    const o = await overviewOf();
    expect(o.totals.projection.ownerExpensesEstimate).toBe(2400);
    expect((await ownerYearOf()).variable).toBe(2400);
  });

  it('a building with no unit: nothing, and nothing breaks', async () => {
    db.buildings = [buildingOf(1, [], { expenses: [variable()] })];
    const o = await overviewOf();
    expect(columns(o)).toEqual([0, 0, 0]);
    expect((await ownerYearOf()).variable).toBe(0);
  });

  it('every apartment empty: the whole average is the owners’ — as the estimate used to be', async () => {
    const v = variable();
    fiveApartments(v, [300, 200, 100], [1, 2, 3, 4, 5]);
    const o = await overviewOf();
    // to date 600; 9 months × 200
    expect(columns(o)).toEqual([600, 1800, 2400]);
  });

  it('an apartment with no owner: its estimated share goes to «Αδιάθετο», and Σ owners = Σ buildings', async () => {
    const v = variable();
    fiveApartments(v, [300, 200, 100], [4, 5], {
      owners: { 4: [], 5: [[A, 100]] }
    });
    const o = await overviewOf();
    expect(o.totals.projection.ownerExpensesEstimate).toBe(720);
    // its typed months 60 + 40 + 20, then 9 months × 40 for the apartment with no owner
    expect(expensesOf(ownerOf(o, UNASSIGNED))).toEqual([120, 120 + 360]);
    expectOwnersAddUp(o);
  });

  it('amounts and terms stored as text give the same figures', async () => {
    const v = variable();
    fiveApartments(v, [300, 200, 100]);
    const expected = columns(await overviewOf());
    for (const unit of db.buildings[0].units) {
      unit.monthlyCharges = unit.monthlyCharges.map((c) => ({
        ...c,
        term: String(c.term),
        amount: String(c.amount),
        inputAmount: String(c.inputAmount)
      }));
    }
    const o = await overviewOf();
    expect(columns(o)).toEqual(expected);
    expect(finite(o)).toBe(true);
  });

  it('a month typed as 0 is a typed month (the average takes it in, it is not estimated)', async () => {
    const v = variable();
    // January 300, February 0, March 120: three typed months, average 140
    fiveApartments(v, [300, 0, 120]);
    const o = await overviewOf();
    // February's row exists with 0: the 9 months April–December are the missing ones
    expect(o.totals.projection.ownerExpensesEstimate).toBe(
      round2(9 * 2 * round2(140 / 5))
    );
  });
});
