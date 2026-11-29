/* eslint-env node */
import { jest } from '@jest/globals';
jest.mock('winston');
jest.mock('express-winston');

import { validateFiniteNumber, validateStringField, validateStringLength } from '../validators.js';

const MESSAGE = 'Μήνυμα.';

function thrown(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected the validator to throw');
}

function expectRefusal(fn, text) {
  const err = thrown(fn);
  expect(err.message).toBe(text);
  expect(err.statusCode).toBe(422);
}

describe('validator message option', () => {
  describe('validateFiniteNumber', () => {
    it('keeps the English refusals without message', () => {
      expectRefusal(() => validateFiniteNumber(100001, 'surface', { max: 100000 }), 'surface must be at most 100000');
      expectRefusal(() => validateFiniteNumber(-1, 'surface', { min: 0 }), 'surface must be at least 0');
    });

    it('says the caller\'s text for the min and the max refusals', () => {
      expectRefusal(() => validateFiniteNumber(100001, 'surface', { max: 100000, message: MESSAGE }), MESSAGE);
      expectRefusal(() => validateFiniteNumber(-1, 'surface', { min: 0, message: MESSAGE }), MESSAGE);
    });

    it('keeps «is required» and «must be a valid number» with message', () => {
      expectRefusal(() => validateFiniteNumber(null, 'surface', { required: true, message: MESSAGE }), 'surface is required');
      expectRefusal(() => validateFiniteNumber('', 'surface', { required: true, message: MESSAGE }), 'surface is required');
      expectRefusal(() => validateFiniteNumber('abc', 'surface', { min: 0, max: 10, message: MESSAGE }), 'surface must be a valid number');
      expectRefusal(() => validateFiniteNumber(Infinity, 'surface', { max: 10, message: MESSAGE }), 'surface must be a valid number');
    });

    it('returns the same value with or without message', () => {
      expect(validateFiniteNumber('42.5', 'surface', { min: 0, max: 100000 })).toBe(42.5);
      expect(validateFiniteNumber('42.5', 'surface', { min: 0, max: 100000, message: MESSAGE })).toBe(42.5);
      expect(validateFiniteNumber(0, 'surface', { min: 0, message: MESSAGE })).toBe(0);
      expect(validateFiniteNumber(100000, 'surface', { max: 100000, message: MESSAGE })).toBe(100000);
      expect(validateFiniteNumber(null, 'surface', { message: MESSAGE })).toBeUndefined();
    });
  });

  describe('validateStringLength', () => {
    it('keeps the English refusals without message', () => {
      expectRefusal(() => validateStringLength('abcdef', 5, 'x'), 'x must be at most 5 characters');
      expectRefusal(() => validateStringLength('a', 100, 'x', { minLength: 2 }), 'x must be at least 2 characters');
    });

    it('says the caller\'s text for the minLength and the maxLength refusals', () => {
      expectRefusal(() => validateStringLength('abcdef', 5, 'x', { message: MESSAGE }), MESSAGE);
      expectRefusal(() => validateStringLength('a', 100, 'x', { minLength: 2, message: MESSAGE }), MESSAGE);
    });

    it('keeps «is required» and «must be a string» with message', () => {
      expectRefusal(() => validateStringLength(null, 5, 'x', { required: true, message: MESSAGE }), 'x is required');
      expectRefusal(() => validateStringLength('', 5, 'x', { required: true, minLength: 2, message: MESSAGE }), 'x is required');
      expectRefusal(() => validateStringLength(12345, 5, 'x', { minLength: 2, message: MESSAGE }), 'x must be a string');
      expectRefusal(() => validateStringLength(['a'], 5, 'x', { message: MESSAGE }), 'x must be a string');
    });

    it('returns the same value with or without message', () => {
      expect(validateStringLength('abc', 5, 'x', { minLength: 2 })).toBe('abc');
      expect(validateStringLength('abc', 5, 'x', { minLength: 2, message: MESSAGE })).toBe('abc');
      expect(validateStringLength('abcde', 5, 'x', { message: MESSAGE })).toBe('abcde');
      expect(validateStringLength('', 5, 'x', { message: MESSAGE })).toBeUndefined();
    });
  });

  describe('validateStringField', () => {
    it('keeps the English refusals without message', () => {
      expectRefusal(() => validateStringField('abcd', 'name', { max: 3 }), 'name must be at most 3 characters');
      expectRefusal(() => validateStringField('a', 'name', { min: 2 }), 'name must be at least 2 characters');
      expectRefusal(() => validateStringField(' ', 'name', { min: 1 }), 'name must be at least 1 character');
    });

    it('says the caller\'s text for the min and the max refusals', () => {
      expectRefusal(() => validateStringField('abcd', 'name', { max: 3, message: MESSAGE }), MESSAGE);
      expectRefusal(() => validateStringField('a', 'name', { min: 2, message: MESSAGE }), MESSAGE);
      expectRefusal(() => validateStringField(' ', 'name', { min: 1, message: MESSAGE }), MESSAGE);
    });

    it('keeps «is required» and «must be a string» with message', () => {
      expectRefusal(() => validateStringField(null, 'name', { required: true, message: MESSAGE }), 'name is required');
      expectRefusal(() => validateStringField('   ', 'name', { required: true, message: MESSAGE }), 'name is required');
      expectRefusal(() => validateStringField(12, 'name', { min: 2, max: 3, message: MESSAGE }), 'name must be a string');
      expectRefusal(() => validateStringField({}, 'name', { max: 3, message: MESSAGE }), 'name must be a string');
    });

    it('returns the same value with or without message', () => {
      expect(validateStringField('  abc ', 'name', { min: 2, max: 6 })).toBe('abc');
      expect(validateStringField('  abc ', 'name', { min: 2, max: 6, message: MESSAGE })).toBe('abc');
      expect(validateStringField(undefined, 'name', { max: 3, message: MESSAGE })).toBeUndefined();
    });
  });
});
