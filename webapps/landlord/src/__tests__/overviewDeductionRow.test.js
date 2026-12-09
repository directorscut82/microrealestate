/**
 * @jest-environment jsdom
 */
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import el from '../../locales/el/common.json';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { StoreContext } from '../store';

// «Επισκόπηση», «Ετήσια προβολή», the row «Έξοδα ιδιοκτήτη»: a row whose convention is «a cost
// reads as a deduction» — «−» before the amount, so that the three figures add up as printed.
// An estimate that LOWERS the expected cost is a negative cost and reads «+»; zero has no sign.
// The page is rendered as it is, with the answer of the server it is given.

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
  QueryKeys: { DASHBOARD: 'dashboard' },
  fetchOverview: async () => mockAnswer.overview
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
async function render(ownerExpenses, estimate, income = 0) {
  mockAnswer.overview = {
    year: 2026,
    totals: {
      income,
      incomeOwed: 0,
      ownerExpenses,
      net: income - ownerExpenses,
      projection: { incomeEstimate: 0, ownerExpensesEstimate: estimate }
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
          <Overview />
        </StoreContext.Provider>
      </QueryClientProvider>
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  return container;
}
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

// the cells of the rows of the projection table: [label, …cells]
const projectionRows = () => {
  const table = [...container.querySelectorAll('table')].find((t) =>
    t.textContent.includes('εκτίμηση υπόλοιπων μηνών')
  );
  return [...table.querySelectorAll('tbody tr')].map((tr) =>
    [...tr.children].map((c) => clean(c.textContent))
  );
};
const ownerRow = () => projectionRows().find((r) => r[0] === 'Έξοδα ιδιοκτήτη');

describe('«Επισκόπηση»: the row «Έξοδα ιδιοκτήτη» of «Ετήσια προβολή»', () => {
  it('a cost, in each of the three columns: «−»', async () => {
    await render(1000, 40);
    expect(ownerRow()).toEqual([
      'Έξοδα ιδιοκτήτη',
      '−1.000,00 €',
      '−40,00 €',
      '−1.040,00 €'
    ]);
  });

  it('zero: no sign at all, never «−0,00 €» or «+0,00 €»', async () => {
    await render(0, 0);
    expect(ownerRow()).toEqual([
      'Έξοδα ιδιοκτήτη',
      '0,00 €',
      '0,00 €',
      '0,00 €'
    ]);
  });

  it('an estimate of −40 lowers the cost: «−1.000,00 € | +40,00 € | −960,00 €» — the three add up', async () => {
    await render(1000, -40);
    expect(ownerRow()).toEqual([
      'Έξοδα ιδιοκτήτη',
      '−1.000,00 €',
      '+40,00 €',
      '−960,00 €'
    ]);
    // «Καθαρό κέρδος» prints its own signed value: 0 − 1.000 | 0 + 40 | 0 − 960
    expect(
      projectionRows().find((r) => r[0] === 'Καθαρό κέρδος (προ φόρου)')
    ).toEqual([
      'Καθαρό κέρδος (προ φόρου)',
      '−1.000,00 €',
      '40,00 €',
      '−960,00 €'
    ]);
  });

  it('the income row, which is no deduction, keeps its own figures', async () => {
    await render(1000, -40, 3600);
    expect(projectionRows().find((r) => r[0] === 'Έσοδα')).toEqual([
      'Έσοδα',
      '3.600,00 €',
      '0,00 €',
      '3.600,00 €'
    ]);
  });
});
