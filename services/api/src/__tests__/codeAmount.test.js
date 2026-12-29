/* eslint-env node, jest */
/**
 * CARD-Q part 1 (the owner's choice of 29/12/2026): the amount a bill's payment code carries, ONE
 * function on the server (billparser/codeamount.ts `paymentCodeCentsOf`), from the positions the
 * parsers themselves read: ΔΕΗ's amount code (deh.ts: «000000110,00 7» kept as «000000110007», its last
 * digit a check digit), ΕΥΔΑΠ's 41-digit payment string (eydap.ts: its [16:25] the payable in cents),
 * NOVA none (its barcode is its RF). The table (fixtures/codeAmount.cases.json) is the screens' too:
 * webapps/landlord/src/__tests__/codeAmount.test.js reads its `line` cases with the amounts proved here.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const { paymentCodeCentsOf } = await import('../managers/billparser/codeamount.js');
const { paymentStringCents } = await import('../managers/billparser/eydap.js');
const { amountCodeCents } = await import('../managers/billparser/deh.js');
const { parseEydapBill } = await import('../managers/billparser/eydap.js');
const { parseDehBill } = await import('../managers/billparser/deh.js');

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CASES = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures/codeAmount.cases.json'), 'utf8'));

describe('the amount a payment code carries (server), the table', () => {
  for (const c of CASES.code) {
    it(`code amount: ${c.name}: ${c.cents === null ? 'none' : `${c.cents} cents`}`, () => {
      expect(paymentCodeCentsOf(c.bill)).toBe(c.cents);
    });
  }
  it('code amount: every line case names a code of the table', () => {
    const names = new Set(CASES.code.map((c) => c.name));
    for (const l of CASES.line) expect([l.name, names.has(l.code)]).toEqual([l.name, true]);
  });
});

describe('the ΕΥΔΑΠ digits: the positions the parser itself reads', () => {
  it('code amount ΕΥΔΑΠ digits: [16:25] of the string is the payable in cents (9 digits), not 16 to 25 inclusive', () => {
    // the invented string of the bill generator: document 16, payable 9, due day 8, registry 8
    const s = '2026012801000101' + '000027587' + '20270104' + '99901280';
    expect(s).toHaveLength(41);
    expect(paymentStringCents(s)).toBe(27587);
    // ten digits from the 17th (the trial note's «16 to 25») would read 2.758,72
    expect(Number(s.slice(16, 26))).toBe(275872);
    expect(paymentStringCents(s)).not.toBe(275872);
  });
  it('code amount ΕΥΔΑΠ digits: the parser corroborates its payable with the same positions', () => {
    const OCR = fs.readFileSync(path.join(HERE, 'fixtures/eydap-ocr.synthetic.txt'), 'utf8');
    const { bill } = parseEydapBill(OCR);
    expect(bill.paymentCode).toMatch(/^\d{41}$/);
    expect(paymentCodeCentsOf({ provider: 'eydap', paymentCode: bill.paymentCode })).toBe(
      Math.round(bill.totalAmount * 100)
    );
    // a string whose payable is another figure does not corroborate: the parser keeps none
    const other = bill.paymentCode.slice(0, 16) + '000007687' + bill.paymentCode.slice(25);
    const read = parseEydapBill(OCR.replace(bill.paymentCode, other)).bill;
    expect(read.paymentCode).not.toBe(other);
  });
  it('code amount: a string that is not 41 digits carries none', () => {
    for (const v of [undefined, null, '', 27587, '2026'.repeat(10), `${'1'.repeat(40)}x`]) {
      expect(paymentStringCents(v)).toBeUndefined();
    }
  });
});

describe('the ΔΕΗ amount code: the figure the bill prints before its check digit', () => {
  it('code amount ΔΕΗ: «000000173,48 3» is read as «000000173483» and carries 173,48', () => {
    expect(amountCodeCents('000000173483')).toBe(17348);
    for (const v of [undefined, null, '', '12345678', '1'.repeat(16), '000000173,48 3', 173483]) {
      expect(amountCodeCents(v)).toBeUndefined();
    }
  });
  it('code amount ΔΕΗ: the parser builds the code that the function reads', () => {
    for (const name of ['deh-scan-a.txt', 'deh-scan-b.txt', 'deh-scan-c.txt']) {
      const text = fs.readFileSync(path.join(HERE, 'fixtures', name), 'utf8');
      const r = parseDehBill(text);
      const bill = r.bill || r.partial || {};
      if (!bill.paymentCode) continue;
      const m = /(\d{6,12}),(\d{2})\s+(\d)/.exec(text);
      expect([name, amountCodeCents(bill.paymentCode)]).toEqual([
        name,
        Number(m[1]) * 100 + Number(m[2])
      ]);
    }
  });
});
