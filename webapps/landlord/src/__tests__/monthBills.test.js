import 'moment/locale/el';
import {
  atTheEnd,
  bellMonthOf,
  billsOfMonth,
  cardState,
  earlierInBatch,
  periodText,
  readsTheSame,
  readsTheSameWithPeriod,
  sendsSource,
  choicesOf,
  heldShares,
  monthOf,
  monthTotalOf,
  paidStateKey,
  sameBillDocument
} from '../utils/monthBills';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ConfirmedBillCard from '../components/ConfirmedBillCard';
import { ExpenseBills } from '../components/buildings/BuildingExpensePanel';
import ImportedBillCard from '../components/buildings/ImportedBillCard';
import { InboxCard } from '../components/InboxBell';
import { MonthChoice } from '../components/buildings/BillImportDialog';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// TWOBILLS (order of 23/12/2026): a month of an expense may hold several bills of one
// supply. What the upload window, the bell and the building page show of it, and when a
// card can be confirmed — in Greek, through the real el strings. Synthetic data only.

jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => {
    // eslint-disable-next-line global-require
    const strings = require('../../locales/el/common.json');
    return {
      lang: 'el',
      t: (key, values = {}) =>
        (
          (values.count === 1 && strings[`${key}_one`]) ||
          strings[key] ||
          key
        ).replace(/\{\{(\w+)\}\}/g, (m, name) => values[name] ?? m)
    };
  }
}));
jest.mock('next/router', () => ({
  __esModule: true,
  useRouter: () => ({ query: { organization: 'tb-org' }, push() {} })
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) =>
    value === undefined || value === null || Number.isNaN(value)
      ? '—'
      : `${Number(value).toFixed(2).replace('.', ',')} €`
}));

const DEC = 2026120100;

const lines = (html) =>
  html
    .replace(/<svg.*?<\/svg>/g, '')
    .replace(/<!-- -->/g, '')
    .replace(/<\/(li|div|p|span|button|ul|label)>/g, '\n')
    .replace(/<(li|div|p|span|button|ul|label)[^>]*>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

const OCCUPIED_LINE = 'Υπάρχει ήδη λογαριασμός για αυτή την περίοδο — Υπάρχον ποσό:';
const ADD = 'Προσθήκη ως επιπλέον λογαριασμός του μήνα';
const REPLACE = 'Αντικατάσταση υπάρχοντος λογαριασμού';
const CHOOSE = 'Επιλέξτε προσθήκη ή αντικατάσταση.';
const CHOOSE_ADD = 'Επιλέξτε προσθήκη για να καταχωρηθεί.';
const IN_IMPORT = (a) =>
  `Άλλος λογαριασμός αυτής της εισαγωγής είναι για την ίδια δαπάνη και μήνα (${a}).`;
const COPY = 'Ο λογαριασμός φαίνεται να έχει καταχωρηθεί ήδη';

// ───────────────────────────────────────────────────────────── when a card can be confirmed
describe('the month a bill lands on, and when its card can be confirmed', () => {
  it('an empty month: nothing to choose, confirmable, nothing sent', () => {
    expect(cardState({}, undefined)).toMatchObject({
      confirmable: true,
      needsChoice: false,
      onOccupied: undefined
    });
  });

  it('one bill there: two choices, none chosen — not confirmable until one is', () => {
    const r = { existingAmount: 120, existingAmounts: [120] };
    expect(choicesOf(monthOf(r))).toEqual(['add', 'replace']);
    expect(cardState(r, undefined)).toMatchObject({ confirmable: false, needsChoice: true });
    expect(cardState(r, 'add')).toMatchObject({ confirmable: true, onOccupied: 'add' });
    expect(cardState(r, 'replace')).toMatchObject({
      confirmable: true,
      onOccupied: 'replace'
    });
    expect(cardState(r, 'both')).toMatchObject({ confirmable: false, onOccupied: undefined });
  });

  it('two bills there: «replace» is not offered and not sent', () => {
    const r = { existingAmount: 120, existingAmounts: [120, 60] };
    expect(choicesOf(monthOf(r))).toEqual(['add']);
    expect(cardState(r, 'replace')).toMatchObject({
      confirmable: false,
      needsChoice: true,
      onOccupied: undefined
    });
  });

  it('an answer from before (existingAmount alone) is one bill', () => {
    expect(monthOf({ existingAmount: 120 })).toMatchObject({
      occupied: true,
      amounts: [120],
      canReplace: true
    });
  });

  it('a copy: never confirmable in the window, no choice; in the bell «Καταχώρηση» closes it', () => {
    const r = { existingAmounts: [120], copy: true };
    expect(cardState(r, 'add')).toMatchObject({ confirmable: false, needsChoice: false });
    expect(choicesOf(monthOf(r))).toEqual([]);
    expect(cardState(r, undefined, { lane: 'bell' })).toMatchObject({
      confirmable: true,
      onOccupied: undefined
    });
  });

  it('in the bell another bill waits for the choice too', () => {
    const r = { existingAmounts: [120] };
    expect(cardState(r, undefined, { lane: 'bell' }).confirmable).toBe(false);
    expect(cardState(r, 'add', { lane: 'bell' }).onOccupied).toBe('add');
  });
});

// ─────────────────────────────────────────────────────────── the line and the choice
describe('the card’s line and choice (window and bell)', () => {
  const render = (result, choice) =>
    lines(
      renderToStaticMarkup(
        <MonthChoice
          state={cardState(result, choice)}
          choice={choice}
          onChoose={() => {}}
          idPrefix="m"
        />
      )
    );

  it('one bill there: its amount, then the two choices, none chosen, and what to do', () => {
    expect(render({ existingAmounts: [120] })).toEqual([
      `${OCCUPIED_LINE} 120,00 €`,
      ADD,
      REPLACE,
      CHOOSE
    ]);
    const html = renderToStaticMarkup(
      <MonthChoice
        state={cardState({ existingAmounts: [120] })}
        onChoose={() => {}}
        idPrefix="m"
      />
    );
    expect(html).not.toMatch(/checked/);
  });

  it('chosen: the sentence that asks is gone', () => {
    expect(render({ existingAmounts: [120] }, 'add')).not.toContain(CHOOSE);
  });

  it('two bills there: every amount, and «add» alone', () => {
    expect(render({ existingAmounts: [120, 60] })).toEqual([
      `${OCCUPIED_LINE} 120,00 €, 60,00 €`,
      ADD,
      CHOOSE_ADD
    ]);
  });

  it('a copy: the copy sentence alone', () => {
    expect(render({ existingAmounts: [120], copy: true })).toEqual([COPY]);
  });

  it('an empty month: nothing', () => {
    expect(render({})).toEqual([]);
  });
});

// ─────────────────────────────────────────── what the result cards say of each tenant
const building = {
  _id: 'b1',
  name: 'TB-ΟΔΟΣ ΓΑΜΑ 7',
  units: [
    { propertyId: 'p1', name: 'TB-Δ1' },
    { propertyId: 'p2', name: 'TB-Δ2' }
  ]
};
const share = (unit, extra) => ({
  propertyId: unit,
  tenantId: `t-${unit}`,
  tenantName: unit === 'p1' ? 'ΔΟΚΙΜΗ ΑΛΦΑ' : 'ΔΟΚΙΜΗ ΒΗΤΑ',
  expenseId: 'e1',
  term: DEC,
  status: 'billed',
  billedTerm: DEC,
  ...extra
});
// A then B (120 + 60) of one month: Α's December was paid with A's share (48) on it, so
// his rent holds 48 of his 72; Β's month was open and holds his 63.
const closedA = share('p1', { amount: 72, billedAmount: 48 });
const openB = share('p2', { amount: 63, billedAmount: 63 });

describe('what each tenant’s rent holds', () => {
  it('the held amount is shown, the difference is listed apart', () => {
    const { list, notCharged } = heldShares([closedA, openB]);
    expect(list.map((o) => [o.propertyId, o.amount])).toEqual([
      ['p1', 48],
      ['p2', 63]
    ]);
    expect(notCharged).toEqual([
      { propertyId: 'p1', tenantId: 't-p1', tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ', amount: 24 }
    ]);
  });

  it('a share on no rent is as it was (the list says «not charged» of all of it)', () => {
    const none = share('p1', {
      amount: 72,
      status: 'notCharged',
      billedTerm: null,
      billedAmount: null,
      reason: 'leaseEnded'
    });
    expect(heldShares([none])).toEqual({ list: [none], notCharged: [] });
  });

  it('the month’s total only when the month holds more than one bill', () => {
    expect(monthTotalOf({ monthSum: 180, monthBills: 2, monthStored: 2 })).toEqual({
      amount: 180,
      count: 2,
      charged: 2,
      all: true
    });
    expect(monthTotalOf({ monthSum: 120, monthBills: 1 })).toBeNull();
    expect(monthTotalOf({})).toBeNull();
  });

  const bill = (extra = {}) => ({
    uid: '0:TB-B.pdf',
    filename: 'TB-B.pdf',
    provider: 'deh',
    term: DEC,
    amount: 60,
    buildingId: 'b1',
    expenseName: 'TB-Ρεύμα κοινόχρηστων',
    chargeRequested: true,
    chargeError: null,
    chargeOutcome: [closedA, openB],
    monthSum: 180,
    monthBills: 2,
    ...extra
  });

  it('the upload window: what the rents hold, what was not charged, the month’s total', () => {
    const said = lines(
      renderToStaticMarkup(<ImportedBillCard bill={bill()} building={building} />)
    );
    expect(said.slice(4)).toEqual([
      'Χρέωση ενοικιαστών',
      'TB-Δ1 · ΔΟΚΙΜΗ ΑΛΦΑ',
      '48,00 €',
      '✓ στο ενοίκιο Δεκεμβρίου 2026',
      'TB-Δ2 · ΔΟΚΙΜΗ ΒΗΤΑ',
      '63,00 €',
      '✓ στο ενοίκιο Δεκεμβρίου 2026',
      'TB-Δ1 · ΔΟΚΙΜΗ ΑΛΦΑ — Δεν χρεώθηκαν 24,00 €: ο μήνας είχε ήδη κλείσει για τον ενοικιαστή.',
      'Σύνολο μήνα για τη δαπάνη: 180,00 € (2 λογαριασμοί).'
    ]);
    // never the share as charged
    expect(said).not.toContain('72,00 €');
  });

  it('a month with ONE bill: nothing more than before', () => {
    const own = share('p1', { amount: 48, billedAmount: 48 });
    const said = lines(
      renderToStaticMarkup(
        <ImportedBillCard
          bill={bill({ chargeOutcome: [own], monthSum: 120, monthBills: 1 })}
          building={building}
        />
      )
    );
    expect(said.slice(4)).toEqual([
      'Χρέωση ενοικιαστών',
      'TB-Δ1 · ΔΟΚΙΜΗ ΑΛΦΑ',
      '48,00 €',
      '✓ στο ενοίκιο Δεκεμβρίου 2026'
    ]);
  });

  const entry = (extra = {}) => ({
    id: 'i1',
    provider: 'deh',
    building,
    chargeError: null,
    chargeOutcome: [closedA, openB],
    monthSum: 180,
    monthBills: 2,
    ...extra
  });
  const bellCard = (e) =>
    lines(renderToStaticMarkup(<ConfirmedBillCard entry={e} onOk={() => {}} />));

  it('the bell: the same truth, the same lines', () => {
    expect(bellCard(entry())).toEqual([
      'ΔΕΗ',
      'Telegram',
      '✓ Καταχωρήθηκε',
      'TB-Δ1 · ΔΟΚΙΜΗ ΑΛΦΑ',
      '48,00 €',
      '✓ Δεκέμβριος 2026',
      'TB-Δ2 · ΔΟΚΙΜΗ ΒΗΤΑ',
      '63,00 €',
      '✓ Δεκέμβριος 2026',
      'TB-Δ1 · ΔΟΚΙΜΗ ΑΛΦΑ — Δεν χρεώθηκαν 24,00 €: ο μήνας είχε ήδη κλείσει για τον ενοικιαστή.',
      'Σύνολο μήνα για τη δαπάνη: 180,00 € (2 λογαριασμοί).',
      'Εντάξει'
    ]);
  });

  it('the bell, a copy: it says so, and nothing about charges', () => {
    expect(bellCard(entry({ copy: true, chargeOutcome: [], monthSum: undefined }))).toEqual([
      'ΔΕΗ',
      'Telegram',
      // BOTCARD D: a copy recorded nothing — «Ήδη καταχωρημένος», not «✓ Καταχωρήθηκε»
      'Ήδη καταχωρημένος',
      COPY,
      'Εντάξει'
    ]);
  });

  it('the bell, a month with one bill: no total line', () => {
    expect(bellCard(entry({ monthBills: 1, monthSum: 120 })).join('\n')).not.toContain(
      'Σύνολο μήνα'
    );
  });
});

// ──────────────────────────────────────────────────────────────── the building page
describe('the building page shows every bill of an expense and month', () => {
  const bills = [
    { _id: 'x2', expenseId: 'e1', term: DEC, totalAmount: 60, status: 'pending', createdDate: '2026-12-21', pdfUrl: 'k/b.pdf' },
    { _id: 'x1', expenseId: 'e1', term: DEC, totalAmount: 120, status: 'paid', createdDate: '2026-12-06', pdfUrl: 'k/a.pdf', receipts: [{ amount: 120, proofUrl: 'k/r.pdf' }] },
    { _id: 'x3', expenseId: 'e1', term: 2026110100, totalAmount: 90, status: 'pending' },
    { _id: 'x4', expenseId: 'e2', term: DEC, totalAmount: 30, status: 'partial' }
  ];

  it('all of them, oldest first', () => {
    expect(billsOfMonth(bills, 'e1', String(DEC)).map((b) => b._id)).toEqual(['x1', 'x2']);
  });

  it('each with its amount, its paid state and its file', () => {
    const t = (k) => require('../../locales/el/common.json')[k] || k; // eslint-disable-line global-require
    const said = lines(
      renderToStaticMarkup(
        <ExpenseBills bills={billsOfMonth(bills, 'e1', DEC)} onOpen={() => {}} t={t} />
      )
    );
    expect(said).toEqual([
      '120,00 €',
      '·',
      'Εξοφλημένο',
      'PDF',
      'Απόδειξη',
      '60,00 €',
      '·',
      'Απλήρωτο',
      'PDF'
    ]);
  });

  it('one bill: listed as two are (BILLUNDO G), its amount, its paid state and its file', () => {
    const t = (k) => require('../../locales/el/common.json')[k] || k; // eslint-disable-line global-require
    expect(
      lines(
        renderToStaticMarkup(<ExpenseBills bills={[bills[0]]} onOpen={() => {}} t={t} />)
      )
    ).toEqual(['60,00 €', '·', 'Απλήρωτο', 'PDF']);
  });

  it('the paid state in the words the app already has', () => {
    expect([paidStateKey({ status: 'paid' }), paidStateKey({ status: 'partial' }), paidStateKey({})]).toEqual([
      'Charge settled',
      'Partially paid',
      'Unpaid'
    ]);
  });
});

// ──────────────────────────────────────────────────────────────────────── the bell card
describe('the bell card of a bill whose month is occupied', () => {
  const card = (extra) => {
    const item = {
      _id: 'a00000000000000000000001',
      kind: 'bill',
      status: 'pending',
      createdDate: new Date('2026-12-21T09:00:00Z'),
      parsed: { provider: 'deh', totalAmount: 60, proposedTerm: DEC },
      suggestedMatch: {
        buildingId: 'b1',
        buildingName: 'TB-ΟΔΟΣ ΓΑΜΑ 7',
        expenseId: 'e1',
        expenseName: 'TB-Ρεύμα κοινόχρηστων'
      },
      ...extra
    };
    return renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <InboxCard item={item} buildings={[building]} onGone={() => {}} onConfirmed={() => {}} />
      </QueryClientProvider>
    );
  };
  const recordButton = (html) =>
    /<button[^>]*>(?:(?!<\/button>).)*Καταχώρηση(?:(?!<\/button>).)*<\/button>/.exec(html)[0];

  it('another bill there: the line and the choice before «Καταχώρηση», which waits for it', () => {
    const html = card({ existingAmounts: [120] });
    const said = lines(html);
    expect(said).toEqual(expect.arrayContaining([`${OCCUPIED_LINE} 120,00 €`, ADD, REPLACE, CHOOSE]));
    expect(said.indexOf(ADD)).toBeLessThan(said.lastIndexOf('Καταχώρηση'));
    expect(recordButton(html)).toMatch(/\sdisabled=""/);
  });

  it('a copy: the copy sentence, and «Καταχώρηση» closes it', () => {
    const html = card({ existingAmounts: [120], copy: true });
    expect(lines(html)).toContain(COPY);
    expect(recordButton(html)).not.toMatch(/\sdisabled=""/);
  });

  it('an empty month: as before', () => {
    const html = card({});
    expect(lines(html).join('\n')).not.toContain('Υπάρχει ήδη');
    expect(recordButton(html)).not.toMatch(/\sdisabled=""/);
  });
});

// ═════════════════════════════════════════════ after the review (FIX-1, 23/12/2026)
describe('T5 — two bills of one supply and month uploaded together', () => {
  const at = () => ({ buildingId: 'b1', expenseId: 'e1' });
  const card = (uid, total, key) => ({
    _uid: uid,
    success: true,
    identityKey: key,
    parsed: { totalAmount: total, proposedTerm: DEC }
  });
  const A = card('0:A.pdf', 120, 'kA');
  const B = card('1:B.pdf', 60, 'kB');

  it('the later card knows the earlier one; the first card knows nothing', () => {
    const earlier = earlierInBatch([A, B], at);
    expect(earlier.get(A._uid)).toBeUndefined();
    expect(earlier.get(B._uid)).toEqual({ amounts: [120], copy: false });
  });

  it('a copy of an earlier card of the import is a copy', () => {
    const again = card('1:A2.pdf', 120, 'kA');
    expect(earlierInBatch([A, again], at).get(again._uid)).toEqual({ amounts: [120], copy: true });
  });

  it('another expense or month: nothing', () => {
    const other = { ...B, parsed: { ...B.parsed, proposedTerm: 2026110100 } };
    expect(earlierInBatch([A, other], at).size).toBe(0);
    expect(earlierInBatch([A, B], (r) => (r === A ? at() : { buildingId: 'b1', expenseId: 'e2' })).size).toBe(0);
  });

  it('the later card: the line, «Προσθήκη» alone, not chosen — not confirmable until it is; then it sends add', () => {
    const earlier = earlierInBatch([A, B], at).get(B._uid);
    const state = cardState(B, undefined, { earlier });
    expect(state).toMatchObject({ confirmable: false, needsChoice: true, choices: ['add'] });
    expect(cardState(B, 'add', { earlier })).toMatchObject({ confirmable: true, onOccupied: 'add' });
    expect(cardState(B, 'replace', { earlier }).confirmable).toBe(false);
    expect(
      lines(renderToStaticMarkup(<MonthChoice state={state} onChoose={() => {}} idPrefix="m" />))
    ).toEqual([IN_IMPORT('120,00 €'), ADD, CHOOSE_ADD]);
  });

  it('the month also holds a stored bill: both lines, «Προσθήκη» only for the later card', () => {
    const earlier = { amounts: [120], copy: false };
    const state = cardState({ ...B, existingAmounts: [30] }, undefined, { earlier });
    expect(state.choices).toEqual(['add']);
    expect(
      lines(renderToStaticMarkup(<MonthChoice state={state} onChoose={() => {}} idPrefix="m" />))
    ).toEqual([`${OCCUPIED_LINE} 30,00 €`, IN_IMPORT('120,00 €'), ADD, CHOOSE_ADD]);
  });
});

describe('T4 — the result says what stands at the end', () => {
  const row = (extra) => ({
    buildingId: 'b1',
    expenseId: 'e1',
    term: DEC,
    chargeRequested: true,
    chargeError: null,
    ...extra
  });

  it('cards of one expense and month all show the state after the last of them', () => {
    const first = row({ amount: 60, chargeOutcome: ['after-first'], monthSum: 180, monthBills: 2, monthStored: 2 });
    const last = row({ amount: 33.33, chargeOutcome: ['after-last'], monthSum: 213.33, monthBills: 3, monthStored: 3 });
    const other = row({ expenseId: 'e2', chargeOutcome: ['other'], monthSum: 10, monthBills: 1, monthStored: 1 });
    expect(atTheEnd([first, last, other]).map((b) => [b.chargeOutcome[0], b.monthSum, b.monthBills])).toEqual([
      ['after-last', 213.33, 3],
      ['after-last', 213.33, 3],
      ['other', 10, 1]
    ]);
  });

  it('the total line whenever more than one bill is STORED; not all charged → the other sentence', () => {
    expect(monthTotalOf({ monthSum: 60, monthBills: 1, monthStored: 2 })).toEqual({
      amount: 60,
      count: 2,
      charged: 1,
      all: false
    });
    const said = lines(
      renderToStaticMarkup(
        <ImportedBillCard
          bill={{
            filename: 'TB-B.pdf',
            provider: 'deh',
            term: DEC,
            amount: 60,
            buildingId: 'b1',
            expenseName: 'TB-Ρεύμα κοινόχρηστων',
            chargeRequested: true,
            chargeError: null,
            chargeOutcome: [openB],
            monthSum: 60,
            monthBills: 1,
            monthStored: 2
          }}
          building={building}
        />
      )
    );
    expect(said.at(-1)).toBe(
      'Σύνολο μήνα για τη δαπάνη: 60,00 € (λογαριασμοί που χρεώθηκαν: 1 από 2).'
    );
  });
});

describe('T6 — the bell card after a refusal «occupied»', () => {
  const item = { _id: 'i', parsed: { totalAmount: 60 }, existingAmounts: [120] };
  const match = { buildingId: 'b1', expenseId: 'e1' };

  it('the refusal’s amounts for the building and expense the landlord picked: the line and the choice', () => {
    const month = bellMonthOf({ _id: 'i' }, { match: null, buildingId: 'b1', expenseId: 'e9' }, {
      buildingId: 'b1',
      expenseId: 'e9',
      amounts: [120]
    });
    expect(cardState(month, undefined, { lane: 'bell' })).toMatchObject({
      confirmable: false,
      needsChoice: true,
      choices: ['add', 'replace']
    });
    expect(cardState(month, 'add', { lane: 'bell' }).onOccupied).toBe('add');
  });

  it('the suggestion’s amounts only while the suggestion is chosen', () => {
    expect(bellMonthOf(item, { match, buildingId: 'b1', expenseId: 'e1' }, null).existingAmounts).toEqual([120]);
    expect(bellMonthOf(item, { match, buildingId: 'b1', expenseId: 'e2' }, null).existingAmounts).toBeUndefined();
  });
});

describe('T7 — two receipt candidates that read the same show their periods', () => {
  const bill = (id, start, end) => ({
    kind: 'bill',
    billId: id,
    buildingName: 'TB-ΟΔΟΣ ΓΑΜΑ 7',
    expenseName: 'TB-Ρεύμα κοινόχρηστων',
    totalAmount: 60,
    periodStart: start,
    periodEnd: end
  });
  const one = bill('x1', '2026-10-05T00:00:00Z', '2026-11-04T00:00:00Z');
  const two = bill('x2', '2026-11-04T00:00:00Z', '2026-12-03T00:00:00Z');

  it('alike: each says its period', () => {
    expect(readsTheSame(one, [one, two])).toBe(true);
    expect(periodText(one.periodStart, one.periodEnd)).toBe('05/10/2026 – 04/11/2026');
  });

  it('not alike (another amount, a repair): nothing more', () => {
    expect(readsTheSame(one, [one, { ...two, totalAmount: 61 }])).toBe(false);
    expect(readsTheSame({ ...one, kind: 'repair' }, [one, two])).toBe(false);
  });
});

// ═════════════════════════════════════ after the second review (FIX-2, 23/12/2026)
describe('U1/U5 — the result cards say what stands, charged or not', () => {
  const bill = (extra) => ({
    filename: 'TB-B.pdf',
    provider: 'deh',
    term: DEC,
    amount: 60,
    buildingId: 'b1',
    expenseName: 'TB-Ρεύμα κοινόχρηστων',
    chargeError: null,
    ...extra
  });
  const said = (b) =>
    lines(renderToStaticMarkup(<ImportedBillCard bill={b} building={building} />));
  const LINE = 'Σύνολο μήνα για τη δαπάνη: 120,00 € (λογαριασμοί που χρεώθηκαν: 1 από 2).';

  it('120 on, 60 off with «Προσθήκη»: BOTH cards show the month’s line', () => {
    const finished = atTheEnd([
      bill({ amount: 120, chargeRequested: true, chargeOutcome: [openB], monthSum: 120, monthBills: 1, monthStored: 1, expenseId: 'e1' }),
      bill({ amount: 60, chargeRequested: false, chargeOutcome: [], monthSum: 120, monthBills: 1, monthStored: 2, expenseId: 'e1' })
    ]);
    expect(said(finished[0]).at(-1)).toBe(LINE);
    expect(said(finished[1]).at(-1)).toBe(LINE);
  });

  it('a charged card with no tenant share still shows the line', () => {
    expect(
      said(bill({ chargeRequested: true, chargeOutcome: [], monthSum: 120, monthBills: 1, monthStored: 2 })).at(-1)
    ).toBe(LINE);
  });

  it('charged, and the statement answered its own error after saving: the error as the api wrote it, then the shares', () => {
    const text = 'Τα ποσά του μήνα αποθηκεύτηκαν, αλλά το ενοίκιο 1 μονάδας δεν ενημερώθηκε. Αποθηκεύστε ξανά για να ενημερωθεί.';
    const out = said(
      bill({ chargeRequested: true, charged: true, chargeOutcome: [], statementError: text, statementErrorEl: true })
    );
    expect(out).toContain(`⚠ ${text}`);
    expect(out).not.toContain('⚠ δεν χρεώθηκε');
    // an unmarked text is not printed
    expect(
      said(bill({ chargeRequested: true, charged: true, chargeOutcome: [], statementError: 'boom' })).join('\n')
    ).not.toContain('boom');
  });
});

describe('U6 — candidates alike in amount AND period show their issue days', () => {
  const bill = (id, issue) => ({
    kind: 'bill',
    billId: id,
    buildingName: 'TB-ΟΔΟΣ ΓΑΜΑ 7',
    expenseName: 'TB-Ρεύμα κοινόχρηστων',
    totalAmount: 60,
    periodStart: '2026-11-04T00:00:00Z',
    periodEnd: '2026-12-03T00:00:00Z',
    issueDate: issue
  });
  const one = bill('x1', '2026-12-05T00:00:00Z');
  const two = bill('x2', '2026-12-20T00:00:00Z');

  it('the same period: the issue day is shown', () => {
    expect(readsTheSameWithPeriod(one, [one, two])).toBe(true);
  });

  it('another period: the period is enough', () => {
    const other = { ...two, periodStart: '2026-10-05T00:00:00Z', periodEnd: '2026-11-04T00:00:00Z' };
    expect(readsTheSameWithPeriod(one, [one, other])).toBe(false);
  });
});

// ═════════════════════════════════════ after the third review (FIX-3, 23/12/2026)
describe('V3 — the copy card of a bill recorded without a charge', () => {
  const UNCHARGED = 'Ο λογαριασμός έχει καταχωρηθεί χωρίς χρέωση ενοικιαστών.';
  const r = { existingAmounts: [120], copy: true, copyUncharged: true };

  it('says so under the copy line', () => {
    expect(
      lines(
        renderToStaticMarkup(
          <MonthChoice state={cardState(r)} onChoose={() => {}} idPrefix="m" />
        )
      )
    ).toEqual([COPY, UNCHARGED]);
  });

  it('can be confirmed only with the charge switch on (window and bell)', () => {
    expect(cardState(r, undefined, { charge: false }).confirmable).toBe(false);
    expect(cardState(r, undefined, { charge: true }).confirmable).toBe(true);
    expect(cardState(r, undefined, { lane: 'bell', charge: false }).confirmable).toBe(false);
    expect(cardState(r, undefined, { lane: 'bell', charge: true }).confirmable).toBe(true);
  });

  it('a copy of a charged bill: as before (never in the window; the bell closes it)', () => {
    const charged = { existingAmounts: [120], copy: true };
    expect(cardState(charged, undefined, { charge: true }).confirmable).toBe(false);
    expect(cardState(charged, undefined, { lane: 'bell' }).confirmable).toBe(true);
    expect(
      lines(
        renderToStaticMarkup(
          <MonthChoice state={cardState(charged)} onChoose={() => {}} idPrefix="m" />
        )
      )
    ).toEqual([COPY]);
  });
});

// ═════════════════════════════════════ after the fourth review (FIX-4, 23/12/2026)
describe('W2 — a stored bill charged later keeps its file', () => {
  it('the newly chosen file is sent only for a bill this confirm stored', () => {
    expect(sendsSource({ _id: 'x1' })).toBe(true);
    expect(sendsSource({ _id: 'x1', chargedStored: true, charged: true })).toBe(false);
    expect(sendsSource({ saveFailed: true })).toBe(false);
    expect(sendsSource(null)).toBe(false);
  });
});

// ═════════════════════════════════════ after the fifth review (FIX-5, 23/12/2026)
describe('FIX-5 — no file for a bill that existed before the request', () => {
  it('a failed charge later (existed, chargeError): no file; an ordinary stored bill: its file; refused: none', () => {
    expect(sendsSource({ _id: 'x1', existed: true, chargeError: 'write refused' })).toBe(false);
    expect(sendsSource({ _id: 'x2' })).toBe(true);
    expect(sendsSource({ saveFailed: true, status: 409 })).toBe(false);
  });
});

// ═══════════════════════════ BILLCOPY (25/12/2026): one bill in two forms, ONE upload
describe('BILLCOPY — the same document in another form, the server’s rule', () => {
  const key = (code = '', over = {}) =>
    [
      over.supply ?? '999900047',
      over.issue ?? '2026-12-04',
      '2026-09-02',
      '2026-11-30',
      over.cents ?? '30000',
      code
    ].join('|');
  const DOC_A = '202699900001000203';
  const DOC_B = '202699900001000304';
  const PAY_A = '2026999000010002' + '000030000' + '20261228' + '99900001';
  const PAY_B = '2026999000010003' + '000030000' + '20261228' + '99900001';
  const KINDS = {
    rf: ['RF18999000000000000001', 'RF18999000000000000002'],
    dehAmount: ['0000003007', '0000003009'],
    eydapDocument: [DOC_A, DOC_B],
    eydapPayment: [PAY_A, PAY_B],
    other: ['ΑΒ-1', 'ΑΒ-2']
  };

  it('equal keys; no key never; an absent code says nothing', () => {
    expect(sameBillDocument(key(), key())).toBe(true);
    expect(sameBillDocument('', '')).toBe(false);
    expect(sameBillDocument(undefined, key())).toBe(false);
    for (const [a] of Object.values(KINDS)) {
      expect(sameBillDocument(key(a), key())).toBe(true);
      expect(sameBillDocument(key(), key(a))).toBe(true);
    }
  });

  it('one kind: equal the same, differing another bill', () => {
    for (const [name, [a, b]] of Object.entries(KINDS)) {
      expect([name, sameBillDocument(key(a), key(b))]).toEqual([name, false]);
      expect([name, sameBillDocument(key(a), key(a))]).toEqual([name, true]);
    }
  });

  it('two kinds say nothing, but ΕΥΔΑΠ’s two are compared by their first 16 digits', () => {
    const names = Object.keys(KINDS);
    const eydap = ['eydapDocument', 'eydapPayment'];
    for (const x of names) {
      for (const y of names) {
        if (x === y || (eydap.includes(x) && eydap.includes(y))) continue;
        expect([x, y, sameBillDocument(key(KINDS[x][0]), key(KINDS[y][1]))]).toEqual([x, y, true]);
      }
    }
    expect(sameBillDocument(key(PAY_A), key(DOC_A))).toBe(true);
    expect(sameBillDocument(key(DOC_B), key(PAY_B))).toBe(true);
    expect(sameBillDocument(key(PAY_A), key(DOC_B))).toBe(false);
    expect(sameBillDocument(key(DOC_A), key(PAY_B))).toBe(false);
  });

  it('the rest of the key must be equal; a text of another shape only equals itself', () => {
    expect(sameBillDocument(key(DOC_A), key(PAY_A, { cents: '30001' }))).toBe(false);
    expect(sameBillDocument(key(), key('', { issue: '' }))).toBe(false);
    expect(sameBillDocument(key(), key('', { supply: '999900048' }))).toBe(false);
    expect(sameBillDocument('kA', 'kA')).toBe(true);
    expect(sameBillDocument('kA', key())).toBe(false);
  });

  const at = () => ({ buildingId: 'b1', expenseId: 'e1' });
  const card = (uid, k) => ({
    _uid: uid,
    success: true,
    identityKey: k,
    parsed: { totalAmount: 300, proposedTerm: DEC }
  });

  it('a bill’s PDF and its photo in ONE upload: the second card is the copy, no «Προσθήκη»', () => {
    for (const [first, second] of [
      [key(DOC_A), key(PAY_A)],
      [key(PAY_A), key(DOC_A)],
      [key('RF18999000000000000001'), key()],
      [key(), key('RF18999000000000000001')]
    ]) {
      const A = card('0:A.pdf', first);
      const again = card('1:A.jpg', second);
      const earlier = earlierInBatch([A, again], at).get(again._uid);
      expect(earlier).toEqual({ amounts: [300], copy: true });
      expect(cardState(again, undefined, { earlier })).toMatchObject({ choices: [], confirmable: false });
    }
  });

  it('two documents (two ΕΥΔΑΠ numbers, each form): not a copy, «Προσθήκη» offered', () => {
    for (const [first, second] of [
      [key(DOC_A), key(PAY_B)],
      [key(PAY_A), key(DOC_B)]
    ]) {
      const B = card('1:B', second);
      const earlier = earlierInBatch([card('0:A', first), B], at).get(B._uid);
      expect(earlier.copy).toBe(false);
      expect(cardState(B, undefined, { earlier }).choices).toEqual(['add']);
    }
  });

  it('two earlier cards that match and neither exactly: not a copy; the exact one: a copy', () => {
    const r1 = card('0:R1', key('RF18999000000000000001'));
    const r2 = card('1:R2', key('RF18999000000000000002'));
    const photo = card('2:P', key());
    expect(earlierInBatch([r1, r2, photo], at).get(photo._uid).copy).toBe(false);
    const exact = card('2:E', key('RF18999000000000000002'));
    // (it and the code-less card both match it; the exact one decides)
    expect(earlierInBatch([r2, card('1:N', key()), exact], at).get(exact._uid).copy).toBe(true);
  });
});
