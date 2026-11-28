import fs from 'fs';
import path from 'path';
import ejs from 'ejs';
import { minusUnlessZero } from '../utils/numberformat';
import transCore from 'next-translate/lib/cjs/transCore';
import {
  ownerContactErrorText,
  ownerSendFailureText,
  ownerSentToast
} from '../utils/ownerMessages';

// Order SC — owners, invoices, overview, the tenant form: the Greek the app
// already has, and the approved wording (sheet 1, 28/11/2026).

const LANGS = ['el', 'en', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR'];
const LOCALES = path.resolve(__dirname, '../../locales');
const load = (lang) =>
  JSON.parse(fs.readFileSync(path.join(LOCALES, lang, 'common.json'), 'utf8'));
const dict = Object.fromEntries(LANGS.map((l) => [l, load(l)]));
const src = (p) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8');

// next-translate's rule for the keys used here: a call with `count` 1 reads
// `key_one` when el has it; every other call reads `key`; `{{x}}` is filled in.
const makeT =
  (d) =>
  (key, vars = {}) => {
    const base = vars.count === 1 && d[`${key}_one`] ? `${key}_one` : key;
    let s = d[base] ?? key;
    for (const [k, v] of Object.entries(vars)) s = s.split(`{{${k}}}`).join(v);
    return s;
  };
const tEl = makeT(dict.el);

describe('the three refusals of the owner contact card, in the Greek the card already has', () => {
  it.each([
    ['invalid phone', 'Μη έγκυρος αριθμός τηλεφώνου'],
    ['invalid email', 'Μη έγκυρο email'],
    ['invalid IBAN', 'Μη έγκυρος IBAN']
  ])('«%s» reads «%s»', (message, greek) => {
    expect(ownerContactErrorText(message, tEl)).toBe(greek);
  });

  it('shows any other message as it comes, and «Κάτι πήγε στραβά» when there is none', () => {
    expect(
      ownerContactErrorText('Cannot set contact info on the placeholder', tEl)
    ).toBe('Cannot set contact info on the placeholder');
    expect(ownerContactErrorText(undefined, tEl)).toBe('Κάτι πήγε στραβά');
    expect(ownerContactErrorText('', tEl)).toBe('Κάτι πήγε στραβά');
  });
});

describe('a failed e-mail send from «Ιδιοκτήτες» names who it failed for', () => {
  const owners = [
    { ownerKey: 'n:δοκιμη αλφα|999000011', name: 'ΔΟΚΙΜΗ ΑΛΦΑ' },
    { ownerKey: 'n:δοκιμη βητα|999000012', name: 'ΔΟΚΙΜΗ ΒΗΤΑ' },
    { ownerKey: 'n:δοκιμη γαμα|999000013', name: 'ΔΟΚΙΜΗ ΓΑΜΑ' }
  ];
  const answer = (data) => ({ response: { status: 500, data } });

  it('uses the sentence of the rents page, with the owners’ names', () => {
    const text = ownerSendFailureText(
      answer([
        { ownerKey: owners[0].ownerKey, error: 'connect ECONNREFUSED' },
        { ownerKey: owners[1].ownerKey, skipped: true },
        { ownerKey: owners[2].ownerKey, error: 'timeout' }
      ]),
      owners,
      tEl
    );
    expect(text).toBe(
      'Απέτυχε η αποστολή email σε 2 παραλήπτες: ΔΟΚΙΜΗ ΑΛΦΑ, ΔΟΚΙΜΗ ΓΑΜΑ'
    );
  });

  it('never prints an owner key (it holds the name and the tax number)', () => {
    const text = ownerSendFailureText(
      answer([{ ownerKey: 'n:άγνωστος|999000099', error: 'x' }]),
      owners,
      tEl
    );
    expect(text).not.toContain('999000099');
  });

  it.each([
    ['no answer at all', {}],
    ['an answer that is not a list', answer({ status: 500, message: 'boom' })],
    ['an empty list', answer([])],
    ['a list without a failure', answer([{ ownerKey: 'x', status: {} }])],
    ['a list of skipped owners', answer([{ ownerKey: 'x', skipped: true }])]
  ])('says «Κάτι πήγε στραβά» as before for %s', (_what, error) => {
    expect(ownerSendFailureText(error, owners, tEl)).toBe('Κάτι πήγε στραβά');
  });
});

describe('what the owners page says after an e-mail send', () => {
  const owners = [
    { ownerKey: 'n:δοκιμη αλφα|999000011', name: 'ΔΟΚΙΜΗ ΑΛΦΑ' },
    { ownerKey: 'n:δοκιμη βητα|999000012', name: 'ΔΟΚΙΜΗ ΒΗΤΑ' }
  ];
  const [alfa, vita] = owners.map((o) => o.ownerKey);
  const sentOk = (ownerKey) => ({
    ownerKey,
    status: [{ status: { id: 'x' } }]
  });
  const failed = (ownerKey) => ({ ownerKey, error: 'connect ECONNREFUSED' });
  // what the page does with an answer: a resolved list (200, 207) or a refusal (500, no answer)
  const afterAnswer = (rows) => ownerSentToast(rows, owners, tEl);
  const afterRefusal = (error) => ({
    type: 'error',
    text: ownerSendFailureText(error, owners, tEl)
  });

  it('all sent: «Εκκαθαριστικά ιδιοκτητών στάλθηκαν», as before', () => {
    expect(afterAnswer([sentOk(alfa), sentOk(vita)])).toEqual({
      type: 'success',
      text: dict.el['Owner statements sent']
    });
  });

  it('one of two fails (207): the failure is named, the one that was sent is not', () => {
    expect(afterAnswer([sentOk(alfa), failed(vita)])).toEqual({
      type: 'error',
      text: 'Απέτυχε η αποστολή email σε 1 παραλήπτες: ΔΟΚΙΜΗ ΒΗΤΑ'
    });
  });

  it('all fail (500): both are named', () => {
    expect(
      afterRefusal({
        response: { status: 500, data: [failed(alfa), failed(vita)] }
      })
    ).toEqual({
      type: 'error',
      text: 'Απέτυχε η αποστολή email σε 2 παραλήπτες: ΔΟΚΙΜΗ ΑΛΦΑ, ΔΟΚΙΜΗ ΒΗΤΑ'
    });
  });

  it('the request itself fails with no list: «Κάτι πήγε στραβά», as before', () => {
    expect(afterRefusal({ message: 'Network Error' })).toEqual({
      type: 'error',
      text: 'Κάτι πήγε στραβά'
    });
    expect(afterRefusal({ response: { status: 401, data: {} } }).text).toBe(
      'Κάτι πήγε στραβά'
    );
  });

  it('an owner that was skipped (sent a moment ago) is not a failure', () => {
    expect(
      afterAnswer([{ ownerKey: alfa, skipped: true, reason: 'recently sent' }])
        .type
    ).toBe('success');
  });
});

describe('the projection table’s minus sign', () => {
  it.each([
    [0, ''],
    [0.001, ''],
    [0.004, ''],
    [-0.004, ''],
    [undefined, ''],
    [NaN, ''],
    [0.005, '−'],
    [0.01, '−'],
    [12.5, '−'],
    [1234.56, '−'],
    [-12.5, '−']
  ])('%p → «%s»', (value, sign) => {
    expect(minusUnlessZero(value)).toBe(sign);
  });
});

describe('where the words are chosen', () => {
  const ownerStatements = src('components/accounting/OwnerStatements.js');
  const tenantSettlements = src('components/accounting/TenantSettlements.js');

  it('the month pickers show moment’s short month, not the first three letters', () => {
    for (const code of [ownerStatements, tenantSettlements]) {
      expect(code).not.toMatch(/monthName\.slice\(0,\s*3\)/);
      expect(code).toMatch(/\.format\('MMM'\)/);
    }
  });

  it('the owner statement is a «Εκκαθαριστικό», the tenant’s stays a «Απόδειξη»', () => {
    expect(ownerStatements).toContain("t('Statement')");
    expect(ownerStatements).toContain("t('Download {{count}} statements'");
    expect(ownerStatements).not.toContain("t('Receipt')");
    expect(ownerStatements).not.toContain('receipts');
    expect(tenantSettlements).toContain("t('Receipt')");
    expect(tenantSettlements).toContain("t('Download {{count}} receipts'");
  });

  it('the zero of the projection table carries no minus', () => {
    const page = src('pages/[organization]/overview/[year].js');
    expect(page).not.toContain("{r.neg ? '−' : ''}");
    expect(page.match(/minusUnlessZero\(/g)).toHaveLength(3);
  });

  it('the owner contact card and the owners page use the helpers', () => {
    expect(src('components/owners/OwnerContactCard.js')).toContain(
      'ownerContactErrorText('
    );
    const page = src('pages/[organization]/owners/index.js');
    expect(page).toContain('ownerSendFailureText(');
    expect(page).toContain('ownerSentToast(');
  });
});

// ── PART 2: the approved wording ─────────────────────────────────────────────

// Every key the order adds, with the Greek the owner approved, character for
// character. en is the key itself (or its singular); the other four are a plain
// translation, so they only have to exist.
const APPROVED = {
  'Please correct the highlighted fields':
    'Διορθώστε τα πεδία που είναι σημειωμένα.',
  'Company name': 'Επωνυμία εταιρείας',
  'This Tax ID already belongs to {{name}}':
    'Αυτό το ΑΦΜ ανήκει ήδη στον ενοικιαστή {{name}}.',
  'Two tenants sharing a Tax ID are treated as the same person on the owner and money screens.':
    'Δύο ενοικιαστές με το ίδιο ΑΦΜ θεωρούνται το ίδιο πρόσωπο στις οθόνες των ιδιοκτητών και των χρημάτων.',
  'The statement could not be created. Try again.':
    'Το εκκαθαριστικό δεν μπόρεσε να δημιουργηθεί. Δοκιμάστε ξανά.',
  Dialog: 'Παράθυρο',
  '{{count}} SMS could not be sent_one': '{{count}} SMS δεν στάλθηκε',
  '{{count}} owner statements could not be sent_one':
    '{{count}} εκκαθαριστικό δεν στάλθηκε',
  'Payments made': 'Πληρωμές',
  'Download Excel': 'Λήψη Excel'
};

describe('the words of the order', () => {
  describe.each(Object.entries(APPROVED))('«%s»', (key, greek) => {
    it('is in all six languages', () => {
      for (const lang of LANGS) {
        expect(typeof dict[lang][key]).toBe('string');
        expect(dict[lang][key].trim()).not.toBe('');
      }
    });
    it('reads in Greek exactly as approved', () => {
      expect(dict.el[key]).toBe(greek);
    });
  });

  it('the four texts of the tenant form have a Greek, and en says the same as the key', () => {
    for (const key of [
      'Please correct the highlighted fields',
      'Company name',
      'This Tax ID already belongs to {{name}}',
      'Two tenants sharing a Tax ID are treated as the same person on the owner and money screens.'
    ]) {
      expect(dict.en[key]).toBe(key);
      expect(dict.el[key]).not.toBe(key);
    }
  });

  it('a count of one reads in the singular, in Greek', () => {
    expect(tEl('{{count}} SMS could not be sent', { count: 1 })).toBe(
      '1 SMS δεν στάλθηκε'
    );
    expect(tEl('{{count}} SMS could not be sent', { count: 2 })).toBe(
      '2 SMS δεν στάλθηκαν'
    );
    expect(
      tEl('{{count}} owner statements could not be sent', { count: 1 })
    ).toBe('1 εκκαθαριστικό δεν στάλθηκε');
    expect(
      tEl('{{count}} owner statements could not be sent', { count: 3 })
    ).toBe('3 εκκαθαριστικά δεν στάλθηκαν');
  });

  it('«πληρωμένα» for the amounts, and «paid» has no other caller', () => {
    expect(dict.el.paid).toBe('πληρωμένα');
    // `t('paid')` is called once, by the owner page; the other places that read
    // a paid state use the key `Paid`, which keeps its Greek.
    const callers = [];
    const walk = (dir) => {
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, f.name);
        if (f.isDirectory()) {
          if (f.name !== '__tests__') walk(p);
        } else if (/\.jsx?$/.test(f.name)) {
          if (/\bt\(\s*['"`]paid['"`]/.test(fs.readFileSync(p, 'utf8'))) {
            callers.push(path.relative(path.resolve(__dirname, '..'), p));
          }
        }
      }
    };
    walk(path.resolve(__dirname, '..'));
    expect(callers).toEqual([
      path.join('pages', '[organization]', 'owners', '[id].js')
    ]);
  });

  it('the explainer of the «Λοιποί ιδιοκτήτες» row says «των λοιπών ιδιοκτητών», the rest unchanged', () => {
    const key =
      'This is the un-named co-owner share of {{unit}}. Record the real owner by adding their name and Α.Φ.Μ. on the unit; this balance then moves to that owner automatically.';
    expect(dict.el[key]).toBe(
      'Αυτό είναι το μερίδιο των λοιπών ιδιοκτητών για {{unit}}. Καταχωρίστε τον πραγματικό ιδιοκτήτη προσθέτοντας το όνομα και το Α.Φ.Μ. του στη μονάδα· το υπόλοιπο θα μεταφερθεί αυτόματα σε αυτόν.'
    );
  });

  it('the keys that keep their Greek for their other callers keep it', () => {
    expect(dict.el.Paid).toBe('Εισπράξεις');
    expect(dict.el.Receipt).toBe('Απόδειξη');
    expect(dict.el['Download CSV']).toBe('Λήψη CSV');
    expect(dict.el['Download {{count}} receipts']).toBe(
      'Λήψη {{count}} αποδείξεων'
    );
    expect(dict.el.Outstanding).toBe('Οφειλές');
    expect(dict.el.Close).toBe('Κλείσιμο');
    expect(dict.el.Statement).toBe('Εκκαθαριστικό');
    expect(tEl('Download {{count}} statements', { count: 1 })).toBe(
      'Λήψη 1 εκκαθαριστικού'
    );
  });
});

describe('where the approved wording is chosen', () => {
  const ownerStatements = src('components/accounting/OwnerStatements.js');
  const tenantSettlements = src('components/accounting/TenantSettlements.js');

  it('the buttons that deliver an Excel file say so; the ones that deliver CSV still say CSV', () => {
    expect(ownerStatements).toContain("aria-label={t('Download Excel')}");
    expect(tenantSettlements).toContain("aria-label={t('Download Excel')}");
    for (const f of ['IncomingTenants', 'OutgoingTenants']) {
      expect(src(`components/accounting/${f}.js`)).toContain(
        "aria-label={t('Download CSV')}"
      );
    }
    const page = src('pages/[organization]/accounting/[year].js');
    expect(page).toContain("t('Payments - {{year}}.xlsx'");
    expect(page).toContain("t('Owner payments - {{year}}.xlsx'");
    expect(page).toContain("t('Incoming tenants - {{year}}.csv'");
  });

  it('a statement that cannot be made says so', () => {
    const page = src('pages/[organization]/accounting/[year].js');
    expect(page).toContain(
      "t('The statement could not be created. Try again.')"
    );
    // the shared download helper is not changed for its other callers
    const fetchJs = src('utils/fetch.js');
    const body = fetchJs.slice(
      fetchJs.indexOf('export const downloadDocument')
    );
    expect(body.slice(0, body.indexOf('};'))).not.toMatch(/catch|toast/);
  });

  it('what an owner paid is «Πληρωμές» (three places), and the year chart’s «Οφειλές» is bare', () => {
    const chart = src('components/dashboard/ExpensesYearFigures.js');
    expect(chart.match(/t\('Payments made'\)/g)).toHaveLength(2);
    expect(chart).not.toContain("t('Paid')");
    expect(chart).not.toContain("t('this month')");
    const ownerPage = src('pages/[organization]/owners/[id].js');
    expect(ownerPage).toContain("{t('Payments made')}:");
    expect(ownerPage).not.toContain("t('Paid')");
  });

  it('the screen-reader texts of the dialogs and sheets are translated', () => {
    for (const f of ['components/ui/dialog.js', 'components/ui/sheet.js']) {
      const code = src(f);
      expect(code).not.toContain('>Close<');
      expect(code).toContain("{t('Close')}");
    }
    const rd = src('components/ResponsiveDialog.js');
    expect(rd).not.toContain('>Dialog<');
    expect(rd.match(/\{t\('Dialog'\)\}/g)).toHaveLength(2);
  });
});

describe('the owner statement on paper', () => {
  const TEMPLATES = path.resolve(
    __dirname,
    '../../../../services/pdfgenerator/templates'
  );
  const pdfLocale = (lang) =>
    JSON.parse(
      fs.readFileSync(path.join(TEMPLATES, 'locales', `${lang}.json`), 'utf8')
    );

  it('«Period» is in all six languages of the paper, «Περίοδος» in Greek', () => {
    for (const lang of LANGS) {
      const d = pdfLocale(lang);
      expect(typeof d.Period).toBe('string');
      expect(d.Period.trim()).not.toBe('');
    }
    expect(pdfLocale('el').Period).toBe('Περίοδος');
    expect(pdfLocale('en').Period).toBe('Period');
    expect(pdfLocale('el')['Rental period']).toBe('Περίοδος μίσθωσης');
  });

  // The reference block as each document includes it.
  const block = (locals) => {
    const d = pdfLocale('el');
    return ejs.render(
      fs.readFileSync(
        path.join(TEMPLATES, 'partials', 'customerreference.ejs'),
        'utf8'
      ),
      {
        _: { t: (k) => d[k] ?? k, formatTerm: () => '11/2026' },
        rent: { billingReference: 'X', period: 2026110100 },
        tenant: { contract: { lease: { timeRange: 'months' } } },
        ...locals
      }
    );
  };
  const labels = (html) =>
    [...html.matchAll(/ref-label">([^<]*)</g)].map((m) => m[1]);
  // The locals a document passes when it includes the reference block.
  const localsOf = (file) => {
    const template = fs.readFileSync(path.join(TEMPLATES, file), 'utf8');
    const passed = template.match(
      /include\('partials\/customerreference\.ejs',\s*\{([^}]*)\}\)/
    )[1];
    // eslint-disable-next-line no-new-func
    return new Function('rent', `return {${passed}};`)({});
  };

  it('the owner statement titles its period «Περίοδος»', () => {
    expect(labels(block(localsOf('owner_statement.ejs')))).toEqual([
      pdfLocale('el')['Statement number'],
      'Περίοδος'
    ]);
  });

  it('the tenant documents keep «Περίοδος μίσθωσης»', () => {
    for (const f of [
      'rentcall.ejs',
      'rentcall_reminder.ejs',
      'rentcall_last_reminder.ejs',
      'invoice.ejs'
    ]) {
      expect(labels(block(localsOf(f)))[1]).toBe('Περίοδος μίσθωσης');
    }
  });
});

describe('the screens this order touches ask only for keys all six languages have', () => {
  // The files the order changed. A key is a `t('…')` with a literal text, read
  // the way the gate reads it, with the comments left out.
  const SCREENS = [
    'components/ResponsiveDialog.js',
    'components/accounting/OwnerStatements.js',
    'components/accounting/TenantSettlements.js',
    'components/dashboard/ExpensesYearFigures.js',
    'components/owners/OwnerContactCard.js',
    'components/ui/dialog.js',
    'components/ui/sheet.js',
    'pages/[organization]/accounting/[year].js',
    'pages/[organization]/overview/[year].js',
    'pages/[organization]/owners/[id].js',
    'pages/[organization]/owners/index.js',
    'utils/ownerMessages.js'
  ];
  const withoutComments = (code) =>
    code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const keysOf = (file) => {
    const found = new Set();
    const re = /\bt\(\s*(['"`])((?:\\.|(?!\1).)+)\1/g;
    const code = withoutComments(src(file));
    let m;
    while ((m = re.exec(code))) {
      const key = m[2].replace(/\\(['"`])/g, '$1');
      if (!key.includes('${')) found.add(key);
    }
    return found;
  };

  it.each(SCREENS)('%s', (file) => {
    const keys = keysOf(file);
    expect(keys.size).toBeGreaterThan(0);
    const missing = [];
    for (const lang of LANGS) {
      for (const key of keys) {
        if (typeof dict[lang][key] !== 'string' || !dict[lang][key].trim()) {
          missing.push(`${lang}: ${key}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('a count of one, of none and of many', () => {
  // The singular forms this order added to a language file. A figure typed into
  // them is wrong where the language gives the singular to zero (French,
  // Portuguese): «Télécharger 1 relevé» for none. The figure comes from the count.
  const ADDED_ONE = {
    '{{count}} SMS could not be sent_one': LANGS,
    '{{count}} owner statements could not be sent_one': LANGS,
    'Download {{count}} statements_one': ['fr-FR', 'de-DE', 'es-CO', 'pt-BR'],
    '{{count}} buildings_one': ['fr-FR', 'de-DE', 'es-CO', 'pt-BR']
  };

  it.each(
    Object.entries(ADDED_ONE).flatMap(([key, langs]) =>
      langs.map((lang) => [lang, key])
    )
  )('%s «%s» takes its figure from {{count}}', (lang, key) => {
    const value = dict[lang][key];
    expect(value).toContain('{{count}}');
    expect(value).not.toMatch(/1/);
  });

  // The real engine of the app, with each language's own plural rules.
  const realT = (lang) =>
    transCore({
      config: {
        defaultNS: 'common',
        keySeparator: false,
        nsSeparator: false,
        logger: () => {}
      },
      allNamespaces: { common: dict[lang] },
      pluralRules: new Intl.PluralRules(lang),
      lang
    });
  const KEYS = [
    '{{count}} SMS could not be sent',
    '{{count}} owner statements could not be sent',
    'Download {{count}} statements',
    '{{count}} buildings'
  ];

  it.each(LANGS.flatMap((lang) => KEYS.map((key) => [lang, key])))(
    '%s «%s» shows the count it is given: 0, 1, 2, 21',
    (lang, key) => {
      const t = realT(lang);
      for (const count of [0, 1, 2, 21]) {
        const text = t(key, { count });
        expect(text).toMatch(new RegExp(`(?<!\\d)${count}(?!\\d)`));
        expect(text).not.toContain('{{');
      }
    }
  );
});

describe('«Record an owner payment» is a payment BY the owner', () => {
  it.each([
    ['en', /owner payment/, /to the owner/],
    ['de-DE', /Eigentümerzahlung/, /an (den )?Eigentümer/],
    ['fr-FR', /du propriétaire/, /au propriétaire/],
    ['es-CO', /del propietario/, /al propietario/],
    ['pt-BR', /do proprietário/, /ao proprietário/]
  ])('%s', (lang, by, to) => {
    const value = dict[lang]['Record an owner payment'];
    expect(value).toMatch(by);
    expect(value).not.toMatch(to);
  });
});
