import { readFileSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import { generateIrisQr, parseBillPdf } from '../managers/billparser/index.js';

/**
 * Integration test: runs the full pipeline against a real DEH bill PDF.
 * Verifies text extraction, parsing, and QR generation produce correct results.
 *
 * The PDF and what it must read as both live OUTSIDE the repository: the PDF at
 * ~/Downloads/getbill-1.pdf (or the path in BILL_INTEGRATION_PDF), and beside it, with
 * the same base name, `<name>.expected.json`. Both are the landlord's own documents and
 * are never committed: a real bill's values do not belong in this public repository.
 * The expected file holds these keys: billingId, billingIdNormalized, totalAmount,
 * periodStart, periodEnd, issueDate, dueDate (dates as YYYY-MM-DD, UTC), rfCode,
 * paymentCode, qrContent.
 * Skip if either file is not available (CI environments).
 */

const PDF_PATH =
  process.env.BILL_INTEGRATION_PDF || join(homedir(), 'Downloads', 'getbill-1.pdf');
const EXPECTED_PATH = PDF_PATH.replace(/\.pdf$/i, '.expected.json');

let pdfBuffer;
let expected;
try {
  pdfBuffer = readFileSync(PDF_PATH);
  expected = JSON.parse(readFileSync(EXPECTED_PATH, 'utf8'));
} catch {
  pdfBuffer = null;
}

const describeIfPdf = pdfBuffer ? describe : describe.skip;
const utcDay = (ymd) => new Date(`${ymd}T00:00:00.000Z`);

describeIfPdf('DEH Bill Parser - Real PDF Integration', () => {
  let result;

  beforeAll(async () => {
    result = await parseBillPdf(pdfBuffer);
  });

  it('should parse successfully', () => {
    expect(result.success).toBe(true);
    expect(result.bill).toBeDefined();
  });

  it('should detect DEH provider', () => {
    expect(result.bill.provider).toBe('deh');
  });

  it('should extract billing ID', () => {
    expect(result.bill.billingId).toBe(expected.billingId);
    expect(result.bill.billingIdNormalized).toBe(expected.billingIdNormalized);
  });

  it('should extract total amount', () => {
    expect(result.bill.totalAmount).toBe(expected.totalAmount);
  });

  it('should extract period', () => {
    expect(result.bill.periodStart).toEqual(utcDay(expected.periodStart));
    expect(result.bill.periodEnd).toEqual(utcDay(expected.periodEnd));
  });

  it('should extract issue date', () => {
    expect(result.bill.issueDate).toEqual(utcDay(expected.issueDate));
  });

  it('should extract due date', () => {
    expect(result.bill.dueDate).toEqual(utcDay(expected.dueDate));
  });

  it('should extract RF code', () => {
    expect(result.bill.rfCode).toBe(expected.rfCode);
  });

  it('should extract payment code', () => {
    expect(result.bill.paymentCode).toBe(expected.paymentCode);
  });

  it('should generate QR that encodes RF+paymentCode', async () => {
    const qrBuffer = await generateIrisQr(
      result.bill.rfCode,
      result.bill.paymentCode
    );
    expect(qrBuffer).not.toBeNull();
    expect(qrBuffer.length).toBeGreaterThan(100);

    // Verify the QR content matches what the actual bill QR encodes (decoded separately)
    expect(result.bill.rfCode + result.bill.paymentCode).toBe(expected.qrContent);
  });
});
