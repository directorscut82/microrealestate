/* eslint-env node, jest */
import 'moment/locale/de';
import 'moment/locale/el';
import 'moment/locale/es';
import 'moment/locale/fr';
import 'moment/locale/pt-br';
import { buildingLineLabel, forMonthSuffix } from '../utils/lineLabels';
import { _allocationBullet } from '../components/payment/PaymentTabs';
import fs from 'fs';
import { MonthlyBreakdown } from '../components/rents/RentTable';
import moment from 'moment';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// A building line carried onto a rent from another month (`forTerm`) whose amount is
// below 0 — a credit: the bill of that month fell after the month had closed — is named
// «… · επιστροφή για Νοέμβριο 2026» where a positive one says «… · για Νοέμβριο 2026»
// (the landlord's wording, 30/12/2026). The same table of cases is read by the api's
// suite for the PDF, the e-mail and the SMS: refundLine.cases.json.

const TABLE = JSON.parse(
  fs.readFileSync(
    path.join(
      __dirname,
      '../../../../services/api/src/__tests__/fixtures/refundLine.cases.json'
    ),
    'utf8'
  )
);
const LANGS = Object.keys(TABLE.words);
const MOMENT_LOCALE = {
  el: 'el',
  en: 'en',
  'fr-FR': 'fr',
  'de-DE': 'de',
  'es-CO': 'es',
  'pt-BR': 'pt-br'
};
const strings = (lang) =>
  JSON.parse(
    fs.readFileSync(
      path.join(__dirname, `../../locales/${lang}/common.json`),
      'utf8'
    )
  );
const tOf = (lang) => {
  const s = strings(lang);
  return (key, values = {}) =>
    (s[key] ?? key).replace(/\{\{(\w+)\}\}/g, (m, name) => values[name] ?? m);
};
const NBSP = '\u00a0';

jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => {
    // eslint-disable-next-line global-require
    const s = require('../../locales/el/common.json');
    return {
      lang: 'el',
      t: (key, values = {}) =>
        (s[key] ?? key).replace(
          /\{\{(\w+)\}\}/g,
          (m, name) => values[name] ?? m
        )
    };
  }
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) => `[${value}]`
}));

// the suffix the case asks for, in a language, from the app's own month name
function expectedSuffix(c, lang) {
  if (c.expect === 'none') return '';
  // the month of the table: every printer reads a term alike (strictly)
  const phrase = TABLE.words[lang][c.expect]
    .replace('{{month}}', c.month[lang])
    .replace(/ /g, NBSP);
  // held together, as «· για Νοέμβριο 2026» is; a refund may wrap after its first word
  // (the whole of it was wider than a phone's column)
  return ` ·${NBSP}${c.expect === 'refund' ? phrase.replace(NBSP, ' ') : phrase}`;
}

afterEach(() => moment.locale('el'));

describe('the app names a carried line by the table', () => {
  const rows = [];
  for (const c of TABLE.cases)
    for (const lang of LANGS) rows.push([c.name, lang, c]);
  it.each(rows)('app suffix: %s, in %s', (_name, lang, c) => {
    moment.locale(MOMENT_LOCALE[lang]);
    expect(forMonthSuffix(tOf(lang), c.line, lang)).toBe(
      expectedSuffix(c, lang)
    );
  });

  it.each(TABLE.cases.map((c) => [c.name, c]))(
    'app label: %s, in Greek, the whole name',
    (_name, c) => {
      const t = tOf('el');
      const label = buildingLineLabel(t, c.line, 'el');
      const bare = buildingLineLabel(
        t,
        { ...c.line, forTerm: undefined },
        'el'
      );
      expect(label).toBe(bare + expectedSuffix(c, 'el'));
    }
  );

  it('app suffix: the Greek of the landlord, word for word', () => {
    const t = tOf('el');
    const line = TABLE.cases.find(
      (c) => c.name === 'a negative carried line'
    ).line;
    expect(forMonthSuffix(t, line, 'el').replace(/\u00a0/g, ' ')).toBe(
      ' · επιστροφή για Νοέμβριο 2026'
    );
    expect(
      forMonthSuffix(t, { ...line, amount: 30 }, 'el').replace(/\u00a0/g, ' ')
    ).toBe(' · για Νοέμβριο 2026');
  });
});

describe('the app shows it where a rent lists its lines', () => {
  const line = (name) => TABLE.cases.find((c) => c.name === name).line;
  const hover = (buildingCharges) =>
    renderToStaticMarkup(
      <MonthlyBreakdown
        rentAmounts={{
          preTaxAmounts: [{ description: 'ΔΟΚΙΜΗ ΑΛΦΑ Δ1', amount: 300 }],
          charges: [],
          buildingCharges,
          discount: 0,
          additionalCosts: 0,
          rent: 300 + buildingCharges.reduce((s, c) => s + c.amount, 0)
        }}
      />
    ).replace(/\u00a0/g, ' ');

  it('app rents hover: the credit is a refund, the expense line is as it was', () => {
    const own = line('a positive line with no forTerm');
    const credit = line('a negative carried line');
    const html = hover([own, credit]);
    expect(html).toContain(
      '<span class="ml-1 shrink-0 whitespace-nowrap">· επιστροφή για Νοέμβριο 2026</span>'
    );
    expect(html).toContain('[-16]');
    expect(html.match(/επιστροφή/g)).toHaveLength(1);
    // the lines add up to the month's amount: 300 + 20 − 16
    expect(html).toContain('[304]');
  });

  // A payment is never named after a credit line (it is netted off the others: order 1),
  // in every resolver of PaymentTabs.js _resolveLineSource; never «επιστροφή» beside it.
  const bullet = (entry, rent) => {
    const { lead, paren } = _allocationBullet(
      entry,
      tOf('el'),
      rent,
      undefined,
      'el'
    );
    return `${lead}${paren}`.replace(/\u00a0/g, ' ');
  };
  const NAME = 'Κοινόχρηστο Ρεύμα (ΟΔΟΣ ΑΛΦΑ 1 - Κοινόχρηστο Ρεύμα)';
  const LEAD = 'Πληρωμή κοινοχρήστου - ';

  it('app saved payment: an old attribution (no line key) is named by the first line that is no credit', () => {
    const credit = line('a negative carried line');
    const own = {
      ...line('a positive line with no forTerm'),
      description: 'ΔΟΚΙΜΗ ΝΕΡΟ',
      type: 'water_common'
    };
    expect(
      bullet(
        { category: 'buildingCharge', amount: 4 },
        { buildingCharges: [credit, own] }
      )
    ).toBe(
      'Πληρωμή κοινοχρήστου - Κοινόχρηστο Νερό (ΟΔΟΣ ΑΛΦΑ 1 - ΔΟΚΙΜΗ ΝΕΡΟ)'
    );
    // with no credit line, the first line, as before
    expect(
      bullet(
        { category: 'buildingCharge', amount: 4 },
        { buildingCharges: [{ ...credit, amount: 30 }, own] }
      )
    ).toBe(`${LEAD}${NAME} · για Νοέμβριο 2026`);
    // only credit lines: no line to name
    expect(
      bullet(
        { category: 'buildingCharge', amount: 4 },
        { buildingCharges: [credit] }
      )
    ).toBe('Πληρωμή κοινοχρήστου');
  });

  it('app saved payment: an old repair attribution is never named by a credit line', () => {
    const credit = line('a negative carried line');
    const own = line('a positive line with no forTerm');
    expect(
      bullet(
        { category: 'repair', amount: 4 },
        { buildingCharges: [credit, own] }
      )
    ).toBe(
      `Πληρωμή επισκευής - Κοινόχρηστο Ρεύμα (ΟΔΟΣ ΑΛΦΑ 1 - Κοινόχρηστο Ρεύμα)`
    );
  });

  it('app saved payment: a key a credit line shares names the line that was paid', () => {
    // (a carried line is keyed by what it is: paymentAllocation.js buildingLineKey; the
    // two lines share it and differ in the name their rows were given)
    const credit = {
      ...line('a negative carried line'),
      description: 'ΔΟΚΙΜΗ ΠΙΣΤΩΣΗ'
    };
    const paid = { ...credit, amount: 30, description: 'ΔΟΚΙΜΗ ΧΡΕΩΣΗ' };
    const key = 'building:p1:power:2611';
    expect(
      bullet(
        { category: 'buildingCharge', lineKey: key, amount: 4 },
        { buildingCharges: [credit, paid] }
      )
    ).toBe(
      `${LEAD}Κοινόχρηστο Ρεύμα (ΟΔΟΣ ΑΛΦΑ 1 - ΔΟΚΙΜΗ ΧΡΕΩΣΗ) · για Νοέμβριο 2026`
    );
    // the credit line's own key alone (it cannot be paid after order 1): its name and
    // month, never «επιστροφή» beside a positive paid amount
    expect(
      bullet(
        { category: 'buildingCharge', lineKey: key, amount: 4 },
        { buildingCharges: [credit] }
      )
    ).toBe(
      `${LEAD}Κοινόχρηστο Ρεύμα (ΟΔΟΣ ΑΛΦΑ 1 - ΔΟΚΙΜΗ ΠΙΣΤΩΣΗ) · για Νοέμβριο 2026`
    );
  });

  it('app saved payment: never «επιστροφή», whatever line it resolves to', () => {
    const credit = line('a negative carried line');
    for (const entry of [
      { category: 'buildingCharge', amount: 4 },
      { category: 'repair', amount: 4 },
      { category: 'buildingCharge', lineKey: 'building:0', amount: 4 },
      {
        category: 'buildingCharge',
        lineKey: 'building:p1:power:2611',
        amount: 4
      }
    ]) {
      expect(bullet(entry, { buildingCharges: [credit] })).not.toContain(
        'επιστροφή'
      );
      expect(
        bullet(entry, { buildingCharges: [credit, { ...credit, amount: 30 }] })
      ).not.toContain('επιστροφή');
    }
  });
});

describe('app words: every language of the app has the new key', () => {
  it.each(LANGS)('app words in %s', (lang) => {
    const s = strings(lang);
    expect(s['for {{month}}']).toBe(TABLE.words[lang].for);
    expect(s['refund for {{month}}']).toBe(TABLE.words[lang].refund);
    // beside its neighbour, not at the end of the file
    const keys = Object.keys(s);
    expect(keys.indexOf('refund for {{month}}')).toBe(
      keys.indexOf('for {{month}}') + 1
    );
  });

  it('app words: the languages of the table are every language of the app', () => {
    expect(
      fs.readdirSync(path.join(__dirname, '../../locales')).sort()
    ).toEqual([...LANGS].sort());
  });
});
