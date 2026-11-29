/* eslint-env node, jest */
/**
 * A refusal the api writes in Greek is created by refusal(): the error carries `el: true`
 * (the shared error handler puts it in the body; see errorHandlerEl.test.js), and the
 * screens show a server's text only when it is marked.
 */
import fs from 'fs';
import path from 'path';
import ts from 'typescript';
import { fileURLToPath } from 'url';
import { ServiceError } from '@microrealestate/common';
import { refusal } from '../utils/refusal.js';

describe('refusal()', () => {
  it('is a ServiceError with the text, the status and el === true', () => {
    const error = refusal('Κείμενο.', 409);
    expect(error).toBeInstanceOf(ServiceError);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('Κείμενο.');
    expect(error.statusCode).toBe(409);
    expect(error.el).toBe(true);
  });

  it('carries the mark as its own property, and marks nothing else', () => {
    expect(Object.prototype.hasOwnProperty.call(refusal('Κείμενο.', 422), 'el')).toBe(
      true
    );
    expect(new ServiceError('Κείμενο.', 422).el).toBeUndefined();
    expect(ServiceError.prototype.el).toBeUndefined();
    refusal('Κείμενο.', 422);
    expect(new ServiceError('Κείμενο.', 422).el).toBeUndefined();
  });
});

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function sourceFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '__tests__' || entry.name === '__mocks__') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

// The text of every `<callee>(<text>, <status>)` in a piece of source, for a `new ServiceError`
// or a refusal(): what is written up to the status argument.
function callTexts(code, callee, file) {
  const found = [];
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const visit = (node) => {
    const isCall =
      callee === 'ServiceError'
        ? ts.isNewExpression(node) && node.expression.getText(source) === callee
        : ts.isCallExpression(node) && node.expression.getText(source) === callee;
    if (isCall && node.arguments?.length) {
      found.push({ file, text: node.arguments[0].getText(source) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

// ... in every source file of the api.
function textsOf(callee) {
  return sourceFiles(SRC).flatMap((file) =>
    callTexts(fs.readFileSync(file, 'utf8'), callee, path.relative(SRC, file))
  );
}

const GREEK_LETTER = /[\u0370-\u03FF\u1F00-\u1FFF]/;

// The text of a caught error inside a text: `.message` (err.message, err?.message), String(err),
// and an interpolated bare `${err}` / `${error}` / `${e}` (also the tail of `${err?.message || err}`).
const CAUGHT_ERROR_TEXT =
  /\.message\b|\bString\(\s*(?:err|error|e|cerr|ex)\b|\$\{[^}]*\b(?:err|error|e|cerr|ex)\s*\}/;

// Sentences with Greek in them that are NOT a Greek sentence written by the api, so they
// stay `new ServiceError(...)`: marked, a screen would print English (or a library's text)
// on a Greek page. Each is named by a piece of its own text, not by where it is.
const UNMARKED_ON_PURPOSE = [
  ['PDF does not look like an E9 declaration', 'an English sentence that quotes Greek'],
  ['E9 PDF contains only land plots', 'an English sentence that quotes Greek'],
  [
    'Cannot record a payment for the «Λοιποί ιδιοκτήτες» placeholder',
    'an English sentence that quotes Greek'
  ],
  [
    'Cannot set contact info on the «Λοιποί ιδιοκτήτες» placeholder',
    'an English sentence that quotes Greek'
  ],
  ['cannot be split by χιλιοστά', 'an English sentence that quotes Greek'],
  [
    'Αποτυχία αποθήκευσης πληρωμής επισκευής',
    'a Greek sentence followed by a technical tail'
  ]
];

describe('the api\'s refusals written in Greek', () => {
  const texts = textsOf('ServiceError');
  const refusals = textsOf('refusal');

  it('the check sees the sources (it is not looking at nothing)', () => {
    expect(texts.length).toBeGreaterThan(300);
    expect(texts.filter(({ text }) => GREEK_LETTER.test(text)).length).toBeGreaterThan(
      0
    );
  });

  it('no `new ServiceError(` has a Greek sentence: those are refusal(...)', () => {
    const unmarked = texts
      .filter(({ text }) => GREEK_LETTER.test(text))
      .filter(
        ({ text }) => !UNMARKED_ON_PURPOSE.some(([quoted]) => text.includes(quoted))
      )
      .map(({ file, text }) => `${file}: ${text.replace(/\s+/g, ' ').slice(0, 80)}`);
    expect(unmarked).toEqual([]);
  });

  it('each sentence left unmarked on purpose is still there, exactly once', () => {
    for (const [quoted] of UNMARKED_ON_PURPOSE) {
      const hits = texts.filter(({ text }) => text.includes(quoted));
      expect([quoted, hits.length]).toEqual([quoted, 1]);
    }
  });

  it('no refusal(...) puts the text of a caught error in its own text', () => {
    const offenders = refusals
      .filter(({ text }) => CAUGHT_ERROR_TEXT.test(text))
      .map(({ file, text }) => `${file}: ${text.replace(/\s+/g, ' ').slice(0, 80)}`);
    expect(offenders).toEqual([]);
  });

  it('that check catches a planted line, and lets the api\'s own texts through', () => {
    const planted = [
      'throw refusal(`Κάτι πήγε στραβά: ${err.message}`, 422);',
      'throw refusal(`Αποτυχία αποθήκευσης πληρωμής επισκευής: ${err?.message || err}`, 500);',
      'throw refusal(`Κάτι: ${String(error)}`, 422);',
      'throw refusal(`Κάτι: ${error}`, 422);',
      'throw refusal(`Κάτι: ${e}`, 422);',
      "throw refusal('Κάτι: ' + String(err), 422);",
      "throw refusal('Κάτι: ' + e.message, 422);"
    ];
    for (const line of planted) {
      const [call] = callTexts(line, 'refusal', 'planted.ts');
      expect([line, CAUGHT_ERROR_TEXT.test(call.text)]).toEqual([line, true]);
    }
    const own = [
      'throw refusal(`Το κτίριο ${buildingId} δεν βρέθηκε`, 404);',
      'throw refusal(`Ο IBAN «${m}» δεν είναι έγκυρος.`, 422);',
      'throw refusal(`Κάτι ${Math.floor(MAX / (1024 * 1024))}MB`, 413);',
      "throw refusal(row?.error || 'Η αποθήκευση του λογαριασμού απέτυχε', status);",
      'throw refusal(message, 422);'
    ];
    for (const line of own) {
      const [call] = callTexts(line, 'refusal', 'own.ts');
      expect([line, CAUGHT_ERROR_TEXT.test(call.text)]).toEqual([line, false]);
    }
  });

  it('the refusals a screen prints are refusal(...): nothing printed in Greek is lost', () => {
    // UnitList.js (add, update, remove a unit) and PaymentReceiptDialog.js (parse, confirm)
    const shownByAScreen = [
      'Η ιδιοκατοίκηση απαιτεί συνδεδεμένο ακίνητο',
      'Η μονάδα είναι ενοικιασμένη — τερματίστε πρώτα τη μίσθωση',
      'Το ακίνητο είναι μισθωμένο. Η αποσύνδεση',
      'Η μονάδα δεν μπορεί να διαγραφεί: υπάρχουν καταχωρημένες καταβολές ιδιοκτήτη',
      'Ο συνολικός όγκος των αρχείων υπερβαίνει',
      "'Δεν βρέθηκαν αρχεία'",
      "'Δεν βρέθηκαν πληρωμές'",
      'Κάθε πληρωμή πρέπει να έχει ποσό μεγαλύτερο του μηδενός',
      'δεν είναι έγκυρος (λάθος ψηφίο ελέγχου)',
      'Ελέγξτε τον IBAN της απόδειξης',
      'Η επισκευή δεν έχει καταχωρημένο κόστος'
    ];
    for (const shown of shownByAScreen) {
      const hits = refusals.filter(({ text }) => text.includes(shown));
      expect([shown, hits.length > 0]).toEqual([shown, true]);
    }
  });
});
