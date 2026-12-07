/* eslint-env node, jest */
// VE2 — the estimate across the turn of the year, on random buildings.
//
// The buildings of `variableEstimateMatchesTypedMonth.test.js` (allocation methods, tenancies that
// change, owners with different shares, apartments owner-occupied, expenses that start and end
// inside the period, an owner amount, months typed, paid and cleared) with the typed months spread
// over TWO years, 2026 and 2027, and the view of 2027. For every one of them:
//   · the average is the mean of the last three typed months up to December 2027, worked out here
//     from what was typed, and the months it stands for are the active months of 2027 with none
//     typed;
//   · typing the average for a missing month THROUGH THE REAL SAVE PATH (`saveMonthlyStatement`,
//     the real Building schema, the real handler, no database) still changes that month's owner
//     charges by exactly the estimate's part for it — across the turn of the year too;
//   · for an expense with three or more months typed in 2027 the plan is exactly what 5be16fcd
//     made of it: `referencePlans` below keeps that code's arithmetic (the typed months of the
//     year shown only) as the reference; for one with fewer, the months it stands for are the same.
import { jest } from '@jest/globals';

const REALM = 'r1';
const BUILDING = 'aaaaaaaaaaaaaaaaaaaa9002';
const YEAR = 2027;
const A = 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ';
const B = 'ΙΔΙΟΚΤΗΤΗΣ ΒΗΤΑ';
const C = 'ΙΔΙΟΚΤΗΤΗΣ ΓΑΜΑ';
const hex = (n) => n.toString(16).padStart(4, '0');
const pid = (n) => `aaaaaaaaaaaaaaaaaaaa${hex(0xa000 + n)}`;
const eid = (n) => `aaaaaaaaaaaaaaaaaaaa${hex(0xe000 + n)}`;
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const round2 = (n) => Math.round(n * 100) / 100;

let buildingManager;
let BuildingProjection;
let VariableExpense;
let ExpenseRows;
let Building;
const state = { building: null, tenants: [], saves: 0 };

beforeAll(async () => {
  ({ default: Building } = await import(
    '../../../common/dist/collections/building.js'
  ));
  BuildingProjection = await import(
    '../../../common/src/utils/buildingprojection.ts'
  );
  VariableExpense = await import('../../../common/src/utils/variableexpense.ts');
  ExpenseRows = await import('../../../common/src/utils/expenserows.ts');
  class ServiceError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
    }
  }
  const query = (v) => {
    const p = Promise.resolve(v);
    p.lean = async () => v;
    p.select = () => query(v);
    return p;
  };
  const OwnerStatement = await import(
    '../../../common/src/utils/ownerstatement.ts'
  );
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Building: Object.assign(function () {}, {
        findOne: () => query(state.building),
        find: () => query([state.building])
      }),
      Property: {
        findOne: () => query(null),
        find: () => query([]),
        findOneAndUpdate: () => query(null),
        updateOne: () => query(null)
      },
      // the tenants are read with a projection (who holds which unit, from when to when); the
      // rent recompute of a save reads them whole, and has none to recompute here
      Tenant: {
        find: (filter, projection) => query(projection ? state.tenants : [])
      },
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
    Pagination: {},
    Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) },
    Crypto: { encrypt: (v) => v, decrypt: (v) => v }
  }));
  buildingManager = await import('../managers/buildingmanager.js');
});

// ── the reference: 5be16fcd's plan of a year, from the months typed in that year only ────
const refMonthlyCost = (e) =>
  e.allocationMethod === 'fixed'
    ? (e.customAllocations || []).reduce((s, a) => s + (Number(a.value) || 0), 0)
    : Number(e.amount) || 0;
const refActiveMonths = (e, year) => {
  const st = Number(e.startTerm) || 0;
  const et = Number(e.endTerm) || 0;
  const startMonth = st ? Math.floor((st % 1000000) / 10000) : 1;
  const startYear = st ? Math.floor(st / 1000000) : year;
  const endMonth = et ? Math.floor((et % 1000000) / 10000) : 12;
  const endYear = et ? Math.floor(et / 1000000) : year;
  if (startYear > year || endYear < year) return 0;
  const from = startYear < year ? 1 : startMonth;
  const to = endYear > year ? 12 : endMonth;
  return Math.max(0, to - from + 1);
};
function referencePlans(building, year) {
  const plans = [];
  for (const e of (building.expenses || []).filter((x) =>
    VariableExpense.isVariableExpense(x, refMonthlyCost(x))
  )) {
    if (!e.trackOwnerExpense) continue;
    const perTerm = new Map();
    for (const unit of building.units || []) {
      for (const c of unit.monthlyCharges || []) {
        const inYear = Math.floor(Number(c.term || 0) / 1000000) === year;
        const matches = ExpenseRows.isRowOfExpense(c, e, building.expenses);
        if (!inYear || !matches) continue;
        const slot = perTerm.get(c.term) || 0;
        perTerm.set(c.term, Math.max(slot, Number(c.inputAmount ?? c.amount) || 0));
      }
    }
    const entered = [...perTerm.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, v]) => v);
    const activeMonths = refActiveMonths(e, year);
    const last3 = entered.slice(-3);
    const avg = last3.reduce((s, v) => s + v, 0) / last3.length;
    if (entered.length > 0 && avg > 0) {
      const st = Number(e.startTerm) || 0;
      const startMonth = st ? Math.floor((st % 1000000) / 10000) : 1;
      const startYear = st ? Math.floor(st / 1000000) : year;
      const fromMonth = startYear < year ? 1 : startMonth;
      const typedMonths = new Set(
        [...perTerm.keys()].map((t) => Math.floor(Number(t) / 10000))
      );
      const terms = [];
      for (let m = fromMonth; m < fromMonth + activeMonths; m++) {
        const term = year * 1000000 + m * 10000 + 100;
        if (!typedMonths.has(Math.floor(term / 10000))) terms.push(term);
      }
      if (terms.length) {
        plans.push({ expenseId: String(e._id), average: avg, terms });
      }
    }
  }
  return plans;
}

// ── the random buildings ───────────────────────────────────────────────────────────────
function mulberry32(seed) {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}
const pick = (rand, list) => list[Math.floor(rand() * list.length)];
const int = (rand, lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

const OWNER_SETS = [
  [],
  [[A, 100]],
  [[A, 100]],
  [[B, 100]],
  [
    [A, 60],
    [B, 40]
  ],
  [
    [A, 50],
    [B, 30],
    [C, 20]
  ],
  [[A, 50]],
  [
    [A, 0],
    [B, 100]
  ]
];
const METHODS = [
  'equal',
  'equal',
  'equal',
  'general_thousandths',
  'heating_thousandths',
  'elevator_thousandths',
  'by_surface',
  'custom_ratio',
  'custom_percentage',
  'single_unit',
  // the states the old forms allowed: a variable expense saved with «fixed»
  'fixed'
];
// how many months are typed in a year: often none, often one or two, sometimes three or more
const COUNTS = [0, 0, 0, 1, 1, 2, 2, 3, 4];

// The active months of `year` of an expense that runs from `from` to `to` ([year, month])
const activeOf = (from, to, year) => {
  const months = [];
  for (let m = 1; m <= 12; m++) {
    const t = year * 100 + m;
    if (t >= from[0] * 100 + from[1] && t <= to[0] * 100 + to[1]) months.push(m);
  }
  return months;
};

// One building: 1–5 apartments, their tenants, 1–2 variable expenses (and a fixed one), months of
// both years typed. Returns the building's data and the months to type.
function randomBuilding(rand) {
  const nUnits = int(rand, 1, 5);
  const units = [];
  for (let n = 1; n <= nUnits; n++) {
    units.push({
      atakNumber: `9997000${hex(n)}`,
      propertyId: pid(n),
      isManaged: true,
      occupancyType: rand() < 0.12 ? 'owner_occupied' : 'vacant',
      generalThousandths: int(rand, 1, 400),
      heatingThousandths: int(rand, 0, 300),
      elevatorThousandths: int(rand, 0, 300),
      surface: int(rand, 20, 120),
      owners: pick(rand, OWNER_SETS).map(([name, percentage]) => ({
        name,
        percentage
      })),
      monthlyCharges: []
    });
  }
  // tenancies of 2026–2028 that begin and end inside the period; a tenant of two apartments
  const tenants = [];
  const lease = (ns) => {
    const begin = int(rand, 0, 20); // months from 2026-01
    const length = rand() < 0.4 ? 40 : int(rand, 1, 24);
    const from = new Date(Date.UTC(2026, begin, 1));
    const to = new Date(Date.UTC(2026, begin + length, 0));
    tenants.push({
      _id: `aaaaaaaaaaaaaaaaaaaa${hex(0xb000 + tenants.length)}`,
      name: `ΔΟΚΙΜΗ ${tenants.length}`,
      frequency: 'months',
      rents: [],
      beginDate: from,
      endDate: to,
      properties: ns.map((n) => ({ propertyId: pid(n) }))
    });
  };
  for (let n = 1; n <= nUnits; n++) {
    if (rand() < 0.75) lease([n]);
    if (rand() < 0.25) lease([n]); // a second tenancy of the same apartment, another time
    if (n < nUnits && rand() < 0.12) lease([n, n + 1]);
  }
  // a custom allocation over the apartments
  const customOf = (method) => {
    if (method === 'single_unit') {
      return [{ propertyId: pid(int(rand, 1, nUnits)), value: 100 }];
    }
    if (method === 'custom_percentage') {
      const share = Math.floor(100 / nUnits);
      return units.map((u, i) => ({
        propertyId: u.propertyId,
        value: i === nUnits - 1 ? 100 - share * (nUnits - 1) : share
      }));
    }
    return units.map((u) => ({
      propertyId: u.propertyId,
      value: method === 'fixed' ? int(rand, 0, 60) : int(rand, 0, 5)
    }));
  };
  const expenses = [];
  const typedMonths = []; // [expenseKey, year, month, amount]
  const cleared = []; // [expenseKey, month, the part of its owner rows that was paid] (2027 months)
  const windows = []; // [expenseKey, from [year, month], to [year, month]]
  const nVariable = rand() < 0.35 ? 2 : 1;
  for (let k = 0; k < nVariable; k++) {
    const method = pick(rand, METHODS);
    // most start in 2026; some in 2027 (nothing can be typed before). Most run past the year shown
    const from = rand() < 0.12 ? [2027, int(rand, 1, 6)] : [2026, int(rand, 1, 9)];
    const to =
      rand() < 0.3
        ? [2027, int(rand, from[0] === 2027 ? from[1] : 1, 12)]
        : [2028, int(rand, 1, 12)];
    const ownerAmount = rand() < 0.3 ? 10 * int(rand, 1, 12) : 0;
    const expense = {
      _id: eid(k + 1),
      name: `ΔΟΚΙΜΗ ΜΕΤΑΒΛΗΤΟ ${k + 1}`,
      type: 'other',
      isVariable: true,
      isRecurring: true,
      allocationMethod: method,
      customAllocations: ['equal', 'general_thousandths'].includes(method)
        ? []
        : customOf(method),
      startTerm: termOf(from[0], from[1]),
      endTerm: termOf(to[0], to[1]),
      trackOwnerExpense: rand() < 0.93,
      chargeOwnerWhenVacant: rand() < 0.6,
      // 2 % of them with an amount of their own: the flag says variable, the money says fixed
      amount: rand() < 0.02 ? 10 * int(rand, 1, 20) : 0,
      ownerAmount
    };
    expenses.push(expense);
    windows.push([k + 1, from, to]);
    const inYear = {};
    for (const year of [2026, 2027]) {
      const active = activeOf(from, to, year);
      const how = Math.min(pick(rand, COUNTS), active.length);
      const chosen = new Set();
      while (chosen.size < how) chosen.add(pick(rand, active));
      inYear[year] = [...chosen].sort((a, b) => a - b);
      for (const m of inYear[year]) {
        typedMonths.push([k + 1, year, m, 10 * int(rand, 1, 60)]);
      }
    }
    // a month of 2027 whose owner shares were paid (all, or half of them) and that was then
    // cleared in «Μηνιαία Καταχώρηση»: the paid rows stay, the month has no typed amount any more
    if (inYear[2027].length >= 2 && rand() < 0.45) {
      cleared.push([k + 1, pick(rand, inYear[2027]), rand() < 0.5 ? 1 : 0.5]);
    }
  }
  if (rand() < 0.5) {
    expenses.push({
      _id: eid(9),
      name: 'ΔΟΚΙΜΗ ΣΤΑΘΕΡΟ',
      type: 'other',
      isVariable: false,
      isRecurring: true,
      allocationMethod: pick(rand, ['equal', 'general_thousandths']),
      startTerm: termOf(2026, 1),
      endTerm: termOf(2027, 12),
      trackOwnerExpense: true,
      chargeOwnerWhenVacant: rand() < 0.5,
      amount: 10 * int(rand, 2, 30),
      ownerAmount: rand() < 0.5 ? 10 * int(rand, 1, 5) : 0
    });
  }
  return { units, tenants, expenses, typedMonths, cleared, windows };
}

const store = (data) => {
  state.tenants = data.tenants;
  const doc = new Building({
    _id: BUILDING,
    realmId: REALM,
    name: 'Building 1',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' },
    units: data.units,
    expenses: data.expenses
  });
  doc.save = async () => {
    state.saves += 1;
    return doc;
  };
  state.building = doc;
  return doc;
};
// a fresh building holding what `plain` holds
const restore = (plain) => {
  const doc = new Building(JSON.parse(JSON.stringify(plain)));
  doc.save = async () => {
    state.saves += 1;
    return doc;
  };
  state.building = doc;
  return doc;
};
const makeRes = () => {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
};
// the landlord types `amount` for `expenseId` in a month of a year — the real handler
const type = (expenseId, month, amount, year = YEAR) =>
  buildingManager.saveMonthlyStatement(
    {
      realm: { _id: REALM, locale: 'el' },
      params: { id: BUILDING },
      body: {
        term: String(termOf(year, month)),
        expenses: [{ expenseId, amount }]
      }
    },
    makeRes()
  );

// What the month-by-month figure holds of an expense in a month, by what it is
const figureOf = async (doc) => {
  const { owedByKind } = await buildingManager.computeOwnerEksodaByMonth(
    REALM,
    doc.toObject(),
    YEAR
  );
  const held = new Map(); // `${term}|${expenseId}` → { shares, all }
  for (const [term, parts] of owedByKind) {
    for (const p of parts) {
      const key = `${term}|${p.expenseId}`;
      const slot = held.get(key) || { shares: 0, all: 0 };
      if (p.kind === 'vacant' || p.kind === 'resident') slot.shares += p.owed;
      slot.all += p.owed;
      held.set(key, slot);
    }
  }
  return held;
};
const deltaOf = (before, after, key, field) =>
  round2((after.get(key)?.[field] || 0) - (before.get(key)?.[field] || 0));

describe('random buildings, months typed in two years: the estimate carries on across the turn', () => {
  const BUILDINGS = 200;

  it(`${BUILDINGS} buildings: the average, the months it stands for, and what typing it adds to every missing month`, async () => {
    let months = 0;
    let withShares = 0;
    let withNegative = 0;
    let carriedOn = 0; // a plan made of months typed before the year, none typed in it
    let straddling = 0; // a plan made of months of both years
    let threeInYear = 0; // compared with the reference
    let fewerInYear = 0;
    for (let seed = 1; seed <= BUILDINGS; seed++) {
      const rand = mulberry32(seed * 7919);
      const data = randomBuilding(rand);
      const doc = store(data);
      // the typed months of both years, through the real save
      for (const [k, year, month, amount] of data.typedMonths) {
        await type(eid(k), month, amount, year);
      }
      for (const [k, month, part] of data.cleared) {
        for (const r of doc.ownerMonthlyExpenses) {
          if (
            Number(r.term) !== termOf(YEAR, month) ||
            String(r.expenseId) !== eid(k) ||
            (r.source !== 'vacant' && r.source !== 'owner-resident')
          ) {
            continue;
          }
          r.payments = [
            {
              amount: round2(r.amount * part),
              date: new Date(Date.UTC(YEAR, month - 1, 15)),
              type: 'transfer'
            }
          ];
          r.paid = part === 1;
        }
        await type(eid(k), month, 0);
      }
      const before = JSON.parse(JSON.stringify(doc.toObject()));
      const plans = BuildingProjection.computeBuildingProjection(
        doc.toObject(),
        new Map(),
        YEAR,
        { year: YEAR, month: int(rand, 1, 12) }
      ).variableEstimates;
      const where = `seed ${seed}`;
      const reference = referencePlans(doc.toObject(), YEAR);

      // ── the average and the months it stands for, from what was typed ──
      for (const expense of data.expenses.filter((e) => e.isVariable)) {
        const k = parseInt(expense._id.slice(-4), 16) - 0xe000;
        const kept = data.typedMonths
          .filter(
            ([kk, y, m]) =>
              kk === k &&
              !data.cleared.some(([ck, cm]) => ck === k && y === YEAR && cm === m)
          )
          .sort((a, b) => a[1] * 100 + a[2] - (b[1] * 100 + b[2]));
        const last3 = kept.slice(-3).map(([, , , amount]) => amount);
        const average = last3.length
          ? last3.reduce((s, v) => s + v, 0) / last3.length
          : 0;
        const [, from, to] = data.windows.find(([kk]) => kk === k);
        const typedIn = new Set(
          kept.filter(([, y]) => y === YEAR).map(([, , m]) => m)
        );
        const terms = activeOf(from, to, YEAR)
          .filter((m) => !typedIn.has(m))
          .map((m) => termOf(YEAR, m));
        const plan = plans.find((p) => p.expenseId === expense._id);
        if (!expense.trackOwnerExpense || !last3.length || !(average > 0) || !terms.length) {
          expect([where, k, plan]).toEqual([where, k, undefined]);
          continue;
        }
        expect([where, k, plan !== undefined]).toEqual([where, k, true]);
        expect([where, k, plan.terms]).toEqual([where, k, terms]);
        expect([where, k, Math.abs(plan.average - average) < 1e-9]).toEqual([
          where,
          k,
          true
        ]);
        const typedBefore = kept.filter(([, y]) => y < YEAR).length;
        if (typedIn.size === 0 && typedBefore > 0) carriedOn += 1;
        if (typedIn.size > 0 && typedIn.size < 3 && typedBefore > 0) {
          straddling += 1;
        }

        // ── against 5be16fcd ──
        const old = reference.find((p) => p.expenseId === expense._id);
        if (typedIn.size >= 3) {
          threeInYear += 1;
          expect([where, k, plan]).toEqual([where, k, old]);
        } else if (typedIn.size > 0) {
          fewerInYear += 1;
          // the months it stands for are what they were; only the average carries on
          if (old) expect([where, k, plan.terms]).toEqual([where, k, old.terms]);
        } else {
          expect([where, k, old]).toEqual([where, k, undefined]);
        }
      }

      // ── typing the average for a missing month changes that month's owner charges by exactly
      //    the estimate's part for it ──
      // The estimate is run on the building as it is: nothing of it changes, nothing is saved
      state.saves = 0;
      const modifiedBefore = doc.modifiedPaths().join();
      const estimate = await buildingManager.computeVariableEstimate(
        REALM,
        doc,
        plans
      );
      expect([where, state.saves, doc.modifiedPaths().join()]).toEqual([
        where,
        0,
        modifiedBefore
      ]);
      expect([where, JSON.parse(JSON.stringify(doc.toObject()))]).toEqual([
        where,
        before
      ]);
      // the same on a plain copy, as the overview reads it
      const again = await buildingManager.computeVariableEstimate(
        REALM,
        doc.toObject(),
        plans
      );
      expect([where, again.total, [...again.byExpense]]).toEqual([
        where,
        estimate.total,
        [...estimate.byExpense]
      ]);

      // per (expense, month), what the estimate holds
      const held = new Map();
      for (const l of estimate.lines) {
        const key = `${l.term}|${l.expenseId}`;
        held.set(key, round2((held.get(key) || 0) + l.owed));
      }

      // the average typed in every missing month, one save after another
      const figureBefore = await figureOf(restore(before));
      const typedAll = restore(before);
      for (const plan of plans) {
        for (const term of plan.terms) {
          await type(
            plan.expenseId,
            Math.floor((term % 1000000) / 10000),
            plan.average
          );
        }
      }
      const figureAfter = await figureOf(typedAll);
      let sumOfMonths = 0;
      for (const plan of plans) {
        let own = 0;
        for (const term of plan.terms) {
          const key = `${term}|${plan.expenseId}`;
          const gained = deltaOf(figureBefore, figureAfter, key, 'shares');
          expect([where, key, held.get(key) || 0]).toEqual([where, key, gained]);
          // the owner amount is counted once: all the figure gains is the shares
          const gainedAll = deltaOf(figureBefore, figureAfter, key, 'all');
          if (
            Number(
              data.expenses.find((e) => e._id === plan.expenseId).amount
            ) === 0
          ) {
            expect([where, key, gainedAll]).toEqual([where, key, gained]);
          }
          own += gained;
          months += 1;
          if (gained > 0) withShares += 1;
          if (gained < 0) withNegative += 1;
        }
        // never more than the whole average over the months it stands for
        expect([
          where,
          plan.expenseId,
          (estimate.byExpense.get(plan.expenseId) || 0) <=
            plan.average * plan.terms.length + 0.01 * plan.terms.length
        ]).toEqual([where, plan.expenseId, true]);
        expect([
          where,
          plan.expenseId,
          estimate.byExpense.get(plan.expenseId) || 0
        ]).toEqual([where, plan.expenseId, round2(own)]);
        sumOfMonths += own;
      }
      expect([where, estimate.total]).toEqual([where, round2(sumOfMonths)]);

      // Σ owners = Σ building: every line is divided between its owners to the cent
      for (const l of estimate.lines) {
        const slices = l.owners
          ? l.owners.reduce((s, x) => s + x.amount, 0)
          : l.owed;
        expect([where, round2(slices)]).toEqual([where, l.owed]);
      }

      // and one month on its own, on a building that has only that month typed
      const some = plans.filter((p) => p.terms.length);
      if (some.length) {
        const plan = pick(rand, some);
        const term = pick(rand, plan.terms);
        const single = restore(before);
        await type(
          plan.expenseId,
          Math.floor((term % 1000000) / 10000),
          plan.average
        );
        const key = `${term}|${plan.expenseId}`;
        expect([
          where,
          key,
          deltaOf(figureBefore, await figureOf(single), key, 'shares')
        ]).toEqual([where, key, held.get(key) || 0]);
      }
    }
    // the generator reached the cases it is there for
    expect(months).toBeGreaterThan(1200);
    expect(withShares).toBeGreaterThan(300);
    expect(withNegative).toBeGreaterThan(5);
    // …and the three ways a year can be: none typed in it, one or two, three or more
    expect(carriedOn).toBeGreaterThan(30);
    expect(straddling).toBeGreaterThan(30);
    expect(threeInYear).toBeGreaterThan(20);
    expect(fewerInYear).toBeGreaterThan(30);
  }, 900000);
});
