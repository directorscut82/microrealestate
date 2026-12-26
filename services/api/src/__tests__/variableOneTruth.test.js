/* eslint-env node, jest */
/**
 * «Κυμαινόμενο ποσό»: the api refuses the shapes that say two things at once (ORDER VARIABLE-1, V2).
 *
 * The switch says that the month's figure comes from a bill or a typed box, and the screens show
 * such an expense as a box to fill in; the rent engine charges its «Ποσό» or its «Σταθερό»
 * figures whatever the switch says. An expense with the switch on AND a «Ποσό» above 0, or with
 * «Σταθερό», or on a one-off, therefore showed one thing and charged another. The api refuses
 * them, in Greek, on create, on update (the stored expense with the patch applied, judged on the
 * values as they will be stored) and on the building-create path; nothing is stored. What is
 * charged for an expense already stored is NOT changed (the engine does not read the switch).
 *
 * On the real managers, the real engine and the real Building model; the database stood in for.
 * Synthetic data only, round amounts.
 */
import { jest } from '@jest/globals';
const DEC = 2026120100;
const REALM = 'r1';
const state = { buildings: [] };
let TENANTS = [];
let Building;
let bm;
let BL;

const SENTENCE = {
  amount:
    'Μια δαπάνη με κυμαινόμενο ποσό δεν έχει σταθερό «Ποσό». Αφήστε το «Ποσό» 0 ή απενεργοποιήστε το «Κυμαινόμενο ποσό».',
  fixed: 'Η μέθοδος «Σταθερό» δεν συνδυάζεται με «Κυμαινόμενο ποσό».',
  oneOff: 'Μια μη επαναλαμβανόμενη δαπάνη δεν μπορεί να έχει κυμαινόμενο ποσό.'
};

const plainOf = (v) =>
  v && typeof v.toObject === 'function' ? v.toObject() : v;
const query = (get) => {
  const p = Promise.resolve().then(get);
  p.lean = async () => plainOf(get());
  p.select = () => query(get);
  return p;
};
const tenantsFor = (q) => {
  const want = q?.['properties.propertyId'];
  const set = want?.$in
    ? new Set(want.$in.map(String))
    : want
      ? new Set([String(want)])
      : null;
  return TENANTS.filter(
    (t) => !set || t.properties.some((p) => set.has(String(p.propertyId)))
  );
};

beforeAll(async () => {
  ({ default: Building } = await import(
    '../../../common/dist/collections/building.js'
  ));
  class ServiceError extends Error {
    constructor(message, status) {
      super(message);
      this.status = status;
      this.statusCode = status;
    }
  }
  const OwnerStatement = await import(
    '../../../common/src/utils/ownerstatement.ts'
  );
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Building: Object.assign(function () {}, {
        findOne: () => query(() => state.buildings[0] || null),
        find: () => query(() => state.buildings)
      }),
      Property: {
        find: () => query(() => []),
        findOne: () => query(() => ({ _id: P[0], name: 'ΔΟΚΙΜΗ Δ1' }))
      },
      Tenant: {
        find: (q) => query(() => tenantsFor(q)),
        findOne: () => query(() => null)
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
  bm = await import('../managers/buildingmanager.js');
  BL = await import('../businesslogic/index.js');
});

beforeEach(() => {
  state.buildings = [];
  TENANTS = [];
});
afterEach(() => jest.useRealTimers());

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const sum = (xs) => r2(xs.reduce((s, x) => s + (Number(x) || 0), 0));
const P = [
  'aaaaaaaaaaaaaaaaaaaad001',
  'aaaaaaaaaaaaaaaaaaaad002',
  'aaaaaaaaaaaaaaaaaaaad003'
];
const EXP = 'aaaaaaaaaaaaaaaaaaaae001';
const tenantOn = (k) => ({
  _id: `aaaaaaaaaaaaaaaaaaaaf00${k}`,
  name: `ΔΟΚΙΜΗ ${['ΑΛΦΑ', 'ΒΗΤΑ'][k]}`,
  beginDate: new Date('2026-09-01'),
  endDate: new Date('2027-08-31'),
  properties: [{ propertyId: P[k] }]
});

// Three flats of 400 / 350 / 250 ‰: the first two rented, the third empty, its owner pays.
function building(expenses) {
  const doc = new Building({
    _id: 'aaaaaaaaaaaaaaaaaaaab001',
    realmId: REALM,
    name: 'ΟΔΟΣ ΑΛΦΑ 7',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 7', city: 'ΑΘΗΝΑ', zipCode: '10001' },
    units: [400, 350, 250].map((th, i) => ({
      atakNumber: `99970000${i}`,
      unitLabel: `Δ${i + 1}`,
      propertyId: P[i],
      isManaged: true,
      occupancyType: i === 2 ? 'vacant' : 'rented',
      surface: 50,
      floor: i + 1,
      generalThousandths: th,
      owners: [
        {
          type: 'external',
          name: `ΔΟΚΙΜΗ ΙΔΙΟΚΤΗΤΗΣ ${i + 1}`,
          taxId: `99900007${i}`,
          percentage: 100
        }
      ],
      monthlyCharges: []
    })),
    expenses,
    ownerMonthlyExpenses: []
  });
  doc.save = async () => doc;
  state.buildings = [doc];
  TENANTS = [tenantOn(0), tenantOn(1)];
  return doc;
}
// «Σταθερό» figures of 30 / 20 / 10 per flat
const FIGURES = P.map((p, i) => ({ propertyId: p, value: [30, 20, 10][i] }));
const expense = (extra = {}) => ({
  _id: EXP,
  name: 'Λοιπά',
  type: 'other',
  amount: 100,
  allocationMethod: 'equal',
  isRecurring: true,
  startTerm: DEC,
  chargeOwnerWhenVacant: true,
  ...extra
});
// the rent engine: what each tenant's rent of `term` holds for the expense
const rentLines = (doc, term = DEC) =>
  [0, 1].map((k) =>
    sum(
      BL.computeRent(
        {
          begin: new Date('2026-09-01'),
          end: new Date('2027-08-31'),
          frequency: 'months',
          properties: [
            {
              propertyId: P[k],
              rent: 500,
              expenses: [],
              entryDate: new Date('2026-09-01'),
              exitDate: new Date('2027-08-31'),
              property: { name: `ΔΟΚΙΜΗ Δ${k + 1}` }
            }
          ],
          buildings: [doc.toObject()],
          rents: []
        },
        `01/${String(Math.floor((term % 1000000) / 10000)).padStart(2, '0')}/${Math.floor(term / 1000000)} 00:00`,
        null
      )
        .buildingCharges.filter(
          (l) => String(l.expenseId) === EXP && !l.forTerm
        )
        .map((l) => l.amount)
    )
  );
// ── V2 ─────────────────────────────────────────────────────────────────────────
const SENTINEL = 'REACHED_THE_DATABASE';
const REACHED_SET = 'REACHED_EXPENSE_SET';
/** 'ACCEPTED' | {status, el, message} */
const outcomeOf = async (handler, body, params) => {
  try {
    await handler({ realm: { _id: REALM }, params, body }, { json: () => {} });
    return 'RESOLVED-WITHOUT-TOUCHING-THE-DB';
  } catch (e) {
    if (e?.message === SENTINEL || e?.message === REACHED_SET)
      return 'ACCEPTED';
    return { status: e.statusCode, el: e.el === true, message: e.message };
  }
};
const refused = (which) => ({
  status: 422,
  el: true,
  message: SENTENCE[which]
});

const NEW = {
  name: 'ΔΟΚΙΜΗ ΔΑΠΑΝΗ',
  type: 'other',
  allocationMethod: 'equal',
  amount: 100,
  ownerAmount: 0,
  isRecurring: true,
  startTerm: DEC
};
const add = async (patch) => {
  const { Collections } = await import('@microrealestate/common');
  const saved = Collections.Building.findOne;
  Collections.Building.findOne = () => {
    throw new Error(SENTINEL);
  };
  try {
    return await outcomeOf(bm.addExpense, { ...NEW, ...patch }, { id: 'b1' });
  } finally {
    Collections.Building.findOne = saved;
  }
};
// a building as the database holds it, with one stored expense; the save stops at `set`
const patch = async (body, stored) => {
  const { Collections } = await import('@microrealestate/common');
  const exp = {
    _id: EXP,
    ...NEW,
    ...stored,
    set: () => {
      throw new Error(REACHED_SET);
    }
  };
  const expenses = [exp];
  expenses.id = (id) => (String(id) === EXP ? exp : null);
  const previous = Collections.Building.findOne;
  Collections.Building.findOne = async () => ({
    _id: 'b1',
    units: P.map((p, i) => ({
      propertyId: p,
      generalThousandths: [400, 350, 250][i]
    })),
    expenses
  });
  try {
    return await outcomeOf(bm.updateExpense, body, {
      id: 'b1',
      expenseId: EXP
    });
  } finally {
    Collections.Building.findOne = previous;
  }
};
const VARIABLE = { isVariable: true, amount: 0 };

describe('V2 — the api refuses the three contradictions, in Greek, nothing stored', () => {
  it('create: the switch on with an amount above 0 (a)', async () => {
    expect(await add({ isVariable: true, amount: 100 })).toEqual(
      refused('amount')
    );
    expect(await add({ isVariable: true, amount: '0.01' })).toEqual(
      refused('amount')
    );
  });
  it('create: the switch on with «Σταθερό» (b)', async () => {
    expect(
      await add({
        ...VARIABLE,
        allocationMethod: 'fixed',
        customAllocations: FIGURES
      })
    ).toEqual(refused('fixed'));
  });
  it('create: the switch on on a one-off (c)', async () => {
    expect(await add({ ...VARIABLE, isRecurring: false })).toEqual(
      refused('oneOff')
    );
    // the legacy spelling `recurring` is read as the form's
    expect(
      await add({ ...VARIABLE, isRecurring: undefined, recurring: false })
    ).toEqual(refused('oneOff'));
  });
  it('update, the whole body: the switch on with an amount (a)', async () => {
    expect(await patch({ ...NEW, isVariable: true, amount: 100 }, {})).toEqual(
      refused('amount')
    );
  });
  it('update, `{isVariable: true}` alone on an expense with an amount (a)', async () => {
    expect(await patch({ isVariable: true }, { amount: 50 })).toEqual(
      refused('amount')
    );
  });
  it('update, `{amount: 50}` alone on a variable expense (a)', async () => {
    expect(await patch({ amount: 50 }, VARIABLE)).toEqual(refused('amount'));
  });
  it('update, a variable expense made «Σταθερό» (b)', async () => {
    expect(
      await patch(
        { allocationMethod: 'fixed', customAllocations: FIGURES },
        VARIABLE
      )
    ).toEqual(refused('fixed'));
    expect(
      await patch(
        { isVariable: true },
        {
          amount: 0,
          allocationMethod: 'fixed',
          customAllocations: FIGURES
        }
      )
    ).toEqual(refused('fixed'));
  });
  it('update, a variable expense made one-off (c)', async () => {
    expect(
      await patch({ isRecurring: false, startTerm: DEC }, VARIABLE)
    ).toEqual(refused('oneOff'));
    expect(
      await patch({ isVariable: true }, { amount: 0, isRecurring: false })
    ).toEqual(refused('oneOff'));
  });
  it('a refused update does not take the building’s version: the corrected retry is not a 409', async () => {
    const { Collections } = await import('@microrealestate/common');
    const claims = [];
    const previous = Collections.Building.findOneAndUpdate;
    Collections.Building.findOneAndUpdate = async (filter) => {
      claims.push(filter.__v);
      return {};
    };
    try {
      expect(
        await patch(
          { ...NEW, isVariable: true, amount: 100, __v: 7 },
          { isVariable: true, amount: 100 }
        )
      ).toEqual(refused('amount'));
      expect(claims).toEqual([]);
      expect(
        await patch(
          { ...NEW, isVariable: true, amount: 0, __v: 7 },
          { isVariable: true, amount: 100 }
        )
      ).toBe('ACCEPTED');
      expect(claims).toEqual([7]);
    } finally {
      Collections.Building.findOneAndUpdate = previous;
    }
  });

  it('the building-create path refuses them too', async () => {
    const body = (e) => ({
      name: 'ΔΟΚΙΜΗ ΚΤΙΡΙΟ',
      atakPrefix: '999000',
      address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΑΘΗΝΑ', zipCode: '10001' },
      expenses: [{ ...NEW, ...e }]
    });
    const { Collections } = await import('@microrealestate/common');
    const previous = Collections.Building.findOne;
    Collections.Building.findOne = () => {
      throw new Error(SENTINEL);
    };
    try {
      expect(await outcomeOf(bm.add, body({ isVariable: true }), {})).toEqual(
        refused('amount')
      );
      expect(
        await outcomeOf(
          bm.add,
          body({
            ...VARIABLE,
            allocationMethod: 'fixed',
            customAllocations: FIGURES
          }),
          {}
        )
      ).toEqual(refused('fixed'));
      expect(
        await outcomeOf(bm.add, body({ ...VARIABLE, isRecurring: false }), {})
      ).toEqual(refused('oneOff'));
      expect(await outcomeOf(bm.add, body(VARIABLE), {})).toBe('ACCEPTED');
    } finally {
      Collections.Building.findOne = previous;
    }
  });

  it('every shape the form sends today in a normal flow is still accepted', async () => {
    const creates = [
      ['a standing 100 €, switch off', { isVariable: false }],
      ['a κυμαινόμενο at 0 €', VARIABLE],
      ['an old client that sends no flag', {}],
      ['an unfinished expense, off at 0', { isVariable: false, amount: 0 }],
      [
        '«Σταθερό» with the switch off',
        {
          isVariable: false,
          amount: 0,
          allocationMethod: 'fixed',
          customAllocations: FIGURES
        }
      ],
      [
        'a one-off of 100 € (the form sends the switch off)',
        { isVariable: false, isRecurring: false }
      ],
      [
        'the bill card’s prefill: switch on at 0 €, one flat',
        {
          ...VARIABLE,
          type: 'electricity_private',
          allocationMethod: 'single_unit',
          customAllocations: [{ propertyId: P[0], value: 0 }],
          chargeOwnerWhenVacant: true,
          billingId: '999935585'
        }
      ]
    ];
    for (const [label, body] of creates) {
      expect({ label, got: await add(body) }).toEqual({
        label,
        got: 'ACCEPTED'
      });
    }
    const updates = [
      [
        'a standing expense edited',
        { name: 'ΔΟΚΙΜΗ 2', amount: 120 },
        { isVariable: false }
      ],
      [
        'the switch turned on (the form empties «Ποσό»)',
        { ...NEW, ...VARIABLE },
        { isVariable: false }
      ],
      [
        'the switch turned off and an amount typed',
        { ...NEW, isVariable: false, amount: 90 },
        VARIABLE
      ],
      ['a variable expense renamed', { name: 'ΔΟΚΙΜΗ 3' }, VARIABLE],
      [
        'a variable expense made one-off with the switch off',
        { isVariable: false, isRecurring: false, amount: 50, startTerm: DEC },
        VARIABLE
      ],
      [
        'a legacy row saved untouched',
        { ...NEW, isVariable: false },
        { isVariable: undefined }
      ],
      [
        'a legacy κυμαινόμενο saved untouched',
        { ...NEW, amount: 0, isVariable: true },
        { amount: 0, isVariable: undefined }
      ]
    ];
    for (const [label, body, stored] of updates) {
      expect({ label, got: await patch(body, stored) }).toEqual({
        label,
        got: 'ACCEPTED'
      });
    }
  });
});

// ── must-hold 3 ────────────────────────────────────────────────────────────────
describe('must-hold 3 — a stored switch-on expense with 100 €', () => {
  const FLAG_ON_100 = { isVariable: true, amount: 100 };
  it('the edit form saved untouched is refused by V2a; saved with «Ποσό» 0 it goes through', async () => {
    expect(await patch({ ...NEW, ...FLAG_ON_100 }, FLAG_ON_100)).toEqual(
      refused('amount')
    );
    expect(
      await patch({ ...NEW, ...FLAG_ON_100, amount: 0 }, FLAG_ON_100)
    ).toBe('ACCEPTED');
  });
});

// ── the values as they will be stored (review of 26/12, point 7) ─────────────────
describe('V2 judges the values as they will be stored', () => {
  it('a partial `{isRecurring: false}` on a variable expense: the Greek refusal, not the start-month error', async () => {
    expect(await patch({ isRecurring: false }, VARIABLE)).toEqual(
      refused('oneOff')
    );
  });
  it('`isRecurring` that is not true or false is refused, so a text «false» cannot slip a one-off in', async () => {
    const notBoolean = {
      status: 422,
      el: false,
      message: 'isRecurring must be true or false'
    };
    for (const v of ['false', 'true', '0', '1', 0, 1, null]) {
      expect({
        v,
        got: await patch({ isRecurring: v, startTerm: DEC }, VARIABLE)
      }).toEqual({
        v,
        got: notBoolean
      });
      expect({ v, got: await add({ ...VARIABLE, isRecurring: v }) }).toEqual({
        v,
        got: notBoolean
      });
    }
    const { Collections } = await import('@microrealestate/common');
    const previous = Collections.Building.findOne;
    Collections.Building.findOne = () => {
      throw new Error(SENTINEL);
    };
    try {
      expect(
        await outcomeOf(
          bm.add,
          {
            name: 'ΔΟΚΙΜΗ ΚΤΙΡΙΟ',
            atakPrefix: '999000',
            address: {
              street1: 'ΟΔΟΣ ΑΛΦΑ 1',
              city: 'ΑΘΗΝΑ',
              zipCode: '10001'
            },
            expenses: [{ ...NEW, ...VARIABLE, isRecurring: 'false' }]
          },
          {}
        )
      ).toEqual({
        ...notBoolean,
        message: 'expenses[].isRecurring must be true or false'
      });
    } finally {
      Collections.Building.findOne = previous;
    }
  });
  it('`isVariable` that is not true or false was already refused, on update too', async () => {
    expect(await patch({ isVariable: 'true' }, { amount: 50 })).toEqual({
      status: 422,
      el: false,
      message: 'isVariable must be true or false'
    });
  });
});

// ── what is charged does not read the switch (R5) ────────────────────────────────
describe('what is charged is unchanged for a stored expense', () => {
  it('a one-off of 100: 33,33 on each tenant’s month whether the switch says on or off', () => {
    for (const isVariable of [true, false, undefined]) {
      const doc = building([expense({ isVariable, isRecurring: false })]);
      expect({ isVariable, rents: rentLines(doc) }).toEqual({
        isVariable,
        rents: [33.33, 33.33]
      });
    }
  });
  it('the switch on with a «Ποσό» of 100, made in the database: still 33,33 a month, as before', () => {
    const doc = building([expense({ isVariable: true })]);
    expect(rentLines(doc)).toEqual([33.33, 33.33]);
  });
});
