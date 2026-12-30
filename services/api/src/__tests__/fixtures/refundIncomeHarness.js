/* eslint-env node, jest */
// L1B-INCOME: one stand-in database for the real save path (Contract, rentmanager
// updateByTerm) AND every reader of incomeparts (dashboard all/overview, building all).
// Synthetic names and figures only. Read by refundInIncomeFigures.test.js.
import { jest } from '@jest/globals';
import i18n from 'i18n';

export const db = { tenants: [], buildings: [] };
export const M = {};

const copy = (value) =>
  value instanceof Date
    ? new Date(value.getTime())
    : Array.isArray(value)
      ? value.map(copy)
      : value && typeof value === 'object'
        ? Object.fromEntries(
            Object.entries(value).map(([k, v]) => [k, copy(v)])
          )
        : value;
export { copy };

const query = (v) => {
  const p = Promise.resolve(v);
  p.lean = async () => v;
  p.select = () => query(v);
  p.sort = () => query(v);
  p.limit = () => query(v);
  return p;
};
function project(doc, projection) {
  const tree = {};
  for (const [path, on] of Object.entries(projection || {})) {
    if (!on) continue;
    let node = tree;
    const parts = path.split('.');
    parts.forEach((part, i) => {
      if (i === parts.length - 1) node[part] = true;
      else
        node = typeof node[part] === 'object' ? node[part] : (node[part] = {});
    });
  }
  const pick = (value, node) => {
    if (node === true) return value;
    if (Array.isArray(value)) return value.map((v) => pick(v, node));
    if (value === null || typeof value !== 'object') return value;
    const out = {};
    for (const [key, sub] of Object.entries(node))
      if (key in value) out[key] = pick(value[key], sub);
    return out;
  };
  const out = pick(doc, tree);
  if ('_id' in doc) out._id = doc._id;
  return out;
}
function evalExpr(e, vars) {
  if (typeof e === 'string') {
    if (e.startsWith('$$')) {
      const [name, ...path] = e.slice(2).split('.');
      return path.reduce((v, k) => (v == null ? undefined : v[k]), vars[name]);
    }
    if (e.startsWith('$')) {
      return e
        .slice(1)
        .split('.')
        .reduce(
          (v, k) =>
            v == null
              ? undefined
              : Array.isArray(v)
                ? v.map((x) => x?.[k])
                : v[k],
          vars.ROOT
        );
    }
    return e;
  }
  if (Array.isArray(e)) return e.map((x) => evalExpr(x, vars));
  if (e && typeof e === 'object') {
    if (e.$map) {
      const { input, as, in: body } = e.$map;
      const list = evalExpr(input, vars);
      return list == null
        ? null
        : list.map((item) => evalExpr(body, { ...vars, [as]: item }));
    }
    if (e.$filter) {
      const { input, as, cond } = e.$filter;
      const list = evalExpr(input, vars);
      return list == null
        ? null
        : list.filter((item) => evalExpr(cond, { ...vars, [as]: item }));
    }
    if (e.$eq) {
      const [a, b] = evalExpr(e.$eq, vars);
      return a === b;
    }
    if (e.$in) {
      const [a, list] = evalExpr(e.$in, vars);
      return list.includes(a);
    }
    if (e.$substrBytes) {
      const [str, from, len] = evalExpr(e.$substrBytes, vars);
      return String(str).substr(from, len);
    }
    if (e.$toString) return String(evalExpr(e.$toString, vars));
    const out = {};
    for (const [k, v] of Object.entries(e)) {
      const x = evalExpr(v, vars);
      if (x !== undefined) out[k] = x;
    }
    return out;
  }
  return e;
}
function aggregate(pipeline) {
  const proj = pipeline.find((st) => st.$project)?.$project || {};
  return db.tenants.map((tenant) => {
    const out = { _id: tenant._id };
    for (const [key, spec] of Object.entries(proj)) {
      if (spec === 1) {
        const top = key.split('.')[0];
        if (tenant[top] !== undefined) out[top] = copy(tenant[top]);
      } else {
        const x = evalExpr(spec, { ROOT: tenant });
        if (x !== undefined) out[key] = copy(x);
      }
    }
    return out;
  });
}

export async function setup() {
  i18n.configure({
    locales: ['en'],
    defaultLocale: 'en',
    objectNotation: false,
    updateFiles: false,
    syncFiles: false,
    staticCatalog: { en: {} }
  });
  const real = await import('@microrealestate/common');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    ...real,
    Collections: {
      ...(real.Collections || {}),
      Tenant: {
        aggregate: async (pipeline) => aggregate(pipeline),
        find: (_f, projection) =>
          query(
            projection
              ? db.tenants.map((t) => project(copy(t), projection))
              : copy(db.tenants)
          ),
        findOne: () => query(copy(db.tenants[0] ?? null)),
        findOneAndUpdate: (_q, update) => {
          const t = db.tenants[0];
          if (update?.$set?.rents) t.rents = copy(update.$set.rents);
          return query(copy(t));
        },
        exists: async () => null,
        updateOne: async () => ({})
      },
      Building: {
        find: () => query(copy(db.buildings)),
        findOne: () => query(copy(db.buildings[0] ?? null))
      },
      Property: {
        find: () => query([]),
        findOne: () => query(null),
        countDocuments: async () => 1
      },
      Bill: { find: () => query([]) },
      Realm: { findOne: () => query(null) }
    },
    logger: { info() {}, error() {}, warn() {}, debug() {} },
    Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) }
  }));
  // by its whole path: a relative one is read from the test file that calls setup()
  jest.unstable_mockModule(
    new URL('../../managers/occupantmanager', import.meta.url).pathname,
    () => ({
      _attachTenantGroupsToBuildings: async () => {}
    })
  );
  M.R = await import('../../managers/rentmanager.js');
  M.Contract = await import('../../managers/contract.js');
  M.dashboard = await import('../../managers/dashboardmanager.js');
  M.building = await import('../../managers/buildingmanager.js');
  M.IP = await import('../../managers/incomeparts.js');
  M.owed = await import('../../managers/owedbymonth.js');
  return M;
}

export const res = () => {
  const r = {
    json: jest.fn(),
    send: jest.fn(),
    header: jest.fn(),
    status: jest.fn()
  };
  r.header.mockReturnValue(r);
  r.status.mockReturnValue(r);
  return r;
};

const ALL_BUT_DATE = [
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
];
export const at = (iso) =>
  jest.useFakeTimers({ now: new Date(iso), doNotFake: ALL_BUT_DATE });

// ── every reader's figure for one tenant (db.tenants[0]) ─────────────────────────────
const REALM = {
  _id: 'aaaaaaaaaaaaaaaaaaaa0001',
  locale: 'en',
  currency: 'EUR'
};
export async function readers(term, nowTerm) {
  const t = db.tenants[0];
  const year = Math.floor(term / 1000000);
  const mm = String(Math.floor(term / 10000) % 100).padStart(2, '0');
  const ip = M.IP.incomeParts(copy(t.rents), nowTerm);
  const row = ip[t.rents.findIndex((r) => r.term === term)];
  const r1 = res();
  await M.dashboard.all({ realm: REALM, headers: {}, query: {} }, r1);
  const dash = r1.json.mock.calls[0]?.[0] || {};
  const rev =
    (dash.revenues || []).find((v) => v.month === `${mm}${year}`) || {};
  const r2 = res();
  await M.dashboard.overview(
    { realm: REALM, params: { year: String(year) } },
    r2
  );
  const ov = r2.json.mock.calls[0]?.[0] || {};
  const r3 = res();
  await M.building.all({ realm: REALM, params: {} }, r3);
  const b = (r3.json.mock.calls[0]?.[0] || [])[0] || {};
  const owner = (ov.perOwner || [])[0] || {};
  const pb = (ov.perBuilding || [])[0] || {};
  const r2d = (n) => (n === undefined ? undefined : Math.round(n * 100) / 100);
  return {
    ip: row && {
      bill: row.bill,
      billedPT: row.billedPassThrough,
      cashPT: row.cashPassThrough,
      duePT: row.duePassThrough,
      leftPT: row.leftPassThrough,
      owedPT: row.owedPassThrough,
      leftRent: r2d(row.left.rent),
      payments: row.payments
    },
    chart: {
      incomeBilled: rev.incomeBilled,
      incomeSettled: rev.incomeSettled,
      incomeLeft: rev.incomeLeft,
      incomePaid: rev.incomePaid,
      incomeNotPaid: rev.incomeNotPaid
    },
    yearRevenue: dash.overview?.totalYearRevenues,
    overview: {
      income: ov.totals?.income,
      incomeOwed: ov.totals?.incomeOwed,
      ptReceived: ov.totals?.passThrough?.received,
      ptOwed: ov.totals?.passThrough?.owed,
      ofYearSettled: ov.totals?.ofYear?.settled,
      ofYearLeft: ov.totals?.ofYear?.left,
      ofYearPtSettled: ov.totals?.ofYear?.passThrough?.settled,
      ofYearPtLeft: ov.totals?.ofYear?.passThrough?.left,
      monthIncome: (ov.monthly || []).find((m) => m.month === Number(mm))
        ?.income,
      buildingCollected: pb.collected,
      buildingOfYearSettled: pb.ofYear?.settled,
      ownerIncome: owner.income,
      ownerOfYearIncome: owner.ofYear?.income,
      ownerTax: owner.tax
    },
    card: {
      ytdCollected: b.tenantRentYTD?.collected,
      ytdOwed: b.tenantRentYTD?.owed,
      ytdPtCollected: b.tenantRentYTD?.passThrough?.collected,
      ytdPtOwed: b.tenantRentYTD?.passThrough?.owed,
      yearSettled: b.tenantRentThisYear?.settled,
      yearLeft: b.tenantRentThisYear?.left,
      yearPtSettled: b.tenantRentThisYear?.passThrough?.settled,
      yearPtLeft: b.tenantRentThisYear?.passThrough?.left
    }
  };
}
