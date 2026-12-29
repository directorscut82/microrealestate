/**
 * CARD-Q part 1 (the owner's choice of 29/12/2026): the amount a bill's payment code carries, so that
 * the card can say it under the code when it is not the amount on the card (what is scanned pays the
 * code's figure, whatever was typed or edited). The picture is drawn by index.ts `paymentCodeOf` from
 * the same read fields: ΔΕΗ's IRIS QR of the RF and the amount code, or a Code 128 of the amount code
 * alone; ΕΥΔΑΠ's Code 128 of its 41-digit payment string; NOVA's Code 39 of its RF, which carries no
 * amount. DERIVED wherever the code is sent to a screen (billmanager parseBills, inboxmanager list),
 * never stored. Pure.
 */
import { amountCodeCents } from './deh.js';
import { paymentStringCents } from './eydap.js';

/** The cents the payment code of a reading carries (0 or more), or null when it carries none. */
export function paymentCodeCentsOf(bill: unknown): number | null {
  const b = bill as { provider?: unknown; paymentCode?: unknown } | null | undefined;
  const cents =
    b?.provider === 'deh'
      ? amountCodeCents(b.paymentCode)
      : b?.provider === 'eydap'
        ? paymentStringCents(b.paymentCode)
        : undefined;
  return cents === undefined ? null : cents;
}
