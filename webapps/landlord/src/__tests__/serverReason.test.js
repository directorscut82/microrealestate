// A reason the server gives in Greek is shown; English validation text is not.
// (The unit window's cases are in unitRemoval.test.js; these are the callers that
// accept other answers than 422, and the three places of 2026-11-29 that print a
// text the app already had.)
import fs from 'fs';
import path from 'path';
import { greekReasonOf } from '../utils/serverReason';

const refusal = (status, message) => ({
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
      greekReasonOf(refusal(413, 'File too large'), { statuses: [413, 422] })
    ).toBeNull();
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
