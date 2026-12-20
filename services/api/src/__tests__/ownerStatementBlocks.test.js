/* eslint-env node, jest */
/**
 * STB — the owner statement closes each building on its own; the e-mail and the SMS follow it.
 *
 * An owner's monthly page ended with ONE block of five figures over all his buildings, so an extra
 * paid in one building looked as if it paid another building's debt: ΑΛΦΑ's December charge of 50
 * holds 100 of cash, ΒΗΤΑ owes November's 100, and the page asked for 50 (the e-mail and the SMS
 * repeated it). His rule is one account per building, never netted. Now:
 *   - common: `ownerStatementBlocks` gives the five figures per building (its previous balance is
 *     that building's part of `ownerOutstandingBefore`), and `ownerStatementBalance` names what is
 *     payable over the buildings that owe and the credit of the ones that do not;
 *   - the PDF: with two or more blocks, the building's name above its first line and above its
 *     closing block, one closing block per building, nothing that adds the buildings, the signature
 *     with the last block; with one block, today's page;
 *   - the e-mail: «Υπόλοιπο πληρωτέο» from the per-building figure, and «Πιστωτικό υπόλοιπο: X»
 *     when there is a credit; the SMS: « — Πιστωτικό υπόλοιπο: Y€».
 *
 * Nothing is sent: the data builders of the PDF and of the e-mail, the PDF's and the e-mail's own
 * templates and the api's SMS handler are driven with the collections replaced and the outbound
 * request captured (as ownerStatementMessages.test.js does).
 */
import { jest } from '@jest/globals';
import ejs from 'ejs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Collections, OwnerStatement, Service } from '@microrealestate/common';
// the emailer resolves THIS i18n (the root copy, not the api's own)
import i18n from '../../../../node_modules/i18n/index.js';
import * as StatementData from '../../../pdfgenerator/data/owner_statement/index.js';
import * as EmailData from '../../../emailer/src/emailparts/data/owner_statement/index.ts';
import * as EmailContent from '../../../emailer/src/emailcontent.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATES = path.resolve(HERE, '../../../pdfgenerator/templates');
const REALM_ID = 'aaaaaaaaaaaaaaaaaaaa0002';
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const termOf = (year, month) => year * 1000000 + month * 10000 + 100;
const SEP = termOf(2026, 9);
const OCT = termOf(2026, 10);
const NOV = termOf(2026, 11);
const DEC = termOf(2026, 12);
const JAN = termOf(2027, 1);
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
let pdfHelpers;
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
  jest.unstable_mockModule('axios', () => ({
    default: {
      post: async (url, body) => {
        posted.push({ url, body });
        return { status: 200, data: { id: 'sms-1' } };
      }
    }
  }));
  emailManager = await import('../managers/emailmanager.js');
  const mod = await import(
    '../../../pdfgenerator/src/utils/templatefunctions.js'
  );
  const make = mod.default?.default ?? mod.default;
  pdfHelpers = make({ locale: 'el', currency: 'EUR' });
});
// The PDF's helpers and the e-mail's share ONE i18n (the root copy): each part of this file
// points it at its own service's words.
const useWords = (dir) =>
  i18n.configure({
    locales: ['en', 'fr-FR', 'pt-BR', 'de-DE', 'es-CO', 'el'],
    directory: new URL(dir, import.meta.url).pathname,
    updateFiles: false
  });
const EMAILER_WORDS = '../../../emailer/src/locales';
const PDF_WORDS = '../../../pdfgenerator/templates/locales';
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

// ── the fixtures (synthetic: ΔΟΚΙΜΗ names, the 9990000xx band) ─────────────────────────
const OWNER = {
  name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
  taxId: '999000021',
  percentage: 100,
  phone: '6900000000'
};
const KEY = OwnerStatement.ownerKeyOf(OWNER);
let rowSeq = 0;
const cash = (amount, ownerKey = KEY) => ({
  amount,
  date: '2026-12-05',
  type: 'cash',
  ownerKey
});
const row = (pid, term, amount, paid = 0) => ({
  _id: `ome${String(++rowSeq).padStart(6, '0')}`,
  expenseId: `e-${pid}`,
  source: 'owner-fixed',
  propertyId: pid,
  description: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
  term,
  amount,
  payments: paid ? [cash(paid)] : [],
  paid: paid >= amount - 0.005 && amount > 0
});
/** one building, one apartment of OWNER's; `months` = [[term, amount, cash], …] */
const building = (id, name, months, owners = [OWNER]) => ({
  _id: id,
  realmId: REALM_ID,
  name,
  units: [
    {
      _id: `u-${id}`,
      propertyId: `p-${id}`,
      atakNumber: `AK-${id}`,
      floor: 1,
      owners
    }
  ],
  expenses: [],
  repairs: [],
  ownerMonthlyExpenses: months.map(([t, a, c]) => row(`p-${id}`, t, a, c))
});
const ALFA = 'ΚΤΙΡΙΟ ΑΛΦΑ';
const BETA = 'ΚΤΙΡΙΟ ΒΗΤΑ';
const GAMMA = 'ΚΤΙΡΙΟ ΓΑΜΑ';
const DELTA = 'ΚΤΙΡΙΟ ΔΕΛΤΑ';
// the census's examples (stored rows: month amount / cash), January's rows only where `jan`
const EXAMPLES = {
  a: (jan) => [
    building('ba', ALFA, [
      [NOV, 100, 0],
      [DEC, 50, 100],
      ...(jan ? [[JAN, 30, 0]] : [])
    ])
  ],
  b: (jan) => [
    building('bb', ALFA, [
      [NOV, 100, 100],
      [DEC, 50, 100],
      ...(jan ? [[JAN, 30, 0]] : [])
    ])
  ],
  c: (jan) => [
    building('bca', ALFA, [[DEC, 50, 100], ...(jan ? [[JAN, 30, 0]] : [])]),
    building('bcb', BETA, [[NOV, 100, 0]])
  ],
  d: () => [
    building('bda', ALFA, [[DEC, 30, 0]]),
    building('bdb', BETA, [[NOV, 100, 0]])
  ],
  f: () => [
    building('bf', ALFA, [
      [NOV, 50, 100],
      [DEC, 100, 0]
    ])
  ],
  g: (jan) => [
    building('bg', ALFA, [[DEC, 50, 100], ...(jan ? [[JAN, 30, 0]] : [])])
  ]
};
const historyOf = (key = KEY) =>
  OwnerStatement.buildOwnerStatement(buildings, key, []).charges;
const itemsOf = (term, key = KEY) =>
  OwnerStatement.buildOwnerStatement(buildings, key, [term], undefined, 'none')
    .charges;
const blocksOf = (term, key = KEY) =>
  OwnerStatement.ownerStatementBlocks(historyOf(key), itemsOf(term, key), term);
/** a block as the PDF prints it: name, Σύνολο · Προηγούμενο · Σύνολο πληρωμής · Καταβληθέν · closing */
const five = (b) => [
  b.buildingName,
  b.subTotal,
  b.previous,
  b.total,
  b.paid,
  b.payable
];

// ── 1. the blocks ──────────────────────────────────────────────────────────────────────
describe('ownerStatementBlocks: one block per building', () => {
  it('(c) December, as the mock: ΑΛΦΑ 50 · 0 · 50 · 100 · −50 (a credit), ΒΗΤΑ (no line) 0 · 100 · 100 · 0 · 100', () => {
    buildings = EXAMPLES.c(false);
    expect(blocksOf(DEC).map(five)).toEqual([
      [ALFA, 50, 0, 50, 100, -50],
      [BETA, 0, 100, 100, 0, 100]
    ]);
    expect(blocksOf(DEC).map((b) => b.buildingId)).toEqual(['bca', 'bcb']);
  });

  it('(c) November: only ΒΗΤΑ has anything, one block equal to the page', () => {
    buildings = EXAMPLES.c(false);
    const blocks = blocksOf(NOV);
    expect(blocks.map(five)).toEqual([[BETA, 100, 0, 100, 0, 100]]);
    const { buildingId, buildingName, ...figures } = blocks[0];
    expect(figures).toEqual(
      OwnerStatement.ownerStatementPage(historyOf(), itemsOf(NOV), NOV)
    );
    expect([buildingId, buildingName]).toEqual(['bcb', BETA]);
  });

  it('(c) January: ΑΛΦΑ 30 · −50 · −20 · 0 · −20 (December’s credit carried, order CARRY), ΒΗΤΑ 0 · 100 · 100 · 0 · 100', () => {
    buildings = EXAMPLES.c(true);
    expect(blocksOf(JAN).map(five)).toEqual([
      [ALFA, 30, -50, -20, 0, -20],
      [BETA, 0, 100, 100, 0, 100]
    ]);
  });

  it('(d) December: ΑΛΦΑ (its line 30) 30 · 0 · 30 · 0 · 30, then ΒΗΤΑ 0 · 100 · 100 · 0 · 100', () => {
    buildings = EXAMPLES.d();
    expect(blocksOf(DEC).map(five)).toEqual([
      [ALFA, 30, 0, 30, 0, 30],
      [BETA, 0, 100, 100, 0, 100]
    ]);
  });

  it('a building with neither a line this month nor a carried balance has no block', () => {
    buildings = [
      building('b1', ALFA, [[DEC, 40, 0]]),
      building('b2', BETA, [[OCT, 100, 100]]) // settled: nothing carried
    ];
    expect(blocksOf(DEC).map(five)).toEqual([[ALFA, 40, 0, 40, 0, 40]]);
  });

  it("the buildings with a line, in the lines' order; then those with only a carried balance, in the order they first appear in the history", () => {
    // database order Α, Β, Γ, Δ; the history (by month) first meets Γ (September), Δ (October),
    // Β (November), Α (December); December's lines are Α's then Γ's
    buildings = [
      building('b1', ALFA, [[DEC, 10, 0]]),
      building('b2', BETA, [[NOV, 20, 0]]),
      building('b3', GAMMA, [
        [SEP, 5, 5],
        [DEC, 30, 0]
      ]),
      building('b4', DELTA, [[OCT, 40, 0]])
    ];
    expect(blocksOf(DEC).map(five)).toEqual([
      [ALFA, 10, 0, 10, 0, 10],
      [GAMMA, 30, 0, 30, 0, 30],
      [DELTA, 0, 40, 40, 0, 40],
      [BETA, 0, 20, 20, 0, 20]
    ]);
  });

  it("three buildings: each block's previous is its own building's, never another's", () => {
    buildings = [
      building('b1', ALFA, [
        [OCT, 100, 0],
        [DEC, 50, 20]
      ]),
      building('b2', BETA, [
        [NOV, 70, 200],
        [DEC, 10, 0]
      ]),
      building('b3', GAMMA, [[NOV, 25, 5]])
    ];
    const blocks = blocksOf(DEC);
    expect(blocks.map(five)).toEqual([
      [ALFA, 50, 100, 150, 20, 130],
      [BETA, 10, -130, -120, 0, -120], // November's extra 130 is carried into December (order CARRY)
      [GAMMA, 0, 20, 20, 0, 20]
    ]);
    // the three identities
    const history = historyOf();
    const items = itemsOf(DEC);
    expect(r2(blocks.reduce((s, b) => s + b.previous, 0))).toBe(
      OwnerStatement.ownerOutstandingBefore(history, DEC)
    );
    expect(r2(blocks.reduce((s, b) => s + b.payable, 0))).toBe(
      OwnerStatement.ownerStatementPage(history, items, DEC).payable
    );
  });

  it('one building: one block, the five figures of ownerStatementPage', () => {
    for (const ex of ['a', 'b', 'f', 'g']) {
      buildings = EXAMPLES[ex](true);
      for (const t of [NOV, DEC, JAN]) {
        const items = itemsOf(t);
        if (!items.length) continue;
        const blocks = blocksOf(t);
        expect(blocks).toHaveLength(1);
        const { buildingId, buildingName, ...figures } = blocks[0];
        expect(figures).toEqual(
          OwnerStatement.ownerStatementPage(historyOf(), items, t)
        );
        expect(buildingName).toBe(ALFA);
        expect(buildingId).toBe(buildings[0]._id);
      }
    }
  });
});

describe('ownerStatementBalance: what the messages name', () => {
  it('(c) December: payable 100 (ΒΗΤΑ), credit 50 (ΑΛΦΑ), previous 100', () => {
    buildings = EXAMPLES.c(false);
    const bal = OwnerStatement.ownerStatementBalance(historyOf(), itemsOf(DEC));
    expect([bal.payable, bal.credit, bal.previous]).toEqual([100, 50, 100]);
    expect(bal.blocks.map(five)).toEqual(blocksOf(DEC).map(five));
  });

  it('(b) December: payable 0, credit 50, previous 0', () => {
    buildings = EXAMPLES.b(false);
    const bal = OwnerStatement.ownerStatementBalance(historyOf(), itemsOf(DEC));
    expect([bal.payable, bal.credit, bal.previous]).toEqual([0, 50, 0]);
  });

  it('(d) December: what it was (payable 130, previous 100), no credit', () => {
    buildings = EXAMPLES.d();
    const bal = OwnerStatement.ownerStatementBalance(historyOf(), itemsOf(DEC));
    expect([bal.payable, bal.credit, bal.previous]).toEqual([130, 0, 100]);
  });

  it('several chosen months: the blocks are those of the LAST one', () => {
    buildings = EXAMPLES.c(false);
    const chosen = OwnerStatement.buildOwnerStatement(buildings, KEY, [
      NOV,
      DEC
    ]).charges;
    const bal = OwnerStatement.ownerStatementBalance(historyOf(), chosen);
    expect(bal.blocks.map(five)).toEqual(blocksOf(DEC).map(five));
    // ΒΗΤΑ's November (100, chosen) is the months' own «Υπόλοιπο οφειλής»: nothing before it
    expect([bal.payable, bal.credit, bal.previous]).toEqual([100, 50, 0]);
  });

  it('nothing chosen: null, as before', () => {
    buildings = EXAMPLES.c(false);
    expect(OwnerStatement.ownerStatementBalance(historyOf(), [])).toBeNull();
  });
});

// ── 2. the PDF: its data and its markup ────────────────────────────────────────────────
const pdfData = (term, key = KEY) =>
  StatementData.get({ ownerKey: key, term: String(term), realmId: REALM_ID });
const pdfHtml = async (term, key = KEY) => {
  const data = await pdfData(term, key);
  return ejs.renderFile(
    path.join(TEMPLATES, 'owner_statement.ejs'),
    { ...data, _: pdfHelpers },
    { root: TEMPLATES }
  );
};
const count = (s, re) => (s.match(re) || []).length;
const tbodies = (s) => s.match(/<tbody[\s>][\s\S]*?<\/tbody>/g) || [];
// the visible text of each table row, as a reader sees it
const rowTexts = (html) =>
  html
    .split(/<tr\b[^>]*>/)
    .slice(1)
    .map((t) =>
      t
        .slice(0, t.indexOf('</tr>'))
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;|\u00a0/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter((t) => t && !/^Αρ\. εκκαθαριστικού/.test(t));
const CLOSING =
  /^(Σύνολο|Προηγούμενο υπόλοιπο|Σύνολο πληρωμής|Καταβληθέν ποσό|Υπόλοιπο πληρωτέο|Πιστωτικό υπόλοιπο) -?[\d.]+,\d\d €$/;

describe('the PDF data', () => {
  it('one block: the section is today’s (its five figures, no blocks, no heading on a line)', async () => {
    buildings = EXAMPLES.a(false);
    const [nov, dec] = (await pdfData(`${NOV},${DEC}`)).tenant.rents;
    for (const s of [nov, dec]) {
      expect(s.buildingBlocks).toBeUndefined();
      expect(s.buildingCharges.some((c) => 'buildingHeading' in c)).toBe(false);
    }
    expect(dec.total).toEqual({
      subTotal: 50,
      vat: 0,
      balance: 100,
      invoiceGrandTotal: 150,
      payment: 100,
      newBalance: 50
    });
  });

  it('two blocks ((c) December): a block per building with its own five figures; the heading on each building’s first line', async () => {
    buildings = EXAMPLES.c(false);
    const [dec] = (await pdfData(DEC)).tenant.rents;
    expect(
      dec.buildingBlocks.map((b) => [
        b.buildingName,
        b.total.subTotal,
        b.total.balance,
        b.total.invoiceGrandTotal,
        b.total.payment,
        b.total.newBalance
      ])
    ).toEqual([
      [ALFA, 50, 0, 50, 100, -50],
      [BETA, 0, 100, 100, 0, 100]
    ]);
    expect(dec.buildingCharges.map((c) => c.buildingHeading)).toEqual([ALFA]);
  });

  it('two buildings with lines: the heading only above each building’s FIRST line', async () => {
    buildings = [
      building('b1', ALFA, [
        [DEC, 10, 0],
        [DEC, 11, 0]
      ]),
      building('b2', BETA, [
        [DEC, 12, 0],
        [DEC, 13, 0],
        [DEC, 14, 0]
      ])
    ];
    const [dec] = (await pdfData(DEC)).tenant.rents;
    expect(dec.buildingCharges.map((c) => c.buildingHeading)).toEqual([
      ALFA,
      undefined,
      BETA,
      undefined,
      undefined
    ]);
  });
});

describe('the PDF markup', () => {
  beforeEach(() => {
    useWords(PDF_WORDS);
    i18n.setLocale('el');
  });
  it('(c) December, as the mock: heading ΑΛΦΑ above its line, then a closing block per building; nothing adds them', async () => {
    buildings = EXAMPLES.c(false);
    const html = await pdfHtml(DEC);
    const rows = rowTexts(html).filter((t) => !/^Περιγραφή/.test(t));
    expect(rows[0]).toBe(ALFA);
    expect(rows[1]).toMatch(
      /^Λοιπά \(ΚΤΙΡΙΟ ΑΛΦΑ - ΔΟΚΙΜΗ ΕΞΟΔΟ\) .* 1 50,00 € 50,00 €$/
    );
    // after the lines and the empty rows: the two blocks, then the signature
    const tail = rows.filter(
      (t) => t === ALFA || t === BETA || CLOSING.test(t)
    );
    expect(tail).toEqual([
      ALFA,
      ALFA,
      'Σύνολο 50,00 €',
      'Προηγούμενο υπόλοιπο 0,00 €',
      'Σύνολο πληρωμής 50,00 €',
      'Καταβληθέν ποσό 100,00 €',
      'Πιστωτικό υπόλοιπο 50,00 €',
      BETA,
      'Σύνολο 0,00 €',
      'Προηγούμενο υπόλοιπο 100,00 €',
      'Σύνολο πληρωμής 100,00 €',
      'Καταβληθέν ποσό 0,00 €',
      'Υπόλοιπο πληρωτέο 100,00 €'
    ]);
    // no line asks for the buildings' net 50
    expect(html).not.toMatch(/Υπόλοιπο πληρωτέο[\s\S]{0,200}?50,00/);
    expect(count(html, /class="footer"/g)).toBe(1);
    expect(rows[rows.length - 1]).toMatch(/Υπογραφή εισπράξαντος/);
  });

  it('each closing block is a <tbody> of its own (heading + five lines); the signature is the LAST one’s last row', async () => {
    buildings = EXAMPLES.c(false);
    const html = await pdfHtml(DEC);
    const bodies = tbodies(html);
    expect(bodies).toHaveLength(3);
    const [lines, alfa, beta] = bodies;
    expect(lines).toContain('class="statement-lines"');
    expect(count(lines, /total-line/g)).toBe(0);
    for (const [body, name] of [
      [alfa, ALFA],
      [beta, BETA]
    ]) {
      expect(body).toMatch(/^<tbody class="statement-closing">/);
      expect(count(body, /total-line/g)).toBe(5);
      expect(count(body, /item-row/g)).toBe(0);
      expect(count(body, /class="statement-building"/g)).toBe(1);
      // the heading row comes first
      expect(body.indexOf('statement-building')).toBeLessThan(
        body.indexOf('total-line')
      );
      expect(rowTexts(body)[0]).toBe(name);
    }
    expect(alfa).not.toContain('class="footer"');
    expect(count(alfa, /<tr[\s>]/g)).toBe(6);
    expect(count(beta, /<tr[\s>]/g)).toBe(7);
    expect(beta.lastIndexOf('class="statement-signature"')).toBeGreaterThan(
      beta.lastIndexOf('total-line')
    );
    expect(beta).toContain('Υπογραφή εισπράξαντος');
    expect(lines).not.toContain('class="footer"');
  });

  it('the heading among the lines is a row of its own (not a charge line): the nine-row filler still counts charge lines only', async () => {
    buildings = EXAMPLES.c(false);
    const lines = tbodies(await pdfHtml(DEC))[0];
    expect(count(lines, /class="item-row"/g)).toBe(9); // 1 line + 8 empty rows
    expect(count(lines, /class="statement-building"/g)).toBe(1);
    expect(lines.indexOf('statement-building')).toBeLessThan(
      lines.indexOf('item-row')
    );
  });

  it('each heading’s name is in its own box (the stylesheet keeps it from widening the table)', async () => {
    buildings = EXAMPLES.c(false);
    const html = await pdfHtml(DEC);
    const names = [
      ...html.matchAll(
        /<tr class="statement-building">\s*<td colspan="4"><div class="statement-building-name">([^<]*)<\/div><\/td>/g
      )
    ].map((m) => m[1]);
    expect(names).toEqual([ALFA, ALFA, BETA]);
  });

  it('one building: no heading row, one closing <tbody> with the signature, as before', async () => {
    buildings = EXAMPLES.a(false);
    const html = await pdfHtml(DEC);
    expect(html).not.toContain('statement-building');
    const bodies = tbodies(html);
    expect(bodies).toHaveLength(2);
    expect(count(bodies[1], /total-line/g)).toBe(5);
    expect(count(bodies[1], /<tr[\s>]/g)).toBe(6);
    expect(rowTexts(bodies[1]).slice(0, 5)).toEqual([
      'Σύνολο 50,00 €',
      'Προηγούμενο υπόλοιπο 100,00 €',
      'Σύνολο πληρωμής 150,00 €',
      'Καταβληθέν ποσό 100,00 €',
      'Υπόλοιπο πληρωτέο 50,00 €'
    ]);
  });

  it('a building with a carried balance and no line this month: its heading and its block only (no heading among the lines)', async () => {
    buildings = EXAMPLES.d();
    const [lines, alfa, beta] = tbodies(await pdfHtml(DEC));
    expect(rowTexts(lines).filter((t) => t === ALFA || t === BETA)).toEqual([
      ALFA
    ]);
    expect(rowTexts(alfa)).toEqual([
      ALFA,
      'Σύνολο 30,00 €',
      'Προηγούμενο υπόλοιπο 0,00 €',
      'Σύνολο πληρωμής 30,00 €',
      'Καταβληθέν ποσό 0,00 €',
      'Υπόλοιπο πληρωτέο 30,00 €'
    ]);
    expect(rowTexts(beta).slice(0, 6)).toEqual([
      BETA,
      'Σύνολο 0,00 €',
      'Προηγούμενο υπόλοιπο 100,00 €',
      'Σύνολο πληρωμής 100,00 €',
      'Καταβληθέν ποσό 0,00 €',
      'Υπόλοιπο πληρωτέο 100,00 €'
    ]);
  });
});

describe('the stylesheet', () => {
  const css = fs.readFileSync(path.join(TEMPLATES, 'css/print.css'), 'utf8');
  const rule = (selector) => {
    const re = new RegExp(
      `(?:^|}|\\*/)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*{([^}]*)}`
    );
    return ((re.exec(css) || [])[1] || '').replace(/\s+/g, ' ').trim();
  };
  it('a building’s name never widens the table: it adds no width to its cell, takes the whole row and wraps, a long word included', () => {
    const r = rule('.page.owner-statement .items .statement-building-name');
    expect(r).toMatch(/(^| )width: 0;/);
    expect(r).toMatch(/min-width: 100%;/);
    expect(r).toMatch(/overflow-wrap: anywhere;/);
  });
  it('every closing block is never split', () => {
    expect(
      rule('.page.owner-statement .items tbody.statement-closing')
    ).toMatch(/break-inside: avoid;/);
  });
  it('the table’s bottom rule: under the closing line of each block that has no signature, under the last closing line where it has one', () => {
    expect(
      rule(
        '.page.owner-statement .items tbody.statement-closing:last-child tr:nth-last-child(2) td'
      )
    ).toMatch(/border-bottom: 1pt solid #555;/);
    expect(
      rule(
        '.page.owner-statement .items tbody.statement-closing:not(:last-child) tr:last-child td'
      )
    ).toMatch(/border-bottom: 1pt solid #555;/);
  });
});

// ── 3. the e-mail and the SMS ──────────────────────────────────────────────────────────
const DOCUMENTS = ['owner_statement', 'owner_rentcall'];
async function mail(template, term, key = KEY) {
  const data = await EmailData.get(key, {
    term: String(term),
    realmId: REALM_ID
  });
  const out = await EmailContent.build(
    'el',
    'EUR',
    template,
    key,
    { term },
    data
  );
  return { data, ...out };
}
async function sms(term, key = KEY) {
  posted.length = 0;
  let answer;
  const res = { status: () => res, json: (j) => (answer = j) };
  await emailManager.sendOwnerSms(
    {
      realm: REALM,
      headers: {},
      body: { ownerKeys: [key], term: String(term) }
    },
    res
  );
  const sent = posted.filter((p) => p.url === 'http://emailer/sms');
  if (!sent.length) return { error: answer?.[0]?.error };
  expect(sent).toHaveLength(1);
  return sent[0].body.text;
}
const textRows = (text) =>
  [...text.matchAll(/^([^:\n]+): (-?[\d.]+,\d\d)\u00a0€$/gm)]
    .map((m) => [m[1], m[2] + NBSP + '€'])
    .filter(([label]) => label !== 'ΔΟΚΙΜΗ ΕΞΟΔΟ');
const htmlRows = (html) =>
  [
    ...html.matchAll(
      /<tr><td[^>]*>(?:<strong>)?([^<]*)(?:<\/strong>)?<\/td><td[^>]*>(?:<strong>)?([^<]*)(?:<\/strong>)?<\/td><\/tr>/g
    )
  ]
    .map((m) => [m[1], m[2]])
    .filter(([label]) => label !== 'ΔΟΚΙΜΗ ΕΞΟΔΟ');
const eur = (n) => `${n.toFixed(2).replace('.', ',')}${NBSP}€`;
const rowsOf = (spec) =>
  spec.split(' · ').map((s) => {
    const at = s.lastIndexOf(' ');
    return [s.slice(0, at), eur(Number(s.slice(at + 1)))];
  });
const NAME = 'ΔΟΚΙΜΗ ΑΛΦΑ';
const smsOf = (mm, tail) => `Ειδοποίηση πληρωμής ${mm} - ${NAME}${tail}`;

// [example, with January's rows, term, the e-mail's rows after the charge lines, the SMS]
// The rows marked «live» are what the code before this order sent for the same stored rows
// (measured on the lab's copy of the census's fixtures, 20/12/2026).
const MESSAGES = [
  // must-hold 4/5: the credit is named
  [
    'c',
    false,
    DEC,
    'Σύνολο 50 · Ήδη καταβλημένα 100 · Υπόλοιπο οφειλής 0 · Προηγούμενο υπόλοιπο 100 · Υπόλοιπο πληρωτέο 100 · Πιστωτικό υπόλοιπο 50',
    smsOf(
      '12/2026',
      ' (50€) — Υπόλοιπο πληρωτέο: 100€ — Πιστωτικό υπόλοιπο: 50€'
    )
  ],
  [
    'b',
    false,
    DEC,
    'Σύνολο 50 · Ήδη καταβλημένα 100 · Υπόλοιπο οφειλής 0 · Πιστωτικό υπόλοιπο 50',
    smsOf('12/2026', ' (50€) — Υπόλοιπο πληρωτέο: 0€ — Πιστωτικό υπόλοιπο: 50€')
  ],
  [
    'g',
    false,
    DEC,
    'Σύνολο 50 · Ήδη καταβλημένα 100 · Υπόλοιπο οφειλής 0 · Πιστωτικό υπόλοιπο 50',
    smsOf('12/2026', ' (50€) — Υπόλοιπο πληρωτέο: 0€ — Πιστωτικό υπόλοιπο: 50€')
  ],
  [
    'f',
    false,
    NOV,
    'Σύνολο 50 · Ήδη καταβλημένα 100 · Υπόλοιπο οφειλής 0 · Πιστωτικό υπόλοιπο 50',
    smsOf('11/2026', ' (50€) — Υπόλοιπο πληρωτέο: 0€ — Πιστωτικό υπόλοιπο: 50€')
  ],
  // live, unchanged
  [
    'a',
    false,
    DEC,
    'Σύνολο 50 · Ήδη καταβλημένα 100 · Υπόλοιπο οφειλής 0 · Προηγούμενο υπόλοιπο 50 · Υπόλοιπο πληρωτέο 50',
    smsOf('12/2026', ' (50€)')
  ],
  [
    'd',
    false,
    DEC,
    'Σύνολο 30 · Προηγούμενο υπόλοιπο 100 · Υπόλοιπο πληρωτέο 130',
    smsOf('12/2026', ' (30€) — Υπόλοιπο πληρωτέο: 130€')
  ],
  // order CARRY: November's extra 50 pays December
  [
    'f',
    false,
    DEC,
    'Σύνολο 100 · Υπόλοιπο πληρωτέο 50',
    smsOf('12/2026', ' (100€) — Υπόλοιπο πληρωτέο: 50€')
  ],
  [
    'a',
    true,
    JAN,
    'Σύνολο 30 · Προηγούμενο υπόλοιπο 50 · Υπόλοιπο πληρωτέο 80',
    smsOf('01/2027', ' (30€) — Υπόλοιπο πληρωτέο: 80€')
  ],
  // order CARRY: December's extra 50 pays January's 30, 20 is left
  [
    'b',
    true,
    JAN,
    'Σύνολο 30 · Υπόλοιπο πληρωτέο 0 · Πιστωτικό υπόλοιπο 20',
    smsOf('01/2027', ' (30€) — Υπόλοιπο πληρωτέο: 0€ — Πιστωτικό υπόλοιπο: 20€')
  ],
  [
    'c',
    true,
    JAN,
    'Σύνολο 30 · Προηγούμενο υπόλοιπο 100 · Υπόλοιπο πληρωτέο 100 · Πιστωτικό υπόλοιπο 20',
    smsOf('01/2027', ' (30€) — Υπόλοιπο πληρωτέο: 100€ — Πιστωτικό υπόλοιπο: 20€')
  ],
  [
    'g',
    true,
    JAN,
    'Σύνολο 30 · Υπόλοιπο πληρωτέο 0 · Πιστωτικό υπόλοιπο 20',
    smsOf('01/2027', ' (30€) — Υπόλοιπο πληρωτέο: 0€ — Πιστωτικό υπόλοιπο: 20€')
  ]
];

describe.each(MESSAGES)(
  '(%s), January rows %s, term %i',
  (ex, jan, term, rows, smsText) => {
    beforeEach(() => useWords(EMAILER_WORDS));
    it.each(DOCUMENTS)(
      '%s: the rows of the text and of the HTML part',
      async (template) => {
        buildings = EXAMPLES[ex](jan);
        const { text, html } = await mail(template, term);
        expect(textRows(text)).toEqual(rowsOf(rows));
        expect(htmlRows(html)).toEqual(rowsOf(rows));
      }
    );
    it('the SMS', async () => {
      buildings = EXAMPLES[ex](jan);
      expect(await sms(term)).toBe(smsText);
    });
  }
);

describe('the e-mail’s credit row', () => {
  beforeEach(() => useWords(EMAILER_WORDS));
  it.each(DOCUMENTS)(
    '%s: last, after «Υπόλοιπο πληρωτέο», styled as it; its data is the balance’s',
    async (template) => {
      buildings = EXAMPLES.c(false);
      const { data, text, html } = await mail(template, DEC);
      expect([data.payable, data.previousBalance, data.credit]).toEqual([
        100, 100, 50
      ]);
      expect(text).toContain(
        `Υπόλοιπο πληρωτέο: ${eur(100)}\nΠιστωτικό υπόλοιπο: ${eur(50)}\n`
      );
      const cells = (label) => {
        const tr = html.split('<tr>').find((t) => t.includes(`>${label}<`));
        return tr.slice(0, tr.indexOf('</tr>')).replace(/>[^<]+</g, '><');
      };
      expect(cells('Πιστωτικό υπόλοιπο')).toBe(cells('Υπόλοιπο πληρωτέο'));
      expect(html.indexOf('Πιστωτικό υπόλοιπο')).toBeGreaterThan(
        html.indexOf('Υπόλοιπο πληρωτέο')
      );
      expect(html.indexOf('</table>')).toBeGreaterThan(
        html.indexOf('Πιστωτικό υπόλοιπο')
      );
    }
  );

  it('no credit: no row, the e-mail is what it was', async () => {
    buildings = EXAMPLES.d();
    const { data, text, html } = await mail('owner_statement', DEC);
    expect(data.credit).toBe(0);
    expect(text).not.toContain('Πιστωτικό');
    expect(html).not.toContain('Πιστωτικό');
  });

  it.each(['en', 'el', 'pt-BR', 'de-DE', 'es-CO', 'fr-FR'])(
    '%s: «Πιστωτικό υπόλοιπο» is said as the PDF says it',
    (lang) => {
      const read = (dir) =>
        JSON.parse(
          fs.readFileSync(
            new URL(`${dir}/${lang}.json`, import.meta.url),
            'utf8'
          )
        );
      const pdf = read('../../../pdfgenerator/templates/locales')[
        'Credit balance'
      ];
      expect(pdf).toBeTruthy();
      expect(read('../../../emailer/src/locales')['Credit balance']).toBe(pdf);
    }
  );
});

// ── 4. random organisations: the identities ────────────────────────────────────────────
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
/** 1–3 buildings of 1–2 apartments held by owners of one pool (co-owned apartments, owners in several
 * buildings), months with no line in some building, payments by row (part, full, above the amount). */
function randomOrg(seed) {
  const rnd = prng(seed);
  const int = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = (list) => list[Math.floor(rnd() * list.length)];
  const pool = Array.from({ length: int(1, 3) }, (_, i) => ({
    name: `ΔΟΚΙΜΗ ΙΔΙΟΚΤΗΤΗΣ ${seed}-${i}`,
    taxId: `9990000${30 + i}`,
    phone: '6900000000'
  }));
  const months = [SEP, OCT, NOV, DEC, JAN];
  const out = [];
  for (let b = 0; b < int(1, 3); b++) {
    const units = [];
    for (let u = 0; u < int(1, 2); u++) {
      const first = pick(pool);
      let owners = [{ ...first, percentage: 100 }];
      if (pool.length > 1 && rnd() < 0.35)
        owners = [
          { ...first, percentage: 60 },
          { ...pick(pool.filter((o) => o !== first)), percentage: 40 }
        ];
      units.push({
        _id: `u${seed}-${b}-${u}`,
        propertyId: `p${seed}-${b}-${u}`,
        atakNumber: `AK${b}${u}`,
        floor: u,
        owners
      });
    }
    const rows = [];
    for (const unit of units)
      for (const t of months) {
        if (rnd() < 0.45) continue;
        const amount = int(1, 30000) / 100;
        const pays = [];
        if (rnd() < 0.5)
          pays.push(
            cash(
              r2(amount * pick([0.25, 0.5, 1, 1, 1.4, 3])),
              OwnerStatement.ownerKeyOf(pick(unit.owners))
            )
          );
        rows.push({
          _id: `ome${String(++rowSeq).padStart(6, '0')}`,
          expenseId: `x${b}`,
          source: 'owner-fixed',
          propertyId: unit.propertyId,
          description: 'ΔΟΚΙΜΗ ΕΞΟΔΟ',
          term: t,
          amount,
          payments: pays,
          paid: false
        });
      }
    out.push({
      _id: `b${seed}-${b}`,
      realmId: REALM_ID,
      name: `ΚΤΙΡΙΟ ${seed}-${b}`,
      units,
      expenses: [],
      repairs: [],
      ownerMonthlyExpenses: rows
    });
  }
  return out;
}

describe('random organisations', () => {
  it('the identities of the blocks and of the balance, for every owner and month', async () => {
    const seen = {
      pages: 0,
      multi: 0,
      credit: 0,
      mixed: 0,
      carriedOnly: 0,
      single: 0,
      pdf: 0
    };
    for (let seed = 1; seed <= 400; seed++) {
      buildings = randomOrg(seed);
      const keys = new Set(
        buildings.flatMap((b) =>
          b.units.flatMap((u) => u.owners.map(OwnerStatement.ownerKeyOf))
        )
      );
      for (const key of keys) {
        const history = historyOf(key);
        const inBuildings = new Set(history.map((c) => c.buildingId)).size;
        for (const t of [...new Set(history.map((c) => c.term))]) {
          const items = itemsOf(t, key);
          if (!items.length) continue;
          seen.pages++;
          const blocks = OwnerStatement.ownerStatementBlocks(history, items, t);
          const page = OwnerStatement.ownerStatementPage(history, items, t);
          // A's identities, to the cent
          expect(r2(blocks.reduce((s, b) => s + b.previous, 0))).toBe(
            OwnerStatement.ownerOutstandingBefore(history, t)
          );
          expect(r2(blocks.reduce((s, b) => s + b.payable, 0))).toBe(
            page.payable
          );
          for (const b of blocks) {
            expect(b.total).toBe(r2(b.previous + b.subTotal));
            expect(b.payable).toBe(r2(b.total - b.paid));
            const own = items.filter((c) => c.buildingId === b.buildingId);
            expect(b.subTotal).toBe(r2(own.reduce((s, c) => s + c.amount, 0)));
            expect(b.paid).toBe(r2(own.reduce((s, c) => s + c.paidAmount, 0)));
            if (!own.length) {
              seen.carriedOnly++;
              expect(Math.abs(b.previous)).toBeGreaterThan(0.005);
            }
          }
          expect(new Set(blocks.map((b) => b.buildingId)).size).toBe(
            blocks.length
          );
          if (inBuildings === 1) {
            seen.single++;
            expect(blocks).toHaveLength(1);
            const { buildingId: _id, buildingName: _name, ...figures } = blocks[0];
            expect(figures).toEqual(page);
          }
          if (blocks.length > 1) seen.multi++;
          // the balance of a message with this month chosen
          const bal = OwnerStatement.ownerStatementBalance(history, items);
          const outstanding = items.reduce((s, c) => r2(s + c.outstanding), 0);
          expect(r2(bal.payable - bal.credit)).toBe(page.payable);
          expect(bal.payable).toBeGreaterThanOrEqual(0);
          expect(bal.credit).toBeGreaterThanOrEqual(0);
          expect(bal.previous).toBe(r2(bal.payable - outstanding));
          if (bal.credit > 0.005) seen.credit++;
          if (bal.credit > 0.005 && bal.payable > 0.005) seen.mixed++;
          if (bal.credit <= 0.005 && page.payable >= 0) {
            expect([bal.payable, bal.previous]).toEqual([
              page.payable,
              r2(page.payable - outstanding)
            ]);
          }
          // one building: the PDF data is today's (no blocks, the page's five figures)
          if (inBuildings === 1 && seen.single % 7 === 0) {
            seen.pdf++;
            const s = (await pdfData(t, key)).tenant.rents[0];
            expect(s.buildingBlocks).toBeUndefined();
            expect(s.buildingCharges.some((c) => 'buildingHeading' in c)).toBe(
              false
            );
            expect([
              s.total.subTotal,
              s.total.balance,
              s.total.invoiceGrandTotal,
              s.total.payment,
              s.total.newBalance
            ]).toEqual([
              page.subTotal,
              page.previous,
              page.total,
              page.paid,
              page.payable
            ]);
          }
        }
      }
    }
    // the generator reaches every branch
    expect(seen.pages).toBeGreaterThan(1000);
    expect(seen.multi).toBeGreaterThan(200);
    expect(seen.credit).toBeGreaterThan(100);
    expect(seen.mixed).toBeGreaterThan(20);
    expect(seen.carriedOnly).toBeGreaterThan(50);
    expect(seen.single).toBeGreaterThan(200);
    expect(seen.pdf).toBeGreaterThan(20);
  }, 300000);
});
