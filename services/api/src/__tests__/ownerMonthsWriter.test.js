/* eslint-env node, jest */
// O9 — each month's owner charges are written when the month comes.
//
// `writeMissingOwnerMonths()` completes, for every building, the owner rows of the
// sources owner-fixed / vacant / owner-resident that the app's own computation
// (`_recomputeVacantOwnerCharges`, run on a COPY) gives for every month from the
// first expense's start to the organisation's current month, and that the building
// does not hold. Two things must be true beyond doubt, and most tests below are one
// of the two: (a) nothing stored is touched; (b) running it again appends nothing.
//
// The building collection is a stand-in with a real VERSION CHECK (save() fails
// when the stored document moved since it was read), so a conflict, a re-read and a
// concurrent writer are exercised, not described. The computation is the real one.
//
// type: module → jest.unstable_mockModule + dynamic import.
import { jest } from '@jest/globals';

let TENANTS = [];
let DB; // id → stored building (plain, JSON-safe, with __v)
let HOOKS; // per-test faults and concurrent writers
let CALLS; // what the stand-in collection was asked
let LOG; // logger.error / logger.info lines

let writeMissingOwnerMonths;
let runOwnerMonthsOncePerOrgDay;
let resetOwnerMonthsGate;
let startLeaseExpiryCron;
let stopLeaseExpiryCron;
const runNoticeScans = jest.fn(async () => undefined);

// A Mongoose-DocumentArray-like array: pull by _id, push assigns an _id.
let _seq = 0;
const nextId = (p = 's') => `${p}${++_seq}`;
function docArray(initial = []) {
  const arr = initial.map((x) => ({ ...x }));
  arr.pull = function (id) {
    const i = this.findIndex((e) => String(e._id) === String(id));
    if (i >= 0) this.splice(i, 1);
  };
  arr.push = function (...rows) {
    for (const r of rows) {
      Array.prototype.push.call(this, { _id: r._id || nextId('n'), ...r });
    }
    return this.length;
  };
  return arr;
}

// A document as the manager reads it: it can be mutated, saved (version-checked)
// and copied with toObject().
function liveDoc(id) {
  const plain = JSON.parse(JSON.stringify(DB.get(id)));
  const doc = {
    ...plain,
    ownerMonthlyExpenses: docArray(plain.ownerMonthlyExpenses),
    toObject() {
      if (HOOKS.toObjectThrows?.has(id)) throw new Error('toObject failed');
      return JSON.parse(JSON.stringify(this));
    },
    async save() {
      CALLS.save.push(id);
      if (HOOKS.saveFails?.[id]) throw HOOKS.saveFails[id];
      HOOKS.beforeSave?.(id, CALLS.save.filter((x) => x === id).length);
      const current = DB.get(id);
      // As Mongoose: a document read without a version is saved WITHOUT a version check.
      if (typeof this.__v === 'number' && current.__v !== this.__v) {
        throw Object.assign(new Error('No matching document found'), {
          name: 'VersionError'
        });
      }
      const next = JSON.parse(JSON.stringify(this));
      next.__v = (typeof current.__v === 'number' ? current.__v : 0) + 1;
      DB.set(id, next);
    }
  };
  return doc;
}

beforeAll(async () => {
  const { default: ServiceError } = await import(
    '../../../common/src/utils/serviceerror.ts'
  );
  const OwnerStatement = await import(
    '../../../common/src/utils/ownerstatement.ts'
  );
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  const lines = (level) => (msg) => LOG[level].push(String(msg));
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Tenant: { find: () => ({ lean: async () => TENANTS }) },
      Property: { find: () => ({ lean: async () => [] }) },
      Building: {
        find: () => ({
          lean: async () => {
            CALLS.list++;
            if (HOOKS.listGate) await HOOKS.listGate;
            if (HOOKS.listThrows) throw new Error('database unavailable');
            return [...DB.values()].map((d) => ({
              _id: d._id,
              realmId: d.realmId
            }));
          }
        }),
        // the writer gives a building without a version one, only while it has none
        updateOne: async (filter, update) => {
          CALLS.versionSet.push(String(filter._id));
          const d = DB.get(String(filter._id));
          if (
            HOOKS.refuseVersion?.has(String(filter._id)) ||
            !d ||
            d.__v !== undefined ||
            filter.__v?.$exists !== false
          ) {
            return { modifiedCount: 0 };
          }
          d.__v = update.$set.__v;
          return { modifiedCount: 1 };
        },
        findOne: async (q) => {
          CALLS.findOne.push(String(q._id));
          if (HOOKS.findOneThrows?.has(String(q._id))) {
            throw new Error('read failed');
          }
          return DB.has(String(q._id)) ? liveDoc(String(q._id)) : null;
        }
      }
    },
    BillTerm: {
      billTermFitsExpense: () => ({ fits: true }),
      billTermIsOutsideExpense: () => false,
      computeChargeTerm: () => undefined
    },
    // runOncePerUtcDay (started by the real tick) reads the emailer address; with no
    // tenant and no property in the stand-ins nothing is ever sent.
    Service: {
      getInstance: () => ({
        envConfig: { getValues: () => ({ EMAILER_URL: 'http://127.0.0.1:9' }) },
        createServiceToken: async () => 'token'
      })
    },
    logger: {
      warn: lines('warn'),
      info: lines('info'),
      error: lines('error')
    },
    ServiceError,
    OwnerStatement,
    ShareBasis
  }));
  jest.unstable_mockModule('../managers/occupantmanager.js', () => ({
    _attachTenantGroupsToBuildings: async (_realmId, buildings) => {
      buildings.forEach((b) => (b._tenantGroups = []));
    }
  }));
  jest.unstable_mockModule('../jobs/noticeScanner.js', () => ({
    runNoticeScans
  }));
  jest.unstable_mockModule('../jobs/noticeHelpers.js', () => ({
    createNotice: async () => ({ created: true }),
    notifyTelegram: async () => ({ delivered: true }),
    pushNotice: async () => undefined
  }));
  ({
    writeMissingOwnerMonths,
    runOwnerMonthsOncePerOrgDay,
    resetOwnerMonthsGate
  } = await import('../jobs/ownerMonthsWriter.js'));
  ({ startLeaseExpiryCron, stopLeaseExpiryCron } = await import(
    '../jobs/leaseExpiryScanner.js'
  ));
});

// 23:11 on 28/11/2026 in Athens (UTC+2): the current month is November 2026.
const NOV_28 = '2026-11-28T21:11:00Z';
const ONLY_DATE = [
  'nextTick',
  'queueMicrotask',
  'setImmediate',
  'clearImmediate',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'hrtime',
  'performance'
];
const useClock = (iso) =>
  jest.useFakeTimers({ now: new Date(iso), doNotFake: ONLY_DATE });

beforeEach(() => {
  TENANTS = [];
  DB = new Map();
  HOOKS = {};
  CALLS = { list: 0, findOne: [], save: [], versionSet: [] };
  LOG = { warn: [], info: [], error: [] };
  runNoticeScans.mockClear();
  useClock(NOV_28);
});

afterEach(() => {
  stopLeaseExpiryCron();
  resetOwnerMonthsGate();
  jest.useRealTimers();
});

// ── fixtures ─────────────────────────────────────────────────────────────────
const term = (y, m) => y * 1000000 + m * 10000 + 100;
const T = (m) => term(2026, m);
const owner = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000001', percentage: 100 };
const unit = (propertyId, occupancyType = 'vacant') => ({
  propertyId,
  name: `ΜΟΝΑΔΑ ${propertyId}`,
  occupancyType,
  owners: [owner]
});
// Fixed owner amount 40 → 20 per unit (2 units); starts August 2026.
const FIX = {
  _id: 'e-fix',
  name: 'ΔΟΚΙΜΗ ΣΤΑΘΕΡΟ',
  amount: 0,
  ownerAmount: 40,
  trackOwnerExpense: true,
  allocationMethod: 'equal',
  isRecurring: true,
  startTerm: T(8)
};
// Shared expense 30, empty units pay it: 15 per vacant unit; starts August 2026.
const VAC = {
  _id: 'e-vac',
  name: 'ΔΟΚΙΜΗ ΚΕΝΟ',
  amount: 30,
  chargeOwnerWhenVacant: true,
  allocationMethod: 'equal',
  isRecurring: true,
  startTerm: T(8)
};

function building(
  id,
  { realmId = 'r1', units, expenses, rows = [], noVersion = false } = {}
) {
  const doc = {
    _id: id,
    realmId,
    name: 'ΟΔΟΣ ΑΛΦΑ 1',
    __v: 0,
    units: units || [unit('pU1'), unit('pU2')],
    expenses: expenses || [FIX, VAC],
    repairs: [],
    ownerMonthlyExpenses: rows
  };
  if (noVersion) delete doc.__v;
  DB.set(id, doc);
  return doc;
}
const row = (over) => ({
  _id: nextId('s'),
  expenseId: 'e-fix',
  term: T(8),
  amount: 20,
  description: 'ΔΟΚΙΜΗ ΣΤΑΘΕΡΟ',
  propertyId: 'pU1',
  source: 'owner-fixed',
  payments: [],
  paid: false,
  paidDate: null,
  ...over
});
// The four rows the computation gives for one month of the default building.
const fixRow = (m, pid, over) => row({ term: T(m), propertyId: pid, ...over });
const vacRow = (m, pid, over) =>
  row({
    expenseId: 'e-vac',
    description: 'ΔΟΚΙΜΗ ΚΕΝΟ',
    term: T(m),
    amount: 15,
    propertyId: pid,
    source: 'vacant',
    ...over
  });
const fullMonth = (m) => [
  fixRow(m, 'pU1'),
  fixRow(m, 'pU2'),
  vacRow(m, 'pU1'),
  vacRow(m, 'pU2')
];
const months = (...ms) => ms.flatMap(fullMonth);

const rowsOf = (id) => DB.get(id).ownerMonthlyExpenses;
const clone = (x) => JSON.parse(JSON.stringify(x));
const sortKey = (r) =>
  `${r.term}|${r.source}|${r.expenseId}|${r.propertyId ?? ''}`;
const shape = (r) => ({
  expenseId: r.expenseId,
  term: r.term,
  amount: r.amount,
  description: r.description,
  propertyId: r.propertyId ?? null,
  source: r.source,
  payments: r.payments,
  paid: r.paid
});
// Rows added to a building since `before` (a clone of its rows), as shapes.
const added = (id, before) => {
  const had = new Set(before.map((r) => r._id));
  return rowsOf(id)
    .filter((r) => !had.has(r._id))
    .map(shape)
    .sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
};
// The whole of every row of `before` is still there, equal, with its _id.
const expectUntouched = (id, before) => {
  const now = new Map(rowsOf(id).map((r) => [r._id, r]));
  for (const b of before) expect(now.get(b._id)).toEqual(b);
};
const expected = (list) =>
  list
    .map((r) => ({
      description:
        r.source === 'owner-fixed' ? 'ΔΟΚΙΜΗ ΣΤΑΘΕΡΟ' : 'ΔΟΚΙΜΗ ΚΕΝΟ',
      payments: [],
      paid: false,
      ...r
    }))
    .sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
const monthOf = (r) => Math.floor(r.term / 10000);
// What the four rows of one month of the default building are.
const four = (m) => [
  {
    expenseId: 'e-fix',
    term: T(m),
    amount: 20,
    propertyId: 'pU1',
    source: 'owner-fixed'
  },
  {
    expenseId: 'e-fix',
    term: T(m),
    amount: 20,
    propertyId: 'pU2',
    source: 'owner-fixed'
  },
  {
    expenseId: 'e-vac',
    term: T(m),
    amount: 15,
    propertyId: 'pU1',
    source: 'vacant'
  },
  {
    expenseId: 'e-vac',
    term: T(m),
    amount: 15,
    propertyId: 'pU2',
    source: 'vacant'
  }
];

// ── which months, what a month holds ─────────────────────────────────────────
describe('which months are written', () => {
  test('a building with no owner rows: every month from the first expense start to the current month is written, no later month', async () => {
    building('b1');
    const summary = await writeMissingOwnerMonths();
    expect(summary).toEqual({
      buildings: 1,
      saved: 1,
      rows: 16,
      conflicts: 0,
      errors: 0
    });
    expect(added('b1', [])).toEqual(
      expected([...four(8), ...four(9), ...four(10), ...four(11)])
    );
    expect(Math.min(...rowsOf('b1').map((r) => r.term))).toBe(T(8));
    expect(Math.max(...rowsOf('b1').map((r) => r.term))).toBe(T(11));
    expect(CALLS.save).toEqual(['b1']);
  });

  test('the first month is the EARLIEST start among the expenses, not the first expense', async () => {
    building('b1', {
      expenses: [
        { ...FIX, startTerm: T(10) },
        { ...VAC, startTerm: T(9) }
      ]
    });
    await writeMissingOwnerMonths();
    const terms = new Set(rowsOf('b1').map((r) => r.term));
    expect([...terms].sort()).toEqual([T(9), T(10), T(11)]);
    // …and each expense only from its own start.
    expect(
      rowsOf('b1').filter((r) => r.expenseId === 'e-fix' && r.term < T(10))
    ).toEqual([]);
  });

  test('a building whose expenses start after the current month, or carry no start, gets nothing and is not saved', async () => {
    building('b1', { expenses: [{ ...FIX, startTerm: T(12) }] });
    building('b2', { expenses: [{ ...FIX, startTerm: undefined }] });
    const summary = await writeMissingOwnerMonths();
    expect(summary).toEqual({
      buildings: 2,
      saved: 0,
      rows: 0,
      conflicts: 0,
      errors: 0
    });
    expect(CALLS.save).toEqual([]);
  });

  test('a variable expense with no figure for a month gives nothing to write', async () => {
    building('b1', {
      expenses: [
        {
          ...VAC,
          _id: 'e-var',
          amount: 0, // κυμαινόμενο: the share lives in the statement figure
          allocationMethod: 'equal'
        }
      ]
    });
    const summary = await writeMissingOwnerMonths();
    expect(summary.rows).toBe(0);
    expect(CALLS.save).toEqual([]);
  });

  test('every organisation, building by building', async () => {
    building('b1', { realmId: 'r1' });
    building('b2', { realmId: 'r2' });
    const summary = await writeMissingOwnerMonths();
    expect(summary).toMatchObject({ buildings: 2, saved: 2, rows: 32 });
    expect(rowsOf('b1')).toHaveLength(16);
    expect(rowsOf('b2')).toHaveLength(16);
  });
});

// ── nothing stored is touched ────────────────────────────────────────────────
describe('write-if-absent: nothing stored is touched', () => {
  test('some months stored: only the missing months are appended; the stored rows keep _id, amount, payments, paid, paidDate', async () => {
    const paidDate = '2026-09-15T00:00:00.000Z';
    const stored = months(8, 9);
    stored[5].payments = [
      { date: paidDate, amount: 20, type: 'cash', ownerKey: 'k1', txnId: 't1' }
    ];
    stored[5].paid = true;
    stored[5].paidDate = paidDate;
    building('b1', { rows: stored });
    const before = clone(rowsOf('b1'));
    const summary = await writeMissingOwnerMonths();
    expect(summary).toMatchObject({ saved: 1, rows: 8 });
    expect(added('b1', before)).toEqual(expected([...four(10), ...four(11)]));
    expectUntouched('b1', before);
    expect(rowsOf('b1').slice(0, before.length)).toEqual(before);
  });

  test('a stored month whose expense amount changed since is kept as stored, and nothing is appended for it', async () => {
    const stored = [
      ...months(8, 9, 10).map((r) => ({
        ...r,
        amount: r.source === 'owner-fixed' ? 99 : 77
      }))
    ];
    building('b1', { rows: stored });
    const before = clone(rowsOf('b1'));
    const summary = await writeMissingOwnerMonths();
    // only November is missing, at today's prices
    expect(summary).toMatchObject({ saved: 1, rows: 4 });
    expect(added('b1', before)).toEqual(expected(four(11)));
    expectUntouched('b1', before);
    expect(
      rowsOf('b1')
        .filter((r) => r.term === T(9))
        .map((r) => r.amount)
        .sort()
    ).toEqual([77, 77, 99, 99]);
  });

  test('a building with nothing to append is not saved, and not touched', async () => {
    building('b1', {
      rows: months(8, 9, 10, 11).map((r) => ({ ...r, amount: 1 }))
    });
    const before = clone(DB.get('b1'));
    const summary = await writeMissingOwnerMonths();
    expect(summary).toEqual({
      buildings: 1,
      saved: 0,
      rows: 0,
      conflicts: 0,
      errors: 0
    });
    expect(CALLS.save).toEqual([]);
    expect(DB.get('b1')).toEqual(before);
  });

  test('a stored row with payments is untouched; a stored vacant row for a month the unit is now rented keeps its payment and is not re-created', async () => {
    // pU1 is rented in September: the computation no longer gives a vacant row for it,
    // but the stored one carries a recorded payment and must stay exactly as it is.
    TENANTS = [
      {
        beginDate: new Date('2026-09-01T00:00:00Z'),
        endDate: new Date('2026-09-30T00:00:00Z'),
        properties: [
          {
            propertyId: 'pU1',
            entryDate: new Date('2026-09-01T00:00:00Z'),
            exitDate: new Date('2026-09-30T00:00:00Z')
          }
        ]
      }
    ];
    const paidVacant = vacRow(9, 'pU1', {
      amount: 15,
      payments: [
        { date: '2026-09-20T00:00:00.000Z', amount: 15, type: 'cash' }
      ],
      paid: true,
      paidDate: '2026-09-20T00:00:00.000Z'
    });
    const paidFixed = fixRow(10, 'pU2', {
      payments: [{ date: '2026-10-20T00:00:00.000Z', amount: 5, type: 'cash' }]
    });
    building('b1', { rows: [paidVacant, paidFixed] });
    const before = clone(rowsOf('b1'));
    await writeMissingOwnerMonths();
    expectUntouched('b1', before);
    // no second vacant row of pU1 for September, and no second fixed row of pU2 for October
    const same = (r, o) =>
      r.term === o.term &&
      r.source === o.source &&
      r.expenseId === o.expenseId &&
      r.propertyId === o.propertyId;
    expect(rowsOf('b1').filter((r) => same(r, paidVacant))).toHaveLength(1);
    expect(rowsOf('b1').filter((r) => same(r, paidFixed))).toHaveLength(1);
  });

  test('a month stored in part, a unit without a row and a payment on a row of a unit that is gone: the expense-month is left alone', async () => {
    // Only pGone holds a row (with a recorded payment). The computation would give pU1
    // and pU2 their shares and move the payment onto them; the expense-month is stored in
    // part, so nothing at all is written for it and the stored row keeps its payment.
    const orphan = fixRow(11, 'pGone', {
      amount: 20,
      payments: [
        { date: '2026-11-02T00:00:00.000Z', amount: 20, type: 'cash' }
      ],
      paid: true,
      paidDate: '2026-11-02T00:00:00.000Z'
    });
    building('b1', { expenses: [FIX], rows: [orphan] });
    const before = clone(rowsOf('b1'));
    await writeMissingOwnerMonths();
    expect(added('b1', before).filter((r) => r.term === T(11))).toEqual([]);
    expect(added('b1', before)).toHaveLength(6); // August … October × 2 units
    for (const r of added('b1', before)) {
      expect(r.payments).toEqual([]);
      expect(r.paid).toBe(false);
    }
    expectUntouched('b1', before);
  });

  test('a future month already stored is untouched, and no future month is written', async () => {
    const future = [
      fixRow(12, 'pU1', { amount: 794.1 }),
      row({ term: term(2027, 1), propertyId: 'pU1', amount: 794.1 })
    ];
    building('b1', { rows: future });
    const before = clone(rowsOf('b1'));
    await writeMissingOwnerMonths();
    expectUntouched('b1', before);
    const terms = rowsOf('b1').map((r) => r.term);
    expect(terms.filter((t) => t > T(11))).toEqual([T(12), term(2027, 1)]);
    expect(Math.max(...added('b1', before).map((r) => r.term))).toBe(T(11));
  });

  test('an expense added later with an earlier start has its months appended beside the stored rows of the other expenses', async () => {
    const earlier = {
      _id: 'e-new',
      name: 'ΔΟΚΙΜΗ ΝΕΟ',
      amount: 0,
      ownerAmount: 10,
      trackOwnerExpense: true,
      allocationMethod: 'equal',
      isRecurring: true,
      startTerm: T(6)
    };
    building('b1', {
      expenses: [FIX, VAC, earlier],
      rows: months(8, 9, 10, 11)
    });
    const before = clone(rowsOf('b1'));
    await writeMissingOwnerMonths();
    const rows = added('b1', before);
    expect(rows).toHaveLength(12); // June … November × 2 units
    expect(new Set(rows.map((r) => r.expenseId))).toEqual(new Set(['e-new']));
    expect(new Set(rows.map(monthOf))).toEqual(
      new Set([202606, 202607, 202608, 202609, 202610, 202611])
    );
    expect(rows.every((r) => r.amount === 5)).toBe(true);
    expectUntouched('b1', before);
  });

  test("a unit's row missing in a month whose other units are stored: the expense-month is left alone, nothing is appended", async () => {
    const stored = months(8, 9, 10, 11).filter(
      (r) =>
        !(
          r.term === T(10) &&
          r.source === 'owner-fixed' &&
          r.propertyId === 'pU2'
        )
    );
    building('b1', { rows: stored });
    const before = clone(rowsOf('b1'));
    const summary = await writeMissingOwnerMonths();
    expect(summary).toMatchObject({ saved: 0, rows: 0 });
    expect(CALLS.save).toEqual([]);
    expect(rowsOf('b1')).toEqual(before);
  });

  test('an expense whose allocation changed from one unit to all units after a month was stored: the month keeps its one stored row, nothing is appended for it, and a later month with no row gets all the units', async () => {
    // August to October were stored when the whole amount went to pU1; it is shared by
    // both units now. Those months stay as they are; November has no row and gets both.
    building('b1', {
      expenses: [FIX],
      rows: [8, 9, 10].map((m) => fixRow(m, 'pU1', { amount: 40 }))
    });
    const before = clone(rowsOf('b1'));
    const summary = await writeMissingOwnerMonths();
    expect(summary).toMatchObject({ saved: 1, rows: 2 });
    expect(added('b1', before)).toEqual(
      expected([
        {
          expenseId: 'e-fix',
          term: T(11),
          amount: 20,
          propertyId: 'pU1',
          source: 'owner-fixed'
        },
        {
          expenseId: 'e-fix',
          term: T(11),
          amount: 20,
          propertyId: 'pU2',
          source: 'owner-fixed'
        }
      ])
    );
    expectUntouched('b1', before);
  });

  test('a unit added to the building after a month was stored: the stored month is left alone, and a month with no row gets the new unit as well', async () => {
    building('b1', {
      units: [unit('pU1'), unit('pU2'), unit('pU3')],
      rows: months(8, 9, 10)
    });
    const before = clone(rowsOf('b1'));
    await writeMissingOwnerMonths();
    const rows = added('b1', before);
    expect(rows.every((r) => r.term === T(11))).toBe(true);
    expect(
      rows.filter((r) => r.source === 'vacant').map((r) => r.propertyId)
    ).toEqual(['pU1', 'pU2', 'pU3']);
    const fixed = rows.filter((r) => r.source === 'owner-fixed');
    expect(fixed.map((r) => r.propertyId)).toEqual(['pU1', 'pU2', 'pU3']);
    expect(fixed.reduce((sum, r) => sum + r.amount, 0)).toBeCloseTo(40, 2);
    expectUntouched('b1', before);
  });

  test('rows of sources the writer does not own never count as stored and are never touched', async () => {
    const others = [
      fixRow(11, 'pU1', { source: 'expense', amount: 7 }),
      row({
        expenseId: 'rep-1',
        term: T(11),
        propertyId: 'pU1',
        source: 'repair',
        amount: 100
      }),
      row({
        expenseId: 'rep-1',
        term: T(11),
        propertyId: 'pU2',
        source: 'repair-vacant',
        amount: 100
      }),
      fixRow(11, 'pU1', {
        source: 'credit',
        amount: 0,
        paid: true,
        payments: [
          { date: '2026-11-03T00:00:00.000Z', amount: 5, type: 'cash' }
        ]
      })
    ];
    // November holds only the foreign sources → all four November rows are missing.
    building('b1', { rows: [...months(8, 9, 10), ...others] });
    const before = clone(rowsOf('b1'));
    await writeMissingOwnerMonths();
    expect(added('b1', before)).toEqual(expected(four(11)));
    expectUntouched('b1', before);
  });

  test('a credit row that the computation produces on the copy is not appended', async () => {
    // A legacy building-wide owner-fixed row holding more payments than the month owes:
    // rebuilding the month leaves the surplus as a `credit` row. It is the copy's, not
    // ours: the stored lump and its payments stay, no credit is written.
    const lump = row({
      term: T(11),
      propertyId: null,
      amount: 40,
      payments: [
        { date: '2026-11-02T00:00:00.000Z', amount: 100, type: 'cash' }
      ]
    });
    building('b1', { rows: [...months(8, 9, 10), lump] });
    const before = clone(rowsOf('b1'));
    await writeMissingOwnerMonths();
    expect(rowsOf('b1').filter((r) => r.source === 'credit')).toEqual([]);
    expectUntouched('b1', before);
    // the vacant rows of November (another group) are still missing and are written
    expect(added('b1', before)).toEqual(expected([four(11)[2], four(11)[3]]));
  });
});

// ── building-wide rows and the source group ──────────────────────────────────
describe('an expense-month stored in any part is left alone, within its source group', () => {
  test('a stored building-wide row (propertyId null) of an expense and month: no per-unit row of that expense and month is appended', async () => {
    const lump = row({ term: T(8), propertyId: null, amount: 40 });
    building('b1', { rows: [lump] });
    const before = clone(rowsOf('b1'));
    await writeMissingOwnerMonths();
    const fixAug = rowsOf('b1').filter(
      (r) => r.expenseId === 'e-fix' && r.term === T(8)
    );
    expect(fixAug).toHaveLength(1);
    expect(fixAug[0]).toEqual(before[0]);
    // the other expense of August, and every other month, are written
    const rows = added('b1', before);
    expect(rows.filter((r) => r.term === T(8))).toEqual(
      expected([four(8)[2], four(8)[3]])
    );
    expect(rows).toHaveLength(2 + 12);
  });

  test('a stored vacant building-wide row holds back both labels of that expense and month (vacant and owner-resident), not the owner-fixed rows', async () => {
    const lump = row({
      expenseId: 'e-vac',
      description: 'ΔΟΚΙΜΗ ΚΕΝΟ',
      term: T(11),
      propertyId: null,
      amount: 30,
      source: 'vacant'
    });
    // pU2 is owner-occupied: the computation labels its share owner-resident.
    building('b1', {
      units: [unit('pU1'), unit('pU2', 'owner_occupied')],
      rows: [...months(8, 9, 10), fixRow(11, 'pU1'), fixRow(11, 'pU2'), lump]
    });
    const before = clone(rowsOf('b1'));
    const summary = await writeMissingOwnerMonths();
    expect(summary).toMatchObject({ saved: 0, rows: 0 });
    expect(rowsOf('b1')).toEqual(before);
  });

  test('a stored owner-fixed row does not hold back the vacant rows of the same expense and month', async () => {
    const both = {
      _id: 'e-both',
      name: 'ΔΟΚΙΜΗ ΔΙΠΛΟ',
      amount: 30,
      ownerAmount: 40,
      trackOwnerExpense: true,
      chargeOwnerWhenVacant: true,
      allocationMethod: 'equal',
      isRecurring: true,
      startTerm: T(11)
    };
    building('b1', {
      expenses: [both],
      rows: [
        row({
          expenseId: 'e-both',
          description: 'ΔΟΚΙΜΗ ΔΙΠΛΟ',
          term: T(11),
          propertyId: 'pU1',
          source: 'owner-fixed'
        })
      ]
    });
    const before = clone(rowsOf('b1'));
    await writeMissingOwnerMonths();
    expect(
      added('b1', before).map((r) => `${r.source}|${r.propertyId}`)
    ).toEqual(['vacant|pU1', 'vacant|pU2']);
  });

  test('a unit flipped vacant → owner-occupied: a month that holds a stored vacant row gets no owner-resident row beside it', async () => {
    building('b1', {
      units: [unit('pU1'), unit('pU2', 'owner_occupied')],
      rows: months(8, 9, 10, 11) // pU2's share is stored with the old label: vacant
    });
    const before = clone(rowsOf('b1'));
    const summary = await writeMissingOwnerMonths();
    expect(summary).toMatchObject({ saved: 0, rows: 0 });
    expect(rowsOf('b1')).toEqual(before);
  });

  test('…and the reverse: a stored owner-resident row, the unit is vacant now → no vacant row beside it', async () => {
    const stored = months(8, 9, 10, 11).map((r) =>
      r.source === 'vacant' && r.propertyId === 'pU2'
        ? { ...r, source: 'owner-resident' }
        : r
    );
    building('b1', { rows: stored });
    const before = clone(rowsOf('b1'));
    const summary = await writeMissingOwnerMonths();
    expect(summary).toMatchObject({ saved: 0, rows: 0 });
    expect(rowsOf('b1')).toEqual(before);
  });

  test('a computed building-wide row with per-unit rows of the same group, expense and month stored: nothing is appended for them', async () => {
    // No unit in the building → the fixed amount cannot be split and the computation
    // falls back to one building-wide row. Per-unit rows of that expense and month are
    // stored for August to October: they cover the lump. November has none: the lump is written.
    building('b1', {
      units: [],
      expenses: [FIX],
      rows: [8, 9, 10].map((m) => fixRow(m, 'pU1'))
    });
    const before = clone(rowsOf('b1'));
    await writeMissingOwnerMonths();
    expect(added('b1', before)).toEqual(
      expected([
        {
          expenseId: 'e-fix',
          term: T(11),
          amount: 40,
          propertyId: null,
          source: 'owner-fixed'
        }
      ])
    );
    expectUntouched('b1', before);
  });

  test('owner-fixed and the vacant group stay independent: a stored owner-fixed row does not stop a missing vacant row of the same expense, unit and month, and the reverse', async () => {
    const both = {
      _id: 'e-both',
      name: 'ΔΟΚΙΜΗ ΔΙΠΛΟ',
      amount: 30,
      ownerAmount: 40,
      trackOwnerExpense: true,
      chargeOwnerWhenVacant: true,
      allocationMethod: 'equal',
      isRecurring: true,
      startTerm: T(11)
    };
    const mk = (source, pid, amount) =>
      row({
        expenseId: 'e-both',
        description: 'ΔΟΚΙΜΗ ΔΙΠΛΟ',
        term: T(11),
        propertyId: pid,
        source,
        amount
      });
    building('b1', {
      expenses: [both],
      rows: [mk('owner-fixed', 'pU1', 20), mk('owner-fixed', 'pU2', 20)]
    });
    building('b2', {
      expenses: [both],
      rows: [mk('vacant', 'pU1', 15), mk('vacant', 'pU2', 15)]
    });
    const before1 = clone(rowsOf('b1'));
    const before2 = clone(rowsOf('b2'));
    await writeMissingOwnerMonths();
    const label = (a) =>
      a.map((r) => `${r.source}|${r.propertyId}|${r.amount}`);
    expect(label(added('b1', before1))).toEqual([
      'vacant|pU1|15',
      'vacant|pU2|15'
    ]);
    expect(label(added('b2', before2))).toEqual([
      'owner-fixed|pU1|20',
      'owner-fixed|pU2|20'
    ]);
  });
});

// ── a second run ─────────────────────────────────────────────────────────────
describe('a second run', () => {
  test('appends nothing and saves no building', async () => {
    building('b1');
    building('b2', { realmId: 'r2', rows: months(8) });
    await writeMissingOwnerMonths();
    const afterFirst = clone([...DB.values()]);
    const savesFirst = CALLS.save.length;
    const second = await writeMissingOwnerMonths();
    expect(second).toEqual({
      buildings: 2,
      saved: 0,
      rows: 0,
      conflicts: 0,
      errors: 0
    });
    expect(CALLS.save).toHaveLength(savesFirst);
    expect([...DB.values()]).toEqual(afterFirst);
  });

  test('a restart (a new process, the gate empty) runs it again and appends nothing', async () => {
    building('b1');
    await runOwnerMonthsOncePerOrgDay();
    const afterFirst = clone([...DB.values()]);
    resetOwnerMonthsGate();
    const again = await runOwnerMonthsOncePerOrgDay();
    expect(again).toMatchObject({ buildings: 1, saved: 0, rows: 0 });
    expect([...DB.values()]).toEqual(afterFirst);
  });
});

// ── one building never stops the others ──────────────────────────────────────
describe('a building never stops the others', () => {
  test('a version conflict on the save: the building is read again, computed again, and the run completes', async () => {
    building('b1');
    HOOKS.beforeSave = (id, n) => {
      if (n !== 1) return;
      // someone else wrote a row of an expense-month we are about to append
      const cur = DB.get(id);
      cur.ownerMonthlyExpenses.push(fixRow(8, 'pU1', { _id: 'theirs' }));
      cur.__v += 1;
    };
    const summary = await writeMissingOwnerMonths();
    expect(summary).toEqual({
      buildings: 1,
      saved: 1,
      rows: 14, // August's fixed rows are held back now: their row stores that expense-month
      conflicts: 1,
      errors: 0
    });
    expect(CALLS.findOne).toEqual(['b1', 'b1']);
    const augFixed = rowsOf('b1').filter(
      (r) => r.term === T(8) && r.source === 'owner-fixed'
    );
    expect(augFixed.map((r) => r._id)).toEqual(['theirs']);
    expect(rowsOf('b1')).toHaveLength(15);
  });

  test('three conflicts in a row: logged with the id, the building is left as it was, the next building still runs', async () => {
    building('b1');
    building('b2', { realmId: 'r2' });
    HOOKS.beforeSave = (id) => {
      if (id === 'b1') DB.get(id).__v += 1;
    };
    const summary = await writeMissingOwnerMonths();
    expect(summary).toEqual({
      buildings: 2,
      saved: 1,
      rows: 16,
      conflicts: 3,
      errors: 0
    });
    expect(CALLS.findOne.filter((x) => x === 'b1')).toHaveLength(3);
    expect(rowsOf('b1')).toEqual([]);
    expect(rowsOf('b2')).toHaveLength(16);
    const logged = LOG.error.join('\n');
    expect(logged).toContain('b1');
    expect(logged).not.toContain('b2');
  });

  test('a building that throws: the next building still runs, errors counts it, the log names the id and no person', async () => {
    building('b1');
    building('b2', { realmId: 'r2' });
    building('b3', { realmId: 'r3' });
    building('b4', { realmId: 'r4' });
    HOOKS.findOneThrows = new Set(['b1']); // the read fails
    HOOKS.toObjectThrows = new Set(['b3']); // the computation fails
    const summary = await writeMissingOwnerMonths();
    expect(summary).toEqual({
      buildings: 4,
      saved: 2,
      rows: 32,
      conflicts: 0,
      errors: 2
    });
    expect(rowsOf('b1')).toEqual([]);
    expect(rowsOf('b2')).toHaveLength(16);
    expect(rowsOf('b3')).toEqual([]);
    expect(rowsOf('b4')).toHaveLength(16);
    const logged = LOG.error.join('\n');
    expect(logged).toContain('b1');
    expect(logged).toContain('b3');
    expect(logged).not.toMatch(/ΟΔΟΣ|ΔΟΚΙΜΗ|999000001/);
  });

  test('a summary is logged: counts only', async () => {
    building('b1');
    const summary = await writeMissingOwnerMonths();
    const line = LOG.info.find((l) => l.includes('buildings='));
    expect(line).toBeTruthy();
    expect(line).toContain(`rows=${summary.rows}`);
    expect(line).not.toMatch(/ΟΔΟΣ|ΔΟΚΙΜΗ/);
  });
});

// ── a building stored without a version ──────────────────────────────────────
describe('a building stored without a version (a restored document)', () => {
  const november = { ...FIX, startTerm: T(11) };

  test('is given a version once, read again and then written once', async () => {
    building('b1', { noVersion: true, expenses: [november] });
    const summary = await writeMissingOwnerMonths();
    expect(summary).toEqual({
      buildings: 1,
      saved: 1,
      rows: 2,
      conflicts: 0,
      errors: 0
    });
    expect(CALLS.versionSet).toEqual(['b1']);
    expect(CALLS.findOne).toEqual(['b1', 'b1']);
    expect(CALLS.save).toEqual(['b1']);
    expect(rowsOf('b1')).toHaveLength(2);
    // a building that has a version is not given one again
    await writeMissingOwnerMonths();
    expect(CALLS.versionSet).toEqual(['b1']);
  });

  test('two writers read it before either saved: the second one fails the version check, reads again and appends nothing', async () => {
    building('b1', { noVersion: true, expenses: [november] });
    HOOKS.beforeSave = (id, n) => {
      if (n !== 1) return;
      // the other process saved first: the same two rows
      const cur = DB.get(id);
      cur.ownerMonthlyExpenses.push(
        fixRow(11, 'pU1', { _id: 'theirs-1' }),
        fixRow(11, 'pU2', { _id: 'theirs-2' })
      );
      cur.__v += 1;
    };
    const summary = await writeMissingOwnerMonths();
    expect(summary).toEqual({
      buildings: 1,
      saved: 0,
      rows: 0,
      conflicts: 1,
      errors: 0
    });
    expect(rowsOf('b1').map((r) => r._id)).toEqual(['theirs-1', 'theirs-2']);
    expect(CALLS.versionSet).toEqual(['b1']);
  });

  test('one that cannot be given a version is not written, is counted under errors and logged by id; the next building still runs', async () => {
    building('b1', { noVersion: true });
    building('b2', { realmId: 'r2' });
    HOOKS.refuseVersion = new Set(['b1']);
    const summary = await writeMissingOwnerMonths();
    expect(summary).toEqual({
      buildings: 2,
      saved: 1,
      rows: 16,
      conflicts: 0,
      errors: 1
    });
    expect(CALLS.save).toEqual(['b2']);
    expect(rowsOf('b1')).toEqual([]);
    expect(rowsOf('b2')).toHaveLength(16);
    expect(LOG.error.join('\n')).toContain('b1');
  });
});

// ── what the log may carry ───────────────────────────────────────────────────
describe("the log never carries an error's message", () => {
  const MARKER = 'MARKER-9X-PRIVATE';
  const validationError = () =>
    Object.assign(
      new Error(
        `Building validation failed: expenses.0.amount: Cast to Number failed for value "${MARKER}" (type string) at path "amount"`
      ),
      {
        name: 'ValidationError',
        errors: {
          'expenses.0.amount': Object.assign(
            new Error(`Cast to Number failed for value "${MARKER}"`),
            { name: 'CastError', value: MARKER }
          )
        }
      }
    );

  test('a save that fails with a validation error naming a value: the value is in no log line, the building counts under errors, the next building is written', async () => {
    building('b1');
    building('b2', { realmId: 'r2' });
    building('b3', { realmId: 'r3' });
    HOOKS.saveFails = {
      b1: validationError(),
      b3: new Error(`boom ${MARKER}`)
    };
    const summary = await writeMissingOwnerMonths();
    expect(summary).toEqual({
      buildings: 3,
      saved: 1,
      rows: 16,
      conflicts: 0,
      errors: 2
    });
    expect(rowsOf('b2')).toHaveLength(16);
    const all = [...LOG.error, ...LOG.warn, ...LOG.info].join('\n');
    expect(all).not.toContain(MARKER);
    // what it does say: the id, the class of the error, the names of the failing paths
    const forB1 = LOG.error.filter((l) => l.includes('b1')).join('\n');
    expect(forB1).toContain('ValidationError');
    expect(forB1).toContain('expenses.0.amount');
    expect(LOG.error.filter((l) => l.includes('b3')).join('\n')).toContain(
      'Error'
    );
  });
});

// ── the clock ────────────────────────────────────────────────────────────────
describe("the organisation's clock decides the current month", () => {
  const lastTerm = () => Math.max(...rowsOf('b1').map((r) => r.term));

  test('at 2026-11-30T22:05:00Z (00:05 on 01/12 in Athens) December is written', async () => {
    useClock('2026-11-30T22:05:00Z');
    building('b1');
    await writeMissingOwnerMonths();
    expect(lastTerm()).toBe(T(12));
    expect(rowsOf('b1')).toHaveLength(20);
  });

  test('at 2026-11-30T21:55:00Z (23:55 on 30/11 in Athens) it is not', async () => {
    useClock('2026-11-30T21:55:00Z');
    building('b1');
    await writeMissingOwnerMonths();
    expect(lastTerm()).toBe(T(11));
  });

  test('at 10:00 on 01/12 in Athens December is written as well', async () => {
    useClock('2026-12-01T08:00:00Z');
    building('b1');
    await writeMissingOwnerMonths();
    expect(lastTerm()).toBe(T(12));
  });
});

// ── when it runs ─────────────────────────────────────────────────────────────
describe('the writer has its own gate: the organisation day', () => {
  test('two runs on the same organisation day run the writer once; the next day runs it again', async () => {
    building('b1');
    expect(await runOwnerMonthsOncePerOrgDay()).toMatchObject({ saved: 1 });
    expect(await runOwnerMonthsOncePerOrgDay()).toBeNull();
    expect(CALLS.list).toBe(1);
    // 23:59 in Athens is still the same day
    useClock('2026-11-28T21:59:00Z');
    expect(await runOwnerMonthsOncePerOrgDay()).toBeNull();
    // 00:01 on the 29th in Athens is the next
    useClock('2026-11-28T22:01:00Z');
    expect(await runOwnerMonthsOncePerOrgDay()).toMatchObject({ saved: 0 });
    expect(CALLS.list).toBe(2);
  });

  test('a run that fails as a whole is not marked: the next tick tries again', async () => {
    building('b1');
    HOOKS.listThrows = true;
    await expect(runOwnerMonthsOncePerOrgDay()).rejects.toThrow();
    HOOKS.listThrows = false;
    expect(await runOwnerMonthsOncePerOrgDay()).toMatchObject({ saved: 1 });
  });

  test('a tick while the previous run is still going does nothing', async () => {
    building('b1');
    let release;
    HOOKS.listGate = new Promise((r) => (release = r));
    const first = runOwnerMonthsOncePerOrgDay(); // held inside its read of the buildings
    // (without the flag this call would queue behind the held read; do not wait for it)
    const second = await Promise.race([
      runOwnerMonthsOncePerOrgDay(),
      new Promise((r) => setTimeout(() => r('still waiting'), 50))
    ]);
    expect(second).toBeNull();
    expect(CALLS.list).toBe(1);
    release();
    expect(await first).toMatchObject({ saved: 1 });
    expect(CALLS.list).toBe(1);
  });

  test('inside the hourly tick: the writer runs on organisation-day changes, runOncePerUtcDay on UTC-day changes, each as before', async () => {
    jest.useRealTimers();
    jest.useFakeTimers({
      now: new Date('2026-11-28T10:00:00Z'),
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'hrtime',
        'performance'
      ]
    });
    building('b1');
    startLeaseExpiryCron();
    // the ticks are fire-and-forget: let their promise chains finish after each step
    const flush = async () => {
      for (let i = 0; i < 100; i++) await Promise.resolve();
    };
    const hours = async (n) => {
      await jest.advanceTimersByTimeAsync(n * 3600 * 1000);
      await flush();
    };

    await jest.advanceTimersByTimeAsync(30 * 1000); // the leading tick, 10:00:30Z
    await flush();
    expect(CALLS.list).toBe(1);
    expect(runNoticeScans).toHaveBeenCalledTimes(1);

    await hours(1); // 11:00:30Z, the hourly tick, same day for both
    expect(CALLS.list).toBe(1);
    expect(runNoticeScans).toHaveBeenCalledTimes(1);

    await hours(11); // 22:00:30Z = 00:00:30 on the 29th in Athens: a new organisation day
    expect(new Date().toISOString().slice(0, 13)).toBe('2026-11-28T22');
    expect(CALLS.list).toBe(2); // the writer ran
    expect(runNoticeScans).toHaveBeenCalledTimes(1); // the UTC day is still the 28th

    await hours(2); // 00:00:30Z on the 29th: a new UTC day, not a new organisation day
    expect(CALLS.list).toBe(2);
    expect(runNoticeScans).toHaveBeenCalledTimes(2);
  });

  test('stopping the cron empties the writer gate, so a started one runs again the same day', async () => {
    jest.useRealTimers();
    jest.useFakeTimers({
      now: new Date('2026-11-28T10:00:00Z'),
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'hrtime',
        'performance'
      ]
    });
    building('b1');
    startLeaseExpiryCron();
    await jest.advanceTimersByTimeAsync(30 * 1000);
    expect(CALLS.list).toBe(1);
    stopLeaseExpiryCron();
    startLeaseExpiryCron();
    await jest.advanceTimersByTimeAsync(30 * 1000);
    expect(CALLS.list).toBe(2);
    expect(rowsOf('b1')).toHaveLength(16); // …and the second run added nothing
  });
});
