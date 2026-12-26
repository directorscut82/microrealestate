/* eslint-env node, jest */
/**
 * KNOWN — a bill finds the expense its supply number was recorded on before (order KNOWN,
 * 26/12/2026).
 *
 * A bill whose numbers no expense carries arrives unmatched: the landlord picks the building
 * and an existing expense by hand and records it. Nothing remembered the number, so the next
 * bill of that supply asked again, every month. Now, ONLY where today's answer is «none»
 * (every key, every tier: expense, shared meter, flat), the matcher asks which expense of
 * this organisation holds a RECORDED bill carrying one of the bill's numbers:
 *   K1  every such bill sits under one and the same expense, and it exists and is live
 *       (as `findExpenseMatch` understands live) → that expense is the match;
 *   K2  anything else (two expenses, an ended one beside a live one, a gone one, a bill
 *       with no expense) → none, as today;
 *   K3  a bill that matches or is ambiguous today answers exactly as today;
 *   K4  nothing is written onto the expense: without the earlier bill, none again;
 *   K5  the window (`parseBills`) and the bot (`_findMatch`) give the same answer.
 * The real matcher and scanner run on an in-memory organisation; mongo's own behaviour
 * (distinct, $in by type) is reproduced as far as the matcher uses it.
 * Synthetic data only: the 9990000xx band, invented names, round amounts.
 */
import { jest } from '@jest/globals';

const R1 = 'r1';
const R2 = 'r2';

// ── the organisation's documents ─────────────────────────────────────────────────────
const db = {
  buildings: [],
  bills: [],
  items: [],
  reads: { distinct: 0, find: 0 },
  // every read the bell's list makes, by collection (R2's cost)
  all: { items: 0, distinct: 0, billFind: 0, billFindOne: 0, buildings: 0 },
  // the confirm's building lookup finds nothing: a confirm that passed the bell's own
  // checks stops there, refused by confirmBills as «the building is gone»
  buildingGone: false
};

const clone = (v) => structuredClone(v);
const query = (value) => ({ lean: async () => clone(value) });
// mongo's equality as the matcher meets it: a string never equals a number
const same = (a, b) => a === b || (a == null && b === null);
const holds = (doc, q) =>
  Object.entries(q).every(([k, v]) => {
    if (v && typeof v === 'object' && Array.isArray(v.$in)) {
      return v.$in.some((x) => same(doc[k], x));
    }
    if (k === 'term') return Number(doc[k]) === Number(v);
    return same(doc[k], v);
  });

const Bill = {
  // mongo's distinct: one entry per distinct value; a document without the field adds none
  distinct: async (field, q) => {
    db.reads.distinct += 1;
    db.all.distinct += 1;
    const out = [];
    for (const b of db.bills) {
      if (!holds(b, q) || b[field] === undefined) continue;
      if (!out.some((x) => same(x, b[field]))) out.push(b[field]);
    }
    return out;
  },
  find: (q) => {
    db.reads.find += 1;
    db.all.billFind += 1;
    return query(db.bills.filter((b) => holds(b, q)));
  },
  findOne: (q) => {
    db.all.billFindOne += 1;
    return query(db.bills.find((b) => holds(b, q)) || null);
  }
};
const pendingOf = (q) =>
  db.items.filter(
    (i) =>
      i.realmId === q.realmId &&
      (!q.status ||
        (Array.isArray(q.status.$in) ? q.status.$in.includes(i.status) : i.status === q.status))
  );

// the real library, its collections replaced (the bell's manager imports much of it)
const real = await import('@microrealestate/common');
jest.unstable_mockModule('@microrealestate/common', () => ({
  ...real,
  Collections: {
    Building: {
      find: (q) => {
        db.all.buildings += 1;
        return query(db.buildings.filter((b) => b.realmId === q.realmId));
      },
      findOne: (q) =>
        query(
          (!db.buildingGone &&
            db.buildings.find(
              (b) => b.realmId === q.realmId && String(b._id) === String(q._id)
            )) ||
            null
        )
    },
    Bill,
    // a dismissed item of the bell is not a recorded bill: whatever it holds, it is never read
    InboxItem: {
      find: (q) => ({
        sort: () => {
          db.all.items += 1;
          return query(pendingOf(q));
        }
      }),
      findOne: (q) =>
        query(pendingOf(q).find((i) => String(i._id) === String(q._id)) || null),
      exists: async () => null,
      updateOne: async () => ({ matchedCount: 1 })
    },
    Realm: { find: () => query([]), findOne: () => query(null) },
    TelegramOffset: {},
    Property: { find: () => query([]) },
    Tenant: { find: () => query([]) }
  },
  logger: { info() {}, warn() {}, error() {}, debug() {} },
  ServiceError: class ServiceError extends Error {
    constructor(message, statusCode) {
      super(message);
      this.statusCode = statusCode;
    }
  },
  Crypto: { encrypt: (v) => v, decrypt: (v) => v },
  Service: {
    getInstance: () => ({
      envConfig: { getValues: () => ({}) },
      createServiceToken: async () => 't'
    })
  },
  Middlewares: {},
  OwnerStatement: { LOIPOI_LABEL: 'ΛΟΙΠΟΙ' },
  BuildingProjection: {},
  ShareBasis: {},
  BillTerm: {
    billTermFitsExpense: () => ({ fits: true }),
    billTermIsOutsideExpense: () => false,
    computeChargeTerm: (b) => {
      const d = new Date(b?.issueDate || b?.periodEnd);
      return d.getUTCFullYear() * 1000000 + (d.getUTCMonth() + 1) * 10000 + 100;
    }
  }
}));

let parsed; // what the reader gives for the next file
jest.unstable_mockModule('../managers/billparser/index.js', () => ({
  parseBillPdf: async () => parsed,
  paymentCodeOf: async () => ({}),
  looksLikeFullBillText: () => false,
  generateIrisQr: async () => undefined,
  generatePaymentBarcode: async () => undefined,
  normalizeBillingId: (v) => String(v).replace(/[\s\-.]/g, '')
}));

let bm;
let inbox;
let botMatch;
let findRecordedCopy;
beforeAll(async () => {
  bm = await import('../managers/billmanager.js');
  inbox = await import('../managers/inboxmanager.js');
  const scanner = await import('../jobs/telegramInboxScanner.js');
  botMatch = scanner._defaultDeps().findMatch;
  findRecordedCopy = scanner._defaultDeps().findRecordedCopy;
});

// ── fixtures ─────────────────────────────────────────────────────────────────────────
const oid = (n) => `b00000000000000000000${String(n).padStart(3, '0')}`;
const eid = (n) => `e00000000000000000000${String(n).padStart(3, '0')}`;
const expense = (n, more = {}) => ({
  _id: eid(n),
  name: `ΔΟΚΙΜΗ Δαπάνη ${n}`,
  type: 'electricity_common',
  startTerm: 2026010100,
  ...more
});
const building = (n, more = {}) => ({
  _id: oid(n),
  realmId: R1,
  name: `ΟΔΟΣ ΑΛΦΑ ${n}`,
  expenses: [],
  units: [],
  sharedMeters: [],
  ...more
});
let billSeq = 0;
/** A recorded bill, stored as the confirm stores it (or raw, for the shapes the model hides). */
const recorded = (billingId, b, e, more = {}) => {
  const doc = {
    _id: `a${String(++billSeq).padStart(23, '0')}`,
    realmId: R1,
    buildingId: b,
    expenseId: e,
    provider: 'deh',
    billingId,
    totalAmount: 100,
    term: 2026110100,
    chargedAmount: 100,
    ...more
  };
  for (const [k, v] of Object.entries(doc)) if (v === undefined) delete doc[k];
  db.bills.push(doc);
  return doc;
};

/** The table's organisation: one row of today's answers per tier and key. */
function tableOrganisation() {
  db.buildings = [
    building(1, {
      expenses: [
        expense(1, { billingId: '999912001' }), // exact
        expense(2, { billingId: '999912002' }), // the body of a printed «…-016»
        expense(31, { billingId: '999912003' }), // two expenses, one number
        expense(32, { billingId: '999912003' }),
        expense(41, { billingId: '999912004016' }), // two expenses, one body
        expense(42, { billingId: '999912004017' }),
        expense(9, { billingId: '99900121099001' }), // a ΕΥΔΑΠ account (an alternate)
        expense(11, { billingId: '999912011', endTerm: 2026100100 }), // ended
        expense(99) // the expense the landlord chose by hand: carries no number
      ],
      units: [
        {
          _id: 'u7',
          propertyId: 'p7',
          name: 'Δ7',
          electricitySupplyNumber: '999912007'
        },
        {
          _id: 'u81',
          propertyId: 'p81',
          name: 'Δ81',
          electricitySupplyNumber: '999912008'
        },
        {
          _id: 'u82',
          propertyId: 'p82',
          name: 'Δ82',
          electricitySupplyNumber: '999912008'
        }
      ],
      sharedMeters: [
        { provider: 'deh', supplyNumber: '999912005', label: 'Κλιμακοστάσιο' }
      ]
    }),
    building(2, {
      sharedMeters: [{ provider: 'deh', supplyNumber: '999912006' }]
    }),
    building(3, {
      sharedMeters: [{ provider: 'deh', supplyNumber: '999912006' }]
    })
  ];
}

// [row, the bill's keys (primary first)]
const ROWS = [
  ['expense, exact number', ['999912001']],
  ['expense, by the body', ['999912002016']],
  ['expense, by a ΕΥΔΑΠ alternate', ['A99E12199', '99900121099001']],
  ['two expenses, one number', ['999912003']],
  ['two expenses, one body', ['999912004']],
  ['shared meter', ['999912005']],
  ['two shared meters', ['999912006']],
  ['a flat', ['999912007016']],
  ['two flats', ['999912008']],
  ['an ended expense only', ['999912011']],
  ['nothing carries it', ['999912010016']],
  [
    'a ΕΥΔΑΠ bill nothing carries',
    ['A99E12110', '99900121010001', '9990121-10']
  ]
];

const providerOf = (row) => (/ΕΥΔΑΠ/.test(row) ? 'eydap' : 'deh');

/** Today's answer, in one word: what the card is told. */
function answerOf(res) {
  if (res.expenseHit)
    return `match ${String(res.expenseHit.expense._id).slice(-3)}`;
  if (res.expenseStatus === 'ambiguous') return 'ambiguous expense';
  if (res.sharedHit)
    return `shared ${String(res.sharedHit.buildingId).slice(-3)}`;
  if (res.sharedStatus === 'ambiguous') return 'ambiguous shared';
  if (res.unitHit) return `flat ${res.unitHit.propertyId}`;
  if (res.unitStatus === 'ambiguous') return 'ambiguous flat';
  return 'none';
}
/** The bot's answer, in the same words. */
function botAnswerOf(hit) {
  if (!hit) return 'none';
  if (hit.ambiguous === 'expense') return 'ambiguous expense';
  if (hit.ambiguous === 'sharedMeter') return 'ambiguous shared';
  if (hit.ambiguous === 'unit') return 'ambiguous flat';
  if (hit.expenseId) return `match ${String(hit.expenseId).slice(-3)}`;
  if (hit.sharedProvider) return `shared ${String(hit.buildingId).slice(-3)}`;
  if (hit.unitPropertyId) return `flat ${hit.unitPropertyId}`;
  return 'none';
}

// today's answers on `nas` (the table without any recorded bill gives these, on both codes)
const TODAY = {
  'expense, exact number': 'match 001',
  'expense, by the body': 'match 002',
  'expense, by a ΕΥΔΑΠ alternate': 'match 009',
  'two expenses, one number': 'ambiguous expense',
  'two expenses, one body': 'ambiguous expense',
  'shared meter': 'shared 001',
  'two shared meters': 'ambiguous shared',
  'a flat': 'flat p7',
  'two flats': 'ambiguous flat',
  'an ended expense only': 'none',
  'nothing carries it': 'none',
  'a ΕΥΔΑΠ bill nothing carries': 'none'
};

beforeEach(() => {
  db.buildings = [];
  db.bills = [];
  db.items = [];
  db.reads = { distinct: 0, find: 0 };
  db.buildingGone = false;
});

describe('K3 — the table of answers: identical to today except «none with a known bill»', () => {
  it.each(ROWS)(
    '%s, no recorded bill: today’s answer, both doors',
    async (row, keys) => {
      tableOrganisation();
      const res = await bm.resolveBillTarget(R1, keys, providerOf(row));
      expect(answerOf(res)).toBe(TODAY[row]);
      expect(botAnswerOf(await botMatch(R1, keys[0], keys.slice(1), providerOf(row)))).toBe(
        TODAY[row]
      );
    }
  );

  it.each(ROWS)(
    '%s, a bill of each of its numbers recorded under expense 099: only «none» moves',
    async (row, keys) => {
      tableOrganisation();
      for (const k of keys) recorded(k, oid(1), eid(99), { provider: providerOf(row) });
      const expected = TODAY[row] === 'none' ? 'match 099' : TODAY[row];
      const res = await bm.resolveBillTarget(R1, keys, providerOf(row));
      expect(answerOf(res)).toBe(expected);
      expect(botAnswerOf(await botMatch(R1, keys[0], keys.slice(1), providerOf(row)))).toBe(
        expected
      );
    }
  );

  it('the new step is not even asked where today’s answer is not «none»', async () => {
    tableOrganisation();
    for (const [, keys] of ROWS)
      for (const k of keys) recorded(k, oid(1), eid(99));
    for (const [row, keys] of ROWS) {
      if (TODAY[row] === 'none') continue;
      db.reads.distinct = 0;
      await bm.resolveBillTarget(R1, keys, providerOf(row));
      expect([row, db.reads.distinct]).toEqual([row, 0]);
    }
  });
});

describe('K1/K2 — one live expense holds every recorded bill of the number, or none', () => {
  const N = '999913001';
  const setUp = () => {
    db.buildings = [
      building(1, {
        expenses: [
          expense(1), // Y
          expense(2), // Z
          expense(3, { endTerm: 2026100100 }) // X, ended
        ]
      }),
      building(2, { expenses: [expense(21)] })
    ];
  };
  const ask = async (keys = [`${N}016`]) =>
    answerOf(await bm.resolveBillTarget(R1, keys, 'deh'));

  it('one bill under Y → Y, and the card is told as any match is', async () => {
    setUp();
    recorded(N, oid(1), eid(1));
    const res = await bm.resolveBillTarget(R1, [`${N}016`], 'deh');
    expect(res).toMatchObject({
      expenseStatus: 'match',
      matchedKey: `${N}016`
    });
    expect(String(res.expenseHit.building._id)).toBe(oid(1));
    expect(String(res.expenseHit.expense._id)).toBe(eid(1));
  });

  it('a bill recorded WITHOUT charge counts (the choice of expense is the same)', async () => {
    setUp();
    recorded(N, oid(1), eid(1), { chargedAmount: 0 });
    expect(await ask()).toBe('match 001');
  });

  it('several bills, all under Y → Y', async () => {
    setUp();
    recorded(N, oid(1), eid(1));
    recorded(`${N}016`, oid(1), eid(1), { term: 2026100100 });
    recorded(`9 ${N.slice(1)}-016`, oid(1), eid(1), { term: 2026090100 });
    expect(await ask()).toBe('match 001');
  });

  it('under Y and under Z, both live → none', async () => {
    setUp();
    recorded(N, oid(1), eid(1));
    recorded(N, oid(1), eid(2));
    expect(await ask()).toBe('none');
  });

  it('under Y and under an expense of another building → none', async () => {
    setUp();
    recorded(N, oid(1), eid(1));
    recorded(N, oid(2), eid(21));
    expect(await ask()).toBe('none');
  });

  it('one bill under an expense of another building of the organisation → that expense', async () => {
    setUp();
    recorded(N, oid(2), eid(21));
    expect(await ask()).toBe('match 021');
  });

  it('under Y by the exact number and under Z by the body only → none (both count)', async () => {
    setUp();
    recorded(`${N}016`, oid(1), eid(1));
    recorded(N, oid(1), eid(2));
    expect(await ask()).toBe('none');
  });

  it('under the ended X only → none', async () => {
    setUp();
    recorded(N, oid(1), eid(3));
    expect(await ask()).toBe('none');
  });

  it('under the ended X and the live Y → none (X still holds the number)', async () => {
    setUp();
    recorded(N, oid(1), eid(3), { term: 2026080100 });
    recorded(N, oid(1), eid(1));
    expect(await ask()).toBe('none');
  });

  it('under an expense that is gone → none; and beside Y → none', async () => {
    setUp();
    recorded(N, oid(1), eid(77));
    expect(await ask()).toBe('none');
    recorded(N, oid(1), eid(1));
    expect(await ask()).toBe('none');
  });

  it('under a building that is gone → none; and beside Y → none', async () => {
    setUp();
    recorded(N, oid(8), eid(1));
    expect(await ask()).toBe('none');
    recorded(N, oid(1), eid(1));
    expect(await ask()).toBe('none');
  });

  it.each([
    ['absent', undefined],
    ['null', null],
    ["''", '']
  ])(
    'a stored bill with its expense id %s → none; beside Y → none',
    async (_, e) => {
      setUp();
      recorded(N, oid(1), e);
      expect(await ask()).toBe('none');
      recorded(N, oid(1), eid(1));
      expect(await ask()).toBe('none');
    }
  );

  it('an expense id spelled in capitals is the same expense', async () => {
    setUp();
    recorded(N, oid(1), eid(1));
    recorded(N, oid(1).toUpperCase(), eid(1).toUpperCase());
    expect(await ask()).toBe('match 001');
  });
});

describe('the stored number, as the model hides it (stored raw)', () => {
  const N = '999914001';
  const setUp = () => {
    db.buildings = [building(1, { expenses: [expense(1), expense(2)] })];
  };
  const ask = async (keys) => answerOf(await bm.resolveBillTarget(R1, keys, 'deh'));

  it.each([
    ['null', null],
    ["''", ''],
    ['absent', undefined],
    ['spaces only', '   ']
  ])(
    'a stored number %s is no number: none, and beside Y it is not a second holder',
    async (_, v) => {
      setUp();
      recorded(v, oid(1), eid(2));
      expect(await ask([N])).toBe('none');
      recorded(N, oid(1), eid(1));
      expect(await ask([N])).toBe('match 001');
    }
  );

  it('text with spaces and a dash, as printed → the same number', async () => {
    setUp();
    recorded(`9 ${N.slice(1)}-016`, oid(1), eid(1));
    expect(await ask([`${N}016`])).toBe('match 001');
  });

  it('the 9-digit body stored, the bill printing the check suffix → the same supply', async () => {
    setUp();
    recorded(N, oid(1), eid(1));
    expect(await ask([`${N}016`])).toBe('match 001');
  });

  it('stored as a number (not text): the model cannot read its bill back → none, never a guess', async () => {
    setUp();
    recorded(Number(N), oid(1), eid(1));
    expect(await ask([N])).toBe('none');
    // beside a bill of Y stored as text: the number's holder is unknown → none, not Y
    recorded(N, oid(1), eid(2));
    expect(await ask([N])).toBe('none');
  });

  it('another letter case: compared as the matcher compares an expense (case matters)', async () => {
    setUp();
    recorded('a99e14001', oid(1), eid(1));
    expect(await ask(['A99E14001'])).toBe('none');
    // the matcher itself: an expense carrying the lower-case number does not match either
    db.buildings[0].expenses[1].billingId = 'a99e14001';
    const res = await bm.findExpenseMatch(R1, 'A99E14001');
    expect(res.status).toBe('none');
  });

  it('a prefix is not a match (only a suffix may differ)', async () => {
    setUp();
    recorded(N.slice(0, 8), oid(1), eid(1));
    expect(await ask([N])).toBe('none');
  });

  it('ten thousand stored bills: one distinct and one find, whatever their number', async () => {
    setUp();
    for (let i = 0; i < 10_000; i++) {
      recorded(`9997${String(i).padStart(5, '0')}`, oid(1), eid(2), {
        term: 2020010100 + i
      });
    }
    recorded(N, oid(1), eid(1));
    db.reads = { distinct: 0, find: 0 };
    const t0 = Date.now();
    expect(await ask([N])).toBe('match 001');
    expect(db.reads).toEqual({ distinct: 1, find: 1 });
    expect(Date.now() - t0).toBeLessThan(5_000);
  });

  it('no stored bill carries it: one distinct, no find', async () => {
    setUp();
    recorded('999914999', oid(1), eid(1));
    db.reads = { distinct: 0, find: 0 };
    expect(await ask([N])).toBe('none');
    expect(db.reads).toEqual({ distinct: 1, find: 0 });
  });
});

describe('a failed look at the recorded bills gives today’s answer', () => {
  it('the window still answers (none), the bot too', async () => {
    db.buildings = [building(1, { expenses: [expense(1)] })];
    recorded('999918001', oid(1), eid(1));
    const distinct = Bill.distinct;
    Bill.distinct = async () => {
      throw new Error('connection reset');
    };
    try {
      expect(answerOf(await bm.resolveBillTarget(R1, ['999918001'], 'deh'))).toBe(
        'none'
      );
      expect(await botMatch(R1, '999918001', [], 'deh')).toBeNull();
      parsed = {
        success: true,
        rawText: '',
        bill: deh({ billingId: '999918001', billingIdNormalized: '999918001' })
      };
      const r = await windowParse();
      expect(r).toMatchObject({ success: true, match: null });
    } finally {
      Bill.distinct = distinct;
    }
  });
});

describe('never across organisations', () => {
  const N = '999915001';
  const setUp = () => {
    db.buildings = [
      building(1, { expenses: [expense(1)] }),
      building(2, { realmId: R2, expenses: [expense(2)] })
    ];
  };

  it('a bill of another organisation is not a known bill', async () => {
    setUp();
    recorded(N, oid(2), eid(2), { realmId: R2 });
    expect(answerOf(await bm.resolveBillTarget(R1, [N], 'deh'))).toBe('none');
  });

  it('another organisation’s bill naming THIS organisation’s expense is not counted', async () => {
    setUp();
    recorded(N, oid(1), eid(1), { realmId: R2 });
    expect(answerOf(await bm.resolveBillTarget(R1, [N], 'deh'))).toBe('none');
  });

  it('this organisation’s bill under Y, another’s under its own expense → Y', async () => {
    setUp();
    recorded(N, oid(1), eid(1));
    recorded(N, oid(2), eid(2), { realmId: R2 });
    expect(answerOf(await bm.resolveBillTarget(R1, [N], 'deh'))).toBe('match 001');
    // and the other organisation sees its own
    expect(answerOf(await bm.resolveBillTarget(R2, [N], 'deh'))).toBe('match 002');
  });
});

describe('K4 — derived, never stored', () => {
  const N = '999916001';

  it('without the earlier bill (deleted, or undone in the bell) the next is unmatched again; nothing is written on the expense', async () => {
    db.buildings = [building(1, { expenses: [expense(1)] })];
    const before = clone(db.buildings);
    const first = recorded(N, oid(1), eid(1));
    expect(answerOf(await bm.resolveBillTarget(R1, [`${N}016`], 'deh'))).toBe(
      'match 001'
    );
    expect(db.buildings).toEqual(before);
    db.bills = db.bills.filter((b) => b._id !== first._id);
    expect(answerOf(await bm.resolveBillTarget(R1, [`${N}016`], 'deh'))).toBe('none');
  });

  it('a dismissed bell item is not a recorded bill', async () => {
    db.buildings = [building(1, { expenses: [expense(1)] })];
    db.items = [
      {
        _id: 'i1',
        realmId: R1,
        status: 'dismissed',
        parsed: { billingId: N, billingIdNormalized: N },
        suggestedMatch: { buildingId: oid(1), expenseId: eid(1) }
      }
    ];
    expect(answerOf(await bm.resolveBillTarget(R1, [N], 'deh'))).toBe('none');
    expect(botAnswerOf(await botMatch(R1, N, [], 'deh'))).toBe('none');
  });
});

// ── the two doors ────────────────────────────────────────────────────────────────────
const file = { originalname: 'ΔΟΚΙΜΗ.pdf', buffer: Buffer.from('x') };
async function windowParse() {
  let out;
  await bm.parseBills(
    { realm: { _id: R1 }, files: [file] },
    { json: (x) => (out = x) }
  );
  return out[0];
}
const deh = (more = {}) => ({
  provider: 'deh',
  billingId: '9 99917001-016',
  billingIdNormalized: '999917001016',
  totalAmount: 50,
  periodStart: new Date('2026-11-04T00:00:00.000Z'),
  periodEnd: new Date('2026-12-04T00:00:00.000Z'),
  issueDate: new Date('2026-12-06T00:00:00.000Z'),
  dueDate: new Date('2026-12-30T00:00:00.000Z'),
  rfCode: 'RF33999000000000000000402',
  ...more
});

describe('K5 — the window and the bot give the same answer for the same file', () => {
  const setUp = () => {
    db.buildings = [building(1, { expenses: [expense(1), expense(2)] })];
  };

  it('a bill read in full: «Έξοδο» on the card, «Αντιστοιχεί» in the bell, the same expense', async () => {
    setUp();
    recorded('9 99917001-016', oid(1), eid(1), { term: 2026110100 });
    parsed = { success: true, rawText: '', bill: deh() };
    const r = await windowParse();
    expect(r.match).toEqual({
      buildingId: oid(1),
      buildingName: 'ΟΔΟΣ ΑΛΦΑ 1',
      expenseId: eid(1),
      expenseName: 'ΔΟΚΙΜΗ Δαπάνη 1'
    });
    // the bell's suggestion is marked: it came from the recorded bills (the numbers asked)
    expect(await botMatch(R1, '999917001016', [], 'deh')).toEqual({
      ...r.match,
      recordedBillKeys: ['999917001016']
    });
  });

  it('a ΕΥΔΑΠ bill known by an alternate number, through both doors', async () => {
    setUp();
    recorded('99900121011001', oid(1), eid(2), { provider: 'eydap' });
    const bill = deh({
      provider: 'eydap',
      billingId: 'A99E17001',
      billingIdNormalized: 'A99E17001',
      alternateBillingIds: ['99900121011001', '9990121-11']
    });
    parsed = { success: true, rawText: '', bill };
    const r = await windowParse();
    expect(r.match?.expenseId).toBe(eid(2));
    expect(await botMatch(R1, 'A99E17001', bill.alternateBillingIds, 'eydap')).toEqual({
      ...r.match,
      recordedBillKeys: ['A99E17001', '99900121011001', '999012111']
    });
  });

  it('a partly read bill (no amount): the same answer through both doors', async () => {
    setUp();
    recorded('9 99917001-016', oid(1), eid(1));
    parsed = {
      success: false,
      error: 'Δεν βρέθηκε ποσό',
      detectedProvider: 'deh',
      partial: {
        billingId: '9 99917001-016',
        billingIdNormalized: '999917001016'
      }
    };
    const r = await windowParse();
    expect(r.match).toEqual({
      buildingId: oid(1),
      buildingName: 'ΟΔΟΣ ΑΛΦΑ 1',
      expenseId: eid(1),
      expenseName: 'ΔΟΚΙΜΗ Δαπάνη 1'
    });
    // the bot asks with the primary only for a partly read bill (telegramInboxScanner)
    expect(await botMatch(R1, '999917001016', [], 'deh')).toEqual({
      ...r.match,
      recordedBillKeys: ['999917001016']
    });
  });

  it('a partly read bill nothing knows: none through both doors', async () => {
    setUp();
    recorded('9 99917001-016', oid(1), eid(1));
    recorded('9 99917001-016', oid(1), eid(2));
    parsed = {
      success: false,
      error: 'Δεν βρέθηκε ποσό',
      detectedProvider: 'deh',
      partial: {
        billingId: '9 99917001-016',
        billingIdNormalized: '999917001016'
      }
    };
    const r = await windowParse();
    expect(r.match).toBeNull();
    expect(await botMatch(R1, '999917001016', [], 'deh')).toBeNull();
  });
});

describe('the copy guard still sees a copy', () => {
  const setUp = () => {
    db.buildings = [building(1, { expenses: [expense(1)] })];
  };
  const asStored = (bill, term) => ({
    term,
    totalAmount: bill.totalAmount,
    periodStart: bill.periodStart,
    periodEnd: bill.periodEnd,
    issueDate: bill.issueDate,
    dueDate: bill.dueDate,
    rfCode: bill.rfCode,
    paymentCode: bill.paymentCode,
    identityKey: undefined
  });

  it('the same bill again, after the first was recorded by hand: a copy, through both doors', async () => {
    setUp();
    const first = deh();
    const stored = recorded(
      first.billingId,
      oid(1),
      eid(1),
      asStored(first, 2026120100)
    );
    stored.identityKey = (
      await import('../managers/billidentity.js')
    ).billIdentityKey(first);
    // as a PDF's text reads it
    parsed = { success: true, rawText: '', bill: deh() };
    const r = await windowParse();
    expect(r.match?.expenseId).toBe(eid(1));
    expect(r.copy).toBe(true);
    // as a photo reads it: the RF lost (BILLCOPY: still one document)
    parsed = { success: true, rawText: '', bill: deh({ rfCode: undefined }) };
    const p = await windowParse();
    expect(p.copy).toBe(true);
    // the bell
    const hit = await botMatch(R1, '999917001016', [], 'deh');
    expect(hit.expenseId).toBe(eid(1));
    await expect(
      findRecordedCopy(R1, hit, { ...deh(), proposedTerm: 2026120100 })
    ).resolves.toEqual({ totalAmount: 50, term: 2026120100 });
  });

  it('another bill of the same month: not a copy, the month is occupied (Προσθήκη / Αντικατάσταση)', async () => {
    setUp();
    const first = deh();
    recorded(first.billingId, oid(1), eid(1), {
      ...asStored(first, 2026120100),
      identityKey: (
        await import('../managers/billidentity.js')
      ).billIdentityKey(first)
    });
    parsed = {
      success: true,
      rawText: '',
      bill: deh({
        totalAmount: 30,
        periodStart: new Date('2026-10-04T00:00:00.000Z'),
        periodEnd: new Date('2026-11-04T00:00:00.000Z'),
        rfCode: 'RF33999000000000000000403'
      })
    };
    const r = await windowParse();
    expect(r.match?.expenseId).toBe(eid(1));
    expect(r.copy).toBeUndefined();
    expect(r.existingAmounts).toEqual([50]);
  });
});

// ── REPAIR 1 ───────────────────────────────────────────────────────────────────────────
describe('R1 — only the recorded bills of the bill’s own provider count', () => {
  const setUp = () => {
    db.buildings = [
      building(1, {
        expenses: [
          expense(1, { name: 'ΔΟΚΙΜΗ Ρεύμα' }),
          expense(2, { name: 'ΔΟΚΙΜΗ Νερό', type: 'water_common' }),
          expense(3, { name: 'ΔΟΚΙΜΗ Τηλέφωνο', type: 'telecom' })
        ]
      })
    ];
  };
  // the review's pair: a ΔΕΗ supply recorded by hand; a ΕΥΔΑΠ bill whose registry number has
  // the same nine digits as the ΔΕΗ supply's body
  const collide = deh({
    provider: 'eydap',
    billingId: 'A99E96007',
    billingIdNormalized: 'A99E96007',
    alternateBillingIds: ['99999602340009', '9999602-34']
  });

  it('a ΕΥΔΑΠ bill sharing nine digits with a recorded ΔΕΗ supply: unmatched, both doors', async () => {
    setUp();
    recorded('9 99960234-016', oid(1), eid(1));
    parsed = { success: true, rawText: '', bill: collide };
    const r = await windowParse();
    expect(r.match).toBeNull();
    expect(
      await botMatch(R1, 'A99E96007', collide.alternateBillingIds, 'eydap')
    ).toBeNull();
    // the ΔΕΗ bill of that supply still finds it
    expect(answerOf(await bm.resolveBillTarget(R1, ['999960234121'], 'deh'))).toBe(
      'match 001'
    );
  });

  it('a NOVA bill with the digits of a recorded ΔΕΗ bill: unmatched; with a recorded NOVA bill: that one', async () => {
    setUp();
    recorded('999960235', oid(1), eid(1));
    expect(answerOf(await bm.resolveBillTarget(R1, ['999960235'], 'nova'))).toBe('none');
    recorded('999960235', oid(1), eid(3), { provider: 'nova' });
    expect(answerOf(await bm.resolveBillTarget(R1, ['999960235'], 'nova'))).toBe(
      'match 003'
    );
    // and the ΔΕΗ bill still has its own single holder
    expect(answerOf(await bm.resolveBillTarget(R1, ['999960235'], 'deh'))).toBe(
      'match 001'
    );
  });

  it.each([
    ['absent', undefined],
    ['null', null],
    ["''", '']
  ])('a recorded bill with its provider %s does not count (alone: none; beside Y: Y)', async (_, prov) => {
    setUp();
    recorded('999960236', oid(1), eid(2), { provider: prov });
    expect(answerOf(await bm.resolveBillTarget(R1, ['999960236'], 'deh'))).toBe('none');
    recorded('999960236', oid(1), eid(1));
    expect(answerOf(await bm.resolveBillTarget(R1, ['999960236'], 'deh'))).toBe(
      'match 001'
    );
  });

  it.each([
    ['absent', undefined],
    ['null', null],
    ["''", '']
  ])('the bill being matched has its provider %s: the recorded bills are not asked', async (_, prov) => {
    setUp();
    recorded('999960237', oid(1), eid(1));
    db.reads = { distinct: 0, find: 0 };
    expect(answerOf(await bm.resolveBillTarget(R1, ['999960237'], prov))).toBe('none');
    expect(db.reads.distinct).toBe(0);
    expect(await botMatch(R1, '999960237', [], prov)).toBeNull();
  });
});

describe('R2 — a card already in the bell asks the recorded bills again', () => {
  const ITEM = 'f00000000000000000000001';
  const N = '999961001016';
  const setUp = () => {
    db.buildings = [
      building(1, {
        expenses: [expense(1, { name: 'ΔΟΚΙΜΗ Ρεύμα Χ' }), expense(2, { name: 'ΔΟΚΙΜΗ Ρεύμα Υ' })]
      })
    ];
  };
  /** B as the bot stores it: its suggestion found by A's recorded bill, marked. */
  const itemB = async (more = {}) => {
    const hit = await botMatch(R1, N, [], 'deh');
    expect(hit?.recordedBillKeys).toEqual([N]);
    const item = {
      _id: ITEM,
      realmId: R1,
      kind: 'bill',
      status: 'pending',
      source: 'telegram',
      parsed: {
        provider: 'deh',
        billingId: '9 99961001-016',
        billingIdNormalized: N,
        totalAmount: 50,
        periodStart: new Date('2026-11-04T00:00:00.000Z'),
        periodEnd: new Date('2026-12-04T00:00:00.000Z'),
        issueDate: new Date('2026-12-06T00:00:00.000Z'),
        proposedTerm: 2026120100
      },
      suggestedMatch: hit,
      warnings: [
        { level: 'warn', code: 'bill-term-after-expense-end', message: 'ΔΟΚΙΜΗ' },
        { level: 'warn', code: 'prior-balance-included-in-payable', message: 'ΔΟΚΙΜΗ' }
      ],
      ...more
    };
    db.items.push(item);
    return item;
  };
  const listed = async () => {
    let out;
    await inbox.list({ realm: { _id: R1 } }, { json: (x) => (out = x) });
    return out.find((i) => i._id === ITEM);
  };
  const press = (body) =>
    inbox.confirm(
      { realm: { _id: R1 }, params: { id: ITEM }, body: { buildingId: oid(1), expenseId: eid(1), ...body } },
      { json() {}, status: () => ({ json() {} }) }
    );
  // what a confirm that the bell lets through meets next, in this file: confirmBills' own
  // «the building is gone» (the stand-in's building lookup finds nothing)
  const passes = async (body) => {
    db.buildingGone = true;
    await expect(press(body)).rejects.toMatchObject({
      statusCode: 404,
      message: expect.stringContaining('κτίριο')
    });
  };
  const refused = async (body) => {
    db.buildingGone = true;
    // the app's own refusal of a confirm with no expense chosen (confirmBills), in Greek
    await expect(press(body)).rejects.toMatchObject({
      statusCode: 422,
      message: 'Δεν επιλέχθηκε δαπάνη για αυτόν τον λογαριασμό.',
      el: true
    });
  };
  const unmatched = (it) => {
    expect(it.suggestedMatch).toBeNull();
    expect(it.warnings.map((w) => w.code)).toEqual(['prior-balance-included-in-payable']);
    expect(it.copy).toBeUndefined();
    expect(it.existingAmounts).toBeUndefined();
    expect(it.duplicate).toBeUndefined();
  };

  it('A still stands: listed matched, one press records it (no choice needed)', async () => {
    setUp();
    recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    const it = await listed();
    expect(it.suggestedMatch).toMatchObject({ buildingId: oid(1), expenseId: eid(1) });
    await passes({});
  });

  it('A undone or deleted (its bill gone): listed as unmatched, its stored warnings and copy line with it; the press refused', async () => {
    setUp();
    const a = recorded('9 99961001-016', oid(1), eid(1), { term: 2026120100, identityKey: 'x' });
    await itemB();
    db.bills = db.bills.filter((b) => b._id !== a._id);
    unmatched(await listed());
    await refused({});
  });

  it('…and once he chooses on the selects (`chosen: true`), the same expense is taken', async () => {
    setUp();
    const a = recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    db.bills = db.bills.filter((b) => b._id !== a._id);
    await passes({ chosen: true });
  });

  it.each([
    ['absent', {}],
    ["'true'", { chosen: 'true' }],
    ['1', { chosen: 1 }],
    ['false', { chosen: false }]
  ])('a stale suggestion with `chosen` %s is refused', async (_, body) => {
    setUp();
    const a = recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    db.bills = db.bills.filter((b) => b._id !== a._id);
    await refused(body);
  });

  it('A refiled under Y: B is listed unmatched (not moved to Y), and is refused unless chosen', async () => {
    setUp();
    const a = recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    a.expenseId = eid(2);
    unmatched(await listed());
    await refused({});
    await passes({ chosen: true, expenseId: eid(2) });
  });

  it('a second expense now holds a bill of the number (two holders): unmatched', async () => {
    setUp();
    recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    recorded('9 99961001-016', oid(1), eid(2), { term: 2026100100 });
    unmatched(await listed());
    await refused({});
  });

  it('A’s expense ended, or deleted, after B arrived: unmatched', async () => {
    setUp();
    recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    db.buildings[0].expenses[0].endTerm = 2026100100;
    unmatched(await listed());
    await refused({});
    db.buildings[0].expenses = db.buildings[0].expenses.slice(1);
    unmatched(await listed());
  });

  it('the item’s provider missing: unmatched (the recorded bills cannot be asked)', async () => {
    setUp();
    recorded('9 99961001-016', oid(1), eid(1));
    const item = await itemB();
    delete item.parsed.provider;
    unmatched(await listed());
    await refused({});
  });

  it('a failed read of the recorded bills: unmatched, refused', async () => {
    setUp();
    recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    const distinct = Bill.distinct;
    Bill.distinct = async () => {
      throw new Error('connection reset');
    };
    try {
      unmatched(await listed());
      await refused({});
    } finally {
      Bill.distinct = distinct;
    }
  });

  it('the confirm racing an undo: listed matched, A undone before the press → refused', async () => {
    setUp();
    const a = recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    expect((await listed()).suggestedMatch?.expenseId).toBe(eid(1));
    db.bills = db.bills.filter((b) => b._id !== a._id);
    await refused({});
  });

  it('an unmarked suggestion (the expense carries the number) is never asked: listed and confirmed as today', async () => {
    db.buildings = [building(1, { expenses: [expense(1, { billingId: '999961001' })] })];
    const hit = await botMatch(R1, N, [], 'deh');
    expect(hit.recordedBillKeys).toBeUndefined();
    db.items.push({
      _id: ITEM,
      realmId: R1,
      kind: 'bill',
      status: 'pending',
      parsed: { provider: 'deh', billingIdNormalized: N, proposedTerm: 2026120100 },
      suggestedMatch: hit,
      warnings: [{ level: 'warn', code: 'bill-term-after-expense-end', message: 'ΔΟΚΙΜΗ' }]
    });
    db.all = { items: 0, distinct: 0, billFind: 0, billFindOne: 0, buildings: 0 };
    const it = await listed();
    expect(it.suggestedMatch).toMatchObject({ expenseId: eid(1) });
    expect(it.warnings).toHaveLength(1);
    expect(db.all.distinct).toBe(0);
    await passes({});
  });

  it('Q3: the number typed onto ANOTHER expense while A stands: the first tier answers it — unmatched, refused', async () => {
    setUp();
    recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    db.buildings[0].expenses[1].billingId = '999961001';
    unmatched(await listed());
    await refused({});
  });

  it('Q3b: the number typed onto the suggested expense itself, A standing: still «Αντιστοιχεί», its warnings kept, one press', async () => {
    setUp();
    recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    db.buildings[0].expenses[0].billingId = '999961001';
    const it = await listed();
    expect(it.suggestedMatch).toMatchObject({ buildingId: oid(1), expenseId: eid(1) });
    expect(it.warnings.map((w) => w.code)).toEqual([
      'bill-term-after-expense-end',
      'prior-balance-included-in-payable'
    ]);
    await passes({});
  });

  it('Q3b: the number typed onto the suggested expense itself, A undone: a first-tier match of its own — still matched, one press', async () => {
    setUp();
    const a = recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    db.buildings[0].expenses[0].billingId = '999961001';
    db.bills = db.bills.filter((b) => b._id !== a._id);
    expect((await listed()).suggestedMatch).toMatchObject({ expenseId: eid(1) });
    await passes({});
  });

  it('Q3: the number now on two expenses (an ambiguity at the first tier): unmatched', async () => {
    setUp();
    recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    db.buildings[0].expenses[0].billingId = '999961001';
    db.buildings[0].expenses[1].billingId = '999961001';
    unmatched(await listed());
    await refused({});
  });

  it('Q3: the number now on a shared meter, or on a flat: unmatched', async () => {
    setUp();
    recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    db.buildings[0].sharedMeters = [{ provider: 'deh', supplyNumber: '999961001' }];
    unmatched(await listed());
    db.buildings[0].sharedMeters = [];
    db.buildings[0].units = [{ _id: 'u1', propertyId: 'p1', electricitySupplyNumber: '999961001' }];
    unmatched(await listed());
  });

  it.each([
    ['the stale suggestion, no `chosen` (a card that still showed it)', {}, 'refused'],
    ['the stale suggestion, `chosen: true` (he picked that same expense)', { chosen: true }, 'passes'],
    ['another expense, no `chosen` (a page loaded before the change)', { expenseId: eid(2) }, 'passes'],
    ['another expense, `chosen: true`', { expenseId: eid(2), chosen: true }, 'passes']
  ])('Q2: a stale item confirmed with %s → %s', async (_, body, outcome) => {
    setUp();
    const a = recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    db.bills = db.bills.filter((b) => b._id !== a._id);
    if (outcome === 'refused') await refused(body);
    else await passes(body);
  });

  it('Q2: another BUILDING sent with the stale expense id, no `chosen`: not the suggestion — taken', async () => {
    setUp();
    db.buildings.push(building(2, { expenses: [expense(1)] }));
    const a = recorded('9 99961001-016', oid(1), eid(1));
    await itemB();
    db.bills = db.bills.filter((b) => b._id !== a._id);
    await passes({ buildingId: oid(2) });
    await refused({ buildingId: oid(1).toUpperCase() });
  });

  // every code the scanner stores on a bill item: its own reader's (about the document) and
  // the four that speak of the suggested expense (telegramInboxScanner `termWarnings`)
  const OF_THE_BILL = [
    'prior-balance-included-in-payable',
    'breakdown-does-not-sum-to-subtotal',
    'subtotal-label-overridden-by-breakdown-sum',
    'subtotal-derived-from-breakdown',
    'breakdown-exceeds-subtotal',
    'subtotal-not-read-payable-charged',
    'payment-string-does-not-corroborate',
    'tiers-do-not-sum-to-consumption',
    'tier-amounts-do-not-sum-to-charges',
    'registry-number-disagrees',
    'period-disagrees'
  ];
  const OF_THE_EXPENSE = [
    'bill-term-before-expense-start',
    'bill-term-after-expense-end',
    'bill-term-not-the-one-off-month',
    'expense-has-no-start-term'
  ];
  it.each([...OF_THE_BILL.map((c) => [c, 'kept']), ...OF_THE_EXPENSE.map((c) => [c, 'dropped'])])(
    'Q4: a stale item listed unmatched: the warning %s is %s',
    async (code, fate) => {
      setUp();
      const a = recorded('9 99961001-016', oid(1), eid(1));
      await itemB({ warnings: [{ level: 'warn', code, message: 'ΔΟΚΙΜΗ' }] });
      expect((await listed()).warnings.map((w) => w.code)).toEqual([code]);
      db.bills = db.bills.filter((b) => b._id !== a._id);
      expect((await listed()).warnings.map((w) => w.code)).toEqual(fate === 'kept' ? [code] : []);
    }
  );

  it('a lease or Ε9 item is never touched', async () => {
    db.items.push({
      _id: ITEM,
      realmId: R1,
      kind: 'leaseImport',
      status: 'pending',
      importDoc: { summary: { tenants: 1 }, parsed: { x: 1 } },
      suggestedMatch: null
    });
    const it = await listed();
    expect(it).toMatchObject({ kind: 'leaseImport', suggestedMatch: null });
    expect(it.importDoc).toEqual({ summary: { tenants: 1 }, parsed: undefined });
  });

  it('the cost: twenty pending items, five marked — the extra reads of the list', async () => {
    setUp();
    db.buildings[0].expenses.push(expense(5, { billingId: '999962000' }));
    for (let i = 0; i < 5; i++) recorded(`99996100${i}`, oid(1), eid(1));
    for (let i = 0; i < 20; i++) {
      const marked = i < 5;
      db.items.push({
        _id: `f0000000000000000000${String(100 + i)}`,
        realmId: R1,
        kind: 'bill',
        status: 'pending',
        parsed: {
          provider: 'deh',
          billingIdNormalized: marked ? `99996100${i}` : '999962000',
          totalAmount: 10 + i,
          proposedTerm: 2026120100
        },
        suggestedMatch: {
          buildingId: oid(1),
          expenseId: marked ? eid(1) : eid(5),
          ...(marked ? { recordedBillKeys: [`99996100${i}`] } : {})
        }
      });
    }
    const count = async () => {
      db.all = { items: 0, distinct: 0, billFind: 0, billFindOne: 0, buildings: 0 };
      let out;
      await inbox.list({ realm: { _id: R1 } }, { json: (x) => (out = x) });
      expect(out.filter((i) => i.suggestedMatch?.expenseId).length).toBe(20);
      return { ...db.all };
    };
    const mine = await count();
    // the same items with no mark: the list as on `nas`
    for (const it of db.items) delete it.suggestedMatch.recordedBillKeys;
    const today = await count();
    expect(today).toEqual({ items: 1, distinct: 0, billFind: 20, billFindOne: today.billFindOne, buildings: 0 });
    expect(mine).toEqual({ ...today, distinct: 1, billFind: 25, buildings: 1 });
  });
});

describe('R2 — the mark is a declared path of the item (the model keeps it)', () => {
  it('suggestedMatch.recordedBillKeys survives the cast; an unmarked suggestion has none', async () => {
    const { default: InboxItem } = await import(
      '@microrealestate/common/dist/collections/inboxItem.js'
    );
    const base = { realmId: R1, kind: 'bill', status: 'pending', source: 'telegram' };
    const marked = new InboxItem({
      ...base,
      suggestedMatch: { buildingId: oid(1), expenseId: eid(1), recordedBillKeys: ['999961001016'] }
    }).toObject();
    expect(marked.suggestedMatch.recordedBillKeys).toEqual(['999961001016']);
    const plain = new InboxItem({
      ...base,
      suggestedMatch: { buildingId: oid(1), expenseId: eid(1) }
    }).toObject();
    expect(plain.suggestedMatch.recordedBillKeys).toBeUndefined();
  });
});
