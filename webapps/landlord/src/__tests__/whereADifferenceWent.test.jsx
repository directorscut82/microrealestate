// L1B-WORDS (order 5): the screens say where a closed month's difference went. Replaces
// readersFieldsInvisible.test.jsx (order 4a: «until order 5, the same markup with `held` /
// `followed`»): the same three places now SAY what those fields hold, and only then.
//
// The references are not this change's code: the main branch's components and helpers frozen at
// b0480bc7 (./fixtures/b0480bc7/, fed the same answers) for every answer WITHOUT the fields; the
// stored rents of each generated ledger, summed by a function of this file, for the flat's header;
// literal Greek for the sentences. Synthetic data.
import 'moment/locale/el';
import {
  ChargeBreakdown,
  flatTotal
} from '../components/buildings/BuildingExpensePanel';
import ImportedBillCard, {
  KeptOnRents
} from '../components/buildings/ImportedBillCard';
import ChargeOutcomeList from '../components/buildings/ChargeOutcomeList';
import { MonthlyBreakdown } from '../components/rents/RentTable';
import RentDetails from '../components/rents/RentDetails';
import { followedView } from '../utils/chargeOutcome';
import { heldShares } from '../utils/monthBills';
import { ChargeBreakdown as ChargeBreakdownMain } from './fixtures/b0480bc7/components/buildings/BuildingExpensePanel';
import ImportedBillCardMain, {
  KeptOnRents as KeptOnRentsMain
} from './fixtures/b0480bc7/components/buildings/ImportedBillCard';
import ChargeOutcomeListMain from './fixtures/b0480bc7/components/buildings/ChargeOutcomeList';
import { MonthlyBreakdown as MonthlyBreakdownMain } from './fixtures/b0480bc7/components/rents/RentTable';
import RentDetailsMain from './fixtures/b0480bc7/components/rents/RentDetails';
import { heldShares as heldSharesMain } from './fixtures/b0480bc7/utils/monthBills';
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
const JAN = 2027010100;
const euro = (n) => `${Number(n).toFixed(2).replace('.', ',')} €`;
const textOf = (html) =>
  html
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\s\u00a0]+/g, ' ')
    .trim();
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
const page = (rows, term) => pageOf(ChargeBreakdown, rows, term);
const pageMain = (rows, term) => pageOf(ChargeBreakdownMain, rows, term);
// the flats' headers, in order (the bold amount cell of each flat's first row)
const headers = (html) =>
  [...html.matchAll(/font-semibold text-ink whitespace-nowrap">([^<]+)</g)].map(
    (m) => m[1]
  );

// a small deterministic generator (the same cases on every run)
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const pick = (r, list) => list[Math.floor(r() * list.length)];
const money = (r) => Math.round((r() * 80 - 20) * 100) / 100;

describe('followedView', () => {
  it('a difference line: its month, its amount without the sign, whether it gives back', () => {
    expect(
      followedView([
        { term: DEC, amount: -16 },
        { term: String(JAN), amount: 10 }
      ])
    ).toEqual([
      { term: DEC, refund: true, amount: 16 },
      { term: JAN, refund: false, amount: 10 }
    ]);
  });
  it('nothing for anything else', () => {
    for (const v of [undefined, null, '', 0, {}, 'x', [null], [{}]]) {
      expect(followedView(v)).toEqual([]);
    }
    expect(
      followedView([
        { term: DEC, amount: 0 },
        { term: 202612, amount: 5 },
        { term: DEC, amount: 'πέντε' },
        { term: DEC, amount: null }
      ])
    ).toEqual([]);
  });
});

describe('THE NO-OP: an answer without `followed` and without `differenceLine` is drawn as the main branch draws it', () => {
  const statuses = ['billed', 'moved', 'notCharged', 'missing', undefined];
  const genRows = (r) => {
    const n = 1 + Math.floor(r() * 4);
    return Array.from({ length: n }, (_, i) => {
      const p = pick(r, ['p1', 'p2']);
      const forTerm = r() < 0.3 ? NOV : undefined;
      const withBilling = r() < 0.6;
      return row({
        propertyId: p,
        propertyName: p === 'p1' ? 'Δ1' : 'Δ2',
        expenseId: `e${i}`,
        amount: money(r),
        ...(forTerm ? { forTerm } : {}),
        ...(withBilling
          ? {
              billing: Array.from({ length: 1 + Math.floor(r() * 2) }, () => ({
                ...billed(pick(r, [NOV, DEC, null]), money(r)),
                status: pick(r, statuses),
                ...(r() < 0.2 ? { reason: 'leaseEnded' } : {}),
                ...(r() < 0.3 ? { held: money(r) } : {})
              }))
            }
          : {})
      });
    });
  };
  it('the building page («Χρεώσεις»): 400 generated months, byte for byte', () => {
    const r = rng(5);
    for (let k = 0; k < 400; k++) {
      const rows = genRows(r);
      expect(page(rows)).toBe(pageMain(rows));
    }
  });
  it('the upload window and the bell (compact): 400 generated answers, byte for byte', () => {
    const r = rng(7);
    for (let k = 0; k < 400; k++) {
      const outcomes = Array.from({ length: 1 + Math.floor(r() * 3) }, () => ({
        propertyId: pick(r, ['p1', 'p2']),
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        expenseId: 'e1',
        term: NOV,
        amount: money(r),
        status: pick(r, statuses),
        billedTerm: pick(r, [NOV, DEC, null]),
        billedAmount: money(r),
        ...(r() < 0.3 ? { held: money(r) } : {}),
        ...(r() < 0.2 ? { why: 'monthPaid', paidTerm: NOV } : {})
      }));
      for (const compact of [false, true]) {
        expect(
          renderToStaticMarkup(
            <ChargeOutcomeList
              outcomes={outcomes}
              building={building}
              compact={compact}
            />
          )
        ).toBe(
          renderToStaticMarkup(
            <ChargeOutcomeListMain
              outcomes={outcomes}
              building={building}
              compact={compact}
            />
          )
        );
      }
      expect(heldShares(outcomes)).toEqual(heldSharesMain(outcomes));
      const bill = {
        filename: 'ΔΟΚΙΜΗ.pdf',
        provider: 'deh',
        term: NOV,
        totalAmount: 30,
        expenseName: 'Ρεύμα',
        chargeRequested: true,
        chargeOutcome: outcomes
      };
      expect(
        renderToStaticMarkup(
          <ImportedBillCard bill={bill} building={building} />
        )
      ).toBe(
        renderToStaticMarkup(
          <ImportedBillCardMain bill={bill} building={building} />
        )
      );
    }
  });
  it('the take-back: generated closed and open entries, byte for byte', () => {
    const r = rng(11);
    for (let k = 0; k < 200; k++) {
      const kept = Array.from({ length: Math.floor(r() * 3) }, () => ({
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        propertyId: 'p1',
        amount: money(r),
        term: pick(r, [NOV, DEC]),
        closed: r() < 0.7
      }));
      expect(renderToStaticMarkup(<KeptOnRents kept={kept} />)).toBe(
        renderToStaticMarkup(<KeptOnRentsMain kept={kept} />)
      );
    }
  });
  it('the Rents page (the hover and the side panel): a negative line for a month WITHOUT the mark is drawn as before', () => {
    const r = rng(13);
    for (let k = 0; k < 200; k++) {
      const buildingCharges = Array.from(
        { length: 1 + Math.floor(r() * 3) },
        () => ({
          description: 'Ρεύμα',
          amount: money(r),
          buildingName: 'ΔΟΚΙΜΗ',
          type: pick(r, ['electricity_common', 'repair']),
          ...(r() < 0.5 ? { forTerm: NOV } : {}),
          ...(r() < 0.3 ? { fromRow: true } : {})
        })
      );
      const rentAmounts = {
        preTaxAmounts: [{ description: 'Δ1', amount: 300 }],
        charges: [],
        buildingCharges,
        discount: 0,
        additionalCosts: 0,
        rent: 300
      };
      expect(
        renderToStaticMarkup(<MonthlyBreakdown rentAmounts={rentAmounts} />)
      ).toBe(
        renderToStaticMarkup(<MonthlyBreakdownMain rentAmounts={rentAmounts} />)
      );
      const rent = {
        term: DEC,
        balance: 0,
        newBalance: 0,
        extracharge: 0,
        promo: 0,
        payment: 0,
        totalAmount: 300,
        totalWithoutBalanceAmount: 300,
        preTaxAmounts: rentAmounts.preTaxAmounts,
        charges: [],
        buildingCharges
      };
      expect(renderToStaticMarkup(<RentDetails rent={rent} />)).toBe(
        renderToStaticMarkup(<RentDetailsMain rent={rent} />)
      );
    }
  });
});

// THE ORACLE of the flat's header: what the stored rents of the month hold of the flat's lines,
// summed here from the rents themselves (never from the page's answer).
const heldByTheRents = (rents, term, propertyId) =>
  Math.round(
    rents
      .filter((x) => x.term === term)
      .flatMap((x) => x.buildingCharges)
      .filter((l) => l.propertyId === propertyId)
      .reduce((s, l) => s + l.amount, 0) * 100
  ) / 100;

describe('THE FLAT’S HEADER: in a flat with a difference line, what that month’s rent holds', () => {
  it('R, November (20 stored, its row then lowered to 4, −16 on December): 20,00 €, above a row of 4,00 €', () => {
    const html = page(
      [
        row({
          amount: 4,
          billing: [
            billed(NOV, 20, { held: 4, followed: [{ term: DEC, amount: -16 }] })
          ]
        })
      ],
      NOV
    );
    expect(headers(html)).toEqual(['20,00 €']);
    expect(html).toContain('4,00 €');
  });
  it('R, December (its own 20 and the −16 for November): 4,00 €', () => {
    const html = page(
      [
        row({ amount: 20 }),
        row({ amount: -16, forTerm: NOV, differenceLine: true })
      ],
      DEC
    );
    expect(headers(html)).toEqual(['4,00 €']);
  });
  it('R2, December (20 billed and paid, the row then lowered to 10; the −16 for November): 4,00 €, not −6,00 €', () => {
    const rows = [
      row({ amount: 10, billing: [billed(DEC, 20)] }),
      row({ amount: -16, forTerm: NOV, differenceLine: true })
    ];
    expect(headers(page(rows, DEC))).toEqual(['4,00 €']);
    expect(headers(pageMain(rows, DEC))).toEqual(['-6,00 €']);
  });
  it('400 generated ledgers: a marked flat reads what its stored rents hold; any other flat the sum of its rows', () => {
    const r = rng(17);
    for (let k = 0; k < 400; k++) {
      // the stored rents of one tenant of flat p1, November and December
      const own = { NOV: money(r), DEC: money(r) };
      const rents = [
        {
          term: NOV,
          buildingCharges: [
            { propertyId: 'p1', expenseId: 'e1', amount: own.NOV }
          ]
        },
        { term: DEC, buildingCharges: [] }
      ];
      const marked = r() < 0.6;
      // December's own share (its row's figure may since differ when December is closed)
      const decClosed = r() < 0.5;
      rents[1].buildingCharges.push({
        propertyId: 'p1',
        expenseId: 'e1',
        amount: own.DEC
      });
      const decRow = decClosed ? money(r) : own.DEC;
      const rows = [
        row({
          amount: decRow,
          ...(decClosed ? { billing: [billed(DEC, own.DEC)] } : {})
        })
      ];
      if (marked) {
        // difference lines for November on December's rent, each its own row of the page
        const n = 1 + Math.floor(r() * 2);
        for (let i = 0; i < n; i++) {
          const d = money(r) || 1;
          rents[1].buildingCharges.push({
            propertyId: 'p1',
            expenseId: 'e1',
            forTerm: NOV,
            amount: d,
            followsShare: true
          });
          rows.push(row({ amount: d, forTerm: NOV, differenceLine: true }));
        }
      }
      const html = page(rows, DEC);
      const want = marked
        ? heldByTheRents(rents, DEC, 'p1')
        : rows.reduce((s, x) => s + x.amount, 0);
      expect(headers(html)).toEqual([euro(want)]);
      expect(
        flatTotal(
          rows,
          rows.reduce((s, x) => s + x.amount, 0)
        )
      ).toBeCloseTo(want, 2);
      if (!marked) expect(html).toBe(pageMain(rows, DEC));
    }
  });
  it('a flat marked only by `followed` on its billing (November, R) reads what November’s rent holds', () => {
    const rents = [
      { term: NOV, buildingCharges: [{ propertyId: 'p1', amount: 20 }] },
      {
        term: DEC,
        buildingCharges: [
          { propertyId: 'p1', amount: -16, forTerm: NOV, followsShare: true }
        ]
      }
    ];
    const rows = [
      row({
        amount: 4,
        billing: [
          billed(NOV, 20, { held: 4, followed: [{ term: DEC, amount: -16 }] })
        ]
      }),
      row({ propertyId: 'p2', propertyName: 'Δ2', amount: 7 })
    ];
    expect(headers(page(rows, NOV))).toEqual([
      euro(heldByTheRents(rents, NOV, 'p1')),
      '7,00 €'
    ]);
  });
});

describe('EACH SENTENCE if and only if its field: the building page', () => {
  const sentences = (html) =>
    [
      ...html.matchAll(
        /data-cy="shareFollowed">([^<]*(?:<[^>]+>[^<]*)*?)<\/span>/g
      )
    ].map((m) => textOf(m[1]));
  it('a refund and a difference that followed the share: one line each, the stored line’s month and amount', () => {
    const html = page([
      row({
        amount: 20,
        billing: [
          billed(NOV, 20, {
            held: 20,
            followed: [
              { term: DEC, amount: -10 },
              { term: JAN, amount: 10 }
            ]
          })
        ]
      })
    ]);
    expect(textOf(html)).toContain(
      '✓ χρεώθηκε στο ενοίκιο Νοεμβρίου 2026 ✓ επιστροφή 10,00 € στο ενοίκιο Δεκεμβρίου 2026 ✓ η διαφορά 10,00 € στο ενοίκιο Ιανουαρίου 2027'
    );
    expect(sentences(html)).toHaveLength(2);
    expect(html).toContain('class="block text-olive" data-cy="shareFollowed"');
  });
  it('without `followed`: no such line', () => {
    expect(
      page([row({ amount: 4, billing: [billed(NOV, 20, { held: 4 })] })])
    ).not.toContain('shareFollowed');
  });
  it('the refund row of a difference line: its amount olive; the same row without the flag as before', () => {
    const marked = page(
      [row({ amount: -16, forTerm: NOV, differenceLine: true })],
      DEC
    );
    expect(marked).toMatch(
      /text-right tabular-nums text-olive whitespace-nowrap">-16,00 €</
    );
    const bare = [row({ amount: -16, forTerm: NOV })];
    expect(page(bare, DEC)).toBe(pageMain(bare, DEC));
  });
});

describe('EACH SENTENCE if and only if its field: the upload window and the bell', () => {
  const outcome = (more) => ({
    propertyId: 'p1',
    tenantId: 't1',
    tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    expenseId: 'e1',
    term: NOV,
    amount: 30,
    status: 'billed',
    billedTerm: NOV,
    billedAmount: 20,
    ...more
  });
  const X = outcome({ held: 30, followed: [{ term: DEC, amount: 10 }] });
  it('X: «✓ η διαφορά 10,00 € στο ενοίκιο Δεκεμβρίου 2026», in the window and in the bell', () => {
    for (const compact of [false, true]) {
      const html = renderToStaticMarkup(
        <ChargeOutcomeList
          outcomes={[X]}
          building={building}
          compact={compact}
        />
      );
      expect(textOf(html)).toContain(
        '✓ η διαφορά 10,00 € στο ενοίκιο Δεκεμβρίου 2026'
      );
      expect(html.match(/data-cy="outcomeFollowed"/g)).toHaveLength(1);
      // in the bell, under the whole row: the status column keeps its width (a sentence in it
      // squeezed the name to one letter a line, seen on the real picture)
      expect(
        html.includes(
          '<span class="col-span-2 sm:col-span-3"><span class="block text-olive" data-cy="outcomeFollowed">'
        )
      ).toBe(compact);
    }
    const refund = outcome({ held: 4, followed: [{ term: DEC, amount: -16 }] });
    expect(
      textOf(
        renderToStaticMarkup(
          <ChargeOutcomeList outcomes={[refund]} building={building} />
        )
      )
    ).toContain('✓ επιστροφή 16,00 € στο ενοίκιο Δεκεμβρίου 2026');
  });
  it('X: «Δεν χρεώθηκαν» is gone (the 10 € is on December’s rent); without `followed` it is said as before', () => {
    const card = (o) =>
      textOf(
        renderToStaticMarkup(
          <ImportedBillCard
            bill={{
              filename: 'Χ.pdf',
              provider: 'deh',
              term: NOV,
              expenseName: 'Ρεύμα',
              chargeRequested: true,
              chargeOutcome: [o]
            }}
            building={building}
          />
        )
      );
    expect(card(X)).not.toContain('Δεν χρεώθηκαν');
    expect(card(X)).toContain(
      '✓ η διαφορά 10,00 € στο ενοίκιο Δεκεμβρίου 2026'
    );
    const bare = outcome({ held: 30 });
    expect(card(bare)).toContain('Δεν χρεώθηκαν 10,00 €');
  });
  it('«Δεν χρεώθηκαν» never names what a later rent holds: 400 generated shares', () => {
    const r = rng(19);
    for (let k = 0; k < 400; k++) {
      const own = Math.round(r() * 60 * 100) / 100;
      const onItsMonth = Math.round(r() * own * 100) / 100;
      const later = Array.from({ length: Math.floor(r() * 3) }, () => ({
        term: pick(r, [DEC, JAN]),
        amount: money(r)
      }));
      const laterSum = later.reduce((s, l) => s + l.amount, 0);
      const held = Math.round((onItsMonth + laterSum) * 100) / 100;
      const o = outcome({
        amount: own,
        billedAmount: onItsMonth,
        ...(later.length ? { held, followed: later } : {})
      });
      const said = heldShares([o]).notCharged.reduce((s, n) => s + n.amount, 0);
      // what NO rent holds of the share (its month's and every later line counted here)
      const noRent = Math.round((own - onItsMonth - laterSum) * 100) / 100;
      expect(said).toBeCloseTo(noRent >= 0.005 ? noRent : 0, 2);
    }
  });
});

describe('EACH SENTENCE if and only if its field: the take-back', () => {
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
  // L1B-ENDED (order 6c): the sentence reads `followedTo` (the key's difference line on the OPEN
  // rent after THIS take-back), no longer the last of `followed`
  it('H: a refund on December: «Επιστρέφεται στο ενοίκιο Δεκεμβρίου 2026.», no amount', () => {
    expect(
      said([
        entry({
          followed: [{ term: DEC, amount: -20 }],
          followedTo: { term: DEC, amount: -20 }
        })
      ])
    ).toBe(`${CLOSED} Επιστρέφεται στο ενοίκιο Δεκεμβρίου 2026.`);
  });
  it('a difference charged: «Η διαφορά 10,00 € χρεώνεται στο ενοίκιο Δεκεμβρίου 2026.»', () => {
    expect(
      said([
        entry({
          followed: [{ term: DEC, amount: 10 }],
          followedTo: { term: DEC, amount: 10 }
        })
      ])
    ).toBe(
      `${CLOSED} Η διαφορά 10,00 € χρεώνεται στο ενοίκιο Δεκεμβρίου 2026.`
    );
  });
  it('two lines followed: the month of `followedTo`, not the last one of `followed`', () => {
    expect(
      said([
        entry({
          followed: [
            { term: DEC, amount: 10 },
            { term: JAN, amount: -30 }
          ],
          followedTo: { term: DEC, amount: 10 }
        })
      ])
    ).toBe(
      `${CLOSED} Η διαφορά 10,00 € χρεώνεται στο ενοίκιο Δεκεμβρίου 2026.`
    );
  });
  it('`followed` without `followedTo` (no open line): no rent is named', () => {
    expect(said([entry({ followed: [{ term: DEC, amount: -20 }] })])).toBe(
      CLOSED
    );
  });
  it('without `followed`: the sentence alone, as before', () => {
    expect(said([entry()])).toBe(CLOSED);
    expect(renderToStaticMarkup(<KeptOnRents kept={[entry()]} />)).toBe(
      renderToStaticMarkup(<KeptOnRentsMain kept={[entry()]} />)
    );
  });
});

describe('THE COLOUR on the Rents page: a refund olive, as the discount', () => {
  const line = {
    description: 'Ρεύμα',
    amount: -16,
    buildingName: 'ΔΟΚΙΜΗ',
    type: 'electricity_common',
    forTerm: NOV,
    fromRow: true,
    followsShare: true
  };
  it('the hover: the refund line olive', () => {
    const html = renderToStaticMarkup(
      <MonthlyBreakdown
        rentAmounts={{
          preTaxAmounts: [{ description: 'Δ1', amount: 300 }],
          charges: [],
          buildingCharges: [line],
          discount: 0,
          additionalCosts: 0,
          rent: 284
        }}
      />
    );
    expect(html).toContain(
      '<div class="flex justify-between gap-4 text-olive">'
    );
  });
  it('the side panel: the refund line olive', () => {
    const html = renderToStaticMarkup(
      <RentDetails
        rent={{
          term: DEC,
          balance: 0,
          newBalance: 0,
          extracharge: 0,
          promo: 0,
          payment: 0,
          totalAmount: 284,
          totalWithoutBalanceAmount: 284,
          preTaxAmounts: [{ description: 'Δ1', amount: 300 }],
          charges: [],
          buildingCharges: [line]
        }}
      />
    );
    expect(html).toContain(
      '<div class="flex justify-between text-sm text-olive">'
    );
  });
});
