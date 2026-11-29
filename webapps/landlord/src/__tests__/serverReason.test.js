// A reason the server gives is shown when the server SAYS it wrote it in Greek (the
// body carries el: true); nothing else is shown, whatever letters it holds.
// (The unit window's cases are in unitRemoval.test.js; these are the callers that
// accept other answers than 422, and the three places of 2026-11-29 that print a
// text the app already had.)
import fs from 'fs';
import path from 'path';
import { greekReasonOf, markedText } from '../utils/serverReason';

// the answer of a refusal the server wrote in Greek: its error body carries el: true
const refusal = (status, message) => ({
  response: { status, data: { message, el: true } }
});
// the answer of any other error: no mark
const unmarked = (status, message) => ({
  response: { status, data: { message } }
});
const read = (...parts) =>
  fs.readFileSync(path.join(__dirname, '..', ...parts), 'utf8');

describe('which answers a caller accepts a reason from', () => {
  const tooBig =
    'Ο συνολικός όγκος των αρχείων υπερβαίνει τα 45MB. Ανεβάστε λιγότερα αρχεία τη φορά.';

  it('422 only, unless the caller names others', () => {
    expect(greekReasonOf(refusal(413, tooBig))).toBeNull();
    expect(greekReasonOf(refusal(413, tooBig), { statuses: [413, 422] })).toBe(
      tooBig
    );
    expect(
      greekReasonOf(refusal(404, 'Ο λογαριασμός δεν βρέθηκε'), {
        statuses: [404, 422]
      })
    ).toBe('Ο λογαριασμός δεν βρέθηκε');
  });

  it('never from a 500, whose text can carry a technical tail', () => {
    expect(
      greekReasonOf(
        refusal(500, 'Αποτυχία αποθήκευσης: E11000 duplicate key'),
        {
          statuses: [404, 422]
        }
      )
    ).toBeNull();
  });

  it('English stays out, whatever the status', () => {
    expect(
      greekReasonOf(unmarked(413, 'File too large'), { statuses: [413, 422] })
    ).toBeNull();
  });
});

describe('only the mark makes a server text printable', () => {
  const greek = 'Το ακίνητο είναι μισθωμένο.';

  it('Greek text WITHOUT the mark is not shown', () => {
    expect(greekReasonOf(unmarked(422, greek))).toBeNull();
    expect(
      greekReasonOf({ response: { status: 422, data: { message: greek, el: false } } })
    ).toBeNull();
    expect(
      greekReasonOf({ response: { status: 422, data: { error: greek } } })
    ).toBeNull();
  });

  it('English that quotes Greek is not shown, marked false or absent', () => {
    expect(greekReasonOf(unmarked(422, 'Invalid category: Α'))).toBeNull();
    expect(
      greekReasonOf({
        response: {
          status: 422,
          data: { message: 'Invalid category: Α', el: false }
        }
      })
    ).toBeNull();
    expect(
      greekReasonOf(
        unmarked(
          422,
          'Bill validation failed: ocrText: Cast to string failed for value "ΔΟΚΙΜΗ"'
        )
      )
    ).toBeNull();
  });

  it('only the boolean true is a mark', () => {
    for (const el of ['true', 1, {}, [], 'el']) {
      expect(
        greekReasonOf({
          response: { status: 422, data: { message: greek, el } }
        })
      ).toBeNull();
    }
  });

  it('marked + an allowed status → the text, from message or from error', () => {
    expect(greekReasonOf(refusal(422, greek))).toBe(greek);
    expect(
      greekReasonOf({
        response: { status: 422, data: { error: greek, el: true } }
      })
    ).toBe(greek);
  });

  it('marked + a status the caller did not allow → null', () => {
    expect(greekReasonOf(refusal(409, greek))).toBeNull();
    expect(greekReasonOf(refusal(404, greek))).toBeNull();
    expect(greekReasonOf(refusal(422, greek), { statuses: [404] })).toBeNull();
  });

  it('a marked 500 is shown only where 500 is allowed', () => {
    expect(greekReasonOf(refusal(500, greek))).toBeNull();
    expect(greekReasonOf(refusal(500, greek), { statuses: [500] })).toBe(greek);
  });

  it('a marked body with no text, or a body that is no object, is null', () => {
    expect(greekReasonOf(refusal(422, ''))).toBeNull();
    expect(greekReasonOf(refusal(422, undefined))).toBeNull();
    expect(greekReasonOf({ response: { status: 422, data: greek } })).toBeNull();
    expect(greekReasonOf({ response: { status: 422, data: null } })).toBeNull();
    expect(greekReasonOf({ response: { status: 422 } })).toBeNull();
    expect(greekReasonOf(new Error('Network Error'))).toBeNull();
    expect(greekReasonOf(undefined)).toBeNull();
  });
});

describe('markedText: the text of a per-file result the server marked', () => {
  it('is the entry\'s error when el is true', () => {
    expect(markedText({ error: 'Κείμενο.', el: true })).toBe('Κείμενο.');
    expect(markedText({ saveFailed: true, status: 404, error: 'Κείμενο.', el: true })).toBe(
      'Κείμενο.'
    );
  });

  it('is null without the mark, whatever the text', () => {
    expect(markedText({ error: 'Κείμενο.' })).toBeNull();
    expect(markedText({ error: 'Κείμενο.', el: false })).toBeNull();
    expect(markedText({ error: 'Κείμενο.', el: 'true' })).toBeNull();
    expect(markedText({ error: 'Κείμενο.', el: 1 })).toBeNull();
    expect(
      markedText({ error: 'Bill validation failed: ocrText: Cast to string failed' })
    ).toBeNull();
  });

  it('is null for a marked entry with no usable text', () => {
    expect(markedText({ error: '', el: true })).toBeNull();
    expect(markedText({ el: true })).toBeNull();
    expect(markedText({ error: 42, el: true })).toBeNull();
    expect(markedText({ error: null, el: true })).toBeNull();
  });

  it('is null for what is no entry', () => {
    expect(markedText(null)).toBeNull();
    expect(markedText(undefined)).toBeNull();
    expect(markedText('Κείμενο.')).toBeNull();
    expect(markedText(42)).toBeNull();
  });
});

describe('texts the app already had, now printed where they belong', () => {
  it('the receipts window shows the server’s Greek reason before its own generic line', () => {
    const source = read('components', 'buildings', 'PaymentReceiptDialog.js');
    expect(source).toMatch(
      /greekReasonOf\(error, \{ statuses: \[413, 422\] \}\) \|\|\s+t\('Failed to parse payment receipts'\)/
    );
    expect(source).toMatch(
      /greekReasonOf\(error, \{ statuses: \[404, 422\] \}\) \|\|\s+t\('Failed to confirm payment'\)/
    );
  });

  it('a tenant saved in another window meanwhile is said so on the edit page', () => {
    const source = read('pages', '[organization]', 'tenants', '[id].js');
    const edit = source.slice(
      source.indexOf('if (data._id) {'),
      source.indexOf('} else {', source.indexOf('if (data._id) {'))
    );
    expect(edit).toContain('case 409:');
    expect(edit).toContain(
      "'This tenant was changed by another window. Reload the page and try again.'"
    );
  });

  it('the contract forms pass their own messages through the translations', () => {
    for (const file of ['LeaseForm.js', 'NewLeaseDialog.js']) {
      const source = read('components', 'organization', 'lease', file);
      expect([
        file,
        source.includes('{t(errors.numberOfTerms.message)}')
      ]).toEqual([file, true]);
      expect([file, source.includes('{t(errors.name.message)}')]).toEqual([
        file,
        true
      ]);
      expect([
        file,
        /\{errors\.\w+\.message\}/.test(
          source.replace(/\{errors\.timeRange\.message\}/g, '')
        )
      ]).toEqual([file, false]);
    }
    const el = JSON.parse(read('..', 'locales', 'el', 'common.json'));
    expect(el['Must be at least 1']).toBe('Πρέπει να είναι τουλάχιστον 1');
    expect(el['Must be 1000 or less']).toBe('Πρέπει να είναι 1000 ή λιγότερο');
  });
});
