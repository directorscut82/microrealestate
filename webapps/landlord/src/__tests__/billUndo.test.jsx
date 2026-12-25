/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import ImportedBillCard, {
  KeptOnRents
} from '../components/buildings/ImportedBillCard';
import { act } from 'react-dom/test-utils';
import ConfirmedBillCard, { UNDONE } from '../components/ConfirmedBillCard';
import { InboxCard, refreshAfterBill } from '../components/InboxBell';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { QueryKeys } from '../utils/restcalls';
import { createRoot } from 'react-dom/client';
import { ExpenseBills } from '../components/buildings/BuildingExpensePanel';
import React from 'react';

// BILLUNDO (order of 25/12/2026): a bill's charge taken back — «Αναίρεση» on the bell's
// recorded card (F), «Διαγραφή» on each bill of the building's month panel (G), and the line
// after a replace with the charge off (H). Each closed rent that keeps the charge is named
// with its amount and its month, never as taken back. In Greek, through the real el strings;
// a key the file lacks shows as the bare English key. Synthetic data only.

global.IS_REACT_ACT_ENVIRONMENT = true;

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
  name: 'TB-ΟΔΟΣ ΑΛΦΑ 1',
  units: [
    { propertyId: 'p1', property: { name: 'TB-Δ1' } },
    { propertyId: 'p2', property: { name: 'TB-Δ2' } }
  ]
};
const KEPT = [
  {
    tenantId: 't1',
    tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    propertyId: 'p1',
    amount: 36,
    term: DEC,
    closed: true
  },
  {
    tenantId: 't2',
    tenantName: 'ΔΟΚΙΜΗ ΒΗΤΑ',
    propertyId: 'p2',
    amount: 35,
    term: NOV,
    closed: true
  }
];
const KEPT_LINES = [
  '⚠ Η χρέωση 36,00 € του/της ΔΟΚΙΜΗ ΑΛΦΑ έμεινε στο ενοίκιο Δεκεμβρίου 2026: ο μήνας έχει κλείσει.',
  '⚠ Η χρέωση 35,00 € του/της ΔΟΚΙΜΗ ΒΗΤΑ έμεινε στο ενοίκιο Νοεμβρίου 2026: ο μήνας έχει κλείσει.'
];

let host;
let root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const render = (element) => act(() => root.render(element));
const textOf = (sel) =>
  [...host.querySelectorAll(sel)].map((n) => n.textContent.trim());
const shown = (sel) => {
  const n = host.querySelector(sel);
  return !!n && !n.closest('.hidden');
};
const click = async (sel) => {
  await act(async () => {
    host
      .querySelector(sel)
      .dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};

describe('E — the closed rents that keep the charge', () => {
  it('each one with its amount, its name and the month of the rent, in the order’s words', () => {
    render(<KeptOnRents kept={KEPT} />);
    expect(textOf('[data-cy="keptOnRent"]')).toEqual(KEPT_LINES);
  });

  it('none: nothing is said', () => {
    render(<KeptOnRents kept={[]} />);
    expect(host.textContent).toBe('');
  });
});

describe('F — the bell’s «✓ Καταχωρήθηκε» card: «Αναίρεση»', () => {
  const entry = (extra = {}) => ({
    id: 'i1',
    provider: 'deh',
    building,
    chargeOutcome: [],
    ...extra
  });

  it('a quiet «Αναίρεση» beside «Εντάξει»; pressed, the card asks in place', async () => {
    const onUndo = jest.fn(async () => {});
    render(
      <ConfirmedBillCard entry={entry()} onOk={() => {}} onUndo={onUndo} />
    );
    expect(textOf('[data-cy="inboxConfirmedUndo"]')).toEqual(['Αναίρεση']);
    expect(textOf('[data-cy="inboxConfirmedOk"]')).toEqual(['Εντάξει']);
    await click('[data-cy="inboxConfirmedUndo"]');
    expect(textOf('[data-cy="inboxUndoAsk"] .text-sm')).toEqual([
      'Να αναιρεθεί η καταχώρηση; Ο λογαριασμός διαγράφεται και η χρέωσή του αφαιρείται από τα ενοίκια.'
    ]);
    expect(textOf('[data-cy="inboxUndoAsk"] button')).toEqual([
      'Άκυρο',
      'Αναίρεση'
    ]);
    expect(shown('[data-cy="inboxConfirmedOk"]')).toBe(false);
    expect(onUndo).not.toHaveBeenCalled();
    await click('[data-cy="inboxUndoConfirm"]');
    expect(onUndo).toHaveBeenCalledWith(expect.objectContaining({ id: 'i1' }));
  });

  it('«Άκυρο»: the card as it was, nothing sent', async () => {
    const onUndo = jest.fn(async () => {});
    render(
      <ConfirmedBillCard entry={entry()} onOk={() => {}} onUndo={onUndo} />
    );
    await click('[data-cy="inboxConfirmedUndo"]');
    await click('[data-cy="inboxUndoCancel"]');
    expect(host.querySelector('[data-cy="inboxUndoAsk"]')).toBeNull();
    expect(shown('[data-cy="inboxConfirmedOk"]')).toBe(true);
    expect(onUndo).not.toHaveBeenCalled();
  });

  it('the server refuses (a receipt): its Greek sentence under the card', async () => {
    const onUndo = jest.fn(async () => {
      throw {
        response: {
          status: 422,
          data: {
            message:
              'Ο λογαριασμός έχει απόδειξη πληρωμής και δεν διαγράφεται.',
            el: true
          }
        }
      };
    });
    render(
      <ConfirmedBillCard entry={entry()} onOk={() => {}} onUndo={onUndo} />
    );
    await click('[data-cy="inboxConfirmedUndo"]');
    await click('[data-cy="inboxUndoConfirm"]');
    expect(textOf('[data-cy="inboxUndoError"]')).toEqual([
      '⚠ Ο λογαριασμός έχει απόδειξη πληρωμής και δεν διαγράφεται.'
    ]);
  });

  it('a replace is not undone: only «Εντάξει»', () => {
    render(
      <ConfirmedBillCard
        entry={entry({ replaced: true })}
        onOk={() => {}}
        onUndo={() => {}}
      />
    );
    expect(host.querySelector('[data-cy="inboxConfirmedUndo"]')).toBeNull();
    expect(textOf('[data-cy="inboxConfirmedOk"]')).toEqual(['Εντάξει']);
  });
});

describe('G — the month panel: every bill listed, each with «Διαγραφή»', () => {
  const bills = [
    { _id: 'x1', expenseId: 'e1', term: DEC, totalAmount: 120, status: 'paid' },
    {
      _id: 'x2',
      expenseId: 'e1',
      term: DEC,
      totalAmount: 60,
      status: 'pending'
    }
  ];
  const t = (k, v = {}) =>
    (require('../../locales/el/common.json')[k] || k).replace(
      /\{\{(\w+)\}\}/g,
      (m, n) => v[n] ?? m
    ); // eslint-disable-line global-require

  it('a month with ONE bill lists it as a month with two does: amount, paid state, «Διαγραφή»', () => {
    render(
      <ExpenseBills
        bills={[bills[0]]}
        onOpen={() => {}}
        onDelete={() => {}}
        t={t}
      />
    );
    expect(textOf('[data-cy="expenseRowBill"]')).toEqual([
      '120,00 €·ΕξοφλημένοΔιαγραφή'
    ]);
  });

  it('two bills: each its own line and its own «Διαγραφή»', () => {
    render(
      <ExpenseBills bills={bills} onOpen={() => {}} onDelete={() => {}} t={t} />
    );
    expect(textOf('[data-cy="billDelete"]')).toEqual(['Διαγραφή', 'Διαγραφή']);
    expect(host.querySelectorAll('[data-cy="billDelete"] svg')).toHaveLength(2);
  });

  it('pressed: it asks, with the bill’s amount, «Διαγραφή» and «Άκυρο»; confirmed, that bill is deleted', async () => {
    const onDelete = jest.fn(async () => {});
    render(
      <ExpenseBills bills={bills} onOpen={() => {}} onDelete={onDelete} t={t} />
    );
    await click(
      '[data-cy="expenseRowBill"]:nth-child(2) [data-cy="billDelete"]'
    );
    expect(textOf('[data-cy="billDeleteAsk"] span.min-w-0')).toEqual([
      'Να διαγραφεί ο λογαριασμός 60,00 €; Η χρέωσή του αφαιρείται από τα ενοίκια.'
    ]);
    expect(textOf('[data-cy="billDeleteAsk"] button')).toEqual([
      'Άκυρο',
      'Διαγραφή'
    ]);
    expect(onDelete).not.toHaveBeenCalled();
    await click('[data-cy="billDeleteConfirm"]');
    expect(onDelete).toHaveBeenCalledWith(bills[1]);
  });

  it('a bill with a receipt: the server’s refusal is shown', async () => {
    const onDelete = jest.fn(async () => {
      throw {
        response: {
          status: 422,
          data: {
            message:
              'Ο λογαριασμός έχει απόδειξη πληρωμής και δεν διαγράφεται.',
            el: true
          }
        }
      };
    });
    render(
      <ExpenseBills
        bills={[bills[0]]}
        onOpen={() => {}}
        onDelete={onDelete}
        t={t}
      />
    );
    await click('[data-cy="billDelete"]');
    await click('[data-cy="billDeleteConfirm"]');
    expect(textOf('[data-cy="billDeleteError"]')).toEqual([
      '⚠ Ο λογαριασμός έχει απόδειξη πληρωμής και δεν διαγράφεται.'
    ]);
  });
});

describe('H — a replace with the charge off says the old charge was removed', () => {
  const bill = (extra = {}) => ({
    filename: 'tb-bill.pdf',
    provider: 'deh',
    term: DEC,
    amount: 80,
    expenseName: 'TB-Ρεύμα κοινόχρηστων',
    chargeRequested: false,
    chargeOutcome: [],
    ...extra
  });

  it('the upload window: the sentence, and each closed rent that keeps the charge', () => {
    render(
      <ImportedBillCard
        bill={bill({ chargeTakenBack: true, keptOnRents: KEPT })}
        building={building}
      />
    );
    expect(textOf('[data-cy="chargeTakenBack"] > div:first-child')).toEqual([
      'Η χρέωση του προηγούμενου λογαριασμού αφαιρέθηκε.'
    ]);
    expect(textOf('[data-cy="keptOnRent"]')).toEqual(KEPT_LINES);
  });

  it('nothing taken back: nothing said', () => {
    render(<ImportedBillCard bill={bill()} building={building} />);
    expect(host.querySelector('[data-cy="chargeTakenBack"]')).toBeNull();
  });

  it('the bell: the same sentence', () => {
    render(
      <ConfirmedBillCard
        entry={{
          id: 'i1',
          provider: 'deh',
          building,
          chargeOutcome: [],
          chargeTakenBack: true,
          keptOnRents: []
        }}
        onOk={() => {}}
      />
    );
    expect(textOf('[data-cy="chargeTakenBack"] > div:first-child')).toEqual([
      'Η χρέωση του προηγούμενου λογαριασμού αφαιρέθηκε.'
    ]);
  });
});

// ─────────────────────────────────────────────────────────── REPAIR-1 (the review)
describe('R2 — an OPEN rent that still holds the charge is named too', () => {
  it('with the sentence that says it was not removed and what to do', () => {
    render(
      <KeptOnRents
        kept={[
          {
            tenantId: 't1',
            tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
            propertyId: 'p1',
            amount: 40,
            term: DEC,
            closed: false
          }
        ]}
      />
    );
    expect(textOf('[data-cy="keptOnRent"]')).toEqual([
      '⚠ Η χρέωση 40,00 € του/της ΔΟΚΙΜΗ ΑΛΦΑ δεν αφαιρέθηκε από το ενοίκιο Δεκεμβρίου 2026. Αποθηκεύστε ξανά τη Μηνιαία Καταχώρηση του κτιρίου.'
    ]);
  });
});

describe('R5 — the question says what the undo will do, by how the card was recorded', () => {
  const ask = async (extra) => {
    render(
      <ConfirmedBillCard
        entry={{
          id: 'i1',
          provider: 'deh',
          building,
          chargeOutcome: [],
          ...extra
        }}
        onOk={() => {}}
        onUndo={() => {}}
      />
    );
    await click('[data-cy="inboxConfirmedUndo"]');
    return textOf('[data-cy="inboxUndoAsk"] .text-sm');
  };

  it('a bill it created: deleted with its charge', async () => {
    expect(await ask({ confirmedAs: 'created' })).toEqual([
      'Να αναιρεθεί η καταχώρηση; Ο λογαριασμός διαγράφεται και η χρέωσή του αφαιρείται από τα ενοίκια.'
    ]);
  });

  it('a bill that existed and was only charged: the charge goes, the bill stays', async () => {
    expect(await ask({ confirmedAs: 'charged', existed: true })).toEqual([
      'Να αναιρεθεί η χρέωση; Η χρέωση αφαιρείται από τα ενοίκια και ο λογαριασμός μένει καταχωρημένος.'
    ]);
  });

  it('a copy closed on an existing bill: only the notification comes back', async () => {
    expect(await ask({ confirmedAs: 'copy', copy: true })).toEqual([
      'Να επιστρέψει η ειδοποίηση; Ο λογαριασμός που είχε ήδη καταχωρηθεί δεν αλλάζει.'
    ]);
  });

  it('the server’s record decides (two windows: a copy answer on a card the first one created)', async () => {
    expect(await ask({ copy: true, confirmedAs: 'created' })).toEqual([
      'Να αναιρεθεί η καταχώρηση; Ο λογαριασμός διαγράφεται και η χρέωσή του αφαιρείται από τα ενοίκια.'
    ]);
  });

  it('a replace offers no undo', () => {
    render(
      <ConfirmedBillCard
        entry={{
          id: 'i1',
          provider: 'deh',
          building,
          chargeOutcome: [],
          confirmedAs: 'replaced'
        }}
        onOk={() => {}}
        onUndo={() => {}}
      />
    );
    expect(host.querySelector('[data-cy="inboxConfirmedUndo"]')).toBeNull();
  });

  it('the line after it, in the order’s words', () => {
    const el = require('../../locales/el/common.json'); // eslint-disable-line global-require
    expect(
      [UNDONE.created, UNDONE.charged, UNDONE.copy].map((k) => `↩ ${el[k]}`)
    ).toEqual([
      '↩ Η καταχώρηση αναιρέθηκε.',
      '↩ Η χρέωση αναιρέθηκε.',
      '↩ Η ειδοποίηση επέστρεψε.'
    ]);
  });
});

describe('R4 — the bell refreshes what it changed', () => {
  const keys = (client) =>
    client.invalidateQueries.mock.calls.map(([q]) => q.queryKey[0]);
  const bellCard = (client) =>
    render(
      <QueryClientProvider client={client}>
        <InboxCard
          item={{
            _id: 'a00000000000000000000001',
            kind: 'bill',
            status: 'pending',
            createdDate: new Date('2026-12-21T09:00:00Z'),
            parsed: { provider: 'deh', totalAmount: 60, proposedTerm: DEC },
            suggestedMatch: {
              buildingId: 'b1',
              buildingName: 'TB-ΟΔΟΣ ΑΛΦΑ 1',
              expenseId: 'e1',
              expenseName: 'TB-Ρεύμα'
            }
          }}
          buildings={[
            { ...building, expenses: [{ _id: 'e1', name: 'TB-Ρεύμα' }] }
          ]}
          onGone={() => {}}
          onConfirmed={() => {}}
        />
      </QueryClientProvider>
    );
  const record = async () => {
    const button = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Καταχώρηση'
    );
    await act(async () => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  };

  it('a replace with the charge off that took a charge back: the Rents list, the dashboard, the building', async () => {
    const client = new QueryClient();
    jest.spyOn(client, 'invalidateQueries');
    mockConfirm.mockResolvedValueOnce({
      _id: 'x',
      replaced: true,
      chargeTakenBack: true,
      keptOnRents: []
    });
    bellCard(client);
    await record();
    expect(keys(client)).toEqual(
      expect.arrayContaining([
        QueryKeys.RENTS,
        QueryKeys.DASHBOARD,
        QueryKeys.BUILDINGS,
        QueryKeys.TENANTS
      ])
    );
  });

  it('a bill recorded without charge and nothing taken back: the rents are left alone, as before', async () => {
    const client = new QueryClient();
    jest.spyOn(client, 'invalidateQueries');
    mockConfirm.mockResolvedValueOnce({ _id: 'x' });
    bellCard(client);
    await record();
    expect(keys(client)).not.toContain(QueryKeys.RENTS);
    expect(keys(client)).toContain(QueryKeys.DASHBOARD);
  });

  it('after an undo (the same refresh as a charge)', () => {
    const client = { invalidateQueries: jest.fn() };
    refreshAfterBill(client, true);
    expect(keys(client)).toEqual(
      expect.arrayContaining([
        QueryKeys.RENTS,
        QueryKeys.DASHBOARD,
        QueryKeys.BUILDINGS,
        QueryKeys.TENANTS
      ])
    );
  });
});
