import { logger, ServiceError } from '@microrealestate/common';
import { refusal } from '../../utils/refusal.js';
import type { BillParseResult, ParsedBill, PartialBillFields } from './types.js';
import { usableLayout, type TextLayout } from './amountrow.js';
import { isValidRF } from './matching.js';
import { dehAmountNotRead, parseDehBill } from './deh.js';
import { eydapAmountNotRead, parseEydapBill } from './eydap.js';
import { looksLikeNovaBill, parseNovaBill, paymentBarcodeOf } from './nova.js';

export { normalizeBillingId } from './types.js';
export type {
  ParsedBill,
  BillParseResult,
  PartialBillFields
} from './types.js';

type Provider = 'deh' | 'eydap' | 'epa' | 'nova' | 'other';

const PROVIDER_MARKERS: { provider: Provider; patterns: RegExp[] }[] = [
  {
    provider: 'deh',
    patterns: [/ΔΕΗ/i, /dei\.gr/i, /Χρεώσεις\s*[Ππ]ρομήθειας\s*ΔΕΗ/i]
  },
  {
    provider: 'eydap',
    patterns: [/ΕΥΔΑΠ/i, /eydap\.gr/i]
  },
  {
    provider: 'epa',
    patterns: [/Φυσικό Αέριο/i, /epa\.gr/i, /ΔΕΠΑ/i]
  }
];

// Exported (pure) so the recapture gate's "is this a utility bill?" signal is
// unit-testable without a real PDF fixture (Step-7 follow-up). Returns the
// recognized provider marker, or null when the text carries none (a receipt or
// single-code zoom — NOT a full bill).
//
// NOVA is recognised by its BILL, not by its name. A ΔΕΗ or ΕΥΔΑΠ bill can carry a page
// advertising NOVA under its legal name, and a NOVA bill can name ΔΕΗ in passing, so a
// name alone decides nothing between them: the document is the provider's whose own bill
// structure it shows. With no NOVA bill structure on the page the answer is exactly the
// one the name markers always gave.
export function detectProvider(text: string): Provider | null {
  let named: Provider | null = null;
  for (const { provider, patterns } of PROVIDER_MARKERS) {
    if (patterns.some((p) => p.test(text))) {
      named = provider;
      break;
    }
  }
  if (named && showsBillOf(named, text)) return named;
  if (looksLikeNovaBill(text)) return 'nova';
  return named;
}

/** Does the text show that provider's own bill: its key's label and its total's label? */
function showsBillOf(provider: Provider, text: string): boolean {
  switch (provider) {
    case 'deh':
      return (
        /Αριθμ[όο]ς[ \t]+παροχ[ήη]ς|Αρ\.?[ \t]*παροχ[ήη]ς/i.test(text) &&
        /Συνολικ[όο]\s+ποσ[όο]\s+πληρωμ[ήη]ς|ΠΟΣΟ\s+ΠΛΗΡΩΜΗΣ|\*\s*[\d.,]+\s*€/i.test(
          text
        )
      );
    case 'eydap':
      return /ΠΛΗΡΩΤΕΟ|ΜΕΡΙΚΟ\s+ΣΥΝΟΛΟ/i.test(text);
    default:
      return false;
  }
}

// Provider-AGNOSTIC "this OCR text is a whole document, not a single-code zoom"
// signal (Step-7 round-4 residual C). detectProvider only covers named
// providers, so a GARBLED DEH scan or an UNLISTED retailer (Elpedison,
// Protergia, HERON, …) whose full bill arrives during an open recapture window
// would slip past the provider gate and be SWALLOWED as the re-shot (silent
// bill loss). A genuine re-shot is a tight zoom of ONE RF/IBAN line → short
// text; a full A4 bill → hundreds of chars across many lines. So text VOLUME
// separates them regardless of provider recognition — and, unlike a marker
// match, a tight code crop that incidentally catches a provider name stays
// short, so this does NOT reintroduce the DEH-slip false-reject the marker
// approach caused (round-3). PAGE_BREAK separators are stripped first (mirrors
// the H3 real-text measure) so they don't inflate the count.
//
// THE BOUNDARY IS DELIBERATELY ASYMMETRIC (Step-7 round-5): any zoom-vs-bill
// threshold has a gray zone (~300-500 chars: a LOOSE re-shot crop of the whole
// payment stub). The two failure directions are not equal —
//   - classifying a sparse/garbled BILL as a zoom SWALLOWS it (silent,
//     money-adjacent loss);
//   - classifying a loose re-shot CROP as a bill fails the recapture (UX only:
//     the photo is preserved as a visible InboxItem, the bot replies, and the
//     dialog's field stays manually editable).
// 300 therefore errs toward bill-preservation: tight spec-compliant zooms
// (~70-250 chars) always pass; a loose stub crop may be false-rejected, which
// is the recoverable direction. Raising the threshold would trade that bounded
// UX annoyance for real silent loss on sparse bills — do not "tune" it upward
// without fixtures proving sparse bills stay above it.
const FULL_BILL_MIN_CHARS = 300;
export function looksLikeFullBillText(text: string | undefined): boolean {
  if (!text) return false;
  const stripped = text.split(PAGE_BREAK).join('').replace(/\s/g, '');
  return stripped.length >= FULL_BILL_MIN_CHARS;
}

// Page separator injected between PDF pages. Also stripped before the
// scanned-PDF emptiness check (H3) so a multi-page image-only PDF isn't judged
// "has text" purely because of N separators (~15 non-space chars each).
export const PAGE_BREAK = '\n--- PAGE BREAK ---\n';

export async function extractTextFromPdf(buffer: Buffer): Promise<string> {
  try {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const data = new Uint8Array(buffer);
    const doc = await getDocument({ data }).promise;
    let fullText = '';
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      fullText +=
        content.items.map((item: any) => item.str).join(' ') + PAGE_BREAK;
    }
    return fullText;
  } catch (err: any) {
    if (err instanceof ServiceError) throw err;
    logger.warn(`Bill PDF parse failed: ${err?.message || err}`);
    throw refusal('Το αρχείο PDF δεν ανοίγει.', 422);
  }
}

/**
 * Generate the payment BARCODE PNG for a provider that prints one instead of an IRIS
 * QR — ΕΥΔΑΠ, whose scannable code is the 41-digit run under the barcode to the right
 * of the ΑΠΟΚΟΜΜΑ ΤΑΜΕΙΟΥ.
 *
 * WHY A BARCODE AND NOT A QR HERE. `generateIrisQr` requires an rfCode, and ΕΥΔΑΠ
 * prints none — so a ΕΥΔΑΠ bill card showed no scannable code at all. The QR that IS
 * printed on an ΕΥΔΑΠ bill is not a payment code either: decoding the real one gives
 * `https://epsilondigital-eydap.epsilonnet.gr/fd/<hash>:106`, a link to the e-invoice
 * on the provider's portal, and that hash appears nowhere in the OCR text — so it can
 * never be regenerated, only decoded from the image. The barcode is the payable code,
 * and its content the OCR does read.
 *
 * Code 128 because the string is 41 digits: both Interleaved 2 of 5 and Code 128
 * subset C encode digits in PAIRS, so neither can hold an odd count on its own;
 * bwip-js switches subsets as needed.
 *
 * `symbology` is the bill's OWN: a NOVA bill prints its RF as a Code 39 (decoded on the
 * landlord's real bills), and a terminal set up for the provider's barcode must be able
 * to read the one the card draws. Code 39 with no check character, as printed.
 */
export async function generatePaymentBarcode(
  paymentString: string | undefined,
  symbology: 'code128' | 'code39' = 'code128'
): Promise<Buffer | null> {
  if (!paymentString) {
    return null;
  }
  try {
    const bwipjs = (await import('bwip-js')).default;
    return await bwipjs.toBuffer({
      bcid: symbology,
      text: paymentString,
      scale: 3,
      height: 12,
      // The digits under the bars, exactly as the bill prints them — the landlord
      // reads them off when a scan fails, which is the whole point of a printed code.
      includetext: true,
      textxalign: 'center'
    });
  } catch (error) {
    logger.debug(`barcode generation failed: ${error}`);
    return null;
  }
}

/**
 * Generate IRIS QR code PNG from RF code + payment code.
 * QR content = RF code + payment amount code (verified against real DEH bill).
 * Returns null if either component is missing.
 */
export async function generateIrisQr(
  rfCode: string | undefined,
  paymentCode: string | undefined
): Promise<Buffer | null> {
  if (!rfCode || !paymentCode) {
    return null;
  }
  try {
    const qrContent = rfCode + paymentCode;
    const QRCode = (await import('qrcode')).default;
    return await QRCode.toBuffer(qrContent, {
      type: 'png',
      width: 200,
      margin: 1,
      errorCorrectionLevel: 'M'
    });
  } catch (error) {
    return null;
  }
}


/**
 * The payment-code PICTURE of a bill as read, and which kind it is — 'qr' for the IRIS QR
 * (ΔΕΗ), 'barcode' for a provider that prints a barcode instead (ΕΥΔΑΠ, NOVA). The UI needs
 * to know which: a QR is square and a Code 128 is wide, so rendering one in the other's box
 * squashes it unreadably — and an unreadable payment code is worse than none. `{}` when the
 * bill has none. ONE function for both doors (BOTCARD F): the upload window's parse
 * (billmanager parseBills) and the bot's (telegramInboxScanner) draw the same code from the
 * same read fields.
 */
export async function paymentCodeOf(bill: {
  provider?: string;
  rfCode?: string;
  paymentCode?: string;
}): Promise<{ irisCodeBase64?: string; paymentCodeKind?: 'qr' | 'barcode' }> {
  // Never the IRIS QR for NOVA: that QR is ΔΕΗ's RF + amount code, and NOVA prints a
  // barcode of its RF instead (paymentBarcodeOf).
  const qrBuffer =
    bill.provider === 'nova'
      ? null
      : await generateIrisQr(bill.rfCode, bill.paymentCode);
  if (qrBuffer) {
    return { irisCodeBase64: qrBuffer.toString('base64'), paymentCodeKind: 'qr' };
  }
  // No rfCode — ΕΥΔΑΠ prints none, so the IRIS generator declines and the card
  // used to show nothing at all. Its payable code is the ΑΠΟΚΟΜΜΑ barcode.
  // ONLY its 41-digit payment string (eydap.ts PAYMENT_STRING): the 18-digit ΑΡ.
  // ΠΑΡΑΣΤΑΤΙΚΟΥ a PDF's text gives instead is a reference, not a payable code, and a
  // barcode of it invited the landlord to pay with it (review of BOTCARD).
  if (bill.provider === 'eydap' && !/^\d{41}$/.test(String(bill.paymentCode ?? ''))) {
    return {};
  }
  const { text: barcodeText, symbology } = paymentBarcodeOf(bill);
  const barcode = await generatePaymentBarcode(barcodeText, symbology);
  return barcode
    ? { irisCodeBase64: barcode.toString('base64'), paymentCodeKind: 'barcode' }
    : {};
}
/**
 * Provider-agnostic best-effort field recovery for a document that could NOT be
 * parsed (unknown provider, or a known-but-unimplemented one like ΕΥΔΑΠ).
 *
 * Purely so the operator can SEE what the OCR read and hand-create the έξοδο
 * from it. Strictly diagnostic:
 *  - no `billingId` is guessed — the provision number is provider-specific and a
 *    wrong one would silently match the bill to the wrong expense;
 *  - the amount is taken ONLY from an unambiguous total label. A bill states
 *    several euro figures (per-charge lines, prior balance, VAT), and picking the
 *    largest is exactly the prior-balance double-count trap recorded in
 *    BILL_OCR_INBOX_PLAN §17.5.2 — so if no total label is found, no amount is
 *    reported, and the operator types it from the document.
 */
export function salvageGenericFields(text: string): PartialBillFields {
  const out: PartialBillFields = {};
  if (!text) return out;

  // Total: only from an explicit "amount payable"-class label, same-line or on
  // the immediately following line (the scan layout). Greek decimal comma.
  const AMOUNT = /(\d{1,3}(?:[.\s]\d{3})*|\d+)[,.](\d{2})/;
  //
  // TWO TIERS, and the ORDER IS LOAD-BEARING (adversarial-review finding).
  // ΕΥΔΑΠ prints BOTH «ΜΕΡΙΚΟ ΣΥΝΟΛΟ» (current charges only) and «ΠΛΗΡΩΤΕΟ»
  // (what is actually owed, prior balances included) — and the subtotal comes
  // FIRST in the document. A single alternation scanned top-down therefore
  // returned the SUBTOTAL, so on a bill carrying a prior balance the card showed
  // LESS than the landlord owes; they would type that figure and the difference
  // would leave no trace on any surface. Silent UNDER-reporting reads as correct
  // everywhere (MONEY_SURFACE_MATRIX "absent representation").
  //
  // So: try the PAYABLE labels across the whole document first, and fall back to
  // a subtotal only when no payable label exists at all. §17.5.2's warning about
  // the prior-balance DOUBLE-count still holds — that trap is picking the largest
  // arbitrary figure, which this never does; it reads only labelled values.
  const PAYABLE_LABELS =
    /(?:Συνολικό\s+ποσό\s+πληρωμής|Συνολικ[όο]\s+ποσ[όο]\s+πληρωμ[ήη]ς|ΠΟΣΟ\s+ΠΛΗΡΩΜΗΣ|ΠΛΗΡΩΤΕΟ|Πληρωτέο\s+ποσ[όο]|Συνολικ[όο]\s+ποσ[όο])/i;
  const SUBTOTAL_LABELS = /(?:ΜΕΡΙΚΟ\s+ΣΥΝΟΛΟ)/i;
  const lines = text.split('\n');

  const amountNear = (label: RegExp): number | undefined => {
    for (let i = 0; i < lines.length; i++) {
      if (!label.test(lines[i])) continue;
      // On the label's OWN line take only the text AFTER the label, bounded.
      // `replace(label,' ')` kept the whole line and the amount pattern is unanchored, so on
      // the pdfjs digital path — where a whole page is joined into ONE line — this returned
      // the first amount anywhere on the page. The date helper below (`labelledDate`) was
      // fixed for precisely this and its comment says so; the AMOUNT helper two functions
      // above it was left, which is the one that decides what tenants are charged.
      const hit = lines[i].match(label);
      const sameLine =
        hit && hit.index !== undefined
          ? lines[i].slice(hit.index + hit[0].length, hit.index + hit[0].length + 48)
          : '';
      const candidates = [sameLine];
      for (let j = i + 1; j <= i + 2 && j < lines.length; j++) {
        candidates.push(lines[j]);
      }
      for (const c of candidates) {
        // A DOT-formatted date reads as money to the amount pattern:
        // "12.05.2026" yields 12.05 and "1.4.2026" yields 4.2 (found by
        // self-probe). ΔΕΗ and ΕΥΔΑΠ both print dot-dates, and a total label
        // sitting above one would put a DATE in the amount field of the card the
        // operator reads. Strip every date-shaped run before matching.
        const withoutDates = c
          .replace(/\d{1,2}[./]\d{1,2}[./]\d{2,4}/g, ' ')
          .replace(/\d{4}[./]\d{1,2}[./]\d{1,2}/g, ' ');
        const m = withoutDates.match(AMOUNT);
        if (m) {
          const n = parseFloat(`${m[1].replace(/[.\s]/g, '')}.${m[2]}`);
          if (!isNaN(n) && n > 0) return n;
        }
      }
    }
    return undefined;
  };

  out.totalAmount = amountNear(PAYABLE_LABELS) ?? amountNear(SUBTOTAL_LABELS);

  // Dates: report only labelled ones, never a bare date found anywhere.
  const labelledDate = (label: RegExp): Date | undefined => {
    for (let i = 0; i < lines.length; i++) {
      if (!label.test(lines[i])) continue;
      for (let j = i; j <= i + 2 && j < lines.length; j++) {
        // On the label's OWN line take only the text AFTER the label. Using
        // `replace(label,' ')` kept the rest of the line, and the date pattern is
        // unanchored — so on the pdfjs digital path, where a whole page is joined
        // into ONE line, this returned the first date anywhere on the page. On the
        // real ΕΥΔΑΠ bill that reported the ISSUE date (07/05) as the payment
        // DEADLINE, a month early, on the card the operator reads. Same bug and
        // same fix as findLabelledValue in deh.ts.
        let subject: string;
        if (j === i) {
          const hit = lines[i].match(label);
          subject =
            hit && hit.index !== undefined
              ? lines[i].slice(hit.index + hit[0].length)
              : '';
        } else {
          subject = lines[j];
        }
        const m = subject.match(/(\d{2})\/(\d{2})\/(\d{4})/);
        if (m) {
          const [, d, mo, y] = m;
          const dt = new Date(
            Date.UTC(parseInt(y), parseInt(mo) - 1, parseInt(d))
          );
          // Reject a rolled-over invalid OCR date (e.g. 31/02) rather than
          // reporting a date the document never stated.
          if (
            dt.getUTCFullYear() === parseInt(y) &&
            dt.getUTCMonth() === parseInt(mo) - 1 &&
            dt.getUTCDate() === parseInt(d)
          ) {
            return dt;
          }
        }
      }
    }
    return undefined;
  };
  // NOTE on the 2-line lookahead: it is deliberately too short for a fully
  // COLUMNAR bill. On the real ΕΥΔΑΠ scan, «ΛΗΞΗ ΠΡΟΘΕΣΜΙΑΣ ΠΛΗΡΩΜΗΣ» is
  // followed by three MORE labels before any value, so its date is 4 lines away
  // and this returns undefined — correct, because the first date-shaped line
  // within reach belongs to a different column. Reporting no date beats
  // reporting another field's date. (BILL_OCR_INBOX_PLAN §17.4: ΕΥΔΑΠ needs
  // positional column pairing, which is Slice 3 work, not salvage's job.)
  out.dueDate = labelledDate(
    /(?:ΕΞΟΦΛΗΣΗ\s+ΕΩΣ|Εξόφληση\s+έως|ΛΗΞΗ\s+ΠΡΟΘΕΣΜΙΑΣ(?:\s+ΠΛΗΡΩΜΗΣ)?|ΗΜ\.?\/?ΝΙΑ\s+ΛΗ[ΞΕ]?[ΕΩ]?ΩΣ|Ημερομηνία\s+λήξης)\s*:?/i
  );
  // `ΗΜΝΙΑ` (no slash) and `ΗΜ/ΝΙΑ` both occur in ONE real ΕΥΔΑΠ scan — the OCR
  // drops the slash in the top block and keeps it in the payment stub. The
  // stub's copy sits directly above its value, which is the one this finds.
  out.issueDate = labelledDate(
    /(?:Ημ\.?\/?νία\s+[ΈΕ]κδοσης|ΗΜ\.?\/?ΝΙΑ\s+[ΈΕ]ΚΔΟΣΗΣ|ΗΜΕΡΟΜΗΝΙΑ\s+[ΈΕ]ΚΔΟΣΗΣ|Ημερομηνία\s+[ΈΕ]κδοσης)\s*:?/i
  );

  // RF: only if the ISO-11649 checksum passes — an OCR'd RF with a dropped digit
  // would otherwise be shown as if it were a usable payment reference.
  const rf = text.match(/(RF\d{15,30})/);
  if (rf && isValidRF(rf[1])) out.rfCode = rf[1];

  return out;
}

// the reader's fall-back to text alone, and a page it read with no usable box, said once per process
let warnedNoBoxes = false;
let warnedBadBoxes = false;

/**
 * AMOUNT-2: one picture's text and, where the reader gives them, its lines' boxes (each marked
 * with its `page`), from ONE reading. A reader that gives no boxes: the text alone, as before.
 */
async function readPicture(
  png: Buffer,
  page: number
): Promise<{ text: string; layout?: TextLayout }> {
  const ocr = await import('./ocr.js');
  if (typeof ocr.ocrImageLines !== 'function') {
    if (!warnedNoBoxes) {
      warnedNoBoxes = true;
      logger.warn('the bill reader gave no line boxes: amounts are paired by text order');
    }
    return { text: await ocr.ocrImage(png) };
  }
  const { text, layout } = await ocr.ocrImageLines(png);
  const lines = Array.isArray(layout) && layout.length ? layout : [null];
  const marked = lines.map((b) => (b ? { ...b, page } : null));
  // R14: the boxes are handed over even when none is usable: the parsers then read no amount.
  // (Only a warning is decided here: a box this look cannot read is the second reader's matter,
  // and today's reading of the page must not depend on it: D2.)
  let usable = true;
  try {
    usable = !/\S/.test(text) || !!usableLayout(text.split('\n'), marked);
  } catch {
    usable = false;
  }
  if (!usable && !warnedBadBoxes) {
    warnedBadBoxes = true;
    logger.warn('the bill reader gave no usable line boxes for a page it read: its amounts are not read');
  }
  return { text, layout: marked };
}

/**
 * AMOUNT-G: the second reader (the figure on its label's own row, by the boxes, amountrow.ts)
 * CHECKS today's reading; it never replaces it. The value is today's, read by today's code; an
 * amount is KEPT only when the second reader, run on the same lines and boxes, accepts the SAME
 * amount to the cent: the payable, and what the tenants are charged (the share, or the payable
 * where the bill states no separate share). An amount not kept is not read: the bill is read only
 * in part, as today's parser marks a bill whose amount it could not read (`notRead`), never with
 * the payable charged in place of an unread share. So no figure can come out that today's code
 * would not give, and a bill today's code refuses or reads in part is returned as it is.
 */
export function keptWhenSecondAgrees(
  today: BillParseResult,
  second: BillParseResult,
  notRead: (bill: ParsedBill) => BillParseResult
): BillParseResult {
  if (!today.success || !today.bill) return today;
  const cents = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 100) : NaN);
  const charged = (b: ParsedBill) => b.chargeableAmount ?? b.totalAmount;
  const agrees =
    second.success &&
    !!second.bill &&
    cents(second.bill.totalAmount) === cents(today.bill.totalAmount) &&
    cents(charged(second.bill)) === cents(charged(today.bill));
  return agrees ? today : notRead(today.bill);
}

function checked(
  today: BillParseResult,
  layout: TextLayout | undefined,
  second: (layout: TextLayout) => BillParseResult,
  notRead: (bill: ParsedBill) => BillParseResult
): BillParseResult {
  // a PDF's own text layer has no boxes: today's reading stands, unchecked, as before
  if (!layout) return today;
  // today refused it or read it in part: today's result, the second reader not even asked
  const bill = today.success ? today.bill : undefined;
  if (!bill) return today;
  // D2: the second reader only checks. Whatever it does, throws or returns what is no reading,
  // is «not confirmed»: the amount is not read, today's every other field stands.
  try {
    return keptWhenSecondAgrees(today, second(layout), notRead);
  } catch (err: any) {
    logger.warn(
      `the second bill reader failed on a page (${err?.constructor?.name ?? typeof err}): its amounts are not read`
    );
    return notRead(bill);
  }
}

export async function parseBillPdf(buffer: Buffer): Promise<BillParseResult> {
  let text: string;
  // the lines' boxes of a page read by the recogniser (none for a PDF's text layer)
  let layout: TextLayout | undefined;
  /**
   * WHICH of the three routes produced `text`. Only this function knows, and the card
   * needs it: a figure lifted verbatim from a PDF's own text layer is trustworthy in a
   * way an OCR'd photograph is not, and that is the single thing the provenance label
   * exists to tell the operator.
   *
   * It is tracked HERE because every attempt to infer it downstream has been wrong in
   * one direction or the other. The dialog first tested `result.ocrText`, which the
   * server sets only on a FAILED parse, so every successfully-parsed photo was labelled
   * «Από το PDF». The correction tested `parsed.ocrText`, which the server sets
   * UNCONDITIONALLY from `rawText` — and all three routes below assign `text`, so that
   * is always truthy and every bill became «Από την εικόνα (OCR)», including a digital
   * PDF. Two constants in a row. The mode is not inferable from the payload; it has to
   * be reported.
   */
  let textSource: 'pdf-text' | 'pdf-ocr' | 'image-ocr';

  const isPdf =
    buffer.length >= 4 && buffer.subarray(0, 4).toString('ascii') === '%PDF';

  if (isPdf) {
    text = await extractTextFromPdf(buffer);
    textSource = 'pdf-text';
    // Scanned / image-only PDF (no text layer — e.g. CamScanner export, which
    // is exactly how many bills arrive). Rasterize each page to an image via
    // pdfium (pure WASM) and OCR every page, joining with the same PAGE BREAK
    // separator the digital multi-page path uses.
    // H3: measure REAL text — strip the injected PAGE BREAK separators first, or
    // an N-page image-only PDF reads as ~15N non-space chars of separator and
    // wrongly skips OCR (a 4+-page scan cleared the old 50-char gate).
    const realTextLen = text
      .split(PAGE_BREAK)
      .join('')
      .replace(/\s/g, '').length;
    if (realTextLen < 50) {
      const { rasterizePdfToImages } = await import('./ocr.js');
      const pages = await rasterizePdfToImages(buffer);
      const pageTexts: string[] = [];
      const pageLayouts: (TextLayout | undefined)[] = [];
      for (const [k, png] of pages.entries()) {
        const read = await readPicture(png, k);
        pageTexts.push(read.text);
        pageLayouts.push(read.layout);
      }
      text = pageTexts.join(PAGE_BREAK);
      // PAGE_BREAK puts one line of its own between two pages
      if (pageLayouts.length && pageLayouts.every(Boolean)) {
        layout = pageLayouts.flatMap((l, k) => (k ? [null, ...l!] : l!));
      }
      // A scanned PDF is OCR'd exactly like a photograph, so it must NOT be presented
      // as a text-layer read — the figures carry the same OCR risk.
      textSource = 'pdf-ocr';
    }
  } else {
    // Image file (JPEG/PNG/WEBP) — OCR in-process via paddleocr + WASM.
    ({ text, layout } = await readPicture(buffer, 0));
    textSource = 'image-ocr';
  }

  const provider = detectProvider(text);
  if (!provider) {
    return {
      success: false,
      error: 'Δεν αναγνωρίστηκε ο πάροχος',
      rawText: text,
      textSource,
      // Even with no provider marker, generic money/date/RF shapes are usually
      // readable and are what let the operator create the έξοδο by hand instead
      // of being told only that the parse failed. Measured on the three real
      // NOVA bills, which have no marker in detectProvider at all.
      partial: salvageGenericFields(text)
    };
  }

  switch (provider) {
    case 'deh': {
      // Slice 6 — surface the raw text so the confirm step can build matchKeys.
      // AMOUNT-G: today's reading, checked by the second reader on the same lines and boxes
      const parsed = checked(parseDehBill(text), layout, (l) => parseDehBill(text, l), dehAmountNotRead);
      return { ...parsed, rawText: text, textSource, detectedProvider: 'deh' };
    }
    case 'eydap': {
      // Slice 3. The two things that kept this branch unimplemented — a ~3-month
      // consumption period and a prior-balance line — are now REPORTED rather than
      // used as reasons to refuse the bill: `warnings` carries
      // 'period-spans-multiple-months' and 'prior-balance-included-in-payable', and
      // `chargeableAmount` (ΜΕΡΙΚΟ ΣΥΝΟΛΟ) is kept apart from `totalAmount`
      // (ΠΛΗΡΩΤΕΟ) so tenants are never split the landlord's arrears.
      //
      // The parser does NOT decide κοινόχρηστος vs ιδιωτικός — that is the
      // matcher's answer, from WHICH list the number is found in (a shared meter
      // → water_common split by χιλιοστά; an apartment → water_private on that
      // unit alone). A parser that guessed would file a whole building's water on
      // one flat, or split one flat's water across the building.
      // AMOUNT-G: today's reading, checked by the second reader on the same lines and boxes
      const parsed = checked(
        parseEydapBill(text, textSource),
        layout,
        (l) => parseEydapBill(text, textSource, l),
        eydapAmountNotRead
      );
      return { ...parsed, rawText: text, textSource, detectedProvider: 'eydap' };
    }
    case 'nova': {
      // A NOVA bill states what is to be PAID (`totalAmount`) apart from what THIS bill
      // charges (`chargeableAmount`), so a previous balance is never split; see nova.ts.
      const parsed = parseNovaBill(text);
      return { ...parsed, rawText: text, textSource, detectedProvider: 'nova' };
    }
    case 'epa':
      return {
        success: false,
        error: 'Ο πάροχος ΕΠΑ δεν υποστηρίζεται ακόμα',
        rawText: text,
        textSource,
        detectedProvider: 'epa',
        partial: salvageGenericFields(text)
      };
    default:
      return {
        success: false,
        error: 'Μη υποστηριζόμενος πάροχος',
        rawText: text,
        textSource,
        partial: salvageGenericFields(text)
      };
  }
}
