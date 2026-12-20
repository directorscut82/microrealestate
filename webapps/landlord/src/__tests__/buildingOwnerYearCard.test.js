/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { act } from 'react-dom/test-utils';
import BuildingDashboard from '../components/buildings/BuildingDashboard';
import { createRoot } from 'react-dom/client';
import el from '../../locales/el/common.json';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { StoreContext } from '../store';

// The building page, the card «Ετήσια προβολή», row «Έξοδα ιδιοκτήτη», and the owner bar of the
// card «Από 01/01/<έτος>» (order F2QB): the page PRINTS what `GET /buildings/:id` answers in
// `ownerYear` — the months that have come, the estimate of the rest, their total, line by line —
// and works nothing of it out in the browser. The year and the month of the header are the
// organisation's, the answer's, not the browser's: the browser's clock is set to another year and
// month in every test below. The real Greek file is read, so a key it lacks shows up as the bare
// English key, as it would on the screen.

global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
window.matchMedia = () => ({
  matches: true,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {}
});

const mockTranslate = {};
jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: mockTranslate.t })
}));
jest.mock('next/router', () => ({
  useRouter: () => ({ query: { organization: 'org' }, push: jest.fn() })
}));
const mockData = { properties: [], tenants: [] };
jest.mock('../utils/restcalls', () => ({
  QueryKeys: { PROPERTIES: 'properties', TENANTS: 'tenants' },
  fetchProperties: async () => mockData.properties,
  fetchTenants: async () => mockData.tenants
}));

const transCore = require('next-translate/lib/cjs/transCore').default;
const t = transCore({
  config: {
    keySeparator: false,
    nsSeparator: false,
    defaultNS: 'common',
    logger: () => {}
  },
  allNamespaces: { common: el },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});
mockTranslate.t = t;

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
// The browser says August 2031. Nothing the card prints may come from it.
beforeEach(() => {
  jest.useFakeTimers({
    now: new Date('2031-08-20T10:00:00Z'),
    doNotFake: ALL_BUT_DATE
  });
  mockData.properties = [];
  mockData.tenants = [];
});
afterEach(() => jest.useRealTimers());

const store = {
  organization: { selected: { locale: 'el', currency: 'EUR' } }
};

const line = (name, toDate, toCome, extra = {}) => ({
  name,
  monthly: 0,
  months: 0,
  toDate,
  toCome,
  total: Math.round((toDate + toCome) * 100) / 100,
  ...extra
});
const part = (toDate = 0, toCome = 0) => ({
  toDate,
  toCome,
  total: Math.round((toDate + toCome) * 100) / 100
});
const ownerYear = (extra = {}) => ({
  year: 2027,
  month: 1,
  toDate: 0,
  toCome: 0,
  total: 0,
  variable: 0,
  expenses: [],
  other: part(),
  shares: { vacant: part(), ownerResident: part() },
  owed: 0,
  paid: 0,
  ...extra
});
const building = (extra = {}) => ({
  _id: 'bbbbbbbbbbbbbbbbbbbbbbb1',
  name: 'ΚΤΙΡΙΟ ΔΟΚΙΜΗ',
  units: [],
  expenses: [],
  repairs: [],
  ownerMonthlyExpenses: [],
  uncollectedPayments: [],
  tenantRentYTD: { collected: 0, owed: 0 },
  ...extra
});

let container;
let root;
async function render(b) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <StoreContext.Provider value={store}>
          <BuildingDashboard building={b} />
        </StoreContext.Provider>
      </QueryClientProvider>
    );
  });
  // the tenants and the properties arrive
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  // open every sub-row of the card, the parts of «Μερίδια» included
  for (let i = 0; i < 12; i++) {
    const closed = [...container.querySelectorAll('tr')].find((tr) =>
      tr.textContent.includes('▸')
    );
    if (!closed) break;
    await act(async () => {
      closed.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  }
  return container;
}
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

const clean = (s) =>
  String(s)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
// every row of the table of the card «Ετήσια προβολή»: [label, …cells]
const tableRows = () =>
  [...container.querySelectorAll('table tr')].map((tr) =>
    [...tr.children].map((c) => clean(c.textContent.replace(/[▸▾]/g, '')))
  );
const rowOf = (label) => tableRows().find((r) => r[0] === label);
const cardTitle = () =>
  clean(
    [...container.querySelectorAll('div')].find(
      (d) =>
        d.children.length === 0 && /^Ετήσια προβολή/i.test(clean(d.textContent))
    )?.textContent
  );
const barText = () => {
  const hit = [...container.querySelectorAll('div')].find(
    (d) =>
      /^Από \d\d\/\d\d\/\d{4}/i.test(clean(d.textContent)) &&
      d.className.includes('p-5')
  );
  return hit ? clean(hit.textContent) : null;
};
const headerCells = () => {
  const head = container.querySelector('table thead tr');
  return [...head.children].map((c) => clean(c.textContent));
};

describe('the row «Έξοδα ιδιοκτήτη»: the answer, in three columns', () => {
  it('prints to date, estimate, total of the answer, with the minus of a cost', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          toDate: 100,
          toCome: 1100,
          total: 1200,
          expenses: [line('ΕΞΟΔΟ ΔΟΚΙΜΗ', 100, 1100)]
        })
      })
    );
    expect(rowOf('Έξοδα ιδιοκτήτη')).toEqual([
      'Έξοδα ιδιοκτήτη',
      '−100,00 €',
      '−1.100,00 €',
      '−1.200,00 €'
    ]);
  });

  it('the header month and the title year are the organisation’s, not the browser’s', async () => {
    await render(building({ ownerYear: ownerYear({ year: 2027, month: 1 }) }));
    // the browser says August 2031
    expect(headerCells()[1]).toBe('(έως Ιανουαρίου)');
    expect(cardTitle()).toContain('2027');
    expect(cardTitle()).not.toContain('2031');
  });

  it('follows the answer when the month turns: February, then December', async () => {
    await render(building({ ownerYear: ownerYear({ month: 2 }) }));
    expect(headerCells()[1]).toBe('(έως Φεβρουαρίου)');
    await act(async () => root.unmount());
    container.remove();
    await render(building({ ownerYear: ownerYear({ year: 2028, month: 12 }) }));
    expect(headerCells()[1]).toBe('(έως Δεκεμβρίου)');
    expect(cardTitle()).toContain('2028');
  });

  it('one sub-row per expense with its name, «Λοιπά», and «Μερίδια» with its two parts, each in three columns', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          toDate: 480,
          toCome: 1660,
          total: 2140,
          expenses: [
            line('ΑΣΦΑΛΙΣΗ', 100, 1100, { monthly: 100, months: 12 }),
            line('ΕΠΙΣΚΕΥΗ ΜΙΑΣ ΦΟΡΑΣ', 0, 300)
          ],
          other: part(50, 60),
          shares: {
            vacant: part(130, 130),
            ownerResident: part(200, 70)
          }
        })
      })
    );
    expect(rowOf('ΑΣΦΑΛΙΣΗ')).toEqual([
      'ΑΣΦΑΛΙΣΗ',
      '100,00 €',
      '1.100,00 €',
      '1.200,00 €'
    ]);
    // a one-time expense has a sub-row of its own, under its own name
    expect(rowOf('ΕΠΙΣΚΕΥΗ ΜΙΑΣ ΦΟΡΑΣ')).toEqual([
      'ΕΠΙΣΚΕΥΗ ΜΙΑΣ ΦΟΡΑΣ',
      '0,00 €',
      '300,00 €',
      '300,00 €'
    ]);
    expect(rowOf('Λοιπά')).toEqual(['Λοιπά', '50,00 €', '60,00 €', '110,00 €']);
    expect(rowOf('Μερίδια κενών / ιδιοκατοίκητων μονάδων')).toEqual([
      'Μερίδια κενών / ιδιοκατοίκητων μονάδων',
      '330,00 €',
      '200,00 €',
      '530,00 €'
    ]);
    expect(rowOf('Ιδιοκατοίκηση')).toEqual([
      'Ιδιοκατοίκηση',
      '200,00 €',
      '70,00 €',
      '270,00 €'
    ]);
    expect(rowOf('Κενές μονάδες')).toEqual([
      'Κενές μονάδες',
      '130,00 €',
      '130,00 €',
      '260,00 €'
    ]);
  });

  it('the sub-rows, as printed, add up to the row in every column', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          toDate: 480,
          toCome: 1660,
          total: 2140,
          expenses: [
            line('ΑΣΦΑΛΙΣΗ', 100, 1100),
            line('ΕΠΙΣΚΕΥΗ ΜΙΑΣ ΦΟΡΑΣ', 0, 300)
          ],
          other: part(50, 60),
          shares: { vacant: part(130, 130), ownerResident: part(200, 70) }
        })
      })
    );
    const eur = (s) =>
      Number(
        s
          .replace(/[^\d,−-]/g, '')
          .replace(',', '.')
          .replace('−', '-')
      );
    const cell = (label, i) => eur(rowOf(label)[i]);
    const head = rowOf('Έξοδα ιδιοκτήτη')
      .slice(1)
      .map((s) => -eur(s.replace('−', '')));
    const subs = [
      'ΑΣΦΑΛΙΣΗ',
      'ΕΠΙΣΚΕΥΗ ΜΙΑΣ ΦΟΡΑΣ',
      'Λοιπά',
      'Μερίδια κενών / ιδιοκατοίκητων μονάδων'
    ];
    for (const i of [1, 2, 3]) {
      const total = subs.reduce((s, l) => s + cell(l, i), 0);
      expect(Math.round(total * 100) / 100).toBe(-head[i - 1]);
    }
  });

  it('shows «€/μήνα × μήνες» under a recurring expense when it is what it says, and nothing when it is not', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          toDate: 160,
          toCome: 1760,
          total: 1920,
          expenses: [
            line('ΑΣΦΑΛΙΣΗ', 100, 1100, { monthly: 100, months: 12 }),
            // eight months stored at 100, one at 60: 100 × 9 is not what the line holds
            line('ΥΔΡΕΥΣΗ', 60, 660, { monthly: 100, months: 9 }),
            line('ΕΠΙΣΚΕΥΗ', 0, 0)
          ]
        })
      })
    );
    const text = clean(container.textContent);
    expect(text).toContain('100,00 €/μήνα × 12 μήνες');
    expect(text).not.toContain('100,00 €/μήνα × 9 μήνες');
  });

  it('works nothing out of the building’s own rows: poisoned rows and expenses change nothing', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          toDate: 100,
          toCome: 1100,
          total: 1200,
          expenses: [line('ΕΞΟΔΟ ΔΟΚΙΜΗ', 100, 1100)]
        }),
        // what the page used to add up
        ownerMonthlyExpenses: [
          {
            _id: 'r1',
            term: 2031080100,
            amount: 99999,
            source: 'expense',
            expenseId: 'x',
            payments: []
          }
        ],
        expenses: [
          {
            _id: 'e1',
            name: 'ΕΞΟΔΟ ΧΩΡΙΣ ΑΠΑΝΤΗΣΗ',
            trackOwnerExpense: true,
            isRecurring: true,
            ownerAmount: 777,
            amount: 777
          }
        ]
      })
    );
    expect(rowOf('Έξοδα ιδιοκτήτη')).toEqual([
      'Έξοδα ιδιοκτήτη',
      '−100,00 €',
      '−1.100,00 €',
      '−1.200,00 €'
    ]);
    expect(rowOf('ΕΞΟΔΟ ΧΩΡΙΣ ΑΠΑΝΤΗΣΗ')).toBeUndefined();
  });

  it('a building with nothing to say: no owner row, no «Καθαρό», nothing broken, when the answer is missing', async () => {
    await render(building());
    expect(rowOf('Έξοδα ιδιοκτήτη')).toBeUndefined();
    expect(rowOf('Καθαρό (προ φόρου)')).toBeUndefined();
  });

  it('a building with no expense and no row: the row reads zero, with no line under it', async () => {
    await render(building({ ownerYear: ownerYear() }));
    expect(rowOf('Έξοδα ιδιοκτήτη')).toEqual([
      'Έξοδα ιδιοκτήτη',
      '0,00 €',
      '0,00 €',
      '0,00 €'
    ]);
    expect(rowOf('Λοιπά')).toBeUndefined();
    expect(rowOf('Μερίδια κενών / ιδιοκατοίκητων μονάδων')).toBeUndefined();
  });
});

// An answer WITHOUT `ownerYear.thisYear` (an older api during a deploy): the bar reads `paid` / `owed`
// as it always did. With it (order OB), the describe below and buildingOwnerBarThisYear.test.jsx.
describe('the owner bar: «Εξοφλημένα» and «Οφειλές ιδιοκτητών» of the answer', () => {
  it('prints paid / (paid + owed), «Εξοφλημένα» and «Οφειλές ιδιοκτητών»', async () => {
    await render(building({ ownerYear: ownerYear({ paid: 200, owed: 300 }) }));
    const text = barText();
    expect(text).toContain('Έξοδα ιδιοκτητών');
    expect(text).toContain('200,00 € / 500,00 €');
    expect(text).toContain('Εξοφλημένα: 200,00 €');
    expect(text).toContain('Οφειλές ιδιοκτητών: 300,00 €');
  });

  it('is drawn when only earlier years are owed: nothing paid, nothing of this year', async () => {
    await render(building({ ownerYear: ownerYear({ paid: 0, owed: 200 }) }));
    const text = barText();
    expect(text).toContain('0,00 € / 200,00 €');
    expect(text).toContain('Οφειλές ιδιοκτητών: 200,00 €');
  });

  it('is drawn when everything is paid and nothing is owed', async () => {
    await render(building({ ownerYear: ownerYear({ paid: 150, owed: 0 }) }));
    const text = barText();
    expect(text).toContain('150,00 € / 150,00 €');
    expect(text).toContain('Οφειλές ιδιοκτητών: 0,00 €');
  });

  it('is not drawn when nothing is paid and nothing is owed', async () => {
    await render(building({ ownerYear: ownerYear() }));
    expect(barText()).toBeNull();
  });

  it('counts none of the rows the building carries: the answer is all there is', async () => {
    await render(
      building({
        ownerYear: ownerYear({ paid: 0, owed: 0 }),
        ownerMonthlyExpenses: [
          {
            _id: 'r1',
            term: 2031030100,
            amount: 500,
            source: 'owner-fixed',
            expenseId: 'x',
            payments: []
          }
        ]
      })
    );
    expect(barText()).toBeNull();
  });
});

describe('the owner bar of an answer WITH `thisYear`: this year’s months, earlier years on a line', () => {
  it('«Οφειλές ιδιοκτητών» and the figure beside the bar are this year’s; the earlier years are the line', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          paid: 0,
          owed: 230,
          thisYear: { year: 2027, owed: 30, earlierYears: 200 }
        })
      })
    );
    const text = barText();
    expect(text).toContain('0,00 € / 30,00 €');
    expect(text).toContain('Οφειλές ιδιοκτητών: 30,00 €');
    expect(text).toContain('● Οφειλή προηγούμενων ετών: 200,00 €');
    expect(text).not.toContain('230,00');
  });

  it('is drawn when only earlier years are owed: a bar of 0,00 € / 0,00 € and the line', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          paid: 0,
          owed: 200,
          thisYear: { year: 2027, owed: 0, earlierYears: 200 }
        })
      })
    );
    const text = barText();
    expect(text).toContain('0,00 € / 0,00 €');
    expect(text).toContain('Οφειλές ιδιοκτητών: 0,00 €');
    expect(text).toContain('● Οφειλή προηγούμενων ετών: 200,00 €');
  });

  it('is not drawn when nothing is paid, nothing is of this year and nothing is earlier', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          thisYear: { year: 2027, owed: 0, earlierYears: 0 }
        })
      })
    );
    expect(barText()).toBeNull();
  });
});

// The income rows of the same card are split the same way, by the months of each lease: «Σύνολο» is
// the yearly amount the page has always counted (the lease's active months of the year), «(έως
// <μήνα>)» the part of those months up to the organisation's current month, «(εκτ.)» the rest.
// The year and the month are the answer's; the browser says August 2031 in every test unless a
// test moves it on purpose.
describe('the income rows follow the same split, month by month of each lease', () => {
  const rent = 1000;
  const charge = 50;
  // one unit, one lease: rent 1.000 and 50 of charges on rent a month
  const rented = (tenant = {}, prop = {}, extra = {}) => {
    mockData.properties = [{ _id: 'p1' }];
    mockData.tenants = [
      {
        _id: 't1',
        name: 'ΔΟΚΙΜΗ ΕΝΟΙΚΙΑΣΤΗΣ',
        properties: [
          { propertyId: 'p1', rent, expenses: [{ amount: charge }], ...prop }
        ],
        ...tenant
      }
    ];
    return building({
      units: [{ _id: 'u1', propertyId: 'p1', owners: [] }],
      ...extra
    });
  };
  const moveBrowserTo = (iso) => jest.setSystemTime(new Date(iso));
  const income = () => ({
    income: rowOf('Έσοδα').slice(1),
    rents: rowOf('Ενοίκια').slice(1),
    charges: rowOf('Δαπάνες επί ενοικίου').slice(1)
  });
  const e = (n) =>
    n.toLocaleString('el-GR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }) + ' €';
  // the three columns of a row of n a month, with `done` of `all` months to date
  const split = (monthly, done, all) => [
    e(monthly * done),
    e(monthly * (all - done)),
    e(monthly * all)
  ];

  it('a lease for the whole year, at a January clock: one month to date, eleven estimated', async () => {
    await render(
      rented({}, {}, { ownerYear: ownerYear({ year: 2027, month: 1 }) })
    );
    expect(income()).toEqual({
      income: split(rent + charge, 1, 12),
      rents: split(rent, 1, 12),
      charges: split(charge, 1, 12)
    });
    expect(headerCells()[1]).toBe('(έως Ιανουαρίου)');
  });

  it('the same lease at a June clock: six months to date, six estimated', async () => {
    await render(
      rented({}, {}, { ownerYear: ownerYear({ year: 2027, month: 6 }) })
    );
    expect(income()).toEqual({
      income: split(rent + charge, 6, 12),
      rents: split(rent, 6, 12),
      charges: split(charge, 6, 12)
    });
  });

  it('in December everything is to date, and nothing is estimated', async () => {
    await render(
      rented({}, {}, { ownerYear: ownerYear({ year: 2027, month: 12 }) })
    );
    expect(income().income).toEqual(split(rent + charge, 12, 12));
    expect(income().rents).toEqual(split(rent, 12, 12));
  });

  it('a lease that ends in March 2027: nothing after March, in either column', async () => {
    await render(
      rented(
        { endDate: '31/03/2027' },
        {},
        { ownerYear: ownerYear({ year: 2027, month: 1 }) }
      )
    );
    // January to date, February and March estimated
    expect(income().rents).toEqual(split(rent, 1, 3));
    expect(income().charges).toEqual(split(charge, 1, 3));
    await act(async () => root.unmount());
    container.remove();
    await render(
      rented(
        { endDate: '31/03/2027' },
        {},
        { ownerYear: ownerYear({ year: 2027, month: 6 }) }
      )
    );
    // the lease is over: its three months are all to date, none estimated
    expect(income().rents).toEqual(split(rent, 3, 3));
    expect(income().income).toEqual(split(rent + charge, 3, 3));
  });

  it('a lease that starts in July 2027, at a September clock: July–September to date, October–December estimated', async () => {
    moveBrowserTo('2027-09-15T10:00:00Z');
    await render(
      rented(
        { beginDate: '01/07/2027' },
        {},
        { ownerYear: ownerYear({ year: 2027, month: 9 }) }
      )
    );
    expect(income().rents).toEqual(split(rent, 3, 6));
    expect(income().charges).toEqual(split(charge, 3, 6));
  });

  it('a lease that has not begun at the clock is, as before, in no figure at all', async () => {
    moveBrowserTo('2027-01-15T10:00:00Z');
    await render(
      rented(
        { beginDate: '01/07/2027' },
        {},
        { ownerYear: ownerYear({ year: 2027, month: 1 }) }
      )
    );
    expect(income().rents).toEqual([e(0), e(0), e(0)]);
  });

  it('the year of the income is the answer’s, not the browser’s: a lease that ends in December 2027 is a whole year of 2027', async () => {
    // the browser says 2031: by its year the lease was over long ago
    await render(
      rented(
        { endDate: '31/12/2027' },
        {},
        { ownerYear: ownerYear({ year: 2027, month: 4 }) }
      )
    );
    expect(income().rents).toEqual(split(rent, 4, 12));
  });

  it('«Καθαρό» follows in each column: the income less the owner expenses, column by column', async () => {
    await render(
      rented(
        {},
        { expenses: [] },
        {
          ownerYear: ownerYear({
            year: 2027,
            month: 1,
            toDate: 100,
            toCome: 1100,
            total: 1200,
            expenses: [line('ΕΞΟΔΟ ΔΟΚΙΜΗ', 100, 1100)]
          })
        }
      )
    );
    expect(rowOf('Έσοδα').slice(1)).toEqual(split(rent, 1, 12));
    // 1.000 − 100 | 11.000 − 1.100 | 12.000 − 1.200
    expect(rowOf('Καθαρό (προ φόρου)')).toEqual([
      'Καθαρό (προ φόρου)',
      e(900),
      e(9900),
      e(10800)
    ]);
  });

  it('with no answer the income is as it was: all of it under the first column', async () => {
    await render(rented());
    expect(income().rents).toEqual([e(12000), e(0), e(12000)]);
  });
});

// «Έξοδα ιδιοκτήτη» is a row whose convention is «a cost reads as a deduction»: a cost is printed
// with a «−» before its amount, so that the three figures of the row add up as printed. An
// estimate that LOWERS the expected cost (a month typed, paid and cleared holds more than the
// average would record) is a negative cost: it reads «+», and −1.000 + 40 = −960 still holds.
describe('the row «Έξοδα ιδιοκτήτη» reads a cost as a deduction, and a negative cost as an addition', () => {
  it('a cost, in each of the three columns: «−»', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          toDate: 1000,
          toCome: 40,
          total: 1040,
          expenses: [line('ΕΞΟΔΟ ΔΟΚΙΜΗ', 0, 40)]
        })
      })
    );
    expect(rowOf('Έξοδα ιδιοκτήτη')).toEqual([
      'Έξοδα ιδιοκτήτη',
      '−1.000,00 €',
      '−40,00 €',
      '−1.040,00 €'
    ]);
  });

  it('zero: no sign at all, never «−0,00 €» or «+0,00 €»', async () => {
    await render(building({ ownerYear: ownerYear() }));
    expect(rowOf('Έξοδα ιδιοκτήτη')).toEqual([
      'Έξοδα ιδιοκτήτη',
      '0,00 €',
      '0,00 €',
      '0,00 €'
    ]);
  });

  it('an estimate of −40 lowers the cost: «−1.000,00 € | +40,00 € | −960,00 €» — the three add up; the expense’s own line prints its raw cost', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          toDate: 1000,
          toCome: -40,
          total: 960,
          expenses: [line('ΕΞΟΔΟ ΔΟΚΙΜΗ', 0, -40)]
        })
      })
    );
    expect(rowOf('Έξοδα ιδιοκτήτη')).toEqual([
      'Έξοδα ιδιοκτήτη',
      '−1.000,00 €',
      '+40,00 €',
      '−960,00 €'
    ]);
    // the expense's own line is the raw cost, as it always was
    expect(rowOf('ΕΞΟΔΟ ΔΟΚΙΜΗ')).toEqual([
      'ΕΞΟΔΟ ΔΟΚΙΜΗ',
      '0,00 €',
      '−40,00 €',
      '−40,00 €'
    ]);
    // «Καθαρό» prints its own signed value: 0 − 1.000 | 0 + 40 | 0 − 960
    expect(rowOf('Καθαρό (προ φόρου)')).toEqual([
      'Καθαρό (προ φόρου)',
      '−1.000,00 €',
      '40,00 €',
      '−960,00 €'
    ]);
  });
});
