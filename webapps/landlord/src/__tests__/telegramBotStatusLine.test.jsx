/**
 * @jest-environment jsdom
 */
// ORDER ALIVE, A2 — the ONE line under «Chat ID διαχειριστή» in Settings › Third-parties: its five
// states in the Greek the owner approved, with the app's marks and colours, for the SAVED settings
// only (never for an unsaved switch), read again while the page is open, and nothing for Telegram
// off or an answer it cannot read. The real form, the real line and the real Greek file; only the
// requests are replaced. Synthetic data only.
import 'moment/locale/el';
import moment from 'moment';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StoreContext } from '../store';
import ThirdPartiesForm from '../components/organization/ThirdPartiesForm';
import TelegramBotStatus, { telegramStatusLine } from '../components/organization/TelegramBotStatus';
import { TELEGRAM_STATUS_REFRESH_MS } from '../hooks/useTelegramStatus';

global.IS_REACT_ACT_ENVIRONMENT = true;
// the app's relative time, as pages/_app.js patches moment's Greek (the keys this line can print)
moment.updateLocale('el', { relativeTime: { past: 'πριν από %s', s: 'λίγα δευτερόλεπτα', m: 'ένα λεπτό' } });
moment.locale('el');

const mockStatus = jest.fn();
const mockSave = jest.fn();
const transCore = require('next-translate/lib/cjs/transCore').default;
const tOf = (lang) => {
  const missing = [];
  const t = transCore({
    config: { keySeparator: false, nsSeparator: false, defaultNS: 'common', logger: ({ i18nKey }) => missing.push(i18nKey) },
    allNamespaces: { common: require(`../../locales/${lang}/common.json`) },
    pluralRules: new Intl.PluralRules(lang),
    lang
  });
  return Object.assign(t, { missing });
};
const tEl = tOf('el');
jest.mock('next-translate/useTranslation', () => ({ __esModule: true, default: () => ({ lang: 'el', t: (...a) => tEl(...a) }) }));
jest.mock('sonner', () => ({ toast: { success() {}, error() {}, warning() {} } }));
jest.mock('next/router', () => ({ useRouter: () => ({ push: () => {}, query: {} }) }));
jest.mock('../config.js', () => ({ __esModule: true, default: { BASE_PATH: '/landlord' } }));
jest.mock('../utils/fetch', () => ({ apiFetcher: () => ({}), setOrganizationId: () => {} }));
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  fetchTelegramStatus: (...a) => mockStatus(...a),
  updateOrganization: (...a) => mockSave(...a),
  fetchVoiceSamples: async () => ({ items: [] })
}));
jest.mock('../components/Link', () => ({ __esModule: true, default: ({ children }) => <a>{children}</a> }));
jest.mock('../components/ui/switch', () => ({
  Switch: ({ id, checked, onCheckedChange, disabled }) => (
    <input type="checkbox" id={id} checked={!!checked} disabled={!!disabled} onChange={(e) => onCheckedChange?.(e.target.checked)} />
  )
}));

// the owner's words (W4), character for character
const W_WORKING = (when) => `Το bot λειτουργεί. Τελευταία επικοινωνία με το Telegram ${when}.`;
const W_REFUSED = 'Το bot δεν επικοινωνεί με το Telegram από 26/12/2026 21:23. Το Telegram δεν δέχεται το token. Ελέγξτε το «Token bot».';
const W_FAILING = 'Το bot δεν επικοινωνεί με το Telegram από 26/12/2026 21:23 (σφάλμα σύνδεσης).';
const W_NEVER = 'Το bot δεν έχει επικοινωνήσει ακόμα με το Telegram.';
const W_SILENT = 'Το bot δεν επικοινωνεί με το Telegram από 26/12/2026 21:23.';
const NOW = new Date('2026-12-26T19:30:00.000Z');
const ago = (ms) => new Date(NOW.getTime() - ms).toISOString();

describe('the line for each state the api answers', () => {
  it.each([
    ['working, a minute ago', { state: 'working', lastPollAt: ago(70_000) }, { tone: 'success', text: W_WORKING('πριν από ένα λεπτό') }],
    ['working, seconds ago', { state: 'working', lastPollAt: ago(10_000) }, { tone: 'success', text: W_WORKING('πριν από λίγα δευτερόλεπτα') }],
    ['working, a browser clock behind the server\'s', { state: 'working', lastPollAt: ago(-30_000) }, { tone: 'success', text: W_WORKING('πριν από λίγα δευτερόλεπτα') }],
    ['the token refused', { state: 'refused', since: '26/12/2026 21:23' }, { tone: 'error', text: W_REFUSED }],
    ['another failure', { state: 'failing', since: '26/12/2026 21:23' }, { tone: 'error', text: W_FAILING }],
    ['no poll yet', { state: 'never' }, { tone: 'muted', text: W_NEVER }],
    ['the poller silent', { state: 'silent', since: '26/12/2026 21:23' }, { tone: 'error', text: W_SILENT }],
    ['Telegram off', { state: 'off' }, null],
    ['no answer', undefined, null],
    ['a state nobody answers', { state: 'zzz' }, null],
    ['a failure without its time', { state: 'refused' }, null],
    ['a time that is not the server\'s format', { state: 'failing', since: '2026-12-26T19:23:00Z' }, null],
    ['working without a time', { state: 'working', lastPollAt: 'yesterday' }, null]
  ])('%s', (_name, answer, line) => {
    expect(telegramStatusLine(answer, tEl, NOW)).toEqual(line);
    expect(tEl.missing).toEqual([]);
  });

  it('the six languages hold the five sentences', () => {
    for (const lang of ['el', 'en', 'de-DE', 'es-CO', 'fr-FR', 'pt-BR']) {
      const t = tOf(lang);
      const texts = ['working', 'refused', 'failing', 'never', 'silent'].map(
        (state) => telegramStatusLine({ state, since: '26/12/2026 21:23', lastPollAt: ago(70_000) }, t, NOW).text
      );
      expect(t.missing).toEqual([]);
      expect(new Set(texts).size).toBe(5);
      for (const x of texts) expect(x).not.toMatch(/\{\{|\}\}/);
    }
  });
});

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));
const settle = () =>
  act(async () => {
    for (let i = 0; i < 6; i += 1) await nextTask();
  });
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
          value={{ user: { role: 'administrator' }, organization: { selected: { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', locale: 'el' }, items: [], setSelected: () => {}, setItems: () => {} } }}
        >
          {element}
        </StoreContext.Provider>
      </QueryClientProvider>
    );
  });
  await settle();
}
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  mockStatus.mockReset();
  mockSave.mockReset();
});
const line = () => container.querySelector('[data-cy=telegramBotStatus]');

describe('the line on the screen', () => {
  it.each([
    [{ state: 'working', lastPollAt: new Date(Date.now() - 70_000).toISOString() }, 'text-success', 'lucide-check', W_WORKING('πριν από ένα λεπτό')],
    [{ state: 'refused', since: '26/12/2026 21:23' }, 'text-destructive', 'triangle', W_REFUSED],
    [{ state: 'failing', since: '26/12/2026 21:23' }, 'text-destructive', 'triangle', W_FAILING],
    [{ state: 'silent', since: '26/12/2026 21:23' }, 'text-destructive', 'triangle', W_SILENT],
    [{ state: 'never' }, 'text-muted-foreground', null, W_NEVER]
  ])('%o: its words, its colour, its mark', async (answer, colour, mark, words) => {
    mockStatus.mockResolvedValue(answer);
    await mount(<TelegramBotStatus organizationId="r1" enabled />);
    expect(line().textContent).toBe(words);
    expect(line().className).toContain(colour);
    const svg = line().querySelector('svg');
    if (mark) {
      expect(svg).not.toBeNull();
      expect(svg.getAttribute('aria-hidden')).toBe('true');
    } else expect(svg).toBeNull();
  });

  it('not asked and not shown when the saved settings have no bot', async () => {
    mockStatus.mockResolvedValue({ state: 'never' });
    await mount(<TelegramBotStatus organizationId="r1" enabled={false} />);
    expect(line()).toBeNull();
    expect(mockStatus).not.toHaveBeenCalled();
  });

  it('an answer that fails (a renter: 403) shows nothing', async () => {
    mockStatus.mockRejectedValue(Object.assign(new Error('403'), { response: { status: 403 } }));
    await mount(<TelegramBotStatus organizationId="r1" enabled />);
    expect(line()).toBeNull();
  });

  it('read again while the page is open: every 30 seconds', async () => {
    mockStatus.mockResolvedValue({ state: 'never' });
    await mount(<TelegramBotStatus organizationId="r1" enabled />);
    const query = queryClient.getQueryCache().findAll({ queryKey: ['telegramStatus', 'r1'] });
    expect(query).toHaveLength(1);
    expect(query[0].options.refetchInterval).toBe(30_000);
    expect(TELEGRAM_STATUS_REFRESH_MS).toBe(30_000);
    expect(mockStatus).toHaveBeenCalledTimes(1);
  });
});

describe('in the form: under «Chat ID διαχειριστή», for the SAVED settings only', () => {
  const organization = (telegram) => ({
    _id: 'r1',
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    locale: 'el',
    currency: 'EUR',
    members: [],
    applications: [],
    contacts: [],
    addresses: [],
    thirdParties: telegram ? { telegram } : {}
  });

  it('saved on with a token: the line right after the chat id', async () => {
    mockStatus.mockResolvedValue({ state: 'never' });
    await mount(<ThirdPartiesForm organization={organization({ selected: true, botToken: '**********', adminChatId: '777' })} />);
    const chat = container.querySelector('#telegramAdminChatId').parentElement;
    expect(chat.nextElementSibling).toBe(line());
    expect(line().textContent).toBe(W_NEVER);
  });

  it.each([
    ['saved off, the switch turned on and not saved', { selected: false, botToken: '**********', adminChatId: '777' }],
    ['saved on without a token', { selected: true, botToken: '', adminChatId: '777' }],
    ['no Telegram settings at all', null]
  ])('%s: no line, nothing asked', async (_name, telegram) => {
    mockStatus.mockResolvedValue({ state: 'never' });
    await mount(<ThirdPartiesForm organization={organization(telegram)} />);
    const on = [...container.querySelectorAll('div.text-xl')].find((d) => d.textContent === 'Ειδοποιήσεις Telegram').parentElement.querySelector('input');
    if (!on.checked) {
      await act(async () => on.click());
      await settle();
    }
    expect(container.querySelector('#telegramAdminChatId')).not.toBeNull();
    expect(line()).toBeNull();
    expect(mockStatus).not.toHaveBeenCalled();
  });
});
