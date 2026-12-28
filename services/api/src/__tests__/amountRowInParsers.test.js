/* eslint-env node, jest */
/**
 * AMOUNT-2: the parsers given the text AND the recogniser's boxes take a photographed bill's amount
 * from its label's own row (billparser/amountrow.ts), and nothing else changes: the text, every other
 * field, a text-layer PDF, NOVA. The ΕΥΔΑΠ page is the synthetic fixture (every figure invented); the
 * ΔΕΗ page is invented here with round figures. Boxes are invented: by default every line sits alone
 * in one column (no figure is on any label's row), and a test puts the lines it needs on a row.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OCR = fs.readFileSync(path.join(HERE, 'fixtures/eydap-ocr.synthetic.txt'), 'utf8');
const STRING = '20269990000100020000075872026060309990001';
const stringOf = (cents) => STRING.slice(0, 16) + String(cents).padStart(9, '0') + STRING.slice(25);

// the reader stands in for the recogniser: what parseBillPdf asks of it is counted
let READ = { text: '', layout: undefined };
let PAGES = [];
const calls = { ocrImage: 0, ocrImageLines: 0, rasterize: 0 };
jest.unstable_mockModule('../managers/billparser/ocr.js', () => ({
  ocrImage: async () => { calls.ocrImage++; return READ.text; },
  ocrImageLines: async (buf) => {
    calls.ocrImageLines++;
    if (READ instanceof Error) throw READ;
    const k = PAGES.length ? Number(String(buf).slice(4)) : -1;
    return k >= 0 ? PAGES[k] : READ;
  },
  rasterizePdfToImages: async () => { calls.rasterize++; return PAGES.map((_, k) => Buffer.from(`page${k}`)); },
  ocrImageWithBoxes: async () => ({ lines: [], origWidth: 0, origHeight: 0 }),
  recropAndOcr: async () => ''
}));
let PDF_TEXT = '';
jest.unstable_mockModule('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  getDocument: () => ({ promise: Promise.resolve({ numPages: 1, getPage: async () => ({ getTextContent: async () => ({ items: [{ str: PDF_TEXT }] }) }) }) })
}));
const { parseEydapBill } = await import('../managers/billparser/eydap.js');
const { parseDehBill } = await import('../managers/billparser/deh.js');
const { parseNovaBill } = await import('../managers/billparser/nova.js');
const { parseBillPdf } = await import('../managers/billparser/index.js');
const { amountRowSettings } = await import('../managers/billparser/amountrow.js');

const H = 20;
const box = (x, y, w = 140, h = H) => ({ points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] });
/**
 * Every line alone in one column (x 40, 40 px apart, half a row off the placed rows at whole
 * hundreds): no figure is right of any label, and no line of the column shares a row with a
 * placed box (R15/R16 read the previous balance's rows: a column label must not pair with one).
 */
const column = (text) => text.split('\n').map((_, i) => box(40, 40 * i + 20, 300));
/** Line index of the `n`-th (0-based) line equal to `s`. */
function at(text, s, n = 0) {
  const ix = text.split('\n').flatMap((l, i) => (l === s ? [i] : []));
  if (ix.length <= n) throw new Error(`no line «${s}» #${n}`);
  return ix[n];
}
/** The text with the `n`-th line equal to `from` replaced by `to` (one or more lines). */
function swap(text, from, to, n = 0) {
  const lines = text.split('\n');
  lines.splice(at(text, from, n), 1, ...[to].flat());
  return lines.join('\n');
}
/** A layout: the column, with `placed` lines (by [text, occurrence]) given their own boxes. */
function layoutOf(text, placed) {
  const L = column(text);
  for (const [s, n, b] of placed) L[at(text, s, n)] = b;
  return L;
}
const amountOf = (r) => (r.bill ?? r.partial ?? {}).totalAmount;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// the fixture prints «75,87» three times: the header's column (#0), the subtotal (#1), the payable (#2)
// the money box: «ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :» at (440, 3000), its own value 700 px to its right on its row
const MONEYBOX = (text, value = '75,87', n = 2) => [['ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :', 0, box(440, 3000, 150)], [value, n, box(1150, 3003, 60)]];
const SUBTOTAL = (value = '75,87', n = 1) => [['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 0, box(40, 3100, 260)], [value, n, box(700, 3102, 60)]];
const STUB = (value = '75,87€') => [['ΠΛΗΡΩΤΕΟ', 0, box(40, 3400, 120)], [value, 0, box(1200, 3401, 70)]];
// no 41-digit string: AMOUNT-1's check then says nothing, so what the label takes is what is read
const NO_STRING = swap(OCR, STRING, 'ΑΠΟΚΟΜΜΑ');

describe('ΕΥΔΑΠ «ΠΛΗΡΩΤΕΟ»: the figure on the label\'s own row', () => {
  it('the text gives another row\'s figure after the label; the boxes give its own: its own is read', () => {
    // today's reading of this text: 24,05 (the line after the label), accepted
    const text = swap(NO_STRING, '75,87', ['24,05', '75,87'], 2);
    expect(amountOf(parseEydapBill(text))).toBe(24.05);
    const layout = layoutOf(text, [...MONEYBOX(text, '75,87', 2), ['24,05', 1, box(385, 3011, 40)], ...SUBTOTAL()]);
    const r = parseEydapBill(text, 'image-ocr', layout);
    expect(r.success).toBe(true);
    expect(r.bill.totalAmount).toBe(75.87);
    expect(r.bill.chargeableAmount).toBe(75.87);
  });

  it('no print of «ΠΛΗΡΩΤΕΟ» has a figure on its row: the amount is NOT READ, the bill read only in part', () => {
    const layout = layoutOf(NO_STRING, SUBTOTAL());
    const r = parseEydapBill(NO_STRING, 'image-ocr', layout);
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toContain('totalAmount');
    expect(r.partial.totalAmount).toBeUndefined();
  });

  it('the subtotal never stands in for the payable on a page read with boxes (it does on a text alone)', () => {
    const text = swap(swap(NO_STRING, 'ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :', 'ΧΧΧ'), 'ΠΛΗΡΩΤΕΟ', 'ΧΧΧ');
    expect(amountOf(parseEydapBill(text))).toBe(75.87);
    const r = parseEydapBill(text, 'image-ocr', layoutOf(text, SUBTOTAL()));
    expect(r.success).toBe(false);
    expect(r.partial.totalAmount).toBeUndefined();
  });

  it('the money box\'s print has no figure: the NEXT print (the stub) is tried', () => {
    const r = parseEydapBill(NO_STRING, 'image-ocr', layoutOf(NO_STRING, [...STUB(), ...SUBTOTAL()]));
    expect(r.success).toBe(true);
    expect(r.bill.totalAmount).toBe(75.87);
  });

  it('a figure in the label\'s own box (within 48 characters after it) is its value, as today', () => {
    const text = swap(NO_STRING, 'ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :', 'ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) : 75,87');
    const r = parseEydapBill(text, 'image-ocr', layoutOf(text, SUBTOTAL()));
    expect(r.bill.totalAmount).toBe(75.87);
  });

  it('two figures on the money box\'s row: that print has no value; the stub\'s is read', () => {
    const text = swap(NO_STRING, '75,87', ['12,34', '75,87'], 2);
    const layout = layoutOf(text, [...MONEYBOX(text, '75,87', 2), ['12,34', 0, box(800, 3000, 60)], ...STUB(), ...SUBTOTAL()]);
    expect(parseEydapBill(text, 'image-ocr', layout).bill.totalAmount).toBe(75.87);
    const noStub = layoutOf(text, [...MONEYBOX(text, '75,87', 2), ['12,34', 0, box(800, 3000, 60)], ...SUBTOTAL()]);
    expect(parseEydapBill(text, 'image-ocr', noStub).success).toBe(false);
  });

  it('R12: the amount printed twice with DIFFERENT figures: NOT READ', () => {
    const text = swap(NO_STRING, '75,87€', '57,87€');
    const both = layoutOf(text, [...MONEYBOX(text, '75,87', 2), ...STUB('57,87€'), ...SUBTOTAL()]);
    const r = parseEydapBill(text, 'image-ocr', both);
    expect(r.success).toBe(false);
    expect(r.partial.totalAmount).toBeUndefined();
  });

  it('R12: the two prints agreeing: read; one of them giving no figure: the other decides', () => {
    const both = layoutOf(NO_STRING, [...MONEYBOX(NO_STRING, '75,87', 2), ...STUB(), ...SUBTOTAL()]);
    expect(parseEydapBill(NO_STRING, 'image-ocr', both).bill.totalAmount).toBe(75.87);
    const one = layoutOf(NO_STRING, [...STUB(), ...SUBTOTAL()]);
    expect(parseEydapBill(NO_STRING, 'image-ocr', one).bill.totalAmount).toBe(75.87);
  });

  it('R11: a figure printed with a decimal POINT, a date or a figure with a unit is not ΕΥΔΑΠ money', () => {
    for (const odd of ['75.87', '06.05', '75,87 M3']) {
      const text = swap(NO_STRING, '75,87', odd, 2);
      const r = parseEydapBill(text, 'image-ocr', layoutOf(text, [...MONEYBOX(text, odd, 0), ...SUBTOTAL()]));
      expect({ odd, read: (r.bill ?? r.partial).totalAmount }).toEqual({ odd, read: undefined });
    }
  });

  it('then AMOUNT-1: a string read whose cents disagree with the row\'s figure leaves it unread', () => {
    const text = swap(OCR, STRING, stringOf(5787));
    const r = parseEydapBill(text, 'image-ocr', layoutOf(text, [...MONEYBOX(text, '75,87', 2), ...SUBTOTAL()]));
    expect(r.success).toBe(false);
    expect(r.partial.totalAmount).toBeUndefined();
    const agree = parseEydapBill(OCR, 'image-ocr', layoutOf(OCR, [...MONEYBOX(OCR, '75,87', 2), ...SUBTOTAL()]));
    expect(agree.bill.totalAmount).toBe(75.87);
  });
});

describe('ΕΥΔΑΠ «ΜΕΡΙΚΟ ΣΥΝΟΛΟ»: the nearest figure on its row', () => {
  it('the right money box\'s figure further along the same row is not the subtotal', () => {
    const text = swap(NO_STRING, '75,87', ['75,87', '275,87'], 1);
    const layout = layoutOf(text, [...MONEYBOX(text, '75,87', 2), ...SUBTOTAL('75,87', 1), ['275,87', 0, box(1500, 3100, 70)]]);
    const r = parseEydapBill(text, 'image-ocr', layout);
    expect(r.bill.chargeableAmount).toBe(75.87);
  });

  it('nothing on its row: R10, the share is not read (not the six lines\' sum), the bill read only in part', () => {
    const r = parseEydapBill(NO_STRING, 'image-ocr', layoutOf(NO_STRING, MONEYBOX(NO_STRING, '75,87', 2)));
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toContain('totalAmount');
    expect(r.partial.totalAmount).toBeUndefined();
  });
});

describe('R10: on a page read with boxes, a share the printed subtotal does not give is not read', () => {
  // the six lines whole (their sum stands in on a text alone), or one of them gone (the payable stands in)
  const ONE_LINE_GONE = swap(NO_STRING, '7,90', 'ΧΧΧ');
  const photo = (text) => parseEydapBill(text, 'image-ocr', layoutOf(text, MONEYBOX(text, '75,87', 2)));
  it('R10: neither the lines\' sum nor the payable is the share', () => {
    for (const text of [NO_STRING, ONE_LINE_GONE]) {
      const r = photo(text);
      expect(r.success).toBe(false);
      expect(r.partial.totalAmount).toBeUndefined();
      expect(r.partial.missingFields).toEqual(['totalAmount']);
    }
  });

  it('R10 leaves a text layer as today: no subtotal label, the lines\' sum or the payable', () => {
    const noLabel = (t) => swap(t, 'ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 'ΧΧΧ');
    const sum = parseEydapBill(noLabel(NO_STRING), 'pdf-text');
    expect(sum.bill.chargeableAmount).toBe(75.87);
    expect(sum.bill.warnings).toContain('subtotal-derived-from-breakdown');
    const payable = parseEydapBill(noLabel(ONE_LINE_GONE), 'pdf-text');
    expect(payable.success).toBe(true);
    expect(payable.bill.warnings).toContain('subtotal-not-read-payable-charged');
  });

  it('R10 with the subtotal on its row: read as before', () => {
    const r = parseEydapBill(NO_STRING, 'image-ocr', layoutOf(NO_STRING, [...MONEYBOX(NO_STRING, '75,87', 2), ...SUBTOTAL()]));
    expect(r.bill.chargeableAmount).toBe(75.87);
  });
});

describe('R16: the share only by the bill\'s arithmetic (share + previous balance = payable); R15: the header\'s print', () => {
  // ΠΛΗΡΩΤΕΟ 275,87 (money box and stub), ΜΕΡΙΚΟ ΣΥΝΟΛΟ 75,87, ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ 200,00 on its own row
  // (and the stub's «ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ» 200,00 too: every print of a balance label must agree)
  const ARREARS = swap(swap(swap(swap(NO_STRING, '75,87', '275,87', 2), '75,87€', '275,87€'), 'ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', '200,00']),
    'ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', '200,00'], 1);
  // each balance row in its block's value column: the money box's (as «ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :»'s figure), the stub's
  const BALANCE = [['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 0, box(440, 3200, 150)], ['200,00', 0, box(1150, 3201, 60)],
    ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 1, box(40, 3362, 120)], ['200,00', 1, box(1200, 3363, 70)]];
  const placed = (text, extra = []) => layoutOf(text, [...MONEYBOX(text, '275,87', 0), ...STUB('275,87€'), ...SUBTOTAL(), ...extra]);

  it('share + the previous balance = the payable, each on its row: read, the share charged, the balance named', () => {
    const r = parseEydapBill(ARREARS, 'image-ocr', placed(ARREARS, BALANCE));
    expect(r.success).toBe(true);
    expect([r.bill.totalAmount, r.bill.chargeableAmount, r.bill.priorBalance]).toEqual([275.87, 75.87, 200]);
  });

  it('the previous balance not on its row: share ≠ payable with nothing to make up the difference: NOT READ', () => {
    const r = parseEydapBill(ARREARS, 'image-ocr', placed(ARREARS));
    expect(r.success).toBe(false);
    expect(r.partial.totalAmount).toBeUndefined();
    expect(r.partial.missingFields).toEqual(['totalAmount']);
  });

  it('to the cent: share + balance one cent off the payable: NOT READ', () => {
    // «ΜΕΡΙΚΟ ΣΥΝΟΛΟ» printed 75,86 (the six lines 75,87 above it: not held against it)
    const text = swap(ARREARS, '75,87', '75,86', 1);
    const r = parseEydapBill(text, 'image-ocr', layoutOf(text, [...MONEYBOX(text, '275,87', 0), ...STUB('275,87€'), ...SUBTOTAL('75,86', 0), ...BALANCE]));
    expect(r.success).toBe(false);
    expect(r.partial.totalAmount).toBeUndefined();
  });

  it('the surcharges printed too: share + balance + surcharges = payable: read', () => {
    // the surcharge's figure at the end of the text (in text order it would lend a breakdown line a figure)
    const text = `${swap(swap(ARREARS, '275,87', '277,37'), '275,87€', '277,37€')}\n1,50\n1,50`;
    const layout = layoutOf(text, [...MONEYBOX(text, '277,37', 0), ...STUB('277,37€'), ...SUBTOTAL(), ...BALANCE,
      // 3240: half a row off the column's lines, as every placed row (at 3250 it sat beside the column's
      // «ΑΠΟΧΕΤΕΥΣΗ», a left-box label, and so would place the money block: R-iv)
      ['ΑΠΟ ΠΡΟΣΑΥΞΗΣΕΙΣ/ΤΟΚΟΥΣ', 0, box(440, 3240, 150)], ['1,50', 0, box(1150, 3241, 60)],
      ['ΑΠΟ ΠΡΟΣΑΥΞΗΣΕΙΣ/ΤΟΚΟΥΣ', 1, box(40, 3380, 120)], ['1,50', 1, box(1200, 3381, 70)]]);
    const r = parseEydapBill(text, 'image-ocr', layout);
    expect([r.bill.totalAmount, r.bill.chargeableAmount]).toEqual([277.37, 75.87]);
    // the two rows closer than the tolerance (12 px, 0,6 of a height): each figure belongs to its nearer row
    const close = parseEydapBill(text, 'image-ocr', layoutOf(text, [...MONEYBOX(text, '277,37', 0), ...STUB('277,37€'), ...SUBTOTAL(), ...BALANCE,
      ['ΑΠΟ ΠΡΟΣΑΥΞΗΣΕΙΣ/ΤΟΚΟΥΣ', 0, box(440, 3212, 150)], ['1,50', 0, box(1150, 3213, 60)],
      ['ΑΠΟ ΠΡΟΣΑΥΞΗΣΕΙΣ/ΤΟΚΟΥΣ', 1, box(40, 3376, 120)], ['1,50', 1, box(1200, 3377, 70)]]));
    expect([close.bill.totalAmount, close.bill.chargeableAmount]).toEqual([277.37, 75.87]);
  });

  it('a foreign figure taken for the share (before its value on its row): the arithmetic fails: NOT READ', () => {
    const text = swap(ARREARS, 'ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', ['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', '12,34']);
    const r = parseEydapBill(text, 'image-ocr', placed(text, [...BALANCE, ['12,34', 0, box(400, 3101, 50)]]));
    expect(r.success).toBe(false);
    expect(r.partial.totalAmount).toBeUndefined();
  });

  it('the header\'s «ΠΟΣΟ ΠΛΗΡΩΜΗΣ (ΕΥΡΩ)» figure below its label is a print of the payable: agreeing read, disagreeing NOT READ', () => {
    const header = (text, v) => [['ΠΟΣΟ ΠΛΗΡΟΜΗΣ (ΕΥΡΟ)', 0, box(635, 2500, 216)], [v, 0, box(700, 2530, 66)]];
    const agree = layoutOf(NO_STRING, [...header(NO_STRING, '75,87'), ...MONEYBOX(NO_STRING), ...SUBTOTAL()]);
    expect(parseEydapBill(NO_STRING, 'image-ocr', agree).bill.totalAmount).toBe(75.87);
    const text = swap(NO_STRING, '75,87', '57,87', 0);
    const other = layoutOf(text, [...header(text, '57,87'), ...MONEYBOX(text, '75,87', 1), ...SUBTOTAL('75,87', 0)]);
    expect(parseEydapBill(text, 'image-ocr', other).success).toBe(false);
  });
});

describe('F1–F3: a confirmation is a different box, on the same page; not read is not absent', () => {
  // as in R16: ΠΛΗΡΩΤΕΟ 275,87, ΜΕΡΙΚΟ ΣΥΝΟΛΟ 75,87, ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ 200,00 (money box and stub)
  const A = swap(swap(swap(swap(NO_STRING, '75,87', '275,87', 2), '75,87€', '275,87€'), 'ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', '200,00']),
    'ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', '200,00'], 1);
  const base = (text, extra = []) => [...MONEYBOX(text, '275,87', 0), ...STUB('275,87€'), ...SUBTOTAL(), ...extra];
  const balance = (v0 = '200,00', v1 = '200,00') => [['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 0, box(440, 3200, 150)], [v0, 0, box(1150, 3201, 60)],
    ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 1, box(40, 3362, 120)], [v1, v0 === v1 ? 1 : 0, box(1200, 3363, 70)]];
  const read = (text, placed) => parseEydapBill(text, 'image-ocr', layoutOf(text, placed));
  const unread = (r) => {
    expect(r.success).toBe(false);
    expect(r.partial.totalAmount).toBeUndefined();
  };
  // THE SECOND LOOK'S WITNESS: the subtotal's own box read as the payable's figure (275,87) and one of the
  // six lines' labels misread («ΦΠΑ ΕΠ ΛΟΙΠΩΝ»: the breakdown not whole, so rule 9 cannot stand in). With
  // the balance taken for 0 the arithmetic holds (275,87 + 0) and the tenants are charged the landlord's
  // balance: only the F1 / F2 rule under test refuses these pages.
  const notWhole = (text) => swap(text, 'ΦΠΑ ΕΠΙ ΛΟΙΠΩΝ', 'ΦΠΑ ΕΠ ΛΟΙΠΩΝ');
  const crossed = (text) => notWhole(swap(text, '75,87', '275,87', 1));
  const crossedBase = (text, extra = []) => [...MONEYBOX(text, '275,87', 0), ...STUB('275,87€'), ...SUBTOTAL('275,87', 1), ...extra];

  it('F1: the balance\'s label recognised, a box in its cell that is not one amount («2OO,OO»): UNKNOWN, NOT READ', () => {
    const text = swap(swap(A, '200,00', '2OO,OO'), '200,00', '2OO,OO');
    unread(read(text, base(text, balance('2OO,OO', '2OO,OO'))));
    // the witness: never «share = payable»
    const w = crossed(text);
    unread(read(w, crossedBase(w, balance('2OO,OO', '2OO,OO'))));
  });

  it('F1: two prints of the balance that disagree (200,00 and 20,00): UNKNOWN, NOT READ', () => {
    const text = swap(A, '200,00', '20,00', 1);
    unread(read(text, base(text, balance('200,00', '20,00'))));
    // the witness: the money box's print read 0,00, the stub's 200,00
    const w = crossed(swap(A, '200,00', '0,00'));
    unread(read(w, crossedBase(w, balance('0,00', '200,00'))));
  });

  it('F1: two boxes in the balance\'s cell («200» and «,00», half read): UNKNOWN, NOT READ', () => {
    const text = `${swap(A, '200,00', '200')}\n,00`;
    unread(read(text, base(text, [...balance('200', '200,00'), [',00', 0, box(1215, 3201, 25)]])));
    // two boxes that are each one amount, the right figure first: UNKNOWN all the same
    const two = `${A}\n5,00`;
    unread(read(two, base(two, [...balance(), ['5,00', 0, box(1215, 3201, 40)]])));
    // the witness: in both prints' cells a stray «0,00» box read before the figure
    let w = crossed(A);
    w = swap(swap(w, 'ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', '0,00']), 'ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', '0,00'], 1);
    unread(read(w, crossedBase(w, [...balance(), ['0,00', 0, box(1150, 3203, 40)], ['0,00', 1, box(1200, 3364, 40)]])));
  });

  it('F2: one box taken for the subtotal AND the balance: NOT READ', () => {
    // «ΜΕΡΙΚΟ ΣΥΝΟΛΟ» and «ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ» on one row of the money box's column; one figure: 137,93 + 137,93 = 275,86
    const text = swap(swap(swap(NO_STRING, '75,87', '275,86', 2), '75,87€', '275,86€'), 'ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', '137,93']);
    unread(read(text, [...MONEYBOX(text, '275,86', 0), ...STUB('275,86€'), ['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 0, box(440, 3204, 150)],
      ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 0, box(440, 3200, 150)], ['137,93', 0, box(1150, 3200, 60)]]));
    // the stub's balance print reads 137,93 too and one of the six lines is unread: only F2 refuses it
    const w = notWhole(swap(text, 'ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', '137,93'], 1));
    unread(read(w, [...MONEYBOX(w, '275,86', 0), ...STUB('275,86€'), ['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 0, box(440, 3204, 150)],
      ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 0, box(440, 3200, 150)], ['137,93', 0, box(1150, 3200, 60)],
      ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 1, box(40, 3362, 120)], ['137,93', 1, box(1200, 3363, 70)]]));
    // the shared box at the very edge of the balance's cell (one text height of slack), outside R-iv's value columns
    // (half a short side around the money box's and the stub's figures): R-iv does not keep it from the subtotal, F2 does
    unread(read(w, [...MONEYBOX(w, '275,86', 0), ...STUB('275,86€'), ['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 0, box(440, 3204, 150)],
      ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 0, box(440, 3200, 150)], ['137,93', 0, box(1080, 3200, 55)],
      ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 1, box(40, 3362, 120)], ['137,93', 1, box(1200, 3363, 70)]]));
  });

  it('F1: a balance figure the detector did not box (its cell empty), the subtotal and the payable right: the equation fails, NOT READ', () => {
    // its label recognised, no box in its value cell: blank, 0; 75,87 + 0 ≠ 275,87
    const text = A.split('\n').filter((l) => l !== '200,00').join('\n');
    const labels = [['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 0, box(440, 3200, 150)], ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 1, box(40, 3362, 120)]];
    unread(read(text, base(text, labels)));
    // the subtotal's box misread as the payable's figure: the six lines (rule 9) refuse it. With one of them
    // unread as well, this page is ACCEPTED with the whole payable as the share: the case the commit names
    // under «still passes» (an unboxed figure is an empty cell, and ΕΥΔΑΠ prints a zero balance as one)
    const w = swap(text, '75,87', '275,87', 1);
    unread(read(w, crossedBase(w, labels)));
  });

  it('F1 (d): a label read with a 0 for an Ο («ΛΟΓΑΡΙΑΣΜ0ΥΣ») is the balance\'s label: read with it', () => {
    const text = swap(A, 'ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 'ΑΠΟ ΛΟΓΑΡΙΑΣΜ0ΥΣ');
    const placed = base(text, [['ΑΠΟ ΛΟΓΑΡΙΑΣΜ0ΥΣ', 0, box(440, 3200, 150)], ['200,00', 0, box(1150, 3201, 60)],
      ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 0, box(40, 3362, 120)], ['200,00', 1, box(1200, 3363, 70)]]);
    expect([read(text, placed).bill.totalAmount, read(text, placed).bill.chargeableAmount]).toEqual([275.87, 75.87]);
    // BOTH prints read with look-alikes (a 0, a Latin O): the balance is read from them alone
    const both = swap(text, 'ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 'ΑΠ0 ΛOΓΑΡΙΑΣΜΟΥΣ');
    const bothPlaced = (t, v) => [['ΑΠΟ ΛΟΓΑΡΙΑΣΜ0ΥΣ', 0, box(440, 3200, 150)], [v, 0, box(1150, 3201, 60)],
      ['ΑΠ0 ΛOΓΑΡΙΑΣΜΟΥΣ', 0, box(40, 3362, 120)], [v, 1, box(1200, 3363, 70)]];
    const r = read(both, base(both, bothPlaced(both, '200,00')));
    expect([r.bill.totalAmount, r.bill.chargeableAmount]).toEqual([275.87, 75.87]);
    // the witness: both look-alike labels recognised, their figure not read: never «share = payable»
    const w = crossed(swap(swap(both, '200,00', '2OO,OO'), '200,00', '2OO,OO'));
    unread(read(w, crossedBase(w, bothPlaced(w, '2OO,OO'))));
    // and so the subtotal taken from the payable's figure (275,87) does not pass with the balance read
    const wrong = swap(text, '75,87', '275,87', 1);
    unread(read(wrong, [...MONEYBOX(wrong, '275,87', 0), ...STUB('275,87€'), ...SUBTOTAL('275,87', 1), ...placed.slice(6)]));
  });

  it('F1: a box of ANOTHER column on the balance\'s row is neither its figure nor a doubt: read', () => {
    const text = `${A}\n99,99`;
    const r = read(text, base(text, [...balance(), ['99,99', 0, box(700, 3201, 60)]]));
    expect([r.bill.totalAmount, r.bill.chargeableAmount]).toEqual([275.87, 75.87]);
  });

  it('F1: a figure in the cell of a label outside the arithmetic (ΠΙΣΤΩΤΙΚΟ): NOT READ', () => {
    const text = `${A}\n5,00`;
    unread(read(text, base(text, [...balance(), ['ΠΙΣΤΩΤΙΚΟ', 0, box(440, 3250, 150)], ['5,00', 0, box(1150, 3251, 60)]])));
    // its row half a row off the column's lines (at 3250 it sat beside the column's «ΑΠΟΧΕΤΕΥΣΗ»: R-iv refused too)
    unread(read(text, base(text, [...balance(), ['ΠΙΣΤΩΤΙΚΟ', 0, box(440, 3240, 150)], ['5,00', 0, box(1150, 3241, 60)]])));
  });

  it('F2: the subtotal\'s figure IS the payable\'s box (one box for both labels): NOT READ', () => {
    const text = swap(NO_STRING, 'ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 'ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :');
    // «ΜΕΡΙΚΟ ΣΥΝΟΛΟ» on the money box's row: its nearest figure is the payable's own box
    unread(read(text, [...MONEYBOX(text), ['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 0, box(200, 3002, 200)]]));
    // (there R-iv refuses too: «ΜΕΡΙΚΟ ΣΥΝΟΛΟ» ends before «ΠΛΗΡΩΤΕΟ(ΕΥΡΩ)» on its row.) The header's print, a payable box
    // outside the money block's column: its row's nearest figure; only F2 refuses it
    unread(read(text, [['ΠΟΣΟ ΠΛΗΡΟΜΗΣ (ΕΥΡΟ)', 0, box(635, 2500, 216)], ['75,87', 0, box(700, 2530, 66)], ...MONEYBOX(text),
      ['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 0, box(300, 2528, 200)]]));
  });

  it('F2: one ΔΕΗ box reached by the row and by the column is one source: strict NOT READ', () => {
    // «*100,00€» right of «Συνολικό ποσό πληρωμής» and under «ΠΟΣΟ ΠΛΗΡΩΜΗΣ» placed above it
    const r = parseDehBill(DEH, layoutOf(DEH, [ROWLABEL, ['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', 0, box(1580, 2960, 160)], ['*100,00€', 1, box(1600, 3001, 90)]]));
    expect(r.success).toBe(false);
  });

  it('F2: two ΔΕΗ labels reaching one box are one source: strict NOT READ', () => {
    const text = `${DEH}\nΣυνολικό ποσό πληρωμής`;
    const r = parseDehBill(text, layoutOf(text, [ROWLABEL, ['Συνολικό ποσό πληρωμής', 1, box(42, 3006, 260)], ['*100,00€', 1, box(1600, 3001, 90)], COLLABEL]));
    expect(r.success).toBe(false);
  });

  it('F3: another page neither confirms nor contradicts: ΔΕΗ page 2\'s print or code does not confirm page 1\'s lone print', () => {
    const p1 = DEH.split('\n'), two = [...p1, '--- PAGE BREAK ---', 'Συνολικό ποσό πληρωμής', '*100,00€', 'RF18000000000000000000', '000000100,00 7'];
    const L = layoutOf(p1.join('\n'), [ROWLABEL, ['*100,00€', 1, box(1600, 3001, 90)], COLLABEL]).map((b) => (b ? { ...b, page: 0 } : b));
    const P2 = [null, { ...box(40, 100, 260), page: 1 }, { ...box(1600, 101, 90), page: 1 }, { ...box(240, 500, 220), page: 1 }, { ...box(240, 525, 140), page: 1 }];
    expect(parseDehBill(two.join('\n'), [...L, ...P2]).success).toBe(false);
  });

  it('F3: the bill is the document\'s FIRST: page 1 unconfirmed and page 2 a whole second ΔΕΗ bill: read in part; page 1 confirmed: page 1\'s figure', () => {
    const p1 = DEH.split('\n');
    const second = ['--- PAGE BREAK ---', 'Συνολικό ποσό πληρωμής', '*214,00€', 'RF18000000000000000000', '000000214,00 7'];
    const P2 = [null, { ...box(40, 100, 260), page: 1 }, { ...box(1600, 101, 90), page: 1 }, { ...box(240, 500, 220), page: 1 }, { ...box(240, 525, 140), page: 1 }];
    // page 1: its labels, no figure found for them (the first SOURCE found is page 2's)
    const lone = layoutOf(p1.join('\n'), [ROWLABEL, COLLABEL]).map((b) => (b ? { ...b, page: 0 } : b));
    expect(parseDehBill([...p1, ...second].join('\n'), [...lone, ...P2]).success).toBe(false);
    const both = layoutOf(p1.join('\n'), [ROWLABEL, ['*100,00€', 1, box(1600, 3001, 90)], COLLABEL, ['*100,00€', 0, box(260, 335, 110)]]).map((b) => (b ? { ...b, page: 0 } : b));
    expect(parseDehBill([...p1, ...second].join('\n'), [...both, ...P2]).bill.totalAmount).toBe(100);
  });

  it('F3: the bill is the document\'s FIRST: ΕΥΔΑΠ page 1 unconfirmed and page 2 a whole second bill: read in part', () => {
    // page 1: «ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :» with no figure found on its row (the first SOURCE found is page 2's)
    const p1 = layoutOf(A, [['ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :', 0, box(440, 3000, 150)], ...SUBTOTAL()]).map((b) => (b ? { ...b, page: 0 } : b));
    const second = ['--- PAGE BREAK ---', 'ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :', '75,87', 'ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', '75,87'];
    const P2 = [null, { ...box(440, 100, 150), page: 1 }, { ...box(1150, 103, 60), page: 1 }, { ...box(40, 200, 260), page: 1 }, { ...box(700, 202, 60), page: 1 }];
    const r = parseEydapBill([A, ...second].join('\n'), 'pdf-ocr', [...p1, ...P2]);
    expect(r.success).toBe(false);
    expect(r.partial.totalAmount).toBeUndefined();
  });

  it('F1: in a balance cell only, a figure printed with a dot («200.00», «0.00») is that figure; «1.234.56» is not', () => {
    const dot = swap(swap(A, '200,00', '200.00'), '200,00', '200.00');
    const r = read(dot, base(dot, balance('200.00', '200.00')));
    expect([r.bill.totalAmount, r.bill.chargeableAmount]).toEqual([275.87, 75.87]);
    const zero = swap(swap(swap(swap(A, '200,00', '0.00'), '200,00', '0.00'), '275,87', '75,87'), '275,87€', '75,87€');
    const z = read(zero, [...MONEYBOX(zero, '75,87', 2), ...STUB('75,87€'), ...SUBTOTAL(), ...balance('0.00', '0.00')]);
    expect([z.bill.totalAmount, z.bill.chargeableAmount]).toEqual([75.87, 75.87]);
    const odd = swap(swap(A, '200,00', '1.234.56'), '200,00', '1.234.56');
    unread(read(odd, base(odd, balance('1.234.56', '1.234.56'))));
  });

  it('F3: ΕΥΔΑΠ: a string on another page whose cents disagree does not refuse this page\'s confirmed amount', () => {
    const placed = layoutOf(A, base(A, balance())).map((b) => (b ? { ...b, page: 0 } : b));
    const text = `${A}\n--- PAGE BREAK ---\n${stringOf(12345)}`;
    const r = parseEydapBill(text, 'pdf-ocr', [...placed, null, { ...box(40, 100, 430), page: 1 }]);
    expect([r.bill.totalAmount, r.bill.chargeableAmount]).toEqual([275.87, 75.87]);
  });

  it('F3: ΔΕΗ: an amount code that is NOT under the RF (another document\'s) is not a source', () => {
    const text = swap(DEH, 'ΕΞΟΦΛΗΣΗ ΕΩΣ', ['ΕΞΟΦΛΗΣΗ ΕΩΣ', 'RF18000000000000000000', 'ΑΛΛΟ ΠΑΡΑΣΤΑΤΙΚΟ', '000000100,00 7']);
    const r = parseDehBill(text, layoutOf(text, [ROWLABEL, ['*100,00€', 1, box(1600, 3001, 90)], COLLABEL,
      ['RF18000000000000000000', 0, box(240, 500, 220)], ['ΑΛΛΟ ΠΑΡΑΣΤΑΤΙΚΟ', 0, box(900, 1500, 200)], ['000000100,00 7', 0, box(900, 1530, 140)],
      ['*100,00€', 0, box(1500, 2000, 90)]]));
    expect(r.success).toBe(false);
  });
});

describe('R13: the share against the payable, and the six lines only on the LOWER side', () => {
  it('a share above the payable, both on their rows: NOT READ on a page read with boxes; a text alone as today', () => {
    // the payable printed 55,87 (money box and stub), the subtotal 75,87, the six lines 75,87
    const text = swap(swap(NO_STRING, '75,87', '55,87', 2), '75,87€', '55,87€');
    const r = parseEydapBill(text, 'image-ocr', layoutOf(text, [...MONEYBOX(text, '55,87', 0), ...STUB('55,87€'), ...SUBTOTAL()]));
    expect(r.success).toBe(false);
    expect(r.partial.totalAmount).toBeUndefined();
    expect(parseEydapBill(text)).toEqual(parseEydapBill(text, 'image-ocr', null));
  });

  it('a share equal to or below the payable: read', () => {
    const r = parseEydapBill(NO_STRING, 'image-ocr', layoutOf(NO_STRING, [...MONEYBOX(NO_STRING), ...STUB(), ...SUBTOTAL()]));
    expect([r.bill.totalAmount, r.bill.chargeableAmount]).toEqual([75.87, 75.87]);
  });

  it('six lines summing HIGHER than the printed subtotal are not held against it: read, warned, when the bill\'s arithmetic holds', () => {
    // the subtotal and the payable printed 55,87, the six lines 75,87 (one of them misread)
    const text = swap(swap(swap(NO_STRING, '75,87', '55,87', 1), '75,87', '55,87', 1), '75,87€', '55,87€');
    const r = parseEydapBill(text, 'image-ocr', layoutOf(text, [...MONEYBOX(text, '55,87', 0), ...STUB('55,87€'), ...SUBTOTAL('55,87', 0)]));
    expect(r.success).toBe(true);
    expect([r.bill.totalAmount, r.bill.chargeableAmount]).toEqual([55.87, 55.87]);
    expect(r.bill.warnings).toContain('breakdown-exceeds-subtotal');
  });
});

describe('rule 9: the six lines override the printed subtotal ON A PAGE READ WITH BOXES', () => {
  // the printed ΜΕΡΙΚΟ ΣΥΝΟΛΟ 95,87 (and the payable, and its string) against six lines summing to 75,87
  const MISMATCH = swap(swap(swap(OCR, '75,87', '95,87', 1), '75,87', '95,87', 1), STRING, stringOf(9587));
  const layout = () => layoutOf(MISMATCH, [...MONEYBOX(MISMATCH, '95,87', 1), ...SUBTOTAL('95,87', 0)]);
  it('the owner\'s answer (built in, no setting): the chargeable is not read, the bill read only in part', () => {
    const r = parseEydapBill(MISMATCH, 'image-ocr', layout());
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toContain('totalAmount');
    expect(r.partial.totalAmount).toBeUndefined();
  });

  it('a text alone (a text-layer PDF) keeps «charge the lower»', () => {
    const r = parseEydapBill(MISMATCH, 'pdf-text');
    expect(r.success).toBe(true);
    expect(r.bill.chargeableAmount).toBe(75.87);
  });
});

// ── R-iv: the REAL bill's layout (measured on one real ΕΥΔΑΠ photo, every value invented) ──
// Two boxes side by side, rows level: the left box («ΤΡΕΧΩΝ ΛΟΓΑΡΙΑΣΜΟΣ»: six lines, labels from 0,07 of the width,
// figures ending at 0,49) and the money block («ΠΡΟΗΓΟΥΜΕΝΕΣ ΟΦΕΙΛΕΣ»: six rows, labels from 0,52, cells ending at
// 0,91, a zero printed as an EMPTY cell); «ΜΕΡΙΚΟ ΣΥΝΟΛΟ» and «ΠΛΗΡΩΤΕΟ(ΕΥΡΩ)» on ONE row; the header's
// «ΠΟΣΟ ΠΛΗΡΩΜΗΣ (ΕΥΡΩ)» with its figure below; the stub prints «ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ» and «ΑΠΟ ΠΡΟΣΑΥΞΗΣΕΙΣ»
// again (from 0,61) and «ΠΛΗΡΩΤΕΟ» in a small box, its figure below. Fractions of a 1700 x 2600 page.
function realPage({ balance = '200,00', payable = '275,87', subtotal = '75,87', drop = [], stubOneBox = false } = {}) {
  const PW = 1700, PH = 2600, h = 43;
  const rows = [0.4027, 0.4188, 0.4349, 0.4503, 0.4658, 0.4819];
  const six = [['ΣΥΝΟΛΟ ΤΙΜΗΜΑΤΟΣ', '32,06'], ['ΠΑΓΙΟ ΤΕΛΟΣ', '7,90'], ['ΠΕΡΙΒΑΛΛ. ΤΕΛΟΣ', '0,02'], ['ΑΠΟΧΕΤΕΥΣΗ', '24,05'],
    ['ΦΠΑ ΕΠΙ ΤΙΜΗΜΑΤΟΣ', '4,17'], ['ΦΠΑ ΕΠΙ ΛΟΙΠΩΝ', '7,67']];
  const block = ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 'ΑΠΟ ΠΡΟΣΑΥΞΗΣΕΙΣ/ΤΟΚΟΥΣ', 'ΑΠΟ ΑΛΛΗ ΑΙΤΙΑ', 'ΠΙΣΤΩΤΙΚΟ', 'ΠΡΟΗΓ.ΚΕΡΜΑΤΑ', 'ΥΠΕΡ ΤΡΙΤΩΝ ΧΡΕΩΣΕΙΣ'];
  const at = (t, x0, y, w) => [t, x0 * PW, y * PH, w * PW];
  const figAt = (t, x1, y) => [t, x1 * PW - 14 * t.length, y * PH, 14 * t.length];
  const L = [
    at('A99E77001', 0.62, 0.06, 0.09), at('ΠΟΣΟ ΠΛΗΡΩΜΗΣ (ΕΥΡΩ)', 0.254, 0.121, 0.165), at(payable, 0.29, 0.148, 0.05),
    at('ΠΕΡΙΟΔΟΣ ΚΑΤΑΝΑΛΩΣΗΣ', 0.462, 0.121, 0.17), at('19/01/2026-16/04/2026', 0.462, 0.148, 0.15),
    at('ΤΡΕΧΩΝ ΛΟΓΑΡΙΑΣΜΟΣ (ΕΥΡΩ)', 0.07, 0.381, 0.216), at('ΠΡΟΗΓΟΥΜΕΝΕΣ ΟΦΕΙΛΕΣ (ΕΥΡΩ)', 0.516, 0.381, 0.232),
    ...rows.flatMap((y, r) => [at(six[r][0], 0.073, y, 0.16), figAt(six[r][1], 0.49, y), at(block[r], 0.516, y, 0.17),
      ...(r === 0 && balance ? [figAt(balance, 0.91, y)] : [])]),
    at('ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 0.069, 0.5076, 0.228), figAt(subtotal, 0.49, 0.5076),
    at('ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :', 0.516, 0.5076, 0.164), figAt(payable, 0.91, 0.5076),
    at('ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', 0.608, 0.7745, 0.152), ...(balance ? [figAt(balance, 0.91, 0.7745)] : []),
    at('ΑΠΟ ΠΡΟΣΑΥΞΗΣΕΙΣ/ΤΟΚΟΥΣ', 0.608, 0.7898, 0.211),
    ...(stubOneBox ? [at(`ΠΛΗΡΩΤΕΟ ${payable}€`, 0.613, 0.8207, 0.15)] : [at('ΠΛΗΡΩΤΕΟ', 0.613, 0.8207, 0.078), at(`${payable}€`, 0.613, 0.8471, 0.06)])
  ];
  // a patch of blur: the boxes `drop` names ([text, occurrence]) are not boxed at all
  const seen = {};
  const kept = L.filter(([t]) => { seen[t] = (seen[t] ?? -1) + 1; return !drop.some(([d, n = 0]) => d === t && n === seen[t]); });
  kept.sort((a, b) => a[2] - b[2] || a[1] - b[1]);
  return { text: kept.map(([t]) => t).join('\n'), layout: kept.map(([, x, y, w]) => box(Math.round(x), Math.round(y - h / 2), Math.round(w), h)) };
}

describe('R-iv: the subtotal is a figure of the LEFT box, never of the money block beside it (the real bill\'s layout)', () => {
  const parse = (p) => parseEydapBill(p.text, 'image-ocr', p.layout);
  const unread = (r) => {
    expect(r.success).toBe(false);
    expect(r.partial.totalAmount).toBeUndefined();
  };

  it('a page with a previous balance, all read: accepted, the share = the subtotal, the balance named', () => {
    const r = parse(realPage());
    expect([r.bill.totalAmount, r.bill.chargeableAmount, r.bill.priorBalance]).toEqual([275.87, 75.87, 200]);
  });

  it('a clean zero-balance page (every cell of the block empty): accepted, the share = the payable; no cell takes a figure of the left box', () => {
    // the mirror of R-iv: each empty cell has the left box's figure of its row BEFORE its label, never in it
    const r = parse(realPage({ balance: null, payable: '75,87' }));
    expect([r.bill.totalAmount, r.bill.chargeableAmount]).toEqual([75.87, 75.87]);
  });

  it('the witness of the blur: the share NOT READ, never «share = payable»', () => {
    // a patch over «ΜΕΡΙΚΟ ΣΥΝΟΛΟ»'s figure, «ΠΛΗΡΩΤΕΟ(ΕΥΡΩ)» and the last of the six lines; the stub's
    // «ΠΛΗΡΩΤΕΟ 275,87€» read as ONE box (the payable's print that bounds the balance's cells: in its column
    // every cell is empty, the balance 0). Without R-iv the subtotal's row reaches the money box's 275,87 and
    // 275,87 + 0 = 275,87 confirms it: the tenants would be charged the landlord's 200,00.
    unread(parse(realPage({ stubOneBox: true, drop: [['75,87'], ['ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :'], ['7,67']] })));
  });

  it('the subtotal\'s own figure lost and the payable\'s on its row: NOT READ', () => {
    unread(parse(realPage({ drop: [['75,87']] })));
    unread(parse(realPage({ balance: null, payable: '75,87', drop: [['75,87', 1]] })));
  });

  it('R-iv\'s value column: a figure in the column «ΠΛΗΡΩΤΕΟ» was read from, on the subtotal\'s row, is not the subtotal', () => {
    // the tests' own layout (no block label beside the left box, so only the column places the block): the
    // subtotal's own figure lost, a 275,87 box on its row in the money box's column, one of the six lines unread
    const A = swap(swap(swap(swap(NO_STRING, '75,87', '275,87', 2), '75,87€', '275,87€'), 'ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', '200,00']),
      'ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', ['ΑΠΟ ΛΟΓΑΡΙΑΣΜΟΥΣ', '200,00'], 1);
    const text = swap(swap(A, '75,87', '275,87', 1), 'ΦΠΑ ΕΠΙ ΛΟΙΠΩΝ', 'ΦΠΑ ΕΠ ΛΟΙΠΩΝ');
    const layout = layoutOf(text, [...MONEYBOX(text, '275,87', 0), ...STUB('275,87€'),
      ['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 0, box(40, 3100, 260)], ['275,87', 1, box(1160, 3102, 60)]]);
    unread(parseEydapBill(text, 'image-ocr', layout));
  });
});

// ── ΔΕΗ: an invented bill, round figures ──
const DEH = [
  'ΔΕΗ Α.Ε.', 'ΔΟΚΙΜΗ ΑΛΦΑ', 'ΟΔΟΣ ΑΛΦΑ 1', 'ΠΟΣΟ ΠΛΗΡΩΜΗΣ', 'ΕΞΟΦΛΗΣΗ ΕΩΣ', '*100,00€', '15/07/2026',
  'Αριθμός παροχής', '9 99977001-016', 'Περίοδος κατανάλωσης 09/05/2026 - 09/06/2026',
  'Χρεώσεις προμήθειας ΔΕΗ', '60,00€', 'Ρυθμιζόμενες χρεώσεις', 'Συνολικό ποσό πληρωμής', '40,00€', '*100,00€'
].join('\n');
const ROWLABEL = ['Συνολικό ποσό πληρωμής', 0, box(40, 3000, 260)];
const COLLABEL = ['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', 0, box(240, 300, 160)];

describe('ΔΕΗ «Συνολικό ποσό πληρωμής»: its row, else the «ΠΟΣΟ ΠΛΗΡΩΜΗΣ» column', () => {
  it('today\'s text takes the row above\'s 40,00; the boxes put «*100,00€» on the label\'s row', () => {
    expect(parseDehBill(DEH).bill.totalAmount).toBe(40);
    const r = parseDehBill(DEH, layoutOf(DEH, [ROWLABEL, ['*100,00€', 1, box(1600, 3001, 90)], ['40,00€', 0, box(1600, 2985, 60)]]));
    // 40,00€ is 0,75 off the row and 100,00 0,05: the total takes the closest, alone by more than 0,5
    expect(r.bill.totalAmount).toBe(100);
  });

  it('no figure on the row, the «*x€» box under «ΠΟΣΟ ΠΛΗΡΩΜΗΣ» alone: R15 strict (as built) NOT READ; lenient: read', () => {
    const layout = layoutOf(DEH, [ROWLABEL, COLLABEL, ['*100,00€', 0, box(260, 335, 110)]]);
    const strict = parseDehBill(DEH, layout);
    expect(strict.success).toBe(false);
    expect(strict.partial.missingFields).toEqual(['totalAmount']);
    expect(strict.partial.totalAmount).toBeUndefined();
    amountRowSettings.dehAmountNeedsSecondSource = false;
    try {
      expect(parseDehBill(DEH, layout).bill.totalAmount).toBe(100);
    } finally {
      amountRowSettings.dehAmountNeedsSecondSource = true;
    }
  });

  it('neither: NOT READ (never the first «*x€» anywhere), the partly read card', () => {
    const r = parseDehBill(DEH, layoutOf(DEH, [ROWLABEL, COLLABEL]));
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['totalAmount']);
    expect(r.partial.totalAmount).toBeUndefined();
    expect(r.partial.billingId).toBe('9 99977001-016');
  });

  it('a figure in the label\'s own box after it is its value', () => {
    const text = swap(DEH, 'Συνολικό ποσό πληρωμής', 'Συνολικό ποσό πληρωμής *100,00€');
    expect(parseDehBill(text, layoutOf(text, [['Συνολικό ποσό πληρωμής *100,00€', 0, box(40, 3000, 400)]])).bill.totalAmount).toBe(100);
  });

  it('R12: the row\'s print and the column\'s must agree: «*100,00€» on the row and «*10,00€» under «ΠΟΣΟ ΠΛΗΡΩΜΗΣ»: NOT READ', () => {
    const text = swap(DEH, '*100,00€', '*10,00€', 0);
    const r = parseDehBill(text, layoutOf(text, [ROWLABEL, ['*100,00€', 0, box(1600, 3001, 90)], COLLABEL, ['*10,00€', 0, box(260, 335, 110)]]));
    expect(r.success).toBe(false);
    expect(r.partial.missingFields).toEqual(['totalAmount']);
    const same = parseDehBill(DEH, layoutOf(DEH, [ROWLABEL, ['*100,00€', 1, box(1600, 3001, 90)], COLLABEL, ['*100,00€', 0, box(260, 335, 110)]]));
    expect(same.bill.totalAmount).toBe(100);
  });

  it('R11: ΔΕΗ money is «*x€»: a figure without the star or the euro on the row is not a print of the total', () => {
    // the column's «*100,00€» stands alone then: strict (as built) not read; were the row's figure
    // taken, the two prints would agree and the total would be read
    for (const odd of ['100,00€', '*100,00']) {
      const text = swap(DEH, '*100,00€', odd, 1);
      const r = parseDehBill(text, layoutOf(text, [ROWLABEL, [odd, 0, box(1600, 3001, 90)], COLLABEL, ['*100,00€', 0, box(260, 335, 110)]]));
      expect({ odd, read: (r.bill ?? r.partial).totalAmount }).toEqual({ odd, read: undefined });
    }
  });

  it('two «*x€» on the label\'s row: not read from the row; the column alone: strict NOT READ, lenient read', () => {
    const text = `${DEH}\n*12,34€`;
    const layout = layoutOf(text, [ROWLABEL, ['*100,00€', 1, box(1600, 3001, 90)], ['*12,34€', 0, box(900, 3002, 70)], COLLABEL, ['*100,00€', 0, box(260, 335, 110)]]);
    expect(parseDehBill(text, layout).success).toBe(false);
    amountRowSettings.dehAmountNeedsSecondSource = false;
    try {
      expect(parseDehBill(text, layout).bill.totalAmount).toBe(100);
    } finally {
      amountRowSettings.dehAmountNeedsSecondSource = true;
    }
  });

  it('R15: the row\'s print and the column\'s agreeing: read in both settings', () => {
    const layout = layoutOf(DEH, [ROWLABEL, ['*100,00€', 1, box(1600, 3001, 90)], COLLABEL, ['*100,00€', 0, box(260, 335, 110)]]);
    for (const strict of [true, false]) {
      amountRowSettings.dehAmountNeedsSecondSource = strict;
      try {
        expect(parseDehBill(DEH, layout).bill.totalAmount).toBe(100);
      } finally {
        amountRowSettings.dehAmountNeedsSecondSource = true;
      }
    }
  });

  it('R15: the amount code under the RF is a source in both settings: agreeing, it confirms one print; disagreeing, not read', () => {
    // the code printed UNDER the RF, as the bill prints it
    const withCode = (c) => swap(DEH, 'ΕΞΟΦΛΗΣΗ ΕΩΣ', ['ΕΞΟΦΛΗΣΗ ΕΩΣ', 'RF18000000000000000000', c]);
    const one = (text, c) => layoutOf(text, [ROWLABEL, ['*100,00€', 1, box(1600, 3001, 90)], COLLABEL,
      ['RF18000000000000000000', 0, box(240, 500, 220)], [c, 0, box(240, 525, 140)]]);
    for (const strict of [true, false]) {
      amountRowSettings.dehAmountNeedsSecondSource = strict;
      try {
        const agree = withCode('000000100,00 7');
        expect(parseDehBill(agree, one(agree, '000000100,00 7')).bill.totalAmount).toBe(100);
        const other = withCode('000000010,00 7');
        expect(parseDehBill(other, one(other, '000000010,00 7')).success).toBe(false);
      } finally {
        amountRowSettings.dehAmountNeedsSecondSource = true;
      }
    }
  });

  it('R17: a «*x€» on the «ΠΟΣΟ ΠΛΗΡΩΜΗΣ» label\'s own row is not its column print', () => {
    const text = `${DEH}\n*12,34€`;
    // the row print 100,00; a stamp «*12,34€» beside «ΠΟΣΟ ΠΛΗΡΩΜΗΣ», on its row, overlapping its span
    const layout = layoutOf(text, [ROWLABEL, ['*100,00€', 1, box(1600, 3001, 90)], COLLABEL, ['*12,34€', 0, box(330, 303, 70)], ['*100,00€', 0, box(260, 335, 110)]]);
    expect(parseDehBill(text, layout).bill.totalAmount).toBe(100);
  });
});

describe('scope: only pages read with boxes; nothing else changes', () => {
  it('a text alone (no layout handed over, or null): today\'s reading, field for field', () => {
    const text = swap(NO_STRING, '75,87', ['24,05', '75,87'], 2);
    const today = parseEydapBill(text);
    for (const layout of [undefined, null]) expect(parseEydapBill(text, 'image-ocr', layout)).toEqual(today);
    expect(parseDehBill(DEH, null)).toEqual(parseDehBill(DEH));
  });

  it('R14: a layout handed over but unusable (wrong length, no usable box): the amounts NOT READ, never text order', () => {
    const text = swap(NO_STRING, '75,87', ['24,05', '75,87'], 2);
    for (const layout of [[box(1, 1)], text.split('\n').map(() => null), text.split('\n').map(() => ({})), []]) {
      const r = parseEydapBill(text, 'image-ocr', layout);
      expect(r.success).toBe(false);
      expect(r.partial.totalAmount).toBeUndefined();
    }
    for (const layout of [[box(1, 1)], DEH.split('\n').map(() => null)]) {
      const d = parseDehBill(DEH, layout);
      expect(d.success).toBe(false);
      expect(d.partial.missingFields).toEqual(['totalAmount']);
    }
  });

  it('every field but the amounts is today\'s on a page read with boxes', () => {
    const text = swap(NO_STRING, '75,87', ['24,05', '75,87'], 2);
    const a = parseEydapBill(text).bill;
    const b = parseEydapBill(text, 'image-ocr', layoutOf(text, [...MONEYBOX(text, '75,87', 2), ...SUBTOTAL()])).bill;
    const drop = ({ totalAmount: _t, chargeableAmount: _c, priorBalance: _p, warnings: _w, ...rest }) => rest;
    expect(drop(b)).toEqual(drop(a));
  });
});

describe('the route: parseBillPdf hands the boxes over for a photo and each scanned page, and only there', () => {
  beforeEach(() => { PAGES = []; for (const k of Object.keys(calls)) calls[k] = 0; });
  const text = swap(NO_STRING, '75,87', ['24,05', '75,87'], 2);
  const layout = () => layoutOf(text, [...MONEYBOX(text, '75,87', 2), ...SUBTOTAL()]);

  it('a photo: read ONCE; today\'s figure is kept only when its boxes agree, its text is today\'s to the character', async () => {
    // AMOUNT-G: in text order today's reader takes «24,05», the row's figure is 75,87: not kept, not read
    READ = { text, layout: layout() };
    const r = await parseBillPdf(PNG);
    expect(calls).toEqual({ ocrImage: 0, ocrImageLines: 1, rasterize: 0 });
    expect(r.success).toBe(false);
    expect(amountOf(r)).toBeUndefined();
    expect(r.partial.missingFields).toEqual(['totalAmount']);
    expect(r.rawText).toBe(text);
    expect(r.textSource).toBe('image-ocr');
    // the same page without the stray figure: both readers take 75,87, today's reading is kept whole
    READ = { text: NO_STRING, layout: layoutOf(NO_STRING, [...MONEYBOX(NO_STRING, '75,87', 2), ...SUBTOTAL()]) };
    const kept = await parseBillPdf(PNG);
    expect(kept.bill.totalAmount).toBe(75.87);
    const { rawText, textSource: _source, ...rest } = kept;
    expect(rest).toEqual({ ...parseEydapBill(rawText, 'image-ocr'), detectedProvider: 'eydap' });
  });

  it('a scanned PDF of two pages: the boxes of each page, a figure of ANOTHER page never on the row', async () => {
    PDF_TEXT = '';
    // page 1: a figure exactly where page 2's money-box value sits (and far, in text order, from
    // the next page's labels: the text path's own look-behind reaches four lines back)
    const p1 = { text: ['ΣΕΛΙΔΑ ΔΟΚΙΜΗΣ', '75,87', 'ΑΛΦΑ', 'ΒΗΤΑ', 'ΓΑΜΑ', 'ΔΕΛΤΑ', 'ΕΨΙΛΟΝ'].join('\n'),
      layout: [box(40, 40, 300), box(1150, 3003, 60), ...[1, 2, 3, 4, 5].map((k) => box(40, 40 + 40 * k, 300))] };
    const p2 = { text, layout: layoutOf(text, SUBTOTAL()) };
    p2.layout[at(text, 'ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :')] = box(440, 3000, 150);
    PAGES = [p1, p2];
    const r = await parseBillPdf(Buffer.from('%PDF-1.4 scanned'));
    expect(r.textSource).toBe('pdf-ocr');
    expect(calls).toEqual({ ocrImage: 0, ocrImageLines: 2, rasterize: 1 });
    expect(r.success).toBe(false);
    expect((r.partial ?? {}).totalAmount).toBeUndefined();
    // AMOUNT-G: the same page 2 with its figures on their rows, and no stray figure for today's reader
    PAGES = [p1, { text: NO_STRING, layout: layoutOf(NO_STRING, [...MONEYBOX(NO_STRING, '75,87', 2), ...SUBTOTAL()]) }];
    expect((await parseBillPdf(Buffer.from('%PDF-1.4 scanned'))).bill.totalAmount).toBe(75.87);
  });

  it('a text-layer PDF: no reader asked, today\'s reading (the figure after the label)', async () => {
    PDF_TEXT = text;
    const r = await parseBillPdf(Buffer.from('%PDF-1.4 text'));
    expect(r.textSource).toBe('pdf-text');
    expect(calls).toEqual({ ocrImage: 0, ocrImageLines: 0, rasterize: 0 });
    expect(amountOf(r)).toBe(24.05);
    const { rawText, textSource: _source, ...rest } = r;
    expect(rest).toEqual(parseEydapBill(rawText, 'pdf-text'));
  });

  it('NOVA, given boxes: exactly its text-only reading', async () => {
    const NOVA = [
      'NOVA TELECOMMUNICATIONS', 'Αριθμός Σύμβασης:', '99900027', 'Συνολικό ποσό', 'πληρωμής', '40,00 €'
    ].join('\n');
    READ = { text: NOVA, layout: NOVA.split('\n').map((_, i) => box(40 + 600 * (i % 2), 40 * Math.floor(i / 2), 300)) };
    const r = await parseBillPdf(PNG);
    const t = parseNovaBill(NOVA);
    expect(r.success).toBe(t.success);
    expect(r.partial ?? r.bill).toEqual(t.partial ?? t.bill);
  });

  it('R14: a reader WITH line boxes that gives none usable: the amounts NOT READ, no exception, the text today\'s', async () => {
    for (const odd of [{ text }, { text, layout: null }, { text, layout: 'boxes' }, { text, layout: [{ points: 'none' }] }, { text, layout: [box(1, 1)] }]) {
      READ = odd;
      const r = await parseBillPdf(PNG);
      expect(r.success).toBe(false);
      expect(amountOf(r)).toBeUndefined();
      expect(r.rawText).toBe(text);
    }
  });

  it('a reader that throws: the throw reaches the caller as today', async () => {
    READ = new Error('the reader gave up');
    await expect(parseBillPdf(PNG)).rejects.toThrow('the reader gave up');
  });
  // LAST TWO: they replace the reader module for the rest of this file
  it('R14: a page the reader read with no usable box: ONE warning line per process, naming the cause', async () => {
    jest.resetModules();
    jest.unstable_mockModule('../managers/billparser/ocr.js', () => ({
      ocrImage: async () => text,
      ocrImageLines: async () => ({ text, layout: text.split('\n').map(() => null) }),
      rasterizePdfToImages: async () => [],
      ocrImageWithBoxes: async () => ({ lines: [], origWidth: 0, origHeight: 0 }),
      recropAndOcr: async () => ''
    }));
    const { logger } = await import('@microrealestate/common');
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const fresh = await import('../managers/billparser/index.js');
    expect(amountOf(await fresh.parseBillPdf(PNG))).toBeUndefined();
    await fresh.parseBillPdf(PNG);
    const said = warn.mock.calls.filter((c) => String(c[0]).includes('the bill reader gave no usable line boxes for a page it read: its amounts are not read'));
    expect(said).toHaveLength(1);
    warn.mockRestore();
  });

  it('a reader without line boxes: today\'s reading, and ONE warning line per process', async () => {
    jest.resetModules();
    jest.unstable_mockModule('../managers/billparser/ocr.js', () => ({
      ocrImage: async () => text,
      rasterizePdfToImages: async () => [],
      ocrImageWithBoxes: async () => ({ lines: [], origWidth: 0, origHeight: 0 }),
      recropAndOcr: async () => ''
    }));
    const { logger } = await import('@microrealestate/common');
    const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    const fresh = await import('../managers/billparser/index.js');
    expect(amountOf(await fresh.parseBillPdf(PNG))).toBe(24.05);
    await fresh.parseBillPdf(PNG);
    const said = warn.mock.calls.filter((c) => String(c[0]).includes('the bill reader gave no line boxes: amounts are paired by text order'));
    expect(said).toHaveLength(1);
    warn.mockRestore();
  });
});
