import { stableOwnerTxnId } from '../utils/ownerPayment';
import { digest64 } from '../utils/txnId';

// Step-7 round-5: the owner-payment idempotency key must be DETERMINISTIC per
// payment content (so a retry of the same payment — even across a dialog
// close/reopen — reconciles server-side and records only the remainder) and
// DISTINCT across different payments (so a genuine second payment isn't dropped
// as a retry).
describe('stableOwnerTxnId — content-derived idempotency key', () => {
  const base = {
    amount: 100,
    date: '2026-07-28',
    type: 'transfer',
    reference: 'REF-1',
    allocation: [
      { ownerExpenseId: 'a', amount: 60 },
      { ownerExpenseId: 'b', amount: 40 }
    ]
  };

  it('is deterministic for identical content', () => {
    expect(stableOwnerTxnId('own:1', base)).toBe(stableOwnerTxnId('own:1', base));
  });

  it('is stable regardless of allocation ENTRY ORDER (sorted before hashing)', () => {
    const reordered = {
      ...base,
      allocation: [
        { ownerExpenseId: 'b', amount: 40 },
        { ownerExpenseId: 'a', amount: 60 }
      ]
    };
    expect(stableOwnerTxnId('own:1', reordered)).toBe(
      stableOwnerTxnId('own:1', base)
    );
  });

  it('differs when the amount differs', () => {
    expect(stableOwnerTxnId('own:1', { ...base, amount: 101 })).not.toBe(
      stableOwnerTxnId('own:1', base)
    );
  });

  it('differs when the date differs', () => {
    expect(stableOwnerTxnId('own:1', { ...base, date: '2026-07-29' })).not.toBe(
      stableOwnerTxnId('own:1', base)
    );
  });

  it('differs when the reference differs (lets a user force a distinct 2nd payment)', () => {
    expect(stableOwnerTxnId('own:1', { ...base, reference: 'REF-2' })).not.toBe(
      stableOwnerTxnId('own:1', base)
    );
  });

  it('differs when the allocation amounts differ', () => {
    const diff = {
      ...base,
      allocation: [
        { ownerExpenseId: 'a', amount: 50 },
        { ownerExpenseId: 'b', amount: 50 }
      ]
    };
    expect(stableOwnerTxnId('own:1', diff)).not.toBe(
      stableOwnerTxnId('own:1', base)
    );
  });

  it('differs per owner', () => {
    expect(stableOwnerTxnId('own:2', base)).not.toBe(
      stableOwnerTxnId('own:1', base)
    );
  });

  it('satisfies the server contract ^[A-Za-z0-9._-]{8,80}$', () => {
    const id = stableOwnerTxnId('own:1', base);
    expect(id).toMatch(/^[A-Za-z0-9._-]{8,80}$/);
  });

  it('is a 64-bit (16-hex) digest — own-XXXXXXXXXXXXXXXX (Step-7 round-6)', () => {
    // Widened from 32→64 bits so a collision with an earlier payment (which
    // would silently shrink a new payment's allocation) is unreachable.
    expect(stableOwnerTxnId('own:1', base)).toMatch(/^own-[0-9a-f]{16}$/);
  });

  it('no collisions across a large spread of distinct payments', () => {
    const seen = new Set();
    for (let amt = 1; amt <= 400; amt++) {
      for (let d = 1; d <= 9; d++) {
        const id = stableOwnerTxnId('own:1', {
          amount: amt,
          date: `2026-07-0${d}`,
          type: 'transfer',
          reference: ''
        });
        expect(seen.has(id)).toBe(false); // distinct content → distinct key
        seen.add(id);
      }
    }
    expect(seen.size).toBe(400 * 9);
  });

  it('handles an auto-spread payload (no allocation array)', () => {
    const auto = { amount: 100, date: '2026-07-28', type: 'transfer', reference: '' };
    const id = stableOwnerTxnId('own:1', auto);
    expect(id).toMatch(/^[A-Za-z0-9._-]{8,80}$/);
    expect(stableOwnerTxnId('own:1', auto)).toBe(id); // deterministic
  });

  // C8 (owner's decision 29/11/2026): cash has no reference field, so two real cash
  // payments of one amount on one day were ONE key and the second was refused.
  describe('the note («Σημείωση») is part of the key', () => {
    const cash = {
      amount: 50,
      date: '2026-11-29',
      type: 'cash',
      reference: ''
    };
    const note = 'δεύτερη δόση';

    it('two payments that differ only in the note get different keys', () => {
      const without = stableOwnerTxnId('own:1', cash);
      const withNote = stableOwnerTxnId('own:1', {
        ...cash,
        description: note
      });
      expect(withNote).not.toBe(without);
      expect(
        stableOwnerTxnId('own:1', { ...cash, description: 'τρίτη δόση' })
      ).not.toBe(withNote);
    });

    it('the same note gives the same key, spaces around it do not count', () => {
      const plain = stableOwnerTxnId('own:1', { ...cash, description: note });
      expect(
        stableOwnerTxnId('own:1', { ...cash, description: `  ${note} \n` })
      ).toBe(plain);
      expect(plain).not.toBe(stableOwnerTxnId('own:1', cash)); // and it is a key of its own
    });

    it('a reference still tells payments apart when they carry the same note', () => {
      const a = stableOwnerTxnId('own:1', {
        ...base,
        reference: 'REF-A',
        description: note
      });
      const b = stableOwnerTxnId('own:1', {
        ...base,
        reference: 'REF-B',
        description: note
      });
      expect(a).not.toBe(b);
    });

    it('the note is not the reference: the same text in one or the other is another key', () => {
      expect(
        stableOwnerTxnId('own:1', { ...cash, reference: 'X', description: '' })
      ).not.toBe(
        stableOwnerTxnId('own:1', { ...cash, reference: '', description: 'X' })
      );
    });

    it('a note does not erase the allocation from the key', () => {
      const other = {
        ...base,
        description: note,
        allocation: [{ ownerExpenseId: 'a', amount: 100 }]
      };
      expect(
        stableOwnerTxnId('own:1', { ...base, description: note })
      ).not.toBe(stableOwnerTxnId('own:1', other));
    });

    it.each([
      ['a number', 5],
      ['zero', 0],
      ['an object', { text: 'x' }],
      ['an array', ['x']],
      ['true', true]
    ])('a note that is not text (%s) does not throw', (_, description) => {
      let id;
      expect(() => {
        id = stableOwnerTxnId('own:1', { ...cash, description });
      }).not.toThrow();
      expect(id).toMatch(/^own-[0-9a-f]{16}$/);
    });

    // The parts of the key are joined with «|»; the reference may hold «|» too. The note's
    // part must therefore be one that no reference, allocation or other note can imitate
    // (review 29/11/2026: reference «R» + note «|N» was the key of reference «R|» + note «N»).
    describe('the note cannot be confused with what stands next to it', () => {
      const owner = 'n:δοκιμη αλφα|999000001';
      const transfer = { amount: 50, date: '2026-11-29', type: 'transfer' };
      const id = 'aa0000000000000000008c01';

      it.each([
        [
          'the end of the reference and the start of the note',
          { ...transfer, reference: 'R', description: '|N' },
          { ...transfer, reference: 'R|', description: 'N' }
        ],
        [
          'a reference that ends like a note',
          { ...transfer, reference: 'R||N', description: '' },
          { ...transfer, reference: 'R', description: 'N|' }
        ],
        [
          'a note that reads like an allocation',
          {
            ...transfer,
            reference: 'R|',
            description: `${id}:50|N`
          },
          {
            ...transfer,
            reference: 'R||',
            allocation: [{ ownerExpenseId: id, amount: 50 }],
            description: 'N'
          }
        ]
      ])('%s: two payments, two keys', (_, a, b) => {
        expect(stableOwnerTxnId(owner, a)).not.toBe(stableOwnerTxnId(owner, b));
      });

      // What the key may and may not say: two payloads share a key ONLY when owner,
      // amount, date, type, trimmed reference, allocation and trimmed note are all equal.
      const ownerKeys = ['n:δοκιμη αλφα|999000001', 'n:δοκιμη βητα|999000002'];
      const allocations = [
        undefined,
        [{ ownerExpenseId: id, amount: 50 }],
        [
          { ownerExpenseId: id, amount: 20 },
          { ownerExpenseId: 'aa0000000000000000008c02', amount: 30 }
        ]
      ];
      const alphabet = ['|', '=', '%', 'n', ' ', 'δ', 'ε'];

      const identityOf = (ownerKey, p) =>
        JSON.stringify([
          ownerKey,
          p.amount,
          p.date,
          p.type,
          (p.reference || '').trim(),
          (p.allocation || [])
            .map((a) => `${a.ownerExpenseId}:${a.amount}`)
            .sort(),
          String(p.description || '').trim()
        ]);

      // Returns the pairs that broke the rule, in both directions.
      const brokenRules = (entries) => {
        const identityOfKey = new Map();
        const keyOfIdentity = new Map();
        const broken = [];
        for (const [ownerKey, p] of entries) {
          const key = stableOwnerTxnId(ownerKey, p);
          const identity = identityOf(ownerKey, p);
          if (identityOfKey.has(key) && identityOfKey.get(key) !== identity)
            broken.push(
              `one key, two payments: ${identityOfKey.get(key)} / ${identity}`
            );
          if (
            keyOfIdentity.has(identity) &&
            keyOfIdentity.get(identity) !== key
          )
            broken.push(`one payment, two keys: ${identity}`);
          identityOfKey.set(key, identity);
          keyOfIdentity.set(identity, key);
        }
        return { broken, payments: keyOfIdentity.size };
      };

      it('on 4000 random payloads, a key is shared only by equal content', () => {
        let seed = 82751;
        const random = () => {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          return seed / 4294967296;
        };
        const pick = (list) => list[Math.floor(random() * list.length)];
        const text = (longest) =>
          Array.from({ length: Math.floor(random() * (longest + 1)) }, () =>
            pick(alphabet)
          ).join('');
        const entries = [];
        for (let i = 0; i < 4000; i++) {
          const allocation = pick(allocations);
          entries.push([
            i % 5 === 0 ? pick(ownerKeys) : ownerKeys[0],
            {
              amount: pick([50, 75.5]),
              date: pick(['2026-11-29', '2026-11-30']),
              type: pick(['cash', 'transfer']),
              reference: text(3),
              description: text(3),
              ...(allocation ? { allocation } : {})
            }
          ]);
        }
        const { broken, payments } = brokenRules(entries);
        expect(broken.slice(0, 3)).toEqual([]);
        expect(payments).toBeGreaterThan(2000); // the draw really varies
      });

      it('on every reference and note of up to two characters, a key is shared only by equal content', () => {
        const strings = [''];
        for (let length = 1; length <= 2; length++)
          for (const s of [...strings.filter((x) => x.length === length - 1)])
            for (const c of alphabet) strings.push(s + c);
        const entries = [];
        for (const reference of strings)
          for (const description of strings)
            entries.push([
              ownerKeys[0],
              { ...transfer, reference, description }
            ]);
        const { broken } = brokenRules(entries);
        expect(entries.length).toBe(strings.length * strings.length);
        expect(broken.slice(0, 3)).toEqual([]);
      });

      // The shape of a noted payment's key is as fixed as the shape of one without a
      // note: a retry of it, after a refresh or a new release, must meet the same key.
      it('the note comes last, as «n=» and the note percent-encoded', () => {
        expect(
          stableOwnerTxnId('own:1', {
            amount: 50,
            date: '2026-11-29',
            type: 'cash',
            reference: '',
            description: ' δεύτερη δόση '
          })
        ).toBe(
          `own-${digest64(
            'own:1|50|2026-11-29|cash|||n=%CE%B4%CE%B5%CF%8D%CF%84%CE%B5%CF%81%CE%B7%20%CE%B4%CF%8C%CF%83%CE%B7'
          )}`
        );
        expect(stableOwnerTxnId('own:1', { ...base, description: 'a|b' })).toBe(
          `own-${digest64('own:1|100|2026-07-28|transfer|REF-1|a:60,b:40|n=a%7Cb')}`
        );
      });

      it('a note with a lone surrogate (not valid text) does not throw and is not another note', () => {
        const payload = { ...transfer, reference: '' };
        let lone;
        expect(() => {
          lone = stableOwnerTxnId(owner, {
            ...payload,
            description: 'a\uD800'
          });
        }).not.toThrow();
        expect(lone).toMatch(/^own-[0-9a-f]{16}$/);
        for (const other of [
          'a',
          'a\uFFFD',
          '"a\\ud800"',
          'a\uDC00',
          'a%uD800'
        ])
          expect(
            stableOwnerTxnId(owner, { ...payload, description: other })
          ).not.toBe(lone);
      });
    });

    // A retry after the note began to count, of a payment sent before it did, must
    // still be recognised: a payment WITHOUT a note keeps the exact key it always had.
    // The literals were computed with the function as it was before the note counted.
    describe('a payment without a note keeps the key it had before (pinned)', () => {
      const pinned = [
        [
          'cash, no reference, auto-spread',
          'own:1',
          { amount: 50, date: '2026-11-29', type: 'cash', reference: '' },
          'own-117ef19596bd29a9'
        ],
        [
          'transfer with a reference and two allocations',
          'own:1',
          base,
          'own-3546b5153c01de61'
        ],
        [
          'cheque, one allocation, a Greek owner key',
          'n:δοκιμη αλφα|999000001',
          {
            amount: 75.5,
            date: '2026-11-30',
            type: 'cheque',
            reference: 'CHQ-9',
            allocation: [{ ownerExpenseId: 'x', amount: 75.5 }]
          },
          'own-9ea8d2913c35ca3b'
        ]
      ];

      it.each(pinned)('%s', (_, ownerKey, payload, key) => {
        expect(stableOwnerTxnId(ownerKey, payload)).toBe(key);
        for (const description of [undefined, null, '', '   ', ' \t\n ']) {
          expect(stableOwnerTxnId(ownerKey, { ...payload, description })).toBe(
            key
          );
        }
      });
    });
  });
});
