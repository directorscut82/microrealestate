import {
  amountSent,
  amountShown,
  canConfirm,
  cardsLeftAfter,
  chipsOf,
  dateSent,
  dateShown,
  proposedCandidate,
  reselect
} from '../utils/receiptWindow';

// The window «Αποδείξεις Πληρωμής» (PaymentReceiptDialog), order RCPT. Before it the window
// pre-selected the FIRST candidate of every receipt, a weak one too (one click recorded a
// receipt whose bill is not in the app on another bill), showed the amount as «19.99», and
// showed the date read without a way to correct it. Every value here is invented.

const bill = (o) => ({
  kind: 'bill',
  billId: o.id,
  score: 0.2,
  strong: false,
  strongKeys: [],
  matchedOn: [],
  ...o
});

describe('what is pre-selected', () => {
  it('the candidate the server proposed — not the first', () => {
    const result = {
      success: true,
      candidates: [bill({ id: 'b1' }), bill({ id: 'b2', proposed: true })]
    };
    expect(proposedCandidate(result)?.billId).toBe('b2');
  });
  it('nothing when nothing is proposed, even with candidates listed', () => {
    const result = {
      success: true,
      candidates: [bill({ id: 'b1', score: 0.17 }), bill({ id: 'b2' })]
    };
    expect(proposedCandidate(result)).toBeNull();
  });
  it('nothing for a receipt with no candidates', () => {
    expect(proposedCandidate({ success: true, candidates: [] })).toBeNull();
  });
});

describe('what can be confirmed', () => {
  const result = { success: true, candidates: [bill({ id: 'b1' })] };
  it('a receipt with a pick and a date', () => {
    expect(canConfirm(result, result.candidates[0], '14/01/2026')).toBe(true);
  });
  it('not without a pick', () => {
    expect(canConfirm(result, undefined, '14/01/2026')).toBe(false);
  });
  it('not without a date (none read, none typed)', () => {
    expect(canConfirm(result, result.candidates[0], '')).toBe(false);
    expect(canConfirm(result, result.candidates[0], undefined)).toBe(false);
  });
  it('not with a day that is not one', () => {
    expect(canConfirm(result, result.candidates[0], '31/02/2026')).toBe(false);
  });
  it('not a receipt that could not be read', () => {
    expect(
      canConfirm({ success: false }, result.candidates[0], '14/01/2026')
    ).toBe(false);
  });
});

describe('the date: as shown in its field and as sent', () => {
  it('the date read fills the field', () => {
    expect(dateShown('2026-02-03T00:00:00.000Z')).toBe('03/02/2026');
  });
  it('no date read: an empty field', () => {
    expect(dateShown(undefined)).toBe('');
    expect(dateShown(null)).toBe('');
  });
  it('what is sent is the field’s date, as a calendar day', () => {
    expect(dateSent('03/02/2026')).toBe('2026-02-03');
    expect(dateSent('')).toBeUndefined();
    expect(dateSent('3/2/26')).toBeUndefined();
  });
});

describe('the amount: as shown and as sent', () => {
  it('shown as the app writes money', () => {
    expect(amountShown(19.99)).toBe('19,99');
    expect(amountShown(1234.56)).toBe('1.234,56');
    expect(amountShown(50)).toBe('50,00');
  });
  it('none read: an empty field', () => {
    expect(amountShown(undefined)).toBe('');
    expect(amountShown(null)).toBe('');
  });
  it('a typed comma or dot is taken; the number is sent', () => {
    expect(amountSent('19,99')).toBe(19.99);
    expect(amountSent('19.99')).toBe(19.99);
    expect(amountSent('1.234,56')).toBe(1234.56);
    expect(amountSent(amountShown(1234.56))).toBe(1234.56);
    expect(amountSent('')).toBeUndefined();
  });
});

describe('the «κοινά:» chips', () => {
  const RF = 'RF8799900000000000000411';
  it('a strong key first, and only it marked strong', () => {
    const c = bill({
      id: 'b1',
      strong: true,
      strongKeys: [RF],
      matchedOn: [RF, 'ΔΟΚΙΜΗ', '61.37']
    });
    expect(chipsOf(c, [c])).toEqual([
      { label: RF, strong: true },
      { label: 'ΔΟΚΙΜΗ', strong: false },
      { label: '61,37', strong: false }
    ]);
  });
  it('a token every listed candidate shares is not shown', () => {
    const a = bill({ id: 'a', matchedOn: ['dokimi', 'dei', '61.37'] });
    const b = bill({ id: 'b', matchedOn: ['dokimi', 'dei'] });
    expect(chipsOf(a, [a, b])).toEqual([{ label: '61,37', strong: false }]);
    expect(chipsOf(b, [a, b])).toEqual([]);
  });
  it('a strong key stays, even when the listed candidates share it (one code, several bills)', () => {
    const a = bill({
      id: 'a',
      strong: true,
      strongKeys: [RF],
      matchedOn: [RF]
    });
    const b = bill({
      id: 'b',
      strong: true,
      strongKeys: [RF],
      matchedOn: [RF]
    });
    expect(chipsOf(a, [a, b])).toEqual([{ label: RF, strong: true }]);
  });
  it('a token that only repeats the strong key is not shown again', () => {
    const c = bill({
      id: 'b1',
      strong: true,
      strongKeys: [RF],
      matchedOn: [RF, 'rf', RF.slice(2), 'reima']
    });
    expect(chipsOf(c, [c]).map((x) => x.label)).toEqual([RF, 'reima']);
  });
  it('an amount and a date written as the app writes them', () => {
    const c = bill({ id: 'b1', matchedOn: ['1234.56', '2026-02-03'] });
    expect(chipsOf(c, [c]).map((x) => x.label)).toEqual([
      '1.234,56',
      '03/02/2026'
    ]);
  });
  it('at most six', () => {
    const c = bill({
      id: 'b1',
      matchedOn: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']
    });
    expect(chipsOf(c, [c])).toHaveLength(6);
  });
});

describe('R5 — a receipt that was not sent stays in the window', () => {
  it('the cards left after a confirm are those not sent', () => {
    expect(cardsLeftAfter(['0:a.pdf', '1:b.pdf'], ['0:a.pdf'])).toEqual([
      '1:b.pdf'
    ]);
  });
  it('none left once every card was sent: the window closes', () => {
    expect(
      cardsLeftAfter(['0:a.pdf', '1:b.pdf'], ['1:b.pdf', '0:a.pdf'])
    ).toEqual([]);
  });
  it('nothing sent: every card is left', () => {
    expect(cardsLeftAfter(['0:a.pdf'], [])).toEqual(['0:a.pdf']);
  });
});

describe('S3 — a card that stays is matched again against the bills as they are now', () => {
  const read = (candidates) => ({ success: true, candidates });
  it('a selection still listed is kept, with its new remaining amount', () => {
    const before = bill({ id: 'b1', remaining: 100 });
    const now = bill({ id: 'b1', remaining: 40, paidSoFar: 60 });
    expect(reselect(before, read([now]))).toBe(now);
  });
  it('a selection that is gone (paid) is dropped; the new proposal is selected', () => {
    const before = bill({ id: 'b1' });
    const proposed = bill({ id: 'b2', proposed: true });
    expect(reselect(before, read([proposed]))).toBe(proposed);
  });
  it('gone, and nothing proposed: nothing selected', () => {
    expect(
      reselect(bill({ id: 'b1' }), read([bill({ id: 'b2' })]))
    ).toBeUndefined();
  });
  it('nothing selected before: the new proposal', () => {
    const proposed = bill({ id: 'b2', proposed: true });
    expect(reselect(undefined, read([bill({ id: 'b1' }), proposed]))).toBe(
      proposed
    );
  });
  it('a repair and a bill with the same id are not the same candidate', () => {
    const before = { kind: 'repair', repairId: 'x1' };
    expect(reselect(before, read([bill({ id: 'x1' })]))).toBeUndefined();
  });
});
