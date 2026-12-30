/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import el from '../../locales/el/common.json';
import React from 'react';
import { StoreContext } from '../store';
import YearFigures from '../components/dashboard/YearFigures';

// Order IYC: a month's bar of «Ενοίκια {έτος}» says how much of THAT month's own rent is paid by
// now, whenever the money came (the dark part), and how much is not (the light part). The screen
// prints what the server answers in `incomeSettled` / `incomeLeft` (and, per tenant,
// `incomeSettled / incomeBilled`); an older answer without them reads what it read before. The
// pages are rendered as they are, in Greek, with the real language file: a key the file lacks
// shows up as the bare English key, as on the screen.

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
const mockPush = jest.fn();
jest.mock('next/router', () => ({
  useRouter: () => ({ query: { organization: 'org' }, push: mockPush })
}));
// the charts are not what is read here, except what the yearly bars are given: their data, their
// two parts (by dataKey), the legend as it is drawn and the content of the hover box
const mockChart = { data: null, tooltip: null, bars: {} };
jest.mock('recharts', () => {
  const none = () => null;
  return {
    Bar: (props) => {
      mockChart.bars[props.dataKey] = props;
      return null;
    },
    BarChart: ({ data, children }) => {
      mockChart.data = data;
      return require('react').createElement(
        require('react').Fragment,
        null,
        children
      );
    },
    Legend: ({ content }) => content(),
    ReferenceLine: none,
    Tooltip: ({ content }) => {
      mockChart.tooltip = content;
      return null;
    },
    XAxis: none,
    YAxis: none
  };
});
jest.mock('../components/ui/chart', () => ({
  ChartContainer: ({ children }) => children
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

const store = {
  organization: { selected: { locale: 'el', currency: 'EUR' } }
};

const clean = (s) =>
  String(s)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const roots = [];
async function mount(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ root, container });
  await act(async () => {
    root.render(
      <StoreContext.Provider value={store}>{element}</StoreContext.Provider>
    );
  });
  return container;
}
afterEach(async () => {
  for (const { root, container } of roots.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
  mockPush.mockClear();
  mockChart.data = null;
  mockChart.tooltip = null;
  mockChart.bars = {};
});

const renderYear = async (revenues) => {
  const container = await mount(<YearFigures dashboardData={{ revenues }} />);
  return { data: mockChart.data, container };
};

// The fixture of the order, in miniature: rent 300, November and December unpaid, then 300
// recorded on December — it pays November, the oldest month. The money RECORDED is on December.
const NOV = {
  month: '112020',
  paid: 0,
  notPaid: 300,
  incomePaid: 0,
  incomeNotPaid: 300,
  incomeBilled: 300,
  incomeSettled: 300,
  incomeLeft: 0,
  tenants: [
    {
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      paid: 0,
      due: 300,
      incomePaid: 0,
      incomeDue: 300,
      incomeBilled: 300,
      incomeSettled: 300
    }
  ]
};
const DEC = {
  month: '122020',
  paid: 300,
  notPaid: 0,
  incomePaid: 300,
  incomeNotPaid: 0,
  incomeBilled: 300,
  incomeSettled: 0,
  incomeLeft: 300,
  tenants: [
    {
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      paid: 300,
      due: 600,
      incomePaid: 300,
      incomeDue: 300,
      incomeBilled: 300,
      incomeSettled: 0
    }
  ]
};

describe('the bars: dark = paid by now, light = left, whenever the money came', () => {
  it('a month’s dark part is incomeSettled and its light part incomeLeft, not the money recorded on it', async () => {
    const { data } = await renderYear([NOV, DEC]);
    expect(data.map((d) => [d.month, d.paid, d.notPaid])).toEqual([
      ['112020', 300, 0],
      ['122020', 0, 300]
    ]);
  });

  it('hasMoney: a month a credit line paid in full, nothing recorded on it, keeps its bar (L1B-INCOME)', async () => {
    // rent 300 − a credit line of 300: no money recorded, nothing left, 300 of its rent paid by the credit
    const { data } = await renderYear([
      // the reviewer's case 2: a carried credit paid the rent, the refund the repair: nothing
      // recorded, no rent received on the month, 300 settled; the server says 300 handed back
      {
        ...DEC,
        paid: 0,
        notPaid: 0,
        incomePaid: 0,
        incomeNotPaid: 0,
        incomeSettled: 300,
        incomeLeft: 0,
        handedBack: 300
      }
    ]);
    expect(data && data.map((d) => [d.month, d.paid, d.notPaid])).toEqual([
      ['122020', 300, 0]
    ]);
  });

  it('a figure of zero is a figure: a month with nothing settled reads 0, not the money recorded on it', async () => {
    const { data } = await renderYear([DEC]);
    expect(data[0].paid).toBe(0);
    expect(data[0].notPaid).toBe(300);
  });

  it('an answer without the new figures reads what it read before: the rent recorded, then the whole figures', async () => {
    const strip = ({
      // eslint-disable-next-line no-unused-vars
      incomeBilled,
      // eslint-disable-next-line no-unused-vars
      incomeSettled,
      // eslint-disable-next-line no-unused-vars
      incomeLeft,
      ...month
    }) => month;
    const { data } = await renderYear([
      strip(NOV),
      strip(DEC),
      { month: '032020', paid: 300, notPaid: 20 }
    ]);
    expect(data.map((d) => [d.paid, d.notPaid])).toEqual([
      [0, 300],
      [300, 0],
      [300, 20]
    ]);
  });

  it('the months to come stay zero, whatever the answer holds for them', async () => {
    const { data } = await renderYear([
      NOV,
      { ...DEC, month: '122099', paid: 5, notPaid: 6, incomeLeft: 300 }
    ]);
    expect(data.map((d) => [d.paid, d.notPaid])).toEqual([
      [300, 0],
      [0, 0]
    ]);
  });
});

describe('the legend', () => {
  it('«Ανεξόφλητο έως σήμερα» beside the light swatch, «Εισπραχθέντα» beside the dark one', async () => {
    const { container } = await renderYear([NOV, DEC]);
    const items = [...container.querySelectorAll('div.flex.items-center')].map(
      (d) => clean(d.textContent)
    );
    expect(items).toEqual(['Ανεξόφλητο έως σήμερα', 'Εισπραχθέντα']);
    const text = clean(container.textContent);
    // the old texts of the legend are gone
    expect(text).not.toContain('τρέχοντος μήνα');
    expect(text).not.toContain('Εισπράξεις');
    expect(text).not.toContain('Οφειλές');
  });
});

describe('the hover box', () => {
  // The hover box of a month, as the page draws it: the header, the second line and the rows
  const hoverOf = async (revenues, month) => {
    const { data } = await renderYear(revenues);
    const row = data.find((d) => d.month === month);
    const container = await mount(
      React.cloneElement(mockChart.tooltip, {
        active: true,
        payload: [{ payload: row }]
      })
    );
    const lines = [...container.querySelectorAll('div.font-mono')].map((d) => ({
      text: clean(d.textContent),
      color: d.lastElementChild?.style.color
    }));
    return { text: clean(container.textContent), lines };
  };
  const PAID_COLOUR = 'rgb(74, 77, 82)';
  const UNPAID_COLOUR = 'rgb(189, 184, 177)';

  it('November, paid by the money recorded on December: «Εισπραχθέντα 300», no second line, the row 300 / 300', async () => {
    const { text, lines } = await hoverOf([NOV, DEC], '112020');
    expect(text).toContain('Εισπραχθέντα300,00 €');
    expect(text).not.toContain('Ανεξόφλητο έως σήμερα');
    expect(lines.map((l) => l.text)).toEqual([
      'Εισπραχθέντα300,00 €',
      'ΔΟΚΙΜΗ ΑΛΦΑ300,00 € / 300,00 €'
    ]);
    // all of the month's rent is paid: the paid colour
    expect(lines[1].color).toBe(PAID_COLOUR);
  });

  it('December: «Εισπραχθέντα 0», the second line «Ανεξόφλητο έως σήμερα 300», the row 0 / 300 in the unpaid colour', async () => {
    const { text, lines } = await hoverOf([NOV, DEC], '122020');
    expect(text).toContain('Εισπραχθέντα0,00 €');
    expect(text).toContain('Ανεξόφλητο έως σήμερα300,00 €');
    expect(text).not.toContain('Οφειλές');
    expect(lines.map((l) => l.text)).toEqual([
      'Εισπραχθέντα0,00 €',
      'Ανεξόφλητο έως σήμερα300,00 €',
      'ΔΟΚΙΜΗ ΑΛΦΑ0,00 € / 300,00 €'
    ]);
    expect(lines[2].color).toBe(UNPAID_COLOUR);
  });

  it('a part payment: the row reads 100 / 300 in the unpaid colour, the second line 200', async () => {
    const PART = {
      ...DEC,
      month: '012020',
      incomeSettled: 100,
      incomeLeft: 200,
      tenants: [{ ...DEC.tenants[0], incomeSettled: 100 }]
    };
    const { lines } = await hoverOf([PART], '012020');
    expect(lines.map((l) => l.text)).toEqual([
      'Εισπραχθέντα100,00 €',
      'Ανεξόφλητο έως σήμερα200,00 €',
      'ΔΟΚΙΜΗ ΑΛΦΑ100,00 € / 300,00 €'
    ]);
    expect(lines[2].color).toBe(UNPAID_COLOUR);
  });

  it('the row is the month’s own rent: not what is due after a credit carried into it', async () => {
    // 100 of credit came in: the month is asked 200, its own rent is 300 and all of it is paid
    const CREDIT = {
      ...DEC,
      month: '012020',
      incomeSettled: 300,
      incomeLeft: 0,
      tenants: [
        {
          ...DEC.tenants[0],
          incomePaid: 200,
          incomeDue: 200,
          incomeSettled: 300
        }
      ]
    };
    const { lines } = await hoverOf([CREDIT], '012020');
    expect(lines.map((l) => l.text)).toEqual([
      'Εισπραχθέντα300,00 €',
      'ΔΟΚΙΜΗ ΑΛΦΑ300,00 € / 300,00 €'
    ]);
  });

  it('an answer without the new figures: the rows read the rent recorded / the rent billed, as before', async () => {
    const { lines } = await hoverOf(
      [
        {
          month: '012020',
          paid: 500,
          notPaid: 0,
          incomePaid: 400,
          incomeNotPaid: 0,
          tenants: [
            {
              name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
              paid: 500,
              due: 500,
              incomePaid: 400,
              incomeDue: 400
            },
            { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', paid: 90, due: 90 }
          ]
        }
      ],
      '012020'
    );
    expect(lines.map((l) => l.text)).toEqual([
      'Εισπραχθέντα400,00 €',
      'ΔΟΚΙΜΗ ΑΛΦΑ400,00 € / 400,00 €',
      'ΔΟΚΙΜΗ ΒΗΤΑ90,00 € / 90,00 €'
    ]);
  });
});

describe('a click on a part of a bar', () => {
  const click = async (dataKey) => {
    await renderYear([NOV, DEC]);
    mockPush.mockClear();
    mockChart.bars[dataKey].onClick({ yearMonth: '2020.11' });
    expect(mockPush).toHaveBeenCalledTimes(1);
    return mockPush.mock.calls[0][0];
  };

  it('the dark part opens the month’s rent list with no filter on its statuses', async () => {
    expect(await click('paid')).toBe('/org/rents/2020.11');
  });

  it('the light part opens the unpaid and the paid in part, as it did', async () => {
    expect(await click('notPaid')).toBe(
      '/org/rents/2020.11?statuses=notpaid,partiallypaid'
    );
  });
});
