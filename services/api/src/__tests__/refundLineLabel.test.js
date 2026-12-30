/* eslint-env node, jest */
/**
 * A building line carried onto a rent from another month (`forTerm`) whose amount is
 * below 0 — a credit: the bill of that month fell after the month had closed — is named
 * «… · επιστροφή για Νοέμβριο 2026» where a positive one says «… · για Νοέμβριο 2026»
 * (the landlord's wording, 30/12/2026), and its amount is printed with the minus sign
 * the app prints («−16,00 €»). Never a repair; below −0,005 after rounding, as the
 * server reads a credit line (rentmanager.ts `_negativeExpenseSum`).
 *
 * One table of cases (fixtures/refundLine.cases.json) for every printer: the printed
 * notice and receipt, the rent-call e-mail in text and HTML, the SMS here; the landlord
 * app in webapps/landlord/src/__tests__/refundLineLabel.test.jsx. The pdfgenerator and
 * the emailer have no suite of their own: their REAL templates, helpers and locale files
 * are rendered here, as carriedShareOnPaper.test.js does.
 */
import { createRequire } from 'module';
import { execFileSync } from 'child_process';
import ejs from 'ejs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { rentSmsAmounts } from '../managers/smstext.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../../..');
const PDF = path.join(REPO, 'services/pdfgenerator');
const MAIL = path.join(REPO, 'services/emailer/src');
const TABLE = JSON.parse(
  fs.readFileSync(path.join(HERE, 'fixtures/refundLine.cases.json'), 'utf8')
);
const LANGS = Object.keys(TABLE.words);
const MINUS = '\u2212';
const own = {
  description: 'Κοινόχρηστο Ρεύμα',
  amount: 20,
  buildingName: 'ΟΔΟΣ ΑΛΦΑ 1',
  type: 'electricity_common',
  propertyId: 'p1',
  expenseId: 'power'
};
const caseOf = (name) => TABLE.cases.find((c) => c.name === name);
const pick = (mod, name) => mod[name] ?? mod.default?.[name] ?? mod.default;
const text = (html) =>
  html
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
// what follows the line's own name, as the case asks, with the month of the table
// (the same for every printer: a term names a month only when it parses strictly)
const suffixOf = (c, lang) =>
  c.expect === 'none'
    ? ''
    : ` · ${TABLE.words[lang][c.expect].replace('{{month}}', c.month[lang])}`;
// the amount as the package prints it, with the minus sign on a line named a refund
const amountOf = (c, lang, helpers) => {
  const printed = helpers({ locale: lang, currency: 'EUR' }).formatNumber(
    c.line.amount,
    'currency'
  );
  return c.expect === 'refund' ? printed.replace(/^-/, MINUS) : printed;
};
const allCases = () => {
  const rows = [];
  for (const c of TABLE.cases)
    for (const lang of LANGS) rows.push([c.name, lang, c]);
  return rows;
};

describe('the printed notice and receipt', () => {
  let helpers;
  let body;
  beforeAll(async () => {
    helpers = pick(
      await import('../../../pdfgenerator/src/utils/templatefunctions.js'),
      'default'
    );
    body = fs.readFileSync(
      path.join(PDF, 'templates/partials/invoicebody.ejs'),
      'utf8'
    );
  });
  const rows = (lines, locale) =>
    ejs
      .render(body, {
        rent: {
          preTaxAmounts: [{ description: 'ΔΟΚΙΜΗ ΑΛΦΑ Δ1', amount: 300 }],
          buildingCharges: lines,
          discounts: [],
          debts: [],
          charges: []
        },
        _: helpers({ locale, currency: 'EUR' })
      })
      .split(/<tr class="item-row">/)
      .slice(1)
      .map(text)
      .filter((r) => r.length);
  const bare = (c, locale) =>
    rows([{ ...c.line, forTerm: undefined }], locale)[1][0];

  it.each(allCases())('pdf line: %s, in %s', (_name, lang, c) => {
    const [, line] = rows([c.line], lang);
    // a refund is held together by no-break spaces, as on screen: it may wrap after its
    // first word, never inside «για Νοέμβριο 2026»
    const suffix = suffixOf(c, lang);
    expect(line[0]).toBe(
      bare(c, lang) +
        (c.expect === 'refund'
          ? ` ·\u00a0${suffix.slice(3).replace(/ /g, '\u00a0').replace('\u00a0', ' ')}`
          : suffix)
    );
    expect(line[2]).toBe(amountOf(c, lang, helpers));
    expect(line[3]).toBe(amountOf(c, lang, helpers));
  });

  it('pdf line: the Greek of the landlord, and the list adds up', () => {
    const credit = caseOf('a negative carried line').line;
    const lines = rows([own, credit], 'el');
    expect(lines[2][0].replace(/\u00a0/g, ' ')).toBe(
      'Κοινόχρηστο Ρεύμα  (ΟΔΟΣ ΑΛΦΑ 1 - Κοινόχρηστο Ρεύμα) · επιστροφή για Νοέμβριο 2026'
    );
    expect(lines[2][3].replace(/\u00a0/g, ' ')).toBe(`${MINUS}16,00 €`);
    // 300 + 20 − 16 = 304, the month's bill
    const figure = (s) =>
      Number(
        s
          .replace(MINUS, '-')
          .replace(/[^\d,-]/g, '')
          .replace(',', '.')
      );
    expect(lines.reduce((s, l) => s + figure(l[3]), 0)).toBe(304);
    // a positive carried line keeps «για», its amount as it always was
    const positive = rows([{ ...credit, amount: 30 }], 'el')[1];
    expect(positive[0]).toMatch(/\) · για Νοέμβριο 2026$/);
    expect(positive[3].replace(/\u00a0/g, ' ')).toBe('30,00 €');
  });

  it.each(LANGS)('pdf words in %s', (lang) => {
    const s = JSON.parse(
      fs.readFileSync(
        path.join(PDF, 'templates/locales', `${lang}.json`),
        'utf8'
      )
    );
    expect(s['for {{month}}']).toBe(TABLE.words[lang].for);
    expect(s['refund for {{month}}']).toBe(TABLE.words[lang].refund);
    const keys = Object.keys(s);
    expect(keys.indexOf('refund for {{month}}')).toBe(
      keys.indexOf('for {{month}}') + 1
    );
  });

  it('pdf words: the languages of the table are every language of the PDFs', () => {
    expect(
      fs
        .readdirSync(path.join(PDF, 'templates/locales'))
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.replace('.json', ''))
        .sort()
    ).toEqual([...LANGS].sort());
  });
});

describe('the rent-call e-mail', () => {
  let helpers;
  beforeAll(async () => {
    helpers = pick(
      await import('../../../emailer/src/utils/templatefunctions.js'),
      'default'
    );
    // the emailer's own copy of the i18n module, configured as its index.ts does
    const emailerI18n = await import(
      createRequire(path.join(MAIL, 'index.ts')).resolve('i18n')
    );
    (emailerI18n.default ?? emailerI18n).configure({
      locales: ['en', 'fr-FR', 'pt-BR', 'de-DE', 'es-CO', 'el'],
      directory: path.join(MAIL, 'locales'),
      updateFiles: false
    });
  });
  const mail = (file, lines, locale) =>
    ejs.renderFile(path.join(MAIL, 'emailparts/contents/rentcall', file), {
      landlord: {
        name: 'ΔΟΚΙΜΗ',
        hasBankInfo: false,
        hasContact: false,
        hasAddress: false
      },
      tenant: {
        name: 'ΔΟΚΙΜΗ ΑΛΦΑ',
        street1: '',
        zipCode: '',
        city: '',
        contract: { lease: { timeRange: 'months' } },
        rents: [
          {
            term: TABLE.term,
            preTaxAmounts: [{ description: 'ΔΟΚΙΜΗ ΑΛΦΑ Δ1', amount: 300 }],
            charges: [],
            buildingCharges: lines,
            total: {
              discount: 0,
              debts: 0,
              vat: 0,
              balance: 0,
              grandTotal:
                300 + lines.reduce((s, l) => s + (Number(l.amount) || 0), 0)
            }
          }
        ]
      },
      period: String(TABLE.term),
      _: helpers({ locale, currency: 'EUR' })
    });
  const plain = async (lines, locale) =>
    (await mail('body_text.ejs', lines, locale))
      .replace(/\u00a0/g, ' ')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.startsWith('- '));
  const html = async (lines, locale) =>
    (await mail('body_html.ejs', lines, locale))
      .split(/<tr>/)
      .map(text)
      .filter((r) => r.length === 2);
  const nameOf = (c) => `${c.line.buildingName} - ${c.line.description}`;

  it.each(allCases())('mail text line: %s, in %s', async (_name, lang, c) => {
    const lines = await plain([c.line], lang);
    expect(lines[1]).toBe(
      `- ${nameOf(c)}${suffixOf(c, lang)}: ${amountOf(c, lang, helpers).replace(/\u00a0/g, ' ')}`
    );
  });

  it.each(allCases())('mail html line: %s, in %s', async (_name, lang, c) => {
    const rows = await html([c.line], lang);
    expect(rows[1]).toEqual([
      `${nameOf(c)}${suffixOf(c, lang)}`,
      amountOf(c, lang, helpers)
    ]);
  });

  it('mail text line: the Greek of the landlord, and the list adds up', async () => {
    const credit = caseOf('a negative carried line').line;
    const lines = await plain([own, credit], 'el');
    expect(lines).toEqual([
      '- ΔΟΚΙΜΗ ΑΛΦΑ Δ1: 300,00 €',
      '- ΟΔΟΣ ΑΛΦΑ 1 - Κοινόχρηστο Ρεύμα: 20,00 €',
      `- ΟΔΟΣ ΑΛΦΑ 1 - Κοινόχρηστο Ρεύμα · επιστροφή για Νοέμβριο 2026: ${MINUS}16,00 €`
    ]);
    const all = (await mail('body_text.ejs', [own, credit], 'el')).replace(
      /\u00a0/g,
      ' '
    );
    expect(all).toContain('Σύνολο: 304,00 €');
  });

  it('mail html line: the Greek of the landlord', async () => {
    const credit = caseOf('a negative carried line').line;
    const rows = (await html([own, credit], 'el')).map((r) =>
      r.map((cell) => cell.replace(/\u00a0/g, ' '))
    );
    expect(rows.slice(0, 3)).toEqual([
      ['ΔΟΚΙΜΗ ΑΛΦΑ Δ1', '300,00 €'],
      ['ΟΔΟΣ ΑΛΦΑ 1 - Κοινόχρηστο Ρεύμα', '20,00 €'],
      [
        'ΟΔΟΣ ΑΛΦΑ 1 - Κοινόχρηστο Ρεύμα · επιστροφή για Νοέμβριο 2026',
        `${MINUS}16,00 €`
      ]
    ]);
  });

  it.each(LANGS)('mail words in %s', (lang) => {
    const s = JSON.parse(
      fs.readFileSync(path.join(MAIL, 'locales', `${lang}.json`), 'utf8')
    );
    expect(s['for {{month}}']).toBe(TABLE.words[lang].for);
    expect(s['refund for {{month}}']).toBe(TABLE.words[lang].refund);
    const keys = Object.keys(s);
    expect(keys.indexOf('refund for {{month}}')).toBe(
      keys.indexOf('for {{month}}') + 1
    );
  });

  it('mail words: the languages of the table are every language of the e-mails', () => {
    expect(
      fs
        .readdirSync(path.join(MAIL, 'locales'))
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.replace('.json', ''))
        .sort()
    ).toEqual([...LANGS].sort());
  });
});

describe('the rent SMS', () => {
  // The SMS is written in Greek only and names a carried month as «Κοινόχρ 11/2026»
  // (smstext.ts): a refund is «Κοινόχρ επιστροφή 11/2026: −16€».
  const sms = (lines) =>
    rentSmsAmounts({
      term: TABLE.term,
      total: {
        preTaxAmount: 300,
        balance: 0,
        grandTotal: 300 + lines.reduce((s, l) => s + (Number(l.amount) || 0), 0)
      },
      buildingCharges: lines
    });
  const fmt = (n) =>
    n.toLocaleString('el-GR', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 2
    }) + '€';

  it.each(TABLE.cases.map((c) => [c.name, c]))('sms item: %s', (_name, c) => {
    const out = sms([c.line]);
    const amount = Number(c.line.amount) || 0;
    const month = c.sms;
    if (c.line.type === 'repair') {
      // a repair is never a carried share in the SMS: «Επισκευή», whatever its sign
      expect(out).not.toContain('επιστροφή');
      expect(out).not.toContain('Κοινόχρ ');
      return;
    }
    if (c.expect === 'refund') {
      expect(out).toContain(
        `Κοινόχρ επιστροφή ${month}: ${fmt(amount).replace(/^-/, MINUS)}`
      );
    } else if (c.expect === 'for' && amount) {
      expect(out).toContain(`Κοινόχρ ${month}: ${fmt(amount)}`);
    }
    expect(out.includes('επιστροφή')).toBe(c.expect === 'refund');
    // a month is named exactly where the other printers name one
    expect(/Κοινόχρ (επιστροφή )?\d\d\/\d{4}/.test(out)).toBe(
      c.expect !== 'none' && amount !== 0
    );
  });

  it('sms item: the credit beside the month’s own line, and the SMS adds up', () => {
    const credit = caseOf('a negative carried line').line;
    expect(sms([own, credit])).toBe(
      ` (Ενοίκιο: 300€, Κοινόχρ: 20€, Κοινόχρ επιστροφή 11/2026: ${MINUS}16€, ΣΥΝΟΛΟ: 304€)`
    );
    // a credit larger than the month's own lines
    expect(
      sms([
        { ...own, amount: 10 },
        { ...credit, amount: -30 }
      ])
    ).toBe(
      ` (Ενοίκιο: 300€, Κοινόχρ: 10€, Κοινόχρ επιστροφή 11/2026: ${MINUS}30€, ΣΥΝΟΛΟ: 280€)`
    );
  });

  it('sms item: two lines of one month are one item, named by their sum', () => {
    const credit = caseOf('a negative carried line').line;
    expect(sms([{ ...credit, amount: 30 }, credit])).toBe(
      ' (Ενοίκιο: 300€, Κοινόχρ 11/2026: 14€, ΣΥΝΟΛΟ: 314€)'
    );
    expect(sms([{ ...credit, amount: 10 }, credit])).toBe(
      ` (Ενοίκιο: 300€, Κοινόχρ επιστροφή 11/2026: ${MINUS}6€, ΣΥΝΟΛΟ: 294€)`
    );
  });
});

describe('the four printers under three clocks', () => {
  // A term is a UTC wall-clock value and every printer reads it in UTC: on the local
  // clock, Pacific/Kiritimati (which skipped 31 December 1994) printed 1994123100 as
  // January 1995 in the PDF and the e-mail and December 1994 in the app and the SMS.
  // The zone of a process is read once, before moment loads: each zone is a child
  // process, fixtures/refundLineClocks.mts, started with TZ set.
  const TSX = path.join(REPO, 'node_modules/.bin/tsx');
  const run = (zone) =>
    JSON.parse(
      execFileSync(TSX, [path.join(HERE, 'fixtures/refundLineClocks.mts')], {
        env: { ...process.env, TZ: zone },
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 120_000
      })
    );
  it.each(['UTC', 'Europe/Athens', 'Pacific/Kiritimati'])(
    'clocks: in %s, the app, the PDF, the e-mail and the SMS name the month of the table',
    (zone) => {
      const out = run(zone);
      expect(out.zone).toBe(zone);
      expect(out.rows).toHaveLength(TABLE.cases.length * LANGS.length);
      for (const row of out.rows) {
        const c = caseOf(row.name);
        const want =
          c.expect === 'none'
            ? ''
            : `· ${TABLE.words[row.lang][c.expect].replace('{{month}}', c.month[row.lang])}`;
        const where = `${zone}, ${row.lang}, ${row.name}`;
        expect({
          where,
          app: row.app,
          pdf: row.pdf,
          mailText: row.mailText,
          mailHtml: row.mailHtml
        }).toEqual({
          where,
          app: want,
          pdf: want,
          mailText: want,
          mailHtml: want
        });
        if (row.lang === 'el') {
          const amount = Number(c.line.amount) || 0;
          const listed =
            c.expect !== 'none' && c.line.type !== 'repair' && amount !== 0;
          expect({ where, sms: row.sms }).toEqual({
            where,
            sms: listed
              ? `Κοινόχρ ${c.expect === 'refund' ? 'επιστροφή ' : ''}${c.sms}`
              : ''
          });
        }
      }
    },
    180_000
  );
});
