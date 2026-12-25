/* eslint-env node, jest */
/**
 * WHOPAID: the landlord writes «ποιοι πλήρωσαν;» to his bot and is answered with ONE message:
 * the month's rents as the Rents list shows them (✓ paid, ◐ partly paid, ✗ not paid with its
 * balance) and the total still owed. READ-ONLY: nothing is written, no money dialogue is
 * started, changed or ended, a waiting confirmation keeps its buttons.
 *
 *   · the question: the six triggers at the start of a typed message (case, accents, greeklish,
 *     a Latin «x» for the χ of «χρωστ-»), a month by name, a year after it; an AMOUNT in the
 *     message makes it what it is today;
 *   · the text: composed from the rows, in the order ✗ / ◐ by the largest balance, ✓ by name;
 *     the cut at 40 rows and at Telegram's limit; the empty month;
 *   · the reader: `botRentsOfMonth` answers the rows of `GET /rents/:year/:month` itself (the
 *     same function, fed each tenant's full ledger), without its e-mail status; it writes nothing;
 *   · the handler: the question is answered beside an open dialogue, which stays as it was;
 *   · the wiring: the scanner hands the dialogue ONE reader more, and nothing else.
 *
 * The collections are a stand-in that answers reads and fails any write. Names are invented.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { jest } from '@jest/globals';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.join(HERE, rel), 'utf8');

const REALM_ID = '64b000000000000000000001';
const NOW = new Date('2026-12-22T10:00:00.000Z').getTime();
const E = '\u00a0€';

let VS;
let handleVoiceCommand;
let rentManager;

// ── the stand-in collections ────────────────────────────────────────────────────────
let TENANTS = [];
let EMAIL = []; // what the emailer's status answers
const emailCalls = [];
const writes = [];
const write = (what) => () => {
  writes.push(what);
  throw new Error(`a write: ${what}`);
};
const inRange = (t, cond) =>
  (t.rents || []).some((r) => (cond.$gte === undefined || r.term >= cond.$gte) && (cond.$lte === undefined || r.term <= cond.$lte));
function tenantsOf(q) {
  return TENANTS.filter((t) =>
    (q.$and || []).every((c) => {
      if ('realmId' in c) return String(t.realmId) === String(c.realmId);
      if ('_id' in c) return String(t._id) === String(c._id);
      if ('rents.term' in c) {
        const v = c['rents.term'];
        return typeof v === 'object' ? inRange(t, v) : (t.rents || []).some((r) => r.term === v);
      }
      throw new Error(`the stand-in does not know ${JSON.stringify(c)}`);
    })
  );
}
const query = (rows) => ({
  sort: () => query([...rows].sort((a, b) => a.name.localeCompare(b.name))),
  lean: async () => structuredClone(rows)
});

beforeAll(async () => {
  const real = await import('@microrealestate/common');
  jest.unstable_mockModule('axios', () => ({
    default: {
      get: async (url) => {
        emailCalls.push(url);
        return { data: structuredClone(EMAIL) };
      },
      post: write('axios.post')
    }
  }));
  jest.unstable_mockModule('@microrealestate/common', () => ({
    ...real,
    Collections: {
      ...(real.Collections || {}),
      Realm: {
        findOne: (q) => ({
          lean: async () => (String(q._id) === REALM_ID ? { _id: REALM_ID, name: 'ΔΟΚΙΜΗ' } : null)
        })
      },
      Tenant: {
        find: (q) => query(tenantsOf(q)),
        findOneAndUpdate: write('Tenant.findOneAndUpdate'),
        updateOne: write('Tenant.updateOne'),
        updateMany: write('Tenant.updateMany'),
        bulkWrite: write('Tenant.bulkWrite'),
        create: write('Tenant.create')
      },
      InboxItem: {
        create: write('InboxItem.create'),
        findOneAndUpdate: write('InboxItem.findOneAndUpdate'),
        updateOne: write('InboxItem.updateOne')
      }
    },
    Service: {
      getInstance: () => ({ envConfig: { getValues: () => ({ EMAILER_URL: 'http://emailer' }) } })
    }
  }));
  VS = await import('../managers/voicesession.js');
  ({ handleVoiceCommand } = await import('../jobs/voicecommandhandler.js'));
  rentManager = await import('../managers/rentmanager.js');
});

beforeEach(() => {
  VS._clearAll();
  TENANTS = [];
  EMAIL = [];
  emailCalls.length = 0;
  writes.length = 0;
});

// ── 1. the question ──────────────────────────────────────────────────────────────────

const DEC = { month: 12, year: 2026 };
const ask = (text) => VS.whoPaidQuestion(text, NOW);

describe('the question: the six triggers at the start of a typed message', () => {
  const TRIGGERS = [
    ['ποιοι πλήρωσαν', 'ΠΟΙΟΙ ΠΛΗΡΩΣΑΝ', 'ποιοι πληρωσαν', 'poioi plhrwsan', 'POIOI PLIROSAN'],
    ['ποιος πλήρωσε', 'ΠΟΙΟΣ ΠΛΗΡΩΣΕ', 'ποιος πληρωσε', 'poios plhrwse', 'poios plirose'],
    ['ποιοι δεν πλήρωσαν', 'ΠΟΙΟΙ ΔΕΝ ΠΛΗΡΩΣΑΝ', 'ποιοι δεν πληρωσαν', 'poioi den plhrwsan'],
    ['ποιοι χρωστάνε', 'ΠΟΙΟΙ ΧΡΩΣΤΑΝΕ', 'ποιοι χρωστανε', 'poioi xrwstane', 'poioi xrostane', 'poioi chrwstane'],
    ['ποιοι χρωστούν', 'ΠΟΙΟΙ ΧΡΩΣΤΟΥΝ', 'ποιοι χρωστουν', 'poioi xrwstoun', 'poioi xrostoun', 'poioi chrwstoun'],
    ['ποιος χρωστάει', 'ΠΟΙΟΣ ΧΡΩΣΤΑΕΙ', 'ποιος χρωσταει', 'poios xrwstaei', 'poios xrostaei', 'poios chrwstaei']
  ];
  it.each(TRIGGERS.flat())('«%s», with and without the mark, is the question for the current month', (t) => {
    for (const text of [t, `${t};`, `${t}?`, `${t} ;`, `${t};`.toUpperCase(), `  ${t}  `]) {
      expect([text, ask(text)]).toEqual([text, DEC]);
    }
  });

  it('a month by name, in any case it is written, with or without a year', () => {
    expect(ask('ποιοι πλήρωσαν τον Νοέμβριο')).toEqual({ month: 11, year: 2026 });
    expect(ask('ποιοι πλήρωσαν τον Νοέμβριο 2026;')).toEqual({ month: 11, year: 2026 });
    expect(ask('Ποιοι χρωστάνε για τον Οκτώβρη;')).toEqual({ month: 10, year: 2026 });
    expect(ask('ποιος πλήρωσε Αυγούστου 2025')).toEqual({ month: 8, year: 2025 });
    expect(ask('poioi plhrwsan ton Noembrio')).toEqual({ month: 11, year: 2026 });
    // the year of a month said without one is the dialogue's (yearOfMonth): in December 2026,
    // January is the coming one, March the past one
    expect(ask('ποιοι πλήρωσαν τον Ιανουάριο')).toEqual({ month: 1, year: VS.yearOfMonth(1, NOW) });
    expect(ask('ποιοι πλήρωσαν τον Μάρτιο')).toEqual({ month: 3, year: 2026 });
    // a year far off is a year as any other
    expect(ask('ποιοι πλήρωσαν τον Νοέμβριο 1999')).toEqual({ month: 11, year: 1999 });
    expect(ask('ποιοι πλήρωσαν τον Νοέμβριο του 2031')).toEqual({ month: 11, year: 2031 });
  });

  it('a month that cannot be read is the current month', () => {
    expect(ask('ποιοι πλήρωσαν τον Νοέμβριο ή τον Οκτώβριο')).toEqual(DEC);
    expect(ask('ποιοι πλήρωσαν φέτος')).toEqual(DEC);
    // a lone year-like number with no month is an amount to the dialogue: as today
    expect(ask('ποιοι πλήρωσαν το 2025;')).toBeNull();
  });

  it('the rent word and a month do not make it a payment: a sentence that begins with «ποιοι» asks', () => {
    expect(ask('ποιοι πλήρωσαν το ενοίκιο τον Νοέμβριο')).toEqual({ month: 11, year: 2026 });
    expect(ask('ποιοι δεν πλήρωσαν ενοίκιο;')).toEqual(DEC);
  });

  it('an AMOUNT in the message, as the dialogue reads amounts, makes it what it is today', () => {
    for (const text of [
      'ποιοι πλήρωσαν ενοίκιο Θήτα 350 Αύγουστος',
      'ποιος πλήρωσε 350',
      'ποιοι πλήρωσαν 350€ τον Νοέμβριο',
      'ποιοι πλήρωσαν τον Νοέμβριο 2026 300',
      'ποιοι πλήρωσαν 1.200,50'
    ]) {
      expect([text, ask(text)]).toEqual([text, null]);
    }
  });

  it('anything else is not the question', () => {
    for (const text of [
      'ενοίκιο Θήτα 350 Αύγουστος ποιοι πλήρωσαν',
      'πλήρωσαν ποιοι',
      'ποιοι',
      'ποιος πλήρωσαν',
      'ποιοι πλήρωσε',
      'ποιοι χρωστάει',
      'ποιος δεν πλήρωσε',
      'xrwstane poioi',
      'ποιοι πλήρωσαν'.replace(' ', ''),
      'ο Θήτα πλήρωσε 350 τον Νοέμβριο',
      '',
      '   '
    ]) {
      expect([text, ask(text)]).toEqual([text, null]);
    }
  });

  it('the Latin «x» for χ is read in the three «χρωστ-» words only', () => {
    // the shared matcher reads «x» as ξ: «xrwstane» alone is not a word it knows
    expect(ask('poioi xrwstane')).toEqual(DEC);
    // nowhere else: «x» in the who-word or in «πλήρωσαν» stays ξ
    expect(ask('xoioi plhrwsan')).toBeNull();
    expect(ask('poioi plhrwxan')).toBeNull();
  });
});

// ── 2. the text ──────────────────────────────────────────────────────────────────────

// a row as the reader answers it: what is left to pay is the Rents list's «Υπόλοιπο» (total − paid)
const row = (name, status, left, totalAmount = 500) => ({ name, status, totalAmount, payment: totalAmount - left });

describe('the text: composed from the rows', () => {
  it('the order\'s message: ✗ and ◐ by the largest balance, ✓ by name, the total of ✗ and ◐', () => {
    const rows = [
      row('ΔΟΚΙΜΗ ΒΗΤΑ', 'paid', 0),
      row('ΔΟΚΙΜΗ ΔΕΛΤΑ', 'notpaid', 450, 450),
      row('ΔΟΚΙΜΗ ΑΛΦΑ', 'paid', -50),
      row('ΔΟΚΙΜΗ ΓΑΜΑ', 'partiallypaid', 120),
      row('ΔΟΚΙΜΗ ΕΨΙΛΟΝ', 'notpaid', 600, 600)
    ];
    expect(VS.whoPaidText(rows, 2026, 12)).toBe(
      [
        'Ενοίκια Δεκεμβρίου 2026: πλήρωσαν 2 από 5.',
        '✗ ΔΟΚΙΜΗ ΕΨΙΛΟΝ: χρεωστικό υπόλοιπο 600,00' + E,
        '✗ ΔΟΚΙΜΗ ΔΕΛΤΑ: χρεωστικό υπόλοιπο 450,00' + E,
        '◐ ΔΟΚΙΜΗ ΓΑΜΑ: χρεωστικό υπόλοιπο 120,00' + E,
        '✓ ΔΟΚΙΜΗ ΑΛΦΑ',
        '✓ ΔΟΚΙΜΗ ΒΗΤΑ',
        'Σύνολο που οφείλεται: 1.170,00' + E
      ].join('\n')
    );
  });

  it('the status is the row\'s own: a paid row with a balance stays ✓ and is not in the total', () => {
    // the Rents list's «paid» after a later catch-up (its own remainder still shown) is paid
    const text = VS.whoPaidText([row('ΔΟΚΙΜΗ ΑΛΦΑ', 'paid', 400), row('ΔΟΚΙΜΗ ΒΗΤΑ', 'notpaid', 100)], 2026, 12);
    expect(text).toBe(
      [
        'Ενοίκια Δεκεμβρίου 2026: πλήρωσαν 1 από 2.',
        '✗ ΔΟΚΙΜΗ ΒΗΤΑ: χρεωστικό υπόλοιπο 100,00' + E,
        '✓ ΔΟΚΙΜΗ ΑΛΦΑ',
        'Σύνολο που οφείλεται: 100,00' + E
      ].join('\n')
    );
    // a partly paid row whose balance came out non-negative stays ◐
    expect(VS.whoPaidText([row('ΔΟΚΙΜΗ ΓΑΜΑ', 'partiallypaid', 0)], 2026, 12)).toBe(
      ['Ενοίκια Δεκεμβρίου 2026: πλήρωσαν 0 από 1.', '◐ ΔΟΚΙΜΗ ΓΑΜΑ: χρεωστικό υπόλοιπο 0,00' + E].join('\n')
    );
  });

  it('ties by name; the balance as the Rents list rounds it', () => {
    const text = VS.whoPaidText(
      [row('ΔΟΚΙΜΗ ΒΗΤΑ', 'notpaid', 300), row('ΔΟΚΙΜΗ ΑΛΦΑ', 'notpaid', 300), row('ΔΟΚΙΜΗ ΓΑΜΑ', 'partiallypaid', 0.106)],
      2026,
      12
    );
    expect(text.split('\n')).toEqual([
      'Ενοίκια Δεκεμβρίου 2026: πλήρωσαν 0 από 3.',
      '✗ ΔΟΚΙΜΗ ΑΛΦΑ: χρεωστικό υπόλοιπο 300,00' + E,
      '✗ ΔΟΚΙΜΗ ΒΗΤΑ: χρεωστικό υπόλοιπο 300,00' + E,
      '◐ ΔΟΚΙΜΗ ΓΑΜΑ: χρεωστικό υπόλοιπο 0,11' + E,
      'Σύνολο που οφείλεται: 600,11' + E
    ]);
  });

  it('everyone paid: «πλήρωσαν όλοι (M).» and no total', () => {
    expect(VS.whoPaidText([row('ΔΟΚΙΜΗ ΒΗΤΑ', 'paid', 0), row('ΔΟΚΙΜΗ ΑΛΦΑ', 'paid', -20)], 2026, 11)).toBe(
      ['Ενοίκια Νοεμβρίου 2026: πλήρωσαν όλοι (2).', '✓ ΔΟΚΙΜΗ ΑΛΦΑ', '✓ ΔΟΚΙΜΗ ΒΗΤΑ'].join('\n')
    );
  });

  it('a row with no charge is left out, as the Rents list marks it', () => {
    const text = VS.whoPaidText(
      [row('ΔΟΚΙΜΗ ΑΛΦΑ', 'paid', 0), row('ΔΟΚΙΜΗ ΖΗΤΑ', 'notpaid', 0, 0), row('ΔΟΚΙΜΗ ΗΤΑ', 'notpaid', 0, 0.004)],
      2026,
      5
    );
    expect(text).toBe(['Ενοίκια Μαΐου 2026: πλήρωσαν όλοι (1).', '✓ ΔΟΚΙΜΗ ΑΛΦΑ'].join('\n'));
  });

  it('no rent in the month: «Δεν υπάρχουν ενοίκια για τον …», the month in the accusative', () => {
    expect(VS.whoPaidText([], 2026, 12)).toBe('Δεν υπάρχουν ενοίκια για τον Δεκέμβριο 2026.');
    expect(VS.whoPaidText([row('ΔΟΚΙΜΗ ΖΗΤΑ', 'notpaid', 0, 0)], 1999, 8)).toBe('Δεν υπάρχουν ενοίκια για τον Αύγουστο 1999.');
  });

  it('every month by its genitive', () => {
    const GEN = ['Ιανουαρίου', 'Φεβρουαρίου', 'Μαρτίου', 'Απριλίου', 'Μαΐου', 'Ιουνίου', 'Ιουλίου', 'Αυγούστου', 'Σεπτεμβρίου', 'Οκτωβρίου', 'Νοεμβρίου', 'Δεκεμβρίου'];
    GEN.forEach((g, i) => expect(VS.whoPaidText([row('ΔΟΚΙΜΗ ΑΛΦΑ', 'paid', 0)], 2027, i + 1).split('\n')[0]).toBe(`Ενοίκια ${g} 2027: πλήρωσαν όλοι (1).`));
  });

  const name = (i) => `ΔΟΚΙΜΗ ${String(i).padStart(3, '0')}`;
  it('41 rows and more: every ✗ and ◐ row, then the ✓ rows that fit in 40, then «… και άλλοι N εξοφλημένοι.»', () => {
    const rows = [
      ...Array.from({ length: 30 }, (_, i) => row(name(i), 'paid', 0)),
      ...Array.from({ length: 12 }, (_, i) => row(name(100 + i), 'notpaid', 10 + i)),
      row(name(200), 'partiallypaid', 5)
    ];
    const lines = VS.whoPaidText(rows, 2026, 12).split('\n');
    expect(lines[0]).toBe('Ενοίκια Δεκεμβρίου 2026: πλήρωσαν 30 από 43.');
    expect(lines.slice(1, 13)).toEqual(Array.from({ length: 12 }, (_, i) => `✗ ${name(111 - i)}: χρεωστικό υπόλοιπο ${21 - i},00${E}`));
    expect(lines[13]).toBe(`◐ ${name(200)}: χρεωστικό υπόλοιπο 5,00${E}`);
    expect(lines.slice(14, 41)).toEqual(Array.from({ length: 27 }, (_, i) => `✓ ${name(i)}`));
    expect(lines.slice(41)).toEqual(['… και άλλοι 3 εξοφλημένοι.', `Σύνολο που οφείλεται: 191,00${E}`]);
  });

  it('exactly 40 rows: all of them, no cut', () => {
    const lines = VS.whoPaidText(Array.from({ length: 40 }, (_, i) => row(name(i), 'paid', 0)), 2026, 12).split('\n');
    expect(lines).toHaveLength(41);
    expect(lines.at(-1)).toBe(`✓ ${name(39)}`);
  });

  it('more debt rows than 40: every one of them, no ✓ row', () => {
    const rows = [...Array.from({ length: 45 }, (_, i) => row(name(i), 'notpaid', 1)), row('ΔΟΚΙΜΗ ΑΛΦΑ', 'paid', 0)];
    const lines = VS.whoPaidText(rows, 2026, 12).split('\n');
    expect(lines.filter((l) => l.startsWith('✗'))).toHaveLength(45);
    expect(lines.filter((l) => l.startsWith('✓'))).toHaveLength(0);
    expect(lines.slice(-2)).toEqual(['… και άλλοι 1 εξοφλημένοι.', `Σύνολο που οφείλεται: 45,00${E}`]);
  });

  it('a text over Telegram\'s limit: the ✓ rows that fit', () => {
    const long = (i) => `ΔΟΚΙΜΗ ${'Α'.repeat(180)} ${String(i).padStart(2, '0')}`;
    const rows = [...Array.from({ length: 30 }, (_, i) => row(long(i), 'paid', 0)), row('ΔΟΚΙΜΗ ΒΗΤΑ', 'notpaid', 100)];
    const text = VS.whoPaidText(rows, 2026, 12);
    expect(text.length).toBeLessThanOrEqual(4096);
    const lines = text.split('\n');
    const shown = lines.filter((l) => l.startsWith('✓')).length;
    expect(shown).toBeGreaterThan(15);
    expect(shown).toBeLessThan(30);
    expect(lines.slice(-2)).toEqual([`… και άλλοι ${30 - shown} εξοφλημένοι.`, `Σύνολο που οφείλεται: 100,00${E}`]);
    // one ✓ row more would not fit
    expect(text.length + long(shown).length + 3).toBeGreaterThan(4096);
  });
});

// ── 3. the reader: the Rents list's own rows ────────────────────────────────────────

const DEC_TERM = 2026120100;
const NOV_TERM = 2026110100;
const JAN_TERM = 2027010100;
const rent = (term, { balance = 0, grandTotal, payment = 0, vat = 0, discounts = [] }) => ({
  term,
  month: Number(String(term).slice(4, 6)),
  year: Number(String(term).slice(0, 4)),
  total: { balance, preTaxAmount: grandTotal - balance - vat, charges: 0, vat, discount: 0, grandTotal, payment },
  preTaxAmounts: [{ amount: grandTotal - balance - vat }],
  charges: [],
  discounts,
  debts: [],
  vats: vat ? [{ origin: 'contract', rate: 0.24, amount: vat }] : [],
  payments: payment ? [{ date: '05/12/2026', type: 'cash', amount: payment, reference: '' }] : []
});
let seq = 0;
const tenant = (name, rents, more = {}) => ({
  _id: `64b0000000000000000000${(++seq).toString(16).padStart(2, '0')}`,
  realmId: REALM_ID,
  name,
  properties: [{ propertyId: `p${seq}`, property: { _id: `p${seq}`, name: 'ΟΔΟΣ ΑΛΦΑ 1', type: 'apartment' }, rent: 500 }],
  rents,
  ...more
});
function fixtures() {
  return [
    tenant('ΔΟΚΙΜΗ ΑΛΦΑ', [rent(DEC_TERM, { grandTotal: 500, payment: 500 })]),
    // paid by a credit carried from November: 300 of 500 left to pay, paid
    tenant('ΔΟΚΙΜΗ ΒΗΤΑ', [rent(NOV_TERM, { grandTotal: 500, payment: 700 }), rent(DEC_TERM, { balance: -200, grandTotal: 300, payment: 300 })]),
    tenant('ΔΟΚΙΜΗ ΓΑΜΑ', [rent(DEC_TERM, { grandTotal: 500, payment: 380 })]),
    tenant('ΔΟΚΙΜΗ ΔΕΛΤΑ', [rent(DEC_TERM, { grandTotal: 450 })]),
    // a month with VAT
    tenant('ΔΟΚΙΜΗ ΕΨΙΛΟΝ', [rent(DEC_TERM, { grandTotal: 620, vat: 120 })]),
    // a discount that zeroes the month: no charge, left out
    tenant('ΔΟΚΙΜΗ ΖΗΤΑ', [rent(DEC_TERM, { grandTotal: 0, discounts: [{ origin: 'settlement', amount: 500, description: '' }] })]),
    // terminated, its month exists
    tenant('ΔΟΚΙΜΗ ΗΤΑ', [rent(DEC_TERM, { grandTotal: 200, payment: 200 })], { terminationDate: new Date('2026-12-15T00:00:00Z') }),
    // two properties, one month
    tenant('ΔΟΚΙΜΗ ΘΗΤΑ', [rent(DEC_TERM, { grandTotal: 800 })], {
      properties: [
        { propertyId: 'pa', property: { _id: 'pa', name: 'ΟΔΟΣ ΑΛΦΑ 2', type: 'apartment' }, rent: 500 },
        { propertyId: 'pb', property: { _id: 'pb', name: 'ΟΔΟΣ ΒΗΤΑ 3', type: 'parking' }, rent: 300 }
      ]
    }),
    // December partly paid, closed by January's catch-up: the Rents list says paid (full ledger)
    tenant('ΔΟΚΙΜΗ ΙΩΤΑ', [rent(DEC_TERM, { grandTotal: 500, payment: 100 }), rent(JAN_TERM, { balance: 400, grandTotal: 900, payment: 900 })]),
    // no December at all
    tenant('ΔΟΚΙΜΗ ΚΑΠΠΑ', [rent(NOV_TERM, { grandTotal: 500 })]),
    // another organisation's
    { ...tenant('ΔΟΚΙΜΗ ΛΑΜΔΑ', [rent(DEC_TERM, { grandTotal: 500 })]), realmId: '64b000000000000000000002' }
  ];
}
const EXPECTED_DEC = [
  'Ενοίκια Δεκεμβρίου 2026: πλήρωσαν 4 από 8.',
  '✗ ΔΟΚΙΜΗ ΘΗΤΑ: χρεωστικό υπόλοιπο 800,00' + E,
  '✗ ΔΟΚΙΜΗ ΕΨΙΛΟΝ: χρεωστικό υπόλοιπο 620,00' + E,
  '✗ ΔΟΚΙΜΗ ΔΕΛΤΑ: χρεωστικό υπόλοιπο 450,00' + E,
  '◐ ΔΟΚΙΜΗ ΓΑΜΑ: χρεωστικό υπόλοιπο 120,00' + E,
  '✓ ΔΟΚΙΜΗ ΑΛΦΑ',
  '✓ ΔΟΚΙΜΗ ΒΗΤΑ',
  '✓ ΔΟΚΙΜΗ ΗΤΑ',
  '✓ ΔΟΚΙΜΗ ΙΩΤΑ',
  'Σύνολο που οφείλεται: 1.990,00' + E
].join('\n');

async function rentsList(year, month) {
  const res = { json: jest.fn() };
  await rentManager.all(
    { realm: { _id: REALM_ID, name: 'ΔΟΚΙΜΗ' }, params: { year: String(year), month: String(month).padStart(2, '0') }, headers: { authorization: 'Bearer t' } },
    res
  );
  return res.json.mock.calls[0][0];
}
const figures = (r) => ({ name: r.occupant?.name, status: r.status, totalAmount: r.totalAmount, payment: r.payment });

describe('the reader: botRentsOfMonth answers the rows of GET /rents/:year/:month', () => {
  it('the same rows, statuses and balances as the Rents list, without its e-mail status; nothing written', async () => {
    TENANTS = fixtures();
    const list = await rentsList(2026, 12);
    expect(emailCalls).toHaveLength(1); // the Rents list reads the e-mail status, as before
    emailCalls.length = 0;
    const bot = await rentManager.botRentsOfMonth(REALM_ID, 2026, 12);
    expect(emailCalls).toEqual([]); // the bot has no user token: no e-mail status
    expect(bot).toEqual(list.rents.map(figures));
    expect(bot.map((r) => r.name)).toEqual([
      'ΔΟΚΙΜΗ ΑΛΦΑ', 'ΔΟΚΙΜΗ ΒΗΤΑ', 'ΔΟΚΙΜΗ ΓΑΜΑ', 'ΔΟΚΙΜΗ ΔΕΛΤΑ', 'ΔΟΚΙΜΗ ΕΨΙΛΟΝ',
      'ΔΟΚΙΜΗ ΖΗΤΑ', 'ΔΟΚΙΜΗ ΗΤΑ', 'ΔΟΚΙΜΗ ΘΗΤΑ', 'ΔΟΚΙΜΗ ΙΩΤΑ'
    ]);
    // the full ledger: December of ΙΩΤΑ is paid as the Rents list says, not as its own month alone
    expect(bot.find((r) => r.name === 'ΔΟΚΙΜΗ ΙΩΤΑ')).toEqual({ name: 'ΔΟΚΙΜΗ ΙΩΤΑ', status: 'paid', totalAmount: 500, payment: 100 });
    expect(VS.whoPaidText(bot, 2026, 12)).toBe(EXPECTED_DEC);
    expect(VS.whoPaidText(list.rents.map(figures), 2026, 12)).toBe(EXPECTED_DEC);
    expect(writes).toEqual([]);
  });

  it('the Rents list answers what it answered before: the e-mail status still read and attached', async () => {
    TENANTS = fixtures();
    const alfa = TENANTS.find((t) => t.name === 'ΔΟΚΙΜΗ ΑΛΦΑ')._id;
    EMAIL = [{ recordId: alfa, templateName: 'rentcall', sentTo: 'alfa@example.invalid', sentDate: '2026-12-01T08:00:00.000Z' }];
    const list = await rentsList(2026, 12);
    expect(emailCalls).toEqual([`http://emailer/status/${DEC_TERM}/2026123123`]);
    expect(list.rents).toHaveLength(9);
    expect(list.rents.filter((r) => r.emailStatus).map((r) => [r.occupant.name, r.emailStatus.count.rentcall])).toEqual([['ΔΟΚΙΜΗ ΑΛΦΑ', 1]]);
    expect(list.rents.every((r) => Array.isArray(r.priorRents))).toBe(true);
    expect(list.overview).toMatchObject({ countAll: 9, countPaid: 4, countPartiallyPaid: 1, countNotPaid: 4 });
    // and the bot's rows of the same month are the same rows, the e-mail aside
    emailCalls.length = 0;
    expect(await rentManager.botRentsOfMonth(REALM_ID, 2026, 12)).toEqual(list.rents.map(figures));
    expect(emailCalls).toEqual([]);
  });

  it('another month, an empty month, an unknown organisation', async () => {
    TENANTS = fixtures();
    expect(VS.whoPaidText(await rentManager.botRentsOfMonth(REALM_ID, 2026, 11), 2026, 11)).toBe(
      ['Ενοίκια Νοεμβρίου 2026: πλήρωσαν 1 από 2.', '✗ ΔΟΚΙΜΗ ΚΑΠΠΑ: χρεωστικό υπόλοιπο 500,00' + E, '✓ ΔΟΚΙΜΗ ΒΗΤΑ', 'Σύνολο που οφείλεται: 500,00' + E].join('\n')
    );
    expect(await rentManager.botRentsOfMonth(REALM_ID, 2031, 3)).toEqual([]);
    expect(await rentManager.botRentsOfMonth('not-an-id', 2026, 12)).toEqual([]);
    expect(await rentManager.botRentsOfMonth('64b0000000000000000000ff', 2026, 12)).toEqual([]);
    expect(writes).toEqual([]);
    expect(emailCalls).toEqual([]);
  });
});

// ── 4. the handler: answered beside the dialogue ────────────────────────────────────

const PEOPLE = [
  { id: 't-1', name: 'ΘΗΤΑ ΩΜΕΓΑΣ' },
  { id: 't-2', name: 'ΔΟΚΙΜΗ ΣΙΓΜΑ' }
];
function harness(rows = []) {
  const h = { sent: [], saved: [], removed: [], asked: [], record: null, mid: 0, answered: [] };
  h.deps = {
    now: () => new Date(NOW),
    newId: () => 'dlg-1',
    downloadFileById: async () => null,
    recognize: async () => null,
    peopleForRealm: async () => PEOPLE,
    sendReply: async (_t, chatId, text, buttons) => {
      h.sent.push({ chatId, text, buttons: buttons ? buttons.map((b) => b.text) : null, id: ++h.mid });
      return h.mid;
    },
    saveSample: async (s, terminal) => {
      h.saved.push({ outcome: s.outcome, terminal });
      h.record = structuredClone(s);
      return true;
    },
    sampleExists: async () => false,
    removeButtons: async (_t, _c, messageId) => h.removed.push(messageId),
    answerPress: async (_t, id, text) => h.answered.push([id, text]),
    pendingSession: async (_r, nonce) =>
      h.record && !h.record.outcome && (!nonce || h.record.nonce === nonce) ? structuredClone(h.record) : null,
    rentsOfMonth: async (realmId, year, month) => {
      h.asked.push([realmId, year, month]);
      return rows;
    }
  };
  h.say = (text, from = 1) =>
    handleVoiceCommand(REALM, { message_id: ++h.mid, date: NOW / 1000, chat: { id: 777 }, from: { id: from }, text }, h.deps);
  h.press = (messageId, key) =>
    handleVoiceCommand(
      REALM,
      { press: { id: `cq-${messageId}`, from: { id: 1 }, message: { message_id: messageId, chat: { id: 777 } }, data: `vc:${h.record.nonce}:${key}` } },
      h.deps
    );
  return h;
}
const REALM = { realmId: REALM_ID, botToken: 'tok' };
const ROWS = [row('ΔΟΚΙΜΗ ΑΛΦΑ', 'paid', 0), row('ΔΟΚΙΜΗ ΒΗΤΑ', 'notpaid', 300)];
const ANSWER = ['Ενοίκια Δεκεμβρίου 2026: πλήρωσαν 1 από 2.', '✗ ΔΟΚΙΜΗ ΒΗΤΑ: χρεωστικό υπόλοιπο 300,00' + E, '✓ ΔΟΚΙΜΗ ΑΛΦΑ', 'Σύνολο που οφείλεται: 300,00' + E].join('\n');

describe('the handler: the question is answered beside the dialogue', () => {
  it('with no dialogue: one message, no buttons, no dialogue begun, nothing stored', async () => {
    const h = harness(ROWS);
    expect(await h.say('ποιοι πλήρωσαν;')).toBe(true);
    expect(h.sent).toEqual([{ chatId: 777, text: ANSWER, buttons: null, id: 2 }]);
    expect(h.asked).toEqual([[REALM_ID, 2026, 12]]);
    expect(VS.activeSession(REALM_ID, NOW)).toBeNull();
    expect(h.saved).toEqual([]);
    expect(h.removed).toEqual([]);
  });

  it('a month by name is read; a message with an amount goes on as today', async () => {
    const h = harness([]);
    await h.say('ποιοι χρωστάνε τον Νοέμβριο;');
    expect(h.sent.map((s) => s.text)).toEqual(['Δεν υπάρχουν ενοίκια για τον Νοέμβριο 2026.']);
    expect(h.asked).toEqual([[REALM_ID, 2026, 11]]);
    // an amount: the money command it is today
    await h.say('ποιοι πλήρωσαν ενοίκιο Θήτα 350 Αύγουστος');
    expect(h.asked).toHaveLength(1);
    expect(h.sent.at(-1).text).toMatch(/^Επιβεβαιώστε: καταβολή ενοικίου — ΘΗΤΑ ΩΜΕΓΑΣ, 350,00/);
  });

  it('a waiting confirmation stays waiting: the dialogue unchanged, its buttons kept, «Ναι» still records it', async () => {
    const h = harness(ROWS);
    await h.say('ενοίκιο Θήτα 317 Αύγουστος');
    const confirmation = h.sent.at(-1);
    expect(confirmation.buttons).toEqual(['Ναι', 'Όχι']);
    const before = structuredClone(VS.activeSession(REALM_ID, NOW));
    const record = structuredClone(h.record);
    const saved = h.saved.length;
    for (const q of ['ποιοι πλήρωσαν;', 'ποιος χρωστάει', 'ποιοι δεν πλήρωσαν τον Νοέμβριο']) {
      expect(await h.say(q)).toBe(true);
    }
    expect(h.sent.slice(-3).map((s) => s.buttons)).toEqual([null, null, null]);
    expect(h.sent.at(-3).text).toBe(ANSWER);
    expect(VS.activeSession(REALM_ID, NOW)).toEqual(before);
    expect(h.record).toEqual(record);
    expect(h.saved).toHaveLength(saved);
    expect(h.removed).toEqual([]);
    // the confirmation's «Ναι»: validated, as without the questions
    expect(await h.press(confirmation.id, 'y')).toBe(true);
    expect(h.saved.at(-1)).toEqual({ outcome: 'validated', terminal: undefined });
    expect(h.sent.at(-1).text).toMatch(/^Καταγράφηκε ως δείγμα επικύρωσης/);
  });

  it('while the dialogue asks for a piece, the question is not its answer', async () => {
    const h = harness(ROWS);
    await h.say('ενοίκιο Θήτα 317');
    expect(h.sent.at(-1).text).toBe('Για ποιον μήνα;');
    const before = structuredClone(VS.activeSession(REALM_ID, NOW));
    await h.say('ποιοι πλήρωσαν τον Νοέμβριο');
    expect(h.asked).toEqual([[REALM_ID, 2026, 11]]);
    expect(VS.activeSession(REALM_ID, NOW)).toEqual(before);
    // and the next answer is the dialogue's
    await h.say('Αύγουστος');
    expect(h.sent.at(-1).text).toMatch(/^Επιβεβαιώστε: καταβολή ενοικίου — ΘΗΤΑ ΩΜΕΓΑΣ, 317,00.*Αύγουστος 2026/);
  });

  it('a voice note and a document are not the question', async () => {
    const h = harness(ROWS);
    await handleVoiceCommand(REALM, { message_id: 50, date: NOW / 1000, chat: { id: 777 }, from: { id: 1 }, document: { file_id: 'f' }, text: 'ποιοι πλήρωσαν' }, h.deps);
    await handleVoiceCommand(REALM, { message_id: 51, date: NOW / 1000, chat: { id: 777 }, from: { id: 1 }, voice: { file_id: 'v' } }, h.deps);
    expect(h.asked).toEqual([]);
  });

  it('without a reader (a wiring that hands none) the message is what it is today', async () => {
    const h = harness(ROWS);
    delete h.deps.rentsOfMonth;
    expect(await h.say('ποιοι πλήρωσαν;')).toBe(false);
    expect(h.sent).toEqual([]);
  });
});

// ── 5. the wiring: one reader more, and nothing else ────────────────────────────────

describe('the wiring: the scanner hands the dialogue a reader of the month\'s rows', () => {
  const src = read('../jobs/telegramInboxScanner.ts');
  it('the door loads rentmanager at its first use and calls botRentsOfMonth only', () => {
    expect(src).toMatch(
      /^const _botRentsOfMonth = async \(realmId: string, year: number, month: number\) =>\s*\(await import\('\.\.\/managers\/rentmanager\.js'\)\)\.botRentsOfMonth\(realmId, year, month\);$/m
    );
    expect(src.match(/_botRentsOfMonth/g)).toHaveLength(2);
    const wiring = src.slice(src.indexOf('handleVoiceCommand: (realm, msg) =>'), src.indexOf('\n  };\n}', src.indexOf('handleVoiceCommand: (realm, msg) =>')));
    expect(wiring).toMatch(/^ {8}rentsOfMonth: \(realmId, year, month\) => _botRentsOfMonth\(realmId, year, month\),?$/m);
  });
  it('the reader is a reader: botRentsOfMonth goes through the Rents list\'s own function, which writes nothing', () => {
    const rm = read('../managers/rentmanager.ts');
    const at = rm.indexOf('export async function botRentsOfMonth');
    expect(at).toBeGreaterThan(-1);
    const body = rm.slice(at, rm.indexOf('\n}\n', at));
    expect(body).toMatch(/_getRentsDataByTerm\(/);
    expect(body).not.toMatch(/_commitByTerm|_updateByTerm|findOneAndUpdate|updateOne|\.save\(|create\(/);
  });
  it('the dialogue and its handler still import no manager', () => {
    for (const f of ['../managers/voicesession.ts', '../jobs/voicecommandhandler.ts']) {
      const s = read(f);
      const from = [...s.matchAll(/from\s*['"]([^'"]+)['"]|import\s*\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1] || m[2]);
      expect(from.filter((x) => /manager|botexecution/.test(x) && !/voicesession|voiceasrclient/.test(x))).toEqual([]);
    }
  });
});
