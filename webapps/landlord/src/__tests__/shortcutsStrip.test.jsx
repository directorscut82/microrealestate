/**
 * @jest-environment jsdom
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import ShortcutButton from '../components/ShortcutButton';
import Shortcuts from '../components/dashboard/Shortcuts';
import { StoreContext } from '../store';

global.IS_REACT_ACT_ENVIRONMENT = true;
// react-dom/server (the first paint, below) asks for it; jsdom has none
global.TextEncoder = global.TextEncoder || require('util').TextEncoder;

// The five shortcuts at the bottom of «Επισκόπηση» (order BAR390). On a phone they carried
// short words («Πληρωμή», «Τερματισμός», «Προσθήκη» twice, «Δημιουργία») at the browser's
// 16 px — the 11 px `text-label` is dropped by the cut-down cn() beside `text-ink-soft` — in
// five equal columns: a single long word cannot wrap, so the labels ran into each other. Now a
// phone carries the computer's words, at an 11 px size cn() keeps, on as many lines as they
// need (no clamp), in columns never narrower than their longest word; and when those columns
// need more room than the screen (a larger text size, a longer language) the strip scrolls
// sideways inside itself, no word broken, with no script deciding it.

// The real Greek file, read by the real `t` of next-translate.
const transCore = require('next-translate/lib/cjs/transCore').default;
const mockT = transCore({
  config: { keySeparator: false, nsSeparator: false, defaultNS: 'common' },
  allNamespaces: { common: require('../../locales/el/common.json') },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});
jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: mockT })
}));
jest.mock('next/router', () => ({ useRouter: () => ({ query: {} }) }));
// the dialogs behind the buttons are not what is tested here
jest.mock('../components/organization/lease/NewLeaseDialog', () => () => null);
jest.mock('../components/payment/NewPaymentDialog', () => () => null);
jest.mock('../components/properties/NewPropertyDialog', () => () => null);
jest.mock('../components/tenants/NewTenantDialog', () => () => null);
jest.mock('../components/tenants/TerminateLeaseDialog', () => () => null);
jest.mock('../components/dashboard/FirstConnection', () => () => null);

// the screen's width as a media query answers it: a computer (≥ 768 px) or a phone
let mockWide = false;
window.matchMedia = (query) => ({
  matches: /min-width:\s*768px/.test(query) ? mockWide : false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {}
});

const IDS = [
  'shortcutSettleRent',
  'shortcutTerminateLease',
  'shortcutAddProperty',
  'shortcutAddTenant',
  'shortcutCreateContract'
];
const COMPUTER_WORDS = [
  'Πληρωμή ενοικίου',
  'Τερματισμός μίσθωσης',
  'Προσθήκη ακινήτου',
  'Νέος ενοικιαστής',
  'Δημιουργία συμβολαίου'
];
const SHORT_WORDS = ['Πληρωμή', 'Τερματισμός', 'Προσθήκη', 'Δημιουργία'];
// The class a ShortcutButton had on `nas` (the cut-down cn() having dropped `text-label`):
// a button given no class of its own still renders exactly so (since PHONE-23 the three other
// pages pass the strip's phone classes: phoneLegendAndButtons.test.jsx).
const NAS_BUTTON_CLASS =
  'group relative flex flex-col items-center justify-start gap-2 h-full min-h-[80px] w-full px-2 py-3 font-medium text-ink-soft text-center leading-tight rounded-md border border-stone-line bg-bone transition-colors duration-base ease-out-quart hover:bg-cream hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sea focus-visible:ring-offset-2 focus-visible:ring-offset-bone disabled:pointer-events-none disabled:opacity-50';

let container;
let root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

// What the strip shows after its FIRST render, before any effect has run (a phone's first
// paint), and after the effects.
function mount({ administrator = true, wide = false } = {}) {
  mockWide = wide;
  const firstPaint = [];
  const store = { user: { isAdministrator: administrator } };
  const ui = (
    <StoreContext.Provider value={store}>
      <Shortcuts dashboardData={{ overview: { tenantCount: 1 } }} />
    </StoreContext.Provider>
  );
  // the first render, as the server sends it: no effect has run yet
  const { renderToString } = require('react-dom/server');
  const html = document.createElement('div');
  html.innerHTML = renderToString(ui);
  for (const id of IDS) {
    const b = html.querySelector(`[data-cy=${id}]`);
    if (b) firstPaint.push(b.textContent);
  }
  act(() => root.render(ui));
  return firstPaint;
}
const buttons = () =>
  IDS.map((id) => container.querySelector(`[data-cy=${id}]`)).filter(Boolean);
const labels = () => buttons().map((b) => b.querySelector('span').textContent);

describe('the five shortcuts carry the computer’s words at every width', () => {
  test.each([
    ['a phone', false],
    ['a computer', true]
  ])(
    'on %s: the five labels are the computer’s, five different texts',
    (_, wide) => {
      mount({ wide });
      expect(labels()).toEqual(COMPUTER_WORDS);
      expect(new Set(labels()).size).toBe(5);
      for (const l of labels()) expect(SHORT_WORDS).not.toContain(l);
    }
  );

  test('the first paint already shows the computer’s words (no flash of other words)', () => {
    expect(mount({ wide: false })).toEqual(COMPUTER_WORDS);
    expect(mount({ wide: true })).toEqual(COMPUTER_WORDS);
  });
});

describe('the label fits a phone’s cell', () => {
  test('the label’s class carries the 11 px size that the cut-down cn() keeps, and no clamp below 768 px', () => {
    mount();
    for (const b of buttons()) {
      const span = b.querySelector('span');
      const cls = span.className.split(/\s+/);
      expect(cls).toEqual(
        expect.arrayContaining([
          'line-clamp-2',
          'max-md:text-[0.6875rem]',
          'max-md:leading-[1.4]',
          'max-md:px-0',
          // a translation that needs a third line keeps it (a computer keeps its clamp)
          'max-md:[-webkit-line-clamp:unset]'
        ])
      );
      // the cell's own side padding goes on a phone only; a computer keeps px-2
      expect(b.className.split(/\s+/)).toEqual(
        expect.arrayContaining(['px-2', 'max-md:px-0'])
      );
    }
  });

  test('the grid’s template: no column narrower than its longest word below 768 px, five equal columns above', () => {
    mount();
    const strip = buttons()[0].parentElement;
    const cls = strip.className.split(/\s+/);
    expect(cls).toContain('grid-cols-[repeat(5,minmax(min-content,1fr))]');
    expect(cls).toContain('md:grid-cols-5');
    expect(cls).not.toContain('grid-cols-5');
  });
});

describe('when the columns need more room than the screen, the strip scrolls sideways', () => {
  test('the strip scrolls sideways inside itself below 768 px, and not on a computer', () => {
    mount();
    const cls = buttons()[0].parentElement.className.split(/\s+/);
    expect(cls).toContain('max-md:overflow-x-auto');
    expect(cls.filter((c) => /^(md:)?overflow/.test(c))).toEqual([]);
  });

  test('no word is broken: no class breaks a word inside its cell', () => {
    mount();
    for (const b of buttons()) {
      expect(b.querySelector('span').className).not.toMatch(
        /break-|overflow-wrap|word-break|hyphens/
      );
    }
  });

  test('the keyboard’s focus ring is drawn inside the strip’s buttons below 768 px (the scroll container would cut it), outside on a computer', () => {
    mount();
    for (const b of buttons()) {
      const cls = b.className.split(/\s+/);
      expect(cls).toEqual(
        expect.arrayContaining([
          'max-md:focus-visible:ring-inset',
          'max-md:focus-visible:ring-offset-0',
          // a computer's ring, as on nas
          'focus-visible:ring-2',
          'focus-visible:ring-offset-2'
        ])
      );
      expect(
        cls.filter((c) => /^(md:)?focus-visible:ring-inset/.test(c))
      ).toEqual([]);
    }
  });

  test('no script decides the layout: no observer, no resize listener', () => {
    const observed = jest.fn();
    global.ResizeObserver = class {
      observe = observed;
      disconnect() {}
    };
    const listen = jest.spyOn(window, 'addEventListener');
    mount();
    expect(observed).not.toHaveBeenCalled();
    expect(listen.mock.calls.filter(([e]) => e === 'resize')).toEqual([]);
    listen.mockRestore();
    delete global.ResizeObserver;
  });
});

test('a member who is not an administrator gets four buttons (no «Δημιουργία συμβολαίου»)', () => {
  mount({ administrator: false });
  expect(buttons()).toHaveLength(4);
  expect(
    container.querySelector('[data-cy=shortcutCreateContract]')
  ).toBeNull();
  expect(labels()).toEqual(COMPUTER_WORDS.slice(0, 4));
});

test('a ShortcutButton without className or labelClassName renders as on nas: its label keeps the clamp', () => {
  act(() => root.render(<ShortcutButton label="Πίσω" dataCy="x" />));
  const b = container.querySelector('[data-cy=x]');
  expect(b.className).toBe(NAS_BUTTON_CLASS);
  expect(b.querySelector('span').className).toBe('line-clamp-2 px-1');
  expect(b.querySelector('span').textContent).toBe('Πίσω');
});
