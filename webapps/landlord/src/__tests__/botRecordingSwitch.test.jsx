/**
 * @jest-environment jsdom
 */
// ORDER EXEC-1b-B2 — the bot's switch in Settings (S1, S2) and the commands list (S3 to S5), in
// the Greek the landlord approved. The real form and the real list are mounted over the real Greek
// file and the real `t` of next-translate; only the requests and the widgets that need a browser
// are replaced. What is asserted: the request the form sends (today's, plus the one key while the
// Telegram section is on), that the list follows the SAVED switch and never the unsaved toggle,
// and each row's pill by the answer's `executionState`. Synthetic data only.
// ORDER EXEC-1b-B3 (C below): the switch saves itself when it is flipped, with the request the form
// builds for the organisation as stored but for its Telegram part; the other sections' edits are
// neither sent nor lost; a failure puts it back; one request at a time.
import 'moment/locale/el';
import moment from 'moment';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LuAlertTriangle, LuCheck, LuTimer, LuUndo2, LuX } from 'react-icons/lu';
import { StoreContext } from '../store';
import ThirdPartiesForm from '../components/organization/ThirdPartiesForm';
import VoiceSamplesCard from '../components/organization/VoiceSamplesCard';

global.IS_REACT_ACT_ENVIRONMENT = true;
moment.locale('el');
// react-dom/server needs the encoder jsdom does not give: loaded once it is there
global.TextEncoder = global.TextEncoder || require('util').TextEncoder;
const renderToStaticMarkup = (element) => require('react-dom/server').renderToStaticMarkup(element);

const mockSave = jest.fn();
const mockSamples = jest.fn();
const mockToast = { error: jest.fn() };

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
// a refused save rejects inside the form's own submit handler, which nobody awaits: the handler
// the form gets here swallows it (as in sfSettingsRefusals.test.js)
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
jest.mock('sonner', () => ({ toast: { success() {}, error: (...a) => mockToast.error(...a), warning() {} } }));
jest.mock('next/router', () => ({ useRouter: () => ({ push: () => {}, query: {} }) }));
jest.mock('../config.js', () => ({ __esModule: true, default: { BASE_PATH: '/landlord' } }));
jest.mock('../utils/fetch', () => ({ apiFetcher: () => ({}), setOrganizationId: () => {} }));
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  updateOrganization: (...a) => mockSave(...a),
  fetchVoiceSamples: (...a) => mockSamples(...a)
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) => `${Number(value).toFixed(2).replace('.', ',')} €`
}));
jest.mock('../components/Link', () => ({ __esModule: true, default: ({ children }) => <a>{children}</a> }));
// a switch a test can press without a browser: a checkbox that keeps the id the form gives it
jest.mock('../components/ui/switch', () => ({
  Switch: ({ id, checked, onCheckedChange, disabled }) => (
    <input type="checkbox" id={id} checked={!!checked} disabled={!!disabled} onChange={(e) => onCheckedChange?.(e.target.checked)} />
  )
}));

// the approved texts, character for character
const S1 = 'Καταχώρηση καταβολών ενοικίου από το bot';
const S2 =
  'Όταν είναι ενεργό, μια καταβολή ενοικίου που επιβεβαιώνετε στο Telegram καταχωρείται στα Ενοίκια. Όταν είναι ανενεργό, οι εντολές καταγράφονται μόνο ως δείγματα.';
const S3 = 'Εντολές στο bot';
const S4 =
  'Οι καταβολές ενοικίου που επιβεβαιώνετε καταχωρούνται στα Ενοίκια. Οι υπόλοιπες εντολές καταγράφονται ως δείγματα.';
const TODAY_TITLE = 'Φωνητικές εντολές (δοκιμαστική λειτουργία)';
const TODAY_HELPER =
  'Οι εντολές που στέλνετε στο bot καταγράφονται ως δείγματα επικύρωσης. Καμία καταβολή δεν καταχωρείται αυτόματα σε αυτή τη φάση.';
const FOOTER = 'Δείγματα: 6 · Επικυρωμένα: 5 · Σωστά με το πολύ μία διόρθωση: 5/5';

const ME = 'dokimi.alfa@example.invalid';
const baseOrganization = {
  _id: 'r1',
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  locale: 'el',
  currency: 'EUR',
  isCompany: false,
  members: [{ email: ME, role: 'administrator', registered: true }],
  applications: [],
  contacts: [{ name: 'ΔΟΚΙΜΗ ΑΛΦΑ', email: ME, phone1: '6900000000' }],
  addresses: [{ street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΑΘΗΝΑ', zipCode: '10000', country: 'Ελλάδα' }]
};
const withTelegram = (telegram) => ({
  ...baseOrganization,
  thirdParties: { telegram: { selected: true, botToken: '**********', adminChatId: '777', ...telegram } }
});

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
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
            user: { email: ME, role: 'administrator' },
            organization: { selected: { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', locale: 'el' }, items: [], setSelected: () => {}, setItems: () => {} }
          }}
        >
          {element}
        </StoreContext.Provider>
      </QueryClientProvider>
    );
  });
  await settle();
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
const submit = () => click(container.querySelector('button[type="submit"]'));
const recordSwitch = () => container.querySelector('#telegramRecordRentPayments');
/** The switch of a section, found by the section's title. */
const sectionSwitch = (title) =>
  [...container.querySelectorAll('div.text-xl')].find((d) => d.textContent === title).parentElement.querySelector('input');
const sentTelegram = () => mockSave.mock.calls.at(-1)[0].thirdParties.telegram;
const card = () => container.querySelector('[data-cy=voiceSamplesCard]');
const cardLines = () => [...card().children].slice(0, 2).map((d) => d.textContent);
const byId = (id) => container.querySelector(`[id="${id}"]`);
const type = async (input, value) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await settle();
};
const addMailbox = () => click([...container.querySelectorAll('button')].find((b) => b.textContent === '+ Προσθήκη γραμματοκιβωτίου'));

// the settings page around the form: it gives the form the organisation it fetched; `refetch` is
// that fetch again after a save (the page's own re-sync)
let setPageOrganization;
function SettingsPage({ initial }) {
  const [organization, setOrganization] = React.useState(initial);
  setPageOrganization = setOrganization;
  return <ThirdPartiesForm organization={organization} />;
}
const refetch = async (organization) => {
  await act(async () => setPageOrganization(organization));
  await settle();
};

// what the server answers a save with: the organisation as stored, a new version, secrets masked
const MASK = '**********';
const SECRETS = ['appPassword', 'password', 'apiKey', 'keyId', 'applicationKey', 'botToken', 'clientSecret', 'refreshToken'];
const asStored = (part) =>
  Object.fromEntries(
    Object.entries(part)
      .filter(([k]) => !k.endsWith('Updated'))
      .map(([k, v]) => [k, SECRETS.includes(k) && v ? MASK : v])
  );
const answerOf = (sent) => ({
  ...sent,
  __v: (sent.__v || 0) + 1,
  thirdParties: Object.fromEntries(
    Object.entries(sent.thirdParties || {}).map(([k, v]) => [k, v === null ? null : Array.isArray(v) ? v.map(asStored) : asStored(v)])
  )
});

// an organisation shaped like the landlord's: every section on (e-mail by Gmail, B2, SMS, Telegram,
// a mailbox reader), the bot's switch as given
const everySectionOn = (telegram = {}) => ({
  ...baseOrganization,
  __v: 1,
  thirdParties: {
    gmail: { selected: true, email: 'apostoleas@example.invalid', appPassword: MASK, fromEmail: ME, replyToEmail: ME },
    b2: { keyId: MASK, applicationKey: MASK, endpoint: 'https://s3.example.invalid', bucket: 'dokimi-alfa' },
    smsGateway: { selected: true, url: 'https://sms.example.invalid', username: 'dokimi', password: MASK, countryCode: '+30' },
    telegram: { selected: true, botToken: MASK, adminChatId: '777', ...telegram },
    mailReaders: [{ provider: 'gmail', email: 'anagnostis@example.invalid', clientId: 'c1', clientSecret: MASK, refreshToken: MASK, label: 'ΔΟΚΙΜΗ' }]
  }
});
// the body an untouched form's «Αποθήκευση» sends for everySectionOn(), written out: the stored values,
// every «…Updated» false, B2 with its keys (never null)
const untouchedBody = (recordRentPayments) => ({
  ...everySectionOn(),
  thirdParties: {
    gmail: { selected: true, email: 'apostoleas@example.invalid', appPassword: MASK, appPasswordUpdated: false, fromEmail: ME, replyToEmail: ME },
    smtp: { selected: false, server: '', port: 25, secure: false, authentication: true, username: '', password: '', passwordUpdated: false, fromEmail: ME, replyToEmail: ME },
    mailgun: { selected: false, apiKey: '', apiKeyUpdated: false, domain: '', fromEmail: ME, replyToEmail: ME },
    b2: { keyId: MASK, applicationKey: MASK, keyIdUpdated: false, applicationKeyUpdated: false, endpoint: 'https://s3.example.invalid', bucket: 'dokimi-alfa' },
    smsGateway: { selected: true, url: 'https://sms.example.invalid', username: 'dokimi', password: MASK, passwordUpdated: false, countryCode: '+30' },
    telegram: { selected: true, botToken: MASK, botTokenUpdated: false, adminChatId: '777', recordRentPayments },
    mailReaders: [{ provider: 'gmail', email: 'anagnostis@example.invalid', clientId: 'c1', clientSecret: MASK, refreshToken: MASK, label: 'ΔΟΚΙΜΗ', clientSecretUpdated: false, refreshTokenUpdated: false }]
  }
});

afterAll(() => expect([...new Set(missingKeys)]).toEqual([]));
beforeEach(() => {
  mockSave.mockReset();
  mockToast.error.mockReset();
  mockSave.mockImplementation(async (o) => o);
  mockSamples.mockReset();
  mockSamples.mockResolvedValue({ items: [], stats: { total: 0, validated: 0, rejected: 0, abandoned: 0, validatedLe1: 0 } });
});
async function unmount() {
  if (root) {
    await act(async () => root.unmount());
    document.body.removeChild(container);
    queryClient.clear();
    root = null;
  }
}
/** A reload: the page mounted again, from what is stored. */
async function remount(element) {
  await unmount();
  await mount(element);
}
afterEach(unmount);

// ── A. the switch in the form ─────────────────────────────────────────────────────────────
describe('A: the switch in the Telegram section (S1, S2)', () => {
  it('after «Chat ID διαχειριστή» and before the commands list: the row S1 with its switch, then S2', async () => {
    await mount(<ThirdPartiesForm organization={withTelegram({})} />);
    const label = container.querySelector('label[for="telegramRecordRentPayments"]');
    expect(label.textContent).toBe(S1);
    expect(label.parentElement.querySelector('#telegramRecordRentPayments')).not.toBeNull();
    expect(label.parentElement.nextElementSibling.textContent).toBe(S2);
    const order = [
      container.querySelector('#telegramAdminChatId'),
      recordSwitch(),
      card()
    ];
    for (let i = 1; i < order.length; i++) {
      // eslint-disable-next-line no-bitwise
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
  });

  it.each([
    ['absent', {}, false],
    ['false', { recordRentPayments: false }, false],
    ['the text «true»', { recordRentPayments: 'true' }, false],
    ['true', { recordRentPayments: true }, true]
  ])('stored %s: the switch shows %p', async (_n, telegram, on) => {
    await mount(<ThirdPartiesForm organization={withTelegram(telegram)} />);
    expect(recordSwitch().checked).toBe(on);
  });

  it('a form in which nothing was touched: today\'s request plus the one key', async () => {
    await mount(<ThirdPartiesForm organization={withTelegram({})} />);
    await submit();
    expect(mockSave).toHaveBeenCalledTimes(1);
    const sent = mockSave.mock.calls[0][0];
    expect(sent.thirdParties).toEqual({
      gmail: { selected: false },
      smtp: { selected: false },
      mailgun: { selected: false },
      b2: null,
      smsGateway: { selected: false },
      telegram: { selected: true, botToken: '**********', botTokenUpdated: false, adminChatId: '777', recordRentPayments: false },
      mailReaders: []
    });
    const { thirdParties, ...rest } = sent;
    const { thirdParties: _stored, ...organization } = withTelegram({});
    expect(rest).toEqual(organization);
  });

  it('stored true and nothing touched: true is sent', async () => {
    await mount(<ThirdPartiesForm organization={withTelegram({ recordRentPayments: true })} />);
    await submit();
    expect(sentTelegram().recordRentPayments).toBe(true);
  });

  // (EXEC-1b-B3) was: the toggle moved and only «Αποθήκευση» sent it; now each flip is a save of its own
  it('turned on, then off: each flip sends what the switch shows, as a boolean; «Αποθήκευση» too', async () => {
    await mount(<ThirdPartiesForm organization={withTelegram({})} />);
    await click(recordSwitch());
    expect(recordSwitch().checked).toBe(true);
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(sentTelegram()).toEqual({ selected: true, botToken: '**********', botTokenUpdated: false, adminChatId: '777', recordRentPayments: true });
    await submit();
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(sentTelegram()).toEqual({ selected: true, botToken: '**********', botTokenUpdated: false, adminChatId: '777', recordRentPayments: true });
    await click(recordSwitch());
    expect(mockSave).toHaveBeenCalledTimes(3);
    expect(sentTelegram().recordRentPayments).toBe(false);
    await submit();
    expect(sentTelegram().recordRentPayments).toBe(false);
  });

  it('the Telegram section off: the request is today\'s (the server keeps the stored switch)', async () => {
    await mount(<ThirdPartiesForm organization={withTelegram({ recordRentPayments: true })} />);
    await click(sectionSwitch('Ειδοποιήσεις Telegram'));
    expect(recordSwitch()).toBeNull();
    await submit();
    expect(sentTelegram()).toEqual({ selected: false });
  });

  it('the section turned on again: the stored switch is back', async () => {
    await mount(<ThirdPartiesForm organization={withTelegram({ recordRentPayments: true })} />);
    await click(sectionSwitch('Ειδοποιήσεις Telegram'));
    await click(sectionSwitch('Ειδοποιήσεις Telegram'));
    expect(recordSwitch().checked).toBe(true);
  });
});

// ── B. the list follows the SAVED switch ──────────────────────────────────────────────────
describe('B: the list\'s title and helper follow the saved switch, never the unsaved toggle', () => {
  // (EXEC-1b-B3) was: the toggle turned and not saved changed nothing; now the flip IS the save
  it('stored off: today\'s title and helper; the switch flipped on: saved, and the list follows the answer', async () => {
    await mount(<ThirdPartiesForm organization={withTelegram({})} />);
    expect(cardLines()).toEqual([TODAY_TITLE, TODAY_HELPER]);
    await click(recordSwitch());
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(cardLines()).toEqual([S3, S4]);
  });

  it('stored on: S3 and S4; the switch flipped off: saved, and the list follows the answer', async () => {
    await mount(<ThirdPartiesForm organization={withTelegram({ recordRentPayments: true })} />);
    expect(cardLines()).toEqual([S3, S4]);
    await click(recordSwitch());
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(cardLines()).toEqual([TODAY_TITLE, TODAY_HELPER]);
  });

  it('stored as the text «true»: today\'s title', async () => {
    await mount(<ThirdPartiesForm organization={withTelegram({ recordRentPayments: 'true' })} />);
    expect(cardLines()).toEqual([TODAY_TITLE, TODAY_HELPER]);
  });

  // (R5) the list says what the save's ANSWER holds, whether or not the organisations are
  // fetched again (here they are not: the form keeps the organisation it was given)
  it('saved off, the answer holds false: today\'s title at once', async () => {
    mockSave.mockImplementation(async (o) => ({
      ...o,
      thirdParties: { ...o.thirdParties, telegram: { selected: true, adminChatId: '777', recordRentPayments: false } }
    }));
    await mount(<ThirdPartiesForm organization={withTelegram({ recordRentPayments: true })} />);
    expect(cardLines()).toEqual([S3, S4]);
    await click(recordSwitch());
    await submit();
    expect(sentTelegram().recordRentPayments).toBe(false);
    expect(cardLines()).toEqual([TODAY_TITLE, TODAY_HELPER]);
  });

  it('saved on, the answer holds true: S3 and S4 at once', async () => {
    mockSave.mockImplementation(async (o) => ({
      ...o,
      thirdParties: { ...o.thirdParties, telegram: { selected: true, adminChatId: '777', recordRentPayments: true } }
    }));
    await mount(<ThirdPartiesForm organization={withTelegram({})} />);
    await click(recordSwitch());
    await submit();
    expect(cardLines()).toEqual([S3, S4]);
  });

  it('the answer, not the request: an answer that holds false keeps today\'s title', async () => {
    mockSave.mockImplementation(async (o) => ({
      ...o,
      thirdParties: { ...o.thirdParties, telegram: { selected: true, adminChatId: '777' } }
    }));
    await mount(<ThirdPartiesForm organization={withTelegram({})} />);
    await click(recordSwitch());
    await submit();
    expect(sentTelegram().recordRentPayments).toBe(true);
    expect(cardLines()).toEqual([TODAY_TITLE, TODAY_HELPER]);
  });

  it('a refused save changes nothing of the list', async () => {
    mockSave.mockRejectedValue({ response: { status: 409, data: {} } });
    await mount(<ThirdPartiesForm organization={withTelegram({ recordRentPayments: true })} />);
    await click(recordSwitch());
    await submit();
    expect(cardLines()).toEqual([S3, S4]);
  });
});

// ── C. the switch saves itself when it is flipped (EXEC-1b-B3) ─────────────────────────────────────
// The answer of a save is what the server would store (answerOf); the page fetches the organisations
// again after it (refetch) and the form re-syncs to them.
describe('C: the flip of the bot\'s switch is a save of its own', () => {
  beforeEach(() => mockSave.mockImplementation(async (o) => answerOf(o)));

  it('(1) on, nothing else touched: one request, the untouched «Αποθήκευση» body with true; off again: the same with false', async () => {
    await mount(<SettingsPage initial={everySectionOn()} />);
    await submit(); // what an untouched «Αποθήκευση» sends
    expect(mockSave.mock.calls[0][0]).toEqual(untouchedBody(false));
    await remount(<SettingsPage initial={everySectionOn()} />);
    mockSave.mockClear();

    await click(recordSwitch());
    expect(mockSave).toHaveBeenCalledTimes(1);
    const on = mockSave.mock.calls[0][0];
    expect(on).toEqual(untouchedBody(true));
    expect(recordSwitch().checked).toBe(true);
    expect(cardLines()).toEqual([S3, S4]);
    await refetch(answerOf(on));
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(recordSwitch().checked).toBe(true);

    // a reload: the page as stored
    await remount(<SettingsPage initial={answerOf(on)} />);
    expect(recordSwitch().checked).toBe(true);
    expect(cardLines()).toEqual([S3, S4]);

    await click(recordSwitch());
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(mockSave.mock.calls[1][0]).toEqual({ ...untouchedBody(false), __v: 2 });
    expect(recordSwitch().checked).toBe(false);
    expect(cardLines()).toEqual([TODAY_TITLE, TODAY_HELPER]);
  });

  it('(2) edits typed in OTHER sections: not in the flip\'s request, still in their fields after the answer, then sent by «Αποθήκευση»', async () => {
    await mount(<SettingsPage initial={everySectionOn()} />);
    await type(byId('gmail_email'), 'allos@example.invalid');
    await type(byId('gmail_appPassword'), 'neos-kodikos');
    await addMailbox();
    await type(byId('mailReaders.1.email'), 'deuteros@example.invalid');
    await click(sectionSwitch('Backblaze B2 Cloud Storage')); // off: a save would erase its keys
    expect(byId('keyId')).toBeNull();

    await click(recordSwitch());
    expect(mockSave).toHaveBeenCalledTimes(1);
    const flip = mockSave.mock.calls[0][0];
    expect(flip).toEqual(untouchedBody(true));

    await refetch(answerOf(flip));
    expect(recordSwitch().checked).toBe(true);
    expect(byId('gmail_email').value).toBe('allos@example.invalid');
    expect(byId('gmail_appPassword').value).toBe('neos-kodikos');
    expect(byId('mailReaders.1.email').value).toBe('deuteros@example.invalid');
    expect(sectionSwitch('Backblaze B2 Cloud Storage').checked).toBe(false);
    expect(mockSave).toHaveBeenCalledTimes(1);

    await submit();
    expect(mockSave).toHaveBeenCalledTimes(2);
    const saved = mockSave.mock.calls[1][0];
    expect(saved.__v).toBe(2);
    expect(saved.thirdParties.gmail).toEqual({
      selected: true, email: 'allos@example.invalid', appPassword: 'neos-kodikos', appPasswordUpdated: true, fromEmail: ME, replyToEmail: ME
    });
    expect(saved.thirdParties.b2).toBeNull();
    expect(saved.thirdParties.mailReaders.map((r) => r.email)).toEqual(['anagnostis@example.invalid', 'deuteros@example.invalid']);
    expect(saved.thirdParties.telegram).toEqual(untouchedBody(true).thirdParties.telegram);
  });

  it('(2) an edit typed while the request is on its way is kept too', async () => {
    let answer;
    mockSave.mockImplementationOnce((o) => new Promise((resolve) => { answer = () => resolve(answerOf(o)); }));
    await mount(<SettingsPage initial={everySectionOn()} />);
    await click(recordSwitch());
    await type(byId('smsUsername'), 'allos');
    await act(async () => answer());
    await settle();
    await refetch(answerOf(mockSave.mock.calls[0][0]));
    expect(byId('smsUsername').value).toBe('allos');
    expect(mockSave.mock.calls[0][0]).toEqual(untouchedBody(true));
  });

  it('(3) the Telegram fields edited and not saved: the flip sends them as the form shows them; then as stored', async () => {
    await mount(<SettingsPage initial={everySectionOn()} />);
    await type(byId('telegramBotToken'), '123456:NEW');
    await type(byId('telegramAdminChatId'), '888');
    await click(recordSwitch());
    const flip = mockSave.mock.calls[0][0];
    expect(flip).toEqual({
      ...untouchedBody(true),
      thirdParties: {
        ...untouchedBody(true).thirdParties,
        telegram: { selected: true, botToken: '123456:NEW', botTokenUpdated: true, adminChatId: '888', recordRentPayments: true }
      }
    });
    await refetch(answerOf(flip));
    // the Telegram part was saved: it shows the stored one (the token masked), not the typed secret
    expect(byId('telegramBotToken').value).toBe(MASK);
    expect(byId('telegramAdminChatId').value).toBe('888');
    await submit();
    expect(sentTelegram()).toEqual({ selected: true, botToken: MASK, botTokenUpdated: false, adminChatId: '888', recordRentPayments: true });
  });

  it('(3) the section just turned on and not saved: the flip sends it on', async () => {
    await mount(<SettingsPage initial={everySectionOn({ selected: false, botToken: '' })} />);
    expect(recordSwitch()).toBeNull();
    await click(sectionSwitch('Ειδοποιήσεις Telegram'));
    await click(recordSwitch());
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(sentTelegram()).toEqual({ selected: true, botToken: '', botTokenUpdated: false, adminChatId: '777', recordRentPayments: true });
  });

  it.each([
    ['409 from a save made elsewhere', () => ({ response: { status: 409, data: { message: 'Ο οργανισμός τροποποιήθηκε από άλλο παράθυρο. Φορτώστε ξανά τη σελίδα και δοκιμάστε πάλι.', el: true } } })],
    ['403', () => ({ response: { status: 403, data: { message: 'Ο ρόλος σας δεν επιτρέπει αυτή την αλλαγή.', el: true } } })],
    ['a dropped connection', () => Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' })]
  ])('(4) %s: the switch back, the message of a failed «Αποθήκευση», nothing else changed; the next flip works', async (_n, failure) => {
    await mount(<SettingsPage initial={everySectionOn()} />);
    await type(byId('gmail_email'), 'allos@example.invalid');
    mockSave.mockRejectedValueOnce(failure());
    await click(recordSwitch());
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(recordSwitch().checked).toBe(false);
    expect(recordSwitch().disabled).toBe(false);
    expect(cardLines()).toEqual([TODAY_TITLE, TODAY_HELPER]);
    expect(byId('gmail_email').value).toBe('allos@example.invalid');
    expect(mockToast.error).toHaveBeenCalledTimes(1);
    const said = mockToast.error.mock.calls[0][0];

    mockSave.mockRejectedValueOnce(failure());
    await submit();
    expect(mockToast.error).toHaveBeenCalledTimes(2);
    expect(said).toBe(mockToast.error.mock.calls[1][0]);

    await click(recordSwitch());
    expect(mockSave).toHaveBeenCalledTimes(3);
    expect(sentTelegram().recordRentPayments).toBe(true);
    expect(recordSwitch().checked).toBe(true);
    expect(cardLines()).toEqual([S3, S4]);
    expect(mockToast.error).toHaveBeenCalledTimes(2);
  });

  it('(5) two quick flips: one request at a time; the second is built on the first one\'s answer', async () => {
    let answer;
    mockSave.mockImplementationOnce((o) => new Promise((resolve) => { answer = () => resolve(answerOf(o)); }));
    await mount(<SettingsPage initial={everySectionOn()} />);
    await click(recordSwitch());
    expect(recordSwitch().checked).toBe(true);
    await click(recordSwitch()); // while the first is on its way
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(recordSwitch().checked).toBe(true);
    await act(async () => answer());
    await settle();
    // flipped again before the page has fetched the organisations again: on the answer's version,
    // not on the copy the server would refuse with a 409
    await click(recordSwitch());
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(mockSave.mock.calls[1][0]).toEqual({ ...untouchedBody(false), __v: 2 });
    expect(recordSwitch().checked).toBe(false);
    expect(cardLines()).toEqual([TODAY_TITLE, TODAY_HELPER]);
  });

  it('(6) «Αποθήκευση» with edits: its request as before, and the form re-syncs to the stored organisation as before', async () => {
    await mount(<SettingsPage initial={everySectionOn()} />);
    await type(byId('gmail_appPassword'), 'neos-kodikos');
    await type(byId('smsUrl'), 'https://sms2.example.invalid');
    await submit();
    const saved = mockSave.mock.calls[0][0];
    expect(saved).toEqual({
      ...untouchedBody(false),
      thirdParties: {
        ...untouchedBody(false).thirdParties,
        gmail: { ...untouchedBody(false).thirdParties.gmail, appPassword: 'neos-kodikos', appPasswordUpdated: true },
        smsGateway: { ...untouchedBody(false).thirdParties.smsGateway, url: 'https://sms2.example.invalid' }
      }
    });
    await refetch(answerOf(saved));
    expect(byId('gmail_appPassword').value).toBe(MASK);
    expect(byId('smsUrl').value).toBe('https://sms2.example.invalid');
  });

  it('(6) a flip whose re-sync never came (the fetch failed), then «Αποθήκευση»: that save re-syncs as before', async () => {
    await mount(<SettingsPage initial={everySectionOn()} />);
    await click(recordSwitch()); // answered; the page does not fetch the organisations again
    await type(byId('gmail_appPassword'), 'neos-kodikos');
    await submit();
    await refetch(answerOf(mockSave.mock.calls[1][0]));
    expect(byId('gmail_appPassword').value).toBe(MASK);
  });
});

// ── B. a row's pill by `executionState` ───────────────────────────────────────────────────
const row = (over) => ({
  _id: over.id,
  createdDate: '2026-12-23T17:27:00.000Z',
  intent: 'rentPayment',
  personName: 'ΔΟΚΙΜΗ ΚΑΠΠΑ',
  amount: 100,
  month: 12,
  corrections: 0,
  outcome: 'validated',
  firstSource: 'text',
  ...over
});
const ROWS = [
  row({ id: 'a1', executionState: 'recorded' }),
  row({ id: 'a2', executionState: 'already' }),
  row({ id: 'a3', executionState: 'refused' }),
  row({ id: 'a4', executionState: 'unknown' }),
  row({ id: 'a5', intent: 'commonChargesPayment', amount: 50 }),
  row({ id: 'a6', outcome: 'abandoned', amount: 30 })
];
const STATS = { total: 6, validated: 5, rejected: 0, abandoned: 1, validatedLe1: 5 };
const svg = (Icon) => renderToStaticMarkup(<Icon className="size-3" />);
// the variant of a pill, read from the colour class it gives (badge.js)
const VARIANT_CLASS = { paid: 'bg-olive-tint', overdue: 'bg-oxide-tint', archived: 'bg-stone' };

function renderCard(props, items = ROWS, stats = STATS) {
  const client = new QueryClient();
  client.setQueryData(['voiceSamples'], { items, stats });
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <VoiceSamplesCard {...props} />
    </QueryClientProvider>
  );
  return host;
}
const pills = (host) =>
  [...host.querySelectorAll('[data-cy=voiceSampleRow]')].map((r) => {
    const pill = r.lastElementChild;
    return {
      text: pill.textContent,
      variant: Object.keys(VARIANT_CLASS).find((v) => pill.className.split(' ').includes(VARIANT_CLASS[v])),
      glyph: pill.querySelector('svg').outerHTML
    };
  });

describe('B: a row\'s pill by the answer\'s executionState (S5); a rehearsal row as today', () => {
  it.each([[true], [false]])('saved switch %p: the same pills, the same footer', (on) => {
    const host = renderCard({ recordRentPayments: on });
    expect(pills(host)).toEqual([
      { text: 'Καταχωρήθηκε', variant: 'paid', glyph: svg(LuCheck) },
      { text: 'Καταχωρήθηκε', variant: 'paid', glyph: svg(LuCheck) },
      { text: 'Δεν καταχωρήθηκε', variant: 'overdue', glyph: svg(LuX) },
      { text: 'Προς έλεγχο', variant: 'archived', glyph: svg(LuAlertTriangle) },
      { text: 'Επικυρώθηκε', variant: 'paid', glyph: svg(LuCheck) },
      { text: 'Εγκαταλείφθηκε', variant: 'archived', glyph: svg(LuTimer) }
    ]);
    expect(host.querySelector('[data-cy=voiceSamplesCard]').lastElementChild.lastElementChild.textContent).toBe(FOOTER);
  });

  // (EXEC-2) a payment taken back from the chat
  it('executionState «undone»: «Αναιρέθηκε», the archived look with the undo glyph', () => {
    const host = renderCard({ recordRentPayments: true }, [row({ id: 'e1', executionState: 'undone' }), row({ id: 'e2', executionState: 'recorded' })]);
    expect(pills(host)).toEqual([
      { text: 'Αναιρέθηκε', variant: 'archived', glyph: svg(LuUndo2) },
      { text: 'Καταχωρήθηκε', variant: 'paid', glyph: svg(LuCheck) }
    ]);
    const en = require('../../locales/en/common.json');
    for (const lang of ['en', 'el', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR']) {
      const dict = require(`../../locales/${lang}/common.json`);
      const keys = Object.keys(dict);
      // beside «Recorded», in every language
      expect({ lang, next: keys[keys.indexOf('Recorded') + 1], has: !!dict.Undone }).toEqual({ lang, next: 'Undone', has: true });
    }
    expect(en.Undone).toBe('Undone');
  });

  it('a row without executionState keeps today\'s pill for each outcome', () => {
    const host = renderCard({ recordRentPayments: true }, [
      row({ id: 'b1' }),
      row({ id: 'b2', outcome: 'rejected' }),
      row({ id: 'b3', outcome: 'abandoned' })
    ]);
    expect(pills(host).map((p) => [p.text, p.variant])).toEqual([
      ['Επικυρώθηκε', 'paid'],
      ['Απορρίφθηκε', 'overdue'],
      ['Εγκαταλείφθηκε', 'archived']
    ]);
  });

  // (R4) a value named like an inherited property is no state and no outcome: the fallback
  it.each([['constructor'], ['toString'], ['__proto__'], ['hasOwnProperty']])(
    'executionState or outcome «%s»: the fallback pill, not a crash',
    (name) => {
      const host = renderCard({ recordRentPayments: true }, [
        row({ id: 'd1', executionState: name }),
        row({ id: 'd2', executionState: name, outcome: 'rejected' }),
        row({ id: 'd3', outcome: name })
      ]);
      expect(pills(host)).toEqual([
        { text: 'Επικυρώθηκε', variant: 'paid', glyph: svg(LuCheck) },
        { text: 'Απορρίφθηκε', variant: 'overdue', glyph: svg(LuX) },
        { text: 'Εγκαταλείφθηκε', variant: 'archived', glyph: svg(LuTimer) }
      ]);
    }
  );

  it('the rest of a row is as today', () => {
    const host = renderCard({ recordRentPayments: true }, [row({ id: 'c1', executionState: 'recorded', corrections: 1 })]);
    const r = host.querySelector('[data-cy=voiceSampleRow]');
    expect(r.children[1].textContent).toBe('Καταβολή ενοικίου — ΔΟΚΙΜΗ ΚΑΠΠΑ, 100,00 €, Δεκέμβριος · 1 διόρθωση');
  });

  it.each([
    [true, S3, S4],
    [false, TODAY_TITLE, TODAY_HELPER],
    [undefined, TODAY_TITLE, TODAY_HELPER]
  ])('recordRentPayments %p: the title and the helper', (on, title, helper) => {
    const c = renderCard({ recordRentPayments: on }).querySelector('[data-cy=voiceSamplesCard]');
    expect([c.children[0].textContent, c.children[1].textContent]).toEqual([title, helper]);
  });
});

// ── D. the six languages ──────────────────────────────────────────────────────────────────
describe('D: the keys of this order in all six languages', () => {
  const KEYS = {
    'Record rent payments from the bot': S1,
    'When on, a rent payment you confirm in Telegram is recorded in Rents. When off, commands are recorded only as samples.': S2,
    'Bot commands': S3,
    'The rent payments you confirm are recorded in Rents. Other commands are recorded as samples.': S4,
    Recorded: 'Καταχωρήθηκε',
    'Not recorded': 'Δεν καταχωρήθηκε',
    'To check': 'Προς έλεγχο'
  };
  it('Greek as approved; every language has every key', () => {
    for (const [k, v] of Object.entries(KEYS)) expect({ k, v: el[k] }).toEqual({ k, v });
    for (const lang of ['en', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR']) {
      const dict = require(`../../locales/${lang}/common.json`);
      for (const k of Object.keys(KEYS)) expect({ lang, k, has: typeof dict[k] === 'string' && dict[k].length > 0 }).toEqual({ lang, k, has: true });
    }
  });
});
