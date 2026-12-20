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

// Order OB: the OWNER bar of the building's card «Από 01/01/<έτος>» counts THIS year's months that
// have come, as the server answers in `ownerYear.thisYear`: «Έξοδα ιδιοκτητών {paid} / {paid +
// thisYear.owed}», «Εξοφλημένα: {paid}», «Οφειλές ιδιοκτητών: {thisYear.owed}». What owners still owe
// for earlier years is ONE line under the owner bar, «● Οφειλή προηγούμενων ετών», the rent bar's line
// to the class. An answer without `thisYear` reads exactly as it did (buildingOwnerYearCard.test.js).
// The page is rendered as it is, in Greek, with the real language file.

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

const part = () => ({ toDate: 0, toCome: 0, total: 0 });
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
// must-hold 1 at 15/01/2027: 100 of November and 100 of December 2026 unpaid, 30 of January 2027
const JANUARY = ownerYear({
  owed: 230,
  paid: 0,
  thisYear: { year: 2027, owed: 30, earlierYears: 200 }
});
// no rent at all: the card holds the owner bar only
const NO_RENT = {
  tenantRentYTD: {
    collected: 0,
    owed: 0,
    passThrough: { collected: 0, owed: 0 }
  },
  tenantRentThisYear: {
    year: 2027,
    settled: 0,
    left: 0,
    passThrough: { settled: 0, left: 0 },
    earlierYears: 0
  }
};
const building = (extra = {}) => ({
  _id: 'bbbbbbbbbbbbbbbbbbbbbbb1',
  name: 'ΚΤΙΡΙΟ ΔΟΚΙΜΗ',
  units: [],
  expenses: [],
  repairs: [],
  ownerMonthlyExpenses: [],
  uncollectedPayments: [],
  ...NO_RENT,
  ...extra
});

const EARLIER = 'Οφειλή προηγούμενων ετών';
const OWNER = 'Έξοδα ιδιοκτητών';
const card = () =>
  [...container.querySelectorAll('div')].find(
    (d) =>
      /^Από \d\d\/\d\d\/\d{4}/i.test(clean(d.textContent)) &&
      d.className.includes('p-5')
  );
const cardText = () => (card() ? clean(card().textContent) : null);
// what the card draws one under the other
const barsOf = () => [...card().querySelector('.space-y-4').children];
const ownerBar = () =>
  barsOf().find((b) => clean(b.textContent).startsWith(OWNER));
const rentBar = () =>
  barsOf().find((b) => clean(b.textContent).startsWith('Εισπράξεις ενοικίων'));
// the line «● …» directly under a bar
const earlierLineOf = (bar) =>
  [...bar.children].find((d) => clean(d.textContent).startsWith('●'));
const fillOf = (bar) => bar.querySelector('[style*="width"]')?.style.width;
// the shape of an element: tags and classes, all the way down
const shapeOf = (n) => ({
  tag: n.tagName,
  cls: n.className,
  kids: [...n.children].map(shapeOf)
});

describe('with `thisYear`: the owner bar counts this year’s months, earlier years on a line', () => {
  it('January: «0,00 € / 30,00 €», «Εξοφλημένα: 0,00 €», «Οφειλές ιδιοκτητών: 30,00 €», the line 200,00 €', async () => {
    await render(building({ ownerYear: JANUARY }));
    const bar = ownerBar();
    const text = clean(bar.textContent);
    expect(text).toContain(`${OWNER}0,00 € / 30,00 €`);
    expect(text).toContain('Εξοφλημένα: 0,00 €');
    expect(text).toContain('Οφειλές ιδιοκτητών: 30,00 €');
    expect(clean(earlierLineOf(bar).textContent)).toBe(
      `● ${EARLIER}: 200,00 €`
    );
    // the whole debt of today is in no figure of the card
    expect(cardText()).not.toContain('230,00');
    expect(fillOf(bar)).toBe('0%');
  });

  it('the line is the last thing of the owner bar, under its feet', async () => {
    await render(building({ ownerYear: JANUARY }));
    const kids = [...ownerBar().children];
    expect(kids).toHaveLength(2);
    expect(clean(kids[0].textContent)).toMatch(
      /^Έξοδα ιδιοκτητών.*Οφειλές ιδιοκτητών: 30,00 €$/
    );
    expect(kids[1]).toBe(earlierLineOf(ownerBar()));
  });

  it('paid on this year’s line: «30,00 € / 30,00 €», «Οφειλές ιδιοκτητών: 0,00 €», the line still 100,00 €', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          owed: 100,
          paid: 30,
          thisYear: { year: 2027, owed: 0, earlierYears: 100 }
        })
      })
    );
    const text = clean(ownerBar().textContent);
    expect(text).toContain('30,00 € / 30,00 €');
    expect(text).toContain('Εξοφλημένα: 30,00 €');
    expect(text).toContain('Οφειλές ιδιοκτητών: 0,00 €');
    expect(clean(earlierLineOf(ownerBar()).textContent)).toBe(
      `● ${EARLIER}: 100,00 €`
    );
    expect(fillOf(ownerBar())).toBe('100%');
  });

  it('OV2’s walk: «60,00 € / 60,00 €» and the line 60,00 €', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          owed: 60,
          paid: 60,
          thisYear: { year: 2027, owed: 0, earlierYears: 60 }
        })
      })
    );
    expect(clean(ownerBar().textContent)).toContain('60,00 € / 60,00 €');
    expect(clean(earlierLineOf(ownerBar()).textContent)).toBe(
      `● ${EARLIER}: 60,00 €`
    );
  });

  it('earlier years only: the card is drawn, the owner bar «0,00 € / 0,00 €» with no division by zero, and the line', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          owed: 100,
          paid: 0,
          thisYear: { year: 2027, owed: 0, earlierYears: 100 }
        })
      })
    );
    expect(cardText()).toMatch(/^Από 01\/01\/2027/);
    expect(barsOf()).toHaveLength(1);
    const text = clean(ownerBar().textContent);
    expect(text).toContain(`${OWNER}0,00 € / 0,00 €`);
    expect(text).toContain('Εξοφλημένα: 0,00 €');
    expect(text).toContain('Οφειλές ιδιοκτητών: 0,00 €');
    expect(clean(earlierLineOf(ownerBar()).textContent)).toBe(
      `● ${EARLIER}: 100,00 €`
    );
    expect(fillOf(ownerBar())).toBe('0%');
  });

  it.each([
    ['zero', { year: 2027, owed: 30, earlierYears: 0 }],
    ['absent', { year: 2027, owed: 30 }]
  ])('earlierYears %s: no line, the bar as it is', async (_name, thisYear) => {
    await render(
      building({ ownerYear: ownerYear({ owed: 30, paid: 0, thisYear }) })
    );
    expect(cardText()).not.toContain(EARLIER);
    expect(cardText()).not.toContain('●');
    expect(clean(ownerBar().textContent)).toContain('0,00 € / 30,00 €');
    expect([...ownerBar().children]).toHaveLength(1);
  });

  it('nothing paid, nothing of this year, nothing earlier: no owner bar, no card', async () => {
    await render(
      building({
        ownerYear: ownerYear({
          thisYear: { year: 2027, owed: 0, earlierYears: 0 }
        })
      })
    );
    expect(card()).toBeUndefined();
  });

  it('the line looks as the rent bar’s line above it: the same markup, classes, dot and size', async () => {
    await render(
      building({
        ownerYear: JANUARY,
        tenantRentThisYear: {
          year: 2027,
          settled: 100,
          left: 50,
          passThrough: { settled: 0, left: 0 },
          earlierYears: 900
        }
      })
    );
    const rentLine = earlierLineOf(rentBar());
    const ownerLine = earlierLineOf(ownerBar());
    expect(clean(rentLine.textContent)).toBe(`● ${EARLIER}: 900,00 €`);
    expect(clean(ownerLine.textContent)).toBe(`● ${EARLIER}: 200,00 €`);
    expect(shapeOf(ownerLine)).toEqual(shapeOf(rentLine));
    expect(ownerLine.className).toBe('text-label text-ink-soft mt-1.5');
    expect(ownerLine.children[0].className).toBe('text-oxide');
    expect(ownerLine.children[0].getAttribute('aria-hidden')).toBe('true');
  });

  it('the rent bar’s own line is untouched: its figure, and only one line under each bar', async () => {
    await render(
      building({
        ownerYear: JANUARY,
        tenantRentThisYear: {
          year: 2027,
          settled: 100,
          left: 50,
          passThrough: { settled: 0, left: 0 },
          earlierYears: 0
        }
      })
    );
    // the rent bar has no earlier debt: no line under it, the owners' 200 is not there
    expect(clean(rentBar().textContent)).not.toContain(EARLIER);
    expect(clean(rentBar().textContent)).toContain('100,00 € / 150,00 €');
    expect(clean(ownerBar().textContent)).toContain(`● ${EARLIER}: 200,00 €`);
    expect(container.textContent.split(EARLIER)).toHaveLength(2);
  });
});

describe('without `thisYear` the bar reads as it did', () => {
  it('«0,00 € / 230,00 €», «Οφειλές ιδιοκτητών: 230,00 €», no line', async () => {
    await render(building({ ownerYear: ownerYear({ owed: 230, paid: 0 }) }));
    const text = clean(ownerBar().textContent);
    expect(text).toContain('0,00 € / 230,00 €');
    expect(text).toContain('Οφειλές ιδιοκτητών: 230,00 €');
    expect(cardText()).not.toContain(EARLIER);
  });
});
