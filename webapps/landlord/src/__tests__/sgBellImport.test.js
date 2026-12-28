import 'moment/locale/el';
import { greekReasonOf, markedText } from '../utils/serverReason';
import { ImportDocCard, InboxCard } from '../components/InboxBell';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ConfirmedBillCard from '../components/ConfirmedBillCard';
import fs from 'fs';
import i18nConfig from '../../i18n';
import moment from 'moment';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { termMonthYearAccusative } from '../utils/greekMonths';
import transCore from 'next-translate/lib/cjs/transCore';

// ORDER SG — the bell and the bill import window, in the Greek the owner approved
// (wording sheet 4, rows 1-11). The server's texts are tested in the api; here: what each
// screen prints of them (only a marked text, else its own words), what the bell says of a
// file it could not read, and the keys of the two screens in six languages.
// Synthetic data only.

jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => {
    // eslint-disable-next-line global-require
    const core = require('next-translate/lib/cjs/transCore');
    const transCoreOf = core.default || core;
    // eslint-disable-next-line global-require
    const config = require('../../i18n');
    // eslint-disable-next-line global-require
    const strings = require(
      `../../locales/${globalThis.__sgLang || 'el'}/common.json`
    );
    const lang = globalThis.__sgLang || 'el';
    return {
      lang,
      t: transCoreOf({
        config: { ...config, defaultNS: 'common' },
        allNamespaces: { common: strings },
        pluralRules: new Intl.PluralRules(lang),
        lang
      })
    };
  }
}));
jest.mock('next/router', () => ({
  __esModule: true,
  useRouter: () => ({ query: { organization: 'sg-org' }, push() {} })
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) => `${Number(value).toFixed(2).replace('.', ',')} €`
}));

const LOCALES = ['el', 'en', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR'];
const load = (l) =>
  JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, `../../locales/${l}/common.json`),
      'utf8'
    )
  );
const dict = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
const code = (rel) =>
  fs.readFileSync(path.resolve(__dirname, `../${rel}`), 'utf8');
const tFor = (lang) =>
  transCore({
    config: { ...i18nConfig, defaultNS: 'common' },
    allNamespaces: { common: dict[lang] },
    pluralRules: new Intl.PluralRules(lang),
    lang
  });

const lines = (html) =>
  html
    .replace(/<svg.*?<\/svg>/g, '')
    .replace(/<!-- -->/g, '')
    .replace(/<\/(li|div|p|span|button|ul)>/g, '\n')
    .replace(/<(li|div|p|span|button|ul)[^>]*>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

beforeEach(() => {
  globalThis.__sgLang = 'el';
});

const refusal = (status, message) => ({
  response: { status, data: { message, el: true } }
});
const unmarked = (status, message) => ({
  response: { status, data: { message } }
});

// ----------------------------------------------------------- items 16 and 17

describe('the bell prints a server text only when it is marked (items 16, 17)', () => {
  const bell = code('components/InboxBell.js');

  it('«Καταχώρηση»: marked answers of 403, 404, 409, 422, else «Failed to save bills»', () => {
    expect(bell).toMatch(
      /setError\(\s*greekReasonOf\(err, \{ statuses: \[403, 404, 409, 422\] \}\) \|\|\s*t\('Failed to save bills'\)\s*\)/
    );
  });

  it('«Απόρριψη» of the three cards: marked 403 and 404, else «Something went wrong»', () => {
    const matches =
      bell.match(
        /setError\(\s*greekReasonOf\(err, \{ statuses: \[403, 404\] \}\) \|\|\s*t\('Something went wrong'\)\s*\)/g
      ) || [];
    expect(matches).toHaveLength(3);
  });

  it('no card prints the server\'s message as it comes', () => {
    expect(bell).not.toContain('err?.response?.data?.message');
    expect(bell).toMatch(/import \{ greekReasonOf \} from '\.\.\/utils\/serverReason'/);
  });

  it('what the two handlers accept, by answer', () => {
    const save = { statuses: [403, 404, 409, 422] };
    const dismiss = { statuses: [403, 404] };
    const conflict =
      'Η δαπάνη «ΔΕΗ κοινοχρήστων» έχει ήδη λογαριασμό για τον Οκτώβριο 2026.';
    const zero =
      'Το ποσό του λογαριασμού είναι 0,00 €, γι\' αυτό δεν μπορεί να καταχωρηθεί.';
    const gone = 'Η ειδοποίηση δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.';
    expect(greekReasonOf(refusal(409, conflict), save)).toBe(conflict);
    expect(greekReasonOf(refusal(422, zero), save)).toBe(zero);
    expect(greekReasonOf(refusal(404, gone), save)).toBe(gone);
    expect(greekReasonOf(refusal(404, gone), dismiss)).toBe(gone);
    // the same texts without the mark, a 500, and no answer at all: the card's own words
    expect(greekReasonOf(unmarked(409, conflict), save)).toBeNull();
    expect(greekReasonOf(unmarked(422, 'Invalid bill term (expected YYYYMMDDHH, got 1)'), save)).toBeNull();
    expect(greekReasonOf(refusal(500, 'Η αποθήκευση του λογαριασμού απέτυχε'), save)).toBeNull();
    expect(greekReasonOf(refusal(409, conflict), dismiss)).toBeNull();
    expect(greekReasonOf({ message: 'Network Error' }, save)).toBeNull();
  });
});

// -------------------------------------------------------------------- item 18

describe('the card of a photo or a file the parser could not read (item 18)', () => {
  const FOOT =
    ' Στείλτε καθαρότερη λήψη στο bot ή καταχωρήστε τον λογαριασμό χειροκίνητα.';
  function readCard(parseError, lang = 'el') {
    globalThis.__sgLang = lang;
    const item = {
      _id: 'i1',
      kind: 'bill',
      status: 'pending',
      parseError,
      createdDate: new Date('2026-11-05T12:00:00Z'),
      sourceFileName: 'SG-bill.pdf'
    };
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <InboxCard
          item={item}
          buildings={[]}
          onGone={() => {}}
          onConfirmed={() => {}}
        />
      </QueryClientProvider>
    );
    return lines(html);
  }
  const sentence = (parseError) =>
    readCard(parseError).find((l) => l.startsWith('Το αρχείο δεν διαβάστηκε')) ||
    null;

  it.each([
    ['Δεν βρέθηκε αριθμός παροχής', 'δεν βρέθηκε αριθμός παροχής'],
    ['Δεν βρέθηκε ποσό πληρωμής', 'δεν βρέθηκε ποσό πληρωμής'],
    ['Δεν βρέθηκε περίοδος κατανάλωσης', 'δεν βρέθηκε περίοδος κατανάλωσης'],
    [
      'Μη έγκυρες ημερομηνίες περιόδου κατανάλωσης',
      'μη έγκυρες ημερομηνίες περιόδου κατανάλωσης'
    ],
    [
      'Δεν αναγνώστηκε κείμενο από τον λογαριασμό',
      'δεν αναγνώστηκε κείμενο από τον λογαριασμό'
    ],
    ['Δεν αναγνωρίστηκε ο πάροχος', 'δεν αναγνωρίστηκε ο πάροχος'],
    [
      'Ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα',
      'ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα'
    ],
    ['Μη υποστηριζόμενος πάροχος', 'μη υποστηριζόμενος πάροχος'],
    // item 7's sentence: its full stop is the sentence's, not the reason's
    ['Το αρχείο PDF δεν ανοίγει.', 'το αρχείο PDF δεν ανοίγει']
  ])('«%s» is the reason inside the sentence of the sheet', (reason, inside) => {
    expect(sentence(reason)).toBe(`Το αρχείο δεν διαβάστηκε: ${inside}.${FOOT}`);
  });

  it('the example of the sheet, in full', () => {
    expect(sentence('Δεν βρέθηκε αριθμός παροχής')).toBe(
      'Το αρχείο δεν διαβάστηκε: δεν βρέθηκε αριθμός παροχής. Στείλτε καθαρότερη λήψη στο bot ή καταχωρήστε τον λογαριασμό χειροκίνητα.'
    );
  });

  it('a reason that has its own instruction is printed ALONE, with no second one', () => {
    for (const own of [
      'Η φωτογραφία είναι πολύ μεγάλη για ανάγνωση (48 MP, έως 30 MP). Μειώστε την ανάλυση και δοκιμάστε ξανά.',
      'Η ανάλυση απέτυχε απρόσμενα. Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.',
      'Η ανάγνωση διακόπηκε (επανεκκίνηση υπηρεσίας). Καταχωρήστε τον λογαριασμό χειροκίνητα ή στείλτε τον ξανά.',
      'Το μήνυμα ελήφθη αλλά δεν μπόρεσε να επεξεργαστεί μετά από επανειλημμένες προσπάθειες. Ελέγξτε τη συνομιλία.'
    ]) {
      const said = readCard(own);
      expect(said).toContain(own);
      expect(said.join('\n')).not.toContain('Το αρχείο δεν διαβάστηκε');
      expect(said.join('\n')).not.toContain('Στείλτε καθαρότερη λήψη');
    }
  });

  it('a stored text that is not Greek (a row written before this change) is printed as stored', () => {
    expect(sentence('Could not parse bill PDF: Invalid PDF structure.')).toBe(
      `Το αρχείο δεν διαβάστηκε: could not parse bill PDF: Invalid PDF structure.${FOOT}`
    );
    const long =
      'Image too large to OCR (8000×6000, 48MP > 30MP cap for jpeg). Downscale and retry.';
    expect(readCard(long)).toContain(long);
  });

  it('the card keeps its title, the file and the dismiss button', () => {
    expect(readCard('Δεν αναγνωρίστηκε ο πάροχος')).toEqual([
      'Μη αναγνώσιμο',
      'Telegram',
      expect.stringMatching(/./),
      `Το αρχείο δεν διαβάστηκε: δεν αναγνωρίστηκε ο πάροχος.${FOOT}`,
      'SG-bill.pdf',
      'Απόρριψη'
    ]);
  });

  it('a first letter that is not a letter, a reason with spaces or two full stops', () => {
    expect(sentence('  Δεν βρέθηκε ποσό πληρωμής.  ')).toBe(
      `Το αρχείο δεν διαβάστηκε: δεν βρέθηκε ποσό πληρωμής.${FOOT}`
    );
    expect(sentence('Ο ΛΟΓΑΡΙΑΣΜΟΣ είναι κενός')).toBe(
      `Το αρχείο δεν διαβάστηκε: ο ΛΟΓΑΡΙΑΣΜΟΣ είναι κενός.${FOOT}`
    );
  });

  it('the key is the English sentence in all six languages, with {{reason}}', () => {
    const key =
      'The file could not be read: {{reason}}. Send a clearer shot to the bot or record the bill manually.';
    for (const l of LOCALES) {
      expect([l, typeof dict[l][key], dict[l][key].includes('{{reason}}')]).toEqual([
        l,
        'string',
        true
      ]);
    }
    expect(dict.el[key]).toBe(
      'Το αρχείο δεν διαβάστηκε: {{reason}}. Στείλτε καθαρότερη λήψη στο bot ή καταχωρήστε τον λογαριασμό χειροκίνητα.'
    );
    expect(dict.en[key]).toBe(key);
  });
});

// -------------------------------------------------------------------- item 19

describe('the lease card names what the import would do (item 19)', () => {
  const said = (classification) => {
    const item = {
      _id: 'i2',
      kind: 'leaseImport',
      status: 'pending',
      createdDate: new Date('2026-11-05T12:00:00Z'),
      importDoc: {
        docKind: 'lease',
        parsed: {},
        summary: { title: 'ΔΟΚΙΜΗ ΑΛΦΑ · ΑΦΜ 999000001', classification }
      }
    };
    return lines(
      renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}>
          <ImportDocCard item={item} onGone={() => {}} onNavigate={() => {}} />
        </QueryClientProvider>
      )
    );
  };

  it.each([
    ['extension', 'Επέκταση μίσθωσης υπάρχοντος ενοικιαστή'],
    [
      'review',
      'Πιθανός συνενοικιαστής υπάρχοντος ενοικιαστή, χρειάζεται έλεγχος'
    ],
    ['update', 'Ενημέρωση υπάρχοντος ενοικιαστή'],
    ['new', 'Νέος ενοικιαστής']
  ])('%s → «%s»', (classification, text) => {
    expect(said(classification)).toContain(text);
  });

  it('the old words are gone', () => {
    const bell = code('components/InboxBell.js');
    expect(bell).not.toContain('Ανανέωση υπάρχοντος μισθωτηρίου');
    expect(bell).not.toContain('Χρειάζεται έλεγχο — αμφισημία αντιστοίχισης');
  });
});

// ------------------------------------------------------------- items 20 to 22

describe('the charge that did not go through (items 20, 21)', () => {
  const K1 =
    'The bill was recorded, but it was not charged to the tenants. Charge it from the building’s Monthly entry.';
  const K2 =
    'The bills were recorded, but {{count}} were not charged to the tenants. Charge them from the building’s Monthly entry.';

  const card = (lang) => {
    globalThis.__sgLang = lang;
    return lines(
      renderToStaticMarkup(
        <ConfirmedBillCard
          entry={{
            id: 'i1',
            provider: 'deh',
            building: { name: 'ΚΤΙΡΙΟ ΑΛΦΑ', units: [] },
            chargeError: 'boom',
            chargeOutcome: []
          }}
          onOk={() => {}}
        />
      )
    );
  };

  it('the bell: one bill, recorded and not charged — in Greek and in English', () => {
    expect(card('el')).toContain(
      'Ο λογαριασμός καταχωρήθηκε, αλλά δεν χρεώθηκε στους ενοικιαστές. Χρεώστε τον από τη Μηνιαία Καταχώρηση του κτιρίου.'
    );
    expect(card('en')).toContain(K1);
    expect(card('el').join('\n')).not.toContain('boom');
  });

  it('the window: one bill alone says K1, several say how many (K2 and its singular)', () => {
    const dialog = code('components/buildings/BillImportDialog.js');
    expect(dialog).toMatch(
      /rows\.length === 1\s*\? t\(\s*'The bill was recorded, but it was not charged to the tenants\. Charge it from the building’s Monthly entry\.'\s*\)\s*: t\(\s*'The bills were recorded, but \{\{count\}\} were not charged to the tenants\. Charge them from the building’s Monthly entry\.',\s*\{ count: chargeFailures\.length \}\s*\)/
    );
    expect(dialog).toMatch(/\} else if \(chargeFailures\.length > 0\) \{/);
    expect(tFor('el')(K2, { count: 2 })).toBe(
      'Οι λογαριασμοί καταχωρήθηκαν, αλλά 2 δεν χρεώθηκαν στους ενοικιαστές. Χρεώστε τους από τη Μηνιαία Καταχώρηση του κτιρίου.'
    );
    expect(tFor('el')(K2, { count: 3 })).toBe(
      'Οι λογαριασμοί καταχωρήθηκαν, αλλά 3 δεν χρεώθηκαν στους ενοικιαστές. Χρεώστε τους από τη Μηνιαία Καταχώρηση του κτιρίου.'
    );
    expect(tFor('el')(K2, { count: 1 })).toBe(
      'Οι λογαριασμοί καταχωρήθηκαν, αλλά 1 δεν χρεώθηκε στους ενοικιαστές. Χρεώστε τον από τη Μηνιαία Καταχώρηση του κτιρίου.'
    );
    expect(tFor('en')(K2, { count: 3 })).toBe(
      'The bills were recorded, but 3 were not charged to the tenants. Charge them from the building’s Monthly entry.'
    );
    expect(tFor('en')(K2, { count: 1 })).toBe(
      'The bills were recorded, but 1 was not charged to the tenants. Charge it from the building’s Monthly entry.'
    );
  });

  it('every language has K1, K2 and its singular', () => {
    for (const l of LOCALES) {
      for (const key of [K1, K2, `${K2}_one`]) {
        expect([l, typeof dict[l][key]]).toEqual([l, 'string']);
        expect(dict[l][key].trim()).not.toBe('');
      }
      expect(dict[l][K2]).toContain('{{count}}');
      expect(dict[l][`${K2}_one`]).toContain('{{count}}');
    }
    for (const l of LOCALES.filter((x) => x !== 'en')) {
      expect([l, dict[l][K1] === K1]).toEqual([l, false]);
    }
  });
});

// OUTOFRANGE-B1 (O1, 26/12/2026): the old K3 ended «, so it will not be charged to anyone»,
// which is false (a recorded bill IS charged); its true half stays as K3, and two new
// sentences join it: after the end, and a one-off of another month. The old key is gone.
describe("an expense whose dates do not hold the bill's month (item 22, OUTOFRANGE-B1)", () => {
  const K3 =
    'The expense «{{expense}}» starts in {{start}}, but this bill is for {{bill}}.';
  const K_END =
    'The expense «{{expense}}» ended in {{end}}, but this bill is for {{bill}}.';
  const K_ONE =
    'The expense «{{expense}}» is for {{month}}, but this bill is for {{bill}}.';
  const OLD_K3 =
    'The expense «{{expense}}» starts in {{start}}, but this bill is for {{bill}}, so it will not be charged to anyone.';

  it('the window says it with the expense\'s name and the two months', () => {
    const values = {
      expense: 'ΔΕΗ κοινοχρήστων',
      start: termMonthYearAccusative(2026110100, 'el'),
      end: termMonthYearAccusative(2026090100, 'el'),
      month: termMonthYearAccusative(2026090100, 'el'),
      bill: termMonthYearAccusative(2026100100, 'el')
    };
    expect(tFor('el')(K3, values)).toBe(
      'Η δαπάνη «ΔΕΗ κοινοχρήστων» ξεκινά τον Νοέμβριο 2026, ενώ ο λογαριασμός αφορά τον Οκτώβριο 2026.'
    );
    expect(tFor('el')(K_END, values)).toBe(
      'Η δαπάνη «ΔΕΗ κοινοχρήστων» έληξε τον Σεπτέμβριο 2026, ενώ ο λογαριασμός αφορά τον Οκτώβριο 2026.'
    );
    expect(tFor('el')(K_ONE, values)).toBe(
      'Η δαπάνη «ΔΕΗ κοινοχρήστων» αφορά τον Σεπτέμβριο 2026, ενώ ο λογαριασμός αφορά τον Οκτώβριο 2026.'
    );
    // (importing moment's Greek locale made it the default one; the English page has its own)
    moment.locale('en');
    const en = {
      ...values,
      start: termMonthYearAccusative(2026110100, 'en'),
      bill: termMonthYearAccusative(2026100100, 'en')
    };
    moment.locale('el');
    expect(tFor('en')(K3, en)).toBe(
      'The expense «ΔΕΗ κοινοχρήστων» starts in November 2026, but this bill is for October 2026.'
    );
  });

  // (R4: the sentence is one component, BillDatesWarning, shared by the window and the bell)
  it('the dialog passes the expense name and its start month for «starts later»', () => {
    const dialog = code('components/buildings/BillImportDialog.js');
    expect(dialog).toMatch(
      /'The expense «\{\{expense\}\}» starts in \{\{start\}\}, but this bill is for \{\{bill\}\}\.',\s*\{\s*expense: expense\.name,\s*start: termMonthYearAccusative\(\s*expense\.startTerm,\s*lang\s*\),\s*bill: termMonthYearAccusative\(billTerm, lang\)\s*\}/
    );
    expect(dialog).toContain(
      '<BillDatesWarning expense={targetExpense} billTerm={billTerm} />'
    );
  });

  it('every language has the three keys with their placeholders, and not the old one', () => {
    for (const l of LOCALES) {
      for (const [key, slots] of [
        [K3, ['{{expense}}', '{{start}}', '{{bill}}']],
        [K_END, ['{{expense}}', '{{end}}', '{{bill}}']],
        [K_ONE, ['{{expense}}', '{{month}}', '{{bill}}']]
      ]) {
        expect([l, typeof dict[l][key]]).toEqual([l, 'string']);
        for (const slot of slots) {
          expect([l, slot, dict[l][key].includes(slot)]).toEqual([l, slot, true]);
        }
      }
      expect([l, OLD_K3 in dict[l]]).toEqual([l, false]);
    }
  });
});

describe('the three old keys are gone (items 20-22, 25)', () => {
  const OLD = [
    'Bills saved. {{failed}} could not charge tenants — charge them from the building statement.',
    'The expense starts in {{start}} but this bill is for {{bill}} — it will not appear on that month’s statement.',
    'The photo could not be read: {{error}}. Send a clearer shot to the bot or record the bill manually.'
  ];
  const sources = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        return e.name === '__tests__' ? [] : sources(full);
      }
      return /\.jsx?$/.test(e.name) ? [fs.readFileSync(full, 'utf8')] : [];
    });
  const all = sources(path.resolve(__dirname, '..')).join('\n');

  it.each(OLD)('«%s» is in no language file and no source', (key) => {
    for (const l of LOCALES) expect([l, key in dict[l]]).toEqual([l, false]);
    expect(all.includes(key)).toBe(false);
  });
});

// --------------------------------------------------------------- items 23, 24

describe('the import window prints a server text only when it is marked (items 23, 24)', () => {
  const dialog = code('components/buildings/BillImportDialog.js');

  it('the parse toast: a marked 403, 413, 422 or 429, else its own words by status', () => {
    expect(dialog).toMatch(
      /greekReasonOf\(error, \{ statuses: \[403, 413, 422, 429\] \}\) \|\|\s*\(status === 413\s*\? t\('The files are too large — upload fewer at a time'\)\s*: status === 504\s*\? t\('The upload timed out — try fewer files at a time'\)\s*: t\('Failed to parse bill PDFs'\)\)/
    );
    expect(dialog).not.toContain('serverMessage');
    expect(dialog).not.toContain('error?.response?.data?.message');
  });

  it('what that accepts', () => {
    const accepts = { statuses: [403, 413, 422, 429] };
    const big = 'Ένα από τα αρχεία είναι πολύ μεγάλο για ανέβασμα (πάνω από 15 MB).';
    expect(greekReasonOf(refusal(413, big), accepts)).toBe(big);
    expect(greekReasonOf(unmarked(413, 'File too large'), accepts)).toBeNull();
    expect(greekReasonOf(unmarked(400, 'organization context is required for uploads'), accepts)).toBeNull();
    expect(greekReasonOf(refusal(504, 'Κάτι'), accepts)).toBeNull();
    expect(greekReasonOf({ message: 'timeout of 120000ms exceeded' }, accepts)).toBeNull();
  });

  it('the red card of a file: its marked reason, else «Μη αναγνώσιμο» (the bell\'s word)', () => {
    expect(dialog).toMatch(
      // (AMOUNT-G D4: the marked reason, each code it names said by the card's own label)
      /<div className="text-sm text-destructive">\s*\{withFieldLabels\(markedText\(result\), p\.missingFields, t\) \|\|\s*t\('Unreadable'\)\}\s*<\/div>/
    );
    expect(dict.el.Unreadable).toBe('Μη αναγνώσιμο');
    const reason = 'Δεν βρέθηκε αριθμός παροχής';
    expect(markedText({ error: reason, el: true })).toBe(reason);
    expect(markedText({ error: 'OCR busy (queue full); retry shortly' })).toBeNull();
    expect(markedText({ error: reason, el: 'true' })).toBeNull();
  });

  it('the comments that quoted the old behaviour say what is true now', () => {
    expect(dialog).not.toMatch(/SHOW THE SERVER'S MESSAGE/);
    expect(dialog).not.toMatch(/Any other \(the 409 duplicate,/);
  });
});
