/* eslint-env node, jest */
/**
 * Wording sheet 3, rows 1-5 and 39-47 (rents, owners, settings): every refusal the api writes
 * in Greek for the payment window, the express drawer, the owner payment and the settings
 * forms is thrown MARKED (`el: true`, the mark the screens read) with the status it had
 * before; each validator call that got a `message` throws that text, marked, with 422; and
 * the sentences this change leaves alone stay English and unmarked (a screen prints nothing
 * of them).
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Collections } from '@microrealestate/common';
import {
  bulkExpressPayment,
  updateByTerm
} from '../managers/rentmanager.ts';
import {
  _aggregateOwners,
  ownerKeyOf,
  pay
} from '../managers/ownermanager.ts';
import { add, update } from '../managers/realmmanager.ts';

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (file) => fs.readFileSync(path.join(SRC, 'managers', file), 'utf8');

// What a manager throws: the error, or null when it did not throw.
async function thrown(run) {
  try {
    await run();
  } catch (error) {
    return error;
  }
  return null;
}
const summary = (error) => ({
  status: error?.statusCode ?? error?.status,
  el: error?.el,
  text: error?.message
});
const expectRefusal = (error, status, text) =>
  expect(summary(error)).toEqual({ status, el: true, text });
const expectEnglish = (error, status, text) =>
  expect(summary(error)).toEqual({ status, el: undefined, text });

const res = () => ({ json: () => {} });

// ── the payment window: PATCH /rents/payment/:id/:term ───────────────────────────────────
describe('payment window, per-payment checks (row 39)', () => {
  const TID = '507f1f77bcf86cd799439011';
  const realFindOne = Collections.Tenant.findOne;
  beforeAll(() => {
    Collections.Tenant.findOne = () => ({
      lean: async () => ({
        _id: TID,
        __v: 3,
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        frequency: 'months',
        properties: [],
        rents: []
      })
    });
  });
  afterAll(() => {
    Collections.Tenant.findOne = realFindOne;
  });

  const save = (payment) =>
    thrown(() =>
      updateByTerm(
        {
          realm: { _id: 'r1' },
          params: { id: TID, term: '2026110100' },
          headers: {},
          body: {
            _id: TID,
            payments: [{ amount: 10, date: '15/11/2026', type: 'cash', ...payment }]
          }
        },
        res()
      )
    );
  const long = (n) => 'α'.repeat(n);

  it('the extra charge: from 0,00 € to 10.000.000,00 € — too high and negative', async () => {
    const text =
      'Η έκτακτη χρέωση πρέπει να είναι από 0,00 € έως 10.000.000,00 €.';
    expectRefusal(await save({ extracharge: 20000000 }), 422, text);
    expectRefusal(await save({ extracharge: -5 }), 422, text);
    expectRefusal(await save({ extracharge: '10000000.01' }), 422, text);
  });

  it('the reference: up to 1.000 characters (a cheque number and an IBAN are references too)', async () => {
    const text = 'Η αναφορά δεν μπορεί να ξεπερνά τους 1.000 χαρακτήρες.';
    expectRefusal(await save({ reference: long(1001) }), 422, text);
    expectRefusal(await save({ type: 'cheque', reference: long(1001) }), 422, text);
  });

  it('the discount note and the extra charge note: up to 1.000 characters', async () => {
    expectRefusal(
      await save({ promo: 5, notepromo: long(1001) }),
      422,
      'Η περιγραφή της έκπτωσης δεν μπορεί να ξεπερνά τους 1.000 χαρακτήρες.'
    );
    expectRefusal(
      await save({ extracharge: 5, noteextracharge: long(1001) }),
      422,
      'Η περιγραφή της έκτακτης χρέωσης δεν μπορεί να ξεπερνά τους 1.000 χαρακτήρες.'
    );
  });

  it('what the sheet did not approve stays English and unmarked', async () => {
    expectEnglish(
      await save({ extracharge: 'abc' }),
      422,
      'payments[0].extracharge must be a valid number'
    );
    expectEnglish(
      await save({ reference: 12345 }),
      422,
      'payments[0].reference must be a string'
    );
    expectEnglish(
      await save({ promo: 10000001 }),
      422,
      'payments[0].promo must be at most 10000000'
    );
    expectEnglish(
      await save({ description: long(1001) }),
      422,
      'payments[0].description must be at most 1000 characters'
    );
  });
});

// ── the express drawer: POST /rents/express ──────────────────────────────────────────────
describe('express drawer, more than 50 tenants (row 41)', () => {
  const express = (count) =>
    thrown(() =>
      bulkExpressPayment(
        {
          realm: { _id: 'r1' },
          headers: {},
          body: {
            items: Array.from({ length: count }, (_, i) => ({
              tenantId: String(i),
              term: '2026110100',
              monthly: true
            }))
          }
        },
        res()
      )
    );

  it('says how many were chosen, marked, 422', async () => {
    expectRefusal(
      await express(51),
      422,
      'Η έξπρες εξόφληση γίνεται για έως 50 ενοικιαστές τη φορά (επιλέξατε 51).'
    );
    expectRefusal(
      await express(120),
      422,
      'Η έξπρες εξόφληση γίνεται για έως 50 ενοικιαστές τη φορά (επιλέξατε 120).'
    );
    // the count is written the way the app writes numbers
    expectRefusal(
      await express(1000),
      422,
      'Η έξπρες εξόφληση γίνεται για έως 50 ενοικιαστές τη φορά (επιλέξατε 1.000).'
    );
  });

  it('an empty batch stays English and unmarked', async () => {
    expectEnglish(await express(0), 422, 'items required');
  });
});

// ── the owner payment: POST /owners/:ownerKey/payment ────────────────────────────────────
describe('owner payment (rows 4, 5 and 42-43)', () => {
  const OWNER = { name: 'ΔΟΚΙΜΗ ΙΔΙΟΚΤΗΤΗΣ ΑΛΦΑ', taxId: '999000002', percentage: 100 };
  const KEY = ownerKeyOf(OWNER);
  const CHANGED =
    'Οι χρεώσεις του ιδιοκτήτη άλλαξαν από άλλο παράθυρο. Φορτώστε ξανά τη σελίδα και δοκιμάστε πάλι.';

  // a building with one owner and one charge of 100 €; `paid` settles it, `rowGone` makes
  // the stored document lose the row the aggregation still lists, `saveError` fails the save
  const building = ({ paid = false, rowGone = false, saveError } = {}) => {
    const row = {
      _id: 'ome1',
      expenseId: 'r1',
      term: 2026060100,
      amount: 100,
      source: 'repair',
      propertyId: null,
      payments: paid ? [{ amount: 100, date: '2026-06-02', type: 'cash' }] : [],
      paid
    };
    const plain = {
      _id: 'b1',
      name: 'ΔΟΚΙΜΟ ΚΤΙΡΙΟ ΑΛΦΑ',
      units: [
        { propertyId: 'p1', atakNumber: 'AK1', floor: 1, owners: [OWNER] }
      ],
      expenses: [],
      repairs: [{ _id: 'r1' }],
      ownerMonthlyExpenses: [row]
    };
    return {
      ...plain,
      ownerMonthlyExpenses: Object.assign([row], {
        id: (id) => (rowGone ? null : id === 'ome1' ? row : null)
      }),
      toObject: () => JSON.parse(JSON.stringify(plain)),
      save: async () => {
        if (saveError) throw saveError;
      }
    };
  };

  const realFind = Collections.Building.find;
  let docs;
  beforeAll(() => {
    Collections.Building.find = () => {
      const lean = async () => docs.map((d) => d.toObject());
      return { lean, then: (resolve, reject) => Promise.resolve(docs).then(resolve, reject) };
    };
  });
  afterAll(() => {
    Collections.Building.find = realFind;
  });
  beforeEach(() => {
    docs = [building()];
  });

  const chargeId = () =>
    _aggregateOwners(docs.map((d) => d.toObject()), new Set()).get(KEY).charges[0]
      .ownerExpenseId;
  const record = (payment, ownerKey = KEY) =>
    thrown(() =>
      pay(
        {
          realm: { _id: 'r1' },
          params: { ownerKey },
          body: { payment: { amount: 40, date: '15/11/2026', ...payment } }
        },
        res()
      )
    );

  it('the building fixture is what the checks below read (the owner owes 100 €)', () => {
    expect(chargeId()).toBe('ome1');
  });

  it('the reference: up to 200 characters; the note: up to 500 (row 43), marked 422', async () => {
    expectRefusal(
      await record({ reference: 'α'.repeat(201) }),
      422,
      'Η αναφορά δεν μπορεί να ξεπερνά τους 200 χαρακτήρες.'
    );
    expectRefusal(
      await record({ description: 'α'.repeat(501) }),
      422,
      'Η σημείωση δεν μπορεί να ξεπερνά τους 500 χαρακτήρες.'
    );
  });

  it('what the sheet did not approve stays English and unmarked', async () => {
    expectEnglish(
      await record({ amount: 'abc' }),
      422,
      'payment.amount must be a valid number'
    );
    expectEnglish(
      await record({ reference: 12 }),
      422,
      'payment.reference must be a string'
    );
    expectEnglish(
      await record({ txnId: 'short' }),
      422,
      'payment.txnId must be 8-80 chars of [A-Za-z0-9._-]'
    );
  });

  it('an owner that is not there any more: 404, marked (5 γ)', async () => {
    expectRefusal(
      await record({}, 'n:ΔΟΚΙΜΗ ΑΛΛΟΣ|999000009'),
      404,
      'Ο ιδιοκτήτης δεν υπάρχει πια. Φορτώστε ξανά τη σελίδα.'
    );
  });

  it('an owner with every charge settled is paid ahead (order WIN): one building, his credit there; two, without a building, 422 «Επιλέξτε κτίριο», marked', async () => {
    docs = [building({ paid: true })];
    const realTenants = Collections.Tenant.find;
    Collections.Tenant.find = () => ({ lean: async () => [] });
    try {
      expect(await record({})).toBeNull();
    } finally {
      Collections.Tenant.find = realTenants;
    }
    expect(
      docs[0].ownerMonthlyExpenses
        .filter((r) => r.source === 'credit')
        .map((r) => r.payments.map((p) => p.amount))
    ).toEqual([[40]]);
    const first = building({ paid: true });
    const second = { ...building({ paid: true }), _id: 'b2' };
    second.toObject = () => ({ ...first.toObject(), _id: 'b2' });
    docs = [first, second];
    expectRefusal(await record({}), 422, 'Επιλέξτε κτίριο');
    expect(first.ownerMonthlyExpenses.filter((r) => r.source === 'credit')).toEqual([]);
  });

  it('a charge that is gone or not this owner’s: 422, marked, one sentence (4 β)', async () => {
    expectRefusal(
      await record({ allocation: [{ ownerExpenseId: 'ome-gone', amount: 40 }] }),
      422,
      CHANGED
    );
  });

  it('a charge the page names above what is owed stays English and unmarked', async () => {
    expectEnglish(
      await record({ allocation: [{ ownerExpenseId: 'ome1', amount: 500 }] }),
      422,
      'allocation for charge ome1 (€500) exceeds its outstanding (€100)'
    );
  });

  it('a row a recompute removed while the payment was being recorded: 409, marked (4 β)', async () => {
    docs = [building({ rowGone: true })];
    expectRefusal(await record({}), 409, CHANGED);
  });

  it('the building changed by another window while saving: 409, marked (4 α)', async () => {
    docs = [building({ saveError: Object.assign(new Error('v'), { name: 'VersionError' }) })];
    expectRefusal(
      await record({}),
      409,
      'Το κτίριο τροποποιήθηκε από άλλο παράθυρο. Φορτώστε ξανά τη σελίδα και δοκιμάστε πάλι.'
    );
  });

  it('a failure of the save that is not a version clash is not turned into a refusal', async () => {
    docs = [building({ saveError: new Error('disk full') })];
    const error = await record({});
    expect(error?.message).toBe('disk full');
    expect(error?.el).toBeUndefined();
  });

  it('the two sentences of a stale page are written once, and every charge-gone site says it', () => {
    const code = source('ownermanager.ts');
    const sentence = 'Οι χρεώσεις του ιδιοκτήτη άλλαξαν από άλλο παράθυρο.';
    expect(code.split(sentence)).toHaveLength(2);
    expect(code.match(/throw refusal\(OWNER_CHARGES_CHANGED, 422\)/g)).toHaveLength(2);
    expect(code.match(/throw refusal\(OWNER_CHARGES_CHANGED, 409\)/g)).toHaveLength(1);
  });
});

// ── the organisation: POST /realms, PATCH /realms/:id ────────────────────────────────────
describe('organisation (rows 2, 3, 4 γ, 44 and 45)', () => {
  const ME = 'dokimi.alfa@example.invalid';
  const NAME_TEXT = 'Όνομα: έως 200 χαρακτήρες.';
  const stored = (extra = {}) => ({
    _id: 'r1',
    name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
    currency: 'EUR',
    locale: 'el',
    members: [
      { email: ME, role: 'administrator', registered: true },
      { email: 'dokimi.vita@example.invalid', role: 'renter', registered: true }
    ],
    applications: [],
    ...extra
  });
  const realFindOne = Collections.Realm.findOne;
  const realAccountFind = Collections.Account.find;
  let doc;
  beforeEach(() => {
    doc = {
      toObject: () => stored(),
      set: () => {},
      save: async () => stored()
    };
    Collections.Realm.findOne = async () => doc;
    Collections.Account.find = () => ({ lean: async () => [] });
  });
  afterAll(() => {
    Collections.Realm.findOne = realFindOne;
    Collections.Account.find = realAccountFind;
  });

  const create = (body, realms = []) =>
    thrown(() =>
      add({ user: { email: ME }, realms, body: { currency: 'EUR', locale: 'el', ...body } }, res())
    );
  const change = (body, { role = 'administrator', realms = [] } = {}) =>
    thrown(() =>
      update(
        {
          user: { email: ME, role },
          realm: stored(),
          realms,
          body: { ...stored(), ...body }
        },
        res()
      )
    );

  it('a name of 201 characters, on creation and on change: 422, marked (row 2)', async () => {
    expectRefusal(await create({ name: 'α'.repeat(201) }), 422, NAME_TEXT);
    expectRefusal(await change({ name: 'α'.repeat(201) }), 422, NAME_TEXT);
  });

  it('an empty or blank name keeps the English «is required» and 422', async () => {
    expectEnglish(await create({ name: '   ' }), 422, 'name is required');
    expectEnglish(await change({ name: '' }), 422, 'name is required');
  });

  it('another organisation’s name, in any case: 409, marked (row 44)', async () => {
    const taken = 'Υπάρχει ήδη οργανισμός με αυτό το όνομα.';
    const others = [{ _id: 'r2', name: 'ΔΟΚΙΜΗ ΒΗΤΑ' }];
    expectRefusal(await create({ name: 'ΔΟΚΙΜΗ ΒΗΤΑ' }, others), 409, taken);
    expectRefusal(await change({ name: 'δοκιμη βητα' }, { realms: others }), 409, taken);
    expectRefusal(await change({ name: ' ΔΟΚΙΜΗ ΒΗΤΑ ' }, { realms: others }), 409, taken);
  });

  it('a role that may not change the organisation: 403, marked (row 3)', async () => {
    expectRefusal(
      await change({ name: 'ΔΟΚΙΜΗ ΑΛΦΑ' }, { role: 'renter' }),
      403,
      'Ο ρόλος σας δεν επιτρέπει αυτή την αλλαγή.'
    );
  });

  it('the other 403, another organisation’s id, stays English and unmarked', async () => {
    const error = await thrown(() =>
      update(
        {
          user: { email: ME, role: 'administrator' },
          realm: stored(),
          realms: [],
          body: { ...stored(), _id: 'r9' }
        },
        res()
      )
    );
    expectEnglish(error, 403, 'only current selected organization can be updated');
  });

  it('the last administrator made something else: 422, marked (row 45)', async () => {
    expectRefusal(
      await change({
        members: [
          { email: ME, role: 'renter', registered: true },
          { email: 'dokimi.vita@example.invalid', role: 'renter', registered: true }
        ]
      }),
      422,
      'Ο οργανισμός χρειάζεται τουλάχιστον έναν διαχειριστή. Ορίστε πρώτα άλλον συνεργάτη ως διαχειριστή.'
    );
  });

  it('another window saved first: 409, marked (4 γ); any other failure of the save is not turned into one', async () => {
    doc.save = async () => {
      throw Object.assign(new Error('v'), { name: 'VersionError' });
    };
    expectRefusal(
      await change({ name: 'ΔΟΚΙΜΗ ΑΛΦΑ' }),
      409,
      'Ο οργανισμός τροποποιήθηκε από άλλο παράθυρο. Φορτώστε ξανά τη σελίδα και δοκιμάστε πάλι.'
    );
    doc.save = async () => {
      throw new Error('disk full');
    };
    const error = await change({ name: 'ΔΟΚΙΜΗ ΑΛΦΑ' });
    expect(error?.message).toBe('disk full');
    expect(error?.el).toBeUndefined();
  });
});
