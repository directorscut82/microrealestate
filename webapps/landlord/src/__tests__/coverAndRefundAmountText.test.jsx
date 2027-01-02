/**
 * @jest-environment jsdom
 */
import React from 'react';
import moment from 'moment';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StoreContext } from '../store';
import UncollectedPaymentDialog, {
  coverAmountOf
} from '../components/buildings/UncollectedPaymentDialog';
import TerminateLeaseDialog, {
  schema as terminateSchema
} from '../components/tenants/TerminateLeaseDialog';
import DeployedCover from './fixtures/adacc2e6/components/buildings/UncollectedPaymentDialog';
import DeployedTerminate from './fixtures/adacc2e6/components/tenants/TerminateLeaseDialog';
import { stableUncollectedTxnId } from '../utils/txnId';

// «Καταβολή κάλυψης» of a building and the deposit refund of «Τερματισμός μίσθωσης» (order
// NUMBERBOX-4A). Both amount boxes were <input type="number">: the browser rewrote what the
// landlord typed before the window read it, and «1.200» was recorded as 1,20 € («1.200,50» as
// 1,20 € in the one, 1,2005 € in the other). They are text boxes now, read as the app's other
// amount boxes read a typed amount. The REAL windows are mounted; the requests, the toasts, the
// dialog frame and the formatter are replaced; the words are the real Greek file's. The frozen
// copies of the windows as deployed (fixtures/adacc2e6) are the reference of «sends the same as
// before»: a number box, typed with what Chromium kept of the text (a comma turned into a dot).

global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
window.matchMedia = () => ({
  matches: true,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {}
});

const transCore = require('next-translate/lib/cjs/transCore').default;
const mockUntranslated = [];
const tEl = transCore({
  config: {
    keySeparator: false,
    nsSeparator: false,
    defaultNS: 'common',
    logger: ({ i18nKey }) => mockUntranslated.push(i18nKey)
  },
  allNamespaces: { common: require('../../locales/el/common.json') },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});
const mockT = (...a) => tEl(...a);
const nbsp = (s) => String(s).replace(/\u00a0/g, ' ');
const flat = (s) => nbsp(s).replace(/\s+/g, ' ').trim();

jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: mockT })
}));
const mockToast = { success: jest.fn(), error: jest.fn(), warning: jest.fn() };
jest.mock('sonner', () => ({
  toast: {
    success: (...a) => mockToast.success(...a),
    error: (...a) => mockToast.error(...a),
    warning: (...a) => mockToast.warning(...a)
  }
}));
const mockMoney = (value) =>
  new Intl.NumberFormat('el-GR', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2
  }).format(value);
jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => (value) => mockMoney(value)
}));
jest.mock('../utils/fetch', () => ({ apiFetcher: () => ({}) }));
const mockServer = {
  addUncollectedPayment: jest.fn(),
  fetchTenantRents: jest.fn(),
  updateTenant: jest.fn()
};
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  addUncollectedPayment: (...a) => mockServer.addUncollectedPayment(...a),
  fetchTenantRents: (...a) => mockServer.fetchTenantRents(...a),
  updateTenant: (...a) => mockServer.updateTenant(...a)
}));
jest.mock('../utils/leaseArrears', () => ({
  ...jest.requireActual('../utils/leaseArrears'),
  currentYearMonth: () => 202611
}));
jest.mock('../components/ResponsiveDialog', () => ({
  __esModule: true,
  default: ({ open, renderHeader, renderContent, renderFooter }) =>
    open
      ? require('react').createElement(
          'div',
          { role: 'dialog' },
          renderHeader(),
          renderContent(),
          renderFooter()
        )
      : null
}));

beforeAll(() => moment.locale('el'));

const INVALID = 'Μη έγκυρη μορφή';
const ENTER = 'Εισάγετε ποσό πληρωμής';
const AT_LEAST_0 = 'Το ποσό πρέπει να είναι τουλάχιστον 0,00 €.';
const STORE = { organization: { selected: { locale: 'el' } } };

// Chromium's number box: it turned a comma into a dot (texts typed as before: one separator)
const chromium = (text) => text.replace(',', '.');
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i += 1) await nextTask();
  });

let mounted = [];
async function mount(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  const render = (el) =>
    root.render(
      <StoreContext.Provider value={STORE}>
        <QueryClientProvider client={client}>{el}</QueryClientProvider>
      </StoreContext.Provider>
    );
  await act(async () => render(element));
  await settle();
  const entry = { root, container };
  mounted.push(entry);
  return {
    container,
    rerender: async (el) => {
      await act(async () => render(el));
      await settle();
    },
    unmount: async () => {
      mounted = mounted.filter((m) => m !== entry);
      await act(async () => root.unmount());
      container.remove();
    }
  };
}
async function typeInto(el, value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(el),
      'value'
    ).set.call(el, value);
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await settle();
}
const buttonOf = (container, label) =>
  [...container.querySelectorAll('button')].find(
    (b) => b.textContent.trim() === label
  );
const press = async (container, label) => {
  await act(async () => buttonOf(container, label).click());
  await settle();
};
const errorsIn = (container) =>
  [...container.querySelectorAll('p.text-destructive')].map((p) =>
    flat(p.textContent)
  );
const toasts = (kind) => mockToast[kind].mock.calls.map(([m]) => flat(m));

beforeEach(() => {
  Object.values(mockServer).forEach((f) => f.mockReset());
  Object.values(mockToast).forEach((f) => f.mockReset());
  mockUntranslated.length = 0;
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  for (const { root, container } of mounted) {
    await act(async () => root.unmount());
    container.remove();
  }
  mounted = [];
  jest.restoreAllMocks();
});

// ─── «Καταβολή κάλυψης» ─────────────────────────────────────────────────────────────────
const BUILDING = { _id: 'b0000000000000000000a401', name: 'ΤΒ-4Α-ΚΤΙΡΙΟ' };
const cover = (
  Dialog = UncollectedPaymentDialog,
  outstanding = 5000,
  setOpen = jest.fn()
) =>
  mount(
    <Dialog
      open
      setOpen={setOpen}
      building={BUILDING}
      outstanding={outstanding}
    />
  );
// the amount box is the window's first input (the date is a button, the reference comes after)
const coverBox = (container) => container.querySelector('input');
const coverSent = () =>
  mockServer.addUncollectedPayment.mock.calls.map(([, payload]) => payload);
const recordCover = (container) => press(container, 'Εκτέλεση');
const term = Number(moment().format('YYYYMM') + '0100');
const today = moment().format('YYYY-MM-DD');
const expectedRequest = (amount, reference = '') => {
  const payload = { term, amount, date: today, reference };
  return { ...payload, txnId: stableUncollectedTxnId(BUILDING._id, payload) };
};

describe('«Καταβολή κάλυψης» reads what the landlord typed', () => {
  it('the cover box is a text box, asking the phone for a decimal keyboard', async () => {
    const { container } = await cover();
    expect(coverBox(container).type).toBe('text');
    expect(coverBox(container).getAttribute('inputmode')).toBe('decimal');
  });

  it.each([
    ['1.200', 1200],
    ['1.200,50', 1200.5],
    ['1.500', 1500],
    ['1.234,56 €', 1234.56],
    ['1200', 1200],
    ['1200,5', 1200.5],
    ['1200.50', 1200.5],
    ['1.5', 1.5],
    ['1.50', 1.5]
  ])('cover: «%s» is sent as %d, with its key', async (text, amount) => {
    mockServer.addUncollectedPayment.mockResolvedValue({});
    const setOpen = jest.fn();
    const { container } = await cover(UncollectedPaymentDialog, 5000, setOpen);
    await typeInto(coverBox(container), text);
    await recordCover(container);
    expect(coverSent()).toEqual([expectedRequest(amount)]);
    expect(mockServer.addUncollectedPayment.mock.calls[0][0]).toBe(
      BUILDING._id
    );
    expect(toasts('success')).toEqual([
      `Καταγράφηκε καταβολή ${nbsp(mockMoney(amount))}`
    ]);
    expect(setOpen).toHaveBeenCalledWith(false);
  });

  it.each([
    ['1.2.3,45'],
    ['1e3'],
    ['1,234'],
    ['12,345'],
    ['1200,555'],
    ['12abc'],
    ['--5'],
    ['-']
  ])(
    'cover: a text that is not an amount says «Μη έγκυρη μορφή» under the box and in the toast, nothing sent: «%s»',
    async (text) => {
      const setOpen = jest.fn();
      const { container } = await cover(
        UncollectedPaymentDialog,
        5000,
        setOpen
      );
      await typeInto(coverBox(container), text);
      await recordCover(container);
      expect(mockServer.addUncollectedPayment).not.toHaveBeenCalled();
      expect(errorsIn(container)).toEqual([INVALID]);
      expect(toasts('error')).toEqual([INVALID]);
      expect(coverBox(container).value).toBe(text);
      expect(setOpen).not.toHaveBeenCalled();
      expect(mockUntranslated).toEqual([]);
    }
  );

  it.each([['-5'], ['−5'], [''], ['   '], ['0'], ['0,001'], ['0,00']])(
    'cover: «%s» says «Εισάγετε ποσό πληρωμής» as the deployed window does, nothing sent',
    async (text) => {
      const { container } = await cover();
      await typeInto(coverBox(container), '100');
      await typeInto(coverBox(container), text);
      await recordCover(container);
      expect(mockServer.addUncollectedPayment).not.toHaveBeenCalled();
      expect(toasts('error')).toEqual([ENTER]);
      expect(errorsIn(container)).toEqual([]);
    }
  );

  it('cover: the deployed window says the same for a minus, an emptied box, «0» and 0,001', async () => {
    for (const text of ['-5', '', '0', '0.001']) {
      mockToast.error.mockReset();
      const { container, unmount } = await cover(DeployedCover);
      await typeInto(coverBox(container), text);
      await recordCover(container);
      expect(toasts('error')).toEqual([ENTER]);
      await unmount();
    }
    expect(mockServer.addUncollectedPayment).not.toHaveBeenCalled();
  });

  it('cover: more than is uncollected is refused as before, with the same toast as the deployed window', async () => {
    const { container, unmount } = await cover(UncollectedPaymentDialog, 1000);
    await typeInto(coverBox(container), '1.200');
    await recordCover(container);
    const mine = toasts('error');
    expect(mine).toEqual([`Υπερκατανομή κατά ${nbsp(mockMoney(200))}`]);
    await unmount();
    mockToast.error.mockReset();
    const ref = await cover(DeployedCover, 1000);
    await typeInto(coverBox(ref.container), '1200');
    await recordCover(ref.container);
    expect(toasts('error')).toEqual(mine);
    expect(mockServer.addUncollectedPayment).not.toHaveBeenCalled();
  });

  it.each([
    ['1200', 1200],
    ['1200,5', 1200.5],
    ['1200.50', 1200.5],
    ['1200,50', 1200.5],
    ['0,5', 0.5],
    ['12,5', 12.5],
    ['4999,99', 4999.99],
    ['1.5', 1.5],
    ['7', 7]
  ])(
    'cover: «%s» typed as before sends the request of the deployed window, key included (%d)',
    async (text, amount) => {
      mockServer.addUncollectedPayment.mockResolvedValue({});
      const mine = await cover();
      await typeInto(coverBox(mine.container), text);
      await typeInto(mine.container.querySelectorAll('input')[1], 'ΑΠ-1');
      await recordCover(mine.container);
      const ref = await cover(DeployedCover);
      await typeInto(coverBox(ref.container), chromium(text));
      await typeInto(ref.container.querySelectorAll('input')[1], 'ΑΠ-1');
      await recordCover(ref.container);
      const [a, b] = coverSent();
      expect(a).toEqual(b);
      expect(a).toEqual(expectedRequest(amount, 'ΑΠ-1'));
      expect(mockServer.addUncollectedPayment).toHaveBeenCalledTimes(2);
    }
  );

  it('cover: a second press before the answer, and a text typed meanwhile: one request, of 1200', async () => {
    let answer;
    mockServer.addUncollectedPayment.mockImplementation(
      () => new Promise((resolve) => (answer = resolve))
    );
    const { container } = await cover();
    await typeInto(coverBox(container), '1.200');
    await act(async () => {
      const record = buttonOf(container, 'Εκτέλεση');
      record.click();
      record.click();
      for (let i = 0; i < 5; i += 1) await nextTask();
    });
    await typeInto(coverBox(container), '1.500');
    await press(container, 'Αποθήκευση');
    expect(coverSent()).toEqual([expectedRequest(1200)]);
    await act(async () => {
      answer({});
      for (let i = 0; i < 5; i += 1) await nextTask();
    });
    expect(mockServer.addUncollectedPayment).toHaveBeenCalledTimes(1);
  });

  it('cover: a failed request, then a second press: the same amount and the same key again', async () => {
    mockServer.addUncollectedPayment
      .mockRejectedValueOnce({ response: { status: 500, data: {} } })
      .mockResolvedValueOnce({ alreadyRecorded: true });
    const { container } = await cover();
    await typeInto(coverBox(container), '1.200,50');
    await recordCover(container);
    expect(toasts('error')).toEqual(['Κάτι πήγε στραβά']);
    await recordCover(container);
    expect(coverSent()).toEqual([
      expectedRequest(1200.5),
      expectedRequest(1200.5)
    ]);
    expect(mockToast.warning).toHaveBeenCalledTimes(1);
  });

  it('cover: typed and typed back; the refusal follows the box and a corrected text is sent', async () => {
    mockServer.addUncollectedPayment.mockResolvedValue({});
    const { container } = await cover();
    await typeInto(coverBox(container), '1.2.3,45');
    await recordCover(container);
    expect(errorsIn(container)).toEqual([INVALID]);
    await typeInto(coverBox(container), '1.2.3');
    expect(errorsIn(container)).toEqual([INVALID]);
    await typeInto(coverBox(container), '1.200');
    expect(errorsIn(container)).toEqual([]);
    await typeInto(coverBox(container), '1');
    await recordCover(container);
    expect(coverSent()).toEqual([expectedRequest(1)]);
  });

  it('cover: opened again, the window has forgotten the refusal', async () => {
    const setOpen = jest.fn();
    const el = (open) => (
      <UncollectedPaymentDialog
        open={open}
        setOpen={setOpen}
        building={BUILDING}
        outstanding={5000}
      />
    );
    const { container, rerender } = await mount(el(true));
    await typeInto(coverBox(container), '1e3');
    await recordCover(container);
    expect(errorsIn(container)).toEqual([INVALID]);
    await rerender(el(false));
    await rerender(el(true));
    expect(coverBox(container).value).toBe('');
    await typeInto(coverBox(container), '1e3');
    expect(errorsIn(container)).toEqual([]);
  });

  // The reviewer's pasted texts (first look of NUMBERBOX-4A): a stray space and a third decimal
  // digit were read as 1.200,55 €; the reader refuses them since MONEY-SPACE.
  it.each([['1.20 0,55'], ['1.200,550'], ['12 34'], ['1234,560']])(
    'cover: pasted «%s» (a stray space or a third decimal digit) says «Μη έγκυρη μορφή», no request',
    async (text) => {
      const { container } = await cover();
      await typeInto(coverBox(container), text);
      await recordCover(container);
      expect(mockServer.addUncollectedPayment).not.toHaveBeenCalled();
      expect(errorsIn(container)).toEqual([INVALID]);
      expect(toasts('error')).toEqual([INVALID]);
      expect(coverBox(container).value).toBe(text);
    }
  );

  it.each([
    ['1 200', 1200],
    ['1 200,50', 1200.5],
    ['1\u00a0200,50', 1200.5]
  ])(
    'cover: «%s» grouped by a space is still sent as %d',
    async (text, amount) => {
      mockServer.addUncollectedPayment.mockResolvedValue({});
      const { container } = await cover();
      await typeInto(coverBox(container), text);
      await recordCover(container);
      expect(coverSent()).toEqual([expectedRequest(amount)]);
    }
  );
  it('cover: plain digits and one decimal separator with one or two decimals read exactly as today (3.200.006 texts)', () => {
    const today = (t) => Math.round((Number(chromium(t)) || 0) * 100) / 100;
    let n = 0;
    const differ = [];
    const check = (t) => {
      n += 1;
      if (coverAmountOf(t) !== today(t) && differ.length < 10) differ.push(t);
    };
    for (let i = 0; i <= 999999; i += 1) check(String(i));
    for (let i = 0; i <= 9999; i += 1) {
      for (let d = 0; d <= 9; d += 1) {
        check(`${i},${d}`);
        check(`${i}.${d}`);
      }
      for (let d = 0; d <= 99; d += 1) {
        const dd = String(d).padStart(2, '0');
        check(`${i},${dd}`);
        check(`${i}.${dd}`);
      }
    }
    for (const lead of ['0', '00', '007', '0012,5', '10000000', '9999999,99'])
      check(lead);
    expect(differ).toEqual([]);
    expect(n).toBe(3200006);
  });
});

// ─── «Τερματισμός μίσθωσης»: the deposit refund ──────────────────────────────────────────
const TENANT = {
  _id: 'tenant-4a',
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  guaranty: 2000,
  guarantyPayback: 0,
  beginDate: '01/07/2026',
  endDate: '30/06/2027',
  __v: 10
};
// July … November 2026 at 500 €, nothing paid: 2.500,00 € unpaid up to the termination
const LEDGER = {
  rents: Array.from({ length: 5 }, (_, i) => {
    const carried = 500 * i;
    return {
      term: (202607 + i) * 10000 + 100,
      balance: carried,
      totalToPay: carried + 500,
      payment: 0,
      payments: [],
      promo: 0,
      extracharge: 0,
      description: '',
      newBalance: -(carried + 500)
    };
  })
};
const terminate = async (Dialog = TerminateLeaseDialog, tenant = TENANT) => {
  mockServer.fetchTenantRents.mockResolvedValue(LEDGER);
  const m = await mount(<Dialog open setOpen={jest.fn()} tenant={tenant} />);
  await typeInto(m.container.querySelector('#terminationDate'), '2026-11-30');
  return m;
};
const refundBox = (container) => container.querySelector('#guarantyPayback');
const heldLine = (container) =>
  [...container.querySelectorAll('p')]
    .map((p) => flat(p.textContent))
    .find((s) => s.startsWith('Παρακρατούμενη εγγύηση'));
const held = (amount) =>
  `Παρακρατούμενη εγγύηση: ${nbsp(mockMoney(amount))}. Μετά τον τερματισμό το ποσό της εγγύησης κλειδώνει και μπορείτε να αλλάξετε μόνο την επιστροφή.`;
const tickWriteOff = (container) =>
  act(async () => container.querySelector('input[type="checkbox"]').click());
const terminateSent = () => mockServer.updateTenant.mock.calls.map(([b]) => b);
const pressTerminate = (container) => press(container, 'Τερματισμός');

describe('«Τερματισμός μίσθωσης» reads the refund the landlord typed', () => {
  it('the refund box is a text box, asking the phone for a decimal keyboard', async () => {
    const { container } = await terminate();
    expect(refundBox(container).type).toBe('text');
    expect(refundBox(container).getAttribute('inputmode')).toBe('decimal');
  });

  it.each([
    ['1.200', 1200, 800],
    ['1.200,50', 1200.5, 799.5],
    ['1.500', 1500, 500],
    ['1.234,56 €', 1234.56, 765.44],
    ['1200,5', 1200.5, 799.5],
    ['1.5', 1.5, 1998.5]
  ])(
    'refund: «%s» → the termination carries %d and «Παρακρατούμενη εγγύηση» says %d',
    async (text, refund, left) => {
      mockServer.updateTenant.mockResolvedValue({});
      const { container } = await terminate();
      await typeInto(refundBox(container), text);
      expect(heldLine(container)).toBe(held(left));
      await pressTerminate(container);
      expect(terminateSent().map((b) => b.guarantyPayback)).toEqual([refund]);
      expect(terminateSent()[0].terminationDate).toBe('30/11/2026');
    }
  );

  it.each([
    ['1.2.3,45'],
    ['1e3'],
    ['1,234'],
    ['12,345'],
    ['1200,555'],
    ['12abc'],
    ['-']
  ])(
    'refund: a text that is not an amount says «Μη έγκυρη μορφή» under the box, no request, no NaN: «%s»',
    async (text) => {
      const { container } = await terminate();
      await typeInto(refundBox(container), text);
      // as the number box that emptied such a text: the deposit still held is the whole one
      expect(heldLine(container)).toBe(held(2000));
      await pressTerminate(container);
      expect(mockServer.updateTenant).not.toHaveBeenCalled();
      expect(refundBox(container).nextElementSibling.textContent).toBe(INVALID);
      expect(container.textContent).not.toMatch(/NaN/);
      expect(refundBox(container).value).toBe(text);
      expect(mockUntranslated).toEqual([]);
    }
  );

  it('refund: a refused text with the write-off ticked sends nothing at all, then the corrected text ends the lease once', async () => {
    mockServer.updateTenant.mockResolvedValue({});
    const { container } = await terminate();
    await tickWriteOff(container);
    await typeInto(refundBox(container), '1.2.3,45');
    await pressTerminate(container);
    expect(mockServer.updateTenant).not.toHaveBeenCalled();
    expect(errorsIn(container)).toEqual([INVALID]);
    await typeInto(refundBox(container), '1.200');
    expect(errorsIn(container)).toEqual([]);
    await pressTerminate(container);
    expect(
      terminateSent().map((b) => [b.guarantyPayback, b.writeOffUnpaid])
    ).toEqual([[1200, true]]);
  });

  it('refund: «-5» is refused by the minimum as the deployed window refuses it, and now says so', async () => {
    const { container } = await terminate();
    await typeInto(refundBox(container), '-5');
    const mineHeld = heldLine(container);
    expect(mineHeld).toBe(held(2005));
    await pressTerminate(container);
    expect(mockServer.updateTenant).not.toHaveBeenCalled();
    expect(errorsIn(container)).toEqual([AT_LEAST_0]);
    const ref = await terminate(DeployedTerminate);
    await typeInto(refundBox(ref.container), '-5');
    expect(heldLine(ref.container)).toBe(mineHeld);
    await pressTerminate(ref.container);
    expect(mockServer.updateTenant).not.toHaveBeenCalled();
  });

  it.each([
    ['', 0],
    ['   ', 0],
    ['0', 0],
    ['0,001', 0.001]
  ])(
    'refund: «%s» sends %d, as the deployed window does',
    async (text, refund) => {
      mockServer.updateTenant.mockResolvedValue({});
      const { container } = await terminate();
      await typeInto(refundBox(container), '100');
      await typeInto(refundBox(container), text);
      await pressTerminate(container);
      const ref = await terminate(DeployedTerminate);
      await typeInto(refundBox(ref.container), '100');
      await typeInto(refundBox(ref.container), chromium(text.trim()));
      await pressTerminate(ref.container);
      const [a, b] = terminateSent();
      expect(a).toEqual(b);
      expect(a.guarantyPayback).toBe(refund);
    }
  );

  it.each([
    ['1200', false],
    ['1200,5', true],
    ['1200.50', false],
    ['0,5', true],
    ['2000', false],
    ['1999,99', true],
    ['', true]
  ])(
    'refund: «%s» typed as before (write-off %s): everything sent and every figure of the window are the deployed window’s',
    async (text, writeOff) => {
      mockServer.updateTenant.mockResolvedValue({});
      const run = async (Dialog, typed) => {
        const { container } = await terminate(Dialog);
        if (writeOff) await tickWriteOff(container);
        await typeInto(refundBox(container), typed);
        const figures = flat(container.textContent);
        await pressTerminate(container);
        return figures;
      };
      const mine = await run(TerminateLeaseDialog, text);
      const ref = await run(DeployedTerminate, chromium(text));
      expect(mine).toBe(ref);
      const [a, b] = terminateSent();
      expect(a).toEqual(b);
      expect(a.guarantyPayback).toBe(Number(chromium(text)) || 0);
      expect(!!a.writeOffUnpaid).toBe(writeOff);
      const left = 2000 - (Number(chromium(text)) || 0);
      if (left > 0) expect(mine).toContain(held(left));
      else expect(mine).not.toContain('Παρακρατούμενη εγγύηση');
    }
  );

  it.each([
    [123.456, '123,456'],
    [250.5, '250,5'],
    [0.1 + 0.2, '0,30000000000000004'],
    ['123.456', '123.456']
  ])(
    'refund: a stored refund (%p) is shown as «%s» and, untouched, goes back exactly as stored, as on the deployed window',
    async (stored, shown) => {
      mockServer.updateTenant.mockResolvedValue({});
      const tenant = { ...TENANT, guarantyPayback: stored };
      const { container } = await terminate(TerminateLeaseDialog, tenant);
      expect(refundBox(container).value).toBe(shown);
      const mineHeld = heldLine(container);
      await pressTerminate(container);
      const ref = await terminate(DeployedTerminate, tenant);
      expect(heldLine(ref.container)).toBe(mineHeld);
      await pressTerminate(ref.container);
      const [a, b] = terminateSent();
      expect(a).toEqual(b);
      expect(a.guarantyPayback).toBe(Number(stored));
      expect(mineHeld).toBe(
        held(Math.round((2000 - Number(stored)) * 100) / 100)
      );
    }
  );

  it('refund: a stored refund typed over is read as typed; typed back to the stored text it is the stored figure again', async () => {
    mockServer.updateTenant.mockResolvedValue({});
    const { container } = await terminate(TerminateLeaseDialog, {
      ...TENANT,
      guarantyPayback: 123.456
    });
    await typeInto(refundBox(container), '1.200');
    expect(heldLine(container)).toBe(held(800));
    await typeInto(refundBox(container), '123,456');
    await pressTerminate(container);
    expect(terminateSent().map((b) => b.guarantyPayback)).toEqual([123.456]);
  });

  it('refund: a refused text over a stored refund sends nothing, not the stored figure', async () => {
    const { container } = await terminate(TerminateLeaseDialog, {
      ...TENANT,
      guarantyPayback: 250.5
    });
    await typeInto(refundBox(container), '1.2.3,45');
    await pressTerminate(container);
    expect(mockServer.updateTenant).not.toHaveBeenCalled();
    expect(errorsIn(container)).toEqual([INVALID]);
  });

  it('refund: a 409, then a second press: the same termination, with the typed refund, is sent again', async () => {
    mockServer.updateTenant
      .mockRejectedValueOnce({ response: { status: 409, data: {} } })
      .mockResolvedValueOnce({});
    const { container } = await terminate();
    await tickWriteOff(container);
    await typeInto(refundBox(container), '1.200');
    await pressTerminate(container);
    expect(toasts('error')).toEqual([
      flat(
        tEl(
          'This tenant was changed by another window. Reload the page and try again.'
        )
      )
    ]);
    await pressTerminate(container);
    const sent = terminateSent();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0].guarantyPayback).toBe(1200);
    expect(sent[0].writeOffUnpaid).toBe(true);
  });

  it('refund: a refund above the deposit typed «2.000,01» is refused before anything is sent, as before', async () => {
    const { container } = await terminate();
    await typeInto(refundBox(container), '2.000,01');
    await pressTerminate(container);
    expect(mockServer.updateTenant).not.toHaveBeenCalled();
    expect(toasts('error')).toEqual([
      `Το ποσό επιστροφής εγγύησης (${nbsp(mockMoney(2000.01))}) δεν μπορεί να ξεπερνά την εγγύηση (${nbsp(mockMoney(2000))}).`
    ]);
  });

  it.each([['1.20 0,55'], ['1.200,550'], ['12 34'], ['1234,560']])(
    'refund: pasted «%s» (a stray space or a third decimal digit) says «Μη έγκυρη μορφή» under the box, no request at all (write-off ticked)',
    async (text) => {
      const { container } = await terminate();
      await tickWriteOff(container);
      await typeInto(refundBox(container), text);
      expect(heldLine(container)).toBe(held(2000));
      await pressTerminate(container);
      expect(mockServer.updateTenant).not.toHaveBeenCalled();
      expect(errorsIn(container)).toEqual([INVALID]);
      expect(refundBox(container).value).toBe(text);
    }
  );

  it.each([
    ['1 200', 1200, 800],
    ['1 200,50', 1200.5, 799.5]
  ])(
    'refund: «%s» grouped by a space is still sent as %d («Παρακρατούμενη εγγύηση» %d)',
    async (text, refund, left) => {
      mockServer.updateTenant.mockResolvedValue({});
      const { container } = await terminate();
      await typeInto(refundBox(container), text);
      expect(heldLine(container)).toBe(held(left));
      await pressTerminate(container);
      expect(terminateSent().map((b) => b.guarantyPayback)).toEqual([refund]);
    }
  );
  it('refund: plain digits and one decimal separator with one or two decimals read exactly as today (3.200.006 texts)', () => {
    const field = terminateSchema.shape.guarantyPayback;
    const today = (t) => Number(chromium(t)) || 0;
    let n = 0;
    const differ = [];
    const check = (t) => {
      n += 1;
      const r = field.safeParse(t);
      if (!(r.success && (r.data || 0) === today(t)) && differ.length < 10)
        differ.push(t);
    };
    for (let i = 0; i <= 999999; i += 1) check(String(i));
    for (let i = 0; i <= 9999; i += 1) {
      for (let d = 0; d <= 9; d += 1) {
        check(`${i},${d}`);
        check(`${i}.${d}`);
      }
      for (let d = 0; d <= 99; d += 1) {
        const dd = String(d).padStart(2, '0');
        check(`${i},${dd}`);
        check(`${i}.${dd}`);
      }
    }
    for (const lead of ['0', '00', '007', '0012,5', '10000000', '9999999,99'])
      check(lead);
    expect(differ).toEqual([]);
    expect(n).toBe(3200006);
  });
});
