/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react-dom/test-utils';
import BuildingDashboard from '../components/buildings/BuildingDashboard';
import { createRoot } from 'react-dom/client';
import el from '../../locales/el/common.json';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { StoreContext } from '../store';
import YearFigures from '../components/dashboard/YearFigures';

// Order CC: what tenants pay for the building's common charges (κοινόχρηστα) is not the owner's
// income. The screens PRINT what the server answers: the overview's card «Ετήσια προβολή» gets
// one muted row under the net («Κοινόχρηστα ενοικιαστών») and a note, the building's card
// «Από 01/01/<έτος>» a muted line under the rent bar, the dashboard's yearly bars read the
// income figures of the answer. A negative net is drawn in oxide with the real minus, a positive
// one in olive, zero in plain ink. The pages are rendered as they are, in Greek, with the real
// language files; a key a file lacks shows up as the bare English key, as on the screen.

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
  useRouter: () => ({
    query: { organization: 'org', year: '2026' },
    push: jest.fn()
  })
}));
const mockAnswer = { overview: null };
jest.mock('../utils/restcalls', () => ({
  QueryKeys: {
    DASHBOARD: 'dashboard',
    PROPERTIES: 'properties',
    TENANTS: 'tenants'
  },
  fetchOverview: async () => mockAnswer.overview,
  fetchProperties: async () => [],
  fetchTenants: async () => []
}));
jest.mock('../components/Authentication', () => ({
  withAuthentication: (C) => C
}));
// the charts are not what is read here, except the data the yearly bars are given
const mockChart = { data: null, tooltip: null };
jest.mock('recharts', () => {
  const none = () => null;
  return {
    Bar: none,
    BarChart: ({ data, children }) => {
      mockChart.data = data;
      // the children are what holds the hover box
      return require('react').createElement(
        require('react').Fragment,
        null,
        children
      );
    },
    CartesianGrid: none,
    Legend: none,
    Line: none,
    LineChart: none,
    ReferenceLine: none,
    Tooltip: ({ content }) => {
      mockChart.tooltip = content;
      return null;
    },
    XAxis: none,
    YAxis: none
  };
});
jest.mock('../components/ui/chart', () => ({
  ChartContainer: ({ children }) => children
}));

const transCore = require('next-translate/lib/cjs/transCore').default;
mockTranslate.t = transCore({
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

const store = {
  organization: { selected: { locale: 'el', currency: 'EUR' } }
};
const clean = (s) =>
  String(s)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

let container;
let root;
async function mount(element) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <StoreContext.Provider value={store}>{element}</StoreContext.Provider>
      </QueryClientProvider>
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
}
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

// ---------------------------------------------------------------------------------------------
// «Επισκόπηση»

async function renderOverview(totals = {}) {
  mockAnswer.overview = {
    year: 2026,
    totals: {
      income: 0,
      incomeOwed: 0,
      ownerExpenses: 0,
      net: 0,
      projection: { incomeEstimate: 0, ownerExpensesEstimate: 0 },
      ...totals
    },
    perBuilding: [],
    perOwner: [],
    monthly: [],
    katanomes: {},
    arrears: [],
    repairs: {}
  };
  const Overview = (await import('../pages/[organization]/overview/[year]'))
    .default;
  await mount(<Overview />);
}

const NET = 'Καθαρό κέρδος (προ φόρου)';
const COMMON = 'Κοινόχρηστα ενοικιαστών';
const NOTE =
  'Δεν υπολογίζονται στα έσοδα: καλύπτουν τα κοινά έξοδα των κτιρίων.';

const projectionTable = () =>
  [...container.querySelectorAll('table')].find((t) =>
    t.textContent.includes('εκτίμηση υπόλοιπων μηνών')
  );
const projectionTrs = () => [...projectionTable().querySelectorAll('tbody tr')];
const rowOf = (label) =>
  projectionTrs().find((tr) => clean(tr.children[0].textContent) === label);
const figuresOf = (tr) => [...tr.children].slice(1);
const noteOf = () =>
  [...container.querySelectorAll('p')].find(
    (p) => clean(p.textContent) === NOTE
  );

// the colour classes an element, or anything inside it, carries: the cell's own classes count
// as much as the figure's, so a colour hard-coded on the cell shows
const colourOf = (el) => {
  const found = new Set();
  for (const n of [el, ...el.querySelectorAll('*')]) {
    for (const c of ['text-oxide', 'text-olive']) {
      if (n.classList.contains(c)) found.add(c);
    }
  }
  return [...found].sort();
};
const OXIDE = ['text-oxide'];
const OLIVE = ['text-olive'];
const PLAIN = [];

// «Διαφορά» of the second card: its figure is the element after the label
const differenceFigure = () => {
  const label = [...container.querySelectorAll('span')].find(
    (s) => clean(s.textContent) === 'Διαφορά'
  );
  return label.nextElementSibling;
};

const NET_CASES = [
  {
    name: 'mixed signs: a negative figure oxide with «−», a positive one olive',
    totals: {
      income: 10610,
      incomeOwed: 9550,
      ownerExpenses: 20430.6,
      net: -9820.6,
      projection: { incomeEstimate: 0, ownerExpensesEstimate: 664.08 }
    },
    net: [
      ['−9.820,60 €', OXIDE],
      ['8.885,92 €', OLIVE],
      ['−934,68 €', OXIDE]
    ],
    difference: ['−9.820,60 €', OXIDE]
  },
  {
    name: 'positive and zero: olive, and plain ink for the zero estimate',
    totals: { income: 5000, ownerExpenses: 1000, net: 4000 },
    net: [
      ['4.000,00 €', OLIVE],
      ['0,00 €', PLAIN],
      ['4.000,00 €', OLIVE]
    ],
    difference: ['4.000,00 €', OLIVE]
  },
  {
    name: 'zero but for float noise (+5e-17): plain ink, not olive',
    totals: { income: 0.1 + 0.2, ownerExpenses: 0.3, net: 5.5e-17 },
    net: [
      ['0,00 €', PLAIN],
      ['0,00 €', PLAIN],
      ['0,00 €', PLAIN]
    ],
    difference: ['0,00 €', PLAIN]
  },
  {
    name: 'zero but for float noise (−5e-17): plain ink, not oxide, no minus sign',
    totals: { income: 0.3, ownerExpenses: 0.1 + 0.2, net: -5.5e-17 },
    net: [
      ['0,00 €', PLAIN],
      ['0,00 €', PLAIN],
      ['0,00 €', PLAIN]
    ],
    difference: ['0,00 €', PLAIN]
  },
  {
    name: 'zero: no colour at all',
    totals: { income: 1000, ownerExpenses: 1000, net: 0 },
    net: [
      ['0,00 €', PLAIN],
      ['0,00 €', PLAIN],
      ['0,00 €', PLAIN]
    ],
    difference: ['0,00 €', PLAIN]
  }
];

describe('«Επισκόπηση»: the colour of the net follows its sign', () => {
  it.each(NET_CASES)('the net row, $name', async ({ totals, net }) => {
    await renderOverview(totals);
    const cells = figuresOf(rowOf(NET));
    expect(cells.map((c) => clean(c.textContent))).toEqual(net.map(([s]) => s));
    expect(cells.map(colourOf)).toEqual(net.map(([, colour]) => colour));
  });

  it.each(NET_CASES)('«Διαφορά», $name', async ({ totals, difference }) => {
    await renderOverview(totals);
    const figure = differenceFigure();
    expect(clean(figure.textContent)).toBe(difference[0]);
    expect(colourOf(figure)).toEqual(difference[1]);
  });

  it('the net row stays bold, its figures in mono', async () => {
    await renderOverview(NET_CASES[0].totals);
    const tr = rowOf(NET);
    expect(tr.className).toContain('font-semibold');
    for (const cell of figuresOf(tr)) {
      expect(cell.className).toContain('font-mono');
      expect(cell.className).toContain('tabular-nums');
    }
  });
});

describe('«Επισκόπηση»: the row «Κοινόχρηστα ενοικιαστών» under the net', () => {
  it('received | still owed + estimate | total, every cell muted, after the net row', async () => {
    await renderOverview({
      income: 10610,
      ownerExpenses: 20430.6,
      net: -9820.6,
      passThrough: { received: 3, owed: 4121, estimate: 0 }
    });
    const trs = projectionTrs();
    const tr = rowOf(COMMON);
    expect(trs.indexOf(tr)).toBe(trs.indexOf(rowOf(NET)) + 1);
    expect([...tr.children].map((c) => clean(c.textContent))).toEqual([
      COMMON,
      '3,00 €',
      '4.121,00 €',
      '4.124,00 €'
    ]);
    for (const cell of tr.children) {
      expect(cell.className).toContain('text-ink-muted');
      expect(colourOf(cell)).toEqual(PLAIN);
    }
    for (const cell of figuresOf(tr)) {
      expect(cell.className).toContain('font-mono');
      expect(cell.className).toContain('tabular-nums');
      expect(cell.className).not.toContain('font-semibold');
    }
    expect(tr.className).not.toContain('font-semibold');
    expect(tr.className).toContain('border-t');
    expect(tr.className).toContain('border-stone-line');
  });

  it('the middle figure adds the estimate of the months to come to what is still owed', async () => {
    await renderOverview({
      passThrough: { received: 3, owed: 4121, estimate: 250.5 }
    });
    expect(
      [...rowOf(COMMON).children].map((c) => clean(c.textContent))
    ).toEqual([COMMON, '3,00 €', '4.371,50 €', '4.374,50 €']);
  });

  it('the note «Δεν υπολογίζονται στα έσοδα…» sits under the table, in the same card, muted', async () => {
    await renderOverview({
      passThrough: { received: 3, owed: 4121, estimate: 0 }
    });
    const note = noteOf();
    expect(note).toBeTruthy();
    expect(projectionTable().nextElementSibling).toBe(note);
    expect(note.className).toContain('text-label');
    expect(note.className).toContain('text-ink-muted');
    expect(note.parentElement.contains(projectionTable())).toBe(true);
  });

  it('only an estimate to come is enough to show the row and the note', async () => {
    await renderOverview({
      passThrough: { received: 0, owed: 0, estimate: 80 }
    });
    expect(
      [...rowOf(COMMON).children].map((c) => clean(c.textContent))
    ).toEqual([COMMON, '0,00 €', '80,00 €', '80,00 €']);
    expect(noteOf()).toBeTruthy();
  });

  it.each([
    ['all zero', { received: 0, owed: 0, estimate: 0 }],
    ['absent', undefined]
  ])('%s: neither the row nor the note', async (_name, passThrough) => {
    await renderOverview({ net: 100, income: 100, passThrough });
    expect(rowOf(COMMON)).toBeUndefined();
    expect(noteOf()).toBeUndefined();
    expect(container.textContent).not.toContain(COMMON);
    // the net row is the last row of the table, as it always was
    const trs = projectionTrs();
    expect(trs.at(-1)).toBe(rowOf(NET));
  });
});

// ---------------------------------------------------------------------------------------------
// the building page, card «Από 01/01/<έτος>»

const ownerYear = (extra = {}) => ({
  year: 2027,
  month: 1,
  toDate: 0,
  toCome: 0,
  total: 0,
  variable: 0,
  expenses: [],
  other: { toDate: 0, toCome: 0, total: 0 },
  shares: {
    vacant: { toDate: 0, toCome: 0, total: 0 },
    ownerResident: { toDate: 0, toCome: 0, total: 0 }
  },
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
const renderBuilding = (b) => mount(<BuildingDashboard building={b} />);

// the card «Από 01/01/<έτος>»
const card = () =>
  [...container.querySelectorAll('div')].find(
    (d) =>
      /^Από \d\d\/\d\d\/\d{4}/i.test(clean(d.textContent)) &&
      d.className.includes('p-5')
  );
const cardText = () => (card() ? clean(card().textContent) : null);
// what the card draws one under the other: [the rent bar and its line, the owner bar]
const barsOf = () => [...card().querySelector('.space-y-4').children];
const lineOf = () =>
  [...card().querySelectorAll('div')].find(
    (d) => clean(d.firstElementChild?.textContent) === COMMON
  );
const YTD = { collected: 1200, owed: 1000 };

describe('the building card «Από 01/01/<έτος>»: the line under the rent bar', () => {
  it('«Κοινόχρηστα ενοικιαστών» left, «received / billed» right, right under the foot of the rent bar', async () => {
    await renderBuilding(
      building({
        tenantRentYTD: { ...YTD, passThrough: { collected: 0, owed: 400 } },
        ownerYear: ownerYear({ paid: 50, owed: 20 })
      })
    );
    const [rent, owner] = barsOf();
    const [bar, line] = rent.children;
    // the bar counts rent only: it is the figures of the answer, the line is not in them
    expect(clean(bar.textContent)).toContain('Εισπράξεις ενοικίων');
    expect(clean(bar.textContent)).toContain('1.200,00 € / 2.200,00 €');
    expect(clean(bar.textContent)).toContain(
      'Ανεξόφλητο έως σήμερα: 1.000,00 €'
    );
    expect(rent.children).toHaveLength(2);
    expect(line).toBe(lineOf());
    expect([...line.children].map((c) => clean(c.textContent))).toEqual([
      COMMON,
      '0,00 € / 400,00 €'
    ]);
    expect(line.className).toContain('text-ink-muted');
    expect(line.className).toContain('text-label');
    expect(line.className).toContain('justify-between');
    expect(colourOf(line)).toEqual(PLAIN);
    // the bar and its line are ONE child of the card: the spacing between the bars is as it was
    expect(owner.textContent).toContain('Έξοδα ιδιοκτητών');
    expect(owner.textContent).not.toContain(COMMON);
  });

  it('what was collected counts: 150,00 € / 150,00 €', async () => {
    await renderBuilding(
      building({
        tenantRentYTD: {
          collected: 500,
          owed: 0,
          passThrough: { collected: 150, owed: 0 }
        }
      })
    );
    expect(clean(lineOf().children[1].textContent)).toBe('150,00 € / 150,00 €');
  });

  it.each([
    ['absent', YTD],
    ['zero', { ...YTD, passThrough: { collected: 0, owed: 0 } }]
  ])('%s: no line, the bar as it was', async (_name, tenantRentYTD) => {
    await renderBuilding(building({ tenantRentYTD }));
    const text = cardText();
    expect(text).toContain('1.200,00 € / 2.200,00 €');
    expect(text).toContain('Ανεξόφλητο έως σήμερα: 1.000,00 €');
    expect(text).not.toContain(COMMON);
  });

  it('a year whose only money is κοινόχρηστα: the card is there, with a rent bar of zero and the line', async () => {
    await renderBuilding(
      building({
        tenantRentYTD: {
          collected: 0,
          owed: 0,
          passThrough: { collected: 60, owed: 340 }
        }
      })
    );
    const text = cardText();
    expect(text).toContain('Εισπράξεις ενοικίων');
    expect(text).toContain('0,00 € / 0,00 €');
    expect(text).toContain(COMMON);
    expect(text).toContain('60,00 € / 400,00 €');
  });

  it('a year with no money at all, and no owner bar: no card', async () => {
    await renderBuilding(
      building({
        tenantRentYTD: {
          collected: 0,
          owed: 0,
          passThrough: { collected: 0, owed: 0 }
        }
      })
    );
    expect(container.textContent).not.toContain('Εισπράξεις ενοικίων');
  });

  it('with an owner bar but no money from tenants, the line stays out of the owner bar', async () => {
    await renderBuilding(
      building({
        tenantRentYTD: { collected: 0, owed: 0 },
        ownerYear: ownerYear({ paid: 50, owed: 20 })
      })
    );
    const text = cardText();
    expect(text).toContain('Έξοδα ιδιοκτητών');
    expect(text).not.toContain(COMMON);
  });
});

// ---------------------------------------------------------------------------------------------
// the dashboard's yearly bars

describe('the dashboard «Ενοίκια»: the bars read the income figures of the answer', () => {
  const renderYear = async (revenues) => {
    mockChart.data = null;
    await mount(<YearFigures dashboardData={{ revenues }} />);
    return mockChart.data;
  };

  it('paid / notPaid of a bar are incomePaid / incomeNotPaid; the tenants keep the whole figures beside their rent part', async () => {
    const tenants = [
      {
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        paid: 1500,
        due: 2200,
        incomePaid: 1200,
        incomeDue: 1800
      }
    ];
    const data = await renderYear([
      {
        month: '012020',
        paid: 1500,
        notPaid: 700,
        incomePaid: 1200,
        incomeNotPaid: 600,
        tenants
      }
    ]);
    expect(data).toHaveLength(1);
    expect(data[0].paid).toBe(1200);
    expect(data[0].notPaid).toBe(600);
    // the answer's whole figures are the tenant's debt fields: they stay in the data
    expect(data[0].tenants).toEqual(tenants);
  });

  // The hover box of a bar, as the page draws it: its header and its rows. Opened on the
  // content the chart was given.
  const hoverOf = async (revenues, month) => {
    const data = await renderYear(revenues);
    const row = data.find((d) => d.month === month);
    await mount(
      React.cloneElement(mockChart.tooltip, {
        active: true,
        payload: [{ payload: row }]
      })
    );
    const text = clean(container.textContent);
    const rows = [...container.querySelectorAll('div.font-mono')].map((d) =>
      clean(d.textContent)
    );
    return { text, rows };
  };
  const euros = (s) =>
    Number(
      s
        .replace(/[^\d,−-]/g, '')
        .replace('−', '-')
        .replace(',', '.')
    );
  // July of the real copy, in miniature: κοινόχρηστα unpaid, the rent all paid
  const JULY = {
    month: '072020',
    paid: 1913,
    notPaid: 225,
    incomePaid: 1910,
    incomeNotPaid: 0,
    tenants: [
      { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', paid: 1610, due: 1666, incomePaid: 1610, incomeDue: 1610 },
      { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', paid: 303, due: 360, incomePaid: 300, incomeDue: 300 }
    ]
  };

  it('the hover box: the header is the sum of its rows, the rows are each tenant’s rent paid / rent billed', async () => {
    const { text, rows } = await hoverOf([JULY], '072020');
    expect(text).toContain('Εισπραχθέντα1.910,00 €');
    // nothing of the rent is owed: no «Ανεξόφλητο έως σήμερα» line, as on the live bar
    expect(text).not.toContain('Ανεξόφλητο έως σήμερα');
    expect(rows).toContain('ΔΟΚΙΜΗ ΒΗΤΑ300,00 € / 300,00 €');
    expect(rows).toContain('ΔΟΚΙΜΗ ΑΛΦΑ1.610,00 € / 1.610,00 €');
    const collected = rows
      .filter((r) => r.includes(' / '))
      .map((r) => euros(r.replace(/^\D+/, '').split(' / ')[0]))
      .reduce((a, b) => a + b, 0);
    expect(collected).toBe(1910);
  });

  it('the hover box: «Οφειλές» is what the rows owe in rent, when above zero', async () => {
    const DEC = {
      month: '122020',
      paid: 0,
      notPaid: 2380,
      incomePaid: 0,
      incomeNotPaid: 600,
      tenants: [
        { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', paid: 0, due: 2876, incomePaid: 0, incomeDue: 300 },
        { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', paid: 0, due: 1857, incomePaid: 0, incomeDue: 300 }
      ]
    };
    const { text, rows } = await hoverOf([DEC], '122020');
    expect(text).toContain('Εισπραχθέντα0,00 €');
    expect(text).toContain('Ανεξόφλητο έως σήμερα600,00 €');
    const owed = rows
      .filter((r) => r.includes(' / '))
      .map((r) => {
        const [p, d] = r.replace(/^\D+/, '').split(' / ');
        return Math.max(0, euros(d) - euros(p));
      })
      .reduce((a, b) => a + b, 0);
    expect(owed).toBe(600);
  });

  it('an answer without the rent part of the rows reads the whole figures, as before', async () => {
    const { rows } = await hoverOf(
      [
        {
          month: '012020',
          paid: 500,
          notPaid: 0,
          tenants: [{ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', paid: 500, due: 500 }]
        }
      ],
      '012020'
    );
    expect(rows).toContain('ΔΟΚΙΜΗ ΑΛΦΑ500,00 € / 500,00 €');
  });

  it('a year whose only money is κοινόχρηστα: the chart is drawn, with bars of zero', async () => {
    const data = await renderYear([
      { month: '012020', paid: 60, notPaid: 340, incomePaid: 0, incomeNotPaid: 0 }
    ]);
    expect(data).not.toBeNull();
    expect(data.map((d) => [d.paid, d.notPaid])).toEqual([[0, 0]]);
  });

  it('a year with no money at all: no chart', async () => {
    const data = await renderYear([
      { month: '012020', paid: 0, notPaid: 0, incomePaid: 0, incomeNotPaid: 0 }
    ]);
    expect(data).toBeNull();
  });

  it('a month that is all κοινόχρηστα reads zero, not the whole figure; an answer without the income fields reads the whole', async () => {
    const data = await renderYear([
      {
        month: '012020',
        paid: 1500,
        notPaid: 700,
        incomePaid: 1200,
        incomeNotPaid: 600
      },
      {
        month: '022020',
        paid: 400,
        notPaid: 80,
        incomePaid: 0,
        incomeNotPaid: 0
      },
      { month: '032020', paid: 300, notPaid: 20 }
    ]);
    expect(data.map((d) => [d.paid, d.notPaid])).toEqual([
      [1200, 600],
      [0, 0],
      [300, 20]
    ]);
  });

  it('the months to come stay zero', async () => {
    const data = await renderYear([
      {
        month: '012020',
        paid: 10,
        notPaid: 5,
        incomePaid: 10,
        incomeNotPaid: 5
      },
      {
        month: '122099',
        paid: 99,
        notPaid: 98,
        incomePaid: 97,
        incomeNotPaid: 96
      }
    ]);
    expect(data.map((d) => [d.paid, d.notPaid])).toEqual([
      [10, 5],
      [0, 0]
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// the six language files

const LANGUAGES = ['en', 'el', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR'];
const KEY_ROW = "Tenants' common charges";
const KEY_NOTE =
  "Not counted as income: they cover the buildings' shared expenses.";
const TAX_KEY =
  'Tax is computed on rents only (95% × art. 40 brackets), excluding charges on rent.';
const GREEK = {
  [KEY_ROW]: 'Κοινόχρηστα ενοικιαστών',
  [KEY_NOTE]:
    'Δεν υπολογίζονται στα έσοδα: καλύπτουν τα κοινά έξοδα των κτιρίων.'
};
const rawFile = (l) =>
  fs.readFileSync(
    path.join(__dirname, `../../locales/${l}/common.json`),
    'utf8'
  );

describe('the two new keys, in the six language files', () => {
  it.each(LANGUAGES)(
    '%s: the Greek as approved, the English text elsewhere',
    (l) => {
      const file = JSON.parse(rawFile(l));
      for (const key of [KEY_ROW, KEY_NOTE]) {
        expect(file[key]).toBe(l === 'el' ? GREEK[key] : key);
      }
    }
  );

  it.each(LANGUAGES)(
    '%s: each key once, right after the key of the tax note',
    (l) => {
      const raw = rawFile(l);
      for (const key of [KEY_ROW, KEY_NOTE]) {
        expect(raw.split(`\n  ${JSON.stringify(key)}:`).length - 1).toBe(1);
      }
      const keys = Object.keys(JSON.parse(raw));
      const at = keys.indexOf(TAX_KEY);
      expect(at).toBeGreaterThan(-1);
      expect(keys[at + 1]).toBe(KEY_ROW);
      expect(keys[at + 2]).toBe(KEY_NOTE);
      expect(keys.indexOf(KEY_NOTE)).not.toBe(keys.length - 1);
    }
  );
});
