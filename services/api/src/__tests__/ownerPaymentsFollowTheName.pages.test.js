/* eslint-env node, jest */
/**
 * AMENDMENT 3 — a fully recorded payment typed again writes nothing, from ANY of the person's pages.
 * THROUGH THE REAL pay() (not through a slice helper).
 *
 * A person whose name was corrected in some of his apartments has two keys at once: a page under the new
 * name and a page under the old one. The payment he recorded (one id, derived from the key of the page he
 * typed it on) sits in rows of both. Typing the identical payment again, from either page, must answer
 * «already recorded» and write nothing — also when he HAS something to pay under that page's key (the
 * reviewer's shape: two apartments, one payment of 100 across both, the first apartment's shares 70 / 30 and
 * his name corrected there only; before the correction the retry wrote 0).
 *
 * Random worlds: one person on one to four apartments with co-owners; payments «Αυτόματα», «Συγκεκριμένη»
 * and «Προσαρμοσμένη»; then any mix of charges re-saved higher or lower, shares changed, a new charge, a
 * co-owner overpaying; his name corrected in none / some / all of his apartments, once or twice; more
 * payments under the new name. Synthetic data only (ΑΦΜ 9990000xx).
 */
import { Collections } from '@microrealestate/common';
import {
  _aggregateOwners,
  committedSlicesForTxn,
  ownerKeyOf,
  pay
} from '../managers/ownermanager.ts';
import { stableOwnerTxnId } from '../utils/ownerpaymenttxn.ts';
import * as NasManager from './fixtures/ownermanager.nas.ts';

const round = (n) => Math.round((Number(n) || 0) * 100) / 100;
const SCALE = Number(process.env.OWNER_WORLDS_SCALE) || 1;
const N = (n) => Math.max(20, Math.round(n * SCALE));

// ── the real pay(), over a state kept in memory ────────────────────────────────────────────────
let current = null;
const realBuildingFind = Collections.Building.find;
const realTenantFind = Collections.Tenant.find;
beforeAll(() => {
  Collections.Building.find = () => ({
    lean: async () => [current.toObject()],
    then: (resolve, reject) => Promise.resolve([current]).then(resolve, reject)
  });
  Collections.Tenant.find = () => ({ lean: async () => [] });
});
afterAll(() => {
  Collections.Building.find = realBuildingFind;
  Collections.Tenant.find = realTenantFind;
});

const clone = (state) => JSON.parse(JSON.stringify(state));
function docOf(state) {
  const rows = state.rows;
  rows.id = (id) => rows.find((r) => String(r._id) === String(id)) || null;
  return {
    _id: 'b1',
    name: 'RK-ΚΤΙΡΙΟ',
    units: state.units,
    ownerMonthlyExpenses: rows,
    toObject() {
      return JSON.parse(
        JSON.stringify({ _id: this._id, name: this.name, units: this.units, expenses: [], repairs: [], ownerMonthlyExpenses: this.ownerMonthlyExpenses })
      );
    },
    async save() {}
  };
}
const asBuilding = (state) => docOf(state).toObject();
const storedOf = (state) => round(state.rows.reduce((s, r) => s + r.payments.reduce((t, p) => t + p.amount, 0), 0));
async function payOn(state, ownerKey, payment) {
  current = docOf(state);
  const out = {};
  try {
    await pay({ realm: { _id: 'r1' }, params: { ownerKey }, body: { payment } }, { json: (v) => (out.answer = v) });
  } catch (error) {
    out.error = error.statusCode ?? error.status ?? 'error';
  }
  return out;
}
// what the window is told and what is written when the payment is typed again, on a copy of the state
async function retype(state, ownerKey, payload) {
  const copy = clone(state);
  const before = storedOf(copy);
  const out = await payOn(copy, ownerKey, { ...payload, txnId: stableOwnerTxnId(ownerKey, payload) });
  return {
    refused: out.error ?? null,
    already: !!out.answer?.alreadyRecorded,
    allocated: out.answer?.allocatedTotal ?? null,
    wrote: round(storedOf(copy) - before),
    state: copy
  };
}

// ── the worlds ──────────────────────────────────────────────────────────────────────────────────
function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const PERSONS = [
  { name: 'ΔΟΚΙΜΗ ΠΙ', taxId: '999000051' },
  { name: 'ΔΟΚΙΜΗ ΚΟΥ', taxId: '999000052' },
  { name: 'ΔΟΚΙΜΗ ΣΙΓΜΑ', taxId: '999000053' }
];
const SPELLINGS = ['', ' ΕΝΑ', ' ΔΥΟ', ' ΤΡΙΑ'];
const SHAPES = [
  [50, 50, 0],
  [60, 40, 0],
  [100, 0, 0],
  [40, 40, 0],
  [50, 30, 20],
  [34, 33, 33],
  [70, 30, 0]
];
const DATES = ['12/10/2026', '13/10/2026', '05/11/2026'];
const person = (i, v) => ({ name: PERSONS[i].name + SPELLINGS[v], taxId: PERSONS[i].taxId });
const keyOfPerson = (i, v) => ownerKeyOf(person(i, v));
const setVersion = (state, unitId, v) => {
  const u = state.units.find((x) => x.propertyId === unitId);
  for (const o of u.owners) if (o.taxId === PERSONS[0].taxId) o.name = person(0, v).name;
};
const keysOfP = (state) => [...new Set(state.units.flatMap((u) => u.owners.filter((o) => o.taxId === PERSONS[0].taxId).map((o) => ownerKeyOf(o))))];

function makeState(R) {
  const int = (a, b) => a + Math.floor(R() * (b - a + 1));
  const units = [];
  const rows = [];
  for (let u = 0, n = int(1, 4); u < n; u++) {
    const shape = SHAPES[int(0, SHAPES.length - 1)];
    units.push({
      propertyId: `p${u}`,
      atakNumber: `AK${u}`,
      floor: 1,
      owners: [0, 1, 2].map((i) => ({ ...person(i, 0), percentage: shape[i] })).filter((o) => o.percentage > 0)
    });
    for (let r = 0, k = int(1, 2); r < k; r++) {
      rows.push({ _id: `r${rows.length}`, expenseId: `x${rows.length}`, term: 2026100100 + (rows.length % 4) * 10000, amount: int(40, 200), source: 'owner-fixed', propertyId: `p${u}`, paid: false, payments: [] });
    }
  }
  return { units, rows };
}

// a payment typed in the window: «Αυτόματα» (no allocation), «Συγκεκριμένη» (one charge) or «Προσαρμοσμένη» (several);
// recorded through the real pay() with the id the app derives
async function type(state, R, key, tag, recorded, { identical = null, overpay = false } = {}) {
  const int = (a, b) => a + Math.floor(R() * (b - a + 1));
  const agg = _aggregateOwners([asBuilding(state)], new Set()).get(key);
  const owed = (agg ? agg.charges : []).filter((c) => c.outstanding > 0.005).sort((a, b) => a.term - b.term);
  let payload;
  if (identical) {
    payload = JSON.parse(JSON.stringify(identical));
  } else {
    if (!owed.length) return;
    const base = { date: DATES[int(0, 2)], type: ['cash', 'transfer', 'cheque'][int(0, 2)], reference: ['', 'RK-1', ' RK 2 '][int(0, 2)], description: ['', 'σημείωση'][int(0, 1)] };
    const mode = R();
    if (mode < 0.2 && owed.length) {
      const c = owed[int(0, owed.length - 1)];
      const amount = round(c.outstanding * (R() < 0.5 ? 1 : 0.5));
      payload = { ...base, amount, allocation: [{ ownerExpenseId: c.ownerExpenseId, amount }] };
    } else if (mode < 0.4 && owed.length > 1) {
      const picked = owed.slice(0, 2).map((c) => ({ ownerExpenseId: c.ownerExpenseId, amount: round(c.outstanding * (R() < 0.5 ? 1 : 0.5)) }));
      payload = { ...base, amount: round(picked.reduce((s, a) => s + a.amount, 0)), allocation: picked };
    } else {
      const total = round(owed.reduce((s, c) => s + c.outstanding, 0));
      payload = { ...base, amount: round(total * (overpay ? 1.6 : [0.25, 0.5, 1][int(0, 2)])) };
    }
  }
  if (!(payload.amount >= 0.01)) return;
  const out = await payOn(state, key, { ...payload, txnId: stableOwnerTxnId(key, payload) });
  if (out.answer && !out.answer.alreadyRecorded) {
    recorded.push({ tag, key, payload, landed: out.answer.allocatedTotal, full: out.answer.allocatedTotal >= payload.amount - 0.005 });
  }
}

// something to pay under his keys: charges re-saved higher or lower, shares changed, a new charge
function reshape(state, R) {
  const int = (a, b) => a + Math.floor(R() * (b - a + 1));
  if (R() < 0.6) for (const r of state.rows) if (R() < 0.5) r.amount += int(20, 90);
  if (R() < 0.25) for (const r of state.rows) if (R() < 0.4) r.amount = Math.max(10, Math.round(r.amount * 0.5));
  if (R() < 0.4) {
    const u = state.units[int(0, state.units.length - 1)];
    const p = u.owners.find((o) => o.taxId === PERSONS[0].taxId);
    const others = u.owners.filter((o) => o !== p);
    if (others.length === 1) {
      p.percentage = 70;
      others[0].percentage = 30;
    }
  }
  if (R() < 0.4) {
    const u = state.units[int(0, state.units.length - 1)];
    state.rows.push({ _id: `r${state.rows.length}`, expenseId: `x${state.rows.length}`, term: 2026110100, amount: int(30, 120), source: 'owner-fixed', propertyId: u.propertyId, paid: false, payments: [] });
  }
}

const stats = { worlds: 0, retyped: 0, fullPayments: 0, partialPayments: 0, halfCorrected: 0, halfCorrectedWithDebt: 0, otherPage: 0, oldPageAfterNewPayment: 0, twoCorrections: 0 };
const failures = [];
const fail = (seed, text) => failures.length < 8 && failures.push(`seed ${seed}: ${text}`);

describe('a fully recorded payment typed again, from every page of the person who recorded it (through pay())', () => {
  it('the reviewer\'s case: 100 across two apartments, the first at 70 / 30 and corrected there only: both pages write 0', async () => {
    const P = person(0, 0);
    const Q = person(1, 0);
    const state = {
      units: ['p0', 'p1'].map((id, i) => ({ propertyId: id, atakNumber: `AK${i}`, floor: 1, owners: [{ ...P, percentage: 50 }, { ...Q, percentage: 50 }] })),
      rows: ['r0', 'r1'].map((id, i) => ({ _id: id, expenseId: `x${i}`, term: 2026100100 + i * 10000, amount: 100, source: 'owner-fixed', propertyId: `p${i}`, paid: false, payments: [] }))
    };
    const base = { date: '12/10/2026', amount: 100, type: 'cash', reference: '', description: '' };
    expect((await payOn(state, ownerKeyOf(P), { ...base, txnId: stableOwnerTxnId(ownerKeyOf(P), base) })).answer.allocatedTotal).toBe(100);
    const coBase = { date: '12/10/2026', amount: 50, type: 'cash', reference: '', description: '' };
    await payOn(state, ownerKeyOf(Q), { ...coBase, txnId: stableOwnerTxnId(ownerKeyOf(Q), coBase) });
    expect(storedOf(state)).toBe(150);
    // the first apartment at 70 / 30; his name corrected there only
    state.units[0].owners[0].percentage = 70;
    state.units[0].owners[1].percentage = 30;
    setVersion(state, 'p0', 1);
    const mine = _aggregateOwners([asBuilding(state)], new Set()).get(keyOfPerson(0, 1));
    expect([mine.totalPaid, mine.totalOutstanding]).toEqual([50, 20]); // he HAS something to pay under the new name
    for (const [page, k] of [['new-name page', keyOfPerson(0, 1)], ['old-name page', keyOfPerson(0, 0)]]) {
      const again = await retype(state, k, base);
      expect([page, again.already, again.wrote]).toEqual([page, true, 0]);
    }
  });

  it(`writes 0 from every page: ${N(1100)} random worlds`, async () => {
    for (let seed = 1; seed <= N(1100) && failures.length < 8; seed++) {
      const R = mulberry32(seed * 6571 + 5);
      const int = (a, b) => a + Math.floor(R() * (b - a + 1));
      const state = makeState(R);
      const recorded = [];
      stats.worlds++;
      // era 0: he types (under the key he has), a co-owner types and may overpay, now and then his identical payment
      for (let n = int(1, 3); n > 0; n--) await type(state, R, keyOfPerson(0, 0), 'P0', recorded, { overpay: R() < 0.25 });
      const first = recorded[0];
      await type(state, R, keyOfPerson(1, 0), 'Q', [], { identical: first && R() < 0.5 ? first.payload : null, overpay: R() < 0.4 });
      reshape(state, R);
      // the name is corrected: in none / some / all of his apartments, and perhaps again
      const ids = state.units.map((u) => u.propertyId);
      const pick = () => ids.filter(() => R() < 0.5);
      const kind = R();
      let step1 = kind < 0.15 ? [] : kind < 0.4 ? ids : pick();
      for (const id of step1) setVersion(state, id, 1);
      // more payments, under the new name where he has it
      if (step1.length && R() < 0.6) await type(state, R, keyOfPerson(0, 1), 'P1', recorded, { overpay: R() < 0.2 });
      if (R() < 0.4) reshape(state, R);
      if (step1.length && R() < 0.35) {
        const step2 = step1.filter(() => R() < 0.6);
        for (const id of step2) setVersion(state, id, 2);
        if (step2.length) stats.twoCorrections++;
      }
      if (R() < 0.4) reshape(state, R);

      const pages = keysOfP(state);
      if (pages.length > 1) {
        stats.halfCorrected++;
        const agg = _aggregateOwners([asBuilding(state)], new Set());
        if (pages.some((k) => (agg.get(k)?.totalOutstanding || 0) > 0.005)) stats.halfCorrectedWithDebt++;
      }
      for (const x of recorded) {
        for (const page of pages) {
          const again = await retype(state, page, x.payload);
          stats.retyped++;
          if (page !== x.key) stats.otherPage++;
          if (x.tag === 'P1' && page !== x.key) stats.oldPageAfterNewPayment++;
          if (x.full) {
            stats.fullPayments++;
            if (again.refused !== null || !again.already || again.wrote !== 0) {
              fail(seed, `fully recorded ${x.landed} (${x.payload.allocation ? 'allocation' : 'auto'}), typed again from ${page.slice(-14)} (${pages.length} pages): ${JSON.stringify({ refused: again.refused, already: again.already, wrote: again.wrote })}`);
            }
          } else {
            stats.partialPayments++;
            // the remainder is written once, then 0
            const second = await retype(again.state, page, x.payload);
            if (again.wrote > round(x.payload.amount - x.landed) + 0.005 || second.wrote !== 0) {
              fail(seed, `partly recorded ${x.landed} of ${x.payload.amount}: wrote ${again.wrote}, then ${second.wrote}`);
            }
          }
        }
      }
    }
    process.stdout.write(
      `[pages] ${stats.worlds} worlds, ${stats.retyped} payments typed again from every page (${stats.fullPayments} fully recorded, ${stats.partialPayments} partly), ` +
        `${stats.halfCorrected} worlds half-corrected (${stats.halfCorrectedWithDebt} with debt under a page's key), ${stats.otherPage} typed from another page than the one it was recorded on, ` +
        `${stats.oldPageAfterNewPayment} from an old-name page after a new-name payment, ${stats.twoCorrections} corrected twice\n`
    );
    expect(failures).toEqual([]);
    // what the test is about was exercised
    expect(stats.halfCorrected).toBeGreaterThan(N(1100) * 0.15);
    expect(stats.halfCorrectedWithDebt).toBeGreaterThan(N(1100) * 0.08);
    expect(stats.fullPayments).toBeGreaterThan(N(1100));
    expect(stats.oldPageAfterNewPayment).toBeGreaterThan(N(1100) * 0.03);
    expect(stats.twoCorrections).toBeGreaterThan(N(1100) * 0.03);
  }, 900000);
});

describe('it never swallows another person\'s payment', () => {
  const T = 2026100100;
  const rows = (n) =>
    Array.from({ length: n }, (_, i) => ({ _id: `r${i}`, expenseId: `x${i}`, term: T + i * 10000, amount: 100, source: 'owner-fixed', propertyId: 'p0', paid: false, payments: [] }));
  const payload = { date: '12/10/2026', amount: 25, type: 'cash', reference: 'RK-1', description: 'σημείωση' };
  const typeIt = (state, key) => payOn(state, key, { ...payload, txnId: stableOwnerTxnId(key, payload) });
  // what nas recognises of that payment for that key
  const nasRecognises = (state, key) => NasManager.committedSlicesForTxn([asBuilding(state)], stableOwnerTxnId(key, payload), key).total;
  const nowRecognises = (state, key) =>
    committedSlicesForTxn([asBuilding(state)], stableOwnerTxnId(key, payload), key, (tag) => stableOwnerTxnId(tag, payload)).total;

  it('a co-owner (another ΑΦΜ): his identical payment is recorded', async () => {
    const A = { ...person(0, 0), percentage: 50 };
    const B = { ...person(1, 0), percentage: 50 };
    const state = { units: [{ propertyId: 'p0', atakNumber: 'AK0', floor: 1, owners: [A, B] }], rows: rows(3) };
    expect((await typeIt(state, ownerKeyOf(A))).answer.allocatedTotal).toBe(25);
    const theirs = await typeIt(state, ownerKeyOf(B));
    expect(theirs.answer.alreadyRecorded).toBeFalsy();
    expect(theirs.answer.allocatedTotal).toBe(25);
    expect(storedOf(state)).toBe(50);
    expect(nowRecognises(state, ownerKeyOf(B))).toBe(nasRecognises(state, ownerKeyOf(B)));
  });

  it('a namesake (the same name, another ΑΦΜ): his identical payment is recorded', async () => {
    const A = { ...person(0, 0), percentage: 50 };
    const twin = { name: A.name, taxId: '999000059', percentage: 50 };
    const state = { units: [{ propertyId: 'p0', atakNumber: 'AK0', floor: 1, owners: [A, twin] }], rows: rows(3) };
    expect((await typeIt(state, ownerKeyOf(A))).answer.allocatedTotal).toBe(25);
    const theirs = await typeIt(state, ownerKeyOf(twin));
    expect(theirs.answer.alreadyRecorded).toBeFalsy();
    expect(theirs.answer.allocatedTotal).toBe(25);
    expect(storedOf(state)).toBe(50);
    expect(nowRecognises(state, ownerKeyOf(twin))).toBe(nasRecognises(state, ownerKeyOf(twin)));
  });

  it('two current owners of ONE apartment sharing an ΑΦΜ are two people: each has his identical payment recorded', async () => {
    const X = { name: 'ΔΟΚΙΜΗ ΧΙ ΕΝΑ', taxId: '999000051', percentage: 50 };
    const Y = { name: 'ΔΟΚΙΜΗ ΧΙ ΔΥΟ', taxId: '999000051', percentage: 50 };
    const state = { units: [{ propertyId: 'p0', atakNumber: 'AK0', floor: 1, owners: [X, Y] }], rows: rows(4) };
    expect((await typeIt(state, ownerKeyOf(X))).answer.allocatedTotal).toBe(25);
    const theirs = await typeIt(state, ownerKeyOf(Y));
    expect(theirs.answer.alreadyRecorded).toBeFalsy();
    expect(theirs.answer.allocatedTotal).toBe(25);
    expect(storedOf(state)).toBe(50);
    expect(nowRecognises(state, ownerKeyOf(Y))).toBe(nasRecognises(state, ownerKeyOf(Y)));
    // and X typing his own again is still recognised
    expect((await typeIt(state, ownerKeyOf(X))).answer.alreadyRecorded).toBe(true);
    expect(storedOf(state)).toBe(50);
  });

  // two apartments, one person in each: nothing but the ΑΦΜ tells them apart
  const twoApartments = (first, second) => ({
    units: [
      { propertyId: 'p0', atakNumber: 'AK0', floor: 1, owners: [{ ...first, percentage: 100 }] },
      { propertyId: 'p1', atakNumber: 'AK1', floor: 1, owners: [{ ...second, percentage: 100 }] }
    ],
    rows: [
      { _id: 'r0', expenseId: 'x0', term: T, amount: 100, source: 'owner-fixed', propertyId: 'p0', paid: false, payments: [] },
      { _id: 'r1', expenseId: 'x1', term: T, amount: 100, source: 'owner-fixed', propertyId: 'p1', paid: false, payments: [] }
    ]
  });

  it('the owner of ANOTHER apartment (another ΑΦΜ) types the identical payment: it is recorded', async () => {
    const A = person(0, 0);
    const C = person(1, 0);
    const state = twoApartments(A, C);
    expect((await typeIt(state, ownerKeyOf(A))).answer.allocatedTotal).toBe(25);
    const theirs = await typeIt(state, ownerKeyOf(C));
    expect(theirs.answer.alreadyRecorded).toBeFalsy();
    expect(theirs.answer.allocatedTotal).toBe(25);
    expect(storedOf(state)).toBe(50);
    expect(nowRecognises(state, ownerKeyOf(C))).toBe(nasRecognises(state, ownerKeyOf(C)));
  });

  it('a namesake in another apartment (the same name, another ΑΦΜ): his identical payment is recorded', async () => {
    const A = person(0, 0);
    const twin = { name: A.name, taxId: '999000059' };
    const state = twoApartments(A, twin);
    expect((await typeIt(state, ownerKeyOf(A))).answer.allocatedTotal).toBe(25);
    const theirs = await typeIt(state, ownerKeyOf(twin));
    expect(theirs.answer.alreadyRecorded).toBeFalsy();
    expect(storedOf(state)).toBe(50);
    expect(nowRecognises(state, ownerKeyOf(twin))).toBe(nasRecognises(state, ownerKeyOf(twin)));
  });

  it('an `m:` key or an owner with no ΑΦΜ gets no alternates: the identical payments of two of them are two payments', async () => {
    const M = { name: 'ΔΟΚΙΜΗ ΜΙ', memberId: 'abc123' };
    const N = { name: 'ΔΟΚΙΜΗ ΝΙ' };
    const state = twoApartments(M, N);
    expect((await typeIt(state, ownerKeyOf(M))).answer.allocatedTotal).toBe(25);
    expect(nowRecognises(state, ownerKeyOf(N))).toBe(0);
    const theirs = await typeIt(state, ownerKeyOf(N));
    expect(theirs.answer.alreadyRecorded).toBeFalsy();
    expect(theirs.answer.allocatedTotal).toBe(25);
    expect(storedOf(state)).toBe(50);
    // and one with no ΑΦΜ at all next to another with none
    const bare = twoApartments({ name: 'ΔΟΚΙΜΗ ΞΙ' }, { name: 'ΔΟΚΙΜΗ ΟΜΙΚΡΟΝ' });
    expect((await typeIt(bare, ownerKeyOf(bare.units[0].owners[0]))).answer.allocatedTotal).toBe(25);
    expect((await typeIt(bare, ownerKeyOf(bare.units[1].owners[0]))).answer.allocatedTotal).toBe(25);
    expect(storedOf(bare)).toBe(50);
  });
});
