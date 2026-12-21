/* eslint-env node, jest */
/**
 * A replay of an owner payment (same `txnId`) after a name was corrected — AMENDMENT 1.
 *
 * `committedSlicesForTxn` says which slices of a payment are already recorded for a requester. On nas a
 * slice counts when its stored tag EQUALS the requester's key. Now it also counts when the tag RESOLVES
 * to the requester's key; the resolver only adds. A person on several apartments whose name is corrected
 * in some of them is the ordinary half-corrected state: from his page under the OLD name (he still exists
 * under it) the identical payment must be recognised in full, as on nas.
 *
 *  1. the reviewer's case through the real `pay()`;
 *  2. random worlds: what is recognised is never LESS than on nas for the same stored rows, and is exactly
 *     what an independent reading of the rule says.
 * Synthetic data only (ΑΦΜ 9990000xx).
 */
import { Collections, OwnerStatement } from '@microrealestate/common';
import {
  _aggregateOwners,
  autoSpreadOwnerPayment,
  committedSlicesForTxn,
  ownerKeyOf,
  pay
} from '../managers/ownermanager.ts';
import * as NasManager from './fixtures/ownermanager.nas.ts';

const round = (n) => Math.round((Number(n) || 0) * 100) / 100;

// ── 1. the reviewer's case, through the real pay() ───────────────────────────────────────────────
describe('a person on two apartments, corrected in the first only, replays his payment', () => {
  const T = 2026100100;
  const P = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000011', percentage: 50 };
  const P_NEW = { ...P, name: 'ΔΟΚΙΜΗ ΑΛΦΑΣ' };
  const Q = { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', taxId: '999000012', percentage: 50 };
  const K_OLD = ownerKeyOf(P);
  const K_NEW = ownerKeyOf(P_NEW);
  const TXN = 'RKTXN-REPLAY-1';

  let state;
  let doc;
  const realBuildingFind = Collections.Building.find;
  const realTenantFind = Collections.Tenant.find;
  beforeAll(() => {
    Collections.Building.find = () => ({
      lean: async () => [doc.toObject()],
      then: (resolve, reject) => Promise.resolve([doc]).then(resolve, reject)
    });
    Collections.Tenant.find = () => ({ lean: async () => [] });
  });
  afterAll(() => {
    Collections.Building.find = realBuildingFind;
    Collections.Tenant.find = realTenantFind;
  });
  beforeEach(() => {
    // two apartments, the same two co-owners 50 / 50, a charge of 100 on each
    state = {
      units: [
        { propertyId: 'p1', atakNumber: 'AK1', floor: 1, owners: [{ ...P }, { ...Q }] },
        { propertyId: 'p2', atakNumber: 'AK2', floor: 1, owners: [{ ...P }, { ...Q }] }
      ],
      rows: ['r1', 'r2'].map((_id, i) => ({
        _id,
        expenseId: `x${i + 1}`,
        term: T,
        amount: 100,
        source: 'owner-fixed',
        propertyId: `p${i + 1}`,
        paid: false,
        payments: []
      }))
    };
    const rows = state.rows;
    rows.id = (id) => rows.find((r) => String(r._id) === String(id)) || null;
    doc = {
      _id: 'b1',
      name: 'RK-ΚΤΙΡΙΟ',
      units: state.units,
      ownerMonthlyExpenses: rows,
      toObject() {
        return JSON.parse(
          JSON.stringify({
            _id: this._id,
            name: this.name,
            units: this.units,
            expenses: [],
            repairs: [],
            ownerMonthlyExpenses: this.ownerMonthlyExpenses
          })
        );
      },
      async save() {}
    };
  });

  const record = async (ownerKey, amount, txnId) => {
    const out = {};
    try {
      await pay(
        {
          realm: { _id: 'r1' },
          params: { ownerKey },
          body: { payment: { amount, date: '15/10/2026', type: 'cash', txnId } }
        },
        { json: (v) => (out.answer = v) }
      );
    } catch (error) {
      out.error = error;
    }
    return out;
  };
  const stored = () => round(state.rows.reduce((s, r) => s + r.payments.reduce((t, p) => t + p.amount, 0), 0));
  const tagsOf = (row) => row.payments.map((p) => [p.amount, p.ownerKey === K_OLD ? 'old' : p.ownerKey === K_NEW ? 'new' : '?']);
  // what pay() would do on nas, from the nas copies of the readers (its auto-spread arithmetic is unchanged)
  const nasWould = (ownerKey, amount, txnId) => {
    const buildings = [doc.toObject()];
    const committed = NasManager.committedSlicesForTxn(buildings, txnId, ownerKey);
    const mine = NasManager._aggregateOwners(buildings, new Set()).get(ownerKey);
    const owed = (mine ? mine.charges : [])
      .filter((c) => c.outstanding > 0.005)
      .sort((a, b) => a.term - b.term)
      .map((c) => ({ ownerExpenseId: c.ownerExpenseId, amount: c.outstanding }));
    const remainder = round(amount - committed.total);
    const allocation = remainder > 0.005 ? autoSpreadOwnerPayment(remainder, owed) : [];
    return { recognised: committed.total, writes: round(allocation.reduce((s, a) => s + a.amount, 0)) };
  };

  const paidInTwo = async () => {
    const first = await record(K_OLD, 100, TXN);
    expect(first.error).toBeUndefined();
    expect(first.answer.allocatedTotal).toBe(100);
    expect(state.rows.map(tagsOf)).toEqual([[[50, 'old']], [[50, 'old']]]);
  };
  // his name is corrected in the FIRST apartment only
  const correctInFirst = () => {
    state.units[0].owners[0].name = P_NEW.name;
  };

  it('the identical payment entered again under the OLD name is recognised in full and writes nothing (as on nas)', async () => {
    await paidInTwo();
    correctInFirst();
    expect(nasWould(K_OLD, 100, TXN)).toEqual({ recognised: 100, writes: 0 });
    const again = await record(K_OLD, 100, TXN);
    expect(again.error).toBeUndefined();
    expect(again.answer.alreadyRecorded).toBe(true);
    expect(again.answer.allocatedTotal).toBe(100);
    expect(stored()).toBe(100);
    expect(state.rows.map(tagsOf)).toEqual([[[50, 'old']], [[50, 'old']]]);
  });

  it('...and so is the same payment under the NEW name (the first apartment\'s slice is his), nothing is written', async () => {
    await paidInTwo();
    correctInFirst();
    expect(committedSlicesForTxn([doc.toObject()], TXN, K_NEW).total).toBe(50);
    // nas recognised nothing under the new key and wrote the 25 its stale tag made him owe
    expect(nasWould(K_NEW, 100, TXN)).toEqual({ recognised: 0, writes: 25 });
    const again = await record(K_NEW, 100, TXN);
    expect(again.error).toBeUndefined();
    expect(again.answer.alreadyRecorded).toBe(true);
    expect(stored()).toBe(100);
  });

  it('from his new-name page another txnId: a new payment. He owes nothing there (on nas he owed 25 and it was written), so it is paid ahead: 100 as his credit (order WIN)', async () => {
    await paidInTwo();
    correctInFirst();
    // nas: the stale tag on the first apartment divides its cash 25 / 25: he "owes" 25 under his new name
    expect(nasWould(K_NEW, 100, 'RKTXN-REPLAY-2')).toEqual({ recognised: 0, writes: 25 });
    const other = await record(K_NEW, 100, 'RKTXN-REPLAY-2');
    expect(other.error).toBeUndefined();
    expect(other.answer.allocatedTotal).toBe(100);
    expect(other.answer.alreadyRecorded).toBeUndefined();
    const credits = state.rows.filter((r) => r.source === 'credit');
    expect(credits.map((r) => [r.amount, typeof r.expenseId, !!r.expenseId])).toEqual([[0, 'string', true]]);
    expect(credits[0].payments.map((p) => [p.amount, p.ownerKey, p.txnId])).toEqual([[100, K_NEW, 'RKTXN-REPLAY-2']]);
    expect(stored()).toBe(200);
  });

  it('with no correction at all the replay is what it always was', async () => {
    await paidInTwo();
    const again = await record(K_OLD, 100, TXN);
    expect(again.answer.alreadyRecorded).toBe(true);
    expect(stored()).toBe(100);
  });

  it('the name corrected in BOTH apartments: his old key is no longer an owner (404), under the new one it is recognised', async () => {
    await paidInTwo();
    correctInFirst();
    state.units[1].owners[0].name = P_NEW.name;
    const gone = await record(K_OLD, 100, TXN);
    expect(gone.error.statusCode ?? gone.error.status).toBe(404);
    // the pure check still knows its own tags (as on nas), and the new key holds all of them
    expect(committedSlicesForTxn([doc.toObject()], TXN, K_OLD).total).toBe(100);
    expect(committedSlicesForTxn([doc.toObject()], TXN, K_NEW).total).toBe(100);
    const again = await record(K_NEW, 100, TXN);
    expect(again.answer.alreadyRecorded).toBe(true);
    expect(stored()).toBe(100);
  });
});

// ── 2. random worlds: never less than nas, and exactly the rule ──────────────────────────────────
function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
// the ΑΦΜ a key carries, read independently of the resolver under test
const taxOf = (k) => (k.startsWith('n:') && k.includes('|') ? k.slice(k.lastIndexOf('|') + 1) : '');
// the rule, written out: the tag equals the requester's key, or it is no key of the row's owner set and
// the one key of that set with its ΑΦΜ is the requester's
const countsFor = (requester, tag, rowKeys) => {
  if (!tag) return requester === '';
  if (tag === requester) return true;
  const tax = taxOf(tag);
  if (!tax || rowKeys.includes(tag)) return false;
  const carriers = [...new Set(rowKeys.filter((k) => taxOf(k) === tax))];
  return carriers.length === 1 && carriers[0] === requester;
};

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

function world(seed) {
  const R = mulberry32(seed);
  const int = (a, b) => a + Math.floor(R() * (b - a + 1));
  const chance = (p) => R() < p;
  const person = (i, v) => ({ name: PERSONS[i].name + SPELLINGS[v], taxId: PERSONS[i].taxId });
  const nUnits = int(1, 4);
  const T = 2026100100;
  const units = [];
  const rows = [];
  const slices = []; // what was recorded: { txnId, row index, amount, tag }
  for (let u = 0; u < nUnits; u++) {
    const shape = SHAPES[int(0, SHAPES.length - 1)];
    // the person is corrected in some apartments: none / some / all, once or twice
    const at = chance(0.3) ? 1 : 0; // the version his tag had when he paid
    const now = Math.max(at, chance(0.55) ? int(1, 3) : 0);
    const owners = [0, 1, 2]
      .map((i) => ({ ...person(i, i === 0 ? now : 0), percentage: shape[i] }))
      .filter((o) => o.percentage > 0);
    units.push({ propertyId: `p${u}`, atakNumber: `AK${u}`, floor: 1, owners });
    const nRows = int(1, 2);
    for (let r = 0; r < nRows; r++) {
      const index = rows.length;
      rows.push({
        _id: `r${index}`,
        expenseId: `x${index}`,
        term: T + r * 10000,
        amount: int(40, 200),
        source: 'owner-fixed',
        propertyId: `p${u}`,
        paid: false,
        payments: []
      });
      // his payment of this row: one txnId across the apartments, tagged with the key he had that day
      if (chance(0.85)) {
        const tag = chance(0.1) ? `n:${PERSONS[0].name.toLowerCase()}|999000059` : keyOf(person(0, at));
        slices.push({ txnId: 'T1', index, amount: round(rows[index].amount * (shape[0] / 100) * (chance(0.5) ? 1 : 0.5)), tag });
      }
      // the co-owner pays some too, under his own key; another txnId
      if (chance(0.3)) slices.push({ txnId: 'T2', index, amount: round(rows[index].amount * 0.2), tag: keyOf(person(1, 0)) });
    }
  }
  // a building-wide row now and then, with his payment on it
  if (chance(0.25)) {
    const index = rows.length;
    rows.push({ _id: `r${index}`, expenseId: `x${index}`, term: T, amount: int(60, 120), source: 'owner-fixed', propertyId: null, paid: false, payments: [] });
    slices.push({ txnId: 'T1', index, amount: round(rows[index].amount * 0.3), tag: keyOf(person(0, chance(0.5) ? 0 : 1)) });
  }
  for (const s of slices) {
    if (s.amount > 0.005) rows[s.index].payments.push({ amount: s.amount, date: '2026-10-05', type: 'transfer', ownerKey: s.tag, txnId: s.txnId });
  }
  const building = { _id: 'b1', name: 'RK-ΚΤΙΡΙΟ', units, expenses: [], repairs: [], ownerMonthlyExpenses: rows };
  const everyKey = new Set();
  for (const u of units) for (const o of u.owners) everyKey.add(ownerKeyOf(o));
  for (const v of [0, 1, 2, 3]) everyKey.add(keyOf(person(0, v)));
  everyKey.add('n:ξενος|999000077');
  return { building, requesters: [...everyKey] };
}
function keyOf(o) {
  return `n:${o.name.trim().toLowerCase()}|${o.taxId}`;
}
// the owner set a row's tags are read against: its apartment's owners, else the building's
const rowKeys = (building, row) => {
  const own = (u) => u.owners.map((o) => ownerKeyOf(o)).filter(Boolean);
  const unit = row.propertyId && building.units.find((u) => u.propertyId === row.propertyId);
  const ks = unit ? own(unit) : [];
  return ks.length ? ks : [...new Set(building.units.flatMap(own))];
};

describe('the replay check on random worlds', () => {
  it('is never less than on nas, and is exactly the slices that equal or resolve to the requester', () => {
    let worlds = 0;
    let requesters = 0;
    let moreThanNas = 0;
    let full = 0;
    const failures = [];
    for (let seed = 1; seed <= 3000 && failures.length < 5; seed++) {
      const { building, requesters: keys } = world(seed);
      worlds++;
      for (const key of keys) {
        for (const txnId of ['T1', 'T2']) {
          requesters++;
          const now = committedSlicesForTxn([building], txnId, key);
          const nas = NasManager.committedSlicesForTxn([building], txnId, key);
          // never less than nas
          let less = now.total < nas.total;
          for (const [id, amt] of nas.byCharge) if ((now.byCharge.get(id) || 0) < amt) less = true;
          // exactly the rule
          const want = new Map();
          let wantTotal = 0;
          let everySlice = true;
          let slices = 0;
          for (const row of building.ownerMonthlyExpenses) {
            for (const p of row.payments) {
              if (p.txnId !== txnId) continue;
              slices++;
              if (countsFor(key, p.ownerKey, rowKeys(building, row))) {
                want.set(row._id, round((want.get(row._id) || 0) + p.amount));
                wantTotal = round(wantTotal + p.amount);
              } else everySlice = false;
            }
          }
          const same = now.total === wantTotal && JSON.stringify([...now.byCharge].sort()) === JSON.stringify([...want].sort());
          if (less || !same) failures.push(`seed ${seed} requester ${key} ${txnId}: now ${now.total}, nas ${nas.total}, rule ${wantTotal}`);
          if (now.total > nas.total) moreThanNas++;
          if (everySlice && slices && now.total === wantTotal && wantTotal > 0) full++;
        }
      }
    }
    process.stdout.write(
      `[replay] ${worlds} worlds, ${requesters} (requester, txnId) pairs: never less than nas, equal to the rule; more than nas in ${moreThanNas}; the full payment recognised in ${full}\n`
    );
    expect(failures).toEqual([]);
    expect(worlds).toBe(3000);
    // the worlds must exercise what the test is about
    expect(moreThanNas).toBeGreaterThan(300);
    expect(full).toBeGreaterThan(1000);
  });

  it('the rule is the resolver\'s: a spot check against OwnerStatement.resolveOwnerTag', () => {
    const keys = ['n:δοκιμη πι δυο|999000051', 'n:δοκιμη κου|999000052'];
    expect(OwnerStatement.resolveOwnerTag('n:δοκιμη πι|999000051', keys)).toBe(keys[0]);
    expect(countsFor(keys[0], 'n:δοκιμη πι|999000051', keys)).toBe(true);
    expect(countsFor(keys[1], 'n:δοκιμη πι|999000051', keys)).toBe(false);
  });
});
