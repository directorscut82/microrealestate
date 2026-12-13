/* eslint-env node */
/**
 * Seeded, deterministic random «worlds» of owners for ownerPaymentsFollowTheName.test.js.
 *
 * A world is what the owner readers (`_aggregateOwners`, `buildOwnerStatement`,
 * `committedSlicesForTxn`) are fed: lean building docs with units[].owners[] and
 * ownerMonthlyExpenses[] rows whose payments carry the `ownerKey` of the payer of that day.
 * Everything is synthetic (ΑΦΜ band 999000001..999000099, ΔΟΚΙΜΗ names): the repo is public.
 *
 * makeWorld(seed, { family }) is a pure function of its arguments: the seed printed by a failing
 * test reproduces the world, and so the failure. Families:
 *   'free'  everything: the world of the invariant (a). Stale spellings and departed payers are
 *           allowed (they resolve or not, the invariant must hold either way).
 *   'F1'    every tag is an exact CURRENT key of its row's owner set, or there is none.
 *   'F2'    tags that resolve to nobody: the payer's ΑΦΜ changed, the payer replaced or removed,
 *           a payer without ΑΦΜ whose name changed, `m:` tags of a member id that is gone, ghosts.
 *   'F3'    two current owners of one apartment carry one ΑΦΜ under two names, and payments are
 *           tagged with a third spelling of it (ambiguous: two different current keys).
 *   'F4'    F1 plus two to four mutations of F2/F3.
 * For F1..F4 the world is verified against an independent statement of the rule "a tag that is
 * no current key of the row's owner set is the key of the ONE current key of that set with the
 * same ΑΦΜ" — countResolvableTags(world) is 0, by construction and by repair.
 */

// ── PRNG ────────────────────────────────────────────────────────────────────────────────
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function makeRng(seed) {
  const next = mulberry32(seed);
  const rng = {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p) => next() < p,
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    weighted(pairs) {
      let total = 0;
      for (const [, w] of pairs) total += w;
      let x = next() * total;
      for (const [v, w] of pairs) {
        x -= w;
        if (x < 0) return v;
      }
      return pairs[pairs.length - 1][0];
    },
    shuffle(arr) {
      const a = arr.slice();
      for (let i = a.length - 1; i > 0; i--) {
        const j = rng.int(0, i);
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    },
    cents: (lo, hi) => rng.int(Math.round(lo * 100), Math.round(hi * 100)) / 100
  };
  return rng;
}

// ── identity: a copy of ownerKeyOf, on purpose (the harness must not import what it checks) ──
export function keyOf(owner) {
  if (!owner) return '';
  if (owner.memberId) return `m:${String(owner.memberId)}`;
  const name = String(owner.name || '').trim().toLowerCase();
  const taxId = String(owner.taxId || '').trim();
  if (!name && !taxId) return '';
  return `n:${name}|${taxId}`;
}

// The ΑΦΜ a key carries: '' for an `m:` key and for a key without one.
export function taxIdOfKey(key) {
  const k = String(key || '');
  if (!k.startsWith('n:')) return '';
  const i = k.lastIndexOf('|');
  return i < 0 ? '' : k.slice(i + 1);
}

// ── plain-data helpers ─────────────────────────────────────────────────────────────────────
export function deepCopy(v) {
  if (v instanceof Date) return new Date(v.getTime());
  if (Array.isArray(v)) return v.map(deepCopy);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v)) out[k] = deepCopy(v[k]);
    return out;
  }
  return v;
}

const show = (v) => {
  if (v instanceof Date) return v.toISOString();
  if (v === undefined) return 'undefined';
  if (typeof v === 'string') return JSON.stringify(v);
  if (v instanceof Map) return `Map(${v.size})`;
  if (v instanceof Set) return `Set(${v.size})`;
  if (Array.isArray(v)) return `Array(${v.length})`;
  if (v && typeof v === 'object') return `{${Object.keys(v).slice(0, 6).join(',')}}`;
  return String(v);
};

/** Path and values of the FIRST difference of two plain values (Map/Set/Date aware), or null. */
export function firstDiff(a, b, path = '') {
  if (Object.is(a, b)) return null;
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime() ? null : `${path}: ${show(a)} vs ${show(b)}`;
  }
  if (a instanceof Map && b instanceof Map) {
    const keysA = [...a.keys()];
    const keysB = [...b.keys()];
    for (const k of keysA) {
      if (!b.has(k)) return `${path}: key ${show(k)} only on the left`;
    }
    for (const k of keysB) {
      if (!a.has(k)) return `${path}: key ${show(k)} only on the right`;
    }
    for (const k of keysA) {
      const d = firstDiff(a.get(k), b.get(k), `${path}[${show(k)}]`);
      if (d) return d;
    }
    return keysA.join('\u0000') === keysB.join('\u0000')
      ? null
      : `${path}: same keys, different order`;
  }
  if (a instanceof Set && b instanceof Set) {
    const sa = [...a].sort();
    const sb = [...b].sort();
    return sa.join('\u0000') === sb.join('\u0000')
      ? null
      : `${path}: Set ${show(sa.join(','))} vs ${show(sb.join(','))}`;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return `${path}: length ${a.length} vs ${b.length}`;
    for (let i = 0; i < a.length; i++) {
      const d = firstDiff(a[i], b[i], `${path}[${i}]`);
      if (d) return d;
    }
    return null;
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
    for (const k of keys) {
      if (!(k in a)) return `${path}.${k}: missing on the left`;
      if (!(k in b)) return `${path}.${k}: missing on the right`;
      const d = firstDiff(a[k], b[k], `${path}.${k}`);
      if (d) return d;
    }
    return null;
  }
  return `${path}: ${show(a)} vs ${show(b)}`;
}

// ── the world ─────────────────────────────────────────────────────────────────────────────
const LETTERS = [
  'ΑΛΦΑ', 'ΒΗΤΑ', 'ΓΑΜΜΑ', 'ΔΕΛΤΑ', 'ΕΨΙΛΟΝ', 'ΖΗΤΑ', 'ΗΤΑ', 'ΘΗΤΑ', 'ΙΩΤΑ', 'ΚΑΠΠΑ', 'ΛΑΜΔΑ',
  'ΜΙ', 'ΝΙ', 'ΞΙ', 'ΟΜΙΚΡΟΝ', 'ΠΙ', 'ΡΟ', 'ΣΙΓΜΑ', 'ΤΑΥ', 'ΥΨΙΛΟΝ', 'ΦΙ', 'ΧΙ', 'ΨΙ', 'ΩΜΕΓΑ'
];

// 2025-06 .. 2026-12, as YYYYMMDDHH
export const TERMS = (() => {
  const out = [];
  for (let y = 2025; y <= 2026; y++) {
    for (let m = 1; m <= 12; m++) {
      if (y === 2025 && m < 6) continue;
      out.push(y * 1000000 + m * 10000 + 100);
    }
  }
  return out;
})();

const expensesOf = () => [
  { _id: 'e0', type: 'electricity_common', isRecurring: true, startTerm: 2024010100, chargeOwnerWhenVacant: true, allocationMethod: 'equal' },
  // ends in June 2026: a 'vacant' row after that is stale
  { _id: 'e1', type: 'water_common', isRecurring: true, startTerm: 2025030100, endTerm: 2026060100, chargeOwnerWhenVacant: true, allocationMethod: 'equal' },
  // the flag is off: a 'vacant' row of it is stale (an 'owner-resident' one is not)
  { _id: 'e2', type: 'heating', isRecurring: true, startTerm: 2024010100, chargeOwnerWhenVacant: false, allocationMethod: 'general_thousandths' },
  // one month only
  { _id: 'e3', type: 'insurance', isRecurring: false, startTerm: 2026030100, chargeOwnerWhenVacant: true, allocationMethod: 'equal' }
];
const repairsOf = () => [
  { _id: 'rep0', estimatedCost: 300, allocationMethod: 'equal' },
  { _id: 'rep1', actualCost: 1200, allocationMethod: 'general_thousandths' }
];

const decorateName = (R, name) => {
  const x = R.next();
  if (x < 0.7) return name;
  if (x < 0.8) return ` ${name}`;
  if (x < 0.9) return `${name}  `;
  return name.toLowerCase();
};
const decorateTax = (R, taxId) => (R.chance(0.1) ? ` ${taxId} ` : taxId);

function entryOf(R, person, pct) {
  const e = {
    name: decorateName(R, person.name),
    taxId: person.taxId ? decorateTax(R, person.taxId) : '',
    _pid: person.id
  };
  if (pct !== undefined) e.percentage = pct;
  if (person.memberId) e.memberId = person.memberId;
  return e;
}

function splitPercent(R, n, total = 100) {
  if (n === 1) return [total];
  if (total === 100 && n === 3 && R.chance(0.2)) return [33.33, 33.33, 33.34];
  const step = total % 5 === 0 && R.chance(0.7) ? 5 : 1;
  const units = Math.round(total / step);
  const cuts = new Set();
  while (cuts.size < n - 1) cuts.add(R.int(1, units - 1));
  const sorted = [...cuts].sort((x, y) => x - y);
  const parts = [];
  let prev = 0;
  for (const c of [...sorted, units]) {
    parts.push((c - prev) * step);
    prev = c;
  }
  return parts;
}

function pickPeople(R, world, n) {
  const chosen = [];
  if (n >= 2 && world.households.length && R.chance(0.4)) {
    for (const p of R.pick(world.households)) {
      if (chosen.length < n && !chosen.includes(p)) chosen.push(p);
    }
  }
  for (const p of R.shuffle(world.persons)) {
    if (chosen.length >= n) break;
    if (!chosen.includes(p)) chosen.push(p);
  }
  return chosen;
}

export const SHAPES = [
  'sole100', 'sum100', 'equal', 'lt100', 'sole50', 'nopct', 'dup', 'nameless', 'empty', 'namelessOnly'
];

function ownersForUnit(R, world) {
  const shape = R.weighted([
    ['sole100', 10], ['sum100', 24], ['equal', 14], ['lt100', 12], ['sole50', 8],
    ['nopct', 8], ['dup', 6], ['nameless', 6], ['empty', 3], ['namelessOnly', 1]
  ]);
  const owners = [];
  const people = (n) => pickPeople(R, world, Math.min(n, world.persons.length));
  if (shape === 'sole100') {
    owners.push(entryOf(R, people(1)[0], 100));
  } else if (shape === 'sum100') {
    const ps = people(R.int(2, 4));
    splitPercent(R, ps.length).forEach((pct, i) => owners.push(entryOf(R, ps[i], pct)));
  } else if (shape === 'equal') {
    const ps = people(R.int(2, 4));
    const pct = ps.length === 3 ? R.pick([33.33, 33.3]) : 100 / ps.length;
    ps.forEach((p) => owners.push(entryOf(R, p, pct)));
  } else if (shape === 'lt100') {
    const ps = people(R.int(1, 3));
    const total = R.pick([40, 50, 60, 65, 70, 75, 80, 90, 95]);
    splitPercent(R, ps.length, total).forEach((pct, i) => owners.push(entryOf(R, ps[i], pct)));
  } else if (shape === 'sole50') {
    owners.push(entryOf(R, people(1)[0], 50));
  } else if (shape === 'nopct') {
    const ps = people(R.int(2, 3));
    ps.forEach((p) => owners.push(entryOf(R, p, R.chance(0.5) ? undefined : 0)));
  } else if (shape === 'dup') {
    // the same person twice (the form saves «Προσθήκη συνιδιοκτήτη» under one name and ΑΦΜ)
    const ps = people(R.int(1, 2));
    if (ps.length === 1) {
      owners.push(entryOf(R, ps[0], 40), entryOf(R, ps[0], 60));
    } else {
      owners.push(entryOf(R, ps[0], 30), entryOf(R, ps[0], 30), entryOf(R, ps[1], 40));
    }
  } else if (shape === 'nameless') {
    const ps = people(R.int(1, 2));
    const total = R.pick([60, 70, 80]);
    splitPercent(R, ps.length, total).forEach((pct, i) => owners.push(entryOf(R, ps[i], pct)));
    owners.push({ name: '', taxId: '', percentage: 100 - total });
  } else if (shape === 'namelessOnly') {
    owners.push({ name: '', taxId: '', percentage: 100 });
  }
  return { owners: R.chance(0.3) ? R.shuffle(owners) : owners, shape };
}

/** The owners a row belongs to, as the readers resolve them: [{ key, entry }] distinct by key. */
export function ownerSetOfRow(building, row) {
  const distinct = (units) => {
    const seen = new Map();
    for (const u of units) {
      for (const e of u.owners || []) {
        const k = keyOf(e);
        if (k && !seen.has(k)) seen.set(k, e);
      }
    }
    return [...seen].map(([key, entry]) => ({ key, entry }));
  };
  if (row.propertyId) {
    const u = (building.units || []).find((x) => String(x.propertyId) === String(row.propertyId));
    if (u) {
      const own = distinct([u]);
      if (own.length) return own;
    }
  }
  return distinct(building.units || []);
}

/** Tags the fix could read as another key: no current key of the row's set, ONE current key of it with the same ΑΦΜ. */
export function countResolvableTags(world) {
  let n = 0;
  for (const b of world.buildings) {
    for (const row of b.ownerMonthlyExpenses) {
      const keys = new Set(ownerSetOfRow(b, row).map((x) => x.key));
      for (const p of row.payments) {
        const tag = p.ownerKey;
        if (!tag || keys.has(tag) || tag.startsWith('m:')) continue;
        const tax = taxIdOfKey(tag);
        if (!tax) continue;
        const carriers = [...keys].filter((k) => taxIdOfKey(k) === tax);
        if (carriers.length === 1) n++;
      }
    }
  }
  return n;
}

// ── rows ──────────────────────────────────────────────────────────────────────────────────
const SOURCE_WEIGHTS = [
  ['owner-fixed', 22], ['vacant', 18], ['repair', 10], ['repair-vacant', 8], ['expense', 10],
  ['credit', 8], ['owner-resident', 4]
];
const SCOPED = {
  vacant: 1, 'repair-vacant': 1, 'owner-resident': 1, 'owner-fixed': 0.65, repair: 0.4, expense: 0.2, credit: 0.5
};
const NICE = [10, 12.5, 20, 33.33, 45, 60, 99.99, 100, 120, 150, 250, 400, 0.01, 1, 0.5, 7.77];
export const FLAVORS = ['none', 'flag', 'untagged', 'tagged1', 'taggedN', 'mixed', 'over', 'departed', 'credit'];

const termYM = (t) => Math.floor(t / 10000);
const liveFor = (e, t) => {
  if (!e.isRecurring) return termYM(t) === termYM(e.startTerm);
  return termYM(t) >= termYM(e.startTerm) && (!e.endTerm || termYM(t) <= termYM(e.endTerm));
};

function splitCents(R, total, k) {
  const parts = Math.max(1, Math.min(k, total));
  if (parts === 1) return [total];
  const cuts = new Set();
  while (cuts.size < parts - 1) cuts.add(R.int(1, total - 1));
  const sorted = [...cuts].sort((x, y) => x - y);
  const out = [];
  let prev = 0;
  for (const c of [...sorted, total]) {
    out.push(c - prev);
    prev = c;
  }
  return out;
}

const dateIn = (R) => new Date(Date.UTC(R.pick([2025, 2026]), R.int(0, 11), R.int(1, 28)));

function makeRow(R, world, b, bi, k, flags, rowsSoFar) {
  const source = R.weighted(SOURCE_WEIGHTS);
  const unitIds = b.units.map((u) => u.propertyId);
  const isRepair = source === 'repair' || source === 'repair-vacant';
  let propertyId = null;
  if (unitIds.length && R.chance(SCOPED[source])) {
    propertyId = R.chance(0.05) ? `gone-${bi}-${k}` : R.pick(unitIds);
  }
  let expenseId;
  if (isRepair || (source === 'credit' && R.chance(0.4))) expenseId = R.pick(['rep0', 'rep1']);
  else expenseId = R.chance(0.92) ? R.pick(b.expenses)._id : 'e-gone';
  let term = R.pick(TERMS);
  if ((source === 'vacant' || source === 'owner-resident') && R.chance(0.75)) {
    const e = b.expenses.find((x) => x._id === expenseId);
    const live = e ? TERMS.filter((t) => liveFor(e, t)) : [];
    if (live.length) term = R.pick(live);
  }
  let amount = R.chance(0.5) ? R.pick(NICE) : R.cents(5, 400);
  const row = {
    _id: `row-${bi}-${k}`,
    expenseId,
    term,
    amount,
    source,
    propertyId,
    description: isRepair ? 'Repair: ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ' : 'ΔΟΚΙΜΗ ΧΡΕΩΣΗ',
    paid: false,
    payments: []
  };
  let creditCents = 0;
  let sibling = null;
  if (source === 'credit') {
    row.amount = 0;
    amount = 0;
    const cands = rowsSoFar.filter(
      (r) => r.amount > 0 && ['owner-fixed', 'expense', 'repair'].includes(r.source)
    );
    if (cands.length && R.chance(0.6)) {
      sibling = R.pick(cands);
      row.expenseId = sibling.expenseId;
      row.term = sibling.term;
      row.propertyId = sibling.propertyId;
      creditCents = Math.round(sibling.amount * 100);
      // the liability was re-opened after the cancel: its own payments went to the credit
      if (R.chance(0.7)) {
        sibling.payments = [];
        sibling.paid = false;
      }
    } else {
      creditCents = R.int(100, 30000);
    }
  }
  const flavor =
    source === 'credit'
      ? 'credit'
      : R.weighted([
          ['none', 16], ['flag', 6], ['untagged', 14], ['tagged1', 22], ['taggedN', 14],
          ['mixed', 8], ['over', 6], ['departed', flags.departed ? 6 : 0]
        ]);
  fillPayments(R, world, b, row, flavor, creditCents, flags);
  world.meta.flavors[flavor] = (world.meta.flavors[flavor] || 0) + 1;
  world.meta.sources[source] = (world.meta.sources[source] || 0) + 1;
  return row;
}

function fillPayments(R, world, b, row, flavor, creditCents, flags) {
  const set = ownerSetOfRow(b, row);
  const target = row.source === 'credit' ? creditCents : Math.round(row.amount * 100);
  const pickTotal = () => {
    const kind = R.weighted([['full', 40], ['partial', 50], ['over', 10]]);
    if (kind === 'full' || target < 2) return target;
    if (kind === 'partial') return R.int(1, target - 1);
    return target + R.int(1, Math.max(1, Math.floor(target / 3)));
  };
  const txnOf = () => (R.chance(0.35) ? `T${R.int(1, 4)}` : undefined);
  const payment = (cents, payer, { departedKey } = {}) => {
    const p = {
      amount: cents / 100,
      date: dateIn(R),
      type: R.pick(['transfer', 'cash', 'check']),
      reference: '',
      description: ''
    };
    if (departedKey) {
      p.ownerKey = departedKey;
    } else if (payer) {
      const person = world.persons.find((x) => x.id === payer.entry._pid);
      if (flags.former && person && person.taxId && R.chance(0.08)) {
        // the spelling the payer had before a correction: no current key, one ΑΦΜ
        p.ownerKey = keyOf({ name: `${person.name} ΠΑΛΑΙΟ`, taxId: person.taxId });
      } else {
        p.ownerKey = payer.key;
        const t = txnOf();
        if (t) p.txnId = t;
      }
    }
    return p;
  };
  const split = (total, k) => splitCents(R, total, k);
  const payers = (n) => R.shuffle(set).slice(0, n);
  const out = [];
  if (flavor === 'untagged') {
    for (const c of split(pickTotal(), R.int(1, 3))) out.push(payment(c, null));
  } else if (flavor === 'tagged1' || (flavor === 'taggedN' && set.length < 2)) {
    if (set.length) {
      const payer = payers(1)[0];
      for (const c of split(pickTotal(), R.int(1, 2))) out.push(payment(c, payer));
    }
  } else if (flavor === 'taggedN') {
    const ps = payers(Math.min(set.length, R.int(2, 3)));
    const shares = R.chance(0.5)
      ? ps.map((p) => {
          const pct = Number(p.entry.percentage);
          return Math.max(1, Math.round((target * (Number.isFinite(pct) && pct > 0 ? pct : 100 / ps.length)) / 100));
        })
      : split(pickTotal(), ps.length);
    ps.forEach((p, i) => {
      if (shares[i] > 0) out.push(payment(shares[i], p));
    });
  } else if (flavor === 'mixed') {
    const pieces = split(pickTotal(), R.int(2, 3));
    if (set.length && pieces.length > 1) {
      const payer = payers(1)[0];
      pieces.forEach((c, i) => out.push(payment(c, i === 0 ? payer : null)));
      if (R.chance(0.5)) out.reverse();
    } else {
      for (const c of pieces) out.push(payment(c, null));
    }
  } else if (flavor === 'over') {
    const total = target + R.int(1, Math.max(1, Math.floor(target / 2)));
    const payer = set.length && R.chance(0.6) ? payers(1)[0] : null;
    for (const c of split(total, R.int(1, 2))) out.push(payment(c, payer));
  } else if (flavor === 'departed') {
    const gone = world.persons.filter((p) => !set.some((s) => s.entry._pid === p.id));
    const ghost = gone.length ? R.pick(gone) : { name: 'ΔΟΚΙΜΗ ΑΠΟΧΩΡΗΣΑΝ', taxId: world.spareTaxIds[0], memberId: null };
    const departedKey = keyOf({ name: ghost.name, taxId: ghost.taxId, memberId: ghost.memberId });
    const total = pickTotal();
    const pieces = split(total, R.int(1, 2));
    pieces.forEach((c, i) => {
      if (i === 0 || !set.length) out.push(payment(c, null, { departedKey }));
      else out.push(payment(c, payers(1)[0]));
    });
  } else if (flavor === 'credit') {
    const kind = R.weighted([['tagged', 50], ['untagged', 25], ['mixed', 15], ['departed', flags.departed ? 10 : 0]]);
    const pieces = split(creditCents, R.int(1, 3));
    if (kind === 'tagged' && set.length) {
      const payer = payers(1)[0];
      for (const c of pieces) out.push(payment(c, payer));
    } else if (kind === 'mixed' && set.length && pieces.length > 1) {
      pieces.forEach((c, i) => out.push(payment(c, i === 0 ? payers(1)[0] : null)));
    } else if (kind === 'departed') {
      const gone = world.persons.filter((p) => !set.some((s) => s.entry._pid === p.id));
      if (gone.length) {
        const g = R.pick(gone);
        const departedKey = keyOf({ name: g.name, taxId: g.taxId, memberId: g.memberId });
        for (const c of pieces) out.push(payment(c, null, { departedKey }));
      } else {
        for (const c of pieces) out.push(payment(c, null));
      }
    } else {
      for (const c of pieces) out.push(payment(c, null));
    }
  }
  row.payments = out;
  settle(row, flavor === 'flag');
}

// the cached `paid` flag, as recomputeOwnerExpensePaid derives it (a bare tile tick has no cash)
function settle(row, ticked) {
  const paidC = row.payments.reduce((s, p) => s + Math.round((Number(p.amount) || 0) * 100), 0);
  const amountC = Math.round(row.amount * 100);
  row.paid = ticked ? true : paidC >= amountC - 0.5 && amountC > 0;
}

// ── mutations: the owners change after the payments were recorded ───────────────────────────
function entriesOf(world) {
  const out = [];
  for (const b of world.buildings) for (const u of b.units) for (const e of u.owners) out.push({ b, u, e });
  return out;
}
const appears = (world, person) => entriesOf(world).some(({ e }) => e._pid === person.id);

const MUTATIONS = {
  // the payer's ΑΦΜ was corrected: the tag carries a number nobody has any more
  changeTax(R, world) {
    const c = world.persons.filter((p) => p.taxId && appears(world, p));
    if (!c.length || !world.spareTaxIds.length) return false;
    const p = R.pick(c);
    const fresh = world.spareTaxIds.shift();
    for (const { e } of entriesOf(world)) if (e._pid === p.id) e.taxId = fresh;
    p.taxId = fresh;
    return true;
  },
  // the unit was sold: another person owns the share now
  replacePayer(R, world) {
    const es = entriesOf(world).filter(({ e }) => e._pid);
    if (!es.length) return false;
    const { u, e } = R.pick(es);
    const others = world.persons.filter((p) => !u.owners.some((x) => x._pid === p.id));
    if (!others.length) return false;
    const q = R.pick(others);
    u.owners[u.owners.indexOf(e)] = entryOf(R, q, e.percentage);
    return true;
  },
  // the co-owner left the unit
  removePayer(R, world) {
    const units = entriesOf(world).filter(({ u }) => u.owners.filter((x) => x._pid).length >= 2);
    if (!units.length) return false;
    const { u, e } = R.pick(units);
    u.owners.splice(u.owners.indexOf(e), 1);
    return true;
  },
  // a payer with no ΑΦΜ had his name corrected: nothing but the name tied the tag to him
  renameNoTax(R, world) {
    const c = world.persons.filter((p) => !p.taxId && !p.memberId && appears(world, p));
    if (!c.length) return false;
    const p = R.pick(c);
    p.name = `${p.name} ΔΙΟΡΘΩΜΕΝΟ`;
    for (const { e } of entriesOf(world)) if (e._pid === p.id) e.name = p.name;
    return true;
  },
  // the member id of a payer changed or was removed: his `m:` tag is nobody's
  changeMember(R, world) {
    const c = world.persons.filter((p) => p.memberId && appears(world, p));
    if (!c.length) return false;
    const p = R.pick(c);
    const fresh = R.chance(0.5) ? `bbbbbbbbbbbbbbbb${p.memberId.slice(-8)}` : null;
    for (const { e } of entriesOf(world)) {
      if (e._pid !== p.id) continue;
      if (fresh) e.memberId = fresh;
      else delete e.memberId;
    }
    p.memberId = fresh;
    return true;
  },
  // tags that never named anybody
  ghostTags(R, world) {
    const rows = world.buildings.flatMap((b) => b.ownerMonthlyExpenses.filter((r) => r.amount > 0));
    if (!rows.length) return false;
    for (let i = 0; i < R.int(1, 3); i++) {
      const row = R.pick(rows);
      const tag = R.pick([
        `m:cccccccccccccccc${String(R.int(0, 99999999)).padStart(8, '0')}`,
        `n:δοκιμη φαντασμα|${world.spareTaxIds[R.int(0, world.spareTaxIds.length - 1)]}`,
        'n:δοκιμη φαντασμα|'
      ]);
      const cents = R.int(1, Math.max(1, Math.round(row.amount * 100)));
      row.payments.push({
        amount: cents / 100,
        date: dateIn(R),
        type: 'transfer',
        reference: '',
        description: '',
        ownerKey: tag
      });
      settle(row, false);
    }
    return true;
  },
  // F3: one apartment carries one ΑΦΜ under two names; payments are tagged with a third spelling
  ambiguous(R, world) {
    const es = entriesOf(world).filter(({ e }) => e._pid && String(e.taxId || '').trim() && !e.memberId);
    if (!es.length) return false;
    const { b, u, e } = R.pick(es);
    const person = world.persons.find((p) => p.id === e._pid);
    const pct = Number(e.percentage);
    const half = Number.isFinite(pct) && pct > 1 ? Math.floor(pct / 2) : undefined;
    const twin = { name: `${person.name} ΙΙ`, taxId: e.taxId, _pid: e._pid };
    if (half !== undefined) {
      twin.percentage = half;
      e.percentage = pct - half;
    }
    u.owners.push(twin);
    const third = keyOf({ name: `${person.name} ΙΙΙ`, taxId: person.taxId });
    const keysHere = new Set([keyOf(e), keyOf(twin)]);
    // only rows whose set holds BOTH names: there the ΑΦΜ is carried by two different keys
    const rows = b.ownerMonthlyExpenses.filter((r) => {
      if (!(r.amount > 0) || keysHere.size !== 2) return false;
      const have = new Set(ownerSetOfRow(b, r).map((x) => x.key));
      return [...keysHere].every((k) => have.has(k));
    });
    for (const row of R.shuffle(rows).slice(0, 3)) {
      const cents = R.int(1, Math.max(1, Math.round(row.amount * 100)));
      row.payments.push({
        amount: cents / 100,
        date: dateIn(R),
        type: 'transfer',
        reference: '',
        description: '',
        ownerKey: R.chance(0.7) ? third : R.pick([...keysHere])
      });
      settle(row, false);
    }
    return true;
  }
};
const F2_MUTATIONS = ['changeTax', 'replacePayer', 'removePayer', 'renameNoTax', 'changeMember', 'ghostTags'];

// A tag the fix would resolve (it is in none of the cases a family is meant to hold) is turned
// into «the payer's ΑΦΜ was corrected»: the same tag with a number nobody carries.
function repairResolvable(world) {
  let spare = 0;
  for (const b of world.buildings) {
    for (const row of b.ownerMonthlyExpenses) {
      const keys = new Set(ownerSetOfRow(b, row).map((x) => x.key));
      for (const p of row.payments) {
        const tag = p.ownerKey;
        if (!tag || keys.has(tag) || tag.startsWith('m:')) continue;
        const tax = taxIdOfKey(tag);
        if (!tax) continue;
        if ([...keys].filter((k) => taxIdOfKey(k) === tax).length === 1) {
          const fresh = world.spareTaxIds[spare++ % world.spareTaxIds.length];
          p.ownerKey = `${tag.slice(0, tag.lastIndexOf('|') + 1)}${fresh}`;
          delete p.txnId;
          world.meta.repaired++;
        }
      }
    }
  }
}

// A slice of one payment (txnId) is put on a charge of the payer himself. When the payer was
// replaced or removed afterwards his tag on that row names nobody of it, and `committedSlicesForTxn`
// can only answer for the key written on the payment: the world of the invariant keeps no such slice.
function pruneStaleTxn(world) {
  for (const b of world.buildings) {
    for (const row of b.ownerMonthlyExpenses) {
      const keys = new Set(ownerSetOfRow(b, row).map((x) => x.key));
      for (const p of row.payments) if (p.txnId && !keys.has(p.ownerKey)) delete p.txnId;
    }
  }
}

/** The whole world of one seed. See the header for the families. */
export function makeWorld(seed, { family = 'free' } = {}) {
  const R = makeRng(seed);
  const world = {
    seed,
    family,
    persons: [],
    households: [],
    buildings: [],
    spareTaxIds: [],
    meta: { shapes: {}, flavors: {}, sources: {}, mutations: [], repaired: 0 }
  };
  const band = R.shuffle(Array.from({ length: 99 }, (_, i) => String(999000001 + i)));
  const letters = R.shuffle(LETTERS);
  const nPersons = R.int(4, 8);
  for (let i = 0; i < nPersons; i++) {
    world.persons.push({ id: `P${i}`, name: `ΔΟΚΙΜΗ ${letters[i]}`, taxId: band[i], memberId: null });
  }
  for (const p of world.persons) {
    if (R.chance(0.1)) p.taxId = '';
    else if (R.chance(0.08)) p.memberId = `aaaaaaaaaaaaaaaa${String(R.int(0, 99999999)).padStart(8, '0')}`;
  }
  if ((family === 'F2' || family === 'F4') && R.chance(0.6)) world.persons[0].taxId = '';
  world.spareTaxIds = band.slice(nPersons);
  const shuffled = R.shuffle(world.persons);
  for (let i = 0; i + 1 < shuffled.length && world.households.length < 3; i += 2) {
    if (R.chance(0.7)) world.households.push([shuffled[i], shuffled[i + 1]]);
  }

  const flags = { departed: family === 'free', former: family === 'free' };
  // worlds are kept small: every statement of every owner is built twice per world by the tests
  const nB = R.weighted([[1, 58], [2, 34], [3, 8]]);
  for (let bi = 0; bi < nB; bi++) {
    const b = {
      _id: `building-${bi}`,
      name: `ΔΟΚΙΜΗ ΚΤΙΡΙΟ ${bi + 1}`,
      expenses: expensesOf(),
      repairs: repairsOf(),
      units: [],
      ownerMonthlyExpenses: []
    };
    const nU = R.int(2, 4);
    for (let ui = 0; ui < nU; ui++) {
      const { owners, shape } = ownersForUnit(R, world);
      world.meta.shapes[shape] = (world.meta.shapes[shape] || 0) + 1;
      b.units.push({
        _id: `unit-${bi}-${ui}`,
        propertyId: `prop-${bi}-${ui}`,
        atakNumber: String(99900000000 + bi * 100 + ui),
        floor: R.chance(0.1) ? null : R.int(-1, 6),
        name: `ΔΟΚΙΜΗ ΜΟΝΑΔΑ ${bi + 1}.${ui + 1}`,
        occupancyType: R.chance(0.7) ? 'vacant' : 'owner_occupied',
        generalThousandths: R.int(50, 300),
        heatingThousandths: R.int(0, 300),
        elevatorThousandths: R.int(0, 300),
        surface: R.int(30, 120),
        owners
      });
    }
    const nRows = R.int(3, 8);
    for (let k = 0; k < nRows; k++) {
      b.ownerMonthlyExpenses.push(makeRow(R, world, b, bi, k, flags, b.ownerMonthlyExpenses));
    }
    world.buildings.push(b);
  }

  if (family === 'free') {
    for (const m of R.shuffle(F2_MUTATIONS)) {
      if (R.chance(0.18) && MUTATIONS[m](R, world)) world.meta.mutations.push(m);
    }
  } else if (family === 'F2') {
    const want = R.int(1, 3);
    for (const m of R.shuffle(F2_MUTATIONS)) {
      if (world.meta.mutations.length >= want) break;
      if (MUTATIONS[m](R, world)) world.meta.mutations.push(m);
    }
  } else if (family === 'F3') {
    if (MUTATIONS.ambiguous(R, world)) world.meta.mutations.push('ambiguous');
  } else if (family === 'F4') {
    const pool = R.shuffle([...F2_MUTATIONS, 'ambiguous', 'ambiguous']);
    const want = R.int(2, 4);
    for (const m of pool) {
      if (world.meta.mutations.length >= want) break;
      if (MUTATIONS[m](R, world)) world.meta.mutations.push(m);
    }
  }
  if (family !== 'free') repairResolvable(world);
  else pruneStaleTxn(world);
  world.meta.rows = world.buildings.reduce((s, b) => s + b.ownerMonthlyExpenses.length, 0);
  return world;
}

/** `${propertyId}|${term}` keys of a random share of the (vacant-ish) unit-months of the world. */
export function makeOccupied(world, R) {
  const occ = new Set();
  for (const b of world.buildings) {
    for (const row of b.ownerMonthlyExpenses) {
      if (row.propertyId && R.chance(0.3)) occ.add(`${row.propertyId}|${row.term}`);
    }
    for (const u of b.units) if (R.chance(0.2)) occ.add(`${u.propertyId}|${R.pick(TERMS)}`);
  }
  return occ;
}

// ── renaming ───────────────────────────────────────────────────────────────────────────────
/**
 * Corrects the NAME of the person with this ΑΦΜ, in place: in every entry of every unit of every
 * building (`{ everywhere: true }`), or only in the entries of one unit (`{ onlyUnit: propertyId }`).
 * Returns { oldKeys, newKey, changed }.
 */
export function renamePerson(world, taxId, newName, { everywhere = false, onlyUnit = null } = {}) {
  const tax = String(taxId).trim();
  const oldKeys = new Set();
  let newKey = '';
  let changed = 0;
  for (const b of world.buildings) {
    for (const u of b.units) {
      if (!everywhere && String(u.propertyId) !== String(onlyUnit)) continue;
      for (const e of u.owners) {
        if (String(e.taxId || '').trim() !== tax) continue;
        oldKeys.add(keyOf(e));
        e.name = newName;
        newKey = keyOf(e);
        changed++;
      }
    }
  }
  const person = world.persons.find((p) => String(p.taxId).trim() === tax);
  if (person && everywhere) person.name = newName;
  return { oldKeys, newKey, changed };
}

/** Persons that can be renamed (ΑΦΜ, no member id) with their units and the payments tagged with their keys. */
export function renameCandidates(world) {
  const out = [];
  for (const person of world.persons) {
    if (!String(person.taxId || '').trim() || person.memberId) continue;
    const units = new Set();
    const keys = new Set();
    for (const { u, e } of entriesOf(world)) {
      if (e._pid !== person.id) continue;
      units.add(String(u.propertyId));
      keys.add(keyOf(e));
    }
    if (!units.size) continue;
    let tagged = 0;
    for (const b of world.buildings) {
      for (const row of b.ownerMonthlyExpenses) {
        for (const p of row.payments) if (p.ownerKey && keys.has(p.ownerKey) && Number(p.amount) > 0) tagged++;
      }
    }
    out.push({ person, units: [...units], keys: [...keys], tagged });
  }
  return out;
}

export function renamedNameOf(person) {
  return `${person.name.trim()} ΔΙΟΡΘΩΜΕΝΟ`;
}
