import { providerLabel } from './billExpensePrefill';

/**
 * BOTCARD C — why a bill sent to the bot was refused, as the bell says it.
 *
 * The scanner stores ONE code (`item.readReason`) and tells the chat the same reason from it
 * (services/api/src/jobs/telegramInboxScanner.ts `_refusalChatText`), so the chat and the bell
 * cannot give opposite advice; botCardPartial.test.js reads these keys' Greek against the
 * chat's sentences. A row from before the code has none: the bell then says what it said.
 */

// the parts a partly read bill may lack, in the order they are named
const PARTS = ['billingId', 'totalAmount', 'period'];
const PART_KEY = {
  billingId: 'the supply number',
  totalAmount: 'the amount',
  period: 'the consumption period'
};
/**
 * AMOUNT-G-2: a photographed bill whose amount ALONE was not read is THE bill, its amount typed on
 * its card: ΔΕΗ or ΕΥΔΑΠ, read from a picture (a photo, a scanned page), with its supply number and
 * its period, nothing but the amount missing. The api's rule, the same shapes (services/api
 * billparser/amounttotype.ts `amountToType`; amountToTypeBothSides.test.js holds the two together).
 */
export function amountToTypeOf(p) {
  if (!p || (p.provider !== 'deh' && p.provider !== 'eydap')) return false;
  if (p.textSource !== 'image-ocr' && p.textSource !== 'pdf-ocr') return false;
  const missing = Array.isArray(p.missingFields) ? p.missingFields : [];
  if (missing.length !== 1 || missing[0] !== 'totalAmount') return false;
  if (typeof p.billingId !== 'string' || !p.billingId.trim()) return false;
  const s = p.periodStart ? new Date(p.periodStart).getTime() : NaN;
  const e = p.periodEnd ? new Date(p.periodEnd).getTime() : NaN;
  return Number.isFinite(s) && Number.isFinite(e) && s <= e;
}
/** A bell item of such a bill (the bot refused it as read in part). */
export function amountToType(item) {
  return item?.readReason === 'partial' && amountToTypeOf(item?.parsed);
}
/** The parts of a partly read bill its card asks for; [] for any other item. */
export function missingPartsOf(item) {
  const missing = item?.parsed?.missingFields;
  return item?.readReason === 'partial' && Array.isArray(missing)
    ? PARTS.filter((f) => missing.includes(f))
    : [];
}

/**
 * CARD C1, C2: the title of a refused bill's card by its code; any other code, or none (a row
 * stored before the code, a code this screen does not know), keeps «Unreadable».
 */
export function refusalTitle(item, t) {
  switch (item?.readReason) {
    case 'notSupported':
      return t('Unsupported provider');
    case 'interrupted':
      return t('Reading interrupted');
    default:
      return t('Unreadable');
  }
}
/** The bell's sentence for a refused bill's code; null when the row carries none. */
export function refusalText(item, t) {
  switch (item?.readReason) {
    case 'notSupported': {
      // CARD C1: named when the scanner kept a provider the app writes the name of
      const name = providerLabel(item.parsed?.provider);
      return typeof name === 'string' && name
        ? t('The provider {{provider}} is not supported yet. Record the bill manually in the expense.', {
            provider: name
          })
        : t('The provider is not supported yet. Record the bill manually in the expense.');
    }
    case 'otherProvider':
      return t(
        'Not a ΔΕΗ, ΕΥΔΑΠ or NOVA bill, which the app reads. If it is a bill of another provider, record it manually in the expense.'
      );
    case 'noText':
      return t('No text was read in the photo. Send the bill as a PDF file or a clearer photo.');
    case 'notRecognised':
      return t(
        'Not recognised as a ΔΕΗ, ΕΥΔΑΠ or NOVA bill. If it is a bill, send it as a PDF file or a clearer photo.'
      );
    case 'partialNotCompletable':
      return t(
        'The {{provider}} bill was only partly read. Send it as a PDF file or a clearer photo, or record it manually in the expense.',
        { provider: providerLabel(item.parsed?.provider) || item.parsed?.provider || '' }
      );
    case 'partial': {
      // (the part named, and no more: the bill is recorded from the building, a line of
      // the card says so)
      const names = missingPartsOf(item).map((f) => t(PART_KEY[f]));
      if (names.length === 1) return t('Not read: {{part}}.', { part: names[0] });
      if (!names.length) return null;
      return t('Not read (several): {{parts}}.', {
        parts: t('{{list}} and {{last}}', {
          list: names.slice(0, -1).join(', '),
          last: names[names.length - 1]
        })
      });
    }
    default:
      return null;
  }
}
