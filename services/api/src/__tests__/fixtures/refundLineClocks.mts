// What each of the four printers names for every case of refundLine.cases.json, under the time zone of THIS process. Run by refundLineLabel.test.js
// as a child process with TZ set before anything loads (a zone cannot be changed once
// moment and the Date of a process have read it): `TZ=Pacific/Kiritimati tsx <this file>`.
// (the table holds 1994123100, a day Pacific/Kiritimati skipped: its local month there
// is January.) Prints one JSON object: { zone, rows: [{ name, lang, app, pdf, mailText, mailHtml, sms }] },
// each the text that follows the line's own name («· για …», «· επιστροφή για …» or '')
// and, for the SMS, its dated item («Κοινόχρ 12/1994» …, or '').
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../../../../..');
const PDF = path.join(REPO, 'services/pdfgenerator');
const MAIL = path.join(REPO, 'services/emailer/src');
const WEB = path.join(REPO, 'webapps/landlord');
const table = JSON.parse(
  fs.readFileSync(path.join(HERE, 'refundLine.cases.json'), 'utf8')
);
const req = createRequire(path.join(MAIL, 'index.ts'));
const ejs = req('ejs');
const i18n = req('i18n');
const moment = createRequire(path.join(WEB, 'package.json'))('moment');
for (const l of ['el', 'de', 'fr', 'es', 'pt-br'])
  createRequire(path.join(WEB, 'package.json'))(`moment/locale/${l}`);
const pick = (m: any) => m.default?.default ?? m.default ?? m;
const pdfHelpers = pick(
  await import(path.join(PDF, 'src/utils/templatefunctions.ts'))
);
const mailHelpers = pick(
  await import(path.join(MAIL, 'utils/templatefunctions.ts'))
);
const labels = await import(path.join(WEB, 'src/utils/lineLabels.js'));
const sms = await import(
  path.join(REPO, 'services/api/src/managers/smstext.ts')
);
const rentSmsAmounts = sms.rentSmsAmounts ?? sms.default?.rentSmsAmounts;
const LANGS = Object.keys(table.words);
const ML: Record<string, string> = {
  el: 'el',
  en: 'en',
  'fr-FR': 'fr',
  'de-DE': 'de',
  'es-CO': 'es',
  'pt-BR': 'pt-br'
};
const body = fs.readFileSync(
  path.join(PDF, 'templates/partials/invoicebody.ejs'),
  'utf8'
);
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ')
    .replace(/\u00a0/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
const after = (s: string | undefined) => {
  const at = (s || '').indexOf(' · ');
  return at < 0
    ? ''
    : (s || '')
        .slice(at + 1)
        .replace(/\u00a0/g, ' ')
        .trim();
};

const lines = table.cases.map((c: any) => ({ name: c.name, line: c.line }));
const rows: any[] = [];
for (const { name, line } of lines) {
  for (const lang of LANGS) {
    const row: any = { name, lang };
    moment.locale(ML[lang]);
    const strings = JSON.parse(
      fs.readFileSync(path.join(WEB, `locales/${lang}/common.json`), 'utf8')
    );
    const t = (k: string, v: any = {}) =>
      (strings[k] ?? k).replace(
        /\{\{(\w+)\}\}/g,
        (m: string, n: string) => v[n] ?? m
      );
    row.app = labels
      .forMonthSuffix(t, line, lang)
      .replace(/\u00a0/g, ' ')
      .replace(/^ · /, '· ')
      .trim();
    i18n.configure({
      locales: LANGS,
      directory: path.join(PDF, 'templates/locales'),
      updateFiles: false
    });
    const pdfRows = ejs
      .render(body, {
        rent: {
          preTaxAmounts: [],
          buildingCharges: [line],
          discounts: [],
          debts: [],
          charges: []
        },
        _: pdfHelpers({ locale: lang, currency: 'EUR' })
      })
      .split(/<tr class="item-row">/)
      .slice(1)
      .map(text)
      .filter((r: string[]) => r.length);
    row.pdf = after(pdfRows[0]?.[0]);
    i18n.configure({
      locales: LANGS,
      directory: path.join(MAIL, 'locales'),
      updateFiles: false
    });
    const data = {
      landlord: {
        name: 'ΔΟΚΙΜΗ',
        hasBankInfo: false,
        hasContact: false,
        hasAddress: false
      },
      tenant: {
        name: 'ΔΟΚΙΜΗ',
        street1: '',
        zipCode: '',
        city: '',
        contract: { lease: { timeRange: 'months' } },
        rents: [
          {
            term: table.term,
            preTaxAmounts: [{ description: 'ΔΟΚΙΜΗ', amount: 300 }],
            charges: [],
            buildingCharges: [line],
            total: {
              discount: 0,
              debts: 0,
              vat: 0,
              balance: 0,
              grandTotal: 300
            }
          }
        ]
      },
      period: String(table.term),
      _: mailHelpers({ locale: lang, currency: 'EUR' })
    };
    const plain = (
      await ejs.renderFile(
        path.join(MAIL, 'emailparts/contents/rentcall/body_text.ejs'),
        data
      )
    )
      .replace(/\u00a0/g, ' ')
      .split('\n')
      .map((l: string) => l.trim())
      .filter(
        (l: string) => l.startsWith('- ') && l.includes(line.description)
      );
    row.mailText = after(plain[0]?.replace(/: [^:]*$/, ''));
    const html = (
      await ejs.renderFile(
        path.join(MAIL, 'emailparts/contents/rentcall/body_html.ejs'),
        data
      )
    )
      .split(/<tr>/)
      .map(text)
      .filter(
        (r: string[]) => r.length === 2 && r[0].includes(line.description)
      );
    row.mailHtml = after(html[0]?.[0]);
    if (lang === 'el') {
      const out = rentSmsAmounts({
        term: table.term,
        total: {
          preTaxAmount: 300,
          balance: 0,
          grandTotal: 300 + (Number(line.amount) || 0)
        },
        buildingCharges: [line]
      });
      row.sms = (out.match(/Κοινόχρ (επιστροφή )?\d\d\/\d{4}/) || [''])[0];
    }
    rows.push(row);
  }
}
process.stdout.write(
  JSON.stringify({
    zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    rows
  })
);
