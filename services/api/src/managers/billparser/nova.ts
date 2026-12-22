/**
 * NOVA (telephone / internet) bill parser.
 *
 * Written against the landlord's three real NOVA bills (CamScanner PDFs without a text
 * layer, OCR'd by the app's own engine) and their PDF text-layer form. No value of those
 * bills is in this file or in its tests: the layout is described in words only.
 *
 * WHAT THE BILL PRINTS. A header of «label:» / value pairs (invoicing date, issue date,
 * account number, customer code, contract number, ΑΦΜ), the telephone line, the period
 * «Από DD.MM.YYYY έως DD.MM.YYYY», a ledger of charge lines that add up in two steps
 *   fixed charge [+ charges outside the fixed one] = total without fees and VAT
 *   total without + subscriber fees + VAT           = total with fees and VAT
 * then «Ποσό πληρωμής γι' αυτόν τον μήνα» (= the total with fees and VAT), a
 * «Προηγούμενο υπόλοιπο» box ONLY when an earlier bill was left unpaid, «Συνολικό ποσό
 * πληρωμής» (= this month + that balance), the due date under «Να θυμηθώ να τον εξοφλήσω
 * έως» in dot form, and the RF in spaced groups under «Κωδικός Πληρωμής και Ανάθεσης
 * Πάγιας Εντολής» (a standing-order code: the SAME on every bill of the connection, so it
 * names the payee account, not the bill).
 *
 * WHAT THE OCR DOES TO IT, on the real scans:
 *   · values usually sit on the line after their label, but two of three scans print a
 *     ledger figure ABOVE its label, with another label between (the VAT, the total with
 *     fees) — so a label → next-line rule would pair a label with its neighbour's figure;
 *   · two-line labels come apart («Συνολικό ποσό» / «πληρωμής», «Προηγούμενο» / … /
 *     «υπόλοιπο», «Ποσό πληρωμής» / … / «γι αυτόν τον μήνα»);
 *   · vowels are misread inside labels («Λογοριασμού», «Σύμβοσης», «Πελότη», «τέάλη»,
 *     «κοι»), and «Από» / «έως» come out as «Anό» / «tως».
 *
 * SO THE MONEY IS READ BY THE BILL'S OWN ARITHMETIC, not by pairing labels: every figure
 * of the ledger that the identities above do not confirm makes the money MISSING. A
 * wrong figure here is a wrong charge to tenants, and a confidently mis-assigned field is
 * worse than a missing one. The same for the period: two dates on one «Από … έως …» line
 * or nothing.
 *
 * THE KEY is the contract number («Αριθμός Σύμβασης»): the same on every bill of one
 * connection. The account number changes with every bill (it is the invoice), the
 * customer code can hold several contracts, and the telephone number is not what the
 * landlord records on the δαπάνη.
 */
import {
  BillParseResult,
  ParsedBill,
  PartialBillFields,
  normalizeBillingId
} from './types.js';
import { isValidRF } from './matching.js';

// ─── value shapes ────────────────────────────────────────────────────────────────

/**
 * A euro figure as NOVA prints it: «1.234,56 €», a COMMA before exactly two decimals. The
 * comma is what tells a figure from a dot date («10.04.2026») or the customer code
 * («1.99900042»), so a figure the OCR printed with a dot is not read: the ledger then
 * fails its identities and the bill is refused, never misread.
 */
// A minus BEFORE or AFTER the figure makes it negative («-6,00 €», «6,00 €-», «6,00- €»): a
// credit printed with a trailing minus read as a positive balance would be charged as arrears.
const MONEY =
  /([-−]\s?)?(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})(?!\d)(?:\s?€)?([-−](?!\d))?/g;
/** A date, slash or dot form, read with UTC (see parseDate). No digit glued after the year. */
const DATE = /(\d{2})[./](\d{2})[./](\d{4})(?!\d)/;
/**
 * The contract number, in the shape the landlord's three real bills print it: exactly
 * EIGHT digits. A shorter run is a value the OCR cut, a longer one another number (the
 * telephone line has ten, the account number ten, the ΑΦΜ nine): neither is the key.
 */
const CONTRACT_VALUE = /^\d{8}(?=\s|$)/;

// ─── labels (OCR-tolerant on the vowels it misreads) ────────────────────────────

const CONTRACT_LABEL = /Αριθμ[όο]ς\s+Σ[ύυ]μβ[αοόά]σης\s*:?/i;
const ISSUE_LABEL = /Ημερομην[ίι][αοόά]\s+[ΈΕ]κδοσης\s*:?/i;
const DUE_LABEL = /εξοφλ[ήη]σω\s+[έε]ως\s*:?/i;
/** The payment code's label: on the OCR it can sit between the due date's label and its date. */
const PAYMENT_CODE_LABEL = /^Κωδικ[όο]ς\s+Πληρωμ[ήη]ς(?:\s|$)/i;
/** «περιλαμβάνονται τέλη και ΦΠΑ», printed under the total: it, too, can land there. */
const INCLUDES_NOTE = /^περιλ\S*\s+τ\S{1,4}\s+κ[αο]ι\s+Φ[ΠΗ]Α$/i;
/** The lines that can stand between the due date's label and its date, owning no date. */
const DUE_INTERLOPERS = new RegExp(
  `${PAYMENT_CODE_LABEL.source}|${INCLUDES_NOTE.source}`,
  'i'
);
/**
 * The payment code's OWN label, «Κωδικός Πληρωμής και Ανάθεσης Πάγιας Εντολής», with the
 * letters the OCR misreads («κοι», «Ανόθεσης», «Πάγιος», «Πάιας», «Εντολίής»). Only an RF under it is
 * the bill's: a page can print another connection's RF elsewhere.
 */
const RF_LABEL =
  /Κωδικ[όο]ς\s+Πληρωμ[ήη]ς\s+κ[αο]ι\s+Αν[άαόο]θεσης\s+Π\S{1,5}\s+Εντολ\S*/i;
const FIXED_LABEL = /Χρ[εέ]ωση\s+Παγ[ίι]ου/i;
const NET_LABEL = /χωρ[ίι]ς\s+τ\S{1,4}\s+κ[αο]ι\s+Φ[ΠΗ]Α\s*\)?/i;
/** «(γι' αυτόν τον μήνα)» — the second line of «Ποσό πληρωμής γι' αυτόν τον μήνα». */
const MONTH_LABEL = /γι\s?['’΄`]?\s*[αοa][υu]τ[όοo]ν\s+τον\s+μ[ήη]να/i;
const TOTAL_LABEL = /Συνολικ[όο]\s+ποσ[όο](?:\s+πληρωμ[ήη]ς)?/i;
/** The second line of «Συνολικό ποσό» / «πληρωμής» when the OCR breaks it. */
const TOTAL_LABEL_TAIL = /^πληρωμ[ήη]ς$/i;
/** «Προηγούμενο υπόλοιπο» on one line, or its second word alone on a line of its own. */
const PREVIOUS_LABEL = /Προηγο[ύυ]μενο\s+υπ[όο]λοιπο|^\s*υπ[όο]λοιπο\s*$/im;
/** The period's own label: the bill's title «Ο μηνιαίος λογαριασμός μου» (OCR «γιογαριασμός»). */
const PERIOD_TITLE = /Ο\s+μηνια[ίι]ος\s+\S*αριασμ[όο]ς\s+μου/i;
/** The period: «Από» (OCR «Anό», «Αnό»), a date, «έως» (OCR «tως») or a dash, a date. */
const PERIOD =
  /^[ΑAa][πnΠΝ][όοo]\s+(\d{2}[./]\d{2}[./]\d{4})(?!\d)\s+(?:[έεeE]?ως|[tτ]ως|[-–—])\s+(\d{2}[./]\d{2}[./]\d{4})(?!\d)/;
/** «(με τέλη και ΦΠΑ)»: the label of the total with fees, which can stand under the month's. */
const GROSS_LABEL = /\(\s*με\s+τ\S{1,4}\s+κ[αο]ι\s+Φ[ΠΗ]Α\s*\)\s*$/i;
/**
 * A previous balance as one SIGNED figure: a credit is a minus before or after the number
 * (with or without a space, with or without «€»), parentheses, or «ΠΙΣΤΩΤΙΚΟ» beside it.
 */
const BALANCE_VALUE =
  /^(?:ΠΙΣΤΩΤΙΚΟ\s*:?\s*)?\(?\s*[-−]?\s?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?!\d)\s?€?\s?\)?(?:\s?[-−](?![\s€]*\d))?\s?€?(?:\s*ΠΙΣΤΩΤΙΚΟ)?/i;

/** How far past a label, on its own line, a value may begin and still be its value. */
const SAME_LINE_REACH = 6;

// ─── primitives ──────────────────────────────────────────────────────────────────

function moneyOf(m: RegExpMatchArray | RegExpExecArray): number {
  const n = parseFloat(`${m[2].replace(/\./g, '')}.${m[3]}`);
  return m[1] || m[4] ? -n : n;
}

/** Every euro figure in a stretch of text, in order. */
function figuresIn(text: string): number[] {
  return [...text.matchAll(MONEY)].map(moneyOf);
}

/**
 * «10/03/2026» or «10.03.2026» → UTC Date. UTC because `computeChargeTerm` reads the
 * UTC month; a calendar-impossible OCR read (31/02) is refused, not rolled over.
 */
function parseDate(raw: string | null | undefined): Date | null {
  const m = raw ? raw.match(DATE) : null;
  if (!m) return null;
  const d = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const y = parseInt(m[3], 10);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d
  ) {
    return null;
  }
  return dt;
}

/** Every place `label` matches on one line: where it starts and ends. */
function labelsOn(
  line: string,
  label: RegExp
): { start: number; end: number }[] {
  const g = new RegExp(
    label.source,
    label.flags.includes('g') ? label.flags : `${label.flags}g`
  );
  const out: { start: number; end: number }[] = [];
  for (const m of line.matchAll(g)) {
    if (m.index === undefined || !m[0].length) continue;
    out.push({ start: m.index, end: m.index + m[0].length });
  }
  return out;
}

/**
 * The values of a label, one per place the document prints it — EVERY place, also several
 * on one line (a PDF text layer gives a whole page as one line): right after the label
 * (up to the label's next print), else, when the label ends its line, the whole of the next
 * non-empty line (the OCR), skipping only lines that `skip` names, which must be
 * value-less labels. A value must have exactly `shape`, with nothing glued to it.
 * `unread` counts the prints of the label with no such value where it belongs: the page
 * printed the field and it could not be read, which is not the same as «not printed».
 */
function valuesAfter(
  text: string,
  label: RegExp,
  shape: RegExp,
  skip?: RegExp
): { values: string[]; unread: number } {
  const values: string[] = [];
  let unread = 0;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const hits = labelsOn(lines[i], label);
    hits.forEach((hit, k) => {
      const until = k + 1 < hits.length ? hits[k + 1].start : lines[i].length;
      const after = lines[i].slice(hit.end, until);
      const lead = after.length - after.trimStart().length;
      const same = after.trimStart().match(shape);
      if (same && same.index === 0 && lead <= SAME_LINE_REACH) {
        values.push(same[0]);
        return;
      }
      // Only when the label ENDS its line does the value belong to the next one.
      if (after.trim() || k + 1 < hits.length) {
        unread++;
        return;
      }
      for (let j = i + 1, seen = 0; j < lines.length && seen < 2; j++) {
        const line = lines[j].trim();
        if (!line) continue;
        if (skip && skip.test(line)) {
          seen++;
          continue;
        }
        const m = line.match(shape);
        if (m && m.index === 0 && m[0].length === line.length) {
          values.push(m[0]);
          return;
        }
        break;
      }
      unread++;
    });
  }
  return { values, unread };
}

/**
 * The one value a field has, or null: printed nowhere, or printed twice with two
 * DIFFERENT values (then the page does not say which is the bill's, and a guess is
 * exactly what this parser refuses to make). `same` says when two prints are one value.
 */
function single<T>(
  values: T[],
  same: (a: T, b: T) => boolean,
  unread = 0
): T | null {
  if (!values.length || unread) return null;
  return values.every((v) => same(v, values[0])) ? values[0] : null;
}
const sameText = (a: string, b: string) => a === b;
const sameDate = (a: Date | null, b: Date | null) =>
  !!a && !!b && a.getTime() === b.getTime();

const MONEY_ALONE =
  /[-−]?\s?(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}(?!\d)(?:\s?€)?(?:[-−](?!\d))?(?:\s?€)?/;
/** The one figure a label holds (see `single`), from the text from `from` on. */
function figureAfter(
  text: string,
  label: RegExp,
  skip?: RegExp,
  from = 0
): number | null {
  const { values, unread } = valuesAfter(
    text.slice(from),
    label,
    MONEY_ALONE,
    skip
  );
  const figures = values.map((v) => {
    const m = [...v.matchAll(MONEY)][0];
    return m ? moneyOf(m) : NaN;
  });
  const v = single(figures, near, unread);
  return v === null || Number.isNaN(v) ? null : v;
}

/** Where a label first occurs in the text from `from` on: its start and its end, or null. */
function spanOf(
  text: string,
  label: RegExp,
  from = 0
): { start: number; end: number } | null {
  const m = text.slice(from).match(label);
  return m && m.index !== undefined
    ? { start: from + m.index, end: from + m.index + m[0].length }
    : null;
}

function near(a: number, b: number): boolean {
  return Math.abs(a - b) < 0.005;
}
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * An RF at the START of `line`, printed in groups of four («RF00 0000 … 0») or unspaced.
 * Groups are joined while they stay within the ISO 11649 length and STOP after the short
 * closing group, so a number printed after the code on the same line is not glued onto
 * it. Kept only if its checksum passes: the card draws a code from it, and a code that
 * scans with one wrong digit pays a wrong account.
 */
function rfAtStart(line: string): string | undefined {
  const tokens = line
    .trim()
    .slice(0, 40)
    .split(/[ \t]+/);
  let code = tokens[0];
  if (!/^RF\d{2}[0-9A-Z]{0,21}$/.test(code)) return undefined;
  if (code.length < 8) {
    for (const tok of tokens.slice(1)) {
      // Not only groups of four: at a small size the OCR runs two groups together.
      if (!/^[0-9A-Z]{1,21}$/.test(tok) || code.length + tok.length > 25) break;
      code += tok;
      if (tok.length < 4) break;
    }
  }
  return isValidRF(code) ? code : undefined;
}

/**
 * The bill's RF: the one under its OWN label, never another RF of the page (a NOVA page
 * can print another connection's code). On a text layer it follows the label; on the OCR
 * it is the line after, with at most the due date between (its date is printed beside).
 * Two different RFs under the label, or none that passes its checksum: no RF.
 */
function readRf(text: string): string | undefined {
  const found: (string | undefined)[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const hits = labelsOn(lines[i], RF_LABEL);
    hits.forEach((hit, k) => {
      const until = k + 1 < hits.length ? hits[k + 1].start : lines[i].length;
      const after = lines[i].slice(hit.end, until).trim();
      if (after || k + 1 < hits.length) {
        found.push(rfAtStart(after));
        return;
      }
      for (let j = i + 1, seen = 0; j < lines.length && seen < 2; j++) {
        const line = lines[j].trim();
        if (!line) continue;
        if (/^\d{2}[./]\d{2}[./]\d{4}$/.test(line)) {
          seen++;
          continue;
        }
        found.push(rfAtStart(line));
        return;
      }
      found.push(undefined);
    });
  }
  const rf = single(found, (a, b) => a === b);
  return rf || undefined;
}

/**
 * The period, under its own label (the bill's title): the «Από … έως …» right after it on
 * a text layer, or within the next lines of the OCR, where the balance box's words and
 * figure can stand between. A line with any other number ends the search. Two different
 * periods under the title: no period.
 */
function readPeriod(text: string): { start: Date; end: Date } | null {
  const found: { start: Date | null; end: Date | null }[] = [];
  const lines = text.split('\n');
  const asPeriod = (s: string) => {
    const m = s.match(PERIOD);
    return m ? { start: parseDate(m[1]), end: parseDate(m[2]) } : null;
  };
  let unread = 0;
  for (let i = 0; i < lines.length; i++) {
    const hits = labelsOn(lines[i], PERIOD_TITLE);
    hits.forEach((hit, k) => {
      const until = k + 1 < hits.length ? hits[k + 1].start : lines[i].length;
      const after = lines[i].slice(hit.end, until).trim();
      if (after || k + 1 < hits.length) {
        const p = asPeriod(after);
        if (p) found.push(p);
        else unread++;
        return;
      }
      const before = found.length;
      for (let j = i + 1, seen = 0; j < lines.length && seen < 4; j++) {
        const line = lines[j].trim();
        if (!line) continue;
        seen++;
        const m = line.match(PERIOD);
        if (m && m[0].length === line.length) {
          found.push({ start: parseDate(m[1]), end: parseDate(m[2]) });
          continue;
        }
        // Words of another box, or its figure, may stand between; any other number may not.
        if (
          !/\d/.test(line) ||
          new RegExp(`^${MONEY_ALONE.source}$`).test(line) ||
          new RegExp(`${BALANCE_VALUE.source}$`, 'i').test(line)
        )
          continue;
        break;
      }
      if (found.length === before) unread++;
    });
  }
  const p = single(
    found,
    (a, b) => sameDate(a.start, b.start) && sameDate(a.end, b.end),
    unread
  );
  return p && p.start && p.end ? { start: p.start, end: p.end } : null;
}

/** A balance figure with its sign as printed (see BALANCE_VALUE), or NaN when it says two. */
function signedBalance(raw: string): number {
  const m = raw.match(/(\d{1,3}(?:\.\d{3})+|\d+),(\d{2})/);
  if (!m) return NaN;
  const n = parseFloat(`${m[1].replace(/\./g, '')}.${m[2]}`);
  const at = raw.indexOf(m[0]);
  const head = raw.slice(0, at);
  const tail = raw.slice(at + m[0].length);
  const open = head.includes('(');
  if (open !== tail.includes(')')) return NaN;
  const credits = [
    /[-−]/.test(head),
    /[-−]/.test(tail),
    open,
    /ΠΙΣΤΩΤΙΚΟ/i.test(raw)
  ].filter(Boolean).length;
  if (credits > 1) return NaN;
  return credits ? -n : n;
}

// ─── the money: read by the bill's own arithmetic ────────────────────────────────

type Money = { total: number; month: number; previous: number | null };

/**
 * The three figures, or null when the ledger does not prove them.
 *
 *  1. Between «Χρέωση Παγίου» and «(χωρίς τέλη και ΦΠΑ)» stand the charge lines; they
 *     add up to the total without fees and VAT, which is the first figure after its label.
 *  2. Between that label and «Συνολικό ποσό πληρωμής» stand that total, the fees and VAT
 *     (in whatever order the OCR emits them), the total with fees and VAT, and the month
 *     figure: the bill prints the month figure twice, so the last two are equal, and the
 *     first plus the ones between add up to them.
 *  3. What is to be paid equals the month plus the previous balance (none: plus 0).
 *
 * A positional window and identities rather than label pairs, because the OCR puts the
 * VAT and the total with fees above their own labels and the month's label above the
 * total with fees (all seen on the real scans or their renders); the identities, not the
 * order, say which figure is which. A figure from elsewhere that falls inside the window
 * breaks an identity, and the bill is refused.
 */
function readMoney(text: string): Money | null {
  const fixed = spanOf(text, FIXED_LABEL);
  const net = fixed && spanOf(text, NET_LABEL, fixed.end);
  // The month's own box, and after it the bill's summary: what is to be paid is the
  // «Συνολικό ποσό πληρωμής» of THAT block, never one printed earlier on the page (an
  // instalment plan prints its own). Two different totals in the summary: no amount.
  const monthAt = net && spanOf(text, MONTH_LABEL, net.end);
  const totalAt = monthAt && spanOf(text, TOTAL_LABEL, monthAt.end);
  if (!fixed || !net || !monthAt || !totalAt) return null;
  const total = figureAfter(text, TOTAL_LABEL, TOTAL_LABEL_TAIL, monthAt.end);
  if (total === null) return null;

  // This bill's amount from ITS label («… γι' αυτόν τον μήνα»), never from a position: the
  // total with fees can stand between the label and its figure, and is the same figure.
  const month = figureAfter(text, MONTH_LABEL, GROSS_LABEL, net.end);
  if (month === null) return null;

  const lines = figuresIn(text.slice(fixed.end, net.start));
  const ledger = figuresIn(text.slice(net.end, totalAt.start));
  if (!lines.length || ledger.length < 4) return null;
  const netAmount = ledger[0];
  const gross = ledger[ledger.length - 2];
  // The bill prints its month figure twice (the total with fees, and the month's box), and
  // those two close the ledger: anything else there breaks an identity below.
  if (!near(ledger[ledger.length - 1], month)) return null;
  const feesAndVat = ledger.slice(1, -2).reduce((s, v) => s + v, 0);
  const chargeLines = lines.reduce((s, v) => s + v, 0);
  if (!near(chargeLines, netAmount)) return null;
  if (!near(netAmount + feesAndVat, gross) || !near(gross, month)) return null;

  // A balance that is PRINTED is read as one signed figure, or the amounts are not read:
  // a printed balance taken as none would make a total that includes it look like this
  // month's alone, or a credit look like arrears.
  let previous: number | null = null;
  if (PREVIOUS_LABEL.test(text)) {
    const { values, unread } = valuesAfter(text, PREVIOUS_LABEL, BALANCE_VALUE);
    const signed = single(
      values.map(signedBalance),
      (a, b) => near(a, b),
      unread
    );
    if (signed === null || Number.isNaN(signed)) return null;
    previous = signed;
  }
  if (!near(month + (previous ?? 0), total)) return null;
  return { total, month, previous };
}

/**
 * A NOVA BILL, not a page that names NOVA: the company's legal name with the bill's own
 * key label (the contract number) and its total's label. A leaflet or an advert on
 * another company's bill prints the name and neither label.
 */
export function looksLikeNovaBill(text: string): boolean {
  return (
    /NOVA\s+TELECOMMUNICATIONS/i.test(text) &&
    CONTRACT_LABEL.test(text) &&
    TOTAL_LABEL.test(text)
  );
}

// ─── the parser ──────────────────────────────────────────────────────────────────

export function parseNovaBill(text: string): BillParseResult {
  const missing: string[] = [];

  // The key. Not the account number even as a fallback: it changes with every bill, so
  // a bill keyed on it would never find last month's δαπάνη, and the create-expense
  // prefill would stamp a one-off invoice number onto a new δαπάνη.
  // ONLY from its own label and of its own shape: with the value hidden the next line is
  // another number (the telephone line, on the real layout), and that is never the key.
  const keys = valuesAfter(text, CONTRACT_LABEL, CONTRACT_VALUE);
  const contract = single(keys.values, sameText, keys.unread);
  if (!contract) missing.push('billingId');

  const money = readMoney(text);
  if (!money || !(money.total >= 0)) missing.push('totalAmount');

  const period = readPeriod(text);
  const periodStart = period?.start;
  const periodEnd = period?.end;
  if (
    !periodStart ||
    !periodEnd ||
    periodEnd.getTime() <= periodStart.getTime()
  ) {
    missing.push('period');
  }

  // The issue date is REQUIRED: it decides the month the bill is charged to, and without
  // it the month would be derived from the period, which is the PREVIOUS month's.
  const dates = (label: RegExp, skip?: RegExp) => {
    const { values, unread } = valuesAfter(text, label, DATE, skip);
    const read = values.map((v) => parseDate(v));
    return { read, unread, date: single(read, sameDate, unread) || undefined };
  };
  const issue = dates(ISSUE_LABEL);
  const issueDate = issue.date;
  if (!issueDate) missing.push('issueDate');
  // Not required (the bill is charged without it), but printed and unread, or printed twice
  // with two different values: missing.
  const due = dates(DUE_LABEL, DUE_INTERLOPERS);
  const dueDate = due.date;
  if ((due.read.length || due.unread) && !dueDate) missing.push('dueDate');
  const rfCode = readRf(text);

  if (missing.length) {
    const partial: PartialBillFields = { missingFields: missing };
    if (contract) {
      partial.billingId = contract;
      partial.billingIdNormalized = normalizeBillingId(contract);
    }
    if (money) partial.totalAmount = money.total;
    if (periodStart) partial.periodStart = periodStart;
    if (periodEnd) partial.periodEnd = periodEnd;
    if (issueDate) partial.issueDate = issueDate;
    if (dueDate) partial.dueDate = dueDate;
    if (rfCode) partial.rfCode = rfCode;
    return {
      success: false,
      // The ΕΥΔΑΠ sentence with NOVA's name and without field codes: the card names the
      // missing fields itself, in the reader's language, from `missingFields`.
      error: 'Ο λογαριασμός NOVA διαβάστηκε μερικώς.',
      detectedProvider: 'nova',
      partial
    };
  }

  const { total, month, previous } = money as Money;
  // A previous balance is an EARLIER bill's cost, already charged with that bill: it is
  // paid now and divided between nobody. A credit (a negative balance) only lowers what is
  // paid; this month's cost is still this month's figure.
  const owesBalance = previous !== null && previous > 0.005;
  const bill: ParsedBill = {
    provider: 'nova',
    billingId: contract as string,
    billingIdNormalized: normalizeBillingId(contract as string),
    totalAmount: total,
    chargeableAmount: month,
    priorBalance: owesBalance ? round2(previous as number) : undefined,
    periodStart: periodStart as Date,
    periodEnd: periodEnd as Date,
    issueDate,
    dueDate,
    rfCode,
    // No `paymentCode`: NOVA prints no amount code, and the IRIS QR is ΔΕΗ's RF + amount
    // code. The card's barcode is the RF (see paymentBarcodeOf below).
    warnings: owesBalance ? ['prior-balance-included-in-payable'] : undefined
  };
  return { success: true, bill, detectedProvider: 'nova' };
}

/**
 * What the card's payment BARCODE encodes for a bill, and in which symbology: the code the
 * bill itself prints. ΕΥΔΑΠ: a Code 128 of its payment string. NOVA: a Code 39 of its RF
 * (the code printed beside «Κωδικός Πληρωμής» holds exactly the RF, without spaces) —
 * the RF only, as the parser kept it after its checksum passed; without one, nothing.
 */
export function paymentBarcodeOf(bill: {
  provider?: string;
  rfCode?: string;
  paymentCode?: string;
}): { text: string | undefined; symbology: 'code128' | 'code39' } {
  if (bill.provider === 'nova')
    return { text: bill.rfCode, symbology: 'code39' };
  return { text: bill.paymentCode, symbology: 'code128' };
}
