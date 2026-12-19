/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import fs from 'node:fs';
import path from 'node:path';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import el from '../../locales/el/common.json';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { StoreContext } from '../store';

// Order IYO — «Επισκόπηση»: a year holds its OWN months. The server answer carries `ofYear` objects
// (totals, per building, per owner); the page reads them: the card «Ετήσια προβολή» (first column =
// what the months that have come billed, split into «Εισπραχθέντα» / «Ανεξόφλητο έως σήμερα»; the
// estimate alone in the second), the grey row of the κοινόχρηστα and its line, the line «Οφειλή
// προηγούμενων ετών» outside the total, the card «Ανάλυση εσόδων & εξόδων» and both tables. An
// answer without `ofYear` renders as it did. The page is rendered as it is, in Greek, with the real
// language file; a key the file lacks shows up as the bare English key, as on the screen.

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
const mockRouter = { push: jest.fn() };
jest.mock('next/router', () => ({
  useRouter: () => ({
    query: { organization: 'org', year: '2026' },
    push: mockRouter.push
  })
}));
const mockAnswer = { overview: null };
jest.mock('../utils/restcalls', () => ({
  QueryKeys: { DASHBOARD: 'dashboard' },
  fetchOverview: async () => mockAnswer.overview
}));
jest.mock('../components/Authentication', () => ({
  withAuthentication: (C) => C
}));
// the charts are not what is read here
jest.mock('recharts', () => {
  const none = () => null;
  return {
    Bar: none,
    BarChart: none,
    CartesianGrid: none,
    Legend: none,
    Line: none,
    LineChart: none,
    ReferenceLine: none,
    Tooltip: none,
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

let container;
let root;
async function mount(element) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <StoreContext.Provider value={store}>{element}</StoreContext.Provider>
      </QueryClientProvider>
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
}
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

async function renderOverview(answer) {
  mockAnswer.overview = {
    year: 2026,
    perBuilding: [],
    perOwner: [],
    monthly: [],
    katanomes: {},
    arrears: [],
    repairs: {},
    ...answer,
    totals: {
      income: 0,
      incomeOwed: 0,
      ownerExpenses: 0,
      net: 0,
      projection: { incomeEstimate: 0, ownerExpensesEstimate: 0 },
      ...answer.totals
    }
  };
  const Overview = (await import('../pages/[organization]/overview/[year]'))
    .default;
  await mount(<Overview />);
}

// ── the answers: the real copy's shapes, as the order measured them (synthetic names) ──────────
// 19/12/2026, view 2026
const REAL_2026 = {
  income: 10610,
  incomeOwed: 9550,
  ownerExpenses: 20430.6,
  net: -9820.6,
  projection: { incomeEstimate: 0, ownerExpensesEstimate: 664.08 },
  passThrough: { received: 3, owed: 4121, estimate: 0 },
  ofYear: {
    settled: 10610,
    left: 9550,
    passThrough: { settled: 3, left: 4121 },
    earlierYears: 0
  }
};
// 15/01/2027, view 2027
const REAL_2027 = {
  income: 0,
  incomeOwed: 11460,
  ownerExpenses: 1428.1,
  net: -1428.1,
  projection: { incomeEstimate: 15790, ownerExpensesEstimate: 18750.23 },
  passThrough: { received: 0, owed: 4591, estimate: 3856 },
  ofYear: {
    settled: 0,
    left: 1910,
    passThrough: { settled: 0, left: 470 },
    earlierYears: 13671
  }
};

const INCOME = 'Έσοδα';
const EXPENSES = 'Έξοδα ιδιοκτήτη';
const NET = 'Καθαρό κέρδος (προ φόρου)';
const COMMON = 'Κοινόχρηστα ενοικιαστών';
const COLLECTED = 'Εισπραχθέντα';
const OWED = 'Ανεξόφλητο έως σήμερα';
const EARLIER = 'Οφειλή προηγούμενων ετών';
const NOTE =
  'Δεν υπολογίζονται στα έσοδα: καλύπτουν τα κοινά έξοδα των κτιρίων.';

const projectionTable = () =>
  [...container.querySelectorAll('table')].find((t) =>
    t.textContent.includes('εκτίμηση υπόλοιπων μηνών')
  );
const projectionTrs = () => [...projectionTable().querySelectorAll('tbody tr')];
const rowOf = (label) =>
  projectionTrs().find((tr) => clean(tr.children[0].textContent) === label);
const cellsOf = (tr) => [...tr.children].map((c) => clean(c.textContent));
const paragraphs = () => [...container.querySelectorAll('p')];
const colourOf = (el) => {
  const found = new Set();
  for (const n of [el, ...el.querySelectorAll('*')]) {
    for (const c of ['text-oxide', 'text-olive', 'bg-oxide', 'bg-olive']) {
      if (n.classList.contains(c)) found.add(c);
    }
  }
  return [...found].sort();
};

describe('«Ετήσια προβολή»: the year holds its own months', () => {
  it('19/12/2026, view 2026: what the months billed, split into paid and unpaid; the estimate alone; nothing earlier', async () => {
    await renderOverview({ totals: REAL_2026 });
    expect(cellsOf(rowOf(INCOME))).toEqual([
      INCOME,
      '20.160,00 €',
      '0,00 €',
      '20.160,00 €'
    ]);
    expect(cellsOf(rowOf(EXPENSES))).toEqual([
      EXPENSES,
      '−20.430,60 €',
      '−664,08 €',
      '−21.094,68 €'
    ]);
    expect(cellsOf(rowOf(NET))).toEqual([
      NET,
      '−270,60 €',
      '−664,08 €',
      '−934,68 €'
    ]);
    expect(cellsOf(rowOf(COMMON))).toEqual([
      COMMON,
      '4.124,00 €',
      '0,00 €',
      '4.124,00 €'
    ]);
    expect(container.textContent).not.toContain(EARLIER);
  });

  it('15/01/2027, view 2027: January billed, the estimate of the months to come, and the earlier line', async () => {
    await renderOverview({ year: 2027, totals: REAL_2027 });
    expect(cellsOf(rowOf(INCOME))).toEqual([
      INCOME,
      '1.910,00 €',
      '15.790,00 €',
      '17.700,00 €'
    ]);
    expect(cellsOf(rowOf(EXPENSES))).toEqual([
      EXPENSES,
      '−1.428,10 €',
      '−18.750,23 €',
      '−20.178,33 €'
    ]);
    expect(cellsOf(rowOf(NET))).toEqual([
      NET,
      '481,90 €',
      '−2.960,23 €',
      '−2.478,33 €'
    ]);
    expect(cellsOf(rowOf(COMMON))).toEqual([
      COMMON,
      '470,00 €',
      '3.856,00 €',
      '4.326,00 €'
    ]);
    const line = container.querySelector('[data-cy="overviewEarlierYears"]');
    expect(clean(line.textContent)).toBe(`${EARLIER}: 13.671,00 €`);
  });

  it('19/12/2026, view 2027 (a year that has not begun): zeros and the estimate; the earlier line holds the debt', async () => {
    await renderOverview({
      year: 2027,
      totals: {
        ...REAL_2027,
        incomeOwed: 9550,
        ownerExpenses: 0,
        net: 0,
        projection: { incomeEstimate: 17700, ownerExpensesEstimate: 20178.33 },
        passThrough: { received: 0, owed: 4121, estimate: 4326 },
        ofYear: {
          settled: 0,
          left: 0,
          passThrough: { settled: 0, left: 0 },
          earlierYears: 13671
        }
      }
    });
    expect(cellsOf(rowOf(INCOME))).toEqual([
      INCOME,
      '0,00 €',
      '17.700,00 €',
      '17.700,00 €'
    ]);
    expect(cellsOf(rowOf(COLLECTED))).toEqual([COLLECTED, '0,00 €', '', '']);
    expect(cellsOf(rowOf(OWED))).toEqual([OWED, '0,00 €', '', '']);
    expect(
      clean(container.querySelector('[data-cy="overviewEarlierYears"]').textContent)
    ).toBe(`${EARLIER}: 13.671,00 €`);
  });

  it('two indented rows under «Έσοδα», in column 1 only: an olive dot and «Εισπραχθέντα», an oxide dot and «Ανεξόφλητο έως σήμερα»', async () => {
    await renderOverview({ totals: REAL_2026 });
    const trs = projectionTrs();
    const income = trs.indexOf(rowOf(INCOME));
    const collected = rowOf(COLLECTED);
    const owed = rowOf(OWED);
    expect(trs[income + 1]).toBe(collected);
    expect(trs[income + 2]).toBe(owed);
    expect(trs[income + 3]).toBe(rowOf(EXPENSES));
    expect(cellsOf(collected)).toEqual([COLLECTED, '10.610,00 €', '', '']);
    expect(cellsOf(owed)).toEqual([OWED, '9.550,00 €', '', '']);
    // the dot is the only status colour, and it sits beside its label, in the label's cell
    expect(colourOf(collected.children[0])).toEqual(['bg-olive']);
    expect(colourOf(owed.children[0])).toEqual(['bg-oxide']);
    expect(colourOf(collected.children[1])).toEqual([]);
    expect(colourOf(owed.children[1])).toEqual([]);
    // the dot and its label are one flex row: when the label wraps (a phone) the dot stays beside it
    for (const [tr, label] of [[collected, COLLECTED], [owed, OWED]]) {
      const dot = tr.children[0].querySelector('[aria-hidden="true"]');
      expect(dot.parentElement.className).toContain('flex');
      expect(dot.nextElementSibling.textContent).toBe(label);
    }
    // indented under the row of the income
    expect(collected.children[0].className).toMatch(/\bpl-\d/);
    expect(rowOf(INCOME).children[0].className).not.toMatch(/\bpl-\d/);
    // the figures are in the mono face
    for (const tr of [collected, owed]) {
      expect(tr.children[1].querySelector('.font-mono')).toBeTruthy();
    }
  });

  it('the net: a negative one in the colour of what is owed, a positive one olive', async () => {
    await renderOverview({ year: 2027, totals: REAL_2027 });
    const cells = [...rowOf(NET).children].slice(1);
    expect(cells.map(colourOf)).toEqual([
      ['text-olive'],
      ['text-oxide'],
      ['text-oxide']
    ]);
  });

  it('the grey row of the κοινόχρηστα: the estimate alone in the second column; under the table, before the note, one grey line with the two keys', async () => {
    await renderOverview({ totals: REAL_2026 });
    const table = projectionTable();
    const line = table.nextElementSibling;
    expect(line.getAttribute('data-cy')).toBe('overviewCommonChargesLine');
    expect(clean(line.textContent)).toBe(
      `${COLLECTED} 3,00 € · ${OWED} 4.121,00 €`
    );
    expect(line.className).toContain('text-label');
    expect(line.className).toContain('text-ink-muted');
    const note = line.nextElementSibling;
    expect(clean(note.textContent)).toBe(NOTE);
  });

  it('the earlier-years line is the last one of the card: a dot of the owed colour, the money in the mono face, no card inside the card', async () => {
    await renderOverview({ year: 2027, totals: REAL_2027 });
    const table = projectionTable();
    const line = container.querySelector('[data-cy="overviewEarlierYears"]');
    const note = paragraphs().find((p) => clean(p.textContent) === NOTE);
    expect(note.nextElementSibling).toBe(line);
    expect(line.nextElementSibling).toBeNull();
    expect(line.parentElement).toBe(table.parentElement);
    expect(colourOf(line)).toEqual(['bg-oxide']);
    expect(line.className).toContain('flex');
    expect(line.querySelector('[aria-hidden="true"]').nextElementSibling.textContent).toContain(EARLIER);
    // a status colour only on the dot
    expect(line.className).not.toMatch(/text-(oxide|olive)/);
    expect(line.className).not.toMatch(/border-l|border-r|border-s/);
    expect(line.querySelector('.font-mono').textContent.replace(/\s/g, ' ')).toContain(
      '13.671,00'
    );
  });

  it('no earlier debt: the line is not drawn, not even as zero', async () => {
    await renderOverview({ totals: REAL_2026 });
    expect(container.querySelector('[data-cy="overviewEarlierYears"]')).toBeNull();
    await act(async () => root?.unmount());
    container.remove();
    await renderOverview({
      totals: {
        ...REAL_2026,
        ofYear: { ...REAL_2026.ofYear, earlierYears: 0.004 }
      }
    });
    expect(container.querySelector('[data-cy="overviewEarlierYears"]')).toBeNull();
  });

  it('no κοινόχρηστα at all: neither the row, nor the grey line, nor the note', async () => {
    await renderOverview({
      totals: {
        ...REAL_2026,
        passThrough: { received: 0, owed: 0, estimate: 0 },
        ofYear: {
          ...REAL_2026.ofYear,
          passThrough: { settled: 0, left: 0 }
        }
      }
    });
    expect(rowOf(COMMON)).toBeUndefined();
    expect(container.querySelector('[data-cy="overviewCommonChargesLine"]')).toBeNull();
    expect(paragraphs().find((p) => clean(p.textContent) === NOTE)).toBeUndefined();
  });

  it('only a debt of earlier years: the earlier line is drawn, the rest is zero', async () => {
    await renderOverview({
      year: 2027,
      totals: {
        ...REAL_2027,
        projection: { incomeEstimate: 0, ownerExpensesEstimate: 0 },
        passThrough: { received: 0, owed: 0, estimate: 0 },
        ofYear: {
          settled: 0,
          left: 0,
          passThrough: { settled: 0, left: 0 },
          earlierYears: 500
        }
      }
    });
    expect(cellsOf(rowOf(INCOME))).toEqual([INCOME, '0,00 €', '0,00 €', '0,00 €']);
    expect(
      clean(container.querySelector('[data-cy="overviewEarlierYears"]').textContent)
    ).toBe(`${EARLIER}: 500,00 €`);
  });
});

describe('«Ετήσια προβολή»: an answer without `ofYear` renders as it did', () => {
  it('the old middle column (the estimate plus what is owed), no sub-rows, no grey line, no earlier line', async () => {
    const { ofYear: _ofYear, ...old } = REAL_2026;
    await renderOverview({ totals: old });
    expect(cellsOf(rowOf(INCOME))).toEqual([
      INCOME,
      '10.610,00 €',
      '9.550,00 €',
      '20.160,00 €'
    ]);
    expect(cellsOf(rowOf(NET))).toEqual([
      NET,
      '−9.820,60 €',
      '8.885,92 €',
      '−934,68 €'
    ]);
    expect(cellsOf(rowOf(COMMON))).toEqual([
      COMMON,
      '3,00 €',
      '4.121,00 €',
      '4.124,00 €'
    ]);
    expect(rowOf(COLLECTED)).toBeUndefined();
    expect(rowOf(OWED)).toBeUndefined();
    expect(container.querySelector('[data-cy="overviewCommonChargesLine"]')).toBeNull();
    expect(container.querySelector('[data-cy="overviewEarlierYears"]')).toBeNull();
    // the note is straight under the table
    expect(clean(projectionTable().nextElementSibling.textContent)).toBe(NOTE);
  });
});

describe('card 2 «Ανάλυση εσόδων & εξόδων»', () => {
  // the second table of the page: «Έσοδα», its two rows and the total
  const incomeRows = () =>
    [...container.querySelectorAll('table')[1].querySelectorAll('tbody tr')].map(
      cellsOf
    );
  const differenceFigure = () => {
    const label = [...container.querySelectorAll('span')].find(
      (s) => clean(s.textContent) === 'Διαφορά'
    );
    return clean(label.nextElementSibling.textContent);
  };

  it('«Ενοίκια» and the total «Έσοδα» are what the year’s months have been paid; «Διαφορά» is that less the owner expenses', async () => {
    await renderOverview({ totals: REAL_2026 });
    expect(incomeRows()).toEqual([
      ['Ενοίκια', '10.610,00 €'],
      ['Δαπάνες επί ενοικίου', '0,00 €'],
      [INCOME, '10.610,00 €']
    ]);
    expect(differenceFigure()).toBe('−9.820,60 €');
  });

  it('15/01/2027: 300 recorded in January paid December of last year; 2027’s own months are paid 0, so the difference is the owner expenses only', async () => {
    await renderOverview({
      year: 2027,
      totals: { ...REAL_2027, income: 300 }
    });
    expect(incomeRows()).toEqual([
      ['Ενοίκια', '0,00 €'],
      ['Δαπάνες επί ενοικίου', '0,00 €'],
      [INCOME, '0,00 €']
    ]);
    expect(differenceFigure()).toBe('−1.428,10 €');
  });

  it('a late payment of the earlier year is that year’s rent: 2026 read on 15/01/2027 says 600 where the cash is 300', async () => {
    await renderOverview({
      totals: {
        income: 300,
        incomeOwed: 0,
        ownerExpenses: 0,
        net: 300,
        projection: { incomeEstimate: 0, ownerExpensesEstimate: 0 },
        ofYear: {
          settled: 600,
          left: 0,
          passThrough: { settled: 0, left: 0 },
          earlierYears: 0
        }
      }
    });
    expect(differenceFigure()).toBe('600,00 €');
    expect(incomeRows()).toEqual([
      ['Ενοίκια', '600,00 €'],
      ['Δαπάνες επί ενοικίου', '0,00 €'],
      [INCOME, '600,00 €']
    ]);
  });

  it('without `ofYear` the cash figure is what it was', async () => {
    await renderOverview({
      totals: { income: 300, incomeOwed: 0, ownerExpenses: 0, net: 300 }
    });
    expect(differenceFigure()).toBe('300,00 €');
  });
});

describe('«Ανά κτίριο» and «Ανά ιδιοκτήτη»', () => {
  const buildingRows = () => {
    const table = [...container.querySelectorAll('table')].find((t) =>
      t.textContent.includes('Κτίριο')
    );
    return [...table.querySelectorAll('tbody tr')].map((tr) => cellsOf(tr));
  };
  const ownerRows = () => {
    const table = [...container.querySelectorAll('table')].find((t) =>
      t.textContent.includes('Φόρος εισοδήματος')
    );
    return [...table.querySelectorAll('tbody tr')].map((tr) => cellsOf(tr));
  };
  const answer = (withOfYear) => ({
    year: 2027,
    totals: { ...REAL_2027, ...(withOfYear ? {} : { ofYear: undefined }) },
    perBuilding: [
      {
        buildingId: 'b1',
        name: 'ΚΤΙΡΙΟ ΑΛΦΑ',
        collected: 0,
        collectedProjected: 3400,
        ownerExpenses: 50,
        ownerExpensesProjected: 600,
        net: -50,
        netProjected: 2800,
        ...(withOfYear
          ? {
              ofYear: {
                settled: 120,
                projected: 2400,
                net: 70,
                netProjected: 1800
              }
            }
          : {})
      }
    ],
    perOwner: [
      {
        ownerName: 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ',
        income: 0,
        incomeProjected: 11150,
        ownerExpenses: 70,
        ownerExpensesProjected: 900,
        tax: 0,
        taxProjected: 1588.88,
        net: -70,
        netProjected: 4666.08,
        ...(withOfYear
          ? {
              ofYear: {
                income: 90,
                incomeProjected: 7950,
                tax: 12.83,
                taxProjected: 1100.5,
                net: 7.17,
                netProjected: 2706.87
              }
            }
          : {})
      }
    ]
  });

  it('«Ανά κτίριο»: the income and the net, and each bracket, from `ofYear`; the owner expenses as they were', async () => {
    await renderOverview(answer(true));
    expect(buildingRows()).toEqual([
      ['ΚΤΙΡΙΟ ΑΛΦΑ', '120,00 € (2.400,00 €)', '50,00 € (600,00 €)', '70,00 € (1.800,00 €)', '›']
    ]);
  });

  it('«Ανά ιδιοκτήτη»: the rent, the tax and the net from `ofYear`; the owner expenses as they were', async () => {
    await renderOverview(answer(true));
    expect(ownerRows()).toEqual([
      [
        'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ',
        '90,00 € (7.950,00 €)',
        '70,00 € (900,00 €)',
        '12,83 € (1.100,50 €)',
        '7,17 € (2.706,87 €)'
      ]
    ]);
  });

  it('without `ofYear` both tables read the old fields', async () => {
    await renderOverview(answer(false));
    expect(buildingRows()).toEqual([
      ['ΚΤΙΡΙΟ ΑΛΦΑ', '0,00 € (3.400,00 €)', '50,00 € (600,00 €)', '−50,00 € (2.800,00 €)', '›']
    ]);
    expect(ownerRows()[0].slice(1, 2)).toEqual(['0,00 € (11.150,00 €)']);
  });

  it('a row that has no `ofYear` of its own reads its old fields beside rows that have', async () => {
    const a = answer(true);
    delete a.perBuilding[0].ofYear;
    await renderOverview(a);
    expect(buildingRows()[0][1]).toBe('0,00 € (3.400,00 €)');
  });
});

// ---------------------------------------------------------------------------------------------
// the key, in the six language files
const LANGUAGES = ['en', 'el', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR'];
const KEY = 'Owed from earlier years';
const AFTER = 'Rent owed to date';
const rawFile = (l) =>
  fs.readFileSync(path.join(__dirname, `../../locales/${l}/common.json`), 'utf8');
const apiFile = (l) =>
  JSON.parse(
    fs.readFileSync(
      path.join(__dirname, `../../../../services/api/src/locales/${l}.json`),
      'utf8'
    )
  );

describe('the key «Owed from earlier years», in the six language files', () => {
  it.each(LANGUAGES)(
    '%s: the text the api’s file of that language holds, once',
    (l) => {
      const raw = rawFile(l);
      expect(JSON.parse(raw)[KEY]).toBe(apiFile(l)[KEY]);
      expect(raw.split(`\n  ${JSON.stringify(KEY)}:`).length - 1).toBe(1);
    }
  );

  it.each(LANGUAGES)(
    '%s: on the line immediately after «Rent owed to date»',
    (l) => {
      const lines = rawFile(l).split('\n');
      const at = lines.findIndex((x) => x.startsWith(`  ${JSON.stringify(AFTER)}:`));
      expect(at).toBeGreaterThan(-1);
      expect(lines[at + 1].startsWith(`  ${JSON.stringify(KEY)}:`)).toBe(true);
    }
  );

  it('the Greek is the approved text', () => {
    expect(el[KEY]).toBe('Οφειλή προηγούμενων ετών');
  });
});
