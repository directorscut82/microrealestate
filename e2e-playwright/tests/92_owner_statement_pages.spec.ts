/**
 * 92 — An owner statement that runs over one sheet breaks cleanly (order OVL).
 *
 * Measured on real PDFs: a long month used to print its signature alone on a last sheet,
 * its continuation sheets began at the paper's edge with no heading, and the five closing
 * lines could be split between two sheets. Now:
 *   a. no sheet holds only the signature;
 *   b. each closing block (the five closing lines; one per building when the month holds two
 *      or more buildings, order STB) is on ONE sheet;
 *   c. the signature is on the sheet of the last closing block;
 *   d. every sheet after the first begins with the reference block («Αρ. εκκαθαριστικού»,
 *      «Περίοδος»), then the column heading, then a charge line, a building's name or a closing block;
 *   e. no text on those sheets above 10 mm from the top edge or below 10 mm from the
 *      bottom edge;
 *   f. no charge line is split between two sheets (the first row under the heading of a
 *      continuation sheet is the START of a line, never the rest of the one before).
 *
 * One owner of the test organisation with N charge lines in ONE month, some of them
 * co-owned so that the label wraps to two or three lines; the PDF is fetched through the
 * gateway route the app uses and read with poppler (`pdfinfo`, `pdftotext -bbox-layout`).
 * Without poppler the spec is skipped, and says so.
 *
 * 92.3 (order STB): an owner of the test organisation in TWO buildings, enough lines in both for
 * three sheets: a closing block per building, each with its own closing figure, nothing that adds
 * them, each building's name printed once among the lines.
 *
 * Self-cleaning: the building is removed before and after, and the run fails loudly if it
 * is still there afterwards.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { expect, request, test } from '@playwright/test';
import { getAccessToken } from './lib/api';
import { mongoExec } from './lib/mongoExec';

const GATEWAY = process.env.NAS_GATEWAY_URL as string;
const REALM_NAME = process.env.TEST_ORG_NAME || 'CYPRESS-TEST-DO-NOT-USE';

// synthetic identifiers only (the 9990000xx band of tax numbers)
const OWNER = { name: 'E2E-OVL-Owner', taxId: '999000092' };
const CO_OWNERS = [
  { name: 'E2E-OVL-Coowner-ΑΛΦΑ-ΔΟΚΙΜΗ', taxId: '999000093' },
  { name: 'E2E-OVL-Coowner-ΒΗΤΑ-ΔΟΚΙΜΗ', taxId: '999000094' },
  { name: 'E2E-OVL-Coowner-ΓΑΜΑ-ΔΟΚΙΜΗ', taxId: '999000095' }
];
const OWNER_KEY = `n:${OWNER.name.toLowerCase()}|${OWNER.taxId}`;
const BUILDING = 'aa0000000000000000009201';
const EXPENSE = 'aa0000000000000000009202';
const UNIT = (n: number) => `E2E-OVL-property-${n}`;
const TERM = 2026010100;

// 92.3: another owner (so the one above keeps one building), in two buildings. ΑΛΦΑ's lines of the
// month hold 50 above their worth («Πιστωτικό υπόλοιπο 50,00 €»); ΒΗΤΑ's are paid and the month before
// owes 100 there («Υπόλοιπο πληρωτέο 100,00 €»). The two netted would read «Υπόλοιπο πληρωτέο 50,00 €».
const TWO = { name: 'E2E-STB-Owner', taxId: '999000096' };
const TWO_KEY = `n:${TWO.name.toLowerCase()}|${TWO.taxId}`;
const TWO_BUILDINGS = [
  {
    id: 'aa0000000000000000009211',
    name: 'E2E-STB-Building-ALFA',
    lines: 40,
    tag: 'A'
  },
  {
    id: 'aa0000000000000000009212',
    name: 'E2E-STB-Building-BETA',
    lines: 35,
    tag: 'B'
  }
];
const PREVIOUS_TERM = 2025120100;

// 92.4: a third owner in two buildings; ΒΗΤΑ has only a carried balance and a name with a long unbroken
// run of letters (a name is data: the screens accept it). It must never widen the table.
const LONG = { name: 'E2E-STB-Long-Owner', taxId: '999000107' };
const LONG_KEY = `n:${LONG.name.toLowerCase()}|${LONG.taxId}`;
const LONG_BUILDINGS = [
  {
    id: 'aa0000000000000000009221',
    name: 'E2E-STB-Long-ALFA',
    tag: 'LA',
    term: TERM,
    amount: 12
  },
  {
    id: 'aa0000000000000000009222',
    name: 'E2E-STB-Long-' + 'Ζ'.repeat(200),
    tag: 'LB',
    term: PREVIOUS_TERM,
    amount: 34
  }
];
// A sheet holds about a dozen of these lines with the closing lines and the signature (13
// is the last that does). The counts below are where a sheet ends on them: 14, 38, 63 and
// 85 are the first for which the closing lines and the signature no longer fit after the
// last line, so they move together to the next sheet; 20 and 45 are the first with a line
// on the sheet that follows.
const FITS_ONE_SHEET = 5;
const OVER_ONE_SHEET = [14, 20, 38, 45, 63, 85];

test.describe.configure({ timeout: 3 * 60_000 });

const q = (s: string) => s.replace(/"/g, '\\"');

function seed(lines: number): string {
  return String(
    mongoExec(`
    var r = db.realms.findOne({name: "${q(REALM_NAME)}"});
    if (!r) { print("NO_REALM"); quit(); }
    var rid = String(r._id.valueOf());
    db.buildings.deleteOne({_id: ObjectId("${BUILDING}")});
    var own = function (o, pct) { return { type: "external", percentage: pct, name: o.name, taxId: o.taxId }; };
    var me = ${JSON.stringify(OWNER)};
    var co = ${JSON.stringify(CO_OWNERS)};
    var unit = function (n, owners) {
      return { _id: ObjectId(), atakNumber: "E2E-OVL-U" + n, isManaged: true, occupancyType: "owner_occupied", propertyId: "E2E-OVL-property-" + n, generalThousandths: 300, surface: 50, monthlyCharges: [], owners: owners };
    };
    var rows = [];
    for (var i = 0; i < ${lines}; i++) {
      var u = i % 5 === 4 ? 3 : i % 3 === 2 ? 2 : 1;
      rows.push({ _id: ObjectId(), expenseId: "${EXPENSE}", term: ${TERM}, amount: 10 + (i % 7), source: "expense", description: "E2E-OVL-line-" + (i + 1), propertyId: "E2E-OVL-property-" + u, paid: false, paidDate: null, payments: [] });
    }
    db.buildings.insertOne({
      _id: ObjectId("${BUILDING}"), realmId: rid, name: "E2E-OVL-Building", atakPrefix: "E2EOVL",
      address: { street1: "T", city: "T", zipCode: "00000" },
      units: [unit(1, [own(me, 100)]), unit(2, [own(me, 50), own(co[0], 50)]), unit(3, [own(me, 40), own(co[1], 30), own(co[2], 30)])],
      expenses: [{ _id: ObjectId("${EXPENSE}"), name: "E2E-OVL-Fee", type: "management_fee", amount: 0, allocationMethod: "equal", isRecurring: true, startTerm: ${TERM}, customAllocations: [], trackOwnerExpense: true, ownerAmount: 0 }],
      ownerMonthlyExpenses: rows, repairs: [],
      createdDate: new Date(), updatedDate: new Date(), __v: 0
    });
    print(rid);
  `)
  );
}

function seedTwo(): void {
  mongoExec(`
    var r = db.realms.findOne({name: "${q(REALM_NAME)}"});
    var rid = String(r._id.valueOf());
    var me = { type: "external", percentage: 100, name: "${TWO.name}", taxId: "${TWO.taxId}" };
    var bs = ${JSON.stringify(TWO_BUILDINGS)};
    bs.forEach(function (b) {
      db.buildings.deleteOne({_id: ObjectId(b.id)});
      var pid = "E2E-STB-property-" + b.tag;
      var rows = [];
      var sum = 0;
      for (var i = 0; i < b.lines; i++) {
        var amount = 10 + (i % 7);
        sum += amount;
        rows.push({ _id: ObjectId(), expenseId: "${EXPENSE}", term: ${TERM}, amount: amount, source: "expense", description: "E2E-STB-line-" + b.tag + (i + 1), propertyId: pid, paid: b.tag === "B", paidDate: null,
          payments: b.tag === "B" ? [{ amount: amount, date: new Date("2026-01-05"), type: "cash" }] : [] });
      }
      if (b.tag === "A") rows[0].payments = [{ amount: sum + 50, date: new Date("2026-01-05"), type: "cash" }];
      else rows.push({ _id: ObjectId(), expenseId: "${EXPENSE}", term: ${PREVIOUS_TERM}, amount: 100, source: "expense", description: "E2E-STB-line-B0", propertyId: pid, paid: false, paidDate: null, payments: [] });
      db.buildings.insertOne({
        _id: ObjectId(b.id), realmId: rid, name: b.name, atakPrefix: "E2ESTB" + b.tag,
        address: { street1: "T", city: "T", zipCode: "00000" },
        units: [{ _id: ObjectId(), atakNumber: "E2E-STB-U" + b.tag, isManaged: true, occupancyType: "owner_occupied", propertyId: pid, generalThousandths: 300, surface: 50, monthlyCharges: [], owners: [me] }],
        expenses: [{ _id: ObjectId("${EXPENSE}"), name: "E2E-STB-Fee", type: "management_fee", amount: 0, allocationMethod: "equal", isRecurring: true, startTerm: ${PREVIOUS_TERM}, customAllocations: [], trackOwnerExpense: true, ownerAmount: 0 }],
        ownerMonthlyExpenses: rows, repairs: [],
        createdDate: new Date(), updatedDate: new Date(), __v: 0
      });
    });
    print("seeded");
  `);
}

function seedLong(): void {
  mongoExec(`
    var r = db.realms.findOne({name: "${q(REALM_NAME)}"});
    var rid = String(r._id.valueOf());
    var me = { type: "external", percentage: 100, name: "${LONG.name}", taxId: "${LONG.taxId}" };
    ${JSON.stringify(LONG_BUILDINGS)}.forEach(function (b) {
      db.buildings.deleteOne({_id: ObjectId(b.id)});
      var pid = "E2E-STB-property-" + b.tag;
      db.buildings.insertOne({
        _id: ObjectId(b.id), realmId: rid, name: b.name, atakPrefix: "E2ESTB" + b.tag,
        address: { street1: "T", city: "T", zipCode: "00000" },
        units: [{ _id: ObjectId(), atakNumber: "E2E-STB-U" + b.tag, isManaged: true, occupancyType: "owner_occupied", propertyId: pid, generalThousandths: 300, surface: 50, monthlyCharges: [], owners: [me] }],
        expenses: [{ _id: ObjectId("${EXPENSE}"), name: "E2E-STB-Fee", type: "management_fee", amount: 0, allocationMethod: "equal", isRecurring: true, startTerm: ${PREVIOUS_TERM}, customAllocations: [], trackOwnerExpense: true, ownerAmount: 0 }],
        ownerMonthlyExpenses: [{ _id: ObjectId(), expenseId: "${EXPENSE}", term: b.term, amount: b.amount, source: "expense", description: "E2E-STB-line-" + b.tag, propertyId: pid, paid: false, paidDate: null, payments: [] }],
        repairs: [], createdDate: new Date(), updatedDate: new Date(), __v: 0
      });
    });
    print("seeded");
  `);
}

const ALL_BUILDINGS = [
  BUILDING,
  ...TWO_BUILDINGS.map((b) => b.id),
  ...LONG_BUILDINGS.map((b) => b.id)
]
  .map((id) => `ObjectId("${id}")`)
  .join(', ');
const removeBuilding = () =>
  mongoExec(
    `db.buildings.deleteMany({_id: {$in: [${ALL_BUILDINGS}]}}); print("cleaned");`
  );

// ── reading a PDF ───────────────────────────────────────────────────────────────────

const MM = 25.4 / 72;
const HAS_POPPLER = (() => {
  try {
    execFileSync('pdftotext', ['-v'], { stdio: 'ignore' });
    execFileSync('pdfinfo', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

type Word = { t: string; y0: number; y1: number; x0: number };
type Row = { text: string; y0: number; y1: number; kind: string };

const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

function sheetsOf(pdf: string): Word[][] {
  const sheets = Number(
    /Pages:\s+(\d+)/.exec(
      execFileSync('pdfinfo', [pdf], { encoding: 'utf8' })
    )![1]
  );
  const html = execFileSync('pdftotext', ['-bbox-layout', pdf, '-'], {
    encoding: 'utf8',
    maxBuffer: 1 << 26
  });
  const out: Word[][] = [];
  for (const l of html.split('\n')) {
    if (/<page /.test(l)) out.push([]);
    const m =
      /<word xMin="([\d.]+)" yMin="([\d.]+)" xMax="[\d.]+" yMax="([\d.]+)">(.*)<\/word>/.exec(
        l
      );
    if (m)
      out[out.length - 1].push({
        t: decode(m[4]),
        x0: +m[1] * MM,
        y0: +m[2] * MM,
        y1: +m[3] * MM
      });
  }
  expect(out.length, 'pdfinfo and pdftotext agree on the sheets').toBe(sheets);
  return out;
}

const AMOUNT = '-?[\\d.]+,\\d\\d €';
const CLOSING = new RegExp(
  `^(Σύνολο|Προηγούμενο υπόλοιπο|Σύνολο πληρωμής|Καταβληθέν ποσό|Υπόλοιπο πληρωτέο|Πιστωτικό υπόλοιπο) ${AMOUNT}$`
);
const CHARGE_LINE = new RegExp(`(^| )1 ${AMOUNT} ${AMOUNT}$`);

function kindOf(text: string): string {
  if (TWO_BUILDINGS.some((b) => b.name === text)) return 'BUILDING';
  if (text === 'Αρ. εκκαθαριστικού') return 'REF-LABEL';
  if (/^\d\d_\d\d_\S+$/.test(text)) return 'REF-VALUE';
  if (text === 'Περίοδος') return 'PERIOD-LABEL';
  if (text === 'Περιγραφή Ποσότητα Τιμή μονάδας Σύνολο') return 'HEADING';
  if (CLOSING.test(text)) return 'CLOSING';
  if (/Υπογραφή/.test(text)) return 'SIGNATURE';
  if (CHARGE_LINE.test(text)) return 'LINE';
  return 'OTHER';
}

/** the visual rows of a sheet, top to bottom */
function rowsOf(words: Word[]): Row[] {
  const rows: { y0: number; y1: number; words: Word[] }[] = [];
  for (const w of [...words].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(w.y0 - last.y0) < 1.3) {
      last.words.push(w);
      last.y1 = Math.max(last.y1, w.y1);
    } else rows.push({ y0: w.y0, y1: w.y1, words: [w] });
  }
  return rows.map((r) => {
    const text = r.words
      .sort((a, b) => a.x0 - b.x0)
      .map((w) => w.t)
      .join(' ');
    return { text, y0: r.y0, y1: r.y1, kind: kindOf(text) };
  });
}

/** What is wrong with the way a statement of ONE month is laid out on its sheets. */
function violations(pdf: string): { sheets: number; wrong: string[] } {
  const sheets = sheetsOf(pdf).map(rowsOf);
  const wrong: string[] = [];
  const kinds = (i: number) => sheets[i].map((r) => r.kind);
  // each closing block is five lines (Σύνολο … closing); a page of two or more buildings has one per building
  const closingAt = sheets.flatMap((rows, i) =>
    rows.filter((r) => r.kind === 'CLOSING').map(() => i)
  );
  const blocks = Array.from(
    { length: Math.ceil(closingAt.length / 5) },
    (_b, k) => closingAt.slice(5 * k, 5 * k + 5)
  );
  const signature = sheets
    .map((_s, i) => i)
    .filter((i) => kinds(i).includes('SIGNATURE'));

  sheets.forEach((_s, i) => {
    const ks = kinds(i);
    if (
      ks.includes('SIGNATURE') &&
      !ks.includes('CLOSING') &&
      !ks.includes('LINE')
    )
      wrong.push(`a: sheet ${i + 1} holds only the signature`);
  });
  if (!blocks.length || closingAt.length % 5 !== 0)
    wrong.push(`b: ${closingAt.length} closing lines, not five per block`);
  blocks.forEach((b, k) => {
    if (new Set(b).size !== 1)
      wrong.push(
        `b: closing block ${k + 1} is on sheets ${[...new Set(b)].map((i) => i + 1)}`
      );
  });
  const lastBlock = blocks.length ? blocks[blocks.length - 1][4] : -1;
  if (signature.length !== 1 || signature[0] !== lastBlock)
    wrong.push(
      `c: the signature is on sheets ${signature.map((i) => i + 1)}, the last closing block on ${lastBlock + 1}`
    );
  sheets.forEach((rows, i) => {
    if (i === 0) return;
    const first = rows.slice(0, 5).map((r) => r.kind);
    if (first.join() !== 'REF-LABEL,REF-VALUE,PERIOD-LABEL,OTHER,HEADING')
      wrong.push(
        `d: sheet ${i + 1} begins ${rows
          .slice(0, 5)
          .map((r) => r.kind)
          .join(', ')} instead of the reference block and the column heading`
      );
    else if (!['LINE', 'CLOSING', 'BUILDING'].includes(rows[5]?.kind))
      wrong.push(
        `f: under the heading of sheet ${i + 1} comes ${rows[5]?.kind}, not the start of a charge line`
      );
    const top = Math.min(...rows.map((r) => r.y0));
    const bottom = Math.max(...rows.map((r) => r.y1));
    if (top < 9.95)
      wrong.push(
        `e: sheet ${i + 1} has text ${top.toFixed(1)} mm from the top`
      );
    if (bottom > 287.05)
      wrong.push(
        `e: sheet ${i + 1} has text ${(297 - bottom).toFixed(1)} mm from the bottom`
      );
  });
  return { sheets: sheets.length, wrong };
}

// ── the spec ────────────────────────────────────────────────────────────────────────

let realmId = '';
let token = '';
let dir = '';
let seeded = false;

async function statement(lines: number): Promise<string> {
  seed(lines);
  const api = await request.newContext();
  const r = await api.get(
    `${GATEWAY}/api/v2/documents/owner-statement/${encodeURIComponent(OWNER_KEY)}/${TERM}`,
    { headers: { Authorization: `Bearer ${token}`, organizationid: realmId } }
  );
  expect(r.status(), 'the statement as the app asks for it').toBe(200);
  const file = path.join(dir, `statement-${lines}.pdf`);
  fs.writeFileSync(file, await r.body());
  await api.dispose();
  return file;
}

test.beforeAll(async () => {
  test.skip(!HAS_POPPLER, 'poppler (pdftotext) is not installed');
  test.skip(mongoExec('print("ok")') === null, 'no way to seed the database');
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-ovl-'));
  seeded = true;
  removeBuilding();
  const last = seed(FITS_ONE_SHEET)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .pop()!;
  expect(last, 'the test organisation').not.toBe('NO_REALM');
  realmId = (last.match(/[a-f0-9]{24}/i) || [''])[0];
  expect(realmId).toBeTruthy();
  const api = await request.newContext();
  token = await getAccessToken(api);
  await api.dispose();
});

test.afterAll(() => {
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
  if (!seeded) return;
  removeBuilding();
  const left = String(
    mongoExec(
      `print(db.buildings.find({_id: {$in: [${ALL_BUILDINGS}]}}).count());`
    )
  ).trim();
  expect(left, 'the fixture building must be gone').toBe('0');
});

test(`92.1 — ${FITS_ONE_SHEET} lines: one sheet, with the signature, as before`, async () => {
  const pdf = await statement(FITS_ONE_SHEET);
  const sheets = sheetsOf(pdf).map(rowsOf);
  expect(sheets, 'one sheet').toHaveLength(1);
  const ks = sheets[0].map((r) => r.kind);
  expect(ks.filter((k) => k === 'CLOSING')).toHaveLength(5);
  expect(ks.filter((k) => k === 'LINE')).toHaveLength(FITS_ONE_SHEET);
  expect(ks).toContain('SIGNATURE');
  // the page reads as before: title, then the reference block, then the column heading
  const at = (text: string) => sheets[0].findIndex((r) => r.text === text);
  expect(at('ΕΚΚΑΘΑΡΙΣΤΙΚΟ ΕΞΟΔΩΝ ΙΔΙΟΚΤΗΤΗ')).toBeGreaterThan(-1);
  expect(at('ΕΚΚΑΘΑΡΙΣΤΙΚΟ ΕΞΟΔΩΝ ΙΔΙΟΚΤΗΤΗ')).toBeLessThan(
    ks.indexOf('REF-LABEL')
  );
  expect(ks.indexOf('REF-LABEL')).toBeLessThan(ks.indexOf('PERIOD-LABEL'));
  expect(ks.indexOf('PERIOD-LABEL')).toBeLessThan(ks.indexOf('HEADING'));
  expect(ks.indexOf('HEADING')).toBeLessThan(ks.indexOf('LINE'));
});

for (const lines of OVER_ONE_SHEET) {
  test(`92.2 — ${lines} lines: the month breaks cleanly over its sheets`, async () => {
    const pdf = await statement(lines);
    const { sheets, wrong } = violations(pdf);
    expect(sheets, 'a month that runs over one sheet').toBeGreaterThan(1);
    expect(wrong).toEqual([]);
  });
}

test('92.3 — two buildings over three sheets: a closing block per building, each on one sheet, the signature with the last (order STB)', async () => {
  seedTwo();
  const api = await request.newContext();
  const r = await api.get(
    `${GATEWAY}/api/v2/documents/owner-statement/${encodeURIComponent(TWO_KEY)}/${TERM}`,
    { headers: { Authorization: `Bearer ${token}`, organizationid: realmId } }
  );
  expect(r.status(), 'the statement as the app asks for it').toBe(200);
  const pdf = path.join(dir, 'statement-two.pdf');
  fs.writeFileSync(pdf, await r.body());
  await api.dispose();
  const { sheets, wrong } = violations(pdf);
  expect(sheets, 'a month over three sheets').toBeGreaterThanOrEqual(3);
  expect(wrong).toEqual([]);
  const rows = sheetsOf(pdf).map(rowsOf).flat();
  const [alfa, beta] = TWO_BUILDINGS.map((b) => b.name);
  // each building's name: once above its first line, once above its closing block
  const names = rows.filter((x) => x.kind === 'BUILDING').map((x) => x.text);
  expect(names).toEqual([alfa, beta, alfa, beta]);
  // ΑΛΦΑ's lines come after its name and before ΒΗΤΑ's
  const heads = rows.flatMap((x, i) => (x.kind === 'BUILDING' ? [i] : []));
  expect(
    rows.slice(heads[0] + 1, heads[1]).filter((x) => x.kind === 'LINE')
  ).toHaveLength(TWO_BUILDINGS[0].lines);
  expect(
    rows.slice(heads[1] + 1, heads[2]).filter((x) => x.kind === 'LINE')
  ).toHaveLength(TWO_BUILDINGS[1].lines);
  // the blocks' closings, by each block's own sign; nothing asks for the buildings' net 50
  const closings = rows.filter((x) => x.kind === 'CLOSING');
  expect(closings).toHaveLength(10);
  expect(
    closings.slice(0, 5).map((x) => x.text.replace(/ -?[\d.]+,\d\d €$/, ''))
  ).toEqual([
    'Σύνολο',
    'Προηγούμενο υπόλοιπο',
    'Σύνολο πληρωμής',
    'Καταβληθέν ποσό',
    'Πιστωτικό υπόλοιπο'
  ]);
  expect(closings[4].text).toBe('Πιστωτικό υπόλοιπο 50,00 €');
  expect(closings[6].text).toBe('Προηγούμενο υπόλοιπο 100,00 €');
  expect(closings[9].text).toBe('Υπόλοιπο πληρωτέο 100,00 €');
  expect(rows.map((x) => x.text)).not.toContain('Υπόλοιπο πληρωτέο 50,00 €');
  // the block headings sit right above their five lines
  for (const name of [alfa, beta]) {
    const j = rows.map((x) => x.text).lastIndexOf(name);
    expect(rows[j + 1].text).toMatch(/^Σύνολο /);
  }
});

test('92.4 — a building name with a long unbroken run of letters never widens the page: every figure of both blocks is printed (order STB)', async () => {
  seedLong();
  const api = await request.newContext();
  const r = await api.get(
    `${GATEWAY}/api/v2/documents/owner-statement/${encodeURIComponent(LONG_KEY)}/${TERM}`,
    { headers: { Authorization: `Bearer ${token}`, organizationid: realmId } }
  );
  expect(r.status(), 'the statement as the app asks for it').toBe(200);
  const pdf = path.join(dir, 'statement-long.pdf');
  fs.writeFileSync(pdf, await r.body());
  await api.dispose();
  const sheets = sheetsOf(pdf).map(rowsOf);
  expect(sheets, 'one sheet').toHaveLength(1);
  const texts = sheets[0].map((x) => x.text);
  // the four columns are all there, and the month's line keeps its figures
  expect(texts).toContain('Περιγραφή Ποσότητα Τιμή μονάδας Σύνολο');
  expect(
    sheets[0]
      .filter((x) => x.kind === 'LINE')
      .map((x) => x.text.replace(/^.* (1 )/, '$1'))
  ).toEqual(['1 12,00 € 12,00 €']);
  expect(
    sheets[0].filter((x) => x.kind === 'CLOSING').map((x) => x.text)
  ).toEqual([
    'Σύνολο 12,00 €',
    'Προηγούμενο υπόλοιπο 0,00 €',
    'Σύνολο πληρωμής 12,00 €',
    'Καταβληθέν ποσό 0,00 €',
    'Υπόλοιπο πληρωτέο 12,00 €',
    'Σύνολο 0,00 €',
    'Προηγούμενο υπόλοιπο 34,00 €',
    'Σύνολο πληρωμής 34,00 €',
    'Καταβληθέν ποσό 0,00 €',
    'Υπόλοιπο πληρωτέο 34,00 €'
  ]);
  // and every word sits inside the sheet (210 mm wide)
  const words = sheetsOf(pdf)[0];
  expect(Math.max(...words.map((w) => w.x0))).toBeLessThan(200);
});
