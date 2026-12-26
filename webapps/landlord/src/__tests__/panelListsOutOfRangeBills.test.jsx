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

// OUTOFRANGE-B2 (order of 26/12/2026, approved by the owner 11:52). A bill of the chosen month
// whose expense is not charged that month (before its start, after its end, a one-off of
// another month, no start month) showed only as a red notice saying nobody is charged (false:
// its rows are billed) and had no line in «Μηνιαία Καταχώρηση». The notice goes; each such
// bill is listed under its expense as a read-only row, the figure stored for the month, the
// bill's line under it as under any row; the month's totals count it; a save never sends it.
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
let mockBills = [];
const mockSave = jest.fn();
const mockDelete = jest.fn();
const mockFetchBills = jest.fn();
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  fetchBills: (...a) => mockFetchBills(...a),
  fetchExpenseBreakdown: () => Promise.resolve(null),
  saveMonthlyStatement: (...a) => mockSave(...a),
  deleteBill: (...a) => mockDelete(...a)
}));
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  setOrganizationId: () => {}
}));
// The real NumberFormat (its «—» at 0 is part of what is checked); the figure itself plain.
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

const termOf = (m) => Number(m.format('YYYYMM') + '0100');
const NOW = moment.utc().startOf('month');
const TERM = termOf(NOW);
const PREV = termOf(NOW.clone().subtract(1, 'month'));
const NEXT = termOf(NOW.clone().add(1, 'month'));

const variable = (id, name, extra = {}) => ({
  _id: id,
  name,
  type: 'electricity_common',
  allocationMethod: 'general_thousandths',
  isRecurring: true,
  isVariable: true,
  amount: 0,
  startTerm: 2020010100,
  ...extra
});
// In the building's order. Today's list of the month: C, F, Z, O. Not shown: BEF (starts next
// month), ONE (one-off of last month), AFT (ended last month), NOSTART, OWN, and NOBILL (no bill).
const C = 'eC';
const BEF = 'eBef';
const F = 'eF';
const ONE = 'eOne';
const AFT = 'eAft';
const NOSTART = 'eNoStart';
const NOBILL = 'eNoBill';
const OWN = 'eOwn';
const Z = 'eZ';
const O = 'eO';
const EXPENSES = [
  variable(C, 'ΔΟΚΙΜΗ Ρεύμα από παλιά'),
  variable(BEF, 'ΔΟΚΙΜΗ Ρεύμα από τον επόμενο', { startTerm: NEXT }),
  {
    _id: F,
    name: 'ΔΟΚΙΜΗ Καθαριότητα',
    type: 'cleaning',
    allocationMethod: 'equal',
    isRecurring: true,
    isVariable: false,
    amount: 20,
    startTerm: 2020010100
  },
  {
    _id: ONE,
    name: 'ΔΟΚΙΜΗ Ρεύμα μόνο τον προηγούμενο',
    type: 'electricity_common',
    allocationMethod: 'general_thousandths',
    isRecurring: false,
    isVariable: false,
    amount: 0,
    startTerm: PREV
  },
  variable(AFT, 'ΔΟΚΙΜΗ Ρεύμα έως τον προηγούμενο', { endTerm: PREV }),
  variable(NOSTART, 'ΔΟΚΙΜΗ Ρεύμα χωρίς αρχή', { startTerm: undefined }),
  variable(NOBILL, 'ΔΟΚΙΜΗ Ρεύμα χωρίς λογαριασμό', { startTerm: NEXT }),
  variable(OWN, 'ΔΟΚΙΜΗ Ρεύμα ιδιοκτήτη αργότερα', {
    startTerm: NEXT,
    trackOwnerExpense: true,
    ownerAmount: 0
  }),
  // an unfinished expense: today's read-only row at 0
  {
    _id: Z,
    name: 'ΔΟΚΙΜΗ Ανελκυστήρας',
    type: 'elevator',
    allocationMethod: 'equal',
    isRecurring: true,
    isVariable: false,
    amount: 0,
    startTerm: 2020010100
  },
  variable(O, 'ΔΟΚΙΜΗ Ρεύμα ιδιοκτητών', {
    trackOwnerExpense: true,
    ownerAmount: 0
  })
];

// The month's stored rows: [expenseId, entered figure] — split over three flats, each row
// carrying the entered figure (inputAmount), as the statement save writes them.
const STORED = [
  [C, 80],
  [BEF, 50],
  [ONE, 70],
  [OWN, 30]
];
const building = ({
  expenses = EXPENSES,
  stored = STORED,
  term = TERM,
  owner = 30,
  v = 1,
  rowShape
} = {}) => ({
  _id: 'b1',
  __v: v,
  name: 'ΟΔΟΣ ΑΛΦΑ 1',
  units: ['p1', 'p2', 'p3'].map((p, i) => ({
    _id: `u${i + 1}`,
    propertyId: p,
    property: { name: `ΔΟΚΙΜΗ Δ${i + 1}` },
    floor: i + 1,
    generalThousandths: [400, 350, 250][i],
    monthlyCharges: stored.map(([expenseId, figure]) =>
      rowShape
        ? rowShape(expenseId, figure)
        : {
            term,
            expenseId,
            description: (expenses.find((e) => e._id === expenseId) || {}).name,
            amount: Math.round((figure * [400, 350, 250][i]) / 10) / 100,
            inputAmount: figure
          }
    )
  })),
  ownerMonthlyExpenses:
    owner == null
      ? []
      : [{ term, expenseId: O, amount: owner, source: 'expense' }],
  expenses
});
const bill = (id, expenseId, totalAmount, extra = {}) => ({
  _id: id,
  expenseId,
  term: TERM,
  totalAmount,
  status: 'pending',
  createdDate: `2026-01-0${id.length % 9 || 1}T10:00:00Z`,
  ...extra
});
const BILLS = [
  bill('bC', C, 80),
  bill('bBef', BEF, 50, { pdfUrl: 'bills/a.pdf' }),
  bill('bOne', ONE, 70, { status: 'paid' }),
  bill('bAft', AFT, 60),
  bill('bNoStart', NOSTART, 25),
  bill('bOwn', OWN, 30)
];

let host;
let root;
let client;
beforeEach(() => {
  mockBills = [];
  mockFetchBills
    .mockReset()
    .mockImplementation(() => Promise.resolve(mockBills));
  mockSave.mockReset().mockResolvedValue({});
  mockDelete.mockReset().mockResolvedValue({ keptOnRents: [] });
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
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  });
const show = async (b, bills) => {
  if (bills !== undefined) mockBills = bills;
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
const click = async (el) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
};
const rowsOf = (side = 'tenant') =>
  [
    ...host.querySelectorAll(
      `[data-cy=${side === 'owner' ? 'ownerExpenseRow' : 'tenantExpenseRow'}]`
    )
  ].map((r) => r.getAttribute('data-expense'));
const rowOf = (id, side = 'tenant') =>
  host.querySelector(
    `[data-cy=${side === 'owner' ? 'ownerExpenseRow' : 'tenantExpenseRow'}][data-expense="${id}"]`
  );
const amountOf = (id) => rowOf(id).querySelector('span.w-28').textContent;
const linesOf = (id) => {
  const block = rowOf(id).closest('[data-cy=expenseRowBlock]');
  return block ? [...block.querySelectorAll('[data-cy=expenseRowBill]')] : [];
};
const lineText = (li) =>
  li.querySelector('div').textContent.replace(/\s+/g, ' ').trim();
const headerTotal = () =>
  host.querySelectorAll('span.font-display.text-headline')[1].textContent;
const tenantsTotal = () =>
  [...host.querySelectorAll('span')].find((s) => s.textContent === EL.Tenants)
    .nextElementSibling.textContent;
const type = async (el, value) => {
  const proto = Object.getPrototypeOf(el);
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
};
const boxOf = (id, side = 'tenant') => rowOf(id, side).querySelector('input');
const press = (id, side = 'tenant') =>
  click(rowOf(id, side).querySelector(`button[aria-label="${EL.Save}"]`));
// the panel as it reads, without the parts every render numbers anew
const panelHtml = () => host.innerHTML;
const NOTICE = 'δεν φτάνει σε κανέναν';
const TODAY_ROWS = [C, F, Z, O];
const NEW_ROWS = [BEF, ONE, AFT, NOSTART, OWN];

describe('P1/P2 — each such bill is listed under its expense, read-only, after today’s rows', () => {
  it('the rows: today’s first, then the expenses not shown that hold a bill, in the building’s order', async () => {
    await show(building(), BILLS);
    expect(rowsOf()).toEqual([...TODAY_ROWS, ...NEW_ROWS]);
    // an expense not shown that holds no bill gets no row
    expect(rowOf(NOBILL)).toBeNull();
  });

  it('no box and no save icon on a new row; its label as every row has it', async () => {
    await show(building(), BILLS);
    for (const id of NEW_ROWS) {
      expect(rowOf(id).querySelector('input')).toBeNull();
      expect(rowOf(id).querySelectorAll('button')).toHaveLength(0);
    }
    expect(rowOf(BEF).textContent).toContain(
      `${EL['Electricity Common']} (ΔΟΚΙΜΗ Ρεύμα από τον επόμενο)`
    );
  });

  it('its amount is what is stored for that expense and month, not the bill', async () => {
    // Stored and bills differ: BEF holds 45 for a bill of 50; ONE holds 70 for two bills,
    // 70 charged and 30 recorded without charge.
    const stored = STORED.map(([id, figure]) => [id, id === BEF ? 45 : figure]);
    await show(building({ stored }), [
      ...BILLS,
      bill('bOne2', ONE, 30, { createdDate: '2026-01-09T10:00:00Z' })
    ]);
    expect(amountOf(BEF)).toBe('45');
    expect(linesOf(BEF).map(lineText)).toEqual([
      `50·${EL.Unpaid}${EL.PDF}${EL.Delete}`
    ]);
    expect(amountOf(ONE)).toBe('70');
    expect(linesOf(ONE)).toHaveLength(2);
    expect(amountOf(OWN)).toBe('30');
    expect(tenantsTotal()).toBe('245');
  });

  it('a bill recorded without charge (nothing stored): the row reads what today’s read-only row reads at 0', async () => {
    await show(building(), BILLS);
    expect(amountOf(Z)).toBe('—');
    expect(amountOf(AFT)).toBe(amountOf(Z));
    expect(amountOf(NOSTART)).toBe(amountOf(Z));
    // the bill's line reads its amount and «Απλήρωτο», with «Διαγραφή»
    const [line] = linesOf(AFT);
    expect(lineText(line)).toBe(`60·${EL.Unpaid}${EL.Delete}`);
  });

  it('under it the bill’s line exactly as under any row: amount · paid state · pills · «Διαγραφή»', async () => {
    await show(building(), BILLS);
    expect(linesOf(C)).toHaveLength(1);
    expect(lineText(linesOf(C)[0])).toBe(`80·${EL.Unpaid}${EL.Delete}`);
    expect(linesOf(BEF)).toHaveLength(1);
    expect(lineText(linesOf(BEF)[0])).toBe(
      `50·${EL.Unpaid}${EL.PDF}${EL.Delete}`
    );
    expect(
      linesOf(BEF)[0].querySelector('[data-cy=billSourcePill]')
    ).not.toBeNull();
    expect(lineText(linesOf(ONE)[0])).toBe(
      `70·${EL['Charge settled']}${EL.Delete}`
    );
    // the same markup as the line under a row of today
    const shape = (li) =>
      li.outerHTML
        .replace(/>[^<]*</g, '><')
        .replace(/data-cy="billSourcePill"[^>]*>/, '');
    expect(shape(linesOf(AFT)[0])).toBe(shape(linesOf(C)[0]));
  });

  it('the open-bill action of the new row’s pill is the panel’s one (no error, the dialog asked for)', async () => {
    await show(building(), BILLS);
    await click(linesOf(BEF)[0].querySelector('[data-cy=billSourcePill]'));
    expect(rowOf(BEF)).not.toBeNull();
  });
});

describe('P3 — the month’s totals count the new rows', () => {
  it('the header figure and «ΕΝΟΙΚΙΑΣΤΕΣ»', async () => {
    await show(building(), BILLS);
    // C 80 + F 20 + BEF 50 + ONE 70 + OWN 30 (AFT, NOSTART nothing stored)
    expect(tenantsTotal()).toBe('250');
    expect(headerTotal()).toBe('280');
  });

  it('without such bills, today’s totals', async () => {
    await show(building(), [bill('bC', C, 80)]);
    expect(tenantsTotal()).toBe('100');
    expect(headerTotal()).toBe('130');
  });
});

describe('P5 — the owners’ side does not change', () => {
  it('the same owner rows and owner total with or without such bills', async () => {
    await show(building(), [bill('bC', C, 80)]);
    const without = [
      rowsOf('owner'),
      host.querySelector('[data-cy=ownersMonthTotal]').textContent
    ];
    act(() => root.unmount());
    root = createRoot(host);
    client = new QueryClient();
    await show(building(), BILLS);
    expect([
      rowsOf('owner'),
      host.querySelector('[data-cy=ownersMonthTotal]').textContent
    ]).toEqual(without);
    expect(rowsOf('owner')).toEqual([O]);
  });
});

describe('P6 — the notice is gone', () => {
  it('no notice block and none of its words, in a month with such bills', async () => {
    await show(building(), BILLS);
    expect(host.querySelector('[data-cy=orphanBillWarning]')).toBeNull();
    expect(host.textContent).not.toContain(NOTICE);
  });
});

// P4: the requests of a save, with such rows on screen, are those of the same typing without
// them, byte for byte. Each script runs twice: with the month's out-of-range bills and without.
describe('P4 — a save sends byte for byte what it sends without the new rows', () => {
  const runTwice = async (script) => {
    const calls = [];
    for (const bills of [BILLS, [bill('bC', C, 80)]]) {
      act(() => root.unmount());
      root = createRoot(host);
      client = new QueryClient();
      mockSave.mockReset().mockResolvedValue({});
      await show(building(), bills);
      await script();
      calls.push(JSON.stringify(mockSave.mock.calls));
    }
    expect(calls[0]).toBe(calls[1]);
    for (const id of NEW_ROWS) expect(calls[0]).not.toContain(`"${id}"`);
    return JSON.parse(calls[0]);
  };

  it('another row’s box typed, a third row’s icon pressed', async () => {
    const calls = await runTwice(async () => {
      await type(boxOf(C), '90');
      await press(O);
    });
    expect(calls).toHaveLength(1);
    expect(calls[0][1].expenses.map((e) => e.expenseId)).toEqual([C, O]);
  });

  it('a row pressed untouched', async () => {
    await runTwice(() => press(C));
  });

  it('the owners’ row pressed, untouched and typed', async () => {
    await runTwice(async () => {
      await press(O, 'owner');
      await type(boxOf(O, 'owner'), '40');
      await press(O, 'owner');
    });
  });

  it('typed and typed back to the first figure', async () => {
    await runTwice(async () => {
      await type(boxOf(C), '90');
      await type(boxOf(C), '80');
      await press(O);
    });
  });

  it('a second press before the answer; typed again while the request is on its way', async () => {
    await runTwice(async () => {
      let answer;
      mockSave.mockImplementationOnce(
        () => new Promise((resolve) => (answer = resolve))
      );
      await type(boxOf(C), '90');
      await press(C);
      await press(C);
      await type(boxOf(C), '95');
      await act(async () => answer({}));
      await settle();
      await press(O);
    });
  });

  it('a refused (422) and a failed request: the next press sends every typed figure again', async () => {
    await runTwice(async () => {
      mockSave
        .mockRejectedValueOnce({ response: { status: 422, data: {} } })
        .mockRejectedValueOnce(new Error('network'));
      await type(boxOf(C), '90');
      await press(O);
      await press(O);
      await press(O);
    });
  });

  it('the page read again in between', async () => {
    await runTwice(async () => {
      await type(boxOf(C), '90');
      await show(building({ v: 2 }));
      await press(O);
    });
  });
});

describe('P7 — «Διαγραφή» from the new row', () => {
  const remove = async (line) => {
    await click(line.querySelector('[data-cy=billDelete]'));
    await click(host.querySelector('[data-cy=billDeleteConfirm]'));
  };

  it('a charged bill: deleted through the api; the building fetched again, the row is gone and the totals follow', async () => {
    await show(building(), BILLS);
    const fetched = mockFetchBills.mock.calls.length;
    mockBills = BILLS.filter((b) => b._id !== 'bBef');
    await remove(linesOf(BEF)[0]);
    expect(mockDelete).toHaveBeenCalledWith('bBef');
    // the panel asked for the bills again (its query invalidated)
    expect(mockFetchBills.mock.calls.length).toBeGreaterThan(fetched);
    await show(building({ stored: STORED.filter(([id]) => id !== BEF), v: 2 }));
    expect(rowOf(BEF)).toBeNull();
    expect(rowsOf()).toEqual([...TODAY_ROWS, ONE, AFT, NOSTART, OWN]);
    expect(tenantsTotal()).toBe('200');
  });

  it('a bill recorded without charge: the bill and the row go', async () => {
    await show(building(), BILLS);
    mockBills = BILLS.filter((b) => b._id !== 'bAft');
    await remove(linesOf(AFT)[0]);
    expect(mockDelete).toHaveBeenCalledWith('bAft');
    await show(building({ v: 2 }));
    expect(rowOf(AFT)).toBeNull();
    expect(tenantsTotal()).toBe('250');
  });

  it('what a closed rent kept after the delete is said under the row, as under any row', async () => {
    mockDelete.mockResolvedValueOnce({
      keptOnRents: [
        {
          tenantId: 't1',
          propertyId: 'p1',
          tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
          term: TERM,
          amount: 20,
          closed: true
        }
      ]
    });
    await show(building(), BILLS);
    mockBills = BILLS.filter((b) => b._id !== 'bBef');
    await remove(linesOf(BEF)[0]);
    await show(building({ stored: STORED.filter(([id]) => id !== BEF), v: 2 }));
    expect(rowOf(BEF)).not.toBeNull();
    expect(linesOf(BEF)).toHaveLength(0);
    const block = rowOf(BEF).closest('[data-cy=expenseRowBlock]');
    expect(block.querySelectorAll('[data-cy=keptOnRent]')).toHaveLength(1);
    expect(block.textContent).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
  });

  it('a refused delete: the bill and the row stay, the reason under the line', async () => {
    mockDelete.mockRejectedValueOnce({
      response: { status: 409, data: { message: 'ΔΟΚΙΜΗ άρνηση', el: true } }
    });
    await show(building(), BILLS);
    await remove(linesOf(ONE)[0]);
    expect(rowOf(ONE)).not.toBeNull();
    expect(linesOf(ONE)).toHaveLength(1);
    expect(host.querySelector('[data-cy=billDeleteError]')).not.toBeNull();
  });
});

// REPAIR R1 (review of 26/12/2026): what a delete said a closed rent kept stays under its
// expense's row, one note per deleted bill of the month, until the page is reloaded: a
// second delete adds its own and never removes another's, for every row.
describe('R1 — every note of what a closed rent kept stays until the page is reloaded', () => {
  const remove = async (line) => {
    await click(line.querySelector('[data-cy=billDelete]'));
    await click(host.querySelector('[data-cy=billDeleteConfirm]'));
  };
  const kept = (tenantName, amount) => ({
    keptOnRents: [
      {
        tenantId: tenantName,
        propertyId: 'p1',
        tenantName,
        term: TERM,
        amount,
        closed: true
      }
    ]
  });
  const notesOf = (id) =>
    [
      ...rowOf(id)
        .closest('[data-cy=expenseRowBlock]')
        .querySelectorAll('[data-cy=keptOnRent]')
    ].map((n) => n.textContent);
  // the server's answer to each delete, then the building as it reads after it
  let version = 1;
  const deleteThen = async (id, billId, answer, left) => {
    mockDelete.mockResolvedValueOnce(answer);
    mockBills = mockBills.filter((b) => b._id !== billId);
    await remove(linesOf(id)[0]);
    version += 1;
    await show(building({ stored: left, v: version }));
  };

  it('a bill-only row: a second delete of ANOTHER expense’s bill leaves the first note and its row', async () => {
    await show(building(), BILLS);
    await deleteThen(
      BEF,
      'bBef',
      kept('ΔΟΚΙΜΗ ΑΛΦΑ', 20),
      STORED.filter(([id]) => id !== BEF)
    );
    expect(notesOf(BEF)).toHaveLength(1);
    await deleteThen(
      AFT,
      'bAft',
      { keptOnRents: [] },
      STORED.filter(([id]) => id !== BEF)
    );
    expect(rowOf(AFT)).toBeNull();
    expect(rowOf(BEF)).not.toBeNull();
    expect(linesOf(BEF)).toHaveLength(0);
    expect(notesOf(BEF)).toHaveLength(1);
    expect(notesOf(BEF)[0]).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
  });

  it('a bill-only row: two deletes of the SAME expense-month: both notes’ lines stay, in the order deleted', async () => {
    await show(building(), [
      ...BILLS,
      bill('bBef2', BEF, 30, { createdDate: '2026-01-09T10:00:00Z' })
    ]);
    await deleteThen(BEF, 'bBef', kept('ΔΟΚΙΜΗ ΑΛΦΑ', 20), STORED);
    await deleteThen(
      BEF,
      'bBef2',
      kept('ΔΟΚΙΜΗ ΒΗΤΑ', 12),
      STORED.filter(([id]) => id !== BEF)
    );
    expect(linesOf(BEF)).toHaveLength(0);
    const notes = notesOf(BEF);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
    expect(notes[1]).toContain('ΔΟΚΙΜΗ ΒΗΤΑ');
  });

  it('a row the list shows today: a second delete, of another expense or of its own, leaves the first note', async () => {
    await show(building(), [
      ...BILLS,
      bill('bC2', C, 10, { createdDate: '2026-01-09T10:00:00Z' })
    ]);
    await deleteThen(C, 'bC', kept('ΔΟΚΙΜΗ ΑΛΦΑ', 32), STORED);
    expect(notesOf(C)).toHaveLength(1);
    await deleteThen(ONE, 'bOne', { keptOnRents: [] }, STORED);
    expect(notesOf(C)).toHaveLength(1);
    await deleteThen(C, 'bC2', kept('ΔΟΚΙΜΗ ΒΗΤΑ', 4), STORED);
    expect(rowOf(C).querySelector('input')).not.toBeNull();
    const notes = notesOf(C);
    expect(notes).toHaveLength(2);
    expect(notes[0]).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
    expect(notes[1]).toContain('ΔΟΚΙΜΗ ΒΗΤΑ');
  });

  it('another month chosen and back, then a second delete (the review’s flow): the first note and its row stay; the other month shows none', async () => {
    await show(building(), BILLS);
    await deleteThen(
      BEF,
      'bBef',
      kept('ΔΟΚΙΜΗ ΑΛΦΑ', 20),
      STORED.filter(([id]) => id !== BEF)
    );
    expect(notesOf(BEF)).toHaveLength(1);
    if (!host.querySelector(`[data-cy="expenseMonth-${PREV}"]`)) {
      await click(host.querySelector(`button[aria-label="${EL.Previous}"]`));
    }
    await click(host.querySelector(`[data-cy="expenseMonth-${PREV}"]`));
    expect(host.querySelectorAll('[data-cy=keptOnRent]')).toHaveLength(0);
    if (!host.querySelector(`[data-cy="expenseMonth-${TERM}"]`)) {
      await click(host.querySelector(`button[aria-label="${EL.Next}"]`));
    }
    await click(host.querySelector(`[data-cy="expenseMonth-${TERM}"]`));
    expect(notesOf(BEF)).toHaveLength(1);
    await deleteThen(
      AFT,
      'bAft',
      { keptOnRents: [] },
      STORED.filter(([id]) => id !== BEF)
    );
    expect(rowOf(BEF)).not.toBeNull();
    expect(notesOf(BEF)).toHaveLength(1);
  });
});

describe('must-hold 6 — break it before a reviewer does', () => {
  const only = async (bills, b = building()) => {
    await show(b, bills);
    return panelHtml();
  };
  const fresh = () => {
    act(() => root.unmount());
    root = createRoot(host);
    client = new QueryClient();
  };

  it('two bills on one such expense-month: one row, two lines, the amount their stored figure', async () => {
    await show(
      building({ stored: [...STORED.filter(([id]) => id !== BEF), [BEF, 80]] }),
      [
        ...BILLS,
        bill('bBef2', BEF, 30, { createdDate: '2026-01-09T10:00:00Z' })
      ]
    );
    expect(rowsOf().filter((id) => id === BEF)).toHaveLength(1);
    expect(amountOf(BEF)).toBe('80');
    expect(linesOf(BEF).map(lineText)).toEqual([
      `50·${EL.Unpaid}${EL.PDF}${EL.Delete}`,
      `30·${EL.Unpaid}${EL.Delete}`
    ]);
  });

  it('a bill whose expense no longer exists: no row, the panel as without it', async () => {
    const base = await only([bill('bC', C, 80)]);
    fresh();
    expect(await only([bill('bC', C, 80), bill('bGone', 'eGone', 40)])).toBe(
      base
    );
  });

  it.each([
    ['month null', { term: null }],
    ['month absent', { term: undefined }],
    ['month empty', { term: '' }],
    ['month 0', { term: 0 }],
    ['month another, as text', { term: String(PREV) }],
    ['expense id null', { expenseId: null }],
    ['expense id absent', { expenseId: undefined }],
    ['expense id empty', { expenseId: '' }],
    ['expense id 0', { expenseId: 0 }]
  ])(
    'a bill with its %s: no row, the panel as without it',
    async (_, shape) => {
      const base = await only([bill('bC', C, 80)]);
      fresh();
      const odd = { ...bill('bOdd', BEF, 40), ...shape };
      for (const k of Object.keys(shape))
        if (shape[k] === undefined) delete odd[k];
      expect(await only([bill('bC', C, 80), odd])).toBe(base);
    }
  );

  it('a bill whose month is this month as text: listed, as any row lists such a bill', async () => {
    await show(building(), [
      bill('bC', C, 80, { term: String(TERM) }),
      bill('bBef', BEF, 50, { term: String(TERM) })
    ]);
    expect(linesOf(C)).toHaveLength(1);
    expect(linesOf(BEF)).toHaveLength(1);
  });

  it('the bill’s figures stored raw: amount null, status absent', async () => {
    await show(building(), [bill('bBef', BEF, null, { status: undefined })]);
    expect(lineText(linesOf(BEF)[0])).toBe(`—·${EL.Unpaid}${EL.Delete}`);
  });

  it.each([
    ['null', null],
    ['empty', ''],
    ['0', 0]
  ])(
    'an expense whose start month is %s holds a bill: no start month, a new row',
    async (_, startTerm) => {
      const expenses = EXPENSES.map((e) =>
        e._id === BEF ? { ...e, startTerm } : e
      );
      await show(building({ expenses }), BILLS);
      expect(rowsOf()).toEqual([...TODAY_ROWS, ...NEW_ROWS]);
      expect(rowOf(BEF).querySelector('input')).toBeNull();
    }
  );

  it('an expense whose start month is text of a month in force: today’s row, not a second one', async () => {
    const expenses = EXPENSES.map((e) =>
      e._id === BEF ? { ...e, startTerm: '2020010100' } : e
    );
    await show(building({ expenses }), BILLS);
    expect(rowsOf().filter((id) => id === BEF)).toHaveLength(1);
    expect(rowOf(BEF).querySelector('input')).not.toBeNull();
  });

  it('the stored figure as text, and a legacy row without inputAmount', async () => {
    const rowShape = (expenseId, figure) => ({
      term: TERM,
      expenseId,
      amount: figure / 3,
      ...(expenseId === BEF ? { inputAmount: String(figure) } : {}),
      ...(expenseId === ONE ? { inputAmount: null } : {})
    });
    await show(building({ rowShape }), BILLS);
    expect(amountOf(BEF)).toBe('50');
    expect(Number(amountOf(ONE))).toBeCloseTo(70, 6);
    expect(Number(tenantsTotal())).toBeCloseTo(250, 6);
  });

  it('an expense that IS shown and holds a bill: one row, not two', async () => {
    await show(building(), BILLS);
    expect(rowsOf().filter((id) => id === C)).toHaveLength(1);
    expect(rowOf(C).querySelector('input')).not.toBeNull();
  });

  it('the same expense in force in the next month: there the row is the normal one', async () => {
    // LATER starts this month; its bill is of last month.
    const LATER = 'eLater';
    const expenses = [
      ...EXPENSES,
      variable(LATER, 'ΔΟΚΙΜΗ Ρεύμα από τώρα', { startTerm: TERM })
    ];
    await show(building({ expenses }), [
      bill('bLater', LATER, 45, { term: PREV })
    ]);
    expect(rowOf(LATER).querySelector('input')).not.toBeNull();
    expect(linesOf(LATER)).toHaveLength(0);
    // to last month (its year first, in January)
    if (!host.querySelector(`[data-cy="expenseMonth-${PREV}"]`)) {
      await click(host.querySelector(`button[aria-label="${EL.Previous}"]`));
    }
    await click(host.querySelector(`[data-cy="expenseMonth-${PREV}"]`));
    expect(rowOf(LATER).querySelector('input')).toBeNull();
    expect(linesOf(LATER)).toHaveLength(1);
  });

  it('bills of OTHER months change nothing in this one; a month without such a bill looks as without bills', async () => {
    const base = await only([]);
    fresh();
    expect(
      await only(
        BILLS.filter((b) => b.expenseId !== C).map((b) => ({
          ...b,
          term: PREV
        }))
      )
    ).toBe(base);
  });

  it.each([0, 1, 12])('%i such rows', async (n) => {
    const extra = Array.from({ length: n }, (_, i) =>
      variable(`eX${i}`, `ΔΟΚΙΜΗ Ρεύμα ${i}`, { startTerm: NEXT })
    );
    const expenses = [
      ...EXPENSES.filter((e) => TODAY_ROWS.includes(e._id)),
      ...extra
    ];
    const stored = [[C, 80], ...extra.map((e) => [e._id, 10])];
    await show(building({ expenses, stored }), [
      bill('bC', C, 80),
      ...extra.map((e, i) => bill(`bX${i}`, e._id, 10))
    ]);
    expect(rowsOf()).toEqual([...TODAY_ROWS, ...extra.map((e) => e._id)]);
    expect(host.querySelectorAll('[data-cy=expenseRowBill]')).toHaveLength(
      n + 1
    );
    expect(tenantsTotal()).toBe(String(100 + 10 * n));
  });

  it('a month whose only rows are such rows: the rows are listed, not «no expenses»', async () => {
    const expenses = EXPENSES.filter((e) => e._id === BEF);
    await show(building({ expenses, stored: [[BEF, 50]], owner: null }), [
      bill('bBef', BEF, 50)
    ]);
    expect(rowsOf()).toEqual([BEF]);
    expect(host.textContent).not.toContain(EL['No expenses for this period']);
    expect(tenantsTotal()).toBe('50');
  });
});
