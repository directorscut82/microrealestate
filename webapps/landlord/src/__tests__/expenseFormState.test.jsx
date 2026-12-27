/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import { applyZodTranslator } from '../utils/zodErrorMap';
import { createRoot } from 'react-dom/client';
import ExpenseList from '../components/buildings/ExpenseList';
import React from 'react';

// EXPFORM (order of 25/12/2026). The building page mounts ONE ExpenseFormDialog for both
// «Προσθήκη Δαπάνης» and the pencil. Its form state outlived a close: an expense opened and
// cancelled came back filled in «Προσθήκη Δαπάνης» (one press = a duplicate charged twice),
// Escape kept unsaved typing, an edit showed 0 / 0 / 0 after another method was opened, a
// change of «Τύπος» picked the first method of the list, «Απαιτείται» stayed after a choice.
// The real ExpenseList + ExpenseFormDialog, in Greek through the real el strings. The Radix
// Select is replaced by plain buttons (jsdom cannot open it); its onValueChange is the real one.
// Synthetic data only.

global.IS_REACT_ACT_ENVIRONMENT = true;
// Every test drives the real dialog through many renders. In the whole suite at full
// parallelism on a loaded laptop (27/12/2026, load average 120-190 on 10 cores) the slowest
// test took 3.5 s and an R3 test (21 openings, 11 saves) 12.2 s: jest's 5 s default cut
// the R3 test, and its body, still clicking, then broke every test after it (16 failures).
// The limits are 3 × those.
jest.setTimeout(11000);
const R3_LIMIT = 37000;
// The Radix Switch measures itself; jsdom has no ResizeObserver.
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

const base = {
  isRecurring: true,
  amount: 100,
  startTerm: 2026120100,
  trackOwnerExpense: false,
  ownerAmount: 0,
  chargeOwnerWhenVacant: false
};
const E = {
  fixed: {
    ...base,
    _id: 'e1',
    name: 'XF-Σταθερό',
    type: 'other',
    allocationMethod: 'fixed',
    notes: 'XF σημείωση 1',
    billingId: '999556901',
    customAllocations: [
      { propertyId: 'p1', value: 40 },
      { propertyId: 'p2', value: 35 },
      { propertyId: 'p3', value: 25 }
    ]
  },
  equal: {
    ...base,
    _id: 'e2',
    name: 'XF-Ισομερής',
    type: 'other',
    allocationMethod: 'equal'
  },
  ratio: {
    ...base,
    _id: 'e3',
    name: 'XF-Αναλογία',
    type: 'other',
    allocationMethod: 'custom_ratio',
    customAllocations: [
      { propertyId: 'p1', value: 2 },
      { propertyId: 'p2', value: 1 },
      { propertyId: 'p3', value: 1 }
    ]
  },
  percentage: {
    ...base,
    _id: 'e4',
    name: 'XF-Ποσοστό',
    type: 'other',
    allocationMethod: 'custom_percentage',
    customAllocations: [
      { propertyId: 'p1', value: 50 },
      { propertyId: 'p2', value: 30 },
      { propertyId: 'p3', value: 20 }
    ]
  },
  unit: {
    ...base,
    _id: 'e5',
    name: 'XF-Μονάδα',
    type: 'other',
    allocationMethod: 'single_unit',
    customAllocations: [{ propertyId: 'p3', value: 100 }]
  },
  general: {
    ...base,
    _id: 'e6',
    name: 'XF-Γενικά',
    type: 'other',
    allocationMethod: 'general_thousandths'
  },
  common: {
    ...base,
    _id: 'e7',
    name: 'XF-Ρεύμα',
    type: 'electricity_common',
    allocationMethod: 'general_thousandths'
  },
  // Methods this building no longer offers (no lift, no central heating).
  lift: {
    ...base,
    _id: 'e8',
    name: 'XF-Ανελκυστήρας',
    type: 'elevator',
    allocationMethod: 'elevator_thousandths'
  },
  legacy: {
    ...base,
    _id: 'e9',
    name: 'XF-Παλαιό',
    type: 'legacy_x',
    allocationMethod: 'heating_thousandths'
  },
  untyped: {
    ...base,
    _id: 'e10',
    name: 'XF-Χωρίς-τύπο',
    allocationMethod: 'elevator_thousandths'
  },
  surface: {
    ...base,
    _id: 'e11',
    name: 'XF-Επιφάνεια',
    type: 'other',
    allocationMethod: 'by_surface'
  }
};
const building = {
  _id: 'b1',
  __v: 3,
  name: 'XF-ΟΔΟΣ ΑΛΦΑ 1',
  hasElevator: false,
  hasCentralHeating: false,
  units: ['p1', 'p2', 'p3'].map((p, i) => ({
    _id: `u${i + 1}`,
    propertyId: p,
    property: { name: `XF-Δ${i + 1}` },
    floor: i + 1,
    generalThousandths: [400, 350, 250][i],
    surface: [60, 90, 50][i]
  })),
  expenses: Object.values(E)
};

let host;
let root;
beforeEach(() => {
  mockAdd.mockReset().mockResolvedValue(building);
  mockUpdate.mockReset().mockResolvedValue(building);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <ExpenseList building={building} />
      </QueryClientProvider>
    )
  );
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
const button = (text, root = dlg()) =>
  [...root.querySelectorAll('button:not([data-option])')].find(
    (b) => b.textContent.trim() === text
  );
const openAdd = () => click(host.querySelector('[data-cy=addExpense]'));
const openEdit = (exp) =>
  click(
    [...host.querySelectorAll('tr')]
      .find((tr) => tr.querySelector('td')?.textContent.trim() === exp.name)
      .querySelector(`button[aria-label="${EL.Edit}"]`)
  );
const cancel = () => click(button(EL.Cancel));
const cross = () => click(button(EL.Close));
const escape = async () => {
  await act(async () => {
    document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })
    );
  });
  await settle();
};
const type = async (selector, value) => {
  const el = dlg().querySelector(selector);
  const proto = Object.getPrototypeOf(el);
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const selects = () => [...dlg().querySelectorAll('[data-select]')];
const pick = async (index, value) =>
  click(selects()[index].querySelector(`[data-option="${value}"]`));
const press = (text) => click(button(text));
const form = () => ({
  name: dlg().querySelector('#name').value,
  type: selects()[0].dataset.value,
  // «Σταθερό» shows no «Ποσό» (FORMWORDS F2).
  amount: dlg().querySelector('#amount')?.value ?? null,
  method: selects()[1].dataset.value,
  notes: dlg().querySelector('#notes').value,
  billingId: dlg().querySelector('#billingId').value,
  allocations: [
    ...dlg().querySelectorAll(
      'input[name^="customAllocations."][name$=".value"]'
    )
  ].map((i) => i.value),
  unit: selects()[2]?.dataset.value ?? null
});
const ADD_FORM = {
  name: '',
  type: '',
  amount: '0',
  method: '',
  notes: '',
  billingId: '',
  allocations: [],
  unit: null
};
const errors = () =>
  [...dlg().querySelectorAll('.text-destructive')].map((n) =>
    n.textContent.trim()
  );

describe('R1 — «Προσθήκη Δαπάνης» always opens with the ADD defaults', () => {
  for (const [route, close] of [
    ['«Ακύρωση»', cancel],
    ['✕', cross],
    ['Escape', escape]
  ]) {
    it(`after the pencil of a «Σταθερό» and ${route}: an empty form, «Προσθήκη» creates nothing`, async () => {
      await openEdit(E.fixed);
      expect(form().name).toBe(E.fixed.name);
      await close();
      expect(dlg()).toBeNull();
      await openAdd();
      expect(form()).toEqual(ADD_FORM);
      await press(EL.Add);
      expect(mockAdd).not.toHaveBeenCalled();
      expect(errors()).toContain(EL.Required);
    });
  }

  it('after an edit SAVED', async () => {
    await openEdit(E.percentage);
    await press(EL.Update);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(dlg()).toBeNull();
    await openAdd();
    expect(form()).toEqual(ADD_FORM);
  });

  it('after an add half typed and closed (Escape, then «Ακύρωση»)', async () => {
    await openAdd();
    await type('#name', 'XF-μισό');
    await type('#amount', '50');
    await pick(0, 'other');
    await pick(1, 'fixed');
    await escape();
    await openAdd();
    expect(form()).toEqual(ADD_FORM);
    await type('#notes', 'XF μισή σημείωση');
    await cancel();
    await openAdd();
    expect(form()).toEqual(ADD_FORM);
  });

  it('a click outside does not close the dialog (so it is not a route that keeps state)', async () => {
    await openAdd();
    await act(async () => {
      document.body.dispatchEvent(
        new MouseEvent('pointerdown', { bubbles: true })
      );
    });
    await settle();
    expect(dlg()).not.toBeNull();
  });
});

describe('R2 — the pencil always opens the STORED expense', () => {
  it('Escape after typing 777: the same pencil shows the stored 100', async () => {
    await openEdit(E.equal);
    await type('#amount', '777');
    await escape();
    await openEdit(E.equal);
    expect(form().amount).toBe('100');
  });

  it('typing abandoned in ANOTHER expense is not shown', async () => {
    await openEdit(E.fixed);
    await type('#notes', 'XF εγκαταλειμμένο');
    await type('#billingId', '999556999');
    await cross();
    await openEdit(E.equal);
    expect(form()).toMatchObject({
      name: E.equal.name,
      notes: '',
      billingId: ''
    });
    await escape();
    await openEdit(E.fixed);
    expect(form()).toMatchObject({
      notes: E.fixed.notes,
      billingId: E.fixed.billingId
    });
  });
});

describe('R3 — the per-unit figures and the unit of the stored expense, whatever was opened before', () => {
  const shownOf = {
    fixed: ['40', '35', '25'],
    ratio: ['2', '1', '1'],
    percentage: ['50', '30', '20'],
    unit: []
  };
  for (const target of ['fixed', 'ratio', 'percentage', 'unit']) {
    it(`«${E[target].name}» after each other expense: shown as stored, saved as on a first opening`, async () => {
      await openEdit(E[target]);
      await press(EL.Update);
      const first = mockUpdate.mock.calls[0][1];
      expect(first.customAllocations).toEqual(E[target].customAllocations);
      for (const other of Object.keys(E).filter((k) => k !== target)) {
        mockUpdate.mockClear();
        await openEdit(E[other]);
        await escape();
        await openEdit(E[target]);
        expect([other, form().allocations]).toEqual([other, shownOf[target]]);
        expect([other, form().unit]).toEqual([
          other,
          target === 'unit' ? 'p3' : null
        ]);
        await press(EL.Update);
        expect([other, mockUpdate.mock.calls[0]?.[1]]).toEqual([other, first]);
      }
    }, R3_LIMIT);
  }
});

describe('R4 — changing «Τύπος»', () => {
  it('ADD: the chosen method stays when the new type offers it', async () => {
    await openAdd();
    await pick(0, 'other');
    await pick(1, 'equal');
    await pick(0, 'heating');
    expect(form().method).toBe('equal');
  });

  it('ADD: no method chosen → changing the type sets none', async () => {
    await openAdd();
    await pick(0, 'electricity_common');
    await pick(0, 'electricity_private');
    expect(form().method).toBe('');
  });

  it('ADD: to a «… διαμερίσματος» type → «Συγκεκριμένη μονάδα» with no unit; save refused', async () => {
    await openAdd();
    await type('#name', 'XF-Ρεύμα Δ1');
    await type('#amount', '50');
    await pick(0, 'electricity_common');
    await pick(1, 'general_thousandths');
    await pick(0, 'electricity_private');
    expect(form().method).toBe('single_unit');
    expect(form().unit).toBe('');
    await press(EL.Add);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(errors()).toContain(EL['Pick a unit to bill']);
  });

  it('ADD: to another type that does not offer it → no method; «Απαιτείται» on save', async () => {
    await openAdd();
    await type('#name', 'XF-Θέρμανση');
    await type('#amount', '50');
    await pick(0, 'electricity_common');
    await pick(1, 'general_thousandths');
    await pick(0, 'heating');
    expect(form().method).toBe('');
    await press(EL.Add);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(errors()).toEqual([EL.Required]);
  });

  it('EDIT «Λοιπά / Γενικά Χιλιοστά» → «Ρεύμα διαμερίσματος»: «Συγκεκριμένη μονάδα», no unit, save refused until one is picked', async () => {
    await openEdit(E.general);
    await pick(0, 'electricity_private');
    expect(form().method).toBe('single_unit');
    expect(form().unit).toBe('');
    await press(EL.Update);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(errors()).toContain(EL['Pick a unit to bill']);
    await pick(2, 'p2');
    await press(EL.Update);
    expect(mockUpdate.mock.calls[0][1]).toMatchObject({
      type: 'electricity_private',
      allocationMethod: 'single_unit',
      customAllocations: [{ propertyId: 'p2', value: 100 }]
    });
  });

  it('EDIT «Κοινόχρηστο Ρεύμα / Γενικά Χιλιοστά» → «Θέρμανση»: no method, the stored one still listed, «Απαιτείται» on save', async () => {
    await openEdit(E.common);
    await pick(0, 'heating');
    expect(form().method).toBe('');
    expect(
      selects()[1].querySelector('[data-option="general_thousandths"]')
    ).not.toBeNull();
    await press(EL.Update);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(errors()).toEqual([EL.Required]);
  });

  it('changed and changed back to the opened type: the method stays as he left it', async () => {
    await openEdit(E.common);
    await pick(0, 'heating');
    await pick(0, 'electricity_common');
    expect(form().method).toBe('');
    await escape();
    await openEdit(E.general);
    await pick(0, 'electricity_private');
    await pick(0, 'other');
    expect(form()).toMatchObject({ method: 'single_unit', unit: '' });
  });
});

describe('opening never rewrites a stored method (the long comment of the repair effect)', () => {
  for (const key of ['lift', 'legacy']) {
    it(`«${E[key].name}» (${E[key].type} / ${E[key].allocationMethod}, not offered here) opens and saves as stored`, async () => {
      // opened after another expense too: the remount must not disturb it
      await openEdit(E.fixed);
      await escape();
      await openEdit(E[key]);
      expect(form()).toMatchObject({
        type: E[key].type,
        method: E[key].allocationMethod
      });
      await press(EL.Update);
      expect(mockUpdate.mock.calls[0][1]).toMatchObject({
        type: E[key].type,
        allocationMethod: E[key].allocationMethod
      });
    });
  }

  it('«XF-Χωρίς-τύπο» (no type stored) opens showing its stored method', async () => {
    await openEdit(E.fixed);
    await escape();
    await openEdit(E.untyped);
    expect(form()).toMatchObject({ type: '', method: 'elevator_thousandths' });
  });

  it('the first method picked on ADD: «Συγκεκριμένη μονάδα» starts with no unit', async () => {
    await openEdit(E.unit);
    await escape();
    await openAdd();
    await pick(0, 'other');
    await pick(1, 'single_unit');
    expect(form().unit).toBe('');
  });
});

describe('R5 — «Απαιτείται» goes when a value is chosen', () => {
  it('under «Τύπος» and «Μέθοδος Κατανομής»', async () => {
    await openAdd();
    await press(EL.Add);
    expect(errors()).toEqual([EL.Required, EL.Required, EL.Required]);
    await pick(0, 'other');
    expect(errors()).toEqual([EL.Required, EL.Required]);
    await pick(1, 'equal');
    expect(errors()).toEqual([EL.Required]);
    await type('#name', 'XF-Νέα');
    await press(EL.Add);
    expect(mockAdd).toHaveBeenCalledTimes(1);
  });
});
