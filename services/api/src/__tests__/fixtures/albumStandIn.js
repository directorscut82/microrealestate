/* eslint-env node */
/**
 * (ALBUM-1) A stand-in of the InboxItem collection that answers the album's questions as mongo does:
 *  - a dotted path reaches into an array: 'albumPages.messageId' is any page's, 'albumPages.9' the tenth;
 *  - `{f: null}` matches null AND an absent field; `$exists: false` only an absent one (null exists);
 *  - `$type: 'string'`, `$in`, `$lt`, `$or`; an unknown operator throws (never a silent match);
 *  - `findOneAndUpdate` with `$set` / `$addToSet` (a page equal to one there adds nothing), `new: true`;
 *  - `create` refuses a second row of the same {realmId, telegramMessageId} (the unique index), as E11000.
 * Rows are cloned in and out, so a caller never holds a stored row.
 */

// (not structuredClone: its Dates are of another realm than the test's, and `expect.any(Date)` fails)
const clone = (v) => {
  if (v instanceof Date) return new Date(v.getTime());
  if (Buffer.isBuffer(v)) return Buffer.from(v);
  if (Array.isArray(v)) return v.map(clone);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]));
  return v;
};
const same = (a, b) =>
  a instanceof Date || b instanceof Date
    ? new Date(a).getTime() === new Date(b).getTime()
    : JSON.stringify(a) === JSON.stringify(b);

/** Every value a path reaches (arrays are entered), or [undefined] when it reaches none. */
function valuesAt(doc, path) {
  let cur = [doc];
  for (const key of path.split('.')) {
    const next = [];
    for (const v of cur) {
      if (v == null) continue;
      if (Array.isArray(v)) {
        if (/^\d+$/.test(key)) next.push(v[Number(key)]);
        else for (const e of v) if (e != null && typeof e === 'object') next.push(e[key]);
      } else if (typeof v === 'object') next.push(v[key]);
    }
    cur = next;
  }
  const present = cur.filter((v) => v !== undefined);
  return present.length ? present : [undefined];
}

const isOps = (c) =>
  c && typeof c === 'object' && !(c instanceof Date) && !Array.isArray(c) && Object.keys(c).some((k) => k.startsWith('$'));

function holds(values, cond) {
  const flat = values.flatMap((v) => (Array.isArray(v) ? [v, ...v] : [v]));
  if (!isOps(cond)) {
    if (cond === null) return values.every((v) => v === undefined) || flat.some((v) => v === null);
    return flat.some((v) => v !== undefined && same(v, cond));
  }
  return Object.entries(cond).every(([op, x]) => {
    switch (op) {
      case '$exists':
        return x ? values.some((v) => v !== undefined) : values.every((v) => v === undefined);
      case '$type':
        if (x !== 'string' && x !== 'number') throw new Error(`stand-in: $type ${x} is not modelled`);
        return flat.some((v) => typeof v === x);
      case '$in':
        return x.some((e) => holds(values, e));
      case '$lt':
        return flat.some((v) => v != null && new Date(v).getTime() < new Date(x).getTime());
      default:
        throw new Error(`stand-in: the operator ${op} is not modelled`);
    }
  });
}

export function matches(doc, q) {
  return Object.entries(q).every(([k, v]) => {
    if (k === '$or') return v.some((alt) => matches(doc, alt));
    if (k.startsWith('$')) throw new Error(`stand-in: the operator ${k} is not modelled`);
    if (k === '_id') return String(doc._id) === String(v);
    return holds(valuesAt(doc, k), v);
  });
}

function setPath(doc, path, v) {
  const keys = path.split('.');
  let o = doc;
  for (const k of keys.slice(0, -1)) o = o[k] ??= {};
  o[keys.at(-1)] = clone(v);
}

function apply(row, update) {
  for (const [op, fields] of Object.entries(update)) {
    if (op === '$set') for (const [k, v] of Object.entries(fields)) setPath(row, k, v);
    else if (op === '$unset') for (const k of Object.keys(fields)) delete row[k];
    else if (op === '$addToSet') {
      for (const [k, v] of Object.entries(fields)) {
        if (row[k] === undefined) row[k] = [];
        if (!row[k].some((e) => same(e, v))) row[k].push(clone(v));
      }
    } else throw new Error(`stand-in: the update ${op} is not modelled`);
  }
}

class Query {
  constructor(rows, one) {
    this.rows = rows;
    this.one = one;
  }
  sort(spec) {
    const [[k, dir]] = Object.entries(spec);
    this.rows = [...this.rows].sort((a, b) => (a[k] > b[k] ? dir : -dir));
    return this;
  }
  limit(n) {
    this.rows = this.rows.slice(0, n);
    return this;
  }
  select() {
    return this;
  }
  async lean() {
    const out = clone(this.rows);
    return this.one ? out[0] ?? null : out;
  }
  then(resolve, reject) {
    return this.lean().then(resolve, reject);
  }
}

export function makeInboxStandIn() {
  const docs = [];
  let seq = 0;
  const InboxItem = {
    docs,
    reset() {
      docs.length = 0;
    },
    create: async (doc) => {
      if (
        typeof doc.telegramMessageId === 'number' &&
        docs.some((d) => d.realmId === doc.realmId && d.telegramMessageId === doc.telegramMessageId)
      ) {
        throw Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
      }
      const row = { _id: `row-${++seq}`, ...clone(doc) };
      for (const k of Object.keys(row)) if (row[k] === undefined) delete row[k];
      docs.push(row);
      return clone(row);
    },
    find: (q) => new Query(docs.filter((d) => matches(d, q)), false),
    findOne: (q) => new Query(docs.filter((d) => matches(d, q)), true),
    exists: async (q) => (docs.some((d) => matches(d, q)) ? { _id: 'x' } : null),
    updateOne: async (q, update) => {
      const row = docs.find((d) => matches(d, q));
      if (!row) return { matchedCount: 0, modifiedCount: 0 };
      apply(row, update);
      return { matchedCount: 1, modifiedCount: 1 };
    },
    findOneAndUpdate: (q, update, opts = {}) => {
      const row = docs.find((d) => matches(d, q));
      const before = clone(row);
      if (row) apply(row, update);
      return new Query(row ? [opts.new ? row : before] : [], true);
    }
  };
  return InboxItem;
}
