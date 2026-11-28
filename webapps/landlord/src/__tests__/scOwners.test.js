import fs from 'fs';
import path from 'path';
import { minusUnlessZero } from '../utils/numberformat';
import {
  ownerContactErrorText,
  ownerSendFailureText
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
    expect(src('pages/[organization]/owners/index.js')).toContain(
      'ownerSendFailureText('
    );
  });
});
