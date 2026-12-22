import moment from 'moment';
import { parseGreekMoney } from './numberformat';

// The logic of the window «Αποδείξεις Πληρωμής» (components/buildings/PaymentReceiptDialog),
// order RCPT: what is pre-selected, what can be confirmed, the amount and the date as shown
// and as sent, and the «κοινά:» chips.

/**
 * The candidate the server PROPOSED for a receipt, or null. Never the first by position: the
 * server proposes one only when the receipt's code, date and amount leave exactly one, and a
 * weak first candidate pre-selected is how a receipt whose bill is not in the app got
 * recorded on another bill with one click.
 */
export function proposedCandidate(result) {
  return (result?.candidates || []).find((c) => c.proposed) || null;
}

const DAY = 'DD/MM/YYYY';

/** The date read (an ISO date) as the date field shows it; '' when none was read. */
export function dateShown(iso) {
  if (!iso) return '';
  const m = moment.utc(iso);
  return m.isValid() ? m.format(DAY) : '';
}

/** What is sent for the field's DD/MM/YYYY: the calendar day 'YYYY-MM-DD', else undefined. */
export function dateSent(field) {
  const m = moment.utc(String(field || ''), DAY, true);
  return m.isValid() ? m.format('YYYY-MM-DD') : undefined;
}

/** The amount as the app writes money («19,99», «1.234,56»); '' when none was read. */
export function amountShown(amount) {
  if (amount === null || amount === undefined || amount === '') return '';
  const n = Number(amount);
  if (!Number.isFinite(n)) return '';
  return new Intl.NumberFormat('el-GR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(n);
}

/** What is sent for the typed amount (a comma or a dot): the number, else undefined. */
export function amountSent(text) {
  const n = parseGreekMoney(text);
  return Number.isFinite(n) ? n : undefined;
}

/** A receipt can be recorded once it was read, a bill or repair is picked and it has a date. */
export function canConfirm(result, selected, dateField) {
  return !!(result?.success && selected && dateSent(dateField));
}

/**
 * The cards still to record after a confirm: those of the upload not sent yet. The window
 * stays open while one is left (a receipt with no bill picked or no date), and closes when
 * none is (amendment 1, R5).
 */
export function cardsLeftAfter(cardUids, sentUids) {
  return (cardUids || []).filter((uid) => !(sentUids || []).includes(uid));
}

/**
 * The selection of a card that stays after a confirm, once the card is matched again against
 * the bills and repairs as they now are (amendment 2, S3): the candidate picked before when it
 * is still listed (with its new remaining amount), else the new proposal, else none.
 */
export function reselect(previous, result) {
  const candidates = result?.candidates || [];
  const idOf = (c) => (c?.kind === 'repair' ? c.repairId : c?.billId);
  const still = previous
    ? candidates.find(
        (c) => c.kind === previous.kind && idOf(c) === idOf(previous)
      )
    : undefined;
  return still || proposedCandidate(result) || undefined;
}

const MAX_CHIPS = 6;

// The matcher names an amount it matched «1234.56» and a date «2026-12-01»; the window
// writes them as the app writes money and dates.
const chipLabel = (m) => {
  const s = String(m);
  if (/^\d+\.\d{2}$/.test(s)) return amountShown(Number(s));
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return dateShown(s);
  return s;
};

/**
 * The «κοινά:» chips of one candidate among those `listed` for the same receipt: what tells
 * THIS one apart. Its strong keys first (always: they are why it is strong); then the other
 * matched tokens, except one that every listed candidate shares (the account holder's name)
 * and one that only repeats a strong key (the digits or the letters of the RF it shows).
 */
export function chipsOf(candidate, listed = []) {
  const strong = candidate?.strongKeys || [];
  const sharedByAll = (m) =>
    listed.length > 1 && listed.every((c) => (c.matchedOn || []).includes(m));
  const repeatsStrong = (m) =>
    strong.some((k) =>
      String(k).toLowerCase().includes(String(m).toLowerCase())
    );
  return [
    ...strong.map((label) => ({ label, strong: true })),
    ...(candidate?.matchedOn || [])
      .filter(
        (m) => !strong.includes(m) && !sharedByAll(m) && !repeatsStrong(m)
      )
      .map((m) => ({ label: chipLabel(m), strong: false }))
  ].slice(0, MAX_CHIPS);
}
