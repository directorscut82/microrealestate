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
import { repairSchema } from '../components/buildings/RepairList';
import { rangeMessageOf, unitSchema } from '../components/buildings/UnitList';
import { zodResolver } from '@hookform/resolvers/zod';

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
  'Total floors must be between 1 and 200.':
    'Οι συνολικοί όροφοι πρέπει να είναι από 1 έως 200.',
  'This expense has {{count}} months of recorded charges._one':
    'Αυτή η δαπάνη έχει {{count}} μήνα καταγεγραμμένων χρεώσεων.',
  // approved by the owner on 26/12/2026 (FORMWORDS W3): «Ισομερής» divides by share
  '{{total}} € ÷ {{count}} units = {{share}} €_one':
    '{{total}} € ÷ {{count}} μερίδιο = {{share}} €',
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
  const FLOORS = 'Total floors must be between 1 and 200.';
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
    expect(el(key, { ...q, count: 1 })).toBe('50,00 € ÷ 1 μερίδιο = 50,00 €');
    expect(el(key, { ...q, count: 3 })).toBe('50,00 € ÷ 3 μερίδια = 50,00 €');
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


// ───────────────────── Part 3 — every refusal of the building screens, in the Greek the owner approved (sheet 3) ─────────────────────

// The owner's text per language, character for character; en is the key itself (K19's «_one» is its own).
const APPROVED_3 = [
  [
    'Floor: from -5 to 200.',
    {
      en: 'Floor: from -5 to 200.',
      el: 'Όροφος: από −5 έως 200.',
      'fr-FR': 'Étage : de -5 à 200.',
      'de-DE': 'Stockwerk: von -5 bis 200.',
      'es-CO': 'Piso: de -5 a 200.',
      'pt-BR': 'Andar: de -5 a 200.'
    }
  ],
  [
    'Unit label: up to 120 characters.',
    {
      en: 'Unit label: up to 120 characters.',
      el: 'Ετικέτα Μονάδας: έως 120 χαρακτήρες.',
      'fr-FR': 'Libellé du lot : 120 caractères au maximum.',
      'de-DE': 'Einheitenbezeichnung: höchstens 120 Zeichen.',
      'es-CO': 'Etiqueta de unidad: hasta 120 caracteres.',
      'pt-BR': 'Rótulo da unidade: até 120 caracteres.'
    }
  ],
  [
    'Surface (m²): from 0 to 100,000.',
    {
      en: 'Surface (m²): from 0 to 100,000.',
      el: 'Επιφάνεια (τ.μ.): από 0 έως 100.000.',
      'fr-FR': 'Surface (m²) : de 0 à 100 000.',
      'de-DE': 'Fläche (m²): von 0 bis 100.000.',
      'es-CO': 'Superficie (m²): de 0 a 100.000.',
      'pt-BR': 'Área (m²): de 0 a 100.000.'
    }
  ],
  [
    'General thousandths: from 0 to 1,000.',
    {
      en: 'General thousandths: from 0 to 1,000.',
      el: 'Γενικά Χιλιοστά: από 0 έως 1.000.',
      'fr-FR': 'Millièmes généraux : de 0 à 1 000.',
      'de-DE': 'Allgemeine Tausendstel: von 0 bis 1.000.',
      'es-CO': 'Milésimas generales: de 0 a 1.000.',
      'pt-BR': 'Milésimos gerais: de 0 a 1.000.'
    }
  ],
  [
    'Heating thousandths: from 0 to 1,000.',
    {
      en: 'Heating thousandths: from 0 to 1,000.',
      el: 'Χιλιοστά Θέρμανσης: από 0 έως 1.000.',
      'fr-FR': 'Millièmes chauffage : de 0 à 1 000.',
      'de-DE': 'Heizung-Tausendstel: von 0 bis 1.000.',
      'es-CO': 'Milésimas de calefacción: de 0 a 1.000.',
      'pt-BR': 'Milésimos de aquecimento: de 0 a 1.000.'
    }
  ],
  [
    'Elevator thousandths: from 0 to 1,000.',
    {
      en: 'Elevator thousandths: from 0 to 1,000.',
      el: 'Χιλιοστά Ανελκυστήρα: από 0 έως 1.000.',
      'fr-FR': 'Millièmes ascenseur : de 0 à 1 000.',
      'de-DE': 'Aufzug-Tausendstel: von 0 bis 1.000.',
      'es-CO': 'Milésimas de ascensor: de 0 a 1.000.',
      'pt-BR': 'Milésimos do elevador: de 0 a 1.000.'
    }
  ],
  [
    'Tax ID: up to 20 characters.',
    {
      en: 'Tax ID: up to 20 characters.',
      el: 'ΑΦΜ: έως 20 χαρακτήρες.',
      'fr-FR': 'Numéro fiscal : 20 caractères au maximum.',
      'de-DE': 'Steuer-ID: höchstens 20 Zeichen.',
      'es-CO': 'NIT/Cédula: hasta 20 caracteres.',
      'pt-BR': 'CPF/CNPJ: até 20 caracteres.'
    }
  ],
  [
    'Phone: up to 30 characters.',
    {
      en: 'Phone: up to 30 characters.',
      el: 'Τηλέφωνο: έως 30 χαρακτήρες.',
      'fr-FR': 'Téléphone : 30 caractères au maximum.',
      'de-DE': 'Telefon: höchstens 30 Zeichen.',
      'es-CO': 'Teléfono: hasta 30 caracteres.',
      'pt-BR': 'Telefone: até 30 caracteres.'
    }
  ],
  [
    'IBAN: up to 40 characters.',
    {
      en: 'IBAN: up to 40 characters.',
      el: 'IBAN: έως 40 χαρακτήρες.',
      'fr-FR': 'IBAN : 40 caractères au maximum.',
      'de-DE': 'IBAN: höchstens 40 Zeichen.',
      'es-CO': 'IBAN: hasta 40 caracteres.',
      'pt-BR': 'IBAN: até 40 caracteres.'
    }
  ],
  [
    'The owners\' percentages cannot exceed 100% (now {{sum}}%).',
    {
      en: 'The owners\' percentages cannot exceed 100% (now {{sum}}%).',
      el: 'Τα ποσοστά των ιδιοκτητών δεν μπορούν να ξεπερνούν το 100% (τώρα {{sum}}%).',
      'fr-FR': 'Les pourcentages des propriétaires ne peuvent pas dépasser 100% (actuellement {{sum}}%).',
      'de-DE': 'Die Anteile der Eigentümer dürfen 100% nicht überschreiten (jetzt {{sum}}%).',
      'es-CO': 'Los porcentajes de los propietarios no pueden superar el 100% (ahora {{sum}}%).',
      'pt-BR': 'As porcentagens dos proprietários não podem passar de 100% (agora {{sum}}%).'
    }
  ],
  [
    'Owner monthly amount: from €0.00 to €10,000,000.00.',
    {
      en: 'Owner monthly amount: from €0.00 to €10,000,000.00.',
      el: 'Μηνιαίο ποσό ιδιοκτήτη: από 0,00 € έως 10.000.000,00 €.',
      'fr-FR': 'Montant mensuel du propriétaire : de 0,00 € à 10 000 000,00 €.',
      'de-DE': 'Monatlicher Eigentümerbetrag: von 0,00 € bis 10.000.000,00 €.',
      'es-CO': 'Monto mensual del propietario: de 0,00 € a 10.000.000,00 €.',
      'pt-BR': 'Valor mensal do proprietário: de 0,00 € a 10.000.000,00 €.'
    }
  ],
  [
    'Notes: up to 5,000 characters.',
    {
      en: 'Notes: up to 5,000 characters.',
      el: 'Σημειώσεις: έως 5.000 χαρακτήρες.',
      'fr-FR': 'Notes : 5 000 caractères au maximum.',
      'de-DE': 'Notizen: höchstens 5.000 Zeichen.',
      'es-CO': 'Notas: hasta 5.000 caracteres.',
      'pt-BR': 'Notas: até 5.000 caracteres.'
    }
  ],
  [
    'At least one unit must have a non-zero ratio',
    {
      en: 'At least one unit must have a non-zero ratio',
      el: 'Η προσαρμοσμένη αναλογία χρειάζεται τουλάχιστον μία μονάδα με μη μηδενικό μερίδιο.',
      'fr-FR': 'Au moins un lot doit avoir une part non nulle',
      'de-DE': 'Mindestens eine Einheit muss einen Anteil ungleich null haben',
      'es-CO': 'Al menos una unidad debe tener una proporción distinta de cero',
      'pt-BR': 'Pelo menos uma unidade deve ter uma proporção diferente de zero'
    }
  ],
  [
    'Estimated cost: from €0.00 to €10,000,000.00.',
    {
      en: 'Estimated cost: from €0.00 to €10,000,000.00.',
      el: 'Εκτιμώμενο Κόστος: από 0,00 € έως 10.000.000,00 €.',
      'fr-FR': 'Coût estimé : de 0,00 € à 10 000 000,00 €.',
      'de-DE': 'Geschätzte Kosten: von 0,00 € bis 10.000.000,00 €.',
      'es-CO': 'Costo estimado: de 0,00 € a 10.000.000,00 €.',
      'pt-BR': 'Custo estimado: de 0,00 € a 10.000.000,00 €.'
    }
  ],
  [
    'Actual cost: from €0.00 to €10,000,000.00.',
    {
      en: 'Actual cost: from €0.00 to €10,000,000.00.',
      el: 'Πραγματικό Κόστος: από 0,00 € έως 10.000.000,00 €.',
      'fr-FR': 'Coût réel : de 0,00 € à 10 000 000,00 €.',
      'de-DE': 'Tatsächliche Kosten: von 0,00 € bis 10.000.000,00 €.',
      'es-CO': 'Costo real: de 0,00 € a 10.000.000,00 €.',
      'pt-BR': 'Custo real: de 0,00 € a 10.000.000,00 €.'
    }
  ],
  [
    'Total floors must be between 1 and 200.',
    {
      en: 'Total floors must be between 1 and 200.',
      el: 'Οι συνολικοί όροφοι πρέπει να είναι από 1 έως 200.',
      'fr-FR': 'Le nombre total d’étages doit être compris entre 1 et 200.',
      'de-DE': 'Die Gesamtzahl der Stockwerke muss zwischen 1 und 200 liegen.',
      'es-CO': 'El total de pisos debe estar entre 1 y 200.',
      'pt-BR': 'O total de andares deve estar entre 1 e 200.'
    }
  ],
  [
    'The expense «{{name}}» no longer exists. Reload the page.',
    {
      en: 'The expense «{{name}}» no longer exists. Reload the page.',
      el: 'Η δαπάνη «{{name}}» δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.',
      'fr-FR': 'La dépense « {{name}} » n’existe plus. Rechargez la page.',
      'de-DE': 'Die Ausgabe „{{name}}“ existiert nicht mehr. Laden Sie die Seite neu.',
      'es-CO': 'El gasto «{{name}}» ya no existe. Vuelva a cargar la página.',
      'pt-BR': 'A despesa «{{name}}» não existe mais. Recarregue a página.'
    }
  ],
  [
    'The repair «{{title}}» no longer exists. Reload the page.',
    {
      en: 'The repair «{{title}}» no longer exists. Reload the page.',
      el: 'Η επισκευή «{{title}}» δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.',
      'fr-FR': 'La réparation « {{title}} » n’existe plus. Rechargez la page.',
      'de-DE': 'Die Reparatur „{{title}}“ existiert nicht mehr. Laden Sie die Seite neu.',
      'es-CO': 'La reparación «{{title}}» ya no existe. Vuelva a cargar la página.',
      'pt-BR': 'O reparo «{{title}}» não existe mais. Recarregue a página.'
    }
  ],
  [
    '{{count}} source files could not be archived.',
    {
      en: '{{count}} source files could not be archived.',
      el: '{{count}} αρχεία προέλευσης δεν αρχειοθετήθηκαν.',
      'fr-FR': '{{count}} fichiers source n’ont pas pu être archivés.',
      'de-DE': '{{count}} Quelldateien konnten nicht archiviert werden.',
      'es-CO': '{{count}} archivos de origen no se pudieron archivar.',
      'pt-BR': '{{count}} arquivos de origem não puderam ser arquivados.'
    }
  ],
  [
    '{{count}} source files could not be archived._one',
    {
      en: '{{count}} source file could not be archived.',
      el: '{{count}} αρχείο προέλευσης δεν αρχειοθετήθηκε.',
      'fr-FR': '{{count}} fichier source n’a pas pu être archivé.',
      'de-DE': '{{count}} Quelldatei konnte nicht archiviert werden.',
      'es-CO': '{{count}} archivo de origen no se pudo archivar.',
      'pt-BR': '{{count}} arquivo de origem não pôde ser arquivado.'
    }
  ],
  [
    'Not all payments were recorded; some may already have been. Try again: those already recorded will be skipped.',
    {
      en: 'Not all payments were recorded; some may already have been. Try again: those already recorded will be skipped.',
      el: 'Δεν καταχωρήθηκαν όλες οι πληρωμές· κάποιες μπορεί να έχουν ήδη καταχωρηθεί. Δοκιμάστε ξανά: όσες έχουν ήδη καταγραφεί θα παραλειφθούν.',
      'fr-FR': 'Tous les paiements n’ont pas été enregistrés ; certains l’ont peut-être déjà été. Réessayez : ceux déjà enregistrés seront ignorés.',
      'de-DE': 'Nicht alle Zahlungen wurden erfasst; einige vielleicht schon. Versuchen Sie es erneut: bereits erfasste werden übersprungen.',
      'es-CO': 'No se registraron todos los pagos; algunos quizá ya se registraron. Inténtelo de nuevo: los ya registrados se omitirán.',
      'pt-BR': 'Nem todos os pagamentos foram registrados; alguns talvez já tenham sido. Tente novamente: os já registrados serão ignorados.'
    }
  ]
];

const REMOVED_3 = [
  'This expense was changed in another tab — please reopen and retry',
  '{{failed}} source file(s) could not be archived.',
  'Percentages total {{sum}}%, over 100%. The declared shares are then ignored and the charge is split EQUALLY. Fix the percentages.',
  'Total floors must be at least 1.'
];

describe('sheet 3 — each key is in all six languages with the approved text', () => {
  it.each(APPROVED_3)('«%s»', (key, texts) => {
    for (const l of LOCALES) {
      expect([l, dict[l][key]]).toEqual([l, texts[l]]);
      expect(placeholders(dict[l][key])).toEqual(
        placeholders(key.replace(/_one$/, ''))
      );
    }
  });

  it('the keys that were replaced are gone from every language and from the code', () => {
    const code = [
      'BillImportDialog.js',
      'BuildingForm.js',
      'ExpenseFormDialog.js',
      'UnitList.js'
    ]
      .map(src)
      .join('\n');
    for (const key of REMOVED_3) {
      for (const l of LOCALES) expect([l, key in dict[l]]).toEqual([l, false]);
      expect(code.includes(key)).toBe(false);
    }
  });

  it('no approved Greek carries an em dash or an exclamation mark', () => {
    for (const [, texts] of APPROVED_3) {
      expect(texts.el).not.toMatch(/[—!]/);
    }
  });

  it('«{{count}} source files could not be archived.» is said in the singular for one', () => {
    const key = '{{count}} source files could not be archived.';
    expect(tFor('el')(key, { count: 1 })).toBe(
      '1 αρχείο προέλευσης δεν αρχειοθετήθηκε.'
    );
    expect(tFor('el')(key, { count: 3 })).toBe(
      '3 αρχεία προέλευσης δεν αρχειοθετήθηκαν.'
    );
    expect(tFor('en')(key, { count: 1 })).toBe(
      '1 source file could not be archived.'
    );
    expect(src('BillImportDialog.js')).toMatch(
      /t\('\{\{count\}\} source files could not be archived\.', \{\s*count: archiveFailures\s*\}\)/
    );
  });
});

describe('sheet 3 — the forms refuse in the approved Greek, under the field', () => {
  const resolve = async (schema, values) =>
    (
      await zodResolver(schema)(values, undefined, {
        fields: {},
        shouldUseNativeValidation: false
      })
    ).errors;
  const el = tFor('el');
  const approved = Object.fromEntries(APPROVED_3);
  const greekOf = (message) => el(message);

  const unit = (extra) => ({
    atakNumber: '00999900001',
    isManaged: true,
    ...extra
  });
  const owner = (extra) => ({
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    percentage: 50,
    ...extra
  });

  it.each([
    ['floor', -6, 'Floor: from -5 to 200.'],
    ['floor', 201, 'Floor: from -5 to 200.'],
    ['unitLabel', 'Α'.repeat(121), 'Unit label: up to 120 characters.'],
    ['surface', -1, 'Surface (m²): from 0 to 100,000.'],
    ['surface', 1000001, 'Surface (m²): from 0 to 100,000.'],
    ['generalThousandths', 1001, 'General thousandths: from 0 to 1,000.'],
    ['generalThousandths', -1, 'General thousandths: from 0 to 1,000.'],
    ['heatingThousandths', 1001, 'Heating thousandths: from 0 to 1,000.'],
    ['elevatorThousandths', 1001, 'Elevator thousandths: from 0 to 1,000.']
  ])('unit window: %s = %p says «%s»', async (field, value, key) => {
    const errors = await resolve(unitSchema, unit({ [field]: value }));
    expect(errors[field]?.message).toBe(key);
    expect(greekOf(errors[field].message)).toBe(approved[key].el);
  });

  it.each([250, -6])(
    'unit window: a floor of %p prints the range sentence under the field',
    async (value) => {
      const errors = await resolve(unitSchema, unit({ floor: value }));
      expect(rangeMessageOf(errors.floor)).toBe('Floor: from -5 to 200.');
      expect(greekOf(rangeMessageOf(errors.floor))).toBe(
        'Όροφος: από −5 έως 200.'
      );
    }
  );

  it('unit window: a floor that is not a whole number is refused, and nothing is printed under the field', async () => {
    const errors = await resolve(unitSchema, unit({ floor: 1.5 }));
    expect(errors.floor).toBeDefined(); // the rule is unchanged: still refused
    expect(rangeMessageOf(errors.floor)).toBeNull();
    expect(errors.floor.message).not.toBe('Floor: from -5 to 200.');
    expect(Object.keys(approved)).not.toContain(errors.floor.message);
  });

  it('the floor element asks for the range sentence only', () => {
    expect(src('UnitList.js')).toContain('{rangeMessageOf(errors.floor) && (');
  });

  it.each([
    ['taxId', '9'.repeat(21), 'Tax ID: up to 20 characters.'],
    ['phone', '6'.repeat(31), 'Phone: up to 30 characters.'],
    ['iban', 'G'.repeat(41), 'IBAN: up to 40 characters.']
  ])('unit window: an owner’s %s that is too long says «%s»', async (field, value, key) => {
    const errors = await resolve(
      unitSchema,
      unit({ owners: [owner({ [field]: value })] })
    );
    expect(errors.owners?.[0]?.[field]?.message).toBe(key);
    expect(greekOf(key)).toBe(approved[key].el);
  });

  it('unit window: the limits themselves are accepted, and the rules are the same ones', async () => {
    const errors = await resolve(
      unitSchema,
      unit({
        floor: -5,
        unitLabel: 'Α'.repeat(120),
        surface: 1000000,
        generalThousandths: 1000,
        heatingThousandths: 1000,
        elevatorThousandths: 1000,
        owners: [
          owner({
            taxId: '9'.repeat(20),
            phone: '6'.repeat(30),
            iban: 'G'.repeat(40)
          })
        ]
      })
    );
    expect(errors).toEqual({});
  });

  it.each([
    ['ownerAmount', -1, 'Owner monthly amount: from €0.00 to €10,000,000.00.'],
    ['ownerAmount', 10000001, 'Owner monthly amount: from €0.00 to €10,000,000.00.'],
    ['notes', 'Α'.repeat(5001), 'Notes: up to 5,000 characters.']
  ])('expense window: %s = … says «%s»', async (field, value, key) => {
    const errors = await resolve(expenseSchema, {
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      type: 'heating',
      amount: 100,
      allocationMethod: 'equal',
      isRecurring: true,
      [field]: value
    });
    expect(errors[field]?.message).toBe(key);
    expect(greekOf(key)).toBe(approved[key].el);
  });

  it('expense window: «At least one unit must have a non-zero ratio» has its Greek', async () => {
    const key = 'At least one unit must have a non-zero ratio';
    const errors = await resolve(expenseSchema, {
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      type: 'heating',
      amount: 100,
      allocationMethod: 'custom_ratio',
      isRecurring: true,
      customAllocations: [{ propertyId: 'unit-1', value: 0 }]
    });
    expect(errors.customAllocations?.message).toBe(key);
    expect(greekOf(key)).toBe(approved[key].el);
  });

  it.each([
    ['estimatedCost', 'Estimated cost: from €0.00 to €10,000,000.00.'],
    ['actualCost', 'Actual cost: from €0.00 to €10,000,000.00.']
  ])('repair window: a negative %s says «%s»', async (field, key) => {
    const errors = await resolve(repairSchema, {
      title: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      category: 'plumbing',
      status: 'planned',
      urgency: 'medium',
      chargeableTo: 'owner',
      [field]: -1
    });
    expect(errors[field]?.message).toBe(key);
    expect(greekOf(key)).toBe(approved[key].el);
  });

  it('each message is printed under its field through t(), as the atak number’s is', () => {
    const unitCode = src('UnitList.js');
    expect(unitCode).toContain('{t(errors.floor.message)}');
    for (const path of [
      'unitLabel',
      'surface',
      'generalThousandths',
      'heatingThousandths',
      'elevatorThousandths'
    ]) {
      expect([path, unitCode.includes(`{t(errors.${path}.message)}`)]).toEqual([
        path,
        true
      ]);
    }
    for (const path of ['taxId', 'phone', 'iban']) {
      expect([
        path,
        unitCode.includes(`{t(errors.owners[idx].${path}.message)}`)
      ]).toEqual([path, true]);
    }
    const expenseCode = src('ExpenseFormDialog.js');
    expect(expenseCode).toContain('{t(errors.ownerAmount.message)}');
    expect(expenseCode).toContain('{t(errors.notes.message)}');
    expect(src('RepairList.js')).toContain('{t(errors.estimatedCost.message)}');
  });
});

describe('sheet 3 — the owners’ percentages over 100', () => {
  const KEY = "The owners' percentages cannot exceed 100% (now {{sum}}%).";
  const sumText = (lang, n) =>
    new Intl.NumberFormat(lang, { maximumFractionDigits: 1 }).format(n);

  it('reads «τώρα 120%» and «100,6%», with the decimal comma', () => {
    expect(tFor('el')(KEY, { sum: sumText('el', 120) })).toBe(
      'Τα ποσοστά των ιδιοκτητών δεν μπορούν να ξεπερνούν το 100% (τώρα 120%).'
    );
    expect(sumText('el', 100.6)).toBe('100,6');
    expect(sumText('en', 100.6)).toBe('100.6');
  });

  it('the banner and the «Σύνολο» beside it print the same figure', () => {
    const code = src('UnitList.js');
    expect(code).toContain(
      "t('Total')}: {ownersPctText}%"
    );
    expect(code).toMatch(
      /"The owners' percentages cannot exceed 100% \(now \{\{sum\}\}%\)\.",\s*\{ sum: ownersPctText \}/
    );
    expect(/new Intl\.NumberFormat\(lang, \{\s*maximumFractionDigits: 1\s*\}\)\.format\(ownersPctSum\)/.test(code)).toBe(true);
    expect(code.includes('{Math.round(ownersPctSum * 10) / 10}%')).toBe(false);
  });
});
