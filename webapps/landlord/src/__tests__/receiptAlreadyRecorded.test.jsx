/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import PaymentReceiptDialog from '../components/buildings/PaymentReceiptDialog';
import React from 'react';

// ORDER RECEIPT2 (25/12/2026). A receipt already recorded on a bill was recorded again on
// another one with no word: both showed «Εξοφλημένο». The server now names the bill that
// holds it (`alreadyOn`) and proposes none; the card says so in ONE line, in the place and
// colours of «Δεν βρέθηκε βέβαιη αντιστοίχιση…», and the landlord records it as today once
// he picks. The real dialog and card, in Greek through the real el strings; the two requests
// and the file chooser are stand-ins. Synthetic data only.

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
const ALREADY_ON = {
  billId: 'aaaaaaaaaaaaaaaaaaaa0009',
  buildingName: 'ΔΟΚΙΜΗ ΟΔΟΣ ΓΑΜΑ 11',
  expenseName: 'ΔΟΚΙΜΗ Ρεύμα κοινόχρηστων',
  term: 2026120100,
  amount: 84.5,
  date: '2026-12-22T00:00:00.000Z'
};
// The approved line, word for word (art_af91235047), with these invented values.
const THE_LINE =
  'Η απόδειξη έχει ήδη καταγραφεί στον λογαριασμό ΔΟΚΙΜΗ ΟΔΟΣ ΓΑΜΑ 11 · ΔΟΚΙΜΗ Ρεύμα κοινόχρηστων, Δεκέμβριος 2026 (84,50 € στις 22/12/2026). Επιλέξτε λογαριασμό μόνο αν η ίδια πληρωμή καλύπτει κι άλλον.';
const NO_PROPOSAL =
  'Δεν βρέθηκε βέβαιη αντιστοίχιση. Επιλέξτε λογαριασμό ή επισκευή.';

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

describe('R3: a receipt already recorded on a bill', () => {
  it('shows the approved line instead of «Δεν βρέθηκε βέβαιη αντιστοίχιση…», nothing picked, nothing to record', async () => {
    await readAnswer(answer({ alreadyOn: ALREADY_ON }));
    expect(line()).toBe(THE_LINE);
    expect(noProposal()).toBeNull();
    // in the place and the colours of the warning it replaces
    expect(card().querySelector('[data-cy=receiptAlreadyOn]').className).toBe(
      'flex items-center gap-2 rounded-md bg-warning/10 text-warning text-xs px-2.5 py-2'
    );
    expect(selected()).toEqual(['false', 'false']);
    expect(confirmButton()).toBeNull();
  });

  it('the line stays after he picks; «Καταχώρηση πληρωμής (1)» records it as today (R4)', async () => {
    await readAnswer(answer({ alreadyOn: ALREADY_ON }));
    await click(card().querySelectorAll('[data-cy=receiptCandidate]')[0]);
    expect(line()).toBe(THE_LINE);
    expect(selected()).toEqual(['true', 'false']);
    expect(textOf(confirmButton())).toBe(`${EL['Record payment']} (1)`);
    mockConfirm.mockResolvedValue({
      updated: [
        {
          kind: 'bill',
          billId: BILL_A,
          status: 'paid',
          paidSoFar: 84.5,
          remaining: 0
        }
      ]
    });
    await click(confirmButton());
    // no second question: one request, the payment as today's
    expect(mockConfirm).toHaveBeenCalledTimes(1);
    expect(mockConfirm.mock.calls[0][0]).toEqual([
      {
        kind: 'bill',
        billId: BILL_A,
        repairId: undefined,
        buildingId: 'b1',
        amount: 84.5,
        date: '2026-12-22',
        matchedOn: [],
        ocrText: 'ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ ΑΠΟΔΕΙΞΗ 84,50'
      }
    ]);
    expect(mockToast.success).toHaveBeenCalledWith('Καταχωρήθηκε 1 πληρωμή');
    expect(setOpen).toHaveBeenCalledWith(false);
  });

  it('the holder is part-paid and listed: named, not pre-selected; picked and sent again, skipped with today’s words (R4)', async () => {
    const a = answer({
      alreadyOn: {
        ...ALREADY_ON,
        billId: BILL_A,
        expenseName: 'ΔΟΚΙΜΗ Ρεύμα αποθήκης',
        amount: 30
      }
    });
    a.candidates[0] = { ...a.candidates[0], paidSoFar: 30, remaining: 54.5 };
    await readAnswer(a);
    expect(line()).toBe(
      'Η απόδειξη έχει ήδη καταγραφεί στον λογαριασμό ΔΟΚΙΜΗ ΟΔΟΣ ΓΑΜΑ 11 · ΔΟΚΙΜΗ Ρεύμα αποθήκης, Δεκέμβριος 2026 (30,00 € στις 22/12/2026). Επιλέξτε λογαριασμό μόνο αν η ίδια πληρωμή καλύπτει κι άλλον.'
    );
    expect(selected()).toEqual(['false', 'false']);
    expect(confirmButton()).toBeNull();
    await click(card().querySelectorAll('[data-cy=receiptCandidate]')[0]);
    mockConfirm.mockResolvedValue({
      updated: [
        { kind: 'bill', billId: BILL_A, status: 'paid', duplicate: true }
      ]
    });
    await click(confirmButton());
    expect(mockToast.info).toHaveBeenCalledWith(
      '1 πληρωμή είχε ήδη καταγραφεί — παραλείφθηκε'
    );
    expect(mockToast.success).not.toHaveBeenCalled();
  });
});

describe('R4: a receipt that is nowhere: today’s screen', () => {
  it('nothing proposed: «Δεν βρέθηκε βέβαιη αντιστοίχιση…», no new line', async () => {
    await readAnswer(answer());
    expect(noProposal()).toBe(NO_PROPOSAL);
    expect(line()).toBeNull();
    expect(selected()).toEqual(['false', 'false']);
  });

  it('a proposed bill: pre-selected, no line at all', async () => {
    const a = answer();
    a.candidates[0].proposed = true;
    await readAnswer(a);
    expect(selected()).toEqual(['true', 'false']);
    expect(noProposal()).toBeNull();
    expect(line()).toBeNull();
    expect(textOf(confirmButton())).toBe(`${EL['Record payment']} (1)`);
  });
});
