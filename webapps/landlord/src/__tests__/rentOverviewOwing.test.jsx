import 'moment/locale/el';
import { RentOverview } from '../components/rents/RentOverview';
import moment from 'moment';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import YearFigures, {
  statusesOfBar
} from '../components/dashboard/YearFigures';

// The rents page, the card «ΟΦΕΙΛΕΣ»: its amount adds up the remainder of every rent that
// still owes, so its «N ενοίκια» must count those rents — four rents paid in part read
// «225,00 € · 0 ενοίκια». And the dashboard's year chart: the bar for that money opened
// the rents with nothing paid only, an empty list when the money was all in part payments.

jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => {
    // eslint-disable-next-line global-require
    const strings = require('../../locales/el/common.json');
    return {
      lang: 'el',
      t: (key, values = {}) =>
        (strings[key] ?? key).replace(
          /\{\{(\w+)\}\}/g,
          (m, name) => values[name] ?? m
        )
    };
  }
}));
const mockPush = jest.fn();
// the bars of the year chart, by dataKey, as the chart is given them
const mockBars = {};
jest.mock('next/router', () => ({
  useRouter: () => ({ query: { organization: 'org' }, push: mockPush })
}));
jest.mock('recharts', () => {
  const nothing = () => null;
  return {
    Bar: (props) => {
      mockBars[props.dataKey] = props;
      return null;
    },
    BarChart: ({ children }) => children,
    Legend: nothing,
    ReferenceLine: nothing,
    Tooltip: nothing,
    XAxis: nothing,
    YAxis: nothing
  };
});
jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => (n) => String(n)
}));
jest.mock('../components/ui/chart', () => ({
  ChartContainer: ({ children }) => children
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) => `${Number(value).toFixed(2).replace('.', ',')} €`
}));

beforeAll(() => moment.locale('el'));

// The text of the two cards, one string each: label, amount, count.
const cardsOf = (data) => {
  const html = renderToStaticMarkup(
    <RentOverview data={{ period: moment('2026-07-15'), ...data }} />
  ).replace(/\u00a0/g, ' ');
  const [, owed, received] = html.split(
    /<div class="flex flex-col gap-0\.5[^"]*">/
  );
  const text = (part) =>
    part
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  return { owed: text(owed), received: text(received) };
};

describe('the card «ΟΦΕΙΛΕΣ» counts the rents its amount adds up', () => {
  it('four rents paid in part: «4 ενοίκια», not 0', () => {
    const { owed } = cardsOf({
      totalNotPaid: 225,
      countNotPaid: 0,
      countOwing: 4
    });
    expect(owed).toBe('Οφειλές 225,00 € 4 ενοίκια');
  });

  it('an answer without countOwing (an older api) falls back to countNotPaid', () => {
    const { owed } = cardsOf({ totalNotPaid: 90, countNotPaid: 3 });
    expect(owed).toBe('Οφειλές 90,00 € 3 ενοίκια');
  });

  it('countOwing of 0 is shown as 0, not replaced by countNotPaid', () => {
    const { owed } = cardsOf({
      totalNotPaid: 0,
      countNotPaid: 2,
      countOwing: 0
    });
    expect(owed).toBe('Οφειλές 0,00 € 0 ενοίκια');
  });

  it('the card «Εισπράξεις» is what it was', () => {
    const { received } = cardsOf({
      totalPaid: 300,
      countPaid: 1,
      countPartiallyPaid: 2,
      totalNotPaid: 225,
      countNotPaid: 0,
      countOwing: 4
    });
    expect(received).toBe('Εισπράξεις 300,00 € 3 ενοίκια (2 μερικώς)');
  });
});

describe('the bars of the year chart open the rents their amounts add up', () => {
  it('«Οφειλές» opens the unpaid and the paid in part', () => {
    expect(statusesOfBar('notPaid')).toBe('notpaid,partiallypaid');
  });

  it('the paid bar opens the paid and the paid in part', () => {
    expect(statusesOfBar('paid')).toBe('paid,partiallypaid');
  });

  it('any other key is its lower case, as it was', () => {
    expect(statusesOfBar('SomeThing')).toBe('something');
  });
});

describe('a click on a bar of the year chart opens the rents the bar adds up', () => {
  const click = (dataKey) => {
    mockPush.mockClear();
    renderToStaticMarkup(
      <YearFigures
        dashboardData={{
          revenues: [{ month: '012026', paid: 100, notPaid: 50, tenants: [] }]
        }}
      />
    );
    mockBars[dataKey].onClick({ yearMonth: '2026.01' });
    expect(mockPush).toHaveBeenCalledTimes(1);
    return mockPush.mock.calls[0][0];
  };

  it('«Οφειλές»: the unpaid and the paid in part', () => {
    expect(click('notPaid')).toBe(
      '/org/rents/2026.01?statuses=notpaid,partiallypaid'
    );
  });

  it('the paid bar: the paid and the paid in part', () => {
    expect(click('paid')).toBe(
      '/org/rents/2026.01?statuses=paid,partiallypaid'
    );
  });
});
