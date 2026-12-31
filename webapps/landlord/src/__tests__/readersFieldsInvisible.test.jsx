// L1B-READERS (order 4a): the server adds `held` / `followed` to a share's answer and `followed` to
// a take-back's closed entry when lines followed the share onto later rents. Until order 5 gives
// them words, NOTHING on a screen changes: the building page's billing lines, the take-back's
// sentence and the upload window's list render byte for byte as without them. Synthetic data.
import 'moment/locale/el';
import { ChargeBreakdown } from '../components/buildings/BuildingExpensePanel';
import { KeptOnRents } from '../components/buildings/ImportedBillCard';
import ChargeOutcomeList from '../components/buildings/ChargeOutcomeList';
import el from '../../locales/el/common.json';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => {
    // eslint-disable-next-line global-require
    const strings = require('../../locales/el/common.json');
    return {
      lang: 'el',
      t: (key, values = {}) =>
        (strings[key] || key).replace(
          /\{\{(\w+)\}\}/g,
          (m, name) => values[name] ?? m
        )
    };
  }
}));
jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => (value) => `${Number(value).toFixed(2).replace('.', ',')} €`
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) => `${Number(value).toFixed(2).replace('.', ',')} €`
}));
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  setOrganizationId: () => {}
}));

const t = (key, values = {}) =>
  (el[key] ?? key).replace(/\{\{(\w+)\}\}/g, (m, name) => values[name] ?? m);
const NOV = 2026110100;
const DEC = 2026120100;
const building = {
  name: 'ΔΟΚΙΜΗ',
  units: [
    { propertyId: 'p1', atakNumber: '0123456789012', property: { name: 'Δ1' } }
  ],
  uncollectedPayments: []
};
const billing = [
  {
    tenantId: 't1',
    tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    status: 'billed',
    billedTerm: NOV,
    billedAmount: 20
  }
];
const row = (b) => ({
  expenseId: 'e1',
  expenseName: 'Ρεύμα',
  expenseType: 'electricity_common',
  allocationMethod: 'general_thousandths',
  propertyId: 'p1',
  propertyName: 'Δ1',
  recipient: 'renter',
  recipientName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  amount: 4,
  basis: { kind: 'none' },
  billing: b
});
const followed = { held: 4, followed: [{ term: DEC, amount: -16 }] };
const kept = [
  {
    tenantId: 't1',
    tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    propertyId: 'p1',
    amount: 20,
    term: NOV,
    closed: true
  }
];
const outcome = [
  {
    propertyId: 'p1',
    tenantId: 't1',
    tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    expenseId: 'e1',
    term: NOV,
    amount: 4,
    status: 'billed',
    billedTerm: NOV,
    billedAmount: 20
  }
];

const followedOn = (list, more) => list.map((x) => ({ ...x, ...more }));
const page = (b) =>
  renderToStaticMarkup(
    <ChargeBreakdown
      breakdown={{ rows: [row(b)], ownerDirect: [] }}
      building={building}
      term={String(NOV)}
      t={t}
      lang="el"
    />
  );

test('the building page’s billing line: the same markup with `held` and `followed`', () => {
  expect(page(followedOn(billing, followed))).toBe(page(billing));
  expect(page(billing)).toContain('χρεώθηκε στο ενοίκιο Νοεμβρίου 2026');
});
test('the take-back’s sentence: the same markup with `followed`', () => {
  const html = renderToStaticMarkup(<KeptOnRents kept={kept} />);
  expect(
    renderToStaticMarkup(
      <KeptOnRents kept={followedOn(kept, { followed: followed.followed })} />
    )
  ).toBe(html);
  expect(
    html
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  ).toBe(
    '⚠ Η χρέωση 20,00 € του/της ΔΟΚΙΜΗ ΑΛΦΑ έμεινε στο ενοίκιο Νοεμβρίου 2026: ο μήνας έχει κλείσει.'
  );
});
test('the upload window’s list: the same markup with `held` and `followed`', () => {
  const html = renderToStaticMarkup(
    <ChargeOutcomeList outcomes={outcome} building={building} />
  );
  expect(
    renderToStaticMarkup(
      <ChargeOutcomeList
        outcomes={followedOn(outcome, followed)}
        building={building}
      />
    )
  ).toBe(html);
  expect(html).toContain('ΔΟΚΙΜΗ ΑΛΦΑ');
});
