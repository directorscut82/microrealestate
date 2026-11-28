// A repair that charges tenants cannot be put on a month that has ended (the owner's
// rule of 2026-11-22; the sentence is his).
//
// A month that is over is closed for every tenant: nothing is added to its rent. A
// repair placed there was saved, the window said «Η επισκευή προστέθηκε», and the
// tenants' shares reached no rent in any month; when a tenant had paid that month the
// server refused in English and the window read «Κάτι πήγε στραβά». The form now
// refuses, under «Μήνας Χρέωσης», before anything is sent.
import fs from 'fs';
import path from 'path';
import { chargesTenants, landsOnAClosedMonth } from '../utils/repairMonth';
import { termMonthYearNominative } from '../utils/greekMonths';

const NOW = '2026110100';
const repair = (more = {}) => ({
  status: 'completed',
  chargeableTo: 'tenants',
  actualCost: 300,
  chargeTerm: '2026100100',
  ...more
});
const lands = (next, stored = null) =>
  landsOnAClosedMonth(next, { currentTerm: NOW, stored });

describe('does a repair put money on tenants', () => {
  it('a repair for the tenants, or split with a tenant part, with a cost and a month: yes', () => {
    expect(chargesTenants(repair())).toBe(true);
    expect(
      chargesTenants(
        repair({ chargeableTo: 'split', tenantSharePercentage: 40 })
      )
    ).toBe(true);
    expect(chargesTenants(repair({ actualCost: '', estimatedCost: 120 }))).toBe(
      true
    );
  });

  it('an owners’ repair, a split at 0 %, no cost, no month, or a cancelled one: no', () => {
    expect(chargesTenants(repair({ chargeableTo: 'owners' }))).toBe(false);
    expect(
      chargesTenants(
        repair({ chargeableTo: 'split', tenantSharePercentage: 0 })
      )
    ).toBe(false);
    expect(
      chargesTenants(
        repair({ chargeableTo: 'split', tenantSharePercentage: '' })
      )
    ).toBe(false);
    expect(chargesTenants(repair({ actualCost: 0, estimatedCost: 0 }))).toBe(
      false
    );
    expect(chargesTenants(repair({ chargeTerm: '' }))).toBe(false);
    expect(chargesTenants(repair({ status: 'cancelled' }))).toBe(false);
    expect(chargesTenants(null)).toBe(false);
  });
});

describe('a repair placed on a month that has ended', () => {
  it('a new repair for the tenants on last month is refused', () => {
    expect(lands(repair())).toBe(true);
    expect(lands(repair({ chargeTerm: '2025110100' }))).toBe(true);
  });

  it('this month and later months are accepted', () => {
    expect(lands(repair({ chargeTerm: '2026110100' }))).toBe(false);
    expect(lands(repair({ chargeTerm: '2026120100' }))).toBe(false);
    expect(lands(repair({ chargeTerm: 2027010100 }))).toBe(false);
  });

  it('an owners’ repair may still be backdated', () => {
    expect(lands(repair({ chargeableTo: 'owners' }))).toBe(false);
    expect(
      lands(repair({ chargeableTo: 'split', tenantSharePercentage: 0 }))
    ).toBe(false);
  });

  it('an edit that leaves a past month where it was is accepted: a title, a status, a cost', () => {
    const stored = repair({ chargeTerm: 2026100100 });
    expect(lands(repair({ title: 'other' }), stored)).toBe(false);
    expect(lands(repair({ actualCost: 600 }), stored)).toBe(false);
  });

  it('an edit that MOVES the repair to another month that has ended is refused', () => {
    const stored = repair({ chargeTerm: 2026110100 });
    expect(lands(repair({ chargeTerm: '2026100100' }), stored)).toBe(true);
    expect(
      lands(
        repair({ chargeTerm: '2026090100' }),
        repair({ chargeTerm: 2026100100 })
      )
    ).toBe(true);
  });

  it('an edit that turns an owners’ repair of a past month into a tenants’ one is refused', () => {
    const stored = repair({ chargeableTo: 'owners', chargeTerm: 2026100100 });
    expect(lands(repair(), stored)).toBe(true);
    expect(
      lands(
        repair(),
        repair({ actualCost: 0, estimatedCost: 0, chargeTerm: 2026100100 })
      )
    ).toBe(true);
  });
});

describe('the sentence under «Μήνας Χρέωσης»', () => {
  const KEY =
    'The month {{month}} is closed for the tenants. Choose the current month or a later one.';
  const dict = Object.fromEntries(
    ['el', 'en', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR'].map((lang) => [
      lang,
      JSON.parse(
        fs.readFileSync(
          path.join(__dirname, '..', '..', 'locales', lang, 'common.json'),
          'utf8'
        )
      )
    ])
  );

  it('is the Greek the owner approved, with the month in the nominative', () => {
    expect(dict.el[KEY]).toBe(
      'Ο {{month}} έχει κλείσει για τους ενοικιαστές. Διαλέξτε τον τρέχοντα ή έναν επόμενο μήνα.'
    );
    expect(
      dict.el[KEY].replace(
        '{{month}}',
        termMonthYearNominative('2026100100', 'el')
      )
    ).toBe(
      'Ο Οκτώβριος 2026 έχει κλείσει για τους ενοικιαστές. Διαλέξτε τον τρέχοντα ή έναν επόμενο μήνα.'
    );
  });

  it('names the month in every language', () => {
    for (const lang of Object.keys(dict)) {
      expect([lang, (dict[lang][KEY] || '').includes('{{month}}')]).toEqual([
        lang,
        true
      ]);
    }
  });

  it('the form asks for exactly this key, prints it as it is, and checks before it sends', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '..', 'components', 'buildings', 'RepairList.js'),
      'utf8'
    );
    expect(source).toContain(`'${KEY}'`);
    expect(source).toContain("errors.chargeTerm.type === 'closedMonth'");
    expect(source.indexOf('landsOnAClosedMonth(data, {')).toBeLessThan(
      source.indexOf('await addMutation.mutateAsync(payload)')
    );
  });
});
