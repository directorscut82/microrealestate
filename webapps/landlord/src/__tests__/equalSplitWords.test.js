/* eslint-env node, jest */
/**
 * FORMWORDS W3 (owner's decision of 26/12/2026): «Ισομερής» divides by SHARE — one per tenant in
 * the building and one for each unit without a tenant — and its words now say so. Only the values
 * of two keys change (the method's helper, and the calculation line with its singular twin), in
 * the landlord app's six files and, for the line, in the PDF's six; the keys and every caller
 * stay. The per-unit «vacant-unit share» line does not change.
 */
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '../../../..');
const LOCALES = ['el', 'en', 'fr-FR', 'de-DE', 'es-CO', 'pt-BR'];
const app = (l) =>
  JSON.parse(
    fs.readFileSync(
      path.join(REPO, `webapps/landlord/locales/${l}/common.json`),
      'utf8'
    )
  );
const pdf = (l) =>
  JSON.parse(
    fs.readFileSync(
      path.join(REPO, `services/pdfgenerator/templates/locales/${l}.json`),
      'utf8'
    )
  );
const HELPER = 'Split equally among all units';
const LINE = '{{total}} € ÷ {{count}} units = {{share}} €';
const VACANT = 'vacant-unit share: {{pool}} € ÷ {{count}} units = {{share}} €';
const placeholders = (s) => (s.match(/\{\{\w+\}\}/g) || []).sort();
const render = (s, v) => s.replace(/\{\{(\w+)\}\}/g, (m, k) => v[k] ?? m);

describe('the Greek the owner approved, character for character', () => {
  it('the helper of «Ισομερής»', () => {
    expect(app('el')[HELPER]).toBe(
      'Ισομερής κατανομή: ένα μερίδιο ανά ενοικιαστή και ένα για κάθε μονάδα χωρίς ενοικιαστή'
    );
  });
  it('the calculation line on the screen, plural and singular', () => {
    expect(app('el')[LINE]).toBe(
      '{{total}} € ÷ {{count}} μερίδια = {{share}} €'
    );
    expect(app('el')[`${LINE}_one`]).toBe(
      '{{total}} € ÷ {{count}} μερίδιο = {{share}} €'
    );
    expect(
      render(app('el')[LINE], { total: '100,00', count: 3, share: '33,33' })
    ).toBe('100,00 € ÷ 3 μερίδια = 33,33 €');
  });
  it('the calculation line on the PDF', () => {
    expect(pdf('el')[LINE]).toBe(
      '{{total}} € ÷ {{count}} μερίδια = {{share}} €'
    );
  });
  it('the per-unit «vacant-unit share» line is unchanged', () => {
    expect(app('el')[VACANT]).toBe(
      'μερίδιο κενής μονάδας: {{pool}} € ÷ {{count}} μονάδες = {{share}} €'
    );
    expect(app('el')[`${VACANT}_one`]).toBe(
      'μερίδιο κενής μονάδας: {{pool}} € ÷ {{count}} μονάδα = {{share}} €'
    );
  });
});

describe('every language says «share», never «unit», and keeps the placeholders', () => {
  const UNIT =
    /\b(units?|lots?|Einheit(en)?|unidad(es)?|unidade(s)?)\b|μονάδ(α|ες)\s*=/i;
  it.each(LOCALES)('%s: the screen', (l) => {
    const d = app(l);
    for (const k of [LINE, `${LINE}_one`]) {
      expect(typeof d[k]).toBe('string');
      expect(placeholders(d[k])).toEqual(placeholders(LINE));
      expect(d[k]).not.toMatch(UNIT);
    }
    expect(d[HELPER]).not.toBe(HELPER);
  });
  it.each(LOCALES)('%s: the PDF', (l) => {
    const d = pdf(l);
    expect(placeholders(d[LINE])).toEqual(placeholders(LINE));
    expect(d[LINE]).not.toMatch(UNIT);
  });
});

describe('the keys and their callers stay', () => {
  const src = (f) => fs.readFileSync(path.join(REPO, f), 'utf8');
  it.each([
    'webapps/landlord/src/components/buildings/ExpenseFormDialog.js',
    'webapps/landlord/src/components/buildings/MonthlyStatement.js'
  ])('%s still names the helper by its key', (f) => {
    expect(src(f)).toContain(`equal: '${HELPER}'`);
  });
  it('the breakdown and the PDF still ask for the line by its key', () => {
    expect(
      src('webapps/landlord/src/components/buildings/BuildingExpensePanel.js')
    ).toContain(`t('${LINE}'`);
    expect(
      src('services/pdfgenerator/templates/partials/invoicebody.ejs')
    ).toContain(`_.t('${LINE}'`);
  });
});
