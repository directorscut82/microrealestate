/**
 * @jest-environment jsdom
 */
import React from 'react';
import moment from 'moment';
import 'moment/locale/el';
import { createRoot } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { el, enUS, fr, de, es, ptBR } from 'date-fns/locale';
import { dayPickerLocale } from '../components/ui/calendar';
import NotFound from '../components/NotFound';
import PaymentTabs, {
  _discountOverMonth,
  paymentSchema
} from '../components/payment/PaymentTabs';
import AllocationBlock from '../components/payment/AllocationBlock';
import PendingBills from '../components/dashboard/PendingBills';
import RentSelector from '../components/payment/RentSelector';
import { RentOverview } from '../components/rents/RentOverview';
import { _amountRefusal } from '../components/owners/OwnerPaymentDialog';

global.IS_REACT_ACT_ENVIRONMENT = true;
// react-dom/server (its browser build, in this environment) asks for these
global.TextEncoder = require('util').TextEncoder;
global.TextDecoder = require('util').TextDecoder;
const { renderToStaticMarkup } = require('react-dom/server');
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

// The words of the rents page and the payment windows, in Greek: what the app already had
// (the calendar, a saved payment's type, «400,00 €», the Greek 404, the document's name) and
// the wording the owner approved on 28/11/2026. The real Greek file is read, not a copy of it,
// and the real `t` of next-translate is run over it, so a key the file lacks shows up as the
// bare key, exactly as it would on the screen.

const transCore = require('next-translate/lib/cjs/transCore').default;

const LANGS = ['el', 'en', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR'];
const dict = Object.fromEntries(
  LANGS.map((l) => [l, require(`../../locales/${l}/common.json`)])
);
const missingKeys = [];
const tFor = (lang) =>
  transCore({
    config: {
      keySeparator: false,
      nsSeparator: false,
      defaultNS: 'common',
      logger: ({ i18nKey }) => missingKeys.push(i18nKey)
    },
    allNamespaces: { common: dict[lang] },
    pluralRules: new Intl.PluralRules(lang),
    lang
  });
const tEl = tFor('el');
const nbsp = (s) => String(s).replace(/\u00a0/g, ' ');

const mockNextTranslate = {};
jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => ({
    lang: mockNextTranslate.lang || 'el',
    t: mockNextTranslate.t
  })
}));
const mockToast = { success: jest.fn(), error: jest.fn(), warning: jest.fn() };
jest.mock('sonner', () => ({
  toast: {
    success: (...a) => mockToast.success(...a),
    error: (...a) => mockToast.error(...a),
    warning: (...a) => mockToast.warning(...a)
  }
}));
// the organisation's formatter: el-GR, euro
const mockMoney = (value, style = 'currency', minimumFractionDigits = 2) =>
  new Intl.NumberFormat('el-GR', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits
  }).format(value);
jest.mock('../hooks/useFormatNumber', () => ({
  __esModule: true,
  default: () => mockMoney
}));
jest.mock('../utils/fetch', () => ({ apiFetcher: () => ({}) }));
const mockPayRent = jest.fn();
jest.mock('../utils/restcalls', () => ({
  ...jest.requireActual('../utils/restcalls'),
  payRent: (...a) => mockPayRent(...a)
}));
const mockRouter = { push: jest.fn(), query: { organization: 'test' } };
jest.mock('next/router', () => ({ useRouter: () => mockRouter }));

mockNextTranslate.t = tEl;

// the app loads the Greek moment locale in _app.js: «L» is DD/MM/YYYY
beforeAll(() => moment.locale('el'));

// ── the locale files ───────────────────────────────────────────────────────────────────────

// every key the order adds, with the Greek quoted in it (character for character)
const ADDED_EL = {
  'The amount cannot exceed {{max}}.':
    'Το ποσό δεν μπορεί να ξεπερνά τα {{max}}.',
  "The discount ({{promo}}) cannot exceed the month's total ({{total}}).":
    'Η έκπτωση ({{promo}}) δεν μπορεί να ξεπερνά το σύνολο του μήνα ({{total}}).',
  'The note cannot exceed 1,000 characters.':
    'Η σημείωση δεν μπορεί να ξεπερνά τους 1.000 χαρακτήρες.',
  '{{amount}} not allocated — spread over any remaining debt, surplus carried as credit':
    '{{amount}} χωρίς κατανομή: καλύπτουν όποια άλλη οφειλή υπάρχει και ό,τι περισσέψει μένει ως πίστωση',
  'The amount must be at least {{min}}.':
    'Το ποσό πρέπει να είναι τουλάχιστον {{min}}.',
  '{{count}} rents in total': '{{count}} ενοίκια συνολικά',
  '{{count}} rents in total_one': '{{count}} ενοίκιο συνολικά',
  '{{count}} rents_one': '{{count}} ενοίκιο',
  '{{count}} tenants_one': '{{count}} ενοικιαστής',
  'Recorded {{count}} payments_one': 'Καταχωρήθηκε {{count}} καταβολή',
  '{{count}} tenants without email/SMS_one':
    '{{count}} ενοικιαστής χωρίς email/SMS',
  'The amount for this charge ({{amount}}) exceeds what it still owes ({{owed}}).':
    'Το ποσό για αυτή τη χρέωση ({{amount}}) ξεπερνά το υπόλοιπό της ({{owed}}).',
  '{{count}} overdue': '{{count}} ληξιπρόθεσμοι',
  '{{count}} overdue_one': '{{count}} ληξιπρόθεσμος',
  'Email failed for {{count}} recipient(s): {{names}}_one':
    'Απέτυχε η αποστολή email σε {{count}} παραλήπτη: {{names}}'
};
// existing keys whose Greek changes (the key stays)
const CHANGED_EL = {
  // (the owner's sentence of 28/11/2026, evening: it says WHY the three are refused)
  'Add an amount, or clear the discount, extra charge and note.':
    'Η έκπτωση, η έκτακτη χρέωση και η σημείωση καταχωρίζονται μαζί με μια καταβολή.',
  'Recorded {{recorded}} of {{total}} payments ({{failed}} failed)':
    'Καταχωρήθηκαν: {{recorded}} από {{total}}. Απέτυχαν: {{failed}}.',
  'Recorded {{recorded}} of {{total}} payments ({{skipped}} already settled)':
    'Καταχωρήθηκαν: {{recorded}} από {{total}}. Ήδη εξοφλημένες: {{skipped}}.',
  'Payment date is before this rent month. Switch to that month’s rents page to record against it.':
    'Η ημερομηνία καταβολής είναι πριν από τον μήνα του ενοικίου. Ανοίξτε τα ενοίκια εκείνου του μήνα για να την καταχωρίσετε εκεί.',
  'This payment exceeds the selected line ({{owed}}) by {{over}}. Use Custom split or Auto-spread so the rest lands on the other lines.':
    'Η καταβολή υπερβαίνει την οφειλή της επιλεγμένης γραμμής ({{owed}}) κατά {{over}}. Χρησιμοποιήστε «Προσαρμοσμένη κατανομή» ή «Αυτόματη κατανομή» για να κατανεμηθεί το υπόλοιπο στις άλλες γραμμές.',
  'Email: not configured — set it up in Settings → Third-party services to enable bulk send':
    'Email: μη ρυθμισμένο — ρυθμίστε το από Ρυθμίσεις → Τρίτοι για μαζική αποστολή',
  'SMS: not configured — set it up in Settings → Third-party services to enable SMS sending':
    'SMS: μη ρυθμισμένο — ρυθμίστε το από Ρυθμίσεις → Τρίτοι για αποστολή SMS',
  'Messengers (WhatsApp, Telegram, Viber, Signal): not configured — set up Telegram in Settings → Third-party services':
    'Εφαρμογές μηνυμάτων (WhatsApp, Telegram, Viber, Signal): δεν έχουν ρυθμιστεί — ρυθμίστε το Telegram στις Ρυθμίσεις → Τρίτοι'
};

describe('the locale files', () => {
  it('every key the order adds is in all six languages, and in el it is the approved Greek', () => {
    for (const [key, greek] of Object.entries(ADDED_EL)) {
      for (const lang of LANGS) {
        expect([lang, typeof dict[lang][key]]).toEqual([lang, 'string']);
        expect(dict[lang][key].trim()).not.toBe('');
      }
      expect(dict.el[key]).toBe(greek);
      // the others are translations, not the English sentence copied into them
      for (const lang of ['fr-FR', 'de-DE', 'es-CO', 'pt-BR']) {
        expect([lang, dict[lang][key] === key]).toEqual([lang, false]);
      }
    }
  });

  it('every key whose Greek changes says what the order says, and the key is still there in the six', () => {
    for (const [key, greek] of Object.entries(CHANGED_EL)) {
      expect(dict.el[key]).toBe(greek);
      expect(typeof dict.en[key]).toBe('string');
    }
  });

  it('«Add an amount…» names the field as the window labels it, in every language', () => {
    const key =
      'Add an amount, or clear the discount, extra charge and note.';
    for (const lang of ['en', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR']) {
      const label = dict[lang]['Additional cost'].toLowerCase();
      expect([lang, dict[lang][key].toLowerCase().includes(label)]).toEqual([
        lang,
        true
      ]);
    }
  });

  it('no new key was put at the end of a file: each sits beside a related key', () => {
    for (const lang of LANGS) {
      const keys = Object.keys(dict[lang]);
      const tail = new Set(keys.slice(-6));
      for (const key of Object.keys(ADDED_EL)) {
        // the three keys O1 added to the end of the file stay where they are; ours are elsewhere
        expect([lang, key, tail.has(key)]).toEqual([lang, key, false]);
      }
    }
  });
});

describe('a count of one, in Greek, through the real next-translate', () => {
  const cases = [
    ['{{count}} rents in total', 1, '1 ενοίκιο συνολικά'],
    ['{{count}} rents in total', 2, '2 ενοίκια συνολικά'],
    ['{{count}} rents in total', 0, '0 ενοίκια συνολικά'],
    ['{{count}} rents', 1, '1 ενοίκιο'],
    ['{{count}} rents', 3, '3 ενοίκια'],
    ['{{count}} tenants', 1, '1 ενοικιαστής'],
    ['{{count}} tenants', 4, '4 ενοικιαστές'],
    ['Recorded {{count}} payments', 1, 'Καταχωρήθηκε 1 καταβολή'],
    ['Recorded {{count}} payments', 5, 'Καταχωρήθηκαν 5 καταβολές'],
    ['{{count}} tenants without email/SMS', 1, '1 ενοικιαστής χωρίς email/SMS'],
    ['{{count}} tenants without email/SMS', 2, '2 ενοικιαστές χωρίς email/SMS'],
    ['{{count}} overdue', 1, '1 ληξιπρόθεσμος'],
    ['{{count}} overdue', 2, '2 ληξιπρόθεσμοι']
  ];
  it.each(cases)('%s with %i reads «%s»', (key, count, expected) => {
    expect(tEl(key, { count })).toBe(expected);
  });

  it('the e-mail failure names one recipient or several', () => {
    const key = 'Email failed for {{count}} recipient(s): {{names}}';
    expect(tEl(key, { count: 1, names: 'ΔΟΚΙΜΗ ΑΛΦΑ' })).toBe(
      'Απέτυχε η αποστολή email σε 1 παραλήπτη: ΔΟΚΙΜΗ ΑΛΦΑ'
    );
    expect(tEl(key, { count: 2, names: 'ΔΟΚΙΜΗ ΑΛΦΑ, ΔΟΚΙΜΗ ΒΗΤΑ' })).toBe(
      'Απέτυχε η αποστολή email σε 2 παραλήπτες: ΔΟΚΙΜΗ ΑΛΦΑ, ΔΟΚΙΜΗ ΒΗΤΑ'
    );
  });

  it('the two express toasts with two numbers no longer depend on either being one', () => {
    expect(
      tEl('Recorded {{recorded}} of {{total}} payments ({{failed}} failed)', {
        recorded: 1,
        total: 2,
        failed: 1
      })
    ).toBe('Καταχωρήθηκαν: 1 από 2. Απέτυχαν: 1.');
    expect(
      tEl(
        'Recorded {{recorded}} of {{total}} payments ({{skipped}} already settled)',
        { recorded: 1, total: 2, skipped: 1 }
      )
    ).toBe('Καταχωρήθηκαν: 1 από 2. Ήδη εξοφλημένες: 1.');
  });

  it('every language has a form for one', () => {
    const keys = Object.keys(ADDED_EL).filter((k) => /_one$/.test(k));
    for (const lang of LANGS) {
      const t = tFor(lang);
      for (const one of keys) {
        const key = one.replace(/_one$/, '');
        const text = t(key, { count: 1, names: 'X' });
        expect([lang, key, text.includes('{{')]).toEqual([lang, key, false]);
        expect([lang, key, text === key]).toEqual([lang, key, false]);
        expect([lang, key, /\b1\b/.test(text)]).toEqual([lang, key, true]);
      }
    }
  });
});

// ── the date picker ────────────────────────────────────────────────────────────────────────

describe('dayPickerLocale', () => {
  it.each([
    ['el', el],
    ['en', enUS],
    ['fr-FR', fr],
    ['de-DE', de],
    ['es-CO', es],
    ['pt-BR', ptBR]
  ])('%s is the date-fns locale of that language', (lang, expected) => {
    expect(dayPickerLocale(lang)).toBe(expected);
  });

  it('a language the app does not have reads English', () => {
    expect(dayPickerLocale('xx')).toBe(enUS);
    expect(dayPickerLocale(undefined)).toBe(enUS);
  });

  it('the Greek calendar names the month in Greek and starts on Monday', () => {
    const { format } = require('date-fns');
    const locale = dayPickerLocale('el');
    expect(format(new Date(2026, 10, 24), 'LLLL y', { locale })).toBe(
      'Νοέμβριος 2026'
    );
    // 2026-11-02 is a Monday; the library writes the stressed vowel of Πέμπτη and Σάββατο
    const week = [2, 3, 4, 5, 6, 7, 8].map((d) =>
      format(new Date(2026, 10, d), 'cccccc', { locale })
    );
    expect(week[0]).toBe('Δε');
    expect(week.join(' ')).toBe('Δε Τρ Τε Πέ Πα Σά Κυ');
  });
});

describe('the calendar, rendered', () => {
  let container;
  let root;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.removeChild(container);
    mockNextTranslate.lang = undefined;
  });
  const { Calendar } = require('../components/ui/calendar');
  const heads = () =>
    [...container.querySelectorAll('thead th')].map((th) => th.textContent);
  const caption = () =>
    container.querySelector('.text-sm.font-medium, [role="presentation"]')
      ?.textContent;

  it('in Greek: the month and the weekdays are Greek, the week starts on Monday', async () => {
    mockNextTranslate.lang = 'el';
    await act(async () =>
      root.render(<Calendar month={new Date(2026, 10, 1)} />)
    );
    expect(caption()).toBe('Νοέμβριος 2026');
    expect(heads()[0]).toBe('Δε');
    expect(heads().join(' ')).toBe('Δε Τρ Τε Πέ Πα Σά Κυ');
  });

  it('in English: English names, the week starts on Sunday', async () => {
    mockNextTranslate.lang = 'en';
    await act(async () =>
      root.render(<Calendar month={new Date(2026, 10, 1)} />)
    );
    expect(caption()).toBe('November 2026');
    expect(heads().join(' ')).toBe('Su Mo Tu We Th Fr Sa');
  });

  it('in French: the week starts on Monday', async () => {
    mockNextTranslate.lang = 'fr-FR';
    await act(async () =>
      root.render(<Calendar month={new Date(2026, 10, 1)} />)
    );
    expect(caption()).toBe('novembre 2026');
    expect(heads()[0]).toBe('lu');
  });

  it('a caller’s own locale wins', async () => {
    mockNextTranslate.lang = 'el';
    await act(async () =>
      root.render(<Calendar month={new Date(2026, 10, 1)} locale={enUS} />)
    );
    expect(caption()).toBe('November 2026');
  });
});

// ── the Greek 404 ──────────────────────────────────────────────────────────────────────────

describe('the app’s own 404', () => {
  it('says it in Greek, and is the body of the 404 page', () => {
    const html = renderToStaticMarkup(<NotFound />);
    expect(html).toContain('Η σελίδα δεν βρέθηκε');
    expect(html).toContain(
      'Η σελίδα που αναζητάτε δεν υπάρχει ή έχει μετακινηθεί.'
    );
    expect(html).toContain('Επιστροφή στην αρχική');
    expect(html).not.toContain('could not be found');
    const Page404 = require('../pages/404').default;
    expect(renderToStaticMarkup(<Page404 />)).toBe(html);
  });

  it('every page that showed Next’s English 404 now shows it', () => {
    const fs = require('fs');
    const path = require('path');
    const src = path.join(__dirname, '..');
    const files = [
      'components/Authentication.js',
      'pages/[organization]/buildings/[id].js',
      'pages/[organization]/tenants/[id].js',
      'pages/[organization]/properties/[id].js',
      'pages/[organization]/owners/[id].js',
      'pages/[organization]/rents/[yearMonth]/index.js',
      'pages/signup.js'
    ];
    for (const f of files) {
      const code = fs.readFileSync(path.join(src, f), 'utf8');
      expect([f, /next\/error/.test(code)]).toEqual([f, false]);
      expect([f, /<NotFound \/>/.test(code)]).toEqual([f, true]);
    }
  });
});

// ── the payment window ─────────────────────────────────────────────────────────────────────

const day = (m) => m.format('YYYY-MM-DD');
const month = moment.utc().startOf('month');
const baseRent = {
  _id: 'tenant-1',
  term: Number(month.format('YYYYMMDDHH')),
  month: month.month() + 1,
  year: month.year(),
  _tenantVersion: 3,
  totalAmount: 400,
  payments: []
};

describe('the payment schema', () => {
  const draft = (over) => ({
    amount: 100,
    date: day(moment()),
    type: 'cash',
    ...over
  });
  const issues = (over) => {
    const r = paymentSchema.safeParse(draft(over));
    return r.success
      ? []
      : r.error.issues.map((i) => `${i.path.join('.')}|${i.message}`);
  };
  const AMOUNT_MAX = 'amount|The amount cannot exceed {{max}}.';
  const AMOUNT_MIN = 'amount|The amount must be at least {{min}}.';
  const DATE_REQUIRED = 'date|Date required when amount > 0';

  it('an amount of 10.000.000 is accepted, one cent more is refused on the amount', () => {
    expect(issues({ amount: 10000000 })).toEqual([]);
    expect(issues({ amount: 10000000.01 })).toEqual([AMOUNT_MAX]);
    expect(issues({ amount: '1000000000' })).toEqual([AMOUNT_MAX]);
  });

  it('an amount below 0,01 is blamed on the amount, not on the date', () => {
    expect(issues({ amount: 0.001 })).toEqual([AMOUNT_MIN]);
    expect(issues({ amount: -5 })).toEqual([AMOUNT_MIN]);
    expect(issues({ amount: 0.01 })).toEqual([]);
    // the server drops a payment below 0,01 without a word (rentmanager.ts: amount >= 0.01),
    // so half a cent is refused here too, not rounded up
    expect(issues({ amount: 0.005 })).toEqual([AMOUNT_MIN]);
    expect(issues({ amount: 0.0099 })).toEqual([AMOUNT_MIN]);
  });

  it('a missing date is still the date’s message; an empty or zero amount is still fine', () => {
    expect(issues({ amount: 5, date: '' })).toEqual([DATE_REQUIRED]);
    expect(issues({ amount: '', date: '' })).toEqual([]);
    expect(issues({ amount: 0, date: '' })).toEqual([]);
  });

  it('both mistakes at once are both reported, each on its own field', () => {
    const found = issues({ amount: 0.001, date: '' });
    expect(found).toContain(AMOUNT_MIN);
    expect(found).toContain(DATE_REQUIRED);
  });

  it('the date guard against a date more than 7 days ahead is untouched', () => {
    const far = moment.utc().add(30, 'days');
    expect(issues({ date: day(far) })).toEqual([
      'date|Payment date cannot be more than 7 days in the future'
    ]);
    expect(issues({ date: day(moment.utc().add(3, 'days')) })).toEqual([]);
  });

  it('a note of 1.000 characters is accepted, 1.001 is refused on the note', () => {
    expect(issues({ description: 'α'.repeat(1000) })).toEqual([]);
    expect(issues({ description: 'α'.repeat(1001) })).toEqual([
      'description|The note cannot exceed 1,000 characters.'
    ]);
  });

  it('every refusal is a key the Greek file has', () => {
    for (const message of [
      'The amount cannot exceed {{max}}.',
      'The amount must be at least {{min}}.',
      'The note cannot exceed 1,000 characters.',
      "The discount ({{promo}}) cannot exceed the month's total ({{total}})."
    ]) {
      expect(typeof dict.el[message]).toBe('string');
    }
  });
});

describe('a discount above the month’s total', () => {
  it('is over when the promos of the payments add up to more than the total', () => {
    expect(_discountOverMonth([{ promo: 500 }], 400)).toEqual({
      promo: 500,
      total: 400
    });
    expect(_discountOverMonth([{ promo: 300 }, { promo: '150' }], 400)).toEqual(
      { promo: 450, total: 400 }
    );
  });

  it('the total itself and half a cent over are not over (the server’s tolerance)', () => {
    expect(_discountOverMonth([{ promo: 400 }], 400)).toBeNull();
    expect(_discountOverMonth([{ promo: 400.005 }], 400)).toBeNull();
    expect(_discountOverMonth([{ promo: 400.01 }], 400)).not.toBeNull();
  });

  it('where the form cannot know the total, it leaves the server’s answer', () => {
    expect(_discountOverMonth([{ promo: 500 }], 0)).toBeNull();
    expect(_discountOverMonth([{ promo: 500 }], undefined)).toBeNull();
    expect(_discountOverMonth([{ promo: 500 }], null)).toBeNull();
    expect(_discountOverMonth([{ promo: 500 }], -10)).toBeNull();
  });

  it('no discount, no refusal', () => {
    expect(_discountOverMonth([{}, { promo: '' }, { promo: 0 }], 400)).toBeNull();
    expect(_discountOverMonth([], 400)).toBeNull();
  });
});

const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the payment window, mounted', () => {
  let container;
  let root;
  let queryClient;
  let ref;
  let onSubmit;
  let onError;

  const mount = async (rent) => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <PaymentTabs
            ref={ref}
            rent={rent}
            onSubmit={onSubmit}
            onError={onError}
          />
        </QueryClientProvider>
      );
    });
  };
  const click = async (el) => {
    await act(async () => {
      el.click();
    });
  };
  const typeInto = async (el, value) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(el),
        'value'
      ).set.call(el, value);
      el.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
  };
  const byId = (id) => document.getElementById(id);
  const button = (text) =>
    [...container.querySelectorAll('button')].find(
      (b) => b.textContent.trim() === text
    );
  const save = async () => {
    await act(async () => {
      await ref.current.submit();
      for (let i = 0; i < 5; i += 1) await nextTask();
    });
  };
  const addDraft = async (values) => {
    await click(container.querySelector('[data-cy="addNewPayment"]'));
    if (values.amount !== undefined)
      await typeInto(byId('payments.0.amount'), String(values.amount));
    if (values.note !== undefined) {
      await click(button('Σημείωση'));
      await typeInto(byId('payments.0.description'), values.note);
    }
    if (values.promo !== undefined) {
      await click(button('Έκπτωση'));
      await typeInto(byId('payments.0.promo'), String(values.promo));
    }
  };
  // what is written right under a field: the paragraph that follows its input
  const under = (id) => nbsp(byId(id)?.nextElementSibling?.textContent ?? '');

  beforeEach(async () => {
    mockPayRent.mockReset();
    Object.values(mockToast).forEach((f) => f.mockReset());
    missingKeys.length = 0;
    jest.spyOn(console, 'error').mockImplementation(() => {});
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } }
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    ref = React.createRef();
    onSubmit = jest.fn();
    onError = jest.fn();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.removeChild(container);
    queryClient.clear();
    jest.restoreAllMocks();
  });

  const refused = () => {
    expect(mockPayRent).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
  };

  it('an amount above 10.000.000: «Το ποσό δεν μπορεί να ξεπερνά τα 10.000.000,00 €.» under «Ποσό», before any request', async () => {
    await mount(baseRent);
    await addDraft({ amount: 1000000000 });
    await save();
    refused();
    expect(under('payments.0.amount')).toBe(
      'Το ποσό δεν μπορεί να ξεπερνά τα 10.000.000,00 €.'
    );
    expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(
      'Το ποσό δεν μπορεί να ξεπερνά τα 10.000.000,00 €.'
    );
    expect(missingKeys).toEqual([]);
  });

  it('an amount below 0,01: «Το ποσό πρέπει να είναι τουλάχιστον 0,01 €.» under «Ποσό», not under the date', async () => {
    await mount(baseRent);
    await addDraft({ amount: 0.001 });
    await save();
    refused();
    expect(under('payments.0.amount')).toBe(
      'Το ποσό πρέπει να είναι τουλάχιστον 0,01 €.'
    );
    expect(under('payments.0.date')).toBe('');
    expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(
      'Το ποσό πρέπει να είναι τουλάχιστον 0,01 €.'
    );
  });

  it('a note above 1.000 characters: «Η σημείωση δεν μπορεί να ξεπερνά τους 1.000 χαρακτήρες.» under the note', async () => {
    await mount(baseRent);
    await addDraft({ amount: 100, note: 'α'.repeat(1001) });
    await save();
    refused();
    expect(under('payments.0.description')).toBe(
      'Η σημείωση δεν μπορεί να ξεπερνά τους 1.000 χαρακτήρες.'
    );
    expect(mockToast.error.mock.calls[0][0]).toBe(
      'Η σημείωση δεν μπορεί να ξεπερνά τους 1.000 χαρακτήρες.'
    );
  });

  it('a discount above the month’s total: «Η έκπτωση (500,00 €) δεν μπορεί να ξεπερνά το σύνολο του μήνα (400,00 €).» under the discount', async () => {
    await mount(baseRent);
    await addDraft({ amount: 100, promo: 500 });
    await save();
    refused();
    expect(under('payments.0.promo')).toBe(
      'Η έκπτωση (500,00 €) δεν μπορεί να ξεπερνά το σύνολο του μήνα (400,00 €).'
    );
    expect(nbsp(mockToast.error.mock.calls[0][0])).toBe(
      'Η έκπτωση (500,00 €) δεν μπορεί να ξεπερνά το σύνολο του μήνα (400,00 €).'
    );
    expect(missingKeys).toEqual([]);
  });

  it('the discount rule counts the discounts already saved, as the server does', async () => {
    // 100 saved + 350 new = 450 against a month of 400
    await mount({
      ...baseRent,
      payments: [
        {
          amount: 50,
          date: month.format('DD/MM/YYYY'),
          type: 'cash',
          promo: 100
        }
      ]
    });
    await addDraft({ amount: 100, promo: 350 });
    await save();
    refused();
    expect(under('payments.0.promo')).toBe(
      'Η έκπτωση (450,00 €) δεν μπορεί να ξεπερνά το σύνολο του μήνα (400,00 €).'
    );
  });

  it('a discount within the total goes out as before', async () => {
    mockPayRent.mockResolvedValue({});
    await mount(baseRent);
    await addDraft({ amount: 100, promo: 100 });
    await save();
    expect(mockPayRent).toHaveBeenCalledTimes(1);
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  it('where the month’s total is not known, the discount goes to the server', async () => {
    mockPayRent.mockResolvedValue({});
    await mount({ ...baseRent, totalAmount: undefined });
    await addDraft({ amount: 100, promo: 500 });
    await save();
    expect(mockPayRent).toHaveBeenCalledTimes(1);
  });

  it('the refusal goes away when the field is corrected', async () => {
    mockPayRent.mockResolvedValue({});
    await mount(baseRent);
    await addDraft({ amount: 100, promo: 500 });
    await save();
    expect(under('payments.0.promo')).not.toBe('');
    await typeInto(byId('payments.0.promo'), '100');
    expect(under('payments.0.promo')).toBe('');
    await save();
    expect(mockPayRent).toHaveBeenCalledTimes(1);
  });

  it('a draft with a discount and no amount still gets the O1 refusal, now in the window’s own word', async () => {
    await mount(baseRent);
    await addDraft({ promo: 50 });
    await save();
    expect(mockToast.error.mock.calls[0][0]).toBe(
      'Η έκπτωση, η έκτακτη χρέωση και η σημείωση καταχωρίζονται μαζί με μια καταβολή.'
    );
    expect(tEl('Additional cost')).toBe('Έκτακτη χρέωση');
  });

  it('a saved payment dated before the month: the refusal reads in the formal plural', async () => {
    const before = month.clone().subtract(3, 'days');
    await mount({
      ...baseRent,
      payments: [
        { amount: 100, date: before.format('DD/MM/YYYY'), type: 'cash' }
      ]
    });
    await save();
    refused();
    expect(mockToast.error.mock.calls[0][0]).toBe(
      'Η ημερομηνία καταβολής είναι πριν από τον μήνα του ενοικίου. Ανοίξτε τα ενοίκια εκείνου του μήνα για να την καταχωρίσετε εκεί.'
    );
  });

  it('a saved payment’s tile says «Μεταφορά (τραπεζική)» like the list does, and keeps a type the list does not know', async () => {
    await mount({
      ...baseRent,
      payments: [
        { amount: 400, date: '24/11/2026', type: 'transfer' },
        { amount: 10, date: '24/11/2026', type: 'cash' },
        { amount: 20, date: '24/11/2026', type: 'cheque' },
        { amount: 30, date: '24/11/2026', type: 'levy' }
      ]
    });
    const tile = (i) =>
      nbsp(
        container.querySelector(`[data-cy="savedPayment-${i}"] .font-medium`)
          .textContent
      );
    expect(tile(0)).toContain('Μεταφορά (τραπεζική)');
    expect(tile(1)).toContain(dict.el.Cash);
    expect(tile(2)).toContain(dict.el.Cheque);
    // 'levy' is not in the list: today's text
    expect(tile(3)).toContain(tEl('Levy'));
    expect(tile(3)).not.toContain('(τραπεζική)');
  });

  it('the delete confirmation of a saved payment prints «400,00 € · 24/11/2026»', async () => {
    await mount({
      ...baseRent,
      payments: [{ amount: 400, date: '24/11/2026', type: 'transfer' }]
    });
    await click(container.querySelector('[data-cy="deleteSavedPayment-0"]'));
    await act(async () => {
      for (let i = 0; i < 3; i += 1) await nextTask();
    });
    const text = nbsp(document.body.textContent);
    expect(text).toContain('Διαγραφή αυτής της καταβολής;');
    expect(text).toContain('400,00 € · 24/11/2026');
    expect(text).not.toContain('400€');
  });
});

// ── what is written where the window and the page build a sentence ────────────────────────

describe('the allocation block', () => {
  const render = (state, amount) =>
    renderToStaticMarkup(
      <AllocationBlock
        index={0}
        fieldKey="k0"
        amount={amount}
        owedLines={[
          { lineKey: 'preTax:0', category: 'rent', amount: 400, description: '' }
        ]}
        state={state}
        onModeChange={() => {}}
        onSpecificCategoryChange={() => {}}
        onCustomAmountChange={() => {}}
        t={tEl}
        lang="el"
      />
    );

  it('an empty amount input shows «0,00», as the organisation writes zero', () => {
    const html = render({ mode: 'custom', custom: {} }, 500);
    expect(html).toContain('placeholder="0,00"');
    expect(html).not.toContain('placeholder="0.00"');
  });

  it('less allocated than paid: the sentence has Greek and its figure', () => {
    const html = nbsp(
      render({ mode: 'custom', custom: { 'preTax:0': '100' } }, 500)
    );
    expect(html).toContain(
      '400,00 € χωρίς κατανομή: καλύπτουν όποια άλλη οφειλή υπάρχει και ό,τι περισσέψει μένει ως πίστωση'
    );
    expect(html).not.toContain('{{amount}}');
    expect(html).not.toContain('not allocated');
  });
});

describe('the dashboard card «Εκκρεμείς Λογαριασμοί»', () => {
  const group = (bills) => ({
    pendingBills: [{ buildingId: 'b1', buildingName: 'ΚΤΙΡΙΟ ΑΛΦΑ', bills }]
  });
  const bill = (id, over) => ({
    _id: id,
    expenseName: 'ΔΟΚΙΜΗ ΔΑΠΑΝΗ',
    periodStart: '2026-05-28',
    periodEnd: '2026-06-22',
    dueDate: '2020-07-16',
    outstanding: 10,
    totalAmount: 10,
    status: 'unpaid',
    ...over
  });
  const html = (bills) =>
    nbsp(
      renderToStaticMarkup(<PendingBills dashboardData={group(bills)} />)
    ).replace(/<[^>]+>/g, '|');

  it('a range keeps DD/MM for its first date; the second and the due date have four-digit years', () => {
    const text = html([bill('1')]);
    expect(text).toContain('28/05');
    expect(text).toContain('22/06/2026');
    expect(text).toContain('16/07/2020');
    expect(text).not.toMatch(/\d\d\/\d\d\/\d\d\b(?!\d)/);
  });

  it('one overdue bill reads «1 ληξιπρόθεσμος», two «2 ληξιπρόθεσμοι»', () => {
    expect(html([bill('1')])).toContain('1 ληξιπρόθεσμος');
    expect(html([bill('1'), bill('2')])).toContain('2 ληξιπρόθεσμοι');
  });
});

describe('the rents page', () => {
  it('one rent in the month: «1 ενοίκιο συνολικά» and «1 ενοίκιο» under the tiles', () => {
    const html = nbsp(
      renderToStaticMarkup(
        <RentOverview
          data={{
            period: moment('2026-11-01'),
            countAll: 1,
            countNotPaid: 1,
            countPaid: 0,
            totalNotPaid: 250,
            totalPaid: 0
          }}
        />
      )
    ).replace(/<[^>]+>/g, '|');
    expect(html).toContain('1 ενοίκιο συνολικά');
    expect(html).not.toContain('1 ενοίκια');
  });

  it('several: «3 ενοίκια συνολικά»; none: «0 ενοίκια συνολικά»', () => {
    const at = (countAll) =>
      renderToStaticMarkup(
        <RentOverview data={{ period: moment('2026-11-01'), countAll }} />
      );
    expect(at(3)).toContain('3 ενοίκια συνολικά');
    expect(at(undefined)).toContain('0 ενοίκια συνολικά');
  });

  it('the payment window’s rent line calls the figure «Συνολική οφειλή», like the table', () => {
    const rent = {
      _id: 'r1',
      term: 2026110100,
      occupant: { name: 'ΔΟΚΙΜΗ ΑΛΦΑ' },
      totalAmount: 1200,
      payment: 0,
      balance: 800,
      newBalance: -1200,
      promo: 0,
      extracharge: 0
    };
    const html = renderToStaticMarkup(
      <RentSelector value={rent} rents={[rent]} onChange={() => {}} />
    );
    expect(html).toContain('Συνολική οφειλή');
    expect(html).not.toContain('Οφειλόμενο ενοίκιο');
  });

  it('the send confirmation names the document by its button’s label', () => {
    const fs = require('fs');
    const path = require('path');
    const code = fs.readFileSync(
      path.join(__dirname, '../pages/[organization]/rents/[yearMonth]/index.js'),
      'utf8'
    );
    expect(code).not.toMatch(/docName:\s*t\(selectedDocumentName\)/);
    expect(code).toMatch(/\? t\('Payment notice'\)\s*: t\('Invoice'\)/);
    expect(tEl('Are you sure to send "{{docName}}"?', { docName: tEl('Payment notice') })).toBe(
      'Είστε σίγουροι ότι θέλετε να στείλετε "Ειδοποίηση πληρωμής";'
    );
    expect(tEl('Are you sure to send "{{docName}}"?', { docName: tEl('Invoice') })).toBe(
      'Είστε σίγουροι ότι θέλετε να στείλετε "Τιμολόγιο";'
    );
  });
});

// ── the co-owner payment window ───────────────────────────────────────────────────────────

describe('the co-owner payment window refuses in the form', () => {
  const charges = [
    { ownerExpenseId: 'c1', outstanding: 1 },
    { ownerExpenseId: 'c2', outstanding: 30 }
  ];
  const refusal = (draft, list = charges) =>
    nbsp(_amountRefusal(draft, list, tEl, mockMoney) ?? '');

  it('an amount above 100.000.000: «Το ποσό δεν μπορεί να ξεπερνά τα 100.000.000,00 €.»', () => {
    expect(refusal({ amount: '100000001', mode: 'auto' })).toBe(
      'Το ποσό δεν μπορεί να ξεπερνά τα 100.000.000,00 €.'
    );
    expect(refusal({ amount: '100000000', mode: 'auto' })).toBe('');
  });

  it('«Συγκεκριμένη χρέωση» with more than the line still owes: both figures as money', () => {
    expect(
      refusal({ amount: '30', mode: 'specific', specificId: 'c1' })
    ).toBe(
      'Το ποσό για αυτή τη χρέωση (30,00 €) ξεπερνά το υπόλοιπό της (1,00 €).'
    );
  });

  it('as much as the line owes (to the cent), or another mode: nothing', () => {
    expect(
      refusal({ amount: '30', mode: 'specific', specificId: 'c2' })
    ).toBe('');
    // a figure of a third decimal (a number: the box is a text box since NUMBERBOX-3, where a
    // typed third decimal is refused as no amount, «30,004» below)
    expect(
      refusal({ amount: 30.004, mode: 'specific', specificId: 'c2' })
    ).toBe('');
    // the server rounds the typed amount to cents first (ownermanager.ts _round): 30.005 is 30.01
    expect(
      refusal({ amount: 30.005, mode: 'specific', specificId: 'c2' })
    ).not.toBe('');
    expect(
      refusal({ amount: '30,004', mode: 'specific', specificId: 'c2' })
    ).toBe('Μη έγκυρη μορφή');
    expect(
      refusal({ amount: '30.01', mode: 'specific', specificId: 'c2' })
    ).not.toBe('');
    expect(refusal({ amount: '30', mode: 'auto', specificId: 'c1' })).toBe('');
    expect(refusal({ amount: '30', mode: 'custom', specificId: 'c1' })).toBe(
      ''
    );
  });

  it('no charge chosen yet, an unknown charge, or no amount: nothing', () => {
    expect(refusal({ amount: '30', mode: 'specific', specificId: '' })).toBe(
      ''
    );
    expect(refusal({ amount: '30', mode: 'specific', specificId: 'zz' })).toBe(
      ''
    );
    expect(refusal({ amount: '', mode: 'specific', specificId: 'c1' })).toBe(
      ''
    );
  });
});
