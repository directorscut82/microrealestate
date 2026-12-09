/* eslint-env node, jest */
/**
 * CLK2 — the Rents list, the tenants and the properties read Greece's clock too.
 *
 * The api runs in UTC, the landlord lives in Greece: for the first two hours of a day (three
 * in summer) the server's day is yesterday, and on the 1st its month is last month. After
 * 52b3944c the overview, the dashboard and the building card read the organisation's clock, but
 * the Rents list counted the months not paid, a lease's last day, the default month, a missing
 * date's «today», the property's expense range, the expiring-leases window and the tenants'
 * overview by the server's. `lab twoclocks` found 98 places that differ between 00:30 and 10:00
 * of 01/01/2027 and 66–70 on 01/02/2027, all under rents/<y>/<m>, tenants/* and properties/*.
 *
 * Every read is driven through its real handler against mocked collections, with the clock
 * moved by jest's fake timers (Date only). The process is made a UTC one (`utcProcess`): the
 * host's own zone, which the gate leaves as it is, would otherwise make a read of the server's
 * LOCAL day agree with Greece's. Each answer is asserted at the moments of `DAYS` — 00:30 and 10:00
 * Athens (02:30 too on the summer day) — against the one value it has at 10:00; the last day of a
 * month (10:00 and 23:30), where the two clocks have always agreed, runs through the same cases:
 * nothing there moves.
 */
import { jest } from '@jest/globals';

// Only `Date` moves: promises, timers and next-ticks keep running.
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
const setClock = (iso) =>
  jest.useFakeTimers({ now: new Date(iso), doNotFake: ALL_BUT_DATE });

// The server's calendar is UTC: its local getters answer as the UTC ones do.
const LOCAL_GETTERS = [
  'FullYear',
  'Month',
  'Date',
  'Day',
  'Hours',
  'Minutes',
  'Seconds',
  'Milliseconds'
];
function utcProcess() {
  const proto = Date.prototype;
  const saved = LOCAL_GETTERS.map((g) => [g, proto[`get${g}`]]);
  const offset = proto.getTimezoneOffset;
  for (const g of LOCAL_GETTERS) proto[`get${g}`] = proto[`getUTC${g}`];
  proto.getTimezoneOffset = () => 0;
  return () => {
    for (const [g, fn] of saved) proto[`get${g}`] = fn;
    proto.getTimezoneOffset = offset;
  };
}

// ── dates, as the database stores them: a day is a UTC midnight ──────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const dayOf = (iso, plusDays = 0) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + plusDays * 86400000);
const dmy = (d) =>
  `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const hex = (n) => n.toString(16).padStart(4, '0');
// What a null or unparsable stored date prints, as it always did.
const INVALID = 'Invalid date';

// The Athens days under test: [the moments of the day, 00:30 first and 10:00 last].
// The first three are the days the clocks disagreed on; the last two are the last day of a
// month, where they never did (10:00 and 23:30 Athens).
const DAYS = [
  {
    label: '01/01/2027 (winter, UTC+2)',
    today: '2027-01-01',
    moments: ['2026-12-31T22:30:00Z', '2027-01-01T08:00:00Z']
  },
  {
    label: '01/02/2027 (winter, UTC+2)',
    today: '2027-02-01',
    moments: ['2027-01-31T22:30:00Z', '2027-02-01T08:00:00Z']
  },
  {
    label: '01/07/2027 (summer, UTC+3): 00:30, 02:30, 10:00',
    today: '2027-07-01',
    moments: [
      '2027-06-30T21:30:00Z',
      '2027-06-30T23:30:00Z',
      '2027-07-01T07:00:00Z'
    ]
  },
  {
    label: '31/01/2027, last day of a month (winter): 10:00, 23:30',
    today: '2027-01-31',
    moments: ['2027-01-31T08:00:00Z', '2027-01-31T21:30:00Z']
  },
  {
    label: '31/07/2027, last day of a month (summer): 10:00, 23:30',
    today: '2027-07-31',
    moments: ['2027-07-31T07:00:00Z', '2027-07-31T20:30:00Z']
  }
].map((d) => {
  const today = dayOf(d.today);
  const year = today.getUTCFullYear();
  const month = today.getUTCMonth() + 1;
  const monthAt = (delta) => {
    const m = new Date(Date.UTC(year, month - 1 + delta, 1));
    return { year: m.getUTCFullYear(), month: m.getUTCMonth() + 1 };
  };
  return {
    ...d,
    year,
    month,
    prev: monthAt(-1),
    next: monthAt(1),
    term: termOf(year, month),
    // the first day of the organisation's month, and the last day of the month before
    firstOfMonth: new Date(Date.UTC(year, month - 1, 1)),
    lastOfPrevMonth: new Date(Date.UTC(year, month - 1, 0)),
    at: (n) => dayOf(d.today, n)
  };
});

const REALM = { _id: 'aaaaaaaaaaaaaaaaaaaa0001', locale: 'el', currency: 'EUR' };
const tid = (n) => `aaaaaaaaaaaaaaaaaaaa${hex(n)}`;
const pid = (n) => `bbbbbbbbbbbbbbbbbbbb${hex(n)}`;
const BID = `cccccccccccccccccccc${hex(1)}`;

// ── the collections ─────────────────────────────────────────────────────────────────────
const clone = (v) =>
  v instanceof Date
    ? new Date(v)
    : Array.isArray(v)
      ? v.map(clone)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]))
        : v;
let db;
const query = (v) => {
  const p = Promise.resolve(v);
  p.lean = async () => v;
  p.select = () => query(v);
  p.sort = () => query(v);
  p.limit = () => query(v);
  p.skip = () => query(v);
  return p;
};

const M = {};
// The managers, loaded for an organisation whose zone is `zone` (the default when undefined).
async function load(zone) {
  if (zone === undefined) delete process.env.ORG_TIMEZONE;
  else process.env.ORG_TIMEZONE = zone;
  jest.resetModules();
  const real = await import('@microrealestate/common');
  jest.unstable_mockModule('@microrealestate/common', () => ({
    ...real,
    Collections: {
      ...(real.Collections || {}),
      Tenant: {
        find: () => query(clone(db.tenants)),
        findOne: () => query(null),
        // `_fetchTenants`: the whole realm, or the one tenant `$match` names
        aggregate: async (pipeline) => {
          const wanted = pipeline?.[0]?.$match?._id;
          return clone(db.tenants).filter(
            (t) => !wanted || String(t._id) === String(wanted.v)
          );
        },
        populate: async () => undefined
      },
      Building: {
        find: () => query(clone(db.buildings)),
        findOne: () => query(clone(db.buildings[0] ?? null))
      },
      Property: {
        find: () => query(clone(db.properties)),
        findOne: () => query(clone(db.properties[0] ?? null)),
        countDocuments: async () => db.properties.length
      },
      ObjectId: class {
        constructor(v) {
          this.v = v;
        }
      }
    },
    Service: {
      getInstance: () => ({
        envConfig: { getValues: () => ({ EMAILER_URL: 'http://emailer.test' }) }
      })
    }
  }));
  // The status of the e-mails of the month is asked of another service: nobody answers.
  jest.unstable_mockModule('axios', () => ({
    default: { get: async () => ({ data: [] }), post: async () => ({ data: {} }) }
  }));
  jest.unstable_mockModule('../jobs/noticeHelpers.js', () => ({
    notifyTelegram: async () => ({}),
    createNotice: async () => ({ created: true }),
    pushNotice: async () => ({ created: true })
  }));
  M.FD = await import('../managers/frontdata.js');
  M.rent = await import('../managers/rentmanager.js');
  M.occupant = await import('../managers/occupantmanager.js');
  M.property = await import('../managers/propertymanager.js');
}

let restoreProcess;
beforeAll(() => {
  restoreProcess = utcProcess();
});
afterAll(() => {
  jest.useRealTimers();
  restoreProcess();
  delete process.env.ORG_TIMEZONE;
});
beforeEach(() => {
  db = { tenants: [], buildings: [], properties: [] };
});
afterEach(() => {
  jest.useRealTimers();
});

// A handler's answer: the first thing it sent as JSON.
const answer = async (handler, req) => {
  const res = {
    json: jest.fn(),
    send: jest.fn(),
    header: jest.fn(),
    status: jest.fn(),
    sendStatus: jest.fn()
  };
  res.header.mockReturnValue(res);
  res.status.mockReturnValue(res);
  await handler({ realm: REALM, params: {}, query: {}, headers: {}, ...req }, res);
  return res.json.mock.calls[0][0];
};

/**
 * `read()` at each moment of `moments` — the moments of the day under test in `DAYS`, not every
 * hour of it: each answer is `expected`, which is what 10:00 says.
 */
async function atEveryHour(moments, read, expected) {
  for (const at of moments) {
    setClock(at);
    const got = await read();
    expect([at, got]).toEqual([at, expected]);
  }
}

// ── fixtures: synthetic people and units ─────────────────────────────────────────────────
const rentOf = ({ year, month }, { due = 500, paid = 0 } = {}) => ({
  term: termOf(year, month),
  month,
  year,
  total: {
    preTaxAmount: due,
    charges: 0,
    vat: 0,
    discount: 0,
    balance: 0,
    grandTotal: due,
    payment: paid
  },
  preTaxAmounts: [{ description: 'Rent', amount: due }],
  charges: [],
  discounts: [],
  debts: [],
  vats: [],
  payments: paid
    ? [{ date: `05/${pad(month)}/${year}`, type: 'cash', amount: paid, reference: '' }]
    : []
});
const tenantOf = (n, name, more = {}) => ({
  _id: tid(n),
  realmId: REALM._id,
  name,
  beginDate: dayOf('2025-01-01'),
  endDate: dayOf('2030-12-31'),
  properties: [{ propertyId: pid(n), rent: 500, expenses: [] }],
  rents: [],
  ...more
});

const one = (n) =>
  answer(M.occupant.one, { params: { id: tid(n) } });

describe.each(DAYS)('the organisation in Athens — $label', (d) => {
  beforeAll(async () => {
    await load();
  });

  // ── the Rents list (rentmanager.all → frontdata.toRentData) ───────────────────────────
  describe('the Rents list', () => {
    const ledger = () => [
      rentOf(d.prev, { paid: 500 }),
      rentOf({ year: d.year, month: d.month }, { paid: 0 }),
      rentOf(d.next)
    ];

    it('the month counts its months not paid and its status by Greece\'s month', async () => {
      db.tenants = [
        tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ', { rents: ledger() }),
        tenantOf(2, 'ΔΟΚΙΜΗ ΒΗΤΑ', {
          rents: [
            rentOf(d.prev, { paid: 500 }),
            rentOf({ year: d.year, month: d.month }, { paid: 200 })
          ]
        })
      ];
      await atEveryHour(
        d.moments,
        async () =>
          (
            await answer(M.rent.all, {
              params: { year: String(d.year), month: pad(d.month) }
            })
          ).rents.map((r) => [
            r.occupant.name,
            r.status,
            r.countMonthNotPaid,
            r.paymentStatus
          ]),
        [
          [
            'ΔΟΚΙΜΗ ΑΛΦΑ',
            'notpaid',
            1,
            [{ month: d.month, status: 'notpaid' }]
          ],
          [
            'ΔΟΚΙΜΗ ΒΗΤΑ',
            'partiallypaid',
            1,
            [{ month: d.month, status: 'partiallypaid' }]
          ]
        ]
      );
    });

    it('a month already gone counts the same at every hour (a control)', async () => {
      db.tenants = [tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ', { rents: [rentOf(d.prev)] })];
      await atEveryHour(
        d.moments,
        async () =>
          (
            await answer(M.rent.all, {
              params: { year: String(d.prev.year), month: pad(d.prev.month) }
            })
          ).rents.map((r) => [r.countMonthNotPaid, r.paymentStatus]),
        [[1, [{ month: d.prev.month, status: 'notpaid' }]]]
      );
    });

    it('opens on the month of the day: Greece\'s, at every hour of it', async () => {
      db.tenants = [
        tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ', { rents: ledger() }),
        tenantOf(2, 'ΔΟΚΙΜΗ ΒΗΤΑ', { rents: ledger() })
      ];
      await atEveryHour(
        d.moments,
        async () => {
          const r = await answer(M.rent.all, {});
          return [r.overview.countAll, r.rents.map((x) => x.term)];
        },
        [2, [d.term, d.term]]
      );
    });
  });

  // ── a tenant (occupantmanager.one → frontdata.toOccupantData) ─────────────────────────
  describe('a tenant', () => {
    const statusOf = async (n) => {
      const o = await one(n);
      return [o.name, o.status, o.terminated];
    };

    it('a lease whose last day is today is stopped, one that ends tomorrow is not — at every hour', async () => {
      db.tenants = [
        tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ', { endDate: d.at(0) }),
        tenantOf(2, 'ΔΟΚΙΜΗ ΒΗΤΑ', { endDate: d.at(1) }),
        tenantOf(3, 'ΔΟΚΙΜΗ ΓΑΜΑ', { terminationDate: d.at(0) }),
        tenantOf(4, 'ΔΟΚΙΜΗ ΔΕΛΤΑ', { endDate: d.at(-1) })
      ];
      for (const [n, expected] of [
        [1, ['ΔΟΚΙΜΗ ΑΛΦΑ', 'stopped', true]],
        [2, ['ΔΟΚΙΜΗ ΒΗΤΑ', 'inprogress', false]],
        [3, ['ΔΟΚΙΜΗ ΓΑΜΑ', 'stopped', true]],
        [4, ['ΔΟΚΙΜΗ ΔΕΛΤΑ', 'stopped', true]]
      ]) {
        await atEveryHour(d.moments, () => statusOf(n), expected);
      }
    });

    it('a lease that began today is in progress at every hour of the day', async () => {
      db.tenants = [tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ', { beginDate: d.at(0) })];
      await atEveryHour(d.moments, () => statusOf(1), [
        'ΔΟΚΙΜΗ ΑΛΦΑ',
        'inprogress',
        false
      ]);
    });

    it('a tenant with no begin or end date prints Greece\'s today', async () => {
      const bare = tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ');
      delete bare.beginDate;
      delete bare.endDate;
      db.tenants = [bare];
      await atEveryHour(
        d.moments,
        async () => {
          const o = await one(1);
          return [o.beginDate, o.endDate];
        },
        [dmy(d.at(0)), dmy(d.at(0))]
      );
    });

    it('a begin or end date that is null or unparsable stays an invalid date; only an absent one is today', async () => {
      const absent = tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ');
      delete absent.beginDate;
      delete absent.endDate;
      db.tenants = [
        absent,
        tenantOf(2, 'ΔΟΚΙΜΗ ΒΗΤΑ', { beginDate: null, endDate: null }),
        tenantOf(3, 'ΔΟΚΙΜΗ ΓΑΜΑ', { beginDate: '2027-13-45', endDate: '2027-13-45' })
      ];
      await atEveryHour(
        d.moments,
        async () => {
          const printed = [];
          for (const n of [1, 2, 3]) {
            const o = await one(n);
            printed.push([o.beginDate, o.endDate]);
          }
          return printed;
        },
        [
          [dmy(d.at(0)), dmy(d.at(0))],
          [INVALID, INVALID],
          [INVALID, INVALID]
        ]
      );
    });

    it('the sum of the recurring expenses is that of Greece\'s month: one that starts this month counts, one that ended last month does not', async () => {
      db.tenants = [
        tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ', {
          properties: [
            {
              propertyId: { _id: pid(1), type: 'apartment', surface: 50, price: 400 },
              rent: 400,
              entryDate: dayOf('2025-01-01'),
              exitDate: dayOf('2030-12-31'),
              expenses: [
                { title: 'ΔΟΚΙΜΗ ΕΞΟΔΟ ΑΛΦΑ', amount: 30, beginDate: d.firstOfMonth },
                { title: 'ΔΟΚΙΜΗ ΕΞΟΔΟ ΒΗΤΑ', amount: 7, endDate: d.lastOfPrevMonth }
              ]
            }
          ]
        })
      ];
      await atEveryHour(
        d.moments,
        async () => {
          const o = await one(1);
          return [o.rental, o.expenses];
        },
        [400, 30]
      );
    });
  });

  // ── the tenants list (occupantmanager.all, .overview) ─────────────────────────────────
  describe('the tenants', () => {
    it('the expiring-leases window runs from Greece\'s today to the end of its last day', async () => {
      db.tenants = [
        tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ', { endDate: d.at(0) }),
        tenantOf(2, 'ΔΟΚΙΜΗ ΒΗΤΑ', { endDate: d.at(30) }),
        tenantOf(3, 'ΔΟΚΙΜΗ ΓΑΜΑ', { endDate: d.at(31) }),
        tenantOf(4, 'ΔΟΚΙΜΗ ΔΕΛΤΑ', { endDate: d.at(-1) }),
        tenantOf(5, 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ', { endDate: d.at(5), archived: true }),
        tenantOf(6, 'ΔΟΚΙΜΗ ΖΗΤΑ', { endDate: d.at(5), terminationDate: d.at(2) })
      ];
      await atEveryHour(
        d.moments,
        async () =>
          (
            await answer(M.occupant.all, { query: { expiringWithin: '30' } })
          ).map((t) => t.name),
        ['ΔΟΚΙΜΗ ΑΛΦΑ', 'ΔΟΚΙΜΗ ΒΗΤΑ']
      );
    });

    it('the overview counts a lease that ends today as inactive and one that ends tomorrow as active, by Greece\'s day', async () => {
      db.tenants = [
        tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ', { endDate: d.at(0) }),
        tenantOf(2, 'ΔΟΚΙΜΗ ΒΗΤΑ', { endDate: d.at(1) }),
        tenantOf(3, 'ΔΟΚΙΜΗ ΓΑΜΑ', { endDate: d.at(-1) }),
        tenantOf(4, 'ΔΟΚΙΜΗ ΔΕΛΤΑ', { endDate: d.at(400) }),
        tenantOf(5, 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ', { beginDate: d.at(0), endDate: d.at(365) })
      ];
      await atEveryHour(
        d.moments,
        () => answer(M.occupant.overview, {}),
        { countAll: 5, countActive: 3, countInactive: 2 }
      );
    });

    it('a document that expires today is expired at every hour of the day', async () => {
      db.tenants = [
        tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ', {
          filesToUpload: [
            { name: 'ΕΓΓΡΑΦΟ ΑΛΦΑ', required: true, documents: [{ expiryDate: d.at(0) }] },
            { name: 'ΕΓΓΡΑΦΟ ΒΗΤΑ', required: true, documents: [{ expiryDate: d.at(1) }] },
            { name: 'ΕΓΓΡΑΦΟ ΓΑΜΑ', required: true, documents: [{ expiryDate: d.at(-1) }] }
          ]
        })
      ];
      await atEveryHour(
        d.moments,
        async () =>
          (await answer(M.occupant.all, {}))[0].filesToUpload.map((f) => [
            f.name,
            f.missing
          ]),
        [
          ['ΕΓΓΡΑΦΟ ΑΛΦΑ', true],
          ['ΕΓΓΡΑΦΟ ΒΗΤΑ', false],
          ['ΕΓΓΡΑΦΟ ΓΑΜΑ', true]
        ]
      );
    });
  });

  // ── the properties (propertymanager.all → frontdata.toProperty, getExpenses) ──────────
  describe('the properties', () => {
    const propertyOf = (n, name) => ({
      _id: pid(n),
      realmId: REALM._id,
      name,
      type: 'apartment',
      surface: 50,
      price: 400
    });
    const shown = (p) => ({
      name: p.name,
      status: p.status,
      available: p.available,
      beginDate: p.beginDate,
      endDate: p.endDate,
      lastBusyDay: p.lastBusyDay,
      occupancyHistory: p.occupancyHistory.map(({ beginDate, endDate }) => ({
        beginDate,
        endDate
      }))
    });

    it('a property is busy until the end of its tenant\'s last day, and a missing date is Greece\'s today', async () => {
      db.properties = [
        propertyOf(1, 'ΔΟΚΙΜΗ ΑΚΙΝΗΤΟ ΑΛΦΑ'),
        propertyOf(2, 'ΔΟΚΙΜΗ ΑΚΙΝΗΤΟ ΒΗΤΑ'),
        propertyOf(3, 'ΔΟΚΙΜΗ ΑΚΙΝΗΤΟ ΓΑΜΑ'),
        propertyOf(4, 'ΔΟΚΙΜΗ ΑΚΙΝΗΤΟ ΔΕΛΤΑ')
      ];
      const noBegin = tenantOf(3, 'ΔΟΚΙΜΗ ΓΑΜΑ', { endDate: d.at(20) });
      delete noBegin.beginDate;
      db.tenants = [
        tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ', { endDate: d.at(0) }),
        tenantOf(2, 'ΔΟΚΙΜΗ ΒΗΤΑ', { endDate: d.at(-1) }),
        noBegin
      ];
      const history = (begin, end) => [
        { beginDate: dmy(begin), endDate: dmy(end) }
      ];
      await atEveryHour(
        d.moments,
        async () => (await answer(M.property.all, {})).map(shown),
        [
          {
            name: 'ΔΟΚΙΜΗ ΑΚΙΝΗΤΟ ΑΛΦΑ',
            status: 'occupied',
            available: false,
            beginDate: dmy(d.at(0)),
            endDate: dmy(d.at(0)),
            lastBusyDay: dmy(d.at(0)),
            occupancyHistory: history(dayOf('2025-01-01'), d.at(0))
          },
          {
            name: 'ΔΟΚΙΜΗ ΑΚΙΝΗΤΟ ΒΗΤΑ',
            status: 'vacant',
            available: true,
            beginDate: dmy(d.at(0)),
            endDate: dmy(d.at(0)),
            lastBusyDay: dmy(d.at(-1)),
            occupancyHistory: history(dayOf('2025-01-01'), d.at(-1))
          },
          {
            name: 'ΔΟΚΙΜΗ ΑΚΙΝΗΤΟ ΓΑΜΑ',
            status: 'occupied',
            available: false,
            beginDate: dmy(d.at(0)),
            endDate: dmy(d.at(0)),
            lastBusyDay: dmy(d.at(20)),
            occupancyHistory: history(d.at(0), d.at(20))
          },
          {
            name: 'ΔΟΚΙΜΗ ΑΚΙΝΗΤΟ ΔΕΛΤΑ',
            status: 'vacant',
            available: true,
            beginDate: '',
            endDate: '',
            lastBusyDay: '',
            occupancyHistory: []
          }
        ]
      );
    });

    it('an occupant\'s date that is absent is Greece\'s today; one that is null or unparsable stays an invalid date', async () => {
      db.properties = [
        propertyOf(1, 'ΔΟΚΙΜΗ ΑΚΙΝΗΤΟ ΑΛΦΑ'),
        propertyOf(2, 'ΔΟΚΙΜΗ ΑΚΙΝΗΤΟ ΒΗΤΑ'),
        propertyOf(3, 'ΔΟΚΙΜΗ ΑΚΙΝΗΤΟ ΓΑΜΑ')
      ];
      const absent = tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ');
      delete absent.beginDate;
      delete absent.endDate;
      const dates = (value) => ({
        beginDate: value,
        endDate: value,
        entryDate: value,
        exitDate: value
      });
      db.tenants = [
        absent,
        tenantOf(2, 'ΔΟΚΙΜΗ ΒΗΤΑ', dates(null)),
        tenantOf(3, 'ΔΟΚΙΜΗ ΓΑΜΑ', dates('2027-13-45'))
      ];
      const datesOf = (p) => ({
        beginDate: p.beginDate,
        endDate: p.endDate,
        lastBusyDay: p.lastBusyDay,
        occupancyHistory: p.occupancyHistory.map(({ beginDate, endDate }) => ({
          beginDate,
          endDate
        }))
      });
      const today = dmy(d.at(0));
      const invalid = {
        beginDate: INVALID,
        endDate: INVALID,
        lastBusyDay: INVALID,
        occupancyHistory: [{ beginDate: INVALID, endDate: INVALID }]
      };
      await atEveryHour(
        d.moments,
        async () => (await answer(M.property.all, {})).map(datesOf),
        [
          {
            beginDate: today,
            endDate: today,
            lastBusyDay: today,
            occupancyHistory: [{ beginDate: today, endDate: today }]
          },
          invalid,
          invalid
        ]
      );
    });

    it('the expense panel covers the thirteen months up to Greece\'s month, and its current month is that one', async () => {
      db.properties = [propertyOf(1, 'ΔΟΚΙΜΗ ΑΚΙΝΗΤΟ ΑΛΦΑ')];
      db.buildings = [
        {
          _id: BID,
          realmId: REALM._id,
          name: 'ΚΤΙΡΙΟ ΑΛΦΑ',
          expenses: [
            {
              _id: `eeeeeeeeeeeeeeeeeeee${hex(1)}`,
              name: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
              type: 'other',
              isVariable: false,
              isRecurring: true,
              allocationMethod: 'equal',
              startTerm: d.term,
              trackOwnerExpense: true,
              amount: 100
            }
          ],
          repairs: [],
          ownerMonthlyExpenses: [],
          units: [
            {
              _id: `dddddddddddddddddddd${hex(1)}`,
              propertyId: pid(1),
              isManaged: true,
              monthlyCharges: [],
              owners: [{ name: 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ', percentage: 100 }]
            }
          ]
        }
      ];
      await atEveryHour(
        d.moments,
        async () => {
          const r = await answer(M.property.getExpenses, {
            params: { id: pid(1) }
          });
          return [
            r.fromTerm,
            r.toTerm,
            r.currentTerm,
            r.currentMonth.lines.map((l) => l.amount),
            r.lifetime.byYear
          ];
        },
        [
          termOf(d.year - 1, d.month),
          d.term,
          d.term,
          [100],
          { [String(d.year)]: 100 }
        ]
      );
    });
  });
});

// An organisation whose zone is UTC has one clock: the server's. Nothing changes there.
describe('the organisation in UTC (ORG_TIMEZONE=UTC)', () => {
  beforeAll(async () => {
    await load('UTC');
  });

  it('22:30 UTC on 31/01/2027 is still January, for every read', async () => {
    setClock('2027-01-31T22:30:00Z');
    db.tenants = [
      tenantOf(1, 'ΔΟΚΙΜΗ ΑΛΦΑ', {
        endDate: dayOf('2027-02-01'),
        rents: [rentOf({ year: 2027, month: 1 }), rentOf({ year: 2027, month: 2 })]
      })
    ];
    const list = await answer(M.rent.all, {});
    expect(list.rents.map((r) => r.term)).toEqual([2027010100]);
    expect(list.rents[0].countMonthNotPaid).toBe(1);
    // its lease ends tomorrow, here too
    expect((await one(1)).status).toBe('inprogress');
    setClock('2027-02-01T00:30:00Z');
    expect((await one(1)).status).toBe('stopped');
    expect(
      (await answer(M.rent.all, {})).rents.map((r) => r.term)
    ).toEqual([2027020100]);
  });
});
