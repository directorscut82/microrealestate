/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import OwnerPaymentDialog, {
  _readAmount
} from '../components/owners/OwnerPaymentDialog';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import el from '../../locales/el/common.json';
import OwnerPaymentDialogBefore from './fixtures/OwnerPaymentDialog.adacc2e6';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { stableOwnerTxnId } from '../utils/ownerPayment';
import { StoreContext } from '../store';

// The owner's payment window (order NUMBERBOX-3): «Ποσό» and the custom split's line boxes were
// <input type="number">, and the browser rewrote what the landlord typed: «1.200» was recorded as
// 1,20 €, «1.200,50» as 1,20 €, a custom line «1.200,50» as 1,20 € (the rest kept as credit). They
// are text boxes now, read by ONE reader built on the app's amount reader. What a payment typed as
// before sends, its txnId included, is compared with the window as it is deployed, frozen in
// fixtures/OwnerPaymentDialog.adacc2e6.js, which is given what Chromium made of the text (the
// comma as a dot). The real window in Greek; only the drawer, the select, the date picker, the
// request and the toasts are replaced. Synthetic data only.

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

const mockTranslate = {};
jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: mockTranslate.t })
}));
const mockPay = jest.fn();
jest.mock('../utils/restcalls', () => ({
  QueryKeys: {
    OWNERS: 'owners',
    BUILDINGS: 'buildings',
    DASHBOARD: 'dashboard',
    ACCOUNTING: 'accounting'
  },
  payOwner: (...a) => mockPay(...a)
}));
const mockToast = { success: jest.fn(), warning: jest.fn(), error: jest.fn() };
jest.mock('sonner', () => ({
  toast: {
    success: (...a) => mockToast.success(...a),
    warning: (...a) => mockToast.warning(...a),
    error: (...a) => mockToast.error(...a)
  }
}));
jest.mock('../components/ui/drawer', () => {
  // eslint-disable-next-line global-require
  const R = require('react');
  const box = (tag) => {
    const Box = ({ children }) => R.createElement(tag, null, children);
    return Box;
  };
  return {
    Drawer: ({ open, children }) =>
      open ? R.createElement('div', { 'data-drawer': '' }, children) : null,
    DrawerContent: box('div'),
    DrawerFooter: box('div'),
    DrawerHeader: box('div'),
    DrawerTitle: box('h2')
  };
});
jest.mock('../components/ui/select', () => {
  // eslint-disable-next-line global-require
  const R = require('react');
  const Ctx = R.createContext({});
  return {
    Select: ({ value, onValueChange, children }) =>
      R.createElement(
        Ctx.Provider,
        { value: { value, onValueChange } },
        R.createElement('div', { 'data-select': value ?? '' }, children)
      ),
    SelectTrigger: ({ children }) => R.createElement('div', null, children),
    SelectValue: () => null,
    SelectContent: ({ children }) => R.createElement('div', null, children),
    SelectItem: ({ value, children }) => {
      const { onValueChange } = R.useContext(Ctx);
      return R.createElement(
        'button',
        {
          type: 'button',
          'data-select-item': value,
          onClick: () => onValueChange?.(value)
        },
        children
      );
    }
  };
});
jest.mock('../components/ui/date-picker-input', () => ({
  DatePickerInput: () => null
}));
jest.mock('../hooks/usePaymentTypes', () => ({
  __esModule: true,
  default: () => ({
    itemList: [
      { id: 'transfer', value: 'transfer', label: 'Μεταφορά' },
      { id: 'cash', value: 'cash', label: 'Μετρητά' }
    ],
    itemMap: {}
  })
}));

const transCore = require('next-translate/lib/cjs/transCore').default;
mockTranslate.t = transCore({
  config: {
    keySeparator: false,
    nsSeparator: false,
    defaultNS: 'common',
    logger: () => {}
  },
  allNamespaces: { common: el },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});

const INVALID = 'Μη έγκυρη μορφή';
const NO_AMOUNT = 'Εισάγετε ποσό πληρωμής';
const store = { organization: { selected: { locale: 'el', currency: 'EUR' } } };
const clean = (s) =>
  String(s).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
const nextTask = () => new Promise((r) => setTimeout(r, 0));

// ── an owner of one building who owes two charges of 1.500,00 € ──────────────────────────
const KEY = 'n:δοκιμη αλφα|999000045';
const ALFA = { buildingId: 'bA', buildingName: 'ΚΤΙΡΙΟ ΑΛΦΑ' };
const line = (id, term, amount, outstanding = amount) => ({
  ownerExpenseId: id,
  ...ALFA,
  term,
  amount,
  outstanding,
  paidAmount: amount - outstanding,
  source: 'expense',
  description: 'ΔΙΑΧΕΙΡΙΣΗ',
  propertyId: `p-${id}`,
  unitFloor: 1
});
const OWNER = {
  ownerKey: KEY,
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  taxId: '999000045',
  totalAmount: 3000,
  totalPaid: 0,
  totalOutstanding: 3000,
  totalCredit: 0,
  charges: [line('nov', 2026110100, 1500), line('dec', 2026120100, 1500)],
  buildingBalances: [{ ...ALFA, outstanding: 3000, credit: 0 }],
  paymentHistory: [],
  settlements: [],
  ownedProperties: [{ propertyId: 'bA-0', ...ALFA }]
};

let container;
let root;
let client;
const render = async (Dialog, open = true, owner = OWNER) => {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <StoreContext.Provider value={store}>
          <Dialog open={open} setOpen={() => {}} owner={owner} />
        </StoreContext.Provider>
      </QueryClientProvider>
    );
  });
};
const byText = (sel, text) =>
  [...container.querySelectorAll(sel)].find(
    (e) => clean(e.textContent) === text
  );
const click = async (e) => {
  await act(async () => {
    e.click();
    for (let i = 0; i < 5; i += 1) await nextTask();
  });
};
const fill = async (input, value) => {
  const set = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value'
  ).set;
  await act(async () => {
    set.call(input, String(value));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const open = async (Dialog = OwnerPaymentDialog, owner = OWNER) => {
  await render(Dialog, true, owner);
  await click(byText('button', 'Προσθήκη καταβολής'));
};
const amountBox = (i = 0) =>
  container.querySelector(`[id="ownerPay.${i}.amount"]`);
const addDraft = () => click(byText('button', 'Προσθήκη νέας καταβολής'));
// the custom split's line boxes (no id, a placeholder), in the order of the charges
const lineBoxes = () => [
  ...container.querySelectorAll('input[placeholder]:not([id])')
];
const custom = () => click(byText('button', 'Προσαρμοσμένη κατανομή'));
const specific = async (id) => {
  await click(byText('button', 'Συγκεκριμένη χρέωση'));
  await click(container.querySelector(`[data-select-item="${id}"]`));
};
const record = () => click(byText('button', 'Εκτέλεση'));
const underAmount = (i = 0) =>
  [...amountBox(i).parentElement.querySelectorAll('p.text-destructive')].map(
    (p) => clean(p.textContent)
  );
const underLine = (box) => {
  const next = box.parentElement.nextElementSibling;
  return next && next.matches('p.text-destructive')
    ? clean(next.textContent)
    : null;
};
const sent = () => mockPay.mock.calls.map(([, body]) => body.payment ?? body);
const bodies = () => mockPay.mock.calls.map(([key, body]) => [key, body]);
const toasts = (f) => f.mock.calls.map((c) => clean(c[0]));
const allocated = () =>
  clean(
    [...container.querySelectorAll('span')].find(
      (s) => clean(s.textContent) === 'Κατανεμήθηκε'
    ).nextElementSibling.textContent
  );
// the payment without its key, as the key is derived from it
const typed = (body) => {
  const { txnId: _id, creditBuildingId: _b, ...rest } = body;
  return rest;
};

// What Chromium made of a text typed in a number box, for the texts typed as before: a comma
// became a dot («1200,5» → «1200.5»); a minus and its figures stayed.
const chromium = (t) => t.replace(',', '.');
const money = (n) =>
  clean(
    new Intl.NumberFormat('el-GR', {
      style: 'currency',
      currency: 'EUR',
      minimumFractionDigits: 2
    }).format(n)
  );
// One payment typed into a window of its own and pressed: the requests, the toasts of a refusal,
// and the live «Κατανεμήθηκε» just before the press. The frozen deployed window is given what
// Chromium made of the text.
let payOnce;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockPay.mockReset();
  mockPay.mockResolvedValue({});
  for (const f of Object.values(mockToast)) f.mockReset();
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});
const remount = async () => {
  await act(async () => root.unmount());
  root = createRoot(container);
};
payOnce = async (Dialog, text, mode, lines, owner = OWNER) => {
  await remount();
  mockPay.mockClear();
  mockToast.error.mockClear();
  await open(Dialog, owner);
  const t = Dialog === OwnerPaymentDialog ? (s) => s : chromium;
  await fill(amountBox(), t(text));
  let live = null;
  if (mode === 'custom') {
    await custom();
    for (let i = 0; i < lines.length; i += 1)
      await fill(lineBoxes()[i], t(lines[i]));
    live = allocated();
  }
  if (mode === 'specific') await specific('nov');
  await record();
  return { bodies: bodies(), errors: toasts(mockToast.error), live };
};

describe('the boxes are text boxes', () => {
  it('«Ποσό» and the custom lines: type text, a decimal keyboard, no step, min or max', async () => {
    await open();
    await fill(amountBox(), '100');
    await custom();
    for (const box of [amountBox(), ...lineBoxes()]) {
      expect([
        box.type,
        box.inputMode,
        box.getAttribute('step'),
        box.getAttribute('min'),
        box.getAttribute('max')
      ]).toEqual(['text', 'decimal', null, null, null]);
    }
    expect(lineBoxes()).toHaveLength(2);
  });
});

describe('«Ποσό»: what a typed text records', () => {
  it.each([
    ['1.200', 1200],
    ['1.200,50', 1200.5],
    ['1.500', 1500],
    ['1.234,56 €', 1234.56],
    ['1.5', 1.5],
    ['1.50', 1.5],
    ['1200,50', 1200.5],
    ['0,5', 0.5]
  ])('«%s» is recorded as %p, with the key of that number', async (text, n) => {
    await open();
    await fill(amountBox(), text);
    await record();
    expect(sent().map((b) => b.amount)).toEqual([n]);
    const [body] = sent();
    expect(body.txnId).toBe(stableOwnerTxnId(KEY, typed(body)));
    expect(body.allocation).toBeUndefined();
    expect(underAmount()).toEqual([]);
  });

  it.each(['1.2.3,45', '1e3', '1,234', '12,345', '12abc', '1.2345'])(
    `«%s» is refused: «${INVALID}» under «Ποσό» and in the toast, nothing sent`,
    async (text) => {
      await open();
      await fill(amountBox(), text);
      expect(underAmount()).toEqual([INVALID]);
      await record();
      expect(mockPay).not.toHaveBeenCalled();
      expect(toasts(mockToast.error)).toEqual([INVALID]);
      expect(amountBox().value).toBe(text);
    }
  );

  // A minus or a figure below a cent: no refusal of its own, the deployed window's outcome for
  // that number (no amount, or the cent it rounds to).
  it.each([
    ['-5', null],
    ['-0,5', null],
    ['0,001', null],
    ['0,004', null],
    ['0,005', 0.01],
    ['0,009', 0.01]
  ])('«%s»: what the deployed window does with that number (sent: %p)', async (text, n) => {
    const before = await payOnce(OwnerPaymentDialogBefore, text, 'auto', []);
    const now = await payOnce(OwnerPaymentDialog, text, 'auto', []);
    expect(now).toEqual(before);
    expect(now.bodies.map(([, b]) => b.amount)).toEqual(n === null ? [] : [n]);
    expect(now.errors).toEqual(n === null ? [NO_AMOUNT] : []);
    expect(underAmount()).toEqual([]);
  });

  it('«−5» (the typographic minus): no amount, «Εισάγετε ποσό πληρωμής», nothing under the box', async () => {
    await open();
    await fill(amountBox(), '−5');
    expect(underAmount()).toEqual([]);
    await record();
    expect(mockPay).not.toHaveBeenCalled();
    expect(toasts(mockToast.error)).toEqual([NO_AMOUNT]);
  });

  it.each(['', '0', '0,00', '   '])(
    `«%s»: no amount, as today: «${NO_AMOUNT}», nothing sent, no sentence under the box`,
    async (text) => {
      await open();
      await fill(amountBox(), text);
      expect(underAmount()).toEqual([]);
      await record();
      expect(mockPay).not.toHaveBeenCalled();
      expect(toasts(mockToast.error)).toEqual([NO_AMOUNT]);
    }
  );

  it('above 100.000.000: its sentence, as today', async () => {
    await open();
    await fill(amountBox(), '100.000.000,01');
    expect(underAmount()).toEqual([
      'Το ποσό δεν μπορεί να ξεπερνά τα 100.000.000,00 €.'
    ]);
    await record();
    expect(mockPay).not.toHaveBeenCalled();
  });

  it('above everything he owes: the extra named and the whole amount sent, as today', async () => {
    await open();
    await fill(amountBox(), '4.000');
    expect(
      [...container.querySelectorAll('[data-owner-extra]')].map((e) =>
        clean(e.textContent)
      )
    ).toEqual(['1.000,00 € χωρίς κατανομή σε γραμμή (καταγράφεται ως πίστωση)']);
    await record();
    expect(sent().map((b) => b.amount)).toEqual([4000]);
  });

  it('«Συγκεκριμένη χρέωση»: «1.200» on a charge of 1.500: sent 1200 on it; «1.600» refused with its sentence', async () => {
    await open();
    await fill(amountBox(), '1.600');
    await specific('nov');
    expect(underAmount()).toEqual([
      'Το ποσό για αυτή τη χρέωση (1.600,00 €) ξεπερνά το υπόλοιπό της (1.500,00 €).'
    ]);
    await record();
    expect(mockPay).not.toHaveBeenCalled();
    await fill(amountBox(), '1.200');
    await record();
    expect(sent().map((b) => [b.amount, b.allocation])).toEqual([
      [1200, [{ ownerExpenseId: 'nov', amount: 1200 }]]
    ]);
  });
});

describe('the custom split: what a typed line records', () => {
  const split = async (amount, lines) => {
    await open();
    await fill(amountBox(), amount);
    await custom();
    for (let i = 0; i < lines.length; i += 1)
      if (lines[i] !== null) await fill(lineBoxes()[i], lines[i]);
  };

  it('amount «2.000», a line «1.200,50»: the live line «1.200,50 € / 2.000,00 €», sent 1200.5 on it and 2000 in all', async () => {
    await split('2.000', ['1.200,50']);
    expect(allocated()).toBe('1.200,50 € / 2.000,00 €');
    await record();
    expect(sent().map((b) => [b.amount, b.allocation])).toEqual([
      [2000, [{ ownerExpenseId: 'nov', amount: 1200.5 }]]
    ]);
    expect(sent()[0].txnId).toBe(stableOwnerTxnId(KEY, typed(sent()[0])));
  });

  it('two lines «1.200» and «300,25»: the live line is the sum sent', async () => {
    await split('1.500,25', ['1.200', '300,25']);
    expect(allocated()).toBe('1.500,25 € / 1.500,25 €');
    await record();
    const [body] = sent();
    expect(body.allocation).toEqual([
      { ownerExpenseId: 'nov', amount: 1200 },
      { ownerExpenseId: 'dec', amount: 300.25 }
    ]);
    expect(body.allocation.reduce((s, a) => s + a.amount, 0)).toBe(1500.25);
  });

  it.each(['1.2.3,45', '1e3', '1,234', 'abc'])(
    `a line «%s» is refused: «${INVALID}» under THAT line and in the toast, nothing sent`,
    async (text) => {
      await split('2.000', ['100', text]);
      expect([underLine(lineBoxes()[0]), underLine(lineBoxes()[1])]).toEqual([
        null,
        INVALID
      ]);
      await record();
      expect(mockPay).not.toHaveBeenCalled();
      expect(toasts(mockToast.error)).toEqual([INVALID]);
      // a refused line is no figure in the live line
      expect(allocated()).toBe('100,00 € / 2.000,00 €');
    }
  );

  // A negative line, one below a cent, one of «0,009», one above what its charge owes: no refusal
  // of its own, the deployed window's request (a line above its charge is sent: the server
  // answers it), and the live line is what is sent.
  it.each([
    ['100', ['-5', '100'], [{ ownerExpenseId: 'dec', amount: 100 }]],
    ['100', ['0,001', '100'], [{ ownerExpenseId: 'dec', amount: 100 }]],
    ['100', ['0,009', '10'], [{ ownerExpenseId: 'nov', amount: 0.01 }, { ownerExpenseId: 'dec', amount: 10 }]],
    ['2000', ['1600', ''], [{ ownerExpenseId: 'nov', amount: 1600 }]],
    ['100', ['-0,5', ''], null]
  ])('amount «%s», lines %j: the deployed window’s outcome; the live line is what is sent', async (amount, lines, allocation) => {
    const before = await payOnce(OwnerPaymentDialogBefore, amount, 'custom', lines);
    const now = await payOnce(OwnerPaymentDialog, amount, 'custom', lines);
    expect(now.bodies).toEqual(before.bodies);
    expect(now.errors).toEqual(before.errors);
    expect(now.bodies.map(([, b]) => b.allocation)).toEqual(allocation ? [allocation] : []);
    if (allocation) {
      const sum = allocation.reduce((t, a) => t + a.amount, 0);
      expect(now.live).toBe(`${money(sum)} / ${money(Number(amount))}`);
      expect(now.errors).toEqual([]);
    } else {
      expect(now.errors).toEqual(['Εισάγετε ποσό για τουλάχιστον μία χρέωση']);
    }
  });

  it('lines above the amount: «Υπερκατανομή κατά 50,00 €» live and in the toast, nothing sent, as today', async () => {
    await split('100', ['150']);
    expect(clean(container.textContent)).toContain('Υπερκατανομή κατά 50,00 €');
    await record();
    expect(mockPay).not.toHaveBeenCalled();
    expect(toasts(mockToast.error)).toEqual(['Υπερκατανομή κατά 50,00 €']);
  });

  it('an emptied line and «0»: no line, as today; no line at all: «Εισάγετε ποσό για τουλάχιστον μία χρέωση»', async () => {
    await split('100', ['', '0']);
    expect([underLine(lineBoxes()[0]), underLine(lineBoxes()[1])]).toEqual([
      null,
      null
    ]);
    await record();
    expect(mockPay).not.toHaveBeenCalled();
    expect(toasts(mockToast.error)).toEqual([
      'Εισάγετε ποσό για τουλάχιστον μία χρέωση'
    ]);
  });
});

describe('two drafts in one window', () => {
  const two = async (a, b) => {
    await open();
    await fill(amountBox(0), a);
    await addDraft();
    await fill(amountBox(1), b);
  };

  it.each([
    ['1.2.3,45', '100'],
    ['100', '1.2.3,45']
  ])('«%s» and «%s»: the refused one stops the press, nothing of either sent (as a refusal does today)', async (a, b) => {
    await two(a, b);
    await record();
    expect(mockPay).not.toHaveBeenCalled();
    expect(toasts(mockToast.error)).toHaveLength(1);
  });

  it('«-5» and «100»: the -5 is no payment and the 100 is sent, as the deployed window does', async () => {
    const sendTwo = async (Dialog, a, b) => {
      await remount();
      mockPay.mockClear();
      await open(Dialog);
      await fill(amountBox(0), a);
      await addDraft();
      await fill(amountBox(1), b);
      await record();
      return bodies();
    };
    const before = await sendTwo(OwnerPaymentDialogBefore, '-5', '100');
    const now = await sendTwo(OwnerPaymentDialog, '-5', '100');
    expect(now).toEqual(before);
    expect(now.map(([, b]) => b.amount)).toEqual([100]);
  });

  it('«1.200» and «300,50»: both sent, one after the other', async () => {
    await two('1.200', '300,50');
    await record();
    expect(sent().map((b) => b.amount)).toEqual([1200, 300.5]);
  });

  it('a refused draft removed: the other is sent', async () => {
    await two('1.2.3,45', '100');
    await click(
      container.querySelectorAll('button[aria-label="Ακύρωση"]')[0]
    );
    await record();
    expect(sent().map((b) => b.amount)).toEqual([100]);
  });

  it('a draft emptied: the other is sent, as today', async () => {
    await two('', '100');
    await record();
    expect(sent().map((b) => b.amount)).toEqual([100]);
  });
});

// A PAYMENT TYPED AS BEFORE SENDS WHAT IT SENDS TODAY, ITS KEY INCLUDED: the frozen window is
// given what Chromium made of the same keystrokes (a comma became a dot).
describe('typed as before: the same payload and the same txnId as the deployed window', () => {
  const today = (t) => Math.round(Number(chromium(t)) * 100) / 100;
  it.each([
    ['1200', 'auto', []],
    ['1200,5', 'auto', []],
    ['1200.50', 'auto', []],
    ['0,5', 'auto', []],
    ['0012,5', 'auto', []],
    ['999', 'specific', []],
    ['1200,5', 'specific', []],
    ['1500', 'custom', ['1200,5', '299.5']],
    ['2000', 'custom', ['1200.50', '0,75']],
    ['1200.5', 'custom', ['1200,5', '']]
  ])('«%s», %s %j: the same body and key; the figures are the typed numbers', async (text, mode, lines) => {
    const before = (await payOnce(OwnerPaymentDialogBefore, text, mode, lines)).bodies;
    const now = (await payOnce(OwnerPaymentDialog, text, mode, lines)).bodies;
    expect(now).toHaveLength(1);
    expect(now).toEqual(before);
    const [[key, body]] = now;
    expect(key).toBe(KEY);
    expect(body.amount).toBe(today(text));
    if (mode === 'custom')
      expect(body.allocation).toEqual(
        lines
          .map((l, i) => ({
            ownerExpenseId: ['nov', 'dec'][i],
            amount: today(l || '0')
          }))
          .filter((a) => a.amount > 0)
      );
    expect(body.txnId).toBe(stableOwnerTxnId(KEY, typed(body)));
  });
});

// The three cases of the review of 3031b290 (NUMBERBOX-3, first look), as he wrote them.
describe('the review’s three cases', () => {
  const ownerOf = (charges) => ({
    ...OWNER,
    charges,
    totalOutstanding: charges.reduce((s, c) => s + c.outstanding, 0),
    buildingBalances: [
      { ...ALFA, outstanding: charges.reduce((s, c) => s + c.outstanding, 0), credit: 0 }
    ]
  });
  const extraLine = () =>
    [...container.querySelectorAll('[data-owner-extra]')].map((e) => clean(e.textContent));
  const TWO = () => ownerOf([line('nov', 2026110100, 100), line('dec', 2026120100, 100)]);

  it('1 — the live figures: «Ποσό» 100 with lines «0,009» and «10» read 10,01 € allocated and 89,99 € credit, and that is what is sent', async () => {
    await open(OwnerPaymentDialog, TWO());
    await fill(amountBox(), '100');
    await custom();
    await fill(lineBoxes()[0], '0,009');
    await fill(lineBoxes()[1], '10');
    expect(allocated()).toBe('10,01 € / 100,00 €');
    expect(extraLine()).toEqual(['89,99 € χωρίς κατανομή σε γραμμή (καταγράφεται ως πίστωση)']);
    await record();
    expect(sent().map((b) => [b.amount, b.allocation])).toEqual([
      [100, [{ ownerExpenseId: 'nov', amount: 0.01 }, { ownerExpenseId: 'dec', amount: 10 }]]
    ]);
  });

  it('1 — the live figures: «Ποσό» 200 with lines «101» and «10» read 111,00 € allocated and 89,00 € credit, and that is what is sent', async () => {
    await open(OwnerPaymentDialog, TWO());
    await fill(amountBox(), '200');
    await custom();
    await fill(lineBoxes()[0], '101');
    await fill(lineBoxes()[1], '10');
    expect(allocated()).toBe('111,00 € / 200,00 €');
    expect(extraLine()).toEqual(['89,00 € χωρίς κατανομή σε γραμμή (καταγράφεται ως πίστωση)']);
    expect(underLine(lineBoxes()[0])).toBe(null);
    await record();
    expect(sent().map((b) => [b.amount, b.allocation])).toEqual([
      [200, [{ ownerExpenseId: 'nov', amount: 101 }, { ownerExpenseId: 'dec', amount: 10 }]]
    ]);
  });

  it('2 — the answer lost after the server stored it: the second press SENDS the same payment and txnId, though the line is now above what is left', async () => {
    mockPay
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({ allocatedTotal: 75, alreadyRecorded: true });
    await open(OwnerPaymentDialog, ownerOf([line('nov', 2026110100, 100)]));
    await fill(amountBox(), '75');
    await custom();
    await fill(lineBoxes()[0], '75');
    await record();
    expect(toasts(mockToast.error)).toEqual(['Network Error']);
    // the list read anew: the 75 was stored, 25 is left on the charge
    await render(OwnerPaymentDialog, true, ownerOf([line('nov', 2026110100, 100, 25)]));
    expect(lineBoxes()[0].value).toBe('75');
    expect(underLine(lineBoxes()[0])).toBe(null);
    await record();
    const [first, second] = sent();
    expect(second).toEqual(first);
    expect(second.allocation).toEqual([{ ownerExpenseId: 'nov', amount: 75 }]);
    expect(toasts(mockToast.warning)).toEqual([
      'Αυτή ακριβώς η καταβολή έχει ήδη καταγραφεί. Για να καταγράψετε ξεχωριστή, αλλάξτε τη σημείωση, την αναφορά ή την ημερομηνία.'
    ]);
  });

  it('3 — the stale refused line: «Ποσό» 80, lines «1e2» and «30», the first charge paid elsewhere and the list read anew: the press is refused, nothing sent', async () => {
    await open(OwnerPaymentDialog, TWO());
    await fill(amountBox(), '80');
    await custom();
    await fill(lineBoxes()[0], '1e2');
    await fill(lineBoxes()[1], '30');
    expect(underLine(lineBoxes()[0])).toBe(INVALID);
    await render(OwnerPaymentDialog, true, ownerOf([line('dec', 2026120100, 100)]));
    expect(lineBoxes()).toHaveLength(1);
    await record();
    expect(mockPay).not.toHaveBeenCalled();
    expect(toasts(mockToast.error)).toEqual([INVALID]);
  });
});

// The lead's ruling on the review's second look: the lines of a split he switched away from, and
// the lines of a draft with no amount, are not sent, there or here, so a text in them that is not
// an amount stops nothing. The frozen deployed window holds a number where this one holds the
// refused text («100» for «1e2»).
describe('the lines that are not sent are not looked at, as in the deployed window', () => {
  const steps = async (Dialog, leftover, then) => {
    await remount();
    mockPay.mockClear();
    mockToast.error.mockClear();
    await open(Dialog);
    await fill(amountBox(), '80');
    await custom();
    await fill(lineBoxes()[0], leftover);
    await fill(lineBoxes()[1], '30');
    await then();
    await record();
    return { bodies: bodies(), errors: toasts(mockToast.error) };
  };
  const switchedToAuto = () => click(byText('button', 'Αυτόματα (παλαιότερα πρώτα)'));
  const emptiedAndAnother = async () => {
    await fill(amountBox(0), '');
    await addDraft();
    await fill(amountBox(1), '30');
  };

  it('a refused line left in a split switched to «Αυτόματα»: ONE request, the automatic payment of 80, as the deployed window sends it', async () => {
    const before = await steps(OwnerPaymentDialogBefore, '100', switchedToAuto);
    const now = await steps(OwnerPaymentDialog, '1e2', switchedToAuto);
    expect(now).toEqual(before);
    expect(now.errors).toEqual([]);
    expect(now.bodies).toHaveLength(1);
    const [[key, body]] = now.bodies;
    expect([key, body.amount, body.allocation]).toEqual([KEY, 80, undefined]);
    expect(body.txnId).toBe(stableOwnerTxnId(KEY, typed(body)));
  });

  it('a refused line left in a draft whose amount was emptied, and another payment of 30: the 30 is sent, as the deployed window sends it', async () => {
    const before = await steps(OwnerPaymentDialogBefore, '100', emptiedAndAnother);
    const now = await steps(OwnerPaymentDialog, '1e2', emptiedAndAnother);
    expect(now).toEqual(before);
    expect(now.errors).toEqual([]);
    expect(now.bodies.map(([key, b]) => [key, b.amount, b.allocation])).toEqual([
      [KEY, 30, undefined]
    ]);
    const [[, body]] = now.bodies;
    expect(body.txnId).toBe(stableOwnerTxnId(KEY, typed(body)));
  });
});

describe('typed and typed back, pressed twice, refused, closed', () => {
  it('«1.200» then erased to «1»: 1 sent', async () => {
    await open();
    await fill(amountBox(), '1.200');
    await fill(amountBox(), '1');
    await record();
    expect(sent().map((b) => b.amount)).toEqual([1]);
  });

  it('a refused text, then corrected: the corrected figure sent', async () => {
    await open();
    await fill(amountBox(), '1.2.3,45');
    await record();
    expect(mockPay).not.toHaveBeenCalled();
    await fill(amountBox(), '1.234,50');
    expect(underAmount()).toEqual([]);
    await record();
    expect(sent().map((b) => b.amount)).toEqual([1234.5]);
  });

  it('a second press before the answer: one request', async () => {
    let answer;
    mockPay.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
    await open();
    await fill(amountBox(), '1.200');
    await act(async () => {
      byText('button', 'Εκτέλεση').click();
      byText('button', 'Εκτέλεση').click();
      await nextTask();
    });
    await act(async () => {
      answer({ allocatedTotal: 1200 });
      for (let i = 0; i < 5; i += 1) await nextTask();
    });
    expect(sent().map((b) => b.amount)).toEqual([1200]);
  });

  it('a failed request, then a second press: the same figures and the same txnId', async () => {
    mockPay
      .mockRejectedValueOnce({
        response: { status: 409, data: { message: 'ΑΠΟΤΥΧΙΑ ΔΟΚΙΜΗΣ' } }
      })
      .mockResolvedValueOnce({ allocatedTotal: 1200 });
    await open();
    await fill(amountBox(), '1.200');
    await record();
    expect(toasts(mockToast.error)).toEqual(['ΑΠΟΤΥΧΙΑ ΔΟΚΙΜΗΣ']);
    expect(amountBox().value).toBe('1.200');
    await record();
    const [first, second] = sent();
    expect([first.amount, second.amount]).toEqual([1200, 1200]);
    expect(second.txnId).toBe(first.txnId);
  });

  it('the window closed and opened again: no draft, as today', async () => {
    await open();
    await fill(amountBox(), '1.2.3,45');
    await render(OwnerPaymentDialog, false);
    await render(OwnerPaymentDialog, true);
    expect(amountBox()).toBeNull();
    await click(byText('button', 'Προσθήκη καταβολής'));
    expect(amountBox().value).toBe('');
    expect(underAmount()).toEqual([]);
  });
});

// MUST HOLD 1: every amount of plain digits, or of one decimal separator (comma or dot) with one
// or two decimals, reads EXACTLY as the number box and the window read it: Chromium turned the
// comma into a dot and the window read the rest with `_round(Number(…))`. `_round` changes none
// of these texts (two decimals at most).
describe('must-hold 1: plain digits and one decimal separator, as today', () => {
  const today = (t) => Math.round((Number(t.replace(',', '.')) || 0) * 100) / 100;
  const TEXTS = function* texts() {
    for (let i = 0; i <= 999999; i += 1) yield String(i);
    for (let i = 0; i <= 9999; i += 1) {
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

  it('the window’s reader: exactly as today (3.200.006 texts)', () => {
    let n = 0;
    const differ = [];
    for (const t of TEXTS()) {
      n += 1;
      if (_readAmount(t) !== today(t) && differ.length < 10) differ.push(t);
    }
    expect(differ).toEqual([]);
    expect(n).toBe(3200006);
  });

  it('typed into «Ποσό» and recorded: every 4999th text, the amount and the key of today', async () => {
    await open();
    const differ = [];
    let i = 0;
    let n = 0;
    for (const t of TEXTS()) {
      i += 1;
      if (i % 4999 !== 0 || today(t) <= 0) continue;
      n += 1;
      mockPay.mockClear();
      await fill(amountBox(), t);
      await record();
      const [body] = sent();
      if (
        !body ||
        body.amount !== today(t) ||
        body.txnId !== stableOwnerTxnId(KEY, { ...typed(body), amount: today(t) })
      ) {
        if (differ.length < 10) differ.push(t);
      }
    }
    expect(differ).toEqual([]);
    expect(n).toBeGreaterThan(600);
  }, 120_000);
});
