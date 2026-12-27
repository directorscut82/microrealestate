/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import BillReadFields from '../components/buildings/BillReadFields';
import { InboxCard } from '../components/InboxBell';
import React from 'react';

// CARD (27/12/2026), the bell: the card of a bill the bot could not read says the TRUE reason,
// by the code the scanner stored — its title (C1 an unsupported provider, C2 a reading cut by a
// restart) and its sentence (C1 the provider named, C3 a PDF of another provider, C4 a photo
// with no text); a row stored before the code, or with a code this screen does not know, renders
// as today; the partly read card shows «—» for a part not read (C5). In Greek, through the real
// el strings, the owner's words compared letter for letter. Synthetic data only.

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => {
    // eslint-disable-next-line global-require
    const strings = require('../../locales/el/common.json');
    return {
      lang: 'el',
      t: (key, values = {}) =>
        (strings[key] || key).replace(/\{\{(\w+)\}\}/g, (m, name) => values[name] ?? m)
    };
  }
}));
jest.mock('next/router', () => ({
  __esModule: true,
  useRouter: () => ({ query: { organization: 'tb-org' }, push() {} })
}));
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  setOrganizationId: () => {}
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) =>
    value === undefined || value === null || Number.isNaN(value)
      ? '—'
      : `${Number(value).toFixed(2).replace('.', ',')} €`
}));

// THE OWNER'S WORDS (26/12/2026, W3)
const W = {
  c1Title: 'Μη υποστηριζόμενος πάροχος',
  c1Card: 'Ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.',
  c2Title: 'Η ανάγνωση διακόπηκε',
  c3Card: 'Δεν είναι λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA, τους οποίους διαβάζει η εφαρμογή. Αν είναι λογαριασμός άλλου παρόχου, καταχωρήστε τον χειροκίνητα στη δαπάνη.',
  c4Card: 'Δεν διαβάστηκε κανένα κείμενο στη φωτογραφία. Στείλτε τον λογαριασμό ως αρχείο PDF ή μια καθαρότερη φωτογραφία.'
};
const TODAY = {
  title: 'Μη αναγνώσιμο',
  notSupported: 'Ο πάροχος δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.',
  notRecognised: 'Δεν αναγνωρίστηκε ως λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA. Αν είναι λογαριασμός, στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία.',
  interrupted: 'Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας). Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.',
  failed: 'Η ανάλυση απέτυχε απρόσμενα. Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.',
  // the box of a refusal, as it was, and a sentence of one long word broken (BELL390)
  box: 'text-sm rounded-md bg-destructive/5 border border-destructive/30 p-2.5 text-destructive break-words',
  titleClass: 'text-sm font-medium text-muted-foreground'
};

let host;
let root;
let consoleError;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  // no error on the page, whatever the row holds
  expect(consoleError).not.toHaveBeenCalled();
  consoleError.mockRestore();
});
const render = (element) => act(() => root.render(element));
const textOf = (sel) => [...host.querySelectorAll(sel)].map((n) => n.textContent.trim());
const card = (item) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InboxCard item={item} buildings={[]} onGone={() => {}} onConfirmed={() => {}} />
    </QueryClientProvider>
  );
const refused = (extra = {}) => ({
  _id: 'a00000000000000000000009',
  kind: 'bill',
  status: 'pending',
  createdDate: new Date('2026-12-20T09:00:00Z'),
  parseError: 'Δεν αναγνωρίστηκε ο πάροχος',
  parsed: {},
  sourceFileName: 'TB-file.pdf',
  ...extra
});
/** What the card says: its title, its sentence, its buttons, the box's and the title's look. */
const said = (item) => {
  card(item);
  const box = host.querySelector('[data-cy="inboxRefusal"]');
  const title = host.querySelector('[data-cy="inboxRefusalTitle"]');
  return {
    title: title?.textContent.trim(),
    sentence: box?.textContent.trim(),
    buttons: [...host.querySelectorAll('button')].map((b) => b.textContent.trim()),
    box: box?.className,
    titleClass: title?.className
  };
};

describe('the title and the sentence of a refused bill, by its stored code', () => {
  it.each([
    ['notSupported, ΕΠΑ kept (C1)', { readReason: 'notSupported', parseError: 'Ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα', parsed: { provider: 'epa' } }, W.c1Title, W.c1Card],
    ['notSupported, no provider kept (C1, the name not known)', { readReason: 'notSupported', parseError: 'Μη υποστηριζόμενος πάροχος' }, W.c1Title, TODAY.notSupported],
    ['interrupted (C2): today\'s sentence', { readReason: 'interrupted', parseError: TODAY.interrupted }, W.c2Title, TODAY.interrupted],
    ['otherProvider (C3)', { readReason: 'otherProvider' }, TODAY.title, W.c3Card],
    ['noText (C4)', { readReason: 'noText' }, TODAY.title, W.c4Card],
    ['notRecognised (C6 too)', { readReason: 'notRecognised', parseError: TODAY.failed }, TODAY.title, TODAY.notRecognised]
  ])('%s', (_, extra, title, sentence) => {
    expect(said(refused(extra))).toEqual({
      title,
      sentence,
      buttons: ['Απόρριψη'],
      box: TODAY.box,
      titleClass: TODAY.titleClass
    });
  });

  it.each([
    ['a code in no table', 'heron'],
    ['«constructor» (a name of every object)', 'constructor'],
    ['«__proto__»', '__proto__'],
    ['an empty code', ''],
    ['null', null],
    ['a number', 0],
    ['a very long code', 'x'.repeat(5000)]
  ])('C1 notSupported with a provider %s: the title, and today\'s sentence (no raw code shown)', (_, provider) => {
    const s = said(refused({ readReason: 'notSupported', parsed: { provider } }));
    expect(s.title).toBe(W.c1Title);
    expect(s.sentence).toBe(TODAY.notSupported);
  });

  it('C1 notSupported with no `parsed` at all: today\'s sentence', () => {
    const s = said(refused({ readReason: 'notSupported', parsed: undefined }));
    expect(s.title).toBe(W.c1Title);
    expect(s.sentence).toBe(TODAY.notSupported);
  });
});

describe('must-hold 5 — old rows render as today', () => {
  it.each([
    ['no code, the interrupted sentence (before this change)', { parseError: TODAY.interrupted }, TODAY.interrupted],
    ['no code, the reader\'s failure', { parseError: TODAY.failed }, TODAY.failed],
    [
      'no code, a short reason',
      { parseError: 'Δεν αναγνωρίστηκε ο πάροχος' },
      'Το αρχείο δεν διαβάστηκε: δεν αναγνωρίστηκε ο πάροχος. Στείλτε καθαρότερη λήψη στο bot ή καταχωρήστε τον λογαριασμό χειροκίνητα.'
    ],
    ['a code this screen does not know', { readReason: 'futureCode', parseError: TODAY.failed }, TODAY.failed],
    ['a code of another case («Interrupted»)', { readReason: 'Interrupted', parseError: TODAY.interrupted }, TODAY.interrupted],
    ['an empty code', { readReason: '', parseError: TODAY.failed }, TODAY.failed],
    ['a null code', { readReason: null, parseError: TODAY.failed }, TODAY.failed]
  ])('%s: «Μη αναγνώσιμο» and today\'s sentence', (_, extra, sentence) => {
    expect(said(refused(extra))).toEqual({
      title: TODAY.title,
      sentence,
      buttons: ['Απόρριψη'],
      box: TODAY.box,
      titleClass: TODAY.titleClass
    });
  });
});

describe('C5 — the partly read card: «—» for a part not read', () => {
  const rows = (parsed) => {
    render(<BillReadFields parsed={parsed} filename="photo-1.jpg" readOnlyAmount stacked />);
    const dts = [...host.querySelectorAll('dt')].map((n) => n.textContent.trim());
    const dds = [...host.querySelectorAll('dd')].map((n) => n.textContent.trim());
    return Object.fromEntries(dts.map((k, i) => [k, dds[i]]));
  };
  it.each([
    ['absent', {}],
    ['null', { billingId: null }],
    ['empty', { billingId: '' }],
    ['white space', { billingId: '   ' }]
  ])('C5 a supply number %s: «—»', (_, extra) => {
    expect(rows({ totalAmount: 120, ...extra })['Αριθμός παροχής']).toBe('—');
  });
  it('C5 a supply number read: shown as it was read', () => {
    expect(rows({ billingId: '9 99977003-016' })['Αριθμός παροχής']).toBe('9 99977003-016');
    expect(rows({ billingId: 0 })['Αριθμός παροχής']).toBe('0');
  });
  it.each([
    ['absent', {}],
    ['null', { periodStart: null, periodEnd: null }],
    ['empty', { periodStart: '', periodEnd: '' }]
  ])('C5 no period (%s): ONE «—»', (_, extra) => {
    expect(rows({ totalAmount: 120, ...extra }).Περίοδος).toBe('—');
  });
  it('C5 a period read, or half of it: as today', () => {
    expect(rows({ periodStart: '2026-10-05T00:00:00.000Z', periodEnd: '2026-11-04T00:00:00.000Z' }).Περίοδος).toBe('05/10/2026 – 04/11/2026');
    expect(rows({ periodStart: '2026-10-05T00:00:00.000Z' }).Περίοδος).toBe('05/10/2026 – —');
    expect(rows({ periodEnd: '2026-11-04T00:00:00.000Z' }).Περίοδος).toBe('— – 04/11/2026');
  });
  it('C5 on the bell\'s partly read card: «—» for the supply, «—» for the period', () => {
    card(
      refused({
        readReason: 'partial',
        parseError: 'Δεν βρέθηκε αριθμός παροχής',
        sourceFileName: 'photo-3.jpg',
        parsed: { provider: 'deh', totalAmount: 75.4, missingFields: ['billingId', 'period'], textSource: 'image-ocr' }
      })
    );
    expect(textOf('[data-cy="inboxPartialReason"]')).toEqual(['Δεν διαβάστηκαν: ο αριθμός παροχής και η περίοδος κατανάλωσης.']);
    const dds = [...host.querySelectorAll('dd')].map((n) => n.textContent.trim());
    expect(dds).toEqual(['75,40 €', '—', '—']);
  });
});
