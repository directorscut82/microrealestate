/* eslint-env node, jest */
/**
 * What was paid for an owner's line of an apartment stays with that line (ORDER TAGF).
 *
 * An owner lives only inside a unit (`units[].owners[]`) and every payment he makes is tagged with
 * the key he had that day (`n:<name>|<ΑΦΜ>`, `m:<memberId>`). When the details on his line were
 * corrected (the ΑΦΜ, the ΑΦΜ added, name and ΑΦΜ together, a `memberId` the form drops) or the line
 * was sold, the tag matched nobody: the list, the owner's page, the statement, the e-mail and the SMS
 * divided his payments between the apartment's owners, the next repair edit erased the tag, and the
 * same payment typed again was recorded a second time. Each line now remembers its earlier keys
 * (`formerKeys`, written by the unit form and the Ε9 import); a payment tagged with one of them is
 * read on that line, whoever is on it now, and is recognised when typed again.
 *
 *  1. the line matching (old lines of the unit → the new ones the form sends), as a table;
 *  2. resolveOwnerTag / formerKeysOf with earlier keys;
 *  3. the cases of must-holds 1-8, 10 and 13 through the real `updateUnit`, `updateRepair`,
 *     `saveMonthlyStatement`, `pay` and the readers (the list `all`, the page `one`, and
 *     `buildOwnerStatement`, which the PDF, the e-mail and the SMS print);
 *  4. a payment typed again (must-hold 9) through the real `pay`;
 *  5. the Ε9 functions that stamp an ΑΦΜ in place (must-hold 12);
 *  6. random worlds: owners, payments, line changes and re-divisions.
 * Synthetic data only (ΑΦΜ 9990000xx), invented round amounts.
 */
import { jest } from '@jest/globals';
import moment from 'moment';

const state = { buildings: [] };
let TENANTS = [];
let Building;
let bm;
let om;
let OwnerStatement;
let stableOwnerTxnId;

const plainOf = (d) =>
  JSON.parse(JSON.stringify(d && d.toObject ? d.toObject() : d));
const query = (get, lean = get) => {
  const p = Promise.resolve().then(get);
  p.lean = async () => lean();
  p.select = () => query(get, lean);
  return p;
};
const byId = (q) =>
  state.buildings.find((b) => !q?._id || String(b._id) === String(q._id)) ||
  null;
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
  OwnerStatement = await import('../../../common/src/utils/ownerstatement.ts');
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Building: Object.assign(function () {}, {
        findOne: (q) =>
          query(
            () => byId(q),
            () => plainOf(byId(q))
          ),
        find: () =>
          query(
            () => state.buildings,
            () => state.buildings.map(plainOf)
          ),
        findById: (id) =>
          query(
            () => byId({ _id: id }),
            () => plainOf(byId({ _id: id }))
          ),
        exists: () => query(() => state.buildings.length > 0),
        findOneAndUpdate: (q) => query(() => byId(q))
      }),
      Property: {
        findOne: () => query(() => null),
        find: () => query(() => []),
        findOneAndUpdate: () => query(() => null),
        updateOne: () => query(() => null)
      },
      Tenant: {
        find: (q) => query(() => tenantsFor(q)),
        findOne: () => query(() => null),
        findOneAndUpdate: () => query(() => null),
        updateOne: () => query(() => null)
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
  om = await import('../managers/ownermanager.js');
  ({ stableOwnerTxnId } = await import('../utils/ownerpaymenttxn.js'));
});

beforeEach(() => {
  TENANTS = [];
  state.buildings = [];
});

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
// the current month: a past month is frozen and is not re-divided at all
const TERM = Number(moment.utc().startOf('month').format('YYYYMMDDHH'));
const DAY1 = moment
  .utc()
  .startOf('month')
  .subtract(3, 'day')
  .format('YYYY-MM-DD');
const DAY2 = moment.utc().startOf('month').format('YYYY-MM-DD');
// ownerKeyOf's rule, usable while the tables are built (before the managers are loaded)
const keyOf = (o) =>
  o.memberId
    ? `m:${o.memberId}`
    : `n:${String(o.name || '')
        .trim()
        .toLowerCase()}|${String(o.taxId || '').trim()}`;
const REALM = { _id: 'r1', locale: 'el' };

// ── the persons (synthetic ΑΦΜ of the 9990000xx band) ─────────────────────────────────────────────
const P = (word, taxId, extra = {}) => ({
  type: 'external',
  name: `TAGF ΔΟΚΙΜΗ ${word}`,
  taxId,
  ...extra
});
const A = P('ΑΛΦΑ', '999000011');
const B = P('ΒΗΤΑ', '999000012');
const C = P('ΓΑΜΑ', '999000013');
const D = P('ΔΕΛΤΑ', '999000014');
const at = (o, percentage) => ({ ...o, percentage });

// ── a building as the screens leave it ────────────────────────────────────────────────────────────
let idSeq = 0;
const hex = (n) => String(n).padStart(6, '0');
const oid = (tag) =>
  `aaaaaaaaaaaaaaaa${tag}${hex(++idSeq).slice(-6)}`
    .slice(0, 24)
    .padEnd(24, '0');
const BIDS = [];
// units: [[label, owners[]]]; charge: { repair: cost } or { x: cost } (an owner-only variable
// expense of the month, its statement saved), divided «ίσα» over the units
async function building(units, charge = { repair: 100 }) {
  const bid = oid('b0');
  BIDS.push(bid);
  const doc = new Building({
    _id: bid,
    realmId: 'r1',
    name: `TAGF ΚΤΙΡΙΟ ${BIDS.length}`,
    atakPrefix: '99970',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΑΘΗΝΑ', zipCode: '10001' },
    units: units.map(([label, owners], i) => ({
      _id: oid('c0'),
      atakNumber: `9997${hex(idSeq)}${i}`,
      unitLabel: `TAGF ${label}`,
      propertyId: oid('d0'),
      isManaged: true,
      occupancyType: 'vacant',
      surface: 60,
      floor: 1,
      // the building's thousandths at most 1000 (the unit form refuses more)
      generalThousandths: units.length > 2 ? 300 : 500,
      heatingThousandths: units.length > 2 ? 300 : 500,
      elevatorThousandths: units.length > 2 ? 300 : 500,
      owners,
      monthlyCharges: []
    })),
    expenses:
      charge.x || charge.fx
        ? [
            {
              _id: oid('e0'),
              name: 'TAGF δαπάνη',
              type: 'cleaning',
              amount: 0,
              ownerAmount: charge.fx || 0,
              trackOwnerExpense: true,
              isRecurring: true,
              allocationMethod: 'equal',
              startTerm: TERM
            }
          ]
        : [],
    repairs: charge.repair
      ? [
          {
            _id: oid('f0'),
            title: 'TAGF επισκευή',
            description: '',
            category: 'plumbing',
            status: 'completed',
            urgency: 'normal',
            estimatedCost: charge.repair,
            actualCost: 0,
            chargeableTo: 'owners',
            chargeOwnerWhenVacant: false,
            allocationMethod: 'equal',
            chargeTerm: TERM,
            affectedUnitIds: []
          }
        ]
      : [],
    ownerMonthlyExpenses: []
  });
  doc.save = async () => doc;
  state.buildings.push(doc);
  doc.__charge = charge;
  // { x | fx, on: 'Μ1' }: the expense charged to that apartment alone
  if (charge.on) onlyOn(doc, charge.on);
  if (charge.repair)
    await bm._distributeRepairCharge(doc, doc.repairs[0], 'r1');
  else if (charge.fx) await bm._recomputeVacantOwnerCharges(doc, 'r1', TERM);
  else expect(await saveStatement(doc)).toBe(200);
  return doc;
}
function onlyOn(doc, label) {
  doc.expenses[0].allocationMethod = 'single_unit';
  doc.expenses[0].customAllocations = [
    { propertyId: String(unitOf(doc, label).propertyId), value: 1 }
  ];
}
const unitOf = (doc, label) =>
  doc.units.find((u) => u.unitLabel === `TAGF ${label}`);
const res = () => {
  const r = { body: null, code: 200 };
  r.json = (b) => ((r.body = b), r);
  r.status = (c) => ((r.code = c), r);
  return r;
};
async function call(fn, req) {
  const out = res();
  try {
    await fn(req, out);
  } catch (e) {
    return { code: e.status || 500, body: { message: e.message } };
  }
  return out;
}
// «Επεξεργασία μονάδας» → save: the form's fields and the owner rows as the form keeps them
// (UnitList.js: name/taxId/percentage/phone/email/iban — no type, no memberId, no formerKeys)
const formOwner = (o) => ({
  name: o.name,
  taxId: o.taxId || '',
  percentage: o.percentage,
  phone: o.phone || '',
  email: o.email || '',
  iban: o.iban || '',
  ...(o.formerKeys ? { formerKeys: o.formerKeys } : {})
});
async function saveUnit(doc, label, owners) {
  const u = unitOf(doc, label);
  const body = {
    atakNumber: u.atakNumber,
    floor: u.floor,
    unitLabel: u.unitLabel,
    surface: u.surface,
    generalThousandths: u.generalThousandths,
    heatingThousandths: u.heatingThousandths,
    elevatorThousandths: u.elevatorThousandths,
    isManaged: true,
    occupancyType: u.occupancyType,
    owners: owners.map(formOwner),
    _id: String(u._id)
  };
  return (
    await call(bm.updateUnit, {
      realm: REALM,
      params: { id: String(doc._id), unitId: String(u._id) },
      body
    })
  ).code;
}
// the repair form (RepairList.js onSubmit: the whole form + _id), some fields changed
async function editRepair(doc, changes = { title: 'TAGF επισκευή σωλήνα' }) {
  const r = doc.repairs[0].toObject();
  const body = {
    title: r.title,
    description: r.description || '',
    category: r.category,
    status: r.status,
    urgency: r.urgency || 'normal',
    estimatedCost: r.estimatedCost,
    actualCost: r.actualCost || 0,
    chargeableTo: r.chargeableTo,
    chargeOwnerWhenVacant: !!r.chargeOwnerWhenVacant,
    allocationMethod: r.allocationMethod,
    chargeTerm: Number(r.chargeTerm),
    contractorId: '',
    completionDate: '',
    invoiceDocumentId: null,
    affectedUnitIds: (r.affectedUnitIds || []).map(String),
    _id: String(r._id),
    ...changes
  };
  return (
    await call(bm.updateRepair, {
      realm: REALM,
      params: { id: String(doc._id), repairId: String(r._id) },
      body
    })
  ).code;
}
// «Μηνιαία Καταχώρηση» → save: the owner-only expense of the month (MonthlyStatement.js)
async function saveStatement(doc) {
  const e = doc.expenses[0];
  return (
    await call(bm.saveMonthlyStatement, {
      realm: REALM,
      params: { id: String(doc._id) },
      body: {
        term: String(TERM),
        expenses: [],
        ownerExpenses: [
          {
            expenseId: String(e._id),
            amount: doc.__charge.x,
            description: e.name
          }
        ]
      }
    })
  ).code;
}
const redivide = (doc) =>
  doc.__charge.repair ? editRepair(doc) : saveStatement(doc);
// a payment as the owner payment window sends it (its own idempotency id, from the page's key)
const typed = (key, amount, date, reference, allocation) => {
  const base = {
    date,
    amount,
    type: 'transfer',
    reference,
    description: '',
    ...(allocation ? { allocation } : {})
  };
  return { ...base, txnId: stableOwnerTxnId(key, base) };
};
async function pay(key, payment) {
  const r = await call(om.pay, {
    realm: REALM,
    params: { ownerKey: key },
    body: { payment }
  });
  return {
    code: r.code,
    already: !!r.body?.alreadyRecorded,
    allocated: r.body?.allocatedTotal ?? null
  };
}
// the charge of an owner on one apartment, as his page lists it («Συγκεκριμένη χρέωση»)
async function chargeOf(key, doc, label) {
  const r = await call(om.one, { realm: REALM, params: { ownerKey: key } });
  const pid = String(unitOf(doc, label).propertyId);
  return (r.body?.charges || []).find(
    (c) => String(c.propertyId) === pid && c.outstanding > 0.005
  );
}

// ── the readers: the list, the owner's page, the statement (PDF / e-mail / SMS) ─────────────────────
// charged / paid / owes; the three must agree, and the figure is returned once
const fig = (a, p, o) => `${r2(a)}/${r2(p)}/${r2(o)}`;
async function read(owner) {
  const key = typeof owner === 'string' ? owner : keyOf(owner);
  const list = await call(om.all, { realm: REALM, query: {} });
  const row = (list.body || []).find((x) => x.ownerKey === key);
  const page = await call(om.one, { realm: REALM, params: { ownerKey: key } });
  const s = OwnerStatement.buildOwnerStatement(
    state.buildings.map(plainOf),
    key,
    [TERM]
  );
  const l = row
    ? fig(row.totalAmount, row.totalPaid, row.totalOutstanding)
    : 'absent';
  const pg =
    page.code === 200
      ? fig(
          page.body.totalAmount,
          page.body.totalPaid,
          page.body.totalOutstanding
        )
      : 'absent';
  const st = row
    ? fig(s.totals.amount, s.totals.paid, Math.max(0, s.totals.outstanding))
    : 'absent';
  expect({ page: pg, statement: st }).toEqual({ page: l, statement: l });
  return l;
}
const readAll = async (owners) => {
  const out = [];
  for (const o of owners) out.push(await read(o));
  return out;
};
// every payment stored: [cash, tag, txnId, date, reference] — never rewritten
const payments = () =>
  state.buildings
    .flatMap((b) =>
      plainOf(b).ownerMonthlyExpenses.flatMap((r) => r.payments || [])
    )
    .map((p) => [
      r2(p.amount),
      p.ownerKey || null,
      p.txnId || null,
      p.date ? new Date(p.date).toISOString().slice(0, 10) : null,
      p.reference
    ])
    .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
const cash = () => r2(payments().reduce((s, p) => s + p[0], 0));
const linesOf = (doc, label) => plainOf(unitOf(doc, label)).owners;

// ══ 1. the line matching ════════════════════════════════════════════════════════════════════════════
describe('the lines of a unit, old to new: (1) key, (2) ΑΦΜ, (3) name, (4) what is left, in order', () => {
  const k = keyOf;
  const fix = (o, patch) => ({ ...o, ...patch });
  const A2 = fix(A, { taxId: '999000021' }); // A's ΑΦΜ corrected
  const An = fix(A, { name: 'TAGF ΔΟΚΙΜΗ ΑΛΦΑΣ' }); // A's name corrected
  const Anx = fix(A, { name: 'TAGF ΔΟΚΙΜΗ ΑΛΦΑΣ', taxId: '999000021' }); // both
  const B2 = fix(B, { taxId: '999000022' });
  const Bn = fix(B, { name: 'TAGF ΔΟΚΙΜΗ ΒΗΤΑΣ' });
  const Bnx = fix(B, { name: 'TAGF ΔΟΚΙΜΗ ΒΗΤΑΣ', taxId: '999000022' });
  const formers = (oldL, newL) =>
    bm._ownersKeepingTheirLines(oldL, newL).map((o) => o.formerKeys || []);
  const table = [
    ['unchanged', [A, B], [A, B], [[], []]],
    ['(3) the ΑΦΜ corrected: the same name', [A, B], [A2, B], [[k(A)], []]],
    ['(2) the name corrected: the same ΑΦΜ', [A, B], [An, B], [[k(A)], []]],
    ['(4) name and ΑΦΜ together: what is left', [A, B], [Anx, B], [[k(A)], []]],
    [
      "(4) a sale: the buyer takes the seller's line",
      [A, B],
      [D, B],
      [[k(A)], []]
    ],
    ['swapped: matched by key', [A, B], [B, A], [[], []]],
    ['a line added: it has no earlier key', [A, B], [A, B, C], [[], [], []]],
    ['a line removed: its key goes with it', [A, B], [B], [[]]],
    ['two changed at once', [A, B], [A2, Bn], [[k(A)], [k(B)]]],
    ['both changed fully: by position', [A, B], [Anx, Bnx], [[k(A)], [k(B)]]],
    [
      '(4) in order: first left-over old with first left-over new',
      [A, B, C],
      [Bnx, C, Anx],
      [[k(A)], [], [k(B)]]
    ],
    // the ΑΦΜ of A, the name of B: (2) is tried before (3)
    ['(2) before (3)', [A, B], [fix(B, { taxId: A.taxId })], [[k(A)]]],
    // B's ΑΦΜ corrected, a stranger in A's place, listed first: (3) before (4)
    ['(3) before (4)', [A, B], [B2, D], [[k(B)], [k(A)]]],
    // two keys with one ΑΦΜ: the equal key is (1)
    ['(1) before (2)', [A, An], [An], [[]]],
    [
      'one person named twice (a duplicate key), the second line corrected',
      [A, A],
      [A, A2],
      [[], [k(A)]]
    ],
    ['a removed line among changed ones', [A, B, C], [A2, C], [[k(A)], []]]
  ];
  it.each(table)('%s', (_n, oldL, newL, want) => {
    expect(formers(oldL, newL)).toEqual(want);
  });
  it('a matched line carries the earlier keys of the old one, once, never its own', () => {
    const k0 = 'n:tagf δοκιμη αλφα|999000099';
    const old = [{ ...A, formerKeys: [k0, k0] }];
    expect(formers(old, [A2])).toEqual([[k0, k(A)]]);
    // a window opened before the correction sends the OLD details again
    expect(formers([{ ...A2, formerKeys: [k(A)] }], [A])).toEqual([[k(A2)]]);
    // unchanged: what it had, nothing added
    expect(formers([{ ...A2, formerKeys: [k(A)] }], [A2])).toEqual([[k(A)]]);
  });
  it('what the request sends for formerKeys is not read', () => {
    const out = bm._ownersKeepingTheirLines(
      [A],
      [
        { ...A, formerKeys: ['n:x|999000098'] },
        { ...C, formerKeys: [k(A)] }
      ]
    );
    expect(out.map((o) => o.formerKeys || [])).toEqual([[], []]);
    expect(Object.prototype.hasOwnProperty.call(out[0], 'formerKeys')).toBe(
      false
    );
  });
  it('a line that never changed has no formerKeys field at all', () => {
    for (const o of bm._ownersKeepingTheirLines([A, B], [A, B]))
      expect(Object.prototype.hasOwnProperty.call(o, 'formerKeys')).toBe(false);
  });
});

// ══ 2. resolveOwnerTag with the earlier keys ═══════════════════════════════════════════════════════
describe('resolveOwnerTag and formerKeysOf', () => {
  const kA = 'n:tagf δοκιμη αλφα|999000011';
  const kA2 = 'n:tagf δοκιμη αλφα|999000021';
  const kB = 'n:tagf δοκιμη βητα|999000012';
  const kD = 'n:tagf δοκιμη δελτα|999000014';
  it('a tag that is an earlier key of exactly one current owner is that owner', () => {
    expect(
      OwnerStatement.resolveOwnerTag(kA, [kA2, kB], new Map([[kA2, [kA]]]))
    ).toBe(kA2);
    expect(
      OwnerStatement.resolveOwnerTag(kA, [kD, kB], new Map([[kD, [kA]]]))
    ).toBe(kD);
  });
  it('the equal key comes first', () => {
    expect(
      OwnerStatement.resolveOwnerTag(kA, [kA, kD], new Map([[kD, [kA]]]))
    ).toBe(kA);
  });
  it('the earlier key comes before the same ΑΦΜ', () => {
    // A sold his line to D and is, under a corrected name, on the apartment still
    const kAn = 'n:tagf δοκιμη αλφας|999000011';
    expect(
      OwnerStatement.resolveOwnerTag(kA, [kAn, kD], new Map([[kD, [kA]]]))
    ).toBe(kD);
  });
  it('two current owners claiming it: not matched by this rule (the ΑΦΜ rule still applies)', () => {
    const two = new Map([
      [kA2, [kA]],
      [kD, [kA]]
    ]);
    expect(OwnerStatement.resolveOwnerTag(kA, [kA2, kD], two)).toBeNull();
    const kAn = 'n:tagf δοκιμη αλφας|999000011';
    expect(
      OwnerStatement.resolveOwnerTag(
        kA,
        [kAn, kD, kB],
        new Map([
          [kD, [kA]],
          [kB, [kA]]
        ])
      )
    ).toBe(kAn);
  });
  it('a claimant that is not a current owner of the set does not count', () => {
    expect(
      OwnerStatement.resolveOwnerTag(kA, [kB], new Map([[kD, [kA]]]))
    ).toBeNull();
  });
  it('without earlier keys it answers as before', () => {
    expect(OwnerStatement.resolveOwnerTag(kA, [kA2, kB])).toBeNull();
    expect(OwnerStatement.resolveOwnerTag(kA, [kA2, kB], new Map())).toBeNull();
    expect(OwnerStatement.resolveOwnerTag(kA, [kA2, kB], null)).toBeNull();
  });
  it('formerKeysOf: by current key, once each, never the key itself, merged for one key named twice', () => {
    const m = OwnerStatement.formerKeysOf([
      { ...A, taxId: '999000021', formerKeys: [kA, kA, '', kA2] },
      { ...A, taxId: '999000021', formerKeys: ['n:x|1'] },
      { ...B },
      { name: '', taxId: '', formerKeys: [kA] }
    ]);
    expect([...m.entries()]).toEqual([[kA2, [kA, 'n:x|1']]]);
    expect(OwnerStatement.formerKeysOf(undefined).size).toBe(0);
  });
  it('taggedPaymentsByOwner reads an earlier key on its line', () => {
    const { byKey, total } = OwnerStatement.taggedPaymentsByOwner(
      [
        { amount: 50, ownerKey: kA },
        { amount: 30, ownerKey: kB }
      ],
      [kA2, kB],
      new Map([[kA2, [kA]]])
    );
    expect([byKey.get(kA2), byKey.get(kB), total]).toEqual([50, 30, 80]);
  });
});

// ══ 3. the cases, through the doors and the readers ════════════════════════════════════════════════
// (b) A / B 50 / 50 on Μ1, A paid 50, B 30
async function caseB(charge = { repair: 100 }) {
  const doc = await building([['Μ1', [at(A, 50), at(B, 50)]]], charge);
  const pa = typed(keyOf(A), 50, DAY2, 'TAGF-ΑΝΑΦ-A');
  const pb = typed(keyOf(B), 30, DAY1, 'TAGF-ΑΝΑΦ-B');
  expect((await pay(keyOf(A), pa)).code).toBe(200);
  expect((await pay(keyOf(B), pb)).code).toBe(200);
  return { doc, pa, pb };
}
const A2 = { ...A, taxId: '999000021' };

describe("must-hold 1 — (b) A's ΑΦΜ corrected: A 50 / 50 / 0 and B 50 / 30 / 20 everywhere", () => {
  it('a repair: after the save, after a title edit, after a tenant moves in and out', async () => {
    const { doc } = await caseB();
    expect(await readAll([A, B])).toEqual(['50/50/0', '50/30/20']);
    const before = payments();
    expect(await saveUnit(doc, 'Μ1', [at(A2, 50), at(B, 50)])).toBe(200);
    expect(await readAll([A2, B])).toEqual(['50/50/0', '50/30/20']);
    expect(linesOf(doc, 'Μ1').map((o) => o.formerKeys || [])).toEqual([
      [keyOf(A)],
      []
    ]);
    expect(await read(A)).toBe('absent');
    expect(await editRepair(doc)).toBe(200);
    expect(await readAll([A2, B])).toEqual(['50/50/0', '50/30/20']);
    // a tenant moves in and out (the repair is the owners': it is re-divided, nothing moves)
    const pid = String(unitOf(doc, 'Μ1').propertyId);
    TENANTS = [
      {
        _id: oid('a1'),
        realmId: 'r1',
        name: 'TAGF ΕΝΟΙΚΟΣ',
        beginDate: new Date('2025-01-01T00:00:00Z'),
        endDate: new Date('2028-12-31T00:00:00Z'),
        terminationDate: null,
        rents: [],
        properties: [
          {
            propertyId: pid,
            entryDate: new Date('2025-01-01T00:00:00Z'),
            exitDate: new Date('2028-12-31T00:00:00Z')
          }
        ]
      }
    ];
    await bm.redistributeRepairsForProperties('r1', [pid]);
    TENANTS = [];
    await bm.redistributeRepairsForProperties('r1', [pid]);
    expect(await readAll([A2, B])).toEqual(['50/50/0', '50/30/20']);
    // each payment keeps its tag as stored, its txnId, date and reference
    expect(payments()).toEqual(before);
  });
  it('an expense: after the save and after the statement is saved again', async () => {
    const { doc } = await caseB({ x: 100 });
    const before = payments();
    expect(await saveUnit(doc, 'Μ1', [at(A2, 50), at(B, 50)])).toBe(200);
    expect(await readAll([A2, B])).toEqual(['50/50/0', '50/30/20']);
    expect(await saveStatement(doc)).toBe(200);
    expect(await readAll([A2, B])).toEqual(['50/50/0', '50/30/20']);
    expect(payments()).toEqual(before);
  });
});

describe('must-hold 2 — (d) name and ΑΦΜ in one save, (e) ΑΦΜ added, (k) a memberId dropped: 50 / 30', () => {
  it('(d)', async () => {
    const { doc } = await caseB();
    const Ad = { ...A, name: 'TAGF ΔΟΚΙΜΗ ΑΛΦΑ ΔΙΟΡΘ', taxId: '999000021' };
    expect(await saveUnit(doc, 'Μ1', [at(Ad, 50), at(B, 50)])).toBe(200);
    expect(await readAll([Ad, B])).toEqual(['50/50/0', '50/30/20']);
    expect(await editRepair(doc)).toBe(200);
    expect(await readAll([Ad, B])).toEqual(['50/50/0', '50/30/20']);
  });
  it('(e)', async () => {
    const A0 = { ...A, taxId: '' };
    const doc = await building([['Μ1', [at(A0, 50), at(B, 50)]]]);
    expect(
      (await pay(keyOf(A0), typed(keyOf(A0), 50, DAY2, 'TAGF-E-A'))).code
    ).toBe(200);
    expect(
      (await pay(keyOf(B), typed(keyOf(B), 30, DAY1, 'TAGF-E-B'))).code
    ).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(A, 50), at(B, 50)])).toBe(200);
    expect(await readAll([A, B])).toEqual(['50/50/0', '50/30/20']);
    expect(await editRepair(doc)).toBe(200);
    expect(await readAll([A, B])).toEqual(['50/50/0', '50/30/20']);
  });
  it('(k)', async () => {
    const Am = { ...A, type: 'member', memberId: 'tagfmember01' };
    const doc = await building([['Μ1', [at(Am, 50), at(B, 50)]]]);
    expect(
      (await pay(keyOf(Am), typed(keyOf(Am), 50, DAY2, 'TAGF-K-A'))).code
    ).toBe(200);
    expect(
      (await pay(keyOf(B), typed(keyOf(B), 30, DAY1, 'TAGF-K-B'))).code
    ).toBe(200);
    // the form keeps no memberId: saved unchanged, the key goes from m: to n:
    expect(await saveUnit(doc, 'Μ1', [at(A, 50), at(B, 50)])).toBe(200);
    expect(linesOf(doc, 'Μ1')[0].formerKeys).toEqual(['m:tagfmember01']);
    expect(await readAll([A, B])).toEqual(['50/50/0', '50/30/20']);
    expect(await editRepair(doc)).toBe(200);
    expect(await readAll([A, B])).toEqual(['50/50/0', '50/30/20']);
  });
});

describe("must-hold 3 — (c) A owns Μ1 and half of Μ2; A 12 and B 4 on Μ2; B's ΑΦΜ corrected", () => {
  it('A 45 / 12 / 33 and B 15 / 4 / 11 after the save and after a title edit', async () => {
    const doc = await building(
      [
        ['Μ1', [at(A, 100)]],
        ['Μ2', [at(A, 50), at(B, 50)]]
      ],
      { repair: 60 }
    );
    for (const [o, amount, ref] of [
      [A, 12, 'TAGF-C-A'],
      [B, 4, 'TAGF-C-B']
    ]) {
      const ch = await chargeOf(keyOf(o), doc, 'Μ2');
      const r = await pay(
        keyOf(o),
        typed(keyOf(o), amount, DAY2, ref, [
          { ownerExpenseId: ch.ownerExpenseId, amount }
        ])
      );
      expect(r.code).toBe(200);
    }
    expect(await readAll([A, B])).toEqual(['45/12/33', '15/4/11']);
    const B2 = { ...B, taxId: '999000022' };
    expect(await saveUnit(doc, 'Μ2', [at(A, 50), at(B2, 50)])).toBe(200);
    expect(await readAll([A, B2])).toEqual(['45/12/33', '15/4/11']);
    expect(await editRepair(doc)).toBe(200);
    expect(await readAll([A, B2])).toEqual(['45/12/33', '15/4/11']);
  });
});

describe("must-hold 4 — a sale: the buyer's line holds what was paid for it", () => {
  it('(f) A 30, B 30, A replaced by D: D 50 / 30 / 20, B 50 / 30 / 20, unchanged by re-divisions', async () => {
    const doc = await building([['Μ1', [at(A, 50), at(B, 50)]]]);
    expect(
      (await pay(keyOf(A), typed(keyOf(A), 30, DAY2, 'TAGF-F-A'))).code
    ).toBe(200);
    expect(
      (await pay(keyOf(B), typed(keyOf(B), 30, DAY1, 'TAGF-F-B'))).code
    ).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(D, 50), at(B, 50)])).toBe(200);
    expect(await readAll([D, B, A])).toEqual([
      '50/30/20',
      '50/30/20',
      'absent'
    ]);
    expect(await editRepair(doc)).toBe(200);
    expect(await editRepair(doc, { title: 'TAGF επισκευή ξανά' })).toBe(200);
    expect(await readAll([D, B])).toEqual(['50/30/20', '50/30/20']);
  });
  it('A 50, B 30, A replaced by D: D 50 paid, B 30', async () => {
    const { doc } = await caseB();
    expect(await saveUnit(doc, 'Μ1', [at(D, 50), at(B, 50)])).toBe(200);
    expect(await readAll([D, B])).toEqual(['50/50/0', '50/30/20']);
    expect(await editRepair(doc)).toBe(200);
    expect(await readAll([D, B])).toEqual(['50/50/0', '50/30/20']);
  });
  it("(f2) a buyer with the seller's name (another ΑΦΜ): the same", async () => {
    const { doc } = await caseB();
    const Dn = { ...A, taxId: '999000024' };
    expect(await saveUnit(doc, 'Μ1', [at(Dn, 50), at(B, 50)])).toBe(200);
    expect(await readAll([Dn, B])).toEqual(['50/50/0', '50/30/20']);
    expect(await editRepair(doc)).toBe(200);
    expect(await readAll([Dn, B])).toEqual(['50/50/0', '50/30/20']);
  });
});

describe('must-hold 5 — namesakes', () => {
  const G1 = P('ΖΗΤΑ', '999000031');
  const G2 = P('ΖΗΤΑ', '999000032');
  const G1x = { ...G1, taxId: '999000033' };
  it("(g1) two namesakes on one apartment, G1's ΑΦΜ corrected: G1 50, G2 30", async () => {
    const doc = await building([['Μ1', [at(G1, 50), at(G2, 50)]]]);
    expect(
      (await pay(keyOf(G1), typed(keyOf(G1), 50, DAY2, 'TAGF-G-1'))).code
    ).toBe(200);
    expect(
      (await pay(keyOf(G2), typed(keyOf(G2), 30, DAY1, 'TAGF-G-2'))).code
    ).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(G1x, 50), at(G2, 50)])).toBe(200);
    expect(await readAll([G1x, G2])).toEqual(['50/50/0', '50/30/20']);
    expect(await editRepair(doc)).toBe(200);
    expect(await readAll([G1x, G2])).toEqual(['50/50/0', '50/30/20']);
  });
  it('(g2) G1 with B on Μ1, the namesake G2 alone on Μ2: G1 50, B 30, G2 40', async () => {
    const doc = await building(
      [
        ['Μ1', [at(G1, 50), at(B, 50)]],
        ['Μ2', [at(G2, 100)]]
      ],
      { repair: 200 }
    );
    const ch = await chargeOf(keyOf(G1), doc, 'Μ1');
    expect(
      (
        await pay(
          keyOf(G1),
          typed(keyOf(G1), 50, DAY2, 'TAGF-G2-1', [
            { ownerExpenseId: ch.ownerExpenseId, amount: 50 }
          ])
        )
      ).code
    ).toBe(200);
    expect(
      (await pay(keyOf(B), typed(keyOf(B), 30, DAY1, 'TAGF-G2-B'))).code
    ).toBe(200);
    expect(
      (await pay(keyOf(G2), typed(keyOf(G2), 40, DAY1, 'TAGF-G2-2'))).code
    ).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(G1x, 50), at(B, 50)])).toBe(200);
    expect(await readAll([G1x, B, G2])).toEqual([
      '50/50/0',
      '50/30/20',
      '100/40/60'
    ]);
    expect(await editRepair(doc)).toBe(200);
    expect(await readAll([G1x, B, G2])).toEqual([
      '50/50/0',
      '50/30/20',
      '100/40/60'
    ]);
  });
});

describe('must-hold 6 — (h) H with B on one building, alone on another; corrected on the first only', () => {
  it("on the first H's 50 stay his and B's 30; two rows on the list", async () => {
    const H = P('ΗΤΑ', '999000041');
    const Hx = { ...H, taxId: '999000042' };
    const k1 = await building([['Μ1', [at(H, 50), at(B, 50)]]], {
      repair: 100
    });
    const k2 = await building([['Μ9', [at(H, 100)]]], { repair: 40 });
    const c1 = await chargeOf(keyOf(H), k1, 'Μ1');
    expect(
      (
        await pay(
          keyOf(H),
          typed(keyOf(H), 50, DAY2, 'TAGF-H-1', [
            { ownerExpenseId: c1.ownerExpenseId, amount: 50 }
          ])
        )
      ).code
    ).toBe(200);
    expect(
      (await pay(keyOf(B), typed(keyOf(B), 30, DAY1, 'TAGF-H-B'))).code
    ).toBe(200);
    const c9 = await chargeOf(keyOf(H), k2, 'Μ9');
    expect(
      (
        await pay(
          keyOf(H),
          typed(keyOf(H), 30, DAY1, 'TAGF-H-9', [
            { ownerExpenseId: c9.ownerExpenseId, amount: 30 }
          ])
        )
      ).code
    ).toBe(200);
    expect(await saveUnit(k1, 'Μ1', [at(Hx, 50), at(B, 50)])).toBe(200);
    expect(await readAll([Hx, H, B])).toEqual([
      '50/50/0',
      '40/30/10',
      '50/30/20'
    ]);
    expect(await editRepair(k1)).toBe(200);
    expect(await editRepair(k2)).toBe(200);
    expect(await readAll([Hx, H, B])).toEqual([
      '50/50/0',
      '40/30/10',
      '50/30/20'
    ]);
  });
});

describe('must-hold 7 — a chain: name, then ΑΦΜ, then sold', () => {
  it("what A paid is read on D's line; formerKeys holds both earlier keys once", async () => {
    const { doc } = await caseB();
    const An = { ...A, name: 'TAGF ΔΟΚΙΜΗ ΑΛΦΑΣ' };
    const Anx = { ...An, taxId: '999000021' };
    expect(await saveUnit(doc, 'Μ1', [at(An, 50), at(B, 50)])).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(Anx, 50), at(B, 50)])).toBe(200);
    expect(linesOf(doc, 'Μ1')[0].formerKeys).toEqual([keyOf(A), keyOf(An)]);
    expect(await readAll([Anx, B])).toEqual(['50/50/0', '50/30/20']);
    expect(await saveUnit(doc, 'Μ1', [at(D, 50), at(B, 50)])).toBe(200);
    expect(linesOf(doc, 'Μ1')[0].formerKeys).toEqual([
      keyOf(A),
      keyOf(An),
      keyOf(Anx)
    ]);
    expect(await readAll([D, B])).toEqual(['50/50/0', '50/30/20']);
    expect(await editRepair(doc)).toBe(200);
    expect(await readAll([D, B])).toEqual(['50/50/0', '50/30/20']);
  });
});

describe('must-hold 8 — as before', () => {
  it('(n) a name corrected: 50 / 30', async () => {
    const { doc } = await caseB();
    const An = { ...A, name: 'TAGF ΔΟΚΙΜΗ ΑΛΦΑ ΔΙΟΡΘ' };
    expect(await saveUnit(doc, 'Μ1', [at(An, 50), at(B, 50)])).toBe(200);
    expect(await readAll([An, B])).toEqual(['50/50/0', '50/30/20']);
  });
  it('(p) a percentage changed: the paid stay, the owes follow the shares', async () => {
    const { doc } = await caseB();
    expect(await saveUnit(doc, 'Μ1', [at(A, 60), at(B, 40)])).toBe(200);
    expect(linesOf(doc, 'Μ1').some((o) => o.formerKeys)).toBe(false);
    expect(await readAll([A, B])).toEqual(['60/50/10', '40/30/10']);
  });
  it("(r) an owner removed, B stays at 50 %: the row's cash is B's, as before", async () => {
    const { doc } = await caseB();
    expect(await saveUnit(doc, 'Μ1', [at(B, 50)])).toBe(200);
    expect(await readAll([B, A])).toEqual(['50/80/0', 'absent']);
  });
  it('(r2) A, B, C 50 / 25 / 25; A removed, B and C 50 / 50: divided, as before', async () => {
    const doc = await building([['Μ1', [at(A, 50), at(B, 25), at(C, 25)]]]);
    expect(
      (await pay(keyOf(A), typed(keyOf(A), 50, DAY2, 'TAGF-R2-A'))).code
    ).toBe(200);
    expect(
      (await pay(keyOf(B), typed(keyOf(B), 20, DAY1, 'TAGF-R2-B'))).code
    ).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(B, 50), at(C, 50)])).toBe(200);
    expect(await readAll([B, C])).toEqual(['50/35/15', '50/35/15']);
  });
  it('(s) the second spelling of one person merged: one key', async () => {
    const As = { ...A, name: 'TAGF ΔΟΚΙΜΗ ΆΛΦΑ' };
    const doc = await building([
      ['Μ1', [at(A, 100)]],
      ['Μ2', [at(As, 100)]]
    ]);
    const ch = await chargeOf(keyOf(A), doc, 'Μ1');
    expect(
      (
        await pay(
          keyOf(A),
          typed(keyOf(A), 30, DAY2, 'TAGF-S-A', [
            { ownerExpenseId: ch.ownerExpenseId, amount: 30 }
          ])
        )
      ).code
    ).toBe(200);
    expect(await readAll([A, As])).toEqual(['50/30/20', '50/0/50']);
    expect(await saveUnit(doc, 'Μ2', [at(A, 100)])).toBe(200);
    expect(await readAll([A])).toEqual(['100/30/70']);
  });
  it("(i) the cancelled repair's credit row with the correction: 0 / 50 / 0 and 0 / 30 / 0", async () => {
    const { doc } = await caseB();
    expect(await editRepair(doc, { status: 'cancelled' })).toBe(200);
    expect(await readAll([A, B])).toEqual(['0/50/0', '0/30/0']);
    expect(await saveUnit(doc, 'Μ1', [at(A2, 50), at(B, 50)])).toBe(200);
    expect(await readAll([A2, B])).toEqual(['0/50/0', '0/30/0']);
    const s = OwnerStatement.buildOwnerStatement(
      state.buildings.map(plainOf),
      keyOf(A2),
      [TERM]
    );
    expect(r2(s.totals.paid)).toBe(50);
  });
});

// ══ 4. a payment typed again ═══════════════════════════════════════════════════════════════════════
describe('must-hold 9 — the payer types the identical payment on his new page', () => {
  // the window derives the id from the page's (new) key and what is typed
  const again = (p, key) => {
    const { txnId: _t, ...base } = p;
    void _t;
    return { ...base, txnId: stableOwnerTxnId(key, base) };
  };
  const cases = {
    b: (doc) => saveUnit(doc, 'Μ1', [at(A2, 50), at(B, 50)]).then(() => A2),
    d: (doc) => {
      const Ad = { ...A, name: 'TAGF ΔΟΚΙΜΗ ΑΛΦΑ ΔΙΟΡΘ', taxId: '999000021' };
      return saveUnit(doc, 'Μ1', [at(Ad, 50), at(B, 50)]).then(() => Ad);
    }
  };
  for (const [name, change] of Object.entries(cases)) {
    it(`(${name}) automatic: recognised, nothing written; after a title edit still; B's own throughout`, async () => {
      const { doc, pa, pb } = await caseB({ repair: 200 });
      const now = await change(doc);
      const before = payments();
      expect(await pay(keyOf(now), again(pa, keyOf(now)))).toMatchObject({
        code: 200,
        already: true
      });
      expect(await pay(keyOf(B), pb)).toMatchObject({
        code: 200,
        already: true
      });
      expect(payments()).toEqual(before);
      expect(await editRepair(doc)).toBe(200);
      expect(await pay(keyOf(now), again(pa, keyOf(now)))).toMatchObject({
        code: 200,
        already: true
      });
      expect(await pay(keyOf(B), pb)).toMatchObject({
        code: 200,
        already: true
      });
      expect(cash()).toBe(80);
    });
  }
  it('(a) a sole owner, ΑΦΜ corrected: recognised', async () => {
    const doc = await building([['Μ1', [at(A, 100)]]]);
    const pa = typed(keyOf(A), 60, DAY2, 'TAGF-J-A');
    expect((await pay(keyOf(A), pa)).code).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(A2, 100)])).toBe(200);
    expect(await pay(keyOf(A2), again(pa, keyOf(A2)))).toMatchObject({
      code: 200,
      already: true
    });
    expect(cash()).toBe(60);
  });
  it('(e) the ΑΦΜ added: recognised', async () => {
    const A0 = { ...A, taxId: '' };
    const doc = await building([['Μ1', [at(A0, 50), at(B, 50)]]], {
      repair: 200
    });
    const pa = typed(keyOf(A0), 50, DAY2, 'TAGF-J-E');
    expect((await pay(keyOf(A0), pa)).code).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(A, 50), at(B, 50)])).toBe(200);
    expect(await pay(keyOf(A), again(pa, keyOf(A)))).toMatchObject({
      code: 200,
      already: true
    });
    expect(cash()).toBe(50);
  });
  it('«Συγκεκριμένη χρέωση»: recognised as long as the rows were not re-divided in between', async () => {
    const doc = await building([['Μ1', [at(A, 50), at(B, 50)]]], {
      repair: 200
    });
    const ch = await chargeOf(keyOf(A), doc, 'Μ1');
    const pa = typed(keyOf(A), 50, DAY2, 'TAGF-J-SP', [
      { ownerExpenseId: ch.ownerExpenseId, amount: 50 }
    ]);
    expect((await pay(keyOf(A), pa)).code).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(A2, 50), at(B, 50)])).toBe(200);
    expect(await pay(keyOf(A2), again(pa, keyOf(A2)))).toMatchObject({
      code: 200,
      already: true
    });
    expect(cash()).toBe(50);
  });
  it("(f) the buyer typing the seller's identical payment on his page: recognised, nothing written", async () => {
    const doc = await building([['Μ1', [at(A, 50), at(B, 50)]]], {
      repair: 200
    });
    const pa = typed(keyOf(A), 30, DAY2, 'TAGF-J-F');
    expect((await pay(keyOf(A), pa)).code).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(D, 50), at(B, 50)])).toBe(200);
    expect(await pay(keyOf(A), pa)).toMatchObject({ code: 404 });
    expect(await pay(keyOf(D), again(pa, keyOf(D)))).toMatchObject({
      code: 200,
      already: true
    });
    expect(cash()).toBe(30);
  });
  it('a different payment of the corrected owner is recorded', async () => {
    const { doc } = await caseB({ repair: 200 });
    await saveUnit(doc, 'Μ1', [at(A2, 50), at(B, 50)]);
    expect(
      await pay(keyOf(A2), typed(keyOf(A2), 10, DAY2, 'TAGF-ΑΛΛΗ'))
    ).toMatchObject({ code: 200, already: false, allocated: 10 });
    expect(cash()).toBe(90);
  });
});

// ══ must-hold 10 and 13: saving the form again; a building stored before this change ═════════════
describe('must-hold 10 — the form saved unchanged, three times, and by a window opened before a correction', () => {
  it('nothing lost, nothing doubled, no key is its own earlier key', async () => {
    const { doc } = await caseB();
    for (let i = 0; i < 3; i++)
      expect(await saveUnit(doc, 'Μ1', [at(A, 50), at(B, 50)])).toBe(200);
    expect(linesOf(doc, 'Μ1').some((o) => 'formerKeys' in o)).toBe(false);
    expect(await saveUnit(doc, 'Μ1', [at(A2, 50), at(B, 50)])).toBe(200);
    for (let i = 0; i < 3; i++)
      expect(await saveUnit(doc, 'Μ1', [at(A2, 50), at(B, 50)])).toBe(200);
    expect(linesOf(doc, 'Μ1').map((o) => o.formerKeys || [])).toEqual([
      [keyOf(A)],
      []
    ]);
    // the stale window sends A's OLD details: the line is A again, and remembers the corrected key
    expect(await saveUnit(doc, 'Μ1', [at(A, 50), at(B, 50)])).toBe(200);
    expect(linesOf(doc, 'Μ1').map((o) => o.formerKeys || [])).toEqual([
      [keyOf(A2)],
      []
    ]);
    expect(await readAll([A, B])).toEqual(['50/50/0', '50/30/20']);
    // and corrected again: both keys, once
    expect(await saveUnit(doc, 'Μ1', [at(A2, 50), at(B, 50)])).toBe(200);
    expect(linesOf(doc, 'Μ1').map((o) => o.formerKeys || [])).toEqual([
      [keyOf(A)],
      []
    ]);
    expect(await readAll([A2, B])).toEqual(['50/50/0', '50/30/20']);
    expect(cash()).toBe(80);
  });
  it('the formerKeys a request sends are not stored', async () => {
    const { doc } = await caseB();
    expect(
      await saveUnit(doc, 'Μ1', [
        { ...at(A, 50), formerKeys: [keyOf(D)] },
        { ...at(B, 50), formerKeys: [keyOf(A)] }
      ])
    ).toBe(200);
    expect(linesOf(doc, 'Μ1').some((o) => 'formerKeys' in o)).toBe(false);
    expect(await readAll([A, B])).toEqual(['50/50/0', '50/30/20']);
  });
});

describe('must-hold 13 — a building stored before this change (no formerKeys field)', () => {
  it('reads as before and its unchanged save adds no field', async () => {
    const { doc } = await caseB();
    const stored = plainOf(doc);
    expect(stored.units[0].owners.some((o) => 'formerKeys' in o)).toBe(false);
    expect(await saveUnit(doc, 'Μ1', [at(A, 50), at(B, 50)])).toBe(200);
    expect(plainOf(doc).units[0].owners.some((o) => 'formerKeys' in o)).toBe(
      false
    );
    // the tax number changed in the data itself (no door): the reader divides, as before
    doc.units[0].owners = [at(A2, 50), at(B, 50)];
    expect(await readAll([A2, B])).toEqual(['50/40/10', '50/40/10']);
  });
});

// ══ 5. the Ε9 import's in-place stamp (must-hold 12) ═════════════════════════════════════════════
describe('must-hold 12 — the Ε9 import stamps an ΑΦΜ on an entry: the entry keeps its earlier key', () => {
  it('a plain entry and a stored subdocument', async () => {
    const o = { type: 'external', name: A.name, percentage: 50 };
    bm._stampOwnerTaxId(o, A.taxId);
    expect(o).toMatchObject({
      taxId: A.taxId,
      formerKeys: [keyOf({ name: A.name })]
    });
    bm._stampOwnerTaxId(o, A.taxId); // the same ΑΦΜ again: nothing added
    expect(o.formerKeys).toEqual([keyOf({ name: A.name })]);
    const A0 = { ...A, taxId: '' };
    const doc = await building([['Μ1', [at(A0, 50), at(B, 50)]]]);
    expect(
      (await pay(keyOf(A0), typed(keyOf(A0), 50, DAY2, 'TAGF-E9-A'))).code
    ).toBe(200);
    expect(
      (await pay(keyOf(B), typed(keyOf(B), 30, DAY1, 'TAGF-E9-B'))).code
    ).toBe(200);
    bm._stampOwnerTaxId(doc.units[0].owners[0], A.taxId);
    expect(plainOf(doc).units[0].owners[0].formerKeys).toEqual([keyOf(A0)]);
    expect(await readAll([A, B])).toEqual(['50/50/0', '50/30/20']);
    expect(await editRepair(doc)).toBe(200);
    expect(await readAll([A, B])).toEqual(['50/50/0', '50/30/20']);
  });
});

// ══ 6. random worlds ════════════════════════════════════════════════════════════════════════════════
// Owners on one or two apartments, payments through pay(), then a sequence of line changes through
// the unit form and re-divisions (a title edit / the statement saved again). After every step:
// Σ cash unchanged; no entry lists its own key or one key twice; while no line was removed, every
// payment is read on the current owner of the line it was made for (the list, exactly); with no line
// change, nothing is written to any line and resolveOwnerTag answers as it did before this order.
describe('random worlds', () => {
  // resolveOwnerTag as it was before this order
  const _tax = (key) =>
    key.startsWith('n:') && key.lastIndexOf('|') >= 0
      ? key.slice(key.lastIndexOf('|') + 1)
      : '';
  const resolveBefore = (tag, currentKeys) => {
    const t = String(tag ?? '');
    if (!t) return null;
    const keys = new Set([...currentKeys].filter(Boolean).map(String));
    if (keys.has(t)) return t;
    const taxId = _tax(t);
    if (!taxId) return null;
    let found = null;
    for (const k of keys) {
      if (_tax(k) !== taxId) continue;
      if (found !== null) return null;
      found = k;
    }
    return found;
  };
  let seed = 20261220;
  const rnd = () =>
    (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const WORLDS = 600;

  it(`${WORLDS} worlds`, async () => {
    const failures = [];
    let changedWorlds = 0;
    for (let w = 0; w < WORLDS && failures.length < 5; w++) {
      state.buildings = [];
      let n = 0;
      const fresh = () => {
        n++;
        return {
          type: 'external',
          name: `TAGF ΤΥΧΗ ${w} ${n}`,
          taxId: `9990000${String(10 + (n % 90)).padStart(2, '0')}`
        };
      };
      const two = rnd() < 0.5;
      const xVariant = rnd() < 0.3;
      // each apartment's lines: [person, percentage]; a person may own both apartments
      const shared = fresh();
      const lines = {
        Μ1: [
          [shared, 50],
          [fresh(), 50]
        ]
      };
      if (two)
        lines.Μ2 =
          rnd() < 0.5
            ? [[shared, 100]]
            : [
                [fresh(), 40],
                [shared, 30],
                [fresh(), 30]
              ];
      const doc = await building(
        Object.entries(lines).map(([l, xs]) => [
          l,
          xs.map(([o, p]) => at(o, p))
        ]),
        xVariant ? { x: 200 } : { repair: 200 }
      );
      // the payments: each by a current owner, the amount within what he owes
      for (let i = 0, m = 1 + Math.floor(rnd() * 3); i < m; i++) {
        const [o] = pick(pick(Object.values(lines)));
        const amount = pick([10, 20, 30, 40]);
        await pay(
          keyOf(o),
          typed(keyOf(o), amount, pick([DAY1, DAY2]), `TAGF-R-${w}-${i}`)
        );
      }
      // the truth: each stored payment belongs to the line (apartment, position) it sits on
      const truth = [];
      for (const r of plainOf(doc).ownerMonthlyExpenses)
        for (const p of r.payments || []) {
          const label = Object.keys(lines).find(
            (l) => String(unitOf(doc, l).propertyId) === String(r.propertyId)
          );
          const pos = lines[label].findIndex(([o]) => keyOf(o) === p.ownerKey);
          truth.push({ label, pos, amount: r2(p.amount), tag: p.ownerKey });
        }
      const total = cash();
      let removed = false;
      let changed = false;
      const steps = 1 + Math.floor(rnd() * 4);
      const log = [];
      for (let s = 0; s < steps; s++) {
        const label = pick(Object.keys(lines));
        const xs = lines[label];
        const i = Math.floor(rnd() * xs.length);
        const op = pick([
          'tax',
          'name',
          'both',
          'sell',
          'same',
          'pct',
          'redivide',
          'remove',
          'add'
        ]);
        log.push(`${op}@${label}#${i}`);
        if (op === 'redivide') {
          expect([200]).toContain(await redivide(doc));
          continue;
        }
        const [o, pct] = xs[i];
        if (op === 'tax') xs[i] = [{ ...o, taxId: fresh().taxId }, pct];
        if (op === 'name') xs[i] = [{ ...o, name: `${o.name} Δ` }, pct];
        if (op === 'both')
          xs[i] = [{ ...o, name: `${o.name} Ε`, taxId: fresh().taxId }, pct];
        if (op === 'sell') xs[i] = [fresh(), pct];
        if (op === 'pct') xs.forEach((x) => (x[1] = r2(100 / xs.length)));
        if (op === 'remove' && xs.length > 1) {
          xs.splice(i, 1);
          truth.forEach((t) => {
            if (t.label !== label) return;
            if (t.pos === i) t.pos = -1;
            else if (t.pos > i) t.pos--;
          });
          removed = true;
        }
        if (op === 'add' && xs.reduce((a, [, p]) => a + p, 0) <= 70)
          xs.push([fresh(), 30]);
        if (!['same', 'pct', 'remove', 'add'].includes(op)) changed = true;
        const code = await saveUnit(
          doc,
          label,
          xs.map(([p, pc]) => at(p, pc))
        );
        if (code !== 200) failures.push({ w, log, why: `save ${code}` });
      }
      if (changed) changedWorlds++;
      const stored = plainOf(doc);
      const why = [];
      if (cash() !== total) why.push(`cash ${total} → ${cash()}`);
      for (const u of stored.units)
        for (const o of u.owners) {
          const fk = o.formerKeys || [];
          if (fk.includes(keyOf(o))) why.push('an entry lists its own key');
          if (new Set(fk).size !== fk.length) why.push('a key twice');
        }
      if (!removed) {
        const want = new Map();
        for (const t of truth) {
          const k = keyOf(lines[t.label][t.pos][0]);
          want.set(k, r2((want.get(k) || 0) + t.amount));
        }
        const list = await call(om.all, { realm: REALM, query: {} });
        for (const row of list.body) {
          if (row.ownerKey.startsWith('loipoi:')) continue;
          if (r2(row.totalPaid) !== r2(want.get(row.ownerKey) || 0))
            why.push(
              `paid of a line's owner ${row.totalPaid} ≠ ${want.get(row.ownerKey) || 0}`
            );
        }
      }
      if (!changed && !removed) {
        if (stored.units.some((u) => u.owners.some((o) => o.formerKeys)))
          why.push('a line written without a change');
        for (const r of stored.ownerMonthlyExpenses) {
          const u = stored.units.find(
            (x) => String(x.propertyId) === String(r.propertyId)
          );
          const keys = (u?.owners || []).map(keyOf);
          for (const p of r.payments || [])
            if (
              OwnerStatement.resolveOwnerTag(
                p.ownerKey,
                keys,
                OwnerStatement.formerKeysOf?.(u?.owners)
              ) !== resolveBefore(p.ownerKey, keys)
            )
              why.push('resolveOwnerTag differs from before with no change');
        }
      }
      if (why.length) failures.push({ w, log, why });
    }
    expect(failures).toEqual([]);
    expect(changedWorlds).toBeGreaterThan(100);
  }, 600000);
});

// ══ AMENDMENT 1: a former key gives a line a claim only on its own apartment's payments ═══════════
// A former key gives a line a claim ONLY on payments recorded on rows of its own apartment: it never
// makes that line a target for a payment recorded on another apartment, and a payment that belongs
// to a line through a former key never leaves that apartment. (A current key is the person: he may
// be credited wherever it is a current owner's.)
const retype = (p, key) => {
  const { txnId: _t, ...base } = p;
  void _t;
  return { ...base, txnId: stableOwnerTxnId(key, base) };
};
const labelOf = (pid) => {
  for (const b of state.buildings)
    for (const u of b.units)
      if (String(u.propertyId) === String(pid))
        return u.unitLabel.replace(/^TAGF /, '');
  return '(κτίριο)';
};
// where a payment (by its reference) lies: [apartment, row source, cash, tag, txnId kept]
const where = (reference) =>
  state.buildings
    .flatMap((b) =>
      plainOf(b).ownerMonthlyExpenses.flatMap((r) =>
        (r.payments || [])
          .filter((p) => p.reference === reference)
          .map((p) => [
            labelOf(r.propertyId),
            r.source,
            r2(p.amount),
            p.ownerKey || null,
            !!p.txnId
          ])
      )
    )
    .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
const cashOn = (reference, label) =>
  r2(
    where(reference)
      .filter((w) => w[0] === label)
      .reduce((s, w) => s + w[2], 0)
  );
// an owner-only charge of the month on one apartment, recorded after the payments (owner-fixed)
async function addFixed(doc, label, amount) {
  doc.expenses.push({
    _id: oid('e0'),
    name: 'TAGF δαπάνη Χ',
    type: 'cleaning',
    amount: 0,
    ownerAmount: amount,
    trackOwnerExpense: true,
    isRecurring: false,
    allocationMethod: 'single_unit',
    customAllocations: [
      { propertyId: String(unitOf(doc, label).propertyId), value: 1 }
    ],
    startTerm: TERM
  });
  await bm._recomputeVacantOwnerCharges(doc, 'r1', TERM);
}
const E = P('ΕΨΙΛΟΝ', '999000015');
// Μ1 = A / B, Μ2 = A / C (each 50 / 50), a repair of 200 «ίσα» (100 on each apartment)
async function twoApartments(charge = { repair: 200 }) {
  return building(
    [
      ['Μ1', [at(A, 50), at(B, 50)]],
      ['Μ2', [at(A, 50), at(C, 50)]]
    ],
    charge
  );
}

describe('amendment A — two lines of one building hold the same former key', () => {
  it('A paid on Μ1 and on Μ2, sold both: each payment stays on its line through any re-division', async () => {
    const doc = await twoApartments();
    const pa = typed(keyOf(A), 20, DAY2, 'TAGF-A1-A');
    expect((await pay(keyOf(A), pa)).code).toBe(200);
    expect(where('TAGF-A1-A')).toEqual([['Μ1', 'repair', 20, keyOf(A), true]]);
    expect(
      (await pay(keyOf(B), typed(keyOf(B), 30, DAY1, 'TAGF-A1-B'))).code
    ).toBe(200);
    const ch = await chargeOf(keyOf(A), doc, 'Μ2');
    const pa2 = typed(keyOf(A), 15, DAY2, 'TAGF-A1-A2', [
      { ownerExpenseId: ch.ownerExpenseId, amount: 15 }
    ]);
    expect((await pay(keyOf(A), pa2)).code).toBe(200);
    expect(
      (await pay(keyOf(C), typed(keyOf(C), 12, DAY1, 'TAGF-A1-C'))).code
    ).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(D, 50), at(B, 50)])).toBe(200);
    expect(await saveUnit(doc, 'Μ2', [at(E, 50), at(C, 50)])).toBe(200);
    const want = ['50/20/30', '50/30/20', '50/15/35', '50/12/38'];
    expect(await readAll([D, B, E, C])).toEqual(want);
    expect(await pay(keyOf(E), retype(pa2, keyOf(E)))).toMatchObject({
      code: 200,
      already: true
    });
    const before = payments();
    for (const step of [
      { title: 'TAGF επισκευή 2' },
      { title: 'TAGF επισκευή 3' }
    ]) {
      expect(await editRepair(doc, step)).toBe(200);
      expect(await readAll([D, B, E, C])).toEqual(want);
      expect(payments()).toEqual(before);
    }
    expect(await pay(keyOf(D), retype(pa, keyOf(D)))).toMatchObject({
      code: 200,
      already: true
    });
    expect(cash()).toBe(77);
  });
});

describe('amendment B — a payment that belongs to a line never moves to another apartment', () => {
  it('the repair cut after the sale: E keeps the 20 on Μ1 (10 on the row, 10 as credit there)', async () => {
    const doc = await twoApartments();
    const pa = typed(keyOf(A), 20, DAY2, 'TAGF-B-A');
    expect((await pay(keyOf(A), pa)).code).toBe(200);
    expect(
      (await pay(keyOf(B), typed(keyOf(B), 30, DAY1, 'TAGF-B-B'))).code
    ).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(D, 50), at(B, 50)])).toBe(200);
    expect(
      await saveUnit(doc, 'Μ1', [
        at({ ...D, taxId: '999000025' }, 50),
        at(B, 50)
      ])
    ).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(E, 50), at(B, 50)])).toBe(200);
    expect(await readAll([E, B, A])).toEqual([
      '50/20/30',
      '50/30/20',
      '50/0/50'
    ]);
    expect(await editRepair(doc, { estimatedCost: 20 })).toBe(200);
    expect(where('TAGF-B-A')).toEqual([
      ['Μ1', 'credit', 10, keyOf(A), true],
      ['Μ1', 'repair', 10, keyOf(A), true]
    ]);
    expect(cashOn('TAGF-B-B', 'Μ1')).toBe(30);
    expect(await readAll([E, B, A])).toEqual(['5/20/0', '5/30/0', '5/0/5']);
    expect(await editRepair(doc)).toBe(200);
    expect(cashOn('TAGF-B-A', 'Μ2')).toBe(0);
    expect(await pay(keyOf(E), retype(pa, keyOf(E)))).toMatchObject({
      code: 200,
      already: true
    });
    expect(cash()).toBe(50);
  });
  it("the mirror: A pays on Μ2 after the sale, Μ2 is cut: the rest stays A's, never on Μ1", async () => {
    const doc = await twoApartments();
    expect(await saveUnit(doc, 'Μ1', [at(E, 50), at(B, 50)])).toBe(200);
    const pa = typed(keyOf(A), 40, DAY2, 'TAGF-BM-A');
    expect((await pay(keyOf(A), pa)).code).toBe(200);
    expect(where('TAGF-BM-A')).toEqual([['Μ2', 'repair', 40, keyOf(A), true]]);
    expect(await editRepair(doc, { estimatedCost: 20 })).toBe(200);
    expect(cashOn('TAGF-BM-A', 'Μ1')).toBe(0);
    expect(cashOn('TAGF-BM-A', 'Μ2')).toBe(40);
    expect(await readAll([A, E])).toEqual(['5/40/0', '5/0/5']);
    expect(await pay(keyOf(A), pa)).toMatchObject({ code: 200, already: true });
  });
  it("the statement save: the expense leaves Μ1 after the sale; the line's payment stays on Μ1", async () => {
    const doc = await twoApartments({ x: 100, on: 'Μ1' });
    const pa = typed(keyOf(A), 20, DAY2, 'TAGF-BS-A');
    expect((await pay(keyOf(A), pa)).code).toBe(200);
    expect(where('TAGF-BS-A').map((w) => w[0])).toEqual(['Μ1']);
    expect(await saveUnit(doc, 'Μ1', [at(E, 50), at(B, 50)])).toBe(200);
    onlyOn(doc, 'Μ2');
    expect(await saveStatement(doc)).toBe(200);
    expect(cashOn('TAGF-BS-A', 'Μ2')).toBe(0);
    expect(cashOn('TAGF-BS-A', 'Μ1')).toBe(20);
    expect(where('TAGF-BS-A').every((w) => w[3] === keyOf(A) && w[4])).toBe(
      true
    );
    expect((await read(E)).split('/')[1]).toBe('20');
    expect((await read(A)).split('/')[1]).toBe('0');
    expect(cash()).toBe(20);
  });
  it("the owner-fixed recompute: the charge leaves Μ1 after the sale; the line's payment stays on Μ1", async () => {
    const doc = await twoApartments({ fx: 100, on: 'Μ1' });
    const pa = typed(keyOf(A), 20, DAY2, 'TAGF-BF-A');
    expect((await pay(keyOf(A), pa)).code).toBe(200);
    expect(where('TAGF-BF-A').map((w) => w[0])).toEqual(['Μ1']);
    expect(await saveUnit(doc, 'Μ1', [at(E, 50), at(B, 50)])).toBe(200);
    onlyOn(doc, 'Μ2');
    await bm._recomputeVacantOwnerCharges(doc, 'r1', TERM);
    expect(cashOn('TAGF-BF-A', 'Μ2')).toBe(0);
    expect(cashOn('TAGF-BF-A', 'Μ1')).toBe(20);
    expect((await read(E)).split('/')[1]).toBe('20');
    expect((await read(A)).split('/')[1]).toBe('0');
    expect(cash()).toBe(20);
  });
  it('the other two writers: an apartment where the key is only a former key is never a target', async () => {
    // P pays on Μ1 (his line, P a current owner); Μ2's line was P's and was sold to F. The charge
    // leaves Μ1: P's payment does not go to Μ2 (it is not his there), it stays on Μ1 as his credit
    for (const charge of [
      { x: 100, on: 'Μ1' },
      { fx: 100, on: 'Μ1' }
    ]) {
      state.buildings = [];
      const doc = await twoApartments(charge);
      const ref = `TAGF-BT-${charge.x ? 'X' : 'F'}`;
      expect((await pay(keyOf(A), typed(keyOf(A), 20, DAY2, ref))).code).toBe(
        200
      );
      expect(await saveUnit(doc, 'Μ2', [at(E, 50), at(C, 50)])).toBe(200);
      onlyOn(doc, 'Μ2');
      if (charge.x) expect(await saveStatement(doc)).toBe(200);
      else await bm._recomputeVacantOwnerCharges(doc, 'r1', TERM);
      expect([cashOn(ref, 'Μ1'), cashOn(ref, 'Μ2')]).toEqual([20, 0]);
      expect((await read(A)).split('/')[1]).toBe('20');
      expect(await read(E)).toBe('50/0/50');
    }
  });
});

describe("amendment C — a payment typed again counts only what was recorded for the requester's line", () => {
  it("D types a payment like the one A made on Μ2 only: recorded; A's Μ1 payment typed again: recognised", async () => {
    const doc = await twoApartments();
    const p1 = typed(keyOf(A), 50, DAY1, 'TAGF-C-1');
    const p2 = typed(keyOf(A), 20, DAY2, 'TAGF-C-2');
    expect((await pay(keyOf(A), p1)).code).toBe(200);
    expect((await pay(keyOf(A), p2)).code).toBe(200);
    expect([
      where('TAGF-C-1').map((w) => w[0]),
      where('TAGF-C-2').map((w) => w[0])
    ]).toEqual([['Μ1'], ['Μ2']]);
    expect(await saveUnit(doc, 'Μ1', [at(D, 50), at(B, 50)])).toBe(200);
    await addFixed(doc, 'Μ1', 60);
    expect(await read(D)).toBe('80/50/30');
    expect(await pay(keyOf(D), retype(p2, keyOf(D)))).toMatchObject({
      code: 200,
      already: false,
      allocated: 20
    });
    expect(await read(D)).toBe('80/70/10');
    expect(await pay(keyOf(D), retype(p1, keyOf(D)))).toMatchObject({
      code: 200,
      already: true
    });
    expect(await read(D)).toBe('80/70/10');
  });
});

describe('amendment D — the seller added again on the same apartment (a known limit, written down)', () => {
  it('his old key is a current key there again: what he paid before the sale reads as his', async () => {
    const { doc } = await caseB();
    expect(await saveUnit(doc, 'Μ1', [at(E, 50), at(B, 50)])).toBe(200);
    expect(await saveUnit(doc, 'Μ1', [at(A, 20), at(E, 40), at(B, 40)])).toBe(
      200
    );
    expect((await read(A)).split('/')[1]).toBe('50');
  });
});

// Worlds where one key is a former key on one apartment and a current or former key on another:
// Σ cash unchanged; a payment that belongs to a line through a former key never lies on another
// apartment; a replay counts no slice of another apartment.
describe('random worlds: a key former on one apartment, current or former on another', () => {
  let seed = 20261221;
  const rnd = () =>
    (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const WORLDS = 320;
  it(`${WORLDS} worlds`, async () => {
    const failures = [];
    for (let w = 0; w < WORLDS && failures.length < 5; w++) {
      state.buildings = [];
      const doc = await twoApartments(
        pick([{ repair: 200 }, { repair: 200 }, { x: 200 }, { fx: 200 }])
      );
      const recorded = [];
      // A pays on Μ1 and on Μ2 (one charge each), B and C pay on their own
      for (const [o, label, amount] of [
        [A, 'Μ1', pick([10, 20, 40])],
        [A, 'Μ2', pick([10, 30])],
        [B, 'Μ1', 20],
        [C, 'Μ2', 10]
      ]) {
        const ch = await chargeOf(keyOf(o), doc, label);
        if (!ch) continue;
        const p = typed(
          keyOf(o),
          Math.min(amount, ch.outstanding),
          pick([DAY1, DAY2]),
          `TAGF-W-${w}-${recorded.length}`,
          [
            {
              ownerExpenseId: ch.ownerExpenseId,
              amount: Math.min(amount, ch.outstanding)
            }
          ]
        );
        if ((await pay(keyOf(o), p)).code === 200)
          recorded.push({ p, by: o, label });
      }
      const total = cash();
      // Μ1's line of A is sold (once or twice); Μ2's: kept, sold, or its ΑΦΜ corrected
      const buyers = {
        Μ1: pick([D, { ...D, taxId: '999000026' }]),
        Μ2: pick([A, E, { ...A, taxId: '999000027' }])
      };
      expect(await saveUnit(doc, 'Μ1', [at(D, 50), at(B, 50)])).toBe(200);
      if (buyers.Μ1 !== D)
        expect(await saveUnit(doc, 'Μ1', [at(buyers.Μ1, 50), at(B, 50)])).toBe(
          200
        );
      if (buyers.Μ2 !== A)
        expect(await saveUnit(doc, 'Μ2', [at(buyers.Μ2, 50), at(C, 50)])).toBe(
          200
        );
      const log = [
        JSON.stringify(
          Object.values(buyers).map((b) => b.name.slice(-5) + b.taxId.slice(-2))
        )
      ];
      for (let s = 0, n = 1 + Math.floor(rnd() * 3); s < n; s++) {
        const op = pick(['title', 'cut', 'restore', 'move', 'back']);
        log.push(op);
        if (doc.__charge.repair) {
          if (op === 'cut')
            await editRepair(doc, { estimatedCost: pick([20, 60]) });
          else if (op === 'restore')
            await editRepair(doc, { estimatedCost: 200 });
          else await editRepair(doc, { title: `TAGF ${w} ${s}` });
        } else {
          if (op === 'move') onlyOn(doc, 'Μ2');
          if (op === 'back' && doc.__charge.on) onlyOn(doc, 'Μ1');
          if (doc.__charge.x) await saveStatement(doc);
          else await bm._recomputeVacantOwnerCharges(doc, 'r1', TERM);
        }
      }
      const why = [];
      if (cash() !== total) why.push(`cash ${total} → ${cash()}`);
      // A's payments made for a line that is now someone else's (a former key there) stay there
      for (const { p, by, label } of recorded) {
        if (by !== A) continue;
        const sold = label === 'Μ1' || buyers.Μ2 !== A;
        if (!sold) continue;
        const elsewhere = where(p.reference).filter((x) => x[0] !== label);
        if (elsewhere.length)
          why.push(
            `${p.reference} of ${label} lies on ${elsewhere.map((x) => x[0]).join(',')}`
          );
      }
      // a replay by Μ1's buyer counts only slices on Μ1
      const buyer = keyOf(buyers.Μ1);
      const lean = state.buildings.map(plainOf);
      for (const { p, by, label } of recorded) {
        if (by !== A) continue;
        const again = retype(p, buyer);
        const c = om.committedSlicesForTxn(lean, again.txnId, buyer, (tag) =>
          stableOwnerTxnId(tag, again)
        );
        const want = label === 'Μ1' ? cashOn(p.reference, 'Μ1') : 0;
        if (r2(c.total) !== want)
          why.push(
            `replay of ${label}'s ${p.reference} counts ${c.total} ≠ ${want}`
          );
      }
      if (why.length) failures.push({ w, log, why });
    }
    expect(failures).toEqual([]);
  }, 600000);
});

// ══ AMENDMENT 2: the writers match a tag in the reader's order ═════════════════════════════════════
// equal key, then a former key, then the same ΑΦΜ (OwnerStatement.matchOwnerTag). A and A΄ are two
// owners of Μ1 with different names and the SAME ΑΦΜ; A΄ also co-owns Μ2. A pays 20 on Μ1, then his
// line is sold to D: the 20 is D's line's (a former key), not A΄'s (the same ΑΦΜ), on every door.
const Asame = P('ΑΛΦΑ ΔΕΥΤΕΡΟΣ', A.taxId);
const F = P('ΣΤΙΓΜΑ', '999000016');
async function sameTaxIdWorld(charge) {
  const doc = await building(
    [
      ['Μ1', [at(A, 50), at(Asame, 50)]],
      ['Μ2', [at(Asame, 50), at(C, 50)]],
      ['Μ3', [at(F, 100)]]
    ],
    charge
  );
  const pa = typed(keyOf(A), 20, DAY2, 'TAGF-S-A');
  expect((await pay(keyOf(A), pa)).code).toBe(200);
  expect(where('TAGF-S-A').map((w) => w[0])).toEqual(['Μ1']);
  expect(await saveUnit(doc, 'Μ1', [at(D, 50), at(Asame, 50)])).toBe(200);
  expect((await read(D)).split('/')[1]).toBe('20');
  expect((await read(Asame)).split('/')[1]).toBe('0');
  return { doc, pa };
}
const stays = (ref) => {
  expect(where(ref).filter((w) => w[0] !== 'Μ1')).toEqual([]);
  expect(cashOn(ref, 'Μ1')).toBe(20);
  expect(where(ref).every((w) => w[3] === keyOf(A) && w[4])).toBe(true);
};

describe("amendment 2 — the same ΑΦΜ on the apartment does not take a sold line's payment", () => {
  it("a repair: the cost cut, then the owners' charge removed; D's retype recognised", async () => {
    const { doc, pa } = await sameTaxIdWorld({ repair: 300 });
    await addFixed(doc, 'Μ1', 80);
    const before = payments().filter((p) => p[4] === 'TAGF-S-A');
    expect(await editRepair(doc, { estimatedCost: 30 })).toBe(200);
    stays('TAGF-S-A');
    expect((await read(D)).split('/')[1]).toBe('20');
    expect((await read(Asame)).split('/')[1]).toBe('0');
    expect(await editRepair(doc, { chargeableTo: 'tenants' })).toBe(200);
    stays('TAGF-S-A');
    expect((await read(D)).split('/')[1]).toBe('20');
    expect((await read(Asame)).split('/')[1]).toBe('0');
    const total = cash();
    expect(await pay(keyOf(D), retype(pa, keyOf(D)))).toMatchObject({
      code: 200,
      already: true
    });
    expect(cash()).toBe(total);
    // the payment's identity as stored: date and reference of the payment itself
    expect(
      payments()
        .filter((p) => p[4] === 'TAGF-S-A')
        .every((p) => p[3] === before[0][3] && p[2] === before[0][2])
    ).toBe(true);
  });
  for (const charge of [
    { x: 100, on: 'Μ1' },
    { fx: 100, on: 'Μ1' }
  ]) {
    it(`${charge.x ? 'a variable statement' : 'a fixed charge'} re-targeted to Μ2: the payment stays on Μ1; D's retype recognised`, async () => {
      const { doc, pa } = await sameTaxIdWorld(charge);
      onlyOn(doc, 'Μ2');
      if (charge.x) expect(await saveStatement(doc)).toBe(200);
      else await bm._recomputeVacantOwnerCharges(doc, 'r1', TERM);
      stays('TAGF-S-A');
      expect((await read(D)).split('/')[1]).toBe('20');
      expect((await read(Asame)).split('/')[1]).toBe('0');
      const total = cash();
      expect(await pay(keyOf(D), retype(pa, keyOf(D)))).toMatchObject({
        code: 200,
        already: true
      });
      expect(cash()).toBe(total);
    });
  }
});

describe('the same ΑΦΜ is the same person, as on nas (not of this change)', () => {
  it("the buyer of Μ1 with A's ΑΦΜ types A's Μ2 payment: recognised, nothing written", async () => {
    const doc = await twoApartments();
    const p1 = typed(keyOf(A), 50, DAY1, 'TAGF-SP-1');
    const p2 = typed(keyOf(A), 20, DAY2, 'TAGF-SP-2');
    expect((await pay(keyOf(A), p1)).code).toBe(200);
    expect((await pay(keyOf(A), p2)).code).toBe(200);
    const Dsame = P('ΔΕΛΤΑ ΑΛΛΟΣ', A.taxId);
    expect(await saveUnit(doc, 'Μ1', [at(Dsame, 50), at(B, 50)])).toBe(200);
    await addFixed(doc, 'Μ1', 60);
    const total = cash();
    expect(await pay(keyOf(Dsame), retype(p2, keyOf(Dsame)))).toMatchObject({
      code: 200,
      already: true
    });
    expect(cash()).toBe(total);
  });
});

// Random owner sets and tags: the one function's key is resolveOwnerTag's, and every writer path
// answers what it says (a former-key match is a line's and stays; a current match is the person's
// and lands only where the reader also reads it as a current owner's).
describe('matchOwnerTag: one order for the reader and the writers (random)', () => {
  let seed = 20261222;
  const rnd = () =>
    (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  const N = 2400;
  it(`${N} owner sets`, () => {
    const failures = [];
    const people = [
      P('ΤΥΧΗ Α', '999000081'),
      P('ΤΥΧΗ Β', '999000081'),
      P('ΤΥΧΗ Γ', '999000082'),
      P('ΤΥΧΗ Δ', '999000083'),
      P('ΤΥΧΗ Ε', ''),
      P('ΤΥΧΗ Α', '999000084')
    ];
    const pool = [
      ...people.map(keyOf),
      'n:tagf δοκιμη τυχη ζ|999000081',
      'n:tagf δοκιμη τυχη η|',
      'm:tagfmember'
    ];
    for (let w = 0; w < N && failures.length < 5; w++) {
      const units = [0, 1, 2].map((i) => {
        const owners = [];
        for (let j = 0, n = 1 + Math.floor(rnd() * 3); j < n; j++) {
          const o = { ...pick(people), percentage: 30 };
          if (rnd() < 0.5)
            o.formerKeys = [pick(pool), ...(rnd() < 0.3 ? [pick(pool)] : [])];
          owners.push(o);
        }
        return { propertyId: `p${i}`, owners };
      });
      const building = { units };
      const places = bm._repairTagPlaces(building);
      const tag = pick(pool);
      for (const u of units) {
        const keys = u.owners.map(keyOf);
        const former = OwnerStatement.formerKeysOf(u.owners);
        const m = OwnerStatement.matchOwnerTag(tag, keys, former);
        const why = [];
        if (
          (m ? m.key : null) !==
          OwnerStatement.resolveOwnerTag(tag, keys, former)
        )
          why.push('key ≠ resolveOwnerTag');
        if (bm._heldByFormerKey(tag, u.owners) !== (m?.how === 'former'))
          why.push('_heldByFormerKey');
        const kind = places.kindOf(tag, u.propertyId);
        if (m && kind !== (m.how === 'former' ? 'line' : 'person'))
          why.push(`kindOf ${kind} for ${m.how}`);
        for (const t of units) {
          if (!places.mayLand(tag, u.propertyId, t.propertyId)) continue;
          const there = OwnerStatement.matchOwnerTag(
            tag,
            t.owners.map(keyOf),
            OwnerStatement.formerKeysOf(t.owners)
          );
          if (kind === 'line' && t !== u)
            why.push("a line's payment lands on another apartment");
          if (kind === 'person' && !(there && there.how !== 'former'))
            why.push(
              "a person's payment lands where the reader reads another line"
            );
        }
        if (why.length)
          failures.push({ w, tag, units: JSON.stringify(units), why });
      }
    }
    expect(failures).toEqual([]);
  });
});
