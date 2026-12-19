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
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import pt from '../../locales/pt-BR/common.json';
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
// the answer of the building list / detail: the tile as it always was, and the new object beside it
const year = (extra = {}) => ({
  year: 2027,
  settled: 0,
  left: 200,
  passThrough: { settled: 0, left: 80 },
  earlierYears: 1400,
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
    owed: 1200,
    passThrough: { collected: 0, owed: 480 }
  },
  tenantRentThisYear: year(),
  ...extra
});

const COMMON = 'Κοινόχρηστα ενοικιαστών';
const EARLIER = 'Οφειλή προηγούμενων ετών';
// the card «Από 01/01/<έτος>»
const card = () =>
  [...container.querySelectorAll('div')].find(
    (d) =>
      /^Από \d\d\/\d\d\/\d{4}/i.test(clean(d.textContent)) &&
      d.className.includes('p-5')
  );
const cardText = () => (card() ? clean(card().textContent) : null);
// what the card draws one under the other: [the rent bar with its lines, the owner bar]
const barsOf = () => [...card().querySelector('.space-y-4').children];
const lineOf = (label) =>
  [...card().querySelectorAll('div')].find((d) =>
    clean(d.textContent).startsWith(label)
  );
const earlierLine = () =>
  [...card().querySelectorAll('div')].find(
    (d) => d.children.length > 0 && clean(d.textContent).startsWith('●')
  );
// the colour classes an element, or anything inside it, carries
const colourOf = (el) => {
  const found = new Set();
  for (const n of [el, ...el.querySelectorAll('*')]) {
    for (const c of ['text-oxide', 'text-olive', 'bg-oxide', 'bg-olive']) {
      if (n.classList.contains(c)) found.add(c);
    }
  }
  return [...found].sort();
};
// the fill of the bar: its width in per cent
const fillOf = () => {
  const fills = [...card().querySelectorAll('[style*="width"]')];
  return fills[0]?.style.width;
};

describe('the card «Από 01/01/<έτος>» reads this year’s months, and earlier years apart', () => {
  it('the label’s year is the answer’s, not the browser’s (the browser says 2031)', async () => {
    await render(building());
    expect(cardText()).toMatch(/^Από 01\/01\/2027/);
    expect(cardText()).not.toContain('2031');
  });

  it('the bar is settled / (settled + left), the feet are «Εισπραχθέντα» and «Ανεξόφλητο έως σήμερα»', async () => {
    await render(
      building({
        tenantRentThisYear: year({ settled: 150, left: 50, earlierYears: 0 })
      })
    );
    const [rent] = barsOf();
    const text = clean(rent.textContent);
    expect(text).toContain('Εισπράξεις ενοικίων');
    expect(text).toContain('150,00 € / 200,00 €');
    expect(text).toContain('Εισπραχθέντα: 150,00 €');
    expect(text).toContain('Ανεξόφλητο έως σήμερα: 50,00 €');
    expect(fillOf()).toBe('75%');
    // none of the figures of the tile (0 / 1.200, 1.200 owed) is on the bar
    expect(text).not.toContain('1.200,00');
  });

  it('the grey line is this year’s κοινόχρηστα: settled / (settled + left)', async () => {
    await render(
      building({
        tenantRentThisYear: year({ passThrough: { settled: 20, left: 60 } })
      })
    );
    const line = lineOf(COMMON);
    expect([...line.children].map((c) => clean(c.textContent))).toEqual([
      COMMON,
      '20,00 € / 80,00 €'
    ]);
    expect(line.className).toContain('text-ink-muted');
  });

  it('the grey line is shown under the same condition as today, on the new figures', async () => {
    // the tile has κοινόχρηστα, this year's months have none: no grey line
    await render(
      building({
        tenantRentThisYear: year({ passThrough: { settled: 0, left: 0 } })
      })
    );
    expect(cardText()).not.toContain(COMMON);
  });

  it('«Οφειλή προηγούμενων ετών» is one line under the grey line, a dot in the owed colour and nothing else', async () => {
    await render(building());
    const [rent] = barsOf();
    // the bar, the grey line, the new line: the three, in that order
    expect([...rent.children].map((c) => clean(c.textContent).slice(0, 12))).toEqual([
      'Εισπράξεις ε',
      COMMON.slice(0, 12),
      `● ${EARLIER}`.slice(0, 12)
    ]);
    const line = rent.children[2];
    expect(line).toBe(earlierLine());
    expect(clean(line.textContent)).toBe(`● ${EARLIER}: 1.400,00 €`);
    // the dot is in the colour of the foot «Ανεξόφλητο έως σήμερα», nothing else of the line is
    const foot = [...rent.querySelectorAll('span')].find((s) =>
      clean(s.textContent).startsWith('Ανεξόφλητο έως σήμερα')
    );
    expect(colourOf(foot)).toEqual(['text-oxide']);
    const dot = line.children[0];
    expect(clean(dot.textContent)).toBe('●');
    expect(colourOf(dot)).toEqual(['text-oxide']);
    expect(colourOf(line)).toEqual(['text-oxide']);
    // …and only the dot carries it: the words and the money are not in the owed colour
    const oxide = [line, ...line.querySelectorAll('*')].filter((n) =>
      n.classList.contains('text-oxide')
    );
    expect(oxide).toEqual([dot]);
    // the money is in the mono face, as the figures beside it
    const money = [...line.querySelectorAll('span')].find((s) =>
      clean(s.textContent).endsWith('1.400,00 €')
    );
    expect(money.className).toContain('font-mono');
    expect(line.className).toContain('text-label');
  });

  it('with no grey line the new line is under the bar', async () => {
    await render(
      building({
        tenantRentThisYear: year({ passThrough: { settled: 0, left: 0 } })
      })
    );
    const [rent] = barsOf();
    expect(rent.children).toHaveLength(2);
    expect(clean(rent.children[1].textContent)).toBe(`● ${EARLIER}: 1.400,00 €`);
  });

  it.each([
    ['zero', year({ earlierYears: 0 })],
    ['absent', (({ earlierYears, ...rest }) => rest)(year())]
  ])('earlierYears %s: no new line, the bar and the grey line as they are', async (_name, answer) => {
    await render(building({ tenantRentThisYear: answer }));
    expect(cardText()).not.toContain(EARLIER);
    expect(cardText()).not.toContain('●');
    expect(cardText()).toContain('0,00 € / 200,00 €');
    expect(cardText()).toContain(COMMON);
    expect(barsOf()[0].children).toHaveLength(2);
  });

  it('a building whose only debt is from an earlier year keeps its card: a bar of zero and the line', async () => {
    await render(
      building({
        tenantRentYTD: {
          collected: 0,
          owed: 900,
          passThrough: { collected: 0, owed: 150 }
        },
        tenantRentThisYear: year({
          left: 0,
          passThrough: { settled: 0, left: 0 },
          earlierYears: 1050
        })
      })
    );
    const text = cardText();
    expect(text).toMatch(/^Από 01\/01\/2027/);
    expect(text).toContain('Εισπράξεις ενοικίων');
    expect(text).toContain('0,00 € / 0,00 €');
    expect(text).toContain('Εισπραχθέντα: 0,00 €');
    expect(text).toContain('Ανεξόφλητο έως σήμερα: 0,00 €');
    expect(text).toContain(`● ${EARLIER}: 1.050,00 €`);
    expect(text).not.toContain(COMMON);
    expect(fillOf()).toBe('0%');
  });

  it('a year with no money and no earlier debt: no card', async () => {
    await render(
      building({
        tenantRentThisYear: year({
          left: 0,
          passThrough: { settled: 0, left: 0 },
          earlierYears: 0
        })
      })
    );
    expect(container.textContent).not.toContain('Εισπράξεις ενοικίων');
    expect(card()).toBeUndefined();
  });

  it('the owner bar is as it was, and the new line is not in it', async () => {
    await render(building({ ownerYear: ownerYear({ paid: 50, owed: 20 }) }));
    const [rent, owner] = barsOf();
    expect(clean(owner.textContent)).toContain('Έξοδα ιδιοκτητών');
    expect(clean(owner.textContent)).toContain('50,00 € / 70,00 €');
    expect(owner.textContent).not.toContain(EARLIER);
    expect(clean(rent.textContent)).toContain(EARLIER);
  });
});

describe('an answer without `tenantRentThisYear` reads exactly as it did', () => {
  const OLD = {
    collected: 1200,
    owed: 1000,
    passThrough: { collected: 0, owed: 400 }
  };

  it('the browser’s year, the tile’s figures: 1.200 / 2.200, the grey line 0 / 400, no new line', async () => {
    await render(
      building({ tenantRentYTD: OLD, tenantRentThisYear: undefined })
    );
    const text = cardText();
    expect(text).toMatch(/^Από 01\/01\/2031/);
    expect(text).toContain('1.200,00 € / 2.200,00 €');
    expect(text).toContain('Εισπραχθέντα: 1.200,00 €');
    expect(text).toContain('Ανεξόφλητο έως σήμερα: 1.000,00 €');
    expect(clean(lineOf(COMMON).lastElementChild.textContent)).toBe('0,00 € / 400,00 €');
    expect(text).not.toContain(EARLIER);
    expect(fillOf()).toBe('55%');
  });

  it('a tile with no κοινόχρηστα and the old two fields only', async () => {
    await render(
      building({
        tenantRentYTD: { collected: 300, owed: 100 },
        tenantRentThisYear: undefined
      })
    );
    expect(cardText()).toContain('300,00 € / 400,00 €');
    expect(cardText()).not.toContain(COMMON);
  });

  it('no money at all and no owner bar: no card', async () => {
    await render(
      building({
        tenantRentYTD: { collected: 0, owed: 0 },
        tenantRentThisYear: undefined
      })
    );
    expect(card()).toBeUndefined();
  });
});

describe('the key «Owed from earlier years»', () => {
  const FILES = { en, el, 'fr-FR': fr, 'de-DE': de, 'es-CO': es, 'pt-BR': pt };

  it.each(Object.keys(FILES))('%s: present, and right after «Rent owed to date»', (l) => {
    const keys = Object.keys(FILES[l]);
    expect(typeof FILES[l]['Owed from earlier years']).toBe('string');
    expect(FILES[l]['Owed from earlier years'].trim()).not.toBe('');
    expect(keys.indexOf('Owed from earlier years')).toBe(
      keys.indexOf('Rent owed to date') + 1
    );
  });

  it('the Greek is the one approved for the export', () => {
    expect(el['Owed from earlier years']).toBe(EARLIER);
  });
});
