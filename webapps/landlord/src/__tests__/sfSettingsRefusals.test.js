/**
 * @jest-environment jsdom
 */
// Wording sheet 3 (rows 1-5, 39 and 45-47): what the payment window, the settings forms and the
// collaborators page print when a save is refused. The real components are mounted over the real
// Greek file and the real `t` of next-translate, so what is asserted is the text the landlord
// reads; only the request, the toasts and the widgets that need a browser are replaced.
import React from 'react';
import fs from 'fs';
import path from 'path';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StoreContext } from '../store';
import BillingForm from '../components/organization/BillingForm';
import LandlordForm from '../components/organization/LandlordForm';
import Members from '../components/organization/Members';
import PaymentTabs from '../components/payment/PaymentTabs';
import ThirdPartiesForm from '../components/organization/ThirdPartiesForm';

global.IS_REACT_ACT_ENVIRONMENT = true;
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
window.matchMedia = () => ({
  matches: false,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {}
});

const mockSave = jest.fn();
const mockCreate = jest.fn();
const mockToast = { success: jest.fn(), error: jest.fn(), warning: jest.fn() };

const transCore = require('next-translate/lib/cjs/transCore').default;
const el = require('../../locales/el/common.json');
const missingKeys = [];
const tEl = transCore({
  config: {
    keySeparator: false,
    nsSeparator: false,
    defaultNS: 'common',
    logger: ({ i18nKey }) => missingKeys.push(i18nKey)
  },
  allNamespaces: { common: el },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});
jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: (...a) => tEl(...a) })
}));
jest.mock('sonner', () => ({
  toast: {
    success: (...a) => mockToast.success(...a),
    error: (...a) => mockToast.error(...a),
    warning: (...a) => mockToast.warning(...a)
  }
}));
// A refused save rejects inside the form's own submit handler, which nobody awaits: jest would
// fail the test for that rejection, so the handler the form gets here swallows it.
jest.mock('react-hook-form', () => {
  const real = jest.requireActual('react-hook-form');
  return {
    ...real,
    useForm: (...args) => {
      const form = real.useForm(...args);
      form.originalHandleSubmit = form.originalHandleSubmit || form.handleSubmit;
      form.handleSubmit = (onValid, onInvalid) => {
        const submit = form.originalHandleSubmit(onValid, onInvalid);
        return (event) => submit(event).catch(() => {});
      };
      return form;
    }
  };
});
jest.mock('next/router', () => ({
  useRouter: () => ({ push: () => {}, query: {} })
}));
// the real module signs tokens with a library that has no build jsdom can load
jest.mock('../store/User', () => ({
  ADMIN_ROLE: 'administrator',
  ROLES: ['administrator', 'renter']
}));
jest.mock('../config.js', () => ({
  __esModule: true,
  default: { BASE_PATH: '/landlord' }
}));
jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => (value) => String(value)
}));
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  setOrganizationId: () => {}
}));
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  updateOrganization: (...a) => mockSave(...a),
  createOrganization: (...a) => mockCreate(...a)
}));
// widgets that need a real browser
jest.mock('../components/organization/VoiceSamplesCard', () => ({
  __esModule: true,
  default: () => null
}));
jest.mock('../components/Link', () => ({
  __esModule: true,
  default: ({ children }) => <a>{children}</a>
}));
jest.mock('../components/ui/switch', () => ({
  Switch: ({ checked, onCheckedChange }) => (
    <input
      type="checkbox"
      checked={!!checked}
      onChange={(e) => onCheckedChange?.(e.target.checked)}
    />
  )
}));
jest.mock('../components/ui/select', () => {
  const Pass = ({ children }) => <div>{children}</div>;
  return {
    Select: Pass,
    SelectContent: Pass,
    SelectGroup: Pass,
    SelectItem: Pass,
    SelectTrigger: Pass,
    SelectValue: Pass
  };
});
jest.mock('../components/ConfirmDialog', () => ({
  __esModule: true,
  default: ({ open, data, onConfirm }) =>
    open ? (
      <button
        data-confirm
        onClick={() => Promise.resolve(onConfirm?.(data)).catch(() => {})}
      >
        confirm
      </button>
    ) : null
}));

// what the landlord reads: the texts of the sheet, and the sentences the screens had before
const UPDATING = 'Σφάλμα ενημέρωσης οργανισμού';
const CREATING = 'Σφάλμα δημιουργίας οργανισμού';
const NOT_SAVED = 'Η αλλαγή δεν αποθηκεύτηκε. Δοκιμάστε ξανά.';
const ME = 'dokimi.alfa@example.invalid';
const GREEK = 'Ο οργανισμός τροποποιήθηκε από άλλο παράθυρο. Φορτώστε ξανά τη σελίδα και δοκιμάστε πάλι.';
const answer = (status, el) => ({
  response: { status, data: { message: GREEK, ...(el === undefined ? {} : { el }) } }
});

const read = (...parts) =>
  fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8');
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
const lastToast = () => mockToast.error.mock.calls.at(-1)?.[0];

let container;
let root;
let queryClient;

async function mount(element) {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <StoreContext.Provider
          value={{
            user: { email: ME, role: 'administrator', firstName: 'ΔΟΚΙΜΗ', lastName: 'ΑΛΦΑ' },
            organization: {
              selected: { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', locale: 'el' },
              items: [],
              setSelected: () => {},
              setItems: () => {}
            }
          }}
        >
          {element}
        </StoreContext.Provider>
      </QueryClientProvider>
    );
  });
}
const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i += 1) await nextTask();
  });
const click = async (el) => {
  await act(async () => {
    el.click();
  });
  await settle();
};
const type = async (el, value) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype,
      'value'
    ).set.call(el, value);
    el.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
};
const submitButton = () => container.querySelector('button[type="submit"]');

// a key the Greek file lacks shows up on the screen as the bare English key
afterAll(() => expect([...new Set(missingKeys)]).toEqual([]));

beforeEach(() => {
  mockSave.mockReset();
  mockCreate.mockReset();
  Object.values(mockToast).forEach((f) => f.mockReset());
  jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  if (root) {
    await act(async () => root.unmount());
    document.body.removeChild(container);
    queryClient.clear();
    root = null;
  }
  jest.restoreAllMocks();
});

// ── what each save toasts when the server refuses it ─────────────────────────────────────
const organization = {
  _id: 'r1',
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  locale: 'el',
  currency: 'EUR',
  isCompany: false,
  members: [
    { email: ME, role: 'administrator', registered: true },
    { email: 'dokimi.vita@example.invalid', role: 'renter', registered: true }
  ],
  applications: [],
  contacts: [{ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', email: ME, phone1: '6900000000' }],
  addresses: [
    { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΑΘΗΝΑ', zipCode: '10000', country: 'Ελλάδα' }
  ],
  thirdParties: {}
};

// [name, how the screen is mounted, what makes it save, the mocked request,
//  the statuses it shows a server text for, what it says otherwise]
const screens = [
  [
    'the owner form (settings, save)',
    () => <LandlordForm organization={organization} />,
    async () => click(submitButton()),
    mockSave,
    [403, 409, 422],
    UPDATING
  ],
  [
    'the owner form (first access, create)',
    () => <LandlordForm organization={organization} firstAccess />,
    async () => click(submitButton()),
    mockCreate,
    [403, 409, 422],
    CREATING
  ],
  [
    'the billing form',
    () => <BillingForm organization={organization} />,
    async () => click(submitButton()),
    mockSave,
    [403, 409],
    UPDATING
  ],
  [
    'the third parties form',
    () => <ThirdPartiesForm organization={organization} />,
    async () => click(submitButton()),
    mockSave,
    [403, 409],
    UPDATING
  ],
  [
    'the collaborators page (a member removed)',
    () => <Members organization={{ ...organization }} />,
    async () => {
      await click(container.querySelector(
          `button[aria-label="${tEl('Delete')}"]:not([disabled])`
        ));
      await click(container.querySelector('button[data-confirm]'));
    },
    mockSave,
    [403, 409, 422],
    NOT_SAVED
  ]
];

describe.each(screens)(
  '%s: the server’s Greek text, or its own sentence',
  (name, element, trigger, request, statuses, fallback) => {
    const outcome = async (failure) => {
      request.mockRejectedValue(failure);
      await mount(element());
      await trigger();
      expect(request).toHaveBeenCalled();
      return lastToast();
    };

    it.each(statuses)('a marked %s: the text the server wrote', async (status) => {
      expect(await outcome(answer(status, true))).toBe(GREEK);
    });

    it('the same text without the mark: the screen’s own sentence', async () => {
      expect(await outcome(answer(statuses[0]))).toBe(fallback);
      expect(await outcome(answer(statuses[0], false))).toBe(fallback);
    });

    it.each([403, 404, 409, 422, 500].filter((s) => !statuses.includes(s)))(
      'a marked %s, which the screen does not list: its own sentence',
      async (status) => {
        expect(await outcome(answer(status, true))).toBe(fallback);
      }
    );

    it('a failure with no answer from the server: its own sentence', async () => {
      expect(await outcome(new Error('Network Error'))).toBe(fallback);
    });
  }
);

describe('the contracts page', () => {
  it('says one sentence for a refused change, and no longer «Error updating lease»', () => {
    const page = read('pages', '[organization]', 'settings', 'contracts', 'index.js');
    expect(page).toContain("toast.error(t('The change was not saved. Try again.'))");
    expect(page).not.toContain('Error updating lease');
  });
  it('the collaborators page no longer says «Error fetching members» for a save', () => {
    expect(read('components', 'organization', 'Members.js')).not.toContain(
      'Error fetching members'
    );
  });
});

// ── the third parties form: port and SMS country code (rule: only the sentence's own rule) ──
describe('the third parties form says why «Save» did nothing', () => {
  const PORT = 'Θύρα: από 1 έως 65535.';
  const CODE = 'Ο κωδικός χώρας SMS πρέπει να έχει τη μορφή +30 (το + και έως 4 ψηφία).';
  const smtp = {
    thirdParties: {
      smtp: { selected: true, port: 587, server: 'smtp.example.invalid', fromEmail: ME },
      smsGateway: { selected: true, countryCode: '+30', url: 'http://sms.example.invalid' }
    },
    contacts: [{ email: ME }]
  };
  const under = (id) => container.querySelector(`#${id}`)?.parentElement.textContent;

  async function submitWith(values, { text = [] } = {}) {
    await mount(<ThirdPartiesForm organization={{ ...organization, ...smtp }} />);
    for (const [id, value] of Object.entries(values)) {
      const input = container.querySelector(`#${id}`);
      if (text.includes(id)) input.type = 'text'; // a browser never lets a letter into a number box
      await type(input, value);
    }
    await click(submitButton());
  }

  it.each([['0'], ['70000'], ['-1'], ['65536']])(
    'port %s is outside 1 to 65535: the form refuses and says the range',
    async (port) => {
      await submitWith({ smtp_port: port });
      expect(under('smtp_port')).toContain(PORT);
      expect(mockSave).not.toHaveBeenCalled();
    }
  );

  it.each([['25.5'], ['587.25'], ['70000.5']])(
    'port %s is not a whole number: refused, and nothing is printed under the field',
    async (port) => {
      await submitWith({ smtp_port: port });
      expect(under('smtp_port')).toBe('Θύρα');
      expect(container.textContent).not.toMatch(/Expected|received|Number must/);
      expect(mockSave).not.toHaveBeenCalled();
    }
  );

  it('a port that is not a number: refused, and nothing is printed under the field', async () => {
    await submitWith({ smtp_port: 'abc' }, { text: ['smtp_port'] });
    expect(under('smtp_port')).toBe('Θύρα');
    expect(container.textContent).not.toMatch(/Expected|received|Number must/);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it.each([['1'], ['587'], ['65535']])('port %s is saved, with nothing under the field', async (port) => {
    mockSave.mockResolvedValue({ ...organization, ...smtp });
    await submitWith({ smtp_port: port });
    expect(under('smtp_port')).toBe('Θύρα');
    expect(mockSave).toHaveBeenCalledTimes(1);
  });

  it.each([['30'], ['+'], ['+12345'], ['+3a'], ['++30'], [' +30']])(
    'country code «%s» does not look like +30: refused, and the sentence is under the field',
    async (code) => {
      await submitWith({ smsCountryCode: code });
      expect(under('smsCountryCode')).toContain(CODE);
      expect(container.textContent).not.toMatch(/Invalid|Expected|received/);
      expect(mockSave).not.toHaveBeenCalled();
    }
  );

  it.each([['+30'], ['+1'], ['+1234'], ['']])(
    'country code «%s» is saved, with nothing under the field',
    async (code) => {
      mockSave.mockResolvedValue({ ...organization, ...smtp });
      await submitWith({ smsCountryCode: code });
      expect(under('smsCountryCode')).toBe('Κωδικός χώρας SMS');
      expect(mockSave).toHaveBeenCalledTimes(1);
    }
  );
});

// ── the third parties form: a failed save is toasted once, when it fails ─────────────────────
describe('the third parties form toasts a failed save once', () => {
  const smtp = { thirdParties: { smtp: { selected: true, port: 587, server: 'smtp.example.invalid', fromEmail: ME } }, contacts: [{ email: ME }] };
  const count = () => mockToast.error.mock.calls.length;

  it('typing, switching and a refused form add no toast; each failed request adds exactly one', async () => {
    mockSave.mockRejectedValue(answer(500));
    await mount(<ThirdPartiesForm organization={{ ...organization, ...smtp }} />);
    await click(submitButton());
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(count()).toBe(1);

    // the old failure is not said again by anything the landlord does next
    await type(container.querySelector('#smtp_server'), 'smtp2.example.invalid');
    await type(container.querySelector('#smtp_port'), '70000');
    expect(count()).toBe(1);
    await click(submitButton()); // the form refuses: no request
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(count()).toBe(1);
    await type(container.querySelector('#smtp_port'), '25.5');
    expect(count()).toBe(1);

    // a second failed request says it once more, and only once
    await type(container.querySelector('#smtp_port'), '587');
    await click(submitButton());
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(count()).toBe(2);
    await type(container.querySelector('#smtp_server'), 'smtp3.example.invalid');
    expect(count()).toBe(2);
  });

  it('what it says is the server’s Greek text when marked, else its own sentence', async () => {
    mockSave.mockRejectedValueOnce(answer(409, true));
    mockSave.mockRejectedValueOnce(answer(409));
    await mount(<ThirdPartiesForm organization={{ ...organization, ...smtp }} />);
    await click(submitButton());
    await click(submitButton());
    expect(mockToast.error.mock.calls.map((c) => c[0])).toEqual([GREEK, UPDATING]);
  });
});

// ── the payment window: the extra charge ─────────────────────────────────────────────────
describe('the payment window, the extra charge field', () => {
  const K1 = 'Η έκτακτη χρέωση πρέπει να είναι από 0,00 € έως 10.000.000,00 €.';
  const month = new Date();
  const rent = {
    _id: 'tenant-1',
    term: Number(
      `${month.getUTCFullYear()}${String(month.getUTCMonth() + 1).padStart(2, '0')}0100`
    ),
    month: month.getUTCMonth() + 1,
    year: month.getUTCFullYear(),
    _tenantVersion: 3,
    payments: []
  };

  // `values` maps the index of a draft to what is typed in its extra charge; the window
  // holds `drafts` drafts
  async function submitExtraCharges(values, { text = false, drafts = 1 } = {}) {
    const ref = React.createRef();
    await mount(<PaymentTabs ref={ref} rent={rent} onSubmit={() => {}} onError={() => {}} />);
    for (let i = 0; i < drafts; i += 1) {
      await click(container.querySelector('[data-cy="addNewPayment"]'));
    }
    for (const [index, value] of Object.entries(values)) {
      const open = [...container.querySelectorAll('button')].filter(
        (b) => b.textContent.trim() === tEl('Additional cost')
      )[Number(index)];
      await click(open);
      const input = container.querySelector(`[id="payments.${index}.extracharge"]`);
      if (text) input.type = 'text';
      await type(input, value);
    }
    await act(async () => {
      await ref.current.submit();
    });
    await settle();
  }
  const toasted = () => mockToast.error.mock.calls.map((c) => c[0]);

  it('a negative extra charge: refused, and the toast says the bounds', async () => {
    await submitExtraCharges({ 0: '-5' });
    expect(toasted()).toEqual([K1]);
  });

  it.each([[0], [1], [2]])(
    'a negative extra charge on draft %s of three: the same sentence, once',
    async (index) => {
      await submitExtraCharges({ [index]: '-5' }, { drafts: 3 });
      expect(toasted()).toEqual([K1]);
    }
  );

  it('two drafts with a bad extra charge: one toast', async () => {
    await submitExtraCharges({ 1: '-5', 2: '-1' }, { drafts: 3 });
    expect(toasted()).toEqual([K1]);
  });

  it('a value that is not a number, on any draft: refused, the box’s own sentence in the toast, never zod’s English', async () => {
    for (const index of [0, 1]) {
      mockToast.error.mockReset();
      await submitExtraCharges({ [index]: 'abc' }, { text: true, drafts: 2 });
      // NUMBERBOX-2 repair 1: the refused box's sentence, as under the box («Μη έγκυρη μορφή»)
      expect(toasted()).toEqual([tEl('Invalid format')]);
      expect(JSON.stringify(toasted())).not.toMatch(/Expected|received|nan/i);
      await act(async () => root.unmount());
      document.body.removeChild(container);
      root = null;
    }
  });

  it('a valid extra charge: no refusal on the form', async () => {
    await submitExtraCharges({ 0: '12.5' });
    expect(toasted()).not.toContain(K1);
  });
});
