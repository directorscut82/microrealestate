import fs from 'fs';
import path from 'path';
import transCore from 'next-translate/lib/cjs/transCore';
import i18nConfig from '../../i18n';
import { formatDecimal } from '../utils/numberformat';
import { buildSchema } from '../components/buildings/BuildingForm';
import {
  baseSchema as contractorSchema,
  contractorSaveErrorKey
} from '../components/buildings/ContractorList';
import {
  allocationsErrorText,
  expenseSchema
} from '../components/buildings/ExpenseFormDialog';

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

// ───────────────────────── Part 2 — the wording the owner approved (sheet 1) ─────────────────────────

// The owner's Greek, character for character. A change here is a change of the approved text.
const APPROVED_EL = {
  'Percentages must sum to 100% (now {{sum}}%).':
    'Τα ποσοστά πρέπει να αθροίζουν 100% (τώρα {{sum}}%).',
  'The year built must be between 1800 and 2099.':
    'Το έτος κατασκευής πρέπει να είναι από 1800 έως 2099.',
  'Total floors must be at least 1.':
    'Οι συνολικοί όροφοι πρέπει να είναι τουλάχιστον 1.',
  'This expense has {{count}} months of recorded charges._one':
    'Αυτή η δαπάνη έχει {{count}} μήνα καταγεγραμμένων χρεώσεων.',
  '{{total}} € ÷ {{count}} units = {{share}} €_one':
    '{{total}} € ÷ {{count}} μονάδα = {{share}} €',
  'vacant-unit share: {{pool}} € ÷ {{count}} units = {{share}} €_one':
    'μερίδιο κενής μονάδας: {{pool}} € ÷ {{count}} μονάδα = {{share}} €',
  '{{count}} need assignment': '{{count}} χρειάζονται αντιστοίχιση',
  '{{count}} need assignment_one': '{{count}} χρειάζεται αντιστοίχιση',
  '{{count}} ready': '{{count}} έτοιμοι',
  '{{count}} ready_one': '{{count}} έτοιμος',
  '{{saved}} of {{total}} bills saved. {{failed}} could not be saved (already exist or invalid).':
    'Αποθηκεύτηκαν: {{saved}} από {{total}}. Δεν αποθηκεύτηκαν: {{failed}} (υπάρχουν ήδη ή είναι άκυροι).',
  'One-time charge: it goes on the rent of its own month only.':
    'Εφάπαξ χρέωση: μπαίνει στο ενοίκιο μόνο του μήνα της.'
};
const OLD_ONE_OFF_KEY =
  'One-time charge, not included in monthly rent calculations.';
const placeholders = (text) => (text.match(/\{\{\w+\}\}/g) || []).sort();

describe('the approved wording is in the Greek file, and every language has the key', () => {
  it.each(Object.entries(APPROVED_EL))('el «%s»', (key, greek) => {
    expect(dict.el[key]).toBe(greek);
  });

  it.each(Object.keys(APPROVED_EL))(
    '«%s» exists in all six languages, with the same placeholders',
    (key) => {
      const base = key.replace(/_one$/, '');
      for (const l of LOCALES) {
        expect(typeof dict[l][key]).toBe('string');
        expect(dict[l][key].trim()).not.toBe('');
        expect(placeholders(dict[l][key])).toEqual(placeholders(base));
      }
    }
  );

  it('the one-off hint carries its new English sentence as the key, and the old key is gone everywhere', () => {
    const key = 'One-time charge: it goes on the rent of its own month only.';
    expect(dict.en[key]).toBe(key);
    for (const l of LOCALES) {
      expect(OLD_ONE_OFF_KEY in dict[l]).toBe(false);
      expect(dict[l][key]).not.toBe(OLD_ONE_OFF_KEY);
    }
    const code = src('ExpenseList.js');
    expect(code.includes(`t('${key}')`)).toBe(true);
    expect(code.includes(OLD_ONE_OFF_KEY)).toBe(false);
  });
});

describe('B-05b — percentages that do not add up', () => {
  const unit = (n, value) => ({ propertyId: `unit-${n}`, value });
  const expense = (values) => ({
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    type: 'heating',
    amount: 100,
    allocationMethod: 'custom_percentage',
    isRecurring: true,
    customAllocations: values.map((v, i) => unit(i, v))
  });
  const KEY = 'Percentages must sum to 100% (now {{sum}}%).';
  const issues = (values) => {
    const r = expenseSchema.safeParse(expense(values));
    return r.success ? [] : r.error.issues;
  };

  it('30/30/30 is refused with the key — not a sentence built in code', () => {
    const found = issues([30, 30, 30]);
    expect(found).toHaveLength(1);
    expect(found[0].message).toBe(KEY);
    expect(found[0].path).toEqual(['customAllocations']);
  });

  it('100 (within a cent) is accepted', () => {
    expect(issues([50, 30, 20])).toEqual([]);
    expect(issues([33.33, 33.33, 33.34])).toEqual([]);
  });

  it('the screen reads «τώρα 90,0%» in Greek, with the decimal comma', () => {
    const allocations = [{ value: '30' }, { value: '30' }, { value: '30' }];
    expect(allocationsErrorText(tFor('el'), 'el', KEY, allocations)).toBe(
      'Τα ποσοστά πρέπει να αθροίζουν 100% (τώρα 90,0%).'
    );
  });

  it('one decimal, as the locale writes it', () => {
    const allocations = [{ value: 33.3 }, { value: '33,3'.replace(',', '.') }, { value: 0 }];
    expect(allocationsErrorText(tFor('el'), 'el', KEY, allocations)).toBe(
      'Τα ποσοστά πρέπει να αθροίζουν 100% (τώρα 66,6%).'
    );
    expect(allocationsErrorText(tFor('en'), 'en', KEY, allocations)).toBe(
      'Percentages must sum to 100% (now 66.6%).'
    );
  });

  it('other messages pass through, an absent message is empty', () => {
    expect(
      allocationsErrorText(tFor('el'), 'el', 'Pick a unit to bill', [])
    ).toBe(dict.el['Pick a unit to bill']);
    expect(allocationsErrorText(tFor('el'), 'el', undefined, [])).toBe('');
  });

  it('the allocations table shows it through the helper; no sentence is built in code', () => {
    const code = src('ExpenseFormDialog.js');
    expect(/\{allocationsErrorText\(\s*t,\s*locale,/.test(code)).toBe(true);
    expect(/currently \$\{/.test(code)).toBe(false);
  });
});

describe('B-05e / B-05f — year built and floors are refused in the form', () => {
  const YEAR = 'The year built must be between 1800 and 2099.';
  const FLOORS = 'Total floors must be at least 1.';
  const form = (extra) => ({
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    atakPrefix: '123456',
    hasElevator: false,
    hasCentralHeating: false,
    address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1', city: 'ΠΟΛΗ ΑΛΦΑ', zipCode: '10000' },
    ...extra
  });
  const issuesOn = (field, value) => {
    const r = buildSchema().safeParse(form({ [field]: value }));
    return r.success ? [] : r.error.issues.filter((i) => i.path[0] === field);
  };

  it.each([1700, '1700', '1799', 2100, '2100', 0, '0', 'abc'])(
    'a year built of %p is refused under the field',
    (value) => {
      const found = issuesOn('yearBuilt', value);
      expect(found).toHaveLength(1);
      expect(found[0].message).toBe(YEAR);
    }
  );

  it.each([1800, '1800', 2099, '2099', 1975, '', undefined])(
    'a year built of %p is accepted',
    (value) => {
      expect(issuesOn('yearBuilt', value)).toEqual([]);
    }
  );

  it.each([0, '0', -1, '-3', '0.5'])(
    'a floor count of %p is refused under the field',
    (value) => {
      const found = issuesOn('totalFloors', value);
      expect(found).toHaveLength(1);
      expect(found[0].message).toBe(FLOORS);
    }
  );

  it.each([1, '1', '12', 200, '', undefined])(
    'a floor count of %p is accepted',
    (value) => {
      expect(issuesOn('totalFloors', value)).toEqual([]);
    }
  );

  it('the form prints both under their fields, through t()', () => {
    const code = src('BuildingForm.js');
    expect(/\{t\(errors\.yearBuilt\.message\)\}/.test(code)).toBe(true);
    expect(/\{t\(errors\.totalFloors\.message\)\}/.test(code)).toBe(true);
  });
});

describe('a count of one is written in the singular (next-translate\'s own plural lookup, over the Greek file)', () => {
  const el = tFor('el');

  it('B-14a — the delete dialog', () => {
    const key = 'This expense has {{count}} months of recorded charges.';
    expect(el(key, { count: 1 })).toBe(
      'Αυτή η δαπάνη έχει 1 μήνα καταγεγραμμένων χρεώσεων.'
    );
    expect(el(key, { count: 5 })).toBe(
      'Αυτή η δαπάνη έχει 5 μήνες καταγεγραμμένων χρεώσεων.'
    );
  });

  it('B-14b — the charge line, and its vacant-unit twin', () => {
    const key = '{{total}} € ÷ {{count}} units = {{share}} €';
    const q = { total: '50,00', share: '50,00' };
    expect(el(key, { ...q, count: 1 })).toBe('50,00 € ÷ 1 μονάδα = 50,00 €');
    expect(el(key, { ...q, count: 3 })).toBe('50,00 € ÷ 3 μονάδες = 50,00 €');
    const twin = 'vacant-unit share: {{pool}} € ÷ {{count}} units = {{share}} €';
    const p = { pool: '50,00', share: '50,00' };
    expect(el(twin, { ...p, count: 1 })).toBe(
      'μερίδιο κενής μονάδας: 50,00 € ÷ 1 μονάδα = 50,00 €'
    );
    expect(el(twin, { ...p, count: 3 })).toBe(
      'μερίδιο κενής μονάδας: 50,00 € ÷ 3 μονάδες = 50,00 €'
    );
  });

  it('B-14c — «need assignment»', () => {
    expect(el('{{count}} need assignment', { count: 1 })).toBe(
      '1 χρειάζεται αντιστοίχιση'
    );
    expect(el('{{count}} need assignment', { count: 2 })).toBe(
      '2 χρειάζονται αντιστοίχιση'
    );
  });

  it('B-14e — «ready»', () => {
    expect(el('{{count}} ready', { count: 1 })).toBe('1 έτοιμος');
    expect(el('{{count}} ready', { count: 2 })).toBe('2 έτοιμοι');
  });

  it('B-14d — the import summary no longer leans on a count being one', () => {
    expect(
      el(
        '{{saved}} of {{total}} bills saved. {{failed}} could not be saved (already exist or invalid).',
        { saved: 0, total: 1, failed: 1 }
      )
    ).toBe('Αποθηκεύτηκαν: 0 από 1. Δεν αποθηκεύτηκαν: 1 (υπάρχουν ήδη ή είναι άκυροι).');
  });

  it('the screens hand the count to t() — not beside it', () => {
    const imp = src('BillImportDialog.js');
    expect(
      /t\(\s*'\{\{count\}\} ready',\s*\{\s*count:\s*confirmableCount\s*\}\s*\)/.test(imp)
    ).toBe(true);
    expect(
      /t\(\s*'\{\{count\}\} need assignment',\s*\{\s*count:\s*unassignedCount\s*\}\s*\)/.test(imp)
    ).toBe(true);
    expect(/\{confirmableCount\} \{t\(/.test(imp)).toBe(false);
    expect(/\{unassignedCount\} \{t\(/.test(imp)).toBe(false);
    expect(
      /t\(\s*'This expense has \{\{count\}\} months of recorded charges\.',\s*\{\s*count:/.test(
        src('ExpenseList.js')
      )
    ).toBe(true);
    const panel = src('BuildingExpensePanel.js');
    expect(/\{\{total\}\} € ÷ \{\{count\}\} units = \{\{share\}\} €',\s*\{[^}]*count: basis\.count/.test(panel)).toBe(true);
    expect(/vacant-unit share: \{\{pool\}\} € ÷ \{\{count\}\} units = \{\{share\}\} €',\s*\{[^}]*count: basis\.count/.test(panel)).toBe(true);
  });
});
