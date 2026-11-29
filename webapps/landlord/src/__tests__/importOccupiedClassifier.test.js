/* eslint-env node, jest */
/**
 * The import's result toast counts a refused row as «occupied by another tenant» when the
 * api says so: the old English refusal, or the approved Greek sentence. The Greek one counts
 * only when the api MARKED it (`el === true`) and the text BEGINS with the sentence; a 422
 * that merely contains the phrase keeps its own reason.
 */
import fs from 'fs';
import path from 'path';
import { _isOccupiedRefusal } from '../components/tenants/ImportTenantDialog';

const SENTENCE =
  'Το ακίνητο είναι ήδη μισθωμένο στον ενοικιαστή ΔΟΚΙΜΗ ΑΛΦΑ σε αυτή την περίοδο.';
const marked = (message) => ({ status: 422, message, el: true });

describe('the Greek sentence', () => {
  it('marked, and beginning with the approved start: occupied', () => {
    expect(_isOccupiedRefusal(422, marked(SENTENCE))).toBe(true);
    expect(
      _isOccupiedRefusal(
        422,
        marked(
          'Το ακίνητο είναι ήδη μισθωμένο στον ενοικιαστή undefined σε αυτή την περίοδο.'
        )
      )
    ).toBe(true);
  });

  it('the same text, not marked: not occupied', () => {
    expect(_isOccupiedRefusal(422, { status: 422, message: SENTENCE })).toBe(
      false
    );
    expect(
      _isOccupiedRefusal(422, { status: 422, message: SENTENCE, el: false })
    ).toBe(false);
    expect(
      _isOccupiedRefusal(422, { status: 422, message: SENTENCE, el: 'true' })
    ).toBe(false);
  });

  it('an English 422 that quotes the phrase: not occupied', () => {
    expect(
      _isOccupiedRefusal(422, {
        status: 422,
        message: 'Invalid date: SER-είναι ήδη μισθωμένο στον ενοικιαστή'
      })
    ).toBe(false);
  });

  it('a marked refusal that only CONTAINS the phrase after other text: not occupied', () => {
    expect(
      _isOccupiedRefusal(
        422,
        marked(
          'Ακίνητο #1, δαπάνη «Το ακίνητο είναι ήδη μισθωμένο στον ενοικιαστή »: οι ημερομηνίες πρέπει να είναι από 01/09/2026 έως 31/08/2027, και το «Από» όχι μετά το «Έως».'
        )
      )
    ).toBe(false);
    expect(_isOccupiedRefusal(422, marked(`Σφάλμα: ${SENTENCE}`))).toBe(false);
    expect(
      _isOccupiedRefusal(
        422,
        marked('Το ακίνητο είναι ήδη μισθωμένο στον ενοικιαστήν')
      )
    ).toBe(false);
  });

  it('only a 422 is a refusal of this kind', () => {
    expect(_isOccupiedRefusal(409, marked(SENTENCE))).toBe(false);
    expect(_isOccupiedRefusal(500, marked(SENTENCE))).toBe(false);
    expect(_isOccupiedRefusal(undefined, marked(SENTENCE))).toBe(false);
  });
});

describe('the old English texts are classified as before', () => {
  it('«already assigned» and «occupied», in the message or the error', () => {
    expect(
      _isOccupiedRefusal(422, {
        message:
          'Property is already assigned to another tenant during this period: X'
      })
    ).toBe(true);
    expect(_isOccupiedRefusal(422, { error: 'Property occupied' })).toBe(true);
    expect(_isOccupiedRefusal(422, { message: 'ALREADY ASSIGNED' })).toBe(true);
  });

  it('other texts, other statuses and an empty answer are not', () => {
    expect(_isOccupiedRefusal(422, { message: 'Invalid date: 31/02/2026' })).toBe(
      false
    );
    expect(
      _isOccupiedRefusal(409, { message: 'already assigned to another tenant' })
    ).toBe(false);
    expect(_isOccupiedRefusal(422, undefined)).toBe(false);
    expect(_isOccupiedRefusal(422, {})).toBe(false);
  });
});

describe('the import result uses the function', () => {
  it('the reason of a failed row is decided by it, not by a pattern of its own', () => {
    const source = fs.readFileSync(
      path.resolve(__dirname, '../components/tenants/ImportTenantDialog.js'),
      'utf8'
    );
    expect(source).toContain(
      '_isOccupiedRefusal(status, err?.response?.data)'
    );
    expect(source).not.toMatch(/\/already assigned\|occupied\|/);
  });
});
