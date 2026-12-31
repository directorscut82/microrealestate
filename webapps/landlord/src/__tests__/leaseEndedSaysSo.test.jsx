// L1B-ENDED (order 6c): a changed bill of a paid month says so when the lease has ended. Three
// places say it, each from one field of the server's answer and only then:
//   the building page's row (BillingLines) and the list of a saved bill (ChargeOutcomeList, in
//   the window and, compact, in the bell) from `followedNowhere: { amount }` — below 0
//   «⚠ δεν επιστράφηκε, η μίσθωση έχει λήξει», above 0 «⚠ η διαφορά δεν χρεώθηκε, η μίσθωση
//   έχει λήξει»; the take-back (KeptOnRents) from `followedNowhere: 'leaseEnded'` — «Η μίσθωση
//   του/της … έχει λήξει: τα … δεν επιστρέφονται σε κανένα ενοίκιο.», and where THIS take-back
//   went from `followedTo`.
// References: literal Greek; for every answer WITHOUT the fields, the components frozen at
// 5076144c (./fixtures/5076144c/, fed the same answers). Synthetic data.
import 'moment/locale/el';
import { ChargeBreakdown } from '../components/buildings/BuildingExpensePanel';
import { KeptOnRents } from '../components/buildings/ImportedBillCard';
import ChargeOutcomeList from '../components/buildings/ChargeOutcomeList';
import { ChargeBreakdown as ChargeBreakdownBase } from './fixtures/5076144c/components/buildings/BuildingExpensePanel';
import { KeptOnRents as KeptOnRentsBase } from './fixtures/5076144c/components/buildings/ImportedBillCard';
import ChargeOutcomeListBase from './fixtures/5076144c/components/buildings/ChargeOutcomeList';
import el from '../../locales/el/common.json';
import moment from 'moment';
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
        (strings[key] ?? key).replace(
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
  default: ({ value }) =>
    value === null || value === undefined
      ? '—'
      : `${Number(value).toFixed(2).replace('.', ',')} €`
}));
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  setOrganizationId: () => {}
}));

beforeAll(() => moment.locale('el'));

const t = (key, values = {}) =>
  (el[key] ?? key).replace(/\{\{(\w+)\}\}/g, (m, name) => values[name] ?? m);
const NOV = 2026110100;
const DEC = 2026120100;
const textOf = (html) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\s\u00a0]+/g, ' ')
    .trim();
const BELOW = '⚠ δεν επιστράφηκε, η μίσθωση έχει λήξει';
const ABOVE = '⚠ η διαφορά δεν χρεώθηκε, η μίσθωση έχει λήξει';
const count = (text, s) => text.split(s).length - 1;
const building = {
  name: 'ΔΟΚΙΜΗ',
  units: [
    { propertyId: 'p1', atakNumber: '0123456789012', property: { name: 'Δ1' } },
    { propertyId: 'p2', atakNumber: '0123456789013', property: { name: 'Δ2' } }
  ],
  uncollectedPayments: []
};
const row = (more) => ({
  expenseId: 'e1',
  expenseName: 'Ρεύμα',
  expenseType: 'electricity_common',
  allocationMethod: 'general_thousandths',
  propertyId: 'p1',
  propertyName: 'Δ1',
  recipient: 'renter',
  recipientName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  amount: 20,
  basis: { kind: 'none' },
  ...more
});
const billed = (term, amount, more = {}) => ({
  tenantId: 't1',
  tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  status: 'billed',
  billedTerm: term,
  billedAmount: amount,
  ...more
});
const pageOf = (Component, rows, term = NOV) =>
  renderToStaticMarkup(
    <Component
      breakdown={{ rows, ownerDirect: [] }}
      building={building}
      term={String(term)}
      t={t}
      lang="el"
    />
  );
const outcome = (more) => ({
  propertyId: 'p1',
  tenantId: 't1',
  tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  expenseId: 'e1',
  term: NOV,
  amount: 20,
  status: 'billed',
  billedTerm: NOV,
  billedAmount: 36,
  ...more
});
const list = (Component, outcomes, compact) =>
  renderToStaticMarkup(
    <Component outcomes={outcomes} building={building} compact={compact} />
  );
const withoutField = (o) => {
  const { followedNowhere: _n, ...rest } = o;
  return rest;
};

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const pick = (r, all) => all[Math.floor(r() * all.length)];
const money = (r) => Math.round((r() * 80 - 40) * 100) / 100 || 0.01;

describe('the building page’s row', () => {
  it('lowered: «⚠ δεν επιστράφηκε, η μίσθωση έχει λήξει», once, in oxide', () => {
    const html = pageOf(ChargeBreakdown, [
      row({ billing: [billed(NOV, 36, { followedNowhere: { amount: -16 } })] })
    ]);
    expect(count(textOf(html), BELOW)).toBe(1);
    expect(count(textOf(html), ABOVE)).toBe(0);
    expect(html).toMatch(
      /class="block text-oxide" data-cy="shareNowhere">⚠ δεν επιστράφηκε/
    );
  });
  it('raised: «⚠ η διαφορά δεν χρεώθηκε, η μίσθωση έχει λήξει»', () => {
    const text = textOf(
      pageOf(ChargeBreakdown, [
        row({
          amount: 50,
          billing: [billed(NOV, 36, { followedNowhere: { amount: 14 } })]
        })
      ])
    );
    expect(count(text, ABOVE)).toBe(1);
    expect(count(text, BELOW)).toBe(0);
  });
  it('2000 random pages: one sentence per field, its sign’s; without the fields the frozen markup', () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const r = rng(seed);
      let below = 0;
      let above = 0;
      const rows = [];
      for (let i = 0; i < 1 + Math.floor(r() * 4); i++) {
        const billing = [];
        for (let j = 0; j < 1 + Math.floor(r() * 2); j++) {
          const more = {};
          if (r() < 0.3) more.followed = [{ term: DEC, amount: money(r) }];
          if (more.followed) more.held = money(r);
          if (r() < 0.5) {
            const amount = money(r);
            more.followedNowhere = { amount };
            if (amount < 0) below++;
            else above++;
          }
          if (r() < 0.2) more.reason = pick(r, ['monthPaid', 'monthClosed']);
          billing.push(
            billed(pick(r, [NOV, DEC]), money(r), {
              status: pick(r, ['billed', 'moved']),
              tenantId: `t${j}`,
              tenantName: `ΔΟΚΙΜΗ ${j}`,
              ...more
            })
          );
        }
        rows.push(
          row({ propertyId: pick(r, ['p1', 'p2']), amount: money(r), billing })
        );
      }
      const text = textOf(pageOf(ChargeBreakdown, rows));
      expect([count(text, BELOW), count(text, ABOVE)]).toEqual([below, above]);
      const bare = rows.map((x) => ({
        ...x,
        billing: x.billing.map(withoutField)
      }));
      expect(pageOf(ChargeBreakdown, bare)).toBe(
        pageOf(ChargeBreakdownBase, bare)
      );
    }
  });
});

describe('the list of a saved bill (window and bell)', () => {
  for (const compact of [false, true])
    it(`${compact ? 'compact (the bell)' : 'the window'}: the sentence of each field, nothing without`, () => {
      const one = list(
        ChargeOutcomeList,
        [outcome({ followedNowhere: { amount: -16 } })],
        compact
      );
      expect(count(textOf(one), BELOW)).toBe(1);
      expect(one).toMatch(/data-cy="outcomeNowhere">⚠ δεν επιστράφηκε/);
      const two = list(
        ChargeOutcomeList,
        [outcome({ followedNowhere: { amount: 14 } })],
        compact
      );
      expect(count(textOf(two), ABOVE)).toBe(1);
      for (let seed = 1; seed <= 1000; seed++) {
        const r = rng(seed);
        const outcomes = [];
        let below = 0;
        let above = 0;
        for (let i = 0; i < 1 + Math.floor(r() * 4); i++) {
          const more = {};
          if (r() < 0.3) {
            more.followed = [{ term: DEC, amount: money(r) }];
            more.held = money(r);
          }
          if (r() < 0.5) {
            const amount = money(r);
            more.followedNowhere = { amount };
            if (amount < 0) below++;
            else above++;
          }
          outcomes.push(
            outcome({
              propertyId: pick(r, ['p1', 'p2']),
              tenantId: `t${i}`,
              tenantName: `ΔΟΚΙΜΗ ${i}`,
              status: pick(r, ['billed', 'moved', 'notCharged']),
              billedAmount: money(r),
              ...(r() < 0.3
                ? { reason: pick(r, ['monthPaid', 'leaseEnded']) }
                : {}),
              ...more
            })
          );
        }
        const text = textOf(list(ChargeOutcomeList, outcomes, compact));
        expect([count(text, BELOW), count(text, ABOVE)]).toEqual([
          below,
          above
        ]);
        const bare = outcomes.map(withoutField);
        expect(list(ChargeOutcomeList, bare, compact)).toBe(
          list(ChargeOutcomeListBase, bare, compact)
        );
      }
    });
});

describe('the take-back', () => {
  const entry = (more) => ({
    tenantId: 't1',
    tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    propertyId: 'p1',
    amount: 20,
    term: NOV,
    closed: true,
    ...more
  });
  const said = (kept) =>
    textOf(renderToStaticMarkup(<KeptOnRents kept={kept} />));
  const CLOSED =
    '⚠ Η χρέωση 20,00 € του/της ΔΟΚΙΜΗ ΑΛΦΑ έμεινε στο ενοίκιο Νοεμβρίου 2026: ο μήνας έχει κλείσει.';
  it('the lease has ended: «Η μίσθωση του/της ΔΟΚΙΜΗ ΑΛΦΑ έχει λήξει: τα 20,00 € δεν επιστρέφονται σε κανένα ενοίκιο.»', () => {
    expect(said([entry({ followedNowhere: 'leaseEnded' })])).toBe(
      `${CLOSED} Η μίσθωση του/της ΔΟΚΙΜΗ ΑΛΦΑ έχει λήξει: τα 20,00 € δεν επιστρέφονται σε κανένα ενοίκιο.`
    );
  });
  it('`followedTo`: the sentence the frozen screen made of the same line as the last of `followed`', () => {
    for (const to of [
      { term: DEC, amount: -20 },
      { term: DEC, amount: 10 }
    ])
      expect(
        renderToStaticMarkup(<KeptOnRents kept={[entry({ followedTo: to })]} />)
      ).toBe(
        renderToStaticMarkup(
          <KeptOnRentsBase kept={[entry({ followed: [to] })]} />
        )
      );
  });
  it('without the fields: the frozen markup (closed and open entries)', () => {
    const kept = [
      entry(),
      entry({ closed: false, tenantId: 't2', tenantName: 'ΔΟΚΙΜΗ ΒΗΤΑ' })
    ];
    expect(renderToStaticMarkup(<KeptOnRents kept={kept} />)).toBe(
      renderToStaticMarkup(<KeptOnRentsBase kept={kept} />)
    );
    expect(said(kept)).not.toMatch(/έχει λήξει/);
  });
});
