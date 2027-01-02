/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import PaymentReceiptDialog from '../components/buildings/PaymentReceiptDialog';
import React from 'react';

// MONEY-TEXT (order of 30/12/2026). A receipt's «Ποσό» with a letter or a sign was sent with
// that character stripped out («1o0» recorded a payment of 10,00). It is no amount now, as a
// typed «-5» is: no amount is sent, and the server's refusal is what the window says. The real
// dialog and card, in Greek through the real el strings; the two requests and the file chooser
// are stand-ins (the confirm answers as the api's confirmPayment: 422, its Greek sentence, for a
// payment with no amount above zero). Synthetic data only.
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
    const plural = (key, values) =>
      values.count === 1 && strings[`${key}_one`] ? `${key}_one` : key;
    return {
      lang: 'el',
      t: (key, values = {}) =>
        String(strings[plural(key, values)] || key || '').replace(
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
const mockParse = jest.fn();
const mockConfirm = jest.fn();
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  parsePaymentReceipts: (...a) => mockParse(...a),
  confirmReceiptPayments: (...a) => mockConfirm(...a)
}));
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  setOrganizationId: () => {}
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) => `${value}`
}));
// The file chooser: one button that chooses one invented receipt.
jest.mock('../components/ui/file-drop-zone', () => ({
  __esModule: true,
  default: ({ onFilesChange }) =>
    // eslint-disable-next-line global-require
    require('react').createElement(
      'button',
      {
        type: 'button',
        'data-cy': 'chooseFile',
        onClick: () => onFilesChange([{ name: 'r-over.pdf' }])
      },
      'choose'
    )
}));
jest.mock('sonner', () => ({
  toast: {
    success: jest.fn(),
    info: jest.fn(),
    warning: jest.fn(),
    error: jest.fn()
  }
}));
// eslint-disable-next-line global-require
const mockToast = require('sonner').toast;

// eslint-disable-next-line global-require
const EL = require('../../locales/el/common.json');

const BILL_A = 'aaaaaaaaaaaaaaaaaaaa0001';
const BILL_B = 'aaaaaaaaaaaaaaaaaaaa0002';
const candidate = (billId, expenseName, amount, o = {}) => ({
  kind: 'bill',
  billId,
  buildingId: 'b1',
  buildingName: 'ΔΟΚΙΜΗ ΟΔΟΣ ΓΑΜΑ 11',
  expenseName,
  totalAmount: amount,
  paidSoFar: 0,
  remaining: amount,
  term: 2026120100,
  score: 1,
  matchedOn: [],
  strong: false,
  strongKeys: [],
  proposed: false,
  ...o
});
const answer = (o = {}) => ({
  filename: 'r-over.pdf',
  success: true,
  recognized: {
    amount: 84.5,
    date: '2026-12-22T00:00:00.000Z',
    rfCodes: [],
    ibans: [],
    hasValidLongKey: false,
    invalidLongKeys: []
  },
  ocrText: 'ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ ΑΠΟΔΕΙΞΗ 84,50',
  candidates: [
    candidate(BILL_A, 'ΔΟΚΙΜΗ Ρεύμα αποθήκης', 84.5),
    candidate(BILL_B, 'ΔΟΚΙΜΗ Ρεύμα κλιμακοστασίου', 50)
  ],
  ...o
});
let host;
let root;
const setOpen = jest.fn();
beforeEach(() => {
  mockParse.mockReset();
  mockConfirm.mockReset();
  Object.values(mockToast).forEach((f) => f.mockReset());
  setOpen.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <PaymentReceiptDialog open setOpen={setOpen} building={{ _id: 'b1' }} />
      </QueryClientProvider>
    )
  );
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
const dlg = () => document.querySelector('[role=dialog]');
const click = async (el) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await settle();
};
// NBSP (the money format's) read as a space, as the landlord reads it.
const textOf = (el) => (el ? el.textContent.replace(/\u00a0/g, ' ') : null);
const card = () => dlg().querySelector('[data-cy=receiptCard]');
const line = () => textOf(card().querySelector('[data-cy=receiptAlreadyOn]'));
const noProposal = () =>
  textOf(card().querySelector('[data-cy=receiptNoProposal]'));
const selected = () =>
  [...card().querySelectorAll('[data-cy=receiptCandidate]')].map(
    (b) => b.dataset.selected
  );
const confirmButton = () => dlg().querySelector('[data-cy=confirmPayment]');

async function readAnswer(a) {
  mockParse.mockResolvedValue([a]);
  await click(dlg().querySelector('[data-cy=chooseFile]'));
  await click(dlg().querySelector('[data-cy=parseReceipts]'));
}

// The api's sentence (services/api billmanager.ts confirmPayment) for a payment with no amount.
const NO_AMOUNT =
  'Κάθε πληρωμή πρέπει να έχει ποσό μεγαλύτερο του μηδενός. Συμπληρώστε το ποσό της απόδειξης.';
const serverAnswer = (payments) => {
  if (payments.some((p) => !(Number.isFinite(Number(p?.amount)) && Number(p.amount) > 0))) {
    const error = new Error('422');
    error.response = { status: 422, data: { el: true, message: NO_AMOUNT } };
    return Promise.reject(error);
  }
  return Promise.resolve({
    updated: payments.map((p) => ({ kind: 'bill', billId: p.billId, status: 'partial' }))
  });
};
const amountBox = () => card().querySelector('[data-cy=receiptAmount]');
const typeAmount = async (value) => {
  const box = amountBox();
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  await act(async () => {
    set.call(box, value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
};
/** The receipt read, its bill proposed, «Ποσό» typed, «Καταχώρηση πληρωμής» pressed. */
async function recordWith(typed) {
  mockConfirm.mockReset().mockImplementation(serverAnswer);
  Object.values(mockToast).forEach((f) => f.mockReset());
  const a = answer();
  a.candidates[0].proposed = true;
  await readAnswer(a);
  await typeAmount(typed);
  await click(confirmButton());
  return {
    sent: mockConfirm.mock.calls.map((c) => c[0].map((p) => p.amount)),
    errors: mockToast.error.mock.calls.map((c) => c[0]),
    recorded: mockToast.success.mock.calls.length,
    open: setOpen.mock.calls.filter((c) => c[0] === false).length === 0
  };
}

describe('MONEY-TEXT — a receipt’s «Ποσό» with a letter or a sign is refused as «-5» is', () => {
  it('«-5» today: no amount sent, the server’s sentence, nothing recorded, the window stays', async () => {
    expect(await recordWith('-5')).toEqual({
      sent: [[undefined]],
      errors: [NO_AMOUNT],
      recorded: 0,
      open: true
    });
  });
  it.each(['1o0', '12abc34', '1e2', '12,5o', '84,5ο', '+84,50', '84,50%', '8€4,50', '€€84,50'])(
    '«%s»: the same as «-5»',
    async (typed) => {
      expect(await recordWith(typed)).toEqual({
        sent: [[undefined]],
        errors: [NO_AMOUNT],
        recorded: 0,
        open: true
      });
    }
  );
  it.each([
    ['84,50 €', 84.5],
    ['€ 84,50', 84.5],
    ['1 234,50', 1234.5],
    ['84,50', 84.5]
  ])('«%s» is read as before → %p, recorded', async (typed, n) => {
    const state = await recordWith(typed);
    expect(state.sent).toEqual([[n]]);
    expect(state.recorded).toBe(1);
  });
});

// MONEY-GROUP (order of 02/01/2027): a receipt's «Ποσό» with a broken grouping was sent with
// every dot removed («1.2.3,45» → 123,45). No amount is sent now, as for «-5».
describe('MONEY-GROUP — a receipt’s «Ποσό» with a broken grouping is refused as «-5» is', () => {
  it.each(['1.2.3,45', '8.4,50', '1.2345,6', '0.084,50', '1,2,3.45', '84,5.0'])(
    'MONEY-GROUP «%s»: the same as «-5»',
    async (typed) => {
      expect(await recordWith(typed)).toEqual({
        sent: [[undefined]],
        errors: [NO_AMOUNT],
        recorded: 0,
        open: true
      });
    }
  );
  it.each([
    ['1.234,50', 1234.5],
    ['1,234.50', 1234.5],
    ['84,50', 84.5]
  ])('MONEY-GROUP «%s» is read as before → %p, recorded', async (typed, n) => {
    const state = await recordWith(typed);
    expect(state.sent).toEqual([[n]]);
    expect(state.recorded).toBe(1);
  });
});

// MONEY-SPACE (order of 02/01/2027): a receipt's «Ποσό» with a space that does not group thousands
// was sent with the space thrown away («12 34» → 1234). No amount is sent now, as for «-5».
describe('MONEY-SPACE — a receipt’s «Ποσό» with a space that does not group is refused as «-5» is', () => {
  it.each(['12 34', '8 4,50', '1.20 0,55', '84 ,50'])('MONEY-SPACE receipt «%s»: the same as «-5»', async (typed) => {
    expect(await recordWith(typed)).toEqual({
      sent: [[undefined]],
      errors: [NO_AMOUNT],
      recorded: 0,
      open: true
    });
  });
  it.each([
    ['1 234,50', 1234.5],
    ['84,50', 84.5]
  ])('MONEY-SPACE receipt «%s» is read as before → %p, recorded', async (typed, n) => {
    const state = await recordWith(typed);
    expect(state.sent).toEqual([[n]]);
    expect(state.recorded).toBe(1);
  });
});
