/**
 * ORDER RCPT §B — a bill is PROPOSED only when the receipt's code, date and amount leave
 * exactly one; otherwise nothing is proposed and the landlord picks.
 *
 * The receipts go through the route the window calls (`parsePaymentReceipts`), with the PDF
 * reader mocked to hand back an invented receipt text and the open bills and repairs mocked;
 * then, where the census ran it, through `confirmPayment`. Before this order the server marked
 * nothing and the window pre-selected the FIRST candidate, a weak one too: a receipt whose
 * bill is not in the app was recorded on another bill with one click (census §6). Every code,
 * amount and date here is invented.
 */
import { jest } from '@jest/globals';

const state = { bills: [], buildings: [] };

jest.unstable_mockModule('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  getDocument: ({ data }) => ({
    promise: Promise.resolve({
      numPages: 1,
      getPage: async () => ({
        getTextContent: async () => ({
          items: [{ str: Buffer.from(data).toString('utf8').slice(4) }]
        })
      })
    })
  })
}));

jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: {
    Bill: {
      find: () => ({
        lean: async () =>
          state.bills
            .filter((b) => ['pending', 'partial'].includes(b.status))
            .map((b) => ({
              ...b,
              receipts: Array.isArray(b.receipts) ? [...b.receipts] : b.receipts
            }))
      }),
      findOne: async ({ _id }) => state.bills.find((b) => b._id === _id) || null
    },
    Building: {
      find: () => ({ lean: async () => state.buildings }),
      findOne: async () => null
    }
  },
  Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) },
  Crypto: { encrypt: (v) => v, decrypt: (v) => v },
  BillTerm: {
    billTermFitsExpense: () => ({ fits: true }),
    billTermIsOutsideExpense: () => false,
    computeChargeTerm: () => undefined
  },
  logger: { error() {}, debug() {}, warn() {}, info() {} },
  ServiceError: class ServiceError extends Error {
    constructor(message, code) {
      super(message);
      this.statusCode = code;
    }
  }
}));

const { parsePaymentReceipts, confirmPayment } = await import(
  '../managers/billmanager.js'
);
const { proposeCandidate } = await import('../managers/billparser/matching.js');

const BUILDING = 'cccccccccccccccccccccccc';
// Invented, checksum-valid.
const RF_1 = 'RF8799900000000000000411';
const RF_2 = 'RF6099900000000000000412';
const RF_3 = 'RF7699900000000000000415';
const IBAN_C = 'GR9601109999990000000000419';

let seq = 0;
function bill(name, o) {
  seq += 1;
  return {
    _id: `${'a'.repeat(23)}${seq.toString(16)}`.slice(-24),
    name,
    realmId: 'realm-1',
    buildingId: BUILDING,
    expenseId: 'e1',
    provider: 'deh',
    billingId: '999000071',
    status: 'pending',
    receipts: [],
    term: 2026010100 + seq * 10000,
    issueDate: new Date('2026-01-05'),
    ocrText: 'ΔΕΗ ΛΟΓΑΡΙΑΣΜΟΣ ΡΕΥΜΑΤΟΣ ΔΟΚΙΜΗ ΚΑΠΠΑ',
    ...o,
    async save() {}
  };
}
function repair(name, o) {
  seq += 1;
  return {
    _id: `${'b'.repeat(23)}${seq.toString(16)}`.slice(-24),
    name,
    status: 'completed',
    receipts: [],
    ...o
  };
}
const nameOf = (c) =>
  [...state.bills, ...state.buildings.flatMap((b) => b.repairs)].find(
    (x) => x._id === (c.billId || c.repairId)
  )?.name;

/** A receipt text: a bank's labels, the given values. */
const receipt = ({ amount, date = '10/03/2026', rf, iban, extra = '' }) =>
  [
    'ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ',
    'ΑΠΟΔΕΙΞΗ ΠΛΗΡΩΜΗΣ ΔΕΗ',
    `Ημερομηνία Συναλλαγής: ${date}`,
    `Ποσό: ${amount} EUR`,
    rf ? `Κωδικός Πληρωμής: ${rf}` : '',
    iban ? `Προς Λογαριασμό: ${iban}` : '',
    extra
  ]
    .filter(Boolean)
    .join('\n');

async function parse(text) {
  let body;
  await parsePaymentReceipts(
    {
      realm: { _id: 'realm-1' },
      files: [
        { originalname: 'receipt.pdf', buffer: Buffer.from(`%PDF${text}`) }
      ]
    },
    { json: (x) => (body = x) }
  );
  return body[0];
}
async function confirm(payment) {
  let body;
  await confirmPayment(
    { realm: { _id: 'realm-1' }, body: { payments: [payment] } },
    { json: (x) => (body = x) }
  );
  return body.updated;
}
/** Which candidate is proposed (by name), or null; and that at most one is. */
async function proposedFor(text) {
  const r = await parse(text);
  const proposed = r.candidates.filter((c) => c.proposed);
  expect(proposed.length).toBeLessThanOrEqual(1);
  // The list and its order are the scorer's, proposal or not.
  const scores = r.candidates.map((c) => c.score);
  expect(scores).toEqual([...scores].sort((a, b) => b - a));
  return proposed.length ? nameOf(proposed[0]) : null;
}

beforeEach(() => {
  state.bills = [];
  state.buildings = [
    {
      _id: BUILDING,
      realmId: 'realm-1',
      name: 'ΔΟΚΙΜΗ ΚΤΙΡΙΟ',
      expenses: [{ _id: 'e1', name: 'ΔΟΚΙΜΗ ΡΕΥΜΑ' }],
      repairs: [],
      contractors: [
        { _id: 'k1', name: 'ΔΟΚΙΜΑΚΗΣ', company: 'ΔΟΚΙΜΑΚΗΣ ΗΛΕΚΤΡΙΚΑ' }
      ]
    }
  ];
});

describe('must-hold 4 — which candidate a receipt proposes', () => {
  it('one strong → proposed (a part payment too)', async () => {
    state.bills = [
      bill('A', { rfCode: RF_1, totalAmount: 100 }),
      bill('B', { rfCode: RF_2, totalAmount: 60 })
    ];
    expect(await proposedFor(receipt({ amount: '40,00', rf: RF_1 }))).toBe('A');
  });

  it('several strong (one code) and one with the exact remaining amount → that one', async () => {
    state.bills = [
      bill('A', { rfCode: RF_1, totalAmount: 100 }),
      bill('B', { rfCode: RF_1, totalAmount: 60 })
    ];
    expect(await proposedFor(receipt({ amount: '60,00', rf: RF_1 }))).toBe('B');
  });

  it('several strong and a part payment → none', async () => {
    state.bills = [
      bill('A', { rfCode: RF_1, totalAmount: 100 }),
      bill('B', { rfCode: RF_1, totalAmount: 60 })
    ];
    expect(
      await proposedFor(receipt({ amount: '30,00', rf: RF_1 }))
    ).toBeNull();
  });

  it('a code that belongs to no bill, three weak candidates → none', async () => {
    state.bills = [
      bill('A', { rfCode: RF_1, totalAmount: 70 }),
      bill('B', { rfCode: RF_1, totalAmount: 120 }),
      bill('C', { rfCode: RF_2, totalAmount: 19.99 })
    ];
    const r = await parse(receipt({ amount: '19,99', rf: RF_3 }));
    expect(r.candidates.length).toBe(3);
    expect(r.candidates.every((c) => !c.strong)).toBe(true);
    expect(r.candidates.filter((c) => c.proposed)).toEqual([]);
  });

  it('a weak candidate with the exact REMAINING amount, alone and best-ranked → proposed', async () => {
    state.bills = [
      bill('A', {
        totalAmount: 100,
        status: 'partial',
        receipts: [{ amount: 54.5 }],
        ocrText: 'ΔΕΗ ΛΟΓΑΡΙΑΣΜΟΣ ΔΟΚΙΜΗ ΚΑΠΠΑ ΟΔΟΣ ΖΗΤΑ'
      }),
      bill('B', { totalAmount: 80 })
    ];
    expect(
      await proposedFor(receipt({ amount: '45,50', extra: 'ΟΔΟΣ ΖΗΤΑ' }))
    ).toBe('A');
  });

  it('R1: the exact remaining amount is not best-ranked → none', async () => {
    state.bills = [
      bill('A', {
        totalAmount: 100,
        status: 'partial',
        receipts: [{ amount: 54.5 }]
      }),
      bill('B', { totalAmount: 80, ocrText: 'ΔΕΗ ΛΟΓΑΡΙΑΣΜΟΣ ΟΔΟΣ ΖΗΤΑ' })
    ];
    expect(
      await proposedFor(receipt({ amount: '45,50', extra: 'ΟΔΟΣ ΖΗΤΑ' }))
    ).toBeNull();
  });

  it('R1 (the review’s case): a part payment of A equal to B’s remaining, the receipt naming A → none', async () => {
    state.bills = [
      bill('A', {
        rfCode: RF_1,
        totalAmount: 119.31,
        ocrText: 'ΔΟΚΙΜΗ ΑΛΦΑ ΘΗΤΑ ΙΩΤΑ ΚΑΠΠΑ ΛΑΜΒΔΑ ΠΛΗΡΩΜΗ'
      }),
      bill('B', {
        rfCode: RF_1,
        totalAmount: 82.34,
        ocrText: 'ΔΟΚΙΜΗ ΒΗΤΑ ΠΛΗΡΩΜΗ'
      })
    ];
    const r = await parse(
      receipt({
        amount: '82,34',
        rf: RF_1,
        extra: 'ΔΟΚΙΜΗ ΑΛΦΑ ΘΗΤΑ ΙΩΤΑ ΚΑΠΠΑ ΛΑΜΒΔΑ'
      })
    );
    expect(nameOf(r.candidates[0])).toBe('A');
    expect(r.candidates.filter((c) => c.proposed)).toEqual([]);
  });

  it('R1: the proposed candidate is in the list, also beyond the eight best', async () => {
    const shared = 'ΑΛΦΑ ΔΟΚΙΜΗ ΠΛΗΡΩΜΗ ΛΑΜΒΔΑ ΙΩΤΑ ΟΜΙΚΡΟΝ ΑΡΙΘΜΟΣ ΚΑΤΑΒΟΛΗ';
    state.bills = [
      ...Array.from({ length: 9 }, (_, i) =>
        bill(`D${i}`, {
          rfCode: RF_2,
          totalAmount: 59.63,
          status: 'partial',
          receipts: [{ amount: 1 }],
          ocrText: shared
        })
      ),
      bill('ONE', { totalAmount: 59.63, ocrText: 'ΘΗΤΑ ΔΕΛΤΑ' })
    ];
    const r = await parse(
      receipt({ amount: '59,63', rf: RF_1, extra: shared })
    );
    const proposed = r.candidates.filter((c) => c.proposed);
    expect(proposed.map(nameOf)).toEqual(['ONE']);
    expect(r.candidates.length).toBe(9);
    expect(nameOf(r.candidates[8])).toBe('ONE');
  });

  it('…and twice → none', async () => {
    state.bills = [
      bill('A', {
        totalAmount: 100,
        status: 'partial',
        receipts: [{ amount: 54.5 }]
      }),
      bill('B', { totalAmount: 45.5 })
    ];
    expect(await proposedFor(receipt({ amount: '45,50' }))).toBeNull();
  });

  it('a bill issued after the payment is not proposed', async () => {
    state.bills = [
      bill('A', {
        rfCode: RF_1,
        totalAmount: 100,
        issueDate: new Date('2026-04-01')
      }),
      bill('B', {
        rfCode: RF_1,
        totalAmount: 100,
        issueDate: new Date('2026-02-01')
      })
    ];
    expect(await proposedFor(receipt({ amount: '100,00', rf: RF_1 }))).toBe(
      'B'
    );
    state.bills = [
      bill('A', {
        rfCode: RF_1,
        totalAmount: 100,
        issueDate: new Date('2026-04-01')
      })
    ];
    expect(
      await proposedFor(receipt({ amount: '100,00', rf: RF_1 }))
    ).toBeNull();
  });

  it('a bill with no stored RF against a receipt with an RF is not a disagreement', async () => {
    state.bills = [
      bill('A', { totalAmount: 72.4 }),
      bill('B', { rfCode: RF_2, totalAmount: 72.4 })
    ];
    expect(await proposedFor(receipt({ amount: '72,40', rf: RF_1 }))).toBe('A');
  });

  it('a repair by its contractor’s IBAN (strong)', async () => {
    state.buildings[0].repairs = [
      repair('R', {
        title: 'ΕΠΙΣΚΕΥΗ ΠΙΝΑΚΑ',
        description: `Πληρωμή στον ${IBAN_C}`,
        actualCost: 300,
        contractorId: 'k1'
      })
    ];
    state.bills = [bill('A', { totalAmount: 150 })];
    expect(await proposedFor(receipt({ amount: '150,00', iban: IBAN_C }))).toBe(
      'R'
    );
  });

  it('a repair by its contractor’s name with the exact amount', async () => {
    state.buildings[0].repairs = [
      repair('R', {
        title: 'ΕΠΙΣΚΕΥΗ ΘΥΡΑΣ',
        actualCost: 220,
        contractorId: 'k1'
      })
    ];
    state.bills = [bill('A', { totalAmount: 90 })];
    expect(
      await proposedFor(
        receipt({ amount: '220,00', extra: 'Δικαιούχος: ΔΟΚΙΜΑΚΗΣ ΗΛΕΚΤΡΙΚΑ' })
      )
    ).toBe('R');
  });
});

describe('proposeCandidate (pure)', () => {
  const c = (o) => ({ kind: 'bill', strong: false, remaining: 50, ...o });
  it('no amount read: only a single strong one is proposed', () => {
    expect(proposeCandidate({ rfCodes: [] }, [c({ strong: true }), c()])).toBe(
      0
    );
    expect(
      proposeCandidate({ rfCodes: [] }, [
        c({ strong: true }),
        c({ strong: true })
      ])
    ).toBe(-1);
    expect(proposeCandidate({ rfCodes: [] }, [c()])).toBe(-1);
  });
  it('a disagreeing strong bill is out, so the other one is alone', () => {
    expect(
      proposeCandidate({ amount: 50, rfCodes: [RF_1] }, [
        c({ strong: true, rfCode: RF_2 }),
        c({ strong: true, rfCode: RF_1 })
      ])
    ).toBe(1);
  });
  it('a repair never disagrees and is never too late', () => {
    expect(
      proposeCandidate(
        { amount: 50, date: new Date('2026-01-01'), rfCodes: [RF_1] },
        [c({ kind: 'repair', issueDate: new Date('2026-05-01') })]
      )
    ).toBe(0);
  });
  it('the payment ON the issue day is not too late', () => {
    const d = new Date('2026-02-01');
    expect(
      proposeCandidate({ amount: 50, date: d, rfCodes: [] }, [
        c({ issueDate: d })
      ])
    ).toBe(0);
  });
});

describe('proposeCandidate (pure) — the review’s cases, with R1', () => {
  const A = 'RF-A';
  const B = 'RF-B';
  const now = new Date('2024-02-07');
  const bill = (o = {}) => ({
    kind: 'bill',
    strong: false,
    remaining: 71.34,
    score: 0.3,
    ...o
  });
  const repair = (o = {}) => ({ ...bill(o), kind: 'repair' });
  const a = (o = {}) => bill({ strong: true, rfCode: A, score: 10.5, ...o });
  const b = (o = {}) =>
    bill({ strong: true, rfCode: A, remaining: 83.22, score: 10.3, ...o });
  const c3 = (o = {}) =>
    bill({ strong: true, rfCode: A, remaining: 99.79, score: 10.2, ...o });
  const ROWS = [
    ['two strong, the exact one best-ranked', 71.34, [A], [a(), b()], 0],
    ['two strong, the exact one NOT best-ranked', 83.22, [A], [a(), b()], -1],
    [
      'two strong, the exact one best-ranked the other way',
      83.22,
      [A],
      [a({ score: 10.1 }), b()],
      1
    ],
    ['two strong, smaller', 40.64, [A], [a(), b()], -1],
    ['two strong, larger', 104.28, [A], [a(), b()], -1],
    [
      'three strong, exact best-ranked',
      99.79,
      [A],
      [a(), b(), c3({ score: 10.8 })],
      2
    ],
    ['three strong, exact not best-ranked', 99.79, [A], [a(), b(), c3()], -1],
    ['same remaining, same score', 71.34, [A], [a(), a()], -1],
    [
      'the exact one shares the top score: none',
      71.34,
      [A],
      [a(), b({ score: 10.5 })],
      -1
    ],
    [
      'two RFs on the receipt, two strong',
      71.34,
      [A, B],
      [a(), bill({ strong: true, rfCode: B, remaining: 72.64, score: 10.4 })],
      0
    ],
    [
      'a blank stored RF does not disagree',
      71.34,
      [A],
      [bill(), bill({ rfCode: B, score: 0.5 })],
      0
    ],
    ['paid on the issue day', 71.34, [A], [a({ issueDate: now })], 0],
    [
      'paid the day before the issue',
      71.34,
      [A],
      [a({ issueDate: new Date('2024-02-08') })],
      -1
    ],
    [
      'paid the day after the issue',
      71.34,
      [A],
      [a({ issueDate: new Date('2024-02-06') })],
      0
    ],
    [
      'no date: never too late',
      71.34,
      [A],
      [a({ issueDate: new Date('2024-02-08') })],
      0,
      null
    ],
    [
      'a repair and a bill with the same remaining and score',
      71.34,
      [],
      [bill(), repair()],
      -1
    ],
    [
      'one strong repair',
      71.34,
      [B],
      [bill(), repair({ strong: true, remaining: 82.92, score: 10.1 })],
      1
    ],
    [
      'ten open, two exact',
      71.34,
      [],
      [
        bill({ score: 0.6 }),
        ...Array.from({ length: 8 }, () => bill({ remaining: 71.32 })),
        bill()
      ],
      -1
    ],
    [
      'ten open, one exact and best-ranked',
      71.34,
      [],
      [
        ...Array.from({ length: 9 }, () => bill({ remaining: 71.32 })),
        bill({ score: 0.6 })
      ],
      9
    ],
    [
      'ten open, one exact not best-ranked',
      71.34,
      [],
      [
        ...Array.from({ length: 9 }, () =>
          bill({ remaining: 71.32, score: 0.5 })
        ),
        bill({ score: 0.4 })
      ],
      -1
    ],
    [
      'one strong overrides a weak exact',
      71.34,
      [A],
      [a({ remaining: 50 }), bill({ score: 0.9 })],
      0
    ],
    ['no amount', undefined, [], [bill()], -1],
    ['zero', 0, [], [bill({ remaining: 0 })], -1],
    ['negative', -3, [], [bill({ remaining: -3 })], -1],
    ['an amount that is not a number', 'λέξη', [], [bill()], -1],
    [
      'a stored issue date that is not a date counts as none',
      71.34,
      [A],
      [a({ issueDate: new Date('xyz') })],
      0
    ]
  ];
  for (const [what, amount, rfCodes, candidates, want, date = now] of ROWS) {
    it(what, () => {
      expect(
        proposeCandidate(
          { amount, rfCodes, date: date || undefined },
          candidates
        )
      ).toBe(want);
    });
  }
});

describe('R4 — a stored value that is not what it should be never stops the upload', () => {
  const BAD = [null, '', 'λέξη', new Date('x'), 12345, { a: 1 }];
  const BILL_FIELDS = [
    'issueDate',
    'dueDate',
    'totalAmount',
    'receipts',
    'rfCode',
    'paymentCode',
    'provider',
    'ocrText',
    'billingId'
  ];
  const REPAIR_FIELDS = [
    'actualCost',
    'startDate',
    'completionDate',
    'receipts',
    'title',
    'contractorId'
  ];
  const good = () =>
    bill('GOOD', {
      rfCode: RF_1,
      totalAmount: 78.43,
      ocrText: 'ΔΕΗ ΛΟΓΑΡΙΑΣΜΟΣ ΓΑΜΑ'
    });
  const text = () => receipt({ amount: '78,43', rf: RF_1 });
  const proposedName = async () => {
    const r = await parse(text());
    expect(r.candidates.some((c) => nameOf(c) === 'GOOD')).toBe(true);
    return nameOf(r.candidates.find((c) => c.proposed) || {});
  };
  for (const field of BILL_FIELDS) {
    for (const value of BAD) {
      it(`a bill with ${field} = ${value instanceof Date ? 'an invalid date' : JSON.stringify(value)}`, async () => {
        state.bills = [
          good(),
          bill('BAD', {
            totalAmount: 33.3,
            ocrText: 'ΔΕΗ ΔΟΚΙΜΗ ΧΙ',
            [field]: value
          })
        ];
        expect(await proposedName()).toBe('GOOD');
      });
    }
  }
  for (const field of REPAIR_FIELDS) {
    for (const value of BAD) {
      it(`a repair with ${field} = ${value instanceof Date ? 'an invalid date' : JSON.stringify(value)}`, async () => {
        state.bills = [good()];
        state.buildings[0].repairs = [
          repair('BADR', {
            title: 'ΕΠΙΣΚΕΥΗ ΧΙ',
            actualCost: 44.4,
            contractorId: 'k1',
            [field]: value
          })
        ];
        expect(await proposedName()).toBe('GOOD');
      });
    }
  }
});

describe('S1 — the same receipt is the same receipt, however its text is spaced', () => {
  const ONE_LINE =
    'ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ ΘΗΤΑ Βεβαίωση καταβολής Συναλλαγή: 07/02/2024 Ποσό EUR 51,27';
  const LINES =
    'ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ ΘΗΤΑ\nΒεβαίωση καταβολής\nΣυναλλαγή:  07/02/2024\n\tΠοσό EUR 51,27\n';
  const payment = (ocrText, amount = 51.27) => ({
    kind: 'bill',
    billId: state.bills[0]._id,
    amount,
    date: '2024-02-07',
    ocrText
  });
  it('recorded before (one line), uploaded again after (lines): a duplicate, one receipt', async () => {
    state.bills = [bill('A', { rfCode: RF_1, totalAmount: 160 })];
    expect((await confirm(payment(ONE_LINE)))[0].duplicate).toBeFalsy();
    expect((await confirm(payment(LINES)))[0].duplicate).toBe(true);
    expect(state.bills[0].receipts).toHaveLength(1);
  });
  it('a different receipt of the same amount and day is still recorded', async () => {
    state.bills = [bill('A', { rfCode: RF_1, totalAmount: 160 })];
    await confirm(payment(ONE_LINE));
    const [u] = await confirm(payment(`${LINES} Αρ. 999000000000000002`));
    expect(u.duplicate).toBeFalsy();
    expect(state.bills[0].receipts).toHaveLength(2);
  });
});

describe('R4 — a repair cost stored as a numeric text', () => {
  for (const [cost, proposed] of [
    ['120.50', 'R'],
    ['120,50', 'R'],
    ['λέξη', null],
    [true, null]
  ]) {
    it(`actualCost = ${JSON.stringify(cost)}`, async () => {
      state.bills = [bill('A', { totalAmount: 90 })];
      state.buildings[0].repairs = [
        repair('R', {
          title: 'ΕΠΙΣΚΕΥΗ ΘΥΡΑΣ',
          actualCost: cost,
          contractorId: 'k1'
        })
      ];
      expect(
        await proposedFor(
          receipt({
            amount: '120,50',
            extra: 'Δικαιούχος: ΔΟΚΙΜΑΚΗΣ ΗΛΕΚΤΡΙΚΑ'
          })
        )
      ).toBe(proposed);
    });
  }
});

describe('must-hold 5 — the census’s five runs, on invented bills', () => {
  const NOV = () =>
    bill('NOV', {
      rfCode: RF_2,
      totalAmount: 90,
      issueDate: new Date('2026-01-05')
    });
  const DEC = () =>
    bill('DEC', {
      rfCode: RF_1,
      totalAmount: 120,
      issueDate: new Date('2026-02-05')
    });
  const pay = async (r, picked) =>
    confirm({
      kind: picked.kind,
      billId: picked.billId,
      amount: r.recognized.amount,
      date: r.recognized.date,
      ocrText: r.ocrText
    });

  it('a part payment with the December RF: proposed, partial; the same file again: December named, nothing proposed, picked: duplicate', async () => {
    state.bills = [NOV(), DEC()];
    const text = receipt({ amount: '50,00', rf: RF_1 });
    const r = await parse(text);
    const proposed = r.candidates.find((c) => c.proposed);
    expect(nameOf(proposed)).toBe('DEC');
    const [u] = await pay(r, proposed);
    expect([u.status, u.paidSoFar, u.remaining]).toEqual(['partial', 50, 70]);
    // RECEIPT2 R2: read again, the bill that holds it is named and none is proposed
    const again = await parse(text);
    const dec = state.bills.find((b) => b.name === 'DEC');
    expect(again.alreadyOn).toMatchObject({
      billId: dec._id,
      amount: 50,
      date: new Date(r.recognized.date)
    });
    expect(again.candidates.some((c) => c.proposed)).toBe(false);
    const picked = again.candidates.find((c) => c.billId === dec._id);
    expect(picked).toBeDefined();
    const [d] = await pay(again, picked);
    expect(d.duplicate).toBe(true);
  });

  it('a receipt with an RF of no bill: listed, NOTHING proposed', async () => {
    state.bills = [NOV(), DEC()];
    const r = await parse(receipt({ amount: '19,99', rf: RF_3 }));
    expect(r.candidates.length).toBeGreaterThan(0);
    expect(r.candidates.some((c) => c.proposed)).toBe(false);
  });

  it('more than is owed, the right RF: proposed, and the overpayment is said', async () => {
    state.bills = [NOV(), DEC()];
    state.bills[1].receipts = [{ amount: 40 }];
    state.bills[1].status = 'partial';
    const r = await parse(receipt({ amount: '93,70', rf: RF_1 }));
    const proposed = r.candidates.find((c) => c.proposed);
    expect(nameOf(proposed)).toBe('DEC');
    const [u] = await pay(r, proposed);
    expect([u.status, u.overpaid]).toEqual(['paid', 13.7]);
  });

  it('the ΕΥΔΑΠ receipt with the 41-digit string: strong, proposed', async () => {
    const PS = '2026999000000611' + '000006345' + '20260220' + '09990007';
    state.bills = [
      NOV(),
      DEC(),
      bill('EYDAP', {
        provider: 'eydap',
        paymentCode: PS,
        totalAmount: 63.45,
        ocrText: 'ΕΥΔΑΠ'
      })
    ];
    const r = await parse(
      receipt({ amount: '63,45', extra: `Κωδικός: ${PS}` })
    );
    const top = r.candidates[0];
    expect([nameOf(top), top.strong, top.proposed]).toEqual([
      'EYDAP',
      true,
      true
    ]);
  });
});
