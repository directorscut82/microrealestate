// An apartment with no postal code must stay editable (2026-11-28).
//
// Two apartments of the real organisation came from an Ε9 import with an empty postal
// code. The edit page posts the whole document back, the empty code included, and
// update() refused every save of them with «address.zipCode must be 5 digits»: the
// shared format check treated EMPTY as a wrong format, while the page's own rule says
// the field is optional. (The comment on add() says an import always carries the
// address; these two did not.)
//
// What is pinned here:
//   - an empty code is not a format error; a filled one is still five digits;
//   - a property that never had a code is saved without one;
//   - a code that is stored cannot be blanked by an edit (why update() looks at the
//     address at all: a property created cleanly must not lose it afterwards).
// add() is not touched: it requires a code before it reaches the format check.
import { beforeAll, describe, expect, it } from '@jest/globals';

let formats;
let blanks;

beforeAll(async () => {
  ({ _validatePropertyFormats: formats, _blanksStoredZipCode: blanks } =
    await import('../managers/propertymanager.js'));
}, 60_000);

describe('the postal code of a property that is edited', () => {
  it('an empty one is not a format error', () => {
    for (const zipCode of ['', '   ', null]) {
      expect(() => formats({ address: { zipCode } })).not.toThrow();
    }
  });

  it('one that is filled must be five digits', () => {
    for (const zipCode of ['1234', '123456', '12 345', 'ABCDE']) {
      expect(() => formats({ address: { zipCode } })).toThrow(
        'address.zipCode must be 5 digits'
      );
    }
    expect(() => formats({ address: { zipCode: '11527' } })).not.toThrow();
    expect(() => formats({ address: { zipCode: ' 11527 ' } })).not.toThrow();
  });

  it('a property that never had one is saved without one', () => {
    const edit = { address: { zipCode: '' } };
    expect(blanks(edit, { address: { zipCode: '' } })).toBe(false);
    expect(blanks(edit, { address: {} })).toBe(false);
    expect(blanks(edit, {})).toBe(false);
    expect(blanks(edit, null)).toBe(false);
  });

  it('a stored one cannot be blanked by an edit', () => {
    const stored = { address: { zipCode: '11527' } };
    expect(blanks({ address: { zipCode: '' } }, stored)).toBe(true);
    expect(blanks({ address: { zipCode: '  ' } }, stored)).toBe(true);
    expect(blanks({ address: { zipCode: null } }, stored)).toBe(true);
  });

  it('an edit that sends no code, or another code, blanks nothing', () => {
    const stored = { address: { zipCode: '11527' } };
    expect(blanks({}, stored)).toBe(false);
    expect(blanks({ address: { street1: 'ΟΔΟΣ ΑΛΦΑ 1' } }, stored)).toBe(false);
    expect(blanks({ address: { zipCode: '10434' } }, stored)).toBe(false);
  });
});
