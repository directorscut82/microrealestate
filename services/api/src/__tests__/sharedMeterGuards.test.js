/**
 * Shared-meter (κοινόχρηστος) validation guards.
 *
 * Every case below is a defect adversarial review found in the shared-meter
 * feature itself, and each one routes money. The two that matter most:
 *
 * · DEDUP KEY vs MATCH KEY. The schema tells the operator to store the παροχή
 *   "as printed" (with the ΔΕΗ `-016` check suffix) while E9-imported unit values
 *   are bare 9 digits — so «999935585» and «999935585-016» are two spellings of
 *   ONE meter. A dedup key narrower than the match key saved BOTH rows;
 *   findSharedMeter then saw two hits, correctly refused as ambiguous, and the
 *   caller fell through to the per-unit lookup — which proposes `single_unit` and
 *   bills the building's whole shared supply to ONE apartment.
 *
 * · SHARED vs UNIT collision. Identical fall-through, and it is the state a
 *   landlord migrating to this feature is already in, because putting the shared
 *   παροχή on a unit was the only prior workaround.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { validateSharedMeters } from '../managers/buildingmanager.js';
import { nameForText } from '../routes.js';

// The apartment's OWN meter, stored bare exactly as the E9 import writes it.
const UNITS = [
  { name: 'Α2', atakNumber: '00999900001', electricitySupplyNumber: '999935585' },
  { name: 'Β1', atakNumber: '00999900002', electricitySupplyNumber: '999935587' }
];

const errOf = (meters, units = UNITS) => {
  try {
    validateSharedMeters(meters, units);
    return null;
  } catch (e) {
    return e;
  }
};

describe('validateSharedMeters', () => {
  it('refuses two SPELLINGS of the same meter (bare vs check-suffixed)', () => {
    const e = errOf([
      { provider: 'deh', supplyNumber: '999935588' },
      { provider: 'deh', supplyNumber: '999935588-016' }
    ]);
    expect(e?.statusCode).toBe(422);
    expect(e.message).toMatch(/υπάρχει δύο φορές/);
  });

  it("refuses a shared meter that is an APARTMENT's own meter", () => {
    // Both conventions must be refused, or the collision walks back in via the
    // other spelling.
    for (const v of ['999935585', '999935585-016', '999 935 585']) {
      const e = errOf([{ provider: 'deh', supplyNumber: v }]);
      expect({ v, status: e?.statusCode }).toEqual({ v, status: 422 });
      expect(e.message).toMatch(/Α2/);
    }
  });

  it('refuses a value with no usable digits', () => {
    for (const bad of ['------', '......', '- - - - - -', '1 2 3 4 5 6']) {
      const e = errOf([{ provider: 'deh', supplyNumber: bad }]);
      expect({ bad, status: e?.statusCode }).toEqual({ bad, status: 422 });
      expect(e.message).toMatch(/9 έως 12 ψηφία/);
    }
  });

  it('refuses an unknown provider but ACCEPTS epa (gas) and nova (telecom)', () => {
    // 'nova' was the refusal case here until the telecom_* expense types landed. It is
    // now a legitimate provider — 3 of the 7 real sample bills are NOVA — so the
    // refusal case needs a genuinely unknown value instead.
    expect(
      errOf([{ provider: 'wattever', supplyNumber: '999900001' }])?.statusCode
    ).toBe(422);
    // A κοινόχρηστη telecom line (building internet, entry-phone) must be recordable,
    // or the telecom types are unreachable for the provider they were added for.
    expect(errOf([{ provider: 'nova', supplyNumber: '999900005' }])).toBeNull();
    // ΕΠΑ must be accepted: bills already accept it, so a κοινόχρηστο gas supply
    // needs somewhere to live.
    expect(errOf([{ provider: 'epa', supplyNumber: '999900002' }])).toBeNull();
  });

  it('refuses a non-array payload', () => {
    expect(errOf('nope')?.statusCode).toBe(422);
  });

  it('accepts genuine meters, drops blank rows, trims and defaults', () => {
    const out = validateSharedMeters(
      [
        { provider: 'deh', supplyNumber: ' 999900003 ', label: ' Κλιμακοστάσιο ' },
        { supplyNumber: '999900004' }, // provider omitted → deh
        { provider: 'deh', supplyNumber: '   ' } // abandoned empty row → dropped
      ],
      UNITS
    );
    expect(out).toEqual([
      {
        provider: 'deh',
        supplyNumber: '999900003',
        label: 'Κλιμακοστάσιο'
      },
      { provider: 'deh', supplyNumber: '999900004', label: '' }
    ]);
  });

  it('validates the CREATE path against the units in the same request', () => {
    // add() previously neither validated nor persisted sharedMeters — a POST
    // carrying them dropped them silently. It now runs THIS validator against
    // req.body.units, so a create cannot smuggle in a meter that collides with an
    // apartment it is creating in the same payload.
    const e = errOf(
      [{ provider: 'deh', supplyNumber: '999935585-016' }],
      // Same shape add() passes: the units from the request body.
      [{ name: 'Α2', electricitySupplyNumber: '999935585' }]
    );
    expect(e?.statusCode).toBe(422);
    expect(e.message).toMatch(/Α2/);
  });

  it('allows the SAME number on two DIFFERENT buildings (no cross-building block)', () => {
    // Units passed empty = a different building. The realm-wide ambiguity refusal
    // lives in findSharedMeter; this validator is per-building by design.
    expect(errOf([{ provider: 'deh', supplyNumber: '999935585' }], [])).toBeNull();
  });
});

describe('the shared-meter refusals are said in the Greek the owner approved', () => {
  it('a value with no usable digits names the number and the 9 to 12 digits', () => {
    const e = errOf([{ provider: 'deh', supplyNumber: '------' }]);
    expect(e.message).toBe(
      'Ο αριθμός παροχής ------ πρέπει να έχει 9 έως 12 ψηφία.'
    );
    expect(e.el).toBe(true);
  });

  it('the same meter twice names the number', () => {
    const e = errOf([
      { provider: 'deh', supplyNumber: '999935588' },
      { provider: 'deh', supplyNumber: '999935588-016' }
    ]);
    expect(e.message).toBe(
      'Ο αριθμός παροχής 999935588-016 υπάρχει δύο φορές στους κοινόχρηστους μετρητές.'
    );
    expect(e.el).toBe(true);
  });

  it('a unit’s own meter names the number and the unit', () => {
    const e = errOf([{ provider: 'deh', supplyNumber: '999935585' }]);
    expect(e.message).toBe(
      'Ο αριθμός παροχής 999935585 είναι ήδη ο μετρητής της μονάδας «Α2». Ένας κοινόχρηστος μετρητής δεν μπορεί να είναι και μετρητής μονάδας.'
    );
    expect(e.el).toBe(true);
  });

  it('an unknown provider keeps its sentence, and every status stays 422', () => {
    const e = errOf([{ provider: 'wattever', supplyNumber: '999900001' }]);
    expect(e.message).toBe('sharedMeters: unknown provider «wattever»');
    expect(e.statusCode).toBe(422);
    expect(e.el).toBeUndefined(); // English that quotes Greek: not marked
  });
});

// The other refusals need a database to be reached (the live check is the
// sandbox script of ORDER SD); here the sentence each one carries is pinned, with
// its status beside it, so a reworded or re-numbered refusal is caught.
describe('the building screens’ refusals carry the Greek the owner approved', () => {
  const read = (...parts) =>
    fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), '..', ...parts),
      'utf8'
    );
  const building = read('managers', 'buildingmanager.ts');
  const bill = read('managers', 'billmanager.ts');
  const routes = read('routes.ts');
  const has = (code, text) => [text, code.includes(text)];

  it.each([
    'Το κτίριο τροποποιήθηκε από άλλο παράθυρο. Φορτώστε ξανά τη σελίδα και δοκιμάστε πάλι.',
    'Οι συνολικοί όροφοι πρέπει να είναι από 1 έως 200.',
    'Επιφάνεια (τ.μ.): από 0 έως 100.000.',
    'Εκτιμώμενο Κόστος: από 0,00 € έως 10.000.000,00 €.',
    'Πραγματικό Κόστος: από 0,00 € έως 10.000.000,00 €.',
    '`${exp.name}: από 0,00 € έως 10.000.000,00 €.`',
    '`Η δαπάνη «${entry.description}» δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.`',
    '`Το κτίριο δεν μπορεί να διαγραφεί, γιατί μονάδα του έχει ή είχε ενοικιαστή: ${names}.`',
    '`Το κτίριο δεν μπορεί να διαγραφεί, γιατί μονάδες του έχουν ή είχαν ενοικιαστές: ${names}.`',
    '`Τα ${THOUSANDTHS_LABEL_EL[field]} του κτιρίου δεν μπορούν να ξεπερνούν τα 1.000‰ (τώρα ${num(',
    "generalThousandths: 'γενικά χιλιοστά'",
    "heatingThousandths: 'χιλιοστά θέρμανσης'",
    "elevatorThousandths: 'χιλιοστά ανελκυστήρα'",
    'Αυτός ο αριθμός ΑΤΑΚ ανήκει ήδη σε άλλη μονάδα του κτιρίου.',
    'Το ακίνητο είναι ήδη συνδεδεμένο με μονάδα άλλου κτιρίου. Αφαιρέστε πρώτα εκείνη τη μονάδα.',
    '`Τα ποσοστά των ιδιοκτητών δεν μπορούν να ξεπερνούν το 100% (τώρα ${num(',
    'Η μονάδα δεν μπορεί να αφαιρεθεί, γιατί έχει ή είχε ενοικιαστή.',
    'Η δαπάνη δεν μπορεί να διαγραφεί οριστικά: 1 συνδεδεμένος λογαριασμός έχει καταχωρημένες πληρωμές. Επιλέξτε «Τερματισμός από τον τρέχοντα μήνα» για να διατηρηθεί το ιστορικό πληρωμών.',
    '`Η δαπάνη δεν μπορεί να διαγραφεί οριστικά: ${paidLinkedBills} συνδεδεμένοι λογαριασμοί έχουν καταχωρημένες πληρωμές. Επιλέξτε «Τερματισμός από τον τρέχοντα μήνα» για να διατηρηθεί το ιστορικό πληρωμών.`',
    'Το κτίριο δεν έχει μονάδες. Προσθέστε μονάδες στην καρτέλα «Μονάδες» για να καταχωρίσετε τον μήνα.',
    'Τα ποσά του μήνα αποθηκεύτηκαν, αλλά το ενοίκιο 1 μονάδας δεν ενημερώθηκε. Αποθηκεύστε ξανά για να ενημερωθεί.',
    '`Τα ποσά του μήνα αποθηκεύτηκαν, αλλά τα ενοίκια ${recomputeFailures.length} μονάδων δεν ενημερώθηκαν. Αποθηκεύστε ξανά για να ενημερωθούν.`'
  ])('buildingmanager: %s', (text) => {
    expect(has(building, text)).toEqual([text, true]);
  });

  it.each([
    '`Η δαπάνη «${expenseName}» δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.`',
    '`Το ποσό του λογαριασμού (${euro(_ta)}) ξεπερνά τα 1.000.000,00 €. Ελέγξτε μήπως διαβάστηκε λάθος.`',
    'Οι ημερομηνίες έκδοσης και λήξης του λογαριασμού δεν είναι σωστές.',
    'Δεν βρέθηκε το αναγνωριστικό λογαριασμού.'
  ])('billmanager: %s', (text) => {
    expect(has(bill, text)).toEqual([text, true]);
  });

  it('billmanager: the three date refusals share one sentence, the old ones are gone', () => {
    const sentence =
      'Οι ημερομηνίες έκδοσης και λήξης του λογαριασμού δεν είναι σωστές.';
    expect(bill.split(sentence)).toHaveLength(4);
    for (const old of [
      'Bill issueDate must be a valid date',
      'Bill dueDate must be a valid date',
      'Bill issueDate must be on or before dueDate',
      'Bill billingId is required',
      'Bill totalAmount is implausibly large'
    ]) {
      expect(has(bill, old)).toEqual([old, false]);
    }
  });

  it.each([
    'Ο ρόλος σας δεν επιτρέπει αυτή την αλλαγή.',
    'Γίνονται δεκτά μόνο αρχεία PDF, JPG, PNG ή WEBP.',
    'Το περιεχόμενο του αρχείου «${',
    "nameForText(file.originalname) || 'unknown'",
    '}» δεν είναι PDF, JPG, PNG ή WEBP.`',
    'Έγιναν πολλά ανεβάσματα σε λίγο χρόνο. Δοκιμάστε ξανά σε ένα λεπτό.',
    'Ανεβάσατε πάρα πολλά αρχεία μαζί. Ανεβάστε λιγότερα τη φορά.'
  ])('routes: %s', (text) => {
    expect(has(routes, text)).toEqual([text, true]);
  });

  it('routes: the too-many-files handler follows both multer array() calls, with four arguments', () => {
    expect(routes).toContain("uploadBill.array('bills', 20) as any,\n    tooManyBillFiles,");
    expect(routes).toContain("uploadBill.array('bills', 10) as any,\n    tooManyBillFiles,");
    expect(routes).toContain(
      'const tooManyBillFiles = (err: any, _req: any, _res: any, next: any) =>'
    );
    expect(routes).toContain("err?.name === 'MulterError'");
    expect(routes).toContain("err.code === 'LIMIT_UNEXPECTED_FILE'");
    expect(routes).toContain("err.code === 'LIMIT_FILE_COUNT'");
  });

  it('the refusals written here are marked, never `new ServiceError(`', () => {
    for (const [file, code] of [
      ['buildingmanager', building],
      ['billmanager', bill],
      ['routes', routes]
    ]) {
      expect([file, code.includes('refusal(')]).toEqual([file, true]);
    }
    // a text made by a helper has no Greek letter in the call itself: named here
    expect(building).not.toMatch(/new ServiceError\(\s*_thousandthsOverflowText/);
    expect(building.match(/throw refusal\(\s*_thousandthsOverflowText/g)).toHaveLength(2);
    // the two bodies answered by hand carry the mark themselves
    expect(routes).toContain("el: true,\n        message: 'Ο ρόλος σας δεν επιτρέπει αυτή την αλλαγή.'");
    expect(routes).toMatch(/el: true,\n\s+message:\n\s+'Έγιναν πολλά ανεβάσματα σε λίγο χρόνο\./);
  });

  it('the refusals keep their statuses', () => {
    expect(
      building.split(
        "Φορτώστε ξανά τη σελίδα και δοκιμάστε πάλι.',\n        409"
      )
    ).toHaveLength(4);
    expect(building).toMatch(/δεν ενημερώθηκαν\. Αποθηκεύστε ξανά για να ενημερωθούν\.`,\n\s+503\n/);
    expect(bill).toMatch(/Φορτώστε ξανά τη σελίδα\.`\n\s+: `Η δαπάνη \$\{expenseId\} δεν βρέθηκε στο κτίριο`,\n\s+404/);
  });
});

describe('a file name quoted in a refusal is read as the browser sent it', () => {
  const asMulterGivesIt = (name) => Buffer.from(name, 'utf8').toString('latin1');

  it('a Greek name that arrived as Latin-1 bytes is Greek again', () => {
    const arrived = asMulterGivesIt('λογαριασμός.pdf');
    expect(arrived).not.toBe('λογαριασμός.pdf');
    expect(nameForText(arrived)).toBe('λογαριασμός.pdf');
  });

  it('a plain ASCII name is unchanged', () => {
    expect(nameForText('SDV-a.pdf')).toBe('SDV-a.pdf');
  });

  it('a name that is already proper Unicode is unchanged', () => {
    expect(nameForText('λογαριασμός.pdf')).toBe('λογαριασμός.pdf');
    expect(nameForText('λογαριασμός Î.pdf')).toBe('λογαριασμός Î.pdf');
  });

  it('a Latin-1 name that is not valid UTF-8 is unchanged', () => {
    expect(nameForText(Buffer.from('café.pdf', 'latin1').toString('latin1'))).toBe(
      'café.pdf'
    );
  });

  it('an absent name is empty, so the refusal says «unknown»', () => {
    expect(nameForText(undefined)).toBe('');
    expect(nameForText('')).toBe('');
  });

  it('only the texts of refusals read it: both refusals that quote a name call it', () => {
    const source = fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'routes.ts'),
      'utf8'
    );
    expect(source.split('nameForText(file.originalname)')).toHaveLength(3);
    expect(source).not.toMatch(/\$\{file\.originalname/);
  });
});
