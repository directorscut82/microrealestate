/* eslint-env node, jest */
/**
 * FIRSTDAY: the shared helper of the tests that need «this month» as the product reads it
 * (fixtures/orgMonth.js: the organisation's wall clock, zone ORG_TIMEZONE, default
 * Europe/Athens). In the first hours of a 1st the server's UTC month is still the last one:
 * the helper must say the organisation's. References: literal instants and the months an
 * Athenian calendar gives them. Synthetic.
 */
import { jest } from '@jest/globals';
import { orgMonthStart, orgNowUtc } from './fixtures/orgMonth.js';

afterEach(() => jest.useRealTimers());
const at = (iso) => jest.useFakeTimers({ now: new Date(iso) });

describe('orgMonthStart: the organisation’s month, not the server’s', () => {
  it.each([
    ['2027-01-31T21:30:00Z', '2027-01-01', 'Sunday 31/01/2027 23:30 in Athens'],
    ['2027-01-31T22:30:00Z', '2027-02-01', '01/02/2027 00:30 in Athens (UTC still 31/01)'],
    ['2027-02-28T22:30:00Z', '2027-03-01', '01/03/2027 00:30 in Athens'],
    ['2027-06-30T23:30:00Z', '2027-07-01', '01/07/2027 02:30 in Athens, summer time (UTC still 30/06)'],
    ['2027-12-31T22:30:00Z', '2028-01-01', '01/01/2028 00:30 in Athens'],
    ['2028-02-29T10:00:00Z', '2028-02-01', '29/02/2028 12:00 in Athens'],
    ['2027-06-15T09:00:00Z', '2027-06-01', '15/06/2027 12:00 in Athens']
  ])('at %s: %s (%s)', (instant, first) => {
    at(instant);
    expect(orgMonthStart().format('YYYY-MM-DD HH:mm')).toBe(`${first} 00:00`);
  });
  it('orgNowUtc: the Athenian wall clock, written as a UTC moment', () => {
    at('2027-06-30T23:30:00Z');
    expect(orgNowUtc().format('YYYY-MM-DD HH:mm')).toBe('2027-07-01 02:30');
    at('2027-01-31T22:30:00Z');
    expect(orgNowUtc().format('YYYY-MM-DD HH:mm')).toBe('2027-02-01 00:30');
  });
});
