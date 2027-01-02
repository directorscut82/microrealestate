/**
 * @jest-environment jsdom
 */
import React from 'react';
import moment from 'moment';
import 'moment/locale/el';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import PaymentTabs, { paymentSchema } from '../components/payment/PaymentTabs';
import NewPaymentDialog from '../components/payment/NewPaymentDialog';
import { readAmountBox } from '../utils/numberformat';

// The rent payment window's «Ποσό» (order NUMBERBOX-1). It was <input type="number">: the
// browser rewrote what the landlord typed before the form read it, and «1.200» was recorded
// as 1,20 € («1.200,50» as 1,20 €, «1.2.3,45» as 1,23 €). It is a text box now, read as the
// app's other amount boxes read a typed amount. The real PaymentTabs is mounted and saved
// through its ref, as the outer dialog does; the request, the toasts and the formatter are
// replaced; the words are the real Greek file's.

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
const tEl = transCore({
  config: { keySeparator: false, nsSeparator: false, defaultNS: 'common' },
  allNamespaces: { common: require('../../locales/el/common.json') },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});
const nbsp = (s) => String(s).replace(/\u00a0/g, ' ');

jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  // one `t` for every render, as next-translate gives: the outer dialog's effect depends on it
  default: () => ({ lang: 'el', t: mockT })
}));
const mockT = (...a) => tEl(...a);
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
  default: () => mockMoney
}));
jest.mock('../utils/fetch', () => ({ apiFetcher: () => ({}) }));
const mockPayRent = jest.fn();
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  payRent: (...a) => mockPayRent(...a)
}));
jest.mock('next/router', () => ({
  useRouter: () => ({ push: jest.fn(), query: { organization: 'test' } })
}));

beforeAll(() => moment.locale('el'));

const INVALID = 'Μη έγκυρη μορφή';
const AT_LEAST = 'Το ποσό πρέπει να είναι τουλάχιστον 0,01 €.';
const AT_MOST = 'Το ποσό δεν μπορεί να ξεπερνά τα 10.000.000,00 €.';

const month = moment.utc().startOf('month');
// a month that owes 2.000,00 € carried in (one line: «Πληρωμή προηγούμενου υπολοίπου»)
const baseRent = {
  _id: 'tenant-1',
  term: Number(month.format('YYYYMMDDHH')),
  month: month.month() + 1,
  year: month.year(),
  _tenantVersion: 3,
  totalAmount: 2000,
  balance: 2000,
  payments: []
};
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

let container;
let root;
let queryClient;
let ref;
let onSubmit;
let onError;

const mount = async (rent = baseRent) => {
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <PaymentTabs
          ref={ref}
          rent={rent}
          onSubmit={onSubmit}
          onError={onError}
        />
      </QueryClientProvider>
    );
  });
};
const click = async (el) => {
  await act(async () => {
    el.click();
  });
};
const typeInto = async (el, value) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(el),
      'value'
    ).set.call(el, value);
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
};
const byId = (id) => document.getElementById(id);
const box = (i = 0) => byId(`payments.${i}.amount`);
const save = async () => {
  await act(async () => {
    await ref.current.submit();
    for (let i = 0; i < 5; i += 1) await nextTask();
  });
};
const addDraft = async (amount) => {
  await click(container.querySelector('[data-cy="addNewPayment"]'));
  const i = container.querySelectorAll('input[name$=".amount"]').length - 1;
  if (amount !== undefined) await typeInto(box(i), amount);
};
// the paragraph right under a field
const under = (i = 0) => nbsp(box(i)?.nextElementSibling?.textContent ?? '');
const sent = () =>
  mockPayRent.mock.calls.map(([{ payment }]) =>
    payment.payments.map((p) => p.amount)
  );
const preview = () =>
  nbsp(
    [...container.querySelectorAll('div')].find(
      (d) =>
        /^Προεπισκόπηση μετά την πληρωμή των/.test(d.textContent) &&
        !d.children.length
    )?.textContent ?? ''
  );

beforeEach(() => {
  mockPayRent.mockReset();
  Object.values(mockToast).forEach((f) => f.mockReset());
  jest.spyOn(console, 'error').mockImplementation(() => {});
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  ref = React.createRef();
  onSubmit = jest.fn();
  onError = jest.fn();
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.removeChild(container);
  queryClient.clear();
  jest.restoreAllMocks();
});

describe('the rent payment window reads what the landlord typed in «Ποσό»', () => {
  it('the box is a text box, asking the phone for a decimal keyboard', async () => {
    await mount();
    await addDraft();
    expect(box().type).toBe('text');
    expect(box().getAttribute('inputmode')).toBe('decimal');
  });

  it.each([
    ['1.200', 1200],
    ['1.200,50', 1200.5],
    ['1.500', 1500],
    ['1.234,56 €', 1234.56],
    ['1200', 1200],
    ['1200,50', 1200.5],
    ['1200.50', 1200.5],
    ['0,5', 0.5],
    ['12,5', 12.5],
    ['1.5', 1.5],
    ['1.50', 1.5]
  ])('«%s» is sent as %d', async (text, amount) => {
    await mount();
    await addDraft(text);
    await save();
    expect(sent()).toEqual([[amount]]);
    expect(onSubmit).toHaveBeenCalled();
    expect(nbsp(mockToast.success.mock.calls[0][0])).toBe(
      `Καταγράφηκε καταβολή ${nbsp(mockMoney(amount))}`
    );
  });

  it.each([['1.2.3,45'], ['1e3'], ['1,234'], ['12,345'], ['12abc'], ['--5']])(
    'a text that is not an amount says «Μη έγκυρη μορφή»: «%s», nothing sent',
    async (text) => {
      await mount();
      await addDraft(text);
      await save();
      expect(mockPayRent).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalled();
      expect(under()).toBe(INVALID);
      expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(INVALID);
      // what he typed stays in the box
      expect(box().value).toBe(text);
    }
  );

  it.each([['-5'], ['−5'], ['- 5']])(
    '«%s» is refused by the minimum, as the number box was',
    async (text) => {
      await mount();
      await addDraft(text);
      await save();
      expect(mockPayRent).not.toHaveBeenCalled();
      expect(under()).toBe(AT_LEAST);
      expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(AT_LEAST);
    }
  );

  it('an amount below 0,01 keeps the minimum’s sentence («0,001»)', async () => {
    await mount();
    await addDraft('0,001');
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    expect(under()).toBe(AT_LEAST);
  });

  it('«-» alone is refused, not read as 0', async () => {
    await mount();
    await addDraft('-');
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    expect(under()).toBe(INVALID);
  });

  it('«10.000.000,01» is refused by the maximum; «10.000.000» is sent', async () => {
    await mount();
    await addDraft('10.000.000,01');
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    expect(under()).toBe(AT_MOST);
    await typeInto(box(), '10.000.000');
    await save();
    expect(sent()).toEqual([[10000000]]);
  });

  it.each([[''], ['0'], ['   ']])(
    'an emptied box («%s») does what it did: no payment, the window closes',
    async (text) => {
      await mount();
      await addDraft('1.200');
      await typeInto(box(), text);
      await save();
      expect(sent()).toEqual([[]]);
      expect(onSubmit).toHaveBeenCalled();
      expect(mockToast.error).not.toHaveBeenCalled();
    }
  );

  it('the preview names the amount that is sent, and is gone while the box holds no amount', async () => {
    await mount();
    await addDraft('1.200');
    expect(preview()).toBe('Προεπισκόπηση μετά την πληρωμή των 1.200,00 €');
    await typeInto(box(), '1.200,50');
    expect(preview()).toBe('Προεπισκόπηση μετά την πληρωμή των 1.200,50 €');
    await typeInto(box(), '1.2.3,45');
    expect(preview()).toBe('');
    // nor the choice of lines: the modes are the preview's
    expect(
      container.querySelector('[data-cy="allocMode-0-custom"]')
    ).toBeNull();
    expect(
      container.querySelector('[data-cy="allocMode-0-specific"]')
    ).toBeNull();
    await typeInto(box(), '1.500');
    expect(preview()).toBe('Προεπισκόπηση μετά την πληρωμή των 1.500,00 €');
    await save();
    expect(sent()).toEqual([[1500]]);
  });

  it('the custom split is read against the typed amount, and comes back after a refused text', async () => {
    await mount();
    await addDraft('1.200');
    await click(container.querySelector('[data-cy="allocMode-0-custom"]'));
    const line = () =>
      container.querySelector('[data-cy="allocCustom-0-previousBalance"]');
    await typeInto(line(), '300');
    const allocated = () =>
      nbsp(
        [...container.querySelectorAll('div')].find((d) =>
          /^Κατανεμήθηκε:/.test(d.textContent)
        )?.textContent ?? ''
      );
    expect(allocated()).toMatch(/^Κατανεμήθηκε: 300,00 € \/ 1.200,00 €/);
    await typeInto(box(), '1.2.3,45');
    expect(line()).toBeNull();
    await typeInto(box(), '1.200');
    expect(line().value).toBe('300');
    await save();
    const p = mockPayRent.mock.calls[0][0].payment.payments[0];
    expect(p.amount).toBe(1200);
    expect(p.allocation.map((a) => a.amount)).toEqual([300]);
  });

  it('typed and typed back: «1.200» erased to «1» sends 1; a refused text corrected sends the amount', async () => {
    await mount();
    await addDraft('1.200');
    await typeInto(box(), '1');
    await save();
    expect(sent()).toEqual([[1]]);
    mockPayRent.mockReset();
    await act(async () => root.unmount());
    root = createRoot(container);
    ref = React.createRef();
    await mount();
    await addDraft('1.2.3,45');
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    await typeInto(box(), '1.200');
    await save();
    expect(sent()).toEqual([[1200]]);
  });

  it('two new payments in one window: each read on its own; one refused sends nothing', async () => {
    await mount();
    await addDraft('1.200');
    await addDraft('1.200,50');
    await save();
    expect(sent()).toEqual([[1200, 1200.5]]);
    mockPayRent.mockReset();
    await typeInto(box(1), '1.2.3,45');
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    expect(under(1)).toBe(INVALID);
    expect(under(0)).toBe('');
  });

  it('a saved payment beside a new one: the saved amount is sent back as stored, the new one as typed', async () => {
    const date = month.clone().add(1, 'day').format('DD/MM/YYYY');
    await mount({
      ...baseRent,
      payments: [{ amount: 100.5, date, type: 'cash' }]
    });
    await addDraft('1.200');
    await save();
    expect(sent()).toEqual([[100.5, 1200]]);
  });

  it('a window another window changed (409), then a second press: the typed figure is sent again', async () => {
    mockPayRent
      .mockRejectedValueOnce({
        response: { status: 409, data: { message: 'stale' } }
      })
      .mockResolvedValueOnce({});
    await mount();
    await addDraft('1.200');
    await save();
    expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(
      tEl(
        'This tenant was changed by another window. Reload the page and try again.'
      )
    );
    await save();
    expect(sent()).toEqual([[1200], [1200]]);
  });
});

describe('the window around it: a second press before the answer', () => {
  it('«1.200» and two presses of «Εκτέλεση»: one request, of 1200', async () => {
    let answer;
    mockPayRent.mockImplementation(
      () => new Promise((resolve) => (answer = resolve))
    );
    const setOpen = jest.fn();
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NewPaymentDialog
            open
            setOpen={setOpen}
            data={{ ...baseRent, occupant: { name: 'ΔΟΚΙΜΗ ΑΛΦΑ' } }}
          />
        </QueryClientProvider>
      );
    });
    await click(document.querySelector('[data-cy="addNewPayment"]'));
    await typeInto(document.getElementById('payments.0.amount'), '1.200');
    const record = [...document.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === 'Εκτέλεση'
    );
    await act(async () => {
      record.click();
      record.click();
      for (let i = 0; i < 5; i += 1) await nextTask();
    });
    expect(sent()).toEqual([[1200]]);
    await act(async () => {
      answer({});
      for (let i = 0; i < 5; i += 1) await nextTask();
    });
    expect(mockPayRent).toHaveBeenCalledTimes(1);
  });
});

describe('the reader of the box (readAmountBox) and the schema', () => {
  it('a number passes as it is (a test, a figure the form set)', () => {
    expect(readAmountBox(1.234)).toBe(1.234);
    expect(readAmountBox(1200.5)).toBe(1200.5);
    expect(readAmountBox(-5)).toBe(-5);
    expect(readAmountBox(null)).toBeUndefined();
    expect(readAmountBox(undefined)).toBeUndefined();
    expect(
      paymentSchema.safeParse({
        amount: 1.234,
        date: '2026-01-05',
        type: 'cash'
      }).data.amount
    ).toBe(1.234);
  });

  it('«-» alone is refused by the reader (NaN), «-5» is −5, «0,001» is kept', () => {
    expect(readAmountBox('-')).toBeNaN();
    expect(readAmountBox('−')).toBeNaN();
    expect(readAmountBox('-5')).toBe(-5);
    expect(readAmountBox('−0,001')).toBe(-0.001);
    expect(readAmountBox('0,001')).toBe(0.001);
    expect(readAmountBox('1200,555')).toBeNaN();
    expect(readAmountBox('  ')).toBeUndefined();
  });

  // MUST HOLD 1: every amount of plain digits, or of one decimal separator (comma or dot) with
  // one or two decimals, reads EXACTLY as the number box read it. Today's path, frozen: Chromium
  // turned the comma into a dot and the schema's `z.coerce.number()` read the rest with Number().
  it('plain digits and one decimal separator with one or two decimals: exactly as today (3.200.006 texts)', () => {
    const today = (t) => Number(t.replace(',', '.'));
    let n = 0;
    const differ = [];
    const check = (t) => {
      n += 1;
      if (readAmountBox(t) !== today(t) && differ.length < 10) differ.push(t);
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

// MONEY-SPACE (order of 02/01/2027): a space was thrown away before the reader read («12 34» was
// recorded as a payment of 1234, a pasted «1.20 0,55» as 1.200,55) and the decimals were counted
// on the number («1.200,550» was 1.200,55). Refused now as «1.2.3,45» is.
describe('MONEY-SPACE — the window: a space that does not group thousands, or a third decimal digit, is refused', () => {
  it.each([['12 34'], ['1.20 0,55'], ['1 2'], ['1234,560'], ['1.200,550'], ['0,100']])(
    'MONEY-SPACE payment «%s»: «Μη έγκυρη μορφή», nothing sent, the text kept',
    async (text) => {
      await mount();
      await addDraft(text);
      await save();
      expect(mockPayRent).not.toHaveBeenCalled();
      expect(under()).toBe(INVALID);
      expect(box().value).toBe(text);
      // no preview of an amount while the box holds none
      expect(preview()).toBeFalsy();
    }
  );
  it.each([
    ['1 200', 1200],
    ['1 200,50', 1200.5],
    ['1\u202f200', 1200]
  ])('MONEY-SPACE payment «%s» is sent as %p', async (text, amount) => {
    await mount();
    await addDraft(text);
    await save();
    expect(sent()).toEqual([[amount]]);
  });
});
