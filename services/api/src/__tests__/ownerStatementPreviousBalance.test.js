/* eslint-env node, jest */
/**
 * F2P — the owner statement's «Προηγούμενο υπόλοιπο» is what the owner really owes from before.
 *
 * Every month of the statement is a page that ends with five lines: «Σύνολο» (the month's
 * charges), «Προηγούμενο υπόλοιπο», «Σύνολο πληρωμής», «Καταβληθέν ποσό», «Υπόλοιπο πληρωτέο».
 * The previous balance printed 0,00 on every page. It is now everything the owner still owes for
 * the months BEFORE the page's month — printed or not, of any year, months to come included —
 * netted exactly as the «Ιδιοκτήτες» list nets its «Οφειλές» (netOwnerChargeOutstanding, with the
 * same stale-row guard); «Σύνολο πληρωμής» and «Υπόλοιπο πληρωτέο» carry it.
 *
 * The PDF service has no suite of its own: the real data builder of the statement
 * (pdfgenerator/data/owner_statement) is driven here with the collections replaced, and the list's
 * figure is taken from the real ledger (ownermanager._aggregateOwners) as the oracle.
 */
import { Collections, OwnerStatement, Service } from '@microrealestate/common';
import * as OwnerManager from '../managers/ownermanager.ts';
import * as StatementData from '../../../pdfgenerator/data/owner_statement/index.js';

const REALM_ID = 'aaaaaaaaaaaaaaaaaaaa0001';
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;

// ── the collections ────────────────────────────────────────────────────────────────────
const ORIGINAL = {};
let buildings = [];
let tenants = [];
beforeAll(() => {
  ORIGINAL.realm = Collections.Realm.findById;
  ORIGINAL.building = Collections.Building.find;
  ORIGINAL.tenant = Collections.Tenant.find;
  ORIGINAL.service = Service.getInstance;
  Collections.Realm.findById = () => ({
    lean: async () => ({
      _id: REALM_ID,
      name: 'ΔΟΚΙΜΗ ΟΡΓΑΝΙΣΜΟΣ',
      isCompany: false,
      contacts: [
        { name: 'ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ', phone1: '6900000000', email: '' }
      ],
      addresses: []
    })
  });
  Collections.Building.find = () => ({ lean: async () => buildings });
  Collections.Tenant.find = () => ({ lean: async () => tenants });
  Service.getInstance = () => ({
    envConfig: { getValues: () => ({ TEMPLATES_DIRECTORY: '/tmp/templates' }) }
  });
});
afterAll(() => {
  Collections.Realm.findById = ORIGINAL.realm;
  Collections.Building.find = ORIGINAL.building;
  Collections.Tenant.find = ORIGINAL.tenant;
  Service.getInstance = ORIGINAL.service;
});
beforeEach(() => {
  buildings = [];
  tenants = [];
});

// ── the fixtures ───────────────────────────────────────────────────────────────────────
const OWNER = { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', taxId: '999000011', percentage: 100 };
const KEY = OwnerStatement.ownerKeyOf(OWNER);

let rowSeq = 0;
// a charge of the unit `p1`, unpaid unless `payments` say otherwise
const row = (term, amount, payments = [], extra = {}) => ({
  _id: `ome${String(++rowSeq).padStart(6, '0')}`,
  expenseId: 'e1',
  source: 'owner-fixed',
  propertyId: 'p1',
  term,
  amount,
  payments,
  paid:
    payments.reduce((s, p) => s + (Number(p.amount) || 0), 0) >=
      amount - 0.005 && amount > 0,
  ...extra
});
const cash = (amount, ownerKey = KEY) => ({
  amount,
  date: '2026-12-05',
  type: 'cash',
  ownerKey
});
const building = (rows, { id = 'b1', units, expenses = [] } = {}) => ({
  _id: id,
  realmId: REALM_ID,
  name: 'ΚΤΙΡΙΟ ΑΛΦΑ',
  units: units || [
    {
      _id: 'u1',
      propertyId: 'p1',
      atakNumber: 'AK1',
      floor: 1,
      owners: [OWNER]
    }
  ],
  expenses,
  repairs: [],
  ownerMonthlyExpenses: rows
});

// a building as the database holds it, the way the payment endpoint reads and writes it
function liveBuilding(rows, options) {
  const plain = building(rows, options);
  Object.assign(rows, {
    id: (rowId) => rows.find((r) => String(r._id) === String(rowId)) ?? null
  });
  return {
    ...plain,
    toObject: () => JSON.parse(JSON.stringify(plain)),
    save: async () => {}
  };
}

/** The five lines of every page, in the order of the pages, as the PDF's data carries them. */
async function pagesOf(term, ownerKey = KEY) {
  const data = await StatementData.get({ ownerKey, term, realmId: REALM_ID });
  return data.tenant.rents.map((r) => ({
    term: r.term,
    charges: r.buildingCharges.length,
    ...r.total
  }));
}
const lines = (p) => [
  p.subTotal,
  p.balance,
  p.invoiceGrandTotal,
  p.payment,
  p.newBalance
];

/** «Ιδιοκτήτες» for one owner: the ledger's own netted figures, to the month `upTo` */
const ledgerOf = (ownerKey, upTo, occupied = new Set()) => {
  const owners = OwnerManager._aggregateOwners(
    buildings,
    occupied,
    undefined,
    undefined,
    upTo
  );
  return owners.get(ownerKey);
};

// ── 1. the order's worked example ──────────────────────────────────────────────────────
describe('the worked example', () => {
  // 100 a month; October and November unpaid, 50 paid towards December
  beforeEach(() => {
    buildings = [
      building([
        row(termOf(2026, 9), 100, [cash(100)]),
        row(termOf(2026, 10), 100),
        row(termOf(2026, 11), 100),
        row(termOf(2026, 12), 100, [cash(50)])
      ])
    ];
  });

  it('December: Σύνολο 100 · Προηγούμενο 200 · Σύνολο πληρωμής 300 · Καταβληθέν 50 · Πληρωτέο 250', async () => {
    const pages = await pagesOf('2026');
    const dec = pages.find((p) => p.term === termOf(2026, 12));
    expect(lines(dec)).toEqual([100, 200, 300, 50, 250]);
  });

  it('every page carries what the pages before it left unpaid', async () => {
    const pages = await pagesOf('2026');
    expect(pages.map((p) => [p.term, ...lines(p)])).toEqual([
      [termOf(2026, 9), 100, 0, 100, 100, 0],
      [termOf(2026, 10), 100, 0, 100, 0, 100],
      [termOf(2026, 11), 100, 100, 200, 0, 200],
      [termOf(2026, 12), 100, 200, 300, 50, 250]
    ]);
  });

  it('the last page ends with the figure the list shows for the owner', async () => {
    const pages = await pagesOf('2026');
    const list = ledgerOf(KEY, termOf(2026, 12)).totalOutstanding;
    expect(list).toBe(250);
    expect(pages[pages.length - 1].newBalance).toBe(list);
  });

  it('a page prints a credit when the owner has paid ahead of what he owes (negative payable)', async () => {
    buildings = [
      building([
        row(termOf(2026, 11), 100, [cash(100)]),
        row(termOf(2026, 12), 100, [cash(130)])
      ])
    ];
    const pages = await pagesOf('2026');
    expect(lines(pages[1])).toEqual([100, 0, 100, 130, -30]);
  });
});

describe('an owner who has paid everything', () => {
  it('reads 0,00 as the previous balance on every page', async () => {
    buildings = [
      building([
        row(termOf(2026, 1), 80, [cash(80)]),
        row(termOf(2026, 2), 90, [cash(40), cash(50)]),
        row(termOf(2026, 3), 70, [], { paid: true }) // the tile ticked, no cash
      ])
    ];
    const pages = await pagesOf('2026');
    expect(pages.map((p) => p.balance)).toEqual([0, 0, 0]);
    expect(pages.map((p) => p.newBalance)).toEqual([0, 0, 0]);
  });
});

// ── 2. what is counted, and what is not ───────────────────────────────────────────────
describe('which months are counted', () => {
  it('a statement for one month in the middle of the year counts the months before it, printed or not', async () => {
    buildings = [
      building(
        Array.from({ length: 12 }, (_, i) => row(termOf(2026, i + 1), 100))
      )
    ];
    const pages = await pagesOf(String(termOf(2026, 6)));
    expect(pages).toHaveLength(1);
    expect(lines(pages[0])).toEqual([100, 500, 600, 0, 600]);
  });

  it('a whole year, and two years, carry the balance from page to page and across the turn of the year', async () => {
    buildings = [
      building([
        row(termOf(2026, 11), 100),
        row(termOf(2026, 12), 100, [cash(40)]),
        row(termOf(2027, 1), 100),
        row(termOf(2027, 2), 100)
      ])
    ];
    const year = await pagesOf('2027');
    // 2027 alone starts from what 2026 left: 100 + 60
    expect(year.map((p) => p.balance)).toEqual([160, 260]);
    const two = await pagesOf('2026,2027');
    expect(two.map((p) => p.balance)).toEqual([0, 100, 160, 260]);
    // each page's previous balance is the page before's «Υπόλοιπο πληρωτέο»
    for (let i = 1; i < two.length; i++) {
      expect(two[i].balance).toBe(two[i - 1].newBalance);
    }
  });

  it('the page of a month that has not come counts every month before it, months to come included', async () => {
    buildings = [
      building([
        row(termOf(2026, 12), 100),
        row(termOf(2027, 1), 100),
        row(termOf(2027, 2), 100),
        row(termOf(2027, 3), 100)
      ])
    ];
    const pages = await pagesOf('2027');
    expect(pages.map((p) => p.balance)).toEqual([100, 200, 300]);
    expect(pages.map((p) => p.newBalance)).toEqual([200, 300, 400]);
  });

  it('a month with no charge between two months with charges is simply not a page', async () => {
    buildings = [
      building([row(termOf(2026, 1), 100), row(termOf(2026, 3), 100)])
    ];
    const pages = await pagesOf('2026');
    expect(pages.map((p) => [p.term, p.balance])).toEqual([
      [termOf(2026, 1), 0],
      [termOf(2026, 3), 100]
    ]);
  });

  it('an owner with shares in two buildings owes the charges of both', async () => {
    buildings = [
      building([row(termOf(2026, 1), 100)], { id: 'b1' }),
      building([row(termOf(2026, 2), 70, [], { propertyId: 'p2' })], {
        id: 'b2',
        units: [
          {
            _id: 'u2',
            propertyId: 'p2',
            atakNumber: 'AK2',
            floor: 0,
            owners: [OWNER]
          }
        ]
      }),
      building(
        [
          row(termOf(2026, 3), 30, [], { propertyId: 'p3' }),
          row(termOf(2026, 3), 20, [], { propertyId: 'p4' })
        ],
        {
          id: 'b3',
          units: [
            {
              _id: 'u3',
              propertyId: 'p3',
              atakNumber: 'AK3',
              floor: 2,
              owners: [OWNER]
            },
            {
              _id: 'u4',
              propertyId: 'p4',
              atakNumber: 'AK4',
              floor: 3,
              owners: [OWNER]
            }
          ]
        }
      )
    ];
    const pages = await pagesOf('2026');
    expect(pages.map((p) => [p.term, ...lines(p)])).toEqual([
      [termOf(2026, 1), 100, 0, 100, 0, 100],
      [termOf(2026, 2), 70, 100, 170, 0, 170],
      [termOf(2026, 3), 50, 170, 220, 0, 220]
    ]);
    expect(ledgerOf(KEY, termOf(2026, 3)).totalOutstanding).toBe(220);
  });

  it('a co-owner reads his own part of what is unpaid', async () => {
    const BETA = { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', taxId: '999000012', percentage: 40 };
    const ALFA = { ...OWNER, percentage: 60 };
    buildings = [
      building(
        [row(termOf(2026, 1), 100, [cash(60, KEY)]), row(termOf(2026, 2), 100)],
        {
          units: [
            {
              _id: 'u1',
              propertyId: 'p1',
              atakNumber: 'AK1',
              floor: 1,
              owners: [ALFA, BETA]
            }
          ]
        }
      )
    ];
    const beta = OwnerStatement.ownerKeyOf(BETA);
    const pagesBeta = await pagesOf('2026', beta);
    expect(pagesBeta.map((p) => [p.balance, p.newBalance])).toEqual([
      [0, 40],
      [40, 80]
    ]);
    const pagesAlfa = await pagesOf('2026', KEY);
    expect(pagesAlfa.map((p) => [p.balance, p.newBalance])).toEqual([
      [0, 0],
      [0, 60]
    ]);
    expect(ledgerOf(beta, termOf(2026, 2)).totalOutstanding).toBe(80);
    expect(ledgerOf(KEY, termOf(2026, 2)).totalOutstanding).toBe(60);
  });
});

// ── 3. the list's netting, not a second one ───────────────────────────────────────────
describe('netted as the «Ιδιοκτήτες» list nets', () => {
  it("a row paid above its amount in month M is carried into the previous balance of M+1: M's own page prints «Πιστωτικό υπόλοιπο», the next page starts from it (order CARRY)", async () => {
    buildings = [
      building([
        row(termOf(2026, 10), 100, [cash(150)]),
        row(termOf(2026, 11), 100),
        row(termOf(2026, 12), 100)
      ])
    ];
    const pages = await pagesOf('2026');
    expect(pages.map((p) => [p.term, ...lines(p)])).toEqual([
      // the page of the month itself nets its own cash: a credit of 50
      [termOf(2026, 10), 100, 0, 100, 150, -50],
      // …which November's page carries: its previous balance is -50
      [termOf(2026, 11), 100, -50, 50, 0, 50],
      [termOf(2026, 12), 100, 50, 150, 0, 150]
    ]);
    // each page starts where the one before it ended, and the last page is the list's
    expect(pages[1].balance).toBe(pages[0].newBalance);
    expect(pages[2].balance).toBe(pages[1].newBalance);
    expect(ledgerOf(KEY, termOf(2026, 12)).totalOutstanding).toBe(150);
    expect(pages[2].newBalance).toBe(150);
  });

  it('a page that itself holds a row paid above its amount ends at the list’s figure: A=100 paid 150, B=100 unpaid of the same month', async () => {
    buildings = [
      building([
        row(termOf(2026, 12), 100, [cash(150)], { expenseId: 'a' }),
        row(termOf(2026, 12), 100, [], { expenseId: 'b' })
      ])
    ];
    const [dec] = await pagesOf('2026');
    // «Καταβληθέν ποσό» is the raw cash of the month's rows: the page nets A's surplus against B
    expect(lines(dec)).toEqual([200, 0, 200, 150, 50]);
    // …and so does the list: A's extra 50 pays B of the same month and building, B owes 50
    expect(ledgerOf(KEY, termOf(2026, 12)).totalOutstanding).toBe(50);
    expect(dec.newBalance).toBe(50);
  });

  it('a cancelled-and-restored obligation (a credit row beside its liability) is netted to 0, not counted as a debt row by row', async () => {
    // one obligation (expense x, January, unit p1): an inert credit that holds the 40 paid, and
    // the re-opened liability of 40 with no cash on it
    buildings = [
      building([
        row(termOf(2026, 1), 0, [cash(40)], {
          source: 'credit',
          expenseId: 'x',
          paid: false
        }),
        row(termOf(2026, 1), 40, [], { expenseId: 'x' }),
        row(termOf(2026, 2), 100)
      ])
    ];
    const pages = await pagesOf('2026');
    const feb = pages.find((p) => p.term === termOf(2026, 2));
    // by rows the January liability would read 40 (its own row has no cash); netted it is settled
    expect(feb.balance).toBe(0);
    expect(ledgerOf(KEY, termOf(2026, 2)).totalOutstanding).toBe(100);
  });

  it('a credit left on one obligation pays the owner’s other unpaid obligation of the same month and building', async () => {
    buildings = [
      building([
        row(termOf(2026, 1), 0, [cash(40)], {
          source: 'credit',
          expenseId: 'x',
          paid: false
        }),
        row(termOf(2026, 1), 40, [], { expenseId: 'y' }),
        row(termOf(2026, 2), 100)
      ])
    ];
    const pages = await pagesOf('2026');
    // the 40 the credit row holds above its own obligation (0) pays obligation y of January: settled
    expect(pages.find((p) => p.term === termOf(2026, 2)).balance).toBe(0);
  });

  it('a stale vacant row — for a month the apartment was let — is dropped from the page AND from the previous balance, as from the list', async () => {
    const vacantExpense = {
      _id: 'ev',
      name: 'Vacant',
      type: 'common',
      amount: 50,
      chargeOwnerWhenVacant: true,
      isRecurring: true,
      startTerm: 2025010100
    };
    buildings = [
      building(
        [
          row(termOf(2026, 1), 50, [], { source: 'vacant', expenseId: 'ev' }),
          row(termOf(2026, 2), 50, [], { source: 'vacant', expenseId: 'ev' }),
          // the apartment was let from March: these two are stale
          row(termOf(2026, 3), 50, [], { source: 'vacant', expenseId: 'ev' }),
          row(termOf(2026, 4), 50, [], { source: 'vacant', expenseId: 'ev' }),
          row(termOf(2026, 5), 100)
        ],
        { expenses: [vacantExpense] }
      )
    ];
    tenants = [
      {
        beginDate: new Date('2026-03-01T00:00:00Z'),
        endDate: new Date('2027-02-28T00:00:00Z'),
        properties: [{ propertyId: 'p1' }]
      }
    ];
    const pages = await pagesOf('2026');
    expect(pages.map((p) => [p.term, ...lines(p)])).toEqual([
      [termOf(2026, 1), 50, 0, 50, 0, 50],
      [termOf(2026, 2), 50, 50, 100, 0, 100],
      // March and April are no pages; May's previous balance is January and February only
      [termOf(2026, 5), 100, 100, 200, 0, 200]
    ]);
    const occupied = await OwnerManager._occupiedKeysForBuildings(
      REALM_ID,
      buildings
    );
    expect(ledgerOf(KEY, termOf(2026, 5), occupied).totalOutstanding).toBe(200);
    // the stale rows do count on the unguarded ledger: the guard is what the page is built with
    expect(ledgerOf(KEY, termOf(2026, 5)).totalOutstanding).toBe(300);
  });

  it('a stale row of an EARLIER month is dropped even when only a later month is printed', async () => {
    const vacantExpense = {
      _id: 'ev',
      name: 'Vacant',
      type: 'common',
      amount: 50,
      chargeOwnerWhenVacant: true,
      isRecurring: true,
      startTerm: 2025010100
    };
    buildings = [
      building(
        [
          row(termOf(2026, 3), 50, [], { source: 'vacant', expenseId: 'ev' }),
          row(termOf(2026, 5), 100)
        ],
        { expenses: [vacantExpense] }
      )
    ];
    tenants = [
      {
        beginDate: new Date('2026-03-01T00:00:00Z'),
        endDate: new Date('2026-03-31T00:00:00Z'),
        properties: [{ propertyId: 'p1' }]
      }
    ];
    const [may] = await pagesOf(String(termOf(2026, 5)));
    expect(may.balance).toBe(0);
  });
});

// ── 4. hostile input ──────────────────────────────────────────────────────────────────
describe('hostile input', () => {
  it('an owner with no charge before the month: the previous balance is 0', async () => {
    buildings = [building([row(termOf(2026, 6), 100)])];
    const pages = await pagesOf('2026');
    expect(lines(pages[0])).toEqual([100, 0, 100, 0, 100]);
  });

  it('charges only AFTER the month asked for: the function says 0 and the statement is refused as before', async () => {
    const charges = OwnerStatement.buildOwnerStatement(
      [building([row(termOf(2026, 6), 100)])],
      KEY,
      []
    ).charges;
    expect(
      OwnerStatement.ownerOutstandingBefore(charges, termOf(2026, 1))
    ).toBe(0);
    buildings = [building([row(termOf(2026, 6), 100)])];
    await expect(pagesOf(String(termOf(2026, 1)))).rejects.toThrow(
      /no owner charges/
    );
  });

  it('a term stored as text counts like a number', async () => {
    buildings = [
      building([
        row(String(termOf(2026, 1)), 100),
        row(String(termOf(2026, 2)), 100)
      ])
    ];
    const pages = await pagesOf('2026');
    expect(pages.map((p) => p.balance)).toEqual([0, 100]);
  });

  it('a payment entry without an amount is no money and no error', async () => {
    buildings = [
      building([
        row(termOf(2026, 1), 100, [
          { date: '2026-01-05', type: 'cash', ownerKey: KEY },
          cash(30)
        ]),
        row(termOf(2026, 2), 100)
      ])
    ];
    const pages = await pagesOf('2026');
    expect(pages.map((p) => p.balance)).toEqual([0, 70]);
  });

  it('the «Λοιποί ιδιοκτήτες» placeholder is still refused', async () => {
    buildings = [building([row(termOf(2026, 1), 100)])];
    await expect(pagesOf('2026', 'loipoi:p1')).rejects.toThrow(/placeholder/);
  });

  it('a list of months with one the owner has no charge in prints the others, each from what came before', async () => {
    buildings = [
      building([row(termOf(2026, 1), 100), row(termOf(2026, 3), 100)])
    ];
    const pages = await pagesOf(
      `${termOf(2026, 1)},${termOf(2026, 2)},${termOf(2026, 3)}`
    );
    expect(pages.map((p) => [p.term, p.balance])).toEqual([
      [termOf(2026, 1), 0],
      [termOf(2026, 3), 100]
    ]);
  });

  it('a charge whose month is unreadable is no month before any other', () => {
    const charges = [
      {
        term: 2026010100,
        amount: 100,
        paidAmount: 0,
        outstanding: 100,
        expenseId: 'a',
        propertyId: 'p1',
        source: 'expense'
      },
      {
        term: Number.NaN,
        amount: 50,
        paidAmount: 0,
        outstanding: 50,
        expenseId: 'b',
        propertyId: 'p1',
        source: 'expense'
      },
      {
        term: undefined,
        amount: 25,
        paidAmount: 0,
        outstanding: 25,
        expenseId: 'c',
        propertyId: 'p1',
        source: 'expense'
      }
    ];
    expect(OwnerStatement.ownerOutstandingBefore(charges, 2026020100)).toBe(
      100
    );
    expect(OwnerStatement.ownerOutstandingBefore([], 2026020100)).toBe(0);
    expect(OwnerStatement.ownerOutstandingBefore(charges, Number.NaN)).toBe(0);
  });

  it('the amounts are rounded to the cent whatever the order of the additions', async () => {
    buildings = [
      building([
        row(termOf(2026, 1), 0.1),
        row(termOf(2026, 2), 0.2),
        row(termOf(2026, 3), 33.33),
        row(termOf(2026, 4), 100)
      ])
    ];
    const pages = await pagesOf('2026');
    expect(pages[3].balance).toBe(33.63);
    expect(pages[3].newBalance).toBe(133.63);
  });
});

// ── 4b. an owner named twice in one unit ─────────────────────────────────────────────
// «Μονάδες → Επεξεργασία → Προσθήκη συνιδιοκτήτη» saves the remaining 10 % under the first
// owner's name and ΑΦΜ: A 50 % + B 40 % + A 10 %. The list adds up every slice of A.
describe('an owner named twice in one unit', () => {
  const B = { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', taxId: '999000012' };
  const KEY_B = OwnerStatement.ownerKeyOf(B);
  const twice = [
    { ...OWNER, percentage: 50 },
    { ...B, percentage: 40 },
    { ...OWNER, percentage: 10 }
  ];
  const unit = (owners = twice) => ({
    units: [
      { _id: 'u1', propertyId: 'p1', atakNumber: 'AK1', floor: 1, owners }
    ]
  });
  const NOV = termOf(2026, 11);
  const DEC = termOf(2026, 12);
  const untagged = (amount) => ({
    amount,
    date: '2026-12-05',
    type: 'cash'
  });

  it('A is billed 50 + 10 = 60 a month, B 40: the pages and the list agree (two unpaid months of 100)', async () => {
    buildings = [building([row(NOV, 100), row(DEC, 100)], unit())];
    const a = await pagesOf('2026');
    expect(a.map((p) => lines(p))).toEqual([
      [60, 0, 60, 0, 60],
      [60, 60, 120, 0, 120]
    ]);
    expect(ledgerOf(KEY, DEC).totalOutstanding).toBe(120);
    const b = await pagesOf('2026', KEY_B);
    expect(b.map((p) => lines(p))).toEqual([
      [40, 0, 40, 0, 40],
      [40, 40, 80, 0, 80]
    ]);
    expect(ledgerOf(KEY_B, DEC).totalOutstanding).toBe(80);
  });

  it('the line carries the sum and the co-owner split prints as it did: both slices of A, adding up to the line', async () => {
    buildings = [building([row(NOV, 100)], unit())];
    const data = await StatementData.get({
      ownerKey: KEY,
      term: '2026',
      realmId: REALM_ID
    });
    const [line] = data.tenant.rents[0].buildingCharges;
    expect(line.amount).toBe(60);
    expect(line.coOwners.map((s) => [s.name, s.percentage, s.amount])).toEqual([
      ['ΔΟΚΙΜΗ ΑΛΦΑ', 50, 50],
      ['ΔΟΚΙΜΗ ΒΗΤΑ', 40, 40],
      ['ΔΟΚΙΜΗ ΑΛΦΑ', 10, 10]
    ]);
    // the two amounts printed under his name add up to the line's figure
    const mine = line.coOwners.filter((s) => s.name === OWNER.name);
    expect(mine.reduce((sum, s) => sum + s.amount, 0)).toBe(line.amount);
  });

  it('the totals the e-mail body and the SMS read are the list’s: 60 for the month, nothing paid, 60 owed', () => {
    buildings = [building([row(NOV, 100), row(DEC, 100)], unit())];
    const nov = OwnerStatement.buildOwnerStatement(
      buildings,
      KEY,
      [NOV],
      new Set(),
      'none'
    );
    expect(nov.totals).toEqual({ amount: 60, paid: 0, outstanding: 60 });
    const both = OwnerStatement.buildOwnerStatement(
      buildings,
      KEY,
      [NOV, DEC],
      new Set(),
      'none'
    );
    expect(both.totals).toEqual({ amount: 120, paid: 0, outstanding: 120 });
    expect(ledgerOf(KEY, DEC).totalOutstanding).toBe(both.totals.outstanding);
  });

  it('paid in full through the payment window (the request that auto-spreads 60 over his line of November): the pages and the list agree', async () => {
    const live = liveBuilding([row(NOV, 100), row(DEC, 100)], unit());
    const find = Collections.Building.find;
    Collections.Building.find = () => {
      const p = Promise.resolve([live]);
      p.lean = async () => [live.toObject()];
      return p;
    };
    try {
      await OwnerManager.pay(
        {
          realm: { _id: REALM_ID },
          params: { ownerKey: KEY },
          body: { payment: { amount: 60, date: '15/12/2026', type: 'cash' } }
        },
        { json: () => {}, status: () => ({ json: () => {} }) }
      );
    } finally {
      Collections.Building.find = find;
    }
    buildings = [live.toObject()];
    // one payment of 60 on the row, tagged with A
    expect(
      buildings[0].ownerMonthlyExpenses[0].payments.map((x) => x.amount)
    ).toEqual([60]);
    const pages = await pagesOf('2026');
    expect(pages.map((p) => lines(p))).toEqual([
      [60, 0, 60, 60, 0],
      [60, 0, 60, 0, 60]
    ]);
    expect(ledgerOf(KEY, DEC).totalOutstanding).toBe(60);
  });

  it('an UNTAGGED payment is credited by the share of each slice: the pages and the list agree', async () => {
    buildings = [
      building([row(NOV, 100, [untagged(60)]), row(DEC, 100)], unit())
    ];
    const pages = await pagesOf('2026');
    // 60 of 100 paid: A's 60 % of it is 36
    expect(pages.map((p) => lines(p))).toEqual([
      [60, 0, 60, 36, 24],
      [60, 24, 84, 0, 84]
    ]);
    expect(ledgerOf(KEY, DEC).totalOutstanding).toBe(84);
  });

  it('a row ticked as settled with no cash is settled in full, as on the list', async () => {
    buildings = [
      building([row(NOV, 100, [], { paid: true }), row(DEC, 100)], unit())
    ];
    const pages = await pagesOf('2026');
    expect(pages.map((p) => lines(p))).toEqual([
      [60, 0, 60, 60, 0],
      [60, 0, 60, 0, 60]
    ]);
    expect(ledgerOf(KEY, DEC).totalOutstanding).toBe(60);
  });

  it('the only owner of the unit named twice (60 % + 40 %) is billed the whole row, as on the list', async () => {
    buildings = [
      building(
        [row(NOV, 100), row(DEC, 100, [cash(100)])],
        unit([
          { ...OWNER, percentage: 60 },
          { ...OWNER, percentage: 40 }
        ])
      )
    ];
    const pages = await pagesOf('2026');
    expect(pages.map((p) => lines(p))).toEqual([
      [100, 0, 100, 0, 100],
      [100, 100, 200, 100, 100]
    ]);
    expect(ledgerOf(KEY, DEC).totalOutstanding).toBe(100);
  });

  // A tagged payment is credited to its payer ONCE, however many slices he holds of the row (the
  // list merges them, ownermanager.ts), as the statement credits it: the list and the pages agree
  // for a PARTIAL payment too. (They were pinned apart while the list credited it to every slice.)
  describe.each([
    // tagged total T, what the list and the statement owe of November's 60
    [50, 10],
    [30, 30],
    [5, 55]
  ])('a PARTIAL tagged payment of %s on his row', (tagged, owedNovember) => {
    it('the list owes what the statement owes: billed − paid, his payment counted once', async () => {
      buildings = [
        building([row(NOV, 100, [cash(tagged)]), row(DEC, 100)], unit())
      ];
      const pages = await pagesOf('2026');
      expect(pages.map((p) => lines(p))).toEqual([
        [60, 0, 60, tagged, owedNovember],
        [60, owedNovember, 60 + owedNovember, 0, 60 + owedNovember]
      ]);
      const list = ledgerOf(KEY, DEC);
      expect(list.totalOutstanding).toBe(owedNovember + 60);
      expect(pages[1].newBalance).toBe(list.totalOutstanding);
    });
  });
});

// ── 5. random organisations: the list's figure, page by page ──────────────────────────
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const monthsFrom = (year, month, offset) => {
  const m = year * 12 + (month - 1) + offset;
  return { year: Math.floor(m / 12), month: (m % 12) + 1 };
};

/**
 * An organisation of 2–4 buildings of 1–3 units held by owners drawn from one pool (several
 * buildings per owner, co-owned units), rows of fixed, vacant, repair and building-wide charges
 * from January 2026 to December 2027, payments by row (part, full, above the amount, a tile
 * ticked with no cash), credit rows beside re-opened liabilities, and tenants who let some units
 * for some months (so vacant rows go stale). `now` is a month in the middle of it. Some units name
 * ONE owner twice (50 % + another's 40 % + the first's 10 %); their dice come from a second
 * generator, so that every other unit, row and payment is the same as it would be without them.
 */
function randomOrg(seed) {
  const rnd = prng(seed);
  const dup = prng(seed * 7919 + 13);
  const dupUnits = new Set();
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const pool = Array.from({ length: int(2, 4) }, (_, i) => ({
    name: `ΔΟΚΙΜΗ ΙΔΙΟΚΤΗΤΗΣ ${seed}-${i}`,
    taxId: `9990000${10 + i}`
  }));
  const expenses = [
    {
      _id: 'ev',
      name: 'Vacant',
      type: 'common',
      amount: 100,
      chargeOwnerWhenVacant: true,
      isRecurring: true,
      startTerm: 2025010100
    }
  ];
  const payments = (unit, amount) => {
    if (rnd() >= 0.45) return [];
    const total = r2(amount * pick([0.25, 0.5, 1, 1, 1.3]));
    const parts = rnd() < 0.5 ? 1 : 2;
    const out = [];
    let left = total;
    for (let k = 0; k < parts; k++) {
      const part = k === parts - 1 ? left : r2(total * 0.4);
      left = r2(left - part);
      if (part > 0)
        out.push(cash(part, OwnerStatement.ownerKeyOf(pick(unit.owners))));
    }
    return out;
  };
  const orgBuildings = [];
  const orgTenants = [];
  const bcount = int(2, 4);
  for (let b = 0; b < bcount; b++) {
    const units = [];
    for (let u = 0; u < int(1, 3); u++) {
      const first = pick(pool);
      let owners = [{ ...first, percentage: 100 }];
      if (rnd() < 0.4) {
        owners = [
          { ...first, percentage: 60 },
          { ...pick(pool.filter((o) => o !== first)), percentage: 40 }
        ];
      }
      if (owners.length === 1 && dup() < 0.3) {
        const others = pool.filter((o) => o !== first);
        owners = [
          { ...first, percentage: 50 },
          { ...others[Math.floor(dup() * others.length)], percentage: 40 },
          { ...first, percentage: 10 }
        ];
        dupUnits.add(`p${seed}-${b}-${u}`);
      }
      units.push({
        _id: `u${seed}-${b}-${u}`,
        propertyId: `p${seed}-${b}-${u}`,
        atakNumber: `AK${b}${u}`,
        floor: u,
        owners
      });
    }
    const rows = [];
    for (const unit of units) {
      for (let off = 0; off < 24; off++) {
        if (rnd() < 0.4) continue;
        const { year, month } = monthsFrom(2026, 1, off);
        const kind = pick([
          'owner-fixed',
          'owner-fixed',
          'owner-fixed',
          'vacant',
          'repair-vacant'
        ]);
        const amount = int(1, 40000) / 100;
        let pays = payments(unit, amount);
        // of an owner named twice, some payments are not tagged with who paid
        if (dupUnits.has(unit.propertyId) && dup() < 0.35) {
          pays = pays.map((x) => ({
            amount: x.amount,
            date: x.date,
            type: x.type
          }));
        }
        const flag = pays.length === 0 && rnd() < 0.1;
        rows.push(
          row(termOf(year, month), amount, pays, {
            source: kind,
            propertyId: unit.propertyId,
            expenseId: kind === 'vacant' ? 'ev' : `x-${kind}`,
            ...(flag ? { paid: true } : {})
          })
        );
        // a cancelled-and-restored obligation: an inert credit beside the re-opened liability
        if (
          kind === 'owner-fixed' &&
          rnd() < 0.08 &&
          !dupUnits.has(unit.propertyId)
        ) {
          rows.push(
            row(
              termOf(year, month),
              0,
              [
                cash(
                  r2(amount * pick([0.5, 1, 1.2])),
                  OwnerStatement.ownerKeyOf(unit.owners[0])
                )
              ],
              {
                source: 'credit',
                propertyId: unit.propertyId,
                expenseId: `x-${kind}`,
                paid: false
              }
            )
          );
        }
      }
      // some units are let for some months: their vacant rows in the window are stale
      if (rnd() < 0.5) {
        const from = monthsFrom(2026, 1, int(0, 14));
        const to = monthsFrom(from.year, from.month, int(0, 9));
        orgTenants.push({
          beginDate: new Date(Date.UTC(from.year, from.month - 1, 1)),
          endDate: new Date(Date.UTC(to.year, to.month, 0)),
          properties: [{ propertyId: unit.propertyId }]
        });
      }
    }
    const distinct = new Set(units.flatMap((u) => u.owners.map((o) => o.name)));
    if (distinct.size === 1) {
      for (let off = 0; off < 24; off++) {
        if (rnd() < 0.75) continue;
        const { year, month } = monthsFrom(2026, 1, off);
        rows.push(
          row(termOf(year, month), int(1, 30000) / 100, [], {
            propertyId: null,
            expenseId: 'ex',
            source: 'expense'
          })
        );
      }
    }
    orgBuildings.push(building(rows, { id: `b${seed}-${b}`, units, expenses }));
  }
  const now = monthsFrom(2026, 3, int(0, 18));
  return {
    buildings: orgBuildings,
    tenants: orgTenants,
    nowTerm: termOf(now.year, now.month)
  };
}

/**
 * The cash of a row among its parties by share, to the cent, worked out here on its own (a model of
 * what OwnerStatement.divideByShare does): each part is rounded down in whole cents, the cents left
 * go to the largest remainders, a tie to the party that comes first.
 */
function byShareToTheCent(cash, amounts, rowAmount) {
  const cents = Math.round(cash * 100);
  const row = Math.round(rowAmount * 100);
  const cs = amounts.map((x) => Math.round(x * 100));
  const parts = cs.map((x) => Math.floor((cents * x) / row));
  const remainders = cs.map((x) => (cents * x) % row);
  const left = cents - parts.reduce((sum, x) => sum + x, 0);
  cs.map((_x, i) => i)
    .sort((i, j) => remainders[j] - remainders[i] || i - j)
    .slice(0, left)
    .forEach((i) => parts[i]++);
  return parts.map((x) => x / 100);
}

describe('random organisations', () => {
  it('on every page the previous balance is what the list nets for the months before it; the last page of the months that have come is the list’s figure', async () => {
    const seen = {
      orgs: 0,
      owners: 0,
      pages: 0,
      lastEqual: 0,
      lastBelow: 0,
      credits: 0,
      stale: 0,
      multi: 0,
      dupNone: 0,
      dupUntagged: 0,
      dupFull: 0,
      dupPartial: 0
    };
    for (let seed = 1; seed <= 320; seed++) {
      const org = randomOrg(seed);
      buildings = org.buildings;
      tenants = org.tenants;
      seen.orgs++;
      const occupied = await OwnerManager._occupiedKeysForBuildings(
        REALM_ID,
        buildings
      );
      const ledger = OwnerManager._aggregateOwners(
        buildings,
        occupied,
        undefined,
        undefined,
        org.nowTerm
      );
      const unguarded = OwnerManager._aggregateOwners(
        buildings,
        new Set(),
        undefined,
        undefined,
        org.nowTerm
      );
      for (const agg of ledger.values()) {
        if (String(agg.ownerKey).startsWith('loipoi:')) continue;
        let pages;
        try {
          pages = await pagesOf('2026,2027', agg.ownerKey);
        } catch (e) {
          // the only owner without a statement is one without a charge
          expect(String(e.message)).toMatch(/no owner charges/);
          expect(agg.charges).toHaveLength(0);
          continue;
        }
        seen.owners++;
        if (agg.buildingIds.size > 1) seen.multi++;
        if (agg.charges.some((c) => c.source === 'credit')) seen.credits++;
        if (
          unguarded.get(agg.ownerKey).totalOutstanding !== agg.totalOutstanding
        )
          seen.stale++;
        // An owner named twice in a unit has ONE line of a stored row on the list: billed the sum
        // of his slices, his payments credited once, as on the statement. What the list owes of such
        // a row is what the statement owes of it.
        const byRow = new Map();
        for (const c of agg.charges) {
          if (!byRow.has(c.ownerExpenseId)) byRow.set(c.ownerExpenseId, []);
          byRow.get(c.ownerExpenseId).push(c);
        }
        for (const group of byRow.values()) {
          expect(group).toHaveLength(1);
          const b = buildings.find(
            (x) => String(x._id) === group[0].buildingId
          );
          const raw = b.ownerMonthlyExpenses.find(
            (r) => String(r._id) === group[0].ownerExpenseId
          );
          // named twice: the row's unit holds two or more slices of this owner
          const unit = b.units.find((u) => u.propertyId === raw.propertyId);
          const mySlices = unit
            ? OwnerStatement.ownerSlicesOf(unit.owners, raw.amount).filter(
                (s) => s.ownerKey === agg.ownerKey
              )
            : [];
          if (mySlices.length < 2) continue;
          const cash = raw.payments || [];
          const total = r2(cash.reduce((sum, x) => sum + x.amount, 0));
          const billed = r2(mySlices.reduce((sum, s) => sum + s.amount, 0));
          // what the line owes of its own cash, before an extra of his pays it (the pages below
          // check the walk): his payments are credited once
          const listOwes = Math.max(0, r2(group[0].amount - group[0].paidAmount));
          const mine = r2(
            cash
              .filter((x) => x.ownerKey === agg.ownerKey)
              .reduce((sum, x) => sum + x.amount, 0)
          );
          let stOwes;
          if (total === 0) {
            stOwes = raw.paid === true ? 0 : billed;
            seen.dupNone++;
          } else if (cash.every((x) => !x.ownerKey)) {
            // by the share of each slice, to the cent: the row's cash is divided among ALL its parties
            // (the rest bucket too) and the parts add up to the cash by largest remainders
            const parties = OwnerStatement.ownerSlicesOf(
              unit.owners,
              raw.amount
            );
            const parts = byShareToTheCent(
              total,
              parties.map((s) => s.amount),
              raw.amount
            );
            const paid = parties.reduce(
              (sum, s, i) =>
                s.ownerKey === agg.ownerKey ? r2(sum + parts[i]) : sum,
              0
            );
            stOwes = Math.max(0, r2(billed - paid));
            seen.dupUntagged++;
          } else {
            expect(cash.every((x) => x.ownerKey)).toBe(true);
            // his tagged payments, counted once: a partial one included
            stOwes = Math.max(0, r2(billed - mine));
            if (mine > 0.005 && mine < billed - 0.005) seen.dupPartial++;
            else seen.dupFull++;
          }
          expect(listOwes).toBe(stOwes);
        }
        // the ledger's lines of the months before the page, walked as the list walks them, up to
        // the month before it: what is still unpaid less what each building has left over (order CARRY)
        const ledgerBefore = (term) => {
          const walked = OwnerStatement.settleOwnerCharges(agg.charges, term - 1);
          const unpaid = agg.charges.reduce(
            (s, c, i) => (c.term < term ? r2(s + walked.get(i)) : s),
            0
          );
          return [...walked.leftover.values()].reduce((s, x) => r2(s - x), unpaid);
        };
        for (const p of pages) {
          seen.pages++;
          expect(p.balance).toBe(ledgerBefore(p.term));
          expect(p.invoiceGrandTotal).toBe(r2(p.subTotal + p.balance));
          expect(p.newBalance).toBe(r2(p.invoiceGrandTotal - p.payment));
        }
        // the last page of the months that have come
        const due = pages.filter((p) => p.term <= org.nowTerm);
        const last = due[due.length - 1];
        const list = agg.totalOutstanding;
        if (!last) {
          expect(list).toBe(0);
          continue;
        }
        // What the page itself nets: its own cash against its own charges and what it carries, over
        // his buildings together. The list floors every building at 0 (a building's credit is not
        // shown), so it can only be the larger, by the credits the buildings end that month with:
        // Σ max(0, −B_b), B_b = Σ (amount − cash) of the months up to it (order CARRY).
        const credits = [...new Set(agg.charges.map((c) => c.buildingId))].reduce((s, b) => {
          let R = 0;
          const mine = agg.charges.filter((c) => c.buildingId === b && c.term <= last.term);
          for (const t of [...new Set([...mine.map((c) => c.term), last.term])].sort((x, y) => x - y)) {
            R = r2(
              R +
                mine
                  .filter((c) => c.term === t)
                  .reduce((x, c) => r2(x + r2(c.amount - c.paidAmount)), 0)
            );
          }
          return r2(s + Math.max(0, -R));
        }, 0);
        const surplus = r2(list - last.newBalance);
        expect(surplus).toBe(credits);
        if (surplus === 0) {
          seen.lastEqual++;
        } else {
          seen.lastBelow++;
          expect(surplus).toBeGreaterThan(0);
          // …and it comes from cash recorded above what a row of that month or an earlier one charged
          expect(
            agg.charges.some(
              (c) => c.term <= last.term && c.paidAmount > c.amount + 0.004
            )
          ).toBe(true);
        }
      }
    }
    // the generator really exercises what it claims to
    expect(seen.orgs).toBe(320);
    expect(seen.pages).toBeGreaterThan(2000);
    // both branches of the last page occur: equal to the list, and below it by the credits its
    // buildings end the month with (fewer than before: an extra now pays his older rows first)
    expect(seen.lastEqual).toBeGreaterThan(500);
    expect(seen.lastBelow).toBeGreaterThan(10);
    expect(seen.credits).toBeGreaterThan(20);
    expect(seen.stale).toBeGreaterThan(20);
    expect(seen.multi).toBeGreaterThan(50);
    // an owner named twice: every branch of the payment occurs
    expect(seen.dupNone).toBeGreaterThan(50);
    expect(seen.dupUntagged).toBeGreaterThan(20);
    expect(seen.dupFull).toBeGreaterThan(20);
    expect(seen.dupPartial).toBeGreaterThan(20);
  }, 120000);
});
