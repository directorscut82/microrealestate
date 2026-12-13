// The idempotency id the landlord app gives ONE owner payment, derived on the server too.
//
// ONE copy, byte for byte, of `stableOwnerTxnId` (webapps/landlord/src/utils/ownerPayment.js) and the
// digest it uses (`digest64`, webapps/landlord/src/utils/txnId.js). The app derives the id from the
// payer's KEY as well as from what was typed, so once his name is corrected the same typed payment
// carries another id; pay() (managers/ownermanager.ts) re-derives the id of his EARLIER keys to
// recognise it as the payment it already recorded. Nothing here may drift from the browser:
// ownerPaymentTxnParity.test.js loads the browser's own two files and compares the two on random payloads.
// No dependency.

const _round = (n: unknown): number => Math.round((Number(n) || 0) * 100) / 100;

function digest64(basis: unknown): string {
  const s = String(basis ?? '');
  let h1 = 5381;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = ((h1 << 5) + h1) ^ c;
    h2 = Math.imul(h2 ^ c, 0x01000193);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, '0');
  const hex2 = (h2 >>> 0).toString(16).padStart(8, '0');
  return `${hex1}${hex2}`;
}

const _notePart = (note: string): string => {
  try {
    return `n=${encodeURIComponent(note)}`;
  } catch {
    return `u=${encodeURIComponent(JSON.stringify(note))}`;
  }
};

export function stableOwnerTxnId(ownerKey: string, payload: any): string {
  const alloc = (payload?.allocation || [])
    .map((a: any) => `${a.ownerExpenseId}:${_round(a.amount)}`)
    .sort()
    .join(',');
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
  return `own-${digest64(basis)}`;
}
