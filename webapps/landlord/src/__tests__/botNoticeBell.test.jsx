/**
 * @jest-environment jsdom
 */
// ORDER EXEC-1b-B2 (C) — the bell rows of the bot's two notices: `bot-payment-unknown` (a payment
// whose outcome could not be confirmed) carries a warning glyph, `bot-payment-undeliverable` (the
// outcome could not be told in the chat) the money glyph the bell already uses; their text,
// «Άνοιγμα» to the month and «Απόρριψη» work as for every notice. The real card over the real
// Greek file; the request is replaced. Invented values only.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LuAlertTriangle, LuBell, LuCalendarClock, LuCoins } from 'react-icons/lu';
import { NoticeCard } from '../components/InboxBell';

global.IS_REACT_ACT_ENVIRONMENT = true;
// react-dom/server needs the encoder jsdom does not give: loaded once it is there
global.TextEncoder = global.TextEncoder || require('util').TextEncoder;
const renderToStaticMarkup = (element) => require('react-dom/server').renderToStaticMarkup(element);

const mockDismiss = jest.fn();
const transCore = require('next-translate/lib/cjs/transCore').default;
const el = require('../../locales/el/common.json');
const tEl = transCore({
  config: { keySeparator: false, nsSeparator: false, defaultNS: 'common' },
  allNamespaces: { common: el },
  pluralRules: new Intl.PluralRules('el'),
  lang: 'el'
});
jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({ lang: 'el', t: (...a) => tEl(...a) })
}));
jest.mock('next/router', () => ({ useRouter: () => ({ push: () => {}, query: { organization: 'dokimi' } }) }));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children }) => require('react').cloneElement(children, { href })
}));
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  dismissInboxItem: (...a) => mockDismiss(...a)
}));
jest.mock('../utils/fetch', () => ({ apiFetcher: () => ({}), setOrganizationId: () => {} }));
jest.mock('../config.js', () => ({ __esModule: true, default: { BASE_PATH: '/landlord' } }));

const NB = '\u00a0';
const UNKNOWN = `Δεν επιβεβαιώθηκε αν καταχωρήθηκε η καταβολή: ΔΟΚΙΜΗ ΚΑΠΠΑ · Δ1, 100,00${NB}€, Δεκέμβριος 2026. Ελέγξτε τα Ενοίκια του μήνα.`;
const UNDELIVERABLE = ['✓ Καταχωρήθηκε στα Ενοίκια', 'ΔΟΚΙΜΗ ΚΑΠΠΑ · Δ1', `100,00${NB}€ · Δεκέμβριος 2026 · μεταφορά · 22/12/2026`].join('\n');
const notice = (id, code, message, link = '/rents/2026.12') => ({
  _id: id,
  kind: 'notice',
  status: 'pending',
  createdDate: new Date().toISOString(),
  notice: { code, message, link }
});
const svg = (Icon) => renderToStaticMarkup(<Icon className="size-4 shrink-0 mt-0.5 text-muted-foreground" />);

let container;
let root;
let queryClient;
let gone;
async function mount(item) {
  gone = jest.fn();
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NoticeCard item={item} onGone={gone} onNavigate={() => {}} />
      </QueryClientProvider>
    );
  });
}
afterEach(async () => {
  mockDismiss.mockReset();
  if (!root) return;
  await act(async () => root.unmount());
  document.body.removeChild(container);
  queryClient.clear();
  root = null;
});

describe('C: the bell rows of the bot\'s two notices', () => {
  it.each([
    ['bot-payment-unknown', UNKNOWN, LuAlertTriangle, UNKNOWN],
    // a leading pictograph is the Telegram copy's: the bell's glyph stands for it (as for every notice)
    ['bot-payment-undeliverable', UNDELIVERABLE, LuCoins, UNDELIVERABLE.replace(/^✓ /, '')]
  ])('%s: its glyph, its text, «Άνοιγμα» to the month', async (code, stored, Icon, message) => {
    await mount(notice('n1', code, stored));
    expect(container.querySelector('svg').outerHTML).toBe(svg(Icon));
    expect(container.querySelector('svg').outerHTML).not.toBe(svg(LuBell));
    const text = container.querySelector('div.text-sm.leading-relaxed');
    expect(text.textContent).toBe(message);
    // the outcome's lines stay lines, as in the chat
    expect(text.className.split(' ')).toContain('whitespace-pre-line');
    const open = [...container.querySelectorAll('a')].find((a) => a.textContent === 'Άνοιγμα');
    expect(open.getAttribute('href')).toBe('/dokimi/rents/2026.12');
  });

  it.each([['bot-payment-unknown'], ['bot-payment-undeliverable']])('%s: «Απόρριψη» dismisses it', async (code) => {
    mockDismiss.mockResolvedValue({});
    await mount(notice('n-dismiss', code, UNKNOWN));
    const button = [...container.querySelectorAll('button')].find((b) => b.textContent === 'Απόρριψη');
    await act(async () => {
      button.click();
    });
    await act(async () => {
      for (let i = 0; i < 6; i += 1) await new Promise((r) => setTimeout(r, 0));
    });
    expect(mockDismiss).toHaveBeenCalledWith('n-dismiss');
    expect(gone).toHaveBeenCalledTimes(1);
  });

  // (R2) only the bot's two notices keep their lines; every other notice is rendered as before
  it.each([['lease-expiry'], ['unpaid-rents'], ['inbox-ttl'], ['a-future-code']])(
    '%s: its text as before, its line breaks not kept',
    async (code) => {
      await mount(notice('n3', code, 'ΔΟΚΙΜΗ\nΑΛΦΑ: λήγει η μίσθωση.'));
      const text = container.querySelector('div.text-sm.leading-relaxed');
      expect(text.className).toBe('min-w-0 flex-1 text-sm leading-relaxed text-ink break-words');
    }
  );
  // (BELL390) the panel asks for 420px and never more than the room Radix gives it, 8px from the
  // screen's edges, nor taller than the room under the bell; the shared popover is not changed for it
  it('the panel: 420px at most, within the room Radix measures, 8px from the edges', () => {
    const read = (file) => require('fs').readFileSync(require('path').join(__dirname, '../components', file), 'utf8');
    const src = read('InboxBell.js');
    const panel = src.slice(src.indexOf('<PopoverContent'), src.indexOf('>', src.indexOf('className=', src.indexOf('<PopoverContent'))) + 1);
    expect(panel).toContain('collisionPadding={8}');
    expect(panel).toContain('w-[min(420px,var(--radix-popover-content-available-width))]');
    expect(panel).toContain('max-h-[var(--radix-popover-content-available-height)]');
    expect(panel).not.toMatch(/w-\[420px\]/);
    const popover = read('ui/popover.js');
    expect(popover).toContain("({ className, align = 'center', sideOffset = 6, ...props }, ref)");
    expect(popover).toContain("'z-50 w-72 rounded-lg border border-stone-line bg-bone p-4 text-ink shadow-floating outline-none'");
    expect(popover).not.toMatch(/collisionPadding|available-(width|height)/);
  });
  // (BELL390) the amounts of a notice's text, as the server writes them: on a phone each in ONE
  // span (no line break inside it); on a computer the text is the lone string it was (a text cut
  // into nodes is drawn differently); the text the server's, letter for letter, on both
  const AMOUNTS = [
    [
      'unpaid-rents',
      'Απλήρωτα ενοίκια Δεκεμβρίου 2026 (2 ενοικιαστές): ΔΟΚΙΜΗ ΑΛΦΑ (1.234,56 €), ΔΟΚΙΜΗ ΒΗΤΑ (300,00 €)',
      ['1.234,56 €', '300,00 €']
    ],
    ['bill-due', 'Λογαριασμός ΔΕΗ ΔΟΚΙΜΗ έληξε πριν από 4 ημέρες: εκκρεμούν -50,00 €', ['-50,00 €']],
    ['deposit-unreturned', 'Η εγγύηση δεν έχει επιστραφεί: ΔΟΚΙΜΗ ΑΛΦΑ, 1.000.000,00 €. Λήξη 30/11/2026.', ['1.000.000,00 €']],
    ['unpaid-rents', 'Ενοίκιο 300 € και κοινόχρηστα 45 € για ΔΟΚΙΜΗ Δ2.', ['300 €', '45 €']]
  ];
  // the screen's width as the bell asks it (matchMedia, which jsdom lacks)
  const screenOf = (width) => {
    window.matchMedia = (query) => ({
      matches: Number(/max-width: (\d+)px/.exec(query)[1]) >= width,
      addEventListener: () => {},
      removeEventListener: () => {}
    });
  };
  afterEach(() => {
    delete window.matchMedia;
  });
  const textOf = () => container.querySelector('div.text-sm.leading-relaxed');
  it.each(AMOUNTS)('390px, %s: «%s» keeps each amount whole', async (code, message, amounts) => {
    screenOf(390);
    await mount(notice('n4', code, message));
    expect(textOf().textContent).toBe(message);
    const spans = [...textOf().querySelectorAll('span')];
    expect(spans.map((s) => s.textContent)).toEqual(amounts);
    expect(spans.map((s) => s.className)).toEqual(amounts.map(() => 'whitespace-nowrap'));
  });
  it.each(AMOUNTS)('1280px, %s: «%s» is the lone text it was', async (code, message) => {
    screenOf(1280);
    await mount(notice('n6', code, message));
    expect(textOf().textContent).toBe(message);
    expect([...textOf().childNodes].map((n) => n.nodeType)).toEqual([Node.TEXT_NODE]);
  });
  it.each([
    ['lease-expiry', 'Η μίσθωση του ενοικιαστή ΔΟΚΙΜΗ ΑΛΦΑ λήγει σε 30 ημέρες.'],
    // the bot's notices write a no-break space: nothing to keep together
    ['bot-payment-unknown', UNKNOWN],
    ['unpaid-rents', 'Το διαμέρισμα Β390 € δεν είναι ποσό.']
  ])('390px, %s: a text with no amount is the lone text it was', async (code, message) => {
    screenOf(390);
    await mount(notice('n5', code, message));
    expect(textOf().textContent).toBe(message);
    expect([...textOf().childNodes].map((n) => n.nodeType)).toEqual([Node.TEXT_NODE]);
  });
  it('the codes the bell had keep their glyph', async () => {
    await mount(notice('n2', 'lease-expiry', 'Λήγει η μίσθωση.'));
    expect(container.querySelector('svg').outerHTML).toBe(svg(LuCalendarClock));
  });
});
