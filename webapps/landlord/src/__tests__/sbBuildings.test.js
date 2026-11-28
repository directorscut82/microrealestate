import fs from 'fs';
import path from 'path';
import transCore from 'next-translate/lib/cjs/transCore';
import i18nConfig from '../../i18n';
import { formatDecimal } from '../utils/numberformat';
import {
  baseSchema as contractorSchema,
  contractorSaveErrorKey
} from '../components/buildings/ContractorList';

// ORDER SB — the buildings screens' wording. Part 1: Greek the app already has,
// shown where it was not (four messages printed without t(), a contractor's ΑΦΜ,
// the «0.00» placeholders). Synthetic data only: ΑΦΜ from the 9990000xx band.

const LOCALES = ['el', 'en', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR'];
const load = (l) =>
  JSON.parse(
    fs.readFileSync(
      path.resolve(__dirname, `../../locales/${l}/common.json`),
      'utf8'
    )
  );
const dict = Object.fromEntries(LOCALES.map((l) => [l, load(l)]));
const src = (rel) =>
  fs.readFileSync(path.resolve(__dirname, `../components/buildings/${rel}`), 'utf8');

// next-translate's own `t` over a language file: plural keys, interpolation and the
// "missing key comes back as the key" behaviour are the library's, not a mirror.
const tFor = (lang) =>
  transCore({
    config: { ...i18nConfig, defaultNS: 'common' },
    allNamespaces: { common: dict[lang] },
    pluralRules: new Intl.PluralRules(lang),
    lang
  });

const hasGreek = (s) => /[Α-Ωα-ωά-ώ]/.test(s);

describe('B-05a/c/d/g — four validation messages went to the screen without t()', () => {
  it.each([
    ['ExpenseFormDialog.js', /\{t\(errors\.amount\.message\)\}/, /\{errors\.amount\.message\}/],
    [
      'ExpenseFormDialog.js',
      /t\(\s*errors\.customAllocations\.message \|\|\s*errors\.customAllocations\.root\?\.message \|\|\s*'Pick a unit to bill'\s*\)/,
      /errors\.customAllocations\.message \|\|\s*errors\.customAllocations\.root\?\.message \|\|\s*t\('Pick a unit to bill'\)/
    ],
    ['UnitList.js', /\{t\(errors\.owners\[idx\]\.name\.message\)\}/, /\{errors\.owners\[idx\]\.name\.message\}/],
    ['NewBuildingDialog.js', /\{t\(errors\.zipCode\.message\)\}/, /\{errors\.zipCode\.message\}/]
  ])('%s prints the message through t()', (file, wrapped, raw) => {
    const code = src(file);
    expect(wrapped.test(code)).toBe(true);
    expect(raw.test(code)).toBe(false);
  });

  it.each([
    'Amount is required for non-recurring expenses',
    'Pick a unit to bill',
    'Name is required',
    'Postal code must be 5 digits'
  ])('«%s» has Greek, and a value in every language', (key) => {
    expect(hasGreek(dict.el[key])).toBe(true);
    expect(dict.el[key]).not.toBe(key);
    for (const l of LOCALES) {
      expect(typeof dict[l][key]).toBe('string');
      expect(dict[l][key].trim()).not.toBe('');
    }
  });
});

describe('B-17 — a contractor ΑΦΜ with a wrong check digit', () => {
  const contractor = (taxId) => ({
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    specialty: 'general',
    ...(taxId === undefined ? {} : { taxId })
  });
  const taxIdIssues = (taxId) => {
    const r = contractorSchema.safeParse(contractor(taxId));
    return r.success ? [] : r.error.issues.filter((i) => i.path[0] === 'taxId');
  };

  it('is refused under the ΑΦΜ field, with the key the building form uses', () => {
    const issues = taxIdIssues('999000007');
    expect(issues).toHaveLength(1);
    expect(issues[0].message).toBe('Invalid AFM checksum');
  });

  it('a valid ΑΦΜ, an empty one and an absent one stay allowed', () => {
    expect(taxIdIssues('999000006')).toEqual([]);
    expect(taxIdIssues(' 999000006 ')).toEqual([]);
    expect(taxIdIssues('')).toEqual([]);
    expect(taxIdIssues(undefined)).toEqual([]);
  });

  it('the key has its Greek', () => {
    expect(dict.el['Invalid AFM checksum']).toBe(
      'Μη έγκυρο ΑΦΜ (λάθος ψηφίο ελέγχου)'
    );
  });

  it('the form prints that message through t(), under the ΑΦΜ field', () => {
    expect(/\{t\(errors\.taxId\.message\)\}/.test(src('ContractorList.js'))).toBe(true);
  });

  describe('what a refused save says', () => {
    const rejected = (status, message) => ({ response: { status, data: { status, message } } });
    const DUP_NAME =
      'A contractor with this name and specialty already exists on this building';
    const DUP_TAX = 'A contractor with this Tax ID already exists';

    it('a duplicate name is the «already exists» sentence', () => {
      expect(contractorSaveErrorKey(rejected(422, DUP_NAME))).toBe(DUP_NAME);
    });

    it('a duplicate ΑΦΜ is the sentence about the ΑΦΜ', () => {
      expect(contractorSaveErrorKey(rejected(422, DUP_TAX))).toBe(DUP_TAX);
    });

    it.each([
      'contractor taxId is not a valid Greek AFM (9 digits + checksum)',
      'contractor specialty is required',
      'invalid specialty: x',
      'Contractor name is required',
      undefined
    ])('any other 422 («%s») is «Something went wrong»', (message) => {
      expect(contractorSaveErrorKey(rejected(422, message))).toBe(
        'Something went wrong'
      );
    });

    it('a failure that is not a 422 is «Something went wrong» too', () => {
      expect(contractorSaveErrorKey(rejected(500, DUP_NAME))).toBe(
        'Something went wrong'
      );
      expect(contractorSaveErrorKey(new Error('Network Error'))).toBe(
        'Something went wrong'
      );
    });

    it('both sentences are the ones the server sends', () => {
      const server = fs.readFileSync(
        path.resolve(
          __dirname,
          '../../../../services/api/src/managers/buildingmanager.ts'
        ),
        'utf8'
      );
      expect(server.includes(`'${DUP_NAME}'`)).toBe(true);
      expect(server.includes(`'${DUP_TAX}'`)).toBe(true);
    });

    it('both sentences have Greek', () => {
      expect(dict.el[DUP_NAME]).toBe(
        'Υπάρχει ήδη εργολάβος με αυτό το όνομα και την ίδια ειδικότητα σε αυτό το κτίριο'
      );
      expect(dict.el[DUP_TAX]).toBe('Υπάρχει ήδη εργολάβος με αυτό το ΑΦΜ');
    });

    it('the form shows the sentence the helper picks, not a fixed one', () => {
      const code = src('ContractorList.js');
      expect(
        /toast\.error\(t\(contractorSaveErrorKey\(error\)\)\)/.test(code)
      ).toBe(true);
      expect(
        /status === 422\)\s*\{\s*toast\.error\(\s*t\(\s*'A contractor with this name/.test(code)
      ).toBe(false);
    });
  });
});

describe('A-25f (buildings) — an empty amount input shows zero the way the organisation writes it', () => {
  it('Greek writes «0,00», English «0.00»', () => {
    expect(formatDecimal('el', 0, 2)).toBe('0,00');
    expect(formatDecimal('el-GR', 0, 2)).toBe('0,00');
    expect(formatDecimal('en', 0, 2)).toBe('0.00');
  });

  it('no currency sign, and the digits asked for', () => {
    expect(formatDecimal('el', 0, 2)).not.toMatch(/€/);
    expect(formatDecimal('el', 90, 1)).toBe('90,0');
    expect(formatDecimal('el', 1234.5, 2)).toBe('1.234,50');
  });

  it.each([
    'MonthlyStatement.js',
    'BuildingExpensePanel.js',
    'UncollectedPaymentDialog.js'
  ])('%s has no «0.00» placeholder left, and asks formatDecimal', (file) => {
    const code = src(file);
    expect(/placeholder="0\.00"/.test(code)).toBe(false);
    expect(/placeholder=\{formatDecimal\(/.test(code)).toBe(true);
  });
});
