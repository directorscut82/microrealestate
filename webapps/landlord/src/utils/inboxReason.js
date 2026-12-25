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
/** The parts of a partly read bill its card asks for; [] for any other item. */
export function missingPartsOf(item) {
  const missing = item?.parsed?.missingFields;
  return item?.readReason === 'partial' && Array.isArray(missing)
    ? PARTS.filter((f) => missing.includes(f))
    : [];
}

/** The bell's sentence for a refused bill's code; null when the row carries none. */
export function refusalText(item, t) {
  switch (item?.readReason) {
    case 'notSupported':
      return t('The provider is not supported yet. Record the bill manually in the expense.');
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
