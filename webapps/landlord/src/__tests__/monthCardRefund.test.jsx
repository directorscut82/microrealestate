/**
 * @jest-environment jsdom
 */
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import moment from 'moment';
import React from 'react';

// L1B-CARD (order 4b): the month card «Αναλυτική Κατάσταση μήνα …» for a month holding a credit
// line (a negative building line), as the landlord decided (31/12/2026): «count it as rent
// received (300,00 / 30,00)». The server sends the card's lines and buckets of the month's TWIN
// (dashboardmanager.ts _computeRevenues; its literals: services/api monthCardTwin.test.js) and
// `handedBack`, the credit's excess; the legend's «Εισπράξεις» is the money recorded plus it.
// The real MonthFigures, the real Greek file, the app's money format; the chart is stood in for
// so that its slices and its hover box can be read. Synthetic data only.

global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
const transCore = require('next-translate/lib/cjs/transCore').default;
const mockT = transCore({
  config: { keySeparator: false, nsSeparator: false, defaultNS: 'common' },
  allNamespaces: { common: require('../../locales/el/common.json') },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});
jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: mockT })
}));
jest.mock('next/router', () => ({
  useRouter: () => ({ query: {}, push: jest.fn() })
}));
// the chart: its slices (the Pie's data) and its hover box (the Tooltip's content) are kept
const mockChart = {};
jest.mock('recharts', () => ({
  Cell: () => null,
  Pie: ({ data }) => {
    mockChart.slices = data;
    return null;
  },
  PieChart: ({ children }) => children,
  Tooltip: ({ content }) => {
    mockChart.tooltip = content;
    return null;
  }
}));
jest.mock('../components/ui/chart', () => ({
  ChartContainer: ({ children }) => <div>{children}</div>
}));
jest.mock('../components/dashboard/DashboardCard', () => ({
  DashboardCard: ({ renderContent }) => <div>{renderContent()}</div>
}));
jest.mock('../components/Illustrations', () => ({
  CelebrationIllustration: () => null
}));
jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => (n) =>
    require('../utils/numberformat').formatNumber('el', 'EUR', n)
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) =>
    require('../utils/numberformat').formatNumber('el', 'EUR', value)
}));

const MonthFigures = require('../components/dashboard/MonthFigures').default;

let container;
let root;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const space = (s) => s.replace(/[\s\u00a0]+/g, ' ').trim();
// December as the server answers it for one tenant (monthCardTwin.test.js's literals)
const month = ({ paid, handedBack, byType, paidByBucket, lines }) => ({
  month: moment().format('MMYYYY'),
  paid,
  ...(handedBack ? { handedBack } : {}),
  baseRent: 300,
  charges: 0,
  buildingChargesByType: byType,
  tenants: [
    {
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      baseRent: 300,
      chargesLines: [],
      paidByBucket,
      buildingChargesLines: lines.map(([type, amount, description]) => ({
        description: description || 'ΔΟΚΙΜΗ Ρεύμα',
        type,
        buildingName: 'ΟΔΟΣ ΑΛΦΑ 1',
        amount
      }))
    }
  ]
});
function cardOf(data) {
  act(() => root.render(<MonthFigures dashboardData={{ revenues: [data] }} />));
  const legend = [...container.querySelectorAll('div')].find(
    (d) =>
      d.children.length === 2 &&
      d.children[0].textContent.startsWith('Οφειλές:') &&
      d.children[1].textContent.startsWith('Εισπράξεις:')
  );
  const slices = mockChart.slices.map((s) => [s.type, s.status, s.value]);
  // the hover box of the «Κοινόχρηστα» slice: its rows (tenant · line, owed, received)
  const koin = mockChart.slices.find((s) => s.type === 'koinoxrhsta');
  let hover = null;
  if (koin) {
    const box = document.createElement('div');
    const r = createRoot(box);
    act(() =>
      r.render(
        React.cloneElement(mockChart.tooltip, {
          active: true,
          payload: [{ payload: koin }]
        })
      )
    );
    hover = [...box.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].slice(1).map((td) => space(td.textContent))
    );
    act(() => r.unmount());
  }
  return {
    legend: [
      space(legend.children[0].textContent),
      space(legend.children[1].textContent)
    ],
    slices,
    hover
  };
}

describe('the month card of a month holding a credit line (literals)', () => {
  it('B (−50 beside 20): «Οφειλές 300,00 € · Εισπράξεις 30,00 €», 30 of the rent received, no slice below 0', () => {
    expect(
      cardOf(
        month({
          paid: 0,
          handedBack: 30,
          byType: { electricity_common: 0 },
          paidByBucket: { rent: 30 },
          lines: [
            ['electricity_common', 0],
            ['electricity_common', 0]
          ]
        })
      )
    ).toEqual({
      legend: ['Οφειλές: 300,00 €', 'Εισπράξεις: 30,00 €'],
      slices: [
        ['rent', 'paid', 30],
        ['rent', 'unpaid', 270]
      ],
      hover: null
    });
  });
  it('K (paid 304): the hover box 4,00 € / 4,00 €', () => {
    expect(
      cardOf(
        month({
          paid: 304,
          byType: { electricity_common: 4 },
          paidByBucket: { rent: 300, 'building:electricity_common': 4 },
          lines: [
            ['electricity_common', 4],
            ['electricity_common', 0]
          ]
        })
      )
    ).toEqual({
      legend: ['Οφειλές: 304,00 €', 'Εισπράξεις: 304,00 €'],
      slices: [
        ['rent', 'paid', 300],
        ['koinoxrhsta', 'paid', 4]
      ],
      hover: [['4,00 €', '4,00 €']]
    });
  });
  it('E4 (paid 312, Ρεύμα 12 before the credit): the hover box 4,00 € / 12,00 €', () => {
    expect(
      cardOf(
        month({
          paid: 312,
          byType: { electricity_common: 4 },
          paidByBucket: { rent: 300, 'building:electricity_common': 12 },
          lines: [
            ['electricity_common', 4],
            ['electricity_common', 0]
          ]
        })
      )
    ).toEqual({
      legend: ['Οφειλές: 304,00 €', 'Εισπράξεις: 312,00 €'],
      slices: [
        ['rent', 'paid', 300],
        ['koinoxrhsta', 'paid', 4]
      ],
      hover: [['4,00 €', '12,00 €']]
    });
  });
  it('A (−16 beside 20, nothing paid): 304,00 € / 0,00 €, the hover box 4,00 €', () => {
    expect(
      cardOf(
        month({
          paid: 0,
          byType: { electricity_common: 4 },
          paidByBucket: {},
          lines: [
            ['electricity_common', 4],
            ['electricity_common', 0]
          ]
        })
      )
    ).toEqual({
      legend: ['Οφειλές: 304,00 €', 'Εισπράξεις: 0,00 €'],
      slices: [
        ['rent', 'unpaid', 300],
        ['koinoxrhsta', 'unpaid', 4]
      ],
      hover: [['4,00 €', '0,00 €']]
    });
  });
  it('C (−40 alone): 300,00 € / 40,00 €', () => {
    expect(
      cardOf(
        month({
          paid: 0,
          handedBack: 40,
          byType: { electricity_common: 0 },
          paidByBucket: { rent: 40 },
          lines: [['electricity_common', 0]]
        })
      )
    ).toEqual({
      legend: ['Οφειλές: 300,00 €', 'Εισπράξεις: 40,00 €'],
      slices: [
        ['rent', 'paid', 40],
        ['rent', 'unpaid', 260]
      ],
      hover: null
    });
  });
  it('D (two credits, a repair between): Κοινόχρηστα 19 (Νερό), Επισκευές 30', () => {
    expect(
      cardOf(
        month({
          paid: 0,
          byType: { electricity_common: 0, repair: 30, water_common: 19 },
          paidByBucket: {},
          lines: [
            ['electricity_common', 0],
            ['repair', 30, 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ'],
            ['water_common', 19, 'ΔΟΚΙΜΗ Νερό'],
            ['electricity_common', 0],
            ['water_common', 0, 'ΔΟΚΙΜΗ Νερό']
          ]
        })
      )
    ).toEqual({
      legend: ['Οφειλές: 349,00 €', 'Εισπράξεις: 0,00 €'],
      slices: [
        ['rent', 'unpaid', 300],
        ['koinoxrhsta', 'unpaid', 19],
        ['repair', 'unpaid', 30]
      ],
      hover: [['19,00 €', '0,00 €']]
    });
  });
  it('H (the whole share back): 300,00 € / 0,00 €, no Κοινόχρηστα slice', () => {
    expect(
      cardOf(
        month({
          paid: 0,
          byType: { electricity_common: 0 },
          paidByBucket: {},
          lines: [
            ['electricity_common', 0],
            ['electricity_common', 0]
          ]
        })
      )
    ).toEqual({
      legend: ['Οφειλές: 300,00 €', 'Εισπράξεις: 0,00 €'],
      slices: [['rent', 'unpaid', 300]],
      hover: null
    });
  });
  it('a month without a credit line: the legend is the money recorded (no `handedBack`)', () => {
    expect(
      cardOf(
        month({
          paid: 320,
          byType: { electricity_common: 20 },
          paidByBucket: { rent: 300, 'building:electricity_common': 20 },
          lines: [['electricity_common', 20]]
        })
      ).legend
    ).toEqual(['Οφειλές: 320,00 €', 'Εισπράξεις: 320,00 €']);
  });
});
