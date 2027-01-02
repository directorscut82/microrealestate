/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import { applyZodTranslator } from '../utils/zodErrorMap';
import BuildingExpensePanel from '../components/buildings/BuildingExpensePanel';
import { createRoot } from 'react-dom/client';
import { ExpenseFormDialog } from '../components/buildings/ExpenseFormDialog';
import moment from 'moment';
import React from 'react';
import { StoreContext } from '../store';

// NUMBOX (order of 25/12/2026). The amount boxes of the expense form («Ποσό», «Μηνιαίο ποσό
// ιδιοκτήτη», the per-flat euros of «Σταθερό») and of the building's «Μηνιαία Καταχώρηση»
// panel were browser number inputs: Chromium in Greek turned «1.234» into 1,234 €, «1.234,56»
// into 1,23456 €, and the panel sent a typed minus. They are text boxes read as a Greek
// landlord writes (utils/numberformat readMoneyBox). The real form and the real panel, in
// Greek through the real el strings; the Radix Select is replaced by plain buttons (jsdom
// cannot open it), its onValueChange is the real one. Synthetic data only.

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
const mockSave = jest.fn();
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  fetchTenants: () => Promise.resolve([]),
  fetchBills: () => Promise.resolve([]),
  fetchExpenseBreakdown: () => Promise.resolve(null),
  addBuildingExpense: (...a) => mockAdd(...a),
  updateBuildingExpense: (...a) => mockUpdate(...a),
  saveMonthlyStatement: (...a) => mockSave(...a)
}));
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  setOrganizationId: () => {}
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) => `${value}`
}));
jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => (value) => `${value}`
}));
jest.mock('../components/buildings/BillSourceDialog', () => ({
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
const REFUSED = {
  sign: EL['Too short'],
  unreadable: EL['Invalid format'],
  tooBig: EL['Too long'],
  owner: EL['Owner monthly amount: from €0.00 to €10,000,000.00.']
};

const units = ['p1', 'p2', 'p3'].map((p, i) => ({
  _id: `u${i + 1}`,
  propertyId: p,
  property: { name: `NB-Δ${i + 1}` },
  floor: i + 1,
  generalThousandths: [400, 350, 250][i]
}));

let host;
let root;
let locale;
beforeEach(() => {
  locale = 'el';
  mockAdd.mockReset().mockResolvedValue({});
  mockUpdate.mockReset().mockResolvedValue({});
  mockSave.mockReset().mockResolvedValue({});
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
          value={{ organization: { selected: { locale, currency: 'EUR' } } }}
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

// ── the expense form ────────────────────────────────────────────────────────────────────
const dlg = () => document.querySelector('[role=dialog]');
const box = (selector) => dlg().querySelector(selector);
const press = (text) =>
  click(
    [...dlg().querySelectorAll('button:not([data-option])')].find(
      (b) => b.textContent.trim() === text
    )
  );
const pick = (index, value) =>
  click(
    [...dlg().querySelectorAll('[data-select]')][index].querySelector(
      `[data-option="${value}"]`
    )
  );
const errors = () =>
  [...dlg().querySelectorAll('.text-destructive')].map((n) =>
    n.textContent.trim()
  );
const perFlat = () => [
  ...dlg().querySelectorAll('input[name^="customAllocations."][name$=".value"]')
];
const building = (expenses = []) => ({
  _id: 'b1',
  __v: 1,
  name: 'NB-ΟΔΟΣ ΑΛΦΑ 1',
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
// A new expense of the given method, «Ποσό» typed as given.
const addWith = async (amountText, method = 'equal') => {
  await openForm(undefined);
  await type(box('#name'), 'NB-Νέα');
  await pick(0, 'other');
  // «Σταθερό» is offered only once the expense is not κυμαινόμενο (an amount typed).
  await type(box('#amount'), method === 'fixed' ? '100' : amountText);
  await pick(1, method);
  // With «Σταθερό» «Ποσό» is not shown: its per-flat euros are the amount (FORMWORDS F2).
  if (method !== 'fixed') await type(box('#amount'), amountText);
};
const sentAdd = () => mockAdd.mock.calls[0]?.[1];
const sentUpdate = () => mockUpdate.mock.calls[0]?.[1];
const stored = (extra) => ({
  _id: 'e1',
  name: 'NB-Δαπάνη',
  type: 'other',
  allocationMethod: 'equal',
  isRecurring: true,
  amount: 100,
  startTerm: 2026120100,
  trackOwnerExpense: false,
  ownerAmount: 0,
  chargeOwnerWhenVacant: false,
  ...extra
});

describe('R1 — the money boxes of the form are text boxes with a decimal keypad', () => {
  it('«Ποσό», «Μηνιαίο ποσό ιδιοκτήτη» and the per-flat euros of «Σταθερό»', async () => {
    await openForm(
      stored({
        allocationMethod: 'fixed',
        trackOwnerExpense: true,
        customAllocations: [{ propertyId: 'p1', value: 40 }]
      })
    );
    // «Ποσό» is not shown with «Σταθερό» (FORMWORDS F2).
    expect(box('#amount')).toBeNull();
    for (const el of [box('#ownerAmount'), ...perFlat()]) {
      expect([el.type, el.inputMode]).toEqual(['text', 'decimal']);
    }
    expect(perFlat()).toHaveLength(3);
  });

  it.each(['custom_ratio', 'custom_percentage'])(
    'the share boxes of %s are not money: number inputs, as before',
    async (method) => {
      await openForm(
        stored({
          allocationMethod: method,
          customAllocations: [{ propertyId: 'p1', value: 100 }]
        })
      );
      expect(perFlat().map((el) => el.type)).toEqual([
        'number',
        'number',
        'number'
      ]);
    }
  );
});

describe('R2 — what is typed is what a Greek landlord means, sent as a NUMBER', () => {
  it.each([
    ['1.234', 1234],
    ['1.234,56', 1234.56],
    ['50,5', 50.5],
    ['50.5', 50.5],
    ['100', 100],
    ['80', 80],
    ['0', 0],
    ['10.000.000', 10000000]
  ])('«Ποσό» «%s» → %p', async (text, n) => {
    await addWith(text);
    await press(EL.Add);
    expect(sentAdd().amount).toBe(n);
  });

  it('«Μηνιαίο ποσό ιδιοκτήτη» «1.234,5» → 1234.5', async () => {
    await addWith('100');
    await click(box('#trackOwnerExpense'));
    await type(box('#ownerAmount'), '1.234,5');
    await press(EL.Add);
    expect(sentAdd()).toMatchObject({ amount: 100, ownerAmount: 1234.5 });
  });

  it('«Σταθερό»: the per-flat euros «1.234» / «50,5» / «0» → 1234 and 50.5', async () => {
    await addWith('100', 'fixed');
    const [a, b, c] = perFlat();
    await type(a, '1.234');
    await type(b, '50,5');
    await type(c, '0');
    await press(EL.Add);
    expect(sentAdd().customAllocations).toEqual([
      { propertyId: 'p1', value: 1234 },
      { propertyId: 'p2', value: 50.5 }
    ]);
  });

  it.each([
    ['-50', REFUSED.sign],
    ['−50', REFUSED.sign],
    ['1,234', REFUSED.unreadable],
    ['12,345', REFUSED.unreadable],
    ['abc', REFUSED.unreadable]
  ])('«Ποσό» «%s»: nothing sent, «%s»', async (text, sentence) => {
    await addWith(text);
    await press(EL.Add);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(errors()).toEqual([sentence]);
  });

  it.each(['-50', '1,234', '50,555'])(
    '«Μηνιαίο ποσό ιδιοκτήτη» «%s»: nothing sent, its own sentence',
    async (text) => {
      await addWith('100');
      await click(box('#trackOwnerExpense'));
      await type(box('#ownerAmount'), text);
      await press(EL.Add);
      expect(mockAdd).not.toHaveBeenCalled();
      expect(errors()).toEqual([REFUSED.owner]);
    }
  );

  it.each([
    ['-50', REFUSED.sign],
    ['1,234', REFUSED.unreadable],
    ['50,555', REFUSED.unreadable]
  ])(
    '«Σταθερό» per-flat «%s»: nothing sent, that box marked and «%s» under it',
    async (text, sentence) => {
      await addWith('100', 'fixed');
      const [a, b] = perFlat();
      await type(a, '40');
      await type(b, text);
      await press(EL.Add);
      expect(mockAdd).not.toHaveBeenCalled();
      expect(perFlat().map((el) => el.getAttribute('aria-invalid'))).toEqual([
        'false',
        'true',
        'false'
      ]);
      const row = perFlat()[1].closest('[data-cy=unitAllocationRow]');
      expect(row.querySelector('.text-destructive').textContent.trim()).toBe(
        sentence
      );
      expect(errors()).toEqual([sentence]);
    }
  );
});

describe('R3 — more than two decimals is refused (money has cents)', () => {
  it.each(['50,555', '1.234,567', '0,005'])('«Ποσό» «%s»', async (text) => {
    await addWith(text);
    await press(EL.Add);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(errors()).toEqual([REFUSED.unreadable]);
  });
});

describe('R4 — an emptied box and the range, as today', () => {
  it('«Ποσό» emptied on a recurring expense → 0', async () => {
    await addWith('');
    await press(EL.Add);
    expect(sentAdd().amount).toBe(0);
  });
  it('«Ποσό» «10.000.000,01» → «Πολύ μεγάλο», nothing sent', async () => {
    await addWith('10.000.000,01');
    await press(EL.Add);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(errors()).toEqual([REFUSED.tooBig]);
  });
  it('«Μηνιαίο ποσό ιδιοκτήτη» emptied → 0', async () => {
    await addWith('100');
    await click(box('#trackOwnerExpense'));
    await type(box('#ownerAmount'), '');
    await press(EL.Add);
    expect(sentAdd().ownerAmount).toBe(0);
  });
});

describe('R5 — a stored number is shown so that saving it untouched sends it unchanged', () => {
  it.each([
    [100, '100'],
    [50.5, '50,5'],
    [1234.56, '1234,56'],
    [0.5, '0,5'],
    [0, '0']
  ])('«Ποσό» %p shows «%s» and is sent back as %p', async (n, shown) => {
    await openForm(stored({ amount: n, isVariable: false }));
    expect(box('#amount').value).toBe(shown);
    await press(EL.Update);
    expect(sentUpdate().amount).toBe(n);
  });

  it('«Μηνιαίο ποσό ιδιοκτήτη» and the «Σταθερό» per-flat euros too', async () => {
    await openForm(
      stored({
        allocationMethod: 'fixed',
        amount: 0,
        trackOwnerExpense: true,
        ownerAmount: 1234.56,
        customAllocations: [
          { propertyId: 'p1', value: 50.5 },
          { propertyId: 'p2', value: 0.5 },
          { propertyId: 'p3', value: 100 }
        ]
      })
    );
    expect(box('#ownerAmount').value).toBe('1234,56');
    expect(perFlat().map((el) => el.value)).toEqual(['50,5', '0,5', '100']);
    await press(EL.Update);
    expect(sentUpdate()).toMatchObject({
      ownerAmount: 1234.56,
      customAllocations: [
        { propertyId: 'p1', value: 50.5 },
        { propertyId: 'p2', value: 0.5 },
        { propertyId: 'p3', value: 100 }
      ]
    });
  });

  it('in the other languages, a decimal point', async () => {
    locale = 'en';
    await openForm(stored({ amount: 1234.5 }));
    expect(box('#amount').value).toBe('1234.5');
    await press(EL.Update);
    expect(sentUpdate().amount).toBe(1234.5);
  });

  describe('a LEGACY stored figure with more than two decimals', () => {
    it.each([
      [1.234, '1,234'],
      [1.23456, '1,23456']
    ])(
      '%p shows «%s»; untouched it is sent back unchanged',
      async (n, shown) => {
        await openForm(stored({ amount: n, isVariable: false }));
        expect(box('#amount').value).toBe(shown);
        await press(EL.Update);
        expect(sentUpdate().amount).toBe(n);
      }
    );
    it('in English it is sent back unchanged too (never read as thousands)', async () => {
      locale = 'en';
      await openForm(stored({ amount: 1.234, isVariable: false }));
      expect(box('#amount').value).toBe('1.234');
      await press(EL.Update);
      expect(sentUpdate().amount).toBe(1.234);
    });
    it('a «Σταθερό» per-flat 1.234 and an owner amount 1.23456, untouched', async () => {
      await openForm(
        stored({
          allocationMethod: 'fixed',
          amount: 0,
          trackOwnerExpense: true,
          ownerAmount: 1.23456,
          customAllocations: [{ propertyId: 'p1', value: 1.234 }]
        })
      );
      await press(EL.Update);
      expect(sentUpdate()).toMatchObject({
        ownerAmount: 1.23456,
        customAllocations: [{ propertyId: 'p1', value: 1.234 }]
      });
    });
    it('edited to «1234» → 1234', async () => {
      await openForm(stored({ amount: 1.234, isVariable: false }));
      await type(box('#amount'), '1234');
      await press(EL.Update);
      expect(sentUpdate().amount).toBe(1234);
    });
    it('edited to «1,234» (typed, not shown) → refused', async () => {
      await openForm(stored({ amount: 1.23456, isVariable: false }));
      await type(box('#amount'), '1,234');
      await press(EL.Update);
      expect(mockUpdate).not.toHaveBeenCalled();
      expect(errors()).toEqual([REFUSED.unreadable]);
    });
  });

  it('a stored amount opens as a FIXED expense, not as κυμαινόμενο (the text is read)', async () => {
    // A legacy row (no isVariable flag) is variable only at 0: «1234,5» must not read as 0.
    await openForm(stored({ amount: 1234.5, isVariable: undefined }));
    expect(box('#isVariable').getAttribute('aria-checked')).toBe('false');
    expect(box('#startFromCurrentMonth')).not.toBeNull();
  });

  it('«Κυμαινόμενο ποσό» on and off gives the typed figure back', async () => {
    await addWith('1.234,5');
    await click(box('#isVariable'));
    await click(box('#isVariable'));
    await press(EL.Add);
    expect(sentAdd().amount).toBe(1234.5);
  });
});

// ── the monthly panel ───────────────────────────────────────────────────────────────────
const TERM = Number(moment.utc().startOf('month').format('YYYYMMDDHH'));
const W = 'eW';
const O = 'eO';
const panelBuilding = ({ water = 1234.56, owner = 50.5 } = {}) => ({
  _id: 'b1',
  __v: 1,
  name: 'NB-ΟΔΟΣ ΑΛΦΑ 1',
  units: units.map((u, i) => ({
    ...u,
    monthlyCharges:
      water == null
        ? []
        : [
            {
              term: TERM,
              expenseId: W,
              description: 'NB-Νερό',
              amount: i,
              inputAmount: water
            }
          ]
  })),
  ownerMonthlyExpenses:
    owner == null
      ? []
      : [{ term: TERM, expenseId: O, amount: owner, source: 'expense' }],
  expenses: [
    {
      _id: W,
      name: 'NB-Νερό',
      type: 'water_common',
      allocationMethod: 'general_thousandths',
      isRecurring: true,
      isVariable: true,
      amount: 0,
      startTerm: 2020010100
    },
    {
      _id: O,
      name: 'NB-Θέρμανση',
      type: 'heating',
      allocationMethod: 'general_thousandths',
      isRecurring: true,
      isVariable: true,
      amount: 0,
      trackOwnerExpense: true,
      ownerAmount: 0,
      startTerm: 2020010100
    }
  ]
});
const openPanel = (b = panelBuilding()) =>
  mount(<BuildingExpensePanel building={b} />);
const panelBox = (side, id) =>
  host.querySelector(
    `[data-cy=${side === 'owner' ? 'ownerExpenseRow' : 'tenantExpenseRow'}][data-expense="${id}"] input`
  );
const saveMonth = () =>
  click(host.querySelector(`button[aria-label="${EL.Save}"]`));
// STATEMENT (26/12/2026): a press sends the pressed row and the changed ones only, so the
// owners' box is read back by pressing its own icon.
const saveOwnerRow = () =>
  click(
    host.querySelector(
      `[data-cy=ownerExpenseRow][data-expense="${O}"] button[aria-label="${EL.Save}"]`
    )
  );
const sentMonth = (n = 0) => mockSave.mock.calls[n]?.[1];
const amounts = (body) => ({
  tenants: body.expenses.map((e) => [e.expenseId, e.amount]),
  owners: (body.ownerExpenses || []).map((e) => [e.expenseId, e.amount])
});
const headerTotal = () =>
  host.querySelectorAll('.font-display.text-headline')[1].textContent;
const refusalOf = (side, id) =>
  panelBox(side, id)
    .closest('[data-cy=expenseRowBlock]')
    ?.querySelector('[data-cy=amountRefused]')
    ?.textContent.trim();

describe('the panel — R1 text boxes, R5 the stored figures shown and sent back', () => {
  it('the tenants’ box and the owners’ box are text boxes with a decimal keypad', async () => {
    await openPanel();
    for (const el of [panelBox('tenant', W), panelBox('owner', O)]) {
      expect([el.type, el.inputMode]).toEqual(['text', 'decimal']);
    }
  });

  it('1234,56 and 50,5 shown in Greek; saved untouched: the same numbers', async () => {
    await openPanel();
    expect(panelBox('tenant', W).value).toBe('1234,56');
    expect(panelBox('owner', O).value).toBe('50,5');
    expect(panelBox('tenant', O).value).toBe('');
    await saveMonth();
    // STATEMENT: the pressed row only (the others were not changed), then the owners' own
    expect(amounts(sentMonth())).toEqual({ tenants: [[W, 1234.56]], owners: [] });
    await saveOwnerRow();
    expect(amounts(sentMonth(1))).toEqual({ tenants: [], owners: [[O, 50.5]] });
  });

  it.each([100, 0.5, 0])('%p untouched: sent back unchanged', async (n) => {
    await openPanel(panelBuilding({ water: n, owner: n }));
    await saveMonth();
    // STATEMENT: the pressed row only (the others were not changed), then the owners' own
    expect(amounts(sentMonth())).toEqual({ tenants: [[W, n]], owners: [] });
    await saveOwnerRow();
    expect(amounts(sentMonth(1))).toEqual({ tenants: [], owners: [[O, n]] });
  });

  it('a legacy 1.23456 shows «1,23456» and is sent back unchanged', async () => {
    // (The owners' box reads its month back rounded to cents, as before: 1.234 is 1.23.)
    await openPanel(panelBuilding({ water: 1.23456, owner: 1.234 }));
    expect(panelBox('tenant', W).value).toBe('1,23456');
    expect(panelBox('owner', O).value).toBe('1,23');
    await saveMonth();
    expect(amounts(sentMonth()).tenants[0]).toEqual([W, 1.23456]);
    await saveOwnerRow();
    expect(amounts(sentMonth(1)).owners[0]).toEqual([O, 1.23]);
  });

  it('in English a decimal point', async () => {
    locale = 'en';
    await openPanel();
    expect(panelBox('tenant', W).value).toBe('1234.56');
  });
});

describe('the panel — R2/R3 what is typed', () => {
  it.each([
    ['1.234', 1234],
    ['1.234,56', 1234.56],
    ['50,5', 50.5],
    ['80', 80],
    ['0', 0]
  ])('the tenants’ box «%s» → %p, the others unchanged', async (text, n) => {
    await openPanel();
    await type(panelBox('tenant', W), text);
    await saveMonth();
    // STATEMENT: the typed row; the untouched ones are no longer sent back
    expect(amounts(sentMonth())).toEqual({ tenants: [[W, n]], owners: [] });
  });

  it('the owners’ box «1.234» → 1234', async () => {
    await openPanel();
    await type(panelBox('owner', O), '1.234');
    await saveMonth();
    expect(amounts(sentMonth()).owners).toEqual([[O, 1234]]);
  });

  it.each(['1,234', '-50', '12,345', '50,555', 'abc'])(
    'the tenants’ box «%s»: marked, said why, left out of the total, the month NOT saved',
    async (text) => {
      await openPanel();
      await type(panelBox('tenant', W), text);
      expect(panelBox('tenant', W).getAttribute('aria-invalid')).toBe('true');
      expect(refusalOf('tenant', W)).toBe(
        EL['Please enter a valid amount for {{name}}'].replace(
          '{{name}}',
          'NB-Νερό'
        )
      );
      expect(headerTotal()).toBe('50.5');
      await saveMonth();
      expect(mockSave).not.toHaveBeenCalled();
    }
  );

  it('the owners’ box «-50»: marked, the month NOT saved, out of the total', async () => {
    await openPanel();
    await type(panelBox('owner', O), '-50');
    expect(panelBox('owner', O).getAttribute('aria-invalid')).toBe('true');
    expect(headerTotal()).toBe('1234.56');
    await saveMonth();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('a refused box put right: the month is saved', async () => {
    await openPanel();
    await type(panelBox('tenant', W), '1,234');
    await type(panelBox('tenant', W), '1.234');
    expect(panelBox('tenant', W).getAttribute('aria-invalid')).toBe('false');
    expect(refusalOf('tenant', W)).toBeUndefined();
    await saveMonth();
    expect(amounts(sentMonth()).tenants[0]).toEqual([W, 1234]);
  });
});

describe('the panel — R4 an emptied box', () => {
  it('means «no figure this month»: 0 is sent (the month’s rows removed), as today', async () => {
    await openPanel();
    await type(panelBox('tenant', W), '');
    await saveMonth();
    expect(amounts(sentMonth()).tenants[0]).toEqual([W, 0]);
  });
});

describe('the panel — a refusal appearing keeps the box being typed in', () => {
  it('«-» then «-5»: the same input element, still focused', async () => {
    await openPanel();
    const el = panelBox('tenant', W);
    el.focus();
    await type(el, '-');
    expect(panelBox('tenant', W)).toBe(el);
    expect(document.activeElement).toBe(el);
    await type(el, '1');
    expect(panelBox('tenant', W)).toBe(el);
  });
});

// MONEY-TEXT (order of 30/12/2026): a text with a letter or another sign was read with that
// character stripped out («1o0» sent 10, «12abc34» 1234). Each box refuses it now as it
// refuses a typed minus: nothing sent, the box marked, a sentence under it.
const SLIPS = ['1o0', '12abc34', '1e2', '12,5o', '1ο0', '+50', '50%', '5€0', '€€50'];

describe('MONEY-TEXT — the form: a text with a letter or a sign is refused as «-50» is', () => {
  const state = async (text, where) => {
    mockAdd.mockClear();
    await where(text);
    await press(EL.Add);
    const out = {
      sent: mockAdd.mock.calls.length,
      marked: dlg().querySelectorAll('[aria-invalid=true]').length,
      sentences: errors().length
    };
    act(() => root.render(null));
    return out;
  };
  const amountWith = (text) => addWith(text);
  const ownerWith = async (text) => {
    await addWith('100');
    await click(box('#trackOwnerExpense'));
    await type(box('#ownerAmount'), text);
  };
  const perFlatWith = async (text) => {
    await addWith('100', 'fixed');
    const [a, b] = perFlat();
    await type(a, '40');
    await type(b, text);
  };

  it.each(SLIPS)('«Ποσό» «%s»: nothing sent, «Μη έγκυρη μορφή»', async (text) => {
    await addWith(text);
    await press(EL.Add);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(errors()).toEqual([REFUSED.unreadable]);
    expect(box('#amount').getAttribute('aria-invalid')).toBe('true');
  });

  it.each(SLIPS)('«Ποσό» «%s»: the state of «-50» (nothing sent, one box marked, one sentence)', async (text) => {
    expect(await state(text, amountWith)).toEqual(await state('-50', amountWith));
  });

  it.each(SLIPS)('«Μηνιαίο ποσό ιδιοκτήτη» «%s»: nothing sent, the sentence of «-50»', async (text) => {
    await ownerWith(text);
    await press(EL.Add);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(errors()).toEqual([REFUSED.owner]);
  });

  it.each(['1o0', '12abc34', '1e2'])('«Σταθερό» per-flat «%s»: refused as «-50», that box marked', async (text) => {
    expect(await state(text, perFlatWith)).toEqual(await state('-50', perFlatWith));
    await perFlatWith(text);
    await press(EL.Add);
    expect(perFlat().map((el) => el.getAttribute('aria-invalid'))).toEqual(['false', 'true', 'false']);
  });

  it.each([
    ['12 €', 12],
    ['€ 12', 12],
    ['1 234,50', 1234.5],
    ['1\u00a0234,50', 1234.5]
  ])('«Ποσό» «%s» is read as before → %p', async (text, n) => {
    await addWith(text);
    await press(EL.Add);
    expect(sentAdd().amount).toBe(n);
  });
});

describe('MONEY-TEXT — the month box: a text with a letter or a sign is refused as «-50» is', () => {
  const REFUSAL = EL['Please enter a valid amount for {{name}}'].replace('{{name}}', 'NB-Νερό');
  it.each(SLIPS)('the tenants’ box «%s»: marked, said why, out of the total, the month NOT saved', async (text) => {
    await openPanel();
    await type(panelBox('tenant', W), text);
    expect(panelBox('tenant', W).getAttribute('aria-invalid')).toBe('true');
    expect(refusalOf('tenant', W)).toBe(REFUSAL);
    expect(headerTotal()).toBe('50.5');
    await saveMonth();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it.each(['1o0', '12abc34'])('the owners’ box «%s»: marked, the month NOT saved, out of the total', async (text) => {
    await openPanel();
    await type(panelBox('owner', O), text);
    expect(panelBox('owner', O).getAttribute('aria-invalid')).toBe('true');
    expect(headerTotal()).toBe('1234.56');
    await saveMonth();
    expect(mockSave).not.toHaveBeenCalled();
  });

  it.each([
    ['12 €', 12],
    ['€ 12', 12],
    ['1 234,50', 1234.5]
  ])('the tenants’ box «%s» is read as before → %p', async (text, n) => {
    await openPanel();
    await type(panelBox('tenant', W), text);
    await saveMonth();
    expect(amounts(sentMonth()).tenants).toEqual([[W, n]]);
  });
});

describe('MONEY-TEXT — a refused text put right is sent as typed', () => {
  it('«Ποσό» «1o0», pressed, then «100»: 100 sent, once', async () => {
    await addWith('1o0');
    await press(EL.Add);
    expect(mockAdd).not.toHaveBeenCalled();
    await type(box('#amount'), '100');
    await press(EL.Add);
    expect(mockAdd).toHaveBeenCalledTimes(1);
    expect(sentAdd().amount).toBe(100);
  });
  it('the month box «12abc34», pressed, then «1.234»: 1234 saved, once', async () => {
    await openPanel();
    await type(panelBox('tenant', W), '12abc34');
    await saveMonth();
    expect(mockSave).not.toHaveBeenCalled();
    await type(panelBox('tenant', W), '1.234');
    expect(panelBox('tenant', W).getAttribute('aria-invalid')).toBe('false');
    await saveMonth();
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(amounts(sentMonth()).tenants).toEqual([[W, 1234]]);
  });
});

// MONEY-GROUP (order of 02/01/2027): a broken grouping was read with every dot removed
// («1.2.3,45» sent 123,45, «12.34,56» 1234,56). Each box refuses it now as it refuses «-50».
const GROUP_SLIPS = ['1.2.3,45', '12.34,56', '1.2345,6', '0.123,45', '1,2,3.45', '12,34.56'];

describe('MONEY-GROUP — the form: a broken grouping is refused as «-50» is', () => {
  it.each(GROUP_SLIPS)('MONEY-GROUP «Ποσό» «%s»: nothing sent, «Μη έγκυρη μορφή», the box keeps it', async (text) => {
    await addWith(text);
    await press(EL.Add);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(errors()).toEqual([REFUSED.unreadable]);
    expect(box('#amount').getAttribute('aria-invalid')).toBe('true');
    expect(box('#amount').value).toBe(text);
  });
  it.each([
    ['1.234,56', 1234.56],
    ['12.345,6', 12345.6],
    ['1,234.56', 1234.56]
  ])('MONEY-GROUP «Ποσό» «%s» is read as before → %p', async (text, n) => {
    await addWith(text);
    await press(EL.Add);
    expect(sentAdd().amount).toBe(n);
  });
});

// MONEY-GROUP repair 1 (the review of 7eea8fae): «Κυμαινόμενο ποσό» turned on remembered only a
// text the reader read, so a refused one («4.3.21,87», or a letter) was forgotten and the switch
// turned off left 0 in the box, saved without a word. A refused text is remembered and put back.
describe('MONEY-GROUP repair — «Κυμαινόμενο ποσό» on and off over a refused text puts it back', () => {
  it.each(['4.3.21,87', '4321,8o', '43.21,87'])(
    'MONEY-GROUP switch: a stored 4.321,87, «%s» typed, the switch on and off, «Ενημέρωση»: nothing sent, the text back, «Μη έγκυρη μορφή»',
    async (text) => {
      await openForm(stored({ amount: 4321.87, isVariable: false }));
      await type(box('#amount'), text);
      await click(box('#isVariable'));
      expect(box('#amount').value).toBe('0');
      await click(box('#isVariable'));
      expect(box('#amount').value).toBe(text);
      await press(EL.Update);
      expect(mockUpdate).not.toHaveBeenCalled();
      expect(errors()).toEqual([REFUSED.unreadable]);
      expect(box('#amount').getAttribute('aria-invalid')).toBe('true');
    }
  );
  it('MONEY-GROUP switch: the text put right afterwards is sent, once', async () => {
    await openForm(stored({ amount: 4321.87, isVariable: false }));
    await type(box('#amount'), '4.3.21,87');
    await click(box('#isVariable'));
    await click(box('#isVariable'));
    await press(EL.Update);
    expect(mockUpdate).not.toHaveBeenCalled();
    await type(box('#amount'), '4.321,87');
    await press(EL.Update);
    expect(mockUpdate).toHaveBeenCalledTimes(1);
    expect(sentUpdate().amount).toBe(4321.87);
  });
  it.each([
    ['4.321,87', '4.321,87', 4321.87],
    ['100', '100', 100]
  ])('MONEY-GROUP switch: a real amount «%s» typed comes back as «%s», sent as %p (as today)', async (text, shown, n) => {
    await openForm(stored({ amount: 4321.87, isVariable: false }));
    await type(box('#amount'), text);
    await click(box('#isVariable'));
    await click(box('#isVariable'));
    expect(box('#amount').value).toBe(shown);
    await press(EL.Update);
    expect(sentUpdate().amount).toBe(n);
  });
  it('MONEY-GROUP switch: the stored 4.321,87 untouched comes back and is sent as it is (as today)', async () => {
    await openForm(stored({ amount: 4321.87, isVariable: false }));
    await click(box('#isVariable'));
    await click(box('#isVariable'));
    expect(box('#amount').value).toBe('4321,87');
    await press(EL.Update);
    expect(sentUpdate().amount).toBe(4321.87);
  });
  it.each(['', '0'])('MONEY-GROUP switch: a box of «%s» is not remembered: 0 stays (as today)', async (text) => {
    await openForm(stored({ amount: 4321.87, isVariable: false }));
    await type(box('#amount'), text);
    await click(box('#isVariable'));
    await click(box('#isVariable'));
    expect(box('#amount').value).toBe('0');
  });
});

describe('MONEY-GROUP — the month box: a broken grouping is refused as «-50» is', () => {
  const REFUSAL = EL['Please enter a valid amount for {{name}}'].replace('{{name}}', 'NB-Νερό');
  it.each(GROUP_SLIPS)('MONEY-GROUP the tenants’ box «%s»: marked, said why, out of the total, the month NOT saved', async (text) => {
    await openPanel();
    await type(panelBox('tenant', W), text);
    expect(panelBox('tenant', W).getAttribute('aria-invalid')).toBe('true');
    expect(refusalOf('tenant', W)).toBe(REFUSAL);
    expect(headerTotal()).toBe('50.5');
    await saveMonth();
    expect(mockSave).not.toHaveBeenCalled();
    expect(panelBox('tenant', W).value).toBe(text);
  });
  it('MONEY-GROUP the tenants’ box «1.2.3,45», saved, then «1.234,56»: 1234.56 saved, once', async () => {
    await openPanel();
    await type(panelBox('tenant', W), '1.2.3,45');
    await saveMonth();
    expect(mockSave).not.toHaveBeenCalled();
    await type(panelBox('tenant', W), '1.234,56');
    expect(panelBox('tenant', W).getAttribute('aria-invalid')).toBe('false');
    await saveMonth();
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(amounts(sentMonth()).tenants).toEqual([[W, 1234.56]]);
  });
});

// MONEY-SPACE (order of 02/01/2027): a space was thrown away before the reader read («12 34» sent
// 1234, a pasted «1.20 0,55» 1.200,55) and a box counted the decimals of the number («1234,560»
// sent 1234,56). Each box refuses them now as it refuses «1.2.3,45»; «1 200» is 1200.
const SPACE_SLIPS = ['12 34', '1.20 0,55', '1 2', '1234,560', '1.200,550'];

describe('MONEY-SPACE — the form: a space that does not group, or a third decimal digit, is refused', () => {
  it.each(SPACE_SLIPS)('MONEY-SPACE form «Ποσό» «%s»: nothing sent, «Μη έγκυρη μορφή», the box keeps it', async (text) => {
    await addWith(text);
    await press(EL.Add);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(errors()).toEqual([REFUSED.unreadable]);
    expect(box('#amount').getAttribute('aria-invalid')).toBe('true');
    expect(box('#amount').value).toBe(text);
  });
  it.each([
    ['1 200', 1200],
    ['1 200,50', 1200.5],
    ['1234,56', 1234.56]
  ])('MONEY-SPACE form «Ποσό» «%s» is read as before → %p', async (text, n) => {
    await addWith(text);
    await press(EL.Add);
    expect(sentAdd().amount).toBe(n);
  });
  it.each(['12 34', '1234,560'])(
    'MONEY-SPACE form switch: a stored 4.321,87, «%s» typed, «Κυμαινόμενο ποσό» on and off: the text back, refused, nothing sent',
    async (text) => {
      await openForm(stored({ amount: 4321.87, isVariable: false }));
      await type(box('#amount'), text);
      await click(box('#isVariable'));
      await click(box('#isVariable'));
      expect(box('#amount').value).toBe(text);
      await press(EL.Update);
      expect(mockUpdate).not.toHaveBeenCalled();
      expect(errors()).toEqual([REFUSED.unreadable]);
    }
  );
  it('MONEY-SPACE form «Μηνιαίο ποσό ιδιοκτήτη» «12 34»: nothing sent, the sentence of «-50»', async () => {
    await addWith('100');
    await click(box('#trackOwnerExpense'));
    await type(box('#ownerAmount'), '12 34');
    await press(EL.Add);
    expect(mockAdd).not.toHaveBeenCalled();
    expect(errors()).toEqual([REFUSED.owner]);
  });
});

describe('MONEY-SPACE — the month box: a space that does not group, or a third decimal digit, is refused', () => {
  const REFUSAL = EL['Please enter a valid amount for {{name}}'].replace('{{name}}', 'NB-Νερό');
  it.each(SPACE_SLIPS)('MONEY-SPACE month box «%s»: marked, said why, out of the total, the month NOT saved', async (text) => {
    await openPanel();
    await type(panelBox('tenant', W), text);
    expect(panelBox('tenant', W).getAttribute('aria-invalid')).toBe('true');
    expect(refusalOf('tenant', W)).toBe(REFUSAL);
    expect(headerTotal()).toBe('50.5');
    await saveMonth();
    expect(mockSave).not.toHaveBeenCalled();
    expect(panelBox('tenant', W).value).toBe(text);
  });
  it('MONEY-SPACE month box «12 34», saved, then «1 200»: 1200 saved, once', async () => {
    await openPanel();
    await type(panelBox('tenant', W), '12 34');
    await saveMonth();
    expect(mockSave).not.toHaveBeenCalled();
    await type(panelBox('tenant', W), '1 200');
    expect(panelBox('tenant', W).getAttribute('aria-invalid')).toBe('false');
    await saveMonth();
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(amounts(sentMonth()).tenants).toEqual([[W, 1200]]);
  });
});
