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
import { readSplitLine } from '../components/payment/AllocationBlock';
import { StoreContext } from '../store';
import { applyZodTranslator } from '../utils/zodErrorMap';

// The rent payment window's OTHER amount boxes (order NUMBERBOX-2): a new payment's discount and
// extra charge, a saved payment's «Ποσό» / discount / extra charge, the custom split's lines. They
// were <input type="number">: the browser rewrote what the landlord typed (a discount of «1.200,50»
// was stored as 1.2005, a saved payment edited to «1.200» as 1,20 €, a custom line of «1.200,50»
// made «Εκτέλεση» do nothing). They are text boxes now, read as «Ποσό» is (readAmountBox). The real
// PaymentTabs is mounted and saved through its ref; the request, the toasts and the formatter are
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
  // one `t` for every render, as next-translate gives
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

beforeAll(() => {
  moment.locale('el');
  // the app's zod words, as pages/_app.js sets them (a negative discount: «Πολύ μικρό»)
  applyZodTranslator(tEl);
});

const INVALID = 'Μη έγκυρη μορφή';
const EXTRA_BOUNDS =
  'Η έκτακτη χρέωση πρέπει να είναι από 0,00 € έως 10.000.000,00 €.';
const LINE_MIN = 'Το ποσό πρέπει να είναι τουλάχιστον 0,00 €.';

const month = moment.utc().startOf('month');
const inMonth = month.clone().add(1, 'day').format('DD/MM/YYYY');
// a month that owes 2.000,00 € carried in (one line: «Πληρωμή προηγούμενου υπολοίπου»), and
// a total high enough to carry the discounts typed here
const baseRent = {
  _id: 'tenant-1',
  term: Number(month.format('YYYYMMDDHH')),
  month: month.month() + 1,
  year: month.year(),
  _tenantVersion: 3,
  totalAmount: 20000,
  balance: 2000,
  payments: []
};
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
const store = { organization: { selected: { locale: 'el', currency: 'EUR' } } };

let container;
let root;
let queryClient;
let ref;
let onSubmit;
let onError;

const mount = async (rent = baseRent) => {
  await act(async () => {
    root.render(
      <StoreContext.Provider value={store}>
        <QueryClientProvider client={queryClient}>
          <PaymentTabs
            ref={ref}
            rent={rent}
            onSubmit={onSubmit}
            onError={onError}
          />
        </QueryClientProvider>
      </StoreContext.Provider>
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
const button = (text, within = container) =>
  [...within.querySelectorAll('button')].find(
    (b) => b.textContent.trim() === text
  );
const save = async () => {
  await act(async () => {
    await ref.current.submit();
    for (let i = 0; i < 5; i += 1) await nextTask();
  });
};
const addDraft = async (amount) => {
  await click(container.querySelector('[data-cy="addNewPayment"]'));
  if (amount !== undefined) await typeInto(byId('payments.0.amount'), amount);
};
// the paragraph right under a field
const under = (el) => nbsp(el?.nextElementSibling?.textContent ?? '');
const sentPayments = () =>
  mockPayRent.mock.calls.map(([{ payment }]) => payment.payments);
const lastSent = () => sentPayments().at(-1);

// a new payment's discount or extra charge, opened and typed
const FIELD = { promo: 'Έκπτωση', extracharge: 'Έκτακτη χρέωση' };
const typeField = async (field, text) => {
  await click(button(FIELD[field]));
  await typeInto(byId(`payments.0.${field}`), text);
};

// the saved tile: the money boxes of the edit form, in their order (amount, discount, extra)
const tile = (i = 0) =>
  container.querySelector(`[data-cy="savedPayment-${i}"]`);
const openTile = async (i = 0) =>
  click(container.querySelector(`[data-cy="editSavedPayment-${i}"]`));
const tileBoxes = (i = 0) => [
  ...tile(i).querySelectorAll('input[inputmode="decimal"]')
];
const openTileCollapse = async (title, i = 0) => {
  const b = button(title, tile(i));
  if (b && b.closest('[data-state]')?.getAttribute('data-state') !== 'open')
    await click(b);
};
const apply = (i = 0) => button('Εφαρμογή αλλαγών', tile(i));
const stored = (over = {}) => ({
  amount: 100,
  date: inMonth,
  type: 'cash',
  ...over
});

// the custom split of the first draft
const lineBox = () =>
  container.querySelector('[data-cy="allocCustom-0-previousBalance"]');
const lineRefusal = () =>
  nbsp(
    container.querySelector('[data-cy="allocCustomRefused-0-previousBalance"]')
      ?.textContent ?? ''
  );
const allocated = () =>
  nbsp(
    [...container.querySelectorAll('div')].find((d) =>
      /^Κατανεμήθηκε:/.test(d.textContent)
    )?.textContent ?? ''
  );
const customLine = async (amount, line) => {
  await addDraft(amount);
  await click(container.querySelector('[data-cy="allocMode-0-custom"]'));
  if (line !== undefined) await typeInto(lineBox(), line);
};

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

const READ = [
  ['1.200', 1200],
  ['1.200,50', 1200.5],
  ['1.500', 1500],
  ['1.234,56 €', 1234.56],
  ['1200', 1200],
  ['1200,50', 1200.5],
  ['1200.50', 1200.5],
  ['12,5', 12.5],
  ['1.5', 1.5],
  ['1.50', 1.5]
];
const NOT_AMOUNTS = [['1.2.3,45'], ['1e3'], ['1,234'], ['12,345'], ['12abc']];

describe('a new payment’s discount and extra charge', () => {
  it.each([['promo'], ['extracharge']])(
    'the %s box is a text box, asking the phone for a decimal keyboard',
    async (field) => {
      await mount();
      await addDraft('5000');
      await click(button(FIELD[field]));
      expect(byId(`payments.0.${field}`).type).toBe('text');
      expect(byId(`payments.0.${field}`).getAttribute('inputmode')).toBe(
        'decimal'
      );
    }
  );

  describe.each([['promo'], ['extracharge']])('%s', (field) => {
    it.each(READ)(`«%s» in the ${field} is sent as %d`, async (text, n) => {
      await mount();
      await addDraft('5000');
      await typeField(field, text);
      await save();
      expect(lastSent()).toEqual([
        expect.objectContaining({ amount: 5000, [field]: n })
      ]);
    });

    it.each(NOT_AMOUNTS)(
      `a text that is not an amount in the ${field}: «%s», «Μη έγκυρη μορφή» under it, nothing sent`,
      async (text) => {
        await mount();
        await addDraft('5000');
        await typeField(field, text);
        await save();
        expect(mockPayRent).not.toHaveBeenCalled();
        expect(onError).toHaveBeenCalled();
        expect(under(byId(`payments.0.${field}`))).toBe(INVALID);
        expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(INVALID);
        expect(byId(`payments.0.${field}`).value).toBe(text);
      }
    );

    it(`an emptied ${field} sends what it sent: nothing of it`, async () => {
      await mount();
      await addDraft('5000');
      await typeField(field, '12');
      await typeInto(byId(`payments.0.${field}`), '');
      await save();
      expect(lastSent()[0][field]).toBeUndefined();
    });
  });

  it('«-5» in the extra charge: refused with its bounds, under the box and in the toast', async () => {
    await mount();
    await addDraft('5000');
    await typeField('extracharge', '-5');
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    expect(under(byId('payments.0.extracharge'))).toBe(EXTRA_BOUNDS);
    expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(EXTRA_BOUNDS);
  });

  it('«-5» in the discount: refused with the app’s «Πολύ μικρό», under the box and in the toast; nothing sent', async () => {
    await mount();
    await addDraft('5000');
    await typeField('promo', '-5');
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    expect(under(byId('payments.0.promo'))).toBe('Πολύ μικρό');
    expect(nbsp(mockToast.error.mock.calls[0][0])).toBe('Πολύ μικρό');
  });

  it('a discount with no amount is still refused as before', async () => {
    await mount();
    await addDraft();
    await typeField('promo', '1.200');
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    expect(mockToast.error.mock.calls[0][0]).toBe(
      tEl('Add an amount, or clear the discount, extra charge and note.')
    );
  });

  it('a discount of «1.200,50» above the month’s total is refused under the discount, as before', async () => {
    await mount({ ...baseRent, totalAmount: 1000 });
    await addDraft('100');
    await typeField('promo', '1.200,50');
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    expect(under(byId('payments.0.promo'))).toBe(
      'Η έκπτωση (1.200,50 €) δεν μπορεί να ξεπερνά το σύνολο του μήνα (1.000,00 €).'
    );
  });
});

describe('a refused discount or extra charge in a CLOSED section', () => {
  const closeField = async (field) => click(button(FIELD[field]));
  it.each([
    ['promo', '1e3', INVALID],
    ['promo', '1.2.3,45', INVALID],
    ['promo', '-5', 'Πολύ μικρό'],
    ['extracharge', '1e3', INVALID],
    ['extracharge', '-5', EXTRA_BOUNDS]
  ])(
    'a new payment: the %s section closed over «%s»; «Εκτέλεση» opens it, the sentence under the box and in the toast',
    async (field, text, sentence) => {
      await mount();
      await addDraft('5000');
      await typeField(field, text);
      await closeField(field);
      expect(byId(`payments.0.${field}`)).toBeNull();
      await save();
      expect(mockPayRent).not.toHaveBeenCalled();
      expect(byId(`payments.0.${field}`).value).toBe(text);
      expect(under(byId(`payments.0.${field}`))).toBe(sentence);
      expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(sentence);
    }
  );

  it('a new payment: a discount above the month’s total in a closed section; «Εκτέλεση» opens it, the sentence under it', async () => {
    await mount({ ...baseRent, totalAmount: 1000 });
    await addDraft('100');
    await typeField('promo', '1.200,50');
    await closeField('promo');
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    const OVER =
      'Η έκπτωση (1.200,50 €) δεν μπορεί να ξεπερνά το σύνολο του μήνα (1.000,00 €).';
    expect(under(byId('payments.0.promo'))).toBe(OVER);
    expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(OVER);
  });

  it('a new payment: the second draft’s closed extra charge is the one opened', async () => {
    await mount();
    await addDraft('100');
    await click(container.querySelector('[data-cy="addNewPayment"]'));
    await typeInto(byId('payments.1.amount'), '200');
    const trigger = () =>
      [...container.querySelectorAll('button')].filter(
        (b) => b.textContent.trim() === FIELD.extracharge
      )[1];
    await click(trigger());
    await typeInto(byId('payments.1.extracharge'), '1e3');
    await click(trigger());
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    expect(byId('payments.0.extracharge')).toBeNull();
    expect(under(byId('payments.1.extracharge'))).toBe(INVALID);
  });

  it.each([
    [1, 'Έκπτωση'],
    [2, 'Έκτακτη χρέωση']
  ])(
    'a saved payment: box %s holds a refused text; its section cannot be closed while it does',
    async (i, title) => {
      await mount({
        ...baseRent,
        payments: [stored({ promo: 5, extracharge: 5 })]
      });
      await openTile();
      await typeInto(tileBoxes()[i], '1e3');
      await click(button(title, tile()));
      expect(tileBoxes()[i].value).toBe('1e3');
      expect(under(tileBoxes()[i])).toBe(INVALID);
      expect(apply().disabled).toBe(true);
      // corrected, the section closes again when he asks
      await typeInto(tileBoxes()[i], '5');
      await click(button(title, tile()));
      expect(tileBoxes()).toHaveLength(2);
    }
  );
});

describe('a saved payment’s boxes', () => {
  it('the three boxes are text boxes; a stored 1200.5 shows «1200,5», a discount of 12.345 «12,345»', async () => {
    await mount({
      ...baseRent,
      payments: [stored({ amount: 1200.5, promo: 12.345, extracharge: 7 })]
    });
    await openTile();
    const boxes = tileBoxes();
    expect(boxes.map((b) => b.type)).toEqual(['text', 'text', 'text']);
    expect(boxes.map((b) => b.value)).toEqual(['1200,5', '12,345', '7']);
  });

  // MUST HOLD: opened and applied untouched, a saved payment sends exactly its stored numbers
  it.each([
    ['cents', stored({ amount: 1200.5 })],
    ['three decimals', stored({ amount: 12.345, promo: 1.234 })],
    [
      'a float’s tail',
      stored({ amount: 100.10000000000001, extracharge: 0.30000000000000004 })
    ],
    [
      'a discount and an extra charge',
      stored({ amount: 80, promo: 20, extracharge: 5.5 })
    ],
    [
      'an allocation of three decimals',
      stored({
        amount: 50,
        allocation: [
          {
            category: 'previousBalance',
            lineKey: 'previousBalance',
            amount: 33.333
          },
          { category: 'extracharge', lineKey: 'extracharge', amount: 16.667 }
        ]
      })
    ],
    [
      'one allocation line',
      stored({
        amount: 40,
        allocation: [
          {
            category: 'previousBalance',
            lineKey: 'previousBalance',
            amount: 40
          }
        ]
      })
    ]
  ])(
    'a saved payment (%s) opened and applied untouched sends exactly what it sends unopened',
    async (what, payment) => {
      const rent = { ...baseRent, payments: [payment] };
      await mount(rent);
      await save();
      const unopened = lastSent();
      await act(async () => root.unmount());
      root = createRoot(container);
      ref = React.createRef();
      await mount(rent);
      await openTile();
      // untouched, it applies (the edit form closes)
      expect(apply().disabled).toBe(false);
      await click(apply());
      expect(
        container.querySelector('[data-cy="savedPayment-0"] input')
      ).toBeNull();
      await save();
      // the numbers of the payment (an empty allocation is sent as none, as before)
      const numbers = ([p]) => ({
        amount: p.amount,
        promo: p.promo,
        extracharge: p.extracharge,
        allocation: (p.allocation || []).map((a) => [a.lineKey, a.amount])
      });
      expect(numbers(lastSent())).toEqual(numbers(unopened));
      expect(lastSent()[0].amount).toBe(payment.amount);
      expect(lastSent()[0].promo).toBe(payment.promo || 0);
      expect(lastSent()[0].extracharge).toBe(payment.extracharge || 0);
      if (payment.allocation)
        expect(lastSent()[0].allocation).toEqual(payment.allocation);
    }
  );

  it.each([
    ['untouched', null],
    ['with its amount typed «1.200»', '1.200']
  ])(
    'a saved payment applied %s keeps its note, reference, date and type as stored',
    async (what, text) => {
      const p = stored({
        amount: 100,
        type: 'transfer',
        reference: 'ΔΟΚΙΜΗ-ΑΝΑΦΟΡΑ-1',
        description: 'ΔΟΚΙΜΗ ΣΗΜΕΙΩΣΗ'
      });
      await mount({ ...baseRent, payments: [p] });
      await openTile();
      if (text) await typeInto(tileBoxes()[0], text);
      await click(apply());
      await save();
      expect(lastSent()).toEqual([
        expect.objectContaining({
          amount: text ? 1200 : 100,
          date: p.date,
          type: 'transfer',
          reference: 'ΔΟΚΙΜΗ-ΑΝΑΦΟΡΑ-1',
          description: 'ΔΟΚΙΜΗ ΣΗΜΕΙΩΣΗ'
        })
      ]);
    }
  );

  it.each(READ)(
    'a saved payment’s «Ποσό» typed «%s» is sent as %d, the rest as stored',
    async (text, n) => {
      await mount({
        ...baseRent,
        payments: [stored({ amount: 100, promo: 3.333, extracharge: 2 })]
      });
      await openTile();
      await typeInto(tileBoxes()[0], text);
      await click(apply());
      await save();
      expect(lastSent()).toEqual([
        expect.objectContaining({ amount: n, promo: 3.333, extracharge: 2 })
      ]);
    }
  );

  it('the discount of a saved payment typed «1.200,50» is sent as 1200.5, its amount as stored', async () => {
    await mount({
      ...baseRent,
      payments: [stored({ amount: 100.10000000000001 })]
    });
    await openTile();
    await openTileCollapse('Έκπτωση');
    await typeInto(tileBoxes()[1], '1.200,50');
    await click(apply());
    await save();
    expect(lastSent()).toEqual([
      expect.objectContaining({ amount: 100.10000000000001, promo: 1200.5 })
    ]);
  });

  it.each(NOT_AMOUNTS)(
    'a saved payment’s box with «%s»: the refused text’s sentence shows, «Εφαρμογή αλλαγών» is disabled; corrected, it applies',
    async (text) => {
      await mount({ ...baseRent, payments: [stored()] });
      await openTile();
      await typeInto(tileBoxes()[0], text);
      expect(under(tileBoxes()[0])).toBe(INVALID);
      expect(apply().disabled).toBe(true);
      await typeInto(tileBoxes()[0], '1.200');
      expect(under(tileBoxes()[0])).toBe('');
      expect(apply().disabled).toBe(false);
      await click(apply());
      await save();
      expect(lastSent()[0].amount).toBe(1200);
    }
  );

  it('a refused discount or extra charge in a saved payment: its sentence, the button disabled', async () => {
    await mount({
      ...baseRent,
      payments: [stored({ promo: 5, extracharge: 5 })]
    });
    await openTile();
    for (const i of [1, 2]) {
      await typeInto(tileBoxes()[i], '1.2.3,45');
      expect(under(tileBoxes()[i])).toBe(INVALID);
      expect(apply().disabled).toBe(true);
      await typeInto(tileBoxes()[i], '5');
      expect(apply().disabled).toBe(false);
    }
  });

  it('typed back to what it showed: the stored number itself', async () => {
    await mount({ ...baseRent, payments: [stored({ amount: 12.345 })] });
    await openTile();
    await typeInto(tileBoxes()[0], '12');
    await typeInto(tileBoxes()[0], '12,345');
    expect(apply().disabled).toBe(false);
    await click(apply());
    await save();
    expect(lastSent()[0].amount).toBe(12.345);
  });

  it('«Ακύρωση» of the edit changes nothing', async () => {
    await mount({ ...baseRent, payments: [stored({ amount: 1200.5 })] });
    await openTile();
    await typeInto(tileBoxes()[0], '1.2.3,45');
    await click(button('Ακύρωση', tile()));
    await save();
    expect(lastSent()).toEqual([expect.objectContaining({ amount: 1200.5 })]);
  });

  it('a tile edited, then a second tile edited, and a new payment beside them', async () => {
    await mount({
      ...baseRent,
      payments: [stored({ amount: 100 }), stored({ amount: 200.5 })]
    });
    await openTile(0);
    await typeInto(tileBoxes(0)[0], '1.200');
    await click(apply(0));
    await openTile(1);
    await typeInto(tileBoxes(1)[0], '1.500,25');
    await click(apply(1));
    await addDraft('1.200,50');
    await save();
    expect(lastSent().map((p) => p.amount)).toEqual([1200, 1500.25, 1200.5]);
  });

  it('a window another window changed (409), then a second press: the edited figure is sent again', async () => {
    mockPayRent
      .mockRejectedValueOnce({ response: { status: 409, data: {} } })
      .mockResolvedValueOnce({});
    await mount({ ...baseRent, payments: [stored()] });
    await openTile();
    await typeInto(tileBoxes()[0], '1.200');
    await click(apply());
    await save();
    await save();
    expect(sentPayments().map((ps) => ps[0].amount)).toEqual([1200, 1200]);
  });
});

describe('the custom split’s lines', () => {
  it('a line is a text box, asking the phone for a decimal keyboard', async () => {
    await mount();
    await customLine('1200');
    expect(lineBox().type).toBe('text');
    expect(lineBox().getAttribute('inputmode')).toBe('decimal');
  });

  it.each(READ.filter(([, n]) => n <= 2000))(
    'a line typed «%s» is counted and sent as %d',
    async (text, n) => {
      await mount();
      await customLine('2000', text);
      expect(allocated()).toMatch(
        new RegExp(
          `^Κατανεμήθηκε: ${nbsp(mockMoney(n)).replace(/\./g, '\\.')} / 2\\.000,00 €`
        )
      );
      await save();
      expect(lastSent()[0].allocation.map((a) => a.amount)).toEqual([n]);
    }
  );

  it.each([...NOT_AMOUNTS, ['0,001'], ['12,345']])(
    'a line with «%s» is refused: «Μη έγκυρη μορφή» under the line and in the toast, nothing sent',
    async (text) => {
      await mount();
      await customLine('1200', text);
      expect(lineRefusal()).toBe(INVALID);
      expect(lineBox().getAttribute('aria-invalid')).toBe('true');
      await save();
      expect(mockPayRent).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalled();
      expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(INVALID);
    }
  );

  it.each([['-5'], ['−0,5']])(
    'a negative line «%s» is refused with the minimum (0,00 €), nothing sent',
    async (text) => {
      await mount();
      await customLine('1200', text);
      expect(lineRefusal()).toBe(LINE_MIN);
      await save();
      expect(mockPayRent).not.toHaveBeenCalled();
      expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(LINE_MIN);
    }
  );

  it('a refused line in the SECOND new payment blocks «Εκτέλεση» with its sentence', async () => {
    await mount();
    await addDraft('100');
    await click(container.querySelector('[data-cy="addNewPayment"]'));
    await typeInto(byId('payments.1.amount'), '1.200');
    await click(container.querySelector('[data-cy="allocMode-1-custom"]'));
    await typeInto(
      container.querySelector('[data-cy="allocCustom-1-previousBalance"]'),
      '1.2.3,45'
    );
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(INVALID);
  });

  it('the live line and the request carry the same amounts («1.200,50» of a payment of 1.500)', async () => {
    await mount();
    await customLine('1.500', '1.200,50');
    expect(allocated()).toMatch(
      /^Κατανεμήθηκε: 1\.200,50 € \/ 1\.500,00 € — 299,50 €/
    );
    await save();
    const [p] = lastSent();
    expect(p.amount).toBe(1500);
    expect(p.allocation.map((a) => a.amount)).toEqual([1200.5]);
  });

  it('a line above what is owed is sent as before (2.500 of a payment of 2.500, 2.000 owed)', async () => {
    await mount();
    await customLine('2.500', '2.500');
    await save();
    expect(lastSent()[0].allocation.map((a) => a.amount)).toEqual([2500]);
  });

  it('lines above the amount: the over-allocation toast, as before; nothing sent', async () => {
    await mount();
    await customLine('1.000', '1.200,50');
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
    expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(
      nbsp(tEl('Over-allocated by {{amount}}', { amount: mockMoney(200.5) }))
    );
  });

  it('the amount changed after the line was typed: the live line follows it, the request too', async () => {
    await mount();
    await customLine('1.200', '1.000');
    await typeInto(byId('payments.0.amount'), '1.500');
    expect(allocated()).toMatch(/^Κατανεμήθηκε: 1\.000,00 € \/ 1\.500,00 €/);
    await save();
    expect(lastSent()[0]).toEqual(
      expect.objectContaining({
        amount: 1500,
        allocation: [expect.objectContaining({ amount: 1000 })]
      })
    );
  });

  it('a refused line, the mode switched away: no refusal, no allocation sent; back: refused again', async () => {
    await mount();
    await customLine('1.200', '1.2.3,45');
    await click(container.querySelector('[data-cy="allocMode-0-auto"]'));
    await save();
    expect(lastSent()).toEqual([expect.objectContaining({ amount: 1200 })]);
    expect(lastSent()[0].allocation).toBeUndefined();
    mockPayRent.mockReset();
    await click(container.querySelector('[data-cy="allocMode-0-custom"]'));
    expect(lineRefusal()).toBe(INVALID);
    await save();
    expect(mockPayRent).not.toHaveBeenCalled();
  });

  it('a refused line: the live line says what is counted, and nothing of what would happen to the rest', async () => {
    await mount();
    await customLine('1.200', '1.2.3,45');
    expect(allocated()).toBe('Κατανεμήθηκε: 0,00 € / 1.200,00 €');
    await typeInto(lineBox(), '');
    expect(allocated()).toBe(
      'Κατανεμήθηκε: 0,00 € / 1.200,00 € — ' +
        tEl('auto-spread will be applied')
    );
  });

  it('typed and typed back: «1.2.3,45» corrected to «1.200» is counted and sent', async () => {
    await mount();
    await customLine('1.200', '1.2.3,45');
    await typeInto(lineBox(), '1.200');
    expect(lineRefusal()).toBe('');
    await save();
    expect(lastSent()[0].allocation.map((a) => a.amount)).toEqual([1200]);
  });
});

// MUST HOLD 1 for these boxes: every amount of plain digits, or of one decimal separator (comma
// or dot) with one or two decimals, reads EXACTLY as the number box read it. Today's path, frozen:
// Chromium turned the comma into a dot, and the forms read the rest with Number().
describe('must-hold 1: plain digits and one decimal separator read as the number box read them', () => {
  const today = (t) => Number(t.replace(',', '.'));
  // the whole space (3.200.006 texts), or a tenth of each part of it (320.006) where a whole
  // schema is parsed for each text
  const space = function* (top = 1) {
    for (let i = 0; i <= 999999 / top; i += 1) yield String(i);
    for (let i = 0; i <= 9999 / top; i += 1) {
      for (let d = 0; d <= 9; d += 1) {
        yield `${i},${d}`;
        yield `${i}.${d}`;
      }
      for (let d = 0; d <= 99; d += 1) {
        const dd = String(d).padStart(2, '0');
        yield `${i},${dd}`;
        yield `${i}.${dd}`;
      }
    }
    for (const t of ['0', '00', '007', '0012,5', '10000000', '9999999,99'])
      yield t;
  };

  jest.setTimeout(120_000);
  it('a custom line (readSplitLine): 3.200.006 texts as today', () => {
    let n = 0;
    const differ = [];
    for (const t of space()) {
      n += 1;
      const line = readSplitLine(t);
      if ((line.refusal || line.n !== today(t)) && differ.length < 10)
        differ.push(t);
    }
    expect(differ).toEqual([]);
    expect(n).toBe(3200006);
  });

  it('a new payment’s discount and extra charge (the schema): 320.006 texts as today', () => {
    let n = 0;
    const differ = [];
    for (const t of space(10)) {
      n += 1;
      const r = paymentSchema.safeParse({
        amount: 100,
        date: '2026-01-05',
        type: 'cash',
        promo: t,
        extracharge: t
      });
      if (
        (!r.success ||
          r.data.promo !== today(t) ||
          r.data.extracharge !== today(t)) &&
        differ.length < 10
      )
        differ.push(t);
    }
    expect(differ).toEqual([]);
    expect(n).toBe(320006);
  });
});

// MONEY-SPACE (order of 02/01/2027): a space that does not group thousands was thrown away
// («12 34» read 1234) and a third decimal digit was counted on the number («1234,560» read
// 1234,56). The window's other boxes refuse them now as they refuse «1.2.3,45».
const SPACE_SLIPS = [['12 34'], ['1.20 0,55'], ['1234,560'], ['1.200,550']];
describe('MONEY-SPACE — the payment window’s other boxes', () => {
  describe.each([['promo'], ['extracharge']])('%s', (field) => {
    it.each(SPACE_SLIPS)(
      `MONEY-SPACE ${field}: «%s», «Μη έγκυρη μορφή» under it, nothing sent`,
      async (text) => {
        await mount();
        await addDraft('5000');
        await typeField(field, text);
        await save();
        expect(mockPayRent).not.toHaveBeenCalled();
        expect(under(byId(`payments.0.${field}`))).toBe(INVALID);
        expect(byId(`payments.0.${field}`).value).toBe(text);
      }
    );
    it(`MONEY-SPACE ${field}: «1 200» is sent as 1200`, async () => {
      await mount();
      await addDraft('5000');
      await typeField(field, '1 200');
      await save();
      expect(lastSent()).toEqual([
        expect.objectContaining({ amount: 5000, [field]: 1200 })
      ]);
    });
  });
  it.each(SPACE_SLIPS)(
    'MONEY-SPACE saved payment «%s»: the sentence shows, «Εφαρμογή αλλαγών» is disabled, nothing applied',
    async (text) => {
      await mount({ ...baseRent, payments: [stored()] });
      await openTile();
      await typeInto(tileBoxes()[0], text);
      expect(under(tileBoxes()[0])).toBe(INVALID);
      expect(apply().disabled).toBe(true);
    }
  );
  it.each(SPACE_SLIPS)(
    'MONEY-SPACE custom split line «%s»: refused under the line, nothing sent',
    async (text) => {
      await mount();
      await customLine('1200', text);
      expect(lineRefusal()).toBe(INVALID);
      await save();
      expect(mockPayRent).not.toHaveBeenCalled();
    }
  );
});
