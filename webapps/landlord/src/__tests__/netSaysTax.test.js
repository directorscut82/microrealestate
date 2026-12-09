/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { act } from 'react-dom/test-utils';
import BuildingDashboard from '../components/buildings/BuildingDashboard';
import { createRoot } from 'react-dom/client';
import de from '../../locales/de-DE/common.json';
import el from '../../locales/el/common.json';
import en from '../../locales/en/common.json';
import es from '../../locales/es-CO/common.json';
import fr from '../../locales/fr-FR/common.json';
import pt from '../../locales/pt-BR/common.json';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { StoreContext } from '../store';

// Three figures are called «net»: the row «Καθαρό κέρδος» of «Ετήσια προβολή» and the building's
// column are BEFORE the owners' tax, the card's row «Καθαρό» is too, and the owner's «Καθαρά έσοδα»
// is AFTER it. The labels say which. The two columns keep ONE bracket: «(προ φόρου, προβολή)».
// The pages are rendered as they are, with the answer of the server they are given, in the
// language they are asked for; the real language files are read.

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
  default: () => ({ lang: mockTranslate.lang, t: mockTranslate.t })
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
// the charts are not what is read here
jest.mock('recharts', () => {
  const none = () => null;
  return {
    Bar: none,
    BarChart: none,
    CartesianGrid: none,
    Legend: none,
    Line: none,
    LineChart: none,
    ReferenceLine: none,
    Tooltip: none,
    XAxis: none,
    YAxis: none
  };
});
jest.mock('../components/ui/chart', () => ({
  ChartContainer: () => null
}));

const transCore = require('next-translate/lib/cjs/transCore').default;
const LANGUAGES = { el, en };
const speak = (lang) => {
  mockTranslate.lang = lang;
  mockTranslate.t = transCore({
    config: {
      keySeparator: false,
      nsSeparator: false,
      defaultNS: 'common',
      logger: () => {}
    },
    allNamespaces: { common: LANGUAGES[lang] },
    pluralRules: new Intl.PluralRules(lang),
    lang
  });
};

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

async function renderOverview(lang) {
  speak(lang);
  mockAnswer.overview = {
    year: 2026,
    totals: {
      income: 3600,
      incomeOwed: 0,
      ownerExpenses: 1000,
      net: 2600,
      projection: { incomeEstimate: 0, ownerExpensesEstimate: 0 }
    },
    perBuilding: [
      {
        buildingId: 'bbbbbbbbbbbbbbbbbbbbbbb1',
        name: 'ΚΤΙΡΙΟ ΔΟΚΙΜΗ',
        collected: 3600,
        collectedProjected: 4000,
        ownerExpenses: 1000,
        ownerExpensesProjected: 1200,
        net: 2600,
        netProjected: 2800
      }
    ],
    perOwner: [
      {
        ownerName: 'ΙΔΙΟΚΤΗΤΗΣ ΔΟΚΙΜΗ',
        income: 3600,
        incomeProjected: 4000,
        ownerExpenses: 1000,
        ownerExpensesProjected: 1200,
        tax: 300,
        taxProjected: 330,
        net: 2300,
        netProjected: 2470
      }
    ],
    monthly: [],
    katanomes: {},
    arrears: [],
    repairs: {}
  };
  const Overview = (await import('../pages/[organization]/overview/[year]'))
    .default;
  await mount(<Overview />);
}

// the rows of the table «Ετήσια προβολή»: [label, …cells]
const projectionRows = () => {
  const table = [...container.querySelectorAll('table')].find((t) =>
    t.textContent.includes('εκτίμηση υπόλοιπων μηνών')
  );
  return [...table.querySelectorAll('tbody tr')].map((tr) =>
    [...tr.children].map((c) => clean(c.textContent))
  );
};
const headersOfTableWith = (name) => {
  const table = [...container.querySelectorAll('table')].find((t) =>
    t.textContent.includes(name)
  );
  return [...table.querySelectorAll('thead th')].map((th) =>
    clean(th.textContent)
  );
};
const ownerHeaders = () => headersOfTableWith('ΙΔΙΟΚΤΗΤΗΣ ΔΟΚΙΜΗ');
const buildingHeaders = () => headersOfTableWith('ΚΤΙΡΙΟ ΔΟΚΙΜΗ');
const netRowOfProjection = () => projectionRows().at(-1);

const lastCellOf = (name) => {
  const row = [...container.querySelectorAll('tbody tr')].find((tr) =>
    tr.textContent.includes(name)
  );
  return [...row.children].map((c) => clean(c.textContent));
};

describe('«Επισκόπηση»: the row «Ετήσια προβολή» says it is before tax', () => {
  it('Greek: «Καθαρό κέρδος (προ φόρου)», its three figures as they were', async () => {
    await renderOverview('el');
    expect(netRowOfProjection()).toEqual([
      'Καθαρό κέρδος (προ φόρου)',
      '2.600,00 €',
      '0,00 €',
      '2.600,00 €'
    ]);
  });

  it('English: «Net profit (before tax)»', async () => {
    await renderOverview('en');
    expect(netRowOfProjection()[0]).toBe('Net profit (before tax)');
  });
});

describe('«Επισκόπηση»: the column of each owner is AFTER tax, the column of each building BEFORE it, one bracket each', () => {
  it('Greek: «Καθαρά έσοδα (μετά φόρου, προβολή)» and «Καθαρό κέρδος (προ φόρου, προβολή)»', async () => {
    await renderOverview('el');
    expect(ownerHeaders()).toEqual([
      'Ιδιοκτήτης',
      'Ενοίκια (προβολή)',
      'Έξοδα ιδιοκτήτη (προβολή)',
      'Φόρος εισοδήματος (προβολή)',
      'Καθαρά έσοδα (μετά φόρου, προβολή)'
    ]);
    expect(buildingHeaders()).toEqual([
      'Κτίριο',
      'Έσοδα (προβολή)',
      'Έξοδα ιδιοκτήτη (προβολή)',
      'Καθαρό κέρδος (προ φόρου, προβολή)',
      ''
    ]);
  });

  it('English: «Net earnings (after tax, projection)» and «Net profit (before tax, projection)»', async () => {
    await renderOverview('en');
    expect(ownerHeaders().at(-1)).toBe('Net earnings (after tax, projection)');
    expect(buildingHeaders()[3]).toBe('Net profit (before tax, projection)');
  });

  it.each(['el', 'en'])(
    '%s: a header has ONE bracket, never two, and the owner’s is never «before» nor the building’s «after»',
    async (lang) => {
      await renderOverview(lang);
      const owner = ownerHeaders().at(-1);
      const building = buildingHeaders()[3];
      for (const h of [owner, building]) {
        expect(h.match(/\(/g)).toHaveLength(1);
        expect(h.match(/\)/g)).toHaveLength(1);
      }
      const before = LANGUAGES[lang]['before tax'];
      const after = LANGUAGES[lang]['after tax'];
      expect(owner).toContain(after);
      expect(owner).not.toContain(before);
      expect(building).toContain(before);
      expect(building).not.toContain(after);
    }
  );

  it('the figures of the two columns are as they were: income, expenses, tax, net, and the projection in brackets', async () => {
    await renderOverview('el');
    expect(lastCellOf('ΙΔΙΟΚΤΗΤΗΣ ΔΟΚΙΜΗ').slice(1)).toEqual([
      '3.600,00 € (4.000,00 €)',
      '1.000,00 € (1.200,00 €)',
      '300,00 € (330,00 €)',
      '2.300,00 € (2.470,00 €)'
    ]);
    expect(lastCellOf('ΚΤΙΡΙΟ ΔΟΚΙΜΗ').slice(1, 4)).toEqual([
      '3.600,00 € (4.000,00 €)',
      '1.000,00 € (1.200,00 €)',
      '2.600,00 € (2.800,00 €)'
    ]);
  });
});

// the card «Ετήσια προβολή» of the building page
const emptyPart = { toDate: 0, toCome: 0, total: 0 };
const building = {
  _id: 'bbbbbbbbbbbbbbbbbbbbbbb1',
  name: 'ΚΤΙΡΙΟ ΔΟΚΙΜΗ',
  units: [],
  expenses: [],
  repairs: [],
  ownerMonthlyExpenses: [],
  uncollectedPayments: [],
  tenantRentYTD: { collected: 0, owed: 0 },
  ownerYear: {
    year: 2027,
    month: 1,
    toDate: 1000,
    toCome: 40,
    total: 1040,
    variable: 0,
    expenses: [],
    other: emptyPart,
    shares: { vacant: emptyPart, ownerResident: emptyPart },
    owed: 0,
    paid: 0
  }
};
async function renderCard(lang) {
  speak(lang);
  await mount(<BuildingDashboard building={building} />);
}
// the card is the first table of the page; its last row is the net
const cardNetRow = () => {
  const rows = [...container.querySelector('table').querySelectorAll('tr')];
  return [...rows.at(-1).children].map((c) => clean(c.textContent));
};

describe('a building’s card «Ετήσια προβολή»: the row «Καθαρό» says it is before tax', () => {
  it('Greek: «Καθαρό (προ φόρου)», its three figures as they were', async () => {
    await renderCard('el');
    expect(cardNetRow()).toEqual([
      'Καθαρό (προ φόρου)',
      '−1.000,00 €',
      '−40,00 €',
      '−1.040,00 €'
    ]);
  });

  it('English: «Net (before tax)»', async () => {
    await renderCard('en');
    expect(cardNetRow()[0]).toBe('Net (before tax)');
  });
});

describe('the two qualifiers exist in all six languages', () => {
  const FILES = { de, el, en, es, fr, pt };

  it.each(Object.keys(FILES))(
    '%s: «before tax» and «after tax» are words, not blanks',
    (l) => {
      for (const key of ['before tax', 'after tax']) {
        expect(typeof FILES[l][key]).toBe('string');
        expect(FILES[l][key].trim()).not.toBe('');
      }
    }
  );

  it('Greek is the owner’s wording; English says «before tax» / «after tax»; the four others are translated', () => {
    expect(el['before tax']).toBe('προ φόρου');
    expect(el['after tax']).toBe('μετά φόρου');
    expect(en['before tax']).toBe('before tax');
    expect(en['after tax']).toBe('after tax');
    for (const l of [de, es, fr, pt]) {
      expect(l['before tax']).not.toBe('before tax');
      expect(l['after tax']).not.toBe('after tax');
      expect(l['before tax']).not.toBe(l['after tax']);
    }
  });
});
