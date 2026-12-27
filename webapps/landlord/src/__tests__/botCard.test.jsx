/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import ConfirmedBillCard from '../components/ConfirmedBillCard';
import { createRoot } from 'react-dom/client';
import BillReadFields from '../components/buildings/BillReadFields';
import { InboxCard } from '../components/InboxBell';
import React from 'react';

// BOTCARD (order of 25/12/2026, REPAIR-1), the bell: a ΔΕΗ bill the bot read in part is
// SHOWN — the part not read, what was read (read-only), its match — with «Απόρριψη» only and
// the line sending it to the building's «Εισαγωγή λογαριασμών» (R1); a card with nothing read
// says the reason the chat was told (C); the result card says when nobody was charged, a
// closed month and a copy (D); the bell's card shows the upload window's block of what was
// read with its payment code (F), the ΕΥΔΑΠ document number as what it is (R3). In Greek,
// through the real el strings; a key the file lacks shows as the bare English key.
// Synthetic data only.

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
const mockConfirm = jest.fn();
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  confirmInboxItem: (...a) => mockConfirm(...a)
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
const DEC = 2026120100;
const NOV = 2026110100;
const building = {
  _id: 'b1',
  name: 'TB-ΟΔΟΣ ΓΑΜΑ 7',
  units: [
    { propertyId: 'p1', property: { name: 'TB-Δ1' } },
    { propertyId: 'p2', property: { name: 'TB-Δ2' } }
  ],
  expenses: [{ _id: 'e1', name: 'TB-Ρεύμα κοινόχρηστων' }]
};
const MATCH = {
  buildingId: 'b1',
  buildingName: 'TB-ΟΔΟΣ ΓΑΜΑ 7',
  expenseId: 'e1',
  expenseName: 'TB-Ρεύμα κοινόχρηστων'
};
// the census photo as the scanner stores it: one period day misread
const partialItem = (parsed = {}, missing = ['period']) => ({
  _id: 'a00000000000000000000001',
  kind: 'bill',
  status: 'pending',
  createdDate: new Date('2026-12-20T09:00:00Z'),
  readReason: 'partial',
  parseError: 'Δεν βρέθηκε περίοδος κατανάλωσης',
  sourceFileName: 'photo-1001.jpg',
  parsed: {
    provider: 'deh',
    billingId: '9 99977003-016',
    billingIdNormalized: '999977003016',
    totalAmount: 120,
    issueDate: '2026-12-12T00:00:00.000Z',
    dueDate: '2027-01-08T00:00:00.000Z',
    proposedTerm: DEC,
    missingFields: missing,
    ...parsed
  },
  suggestedMatch: MATCH,
  warnings: []
});
const fullItem = (extra = {}) => ({
  _id: 'a00000000000000000000002',
  kind: 'bill',
  status: 'pending',
  createdDate: new Date('2026-12-20T09:00:00Z'),
  parsed: {
    provider: 'deh',
    billingId: '9 99977003-016',
    totalAmount: 120,
    periodStart: '2026-10-05T00:00:00.000Z',
    periodEnd: '2026-11-04T00:00:00.000Z',
    proposedTerm: DEC
  },
  suggestedMatch: MATCH,
  warnings: [],
  ...extra
});

let host;
let root;
beforeEach(() => {
  mockConfirm.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = (element) => act(() => root.render(element));
const text = () => host.textContent;
const textOf = (sel) => [...host.querySelectorAll(sel)].map((n) => n.textContent.trim());
const button = (label) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
const press = async (el) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};
const card = (item, onConfirmed = () => {}) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InboxCard item={item} buildings={[building]} onGone={() => {}} onConfirmed={onConfirmed} />
    </QueryClientProvider>
  );

describe('R1 — the partly read card: shown, not recorded here', () => {
  it('the census photo: the part not read, what was read (read-only), the match, the way to record it, «Απόρριψη» only', () => {
    card(partialItem());
    expect(host.querySelector('[data-cy="inboxPartialCard"]')).not.toBeNull();
    expect(textOf('[data-cy="inboxPartialReason"]')).toEqual(['Δεν διαβάστηκε: η περίοδος κατανάλωσης.']);
    expect(text()).toContain('120,00 €');
    expect(text()).toContain('9 99977003-016');
    expect(text()).toContain('Αντιστοιχεί: TB-ΟΔΟΣ ΓΑΜΑ 7 · TB-Ρεύμα κοινόχρηστων');
    expect(textOf('[data-cy="inboxPartialWhere"]')).toEqual([
      'Καταχωρήστε τον λογαριασμό από το κτίριο: Εισαγωγή λογαριασμών.'
    ]);
    // nothing to type, nothing to record, no charge to switch on
    expect(host.querySelectorAll('input')).toHaveLength(0);
    expect(host.querySelector('button[role="switch"]')).toBeNull();
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toEqual(['Απόρριψη']);
    expect(text()).not.toContain('Μη αναγνώσιμο');
  });

  it('the amount not read; the supply not read; two and three parts: one sentence, commas and a final «και»', () => {
    const reason = (item) => {
      card(item);
      const said = textOf('[data-cy="inboxPartialReason"]');
      render(null);
      return said;
    };
    expect(reason(partialItem({ totalAmount: undefined }, ['totalAmount']))).toEqual(['Δεν διαβάστηκε: το ποσό.']);
    expect(reason(partialItem({ billingId: undefined }, ['billingId']))).toEqual(['Δεν διαβάστηκε: ο αριθμός παροχής.']);
    expect(reason(partialItem({ totalAmount: undefined }, ['totalAmount', 'period']))).toEqual([
      'Δεν διαβάστηκαν: το ποσό και η περίοδος κατανάλωσης.'
    ]);
    expect(reason(partialItem({}, ['period', 'billingId', 'totalAmount']))).toEqual([
      'Δεν διαβάστηκαν: ο αριθμός παροχής, το ποσό και η περίοδος κατανάλωσης.'
    ]);
  });
});

describe('C — a card with nothing read: the reason the chat was told, «Απόρριψη» only', () => {
  it.each([
    ['notSupported', {}, 'Ο πάροχος δεν υποστηρίζεται ακόμα. Καταχωρήστε τον λογαριασμό χειροκίνητα στη δαπάνη.'],
    [
      'notRecognised',
      {},
      'Δεν αναγνωρίστηκε ως λογαριασμός ΔΕΗ, ΕΥΔΑΠ ή NOVA. Αν είναι λογαριασμός, στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία.'
    ],
    [
      'partialNotCompletable',
      { provider: 'eydap' },
      'Ο λογαριασμός ΕΥΔΑΠ διαβάστηκε μόνο εν μέρει. Στείλτε τον ως αρχείο PDF ή καθαρότερη φωτογραφία, ή καταχωρήστε τον χειροκίνητα στη δαπάνη.'
    ]
  ])('%s', (readReason, parsed, sentence) => {
    card({
      _id: 'i9',
      kind: 'bill',
      status: 'pending',
      createdDate: new Date('2026-12-20T09:00:00Z'),
      readReason,
      parseError: 'Ο λογαριασμός ΕΥΔΑΠ διαβάστηκε μερικώς (λείπει: totalAmount)',
      parsed,
      sourceFileName: 'TB-letter.pdf'
    });
    expect(textOf('[data-cy="inboxRefusal"]')).toEqual([sentence]);
    expect(text()).toContain(readReason === 'notSupported' ? 'Μη υποστηριζόμενος πάροχος' : 'Μη αναγνώσιμο');
    expect(text()).not.toMatch(/Στείλτε καθαρότερη λήψη|totalAmount/);
    expect([...host.querySelectorAll('button')].map((b) => b.textContent.trim())).toEqual(['Απόρριψη']);
  });
});

describe('a card read in full: as before — «Ποσό» shown, not edited', () => {
  it('no field to type in, and «Καταχώρηση» sends what it sent before', async () => {
    mockConfirm.mockResolvedValue({ _id: 'x' });
    card(fullItem());
    expect(host.querySelectorAll('input')).toHaveLength(0);
    expect(text()).toContain('120,00 €');
    await press(button('Καταχώρηση'));
    expect(mockConfirm.mock.calls[0][1]).toEqual({
      buildingId: 'b1',
      expenseId: 'e1',
      chargeThisMonth: false,
      onOccupied: undefined,
      expenseName: 'TB-Ρεύμα κοινόχρηστων'
    });
  });
});

describe('D — the result card says what happened', () => {
  const entry = (extra = {}) => ({
    id: 'i1',
    provider: 'deh',
    building,
    chargeError: null,
    chargeOutcome: [],
    term: DEC,
    ...extra
  });
  const result = (e) => render(<ConfirmedBillCard entry={e} onOk={() => {}} />);
  const share = (extra) => ({
    propertyId: 'p1',
    tenantId: 't1',
    tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    expenseId: 'e1',
    term: NOV,
    amount: 36,
    status: 'moved',
    reason: 'monthClosed',
    billedTerm: DEC,
    billedAmount: 36,
    ...extra
  });

  it('nobody charged (the switch off): the order\'s sentence', () => {
    result(entry({ chargeRequested: false }));
    expect(textOf('[data-cy="billNotCharged"]')).toEqual([
      'Ο λογαριασμός καταχωρήθηκε χωρίς χρέωση ενοικιαστών.'
    ]);
    expect(text()).toContain('✓ Καταχωρήθηκε');
  });

  it('charged: no such sentence', () => {
    result(entry({ chargeRequested: true, chargeOutcome: [share({ term: DEC, status: 'billed', reason: undefined })] }));
    expect(host.querySelector('[data-cy="billNotCharged"]')).toBeNull();
    expect(host.querySelector('[data-cy="billMonthClosed"]')).toBeNull();
  });

  it('a closed month: the upload window\'s sentence, with the bill\'s month', () => {
    result(
      entry({
        chargeRequested: true,
        term: NOV,
        chargeOutcome: [share(), share({ propertyId: 'p2', tenantId: 't2', tenantName: 'ΔΟΚΙΜΗ ΒΗΤΑ', amount: 31.5, billedAmount: 31.5 })]
      })
    );
    expect(textOf('[data-cy="billMonthClosed"]')).toEqual([
      'Ο Νοέμβριος 2026 έχει κλείσει για τους ενοικιαστές. Το μερίδιο του καθενός μπήκε στο επόμενο ανοιχτό ενοίκιό του.'
    ]);
  });

  it('a copy: «Ήδη καταχωρημένος» instead of «✓ Καταχωρήθηκε», nothing said about charging', () => {
    result(entry({ copy: true, chargeRequested: false }));
    expect(textOf('[data-cy="billAlreadyRecorded"]')).toEqual(['Ήδη καταχωρημένος']);
    expect(text()).not.toContain('Καταχωρήθηκε');
    expect(host.querySelector('[data-cy="billNotCharged"]')).toBeNull();
  });

  it('the bell hands the card the switch and the bill\'s month', async () => {
    const onConfirmed = jest.fn();
    mockConfirm.mockResolvedValue({ _id: 'x', term: NOV });
    card(fullItem(), onConfirmed);
    await press(button('Καταχώρηση'));
    expect(onConfirmed.mock.calls[0][0]).toMatchObject({ chargeRequested: false, term: NOV });
  });
});

describe('F — the bell\'s card shows what the upload window\'s card shows', () => {
  // a 1×1 PNG stands for the picture the api draws (billparser `paymentCodeOf`)
  // eslint-disable-next-line global-require
  const EL = require('../../locales/el/common.json');
  const EL_READ_FROM_PDF_TEXT = EL['Read from the PDF text'];
  const EL_IRIS_ALT = EL['IRIS payment QR code'];
  const PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const READ = {
    provider: 'deh',
    billingId: '9 99977103-016',
    totalAmount: 120,
    periodStart: '2026-10-05T00:00:00.000Z',
    periodEnd: '2026-11-04T00:00:00.000Z',
    issueDate: '2026-12-12T00:00:00.000Z',
    dueDate: '2027-01-08T00:00:00.000Z',
    rfCode: 'RF22999314159265358979301',
    textSource: 'pdf-text',
    proposedTerm: DEC
  };
  // the labels and values of the read block, in order, and its picture
  const block = () => {
    const dl = host.querySelector('dl');
    return {
      label: dl.previousElementSibling.textContent.trim(),
      // (the window's «Ποσό» is a field, the bell's a figure: the same amount)
      rows: [...dl.children].map((n) =>
        (n.querySelector('input') ? n.querySelector('input').value : n.textContent.trim()).replace(/\s?€$/, '')
      ),
      pictures: [...host.querySelectorAll('img')].map((i) => [i.getAttribute('alt'), i.getAttribute('src')]),
      captions: textOf('img + div')
    };
  };
  const windowBlock = (parsed, filename) => {
    render(<BillReadFields parsed={parsed} filename={filename} onAmountChange={() => {}} />);
    const b = block();
    render(null);
    return b;
  };

  it('a ΔΕΗ bill with an IRIS code: the same QR, the same label, the same fields in the same order', () => {
    const inWindow = windowBlock({ ...READ, irisCodeBase64: PNG, paymentCodeKind: 'qr' }, 'deh-qr.pdf');
    card(fullItem({ parsed: READ, irisCodeBase64: PNG, paymentCodeKind: 'qr', sourceFileName: 'deh-qr.pdf' }));
    const inBell = block();
    expect(inBell).toEqual(inWindow);
    expect(inBell.label).toBe(EL_READ_FROM_PDF_TEXT);
    expect(inBell.pictures).toEqual([[EL_IRIS_ALT, `data:image/png;base64,${PNG}`]]);
    expect(inBell.captions).toEqual(['Σαρώστε για πληρωμή (IRIS)']);
    expect(inBell.rows).toEqual([
      'Ποσό', '120,00',
      'Αριθμός παροχής', '9 99977103-016',
      'Περίοδος', '05/10/2026 – 04/11/2026',
      'Ημερομηνία έκδοσης', '12/12/2026',
      'Ημερομηνία λήξης', '08/01/2027',
      'Κωδικός RF', 'RF22999314159265358979301'
    ]);
  });

  it('a ΕΥΔΑΠ bill: the barcode, in its wide box, «Σαρώστε για πληρωμή»', () => {
    const parsed = { ...READ, provider: 'eydap', rfCode: undefined, textSource: 'image-ocr' };
    const inWindow = windowBlock({ ...parsed, irisCodeBase64: PNG, paymentCodeKind: 'barcode' }, 'eydap.png');
    card(fullItem({ parsed, irisCodeBase64: PNG, paymentCodeKind: 'barcode', sourceFileName: 'eydap.png' }));
    expect(block()).toEqual(inWindow);
    expect(block().captions).toEqual(['Σαρώστε για πληρωμή']);
    expect(host.querySelector('img').className).toContain('h-20 w-full');
  });

  it('R3: a ΕΥΔΑΠ PDF\'s 18-digit document number is shown as what it is, with no barcode, in both', () => {
    const parsed = { ...READ, provider: 'eydap', rfCode: undefined, paymentCode: '202600099900090905' };
    const inWindow = windowBlock(parsed, 'eydap.pdf');
    card(fullItem({ parsed, sourceFileName: 'eydap.pdf' }));
    expect(block()).toEqual(inWindow);
    expect(block().pictures).toEqual([]);
    expect(block().rows.slice(-2)).toEqual(['Αρ. παραστατικού', '202600099900090905']);
    expect(text()).not.toContain('Σαρώστε για πληρωμή');
  });

  it('no code read: no picture, as the window draws none', () => {
    card(fullItem({ parsed: { ...READ, rfCode: undefined } }));
    expect(host.querySelectorAll('img')).toHaveLength(0);
  });

  it('the bell keeps what it showed: the match line, the due day, the switch, «Απόρριψη» and «Καταχώρηση»', () => {
    card(fullItem({ parsed: READ, irisCodeBase64: PNG, paymentCodeKind: 'qr' }));
    expect(text()).toContain('Αντιστοιχεί: TB-ΟΔΟΣ ΓΑΜΑ 7 · TB-Ρεύμα κοινόχρηστων');
    expect(text()).toContain('Χρέωση ενοικιαστών για Δεκέμβριο 2026');
    expect(host.querySelector('button[role="switch"]')).not.toBeNull();
    expect(button('Απόρριψη')).toBeDefined();
    expect(button('Καταχώρηση')).toBeDefined();
  });
});
