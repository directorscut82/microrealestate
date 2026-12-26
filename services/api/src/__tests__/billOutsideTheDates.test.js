/* eslint-env node, jest */
// OUTOFRANGE-A (26/12/2026): a recorded bill stays charged whatever its expense's dates.
//
// A bill can be recorded for a month outside the dates of its expense (before the start, after
// the end, a one-off of another month). The bridge writes the bill's unit rows and the engine
// bills every stored row, so the tenants were charged; but a later save of that month from the
// panel removed the rows (the expense is not in force), the bill still saying it was charged,
// and the empty flat's share, listed under «ΙΔΙΟΚΤΗΤΕΣ», was never written to the owner's
// account. The owner's rule: the dates decide only what the app charges by itself.
//
// Real Building schema (@microrealestate/common as built), the real handlers (statement save,
// bill take-back through the bridge, breakdown), the real owner readers and the real rent
// engine; no database. Synthetic data only.
import { jest } from '@jest/globals';
import fs from 'node:fs';
import i18n from 'i18n';

const TERM = 2026120100; // December 2026: the month of the bills
const NOV = 2026110100;
const JAN = 2027010100;
const BUILDING = 'aaaaaaaaaaaaaaaaaaaa7002';
const OTHER_BUILDING = 'aaaaaaaaaaaaaaaaaaaa7003';
// Α 400‰ and Β 350‰ rented, Γ 250‰ empty
const P = [
  'aaaaaaaaaaaaaaaaaaaa7101',
  'aaaaaaaaaaaaaaaaaaaa7102',
  'aaaaaaaaaaaaaaaaaaaa7103'
];
const variable = (_id, name, extra = {}) => ({
  _id,
  name,
  type: 'electricity_common',
  amount: 0,
  isVariable: true,
  allocationMethod: 'general_thousandths',
  isRecurring: true,
  startTerm: 2026090100,
  chargeOwnerWhenVacant: true,
  ...extra
});
const X = {
  // starts in January: December is before its start
  before: variable('aaaaaaaaaaaaaaaaaaaa7201', 'ΔΟΚΙΜΗ Ρεύμα από Ιανουάριο', {
    startTerm: JAN
  }),
  // ended in November: December is after its end
  after: variable('aaaaaaaaaaaaaaaaaaaa7202', 'ΔΟΚΙΜΗ Ρεύμα έως Νοέμβριο', {
    endTerm: NOV
  }),
  // a one-off of November (a one-off cannot be variable: a fixed 30)
  oneoff: {
    ...variable('aaaaaaaaaaaaaaaaaaaa7203', 'ΔΟΚΙΜΗ Ρεύμα μόνο Νοέμβριο', {
      startTerm: NOV
    }),
    isRecurring: false,
    isVariable: false,
    amount: 30
  },
  // in force in December
  control: variable('aaaaaaaaaaaaaaaaaaaa7204', 'ΔΟΚΙΜΗ Ρεύμα από Σεπτέμβριο'),
  // the other row of the month the panel saves («10»)
  typed: variable('aaaaaaaaaaaaaaaaaaaa7205', 'ΔΟΚΙΜΗ Νερό', {
    chargeOwnerWhenVacant: false
  })
};
const id = (key) => X[key]._id;
const NAME = Object.fromEntries(Object.values(X).map((e) => [e._id, e.name]));
const OUTSIDE = ['before', 'after', 'oneoff'];

let bm;
let billmanager;
let ownermanager;
let emailManager;
let Accounting;
let StatementData;
let EmailData;
let OwnerStatement;
let BillHeld;
let BL;
let Building;
const state = { bills: [], posts: [], sms: [], raw: null };
const REALM = {
  _id: 'r1',
  name: 'ΔΟΚΙΜΗ ΟΡΓΑΝΙΣΜΟΣ',
  isCompany: false,
  locale: 'el',
  currency: 'EUR',
  contacts: [{ name: 'ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ', phone1: '6900000000', email: '' }],
  addresses: []
};
let seq = 0;
const hex = (n) => n.toString(16).padStart(24, '0');

// A stored bill matched against a query of the bill code (equality, $exists, $in, $nin).
const sameKeys = (doc, q) =>
  Object.entries(q || {}).every(([k, v]) => {
    const have = doc[k];
    if (v === null) return have == null;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if ('$exists' in v) return (have !== undefined) === v.$exists;
      if ('$in' in v) return v.$in.includes(have ?? null);
      if ('$nin' in v) return !v.$nin.includes(have);
    }
    return String(have) === String(v);
  });

// the two tenants (Α, Β) as the occupancy reads them; Γ has none
const OCCUPANCY = [0, 1].map((i) => ({
  _id: hex(0x7300 + i),
  name: `ΔΟΚΙΜΗ ΕΝΟΙΚΙΑΣΤΗΣ ${i + 1}`,
  beginDate: new Date('2026-09-01T00:00:00Z'),
  endDate: new Date('2027-08-31T00:00:00Z'),
  properties: [{ propertyId: P[i] }]
}));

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
  const query = (v) => {
    const p = Promise.resolve(v);
    p.lean = async () => v;
    p.select = () => query(v);
    return p;
  };
  OwnerStatement = await import('../../../common/src/utils/ownerstatement.ts');
  BillHeld = await import('../../../common/src/utils/billheld.ts');
  const ShareBasis = await import('../../../common/src/utils/sharebasis.ts');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Building: Object.assign(function () {}, {
        findOne: () => {
          const p = query(state.building);
          p.lean = async () => state.raw || state.building.toObject();
          return p;
        },
        find: () => {
          const p = query([state.building]);
          p.lean = async () => [state.building.toObject()];
          return p;
        }
      }),
      Realm: { findById: () => query(REALM) },
      Property: {
        findOne: () => query(null),
        find: () => query([]),
        findOneAndUpdate: () => query(null),
        updateOne: () => query(null)
      },
      // the occupancy queries (lease dates; the building payload's names and properties) find
      // the two tenants; the rent recompute and the ledgers find none (their rents are not
      // under test here: the engine is run on the stored building below)
      Tenant: {
        find: (_q, projection) =>
          query(
            projection && (projection.beginDate || projection.properties)
              ? OCCUPANCY
              : []
          )
      },
      Bill: {
        find: (q) => query(state.bills.filter((b) => sameKeys(b, q))),
        findOne: (q) => query(state.bills.find((b) => sameKeys(b, q)) || null),
        updateOne: async (q, u) => {
          const hit = state.bills.find((b) => sameKeys(b, q));
          if (hit) Object.assign(hit, u.$set || {});
          return { matchedCount: hit ? 1 : 0 };
        },
        deleteOne: async (q) => {
          const before = state.bills.length;
          state.bills = state.bills.filter((b) => !sameKeys(b, q));
          return { deletedCount: before - state.bills.length };
        }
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
    Service: {
      getInstance: () => ({
        envConfig: {
          getValues: () => ({
            PORT: 1,
            TEMPLATES_DIRECTORY: '/tmp/templates',
            EMAILER_URL: 'http://emailer'
          })
        },
        createServiceToken: async () => 'token'
      })
    },
    Crypto: { encrypt: (v) => v, decrypt: (v) => v }
  }));
  // The bridge's self-call to the statement route, answered by the real handler.
  jest.unstable_mockModule('axios', () => ({
    default: {
      post: async (url, body) => {
        // the owner's SMS, handed to the emailer (nothing is sent)
        if (!url.includes('/monthly-statement')) {
          state.sms.push(body.text);
          return { status: 200, data: { id: 'sms-1' } };
        }
        state.posts.push(JSON.parse(JSON.stringify(body)));
        const res = makeRes();
        await bm.saveMonthlyStatement(
          {
            realm: { _id: 'r1', locale: 'el' },
            user: { type: 'service', role: 'administrator', realmId: 'r1' },
            params: { id: /buildings\/([^/]+)\//.exec(url)[1] },
            body
          },
          res
        );
        return { data: res.json.mock.calls[0][0] };
      }
    }
  }));
  bm = await import('../managers/buildingmanager.js');
  billmanager = await import('../managers/billmanager.js');
  ownermanager = await import('../managers/ownermanager.js');
  BL = await import('../businesslogic/index.js');
  // the readers outside the api: the PDF service's owner statement and the emailer's
  StatementData = await import(
    '../../../pdfgenerator/data/owner_statement/index.js'
  );
  EmailData = await import(
    '../../../emailer/src/emailparts/data/owner_statement/index.ts'
  );
  emailManager = await import('../managers/emailmanager.js');
  Accounting = await import('../managers/accountingmanager.js');
  const catalog = (l) =>
    JSON.parse(
      fs.readFileSync(new URL(`../locales/${l}.json`, import.meta.url))
    );
  i18n.configure({
    locales: ['en', 'el'],
    defaultLocale: 'en',
    objectNotation: false,
    updateFiles: false,
    syncFiles: false,
    staticCatalog: { en: catalog('en'), el: catalog('el') }
  });
});

// ── the building ───────────────────────────────────────────────────────────────────────
const OWNERS = P.map((_, i) => ({
  name: `ΔΟΚΙΜΗ ΙΔΙΟΚΤΗΤΗΣ ${i + 1}`,
  taxId: `99900007${i}`,
  phone: '6900000000',
  percentage: 100
}));
function store({
  expenses = Object.values(X),
  units = [[], [], []],
  owners = []
} = {}) {
  const doc = new Building({
    _id: BUILDING,
    realmId: 'r1',
    name: 'ΔΟΚΙΜΗ ΚΤΙΡΙΟ',
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' },
    units: units.map((monthlyCharges, i) => ({
      atakNumber: `9997000000${i}`,
      propertyId: P[i],
      isManaged: true,
      occupancyType: i < 2 ? 'rented' : 'vacant',
      generalThousandths: [400, 350, 250][i],
      heatingThousandths: 0,
      elevatorThousandths: 0,
      owners: [OWNERS[i]],
      monthlyCharges
    })),
    ownerMonthlyExpenses: owners,
    expenses: expenses.map((e) => ({ ...e }))
  });
  doc.__v = 0; // as a stored building carries it (the daily writer reads it)
  doc.save = async () => doc;
  state.building = doc;
  state.raw = null;
  state.bills = [];
  state.posts = [];
  return doc;
}
const plain = (x) => JSON.parse(JSON.stringify(x.toObject ? x.toObject() : x));
const lean = () => plain(state.building);
const tenantRowsOf = (key, term = TERM) =>
  state.building.units.map((u) =>
    u.monthlyCharges
      .map(plain)
      .filter((c) => c.expenseId === id(key) && c.term === term)
  );
const sharesOf = (key, term = TERM) =>
  tenantRowsOf(key, term).map((rows) => rows.map((c) => c.amount));
// the owner rows the app derives (an empty flat's share, an owner-resident's)
const ownerShareRows = (key, term = TERM) =>
  state.building.ownerMonthlyExpenses
    .map(plain)
    .filter(
      (o) =>
        o.expenseId === id(key) &&
        o.term === term &&
        ['vacant', 'owner-resident', 'credit', 'owner-fixed'].includes(o.source)
    )
    .map((o) => [
      o.source,
      o.propertyId && o.propertyId.slice(-1),
      o.amount,
      (o.payments || []).map((p) => p.amount)
    ]);
const makeRes = () => {
  const res = { json: jest.fn(), status: jest.fn() };
  res.status.mockReturnValue(res);
  return res;
};
// A save as the panel sends it (a signed-in landlord), or with `user` the bridge's service call.
const save = (
  body,
  user = { type: 'user', role: 'administrator' },
  term = TERM
) =>
  bm.saveMonthlyStatement(
    {
      realm: { _id: 'r1', locale: 'el' },
      user,
      params: { id: BUILDING },
      body: { term: String(term), ...body }
    },
    makeRes()
  );
const entry = (expenseId, amount) => ({
  expenseId,
  amount,
  description: NAME[expenseId]
});
// «10» typed into the row of «ΔΟΚΙΜΗ Νερό» and its Save pressed: the panel posts that row
const panelSave = (term = TERM) =>
  save({ expenses: [entry(id('typed'), 10)] }, undefined, term);
// A bill recorded with «Χρέωση ενοικιαστών», in the order billmanager's confirm does it: the bill
// stored as charging nothing yet, the month's figure (the sum the month's bills will hold,
// TWOBILLS) sent through the bridge, and only then the bill's `chargedAmount` written.
const record = async (key, amount, extra = {}, term = TERM) => {
  seq += 1;
  const doc = {
    _id: hex(0x7a0000 + seq),
    realmId: 'r1',
    buildingId: BUILDING,
    expenseId: id(key),
    provider: 'deh',
    billingId: `99997000${seq}`,
    term,
    totalAmount: amount,
    chargedAmount: 0,
    status: 'pending',
    identityKey: `k${seq}`,
    receipts: [],
    ...extra
  };
  state.bills.push(doc);
  const sum =
    billmanager.monthChargeOf(
      state.bills.filter(
        (b) =>
          b.realmId === 'r1' &&
          b.buildingId === BUILDING &&
          b.expenseId === id(key) &&
          b.term === term
      )
    ).sum + amount;
  await save(
    {
      term: String(term),
      expenses: billmanager.buildStatementEntries(
        lean(),
        id(key),
        sum,
        NAME[id(key)],
        term
      ),
      onlyPosted: true
    },
    { type: 'service', role: 'administrator', realmId: 'r1' },
    term
  );
  doc.chargedAmount = amount;
  return doc;
};

// What the rent engine bills the tenant of Α for December, as the building is stored now.
const engineLines = (propertyId = P[0], term = '01/12/2026 00:00') =>
  BL.computeRent(
    {
      begin: new Date('2026-09-01'),
      end: new Date('2027-08-31'),
      frequency: 'months',
      properties: [
        {
          propertyId,
          rent: 300,
          expenses: [],
          entryDate: new Date('2026-09-01'),
          exitDate: new Date('2027-08-31'),
          property: { name: 'ΔΟΚΙΜΗ Δ1' }
        }
      ],
      buildings: [state.building.toObject()],
      rents: []
    },
    term,
    null
  )
    .buildingCharges.filter((l) => !l.forTerm)
    .map((l) => [String(l.expenseId), l.amount]);

// ── the owner surfaces ─────────────────────────────────────────────────────────────────
const OWNER_G = () => ownermanager.ownerKeyOf(OWNERS[2]);
// his account: GET /owners/:key (`charges`), the real handler, which reads the bills itself
const ledgerOf = async (key, term = TERM) => {
  const res = makeRes();
  await ownermanager.one(
    { realm: REALM, params: { ownerKey: OWNER_G() }, query: {} },
    res
  );
  return (res.json.mock.calls[0]?.[0]?.charges || [])
    .filter((c) => c.expenseId === id(key) && c.term === term)
    .map((c) => c.amount);
};
// his statement: what the PDF service's owner statement prints (its data, read as it reads it)
const statementOf = async (key, term = TERM) => {
  try {
    const data = await StatementData.get({
      ownerKey: OWNER_G(),
      term: String(term),
      realmId: 'r1'
    });
    return data.tenant.rents
      .filter((page) => page.term === term)
      .flatMap((page) => page.buildingCharges)
      .filter((c) => c.description === NAME[id(key)])
      .map((c) => c.amount);
  } catch (err) {
    if (/no owner charges/.test(String(err?.message))) return [];
    throw err;
  }
};
// the e-mail that goes with it (the emailer's data) and its «what is owed»
const emailOf = async (term = TERM) => {
  try {
    return await EmailData.get(OWNER_G(), {
      term: String(term),
      realmId: 'r1'
    });
  } catch (err) {
    if (/no owner charges/.test(String(err?.message))) return null;
    throw err;
  }
};
// the owners' export of `year` (Λογιστικά, .xlsx): his «<month> (Owed)» cell
const exportedOwed = async (ownerName, year, month) => {
  const res = { send: jest.fn(), header: jest.fn(), attachment: jest.fn() };
  res.header.mockReturnValue(res);
  res.attachment.mockReturnValue(res);
  await Accounting.csv.ownerSettlements(
    { realm: { ...REALM, locale: 'en' }, params: { year: String(year) } },
    res
  );
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(res.send.mock.calls[0][0]);
  const ws = wb.worksheets[0];
  const header = [];
  ws.getRow(1).eachCell((cell, col) => (header[col] = String(cell.value)));
  let owed = null;
  ws.eachRow((r, n) => {
    if (n === 1) return;
    const cells = {};
    header.forEach((h, col) => (cells[h] = r.getCell(col).value));
    if ((cells.Name ?? cells['Όνομα']) === ownerName)
      owed = cells[`${month} (Owed)`];
  });
  return owed;
};
// the SMS the api hands to the emailer
const smsOf = async (term = TERM) => {
  state.sms = [];
  const res = makeRes();
  await emailManager.sendOwnerSms(
    {
      realm: REALM,
      headers: {},
      body: { ownerKeys: [OWNER_G()], term: String(term) }
    },
    res
  );
  return state.sms.join(' ');
};
// his expenses (the dashboard's owner eksoda, by kind and expense)
const eksodaOf = async (key, term = TERM) =>
  (
    (
      await bm.computeOwnerEksodaByMonth(
        'r1',
        state.building,
        Math.floor(term / 1000000)
      )
    ).owedByKind.get(term) || []
  )
    .filter((p) => p.expenseId === id(key))
    .map((p) => p.owed);
// «Χρεώσεις»: the breakdown's «ΙΔΙΟΚΤΗΤΕΣ» (owner rows that bill the owner) and its owner block
const breakdownOf = async (key, term = TERM) => {
  const res = makeRes();
  await bm.getExpenseBreakdown(
    {
      realm: { _id: 'r1', locale: 'el' },
      params: { id: BUILDING },
      query: { term: String(term) }
    },
    res
  );
  const answer = res.json.mock.calls[0][0];
  return {
    owners: answer.rows
      .filter(
        (r) =>
          r.recipient === 'owner' && r.ownerBilled && r.expenseId === id(key)
      )
      .map((r) => r.amount),
    // [amount, stored]: an entry with no stored row behind it is the read-only one the
    // breakdown makes from «ΙΔΙΟΚΤΗΤΕΣ» (it cannot be paid)
    ownerDirect: answer.ownerDirect
      .filter((r) => String(r.expenseId) === id(key))
      .map((r) => [r.amount, !!r.ownerExpenseId])
  };
};
const allSurfaces = async (key, term = TERM) => ({
  rows: ownerShareRows(key, term).map((r) => r[2]),
  ledger: await ledgerOf(key, term),
  statement: await statementOf(key, term),
  eksoda: await eksodaOf(key, term),
  breakdown: await breakdownOf(key, term)
});
const owesOnEverySurface = (amount) => ({
  rows: amount ? [amount] : [],
  ledger: amount ? [amount] : [],
  statement: amount ? [amount] : [],
  eksoda: amount ? [amount] : [],
  breakdown: {
    owners: amount ? [amount] : [],
    ownerDirect: amount ? [[amount, true]] : []
  }
});

// The month as the census left it: BEFORE 50, ONE-OFF 70, AFTER 60 and CONTROL 80 recorded
// with their charge in December, Νερό typed at 20.
const recordedMonth = async () => {
  store();
  await save({ expenses: [entry(id('typed'), 20)] });
  await record('before', 50);
  await record('after', 60);
  await record('oneoff', 70);
  await record('control', 80);
};
const FIGURES = {
  before: [[20], [17.5], [12.5]],
  after: [[24], [21], [15]],
  oneoff: [[28], [24.5], [17.5]],
  control: [[32], [28], [20]]
};
const EMPTY_FLAT = { before: 12.5, after: 15, oneoff: 17.5, control: 20 };

// ── must-hold 1: A1 ────────────────────────────────────────────────────────────────────
describe('A1 — a save from the panel keeps the rows a recorded bill stands for', () => {
  it('BEFORE, AFTER and ONE-OFF: unit rows and the tenant’s lines as before the save, to the cent; the bills still charged', async () => {
    await recordedMonth();
    for (const key of [...OUTSIDE, 'control'])
      expect(sharesOf(key)).toEqual(FIGURES[key]);
    const rows = Object.fromEntries(OUTSIDE.map((k) => [k, tenantRowsOf(k)]));
    const lines = engineLines();
    const linesB = engineLines(P[1]);
    // the engine bills the bills' rows (and the one-off's own amount is not billed in December)
    expect(lines).toEqual(
      expect.arrayContaining([
        [id('before'), 20],
        [id('after'), 24],
        [id('oneoff'), 28],
        [id('control'), 32],
        [id('typed'), 8]
      ])
    );
    await panelSave();
    for (const key of OUTSIDE) expect(tenantRowsOf(key)).toEqual(rows[key]);
    const after = engineLines();
    expect(after.filter(([e]) => e !== id('typed'))).toEqual(
      lines.filter(([e]) => e !== id('typed'))
    );
    expect(engineLines(P[1]).filter(([e]) => e !== id('typed'))).toEqual(
      linesB.filter(([e]) => e !== id('typed'))
    );
    expect(after).toEqual(expect.arrayContaining([[id('typed'), 4]]));
    expect(state.bills.map((b) => b.chargedAmount)).toEqual([50, 60, 70, 80]);
  });

  it('saved again and again, with the owner side too: nothing of the bills’ rows moves', async () => {
    await recordedMonth();
    const rows = Object.fromEntries(OUTSIDE.map((k) => [k, tenantRowsOf(k)]));
    await panelSave();
    await save({ expenses: [entry(id('typed'), 0)], ownerExpenses: [] });
    await save({ expenses: [] });
    for (const key of OUTSIDE) expect(tenantRowsOf(key)).toEqual(rows[key]);
  });
});

// ── must-hold 4: a typed row no bill stands for is still cleared ───────────────────────
describe('A1 — a row of an expense not in force that NO recorded bill stands for is cleared, as on nas', () => {
  it('a figure typed before the dates were changed', async () => {
    store();
    // typed for December while the expense was in force, then its start moved to January
    state.building.expenses.id(id('before')).startTerm = 2026090100;
    await save({ expenses: [entry(id('before'), 50)] });
    expect(sharesOf('before')).toEqual(FIGURES.before);
    state.building.expenses.id(id('before')).startTerm = JAN;
    await panelSave();
    expect(sharesOf('before')).toEqual([[], [], []]);
  });

  it.each([
    ['recorded WITHOUT charge (chargedAmount 0)', { chargedAmount: 0 }],
    ['of another building', { buildingId: OTHER_BUILDING }],
    ['of another organisation', { realmId: 'r2' }],
    ['of another month', { term: NOV }]
  ])(
    'a bill %s, the same expense: the typed row is cleared',
    async (_what, shape) => {
      store();
      state.building.expenses.id(id('before')).startTerm = 2026090100;
      await save({ expenses: [entry(id('before'), 50)] });
      state.building.expenses.id(id('before')).startTerm = JAN;
      state.bills.push({
        _id: hex(0x7b0001),
        realmId: 'r1',
        buildingId: BUILDING,
        expenseId: id('before'),
        term: TERM,
        totalAmount: 50,
        chargedAmount: 50,
        status: 'pending',
        ...shape
      });
      await panelSave();
      expect(sharesOf('before')).toEqual([[], [], []]);
    }
  );
});

// ── must-hold 2: A2 ────────────────────────────────────────────────────────────────────
describe('A2 — the owner’s side of such a month is stored and counted like any month’s', () => {
  it('the empty flat’s share of BEFORE (12,50), AFTER (15), ONE-OFF (17,50) once each, equal to «ΙΔΙΟΚΤΗΤΕΣ»; CONTROL 20 unchanged', async () => {
    await recordedMonth();
    for (const key of [...OUTSIDE, 'control']) {
      expect({ key, ...(await allSurfaces(key)) }).toEqual({
        key,
        ...owesOnEverySurface(EMPTY_FLAT[key])
      });
    }
    // after a panel save: the same
    await panelSave();
    for (const key of [...OUTSIDE, 'control']) {
      expect({ key, ...(await allSurfaces(key)) }).toEqual({
        key,
        ...owesOnEverySurface(EMPTY_FLAT[key])
      });
    }
  });

  it('the empty-flat switch off: no such row anywhere, for an expense out of its dates as in force', async () => {
    store({
      expenses: Object.values(X).map((e) => ({
        ...e,
        chargeOwnerWhenVacant: false
      }))
    });
    await record('before', 50);
    await record('control', 80);
    await panelSave();
    for (const key of ['before', 'control']) {
      const got = await allSurfaces(key);
      expect({ key, ...got, breakdown: got.breakdown.ownerDirect }).toEqual({
        key,
        ...owesOnEverySurface(0),
        breakdown: []
      });
      // «ΙΔΙΟΚΤΗΤΕΣ» does not bill the owner either
      expect(got.breakdown.owners).toEqual([]);
    }
  });

  it('an owner-resident flat: its share of the bill is the resident owner’s, as in a month in force', async () => {
    store();
    state.building.units[2].occupancyType = 'owner_occupied';
    state.building.expenses.id(id('before')).chargeOwnerWhenVacant = false;
    state.building.expenses.id(id('control')).chargeOwnerWhenVacant = false;
    await record('before', 50);
    await record('control', 80);
    expect(ownerShareRows('before')).toEqual([
      ['owner-resident', '3', 12.5, []]
    ]);
    expect(ownerShareRows('control')).toEqual([
      ['owner-resident', '3', 20, []]
    ]);
    expect(await ledgerOf('before')).toEqual([12.5]);
    expect(await statementOf('before')).toEqual([12.5]);
  });

  it('a flat the bill’s rows leave out gets nothing from the expense’s own amount (the one-off’s 30)', async () => {
    store();
    await record('oneoff', 70);
    // Γ's row of the bill removed by hand: only Α and Β hold one
    const g = state.building.units[2];
    g.monthlyCharges.pull(
      g.monthlyCharges.find(
        (c) => c.expenseId === id('oneoff') && c.term === TERM
      )._id
    );
    await panelSave();
    expect(sharesOf('oneoff')).toEqual([[28], [24.5], []]);
    expect(ownerShareRows('oneoff')).toEqual([]);
  });

  it('an owner-fixed amount is what the app charges by itself: not written for a month outside the dates', async () => {
    store();
    Object.assign(state.building.expenses.id(id('before')), {
      trackOwnerExpense: true,
      ownerAmount: 36,
      isVariable: false
    });
    await record('before', 50);
    expect(ownerShareRows('before')).toEqual([['vacant', '3', 12.5, []]]);
  });

  it('the stored rows, not the expense’s own amount: the one-off’s 30 is not the owner’s in December', async () => {
    store();
    await record('oneoff', 70);
    expect(ownerShareRows('oneoff')).toEqual([['vacant', '3', 17.5, []]]);
    // and November, the one-off's own month, holds what it holds for a month in force
    await panelSave(NOV);
    expect(ownerShareRows('oneoff', NOV)).toEqual([['vacant', '3', 7.5, []]]);
  });
});

// ── must-hold 3: every take-back ───────────────────────────────────────────────────────
describe('every way a bill’s charge is taken back leaves the expense-month as for an expense in force', () => {
  // A payment of 5 recorded on the empty flat's owner row, then the bill's charge taken back.
  const scenario = async (key, takeBack) => {
    store();
    const doc = await record(key, key === 'control' ? 80 : 50);
    const row = state.building.ownerMonthlyExpenses.find(
      (o) => o.expenseId === id(key) && o.source === 'vacant'
    );
    row.payments.push({
      date: new Date('2026-12-20T00:00:00Z'),
      amount: 5,
      type: 'transfer',
      reference: 'ΔΟΚΙΜΗ-Π1'
    });
    ownermanager.recomputeOwnerExpensePaid(row);
    await takeBack(key, doc);
    return {
      rows: sharesOf(key),
      lines: engineLines().filter(([e]) => e === id(key)),
      owner: ownerShareRows(key).map(([source, unit, amount, payments]) => [
        source,
        unit,
        amount,
        payments
      ]),
      bill:
        state.bills.find((b) => b._id === doc._id)?.chargedAmount ?? 'deleted'
    };
  };
  const ways = [
    // the panel's «Διαγραφή» and DELETE /bills/:id: billmanager.remove → takeChargeBack('delete')
    [
      '«Διαγραφή» / DELETE /bills/:id',
      async (_k, doc) => {
        const res = makeRes();
        await billmanager.remove(
          { realm: { _id: 'r1' }, params: { id: doc._id } },
          res
        );
      }
    ],
    // the bell's «Αναίρεση»: inboxmanager → takeChargeBack(…, asConfirmed)
    [
      'the bell’s «Αναίρεση»',
      (_k, doc) =>
        billmanager.takeChargeBack('r1', doc._id, 'zero', {
          identityKey: doc.identityKey,
          totalAmount: doc.totalAmount
        })
    ],
    // «Αντικατάσταση» with the charge switch off: the confirm takes the charge back ('zero')
    [
      '«Αντικατάσταση» without charge',
      (_k, doc) => billmanager.takeChargeBack('r1', doc._id, 'zero')
    ]
  ];
  it.each(ways)(
    '%s: rows, rent lines and owner rows end as for an expense in force; the payment a credit',
    async (_what, takeBack) => {
      const outside = await scenario('before', takeBack);
      const inForce = await scenario('control', takeBack);
      expect(outside.rows).toEqual([[], [], []]);
      expect(outside.lines).toEqual([]);
      // the 5 paid stays, as a settled remnant of 5 — as on the expense in force
      expect(outside.owner).toEqual([['vacant', '3', 5, [5]]]);
      expect(inForce.rows).toEqual([[], [], []]);
      expect({ ...outside, bill: null }).toEqual({ ...inForce, bill: null });
      expect(outside.bill).toBe(inForce.bill);
    }
  );

  it('a replacement by another amount: rows, lines and the owner row follow the new figure', async () => {
    store();
    const first = await record('before', 50);
    await billmanager.takeChargeBack('r1', first._id, 'zero');
    await record('before', 40);
    expect(sharesOf('before')).toEqual([[16], [14], [10]]);
    expect(engineLines().filter(([e]) => e === id('before'))).toEqual([
      [id('before'), 16]
    ]);
    expect(ownerShareRows('before')).toEqual([['vacant', '3', 10, []]]);
    await panelSave();
    expect(sharesOf('before')).toEqual([[16], [14], [10]]);
    expect(ownerShareRows('before')).toEqual([['vacant', '3', 10, []]]);
  });

  it('the expense itself deleted: its rows go, a payment on its owner row a credit', async () => {
    store();
    await record('before', 50);
    state.building.expenses.pull(id('before'));
    await panelSave();
    expect(sharesOf('before')).toEqual([[], [], []]);
  });
});

// ── must-hold 10: «a recorded bill stands for the row», broken on purpose ─────────────
describe('the bill a row stands on, every stored shape', () => {
  const base = () => ({
    _id: hex(0x7c0001),
    realmId: 'r1',
    buildingId: BUILDING,
    expenseId: id('before'),
    term: TERM,
    totalAmount: 50,
    chargedAmount: 50,
    status: 'pending'
  });
  const ABSENT = Symbol('absent');
  const shaped = (field, value) => {
    const b = base();
    if (value === ABSENT) delete b[field];
    else b[field] = value;
    return b;
  };
  // [label, the stored bill(s), does a row of BEFORE stay through a panel save?]
  const cases = [
    ['as the confirm stores it', [base()], true],
    ['term null', [shaped('term', null)], false],
    ['term absent', [shaped('term', ABSENT)], false],
    ['term as text', [shaped('term', String(TERM))], true],
    ['term of another month', [shaped('term', NOV)], false],
    ['expense id null', [shaped('expenseId', null)], false],
    ['expense id absent', [shaped('expenseId', ABSENT)], false],
    [
      'expense id in upper case',
      [shaped('expenseId', id('before').toUpperCase())],
      true
    ],
    [
      'expense id of another expense',
      [shaped('expenseId', id('control'))],
      false
    ],
    ['charge 0', [shaped('chargedAmount', 0)], false],
    ['charge as text', [shaped('chargedAmount', '50')], true],
    ['charge "0" as text', [shaped('chargedAmount', '0')], false],
    ['charge "" (empty text)', [shaped('chargedAmount', '')], false],
    // a bill stored before chargedAmount existed: billmanager's legacy rule (its own figure
    // equals the month's figure to the cent)
    [
      'charge null, its total the month’s figure',
      [shaped('chargedAmount', null)],
      true
    ],
    [
      'charge absent, its total the month’s figure',
      [shaped('chargedAmount', ABSENT)],
      true
    ],
    [
      'charge absent, its total another figure',
      [{ ...shaped('chargedAmount', ABSENT), totalAmount: 51 }],
      false
    ],
    [
      'another building, same expense id text',
      [shaped('buildingId', OTHER_BUILDING)],
      false
    ],
    [
      'another organisation, same expense id text',
      [shaped('realmId', 'r2')],
      false
    ],
    [
      'two bills on the month, one taken back (0), one charged',
      [shaped('chargedAmount', 0), { ...base(), _id: hex(0x7c0002) }],
      true
    ],
    [
      'two bills on the month, both taken back',
      [
        shaped('chargedAmount', 0),
        { ...base(), _id: hex(0x7c0002), chargedAmount: 0 }
      ],
      false
    ],
    ['no bill', [], false]
  ];
  it.each(cases)('%s', async (_label, bills, stays) => {
    store();
    // the rows as a save of 50 left them (typed while in force), then the start moved
    state.building.expenses.id(id('before')).startTerm = 2026090100;
    await save({ expenses: [entry(id('before'), 50)] });
    state.building.expenses.id(id('before')).startTerm = JAN;
    state.bills = bills.map((b) => ({ ...b }));
    const before = tenantRowsOf('before');
    await panelSave();
    expect(tenantRowsOf('before')).toEqual(stays ? before : [[], [], []]);
    // the owner's side follows the same answer
    expect(ownerShareRows('before')).toEqual(
      stays ? [['vacant', '3', 12.5, []]] : []
    );
  });

  it('a bill’s save whose bill was never written as charging (its read-back failed): the owner row it wrote goes with the rows at the next panel save', async () => {
    store();
    const doc = await record('before', 50);
    expect(ownerShareRows('before')).toEqual([['vacant', '3', 12.5, []]]);
    doc.chargedAmount = 0; // what the confirm leaves when the month did not read back
    await panelSave();
    expect(sharesOf('before')).toEqual([[], [], []]);
    expect(ownerShareRows('before')).toEqual([]);
  });

  it('a signed-in save that claims `onlyPosted` is no bill’s: it writes no owner row for an expense not in force', async () => {
    store();
    await save({ expenses: [entry(id('before'), 50)], onlyPosted: true });
    expect(sharesOf('before')).toEqual(FIGURES.before);
    expect(ownerShareRows('before')).toEqual([]);
  });

  it('the readers go by the set of held months: a row is kept only for its own building, expense and month', async () => {
    const row = {
      source: 'vacant',
      expenseId: id('before'),
      term: TERM,
      propertyId: P[2],
      amount: 12.5,
      payments: []
    };
    const expense = { ...X.before };
    const key = BillHeld.billHeldKey(BUILDING, id('before'), TERM);
    // the building the row belongs to: its own unit holds the month's stored row (12,50)
    const holding = (
      buildingId,
      unitRow = { term: TERM, expenseId: id('before'), amount: 12.5 }
    ) => ({
      _id: buildingId,
      units: [{ propertyId: P[2], monthlyCharges: unitRow ? [unitRow] : [] }]
    });
    const stale = (
      held,
      buildingId = BUILDING,
      r = row,
      e = expense,
      occupied = false,
      building = holding(buildingId)
    ) => OwnerStatement.isOwnerExpenseRowStale(r, e, occupied, held, building);
    expect(stale(new Set())).toBe(true); // no bill read: the answer by the dates, as on nas
    expect(stale(new Set([key]))).toBe(false);
    // the key reads ids in any letter case and the month as a number
    expect(stale(new Set([key]), BUILDING.toUpperCase())).toBe(false);
    expect(
      stale(new Set([key]), BUILDING, { ...row, term: String(TERM) })
    ).toBe(false);
    expect(
      stale(new Set([key]), BUILDING, {
        ...row,
        expenseId: id('before').toUpperCase()
      })
    ).toBe(false);
    // another building's, month's, expense's key: no
    expect(stale(new Set([key]), OTHER_BUILDING)).toBe(true);
    expect(
      stale(new Set([BillHeld.billHeldKey(BUILDING, id('before'), NOV)]))
    ).toBe(true);
    expect(
      stale(new Set([BillHeld.billHeldKey(BUILDING, id('control'), TERM)]))
    ).toBe(true);
    // the switch off, an occupied flat, a deleted expense: dropped whatever the bills
    expect(
      stale(new Set([key]), BUILDING, row, {
        ...expense,
        chargeOwnerWhenVacant: false
      })
    ).toBe(true);
    expect(stale(new Set([key]), BUILDING, row, expense, true)).toBe(true);
    expect(stale(new Set([key]), BUILDING, row, null)).toBe(true);
    // R5: the month held, but the row's OWN unit holds no stored row of it (removed, 0, null,
    // absent, another unit's, another month's): not owed
    const without = (unitRow) =>
      stale(
        new Set([key]),
        BUILDING,
        row,
        expense,
        false,
        holding(BUILDING, unitRow)
      );
    expect(without(null)).toBe(true);
    expect(without({ term: TERM, expenseId: id('before'), amount: 0 })).toBe(
      true
    );
    expect(without({ term: TERM, expenseId: id('before'), amount: null })).toBe(
      true
    );
    expect(without({ term: TERM, expenseId: id('before') })).toBe(true);
    expect(without({ term: TERM, expenseId: id('before'), amount: '' })).toBe(
      true
    );
    expect(without({ term: NOV, expenseId: id('before'), amount: 12.5 })).toBe(
      true
    );
    expect(
      without({ term: TERM, expenseId: id('control'), amount: 12.5 })
    ).toBe(true);
    expect(
      without({ term: TERM, expenseId: id('before'), amount: '12.5' })
    ).toBe(false);
    expect(
      OwnerStatement.isOwnerExpenseRowStale(
        row,
        expense,
        false,
        new Set([key]),
        {
          _id: BUILDING,
          units: [
            {
              propertyId: P[1],
              monthlyCharges: [
                { term: TERM, expenseId: id('before'), amount: 17.5 }
              ]
            }
          ]
        }
      )
    ).toBe(true);
  });
});

// ── REPAIR R1: a typed figure outside the dates, no bill anywhere ───────────────────────
describe('R1 — a figure typed while in force, its expense’s dates moved since: nobody owes it again', () => {
  it('72 typed for November, then the start moved to January: his account, statement, e-mail, SMS and expenses hold none of it; «Χρεώσεις» keeps its read-only line, as on nas', async () => {
    store();
    state.building.expenses.id(id('before')).startTerm = 2026090100;
    await save({ expenses: [entry(id('before'), 72)] }, undefined, NOV);
    expect(sharesOf('before', NOV)).toEqual([[28.8], [25.2], [18]]);
    expect(ownerShareRows('before', NOV)).toEqual([['vacant', '3', 18, []]]);
    state.building.expenses.id(id('before')).startTerm = JAN;
    const got = await allSurfaces('before', NOV);
    expect({ ...got, rows: undefined }).toEqual({
      rows: undefined,
      ledger: [],
      statement: [],
      eksoda: [],
      // the breakdown's line of the stored row, read-only (no stored owner row behind it)
      breakdown: { owners: [18], ownerDirect: [[18, false]] }
    });
    const mail = await emailOf(NOV);
    expect(
      (mail?.charges || []).filter((c) => c.description === NAME[id('before')])
    ).toEqual([]);
    expect(await smsOf(NOV)).not.toMatch(/(^|[^\d,])18(,00)?€/);
  });
});

// ── REPAIR R2: a charged bill does not protect a figure typed over it ───────────────────
describe('R2 — a bill recorded with a charge stands for its month only while the month’s figure is what it charged', () => {
  const recordThenType = async (typed) => {
    store();
    state.building.expenses.id(id('before')).startTerm = 2026090100;
    await record('before', 80);
    expect(sharesOf('before')).toEqual([[32], [28], [20]]);
    await save({ expenses: [entry(id('before'), typed)] });
    state.building.expenses.id(id('before')).startTerm = JAN;
    await panelSave();
  };
  it('80 recorded, the box typed over with 30, the start moved: a save of another row clears the 30 and the owner’s 7,50; the bill still says 80', async () => {
    await recordThenType(30);
    expect(sharesOf('before')).toEqual([[], [], []]);
    expect(engineLines().filter(([e]) => e === id('before'))).toEqual([]);
    expect(ownerShareRows('before')).toEqual([]);
    expect(state.bills.map((b) => b.chargedAmount)).toEqual([80]);
  });
  it('80 recorded, the box typed over with the SAME 80: the month is still the bill’s (held): kept, the owner’s 20 too', async () => {
    await recordThenType(80);
    expect(sharesOf('before')).toEqual([[32], [28], [20]]);
    expect(ownerShareRows('before')).toEqual([['vacant', '3', 20, []]]);
  });
});

// ── must-hold 13: `held`, broken on purpose ────────────────────────────────────────────
describe('billHeldMonths — every stored shape', () => {
  const ABSENT = Symbol('absent');
  const bill = (extra = {}) => {
    const b = {
      _id: hex(0x7e0000 + Math.floor(Math.random() * 1e5)),
      realmId: 'r1',
      buildingId: BUILDING,
      expenseId: id('before'),
      term: TERM,
      totalAmount: 50,
      chargedAmount: 50,
      ...extra
    };
    for (const [k, v] of Object.entries(b)) if (v === ABSENT) delete b[k];
    return b;
  };
  // the month as a save of 50 leaves it: 20 / 17,50 / 12,50, the figure 50 on each row
  const month = (rows = (c) => c) => {
    store();
    state.building.expenses.id(id('before')).startTerm = 2026090100;
    return save({ expenses: [entry(id('before'), 50)] }).then(() => {
      for (const u of state.building.units)
        for (const c of u.monthlyCharges)
          if (c.expenseId === id('before')) rows(c);
    });
  };
  const key = () => BillHeld.billHeldKey(BUILDING, id('before'), TERM);
  const isHeld = (bills) => BillHeld.billHeldMonths(bills, [lean()]).has(key());
  const raw = (fn) => () => {
    // a figure stored raw, as the driver can hold it (the model would cast or default it)
    const doc = lean();
    for (const u of doc.units)
      for (const c of u.monthlyCharges) if (c.expenseId === id('before')) fn(c);
    return doc;
  };
  it.each([
    ['one bill, charged with the month’s figure', [bill()], true],
    [
      'two bills, both charged, together the figure',
      [
        bill({ chargedAmount: 30, totalAmount: 30 }),
        bill({ chargedAmount: 20, totalAmount: 20 })
      ],
      true
    ],
    [
      'two bills, both charged, more than the figure',
      [bill(), bill({ chargedAmount: 20, totalAmount: 20 })],
      false
    ],
    [
      'two bills, one taken back (0)',
      [bill({ chargedAmount: 0 }), bill()],
      true
    ],
    ['one bill recorded WITHOUT charge', [bill({ chargedAmount: 0 })], false],
    [
      'two bills, one recorded without charge',
      [bill({ chargedAmount: 0, totalAmount: 30 }), bill()],
      true
    ],
    ['charge as text', [bill({ chargedAmount: '50' })], true],
    [
      'charge null (stored before chargedAmount existed), its own amount the figure',
      [bill({ chargedAmount: null })],
      true
    ],
    [
      'charge absent, its own amount the figure',
      [bill({ chargedAmount: ABSENT })],
      true
    ],
    [
      'charge absent, its own amount another figure (an older bill)',
      [bill({ chargedAmount: ABSENT, totalAmount: 51 })],
      false
    ],
    ['charge 0', [bill({ chargedAmount: 0 })], false],
    ['charge "" (empty text)', [bill({ chargedAmount: '' })], false],
    ['a cent of difference (50,01)', [bill({ chargedAmount: 50.01 })], false],
    [
      'half a cent short of a cent (50,004)',
      [bill({ chargedAmount: 50.004 })],
      true
    ],
    [
      'expense id in upper case',
      [bill({ expenseId: id('before').toUpperCase() })],
      true
    ],
    [
      'building id in upper case',
      [bill({ buildingId: BUILDING.toUpperCase() })],
      true
    ],
    ['month as text', [bill({ term: String(TERM) })], true],
    ['month null', [bill({ term: null })], false],
    ['month absent', [bill({ term: ABSENT })], false],
    ['another month', [bill({ term: NOV })], false],
    [
      'another building, the same expense id',
      [bill({ buildingId: OTHER_BUILDING })],
      false
    ],
    ['expense id null', [bill({ expenseId: null })], false],
    ['no bill', [], false]
  ])('%s', async (_label, bills, expected) => {
    await month();
    expect(isHeld(bills)).toBe(expected);
  });
  it('the figure typed over: to another amount not held, to the SAME amount held', async () => {
    await month((c) => (c.inputAmount = 30));
    expect(isHeld([bill()])).toBe(false);
    await month((c) => (c.inputAmount = 50));
    expect(isHeld([bill()])).toBe(true);
  });
  it('the figure stored as text, null, absent (then read from the shares, 20 + 17,50 + 12,50)', async () => {
    await month();
    const held = (doc) => BillHeld.billHeldMonths([bill()], [doc]).has(key());
    expect(held(raw((c) => (c.inputAmount = '50'))())).toBe(true);
    expect(held(raw((c) => (c.inputAmount = null))())).toBe(true);
    expect(held(raw((c) => delete c.inputAmount)())).toBe(true);
    expect(held(raw((c) => (c.inputAmount = '30'))())).toBe(false);
  });
  it('the month’s figure spread over units whose χιλιοστά changed since: the figure is what was typed, still held', async () => {
    await month();
    state.building.units[0].generalThousandths = 500;
    state.building.units[2].generalThousandths = 150;
    expect(isHeld([bill()])).toBe(true);
  });
  it('a figure of 0 beside bills that charged nothing: not held (a bill must be recorded with a charge)', async () => {
    await month();
    const doc = raw((c) => {
      c.inputAmount = 0;
      c.amount = 0;
    })();
    expect(
      BillHeld.billHeldMonths([bill({ chargedAmount: 0 })], [doc]).has(key())
    ).toBe(false);
  });
  it('each building answers for its own bills: a month of B is not held by what A holds', () => {
    const building = (bid, figure) => ({
      _id: bid,
      expenses: [{ _id: id('before') }],
      units: [
        {
          propertyId: P[0],
          monthlyCharges: [
            {
              term: TERM,
              expenseId: id('before'),
              amount: figure,
              inputAmount: figure
            }
          ]
        }
      ]
    });
    const A = building(BUILDING, 50);
    const B = building(OTHER_BUILDING, 30); // B's bill of 50 was typed over with 30
    const held = BillHeld.billHeldMonths(
      [bill({ buildingId: OTHER_BUILDING })],
      [A, B]
    );
    expect(
      held.has(BillHeld.billHeldKey(OTHER_BUILDING, id('before'), TERM))
    ).toBe(false);
    expect(held.has(key())).toBe(false);
    expect(BillHeld.billHeldMonths([bill()], [A, B]).has(key())).toBe(true);
  });
  it('a month the building holds no figure for, or an expense it no longer has: not held', async () => {
    store();
    expect(isHeld([bill()])).toBe(false);
    await month();
    state.building.expenses.pull(id('before'));
    expect(isHeld([bill()])).toBe(false);
  });
});

// ── the readers outside the api read the bills too ──────────────────────────────────────
describe('his account, his statement (PDF), the e-mail and the SMS state the same figure', () => {
  it('BEFORE (a December bill of 50 on an expense from January): 12,50 on each', async () => {
    store();
    await record('before', 50);
    expect(await ledgerOf('before')).toEqual([12.5]);
    expect(await statementOf('before')).toEqual([12.5]);
    expect(await eksodaOf('before')).toEqual([12.5]);
    const mail = await emailOf();
    expect(
      mail.charges
        .filter((c) => c.description === NAME[id('before')])
        .map((c) => c.amount)
    ).toEqual([12.5]);
    expect(mail.totals.amount).toBe(12.5);
    expect(await smsOf()).toMatch(/12,5€/);
    // the owners' export of the year (Λογιστικά): what the owner owes in December
    expect(await exportedOwed(OWNERS[2].name, 2026, 'December')).toBe(12.5);
  });
});

// ── REPAIR2 R4: one reading of «the same figure to the cent» ───────────────────────────
describe('R4 — what the confirm calls charged is held: the same figure to the cent, one comparison', () => {
  const FIGURE = 80.01; // the month's figure, as the statement stores it (to the cent)
  const month = async () => {
    store();
    state.building.expenses.id(id('before')).startTerm = 2026090100;
    await save({ expenses: [entry(id('before'), FIGURE)] });
    state.building.expenses.id(id('before')).startTerm = JAN;
  };
  const key = () => BillHeld.billHeldKey(BUILDING, id('before'), TERM);
  const bill = (extra) => ({
    _id: hex(0x7f0000 + Math.floor(Math.random() * 1e5)),
    realmId: 'r1',
    buildingId: BUILDING,
    expenseId: id('before'),
    term: TERM,
    ...extra
  });
  const cases = [];
  for (const d of [0.004, 0.005, 0.0050001, 0.006])
    for (const sign of [1, -1]) {
      const amount = Math.round((FIGURE + sign * d) * 1e7) / 1e7;
      cases.push([
        `a bill of ${amount} (${sign > 0 ? '+' : '-'}${d})`,
        [bill({ totalAmount: amount, chargedAmount: amount })],
        amount
      ]);
      cases.push([
        `a bill of ${amount} stored before chargedAmount existed`,
        [bill({ totalAmount: amount })],
        amount
      ]);
      const half = Math.round((amount - 40) * 1e7) / 1e7;
      cases.push([
        `two bills, 40 and ${half}`,
        [
          bill({ totalAmount: 40, chargedAmount: 40 }),
          bill({ totalAmount: half, chargedAmount: half })
        ],
        amount
      ]);
    }
  it.each(cases)(
    '%s: held exactly when the confirm calls it charged',
    async (_label, bills, amount) => {
      await month();
      // the confirm: «the month's figure is what the bills charged» (billmanager, read back)
      const charged = BillHeld.sameFigure(
        BillHeld.monthFigureOf(lean(), id('before'), TERM),
        amount
      );
      expect(charged).toBe(Math.abs(FIGURE - amount) <= 0.005 + 1e-9);
      expect(BillHeld.billHeldMonths(bills, [lean()]).has(key())).toBe(charged);
    }
  );
  it('a December bill of 80,005 (the figure 80,01): a save of another row keeps 32 / 28 and the owner’s 20', async () => {
    store();
    await record('before', 80.005);
    expect(sharesOf('before')).toEqual([[32], [28], [20]]);
    expect(state.bills[0].chargedAmount).toBe(80.005);
    expect(ownerShareRows('before')).toEqual([['vacant', '3', 20, []]]);
    expect(await ledgerOf('before')).toEqual([20]);
    await panelSave();
    expect(sharesOf('before')).toEqual([[32], [28], [20]]);
    expect(ownerShareRows('before')).toEqual([['vacant', '3', 20, []]]);
    expect(await ledgerOf('before')).toEqual([20]);
    expect(await statementOf('before')).toEqual([20]);
  });
});

// ── REPAIR2 R5: the owner's own unit must still hold the month's row ───────────────────
describe('R5 — a held month bills an owner only for a unit that still holds its row', () => {
  it('BEFORE (50): the empty flat’s row removed through the unit-charge api: nobody owes it; the tenants keep 20 / 17,50', async () => {
    store();
    await record('before', 50);
    expect(await ledgerOf('before')).toEqual([12.5]);
    const g = state.building.units[2];
    const charge = g.monthlyCharges.find(
      (c) => c.expenseId === id('before') && c.term === TERM
    );
    const res = makeRes();
    await bm.removeMonthlyCharge(
      {
        realm: REALM,
        params: {
          id: BUILDING,
          unitId: String(g._id),
          chargeId: String(charge._id)
        }
      },
      res
    );
    expect(sharesOf('before')).toEqual([[20], [17.5], []]);
    // the owner row is still stored until a save of the month; every reader drops it
    expect(ownerShareRows('before')).toEqual([['vacant', '3', 12.5, []]]);
    expect(await ledgerOf('before')).toEqual([]);
    expect(await statementOf('before')).toEqual([]);
    expect(await eksodaOf('before')).toEqual([]);
    expect((await breakdownOf('before')).ownerDirect).toEqual([]);
    const mail = await emailOf();
    expect(
      (mail?.charges || []).filter((c) => c.description === NAME[id('before')])
    ).toEqual([]);
    expect(await smsOf()).not.toMatch(/12,5€/);
    expect(await exportedOwed(OWNERS[2].name, 2026, 'December')).toBeFalsy();
  });
});

// ── must-hold 5: a closed month ────────────────────────────────────────────────────────
describe('a month already closed (November)', () => {
  it('a November bill on BEFORE: its rows stay through a panel save of November, the owner row of November written', async () => {
    store();
    await record('before', 50, {}, NOV);
    expect(sharesOf('before', NOV)).toEqual(FIGURES.before);
    expect(ownerShareRows('before', NOV)).toEqual([['vacant', '3', 12.5, []]]);
    await panelSave(NOV);
    expect(sharesOf('before', NOV)).toEqual(FIGURES.before);
    expect(ownerShareRows('before', NOV)).toEqual([['vacant', '3', 12.5, []]]);
    expect(await ledgerOf('before', NOV)).toEqual([12.5]);
    expect(await statementOf('before', NOV)).toEqual([12.5]);
  });
});

// ── the daily owner writer: the transition ─────────────────────────────────────────────
describe('the daily owner writer appends the owner rows of such a month that holds the bill’s rows', () => {
  it('a December bill on an expense from January, in a building whose every expense starts later: written at its next run, once', async () => {
    const writer = await import('../jobs/ownerMonthsWriter.js');
    store({ expenses: [X.before] });
    // the month as the code before this order left it: the bill's rows, no owner row
    state.bills = [
      {
        _id: hex(0x7d0001),
        realmId: 'r1',
        buildingId: BUILDING,
        expenseId: id('before'),
        term: TERM,
        totalAmount: 50,
        chargedAmount: 50,
        status: 'pending'
      }
    ];
    state.building.units.forEach((u, i) =>
      u.monthlyCharges.push({
        term: TERM,
        amount: [20, 17.5, 12.5][i],
        inputAmount: 50,
        description: NAME[id('before')],
        expenseId: id('before')
      })
    );
    expect(ownerShareRows('before')).toEqual([]);
    const realBuilding = state.building;
    const reports = [];
    // the writer reads the building with `findOne` (a document) and the list with `find().lean()`
    await writer.writeMissingOwnerMonths({
      onBuilding: (r) => reports.push(r)
    });
    expect(state.building).toBe(realBuilding);
    expect(ownerShareRows('before')).toEqual([['vacant', '3', 12.5, []]]);
    expect(
      reports.flatMap((r) => r.rows).map((r) => [r.term, r.source, r.amount])
    ).toEqual([[TERM, 'vacant', 12.5]]);
    // a second run appends nothing
    reports.length = 0;
    await writer.writeMissingOwnerMonths({
      onBuilding: (r) => reports.push(r)
    });
    expect(reports.flatMap((r) => r.rows)).toEqual([]);
    expect(ownerShareRows('before')).toEqual([['vacant', '3', 12.5, []]]);
  });
});

// ── must-hold 6: random histories ──────────────────────────────────────────────────────
// Bills in and out of the dates, take-backs, panel saves of other rows, date changes of the
// expense, occupancy changes and owner payments. After each step: a unit row a recorded bill
// stands for was not removed except by its take-back; the owner's account equals «ΙΔΙΟΚΤΗΤΕΣ»
// for the month; no recorded owner payment is lost. Reproducible: a fixed seed.
describe('random histories on the real model', () => {
  const mulberry32 = (a) => () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const RUNS = 100;
  const STEPS = 14;
  const KEYS = ['before', 'after', 'control'];
  const DATES = [
    { startTerm: JAN },
    { startTerm: 2026090100, endTerm: NOV },
    { startTerm: 2026090100 },
    { startTerm: 2026090100, endTerm: TERM }
  ];
  it(`(${RUNS} histories)`, async () => {
    const seen = {
      kept: 0,
      takenBack: 0,
      compared: 0,
      payments: 0,
      outside: 0,
      typed: 0,
      notHeldOutside: 0
    };
    for (let run = 0; run < RUNS; run++) {
      const rnd = mulberry32(run + 7);
      const pick = (n) => Math.floor(rnd() * n);
      store();
      let reference = 0;
      // the expense-months recorded bills hold now (the model: common billHeldMonths)
      const heldNow = () =>
        new Set(
          KEYS.filter((k) =>
            BillHeld.billHeldMonths(state.bills, [lean()]).has(
              BillHeld.billHeldKey(BUILDING, id(k), TERM)
            )
          ).map(id)
        );
      const inForce = (k) =>
        OwnerStatement.isExpenseActiveForTermMonth(
          state.building.expenses.id(id(k)).toObject(),
          TERM
        );
      const payments = () =>
        state.building.ownerMonthlyExpenses
          .flatMap((o) =>
            (o.payments || []).map((p) => `${p.reference} ${p.amount}`)
          )
          .sort();
      for (let step = 0; step < STEPS; step++) {
        const op = pick(7);
        const key = KEYS[pick(KEYS.length)];
        const beforeRows = Object.fromEntries(
          KEYS.map((k) => [k, tenantRowsOf(k)])
        );
        const beforeHeld = heldNow();
        const paid = payments();
        let takenBack = null;
        if (op === 0) {
          await record(key, 10 + pick(90));
        } else if (op === 1) {
          const live = state.bills.filter((b) => Number(b.chargedAmount) > 0);
          if (!live.length) continue;
          const b = live[pick(live.length)];
          takenBack = b.expenseId;
          await billmanager
            .takeChargeBack('r1', b._id, pick(2) ? 'zero' : 'delete')
            .catch(() => {});
          seen.takenBack++;
        } else if (op === 2) {
          await panelSave();
        } else if (op === 6) {
          // the box of an expense in force typed over (the bill's figure no longer the month's)
          if (!inForce(key)) continue;
          await save({ expenses: [entry(id(key), 10 + pick(190))] });
          seen.typed++;
        } else if (op === 3) {
          Object.assign(
            state.building.expenses.id(id(key)),
            { endTerm: undefined },
            DATES[pick(DATES.length)]
          );
          continue;
        } else if (op === 4) {
          // occupancy: the empty flat Γ becomes its owner's home, or empty again
          const u = state.building.units[2];
          u.occupancyType =
            u.occupancyType === 'owner_occupied' ? 'vacant' : 'owner_occupied';
          continue;
        } else {
          const rows = state.building.ownerMonthlyExpenses.filter(
            (o) =>
              o.amount > 0 &&
              !o.paid &&
              ['vacant', 'owner-resident'].includes(o.source)
          );
          if (!rows.length) continue;
          const o = rows[pick(rows.length)];
          reference += 1;
          o.payments.push({
            date: new Date('2026-12-20T00:00:00Z'),
            amount: Math.max(1, Math.round(o.amount * rnd())),
            type: 'transfer',
            reference: `ΔΟΚΙΜΗ-${reference}`
          });
          ownermanager.recomputeOwnerExpensePaid(o);
          continue;
        }
        // a row a recorded bill stood for is still there, unless that bill was taken back
        // (or another bill of the same expense was recorded: its rows are then rewritten)
        for (const k of KEYS) {
          if (!beforeHeld.has(id(k)) || takenBack === id(k)) continue;
          if ((op === 0 || op === 6) && k === key) continue;
          expect({ run, step, k, rows: tenantRowsOf(k) }).toEqual({
            run,
            step,
            k,
            rows: beforeRows[k]
          });
          seen.kept++;
          const e = state.building.expenses.id(id(k));
          if (e.startTerm > TERM || (e.endTerm && e.endTerm < TERM))
            seen.outside++;
        }
        // his account equals «ΙΔΙΟΚΤΗΤΕΣ» for the month, expense by expense
        for (const k of KEYS) {
          const { owners } = await breakdownOf(k);
          const sum = (a) =>
            Math.round(a.reduce((s, v) => s + v, 0) * 100) / 100;
          const owedRows = state.building.ownerMonthlyExpenses
            .map(plain)
            .filter(
              (o) =>
                o.expenseId === id(k) &&
                o.term === TERM &&
                ['vacant', 'owner-resident'].includes(o.source) &&
                !(o.payments || []).length
            );
          if (
            owedRows.length !==
            state.building.ownerMonthlyExpenses.filter(
              (o) =>
                o.expenseId === id(k) &&
                o.term === TERM &&
                ['vacant', 'owner-resident'].includes(o.source)
            ).length
          )
            continue; // a settled remnant: compared by the payments below
          // an expense-month out of its dates that no recorded bill holds: nothing, as on nas
          const counted = inForce(k) || heldNow().has(id(k));
          if (!counted) seen.notHeldOutside++;
          expect({
            run,
            step,
            k,
            ledger: sum(await ledgerOf(k)),
            statement: sum(await statementOf(k))
          }).toEqual({
            run,
            step,
            k,
            ledger: counted ? sum(owners) : 0,
            statement: counted ? sum(owners) : 0
          });
          seen.compared++;
        }
        // no recorded owner payment lost (nor made up)
        expect({ run, step, payments: payments() }).toEqual({
          run,
          step,
          payments: paid
        });
        seen.payments += paid.length;
      }
    }
    expect(seen.kept).toBeGreaterThan(100);
    expect(seen.takenBack).toBeGreaterThan(30);
    expect(seen.compared).toBeGreaterThan(300);
    expect(seen.payments).toBeGreaterThan(30);
    expect(seen.outside).toBeGreaterThan(30);
    expect(seen.typed).toBeGreaterThan(30);
    expect(seen.notHeldOutside).toBeGreaterThan(20);
  }, 240000);
});
