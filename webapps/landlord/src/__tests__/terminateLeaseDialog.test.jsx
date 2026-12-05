/**
 * @jest-environment jsdom
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TerminateLeaseDialog from '../components/tenants/TerminateLeaseDialog';

global.IS_REACT_ACT_ENVIRONMENT = true;
// the dialogs (vaul, radix) ask for this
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

// «Τερματισμός μίσθωσης» as the landlord meets it: the REAL window, mounted, with its
// Greek, its form and its chain of requests. Only what is around it is replaced — the
// server (a small stand-in that keeps a ledger and records every request), the toasts,
// the dialog frame, the number format of the organisation and the month the window
// takes for «this month» (`mockNow`, so no test here depends on the clock).

// The real Greek file, read by the real `t` of next-translate (plurals and all): a key the file
// lacks shows up as the bare English key, exactly as it would on the screen.
const transCore = require('next-translate/lib/cjs/transCore').default;
const mockUntranslated = [];
const mockGreek = require('../../locales/el/common.json');
const mockT = transCore({
  config: {
    keySeparator: false,
    nsSeparator: false,
    defaultNS: 'common',
    logger: ({ i18nKey }) => mockUntranslated.push(i18nKey)
  },
  allNamespaces: { common: mockGreek },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});
const mockToast = { success: jest.fn(), error: jest.fn() };
const mockServer = {
  fetchTenantRents: jest.fn(),
  payRent: jest.fn(),
  updateTenant: jest.fn()
};
let mockNow = 202611;

jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: mockT })
}));
jest.mock('sonner', () => ({
  toast: {
    success: (...a) => mockToast.success(...a),
    error: (...a) => mockToast.error(...a)
  }
}));
jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => (value, _style, digits) =>
    require('../utils/numberformat').formatNumber('el', 'EUR', value, digits)
}));
jest.mock('../utils/fetch', () => ({ apiFetcher: () => ({}) }));
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  fetchTenantRents: (...a) => mockServer.fetchTenantRents(...a),
  payRent: (...a) => mockServer.payRent(...a),
  updateTenant: (...a) => mockServer.updateTenant(...a)
}));
jest.mock('../utils/leaseArrears', () => ({
  ...jest.requireActual('../utils/leaseArrears'),
  currentYearMonth: () => mockNow
}));
jest.mock('../components/ResponsiveDialog', () => ({
  __esModule: true,
  default: ({ open, renderHeader, renderContent, renderFooter }) =>
    open
      ? require('react').createElement(
          'div',
          { role: 'dialog' },
          renderHeader(),
          renderContent(),
          renderFooter()
        )
      : null
}));

// The wording the owner approved (order T1a, character for character).
const REFUSAL_SENTENCE =
  'Το ποσό επιστροφής εγγύησης ({{refund}}) δεν μπορεί να ξεπερνά την εγγύηση ({{deposit}}).';
const CREDIT_SENTENCE =
  'Ο ενοικιαστής έχει πιστωτικό υπόλοιπο {{amount}}. Λάβετέ το υπόψη στην επιστροφή της εγγύησης.';
const REFUSAL_KEY =
  'The deposit refund ({{refund}}) cannot exceed the deposit ({{deposit}}).';
const CREDIT_KEY =
  'The tenant has a credit of {{amount}}. Take it into account when refunding the deposit.';

const round2 = (n) => Math.round(n * 100) / 100;
const euro = (n) =>
  new Intl.NumberFormat('el', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2
  }).format(n);
const flat = (text) => text.replace(/\s+/g, ' ').trim();

const termOf = (firstYearMonth, i) => {
  const index =
    Math.floor(firstYearMonth / 100) * 12 + (firstYearMonth % 100) - 1 + i;
  return (Math.floor(index / 12) * 100 + (index % 12) + 1) * 10000 + 100;
};

// The server, as far as this window can tell: a month's rows with what each carries in,
// and every payment request it receives — there must be none: the termination request
// carries the write-off (`writeOffUnpaid`), and the server makes it.
function standIn(firstYearMonth, months) {
  const state = months.map((m, i) => ({
    term: termOf(firstYearMonth, i),
    own: m.own,
    paid: m.paid || 0,
    promo: 0
  }));
  let version = 10;
  const requests = [];
  const rows = () => {
    let carried = 0;
    return state.map((s) => {
      const total = round2(s.own - s.promo + carried);
      const row = {
        term: s.term,
        balance: carried,
        totalToPay: total,
        payment: s.paid,
        payments: s.paid ? [{ amount: s.paid }] : [],
        promo: s.promo,
        extracharge: 0,
        description: '',
        newBalance: round2(s.paid - total)
      };
      carried = round2(total - s.paid);
      return row;
    });
  };
  const setPaid = (i, amount) => {
    state[i].paid = amount;
  };
  mockServer.fetchTenantRents.mockImplementation(async () => ({
    rents: rows()
  }));
  mockServer.payRent.mockImplementation(async ({ term, payment }) => {
    requests.push({ term: Number(term), promo: payment.promo });
    state.find((s) => String(s.term) === String(term)).promo = round2(
      payment.promo
    );
    version += 1;
    return { _tenantVersion: version };
  });
  mockServer.updateTenant.mockImplementation(async () => 'terminated');
  return { requests, rows, setPaid };
}

const unpaid = (count, own = 500) =>
  Array.from({ length: count }, () => ({ own }));

const TENANT = {
  _id: 'tenant-1',
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  guaranty: 300,
  guarantyPayback: 0,
  beginDate: '01/07/2026',
  endDate: '30/06/2027',
  __v: 10
};

const mounted = [];
afterEach(async () => {
  while (mounted.length) {
    const { root, container } = mounted.pop();
    await act(async () => root.unmount());
    container.remove();
  }
});
beforeEach(() => {
  Object.values(mockServer).forEach((fn) => fn.mockReset());
  mockToast.error.mockReset();
  mockUntranslated.length = 0;
  mockNow = 202611;
});

const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });

async function mount(tenant = TENANT, { client: given } = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const setOpen = jest.fn();
  const client =
    given ||
    new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <TerminateLeaseDialog open={true} setOpen={setOpen} tenant={tenant} />
      </QueryClientProvider>
    );
  });
  await settle();
  const entry = { root, container };
  mounted.push(entry);
  const unmount = async () => {
    mounted.splice(mounted.indexOf(entry), 1);
    await act(async () => root.unmount());
    container.remove();
  };
  return { container, setOpen, client, unmount };
}

async function type(container, selector, value) {
  const input = container.querySelector(selector);
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      'value'
    ).set.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await settle();
}
const pickDate = (container, isoDate) =>
  type(container, '#terminationDate', isoDate);
const typeRefund = (container, amount) =>
  type(container, '#guarantyPayback', String(amount));
const box = (container) => container.querySelector('input[type="checkbox"]');
const tick = async (container) => {
  await act(async () => box(container).click());
};
const press = async (container) => {
  const button = [...container.querySelectorAll('button')].find(
    (b) => b.textContent === 'Τερματισμός'
  );
  await act(async () => button.click());
  await settle();
};
const paragraphs = (container) =>
  [...container.querySelectorAll('p, div, label')]
    .filter((el) => !el.querySelector('p, div, label'))
    .map((el) => flat(el.textContent));
const lineStarting = (container, start) =>
  paragraphs(container).find((text) => text.startsWith(start));
const creditLine = (container) =>
  [...container.querySelectorAll('p')].find((p) =>
    p.textContent.includes('πιστωτικό υπόλοιπο')
  );

describe('the words the owner approved are the ones in the Greek locale', () => {
  it('both sentences, character for character, under their English keys', () => {
    expect(mockGreek[REFUSAL_KEY]).toBe(REFUSAL_SENTENCE);
    expect(mockGreek[CREDIT_KEY]).toBe(CREDIT_SENTENCE);
  });
});

describe('the lines and the offer count the months that have come', () => {
  it('a termination in the future: the first line names the months that have come, there is no second line, the offer is the same amount', async () => {
    // July 2026 … June 2027 at 500 €, nothing paid; «today» is in November.
    standIn(202607, unpaid(12));
    const { container } = await mount();
    await pickDate(container, '2027-02-15');
    expect(
      lineStarting(container, '5 μήνες μένουν ανεξόφλητοι μέχρι τον τερματισμό')
    ).toMatch(/^5 μήνες μένουν ανεξόφλητοι μέχρι τον τερματισμό — 2\.500,00 €/);
    expect(container.textContent).not.toContain('ΜΕΤΑ');
    expect(lineStarting(container, 'Διαγράψτε λογιστικά τα')).toMatch(
      /^Διαγράψτε λογιστικά τα 2\.500,00 €/
    );
    expect(mockUntranslated).toEqual([]);
  });

  it('a termination this month: no second line', async () => {
    standIn(202607, unpaid(12));
    const { container } = await mount();
    await pickDate(container, '2026-11-30');
    expect(
      lineStarting(container, '5 μήνες μένουν ανεξόφλητοι μέχρι τον τερματισμό')
    ).toBeTruthy();
    expect(container.textContent).not.toContain('ΜΕΤΑ');
  });

  it('a termination in the past: the second line counts the months after it that have come', async () => {
    standIn(202607, unpaid(12));
    const { container } = await mount();
    await pickDate(container, '2026-09-30');
    expect(
      lineStarting(container, '3 μήνες μένουν ανεξόφλητοι μέχρι τον τερματισμό')
    ).toMatch(/— 1\.500,00 €/);
    expect(
      lineStarting(container, '2 μήνες μένουν ανεξόφλητοι ΜΕΤΑ την ημερομηνία')
    ).toMatch(/— 1\.000,00 €/);
  });
});

describe('pressing «Τερματισμός»', () => {
  it('with the box ticked it sends ONE request, the termination, asking the server to write off — and no payment request, whatever the months are', async () => {
    const server = standIn(202607, unpaid(12));
    const { container, setOpen } = await mount();
    await pickDate(container, '2027-02-15');
    await tick(container);
    await press(container);

    expect(mockServer.updateTenant).toHaveBeenCalledTimes(1);
    expect(mockServer.updateTenant.mock.calls[0][0]).toMatchObject({
      _id: 'tenant-1',
      terminationDate: '15/02/2027',
      guarantyPayback: 0,
      writeOffUnpaid: true
    });
    // no payment request, ever: the window wrote nothing itself
    expect(mockServer.payRent).not.toHaveBeenCalled();
    expect(server.requests).toEqual([]);
    expect(server.rows().map((r) => r.promo)).toEqual(Array(12).fill(0));
    expect(setOpen).toHaveBeenCalledWith(false);
  });

  it('with the box not ticked the termination goes out as it always did, without the flag', async () => {
    const server = standIn(202607, unpaid(12));
    const { container } = await mount();
    await pickDate(container, '2027-02-15');
    await press(container);

    expect(mockServer.updateTenant).toHaveBeenCalledTimes(1);
    const sent = mockServer.updateTenant.mock.calls[0][0];
    expect(sent).toMatchObject({ terminationDate: '15/02/2027' });
    expect(sent).not.toHaveProperty('writeOffUnpaid');
    expect(mockServer.payRent).not.toHaveBeenCalled();
    expect(server.requests).toEqual([]);
  });

  it('a box ticked with nothing to write off sends no flag: the box is not even there', async () => {
    standIn(202607, [
      { own: 500, paid: 500 },
      { own: 500, paid: 500 },
      { own: 500, paid: 500 },
      { own: 500, paid: 500 },
      { own: 500, paid: 500 },
      ...unpaid(7)
    ]);
    const { container } = await mount();
    await pickDate(container, '2026-11-30');
    expect(box(container)).toBeNull();
    await press(container);

    expect(mockServer.updateTenant).toHaveBeenCalledTimes(1);
    expect(mockServer.updateTenant.mock.calls[0][0]).not.toHaveProperty(
      'writeOffUnpaid'
    );
  });

  it('the tick follows the tenant: ticked for one, not carried onto the next', async () => {
    standIn(202607, unpaid(12));
    const other = { ...TENANT, _id: 'tenant-2', name: 'ΔΟΚΙΜΗ ΒΗΤΑ' };
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    mounted.push({ root, container });
    await act(async () => {
      root.render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <TerminateLeaseDialog
            open={true}
            setOpen={jest.fn()}
            tenantList={[TENANT, other]}
          />
        </QueryClientProvider>
      );
    });
    await settle();

    // no tenant chosen: the form is refused, nothing is sent
    await press(container);
    expect(mockServer.updateTenant).not.toHaveBeenCalled();
    expect(mockServer.payRent).not.toHaveBeenCalled();
  });
});

describe('a refund above the deposit is refused before anything is sent', () => {
  const withDeposit = (guaranty) => ({ ...TENANT, guaranty });

  it('300 on a deposit of 100: nothing is sent, the toast says it, the window is as it was', async () => {
    const server = standIn(202607, unpaid(12));
    const { container, setOpen } = await mount(withDeposit(100));
    await pickDate(container, '2026-11-30');
    await tick(container);
    await typeRefund(container, 300);
    const before = paragraphs(container);
    const reads = mockServer.fetchTenantRents.mock.calls.length;
    await press(container);
    expect(mockToast.error).toHaveBeenCalledTimes(1);
    expect(mockToast.error).toHaveBeenCalledWith(
      `Το ποσό επιστροφής εγγύησης (${euro(300)}) δεν μπορεί να ξεπερνά την εγγύηση (${euro(100)}).`
    );
    expect(mockToast.error.mock.calls[0][0]).toBe(
      REFUSAL_SENTENCE.replace('{{refund}}', euro(300)).replace(
        '{{deposit}}',
        euro(100)
      )
    );
    // no write-off, no termination, not even a read of the ledger
    expect(server.requests).toEqual([]);
    expect(mockServer.payRent).not.toHaveBeenCalled();
    expect(mockServer.updateTenant).not.toHaveBeenCalled();
    expect(mockServer.fetchTenantRents.mock.calls.length).toBe(reads);
    // the box stays ticked, the window stays open, the figures are the same
    expect(box(container).checked).toBe(true);
    expect(setOpen).not.toHaveBeenCalled();
    expect(paragraphs(container)).toEqual(before);
    expect(mockUntranslated).toEqual([]);
  });

  it('a cent above the deposit is refused, with both amounts', async () => {
    standIn(202607, unpaid(12));
    const { container } = await mount(withDeposit(100));
    await pickDate(container, '2026-11-30');
    await typeRefund(container, 100.01);
    await press(container);
    expect(mockToast.error).toHaveBeenCalledWith(
      `Το ποσό επιστροφής εγγύησης (${euro(100.01)}) δεν μπορεί να ξεπερνά την εγγύηση (${euro(100)}).`
    );
    expect(mockServer.updateTenant).not.toHaveBeenCalled();
  });

  it('a refund equal to the deposit goes ahead', async () => {
    const server = standIn(202607, unpaid(12));
    const { container } = await mount(withDeposit(100));
    await pickDate(container, '2026-11-30');
    await tick(container);
    await typeRefund(container, 100);
    await press(container);
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(server.requests).toEqual([]);
    expect(mockServer.updateTenant).toHaveBeenCalledTimes(1);
    expect(mockServer.updateTenant.mock.calls[0][0]).toMatchObject({
      guarantyPayback: 100,
      writeOffUnpaid: true
    });
  });

  it('a refund below the deposit goes ahead even when it leaves less held than the refund', async () => {
    // 250 of 300: what is still held (50) is smaller than the refund, which is no reason to refuse it.
    const server = standIn(202607, unpaid(12));
    const { container } = await mount(withDeposit(300));
    await pickDate(container, '2026-11-30');
    await tick(container);
    await typeRefund(container, 250);
    await press(container);
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(server.requests).toEqual([]);
    expect(mockServer.updateTenant).toHaveBeenCalledTimes(1);
  });

  it('no refund on no deposit goes ahead; a refund on a deposit that is missing is refused as the server refuses it', async () => {
    standIn(202607, unpaid(12));
    const first = await mount(withDeposit(0));
    await pickDate(first.container, '2026-11-30');
    await press(first.container);
    expect(mockToast.error).not.toHaveBeenCalled();
    expect(mockServer.updateTenant).toHaveBeenCalledTimes(1);

    mockServer.updateTenant.mockClear();
    const { guaranty: _gone, ...noDeposit } = TENANT;
    const second = await mount(noDeposit);
    await pickDate(second.container, '2026-11-30');
    await typeRefund(second.container, 1);
    await press(second.container);
    expect(mockToast.error).toHaveBeenCalledWith(
      `Το ποσό επιστροφής εγγύησης (${euro(1)}) δεν μπορεί να ξεπερνά την εγγύηση (${euro(0)}).`
    );
    expect(mockServer.updateTenant).not.toHaveBeenCalled();
  });
});

describe('a tenant in credit', () => {
  // September to December 2026, 500 a month; «today» is in November.
  const OVER120 = [
    { own: 500, paid: 500 },
    { own: 500, paid: 500 },
    { own: 500, paid: 620 },
    { own: 500 }
  ];
  const sentence = (amount) =>
    CREDIT_SENTENCE.replace('{{amount}}', euro(amount));

  it('the line is above the refund field and below the date, with the amount', async () => {
    standIn(202609, OVER120);
    const { container } = await mount();
    await pickDate(container, '2026-11-30');
    const line = creditLine(container);
    expect(line).toBeTruthy();
    expect(flat(line.textContent)).toBe(flat(sentence(120)));
    const date = container.querySelector('#terminationDate');
    const refund = container.querySelector('#guarantyPayback');
    const FOLLOWING = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(date.compareDocumentPosition(line) & FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(refund) & FOLLOWING).toBeTruthy();
    // directly above: the label of the refund field is the next thing
    expect(line.nextElementSibling.getAttribute('for')).toBe('guarantyPayback');
    expect(mockUntranslated).toEqual([]);
  });

  it('in the style of the «Παρακρατούμενη εγγύηση» line', async () => {
    standIn(202609, OVER120);
    const { container } = await mount();
    await pickDate(container, '2026-11-30');
    const held = [...container.querySelectorAll('p')].find((p) =>
      p.textContent.startsWith('Παρακρατούμενη εγγύηση')
    );
    expect(held).toBeTruthy();
    expect(creditLine(container).className).toBe(held.className);
  });

  it('information only: nothing is calculated into the refund and nothing is sent', async () => {
    const server = standIn(202609, OVER120);
    const { container } = await mount();
    await pickDate(container, '2026-11-30');
    expect(container.querySelector('#guarantyPayback').value).toBe('');
    expect(server.requests).toEqual([]);
    expect(mockServer.updateTenant).not.toHaveBeenCalled();
  });

  it('the figure follows the typed date', async () => {
    standIn(202609, OVER120);
    const { container } = await mount();
    await pickDate(container, '2026-11-30');
    expect(flat(creditLine(container).textContent)).toBe(flat(sentence(120)));
    await pickDate(container, '2026-10-31');
    expect(creditLine(container)).toBeUndefined();
    await pickDate(container, '2026-12-31');
    expect(creditLine(container)).toBeUndefined();
    await pickDate(container, '2026-11-15');
    expect(flat(creditLine(container).textContent)).toBe(flat(sentence(120)));
  });

  it('the last month that stays decides: three months paid ahead, termination in November', async () => {
    standIn(202609, [
      { own: 500, paid: 500 },
      { own: 500, paid: 500 },
      { own: 500, paid: 2000 },
      { own: 500 }
    ]);
    const { container } = await mount();
    await pickDate(container, '2026-11-30');
    expect(flat(creditLine(container).textContent)).toBe(flat(sentence(1500)));
  });

  it.each([
    ['a tenant who owes', [{ own: 500 }, { own: 500 }, { own: 500 }]],
    [
      'a tenant who paid exactly what he owed',
      [
        { own: 500, paid: 500 },
        { own: 500, paid: 500 },
        { own: 500, paid: 500 }
      ]
    ],
    [
      'a credit of less than half a cent',
      [
        { own: 500, paid: 500 },
        { own: 500, paid: 500 },
        { own: 500, paid: 500.004 }
      ]
    ],
    [
      'in credit after October, owing after November',
      [{ own: 500 }, { own: 500, paid: 1200 }, { own: 500 }]
    ]
  ])('no line for %s', async (_what, months) => {
    standIn(202609, months);
    const { container } = await mount();
    await pickDate(container, '2026-11-30');
    expect(creditLine(container)).toBeUndefined();
  });

  it('no line while no date is chosen, and none while the ledger is loading', async () => {
    standIn(202609, OVER120);
    const withoutDate = await mount();
    expect(creditLine(withoutDate.container)).toBeUndefined();

    // the ledger never arrives
    mockServer.fetchTenantRents.mockImplementation(() => new Promise(() => {}));
    const loading = await mount();
    await pickDate(loading.container, '2026-11-30');
    expect(creditLine(loading.container)).toBeUndefined();
  });
});

describe('a tenant who has paid on December, a month that stays and has not come (30 November)', () => {
  // Lease September to August at 500 €, «today» is in November, the lease is ended at the end
  // of January. The ledger carries what September to November leave unpaid into December's
  // total, so whatever is paid on December pays it: the window offers, and says, what the
  // ledger will hold once it is saved.
  const NO_DEPOSIT = { ...TENANT, guaranty: 0 };
  const lease = (paidOnDecember) =>
    standIn(202609, [
      ...unpaid(3),
      { own: 500, paid: paidOnDecember },
      ...unpaid(8)
    ]);
  const lastThatStays = (server) =>
    server
      .rows()
      .filter((r) => Math.floor(r.term / 10000) <= 202701)
      .pop();
  const sentence = (amount) =>
    CREDIT_SENTENCE.replace('{{amount}}', euro(amount));

  it('4.000 € paid: nothing is offered, the window says 1.500,00 €, and that is the credit the saved ledger ends with', async () => {
    const server = lease(4000);
    const { container } = await mount(NO_DEPOSIT);
    await pickDate(container, '2027-01-31');
    expect(container.textContent).not.toContain('μέχρι τον τερματισμό');
    expect(box(container)).toBeNull();
    expect(flat(creditLine(container).textContent)).toBe(flat(sentence(1500)));
    await press(container);
    expect(server.requests).toEqual([]);
    expect(mockServer.updateTenant).toHaveBeenCalledTimes(1);
    expect(lastThatStays(server).newBalance).toBe(1500);
  });

  it('2.000 € paid: nothing is offered, the window says nothing, and the saved ledger ends owing 500,00 € on January', async () => {
    const server = lease(2000);
    const { container } = await mount(NO_DEPOSIT);
    await pickDate(container, '2027-01-31');
    expect(container.textContent).not.toContain('μέχρι τον τερματισμό');
    expect(box(container)).toBeNull();
    expect(creditLine(container)).toBeUndefined();
    await press(container);
    expect(server.requests).toEqual([]);
    expect(lastThatStays(server).newBalance).toBe(-500);
  });

  it('300 € paid: September’s remainder, October and November are offered (1.200,00 €), December and January stay owed', async () => {
    const server = lease(300);
    const { container } = await mount(NO_DEPOSIT);
    await pickDate(container, '2027-01-31');
    expect(
      lineStarting(container, '3 μήνες μένουν ανεξόφλητοι μέχρι τον τερματισμό')
    ).toMatch(/— 1\.200,00 €/);
    expect(lineStarting(container, 'Διαγράψτε λογιστικά τα')).toMatch(
      /^Διαγράψτε λογιστικά τα 1\.200,00 €/
    );
    expect(creditLine(container)).toBeUndefined();
    await tick(container);
    await press(container);
    // the window sends the termination and the request to write off; the server works the
    // 1.200,00 € out itself (writeOffAtTermination.test.js, example d)
    expect(server.requests).toEqual([]);
    expect(mockServer.updateTenant).toHaveBeenCalledTimes(1);
    expect(mockServer.updateTenant.mock.calls[0][0]).toMatchObject({
      terminationDate: '31/01/2027',
      writeOffUnpaid: true
    });
  });
});

describe('a credit that is no longer there is not shown while the ledger is read again', () => {
  const OVER120 = [
    { own: 500, paid: 500 },
    { own: 500, paid: 500 },
    { own: 500, paid: 620 },
    { own: 500 }
  ];
  const sentence = (amount) =>
    CREDIT_SENTENCE.replace('{{amount}}', euro(amount));
  const heldBack = (server) => {
    const answer = {};
    mockServer.fetchTenantRents.mockImplementation(
      () =>
        new Promise((resolve) => {
          answer.release = () => resolve({ rents: server.rows() });
        })
    );
    return answer;
  };

  it('opened again with an answer held back: no line until it arrives, then nothing when the credit is gone', async () => {
    const server = standIn(202609, OVER120);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    const first = await mount(TENANT, { client });
    await pickDate(first.container, '2026-11-30');
    expect(flat(creditLine(first.container).textContent)).toBe(
      flat(sentence(120))
    );
    await first.unmount();

    // the payment is replaced: November is paid to the cent now; the next answer is held back
    server.setPaid(2, 500);
    const answer = heldBack(server);
    const second = await mount(TENANT, { client });
    await pickDate(second.container, '2026-11-30');
    expect(creditLine(second.container)).toBeUndefined();
    await act(async () => answer.release());
    await settle();
    expect(creditLine(second.container)).toBeUndefined();
  });

  it('opened again with an answer held back: no line until it arrives, then the new figure', async () => {
    const server = standIn(202609, OVER120);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    const first = await mount(TENANT, { client });
    await pickDate(first.container, '2026-11-30');
    expect(flat(creditLine(first.container).textContent)).toBe(
      flat(sentence(120))
    );
    await first.unmount();

    server.setPaid(2, 700);
    const answer = heldBack(server);
    const second = await mount(TENANT, { client });
    await pickDate(second.container, '2026-11-30');
    expect(creditLine(second.container)).toBeUndefined();
    await act(async () => answer.release());
    await settle();
    expect(flat(creditLine(second.container).textContent)).toBe(
      flat(sentence(200))
    );
  });
});
