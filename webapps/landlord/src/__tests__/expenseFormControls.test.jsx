/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import { applyZodTranslator } from '../utils/zodErrorMap';
import { createRoot } from 'react-dom/client';
import { ExpenseFormDialog } from '../components/buildings/ExpenseFormDialog';
import React from 'react';
import { StoreContext } from '../store';

// FORMWORDS W4 (owner's approval of 26/12/2026). The controls of «Κυμαινόμενο ποσό» cannot
// state a contradiction: with the switch on «Ποσό» is locked at 0 (F1); with «Σταθερό» the
// per-flat euros are the amount, so «Ποσό» and the switch are not shown (F2); «Σταθερό» is
// offered from the start and withheld only while the switch is on (F3); the switch and «Ποσό»
// never change the method (F4); an expense STORED with a contradiction opens as it is stored and
// stays repairable (F5). The real form, in Greek; the Radix Select is replaced by plain buttons
// (jsdom cannot open it), its onValueChange is the real one. Synthetic data only.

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
    SelectValue: () => null,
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

const units = ['p1', 'p2', 'p3'].map((p, i) => ({
  _id: `u${i + 1}`,
  propertyId: p,
  property: { name: `ΔΟΚΙΜΗ-Δ${i + 1}` },
  floor: i + 1,
  generalThousandths: [400, 350, 250][i]
}));

let host;
let root;
beforeEach(() => {
  mockAdd.mockReset().mockResolvedValue({});
  mockUpdate.mockReset().mockResolvedValue({});
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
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
const mount = async (element) => {
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <StoreContext.Provider
          value={{
            organization: { selected: { locale: 'el', currency: 'EUR' } }
          }}
        >
          {element}
        </StoreContext.Provider>
      </QueryClientProvider>
    )
  );
  await settle();
};
const click = async (el) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
};
const type = async (el, value) => {
  const proto = Object.getPrototypeOf(el);
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
};

const dlg = () => document.querySelector('[role=dialog]');
const box = (selector) => dlg().querySelector(selector);
const press = (text) =>
  click(
    [...dlg().querySelectorAll('button:not([data-option])')].find(
      (b) => b.textContent.trim() === text
    )
  );
const methodSelect = () => [...dlg().querySelectorAll('[data-select]')][1];
const offered = () =>
  [...methodSelect().querySelectorAll('[data-option]')].map(
    (b) => b.dataset.option
  );
const method = () => methodSelect().dataset.value;
const pick = (index, value) =>
  click(
    [...dlg().querySelectorAll('[data-select]')][index].querySelector(
      `[data-option="${value}"]`
    )
  );
const perFlat = () => [
  ...dlg().querySelectorAll('input[name^="customAllocations."][name$=".value"]')
];
const toggle = (id) => click(box(`#${id}`));
const switchOn = () => box('#isVariable')?.getAttribute('aria-checked');
const errors = () =>
  [...dlg().querySelectorAll('.text-destructive')].map((n) =>
    n.textContent.trim()
  );
const building = (expenses = []) => ({
  _id: 'b1',
  __v: 1,
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  hasElevator: false,
  hasCentralHeating: false,
  units,
  expenses
});
const openForm = (expense) =>
  mount(
    <ExpenseFormDialog
      open
      setOpen={() => {}}
      expense={expense}
      building={building(expense ? [expense] : [])}
    />
  );
const startNew = async () => {
  await openForm(undefined);
  await type(box('#name'), 'ΔΟΚΙΜΗ-Νέα');
  await pick(0, 'other');
};
const fix3 = async () => {
  const [a, b, c] = perFlat();
  await type(a, '30');
  await type(b, '20');
  await type(c, '10');
};
const sentAdd = () => mockAdd.mock.calls[0]?.[1];
const sentUpdate = () => mockUpdate.mock.calls[0]?.[1];
const FIXED = [
  { propertyId: 'p1', value: 30 },
  { propertyId: 'p2', value: 20 },
  { propertyId: 'p3', value: 10 }
];
const stored = (extra) => ({
  _id: 'e1',
  name: 'ΔΟΚΙΜΗ-Δαπάνη',
  type: 'other',
  allocationMethod: 'equal',
  isRecurring: true,
  amount: 100,
  startTerm: 2026120100,
  trackOwnerExpense: false,
  ownerAmount: 0,
  chargeOwnerWhenVacant: false,
  customAllocations: [],
  ...extra
});

describe('F1 — with «Κυμαινόμενο ποσό» on, «Ποσό» is locked at 0', () => {
  it('a new expense: the switch on shows «Ποσό» 0, not editable, and sends 0', async () => {
    await startNew();
    await pick(1, 'equal');
    expect(box('#amount').readOnly).toBe(false);
    await toggle('isVariable');
    expect(switchOn()).toBe('true');
    expect(box('#amount').value).toBe('0');
    expect(box('#amount').readOnly).toBe(true);
    await press(EL.Add);
    expect(sentAdd()).toMatchObject({ amount: 0, isVariable: true });
  });

  it('turning it off gives back the amount it held, editable again', async () => {
    await startNew();
    await type(box('#amount'), '100');
    await pick(1, 'equal');
    await toggle('isVariable');
    expect([box('#amount').value, box('#amount').readOnly]).toEqual([
      '0',
      true
    ]);
    await toggle('isVariable');
    expect([box('#amount').value, box('#amount').readOnly]).toEqual([
      '100',
      false
    ]);
    await press(EL.Add);
    expect(sentAdd()).toMatchObject({ amount: 100, isVariable: false });
  });

  it('a one-off has no switch: «Ποσό» is editable again after the switch on and «Επαναλαμβανόμενη» off', async () => {
    await startNew();
    await pick(1, 'equal');
    await toggle('isVariable');
    await toggle('isRecurring');
    expect(box('#isVariable')).toBeNull();
    expect(box('#amount').readOnly).toBe(false);
    await type(box('#amount'), '100');
    await press(EL.Add);
    expect(sentAdd()).toMatchObject({
      amount: 100,
      isRecurring: false,
      isVariable: false
    });
  });
  it('a stored κυμαινόμενο at 0 opens with «Ποσό» locked', async () => {
    await openForm(stored({ amount: 0, isVariable: true }));
    expect(switchOn()).toBe('true');
    expect([box('#amount').value, box('#amount').readOnly]).toEqual([
      '0',
      true
    ]);
  });
});

describe('F2 — with «Σταθερό» the per-flat euros are the amount', () => {
  it('a new «Σταθερό»: «Ποσό» and the switch are not shown; it sends amount 0 and isVariable false', async () => {
    await startNew();
    await type(box('#amount'), '100');
    await pick(1, 'fixed');
    await fix3();
    expect(box('#amount')).toBeNull();
    expect(box('#isVariable')).toBeNull();
    await press(EL.Add);
    expect(sentAdd()).toMatchObject({
      amount: 0,
      isVariable: false,
      allocationMethod: 'fixed',
      customAllocations: FIXED
    });
  });

  it('a new one-off «Σταθερό» needs no «Ποσό»: it is sent with amount 0', async () => {
    await startNew();
    await pick(1, 'fixed');
    await fix3();
    await toggle('isRecurring');
    await press(EL.Add);
    expect(errors()).toEqual([]);
    expect(sentAdd()).toMatchObject({
      amount: 0,
      isVariable: false,
      isRecurring: false,
      customAllocations: FIXED
    });
  });

  it('«Χρέωση μόνο από τον τρέχοντα μήνα» follows the sum of the per-flat figures', async () => {
    await startNew();
    await pick(1, 'fixed');
    expect(box('#startFromCurrentMonth')).toBeNull();
    await type(perFlat()[1], '20');
    expect(box('#startFromCurrentMonth')).not.toBeNull();
  });

  it('a stored «Σταθερό» with an amount of its own, saved untouched, sends what is stored', async () => {
    await openForm(
      stored({
        allocationMethod: 'fixed',
        amount: 100,
        customAllocations: FIXED
      })
    );
    expect(box('#amount')).toBeNull();
    expect(box('#isVariable')).toBeNull();
    expect(box('#startFromCurrentMonth')).not.toBeNull();
    await press(EL.Update);
    expect(sentUpdate()).toMatchObject({
      amount: 100,
      isVariable: false,
      allocationMethod: 'fixed',
      customAllocations: FIXED
    });
  });
});

describe('F3 — «Σταθερό» is offered from the start, withheld only while the switch is on', () => {
  it('a new expense, «Ποσό» 0: «Σταθερό» is in the list; the switch on takes it out, off puts it back', async () => {
    await startNew();
    expect(offered()).toContain('fixed');
    await pick(1, 'equal');
    await toggle('isVariable');
    expect(offered()).not.toContain('fixed');
    await toggle('isVariable');
    expect(offered()).toContain('fixed');
  });

  it('«Ποσό» cleared to 0 keeps «Σταθερό» in the list', async () => {
    await startNew();
    await type(box('#amount'), '100');
    await pick(1, 'equal');
    await type(box('#amount'), '0');
    expect(offered()).toContain('fixed');
  });
});

describe('F4 — the switch and «Ποσό» never change the method', () => {
  it('«Σταθερό» with figures: nothing on the form can turn it into another method', async () => {
    await startNew();
    await type(box('#amount'), '100');
    await pick(1, 'fixed');
    await fix3();
    // Before this order both were offered here, and each one re-picked the method.
    if (box('#isVariable')) await toggle('isVariable');
    if (box('#amount')) await type(box('#amount'), '0');
    expect(method()).toBe('fixed');
    expect(perFlat().map((el) => el.value)).toEqual(['30', '20', '10']);
  });

  it('a ratio with figures: the switch on keeps the method and the figures', async () => {
    await startNew();
    await pick(1, 'custom_ratio');
    const [a, b, c] = perFlat();
    await type(a, '2');
    await type(b, '1');
    await type(c, '1');
    await toggle('isVariable');
    await type(box('#amount'), '');
    expect(method()).toBe('custom_ratio');
    expect(perFlat().map((el) => el.value)).toEqual(['2', '1', '1']);
  });
});

describe('F5 — an expense stored with a contradiction opens as stored and stays repairable', () => {
  it('the switch on with 100: «Ποσό» shows 100 and can be edited; saved untouched it sends what is stored', async () => {
    await openForm(stored({ amount: 100, isVariable: true }));
    expect(switchOn()).toBe('true');
    expect([box('#amount').value, box('#amount').readOnly]).toEqual([
      '100',
      false
    ]);
    await press(EL.Update);
    expect(sentUpdate()).toMatchObject({ amount: 100, isVariable: true });
  });

  it('the switch on with 100, repaired by typing 0: sends 0 with the switch on', async () => {
    await openForm(stored({ amount: 100, isVariable: true }));
    await type(box('#amount'), '0');
    expect(box('#amount').readOnly).toBe(true);
    await press(EL.Update);
    expect(sentUpdate()).toMatchObject({ amount: 0, isVariable: true });
  });

  it('the switch on with 100, repaired by turning the switch off: keeps 100', async () => {
    await openForm(stored({ amount: 100, isVariable: true }));
    await toggle('isVariable');
    expect([box('#amount').value, box('#amount').readOnly]).toEqual([
      '100',
      false
    ]);
    await press(EL.Update);
    expect(sentUpdate()).toMatchObject({ amount: 100, isVariable: false });
  });

  it('the switch on with «Σταθερό»: the switch is shown on, the method and figures stay; saved untouched it sends what is stored', async () => {
    await openForm(
      stored({
        allocationMethod: 'fixed',
        amount: 0,
        isVariable: true,
        customAllocations: FIXED
      })
    );
    expect(switchOn()).toBe('true');
    expect(method()).toBe('fixed');
    expect(perFlat().map((el) => el.value)).toEqual(['30', '20', '10']);
    await press(EL.Update);
    expect(sentUpdate()).toMatchObject({
      amount: 0,
      isVariable: true,
      allocationMethod: 'fixed',
      customAllocations: FIXED
    });
  });

  it('the switch on with «Σταθερό», repaired by turning the switch off: «Σταθερό» stays with its figures', async () => {
    await openForm(
      stored({
        allocationMethod: 'fixed',
        amount: 0,
        isVariable: true,
        customAllocations: FIXED
      })
    );
    await toggle('isVariable');
    expect(box('#isVariable')).toBeNull();
    expect(method()).toBe('fixed');
    await press(EL.Update);
    expect(sentUpdate()).toMatchObject({
      isVariable: false,
      allocationMethod: 'fixed',
      customAllocations: FIXED
    });
  });
});
