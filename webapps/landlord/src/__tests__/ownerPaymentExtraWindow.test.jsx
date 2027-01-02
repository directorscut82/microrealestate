/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { _extrasOf } from '../components/owners/OwnerPaymentDialog';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import el from '../../locales/el/common.json';
import OwnerPaymentDialog from '../components/owners/OwnerPaymentDialog';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { stableOwnerTxnId } from '../utils/ownerPayment';
import { ownerChargeLabel } from '../utils/lineLabels';
import { StoreContext } from '../store';

// Order WIN — what an owner pays above his charges is kept as his credit in one building. The payment
// window («Καταχώρηση πληρωμής ιδιοκτήτη») paid every listed line and dropped the rest; an owner who
// owed nothing could not open it. Now it names the extra before «Εκτέλεση» («… χωρίς κατανομή σε
// γραμμή (καταγράφεται ως πίστωση)»), asks an owner in two or more buildings which building keeps it
// («Κτίριο», «Επιλέξτε κτίριο»), sends the TYPED amount in every mode, and names at the top what each
// of his buildings holds as credit. The real window, in Greek with the real language file; only the
// drawer, the select, the date picker, the request and the toasts are replaced.

global.IS_REACT_ACT_ENVIRONMENT = true;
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

const mockTranslate = {};
jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: mockTranslate.t })
}));
jest.mock('next/router', () => ({
  useRouter: () => ({ query: { organization: 'org', id: mockAnswer.key }, push: jest.fn() })
}));
const mockAnswer = { owner: null, key: '' };
const mockPay = jest.fn();
jest.mock('../utils/restcalls', () => ({
  QueryKeys: { OWNERS: 'owners', PROPERTIES: 'properties', TENANTS: 'tenants', BUILDINGS: 'buildings', DASHBOARD: 'dashboard', ACCOUNTING: 'accounting' },
  payOwner: (...a) => mockPay(...a),
  fetchOwner: async () => mockAnswer.owner,
  fetchProperties: async () => [],
  fetchTenants: async () => []
}));
const mockToast = { success: jest.fn(), warning: jest.fn(), error: jest.fn() };
jest.mock('sonner', () => ({
  toast: {
    success: (...a) => mockToast.success(...a),
    warning: (...a) => mockToast.warning(...a),
    error: (...a) => mockToast.error(...a)
  }
}));
jest.mock('../components/ui/drawer', () => {
  // eslint-disable-next-line global-require
  const R = require('react');
  const box = (tag) => {
    const Box = ({ children }) => R.createElement(tag, null, children);
    return Box;
  };
  return {
    Drawer: ({ open, children }) => (open ? R.createElement('div', { 'data-drawer': '' }, children) : null),
    DrawerContent: box('div'),
    DrawerFooter: box('div'),
    DrawerHeader: box('div'),
    DrawerTitle: box('h2')
  };
});
// the select as a list of buttons: [data-select] holds what it SHOWS, placeholder and options. As
// Radix does, a select given `undefined` is uncontrolled: it keeps the last value it had (and a
// mounted select stays mounted when the card it sits in is re-used for another draft)
jest.mock('../components/ui/select', () => {
  // eslint-disable-next-line global-require
  const R = require('react');
  const Ctx = R.createContext({});
  const Select = ({ value, onValueChange, children }) => {
    const [kept, setKept] = R.useState(value);
    R.useEffect(() => {
      if (value !== undefined) setKept(value);
    }, [value]);
    const shown = value !== undefined ? value : kept;
    const change = (v) => {
      setKept(v);
      onValueChange?.(v);
    };
    return R.createElement(Ctx.Provider, { value: { value: shown, onValueChange: change } }, R.createElement('div', { 'data-select': shown ?? '' }, children));
  };
  return {
    Select,
    SelectTrigger: ({ children }) => R.createElement('div', { 'data-select-trigger': '' }, children),
    SelectValue: ({ placeholder }) => {
      const { value } = R.useContext(Ctx);
      return R.createElement('span', { 'data-select-value': '' }, value ? '' : placeholder || '');
    },
    SelectContent: ({ children }) => R.createElement('div', { 'data-select-content': '' }, children),
    SelectItem: ({ value, children }) => {
      const { onValueChange } = R.useContext(Ctx);
      return R.createElement('button', { type: 'button', 'data-select-item': value, onClick: () => onValueChange?.(value) }, children);
    }
  };
});
jest.mock('../components/ui/date-picker-input', () => ({
  DatePickerInput: () => null
}));
jest.mock('../hooks/usePaymentTypes', () => ({
  __esModule: true,
  default: () => ({
    itemList: [
      { id: 'transfer', value: 'transfer', label: 'Μεταφορά' },
      { id: 'cash', value: 'cash', label: 'Μετρητά' }
    ],
    itemMap: {}
  })
}));
jest.mock('../components/Authentication', () => ({ withAuthentication: (C) => C }));
jest.mock('../components/Page', () => ({ __esModule: true, default: ({ children }) => children }));
jest.mock('../components/documents/DocumentsPanel', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/owners/OwnerContactCard', () => ({ __esModule: true, default: () => null }));

const transCore = require('next-translate/lib/cjs/transCore').default;
mockTranslate.t = transCore({
  config: { keySeparator: false, nsSeparator: false, defaultNS: 'common', logger: () => {} },
  allNamespaces: { common: el },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});

const store = { organization: { selected: { locale: 'el', currency: 'EUR' } } };
const clean = (s) => String(s).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();

let container;
let root;
async function mount(node) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <StoreContext.Provider value={store}>{node}</StoreContext.Provider>
      </QueryClientProvider>
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  return container;
}
beforeEach(() => {
  mockPay.mockReset();
  for (const f of Object.values(mockToast)) f.mockReset();
});
afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

// ── the owner of the census's example (c) and his variations ───────────────────────────
const KEY = 'n:δοκιμη ωμεγα|999000071';
const ALFA = { buildingId: 'bA', buildingName: 'ΚΤΙΡΙΟ ΑΛΦΑ' };
const BETA = { buildingId: 'bB', buildingName: 'ΚΤΙΡΙΟ ΒΗΤΑ' };
const line = (id, b, term, amount, outstanding = amount) => ({
  ownerExpenseId: id, ...b, term, amount, outstanding, paidAmount: amount - outstanding,
  source: 'expense', description: 'Κοινόχρηστα', propertyId: `p-${id}`, unitFloor: 1
});
const owned = (b, n = 1) => Array.from({ length: n }, (_, i) => ({ propertyId: `${b.buildingId}-${i}`, ...b }));
function owner({ charges = [], buildings = [ALFA, BETA], balances = [] } = {}) {
  return {
    ownerKey: KEY,
    name: 'ΔΟΚΙΜΗ ΩΜΕΓΑ',
    taxId: '999000071',
    totalAmount: 150,
    totalPaid: 100,
    totalOutstanding: charges.reduce((s, c) => s + c.outstanding, 0),
    totalCredit: balances.reduce((s, b) => s + b.credit, 0),
    charges,
    buildingBalances: balances,
    paymentHistory: [],
    settlements: [],
    // the buildings in the order the api lists his apartments (ΒΗΤΑ first, twice)
    ownedProperties: buildings.flatMap((b, i) => owned(b, i === 0 ? 2 : 1)).reverse()
  };
}
const caseC = (extra = {}) =>
  owner({
    charges: [line('nov', BETA, 2026110100, 100)],
    balances: [{ ...ALFA, outstanding: 0, credit: 50 }, { ...BETA, outstanding: 100, credit: 0 }],
    ...extra
  });

const byText = (sel, text) => [...container.querySelectorAll(sel)].find((e) => clean(e.textContent) === text);
const click = async (e) => {
  await act(async () => {
    e.click();
  });
};
const fill = async (input, value) => {
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
  await act(async () => {
    set.call(input, String(value));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
async function openWith(o) {
  await mount(<OwnerPaymentDialog open setOpen={() => {}} owner={o} />);
  await click(byText('button', 'Προσθήκη καταβολής'));
}
const amountInput = () => container.querySelector('[id="ownerPay.0.amount"]');
const extraLine = () => [...container.querySelectorAll('[data-owner-extra]')].map((e) => clean(e.textContent));
// the «Κτίριο» select: the one under the label «Κτίριο» (the payment type is a select too)
const select = () =>
  [...container.querySelectorAll('label')]
    .find((l) => clean(l.textContent) === 'Κτίριο')
    ?.parentElement.querySelector('[data-select]') ?? null;
const toasts = (f) => f.mock.calls.map((c) => clean(c[0]));
const record = () => click(byText('button', 'Εκτέλεση'));
const modeButton = (label) => byText('button', label);

describe('the button «Καταχώρηση πληρωμής ιδιοκτήτη» on his page', () => {
  const pageOf = async (o, key = KEY) => {
    mockAnswer.owner = o;
    mockAnswer.key = key;
    const Page = (await import('../pages/[organization]/owners/[id]')).default;
    await mount(<Page />);
    return byText('button', 'Καταχώρηση πληρωμής ιδιοκτήτη');
  };
  it('a settled owner (nothing to pay): enabled', async () => {
    const b = await pageOf(owner({ charges: [line('nov', ALFA, 2026110100, 100, 0)] }));
    expect(b).toBeTruthy();
    expect(b.disabled).toBe(false);
  });
  it('an owner who owes: enabled, as today', async () => {
    const b = await pageOf(caseC());
    expect(b.disabled).toBe(false);
  });
  it('«Λοιποί»: no button, as today', async () => {
    expect(await pageOf(owner({ charges: [line('nov', ALFA, 2026110100, 100)] }), 'loipoi:p-1')).toBeUndefined();
  });
});

describe('the window', () => {
  it('at the top, each building of his that holds a credit: «ΚΤΙΡΙΟ ΑΛΦΑ · Πιστωτικό υπόλοιπο: 50,00 €»', async () => {
    await mount(<OwnerPaymentDialog open setOpen={() => {}} owner={caseC()} />);
    const lines = [...container.querySelectorAll('[data-owner-building]')];
    expect(lines.map((l) => clean(l.textContent))).toEqual(['ΚΤΙΡΙΟ ΑΛΦΑ · Πιστωτικό υπόλοιπο: 50,00 €']);
    expect(lines[0].className).toContain('text-olive');
    expect(lines[0].querySelector('[aria-hidden="true"]').className).toContain('bg-olive');
  });
  it('no line to pay: «Δεν υπάρχουν εκκρεμείς χρεώσεις ιδιοκτήτη.» and «Προσθήκη καταβολής» works; 40 typed reads «40,00 € χωρίς κατανομή…»', async () => {
    await mount(<OwnerPaymentDialog open setOpen={() => {}} owner={owner({ buildings: [ALFA] })} />);
    expect(clean(container.textContent)).toContain('Δεν υπάρχουν εκκρεμείς χρεώσεις ιδιοκτήτη.');
    const add = byText('button', 'Προσθήκη καταβολής');
    expect(add.disabled).toBe(false);
    await click(add);
    await fill(amountInput(), 40);
    expect(extraLine()).toEqual(['40,00 € χωρίς κατανομή σε γραμμή (καταγράφεται ως πίστωση)']);
    expect(select()).toBeNull();
  });
  it('«Αυτόματα»: 150 against 100 listed reads 50,00 €; 100 or 80 reads nothing', async () => {
    await openWith(caseC());
    await fill(amountInput(), 150);
    expect(extraLine()).toEqual(['50,00 € χωρίς κατανομή σε γραμμή (καταγράφεται ως πίστωση)']);
    await fill(amountInput(), 100);
    expect(extraLine()).toEqual([]);
    await fill(amountInput(), 80);
    expect(extraLine()).toEqual([]);
  });
  it('«Προσαρμοσμένη»: 250 with two lines of 100 reads 50,00 € IN PLACE of the amber «… δεν θα καταγραφούν.»', async () => {
    await openWith(owner({ buildings: [ALFA], charges: [line('nov', ALFA, 2026110100, 100), line('dec', ALFA, 2026120100, 100), line('jan', ALFA, 2027010100, 30)] }));
    await fill(amountInput(), 250);
    await click(modeButton('Προσαρμοσμένη κατανομή'));
    const inputs = [...container.querySelectorAll('input[placeholder]:not([id])')];
    await fill(inputs[0], 100);
    await fill(inputs[1], 100);
    expect(extraLine()).toEqual(['50,00 € χωρίς κατανομή σε γραμμή (καταγράφεται ως πίστωση)']);
    expect(clean(container.textContent)).not.toContain('δεν θα καταγραφούν');
    // over the amount: refused as today, no extra
    await fill(inputs[2], 60);
    expect(clean(container.textContent)).toContain('Υπερκατανομή κατά 10,00 €');
    expect(extraLine()).toEqual([]);
  });
  it('«Συγκεκριμένη χρέωση»: unchanged — above the line refused under «Ποσό», no extra line', async () => {
    await openWith(caseC());
    await fill(amountInput(), 150);
    await click(modeButton('Συγκεκριμένη χρέωση'));
    await click(container.querySelector('[data-select-item="nov"]'));
    expect(clean(container.textContent)).toContain('Το ποσό για αυτή τη χρέωση (150,00 €) ξεπερνά το υπόλοιπό της (100,00 €).');
    expect(extraLine()).toEqual([]);
    await record();
    expect(mockPay).not.toHaveBeenCalled();
    expect(toasts(mockToast.error)).toEqual(['Το ποσό για αυτή τη χρέωση (150,00 €) ξεπερνά το υπόλοιπό της (100,00 €).']);
  });
});

describe('the «Κτίριο» select', () => {
  it('two buildings and an extra: label «Κτίριο», placeholder «Επιλέξτε κτίριο», his buildings once each, by name, nothing picked', async () => {
    await openWith(caseC());
    await fill(amountInput(), 150);
    const s = select();
    expect(s).toBeTruthy();
    expect(s.getAttribute('data-select')).toBe('');
    expect(clean(s.parentElement.querySelector('label').textContent)).toBe('Κτίριο');
    expect(s.parentElement.querySelector('label').className).toBe('text-sm text-muted-foreground');
    expect(clean(s.querySelector('[data-select-value]').textContent)).toBe('Επιλέξτε κτίριο');
    expect([...s.querySelectorAll('[data-select-item]')].map((o) => [o.getAttribute('data-select-item'), clean(o.textContent)])).toEqual([
      ['bA', 'ΚΤΙΡΙΟ ΑΛΦΑ'],
      ['bB', 'ΚΤΙΡΙΟ ΒΗΤΑ']
    ]);
  });
  it('two buildings, no extra: no select', async () => {
    await openWith(caseC());
    await fill(amountInput(), 100);
    expect(select()).toBeNull();
  });
  it('one building and an extra: no select', async () => {
    await openWith(owner({ buildings: [ALFA], charges: [line('nov', ALFA, 2026110100, 100)] }));
    await fill(amountInput(), 150);
    expect(extraLine()).toHaveLength(1);
    expect(select()).toBeNull();
  });
});

describe('«Εκτέλεση» and the requests', () => {
  const base = (amount, extra = {}) => ({ date: expect.any(String), amount, type: 'transfer', reference: '', description: '', ...extra });
  const sent = () => mockPay.mock.calls.map(([key, body]) => [key, body]);
  it('two buildings, an extra and no building: the toast «Επιλέξτε κτίριο», nothing sent', async () => {
    await openWith(caseC());
    await fill(amountInput(), 150);
    await record();
    expect(toasts(mockToast.error)).toEqual(['Επιλέξτε κτίριο']);
    expect(mockPay).not.toHaveBeenCalled();
  });
  it('ΑΛΦΑ picked: amount 150, no allocation, creditBuildingId bA, the id of what was typed; the toast «Καταγράφηκε καταβολή 150,00 €»', async () => {
    mockPay.mockResolvedValue({ allocatedTotal: 150 });
    await openWith(caseC());
    await fill(amountInput(), 150);
    await click(container.querySelector('[data-select-item="bA"]'));
    await record();
    const [[key, body]] = sent();
    expect(key).toBe(KEY);
    expect(body).toEqual({ ...base(150), txnId: expect.any(String), creditBuildingId: 'bA' });
    const { txnId, creditBuildingId: _c, ...typed } = body;
    expect(txnId).toBe(stableOwnerTxnId(KEY, typed));
    expect(toasts(mockToast.success)).toEqual(['Καταγράφηκε καταβολή 150,00 €']);
  });
  it('custom: the TYPED 250 with the two lines; one building: no creditBuildingId', async () => {
    mockPay.mockResolvedValue({ allocatedTotal: 250 });
    await openWith(owner({ buildings: [ALFA], charges: [line('nov', ALFA, 2026110100, 100), line('dec', ALFA, 2026120100, 100)] }));
    await fill(amountInput(), 250);
    await click(modeButton('Προσαρμοσμένη κατανομή'));
    const inputs = [...container.querySelectorAll('input[placeholder]:not([id])')];
    await fill(inputs[0], 100);
    await fill(inputs[1], 100);
    await record();
    const allocation = [{ ownerExpenseId: 'nov', amount: 100 }, { ownerExpenseId: 'dec', amount: 100 }];
    expect(sent()).toEqual([[KEY, { ...base(250, { allocation }), txnId: expect.any(String) }]]);
    expect(toasts(mockToast.success)).toEqual(['Καταγράφηκε καταβολή 250,00 €']);
  });
  it('custom with two buildings and an extra: the building is asked, then sent with the lines', async () => {
    mockPay.mockResolvedValue({ allocatedTotal: 150 });
    await openWith(caseC());
    await fill(amountInput(), 150);
    await click(modeButton('Προσαρμοσμένη κατανομή'));
    await fill(container.querySelector('input[placeholder]:not([id])'), 100);
    await record();
    expect(toasts(mockToast.error)).toEqual(['Επιλέξτε κτίριο']);
    expect(mockPay).not.toHaveBeenCalled();
    await click(container.querySelector('[data-select-item="bB"]'));
    await record();
    expect(sent()).toEqual([[KEY, { ...base(150, { allocation: [{ ownerExpenseId: 'nov', amount: 100 }] }), txnId: expect.any(String), creditBuildingId: 'bB' }]]);
  });
  it('no extra: no creditBuildingId, even with a building picked before the amount was lowered', async () => {
    mockPay.mockResolvedValue({ allocatedTotal: 80 });
    await openWith(caseC());
    await fill(amountInput(), 150);
    await click(container.querySelector('[data-select-item="bA"]'));
    await fill(amountInput(), 80);
    await record();
    expect(sent()).toEqual([[KEY, { ...base(80), txnId: expect.any(String) }]]);
  });
});

describe('_extrasOf: what each draft leaves to the credit', () => {
  const charges = [{ outstanding: 100 }, { outstanding: 30 }];
  it('per mode, and the drafts one after the other', () => {
    expect(_extrasOf([{ amount: '150', mode: 'auto' }], charges)).toEqual([20]);
    expect(_extrasOf([{ amount: '130', mode: 'auto' }], charges)).toEqual([0]);
    expect(_extrasOf([{ amount: '250', mode: 'custom', custom: { a: '100', b: '' } }], charges)).toEqual([150]);
    expect(_extrasOf([{ amount: '100', mode: 'specific' }], charges)).toEqual([0]);
    expect(_extrasOf([{ amount: '40', mode: 'auto' }], [])).toEqual([40]);
    // a second draft finds what the first one left
    expect(_extrasOf([{ amount: '100', mode: 'auto' }, { amount: '50', mode: 'auto' }], charges)).toEqual([0, 20]);
    expect(_extrasOf([{ amount: '100', mode: 'specific' }, { amount: '50', mode: 'auto' }], charges)).toEqual([0, 20]);
    expect(_extrasOf([{ amount: '', mode: 'auto' }], charges)).toEqual([0]);
  });
});

describe('the credit line’s label on his page and in the window: «Λοιπά», as the statement prints it', () => {
  const label = (charge) => clean(ownerChargeLabel(mockTranslate.t, charge));
  it('a credit with no live expense reads «Λοιπά (Πίστωση από καταβολή)»', () => {
    expect(label({ source: 'credit', description: 'Πίστωση από καταβολή' })).toBe('Λοιπά (Πίστωση από καταβολή)');
    expect(label({ source: 'credit', description: 'Repair: ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ' })).toBe('Λοιπά (ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ)');
  });
  it('a credit whose expense still exists keeps that expense’s type', () => {
    expect(label({ source: 'credit', expenseType: 'heating', description: 'ΔΟΚΙΜΗ' })).toBe('Θέρμανση (ΔΟΚΙΜΗ)');
  });
  it('every other source reads as before', () => {
    const d = 'ΔΟΚΙΜΗ';
    expect(
      ['expense', 'owner-fixed', 'vacant', 'owner-resident', 'repair', 'repair-vacant', undefined].map((source) => label({ source, description: d }))
    ).toEqual([
      'Έξοδο ιδιοκτήτη (ΔΟΚΙΜΗ)', 'Έξοδο ιδιοκτήτη (ΔΟΚΙΜΗ)', 'Μερίδιο κενής μονάδας (ΔΟΚΙΜΗ)', 'Μερίδιο ιδιοκατοίκησης (ΔΟΚΙΜΗ)',
      'Επισκευή (ΔΟΚΙΜΗ)', 'Επισκευή (ΔΟΚΙΜΗ)', 'Έξοδο ιδιοκτήτη (ΔΟΚΙΜΗ)'
    ]);
  });
  it('the key is in the six languages, «Λοιπά» in Greek', () => {
    for (const lang of ['de-DE', 'el', 'en', 'es-CO', 'fr-FR', 'pt-BR']) {
      const file = require(`../../locales/${lang}/common.json`);
      expect([lang, typeof file.Other, !!file.Other]).toEqual([lang, 'string', true]);
    }
    expect(el.Other).toBe('Λοιπά');
  });
  it('his page draws the credit row of this month with that label', async () => {
    mockAnswer.owner = {
      ...owner({ buildings: [ALFA] }),
      charges: [{ ...line('cr', ALFA, Number(`${new Date().getFullYear()}${String(new Date().getMonth() + 1).padStart(2, '0')}0100`), 0, 0), source: 'credit', description: 'Πίστωση από καταβολή', paid: true, paidAmount: 50 }]
    };
    mockAnswer.key = KEY;
    const Page = (await import('../pages/[organization]/owners/[id]')).default;
    await mount(<Page />);
    expect(clean(container.textContent)).toContain('Λοιπά (Πίστωση από καταβολή)');
    expect(clean(container.textContent)).not.toContain('Έξοδο ιδιοκτήτη (Πίστωση από καταβολή)');
  });
});

// ── amendment 1 ────────────────────────────────────────────────────────────────────────
describe('A3 — a building chosen for an extra is forgotten when the draft stops asking', () => {
  it('250 against 200 owed → ΒΗΤΑ → 50 (the select goes) → 250: the placeholder again; a press: the toast, no request; ΑΛΦΑ: sent', async () => {
    mockPay.mockResolvedValue({ allocatedTotal: 250 });
    await openWith(owner({ charges: [line('nov', BETA, 2026110100, 100), line('dec', ALFA, 2026120100, 100)] }));
    await fill(amountInput(), 250);
    await click(container.querySelector('[data-select-item="bB"]'));
    expect(select().getAttribute('data-select')).toBe('bB');
    await fill(amountInput(), 50);
    expect(select()).toBeNull();
    await fill(amountInput(), 250);
    expect(select().getAttribute('data-select')).toBe('');
    expect(clean(select().querySelector('[data-select-value]').textContent)).toBe('Επιλέξτε κτίριο');
    await record();
    expect(toasts(mockToast.error)).toEqual(['Επιλέξτε κτίριο']);
    expect(mockPay).not.toHaveBeenCalled();
    await click(container.querySelector('[data-select-item="bA"]'));
    await record();
    expect(mockPay.mock.calls.map(([, body]) => [body.amount, body.creditBuildingId])).toEqual([[250, 'bA']]);
  });
  it('the mode stops giving an extra («Συγκεκριμένη χρέωση»): the choice is cleared too', async () => {
    await openWith(caseC());
    await fill(amountInput(), 150);
    await click(container.querySelector('[data-select-item="bA"]'));
    await click(modeButton('Συγκεκριμένη χρέωση'));
    await click(modeButton('Αυτόματα (παλαιότερα πρώτα)'));
    expect(select().getAttribute('data-select')).toBe('');
  });
});

describe('A4 — a draft that is the same payment as an earlier draft promises nothing', () => {
  const twoDrafts = async (o, a1, a2, ref2 = '') => {
    await openWith(o);
    await fill(amountInput(), a1);
    await click(byText('button', 'Προσθήκη νέας καταβολής'));
    await fill(container.querySelector('[id="ownerPay.1.amount"]'), a2);
    if (ref2) await fill(container.querySelector('[id="ownerPay.1.reference"]'), ref2);
  };
  const linesOfDrafts = () =>
    [...container.querySelectorAll('div.mb-4.p-3.bg-bone')].map((dr) => [...dr.querySelectorAll('[data-owner-extra]')].map((e) => clean(e.textContent)));
  const one = (charges) => owner({ buildings: [ALFA], charges });
  it('twins of 100 against 100 owed: the line on neither', async () => {
    await twoDrafts(one([line('nov', ALFA, 2026110100, 100)]), 100, 100);
    expect(linesOfDrafts()).toEqual([[], []]);
  });
  it('twins of 150 against 100 owed: «50,00 € …» on the first only, and no select on the second', async () => {
    await twoDrafts(caseC(), 150, 150);
    expect(linesOfDrafts()).toEqual([[EXTRA50], []]);
    const labels = [...container.querySelectorAll('div.mb-4.p-3.bg-bone')].map((dr) => [...dr.querySelectorAll('label')].filter((l) => clean(l.textContent) === 'Κτίριο').length);
    expect(labels).toEqual([1, 0]);
  });
  it('the second draft with another reference is its own payment: its own line', async () => {
    await twoDrafts(one([line('nov', ALFA, 2026110100, 100)]), 150, 150, 'ΔΟΚΙΜΗ-ΑΛΛΗ');
    expect(linesOfDrafts()).toEqual([[EXTRA50], ['150,00 € χωρίς κατανομή σε γραμμή (καταγράφεται ως πίστωση)']]);
  });
  it('the twin is still sent (and answered as already recorded)', async () => {
    mockPay.mockResolvedValueOnce({ allocatedTotal: 100 }).mockResolvedValueOnce({ allocatedTotal: 100, alreadyRecorded: true });
    await twoDrafts(one([line('nov', ALFA, 2026110100, 100)]), 100, 100);
    await record();
    expect(mockPay).toHaveBeenCalledTimes(2);
    expect(mockPay.mock.calls[0][1].txnId).toBe(mockPay.mock.calls[1][1].txnId);
    expect(toasts(mockToast.warning)).toEqual(['Αυτή ακριβώς η καταβολή έχει ήδη καταγραφεί. Για να καταγράψετε ξεχωριστή, αλλάξτε τη σημείωση, την αναφορά ή την ημερομηνία.']);
  });
  it('_extrasOf: an earlier draft’s twin has an extra of 0 and takes nothing', () => {
    const d = { amount: '150', mode: 'auto', date: '2026-12-21', type: 'transfer', reference: '', description: '' };
    expect(_extrasOf([d, { ...d }], [{ outstanding: 100 }], KEY)).toEqual([50, 0]);
    expect(_extrasOf([d, { ...d, amount: '50' }, { ...d }], [{ outstanding: 100 }], KEY)).toEqual([50, 50, 0]);
  });
});
const EXTRA50 = '50,00 € χωρίς κατανομή σε γραμμή (καταγράφεται ως πίστωση)';

describe('B1 — after a draft is deleted, each remaining draft’s «Κτίριο» shows its OWN state', () => {
  const draftsNow = () => [...container.querySelectorAll('div.mb-4.p-3.bg-bone')];
  const selectOf = (dr) =>
    [...dr.querySelectorAll('label')].find((l) => clean(l.textContent) === 'Κτίριο')?.parentElement.querySelector('[data-select]') ?? null;
  const twoAsking = async (o, a1, a2, ref2 = '') => {
    await openWith(o);
    await fill(amountInput(), a1);
    await click(byText('button', 'Προσθήκη νέας καταβολής'));
    await fill(container.querySelector('[id="ownerPay.1.amount"]'), a2);
    if (ref2) await fill(container.querySelector('[id="ownerPay.1.reference"]'), ref2);
  };
  const pick = (dr, id) => click(selectOf(dr).querySelector(`[data-select-item="${id}"]`));
  const deleteFirst = () => click(draftsNow()[0].querySelector('button[aria-label="Ακύρωση"]'));
  const twoBuildingsOwing200 = () => owner({ charges: [line('nov', BETA, 2026110100, 100), line('dec', ALFA, 2026120100, 100)] });
  it('twins of 250 against 200 owed, ΑΛΦΑ on the first, the first deleted: «Επιλέξτε κτίριο»; a press: the toast, nothing sent; ΒΗΤΑ: sent with ΒΗΤΑ', async () => {
    mockPay.mockResolvedValue({ allocatedTotal: 250 });
    await twoAsking(twoBuildingsOwing200(), 250, 250);
    expect(draftsNow().map((dr) => !!selectOf(dr))).toEqual([true, false]);
    await pick(draftsNow()[0], 'bA');
    await deleteFirst();
    expect(draftsNow()).toHaveLength(1);
    const s = selectOf(draftsNow()[0]);
    expect(s.getAttribute('data-select')).toBe('');
    expect(clean(s.querySelector('[data-select-value]').textContent)).toBe('Επιλέξτε κτίριο');
    await record();
    expect(toasts(mockToast.error)).toEqual(['Επιλέξτε κτίριο']);
    expect(mockPay).not.toHaveBeenCalled();
    await pick(draftsNow()[0], 'bB');
    await record();
    expect(mockPay.mock.calls.map(([, body]) => [body.amount, body.creditBuildingId])).toEqual([[250, 'bB']]);
  });
  it('two different drafts that both ask, ΑΛΦΑ on the first, the first deleted: the remaining one reads «Επιλέξτε κτίριο»', async () => {
    await twoAsking(caseC(), 150, 150, 'ΔΟΚΙΜΗ-ΑΛΛΗ');
    expect(draftsNow().map((dr) => !!selectOf(dr))).toEqual([true, true]);
    await pick(draftsNow()[0], 'bA');
    await deleteFirst();
    const s = selectOf(draftsNow()[0]);
    expect(s.getAttribute('data-select')).toBe('');
    expect(clean(s.querySelector('[data-select-value]').textContent)).toBe('Επιλέξτε κτίριο');
  });
  it('two different drafts, ΑΛΦΑ on the first and ΒΗΤΑ on the second, the first deleted: the remaining one reads ΒΗΤΑ and sends ΒΗΤΑ', async () => {
    mockPay.mockResolvedValue({ allocatedTotal: 150 });
    await twoAsking(caseC(), 150, 150, 'ΔΟΚΙΜΗ-ΑΛΛΗ');
    await pick(draftsNow()[0], 'bA');
    await pick(draftsNow()[1], 'bB');
    await deleteFirst();
    expect(selectOf(draftsNow()[0]).getAttribute('data-select')).toBe('bB');
    await record();
    expect(mockPay.mock.calls.map(([, body]) => [body.amount, body.reference, body.creditBuildingId])).toEqual([[150, 'ΔΟΚΙΜΗ-ΑΛΛΗ', 'bB']]);
  });
});
