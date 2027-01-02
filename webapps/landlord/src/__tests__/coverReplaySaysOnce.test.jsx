/**
 * @jest-environment jsdom
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StoreContext } from '../store';
import UncollectedPaymentDialog from '../components/buildings/UncollectedPaymentDialog';

// «Καταβολή κάλυψης» answered by a replay (order COVER-KEY, repair 1). The server now answers a
// second press of an already stored payment with `alreadyRecorded`; the window then said two
// opposite things: «Αυτή η καταβολή κάλυψης έχει ήδη καταγραφεί» AND «Καταγράφηκε καταβολή …».
// On a replay it says only that, and how to record a separate payment (another reference or
// date: the landlord's ruling of 02/01/2027). The REAL window is mounted; the request, the toasts, the
// dialog frame and the formatter are replaced; the words are the real Greek file's.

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

const transCore = require('next-translate/lib/cjs/transCore').default;
const tEl = transCore({
  config: { keySeparator: false, nsSeparator: false, defaultNS: 'common' },
  allNamespaces: { common: require('../../locales/el/common.json') },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});
const mockT = (...a) => tEl(...a);
jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: mockT })
}));
const mockToasts = [];
jest.mock('sonner', () => ({
  toast: {
    success: (m) => mockToasts.push(['success', m]),
    error: (m) => mockToasts.push(['error', m]),
    warning: (m) => mockToasts.push(['warning', m])
  }
}));
jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => (value) =>
    new Intl.NumberFormat('el-GR', {
      style: 'currency',
      currency: 'EUR',
      minimumFractionDigits: 2
    }).format(value)
}));
jest.mock('../utils/fetch', () => ({ apiFetcher: () => ({}) }));
const mockAdd = jest.fn();
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  addUncollectedPayment: (...a) => mockAdd(...a)
}));
jest.mock('../components/ResponsiveDialog', () => ({
  __esModule: true,
  default: ({ open, renderHeader, renderContent, renderFooter }) =>
    open
      ? require('react').createElement(
          'div',
          { role: 'dialog' },
          renderHeader(),
          renderContent(),
          renderFooter()
        )
      : null
}));

const ALREADY =
  'Αυτή η καταβολή κάλυψης έχει ήδη καταγραφεί. Για να καταγράψετε ξεχωριστή, αλλάξτε την αναφορά ή την ημερομηνία.';
const flat = (s) => String(s).replace(/\s+/g, ' ').trim();
const BUILDING = { _id: 'b0000000000000000000c401', name: 'ΤΒ-ΚΛ-ΚΤΙΡΙΟ' };

let container;
let root;
let setOpen;
let client;
beforeEach(async () => {
  mockAdd.mockReset();
  mockToasts.length = 0;
  setOpen = jest.fn();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  jest.spyOn(client, 'invalidateQueries');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () =>
    root.render(
      <StoreContext.Provider
        value={{ organization: { selected: { locale: 'el' } } }}
      >
        <QueryClientProvider client={client}>
          <UncollectedPaymentDialog
            open
            setOpen={setOpen}
            building={BUILDING}
            outstanding={500}
          />
        </QueryClientProvider>
      </StoreContext.Provider>
    )
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  jest.restoreAllMocks();
});

async function pressWith(answer) {
  mockAdd.mockResolvedValue(answer);
  const box = container.querySelector('input');
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(box),
      'value'
    ).set.call(box, '100');
    box.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  const record = [...container.querySelectorAll('button')].find(
    (b) => b.textContent.trim() === 'Εκτέλεση'
  );
  await act(async () => {
    record.click();
    for (let i = 0; i < 5; i += 1) await new Promise((r) => setTimeout(r, 0));
  });
}
const toasts = () => mockToasts.map(([kind, m]) => [kind, flat(m)]);

describe('«Καταβολή κάλυψης» says one thing for one answer', () => {
  it('a replay’s answer («alreadyRecorded»): exactly one toast, the warning; the lists refreshed, the window closed', async () => {
    await pressWith({ _id: BUILDING._id, alreadyRecorded: true });
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(toasts()).toEqual([['warning', ALREADY]]);
    expect(client.invalidateQueries).toHaveBeenCalledTimes(2);
    expect(setOpen).toHaveBeenCalledWith(false);
  });

  it('a fresh payment’s answer: exactly one toast, the success', async () => {
    await pressWith({ _id: BUILDING._id });
    expect(toasts()).toEqual([['success', 'Καταγράφηκε καταβολή 100,00 €']]);
    expect(client.invalidateQueries).toHaveBeenCalledTimes(2);
    expect(setOpen).toHaveBeenCalledWith(false);
  });
});
