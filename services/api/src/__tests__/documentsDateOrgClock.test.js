/* eslint-env node, jest */
/**
 * DOCD — the date printed on a document is the organisation's day.
 *
 * The PDF service runs in UTC and the landlord lives in Greece: a statement, a rent call, a
 * reminder or a receipt generated in the first two hours of a day (three in summer) was dated
 * the day before — «31 Ιανουαρίου» at 00:30 on 1 February, «1 Φεβρουαρίου» at 10:00. Six reads
 * of «today» decide what a document prints, or which period it is about:
 *   data/owner_statement  the statement's date            data/rentcall            the rent call's date
 *   data/rentcall_reminder   the reminder's date          data/rentcall_last_reminder  the same
 *   data/invoice          the receipt's date              routes/documents.ts      «today» of a letter
 * (the last one fills {{current.date}} … of a text document when it is created).
 *
 * The PDF service has no suite of its own: the real data builders are driven here with the
 * collections replaced (as ownerStatementPreviousBalance.test.js does) and the router's
 * `POST /` handler is called with a fake request. The process is made a UTC one: the server's
 * `Date` answers in UTC whatever the zone of the host that runs the gate — its clock moved to
 * the instant under test, its «local» getters, setters and constructors reading UTC. A term
 * («2027020100») is parsed as a LOCAL date by the builders, so the constructor has to move too:
 * the getters alone, which is enough where a read only takes the UTC fields, would shift it.
 *
 * Every read is asserted at the moments of `DAYS` (00:30, and 02:30 on the summer day, against
 * 10:00 Athens) to give the answer it has at 10:00; at 10:00 it is the day itself. The last
 * day of a month (10:00 and 23:30 Athens), where the two clocks have always agreed, runs
 * through the same cases: nothing there moves. ORG_TIMEZONE=UTC gives the UTC day.
 */
import { jest } from '@jest/globals';

// ── the server: a UTC process whose clock we set ───────────────────────────────────────────
const RealDate = Date;
let NOW = RealDate.now();
class ServerDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(NOW);
    // a date made of fields is made in the zone of the process: UTC
    else if (args.length > 1) super(RealDate.UTC(...args));
    else super(...args);
  }
  static now() {
    return NOW;
  }
  static [Symbol.hasInstance](value) {
    return value instanceof RealDate;
  }
}
// Mongoose maps a schema's types by the NAME of the function
Object.defineProperty(ServerDate, 'name', { value: 'Date' });
const FIELDS = [
  'FullYear',
  'Month',
  'Date',
  'Day',
  'Hours',
  'Minutes',
  'Seconds',
  'Milliseconds'
];
function utcServer() {
  const proto = RealDate.prototype;
  const saved = [];
  for (const f of FIELDS) {
    saved.push([`get${f}`, proto[`get${f}`]]);
    proto[`get${f}`] = proto[`getUTC${f}`];
    if (proto[`set${f}`] && f !== 'Day') {
      saved.push([`set${f}`, proto[`set${f}`]]);
      proto[`set${f}`] = proto[`setUTC${f}`];
    }
  }
  saved.push(['getTimezoneOffset', proto.getTimezoneOffset]);
  proto.getTimezoneOffset = () => 0;
  globalThis.Date = ServerDate;
  return () => {
    globalThis.Date = RealDate;
    for (const [name, fn] of saved) proto[name] = fn;
  };
}
const at = async (iso, read) => {
  NOW = RealDate.parse(iso);
  return read();
};

// ── the days under test ───────────────────────────────────────────────────────────────────
// `moments` are UTC instants: the early ones are 00:30 (and 02:30 in summer) Athens, the last
// is 10:00 Athens (or 23:30 on the last day of a month). `cur` is the term of the month the
// Athens day is in, `prev` the one before. `printed` is what each document prints at the last
// moment — the day itself, but the rent call keeps its due date once that has passed, and a
// reminder moves a Sunday back to the Friday. `utc` is what it prints at each early moment when
// the organisation is on UTC, the server's own day.
const TODAY = (dmy, rest = {}) => ({
  statement: dmy,
  rentcall: dmy,
  reminder: dmy,
  lastReminder: dmy,
  invoice: dmy,
  ...rest
});
const DAYS = [
  {
    label: '01/01/2027 (winter, UTC+2)',
    moments: ['2026-12-31T22:30:00Z', '2027-01-01T08:00:00Z'],
    cur: 2027010100,
    prev: 2026120100,
    printed: TODAY('01/01/2027'),
    utc: [TODAY('31/12/2026')]
  },
  {
    label: '01/02/2027 (winter, UTC+2)',
    moments: ['2027-01-31T22:30:00Z', '2027-02-01T08:00:00Z'],
    cur: 2027020100,
    prev: 2027010100,
    printed: TODAY('01/02/2027'),
    // 31/01/2027 is a Sunday
    utc: [
      TODAY('31/01/2027', {
        reminder: '29/01/2027',
        lastReminder: '29/01/2027'
      })
    ]
  },
  {
    label: '01/07/2027 (summer, UTC+3)',
    moments: [
      '2027-06-30T21:30:00Z',
      '2027-06-30T23:30:00Z',
      '2027-07-01T07:00:00Z'
    ],
    cur: 2027070100,
    prev: 2027060100,
    printed: TODAY('01/07/2027'),
    utc: [TODAY('30/06/2027'), TODAY('30/06/2027')]
  },
  {
    // the two clocks have always agreed here: 10:00 and 23:30 Athens are the same UTC day
    label: '31/01/2027 (last day of a month, a Sunday)',
    moments: ['2027-01-31T08:00:00Z', '2027-01-31T21:30:00Z'],
    cur: 2027010100,
    prev: 2026120100,
    printed: TODAY('31/01/2027', {
      rentcall: '11/01/2027',
      reminder: '29/01/2027',
      lastReminder: '29/01/2027'
    })
  },
  {
    label: '30/06/2027 (last day of a month)',
    moments: ['2027-06-30T07:00:00Z', '2027-06-30T20:30:00Z'],
    cur: 2027060100,
    prev: 2027050100,
    printed: TODAY('30/06/2027', { rentcall: '11/06/2027' })
  }
];

// ── the organisation: one tenant (rents by months), one owner, one letter template ─────────
const REALM_ID = 'aaaaaaaaaaaaaaaaaaaa0001';
const TENANT_ID = 'bbbbbbbbbbbbbbbbbbbb0001';
const LEASE_ID = 'cccccccccccccccccccc0001';
const TEMPLATE_ID = 'dddddddddddddddddddd0001';
const OWNER = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000011', percentage: 100 };
const TERMS = [
  2026120100, 2027010100, 2027020100, 2027050100, 2027060100, 2027070100
];

const realm = () => ({
  _id: REALM_ID,
  name: 'ΔΟΚΙΜΗ ΟΡΓΑΝΙΣΜΟΣ',
  isCompany: false,
  locale: 'el',
  currency: 'EUR',
  contacts: [{ name: 'ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ', phone1: '6900000000', email: '' }],
  addresses: []
});
const rent = (term) => ({
  term,
  month: Math.floor(term / 10000) % 100,
  year: Math.floor(term / 1000000),
  preTaxAmounts: [],
  charges: [],
  discounts: [],
  debts: [],
  vats: [],
  payments: [],
  description: '',
  buildingCharges: [],
  total: {
    balance: 0,
    preTaxAmount: 500,
    charges: 0,
    discount: 0,
    vat: 0,
    grandTotal: 500,
    payment: 0,
    debts: 0
  }
});
const tenantDoc = () => ({
  _id: TENANT_ID,
  name: 'ΔΟΚΙΜΗ ΕΝΟΙΚΙΑΣΤΗΣ',
  isCompany: false,
  reference: 'T0001',
  contacts: [],
  properties: [],
  beginDate: new Date('2026-01-01T00:00:00Z'),
  endDate: new Date('2027-12-31T00:00:00Z'),
  leaseId: { _id: LEASE_ID, name: 'ΔΟΚΙΜΗ', timeRange: 'months' },
  realmId: realm(),
  rents: TERMS.map(rent)
});
const buildingDoc = () => ({
  _id: 'b1',
  realmId: REALM_ID,
  name: 'ΚΤΙΡΙΟ ΑΛΦΑ',
  units: [
    {
      _id: 'u1',
      propertyId: 'p1',
      atakNumber: 'AK1',
      floor: 1,
      owners: [OWNER]
    }
  ],
  expenses: [],
  repairs: [],
  ownerMonthlyExpenses: TERMS.map((term, i) => ({
    _id: `ome${String(i).padStart(6, '0')}`,
    expenseId: 'e1',
    source: 'owner-fixed',
    propertyId: 'p1',
    term,
    amount: 100,
    payments: [],
    paid: false
  }))
});
const LETTER =
  'D={{current.date}} d={{current.day}} m={{current.month}} y={{current.year}}';
const template = () => ({
  _id: TEMPLATE_ID,
  type: 'text',
  name: 'ΔΟΚΙΜΗ ΠΡΟΤΥΠΟ',
  contents: {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: LETTER }] }]
  }
});

// ── loading the code on the organisation's zone ───────────────────────────────────────────
const M = {};
let created;
let restoreServer;
async function load(zone) {
  if (zone === undefined) delete process.env.ORG_TIMEZONE;
  else process.env.ORG_TIMEZONE = zone;
  jest.resetModules();
  const { Collections, Service, OwnerStatement } = await import(
    '@microrealestate/common'
  );
  Collections.Tenant.findOne = (filter) => {
    // getRentsData chains populate() and awaits; the letter's values chain populate().lean()
    const query = {
      populate: () => query,
      lean: async () => ({ ...tenantDoc(), leaseId: LEASE_ID }),
      then: (resolve, reject) =>
        Promise.resolve(tenantDoc()).then(resolve, reject)
    };
    query.filter = filter;
    return query;
  };
  Collections.Tenant.find = () => ({ lean: async () => [] });
  Collections.Tenant.exists = async () => true;
  Collections.Lease.exists = async () => true;
  Collections.Lease.findOne = () => ({
    lean: async () => ({
      _id: LEASE_ID,
      name: 'ΔΟΚΙΜΗ',
      numberOfTerms: 12,
      timeRange: 'months'
    })
  });
  Collections.Template.findOne = () => ({ lean: async () => template() });
  Collections.Building.find = () => ({ lean: async () => [buildingDoc()] });
  Collections.Building.findOne = () => ({ lean: async () => null });
  Collections.Realm.findById = () => ({ lean: async () => realm() });
  Collections.Document.create = async (doc) => {
    created = doc;
    return { ...doc, _id: 'ffffffffffffffffffff0001' };
  };
  Service.getInstance = () => ({
    envConfig: {
      getValues: () => ({
        TEMPLATES_DIRECTORY: '/tmp/templates',
        UPLOADS_DIRECTORY: '/tmp/uploads'
      })
    }
  });
  // the router pulls in the renderer (puppeteer) and the object store: neither is under test
  jest.unstable_mockModule('../../../pdfgenerator/src/pdf.ts', () => ({}));
  jest.unstable_mockModule('../../../pdfgenerator/src/utils/s3.ts', () => ({}));

  M.ownerKey = OwnerStatement.ownerKeyOf(OWNER);
  M.statement = await import(
    '../../../pdfgenerator/data/owner_statement/index.js'
  );
  M.rentcall = await import('../../../pdfgenerator/data/rentcall/index.js');
  M.reminder = await import(
    '../../../pdfgenerator/data/rentcall_reminder/index.js'
  );
  M.lastReminder = await import(
    '../../../pdfgenerator/data/rentcall_last_reminder/index.js'
  );
  M.invoice = await import('../../../pdfgenerator/data/invoice/index.js');
  const documents = await import(
    '../../../pdfgenerator/src/routes/documents.ts'
  );
  M.documentsRouter = documents.default();
}

beforeAll(() => {
  restoreServer = utcServer();
});
afterAll(() => {
  restoreServer();
  delete process.env.ORG_TIMEZONE;
});

// ── what each read prints ─────────────────────────────────────────────────────────────────
const params = (term) => ({
  id: TENANT_ID,
  term: String(term),
  realmId: REALM_ID
});
// the dates a tenant document prints, one per rent of the term asked for
const datesOf = (data) => data.tenant.rents.map((r) => r.documentDate);

const READS = [
  {
    key: 'statement',
    name: 'the owner statement (data/owner_statement)',
    // one page per month of the owner, all dated alike; not «of» a term
    run: async () => [
      ...new Set(
        datesOf(
          await M.statement.get({
            ownerKey: M.ownerKey,
            term: '',
            realmId: REALM_ID
          })
        )
      )
    ],
    byTerm: false
  },
  {
    key: 'rentcall',
    name: 'the rent call (data/rentcall)',
    run: async (term) => datesOf(await M.rentcall.get(params(term))),
    byTerm: true
  },
  {
    key: 'reminder',
    name: 'the reminder (data/rentcall_reminder)',
    run: async (term) => datesOf(await M.reminder.get(params(term))),
    byTerm: true
  },
  {
    key: 'lastReminder',
    name: 'the last reminder (data/rentcall_last_reminder)',
    run: async (term) => datesOf(await M.lastReminder.get(params(term))),
    byTerm: true
  },
  {
    key: 'invoice',
    name: 'the receipt (data/invoice)',
    run: async (term) => datesOf(await M.invoice.get(params(term))),
    byTerm: true
  }
];

// What the six reads answer at one instant: the month's own term and the month before.
const answersAt = async (iso, day, read) =>
  at(iso, async () => ({
    cur: await read.run(day.cur),
    prev: read.byTerm ? await read.run(day.prev) : undefined
  }));

// The letter: POST / on the router, the way the landlord's «create a document» calls it.
async function letterAt(iso) {
  const layer = M.documentsRouter.stack.find(
    (l) => l.route && l.route.path === '/' && l.route.methods.post
  );
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;
  created = undefined;
  const res = {
    status: () => res,
    json: () => res
  };
  await at(iso, () =>
    handler(
      {
        realm: realm(),
        body: {
          tenantId: TENANT_ID,
          leaseId: LEASE_ID,
          templateId: TEMPLATE_ID
        }
      },
      res,
      (error) => {
        throw error;
      }
    )
  );
  return created.contents.content[0].content[0].text;
}
const letterOf = (dmy) => {
  const [d, m, y] = dmy.split('/').map(Number);
  const month = [
    'Ιανουαρίου',
    'Φεβρουαρίου',
    'Μαρτίου',
    'Απριλίου',
    'Μαΐου',
    'Ιουνίου',
    'Ιουλίου',
    'Αυγούστου',
    'Σεπτεμβρίου',
    'Οκτωβρίου',
    'Νοεμβρίου',
    'Δεκεμβρίου'
  ][m - 1];
  // {{current.month}} alone is the month's name as moment prints it on its own (nominative)
  const alone = [
    'Ιανουάριος',
    'Φεβρουάριος',
    'Μάρτιος',
    'Απρίλιος',
    'Μάιος',
    'Ιούνιος',
    'Ιούλιος',
    'Αύγουστος',
    'Σεπτέμβριος',
    'Οκτώβριος',
    'Νοέμβριος',
    'Δεκέμβριος'
  ][m - 1];
  return `D=${d} ${month} ${y} d=${d} m=${alone} y=${y}`;
};

describe('the organisation in Athens (ORG_TIMEZONE unset)', () => {
  beforeAll(() => load(undefined));

  describe.each(DAYS)('on $label', (day) => {
    const last = day.moments.length - 1;

    test.each(READS)('$name prints the day of Greece', async (read) => {
      const reference = await answersAt(day.moments[last], day, read);
      // at the last moment of the day the date printed is the day itself …
      expect(reference.cur).toEqual([day.printed[read.key]]);
      // … and at 00:30 (02:30) the very same, for the month's term and for the one before
      for (const iso of day.moments.slice(0, last)) {
        expect(await answersAt(iso, day, read)).toEqual(reference);
      }
    });

    test('the letter of a template (routes/documents.ts) is dated the day of Greece', async () => {
      const reference = await letterAt(day.moments[last]);
      expect(reference).toBe(letterOf(day.printed.statement));
      for (const iso of day.moments.slice(0, last)) {
        expect(await letterAt(iso)).toBe(reference);
      }
    });
  });
});

describe('the organisation in UTC (ORG_TIMEZONE=UTC)', () => {
  beforeAll(() => load('UTC'));

  describe.each(DAYS.filter((d) => d.utc))('on $label', (day) => {
    test.each(READS)('$name prints the UTC day', async (read) => {
      for (const [i, printed] of day.utc.entries()) {
        const answer = await answersAt(day.moments[i], day, read);
        expect(answer.cur).toEqual([printed[read.key]]);
      }
    });

    test('the letter is dated the UTC day', async () => {
      for (const [i, printed] of day.utc.entries()) {
        expect(await letterAt(day.moments[i])).toBe(
          letterOf(printed.statement)
        );
      }
    });
  });
});
