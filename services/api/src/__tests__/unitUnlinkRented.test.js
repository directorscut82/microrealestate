// A unit is not taken away from an apartment that a tenant rents (owner's decision,
// 2026-11-28).
//
// In «Επεξεργασία Μονάδας», setting a rented unit to «(χωρίς σύνδεση)» saved with no
// warning. The engine bills the building's charges through the unit, so that tenant's
// lines stopped, his share was charged to nobody (the other units kept their own
// shares: 30 € of water divided by three, 10 € charged to no one) and nothing said so.
// updateUnit now refuses with «Το ακίνητο είναι μισθωμένο. Η αποσύνδεση θα σταματούσε
// τις χρεώσεις του ενοικιαστή για το κτίριο.»
//
// What decides is _rentedFromTermOn: rented in the current month OR in a later one.
// A lease that begins next month is «rented» for this purpose (its charges would stop
// from its first month); a lease that has ended is not.
import { beforeAll, describe, expect, it } from '@jest/globals';

let rented;

beforeAll(async () => {
  ({ _rentedFromTermOn: rented } = await import(
    '../managers/buildingmanager.js'
  ));
});

const NOV = 2026110100;
const lease = (beginDate, endDate, more = {}) => ({
  beginDate,
  endDate,
  properties: [{ propertyId: 'p1' }],
  ...more
});

describe('is the apartment rented now or later', () => {
  it('a tenant who is there this month: yes', () => {
    expect(rented([lease('2026-03-01', '2027-02-28')], 'p1', NOV)).toBe(true);
  });

  it('a lease whose last month is this month: yes', () => {
    expect(rented([lease('2025-12-01', '2026-11-30')], 'p1', NOV)).toBe(true);
  });

  it('a lease that begins next month: yes, its charges would stop from its first month', () => {
    expect(rented([lease('2026-12-01', '2027-11-30')], 'p1', NOV)).toBe(true);
  });

  it('a lease that ended last month: no', () => {
    expect(rented([lease('2025-11-01', '2026-10-31')], 'p1', NOV)).toBe(false);
  });

  it('a lease terminated last month, though its end date is later: no', () => {
    expect(
      rented(
        [lease('2026-01-01', '2027-12-31', { terminationDate: '2026-10-15' })],
        'p1',
        NOV
      )
    ).toBe(false);
  });

  it('a tenant who moved out of THIS apartment last month and keeps another: no', () => {
    const row = {
      beginDate: '2026-01-01',
      endDate: '2027-12-31',
      properties: [
        { propertyId: 'p1', exitDate: '2026-10-31' },
        { propertyId: 'p2' }
      ]
    };
    expect(rented([row], 'p1', NOV)).toBe(false);
    expect(rented([row], 'p2', NOV)).toBe(true);
  });

  it('a tenant of another apartment: no', () => {
    expect(
      rented(
        [
          {
            beginDate: '2026-01-01',
            endDate: '2027-12-31',
            properties: [{ propertyId: 'p9' }]
          }
        ],
        'p1',
        NOV
      )
    ).toBe(false);
  });

  it('a tenancy with no end date is open-ended: yes', () => {
    expect(rented([lease('2020-01-01', null)], 'p1', NOV)).toBe(true);
  });

  it('nobody: no', () => {
    expect(rented([], 'p1', NOV)).toBe(false);
    expect(rented(null, 'p1', NOV)).toBe(false);
  });
});
