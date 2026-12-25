/* eslint-env node, jest */
/**
 * The NOVA (telephone) bill parser, against INVENTED bills laid out like the real scans.
 *
 * EVERY VALUE BELOW IS INVENTED. The layout (which label precedes which value, where the
 * OCR breaks a label over two lines, where it prints a value above its label) is the
 * layout the app's OCR gives for the landlord's three real NOVA bills; the provider's own
 * printed words are kept, and every other token — name, address, numbers, dates, amounts —
 * is a synthetic one of the same shape: the 999… bands, ΔΟΚΙΜΗ / ΟΔΟΣ ΑΛΦΑ, round euros.
 *
 * What a NOVA bill prints, and what each figure means here:
 *   · «Ποσό πληρωμής γι' αυτόν τον μήνα» — what THIS bill charges, the only figure split
 *     between the tenants and the owner (`chargeableAmount`);
 *   · «Προηγούμενο υπόλοιπο» — an earlier bill left unpaid, printed only when there is one
 *     (`priorBalance`);
 *   · «Συνολικό ποσό πληρωμής» — what is to be paid now, the two together (`totalAmount`).
 * The key is «Αριθμός Σύμβασης»: the same on every bill of one connection. The account
 * number changes every bill and the telephone number is not a contract.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { jest } from '@jest/globals';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => fs.readFileSync(path.resolve(HERE, rel), 'utf8');
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));

const CONTRACT = '99900017';
const ACCOUNT = '9990001001';
const RF = 'RF81999000000000000000107';
const RF_SPACED = 'RF81 9990 0000 0000 0000 0010 7';

/**
 * A bill WITH a previous balance, in the order the OCR reads the real scan: the address
 * block interleaved with the header labels, every value on the line after its label, the
 * balance's label split over two lines with the bill's title between them, and the due
 * date one line further down than its label because the payment code's label sits between.
 */
const WITH_BALANCE = [
  'NOVA',
  'NOVA TELECOMMUNICATIONS',
  '& MEDIA ΜΟΝΟΠΡΟΣΩΠΗ Α.Ε.',
  'Λ. Αθηνών 106, 104 42 Αθήνα',
  'Tηλ.: 13800 | Website: nova.gr',
  'ΔΟΚΙΜΗ ΑΛΦΑ',
  'Ημερομηνία Τιμολόγησης: 10/03/2026',
  'ΟΔΟΣ ΑΛΦΑ 1',
  'Ημερομηνία Έκδοσης:',
  '11/03/2026',
  '11111 ΔΟΚΙΜΑΙ',
  'Αριθμός Λογαριασμού:',
  ACCOUNT,
  'Κωδικός Πελάτη:',
  '1.99900042',
  'Αριθμός Σύμβασης:',
  CONTRACT,
  'Α.Φ.Μ.:',
  '999000021',
  '2100000000',
  'Έληγε στις',
  '08.03.2026',
  'Τον πλήρωσα;',
  'Προηγούμενο',
  'Ο μηνιαίος λογαριασμός μου',
  'υπόλοιπο',
  '10,00 €',
  'Από 01.02.2026 έως 28.02.2026',
  'Χρέωση Παγίου',
  '30,00 €',
  'Σύνολο παρόντος λογαριασμού (χωρίς τέλη και ΦΠΑ)',
  '30,00 €',
  'Τέλη συνδρομητών',
  '2,00 €',
  'ΦΠΑ',
  '8,00 €',
  'Ποσό πληρωμής',
  'Σύνολο παρόντος λογαριασμού (με τέλη και ΦΠΑ)',
  '40,00 €',
  'γι αυτόν τον μήνα',
  '40,00 €',
  'Συνολικό ποσό',
  'πληρωμής',
  '50,00 €',
  'Να θυμηθώ να τον',
  'περιλαμβάνονται τέλη και ΦΠΑ',
  'εξοφλήσω έως',
  'Κωδικός Πληρωμής και Ανάθεσης Πάγιας Εντολής',
  '10.04.2026',
  RF_SPACED,
  'Μπες τώρα στο Nova Account από το Nova App ή',
  'το Nova Web και πλήρωσε online τον λογαριασμό'
].join('\n');

/**
 * A bill WITHOUT a previous balance, with an extra-charges line and the two OCR
 * reorderings the real scans show: the VAT figure printed above its label with another
 * label in between, and the total with fees and VAT printed above its own label.
 */
const NO_BALANCE = [
  'NOVA',
  'NOVA TELECOMMUNICATIONS',
  '& MEDIA ΜΟΝΟΠΡΟΣΩΠΗ Α.Ε.',
  'Tηλ.: 13800 | Website: nova.gr',
  'ΔΟΚΙΜΗ ΑΛΦΑ',
  'Ημερομηνία Τιμολόγησης: 10/04/2026',
  'ΟΔΟΣ ΑΛΦΑ 1',
  'Ημερομηνίο Εκδοσης:',
  '12/04/2026',
  '11111 ΔΟΚΙΜΑΙ',
  'Αριθμός Λογοριασμού:',
  '9990001002',
  'Κωδικός Πελότη:',
  '1.99900042',
  'Αριθμός Σύμβοσης:',
  CONTRACT,
  'Α.Φ.Μ.:',
  '999000021',
  '2100000000',
  'Ο μηνιαίος λογαριασμός μου',
  'Anό 01.03.2026 tως 31.03.2026',
  'Χρέωση Παγίου',
  '30,00 €',
  'Χρεώσεις εκτός των παγίων',
  '5,00 €',
  'Σύνολο παρόντος λογαριασμού (χωρίς τέλη και ΦΠΑ)',
  '35,00 €',
  'Τέλη συνδρομητών',
  '2,00 €',
  '3,00 €',
  'Ποσό πληρωμής',
  'ΦΠΑ',
  '40,00 €',
  'Σύνολο παρόντος λογαριασμού (με τέλη και ΦΠΑ)',
  'γι ουτόν τον μήνα',
  '40,00 €',
  'Συνολικό ποσό',
  'πληρωμής',
  '40,00 €',
  'Να θυμηθώ να τον',
  'περιλομβόνονται τέλη κοι ΦΠΑ',
  'εξοφλήσω έως',
  '10.05.2026',
  'Κωδικός Πληρωμής κοι Ανόθεσης Πόγιος Εντολής',
  RF_SPACED
].join('\n');

/** The same bill as a PDF text layer gives it: one line per page, labels and values inline. */
const TEXT_LAYER = [
  'NOVA NOVA TELECOMMUNICATIONS & MEDIA ΜΟΝΟΠΡΟΣΩΠΗ Α.Ε. Website: nova.gr',
  'ΔΟΚΙΜΗ ΑΛΦΑ ΟΔΟΣ ΑΛΦΑ 1 11111 ΔΟΚΙΜΑΙ',
  'Ημερομηνία Τιμολόγησης: 10/03/2026 Ημερομηνία Έκδοσης: 11/03/2026',
  `Αριθμός Λογαριασμού: ${ACCOUNT} Κωδικός Πελάτη: 1.99900042 Αριθμός Σύμβασης: ${CONTRACT} Α.Φ.Μ.: 999000021`,
  '2100000000 Ο μηνιαίος λογαριασμός μου Από 01.02.2026 έως 28.02.2026',
  'Έληγε στις 08.03.2026 Τον πλήρωσα; Προηγούμενο υπόλοιπο 10,00 €',
  'Χρέωση Παγίου 30,00 € Σύνολο παρόντος λογαριασμού (χωρίς τέλη και ΦΠΑ) 30,00 €',
  'Τέλη συνδρομητών 2,00 € ΦΠΑ 8,00 € Σύνολο παρόντος λογαριασμού (με τέλη και ΦΠΑ) 40,00 €',
  'Ποσό πληρωμής γι’ αυτόν τον μήνα 40,00 € Συνολικό ποσό πληρωμής 50,00 € περιλαμβάνονται τέλη και ΦΠΑ',
  `Να θυμηθώ να τον εξοφλήσω έως 10.04.2026 Κωδικός Πληρωμής και Ανάθεσης Πάγιας Εντολής ${RF_SPACED}`
].join(' ');

/** Replace exactly one line of a fixture (the line must exist exactly once). */
function swap(text, from, to) {
  const lines = text.split('\n');
  const hits = lines.filter((l) => l === from).length;
  if (hits !== 1) throw new Error(`fixture line «${from}» found ${hits} times`);
  return lines.map((l) => (l === from ? to : l)).join('\n');
}
/** Remove the value printed after a label (the line after it), keeping the label. */
function mask(text, label) {
  const lines = text.split('\n');
  const at = lines.indexOf(label);
  if (at < 0) throw new Error(`no label «${label}»`);
  lines.splice(at + 1, 1);
  return lines.join('\n');
}
/** Remove the line after a label (its value) and the label. */
function tear(text, label) {
  const lines = text.split('\n');
  const at = lines.indexOf(label);
  if (at < 0) throw new Error(`no label «${label}»`);
  lines.splice(at, 2);
  return lines.join('\n');
}

let parseNovaBill;
let detectProvider;
let parseBillPdf;
let paymentBarcodeOf;
let generatePaymentBarcode;
const NOVA_PARTIAL_ERROR = 'Ο λογαριασμός NOVA διαβάστηκε μερικώς.';
let ocrText = '';

beforeAll(async () => {
  // The OCR engine is replaced by the text of the test, so parseBillPdf runs its whole
  // route — marker, `case`, refusal sentence — on a picture's bytes. Every export of the
  // module is listed: unstable_mockModule replaces the WHOLE module.
  await jest.unstable_mockModule('../managers/billparser/ocr.js', () => ({
    ocrImage: async () => ocrText,
    rasterizePdfToImages: async () => [],
    ocrImageWithBoxes: async () => [],
    recropAndOcr: async () => ''
  }));
  ({ parseNovaBill, paymentBarcodeOf } = await import(
    '../managers/billparser/nova.js'
  ));
  ({ detectProvider, parseBillPdf, generatePaymentBarcode } = await import(
    '../managers/billparser/index.js'
  ));
});

/** The bytes of a PNG: enough for parseBillPdf to take the image route. */
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
async function throughTheRoute(text) {
  ocrText = text;
  return parseBillPdf(PNG);
}

describe('NOVA — a bill with a previous balance', () => {
  it('reads every field', () => {
    const r = parseNovaBill(WITH_BALANCE);
    expect(r.success).toBe(true);
    expect(r.bill).toMatchObject({
      provider: 'nova',
      billingId: CONTRACT,
      billingIdNormalized: CONTRACT,
      totalAmount: 50,
      chargeableAmount: 40,
      priorBalance: 10,
      periodStart: utc(2026, 2, 1),
      periodEnd: utc(2026, 2, 28),
      issueDate: utc(2026, 3, 11),
      dueDate: utc(2026, 4, 10),
      rfCode: RF
    });
    expect(r.bill.warnings).toEqual(['prior-balance-included-in-payable']);
  });

  it('the key is the CONTRACT, never the account number nor the telephone number', () => {
    const { bill } = parseNovaBill(WITH_BALANCE);
    expect(bill.billingId).toBe(CONTRACT);
    expect(bill.billingId).not.toBe(ACCOUNT);
    expect(bill.billingId).not.toBe('2100000000');
    expect(bill.alternateBillingIds).toBeUndefined();
  });

  it('the next month of the same connection gives the SAME key, though its account number changed', () => {
    expect(parseNovaBill(NO_BALANCE).bill.billingIdNormalized).toBe(
      parseNovaBill(WITH_BALANCE).bill.billingIdNormalized
    );
  });

  it('draws no IRIS QR: NOVA prints no amount code for one', () => {
    expect(parseNovaBill(WITH_BALANCE).bill.paymentCode).toBeUndefined();
  });
});

describe('NOVA — a bill without a previous balance', () => {
  it('reads every field, through the reordered VAT and total lines', () => {
    const r = parseNovaBill(NO_BALANCE);
    expect(r.success).toBe(true);
    expect(r.bill).toMatchObject({
      provider: 'nova',
      billingId: CONTRACT,
      totalAmount: 40,
      chargeableAmount: 40,
      periodStart: utc(2026, 3, 1),
      periodEnd: utc(2026, 3, 31),
      issueDate: utc(2026, 4, 12),
      dueDate: utc(2026, 5, 10),
      rfCode: RF
    });
    expect(r.bill.priorBalance).toBeUndefined();
    expect(r.bill.warnings).toBeUndefined();
  });
});

describe('NOVA — other orders the OCR reads the same page in', () => {
  it('the month’s label above the total with fees, and the note under the total above the due date', () => {
    // The month's label first, then the total with fees and VAT and its figure, then the
    // month's figure; and «περιλαμβάνονται τέλη και ΦΠΑ» between the due date's label and
    // its date, where the payment code's label was.
    const reordered = WITH_BALANCE.replace(
      'Ποσό πληρωμής\nΣύνολο παρόντος λογαριασμού (με τέλη και ΦΠΑ)\n40,00 €\nγι αυτόν τον μήνα\n40,00 €',
      'Ποσό πληρωμής\nγι αυτόν τον μήνα\nΣύνολο παρόντος λογαριασμού (με τέλη και ΦΠΑ)\n40,00 €\n40,00 €'
    )
      .replace(
        'Να θυμηθώ να τον\nπεριλαμβάνονται τέλη και ΦΠΑ\n',
        'Να θυμηθώ να τον\n'
      )
      .replace(
        'Κωδικός Πληρωμής και Ανάθεσης Πάγιας Εντολής\n10.04.2026',
        'περιλαμβάνονται τέλη και ΦΠΑ\n10.04.2026\nΚωδικός Πληρωμής και Ανάθεσης Πάγιας Εντολής'
      );
    expect(reordered).toContain('γι αυτόν τον μήνα\nΣύνολο παρόντος');
    expect(reordered).toContain(
      'εξοφλήσω έως\nπεριλαμβάνονται τέλη και ΦΠΑ\n10.04.2026'
    );
    const r = parseNovaBill(reordered);
    expect(r.success).toBe(true);
    expect(r.bill).toMatchObject({
      totalAmount: 50,
      chargeableAmount: 40,
      priorBalance: 10,
      dueDate: utc(2026, 4, 10)
    });
  });

  it('the month box missing: the bill is refused, not read from the total with fees alone', () => {
    const r = parseNovaBill(tear(WITH_BALANCE, 'γι αυτόν τον μήνα'));
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['totalAmount']);
  });
});

describe('NOVA — the PDF text layer (one line)', () => {
  it('reads every field from the inline form', () => {
    const r = parseNovaBill(TEXT_LAYER);
    expect(r.success).toBe(true);
    expect(r.bill).toMatchObject({
      billingId: CONTRACT,
      totalAmount: 50,
      chargeableAmount: 40,
      priorBalance: 10,
      periodStart: utc(2026, 2, 1),
      periodEnd: utc(2026, 2, 28),
      issueDate: utc(2026, 3, 11),
      dueDate: utc(2026, 4, 10),
      rfCode: RF
    });
  });
});

describe('NOVA — the payment code', () => {
  it('reads the RF printed in spaced groups', () => {
    expect(parseNovaBill(WITH_BALANCE).bill.rfCode).toBe(RF);
  });

  it('reads the RF printed without spaces', () => {
    expect(parseNovaBill(swap(WITH_BALANCE, RF_SPACED, RF)).bill.rfCode).toBe(
      RF
    );
  });

  it('reads the RF when the OCR runs two of its groups together', () => {
    const merged = 'RF81 9990 00000000 0000 0010 7';
    expect(
      parseNovaBill(swap(WITH_BALANCE, RF_SPACED, merged)).bill.rfCode
    ).toBe(RF);
  });

  it('a group the OCR lost digits from fails the checksum: no RF', () => {
    const short = 'RF81 9990 000000000010 7';
    expect(
      parseNovaBill(swap(WITH_BALANCE, RF_SPACED, short)).bill.rfCode
    ).toBeUndefined();
  });

  it('refuses an RF whose checksum fails, rather than draw a code for a wrong account', () => {
    const bad = parseNovaBill(
      swap(WITH_BALANCE, RF_SPACED, 'RF81 9990 0000 0000 0000 0010 8')
    );
    expect(bad.success).toBe(true);
    expect(bad.bill.rfCode).toBeUndefined();
  });

  it('does not swallow a number printed after the RF on the same line', () => {
    const r = parseNovaBill(swap(WITH_BALANCE, RF_SPACED, `${RF_SPACED} 0001`));
    expect(r.bill.rfCode).toBe(RF);
  });
});

describe('NOVA — dates', () => {
  it('reads the dot dates of the period and of the due date', () => {
    const { bill } = parseNovaBill(WITH_BALANCE);
    expect(bill.periodStart).toEqual(utc(2026, 2, 1));
    expect(bill.dueDate).toEqual(utc(2026, 4, 10));
  });

  it('refuses an inverted period instead of swapping it', () => {
    const r = parseNovaBill(
      swap(
        WITH_BALANCE,
        'Από 01.02.2026 έως 28.02.2026',
        'Από 28.02.2026 έως 01.02.2026'
      )
    );
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['period']);
  });

  it('refuses a calendar-impossible date rather than roll it over', () => {
    const r = parseNovaBill(
      swap(
        WITH_BALANCE,
        'Από 01.02.2026 έως 28.02.2026',
        'Από 01.02.2026 έως 31.02.2026'
      )
    );
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['period']);
  });
});

describe('NOVA — a bill it cannot read fully is partial, never a guess', () => {
  it.each([
    ['billingId', () => tear(WITH_BALANCE, 'Αριθμός Σύμβασης:')],
    ['totalAmount', () => tear(WITH_BALANCE, 'πληρωμής')],
    [
      'period',
      () => swap(WITH_BALANCE, 'Από 01.02.2026 έως 28.02.2026', 'Ο λογαριασμός')
    ]
  ])('without its %s', (code, make) => {
    const r = parseNovaBill(make());
    expect(r.success).toBe(false);
    expect(r.error).toBe(NOVA_PARTIAL_ERROR);
    expect(r.detectedProvider).toBe('nova');
    expect(r.partial.missingFields).toEqual([code]);
    expect(r.bill).toBeUndefined();
  });

  it('keeps what it read beside what it could not', () => {
    const r = parseNovaBill(tear(WITH_BALANCE, 'Αριθμός Σύμβασης:'));
    expect(r.partial).toMatchObject({
      totalAmount: 50,
      periodStart: utc(2026, 2, 1),
      periodEnd: utc(2026, 2, 28),
      issueDate: utc(2026, 3, 11),
      dueDate: utc(2026, 4, 10),
      rfCode: RF
    });
    expect(r.partial.billingId).toBeUndefined();
  });

  it('does not take the account number when the contract number is missing', () => {
    const r = parseNovaBill(tear(WITH_BALANCE, 'Αριθμός Σύμβασης:'));
    expect(r.partial.billingId).toBeUndefined();
  });

  it('a total that the bill’s own lines contradict is MISSING, not a value', () => {
    // 40 + 10 is 50; the bill says 55.
    const r = parseNovaBill(swap(WITH_BALANCE, '50,00 €', '55,00 €'));
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['totalAmount']);
    expect(r.partial.totalAmount).toBeUndefined();
  });

  it('a month figure its charge lines contradict is MISSING too', () => {
    // 30 + 2 + 8 is 40; the fees line now says 3.
    const r = parseNovaBill(swap(WITH_BALANCE, '2,00 €', '3,00 €'));
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['totalAmount']);
  });

  it('a subtotal its own lines contradict is MISSING too', () => {
    const r = parseNovaBill(swap(NO_BALANCE, '5,00 €', '6,00 €'));
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['totalAmount']);
  });

  it('a previous balance the OCR lost leaves the total unexplained: refused', () => {
    const r = parseNovaBill(tear(WITH_BALANCE, 'υπόλοιπο'));
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['totalAmount']);
  });

  it('the sentence is the ΕΥΔΑΠ one with NOVA’s name and no field codes', () => {
    const r = parseNovaBill(tear(WITH_BALANCE, 'Αριθμός Σύμβασης:'));
    expect(r.error).toBe('Ο λογαριασμός NOVA διαβάστηκε μερικώς.');
    expect(r.error).not.toMatch(/billingId|totalAmount|period|λείπει/);
  });
});

describe('which provider — never NOVA for another company’s bill, nor the reverse', () => {
  const DEH_MENTIONS_NOVA = [
    'ΔΕΗ Α.Ε.',
    'Αριθμός παροχής 9 99988001-016',
    'Περίοδος Κατανάλωσης 01/02/2026 - 28/02/2026',
    'Συνολικό ποσό πληρωμής 60,00 €',
    'Νέα προσφορά: NOVA TV με έκπτωση για πελάτες ΔΕΗ — δείτε στο nova.gr'
  ].join('\n');
  const EYDAP_MENTIONS_NOVA = [
    'ΕΥΔΑΠ',
    'ΛΟΓΑΡΙΑΣΜΟΣ ΥΔΡΕΥΣΗΣ ΚΑΙ ΑΠΟΧΕΤΕΥΣΗΣ',
    'Πληρώστε και στα καταστήματα NOVA'
  ].join('\n');
  const NOVA_MENTIONS_OTHERS = `${WITH_BALANCE}\nΠληρώστε σε Alpha Bank, Eurobank, Τράπεζα Πειραιώς, ΕΛΤΑ ή με πάγια εντολή — όπως τους λογαριασμούς ΔΕΗ και ΕΥΔΑΠ — μέσω DIAS`;

  it('a ΔΕΗ bill that advertises NOVA is ΔΕΗ', () => {
    expect(detectProvider(DEH_MENTIONS_NOVA)).toBe('deh');
  });

  it('an ΕΥΔΑΠ bill that mentions NOVA is ΕΥΔΑΠ', () => {
    expect(detectProvider(EYDAP_MENTIONS_NOVA)).toBe('eydap');
  });

  it('a NOVA bill is NOVA, also when it names banks, ΔΕΗ and ΕΥΔΑΠ', () => {
    expect(detectProvider(WITH_BALANCE)).toBe('nova');
    expect(detectProvider(NO_BALANCE)).toBe('nova');
    expect(detectProvider(TEXT_LAYER)).toBe('nova');
    expect(detectProvider(NOVA_MENTIONS_OTHERS)).toBe('nova');
  });

  it('a NOVA bill naming other companies is still read fully', () => {
    expect(parseNovaBill(NOVA_MENTIONS_OTHERS).bill).toMatchObject({
      billingId: CONTRACT,
      totalAmount: 50,
      chargeableAmount: 40
    });
  });
});

describe('through the upload route (parseBillPdf), as the card and the bot receive it', () => {
  it('a NOVA picture is parsed as NOVA — no more «Δεν αναγνωρίστηκε ο πάροχος»', async () => {
    const r = await throughTheRoute(WITH_BALANCE);
    expect(r.success).toBe(true);
    expect(r.error).toBeUndefined();
    expect(r.detectedProvider).toBe('nova');
    expect(r.textSource).toBe('image-ocr');
    expect(r.bill).toMatchObject({
      provider: 'nova',
      billingId: CONTRACT,
      chargeableAmount: 40,
      totalAmount: 50
    });
  });

  it('a torn NOVA picture is refused as NOVA read in part, not as a provider the app does not cover', async () => {
    const r = await throughTheRoute(mask(WITH_BALANCE, 'Αριθμός Σύμβασης:'));
    expect(r.success).toBe(false);
    expect(r.error).toBe('Ο λογαριασμός NOVA διαβάστηκε μερικώς.');
    expect(r.detectedProvider).toBe('nova');
    expect(r.partial.missingFields).toEqual(['billingId']);
    // The bot's «a better photo will not help» hint keys on these sentences
    // (telegramInboxScanner `_providerNotCovered`): a NOVA bill read in part is a
    // legibility problem, so none of them may be what it is answered.
    expect(r.error).not.toMatch(
      /δεν υποστηρίζεται|Μη υποστηριζόμενος|Δεν αναγνωρίστηκε ο πάροχος/i
    );
  });

  it('the bot’s coverage check is still the one that sentence is tested against', () => {
    const scanner = read('../jobs/telegramInboxScanner.ts');
    // (BOTCARD C: the coverage check is `notSupported` of `_refusalOf`)
    expect(scanner).toContain('/δεν υποστηρίζεται|Μη υποστηριζόμενος/i');
  });
});

describe('the payment image of a NOVA bill', () => {
  it('is a Code 39 of the RF, which is what the bill prints beside it', () => {
    expect(
      paymentBarcodeOf({ provider: 'nova', rfCode: RF, paymentCode: undefined })
    ).toEqual({ text: RF, symbology: 'code39' });
  });

  it('is nothing when the RF was not read (or failed its checksum)', () => {
    expect(
      paymentBarcodeOf({
        provider: 'nova',
        rfCode: undefined,
        paymentCode: undefined
      }).text
    ).toBeUndefined();
  });

  it('is never drawn from the key or another number of the bill', () => {
    const b = parseNovaBill(WITH_BALANCE).bill;
    expect(paymentBarcodeOf(b).text).toBe(b.rfCode);
  });

  it('ΕΥΔΑΠ keeps its Code 128 of the payment string', () => {
    expect(
      paymentBarcodeOf({
        provider: 'eydap',
        rfCode: undefined,
        paymentCode: '123'
      })
    ).toEqual({ text: '123', symbology: 'code128' });
  });

  it('the upload route draws the card’s barcode from paymentBarcodeOf, and never the IRIS QR for NOVA', () => {
    // Read from the source: parseBills needs a database. The two lines that decide it —
    // in billparser `paymentCodeOf` since BOTCARD F (the bot draws the code with it too),
    // which the upload route calls.
    expect(read('../managers/billmanager.ts')).toContain('await paymentCodeOf(bill)');
    const billmanager = read('../managers/billparser/index.ts');
    expect(billmanager).toMatch(
      /bill\.provider === 'nova'\s*\?\s*null\s*:\s*await generateIrisQr\(bill\.rfCode, bill\.paymentCode\)/
    );
    expect(billmanager).toContain(
      'const { text: barcodeText, symbology } = paymentBarcodeOf(bill);'
    );
    expect(billmanager).toContain(
      'await generatePaymentBarcode(barcodeText, symbology);'
    );
  });

  it('the helper draws a Code 39 picture for NOVA and an unchanged Code 128 by default', async () => {
    const c39 = await generatePaymentBarcode(RF, 'code39');
    const c128 = await generatePaymentBarcode(RF);
    const c128explicit = await generatePaymentBarcode(RF, 'code128');
    expect(c39?.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(c128?.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(Buffer.compare(c128, c128explicit)).toBe(0);
    expect(Buffer.compare(c39, c128)).not.toBe(0);
  });
});

describe('the surfaces name NOVA', () => {
  /** The `key: 'Label'` pairs of a `const PROVIDER_LABEL … = { … }` map in a source file. */
  const labelsOf = (rel) => {
    const src = read(rel);
    const at = src.indexOf('const PROVIDER_LABEL');
    expect(at).toBeGreaterThan(-1);
    const body = src.slice(at, src.indexOf('};', at));
    return Object.fromEntries(
      [...body.matchAll(/^\s*(\w+):\s*'([^']+)'/gm)].map((m) => [m[1], m[2]])
    );
  };
  const bell = labelsOf(
    '../../../../webapps/landlord/src/components/InboxBell.js'
  );
  const notice = labelsOf('../jobs/noticeScanner.ts');
  const prefill = labelsOf(
    '../../../../webapps/landlord/src/utils/billExpensePrefill.js'
  );

  it('the bell card, the bill-due notice and the import card all read «NOVA»', () => {
    expect(bell.nova).toBe('NOVA');
    expect(notice.nova).toBe('NOVA');
    expect(prefill.nova).toBe('NOVA');
  });

  it('the three copies of the label map agree on every provider they share', () => {
    for (const [p, label] of Object.entries(bell))
      expect([p, prefill[p]]).toEqual([p, label]);
    for (const [p, label] of Object.entries(notice))
      expect([p, prefill[p]]).toEqual([p, label]);
  });
});

// ─── AMENDMENT 1: every value from its own label, or the field is missing ──────────
const FOREIGN_RF_SPACED = 'RF27 9990 0000 0000 0000 0010 9';

describe('N1 — the key is the number under its own label, or nothing', () => {
  it('the contract value hidden, the telephone number next: the key is missing', () => {
    const masked = WITH_BALANCE.replace(
      `Αριθμός Σύμβασης:\n${CONTRACT}\nΑ.Φ.Μ.:\n999000021\n`,
      'Αριθμός Σύμβασης:\n'
    );
    expect(masked).toContain('Αριθμός Σύμβασης:\n2100000000');
    const r = parseNovaBill(masked);
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['billingId']);
    expect(r.partial.billingId).toBeUndefined();
  });

  it('a key cut to six digits is not the key', () => {
    const r = parseNovaBill(swap(WITH_BALANCE, CONTRACT, '999000'));
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['billingId']);
  });

  it('two different numbers under the label: the key is missing', () => {
    const r = parseNovaBill(
      WITH_BALANCE.replace(
        'Κωδικός Πελάτη:',
        'Αριθμός Σύμβασης:\n99900018\nΚωδικός Πελάτη:'
      )
    );
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['billingId']);
  });

  it('the same number printed twice under the label is still the key', () => {
    const r = parseNovaBill(
      WITH_BALANCE.replace(
        'Κωδικός Πελάτη:',
        `Αριθμός Σύμβασης:\n${CONTRACT}\nΚωδικός Πελάτη:`
      )
    );
    expect(r.bill.billingId).toBe(CONTRACT);
  });
});

describe('N2 — the payment code is the one under its own label, or nothing', () => {
  const withForeign = (text) =>
    text.replace(
      'Tηλ.: 13800 | Website: nova.gr',
      `Tηλ.: 13800 | Website: nova.gr\nΚωδικός πληρωμής άλλης σύνδεσης\n${FOREIGN_RF_SPACED}`
    );

  it('another connection’s RF printed earlier is never taken', () => {
    const r = parseNovaBill(withForeign(WITH_BALANCE));
    expect(r.bill.rfCode).toBe(RF);
    expect(paymentBarcodeOf(r.bill)).toEqual({ text: RF, symbology: 'code39' });
  });

  it('the own RF damaged, a foreign valid RF on the page: no RF and no image', () => {
    const r = parseNovaBill(
      swap(
        withForeign(WITH_BALANCE),
        RF_SPACED,
        'RF81 9990 0000 0000 0000 0010 8'
      )
    );
    expect(r.bill.rfCode).toBeUndefined();
    expect(paymentBarcodeOf(r.bill).text).toBeUndefined();
  });

  it('an RF with no label at all is not the payment code', () => {
    const r = parseNovaBill(
      swap(WITH_BALANCE, 'Κωδικός Πληρωμής και Ανάθεσης Πάγιας Εντολής', '')
    );
    expect(r.bill.rfCode).toBeUndefined();
  });

  it('the label as the OCR damages it still finds the RF', () => {
    const r = parseNovaBill(
      swap(
        WITH_BALANCE,
        'Κωδικός Πληρωμής και Ανάθεσης Πάγιας Εντολής',
        'Κωδικός Πληρωμής κοι Ανόθεσης Πόγιος Εντολίής'
      )
    );
    expect(r.bill.rfCode).toBe(RF);
  });
});

describe('N3 — each date under its own label; no issue date, no month', () => {
  it('an offer’s date range under the bill’s title, beside the bill’s own: the period is missing', () => {
    const r = parseNovaBill(
      WITH_BALANCE.replace(
        'Ο μηνιαίος λογαριασμός μου',
        'Ο μηνιαίος λογαριασμός μου\nΑπό 01.01.2026 έως 31.01.2026'
      )
    );
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['period']);
  });

  it('an offer’s date range printed before the title is not the period', () => {
    const r = parseNovaBill(
      WITH_BALANCE.replace(
        'ΔΟΚΙΜΗ ΑΛΦΑ',
        'Προσφορά Από 01.01.2026 έως 31.01.2026\nΔΟΚΙΜΗ ΑΛΦΑ'
      )
    );
    expect(r.bill.periodStart).toEqual(utc(2026, 2, 1));
    expect(r.bill.periodEnd).toEqual(utc(2026, 2, 28));
  });

  it('a period with no title above it is not read', () => {
    const r = parseNovaBill(
      swap(WITH_BALANCE, 'Ο μηνιαίος λογαριασμός μου', 'ΠΡΟΣΦΟΡΑ')
    );
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['period']);
  });

  it('two different due dates: the due date is missing', () => {
    const r = parseNovaBill(`${WITH_BALANCE}\nεξοφλήσω έως\n15.04.2026`);
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['dueDate']);
  });

  it('two different issue dates: the issue date is missing', () => {
    const r = parseNovaBill(`${WITH_BALANCE}\nΗμερομηνία Έκδοσης:\n12/03/2026`);
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['issueDate']);
  });

  it('no issue date: partial, never a month derived from the period', () => {
    const r = parseNovaBill(tear(WITH_BALANCE, 'Ημερομηνία Έκδοσης:'));
    expect(r.success).toBe(false);
    expect(r.error).toBe(NOVA_PARTIAL_ERROR);
    expect(r.partial.missingFields).toEqual(['issueDate']);
  });
});

describe('N4 — the money agrees with itself, signs included', () => {
  it('an instalment’s «Συνολικό ποσό πληρωμής» printed before the bill’s own: the bill’s own total', () => {
    const r = parseNovaBill(
      `Πρόγραμμα δόσεων: Συνολικό ποσό πληρωμής 20,00 € σε 4 δόσεις ${TEXT_LAYER}`
    );
    expect(r.success).toBe(true);
    expect(r.bill).toMatchObject({
      totalAmount: 50,
      chargeableAmount: 40,
      priorBalance: 10
    });
  });

  it('two different totals in the bill’s summary: the amount is missing', () => {
    const r = parseNovaBill(
      `${WITH_BALANCE}\nΣυνολικό ποσό\nπληρωμής\n55,00 €`
    );
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['totalAmount']);
  });

  it('a minus at the END of the previous balance is a credit, and the bill’s sum must then agree', () => {
    // 40 − 10 is not 50: the wrongly-signed agreement is refused.
    const r = parseNovaBill(swap(WITH_BALANCE, '10,00 €', '10,00 €-'));
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['totalAmount']);
    const layer = parseNovaBill(
      TEXT_LAYER.replace(
        'Προηγούμενο υπόλοιπο 10,00 €',
        'Προηγούμενο υπόλοιπο 10,00 €-'
      )
    );
    expect(layer.success).toBe(false);
    expect(layer.partial.missingFields).toEqual(['totalAmount']);
  });

  it.each(['10,00 €-', '10,00- €', '-10,00 €', '−10,00 €'])(
    'a credit «%s»: less to pay, and the tenants are still charged this bill',
    (credit) => {
      const r = parseNovaBill(
        swap(swap(WITH_BALANCE, '10,00 €', credit), '50,00 €', '30,00 €')
      );
      expect(r.success).toBe(true);
      expect(r.bill.totalAmount).toBe(30);
      expect(r.bill.chargeableAmount).toBe(40);
      expect(r.bill.priorBalance).toBeUndefined();
      expect(r.bill.warnings).toBeUndefined();
    }
  );
});

describe('N6 — a page that mentions NOVA is not a NOVA bill', () => {
  const NOVA_ADVERT = [
    'NOVA TELECOMMUNICATIONS & MEDIA ΜΟΝΟΠΡΟΣΩΠΗ Α.Ε.',
    'Νέα προγράμματα κινητής και internet — nova.gr'
  ].join('\n');
  const DEH_BILL = [
    'ΔΕΗ Α.Ε.',
    'Αριθμός παροχής 9 99988001-016',
    'Περίοδος Κατανάλωσης 01/02/2026 - 28/02/2026',
    'Ημ/νία Έκδοσης: 05/03/2026',
    'Συνολικό ποσό πληρωμής 60,00 €'
  ].join('\n');
  const EYDAP_BILL = read('fixtures/eydap-ocr.synthetic.txt');
  const PAGE = '\n--- PAGE BREAK ---\n';

  it('a ΔΕΗ bill with a page advertising NOVA by its legal name is read as ΔΕΗ', async () => {
    expect(detectProvider(`${DEH_BILL}${PAGE}${NOVA_ADVERT}`)).toBe('deh');
    const r = await throughTheRoute(`${DEH_BILL}${PAGE}${NOVA_ADVERT}`);
    expect(r.success).toBe(true);
    expect(r.bill.provider).toBe('deh');
  });

  it('an ΕΥΔΑΠ bill with that page is read as ΕΥΔΑΠ, as before', async () => {
    expect(detectProvider(`${EYDAP_BILL}${PAGE}${NOVA_ADVERT}`)).toBe('eydap');
    const before = await throughTheRoute(EYDAP_BILL);
    const after = await throughTheRoute(`${EYDAP_BILL}${PAGE}${NOVA_ADVERT}`);
    expect(after.success).toBe(true);
    expect(after.bill.provider).toBe('eydap');
    expect(after.bill.totalAmount).toBe(before.bill.totalAmount);
    expect(after.bill.chargeableAmount).toBe(before.bill.chargeableAmount);
  });

  it('a NOVA leaflet (the name, no bill) is not a bill', () => {
    expect(detectProvider(NOVA_ADVERT)).toBeNull();
  });

  it('a NOVA bill is NOVA by its own structure, also beside a ΔΕΗ page that is not a bill', () => {
    expect(
      detectProvider(
        `${WITH_BALANCE}${PAGE}Πληρώστε και τον λογαριασμό ΔΕΗ σας`
      )
    ).toBe('nova');
  });
});

describe('N3 — the card names a missing issue date in Greek', () => {
  it('the card’s list maps the codes NOVA can send to labels that have Greek', () => {
    const dialog = read(
      '../../../../webapps/landlord/src/components/buildings/BillImportDialog.js'
    );
    const el = JSON.parse(
      read('../../../../webapps/landlord/locales/el/common.json')
    );
    const at = dialog.indexOf('const MISSING_FIELD_LABEL');
    const map = Object.fromEntries(
      [
        ...dialog
          .slice(at, dialog.indexOf('};', at))
          .matchAll(/^\s*(\w+):\s*'([^']+)'/gm)
      ].map((m) => [m[1], m[2]])
    );
    const r = parseNovaBill(tear(WITH_BALANCE, 'Ημερομηνία Έκδοσης:'));
    for (const code of [
      ...r.partial.missingFields,
      'dueDate',
      'billingId',
      'totalAmount',
      'period'
    ]) {
      expect([code, Boolean(map[code] && el[map[code]])]).toEqual([code, true]);
    }
    expect(el[map.issueDate]).toBe('Ημερομηνία έκδοσης');
  });
});

// ─── AMENDMENT 2: the second pass's probes, as a table (invented texts) ─────────────
/** Replace one exact occurrence of `from` (it must occur exactly once). */
function sub(text, from, to) {
  const n = text.split(from).length - 1;
  if (n !== 1) throw new Error(`«${from}» occurs ${n} times`);
  return text.replace(from, to);
}
const OK_BALANCE = {
  billingId: CONTRACT,
  totalAmount: 50,
  chargeableAmount: 40,
  priorBalance: 10
};
const OK_CREDIT = {
  totalAmount: 30,
  chargeableAmount: 40,
  priorBalance: undefined
};
/** A credit of 10,00 printed as `credit` in the OCR text, and what is to be paid. */
const credit = (shown, toPay) =>
  swap(swap(WITH_BALANCE, '10,00 €', shown), '50,00 €', toPay);
const layerCredit = (shown, toPay) =>
  sub(
    sub(
      TEXT_LAYER,
      'Προηγούμενο υπόλοιπο 10,00 €',
      `Προηγούμενο υπόλοιπο ${shown}`
    ),
    'Συνολικό ποσό πληρωμής 50,00 €',
    `Συνολικό ποσό πληρωμής ${toPay}`
  );

// [what, text, expected]: expected = { read: fields } or { missing: 'field' } (or { noRf: true }).
const PROBES = [
  // the key
  ['key, OCR', WITH_BALANCE, { read: OK_BALANCE }],
  ['key, text layer', TEXT_LAYER, { read: OK_BALANCE }],
  [
    'key with a digit glued after it',
    sub(TEXT_LAYER, `Σύμβασης: ${CONTRACT}`, `Σύμβασης: ${CONTRACT}5`),
    { missing: 'billingId' }
  ],
  [
    'key with a letter glued after it, text layer',
    sub(TEXT_LAYER, `Σύμβασης: ${CONTRACT}`, `Σύμβασης: ${CONTRACT}A`),
    { missing: 'billingId' }
  ],
  [
    'key with a letter glued after it',
    swap(WITH_BALANCE, CONTRACT, `${CONTRACT}A`),
    { missing: 'billingId' }
  ],
  [
    'key with a dash suffix',
    swap(WITH_BALANCE, CONTRACT, `${CONTRACT}-3`),
    { missing: 'billingId' }
  ],
  [
    'key cut to six digits',
    swap(WITH_BALANCE, CONTRACT, '999000'),
    { missing: 'billingId' }
  ],
  [
    'two different keys on one text-layer line',
    sub(
      TEXT_LAYER,
      'Α.Φ.Μ.: 999000021',
      'Α.Φ.Μ.: 999000021 Αριθμός Σύμβασης: 99900018'
    ),
    { missing: 'billingId' }
  ],
  [
    'the same key twice on one line',
    sub(
      TEXT_LAYER,
      'Α.Φ.Μ.: 999000021',
      `Α.Φ.Μ.: 999000021 Αριθμός Σύμβασης: ${CONTRACT}`
    ),
    { read: OK_BALANCE }
  ],
  [
    'key hidden, telephone next',
    WITH_BALANCE.replace(
      `Αριθμός Σύμβασης:\n${CONTRACT}\nΑ.Φ.Μ.:\n999000021\n`,
      'Αριθμός Σύμβασης:\n'
    ),
    { missing: 'billingId' }
  ],
  // the payment code
  ['RF spaced', WITH_BALANCE, { read: { rfCode: RF } }],
  ['RF unspaced', swap(WITH_BALANCE, RF_SPACED, RF), { read: { rfCode: RF } }],
  [
    'two different RFs under the label on one line',
    sub(
      TEXT_LAYER,
      RF_SPACED,
      `${RF_SPACED} Κωδικός Πληρωμής και Ανάθεσης Πάγιας Εντολής RF27 9990 0000 0000 0000 0010 9`
    ),
    { noRf: true }
  ],
  [
    'the same RF twice under the label',
    sub(
      TEXT_LAYER,
      RF_SPACED,
      `${RF_SPACED} Κωδικός Πληρωμής και Ανάθεσης Πάγιας Εντολής ${RF}`
    ),
    { read: { rfCode: RF } }
  ],
  [
    'a foreign RF under another label',
    `Κωδικός πληρωμής άλλης σύνδεσης RF27999000000000000000109 ${TEXT_LAYER}`,
    { read: { rfCode: RF } }
  ],
  [
    'own RF with a wrong check digit',
    swap(WITH_BALANCE, RF_SPACED, 'RF81 9990 0000 0000 0000 0010 8'),
    { noRf: true }
  ],
  // the issue date
  [
    'two issue dates on one line',
    sub(
      TEXT_LAYER,
      'Ημερομηνία Έκδοσης: 11/03/2026',
      'Ημερομηνία Έκδοσης: 11/03/2026 Ημερομηνία Έκδοσης: 12/03/2026'
    ),
    { missing: 'issueDate' }
  ],
  [
    'the same issue date twice',
    sub(
      TEXT_LAYER,
      'Ημερομηνία Έκδοσης: 11/03/2026',
      'Ημερομηνία Έκδοσης: 11/03/2026 Ημερομηνία Έκδοσης: 11.03.2026'
    ),
    { read: { issueDate: utc(2026, 3, 11) } }
  ],
  [
    'issue date with a five-digit year',
    sub(TEXT_LAYER, 'Έκδοσης: 11/03/2026', 'Έκδοσης: 11/03/20261'),
    { missing: 'issueDate' }
  ],
  [
    'issue date with a five-digit year, OCR',
    swap(WITH_BALANCE, '11/03/2026', '11/03/20261'),
    { missing: 'issueDate' }
  ],
  [
    'issue date 31/02',
    swap(WITH_BALANCE, '11/03/2026', '31/02/2026'),
    { missing: 'issueDate' }
  ],
  [
    'no issue date',
    tear(WITH_BALANCE, 'Ημερομηνία Έκδοσης:'),
    { missing: 'issueDate' }
  ],
  // the due date
  [
    'two due dates on one line',
    sub(
      TEXT_LAYER,
      'έως 10.04.2026',
      'έως 10.04.2026 Να θυμηθώ να τον εξοφλήσω έως 15.04.2026'
    ),
    { missing: 'dueDate' }
  ],
  [
    'two due dates, OCR',
    `${WITH_BALANCE}\nεξοφλήσω έως\n15.04.2026`,
    { missing: 'dueDate' }
  ],
  [
    'due date with a five-digit year',
    sub(TEXT_LAYER, 'έως 10.04.2026', 'έως 10.04.20261'),
    { missing: 'dueDate' }
  ],
  [
    'due date with a five-digit year, OCR',
    swap(WITH_BALANCE, '10.04.2026', '10.04.20261'),
    { missing: 'dueDate' }
  ],
  [
    'no due date printed',
    tear(WITH_BALANCE, 'εξοφλήσω έως'),
    { read: { dueDate: undefined } }
  ],
  // the period
  [
    'two periods under two titles on one line',
    sub(
      TEXT_LAYER,
      'Από 01.02.2026 έως 28.02.2026',
      'Από 01.02.2026 έως 28.02.2026 Ο μηνιαίος λογαριασμός μου Από 01.01.2026 έως 31.01.2026'
    ),
    { missing: 'period' }
  ],
  [
    'an offer range under the title',
    WITH_BALANCE.replace(
      'Ο μηνιαίος λογαριασμός μου',
      'Ο μηνιαίος λογαριασμός μου\nΑπό 01.01.2026 έως 31.01.2026'
    ),
    { missing: 'period' }
  ],
  [
    'an offer range before the title',
    WITH_BALANCE.replace(
      'ΔΟΚΙΜΗ ΑΛΦΑ',
      'Προσφορά Από 01.01.2026 έως 31.01.2026\nΔΟΚΙΜΗ ΑΛΦΑ'
    ),
    { read: { periodStart: utc(2026, 2, 1), periodEnd: utc(2026, 2, 28) } }
  ],
  [
    'an invented connector between the dates',
    swap(
      WITH_BALANCE,
      'Από 01.02.2026 έως 28.02.2026',
      'Από 01.02.2026 και 28.02.2026'
    ),
    { missing: 'period' }
  ],
  [
    'a five-digit year at the start',
    sub(TEXT_LAYER, 'Από 01.02.2026 έως', 'Από 01.02.20261 έως'),
    { missing: 'period' }
  ],
  [
    'a five-digit year at the end',
    sub(TEXT_LAYER, 'έως 28.02.2026', 'έως 28.02.20261'),
    { missing: 'period' }
  ],
  [
    'a five-digit year at the end, OCR',
    swap(
      WITH_BALANCE,
      'Από 01.02.2026 έως 28.02.2026',
      'Από 01.02.2026 έως 28.02.20261'
    ),
    { missing: 'period' }
  ],
  [
    'the period inverted',
    swap(
      WITH_BALANCE,
      'Από 01.02.2026 έως 28.02.2026',
      'Από 28.02.2026 έως 01.02.2026'
    ),
    { missing: 'period' }
  ],
  [
    'the period with no title',
    swap(WITH_BALANCE, 'Ο μηνιαίος λογαριασμός μου', 'ΠΡΟΣΦΟΡΑ'),
    { missing: 'period' }
  ],
  // what is to be paid
  [
    'two totals on one line in the summary',
    sub(
      TEXT_LAYER,
      'Συνολικό ποσό πληρωμής 50,00 €',
      'Συνολικό ποσό πληρωμής 50,00 € Συνολικό ποσό πληρωμής 55,00 €'
    ),
    { missing: 'totalAmount' }
  ],
  [
    'an instalment total before the summary',
    `Πρόγραμμα δόσεων: Συνολικό ποσό πληρωμής 20,00 € ${TEXT_LAYER}`,
    { read: OK_BALANCE }
  ],
  [
    'a total the bill contradicts',
    swap(WITH_BALANCE, '50,00 €', '55,00 €'),
    { missing: 'totalAmount' }
  ],
  [
    'a total one cent off',
    swap(WITH_BALANCE, '50,00 €', '50,01 €'),
    { missing: 'totalAmount' }
  ],
  // this bill's amount
  [
    'the month box missing, an unrelated amount under the block',
    WITH_BALANCE.replace(
      'γι αυτόν τον μήνα\n40,00 €\n',
      'Επιστροφή εγγύησης\n40,00 €\n'
    ),
    { missing: 'totalAmount' }
  ],
  [
    'the month label with no figure',
    mask(WITH_BALANCE, 'γι αυτόν τον μήνα'),
    { missing: 'totalAmount' }
  ],
  [
    'the month figure contradicting the ledger',
    swap(
      WITH_BALANCE,
      'γι αυτόν τον μήνα',
      'γι αυτόν τον μήνα\n41,00 €'
    ).replace(
      'γι αυτόν τον μήνα\n41,00 €\n40,00 €',
      'γι αυτόν τον μήνα\n41,00 €'
    ),
    { missing: 'totalAmount' }
  ],
  // the previous balance
  [
    'two different balances',
    WITH_BALANCE.replace(
      'Τον πλήρωσα;',
      'Τον πλήρωσα;\nΠροηγούμενο υπόλοιπο\n5,00 €'
    ),
    { missing: 'totalAmount' }
  ],
  [
    'two different balances on one line',
    sub(
      TEXT_LAYER,
      'Προηγούμενο υπόλοιπο 10,00 €',
      'Προηγούμενο υπόλοιπο 10,00 € Προηγούμενο υπόλοιπο 5,00 €'
    ),
    { missing: 'totalAmount' }
  ],
  [
    'the same balance twice',
    WITH_BALANCE.replace(
      'Τον πλήρωσα;',
      'Τον πλήρωσα;\nΠροηγούμενο υπόλοιπο\n10,00 €'
    ),
    { read: OK_BALANCE }
  ],
  [
    'a balance label with no figure',
    mask(WITH_BALANCE, 'υπόλοιπο'),
    { missing: 'totalAmount' }
  ],
  [
    'a credit in parentheses, the total not reduced',
    credit('(10,00)', '50,00 €'),
    { missing: 'totalAmount' }
  ],
  [
    'a credit in parentheses',
    credit('(10,00 €)', '30,00 €'),
    { read: OK_CREDIT }
  ],
  [
    '«ΠΙΣΤΩΤΙΚΟ» beside it, the total not reduced',
    credit('ΠΙΣΤΩΤΙΚΟ 10,00 €', '50,00 €'),
    { missing: 'totalAmount' }
  ],
  [
    '«ΠΙΣΤΩΤΙΚΟ» beside it',
    credit('ΠΙΣΤΩΤΙΚΟ 10,00 €', '30,00 €'),
    { read: OK_CREDIT }
  ],
  [
    'a minus after a space, the total agreeing with the wrong sign',
    credit('10,00 € -', '50,00 €'),
    { missing: 'totalAmount' }
  ],
  [
    'a minus after a space',
    credit('10,00 € -', '30,00 €'),
    { read: OK_CREDIT }
  ],
  [
    'a minus after a space, text layer',
    layerCredit('10,00 € -', '50,00 €'),
    { missing: 'totalAmount' }
  ],
  ['a minus before', credit('-10,00 €', '30,00 €'), { read: OK_CREDIT }],
  [
    'a zero balance',
    credit('0,00 €', '40,00 €'),
    { read: { totalAmount: 40, chargeableAmount: 40, priorBalance: undefined } }
  ],
  [
    'no balance printed',
    NO_BALANCE,
    { read: { totalAmount: 40, chargeableAmount: 40, priorBalance: undefined } }
  ],
  [
    'a balance in thousands',
    credit('1.000,00 €', '1.040,00 €'),
    { read: { totalAmount: 1040, chargeableAmount: 40, priorBalance: 1000 } }
  ]
];

// Two more probes: a discount printed with its minus after it, inside the charge lines, and a
// month label whose figure is not under it while an unrelated equal amount closes the block.
PROBES.push(
  [
    'a discount line with its minus after the figure',
    WITH_BALANCE.replace(
      'Χρέωση Παγίου\n30,00 €\nΣύνολο παρόντος λογαριασμού (χωρίς τέλη και ΦΠΑ)\n30,00 €',
      'Χρέωση Παγίου\n30,00 €\nΈκπτωση\n5,00 €-\nΣύνολο παρόντος λογαριασμού (χωρίς τέλη και ΦΠΑ)\n25,00 €'
    )
      .replaceAll('40,00 €', '35,00 €')
      .replace('50,00 €', '45,00 €'),
    { read: { totalAmount: 45, chargeableAmount: 35, priorBalance: 10 } }
  ],
  [
    'the month figure not under its label, an equal unrelated amount after it',
    WITH_BALANCE.replace(
      'γι αυτόν τον μήνα\n40,00 €\n',
      'γι αυτόν τον μήνα\nβλ. σελίδα 2\nΕπιστροφή εγγύησης\n40,00 €\n'
    ),
    { missing: 'totalAmount' }
  ]
);

describe('the second pass’s probes: each read right, or partial — never a wrong value', () => {
  it.each(PROBES)('%s', (what, text, expected) => {
    const r = parseNovaBill(text);
    if (expected.missing) {
      expect({ what, success: r.success }).toEqual({ what, success: false });
      expect(r.partial.missingFields).toContain(expected.missing);
      expect(r.bill).toBeUndefined();
    } else if (expected.noRf) {
      expect({
        what,
        rfCode: r.bill?.rfCode,
        missing: r.partial?.missingFields
      }).toEqual({
        what,
        rfCode: undefined,
        missing: undefined
      });
    } else {
      expect({
        what,
        success: r.success,
        missing: r.partial?.missingFields
      }).toEqual({
        what,
        success: true,
        missing: undefined
      });
      expect(r.bill).toMatchObject(expected.read);
      for (const [k, v] of Object.entries(expected.read)) {
        if (v === undefined) expect([k, r.bill[k]]).toEqual([k, undefined]);
      }
    }
  });

  it('holds 50 or more probes', () => {
    expect(PROBES.length).toBeGreaterThanOrEqual(50);
  });
});
