/* eslint-env node */
import { dmy, euro, monthYear, num } from '../utils/greektext.js';

describe('greektext', () => {
  describe('euro', () => {
    it('writes an amount as the screens do: Greek separators, two decimals, a no-break space before €', () => {
      expect(euro(800)).toBe('800,00\u00a0€');
      expect(euro(1500000)).toBe('1.500.000,00\u00a0€');
      expect(euro(450.5)).toBe('450,50\u00a0€');
      expect(euro(0)).toBe('0,00\u00a0€');
    });

    it('takes a numeric string as the number it holds', () => {
      expect(euro('1234.5')).toBe('1.234,50\u00a0€');
    });
  });

  describe('num', () => {
    it('groups thousands with a dot and keeps at most the given decimals, none padded', () => {
      expect(num(1100, 2)).toBe('1.100');
      expect(num(1000.5, 2)).toBe('1.000,5');
      expect(num(120, 1)).toBe('120');
      expect(num(100.6, 1)).toBe('100,6');
    });

    it('rounds to the given number of decimals', () => {
      expect(num(100.66, 1)).toBe('100,7');
      expect(num(100.6, 0)).toBe('101');
    });
  });

  describe('dmy', () => {
    it('writes a date as DD/MM/YYYY', () => {
      expect(dmy(new Date('2026-03-01T00:00:00Z'))).toBe('01/03/2026');
      expect(dmy('2026-12-31')).toBe('31/12/2026');
      expect(dmy(Date.UTC(2026, 0, 9))).toBe('09/01/2026');
    });

    it('reads the date in UTC, as it is stored', () => {
      expect(dmy(new Date('2026-03-01T23:30:00Z'))).toBe('01/03/2026');
    });
  });

  describe('monthYear', () => {
    it('writes the nominative month and the year of a YYYYMMDDHH term', () => {
      expect(monthYear(2026070100)).toBe('Ιούλιος 2026');
      expect(monthYear('2026120100')).toBe('Δεκέμβριος 2026');
      expect(monthYear(2026010100)).toBe('Ιανουάριος 2026');
    });

    it('reads only the first six digits', () => {
      expect(monthYear('2026023100')).toBe('Φεβρουάριος 2026');
    });

    it('is empty for a term it cannot read', () => {
      expect(monthYear('x')).toBe('');
      expect(monthYear('')).toBe('');
      expect(monthYear(null)).toBe('');
      expect(monthYear(undefined)).toBe('');
      expect(monthYear(2026130100)).toBe('');
    });
  });
});
