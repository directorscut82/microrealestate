/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import BillImportDialog, { EXPENSE_SELECT } from '../components/buildings/BillImportDialog';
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
      // (as next-translate: with a `count`, the key of its plural form when the language has one)
      t: (key, values = {}) =>
        (
          (typeof values.count === 'number' && strings[`${key}_${new Intl.PluralRules('el').select(values.count)}`]) ||
          strings[key] ||
          key
        ).replace(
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
const mockToast = { error: jest.fn(), success: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('sonner', () => ({
  toast: {
    error: (...a) => mockToast.error(...a),
    success: (...a) => mockToast.success(...a),
    warning: (...a) => mockToast.warning(...a),
    dismiss: (...a) => mockToast.dismiss(...a)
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
  mockToast.dismiss.mockReset();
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

  it('R10: each typed box and its «€» are one group that never breaks (R11: the box gives way only to its list)', async () => {
    await bell(bellItem('eydap'));
    for (const box of [amountBox(), priorBox()]) {
      const row = box.parentElement;
      expect(row.hasAttribute('data-typed-group')).toBe(true);
      expect(row.className.split(/\s+/)).toEqual(expect.arrayContaining(['flex', 'w-max', 'shrink-0']));
      expect(row.className).not.toMatch(/flex-wrap|min-w-0/);
      // (CARD-ZOOM R11: the box is the one that gives way when its group is no wider than its list,
      // never below «1.234,56»; where the group fits it is the fixed 7rem box it was)
      // R17: today's utilities, and the class of the stylesheet's rule (applied only by a browser with
      // container queries)
      expect(row.className).toBe('bill-amount-group flex w-max shrink-0 items-center gap-1.5');
      expect(box.className.split(/\s+/)).toEqual(expect.arrayContaining(['bill-amount-box', 'w-28', 'shrink-0']));
      expect([row.lastElementChild.textContent, row.lastElementChild.className]).toEqual(['€', 'bill-amount-euro shrink-0 text-muted-foreground']);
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
  it("R12: the rule reads the width of the list's container in rem, per language, at a threshold that holds the widest label", () => {
    const fs = require('fs');
    const path = require('path');
    const css = fs.readFileSync(
      path.join(__dirname, '../styles/globals.css'),
      'utf8'
    );
    // CARD-ZOOM: the list itself is no container (as one its width counted as zero, and the drawer
    // shrank the window's card around it); the rule reads the width of the list's container, the
    // bell's list or the upload window, neither of which depends on where the labels sit. No other.
    expect(css).not.toMatch(/\.typed-amounts \{[^}]*container/);
    expect(css).toMatch(/\n {2}\.bill-fields-stacked \{\n {4}container: billfields \/ inline-size;\n {2}\}/);
    expect(css.match(/^\s*container(-type)?:/gm)).toHaveLength(2);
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

// CARD-ZOOM: what each list of what was read needs to hold its labels beside their values, in rem at
// text-sm, measured in Chromium on the app's own fonts (the cards of the upload window and of the bell,
// in each language): each label's text and width; the widest value that never breaks is the period
// (10.86rem, «04/12/2026 – 29/12/2026»; the amount's box with its «€» is 7.94rem); the column gap
// 0.75rem; the list may take 0.125rem of the card's 1rem padding; the window spends 4.125rem of its
// content box around the list. A label whose text changes fails the test below: measure it again.
const LIST_GAP = 0.75;
const WIDEST_VALUE = 10.86;
const INTO_PADDING = 0.125;
const AROUND_LIST = { billfields: 0, billwindow: 4.125 };
const LABEL_WIDTHS = {
  el: { Amount: ['Ποσό', 2.17], 'Previous debts': ['Προηγούμενες οφειλές', 9.405], 'Supply number': ['Αριθμός παροχής', 7.251], Period: ['Περίοδος', 3.894], 'Issue Date': ['Ημερομηνία έκδοσης', 8.53], 'Due Date': ['Ημερομηνία λήξης', 7.562], 'RF Code': ['Κωδικός RF', 4.588], 'Document no.': ['Αρ. παραστατικού', 7.314] },
  de: { Amount: ['Betrag', 2.701], 'Previous debts': ['Frühere Rückstände', 8.125], 'Supply number': ['Zählernummer', 5.923], Period: ['Zeitraum', 3.65], 'Issue Date': ['Rechnungsdatum', 7.222], 'Due Date': ['Fälligkeitsdatum', 6.607], 'RF Code': ['RF-Code', 3.534], 'Document no.': ['Belegnummer', 5.63] },
  en: { Amount: ['Amount', 3.202], 'Previous debts': ['Previous debts', 6.008], 'Supply number': ['Supply number', 6.063], Period: ['Period', 2.594], 'Issue Date': ['Issue Date', 4.248], 'Due Date': ['Due Date', 3.713], 'RF Code': ['RF Code', 3.341], 'Document no.': ['Document no.', 5.632] },
  es: { Amount: ['Monto', 2.624], 'Previous debts': ['Deudas anteriores', 7.424], 'Supply number': ['Número de suministro', 8.857], Period: ['Período', 3.111], 'Issue Date': ['Fecha de emisión', 6.955], 'Due Date': ['Fecha de vencimiento', 8.742], 'RF Code': ['Código RF', 4.069], 'Document no.': ['N.º de documento', 7.15] },
  fr: { Amount: ['Montant', 3.48], 'Previous debts': ['Dettes antérieures', 7.591], 'Supply number': ['Numéro de fourniture', 8.636], Period: ['Période', 3.107], 'Issue Date': ["Date d'émission", 6.403], 'Due Date': ["Date d'échéance", 6.804], 'RF Code': ['Code RF', 3.341], 'Document no.': ['N° de document', 6.521] },
  pt: { Amount: ['Valor', 2.013], 'Previous debts': ['Débitos anteriores', 7.469], 'Supply number': ['Número de fornecimento', 10.013], Period: ['Período', 3.111], 'Issue Date': ['Data de emissão', 6.658], 'Due Date': ['Data de vencimento', 8.017], 'RF Code': ['Código RF', 4.069], 'Document no.': ['Nº do documento', 6.936] }
};
/** The stylesheet. */
const cssText = () => require('fs').readFileSync(require('path').join(__dirname, '../styles/globals.css'), 'utf8');
/** R17: CARD-ZOOM's block (`@supports (container-type: inline-size) { … }`) and the sheet outside it. */
function supportsBlock(text = cssText()) {
  const at = text.indexOf('\n@supports (container-type: inline-size) {\n');
  if (at < 0) return { inside: '', outside: text };
  const open = text.indexOf('{', at);
  for (let j = open, depth = 0; j < text.length; j++) {
    if (text[j] === '{') depth++;
    else if (text[j] === '}' && --depth === 0) return { inside: text.slice(open + 1, j), outside: text.slice(0, at) + text.slice(j + 1) };
  }
  throw new Error('the block is not closed');
}
/** A rule at the top level of the block, its declarations on one line (null: none). */
function blockRule(selector, inside = supportsBlock().inside) {
  const m = new RegExp(`\\n {2}${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{\\n([^}]*)\\n {2}\\}`).exec(inside);
  return m ? m[1].split('\n').map((l) => l.trim()).join(' ') : null;
}
const fileNameRule = () => blockRule('div.bill-file-name');
/** The declarations of a rule's text: { property: value }. */
const declarations = (body) =>
  Object.fromEntries(
    body
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()])
  );
/** A length of the stylesheet's math (calc, clamp, max, round(down, …)) in px: R the root's px, C a ch's, G the group's width. */
function cssPx(expr, vars, { R, C, G }) {
  let e = expr;
  for (let k = 0; k < 4; k++) e = e.replace(/var\((--[\w-]+)\)/g, (_, n) => `(${vars[n]})`);
  e = e
    .replace(/round\(down,/g, 'rdown(')
    .replace(/calc\(/g, '(')
    .replace(/(\d*\.?\d+)rem/g, '($1*R)')
    .replace(/100%/g, '(G)')
    .replace(/(\d*\.?\d+)ch/g, '($1*C)')
    .replace(/(\d*\.?\d+)px/g, '($1)');
  if (/[^\d\s.()+\-*/,RCG]/.test(e.replace(/\b(max|min|clamp|rdown)\(/g, '('))) throw new Error(`not evaluated: ${e}`);
  // eslint-disable-next-line no-new-func
  return new Function('R', 'C', 'G', 'max', 'min', 'clamp', 'rdown', `return ${e};`)(
    R, C, G, Math.max, Math.min, (a, b, c) => Math.max(a, Math.min(b, c)), (a, b) => Math.floor(a / b) * b
  );
}
/** The CARD-ZOOM rules of the stylesheet: `billfields el narrow` → { at: '20.125rem', body }. */
function cardZoomRules(text) {
  const out = {};
  let media = '';
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m1 = /^ {2}@media \(width (<|>=) 435px\) \{$/.exec(lines[i]);
    if (m1) {
      media = m1[1] === '<' ? ' narrow' : ' wide';
      continue;
    }
    if (lines[i] === '  }') media = '';
    const m2 = /^\s*@container (billfields|billwindow) \(width < ([^)]*)\) \{$/.exec(lines[i]);
    if (!m2) continue;
    const sel = (lines[i + 1] || '').trim();
    const lang = /^\.bill-read-list:lang\(([a-z]+)\) \{$/.exec(sel);
    if (!lang && !sel.startsWith('.bill-read-list:not(')) continue;
    const who = lang ? lang[1] : 'other';
    out[`${m2[1]} ${who}${media}`] = {
      at: m2[2],
      body: lines.slice(i + 2, i + 5).map((l) => l.trim()).join(' ')
    };
  }
  return out;
}
describe('CARD-ZOOM: the list of what was read is whole at any text size', () => {
  const fs = require('fs');
  const path = require('path');
  it('the labels measured are the labels the app shows (a changed or longer label fails here: measure it again)', () => {
    for (const [lang, labels] of Object.entries(LABEL_WIDTHS)) {
      const dir = fs.readdirSync(path.join(__dirname, '../../locales')).find((d) => d.split('-')[0] === lang);
      const json = JSON.parse(fs.readFileSync(path.join(__dirname, `../../locales/${dir}/common.json`), 'utf8'));
      for (const [key, [text]] of Object.entries(labels)) expect([lang, key, json[key] ?? key]).toEqual([lang, key, text]);
    }
  });
  it('the period: one line, unless its list puts the labels above (then it may wrap at its dash)', async () => {
    await openWindow([accepted]);
    const period = [...host.querySelectorAll('dl.bill-read-list > dt')].find((d) => d.textContent === 'Περίοδος').nextElementSibling;
    // today's utilities (one line) and the class of the rule that lets it wrap (R17: only inside the block)
    expect(period.className).toBe('bill-read-period min-w-0 whitespace-nowrap tabular-nums');
    // the same reading order as before: the label, then the value; nothing added between
    expect(period.previousElementSibling.tagName).toBe('DT');
  });
  it("R1: in the dialog the code goes above only when the fields lack more than an allowance the card's padding absorbs", () => {
    const text = fs.readFileSync(path.join(__dirname, '../styles/globals.css'), 'utf8');
    const m =
      /\n {2}@media \(width >= 768px\) \{\n {4}\.bill-import-window \.bill-read-list \{\n {6}width: 100%;\n {6}margin-right: -([\d.]+)rem;\n {4}\}\n {2}\}/.exec(
        text
      );
    expect(m).not.toBeNull();
    // more than what the Greek typed ΕΥΔΑΠ card's list lacks beside its barcode at the default size
    // (0.27rem, measured: it stays as it was), less than the card's 1rem padding (nothing is cut)
    expect([Number(m[1]) > 0.27, Number(m[1]) < 1]).toEqual([true, true]);
    // the list keeps its width; only in the dialog (the drawer sizes a card to its content)
    expect(text.match(/margin-right: -[\d.]+rem;/g)).toHaveLength(1);
  });
  it("R5: no text a user or a file can make long sets a card's width: every one may break anywhere", async () => {
    const text = fs.readFileSync(path.join(__dirname, '../styles/globals.css'), 'utf8');
    // the upload window and the bell's bill card: every text inherits it (a file name, an expense's or a
    // building's name, a reason line), so its narrowest width is a letter, never the whole string
    expect(text).toMatch(/\n {2}\.bill-import-window,\n {2}\[data-cy='inboxBillCard'\] \{\n {4}overflow-wrap: anywhere;\n {2}\}/);
    const long = 'ΑΛΦΑΒΗΤΑΓΑΜΜΑΔΕΛΤΑΕΨΙΛΟΝΖΗΤΑΗΤΑΘΗΤΑΙΩΤΑΚΑΠΠΑΛΑΜΔΑΜΙΝΙΞΙΟΜΙΚΡΟΝΠΙ';
    const failed = {
      filename: `tb_${long}.pdf`,
      success: false,
      error: 'Δεν διαβάστηκε',
      partial: { billingId: '9 99977003-016' }
    };
    const expense = `ΕΞΟΔΟ_${long}`;
    await openWindow([failed, { ...accepted, match: { ...POWER_MATCH, expenseName: expense } }]);
    const leaf = (str) =>
      [...host.querySelectorAll('div, span')].find((d) => d.textContent.includes(str) && d.children.length === 0);
    // nothing of these keeps a string on one line or hides its end
    const ONE_LINE = /truncate|whitespace-nowrap|text-ellipsis|line-clamp-1|overflow-hidden/;
    // the failed card's name (no rule of CARD-ZOOM); the read card's is R2's below
    expect(leaf(`tb_${long}.pdf`).className).not.toMatch(ONE_LINE);
    expect(leaf(expense).textContent).toContain(`${expense} · `);
    expect(leaf(expense).className).not.toMatch(ONE_LINE);
    // the supply number: one line beside its label, wrapping on a list whose labels are above
    const supply = [...host.querySelectorAll('dl.bill-read-list > dd')].find((d) => d.textContent === accepted.parsed.billingId);
    expect(supply.className).toBe('bill-read-supply min-w-0 whitespace-nowrap font-mono text-xs tabular-nums');
    expect(text).toMatch(/\n {2}\.bill-read-list > \.bill-read-supply \{\n {4}white-space: normal;\n {2}\}/);
    // a building chosen by hand: the closed box shows its whole name, as «Έξοδο» (every closed box of
    // the window; ui/select is a stand-in here, so read from the source)
    const dialog = fs.readFileSync(path.join(__dirname, '../components/buildings/BillImportDialog.js'), 'utf8');
    const triggers = dialog.match(/<SelectTrigger[^>]*>/g);
    expect(triggers.length).toBeGreaterThanOrEqual(3);
    for (const tag of triggers) expect(tag).toMatch(/EXPENSE_SELECT\.trigger|className="bill-select-wrap"/);
    expect(triggers.filter((tag) => /bill-select-wrap/.test(tag))).toHaveLength(2);
    expect(EXPENSE_SELECT.trigger).toMatch(/\[&>span\]:line-clamp-none/);
    // (R17: the building's box as «Έξοδο», by the block's rule)
    expect(text).toMatch(/\n {2}button\.bill-select-wrap > span \{\n {4}overflow: visible;\n {4}display: block;\n {4}-webkit-box-orient: horizontal;\n {4}-webkit-line-clamp: none;\n {2}\}/);
  });
  it("R9: the recorded card's file name wraps, shown whole, and never sets the card's width", async () => {
    // eslint-disable-next-line global-require
    const ImportedBillCard = require('../components/buildings/ImportedBillCard').default;
    const long = 'tb_λογαριασμος_δεη_δεκεμβριος_2026_οδος_αλφα_9_σαρωση_01.pdf';
    await act(async () =>
      root.render(
        <ImportedBillCard
          bill={{ uid: `0:${long}`, filename: long, provider: 'deh', term: 2026050100, amount: 80, buildingId: 'b1', expenseName: 'ΔΟΚΙΜΗ Ρεύμα' }}
          building={mockBuildings[0]}
        />
      )
    );
    const name = [...host.querySelectorAll('[data-cy="importedBill"] div')].find(
      (d) => d.textContent === long && d.children.length === 0
    );
    expect(name.getAttribute('title')).toBe(long);
    // today's utilities and the class of the block's rule that wraps it (R17)
    expect(name.className).toBe('bill-file-name truncate text-sm font-medium');
    expect(fileNameRule()).toBe('overflow: visible; text-overflow: clip; white-space: normal; contain: inline-size; overflow-wrap: anywhere;');
  });
  it('R10: the QR is square, 10rem, never wider than its card; its caption and its line with it', async () => {
    const PNG = 'iVBORw0KGgo=';
    await openWindow([{ ...accepted, parsed: { ...accepted.parsed, irisCodeBase64: PNG, paymentCodeKind: 'qr' } }]);
    const qr = host.querySelector('img[src^="data:image/png"]');
    expect(qr.className.split(/\s+/)).toEqual(expect.arrayContaining(['bill-read-qr', 'size-40']));
    expect(blockRule('img.bill-read-qr')).toBe('height: auto; max-width: 100%; aspect-ratio: 1 / 1;');
    // the caption: at most 10rem, never a fixed 10rem that holds the card wider than its window
    const caption = qr.nextElementSibling;
    expect(caption.className.split(/\s+/)).toEqual(expect.arrayContaining(['bill-read-qr-caption', 'w-40']));
    expect(blockRule('div.bill-read-qr-caption')).toBe('width: auto; max-width: 10rem;');
  });
  it('R17 B: the amount box is ONE rule: today\'s padding where its group fits, at every text size; where it gives way the room for what is typed stays 5.25rem, unrounded or rounded', async () => {
    const { inside } = supportsBlock();
    // the group may run 0.75rem past its list; the «€» is 1ch of tabular figures (the padding's arithmetic)
    expect(blockRule('span.bill-amount-group')).toBe('flex-shrink: 0; width: max-content; max-width: calc(100% + 0.75rem);');
    expect(blockRule('span.bill-amount-euro')).toBe('flex-shrink: 0; width: 1ch; font-variant-numeric: tabular-nums;');
    // in order: the base (the element's utilities: today's 7rem and 0.875rem), the padding unrounded,
    // then the rounded one (a later rule of a browser with round())
    const base = declarations(blockRule('input.bill-amount-box'));
    const m = /\n {2}@supports \(padding: round\(down, 1px, 1px\)\) \{\n {4}input\.bill-amount-box \{\n([^}]*)\n {4}\}\n {2}\}/.exec(inside);
    expect(m).not.toBeNull();
    expect(inside.indexOf('\n  input.bill-amount-box {')).toBeLessThan(m.index);
    const rounded = declarations(m[1].split('\n').map((l) => l.trim()).join(' '));
    expect([base['flex-shrink'], base['min-width']]).toEqual(['1', '5.375rem']);
    expect(`${base['padding-left']} ${base['padding-right']}`).not.toMatch(/round\(/);
    expect(Object.keys(rounded)).toEqual(['padding-left', 'padding-right']);
    const pads = (d, at) => [cssPx(d['padding-left'], base, at), cssPx(d['padding-right'], base, at)];
    for (const R of [16, 17.6, 20, 24, 28, 32]) {
      // a ch of text-sm's tabular figures (any figure: not one the arithmetic may count on)
      const C = R * 0.875 * 0.6071;
      // the group fits: the box is 7rem; its group's width as layout sums it (to 1/64px)
      for (const jitter of [0, 1 / 64, -1 / 64, 3 / 64, -3 / 64]) {
        const at = { R, C, G: 7 * R + 0.375 * R + C + jitter };
        for (const d of [base, rounded]) expect([R, jitter, ...pads(d, at)]).toEqual([R, jitter, 0.875 * R, 0.875 * R]);
      }
      // the group gives way: the box from 7rem down to its floor
      for (let box = 7 * R - 0.05; box >= 5.375 * R; box -= R / 16 + 0.013) {
        const at = { R, C, G: box + 0.375 * R + C };
        const [l, r] = pads(base, at);
        expect([R, box, Math.abs(box - l - r - 5.25 * R) < 1e-9]).toEqual([R, box, true]);
        // the left one gives first
        if (box >= 6.1875 * R) expect([R, box, r]).toEqual([R, box, 0.875 * R]);
        const [rl, rr] = pads(rounded, at);
        expect([R, box, box - rl - rr >= 5.25 * R - 1e-9, Number.isInteger(rl), Number.isInteger(rr), rl >= 0, rr >= 0]).toEqual([R, box, true, true, true, true, true]);
        expect([R, box, rl <= l + 0.01, rr <= r + 0.01]).toEqual([R, box, true, true]);
      }
    }
    // the elements: today's utilities and the rule's classes
    await bell(bellItem('eydap'));
    for (const box of [amountBox(), priorBox()]) {
      expect(box.className.split(/\s+/)).toEqual(expect.arrayContaining(['bill-amount-box', 'w-28', 'shrink-0']));
      expect(box.parentElement.className).toBe('bill-amount-group flex w-max shrink-0 items-center gap-1.5');
    }
    await act(async () => root.unmount());
    root = createRoot(host);
    await openWindow([accepted]);
    const read = host.querySelector('input[aria-label="Ποσό"]');
    expect(read.className.split(/\s+/)).toEqual(expect.arrayContaining(['bill-amount-box', 'w-28']));
    expect([read.parentElement.className, read.nextElementSibling.className]).toEqual([
      'bill-amount-group flex items-center gap-1.5',
      'bill-amount-euro text-muted-foreground'
    ]);
  });
  it('R21 B: no rule of the block depends on its place in the sheet: each is more specific than every utility its element carries for the same property', () => {
    const { inside } = supportsBlock();
    // specificity [ids, classes/attributes/pseudo-classes, elements] of a selector as the sheet writes it
    const specificity = (sel) => {
      let a = 0, b = 0, c = 0;
      const plain = sel.replace(/\\./g, '_').replace(/:not\(([^)]*)\)/g, (_, x) => ' ' + x);
      for (const part of plain.split(/[\s>+~,()]+/).filter(Boolean)) {
        a += (part.match(/#/g) || []).length;
        b += (part.match(/\.[^.#:[\]]+|\[[^\]]*\]|:(?!:)[a-z-]+/g) || []).length;
        if (/^[a-z]/i.test(part)) c += 1;
      }
      return [a, b, c];
    };
    const more = (x, y) => x[0] !== y[0] ? x[0] > y[0] : x[1] !== y[1] ? x[1] > y[1] : x[2] > y[2];
    // what the block sets on an element that also carries a utility for the same property (the
    // utility as the compiled sheet writes its selector); the block's selector read from the sheet
    const PAIRS = [
      ['button.bill-select-wrap > span', ['.\\[\\&\\>span\\]\\:line-clamp-1>span']],
      ['button.bill-select-wrap', ['.h-10', '.py-2']],
      ['button.bill-create-wrap', ['.h-8', '.whitespace-nowrap']],
      ['.bill-read-row > .bill-read-fields', ['.flex-1']],
      ['.bill-read-row > .bill-read-barcode', ['.w-full', '.sm\\:w-72']],
      ['img.bill-read-qr', ['.size-40']],
      ['div.bill-read-qr-caption', ['.w-40']],
      ['div.bill-file-name', ['.truncate']],
      ['span.bill-amount-group', ['.w-max', '.shrink-0']],
      ['span.bill-amount-euro', ['.shrink-0']],
      ['input.bill-amount-box', ['.shrink-0', '.px-3\\.5']],
      ['.bill-read-list > .bill-read-period', ['.whitespace-nowrap', '.max-\\[435px\\]\\:\\[\\&_dd\\]\\:whitespace-normal dd']],
      ['.bill-read-list > .bill-read-supply', ['.whitespace-nowrap', '.max-\\[435px\\]\\:\\[\\&_dd\\]\\:whitespace-normal dd']]
    ];
    for (const [selector, utilities] of PAIRS) {
      expect([selector, inside.includes(`\n  ${selector} {`) || inside.includes(`\n    ${selector} {`)]).toEqual([selector, true]);
      for (const u of utilities) expect([selector, u, more(specificity(selector), specificity(u))]).toEqual([selector, u, true]);
    }
    // the one-class selectors that tied (and lost to the later utility) are gone
    expect(inside).not.toMatch(/\n {2,4}\.bill-(select-wrap|read-qr|read-qr-caption|file-name|amount-group|amount-euro|amount-box|read-fields|read-barcode)( > span)? \{/);
  });
  it("R24: «Δημιουργία νέας δαπάνης» may wrap only in a window narrower than the narrowest at the default text size (19.875rem: the window on a 320px screen)", () => {
    const { inside } = supportsBlock();
    // the upload window's own width on a 320px screen at 100 %: its content box, measured in Chromium
    const WINDOW_AT_320_PX = 318;
    const m = /\n {2}@container billwindow \(width < ([\d.]+)rem\) \{\n {4}button\.bill-create-wrap \{\n([^}]*)\n {4}\}\n {2}\}/.exec(inside);
    expect(m).not.toBeNull();
    expect(Number(m[1])).toBe(WINDOW_AT_320_PX / 16);
    expect(m[2].split('\n').map((l) => l.trim()).join(' ')).toBe('height: auto; min-height: 2rem; white-space: normal;');
    // nowhere else: the button wraps under that query only
    expect(inside.match(/button\.bill-create-wrap/g)).toHaveLength(1);
  });
  it("R17 A: a browser without container queries draws today's card: CARD-ZOOM is one block of the sheet, its classes have no rule outside it, every element keeps today's utilities", async () => {
    const { inside, outside } = supportsBlock();
    expect(inside.length).toBeGreaterThan(2000);
    const rules = outside.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(rules).not.toMatch(/\.bill-|billwindow|billfields|inboxBillCard|overflow-wrap|margin-right: -/);
    // outside, of container queries only today's R12 rules (which such a browser never applies, as today)
    expect(rules.match(/@container[^{]*\{\s*[^{]*\{/g).every((r) => /\.typed-amounts > \[data-typed-row\]/.test(r))).toBe(true);
    expect(rules).not.toMatch(/container(-type)?:/);
    // today's utilities (nas 5cb1e4c9) on every element the block gives a class to
    const TODAY = {
      'bill-read-row': ['flex flex-col gap-4 sm:flex-row sm:items-start'],
      'bill-read-barcode': ['w-full shrink-0 sm:w-72'],
      'bill-read-qr': ['size-40 rounded border border-border bg-white p-2'],
      'bill-read-qr-caption': ['mt-1 w-40 text-center text-[0.6875rem] leading-tight text-muted-foreground', 'w-40'],
      'bill-read-fields': ['min-w-0 flex-1'],
      'bill-fields-stacked': ['min-w-0 flex-1'],
      'bill-read-list': [
        'typed-amounts grid grid-cols-[max-content_1fr] items-baseline gap-x-3 gap-y-1.5 text-sm',
        'grid grid-cols-[max-content_1fr] items-baseline gap-x-3 gap-y-1.5 text-sm'
      ],
      'bill-read-supply': ['min-w-0 whitespace-nowrap font-mono text-xs tabular-nums'],
      'bill-read-period': ['min-w-0 whitespace-nowrap tabular-nums'],
      'bill-amount-group': ['flex w-max shrink-0 items-center gap-1.5', 'flex items-center gap-1.5'],
      'bill-amount-euro': ['shrink-0 text-muted-foreground', 'text-muted-foreground'],
      'bill-file-name': ['truncate text-sm font-medium']
    };
    const seen = new Set();
    const check = () => {
      for (const el of host.querySelectorAll('[class*="bill-"]')) {
        const own = el.className.split(/\s+/).filter((c) => /^bill-(read|amount|file|fields)/.test(c));
        if (own.length === 0) continue;
        expect(own).toHaveLength(1);
        const rest = el.className.split(/\s+/).filter((c) => c !== own[0]).join(' ');
        seen.add(own[0]);
        // the box: the Input's own classes with today's; the others exactly today's
        if (own[0] === 'bill-amount-box') expect([own[0], rest]).toEqual([own[0], expect.stringMatching(/(^| )h-8 w-28 (shrink-0 )?text-sm tabular-nums$/)]);
        else expect([own[0], TODAY[own[0]].includes(rest)]).toEqual([own[0], true]);
      }
    };
    const withCode = { irisCodeBase64: 'iVBORw0KGgo=' };
    for (const results of [
      [typedResult('deh', { parsed: { provider: 'deh', ...READ, warnings: [], ...withCode, paymentCodeKind: 'qr' } })],
      [{ ...accepted, parsed: { ...accepted.parsed, ...withCode, paymentCodeKind: 'barcode' } }],
      [typedResult('eydap')]
    ]) {
      await openWindow(results);
      check();
      await act(async () => root.unmount());
      root = createRoot(host);
    }
    await bell(bellItem('eydap'));
    check();
    expect([...seen].sort()).toEqual(Object.keys(TODAY).filter((k) => k !== 'bill-amount-box').concat('bill-amount-box').sort());
    // the building's box: today's trigger (no class of its own), and the block's class
    const dialog = require('fs').readFileSync(require('path').join(__dirname, '../components/buildings/BillImportDialog.js'), 'utf8');
    expect(dialog.match(/<SelectTrigger className="bill-select-wrap">/g)).toHaveLength(2);
  });
  it("R2: the card's file name wraps, shown whole, and never sets the card's width", async () => {
    const long = 'tb_λογαριασμος_δεη_δεκεμβριος_2026_οδος_αλφα_9_σαρωση_01.pdf';
    await openWindow([{ ...accepted, filename: long }]);
    const name = [...host.querySelectorAll('[data-cy="billImportCard"] div')].find(
      (d) => d.textContent === long && d.children.length === 0
    );
    expect(name).toBeDefined();
    expect(name.getAttribute('title')).toBe(long);
    // today's utilities and the class of the block's rule that wraps it (R17)
    expect(name.className).toBe('bill-file-name truncate text-sm font-medium');
    expect(fileNameRule()).toBe('overflow: visible; text-overflow: clip; white-space: normal; contain: inline-size; overflow-wrap: anywhere;');
  });
});
// R15, R16 (review of AMOUNT-G-2, third look)
describe('R15: a card to type keeps its boxes whole beside its payment code; R16: any language has a rule', () => {
  const fs = require('fs');
  const path = require('path');
  const css = () => fs.readFileSync(path.join(__dirname, '../styles/globals.css'), 'utf8');
  const withCode = (kind) => ({ irisCodeBase64: 'iVBORw0KGgo=', paymentCodeKind: kind });
  it("CARD-ZOOM: the code above: every window card with a code wraps its row by the fields' own width; the bell is stacked, its list the container of its rule", async () => {
    const rowOf = () => host.querySelector('img[src^="data:image/png"]')?.closest('div').parentElement;
    const fieldsOf = () => host.querySelector('dl.bill-read-list').parentElement;
    const WRAPS = 'bill-read-row flex flex-col gap-4 sm:flex-row sm:items-start';
    for (const results of [
      [typedResult('deh', { parsed: { provider: 'deh', ...READ, warnings: [], ...withCode('barcode') } })],
      [typedResult('deh', { parsed: { provider: 'deh', ...READ, warnings: [], ...withCode('qr') } })],
      [{ ...accepted, parsed: { ...accepted.parsed, ...withCode('barcode') } }],
      [{ ...accepted, parsed: { ...accepted.parsed, ...withCode('qr') } }]
    ]) {
      await openWindow(results);
      expect(rowOf().className).toBe(WRAPS);
      // the fields' basis is their own width, their widest row in the language shown: they go under
      // the code exactly when they would not fit beside it (no number); they grow to fill the line
      expect(fieldsOf().className.split(/\s+/)).toEqual(
        expect.arrayContaining(['bill-read-fields', 'min-w-0', 'flex-1'])
      );
      expect(fieldsOf().className).not.toMatch(/bill-fields-stacked/);
      await act(async () => root.unmount());
      root = createRoot(host);
    }
    // the barcode: the row's width, at most 18rem (a fixed 18rem held a narrow window wider than the
    // screen; its picture's own width must not size the window)
    await openWindow([{ ...accepted, parsed: { ...accepted.parsed, ...withCode('barcode') } }]);
    expect(host.querySelector('img[src^="data:image/png"]').parentElement.className).toBe(
      'bill-read-barcode w-full shrink-0 sm:w-72'
    );
    // (the block's rules: from 640px the row wraps, the fields' basis their own width, the barcode at most 18rem)
    expect(supportsBlock().inside).toMatch(
      /\n {2}@media \(width >= 640px\) \{\n {4}\.bill-read-row \{\n {6}flex-wrap: wrap;\n {4}\}\n {4}\.bill-read-row > \.bill-read-fields \{\n {6}flex-basis: auto;\n {4}\}\n(?: {4}\/\*[^*]*\*\/\n| {5}[^\n]*\*\/\n)*[^]*?\.bill-read-row > \.bill-read-barcode \{\n {6}width: 100%;\n {6}max-width: 18rem;\n {4}\}\n {2}\}/
    );
    // the window's rules by threshold (R15) are gone
    expect(host.innerHTML).not.toMatch(/typed-card-|data-typed-code/);
    // the bell (always stacked): its list is the container of the rule that puts labels above values
    await act(async () => root.unmount());
    root = createRoot(host);
    await bell(bellItem('deh', withCode('qr')));
    expect(rowOf().className).toBe('flex flex-col gap-4');
    expect(fieldsOf().className.split(/\s+/)).toEqual(
      expect.arrayContaining(['bill-fields-stacked', 'min-w-0', 'flex-1'])
    );
    expect(host.innerHTML).not.toMatch(/typed-card-|data-typed-code|bill-read-row|bill-read-fields/);
  });
  it('CARD-ZOOM: labels above values: per language, in rem, a threshold that holds the widest label, the gap and the period; at the default size nothing moves in Greek or English', () => {
    const text = css();
    // the window is the container of its list's rule (its width is the drawer's or the dialog's,
    // which no card moves), the bell's list of its own
    expect(text).toMatch(/\n {2}\.bill-import-window \{\n {4}container: billwindow \/ inline-size;\n {2}\}/);
    expect(
      fs.readFileSync(path.join(__dirname, '../components/buildings/BillImportDialog.js'), 'utf8')
    ).toMatch(/className="bill-import-window sm:max-w-3xl"/);
    const rules = cardZoomRules(text);
    // (R3) a rule for EVERY language the app ships (its locales folder), in both containers, and one
    // for any other; Greek below and above 435px
    const shipped = fs
      .readdirSync(path.join(__dirname, '../../locales'))
      .filter((d) => fs.statSync(path.join(__dirname, '../../locales', d)).isDirectory())
      .map((d) => d.split('-')[0]);
    expect(shipped.length).toBeGreaterThanOrEqual(6);
    const want = [];
    for (const c of ['billfields', 'billwindow'])
      for (const l of [...shipped.flatMap((x) => (x === 'el' ? ['el narrow', 'el wide'] : [x])), 'other'])
        want.push(`${c} ${l}`);
    expect(Object.keys(rules).sort()).toEqual(want.sort());
    for (const [key, r] of Object.entries(rules)) {
      // in rem: it follows the text size (a threshold in px would not)
      expect([key, r.at]).toEqual([key, expect.stringMatching(/^\d+(\.\d+)?rem$/)]);
      expect([key, r.body]).toEqual([key, '--bill-read-row: 1 / -1; --bill-read-gap: 0.375rem; --bill-read-wrap: normal;']);
    }
    const at = (key) => parseFloat(rules[key].at);
    // the widest label each list can show (below 435px Greek's «Προηγούμενες οφειλές» wraps at 8rem)
    const widest = (lang, narrow) =>
      Math.max(...Object.entries(LABEL_WIDTHS[lang]).map(([k, [, w]]) => (narrow && k === 'Previous debts' ? Math.min(w, 8) : w)));
    for (const c of ['billfields', 'billwindow'])
      for (const [l, lang, narrow] of [['el narrow', 'el', true], ['el wide', 'el', false], ['de', 'de'], ['en', 'en'], ['es', 'es'], ['fr', 'fr'], ['pt', 'pt']]) {
        const need = AROUND_LIST[c] + widest(lang, narrow) + LIST_GAP + WIDEST_VALUE - INTO_PADDING;
        expect([c, l, at(`${c} ${l}`) >= need]).toEqual([c, l, true]);
      }
    // a language with no rule of its own: the widest of the six
    for (const c of ['billfields', 'billwindow'])
      expect(at(`${c} other`)).toBe(Math.max(...Object.keys(rules).filter((k) => k.startsWith(c)).map(at)));
    // every language the app ships has its labels measured
    expect(Object.keys(LABEL_WIDTHS).sort()).toEqual([...shipped].sort());
    // at the default size (measured, rem): the window's content box on a 390px phone 24.25, on the
    // 640px drawer 39.875; the bell's list on a 390px phone 21.25, from 640px 24.125
    expect([at('billwindow el narrow') <= 24.25, at('billfields el narrow') <= 21.25]).toEqual([true, true]);
    expect([at('billwindow el wide') <= 39.875, at('billfields el wide') <= 24.125]).toEqual([true, true]);
    expect([at('billwindow en') <= 24.25, at('billfields en') <= 21.25]).toEqual([true, true]);
    // the rule's effect: a row of each, the gap between the pairs, the period that may wrap
    expect(text).toMatch(/\.bill-read-list > dt,\n {2}\.bill-read-list > dd:not\(\.col-span-2\) \{\n {4}grid-column: var\(--bill-read-row, auto\);\n {2}\}/);
    expect(blockRule('.bill-read-list > dt:not(:first-child)')).toBe('margin-top: var(--bill-read-gap, 0);');
    expect(blockRule('.bill-read-list > .bill-read-period')).toBe('white-space: var(--bill-read-wrap, nowrap);');
    // R12: never less wrapping than today: the bell's narrow panel lets the period wrap, and no rule
    // holds the supply number on one line
    expect(text).toMatch(
      /\n {2}@media \(width <= 435px\) \{\n {4}\[data-cy='inboxBillCard'\] \.bill-read-list > \.bill-read-period \{\n {6}white-space: normal;\n {4}\}\n {2}\}/
    );
    expect(blockRule('.bill-read-list > .bill-read-supply')).toBe('white-space: normal;');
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

// ── CARD-Q (the owner's three choices of 29/12/2026) ─────────────────────────────────────────────
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
// the amount code of a ΔΕΗ bill that carries 100,00, as the api answers it with its picture
const CODE_100 = { paymentCode: '000000100003', irisCodeBase64: PIXEL, paymentCodeKind: 'barcode', paymentCodeCents: 10000 };
const codeLine = () => $('[data-cy="codeAmount"]')?.textContent ?? null;
const SAID_100 = 'Ο κωδικός πληρωμής αφορά 100,00 €.';
// `a` comes before `b` in the card
const before = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const header = (text) => [...host.querySelectorAll('div')].find((d) => d.textContent === text && d.children.length === 0);
const switches = () => host.querySelectorAll('[role="switch"]');

describe('CARD-Q part 1: the line under the payment code, only when its amount is not the card\'s', () => {
  it('code line, the window\'s card to type: none before an amount is typed; 105,00 over a code of 100,00 says it; 100,00 or a text that is no amount says nothing', async () => {
    await openWindow([typedResult('deh', { parsed: { provider: 'deh', ...READ, ...CODE_100, warnings: [] } })]);
    expect(codeLine()).toBeNull();
    await type(amountBox(), '105,00');
    expect(codeLine()).toBe(SAID_100);
    // under the code, as the code is shown (the code itself unchanged)
    expect($('[data-cy="codeAmount"]').closest('div[class*="shrink-0"]').querySelector('img')).not.toBeNull();
    await type(amountBox(), '100,00');
    expect(codeLine()).toBeNull();
    await type(amountBox(), '100,01');
    expect(codeLine()).toBe(SAID_100);
    await type(amountBox(), '1e2');
    expect(codeLine()).toBeNull();
    await type(amountBox(), '');
    expect(codeLine()).toBeNull();
  });
  it('code line, the window\'s accepted card: none while its box holds the code\'s amount; edited to 105,00 it says it', async () => {
    await openWindow([{ ...accepted, parsed: { ...accepted.parsed, totalAmount: 100, ...CODE_100 } }]);
    expect(codeLine()).toBeNull();
    const box = host.querySelector('input[aria-label="Ποσό"]');
    await type(box, '105,00');
    expect(codeLine()).toBe(SAID_100);
    await type(box, '100,00');
    expect(codeLine()).toBeNull();
  });
  it('code line, the bell\'s accepted card: 110,00 read over a code of 100,00 says it; ΕΥΔΑΠ compares «Ποσό», not the tenants\' share', async () => {
    const readItem = (parsed, extra = {}) =>
      bellItem(parsed.provider, { readReason: undefined, parseError: undefined, parsed: { ...READ, proposedTerm: 2026060100, ...parsed }, ...extra });
    await bell(readItem({ provider: 'deh', totalAmount: 110 }, { irisCodeBase64: PIXEL, paymentCodeKind: 'qr', paymentCodeCents: 10000 }));
    expect(codeLine()).toBe(SAID_100);
    await act(async () => root.unmount());
    root = createRoot(host);
    await bell(readItem({ provider: 'deh', totalAmount: 100 }, { irisCodeBase64: PIXEL, paymentCodeKind: 'qr', paymentCodeCents: 10000 }));
    expect(codeLine()).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await bell(readItem({ provider: 'eydap', totalAmount: 275.87, chargeableAmount: 75.87, priorBalance: 200 }, { irisCodeBase64: PIXEL, paymentCodeKind: 'barcode', paymentCodeCents: 27587 }));
    expect(codeLine()).toBeNull();
  });
  it('code line: no picture, no line (the amount alone says nothing)', async () => {
    await openWindow([typedResult('deh', { parsed: { provider: 'deh', ...READ, paymentCodeCents: 10000, warnings: [] } })]);
    await type(amountBox(), '105,00');
    expect(codeLine()).toBeNull();
  });
});

describe('CARD-Q part 3: the window\'s copy of a bill to type holds no box', () => {
  it('copy box: «Ποσό —», «Δεν διαβάστηκε: το ποσό.» and the copy notice stay; no switch, nothing to record', async () => {
    await openWindow([typedResult('deh', { parsed: { provider: 'deh', ...READ, ...CODE_100, warnings: [] }, copy: true, copyOfTyped: true, existingAmounts: [105], existingAmount: 105 })]);
    expect(host.querySelectorAll('input').length).toBe(0);
    expect(amountBox()).toBeNull();
    expect($('[data-cy="amountNotRead"]').textContent).toBe('Δεν διαβάστηκε: το ποσό.');
    expect($('[data-cy="billCopy"]')).not.toBeNull();
    const amountRow = [...host.querySelectorAll('dt')].find((d) => d.textContent === 'Ποσό');
    expect(amountRow.nextElementSibling.textContent).toBe('—');
    expect(switches().length).toBe(0);
    expect(recordAction()).toBeNull();
    // its code, without an amount on the card: no line
    expect(codeLine()).toBeNull();
    // the large-text rule of a card that carries boxes is not applied to it
    expect(host.innerHTML).not.toMatch(/typed-card-|data-typed-/);
  });
  it('copy box: a copy of a bill to type over a bill without the mark is the same card', async () => {
    await openWindow([typedResult('deh', { copy: true, existingAmounts: [110], existingAmount: 110 })]);
    expect(host.querySelectorAll('input').length).toBe(0);
    expect($('[data-cy="amountNotRead"]')).not.toBeNull();
  });
});

describe('CARD-Q part 2: the copy of a bill recorded with a typed amount and not charged charges it, showing ITS figures', () => {
  const STORED = { totalAmount: 105 };
  const copyOf = (r, figures = STORED) => ({ ...r, copy: true, copyOfTyped: true, copyUncharged: true, storedFigures: figures, existingAmounts: [figures.totalAmount], existingAmount: figures.totalAmount });
  const storedBlock = () => $('[data-cy="storedFigures"]');
  it('stored card, the window, the same photo again: the notices, then «Ποσό 105,00 €», then this file\'s fields («Ποσό —»); no box; the switch; recorded only with it on, the stored figures sent', async () => {
    await openWindow([copyOf(typedResult('deh', { parsed: { provider: 'deh', ...READ, ...CODE_100, warnings: [] } }))]);
    expect($('[data-cy="amountNotRead"]').textContent).toBe('Δεν διαβάστηκε: το ποσό.');
    expect($('[data-cy="billCopy"]').textContent).toBe('Ο λογαριασμός φαίνεται να έχει καταχωρηθεί ήδη');
    expect($('[data-cy="billCopyUncharged"]').textContent).toBe('Ο λογαριασμός έχει καταχωρηθεί χωρίς χρέωση ενοικιαστών.');
    expect(storedBlock().textContent).toBe('Ποσό105,00 €');
    // under the notices, above the section of what was read of THIS file
    expect(before($('[data-cy="billCopyUncharged"]'), storedBlock())).toBe(true);
    expect(before(storedBlock(), header('Από την εικόνα (OCR)'))).toBe(true);
    const fileAmount = [...host.querySelectorAll('dt')].filter((d) => d.textContent === 'Ποσό').at(-1);
    expect(fileAmount.nextElementSibling.textContent).toBe('—');
    expect(host.querySelectorAll('input').length).toBe(0);
    // the code's 100,00 against the STORED 105,00
    expect(codeLine()).toBe(SAID_100);
    expect(switches().length).toBe(1);
    expect(recordAction()).toBeNull();
    await press(switches()[0]);
    expect(recordAction().disabled).toBe(false);
    expect(recordAction().textContent).toBe('Επιβεβαίωση Εισαγωγής (1)');
    mockConfirmBills.mockResolvedValue([{ _id: 'bill-1', totalAmount: 105, buildingId: 'b1', expenseId: 'e2', term: 2026060100, existed: true, chargedStored: true, chargeRequested: true }]);
    await press(recordAction());
    const [bill] = sentBills();
    expect([bill.totalAmount, bill.chargeableAmount, bill.amountTyped, bill.chargeThisMonth]).toEqual([105, undefined, true, true]);
  });
  it('stored card, the window, the document as a text PDF read 110,00: the stored 105,00 above, «Ποσό 110,00 €» of this file read-only, no box; 105,00 sent', async () => {
    const pdf = { ...accepted, filename: 'tb-deh.pdf', parsed: { ...accepted.parsed, totalAmount: 110, textSource: 'pdf-text', proposedTerm: 2026060100, ...CODE_100, paymentCodeKind: 'qr' } };
    await openWindow([copyOf(pdf)]);
    expect(storedBlock().textContent).toBe('Ποσό105,00 €');
    expect(before(storedBlock(), header('Από το κείμενο του PDF'))).toBe(true);
    const fileAmount = [...host.querySelectorAll('dt')].filter((d) => d.textContent === 'Ποσό').at(-1);
    expect(fileAmount.nextElementSibling.textContent).toBe('110,00 €');
    expect(host.querySelectorAll('input').length).toBe(0);
    expect(codeLine()).toBe(SAID_100);
    await press(switches()[0]);
    mockConfirmBills.mockResolvedValue([{ _id: 'bill-1', totalAmount: 105, buildingId: 'b1', expenseId: 'e2', term: 2026060100, existed: true }]);
    await press(recordAction());
    const [bill] = sentBills();
    expect([bill.totalAmount, bill.amountTyped, bill.chargeThisMonth, bill.identityKey]).toEqual([105, undefined, true, accepted.identityKey]);
  });
  it('stored card, the window, ΕΥΔΑΠ: the stored payable and the note of its earlier debts, the stored share sent', async () => {
    await openWindow([copyOf(typedResult('eydap'), { totalAmount: 275.87, chargeableAmount: 85.87, priorBalance: 190 })]);
    expect(storedBlock().textContent).toBe(
      'Ποσό275,87 €Ο λογαριασμός περιλαμβάνει 190,00 € από προηγούμενη περίοδο. Οι ενοικιαστές χρεώνονται μόνο τα 85,87 € της τρέχουσας.'
    );
    expect(priorBox()).toBeNull();
    await press(switches()[0]);
    mockConfirmBills.mockResolvedValue([{ _id: 'bill-1', totalAmount: 275.87, buildingId: 'b1', expenseId: 'e1', term: 2026060100, existed: true }]);
    await press(recordAction());
    const [bill] = sentBills();
    expect([bill.totalAmount, bill.chargeableAmount, bill.amountTyped]).toEqual([275.87, 85.87, true]);
  });
  it('stored card, the window: a copy of a typed bill that IS charged, or of a bill without the mark, is given no stored figures', async () => {
    await openWindow([{ ...typedResult('deh'), copy: true, copyOfTyped: true, existingAmounts: [105] }]);
    expect([storedBlock(), switches().length, recordAction()]).toEqual([null, 0, null]);
    await act(async () => root.unmount());
    root = createRoot(host);
    // an unmarked uncharged bill: nas's «charge later», the card showing the incoming reading
    await openWindow([{ ...accepted, copy: true, copyUncharged: true, existingAmounts: [80] }]);
    expect(storedBlock()).toBeNull();
    expect(host.querySelector('input[aria-label="Ποσό"]').value).toBe('80,00');
  });
  // R1 (the lead's look at the as-built sheet): on a card that shows the stored figures nothing of THIS
  // reading says what the tenants are charged; every other card keeps its note as today
  const EYDAP_READ = { provider: 'eydap', ...READ, totalAmount: 275.87, chargeableAmount: 75.87, priorBalance: 200, textSource: 'pdf-text', proposedTerm: 2026060100 };
  const STORED_EYDAP = { totalAmount: 275.87, chargeableAmount: 85.87, priorBalance: 190 };
  const NOTE_75 = 'Ο λογαριασμός περιλαμβάνει 200,00 € από προηγούμενη περίοδο. Οι ενοικιαστές χρεώνονται μόνο τα 75,87 € της τρέχουσας.';
  // (a figure on its own: «75,87» inside «275,87» is not it)
  const times = (text, part) => (text.match(new RegExp(`(^|[^\\d.])${part}`, 'g')) || []).length;
  it('R1 the window: the ΕΥΔΑΠ copy read 275,87 / 75,87 over a bill typed with 85,87: 75,87 and 200,00 nowhere, 85,87 and 190,00 once', async () => {
    const pdf = { filename: 'tb-eydap.pdf', success: true, match: WATER_MATCH, identityKey: 'A99E90001||2026-05-09|2026-06-09|27587|', parsed: { ...EYDAP_READ, warnings: [{ code: 'prior-balance-included-in-payable' }, { code: 'subtotal-derived-from-breakdown' }] } };
    await openWindow([copyOf(pdf, STORED_EYDAP)]);
    const text = host.textContent;
    expect([times(text, '75,87'), times(text, '200,00'), times(text, '85,87'), times(text, '190,00')]).toEqual([0, 0, 1, 1]);
    expect(storedBlock().textContent).toContain('85,87');
    await press(switches()[0]);
    mockConfirmBills.mockResolvedValue([{ _id: 'bill-1', totalAmount: 275.87, buildingId: 'b1', expenseId: 'e1', term: 2026060100, existed: true }]);
    await press(recordAction());
    expect(sentBills()[0].chargeableAmount).toBe(85.87);
    await act(async () => root.unmount());
    root = createRoot(host);
    // a plain copy of the same reading (a typed bill that was charged): its note as today
    await openWindow([{ ...pdf, copy: true, copyOfTyped: true, existingAmounts: [275.87] }]);
    expect(times(host.textContent, '75,87')).toBeGreaterThan(0);
    expect(host.textContent).toContain('200,00');
  });
  it('R1 the bell: the ΕΥΔΑΠ copy read 275,87 / 75,87 over a bill typed with 85,87: 75,87 and 200,00 nowhere, 85,87 and 190,00 once', async () => {
    const item = bellItem('eydap', {
      readReason: undefined,
      parseError: undefined,
      parsed: EYDAP_READ,
      warnings: [{ level: 'info', code: 'prior-balance-included-in-payable', message: NOTE_75 }]
    });
    await bell(copyOf(item, STORED_EYDAP));
    const text = host.textContent;
    expect([times(text, '75,87'), times(text, '200,00'), times(text, '85,87'), times(text, '190,00')]).toEqual([0, 0, 1, 1]);
    await act(async () => root.unmount());
    root = createRoot(host);
    // the same item as a copy of a bill without the mark (nas's «charge later»): its note as today
    await bell({ ...item, copy: true, copyUncharged: true, existingAmounts: [275.87] });
    expect(host.textContent).toContain(NOTE_75);
  });
  it('nas charge later in the window: the copy of an uncharged bill without the mark, the switch on, sends its own card\'s amount', async () => {
    await openWindow([{ ...accepted, copy: true, copyUncharged: true, existingAmounts: [80] }]);
    expect(storedBlock()).toBeNull();
    await press(switches()[0]);
    mockConfirmBills.mockResolvedValue([{ _id: 'bill-1', totalAmount: 80, buildingId: 'b1', expenseId: 'e2', term: 2026050100, existed: true }]);
    await press(recordAction());
    const [bill] = sentBills();
    expect([bill.totalAmount, bill.amountTyped, bill.chargeThisMonth, bill.identityKey]).toEqual([80, undefined, true, accepted.identityKey]);
  });
  it('stored card, the bell, the same photo again: notices first, then the stored figures, then the picture and this file\'s fields; «Καταχώρηση» only with the switch on, nothing typed sent', async () => {
    await bell(copyOf(bellItem('deh', { irisCodeBase64: PIXEL, paymentCodeKind: 'barcode', paymentCodeCents: 10000 })));
    expect(storedBlock().textContent).toBe('Ποσό105,00 €');
    expect(before($('[data-cy="inboxPartialReason"]'), $('[data-cy="billCopy"]'))).toBe(true);
    expect(before($('[data-cy="billCopyUncharged"]'), storedBlock())).toBe(true);
    expect(before(storedBlock(), host.querySelector('img'))).toBe(true);
    expect(host.querySelectorAll('input').length).toBe(0);
    expect(codeLine()).toBe(SAID_100);
    expect(switches().length).toBe(1);
    expect(bellButton('Καταχώρηση').disabled).toBe(true);
    await press(switches()[0]);
    expect(bellButton('Καταχώρηση').disabled).toBe(false);
    mockConfirmInbox.mockResolvedValue({ _id: 'bill-1', totalAmount: 105, term: 2026060100, existed: true, confirmedAs: 'charged' });
    await press(bellButton('Καταχώρηση'));
    const body = sentFromBell();
    expect([body.chargeThisMonth, 'typedAmount' in body, 'typedPriorBalance' in body, 'totalAmount' in body]).toEqual([true, false, false, false]);
  });
  it('stored card, the bell, the document read 110,00 over a bill typed 105,00: 105,00 under the notices, this file\'s 110,00 below the picture', async () => {
    await bell(
      copyOf(
        bellItem('deh', { readReason: undefined, parseError: undefined, parsed: { provider: 'deh', ...READ, totalAmount: 110, proposedTerm: 2026060100 }, irisCodeBase64: PIXEL, paymentCodeKind: 'qr', paymentCodeCents: 10000 })
      )
    );
    expect(storedBlock().textContent).toBe('Ποσό105,00 €');
    const fileAmount = [...host.querySelectorAll('dt')].filter((d) => d.textContent === 'Ποσό').at(-1);
    expect(fileAmount.nextElementSibling.textContent).toBe('110,00 €');
    expect(before(host.querySelector('img'), fileAmount)).toBe(true);
    expect(codeLine()).toBe(SAID_100);
  });
  it('stored card, the bell, ΕΥΔΑΠ read whole (275,87 / 75,87) over a bill typed with 85,87: the card shows 85,87', async () => {
    await bell(
      copyOf(
        bellItem('eydap', { readReason: undefined, parseError: undefined, parsed: { provider: 'eydap', ...READ, totalAmount: 275.87, chargeableAmount: 75.87, priorBalance: 200, proposedTerm: 2026060100 } }),
        { totalAmount: 275.87, chargeableAmount: 85.87, priorBalance: 190 }
      )
    );
    expect(storedBlock().textContent.replace(/\s/g, ' ')).toBe(
      'Ποσό275,87 €Ο λογαριασμός περιλαμβάνει 190,00 € από προηγούμενη περίοδο. Οι ενοικιαστές χρεώνονται μόνο τα 85,87 € της τρέχουσας.'
    );
    expect(switches().length).toBe(1);
  });
  // CARD-Q R2 (the lead's ruling on the first review): the charge is bound to what the card showed: the
  // offer of the stored bill (its id and figures) goes back with the confirm, unchanged; a card whose
  // stored bill is no longer as shown is refused (`outdated`): no sentence, the card drawn again
  const OFFER = { billId: 'bill-typed-1', totalAmount: 105 };
  const OFFER_EYDAP = { billId: 'bill-typed-2', ...STORED_EYDAP };
  const OUTDATED = { saveFailed: true, status: 409, outdated: true, error: 'the stored bill this card showed is no longer as it showed it' };
  const said = () => [mockToast.error.mock.calls.length, mockToast.warning.mock.calls.length, mockToast.success.mock.calls.length];
  const CHANGED = 'Ο λογαριασμός άλλαξε στο μεταξύ. Ελέγξτε την κάρτα και δοκιμάστε πάλι.';
  it('R2 proof, the window: the stored card sends back the offer it was given, unchanged; a card without one sends none', async () => {
    await openWindow([copyOf(typedResult('deh'), OFFER), accepted]);
    await press(switches()[0]);
    mockConfirmBills.mockResolvedValue([
      { _id: 'bill-typed-1', totalAmount: 105, buildingId: 'b1', expenseId: 'e2', term: 2026060100, existed: true },
      { _id: 'bill-2', totalAmount: 80, buildingId: 'b1', expenseId: 'e2', term: 2026050100 }
    ]);
    await press(recordAction());
    const [stored, other] = sentBills();
    expect([stored.storedFigures, 'storedFigures' in other]).toEqual([OFFER, false]);
  });
  it('R2 proof, the window: a card out of date is asked again: no sentence, the window open on the card as it now is, its switch off', async () => {
    mockToast.warning.mockReset();
    mockToast.success.mockReset();
    await openWindow([copyOf(typedResult('deh'), OFFER)]);
    await press(switches()[0]);
    // the stored bill deleted meanwhile: the file is now a card to type
    mockConfirmBills.mockResolvedValue([OUTDATED]);
    mockParse.mockResolvedValue([typedResult('deh')]);
    await press(recordAction());
    expect(mockParse.mock.calls.length).toBe(2);
    expect(mockParse.mock.calls[1][0].map((f) => f.name)).toEqual(['tb-bill.pdf']);
    // (the owner's sentence, once, where a refused confirm says why)
    expect(mockToast.error.mock.calls.map((c) => c[0])).toEqual([CHANGED]);
    expect(said()).toEqual([1, 0, 0]);
    expect([storedBlock(), !!amountBox(), $('[data-cy="billCopy"]')]).toEqual([null, true, null]);
    expect([...switches()].every((x) => x.getAttribute('aria-checked') === 'false')).toBe(true);
    // corrected meanwhile: the card shows the stored bill's figures now, and sends them
    await act(async () => root.unmount());
    root = createRoot(host);
    await openWindow([copyOf(typedResult('deh'), OFFER)]);
    mockParse.mockResolvedValue([copyOf(typedResult('deh'), { ...OFFER, totalAmount: 133 })]);
    mockConfirmBills.mockResolvedValue([OUTDATED]);
    await press(switches()[0]);
    await press(recordAction());
    expect(storedBlock().textContent).toBe('Ποσό133,00 €');
    await press(switches()[0]);
    mockConfirmBills.mockResolvedValue([{ _id: 'bill-typed-1', totalAmount: 133, buildingId: 'b1', expenseId: 'e2', term: 2026060100, existed: true }]);
    await press(recordAction());
    expect(sentBills()[0].storedFigures).toEqual({ ...OFFER, totalAmount: 133 });
    expect(said()).toEqual([2, 0, 1]);
  });
  // CARD-Q R7: an out-of-date card never goes on claiming its offer; a batch keeps its results
  it('R7 the window: an out-of-date card whose re-reading fails shows nothing of its offer: the card of a file that could not be read, not confirmable, the failure sentence', async () => {
    await openWindow([copyOf(typedResult('deh'), OFFER)]);
    await press(switches()[0]);
    mockConfirmBills.mockResolvedValue([OUTDATED]);
    mockParse.mockRejectedValueOnce(Object.assign(new Error('503'), { response: { status: 503, data: {} } }));
    await press(recordAction());
    expect(mockParse.mock.calls.length).toBe(2);
    expect([storedBlock(), switches().length, $('[data-cy="billCopyUncharged"]'), amountBox()]).toEqual([null, 0, null, null]);
    expect(host.textContent).not.toContain('105,00');
    expect(host.textContent).toContain('Μη αναγνώσιμο');
    expect(mockToast.error.mock.calls.map((c) => c[0])).toEqual(['Αποτυχία ανάλυσης PDF λογαριασμών']);
    expect(recordAction()).toBeNull();
  });
  it('R7 the window: a press of two, one out of date and one recorded and charged: the recorded one\'s results per tenant are shown, above the card asked again', async () => {
    mockToast.success.mockReset();
    await openWindow([copyOf(typedResult('deh'), OFFER), accepted]);
    for (const sw of switches()) await press(sw);
    mockConfirmBills.mockResolvedValue([
      OUTDATED,
      {
        _id: 'bill-2', totalAmount: 80, buildingId: 'b1', expenseId: 'e2', term: 2026050100, chargeRequested: true, charged: true,
        chargeOutcome: [{ propertyId: 'p1', tenantId: 't1', tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ', expenseId: 'e2', term: 2026050100, amount: 80, status: 'billed', billedTerm: 2026050100, billedAmount: 80 }]
      }
    ]);
    mockParse.mockResolvedValue([typedResult('deh')]);
    await press(recordAction());
    const done = $('[data-cy="billImportResult"]');
    expect(!!done).toBe(true);
    expect(done.textContent).toContain('tb-accepted.png');
    expect(done.textContent).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
    // the out-of-date one asked again, as it now is (a card to type), nothing of its offer
    expect([storedBlock(), !!amountBox()]).toEqual([null, true]);
    expect(mockToast.error.mock.calls.map((c) => c[0])).toEqual([CHANGED]);
  });
  it('the owner\'s sentence, the window: once a press for two out-of-date cards read again; never for a refusal that is not one, nor for a success', async () => {
    mockToast.warning.mockReset();
    mockToast.success.mockReset();
    await openWindow([copyOf(typedResult('deh'), OFFER), copyOf({ ...typedResult('eydap'), filename: 'tb-eydap2.png' }, OFFER_EYDAP)]);
    for (const sw of switches()) await press(sw);
    mockConfirmBills.mockResolvedValue([OUTDATED, OUTDATED]);
    mockParse.mockResolvedValue([typedResult('deh'), typedResult('eydap')]);
    await press(recordAction());
    expect(mockToast.error.mock.calls.map((c) => c[0])).toEqual([CHANGED]);
    // a plain copy refused (409, not out of date): its own sentences, not this one
    await act(async () => root.unmount());
    root = createRoot(host);
    mockToast.error.mockReset();
    await openWindow([accepted]);
    mockConfirmBills.mockResolvedValue([{ saveFailed: true, status: 409, el: true, copyOf: 'bill-1', error: 'Ο λογαριασμός αυτός έχει ήδη καταχωρηθεί για τον Μάιο 2026.' }]);
    await press(recordAction());
    expect(mockToast.error.mock.calls.map((c) => c[0])).toEqual(['Ο λογαριασμός αυτός έχει ήδη καταχωρηθεί για τον Μάιο 2026.']);
    // a success: not this one
    await act(async () => root.unmount());
    root = createRoot(host);
    mockToast.error.mockReset();
    await openWindow([copyOf(typedResult('deh'), OFFER)]);
    await press(switches()[0]);
    mockConfirmBills.mockResolvedValue([{ _id: 'bill-typed-1', totalAmount: 105, buildingId: 'b1', expenseId: 'e2', term: 2026060100, existed: true }]);
    await press(recordAction());
    expect(mockToast.error.mock.calls.length).toBe(0);
  });
  // CARD-Q R11 (the third review): the owner's sentence only when a card WAS read again, and closed by the next press
  const NOT_READ = { filename: 'tb-deh.png', success: false, error: 'OCR no text' };
  it('R11 the window: a re-reading that answers 200 with that file not read (`success: false`): the card of a file that could not be read, no owner\'s sentence; with another card read again, the sentence once', async () => {
    await openWindow([copyOf(typedResult('deh'), OFFER)]);
    await press(switches()[0]);
    mockConfirmBills.mockResolvedValue([OUTDATED]);
    mockParse.mockResolvedValue([NOT_READ]);
    await press(recordAction());
    expect(mockParse.mock.calls.length).toBe(2);
    expect([storedBlock(), switches().length, amountBox(), recordAction()]).toEqual([null, 0, null, null]);
    expect(host.textContent).toContain('Μη αναγνώσιμο');
    expect(host.textContent).not.toContain('105,00');
    expect(mockToast.error.mock.calls.map((c) => c[0])).toEqual([]);
    // two out of date in one press, one read again and one not: one sentence (a card WAS read again)
    await act(async () => root.unmount());
    root = createRoot(host);
    await openWindow([copyOf(typedResult('deh'), OFFER), copyOf({ ...typedResult('eydap'), filename: 'tb-eydap2.png' }, OFFER_EYDAP)]);
    for (const sw of switches()) await press(sw);
    mockConfirmBills.mockResolvedValue([OUTDATED, OUTDATED]);
    mockParse.mockResolvedValue([NOT_READ, typedResult('eydap')]);
    await press(recordAction());
    expect(mockToast.error.mock.calls.map((c) => c[0])).toEqual([CHANGED]);
    expect(host.textContent).toContain('Μη αναγνώσιμο');
    expect(!!amountBox()).toBe(true);
  });
  it('R11 the window: the owner\'s sentence is closed by the next press of the record action: one message a press, none left behind a success', async () => {
    mockToast.success.mockReset();
    await openWindow([copyOf(typedResult('deh'), OFFER), copyOf({ ...typedResult('eydap'), filename: 'tb-eydap2.png' }, OFFER_EYDAP)]);
    for (const sw of switches()) await press(sw);
    mockConfirmBills.mockResolvedValue([OUTDATED, OUTDATED]);
    // corrected meanwhile, both: the cards show the stored figures now
    mockParse.mockResolvedValue([
      copyOf(typedResult('deh'), { ...OFFER, totalAmount: 133 }),
      copyOf({ ...typedResult('eydap'), filename: 'tb-eydap2.png' }, { ...OFFER_EYDAP, chargeableAmount: 90.87, priorBalance: 185 })
    ]);
    await press(recordAction());
    expect(mockToast.error.mock.calls.map((c) => c[0])).toEqual([CHANGED]);
    const shownAs = mockToast.error.mock.calls[0][1]?.id;
    expect([shownAs !== undefined, mockToast.dismiss.mock.calls.length]).toEqual([true, 0]);
    for (const sw of switches()) await press(sw);
    mockConfirmBills.mockResolvedValue([
      { _id: 'bill-typed-1', totalAmount: 133, buildingId: 'b1', expenseId: 'e2', term: 2026060100, existed: true },
      { _id: 'bill-typed-2', totalAmount: 275.87, buildingId: 'b1', expenseId: 'e1', term: 2026060100, existed: true }
    ]);
    await press(recordAction());
    // closed as the record action was pressed, before the request went
    expect(mockToast.dismiss.mock.calls).toEqual([[shownAs]]);
    expect(mockToast.dismiss.mock.invocationCallOrder[0]).toBeLessThan(mockConfirmBills.mock.invocationCallOrder.at(-1));
    expect([mockToast.error.mock.calls.length, mockToast.success.mock.calls.length]).toEqual([1, 1]);
  });
  // CARD-Q R12: what a press recorded comes FIRST, above the cards it left; a press that leaves none: the result screen
  it('R12 the window: a press that recorded one bill and left one card: the recorded bill\'s file and tenants above the card that remains; a press that leaves none: the result screen alone', async () => {
    await openWindow([copyOf(typedResult('deh'), OFFER), accepted]);
    for (const sw of switches()) await press(sw);
    const recorded = {
      _id: 'bill-2', totalAmount: 80, buildingId: 'b1', expenseId: 'e2', term: 2026050100, chargeRequested: true, charged: true,
      chargeOutcome: [{ propertyId: 'p1', tenantId: 't1', tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ', expenseId: 'e2', term: 2026050100, amount: 80, status: 'billed', billedTerm: 2026050100, billedAmount: 80 }]
    };
    mockConfirmBills.mockResolvedValue([OUTDATED, recorded]);
    mockParse.mockResolvedValue([typedResult('deh')]);
    await press(recordAction());
    const done = $('[data-cy="billImportResult"]');
    const cards = host.querySelectorAll('[data-cy="billImportCard"]');
    expect([!!done, cards.length]).toEqual([true, 1]);
    expect([done.textContent.includes('tb-accepted.png'), done.textContent.includes('ΔΟΚΙΜΗ ΑΛΦΑ')]).toEqual([true, true]);
    expect(before(done, cards[0])).toBe(true);
    // the same press with no card left: the result screen, no card
    await act(async () => root.unmount());
    root = createRoot(host);
    await openWindow([accepted]);
    await press(switches()[0]);
    mockConfirmBills.mockResolvedValue([recorded]);
    await press(recordAction());
    expect([!!$('[data-cy="billImportResult"]'), host.querySelectorAll('[data-cy="billImportCard"]').length, !!$('[data-cy="closeBillImport"]')]).toEqual([true, 0, true]);
  });
  // CARD-Q R14 (the fourth review): the block lists EVERY bill the press recorded, charged or not, drawn as the
  // result screen draws an uncharged bill (its file, provider · month · amount, the expense; no tenant line)
  const accepted2 = {
    ...accepted,
    filename: 'tb-accepted2.png',
    parsed: { ...accepted.parsed, provider: 'eydap', billingId: 'A99E90002', totalAmount: 60 },
    match: WATER_MATCH,
    identityKey: 'A99E90002||2026-05-09|2026-06-09|6000|'
  };
  it('R14 the window: a press that recorded one bill with its switch off and left one card: «1 καταχωρήθηκε», its file and expense, no tenant line, above the card that remains', async () => {
    await openWindow([copyOf(typedResult('deh'), OFFER), accepted]);
    // the copy's switch on (it records only so); the other bill's left off
    await press(switches()[0]);
    mockConfirmBills.mockResolvedValue([OUTDATED, { _id: 'bill-2', totalAmount: 80, buildingId: 'b1', expenseId: 'e2', term: 2026050100 }]);
    mockParse.mockResolvedValue([typedResult('deh')]);
    await press(recordAction());
    expect(sentBills().map((b) => b.chargeThisMonth)).toEqual([true, false]);
    const done = $('[data-cy="billImportResult"]');
    const cards = host.querySelectorAll('[data-cy="billImportCard"]');
    expect([!!done, cards.length]).toEqual([true, 1]);
    const text = done.textContent;
    expect([text.includes('1 καταχωρήθηκε'), text.includes('tb-accepted.png'), text.includes('ΔΟΚΙΜΗ Ρεύμα'), text.includes('80,00 €')]).toEqual([true, true, true, true]);
    expect([done.querySelectorAll('[data-cy="importedBill"]').length, done.querySelectorAll('[data-cy="importedBillCharge"]').length]).toEqual([1, 0]);
    expect(before(done, cards[0])).toBe(true);
  });
  it('R14 the window: a press that recorded two bills, one charged and one with its switch off, and left one card: both listed, the charged one with its tenant lines', async () => {
    await openWindow([copyOf(typedResult('deh'), OFFER), accepted, accepted2]);
    await press(switches()[0]);
    await press(switches()[1]);
    mockConfirmBills.mockResolvedValue([
      OUTDATED,
      {
        _id: 'bill-2', totalAmount: 80, buildingId: 'b1', expenseId: 'e2', term: 2026050100, chargeRequested: true, charged: true,
        chargeOutcome: [{ propertyId: 'p1', tenantId: 't1', tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ', expenseId: 'e2', term: 2026050100, amount: 80, status: 'billed', billedTerm: 2026050100, billedAmount: 80 }]
      },
      { _id: 'bill-3', totalAmount: 60, buildingId: 'b1', expenseId: 'e1', term: 2026050100 }
    ]);
    mockParse.mockResolvedValue([typedResult('deh')]);
    await press(recordAction());
    expect(sentBills().map((b) => b.chargeThisMonth)).toEqual([true, true, false]);
    const done = $('[data-cy="billImportResult"]');
    const listed = [...done.querySelectorAll('[data-cy="importedBill"]')];
    expect(done.textContent.includes('2 καταχωρήθηκαν')).toBe(true);
    expect(listed.map((b) => [b.textContent.includes('tb-accepted.png'), b.textContent.includes('tb-accepted2.png'), b.querySelectorAll('[data-cy="importedBillCharge"]').length]).sort()).toEqual([[false, true, 0], [true, false, 1]]);
    expect(before(done, $('[data-cy="billImportCard"]'))).toBe(true);
  });
  it('R3, the window: a note built from typed figures is shown only while its boxes are: the card asked again as a copy that charges the stored bill says only the stored note', async () => {
    await openWindow([typedResult('eydap')]);
    await type(amountBox(), '275,87');
    await type(priorBox(), '200,00');
    expect(times(host.textContent, '75,87')).toBe(1);
    mockConfirmBills.mockResolvedValue([OUTDATED]);
    mockParse.mockResolvedValue([copyOf(typedResult('eydap'), OFFER_EYDAP)]);
    await press(recordAction());
    const text = host.textContent;
    expect([amountBox(), times(text, '75,87'), times(text, '200,00'), times(text, '85,87'), times(text, '190,00')]).toEqual([null, 0, 0, 1, 1]);
  });
  it('R2 proof, the bell: the stored card sends back the offer it was given, unchanged; an out-of-date card: no sentence, its switch off, the list asked again', async () => {
    await bell(copyOf(bellItem('deh'), OFFER));
    await press(switches()[0]);
    mockConfirmInbox.mockRejectedValueOnce(
      Object.assign(new Error('409'), { response: { status: 409, data: { status: 409, message: OUTDATED.error, outdated: true } } })
    );
    await press(bellButton('Καταχώρηση'));
    expect(sentFromBell().storedFigures).toEqual(OFFER);
    expect(host.textContent).not.toContain('Αποτυχία');
    expect(host.textContent).not.toContain(OUTDATED.error);
    // (R7: its offer and its switch no more; nothing to record until the list is read again)
    expect([storedBlock(), switches().length]).toEqual([null, 0]);
    expect(bellButton('Καταχώρηση').disabled).toBe(true);
    // a card without the offer sends none
    await act(async () => root.unmount());
    root = createRoot(host);
    await bell(bellItem('deh'));
    await type(amountBox(), '110,00');
    mockConfirmInbox.mockResolvedValue({ _id: 'bill-1', totalAmount: 110, term: 2026060100 });
    await press(bellButton('Καταχώρηση'));
    expect('storedFigures' in sentFromBell()).toBe(false);
  });
  it('R7 the bell: from the `outdated` answer on, no stored figures and no switch; its list not read again: the card of a bill that could not be read, «Απόρριψη» only', async () => {
    const client = new QueryClient();
    const item = copyOf(bellItem('deh'), OFFER);
    const draw = () =>
      act(() =>
        root.render(
          <QueryClientProvider client={client}>
            <InboxCard item={item} buildings={mockBuildings} onGone={() => {}} onConfirmed={() => {}} />
          </QueryClientProvider>
        )
      );
    await draw();
    await press(switches()[0]);
    mockConfirmInbox.mockRejectedValueOnce(
      Object.assign(new Error('409'), { response: { status: 409, data: { status: 409, message: OUTDATED.error, outdated: true } } })
    );
    await press(bellButton('Καταχώρηση'));
    // the list not answered yet: the same item, its offer no more
    expect([storedBlock(), switches().length]).toEqual([null, 0]);
    expect(host.textContent).not.toContain('105,00');
    // the list asked again and not read
    await act(async () => {
      client.getQueryCache().build(client, { queryKey: ['inbox'] }).setState({ status: 'error', error: new Error('503'), errorUpdatedAt: Date.now() + 1, fetchStatus: 'idle' });
    });
    await draw();
    expect([storedBlock(), switches().length, bellButton('Καταχώρηση'), !!bellButton('Απόρριψη')]).toEqual([null, 0, undefined, true]);
    expect($('[data-cy="inboxRefusal"]').textContent).toBe('Κάτι πήγε στραβά');
    expect(host.textContent).not.toContain('Ο λογαριασμός άλλαξε στο μεταξύ.');
    expect(host.textContent).not.toContain('105,00');
  });
  it('the owner\'s sentence, the bell: said once the list is read again after `outdated`; not before, not when the list fails, not on another refusal', async () => {
    const client = new QueryClient();
    const item = copyOf(bellItem('deh'), OFFER);
    const draw = (it = item) =>
      act(() =>
        root.render(
          <QueryClientProvider client={client}>
            <InboxCard item={it} buildings={mockBuildings} onGone={() => {}} onConfirmed={() => {}} />
          </QueryClientProvider>
        )
      );
    await draw();
    await press(switches()[0]);
    mockConfirmInbox.mockRejectedValueOnce(
      Object.assign(new Error('409'), { response: { status: 409, data: { status: 409, message: OUTDATED.error, outdated: true } } })
    );
    await press(bellButton('Καταχώρηση'));
    expect(host.textContent).not.toContain(CHANGED);
    // the list read again: the card as it now is (a plain copy of a typed bill), the sentence once
    const now = { ...bellItem('deh'), copy: true, copyOfTyped: true, existingAmounts: [105] };
    await act(async () => {
      client.getQueryCache().build(client, { queryKey: ['inbox'] }).setState({ status: 'success', data: [now], dataUpdatedAt: Date.now() + 1, fetchStatus: 'idle' });
    });
    await draw(now);
    expect(host.textContent.split(CHANGED).length - 1).toBe(1);
    // another refusal (409 of an occupied month): its own sentence only
    await act(async () => root.unmount());
    root = createRoot(host);
    await bell(bellItem('deh'));
    await type(amountBox(), '110,00');
    mockConfirmInbox.mockRejectedValueOnce(
      Object.assign(new Error('409'), { response: { status: 409, data: { status: 409, el: true, message: 'Η δαπάνη «ΔΟΚΙΜΗ Ρεύμα» έχει ήδη λογαριασμό για τον Ιούνιο 2026.' } } })
    );
    await press(bellButton('Καταχώρηση'));
    expect(host.textContent).not.toContain(CHANGED);
  });
  it('R11 the bell: the list read again after `outdated` gives that item as a bill that could not be read: its card of a failure, no owner\'s sentence', async () => {
    const client = new QueryClient();
    const item = copyOf(bellItem('deh'), OFFER);
    const draw = (it = item) =>
      act(() =>
        root.render(
          <QueryClientProvider client={client}>
            <InboxCard item={it} buildings={mockBuildings} onGone={() => {}} onConfirmed={() => {}} />
          </QueryClientProvider>
        )
      );
    await draw();
    await press(switches()[0]);
    mockConfirmInbox.mockRejectedValueOnce(
      Object.assign(new Error('409'), { response: { status: 409, data: { status: 409, message: OUTDATED.error, outdated: true } } })
    );
    await press(bellButton('Καταχώρηση'));
    const unreadable = { ...bellItem('deh'), readReason: undefined, parseError: 'Αποτυχία ανάλυσης λογαριασμού', parsed: { provider: 'deh' } };
    await act(async () => {
      client.getQueryCache().build(client, { queryKey: ['inbox'] }).setState({ status: 'success', data: [unreadable], dataUpdatedAt: Date.now() + 1, fetchStatus: 'idle' });
    });
    await draw(unreadable);
    expect(host.textContent).toContain('Μη αναγνώσιμο');
    expect(host.textContent).toContain('αποτυχία ανάλυσης λογαριασμού');
    expect([storedBlock(), switches().length, bellButton('Καταχώρηση'), host.textContent.includes(CHANGED), host.textContent.includes('105,00')]).toEqual([null, 0, undefined, false, false]);
  });
  it('R3, the bell: a note built from typed figures is shown only while its boxes are: refreshed into the copy that charges the stored bill, 75,87 and 200,00 nowhere', async () => {
    const item = bellItem('eydap');
    await bell(item);
    await type(amountBox(), '275,87');
    await type(priorBox(), '200,00');
    expect(times(host.textContent, '75,87')).toBe(1);
    // the same item listed again: the bill was recorded elsewhere, uncharged, with 190,00 earlier
    await bell(copyOf(item, OFFER_EYDAP));
    const text = host.textContent;
    expect([amountBox(), times(text, '75,87'), times(text, '200,00'), times(text, '85,87'), times(text, '190,00')]).toEqual([null, 0, 0, 1, 1]);
  });
});

describe('CARD-Q: the line in the six languages', () => {
  const fs = require('fs');
  const path = require('path');
  it('«The payment code is for {{amount}}.»: the owner\'s Greek, each language its own sentence, beside «Scan to pay»', () => {
    const said = {};
    for (const lang of ['el', 'en', 'de-DE', 'es-CO', 'fr-FR', 'pt-BR']) {
      const strings = JSON.parse(fs.readFileSync(path.join(__dirname, `../../locales/${lang}/common.json`), 'utf8'));
      const keys = Object.keys(strings);
      expect([lang, keys.indexOf('The payment code is for {{amount}}.')]).toEqual([lang, keys.indexOf('Scan to pay') + 1]);
      said[lang] = strings['The payment code is for {{amount}}.'];
      expect(said[lang]).toContain('{{amount}}');
    }
    expect(said.el).toBe('Ο κωδικός πληρωμής αφορά {{amount}}.');
    expect(new Set(Object.values(said)).size).toBe(6);
  });
});
