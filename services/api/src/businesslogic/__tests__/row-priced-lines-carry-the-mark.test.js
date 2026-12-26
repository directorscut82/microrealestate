// A building line priced from a unit's stored row of an expense says so: `fromRow: true`
// (L1B-1). The rule that will let a closed month follow a bill that changed later needs
// to know, of every line a closed rent holds, that it stands for exactly one (unit,
// expense, month) — never matched by name or by amount. A closed rent is never rewritten,
// so only a line stored WITH the mark can ever be followed: the mark ships first, alone,
// and nothing reads it yet.
//
// Marked: a line of a unit's row for its own month (a typed figure, or a bill's row of a
// fixed expense), and a share carried in from a closed month (`forTerm`). Never: a
// repair's line, a fixed expense billed live (no row), a row that lacks the expense id.
//
// Plain-import pattern, as building-charge-carried.test.js.
import { jest } from '@jest/globals';
import * as Contract from '../../managers/contract.js';
import { coverRows, heldLinesOf } from '../carriedshares.js';
import { _botAppendOnlyDiff } from '../../managers/rentmanager.js';

const term = (yyyymm) => Number(`${yyyymm}0100`);
const JUL = term(202607);
const AUG = term(202608);
const SEP = term(202609);
const OCT = term(202610);
const NOV = term(202611);
const DEC = term(202612);
const JAN = term(202701);
const FEB = term(202702);

const at = (iso) => jest.useFakeTimers().setSystemTime(new Date(iso));
afterEach(() => jest.useRealTimers());
const MID_NOVEMBER = '2026-11-15T12:00:00Z';

function unitOf(id, begin = '2026-07-01', end = '2027-06-30', rent = 400) {
  return {
    propertyId: id,
    rent,
    expenses: [],
    entryDate: new Date(`${begin}T00:00:00Z`),
    exitDate: new Date(`${end}T23:59:59Z`),
    property: { name: `Apt ${id}`, price: rent }
  };
}

const variable = (id, name, type) => ({
  _id: id,
  name,
  type,
  amount: 0,
  allocationMethod: 'general_thousandths',
  isRecurring: true,
  startTerm: 2026010100,
  customAllocations: []
});
const POWER = variable('power', 'Common power', 'electricity_common');
const WATER = variable('water', 'Water', 'water_common');
const cleaning = (amount, method = 'general_thousandths') => ({
  ...variable('cleaning', 'Cleaning', 'cleaning'),
  amount,
  allocationMethod: method
});

function building({
  A = [],
  B = [],
  expenses = [POWER, WATER],
  unitIds = {}
} = {}) {
  const unit = (id, rows) => ({
    _id: `unit-${id}`,
    propertyId: id in unitIds ? unitIds[id] : id,
    atakNumber: '01234567890',
    isManaged: true,
    surface: 80,
    generalThousandths: 500,
    heatingThousandths: 0,
    elevatorThousandths: 0,
    owners: [],
    monthlyCharges: rows
  });
  return {
    _id: 'building1',
    name: 'Building 1',
    atakPrefix: '011172',
    units: [unit('A', A), unit('B', B)],
    expenses,
    address: {},
    blockStreets: [],
    hasElevator: false,
    hasCentralHeating: false,
    contractors: [],
    repairs: []
  };
}

let created = 0;
// a stored row as the driver gives it back: `extra` may overwrite any key with any value
const row = (month, amount, expense = POWER, extra = {}) => ({
  _id: `row-${String(++created).padStart(5, '0')}`,
  term: month,
  amount,
  description: expense.name,
  expenseId: expense._id,
  repairId: null,
  ...extra
});
const marked = (month, amount, expense = POWER, extra = {}) =>
  row(month, amount, expense, { carry: true, ...extra });

// July to October closed, November current, nothing paid
function lease({
  units = [unitOf('A')],
  rows = {},
  today = MID_NOVEMBER,
  ...more
} = {}) {
  at(today);
  return Contract.create({
    begin: Date.parse('2026-07-01T00:00:00Z'),
    end: Date.parse('2027-06-30T23:59:59Z'),
    frequency: 'months',
    properties: units,
    buildings: [building(rows)],
    ...more
  });
}
// a save of the building (or of the tenant): every month priced again
const recompute = (c, rows = {}, more = {}) =>
  Contract.update(c, {
    properties: c.properties,
    buildings: [building(rows)],
    ...more
  });
const rentOf = (c, month) => c.rents.find((r) => r.term === month);
const linesOf = (c, month) => rentOf(c, month).buildingCharges;
const cash = (amount, date = '15/11/2026') => ({
  payments: [{ amount, type: 'cash', date, reference: '' }]
});
const payInFull = (c, month, date) =>
  Contract.payTerm(
    c,
    String(month),
    cash(rentOf(c, month).total.grandTotal, date)
  );
const copy = (v) => JSON.parse(JSON.stringify(v));
// the ledger as the code before the mark stored it
const withoutMark = (v) =>
  JSON.parse(JSON.stringify(v, (k, x) => (k === 'fromRow' ? undefined : x)));
const marks = (c) =>
  c.rents.flatMap((r) =>
    (r.buildingCharges || []).filter((l) => 'fromRow' in l)
  );

describe('the mark is on exactly the lines priced from a unit’s row of an expense', () => {
  const base = {
    buildingName: 'Building 1',
    propertyId: 'A'
  };
  it.each([
    [
      'a κυμαινόμενο expense with a typed row, own month: yes',
      { A: [row(NOV, 30)] },
      NOV,
      [
        {
          ...base,
          description: 'Common power',
          amount: 30,
          type: 'electricity_common',
          expenseId: 'power',
          fromRow: true
        }
      ]
    ],
    [
      'the same, carried into the next open month: yes',
      { A: [marked(OCT, 30)] },
      NOV,
      [
        {
          ...base,
          description: 'Common power',
          amount: 30,
          type: 'electricity_common',
          expenseId: 'power',
          forTerm: OCT,
          fromRow: true
        }
      ]
    ],
    [
      'a fixed expense billed live (no row): no',
      { expenses: [cleaning(100)] },
      NOV,
      [
        {
          ...base,
          description: 'Cleaning',
          amount: 50,
          type: 'cleaning',
          expenseId: 'cleaning'
        }
      ]
    ],
    [
      'a fixed expense whose month holds a bill’s row: yes (and no live line beside it)',
      { expenses: [cleaning(100)], A: [row(NOV, 70, cleaning(100))] },
      NOV,
      [
        {
          ...base,
          description: 'Cleaning',
          amount: 70,
          type: 'cleaning',
          expenseId: 'cleaning',
          fromRow: true
        }
      ]
    ],
    [
      'a repair: no',
      {
        A: [
          row(NOV, 60, POWER, {
            expenseId: null,
            repairId: 'repair-1',
            description: 'Repair: roof'
          })
        ]
      },
      NOV,
      [
        {
          ...base,
          description: 'Repair: roof',
          amount: 60,
          type: 'repair',
          repairId: 'repair-1'
        }
      ]
    ],
    [
      'a manual charge (no expense id): no',
      { A: [row(NOV, 25, POWER, { expenseId: null, description: 'Manual' })] },
      NOV,
      [{ ...base, description: 'Manual', amount: 25, type: 'monthly_charge' }]
    ],
    [
      'a legacy row without ids: no',
      {
        A: [{ _id: 'legacy-1', term: NOV, amount: 15, description: 'Old line' }]
      },
      NOV,
      [{ ...base, description: 'Old line', amount: 15, type: 'monthly_charge' }]
    ]
  ])('%s', (_name, rows, month, expected) => {
    const c = lease();
    const now = recompute(c, rows);
    // whole lines: a key more or less is a failure
    expect(linesOf(now, month)).toStrictEqual(expected);
  });

  it('a lease priced for the first time marks every month’s own row, closed months too', () => {
    const c = lease({ rows: { A: [row(SEP, 30), row(NOV, 31, WATER)] } });
    expect(linesOf(c, SEP).map((l) => l.fromRow)).toEqual([true]);
    expect(linesOf(c, NOV).map((l) => l.fromRow)).toEqual([true]);
  });

  it('two units, a row on each and a live fixed expense: the rows’ lines only', () => {
    const c = lease({ units: [unitOf('A'), unitOf('B')] });
    const now = recompute(c, {
      A: [row(NOV, 30)],
      B: [row(NOV, 40, WATER)],
      expenses: [POWER, WATER, cleaning(100)]
    });
    expect(
      linesOf(now, NOV).map((l) => [l.propertyId, l.expenseId, l.fromRow])
    ).toEqual([
      ['A', 'power', true],
      ['A', 'cleaning', undefined],
      ['B', 'water', true],
      ['B', 'cleaning', undefined]
    ]);
  });
});

// The rule book's hostile shapes, for M1's condition. Rows are given as the driver hands
// them back (no schema in between).
describe('hostile rows: the mark follows what the line says it is, nothing else', () => {
  const ownLine = (rowShape, rows = {}) => {
    const c = lease();
    const now = recompute(c, { ...rows, A: [rowShape] });
    return linesOf(now, NOV);
  };
  it.each([
    ['null', null],
    ['an empty text', ''],
    ['0', 0],
    ['false', false]
  ])(
    'an expense id that is %s: the line has no expense id and no mark',
    (_n, value) => {
      const lines = ownLine(row(NOV, 30, POWER, { expenseId: value }));
      expect(lines).toHaveLength(1);
      expect(lines[0]).not.toHaveProperty('expenseId');
      expect(lines[0]).not.toHaveProperty('fromRow');
    }
  );
  it('an expense id that is absent: no mark', () => {
    const { expenseId: _e, ...shape } = row(NOV, 30);
    const lines = ownLine(shape);
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toHaveProperty('fromRow');
  });
  it.each([
    ['a number', 7, '7'],
    ['an id in another letter case', 'POWER', 'POWER'],
    ['an expense that no longer exists', 'gone', 'gone']
  ])(
    'an expense id that is %s: the line names it as text, and is marked',
    (_n, value, named) => {
      const lines = ownLine(row(NOV, 30, POWER, { expenseId: value }));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        expenseId: named,
        propertyId: 'A',
        fromRow: true
      });
    }
  );
  it('a row with BOTH a repair id and an expense id is a repair: no mark', () => {
    const lines = ownLine(row(NOV, 30, POWER, { repairId: 'repair-9' }));
    expect(lines).toStrictEqual([
      {
        description: 'Common power',
        amount: 30,
        buildingName: 'Building 1',
        type: 'repair',
        propertyId: 'A',
        repairId: 'repair-9'
      }
    ]);
  });
  it.each([
    ['0', 0],
    ['negative', -12],
    ['text', '30'],
    ['null', null]
  ])(
    'an amount that is %s: the line is priced as before, and it is still the row’s',
    (_n, amount) => {
      const lines = ownLine(row(NOV, amount));
      expect(lines).toHaveLength(1);
      expect(lines[0].amount).toBe(amount);
      expect(lines[0].fromRow).toBe(true);
    }
  );
  it.each([
    ['0', 0],
    ['negative', -12],
    ['text', 'abc']
  ])(
    'a carried share whose amount is %s is not carried (as before), so nothing is marked',
    (_n, amount) => {
      const c = lease();
      const now = recompute(c, { A: [marked(OCT, amount)] });
      expect(linesOf(now, NOV)).toEqual([]);
    }
  );
  it('a carried share whose amount is text that reads as a number is carried as that number, marked', () => {
    const c = lease();
    const now = recompute(c, { A: [marked(OCT, '30')] });
    expect(linesOf(now, NOV)).toMatchObject([
      { amount: 30, forTerm: OCT, fromRow: true }
    ]);
  });
  it.each([
    ['null', null],
    ['an empty text', ''],
    ['absent', undefined]
  ])(
    'a unit whose property id is %s: no line at all, so no mark',
    (_n, value) => {
      const unit = unitOf('A');
      if (value === undefined) delete unit.propertyId;
      else unit.propertyId = value;
      const c = lease({ units: [unit] });
      const now = Contract.update(c, {
        properties: c.properties,
        buildings: [building({ A: [row(NOV, 30)], unitIds: { A: value } })]
      });
      expect(linesOf(now, NOV)).toEqual([]);
    }
  );
  it('a unit whose property id is a number: the line names it as text, and is marked', () => {
    const unit = { ...unitOf('A'), propertyId: 5 };
    const c = lease({ units: [unit] });
    const now = Contract.update(c, {
      properties: c.properties,
      buildings: [building({ A: [row(NOV, 30)], unitIds: { A: 5 } })]
    });
    expect(linesOf(now, NOV)).toMatchObject([
      { propertyId: '5', expenseId: 'power', fromRow: true }
    ]);
  });
  it('a stored line that already says `fromRow` in another spelling is restored as stored when its month is closed', () => {
    const c = lease({ rows: { A: [row(SEP, 30)] } });
    c.rents.find((r) => r.term === SEP).buildingCharges[0].fromRow = 'yes';
    const before = JSON.stringify(rentOf(c, SEP));
    const now = recompute(c, { A: [row(SEP, 30)] });
    expect(JSON.stringify(rentOf(now, SEP))).toBe(before);
  });
});

describe('a closed rent is never rewritten; one that closes later keeps its marks', () => {
  // the operations a ledger goes through after the change
  const operations = [
    ['a building save', (c, rows) => recompute(c, rows), false],
    [
      'a payment of the next month',
      (c, rows) => {
        const priced = recompute(c, rows);
        return Contract.payTerm(priced, String(DEC), cash(10, '16/11/2026'));
      },
      false
    ],
    [
      'an update of the lease (discount)',
      (c, rows) => recompute(c, rows, { discount: 5 }),
      false
    ],
    [
      'a termination',
      (c, rows) =>
        recompute(c, rows, { termination: new Date('2026-12-31T23:59:59Z') }),
      false
    ],
    [
      'an extension',
      (c, rows) =>
        recompute(c, rows, { end: Date.parse('2027-12-31T23:59:59Z') }),
      false
    ],
    // a month added before the first carries its balance into every later month: the
    // totals' balance and grand total move, as they always did; nothing else does
    [
      'the begin date moved earlier',
      (c, rows) =>
        recompute(c, rows, {
          begin: Date.parse('2026-06-01T00:00:00Z'),
          properties: [unitOf('A', '2026-06-01')]
        }),
      true
    ],
    [
      'the begin date moved later and back',
      (c, rows) => {
        const later = recompute(c, rows, {
          begin: Date.parse('2026-08-01T00:00:00Z')
        });
        return recompute(later, rows, {
          begin: Date.parse('2026-07-01T00:00:00Z')
        });
      },
      false
    ]
  ];
  const rows = {
    A: [row(SEP, 30), row(NOV, 20), marked(OCT, 31, WATER)],
    expenses: [POWER, WATER, cleaning(100)]
  };
  // September and November priced from their rows; October's share arrives after October
  // closed and goes on November; November is then paid in full
  const novemberClosed = () => {
    const c = lease({
      rows: { ...rows, A: rows.A.filter((r) => r.term !== OCT) }
    });
    return payInFull(recompute(c, rows), NOV);
  };
  const asStored = (rent, balanceMoves) => {
    if (!rent) return rent;
    const out = copy(rent);
    if (balanceMoves) {
      delete out.total.balance;
      delete out.total.grandTotal;
    }
    return JSON.stringify(out);
  };

  it.each(operations)(
    'stored closed by the code before the mark: byte-identical after %s',
    (_n, op, balanceMoves) => {
      // what `nas` stored
      const stored = withoutMark(novemberClosed());
      const closedBefore = [JUL, AUG, SEP, OCT, NOV]
        // July is dropped and priced anew when the lease starts later
        .filter(
          (m) => !(_n === 'the begin date moved later and back' && m === JUL)
        )
        .map((m) => [m, asStored(rentOf(stored, m), balanceMoves)]);
      const after = op(copy(stored), rows);
      closedBefore.forEach(([m, before]) =>
        expect([m, asStored(rentOf(after, m), balanceMoves)]).toEqual([
          m,
          before
        ])
      );
      // nothing closed gains a mark
      expect(
        [JUL, AUG, SEP, OCT, NOV].flatMap((m) =>
          (rentOf(after, m)?.buildingCharges || []).filter(
            (l) => 'fromRow' in l
          )
        )
      ).toEqual([]);
    }
  );

  it.each(operations)(
    'closed after the change: its marks are kept through %s',
    (_n, op, balanceMoves) => {
      const priced = novemberClosed();
      // November closed with its own row (marked), the live fixed line, and October's share
      expect(
        linesOf(priced, NOV).map((l) => [l.expenseId, l.forTerm, l.fromRow])
      ).toEqual([
        ['power', undefined, true],
        ['cleaning', undefined, undefined],
        ['water', OCT, true]
      ]);
      const closed = [SEP, NOV].map((m) => [
        m,
        asStored(rentOf(priced, m), balanceMoves)
      ]);
      const after = op(copy(priced), rows);
      closed.forEach(([m, before]) =>
        expect([m, asStored(rentOf(after, m), balanceMoves)]).toEqual([
          m,
          before
        ])
      );
      expect(linesOf(after, NOV).map((l) => l.fromRow)).toEqual([
        true,
        undefined,
        true
      ]);
    }
  );

  it('the next month, priced again after November closed, marks its own rows', () => {
    const now = recompute(novemberClosed(), {
      ...rows,
      A: [...rows.A, row(DEC, 12)]
    });
    expect(linesOf(now, DEC).map((l) => [l.expenseId, l.fromRow])).toEqual([
      ['power', true],
      ['cleaning', undefined]
    ]);
  });
});

describe('what reads the lines answers the same with and without the mark', () => {
  it('coverRows: the same rows covered by the same lines, and the same rows in doubt', () => {
    const c = payInFull(
      lease({
        units: [unitOf('A'), unitOf('B')],
        rows: {
          A: [row(SEP, 30), marked(OCT, 31)],
          B: [row(SEP, 30), marked(OCT, 20, WATER)]
        }
      }),
      NOV
    );
    expect(marks(c).length).toBeGreaterThan(0);
    const shares = ['A', 'B'].flatMap((u) =>
      [row(SEP, 30), row(OCT, 31), row(OCT, 20, WATER)].map((r) => ({
        propertyId: u,
        expenseId: r.expenseId,
        month: r.term,
        description: r.description,
        buildingName: 'Building 1',
        marked: true,
        held: true,
        created: r._id
      }))
    );
    const answer = (rents) => {
      const held = heldLinesOf(rents);
      const { covered, unsure } = coverRows(
        shares,
        held,
        new Set(['power', 'water']),
        {
          tenantUnits: new Set(['A', 'B'])
        }
      );
      return {
        held,
        covered: shares.map((s) =>
          covered.has(s) ? held.indexOf(covered.get(s)) : -1
        ),
        unsure: shares.map((s) => unsure.has(s))
      };
    };
    expect(answer(c.rents)).toEqual(answer(withoutMark(c.rents)));
  });
});

// The bot's payment check compares the stored ledger with the one priced again: the mark
// arriving on a month stored before it is tolerated, as the ids were; nothing else is.
describe('a bot payment on a ledger stored before the mark', () => {
  const added = { amount: 10, date: '15/11/2026', type: 'cash' };
  const botPayment = {
    ...added,
    reference: 'Telegram',
    description: '',
    promo: 0,
    notepromo: '',
    extracharge: 0,
    noteextracharge: ''
  };
  const stored = () => {
    const c = lease({ rows: { A: [row(SEP, 30), row(DEC, 30)] } });
    return withoutMark(c);
  };
  const paid = (c) =>
    copy(
      Contract.payTerm(copy(c), String(NOV), {
        payments: [botPayment],
        debts: [],
        discounts: [],
        description: ''
      }).rents
    );

  it('is not refused: December gains the mark, and that is the only other key that moves', () => {
    const c = stored();
    const after = paid(c);
    expect(linesOf({ rents: after }, DEC)[0].fromRow).toBe(true);
    expect(_botAppendOnlyDiff(c.rents, after, NOV, added)).toBeNull();
  });
  it('a second bot payment on the same ledger (the first wrote no line) is not refused either', () => {
    // the bot writes the payment and the totals only: the mark is stored by the next save
    const c = stored();
    const first = paid(c);
    const written = copy(c);
    written.rents = c.rents.map((r, i) =>
      r.term === NOV
        ? { ...r, payments: first[i].payments, total: first[i].total }
        : { ...r, total: first[i].total }
    );
    const second = copy(
      Contract.payTerm(copy(written), String(NOV), {
        payments: [...first.find((r) => r.term === NOV).payments, botPayment],
        debts: [],
        discounts: [],
        description: ''
      }).rents
    );
    expect(_botAppendOnlyDiff(written.rents, second, NOV, added)).toBeNull();
  });
  it.each([
    [
      'the mark is gone (stored true, priced absent)',
      (b, a) => {
        b.fromRow = true;
        delete a.fromRow;
      }
    ],
    [
      'stored true, priced false',
      (b, a) => {
        b.fromRow = true;
        a.fromRow = false;
      }
    ],
    [
      'priced false',
      (_b, a) => {
        a.fromRow = false;
      }
    ],
    [
      'priced as text',
      (_b, a) => {
        a.fromRow = 'true';
      }
    ],
    [
      'priced as 1',
      (_b, a) => {
        a.fromRow = 1;
      }
    ],
    [
      'stored null, priced true',
      (b, a) => {
        b.fromRow = null;
        a.fromRow = true;
      }
    ],
    [
      'stored false, priced true',
      (b, a) => {
        b.fromRow = false;
        a.fromRow = true;
      }
    ],
    [
      'the mark arrives and the amount moves',
      (_b, a) => {
        a.fromRow = true;
        a.amount = 31;
      }
    ]
  ])('%s: refused, as any other difference', (_n, change) => {
    const c = stored();
    const after = paid(c);
    const b = linesOf(c, DEC)[0];
    const a = linesOf({ rents: after }, DEC)[0];
    delete a.fromRow;
    change(b, a);
    expect(_botAppendOnlyDiff(c.rents, after, NOV, added)).toMatch(
      /^rents\.5\.buildingCharges\.0\./
    );
  });
});

// Random histories on the real model: bills (typed figures, fixed bills' rows, repairs,
// manual rows), method and occupancy changes, payments that close months, begin dates
// moved, terminations, extensions, months going by. After every step: every line of a
// month priced in that step is marked exactly when it was priced from a row; a closed
// month's lines never change. (That the ledger without the mark is the one the code
// before it stores is measured by running these histories on both versions.)
describe('whatever happens (200 histories)', () => {
  it('the mark is on exactly the row-priced lines of every month priced, and a closed month never changes', () => {
    let seed = 20261226;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
    const months = [JUL, AUG, SEP, OCT, NOV, DEC, JAN, FEB];
    const clock = ['2026-11-15', '2026-12-15', '2027-01-15', '2027-02-15'];
    const termOf = (day) => Number(`${day.slice(0, 7).replace('-', '')}0100`);
    const dateOf = (day) =>
      `${day.slice(8, 10)}/${day.slice(5, 7)}/${day.slice(0, 4)}`;
    const reached = {
      own: 0,
      carried: 0,
      live: 0,
      repair: 0,
      manual: 0,
      closedChecked: 0,
      payments: 0,
      refused: 0
    };
    for (let n = 0; n < 200; n++) {
      let today = 0;
      const units = rnd() < 0.5 ? ['A', 'B'] : ['A'];
      const rows = { A: [], B: [] };
      const st = {
        begin: '2026-07-01',
        end: '2027-06-30',
        termination: null,
        exitA: '2027-06-30',
        method: 'general_thousandths',
        fixed: 100
      };
      const expenses = () => [POWER, WATER, cleaning(st.fixed, st.method)];
      const properties = () =>
        units.map((u) =>
          unitOf(
            u,
            u === 'A' ? st.begin : '2026-07-01',
            u === 'A' ? st.exitA : st.end
          )
        );
      const world = () => ({
        A: copy(rows.A),
        B: copy(rows.B),
        expenses: expenses()
      });
      const addRow = () => {
        const u = pick(units);
        const month = pick(months);
        const kind = pick([
          'typed',
          'typed',
          'marked',
          'fixedBill',
          'repair',
          'manual',
          'retype',
          'drop'
        ]);
        const list = rows[u];
        if (kind === 'typed')
          list.push(
            row(month, 10 + Math.floor(rnd() * 50), pick([POWER, WATER]))
          );
        else if (kind === 'marked')
          list.push(
            marked(month, 10 + Math.floor(rnd() * 50), pick([POWER, WATER]))
          );
        else if (kind === 'fixedBill')
          list.push(
            marked(month, 40 + Math.floor(rnd() * 40), cleaning(st.fixed))
          );
        else if (kind === 'repair')
          list.push(
            row(month, 60, POWER, {
              expenseId: null,
              repairId: `repair-${n}`,
              description: 'Repair'
            })
          );
        else if (kind === 'manual')
          list.push(
            row(month, 5, POWER, { expenseId: null, description: 'Manual' })
          );
        else if (kind === 'retype' && list.length)
          pick(list).amount = Math.floor(rnd() * 80) - 5;
        else if (kind === 'drop' && list.length)
          list.splice(Math.floor(rnd() * list.length), 1);
      };
      for (let i = Math.floor(rnd() * 4); i > 0; i--) addRow();
      at(`${clock[today]}T12:00:00Z`);
      let c = Contract.create({
        begin: Date.parse(`${st.begin}T00:00:00Z`),
        end: Date.parse(`${st.end}T23:59:59Z`),
        frequency: 'months',
        properties: properties(),
        buildings: [building(world())]
      });
      const priceAgain = (contract) =>
        Contract.update(contract, {
          begin: Date.parse(`${st.begin}T00:00:00Z`),
          end: Date.parse(`${st.end}T23:59:59Z`),
          termination: st.termination
            ? new Date(`${st.termination}T23:59:59Z`)
            : undefined,
          properties: properties(),
          buildings: [building(world())]
        });
      const isClosed = (r, current) =>
        r.term < current ||
        (r.term === current &&
          r.total.grandTotal > 0 &&
          r.total.payment >= r.total.grandTotal - 0.01);
      const check = (before, after, where, paidTerm, balanceMoves) => {
        const current = termOf(clock[today]);
        const rowsNow = world();
        after.rents.forEach((r) => {
          const was = before?.rents.find((x) => x.term === r.term);
          if (was && isClosed(was, current) && isClosed(r, current)) {
            reached.closedChecked++;
            expect([where, r.term, JSON.stringify(r.buildingCharges)]).toEqual([
              where,
              r.term,
              JSON.stringify(was.buildingCharges)
            ]);
            // (a payment moves its month and the totals after it; a begin date moved, the
            // balances: the lines never)
            if (
              !balanceMoves &&
              (paidTerm === undefined || r.term < paidTerm)
            ) {
              expect([where, r.term, JSON.stringify(r)]).toEqual([
                where,
                r.term,
                JSON.stringify(was)
              ]);
            }
            return;
          }
          if (was && isClosed(was, current)) return; // re-opened by this step's own payment
          (r.buildingCharges || []).forEach((l, i) => {
            const fromRow =
              l.forTerm !== undefined ||
              (!l.repairId &&
                !!l.expenseId &&
                !!l.propertyId &&
                (rowsNow[l.propertyId] || []).some(
                  (x) =>
                    x.term === r.term &&
                    !x.repairId &&
                    String(x.expenseId) === l.expenseId
                ));
            if (l.forTerm !== undefined) reached.carried++;
            else if (l.repairId) reached.repair++;
            else if (!l.expenseId) reached.manual++;
            else if (fromRow) reached.own++;
            else reached.live++;
            expect([where, r.term, i, l.fromRow]).toEqual([
              where,
              r.term,
              i,
              fromRow ? true : undefined
            ]);
          });
        });
      };
      check(null, c, `${n}: first`);
      for (let step = 0; step < 10; step++) {
        const before = copy(c);
        const what = pick([
          'rows',
          'rows',
          'pay',
          'pay',
          'method',
          'exit',
          'begin',
          'terminate',
          'extend',
          'clock'
        ]);
        let paidTerm;
        const was = { st: copy(st), rows: copy(rows), today };
        try {
          if (what === 'rows') {
            addRow();
            c = priceAgain(c);
          } else if (what === 'pay') {
            const current = termOf(clock[today]);
            const open = c.rents.filter((r) => r.term <= current);
            if (!open.length) continue;
            const r = rnd() < 0.7 ? open[open.length - 1] : pick(open);
            paidTerm = r.term;
            reached.payments++;
            const amount =
              rnd() < 0.7 ? r.total.grandTotal : Math.floor(rnd() * 100);
            c = Contract.payTerm(
              c,
              String(r.term),
              cash(amount, dateOf(clock[today]))
            );
            // the save after a payment prices the ledger as it is stored
            c = copy(c);
          } else if (what === 'method') {
            st.method = st.method === 'equal' ? 'general_thousandths' : 'equal';
            st.fixed = pick([0, 60, 100]);
            c = priceAgain(c);
          } else if (what === 'exit') {
            st.exitA = pick(['2026-09-30', '2026-12-31', '2027-06-30']);
            c = priceAgain(c);
          } else if (what === 'begin') {
            st.begin = pick(['2026-07-01', '2026-08-01', '2026-09-01']);
            c = priceAgain(c);
          } else if (what === 'terminate') {
            st.termination = st.termination
              ? null
              : pick(['2026-12-31', '2027-01-31']);
            c = priceAgain(c);
          } else if (what === 'extend') {
            st.end = st.end === '2027-06-30' ? '2027-12-31' : '2027-06-30';
            c = priceAgain(c);
          } else if (what === 'clock') {
            if (today === clock.length - 1) continue;
            today++;
            at(`${clock[today]}T12:00:00Z`);
            c = priceAgain(c);
          }
        } catch (error) {
          // a save the app refuses (a payment outside the new dates…): nothing is written
          if (error?.el !== true) throw error;
          reached.refused++;
          Object.assign(st, was.st);
          rows.A = was.rows.A;
          rows.B = was.rows.B;
          today = was.today;
          at(`${clock[today]}T12:00:00Z`);
          c = before;
          continue;
        }
        check(before, c, `${n}.${step}: ${what}`, paidTerm, what === 'begin');
        c = copy(c);
      }
    }
    // every kind of line was met, many times
    Object.entries(reached)
      .filter(([k]) => k !== 'refused')
      .forEach(([k, v]) => expect([k, v > 50]).toEqual([k, true]));
    console.log(`[row-priced mark] ${JSON.stringify(reached)}`);
  });
});
