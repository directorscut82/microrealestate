/* eslint-env node, jest */
/**
 * PARITY: the idempotency id the landlord app derives for an owner payment (`stableOwnerTxnId`,
 * webapps/landlord/src/utils/ownerPayment.js, with the digest of utils/txnId.js) and the server's one
 * copy of it (services/api/src/utils/ownerpaymenttxn.ts).
 *
 * pay() re-derives the id of a payer's EARLIER keys to recognise a payment typed again after his name
 * was corrected; it is only right if the server's id is the browser's, byte for byte. The browser's own
 * two files are read from the repository and evaluated here (jest cannot import an ES module of the
 * landlord workspace in this project's configuration); a field dropped, reordered or rounded
 * differently on either side fails this on the next run.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { stableOwnerTxnId as server } from '../utils/ownerpaymenttxn.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BROWSER = path.resolve(HERE, '../../../../webapps/landlord/src/utils');
const read = (file) => fs.readFileSync(path.join(BROWSER, file), 'utf8');

// the browser's functions, from its own source text: `export` dropped, the import of the digest given
function loadBrowser() {
  const txnSource = read('txnId.js').replace(/export function /g, 'function ');
  // eslint-disable-next-line no-new-func
  const digest64 = new Function(`${txnSource}\nreturn digest64;`)();
  const paySource = read('ownerPayment.js')
    .replace(/^import .*$/m, '')
    .replace(/export function /g, 'function ');
  // eslint-disable-next-line no-new-func
  const stableOwnerTxnId = new Function('digest64', `${paySource}\nreturn stableOwnerTxnId;`)(digest64);
  return { digest64, stableOwnerTxnId };
}
const browser = loadBrowser();

function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const R = mulberry32(20261219);
const int = (a, b) => a + Math.floor(R() * (b - a + 1));
const pick = (xs) => xs[int(0, xs.length - 1)];
const chance = (p) => R() < p;
const word = () => pick(['ΔΟΚΙΜΗ', 'ΑΛΦΑ', 'ΒΗΤΑ', 'ref', 'ΟΔΟΣ', 'a|b', 'x y', 'ΕΝΟΙΚΙΟ', '12/2026', 'ά', '€', '#', '&', '=', ',', ':', '\'', '"', '%']);
const text = () => {
  const n = int(0, 5);
  const parts = Array.from({ length: n }, word);
  const pad = () => ' '.repeat(int(0, 2));
  return `${pad()}${parts.join(pick([' ', '  ', ' | ', ', ']))}${pad()}`;
};
const hex = () => Array.from({ length: 24 }, () => '0123456789abcdef'[int(0, 15)]).join('');
const amount = () =>
  pick([
    () => int(1, 500),
    () => int(1, 50000) / 100,
    () => Math.round(R() * 1e6) / 1000,
    () => R() * 100,
    () => 0.1 + 0.2,
    () => 1.005,
    () => 25,
    () => 10.1
  ])();
const date = () => pick([() => `${String(int(1, 28)).padStart(2, '0')}/${String(int(1, 12)).padStart(2, '0')}/${int(2025, 2027)}`, () => '', () => undefined, () => '2026-12-19'])();
const key = () =>
  pick([
    () => `n:${text().trim().toLowerCase()}|99900${String(int(0, 9999)).padStart(4, '0')}`,
    () => `m:${hex()}`,
    () => '',
    () => undefined,
    () => 'n:δοκιμη αλφα|999000011'
  ])();
function payload() {
  const p = {};
  if (chance(0.97)) p.amount = amount();
  if (chance(0.9)) p.date = date();
  if (chance(0.9)) p.type = pick(['cash', 'transfer', 'cheque', '', undefined]);
  if (chance(0.7)) p.reference = text();
  if (chance(0.6)) p.description = pick([text(), '   ', '', 'ν', 'Ι\u00ad|x', '\ud800 lone', 'ημέρα 😀 | πληρωμή; "α" & β %']);
  if (chance(0.5)) {
    p.allocation = Array.from({ length: int(0, 4) }, () => ({ ownerExpenseId: hex(), amount: amount() }));
  }
  return p;
}

describe('the server copy of the owner payment id is the browser\'s', () => {
  it('the browser files are the ones this test evaluates (the derivation has not moved)', () => {
    expect(read('ownerPayment.js')).toContain('export function stableOwnerTxnId(ownerKey, payload)');
    expect(read('txnId.js')).toContain('export function digest64(basis)');
  });

  it('gives the same id on 20000 random payloads (amounts with cents, every type, references with spaces, allocations in any order, notes with Greek and punctuation)', () => {
    let different = 0;
    let withNote = 0;
    let withAllocation = 0;
    const first = [];
    for (let i = 0; i < 20000; i++) {
      const k = key();
      const p = payload();
      const a = server(k, p);
      const b = browser.stableOwnerTxnId(k, p);
      if (a !== b) {
        different++;
        if (first.length < 3) first.push({ k, p, a, b });
      }
      if (String(p.description || '').trim()) withNote++;
      if (p.allocation && p.allocation.length) withAllocation++;
    }
    process.stdout.write(`[parity] 20000 payloads, ${different} differences (${withNote} with a note, ${withAllocation} with an allocation)\n`);
    expect(first).toEqual([]);
    expect(different).toBe(0);
    expect(withNote).toBeGreaterThan(5000);
    expect(withAllocation).toBeGreaterThan(5000);
  });

  it('allocations in any order give one id, and a note makes another', () => {
    const a = { ownerExpenseId: 'a1', amount: 10 };
    const b = { ownerExpenseId: 'b2', amount: 15.5 };
    const base = { amount: 25.5, date: '19/12/2026', type: 'cash', reference: ' r ' };
    expect(server('n:x|1', { ...base, allocation: [a, b] })).toBe(server('n:x|1', { ...base, allocation: [b, a] }));
    expect(server('n:x|1', { ...base, allocation: [a, b] })).toBe(browser.stableOwnerTxnId('n:x|1', { ...base, allocation: [b, a] }));
    expect(server('n:x|1', base)).not.toBe(server('n:x|1', { ...base, description: 'σημείωση' }));
    expect(server('n:x|1', base)).not.toBe(server('n:y|1', base));
    expect(server('n:x|1', base)).toMatch(/^own-[0-9a-f]{16}$/);
  });

  it('the server\'s id satisfies the contract pay() checks (8-80 characters of [A-Za-z0-9._-])', () => {
    for (let i = 0; i < 500; i++) expect(server(key(), payload())).toMatch(/^[A-Za-z0-9._-]{8,80}$/);
  });
});
