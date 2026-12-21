/* eslint-env node, jest */
/**
 * OB — the building's card «Από 01/01/<έτος>», its second bar «Έξοδα ιδιοκτητών»: `GET /buildings/:id`
 * answers, beside `ownerYear.owed` / `ownerYear.paid` (unchanged), one object more:
 *
 *   ownerYear.thisYear = { year, owed, earlierYears }
 *     · year          the organisation's current year, as ownerYear.year
 *     · owed          what the building's owners still owe for the lines of THIS year's months that
 *                     have come
 *     · earlierYears  what they still owe for the lines of months of the years before
 *
 * Both from the owners' ledger the bar has always read (_aggregateOwners for the one building, up to
 * the organisation's month, the walk of order OV2 included), line by line: to the cent,
 * thisYear.owed + thisYear.earlierYears = ownerYear.owed. A line is of an earlier year only when its
 * term is a readable month (a four-digit year, a month 01-12) of a year before; a line whose month
 * cannot be read (no term, 0, a month 13, text) is counted where the bar always counted it: in `owed`
 * (the card's «Οφειλές ιδιοκτητών»), so in thisYear.owed.
 *
 * Before this order the bar added every unpaid line of earlier years to this year's figure: in
 * January it read 0,00 € / 230,00 € for a month that billed 30,00 €. Today's function is kept below
 * (`referenceBar`), verbatim: every existing figure of the answer must stay what it gives.
 * Synthetic data only: ΔΟΚΙΜΗ names, tax numbers of the 9990000xx band.
 */
import { jest } from '@jest/globals';
import i18n from 'i18n';
import { makeRng, makeWorld } from './fixtures/ownerRandomWorld.js';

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
// 15/12/2026 and 15/01/2027, at 12:00 in Athens
const DEC_15 = '2026-12-15T10:00:00Z';
const JAN_15 = '2027-01-15T10:00:00Z';

const REALM = {
  _id: 'aaaaaaaaaaaaaaaaaaaa0001',
  locale: 'en',
  currency: 'EUR'
};
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const cents = (n) => Math.round((Number(n) || 0) * 100);
const NOV_26 = termOf(2026, 11);
const DEC_26 = termOf(2026, 12);
const JAN_27 = termOf(2027, 1);

const A = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000081', percentage: 100 };
const E = { name: 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ', taxId: '999000085', percentage: 50 };
const Z = { name: 'ΔΟΚΙΜΗ ΖΗΤΑ', taxId: '999000086', percentage: 50 };
const BID = 'cccccccccccccccc0001';
const PID = 'bbbbbbbbbbbbbbbb0001';
const EXPENSE = {
  _id: 'eeeeeeeeeeeeeeee0001',
  name: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
  type: 'other',
  isVariable: false,
  isRecurring: true,
  allocationMethod: 'equal',
  startTerm: NOV_26,
  endTerm: termOf(2027, 12),
  trackOwnerExpense: true,
  amount: 0,
  ownerAmount: 0
};
let rowSeq = 0;
// an owner line of the apartment, unpaid unless `payments` say otherwise
const row = (term, amount, payments = []) => {
  rowSeq += 1;
  return {
    _id: `ffffffffffffffff${String(rowSeq).padStart(4, '0')}`,
    term,
    amount,
    source: 'owner-fixed',
    expenseId: EXPENSE._id,
    propertyId: PID,
    description: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
    payments,
    paid: false
  };
};
// a καταβολή recorded in the payment window, on the line it names («Συγκεκριμένη χρέωση»)
const cash = (amount, ownerKey) => ({
  amount,
  date: new Date(Date.UTC(2027, 0, 10)),
  type: 'cash',
  ...(ownerKey ? { ownerKey } : {})
});
const buildingWith = (rows, owners = [A]) => ({
  _id: BID,
  realmId: REALM._id,
  name: 'ΚΤΙΡΙΟ ΔΟΚΙΜΗ',
  expenses: [EXPENSE],
  repairs: [],
  units: [
    {
      _id: 'dddddddddddddddd0001',
      propertyId: PID,
      atakNumber: '99900000001',
      isManaged: true,
      monthlyCharges: [],
      owners
    }
  ],
  ownerMonthlyExpenses: rows
});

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
  jest.unstable_mockModule('../managers/occupantmanager.js', () => ({
    _attachTenantGroupsToBuildings: async () => {}
  }));
  M.building = await import('../managers/buildingmanager.js');
  M.owner = await import('../managers/ownermanager.js');
});
beforeEach(() => {
  setClock(JAN_15);
  db = { tenants: [], buildings: [] };
});
afterAll(() => {
  jest.useRealTimers();
});

// ── today's bar, verbatim (managers/ownermanager.ts `ownerBarOfBuilding` before this order) ─
const _round = (n) => Math.round((Number(n) || 0) * 100) / 100;
async function referenceBar(realmId, realm, building, year, upToTerm) {
  const occupiedKeys = await M.owner._occupiedKeysForBuildings(realmId, [
    building
  ]);
  const owners = M.owner._aggregateOwners(
    [building],
    occupiedKeys,
    undefined,
    realm,
    upToTerm
  );
  let owed = 0;
  let paid = 0;
  for (const agg of owners.values()) {
    owed = _round(owed + agg.totalOutstanding);
    for (const c of agg.charges) {
      if (c.term > upToTerm || Math.floor(c.term / 1000000) !== year) continue;
      paid = _round(paid + c.paidAmount);
    }
  }
  return { owed, paid };
}
// the organisation's term of the clock (Athens)
const nowTerm = () => {
  const d = new Date(
    new Date().toLocaleString('en-US', { timeZone: 'Europe/Athens' })
  );
  return termOf(d.getFullYear(), d.getMonth() + 1);
};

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
// GET /buildings/:id, as the page receives it
async function ownerYearOf(id = BID) {
  const res = resOf();
  await M.building.one({ realm: REALM, params: { id } }, res);
  return res.json.mock.calls[0][0].ownerYear;
}
// the three figures of the card's answer, and the identity of A, and today's figures unchanged
async function figuresOf(building) {
  db.buildings = [building];
  const oy = await ownerYearOf(String(building._id));
  const year = Math.floor(nowTerm() / 1000000);
  const ref = await referenceBar(REALM._id, REALM, building, year, nowTerm());
  expect({ owed: oy.owed, paid: oy.paid }).toEqual(ref);
  expect(oy.thisYear?.year).toBe(oy.year);
  expect(r2(oy.thisYear.owed + oy.thisYear.earlierYears)).toBe(oy.owed);
  return {
    paid: oy.paid,
    owed: oy.owed,
    thisYear: oy.thisYear.owed,
    earlierYears: oy.thisYear.earlierYears
  };
}

// ── 1. the order's cases ───────────────────────────────────────────────────────────────
describe('the owner bar counts this year’s months; earlier years are apart', () => {
  const nov = () => row(NOV_26, 100);
  const dec = (payments) => row(DEC_26, 100, payments);
  const jan = (payments) => row(JAN_27, 30, payments);

  it('1 · 100 in November and December 2026, 30 in January 2027: in December nothing is earlier, in January the 200 of 2026 are', async () => {
    setClock(DEC_15);
    const building = buildingWith([nov(), dec(), jan()]);
    // January is a month to come in December: counted nowhere
    expect(await figuresOf(building)).toEqual({
      paid: 0,
      owed: 200,
      thisYear: 200,
      earlierYears: 0
    });
    expect((await ownerYearOf()).thisYear.year).toBe(2026);
    setClock(JAN_15);
    expect(await figuresOf(building)).toEqual({
      paid: 0,
      owed: 230,
      thisYear: 30,
      earlierYears: 200
    });
    expect((await ownerYearOf()).thisYear.year).toBe(2027);
  });

  it('2 · 100 paid in January on December’s line: earlier years 100, the bar 0 / 30; then 30 on January’s: 30 / 30, the line still 100', async () => {
    expect(
      await figuresOf(buildingWith([nov(), dec([cash(100)]), jan()]))
    ).toEqual({ paid: 0, owed: 130, thisYear: 30, earlierYears: 100 });
    expect(
      await figuresOf(buildingWith([nov(), dec([cash(100)]), jan([cash(30)])]))
    ).toEqual({ paid: 30, owed: 100, thisYear: 0, earlierYears: 100 });
  });

  it('3 · earlier years only: November 2026 unpaid is all earlier; paid, nothing is left anywhere', async () => {
    expect(await figuresOf(buildingWith([nov()]))).toEqual({
      paid: 0,
      owed: 100,
      thisYear: 0,
      earlierYears: 100
    });
    expect(
      await figuresOf(buildingWith([row(NOV_26, 100, [cash(100)])]))
    ).toEqual({ paid: 0, owed: 0, thisYear: 0, earlierYears: 0 });
  });

  it('4 · OV2’s walk: December 100 unpaid, January 20 with 60 paid on it: January’s extra pays December down to 60', async () => {
    expect(
      await figuresOf(buildingWith([dec(), row(JAN_27, 20, [cash(60)])]))
    ).toEqual({ paid: 60, owed: 60, thisYear: 0, earlierYears: 60 });
  });

  it('5 · two co-owners 50 / 50, one paid his half of a 2026 line: earlier years hold the other’s half', async () => {
    const keyE = M.owner.ownerKeyOf(E);
    const f = await figuresOf(
      buildingWith([row(DEC_26, 100, [cash(50, keyE)])], [E, Z])
    );
    expect(f).toEqual({ paid: 0, owed: 50, thisYear: 0, earlierYears: 50 });
  });

  it('this year’s owed holds the current month, and no month to come', async () => {
    const feb = row(termOf(2027, 2), 70);
    expect(await figuresOf(buildingWith([jan(), feb]))).toEqual({
      paid: 0,
      owed: 30,
      thisYear: 30,
      earlierYears: 0
    });
  });

  it('a line whose month cannot be read is counted in this year’s owed, where the bar always counted it', async () => {
    const odd = { ...row(DEC_26, 40), term: 'ΔΟΚΙΜΗ' };
    const f = await figuresOf(buildingWith([nov(), jan(), odd]));
    // today: 100 + 30 + 40 owed; the 40 stays beside the bar
    expect(f).toEqual({ paid: 0, owed: 170, thisYear: 70, earlierYears: 100 });
  });

  it.each([
    ['no month (null)', null],
    ['the month 0', 0],
    ['a month that does not exist (13)', 2025130100],
    ['text', 'ΔΟΚΙΜΗ'],
    ['a year without a month', 2025000100],
    ['a year that is not four digits', 120100]
  ])(
    '%s is not «earlier years»: it stays in this year’s owed',
    async (_name, term) => {
      setClock(DEC_15);
      const odd = { ...row(DEC_26, 7), term };
      expect(
        await figuresOf(buildingWith([row(termOf(2025, 12), 5), odd]))
      ).toEqual({ paid: 0, owed: 12, thisYear: 7, earlierYears: 5 });
    }
  );

  it('the review’s six lines at 15/12/2026: null 1, 0 2, 2025130100 3, text 4, 12/2025 5, 12/2026 6 → this year 16, earlier years 5, owed 21', async () => {
    setClock(DEC_15);
    const rows = [null, 0, 2025130100, 'ΔΟΚΙΜΗ', termOf(2025, 12), DEC_26].map(
      (term, i) => ({ ...row(DEC_26, i + 1), term })
    );
    expect(await figuresOf(buildingWith(rows))).toEqual({
      paid: 0,
      owed: 21,
      thisYear: 16,
      earlierYears: 5
    });
  });

  it('a building without owner lines: zeros, and the object is there', async () => {
    db.buildings = [buildingWith([])];
    expect((await ownerYearOf()).thisYear).toEqual({
      year: 2027,
      owed: 0,
      earlierYears: 0,
      charged: 0
    });
  });

  it('the answer gains one object and keeps every other key, in its place', async () => {
    db.buildings = [buildingWith([nov(), jan()])];
    const oy = await ownerYearOf();
    expect(Object.keys(oy)).toEqual([
      'year',
      'month',
      'toDate',
      'toCome',
      'total',
      'variable',
      'expenses',
      'other',
      'shares',
      'owed',
      'paid',
      'thisYear',
      'credit'
    ]);
    expect(Object.keys(oy.thisYear)).toEqual(['year', 'owed', 'earlierYears', 'charged']);
  });
});

// ── 2. random organisations ────────────────────────────────────────────────────────────
// RK's worlds (fixtures/ownerRandomWorld.js: co-owners, unnamed remainders, credits, tagged and
// untagged payments, lines paid above their worth) hold lines of 2025 and 2026; a third year is added
// here, and the clock is taken anywhere in those years, months to come included.
const TERMS_27 = [1, 2, 3, 4, 5, 6].map((m) => termOf(2027, m));
function worldOf(seed) {
  const world = makeWorld(seed);
  const R = makeRng(seed + 104729);
  for (const b of world.buildings) {
    const extra = [];
    for (const r of b.ownerMonthlyExpenses) {
      if (Math.floor(r.term / 1000000) === 2026 && R.chance(0.35)) {
        const copy = JSON.parse(JSON.stringify(r));
        copy._id = `${r._id}-27`;
        copy.term = R.pick(TERMS_27);
        extra.push(copy);
      }
      // a line paid above its worth
      if (r.amount > 0 && R.chance(0.08)) {
        r.payments = [
          ...(r.payments || []),
          {
            amount: r2(r.amount * 0.6),
            date: new Date(Date.UTC(2026, 5, 1)),
            type: 'cash'
          }
        ];
      }
    }
    b.ownerMonthlyExpenses.push(...extra);
  }
  const clocks = [
    termOf(2025, 12),
    termOf(2026, 1),
    termOf(2026, 6),
    termOf(2026, 12),
    termOf(2027, 1),
    termOf(2027, 3)
  ];
  return { buildings: world.buildings, now: R.pick(clocks) };
}
const isoOf = (term) => {
  const y = Math.floor(term / 1000000);
  const m = Math.floor((term % 1000000) / 10000);
  return new Date(Date.UTC(y, m - 1, 15, 10)).toISOString();
};
// Σ of the still-unpaid lines of earlier years, as the owners' ledger has them (today's reader)
function earlierOfLedger(building, upToTerm) {
  const year = Math.floor(upToTerm / 1000000);
  let c = 0;
  for (const agg of M.owner
    ._aggregateOwners([building], new Set(), undefined, REALM, upToTerm)
    .values()) {
    for (const ch of agg.charges) {
      if (ch.term <= upToTerm && Math.floor(ch.term / 1000000) < year)
        c += cents(ch.outstanding);
    }
  }
  return c / 100;
}

describe('random organisations', () => {
  const WORLDS = 400;

  it('the identity to the cent; earlier years 0 when nothing of them is unpaid; today’s figures unchanged', async () => {
    const seen = {
      buildings: 0,
      withEarlier: 0,
      withThisYear: 0,
      withToCome: 0,
      emptied: 0
    };
    for (let seed = 1; seed <= WORLDS; seed++) {
      const w = worldOf(seed);
      setClock(isoOf(w.now));
      const year = Math.floor(w.now / 1000000);
      for (const b of w.buildings) {
        const where = `seed ${seed}, ${b._id}, now ${w.now}`;
        db.buildings = [b];
        const oy = await ownerYearOf(b._id);
        const ref = await referenceBar(REALM._id, REALM, b, year, w.now);
        expect([where, oy.owed, oy.paid]).toEqual([where, ref.owed, ref.paid]);
        expect([where, oy.thisYear.year, oy.year]).toEqual([where, year, year]);
        expect([
          where,
          r2(oy.thisYear.owed + oy.thisYear.earlierYears)
        ]).toEqual([where, oy.owed]);
        expect([where, oy.thisYear.earlierYears]).toEqual([
          where,
          earlierOfLedger(b, w.now)
        ]);
        for (const n of [oy.thisYear.owed, oy.thisYear.earlierYears])
          expect([where, Number.isFinite(n) && n >= 0]).toEqual([where, true]);
        seen.buildings += 1;
        if (oy.thisYear.earlierYears > 0) seen.withEarlier += 1;
        if (oy.thisYear.owed > 0) seen.withThisYear += 1;
        if (b.ownerMonthlyExpenses.some((r) => r.term > w.now))
          seen.withToCome += 1;

        // the same building without a line of an earlier year: nothing is earlier
        const only = {
          ...b,
          ownerMonthlyExpenses: b.ownerMonthlyExpenses.filter(
            (r) => Math.floor(Number(r.term) / 1000000) >= year
          )
        };
        db.buildings = [only];
        const oy2 = await ownerYearOf(b._id);
        expect([where, oy2.thisYear.earlierYears]).toEqual([where, 0]);
        expect([where, oy2.thisYear.owed]).toEqual([where, oy2.owed]);
        if (only.ownerMonthlyExpenses.length < b.ownerMonthlyExpenses.length)
          seen.emptied += 1;
      }
    }
    expect(seen.buildings).toBeGreaterThanOrEqual(500);
    expect(seen.withEarlier).toBeGreaterThan(50);
    expect(seen.withThisYear).toBeGreaterThan(50);
    expect(seen.withToCome).toBeGreaterThan(50);
    expect(seen.emptied).toBeGreaterThan(50);
  }, 600000);
});
