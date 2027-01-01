/* eslint-env node, jest */
/**
 * (ALBUM-1) The bills of an album, on the stored texts and boxes of INVENTED pages (no OCR: the
 * reader hands back what it read of each page, `fixtures/albumReads.json`, read once from the
 * invented photos of the preparation). Every photo of an album is read on its own, exactly as a
 * single photo (`parseBillPdf`, the real parsers and the real second reader); the poller's
 * `_billsOfAlbum` decides only which readings are bills and which photos ride with one. NOTHING read
 * is joined (the lead's ruling after the second review: every value two pages can share is shared
 * by two months of one meter too). Every name, supply, code and amount is invented.
 */
import { jest } from '@jest/globals';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { isDeepStrictEqual } from 'util';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const READS = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures/albumReads.json'), 'utf8'));
const INVENTED = Object.keys(READS).sort();
const BillTerm = await import('../../../common/src/utils/billterm.js');

// the reader: what it read of the page named in the picture's bytes
const nameOf = (buf) => String(buf).replace(/^page:/, '');
const readOf = (buf) => {
  const r = READS[nameOf(buf)];
  if (!r) throw new Error(`no stored reading of ${nameOf(buf)}`);
  return { text: r.text, layout: r.layout };
};
jest.unstable_mockModule('../managers/billparser/ocr.js', () => ({
  ocrImage: async (buf) => readOf(buf).text,
  ocrImageLines: async (buf) => readOf(buf),
  rasterizePdfToImages: async () => [],
  ocrImageWithBoxes: async () => ({ lines: [], origWidth: 0, origHeight: 0 }),
  recropAndOcr: async () => ''
}));
jest.unstable_mockModule('@microrealestate/common', () => ({
  Collections: {},
  logger: { info() {}, warn() {}, error() {}, debug() {} },
  ServiceError: class extends Error {},
  Crypto: { encrypt: (v) => v, decrypt: (v) => v },
  Service: { getInstance: () => ({ envConfig: { getValues: () => ({}) } }) },
  Middlewares: {},
  OwnerStatement: { LOIPOI_LABEL: 'ΛΟΙΠΟΙ' },
  BuildingProjection: {},
  ShareBasis: {},
  BillTerm
}));

const { parseBillPdf } = await import('../managers/billparser/index.js');
const { _billsOfAlbum } = await import('../jobs/telegramInboxScanner.js');

const pic = (name) => Buffer.from(`page:${name}`);
// the single-photo reading of each page: what today's bot reads of that photo sent alone
const SINGLE = {};
const single = async (name) => (SINGLE[name] ??= await parseBillPdf(pic(name)));
/** An album of these photos, as the poller reads it: each photo on its own. */
const billsOf = async (...names) => {
  const readings = [];
  for (const n of names) readings.push(await single(n));
  return { readings, bills: _billsOfAlbum(readings) };
};
const pagesOf = async (...names) => (await billsOf(...names)).bills.map((b) => b.pages);

/** A stored reading changed as a photo cropped or printed otherwise would read (its lines and their boxes). */
function variant(from, as, edit) {
  const r = READS[from];
  const lines = r.text.split('\n').map((text, i) => ({ text, box: r.layout[i] }));
  if (r.layout.length !== lines.length) throw new Error(`${from}: one box per line expected`);
  const out = edit(lines);
  READS[as] = { text: out.map((l) => l.text).join('\n'), layout: out.map((l) => l.box) };
}

describe('repair 2, the review\u2019s second look: two months of one meter are NEVER one bill', () => {
  it('a December front + a November detail page printing the SAME amount: two bills, each its page\u2019s own reading', async () => {
    variant('H-deh-p2', 'H-deh-p2-same-amount', (lines) => lines.map((l) => (l.text === '*81,90€' ? { ...l, text: '*73,40€' } : l)));
    const { readings, bills } = await billsOf('A-deh-p1', 'H-deh-p2-same-amount');
    expect(readings[1].partial?.totalAmount).toBe(73.4);
    expect(readings[0].partial?.totalAmount).toBe(73.4);
    expect(bills).toEqual([
      { reading: readings[0], pages: [0], file: 0 },
      { reading: readings[1], pages: [1], file: 1 }
    ]);
    expect(bills[1].reading).toEqual(await parseBillPdf(pic('H-deh-p2-same-amount')));
  });

  it('a December front + a November detail page carrying the front\u2019s RF (the meter\u2019s) and no amount: two bills', async () => {
    variant('H-deh-p2', 'H-deh-p2-same-rf', (lines) => {
      const kept = lines.filter((l) => !/Συνολικό ποσό πληρωμής|^\*\d/.test(l.text));
      const box = lines.find((l) => l.text === '*81,90€').box;
      return [...kept, { text: 'Κωδικός ηλεκτρονικής πληρωμής', box: lines[11].box }, { text: 'RF15999000000000000004011', box }];
    });
    const { readings, bills } = await billsOf('A-deh-p1', 'H-deh-p2-same-rf');
    expect(readings[1].partial).toMatchObject({ rfCode: 'RF15999000000000000004011', totalAmount: undefined });
    expect(bills).toEqual([
      { reading: readings[0], pages: [0], file: 0 },
      { reading: readings[1], pages: [1], file: 1 }
    ]);
  });
});

describe('the property: every bill\u2019s reading IS the single-photo reading of exactly ONE of its photos, the one it is kept with', () => {
  /** Albums of distinct invented pages: every pair, every third triple, and windows of ten. */
  function albums() {
    const out = [];
    for (const a of INVENTED) for (const b of INVENTED) if (a !== b) out.push([a, b]);
    let n = 0;
    for (const a of INVENTED)
      for (const b of INVENTED)
        for (const c of INVENTED) if (a < b && b < c && n++ % 3 === 0) out.push([a, b, c], [c, a, b]);
    for (let k = 0; k + 10 <= INVENTED.length; k++) out.push(INVENTED.slice(k, k + 10), INVENTED.slice(k, k + 10).reverse());
    return out;
  }

  it(`every album of the ${INVENTED.length} invented pages (pairs, triples, tens)`, async () => {
    for (const n of INVENTED) await single(n);
    const all = albums();
    expect(INVENTED.length).toBeGreaterThanOrEqual(22);
    expect(all.length).toBeGreaterThan(1000);
    const carries = (r) => Object.values(r.bill || r.partial || {}).some((v) => v != null && String(v).trim() !== '' && !Array.isArray(v));
    for (const names of all) {
      const readings = names.map((n) => SINGLE[n]);
      const bills = _billsOfAlbum(readings);
      // every photo in exactly one bill
      expect(bills.flatMap((b) => b.pages).sort((x, y) => x - y)).toEqual(names.map((_, k) => k));
      for (const bill of bills) {
        expect(bill.pages).toContain(bill.file);
        // its reading is the kept photo's own reading, and of no other photo of it
        expect(bill.reading).toBe(readings[bill.file]);
        expect(bill.pages.filter((k) => isDeepStrictEqual(readings[k], bill.reading))).toEqual([bill.file]);
        // a photo that carries anything of a bill never rides: it is the bill's own photo
        for (const k of bill.pages) if (k !== bill.file) expect([names.join(' + '), k, carries(readings[k])]).toEqual([names.join(' + '), k, false]);
      }
    }
  });
});

describe('the measured cases (the order\u2019s must-hold 2 withdrawn by the lead): each photo that carries something is its own bill', () => {
  it.each([
    ['ΔΕΗ halves (a)', ['A-deh-p1', 'A-deh-p2']],
    ['ΔΕΗ halves (g)', ['G-deh-p1', 'G-deh-p2']],
    ['ΔΕΗ halves, page 2 first (h)', ['H-deh-p2', 'H-deh-p1']],
    ['ΕΥΔΑΠ halves (b)', ['B-eydap-p1', 'B-eydap-p2']],
    ['a receipt of another bill + halves', ['R-receipt', 'A-deh-p1', 'A-deh-p2']],
    ['two complete bills', ['C1-deh-full', 'C2-eydap-full']],
    ['a front + the back that repeats its supply and amount', ['K-deh-front', 'back-deh-repeat']],
    ['a front + the back with another supply', ['K-deh-front', 'back-deh-other']]
  ])('%s: each photo alone, each reading its single photo\u2019s', async (_, names) => {
    const { readings, bills } = await billsOf(...names);
    expect(bills).toEqual(names.map((_, k) => ({ reading: readings[k], pages: [k], file: k })));
    for (const [k, n] of names.entries()) expect(bills[k].reading).toEqual(await parseBillPdf(pic(n)));
  });

  it('three parts (d): three bills; page 2 (the address, nothing of a bill, no document\u2019s text) its own', async () => {
    expect(await pagesOf('D-deh-p1', 'D-deh-p2', 'D-deh-p3')).toEqual([[0], [1], [2]]);
  });

  it('ΕΥΔΑΠ page 1 alone is the month of the end of its period, as today (logged)', async () => {
    const { readings } = await billsOf('B-eydap-p1', 'B-eydap-p2');
    expect(BillTerm.computeChargeTerm(readings[0].partial)).toBe(2026110100);
  });
});

describe('a photo that carries NOTHING rides with the album\u2019s ONE bill (the front with its back)', () => {
  it('a ΔΕΗ front + its plain back, a ΕΥΔΑΠ front + its plain back: ONE bill, the front\u2019s reading', async () => {
    for (const names of [['K-deh-front', 'back-deh-plain'], ['K2-eydap-front', 'back-eydap-plain']]) {
      const { readings, bills } = await billsOf(...names);
      expect(bills).toEqual([{ reading: readings[0], pages: [0, 1], file: 0 }]);
    }
  });

  it('the back FIRST: ONE bill, kept with the front\u2019s photo', async () => {
    const { readings, bills } = await billsOf('back-deh-plain', 'K-deh-front');
    expect(bills).toEqual([{ reading: readings[1], pages: [0, 1], file: 1 }]);
  });

  it('a part-read page + a plain back: ONE bill (the part-read page is the album\u2019s one bill)', async () => {
    const { readings, bills } = await billsOf('A-deh-p1', 'back-deh-plain');
    expect(bills).toEqual([{ reading: readings[0], pages: [0, 1], file: 0 }]);
  });

  it('a bill with two plain backs: ONE bill of three photos', async () => {
    const { readings, bills } = await billsOf('K-deh-front', 'back-deh-plain', 'back-deh-plain');
    expect(bills).toEqual([{ reading: readings[0], pages: [0, 1, 2], file: 0 }]);
  });

  it('a front + a blurred photo (0 characters): two; two bills + a plain back: three (the back rides with neither)', async () => {
    expect(await pagesOf('K-deh-front', 'other-bill-blurred')).toEqual([[0], [1]]);
    expect(await pagesOf('C1-deh-full', 'C2-eydap-full', 'back-deh-plain')).toEqual([[0], [1], [2]]);
    expect(await pagesOf('A-deh-p1', 'A-deh-p2', 'back-deh-plain')).toEqual([[0], [1], [2]]);
  });

  it('a ΕΥΔΑΠ back beside a ΔΕΗ front (another provider named): its own', async () => {
    expect(await pagesOf('K-deh-front', 'back-eydap-plain')).toEqual([[0], [1]]);
  });

  it('the same complete bill twice (two photos of it): ONE bill; the front alone: exactly today', async () => {
    const { readings, bills } = await billsOf('E-deh-full', 'E-deh-full');
    expect(bills).toEqual([{ reading: readings[0], pages: [0, 1], file: 0 }]);
    expect((await billsOf('K-deh-front')).bills).toEqual([{ reading: await parseBillPdf(pic('K-deh-front')), pages: [0], file: 0 }]);
  });
});

describe('the rule\u2019s edges (readings written here)', () => {
  const D = (d) => new Date(`${d}T00:00:00Z`);
  const TEXT = (n) => `ΔΕΗ\n${'α'.repeat(n - 3)}`;
  /** A reading read in part; `provider` as given (an explicit undefined is an absent provider). */
  const part = (fields, opts = {}) => ({
    success: false,
    ...('provider' in opts ? (opts.provider === undefined ? {} : { detectedProvider: opts.provider }) : { detectedProvider: 'deh' }),
    rawText: opts.text ?? 'ΔΕΗ σελίδα',
    partial: fields
  });
  const full = (fields, provider = 'deh') => ({
    success: true,
    detectedProvider: provider,
    rawText: 'ΔΕΗ '.repeat(100),
    bill: { provider, billingId: fields.billingIdNormalized, ...fields }
  });
  const shape = (...readings) => _billsOfAlbum(readings).map((b) => b.pages);

  const FIELDS = {
    billingIdNormalized: '999000001',
    rfCode: 'RF01',
    paymentCode: '111',
    periodStart: D('2026-11-01'),
    periodEnd: D('2026-11-30'),
    issueDate: D('2026-12-05'),
    totalAmount: 100
  };
  it.each(Object.keys(FIELDS))('%s: carried as a value, 0 or a number as text; NOT carried as null, absent or \u0027\u0027', (f) => {
    const bill = full({ billingIdNormalized: '999000009', totalAmount: 50 });
    const rider = (v) => part(v === 'absent' ? {} : { [f]: v }, { text: TEXT(300) });
    // carried: a bill of its own, it never rides
    for (const v of [FIELDS[f], 0, '0', String(FIELDS[f] instanceof Date ? FIELDS[f].toISOString() : FIELDS[f])]) {
      expect(shape(bill, rider(v))).toEqual([[0], [1]]);
    }
    // not carried: it rides (it reads as text, no other provider, one bill)
    for (const v of [null, 'absent', '', '  ']) expect(shape(bill, rider(v))).toEqual([[0, 1]]);
  });

  it('a photo that carries something never rides, whatever it agrees with', () => {
    const front = full({ billingIdNormalized: '999000001', rfCode: 'RF01', totalAmount: 100 });
    expect(shape(front, part({ billingIdNormalized: '999000001', totalAmount: 100 }, { text: TEXT(600) }))).toEqual([[0], [1]]);
  });

  it('the provider: absent on either side is no difference; a named other one is', () => {
    const front = full({ billingIdNormalized: '999000001', totalAmount: 100 });
    expect(shape(front, part({}, { provider: undefined, text: TEXT(300) }))).toEqual([[0, 1]]);
    expect(shape(front, part({}, { provider: 'deh', text: TEXT(300) }))).toEqual([[0, 1]]);
    expect(shape(front, part({}, { provider: 'eydap', text: TEXT(300) }))).toEqual([[0], [1]]);
    // the bill's own provider absent (a part-read page of no named provider)
    expect(shape(part({ totalAmount: 100 }, { provider: undefined }), part({}, { provider: 'eydap', text: TEXT(300) }))).toEqual([[0, 1]]);
  });

  it('299 / 300 characters', () => {
    const front = full({ billingIdNormalized: '999000001', totalAmount: 100 });
    expect(shape(front, part({}, { text: TEXT(299) }))).toEqual([[0], [1]]);
    expect(shape(front, part({}, { text: TEXT(300) }))).toEqual([[0, 1]]);
  });

  it('exactly ONE bill: two bills (full or read in part) and an empty page: its own card; no bill: each alone', () => {
    const empty = part({}, { text: TEXT(400) });
    expect(shape(full({ billingIdNormalized: '999000001', totalAmount: 100 }), full({ billingIdNormalized: '999000002', totalAmount: 50 }), empty)).toEqual([[0], [1], [2]]);
    expect(shape(part({ rfCode: 'RF01' }), part({ issueDate: D('2026-11-05') }), empty)).toEqual([[0], [1], [2]]);
    expect(shape(empty, { ...empty })).toEqual([[0], [1]]);
    // two photos of one bill read in full (one identity key) are ONE bill: the empty page rides with it
    const a = full({ billingIdNormalized: '999000001', totalAmount: 100, issueDate: D('2026-12-05') });
    expect(shape(a, { ...a }, empty)).toEqual([[0, 1, 2]]);
  });
});
