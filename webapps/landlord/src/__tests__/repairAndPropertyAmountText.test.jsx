/**
 * @jest-environment jsdom
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import RepairList, { repairSchema } from '../components/buildings/RepairList';
import PropertyForm, {
  propertySchema
} from '../components/properties/PropertyForm';
import RepairListMain from './fixtures/RepairList.adacc2e6';
import PropertyFormMain from './fixtures/PropertyForm.adacc2e6';
import { applyZodTranslator } from '../utils/zodErrorMap';
import { StoreContext } from '../store';

// A repair's «Εκτιμώμενο Κόστος» / «Πραγματικό Κόστος» and a property's «Ενοίκιο» (order
// NUMBERBOX-4B). They were <input type="number">: the browser rewrote what the landlord typed
// before the form read it, and «1.200» was stored as 1,20 € («1.200,50» as 1,2005, «1.2.3,45» as
// 1,2345). They are text boxes now, read as the app's other amount boxes read a typed amount.
// The real components are mounted; the requests, the toasts and the Radix Select (plain buttons:
// jsdom cannot open it) are replaced; the words are the real Greek file's. The forms of the main
// branch before the order are frozen in fixtures/ and are the reference of «sends what it sent»
// (in jsdom a number box does not rewrite what is typed as Chromium does, so the reference is
// typed the text Chromium left in it: the comma turned into a dot). Synthetic data only.

global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const EL = require('../../locales/el/common.json');
const transCore = require('next-translate/lib/cjs/transCore').default;
const tEl = transCore({
  config: { keySeparator: false, nsSeparator: false, defaultNS: 'common' },
  allNamespaces: { common: EL },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});
const mockT = (...a) => tEl(...a);
jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: mockT })
}));
jest.mock('usehooks-ts', () => ({
  ...jest.requireActual('usehooks-ts'),
  useMediaQuery: () => true
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn() }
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
const mockAdd = jest.fn();
const mockUpdate = jest.fn();
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  fetchTenants: () => Promise.resolve([]),
  fetchProperties: () => Promise.resolve([]),
  addBuildingRepair: (...a) => mockAdd(...a),
  updateBuildingRepair: (...a) => mockUpdate(...a),
  removeBuildingRepair: () => Promise.resolve({}),
  deleteDocumentByKey: () => Promise.resolve()
}));
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  uploadDocument: () => Promise.resolve({ data: {} })
}));
jest.mock('../components/ui/select', () => {
  const R = require('react');
  const h = R.createElement;
  const Ctx = R.createContext({});
  return {
    Select: ({ value, onValueChange, children }) =>
      h(Ctx.Provider, { value: { onValueChange } }, h('div', null, children)),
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

// the app puts zod's own messages through its words (pages/_app.js)
applyZodTranslator((k) => EL[k] || k);

const INVALID = 'Μη έγκυρη μορφή';
const EST_RANGE = 'Εκτιμώμενο Κόστος: από 0,00 € έως 10.000.000,00 €.';
const ACT_RANGE = 'Πραγματικό Κόστος: από 0,00 € έως 10.000.000,00 €.';
const RENT_REQUIRED = 'Το ενοίκιο είναι υποχρεωτικό';
const TOO_SMALL = EL['Too short'];
const nbsp = (s) => String(s).replace(/\u00a0/g, ' ');

const now = new Date();
const TERM = Number(
  `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}0100`
);
const storedRepair = (costs) => ({
  _id: 'r1',
  title: 'ΤΒ-147-ΑΠΟΘΗΚΕΥΜΕΝΗ',
  category: 'plumbing',
  status: 'planned',
  urgency: 'normal',
  chargeableTo: 'owners',
  tenantSharePercentage: 50,
  allocationMethod: 'general_thousandths',
  chargeTerm: TERM,
  affectedUnitIds: [],
  ...costs
});
const buildingWith = (repairs) => ({
  _id: 'b1',
  __v: 3,
  name: 'ΤΒ-147-ΚΤΙΡΙΟ',
  units: [
    {
      _id: 'u1',
      propertyId: 'p1',
      atakNumber: '99914700001',
      generalThousandths: 1000,
      occupancyType: 'vacant'
    }
  ],
  contractors: [],
  repairs
});
const storedProperty = (price) => ({
  _id: 'p1',
  type: 'apartment',
  name: 'ΤΒ-147-ΔΙΑΜΕΡΙΣΜΑ',
  address: {
    street1: 'ΟΔΟΣ ΑΛΦΑ 1',
    street2: '',
    city: 'ΑΘΗΝΑ',
    zipCode: '10000',
    state: '',
    country: ''
  },
  ...(price === ABSENT ? {} : { price })
});
const ABSENT = Symbol('absent');

let host;
let root;
beforeEach(() => {
  mockAdd.mockReset().mockResolvedValue({});
  mockUpdate.mockReset().mockResolvedValue({});
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});

const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  });
// a Greek organisation: the app writes its amounts in the organisation's locale
const ORG = { organization: { selected: { locale: 'el', currency: 'EUR' } } };
const render = async (element) => {
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <StoreContext.Provider value={ORG}>{element}</StoreContext.Provider>
      </QueryClientProvider>
    )
  );
  await settle();
};
const click = async (el) => {
  await act(async () => {
    el.click();
  });
  await settle();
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
// the paragraph right under a box
const under = (id) => {
  const p = byId(id)?.nextElementSibling;
  return p && p.tagName === 'P' ? nbsp(p.textContent) : null;
};
// What Chromium left in a number box for a plain typed amount: the comma turned into a dot.
const chromium = (text) => text.replace(',', '.');

// ── the repair form ───────────────────────────────────────────────────────────────────────────
const repairRef = React.createRef();
async function openRepair(Comp, stored, building) {
  await render(
    <Comp
      ref={repairRef}
      building={building || buildingWith(stored ? [stored] : [])}
    />
  );
  if (stored) {
    await click(host.querySelector('button[aria-label="Επεξεργασία"]'));
  } else {
    await act(async () => repairRef.current.openAdd());
    await settle();
    await typeInto(byId('title'), 'ΤΒ-147-ΝΕΑ');
  }
}
const pressRepair = () =>
  click(document.querySelector('[data-cy="submitRepair"]'));
const repairSent = () =>
  [...mockAdd.mock.calls, ...mockUpdate.mock.calls].map(([, data]) => data);
const costsSent = () =>
  repairSent().map((d) => [d.estimatedCost, d.actualCost]);
// emptied: something typed, then taken away
const typeOrEmpty = async (id, text) => {
  if (text === '') await typeInto(byId(id), '5');
  await typeInto(byId(id), text);
};

// ── the property form ─────────────────────────────────────────────────────────────────────────
const propertySubmit = jest.fn();
async function openProperty(Comp, property) {
  propertySubmit.mockReset().mockResolvedValue(undefined);
  await render(<Comp property={property} onSubmit={propertySubmit} />);
}
const pressProperty = () => click(document.querySelector('[data-cy="submit"]'));
const rentSent = () => propertySubmit.mock.calls.map(([d]) => d.rent);

// THE DEFECT'S TABLE, and the cases whose outcome stays as it was (Step 0 of the order, measured
// on the deployed forms: «-5» refused with the minimum's sentence, «0,001» sent as 0.001, an
// emptied cost sent as 0, an emptied rent «Το ενοίκιο είναι υποχρεωτικό», «0» sent as 0).
const AMOUNTS = [
  ['1.200', 1200],
  ['1.200,50', 1200.5],
  ['1.500', 1500],
  ['1.234,56 €', 1234.56],
  ['1.5', 1.5],
  ['1.50', 1.5],
  ['1200', 1200],
  ['12,5', 12.5],
  ['0,001', 0.001],
  ['0', 0]
];
const NOT_AMOUNTS = ['1.2.3,45', '1e3', '1,234', '12,345'];

describe('the repair form: what each cost box sends', () => {
  for (const [id, other, range] of [
    ['estimatedCost', 'actualCost', EST_RANGE],
    ['actualCost', 'estimatedCost', ACT_RANGE]
  ]) {
    const at = id === 'estimatedCost' ? 0 : 1;
    it.each(AMOUNTS)(
      `the repair's ${id} box: «%s» is sent as %s`,
      async (text, n) => {
        await openRepair(RepairList);
        await typeInto(byId(id), text);
        await pressRepair();
        expect(costsSent()).toHaveLength(1);
        expect(costsSent()[0][at]).toBe(n);
        expect(costsSent()[0][1 - at]).toBe(0);
        expect(under(id)).toBeNull();
      }
    );
    it.each(NOT_AMOUNTS)(
      `the repair's ${id} box: «%s» is refused with «${INVALID}» under it, nothing sent`,
      async (text) => {
        await openRepair(RepairList);
        await typeInto(byId(id), text);
        await pressRepair();
        expect(repairSent()).toEqual([]);
        expect(under(id)).toBe(INVALID);
        expect(under(other)).toBeNull();
        expect(byId(id).value).toBe(text);
      }
    );
    it(`the repair's ${id} box: «-5» keeps the sentence it had («${range}»), nothing sent`, async () => {
      await openRepair(RepairList);
      await typeInto(byId(id), '-5');
      await pressRepair();
      expect(repairSent()).toEqual([]);
      expect(under(id)).toBe(range);
    });
    it(`the repair's ${id} box emptied is sent as 0, as the deployed form sent it`, async () => {
      for (const Comp of [RepairList, RepairListMain]) {
        mockUpdate.mockClear();
        await openRepair(
          Comp,
          storedRepair({ estimatedCost: 80, actualCost: 95.5 })
        );
        await typeOrEmpty(id, '');
        await pressRepair();
        const sent = costsSent();
        expect(sent).toHaveLength(1);
        expect(sent[0][at]).toBe(0);
        expect(sent[0][1 - at]).toBe(at === 0 ? 95.5 : 80);
        await act(() => root.render(null));
      }
    });
  }

  it('the two cost boxes are text boxes with a decimal keyboard; the tenant share % stays a number box', async () => {
    await openRepair(RepairList);
    for (const id of ['estimatedCost', 'actualCost']) {
      expect([id, byId(id).type, byId(id).getAttribute('inputmode')]).toEqual([
        id,
        'text',
        'decimal'
      ]);
    }
    await click(document.querySelector('[data-option="split"]'));
    expect(byId('tenantSharePercentage').type).toBe('number');
  });
});

// Stored costs of every shape the record can hold: cents, a third decimal, a float's tail, 0,
// null, absent, a figure kept as text (a legacy "123.456" is 123.456, as Number() made it).
const STORED_COSTS = [
  ['cents', { estimatedCost: 80, actualCost: 95.5 }, [80, 95.5]],
  [
    'a third decimal',
    { estimatedCost: 12.345, actualCost: 1200.5 },
    [12.345, 1200.5]
  ],
  [
    "a float's tail",
    { estimatedCost: 0.1 + 0.2, actualCost: 1000 },
    [0.1 + 0.2, 1000]
  ],
  ['0', { estimatedCost: 0, actualCost: 0 }, [0, 0]],
  ['null', { estimatedCost: null, actualCost: null }, [0, 0]],
  ['absent', {}, [0, 0]],
  ['a text', { estimatedCost: '123.456', actualCost: '40' }, [123.456, 40]]
];

describe('the repair form: a stored repair', () => {
  it('shows its costs as the app writes amounts («95,5», not «95.5»)', async () => {
    await openRepair(
      RepairList,
      storedRepair({ estimatedCost: 1200, actualCost: 95.5 })
    );
    expect([byId('estimatedCost').value, byId('actualCost').value]).toEqual([
      '1200',
      '95,5'
    ]);
  });

  it.each(STORED_COSTS)(
    'saved untouched (%s) sends exactly what the deployed form sends',
    async (_, costs, figures) => {
      await openRepair(RepairListMain, storedRepair(costs));
      await pressRepair();
      const main = repairSent();
      mockUpdate.mockClear();
      await act(() => root.render(null));
      await openRepair(RepairList, storedRepair(costs));
      await pressRepair();
      const now_ = repairSent();
      expect(now_).toHaveLength(1);
      expect(now_).toEqual(main);
      expect([now_[0].estimatedCost, now_[0].actualCost]).toEqual(figures);
    }
  );

  it('one box typed: only that figure changes', async () => {
    const stored = storedRepair({ estimatedCost: 80, actualCost: 95.5 });
    await openRepair(RepairListMain, stored);
    await pressRepair();
    const [main] = repairSent();
    mockUpdate.mockClear();
    await act(() => root.render(null));
    await openRepair(RepairList, stored);
    await typeInto(byId('actualCost'), '1.200,50');
    await pressRepair();
    expect(repairSent()).toEqual([{ ...main, actualCost: 1200.5 }]);
    expect(main.actualCost).toBe(95.5);
  });

  it('typed as before (plain digits, one decimal separator) sends what the deployed form sends', async () => {
    for (const text of ['1200', '95,5', '0,45', '7']) {
      const stored = storedRepair({ estimatedCost: 80, actualCost: 95.5 });
      mockUpdate.mockClear();
      await openRepair(RepairListMain, stored);
      await typeInto(byId('estimatedCost'), chromium(text));
      await pressRepair();
      const main = repairSent();
      mockUpdate.mockClear();
      await act(() => root.render(null));
      await openRepair(RepairList, stored);
      await typeInto(byId('estimatedCost'), text);
      await pressRepair();
      expect([text, repairSent()]).toEqual([text, main]);
      expect(repairSent()[0].estimatedCost).toBe(Number(chromium(text)));
      await act(() => root.render(null));
    }
  });

  it('typed, then typed back to the figure it showed, sends the stored figure', async () => {
    await openRepair(
      RepairList,
      storedRepair({ estimatedCost: 12.345, actualCost: 95.5 })
    );
    await typeInto(byId('estimatedCost'), '1.200');
    await typeInto(byId('estimatedCost'), '12,345');
    await pressRepair();
    expect(costsSent()).toEqual([[12.345, 95.5]]);
  });

  it('a second press before the answer sends one request', async () => {
    let answer;
    mockUpdate.mockImplementation(() => new Promise((r) => (answer = r)));
    await openRepair(
      RepairList,
      storedRepair({ estimatedCost: 80, actualCost: 95.5 })
    );
    await typeInto(byId('actualCost'), '1.200');
    await pressRepair();
    await pressRepair();
    expect(costsSent()).toEqual([[80, 1200]]);
    await act(async () => answer({}));
    await settle();
  });

  it('a refused request, then a second press, sends the typed figures again', async () => {
    mockUpdate.mockRejectedValueOnce({ response: { status: 422, data: {} } });
    await openRepair(
      RepairList,
      storedRepair({ estimatedCost: 80, actualCost: 95.5 })
    );
    await typeInto(byId('actualCost'), '1.200');
    await pressRepair();
    await pressRepair();
    expect(costsSent()).toEqual([
      [80, 1200],
      [80, 1200]
    ]);
  });

  it('the record read anew after a save shows the saved figure and sends it back untouched', async () => {
    await openRepair(
      RepairList,
      storedRepair({ estimatedCost: 80, actualCost: 95.5 })
    );
    await typeInto(byId('actualCost'), '1.200,50');
    await pressRepair();
    expect(costsSent()).toEqual([[80, 1200.5]]);
    mockUpdate.mockClear();
    const saved = storedRepair({ estimatedCost: 80, actualCost: 1200.5 });
    await render(
      <RepairList ref={repairRef} building={buildingWith([saved])} />
    );
    expect(nbsp(host.querySelector('tbody tr').textContent)).toContain(
      '1.200,50 €'
    );
    await click(host.querySelector('button[aria-label="Επεξεργασία"]'));
    expect(byId('actualCost').value).toBe('1200,5');
    await pressRepair();
    expect(costsSent()).toEqual([[80, 1200.5]]);
  });
});

describe('the property form: what the rent box sends', () => {
  it.each(AMOUNTS)('the rent box: «%s» is sent as %s', async (text, n) => {
    await openProperty(PropertyForm, storedProperty(500));
    await typeInto(byId('rent'), text);
    await pressProperty();
    expect(rentSent()).toEqual([n]);
    expect(under('rent')).toBeNull();
  });
  it.each(NOT_AMOUNTS)(
    `the rent box: «%s» is refused with «${INVALID}» under it, nothing sent`,
    async (text) => {
      await openProperty(PropertyForm, storedProperty(500));
      await typeInto(byId('rent'), text);
      await pressProperty();
      expect(rentSent()).toEqual([]);
      expect(under('rent')).toBe(INVALID);
      expect(byId('rent').value).toBe(text);
    }
  );
  it('the rent box: «-5» keeps the sentence it had, nothing sent', async () => {
    for (const Comp of [PropertyFormMain, PropertyForm]) {
      await openProperty(Comp, storedProperty(500));
      await typeInto(byId('rent'), '-5');
      await pressProperty();
      expect(rentSent()).toEqual([]);
      expect(under('rent')).toBe(TOO_SMALL);
    }
  });
  it(`the rent box emptied still says «${RENT_REQUIRED}», nothing sent`, async () => {
    await openProperty(PropertyForm, storedProperty(500));
    await typeOrEmpty('rent', '');
    await pressProperty();
    expect(rentSent()).toEqual([]);
    expect(under('rent')).toBe(RENT_REQUIRED);
  });
  it('the rent box is a text box with a decimal keyboard; the surfaces stay number boxes', async () => {
    await openProperty(PropertyForm, storedProperty(500));
    expect([byId('rent').type, byId('rent').getAttribute('inputmode')]).toEqual(
      ['text', 'decimal']
    );
    expect([byId('surface').type, byId('landSurface').type]).toEqual([
      'number',
      'number'
    ]);
  });
});

// 0 / null / absent: the deployed form shows an empty box and refuses «Το ενοίκιο είναι
// υποχρεωτικό»; the new one must do the same.
const STORED_PRICES = [
  ['cents', 1200.5, 1200.5],
  ['a third decimal', 12.345, 12.345],
  ["a float's tail", 0.1 + 0.2, 0.1 + 0.2],
  ['a text', '123.456', 123.456],
  ['0', 0, null],
  ['null', null, null],
  ['absent', ABSENT, null]
];

describe('the property form: a stored property', () => {
  it('shows its rent as the app writes amounts («1200,5»)', async () => {
    await openProperty(PropertyForm, storedProperty(1200.5));
    expect(byId('rent').value).toBe('1200,5');
  });
  it.each(STORED_PRICES)(
    'saved untouched (%s) does what the deployed form does',
    async (_, price, figure) => {
      await openProperty(PropertyFormMain, storedProperty(price));
      await pressProperty();
      const main = propertySubmit.mock.calls.map(([d]) => d);
      const mainUnder = under('rent');
      await act(() => root.render(null));
      await openProperty(PropertyForm, storedProperty(price));
      await pressProperty();
      const now_ = propertySubmit.mock.calls.map(([d]) => d);
      expect(now_).toEqual(main);
      expect(under('rent')).toBe(mainUnder);
      if (figure === null) {
        expect(now_).toEqual([]);
        expect(under('rent')).toBe(RENT_REQUIRED);
      } else {
        expect(now_.map((d) => d.rent)).toEqual([figure]);
      }
    }
  );
  it('typed as before (plain digits, one decimal separator) sends what the deployed form sends', async () => {
    for (const text of ['1200', '450,5', '0,45', '7']) {
      await openProperty(PropertyFormMain, storedProperty(500));
      await typeInto(byId('rent'), chromium(text));
      await pressProperty();
      const main = propertySubmit.mock.calls.map(([d]) => d);
      await act(() => root.render(null));
      await openProperty(PropertyForm, storedProperty(500));
      await typeInto(byId('rent'), text);
      await pressProperty();
      expect([text, propertySubmit.mock.calls.map(([d]) => d)]).toEqual([
        text,
        main
      ]);
      expect(rentSent()).toEqual([Number(chromium(text))]);
      await act(() => root.render(null));
    }
  });
  it('typed, then typed back to the figure it showed, sends the stored figure', async () => {
    await openProperty(PropertyForm, storedProperty(12.345));
    await typeInto(byId('rent'), '1.200');
    await typeInto(byId('rent'), '12,345');
    await pressProperty();
    expect(rentSent()).toEqual([12.345]);
  });
  // The form does not wait for the page's save (its submit callback returns nothing), so its
  // button is never disabled and a second press before the answer saves again: as on the
  // deployed form, which this order does not change. Every press sends the typed figure.
  it('a second press before the answer sends what the deployed form sends; a press after the answer sends the figure again', async () => {
    const presses = async (Comp, text) => {
      await openProperty(Comp, storedProperty(500));
      let answer = () => {};
      propertySubmit.mockImplementation(() => new Promise((r) => (answer = r)));
      await typeInto(byId('rent'), text);
      await pressProperty();
      await pressProperty();
      const before = rentSent();
      // the page answers a refused save with a message and no throw (properties/[id].js)
      await act(async () => answer());
      await settle();
      await pressProperty();
      const sent = rentSent();
      await act(() => root.render(null));
      return [before, sent];
    };
    const main = await presses(PropertyFormMain, '1200');
    const now_ = await presses(PropertyForm, '1.200');
    expect(now_).toEqual(main);
    expect(now_).toEqual([
      [1200, 1200],
      [1200, 1200, 1200]
    ]);
  });
  it('the record read anew after a save shows the saved rent and sends it back untouched', async () => {
    await openProperty(PropertyForm, storedProperty(500));
    await typeInto(byId('rent'), '1.200,50');
    await pressProperty();
    expect(rentSent()).toEqual([1200.5]);
    await openProperty(PropertyForm, storedProperty(1200.5));
    expect(byId('rent').value).toBe('1200,5');
    await pressProperty();
    expect(rentSent()).toEqual([1200.5]);
  });
});

// MUST HOLD 1: every amount of plain digits, or of one decimal separator (comma or dot) with one
// or two decimals, is read EXACTLY as the number box read it: Chromium turned the comma into a
// dot and the schema read the rest with Number(). Each box's own schema field, 3.200.006 texts.
describe('must hold 1: plain digits and one decimal separator read exactly as today', () => {
  const today = (t) => Number(chromium(t));
  const texts = function* () {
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
    for (const lead of ['0', '00', '007', '0012,5', '10000000', '9999999,99'])
      yield lead;
  };
  const check = (field) => {
    let n = 0;
    const differ = [];
    for (const t of texts()) {
      n += 1;
      const r = field.safeParse(t);
      if ((!r.success || r.data !== today(t)) && differ.length < 10)
        differ.push(t);
    }
    return { n, differ };
  };
  it.each([
    ['estimatedCost', () => repairSchema.innerType().shape.estimatedCost],
    ['actualCost', () => repairSchema.innerType().shape.actualCost],
    ['rent', () => propertySchema.shape.rent]
  ])('the %s box (3.200.006 texts)', (_, field) => {
    expect(check(field())).toEqual({ n: 3200006, differ: [] });
  });
});
