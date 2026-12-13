/* eslint-env node, jest */
/**
 * A co-owner's recorded payments stay his when his NAME is corrected — the rule and the cases.
 *
 * A payment is tagged with the key its payer had that day (`n:<name>|<ΑΦΜ>`). When the name is
 * corrected the tag equals no current key; `resolveOwnerTag` reads it as the key of the one
 * current owner of the row's owner set with the same ΑΦΜ. Synthetic data only (ΑΦΜ 9990000xx).
 *
 * The random proof (every reader, thousands of worlds, and equality with `nas` where nothing
 * resolves) is ownerPaymentsFollowTheName.test.js; the rebuild paths are in
 * ownerPaymentsFollowTheName.rebuild.test.js.
 */
import { OwnerStatement } from '@microrealestate/common';
import {
  _aggregateOwners,
  committedSlicesForTxn,
  ownerKeyOf
} from '../managers/ownermanager.ts';

const { resolveOwnerTag, taggedPaymentsByOwner } = OwnerStatement;

describe('resolveOwnerTag', () => {
  const A_OLD = 'n:δοκιμη αλφα|999000011';
  const A_NEW = 'n:δοκιμη αλφας|999000011';
  const B = 'n:δοκιμη βητα|999000012';

  it('a tag that is a current key is that key', () => {
    expect(resolveOwnerTag(A_NEW, [A_NEW, B])).toBe(A_NEW);
  });

  it('a corrected name, the same ΑΦΜ carried by exactly one current key → that key', () => {
    expect(resolveOwnerTag(A_OLD, [A_NEW, B])).toBe(A_NEW);
    expect(resolveOwnerTag(A_OLD, new Set([B, A_NEW]))).toBe(A_NEW);
  });

  it('the same person listed twice (one key twice) is still one key', () => {
    expect(resolveOwnerTag(A_OLD, [A_NEW, B, A_NEW])).toBe(A_NEW);
  });

  it('a name that contains a bar: the ΑΦΜ is what follows the last one', () => {
    expect(resolveOwnerTag('n:δοκιμη|αλφα|999000011', ['n:δοκιμη αλφας|999000011'])).toBe(
      'n:δοκιμη αλφας|999000011'
    );
  });

  it('refuses a tag whose ΑΦΜ nobody carries (the ΑΦΜ was corrected, or the payer is gone)', () => {
    expect(resolveOwnerTag('n:δοκιμη αλφα|999000013', [A_NEW, B])).toBeNull();
    expect(resolveOwnerTag(A_OLD, [B])).toBeNull();
    expect(resolveOwnerTag(A_OLD, [])).toBeNull();
  });

  it('refuses when two DIFFERENT current keys carry the ΑΦΜ (it is nobody\'s)', () => {
    expect(resolveOwnerTag(A_OLD, [A_NEW, 'n:δοκιμη αλφαι|999000011', B])).toBeNull();
  });

  it('...but a tag that is itself one of those two keys is that key', () => {
    const other = 'n:δοκιμη αλφαι|999000011';
    expect(resolveOwnerTag(other, [A_NEW, other])).toBe(other);
  });

  it('refuses a tag with no ΑΦΜ, even when the name is a current one', () => {
    expect(resolveOwnerTag('n:δοκιμη αλφας|', [A_NEW, B])).toBeNull();
    expect(resolveOwnerTag('n:δοκιμη αλφας|', ['n:δοκιμη αλφας|999000011'])).toBeNull();
  });

  it('never resolves by name alone', () => {
    // same name, another ΑΦΜ: another person
    expect(resolveOwnerTag('n:δοκιμη αλφας|999000099', [A_NEW])).toBeNull();
    // the tag has an ΑΦΜ, the current owner has none
    expect(resolveOwnerTag(A_OLD, ['n:δοκιμη αλφα|'])).toBeNull();
  });

  it('an `m:` tag is not resolved, and an `m:` key carries no ΑΦΜ to resolve to', () => {
    expect(resolveOwnerTag('m:abc', [A_NEW, 'm:def'])).toBeNull();
    expect(resolveOwnerTag(A_OLD, ['m:def'])).toBeNull();
    expect(resolveOwnerTag('m:abc', ['m:abc'])).toBe('m:abc');
  });

  it('no tag, nothing to resolve', () => {
    expect(resolveOwnerTag('', [A_NEW])).toBeNull();
    expect(resolveOwnerTag(null, [A_NEW])).toBeNull();
    expect(resolveOwnerTag(undefined, [A_NEW])).toBeNull();
    expect(resolveOwnerTag(A_OLD, [A_NEW, '', null])).toBe(A_NEW);
  });
});

describe('taggedPaymentsByOwner', () => {
  const A_OLD = 'n:δοκιμη αλφα|999000011';
  const A_NEW = 'n:δοκιμη αλφας|999000011';
  const B = 'n:δοκιμη βητα|999000012';

  it('adds what each owner paid, a corrected name counting as the owner it resolves to', () => {
    const { byKey, total } = taggedPaymentsByOwner(
      [
        { amount: 30, ownerKey: A_OLD },
        { amount: 10.1, ownerKey: A_NEW },
        { amount: 50, ownerKey: B },
        { amount: 5 } // untagged: not counted here
      ],
      [A_NEW, B]
    );
    expect(byKey.get(A_NEW)).toBe(40.1);
    expect(byKey.get(B)).toBe(50);
    expect(byKey.has(A_OLD)).toBe(false);
    expect(total).toBe(90.1);
  });

  it('a tag that resolves to nobody keeps its own key: it matches no owner, and still counts in the total', () => {
    const { byKey, total } = taggedPaymentsByOwner(
      [{ amount: 20, ownerKey: 'n:δοκιμη γαμμα|999000013' }],
      [A_NEW, B]
    );
    expect([...byKey.entries()]).toEqual([['n:δοκιμη γαμμα|999000013', 20]]);
    expect(total).toBe(20);
  });

  it('changes nothing it is given', () => {
    const payments = [{ amount: 30, ownerKey: A_OLD, txnId: 'T1' }];
    const copy = JSON.parse(JSON.stringify(payments));
    taggedPaymentsByOwner(payments, [A_NEW]);
    expect(payments).toEqual(copy);
  });
});

// ── the cases of the census, through the real readers ───────────────────────────────────────────
const A = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000011', percentage: 50 };
const B = { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', taxId: '999000012', percentage: 50 };
const renamed = (o, name = 'ΔΟΚΙΜΗ ΑΛΦΑΣ') => ({ ...o, name });
const T = 2026060100;
const pay = (amount, owner, extra = {}) => ({
  amount,
  date: '2026-06-10',
  type: 'cash',
  ownerKey: owner ? ownerKeyOf(owner) : undefined,
  ...extra
});
const building = (units, rows) => ({
  _id: 'b1',
  name: 'RK-ΚΤΙΡΙΟ',
  units: units.map(([propertyId, owners]) => ({
    propertyId,
    atakNumber: `AK-${propertyId}`,
    floor: 1,
    owners
  })),
  expenses: [],
  repairs: [],
  ownerMonthlyExpenses: rows.map(([propertyId, amount, payments], i) => ({
    _id: `r${i + 1}`,
    expenseId: `x${i + 1}`,
    term: T,
    amount,
    source: 'owner-fixed',
    paid: false,
    propertyId,
    payments
  }))
});
// what the list shows of one owner: paid / outstanding
const listOf = (b) => {
  const map = _aggregateOwners([b], new Set());
  const out = {};
  for (const [k, a] of map) out[k] = [a.totalAmount, a.totalPaid, a.totalOutstanding];
  return { map, out };
};
// what the statement, its e-mail and the SMS say of one owner (the emailer and the api both build
// them from these two calls): paid / outstanding of the charges, and the figure the last page asks for
const messageOf = (b, key) => {
  const history = OwnerStatement.buildOwnerStatement([b], key, []);
  const statement = OwnerStatement.buildOwnerStatement([b], key, [], new Set());
  const balance = OwnerStatement.ownerStatementBalance(history.charges, statement.charges);
  return {
    paid: statement.totals.paid,
    outstanding: statement.totals.outstanding,
    payable: Math.max(0, balance ? balance.payable : 0)
  };
};

describe('50 / 50, a charge of 100, A paid his 50, A\'s name is corrected', () => {
  const before = building([['p1', [A, B]]], [['p1', 100, [pay(50, A)]]]);
  const after = building([['p1', [renamed(A), B]]], [['p1', 100, [pay(50, A)]]]);

  it('before the correction: A paid 50 and owes nothing, B owes 50', () => {
    const { out } = listOf(before);
    expect(out[ownerKeyOf(A)]).toEqual([50, 50, 0]);
    expect(out[ownerKeyOf(B)]).toEqual([50, 0, 50]);
  });

  it('after it, the list, both pages, the export say the same (A 50 paid 0 owed, B 0 paid 50 owed)', () => {
    const { map, out } = listOf(after);
    expect(out[ownerKeyOf(renamed(A))]).toEqual([50, 50, 0]);
    expect(out[ownerKeyOf(B)]).toEqual([50, 0, 50]);
    // the pages and the export read the charge lines of the same aggregate
    const lineOf = (o) => map.get(ownerKeyOf(o)).charges.map((c) => [c.amount, c.paidAmount, c.outstanding]);
    expect(lineOf(renamed(A))).toEqual([[50, 50, 0]]);
    expect(lineOf(B)).toEqual([[50, 0, 50]]);
  });

  it('the payment window\'s cap: A has nothing to pay, B 50 (the outstanding of each charge)', () => {
    const { map } = listOf(after);
    expect(map.get(ownerKeyOf(renamed(A))).charges.map((c) => c.outstanding)).toEqual([0]);
    expect(map.get(ownerKeyOf(B)).charges.map((c) => c.outstanding)).toEqual([50]);
  });

  it('the statement, its e-mail and the SMS: A asks 0 and has paid 50, B asks 50', () => {
    expect(messageOf(after, ownerKeyOf(renamed(A)))).toEqual({ paid: 50, outstanding: 0, payable: 0 });
    expect(messageOf(after, ownerKeyOf(B))).toEqual({ paid: 0, outstanding: 50, payable: 50 });
  });

  it('what is stored is not touched', () => {
    const rows = after.ownerMonthlyExpenses;
    listOf(after);
    messageOf(after, ownerKeyOf(renamed(A)));
    expect(rows[0].payments[0].ownerKey).toBe(ownerKeyOf(A));
  });

  it('the same txnId replayed under the new key is recognised: 50 are already recorded', () => {
    const b = building(
      [['p1', [renamed(A), B]]],
      [['p1', 100, [pay(50, A, { txnId: 'RKTXN0001' })]]]
    );
    const committed = committedSlicesForTxn([b], 'RKTXN0001', ownerKeyOf(renamed(A)));
    expect(committed.total).toBe(50);
    expect([...committed.byCharge.entries()]).toEqual([['r1', 50]]);
    // it is A's, not B's
    expect(committedSlicesForTxn([b], 'RKTXN0001', ownerKeyOf(B)).total).toBe(0);
  });
});

describe('A paid 30 and B paid 50, A\'s name is corrected', () => {
  it('A 30 paid 20 owed; B 50 paid, nothing owed (not 40 / 40)', () => {
    const b = building([['p1', [renamed(A), B]]], [['p1', 100, [pay(30, A), pay(50, B)]]]);
    const { out } = listOf(b);
    expect(out[ownerKeyOf(renamed(A))]).toEqual([50, 30, 20]);
    expect(out[ownerKeyOf(B)]).toEqual([50, 50, 0]);
    expect(messageOf(b, ownerKeyOf(renamed(A))).payable).toBe(20);
    expect(messageOf(b, ownerKeyOf(B))).toEqual({ paid: 50, outstanding: 0, payable: 0 });
  });
});

describe('40 % + 40 % + 20 % unnamed, A paid his 40, A\'s name is corrected', () => {
  const A40 = { ...A, percentage: 40 };
  const B40 = { ...B, percentage: 40 };
  const b = building([['p1', [renamed(A40), B40]]], [['p1', 100, [pay(40, A40)]]]);
  const { map, out } = listOf(b);

  it('all 40 recorded euros are on the payers\' lines; the unnamed remainder owes its 20', () => {
    expect(out[ownerKeyOf(renamed(A40))]).toEqual([40, 40, 0]);
    expect(out[ownerKeyOf(B40)]).toEqual([40, 0, 40]);
    expect(out['loipoi:p1']).toEqual([20, 0, 20]);
    const onLines = [...map.values()].reduce((s, a) => s + a.totalPaid, 0);
    expect(onLines).toBe(40);
  });

  it('the building\'s bar: owed 60, paid 40', () => {
    const owed = [...map.values()].reduce((s, a) => s + a.totalOutstanding, 0);
    expect(owed).toBe(60);
  });
});

describe('only one of a person\'s apartments is corrected', () => {
  // A and B co-own p1 and p2; A paid 50 on each, under the name of the day; the name is corrected in p1 only
  const b = building(
    [
      ['p1', [renamed(A), B]],
      ['p2', [A, B]]
    ],
    [
      ['p1', 100, [pay(50, A)]],
      ['p2', 100, [pay(50, A)]]
    ]
  );
  const { out } = listOf(b);

  it('each apartment resolves on its own: A is paid up in both', () => {
    expect(out[ownerKeyOf(renamed(A))]).toEqual([50, 50, 0]);
    expect(out[ownerKeyOf(A)]).toEqual([50, 50, 0]);
    expect(out[ownerKeyOf(B)]).toEqual([100, 0, 100]);
  });

  it('the list shows TWO rows for the one person until his other apartments are corrected too', () => {
    const rowsOfA = Object.keys(out).filter((k) => k.endsWith('|999000011'));
    expect(rowsOfA.sort()).toEqual([ownerKeyOf(A), ownerKeyOf(renamed(A))].sort());
  });
});

describe('where nothing resolves the fallback is what it always was', () => {
  it('the ΑΦΜ was corrected too: the cash is divided by share (25 / 25)', () => {
    const b = building(
      [['p1', [{ ...renamed(A), taxId: '999000019' }, B]]],
      [['p1', 100, [pay(50, A)]]]
    );
    const { out } = listOf(b);
    expect(out[ownerKeyOf({ ...renamed(A), taxId: '999000019' })]).toEqual([50, 25, 25]);
    expect(out[ownerKeyOf(B)]).toEqual([50, 25, 25]);
  });

  it('the payer was replaced by someone with another ΑΦΜ: divided among those who stay', () => {
    const C = { name: 'ΔΟΚΙΜΗ ΓΑΜΜΑ', taxId: '999000013', percentage: 50 };
    const b = building([['p1', [C, B]]], [['p1', 100, [pay(50, A)]]]);
    const { out } = listOf(b);
    expect(out[ownerKeyOf(C)]).toEqual([50, 25, 25]);
    expect(out[ownerKeyOf(B)]).toEqual([50, 25, 25]);
  });

  it('two current owners carry the ΑΦΜ: the tag is nobody\'s, divided by share', () => {
    const twin = { ...A, name: 'ΔΟΚΙΜΗ ΑΛΦΑΙ' };
    const b = building([['p1', [renamed(A), twin]]], [['p1', 100, [pay(50, A)]]]);
    const { out } = listOf(b);
    expect(out[ownerKeyOf(renamed(A))]).toEqual([50, 25, 25]);
    expect(out[ownerKeyOf(twin)]).toEqual([50, 25, 25]);
  });

  it('a payer with no ΑΦΜ whose name was corrected: divided by share', () => {
    const noTax = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', percentage: 50 };
    const b = building(
      [['p1', [{ ...noTax, name: 'ΔΟΚΙΜΗ ΑΛΦΑΣ' }, B]]],
      [['p1', 100, [pay(50, noTax)]]]
    );
    const { out } = listOf(b);
    expect(out[ownerKeyOf({ ...noTax, name: 'ΔΟΚΙΜΗ ΑΛΦΑΣ' })]).toEqual([50, 25, 25]);
  });

  it('one stale tag that resolves to nobody keeps even the fine tags of the row divided (all-or-nothing, as before)', () => {
    const b = building(
      [['p1', [renamed(A), B]]],
      [['p1', 100, [pay(20, A), pay(30, { ...A, taxId: '999000099' }), pay(50, B)]]]
    );
    const { out } = listOf(b);
    expect(out[ownerKeyOf(renamed(A))]).toEqual([50, 50, 0]);
    expect(out[ownerKeyOf(B)]).toEqual([50, 50, 0]);
  });
});

describe('a row that belongs to the building (propertyId null) reads the tag against the building\'s owners', () => {
  it('A\'s corrected name, building-wide row of 100 shared 50 / 50: A paid 50, B owes 50', () => {
    const b = building([['p1', [renamed(A), B]]], [[null, 100, [pay(50, A)]]]);
    const { out } = listOf(b);
    expect(out[ownerKeyOf(renamed(A))]).toEqual([50, 50, 0]);
    expect(out[ownerKeyOf(B)]).toEqual([50, 0, 50]);
  });
});
