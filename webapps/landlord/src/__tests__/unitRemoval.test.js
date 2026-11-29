// «Αφαίρεση μονάδας» says what goes with the unit (owner's decision, 2026-11-28).
//
// Removing a unit also deletes the unpaid owner charges of its apartment, past months
// included, and the confirmation said only «Είστε σίγουροι ότι θέλετε να αφαιρέσετε
// αυτή τη μονάδα;». It now adds how many charges and how much money go with it. The
// count has to be what the server really deletes (removeUnit, buildingmanager.ts):
// every owner row of the unit's apartment, unless one of them is settled, in which
// case the server refuses the removal and nothing is deleted.
import fs from 'fs';
import path from 'path';
import { unpaidOwnerChargesOf } from '../utils/unitRemoval';

const row = (propertyId, amount, more = {}) => ({
  propertyId,
  amount,
  paid: false,
  payments: [],
  ...more
});
const unit = { _id: 'u1', propertyId: 'p1' };

describe('what goes with a unit that is removed', () => {
  it('counts every unpaid owner charge of its apartment, and no other apartment’s', () => {
    const building = {
      ownerMonthlyExpenses: [
        row('p1', 30),
        row('p1', 12.4),
        row('p1', 12.4),
        row('p2', 500),
        row(null, 70)
      ]
    };
    expect(unpaidOwnerChargesOf(building, unit)).toEqual({
      count: 3,
      amount: 54.8
    });
  });

  it('adds in cents: 0,10 + 0,20 is 0,30', () => {
    const building = { ownerMonthlyExpenses: [row('p1', 0.1), row('p1', 0.2)] };
    expect(unpaidOwnerChargesOf(building, unit)).toEqual({
      count: 2,
      amount: 0.3
    });
  });

  it('announces nothing when a charge holds a payment: the server refuses the removal', () => {
    const building = {
      ownerMonthlyExpenses: [
        row('p1', 30),
        row('p1', 30, { payments: [{ amount: 10 }] })
      ]
    };
    expect(unpaidOwnerChargesOf(building, unit)).toEqual({
      count: 0,
      amount: 0
    });
  });

  it('a charge marked paid by hand, with no payment, counts as settled too', () => {
    const building = {
      ownerMonthlyExpenses: [row('p1', 30), row('p1', 30, { paid: true })]
    };
    expect(unpaidOwnerChargesOf(building, unit)).toEqual({
      count: 0,
      amount: 0
    });
  });

  it('a payment of zero is not a settlement', () => {
    const building = {
      ownerMonthlyExpenses: [row('p1', 30, { payments: [{ amount: 0 }] })]
    };
    expect(unpaidOwnerChargesOf(building, unit)).toEqual({
      count: 1,
      amount: 30
    });
  });

  it('a unit with no apartment, or a building with no charges, has nothing to announce', () => {
    const building = { ownerMonthlyExpenses: [row('p1', 30)] };
    expect(unpaidOwnerChargesOf(building, { _id: 'u2' })).toEqual({
      count: 0,
      amount: 0
    });
    expect(unpaidOwnerChargesOf({}, unit)).toEqual({ count: 0, amount: 0 });
    expect(unpaidOwnerChargesOf(null, null)).toEqual({ count: 0, amount: 0 });
  });
});

describe('the sentence, in the six languages', () => {
  const KEY =
    'The {{count}} unpaid charges of its owner ({{amount}}) will be deleted too.';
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

  it('is the Greek the owner approved, and its singular', () => {
    expect(dict.el[KEY]).toBe(
      'Θα διαγραφούν και οι {{count}} απλήρωτες χρεώσεις του ιδιοκτήτη της ({{amount}}).'
    );
    expect(dict.el[`${KEY}_one`]).toBe(
      'Θα διαγραφεί και {{count}} απλήρωτη χρέωση του ιδιοκτήτη της ({{amount}}).'
    );
  });

  it('carries the count and the amount in both forms of every language', () => {
    for (const lang of Object.keys(dict)) {
      for (const key of [KEY, `${KEY}_one`]) {
        const text = dict[lang][key] || '';
        expect([lang, key, text.includes('{{count}}')]).toEqual([
          lang,
          key,
          true
        ]);
        expect([lang, key, text.includes('{{amount}}')]).toEqual([
          lang,
          key,
          true
        ]);
      }
    }
  });

  it('the component asks for exactly this key', () => {
    const source = fs.readFileSync(
      path.join(__dirname, '..', 'components', 'buildings', 'UnitList.js'),
      'utf8'
    );
    expect(source).toContain(`'${KEY}'`);
    expect(source).toContain('unpaidOwnerChargesOf(building, unitToDelete)');
  });
});

describe('the reason the server gives for a refusal', () => {
  // eslint-disable-next-line global-require
  const { greekReasonOf } = require('../utils/serverReason');
  const refusal = (status, data) => ({ response: { status, data } });

  it('is shown when it is in Greek', () => {
    const text =
      'Το ακίνητο είναι μισθωμένο. Η αποσύνδεση θα σταματούσε τις χρεώσεις του ενοικιαστή για το κτίριο.';
    expect(greekReasonOf(refusal(422, { message: text, el: true }))).toBe(text);
    expect(greekReasonOf(refusal(422, { error: text, el: true }))).toBe(text);
    expect(
      greekReasonOf(refusal(422, { status: 422, message: text, el: true }))
    ).toBe(text);
  });

  it('is not shown when it is English validation text', () => {
    expect(
      greekReasonOf(
        refusal(422, {
          message: 'generalThousandths sum (1010) exceeds 1000'
        })
      )
    ).toBeNull();
  });

  it('is not taken from an answer that is no refusal of the request', () => {
    expect(greekReasonOf(refusal(500, { message: 'Κάτι', el: true }))).toBeNull();
    expect(greekReasonOf(refusal(409, { message: 'Κάτι', el: true }))).toBeNull();
    expect(greekReasonOf(new Error('Network Error'))).toBeNull();
    expect(greekReasonOf(null)).toBeNull();
    expect(greekReasonOf(refusal(422, null))).toBeNull();
  });
});
