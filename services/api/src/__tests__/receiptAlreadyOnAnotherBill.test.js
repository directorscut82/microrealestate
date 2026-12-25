/* eslint-env node, jest */
/**
 * ORDER RECEIPT2 — a receipt that is already recorded on a bill is NAMED when it is read
 * again («Αποδείξεις Πληρωμής»), and no bill is proposed for it.
 *
 * The same receipt file was recorded on two bills with no word: the duplicate test of the
 * confirm looks only at the CHOSEN bill's receipts. Now, when a receipt is READ, its text is
 * compared (spaces folded, as the confirm compares it) with the receipts of every bill of the
 * organisation, whatever its status; the answer carries `alreadyOn` (building, expense, month,
 * the amount and day recorded there, the most recent if several), and nothing is proposed.
 * A receipt held by no bill gets exactly today's answer.
 *
 * Through the REAL Bill and Building models: the database is a stand-in UNDER them (the
 * driver's `find`, each filter applied as mongo applies it, by sift — the matcher mongoose
 * itself ships), so the organisation filter and the status filter of the queries are the
 * real ones. The PDF reader hands back an invented text. Synthetic organisations, buildings,
 * codes and amounts only.
 */
import { jest } from '@jest/globals';

const ORG = '64b0000000000000000a5201';
const OTHER_ORG = '64b0000000000000000a5202';
// The rows each collection holds, and every query the read sent.
const db = { bills: [], buildings: [], queries: [] };
let ObjectId;
let parsePaymentReceipts;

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

beforeAll(async () => {
  const sift = (await import('sift')).default;
  const real = await import('@microrealestate/common');
  ObjectId = (await import('mongoose')).default.Types.ObjectId;
  const under = (model, rows) => {
    model.collection.find = (filter, options, cb) => {
      db.queries.push({ collection: model.modelName, filter });
      // a copy, as the driver hands one (its ObjectIds kept)
      const found = db[rows]
        .filter(sift(filter))
        .map((d) => ({ ...d, receipts: d.receipts?.map((x) => ({ ...x })) }));
      cb(null, { toArray: (done) => done(null, found) });
    };
  };
  under(real.Collections.Bill, 'bills');
  under(real.Collections.Building, 'buildings');
  ({ parsePaymentReceipts } = await import('../managers/billmanager.js'));
});

// Invented, checksum-valid.
const RF_1 = 'RF8799900000000000000411';
const RF_2 = 'RF6099900000000000000412';
const B_ALFA = '64b0000000000000000b5201';
const B_BETA = '64b0000000000000000b5202';
const B_FOREIGN = '64b0000000000000000b5203';

let seq = 0;
function bill(o) {
  seq += 1;
  return {
    _id: new ObjectId(`64b0000000000000000c${String(seq).padStart(4, '0')}`),
    realmId: ORG,
    buildingId: B_ALFA,
    expenseId: 'e1',
    provider: 'deh',
    billingId: '999000071',
    status: 'pending',
    totalAmount: 100,
    receipts: [],
    term: 2026110100,
    periodStart: new Date('2026-10-01'),
    periodEnd: new Date('2026-10-31'),
    issueDate: new Date('2026-11-05'),
    ocrText: 'ΔΕΗ ΛΟΓΑΡΙΑΣΜΟΣ ΡΕΥΜΑΤΟΣ ΔΟΚΙΜΗ ΚΑΠΠΑ',
    ...o
  };
}

/** A receipt text: a bank's labels, the given values, one value per line. */
const receiptText = ({ amount, date = '10/12/2026', rf, extra = '' }) =>
  [
    'ΤΡΑΠΕΖΑ ΔΟΚΙΜΗ',
    'ΑΠΟΔΕΙΞΗ ΠΛΗΡΩΜΗΣ ΔΕΗ',
    `Ημερομηνία Συναλλαγής: ${date}`,
    `Ποσό: ${amount} EUR`,
    rf ? `Κωδικός Πληρωμής: ${rf}` : '',
    extra
  ]
    .filter(Boolean)
    .join('\n');
// The text as the confirm stored it before the reader kept a PDF's lines: one line.
const asStoredOnOneLine = (text) => text.replace(/\n/g, '  ');
const stored = (text, o = {}) => ({
  amount: 50,
  date: new Date('2026-12-10'),
  ocrText: asStoredOnOneLine(text),
  matchedOn: [],
  createdDate: new Date('2026-12-10T09:00:00Z'),
  ...o
});

async function read(texts) {
  let body;
  await parsePaymentReceipts(
    {
      realm: { _id: ORG },
      files: texts.map((t, i) => ({
        originalname: `receipt-${i}.pdf`,
        buffer: Buffer.from(`%PDF${t}`)
      }))
    },
    { json: (x) => (body = x) }
  );
  return body;
}
const readOne = async (text) => (await read([text]))[0];

const THE_RECEIPT = receiptText({ amount: '60,00', rf: RF_1 });

beforeEach(() => {
  db.queries = [];
  db.buildings = [
    {
      _id: new ObjectId(B_ALFA),
      realmId: ORG,
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ 1',
      expenses: [
        { _id: 'e1', name: 'ΔΟΚΙΜΗ Ρεύμα κοινόχρηστων' },
        { _id: 'e2', name: 'ΔΟΚΙΜΗ Ρεύμα αποθήκης' }
      ],
      repairs: [],
      contractors: []
    },
    {
      _id: new ObjectId(B_BETA),
      realmId: ORG,
      name: 'ΔΟΚΙΜΗ ΒΗΤΑ 2',
      expenses: [{ _id: 'e3', name: 'ΔΟΚΙΜΗ Νερό' }],
      repairs: [],
      contractors: []
    },
    {
      _id: new ObjectId(B_FOREIGN),
      realmId: OTHER_ORG,
      name: 'ΔΟΚΙΜΗ ΞΕΝΟ 3',
      expenses: [{ _id: 'e9', name: 'ΔΟΚΙΜΗ Ξένο ρεύμα' }],
      repairs: [],
      contractors: []
    }
  ];
  // The open bill this receipt pays: its code, its amount — proposed today.
  db.bills = [
    bill({ rfCode: RF_1, totalAmount: 60, term: 2026120100, expenseId: 'e2' })
  ];
});

const openBill = () => db.bills[0];

describe('R1/R2: a receipt held by a bill of the organisation is named, nothing proposed', () => {
  it('today: the open bill of its code and amount is proposed, no `alreadyOn`', async () => {
    const r = await readOne(THE_RECEIPT);
    expect(r.success).toBe(true);
    expect(r.candidates.filter((c) => c.proposed).map((c) => c.billId)).toEqual(
      [String(openBill()._id)]
    );
    expect(r).not.toHaveProperty('alreadyOn');
  });

  it('a PAID bill holds it (paid bills are not candidates): named, nothing proposed', async () => {
    const paid = bill({
      status: 'paid',
      totalAmount: 50,
      term: 2026110100,
      receipts: [stored(THE_RECEIPT, { amount: 50 })]
    });
    db.bills.push(paid);
    const r = await readOne(THE_RECEIPT);
    expect(r.candidates.map((c) => c.billId)).not.toContain(String(paid._id));
    expect(r.alreadyOn).toEqual({
      billId: String(paid._id),
      buildingName: 'ΔΟΚΙΜΗ ΑΛΦΑ 1',
      expenseName: 'ΔΟΚΙΜΗ Ρεύμα κοινόχρηστων',
      term: 2026110100,
      amount: 50,
      date: new Date('2026-12-10')
    });
    expect(r.candidates.some((c) => c.proposed)).toBe(false);
    // the open bill is still listed: the landlord may pick it
    expect(r.candidates.map((c) => c.billId)).toContain(String(openBill()._id));
  });

  it('a PART-PAID bill holds it: named (it is a candidate too, not proposed)', async () => {
    const part = bill({
      status: 'partial',
      totalAmount: 200,
      rfCode: RF_2,
      receipts: [stored(THE_RECEIPT, { amount: 60 })]
    });
    db.bills.push(part);
    const r = await readOne(THE_RECEIPT);
    expect(r.alreadyOn).toMatchObject({ billId: String(part._id), amount: 60 });
    expect(r.candidates.some((c) => c.proposed)).toBe(false);
  });

  it('a bill of ANOTHER BUILDING holds it: that building and its expense are named', async () => {
    const other = bill({
      status: 'paid',
      buildingId: B_BETA,
      expenseId: 'e3',
      term: 2026100100,
      receipts: [stored(THE_RECEIPT)]
    });
    db.bills.push(other);
    const r = await readOne(THE_RECEIPT);
    expect(r.alreadyOn).toMatchObject({
      billId: String(other._id),
      buildingName: 'ΔΟΚΙΜΗ ΒΗΤΑ 2',
      expenseName: 'ΔΟΚΙΜΗ Νερό',
      term: 2026100100
    });
  });

  it('recorded for ANOTHER AMOUNT (200 of 275,87): the same receipt, named with the amount recorded there', async () => {
    const eydap = bill({
      status: 'partial',
      totalAmount: 275.87,
      receipts: [stored(THE_RECEIPT, { amount: 200 })]
    });
    db.bills.push(eydap);
    const r = await readOne(THE_RECEIPT);
    expect(r.alreadyOn).toMatchObject({
      billId: String(eydap._id),
      amount: 200
    });
    expect(r.candidates.some((c) => c.proposed)).toBe(false);
  });

  it('TWO holders: the most recent recording is named', async () => {
    const older = bill({
      status: 'paid',
      term: 2026100100,
      receipts: [
        stored(THE_RECEIPT, {
          amount: 30,
          createdDate: new Date('2026-12-11T09:00:00Z')
        })
      ]
    });
    const newer = bill({
      status: 'paid',
      buildingId: B_BETA,
      expenseId: 'e3',
      term: 2026110100,
      receipts: [
        stored(THE_RECEIPT, {
          amount: 40,
          date: new Date('2026-12-12'),
          createdDate: new Date('2026-12-20T09:00:00Z')
        })
      ]
    });
    // the newer one first in the collection, then the other way round: order does not decide
    for (const order of [
      [newer, older],
      [older, newer]
    ]) {
      db.bills = [openBill(), ...order];
      const r = await readOne(THE_RECEIPT);
      expect(r.alreadyOn).toMatchObject({
        billId: String(newer._id),
        amount: 40,
        date: new Date('2026-12-12')
      });
    }
  });
});

describe('must-hold 3: NOT named', () => {
  it('a DIFFERENT receipt of the same amount and day', async () => {
    db.bills.push(
      bill({
        status: 'paid',
        receipts: [
          stored(receiptText({ amount: '60,00', rf: RF_2 }), { amount: 60 })
        ]
      })
    );
    const r = await readOne(THE_RECEIPT);
    expect(r).not.toHaveProperty('alreadyOn');
    expect(r.candidates.filter((c) => c.proposed)).toHaveLength(1);
  });

  it('the same receipt on a bill of ANOTHER ORGANISATION', async () => {
    db.bills.push(
      bill({
        realmId: OTHER_ORG,
        buildingId: B_FOREIGN,
        expenseId: 'e9',
        status: 'paid',
        receipts: [stored(THE_RECEIPT)]
      })
    );
    const r = await readOne(THE_RECEIPT);
    expect(r).not.toHaveProperty('alreadyOn');
    expect(r.candidates.filter((c) => c.proposed)).toHaveLength(1);
  });

  it('a stored receipt with NO TEXT (of the same amount and day)', async () => {
    db.bills.push(
      bill({
        status: 'paid',
        receipts: [
          { amount: 60, date: new Date('2026-12-10'), matchedOn: [] },
          stored('', { amount: 60, ocrText: '' }),
          stored('', { amount: 60, ocrText: '   ' })
        ]
      })
    );
    const r = await readOne(THE_RECEIPT);
    expect(r).not.toHaveProperty('alreadyOn');
  });

  it('a text that differs by ONE character', async () => {
    db.bills.push(
      bill({
        status: 'paid',
        receipts: [stored(THE_RECEIPT.replace('ΔΟΚΙΜΗ', 'ΔΟΚΙΜΑ'))]
      })
    );
    const r = await readOne(THE_RECEIPT);
    expect(r).not.toHaveProperty('alreadyOn');
  });
});

describe('must-hold 4: a receipt that is nowhere gets exactly today’s answer', () => {
  it('the answer is the same with no receipt stored anywhere and with others’ receipts stored', async () => {
    const before = await read([THE_RECEIPT]);
    db.bills.push(
      bill({
        realmId: OTHER_ORG,
        buildingId: B_FOREIGN,
        status: 'paid',
        receipts: [stored(THE_RECEIPT)]
      }),
      bill({
        status: 'paid',
        receipts: [stored(receiptText({ amount: '60,00', rf: RF_2 }))]
      })
    );
    const after = await read([THE_RECEIPT]);
    expect(after).toEqual(before);
    expect(Object.keys(after[0]).sort()).toEqual(
      ['candidates', 'filename', 'ocrText', 'recognized', 'success'].sort()
    );
  });
});

describe('must-hold 5: one query more, not one per file', () => {
  it('ten receipts read: the bills are asked twice (the candidates, the receipts), never per file', async () => {
    for (let i = 0; i < 20; i++) {
      db.bills.push(
        bill({
          status: 'paid',
          receipts: [stored(receiptText({ amount: `${i + 1},00` }))]
        })
      );
    }
    const texts = Array.from({ length: 10 }, (_, i) =>
      receiptText({ amount: `${i + 1},00` })
    );
    const answers = await read(texts);
    expect(answers.every((a) => a.alreadyOn)).toBe(true);
    const billQueries = db.queries.filter((q) => q.collection === 'Bill');
    expect(billQueries).toHaveLength(2);
    // both stay inside the organisation
    expect(billQueries.every((q) => q.filter.realmId === ORG)).toBe(true);
  });
});
