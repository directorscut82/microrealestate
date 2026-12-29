import { BILL_CEILING, typedAmountText } from './billExpensePrefill';
import { parseGreekMoney } from './numberformat';

/**
 * CARD-Q part 1 (the owner's choice of 29/12/2026): under a bill's payment code the card says the
 * amount the code carries («Ο κωδικός πληρωμής αφορά 100,00 €.»), and only when that amount is not, to
 * the cent, the amount on the card: what is scanned pays the code's figure, whatever was typed. The
 * api says the code's amount (services/api billparser/codeamount.ts `paymentCodeCentsOf`, sent as
 * `paymentCodeCents` with the window's parse and the bell's list); held to one table with it
 * (services/api/src/__tests__/fixtures/codeAmount.cases.json).
 */

/**
 * The amount on the card the code is held against, as the card holds it: the STORED amount on the card
 * of a copy that charges it (`stored`); on a card to type the typed amount when it is a valid one (a
 * box with nothing typed, or a text that is no amount, has none); the figure shown read-only; in the
 * window's box of an accepted card the figure its confirm sends (the box as typed, else as read). For
 * ΕΥΔΑΠ «Ποσό», the payable, never what the tenants pay. A number, or null.
 * R4 (the lead's ruling on the first review): an amount READ is the card's amount whatever it is, 0,00
 * included; the accepted card's box is read as `nas` reads it (`parseGreekMoney`), and a text in it that
 * is no amount as written (`typedAmountText`: «1e2») holds none: no line, no new warning there.
 */
export function amountOnCard({ typing, readOnly, amountOverride, read, stored }) {
  const asRead = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  if (stored !== undefined) return asRead(stored);
  if (typing) {
    const n = typedAmountText(amountOverride);
    return typeof n === 'number' && Number.isFinite(n) && n > 0.005 && n <= BILL_CEILING ? n : null;
  }
  if (readOnly || amountOverride === undefined || String(amountOverride).trim() === '') {
    return asRead(read);
  }
  if (!Number.isFinite(typedAmountText(amountOverride))) return null;
  const n = parseGreekMoney(amountOverride);
  return Number.isFinite(n) ? n : null;
}

/**
 * The cents the line under the code says, or null for no line: the code's amount is known (whole
 * cents, 0 or more) and the card holds an amount (R4: 0 included) that is another to the cent.
 */
export function codeAmountSaid(codeCents, amount) {
  if (!Number.isInteger(codeCents) || codeCents < 0) return null;
  if (typeof amount !== 'number' || !Number.isFinite(amount)) return null;
  return Math.round(amount * 100) === codeCents ? null : codeCents;
}
