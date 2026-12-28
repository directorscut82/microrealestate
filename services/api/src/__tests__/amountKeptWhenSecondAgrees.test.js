/* eslint-env node, jest */
/**
 * AMOUNT-G: the second reader (the figure on its label's own row, by the recogniser's boxes) CHECKS today's reading
 * and never replaces it. The value is today's; an amount is kept only when the second reader, run on the same lines
 * and boxes, accepts the same amount to the cent; otherwise it is not read and the bill is read only in part, as
 * today's parser marks a bill whose amount it could not read. Every figure, name and number here is invented: the
 * ΕΥΔΑΠ page is the synthetic fixture, the ΔΕΗ page is written below with round figures.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OCR = fs.readFileSync(path.join(HERE, 'fixtures/eydap-ocr.synthetic.txt'), 'utf8');
const STRING = '20269990000100020000075872026060309990001';

// the recogniser: one page per photo, or the pages of a scanned PDF; what parseBillPdf asks of it is counted
let PAGES = [];
const calls = { ocrImageLines: 0 };
jest.unstable_mockModule('../managers/billparser/ocr.js', () => ({
  // (today's nas asked for the text alone: so these tests run against it too, and fail where it reads wrong)
  ocrImage: async (buf) => PAGES[String(buf).startsWith('page') ? Number(String(buf).slice(4)) : 0].text,
  ocrImageLines: async (buf) => {
    calls.ocrImageLines++;
    const k = String(buf).startsWith('page') ? Number(String(buf).slice(4)) : 0;
    return PAGES[k];
  },
  rasterizePdfToImages: async () => PAGES.map((_, k) => Buffer.from(`page${k}`)),
  ocrImageWithBoxes: async () => ({ lines: [], origWidth: 0, origHeight: 0 }),
  recropAndOcr: async () => ''
}));
let PDF_TEXT = '';
jest.unstable_mockModule('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  getDocument: () => ({ promise: Promise.resolve({ numPages: 1, getPage: async () => ({ getTextContent: async () => ({ items: [{ str: PDF_TEXT }] }) }) }) })
}));
const { parseEydapBill, eydapAmountNotRead } = await import('../managers/billparser/eydap.js');
const { parseDehBill, dehAmountNotRead } = await import('../managers/billparser/deh.js');
const { parseBillPdf, keptWhenSecondAgrees } = await import('../managers/billparser/index.js');

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SCAN = Buffer.from('%PDF-1.4 scanned');
const box = (x, y, w = 140, h = 20) => ({ points: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] });
/** Every line alone in one column (no figure on any label's row); `placed` lines (by [text, occurrence]) get their own box. */
function layoutOf(text, placed = []) {
  const lines = text.split('\n');
  const L = lines.map((_, i) => box(40, 40 * i + 20, 300));
  for (const [s, n, b] of placed) {
    const ix = lines.flatMap((l, i) => (l === s ? [i] : []));
    if (ix.length <= n) throw new Error(`no line «${s}» #${n}`);
    L[ix[n]] = b;
  }
  return L;
}
function swap(text, from, to, n = 0) {
  const lines = text.split('\n');
  const ix = lines.flatMap((l, i) => (l === from ? [i] : []));
  lines.splice(ix[n], 1, ...[to].flat());
  return lines.join('\n');
}
const photo = (text, layout) => { PAGES = [{ text, layout }]; return parseBillPdf(PNG); };
const scan = (...pages) => { PDF_TEXT = ''; PAGES = pages.map(([text, layout]) => ({ text, layout })); return parseBillPdf(SCAN); };
/** What parseBillPdf adds to a parser's result. */
const routed = (r, text, textSource, provider) => ({ ...r, rawText: text, textSource, detectedProvider: provider });

// ─── ΕΥΔΑΠ: the synthetic fixture with no payment string (AMOUNT-1 then says nothing) ───────────────────────────
const NO_STRING = swap(OCR, STRING, 'ΑΠΟΚΟΜΜΑ');
const MONEYBOX = [['ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :', 0, box(440, 3000, 150)], ['75,87', 2, box(1150, 3003, 60)]];
const SUBTOTAL = [['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 0, box(40, 3100, 260)], ['75,87', 1, box(700, 3102, 60)]];
// today takes «24,05», the line after «ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :»; the row's own figure is 75,87
const STRAY = swap(NO_STRING, '75,87', ['24,05', '75,87'], 2);

// ─── ΔΕΗ, invented: the supply number, the period, the due date, the total twice ───────────────────────────────
const DEH_HEAD = ['ΔΕΗ Α.Ε.', 'ΔΟΚΙΜΗ ΑΛΦΑ', 'ΟΔΟΣ ΑΛΦΑ 1', 'Αριθμός παροχής', '9 99977001-016',
  'Περίοδος κατανάλωσης 09/05/2026 - 09/06/2026', 'ΕΞΟΦΛΗΣΗ ΕΩΣ', '15/07/2026'];
const DEH = [...DEH_HEAD, 'Συνολικό ποσό πληρωμής', '*100,00€', 'ΠΟΣΟ ΠΛΗΡΩΜΗΣ', '*100,00€'].join('\n');
// the total on the label's row, and under «ΠΟΣΟ ΠΛΗΡΩΜΗΣ»: two boxes, two sources
const DEH_TWO = [['Συνολικό ποσό πληρωμής', 0, box(40, 3000, 260)], ['*100,00€', 0, box(1600, 3001, 90)],
  ['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', 0, box(240, 300, 160)], ['*100,00€', 1, box(260, 335, 110)]];

describe('the rule: today\'s value, kept only when the second reader accepts the same amount to the cent', () => {
  beforeEach(() => { calls.ocrImageLines = 0; });

  it('they agree: today\'s reading is returned whole, exactly as today\'s parser gives it', async () => {
    const e = await photo(NO_STRING, layoutOf(NO_STRING, [...MONEYBOX, ...SUBTOTAL]));
    expect(e).toEqual(routed(parseEydapBill(NO_STRING, 'image-ocr'), NO_STRING, 'image-ocr', 'eydap'));
    expect([e.bill.totalAmount, e.bill.chargeableAmount]).toEqual([75.87, 75.87]);
    const d = await photo(DEH, layoutOf(DEH, DEH_TWO));
    expect(d).toEqual(routed(parseDehBill(DEH), DEH, 'image-ocr', 'deh'));
    expect(d.bill.totalAmount).toBe(100);
    expect(calls.ocrImageLines).toBe(2);
  });

  it('they disagree: the amount is NOT READ, the bill read only in part, no figure at all', async () => {
    expect(parseEydapBill(STRAY).bill.totalAmount).toBe(24.05);
    expect(parseEydapBill(STRAY, 'image-ocr', layoutOf(STRAY, [...MONEYBOX, ...SUBTOTAL])).bill.totalAmount).toBe(75.87);
    const r = await photo(STRAY, layoutOf(STRAY, [...MONEYBOX, ...SUBTOTAL]));
    expect(r.success).toBe(false);
    expect(r.bill).toBeUndefined();
    expect(r.partial.missingFields).toEqual(['totalAmount']);
    expect(r.partial.totalAmount).toBeUndefined();
    expect(r).toEqual(routed(eydapAmountNotRead(parseEydapBill(STRAY, 'image-ocr').bill), STRAY, 'image-ocr', 'eydap'));
  });

  it('the second reader refuses (one print only, no usable box): NOT READ, though today read it', async () => {
    const ONE = [...DEH_HEAD, 'Συνολικό ποσό πληρωμής', '*100,00€'].join('\n');
    const one = layoutOf(ONE, DEH_TWO.slice(0, 2));
    expect(parseDehBill(ONE).bill.totalAmount).toBe(100);
    expect(parseDehBill(ONE, one).success).toBe(false);
    const r = await photo(ONE, one);
    expect([r.success, r.partial.missingFields, r.partial.totalAmount]).toEqual([false, ['totalAmount'], undefined]);
    const none = await photo(DEH, DEH.split('\n').map(() => null));
    expect([none.success, none.partial.totalAmount]).toEqual([false, undefined]);
  });

  it('a bill today\'s parser reads in part stays exactly as today returns it', async () => {
    const noPeriod = DEH.replace('Περίοδος κατανάλωσης 09/05/2026 - 09/06/2026', 'ΔΟΚΙΜΗ ΒΗΤΑ');
    const r = await photo(noPeriod, layoutOf(noPeriod, DEH_TWO));
    expect(r).toEqual(routed(parseDehBill(noPeriod), noPeriod, 'image-ocr', 'deh'));
    expect(r.partial.totalAmount).toBe(100);
  });

  it('a PDF\'s text layer: no reader asked, today\'s reading untouched (even the one a photo would not keep)', async () => {
    PDF_TEXT = STRAY;
    const r = await parseBillPdf(Buffer.from('%PDF-1.4 text'));
    expect(calls.ocrImageLines).toBe(0);
    expect(r).toEqual(routed(parseEydapBill(r.rawText, 'pdf-text'), r.rawText, 'pdf-text', 'eydap'));
    expect(r.bill.totalAmount).toBe(24.05);
  });
});

describe('keptWhenSecondAgrees: the comparison itself', () => {
  const bill = (totalAmount, chargeableAmount) => ({ provider: 'eydap', billingId: 'A99E90001', billingIdNormalized: 'A99E90001',
    totalAmount, chargeableAmount, periodStart: new Date('2026-01-19'), periodEnd: new Date('2026-04-16'), details: { documentNumber: '999 000 1' } });
  const read = (a, c) => ({ success: true, bill: bill(a, c), detectedProvider: 'eydap' });
  const NOT_READ = { success: false, error: 'not read', partial: { missingFields: ['totalAmount'] } };
  const notRead = () => NOT_READ;

  it('the payable and the share both the same to the cent: today\'s reading itself', () => {
    const today = read(275.87, 75.87);
    expect(keptWhenSecondAgrees(today, read(275.87, 75.87), notRead)).toBe(today);
    expect(keptWhenSecondAgrees(read(100, undefined), read(100.001, undefined), notRead).success).toBe(true);
  });

  it('a cent apart, the payable or the share: NOT READ (no tolerance of a euro, nor of a cent)', () => {
    expect(keptWhenSecondAgrees(read(275.87, 75.87), read(275.88, 75.87), notRead)).toBe(NOT_READ);
    expect(keptWhenSecondAgrees(read(275.87, 75.87), read(275.87, 75.88), notRead)).toBe(NOT_READ);
    expect(keptWhenSecondAgrees(read(100, undefined), read(100.4, undefined), notRead)).toBe(NOT_READ);
  });

  it('another payable with the same share: NOT READ; the same payable with another share: NOT READ', () => {
    expect(keptWhenSecondAgrees(read(275.87, 75.87), read(175.87, 75.87), notRead)).toBe(NOT_READ);
    expect(keptWhenSecondAgrees(read(275.87, 75.87), read(275.87, 70), notRead)).toBe(NOT_READ);
  });

  it('the share not read never falls back to the payable: nothing is charged, no figure is shown', () => {
    // today charges the payable (no share read); the second reader reads a share: they disagree
    const r = keptWhenSecondAgrees(read(275.87, undefined), read(275.87, 75.87), eydapAmountNotRead);
    expect(r.success).toBe(false);
    expect(r.bill).toBeUndefined();
    expect(r.partial.totalAmount).toBeUndefined();
    // and the other way round
    const s = keptWhenSecondAgrees(read(275.87, 75.87), read(275.87, 275.87), eydapAmountNotRead);
    expect([s.success, s.bill, s.partial.totalAmount]).toEqual([false, undefined, undefined]);
  });

  it('the value is never the second reader\'s: it refuses or reads another figure, the result is not read', () => {
    const today = read(24.05, 24.05);
    expect(keptWhenSecondAgrees(today, read(75.87, 75.87), notRead)).toBe(NOT_READ);
    expect(keptWhenSecondAgrees(today, { success: false, partial: {} }, notRead)).toBe(NOT_READ);
    expect(keptWhenSecondAgrees(today, { success: true }, notRead)).toBe(NOT_READ);
  });

  it('today refused or read in part: today\'s result itself, whatever the second reader accepts', () => {
    const partial = { success: false, error: 'μερικώς', partial: { totalAmount: 24.05, missingFields: ['period'] } };
    expect(keptWhenSecondAgrees(partial, read(75.87, 75.87), notRead)).toBe(partial);
  });
});

// AMOUNT-G (D1): a bill whose amount is not kept is today's bill with ONLY its amounts removed
const AMOUNTS = ['totalAmount', 'chargeableAmount', 'priorBalance'];
const withoutAmounts = (bill) => Object.fromEntries(Object.entries(bill).filter(([k]) => !AMOUNTS.includes(k)));
// as the result crosses the wire (a key holding undefined is no key; dates as text)
const plain = (v) => JSON.parse(JSON.stringify(v));

describe('not read is today\'s bill with only its amounts removed, marked as today marks «amount not read»', () => {
  it('ΔΕΗ: what today\'s parser returns for the same bill, every field but the total, its own «no total» mark', () => {
    const noTotal = parseDehBill([...DEH_HEAD].join('\n'));
    expect(noTotal.partial.missingFields).toEqual(['totalAmount']);
    const today = parseDehBill(DEH).bill;
    const r = dehAmountNotRead(today);
    expect(plain(r)).toEqual(
      plain({
        success: false,
        error: noTotal.error,
        partial: { ...withoutAmounts(today), missingFields: noTotal.partial.missingFields },
        amountNotKept: true
      })
    );
    expect(r.partial).toMatchObject({ provider: 'deh', billingId: today.billingId, periodEnd: today.periodEnd });
    expect(r.bill).toBeUndefined();
  });

  it('ΕΥΔΑΠ: today\'s bill without the payable, the share and the balance; its payment code, numbers, details its own', () => {
    const refused = swap(OCR, STRING, STRING.slice(0, 16) + '000009999' + STRING.slice(25));
    const marked = parseEydapBill(refused, 'image-ocr');
    expect([marked.success, marked.partial.missingFields]).toEqual([false, ['totalAmount']]);
    const today = { ...parseEydapBill(OCR, 'image-ocr').bill, totalAmount: 275.87, chargeableAmount: 75.87, priorBalance: 200 };
    const r = eydapAmountNotRead(today);
    expect(plain(r)).toEqual(
      plain({
        success: false,
        error: marked.error,
        detectedProvider: 'eydap',
        partial: { ...withoutAmounts(today), missingFields: ['totalAmount'] },
        amountNotKept: true
      })
    );
    // the 41-digit payment string, not the 18-digit document reference; every number it is matched by
    expect(r.partial.paymentCode).toBe(STRING);
    expect(r.partial.alternateBillingIds).toEqual(today.alternateBillingIds);
    expect(r.partial.alternateBillingIds.length).toBeGreaterThan(0);
    for (const k of AMOUNTS) expect(r.partial[k]).toBeUndefined();
  });
});

describe('D1: through parseBillPdf, a bill demoted keeps every field of today\'s reading but its amounts', () => {
  it('a ΕΥΔΑΠ photo whose subtotal the second reader cannot place keeps its payment code and its numbers', async () => {
    // today reads 75,87 in text order, its payment string agreeing; the boxes give the payable its
    // row but no row to the subtotal: the bill's equation cannot be made, the amount is not kept
    const today = routed(parseEydapBill(OCR, 'image-ocr'), OCR, 'image-ocr', 'eydap');
    expect(today.success).toBe(true);
    const r = await photo(OCR, layoutOf(OCR, MONEYBOX));
    expect([r.success, r.amountNotKept, r.partial.missingFields]).toEqual([false, true, ['totalAmount']]);
    expect(r.partial.paymentCode).toBe(today.bill.paymentCode);
    expect(r.partial.paymentCode).toHaveLength(41);
    const { success, bill, ...beside } = today;
    expect([success, !!bill]).toEqual([true, true]);
    expect(plain(r)).toEqual(
      plain({
        ...beside,
        success: false,
        error: eydapAmountNotRead(bill).error,
        partial: { ...withoutAmounts(bill), missingFields: ['totalAmount'] },
        amountNotKept: true
      })
    );
  });

  it('a ΔΕΗ photo printing its total once: today\'s bill but its total, its supply number and RF its own', async () => {
    const ONE = [...DEH_HEAD, 'Συνολικό ποσό πληρωμής', '*100,00€'].join('\n');
    const { bill } = parseDehBill(ONE);
    const r = await photo(ONE, layoutOf(ONE, DEH_TWO.slice(0, 2)));
    expect(plain(r)).toEqual(
      plain({
        success: false,
        error: 'Δεν βρέθηκε ποσό πληρωμής',
        partial: { ...withoutAmounts(bill), missingFields: ['totalAmount'] },
        amountNotKept: true,
        rawText: ONE,
        textSource: 'image-ocr',
        detectedProvider: 'deh'
      })
    );
  });
});

describe('the second reader confirms LESS than before: one region is one source, one page is the bill\'s', () => {
  it('a joined «label + amount» box and the amount again inside it are ONE source: ΔΕΗ needs two, NOT READ', async () => {
    const text = [...DEH_HEAD, 'ΠΟΣΟ ΠΛΗΡΩΜΗΣ', 'Συνολικό ποσό πληρωμής *100,00€', '*100,00€'].join('\n');
    expect(parseDehBill(text).bill.totalAmount).toBe(100);
    const inside = layoutOf(text, [['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', 0, box(500, 2950, 200, 24)], ['Συνολικό ποσό πληρωμής *100,00€', 0, box(40, 3000, 700, 24)],
      ['*100,00€', 0, box(560, 3000, 110, 24)]]);
    const r = await photo(text, inside);
    expect([r.success, r.partial?.totalAmount]).toEqual([false, undefined]);
    // the same print as a box of its own, under «ΠΟΣΟ ΠΛΗΡΩΜΗΣ» and clear of the joined box: two sources, kept
    const apart = layoutOf(text, [['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', 0, box(500, 2950, 200, 24)], ['Συνολικό ποσό πληρωμής *100,00€', 0, box(40, 3000, 700, 24)],
      ['*100,00€', 0, box(560, 3040, 110, 24)]]);
    expect((await photo(text, apart)).bill.totalAmount).toBe(100);
  });

  it('a line the recogniser gave no box is no source: two joined prints without boxes, NOT READ', async () => {
    const text = [...DEH_HEAD, 'Συνολικό ποσό πληρωμής *100,00€', 'Συνολικό ποσό πληρωμής *100,00€'].join('\n');
    const L = layoutOf(text);
    const lines = text.split('\n');
    lines.forEach((l, i) => { if (l.startsWith('Συνολικό')) L[i] = null; });
    expect(parseDehBill(text).bill.totalAmount).toBe(100);
    const r = await photo(text, L);
    expect([r.success, r.partial?.totalAmount]).toEqual([false, undefined]);
  });

  it('a print on ANOTHER page of the document confirms nothing: NOT READ', async () => {
    const p1 = [...DEH_HEAD, 'Συνολικό ποσό πληρωμής', '*100,00€'].join('\n');
    const p2 = ['ΣΕΛΙΔΑ ΔΟΚΙΜΗΣ', 'ΠΟΣΟ ΠΛΗΡΩΜΗΣ', '*100,00€'].join('\n');
    const l1 = layoutOf(p1, DEH_TWO.slice(0, 2));
    const l2 = layoutOf(p2, [['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', 0, box(240, 300, 160)], ['*100,00€', 0, box(260, 335, 110)]]);
    const r = await scan([p1, l1], [p2, l2]);
    expect(r.textSource).toBe('pdf-ocr');
    expect([r.success, r.partial?.totalAmount]).toEqual([false, undefined]);
    // both prints on the page of the supply number: kept
    expect((await scan([DEH, layoutOf(DEH, DEH_TWO)])).bill.totalAmount).toBe(100);
  });

  it('the bill\'s page is the page of its supply number, not of the first total printed', async () => {
    // page 1: another document's two prints of 210,00 and no supply number; page 2: the bill, 100,00 twice.
    // Today's text order takes page 1's 210,00 for page 2's supply number.
    const p1 = ['ΣΕΛΙΔΑ ΔΟΚΙΜΗΣ', 'Συνολικό ποσό πληρωμής', '*210,00€', 'ΠΟΣΟ ΠΛΗΡΩΜΗΣ', '*210,00€'].join('\n');
    const l1 = layoutOf(p1, [['Συνολικό ποσό πληρωμής', 0, box(40, 3000, 260)], ['*210,00€', 0, box(1600, 3001, 90)],
      ['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', 0, box(240, 300, 160)], ['*210,00€', 1, box(260, 335, 110)]]);
    const r = await scan([p1, l1], [DEH, layoutOf(DEH, DEH_TWO)]);
    expect(parseDehBill(`${p1}\n--- PAGE BREAK ---\n${DEH}`).bill.totalAmount).toBe(210);
    expect([r.success, r.partial?.totalAmount]).toEqual([false, undefined]);
  });

  it('ΕΥΔΑΠ: the amounts of the page whose meter number was read; another page\'s confirm nothing', async () => {
    // page 1: the bill with every amount label lost; page 2: another bill (another meter) whose figures agree
    // (its previous-balance labels lost too: with them on its page, an unbounded balance cell would refuse anyway)
    const stripped = NO_STRING.split('\n').filter((l) => !/ΠΛΗΡΩΤΕΟ|ΜΕΡΙΚΟ|ΠΟΣΟ ΠΛΗΡ|ΑΠΟ\s|ΠΙΣΤΩΤΙΚΟ|ΚΕΡΜΑΤΑ|ΥΠΕΡ\s+ΤΡΙΤΩΝ/.test(l)).join('\n');
    const other = NO_STRING.replace('A99E90001', 'A99E90002');
    const r = await scan([stripped, layoutOf(stripped)], [other, layoutOf(other, [...MONEYBOX, ...SUBTOTAL])]);
    const today = parseEydapBill(`${stripped}\n--- PAGE BREAK ---\n${other}`, 'pdf-ocr');
    expect(today.success).toBe(true);
    expect(today.bill.billingId).toBe('A99E90001');
    expect([r.success, r.partial?.totalAmount]).toEqual([false, undefined]);
  });
});

describe('D2: whatever the second reader does, it only fails to confirm', () => {
  // a box no recogniser gives (its `x` an object that cannot be a number): the second reader throws on it
  const malformed = (b) => ({ ...b, points: [{ x: { toString: null }, y: b.points[0].y }, ...b.points.slice(1)] });
  const onLine = (text, s, n = 0) => text.split('\n').flatMap((l, i) => (l === s ? [i] : []))[n];
  let warn;
  beforeEach(async () => {
    const { logger } = await import('@microrealestate/common');
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it('the second reader\'s error never escapes: a malformed first box, the bill is demoted as any unconfirmed one', async () => {
    const L = layoutOf(DEH, DEH_TWO);
    L[0] = malformed(L[0]);
    const r = await photo(DEH, L);
    expect(plain(r)).toEqual(plain(routed(dehAmountNotRead(parseDehBill(DEH).bill), DEH, 'image-ocr', 'deh')));
    // one line said, naming the kind of error only: nothing of the page
    const said = warn.mock.calls.map((c) => c.join(' ')).filter((s) => /second bill reader failed/.test(s));
    expect(said).toEqual(['the second bill reader failed on a page (TypeError): its amounts are not read']);
  });

  it('the second reader\'s error never escapes: a malformed later amount box, the same; today\'s partial stays today\'s', async () => {
    const L = layoutOf(DEH, DEH_TWO);
    const k = onLine(DEH, '*100,00€', 1);
    L[k] = malformed(L[k]);
    const r = await photo(DEH, L);
    expect(plain(r)).toEqual(plain(routed(dehAmountNotRead(parseDehBill(DEH).bill), DEH, 'image-ocr', 'deh')));
    // today reads it only in part (no period): today's own result, the second reader not asked
    const noPeriod = DEH.replace('Περίοδος κατανάλωσης 09/05/2026 - 09/06/2026', 'ΔΟΚΙΜΗ ΒΗΤΑ');
    const M = layoutOf(noPeriod, DEH_TWO);
    M[0] = malformed(M[0]);
    expect(await photo(noPeriod, M)).toEqual(routed(parseDehBill(noPeriod), noPeriod, 'image-ocr', 'deh'));
  });
});

describe('D5: the bill\'s page is the page of the supply number\'s labelled field, not of its first mention', () => {
  // page 1 only MENTIONS the supply number (no label) and prints another amount twice; page 2 is the
  // bill: its labelled supply field and its total printed once
  const P1 = ['ΣΕΛΙΔΑ ΔΟΚΙΜΗΣ', '9 99977001-016', 'Συνολικό ποσό πληρωμής', '*210,00€', 'ΠΟΣΟ ΠΛΗΡΩΜΗΣ', '*210,00€'].join('\n');
  const L1 = layoutOf(P1, [['Συνολικό ποσό πληρωμής', 0, box(40, 3000, 260)], ['*210,00€', 0, box(1600, 3001, 90)],
    ['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', 0, box(240, 300, 160)], ['*210,00€', 1, box(260, 335, 110)]]);
  const P2 = [...DEH_HEAD, 'Συνολικό ποσό πληρωμής', '*100,00€'].join('\n');

  it('the page of the supply number\'s labelled field confirms: page 1\'s two prints confirm nothing', async () => {
    const today = parseDehBill(`${P1}\n--- PAGE BREAK ---\n${P2}`);
    expect([today.success, today.bill.totalAmount, today.bill.billingId]).toEqual([true, 210, '9 99977001-016']);
    const r = await scan([P1, L1], [P2, layoutOf(P2, DEH_TWO.slice(0, 2))]);
    expect([r.success, r.amountNotKept, r.partial?.totalAmount]).toEqual([false, true, undefined]);
  });

  it('the page of the supply number\'s labelled field, its label and number on one line, confirms its own two prints', async () => {
    // page 1 mentions the number and prints no amount; page 2: «Αριθμός παροχής <number>» on one line, 100,00 twice
    const p1 = ['ΣΕΛΙΔΑ ΔΟΚΙΜΗΣ', '9 99977001-016'].join('\n');
    const p2 = DEH.replace('Αριθμός παροχής\n9 99977001-016', 'Αριθμός παροχής 9 99977001-016');
    expect(p2).not.toBe(DEH);
    const r = await scan([p1, layoutOf(p1)], [p2, layoutOf(p2, DEH_TWO)]);
    expect([r.success, r.bill?.totalAmount]).toEqual([true, 100]);
  });
});

// ─── F-b (AMOUNT-G-2): the second reader confirms LESS again ─────────────────────────────────────────────────────────────
const sized = (text, x, y) => box(x, y, Math.max(25, text.length * 6), 14);
const placedAt = (rows) => [rows.map(([t]) => t).join('\n'), rows.map(([t, x, y]) => sized(t, x, y))];

describe('F-b: a failure anywhere inside the second reader: the amount is not kept', () => {
  // two joined «label + amount» prints of the total on two rows: two sources, kept
  const JOINED = [...DEH_HEAD, 'Συνολικό ποσό πληρωμής *100,00€', 'Συνολικό ποσό πληρωμής *100,00€', 'ΕΝΤΥΠΟ ΔΟΚΙΜΗΣ'].join('\n');
  const joinedBoxes = () => {
    const L = layoutOf(JOINED);
    const lines = JOINED.split('\n');
    let n = 0;
    lines.forEach((l, i) => { if (l.startsWith('Συνολικό')) L[i] = box(40, 3000 + 140 * n++, 340); });
    return L;
  };
  let warn;
  beforeEach(async () => {
    const { logger } = await import('@microrealestate/common');
    warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it('an inner failure: a later box no recogniser gives, below two joined prints that agree', async () => {
    expect((await photo(JOINED, joinedBoxes())).bill.totalAmount).toBe(100);
    const L = joinedBoxes();
    const note = JOINED.split('\n').length - 1;
    L[note] = { ...L[note], points: [{ x: { toString: null }, y: L[note].points[0].y }, ...L[note].points.slice(1)] };
    const r = await photo(JOINED, L);
    expect([r.success, r.amountNotKept, r.partial?.totalAmount]).toEqual([false, true, undefined]);
    expect(plain(r)).toEqual(plain(routed(dehAmountNotRead(parseDehBill(JOINED).bill), JOINED, 'image-ocr', 'deh')));
  });
});

describe('F-b: the ΕΥΔΑΠ page is the page of the LABELLED meter field, not of a mention', () => {
  const HEAD = ['ΕΥΔΑΠ ΛΟΓΑΡΙΑΣΜΟΣ ΥΔΡΕΥΣΗΣ', 40, 20];
  const BODY = (pay) => placedAt([
    HEAD,
    ['ΑΡΙΘΜΟΣ ΜΕΤΡΗΤΗ A99E99901', 40, 65],
    ['ΠΕΡΙΟΔΟΣ ΚΑΤΑΝΑΛΩΣΗΣ 01/02/2026 - 28/04/2026', 40, 110],
    ...pay
  ]);

  it('a cover page that only mentions the meter, its own figures agreeing: they confirm nothing', async () => {
    const cover = placedAt([HEAD, ['ΣΗΜΕΙΩΣΕΙΣ ΓΙΑ A99E99901', 40, 65], ['ΠΛΗΡΩΤΕΟ 69,47', 440, 100], ['ΜΕΡΙΚΟ ΣΥΝΟΛΟ 69,47', 40, 150]]);
    const body = BODY([['ΠΛΗΡΩΤΕΟ 146,93', 440, 155]]);
    const today = parseEydapBill(`${cover[0]}\n--- PAGE BREAK ---\n${body[0]}`, 'pdf-ocr');
    expect([today.success, today.bill.totalAmount]).toEqual([true, 69.47]);
    const r = await scan(cover, body);
    expect([r.success, r.amountNotKept, r.partial?.totalAmount]).toEqual([false, true, undefined]);
  });

  it('the page of the labelled meter field confirms its own figures, the cover mentioning it or not', async () => {
    const pay = [['ΠΛΗΡΩΤΕΟ 69,47', 440, 155], ['ΜΕΡΙΚΟ ΣΥΝΟΛΟ 69,47', 40, 200]];
    for (const coverRows of [[HEAD, ['ΣΗΜΕΙΩΣΕΙΣ ΓΙΑ A99E99901', 40, 65]], [HEAD]]) {
      const r = await scan(placedAt(coverRows), BODY(pay));
      expect([r.success, r.bill?.totalAmount]).toEqual([true, 69.47]);
    }
  });
});
