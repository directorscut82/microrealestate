/* eslint-env node, jest */
/**
 * L1B-INCOME: a credit line on a rent (a negative building line: a building's bill fell after the
 * month it was for had closed) lowers what passes through, never the rent income; what the month's
 * expense lines cannot absorb (the excess) is pass-through handed back: «Κοινόχρηστα ενοικιαστών»
 * may read below 0 (the landlord's decision of 30/12/2026). Before this, incomeparts.ts left a
 * negative line out of every lane: 300 + «Κοινόχρηστο Ρεύμα» 20 − 16 read pass-through 20 and income
 * 284 in every reader (the dashboard bars and tile, «Επισκόπηση», the owners, the building card).
 *
 * ONE table of cases (fixtures/refundIncome.cases.json, read by the landlord's
 * refundInIncomeFigures.test.jsx for the card's line): each case is a short history through the real
 * engine, the real save path and a building recompute (fixtures/refundIncomeCases.js), read by the
 * real readers on stand-in collections that answer the managers' own projections.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  at,
  db,
  M,
  readers,
  res,
  setup
} from './fixtures/refundIncomeHarness.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { cases: CASES } = JSON.parse(
  fs.readFileSync(path.join(HERE, 'fixtures/refundIncome.cases.json'), 'utf8')
);
let C;
beforeAll(async () => {
  await setup();
  C = await import('./fixtures/refundIncomeCases.js');
});

// every figure of one case, as the readers answer it
async function figuresOf(name) {
  at('2026-12-15T10:00:00Z');
  const r = (await C.CASES[name]()) || {};
  const term = r.term || C.DEC;
  if (r.now) at(r.now);
  const nowTerm = Number(
    r.now ? `${r.now.slice(0, 4)}${r.now.slice(5, 7)}0100` : 2026120100
  );
  const f = await readers(term, nowTerm);
  return {
    ip: {
      bill: f.ip.bill,
      billedPassThrough: f.ip.billedPT,
      cashPassThrough: f.ip.cashPT,
      duePassThrough: f.ip.duePT,
      leftPassThrough: f.ip.leftPT,
      owedPassThrough: f.ip.owedPT,
      leftRent: f.ip.leftRent
    },
    chart:
      f.chart.incomeBilled === undefined
        ? null
        : {
            incomeBilled: f.chart.incomeBilled,
            incomeSettled: f.chart.incomeSettled,
            incomeLeft: f.chart.incomeLeft
          },
    overview: {
      income: f.overview.income,
      incomeOwed: f.overview.incomeOwed,
      passThroughReceived: f.overview.ptReceived,
      ofYearPassThroughSettled: f.overview.ofYearPtSettled,
      ofYearPassThroughLeft: f.overview.ofYearPtLeft,
      ownerIncome: f.overview.ownerIncome
    },
    tile: f.yearRevenue,
    card: {
      settled: f.card.yearSettled,
      left: f.card.yearLeft,
      passThrough: { settled: f.card.yearPtSettled, left: f.card.yearPtLeft }
    }
  };
}
const read = {};
// the main branch's reading of the reviewer's twin of that ledger (fixtures/twinIndependent.js):
// received 330, due 70; billed and settled 600, because the main branch reads the parts of the FIRST
// row of a term for every row of it (its own way, kept); and here the 30 handed back
const TWO_ROWS = [330, 70, 600, 600, 0, 30];
const figures = async (name) =>
  (read[name] = read[name] || (await figuresOf(name)));
const expected = (c) => ({
  ip: c.ip,
  chart: c.chart,
  overview: c.overview,
  tile: c.tile,
  card: c.card
});

describe('the table of cases, through the save path and every reader', () => {
  it.each(CASES.map((c) => [c.name, c]))(
    'case figures: %s',
    async (name, c) => {
      expect(await figures(name)).toEqual(expected(c));
    }
  );
});

describe('the rule, on the cases', () => {
  const byName = (prefix) => CASES.find((c) => c.name.startsWith(prefix));
  it('rule figures: a credit the expense line absorbs reads exactly as its twin with the expense lowered', async () => {
    // A1: 300 + 20 − 16, 304 paid; Z2: the expense lowered from 20 to 4, 304 paid
    const twin = (f) => ({ ...f, chart: f.chart });
    expect(twin(await figures(byName('A1').name))).toEqual(
      twin(await figures(byName('Z2').name))
    );
    // J2: 312 paid, then −16; Z3: 312 paid, then the expense lowered to 4
    expect(await figures(byName('J2').name)).toEqual(
      await figures(byName('Z3').name)
    );
  });
  it('rule figures: the order of events changes no figure (the payment before the credit or after it)', async () => {
    for (const [a, b] of [
      ['J1', 'K1'],
      ['J3', 'K3'],
      ['J4', 'K4']
    ]) {
      expect(await figures(byName(a).name)).toEqual(
        await figures(byName(b).name)
      );
    }
  });
  it('rule figures: the rent income stays whole, the excess is pass-through below 0', async () => {
    const B1 = await figures(byName('B1').name);
    expect(B1.chart.incomeBilled).toBe(300);
    expect(B1.ip.billedPassThrough).toBe(-30);
    expect(B1.ip.cashPassThrough).toBe(-30);
    expect(B1.overview.ofYearPassThroughSettled).toBe(-30);
    expect(B1.card.passThrough.settled).toBe(-30);
  });
  it('tile figures: the tile counts the excess handed back on its month, as «Έσοδα» does', async () => {
    // the main branch's tile and «Έσοδα» agree on these (no VAT, no extra charge): so do they now
    for (const p of [
      'A1',
      'B1',
      'C1',
      'D1',
      'F2',
      'H2',
      'I2',
      'J3',
      'K4',
      'O1',
      'Z1'
    ]) {
      const f = await figures(byName(p).name);
      expect([p, f.tile]).toEqual([p, f.overview.income]);
    }
  });
});

// The rule's mechanisms on single ledgers (incomeParts alone): each pins one of them.
describe('the mechanisms, on single ledgers', () => {
  const term = (m) => 2026000100 + m * 10000;
  const row = (
    m,
    { rent = 300, building = [], paid = [], balance = 0 } = {}
  ) => {
    const own = rent + building.reduce((s, l) => s + l.amount, 0);
    return {
      term: term(m),
      preTaxAmounts: [{ amount: rent }],
      charges: [],
      buildingCharges: building,
      vats: [],
      debts: [],
      payments: paid.map((amount) => ({
        amount,
        date: `15/${m}/2026`,
        type: 'cash'
      })),
      total: {
        grandTotal: own + balance,
        balance,
        payment: paid.reduce((s, a) => s + a, 0),
        vat: 0
      }
    };
  };
  const exp = (amount) => ({
    amount,
    type: 'electricity_common',
    description: 'ΔΟΚΙΜΗ'
  });
  const rep = (amount) => ({
    amount,
    type: 'repair',
    description: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ'
  });

  it('netting: a repair line is never netted, nor a credit', () => {
    const [o] = M.IP.incomeParts([
      row(12, { building: [rep(30), exp(20), exp(-40)] })
    ]);
    // the credit takes the expense 20 off, the repair 30 stays; the excess 20 is handed back
    expect(o.billedPassThrough).toBe(10);
    expect(
      M.IP._buildingLanesOf(row(12, { building: [rep(30), exp(20), exp(-40)] }))
    ).toEqual([['building:0', 30]]);
    const [n] = M.IP.incomeParts([row(12, { building: [exp(20), rep(-16)] })]);
    // a negative repair line is no credit (as on the main branch): the expense lane stays 20
    expect(n.billedPassThrough).toBe(20);
  });
  it('netting: the credit pays its own month first, not the oldest bill', () => {
    // November unpaid (300); December 300 − 50, unpaid: the excess pays December's rent
    const out = M.IP.incomeParts([
      row(11),
      row(12, { building: [exp(-50)], balance: 300 })
    ]);
    expect(out.map((o) => o.left.rent)).toEqual([300, 250]);
    expect(out[1].cashPassThrough).toBe(-50);
  });
  it('netting: an excess beyond the whole bill pours on once', () => {
    // December 300 − 400: 100 beyond the bill pays January's rent, once
    const out = M.IP.incomeParts([
      row(12, { building: [exp(-400)] }),
      row(13, { balance: -100 })
    ]);
    expect(out.map((o) => o.left.rent)).toEqual([0, 200]);
    expect(out[0].billedPassThrough).toBe(-400);
    expect(out[0].excessPassThrough).toBe(-400);
  });
  it('netting: what is owed is read on the stored bill', () => {
    const [o] = M.IP.incomeParts(
      [row(12, { building: [exp(20), exp(-50)] })],
      term(12)
    );
    expect([
      o.bill,
      o.owedPassThrough,
      o.duePassThrough,
      o.leftPassThrough
    ]).toEqual([270, 0, -30, 0]);
  });
  it('netting: a row without a negative expense line has no excess field', () => {
    const [o] = M.IP.incomeParts([row(12, { building: [exp(20)] })]);
    expect('excessPassThrough' in o).toBe(false);
  });
});

// R19 A and C, on single ledgers through the dashboard's revenues
describe('R19: the month a credit line holds, and two rows of one term', () => {
  const moment = (m) => m;
  const rev = async (rows) => {
    const mo = (await import('moment')).default;
    const tenant = { _id: 't', name: 'ΔΟΚΙΜΗ', rents: rows, ledger: rows };
    return M.dashboard
      ._computeRevenues(
        [tenant],
        mo.utc('2026-01-01'),
        mo.utc('2026-12-31').endOf('day'),
        mo.utc('2026-12-20')
      )
      .find((x) => x.month === '122026');
  };
  const row = ({
    rent = 300,
    building = [],
    paid = [],
    balance = 0,
    term = 2026120100
  } = {}) => {
    const own = rent + building.reduce((s, l) => s + l.amount, 0);
    return {
      term,
      preTaxAmounts: [{ amount: rent }],
      charges: [],
      buildingCharges: building,
      vats: [],
      debts: [],
      payments: paid.map((amount) => ({
        amount,
        date: '15/12/2026',
        type: 'cash'
      })),
      total: {
        grandTotal: own + balance,
        balance,
        payment: paid.reduce((s, a) => s + a, 0),
        vat: 0
      }
    };
  };
  const exp = (amount) => ({
    amount,
    type: 'electricity_common',
    description: 'ΔΟΚΙΜΗ'
  });
  const rep = (amount) => ({
    amount,
    type: 'repair',
    description: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ'
  });
  it('handedBack: absent from a month without a credit line', async () => {
    const m = await rev([row({ building: [exp(20)], paid: [320] })]);
    expect('handedBack' in m).toBe(false);
  });
  it('handedBack: the excess handed back on its month (300 \u2212 50, nothing paid)', async () => {
    const m = await rev([row({ building: [exp(-50)] })]);
    expect(m.handedBack).toBe(50);
  });
  it('handedBack: the reviewer\u2019s case 2 \u2014 a carried credit pays the rent, the refund the repair', async () => {
    // 300 carried in, then 300 + a repair of 300 \u2212 a refund of 300: nothing recorded on the month
    const m = await rev([
      row({ building: [rep(300), exp(-300)], balance: -300 })
    ]);
    expect([m.paid, m.notPaid, m.incomeSettled, m.handedBack]).toEqual([
      0, 0, 300, 300
    ]);
  });
  it('two rows of one term: the bars read the main branch on the twin (literals)', async () => {
    // the first row paid in full; the second, rent 100 + 20 \u2212 50 (an excess of 30), unpaid
    const m = await rev([
      row({ paid: [300] }),
      row({ rent: 100, building: [exp(20), exp(-50)] })
    ]);
    expect([
      m.incomePaid,
      m.incomeNotPaid,
      m.incomeBilled,
      m.incomeSettled,
      m.incomeLeft,
      m.handedBack
    ]).toEqual(TWO_ROWS);
    void moment;
  });
});

// R20 (C): a row the main branch cannot read as a bill is its own twin. The reviewer's case: what the
// tenant owes is the December rent, 300, on every screen, as on the main branch; nothing handed back.
describe('a damaged ledger keeps its debt', () => {
  it('damaged ledger: Dec 300 unpaid, Jan with −40 and no grandTotal owes 300 on every screen', async () => {
    at('2026-12-15T10:00:00Z');
    await C.CASES[
      'Q1 a damaged ledger: Dec 300 unpaid; Jan carries it, holds −40 and no grandTotal'
    ]();
    at('2027-01-15T10:00:00Z');
    const REALM = {
      _id: 'aaaaaaaaaaaaaaaaaaaa0001',
      locale: 'el',
      currency: 'EUR'
    };
    const owed = [];
    for (const year of ['2026', '2027']) {
      const r = res();
      await M.dashboard.overview({ realm: REALM, params: { year } }, r);
      const o = r.json.mock.calls[0][0];
      owed.push(
        Math.round((o.totals.incomeOwed + o.totals.passThrough.owed) * 100) /
          100
      );
      owed.push(o.arrears.reduce((s, a) => s + a.owed, 0));
    }
    const b = res();
    await M.building.all({ realm: REALM, params: {} }, b);
    const card = b.json.mock.calls[0][0][0];
    const ytd = card.tenantRentYTD;
    const bar = card.tenantRentThisYear;
    owed.push(ytd.owed + ytd.passThrough.owed);
    owed.push(bar.left + bar.passThrough.left + bar.earlierYears);
    const d = res();
    await M.dashboard.all({ realm: REALM, headers: {}, query: {} }, d);
    const months = d.json.mock.calls[0][0].revenues;
    expect(owed).toEqual([300, 300, 300, 300, 300, 300]);
    expect(months.some((m) => 'handedBack' in m)).toBe(false);
    expect(
      db.tenants[0].rents.find((r) => r.term === 2027010100).total.grandTotal
    ).toBeUndefined();
  });
});

// R23: a row has a twin only if its term, as the main branch's `figure` reads it, is a whole
// YYYYMMDDHH naming a real day, hour 00 to 23; the twin's payment is dated from that figure, never
// from the text. January 2027, rent 300, a credit line of −40 and no expense line: with a twin, its
// 40 is received on 01/01/2027 (the tile, the card; the bars and the term-recorded figures of
// «Επισκόπηση» where the main branch's readers find the month: a padded or an exponent text is left
// out by the database's year filter, `$substrBytes` on the stored text, as well as by
// `moment(term, 'YYYYMMDDHH')`, on the twin as on the main branch; there only the 40 handed back of
// «Επισκόπηση» is read, by `figure`);
// without one the row is read as stored (no month: nothing). Literals, not the fixtures' twin
// (which follows the same rule). Measured once against the main branch's dashboardmanager on the
// reviewer's twin: the same answers.
const TWIN = { tile: 40, bar: [40, 40], overview: [40, -40], card: [40, -40] };
const TWIN_TEXT = {
  tile: 40,
  bar: [0, undefined],
  overview: [0, -40],
  card: [40, -40]
};
const NONE = { tile: 0, bar: [0, undefined], overview: [0, 0], card: [0, 0] };
const TERM_FORMS = [
  ['a number', 2027010100, '01/01/2027', TWIN],
  ['numeric text', '2027010100', '01/01/2027', TWIN],
  ['padded text', ' 2027010100 ', '01/01/2027', TWIN_TEXT],
  ['exponent text', '2.0270101e9', '01/01/2027', TWIN_TEXT],
  ['a float', 2027010100.5, null, NONE],
  ['negative', -2027010100, null, NONE],
  ['0', 0, null, NONE],
  ['six digits', 202701, null, NONE],
  ['eight digits', 20270101, null, NONE],
  ['month 13', 2027130100, null, NONE],
  ['30 February', 2027023000, null, NONE],
  ['null', null, null, NONE],
  ['missing', undefined, null, NONE],
  ['an object', { term: 2027010100 }, null, NONE]
];
const termRow = (term) => {
  const r = {
    preTaxAmounts: [{ description: 'ΔΟΚΙΜΗ Δ1', amount: 300 }],
    charges: [],
    buildingCharges: [
      {
        description: 'Κοινόχρηστο Ρεύμα',
        type: 'electricity_common',
        amount: -40
      }
    ],
    total: { preTaxAmount: 300, balance: 0, grandTotal: 260, payment: 0 },
    payments: []
  };
  if (term !== undefined) r.term = term;
  return r;
};
async function termFormAnswers(term) {
  const REALM = {
    _id: 'aaaaaaaaaaaaaaaaaaaa0001',
    locale: 'el',
    currency: 'EUR'
  };
  at('2027-01-15T10:00:00Z');
  db.tenants = [
    {
      _id: '507f1f77bcf86cd799439011',
      realmId: REALM._id,
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      beginDate: new Date('2026-10-01T00:00:00Z'),
      endDate: new Date('2027-09-30T23:59:59Z'),
      properties: [
        {
          propertyId: 'p1',
          property: { _id: 'p1', name: 'ΔΟΚΙΜΗ Δ1', type: 'apartment' },
          rent: 300,
          expenses: []
        }
      ],
      rents: [termRow(term)]
    }
  ];
  db.buildings = [
    {
      _id: 'cccccccccccccccccccc0001',
      realmId: REALM._id,
      name: 'ΟΔΟΣ ΑΛΦΑ 1',
      expenses: [],
      repairs: [],
      units: [
        {
          _id: 'u1',
          propertyId: 'p1',
          isManaged: true,
          owners: [{ name: 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ', percentage: 100 }]
        }
      ]
    }
  ];
  const d = res();
  await M.dashboard.all({ realm: REALM, headers: {}, query: {} }, d);
  const dash = d.json.mock.calls[0][0];
  const jan = (dash.revenues || []).find((v) => v.month === '012027') || {};
  const o = res();
  await M.dashboard.overview({ realm: REALM, params: { year: '2027' } }, o);
  const ov = o.json.mock.calls[0][0].totals;
  const b = res();
  await M.building.all({ realm: REALM, params: {} }, b);
  const card = b.json.mock.calls[0][0][0];
  return {
    tile: dash.overview?.totalYearRevenues,
    bar: [jan.incomeSettled, jan.handedBack],
    overview: [ov.income, ov.passThrough.received],
    card: [
      card.tenantRentYTD.collected,
      card.tenantRentYTD.passThrough.collected
    ]
  };
}
describe('the term forms of a row (R23)', () => {
  it.each(TERM_FORMS)('term form: %s', async (_name, term, date, answers) => {
    const { rows, excess } = M.IP._twinOf([termRow(term)]);
    expect(excess[0]).toBe(date ? 4000 : 0);
    if (date) expect(rows[0].payments[0].date).toBe(date);
    else expect(rows[0]).toEqual(termRow(term));
    expect(await termFormAnswers(term)).toEqual(answers);
  });
});
