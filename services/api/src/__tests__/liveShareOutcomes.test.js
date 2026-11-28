// The building page of a CLOSED month says where each tenant share was really charged —
// also for a share of an expense with a fixed amount, which the building prices live
// for any month and which no statement row stands behind (DEFERRED_DECISIONS D-10).
// Such a share is read back from the rent of that month: by the line's ids, by the
// expense's name, or — an expense renamed since — by a line of the same amount; where
// the rent holds none it is «not charged». Nothing is billed or re-priced here.
// Plain functions, no database.
import { placeTenantShares } from '../managers/chargecarry.js';
import { computeBuildingExpenseBreakdown } from '../businesslogic/tasks/1_base.js';

const month = (yyyymm) => Number(`${yyyymm}0100`);
const SEP = month(202609);
const OCT = month(202610);
const NOV = month(202611); // the current month in every test
const DEC = month(202612);

// an expense with a fixed amount, billed live: no row is ever typed in for it
const fixed = (id, name, amount, extra = {}) => ({
  _id: id,
  name,
  type: 'insurance',
  amount,
  allocationMethod: 'equal',
  isRecurring: true,
  startTerm: month(202601),
  customAllocations: [],
  ...extra
});
const INSURANCE = fixed('ins', 'Insurance', 50);

const unit = (propertyId, { rows = [], holder = null } = {}) => ({
  _id: `unit-${propertyId}`,
  propertyId,
  atakNumber: '01234567890',
  isManaged: true,
  surface: 80,
  generalThousandths: 500,
  heatingThousandths: 0,
  elevatorThousandths: 0,
  owners: [],
  monthlyCharges: rows,
  property: { name: `Apt ${propertyId}` },
  tenant: holder
});
const statementRow = (term, amount, expenseId, description, extra = {}) => ({
  _id: `aaaaaaaaaaaaaaaaaaaa${String(Math.abs(amount * 100)).padStart(4, '0')}`,
  term,
  amount,
  description,
  expenseId,
  repairId: null,
  carry: true,
  ...extra
});

// a line of a rent: written before lines carried ids (no `extra`), or after
const line = (description, amount, extra = {}) => ({
  description,
  amount,
  buildingName: 'Building 1',
  type: 'insurance',
  ...extra
});
const withIds = (propertyId, expenseId) => ({ propertyId, expenseId });
const rent = (term, lines = [], { paidInFull = false } = {}) => ({
  term,
  buildingCharges: lines,
  payments: paidInFull ? [{ amount: 1000 }] : [],
  total: { grandTotal: 1000 }
});
const tenantOf = (
  id,
  name,
  unitIds,
  rents,
  { entry = '2026-01-01', exit = '2027-12-31' } = {}
) => ({
  _id: id,
  name,
  frequency: 'months',
  properties: unitIds.map((propertyId) => ({
    propertyId,
    entryDate: new Date(`${entry}T00:00:00Z`),
    exitDate: new Date(`${exit}T23:59:59Z`)
  })),
  rents
});

// the page of `term`, as the manager hands it over: the engine's rows of the month, the
// building's units and expenses, the tenants' ledgers
const page = ({ term = OCT, units, expenses = [INSURANCE], tenants }) => {
  const hydrated = {
    _id: 'building1',
    name: 'Building 1',
    units,
    expenses,
    repairs: []
  };
  return placeTenantShares({
    term,
    currentTerm: NOV,
    buildingName: 'Building 1',
    units: hydrated.units,
    expenseIds: expenses.map((e) => e._id),
    billedLiveNames: expenses.map((e) => e.name),
    rows: computeBuildingExpenseBreakdown(hydrated, term).rows,
    tenants,
    rowOfItsMonth: () => undefined
  });
};
const holder = { _id: 't1', name: 'ΔΟΚΙΜΗ ΑΛΦΑ' };
const sole = (rents, extra = {}) =>
  page({
    units: [unit('A', { holder })],
    tenants: [tenantOf('t1', 'ΔΟΚΙΜΗ ΑΛΦΑ', ['A'], rents)],
    ...extra
  });
const said = (result) =>
  result.rows.map((r) => [
    r.expenseName,
    r.amount,
    (r.billing || []).map((b) => [
      b.status,
      b.billedTerm,
      b.billedAmount,
      b.reason
    ])
  ]);

describe('a share of a closed month that no rent holds', () => {
  it('a closed month whose rent holds no building line: «not charged», and out of the tenant total', () => {
    const result = sole([rent(OCT)]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].billing).toEqual([
      {
        tenantId: 't1',
        tenantName: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        status: 'notCharged',
        billedTerm: null,
        billedAmount: null,
        reason: 'notBilled'
      }
    ]);
    expect(result.tenantTotal).toBe(0);
  });

  it('the rents hold the share on another month only: this month still says «not charged»', () => {
    // the line of November's rent is November's share, not October's — nor is a line of
    // November's rent that says it is for October (it is on no rent of October's)
    for (const extra of [{}, { forTerm: OCT }]) {
      const result = sole([
        rent(OCT),
        rent(NOV, [line('Insurance', 50, { ...withIds('A', 'ins'), ...extra })])
      ]);
      expect(result.rows).toHaveLength(1);
      expect(said(result)).toEqual([
        ['Insurance', 50, [['notCharged', null, null, 'notBilled']]]
      ]);
      expect(result.tenantTotal).toBe(0);
    }
  });

  it('a line of this month’s rent that carries ANOTHER month’s share is not this month’s', () => {
    // (that share is listed once more, as moved onto this month: it is in the total)
    const result = sole([
      rent(OCT, [
        line('Insurance', 50, { ...withIds('A', 'ins'), forTerm: SEP })
      ])
    ]);
    expect(said(result).slice(0, 1)).toEqual([
      ['Insurance', 50, [['notCharged', null, null, 'notBilled']]]
    ]);
    expect(result.rows).toHaveLength(2);
    expect(result.tenantTotal).toBe(50);
  });

  it('the current month, paid in full, with an expense added afterwards: «not charged»', () => {
    const result = sole([rent(NOV, [], { paidInFull: true })], { term: NOV });
    expect(said(result)).toEqual([
      ['Insurance', 50, [['notCharged', null, null, 'notBilled']]]
    ]);
    expect(result.tenantTotal).toBe(0);
  });
});

describe('a share of a closed month that the rent holds', () => {
  it('an id-less line of the expense’s name and amount: nothing to say, and the total counts it', () => {
    const result = sole([rent(OCT, [line('Insurance', 50)])]);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]).not.toHaveProperty('billing');
    expect(result.tenantTotal).toBe(50);
  });

  it('the same with another amount on the line: billed, at the line’s amount', () => {
    const result = sole([rent(OCT, [line('Insurance', 45)])]);
    expect(said(result)).toEqual([
      ['Insurance', 50, [['billed', OCT, 45, undefined]]]
    ]);
    expect(result.tenantTotal).toBe(45);
  });

  it('a line with the expense’s id and the apartment’s id: billed, also under another name', () => {
    const result = sole([
      rent(OCT, [line('Another description', 45, withIds('A', 'ins'))])
    ]);
    expect(said(result)).toEqual([
      ['Insurance', 50, [['billed', OCT, 45, undefined]]]
    ]);
    expect(result.tenantTotal).toBe(45);
    // …and at the amount shown there is nothing to say
    const same = sole([
      rent(OCT, [line('Another description', 50, withIds('A', 'ins'))])
    ]);
    expect(same.rows[0]).not.toHaveProperty('billing');
    expect(same.tenantTotal).toBe(50);
  });

  it('the id of the expense on the line of ANOTHER apartment is not this apartment’s share', () => {
    // two apartments of one tenant, 50,00 each; the rent holds one line, of B's
    const result = page({
      units: [unit('A', { holder }), unit('B', { holder })],
      expenses: [fixed('ins', 'Insurance', 100)],
      tenants: [
        tenantOf(
          't1',
          'ΔΟΚΙΜΗ ΑΛΦΑ',
          ['A', 'B'],
          [rent(OCT, [line('Another description', 50, withIds('B', 'ins'))])]
        )
      ]
    });
    expect(
      result.rows.map((r) => [r.propertyId, r.billing?.[0]?.status])
    ).toEqual([
      ['A', 'notCharged'],
      ['B', undefined]
    ]);
    expect(result.tenantTotal).toBe(50);
  });
});

describe('an expense renamed since', () => {
  const WATER = fixed('water', 'Water', 9.1);
  const GARDEN = fixed('garden', 'Garden', 9.1);

  it('one row, one id-less line of the same amount under the old name: billed', () => {
    const result = sole([rent(OCT, [line('Former name', 50)])]);
    expect(result.rows[0]).not.toHaveProperty('billing');
    expect(result.tenantTotal).toBe(50);
  });

  it('a line of another amount is not the same share', () => {
    const result = sole([rent(OCT, [line('Former name', 40)])]);
    expect(said(result)).toEqual([
      ['Insurance', 50, [['notCharged', null, null, 'notBilled']]]
    ]);
    expect(result.tenantTotal).toBe(0);
  });

  it('two rows of 9,10 and ONE such line: one is billed, the other is not', () => {
    const result = sole([rent(OCT, [line('Former name', 9.1)])], {
      expenses: [WATER, GARDEN]
    });
    expect(said(result)).toEqual([
      ['Water', 9.1, []],
      ['Garden', 9.1, [['notCharged', null, null, 'notBilled']]]
    ]);
    expect(result.tenantTotal).toBe(9.1);
  });

  it('two rows of 9,10 and two such lines: both are billed', () => {
    const result = sole(
      [rent(OCT, [line('Former name', 9.1), line('Other former name', 9.1)])],
      { expenses: [WATER, GARDEN] }
    );
    expect(result.rows.every((r) => !('billing' in r))).toBe(true);
    expect(result.tenantTotal).toBe(18.2);
  });

  it('a line that carries the id of another expense is not an old line', () => {
    // under the expense’s own name, or under another
    for (const description of ['Former name', 'Insurance']) {
      const result = sole([
        rent(OCT, [line(description, 50, withIds('A', 'somebody-else'))])
      ]);
      expect(said(result)).toEqual([
        ['Insurance', 50, [['notCharged', null, null, 'notBilled']]]
      ]);
    }
  });

  it('the line that carries a row’s name is that row’s, not another row’s of the same amount', () => {
    // «Water» has no line of its own; the line of 9,10 is «Garden»’s
    const result = sole([rent(OCT, [line('Garden', 9.1)])], {
      expenses: [fixed('water', 'Water', 9.1), fixed('garden', 'Garden', 9.1)]
    });
    expect(said(result)).toEqual([
      ['Water', 9.1, [['notCharged', null, null, 'notBilled']]],
      ['Garden', 9.1, []]
    ]);
    expect(result.tenantTotal).toBe(9.1);
  });

  it('two expenses of one name: each takes the line of its own amount', () => {
    const result = sole(
      [rent(OCT, [line('Insurance', 30), line('Insurance', 50)])],
      { expenses: [INSURANCE, fixed('ins2', 'Insurance', 30)] }
    );
    expect(result.rows.every((r) => !('billing' in r))).toBe(true);
    expect(result.tenantTotal).toBe(80);
  });
});

describe('a line a statement share has taken', () => {
  // A (statement row of «Garden») and B (live «Garden») are apartments of one tenant
  const GARDEN = fixed('garden', 'Garden', 40);
  const twoApartments = (lines) =>
    page({
      units: [
        unit('A', {
          holder,
          rows: [statementRow(OCT, 20, 'garden', 'Garden')]
        }),
        unit('B', { holder })
      ],
      expenses: [GARDEN],
      tenants: [tenantOf('t1', 'ΔΟΚΙΜΗ ΑΛΦΑ', ['A', 'B'], [rent(OCT, lines)])]
    });

  it('one line of the expense’s name, taken by the statement share of A: the live share of B finds none', () => {
    const result = twoApartments([line('Garden', 20)]);
    expect(
      result.rows.map((r) => [
        r.propertyId,
        (r.billing || []).map((b) => b.status)
      ])
    ).toEqual([
      ['A', []],
      ['B', ['notCharged']]
    ]);
    expect(result.tenantTotal).toBe(20);
  });

  it('two lines of that name: each share has its own', () => {
    const result = twoApartments([line('Garden', 20), line('Garden', 20)]);
    expect(result.rows.every((r) => !('billing' in r))).toBe(true);
    expect(result.tenantTotal).toBe(40);
  });

  it('a line the statement share took as the share of an expense renamed since is not a live share’s', () => {
    // «Water» is typed in every month (a statement row of 12,00); «Insurance» is
    // fixed at 12,00. The rent holds one line, of 12,00, under a name no expense has.
    const WATER = fixed('water', 'Water', 0, {
      allocationMethod: 'general_thousandths'
    });
    const result = page({
      units: [
        unit('A', {
          holder,
          rows: [statementRow(OCT, 12, 'water', 'Water')]
        })
      ],
      expenses: [WATER, fixed('ins', 'Insurance', 12)],
      tenants: [
        tenantOf(
          't1',
          'ΔΟΚΙΜΗ ΑΛΦΑ',
          ['A'],
          [rent(OCT, [line('Former name', 12)])]
        )
      ]
    });
    expect(
      result.rows.map((r) => [
        r.expenseName,
        (r.billing || []).map((b) => b.status)
      ])
    ).toEqual([
      ['Insurance', ['notCharged']],
      ['Water', []]
    ]);
    expect(result.tenantTotal).toBe(12);
  });
});

describe('where nothing is said', () => {
  it('an OPEN month: nothing is said, whatever the rent holds', () => {
    const empty = sole([rent(DEC)], { term: DEC });
    expect(empty.rows).toHaveLength(1);
    expect(empty.rows[0]).not.toHaveProperty('billing');
    expect(empty.tenantTotal).toBe(50);
    const other = sole([rent(DEC, [line('Insurance', 45)])], { term: DEC });
    expect(other.rows[0]).not.toHaveProperty('billing');
    expect(other.tenantTotal).toBe(50);
    // the current month, not paid: still priced from the building
    const current = sole([rent(NOV)], { term: NOV });
    expect(current.rows[0]).not.toHaveProperty('billing');
    expect(current.tenantTotal).toBe(50);
  });

  it('a tenant with no rent for the month: no outcome', () => {
    const result = sole([rent(SEP, [])]);
    expect(result.rows[0]).not.toHaveProperty('billing');
    expect(result.tenantTotal).toBe(50);
  });

  it('a tenant who did not hold the apartment that month has no outcome', () => {
    const arrivedLater = tenantOf('t1', 'ΔΟΚΙΜΗ ΑΛΦΑ', ['A'], [rent(OCT)], {
      entry: '2026-11-01'
    });
    const result = page({
      units: [unit('A', { holder })],
      tenants: [arrivedLater]
    });
    expect(result.rows[0]).not.toHaveProperty('billing');
    expect(result.tenantTotal).toBe(50);
  });

  it('a share of a repair is not a live share', () => {
    const result = sole([rent(OCT)], {
      units: [
        unit('A', {
          holder,
          rows: [
            {
              _id: 'aaaaaaaaaaaaaaaaaaaa0001',
              term: OCT,
              amount: 20,
              description: 'Repair: roof',
              repairId: 'repair-1'
            }
          ]
        })
      ]
    });
    expect(
      result.rows.map((r) => [r.expenseId, r.billing?.[0]?.status])
    ).toEqual([
      ['ins', 'notCharged'],
      ['repair-1', undefined]
    ]);
    expect(result.tenantTotal).toBe(20);
  });

  it('a lease that is not monthly is not looked at', () => {
    const t = tenantOf('t1', 'ΔΟΚΙΜΗ ΑΛΦΑ', ['A'], [rent(OCT)]);
    const result = page({
      units: [unit('A', { holder })],
      tenants: [{ ...t, frequency: 'years' }]
    });
    expect(result.rows[0]).not.toHaveProperty('billing');
    expect(result.tenantTotal).toBe(50);
  });

  it('a row of the owner (nobody holds the apartment): as it was', () => {
    const result = page({
      units: [unit('A')],
      tenants: [tenantOf('t1', 'ΔΟΚΙΜΗ ΑΛΦΑ', ['A'], [rent(OCT)])]
    });
    expect(result.rows.map((r) => r.recipient)).toEqual(['owner']);
    expect(result.rows[0]).not.toHaveProperty('billing');
  });

  it('a share with a statement row of its own is read as a statement share, not as a live one', () => {
    // October's share was carried onto November's rent, which holds its line (with
    // the ids and the month it is for). October's own rent holds nothing of it.
    const result = sole(
      [
        rent(OCT),
        rent(NOV, [
          line('Insurance', 50, { ...withIds('A', 'ins'), forTerm: OCT })
        ])
      ],
      {
        units: [
          unit('A', {
            holder,
            rows: [statementRow(OCT, 50, 'ins', 'Insurance')]
          })
        ]
      }
    );
    expect(said(result)).toEqual([
      ['Insurance', 50, [['moved', NOV, 50, 'monthClosed']]]
    ]);
    expect(result.tenantTotal).toBe(0);
  });
});

describe('two tenants who held the apartment in the month', () => {
  const left = tenantOf(
    'left',
    'ΔΟΚΙΜΗ ΒΗΤΑ',
    ['A'],
    [rent(OCT, [line('Insurance', 50)])],
    {
      exit: '2026-10-15'
    }
  );
  const came = tenantOf('came', 'ΔΟΚΙΜΗ ΓΑΜΑ', ['A'], [rent(OCT)], {
    entry: '2026-10-16'
  });

  it('one outcome each: the one who was billed and the one who was not', () => {
    const result = page({
      units: [unit('A', { holder: { _id: 'came', name: 'ΔΟΚΙΜΗ ΓΑΜΑ' } })],
      tenants: [left, came]
    });
    expect(result.rows).toHaveLength(1);
    expect(
      result.rows[0].billing.map((b) => [
        b.tenantName,
        b.status,
        b.billedAmount
      ])
    ).toEqual([
      ['ΔΟΚΙΜΗ ΒΗΤΑ', 'billed', 50],
      ['ΔΟΚΙΜΗ ΓΑΜΑ', 'notCharged', null]
    ]);
    // what the month holds: the share was billed once
    expect(result.tenantTotal).toBe(50);
  });

  it('a tenant of the two with no rent for the month has no outcome', () => {
    const result = page({
      units: [unit('A', { holder: { _id: 'came', name: 'ΔΟΚΙΜΗ ΓΑΜΑ' } })],
      tenants: [left, { ...came, rents: [rent(SEP)] }]
    });
    // the one who left was billed at the amount shown, the other has no rent: nothing to say
    expect(result.rows[0]).not.toHaveProperty('billing');
    expect(result.tenantTotal).toBe(50);
  });
});
