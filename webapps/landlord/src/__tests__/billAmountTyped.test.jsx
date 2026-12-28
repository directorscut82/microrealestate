/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import BillImportDialog from '../components/buildings/BillImportDialog';
import { createRoot } from 'react-dom/client';
import { InboxCard } from '../components/InboxBell';
import React from 'react';

// AMOUNT-G-2 (the owner's choice of 28/12/2026, proposal α): a photographed bill whose amount was
// not kept is finished on its card: in the upload window AND on the bell, the card of a bill to
// record, its «Ποσό» EMPTY and REQUIRED (nothing pre-filled), read by the monthly panel's rule; for
// ΕΥΔΑΠ a second required box «Προηγούμενες οφειλές» (0 when none), the tenants charged the amount
// less it, its note when it is above 0; the record action shown and unavailable until every such
// card holds a valid amount. On the real import window and the real bell card, in Greek through the
// real el strings; the window's mocks are billCardAmountNotKept.test.jsx's. Synthetic data only.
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
    expenses: [
      { _id: 'e1', name: 'ΔΟΚΙΜΗ Νερό', startTerm: 2026010100, allocationMethod: 'general_thousandths' },
      { _id: 'e2', name: 'ΔΟΚΙΜΗ Ρεύμα', startTerm: 2026010100, allocationMethod: 'general_thousandths' }
    ]
  }
];
const WATER_MATCH = { buildingId: 'b1', buildingName: 'TB-ΟΔΟΣ ΑΛΦΑ 1', expenseId: 'e1', expenseName: 'ΔΟΚΙΜΗ Νερό' };
const POWER_MATCH = { buildingId: 'b1', buildingName: 'TB-ΟΔΟΣ ΑΛΦΑ 1', expenseId: 'e2', expenseName: 'ΔΟΚΙΜΗ Ρεύμα' };
// the recognised text of the photo: the unconfirmed figure is in it, and it is never taken
const OCR_TEXT = 'ΔΕΗ Α.Ε.\nΣυνολικό ποσό πληρωμής\n*123,45€';
const READ = {
  billingId: '9 99977001-016',
  billingIdNormalized: '999977001016',
  periodStart: '2026-05-09T00:00:00.000Z',
  periodEnd: '2026-06-09T00:00:00.000Z',
  dueDate: '2026-07-15T00:00:00.000Z',
  proposedTerm: 2026060100,
  textSource: 'image-ocr',
  ocrText: OCR_TEXT
};
// what the window receives for a photographed bill whose amount was not kept (billmanager parseBills)
const typedResult = (provider, extra = {}) => ({
  filename: `tb-${provider}.png`,
  success: false,
  error: provider === 'eydap' ? 'Ο λογαριασμός ΕΥΔΑΠ διαβάστηκε μερικώς (λείπει: totalAmount)' : 'Δεν βρέθηκε ποσό πληρωμής',
  el: true,
  detectedProvider: provider,
  partial: { provider, ...READ, missingFields: ['totalAmount'] },
  match: provider === 'eydap' ? WATER_MATCH : POWER_MATCH,
  unitMatch: null,
  sharedMeterMatch: null,
  ocrText: OCR_TEXT,
  amountToType: true,
  parsed: { provider, ...READ, warnings: [] },
  ...extra
});
// a bill read whole, beside it
const accepted = {
  filename: 'tb-accepted.png',
  success: true,
  parsed: { provider: 'deh', ...READ, billingId: '9 99977002-016', totalAmount: 80, proposedTerm: 2026050100 },
  match: POWER_MATCH,
  identityKey: '999977002016||2026-05-09|2026-06-09|8000|'
};

let host;
let root;
beforeEach(() => {
  mockParse.mockReset();
  mockConfirmBills.mockReset();
  mockConfirmInbox.mockReset();
  mockToast.error.mockReset();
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
const type = async (el, value) => {
  const proto = Object.getPrototypeOf(el);
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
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
const recordAction = () => $('[data-cy="confirmBills"]');
const amountBox = () => $('[data-cy="typedAmount"]');
const priorBox = () => $('[data-cy="typedPriorBalance"]');
const refusedSaid = () => $('[data-cy="amountRefused"]')?.textContent ?? null;
const sentBills = () => mockConfirmBills.mock.calls.at(-1)[0];

describe('the upload window: the card of a bill whose amount was not kept', () => {
  it('ΔΕΗ: the card of a bill to record, «Ποσό» empty and required, the record action shown and unavailable', async () => {
    await openWindow([typedResult('deh')]);
    expect($('[data-cy="billImportCard"]')).not.toBeNull();
    expect($('[data-cy="amountNotRead"]').textContent).toBe('Δεν διαβάστηκε: το ποσό.');
    expect(host.textContent).toContain('ΔΟΚΙΜΗ Ρεύμα · TB-ΟΔΟΣ ΑΛΦΑ 1');
    expect(host.textContent).toContain('Χρέωση ενοικιαστών για Ιούνιο 2026');
    // nothing pre-filled, least of all the unconfirmed reading
    expect(amountBox().value).toBe('');
    expect(amountBox().required).toBe(true);
    expect(host.textContent).not.toContain('123,45');
    expect(priorBox()).toBeNull();
    expect(recordAction().disabled).toBe(true);
    expect(refusedSaid()).toBeNull();
    await press(recordAction());
    expect(mockConfirmBills).not.toHaveBeenCalled();
  });

  it('ΔΕΗ: an invalid amount is refused with the panel\'s sentence; a valid one is recorded as typed', async () => {
    await openWindow([typedResult('deh')]);
    for (const bad of ['0,00', '0', '-110', '110,005', 'εκατό', '1.000.000,01']) {
      await type(amountBox(), bad);
      expect(refusedSaid()).toBe('Καταχωρίστε έγκυρο ποσό για ΔΟΚΙΜΗ Ρεύμα');
      expect(amountBox().getAttribute('aria-invalid')).toBe('true');
      expect(recordAction().disabled).toBe(true);
    }
    await type(amountBox(), '110,00');
    expect(refusedSaid()).toBeNull();
    expect(recordAction().disabled).toBe(false);
    expect(recordAction().textContent).toBe('Επιβεβαίωση Εισαγωγής (1)');
    mockConfirmBills.mockResolvedValue([{ _id: 'bill-1', totalAmount: 110, buildingId: 'b1', expenseId: 'e2', term: 2026060100 }]);
    await press(recordAction());
    const [bill] = sentBills();
    expect(bill).toMatchObject({ buildingId: 'b1', expenseId: 'e2', provider: 'deh', totalAmount: 110, amountTyped: true, term: 2026060100 });
    expect(bill.chargeableAmount).toBeUndefined();
    expect(bill.identityKey).toBeUndefined();
  });

  it('typed and typed back to empty: unavailable again; a failed request: the next press sends the same figure', async () => {
    await openWindow([typedResult('deh')]);
    await type(amountBox(), '110');
    await type(amountBox(), '');
    expect([recordAction().disabled, refusedSaid()]).toEqual([true, null]);
    await type(amountBox(), '110');
    mockConfirmBills.mockRejectedValueOnce(Object.assign(new Error('down'), { response: { status: 500 } }));
    await press(recordAction());
    expect(mockConfirmBills).toHaveBeenCalledTimes(1);
    expect(amountBox().value).toBe('110');
    mockConfirmBills.mockResolvedValue([{ _id: 'bill-1', totalAmount: 110, buildingId: 'b1', expenseId: 'e2', term: 2026060100 }]);
    await press(recordAction());
    expect(mockConfirmBills).toHaveBeenCalledTimes(2);
    expect(mockConfirmBills.mock.calls.map((c) => c[0][0].totalAmount)).toEqual([110, 110]);
  });

  it('ΕΥΔΑΠ: «Προηγούμενες οφειλές» is a second required box; the tenants are charged the amount less it', async () => {
    await openWindow([typedResult('eydap')]);
    expect(host.textContent).toContain('Προηγούμενες οφειλές');
    expect([amountBox().value, priorBox().value, priorBox().required]).toEqual(['', '', true]);
    await type(amountBox(), '192,17');
    // the amount alone: not yet
    expect([recordAction().disabled, refusedSaid()]).toEqual([true, null]);
    await type(priorBox(), '0');
    expect(recordAction().disabled).toBe(false);
    expect(host.textContent).not.toContain('από προηγούμενη περίοδο');
    await type(priorBox(), '89,39');
    expect(host.textContent).toContain(
      'Ο λογαριασμός περιλαμβάνει 89,39 € από προηγούμενη περίοδο. Οι ενοικιαστές χρεώνονται μόνο τα 102,78 € της τρέχουσας.'
    );
    for (const bad of ['192,17', '250,00', '-1']) {
      await type(priorBox(), bad);
      expect(refusedSaid()).toBe('Καταχωρίστε έγκυρο ποσό για ΔΟΚΙΜΗ Νερό');
      expect(priorBox().getAttribute('aria-invalid')).toBe('true');
      expect(recordAction().disabled).toBe(true);
    }
    await type(priorBox(), '89,39');
    mockConfirmBills.mockResolvedValue([{ _id: 'bill-1', totalAmount: 192.17, buildingId: 'b1', expenseId: 'e1', term: 2026060100 }]);
    await press(recordAction());
    const [bill] = sentBills();
    expect([bill.totalAmount, bill.chargeableAmount, bill.amountTyped]).toEqual([192.17, 102.78, true]);
  });

  it('ΕΥΔΑΠ with 0: the whole amount is charged', async () => {
    await openWindow([typedResult('eydap')]);
    await type(amountBox(), '192,17');
    await type(priorBox(), '0,00');
    mockConfirmBills.mockResolvedValue([{ _id: 'bill-1', totalAmount: 192.17, buildingId: 'b1', expenseId: 'e1', term: 2026060100 }]);
    await press(recordAction());
    const [bill] = sentBills();
    expect([bill.totalAmount, bill.chargeableAmount]).toEqual([192.17, 192.17]);
  });

  it('beside an accepted card: the record action waits for every typed card', async () => {
    await openWindow([accepted, typedResult('deh')]);
    expect(recordAction().disabled).toBe(true);
    await press(recordAction());
    expect(mockConfirmBills).not.toHaveBeenCalled();
    await type(amountBox(), '110');
    expect(recordAction().textContent).toBe('Επιβεβαίωση Εισαγωγής (2)');
    mockConfirmBills.mockResolvedValue([
      { _id: 'bill-1', totalAmount: 80, buildingId: 'b1', expenseId: 'e2', term: 2026050100 },
      { _id: 'bill-2', totalAmount: 110, buildingId: 'b1', expenseId: 'e2', term: 2026060100 }
    ]);
    await press(recordAction());
    expect(sentBills().map((b) => [b.totalAmount, b.amountTyped])).toEqual([[80, undefined], [110, true]]);
  });

  it('a reading that still carries a figure (an older server, a stored item): the box stays empty', async () => {
    await openWindow([typedResult('deh', { parsed: { provider: 'deh', ...READ, totalAmount: 123.45, warnings: [] } })]);
    expect(amountBox().value).toBe('');
    expect(recordAction().disabled).toBe(true);
    await act(async () => root.unmount());
    root = createRoot(host);
    await bell(bellItem('deh', { parsed: { provider: 'deh', ...READ, totalAmount: 123.45, missingFields: ['totalAmount'] } }));
    expect(amountBox().value).toBe('');
  });
  it('R11: a copy of a bill stored with a typed amount: the notice, no switch, nothing to record', async () => {
    await openWindow([{ ...accepted, copy: true, copyOfTyped: true, existingAmounts: [80] }]);
    expect($('[data-cy="billCopy"]')).not.toBeNull();
    expect(host.querySelectorAll('[role="switch"]').length).toBe(0);
    expect(recordAction()).toBeNull();
  });
  it('R11: a copy of an uncharged bill stored without the mark keeps its switch, as on nas', async () => {
    await openWindow([{ ...accepted, copy: true, copyUncharged: true, existingAmounts: [80] }]);
    expect($('[data-cy="billCopyUncharged"]')).not.toBeNull();
    expect(host.querySelectorAll('[role="switch"]').length).toBe(1);
  });
  it('a typed card that is a copy does not hold the others back, and is not recorded', async () => {
    await openWindow([accepted, typedResult('deh', { copy: true, existingAmounts: [110], existingAmount: 110 })]);
    expect(recordAction().disabled).toBe(false);
    expect(recordAction().textContent).toBe('Επιβεβαίωση Εισαγωγής (1)');
  });
});

// ── the bell ────────────────────────────────────────────────────────────────────────────────
const bellItem = (provider, extra = {}) => ({
  _id: 'a00000000000000000000001',
  kind: 'bill',
  status: 'pending',
  createdDate: new Date('2026-12-20T09:00:00Z'),
  readReason: 'partial',
  parseError: 'Δεν βρέθηκε ποσό πληρωμής',
  sourceFileName: 'photo-1001.jpg',
  parsed: { provider, ...READ, missingFields: ['totalAmount'] },
  suggestedMatch: provider === 'eydap' ? WATER_MATCH : POWER_MATCH,
  warnings: [],
  ...extra
});
const bell = (item) =>
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <InboxCard item={item} buildings={mockBuildings} onGone={() => {}} onConfirmed={() => {}} />
      </QueryClientProvider>
    )
  );
const bellButton = (label) => [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const sentFromBell = () => mockConfirmInbox.mock.calls.at(-1)[1];

describe('the bell: the card of a bill whose amount was not kept is recorded on it', () => {
  it('ΔΕΗ: «Δεν διαβάστηκε: το ποσό.» stays; «Ποσό» empty, «Καταχώρηση» unavailable until a valid amount', async () => {
    await bell(bellItem('deh'));
    expect($('[data-cy="inboxPartialReason"]').textContent).toBe('Δεν διαβάστηκε: το ποσό.');
    expect(host.textContent).not.toContain('Εισαγωγή λογαριασμών');
    expect([amountBox().value, amountBox().required, priorBox()]).toEqual(['', true, null]);
    expect(host.textContent).not.toContain('123,45');
    expect(bellButton('Καταχώρηση').disabled).toBe(true);
    await type(amountBox(), '0,00');
    expect(refusedSaid()).toBe('Καταχωρίστε έγκυρο ποσό για ΔΟΚΙΜΗ Ρεύμα');
    expect(bellButton('Καταχώρηση').disabled).toBe(true);
    await type(amountBox(), '110,00');
    expect(bellButton('Καταχώρηση').disabled).toBe(false);
    mockConfirmInbox.mockResolvedValue({ _id: 'bill-1', totalAmount: 110, term: 2026060100 });
    await press(bellButton('Καταχώρηση'));
    const body = sentFromBell();
    // R4: the text as typed (the api reads it by the same rule)
    expect(body).toMatchObject({ buildingId: 'b1', expenseId: 'e2', typedAmount: '110,00' });
    expect('typedPriorBalance' in body).toBe(false);
    expect('totalAmount' in body).toBe(false);
  });

  it('ΕΥΔΑΠ: both boxes, the note, and what is sent', async () => {
    await bell(bellItem('eydap'));
    expect([amountBox().value, priorBox().value]).toEqual(['', '']);
    await type(amountBox(), '192,17');
    expect(bellButton('Καταχώρηση').disabled).toBe(true);
    await type(priorBox(), '250');
    expect(refusedSaid()).toBe('Καταχωρίστε έγκυρο ποσό για ΔΟΚΙΜΗ Νερό');
    expect(bellButton('Καταχώρηση').disabled).toBe(true);
    await type(priorBox(), '89,39');
    // (the bell formats money with Intl: a no-break space before «€»)
    expect(host.textContent.replace(/\s/g, ' ')).toContain(
      'Ο λογαριασμός περιλαμβάνει 89,39 € από προηγούμενη περίοδο. Οι ενοικιαστές χρεώνονται μόνο τα 102,78 € της τρέχουσας.'
    );
    mockConfirmInbox.mockResolvedValue({ _id: 'bill-1', totalAmount: 192.17, term: 2026060100 });
    await press(bellButton('Καταχώρηση'));
    expect(sentFromBell()).toMatchObject({ typedAmount: '192,17', typedPriorBalance: '89,39' });
  });

  it('a refused confirm keeps what was typed; the next press sends it again', async () => {
    await bell(bellItem('deh'));
    await type(amountBox(), '110');
    mockConfirmInbox.mockRejectedValueOnce(
      Object.assign(new Error('refused'), { response: { status: 422, data: { message: 'Καταχωρίστε έγκυρο ποσό για αυτόν τον λογαριασμό.', el: true } } })
    );
    await press(bellButton('Καταχώρηση'));
    expect(amountBox().value).toBe('110');
    mockConfirmInbox.mockResolvedValue({ _id: 'bill-1', totalAmount: 110, term: 2026060100 });
    await press(bellButton('Καταχώρηση'));
    expect(mockConfirmInbox.mock.calls.map((c) => c[1].typedAmount)).toEqual(['110', '110']);
  });

  it('a bill read in part for another reason keeps its card: shown, sent to the building, only «Απόρριψη»', async () => {
    await bell(bellItem('deh', { parsed: { provider: 'deh', ...READ, totalAmount: 120, periodStart: undefined, periodEnd: undefined, missingFields: ['period'] }, parseError: 'Δεν βρέθηκε περίοδος κατανάλωσης' }));
    expect($('[data-cy="inboxPartialCard"]')).not.toBeNull();
    expect(amountBox()).toBeNull();
    expect(bellButton('Καταχώρηση')).toBeUndefined();
  });

  it('R4: only an amount as written in Greek makes «Καταχώρηση» available; the text is sent as typed', async () => {
    await bell(bellItem('deh'));
    for (const text of ['1e2', '12abc34', '1,234', '12,3,4', '-5', '1.2345', '€5']) {
      await type(amountBox(), text);
      expect([text, bellButton('Καταχώρηση').disabled, refusedSaid()]).toEqual([
        text,
        true,
        'Καταχωρίστε έγκυρο ποσό για ΔΟΚΙΜΗ Ρεύμα'
      ]);
    }
    for (const text of ['1.23', '1.234', '5€', ' 110,00 ']) {
      await type(amountBox(), text);
      expect([text, bellButton('Καταχώρηση').disabled]).toEqual([text, false]);
    }
    mockConfirmInbox.mockResolvedValue({ _id: 'bill-1', totalAmount: 110, term: 2026060100 });
    await press(bellButton('Καταχώρηση'));
    expect(sentFromBell().typedAmount).toBe(' 110,00 ');
  });

  it('R3: a copy of a bill of its month is the card of a copy, as an accepted one: nothing to type, «Καταχώρηση» closes it', async () => {
    await bell(bellItem('eydap', { copy: true, existingAmounts: [192.17] }));
    expect([amountBox(), priorBox()]).toEqual([null, null]);
    expect($('[data-cy="billCopy"]')).not.toBeNull();
    expect(bellButton('Καταχώρηση').disabled).toBe(false);
    mockConfirmInbox.mockResolvedValue({ _id: 'bill-1', totalAmount: 192.17, term: 2026060100, copy: true });
    await press(bellButton('Καταχώρηση'));
    const body = sentFromBell();
    expect(['typedAmount' in body, 'typedPriorBalance' in body, 'totalAmount' in body]).toEqual([false, false, false]);
  });

  it('R11: the copy of a bill stored with a typed amount: no charge switch, «Καταχώρηση» closes it; any other copy as on nas', async () => {
    const readItem = (extra) =>
      bellItem('deh', {
        readReason: undefined,
        parseError: undefined,
        parsed: {
          provider: 'deh',
          ...READ,
          totalAmount: 110,
          proposedTerm: 2026060100
        },
        copy: true,
        existingAmounts: [110],
        ...extra
      });
    await bell(readItem({ copyOfTyped: true }));
    expect($('[data-cy="billCopy"]')).not.toBeNull();
    expect(host.querySelectorAll('[role="switch"]').length).toBe(0);
    expect(bellButton('Καταχώρηση').disabled).toBe(false);
    mockConfirmInbox.mockResolvedValue({
      _id: 'bill-1',
      totalAmount: 105,
      term: 2026060100,
      copy: true
    });
    await press(bellButton('Καταχώρηση'));
    expect(sentFromBell().chargeThisMonth).toBe(false);
    await act(async () => root.unmount());
    root = createRoot(host);
    // a copy of a bill stored without the mark keeps its switch, as on nas
    await bell(readItem({}));
    expect(host.querySelectorAll('[role="switch"]').length).toBe(1);
  });
  it("R11: the window's card to type that is a copy of a bill stored with a typed amount: no switch", async () => {
    await openWindow([
      typedResult('deh', {
        copy: true,
        copyOfTyped: true,
        existingAmounts: [110],
        existingAmount: 110
      })
    ]);
    expect(host.querySelectorAll('[role="switch"]').length).toBe(0);
    expect(recordAction()).toBeNull();
  });

  it('R10: each typed box and its «€» are one group that neither breaks nor shrinks', async () => {
    await bell(bellItem('eydap'));
    for (const box of [amountBox(), priorBox()]) {
      const row = box.parentElement;
      expect(row.hasAttribute('data-typed-group')).toBe(true);
      expect(row.className.split(/\s+/)).toEqual(expect.arrayContaining(['flex', 'w-max', 'shrink-0']));
      expect(row.className).not.toMatch(/flex-wrap|min-w-0/);
      expect(box.className.split(/\s+/)).toEqual(expect.arrayContaining(['w-28', 'shrink-0']));
      expect(box.className).not.toMatch(/min-w-0|(^|\s)shrink(\s|$)/);
      expect([row.lastElementChild.textContent, row.lastElementChild.className]).toEqual(['€', 'shrink-0 text-muted-foreground']);
    }
  });
  // R12 (review of AMOUNT-G-2): WHETHER the label is above is decided by CSS alone (styles/globals.css
  // `.typed-amounts`), from the list's own width: no measurement on the screen (a ResizeObserver of
  // the value column flickered, 35 switches in 36 frames). The 30-frame check in a real browser is
  // spec 127's; these are the decision's inputs.
  it("R12: no measurement: the list is the container of a CSS rule, its typed rows the rule's", async () => {
    const realRO = global.ResizeObserver;
    const made = [];
    global.ResizeObserver = class {
      constructor() {
        made.push(this);
      }
      observe() {}
      disconnect() {}
    };
    try {
      await bell(bellItem('eydap'));
      const dl = amountBox().closest('dl');
      expect(made).toEqual([]);
      expect(dl.className.split(/\s+/)).toContain('typed-amounts');
      for (const box of [amountBox(), priorBox()]) {
        const dd = box.closest('dd');
        // the list's own rows (the rule's `>`), the label and its value, nothing that moves them
        expect([
          dd.parentElement,
          dd.previousElementSibling.parentElement
        ]).toEqual([dl, dl]);
        expect([
          dd.hasAttribute('data-typed-row'),
          dd.previousElementSibling.hasAttribute('data-typed-row')
        ]).toEqual([true, true]);
        expect(
          `${dd.className} ${dd.previousElementSibling.className}`
        ).not.toMatch(/col-span/);
      }
      // only the typed rows: the others keep their column
      expect(dl.querySelectorAll(':scope > [data-typed-row]').length).toBe(4);
    } finally {
      global.ResizeObserver = realRO;
    }
    // an accepted card's list is no such container
    await act(async () => root.unmount());
    root = createRoot(host);
    await openWindow([accepted]);
    expect(host.querySelector('dl').className).not.toMatch(/typed-amounts/);
    expect(host.querySelectorAll('[data-typed-row]').length).toBe(0);
  });
  it("R12: the rule reads the list's own width in rem, per language, at a threshold that holds the widest label", () => {
    const fs = require('fs');
    const path = require('path');
    const css = fs.readFileSync(
      path.join(__dirname, '../styles/globals.css'),
      'utf8'
    );
    // the container is the list itself: its width does not depend on where the labels sit
    expect(css).toMatch(
      /\n\.typed-amounts \{\n {2}container-type: inline-size;\n\}/
    );
    // (and the window, R15: no other)
    expect(css.match(/container-type/g)).toHaveLength(2);
    const rules = {};
    const re =
      /(?:@media \(width (<|>=) 435px\) \{\s*)?@container \(width < ([\d.]+)rem\) \{\s*\.typed-amounts > \[data-typed-row\]:lang\(([a-z]+)\) \{\s*grid-column: 1 \/ -1;\s*max-width: none;/g;
    for (const m of css.matchAll(re))
      rules[
        `${m[3]}${m[1] === '<' ? ' narrow' : m[1] === '>=' ? ' wide' : ''}`
      ] = Number(m[2]) * 16;
    // Measured in Chromium on the card (px at a 16px root, text-sm): the widest label the card can
    // show (below 435px «Προηγούμενες οφειλές» and «Frühere Rückstände» wrap at 8rem), the gap 12, the box and
    // its «€» 127.1
    const widest = {
      'el narrow': 136.5,
      'el wide': 150.5,
      en: 97,
      de: 130,
      es: 141.7,
      fr: 138.2,
      pt: 160.2
    };
    expect(Object.keys(rules).sort()).toEqual(Object.keys(widest).sort());
    // every language the app ships has its rule: under a language with none the label never goes
    // above and the box's «€» is cut at a large text size (third look of the review)
    const locales = path.join(__dirname, '../../locales');
    const shipped = fs
      .readdirSync(locales)
      .filter((d) => fs.statSync(path.join(locales, d)).isDirectory())
      .map((d) => d.split('-')[0]);
    expect([...new Set(Object.keys(rules).map((k) => k.split(' ')[0]))].sort()).toEqual(
      shipped.sort()
    );
    for (const [lang, label] of Object.entries(widest)) {
      expect([lang, rules[lang] >= label + 12 + 127.1]).toEqual([lang, true]);
    }
    // ...and at the default size the approved Greek looks keep the label beside: the narrowest list
    // of them is 18.25rem wide (the window on the narrowest phone), the bell's on a desktop 24.125rem
    expect([rules['el narrow'] <= 18.25 * 16, rules['el wide'] <= 24.125 * 16]).toEqual([
      true,
      true
    ]);
  });
});

// R15, R16 (review of AMOUNT-G-2, third look)
describe('R15: a card to type keeps its boxes whole beside its payment code; R16: any language has a rule', () => {
  const fs = require('fs');
  const path = require('path');
  const css = () => fs.readFileSync(path.join(__dirname, '../styles/globals.css'), 'utf8');
  const withCode = (kind) => ({ irisCodeBase64: 'iVBORw0KGgo=', paymentCodeKind: kind });
  it('R15: a card to type in the window marks its row by the kind of its code; an accepted card, a red card and the bell do not', async () => {
    const rowOf = () => host.querySelector('img[src^="data:image/png"]')?.closest('div').parentElement;
    await openWindow([typedResult('deh', { parsed: { provider: 'deh', ...READ, warnings: [], ...withCode('barcode') } })]);
    expect(rowOf().className.split(/\s+/)).toContain('typed-card-barcode');
    expect(rowOf().querySelector(':scope > [data-typed-code]')).not.toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await openWindow([typedResult('deh', { parsed: { provider: 'deh', ...READ, warnings: [], ...withCode('qr') } })]);
    expect(rowOf().className.split(/\s+/)).toContain('typed-card-qr');
    // an accepted card with its code: the row as it is
    await act(async () => root.unmount());
    root = createRoot(host);
    await openWindow([{ ...accepted, parsed: { ...accepted.parsed, ...withCode('barcode') } }]);
    expect(rowOf().className).toBe('flex flex-col gap-4 sm:flex-row sm:items-start');
    expect(host.querySelectorAll('[data-typed-code]').length).toBe(0);
    // the bell (always stacked)
    await act(async () => root.unmount());
    root = createRoot(host);
    await bell(bellItem('deh', withCode('qr')));
    expect(host.innerHTML).not.toMatch(/typed-card-|data-typed-code/);
  });
  it('R15: the rule reads the window\'s own width, at thresholds that hold the code and a whole box, and at the default size moves nothing', () => {
    const text = css();
    // the window is the container (its width is the drawer's or the dialog's, which no card moves)
    expect(text).toMatch(/\n\.bill-import-window \{\n {2}container-type: inline-size;\n\}/);
    expect(
      fs.readFileSync(path.join(__dirname, '../components/buildings/BillImportDialog.js'), 'utf8')
    ).toMatch(/className="bill-import-window sm:max-w-3xl"/);
    const at = (media, kind) => {
      const block = text.split(`@media (width ${media} 768px) {`)[1] || '';
      const m = new RegExp(`@container \\(width < ([\\d.]+)rem\\) \\{\\s*\\.bill-import-window \\.typed-card-${kind} \\{\\s*flex-direction: column;\\s*align-items: stretch;`).exec(block);
      return m ? Number(m[1]) : NaN;
    };
    // measured in Chromium (rem): what the window spends around the card, the code, the gap, a box
    // with its «€»
    const around = { '<': 4.17, '>=': 8.25 };
    const code = { qr: 10, barcode: 18 };
    for (const media of ['<', '>=']) {
      for (const kind of ['qr', 'barcode']) {
        const rem = at(media, kind);
        expect([media, kind, rem >= around[media] + code[kind] + 1 + 7.94]).toEqual([media, kind, true]);
        // at the default size the narrowest window that puts the code beside: the drawer at 640 px,
        // the dialog at 768 px (46rem wide)
        expect([media, kind, rem * 16 <= (media === '<' ? 640 : 46 * 16)]).toEqual([media, kind, true]);
      }
    }
    expect(text).toMatch(/\.bill-import-window \.typed-card-barcode > \[data-typed-code\] \{\s*width: 100%;/);
  });
  it('R16: a language with no rule of its own takes the widest threshold of the six', () => {
    const text = css();
    const m = /@container \(width < ([\d.]+)rem\) \{\s*\.typed-amounts > \[data-typed-row\]:not\(([^)]*\)[^{]*)\) \{\s*grid-column: 1 \/ -1;\s*max-width: none;/.exec(text);
    expect(m).not.toBeNull();
    const langs = [...m[2].matchAll(/:lang\(([a-z]+)\)/g)].map((x) => x[1]).sort();
    expect(langs).toEqual(['de', 'el', 'en', 'es', 'fr', 'pt']);
    const all = [...text.matchAll(/@container \(width < ([\d.]+)rem\) \{\s*\.typed-amounts > \[data-typed-row\]:lang/g)].map((x) => Number(x[1]));
    expect(Number(m[1])).toBe(Math.max(...all));
  });
});

describe('the new label in the six languages', () => {
  const fs = require('fs');
  const path = require('path');
  const file = (lang) => path.join(__dirname, `../../locales/${lang}/common.json`);
  it('«Previous debts»: the Greek exactly as the ΕΥΔΑΠ bill prints it; each language its own word, beside «Previous credit balance»', () => {
    const words = {};
    for (const lang of ['el', 'en', 'de-DE', 'es-CO', 'fr-FR', 'pt-BR']) {
      const strings = JSON.parse(fs.readFileSync(file(lang), 'utf8'));
      const keys = Object.keys(strings);
      expect(keys.indexOf('Previous debts')).toBe(keys.indexOf('Previous credit balance') + 1);
      words[lang] = strings['Previous debts'];
      expect(String(words[lang] || '').trim()).not.toBe('');
    }
    expect(words.el).toBe('Προηγούμενες οφειλές');
    expect(new Set(Object.values(words)).size).toBe(6);
  });
});
