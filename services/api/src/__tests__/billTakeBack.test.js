/* eslint-env node, jest */
/**
 * BILLUNDO A — a bill's charge is taken back (order BILLUNDO-A, 25/12/2026).
 *
 * A bill recorded with its charge on charges each flat's share to its tenant's rent of
 * that month. Nothing took that charge back: a replace with the charge off kept it, a
 * delete left it, a wrong «Καταχώρηση» in the bell could not be undone. ONE function
 * (`takeChargeBack`) now does it: the month's figure of the expense becomes the sum the
 * OTHER bills charged, through the statement save, read back BEFORE the bill is written as
 * charging 0 or deleted. Used by:
 *   B  «Αντικατάσταση» with the charge off (before the replacement is written);
 *   C  DELETE /bills/:id (refused for a bill that holds a payment);
 *   D  POST /inbox/:id/undo-confirm (the item back to pending).
 *   E  a CLOSED rent keeps its line (the engine is changed in a later order): the answer
 *      names it with the amount it keeps, never as taken back.
 * On the real managers (billmanager, inboxmanager, contract's «closed»), with the database
 * and the statement route stood in for. Synthetic data only: invented names, round amounts.
 */
import { jest } from '@jest/globals';

// The organisation's clock: the middle of December 2026 (December is the current month).
jest.useFakeTimers({
  now: new Date('2026-12-15T10:00:00Z'),
  doNotFake: [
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
  ]
});

const REALM = 'r1';
const BUILDING = 'b0000000000000000000000a';
const EXPENSE = 'e0000000000000000000000a';
const OTHER_EXPENSE = 'e0000000000000000000000b';
const NOV = 2026110100;
const DEC = 2026120100; // the current month
const JAN = 2027010100;
const ITEM = 'a00000000000000000000001';
const SUPPLY = '999977103016';
const LEGACY_1 = 'd00000000000000000000001';
const LEGACY_2 = 'd00000000000000000000002';

// ── the database, as far as the managers use it ─────────────────────────────────────────
const db = {};

const copy = (v) => structuredClone(v);
const plain = (doc) => {
  const out = {};
  for (const [k, v] of Object.entries(doc)) {
    if (v !== undefined && typeof v !== 'function') out[k] = v;
  }
  return out;
};
const valueAt = (doc, path) =>
  path
    .split('.')
    .reduce((v, k) => (v === undefined || v === null ? undefined : v[k]), doc);
const isNullish = (v) => v === undefined || v === null;
const matches = (doc, q) =>
  Object.entries(q).every(([k, want]) => {
    const have = valueAt(doc, k);
    if (want === null) return isNullish(have);
    if (want && typeof want === 'object' && !Array.isArray(want)) {
      if ('$exists' in want) return !isNullish(have) === want.$exists;
      if ('$in' in want)
        return want.$in.some((w) =>
          w === null ? isNullish(have) : String(have) === String(w)
        );
      if ('$nin' in want)
        return !want.$nin.some((w) => String(have) === String(w));
      if ('$ne' in want) return String(have) !== String(want.$ne);
    }
    if (k === 'term') return Number(have) === Number(want);
    return String(have) === String(want);
  });
const yieldNow = () => new Promise((r) => setImmediate(r));

class FakeBill {
  constructor(doc) {
    Object.assign(this, doc);
    if (!this._id) this._id = `c${String(++db.seq).padStart(23, '0')}`;
  }

  async validate() {
    await yieldNow();
  }

  async save() {
    await yieldNow();
    const stored = copy(plain(this));
    const at = db.bills.findIndex((b) => b._id === this._id);
    if (at >= 0) db.bills[at] = stored;
    else db.bills.push(stored);
  }

  toObject() {
    return copy(plain(this));
  }

  static find(q) {
    return {
      lean: async () => {
        await yieldNow();
        return db.bills.filter((b) => matches(b, q)).map(copy);
      }
    };
  }

  static findOne(q) {
    return {
      lean: async () => {
        await yieldNow();
        const hit = db.bills.find((b) => matches(b, q));
        return hit ? copy(hit) : null;
      }
    };
  }

  static async updateOne(q, u) {
    await yieldNow();
    const hit = db.bills.find((b) => matches(b, q));
    if (!hit) return { matchedCount: 0 };
    Object.assign(hit, copy(u.$set || {}));
    return { matchedCount: 1 };
  }

  static async deleteOne(q) {
    await yieldNow();
    db.deletes.push(copy(q));
    const at = db.bills.findIndex((b) => matches(b, q));
    if (at < 0) return { deletedCount: 0 };
    db.bills.splice(at, 1);
    return { deletedCount: 1 };
  }

  // the replace: stage 1 of the pipeline as mongo applies it ($ifNull, $$REMOVE)
  static async findOneAndUpdate(filter, pipeline) {
    await yieldNow();
    const hit = db.bills.find((b) => matches(b, filter));
    if (!hit) return null;
    const before = { ...hit };
    for (const [k, v] of Object.entries(pipeline[0].$set)) {
      if (v === '$$REMOVE') delete hit[k];
      else if (v && typeof v === 'object' && Array.isArray(v.$ifNull)) {
        const live = before[String(v.$ifNull[0]).slice(1)];
        hit[k] = isNullish(live) ? v.$ifNull[1] : live;
      } else hit[k] = v;
    }
    const paid = (hit.receipts || []).reduce((s, r) => s + (r.amount || 0), 0);
    hit.status =
      paid > 0.005
        ? paid + 0.005 >= hit.totalAmount
          ? 'paid'
          : 'partial'
        : 'pending';
    return new FakeBill(copy(hit));
  }
}

const query = (value) => ({ lean: async () => value });

jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: {
    Building: {
      findOne: ({ _id }) => {
        const hit = db.buildings[String(_id).toLowerCase()];
        return query(hit ? copy(hit) : null);
      },
      find: () => query(Object.values(db.buildings).map(copy))
    },
    Bill: FakeBill,
    InboxItem: {
      find: () => ({
        sort: () =>
          query(
            Object.values(db.items)
              .filter((i) => i.status === 'pending')
              .map(copy)
          )
      }),
      findOne: (q) =>
        query(copy(Object.values(db.items).find((i) => matches(i, q)) || null)),
      exists: async () => null,
      updateOne: async (q, u) => {
        await yieldNow();
        const it = Object.values(db.items).find((i) => matches(i, q));
        if (!it) return { matchedCount: 0 };
        Object.assign(it, copy(u.$set || {}));
        for (const k of Object.keys(u.$unset || {})) delete it[k];
        return { matchedCount: 1 };
      }
    },
    Tenant: {
      find: (q) => {
        db.tenantReads += 1;
        const units = q['properties.propertyId'].$in;
        return query(
          db.tenants
            .filter(
              (t) =>
                String(t.realmId) === String(q.realmId) &&
                t.properties.some((p) => units.includes(p.propertyId))
            )
            .map(copy)
        );
      }
    },
    Realm: { findOne: () => query(null) }
  },
  Service: {
    getInstance: () => ({
      envConfig: { getValues: () => ({ PORT: 1 }) },
      createServiceToken: async () => 'token'
    })
  },
  Crypto: { encrypt: (v) => v, decrypt: (v) => v },
  BillTerm: {
    billTermFitsExpense: () => ({ fits: true }),
    billTermIsOutsideExpense: () => false,
    computeChargeTerm: () => DEC
  },
  // (the rent engine behind contract.js imports these; nothing here calls them)
  OwnerStatement: { LOIPOI_LABEL: 'ΛΟΙΠΟΙ' },
  ShareBasis: {},
  logger: { error() {}, debug() {}, warn() {}, info() {} },
  ServiceError: class ServiceError extends Error {
    constructor(message, code) {
      super(message);
      this.statusCode = code;
    }
  }
}));
jest.unstable_mockModule(
  '@microrealestate/common/dist/utils/orgclock.js',
  () => ({
    ORG_ZONE: 'UTC',
    orgWallClock: (at) => ({
      year: at.getUTCFullYear(),
      month: at.getUTCMonth() + 1,
      day: at.getUTCDate(),
      hour: at.getUTCHours(),
      minute: at.getUTCMinutes(),
      second: at.getUTCSeconds()
    })
  })
);
jest.unstable_mockModule('../managers/billparser/index.js', () => ({
  parseBillPdf: async () => ({}),
  generateIrisQr: async () => undefined,
  generatePaymentBarcode: async () => undefined,
  // BOTCARD F: billmanager draws the payment code through it (a stand-in names every export)
  paymentCodeOf: async () => ({}),
  normalizeBillingId: (v) => String(v).replace(/[\s\-.]/g, '')
}));
jest.unstable_mockModule('../managers/buildingmanager.js', () => ({
  buildE9Preview: async () => ({})
}));
jest.unstable_mockModule('../managers/pdfimportmanager.js', () => ({
  classifyAgainstExisting: async () => ({})
}));

let isClosedRent;
const CURRENT = DEC;

// The statement route the take-back and the charge call (buildingmanager saveMonthlyStatement),
// as far as this file needs it: a row per unit, expense and month (a figure of 0 is no row),
// its share by the unit's thousandths; and each tenant's rents as the engine leaves them — an
// OPEN rent is priced from the rows (on its own month, or the share carried onto the first open
// month when its own is closed), a CLOSED rent keeps the line it holds (contract.ts `_isFrozen`).
jest.unstable_mockModule('axios', () => ({
  default: {
    post: async (url, body) => {
      const id = /buildings\/([^/]+)\/monthly-statement/.exec(url)[1];
      const building = db.buildings[id];
      db.posts.push(copy(body));
      await yieldNow();
      if (db.bridgeFails) {
        throw Object.assign(new Error('Request failed with status code 422'), {
          response: {
            status: 422,
            data: { message: 'Η δαπάνη δεν αποθηκεύτηκε.', el: true }
          }
        });
      }
      if (db.statementWritesNothing) return { data: { statementOutcome: [] } };
      const outcome = [];
      for (const entry of body.expenses) {
        for (const unit of building.units) {
          unit.monthlyCharges = unit.monthlyCharges.filter(
            (c) =>
              !(
                Number(c.term) === Number(body.term) &&
                c.expenseId === entry.expenseId
              )
          );
          const share =
            entry.amount === 0
              ? 0
              : Math.round(entry.amount * unit.generalThousandths) / 1000;
          if (share > 0) {
            unit.monthlyCharges.push({
              term: body.term,
              expenseId: entry.expenseId,
              amount: share,
              inputAmount: entry.amount,
              description: entry.description
            });
          }
          const tenant = db.tenants.find((t) =>
            t.properties.some((p) => p.propertyId === unit.propertyId)
          );
          if (!tenant) continue;
          // (`db.skipRecompute`: the save gave up on this tenant's rents without a word)
          if (db.skipRecompute === tenant._id) continue;
          const isShare = (rent, line) =>
            line.expenseId === entry.expenseId &&
            line.propertyId === unit.propertyId &&
            (line.forTerm ?? rent.term) === Number(body.term);
          let held = null;
          for (const rent of tenant.rents) {
            const closed = isClosedRent(rent, CURRENT);
            rent.buildingCharges = rent.buildingCharges.filter((line) => {
              if (!isShare(rent, line)) return true;
              if (closed) {
                held = { term: rent.term, amount: line.amount };
                return true;
              }
              return false;
            });
          }
          if (share > 0 && !held) {
            const own = tenant.rents.find((r) => r.term === Number(body.term));
            const open =
              own && !isClosedRent(own, CURRENT)
                ? own
                : tenant.rents.find(
                    (r) =>
                      r.term > Number(body.term) && !isClosedRent(r, CURRENT)
                  );
            if (open) {
              open.buildingCharges.push({
                expenseId: entry.expenseId,
                propertyId: unit.propertyId,
                amount: share,
                description: entry.description,
                ...(open.term !== Number(body.term)
                  ? { forTerm: Number(body.term) }
                  : {})
              });
              held = { term: open.term, amount: share };
            }
          }
          if (share > 0) {
            outcome.push({
              propertyId: unit.propertyId,
              tenantId: tenant._id,
              tenantName: tenant.name,
              expenseId: entry.expenseId,
              term: body.term,
              amount: share,
              status:
                held && held.term !== Number(body.term) ? 'moved' : 'billed',
              billedTerm: held?.term ?? null,
              billedAmount: held?.amount ?? null
            });
          }
        }
      }
      // (`db.duringSave`: another window writes while the save runs)
      if (db.duringSave) {
        db.duringSave();
        db.duringSave = undefined;
      }
      return { data: { statementOutcome: outcome } };
    }
  }
}));

const billManager = await import('../managers/billmanager.js');
const inboxManager = await import('../managers/inboxmanager.js');
({ isClosedRent } = await import('../managers/contract.js'));
const { billIdentityKey } = await import('../managers/billidentity.js');

// ── the building: 400 / 350 / 250‰, the third empty (its owner pays) ─────────────────────
function freshBuilding() {
  return {
    _id: BUILDING,
    realmId: REALM,
    name: 'TB-ΟΔΟΣ ΑΛΦΑ 1',
    expenses: [
      {
        _id: EXPENSE,
        name: 'TB-Ρεύμα κοινόχρηστων',
        billingId: SUPPLY,
        allocationMethod: 'general_thousandths'
      },
      {
        _id: OTHER_EXPENSE,
        name: 'TB-Νερό',
        allocationMethod: 'general_thousandths'
      }
    ],
    units: [
      { propertyId: 'p1', generalThousandths: 400, monthlyCharges: [] },
      { propertyId: 'p2', generalThousandths: 350, monthlyCharges: [] },
      { propertyId: 'p3', generalThousandths: 250, monthlyCharges: [] }
    ]
  };
}
const rent = (term, lines = [], paid = false) => ({
  term,
  buildingCharges: lines,
  total: { grandTotal: 500 },
  payments: paid ? [{ amount: 500 }] : []
});
function freshTenants() {
  return [
    {
      _id: 't1',
      realmId: REALM,
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      properties: [{ propertyId: 'p1' }],
      rents: [rent(NOV), rent(DEC), rent(JAN)]
    },
    {
      _id: 't2',
      realmId: REALM,
      name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
      properties: [{ propertyId: 'p2' }],
      rents: [rent(NOV), rent(DEC), rent(JAN)]
    }
  ];
}

const A = (extra = {}) => ({
  buildingId: BUILDING,
  expenseId: EXPENSE,
  expenseName: 'TB-Ρεύμα κοινόχρηστων',
  provider: 'deh',
  billingId: SUPPLY,
  totalAmount: 100,
  periodStart: '2026-10-05T00:00:00.000Z',
  periodEnd: '2026-11-04T00:00:00.000Z',
  issueDate: '2026-12-05T00:00:00.000Z',
  dueDate: '2026-12-28T00:00:00.000Z',
  term: DEC,
  chargeThisMonth: true,
  ...extra
});
// another bill of the same supply and month (another period)
const B = (extra = {}) =>
  A({
    totalAmount: 50,
    periodStart: '2026-11-04T00:00:00.000Z',
    periodEnd: '2026-12-03T00:00:00.000Z',
    issueDate: '2026-12-10T00:00:00.000Z',
    ...extra
  });

async function confirm(...bills) {
  let out;
  await billManager.confirmBills(
    { realm: { _id: REALM, name: 'ΔΟΚΙΜΗ' }, body: { bills } },
    { json: (x) => (out = x) }
  );
  return out;
}
// a request answered as the shared error handler answers it
async function call(handler, req) {
  let out;
  let status = 200;
  try {
    await handler(req, {
      json: (x) => (out = x),
      sendStatus: (s) => (status = s)
    });
  } catch (err) {
    return {
      status: err.statusCode || 500,
      body: { message: err.message, ...(err.el ? { el: true } : {}) }
    };
  }
  return { status, body: out };
}
const del = (id, realm = REALM) =>
  call(billManager.remove, { realm: { _id: realm }, params: { id } });
const undo = (id = ITEM, realm = REALM) =>
  call(inboxManager.undoConfirm, { realm: { _id: realm }, params: { id } });
const confirmItem = (body, id = ITEM) =>
  call(inboxManager.confirm, {
    realm: { _id: REALM, name: 'ΔΟΚΙΜΗ' },
    params: { id },
    body: {
      buildingId: BUILDING,
      expenseId: EXPENSE,
      expenseName: 'TB-Ρεύμα κοινόχρηστων',
      ...body
    }
  });

const rows = (term = DEC, expenseId = EXPENSE) =>
  db.buildings[BUILDING].units.map(
    (u) =>
      u.monthlyCharges.find(
        (c) => Number(c.term) === term && c.expenseId === expenseId
      )?.amount ?? null
  );
const figure = (term = DEC) =>
  db.buildings[BUILDING].units[0].monthlyCharges.find(
    (c) => Number(c.term) === term && c.expenseId === EXPENSE
  )?.inputAmount;
const linesOf = (tenantId, term) =>
  db.tenants
    .find((t) => t._id === tenantId)
    .rents.find((r) => r.term === term)
    .buildingCharges.filter((l) => l.expenseId === EXPENSE)
    .map((l) => [l.amount, l.forTerm ?? null]);
const monthBills = (term = DEC) =>
  db.bills.filter((b) => Number(b.term) === term && b.expenseId === EXPENSE);
const RECEIPT = 'Ο λογαριασμός έχει απόδειξη πληρωμής και δεν διαγράφεται.';
const NOT_FOUND = 'Ο λογαριασμός δεν βρέθηκε';
const ITEM_GONE = 'Η ειδοποίηση δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.';
const NO_UNDO_OF_REPLACE =
  'Η αντικατάσταση δεν αναιρείται. Διαγράψτε τον λογαριασμό από τη Μηνιαία Καταχώρηση του κτιρίου.';

beforeEach(() => {
  db.bills = [];
  db.seq = 0;
  db.posts = [];
  db.deletes = [];
  db.items = {};
  db.tenantReads = 0;
  db.bridgeFails = false;
  db.statementWritesNothing = false;
  db.skipRecompute = undefined;
  db.duringSave = undefined;
  db.buildings = { [BUILDING]: freshBuilding() };
  db.tenants = freshTenants();
});

// ─────────────────────────────────────────────────────────────────────────── C
describe('C — DELETE /bills/:id: the charge is taken back, then the bill is deleted', () => {
  it('a charged bill alone in an OPEN month: its rows, the owner’s row and both rent lines are gone', async () => {
    const [row] = await confirm(A());
    expect(rows()).toEqual([40, 35, 25]);
    expect(linesOf('t1', DEC)).toEqual([[40, null]]);
    const { status, body } = await del(row._id);
    expect(status).toBe(200);
    expect(body).toMatchObject({
      deleted: true,
      takenBack: 100,
      keptOnRents: [],
      monthSum: 0,
      monthStored: 0
    });
    expect(monthBills()).toHaveLength(0);
    expect(rows()).toEqual([null, null, null]);
    expect(linesOf('t1', DEC)).toEqual([]);
    expect(linesOf('t2', DEC)).toEqual([]);
    expect(db.posts.at(-1).expenses).toEqual([
      { expenseId: EXPENSE, amount: 0, description: 'TB-Ρεύμα κοινόχρηστων' }
    ]);
  });

  it('with a second bill of the month (100 + 50, the 50 deleted): the month holds 100', async () => {
    const [first] = await confirm(A());
    const [second] = await confirm(B({ onOccupied: 'add' }));
    expect(figure()).toBe(150);
    const { body } = await del(second._id);
    expect(body).toMatchObject({
      takenBack: 50,
      monthSum: 100,
      monthBills: 1,
      monthStored: 1
    });
    expect(figure()).toBe(100);
    expect(rows()).toEqual([40, 35, 25]);
    expect(monthBills().map((b) => [b._id, b.chargedAmount])).toEqual([
      [first._id, 100]
    ]);
    expect(linesOf('t1', DEC)).toEqual([[40, null]]);
  });

  it('the statement is written and READ BACK before the bill is deleted: a failed save leaves the bill and its charge', async () => {
    const [row] = await confirm(A());
    db.bridgeFails = true;
    const { status, body } = await del(row._id);
    expect(status).toBe(422);
    expect(body).toEqual({ message: 'Η δαπάνη δεν αποθηκεύτηκε.', el: true });
    expect(monthBills()).toHaveLength(1);
    expect(monthBills()[0].chargedAmount).toBe(100);
    expect(rows()).toEqual([40, 35, 25]);
    expect(db.deletes).toHaveLength(0);
  });

  it('a statement that answers without writing (the figure read back is not the sum): refused, nothing deleted', async () => {
    const [row] = await confirm(A());
    db.statementWritesNothing = true;
    const { status } = await del(row._id);
    expect(status).toBe(502);
    expect(monthBills()[0].chargedAmount).toBe(100);
    expect(rows()).toEqual([40, 35, 25]);
  });

  it('only this expense: another expense of the month keeps its rows', async () => {
    const [row] = await confirm(A());
    await confirm(
      A({
        expenseId: OTHER_EXPENSE,
        expenseName: 'TB-Νερό',
        billingId: '999977103020',
        totalAmount: 30
      })
    );
    await del(row._id);
    expect(rows(DEC, OTHER_EXPENSE)).toEqual([12, 10.5, 7.5]);
    // STATEMENT (26/12/2026): the deletion posts the bill's own expense alone; the other
    // expense is kept by the save (the line above), not by being sent back
    expect(db.posts.at(-1).expenses).toEqual([
      { expenseId: EXPENSE, amount: 0, description: 'TB-Ρεύμα κοινόχρηστων' }
    ]);
  });

  it('a bill with a payment receipt: 422, nothing written', async () => {
    const [row] = await confirm(A());
    db.bills[0].receipts = [{ amount: 100, date: new Date() }];
    const posts = db.posts.length;
    const { status, body } = await del(row._id);
    expect({ status, body }).toEqual({
      status: 422,
      body: { message: RECEIPT, el: true }
    });
    expect(db.posts).toHaveLength(posts);
    expect(monthBills()[0].chargedAmount).toBe(100);
    expect(rows()).toEqual([40, 35, 25]);
  });

  it('a bill with a payment proof or a paid status only: refused the same', async () => {
    const [row] = await confirm(A());
    db.bills[0].paymentProofUrl = 'proof.pdf';
    expect((await del(row._id)).status).toBe(422);
    delete db.bills[0].paymentProofUrl;
    db.bills[0].status = 'paid';
    expect((await del(row._id)).status).toBe(422);
    expect(monthBills()).toHaveLength(1);
  });

  it('a bill recorded WITHOUT charge: deleted, the statement untouched', async () => {
    const [row] = await confirm(A({ chargeThisMonth: false }));
    expect(row.chargedAmount).toBe(0);
    const { status, body } = await del(row._id);
    expect(status).toBe(200);
    expect(body).toMatchObject({ deleted: true, takenBack: 0 });
    expect(db.posts).toHaveLength(0);
    expect(monthBills()).toHaveLength(0);
  });

  it('a legacy bill (no chargedAmount) is read by the legacy rule first: equal to the figure, taken back', async () => {
    db.bills.push({
      _id: LEGACY_1,
      realmId: REALM,
      buildingId: BUILDING,
      expenseId: EXPENSE,
      term: DEC,
      totalAmount: 100,
      status: 'pending',
      receipts: []
    });
    // the month holds 100, written by the panel before chargedAmount existed
    for (const u of db.buildings[BUILDING].units) {
      u.monthlyCharges.push({
        term: DEC,
        expenseId: EXPENSE,
        amount: u.generalThousandths / 10,
        inputAmount: 100,
        description: 'TB-Ρεύμα κοινόχρηστων'
      });
    }
    const { body } = await del(LEGACY_1);
    expect(body).toMatchObject({ takenBack: 100 });
    expect(rows()).toEqual([null, null, null]);
  });

  it('a legacy bill whose amount is not the figure charged nothing: the statement untouched', async () => {
    db.bills.push({
      _id: LEGACY_2,
      realmId: REALM,
      buildingId: BUILDING,
      expenseId: EXPENSE,
      term: DEC,
      totalAmount: 100,
      status: 'pending',
      receipts: []
    });
    for (const u of db.buildings[BUILDING].units) {
      u.monthlyCharges.push({
        term: DEC,
        expenseId: EXPENSE,
        amount: u.generalThousandths / 12.5,
        inputAmount: 80,
        description: 'TB-Ρεύμα κοινόχρηστων'
      });
    }
    const { body } = await del(LEGACY_2);
    expect(body).toMatchObject({ takenBack: 0 });
    expect(db.posts).toHaveLength(0);
    expect(rows()).toEqual([32, 28, 20]);
  });

  it('twice: the second delete changes nothing and answers «not found»', async () => {
    const [row] = await confirm(A());
    await del(row._id);
    const posts = db.posts.length;
    expect(await del(row._id)).toEqual({
      status: 404,
      body: { message: NOT_FOUND, el: true }
    });
    expect(db.posts).toHaveLength(posts);
  });

  it('two deletes at once: one take-back, one answer «not found»', async () => {
    const [first] = await confirm(A());
    await confirm(B({ onOccupied: 'add' }));
    const posts = db.posts.length;
    const answers = await Promise.all([del(first._id), del(first._id)]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 404]);
    expect(db.posts).toHaveLength(posts + 1);
    expect(figure()).toBe(50);
  });

  it('a bill of another organisation is not found', async () => {
    const [row] = await confirm(A());
    expect((await del(row._id, 'r2')).status).toBe(404);
    expect(monthBills()).toHaveLength(1);
  });
});

// ─────────────────────────────────────────────────────────────────────────── B
describe('B — «Αντικατάσταση» with the charge OFF takes the old charge back', () => {
  it('M2: 150 replaced by 80 with the switch off → rows 0, the bill charges 0; then 120 added on → 120', async () => {
    await confirm(A({ totalAmount: 150 }));
    expect(rows()).toEqual([60, 52.5, 37.5]);
    const [row] = await confirm(
      B({ totalAmount: 80, onOccupied: 'replace', chargeThisMonth: false })
    );
    expect(row).toMatchObject({
      totalAmount: 80,
      chargedAmount: 0,
      chargeTakenBack: true,
      replaced: true,
      keptOnRents: []
    });
    expect(rows()).toEqual([null, null, null]);
    expect(linesOf('t1', DEC)).toEqual([]);
    const [added] = await confirm(
      A({
        totalAmount: 120,
        issueDate: '2026-12-20T00:00:00.000Z',
        periodStart: '2026-12-03T00:00:00.000Z',
        periodEnd: '2026-12-19T00:00:00.000Z',
        onOccupied: 'add'
      })
    );
    expect(added).toMatchObject({ charged: true, monthSum: 120 });
    expect(rows()).toEqual([48, 42, 30]);
  });

  it('the take-back is written BEFORE the replacement: when it fails the replace is refused and nothing is written', async () => {
    await confirm(A({ totalAmount: 150 }));
    db.bridgeFails = true;
    const [row] = await confirm(
      B({ totalAmount: 80, onOccupied: 'replace', chargeThisMonth: false })
    );
    expect(row).toMatchObject({ saveFailed: true, status: 422, el: true });
    expect(monthBills().map((b) => [b.totalAmount, b.chargedAmount])).toEqual([
      [150, 150]
    ]);
    expect(rows()).toEqual([60, 52.5, 37.5]);
  });

  it('a replaced bill that charged nothing: the statement untouched, no take-back said', async () => {
    await confirm(A({ totalAmount: 150, chargeThisMonth: false }));
    const [row] = await confirm(
      B({ totalAmount: 80, onOccupied: 'replace', chargeThisMonth: false })
    );
    expect(db.posts).toHaveLength(0);
    expect(row.chargeTakenBack).toBeUndefined();
    expect(row).toMatchObject({ totalAmount: 80, chargedAmount: 0 });
  });

  it('charge on: the replace charges the new amount as before (no take-back)', async () => {
    await confirm(A({ totalAmount: 150 }));
    const [row] = await confirm(B({ totalAmount: 80, onOccupied: 'replace' }));
    expect(row).toMatchObject({
      charged: true,
      chargedAmount: 80,
      monthSum: 80,
      replaced: true
    });
    expect(row.chargeTakenBack).toBeUndefined();
    expect(rows()).toEqual([32, 28, 20]);
  });
});

// ─────────────────────────────────────────────────────────────── E (closed rents)
describe('E — a CLOSED rent keeps its line: the answer names it, never as taken back', () => {
  it('a share carried onto a later OPEN month is gone from that month', async () => {
    // t1's November closed before the bill came: his share went on December, still open
    db.tenants[0].rents[0] = rent(NOV);
    const [row] = await confirm(A({ term: NOV }));
    expect(linesOf('t1', DEC)).toEqual([[40, NOV]]);
    const { body } = await del(row._id);
    expect(body.keptOnRents).toEqual([]);
    expect(linesOf('t1', DEC)).toEqual([]);
  });

  it('the current month paid in full by one tenant: his line stays and is named with its amount and month', async () => {
    const [row] = await confirm(A());
    db.tenants[0].rents[1].payments = [{ amount: 500 }]; // t1 pays December in full
    const { body } = await del(row._id);
    expect(body.keptOnRents).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        propertyId: 'p1',
        amount: 40,
        term: DEC,
        closed: true
      }
    ]);
    expect(linesOf('t1', DEC)).toEqual([[40, null]]); // unchanged
    expect(linesOf('t2', DEC)).toEqual([]); // open: taken back
    // and the outcome does not report it as taken back (no row of it is left to be «billed»)
    expect(body.chargeOutcome).toEqual([]);
  });

  it('a share carried onto a month that was paid since: that month keeps it, named', async () => {
    db.tenants[0].rents[0] = rent(NOV);
    const [row] = await confirm(A({ term: NOV }));
    db.tenants[0].rents[1].payments = [{ amount: 500 }]; // December, holding November's share, paid
    const { body } = await del(row._id);
    expect(body.keptOnRents).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        propertyId: 'p1',
        amount: 40,
        term: DEC,
        closed: true
      }
    ]);
    expect(linesOf('t1', DEC)).toEqual([[40, NOV]]);
  });

  it('a past month (closed whether paid or not): both tenants named', async () => {
    const [row] = await confirm(A({ term: NOV }));
    // November is over: its lines were billed while it was open and are frozen now
    db.tenants[0].rents[0].buildingCharges = [
      { expenseId: EXPENSE, propertyId: 'p1', amount: 40 }
    ];
    db.tenants[0].rents[1].buildingCharges = [];
    db.tenants[1].rents[0].buildingCharges = [
      { expenseId: EXPENSE, propertyId: 'p2', amount: 35 }
    ];
    db.tenants[1].rents[1].buildingCharges = [];
    const { body } = await del(row._id);
    expect(body.keptOnRents).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        propertyId: 'p1',
        amount: 40,
        term: NOV,
        closed: true
      },
      {
        tenantId: 't2',
        tenantName: 'ΔΟΚΙΜΗ ΒΗΤΑ',
        propertyId: 'p2',
        amount: 35,
        term: NOV,
        closed: true
      }
    ]);
    expect(linesOf('t1', NOV)).toEqual([[40, null]]);
  });

  it('two bills, one deleted, a closed rent: it keeps only the deleted bill’s part beyond the share left', async () => {
    const [first] = await confirm(A());
    const [second] = await confirm(B({ onOccupied: 'add' }));
    expect(linesOf('t1', DEC)).toEqual([[60, null]]);
    db.tenants[0].rents[1].payments = [{ amount: 500 }];
    const { body } = await del(second._id);
    expect(body.keptOnRents).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        propertyId: 'p1',
        amount: 20,
        term: DEC,
        closed: true
      }
    ]);
    expect(monthBills().map((b) => b._id)).toEqual([first._id]);
    // then the other one: its own 40 is named, not the 60 the rent keeps in all (the 20 were said)
    const { body: then } = await del(first._id);
    expect(then.keptOnRents).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        propertyId: 'p1',
        amount: 40,
        term: DEC,
        closed: true
      }
    ]);
    expect(linesOf('t1', DEC)).toEqual([[60, null]]);
  });

  it('a closed rent that never took the deleted bill keeps nothing of it: not named', async () => {
    await confirm(A());
    db.tenants[0].rents[1].payments = [{ amount: 500 }]; // closed with A's 40 only
    const [second] = await confirm(B({ onOccupied: 'add' }));
    const { body } = await del(second._id);
    expect(body.keptOnRents).toEqual([]);
  });
});

// ─────────────────────────────────────────────────────────────────────────── D
describe('D — POST /inbox/:id/undo-confirm', () => {
  const parsed = {
    provider: 'deh',
    billingId: SUPPLY,
    totalAmount: 100,
    periodStart: new Date('2026-10-05T00:00:00.000Z'),
    periodEnd: new Date('2026-11-04T00:00:00.000Z'),
    issueDate: new Date('2026-12-05T00:00:00.000Z'),
    dueDate: new Date('2026-12-28T00:00:00.000Z'),
    proposedTerm: DEC
  };
  const item = (extra = {}) => {
    db.items[ITEM] = {
      _id: ITEM,
      realmId: REALM,
      source: 'telegram',
      kind: 'bill',
      status: 'pending',
      parsed: copy(parsed),
      ...extra
    };
  };

  it('right after «Καταχώρηση» (charge on): the month is as before, the card is back, confirming again charges once', async () => {
    item();
    const before = copy(db.tenants);
    const confirmed = await confirmItem({ chargeThisMonth: true });
    expect(confirmed.status).toBe(200);
    expect(db.items[ITEM]).toMatchObject({
      status: 'confirmed',
      confirmed: { billId: confirmed.body._id, as: 'created' }
    });
    expect(rows()).toEqual([40, 35, 25]);
    const { status, body } = await undo();
    expect(status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      item: { _id: ITEM, status: 'pending', parsed: { totalAmount: 100 } },
      keptOnRents: []
    });
    expect(body.item.confirmed).toBeUndefined();
    expect(db.items[ITEM].status).toBe('pending');
    expect(monthBills()).toHaveLength(0);
    expect(rows()).toEqual([null, null, null]);
    expect(db.tenants).toEqual(before);
    const again = await confirmItem({ chargeThisMonth: true });
    expect(again.body).toMatchObject({
      charged: true,
      monthSum: 100,
      monthBills: 1
    });
    expect(monthBills()).toHaveLength(1);
    expect(rows()).toEqual([40, 35, 25]);
  });

  it('a copy-close: nothing but the card back', async () => {
    const [stored] = await confirm(A());
    item();
    const closed = await confirmItem({ chargeThisMonth: true });
    expect(closed.body.copy).toBe(true);
    expect(db.items[ITEM].confirmed).toMatchObject({
      billId: stored._id,
      as: 'copy'
    });
    const posts = db.posts.length;
    const { status } = await undo();
    expect(status).toBe(200);
    expect(db.items[ITEM].status).toBe('pending');
    expect(db.posts).toHaveLength(posts);
    expect(monthBills().map((b) => [b._id, b.chargedAmount])).toEqual([
      [stored._id, 100]
    ]);
    expect(rows()).toEqual([40, 35, 25]);
  });

  it('a stored bill the confirm CHARGED (charge later): its charge is taken back, the bill stays', async () => {
    const [stored] = await confirm(
      A({ chargeThisMonth: false, identityKey: billIdentityKey(parsed) })
    );
    item();
    const charged = await confirmItem({ chargeThisMonth: true });
    expect(charged.body).toMatchObject({ chargedStored: true, charged: true });
    expect(db.items[ITEM].confirmed).toMatchObject({
      billId: stored._id,
      as: 'charged'
    });
    await undo();
    expect(monthBills().map((b) => [b._id, b.chargedAmount])).toEqual([
      [stored._id, 0]
    ]);
    expect(rows()).toEqual([null, null, null]);
    expect(db.items[ITEM].status).toBe('pending');
  });

  it('a replace cannot be undone: 422 with its sentence, nothing changed', async () => {
    await confirm(B());
    item();
    const replaced = await confirmItem({
      chargeThisMonth: true,
      onOccupied: 'replace'
    });
    expect(replaced.body.replaced).toBe(true);
    expect(db.items[ITEM].confirmed.as).toBe('replaced');
    const posts = db.posts.length;
    expect(await undo()).toEqual({
      status: 422,
      body: { message: NO_UNDO_OF_REPLACE, el: true }
    });
    expect(db.items[ITEM].status).toBe('confirmed');
    expect(db.posts).toHaveLength(posts);
    expect(monthBills()).toHaveLength(1);
  });

  it('twice: the second answers what the first did and changes nothing', async () => {
    item();
    await confirmItem({ chargeThisMonth: true });
    await undo();
    const posts = db.posts.length;
    const second = await undo();
    expect(second).toMatchObject({
      status: 200,
      body: { ok: true, already: true, item: { status: 'pending' } }
    });
    expect(db.posts).toHaveLength(posts);
  });

  it('a bill that holds a receipt: 422, the item stays confirmed, nothing changed', async () => {
    item();
    await confirmItem({ chargeThisMonth: true });
    db.bills[0].receipts = [{ amount: 100, date: new Date() }];
    expect(await undo()).toEqual({
      status: 422,
      body: { message: RECEIPT, el: true }
    });
    expect(db.items[ITEM].status).toBe('confirmed');
    expect(rows()).toEqual([40, 35, 25]);
  });

  it('a statement save that fails: the item stays confirmed, the bill and its charge stay', async () => {
    item();
    await confirmItem({ chargeThisMonth: true });
    db.bridgeFails = true;
    expect((await undo()).status).toBe(422);
    expect(db.items[ITEM].status).toBe('confirmed');
    expect(monthBills()).toHaveLength(1);
    expect(monthBills()[0].chargedAmount).toBe(100);
  });

  it('only within the same organisation; an item confirmed before this change has nothing to undo', async () => {
    item();
    await confirmItem({ chargeThisMonth: true });
    expect(await undo(ITEM, 'r2')).toEqual({
      status: 404,
      body: { message: ITEM_GONE, el: true }
    });
    expect(monthBills()).toHaveLength(1);
    item({ status: 'confirmed' }); // no record of what it wrote
    expect(await undo()).toEqual({
      status: 404,
      body: { message: ITEM_GONE, el: true }
    });
  });

  it('a closed rent keeps its charge: the undo names it', async () => {
    item();
    await confirmItem({ chargeThisMonth: true });
    db.tenants[1].rents[1].payments = [{ amount: 500 }];
    const { body } = await undo();
    expect(body.keptOnRents).toEqual([
      {
        tenantId: 't2',
        tenantName: 'ΔΟΚΙΜΗ ΒΗΤΑ',
        propertyId: 'p2',
        amount: 35,
        term: DEC,
        closed: true
      }
    ]);
  });

  // ─────────────────────────────────────────────────────────── REPAIR-1 (the review)
  it('R1 a stale undo: the card of the 100 confirm cannot undo the 180 that replaced it', async () => {
    item();
    const first = await confirmItem({ chargeThisMonth: true });
    expect(first.body.confirmedAs).toBe('created');
    // another window: «Αντικατάσταση» with 180, charge on — the same bill id
    const [replaced] = await confirm(
      A({
        totalAmount: 180,
        issueDate: '2026-12-20T00:00:00.000Z',
        onOccupied: 'replace'
      })
    );
    expect(replaced).toMatchObject({
      _id: first.body._id,
      replaced: true,
      chargedAmount: 180
    });
    const posts = db.posts.length;
    expect(await undo()).toEqual({
      status: 409,
      body: {
        message:
          'Ο λογαριασμός άλλαξε μετά την καταχώρηση. Διαγράψτε τον από τη Μηνιαία Καταχώρηση του κτιρίου.',
        el: true
      }
    });
    expect(db.posts).toHaveLength(posts);
    expect(monthBills().map((b) => [b.totalAmount, b.chargedAmount])).toEqual([
      [180, 180]
    ]);
    expect(rows()).toEqual([72, 63, 45]);
    expect(db.items[ITEM].status).toBe('confirmed');
  });

  it('R2 an OPEN rent the save did not recompute still holds the charge: named, not silent', async () => {
    item();
    await confirmItem({ chargeThisMonth: true });
    db.skipRecompute = 't1';
    const { status, body } = await undo();
    expect(status).toBe(200);
    expect(body.keptOnRents).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        propertyId: 'p1',
        amount: 40,
        term: DEC,
        closed: false
      }
    ]);
    expect(linesOf('t1', DEC)).toEqual([[40, null]]);
  });

  it('R2 the same through DELETE, with a carried share on an open month', async () => {
    const [row] = await confirm(A({ term: NOV }));
    expect(linesOf('t1', DEC)).toEqual([[40, NOV]]);
    db.skipRecompute = 't1';
    const { body } = await del(row._id);
    expect(body.keptOnRents).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        propertyId: 'p1',
        amount: 40,
        term: DEC,
        closed: false
      }
    ]);
    expect(linesOf('t2', DEC)).toEqual([]);
  });

  it('R2 the rents are read back AFTER the save: a rent paid during it is named as closed', async () => {
    item();
    await confirmItem({ chargeThisMonth: true });
    // the save leaves December as it was for t1, and another window's payment closes it
    // while the save runs: read before the save it was open, read after it is closed
    db.skipRecompute = 't1';
    db.duringSave = () => {
      db.tenants[0].rents[1].payments = [{ amount: 500 }];
    };
    const { body } = await undo();
    expect(body.keptOnRents).toEqual([
      expect.objectContaining({
        tenantId: 't1',
        amount: 40,
        term: DEC,
        closed: true
      })
    ]);
  });

  it('R3 two confirms of one card at the same moment: the first one’s record stays, the undo takes back what was charged', async () => {
    item();
    const answers = await Promise.all([
      confirmItem({ chargeThisMonth: true }),
      confirmItem({ chargeThisMonth: true })
    ]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(answers.map((a) => a.body.confirmedAs)).toEqual([
      'created',
      'created'
    ]);
    expect(db.items[ITEM].confirmed).toMatchObject({ as: 'created' });
    expect(monthBills()).toHaveLength(1);
    expect(rows()).toEqual([40, 35, 25]);
    await undo();
    expect(monthBills()).toHaveLength(0);
    expect(rows()).toEqual([null, null, null]);
  });

  it('R5 each confirm answers how the card was recorded', async () => {
    const [stored] = await confirm(
      A({ chargeThisMonth: false, identityKey: billIdentityKey(parsed) })
    );
    item();
    const charged = await confirmItem({ chargeThisMonth: true });
    expect(charged.body.confirmedAs).toBe('charged');
    await undo();
    expect(monthBills().map((b) => [b._id, b.chargedAmount])).toEqual([
      [stored._id, 0]
    ]);
    await confirm(A({ identityKey: billIdentityKey(parsed) }));
    const copied = await confirmItem({ chargeThisMonth: true });
    expect(copied.body).toMatchObject({ copy: true, confirmedAs: 'copy' });
  });
});
