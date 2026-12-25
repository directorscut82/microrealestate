/* eslint-env node, jest */
// billidentity — physical-bill identity probe (BILL-IDENTITY, bill-OCR audit
// 2026-07). Locks the behaviour that a bill re-parsed into a DIFFERENT term is
// still recognised as the same physical λογαριασμός, WITHOUT the probe firing on
// the routine next-month bill for the same meter.
//
// Deliberately its own suite with a ONE-KEY common mock: billidentity.ts imports
// only Collections. Extending billstorage.test.js instead (as first proposed)
// would have needed that suite's {Crypto, logger} factory widened AND would pull
// the PDF-parser + axios chain of billmanager into a B2-archival unit suite.
import { jest } from '@jest/globals';

// Every findOne call is recorded so the tests can assert the QUERY, not just the
// result — the term:{$ne} scoping and the "arm skipped entirely" cases are only
// observable there.
const state = { queries: [], responder: () => null };

jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: {
    Bill: {
      findOne: (q) => {
        state.queries.push(q);
        return { lean: async () => state.responder(q) };
      }
    }
  },
      // billmanager + telegramInboxScanner now take the charge month and the
      // bill-term fit from the shared rule, so this factory must provide it.
      // unstable_mockModule replaces the WHOLE module: an export the graph consumes
      // but the factory omits is `undefined` at call time, which surfaces as a
      // TypeError deep inside rather than a resolution error.
      BillTerm: {
        billTermFitsExpense: () => ({ fits: true }),
        billTermIsOutsideExpense: () => false,
        computeChargeTerm: (b) => {
          const d = new Date(b?.issueDate || b?.periodEnd);
          return Number.isFinite(d.getTime())
            ? d.getUTCFullYear() * 1000000 + (d.getUTCMonth() + 1) * 10000 + 100
            : undefined;
        }
      },
  logger: { error() {}, warn() {}, info() {}, debug() {} }
}));

const { billIdentityKey, findDuplicateBillByIdentity, sameBillDocument, storedCopyOf } =
  await import('../managers/billidentity.js');

const REALM = 'realm-1';
const BUILDING = 'building-1';
const EXPENSE = 'expense-1';
const PROPOSED_TERM = 2026060100;

// A DEH-shaped July bill: period 09/06–09/07, so computeDefaultTerm(periodEnd)
// would normally derive July — the bug is when it derives June instead.
const JULY_BILL = {
  rfCode: 'RF12345678901234567',
  // Per-BILL discriminator (encodes the amount): zero-padded cents + a check
  // digit, so 173,48 € → 000000173482. Three bills for one provision therefore
  // yield three DISTINCT codes, which is what makes it a usable identity key.
  paymentCode: '000000173482',
  billingId: '1 234567 89',
  periodStart: new Date('2026-06-09T00:00:00Z'),
  periodEnd: new Date('2026-07-09T00:00:00Z')
};

const storedBill = (over = {}) => ({
  term: 2026070100,
  totalAmount: 173.48,
  ...over
});

beforeEach(() => {
  state.queries = [];
  state.responder = () => null;
});

const call = (bill = JULY_BILL, term = PROPOSED_TERM) =>
  findDuplicateBillByIdentity(REALM, BUILDING, EXPENSE, bill, term);

describe('findDuplicateBillByIdentity — rfCode arm', () => {
  it('finds the same physical bill filed under a DIFFERENT term', async () => {
    state.responder = (q) => (q.rfCode && q.paymentCode ? storedBill() : null);
    const out = await call();
    expect(out).toEqual({
      term: 2026070100,
      totalAmount: 173.48,
      matchedOn: 'rfCode'
    });
  });

  it('scopes every probe to term:{$ne: proposedTerm}', async () => {
    // The SAME-term case is the ordinary replace flow, already reported by
    // billmanager's existingAmount probe. Reporting it here too would show the
    // operator two banners and bury the actionable one.
    state.responder = () => null;
    await call();
    expect(state.queries.length).toBeGreaterThan(0);
    for (const q of state.queries) {
      expect(q.term).toEqual({ $ne: PROPOSED_TERM });
      expect(q.realmId).toBe(REALM);
      expect(q.buildingId).toBe(BUILDING);
      expect(q.expenseId).toBe(EXPENSE);
    }
  });

  it('is SKIPPED when rfCode is absent — never queries rfCode:undefined', async () => {
    // A checksum-rejected OCR leaves rfCode undefined (billparser/deh.ts:137).
    // A `{rfCode: undefined}` query would match every bill that has no RF at
    // all, i.e. false-positive on an unrelated ΕΥΔΑΠ bill.
    state.responder = () => null;
    await call({ ...JULY_BILL, rfCode: undefined });
    for (const q of state.queries) {
      expect('rfCode' in q).toBe(false);
    }
  });

  it('is SKIPPED when rfCode is an empty / whitespace string', async () => {
    state.responder = () => null;
    await call({ ...JULY_BILL, rfCode: '   ' });
    for (const q of state.queries) {
      expect('rfCode' in q).toBe(false);
    }
  });

  // REGRESSION (2026-07 review): rfCode ALONE must never key this arm. The ΔΕΗ
  // «Κωδικός ηλεκτρονικής πληρωμής» is per-ΠΑΡΟΧΗ, not per-bill — real bills for
  // a single provision (three months, €242,00 / €141,00 / €110,00, three
  // different Α/Α serials) ALL print the SAME RF code. Keying on it alone
  // flagged every routine next-month import as a duplicate.
  it('requires paymentCode TOO — never queries rfCode on its own', async () => {
    state.responder = () => null;
    await call();
    const arm1 = state.queries.filter((q) => 'rfCode' in q);
    expect(arm1.length).toBeGreaterThan(0);
    for (const q of arm1) {
      // rfCode arm must be paired with the per-bill paymentCode.
      expect(q.paymentCode).toBe('000000173482');
    }
  });

  it('is SKIPPED when paymentCode is absent (RF alone is per-provision)', async () => {
    // THE MUTATION-KILLER: drop `&& payCode` from the guard and this fails,
    // because the arm would query on the shared RF alone again.
    state.responder = () => null;
    await call({ ...JULY_BILL, paymentCode: undefined });
    for (const q of state.queries) {
      expect('rfCode' in q).toBe(false);
    }
  });

  it('is SKIPPED when paymentCode is empty / whitespace', async () => {
    state.responder = () => null;
    await call({ ...JULY_BILL, paymentCode: '  ' });
    for (const q of state.queries) {
      expect('rfCode' in q).toBe(false);
    }
  });

  it('does NOT flag next month\u2019s bill that shares the provision RF', async () => {
    // The real-world scenario: same meter, same RF, DIFFERENT paymentCode and
    // period. Must fall through ARM 1, and ARM 2's period band must not match a
    // month-apart periodEnd either → no banner at all.
    state.responder = (q) => {
      if (q.rfCode) {
        // Stored June bill: same RF, its OWN paymentCode.
        return q.paymentCode === '000000173482' ? null : storedBill();
      }
      return null;
    };
    const out = await call({
      ...JULY_BILL,
      paymentCode: '000000173482'
    });
    // A genuine new month must NOT be reported as a duplicate.
    expect(out).toBeUndefined();
  });
});

describe('findDuplicateBillByIdentity — billingId + period arm', () => {
  const noRf = { ...JULY_BILL, rfCode: undefined };

  it('matches on billingId when periodEnd is within a few days', async () => {
    // The real failure mode: the SAME bill re-read with a slightly different
    // period end (a digit misread, or the Athens UTC+3 boundary at deh.ts:37)
    // that pushed the derived term into the adjacent month.
    state.responder = (q) => (q.billingId ? storedBill() : null);
    const out = await call(noRf);
    expect(out).toMatchObject({ term: 2026070100, matchedOn: 'period' });
  });

  it('the periodEnd window is a ±10-day band around this bill', async () => {
    state.responder = () => null;
    await call(noRf);
    const q = state.queries.find((x) => x.billingId);
    expect(q).toBeTruthy();
    const end = JULY_BILL.periodEnd.getTime();
    const day = 24 * 60 * 60 * 1000;
    expect(q.periodEnd.$gte.getTime()).toBe(end - 10 * day);
    expect(q.periodEnd.$lte.getTime()).toBe(end + 10 * day);
    // A month-long window would swallow the next bill; a zero window would miss
    // the very misread this exists to catch.
    expect(
      q.periodEnd.$lte.getTime() - q.periodEnd.$gte.getTime()
    ).toBeLessThan(25 * day);
  });

  it('does NOT match the following month even when the periods TOUCH', async () => {
    // The regression guard on the fix itself. Greek utility periods share a
    // boundary date (…–09/07 then 09/07–09/08), and billingId is the αριθμός
    // παροχής — IDENTICAL every month. An interval-OVERLAP test with inclusive
    // bounds ($lte/$gte) is satisfied by that touching pair, so it would warn on
    // nearly every routine monthly import and train the operator to ignore the
    // one banner that matters. Proximity of periodEnd is the discriminator, so
    // the ~30-day-later bill falls outside the band.
    const nextMonth = {
      ...noRf,
      periodStart: new Date('2026-07-09T00:00:00Z'),
      periodEnd: new Date('2026-08-09T00:00:00Z')
    };
    // Mongo would do the range filter; here the responder proves the QUERY
    // excludes the stored July bill rather than relying on a mock's judgement.
    state.responder = () => null;
    await call(nextMonth, 2026080100);
    const q = state.queries.find((x) => x.billingId);
    const julyEnd = new Date('2026-07-09T00:00:00Z').getTime();
    expect(julyEnd).toBeLessThan(q.periodEnd.$gte.getTime());
  });

  it('is SKIPPED when periodEnd is missing (no unbounded billingId match)', async () => {
    state.responder = () => null;
    await call({ ...noRf, periodEnd: undefined });
    expect(state.queries.filter((q) => q.billingId)).toHaveLength(0);
  });

  it('is SKIPPED when periodStart is missing', async () => {
    state.responder = () => null;
    await call({ ...noRf, periodStart: undefined });
    expect(state.queries.filter((q) => q.billingId)).toHaveLength(0);
  });

  it('is SKIPPED when a period bound is an unparseable date', async () => {
    state.responder = () => null;
    await call({ ...noRf, periodEnd: 'not-a-date' });
    expect(state.queries.filter((q) => q.billingId)).toHaveLength(0);
  });

  it('is SKIPPED when billingId is absent', async () => {
    state.responder = () => null;
    await call({ ...noRf, billingId: undefined });
    expect(state.queries.filter((q) => q.billingId)).toHaveLength(0);
  });
});

describe('findDuplicateBillByIdentity — no match', () => {
  it('returns undefined when nothing matches', async () => {
    state.responder = () => null;
    await expect(call()).resolves.toBeUndefined();
  });

  it('prefers the rfCode arm and does not run the billingId probe on a hit', async () => {
    state.responder = (q) => (q.rfCode ? storedBill() : null);
    await call();
    expect(state.queries.filter((q) => q.billingId)).toHaveLength(0);
  });

  it('falls through to the billingId arm when rfCode finds nothing', async () => {
    state.responder = (q) => (q.billingId ? storedBill() : null);
    const out = await call();
    expect(out?.matchedOn).toBe('period');
    expect(state.queries.filter((q) => q.rfCode)).toHaveLength(1);
  });

  it('coerces a missing totalAmount on the stored doc to 0 rather than NaN', async () => {
    state.responder = (q) =>
      q.rfCode ? storedBill({ totalAmount: undefined }) : null;
    const out = await call();
    expect(out.totalAmount).toBe(0);
  });
});

// BILLCOPY (25/12/2026): one document read by two readers (its PDF's text, its photo's OCR)
// gets two payment codes, or one and none. The same document is the same supply, issue day,
// period and total, with codes that do not CONTRADICT: only two codes of the same kind that
// differ are another bill. Synthetic codes only.
describe('sameBillDocument — the same document in another form', () => {
  const base = {
    billingId: '9 99977103-016',
    issueDate: '2026-12-05T00:00:00.000Z',
    periodStart: '2026-10-05T00:00:00.000Z',
    periodEnd: '2026-11-04T00:00:00.000Z',
    totalAmount: 300
  };
  const key = (codes = {}) => billIdentityKey({ ...base, ...codes });
  // one code of each kind, and another of the same kind
  const KINDS = {
    rf: ['RF18999000000000000001', 'RF18999000000000000002'],
    dehAmount: ['0000003007', '0000003009'],
    eydapDocument: ['202699900001000203', '202699900001000304'],
    eydapPayment: [
      '2026999000010002' + '000030000' + '20261228' + '99900001',
      '2026999000010003' + '000030000' + '20261228' + '99900001'
    ],
    other: ['ΑΒ-1', 'ΑΒ-2']
  };
  const codeKey = (c) => key(/^RF/.test(c) ? { rfCode: c } : { paymentCode: c });

  it('the same key: the same document; no key: never', () => {
    expect(sameBillDocument(key(), key())).toBe(true);
    expect(sameBillDocument(codeKey(KINDS.rf[0]), codeKey(KINDS.rf[0]))).toBe(true);
    expect(sameBillDocument('', '')).toBe(false);
    expect(sameBillDocument(key(), '')).toBe(false);
    expect(sameBillDocument(undefined, key())).toBe(false);
  });

  it('an absent code on either side or both is no evidence of another bill', () => {
    for (const [a] of Object.values(KINDS)) {
      expect(sameBillDocument(codeKey(a), key())).toBe(true);
      expect(sameBillDocument(key(), codeKey(a))).toBe(true);
    }
  });

  it('two codes of one kind that differ are another bill; equal ones the same', () => {
    for (const [name, [a, b]] of Object.entries(KINDS)) {
      expect([name, sameBillDocument(codeKey(a), codeKey(b))]).toEqual([name, false]);
      expect([name, sameBillDocument(codeKey(b), codeKey(a))]).toEqual([name, false]);
      expect([name, sameBillDocument(codeKey(a), codeKey(a))]).toEqual([name, true]);
    }
  });

  const EYDAP_PAIR = ['eydapDocument', 'eydapPayment'];
  it('codes of two kinds are no evidence of another bill (every pair but ΕΥΔΑΠ’s two)', () => {
    const names = Object.keys(KINDS);
    for (const x of names) {
      for (const y of names) {
        if (x === y || (EYDAP_PAIR.includes(x) && EYDAP_PAIR.includes(y))) continue;
        expect([x, y, sameBillDocument(codeKey(KINDS[x][0]), codeKey(KINDS[y][1]))]).toEqual([
          x,
          y,
          true
        ]);
      }
    }
  });

  // R1: the 41-digit string begins with the document number without its 2-digit tail
  it('ΕΥΔΑΠ: the 41-digit string against the document number, by its first 16 digits', () => {
    const [doc1, doc2] = KINDS.eydapDocument; // prefixes …0002 / …0003
    const [pay1, pay2] = KINDS.eydapPayment; // prefixes …0002 / …0003
    expect(sameBillDocument(codeKey(pay1), codeKey(doc1))).toBe(true);
    expect(sameBillDocument(codeKey(doc1), codeKey(pay1))).toBe(true);
    expect(sameBillDocument(codeKey(pay2), codeKey(doc2))).toBe(true);
    expect(sameBillDocument(codeKey(pay1), codeKey(doc2))).toBe(false);
    expect(sameBillDocument(codeKey(doc2), codeKey(pay1))).toBe(false);
    expect(sameBillDocument(codeKey(pay2), codeKey(doc1))).toBe(false);
  });

  it('the rest of the identity must be equal whatever the codes', () => {
    const rf = { rfCode: KINDS.rf[0] };
    for (const other of [
      { billingId: '999977103017' },
      { issueDate: '2026-12-06T00:00:00.000Z' },
      { issueDate: undefined },
      { periodStart: '2026-10-06T00:00:00.000Z' },
      { periodEnd: '2026-11-05T00:00:00.000Z' },
      { totalAmount: 300.01 }
    ]) {
      expect(sameBillDocument(key(rf), key({ ...other }))).toBe(false);
      expect(sameBillDocument(key(), key(other))).toBe(false);
    }
  });

  it('a key stored by the code live before this change is compared as it stands', () => {
    // ΕΥΔΑΠ: the PDF stored the document number, the photo read the 41-digit string
    const storedPdf = '999977103016|2026-12-05|2026-10-05|2026-11-04|30000|202699900001000203';
    expect(sameBillDocument(codeKey(KINDS.eydapPayment[0]), storedPdf)).toBe(true);
    // ΔΕΗ: the PDF stored its RF, the photo read none
    const storedDeh = '999977103016|2026-12-05|2026-10-05|2026-11-04|30000|RF18999000000000000001';
    expect(sameBillDocument(key(), storedDeh)).toBe(true);
    expect(sameBillDocument(codeKey(KINDS.rf[1]), storedDeh)).toBe(false);
    // a text of another shape is only equal to itself
    expect(sameBillDocument('garbage', 'garbage')).toBe(true);
    expect(sameBillDocument('garbage', key())).toBe(false);
  });
});

// R2 (after the review): when several stored bills of the month match, never «the first».
describe('storedCopyOf — which stored bill a reading is a copy of', () => {
  const base = {
    billingId: '999900047',
    issueDate: '2026-12-04T00:00:00.000Z',
    periodStart: '2026-09-02T00:00:00.000Z',
    periodEnd: '2026-11-30T00:00:00.000Z',
    totalAmount: 300
  };
  const key = (paymentCode, rfCode) => billIdentityKey({ ...base, paymentCode, rfCode });
  const bill = (id, k) => ({ _id: id, identityKey: k });
  const A = bill('A', key('202699900001000203')); // ΕΥΔΑΠ document A (PDF)
  const B = bill('B', key('202699900001000304')); // ΕΥΔΑΠ document B (PDF)
  const photoOfB = key('2026999000010003' + '000030000' + '20261228' + '99900001');

  it('the exact key first, even when another bill matches too', () => {
    const noCode = bill('N', key());
    expect(storedCopyOf(A.identityKey, [noCode, A])).toBe(A);
  });

  it('else the ONE bill that matches: B’s photo is B’s copy, not A’s', () => {
    expect(storedCopyOf(photoOfB, [A, B])).toBe(B);
    expect(storedCopyOf(photoOfB, [B, A])).toBe(B);
  });

  it('two that match and none exactly: no copy', () => {
    const r1 = bill('R1', key(undefined, 'RF18999000000000000001'));
    const r2 = bill('R2', key(undefined, 'RF18999000000000000002'));
    expect(storedCopyOf(key(), [r1, r2])).toBeUndefined();
    expect(storedCopyOf(key(), [r1])).toBe(r1);
  });

  it('no key, or nothing that matches: no copy', () => {
    expect(storedCopyOf('', [A])).toBeUndefined();
    expect(storedCopyOf(undefined, [A])).toBeUndefined();
    expect(storedCopyOf(key('202699900001000405'), [A, B])).toBeUndefined();
  });

  it('a stored bill without a stored key is read from its fields', () => {
    const legacy = { _id: 'L', ...base, paymentCode: '202699900001000203' };
    expect(storedCopyOf(key('2026999000010002' + '000030000' + '20261228' + '99900001'), [legacy])).toBe(legacy);
  });
});
