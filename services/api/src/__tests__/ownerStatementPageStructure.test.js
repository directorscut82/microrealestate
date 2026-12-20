/* eslint-env node, jest */
/**
 * An owner statement that runs over one sheet breaks cleanly (order OVL).
 *
 * What a sheet looks like is Chromium's work and is measured on real PDFs (spec 92). What
 * Chromium needs is decided HERE, in the markup and in the stylesheet, and that can be
 * pinned without a browser:
 *   - every month's table carries, in its <thead>, the reference block and then the column
 *     heading, so each sheet the table continues on repeats them;
 *   - the five closing lines are a <tbody> of their own (never split across sheets), and
 *     the signature is that <tbody>'s last row: Chromium does not keep a block that
 *     follows the table with the table's last rows, and it printed alone;
 *   - the column heading of the receipt and the rent notices stays where it was: the flag
 *     of invoicebody.ejs is off by default;
 *   - the rules that make Chromium use that structure are in print.css, and no other
 *     document's page margin moved.
 *
 * It renders the REAL templates with their REAL helpers and Greek locale file
 * (cross-workspace imports, as carriedShareOnPaper.test.js does).
 */
import ejs from 'ejs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PDF = path.resolve(HERE, '../../../pdfgenerator');
const TEMPLATES = path.join(PDF, 'templates');

const pick = (mod, name) => mod[name] ?? mod.default?.[name] ?? mod.default;

const line = (i, extra = {}) => ({
  type: 'management_fee',
  amount: 10 + i,
  description: `ΔΟΚΙΜΗ ΓΡΑΜΜΗ ${i}`,
  buildingName: 'ΟΔΟΣ ΑΛΦΑ 1',
  coOwners: [],
  basis: null,
  ...extra
});

// a dozen lines, some of them co-owned (a label that wraps)
const month = (term, ref) => ({
  term,
  period: term,
  billingReference: ref,
  documentDate: '19/12/2026',
  propertyAddress: '',
  preTaxAmounts: [],
  buildingCharges: Array.from({ length: 12 }, (_x, i) =>
    line(
      i + 1,
      i % 4 === 3
        ? {
            coOwners: [
              { name: 'ΔΟΚΙΜΗ ΑΛΦΑ', percentage: 50, amount: 5 },
              { name: 'ΔΟΚΙΜΗ ΒΗΤΑ', percentage: 50, amount: 5 }
            ]
          }
        : {}
    )
  ),
  discounts: [],
  debts: [],
  charges: [],
  vats: [],
  _omitCharges: true,
  total: {
    subTotal: 150,
    vat: 0,
    balance: 0,
    grandTotal: 150,
    invoiceGrandTotal: 150,
    payment: 0,
    newBalance: 150
  }
});

const MONTHS = [
  month(2026010100, '01_26_99000011'),
  month(2026020100, '02_26_99000011')
];

describe('the owner statement, as markup', () => {
  let _;
  let pages;
  const render = (file, rents) =>
    ejs.renderFile(
      path.join(TEMPLATES, file),
      {
        tenant: {
          name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
          isCompany: false,
          companyInfo: { vatNumber: '999000011' },
          contacts: [],
          addresses: [],
          contract: { lease: { timeRange: 'months' } },
          rents
        },
        landlord: { hasAddress: false, locale: 'el', currency: 'EUR' },
        documentActor: {
          role: 'owner',
          name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
          taxId: '999000012',
          phone: '',
          email: '',
          address: null
        },
        cssUrl: 'file:///print.css',
        logoUrl: '',
        _
      },
      { root: TEMPLATES }
    );
  // one entry per sheet-bearing section of the document
  const sections = (html) =>
    html
      .split('<div class="page ')
      .slice(1)
      .map((s) => `<div class="page ${s}`);

  beforeAll(async () => {
    const mod = await import(
      '../../../pdfgenerator/src/utils/templatefunctions.js'
    );
    _ = pick(mod, 'default')({ locale: 'el', currency: 'EUR' });
    pages = sections(await render('owner_statement.ejs', MONTHS));
  });

  const HEADING = '<th>Περιγραφή</th>';
  const count = (s, re) => (s.match(re) || []).length;
  const thead = (s) => /<thead[\s>][\s\S]*?<\/thead>/.exec(s)?.[0] ?? '';
  const tbodies = (s) => s.match(/<tbody[\s>][\s\S]*?<\/tbody>/g) || [];

  it('one section per month, each with ONE table head', () => {
    expect(pages).toHaveLength(MONTHS.length);
    for (const p of pages) {
      expect(count(p, /<thead[\s>]/g)).toBe(1);
      expect(count(p, /<table[\s>]/g)).toBe(1);
    }
  });

  it('the reference block is in the head, before the column heading', () => {
    pages.forEach((p, i) => {
      const head = thead(p);
      const at = head.indexOf('class="reference"');
      expect(at).toBeGreaterThan(-1);
      expect(head).toContain('Αρ. εκκαθαριστικού');
      expect(head).toContain('Περίοδος');
      expect(head).toContain(MONTHS[i].billingReference);
      expect(head.indexOf(HEADING)).toBeGreaterThan(at);
      // …and nowhere else: it is not printed above the table as well
      expect(count(p, /class="reference"/g)).toBe(1);
    });
  });

  it('the column heading is printed once per table, in the head', () => {
    for (const p of pages) {
      expect(count(p, new RegExp(HEADING, 'g'))).toBe(1);
      expect(thead(p)).toContain(HEADING);
      for (const th of ['Ποσότητα', 'Τιμή μονάδας']) {
        expect(count(p, new RegExp(`<th>${th}</th>`, 'g'))).toBe(1);
      }
      expect(count(p, /<th>Σύνολο<\/th>/g)).toBe(1);
    }
  });

  it('the five closing lines are a <tbody> of their own, after the lines', () => {
    for (const p of pages) {
      const bodies = tbodies(p);
      expect(bodies).toHaveLength(2);
      const [lines, closing] = bodies;
      expect(count(lines, /item-row/g)).toBeGreaterThan(0);
      expect(count(lines, /total-line/g)).toBe(0);
      expect(count(closing, /total-line/g)).toBe(5);
      expect(count(closing, /item-row/g)).toBe(0);
      expect(closing).toContain('Υπόλοιπο πληρωτέο');
    }
  });

  it('the signature is the last row of that <tbody>: it cannot be left alone', () => {
    for (const p of pages) {
      const closing = tbodies(p)[1];
      expect(count(p, /class="footer"/g)).toBe(1);
      expect(count(closing, /<tr[\s>]/g)).toBe(6);
      expect(closing.lastIndexOf('class="footer"')).toBeGreaterThan(
        closing.lastIndexOf('total-line')
      );
      expect(
        closing.lastIndexOf('class="statement-signature"')
      ).toBeGreaterThan(closing.lastIndexOf('total-line'));
      expect(closing).toContain('Υπογραφή εισπράξαντος');
      // …and nowhere else
      expect(tbodies(p)[0]).not.toContain('class="footer"');
      expect(thead(p)).not.toContain('class="footer"');
      expect(p.indexOf('</table>')).toBeGreaterThan(
        p.indexOf('class="footer"')
      );
    }
  });

  it('what it prints is the same as before: every line, every figure', () => {
    for (const p of pages) {
      expect(count(p, /class="item-row"/g)).toBe(12 + 0);
      for (const i of [1, 12]) expect(p).toContain(`ΔΟΚΙΜΗ ΓΡΑΜΜΗ ${i})`);
      expect(p).toContain('150,00');
      expect(p).toContain('ΕΚΚΑΘΑΡΙΣΤΙΚΟ ΕΞΟΔΩΝ ΙΔΙΟΚΤΗΤΗ');
      expect(p).toContain('Υπογραφή εισπράξαντος');
    }
  });

  describe.each(['invoice.ejs', 'rentcall.ejs'])(
    '%s keeps its column heading (the flag is off by default)',
    (file) => {
      let html;
      beforeAll(async () => {
        html = await render(file, MONTHS);
      });
      it('exactly once per table, and no table head was added', () => {
        const tables = count(html, /<table[\s>]/g);
        expect(tables).toBe(MONTHS.length);
        expect(count(html, new RegExp(HEADING, 'g'))).toBe(tables);
        expect(count(html, /<thead[\s>]/g)).toBe(0);
      });
      it('the heading row is the first row of the table, as before', () => {
        for (const t of html.split('<table').slice(1)) {
          expect(t.indexOf(HEADING)).toBeGreaterThan(-1);
          expect(t.indexOf('item-row')).toBeGreaterThan(t.indexOf(HEADING));
        }
      });
    }
  );
});

// order STB: a month of two buildings closes each on its own
describe('the owner statement of two buildings, as markup', () => {
  let html;
  const twoBuildings = () => {
    const m = month(2026120100, '12_26_99000011');
    m.buildingCharges = m.buildingCharges.map((c, i) => ({
      ...c,
      buildingName: i < 6 ? 'ΟΔΟΣ ΑΛΦΑ 1' : 'ΟΔΟΣ ΒΗΤΑ 2',
      ...(i === 0 ? { buildingHeading: 'ΟΔΟΣ ΑΛΦΑ 1' } : {}),
      ...(i === 6 ? { buildingHeading: 'ΟΔΟΣ ΒΗΤΑ 2' } : {})
    }));
    const total = (subTotal, balance, payment) => ({
      subTotal,
      vat: 0,
      balance,
      invoiceGrandTotal: subTotal + balance,
      payment,
      newBalance: subTotal + balance - payment
    });
    m.buildingBlocks = [
      { buildingName: 'ΟΔΟΣ ΑΛΦΑ 1', total: total(80, 0, 130) },
      { buildingName: 'ΟΔΟΣ ΒΗΤΑ 2', total: total(70, 100, 0) }
    ];
    return m;
  };
  beforeAll(async () => {
    const mod = await import(
      '../../../pdfgenerator/src/utils/templatefunctions.js'
    );
    const _ = pick(mod, 'default')({ locale: 'el', currency: 'EUR' });
    html = await ejs.renderFile(
      path.join(TEMPLATES, 'owner_statement.ejs'),
      {
        tenant: {
          name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
          isCompany: false,
          companyInfo: { vatNumber: '999000011' },
          contacts: [],
          addresses: [],
          contract: { lease: { timeRange: 'months' } },
          rents: [twoBuildings()]
        },
        landlord: { hasAddress: false, locale: 'el', currency: 'EUR' },
        documentActor: {
          role: 'owner',
          name: 'ΔΟΚΙΜΗ ΒΗΤΑ',
          taxId: '999000012',
          phone: '',
          email: '',
          address: null
        },
        cssUrl: 'file:///print.css',
        logoUrl: '',
        _
      },
      { root: TEMPLATES }
    );
  });
  const count = (s, re) => (s.match(re) || []).length;
  const tbodies = (s) => s.match(/<tbody[\s>][\s\S]*?<\/tbody>/g) || [];
  it('the lines, then one closing <tbody> per building: the building’s name, then its five lines', () => {
    const [lines, ...closing] = tbodies(html);
    expect(closing).toHaveLength(2);
    expect(count(lines, /class="statement-building"/g)).toBe(2);
    expect(count(lines, /total-line/g)).toBe(0);
    closing.forEach((b, i) => {
      expect(b).toMatch(/^<tbody class="statement-closing">/);
      expect(count(b, /class="statement-building"/g)).toBe(1);
      expect(b.indexOf('statement-building')).toBeLessThan(
        b.indexOf('total-line')
      );
      expect(b).toContain(['ΟΔΟΣ ΑΛΦΑ 1', 'ΟΔΟΣ ΒΗΤΑ 2'][i]);
      expect(count(b, /total-line/g)).toBe(5);
    });
    expect(closing[0]).toContain('Πιστωτικό υπόλοιπο');
    expect(closing[1]).toContain('Υπόλοιπο πληρωτέο');
  });
  it('the signature is the last row of the LAST block only', () => {
    const [, first, last] = tbodies(html);
    expect(count(html, /class="footer"/g)).toBe(1);
    expect(first).not.toContain('class="footer"');
    expect(count(first, /<tr[\s>]/g)).toBe(6);
    expect(count(last, /<tr[\s>]/g)).toBe(7);
    expect(last.lastIndexOf('class="statement-signature"')).toBeGreaterThan(
      last.lastIndexOf('total-line')
    );
  });
  it('the heading rows are not charge lines: the filler still counts the twelve lines (no empty row)', () => {
    expect(count(tbodies(html)[0], /class="item-row"/g)).toBe(12);
  });
});

describe('the stylesheet', () => {
  const css = fs.readFileSync(path.join(TEMPLATES, 'css/print.css'), 'utf8');
  // the declarations of the FIRST rule whose selector list is exactly `selector`
  const rule = (selector) => {
    const re = new RegExp(
      `(?:^|}|\\*/)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*{([^}]*)}`
    );
    return (re.exec(css) || [])[1] || '';
  };
  const norm = (s) => s.replace(/\s+/g, ' ').trim();

  it('the owner statement has its own named page, 10 mm top and bottom', () => {
    expect(norm(rule('@page owner-statement'))).toMatch(/margin: 10mm 0;?/);
    expect(norm(rule('.page.owner-statement'))).toMatch(
      /page: owner-statement;/
    );
  });

  it("every other document's page keeps no margin", () => {
    expect(norm(rule('@page'))).toMatch(/size: A4 portrait; margin: 0;/);
    expect(css.match(/@page\s*[\w:-]*\s*{/g)).toHaveLength(2);
  });

  it('the closing lines and the signature are never split', () => {
    expect(
      norm(rule('.page.owner-statement .items tbody.statement-closing'))
    ).toMatch(/break-inside: avoid;/);
  });

  it('each month starts on a new sheet', () => {
    expect(norm(rule('.page.owner-statement + .page.owner-statement'))).toMatch(
      /break-before: page;/
    );
  });
});
