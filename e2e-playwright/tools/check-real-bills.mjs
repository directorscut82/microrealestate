/**
 * Check the app against a folder of REAL bills and receipts — printing VERDICTS ONLY.
 *
 *   MRE_TOKEN=<access token> MRE_ORG_ID=<organisation id> \
 *     node tools/check-real-bills.mjs <folder> --base http://127.0.0.1:<api port>/api/v2
 *
 * The folder holds, as the landlord names them:
 *   bills/bill-<n>-<PROVIDER>-<YYYY>-<MM>-<AMOUNT>.pdf
 *   receipts/receipt-<n>-<BANK>-<PROVIDER>-<AMOUNT>.pdf
 * Each bill goes to `POST /bills/parse`, each receipt to `POST /bills/payment-receipt`
 * (neither writes anything), under a NEUTRAL file name: the api logs file names, and the
 * landlord's names carry a real month and amount.
 *
 * WHY VERDICTS ONLY. These are a real person's documents and this file is in a PUBLIC
 * repository; its output gets pasted into reports. So it never prints a value — no
 * number, code, date or amount, and no file name (the name holds the amount), not even
 * in an error: a document is «bill 3 (NOVA)», by its number in the folder, and a word
 * taken from a name or from the api's answer is printed only if it is one of the known
 * providers or banks («OTHER» otherwise). For each field it says present / EMPTY, and for
 * the amount in the file's name whether it equals what the app read as TO PAY or as THIS
 * BILL'S charge.
 *
 * Exit 1 when a ΔΕΗ, ΕΥΔΑΠ or NOVA bill is not named as its provider or lacks a field
 * the app reads for that provider, when an amount of a name equals neither figure the
 * app read, when a document could not be checked, or when the folder holds no bill. Use a TEST organisation's token: a
 * parse matches the bill against that organisation's δαπάνες.
 */
/* eslint-env node */
import fs from 'fs';
import path from 'path';

const args = process.argv.slice(2);
const at = args.indexOf('--base');
const base = at >= 0 ? args[at + 1] : undefined;
const folder = args.find((a, i) => !a.startsWith('--') && i !== at + 1);
const token = process.env.MRE_TOKEN;
const orgId = process.env.MRE_ORG_ID;
if (!folder || !base || !token || !orgId) {
  console.error(
    'usage: MRE_TOKEN=… MRE_ORG_ID=… node tools/check-real-bills.mjs <folder> --base <api url>'
  );
  process.exit(2);
}

const PROVIDER = { DEH: 'deh', EYDAP: 'eydap', NOVA: 'nova', EPA: 'epa' };
const BANKS = ['ALPHA', 'PIRAEUS', 'CREDIA', 'EUROBANK', 'NBG'];
const APP_PROVIDERS = ['deh', 'eydap', 'epa', 'telecom', 'nova', 'other'];
/** A word from a name or an answer, printed only if it is a known one. */
const known = (word, list, other) =>
  list.includes(String(word)) ? String(word) : other;
// What the app reads for each provider (the fields its card shows).
const REQUIRED = {
  deh: [
    'billingId',
    'totalAmount',
    'periodStart',
    'periodEnd',
    'issueDate',
    'dueDate',
    'rfCode',
    'paymentCode'
  ],
  eydap: [
    'billingId',
    'totalAmount',
    'chargeableAmount',
    'periodStart',
    'periodEnd',
    'issueDate',
    'dueDate',
    'paymentCode'
  ],
  nova: [
    'billingId',
    'totalAmount',
    'chargeableAmount',
    'periodStart',
    'periodEnd',
    'issueDate',
    'dueDate',
    'rfCode'
  ]
};

const amountOf = (raw) => Number(String(raw).replace(',', '.'));
const sameMoney = (a, b) =>
  a !== undefined &&
  a !== null &&
  Number.isFinite(Number(a)) &&
  Number.isFinite(b) &&
  Math.abs(Number(a) - b) < 0.005;
const has = (v) => v !== undefined && v !== null && v !== '';

async function post(route, file) {
  const fd = new FormData();
  const ext = path.extname(file).toLowerCase();
  const type =
    ext === '.pdf'
      ? 'application/pdf'
      : ext === '.png'
        ? 'image/png'
        : 'image/jpeg';
  fd.append(
    'bills',
    new Blob([fs.readFileSync(file)], { type }),
    `document${ext}`
  );
  const t0 = Date.now();
  const res = await fetch(`${base}${route}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, organizationid: orgId },
    body: fd
  });
  const json = await res.json().catch(() => null);
  return {
    status: res.status,
    row: Array.isArray(json) ? json[0] : null,
    secs: (Date.now() - t0) / 1000
  };
}

let failed = false;
const list = (dir) => {
  try {
    return fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((f) => !f.startsWith('.'))
          .sort()
      : [];
  } catch {
    failed = true;
    console.log(`a folder could not be listed`);
    return [];
  }
};

async function checkBill(n, name) {
  const m = name.match(
    /^bill-[^-]+-([A-Z]+)-\d{4}-\d{2}-([\d.,]+)\.(pdf|png|jpe?g)$/i
  );
  if (!m) return false;
  const label = known(m[1].toUpperCase(), Object.keys(PROVIDER), 'OTHER');
  const expected = PROVIDER[label] || 'other';
  const nameAmount = amountOf(m[2]);
  const { status, row, secs } = await post(
    '/bills/parse',
    path.join(folder, 'bills', name)
  );
  const fields = row?.success ? row.parsed || {} : row?.partial || {};
  const named = known(
    row?.success ? row.parsed?.provider : row?.detectedProvider,
    APP_PROVIDERS,
    row?.success || row?.detectedProvider ? 'other' : 'none'
  );
  const required = REQUIRED[expected] || ['totalAmount'];
  const empty = required.filter((f) => !has(fields[f]));
  const toPay = sameMoney(fields.totalAmount, nameAmount);
  const thisBill = sameMoney(fields.chargeableAmount, nameAmount);
  const amount = toPay
    ? thisBill
      ? 'amount = to pay = this bill'
      : 'amount = to pay'
    : thisBill
      ? 'amount = this bill'
      : 'amount ≠ (neither)';
  const ok = named === expected && empty.length === 0 && row?.success === true;
  if (expected !== 'other' && !ok) failed = true;
  if (!toPay && !thisBill) failed = true;
  console.log(
    [
      `bill ${n} (${label})`,
      `http ${Number(status)}`,
      `named ${named} ${named === expected ? '=' : '≠'} ${expected}`,
      row?.success ? 'parsed' : 'REFUSED',
      required
        .map((f) => `${f} ${has(fields[f]) ? 'present' : 'EMPTY'}`)
        .join(', '),
      `priorBalance ${has(fields.priorBalance) ? 'present' : 'none'}`,
      amount,
      `${secs.toFixed(1)} s`
    ].join(' · ')
  );
  return true;
}

async function checkReceipt(n, name) {
  const m = name.match(
    /^receipt-[^-]+-([A-Z]+)-([A-Z]+)-([\d.,]+)\.(pdf|png|jpe?g)$/i
  );
  if (!m) return;
  const bank = known(m[1].toUpperCase(), BANKS, 'OTHER');
  const provider = known(m[2].toUpperCase(), Object.keys(PROVIDER), 'OTHER');
  const { status, row, secs } = await post(
    '/bills/payment-receipt',
    path.join(folder, 'receipts', name)
  );
  const r = row?.recognized || {};
  const equal = sameMoney(r.amount, amountOf(m[3]));
  if (!equal) failed = true;
  console.log(
    [
      `receipt ${n} (${bank} for ${provider})`,
      `http ${Number(status)}`,
      `amount ${equal ? 'equal' : has(r.amount) ? 'DIFFERENT' : 'EMPTY'}`,
      `date ${has(r.date) ? 'present' : 'EMPTY'}`,
      `payment code ${Array.isArray(r.rfCodes) && r.rfCodes.length ? 'present' : 'EMPTY'}`,
      // Which candidate the server proposes: never which one, a bill's name holds a value.
      `proposed ${(row?.candidates || []).some((c) => c.proposed) ? 'one' : 'none'}`,
      `strong ${(row?.candidates || []).filter((c) => c.strong).length}`,
      `${secs.toFixed(1)} s`
    ].join(' · ')
  );
}

// A document that cannot be read or sent is a FAILURE, named by its number only: the error
// itself would print the file's path, and the name holds a real month and amount.
let n = 0;
let bills = 0;
for (const name of list(path.join(folder, 'bills'))) {
  n += 1;
  try {
    if (await checkBill(n, name)) bills += 1;
  } catch {
    bills += 1;
    failed = true;
    console.log(`bill ${n} · could not be checked`);
  }
}
// Nothing checked is not a pass: a wrong folder (or an empty one) must not read as «clean».
if (!bills) {
  failed = true;
  console.log('no bill to check in the folder');
}
n = 0;
for (const name of list(path.join(folder, 'receipts'))) {
  n += 1;
  try {
    await checkReceipt(n, name);
  } catch {
    failed = true;
    console.log(`receipt ${n} · could not be checked`);
  }
}

process.exit(failed ? 1 : 0);
