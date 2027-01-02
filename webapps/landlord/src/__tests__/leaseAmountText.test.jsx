/**
 * @jest-environment jsdom
 */
import React from 'react';
import moment from 'moment';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import LeaseContractForm, {
  validate
} from '../components/tenants/forms/LeaseContractForm';
import LeaseContractFormBefore, {
  validate as validateBefore
} from './fixtures/LeaseContractForm.4fd04d42';
import { readAmountBoxOrZero } from '../utils/numberformat';
import { StoreContext } from '../store/index';

// The lease form's four amount boxes (order NUMBERBOX-L): the rent of each property, the
// deposit, the deposit refund of a terminated lease and a recurring expense's amount. They were
// <input type="number">: the browser rewrote what the landlord typed, and «1.200» typed as the
// rent was saved as a rent of 1,20 € for every month. They are text boxes now, read as the app's
// other amount boxes read a typed amount. The real form is mounted in Greek; the Radix Select is
// replaced by plain buttons (jsdom cannot open it), its onValueChange is the real one. What an
// untouched lease sends is compared with the form as it is deployed, frozen in
// fixtures/LeaseContractForm.4fd04d42.js. Synthetic data only.

global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const transCore = require('next-translate/lib/cjs/transCore').default;
const tEl = transCore({
  config: { keySeparator: false, nsSeparator: false, defaultNS: 'common' },
  allNamespaces: { common: require('../../locales/el/common.json') },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});
const mockT = (...a) => tEl(...a);
jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: mockT })
}));
// the real store module signs tokens with a library jsdom cannot load; the form reads the
// organisation's locale from its context only
jest.mock('../store/index', () => ({
  // eslint-disable-next-line global-require
  StoreContext: require('react').createContext({})
}));
// nanoid 5 is an ES module jest does not load; the keys only have to differ
let mockKeys = 0;
jest.mock('nanoid', () => ({ nanoid: () => `key-${(mockKeys += 1)}` }));
jest.mock('../components/ui/select', () => {
  // eslint-disable-next-line global-require
  const R = require('react');
  const h = R.createElement;
  const Ctx = R.createContext({});
  return {
    Select: ({ value, onValueChange, children }) =>
      h(
        Ctx.Provider,
        { value: { value, onValueChange } },
        h('div', { 'data-select': '', 'data-value': value ?? '' }, children)
      ),
    SelectTrigger: ({ children }) => h('div', null, children),
    SelectValue: () => null,
    SelectContent: ({ children }) => h('div', null, children),
    SelectItem: ({ value, children }) => {
      const { onValueChange } = R.useContext(Ctx);
      return h(
        'button',
        {
          type: 'button',
          'data-option': value,
          onClick: () => onValueChange(value)
        },
        children
      );
    }
  };
});

const INVALID = 'Μη έγκυρη μορφή';
const RENT_MIN = 'Ενοίκιο: από 0,00 € και πάνω.';
const DEPOSIT_RANGE = 'Εγγύηση: από 0,00 € έως 10.000.000,00 €.';
const REFUND_RANGE =
  'Ποσό επιστροφής εγγύησης: από 0,00 € έως 10.000.000,00 €.';
const EXPENSE_MIN = 'Ποσό: από 0,00 € και πάνω.';
const RENT_ZERO = 'Ενοίκιο 0 —';

const STORE = { organization: { selected: { locale: 'el', currency: 'EUR' } } };
const LEASES = [
  {
    _id: 'lease-1',
    name: 'ΤΒ-ΜΙΣΘΩΣΗ',
    numberOfTerms: 12,
    timeRange: 'months',
    active: true
  }
];
const PROPERTIES = [
  { _id: 'p1', name: 'ΤΒ-ΔΙΑΜΕΡΙΣΜΑ-1', price: 500, status: 'occupied' },
  { _id: 'p2', name: 'ΤΒ-ΔΙΑΜΕΡΙΣΜΑ-2', price: 300, status: 'occupied' },
  { _id: 'p8', name: 'ΤΒ-ΔΙΑΜΕΡΙΣΜΑ-8', status: 'vacant' },
  { _id: 'p9', name: 'ΤΒ-ΔΙΑΜΕΡΙΣΜΑ-9', price: 450.125, status: 'vacant' },
  // a price stored as text (a legacy record)
  { _id: 'p7', name: 'ΤΒ-ΔΙΑΜΕΡΙΣΜΑ-7', price: '450.125', status: 'vacant' }
];
const expense = (amount, more = {}) => ({
  title: 'ΚΟΙΝΟΧΡΗΣΤΑ',
  ...(amount === undefined ? {} : { amount }),
  beginDate: '01/01/2026',
  endDate: '31/12/2026',
  ...more
});
// A stored tenant as GET /tenants/:id gives it: dates DD/MM/YYYY, each property with its document.
const tenantOf = ({
  rents = [500],
  expenses = [],
  terminationDate,
  ...more
} = {}) => ({
  _id: 'tenant-1',
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  leaseId: 'lease-1',
  lease: LEASES[0],
  beginDate: '01/01/2026',
  endDate: '31/12/2026',
  ...(terminationDate ? { terminationDate, terminated: true } : {}),
  properties: rents.map((rent, i) => ({
    propertyId: `p${i + 1}`,
    property: PROPERTIES[i],
    rent,
    expenses: expenses[i] || [],
    entryDate: '01/01/2026',
    exitDate: '31/12/2026'
  })),
  ...more
});

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
let container;
let root;
let onSubmit;

const mount = async (tenant, Form = LeaseContractForm) => {
  mockKeys = 0;
  await act(async () => {
    root.render(
      <StoreContext.Provider value={STORE}>
        <Form
          tenant={tenant}
          leases={LEASES}
          properties={PROPERTIES}
          onSubmit={onSubmit}
          readOnly={false}
        />
      </StoreContext.Provider>
    );
  });
};
const remount = async () => {
  await act(async () => root.unmount());
  root = createRoot(container);
};
const flush = async () => {
  for (let i = 0; i < 10; i += 1) await nextTask();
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
const click = async (el) => {
  await act(async () => {
    el.click();
    await flush();
  });
};
const save = () => click(container.querySelector('[data-cy="submit"]'));
const byId = (id) => document.getElementById(id);
const BOXES = {
  rent: () => byId('properties.0.rent'),
  deposit: () => byId('guaranty'),
  refund: () => byId('guarantyPayback'),
  expense: () => byId('properties.0.expenses.0.amount')
};
// the tenant each box is shown for: the refund only for a terminated lease
const TENANT_FOR = {
  rent: () => tenantOf(),
  deposit: () => tenantOf(),
  refund: () => tenantOf({ terminationDate: '30/06/2026' }),
  expense: () => tenantOf({ expenses: [[expense(30)]] })
};
// where each box's figure is in what the form hands on
const FIGURE_OF = {
  rent: (sent) => sent.properties[0].rent,
  deposit: (sent) => sent.guaranty,
  refund: (sent) => sent.guarantyPayback,
  expense: (sent) => sent.properties[0].expenses[0].amount
};
const refusalUnder = (el) =>
  el.parentElement.querySelector('p.text-destructive')?.textContent ?? null;
const rentZeroShown = () =>
  !!BOXES.rent().parentElement.querySelector('p.text-oxide') &&
  BOXES.rent()
    .parentElement.querySelector('p.text-oxide')
    .textContent.startsWith(RENT_ZERO);
const sent = () => onSubmit.mock.calls.map(([body]) => body);
const lastSent = () => sent()[sent().length - 1];
// the expense keys are random in the app (nanoid): the same tenant opened twice gives others
const sameKeys = (body) =>
  body === undefined
    ? undefined
    : JSON.parse(JSON.stringify(body, (k, v) => (k === 'key' ? 'k' : v)));

beforeAll(() => moment.locale('el'));
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  onSubmit = jest.fn(() => Promise.resolve());
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

// What an untouched lease sends, opened and saved with nothing typed, on the form as deployed.
const sentBefore = async (tenant) => {
  await remount();
  await mount(tenant, LeaseContractFormBefore);
  await save();
  const body = lastSent();
  onSubmit.mockClear();
  await remount();
  return body;
};

describe('the four amount boxes are text boxes', () => {
  it('rent, deposit, refund and a recurring expense: type text, a decimal keyboard', async () => {
    await mount(tenantOf({ terminationDate: '30/06/2026', expenses: [[expense(30)]] }));
    for (const [name, box] of Object.entries(BOXES)) {
      expect([name, box().type, box().inputMode]).toEqual([
        name,
        'text',
        'decimal'
      ]);
    }
  });
});

describe.each(Object.keys(BOXES))('the %s box: what a typed text is sent as', (name) => {
  it.each([
    ['1.200', 1200],
    ['1.200,50', 1200.5],
    ['1.500', 1500],
    ['1.234,56 €', 1234.56],
    ['1.5', 1.5],
    ['1.50', 1.5],
    ['1200,50', 1200.5],
    ['0,5', 0.5],
    ['750', 750]
  ])(`${name}: «%s» is sent as %p`, async (text, n) => {
    await mount(TENANT_FOR[name]());
    await typeInto(BOXES[name](), text);
    await save();
    expect(sent()).toHaveLength(1);
    expect(FIGURE_OF[name](lastSent())).toBe(n);
    expect(refusalUnder(BOXES[name]())).toBe(null);
  });

  it.each(['1.2.3,45', '1e3', '1,234', '12,345', '12abc', '1.2345'])(
    `${name}: «%s» is refused with «${INVALID}» under it, nothing sent`,
    async (text) => {
      await mount(TENANT_FOR[name]());
      await typeInto(BOXES[name](), text);
      await save();
      expect(sent()).toEqual([]);
      expect(refusalUnder(BOXES[name]())).toBe(INVALID);
      expect(BOXES[name]().value).toBe(text);
    }
  );

  it(`${name}: «-5» keeps the sentence of its minimum`, async () => {
    await mount(TENANT_FOR[name]());
    await typeInto(BOXES[name](), '-5');
    await save();
    expect(sent()).toEqual([]);
    expect(refusalUnder(BOXES[name]())).toBe(
      { rent: RENT_MIN, deposit: DEPOSIT_RANGE, refund: REFUND_RANGE, expense: EXPENSE_MIN }[name]
    );
  });

  it(`${name}: an emptied box is sent as 0`, async () => {
    await mount(TENANT_FOR[name]());
    await typeInto(BOXES[name](), '');
    await save();
    expect(sent()).toHaveLength(1);
    expect(FIGURE_OF[name](lastSent())).toBe(0);
  });
});

describe('above 10.000.000 the deposit and the refund keep their sentence', () => {
  it.each([
    ['deposit', DEPOSIT_RANGE],
    ['refund', REFUND_RANGE]
  ])('%s: «10.000.000,01» refused with its maximum', async (name, sentence) => {
    await mount(TENANT_FOR[name]());
    await typeInto(BOXES[name](), '10.000.000,01');
    await save();
    expect(sent()).toEqual([]);
    expect(refusalUnder(BOXES[name]())).toBe(sentence);
    await typeInto(BOXES[name](), '10.000.000');
    await save();
    expect(FIGURE_OF[name](lastSent())).toBe(10000000);
  });
});

// MUST HOLD 5: whatever is stored, a number or a text, an untouched lease sends what the
// deployed form sends. Each case also names the figures sent, so that the guard outlives the
// frozen copy: { rents, guaranty, guarantyPayback, expenses } or null (nothing sent).
const F = (rents, guaranty, guarantyPayback, expenses = rents.map(() => [])) => ({
  rents,
  guaranty,
  guarantyPayback,
  expenses
});
// a stored figure of every box the same value, the refund shown (a terminated lease)
const allBoxes = (x) =>
  tenantOf({
    rents: [x],
    guaranty: x,
    guarantyPayback: x,
    terminationDate: '30/06/2026',
    expenses: [[expense(x)]]
  });
const STORED = [
  ['cents', tenantOf({ rents: [650.5], guaranty: 1300.25 }), F([650.5], 1300.25, 0)],
  ['three decimals', tenantOf({ rents: [333.333], guaranty: 0.125 }), F([333.333], 0.125, 0)],
  [
    'a float’s tail',
    tenantOf({ rents: [0.1 + 0.2], guaranty: 0.1 + 0.7 }),
    F([0.1 + 0.2], 0.1 + 0.7, 0)
  ],
  ['zero', tenantOf({ rents: [0], guaranty: 0 }), F([0], 0, 0)],
  ['no deposit', tenantOf({ rents: [500] }), F([500], 0, 0)],
  [
    'two properties and recurring expenses',
    tenantOf({
      rents: [400, 250.75],
      guaranty: 800,
      expenses: [
        [expense(30), expense(12.345, { title: 'ΘΕΡΜΑΝΣΗ' })],
        [expense(0.1 + 0.2), expense(0)]
      ]
    }),
    F([400, 250.75], 800, 0, [
      [30, 12.345],
      [0.1 + 0.2, 0]
    ])
  ],
  [
    'an expense stored with no amount, null, or a number as text',
    tenantOf({
      expenses: [[expense(undefined), expense(null), expense('30'), expense('12.5')]]
    }),
    // the form reads an absent amount from its empty box: 0, as the number box did
    F([500], 0, 0, [[0, 0, 30, 12.5]]),
    // validate reads the stored tenant, no box: absent stays absent, as it did
    F([500], 0, 0, [[undefined, 0, 30, 12.5]])
  ],
  [
    'a terminated lease and its refund',
    tenantOf({
      rents: [500],
      guaranty: 1000,
      guarantyPayback: 999.999,
      terminationDate: '30/06/2026'
    }),
    F([500], 1000, 999.999)
  ],
  // a figure stored as TEXT (a legacy record) is what the number box made of it, Number(x):
  // never read as typed text ("123.456" is not 123456)
  ['every box the text "123.456"', allBoxes('123.456'), F([123.456], 123.456, 123.456, [[123.456]])],
  ['every box the text "650.5"', allBoxes('650.5'), F([650.5], 650.5, 650.5, [[650.5]])],
  ['every box the text "1e3"', allBoxes('1e3'), F([1000], 1000, 1000, [[1000]])],
  ['every box the text ""', allBoxes(''), F([0], 0, 0, [[0]])],
  ['every box the text " 12 "', allBoxes(' 12 '), F([12], 12, 12, [[12]])],
  ['every box true', allBoxes(true), F([1], 1, 1, [[1]])],
  ['every box the text "abc": refused', allBoxes('abc'), null]
];
const figuresOf = (body) =>
  body
    ? F(
        body.properties.map((p) => p.rent),
        body.guaranty,
        body.guarantyPayback,
        body.properties.map((p) => p.expenses.map((e) => e.amount))
      )
    : null;

describe('an untouched lease sends exactly what it sends today', () => {
  it.each(STORED)('untouched, %s: the same body as the deployed form', async (what, tenant, figures) => {
    const before = await sentBefore(tenant);
    await mount(tenant);
    await save();
    expect(sent()).toHaveLength(figures ? 1 : 0);
    expect(figuresOf(lastSent())).toEqual(figures);
    expect(JSON.stringify(sameKeys(lastSent()))).toBe(
      JSON.stringify(sameKeys(before))
    );
  });

  it('the stored figures are shown as the app writes amounts: «650,5», «1300,25», «0,30000000000000004»', async () => {
    await mount(
      tenantOf({
        rents: [650.5],
        guaranty: 1300.25,
        expenses: [[expense(0.1 + 0.2)]]
      })
    );
    expect(BOXES.rent().value).toBe('650,5');
    expect(BOXES.deposit().value).toBe('1300,25');
    expect(BOXES.expense().value).toBe('0,30000000000000004');
  });

  it('a figure stored as the text "123.456" is shown as the number it was read as: «123,456»', async () => {
    await mount(allBoxes('123.456'));
    expect(Object.values(BOXES).map((box) => box().value)).toEqual([
      '123,456',
      '123,456',
      '123,456',
      '123,456'
    ]);
  });

  it.each([
    ['rent', '1.200', (b) => (b.properties[0].rent = 1200)],
    ['deposit', '2.000', (b) => (b.guaranty = 2000)],
    ['refund', '150,5', (b) => (b.guarantyPayback = 150.5)],
    ['expense', '45', (b) => (b.properties[0].expenses[0].amount = 45)]
  ])('one box typed (%s «%s»): only that figure changes', async (name, text, change) => {
    const tenant = tenantOf({
      rents: [333.333, 0.1 + 0.2],
      guaranty: 0.125,
      guarantyPayback: 999.999,
      terminationDate: '30/06/2026',
      expenses: [[expense(12.345)], [expense(0.1 + 0.2)]]
    });
    const before = sameKeys(await sentBefore(tenant));
    await mount(tenant);
    await typeInto(BOXES[name](), text);
    await save();
    const expected = {
      rent: F([1200, 0.1 + 0.2], 0.125, 999.999, [[12.345], [0.1 + 0.2]]),
      deposit: F([333.333, 0.1 + 0.2], 2000, 999.999, [[12.345], [0.1 + 0.2]]),
      refund: F([333.333, 0.1 + 0.2], 0.125, 150.5, [[12.345], [0.1 + 0.2]]),
      expense: F([333.333, 0.1 + 0.2], 0.125, 999.999, [[45], [0.1 + 0.2]])
    }[name];
    expect(figuresOf(lastSent())).toEqual(expected);
    change(before);
    expect(JSON.stringify(sameKeys(lastSent()))).toBe(JSON.stringify(before));
  });
});

describe('typed and typed back', () => {
  it('«1.200» then erased to «1»: sent 1', async () => {
    await mount(tenantOf());
    await typeInto(BOXES.rent(), '1.200');
    await typeInto(BOXES.rent(), '1');
    await save();
    expect(FIGURE_OF.rent(lastSent())).toBe(1);
  });

  it('a refused text, then corrected: the corrected figure is sent', async () => {
    await mount(tenantOf());
    await typeInto(BOXES.rent(), '1.2.3,45');
    await save();
    expect(sent()).toEqual([]);
    expect(refusalUnder(BOXES.rent())).toBe(INVALID);
    await typeInto(BOXES.rent(), '1.234,50');
    expect(refusalUnder(BOXES.rent())).toBe(null);
    await save();
    expect(sent().map(FIGURE_OF.rent)).toEqual([1234.5]);
  });

  it('a stored figure typed over, then emptied: sent 0', async () => {
    await mount(tenantOf({ rents: [650.5] }));
    await typeInto(BOXES.rent(), '700');
    await typeInto(BOXES.rent(), '');
    await save();
    expect(FIGURE_OF.rent(lastSent())).toBe(0);
  });

  it('a stored figure of three decimals retyped as the same text: the stored number', async () => {
    await mount(tenantOf({ rents: [333.333] }));
    await typeInto(BOXES.rent(), '333,3');
    await typeInto(BOXES.rent(), '333,333');
    await save();
    expect(FIGURE_OF.rent(lastSent())).toBe(333.333);
  });

  it('a figure of three decimals typed in ANOTHER box than the one that holds it is refused', async () => {
    await mount(tenantOf({ rents: [333.333, 250] }));
    await typeInto(byId('properties.1.rent'), '333,333');
    await save();
    expect(sent()).toEqual([]);
    expect(refusalUnder(byId('properties.1.rent'))).toBe(INVALID);
  });
});

describe('a property chosen puts its price in the rent', () => {
  const choose = async (row, propertyId) => {
    const selects = [...container.querySelectorAll('[data-select]')].filter(
      (s) => s.querySelector(`[data-option="${propertyId}"]`)
    );
    await click(selects[row].querySelector(`[data-option="${propertyId}"]`));
  };

  it.each([
    ['p9', 'the number 450.125'],
    ['p7', 'the text "450.125"']
  ])('the price of %s, %s, chosen and saved untouched: sent exactly 450.125, as today', async (id) => {
    const before = await (async () => {
      await remount();
      await mount(tenantOf(), LeaseContractFormBefore);
      await choose(0, id);
      await save();
      const body = lastSent();
      onSubmit.mockClear();
      await remount();
      return body;
    })();
    await mount(tenantOf());
    await choose(0, id);
    expect(BOXES.rent().value).toBe('450,125');
    await save();
    expect(lastSent().properties.map((p) => [p.propertyId, p.rent])).toEqual([
      [id, 450.125]
    ]);
    expect(JSON.stringify(sameKeys(lastSent()))).toBe(JSON.stringify(sameKeys(before)));
  });

  it('a property with no price: the rent 0 and the «Ενοίκιο 0» sentence', async () => {
    await mount(tenantOf());
    await choose(0, 'p8');
    expect(BOXES.rent().value).toBe('0');
    expect(rentZeroShown()).toBe(true);
    await save();
    expect(FIGURE_OF.rent(lastSent())).toBe(0);
  });

  it('the price chosen, then the rent typed over: «1.200» sent 1200', async () => {
    await mount(tenantOf());
    await choose(0, 'p9');
    await typeInto(BOXES.rent(), '1.200');
    await save();
    expect(FIGURE_OF.rent(lastSent())).toBe(1200);
  });

  it('a property added, chosen, its price sent', async () => {
    await mount(tenantOf());
    await click(container.querySelector('[data-cy="addPropertiesItem"]'));
    await choose(1, 'p9');
    expect(byId('properties.1.rent').value).toBe('450,125');
    await save();
    expect(lastSent().properties.map((p) => [p.propertyId, p.rent])).toEqual([
      ['p1', 500],
      ['p9', 450.125]
    ]);
  });
});

describe('validate (the new tenant’s steps) accepts what it accepts today', () => {
  it.each([
    ...STORED,
    ['a new tenant with nothing yet', { _id: 'tenant-2', name: 'ΔΟΚΙΜΗ ΒΗΤΑ' }, null],
    ['a negative rent', tenantOf({ rents: [-5] }), null],
    ['a deposit above the maximum', tenantOf({ guaranty: 10000001 }), null]
  ])('validate, %s: the same answer as today', async (what, tenant, ...expected) => {
    // [figures sent by the form, figures read by validate when they differ]
    const figures = expected.length > 1 ? expected[1] : expected[0];
    // a refusal: the same boxes refused (a stored text that is no number is now refused with
    // «Invalid format», where zod's own English sentence was)
    const answer = (p) =>
      p.then(
        (v) => JSON.stringify(sameKeys(v)),
        (e) => `refused ${JSON.stringify(e.issues.map((i) => i.path))}`
      );
    mockKeys = 0;
    const before = await answer(validateBefore(tenant));
    mockKeys = 0;
    const parsed = await validate(tenant).catch(() => null);
    expect(figuresOf(parsed)).toEqual(figures);
    mockKeys = 0;
    expect(await answer(validate(tenant))).toBe(before);
  });
});

describe('the «Ενοίκιο 0» sentence reads the box as the save does', () => {
  it.each([
    ['', true],
    ['0', true],
    ['0,00', true],
    ['0.00', true],
    ['1.200', false],
    ['0,5', false],
    ['1.2.3,45', false],
    ['1e3', false]
  ])('rent «%s»: the sentence shown: %p', async (text, shown) => {
    await mount(tenantOf());
    expect(rentZeroShown()).toBe(false);
    await typeInto(BOXES.rent(), text);
    expect(rentZeroShown()).toBe(shown);
  });

  it('a stored rent of 0: shown; a stored 0,30000000000000004: not', async () => {
    await mount(tenantOf({ rents: [0] }));
    expect(rentZeroShown()).toBe(true);
    await remount();
    await mount(tenantOf({ rents: [0.1 + 0.2] }));
    expect(rentZeroShown()).toBe(false);
  });
});

describe('the save pressed again, refused, and the tenant read anew', () => {
  it('a second press before the answer: nothing more is sent', async () => {
    let answer;
    onSubmit.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer = resolve;
        })
    );
    await mount(tenantOf());
    await typeInto(BOXES.rent(), '1.200');
    await save();
    expect(container.querySelector('[data-cy="submit"]').disabled).toBe(true);
    await save();
    expect(sent().map(FIGURE_OF.rent)).toEqual([1200]);
    await act(async () => {
      answer();
      await flush();
    });
  });

  it('a refused request (the server answers 422), then a second press: the typed figures are sent again', async () => {
    // What the tenant page does with the form's figures (pages/[organization]/tenants/[id].js,
    // onSubmit): the request refused, it shows the server's reason in a toast and resolves;
    // the tenant is not read again. Here the first request is refused, the second accepted.
    const toasts = [];
    const requests = [];
    onSubmit.mockImplementation(async (part) => {
      requests.push(part);
      try {
        if (requests.length === 1)
          throw Object.assign(new Error('Request failed with status code 422'), {
            response: { status: 422, data: { message: 'ΑΡΝΗΣΗ ΔΟΚΙΜΗΣ' } }
          });
      } catch (error) {
        if (error?.response?.status === 422) toasts.push(error.response.data.message);
      }
    });
    await mount(tenantOf({ guaranty: 100 }));
    await typeInto(BOXES.rent(), '1.200');
    await typeInto(BOXES.deposit(), '2.400,50');
    await save();
    expect(toasts).toEqual(['ΑΡΝΗΣΗ ΔΟΚΙΜΗΣ']);
    expect([BOXES.rent().value, BOXES.deposit().value]).toEqual(['1.200', '2.400,50']);
    await save();
    expect(toasts).toHaveLength(1);
    expect(sent().map((b) => [b.properties[0].rent, b.guaranty])).toEqual([
      [1200, 2400.5],
      [1200, 2400.5]
    ]);
  });

  it('the tenant read anew after a save: the boxes show the stored figures, and send them untouched', async () => {
    await mount(tenantOf({ rents: [500], guaranty: 100 }));
    await typeInto(BOXES.rent(), '1.200,50');
    await save();
    await mount(tenantOf({ rents: [1200.5], guaranty: 100.005 }));
    expect(BOXES.rent().value).toBe('1200,5');
    expect(BOXES.deposit().value).toBe('100,005');
    await save();
    expect([FIGURE_OF.rent(lastSent()), FIGURE_OF.deposit(lastSent())]).toEqual([
      1200.5, 100.005
    ]);
  });
});

// MUST HOLD 1: every amount of plain digits, or of one decimal separator (comma or dot) with one
// or two decimals, is read exactly as the number box read it. Today's path, frozen: Chromium
// turned the comma into a dot and `z.coerce.number()` read the rest with Number().
describe('must-hold 1: plain digits and one decimal separator, as today', () => {
  const today = (t) => Number(t.replace(',', '.'));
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
    for (const t of ['', '0', '00', '007', '0012,5', '10000000', '9999999,99']) yield t;
  };

  it('the reader of the four boxes: exactly as today (3.200.007 texts)', () => {
    let n = 0;
    const differ = [];
    for (const t of TEXTS()) {
      n += 1;
      if (readAmountBoxOrZero(t) !== today(t) && differ.length < 10) differ.push(t);
    }
    expect(differ).toEqual([]);
    expect(n).toBe(3200007);
  });

  it('typed into the four boxes of the form and saved: every 4999th text, exactly as today', async () => {
    await mount(
      tenantOf({
        guarantyPayback: 0,
        terminationDate: '30/06/2026',
        expenses: [[expense(30)]]
      })
    );
    const differ = [];
    let i = 0;
    let n = 0;
    for (const t of TEXTS()) {
      i += 1;
      if (i % 4999 === 0 || i > 3200000) {
        n += 1;
        for (const box of Object.values(BOXES)) await typeInto(box(), t);
        await save();
        const got = Object.keys(BOXES).map((name) => FIGURE_OF[name](lastSent()));
        if (got.some((g) => g !== today(t)) && differ.length < 10) differ.push(t);
      }
    }
    expect(differ).toEqual([]);
    expect(sent()).toHaveLength(n);
    expect(n).toBeGreaterThan(600);
  }, 120_000);
});

// MONEY-SPACE (order of 02/01/2027): a space was thrown away before the reader read («12 34» was
// saved as 1234) and the decimals were counted on the number («1234,560» was 1234,56). Refused
// now as «1.2.3,45» is; «1 200» is 1200 as before.
describe.each(Object.keys(BOXES))('MONEY-SPACE — the %s box', (name) => {
  it.each(['12 34', '1.20 0,55', '1234,560', '1.200,550'])(
    `MONEY-SPACE lease ${name}: «%s» is refused with «${INVALID}» under it, nothing sent`,
    async (text) => {
      await mount(TENANT_FOR[name]());
      await typeInto(BOXES[name](), text);
      await save();
      expect(sent()).toEqual([]);
      expect(refusalUnder(BOXES[name]())).toBe(INVALID);
      expect(BOXES[name]().value).toBe(text);
      // a refused text is no rent of 0: not the sentence of a lease that bills nothing
      if (name === 'rent') expect(rentZeroShown()).toBe(false);
    }
  );
  it(`MONEY-SPACE lease ${name}: «1 200» is sent as 1200`, async () => {
    await mount(TENANT_FOR[name]());
    await typeInto(BOXES[name](), '1 200');
    await save();
    expect(sent()).toHaveLength(1);
    expect(FIGURE_OF[name](lastSent())).toBe(1200);
  });
});
