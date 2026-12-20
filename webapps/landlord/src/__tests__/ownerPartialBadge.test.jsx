/**
 * @jest-environment jsdom
 */
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import el from '../../locales/el/common.json';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

// Order OV2 — an owner's page, «Χρεώσεις»: a line partly settled reads «X πληρωμένα · Y οφειλόμενα».
// Since an owner's extra on one charge pays his older unpaid charges in the same building, a line
// can be half settled with no cash of its own (the landlord's November: 100, nothing paid on it, 50
// of it settled by December's extra): what is settled is `amount − outstanding`, not its own cash.
// The page is rendered as it is, in Greek, with the real language file.

global.IS_REACT_ACT_ENVIRONMENT = true;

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
  QueryKeys: { OWNERS: 'owners' },
  fetchOwner: async () => mockAnswer.owner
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
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) => `${Number(value).toFixed(2).replace('.', ',')} €`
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

const clean = (s) =>
  String(s)
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

let container;
let root;
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

// the page opens on the month of today: the lines are put there
const now = new Date();
const TERM = now.getFullYear() * 1000000 + (now.getMonth() + 1) * 10000 + 100;
const line = (id, amount, paidAmount, outstanding) => ({
  ownerExpenseId: id,
  buildingId: 'b1',
  buildingName: 'ΚΤΙΡΙΟ ΑΛΦΑ',
  expenseId: `e-${id}`,
  term: TERM,
  amount,
  paidAmount,
  outstanding,
  paid: outstanding <= 0.005,
  source: 'owner-fixed',
  description: `ΔΟΚΙΜΗ ΕΞΟΔΟ ${id}`,
  propertyId: null,
  scope: 'building',
  payments: []
});

/** the money column of every line of «Χρεώσεις», by its label */
async function moneyOf(charges) {
  mockAnswer.owner = {
    ownerKey: 'n:δοκιμη αλφα|999000011',
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    taxId: '999000011',
    totalAmount: 0,
    totalPaid: 0,
    totalOutstanding: 0,
    charges,
    paymentHistory: [],
    ownedProperties: [],
    settlements: []
  };
  const Page = (await import('../pages/[organization]/owners/[id]')).default;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <Page />
      </QueryClientProvider>
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 30));
  });
  const out = {};
  for (const c of charges) {
    // the line's label: the first piece of its row, the money column the last
    const label = [
      ...container.querySelectorAll('span.text-muted-foreground')
    ].find(
      (s) =>
        s.textContent.includes(c.description) &&
        s.parentElement.className.includes('justify-between')
    );
    expect(label).toBeTruthy();
    // each piece of the column is a span of its own: read them as words
    out[c.ownerExpenseId] = clean(
      label.nextElementSibling.innerHTML.replace(/<[^>]+>/g, ' ')
    );
  }
  return out;
}

describe('«Χρεώσεις»: a line partly settled', () => {
  it('settled by an extra of a later month, with no cash of its own: «50,00 € πληρωμένα · 50,00 € οφειλόμενα»', async () => {
    expect(await moneyOf([line('nov', 100, 0, 50)])).toEqual({
      nov: '100,00 € 50,00 € πληρωμένα · 50,00 € οφειλόμενα'
    });
  });

  it('paid in part by its own cash: as before, «30,00 € πληρωμένα · 70,00 € οφειλόμενα»', async () => {
    expect(await moneyOf([line('part', 100, 30, 70)])).toEqual({
      part: '100,00 € 30,00 € πληρωμένα · 70,00 € οφειλόμενα'
    });
  });

  it('unpaid, settled, and settled with cash above its worth: no partial badge', async () => {
    expect(
      await moneyOf([
        line('unpaid', 30, 0, 30),
        line('settled', 50, 50, 0),
        line('over', 50, 100, 0)
      ])
    ).toEqual({
      unpaid: '30,00 €',
      settled: '50,00 € Εξοφλημένο',
      over: '50,00 € Εξοφλημένο'
    });
  });
});
