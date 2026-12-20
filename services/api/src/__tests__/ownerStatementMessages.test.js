/* eslint-env node, jest */
/**
 * F2P — the e-mail and the SMS that go with an owner statement name the balance the attached
 * statement asks for.
 *
 * Since the statement PDF carries what the owner owes from before («Προηγούμενο υπόλοιπο»), its last
 * page ends with «Υπόλοιπο πληρωτέο»: everything unpaid up to and including the last chosen month.
 * The messages gave the chosen months alone («Υπόλοιπο οφειλής 75,00 €» beside a PDF that asks for
 * 275,00 €). They now read the same computation as the PDF (common/OwnerStatement.ownerStatementPage
 * and ownerStatementBalance):
 *   - e-mail (both documents that attach the statement: «owner_statement» and «owner_rentcall»):
 *     two more lines, only when there is an earlier balance;
 *   - SMS: «— Υπόλοιπο πληρωτέο: X» whenever what is payable differs from the period's amount.
 *
 * Nothing is sent: the data builders of the PDF and of the e-mail, the e-mail's own template
 * renderer and the api's SMS handler are driven here with the collections replaced and the
 * outbound request captured.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import { Collections, OwnerStatement, Service } from '@microrealestate/common';
// the emailer resolves THIS i18n (the root copy, not the api's own): it must be the one configured
import i18n from '../../../../node_modules/i18n/index.js';
import * as StatementData from '../../../pdfgenerator/data/owner_statement/index.js';
import * as EmailData from '../../../emailer/src/emailparts/data/owner_statement/index.ts';
import * as EmailContent from '../../../emailer/src/emailcontent.ts';
import * as FrozenStatement from './fixtures/ownerstatement.ov1.ts';
import { walkModel } from './fixtures/ownerWalkModel.js';

const REALM_ID = 'aaaaaaaaaaaaaaaaaaaa0001';
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const SEP = termOf(2026, 9);
const OCT = termOf(2026, 10);
const NOV = termOf(2026, 11);
const DEC = termOf(2026, 12);
const NBSP = '\u00a0';

// ── the collections, the outbound request, the i18n ───────────────────────────────────
const REALM = {
  _id: REALM_ID,
  name: 'ΔΟΚΙΜΗ ΟΡΓΑΝΙΣΜΟΣ',
  isCompany: false,
  locale: 'el',
  currency: 'EUR',
  contacts: [{ name: 'ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ', phone1: '6900000000', email: '' }],
  addresses: []
};
const ORIGINAL = {};
const posted = [];
let emailManager;
let buildings = [];
let tenants = [];
beforeAll(async () => {
  ORIGINAL.realm = Collections.Realm.findById;
  ORIGINAL.building = Collections.Building.find;
  ORIGINAL.tenant = Collections.Tenant.find;
  ORIGINAL.service = Service.getInstance;
  Collections.Realm.findById = () => ({ lean: async () => REALM });
  Collections.Building.find = () => ({ lean: async () => buildings });
  Collections.Tenant.find = () => ({ lean: async () => tenants });
  Service.getInstance = () => ({
    envConfig: {
      getValues: () => ({
        TEMPLATES_DIRECTORY: '/tmp/templates',
        EMAILER_URL: 'http://emailer',
        APP_NAME: 'MicroRealEstate'
      })
    }
  });
  i18n.configure({
    locales: ['en', 'fr-FR', 'pt-BR', 'de-DE', 'es-CO', 'el'],
    directory: new URL('../../../emailer/src/locales', import.meta.url)
      .pathname,
    updateFiles: false
  });
  jest.unstable_mockModule('axios', () => ({
    default: {
      post: async (url, body) => {
        posted.push({ url, body });
        return { status: 200, data: { id: 'sms-1' } };
      }
    }
  }));
  emailManager = await import('../managers/emailmanager.js');
});
afterAll(() => {
  Collections.Realm.findById = ORIGINAL.realm;
  Collections.Building.find = ORIGINAL.building;
  Collections.Tenant.find = ORIGINAL.tenant;
  Service.getInstance = ORIGINAL.service;
});
beforeEach(() => {
  buildings = [];
  tenants = [];
  posted.length = 0;
});

// ── the fixtures ───────────────────────────────────────────────────────────────────────
const OWNER = {
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  taxId: '999000011',
  percentage: 100,
  phone: '6900000000'
};
const KEY = OwnerStatement.ownerKeyOf(OWNER);

let rowSeq = 0;
const row = (term, amount, payments = [], extra = {}) => ({
  _id: `ome${String(++rowSeq).padStart(6, '0')}`,
  expenseId: 'e1',
  source: 'owner-fixed',
  propertyId: 'p1',
  description: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
  term,
  amount,
  payments,
  paid:
    payments.reduce((s, p) => s + (Number(p.amount) || 0), 0) >=
      amount - 0.005 && amount > 0,
  ...extra
});
const cash = (amount, ownerKey = KEY) => ({
  amount,
  date: '2026-12-05',
  type: 'cash',
  ownerKey
});
const building = (rows, { id = 'b1', units, expenses = [] } = {}) => ({
  _id: id,
  realmId: REALM_ID,
  name: 'ΚΤΙΡΙΟ ΑΛΦΑ',
  units: units || [
    {
      _id: 'u1',
      propertyId: 'p1',
      atakNumber: 'AK1',
      floor: 1,
      owners: [OWNER]
    }
  ],
  expenses,
  repairs: [],
  ownerMonthlyExpenses: rows
});

// ── what is asked of the code under test ──────────────────────────────────────────────
/** The figures of the LAST page of the attached PDF. */
async function pdfLast(term, ownerKey = KEY) {
  const data = await StatementData.get({ ownerKey, term, realmId: REALM_ID });
  const last = data.tenant.rents[data.tenant.rents.length - 1].total;
  return {
    previous: last.balance,
    payable: last.newBalance,
    pages: data.tenant.rents.length
  };
}
/** What each closing block of the LAST page of the attached PDF ends with (one block: its one total; order STB). */
async function pdfLastBlocks(term, ownerKey = KEY) {
  const data = await StatementData.get({ ownerKey, term, realmId: REALM_ID });
  const page = data.tenant.rents[data.tenant.rents.length - 1];
  return (page.buildingBlocks || [{ total: page.total }]).map(
    (b) => b.total.newBalance
  );
}

/** The e-mail of `template` as the emailer renders it (nothing is sent). */
async function mail(template, term, ownerKey = KEY) {
  const data = await EmailData.get(ownerKey, { term, realmId: REALM_ID });
  const out = await EmailContent.build(
    'el',
    'EUR',
    template,
    ownerKey,
    { term },
    data
  );
  return { data, ...out };
}

/** The SMS text the api hands to the SMS door ({ text } or { error }). */
async function sms(term, ownerKey = KEY) {
  posted.length = 0;
  let answer;
  const res = { status: () => res, json: (j) => (answer = j) };
  await emailManager.sendOwnerSms(
    { realm: REALM, headers: {}, body: { ownerKeys: [ownerKey], term } },
    res
  );
  const sent = posted.filter((p) => p.url === 'http://emailer/sms');
  if (!sent.length) return { error: answer?.[0]?.error };
  expect(sent).toHaveLength(1);
  return { text: sent[0].body.text };
}

// «1.234,56 €» → 1234.56
const num = (s) =>
  Number(
    String(s)
      .replace(/[^\d,-]/g, '')
      .replace(',', '.')
  );
/** The label/value lines of the text part that follow the charge lines. */
const textRows = (text) =>
  [...text.matchAll(/^([^:\n]+): (-?[\d.]+,\d\d)\u00a0€$/gm)].map((m) => [
    m[1],
    m[2] + NBSP + '€'
  ]);
/** The label/value rows of the HTML table. */
const htmlRows = (html) =>
  [
    ...html.matchAll(
      /<tr><td[^>]*>(?:<strong>)?([^<]*)(?:<\/strong>)?<\/td><td[^>]*>(?:<strong>)?([^<]*)(?:<\/strong>)?<\/td><\/tr>/g
    )
  ].map((m) => [m[1], m[2]]);
const eur = (n) => `${n.toFixed(2).replace('.', ',')}${NBSP}€`;
// as the message prints an amount of a thousand or more: «1.119,69 €»
const eurGrouped = (n) =>
  `${n.toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+,)/g, '.')}${NBSP}€`;
// the rows after the charge lines
const summary = (rows) => rows.filter(([label]) => label !== 'ΔΟΚΙΜΗ ΕΞΟΔΟ');

const DOCUMENTS = ['owner_statement', 'owner_rentcall'];

// ── 1. the order's worked example ──────────────────────────────────────────────────────
describe('the worked example: 100 a month, October and November unpaid, 25 paid towards December', () => {
  beforeEach(() => {
    buildings = [
      building([row(OCT, 100), row(NOV, 100), row(DEC, 100, [cash(25)])])
    ];
  });

  it.each(DOCUMENTS)(
    '%s e-mail, text part: the five lines, the last two new',
    async (template) => {
      const { text } = await mail(template, String(DEC));
      expect(textRows(text)).toEqual([
        ['ΔΟΚΙΜΗ ΕΞΟΔΟ', eur(100)],
        ['Σύνολο', eur(100)],
        ['Ήδη καταβλημένα', eur(25)],
        ['Υπόλοιπο οφειλής', eur(75)],
        ['Προηγούμενο υπόλοιπο', eur(200)],
        ['Υπόλοιπο πληρωτέο', eur(275)]
      ]);
      // the new lines sit right after the existing ones, nothing in between
      expect(text).toContain(
        `Υπόλοιπο οφειλής: ${eur(75)}\nΠροηγούμενο υπόλοιπο: ${eur(200)}\nΥπόλοιπο πληρωτέο: ${eur(275)}\n`
      );
    }
  );

  it.each(DOCUMENTS)(
    '%s e-mail, HTML part: the same rows, after the existing ones, in the same table style',
    async (template) => {
      const { html } = await mail(template, String(DEC));
      const rows = htmlRows(html);
      expect(rows).toEqual([
        ['ΔΟΚΙΜΗ ΕΞΟΔΟ', eur(100)],
        ['Σύνολο', eur(100)],
        ['Ήδη καταβλημένα', eur(25)],
        ['Υπόλοιπο οφειλής', eur(75)],
        ['Προηγούμενο υπόλοιπο', eur(200)],
        ['Υπόλοιπο πληρωτέο', eur(275)]
      ]);
      const cells = (label) => {
        const tr = html.split('<tr>').find((t) => t.includes(`>${label}<`));
        return tr.slice(0, tr.indexOf('</tr>')).replace(/>[^<]+</g, '><');
      };
      // «Προηγούμενο υπόλοιπο» is styled as «Ήδη καταβλημένα», «Υπόλοιπο πληρωτέο» as «Υπόλοιπο οφειλής»
      expect(cells('Προηγούμενο υπόλοιπο')).toBe(cells('Ήδη καταβλημένα'));
      expect(cells('Υπόλοιπο πληρωτέο')).toBe(cells('Υπόλοιπο οφειλής'));
      expect(html.indexOf('Υπόλοιπο πληρωτέο')).toBeGreaterThan(
        html.indexOf('Υπόλοιπο οφειλής')
      );
      expect(html.indexOf('</table>')).toBeGreaterThan(
        html.indexOf('Υπόλοιπο πληρωτέο')
      );
    }
  );

  it('the SMS names the payable balance under its new label, not the period’s outstanding', async () => {
    expect(await sms(String(DEC))).toEqual({
      text: 'Ειδοποίηση πληρωμής 12/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (100€) — Υπόλοιπο πληρωτέο: 275€'
    });
  });

  it('all three name what the PDF’s last page asks for', async () => {
    const pdf = await pdfLast(String(DEC));
    expect(pdf).toEqual({ previous: 200, payable: 275, pages: 1 });
    const { data, text } = await mail('owner_statement', String(DEC));
    expect(data.payable).toBe(pdf.payable);
    expect(data.previousBalance).toBe(pdf.previous);
    expect(
      num(textRows(text).find((r) => r[0] === 'Υπόλοιπο πληρωτέο')[1])
    ).toBe(pdf.payable);
  });
});

// ── 2. nothing paid ────────────────────────────────────────────────────────────────────
describe('nothing paid: October, November and December of 100 each', () => {
  beforeEach(() => {
    buildings = [building([row(OCT, 100), row(NOV, 100), row(DEC, 100)])];
  });

  it.each(DOCUMENTS)(
    '%s: Σύνολο · Προηγούμενο υπόλοιπο · Υπόλοιπο πληρωτέο, and no paid lines',
    async (template) => {
      const { text, html } = await mail(template, String(DEC));
      const expected = [
        ['ΔΟΚΙΜΗ ΕΞΟΔΟ', eur(100)],
        ['Σύνολο', eur(100)],
        ['Προηγούμενο υπόλοιπο', eur(200)],
        ['Υπόλοιπο πληρωτέο', eur(300)]
      ];
      expect(textRows(text)).toEqual(expected);
      expect(htmlRows(html)).toEqual(expected);
      expect(text).not.toContain('Ήδη καταβλημένα');
      expect(html).not.toContain('Ήδη καταβλημένα');
      expect(text).toContain(
        `Σύνολο: ${eur(100)}\nΠροηγούμενο υπόλοιπο: ${eur(200)}\nΥπόλοιπο πληρωτέο: ${eur(300)}\n`
      );
    }
  );

  it('the SMS: payable 300 differs from the period’s 100', async () => {
    expect(await sms(String(DEC))).toEqual({
      text: 'Ειδοποίηση πληρωμής 12/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (100€) — Υπόλοιπο πληρωτέο: 300€'
    });
    expect((await pdfLast(String(DEC))).payable).toBe(300);
  });
});

// ── 3. no previous balance: the messages are today's ───────────────────────────────────
// The goldens are what the code of «nas b75e8734» rendered for the same data, byte for byte.
const GOLDEN = {
  'part-owner_statement': {
    text: '\nΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ\n\n                                              ΔΟΚΙΜΗ ΑΛΦΑ\n                                              999000011\n\nΓεια σας,\n\nΠαρακαλούμε βρείτε συνημμένο το εκκαθαριστικό εξόδων ιδιοκτήτη Δεκεμβρίου 2026.\n\n\n\nΔΟΚΙΜΗ ΕΞΟΔΟ: 100,00\u00a0€\n\nΣύνολο: 100,00\u00a0€\n\nΉδη καταβλημένα: 25,00\u00a0€\nΥπόλοιπο οφειλής: 75,00\u00a0€\n\n\n\nΕίμαστε στη διάθεσή σας για οποιαδήποτε επιπλέον πληροφορία χρειαστείτε.\n\nΜε εκτίμηση,\nΗ ομάδα ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ\n\n6900000000\n\n\n',
    table:
      '<table style="border-collapse:collapse;width:100%;margin:10px 0;">\n            \n            <tr><td style="padding:4px 8px;border-bottom:1px solid #eee;">ΔΟΚΙΜΗ ΕΞΟΔΟ</td><td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right;">100,00\u00a0€</td></tr>\n            \n            <tr><td style="padding:4px 8px;font-weight:bold;"><strong>Σύνολο</strong></td><td style="padding:4px 8px;text-align:right;font-weight:bold;"><strong>100,00\u00a0€</strong></td></tr>\n            \n            <tr><td style="padding:4px 8px;">Ήδη καταβλημένα</td><td style="padding:4px 8px;text-align:right;">25,00\u00a0€</td></tr>\n            <tr><td style="padding:4px 8px;font-weight:bold;"><strong>Υπόλοιπο οφειλής</strong></td><td style="padding:4px 8px;text-align:right;font-weight:bold;"><strong>75,00\u00a0€</strong></td></tr>\n            \n          </table>'
  },
  'part-owner_rentcall': {
    text: 'ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ\n\n                                              ΔΟΚΙΜΗ ΑΛΦΑ\n                                              999000011\n\nΓεια σας,\n\nΠαρακαλούμε βρείτε συνημμένο το εκκαθαριστικό εξόδων ιδιοκτήτη Δεκεμβρίου 2026.\n\n\n\nΔΟΚΙΜΗ ΕΞΟΔΟ: 100,00\u00a0€\n\nΣύνολο: 100,00\u00a0€\n\nΉδη καταβλημένα: 25,00\u00a0€\nΥπόλοιπο οφειλής: 75,00\u00a0€\n\n\n\nΤο ποσό οφείλει να καταβληθεί πριν από το τέλος του μήνα.\n\n\nΤρόποι πληρωμής:\n\nΜε μετρητά\nΕπικοινωνία: ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ\nΤηλέφωνο: 6900000000\n\nΕάν έχετε ήδη πληρώσει αυτό το ποσό, σας ευχαριστούμε και σας παρακαλούμε να αγνοήσετε αυτό το μήνυμα.\n\n\nΕίμαστε στη διάθεσή σας για οποιαδήποτε επιπλέον πληροφορία χρειαστείτε.\n\nΜε εκτίμηση,\nΗ ομάδα ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ\n\n6900000000\n\n\n',
    table:
      '<table style="border-collapse:collapse;width:100%;margin:10px 0;">\n            \n            <tr><td style="padding:4px 8px;border-bottom:1px solid #eee;">ΔΟΚΙΜΗ ΕΞΟΔΟ</td><td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right;">100,00\u00a0€</td></tr>\n            \n            <tr><td style="padding:4px 8px;font-weight:bold;"><strong>Σύνολο</strong></td><td style="padding:4px 8px;text-align:right;font-weight:bold;"><strong>100,00\u00a0€</strong></td></tr>\n            \n            <tr><td style="padding:4px 8px;">Ήδη καταβλημένα</td><td style="padding:4px 8px;text-align:right;">25,00\u00a0€</td></tr>\n            <tr><td style="padding:4px 8px;font-weight:bold;"><strong>Υπόλοιπο οφειλής</strong></td><td style="padding:4px 8px;text-align:right;font-weight:bold;"><strong>75,00\u00a0€</strong></td></tr>\n            \n          </table>'
  },
  'none-owner_statement': {
    text: '\nΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ\n\n                                              ΔΟΚΙΜΗ ΑΛΦΑ\n                                              999000011\n\nΓεια σας,\n\nΠαρακαλούμε βρείτε συνημμένο το εκκαθαριστικό εξόδων ιδιοκτήτη Δεκεμβρίου 2026.\n\n\n\nΔΟΚΙΜΗ ΕΞΟΔΟ: 100,00\u00a0€\n\nΣύνολο: 100,00\u00a0€\n\n\n\nΕίμαστε στη διάθεσή σας για οποιαδήποτε επιπλέον πληροφορία χρειαστείτε.\n\nΜε εκτίμηση,\nΗ ομάδα ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ\n\n6900000000\n\n\n',
    table:
      '<table style="border-collapse:collapse;width:100%;margin:10px 0;">\n            \n            <tr><td style="padding:4px 8px;border-bottom:1px solid #eee;">ΔΟΚΙΜΗ ΕΞΟΔΟ</td><td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right;">100,00\u00a0€</td></tr>\n            \n            <tr><td style="padding:4px 8px;font-weight:bold;"><strong>Σύνολο</strong></td><td style="padding:4px 8px;text-align:right;font-weight:bold;"><strong>100,00\u00a0€</strong></td></tr>\n            \n          </table>'
  },
  'none-owner_rentcall': {
    text: 'ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ\n\n                                              ΔΟΚΙΜΗ ΑΛΦΑ\n                                              999000011\n\nΓεια σας,\n\nΠαρακαλούμε βρείτε συνημμένο το εκκαθαριστικό εξόδων ιδιοκτήτη Δεκεμβρίου 2026.\n\n\n\nΔΟΚΙΜΗ ΕΞΟΔΟ: 100,00\u00a0€\n\nΣύνολο: 100,00\u00a0€\n\n\n\nΤο ποσό οφείλει να καταβληθεί πριν από το τέλος του μήνα.\n\n\nΤρόποι πληρωμής:\n\nΜε μετρητά\nΕπικοινωνία: ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ\nΤηλέφωνο: 6900000000\n\nΕάν έχετε ήδη πληρώσει αυτό το ποσό, σας ευχαριστούμε και σας παρακαλούμε να αγνοήσετε αυτό το μήνυμα.\n\n\nΕίμαστε στη διάθεσή σας για οποιαδήποτε επιπλέον πληροφορία χρειαστείτε.\n\nΜε εκτίμηση,\nΗ ομάδα ΔΟΚΙΜΗ ΔΙΑΧΕΙΡΙΣΤΗΣ\n\n6900000000\n\n\n',
    table:
      '<table style="border-collapse:collapse;width:100%;margin:10px 0;">\n            \n            <tr><td style="padding:4px 8px;border-bottom:1px solid #eee;">ΔΟΚΙΜΗ ΕΞΟΔΟ</td><td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right;">100,00\u00a0€</td></tr>\n            \n            <tr><td style="padding:4px 8px;font-weight:bold;"><strong>Σύνολο</strong></td><td style="padding:4px 8px;text-align:right;font-weight:bold;"><strong>100,00\u00a0€</strong></td></tr>\n            \n          </table>'
  }
};
const tableOf = (html) =>
  html.slice(
    html.indexOf('<table'),
    html.indexOf('</table>') + '</table>'.length
  );

describe('no previous balance: what is sent is what was sent before', () => {
  it.each(DOCUMENTS)(
    '%s, part paid (the first month of the owner): the e-mail is byte for byte today’s',
    async (template) => {
      buildings = [building([row(DEC, 100, [cash(25)])])];
      const { text, html } = await mail(template, String(DEC));
      expect(text).toBe(GOLDEN[`part-${template}`].text);
      expect(tableOf(html)).toBe(GOLDEN[`part-${template}`].table);
    }
  );

  it.each(DOCUMENTS)(
    '%s, nothing paid (the first month of the owner): the e-mail is byte for byte today’s',
    async (template) => {
      buildings = [building([row(DEC, 100)])];
      const { text, html } = await mail(template, String(DEC));
      expect(text).toBe(GOLDEN[`none-${template}`].text);
      expect(tableOf(html)).toBe(GOLDEN[`none-${template}`].table);
    }
  );

  it('part paid, no previous balance: the SMS keeps its figure under the new label', async () => {
    buildings = [building([row(DEC, 100, [cash(25)])])];
    expect(await sms(String(DEC))).toEqual({
      text: 'Ειδοποίηση πληρωμής 12/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (100€) — Υπόλοιπο πληρωτέο: 75€'
    });
  });

  it('nothing paid, no previous balance: the SMS has no clause, as before', async () => {
    buildings = [building([row(DEC, 100)])];
    expect(await sms(String(DEC))).toEqual({
      text: 'Ειδοποίηση πληρωμής 12/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (100€)'
    });
  });

  it('paid in full, October to December: the e-mail is as before (its last figure is already 0); the SMS says 0€ is payable', async () => {
    buildings = [
      building([
        row(OCT, 100, [cash(100)]),
        row(NOV, 100, [cash(100)]),
        row(DEC, 100, [cash(100)])
      ])
    ];
    const { text, html } = await mail('owner_statement', String(DEC));
    expect(textRows(text)).toEqual([
      ['ΔΟΚΙΜΗ ΕΞΟΔΟ', eur(100)],
      ['Σύνολο', eur(100)],
      ['Ήδη καταβλημένα', eur(100)],
      ['Υπόλοιπο οφειλής', eur(0)]
    ]);
    expect(html).not.toContain('Προηγούμενο');
    expect(html).not.toContain('πληρωτέο');
    expect(await sms(String(DEC))).toEqual({
      text: 'Ειδοποίηση πληρωμής 12/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (100€) — Υπόλοιπο πληρωτέο: 0€'
    });
  });

  it('a whole year with no earlier year: the SMS keeps its figure under the new label (payable on the last page = outstanding)', async () => {
    buildings = [
      building([
        row(termOf(2026, 1), 100, [cash(100)]),
        row(termOf(2026, 2), 100),
        row(termOf(2026, 3), 100, [cash(25)])
      ])
    ];
    expect(await sms('2026')).toEqual({
      text: 'Ειδοποίηση πληρωμής 2026 - ΔΟΚΙΜΗ ΑΛΦΑ (300€) — Υπόλοιπο πληρωτέο: 175€'
    });
    const { data } = await mail('owner_statement', '2026');
    expect(data.previousBalance).toBe(0);
    expect(data.payable).toBe(175);
    expect(data.totals.outstanding).toBe(175);
  });
});

// ── 4. which months are counted ────────────────────────────────────────────────────────
describe('several chosen months', () => {
  it('September and December chosen, October and November (unpaid) between them: the unchosen months are the previous balance', async () => {
    buildings = [
      building([
        row(SEP, 100),
        row(OCT, 100),
        row(NOV, 100),
        row(DEC, 100, [cash(25)])
      ])
    ];
    const term = `${SEP},${DEC}`;
    const pdf = await pdfLast(term);
    // the PDF's last page (December): 100 + (Sep + Oct + Nov = 300) − 25
    expect(pdf.payable).toBe(375);
    const { data, text } = await mail('owner_statement', term);
    expect(data.totals).toEqual({ amount: 200, paid: 25, outstanding: 175 });
    expect(summary(textRows(text))).toEqual([
      ['Σύνολο', eur(200)],
      ['Ήδη καταβλημένα', eur(25)],
      ['Υπόλοιπο οφειλής', eur(175)],
      ['Προηγούμενο υπόλοιπο', eur(200)], // October and November: not among the chosen
      ['Υπόλοιπο πληρωτέο', eur(375)]
    ]);
    expect(data.payable).toBe(pdf.payable);
    expect(await sms(term)).toEqual({
      text: 'Ειδοποίηση πληρωμής 09/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (200€) — Υπόλοιπο πληρωτέο: 375€'
    });
  });

  it('October to December chosen, nothing before them: no previous balance; the payable is still the last page’s', async () => {
    buildings = [
      building([row(OCT, 100), row(NOV, 100), row(DEC, 100, [cash(25)])])
    ];
    const term = `${OCT},${NOV},${DEC}`;
    const pdf = await pdfLast(term);
    expect(pdf.payable).toBe(275);
    const { data, html } = await mail('owner_statement', term);
    expect(data.previousBalance).toBe(0);
    expect(data.payable).toBe(275);
    expect(html).not.toContain('Προηγούμενο');
    expect(await sms(term)).toEqual({
      text: 'Ειδοποίηση πληρωμής 10/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (300€) — Υπόλοιπο πληρωτέο: 275€'
    });
  });

  it('a year: the last page of the months the owner has charges in is the one that counts', async () => {
    buildings = [
      building([
        row(termOf(2025, 11), 100),
        row(termOf(2026, 1), 100),
        row(termOf(2026, 6), 100, [cash(30)])
      ])
    ];
    const pdf = await pdfLast('2026');
    expect(pdf.payable).toBe(270); // 100 + 100 (Nov 2025) + 100 (Jan) − 30
    const { data, text } = await mail('owner_statement', '2026');
    expect(data.payable).toBe(270);
    expect(data.previousBalance).toBe(100); // November 2025
    expect(textRows(text).slice(-2)).toEqual([
      ['Προηγούμενο υπόλοιπο', eur(100)],
      ['Υπόλοιπο πληρωτέο', eur(270)]
    ]);
    expect(await sms('2026')).toEqual({
      text: 'Ειδοποίηση πληρωμής 2026 - ΔΟΚΙΜΗ ΑΛΦΑ (200€) — Υπόλοιπο πληρωτέο: 270€'
    });
  });

  it('months to come are not counted in the balance of an earlier last month', async () => {
    buildings = [
      building([
        row(OCT, 100),
        row(NOV, 100),
        row(DEC, 100),
        row(termOf(2027, 1), 100)
      ])
    ];
    const pdf = await pdfLast(String(NOV));
    expect(pdf.payable).toBe(200);
    expect((await mail('owner_statement', String(NOV))).data.payable).toBe(200);
  });

  it('a stale vacant row — for a month the apartment was let — is dropped from the balance, though its month is not among the chosen', async () => {
    const vacantExpense = {
      _id: 'ev',
      name: 'Vacant',
      type: 'common',
      amount: 50,
      chargeOwnerWhenVacant: true,
      isRecurring: true,
      startTerm: 2025010100
    };
    buildings = [
      building(
        [
          row(termOf(2026, 1), 50, [], { source: 'vacant', expenseId: 'ev' }),
          // the apartment was let in March: this one is stale
          row(termOf(2026, 3), 50, [], { source: 'vacant', expenseId: 'ev' }),
          row(termOf(2026, 5), 100)
        ],
        { expenses: [vacantExpense] }
      )
    ];
    tenants = [
      {
        beginDate: new Date('2026-03-01T00:00:00Z'),
        endDate: new Date('2026-03-31T00:00:00Z'),
        properties: [{ propertyId: 'p1' }]
      }
    ];
    const may = String(termOf(2026, 5));
    expect((await pdfLast(may)).payable).toBe(150); // 100 + January's 50
    const { data } = await mail('owner_statement', may);
    expect(data.payable).toBe(150);
    expect(data.previousBalance).toBe(50);
    expect(await sms(may)).toEqual({
      text: 'Ειδοποίηση πληρωμής 05/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (100€) — Υπόλοιπο πληρωτέο: 150€'
    });
  });
});

// ── 5. an owner in credit ──────────────────────────────────────────────────────────────
describe('an owner in credit', () => {
  it.each(DOCUMENTS)(
    '%s: December paid 150 against 100 and nothing owed before: the PDF prints a credit; the e-mail adds «Πιστωτικό υπόλοιπο» after its rows (its last figure is already 0); the SMS says 0€ is payable and names the credit',
    async (template) => {
      buildings = [building([row(DEC, 100, [cash(150)])])];
      const pdf = await pdfLast(String(DEC));
      expect(pdf.payable).toBe(-50);
      const { data, text, html } = await mail(template, String(DEC));
      expect(data.payable).toBe(0); // never below 0: the credit is named apart (order STB)
      expect(data.credit).toBe(50);
      expect(textRows(text)).toEqual([
        ['ΔΟΚΙΜΗ ΕΞΟΔΟ', eur(100)],
        ['Σύνολο', eur(100)],
        ['Ήδη καταβλημένα', eur(150)],
        ['Υπόλοιπο οφειλής', eur(0)],
        ['Πιστωτικό υπόλοιπο', eur(50)]
      ]);
      expect(html).not.toContain('Προηγούμενο');
      expect(html).not.toContain('πληρωτέο');
      expect(await sms(String(DEC))).toEqual({
        text: 'Ειδοποίηση πληρωμής 12/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (100€) — Υπόλοιπο πληρωτέο: 0€ — Πιστωτικό υπόλοιπο: 50€'
      });
    }
  );

  it('the credit is larger than what was owed before: still a credit; no payable row (the last figure is already 0), the credit named; the SMS says 0€ and the credit', async () => {
    buildings = [building([row(OCT, 100), row(DEC, 100, [cash(300)])])];
    expect((await pdfLast(String(DEC))).payable).toBe(-100);
    const { data, html } = await mail('owner_statement', String(DEC));
    expect(data.payable).toBe(0);
    expect(data.credit).toBe(100);
    expect(html).not.toContain('Προηγούμενο');
    expect(html).not.toContain('πληρωτέο');
    expect(html).toContain('Πιστωτικό υπόλοιπο');
    expect((await sms(String(DEC))).text).toBe(
      'Ειδοποίηση πληρωμής 12/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (100€) — Υπόλοιπο πληρωτέο: 0€ — Πιστωτικό υπόλοιπο: 100€'
    );
  });

  it.each(DOCUMENTS)(
    '%s: a credit that also pays an earlier month chosen with it: «Υπόλοιπο οφειλής» 0,00 €, no payable row, the credit named, never a negative figure',
    async (template) => {
      buildings = [building([row(NOV, 100), row(DEC, 100, [cash(300)])])];
      const term = `${NOV},${DEC}`;
      expect((await pdfLast(term)).payable).toBe(-100);
      const { data, text, html } = await mail(template, term);
      expect(data.payable).toBe(0);
      expect(data.credit).toBe(100);
      // December's 200 above its worth pays November first (100 left: his credit)
      const expected = [
        ['Σύνολο', eur(200)],
        ['Ήδη καταβλημένα', eur(300)],
        ['Υπόλοιπο οφειλής', eur(0)],
        ['Πιστωτικό υπόλοιπο', eur(100)]
      ];
      expect(summary(textRows(text))).toEqual(expected);
      expect(summary(htmlRows(html))).toEqual(expected);
      expect((await sms(term)).text).toBe(
        'Ειδοποίηση πληρωμής 11/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (200€) — Υπόλοιπο πληρωτέο: 0€ — Πιστωτικό υπόλοιπο: 100€'
      );
    }
  );

  it.each(DOCUMENTS)(
    '%s: October and December chosen, December paid above its amount: its extra pays October, and the e-mail ends with what the PDF asks for',
    async (template) => {
      buildings = [building([row(OCT, 100), row(DEC, 100, [cash(150)])])];
      const term = `${OCT},${DEC}`;
      // the PDF's last page nets December's own row against the October debt it carries: 100 + 100 − 150
      expect((await pdfLast(term)).payable).toBe(50);
      const { data, text, html } = await mail(template, term);
      expect(data.totals.outstanding).toBe(50); // October less December's extra 50
      expect(data.payable).toBe(50);
      expect(data.previousBalance).toBe(0); // no earlier balance
      const expected = [
        ['Σύνολο', eur(200)],
        ['Ήδη καταβλημένα', eur(150)],
        ['Υπόλοιπο οφειλής', eur(50)] // = what the PDF asks for: no payable row, no «Προηγούμενο υπόλοιπο»
      ];
      expect(summary(textRows(text))).toEqual(expected);
      expect(summary(htmlRows(html))).toEqual(expected);
      expect((await sms(term)).text).toBe(
        'Ειδοποίηση πληρωμής 10/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (200€) — Υπόλοιπο πληρωτέο: 50€'
      );
    }
  );

  it('a credit smaller than what was owed before: the payable is what the PDF’s last page says, and the rows follow the e-mail’s own lines', async () => {
    buildings = [building([row(OCT, 100), row(DEC, 100, [cash(150)])])];
    const pdf = await pdfLast(String(DEC));
    // 100 + 100 − 150: the PDF page itself nets the row paid above its amount
    expect(pdf.payable).toBe(50);
    const { data, text } = await mail('owner_statement', String(DEC));
    expect(data.payable).toBe(50);
    expect(summary(textRows(text))).toEqual([
      ['Σύνολο', eur(100)],
      ['Ήδη καταβλημένα', eur(150)],
      ['Υπόλοιπο οφειλής', eur(0)],
      ['Προηγούμενο υπόλοιπο', eur(50)], // = payable − the months' own «Υπόλοιπο οφειλής»
      ['Υπόλοιπο πληρωτέο', eur(50)]
    ]);
    expect((await sms(String(DEC))).text).toBe(
      'Ειδοποίηση πληρωμής 12/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (100€) — Υπόλοιπο πληρωτέο: 50€'
    );
  });
});

// ── 5b. a charge lowered after it was paid ─────────────────────────────────────────────
// What the screens leave when a repair of `booked` is paid and its cost is then corrected to 100:
// the repair row (100, paid 100) and an inert credit row keeping the rest of the cash. November's 100 and a
// second repair of 100 in December are unpaid. The PDF's December page: 200 + 100 − booked.
describe('a charge lowered after it was paid (the credit the write path keeps)', () => {
  const lowered = (booked) => [
    row(NOV, 100),
    row(DEC, 100, [], { source: 'repair', expenseId: 'rB' }),
    row(DEC, 100, [cash(100)], { source: 'repair', expenseId: 'rA' }),
    row(DEC, 0, [cash(booked - 100)], {
      source: 'credit',
      expenseId: 'rA',
      paid: false
    })
  ];
  const CASES = [
    // booked, term, [PDF payable, Σύνολο, Ήδη καταβλημένα, Υπόλοιπο οφειλής], SMS
    // (the credit row's booked − 100 pays November first, then the second repair: OV2)
    [
      250,
      String(DEC),
      [50, 200, 250, 50],
      'Ειδοποίηση πληρωμής 12/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (200€) — Υπόλοιπο πληρωτέο: 50€'
    ],
    [
      250,
      `${NOV},${DEC}`,
      [50, 300, 250, 50],
      'Ειδοποίηση πληρωμής 11/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (Κοινόχρηστα: 100€, Επισκευές: 200€, ΣΥΝΟΛΟ: 300€) — Υπόλοιπο πληρωτέο: 50€'
    ],
    [
      300,
      String(DEC),
      [0, 200, 300, 0],
      'Ειδοποίηση πληρωμής 12/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (200€) — Υπόλοιπο πληρωτέο: 0€'
    ],
    [
      300,
      `${NOV},${DEC}`,
      [0, 300, 300, 0],
      'Ειδοποίηση πληρωμής 11/2026 - ΔΟΚΙΜΗ ΑΛΦΑ (Κοινόχρηστα: 100€, Επισκευές: 200€, ΣΥΝΟΛΟ: 300€) — Υπόλοιπο πληρωτέο: 0€'
    ]
  ];
  describe.each(CASES)(
    'booked %i, chosen %s',
    (booked, term, figures, smsText) => {
      const [payable, total, paid, owed] = figures;
      it.each(DOCUMENTS)(
        '%s: PDF last page = SMS = the e-mail’s last row',
        async (template) => {
          buildings = [building(lowered(booked))];
          expect((await pdfLast(term)).payable).toBe(payable);
          const { data, text, html } = await mail(template, term);
          const expected = [
            ['Σύνολο', eur(total)],
            ['Ήδη καταβλημένα', eur(paid)],
            ['Υπόλοιπο οφειλής', eur(owed)]
          ];
          // «Υπόλοιπο οφειλής» is already what the PDF asks for: no earlier balance, no payable row
          expect(data.previousBalance).toBe(0);
          expect(html).not.toContain('πληρωτέο');
          expect(summary(textRows(text))).toEqual(expected);
          expect(summary(htmlRows(html))).toEqual(expected);
          expect(html).not.toContain('Προηγούμενο');
          expect((await sms(term)).text).toBe(smsText);
        }
      );
    }
  );
});

// ── 5c. a chosen month settled by a month NOT chosen (OV2, pinned: the e-mail is another order) ──
// October 100 unpaid, November 50 paid 100 (not chosen), December 30 unpaid; October and December
// chosen. November's extra 50 pays October, so the chosen months owe 80 and the PDF asks for 80.
// The chosen months hold no cash: the e-mail's own figure is «Σύνολο» 130 (emailer data,
// `totals.paid`), so its face reads 130 → «Υπόλοιπο πληρωτέο» 80 with nothing between.
describe('a chosen month settled by an extra of a month that is not chosen', () => {
  it('October + December chosen: Σύνολο 130, no paid row, no earlier balance, payable 80 = the PDF’s', async () => {
    buildings = [
      building([row(OCT, 100), row(NOV, 50, [cash(100)]), row(DEC, 30)])
    ];
    const term = `${OCT},${DEC}`;
    expect((await pdfLast(term)).payable).toBe(80);
    const { data, text } = await mail('owner_statement', term);
    expect(data.totals).toEqual({ amount: 130, paid: 0, outstanding: 80 });
    expect(data.previousBalance).toBe(0);
    expect(data.payable).toBe(80);
    expect(summary(textRows(text))).toEqual([
      ['Σύνολο', eur(130)],
      ['Υπόλοιπο πληρωτέο', eur(80)]
    ]);
  });
});
// ── 6. the shared function, on its own ─────────────────────────────────────────────────
describe('OwnerStatement.ownerStatementPage / ownerStatementBalance', () => {
  const charge = (term, amount, paidAmount, outstanding) => ({
    expenseId: 'e1',
    propertyId: 'p1',
    source: 'owner-fixed',
    term,
    amount,
    paidAmount,
    outstanding
  });
  const history = [
    charge(OCT, 100, 0, 100),
    charge(NOV, 100, 0, 100),
    charge(DEC, 100, 25, 75)
  ];

  it('a page is its own charges, what is owed before it, and its own payments', () => {
    expect(
      OwnerStatement.ownerStatementPage(history, [history[2]], DEC)
    ).toEqual({
      subTotal: 100,
      previous: 200,
      total: 300,
      paid: 25,
      payable: 275
    });
  });

  it('the balance of a message is the last page’s payable, and what is left of it after the chosen months’ own outstanding', () => {
    expect(
      OwnerStatement.ownerStatementBalance(history, [history[2]])
    ).toMatchObject({ payable: 275, previous: 200, credit: 0 });
    expect(
      OwnerStatement.ownerStatementBalance(history, [history[0], history[2]])
    ).toMatchObject({ payable: 275, previous: 100, credit: 0 });
  });

  it('no chosen charge, no balance', () => {
    expect(OwnerStatement.ownerStatementBalance(history, [])).toBeNull();
  });
});

// ── 6b. the words ──────────────────────────────────────────────────────────────────────
describe('the e-mail service’s six languages', () => {
  const read = (dir, lang) =>
    JSON.parse(
      fs.readFileSync(new URL(`${dir}/${lang}.json`, import.meta.url), 'utf8')
    );
  it.each(['en', 'el', 'pt-BR', 'de-DE', 'fr-FR', 'es-CO'])(
    '%s: «Υπόλοιπο πληρωτέο» is said as the PDF says it',
    (lang) => {
      const mine = read('../../../emailer/src/locales', lang);
      const pdf = read('../../../pdfgenerator/templates/locales', lang);
      expect(pdf['Balance remaining payable']).toBeTruthy();
      expect(mine['Balance remaining payable']).toBe(
        pdf['Balance remaining payable']
      );
    }
  );
  it('and in Greek it is the PDF’s own label', () => {
    expect(
      read('../../../emailer/src/locales', 'el')['Balance remaining payable']
    ).toBe('Υπόλοιπο πληρωτέο');
  });
});

// ── 7. random organisations: the message and the PDF name the same figure ──────────────
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const monthsFrom = (year, month, offset) => {
  const m = year * 12 + (month - 1) + offset;
  return { year: Math.floor(m / 12), month: (m % 12) + 1 };
};

/**
 * 1–3 buildings of 1–2 units held by owners drawn from one pool (co-owned units, several buildings
 * per owner), rows of fixed, vacant, repair and building-wide charges over 2026 and 2027, payments by
 * row (part, full, above the amount, a tile ticked with no cash), credit rows beside re-opened
 * liabilities, and tenants who let some units for some months (so vacant rows go stale).
 */
function randomOrg(seed) {
  const rnd = prng(seed);
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const pool = Array.from({ length: int(2, 3) }, (_, i) => ({
    name: `ΔΟΚΙΜΗ ΙΔΙΟΚΤΗΤΗΣ ${seed}-${i}`,
    taxId: `9990000${10 + i}`,
    phone: '6900000000'
  }));
  const expenses = [
    {
      _id: 'ev',
      name: 'Vacant',
      type: 'common',
      amount: 100,
      chargeOwnerWhenVacant: true,
      isRecurring: true,
      startTerm: 2025010100
    }
  ];
  const payments = (unit, amount) => {
    if (rnd() >= 0.45) return [];
    const total = r2(amount * pick([0.25, 0.5, 1, 1, 1.3, 2.5]));
    const parts = rnd() < 0.5 ? 1 : 2;
    const out = [];
    let left = total;
    for (let k = 0; k < parts; k++) {
      const part = k === parts - 1 ? left : r2(total * 0.4);
      left = r2(left - part);
      if (part > 0)
        out.push(cash(part, OwnerStatement.ownerKeyOf(pick(unit.owners))));
    }
    return out;
  };
  const orgBuildings = [];
  const orgTenants = [];
  const bcount = int(1, 3);
  for (let b = 0; b < bcount; b++) {
    const units = [];
    for (let u = 0; u < int(1, 2); u++) {
      const first = pick(pool);
      let owners = [{ ...first, percentage: 100 }];
      if (rnd() < 0.4) {
        owners = [
          { ...first, percentage: 60 },
          { ...pick(pool.filter((o) => o !== first)), percentage: 40 }
        ];
      }
      units.push({
        _id: `u${seed}-${b}-${u}`,
        propertyId: `p${seed}-${b}-${u}`,
        atakNumber: `AK${b}${u}`,
        floor: u,
        owners
      });
    }
    const rows = [];
    for (const unit of units) {
      for (let off = 0; off < 24; off++) {
        if (rnd() < 0.4) continue;
        const { year, month } = monthsFrom(2026, 1, off);
        const kind = pick([
          'owner-fixed',
          'owner-fixed',
          'owner-fixed',
          'vacant',
          'repair-vacant'
        ]);
        const amount = int(1, 40000) / 100;
        const pays = payments(unit, amount);
        const flag = pays.length === 0 && rnd() < 0.1;
        rows.push(
          row(termOf(year, month), amount, pays, {
            source: kind,
            propertyId: unit.propertyId,
            expenseId: kind === 'vacant' ? 'ev' : `x-${kind}`,
            ...(flag ? { paid: true } : {})
          })
        );
        // a cancelled-and-restored obligation: an inert credit beside the re-opened liability
        if (kind === 'owner-fixed' && rnd() < 0.08) {
          rows.push(
            row(
              termOf(year, month),
              0,
              [
                cash(
                  r2(amount * pick([0.5, 1, 1.2])),
                  OwnerStatement.ownerKeyOf(unit.owners[0])
                )
              ],
              {
                source: 'credit',
                propertyId: unit.propertyId,
                expenseId: `x-${kind}`,
                paid: false
              }
            )
          );
        }
      }
      // some units are let for some months: their vacant rows in the window are stale
      if (rnd() < 0.5) {
        const from = monthsFrom(2026, 1, int(0, 14));
        const to = monthsFrom(from.year, from.month, int(0, 9));
        orgTenants.push({
          beginDate: new Date(Date.UTC(from.year, from.month - 1, 1)),
          endDate: new Date(Date.UTC(to.year, to.month, 0)),
          properties: [{ propertyId: unit.propertyId }]
        });
      }
    }
    const distinct = new Set(units.flatMap((u) => u.owners.map((o) => o.name)));
    if (distinct.size === 1) {
      for (let off = 0; off < 24; off++) {
        if (rnd() < 0.75) continue;
        const { year, month } = monthsFrom(2026, 1, off);
        rows.push(
          row(termOf(year, month), int(1, 30000) / 100, [], {
            propertyId: null,
            expenseId: 'ex',
            source: 'expense'
          })
        );
      }
    }
    orgBuildings.push(building(rows, { id: `b${seed}-${b}`, units, expenses }));
  }
  return { buildings: orgBuildings, tenants: orgTenants };
}

// the SMS's own number format
const sms0 = (n) =>
  n.toLocaleString('el-GR', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  }) + '€';

describe('random organisations', () => {
  it('for every owner and every kind of period: the message’s payable is the PDF’s last page, to the cent', async () => {
    const seen = {
      owners: 0,
      statements: 0,
      noStatement: 0,
      rows: 0,
      noRows: 0,
      payRows: 0,
      payRowAlone: 0,
      creditRow: 0,
      noPayRow: 0,
      rendered: 0,
      clause: 0,
      clauseZero: 0,
      noClause: 0,
      credit: 0,
      several: 0,
      aboveOwn: 0,
      stale: 0,
      unchosenBetween: 0,
      settledByUnchosen: 0,
      creditBlock: 0,
      oppositeSigns: 0
    };
    for (let seed = 1; seed <= 1200; seed++) {
      const org = randomOrg(seed);
      buildings = org.buildings;
      tenants = org.tenants;
      const keys = new Set();
      for (const b of buildings)
        for (const u of b.units)
          for (const o of u.owners) keys.add(OwnerStatement.ownerKeyOf(o));
      for (const ownerKey of keys) {
        seen.owners++;
        const all = OwnerStatement.buildOwnerStatement(buildings, ownerKey, []);
        const terms = [...new Set(all.charges.map((c) => c.term))].sort();
        // three kinds of period, one per owner in turn: a year, a month, a list of months
        const kind = seen.owners % 3;
        let term;
        if (kind === 0) term = seed % 2 ? '2026' : '2027';
        else if (kind === 1)
          term = String(terms[seed % Math.max(1, terms.length)] ?? DEC);
        else {
          const chosen = terms
            .filter((_, i) => (i + seed) % 3 === 0)
            .slice(0, 4);
          term = chosen.length ? chosen.join(',') : String(DEC);
        }
        let blocks;
        try {
          blocks = await pdfLastBlocks(term, ownerKey);
        } catch (e) {
          // no charge in the period: neither the PDF nor the e-mail is made, the SMS says so
          expect(String(e.message)).toMatch(/no owner charges|not found/);
          await expect(
            EmailData.get(ownerKey, { term, realmId: REALM_ID })
          ).rejects.toThrow();
          seen.noStatement++;
          continue;
        }
        seen.statements++;
        if (term.includes(',')) seen.several++;
        const { data, text, html } = await mail(
          'owner_statement',
          term,
          ownerKey
        );
        // 1. the e-mail's data: what the PDF's last page asks for, building by building (order STB):
        // the blocks that owe (each floored at 0) and the credit of those that do not, and the earlier
        // balance as the order defines it
        const floor = blocks.reduce((s, b) => r2(s + Math.max(0, b)), 0);
        const credit = blocks.reduce((s, b) => r2(s + Math.max(0, -b)), 0);
        if (credit > 0.005) seen.creditBlock++;
        if (blocks.some((b) => b < -0.005) && blocks.some((b) => b > 0.005))
          seen.oppositeSigns++;
        expect(data.payable).toBe(floor);
        expect(data.credit).toBe(credit);
        expect(data.previousBalance).toBe(r2(floor - data.totals.outstanding));
        if (data.totals.paid > data.totals.amount + 0.004) seen.aboveOwn++;
        // 2. the rows: «Προηγούμενο υπόλοιπο» when there is an earlier balance, «Υπόλοιπο πληρωτέο»
        // whenever it differs from the figure the message would otherwise end with
        const rows = textRows(text);
        const has = (label) => rows.some((r) => r[0] === label);
        const own = data.totals.paid
          ? data.totals.outstanding
          : data.totals.amount;
        const hasPrev = data.previousBalance > 0.005;
        const hasPay = Math.abs(floor - own) > 0.005;
        expect(has('Προηγούμενο υπόλοιπο')).toBe(hasPrev);
        expect(has('Υπόλοιπο πληρωτέο')).toBe(hasPay);
        expect(htmlRows(html)).toEqual(rows);
        // the e-mail ends with the figure the PDF's last page asks for, then the credit when there is one
        expect(has('Πιστωτικό υπόλοιπο')).toBe(credit > 0.005);
        const figureRows = credit > 0.005 ? rows.slice(0, -1) : rows;
        if (credit > 0.005)
          expect(rows[rows.length - 1]).toEqual([
            'Πιστωτικό υπόλοιπο',
            eurGrouped(credit)
          ]);
        expect(num(figureRows[figureRows.length - 1][1])).toBe(floor);
        if (hasPrev) {
          seen.rows++;
          expect(
            num(rows.find((r) => r[0] === 'Προηγούμενο υπόλοιπο')[1])
          ).toBe(data.previousBalance);
          // the e-mail adds up on its own face — except where the chosen months hold no cash and
          // one of their lines was settled by an extra of a month NOT chosen (OV2): the e-mail then
          // prints «Σύνολο» as its own figure (emailer data, totals.paid), not what is left of it
          if (data.totals.paid === 0 && data.totals.outstanding < data.totals.amount - 0.005) {
            seen.settledByUnchosen++;
            expect(data.previousBalance).toBeGreaterThanOrEqual(0);
            // what is left of the chosen months is the walk's, over his whole history up to the last one
            const chosen = new Set(data.charges.map((c) => Number(c.term)));
            const history = FrozenStatement.buildOwnerStatement(
              buildings,
              ownerKey,
              [],
              OwnerStatement.occupiedPropertyTermKeys(tenants, terms)
            ).charges;
            // up to the last REQUESTED month (it may hold no line of his once the guard has run)
            const requested = terms.filter((t) =>
              term.split(',').some((st) => String(t).startsWith(st))
            );
            const walked = walkModel(history, Math.max(...requested));
            expect(
              history.reduce((s, c, i) => (chosen.has(c.term) ? r2(s + walked[i]) : s), 0)
            ).toBe(data.totals.outstanding);
          } else {
            expect(r2(own + data.previousBalance)).toBe(floor);
          }
        } else seen.noRows++;
        if (hasPay) {
          seen.payRows++;
          if (!hasPrev) {
            seen.payRowAlone++;
            // order STB: the earlier balance is never below 0 now (no building nets another), so a
            // payable row without it is only the chosen months' own face not adding up (no cash)
            expect(data.totals.paid).toBe(0);
          }
          if (credit > 0.005) seen.creditRow++;
          // the payment notice carries the same rows
          if (seen.payRows % 5 === 0) {
            const notice = await mail('owner_rentcall', term, ownerKey);
            expect(textRows(notice.text)).toEqual(rows);
            expect(htmlRows(notice.html)).toEqual(rows);
            seen.rendered++;
          }
        } else seen.noPayRow++;
        // 3. the SMS: «— Υπόλοιπο πληρωτέο: N€» whenever the payable (never below 0) differs from the
        // period's amount, also at 0
        const { text: smsAll, error } = await sms(term, ownerKey);
        expect(error).toBeUndefined();
        // then « — Πιστωτικό υπόλοιπο: Y€» last, when there is a credit
        const creditClause = ` — Πιστωτικό υπόλοιπο: ${sms0(credit)}`;
        expect(smsAll.endsWith(creditClause)).toBe(credit > 0.005);
        const smsText =
          credit > 0.005 ? smsAll.slice(0, -creditClause.length) : smsAll;
        expect(smsText).not.toContain('Πιστωτικό');
        const gross = data.totals.amount;
        const clause = Math.abs(floor - gross) > 0.005;
        if (clause) {
          seen.clause++;
          if (floor === 0) seen.clauseZero++;
          expect(smsText.endsWith(` — Υπόλοιπο πληρωτέο: ${sms0(floor)}`)).toBe(
            true
          );
        } else {
          seen.noClause++;
          expect(smsText).not.toContain('—');
        }
        expect(smsText).not.toContain('Οφειλόμενο');
        // the SMS ends with the figure the PDF's last page asks for: the clause's, or the amount it names
        const lastSms = smsText.match(
          /(?:— Υπόλοιπο πληρωτέο: |ΣΥΝΟΛΟ: |\()([\d.,]+)€\)?$/
        );
        expect(lastSms).not.toBeNull();
        expect(num(lastSms[1])).toBe(floor);
        if (credit > 0.005) seen.credit++;
        // a vacant row of some month (chosen or not) that the guard drops: a tenant lived there
        const guarded = OwnerStatement.buildOwnerStatement(
          buildings,
          ownerKey,
          [],
          OwnerStatement.occupiedPropertyTermKeys(tenants, terms)
        );
        if (guarded.totals.amount !== all.totals.amount) seen.stale++;
        if (data.previousBalance > 0.005 && term.includes(','))
          seen.unchosenBetween++;
      }
    }
    // the generator really exercises both branches of every rule
    expect(seen.owners).toBeGreaterThan(2000);
    expect(seen.statements).toBeGreaterThan(2000);
    expect(seen.rows).toBeGreaterThan(1000);
    expect(seen.noRows).toBeGreaterThan(300);
    expect(seen.payRows).toBeGreaterThan(1000);
    // a payable row without an earlier balance: none in this run since order STB (they came from a
    // page that netted one building's credit against another's debt); the case left is pinned by
    // «a chosen month settled by an extra of a month that is not chosen» above
    // a chosen line settled by an extra of a month not chosen: the e-mail's face does not add up
    if (process.env.OV2_COUNTS) console.log(JSON.stringify(seen));
    expect(seen.settledByUnchosen).toBeGreaterThan(0);
    expect(seen.creditRow).toBeGreaterThan(5);
    expect(seen.noPayRow).toBeGreaterThan(300);
    expect(seen.rendered).toBeGreaterThan(100);
    expect(seen.clause).toBeGreaterThan(1000);
    expect(seen.clauseZero).toBeGreaterThan(15);
    expect(seen.noClause).toBeGreaterThan(15);
    expect(seen.credit).toBeGreaterThan(15);
    expect(seen.several).toBeGreaterThan(500);
    expect(seen.aboveOwn).toBeGreaterThan(50);
    expect(seen.stale).toBeGreaterThan(50);
    expect(seen.unchosenBetween).toBeGreaterThan(300);
    // order STB: a last page with a building in credit, and one with buildings of opposite signs
    expect(seen.creditBlock).toBeGreaterThan(15);
    expect(seen.oppositeSigns).toBeGreaterThan(0);
  }, 300000);
});
