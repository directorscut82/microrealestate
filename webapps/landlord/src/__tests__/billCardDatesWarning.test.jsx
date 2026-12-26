/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import BillImportDialog, {
  EXPENSE_SELECT,
  expenseOptionLabel
} from '../components/buildings/BillImportDialog';
import { createRoot } from 'react-dom/client';
import { InboxCard } from '../components/InboxBell';
import React from 'react';

// OUTOFRANGE-B1 (the owner's O1 and O3, 26/12/2026), on the real import window's card and the
// real bell card, in Greek through the real el strings:
//   W2  the card says, in the approved words, when the bill's month lies outside its
//       expense's dates (before the start, after the end, a one-off of another month), and
//       nothing else: the old ending «γι' αυτό δεν θα χρεωθεί σε κανέναν» was false;
//   W4  «Έξοδο» offers an expense that has ended, unmarked, in the building's order, on the
//       card and in the bell, and the bill is confirmed against it;
//   W3  the bell prints the message the server stored (the new sentence, or an old one
//       stored before the change, unchanged).
// Synthetic data only. The window's mocks are the ones billAmountPreviousBalance.test.jsx uses.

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
const mockConfirmInbox = jest.fn();
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  parseBillPdfs: (...a) => mockParse(...a),
  // eslint-disable-next-line no-use-before-define
  fetchBuildings: () => Promise.resolve(mockBuildings),
  confirmBills: (...a) => mockConfirmBills(...a),
  attachBillSource: () => Promise.resolve(),
  confirmInboxItem: (...a) => mockConfirmInbox(...a)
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
// The building's expenses, in the order the api lists them. «ΔΟΚΙΜΗ έως Νοέμβριο» has ended
// (its end month is before December); the others are in force or start later.
const mockBuildings = [
  {
    _id: 'b1',
    name: 'TB-ΟΔΟΣ ΑΛΦΑ 1',
    units: [],
    expenses: [
      {
        _id: 'e-live',
        name: 'ΔΟΚΙΜΗ από Σεπτέμβριο',
        startTerm: 2026090100,
        allocationMethod: 'general_thousandths'
      },
      {
        _id: 'e-before',
        name: 'ΔΟΚΙΜΗ από Ιανουάριο',
        startTerm: 2027010100,
        allocationMethod: 'general_thousandths'
      },
      {
        _id: 'e-ended',
        name: 'ΔΟΚΙΜΗ έως Νοέμβριο',
        startTerm: 2026060100,
        endTerm: 2026110100,
        allocationMethod: 'general_thousandths'
      },
      {
        _id: 'e-oneoff',
        name: 'ΔΟΚΙΜΗ μόνο Νοέμβριο',
        isRecurring: false,
        startTerm: 2026110100,
        allocationMethod: 'general_thousandths'
      },
      {
        _id: 'e-oneoff-dec',
        name: 'ΔΟΚΙΜΗ μόνο Δεκέμβριο',
        isRecurring: false,
        startTerm: 2026121500,
        allocationMethod: 'general_thousandths'
      },
      {
        _id: 'e-mid',
        name: 'ΔΟΚΙΜΗ από μέσα Δεκεμβρίου',
        startTerm: 2026121500,
        allocationMethod: 'general_thousandths'
      },
      {
        _id: 'e-nostart',
        name: 'ΔΟΚΙΜΗ χωρίς έναρξη',
        allocationMethod: 'general_thousandths'
      },
      {
        _id: 'e-null',
        name: 'ΔΟΚΙΜΗ isRecurring null',
        isRecurring: null,
        startTerm: 2026090100,
        allocationMethod: 'general_thousandths'
      },
      {
        _id: 'e-bad-end',
        name: 'ΔΟΚΙΜΗ με λάθος λήξη',
        startTerm: 2026010100,
        endTerm: 2026000100,
        allocationMethod: 'general_thousandths'
      },
      {
        _id: 'e-text',
        name: 'ΔΟΚΙΜΗ σε κείμενο',
        startTerm: '2026060100',
        endTerm: '2026110100',
        allocationMethod: 'general_thousandths'
      }
    ]
  }
];
// R6: an expense with an end month reads its months after its name
const NAMES = [
  'ΔΟΚΙΜΗ από Σεπτέμβριο',
  'ΔΟΚΙΜΗ από Ιανουάριο',
  'ΔΟΚΙΜΗ έως Νοέμβριο · 06/2026 – 11/2026',
  'ΔΟΚΙΜΗ μόνο Νοέμβριο',
  'ΔΟΚΙΜΗ μόνο Δεκέμβριο',
  'ΔΟΚΙΜΗ από μέσα Δεκεμβρίου',
  'ΔΟΚΙΜΗ χωρίς έναρξη',
  'ΔΟΚΙΜΗ isRecurring null',
  'ΔΟΚΙΜΗ με λάθος λήξη',
  'ΔΟΚΙΜΗ σε κείμενο · 06/2026 – 11/2026'
];
const expenseOf = (id) => mockBuildings[0].expenses.find((e) => e._id === id);
// A ΔΕΗ bill for December 2026 (and one for January 2027).
const PARSED = {
  provider: 'deh',
  billingId: '9 99971101-016',
  totalAmount: 50,
  periodStart: '2026-11-04T00:00:00.000Z',
  periodEnd: '2026-12-03T00:00:00.000Z',
  issueDate: '2026-12-08T00:00:00.000Z',
  proposedTerm: DEC
};

let host;
let root;
beforeEach(() => {
  mockConfirmBills.mockReset();
  mockConfirmBills.mockResolvedValue([]);
  mockConfirmInbox.mockReset();
  mockConfirmInbox.mockResolvedValue({});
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
const matchedTo = (expenseId, parsed = PARSED) => ({
  success: true,
  filename: 'tb-bill.pdf',
  match: {
    buildingId: 'b1',
    buildingName: 'TB-ΟΔΟΣ ΑΛΦΑ 1',
    expenseId,
    expenseName: expenseOf(expenseId).name
  },
  identityKey: 'tb-key',
  parsed
});
/** Every sentence of the card that speaks of an expense's dates («Η δαπάνη «…» …»). */
const datesSentences = () =>
  [...host.querySelectorAll('[data-cy="billImportCard"] span')]
    .map((n) => n.textContent.trim())
    .filter((s) => s.startsWith('Η δαπάνη «'));
const cardText = () =>
  [...host.querySelectorAll('[data-cy="billImportCard"]')]
    .map((n) => n.textContent)
    .join(' ');

describe('W2 — the card says the month lies outside the dates, in the approved words', () => {
  it.each([
    [
      'before the start',
      'e-before',
      PARSED,
      'Η δαπάνη «ΔΟΚΙΜΗ από Ιανουάριο» ξεκινά τον Ιανουάριο 2027, ενώ ο λογαριασμός αφορά τον Δεκέμβριο 2026.'
    ],
    [
      'after the end (new on the card)',
      'e-ended',
      PARSED,
      'Η δαπάνη «ΔΟΚΙΜΗ έως Νοέμβριο» έληξε τον Νοέμβριο 2026, ενώ ο λογαριασμός αφορά τον Δεκέμβριο 2026.'
    ],
    [
      'after the end, its dates stored as text',
      'e-text',
      PARSED,
      'Η δαπάνη «ΔΟΚΙΜΗ σε κείμενο» έληξε τον Νοέμβριο 2026, ενώ ο λογαριασμός αφορά τον Δεκέμβριο 2026.'
    ],
    [
      'a one-off of another month (new)',
      'e-oneoff',
      PARSED,
      'Η δαπάνη «ΔΟΚΙΜΗ μόνο Νοέμβριο» αφορά τον Νοέμβριο 2026, ενώ ο λογαριασμός αφορά τον Δεκέμβριο 2026.'
    ],
    [
      'a one-off of December, the bill for January 2027',
      'e-oneoff-dec',
      { ...PARSED, proposedTerm: 2027010100 },
      'Η δαπάνη «ΔΟΚΙΜΗ μόνο Δεκέμβριο» αφορά τον Δεκέμβριο 2026, ενώ ο λογαριασμός αφορά τον Ιανουάριο 2027.'
    ]
  ])(
    '%s: the one sentence, and no «κανέναν»',
    async (_, id, parsed, sentence) => {
      await openWindow([matchedTo(id, parsed)]);
      expect(datesSentences()).toEqual([sentence]);
      expect(cardText()).not.toContain('κανέναν');
    }
  );

  it.each([
    ['in force', 'e-live', PARSED],
    ['a start in the middle of the bill’s month (by month)', 'e-mid', PARSED],
    [
      'a one-off of the bill’s month, its start mid-month',
      'e-oneoff-dec',
      PARSED
    ],
    ['isRecurring null: not a one-off', 'e-null', PARSED],
    ['no start month: as today, not on the card', 'e-nostart', PARSED],
    [
      'the end month itself (inclusive)',
      'e-ended',
      { ...PARSED, proposedTerm: 2026110100 }
    ],
    [
      'the bill’s month unknown',
      'e-before',
      { ...PARSED, proposedTerm: undefined }
    ],
    ['R5: an end stored with month 00', 'e-bad-end', PARSED],
    ['R5: a bill month 00', 'e-before', { ...PARSED, proposedTerm: 2026000100 }]
  ])('%s: no sentence', async (_, id, parsed) => {
    await openWindow([matchedTo(id, parsed)]);
    expect(datesSentences()).toEqual([]);
  });
});

describe('W4 — «Έξοδο» offers an ended expense, unmarked, in the building’s order', () => {
  const expenseSelect = () =>
    [...host.querySelectorAll('[data-select]')].find((s) =>
      s.querySelector('[data-select-item="__new__"]')
    );
  const offered = () =>
    [...expenseSelect().querySelectorAll('[data-select-item]')]
      .filter((b) => b.getAttribute('data-select-item') !== '__new__')
      .map((b) => b.textContent.trim());

  it('the window: every expense of the building, then «Δημιουργία νέας δαπάνης»; chosen, it warns and is sent', async () => {
    await openWindow([
      {
        success: true,
        filename: 'tb-nomatch.pdf',
        match: null,
        sharedMeterMatch: { buildingId: 'b1' },
        identityKey: 'tb-key',
        parsed: PARSED
      }
    ]);
    expect(offered()).toEqual(NAMES);
    await press(expenseSelect().querySelector('[data-select-item="e-ended"]'));
    expect(datesSentences()).toEqual([
      'Η δαπάνη «ΔΟΚΙΜΗ έως Νοέμβριο» έληξε τον Νοέμβριο 2026, ενώ ο λογαριασμός αφορά τον Δεκέμβριο 2026.'
    ]);
    await press($('[data-cy="confirmBills"]'));
    expect(mockConfirmBills).toHaveBeenCalledTimes(1);
    expect(mockConfirmBills.mock.calls[0][0][0]).toMatchObject({
      buildingId: 'b1',
      expenseId: 'e-ended',
      term: DEC
    });
  });

  const bellItem = (extra = {}) => ({
    _id: 'a00000000000000000000003',
    kind: 'bill',
    status: 'pending',
    createdDate: new Date('2026-12-20T09:00:00Z'),
    parsed: PARSED,
    suggestedMatch: { buildingId: 'b1', expenseId: '' },
    warnings: [],
    ...extra
  });
  const renderBell = async (item) => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <InboxCard
            item={item}
            buildings={mockBuildings}
            onGone={() => {}}
            onConfirmed={() => {}}
          />
        </QueryClientProvider>
      );
    });
  };

  it('the bell: the same list; the ended expense chosen is the one recorded', async () => {
    await renderBell(bellItem());
    expect(offered()).toEqual(NAMES);
    await press(expenseSelect().querySelector('[data-select-item="e-ended"]'));
    const record = [...host.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Καταχώρηση'
    );
    expect(record.disabled).toBe(false);
    await press(record);
    expect(mockConfirmInbox).toHaveBeenCalledTimes(1);
    expect(mockConfirmInbox.mock.calls[0][0]).toBe('a00000000000000000000003');
    expect(mockConfirmInbox.mock.calls[0][1]).toMatchObject({
      buildingId: 'b1',
      expenseId: 'e-ended'
    });
  });

  // R4 (the repair, 26/12): the bell's card says the dates sentence for the expense chosen
  // NOW, by the window's rule and words; the dates warning stored at arrival (codes
  // `bill-term-…`) spoke of the expense suggested then and is no longer printed. Every
  // other stored warning prints as before.
  const sentences = () =>
    [...host.querySelectorAll('[data-cy="inboxItemWarnings"] > div')].map((d) =>
      d.textContent.trim()
    );
  const choose = async (id) =>
    press(expenseSelect().querySelector(`[data-select-item="${id}"]`));

  it.each([
    [
      'an expense that ended, chosen by hand',
      'e-ended',
      'Η δαπάνη «ΔΟΚΙΜΗ έως Νοέμβριο» έληξε τον Νοέμβριο 2026, ενώ ο λογαριασμός αφορά τον Δεκέμβριο 2026.'
    ],
    [
      'an expense not yet started, chosen by hand',
      'e-before',
      'Η δαπάνη «ΔΟΚΙΜΗ από Ιανουάριο» ξεκινά τον Ιανουάριο 2027, ενώ ο λογαριασμός αφορά τον Δεκέμβριο 2026.'
    ],
    [
      'a one-off of another month, chosen by hand',
      'e-oneoff',
      'Η δαπάνη «ΔΟΚΙΜΗ μόνο Νοέμβριο» αφορά τον Νοέμβριο 2026, ενώ ο λογαριασμός αφορά τον Δεκέμβριο 2026.'
    ]
  ])(
    'R4 — the bell, %s: the window’s sentence, in the bell',
    async (_, id, sentence) => {
      await renderBell(bellItem());
      expect(sentences()).toEqual([]);
      await choose(id);
      expect(sentences()).toEqual([sentence]);
      // another choice: the sentence follows it
      await choose('e-live');
      expect(sentences()).toEqual([]);
    }
  );

  it('R4 — the suggested expense: its sentence; the stored dates warning is not printed beside it', async () => {
    await renderBell(
      bellItem({
        suggestedMatch: {
          buildingId: 'b1',
          buildingName: 'TB-ΟΔΟΣ ΑΛΦΑ 1',
          expenseId: 'e-oneoff',
          expenseName: 'ΔΟΚΙΜΗ μόνο Νοέμβριο'
        },
        warnings: [
          {
            level: 'warn',
            code: 'bill-term-not-the-one-off-month',
            message: 'ΑΠΟΘΗΚΕΥΜΕΝΟ ΚΕΙΜΕΝΟ'
          }
        ]
      })
    );
    expect(sentences()).toEqual([
      'Η δαπάνη «ΔΟΚΙΜΗ μόνο Νοέμβριο» αφορά τον Νοέμβριο 2026, ενώ ο λογαριασμός αφορά τον Δεκέμβριο 2026.'
    ]);
  });

  it('R4 — a card stored before the change (the old ending): the true sentence instead; other stored warnings as before', async () => {
    const stored =
      "Η δαπάνη «ΔΟΚΙΜΗ από Ιανουάριο» ξεκινά τον Ιανουάριο 2027, ενώ ο λογαριασμός αφορά τον Δεκέμβριο 2026, γι' αυτό δεν θα χρεωθεί σε κανέναν.";
    const other = 'Ο λογαριασμός έχει άλλη προειδοποίηση.';
    await renderBell(
      bellItem({
        suggestedMatch: {
          buildingId: 'b1',
          buildingName: 'TB-ΟΔΟΣ ΑΛΦΑ 1',
          expenseId: 'e-before',
          expenseName: 'ΔΟΚΙΜΗ από Ιανουάριο'
        },
        warnings: [
          {
            level: 'warn',
            code: 'bill-term-before-expense-start',
            message: stored
          },
          { level: 'warn', code: 'expense-has-no-start-term', message: other }
        ]
      })
    );
    expect(sentences()).toEqual([
      'Η δαπάνη «ΔΟΚΙΜΗ από Ιανουάριο» ξεκινά τον Ιανουάριο 2027, ενώ ο λογαριασμός αφορά τον Δεκέμβριο 2026.',
      other
    ]);
    expect(host.textContent).not.toContain('κανέναν');
  });

  it('R4 — a stored dates warning for an expense whose dates hold the month: nothing', async () => {
    await renderBell(
      bellItem({
        suggestedMatch: {
          buildingId: 'b1',
          buildingName: 'TB-ΟΔΟΣ ΑΛΦΑ 1',
          expenseId: 'e-live',
          expenseName: 'ΔΟΚΙΜΗ από Σεπτέμβριο'
        },
        warnings: [
          {
            level: 'warn',
            code: 'bill-term-after-expense-end',
            message: 'ΑΠΟΘΗΚΕΥΜΕΝΟ'
          }
        ]
      })
    );
    expect($('[data-cy="inboxItemWarnings"]')).toBeNull();
  });
});

describe('R6 — the line of an expense in «Έξοδο»: its months when it has an end month', () => {
  it.each([
    ['no end month: the name only', { startTerm: 2026090100 }, 'ΔΟΚΙΜΗ'],
    [
      'an end month: its first and last month',
      { startTerm: 2026090100, endTerm: 2026110100 },
      'ΔΟΚΙΜΗ · 09/2026 – 11/2026'
    ],
    [
      'an end in the current month too',
      { startTerm: 2026010100, endTerm: 2026120100 },
      'ΔΟΚΙΜΗ · 01/2026 – 12/2026'
    ],
    [
      'a day inside the months',
      { startTerm: 2026091500, endTerm: 2026113000 },
      'ΔΟΚΙΜΗ · 09/2026 – 11/2026'
    ],
    [
      'the terms as text',
      { startTerm: '2026090100', endTerm: '2026110100' },
      'ΔΟΚΙΜΗ · 09/2026 – 11/2026'
    ],
    [
      'no start month stored: «– » and the last month',
      { endTerm: 2026110100 },
      'ΔΟΚΙΜΗ · – 11/2026'
    ],
    [
      'a start that is no month (R5): as no start',
      { startTerm: 2026000100, endTerm: 2026110100 },
      'ΔΟΚΙΜΗ · – 11/2026'
    ],
    [
      'an end that is no month (R5): the name only',
      { startTerm: 2026090100, endTerm: 2026130100 },
      'ΔΟΚΙΜΗ'
    ],
    ['an end of null', { startTerm: 2026090100, endTerm: null }, 'ΔΟΚΙΜΗ'],
    ['an end of 0', { startTerm: 2026090100, endTerm: 0 }, 'ΔΟΚΙΜΗ'],
    ["an end of ''", { startTerm: 2026090100, endTerm: '' }, 'ΔΟΚΙΜΗ'],
    [
      'a one-off that ended',
      { isRecurring: false, startTerm: 2026110100, endTerm: 2026110100 },
      'ΔΟΚΙΜΗ · 11/2026 – 11/2026'
    ],
    [
      'an end before its start, as stored',
      { startTerm: 2026080100, endTerm: 2026060100 },
      'ΔΟΚΙΜΗ · 08/2026 – 06/2026'
    ]
  ])('%s', (_, dates, line) => {
    expect(expenseOptionLabel({ name: 'ΔΟΚΙΜΗ', ...dates })).toBe(line);
  });

  // a retired expense and its same-name successor: two lines that differ, in both menus
  const twins = [
    {
      _id: 'b9',
      name: 'TB-ΟΔΟΣ ΓΑΜΑ 9',
      units: [],
      expenses: [
        {
          _id: 'old',
          name: 'ΔΟΚΙΜΗ Ρεύμα',
          startTerm: 2026090100,
          endTerm: 2026110100
        },
        { _id: 'new', name: 'ΔΟΚΙΜΗ Ρεύμα', startTerm: 2026120100 }
      ]
    }
  ];
  const lines = () =>
    [...host.querySelectorAll('[data-select-item]')]
      .filter((b) =>
        ['old', 'new'].includes(b.getAttribute('data-select-item'))
      )
      .map((b) => b.textContent.trim());

  it('the bell: «ΔΟΚΙΜΗ Ρεύμα · 09/2026 – 11/2026» and «ΔΟΚΙΜΗ Ρεύμα»', async () => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <InboxCard
            item={{
              _id: 'a00000000000000000000009',
              kind: 'bill',
              status: 'pending',
              createdDate: new Date('2026-12-20T09:00:00Z'),
              parsed: PARSED,
              suggestedMatch: { buildingId: 'b9', expenseId: '' },
              warnings: []
            }}
            buildings={twins}
            onGone={() => {}}
            onConfirmed={() => {}}
          />
        </QueryClientProvider>
      );
    });
    expect(lines()).toEqual([
      'ΔΟΚΙΜΗ Ρεύμα · 09/2026 – 11/2026',
      'ΔΟΚΙΜΗ Ρεύμα'
    ]);
  });
});

describe('R7 — a long line of «Έξοδο» wraps, and the closed box shows the whole label', () => {
  // (jsdom draws no layout: the pictures at 390 are the proof that it fits; this pins that
  // both selects take the classes, and what the classes say)
  // eslint-disable-next-line global-require
  const fs = require('fs');
  // eslint-disable-next-line global-require
  const path = require('path');
  const code = (rel) =>
    fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');

  it('the classes: the box grows to two lines, the menu stays inside the screen, a line wraps', () => {
    expect(EXPENSE_SELECT.trigger).toContain('h-auto');
    expect(EXPENSE_SELECT.trigger).toContain('[&>span]:line-clamp-none');
    // one line: today's 40px (min-h-10 over a 24px line and py-1.5 with its border)
    expect(EXPENSE_SELECT.trigger).toContain('min-h-10');
    expect(EXPENSE_SELECT.trigger).toContain('py-1.5');
    expect(EXPENSE_SELECT.content).toContain(
      'max-w-[var(--radix-select-content-available-width)]'
    );
    expect(EXPENSE_SELECT.item).toContain('whitespace-normal');
  });

  it.each([
    [
      'the window',
      'components/buildings/BillImportDialog.js',
      'className={EXPENSE_SELECT.trigger}'
    ],
    [
      'the bell',
      'components/InboxBell.js',
      'className={`flex-1 ${EXPENSE_SELECT.trigger}`}'
    ]
  ])(
    '%s passes them to its «Έξοδο» select (trigger, menu, every line)',
    (_, file, trigger) => {
      const src = code(file);
      expect(src).toContain(trigger);
      expect(src).toContain(
        '<SelectContent className={EXPENSE_SELECT.content}>'
      );
      expect(src).toMatch(
        /value=\{String\(e\._id\)\}\s*className=\{EXPENSE_SELECT\.item\}\s*>\s*\{expenseOptionLabel\(e\)\}/
      );
      if (file.includes('InboxBell')) {
        // the bell's building and expense selects one a line: half the card cut the label
        expect(src).toMatch(
          /<div className="grid gap-2">\s*<Select\s*\/\/ Show the resolved building/
        );
      }
    }
  );
});
