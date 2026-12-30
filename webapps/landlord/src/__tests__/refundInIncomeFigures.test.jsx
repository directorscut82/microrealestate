/**
 * @jest-environment jsdom
 *
 * L1B-INCOME: on the building card «Από 01/01/<έτος>» the line «Κοινόχρηστα ενοικιαστών» shows
 * whenever what was received, or received + still owed, is not zero: a credit line handed back can
 * make it negative, and it is shown with its minus (the landlord's decision of 30/12/2026). Without a
 * credit line neither is ever below zero, so the line shows exactly when it did (their sum above 0).
 * The cases are the api's table (services/api/src/__tests__/fixtures/refundIncome.cases.json): the
 * card's answer of each case, rendered as the page renders it, in Greek.
 */
import 'moment/locale/el';
import { act } from 'react-dom/test-utils';
import BuildingDashboard from '../components/buildings/BuildingDashboard';
import { createRoot } from 'react-dom/client';
import el from '../../locales/el/common.json';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { StoreContext } from '../store';

// Order IYB: the rent bar of the building's card «Από 01/01/<έτος>» counts THIS year's months that
// have come: what of their rent is paid by now and what is unpaid today, as the server answers in
// `tenantRentThisYear` (a sibling of `tenantRentYTD`). What tenants still owe from earlier years is
// ONE line under the bar, «Οφειλή προηγούμενων ετών». The year of the label is the answer's, not the
// browser's; an answer without `tenantRentThisYear` reads exactly as it did. The page is rendered as it
// is, in Greek, with the real language files: a key a file lacks shows up as the bare English key.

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
jest.mock('../utils/restcalls', () => ({
  QueryKeys: { PROPERTIES: 'properties', TENANTS: 'tenants' },
  fetchProperties: async () => [],
  fetchTenants: async () => []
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
// The browser says August 2031. The year of the label may not come from it when the server says one.
beforeEach(() => {
  jest.useFakeTimers({
    now: new Date('2031-08-20T10:00:00Z'),
    doNotFake: ALL_BUT_DATE
  });
});
afterEach(() => jest.useRealTimers());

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
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
}
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

// the answer of the building list / detail: the tile as it always was, and the new object beside it
const year = (extra = {}) => ({
  year: 2027,
  settled: 0,
  left: 170,
  passThrough: { settled: 0, left: 95 },
  earlierYears: 1325,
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
  tenantRentYTD: {
    collected: 0,
    owed: 1020,
    passThrough: { collected: 0, owed: 570 }
  },
  tenantRentThisYear: year(),
  ...extra
});

const COMMON = 'Κοινόχρηστα ενοικιαστών';
// the card «Από 01/01/<έτος>»
const card = () =>
  [...container.querySelectorAll('div')].find(
    (d) =>
      /^Από \d\d\/\d\d\/\d{4}/i.test(clean(d.textContent)) &&
      d.className.includes('p-5')
  );
const cardText = () => (card() ? clean(card().textContent) : null);
// a card with every figure 0 is not drawn (Q1's year): no card, no line
const lineOf = (label) =>
  card()
    ? [...card().querySelectorAll('div')].find((d) =>
        clean(d.textContent).startsWith(label)
      )
    : undefined;

const CASES =
  require('../../../../services/api/src/__tests__/fixtures/refundIncome.cases.json').cases;
// a figure as the card prints it: the app's minus, two decimals, the euro after a space
const printed = (n) =>
  `${n < 0 ? '[-−]' : ''}${Math.abs(n).toFixed(2).replace('.', ',')} €`;

describe('the card line «Κοινόχρηστα ενοικιαστών» with a credit line handed back', () => {
  it.each(CASES.map((c) => [c.name, c]))(
    'card line of the case: %s',
    async (_name, c) => {
      const pt = c.card.passThrough;
      await render(
        building({
          tenantRentYTD: {
            collected: 0,
            owed: 0,
            passThrough: { collected: pt.settled, owed: pt.left }
          },
          tenantRentThisYear: year({ ...c.card, year: 2026, earlierYears: 0 })
        })
      );
      const shown = pt.settled !== 0 || pt.settled + pt.left !== 0;
      const line = lineOf(COMMON);
      expect(Boolean(line)).toBe(shown);
      if (shown) {
        const total = Math.round((pt.settled + pt.left) * 100) / 100;
        expect(clean(line.textContent)).toMatch(
          new RegExp(`^${COMMON}${printed(pt.settled)} / ${printed(total)}$`)
        );
      }
    }
  );

  it('card line: received below 0, nothing owed (the line is shown, its minus inside its box)', async () => {
    await render(
      building({
        tenantRentThisYear: year({
          settled: 300,
          left: 0,
          passThrough: { settled: -30, left: 0 },
          earlierYears: 0
        })
      })
    );
    const line = lineOf(COMMON);
    expect(clean(line.textContent)).toMatch(
      new RegExp(`^${COMMON}[-−]30,00 € / [-−]30,00 €$`)
    );
  });

  it('card line: received below 0 and as much owed (sum 0): shown', async () => {
    await render(
      building({
        tenantRentThisYear: year({
          settled: 300,
          left: 20,
          passThrough: { settled: -20, left: 20 },
          earlierYears: 0
        })
      })
    );
    expect(clean(lineOf(COMMON).textContent)).toMatch(
      new RegExp(`^${COMMON}[-−]20,00 € / 0,00 €$`)
    );
  });

  it('hasRent: exact cover (rent 300 − a credit of 300, nothing paid) keeps the card, its bar and its line', async () => {
    await render(
      building({
        tenantRentYTD: {
          collected: 300,
          owed: 0,
          passThrough: { collected: -300, owed: 0 }
        },
        tenantRentThisYear: year({
          settled: 300,
          left: 0,
          passThrough: { settled: -300, left: 0 },
          earlierYears: 0
        })
      })
    );
    expect(cardText()).toContain('300,00 € / 300,00 €');
    expect(clean(lineOf(COMMON).textContent)).toMatch(
      new RegExp(`^${COMMON}−300,00 € / −300,00 €$`)
    );
  });

  it('card line: nothing received and nothing owed: no line, as before', async () => {
    await render(
      building({
        tenantRentThisYear: year({
          settled: 300,
          left: 0,
          passThrough: { settled: 0, left: 0 },
          earlierYears: 0
        })
      })
    );
    expect(cardText()).not.toContain(COMMON);
  });
});
