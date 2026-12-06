import fs from 'node:fs';
import path from 'node:path';
import {
  activeMonthsOfYear,
  projectOwnerShares
} from '../utils/ownerShareProjection';

// The building page, card «Ετήσια προβολή», row «Έξοδα ιδιοκτήτη»: the share of an empty or
// owner-occupied apartment (source 'vacant' / 'owner-resident'). Every month's rows are stored
// when the month comes (D-12), so a stored month counts ONCE and a month with no row had no
// share. Only a recurring FIXED expense is projected, only while its latest stored month is the
// current one or later, and only the active months AFTER that month, from it.

const YEAR = 2026;
const term = (month, year = YEAR) => year * 1000000 + month * 10000 + 100;
const row = (expenseId, month, amount, extra = {}) => ({
  expenseId,
  term: term(month),
  amount,
  source: 'vacant',
  propertyId: 'pA',
  ...extra
});
// the page's own rule for an expense's monthly cost (BuildingDashboard `_expenseMonthlyCost`)
const monthlyCostOf = (e) =>
  e.allocationMethod === 'fixed'
    ? (e.customAllocations || []).reduce(
        (s, a) => s + (Number(a.value) || 0),
        0
      )
    : Number(e.amount) || 0;
const fixedFrom = (startMonth, endMonth, extra = {}) => ({
  _id: 'fix',
  isRecurring: true,
  amount: 100,
  startTerm: term(startMonth),
  ...(endMonth ? { endTerm: term(endMonth) } : {}),
  ...extra
});
const variable = (extra = {}) => ({
  _id: 'var',
  isRecurring: true,
  amount: 0,
  startTerm: term(1),
  ...extra
});
const oneTime = (month, extra = {}) => ({
  _id: 'one',
  isRecurring: false,
  amount: 400,
  startTerm: term(month),
  ...extra
});
// the clock before the year starts: every month of it is still to come
const BEFORE_THE_YEAR = term(12, YEAR - 1);
const project = (rows, expenses, currentTerm = BEFORE_THE_YEAR, year = YEAR) =>
  projectOwnerShares({ rows, expenses, year, currentTerm, monthlyCostOf });
const total = (r) => r.vacant + r.ownerResident;

describe('projectOwnerShares — the worked cases', () => {
  const expenses = [fixedFrom(7)]; // July–December: 6 active months

  it('one stored month of 51,24 on a fixed expense active 6 months, at a July clock → 307,44 (July’s case, unchanged)', () => {
    expect(
      total(project([row('fix', 7, 51.24)], expenses, term(7)))
    ).toBeCloseTo(307.44, 2);
  });

  it('the same at a December clock → 51,24: the months that have come held no row', () => {
    expect(
      total(project([row('fix', 7, 51.24)], expenses, term(12)))
    ).toBeCloseTo(51.24, 2);
  });

  it.each([1, 7, 9, 12])(
    'the same with all 6 months stored → 307,44 at a clock of month %i, not 1.844,64',
    (month) => {
      const rows = [7, 8, 9, 10, 11, 12].map((m) => row('fix', m, 51.24));
      expect(total(project(rows, expenses, term(month)))).toBeCloseTo(
        307.44,
        2
      );
    }
  );

  it('3 of 6 stored (51,24 · 51,24 · 60,00), at a September clock → 162,48 + 3 × 60,00 = 342,48', () => {
    const rows = [
      row('fix', 7, 51.24),
      row('fix', 8, 51.24),
      row('fix', 9, 60)
    ];
    expect(total(project(rows, expenses, term(9)))).toBeCloseTo(342.48, 2);
  });

  it('the same at a December clock → 162,48', () => {
    const rows = [
      row('fix', 7, 51.24),
      row('fix', 8, 51.24),
      row('fix', 9, 60)
    ];
    expect(total(project(rows, expenses, term(12)))).toBeCloseTo(162.48, 2);
  });

  it('the missing months take the LATEST stored month, whatever order the rows come in', () => {
    const rows = [
      row('fix', 9, 60),
      row('fix', 7, 51.24),
      row('fix', 8, 51.24)
    ];
    expect(total(project(rows, expenses))).toBeCloseTo(342.48, 2);
  });

  it('a gap before the latest stored month is not filled', () => {
    // stored: Jul 10, Sep 30; Aug holds no row → it had no share. Oct–Dec (3) take the
    // latest (Sep's 30): 10 + 30 + 3 × 30 = 130
    const rows = [row('fix', 7, 10), row('fix', 9, 30)];
    expect(total(project(rows, expenses))).toBeCloseTo(130, 2);
  });

  it('a variable expense with 4 stored months → their sum, nothing projected', () => {
    const rows = [1, 2, 3, 4].map((m, i) => row('var', m, 10 * (i + 1)));
    expect(total(project(rows, [variable()]))).toBeCloseTo(100, 2);
  });

  it('a one-time expense → its row once', () => {
    expect(total(project([row('one', 3, 40)], [oneTime(3)]))).toBeCloseTo(
      40,
      2
    );
  });

  it('two units’ rows of one month (30 + 21,24) are projected as ONE month of 51,24', () => {
    const rows = [
      row('fix', 7, 30, { propertyId: 'pA' }),
      row('fix', 7, 21.24, { propertyId: 'pB' })
    ];
    expect(total(project(rows, expenses))).toBeCloseTo(307.44, 2);
  });

  it('rows of last year are ignored for this year', () => {
    const rows = [
      { ...row('fix', 7, 51.24), term: term(7, YEAR - 1) },
      { ...row('fix', 12, 99), term: term(12, YEAR - 1) }
    ];
    expect(project(rows, expenses)).toEqual({ vacant: 0, ownerResident: 0 });
    // …and they neither count nor serve as the "latest stored month" of this year
    const mixed = [...rows, row('fix', 8, 20)];
    expect(total(project(mixed, expenses))).toBeCloseTo(20 + 4 * 20, 2);
  });

  it('rows of next year are ignored too', () => {
    const rows = [{ ...row('fix', 7, 51.24), term: term(7, YEAR + 1) }];
    expect(total(project(rows, expenses))).toBe(0);
  });
});

describe('projectOwnerShares — only after the latest stored month, only while it is the current one or later', () => {
  const expenses = [fixedFrom(7)]; // July–December

  it('the latest stored month before the current one: nothing projected, the share stopped', () => {
    // Jul 10 stored, clock August: the share is not there in August
    expect(total(project([row('fix', 7, 10)], expenses, term(8)))).toBeCloseTo(
      10,
      2
    );
  });

  it('a gap before the latest stored month is not filled, whatever the clock', () => {
    // Jul 10 and Sep 30 stored: Aug had no share. Clock September: Oct–Dec take Sep's 30
    const rows = [row('fix', 7, 10), row('fix', 9, 30)];
    expect(total(project(rows, expenses, term(9)))).toBeCloseTo(130, 2);
    expect(total(project(rows, expenses, term(1)))).toBeCloseTo(130, 2);
    // clock October: Sep is before it → nothing
    expect(total(project(rows, expenses, term(10)))).toBeCloseTo(40, 2);
  });

  it('an apartment that became empty in the current month: that row and every later active month', () => {
    const all = [fixedFrom(1)]; // active all year
    expect(total(project([row('fix', 7, 100)], all, term(7)))).toBeCloseTo(
      100 + 5 * 100,
      2
    );
  });

  it('a stored row of a month after the current one counts once and that month is not projected', () => {
    // Jan–Aug stored (Aug 20, the others 10), clock January, active all year:
    // Feb–Aug are after the clock but stored → 7 × 10 + 20, then Sep–Dec take Aug's 20
    const rows = [1, 2, 3, 4, 5, 6, 7].map((m) => row('fix', m, 10));
    rows.push(row('fix', 8, 20));
    const all = [fixedFrom(1)];
    expect(total(project(rows, all, term(1)))).toBeCloseTo(
      7 * 10 + 20 + 4 * 20,
      2
    );
  });

  it('a year before the current one projects nothing', () => {
    const rows = [row('fix', 7, 51.24)];
    expect(total(project(rows, expenses, term(1, YEAR + 1)))).toBeCloseTo(
      51.24,
      2
    );
  });

  it('a year after the current one projects the active months after its latest stored month', () => {
    const next = { ...fixedFrom(1), startTerm: term(1, YEAR + 1) };
    const rows = [{ ...row('fix', 3, 10), term: term(3, YEAR + 1) }];
    // Mar stored; Jan and Feb are before it (not filled), Apr–Dec (9) take it
    expect(total(project(rows, [next], term(12), YEAR + 1))).toBeCloseTo(
      10 + 9 * 10,
      2
    );
  });

  it('a row before the month the expense starts does not pull the earlier months in', () => {
    // active Jul–Dec; a row of March: Apr–Jun are not active months, Jul–Dec (6) are
    expect(total(project([row('fix', 3, 10)], expenses))).toBeCloseTo(
      10 + 6 * 10,
      2
    );
  });

  it('a clock that is not a term projects nothing: the stored rows only', () => {
    const rows = [row('fix', 7, 10)];
    expect(
      total(projectOwnerShares({ rows, expenses, year: YEAR, monthlyCostOf }))
    ).toBeCloseTo(10, 2);
    expect(
      total(
        projectOwnerShares({
          rows,
          expenses,
          year: YEAR,
          currentTerm: 'x',
          monthlyCostOf
        })
      )
    ).toBeCloseTo(10, 2);
  });

  it('each source takes its own rows of the latest stored month', () => {
    const rows = [
      row('fix', 7, 30, { source: 'vacant' }),
      row('fix', 8, 20, { source: 'vacant' }),
      row('fix', 8, 5, { source: 'owner-resident', propertyId: 'pB' })
    ];
    // clock August: Aug is the latest stored month and the current one; Sep–Dec (4) take it
    const r = project(rows, expenses, term(8));
    expect(r.vacant).toBeCloseTo(30 + 20 + 4 * 20, 2);
    expect(r.ownerResident).toBeCloseTo(5 + 4 * 5, 2);
    // clock September: the share stopped in August
    const stopped = project(rows, expenses, term(9));
    expect(stopped.vacant).toBeCloseTo(50, 2);
    expect(stopped.ownerResident).toBeCloseTo(5, 2);
  });
});

// The reviewer's two apartments (a fixed expense of 100 a month, empty Jan–Mar and let from
// April; the same let only Apr–Sep and empty again from October): the card used to print 800
// and 700, the truth — and the server's month-by-month figure — is 300 and 600.
describe('projectOwnerShares — an apartment that is let in between', () => {
  const all = [fixedFrom(1)];
  const rowsOf = (months) => months.map((m) => row('fix', m, 100));
  const JULY = term(7);
  const AUGUST = term(8);

  it.each([
    ['July', JULY],
    ['August', AUGUST]
  ])('empty Jan–Mar, let from April, at the %s clock → 300', (_name, clock) => {
    expect(total(project(rowsOf([1, 2, 3]), all, clock))).toBeCloseTo(300, 2);
  });

  it.each([
    ['July', JULY],
    ['August', AUGUST]
  ])(
    'empty Jan–Mar and Oct–Dec, let Apr–Sep, all six rows stored, at the %s clock → 600',
    (_name, clock) => {
      expect(
        total(project(rowsOf([1, 2, 3, 10, 11, 12]), all, clock))
      ).toBeCloseTo(600, 2);
    }
  );
});

describe('projectOwnerShares — the two sources stay apart', () => {
  it('splits the total by source: a month with a vacant 30 and an owner-resident 21,24', () => {
    const rows = [
      row('fix', 7, 30, { source: 'vacant' }),
      row('fix', 7, 21.24, { source: 'owner-resident', propertyId: 'pB' })
    ];
    const r = project(rows, [fixedFrom(7)]);
    expect(r.vacant).toBeCloseTo(30 * 6, 2);
    expect(r.ownerResident).toBeCloseTo(21.24 * 6, 2);
  });

  it('projects each source from the latest month’s own rows', () => {
    const rows = [
      row('fix', 7, 30, { source: 'vacant' }),
      row('fix', 8, 20, { source: 'vacant' }),
      row('fix', 8, 5, { source: 'owner-resident', propertyId: 'pB' })
    ];
    const r = project(rows, [fixedFrom(7)]); // Jul, Aug stored; Sep–Dec projected (4)
    expect(r.vacant).toBeCloseTo(30 + 20 + 4 * 20, 2);
    expect(r.ownerResident).toBeCloseTo(5 + 4 * 5, 2);
  });

  it('counts only the two sources of the empty-apartment share', () => {
    const rows = [
      row('fix', 7, 10, { source: 'expense' }),
      row('fix', 7, 10, { source: 'owner-fixed' }),
      row('fix', 7, 10, { source: 'repair' }),
      row('fix', 7, 10, { source: 'repair-vacant' }),
      row('fix', 7, 10, { source: undefined })
    ];
    expect(total(project(rows, [fixedFrom(7)]))).toBe(0);
  });
});

describe('projectOwnerShares — which months an expense is active in', () => {
  it('a stored row of every active month adds up to the rows, whatever the window', () => {
    const rows = [3, 4, 5, 6].map((m) => row('fix', m, 25));
    expect(total(project(rows, [fixedFrom(3, 6)]))).toBeCloseTo(100, 2);
  });

  it('projects only up to the month the expense ends', () => {
    // active Mar–Jun (4 months), Mar stored → 25 × 4
    expect(total(project([row('fix', 3, 25)], [fixedFrom(3, 6)]))).toBeCloseTo(
      100,
      2
    );
  });

  it('an expense that started in an earlier year is active from January', () => {
    const e = fixedFrom(1, 0, { startTerm: term(11, YEAR - 1) });
    expect(total(project([row('fix', 1, 10)], [e]))).toBeCloseTo(120, 2);
  });

  it('an expense that ends in a later year is active until December', () => {
    const e = fixedFrom(10, 0, { endTerm: term(5, YEAR + 1) });
    expect(total(project([row('fix', 10, 10)], [e]))).toBeCloseTo(30, 2);
  });

  it('a fixed expense whose cost is its per-unit allocations is fixed, not variable', () => {
    const e = {
      _id: 'fix',
      isRecurring: true,
      amount: 0,
      allocationMethod: 'fixed',
      customAllocations: [{ value: 40 }, { value: 10 }],
      startTerm: term(7)
    };
    expect(total(project([row('fix', 7, 5)], [e]))).toBeCloseTo(30, 2);
  });

  it('reads the legacy `recurring` spelling like the page does', () => {
    const e = { ...fixedFrom(7), isRecurring: undefined, recurring: true };
    expect(total(project([row('fix', 7, 5)], [e]))).toBeCloseTo(30, 2);
  });
});

describe('activeMonthsOfYear — the same months as the page’s _expenseActiveMonths', () => {
  // verbatim arithmetic of BuildingDashboard `_expenseActiveMonths` over `_monthsInYear`
  const pageCount = (e, currentYear) => {
    const st = Number(e.startTerm) || 0;
    const et = Number(e.endTerm) || 0;
    const startMonth = st ? Math.floor((st % 1000000) / 10000) : 1;
    const startYear = st ? Math.floor(st / 1000000) : currentYear;
    const endMonth = et ? Math.floor((et % 1000000) / 10000) : 12;
    const endYear = et ? Math.floor(et / 1000000) : currentYear;
    if (startYear > currentYear || endYear < currentYear) return 0;
    const from = startYear < currentYear ? 1 : startMonth;
    const to = endYear > currentYear ? 12 : endMonth;
    return Math.max(0, to - from + 1);
  };
  const starts = [
    undefined,
    term(1),
    term(7),
    term(12),
    term(5, 2025),
    term(2, 2027)
  ];
  const ends = [
    undefined,
    term(1),
    term(6),
    term(12),
    term(3, 2025),
    term(9, 2027)
  ];

  it.each(starts.flatMap((s) => ends.map((e) => [s, e])))(
    'start %s · end %s',
    (startTerm, endTerm) => {
      const e = { startTerm, endTerm };
      const months = activeMonthsOfYear(e, 2026);
      expect(months).toHaveLength(pageCount(e, 2026));
      // consecutive months of the year, each 1..12
      months.forEach((m, i) => {
        expect(m).toBeGreaterThanOrEqual(1);
        expect(m).toBeLessThanOrEqual(12);
        if (i) expect(m).toBe(months[i - 1] + 1);
      });
    }
  );
});

describe('projectOwnerShares — hostile input', () => {
  const expenses = [fixedFrom(7)];

  it('no owner rows, no list at all, no expenses → 0', () => {
    expect(project([], expenses)).toEqual({ vacant: 0, ownerResident: 0 });
    expect(project(undefined, expenses)).toEqual({
      vacant: 0,
      ownerResident: 0
    });
    expect(project(null, undefined)).toEqual({ vacant: 0, ownerResident: 0 });
    expect(project([row('fix', 7, 10)], undefined).vacant).toBe(10);
  });

  it('a row with no expenseId counts once, with nothing to project it from', () => {
    const r = project(
      [
        row(undefined, 7, 12),
        row(null, 8, 13),
        { term: term(9), amount: 5, source: 'vacant' }
      ],
      expenses
    );
    expect(r.vacant).toBeCloseTo(30, 2);
  });

  it('a row whose expense is gone counts once', () => {
    expect(total(project([row('gone', 7, 12)], expenses))).toBeCloseTo(12, 2);
  });

  it('an expense with no active month in the year: its rows count once, nothing is added', () => {
    const next = fixedFrom(1, 0, { startTerm: term(3, YEAR + 1) });
    const past = fixedFrom(1, 0, {
      _id: 'past',
      startTerm: term(1, YEAR - 2),
      endTerm: term(12, YEAR - 1)
    });
    expect(total(project([row('fix', 7, 10)], [next]))).toBeCloseTo(10, 2);
    expect(total(project([row('past', 7, 10)], [past]))).toBeCloseTo(10, 2);
  });

  it('amounts as text are read as numbers; unreadable ones count as 0', () => {
    const rows = [
      row('fix', 7, '51.24'),
      row('fix', 8, 'abc'),
      row('fix', 9, null),
      row('fix', 10, undefined)
    ];
    // Jul 51,24 + Aug 0 + Sep 0 + Oct 0 stored; Nov, Dec projected from Oct (0)
    expect(total(project(rows, expenses))).toBeCloseTo(51.24, 2);
    const oneMonth = project([row('fix', 7, '51.24')], expenses);
    expect(oneMonth.vacant).toBeCloseTo(307.44, 2);
  });

  it('terms as text are read as numbers; an unreadable term is ignored', () => {
    const rows = [
      { ...row('fix', 7, 10), term: String(term(7)) },
      { ...row('fix', 8, 99), term: 'x' },
      null,
      undefined
    ];
    expect(total(project(rows, expenses))).toBeCloseTo(60, 2);
  });

  it('a row of a month after the expense ended counts once and does not add projection', () => {
    const e = [fixedFrom(1, 3)]; // Jan–Mar
    const rows = [
      row('fix', 1, 10),
      row('fix', 2, 10),
      row('fix', 3, 10),
      row('fix', 5, 7)
    ];
    expect(total(project(rows, e))).toBeCloseTo(37, 2);
  });

  it('two source groups for the same expense and month are one month', () => {
    const rows = [
      row('fix', 7, 30, { source: 'vacant' }),
      row('fix', 7, 21.24, { source: 'owner-resident', propertyId: 'pB' }),
      row('fix', 8, 30, { source: 'vacant' }),
      row('fix', 8, 21.24, { source: 'owner-resident', propertyId: 'pB' })
    ];
    // Jul + Aug stored (51,24 each) and Sep–Dec projected (4 × 51,24)
    expect(total(project(rows, expenses))).toBeCloseTo(51.24 * 6, 2);
  });

  it('two expenses are projected apart', () => {
    const two = [fixedFrom(7), fixedFrom(10, 0, { _id: 'fix2' })];
    const rows = [row('fix', 7, 10), row('fix2', 10, 100)];
    // fix: 10 × 6; fix2: 100 × 3 (Oct–Dec)
    expect(total(project(rows, two))).toBeCloseTo(60 + 300, 2);
  });

  it('expense ids are compared as text (an ObjectId-like value matches its string)', () => {
    const id = { toString: () => 'fix' };
    const e = { ...fixedFrom(7), _id: id };
    expect(total(project([row('fix', 7, 10)], [e]))).toBeCloseTo(60, 2);
    expect(total(project([row(id, 7, 10)], expenses))).toBeCloseTo(60, 2);
  });

  it('does not change what it is given', () => {
    const rows = [row('fix', 7, 10)];
    const before = JSON.stringify([rows, expenses]);
    project(rows, expenses);
    expect(JSON.stringify([rows, expenses])).toBe(before);
  });
});

describe('the building page uses it', () => {
  const dashboard = fs.readFileSync(
    path.join(__dirname, '../components/buildings/BuildingDashboard.js'),
    'utf8'
  );

  it('feeds it the year’s ledger rows, the building’s expenses and the page’s own year and cost rule', () => {
    expect(dashboard).toContain(
      "import { projectOwnerShares } from '../../utils/ownerShareProjection';"
    );
    const call = dashboard.slice(
      dashboard.indexOf('projectOwnerShares({'),
      dashboard.indexOf('projectOwnerShares({') + 260
    );
    expect(call).toMatch(/rows: ownerLedgerThisYear,/);
    expect(call).toMatch(/expenses: building\?\.expenses,/);
    expect(call).toMatch(/year: currentYear,\s*currentTerm,/);
    expect(call).toMatch(/monthlyCostOf: _expenseMonthlyCost/);
  });

  it('no longer multiplies a stored row by the months its expense is active', () => {
    expect(dashboard).not.toContain('_projectOwnerShare');
  });

  it('keeps the three cells adding up: the two kinds come from the one projection', () => {
    expect(dashboard).toMatch(
      /const \{\s*vacant: vacantShareEksoda,\s*ownerResident: ownerResidentEksoda\s*\} =\s*projectOwnerShares\(/
    );
    expect(dashboard).toContain(
      'const vacantOwnerResidentEksoda = ownerResidentEksoda + vacantShareEksoda;'
    );
  });
});
