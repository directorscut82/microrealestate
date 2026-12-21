/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { act } from 'react-dom/test-utils';
import BuildingDashboard from '../components/buildings/BuildingDashboard';
import { createRoot } from 'react-dom/client';
import el from '../../locales/el/common.json';
import OwnerList from '../components/owners/OwnerList';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { StoreContext } from '../store';

// Order SHOW — an owner's credit is shown. Since order CARRY what an owner paid above a building's
// charges stays there as his credit («Πιστωτικό υπόλοιπο»), and the api answers it: `totalCredit`
// on the list and his page, `buildingBalances` on his page, `ownerYear.credit` and
// `ownerYear.thisYear.charged` on the building. The three screens print it, beside a debt and never
// netted against it, with the existing key 'Credit balance'. Rendered as they are, in Greek, with
// the real language file (a key the file lacks would show as the bare English key).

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
jest.mock('next/router', () => ({
  useRouter: () => ({
    query: { organization: 'org', id: 'n:δοκιμη αλφα|999000011' },
    push: jest.fn()
  })
}));
const mockAnswer = { owner: null };
jest.mock('../utils/restcalls', () => ({
  QueryKeys: { OWNERS: 'owners', PROPERTIES: 'properties', TENANTS: 'tenants' },
  fetchOwner: async () => mockAnswer.owner,
  fetchProperties: async () => [],
  fetchTenants: async () => []
}));
jest.mock('../components/Authentication', () => ({
  withAuthentication: (C) => C
}));
jest.mock('../components/Page', () => ({
  __esModule: true,
  default: ({ children }) => children
}));
jest.mock('../components/documents/DocumentsPanel', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../components/owners/OwnerContactCard', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../components/owners/OwnerPaymentDialog', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../hooks/usePaymentTypes', () => ({
  __esModule: true,
  default: () => ({ itemMap: {} })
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

const store = { organization: { selected: { locale: 'el', currency: 'EUR' } } };
const clean = (s) =>
  String(s)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

let container;
let root;
async function mount(node) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <StoreContext.Provider value={store}>{node}</StoreContext.Provider>
      </QueryClientProvider>
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  return container;
}
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

// ── «Ιδιοκτήτες»: the status pills ──────────────────────────────────────────────────────
const owner = (extra) => ({
  ownerKey: 'n:δοκιμη αλφα|999000011',
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  taxId: '999000011',
  unitCount: 1,
  totalAmount: 150,
  totalPaid: 100,
  totalOutstanding: 0,
  totalCredit: 0,
  ...extra
});
/** every pill of his row: [state, text, the glyph's colour] */
async function pillsOf(o) {
  await mount(<OwnerList owners={[o]} />);
  return [...container.querySelectorAll('[data-owner-state]')].map((p) => [
    p.getAttribute('data-owner-state'),
    clean(p.textContent),
    p
      .querySelector('span[aria-hidden="true"]')
      ?.className.match(/bg-(olive|oxide|ink-muted)/)?.[1] ?? null
  ]);
}
describe('«Ιδιοκτήτες»: the pills of his row', () => {
  it('owes: «Οφειλές» alone, as today', async () => {
    expect(await pillsOf(owner({ totalOutstanding: 50 }))).toEqual([
      ['outstanding', 'Οφειλές: 50,00 €', 'oxide']
    ]);
  });
  it('owes and holds a credit: both pills, side by side, never netted', async () => {
    expect(
      await pillsOf(owner({ totalOutstanding: 100, totalCredit: 50 }))
    ).toEqual([
      ['outstanding', 'Οφειλές: 100,00 €', 'oxide'],
      ['credit', 'Πιστωτικό υπόλοιπο: 50,00 €', 'olive']
    ]);
  });
  it('a credit only: the olive pill with its glyph in place of «Εξοφλημένα»', async () => {
    const pills = await pillsOf(owner({ totalPaid: 200, totalCredit: 50 }));
    expect(pills).toEqual([['credit', 'Πιστωτικό υπόλοιπο: 50,00 €', 'olive']]);
    expect(clean(container.textContent)).not.toContain('Εξοφλημένα');
    // the amount is mono, as «Οφειλές»'s
    const amount = container.querySelector(
      '[data-owner-state="credit"] .font-mono'
    );
    expect(clean(amount.textContent)).toBe('50,00 €');
  });
  it('settled, no credit: «Εξοφλημένα», as today; a credit below half a cent is no credit', async () => {
    expect(await pillsOf(owner({ totalPaid: 150 }))).toEqual([
      ['settled', 'Εξοφλημένα', 'olive']
    ]);
    await act(async () => root.unmount());
    container.remove();
    expect(
      await pillsOf(owner({ totalPaid: 150, totalCredit: 0.004 }))
    ).toEqual([['settled', 'Εξοφλημένα', 'olive']]);
  });
  it('a credit of 1.234,56 € and a debt of 12.345,67 € in one row', async () => {
    expect(
      await pillsOf(owner({ totalOutstanding: 12345.67, totalCredit: 1234.56 }))
    ).toEqual([
      ['outstanding', 'Οφειλές: 12.345,67 €', 'oxide'],
      ['credit', 'Πιστωτικό υπόλοιπο: 1.234,56 €', 'olive']
    ]);
  });
  it('charges that add up to zero, 0,01 owed in one building and 0,01 held in another: both pills, not «Χωρίς έξοδα ιδιοκτήτη»', async () => {
    expect(
      await pillsOf(
        owner({
          totalAmount: 0,
          totalPaid: 0,
          totalOutstanding: 0.01,
          totalCredit: 0.01
        })
      )
    ).toEqual([
      ['outstanding', 'Οφειλές: 0,01 €', 'oxide'],
      ['credit', 'Πιστωτικό υπόλοιπο: 0,01 €', 'olive']
    ]);
    expect(clean(container.textContent)).not.toContain('Χωρίς έξοδα ιδιοκτήτη');
  });
  it('no charge, no debt, no credit: «Χωρίς έξοδα ιδιοκτήτη» and «—», as today', async () => {
    expect(await pillsOf(owner({ totalAmount: 0, totalPaid: 0 }))).toEqual([
      ['none', 'Χωρίς έξοδα ιδιοκτήτη', 'ink-muted']
    ]);
    expect(
      clean(container.querySelector('tbody tr').children[3].textContent)
    ).toBe('—');
  });
  it('the two pills: «Οφειλές» first, stacked in a column below the wide breakpoint, a wrapping row above it; neither label wraps', async () => {
    await pillsOf(owner({ totalOutstanding: 100, totalCredit: 50 }));
    const debt = container.querySelector('[data-owner-state="outstanding"]');
    const credit = container.querySelector('[data-owner-state="credit"]');
    expect(debt.parentElement).toBe(credit.parentElement);
    expect(debt.nextElementSibling).toBe(credit);
    const box = debt.parentElement.className.split(/\s+/);
    for (const c of [
      'flex',
      'flex-col',
      'items-start',
      'xl:flex-row',
      'xl:flex-wrap'
    ])
      expect([c, box.includes(c)]).toEqual([c, true]);
    expect(box).not.toContain('flex-nowrap');
    expect(box).not.toContain('xl:flex-nowrap');
    for (const p of [debt, credit])
      expect(p.className.split(/\s+/)).toContain('whitespace-nowrap');
  });
  it('the key is in the six languages', () => {
    for (const lang of ['de-DE', 'el', 'en', 'es-CO', 'fr-FR', 'pt-BR']) {
      const file = require(`../../locales/${lang}/common.json`);
      expect([
        lang,
        typeof file['Credit balance'],
        !!file['Credit balance']
      ]).toEqual([lang, 'string', true]);
    }
    expect(el['Credit balance']).toBe('Πιστωτικό υπόλοιπο');
  });
});

// ── his page: the header ────────────────────────────────────────────────────────────────
/** the text of his page's bar card («Πληρωμένα έξοδα ιδιοκτήτη») */
async function headerOf(extra) {
  mockAnswer.owner = {
    ...owner(extra),
    charges: [],
    paymentHistory: [],
    ownedProperties: [],
    settlements: []
  };
  const Page = (await import('../pages/[organization]/owners/[id]')).default;
  await mount(<Page />);
  const card = [...container.querySelectorAll('div')].find(
    (d) =>
      d.className.includes('p-5') &&
      /^Πληρωμένα έξοδα ιδιοκτήτη/i.test(clean(d.textContent))
  );
  return card ? clean(card.textContent) : null;
}
/** his page's lines per building: [text, glyph colour] */
const buildingLines = () =>
  [...container.querySelectorAll('[data-owner-building]')].map((l) => [
    clean(l.textContent),
    l
      .querySelector('span[aria-hidden="true"]')
      ?.className.match(/bg-(olive|oxide)/)?.[1] ?? null
  ]);
const ALFA = (outstanding, credit) => ({
  buildingId: 'b1',
  buildingName: 'ΚΤΙΡΙΟ ΑΛΦΑ',
  outstanding,
  credit
});
const BETA = (outstanding, credit) => ({
  buildingId: 'b2',
  buildingName: 'ΚΤΙΡΙΟ ΒΗΤΑ',
  outstanding,
  credit
});
describe('his page: «Πληρωμές · Οφειλές», the credit and the buildings', () => {
  it('no credit, one building: today’s header, no line', async () => {
    const text = await headerOf({
      totalOutstanding: 50,
      buildingBalances: [ALFA(50, 0)]
    });
    expect(text).toBe(
      'Πληρωμένα έξοδα ιδιοκτήτη100,00 € / 150,00 €Πληρωμές: 100,00 €Οφειλές: 50,00 €'
    );
    expect(buildingLines()).toEqual([]);
  });
  it('(b) one building in credit: the credit line in place of «Οφειλές: —», no building line', async () => {
    const text = await headerOf({
      totalPaid: 200,
      totalCredit: 50,
      buildingBalances: [ALFA(0, 50)]
    });
    expect(text).toBe(
      'Πληρωμένα έξοδα ιδιοκτήτη200,00 € / 150,00 €Πληρωμές: 200,00 €Πιστωτικό υπόλοιπο: 50,00 €'
    );
    expect(text).not.toContain('Οφειλές');
    expect(buildingLines()).toEqual([]);
  });
  it('(c) a debt in one building and a credit in another: both, and one line per building', async () => {
    const text = await headerOf({
      totalOutstanding: 100,
      totalCredit: 50,
      buildingBalances: [ALFA(0, 50), BETA(100, 0)]
    });
    expect(text).toContain('Οφειλές: 100,00 €Πιστωτικό υπόλοιπο: 50,00 €');
    expect(buildingLines()).toEqual([
      ['ΚΤΙΡΙΟ ΑΛΦΑ · Πιστωτικό υπόλοιπο: 50,00 €', 'olive'],
      ['ΚΤΙΡΙΟ ΒΗΤΑ · Οφειλές: 100,00 €', 'oxide']
    ]);
  });
  it('(d) debts in two buildings: «Οφειλές» the sum, the lines 30 and 100, no credit anywhere', async () => {
    const text = await headerOf({
      totalPaid: 0,
      totalAmount: 130,
      totalOutstanding: 130,
      buildingBalances: [ALFA(30, 0), BETA(100, 0)]
    });
    expect(text).not.toContain('Πιστωτικό');
    expect(buildingLines()).toEqual([
      ['ΚΤΙΡΙΟ ΑΛΦΑ · Οφειλές: 30,00 €', 'oxide'],
      ['ΚΤΙΡΙΟ ΒΗΤΑ · Οφειλές: 100,00 €', 'oxide']
    ]);
  });
  it('a building with both a debt and a credit prints both', async () => {
    await headerOf({
      totalOutstanding: 110,
      totalCredit: 50,
      buildingBalances: [ALFA(10, 50), BETA(100, 0)]
    });
    expect(buildingLines()).toEqual([
      ['ΚΤΙΡΙΟ ΑΛΦΑ · Οφειλές: 10,00 €', 'oxide'],
      ['ΚΤΙΡΙΟ ΑΛΦΑ · Πιστωτικό υπόλοιπο: 50,00 €', 'olive'],
      ['ΚΤΙΡΙΟ ΒΗΤΑ · Οφειλές: 100,00 €', 'oxide']
    ]);
  });
  it('an answer without the new fields (an older api): today’s header', async () => {
    const text = await headerOf({
      totalOutstanding: 0,
      totalCredit: undefined
    });
    expect(text).toBe(
      'Πληρωμένα έξοδα ιδιοκτήτη100,00 € / 150,00 €Πληρωμές: 100,00 €Οφειλές: —'
    );
    expect(buildingLines()).toEqual([]);
  });
  it('charges that add up to zero, 0,01 owed in one building and 0,01 held in another: both totals and both lines', async () => {
    const text = await headerOf({
      totalAmount: 0,
      totalPaid: 0,
      totalOutstanding: 0.01,
      totalCredit: 0.01,
      buildingBalances: [ALFA(0, 0.01), BETA(0.01, 0)]
    });
    expect(text).toBe(
      'Πληρωμένα έξοδα ιδιοκτήτη0,00 € / 0,00 €Πληρωμές: 0,00 €Οφειλές: 0,01 €Πιστωτικό υπόλοιπο: 0,01 €' +
        'ΚΤΙΡΙΟ ΑΛΦΑ · Πιστωτικό υπόλοιπο: 0,01 €ΚΤΙΡΙΟ ΒΗΤΑ · Οφειλές: 0,01 €'
    );
    expect(buildingLines()).toEqual([
      ['ΚΤΙΡΙΟ ΑΛΦΑ · Πιστωτικό υπόλοιπο: 0,01 €', 'olive'],
      ['ΚΤΙΡΙΟ ΒΗΤΑ · Οφειλές: 0,01 €', 'oxide']
    ]);
  });
  it('no charge, no debt, no credit: no card, as today', async () => {
    expect(
      await headerOf({ totalAmount: 0, totalPaid: 0, buildingBalances: [] })
    ).toBeNull();
  });
  it('a building line wraps inside the card whatever the name: a long word breaks anywhere, the amount stays whole', async () => {
    await headerOf({
      totalOutstanding: 100,
      totalCredit: 50,
      buildingBalances: [
        { ...ALFA(0, 50), buildingName: 'Ω'.repeat(200) },
        BETA(100, 0)
      ]
    });
    for (const l of container.querySelectorAll('[data-owner-building]')) {
      const text = l.querySelector('span:not([aria-hidden])');
      const cls = text.className.split(/\s+/);
      expect(cls).toContain('min-w-0');
      expect(cls).toContain('[overflow-wrap:anywhere]');
      expect(text.querySelector('.whitespace-nowrap')).not.toBeNull();
    }
  });
});

// ── the building card «Από 01/01/<έτος>», its owner bar ─────────────────────────────────
const part = () => ({ toDate: 0, toCome: 0, total: 0 });
const ownerYear = (bar) => ({
  year: 2026,
  month: 12,
  toDate: 0,
  toCome: 0,
  total: 0,
  variable: 0,
  expenses: [],
  other: part(),
  shares: { vacant: part(), ownerResident: part() },
  owed: bar.owed ?? 0,
  paid: bar.paid ?? 0,
  thisYear: {
    year: 2026,
    owed: bar.owed ?? 0,
    earlierYears: bar.earlierYears ?? 0,
    charged: bar.charged ?? 0
  },
  credit: bar.credit ?? 0
});
async function cardOf(bar) {
  await mount(
    <BuildingDashboard
      building={{
        _id: 'bbbbbbbbbbbbbbbbbbbbbbb1',
        name: 'ΚΤΙΡΙΟ ΑΛΦΑ',
        units: [],
        expenses: [],
        repairs: [],
        ownerMonthlyExpenses: [],
        uncollectedPayments: [],
        tenantRentYTD: { collected: 0, owed: 0 },
        ownerYear: ownerYear(bar)
      }}
    />
  );
  const hit = [...container.querySelectorAll('div')].find(
    (d) =>
      /^Από \d\d\/\d\d\/\d{4}/i.test(clean(d.textContent)) &&
      d.className.includes('p-5')
  );
  if (!hit) return null;
  const credit = hit.querySelector('[data-owner-credit]');
  return {
    text: clean(hit.textContent),
    credit: credit ? clean(credit.textContent) : null,
    glyph:
      credit
        ?.querySelector('span[aria-hidden="true"]')
        ?.className.match(/text-(olive|oxide)/)?.[1] ?? null
  };
}
describe('the building card: the owners’ credit, and the second number is again the charges', () => {
  it('ΑΛΦΑ of (c): 100,00 € / 50,00 €, «Εξοφλημένα» 100, «Οφειλές ιδιοκτητών» 0, the credit line 50', async () => {
    const c = await cardOf({ paid: 100, owed: 0, charged: 50, credit: 50 });
    expect(c.text).toContain('100,00 € / 50,00 €');
    expect(c.text).toContain('Εξοφλημένα: 100,00 €');
    expect(c.text).toContain('Οφειλές ιδιοκτητών: 0,00 €');
    expect(c.credit).toBe('● Πιστωτικό υπόλοιπο: 50,00 €');
    expect(c.glyph).toBe('olive');
  });
  it('(b) at 15/01/2027: nothing paid this year, January covered: 0,00 € / 30,00 € and the credit 20', async () => {
    const c = await cardOf({ paid: 0, owed: 0, charged: 30, credit: 20 });
    expect(c.text).toContain('0,00 € / 30,00 €');
    expect(c.text).toContain('Εξοφλημένα: 0,00 €');
    expect(c.text).toContain('Οφειλές ιδιοκτητών: 0,00 €');
    expect(c.credit).toBe('● Πιστωτικό υπόλοιπο: 20,00 €');
  });
  it('drawn for a credit alone: no cash, no charge, nothing owed this year', async () => {
    const c = await cardOf({ credit: 20 });
    expect(c).not.toBeNull();
    expect(c.text).toContain('0,00 € / 0,00 €');
    expect(c.credit).toBe('● Πιστωτικό υπόλοιπο: 20,00 €');
  });
  it('co-owners: «Οφειλές ιδιοκτητών» 20 AND the credit 50, the second number the 40 charged', async () => {
    const c = await cardOf({ paid: 70, owed: 20, charged: 40, credit: 50 });
    expect(c.text).toContain('70,00 € / 40,00 €');
    expect(c.text).toContain('Οφειλές ιδιοκτητών: 20,00 €');
    expect(c.credit).toBe('● Πιστωτικό υπόλοιπο: 50,00 €');
  });
  it('no credit: no line, and the card is today’s (charged = paid + owed)', async () => {
    const c = await cardOf({ paid: 200, owed: 300, charged: 500 });
    expect(c.text).toContain('200,00 € / 500,00 €');
    expect(c.credit).toBeNull();
    expect(c.text).not.toContain('Πιστωτικό');
  });
  it('a credit below half a cent is no credit, and draws nothing', async () => {
    expect(await cardOf({ credit: 0.004 })).toBeNull();
  });
});
