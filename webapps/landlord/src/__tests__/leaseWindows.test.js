// A lease made longer (or shorter, or begun earlier or later) in the tenant's form moves
// the apartments' own occupancy windows with it, as far as they had reached the old date.
//
// The tenant's form kept each apartment's «occupancy ends» at the stored date. The
// engine bills a month only inside the apartment's window, so the months a later end
// date added billed nothing: the form showed «3 μήνες αυτής της μίσθωσης θα χρεωθούν
// 0 €», offered a button to fix it, and saved anyway. The rule is one pure function; the
// form writes what it returns.
import {
  followLeaseDates,
  givenWindow,
  isCompleteDate,
  loadWindowState,
  rememberLeaseDates
} from '../utils/leaseWindows';

const apartment = (entryDate, exitDate, expenses) => ({
  _id: 'p',
  rent: 500,
  entryDate,
  exitDate,
  ...(expenses ? { expenses } : {})
});
const expense = (beginDate, endDate) => ({
  title: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  amount: 10,
  beginDate,
  endDate
});

// The form gives every apartment and expense a `key`; the fixtures get theirs here.
const keyed = (properties) =>
  Array.isArray(properties)
    ? properties.map((property, i) =>
        property && typeof property === 'object'
          ? {
              ...property,
              key: property.key ?? `p${i}`,
              ...(Array.isArray(property.expenses)
                ? {
                    expenses: property.expenses.map((e, j) =>
                      e && typeof e === 'object'
                        ? { ...e, key: e.key ?? `p${i}e${j}` }
                        : e
                    )
                  }
                : {})
            }
          : property
      )
    : properties;

// The edits of a form loaded with `loaded` (the lease dates it was opened with, `previous`
// when omitted) when its lease goes from `previous` to `next`: the first change.
const editsOf = (properties, previous, next, loaded = previous) => {
  const items = keyed(properties);
  return followLeaseDates(loadWindowState(items, loaded), items, previous, next)
    .edits;
};

const LEASE = { beginDate: '2026-10-01', endDate: '2026-12-31' };
const later = { ...LEASE, endDate: '2027-12-31' };

const deepFreeze = (value) => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

describe('the end date of the lease changes', () => {
  it('moves an apartment whose window reached the old end to the new end', () => {
    const properties = [apartment('2026-10-01', '2026-12-31')];
    expect(editsOf(properties, LEASE, later)).toEqual([
      { name: 'properties.0.exitDate', value: '2027-12-31' }
    ]);
  });

  it('does the same when the lease is made shorter', () => {
    const properties = [apartment('2026-10-01', '2026-12-31')];
    expect(
      editsOf(properties, LEASE, { ...LEASE, endDate: '2026-11-30' })
    ).toEqual([{ name: 'properties.0.exitDate', value: '2026-11-30' }]);
  });

  it.each([
    ['the same day', '2026-12-31', true],
    ['another day of the same month', '2026-12-15', true],
    ['the first day of the same month', '2026-12-01', true],
    ['a month after the old end', '2027-01-20', true],
    ['the last day of the month before', '2026-11-30', false],
    ['two months before', '2026-10-31', false]
  ])(
    'the month is the unit: a window ending %s',
    (_name, exitDate, follows) => {
      const edits = editsOf([apartment('2026-10-01', exitDate)], LEASE, later);
      expect(edits).toEqual(
        follows ? [{ name: 'properties.0.exitDate', value: '2027-12-31' }] : []
      );
    }
  );

  it('leaves a window the landlord made narrower alone, and moves the others', () => {
    const properties = [
      apartment('2026-10-01', '2026-10-31'),
      apartment('2026-10-01', '2026-12-31'),
      apartment('2026-10-01', '2026-11-30')
    ];
    expect(editsOf(properties, LEASE, later)).toEqual([
      { name: 'properties.1.exitDate', value: '2027-12-31' }
    ]);
  });

  it('moves the expenses that ended in the month of the apartment’s previous exit or later', () => {
    const properties = [
      apartment('2026-10-01', '2026-12-31', [
        expense('2026-10-01', '2026-12-31'),
        expense('2026-10-01', '2026-11-30'),
        expense('2026-10-01', '2026-12-10'),
        expense('2026-10-01', '2027-02-01')
      ])
    ];
    expect(editsOf(properties, LEASE, later)).toEqual([
      { name: 'properties.0.exitDate', value: '2027-12-31' },
      { name: 'properties.0.expenses.0.endDate', value: '2027-12-31' },
      { name: 'properties.0.expenses.2.endDate', value: '2027-12-31' },
      { name: 'properties.0.expenses.3.endDate', value: '2027-12-31' }
    ]);
  });

  it('compares an expense with the apartment’s own previous exit, not the lease’s end', () => {
    // the apartment left in November: an expense that ran to the end of November ran to
    // ITS end, but the apartment is not moved, so neither is the expense
    const properties = [
      apartment('2026-10-01', '2026-11-30', [
        expense('2026-10-01', '2026-11-30')
      ])
    ];
    expect(editsOf(properties, LEASE, later)).toEqual([]);
  });

  it('leaves an expense with no end date, and one that is not a date, alone', () => {
    const properties = [
      apartment('2026-10-01', '2026-12-31', [
        expense('2026-10-01', ''),
        expense('2026-10-01', undefined),
        expense('2026-10-01', '31/12/2026'),
        null
      ])
    ];
    expect(editsOf(properties, LEASE, later)).toEqual([
      { name: 'properties.0.exitDate', value: '2027-12-31' }
    ]);
  });

  it('writes nothing for a field that already holds the new date', () => {
    const properties = [
      apartment('2026-10-01', '2027-12-31', [
        expense('2026-10-01', '2027-12-31')
      ])
    ];
    expect(editsOf(properties, LEASE, later)).toEqual([]);
  });

  it('leaves an apartment whose exit is not a date alone', () => {
    const properties = [
      apartment('2026-10-01', ''),
      apartment('2026-10-01', undefined)
    ];
    expect(editsOf(properties, LEASE, later)).toEqual([]);
  });

  it('never touches the entry date when only the end changes', () => {
    const edits = editsOf(
      [apartment('2026-10-01', '2026-12-31')],
      LEASE,
      later
    );
    expect(edits.some(({ name }) => /entryDate|beginDate/.test(name))).toBe(
      false
    );
  });
});

describe('the begin date of the lease changes', () => {
  const earlier = { ...LEASE, beginDate: '2026-07-01' };

  it('moves an apartment whose window started with the lease to the new begin', () => {
    const properties = [apartment('2026-10-01', '2026-12-31')];
    expect(editsOf(properties, LEASE, earlier)).toEqual([
      { name: 'properties.0.entryDate', value: '2026-07-01' }
    ]);
    expect(
      editsOf(properties, LEASE, { ...LEASE, beginDate: '2026-11-01' })
    ).toEqual([{ name: 'properties.0.entryDate', value: '2026-11-01' }]);
  });

  it.each([
    ['the same day', '2026-10-01', true],
    ['another day of the same month', '2026-10-20', true],
    ['the month before', '2026-09-30', true],
    ['the first day of the month after', '2026-11-01', false],
    ['two months after', '2026-12-01', false]
  ])(
    'the month is the unit: a window starting %s',
    (_name, entryDate, follows) => {
      const edits = editsOf(
        [apartment(entryDate, '2026-12-31')],
        LEASE,
        earlier
      );
      expect(edits).toEqual(
        follows ? [{ name: 'properties.0.entryDate', value: '2026-07-01' }] : []
      );
    }
  );

  it('moves the expenses that began in the month of the apartment’s previous entry or earlier', () => {
    const properties = [
      apartment('2026-10-01', '2026-12-31', [
        expense('2026-10-01', '2026-12-31'),
        expense('2026-11-01', '2026-12-31'),
        expense('2026-09-15', '2026-12-31'),
        expense('', '2026-12-31')
      ])
    ];
    expect(editsOf(properties, LEASE, earlier)).toEqual([
      { name: 'properties.0.entryDate', value: '2026-07-01' },
      { name: 'properties.0.expenses.0.beginDate', value: '2026-07-01' },
      { name: 'properties.0.expenses.2.beginDate', value: '2026-07-01' }
    ]);
  });

  it('leaves a window that began later on purpose alone', () => {
    const properties = [
      apartment('2026-11-01', '2026-12-31', [
        expense('2026-11-01', '2026-12-31')
      ])
    ];
    expect(editsOf(properties, LEASE, earlier)).toEqual([]);
  });

  it('does both directions when both dates change, each on its own fields', () => {
    const properties = [
      apartment('2026-10-01', '2026-12-31', [
        expense('2026-10-01', '2026-12-31')
      ])
    ];
    expect(
      editsOf(properties, LEASE, {
        beginDate: '2026-07-01',
        endDate: '2027-03-31'
      })
    ).toEqual([
      { name: 'properties.0.exitDate', value: '2027-03-31' },
      { name: 'properties.0.expenses.0.endDate', value: '2027-03-31' },
      { name: 'properties.0.entryDate', value: '2026-07-01' },
      { name: 'properties.0.expenses.0.beginDate', value: '2026-07-01' }
    ]);
  });
});

describe('what is not a change', () => {
  const properties = [
    apartment('2026-10-01', '2026-12-31', [expense('2026-10-01', '2026-12-31')])
  ];

  it.each([
    ['the same dates', LEASE, LEASE],
    [
      'a new end that is emptied while typing',
      LEASE,
      { ...LEASE, endDate: '' }
    ],
    ['a previous end that was empty', { ...LEASE, endDate: '' }, later],
    [
      'a new begin that is emptied while typing',
      LEASE,
      { ...LEASE, beginDate: '' }
    ],
    [
      'a previous begin that was empty',
      { ...LEASE, beginDate: '' },
      { ...LEASE, beginDate: '2026-07-01' }
    ],
    ['no previous dates', undefined, later],
    ['no new dates', LEASE, undefined],
    [
      'null dates',
      { beginDate: null, endDate: null },
      { beginDate: null, endDate: null }
    ],
    ['a Date object', { ...LEASE, endDate: new Date('2026-12-31') }, later],
    ['a date in the wrong format', LEASE, { ...LEASE, endDate: '31/12/2027' }],
    ['a date that does not exist', LEASE, { ...LEASE, endDate: '2027-02-30' }],
    ['a month that does not exist', LEASE, { ...LEASE, endDate: '2027-13-01' }],
    ['a number', LEASE, { ...LEASE, endDate: 20271231 }],
    [
      'a date with a time',
      LEASE,
      { ...LEASE, endDate: '2027-12-31T00:00:00Z' }
    ],
    [
      'the years a typed date passes through',
      LEASE,
      { ...LEASE, endDate: '0202-12-31' }
    ],
    ['a year nobody leases in', LEASE, { ...LEASE, endDate: '20271-12-31' }]
  ])('writes nothing for %s', (_name, previous, next) => {
    expect(editsOf(properties, previous, next)).toEqual([]);
  });

  it('says what a complete date is', () => {
    expect(isCompleteDate('2026-12-31')).toBe(true);
    expect(isCompleteDate('2028-02-29')).toBe(true);
    expect(isCompleteDate('2027-02-29')).toBe(false);
    expect(isCompleteDate('')).toBe(false);
    expect(isCompleteDate(null)).toBe(false);
    expect(isCompleteDate(undefined)).toBe(false);
    expect(isCompleteDate(new Date('2026-12-31'))).toBe(false);
    expect(isCompleteDate('0002-12-31')).toBe(false);
  });

  it('copes with properties it cannot read', () => {
    expect(editsOf([], LEASE, later)).toEqual([]);
    expect(editsOf(null, LEASE, later)).toEqual([]);
    expect(editsOf(undefined, LEASE, later)).toEqual([]);
    expect(editsOf('2026-12-31', LEASE, later)).toEqual([]);
    expect(editsOf([null, undefined, 'x', 3], LEASE, later)).toEqual([]);
    expect(
      editsOf(
        [
          { exitDate: '2026-12-31', expenses: 'none' },
          { exitDate: '2026-12-31', expenses: null }
        ],
        LEASE,
        later
      )
    ).toEqual([
      { name: 'properties.0.exitDate', value: '2027-12-31' },
      { name: 'properties.1.exitDate', value: '2027-12-31' }
    ]);
  });

  it('does not change what it is given', () => {
    const given = deepFreeze([
      apartment('2026-10-01', '2026-12-31', [
        expense('2026-10-01', '2026-12-31')
      ]),
      apartment('2026-10-01', '2026-10-31')
    ]);
    const before = JSON.stringify(given);
    const previous = deepFreeze({ ...LEASE });
    const next = deepFreeze({ beginDate: '2026-07-01', endDate: '2027-12-31' });
    expect(() => editsOf(given, previous, next)).not.toThrow();
    expect(JSON.stringify(given)).toBe(before);
  });
});

// ── a date typed into the form changes in steps ─────────────────────────────────────────
//
// The landlord changes the end's month, then its year; every step passes through a
// complete date (2026-10-31, then 0002-10-31 … 0202-10-31 while the year is typed, then
// 2027-10-31). A window is judged ONCE, when the form is loaded, and then followed while
// it holds what it was given: a narrower window whose date equals a date the field passes
// through is not carried along. The form, replayed: it loads its state, keeps «previous»,
// applies the edits, and does the three things that set a window to the lease's dates.
describe('typing a lease date step by step', () => {
  const setPath = (properties, name, value) => {
    const [, i, ...path] = name.split('.');
    const last = path.pop();
    let target = properties[Number(i)];
    for (const key of path) {
      target = target[key];
    }
    target[last] = value;
  };
  const openForm = (properties, loaded) => {
    const props = keyed(structuredClone(properties));
    let state = loadWindowState(props, loaded);
    let previous = { ...loaded };
    let held = { ...loaded };
    const type = (field, dates) => {
      for (const date of dates) {
        held = { ...held, [field]: date };
        const followed = followLeaseDates(state, props, previous, held);
        followed.edits.forEach(({ name, value }) =>
          setPath(props, name, value)
        );
        state = followed.state;
        previous = rememberLeaseDates(previous, held);
      }
    };
    const give = (index) => {
      props[index].entryDate = held.beginDate;
      props[index].exitDate = held.endDate;
      state = givenWindow(state, props[index].key, props[index]);
    };
    return {
      props,
      end: (...dates) => type('endDate', dates),
      begin: (...dates) => type('beginDate', dates),
      hand: (name, value) => setPath(props, name, value),
      // the button «Εξίσωση με τις ημερομηνίες μίσθωσης», or choosing the apartment
      give,
      // «Προσθήκη ακινήτου»
      add: () => {
        props.push({
          key: 'added',
          entryDate: held.beginDate,
          exitDate: held.endDate,
          expenses: []
        });
        give(props.length - 1);
      },
      exits: () => props.map((p) => p.exitDate),
      entries: () => props.map((p) => p.entryDate)
    };
  };

  // A ran to the end of the lease; B left on 31/10/2026 on purpose
  const apartments = [
    apartment('2026-10-01', '2026-12-31'),
    apartment('2026-10-01', '2026-10-31')
  ];
  // A began with the lease; B began on 01/11/2026 on purpose
  const lateStart = [
    apartment('2026-10-01', '2026-12-31'),
    apartment('2026-11-01', '2026-12-31')
  ];

  it('end, month first: the field passes through a date earlier than the narrower window', () => {
    const form = openForm(apartments, LEASE);
    form.end(
      '2026-03-31',
      '0002-03-31',
      '0020-03-31',
      '0202-03-31',
      '2027-03-31'
    );
    expect(form.exits()).toEqual(['2027-03-31', '2026-10-31']);
  });

  it('end, year first: the field passes through years nobody leases in', () => {
    const form = openForm(apartments, LEASE);
    form.end(
      '0002-12-31',
      '0020-12-31',
      '0202-12-31',
      '2027-12-31',
      '2027-03-31'
    );
    expect(form.exits()).toEqual(['2027-03-31', '2026-10-31']);
  });

  it('end, month first, through the very date the narrower window holds (31/10)', () => {
    const form = openForm(apartments, LEASE);
    form.end(
      '2026-10-31',
      '0002-10-31',
      '0020-10-31',
      '0202-10-31',
      '2027-10-31'
    );
    expect(form.exits()).toEqual(['2027-10-31', '2026-10-31']);
  });

  it('end, year first, to the very date the narrower window holds (31/10)', () => {
    const form = openForm(apartments, LEASE);
    form.end(
      '0002-12-31',
      '0020-12-31',
      '0202-12-31',
      '2027-12-31',
      '2027-10-31'
    );
    expect(form.exits()).toEqual(['2027-10-31', '2026-10-31']);
  });

  it('begin, month first and year first, also through the very date the narrower window holds', () => {
    const monthFirst = openForm(lateStart, LEASE);
    monthFirst.begin(
      '2026-12-01',
      '0002-12-01',
      '0020-12-01',
      '0202-12-01',
      '2027-12-01'
    );
    expect(monthFirst.entries()).toEqual(['2027-12-01', '2026-11-01']);
    const throughIt = openForm(lateStart, LEASE);
    throughIt.begin(
      '2026-11-01',
      '0002-11-01',
      '0020-11-01',
      '0202-11-01',
      '2027-11-01'
    );
    expect(throughIt.entries()).toEqual(['2027-11-01', '2026-11-01']);
    const yearFirst = openForm(lateStart, LEASE);
    yearFirst.begin(
      '0002-10-01',
      '0020-10-01',
      '0202-10-01',
      '2027-10-01',
      '2027-11-01'
    );
    expect(yearFirst.entries()).toEqual(['2027-11-01', '2026-11-01']);
  });

  it('a window in the end’s month on another day follows at the first change and keeps following', () => {
    const form = openForm([apartment('2026-10-01', '2026-12-15')], LEASE);
    form.end('2027-03-31', '2027-06-30', '2027-09-30');
    expect(form.exits()).toEqual(['2027-09-30']);
  });

  it('a follower follows step after step, and back to where it was loaded', () => {
    const form = openForm(apartments, LEASE);
    form.end('2026-03-31', '2027-03-31', '2027-06-30', '2026-12-31');
    expect(form.exits()).toEqual(['2026-12-31', '2026-10-31']);
    form.end('2027-12-31');
    expect(form.exits()).toEqual(['2027-12-31', '2026-10-31']);
  });

  it('a follower typed by hand between two changes stops following, for good', () => {
    const form = openForm(apartments, LEASE);
    form.end('2027-03-31');
    // 2027-03-15 is in the month of the end it is typed against: it is not given
    form.hand('properties.0.exitDate', '2027-03-15');
    form.end('2027-06-30');
    expect(form.exits()).toEqual(['2027-03-15', '2026-10-31']);
    // typed back to a date it once was given: it still does not follow
    form.hand('properties.0.exitDate', '2027-03-31');
    form.end('2027-09-30');
    expect(form.exits()).toEqual(['2027-03-31', '2026-10-31']);
  });

  it('a window typed by hand before any change of the lease is not carried along', () => {
    const form = openForm(apartments, LEASE);
    form.hand('properties.0.exitDate', '2026-12-30');
    form.end('2027-03-31');
    expect(form.exits()).toEqual(['2026-12-30', '2026-10-31']);
  });

  it('the button makes a narrower window follow again, from the date it was given', () => {
    const form = openForm(apartments, LEASE);
    form.give(1);
    expect(form.exits()).toEqual(['2026-12-31', '2026-12-31']);
    form.end('2027-03-31', '2027-06-30');
    expect(form.exits()).toEqual(['2027-06-30', '2027-06-30']);
    // it brings back a window that was typed by hand, too
    form.hand('properties.0.exitDate', '2027-05-01');
    form.end('2027-09-30');
    expect(form.exits()).toEqual(['2027-05-01', '2027-09-30']);
    form.give(0);
    form.end('2027-12-31');
    expect(form.exits()).toEqual(['2027-12-31', '2027-12-31']);
  });

  it('an apartment added while the lease has its dates follows them', () => {
    const form = openForm(apartments, LEASE);
    form.add();
    form.end('2026-10-31', '2027-10-31');
    expect(form.exits()).toEqual(['2027-10-31', '2026-10-31', '2027-10-31']);
    form.begin('2026-07-01');
    // B began with the lease, so it follows the begin; only its exit was made narrower
    expect(form.entries()).toEqual(['2026-07-01', '2026-07-01', '2026-07-01']);
  });

  it('the expenses follow their apartment, and not through the date one of them ended on', () => {
    const properties = [
      apartment('2026-10-01', '2026-12-31', [
        expense('2026-10-01', '2026-12-31'),
        expense('2026-10-01', '2026-12-15'),
        expense('2026-10-01', '2026-11-30')
      ])
    ];
    const ends = (form) =>
      form.props[0].expenses.map((e) => e.endDate).concat(form.exits());
    const form = openForm(properties, LEASE);
    form.end('2027-03-31');
    expect(ends(form)).toEqual([
      '2027-03-31',
      '2027-03-31',
      '2026-11-30',
      '2027-03-31'
    ]);
    form.end('2027-06-30');
    expect(ends(form)).toEqual([
      '2027-06-30',
      '2027-06-30',
      '2026-11-30',
      '2027-06-30'
    ]);
    // an expense that ended in November, with the lease's end typed through November
    const typed = openForm(properties, LEASE);
    typed.end('2026-11-30', '2027-11-30');
    expect(ends(typed)).toEqual([
      '2027-11-30',
      '2027-11-30',
      '2026-11-30',
      '2027-11-30'
    ]);
    // one typed by hand after the first change is not carried along
    const byHand = openForm(properties, LEASE);
    byHand.end('2027-03-31');
    byHand.hand('properties.0.expenses.0.endDate', '2027-03-20');
    byHand.end('2027-06-30');
    expect(ends(byHand)).toEqual([
      '2027-03-20',
      '2027-06-30',
      '2026-11-30',
      '2027-06-30'
    ]);
  });

  it('an expense that ended in the lease’s end month follows, whatever the field passes through', () => {
    const form = openForm(
      [
        apartment('2026-10-01', '2026-12-31', [
          expense('2026-10-01', '2026-12-31')
        ])
      ],
      LEASE
    );
    // the lease is shortened for a step, so the expense's dates are the wrong way round
    form.end('2026-03-31', '2027-03-31');
    expect(form.props[0].expenses[0].endDate).toBe('2027-03-31');
    expect(form.exits()).toEqual(['2027-03-31']);
  });

  it('is decided again when the form is loaded again (after a save)', () => {
    const before = openForm(apartments, LEASE);
    before.end('2027-03-31');
    // the saved tenant is read anew: A ends with the lease, B left, and the dates are the
    // ones the form is loaded with now
    const saved = openForm(before.props, {
      beginDate: '2026-10-01',
      endDate: '2027-03-31'
    });
    saved.end('2027-06-30');
    expect(saved.exits()).toEqual(['2027-06-30', '2026-10-31']);
  });

  // ── an expense moves only with its apartment, and only while both its dates are its own ──
  const monthly = (title) => ({
    ...expense('2026-10-01', '2026-12-31'),
    title
  });
  const withExpense = () => [
    apartment('2026-10-01', '2026-12-31', [monthly('ΔΟΚΙΜΗ ΑΛΦΑ')])
  ];
  const dates = (form) => {
    const e = form.props[0].expenses[0];
    return [e.beginDate, e.endDate];
  };

  it('«Εφάπαξ» chosen after the form was loaded: the expense does not follow the begin on its own', () => {
    const form = openForm(withExpense(), LEASE);
    // what the frequency select does: both dates become the lease's begin
    form.hand('properties.0.expenses.0.beginDate', '2026-10-01');
    form.hand('properties.0.expenses.0.endDate', '2026-10-01');
    form.begin('2026-07-01');
    expect(form.entries()).toEqual(['2026-07-01']);
    expect(dates(form)).toEqual(['2026-10-01', '2026-10-01']);
    form.end('2027-03-31');
    expect(dates(form)).toEqual(['2026-10-01', '2026-10-01']);
  });

  it('one date of an expense typed by hand: neither of its sides follows any more', () => {
    const endTyped = openForm(withExpense(), LEASE);
    endTyped.hand('properties.0.expenses.0.endDate', '2026-12-15');
    endTyped.begin('2026-07-01');
    endTyped.end('2027-03-31');
    expect(dates(endTyped)).toEqual(['2026-10-01', '2026-12-15']);
    const beginTyped = openForm(withExpense(), LEASE);
    beginTyped.hand('properties.0.expenses.0.beginDate', '2026-10-20');
    beginTyped.end('2027-03-31');
    expect(dates(beginTyped)).toEqual(['2026-10-20', '2026-12-31']);
    beginTyped.begin('2026-07-01');
    expect(dates(beginTyped)).toEqual(['2026-10-20', '2026-12-31']);
  });

  it('an expense whose dates are back to what it was loaded with still follows', () => {
    const form = openForm(withExpense(), LEASE);
    form.hand('properties.0.expenses.0.endDate', '2026-12-15');
    form.hand('properties.0.expenses.0.endDate', '2026-12-31');
    form.end('2027-03-31');
    form.begin('2026-07-01');
    expect(dates(form)).toEqual(['2026-07-01', '2027-03-31']);
  });

  it('an expense moves only with its apartment: not after the apartment stopped following', () => {
    // the apartment's exit is typed by hand, later than the lease's end (31/01/2027)
    const form = openForm(withExpense(), LEASE);
    form.hand('properties.0.exitDate', '2027-01-31');
    form.end('2027-03-31');
    expect(form.exits()).toEqual(['2027-01-31']);
    expect(dates(form)).toEqual(['2026-10-01', '2026-12-31']);
    // and not on the begin side either, when the entry was typed by hand
    const entry = openForm(withExpense(), LEASE);
    entry.hand('properties.0.entryDate', '2026-10-15');
    entry.begin('2026-07-01');
    expect(entry.entries()).toEqual(['2026-10-15']);
    expect(dates(entry)).toEqual(['2026-10-01', '2026-12-31']);
    // typed by hand beyond the lease's new end, or before its new begin: the expense still
    // stays, though it would be inside the apartment's window
    const later = openForm(withExpense(), LEASE);
    later.hand('properties.0.exitDate', '2027-06-30');
    later.end('2027-03-31');
    expect(dates(later)).toEqual(['2026-10-01', '2026-12-31']);
    const earlier = openForm(withExpense(), LEASE);
    earlier.hand('properties.0.entryDate', '2026-05-01');
    earlier.begin('2026-07-01');
    expect(dates(earlier)).toEqual(['2026-10-01', '2026-12-31']);
    // an expense follows its apartment on the SAME side only
    const sides = openForm(withExpense(), LEASE);
    sides.hand('properties.0.entryDate', '2026-09-15');
    sides.end('2027-03-31');
    expect(dates(sides)).toEqual(['2026-10-01', '2027-03-31']);
  });

  it('an expense never moves on its own, when the apartment is given its window again', () => {
    const form = openForm(withExpense(), LEASE);
    form.hand('properties.0.exitDate', '2027-01-31');
    form.end('2027-03-31');
    expect(dates(form)).toEqual(['2026-10-01', '2026-12-31']);
    form.give(0);
    form.end('2027-06-30');
    expect(form.exits()).toEqual(['2027-06-30']);
    expect(dates(form)).toEqual(['2026-10-01', '2027-06-30']);
  });

  it('an expense is never written outside the window of its apartment', () => {
    // stored badly: the expense begins before the apartment does
    const form = openForm(
      [
        apartment('2026-10-01', '2026-12-31', [
          expense('2026-09-01', '2026-12-31')
        ])
      ],
      LEASE
    );
    form.end('2027-03-31');
    expect(form.exits()).toEqual(['2027-03-31']);
    expect(dates(form)).toEqual(['2026-09-01', '2026-12-31']);
    // and an expense that is inside the window is moved, as before
    const inside = openForm(withExpense(), LEASE);
    inside.end('2027-03-31');
    expect(dates(inside)).toEqual(['2026-10-01', '2027-03-31']);
  });
});

describe('what the form is loaded with', () => {
  const properties = keyed([
    apartment('2026-10-01', '2026-12-31', [
      expense('2026-10-01', '2026-12-31'),
      expense('2026-12-01', '2026-12-31'),
      expense('2026-10-01', '2026-11-30')
    ]),
    apartment('2026-11-01', '2026-10-31')
  ]);

  it('decides once which sides follow the lease dates, by the month rule', () => {
    const state = loadWindowState(properties, LEASE);
    const follows = (key) => state[key]?.follows;
    expect(follows('p0.exit')).toBe(true);
    expect(follows('p0.entry')).toBe(true);
    // an expense has ONE state for both its dates: it follows while both are its own, and
    // `begins` / `ends` say which of its sides the month rule gave to the lease's dates
    expect(state['p0e0.expense']).toEqual({
      follows: true,
      begins: true,
      ends: true,
      givenBegin: '2026-10-01',
      givenEnd: '2026-12-31'
    });
    expect(follows('p0e1.expense')).toBe(false); // one month: a charge of that month
    expect(state['p0e2.expense']).toMatchObject({
      follows: true,
      begins: true,
      ends: false // ended before the apartment's exit month
    });
    expect(follows('p1.exit')).toBe(false); // left in October
    expect(follows('p1.entry')).toBe(false); // began in November
    expect(state['p0.exit']).toEqual({ follows: true, given: '2026-12-31' });
    expect(state['p1.exit']).toEqual({ follows: false, given: '2026-10-31' });
  });

  it('gives no state to an item without a key, to dates that are no dates, or to no properties', () => {
    expect(loadWindowState([{ exitDate: '2026-12-31' }], LEASE)).toEqual({});
    expect(loadWindowState(null, LEASE)).toEqual({});
    expect(loadWindowState([null, 3, 'x'], LEASE)).toEqual({});
    const noDates = loadWindowState(properties, {
      beginDate: '',
      endDate: null
    });
    expect(noDates['p0.exit'].follows).toBe(false);
    expect(noDates['p0.entry'].follows).toBe(false);
    expect(noDates['p0e0.expense']).toMatchObject({
      begins: false,
      ends: false
    });
  });

  it('never moves a side that has no state, whatever its value equals', () => {
    const unkeyed = [{ entryDate: '2026-10-01', exitDate: '2026-12-31' }];
    expect(followLeaseDates({}, unkeyed, LEASE, later).edits).toEqual([]);
    // a keyed item that the state knows nothing of
    expect(followLeaseDates({}, keyed(unkeyed), LEASE, later).edits).toEqual(
      []
    );
    expect(followLeaseDates(undefined, unkeyed, LEASE, later).edits).toEqual(
      []
    );
  });

  it('gives a window to the lease’s dates: both sides follow, unless a date is missing', () => {
    const state = givenWindow({}, 'k', {
      entryDate: '2026-10-01',
      exitDate: '2026-12-31'
    });
    expect(state['k.entry']).toEqual({ follows: true, given: '2026-10-01' });
    expect(state['k.exit']).toEqual({ follows: true, given: '2026-12-31' });
    const missing = givenWindow(state, 'k', {
      entryDate: '',
      exitDate: '31/12'
    });
    expect(missing['k.entry'].follows).toBe(false);
    expect(missing['k.exit'].follows).toBe(false);
    expect(givenWindow(state, undefined, { entryDate: '', exitDate: '' })).toBe(
      state
    );
  });

  it('does not change the state it is given', () => {
    const state = Object.freeze(loadWindowState(properties, LEASE));
    const frozenProperties = deepFreeze(structuredClone(properties));
    const result = followLeaseDates(state, frozenProperties, LEASE, later);
    expect(result.state).not.toBe(state);
    expect(state['p0.exit']).toEqual({ follows: true, given: '2026-12-31' });
    expect(result.state['p0.exit']).toEqual({
      follows: true,
      given: '2027-12-31'
    });
  });
});
describe('what the form remembers of a lease date', () => {
  it('is the last complete date, and an empty or half typed field keeps it', () => {
    const was = { beginDate: '2026-10-01', endDate: '2026-12-31' };
    expect(
      rememberLeaseDates(was, {
        beginDate: '2026-11-01',
        endDate: '2027-03-31'
      })
    ).toEqual({
      beginDate: '2026-11-01',
      endDate: '2027-03-31'
    });
    expect(
      rememberLeaseDates(was, { beginDate: '', endDate: '0202-03-31' })
    ).toEqual(was);
    expect(
      rememberLeaseDates(was, { beginDate: null, endDate: undefined })
    ).toEqual(was);
    expect(rememberLeaseDates(was, undefined)).toEqual(was);
  });
});

// ── an expense of one month stays in its month ───────────────────────────────────────────
describe('an expense that begins and ends in the same month', () => {
  const oneMonth = [
    ['the first and the last day', '2026-12-01', '2026-12-31'],
    ['two days of the month', '2026-12-10', '2026-12-15'],
    ['the same day', '2026-12-31', '2026-12-31']
  ];

  it.each(oneMonth)(
    'does not follow a later end: %s',
    (_name, beginDate, endDate) => {
      const properties = [
        apartment('2026-10-01', '2026-12-31', [expense(beginDate, endDate)])
      ];
      expect(editsOf(properties, LEASE, later)).toEqual([
        { name: 'properties.0.exitDate', value: '2027-12-31' }
      ]);
    }
  );

  it.each([
    ['the first and the last day', '2026-10-01', '2026-10-31'],
    ['two days of the month', '2026-10-05', '2026-10-20'],
    ['the same day', '2026-10-01', '2026-10-01']
  ])('does not follow an earlier begin: %s', (_name, beginDate, endDate) => {
    const properties = [
      apartment('2026-10-01', '2026-12-31', [expense(beginDate, endDate)])
    ];
    expect(
      editsOf(properties, LEASE, { ...LEASE, beginDate: '2026-07-01' })
    ).toEqual([{ name: 'properties.0.entryDate', value: '2026-07-01' }]);
  });

  it('follows when it spans two months; with no date on a side it is never moved', () => {
    const properties = [
      apartment('2026-10-01', '2026-12-31', [
        expense('2026-11-30', '2026-12-01'),
        expense('', '2026-12-31'),
        expense(undefined, '2026-12-31'),
        expense('2026-10-01', undefined)
      ])
    ];
    expect(editsOf(properties, LEASE, later)).toEqual([
      { name: 'properties.0.exitDate', value: '2027-12-31' },
      { name: 'properties.0.expenses.0.endDate', value: '2027-12-31' }
    ]);
    const earlier = { ...LEASE, beginDate: '2026-07-01' };
    expect(
      editsOf(
        [
          apartment('2026-10-01', '2026-12-31', [
            expense('2026-10-01', ''),
            expense('2026-10-01', undefined),
            expense('2026-10-01', '2026-10-31')
          ])
        ],
        LEASE,
        earlier
      )
    ).toEqual([{ name: 'properties.0.entryDate', value: '2026-07-01' }]);
  });

  it('never moves an expense whose dates are the wrong way round, or are not dates', () => {
    const properties = [
      apartment('2026-10-01', '2026-12-31', [
        expense('2027-01-01', '2026-12-31'),
        expense('2026-12-31', '2026-10-01'),
        expense('31/12/2026', '2026-12-31'),
        expense(new Date('2026-10-01'), '2026-12-31')
      ])
    ];
    expect(editsOf(properties, LEASE, later)).toEqual([
      { name: 'properties.0.exitDate', value: '2027-12-31' }
    ]);
    expect(
      editsOf(properties, LEASE, { ...LEASE, beginDate: '2026-07-01' })
    ).toEqual([{ name: 'properties.0.entryDate', value: '2026-07-01' }]);
  });
});
