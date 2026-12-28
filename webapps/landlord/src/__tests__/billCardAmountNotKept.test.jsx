/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import BillImportDialog from '../components/buildings/BillImportDialog';
import { createRoot } from 'react-dom/client';
import React from 'react';

// AMOUNT-G (D4): the card of a bill whose amount was not read says what was not read in the
// words it has («Ποσό»), never the parser's code («λείπει: totalAmount»); it names the expense the bill
// was matched to, pre-fills no amount and offers nothing to record. On the real import window,
// in Greek through the real el strings; the window's mocks are billCardDatesWarning.test.jsx's.
// Synthetic data only.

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


const mockBuildings = [
  {
    _id: 'b1',
    name: 'TB-ΟΔΟΣ ΑΛΦΑ 1',
    units: [],
    expenses: [{ _id: 'e1', name: 'ΔΟΚΙΜΗ Νερό', startTerm: 2026010100, allocationMethod: 'general_thousandths' }]
  }
];
const MATCH = { buildingId: 'b1', buildingName: 'TB-ΟΔΟΣ ΑΛΦΑ 1', expenseId: 'e1', expenseName: 'ΔΟΚΙΜΗ Νερό' };
// what the window receives for a ΕΥΔΑΠ photo whose amount was not kept (billmanager parseBills)
const WATER_NOT_KEPT = {
  filename: 'tb-bill.pdf',
  success: false,
  error: 'Ο λογαριασμός ΕΥΔΑΠ διαβάστηκε μερικώς (λείπει: totalAmount)',
  el: true,
  detectedProvider: 'eydap',
  partial: {
    provider: 'eydap',
    billingId: 'A99E90001',
    billingIdNormalized: 'A99E90001',
    periodStart: '2026-01-19T00:00:00.000Z',
    periodEnd: '2026-04-16T00:00:00.000Z',
    issueDate: '2026-05-06T00:00:00.000Z',
    paymentCode: '20269990000100020000075872026060309990001',
    alternateBillingIds: ['99900011122003'],
    missingFields: ['totalAmount']
  },
  match: MATCH,
  unitMatch: null,
  sharedMeterMatch: null
};

let host;
let root;
beforeEach(() => {
  mockParse.mockReset();
  mockConfirmBills.mockReset();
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

describe('D4 — a ΕΥΔΑΠ bill whose amount was not read, on the Greek card', () => {
  it('the card says «Ποσό», never the code «totalAmount»; names the matched expense; offers no amount to record', async () => {
    await openWindow([WATER_NOT_KEPT]);
    const text = host.textContent;
    expect(text).not.toContain('totalAmount');
    expect(text).toContain('Ο λογαριασμός ΕΥΔΑΠ διαβάστηκε μερικώς (λείπει: Ποσό)');
    expect(text).toContain('Δεν διαβάστηκαν');
    expect(text).toContain('Ο αριθμός παροχής αντιστοιχεί ήδη σε δαπάνη: ΔΟΚΙΜΗ Νερό — TB-ΟΔΟΣ ΑΛΦΑ 1');
    // nothing pre-filled: no amount on the card, no field to confirm it from
    expect(text).not.toMatch(/\d+,\d{2}\s?€/);
    expect(host.querySelector('input[type="number"], input[inputmode="decimal"]')).toBeNull();
    const confirm = $('[data-cy="confirmBills"]');
    if (confirm) {
      await press(confirm);
    }
    expect(mockConfirmBills).not.toHaveBeenCalled();
  });

  it('a code it has no word for is left as it is, and a sentence with no code is unchanged', async () => {
    await openWindow([
      { ...WATER_NOT_KEPT, error: 'Ο λογαριασμός ΕΥΔΑΠ διαβάστηκε μερικώς (λείπει: totalAmount, meterX)', partial: { ...WATER_NOT_KEPT.partial, missingFields: ['totalAmount', 'meterX'] } }
    ]);
    expect(host.textContent).toContain('(λείπει: Ποσό, meterX)');
    await act(async () => root.unmount());
    root = createRoot(host);
    await openWindow([{ ...WATER_NOT_KEPT, error: 'Δεν βρέθηκε ποσό πληρωμής', detectedProvider: 'deh' }]);
    expect(host.textContent).toContain('Δεν βρέθηκε ποσό πληρωμής');
  });
});
