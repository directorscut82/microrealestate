/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import ConfirmedBillCard from '../components/ConfirmedBillCard';
import { createRoot } from 'react-dom/client';
import { InboxCard } from '../components/InboxBell';
import { QueryKeys } from '../utils/restcalls';
import React from 'react';

// KNOWN (repair 1, R2): the bell's «Καταχώρηση» says whether the destination is the landlord's
// own choice on the selects (`chosen`) or the card's suggestion. The server takes a
// suggestion the recorded bills no longer give only when he chose it. A refused press reads
// the list again, so the card shows what the server now says of the item. Synthetic data.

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
const mockConfirmInbox = jest.fn();
const mockDismiss = jest.fn();
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  confirmInboxItem: (...a) => mockConfirmInbox(...a),
  dismissInboxItem: (...a) => mockDismiss(...a)
}));
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  setOrganizationId: () => {}
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) =>
    value === undefined || value === null || Number.isNaN(Number(value))
      ? '—'
      : `${Number(value).toFixed(2).replace('.', ',')} €`
}));
jest.mock('../components/buildings/ExpenseFormDialog', () => ({
  ExpenseFormDialog: () => null
}));
// The select as Radix's is: it calls onValueChange only when a value is picked.
jest.mock('../components/ui/select', () => {
  // eslint-disable-next-line global-require
  const R = require('react');
  const h = R.createElement;
  const Ctx = R.createContext({});
  const Select = ({ value, onValueChange, children }) => {
    const [own, setOwn] = R.useState(undefined);
    const shown = value !== undefined ? value : own;
    const choose = (v) => {
      if (v === shown) return;
      if (value === undefined) setOwn(v);
      onValueChange?.(v);
    };
    return h(
      Ctx.Provider,
      { value: { shown, choose } },
      h('div', { 'data-select': shown ?? '' }, children)
    );
  };
  return {
    Select,
    SelectTrigger: ({ children }) => h('div', null, children),
    SelectValue: ({ placeholder }) => {
      const { shown } = R.useContext(Ctx);
      return h('span', null, shown ? '' : placeholder || '');
    },
    SelectContent: ({ children }) => h('div', null, children),
    SelectItem: ({ value, children }) => {
      const { choose } = R.useContext(Ctx);
      return h(
        'button',
        { type: 'button', 'data-select-item': value, onClick: () => choose(value) },
        children
      );
    }
  };
});

const DEC = 2026120100;
const ID = 'a00000000000000000000009';
const buildings = [
  {
    _id: 'b1',
    name: 'TB-ΟΔΟΣ ΑΛΦΑ 1',
    units: [],
    expenses: [
      { _id: 'e1', name: 'ΔΟΚΙΜΗ Ρεύμα', startTerm: 2026010100 },
      { _id: 'e2', name: 'ΔΟΚΙΜΗ Νερό', startTerm: 2026010100 }
    ]
  }
];
const PARSED = {
  provider: 'deh',
  billingId: '9 99971201-016',
  totalAmount: 50,
  periodStart: '2026-11-04T00:00:00.000Z',
  periodEnd: '2026-12-03T00:00:00.000Z',
  issueDate: '2026-12-08T00:00:00.000Z',
  proposedTerm: DEC
};
const item = (suggestedMatch) => ({
  _id: ID,
  kind: 'bill',
  status: 'pending',
  createdDate: new Date('2026-12-20T09:00:00Z'),
  parsed: PARSED,
  suggestedMatch,
  warnings: []
});
const MATCHED = {
  buildingId: 'b1',
  buildingName: 'TB-ΟΔΟΣ ΑΛΦΑ 1',
  expenseId: 'e1',
  expenseName: 'ΔΟΚΙΜΗ Ρεύμα',
  recordedBillKeys: ['999971201016']
};

let host;
let root;
let client;
beforeEach(() => {
  mockConfirmInbox.mockReset();
  mockConfirmInbox.mockResolvedValue({});
  mockDismiss.mockReset();
  mockDismiss.mockResolvedValue({ ok: true });
  client = new QueryClient();
  jest.spyOn(client, 'invalidateQueries');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const press = async (el) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
};
const button = (text) =>
  [...host.querySelectorAll('button')].find((b) => b.textContent.trim() === text);
const render = async (it) => {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <InboxCard item={it} buildings={buildings} onGone={() => {}} onConfirmed={() => {}} />
      </QueryClientProvider>
    );
  });
};
const selects = () => [...host.querySelectorAll('[data-select]')];
const pick = async (selectIndex, value) =>
  press(selects()[selectIndex].querySelector(`[data-select-item="${value}"]`));

describe('the bell’s «Καταχώρηση» says whether the destination was chosen', () => {
  it('a matched card, untouched: its suggestion, and no `chosen` at all (the body as before)', async () => {
    await render(item(MATCHED));
    expect(selects()).toHaveLength(0);
    await press(button('Καταχώρηση'));
    expect(mockConfirmInbox).toHaveBeenCalledTimes(1);
    const [id, body] = mockConfirmInbox.mock.calls[0];
    expect(id).toBe(ID);
    expect(body).toMatchObject({ buildingId: 'b1', expenseId: 'e1' });
    expect(body.chosen).toBeUndefined();
  });

  it('an unmatched card: the building and the expense picked → `chosen` true', async () => {
    await render(item(null));
    await pick(0, 'b1');
    await pick(1, 'e1');
    await press(button('Καταχώρηση'));
    expect(mockConfirmInbox.mock.calls[0][1]).toMatchObject({
      buildingId: 'b1',
      expenseId: 'e1',
      chosen: true
    });
  });

  it('a shared-meter suggestion (building only): untouched it cannot be recorded; the expense picked → `chosen` true', async () => {
    await render(item({ buildingId: 'b1', expenseId: '', sharedProvider: 'deh' }));
    expect(button('Καταχώρηση').disabled).toBe(true);
    await pick(1, 'e2');
    await press(button('Καταχώρηση'));
    expect(mockConfirmInbox.mock.calls[0][1]).toMatchObject({
      buildingId: 'b1',
      expenseId: 'e2',
      chosen: true
    });
  });

  it('a flat’s suggestion (building only): the same', async () => {
    await render(item({ buildingId: 'b1', expenseId: '', unitPropertyId: 'p1', unitLabel: 'Δ1' }));
    expect(button('Καταχώρηση').disabled).toBe(true);
    await pick(1, 'e1');
    await press(button('Καταχώρηση'));
    expect(mockConfirmInbox.mock.calls[0][1]).toMatchObject({ expenseId: 'e1', chosen: true });
  });

  it('Q1: only the building picked, then the list names the suggestion again: its expense is sent with no `chosen`', async () => {
    await render(item(null));
    await pick(0, 'b1');
    // the bell's list, read again, lists the item matched (the first bill recorded again)
    await render(item(MATCHED));
    await press(button('Καταχώρηση'));
    const [, body] = mockConfirmInbox.mock.calls[0];
    expect(body).toMatchObject({ buildingId: 'b1', expenseId: 'e1' });
    expect(body.chosen).toBeUndefined();
  });

  it('what it sends is what it shows: a pick made while asking, then the item listed matched again — the suggestion is sent, no `chosen`; asking again, the selects are empty', async () => {
    await render(item(null));
    await pick(0, 'b1');
    await pick(1, 'e2');
    // the first bill recorded on e1 again: the list names the suggestion, the card shows it
    await render(item(MATCHED));
    expect(host.textContent).toContain('ΔΟΚΙΜΗ Ρεύμα');
    expect(selects()).toHaveLength(0);
    await press(button('Καταχώρηση'));
    const [, body] = mockConfirmInbox.mock.calls[0];
    expect(body).toMatchObject({ buildingId: 'b1', expenseId: 'e1' });
    expect(body.chosen).toBeUndefined();
    // listed unmatched again: nothing of the earlier pick is left
    await render(item(null));
    expect(selects().map((x) => x.getAttribute('data-select'))).toEqual(['', '']);
    expect(button('Καταχώρηση').disabled).toBe(true);
  });

  it('a refused press reads the bell’s list again (the card then shows what the server says)', async () => {
    mockConfirmInbox.mockRejectedValueOnce({
      response: { status: 422, data: { status: 422, message: 'Invalid buildingId' } }
    });
    await render(item(MATCHED));
    await press(button('Καταχώρηση'));
    expect(client.invalidateQueries).toHaveBeenCalledWith({ queryKey: [QueryKeys.INBOX] });
  });

  it('«Απόρριψη» is sent as before: the item’s id alone', async () => {
    await render(item(MATCHED));
    await press(button('Απόρριψη'));
    expect(mockDismiss.mock.calls).toEqual([[ID]]);
    expect(mockConfirmInbox).not.toHaveBeenCalled();
  });

  it('«Αναίρεση» is the recorded card’s, unchanged: it hands its entry to the bell', async () => {
    const onUndo = jest.fn(async () => {});
    await act(async () => {
      root.render(
        <ConfirmedBillCard
          entry={{ id: ID, provider: 'deh', building: buildings[0], chargeOutcome: [] }}
          onOk={() => {}}
          onUndo={onUndo}
        />
      );
    });
    await press(host.querySelector('[data-cy="inboxConfirmedUndo"]'));
    await press(host.querySelector('[data-cy="inboxUndoConfirm"]'));
    expect(onUndo).toHaveBeenCalledWith(expect.objectContaining({ id: ID }));
  });
});
