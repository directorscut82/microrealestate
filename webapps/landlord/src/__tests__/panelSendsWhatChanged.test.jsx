/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import BuildingExpensePanel from '../components/buildings/BuildingExpensePanel';
import { createRoot } from 'react-dom/client';
import moment from 'moment';
import React from 'react';
import { StoreContext } from '../store';

// STATEMENT (order of 26/12/2026, B6 / B8). A press of a row's save icon in «Μηνιαία
// Καταχώρηση» sent EVERY variable row of the month, each from a draft that is refreshed only
// when the building is fetched again: a window opened earlier put back a figure another window
// had changed (B6), and every row of the month was split again by today's method (B8). The
// panel now sends the pressed row and the rows whose box reads other than the stored figure.
// The real panel, in Greek through the real el strings. Synthetic data only.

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
const mockSave = jest.fn();
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  fetchBills: () => Promise.resolve([]),
  fetchExpenseBreakdown: () => Promise.resolve(null),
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

// eslint-disable-next-line global-require
const EL = require('../../locales/el/common.json');

const TERM = Number(moment.utc().startOf('month').format('YYYYMMDDHH'));
const A = 'eA'; // ΔΟΚΙΜΗ Θέρμανση, χιλιοστά
const B = 'eB'; // ΔΟΚΙΜΗ Ανελκυστήρας, ισομερής
const O = 'eO'; // ΔΟΚΙΜΗ Ρεύμα: a tenants' row and an owners' row
const F = 'eF'; // a fixed expense: read-only, never sent
const expenses = [
  {
    _id: A,
    name: 'ΔΟΚΙΜΗ Θέρμανση',
    type: 'heating',
    allocationMethod: 'general_thousandths',
    isRecurring: true,
    isVariable: true,
    amount: 0,
    startTerm: 2020010100
  },
  {
    _id: B,
    name: 'ΔΟΚΙΜΗ Ανελκυστήρας',
    type: 'elevator',
    allocationMethod: 'equal',
    isRecurring: true,
    isVariable: true,
    amount: 0,
    startTerm: 2020010100
  },
  {
    _id: O,
    name: 'ΔΟΚΙΜΗ Ρεύμα',
    type: 'electricity_common',
    allocationMethod: 'general_thousandths',
    isRecurring: true,
    isVariable: true,
    amount: 0,
    trackOwnerExpense: true,
    ownerAmount: 0,
    startTerm: 2020010100
  },
  {
    _id: F,
    name: 'ΔΟΚΙΜΗ Καθαριότητα',
    type: 'cleaning',
    allocationMethod: 'equal',
    isRecurring: true,
    isVariable: false,
    amount: 20,
    startTerm: 2020010100
  }
];
const row = (expenseId, amount, inputAmount, name) => ({
  term: TERM,
  expenseId,
  description: name,
  amount,
  inputAmount
});
// the month as the database holds it: Θέρμανση `heat`, Ανελκυστήρας `lift`, the owners' Ρεύμα `owner`
const building = ({ heat = 100, lift = 50, owner = 30, v = 1 } = {}) => ({
  _id: 'b1',
  __v: v,
  name: 'ΟΔΟΣ ΑΛΦΑ 1',
  units: ['p1', 'p2', 'p3'].map((p, i) => ({
    _id: `u${i + 1}`,
    propertyId: p,
    property: { name: `ΔΟΚΙΜΗ Δ${i + 1}` },
    floor: i + 1,
    generalThousandths: [400, 350, 250][i],
    monthlyCharges: [
      ...(heat == null ? [] : [row(A, heat / 3, heat, 'ΔΟΚΙΜΗ Θέρμανση')]),
      ...(lift == null ? [] : [row(B, lift / 3, lift, 'ΔΟΚΙΜΗ Ανελκυστήρας')])
    ]
  })),
  ownerMonthlyExpenses:
    owner == null
      ? []
      : [{ term: TERM, expenseId: O, amount: owner, source: 'expense' }],
  expenses
});

let host;
let root;
let client;
beforeEach(() => {
  mockSave.mockReset().mockResolvedValue({});
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  client = new QueryClient();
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
// the panel given a building; called again, the same panel given the building fetched again
const show = async (b) => {
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <StoreContext.Provider
          value={{
            organization: { selected: { locale: 'el', currency: 'EUR' } }
          }}
        >
          <BuildingExpensePanel building={b} />
        </StoreContext.Provider>
      </QueryClientProvider>
    )
  );
  await settle();
};
const rowOf = (side, id) =>
  host.querySelector(
    `[data-cy=${side === 'owner' ? 'ownerExpenseRow' : 'tenantExpenseRow'}][data-expense="${id}"]`
  );
const boxOf = (side, id) => rowOf(side, id).querySelector('input');
const type = async (el, value) => {
  const proto = Object.getPrototypeOf(el);
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
};
const press = async (side, id) => {
  await act(async () => {
    rowOf(side, id)
      .querySelector(`button[aria-label="${EL.Save}"]`)
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
};
// The request of the n-th save. Every entry carries an amount: an entry without one removes
// the expense's rows of the month and writes none (the census's P2).
const sent = (n = 0) => {
  const call = mockSave.mock.calls[n];
  expect(call).toBeDefined();
  const body = call[1];
  for (const e of [...(body.expenses || []), ...(body.ownerExpenses || [])]) {
    expect({
      expenseId: e.expenseId,
      amount: Number.isFinite(e.amount)
    }).toEqual({
      expenseId: e.expenseId,
      amount: true
    });
  }
  return body;
};
const figures = (body) => ({
  tenants: (body.expenses || []).map((e) => [e.expenseId, e.amount]),
  ...(body.ownerExpenses
    ? { owners: body.ownerExpenses.map((e) => [e.expenseId, e.amount]) }
    : {})
});

describe('S1 — a press sends the pressed row and the rows whose box was changed', () => {
  it('one box changed, its own icon: that row alone, with its method and its name', async () => {
    await show(building());
    await type(boxOf('tenant', B), '60');
    await press('tenant', B);
    expect(sent()).toEqual({
      term: TERM,
      expenses: [
        {
          expenseId: B,
          amount: 60,
          description: 'ΔΟΚΙΜΗ Ανελκυστήρας',
          allocationMethod: 'equal'
        }
      ]
    });
  });

  it('one box changed, another row’s icon: the pressed row and the changed one, nothing else', async () => {
    await show(building());
    await type(boxOf('tenant', B), '60');
    await press('tenant', A);
    expect(figures(sent())).toEqual({
      tenants: [
        [A, 100],
        [B, 60]
      ]
    });
  });

  it('two boxes changed: both, and the pressed row (untouched, no figure: 0)', async () => {
    await show(building());
    await type(boxOf('tenant', A), '120');
    await type(boxOf('tenant', B), '60');
    await press('tenant', O);
    expect(figures(sent())).toEqual({
      tenants: [
        [A, 120],
        [B, 60],
        [O, 0]
      ]
    });
  });

  it('the pressed row untouched and nothing else changed: that row alone (its split asked for again)', async () => {
    await show(building());
    await press('tenant', A);
    expect(figures(sent())).toEqual({ tenants: [[A, 100]] });
  });

  it('an emptied box: 0 is sent (the month’s rows of that expense removed, as today)', async () => {
    await show(building());
    await type(boxOf('tenant', A), '');
    await press('tenant', A);
    expect(figures(sent())).toEqual({ tenants: [[A, 0]] });
  });

  it('an emptied box while another icon is pressed: the same 0', async () => {
    await show(building());
    await type(boxOf('tenant', B), '');
    await press('tenant', A);
    expect(figures(sent())).toEqual({
      tenants: [
        [A, 100],
        [B, 0]
      ]
    });
  });

  it('an owners’ box, its own icon: the owners’ row, and no tenants’ row', async () => {
    await show(building());
    await type(boxOf('owner', O), '40');
    await press('owner', O);
    expect(sent()).toEqual({
      term: TERM,
      expenses: [],
      ownerExpenses: [{ expenseId: O, amount: 40, description: 'ΔΟΚΙΜΗ Ρεύμα' }]
    });
  });

  it('an owners’ box changed, a tenants’ icon pressed: both sides, each with its own row only', async () => {
    await show(building());
    await type(boxOf('owner', O), '40');
    await press('tenant', A);
    expect(figures(sent())).toEqual({ tenants: [[A, 100]], owners: [[O, 40]] });
  });

  it('the owners’ row pressed untouched: sent back as stored', async () => {
    await show(building());
    await press('owner', O);
    expect(figures(sent())).toEqual({ tenants: [], owners: [[O, 30]] });
  });

  it('a box typed back to its stored figure is not a change', async () => {
    await show(building());
    await type(boxOf('tenant', B), '60');
    await type(boxOf('tenant', B), '50');
    await type(boxOf('owner', O), '30,00');
    await press('tenant', A);
    expect(figures(sent())).toEqual({ tenants: [[A, 100]] });
  });

  it('a refused box anywhere still stops the save and says why', async () => {
    await show(building());
    await type(boxOf('tenant', B), '-5');
    await press('tenant', A);
    expect(mockSave).not.toHaveBeenCalled();
    expect(
      rowOf('tenant', B)
        .closest('[data-cy=expenseRowBlock]')
        .querySelector('[data-cy=amountRefused]')
        .textContent.trim()
    ).toBe(
      EL['Please enter a valid amount for {{name}}'].replace(
        '{{name}}',
        'ΔΟΚΙΜΗ Ανελκυστήρας'
      )
    );
  });

  it('every box changed: the whole month is sent, as before (one press saves all that was typed)', async () => {
    await show(building());
    await type(boxOf('tenant', A), '120');
    await type(boxOf('tenant', B), '60,5');
    await type(boxOf('tenant', O), '10');
    await type(boxOf('owner', O), '40');
    await press('tenant', B);
    expect(sent()).toEqual({
      term: TERM,
      expenses: [
        {
          expenseId: A,
          amount: 120,
          description: 'ΔΟΚΙΜΗ Θέρμανση',
          allocationMethod: 'general_thousandths'
        },
        {
          expenseId: B,
          amount: 60.5,
          description: 'ΔΟΚΙΜΗ Ανελκυστήρας',
          allocationMethod: 'equal'
        },
        {
          expenseId: O,
          amount: 10,
          description: 'ΔΟΚΙΜΗ Ρεύμα',
          allocationMethod: 'general_thousandths'
        }
      ],
      ownerExpenses: [{ expenseId: O, amount: 40, description: 'ΔΟΚΙΜΗ Ρεύμα' }]
    });
  });
});

describe('B6 — a window opened earlier does not put back what another window saved', () => {
  it('a stale copy (Θέρμανση 80 here, 70 saved elsewhere): saving Ανελκυστήρας does not send Θέρμανση', async () => {
    await show(building({ heat: 80 }));
    await type(boxOf('tenant', B), '40');
    await press('tenant', B);
    expect(figures(sent())).toEqual({ tenants: [[B, 40]] });
  });

  it('the building fetched again: the other window’s figure is shown and not sent; a box typed here is kept and sent', async () => {
    await show(building({ heat: 80 }));
    await type(boxOf('tenant', B), '40');
    // the other window saved Θέρμανση 70; this one fetches the building again
    await show(building({ heat: 70, v: 2 }));
    expect(boxOf('tenant', A).value).toBe('70');
    expect(boxOf('tenant', B).value).toBe('40');
    await press('tenant', B);
    expect(figures(sent())).toEqual({ tenants: [[B, 40]] });
  });

  it('typed here before the other window saved the same box: what was typed here is sent', async () => {
    await show(building({ heat: 80 }));
    await type(boxOf('tenant', A), '90');
    await show(building({ heat: 70, v: 2 }));
    expect(boxOf('tenant', A).value).toBe('90');
    await press('tenant', B);
    expect(figures(sent())).toEqual({
      tenants: [
        [A, 90],
        [B, 50]
      ]
    });
  });
});

// REPAIR R3 (review of 26/12/2026): a box counts as changed only while it reads otherwise than
// the stored figure it was opened with, and what a save sent stops counting as changed when
// that save answers, not when the building is read again.
describe('R3 — no figure put back by a box that is no longer a change', () => {
  it('R3a: typed 90 then 80 again (its opening figure), the other window saved 70: the box follows 70 and is not sent', async () => {
    await show(building({ heat: 80 }));
    await type(boxOf('tenant', A), '90');
    await type(boxOf('tenant', A), '80');
    await show(building({ heat: 70, v: 2 }));
    expect(boxOf('tenant', A).value).toBe('70');
    await press('tenant', B);
    expect(figures(sent())).toEqual({ tenants: [[B, 50]] });
  });

  it('R3b: a row saved, then another row pressed before the building is read again: the first is not sent again', async () => {
    await show(building({ heat: 80 }));
    await type(boxOf('tenant', A), '81');
    await press('tenant', A);
    expect(figures(sent(0))).toEqual({ tenants: [[A, 81]] });
    await press('tenant', B);
    expect(figures(sent(1))).toEqual({ tenants: [[B, 50]] });
  });

  it('R3b: a refused box put right and saved with another row, then that row pressed again: the box is not sent twice', async () => {
    await show(building());
    await type(boxOf('tenant', B), '-5');
    await type(boxOf('tenant', B), '49');
    await press('tenant', A);
    expect(figures(sent(0))).toEqual({
      tenants: [
        [A, 100],
        [B, 49]
      ]
    });
    await press('tenant', A);
    expect(figures(sent(1))).toEqual({ tenants: [[A, 100]] });
  });

  it('a box typed in again while the save was on its way stays changed', async () => {
    let answer;
    mockSave.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve))
    );
    await show(building({ heat: 80 }));
    await type(boxOf('tenant', A), '81');
    await press('tenant', A);
    await type(boxOf('tenant', A), '82');
    await act(async () => answer({}));
    await settle();
    await press('tenant', B);
    expect(figures(sent(1))).toEqual({
      tenants: [
        [A, 82],
        [B, 50]
      ]
    });
  });
});

// REPAIR2 R5: when a save answers, the figure stored for each row it sent IS the figure sent,
// and each of those boxes compares with that figure from then on.
describe('R5 — a figure typed back while a save is on its way', () => {
  const pending = () => {
    let answer;
    mockSave.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve))
    );
    return async () => {
      await act(async () => answer({}));
      await settle();
    };
  };

  it('80, 110 saved, 80 typed while on its way: the next press sends 80', async () => {
    const answer = pending();
    await show(building({ heat: 80 }));
    await type(boxOf('tenant', A), '110');
    await press('tenant', A);
    await type(boxOf('tenant', A), '80');
    await answer();
    await press('tenant', B);
    expect(figures(sent(1))).toEqual({
      tenants: [
        [A, 80],
        [B, 50]
      ]
    });
  });

  it('the owners’ side: 30, 90 saved, 30 typed while on its way: the next press sends 30', async () => {
    const answer = pending();
    await show(building());
    await type(boxOf('owner', O), '90');
    await press('owner', O);
    await type(boxOf('owner', O), '30');
    await answer();
    await press('tenant', A);
    expect(figures(sent(1))).toEqual({
      tenants: [[A, 100]],
      owners: [[O, 30]]
    });
  });

  it('a box first typed after the answer, before the building is read again: 80 typed back is sent', async () => {
    await show(building({ heat: 80 }));
    await type(boxOf('tenant', A), '110');
    await press('tenant', A);
    await type(boxOf('tenant', A), '80');
    await press('tenant', B);
    expect(figures(sent(1))).toEqual({
      tenants: [
        [A, 80],
        [B, 50]
      ]
    });
  });

  it('the building read again after such a save: the box follows it, nothing is sent again', async () => {
    await show(building({ heat: 80 }));
    await type(boxOf('tenant', A), '110');
    await press('tenant', A);
    await show(building({ heat: 110, v: 2 }));
    expect(boxOf('tenant', A).value).toBe('110');
    await press('tenant', B);
    expect(figures(sent(1))).toEqual({ tenants: [[B, 50]] });
  });
});
