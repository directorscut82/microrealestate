/**
 * Slice 2e — what the bill→saveMonthlyStatement bridge posts.
 *
 * saveMonthlyStatement replaces the rows of the expenses it is sent and keeps every other
 * row of the month. The bridge used to resend EVERY expense of the month with the bill
 * (from when the save stripped the whole month), so a bill on one expense split the
 * others again by today's method (STATEMENT, 26/12/2026, B8: 40 / 35 / 25 → 33,33 each
 * after a method change). It now posts the bill's expense alone; buildStatementEntries is
 * the pure function that assembles that entry. The month's figure of an expense as the
 * building holds it (monthFigureOf) is read from the same rows as before.
 */
import { jest } from '@jest/globals';

// billmanager imports @microrealestate/common (Collections/Service) + axios at
// module load; mock common so the import doesn't touch mongoose/redis. We only
// exercise the pure buildStatementEntries, which uses none of it.
jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: { Building: {}, Bill: {} },
  Service: { getInstance: () => ({}) },
  // Crypto is reached transitively: billmanager → billstorage → common.Crypto
  // (Slice 5 B2 archival). The mock must export every symbol the import chain
  // pulls, or the module link fails ("does not provide an export named ...").
  Crypto: { encrypt: (v) => v, decrypt: (v) => v },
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
  logger: { error() {}, debug() {}, warn() {}, info() {} },
  ServiceError: class ServiceError extends Error {
    constructor(message, code) {
      super(message);
      this.statusCode = code;
    }
  }
}));

const { buildStatementEntries, legacyChargedOf, monthChargeOf, monthFigureOf } =
  await import('../managers/billmanager.js');

const TERM = 2026070100;

// A building with TWO existing variable charges for the term (Νερό, Ρεύμα),
// each materialised per-unit with inputAmount = the landlord-typed full figure.
const buildingWithTwoCharges = () => ({
  units: [
    {
      propertyId: 'p1',
      monthlyCharges: [
        {
          expenseId: 'water',
          term: TERM,
          amount: 25,
          inputAmount: 50,
          description: 'Νερό'
        },
        {
          expenseId: 'power',
          term: TERM,
          amount: 40,
          inputAmount: 80,
          description: 'Ρεύμα'
        }
      ]
    },
    {
      propertyId: 'p2',
      monthlyCharges: [
        {
          expenseId: 'water',
          term: TERM,
          amount: 25,
          inputAmount: 50,
          description: 'Νερό'
        },
        {
          expenseId: 'power',
          term: TERM,
          amount: 40,
          inputAmount: 80,
          description: 'Ρεύμα'
        }
      ]
    }
  ]
});

describe('buildStatementEntries — the bill’s expense only (STATEMENT; was C6/C7 «resend every sibling»)', () => {
  it('a bill on a 3rd expense: its entry alone, the month’s 2 other charges are not sent (the save keeps them)', () => {
    expect(
      buildStatementEntries(buildingWithTwoCharges(), 'elevator', 120, 'Ασανσέρ', TERM)
    ).toEqual([{ expenseId: 'elevator', amount: 120, description: 'Ασανσέρ' }]);
  });

  it('a bill on an expense that already has a term charge: one entry, the new figure', () => {
    expect(
      buildStatementEntries(buildingWithTwoCharges(), 'water', 75, 'Νερό (updated)', TERM)
    ).toEqual([{ expenseId: 'water', amount: 75, description: 'Νερό (updated)' }]);
  });

  it('an empty building: the bill entry', () => {
    expect(buildStatementEntries({ units: [] }, 'solo', 42, 'Solo', TERM)).toEqual([
      { expenseId: 'solo', amount: 42, description: 'Solo' }
    ]);
  });

  // H1 — repair charges carry repairId + expenseId=null; they are never echoed as
  // {expenseId:'null'} (which 422s saveMonthlyStatement).
  it('H1: a repair charge of the month is never sent', () => {
    const b = {
      units: [
        {
          propertyId: 'p1',
          monthlyCharges: [
            { expenseId: 'water', term: TERM, amount: 25, inputAmount: 50 },
            {
              expenseId: null,
              repairId: 'r1',
              term: TERM,
              amount: 70,
              description: 'Επισκευή'
            }
          ]
        }
      ]
    };
    expect(buildStatementEntries(b, 'power', 35, 'Ρεύμα', TERM)).toEqual([
      { expenseId: 'power', amount: 35, description: 'Ρεύμα' }
    ]);
  });
});

// What the building's rows give as an expense's figure for the month (monthFigureOf: the
// bill paths read it back after the save, and the bill deletion takes its name from it).
// These held for buildStatementEntries' siblings before; the rows are read the same way.
describe('monthFigureOf — the month’s figure of an expense from its rows', () => {
  it('uses inputAmount (full figure), never the per-unit slice, once per expense', () => {
    expect(monthFigureOf(buildingWithTwoCharges(), 'water', TERM)).toBe(50); // NOT 25, NOT 100
    expect(monthFigureOf(buildingWithTwoCharges(), 'power', TERM)).toBe(80);
  });

  it('ignores charges from OTHER terms', () => {
    const b = {
      units: [
        {
          propertyId: 'p1',
          monthlyCharges: [
            { expenseId: 'water', term: TERM, amount: 25, inputAmount: 50 },
            { expenseId: 'old', term: 2026060100, amount: 99, inputAmount: 99 }
          ]
        }
      ]
    };
    expect(monthFigureOf(b, 'old', TERM)).toBeNull(); // 'old' (June) excluded
    expect(monthFigureOf(b, 'old', 2026060100)).toBe(99);
  });

  it('falls back to amount when inputAmount is absent (fixed expense)', () => {
    const b = {
      units: [
        {
          propertyId: 'p1',
          monthlyCharges: [{ expenseId: 'fix', term: TERM, amount: 30 }] // no inputAmount
        }
      ]
    };
    expect(monthFigureOf(b, 'fix', TERM)).toBe(30);
  });

  it('H1: a repair row (expenseId null / repairId set) is no expense’s figure', () => {
    const b = {
      units: [
        {
          propertyId: 'p1',
          monthlyCharges: [
            { expenseId: null, repairId: 'r1', term: TERM, amount: 70, description: 'Επισκευή' }
          ]
        }
      ]
    };
    expect(monthFigureOf(b, 'null', TERM)).toBeNull();
  });

  // M1 — a legacy row with NO inputAmount, materialised per-unit across N units, gives the
  // FULL figure by summing shares — not one unit's per-unit slice.
  it('M1: legacy null-inputAmount rows give the full amount by summing shares', () => {
    const b = {
      units: [
        { propertyId: 'p1', monthlyCharges: [{ expenseId: 'water', term: TERM, amount: 25 }] },
        { propertyId: 'p2', monthlyCharges: [{ expenseId: 'water', term: TERM, amount: 25 }] }
      ]
    };
    expect(monthFigureOf(b, 'water', TERM)).toBe(50); // 25+25 summed — NOT 25
  });

  it('M1: inputAmount wins over share-sum when present', () => {
    const b = {
      units: [
        {
          propertyId: 'p1',
          monthlyCharges: [{ expenseId: 'water', term: TERM, amount: 25, inputAmount: 50 }]
        },
        {
          propertyId: 'p2',
          monthlyCharges: [{ expenseId: 'water', term: TERM, amount: 25, inputAmount: 50 }]
        }
      ]
    };
    expect(monthFigureOf(b, 'water', TERM)).toBe(50); // inputAmount, not 100
  });

  // O6 — a LEGACY thousandths row (no inputAmount) gives the FULL figure by scaling the
  // managed-units shareSum up by total/managed thousandths.
  it('O6: legacy thousandths row scales shareSum up by the unmanaged ratio', () => {
    const b = {
      // managed unit A holds 750‰, unmanaged unit B holds 250‰.
      units: [
        {
          propertyId: 'pA',
          generalThousandths: 750,
          monthlyCharges: [{ expenseId: 'gen', term: TERM, amount: 75 }]
        },
        { generalThousandths: 250 }
      ],
      expenses: [{ _id: 'gen', name: 'Γενικά', allocationMethod: 'general_thousandths' }]
    };
    expect(monthFigureOf(b, 'gen', TERM)).toBe(100); // 75 × (1000/750)
  });

  it('O6: thousandths row with inputAmount uses it verbatim (no scaling)', () => {
    const b = {
      units: [
        {
          propertyId: 'pA',
          generalThousandths: 750,
          monthlyCharges: [{ expenseId: 'gen', term: TERM, amount: 75, inputAmount: 100 }]
        },
        { generalThousandths: 250 }
      ],
      expenses: [{ _id: 'gen', name: 'Γενικά', allocationMethod: 'general_thousandths' }]
    };
    expect(monthFigureOf(b, 'gen', TERM)).toBe(100);
  });

  it('O6: all thousandths on managed units → shareSum unchanged (no false scale-up)', () => {
    const b = {
      units: [
        {
          propertyId: 'pA',
          generalThousandths: 1000,
          monthlyCharges: [{ expenseId: 'gen', term: TERM, amount: 100 }]
        }
      ],
      expenses: [{ _id: 'gen', name: 'Γενικά', allocationMethod: 'general_thousandths' }]
    };
    expect(monthFigureOf(b, 'gen', TERM)).toBe(100);
  });
});

// TWOBILLS (2026-12) — a month may hold several bills of one expense. The bridge is then
// given the SUM of what the month's bills charged (monthChargeOf, from the bills), and
// buildStatementEntries still REPLACES the expense's entry with the figure it is given:
// one entry per expense, the sum — never «the figure that is there plus this one».
describe('TWOBILLS — the figure the bridge sends is the sum of the month’s bills', () => {
  it('two charged bills: the sum and the number of bills in it', () => {
    expect(
      monthChargeOf([{ chargedAmount: 120 }, { chargedAmount: 60 }])
    ).toEqual({ sum: 180, count: 2, stored: 2 });
  });

  it('a bill recorded with the charge off (0) adds nothing and is not counted', () => {
    expect(
      monthChargeOf([{ chargedAmount: 120 }, { chargedAmount: 0 }, { chargedAmount: 30 }])
    ).toEqual({ sum: 150, count: 2, stored: 3 });
  });

  it('the contributions are added as they are (the statement route rounds, as always)', () => {
    expect(monthChargeOf([{ chargedAmount: 0.1 }, { chargedAmount: 0.2 }]).sum).toBe(0.3);
    expect(monthChargeOf([{ chargedAmount: 0.004 }, { chargedAmount: 0.004 }])).toEqual({
      sum: 0.008,
      count: 2,
      stored: 2
    });
    expect(monthChargeOf([{ chargedAmount: 0.005 }]).sum).toBe(0.005);
  });

  it('the sum replaces the expense’s entry: one entry, the sum', () => {
    const { sum } = monthChargeOf([{ chargedAmount: 50 }, { chargedAmount: 25 }]);
    const entries = buildStatementEntries(buildingWithTwoCharges(), 'water', sum, 'Νερό', TERM);
    expect(entries.filter((e) => e.expenseId === 'water')).toEqual([
      { expenseId: 'water', amount: 75, description: 'Νερό' }
    ]);
    // STATEMENT: the month's other expense is no longer sent (the save keeps its rows)
    expect(entries.find((e) => e.expenseId === 'power')).toBeUndefined();
  });

  it('the month’s figure of an expense as the building holds it (inputAmount), else none', () => {
    expect(monthFigureOf(buildingWithTwoCharges(), 'water', TERM)).toBe(50);
    expect(monthFigureOf(buildingWithTwoCharges(), 'elevator', TERM)).toBeNull();
    expect(monthFigureOf(buildingWithTwoCharges(), 'water', 2026060100)).toBeNull();
  });

  it('a bill stored before the change counts only when the figure IS its amount, to the cent', () => {
    expect(legacyChargedOf({ totalAmount: 120 }, 120)).toBe(120);
    expect(legacyChargedOf({ totalAmount: 120 }, 100)).toBe(0);
    expect(legacyChargedOf({ totalAmount: 120 }, 120.01)).toBe(0);
    expect(legacyChargedOf({ totalAmount: 120 }, null)).toBe(0);
    expect(legacyChargedOf({ totalAmount: 120, chargeableAmount: 50 }, 50)).toBe(50);
    expect(legacyChargedOf({ totalAmount: 120, chargeableAmount: 50 }, 120)).toBe(0);
  });
});
