/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import BillImportDialog from '../components/buildings/BillImportDialog';
import { chargeableOf } from '../utils/billExpensePrefill';
import { createRoot } from 'react-dom/client';
import { InboxCard } from '../components/InboxBell';
import React from 'react';

// BILLAMOUNT (order of 25/12/2026, the owner's decision D2): on the import window's card a
// bill that carries a previous balance keeps it APART when «Ποσό» is corrected — the tenants
// pay the typed amount minus the part the read kept apart, and the note stays with that
// figure (R1); a total not above the previous balance is refused (R2); a card with no
// previous balance is as before (R3); an emptied «Ποσό» shows the amount read again (R4);
// «Δημιουργία νέας δαπάνης» can be chosen again after its form was cancelled, in the window
// and in the bell (R5). In Greek, through the real el strings. Synthetic data only: a bill
// of 250,00 of which 200,00 from an earlier period, this period 50,00.

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => {
    // eslint-disable-next-line global-require
    const strings = require('../../locales/el/common.json');
    return {
      lang: 'el',
      t: (key, values = {}) =>
        (strings[key] || key).replace(
          /\{\{(\w+)\}\}/g,
          (m, name) => values[name] ?? m
        )
    };
  }
}));
jest.mock('next/router', () => ({
  __esModule: true,
  useRouter: () => ({ query: { organization: 'tb-org' }, push() {} })
}));
const mockConfirmBills = jest.fn();
const mockParse = jest.fn();
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  parseBillPdfs: (...a) => mockParse(...a),
  // eslint-disable-next-line no-use-before-define
  fetchBuildings: () => Promise.resolve(mockBuildings),
  confirmBills: (...a) => mockConfirmBills(...a),
  attachBillSource: () => Promise.resolve(),
  confirmInboxItem: () => Promise.resolve({})
}));
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  setOrganizationId: () => {}
}));
const mockMoney = (value) =>
  value === undefined || value === null || Number.isNaN(Number(value))
    ? '—'
    : `${Number(value).toFixed(2).replace('.', ',')} €`;
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) => mockMoney(value)
}));
jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => (value) => mockMoney(value)
}));
const mockToast = { error: jest.fn(), success: jest.fn(), warning: jest.fn() };
jest.mock('sonner', () => ({
  toast: {
    error: (...a) => mockToast.error(...a),
    success: (...a) => mockToast.success(...a),
    warning: (...a) => mockToast.warning(...a)
  }
}));
// the window without its frame: its content and its buttons
jest.mock('../components/ResponsiveDialog', () => ({
  __esModule: true,
  default: ({ open, renderContent, renderFooter }) =>
    open ? (
      <div>
        {renderContent()}
        {renderFooter()}
      </div>
    ) : null
}));
jest.mock('../components/ui/file-drop-zone', () => ({
  __esModule: true,
  default: ({ onFilesChange }) => (
    <button
      type="button"
      data-cy="pickFile"
      onClick={() => onFilesChange([new File(['x'], 'tb-bill.pdf')])}
    />
  )
}));
// the expense form: open or not, «Ακύρωση» closes it without creating anything
jest.mock('../components/buildings/ExpenseFormDialog', () => ({
  ExpenseFormDialog: ({ open, setOpen }) =>
    open ? (
      <div data-cy="expenseForm">
        <button
          type="button"
          data-cy="expenseFormCancel"
          onClick={() => setOpen(false)}
        />
      </div>
    ) : null
}));
// The select as Radix's is (@radix-ui/react-select 2.1.2, useControllableState): given
// `undefined` it is uncontrolled and keeps what was chosen; it calls onValueChange only for a
// value other than the one it holds. [data-select] carries what it SHOWS ('' = placeholder).
jest.mock('../components/ui/select', () => {
  // eslint-disable-next-line global-require
  const R = require('react');
  const h = R.createElement;
  const Ctx = R.createContext({});
  const Select = ({ value, onValueChange, children }) => {
    const [own, setOwn] = R.useState(undefined);
    const shown = value !== undefined ? value : own;
    const choose = (v) => {
      if (v === shown) return;
      if (value === undefined) setOwn(v);
      onValueChange?.(v);
    };
    return h(
      Ctx.Provider,
      { value: { shown, choose } },
      h('div', { 'data-select': shown ?? '' }, children)
    );
  };
  return {
    Select,
    SelectTrigger: ({ children }) => h('div', null, children),
    SelectValue: ({ placeholder }) => {
      const { shown } = R.useContext(Ctx);
      return h('span', null, shown ? '' : placeholder || '');
    },
    SelectContent: ({ children }) => h('div', null, children),
    SelectItem: ({ value, children }) => {
      const { choose } = R.useContext(Ctx);
      return h(
        'button',
        {
          type: 'button',
          'data-select-item': value,
          onClick: () => choose(value)
        },
        children
      );
    }
  };
});

const DEC = 2026120100;
const mockBuildings = [
  {
    _id: 'b1',
    name: 'TB-ΟΔΟΣ ΓΑΜΑ 7',
    units: [],
    expenses: [
      {
        _id: 'e1',
        name: 'TB-Νερό κοινόχρηστο',
        allocationMethod: 'general_thousandths'
      },
      {
        _id: 'e2',
        name: 'TB-Ρεύμα κοινόχρηστων',
        allocationMethod: 'general_thousandths'
      }
    ]
  }
];
const MATCH = {
  buildingId: 'b1',
  buildingName: 'TB-ΟΔΟΣ ΓΑΜΑ 7',
  expenseId: 'e1',
  expenseName: 'TB-Νερό κοινόχρηστο'
};
// What the read gives: 250,00 to pay, of which 200,00 from an earlier period, this period 50,00.
const PRIOR = {
  provider: 'eydap',
  billingId: 'TB9990001',
  totalAmount: 250,
  chargeableAmount: 50,
  priorBalance: 200,
  periodStart: '2026-09-01T00:00:00.000Z',
  periodEnd: '2026-11-30T00:00:00.000Z',
  proposedTerm: DEC
};
// No previous balance; the read took the tenants' part from the itemised lines (80 of 100).
const ITEMISED = {
  ...PRIOR,
  totalAmount: 100,
  chargeableAmount: 80,
  priorBalance: 0,
  warnings: ['subtotal-derived-from-breakdown']
};
// No previous balance and nothing apart: a ΔΕΗ bill.
const PLAIN = {
  provider: 'deh',
  billingId: '9 99977003-016',
  totalAmount: 100,
  periodStart: '2026-11-04T00:00:00.000Z',
  periodEnd: '2026-12-03T00:00:00.000Z',
  proposedTerm: DEC
};
const NOTE = (arrears, current) =>
  `Ο λογαριασμός περιλαμβάνει ${arrears} από προηγούμενη περίοδο. Οι ενοικιαστές χρεώνονται μόνο τα ${current} της τρέχουσας.`;

let host;
let root;
beforeEach(() => {
  mockConfirmBills.mockReset();
  mockConfirmBills.mockResolvedValue([]);
  mockParse.mockReset();
  Object.values(mockToast).forEach((f) => f.mockReset());
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const $ = (sel) => host.querySelector(sel);
const press = async (el) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};
const amountBox = () => $('input[aria-label="Ποσό"]');
const type = async (value) => {
  const box = amountBox();
  const set = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value'
  ).set;
  await act(async () => {
    box.focus();
    set.call(box, value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const leave = async () => {
  await act(async () => {
    amountBox().blur();
  });
};

/** The window, its files read: one card per result. */
async function openWindow(results) {
  mockParse.mockResolvedValue(results);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <BillImportDialog open setOpen={() => {}} building={mockBuildings[0]} />
      </QueryClientProvider>
    );
  });
  await press($('[data-cy="pickFile"]'));
  await press($('[data-cy="parseBills"]'));
}
const matched = (parsed) => ({
  success: true,
  filename: 'tb-bill.pdf',
  match: MATCH,
  identityKey: 'tb-key',
  parsed
});
const note = () =>
  [...host.querySelectorAll('[data-cy="billImportCard"] span')]
    .map((n) => n.textContent.trim())
    .find((s) => s.startsWith('Ο λογαριασμός περιλαμβάνει')) || null;
/** Confirm, and the one bill the window sent (null: nothing sent). */
const confirm = async () => {
  await press($('[data-cy="confirmBills"]'));
  return mockConfirmBills.mock.calls.length
    ? mockConfirmBills.mock.calls[0][0][0]
    : null;
};
/** The request the window sends for `parsed` with «Ποσό» typed (undefined: untouched). */
async function sent(parsed, typed) {
  await openWindow([matched(parsed)]);
  if (typed !== undefined) await type(typed);
  const shownNote = note();
  const bill = await confirm();
  act(() => root.render(null));
  mockConfirmBills.mockClear();
  return { bill, note: shownNote };
}

describe('chargeableOf — what the tenants are charged of a card, and what the note says', () => {
  it.each([
    // typed            chargeableAmount  note    refused
    ['untouched', undefined, 50, 50, false],
    ['the read amount typed back', '250,00', 50, 50, false],
    ['the read amount typed «250»', '250', 50, 50, false],
    ['emptied (as read)', '', 50, 50, false],
    ['one cent more', '250,01', 50.01, 50.01, false],
    ['one cent less', '249,99', 49.99, 49.99, false],
    ['300', '300', 100, 100, false],
    ['one cent above the previous balance', '200,01', 0.01, 0.01, false],
    ['the previous balance itself', '200,00', undefined, null, true],
    ['below the previous balance', '150', undefined, null, true],
    [
      'unreadable (the confirm refuses the amount)',
      'abc',
      undefined,
      null,
      false
    ]
  ])(
    'previous balance 200 of 250 — %s',
    (_, typed, chargeableAmount, noteFigure, refused) => {
      expect(chargeableOf(typed, PRIOR)).toEqual({
        chargeableAmount,
        note: noteFigure,
        refused
      });
    }
  );

  it('the read figures of the order’s ΕΥΔΑΠ bill: 275,88 typed → 75,88, computed in cents', () => {
    const read = {
      totalAmount: 275.87,
      chargeableAmount: 75.87,
      priorBalance: 200
    };
    expect(chargeableOf('275,88', read)).toEqual({
      chargeableAmount: 75.88,
      note: 75.88,
      refused: false
    });
  });

  it.each([
    ['untouched', undefined, 80],
    ['the read amount typed back', '100,00', 80],
    ['edited: charged whole, as before', '100,01', undefined],
    [
      'edited below the itemised part: charged whole, as before',
      '50',
      undefined
    ]
  ])(
    'no previous balance, the itemised 80 of 100 — %s',
    (_, typed, chargeableAmount) => {
      expect(chargeableOf(typed, ITEMISED)).toEqual({
        chargeableAmount,
        note: null,
        refused: false
      });
    }
  );

  it.each([
    ['untouched', undefined],
    ['edited', '110,00'],
    ['edited low', '1']
  ])(
    'no previous balance, nothing apart (ΔΕΗ) — %s: nothing apart is sent, no note',
    (_, typed) => {
      expect(chargeableOf(typed, PLAIN)).toEqual({
        chargeableAmount: undefined,
        note: null,
        refused: false
      });
    }
  );
});

describe('R1 — the window: a corrected «Ποσό» keeps the previous balance apart', () => {
  it('untouched: 250 owed, 50 charged, the note with 50,00', async () => {
    const { bill, note: said } = await sent(PRIOR);
    expect(said).toBe(NOTE('200,00 €', '50,00 €'));
    expect(bill).toMatchObject({ totalAmount: 250, chargeableAmount: 50 });
  });

  it('250,01 typed: total 250,01, the tenants 50,01, the note stays with 50,01', async () => {
    const { bill, note: said } = await sent(PRIOR, '250,01');
    expect(said).toBe(NOTE('200,00 €', '50,01 €'));
    expect(bill).toMatchObject({
      totalAmount: 250.01,
      chargeableAmount: 50.01
    });
  });

  it('300 typed: the tenants 100, the note with 100,00', async () => {
    const { bill, note: said } = await sent(PRIOR, '300');
    expect(said).toBe(NOTE('200,00 €', '100,00 €'));
    expect(bill).toMatchObject({ totalAmount: 300, chargeableAmount: 100 });
  });

  it('the read amount typed back: exactly the untouched card’s request', async () => {
    const untouched = await sent(PRIOR);
    const typedBack = await sent(PRIOR, '250,00');
    expect(typedBack.bill).toEqual(untouched.bill);
    expect(typedBack.note).toBe(untouched.note);
  });
});

describe('R2 — a total not above the previous balance is refused, nothing sent', () => {
  it.each(['200,00', '150', '200'])('«%s»', async (typed) => {
    await openWindow([matched(PRIOR)]);
    await type(typed);
    expect(await confirm()).toBeNull();
    expect(mockToast.error).toHaveBeenCalledWith(
      'Καταχωρίστε έγκυρο ποσό για tb-bill.pdf'
    );
  });

  it('200,01 is above it: sent, the tenants 0,01', async () => {
    const { bill } = await sent(PRIOR, '200,01');
    expect(bill).toMatchObject({ totalAmount: 200.01, chargeableAmount: 0.01 });
    expect(mockToast.error).not.toHaveBeenCalled();
  });
});

describe('R3 — a card with no previous balance: as before', () => {
  it('ΔΕΗ, edited: the typed amount, nothing apart, no note', async () => {
    const { bill, note: said } = await sent(PLAIN, '110,00');
    expect(said).toBeNull();
    expect(bill.totalAmount).toBe(110);
    expect(bill.chargeableAmount).toBeUndefined();
  });

  it('the itemised 80 of 100, edited: charged whole (nothing sent apart)', async () => {
    const { bill, note: said } = await sent(ITEMISED, '100,01');
    expect(said).toBeNull();
    expect(bill.totalAmount).toBe(100.01);
    expect(bill.chargeableAmount).toBeUndefined();
  });

  it('the itemised 80 of 100, untouched: 80', async () => {
    const { bill } = await sent(ITEMISED);
    expect(bill).toMatchObject({ totalAmount: 100, chargeableAmount: 80 });
  });
});

describe('R4 — an emptied «Ποσό» shows the amount read again when it loses focus', () => {
  it('emptied, left: the box shows 250,00, the note is the untouched one, the read amount is sent', async () => {
    await openWindow([matched(PRIOR)]);
    await type('');
    expect(amountBox().value).toBe('');
    await leave();
    expect(amountBox().value).toBe('250,00');
    expect(note()).toBe(NOTE('200,00 €', '50,00 €'));
    expect(await confirm()).toMatchObject({
      totalAmount: 250,
      chargeableAmount: 50
    });
  });

  it('a typed amount stays as typed when the box loses focus', async () => {
    await openWindow([matched(PLAIN)]);
    await type('110');
    await leave();
    expect(amountBox().value).toBe('110');
  });
});

describe('R5 — «Δημιουργία νέας δαπάνης» chosen again after the form was cancelled', () => {
  const expenseSelect = () =>
    [...host.querySelectorAll('[data-select]')].find((s) =>
      s.querySelector('[data-select-item="__new__"]')
    );
  const chooseNew = () =>
    press(expenseSelect().querySelector('[data-select-item="__new__"]'));
  const cancelForm = () => press($('[data-cy="expenseFormCancel"]'));

  it('the window: the select is back on its placeholder, the form opens again, the confirm as before', async () => {
    await openWindow([
      {
        success: true,
        filename: 'tb-nomatch.pdf',
        match: null,
        sharedMeterMatch: { buildingId: 'b1' },
        parsed: PLAIN
      }
    ]);
    expect(expenseSelect().getAttribute('data-select')).toBe('');
    const confirmBefore = !!$('[data-cy="confirmBills"]');
    for (const round of [1, 2, 3]) {
      await chooseNew();
      expect([round, !!$('[data-cy="expenseForm"]')]).toEqual([round, true]);
      await cancelForm();
      expect($('[data-cy="expenseForm"]')).toBeNull();
      expect(expenseSelect().getAttribute('data-select')).toBe('');
      expect(!!$('[data-cy="confirmBills"]')).toBe(confirmBefore);
    }
  });

  it('the bell: the same', async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <InboxCard
            item={{
              _id: 'a00000000000000000000003',
              kind: 'bill',
              status: 'pending',
              createdDate: new Date('2026-12-20T09:00:00Z'),
              parsed: PLAIN,
              suggestedMatch: { buildingId: 'b1', expenseId: '' },
              warnings: []
            }}
            buildings={mockBuildings}
            onGone={() => {}}
            onConfirmed={() => {}}
          />
        </QueryClientProvider>
      );
    });
    const record = () =>
      [...host.querySelectorAll('button')].find(
        (b) => b.textContent.trim() === 'Καταχώρηση'
      );
    const recordDisabled = record()?.disabled;
    for (const round of [1, 2, 3]) {
      await chooseNew();
      expect([round, !!$('[data-cy="expenseForm"]')]).toEqual([round, true]);
      await cancelForm();
      expect($('[data-cy="expenseForm"]')).toBeNull();
      expect(expenseSelect().getAttribute('data-select')).toBe('');
      expect(record()?.disabled).toBe(recordDisabled);
    }
  });
});

// MONEY-TEXT (order of 30/12/2026): the accepted card's «Ποσό» with a letter or a sign was
// sent with that character stripped out («12abc34» → a bill of 1.234,00). The confirm refuses
// it now as it refuses «-50»: nothing sent, the same toast.
describe('MONEY-TEXT — the window: «Ποσό» with a letter or a sign is refused as «-50» is', () => {
  const refusedWith = async (typed) => {
    mockToast.error.mockClear();
    await openWindow([matched(PLAIN)]);
    await type(typed);
    const bill = await confirm();
    const toasts = mockToast.error.mock.calls.map((c) => c[0]);
    act(() => root.render(null));
    mockConfirmBills.mockClear();
    return { bill, toasts };
  };
  it.each(['1o0', '12abc34', '1e2', '12,5o', '1ο0', '+50', '5€0', '€€50'])(
    '«%s»: nothing sent, «Καταχωρίστε έγκυρο ποσό για …» — as «-50»',
    async (typed) => {
      const slip = await refusedWith(typed);
      expect(slip).toEqual({
        bill: null,
        toasts: ['Καταχωρίστε έγκυρο ποσό για tb-bill.pdf']
      });
      expect(slip).toEqual(await refusedWith('-50'));
    }
  );
  it.each([
    ['12 €', 12],
    ['€ 12', 12],
    ['1 234,50', 1234.5]
  ])('«%s» is read as before → %p', async (typed, n) => {
    const { bill } = await sent(PLAIN, typed);
    expect(bill).toMatchObject({ totalAmount: n });
  });
});

// MONEY-GROUP (order of 02/01/2027): the accepted card's «Ποσό» with a broken grouping was sent
// with every dot removed («1.2.3,45» → a bill of 123,45). The confirm refuses it as «-50».
describe('MONEY-GROUP — the window: «Ποσό» with a broken grouping is refused as «-50» is', () => {
  const refusedWith = async (typed) => {
    mockToast.error.mockClear();
    await openWindow([matched(PLAIN)]);
    await type(typed);
    const bill = await confirm();
    const toasts = mockToast.error.mock.calls.map((c) => c[0]);
    act(() => root.render(null));
    mockConfirmBills.mockClear();
    return { bill, toasts };
  };
  it.each(['1.2.3,45', '12.34,56', '1.2345,6', '0.123,45', '1,2,3.45', '12,34.56'])(
    'MONEY-GROUP «%s»: nothing sent, «Καταχωρίστε έγκυρο ποσό για …» — as «-50»',
    async (typed) => {
      const slip = await refusedWith(typed);
      expect(slip).toEqual({
        bill: null,
        toasts: ['Καταχωρίστε έγκυρο ποσό για tb-bill.pdf']
      });
      expect(slip).toEqual(await refusedWith('-50'));
    }
  );
  it.each([
    ['1.234,56', 1234.56],
    ['1,234.56', 1234.56]
  ])('MONEY-GROUP «%s» is read as before → %p', async (typed, n) => {
    const { bill } = await sent(PLAIN, typed);
    expect(bill).toMatchObject({ totalAmount: n });
  });
});

// MONEY-SPACE (order of 02/01/2027): the accepted card's «Ποσό» with a space that does not group
// thousands was sent with the space thrown away («12 34» → a bill of 1.234,00). Refused as «-50».
describe('MONEY-SPACE — the window: «Ποσό» with a space that does not group is refused as «-50» is', () => {
  const refusedWith = async (typed) => {
    mockToast.error.mockClear();
    await openWindow([matched(PLAIN)]);
    await type(typed);
    const bill = await confirm();
    const toasts = mockToast.error.mock.calls.map((c) => c[0]);
    act(() => root.render(null));
    mockConfirmBills.mockClear();
    return { bill, toasts };
  };
  it.each(['12 34', '1.20 0,55', '1 2'])(
    'MONEY-SPACE bill card «%s»: nothing sent, «Καταχωρίστε έγκυρο ποσό για …» — as «-50»',
    async (typed) => {
      const slip = await refusedWith(typed);
      expect(slip).toEqual({
        bill: null,
        toasts: ['Καταχωρίστε έγκυρο ποσό για tb-bill.pdf']
      });
      expect(slip).toEqual(await refusedWith('-50'));
    }
  );
  it.each([
    ['1 234,56', 1234.56],
    ['1 200', 1200]
  ])('MONEY-SPACE bill card «%s» is read as before → %p', async (typed, n) => {
    const { bill } = await sent(PLAIN, typed);
    expect(bill).toMatchObject({ totalAmount: n });
  });
});
