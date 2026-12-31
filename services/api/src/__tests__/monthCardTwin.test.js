/* eslint-env node, jest */
/**
 * L1B-CARD (order 4b) — the month card «Αναλυτική Κατάσταση μήνα …» reads a month holding a
 * credit line (a negative building line: the month's bill fell after it had closed) as the
 * year's bars read it: through the month's TWIN (incomeparts.ts `_twinOf`, order 2). The
 * dashboard's `_computeRevenues` takes the card's `buildingCharges`, `buildingChargesByType`,
 * `paidByBucket` and `buildingChargesLines` from the twin's row; `paid`, `due` and `notPaid`
 * stay the money recorded on the stored row (refundInIncomeFigures.test.js pins them). The
 * landlord's decision (31/12/2026): «count it as rent received (300,00 / 30,00)».
 * References: literals for the named cases of the preparation (PREP-READERS §2.2), and the main
 * branch's dashboardmanager.ts (fixtures/dashboardmanager.29a4faff.ts) for the no-op: a month
 * without a negative expense line is its own twin, so `/dashboard` answers byte for byte as
 * before. Synthetic data only.
 */
import { at, db, M, res, setup } from './fixtures/refundIncomeHarness.js';

const REALM = {
  _id: 'aaaaaaaaaaaaaaaaaaaa0001',
  locale: 'el',
  currency: 'EUR'
};
const NOV = 2026110100;
const DEC = 2026120100;
let MAIN;
beforeAll(async () => {
  await setup();
  MAIN = await import('./fixtures/dashboardmanager.29a4faff.ts');
});

const ids = { propertyId: 'p1', expenseId: 'e1' };
const exp = (amount, more = {}) => ({
  description: 'ΔΟΚΙΜΗ Ρεύμα',
  amount,
  buildingName: 'ΟΔΟΣ ΑΛΦΑ 1',
  type: 'electricity_common',
  ...ids,
  fromRow: true,
  ...more
});
const water = (amount, more = {}) =>
  exp(amount, {
    description: 'ΔΟΚΙΜΗ Νερό',
    type: 'water_common',
    expenseId: 'e2',
    ...more
  });
const credit = (amount, more = {}) => exp(amount, { forTerm: NOV, ...more });
const repair = (amount) => ({
  description: 'ΔΟΚΙΜΗ ΕΠΙΣΚΕΥΗ',
  amount,
  buildingName: 'ΟΔΟΣ ΑΛΦΑ 1',
  type: 'repair'
});
// a month's row as the engine stores it: rent 300, its building lines, its payments
const row = (term, lines, payments = []) => {
  const own = 300 + lines.reduce((s, l) => s + l.amount, 0);
  return {
    term,
    preTaxAmounts: [{ amount: 300 }],
    charges: [],
    buildingCharges: lines,
    vats: [],
    debts: [],
    payments: payments.map(([amount, allocation]) => ({
      amount,
      date: '15/12/2026',
      type: 'cash',
      ...(allocation ? { allocation } : {})
    })),
    total: {
      preTaxAmount: 300,
      grandTotal: own,
      balance: 0,
      payment: payments.reduce((s, [a]) => s + a, 0),
      vat: 0
    }
  };
};
const tenant = (name, decLines, payments) => ({
  _id: '507f1f77bcf86cd799439011',
  realmId: REALM._id,
  name,
  beginDate: new Date('2026-11-01T00:00:00Z'),
  endDate: new Date('2027-10-31T23:59:59Z'),
  properties: [
    {
      propertyId: 'p1',
      property: { _id: 'p1', name: 'ΔΟΚΙΜΗ Δ1', type: 'apartment' },
      rent: 300,
      expenses: []
    }
  ],
  // November closed and paid; December holds the credit
  rents: [row(NOV, [exp(20)], [[320]]), row(DEC, decLines, payments)]
});
const alloc = (rent, building) => [
  { category: 'rent', lineKey: 'preTax:0', amount: rent },
  ...(building
    ? [{ category: 'buildingCharge', lineKey: 'building:0', amount: building }]
    : [])
];
const CASES = {
  A: () => tenant('ΔΟΚΙΜΗ A', [exp(20), credit(-16)]),
  B: () => tenant('ΔΟΚΙΜΗ B', [exp(20), credit(-50)]),
  C: () => tenant('ΔΟΚΙΜΗ C', [credit(-40)]),
  D: () =>
    tenant('ΔΟΚΙΜΗ D', [
      exp(20),
      repair(30),
      water(25),
      credit(-16),
      water(-10, { forTerm: NOV })
    ]),
  H: () => tenant('ΔΟΚΙΜΗ H', [exp(20), credit(-20)]),
  K: () => tenant('ΔΟΚΙΜΗ K', [exp(20), credit(-16)], [[304, alloc(300, 4)]]),
  E4: () => tenant('ΔΟΚΙΜΗ E4', [exp(20), credit(-16)], [[312, alloc(300, 12)]])
};

async function dashboardOf(tenants, dashboard = M.dashboard) {
  at('2026-12-15T10:00:00Z');
  db.tenants = tenants;
  db.buildings = [];
  const r = res();
  await dashboard.all({ realm: REALM, headers: {}, query: {} }, r);
  return r.json.mock.calls[0][0];
}
// what the month card reads of December, for its one tenant
async function card(name) {
  const dec = (await dashboardOf([CASES[name]()])).revenues.find(
    (m) => m.month === '122026'
  );
  const t = dec.tenants[0];
  return {
    paid: dec.paid,
    handedBack: dec.handedBack ?? null,
    byType: dec.buildingChargesByType,
    tenant: {
      paid: t.paid,
      due: t.due,
      buildingCharges: t.buildingCharges,
      paidByBucket: t.paidByBucket,
      lines: t.buildingChargesLines.map((l) => [l.type, l.amount])
    }
  };
}

describe('the named cases: December as the month card reads it (literals)', () => {
  const lines = (...l) => l;
  it.each([
    [
      'A (−16 beside 20)',
      'A',
      {
        paid: 0,
        handedBack: null,
        byType: { electricity_common: 4 },
        tenant: {
          paid: 0,
          due: 304,
          buildingCharges: 4,
          paidByBucket: {},
          lines: lines(['electricity_common', 4], ['electricity_common', 0])
        }
      }
    ],
    // the landlord's case: 30 of the refund pays rent — «Οφειλές 300,00 · Εισπράξεις 30,00»
    [
      'B (−50 beside 20: an excess of 30)',
      'B',
      {
        paid: 0,
        handedBack: 30,
        byType: { electricity_common: 0 },
        tenant: {
          paid: 0,
          due: 270,
          buildingCharges: 0,
          paidByBucket: { rent: 30 },
          lines: lines(['electricity_common', 0], ['electricity_common', 0])
        }
      }
    ],
    [
      'C (−40 alone)',
      'C',
      {
        paid: 0,
        handedBack: 40,
        byType: { electricity_common: 0 },
        tenant: {
          paid: 0,
          due: 260,
          buildingCharges: 0,
          paidByBucket: { rent: 40 },
          lines: lines(['electricity_common', 0])
        }
      }
    ],
    // each credit comes off its own expense's line first, as the twin takes them (L1B-OWNEXP;
    // in stored order before it: Ρεύμα 0, Νερό 19): Ρεύμα 20 → 4, Νερό 25 → 15; the repair is
    // never netted
    [
      'D (two credits, a repair between)',
      'D',
      {
        paid: 0,
        handedBack: null,
        byType: { electricity_common: 4, repair: 30, water_common: 15 },
        tenant: {
          paid: 0,
          due: 349,
          buildingCharges: 49,
          paidByBucket: {},
          lines: lines(
            ['electricity_common', 4],
            ['repair', 30],
            ['water_common', 15],
            ['electricity_common', 0],
            ['water_common', 0]
          )
        }
      }
    ],
    [
      'H (the whole share back: −20 beside 20)',
      'H',
      {
        paid: 0,
        handedBack: null,
        byType: { electricity_common: 0 },
        tenant: {
          paid: 0,
          due: 300,
          buildingCharges: 0,
          paidByBucket: {},
          lines: lines(['electricity_common', 0], ['electricity_common', 0])
        }
      }
    ],
    [
      'K (paid 304: rent 300, Ρεύμα 4)',
      'K',
      {
        paid: 304,
        handedBack: null,
        byType: { electricity_common: 4 },
        tenant: {
          paid: 304,
          due: 304,
          buildingCharges: 4,
          paidByBucket: { rent: 300, 'building:electricity_common': 4 },
          lines: lines(['electricity_common', 4], ['electricity_common', 0])
        }
      }
    ],
    [
      'E4 (paid 312 before the credit: Ρεύμα 12)',
      'E4',
      {
        paid: 312,
        handedBack: null,
        byType: { electricity_common: 4 },
        tenant: {
          paid: 312,
          due: 304,
          buildingCharges: 4,
          paidByBucket: { rent: 300, 'building:electricity_common': 12 },
          lines: lines(['electricity_common', 4], ['electricity_common', 0])
        }
      }
    ]
  ])('%s', async (_name, key, want) => {
    expect(await card(key)).toEqual(want);
  });
});

// ── the no-op ─────────────────────────────────────────────────────────────────────────────
function rng(seed) {
  let s = seed >>> 0 || 1;
  const next = () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
  return {
    int: (a, b) => a + Math.floor(next() * (b - a + 1)),
    chance: (p) => next() < p
  };
}
// a ledger of one tenant over 1 to 12 months of 2026, without a negative expense line: building
// lines (and repairs), payments with and without allocations, a month left unpaid
function ledger(seed) {
  const r = rng(seed);
  const months = r.int(1, 12);
  const rents = [];
  for (let m = 13 - months; m <= 12; m++) {
    const term = Number(`2026${String(m).padStart(2, '0')}0100`);
    const lines = [];
    for (let k = 0; k < r.int(0, 3); k++)
      lines.push(
        r.chance(0.2)
          ? repair(r.int(1, 5000) / 100)
          : r.chance(0.5)
            ? exp(r.int(0, 5000) / 100)
            : water(r.int(1, 5000) / 100)
      );
    const bill = 300 + lines.reduce((s, l) => s + l.amount, 0);
    const pays = [];
    if (r.chance(0.7)) {
      const amount = r.chance(0.6) ? bill : r.int(1, Math.round(bill));
      pays.push([
        amount,
        r.chance(0.7)
          ? alloc(
              Math.min(300, amount),
              lines.length && amount > 300
                ? Math.min(lines[0].amount, amount - 300)
                : 0
            )
          : null
      ]);
    }
    rents.push(row(term, lines, pays));
  }
  return [{ ...tenant(`ΔΟΚΙΜΗ ${seed}`, []), rents }];
}

describe('the no-op: a month without a negative expense line is its own twin', () => {
  it('5.000 generated ledgers: /dashboard byte for byte as the main branch’s', async () => {
    for (let seed = 1; seed <= 5000; seed++) {
      const tenants = ledger(seed);
      const got = JSON.stringify(await dashboardOf(structuredClone(tenants)));
      const want = JSON.stringify(
        await dashboardOf(structuredClone(tenants), MAIN)
      );
      if (got !== want) throw new Error(`seed ${seed}`);
    }
  }, 240000);
  it('the named cases without their credit line: as the main branch', async () => {
    for (const key of Object.keys(CASES)) {
      const t = CASES[key]();
      t.rents[1].buildingCharges = t.rents[1].buildingCharges.filter(
        (l) => l.amount >= 0
      );
      const got = JSON.stringify(await dashboardOf([structuredClone(t)]));
      expect(got).toBe(
        JSON.stringify(await dashboardOf([structuredClone(t)], MAIN))
      );
    }
  });
});
