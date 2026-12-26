/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import ExpenseList from '../components/buildings/ExpenseList';
import React from 'react';

// ENDEXP (order of 26/12/2026). The delete dialog's first choice says, before the choice, which
// month the expense stops from: the server tells it (`last`, the latest month at or after this
// one that holds a figure or a bill of it). With none, today's two lines. The real ExpenseList,
// in Greek through the real el strings. Synthetic data only.

global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => {
    // eslint-disable-next-line global-require
    const strings = require('../../locales/el/common.json');
    return {
      lang: 'el',
      t: (key, values = {}) =>
        String(strings[key] || key || '').replace(
          /\{\{(\w+)\}\}/g,
          (m, name) => values[name] ?? m
        )
    };
  }
}));
jest.mock('usehooks-ts', () => ({
  ...jest.requireActual('usehooks-ts'),
  useMediaQuery: () => true
}));
const mockEnding = jest.fn();
const mockRemove = jest.fn();
jest.mock('sonner', () => ({ toast: { error: () => {}, success: () => {} } }));
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  fetchTenants: () => Promise.resolve([]),
  fetchBuildingExpenseEnding: (...a) => mockEnding(...a),
  removeBuildingExpense: (...a) => mockRemove(...a)
}));
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  setOrganizationId: () => {}
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) => `${value}`
}));
jest.mock('../components/buildings/BillImportDialog', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../components/buildings/PaymentReceiptDialog', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../components/ui/tooltip', () => {
  // eslint-disable-next-line global-require
  const R = require('react');
  const h = R.createElement;
  return {
    TooltipProvider: ({ children }) => h(R.Fragment, null, children),
    Tooltip: ({ children }) => h(R.Fragment, null, children),
    TooltipTrigger: ({ children }) => children,
    TooltipContent: ({ children }) => h('span', null, children)
  };
});

const TODAY_TITLE = 'Τερματισμός από τον τρέχοντα μήνα';
const TODAY_HELPER =
  'Διατηρεί τις ιστορικές χρεώσεις. Σταματά να ισχύει από αυτόν τον μήνα.';
const helper = (recorded) =>
  `Ο ${recorded} έχει ήδη καταχώρηση και μένει όπως είναι. Για να αφαιρέσετε και τη χρέωσή του, αδειάστε πρώτα το ποσό του ή διαγράψτε τον λογαριασμό του στη «Μηνιαία Καταχώρηση».`;

const building = {
  _id: 'b1',
  __v: 3,
  name: 'ΟΔΟΣ ΑΛΦΑ 1',
  units: ['p1', 'p2', 'p3'].map((p, i) => ({
    _id: `u${i + 1}`,
    propertyId: p,
    property: { name: `Δ${i + 1}` },
    generalThousandths: [400, 350, 250][i],
    monthlyCharges: []
  })),
  ownerMonthlyExpenses: [],
  expenses: [
    {
      _id: 'e1',
      name: 'ΔΟΚΙΜΗ Κήπος',
      type: 'garden',
      amount: 0,
      isVariable: true,
      allocationMethod: 'equal',
      isRecurring: true,
      startTerm: 2026090100
    }
  ]
};

let root;
let host;
const flush = async () => {
  for (let i = 0; i < 6; i++) {
    // eslint-disable-next-line no-await-in-loop
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
};
async function mount() {
  host = document.createElement('div');
  document.body.appendChild(host);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  root = createRoot(host);
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <ExpenseList building={building} />
      </QueryClientProvider>
    );
  });
  await flush();
}
async function openDelete() {
  const del = [...host.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === 'Διαγραφή'
  );
  await act(async () => {
    del.click();
  });
}
const dialog = () => document.querySelector('[role=dialog]');
// the first choice: its two lines, and whether it can be pressed
const firstChoice = () => {
  const b = dialog().querySelector('button[type=button]');
  const [title, help] = [...b.querySelectorAll('span')].map((s) =>
    s.textContent.trim()
  );
  return { title, help, disabled: b.disabled, button: b };
};

beforeEach(() => {
  mockEnding.mockReset();
  mockRemove.mockReset();
  mockRemove.mockResolvedValue(undefined);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('«Τερματισμός» says which month it stops from', () => {
  it('nothing recorded from this month on: today’s two lines, unchanged', async () => {
    mockEnding.mockResolvedValue({ endTerm: 2026110100, last: null });
    await mount();
    await openDelete();
    await flush();
    expect(mockEnding).toHaveBeenCalledWith('b1', 'e1');
    const c = firstChoice();
    expect(c.title).toBe(TODAY_TITLE);
    expect(c.help).toBe(TODAY_HELPER);
    expect(c.disabled).toBe(false);
  });

  it.each([
    [2026120100, 'Ιανουάριο 2027', 'Δεκέμβριος 2026'],
    [2027020100, 'Μάρτιο 2027', 'Φεβρουάριος 2027'],
    [2027050100, 'Ιούνιο 2027', 'Μάιος 2027']
  ])(
    'a month that holds a figure or a bill (%s): «Τερματισμός από τον %s», «Ο %s έχει ήδη καταχώρηση…»',
    async (last, from, recorded) => {
      mockEnding.mockResolvedValue({ endTerm: last, last });
      await mount();
      await openDelete();
      await flush();
      const c = firstChoice();
      expect(c.title).toBe(`Τερματισμός από τον ${from}`);
      expect(c.help).toBe(helper(recorded));
      expect(c.disabled).toBe(false);
    }
  );

  it('cannot be pressed before the server has answered; then ends with mode=soft', async () => {
    let answer;
    mockEnding.mockReturnValue(
      new Promise((r) => {
        answer = r;
      })
    );
    await mount();
    await openDelete();
    await flush();
    expect(firstChoice().disabled).toBe(true);
    await act(async () => {
      answer({ endTerm: 2026120100, last: 2026120100 });
    });
    await flush();
    expect(firstChoice().disabled).toBe(false);
    await act(async () => {
      firstChoice().button.click();
    });
    await flush();
    expect(mockRemove).toHaveBeenCalledWith('b1', 'e1', 'soft');
  });

  it('asks again at every opening (a figure emptied in between changes the answer)', async () => {
    mockEnding.mockResolvedValueOnce({ endTerm: 2026120100, last: 2026120100 });
    mockEnding.mockResolvedValueOnce({ endTerm: 2026110100, last: null });
    await mount();
    await openDelete();
    await flush();
    expect(firstChoice().title).toBe('Τερματισμός από τον Ιανουάριο 2027');
    const cancel = [...dialog().querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Ακύρωση'
    );
    await act(async () => {
      cancel.click();
    });
    await flush();
    await openDelete();
    await flush();
    expect(mockEnding).toHaveBeenCalledTimes(2);
    expect(firstChoice().title).toBe(TODAY_TITLE);
    expect(firstChoice().help).toBe(TODAY_HELPER);
  });
});
