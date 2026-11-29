/**
 * Owner-καταβολή helpers shared by the OwnerPaymentDialog and its tests.
 */

import { digest64 } from './txnId';

const _round = (n) => Math.round((Number(n) || 0) * 100) / 100;

// The parts of the key are joined with «|», which a reference may contain too: the
// note goes in escaped (no «|» in it), behind a prefix no allocation has (those
// start with a charge id). A lone surrogate cannot be percent-encoded and would
// throw in the window: it gets a prefix of its own.
const _notePart = (note) => {
  try {
    return `n=${encodeURIComponent(note)}`;
  } catch {
    return `u=${encodeURIComponent(JSON.stringify(note))}`;
  }
};

/**
 * CONTENT-DERIVED idempotency key for one owner-payment submit.
 *
 * The server stamps this key on every recorded slice and, on a retry after a
 * multi-building PARTIAL COMMIT (mongo 4.4 standalone has no multi-doc
 * transaction, so a mid-loop save failure lands some slices and 409s the
 * caller), records only the not-yet-landed remainder — never double-recording.
 *
 * Deriving the key from STABLE payment content (owner + amount + date + type +
 * reference + allocation + note) rather than a random per-draft id is what makes the
 * retry durable: a resubmit of the SAME payment produces the SAME key even
 * across a dialog close/reopen, page refresh, second tab, or another device
 * (a random key had no cross-session durability — Step-7 round-5). Two
 * DIFFERENT payments derive different keys, so a genuine second payment is
 * never mistaken for a retry. The rare inverse — two GENUINELY-identical
 * payments colliding on one key — is surfaced by the server's
 * `alreadyRecorded` flag so it can never be a silent under-record.
 *
 * The digest is a small deterministic djb2-xor hash (not security-sensitive;
 * only needs to be stable per content and distinct across payments), prefixed
 * and padded to satisfy the server contract ^[A-Za-z0-9._-]{8,80}$.
 */
export function stableOwnerTxnId(ownerKey, payload) {
  const alloc = (payload?.allocation || [])
    .map((a) => `${a.ownerExpenseId}:${_round(a.amount)}`)
    .sort()
    .join(',');
  // Cash has no reference, so the note is what tells two same-day cash payments
  // apart. Appended only when there is one: a payment without a note must keep
  // the key it had before the note counted (a retry of it must still match).
  const note = String(payload?.description || '').trim();
  const basis = [
    ownerKey || '',
    _round(payload?.amount),
    payload?.date || '',
    payload?.type || '',
    (payload?.reference || '').trim(),
    alloc,
    ...(note ? [_notePart(note)] : [])
  ].join('|');
  // 64-bit two-pass digest — see utils/txnId.js for why 32 bits is too thin
  // for money. Shared with the building-coverage key so the two can't drift.
  return `own-${digest64(basis)}`;
}
