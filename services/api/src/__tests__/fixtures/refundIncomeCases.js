/* eslint-env node, jest */
// L1B-INCOME: the cases of step 0 (the preparation's table), each a short history through the real
// engine (Contract.create / update with the building's unit rows: a row below 0 is how today's engine
// writes a credit line), the real save path (rentmanager.updateByTerm) and a building recompute.
// Rent 300 from 01/10/2026, clock 15/12/2026 unless a case says otherwise. Synthetic names and figures.
import { copy, db, M } from './refundIncomeHarness.js';

const termOf = (y, m) => y * 1000000 + m * 10000 + 100;
export const DEC = termOf(2026, 12);
const JAN = termOf(2027, 1);
const NOV = termOf(2026, 11);
const TID = '507f1f77bcf86cd799439011';
const BEGIN = new Date('2026-10-01T00:00:00Z');
const END = new Date('2027-09-30T23:59:59Z');

const expense = (id, name, type) => ({
  _id: id,
  name,
  type,
  amount: 0,
  allocationMethod: 'general_thousandths',
  isRecurring: true,
  startTerm: 2020010100,
  customAllocations: []
});
let rowSeq = 0;
// [amount, expenseId|'rep', term]
const row = (amount, kind = 'power', term = DEC) => {
  rowSeq += 1;
  const isRepair = kind === 'rep';
  return {
    _id: `row-${rowSeq}`,
    term,
    amount,
    inputAmount: amount,
    description: isRepair
      ? 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ'
      : kind === 'water'
        ? 'Κοινόχρηστο Νερό'
        : 'Κοινόχρηστο Ρεύμα',
    expenseId: isRepair ? null : kind,
    repairId: isRepair ? 'rep1' : null,
    carry: true
  };
};
const building = (rows) => ({
  _id: 'cccccccccccccccccccc0001',
  realmId: 'aaaaaaaaaaaaaaaaaaaa0001',
  name: 'ΟΔΟΣ ΑΛΦΑ 1',
  units: [
    {
      _id: 'u1',
      propertyId: 'prop1',
      isManaged: true,
      surface: 80,
      generalThousandths: 1000,
      heatingThousandths: 0,
      elevatorThousandths: 0,
      owners: [{ name: 'ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ', percentage: 100 }],
      monthlyCharges: rows
    }
  ],
  expenses: [
    expense('power', 'Κοινόχρηστο Ρεύμα', 'electricity_common'),
    expense('water', 'Κοινόχρηστο Νερό', 'water_common')
  ],
  repairs: [
    {
      _id: 'rep1',
      title: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ',
      amount: 30,
      tenantSharePercentage: 100,
      allocationMethod: 'general_thousandths'
    }
  ],
  contractors: []
});
const properties = () => [
  {
    propertyId: 'prop1',
    rent: 300,
    expenses: [],
    entryDate: BEGIN,
    exitDate: END,
    property: {
      _id: 'prop1',
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ Δ1',
      price: 300,
      type: 'apartment'
    }
  }
];
let opts = {};
function fresh(rows, { vatRate, discount = 0, autoPayThrough = DEC } = {}) {
  opts = { vatRate, discount };
  db.buildings = [building(rows)];
  let contract = M.Contract.create({
    begin: BEGIN,
    end: END,
    frequency: 'months',
    properties: properties(),
    buildings: [building([])],
    vatRate,
    discount,
    autoPayThroughTerm: autoPayThrough
  });
  delete contract.autoPayThroughTerm;
  contract = M.Contract.update(contract, {
    properties: properties(),
    buildings: [building(rows)]
  });
  db.tenants = [
    {
      _id: TID,
      __v: 3,
      realmId: 'aaaaaaaaaaaaaaaaaaaa0001',
      name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
      frequency: 'months',
      beginDate: BEGIN,
      endDate: END,
      discount,
      vatRatio: vatRate,
      isVat: !!vatRate,
      properties: properties(),
      rents: contract.rents,
      contacts: [{ email: 'alfa@example.com' }]
    }
  ];
}
// a building save: the tenant recomputed with the building's new rows, on what is stored
function rebuild(rows) {
  db.buildings = [building(rows)];
  const t = db.tenants[0];
  const contract = M.Contract.update(
    {
      begin: BEGIN,
      end: END,
      frequency: 'months',
      properties: properties(),
      buildings: [building(rows)],
      vatRate: opts.vatRate,
      discount: opts.discount,
      rents: copy(t.rents)
    },
    { properties: properties(), buildings: [building(rows)] }
  );
  t.rents = contract.rents;
}
const dateOf = (term) =>
  `15/${String(Math.floor(term / 10000) % 100).padStart(2, '0')}/${Math.floor(term / 1000000)}`;
const cash = (amount, term = DEC, extra = {}) => ({
  amount,
  date: dateOf(term),
  type: 'cash',
  reference: '',
  ...extra
});
const stored = (term = DEC) =>
  copy(db.tenants[0].rents.find((r) => r.term === term).payments || []);
async function save(payments, term = DEC) {
  const r = { json: () => {}, status: () => r, send: () => r };
  await M.R.updateByTerm(
    {
      realm: { _id: 'aaaaaaaaaaaaaaaaaaaa0001', locale: 'el', currency: 'EUR' },
      headers: {},
      params: { id: TID, term: String(term) },
      body: { _id: TID, payments }
    },
    r
  );
}
export const month = (term) => db.tenants[0].rents.find((r) => r.term === term);

// The cases. Each returns { term, now } read after its events.
export const CASES = {
  'A0 −16 beside 20, nothing paid': async () => {
    fresh([row(20), row(-16)]);
  },
  'A1 −16 beside 20, 304 paid': async () => {
    fresh([row(20), row(-16)]);
    await save([cash(304)]);
  },
  'B0 −50 beside 20 + 300, nothing paid': async () => {
    fresh([row(20), row(-50)]);
  },
  'B1 −50 beside 20 + 300, 270 paid': async () => {
    fresh([row(20), row(-50)]);
    await save([cash(270)]);
  },
  'C1 −40 and no expense line, 260 paid': async () => {
    fresh([row(-40)]);
    await save([cash(260)]);
  },
  'D1 two credits, two expense lines, a repair between, all paid': async () => {
    fresh([
      row(20),
      row(30, 'rep'),
      row(15, 'water'),
      row(-10),
      row(-30, 'water')
    ]);
    await save([cash(Number(month(DEC).total.grandTotal))]);
  },
  'E1 contract VAT 24 %, −16 beside 20, all paid': async () => {
    fresh([row(20), row(-16)], { vatRate: 0.24 });
    await save([cash(Number(month(DEC).total.grandTotal))]);
  },
  'E2 contract VAT 24 %, −50 beside 20, all paid': async () => {
    fresh([row(20), row(-50)], { vatRate: 0.24 });
    await save([cash(Number(month(DEC).total.grandTotal))]);
  },
  'E3 contract VAT, extra charge 10 (+VAT) on the payment, −50 beside 20, all paid':
    async () => {
      fresh([row(20), row(-50)], { vatRate: 0.24 });
      await save([cash(1, DEC, { extracharge: 10 })]);
      await save([...stored(), cash(Number(month(DEC).total.grandTotal) - 1)]);
    },
  'F1 discount 20, −16 beside 20, all paid': async () => {
    fresh([row(20), row(-16)], { discount: 20 });
    await save([cash(Number(month(DEC).total.grandTotal))]);
  },
  'F2 discount 20, −50 beside 20, all paid': async () => {
    fresh([row(20), row(-50)], { discount: 20 });
    await save([cash(Number(month(DEC).total.grandTotal))]);
  },
  'G1 settlement discount 10, −50 beside 20, the rest paid': async () => {
    fresh([row(20), row(-50)]);
    await save([cash(100, DEC, { promo: 10 })]);
    await save([...stored(), cash(Number(month(DEC).total.grandTotal) - 100)]);
  },
  'H1 carried credit 50 (Nov paid 350), −16 beside 20, the rest paid':
    async () => {
      fresh([row(20), row(-16)], { autoPayThrough: NOV });
      await save([cash(350, NOV)], NOV);
      await save([cash(Number(month(DEC).total.grandTotal))]);
    },
  'H2 carried credit 50, −50 beside 20, the rest paid': async () => {
    fresh([row(20), row(-50)], { autoPayThrough: NOV });
    await save([cash(350, NOV)], NOV);
    await save([cash(Number(month(DEC).total.grandTotal))]);
  },
  'I1 carried debt 300 (Nov unpaid), −16 beside 20, nothing paid': async () => {
    fresh([row(20), row(-16)], { autoPayThrough: NOV });
  },
  'I2 carried debt 300, −50 beside 20, all paid in Dec': async () => {
    fresh([row(20), row(-50)], { autoPayThrough: NOV });
    await save([cash(Number(month(DEC).total.grandTotal))]);
  },
  'J1 100 paid, THEN −16 arrives, then the rest': async () => {
    fresh([row(20)]);
    await save([cash(100)]);
    rebuild([row(20), row(-16)]);
    await save([...stored(), cash(Number(month(DEC).total.grandTotal) - 100)]);
  },
  'J2 312 paid, THEN −16 arrives': async () => {
    fresh([row(20)]);
    await save([cash(312)]);
    rebuild([row(20), row(-16)]);
  },
  'J3 100 paid, THEN −50 arrives, then the rest': async () => {
    fresh([row(20)]);
    await save([cash(100)]);
    rebuild([row(20), row(-50)]);
    await save([...stored(), cash(Number(month(DEC).total.grandTotal) - 100)]);
  },
  'J4 312 paid, THEN −50 arrives': async () => {
    fresh([row(20)]);
    await save([cash(312)]);
    rebuild([row(20), row(-50)]);
  },
  'K1 −16 first, then 100, then the rest': async () => {
    fresh([row(20), row(-16)]);
    await save([cash(100)]);
    await save([...stored(), cash(Number(month(DEC).total.grandTotal) - 100)]);
  },
  'K3 −50 first, then 100, then the rest': async () => {
    fresh([row(20), row(-50)]);
    await save([cash(100)]);
    await save([...stored(), cash(Number(month(DEC).total.grandTotal) - 100)]);
  },
  'K4 −50 first, then 312 (an overpayment of 42)': async () => {
    fresh([row(20), row(-50)]);
    await save([cash(312)]);
  },
  'L1 Dec paid 320 in full BEFORE; −50 lands on Jan (read 15/01/2027)':
    async () => {
      fresh([row(20), row(20, 'power', JAN), row(-50, 'power', JAN)]);
      await save([cash(320)]);
      return { term: JAN, now: '2027-01-15T10:00:00Z' };
    },
  'N1 −50 on Dec, paid 270, read after Dec closed (15/01/2027, year 2026)':
    async () => {
      fresh([row(20), row(-50)]);
      await save([cash(270)]);
      return { term: DEC, now: '2027-01-15T10:00:00Z' };
    },
  'O1 −50, 270 paid then taken back': async () => {
    fresh([row(20), row(-50)]);
    await save([cash(270)]);
    await save([]);
  },
  'P1 exact cover: −300 and no expense line, rent 300, nothing paid':
    async () => {
      fresh([row(-300)]);
    },
  'P2 beyond the bill: −400 and no expense line, rent 300, nothing paid':
    async () => {
      fresh([row(-400)]);
    },
  'P3 VAT paid by the credit: contract VAT 24 %, −360, nothing paid':
    async () => {
      fresh([row(-360)], { vatRate: 0.24 });
    },
  'P4 the discount cut beside an absorbed credit: 80 − 20, discount 330, nothing paid':
    async () => {
      fresh([row(80), row(-20)], { discount: 330 });
    },
  'P5 an excess on a month carrying an older debt: Nov unpaid, −50 beside 20, 100 paid':
    async () => {
      fresh([row(20), row(-50)], { autoPayThrough: NOV });
      await save([cash(100)]);
    },
  // R20: a row the main branch cannot read as a bill (here, no grandTotal) is its own twin
  'Q1 a damaged ledger: Dec 300 unpaid; Jan carries it, holds −40 and no grandTotal':
    async () => {
      fresh([], { autoPayThrough: DEC });
      const jan = month(JAN);
      jan.buildingCharges = [
        ...(jan.buildingCharges || []),
        {
          description: 'Κοινόχρηστο Ρεύμα',
          type: 'electricity_common',
          amount: -40
        }
      ];
      delete jan.total.grandTotal;
      return { term: JAN, now: '2027-01-15T10:00:00Z' };
    },
  // R23: a term stored as padded text, which the main branch's `figure` reads as January 2027: the
  // twin's payment of the excess is dated 01/01/2027
  'Q2 a term stored as padded text: Jan, rent 300, −40 and no expense line, nothing paid':
    async () => {
      fresh([], { autoPayThrough: JAN });
      const jan = month(JAN);
      jan.buildingCharges = [
        ...(jan.buildingCharges || []),
        {
          description: 'Κοινόχρηστο Ρεύμα',
          type: 'electricity_common',
          amount: -40
        }
      ];
      jan.total.grandTotal = Number(jan.total.grandTotal) - 40;
      jan.term = ' 2027010100 ';
      return { term: ' 2027010100 ', now: '2027-01-15T10:00:00Z' };
    },
  'Z1 control: no credit, expense 20, 320 paid': async () => {
    fresh([row(20)]);
    await save([cash(320)]);
  },
  'Z2 control: expense LOWERED 20 → 4 after 100 paid, then the rest':
    async () => {
      fresh([row(20)]);
      await save([cash(100)]);
      rebuild([row(4)]);
      await save([
        ...stored(),
        cash(Number(month(DEC).total.grandTotal) - 100)
      ]);
    },
  'Z3 control: expense lowered 20 → 4 after 312 paid': async () => {
    fresh([row(20)]);
    await save([cash(312)]);
    rebuild([row(4)]);
  }
};
