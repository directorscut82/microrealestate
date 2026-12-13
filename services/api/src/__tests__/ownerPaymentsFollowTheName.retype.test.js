/* eslint-env node, jest */
/**
 * AMENDMENT 2 — THE INVARIANT, extended to the payment typed again.
 *
 * The landlord app gives a payment an id derived from the payer's KEY and from what was typed, so the
 * identical payment typed again is answered «Αυτή ακριβώς η καταβολή έχει ήδη καταγραφεί» and nothing is
 * stored. After the payer's name is corrected his key differs, so the same typed payment carries another id.
 * pay() now also counts as already recorded what is stored under the id the app derived for an EARLIER key of
 * the same person (a stored tag that resolves to the requester's key), when — and only when — the id it
 * received is the one the app derives for this key and this payload.
 *
 * Through the REAL pay() on random worlds (one to four apartments, co-owners, payments typed «Αυτόματα» and
 * on one charge, a co-owner's IDENTICAL payment, one correction or two in a row):
 *  (a) correcting only a name, everywhere: typing each recorded payment again with the id the app derives under
 *      the NEW key gets exactly the answer the old key got before the correction (recognised, written, refused);
 *  (b) several earlier keys of one person: the second correction does not change an answer either;
 *  (c) corrected in one apartment only: the key he had answers as before; the new key recognises exactly the
 *      slices of AMENDMENT 3 (stored under the id derived for the key they are tagged with, that key being his);
 *  (d) where no correction was made, what is recognised is what nas recognises, a co-owner's identical payment
 *      included (it is never mistaken for his);
 *  (e) an id the app does not derive for this key and payload gets no alternates.
 * Synthetic data only (ΑΦΜ 9990000xx).
 */
import { isDeepStrictEqual } from 'node:util';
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
// typing the payment again, on a copy of the state: what the window would be told and what would be written
async function retype(state, ownerKey, payload, txnId = stableOwnerTxnId(ownerKey, payload)) {
  const copy = clone(state);
  const before = storedOf(copy);
  const out = await payOn(copy, ownerKey, { ...payload, txnId });
  return {
    refused: out.error ?? null,
    already: !!out.answer?.alreadyRecorded,
    allocated: out.answer?.allocatedTotal ?? null,
    reconciled: out.answer?.reconciledTotal ?? null,
    wrote: round(storedOf(copy) - before)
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
  [100, 0, 0],
  [60, 40, 0],
  [40, 40, 0],
  [50, 30, 20],
  [34, 33, 33]
];
const DATES = ['12/10/2026', '13/10/2026', '05/11/2026'];
const REFERENCES = ['', '', 'RK-1', ' RK 2 ', 'ΑΡ|1'];
const NOTES = ['', '', 'σημείωση', ' ένα | δύο '];
const person = (i, v) => ({ name: PERSONS[i].name + SPELLINGS[v], taxId: PERSONS[i].taxId });
const keyOfPerson = (i, v) => ownerKeyOf(person(i, v));

function makeState(R) {
  const int = (a, b) => a + Math.floor(R() * (b - a + 1));
  const nUnits = int(1, 4);
  const units = [];
  const rows = [];
  for (let u = 0; u < nUnits; u++) {
    const shape = SHAPES[int(0, SHAPES.length - 1)];
    units.push({
      propertyId: `p${u}`,
      atakNumber: `AK${u}`,
      floor: 1,
      owners: [0, 1, 2].map((i) => ({ ...person(i, 0), percentage: shape[i] })).filter((o) => o.percentage > 0)
    });
    for (let r = 0, n = int(1, 2); r < n; r++) {
      rows.push({ _id: `r${rows.length}`, expenseId: `x${rows.length}`, term: 2026100100 + (rows.length % 3) * 10000, amount: int(40, 200), source: 'owner-fixed', propertyId: `p${u}`, paid: false, payments: [] });
    }
  }
  if (R() < 0.2) {
    rows.push({ _id: `r${rows.length}`, expenseId: `x${rows.length}`, term: 2026100100, amount: int(60, 120), source: 'owner-fixed', propertyId: null, paid: false, payments: [] });
  }
  return { units, rows };
}
// correct person i's name in the given apartments, version `from` → `to`
const correct = (state, i, from, to, only) => {
  for (const u of state.units) {
    if (only && !only.includes(u.propertyId)) continue;
    for (const o of u.owners) if (ownerKeyOf(o) === keyOfPerson(i, from)) o.name = person(i, to).name;
  }
};
const unitsOf = (state, i, v) => state.units.filter((u) => u.owners.some((o) => ownerKeyOf(o) === keyOfPerson(i, v))).map((u) => u.propertyId);

// the payments a person types in a row: «Αυτόματα» mostly, one charge now and then; every one is recorded
// through the real pay() with the id the app derives
async function typePayments(state, R, who, i, v, recorded, identicalTo) {
  const int = (a, b) => a + Math.floor(R() * (b - a + 1));
  const key = keyOfPerson(i, v);
  const count = int(1, 3);
  for (let n = 0; n < count; n++) {
    const agg = _aggregateOwners([asBuilding(state)], new Set()).get(key);
    const owed = (agg ? agg.charges : []).filter((c) => c.outstanding > 0.005).sort((a, b) => a.term - b.term);
    if (!owed.length) return;
    let payload;
    if (identicalTo && n === 0) {
      payload = JSON.parse(JSON.stringify(identicalTo));
    } else if (R() < 0.2) {
      const c = owed[int(0, owed.length - 1)];
      const amount = round(c.outstanding * (R() < 0.5 ? 1 : 0.5));
      payload = { date: DATES[int(0, 2)], amount, type: ['cash', 'transfer', 'cheque'][int(0, 2)], reference: REFERENCES[int(0, 4)], description: NOTES[int(0, 3)], allocation: [{ ownerExpenseId: c.ownerExpenseId, amount }] };
    } else {
      const total = round(owed.reduce((s, c) => s + c.outstanding, 0));
      const amount = round(total * [0.25, 0.5, 1, 1.3][int(0, 3)]);
      payload = { date: DATES[int(0, 2)], amount, type: ['cash', 'transfer', 'cheque'][int(0, 2)], reference: REFERENCES[int(0, 4)], description: NOTES[int(0, 3)] };
    }
    if (!(payload.amount >= 0.01)) continue;
    const out = await payOn(state, key, { ...payload, txnId: stableOwnerTxnId(key, payload) });
    if (out.answer && !out.answer.alreadyRecorded) recorded.push({ who, i, key, payload });
  }
}

// the rule, written out independently of the resolver: a tag is the requester's when it equals his key or it
// is no key of the row's owner set and the one key of that set with its ΑΦΜ is his
const taxOf = (k) => (k.startsWith('n:') && k.includes('|') ? k.slice(k.lastIndexOf('|') + 1) : '');
const rowKeysOf = (state, row) => {
  const own = (u) => u.owners.map((o) => ownerKeyOf(o)).filter(Boolean);
  const unit = row.propertyId && state.units.find((u) => u.propertyId === row.propertyId);
  const ks = unit ? own(unit) : [];
  return ks.length ? ks : [...new Set(state.units.flatMap(own))];
};
const resolvesTo = (requester, tag, ks) => {
  if (tag === requester) return true;
  const tax = taxOf(tag);
  if (!tag || !tax || ks.includes(tag)) return false;
  const carriers = [...new Set(ks.filter((k) => taxOf(k) === tax))];
  return carriers.length === 1 && carriers[0] === requester;
};
// what the payment typed again should be recognised as (AMENDMENT 3, written out independently of the code under
// test): the slices stored under the id the app derived for the requester's key and tagged with it (or resolving
// to it), and — wherever they sit — those stored under the id derived for ANOTHER KEY of his and tagged with it:
// a key in the realm (payment tag or current owner key) with the same non-empty ΑΦΜ that is nowhere a current
// owner of the same apartment as the requester's key
const otherKeys = (state, requester) => {
  const tax = taxOf(requester);
  const seen = new Set();
  const together = new Set();
  for (const u of state.units) {
    const ks = u.owners.map((o) => ownerKeyOf(o)).filter(Boolean);
    ks.forEach((k) => seen.add(k));
    if (ks.includes(requester)) ks.forEach((k) => together.add(k));
  }
  for (const row of state.rows) for (const p of row.payments) if (p.txnId && p.ownerKey) seen.add(String(p.ownerKey));
  return tax ? [...seen].filter((k) => k !== requester && taxOf(k) === tax && !together.has(k)) : [];
};
const oracle = (state, requester, payload) => {
  let total = 0;
  const byCharge = new Map();
  const others = otherKeys(state, requester);
  for (const row of state.rows) {
    for (const p of row.payments) {
      const tag = String(p.ownerKey || '');
      if (!p.txnId) continue;
      const own = p.txnId === stableOwnerTxnId(requester, payload) && resolvesTo(requester, tag, rowKeysOf(state, row));
      const earlier = others.includes(tag) && p.txnId === stableOwnerTxnId(tag, payload);
      if (own || earlier) {
        byCharge.set(row._id, round((byCharge.get(row._id) || 0) + p.amount));
        total = round(total + p.amount);
      }
    }
  }
  return { total, byCharge };
};
const committedNow = (state, requester, payload) => {
  const txnId = stableOwnerTxnId(requester, payload);
  return committedSlicesForTxn([asBuilding(state)], txnId, requester, (tag) => stableOwnerTxnId(tag, payload));
};
const sameCommitted = (x, y) => x.total === y.total && JSON.stringify([...x.byCharge].sort()) === JSON.stringify([...y.byCharge].sort());

describe('a payment typed again after the payer\'s name was corrected', () => {
  const stats = { worlds: 0, replayed: 0, recognised: 0, partiallyLanded: 0, twoKeys: 0, identicalCoOwner: 0, partial: 0, partialPairs: 0, noCorrectionPairs: 0, ids: 0 };
  const failures = [];
  const fail = (seed, text) => failures.length < 8 && failures.push(`seed ${seed}: ${text}`);

  it(`gets the answer it got before: ${N(700)} worlds corrected everywhere and then again, ${N(700)} in one apartment only`, async () => {
    for (let seed = 1; seed <= N(700) && failures.length < 8; seed++) {
      const R = mulberry32(seed * 7919);
      const state = makeState(R);
      const recorded = [];
      stats.worlds++;
      // era 0: he types, a co-owner types — now and then the IDENTICAL payment
      await typePayments(state, R, 'P', 0, 0, recorded);
      const first = recorded.find((x) => x.who === 'P');
      const identical = first && R() < 0.5 ? first.payload : null;
      await typePayments(state, R, 'Q', 1, 0, recorded, identical);
      if (recorded.some((x) => x.who === 'Q' && identical && isDeepStrictEqual(x.payload, identical))) stats.identicalCoOwner++;

      // (d) no correction made: what is recognised is what nas recognises
      for (const x of recorded) {
        const txnId = stableOwnerTxnId(x.key, x.payload);
        const now = committedNow(state, x.key, x.payload);
        const nas = NasManager.committedSlicesForTxn([asBuilding(state)], txnId, x.key);
        stats.noCorrectionPairs++;
        if (!sameCommitted(now, nas)) fail(seed, `no correction: ${x.who} recognised ${now.total}, nas ${nas.total}`);
      }

      // (a) the name is corrected in every apartment of his; (b) and corrected again
      let from = 0;
      for (const to of [1, 2]) {
        if (to === 2 && R() < 0.4) break;
        const before = clone(state);
        correct(state, 0, from, to);
        for (const x of recorded) {
          const kb = x.who === 'P' ? keyOfPerson(0, from) : x.key;
          const ka = x.who === 'P' ? keyOfPerson(0, to) : x.key;
          const answerBefore = await retype(before, kb, x.payload);
          const answerAfter = await retype(state, ka, x.payload);
          stats.replayed++;
          if (answerAfter.already) stats.recognised++;
          if (answerAfter.allocated !== null && answerAfter.allocated < x.payload.amount - 0.005) stats.partiallyLanded++;
          if (to === 2 && x.who === 'P') stats.twoKeys++;
          if (!isDeepStrictEqual(answerBefore, answerAfter)) fail(seed, `${x.who} to version ${to}: before ${JSON.stringify(answerBefore)} after ${JSON.stringify(answerAfter)}`);
        }
        // era 1: he types under his new key (the next correction has an earlier key more to resolve)
        if (to === 1 && R() < 0.7) await typePayments(state, R, 'P', 0, 1, recorded);
        from = to;
      }
    }
    // (c) corrected in ONE apartment only
    for (let seed = 1; seed <= N(700) && failures.length < 8; seed++) {
      const R = mulberry32(seed * 104729 + 3);
      const state = makeState(R);
      const apartments = unitsOf(state, 0, 0);
      if (apartments.length < 2) continue;
      const recorded = [];
      await typePayments(state, R, 'P', 0, 0, recorded);
      const first = recorded.find((x) => x.who === 'P');
      await typePayments(state, R, 'Q', 1, 0, recorded, first && R() < 0.5 ? first.payload : null);
      const before = clone(state);
      const chosen = apartments.filter(() => R() < 0.5);
      if (!chosen.length || chosen.length === apartments.length) chosen.splice(0, chosen.length, apartments[0]);
      correct(state, 0, 0, 1, chosen);
      stats.partial++;
      for (const x of recorded) {
        if (x.who === 'P') {
          // the key he had: still his page; the answer is the one it gave before
          const answerBefore = await retype(before, x.key, x.payload);
          const answerAfter = await retype(state, x.key, x.payload);
          stats.partialPairs++;
          if (!isDeepStrictEqual(answerBefore, answerAfter)) fail(seed, `partial, old key: before ${JSON.stringify(answerBefore)} after ${JSON.stringify(answerAfter)}`);
          // the key he has now: exactly what resolves to it
          const k1 = keyOfPerson(0, 1);
          const now = committedNow(state, k1, x.payload);
          const want = oracle(state, k1, x.payload);
          if (!sameCommitted(now, want)) fail(seed, `partial, new key: recognised ${now.total}, the rule says ${want.total}`);
          if (now.total > 0.005) stats.recognised++;
        } else {
          const answerBefore = await retype(before, x.key, x.payload);
          const answerAfter = await retype(state, x.key, x.payload);
          if (!isDeepStrictEqual(answerBefore, answerAfter)) fail(seed, `partial, co-owner: before ${JSON.stringify(answerBefore)} after ${JSON.stringify(answerAfter)}`);
        }
      }
    }
    process.stdout.write(
      `[retype] ${stats.worlds} worlds corrected everywhere, ${stats.replayed} payments typed again before/after (${stats.recognised} recognised, ${stats.partiallyLanded} only partly landed, ${stats.twoKeys} of his after two corrections, ${stats.identicalCoOwner} worlds with a co-owner's identical payment); ` +
        `${stats.partial} worlds corrected in one apartment only, ${stats.partialPairs} payments; no correction: ${stats.noCorrectionPairs} payments equal nas\n`
    );
    expect(failures).toEqual([]);
    // what the test is about was exercised
    expect(stats.replayed).toBeGreaterThan(N(700));
    expect(stats.recognised).toBeGreaterThan(N(700) / 2);
    expect(stats.twoKeys).toBeGreaterThan(N(100));
    expect(stats.identicalCoOwner).toBeGreaterThan(N(100));
    expect(stats.partial).toBeGreaterThan(N(100));
  }, 900000);

  it('a payment that differs in amount, date, type, reference or note is a new payment: recorded after the correction as before it', async () => {
    const state = {
      units: [{ propertyId: 'p0', atakNumber: 'AK0', floor: 1, owners: [{ ...person(0, 0), percentage: 50 }, { ...person(1, 0), percentage: 50 }] }],
      rows: [0, 1, 2].map((i) => ({ _id: `r${i}`, expenseId: `x${i}`, term: 2026100100 + i * 10000, amount: 100, source: 'owner-fixed', propertyId: 'p0', paid: false, payments: [] }))
    };
    const base = { date: '12/10/2026', amount: 25, type: 'cash', reference: 'RK-1', description: 'σημείωση' };
    const recorded = await payOn(state, keyOfPerson(0, 0), { ...base, txnId: stableOwnerTxnId(keyOfPerson(0, 0), base) });
    expect(recorded.answer.allocatedTotal).toBe(25);
    const before = clone(state);
    correct(state, 0, 0, 1);
    const variations = {
      amount: { ...base, amount: 26 },
      date: { ...base, date: '13/10/2026' },
      type: { ...base, type: 'transfer' },
      reference: { ...base, reference: 'RK-2' },
      note: { ...base, description: 'άλλη σημείωση' }
    };
    // the identical payment is recognised, whatever name he has
    expect((await retype(before, keyOfPerson(0, 0), base)).already).toBe(true);
    expect((await retype(state, keyOfPerson(0, 1), base)).already).toBe(true);
    for (const [field, payload] of Object.entries(variations)) {
      const answerBefore = await retype(before, keyOfPerson(0, 0), payload);
      const answerAfter = await retype(state, keyOfPerson(0, 1), payload);
      expect([field, answerAfter.already, answerAfter.wrote]).toEqual([field, false, payload.amount]);
      expect([field, answerAfter]).toEqual([field, answerBefore]);
    }
  }, 60000);

  it('an id the app does not derive for this key and payload gets no alternates (another client, an API caller)', async () => {
    let checked = 0;
    for (let seed = 1; seed <= N(300); seed++) {
      const r = mulberry32(seed * 31 + 7);
      const state = makeState(r);
      const recorded = [];
      await typePayments(state, r, 'P', 0, 0, recorded);
      const x = recorded.find((y) => y.who === 'P');
      if (!x) continue;
      correct(state, 0, 0, 1);
      const k1 = keyOfPerson(0, 1);
      // the id of the app: recognised; another id for the same payment: not
      const app = await retype(state, k1, x.payload);
      const other = await retype(state, k1, x.payload, `RK-API-${seed}-ANOTHER-CLIENT`);
      checked++;
      expect(app.already || app.allocated !== null).toBe(true);
      expect(other.reconciled).toBeNull();
      expect(other.already).toBe(false);
    }
    expect(checked).toBeGreaterThan(N(100));
  }, 300000);
});
