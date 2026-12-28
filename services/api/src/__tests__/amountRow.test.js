/* eslint-env node, jest */
/**
 * AMOUNT-2: the amount of a photographed bill is taken from its label's OWN ROW on the page.
 *
 * The recogniser hands over every line with its box; the parser used to read only the text, as
 * one sequence of lines, and took for «ΠΛΗΡΩΤΕΟ» the figure that FOLLOWED it, which on a tilted,
 * curled or side-on photo (or two boxes printed half a row apart) is often another row's.
 * billparser/amountrow.ts pairs a label with the figure on its own row by the boxes. These are
 * its pure functions on INVENTED boxes: no picture, no parser. Heights are 20 px throughout, so
 * an offset of 0,8 of the text height is 16 px.
 */
import { jest } from '@jest/globals';
import sharp from 'sharp';
import {
  DEH_TOTAL,
  EYDAP_AMOUNT,
  agreed,
  amountRowSettings,
  besideLeftBox,
  columnValueLines,
  rowValueLine,
  usableLayout
} from '../managers/billparser/amountrow.js';

const H = 20;
/** A box: its left edge at x, its top at y, w wide, turned by `deg` about its own top-left corner. */
function box(x, y, w = 120, { h = H, deg = 0, page } = {}) {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  const at = (dx, dy) => ({ x: x + dx * c - dy * s, y: y + dx * s + dy * c });
  const b = { points: [at(0, 0), at(w, 0), at(w, h), at(0, h)] };
  return page === undefined ? b : { ...b, page };
}
/** A page: [text, box] pairs in the TEXT order given (the order is not what decides). */
function page(...rows) {
  return { lines: rows.map((r) => r[0]), layout: rows.map((r) => r[1]) };
}
const pick = (p, label, kind = 'total') => {
  const i = p.lines.indexOf(label);
  if (i < 0) throw new Error(`no line «${label}»`);
  const j = rowValueLine(p.lines, p.layout, i, kind, EYDAP_AMOUNT);
  return j < 0 ? null : p.lines[j];
};
/** Long boxes that set the page's tilt (the median top-edge slope of the long boxes). */
const tiltRows = (deg, n = 7, x0 = 40) =>
  Array.from({ length: n }, (_, k) => [`ΓΡΑΜΜΗ ΚΕΙΜΕΝΟΥ ΔΟΚΙΜΗΣ ${k}`, box(x0, 800 + 40 * k, 400, { deg })]);

describe('rule 4 and R11: the candidates are money as the bill prints it for that label', () => {
  it.each([
    ['75,87', true], ['75,87€', true], ['75,87 €', true], ['1.234,56', true], ['12.345,67', true], ['0,00', true],
    ['75.87', false], ['*84,50€', false], ['1 234,56', false], ['1234,56', false], ['75,8', false],
    ['-12,34', false], ['12,34-', false], ['12,34 CR', false], ['75%', false], ['24,05 4,17', false],
    ['ΣΥΝΟΛΟ 75,87', false], ['02/12/2026', false], ['06.05', false], ['06/05', false], ['06,05,26', false],
    ['895,72 m3', false], ['12,40M3', false], ['52 M3', false], ['', false]
  ])('ΕΥΔΑΠ: «%s» is an amount: %s', (text, yes) => {
    expect(EYDAP_AMOUNT.test(text)).toBe(yes);
  });

  it.each([
    ['*84,50€', true], ['* 84,50 €', true], ['*1.234,56€', true], ['*0,00€', true],
    ['84,50€', false], ['*84,50', false], ['84,50', false], ['*84.50€', false], ['*06.05€', false],
    ['06.05', false], ['-*84,50€', false], ['*84,50€ CR', false], ['*895,72 kWh', false], ['', false]
  ])('ΔΕΗ: «%s» is a total: %s', (text, yes) => {
    expect(DEH_TOTAL.test(text)).toBe(yes);
  });

  it('R11 on the row: a date and a figure with a unit beside the label are not taken; the money is', () => {
    const p = page(['ΠΛΗΡΩΤΕΟ', box(30, 100)], ['06.05', box(300, 100, 50)], ['895,72 m3', box(450, 100, 90)], ['75,87', box(700, 100, 60)]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBe('75,87');
  });

  it('R12: prints that give a figure must agree to the cent', () => {
    expect(agreed([])).toBeNull();
    expect(agreed([75.87])).toBe(75.87);
    expect(agreed([75.87, 75.87, 75.87])).toBe(75.87);
    expect(agreed([75.87, 57.87])).toBeNull();
    expect(agreed([75.87, 75.88])).toBeNull();
  });

  it('a box whose text is one amount, right of the label: taken', () => {
    const p = page(['ΠΛΗΡΩΤΕΟ', box(30, 100, 120)], ['75,87', box(700, 100, 60)]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBe('75,87');
  });

  it('the box LEFT of the label\'s middle is not a candidate, even on its row', () => {
    const p = page(['ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :', box(440, 100, 120)], ['24,05', box(385, 100, 40)]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :')).toBeNull();
  });

  it('a figure INSIDE the label\'s own span (written over it) is not its value; the one after the label is', () => {
    // the label spans 51..310: a small figure at 233 lies right of its middle but inside it
    const p = page(['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', box(51, 827, 259, { h: 30 })], ['12,34', box(233, 834, 49, { h: 16 })], ['75,87', box(815, 830, 73, { h: 30 })]);
    expect(pick(p, 'ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 'subtotal')).toBe('75,87');
    expect(pick(p, 'ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 'total')).toBe('75,87');
    // touching the label's end (within half a text height) still counts as after it
    const q = page(['ΠΛΗΡΩΤΕΟ', box(30, 100, 120)], ['75,87', box(145, 100, 60)]);
    expect(pick(q, 'ΠΛΗΡΩΤΕΟ')).toBe('75,87');
  });

  it('a box holding an amount AND other text is not a candidate', () => {
    const p = page(['ΠΛΗΡΩΤΕΟ', box(30, 100, 120)], ['75,87 ΕΥΡΩ ΣΥΝΟΛΟ', box(700, 100, 200)]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBeNull();
  });

  it('a credit (a minus, «CR») on the label\'s row: not read', () => {
    for (const v of ['-12,34', '12,34 CR', '12,34-']) {
      const p = page(['ΠΛΗΡΩΤΕΟ', box(30, 100)], [v, box(700, 100, 60)]);
      expect({ v, got: pick(p, 'ΠΛΗΡΩΤΕΟ') }).toEqual({ v, got: null });
    }
  });

  it('a box on ANOTHER PAGE at the same place is not a candidate', () => {
    const p = page(['ΠΛΗΡΩΤΕΟ', box(30, 100, 120, { page: 0 })], ['75,87', box(700, 100, 60, { page: 1 })]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBeNull();
    const q = page(['ΠΛΗΡΩΤΕΟ', box(30, 100, 120, { page: 1 })], ['75,87', box(700, 100, 60, { page: 1 })]);
    expect(pick(q, 'ΠΛΗΡΩΤΕΟ')).toBe('75,87');
  });
});

describe('rule 5: the row offset, along the page tilt AND the label\'s own slope', () => {
  it('a tilted page: the value 25 px lower at 700 px to the right is ON the row (2°)', () => {
    // tan 2° × 690 px ≈ 24 px: today's text order puts the row above's figure first
    const p = page(
      ...tiltRows(2),
      ['ΠΛΗΡΩΤΕΟ', box(30, 100, 120, { deg: 2 })],
      ['7,67', box(720, 104, 40, { deg: 2 })],
      ['75,87', box(720, 125, 40, { deg: 2 })]
    );
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBe('75,87');
  });

  it('the same figures on a LEVEL page: the one closest to the level row is taken (the tilt is what decides)', () => {
    const p = page(['ΠΛΗΡΩΤΕΟ', box(30, 100, 120)], ['7,67', box(720, 112, 40)], ['75,87', box(720, 133, 40)]);
    // 7,67 is 12 px (0,6) off a level row, 75,87 33 px: the total takes the closest, 75,87 is ≥ 0,5 farther
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBe('7,67');
  });

  it('the LARGER of the two offsets decides: the page level, the label turned 3°', () => {
    // along the label's own 3°, the value 36 px lower is on the row; along the level page it is not
    const p = page(...tiltRows(0), ['ΠΛΗΡΩΤΕΟ ΤΟΥ ΛΟΓΑΡΙΑΣΜΟΥ', box(30, 100, 260, { deg: 3 })], ['75,87', box(720, 136, 40)]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ ΤΟΥ ΛΟΓΑΡΙΑΣΜΟΥ')).toBeNull();
  });

  it('a short label (its own slope unknown) is measured along the page tilt', () => {
    const p = page(...tiltRows(2), ['ΠΛΗΡΩΤΕΟ', box(30, 100, 40)], ['75,87', box(720, 124, 40, { deg: 2 })]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBe('75,87');
  });
});

describe('rule 6: the choice', () => {
  const t = amountRowSettings.tolerance;
  it.each([
    ['0,75', '75,87'],
    ['0,79', '75,87'],
    ['0,81', null],
    ['1,00', null]
  ])('a total: the value %s of the text height off the row: %s', (off, want) => {
    const dy = Number(off.replace(',', '.')) * H;
    const p = page(['ΠΛΗΡΩΤΕΟ', box(30, 100)], ['75,87', box(700, 100 + dy, 60)]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBe(want);
    expect(t).toBe(0.8);
  });

  it('a total: two figures on its row (the second < 0,5 farther): not read', () => {
    const p = page(['ΠΛΗΡΩΤΕΟ', box(30, 100)], ['12,34', box(400, 100, 60)], ['75,87', box(700, 104, 60)]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBeNull();
  });

  it('a total: the second figure ≥ 0,5 farther from the row: the closest is taken', () => {
    const p = page(['ΠΛΗΡΩΤΕΟ', box(30, 100)], ['75,87', box(700, 102, 60)], ['7,67', box(700, 114, 60)]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBe('75,87');
  });

  it('a total: a second figure 0,45 off the row (less than 0,5 farther than the closest): not read', () => {
    const p = page(['ΠΛΗΡΩΤΕΟ', box(30, 100)], ['75,87', box(700, 100, 60)], ['7,67', box(700, 109, 60)]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBeNull();
  });

  it('the subtotal: the figure NEAREST in x among those on its row (two boxes printed side by side)', () => {
    const p = page(['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', box(30, 100, 160)], ['75,87', box(400, 103, 50)], ['275,87', box(800, 100, 60)]);
    expect(pick(p, 'ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 'subtotal')).toBe('75,87');
    expect(pick(p, 'ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', 'total')).toBeNull();
  });

  it('the subtotal: nothing within 0,8 of its row: not read', () => {
    const p = page(['ΜΕΡΙΚΟ ΣΥΝΟΛΟ', box(30, 100, 160)], ['75,87', box(400, 120, 50)]);
    expect(pick(p, 'ΜΕΡΙΚΟ ΣΥΝΟΛΟ', 'subtotal')).toBeNull();
  });
});

describe('rule 8: the ΔΕΗ column fall-back', () => {
  const LABEL = /ΠΟΣΟ\s+ΠΛΗΡΩΜΗΣ/i;
  const col = (p) => {
    const j = columnValueLines(p.lines, p.layout, LABEL, /Συνολικ/i, DEH_TOTAL);
    return j.length ? j.map((k) => p.lines[k]).join(' | ') : null;
  };
  it('a «*x€» box directly under «ΠΟΣΟ ΠΛΗΡΩΜΗΣ»: taken', () => {
    const p = page(['*23,58€', box(700, 40, 60)], ['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', box(240, 330, 160)], ['*84,50€', box(260, 365, 110)]);
    expect(col(p)).toBe('*84,50€');
  });
  it('never the first «*x€» anywhere: one beside the column, or above it, is not taken', () => {
    const p = page(['*23,58€', box(700, 365, 60)], ['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', box(240, 330, 160)], ['*12,34€', box(260, 280, 60)]);
    expect(col(p)).toBeNull();
  });
  it('each «ΠΟΣΟ ΠΛΗΡΩΜΗΣ» gives its own (the prints are then held against each other)', () => {
    const p = page(['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', box(240, 330, 160)], ['*84,50€', box(260, 365, 110)], ['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', box(240, 900, 160)], ['*48,50€', box(260, 935, 110)]);
    expect(col(p)).toBe('*84,50€ | *48,50€');
  });

  it('R17: a figure on the label\'s own row, or overlapping its box by more than a quarter of a height, is not under it', () => {
    expect(col(page(['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', box(240, 330, 160)], ['*84,50€', box(300, 333, 110)]))).toBeNull();
    expect(col(page(['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', box(240, 330, 160)], ['*84,50€', box(260, 330 + 0.6 * H, 110)]))).toBeNull();
    expect(col(page(['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', box(240, 330, 160)], ['*84,50€', box(260, 330 + 0.8 * H, 110)]))).toBe('*84,50€');
  });

  it('R17 on a turned page: «under» is across the page\'s own tilt', () => {
    const p = page(...tiltRows(6, 7, 40), ['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', box(240, 330, 160, { deg: 6 })], ['*84,50€', box(256, 360, 110, { deg: 6 })]);
    expect(col(p)).toBe('*84,50€');
  });

  it('three rows under its header (4 heights): taken; too far below (more than 5 heights): not', () => {
    expect(col(page(['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', box(240, 330, 160)], ['*84,50€', box(260, 330 + 4 * H, 110)]))).toBe('*84,50€');
    expect(col(page(['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', box(240, 330, 160)], ['*84,50€', box(260, 330 + 5.5 * H, 110)]))).toBeNull();
  });
  it('a figure with no asterisk under the label is not the column\'s «*x€»', () => {
    for (const odd of ['84,50', '84,50€']) {
      expect(col(page(['ΠΟΣΟ ΠΛΗΡΩΜΗΣ', box(240, 330, 160)], [odd, box(260, 365, 110)]))).toBeNull();
    }
  });
  it('«Συνολικό ποσό πληρωμής» is not the column\'s label', () => {
    const p = page(['Συνολικό ποσό πληρωμής', box(240, 330, 260)], ['*84,50€', box(260, 365, 110)]);
    expect(col(p)).toBeNull();
  });
});

describe('must-hold 6: a shape the pairing does not know is never an exception', () => {
  const L = ['ΠΛΗΡΩΤΕΟ', '75,87'];
  it.each([
    ['no layout', undefined],
    ['null', null],
    ['not an array', { points: [] }],
    ['the wrong length', [box(30, 100)]],
    ['every box null', [null, null]],
    ['boxes with no corners', [{}, { points: [] }]],
    ['corners that are not numbers', [{ points: [{ x: 'a', y: 1 }, {}, {}, {}] }, { points: [null, null, null, null] }]]
  ])('%s: no layout (today\'s path)', (_, layout) => {
    expect(usableLayout(L, layout)).toBeNull();
  });

  it('NaN and infinite corners: the box is unusable, the field not read, no throw', () => {
    const nan = { points: [{ x: NaN, y: 1 }, { x: 2, y: 1 }, { x: 2, y: 3 }, { x: 0, y: 3 }] };
    const inf = { points: [{ x: 0, y: 100 }, { x: Infinity, y: 100 }, { x: 0, y: 120 }, { x: 0, y: 120 }] };
    for (const bad of [nan, inf]) {
      const layout = usableLayout(L, [box(30, 100), bad]);
      expect(layout).not.toBeNull();
      expect(rowValueLine(L, layout, 0, 'total', EYDAP_AMOUNT)).toBe(-1);
      expect(rowValueLine(L, usableLayout(L, [bad, box(700, 100, 60)]), 0, 'total', EYDAP_AMOUNT)).toBe(-1);
    }
  });

  it('a box of zero height or width: no throw, not read', () => {
    const flat = { points: [{ x: 700, y: 100 }, { x: 760, y: 100 }, { x: 760, y: 100 }, { x: 700, y: 100 }] };
    expect(() => rowValueLine(L, usableLayout(L, [box(30, 100), flat]), 0, 'total', EYDAP_AMOUNT)).not.toThrow();
    expect(() => rowValueLine(L, usableLayout(L, [flat, box(700, 100, 60)]), 0, 'total', EYDAP_AMOUNT)).not.toThrow();
  });

  it('a page with one line, and an empty page', () => {
    expect(rowValueLine(['ΠΛΗΡΩΤΕΟ'], usableLayout(['ΠΛΗΡΩΤΕΟ'], [box(30, 100)]), 0, 'total', EYDAP_AMOUNT)).toBe(-1);
    expect(usableLayout([''], [null])).toBeNull();
    expect(usableLayout([], [])).toBeNull();
  });

  it('a label index outside the page: not read', () => {
    const layout = usableLayout(L, [box(30, 100), box(700, 100, 60)]);
    expect(rowValueLine(L, layout, 5, 'total', EYDAP_AMOUNT)).toBe(-1);
    expect(rowValueLine(L, layout, -1, 'total', EYDAP_AMOUNT)).toBe(-1);
  });

  it('5.000 boxes: answered, and quickly', () => {
    const rows = [['ΠΛΗΡΩΤΕΟ', box(30, 100)], ['75,87', box(700, 100, 60)]];
    for (let k = 0; k < 4998; k++) rows.push([k % 3 ? `ΓΡΑΜΜΗ ${k}` : '12,34', box(40 + (k % 7) * 90, 200 + k * 30, 80)]);
    const p = page(...rows);
    const t0 = Date.now();
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBe('75,87');
    expect(Date.now() - t0).toBeLessThan(500);
  });
});

describe('must-hold 7: break it before a reviewer does', () => {
  it('a label at the very right edge, its value wrapped to the next row: not read', () => {
    const p = page(['ΠΛΗΡΩΤΕΟ', box(1500, 100, 120)], ['75,87', box(40, 125, 60)]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBeNull();
  });
  it('an amount above 9.999,99 and one of 0,00 on the row: read as boxes', () => {
    expect(pick(page(['ΠΛΗΡΩΤΕΟ', box(30, 100)], ['12.345,67', box(700, 100, 90)]), 'ΠΛΗΡΩΤΕΟ')).toBe('12.345,67');
    expect(pick(page(['ΠΛΗΡΩΤΕΟ', box(30, 100)], ['0,00', box(700, 100, 50)]), 'ΠΛΗΡΩΤΕΟ')).toBe('0,00');
  });
  it('a second bill\'s edge in the frame: its figure on another row is not taken', () => {
    const p = page(
      ['ΠΛΗΡΩΤΕΟ', box(30, 100)],
      ['99,99', box(700, 60, 60, { deg: 7 })],
      ['75,87', box(700, 101, 60)]
    );
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBe('75,87');
  });
  it('a second bill\'s edge whose figure lands ON the label\'s row: not read (never the other bill\'s)', () => {
    const p = page(['ΠΛΗΡΩΤΕΟ', box(30, 100)], ['99,99', box(1300, 103, 60, { deg: 7 })], ['75,87', box(700, 101, 60)]);
    expect(pick(p, 'ΠΛΗΡΩΤΕΟ')).toBeNull();
  });
  it('the settings the parsers read', () => {
    // F4: rule 9 and R10 are the owner's answers, built in; the ΔΕΗ choice is the only setting
    expect(amountRowSettings).toEqual({ tolerance: 0.8, gap: 0.5, dehAmountNeedsSecondSource: true });
  });
});

// ── the reader (ocr.ts) hands the boxes over beside today's text: the recogniser stands in ──
let RESULTS = [];
jest.unstable_mockModule('paddleocr', () => ({
  PaddleOcrService: { createInstance: async () => ({ recognize: async () => RESULTS }) },
  Image: class { constructor(w, h) { this.width = w; this.height = h; } }
}));
jest.unstable_mockModule('onnxruntime-web', () => ({ env: { wasm: {} } }));
const ocr = await import('../managers/billparser/ocr.js');
(await import('../managers/billparser/readerpool.js')).configureReaderForTest({ entry: '/no/such/reader-worker.mjs' });

describe('R-iv: the subtotal\'s row never takes a box of the money block beside the left box', () => {
  // «ΜΕΡΙΚΟ ΣΥΝΟΛΟ» (a left-box label) and «ΠΛΗΡΩΤΕΟ(ΕΥΡΩ)» (a block label) on one row, as on the real bill
  const sub = (L, block = [], column = []) => {
    const j = rowValueLine(L.lines, L.layout, 0, 'subtotal', EYDAP_AMOUNT, block, column);
    return j < 0 ? null : L.lines[j];
  };
  const P = page(['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', box(40, 100, 220)], ['ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :', box(520, 100, 160)], ['275,87', box(900, 101, 60)]);
  it('its own figure lost: today the payable\'s figure; placed by a block label beside a left-box label: not read', () => {
    expect(sub(P)).toBe('275,87');
    expect(besideLeftBox(P.layout, [1], [0])).toEqual([1]);
    expect(sub(P, besideLeftBox(P.layout, [1], [0]))).toBeNull();
  });
  it('its own figure, before the block: read', () => {
    const Q = page(...P.lines.map((t, i) => [t, P.layout[i]]), ['75,87', box(420, 101, 50)]);
    expect(sub(Q, besideLeftBox(Q.layout, [1], [0]))).toBe('75,87');
  });
  it('a block label NOT beside a left-box label (another row) places nothing', () => {
    const Q = page(['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', box(40, 100, 220)], ['ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :', box(520, 160, 160)], ['275,87', box(900, 101, 60)]);
    expect(besideLeftBox(Q.layout, [1], [0])).toEqual([]);
  });
  it('the value column of a payable read on its row: its box is not the subtotal, whatever the labels', () => {
    const Q = page(['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', box(40, 100, 220)], ['275,87', box(905, 101, 60)], ['275,87€', box(900, 300, 66)]);
    expect(sub(Q)).toBe('275,87');
    expect(sub(Q, [], [2])).toBeNull();
  });
  it('the slack is half a box\'s SHORT side: a page photographed sideways (upright boxes around vertical text)', () => {
    // the block's label 200 px «high» (its text's length) and 20 wide: its slack 10 px, never 100
    const Q = page(['ΜΕΡΙΚΟ ΣΥΝΟΛΟ (ΕΥΡΩ) :', box(40, 100, 180)], ['75,87', box(230, 100, 40)], ['ΠΛΗΡΩΤΕΟ(ΕΥΡΩ) :', box(300, 10, 20, { h: 200 })]);
    expect(besideLeftBox(Q.layout, [2], [0])).toEqual([2]);
    expect(sub(Q, [2])).toBe('75,87');
  });
});

describe('the reader: ONE reading gives today\'s text and each line\'s box', () => {
  const PICTURE = () => sharp({ create: { width: 40, height: 20, channels: 3, background: '#fff' } }).png().toBuffer();
  const line = (text, x, y, w = 100) => ({ text, box: { x, y, width: w, height: H, points: box(x, y, w).points }, confidence: 0.9 });

  it('ocrImageLines: the text is ocrImage\'s to the character, one box per line, in order', async () => {
    RESULTS = [line('ΠΛΗΡΩΤΕΟ', 30, 100), line('75,87', 700, 100, 60), { text: '', box: { x: 1, y: 1, width: 1, height: 1 } }];
    const png = await PICTURE();
    const read = await ocr.ocrImageLines(png);
    expect(read.text).toBe(await ocr.ocrImage(png));
    expect(read.text).toBe('ΠΛΗΡΩΤΕΟ\n75,87\n');
    expect(read.layout).toEqual([{ points: box(30, 100, 100).points }, { points: box(700, 100, 60).points }, null]);
    expect(rowValueLine(read.text.split('\n'), usableLayout(read.text.split('\n'), read.layout), 0, 'total', EYDAP_AMOUNT)).toBe(1);
  });

  it('a line without four corners has no box; the reader in the worker offers the same reading', async () => {
    RESULTS = [{ text: 'ΑΛΦΑ', box: { x: 1, y: 2, width: 3, height: 4, points: [{ x: 1, y: 2 }] } }, { text: 'ΒΗΤΑ' }];
    const read = await ocr.ocrImageLines(await PICTURE());
    expect(read).toEqual({ text: 'ΑΛΦΑ\nΒΗΤΑ', layout: [null, null] });
    expect(typeof ocr.readersHere.ocrImageLines).toBe('function');
  });
});
