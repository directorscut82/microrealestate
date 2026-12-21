/* eslint-env node, jest */
/**
 * OV1 — the harness of ownerNamedTwiceOnTheList.test.js and ownerFallbackKeepsEveryEuro.test.js.
 *
 * Synthetic data only (ΔΟΚΙΜΗ names, ΑΦΜ of the 9990000xx band): the repository is public.
 *
 * What it gives the two files:
 *  - building / row / payment builders;
 *  - the readers under test (`CURRENT`: this tree) and the reader they are measured against
 *    (`D0`: the verbatim copy of the code at commit d0edd109, fixtures/*.rk.ts);
 *  - randomOrg(seed): organisations of 1–2 buildings of 1–3 apartments, the owners of an apartment from
 *    LAYOUTS (named once, twice, three times; a rest bucket; a 0 % entry; one person under two spellings),
 *    rows of every kind (owner charges, repairs, building-wide charges, credit rows, ticked rows) with
 *    payments of every kind (none, untagged, tagged with a current key, with a corrected spelling of a
 *    current key, with a key nobody has, a mixture; from 0,01 up; thirds and sevenths);
 *  - compareWithD0(): every line of every apartment where nobody is named twice against D0, to the cent;
 *  - rowsAccountFor(): for every stored row, what its lines hold (list AND statements) against its cash.
 */
import { isDeepStrictEqual } from 'node:util';
import { OwnerStatement } from '@microrealestate/common';
import * as OwnerManager from '../../managers/ownermanager.ts';
import * as D0Manager from './ownermanager.rk.ts';
import * as D0Statement from './ownerstatement.rk.ts';
import { firstDiff } from './ownerRandomWorld.js';

export const REALM_ID = 'aaaaaaaaaaaaaaaaaaaa0001';
export const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
export const cents = (n) => Math.round((Number(n) || 0) * 100);
export const termOf = (year, month) => year * 1000000 + month * 10000 + 100;

// ── the readers ───────────────────────────────────────────────────────────────────────────
export const CURRENT = {
  aggregate: (...a) => OwnerManager._aggregateOwners(...a),
  statement: (...a) => OwnerStatement.buildOwnerStatement(...a)
};
export const D0 = {
  aggregate: (...a) => D0Manager._aggregateOwners(...a),
  statement: (...a) => D0Statement.buildOwnerStatement(...a)
};

// ── the fixtures ──────────────────────────────────────────────────────────────────────────
export const A = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000011' };
export const B = { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', taxId: '999000012' };
export const KEY_A = OwnerStatement.ownerKeyOf(A);
export const KEY_B = OwnerStatement.ownerKeyOf(B);

let rowSeq = 0;
export const row = (term, amount, payments = [], extra = {}) => ({
  _id: `ome${String(++rowSeq).padStart(6, '0')}`,
  expenseId: 'e1',
  source: 'owner-fixed',
  propertyId: 'p1',
  term,
  amount,
  payments,
  paid:
    payments.reduce((s, p) => s + (Number(p.amount) || 0), 0) >= amount - 0.005 &&
    amount > 0,
  ...extra
});
export const cash = (amount, ownerKey) => ({
  amount,
  date: '2026-12-05',
  type: 'cash',
  ...(ownerKey ? { ownerKey } : {})
});
export const unitOf = (owners, propertyId = 'p1') => ({
  _id: `u-${propertyId}`,
  propertyId,
  atakNumber: `AK-${propertyId}`,
  floor: 1,
  owners
});
export const building = (rows, owners, { id = 'b1' } = {}) => ({
  _id: id,
  realmId: REALM_ID,
  name: 'ΚΤΙΡΙΟ ΑΛΦΑ',
  units: [unitOf(owners)],
  expenses: [],
  repairs: [],
  ownerMonthlyExpenses: rows
});

export function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── what the harness itself knows about the rules (an independent statement, not an import) ──
const taxIdOf = (key) => {
  const k = String(key || '');
  if (!k.startsWith('n:')) return '';
  const i = k.lastIndexOf('|');
  return i < 0 ? '' : k.slice(i + 1);
};
/** exact | resolved (the ONE current key with its ΑΦΜ) | nobody — d0edd109's rule for a payment's tag */
export function tagStatus(tag, keys) {
  const set = new Set(keys);
  if (set.has(tag)) return 'exact';
  const tax = taxIdOf(tag);
  if (!tax) return 'nobody';
  const carriers = [...set].filter((k) => taxIdOf(k) === tax);
  return carriers.length === 1 ? 'resolved' : 'nobody';
}

// The predicates below (what is an owner's key, which apartment names an owner twice, which keys a row's
// tags are read against, which rows are on the fallback path) decide from the world alone and from
// d0edd109's own copy of ownerKeyOf: never from the code under test.
const keyOfOwner = D0Statement.ownerKeyOf;

/** The apartments (propertyId) where an owner key appears in more than one entry */
export const duplicateApartments = (bs) =>
  new Set(
    bs.flatMap((b) =>
      (b.units || [])
        .filter((u) => {
          const keys = (u.owners || []).map((o) => keyOfOwner(o)).filter(Boolean);
          return keys.length !== new Set(keys).size;
        })
        .map((u) => u.propertyId)
    )
  );

/** A row's obligation: the rows netted against each other on an owner's list (expenseId, term, apartment) */
export const obligationOf = (r) => `${r.expenseId}|${r.term}|${r.propertyId}`;

/**
 * The same organisation without the rows `leave(b, r)` names, and without the rest of their obligation
 * (a credit row is netted against its sibling: that row's «owes» moves with the credit's). Units, owners
 * and every other row are untouched, and the rows of the world are not copied: `removed` counts the rows.
 */
export function rowsWithout(bs, leave) {
  const groups = new Set();
  for (const b of bs) for (const r of b.ownerMonthlyExpenses) if (leave(b, r)) groups.add(obligationOf(r));
  let removed = 0;
  const buildings = bs.map((b) => ({
    ...b,
    ownerMonthlyExpenses: b.ownerMonthlyExpenses.filter((r) => {
      if (!groups.has(obligationOf(r))) return true;
      removed++;
      return false;
    })
  }));
  return { buildings, removed };
}

/** The keys a row's payment tags are read against: its apartment's owners, else the building's */
export function ownerKeysOfRow(b, rowDoc) {
  const distinct = (units) => [
    ...new Set(units.flatMap((u) => (u.owners || []).map((o) => keyOfOwner(o)).filter(Boolean)))
  ];
  const unit = rowDoc.propertyId
    ? (b.units || []).find((u) => u.propertyId === rowDoc.propertyId)
    : null;
  const own = unit ? distinct([unit]) : [];
  return own.length ? own : distinct(b.units || []);
}

/** The cash recorded on a row */
export const cashOf = (rowDoc) =>
  r2((rowDoc.payments || []).reduce((s, p) => s + (Number(p.amount) || 0), 0));

/**
 * Is the payer of this row's cash told? Every tagged payment names a current owner of the row (exactly
 * or by his ΑΦΜ) and nothing is untagged. When not, the row is on the FALLBACK path: its cash is divided
 * among the owners by share.
 */
export function onFallbackPath(b, rowDoc) {
  const total = cashOf(rowDoc);
  if (!(total > 0.005)) return false;
  const keys = ownerKeysOfRow(b, rowDoc);
  return !(rowDoc.payments || []).every(
    (p) => p.ownerKey && tagStatus(p.ownerKey, keys) !== 'nobody'
  );
}

// a line of a statement names its building; a stored row is asked with the building it sits in
const statementKey = (c, buildingId = c.buildingId) =>
  `${buildingId}|${c.propertyId}|${c.term}|${c.source}|${c.expenseId}`;

// ── the organisations ────────────────────────────────────────────────────────────────────
export const POOL = Array.from({ length: 4 }, (_, i) => ({
  name: `ΔΟΚΙΜΗ ΙΔΙΟΚΤΗΤΗΣ ${i}`,
  taxId: `9990000${20 + i}`
}));
const spelling = (person, suffix) => ({ name: `${person.name} ${suffix}`, taxId: person.taxId });
export const oldSpelling = (person) => spelling(person, 'ΠΑΛΑΙΟ');
const thirdSpelling = (person) => spelling(person, 'ΤΡΙΤΟ');
// owners nobody has: another ΑΦΜ, another kind of key
export const GONE_KEY = OwnerStatement.ownerKeyOf({ name: 'ΔΟΚΙΜΗ ΠΡΩΗΝ', taxId: '999000029' });
const GONE_MEMBER = `m:${'c'.repeat(16)}00000001`;
const GONE_NO_TAX = OwnerStatement.ownerKeyOf({ name: 'ΔΟΚΙΜΗ ΧΩΡΙΣ ΑΦΜ', taxId: '' });

// [slot, percentage, spelling]: a slot is one person; the same slot under the same spelling twice is an
// owner named twice; 'old' is the spelling he had before his name was corrected in that entry only
const LAYOUTS = [
  { slots: [[0, 100]] },
  { slots: [[0, 60], [1, 40]] },
  { slots: [[0, 50], [1, 30], [2, 20]] },
  { slots: [[0, 50], [1, 40], [0, 10]] },
  { slots: [[0, 40], [0, 40], [1, 20]] },
  { slots: [[0, 30], [1, 30], [0, 20], [1, 20]] },
  { slots: [[0, 60], [0, 40]] },
  { rest: true, slots: [[0, 50], [1, 30], [0, 10]] },
  { slots: [[0, 30], [1, 40], [0, 20], [0, 10]] },
  { slots: [[0, 20], [0, 20], [0, 20], [1, 40]] },
  { slots: [[0, 20], [1, 30], [0, 20], [2, 10], [0, 20]] },
  // a 0 % entry, once and for an owner named twice
  { slots: [[0, 60], [1, 40], [2, 0]] },
  { slots: [[0, 50], [1, 50], [0, 0]] },
  // 10 / 20 / 70 with the first owner named twice (the second entry at 0 %): the cents tie
  { slots: [[0, 10], [1, 20], [2, 70], [0, 0]] },
  // the named owners hold less than the whole apartment: the rest is «Λοιποί ιδιοκτήτες»
  { rest: true, slots: [[0, 50], [1, 30]] },
  { rest: true, slots: [[0, 60], [1, 20]] },
  { rest: true, slots: [[0, 50]] },
  { rest: true, slots: [[0, 25], [1, 30], [0, 25]] },
  { rest: true, slots: [[0, 30], [0, 30]] },
  { rest: true, slots: [[0, 40], [1, 40], [0, 10]] },
  { rest: true, slots: [[0, 20], [1, 20], [0, 20], [0, 20]] },
  // one person under two spellings (his name was corrected in ONE of his two entries): two keys, one ΑΦΜ
  { slots: [[0, 25], [0, 25, 'old'], [1, 50]] },
  { rest: true, slots: [[0, 25], [0, 25, 'old']] },
  { slots: [[0, 20], [0, 20], [0, 10, 'old'], [1, 50]] }
];

/**
 * 1–2 buildings of 1–3 apartments. Every row falls in a month that has come, and no row but an
 * «over» one is paid above its amount.
 */
export function randomOrg(seed) {
  const rnd = prng(seed);
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const MONTHS = [termOf(2026, 11), termOf(2026, 12), termOf(2027, 1), termOf(2027, 2)];
  const out = [];
  for (let b = 0; b < int(1, 2); b++) {
    const units = [];
    const rows = [];
    for (let u = 0; u < int(1, 3); u++) {
      const layout = pick(LAYOUTS);
      const slotCount = new Set(layout.slots.map(([s]) => s)).size;
      const people = [...POOL].sort(() => rnd() - 0.5).slice(0, slotCount);
      const owners = layout.slots.map(([slot, percentage, variant]) => ({
        ...(variant === 'old' ? oldSpelling(people[slot]) : people[slot]),
        percentage
      }));
      const propertyId = `p${seed}-${b}-${u}`;
      units.push({
        _id: `u${seed}-${b}-${u}`,
        propertyId,
        atakNumber: `AK${b}${u}`,
        floor: u,
        owners
      });
      const keys = [...new Set(owners.map((o) => OwnerStatement.ownerKeyOf(o)))];
      const personOfKey = new Map(owners.map((o, i) => [OwnerStatement.ownerKeyOf(o), people[layout.slots[i][0]]]));
      // what an owner's slices of a row of `amount` come to: the most he can owe on it
      const shareOf = (key, amount) =>
        r2(
          OwnerStatement.ownerSlicesOf(owners, amount)
            .filter((s) => s.ownerKey === key)
            .reduce((s, x) => s + x.amount, 0)
        );
      // a payer who is in no slice: nobody's key (another ΑΦΜ, a member nobody has, a key without ΑΦΜ)
      const nobody = () =>
        pick([
          GONE_KEY,
          GONE_MEMBER,
          GONE_NO_TAX,
          ...POOL.map((o) => OwnerStatement.ownerKeyOf(o)).filter((k) => !keys.includes(k))
        ]);
      // the spelling a current owner had before a correction, or a third one
      const corrected = (key) =>
        OwnerStatement.ownerKeyOf(
          (rnd() < 0.7 ? oldSpelling : thirdSpelling)(personOfKey.get(key))
        );
      for (const term of MONTHS) {
        if (rnd() < 0.3) continue;
        const kind = pick(['owner-fixed', 'owner-fixed', 'owner-fixed', 'repair']);
        const amount = pick([
          () => int(100, 40000) / 100,
          () => r2(int(1, 9000) / 3),
          () => r2(int(1, 9000) / 7),
          () => int(1, 400)
        ])();
        const mode = pick([
          'none',
          'none',
          'untagged',
          'tagged',
          'tagged',
          'tagged',
          'ticked',
          'mixed',
          'stale',
          'staleMix',
          'staleMix',
          'renamed',
          'renamed',
          'renamedMix',
          'cents',
          'cents'
        ]);
        let payments = [];
        if (mode === 'untagged' || mode === 'mixed') {
          const total = r2(amount * pick([0.25, 0.5, 1, 1.3]));
          const first = r2(total * 0.4);
          payments = [cash(first), cash(r2(total - first))].filter((p) => p.amount > 0);
          if (mode === 'mixed') {
            const key = pick(keys);
            const tag = r2(Math.min(shareOf(key, amount), amount - total) * 0.5);
            if (tag > 0) payments.push(cash(tag, key));
          }
        } else if (mode === 'cents') {
          // a few cents, from 0,01 up: untagged, tagged with a payer nobody has, with a corrected spelling
          const first = int(1, 99) / 100;
          const second = int(0, 99) / 100;
          const tag = pick([undefined, undefined, nobody(), corrected(pick(keys))]);
          payments = [first, Math.min(second, r2(amount - first))]
            .filter((x) => x > 0)
            .map((x) => cash(r2(x), tag));
        } else if (mode === 'stale' || mode === 'staleMix') {
          // a payer who is in no slice of this row, alone or beside a payer who is
          const gone = nobody();
          const key = pick(keys);
          const current = mode === 'stale' ? 0 : r2(shareOf(key, amount) * pick([0.5, 1]));
          const away = r2(Math.min(amount - current, (current || amount) * pick([0.3, 0.6, 1])));
          if (current > 0) payments.push(cash(current, key));
          if (away > 0) payments.push(cash(away, gone));
        } else if (mode === 'renamed' || mode === 'renamedMix') {
          // the payer's name was corrected since: his tag is the spelling he had, alone or beside a current one
          const key = pick(keys);
          const total = r2(shareOf(key, amount) * pick([0.3, 0.5, 1, 1.3]));
          const first = r2(total * 0.4);
          for (const part of [first, r2(total - first)]) {
            if (part > 0) payments.push(cash(part, corrected(key)));
          }
          if (mode === 'renamedMix' && keys.length > 1) {
            const other = pick(keys.filter((k) => k !== key));
            const part = r2(shareOf(other, amount) * pick([0.3, 0.5, 1]));
            if (part > 0) payments.push(cash(part, other));
          }
        } else if (mode === 'tagged') {
          for (const key of keys.filter(() => rnd() < 0.6)) {
            const total = r2(shareOf(key, amount) * pick([0.3, 0.5, 1, 1.3]));
            const first = r2(total * 0.4);
            for (const part of [first, r2(total - first)]) {
              if (part > 0) payments.push(cash(part, key));
            }
          }
        }
        const expenseId = `x-${kind}`;
        rows.push(
          row(term, amount, payments, {
            source: kind,
            propertyId,
            expenseId,
            ...(mode === 'ticked' ? { paid: true } : {})
          })
        );
        // a cancelled-and-restored obligation: an inert credit beside the re-opened liability
        if (
          kind === 'owner-fixed' &&
          payments.length === 0 &&
          mode !== 'ticked' &&
          rnd() < 0.25
        ) {
          const key = pick(keys);
          const how = pick(['current', 'untagged', 'corrected', 'nobody']);
          const sum =
            how === 'current' || how === 'corrected'
              ? r2(shareOf(key, amount) * pick([0.5, 1]))
              : r2(amount * pick([0.3, 0.6, 1]));
          const tag =
            how === 'current' ? key : how === 'corrected' ? corrected(key) : how === 'nobody' ? nobody() : undefined;
          if (sum > 0) {
            rows.push(
              row(term, 0, [cash(sum, tag)], {
                source: 'credit',
                propertyId,
                expenseId,
                paid: false
              })
            );
          }
        }
      }
    }
    // a building-wide charge (no apartment): every owner of the building, once
    const everyone = [
      ...new Set(units.flatMap((u) => u.owners.map((o) => OwnerStatement.ownerKeyOf(o))))
    ];
    const personOfEveryone = new Map(
      units.flatMap((u) => u.owners.map((o) => [OwnerStatement.ownerKeyOf(o), POOL.find((p) => p.taxId === o.taxId)]))
    );
    for (const term of MONTHS) {
      if (rnd() < 0.7) continue;
      const amount = int(100, 30000) / 100;
      const mode = pick(['none', 'untagged', 'cents', 'ticked', 'tagged', 'gone', 'renamed']);
      let payments = [];
      if (mode === 'untagged') {
        payments = [cash(r2(amount * pick([0.25, 0.5, 1, 1.3])))];
      } else if (mode === 'cents') {
        payments = [cash(int(1, 99) / 100), cash(int(1, 99) / 100)];
      } else if (mode === 'tagged') {
        payments = [cash(r2(amount * pick([0.1, 0.3])), pick(everyone))];
      } else if (mode === 'gone') {
        payments = [cash(r2(amount * pick([0.1, 0.3])), GONE_KEY)];
      } else if (mode === 'renamed') {
        const person = personOfEveryone.get(pick(everyone));
        payments = [cash(r2(amount * pick([0.1, 0.3])), OwnerStatement.ownerKeyOf(oldSpelling(person)))];
      }
      rows.push(
        row(term, amount, payments, {
          propertyId: null,
          expenseId: 'ex',
          source: 'expense',
          ...(mode === 'ticked' ? { paid: true } : {})
        })
      );
    }
    out.push({
      _id: `b${seed}-${b}`,
      realmId: REALM_ID,
      name: 'ΚΤΙΡΙΟ ΑΛΦΑ',
      units,
      expenses: [],
      repairs: [],
      ownerMonthlyExpenses: rows
    });
  }
  return out;
}

// ── list and statements of one organisation ───────────────────────────────────────────────
const everyOwnerKey = (list) => [...list.keys()];
// the reference copy is the code before order SHOW: it does not know these two fields of the aggregate
const omitShow = (agg) => {
  const rest = { ...agg };
  delete rest.creditByBuilding;
  delete rest.owedByBuilding;
  return rest;
};

/**
 * Every line of every apartment where nobody is named twice, on the list AND on the statements, against
 * D0 (the code of d0edd109): per owner and per line, to the cent, with no tolerance. `skipRow(b, rowDoc)`
 * leaves out rows whose answer is another change's. Returns what was compared and every difference.
 */
export function compareWithD0(bs, nowTerm, { skipRow = () => false } = {}) {
  const real = CURRENT.aggregate(bs, new Set(), undefined, undefined, nowTerm);
  const was = D0.aggregate(bs, new Set(), undefined, undefined, nowTerm);
  const dup = duplicateApartments(bs);
  const rowById = new Map();
  for (const b of bs) for (const r of b.ownerMonthlyExpenses) rowById.set(String(r._id), { b, r });
  const skipped = new Set();
  const skippedStatement = new Set();
  // a credit row is netted against the row of the same obligation (expenseId, term, propertyId): that
  // row's «owes» moves with the credit's, so the whole obligation is left out with it
  const obligation = obligationOf;
  const left = new Set();
  for (const { b, r } of rowById.values()) {
    if (dup.has(r.propertyId) || skipRow(b, r)) left.add(obligation(r));
  }
  for (const { b, r } of rowById.values()) {
    if (left.has(obligation(r))) {
      skipped.add(String(r._id));
      skippedStatement.add(statementKey(r, b._id));
    }
  }
  const seen = {
    owners: 0,
    lines: 0,
    statements: 0,
    statementLines: 0,
    rows: new Set(),
    skippedRows: skipped.size
  };
  const diffs = [];
  if (!isDeepStrictEqual(everyOwnerKey(real), everyOwnerKey(was))) {
    diffs.push(`the owners of the list: ${everyOwnerKey(real)} vs ${everyOwnerKey(was)}`);
    return { seen, diffs };
  }
  const keepLine = (c) => !skipped.has(c.ownerExpenseId);
  for (const [key, ref] of was) {
    const agg = real.get(key);
    const mine = agg.charges.filter(keepLine);
    const theirs = ref.charges.filter(keepLine);
    const d = firstDiff(mine, theirs);
    if (d) diffs.push(`list ${key}: lines ${d}`);
    seen.lines += theirs.length;
    for (const c of theirs) seen.rows.add(c.ownerExpenseId);
    if (theirs.length === ref.charges.length && mine.length === agg.charges.length) {
      const whole = firstDiff(omitShow(agg), ref);
      if (whole) diffs.push(`list ${key}: ${whole}`);
      seen.owners++;
    }
    // the statement of the same owner
    const keepS = (c) => !skippedStatement.has(statementKey(c));
    const now = CURRENT.statement(bs, key, [], new Set());
    const old = D0.statement(bs, key, [], new Set());
    const sNow = now.charges.filter(keepS);
    const sOld = old.charges.filter(keepS);
    const sd = firstDiff(sNow, sOld);
    if (sd) diffs.push(`statement ${key}: lines ${sd}`);
    const od = firstDiff(now.owner, old.owner);
    if (od) diffs.push(`statement ${key}: owner ${od}`);
    if (sOld.length === old.charges.length && sNow.length === now.charges.length) {
      const td = firstDiff(now.totals, old.totals);
      if (td) diffs.push(`statement ${key}: totals ${td}`);
    }
    seen.statements++;
    seen.statementLines += sOld.length;
  }
  return { seen, diffs };
}

/**
 * What the lines of each stored row hold, against what is recorded on it: on the list (every owner's
 * lines of the row, the «Λοιποί» line included) and on the statements; and the list is the statement,
 * owner by owner. `only(b, rowDoc)` chooses the rows. A row ticked paid with no cash has every line
 * paid up to its own billed amount; any other row has its lines hold the cash, to the cent.
 * `ownerTotals`: also compare each owner's totals on the list with his statement's (all his rows).
 */
export function rowsAccountFor(bs, nowTerm, { only = () => true, ownerTotals = true } = {}) {
  const list = CURRENT.aggregate(bs, new Set(), undefined, undefined, nowTerm);
  const diffs = [];
  const seen = { rows: 0, cash: 0, ticked: 0, owners: 0, noOwner: 0 };
  const rowById = new Map();
  for (const b of bs) for (const r of b.ownerMonthlyExpenses) rowById.set(String(r._id), { b, r });
  const wanted = (id) => {
    const x = rowById.get(id);
    return !!x && only(x.b, x.r) && ownerKeysOfRow(x.b, x.r).length > 0;
  };
  const add = (map, id, c) => {
    const v = map.get(id) || { paid: 0, billed: 0, lines: 0, short: 0 };
    v.paid = r2(v.paid + c.paidAmount);
    v.billed = r2(v.billed + c.amount);
    v.lines++;
    if (c.paidAmount < c.amount - 0.005) v.short++;
    map.set(id, v);
  };
  const onList = new Map(); // row id → what the lines of every owner hold
  const onStatement = new Map(); // statementKey → what the lines of every owner hold
  for (const agg of list.values()) {
    seen.owners++;
    const st = CURRENT.statement(bs, agg.ownerKey, [], new Set());
    if (ownerTotals) {
      const lt = [agg.totalAmount, agg.totalPaid, agg.totalOutstanding];
      const stt = [st.totals.amount, st.totals.paid, st.totals.outstanding];
      if (!isDeepStrictEqual(lt, stt)) diffs.push(`${agg.ownerKey}: list ${lt} vs statement ${stt}`);
    }
    // the list is the statement, line by line of the rows chosen
    const mine = new Map();
    const his = new Map();
    for (const c of agg.charges) {
      add(onList, c.ownerExpenseId, c);
      if (wanted(c.ownerExpenseId)) add(mine, statementKey(rowById.get(c.ownerExpenseId).r, rowById.get(c.ownerExpenseId).b._id), c);
    }
    const chosen = new Set([...mine.keys()]);
    for (const c of st.charges) {
      add(onStatement, statementKey(c), c);
      if (chosen.has(statementKey(c))) add(his, statementKey(c), c);
    }
    for (const [k, v] of mine) {
      const w = his.get(k);
      if (!w || w.paid !== v.paid || w.billed !== v.billed) {
        diffs.push(`${agg.ownerKey} ${k}: the list holds [${v.billed}, ${v.paid}], his statement [${w ? w.billed : '-'}, ${w ? w.paid : '-'}]`);
      }
    }
  }
  const expectedBy = new Map();
  for (const { b, r } of rowById.values()) {
    if (!only(b, r)) continue;
    // a row of a building nobody owns has no line anywhere
    if (ownerKeysOfRow(b, r).length === 0) {
      seen.noOwner++;
      continue;
    }
    const total = cashOf(r);
    const ticked = r.paid === true && total <= 0.005 && r.source !== 'credit';
    const key = statementKey(r, b._id);
    const e = expectedBy.get(key) || { cash: 0, ticked: false, rows: 0 };
    e.cash = r2(e.cash + total);
    e.ticked = e.ticked || ticked;
    e.rows++;
    expectedBy.set(key, e);
    const got = onList.get(String(r._id));
    if (ticked) {
      seen.ticked++;
      if (got && got.short) diffs.push(`row ${r._id}: ticked paid, but ${got.short} line(s) of the list are not settled`);
    } else {
      seen.cash++;
      const held = got ? got.paid : 0;
      if (held !== total) diffs.push(`row ${r._id}: the list's lines hold ${held} of ${total} recorded`);
    }
    seen.rows++;
  }
  for (const [key, e] of expectedBy) {
    const got = onStatement.get(key);
    if (e.ticked) {
      // (two rows that print under one key, one of them ticked, cannot be told apart on a statement)
      if (e.rows === 1 && got && got.short) diffs.push(`statement ${key}: ticked paid, but ${got.short} line(s) are not settled`);
    } else if ((got ? got.paid : 0) !== e.cash) {
      diffs.push(`statement ${key}: the lines hold ${got ? got.paid : 0} of ${e.cash} recorded`);
    }
  }
  return { seen, diffs };
}
