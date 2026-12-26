/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import { applyZodTranslator } from '../utils/zodErrorMap';
import { buildExpensePrefill } from '../utils/billExpensePrefill';
import { createRoot } from 'react-dom/client';
import { ExpenseFormDialog } from '../components/buildings/ExpenseFormDialog';
import ExpenseList from '../components/buildings/ExpenseList';
import React from 'react';

// VARIABLE-1 (order of 25/12/2026). The list says what the shared rule says, given the monthly
// cost as the engine charges it (V4); the form sends the switch off for a one-off and shows the
// api's Greek refusal (V2); an expense made from a bill's card is stored variable (V3).
// The real ExpenseList + ExpenseFormDialog, in Greek through the real el strings; the Radix
// Select is replaced by plain buttons (jsdom cannot open it). Synthetic data only.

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
const mockAdd = jest.fn();
const mockUpdate = jest.fn();
const mockToastError = jest.fn();
jest.mock('sonner', () => ({
  toast: {
    error: (...a) => mockToastError(...a),
    success: () => {}
  }
}));
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  fetchTenants: () => Promise.resolve([]),
  addBuildingExpense: (...a) => mockAdd(...a),
  updateBuildingExpense: (...a) => mockUpdate(...a)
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
// The Radix Tooltip opens on a pointer it cannot have here: its content is rendered in place.
jest.mock('../components/ui/tooltip', () => {
  // eslint-disable-next-line global-require
  const R = require('react');
  const h = R.createElement;
  return {
    TooltipProvider: ({ children }) => h(R.Fragment, null, children),
    Tooltip: ({ children }) => h(R.Fragment, null, children),
    TooltipTrigger: ({ children }) => children,
    TooltipContent: ({ children }) =>
      h('span', { 'data-tooltip': '' }, children)
  };
});
jest.mock('../components/ui/select', () => {
  // eslint-disable-next-line global-require
  const R = require('react');
  const h = R.createElement;
  const Ctx = R.createContext({});
  return {
    Select: ({ value, onValueChange, children }) =>
      h(
        Ctx.Provider,
        { value: { value, onValueChange } },
        h('div', { 'data-select': '', 'data-value': value ?? '' }, children)
      ),
    SelectTrigger: ({ children }) => h('div', null, children),
    SelectValue: ({ placeholder }) => {
      const { value } = R.useContext(Ctx);
      return h('span', { 'data-placeholder': '' }, value ? '' : placeholder);
    },
    SelectContent: ({ children }) => h('div', null, children),
    SelectItem: ({ value, children }) => {
      const { onValueChange } = R.useContext(Ctx);
      return h(
        'button',
        {
          type: 'button',
          'data-option': value,
          onClick: () => onValueChange(value)
        },
        children
      );
    }
  };
});

// eslint-disable-next-line global-require
const EL = require('../../locales/el/common.json');
applyZodTranslator((k) => EL[k] || k);

const FIGURES = ['p1', 'p2', 'p3'].map((p, i) => ({
  propertyId: p,
  value: [30, 20, 10][i]
}));
const base = {
  type: 'other',
  allocationMethod: 'equal',
  isRecurring: true,
  startTerm: 2026120100,
  trackOwnerExpense: false,
  ownerAmount: 0,
  chargeOwnerWhenVacant: false
};
let n = 0;
const make = (name, extra) => ({ ...base, _id: `e${++n}`, name, ...extra });
// name → what the list must say: [«Ποσό», badge]
const SHAPES = [
  [
    make('XV-T0ER', { amount: 0, isVariable: true }),
    ['0', 'Ναι (κυμαινόμενο)']
  ],
  // made in the database (the api refuses it now): still charged as before; the list says
  // what the rule says
  [
    make('XV-T100ER', { amount: 100, isVariable: true }),
    ['100', 'Ναι (κυμαινόμενο)']
  ],
  // off at 0: unfinished, not κυμαινόμενο
  [make('XV-F0ER', { amount: 0, isVariable: false }), ['0', 'Ναι']],
  [make('XV-F100ER', { amount: 100, isVariable: false }), ['100', 'Ναι']],
  // the flag never set: the old inference
  [make('XV-U0ER', { amount: 0 }), ['0', 'Ναι (κυμαινόμενο)']],
  [make('XV-U100ER', { amount: 100 }), ['100', 'Ναι']],
  [
    make('XV-U0SR', {
      amount: 0,
      allocationMethod: 'fixed',
      customAllocations: FIGURES
    }),
    ['60', 'Ναι']
  ],
  [
    make('XV-U100SR', {
      amount: 100,
      allocationMethod: 'fixed',
      customAllocations: FIGURES
    }),
    ['60', 'Ναι']
  ],
  [
    make('XV-F100SR', {
      amount: 100,
      isVariable: false,
      allocationMethod: 'fixed',
      customAllocations: FIGURES
    }),
    ['60', 'Ναι']
  ],
  [
    make('XV-T0SR', {
      amount: 0,
      isVariable: true,
      allocationMethod: 'fixed',
      customAllocations: FIGURES
    }),
    ['60', 'Ναι (κυμαινόμενο)']
  ],
  // a one-off is «Όχι», whatever its flag (a switch-on one-off exists only in the database)
  [
    make('XV-T100EO', { amount: 100, isVariable: true, isRecurring: false }),
    ['100', 'Όχι']
  ],
  [make('XV-U100EO', { amount: 100, isRecurring: false }), ['100', 'Όχι']],
  // «Σταθερό» figures summed as the engine charges them: each on its own, below 0 or unreadable
  // as 0 (so the list never shows less than is charged, nor calls a charged expense κυμαινόμενο)
  [
    make('XV-U0SR-neg', {
      amount: 0,
      allocationMethod: 'fixed',
      customAllocations: FIGURES.map((a, i) => ({
        ...a,
        value: [30, -10, 0][i]
      }))
    }),
    ['30', 'Ναι']
  ],
  [
    make('XV-U0SR-cancel', {
      amount: 0,
      allocationMethod: 'fixed',
      customAllocations: FIGURES.map((a, i) => ({
        ...a,
        value: [30, -30, 0][i]
      }))
    }),
    ['30', 'Ναι']
  ],
  [
    make('XV-U0SR-text', {
      amount: 0,
      allocationMethod: 'fixed',
      customAllocations: FIGURES.map((a, i) => ({
        ...a,
        value: ['30', 'ΔΟΚΙΜΗ', '-30'][i]
      }))
    }),
    ['30', 'Ναι']
  ]
];
// the tooltip of «Επαναλαμβανόμενη»: none for the unfinished expense (nothing is charged for it)
const TIP = {
  Ναι: EL['Fixed amount charged automatically every month.'],
  'Ναι (κυμαινόμενο)':
    EL[
      'Variable expense — enter actual amounts each month via Monthly Statement.'
    ],
  Όχι: EL['One-time charge: it goes on the rent of its own month only.']
};
const tipOf = (name, badge) => (name === 'XV-F0ER' ? null : TIP[badge]);
const E = Object.fromEntries(SHAPES.map(([e]) => [e.name, e]));
const building = {
  _id: 'b1',
  __v: 3,
  name: 'XV-ΟΔΟΣ ΑΛΦΑ 1',
  hasElevator: false,
  hasCentralHeating: false,
  units: ['p1', 'p2', 'p3'].map((p, i) => ({
    _id: `u${i + 1}`,
    propertyId: p,
    property: { name: `XV-Δ${i + 1}` },
    floor: i + 1,
    generalThousandths: [400, 350, 250][i],
    surface: [60, 90, 50][i]
  })),
  expenses: SHAPES.map(([e]) => e)
};

let host;
let root;
const mount = (element) => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        {element}
      </QueryClientProvider>
    )
  );
};
beforeEach(() => {
  mockAdd.mockReset().mockResolvedValue(building);
  mockUpdate.mockReset().mockResolvedValue(building);
  mockToastError.mockReset();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  });
const dlg = () => document.querySelector('[role=dialog]');
const click = async (el) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
};
const button = (text) =>
  [...dlg().querySelectorAll('button:not([data-option])')].find(
    (b) => b.textContent.trim() === text
  );
const rowOf = (name) =>
  [...host.querySelectorAll('tr')].find(
    (tr) => tr.querySelector('td')?.textContent.trim() === name
  );
const openEdit = (name) =>
  click(rowOf(name).querySelector(`button[aria-label="${EL.Edit}"]`));
const type = async (selector, value) => {
  const el = dlg().querySelector(selector);
  const proto = Object.getPrototypeOf(el);
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('V4 — the list says what the rule says', () => {
  beforeEach(() => mount(<ExpenseList building={building} />));
  it.each(SHAPES.map(([e, want]) => [e.name, want]))(
    '%s: «Ποσό» and «Επαναλαμβανόμενη»',
    (name, [amount, badge]) => {
      const cells = [...rowOf(name).querySelectorAll('td')];
      expect({
        name,
        amount: cells[2].textContent.trim(),
        badge: cells[4].querySelector('span.cursor-help').textContent.trim(),
        tooltip:
          cells[4].querySelector('[data-tooltip]')?.textContent.trim() ?? null
      }).toEqual({
        name,
        amount,
        badge,
        tooltip: tipOf(name, badge)
      });
    }
  );
});

describe('V2 — the form: a one-off is sent with the switch off; a refusal shows its sentence', () => {
  beforeEach(() => mount(<ExpenseList building={building} />));
  it('a κυμαινόμενο expense made one-off is sent `isVariable: false`', async () => {
    await openEdit('XV-T0ER');
    await click(dlg().querySelector('#isRecurring'));
    await type('#amount', '50');
    await click(button(EL.Update));
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate.mock.calls[0][1]).toMatchObject({
      isRecurring: false,
      isVariable: false
    });
  });
  it('a recurring expense keeps its switch as it is', async () => {
    await openEdit('XV-T0ER');
    await click(button(EL.Update));
    expect(mockUpdate.mock.calls[0][1]).toMatchObject({
      isRecurring: true,
      isVariable: true
    });
  });
  const SENTENCE =
    'Μια δαπάνη με κυμαινόμενο ποσό δεν έχει σταθερό «Ποσό». Αφήστε το «Ποσό» 0 ή απενεργοποιήστε το «Κυμαινόμενο ποσό».';
  const refusal = (data) =>
    Object.assign(new Error('Request failed'), {
      response: { status: 422, data }
    });
  it('a marked refusal (422) toasts its Greek sentence', async () => {
    mockUpdate
      .mockReset()
      .mockRejectedValue(refusal({ el: true, message: SENTENCE }));
    await openEdit('XV-T100ER');
    await click(button(EL.Update));
    expect(mockToastError.mock.calls).toEqual([[SENTENCE]]);
  });
  it('an unmarked 422 (English) still toasts «Κάτι πήγε στραβά»', async () => {
    mockUpdate
      .mockReset()
      .mockRejectedValue(
        refusal({ message: 'general_thousandths allocation: no χιλιοστά' })
      );
    await openEdit('XV-F100ER');
    await click(button(EL.Update));
    expect(mockToastError.mock.calls).toEqual([['Κάτι πήγε στραβά']]);
  });
});

describe('V3 — an expense made from a bill’s card is stored κυμαινόμενο', () => {
  it('the card’s prefill, saved untouched: switch on, amount 0', async () => {
    const prefill = buildExpensePrefill({
      building,
      provider: 'deh',
      billingId: '999935585',
      unitMatch: { propertyId: 'p1' }
    });
    mount(
      <ExpenseFormDialog
        open
        setOpen={() => {}}
        expense={prefill}
        building={building}
      />
    );
    await settle();
    expect(dlg().querySelector('#isVariable').getAttribute('data-state')).toBe(
      'checked'
    );
    await click(button(EL.Add));
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(mockAdd.mock.calls[0][1]).toMatchObject({
      isVariable: true,
      isRecurring: true,
      amount: 0
    });
  });
});

// Where «Κυμαινόμενο ποσό» starts for an expense whose flag was never set: the rule WITH the
// monthly cost, as the money asks it. Only the «Σταθερό» at 0 € with per-flat figures differs
// from before (it opened ON: the rule was asked without the monthly cost, and «Ενημέρωση»
// untouched then saved a switch-on «Σταθερό», which the api now refuses).
describe('the switch of a legacy expense (the flag never set) starts as the rule says', () => {
  const RATIOS = ['p1', 'p2', 'p3'].map((p, i) => ({
    propertyId: p,
    value: [2, 1, 1][i]
  }));
  const SHARES = ['p1', 'p2', 'p3'].map((p, i) => ({
    propertyId: p,
    value: [50, 30, 20][i]
  }));
  const METHODS = [
    ['equal', []],
    ['general_thousandths', []],
    ['by_surface', []],
    ['custom_ratio', RATIOS],
    ['custom_percentage', SHARES],
    ['single_unit', [{ propertyId: 'p3', value: 100 }]],
    ['fixed', FIGURES]
  ];
  const LEGACY = [];
  for (const [method, customAllocations] of METHODS) {
    for (const amount of [0, 100]) {
      // before VARIABLE-1 the form asked `recurring && amount === 0`
      const before = amount === 0;
      const now = amount === 0 && method !== 'fixed';
      LEGACY.push([
        make(`XL-${method}-${amount}`, {
          amount,
          allocationMethod: method,
          customAllocations
        }),
        before,
        now
      ]);
    }
  }
  const legacyBuilding = { ...building, expenses: LEGACY.map(([e]) => e) };
  beforeEach(() => mount(<ExpenseList building={legacyBuilding} />));
  it.each(LEGACY.map(([e, before, now]) => [e.name, before, now]))(
    '%s: on before %s, on now %s',
    async (name, _before, now) => {
      await openEdit(name);
      expect({
        name,
        on:
          // not shown with «Σταθερό», which cannot be κυμαινόμενο (FORMWORDS F2)
          dlg().querySelector('#isVariable')?.getAttribute('data-state') ===
          'checked'
      }).toEqual({ name, on: now });
    }
  );
  it('«Σταθερό» at 0 €: opens off with its figures, and «Ενημέρωση» untouched saves it off', async () => {
    await openEdit('XL-fixed-0');
    // off: with «Σταθερό» the switch is not shown at all (FORMWORDS F2)
    expect(dlg().querySelector('#isVariable')).toBeNull();
    expect([...dlg().querySelectorAll('[data-select]')][1].dataset.value).toBe(
      'fixed'
    );
    expect(
      [
        ...dlg().querySelectorAll(
          'input[name^="customAllocations."][name$=".value"]'
        )
      ].map((i) => i.value)
    ).toEqual(['30', '20', '10']);
    await click(button(EL.Update));
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(mockUpdate.mock.calls[0][1]).toMatchObject({
      isVariable: false,
      allocationMethod: 'fixed',
      customAllocations: FIGURES.map(({ propertyId, value }) => ({
        propertyId,
        value
      }))
    });
  });
});
