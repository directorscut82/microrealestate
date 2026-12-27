/* eslint-env node, jest */
/**
 * AMOUNT-1: an ΕΥΔΑΠ amount that the bill's own payment string contradicts is NOT READ.
 *
 * An ΕΥΔΑΠ bill prints its amount a second time, in cents, inside the 41-digit payment
 * string under the stub's barcode ([16:25], see eydap.ts PAYMENT_STRING). On a tilted,
 * curled or side-on photo the label «ΠΛΗΡΩΤΕΟ» is often followed by ANOTHER row's figure,
 * and the parser used to accept that figure while only warning that the string disagreed.
 * The rule: when at least one 41-digit string is read and NONE agrees with the amount read,
 * the amount is left unread, in the bill and in what is kept of a partly read one. Whether
 * the string's other parts (document number, due date, registry) agree does not matter.
 *
 * Every text here is the synthetic fixture with one line changed: invented figures only.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

// THE DOOR: parseBillPdf with its two readers stood in for. A PDF's text layer rides in the
// buffer after «%PDF» as JSON (one string per page, joined by pdfjs's items as the real one
// joins them); an empty page list there sends it to the recogniser. The recogniser hands back
// `recognised` for every picture or rasterised page.
let recognised = '';
await jest.unstable_mockModule('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  getDocument: ({ data }) => {
    const pages = JSON.parse(Buffer.from(data).toString('utf8').slice(4));
    return {
      promise: Promise.resolve({
        numPages: pages.length,
        getPage: async (n) => ({
          getTextContent: async () => ({ items: pages[n - 1].split(' ').map((str) => ({ str })) })
        })
      })
    };
  }
}));
await jest.unstable_mockModule('../managers/billparser/ocr.js', () => ({
  ocrImage: async () => recognised,
  rasterizePdfToImages: async () => [Buffer.from('page')],
  ocrImageWithBoxes: async () => [],
  recropAndOcr: async () => '',
  readersHere: {}
}));
const { parseEydapBill } = await import('../managers/billparser/eydap.js');
const { parseDehBill } = await import('../managers/billparser/deh.js');
const { detectProvider, parseBillPdf } = await import(
  '../managers/billparser/index.js'
);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OCR = fs.readFileSync(
  path.join(HERE, 'fixtures/eydap-ocr.synthetic.txt'),
  'utf8'
);
const DEH = fs.readFileSync(path.join(HERE, 'fixtures/deh-scan-a.txt'), 'utf8');

// the fixture's payment string: document 2026999000010002 · 000007587 · 20260603 · 09990001
const STRING = '20269990000100020000075872026060309990001';
/** The fixture's string with another amount in its cents part (9 digits). */
const stringOf = (cents) =>
  STRING.slice(0, 16) + String(cents).padStart(9, '0') + STRING.slice(25);

/** Replace exactly one line of the fixture (the line must exist exactly once). */
function swap(text, from, to) {
  const lines = text.split('\n');
  const hits = lines.filter((l) => l === from).length;
  if (hits !== 1) throw new Error(`fixture line «${from}» found ${hits} times`);
  return lines.flatMap((l) => (l === from ? to : [l])).join('\n');
}
/** The money box's ΠΛΗΡΩΤΕΟ value (the first print, the one the parser takes). */
const PAYABLE_LINE = (text) => {
  const lines = text.split('\n');
  const at = lines.indexOf('ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :');
  if (at < 0 || lines[at + 1] !== '75,87') throw new Error('fixture moved');
  return at + 1;
};
/** The fixture with its money box's ΠΛΗΡΩΤΕΟ value printed as `value`. */
function payable(value, text = OCR) {
  const lines = text.split('\n');
  lines[PAYABLE_LINE(text)] = value;
  return lines.join('\n');
}
const withString = (s, text = OCR) => swap(text, STRING, s);
/** Text the recogniser read (a photo): the only text AMOUNT-1 applies to. */
const ocr = (text) => parseEydapBill(text, 'image-ocr');
const amountOf = (r) => (r.bill ?? r.partial ?? {}).totalAmount;

describe('A1: a payment string that contradicts the amount leaves the amount UNREAD', () => {
  it('the fixture as printed: the string agrees and the amount is read', () => {
    const r = ocr(OCR);
    expect(r.success).toBe(true);
    expect(r.bill.totalAmount).toBe(75.87);
    expect(r.bill.details.paymentString).toBe(STRING);
  });

  it('a string whose cents disagree: the bill is read only in part, with no amount', () => {
    const r = ocr(withString(stringOf(9999)));
    expect(r.success).toBe(false);
    expect(r.bill).toBeUndefined();
    expect(r.partial.missingFields).toEqual(['totalAmount']);
    expect('totalAmount' in r.partial).toBe(false);
    expect(r.error).toBe('Ο λογαριασμός ΕΥΔΑΠ διαβάστηκε μερικώς (λείπει: totalAmount)');
  });

  it('what is kept of the partly read bill is everything else it read, as today', () => {
    const r = ocr(withString(stringOf(9999)));
    const full = ocr(OCR).bill;
    expect(r.partial.billingId).toBe(full.billingId);
    expect(r.partial.billingIdNormalized).toBe(full.billingIdNormalized);
    expect(r.partial.periodStart).toEqual(full.periodStart);
    expect(r.partial.periodEnd).toEqual(full.periodEnd);
    expect(r.partial.issueDate).toEqual(full.issueDate);
    expect(r.partial.dueDate).toEqual(full.dueDate);
    // the document number, as every partly read ΕΥΔΑΠ bill keeps it
    expect(r.partial.paymentCode).toBe('202699900001000203');
  });

  it('a WRONG ΠΛΗΡΩΤΕΟ against the right string: the wrong figure is nowhere in the result', () => {
    // the measured case: the label took another row's figure (24,05, the sewerage line)
    const r = ocr(payable('24,05'));
    expect(r.success).toBe(false);
    expect(amountOf(r)).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain('24.05');
  });

  it('a bill already read in part keeps no amount the string contradicts', () => {
    // the period unread as well: before AMOUNT-1 the partial kept the contradicted figure
    const noPeriod = OCR.replace(/19\/01\/2026-16\/04\/2026/g, 'ΑΑΑ');
    const r = ocr(withString(stringOf(9999), payable('24,05', noPeriod)));
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['period', 'totalAmount']);
    expect('totalAmount' in r.partial).toBe(false);
    // and with the agreeing string the partial keeps its amount, as today
    const agreeing = ocr(withString(stringOf(2405), payable('24,05', noPeriod)));
    expect(agreeing.partial.missingFields).toEqual(['period']);
    expect(agreeing.partial.totalAmount).toBe(24.05);
  });

  it('the string\'s OTHER parts do not matter: an agreeing amount in an uncorroborated string is read', () => {
    // check (iii-a), not (iii-b): the document part misread, the amount part agreeing
    const s = '2026999000010009' + STRING.slice(16);
    const r = ocr(withString(s));
    expect(r.success).toBe(true);
    expect(r.bill.totalAmount).toBe(75.87);
    // the string itself is dropped exactly as today
    expect(r.bill.warnings).toContain('payment-string-does-not-corroborate');
    expect(r.bill.details.paymentString).toBeNull();
  });

  it('a disagreeing amount in a string whose other parts all corroborate: still not read', () => {
    const r = ocr(withString(stringOf(7590)));
    expect(r.success).toBe(false);
    expect(amountOf(r)).toBeUndefined();
  });

  it('a disagreeing amount in a string whose document part is misread: still not read', () => {
    // check (iii-a), not (iii-b): a string read counts whatever its other parts say
    const s = '2026999000010009' + stringOf(9999).slice(16);
    const r = ocr(withString(s));
    expect(r.success).toBe(false);
    expect(amountOf(r)).toBeUndefined();
  });

  it('agreement is today\'s comparison, to the cent', () => {
    // 12,34 against 12,35 is a cent apart: today's comparison (≤ 0,01) keeps them in agreement
    const r1 = ocr(withString(stringOf(1235), payable('12,34')));
    expect(amountOf(r1)).toBe(12.34);
    // two cents apart: contradicted
    const r2 = ocr(withString(stringOf(1236), payable('12,34')));
    expect(r2.success).toBe(false);
    expect(amountOf(r2)).toBeUndefined();
  });
});

describe('A1 edges: «break it yourself before a reviewer does»', () => {
  it('two strings read, one agreeing and one not: the amount is read', () => {
    const text = swap(OCR, STRING, [STRING, stringOf(9999)]);
    const r = ocr(text);
    expect(r.success).toBe(true);
    expect(r.bill.totalAmount).toBe(75.87);
    // the same, the disagreeing one first
    const r2 = ocr(swap(OCR, STRING, [stringOf(9999), STRING]));
    expect(r2.success).toBe(true);
    expect(r2.bill.totalAmount).toBe(75.87);
  });

  it('the same disagreeing string read twice: not read', () => {
    const r = ocr(swap(OCR, STRING, [stringOf(9999), stringOf(9999)]));
    expect(r.success).toBe(false);
    expect(amountOf(r)).toBeUndefined();
    expect(r.partial.missingFields).toEqual(['totalAmount']);
  });

  it('the same agreeing string read twice: read', () => {
    const r = ocr(swap(OCR, STRING, [STRING, STRING]));
    expect(r.success).toBe(true);
    expect(r.bill.totalAmount).toBe(75.87);
  });

  it.each([
    ['40 digits', stringOf(9999).slice(0, 40)],
    ['42 digits', stringOf(9999) + '1'],
    ['41 digits with a letter', stringOf(9999).slice(0, 30) + 'O' + stringOf(9999).slice(31)],
    ['41 digits beside other text', `ΚΩΔ ${stringOf(9999)}`]
  ])('a string of %s is not a string read: the amount is read as today', (_n, s) => {
    const r = ocr(withString(s));
    expect(r.success).toBe(true);
    expect(r.bill.totalAmount).toBe(75.87);
  });

  it('a string split over two lines is not a string read: the amount is read', () => {
    const s = stringOf(9999);
    const r = ocr(swap(OCR, STRING, [s.slice(0, 20), s.slice(20)]));
    expect(r.success).toBe(true);
    expect(r.bill.totalAmount).toBe(75.87);
  });

  it('a string whose amount part is all zeros contradicts a non-zero amount: not read', () => {
    const r = ocr(withString(stringOf(0)));
    expect(r.success).toBe(false);
    expect(amountOf(r)).toBeUndefined();
  });

  it('an amount of 0,00 (a credit bill): agreeing string keeps the 0 as today, a disagreeing one removes it', () => {
    const agreeing = ocr(withString(stringOf(0), payable('0,00')));
    expect(agreeing.success).toBe(false);
    expect(agreeing.partial.missingFields).toEqual(['totalAmount']);
    expect(agreeing.partial.totalAmount).toBe(0);
    const disagreeing = ocr(payable('0,00'));
    expect(disagreeing.success).toBe(false);
    expect(disagreeing.partial.missingFields).toEqual(['totalAmount']);
    expect('totalAmount' in disagreeing.partial).toBe(false);
  });

  it('a payable below the period\'s charge (a credit) with the string at that payable: read', () => {
    const r = ocr(withString(stringOf(3587), payable('35,87')));
    expect(r.success).toBe(true);
    expect(r.bill.totalAmount).toBe(35.87);
    // the string carrying the period's charge instead contradicts the payable
    const r2 = ocr(payable('35,87'));
    expect(r2.success).toBe(false);
    expect(amountOf(r2)).toBeUndefined();
  });

  it('an amount above 9.999,99: an agreeing string reads it, a disagreeing one does not', () => {
    const agreeing = ocr(withString(stringOf(1234567), payable('12.345,67')));
    expect(agreeing.success).toBe(true);
    expect(agreeing.bill.totalAmount).toBe(12345.67);
    const disagreeing = ocr(withString(stringOf(1234568), payable('12.345,67')));
    expect(disagreeing.success).toBe(false);
    expect(amountOf(disagreeing)).toBeUndefined();
  });

  it('the amount unread already and a string read: the same partial as with no string', () => {
    const noAmount = swap(
      swap(OCR, 'ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 'ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) : ΑΑΑ'),
      'ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :',
      'ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) : ΑΑΑ'
    )
      .split('\n')
      .filter((l, i, all) => !(l === '75,87' && /ΑΑΑ$/.test(all[i - 1])))
      .join('\n');
    const r = ocr(noAmount);
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['totalAmount']);
    expect(r.partial).toEqual(ocr(swap(noAmount, STRING, [])).partial);
  });
});

describe('A3: nothing else changes', () => {
  it('a bill with no 41-digit string: the amount read as today, even a wrong one', () => {
    const noString = swap(payable('24,05'), STRING, []);
    const r = ocr(noString);
    expect(r.success).toBe(true);
    expect(r.bill.totalAmount).toBe(24.05);
  });

  it('a text-layer PDF (the page as ONE line): no string is read, the amount as today', () => {
    const oneLine = (t) =>
      t
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .join(' ');
    // the e-invoicing provider's line runs to the end of the page there, the string with it
    const read = (t) => {
      const r = parseEydapBill(oneLine(t), 'pdf-text');
      if (r.bill) delete r.bill.details.einvoiceProvider;
      return r;
    };
    const agreeing = read(OCR);
    const disagreeing = read(withString(stringOf(9999)));
    // the anchored PAYMENT_STRING never matches inside a line: the two read identically
    expect(disagreeing).toEqual(agreeing);
    expect(amountOf(disagreeing)).toBe(amountOf(agreeing));
  });

  it('every warning code is kept: the contradicting string still warns where the bill is read', () => {
    // two strings, one disagreeing: the bill is read and the disagreeing one is reported
    const r = ocr(swap(OCR, STRING, [stringOf(9999), STRING]));
    expect(r.bill.warnings).toContain('payment-string-does-not-corroborate');
    // the agreeing one is the payment code, as today
    expect(r.bill.paymentCode).toBe(STRING);
  });

  it('a 41-digit string on a bill that is not ΕΥΔΑΠ\'s: the ΔΕΗ reading is unchanged', () => {
    const withLine = DEH + '\n' + stringOf(9999) + '\n';
    expect(detectProvider(withLine)).toBe('deh');
    const before = parseDehBill(DEH);
    const after = parseDehBill(withLine);
    expect(amountOf(after)).toBe(amountOf(before));
    expect(after.success).toBe(before.success);
  });
});

describe('R1: the rule reads only text the recogniser read', () => {
  const pdf = (pages) => Buffer.from('%PDF' + JSON.stringify(pages), 'utf8');
  const PNG = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');
  const asPage = (t) =>
    t
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .join(' ');

  it.each([
    ['a contradicting string', withString(stringOf(9999))],
    ['a wrong ΠΛΗΡΩΤΕΟ against the right string', payable('24,05')],
    ['the same contradicting string twice', swap(OCR, STRING, [stringOf(9999), stringOf(9999)])],
    ['an amount of 0,00 against a non-zero string', payable('0,00')]
  ])('a text layer with %s: the result is today\'s, as with no source', (_n, text) => {
    const r = parseEydapBill(text, 'pdf-text');
    expect(r).toEqual(parseEydapBill(text));
  });

  it('a text layer with a contradicting 41-digit line: accepted exactly as today', () => {
    const r = parseEydapBill(withString(stringOf(9999)), 'pdf-text');
    expect(r.success).toBe(true);
    expect(r.bill.totalAmount).toBe(75.87);
    expect(r.bill.warnings).toContain('payment-string-does-not-corroborate');
    expect(r.bill.details.paymentString).toBeNull();
    expect(r.bill.paymentCode).toBe('202699900001000203');
  });

  it('a two-page digital PDF, the bill and then a page holding only a contradicting string: accepted', async () => {
    const r = await parseBillPdf(pdf([asPage(OCR), stringOf(9999)]));
    expect(r.textSource).toBe('pdf-text');
    // the page break puts the string on a line of its own: a string read
    expect(r.rawText.split('\n')).toContain(stringOf(9999));
    expect(r.success).toBe(true);
    expect(r.bill.totalAmount).toBe(75.87);
  });

  it('the same text as a photo: stopped', async () => {
    recognised = withString(stringOf(9999));
    const r = await parseBillPdf(PNG);
    expect(r.textSource).toBe('image-ocr');
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['totalAmount']);
    expect('totalAmount' in r.partial).toBe(false);
  });

  it('the same text as a scanned PDF page: stopped', async () => {
    recognised = withString(stringOf(9999));
    const r = await parseBillPdf(pdf(['']));
    expect(r.textSource).toBe('pdf-ocr');
    expect(r.success).toBe(false);
    expect('totalAmount' in r.partial).toBe(false);
  });
});
