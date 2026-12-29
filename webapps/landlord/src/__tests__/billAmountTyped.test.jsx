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
