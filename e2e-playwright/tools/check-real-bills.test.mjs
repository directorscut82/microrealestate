/**
 * The real-bills check prints VERDICTS ONLY and fails on a difference (order NOVA, N7).
 *
 * Run by `node --test` from the repository root. A fake api on 127.0.0.1 (port 0: the
 * system picks one) answers each document by a marker written INSIDE the invented file,
 * because the script sends every file under one neutral name. Every name, month and amount
 * below is invented; the files live in a temporary folder that is removed at the end.
 */
/* eslint-env node */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'check-real-bills.mjs'
);
const DAY = '2030-01-10T00:00:00.000Z';
const NOVA_FIELDS = {
  provider: 'nova',
  billingId: 'x',
  periodStart: DAY,
  periodEnd: DAY,
  issueDate: DAY,
  dueDate: DAY,
  rfCode: 'x'
};
/** What the fake api answers, by the marker in the file's content. */
const ANSWERS = {
  'nova-ok': {
    success: true,
    parsed: { ...NOVA_FIELDS, totalAmount: 12.34, chargeableAmount: 12.34 }
  },
  'deh-ok': {
    success: true,
    parsed: {
      ...NOVA_FIELDS,
      provider: 'deh',
      paymentCode: 'x',
      totalAmount: 23.45
    }
  },
  'odd-provider': {
    success: true,
    parsed: { ...NOVA_FIELDS, provider: 'EVILPROVIDER2030', totalAmount: 45.67 }
  },
  'nova-mismatch': {
    success: true,
    parsed: { ...NOVA_FIELDS, totalAmount: 98.76, chargeableAmount: 98.76 }
  },
  'nova-no-rf': {
    success: true,
    parsed: {
      ...NOVA_FIELDS,
      rfCode: undefined,
      totalAmount: 34.56,
      chargeableAmount: 34.56
    }
  },
  'receipt-ok': {
    success: true,
    recognized: { amount: 12.34, date: DAY, rfCodes: ['x'] },
    candidates: [{ strong: true, proposed: true }, { strong: false }]
  }
};

let server;
let base;
let root;

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const marker = Object.keys(ANSWERS).find((k) =>
        body.includes(`case:${k};`)
      );
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify([marker ? ANSWERS[marker] : { success: false }]));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/api/v2`;
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-real-bills-'));
});

after(async () => {
  await new Promise((r) => server.close(r));
  fs.rmSync(root, { recursive: true, force: true });
});

/** A folder of invented documents: { 'bills/<name>': '<marker>' | null (a dangling link) }. */
function folder(name, files) {
  const dir = path.join(root, name);
  for (const [rel, marker] of Object.entries(files)) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (marker === null)
      fs.symlinkSync(path.join(dir, 'gone', 'nothing.pdf'), file);
    else fs.writeFileSync(file, `%PDF-1.4 case:${marker};`);
  }
  return { dir, names: Object.keys(files).map((rel) => path.basename(rel)) };
}

function run(dir) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [SCRIPT, dir, '--base', base],
      {
        env: { ...process.env, MRE_TOKEN: 't', MRE_ORG_ID: 'o' },
        timeout: 20_000
      },
      (error, stdout, stderr) =>
        resolve({ code: error ? error.code : 0, out: `${stdout}\n${stderr}` })
    );
  });
}

/** Nothing of a name: the base name, its amount (dot or comma) and its year-month. */
function assertNothingOfNames(out, names) {
  for (const name of names) {
    const amount = name.match(/-([\d.]+)\.pdf$/)[1];
    const month = name.match(/-(\d{4}-\d{2})-/)?.[1];
    assert.ok(!out.includes(name), 'a file name was printed');
    assert.ok(
      !out.includes(name.replace(/\.pdf$/, '')),
      'a file name was printed'
    );
    assert.ok(!out.includes(amount), 'an amount of a name was printed');
    assert.ok(
      !out.includes(amount.replace('.', ',')),
      'an amount of a name was printed'
    );
    if (month) assert.ok(!out.includes(month), 'a month of a name was printed');
  }
}

test('a clean folder: exit 0, verdicts only, known providers only', async () => {
  const { dir, names } = folder('clean', {
    'bills/bill-01-NOVA-2030-01-12.34.pdf': 'nova-ok',
    'bills/bill-02-DEH-2030-02-23.45.pdf': 'deh-ok',
    'bills/bill-03-ACMETEL-2030-03-45.67.pdf': 'odd-provider',
    'receipts/receipt-01-ALPHA-NOVA-12.34.pdf': 'receipt-ok'
  });
  const { code, out } = await run(dir);
  assert.equal(code, 0, out);
  assertNothingOfNames(out, names);
  assert.ok(
    !out.includes('ACMETEL'),
    'an unknown provider word of a name was printed'
  );
  assert.ok(
    !out.includes('EVILPROVIDER'),
    'a provider string of the answer was printed'
  );
  assert.match(out, /bill 3 \(OTHER\) · .* named other = other/);
  assert.match(out, /bill 1 \(NOVA\) · .* named nova = nova · parsed/);
  // A receipt's line says whether a candidate is proposed and how many are strong, no more.
  assert.match(
    out,
    /receipt 1 \(ALPHA for NOVA\) · .* proposed one · strong 1/
  );
});

test('an amount that equals neither figure the app read: exit 1', async () => {
  const { dir, names } = folder('mismatch', {
    'bills/bill-01-NOVA-2030-01-12.34.pdf': 'nova-mismatch'
  });
  const { code, out } = await run(dir);
  assert.equal(code, 1, out);
  assert.match(out, /amount ≠ \(neither\)/);
  assertNothingOfNames(out, names);
});

test('a NOVA bill without a field the app reads: exit 1', async () => {
  const { dir } = folder('nofield', {
    'bills/bill-01-NOVA-2030-01-34.56.pdf': 'nova-no-rf'
  });
  const { code, out } = await run(dir);
  assert.equal(code, 1, out);
  assert.match(out, /rfCode EMPTY/);
});

test('a file that cannot be read: exit 1, named by its number only', async () => {
  const { dir, names } = folder('broken', {
    'bills/bill-01-NOVA-2030-01-12.34.pdf': 'nova-ok',
    'bills/bill-02-NOVA-2030-05-56.78.pdf': null,
    'receipts/receipt-01-CREDIA-NOVA-67.89.pdf': null
  });
  const { code, out } = await run(dir);
  assert.equal(code, 1, out);
  assert.match(out, /bill 2 · could not be checked/);
  assert.match(out, /receipt 1 · could not be checked/);
  assertNothingOfNames(out, names);
  assert.ok(!out.includes(dir), 'the folder path was printed');
});

test('a folder that does not exist: exit 1', async () => {
  const { code, out } = await run(path.join(root, 'no-such-folder'));
  assert.equal(code, 1, out);
});

test('a folder that holds no bill: exit 1', async () => {
  const { dir } = folder('only-receipts', {
    'receipts/receipt-01-ALPHA-NOVA-12.34.pdf': 'receipt-ok'
  });
  const { code, out } = await run(dir);
  assert.equal(code, 1, out);
});
