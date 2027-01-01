/**
 * @jest-environment jsdom
 */
import 'moment/locale/el';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react-dom/test-utils';
import { createRoot } from 'react-dom/client';
import { InboxCard } from '../components/InboxBell';
import React from 'react';

// ALBUM-1, repair 3 (the owner's answer, 02/01/2027): a photo of an album with nothing of a bill
// stays with the album's bill, AND THE CARD SAYS SO: «+1 φωτογραφία χωρίς στοιχεία λογαριασμού»
// under the card's title, in its muted meta line; for 2 or more the plural; for 0, a missing field,
// a legacy row or a value that is no count, nothing. Through the real el strings and the plural
// rule next-translate applies (`<key>_<count>`, then `<key>_<Intl plural rule>`, then the key).
// Synthetic data only.

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('next-translate/useTranslation', () => ({
  __esModule: true,
  default: () => {
    // eslint-disable-next-line global-require
    const strings = require('../../locales/el/common.json');
    const rules = new Intl.PluralRules('el');
    const keyOf = (key, values) => {
      if (typeof values.count !== 'number') return key;
      if (strings[`${key}_${values.count}`] !== undefined) return `${key}_${values.count}`;
      if (strings[`${key}_${rules.select(values.count)}`] !== undefined) return `${key}_${rules.select(values.count)}`;
      return key;
    };
    return {
      lang: 'el',
      t: (key, values = {}) =>
        (strings[keyOf(key, values)] || key).replace(/\{\{(\w+)\}\}/g, (m, name) => values[name] ?? m)
    };
  }
}));
jest.mock('next/router', () => ({
  __esModule: true,
  useRouter: () => ({ query: { organization: 'tb-org' }, push() {} })
}));
jest.mock('../utils/fetch', () => ({
  apiFetcher: () => ({}),
  setOrganizationId: () => {}
}));
jest.mock('../components/NumberFormat', () => ({
  __esModule: true,
  default: ({ value }) =>
    value === undefined || value === null || Number.isNaN(value)
      ? '—'
      : `${Number(value).toFixed(2).replace('.', ',')} €`
}));

// THE OWNER'S WORDS (02/01/2027), letter for letter, and the plural the lead derived from them
const ONE = '+1 φωτογραφία χωρίς στοιχεία λογαριασμού';
const MANY = (n) => `+${n} φωτογραφίες χωρίς στοιχεία λογαριασμού`;
const META = 'text-[11px] text-muted-foreground break-words';

let host;
let root;
let consoleError;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  expect(consoleError).not.toHaveBeenCalled();
  consoleError.mockRestore();
});
const render = (element) => act(() => root.render(element));
const card = (item) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <InboxCard item={item} buildings={[]} onGone={() => {}} onConfirmed={() => {}} />
    </QueryClientProvider>
  );
const line = () => {
  const found = host.querySelectorAll('[data-cy="inboxAlbumPhotos"]');
  return found.length ? { text: found[0].textContent, className: found[0].className, count: found.length } : null;
};

const base = {
  _id: 'a00000000000000000000010',
  kind: 'bill',
  status: 'pending',
  createdDate: new Date('2026-12-20T09:00:00Z'),
  sourceFileName: 'photo-101.jpg',
  suggestedMatch: null,
  warnings: []
};
// the four cards a bill of an album can end as
const CARDS = {
  'read in full': {
    ...base,
    parsed: {
      provider: 'deh',
      billingId: '999000001',
      billingIdNormalized: '999000001',
      totalAmount: 100,
      periodStart: '2026-11-01T00:00:00.000Z',
      periodEnd: '2026-11-30T00:00:00.000Z',
      issueDate: '2026-12-05T00:00:00.000Z',
      proposedTerm: 2026120100,
      textSource: 'image-ocr'
    }
  },
  'the amount to type': {
    ...base,
    readReason: 'partial',
    parseError: 'Δεν βρέθηκε ποσό πληρωμής',
    parsed: {
      provider: 'deh',
      billingId: '999000001',
      billingIdNormalized: '999000001',
      periodStart: '2026-11-01T00:00:00.000Z',
      periodEnd: '2026-11-30T00:00:00.000Z',
      issueDate: '2026-12-05T00:00:00.000Z',
      proposedTerm: 2026120100,
      textSource: 'image-ocr',
      missingFields: ['totalAmount']
    }
  },
  'read in part': {
    ...base,
    readReason: 'partial',
    parseError: 'Δεν βρέθηκε αριθμός παροχής',
    parsed: {
      provider: 'deh',
      totalAmount: 100,
      periodStart: '2026-11-01T00:00:00.000Z',
      periodEnd: '2026-11-30T00:00:00.000Z',
      issueDate: '2026-12-05T00:00:00.000Z',
      proposedTerm: 2026120100,
      textSource: 'image-ocr',
      missingFields: ['billingId']
    }
  },
  refused: { ...base, readReason: 'notRecognised', parseError: 'Δεν βρέθηκε περίοδος κατανάλωσης', parsed: {} }
};

const VARIANT = {
  'read in full': '[data-cy="inboxBillCard"]',
  'the amount to type': '[data-cy="inboxPartialReason"]',
  'read in part': '[data-cy="inboxPartialCard"]',
  refused: '[data-cy="inboxRefusal"]'
};

describe('the bell\u2019s card of a bill a photo with no bill details stayed with', () => {
  it.each(Object.keys(CARDS))('%s: «+1 …» for 1, the plural for 2 and 3, in the card\u2019s muted meta line, once', (name) => {
    card({ ...CARDS[name], photosWithoutBillDetails: 1 });
    // (the card of that kind, as the bell draws it)
    expect(host.querySelector(VARIANT[name])).not.toBeNull();
    expect(line()).toEqual({ text: ONE, className: META, count: 1 });
    card({ ...CARDS[name], photosWithoutBillDetails: 2 });
    expect(line()).toEqual({ text: MANY(2), className: META, count: 1 });
    card({ ...CARDS[name], photosWithoutBillDetails: 3 });
    expect(line()?.text).toBe(MANY(3));
  });

  it('the line sits under the title, before the rest of the card', () => {
    card({ ...CARDS['read in full'], photosWithoutBillDetails: 1 });
    const el = host.querySelector('[data-cy="inboxAlbumPhotos"]');
    const title = el.previousElementSibling;
    expect(title.textContent).toContain('Telegram');
  });

  it.each([
    ['0', 0],
    ['a missing field (a legacy row, a single photo)', undefined],
    ['null', null],
    ["''", ''],
    ['a text that is no count', 'δύο'],
    ['a negative', -1],
    ['a fraction below one', 0.5]
  ])('%s: no line', (_, value) => {
    for (const name of Object.keys(CARDS)) {
      const item = { ...CARDS[name] };
      if (value !== undefined) item.photosWithoutBillDetails = value;
      card(item);
      expect([name, line()]).toEqual([name, null]);
    }
  });

  it('a count stored as a number in text is the count', () => {
    card({ ...CARDS['read in full'], photosWithoutBillDetails: '2' });
    expect(line()?.text).toBe(MANY(2));
  });
});

describe('the words in the six languages', () => {
  const KEY = '+{{count}} photos without bill details';
  it.each(['el', 'en', 'de-DE', 'es-CO', 'fr-FR', 'pt-BR'])('%s carries the key and its singular', (loc) => {
    // eslint-disable-next-line global-require
    const strings = require(`../../locales/${loc}/common.json`);
    expect(typeof strings[KEY]).toBe('string');
    expect(typeof strings[`${KEY}_one`]).toBe('string');
    expect(strings[KEY]).toContain('{{count}}');
  });
  it('Greek, letter for letter', () => {
    // eslint-disable-next-line global-require
    const el = require('../../locales/el/common.json');
    expect(el[KEY]).toBe('+{{count}} φωτογραφίες χωρίς στοιχεία λογαριασμού');
    expect(el[`${KEY}_one`]).toBe(ONE);
  });
});
