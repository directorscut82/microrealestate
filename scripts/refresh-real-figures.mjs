#!/usr/bin/env node
/**
 * Refresh the local list of the organisation's real money figures: `.secrets/real-figures.tsv`
 * of the MAIN checkout, read by scripts/scan-pii.mjs and scripts/scan-push.mjs (see
 * scripts/real-figures.mjs). Run by the lead before a ship; never by a hook.
 *
 *   node scripts/refresh-real-figures.mjs [--base <url>]
 *     --base   the gateway (default: the NAS, as scripts/deploy-nas.sh names it)
 *     account  .secrets/landlord-account (EMAIL, PASSWORD, REALM), through the sign-in;
 *              OR REAL_FIGURES_TOKEN + REAL_FIGURES_ORG in the environment (a sandbox: no sign-in)
 *
 * Reads with GET only (the one POST is the sign-in), and a listed endpoint that does not answer
 * 200 is an error, not an empty set: a list that silently lost a year reads like a clean one.
 * Prints COUNTS only. The figures go to the file and nowhere else.
 *
 * (`--out-dir <dir>` writes the list there instead of `.secrets/`: for testing the script.)
 */
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync
} from 'node:fs';
import path from 'node:path';
import {
  isFigureScannedPath,
  isGuarded,
  numberTokens,
  treeAndSecrets
} from './real-figures.mjs';

const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? undefined : process.argv[i + 1];
};
const BASE = (arg('--base') || 'http://192.168.0.96:1350').replace(/\/+$/, '');
const { repo: REPO, secrets: SECRETS } = treeAndSecrets();
const OUT_DIR = arg('--out-dir') || SECRETS;

/**
 * EVERY numeric key the answers hold is classified here: money, or not money. A number under
 * a key in neither list stops the script, naming the key and the endpoint: a list that drops
 * an unknown key in silence reads exactly like a complete one. Built from what
 * services/api/src/managers/frontdata.ts and the endpoints below return (2026-12).
 */
const MONEY_KEYS = new Set([
  'actualCost', 'amount', 'balance', 'baseRent', 'billedAmount', 'buildingCharges',
  'buildingChargesTotal', 'charged', 'charges', 'chargesOnRent', 'collected',
  'collectedProjected', 'cost', 'credit', 'debts', 'deposit', 'discount', 'discountAmount', 'due',
  'earlierYears', 'estimate', 'estimatedCost', 'expense', 'expenses', 'extracharge', 'grandTotal',
  'guaranty', 'guarantyPayback', 'income', 'incomeBilled', 'incomeDue', 'incomeEstimate',
  'incomeLeft', 'incomeNotPaid', 'incomeOwed', 'incomePaid', 'incomeProjected', 'incomeSettled',
  'inputAmount', 'inputRent', 'left', 'monthly', 'net', 'netProjected', 'newBalance', 'notPaid',
  'originalTotalAmount', 'outstanding', 'owed', 'ownerAmount', 'ownerBilledTotal',
  'ownerDirectTotal', 'ownerExpenses', 'ownerExpensesEstimate', 'ownerExpensesPaid',
  'ownerExpensesProjected', 'ownerUnbilledTotal', 'paid', 'paidAmount', 'paidTotal', 'payment',
  'preTaxAmount', 'preTaxTotal', 'price', 'projected', 'promo', 'received', 'rent', 'rental',
  'settled', 'tax', 'taxProjected', 'tenantTotal', 'toCome', 'toDate', 'total', 'totalAmount',
  'totalCarriedBalance', 'totalCredit', 'totalNotPaid', 'totalOutstanding', 'totalPaid',
  'totalToPay', 'totalWithoutBalanceAmount', 'totalWithoutVatAmount', 'totalYearExpenses',
  'totalYearExpensesPaid', 'totalYearRevenues', 'variable', 'vat', 'vatAmount'
]);
// Ids, versions, counts, months, years, terms, shares, percentages, ratios, thousandths,
// surfaces and floors.
const NOT_MONEY_KEYS = new Set([
  '__v', '_tenantVersion', 'billedTerm', 'buildingCount', 'chargeTerm', 'coOwnerCount', 'count',
  'countAll', 'countMonthNotPaid', 'countNotPaid', 'countOwing', 'countPaid',
  'countPartiallyPaid', 'emergencies', 'floor', 'forTerm', 'inProgress', 'landSurface',
  'managedCount', 'month', 'months', 'numberOfTerms', 'occupancyRate', 'ownerPercentage',
  'percentage', 'planned', 'propertyCount', 'share', 'startTerm', 'surface', 'targetTerm',
  'tenantCount', 'tenantSharePercentage', 'term', 'totalFloors', 'unitCount', 'unitFloor',
  'value', 'vatRatio', 'year', 'yearBuilt'
]);
// Objects whose every numeric member is money, keyed by an expense type or a bucket.
const MONEY_MAPS = new Set(['buildingChargesByType', 'paidByBucket']);
// Objects whose members are not money although named like it: a share's basis
// (share/total/count), the repairs' counts per status, and the counts of sent documents
// per kind under `count` (/rents/:year/:month).
const NOT_MONEY_PARENTS = new Set(['basis', 'status', 'count']);

// Most specific first: a figure is counted once, in the first category it appears in.
const CATEGORIES = [
  'tenant-rent', 'tenant-balance', 'tenant-month-total', 'tenant-payment', 'tenant-deposit',
  'owner-charge-row', 'owner-list-total', 'building-expense', 'building-typed-amount',
  'building-statement-row', 'building-card', 'building-breakdown', 'bill', 'overview',
  'dashboard', 'accounting'
];

function categoryOf(endpoint, p, key) {
  const tenantSide = /^\/(rents|tenants)/.test(endpoint);
  if (/^guaranty|^deposit/.test(key)) return 'tenant-deposit';
  if ((tenantSide && (key === 'rent' || key === 'rental')) || key === 'baseRent') return 'tenant-rent';
  if (tenantSide && /payments\[\]/.test(p)) return 'tenant-payment';
  if (tenantSide && key === 'payment') return 'tenant-payment';
  if (tenantSide && /balance|NotPaid|CarriedBalance/i.test(key)) return 'tenant-balance';
  if (endpoint.startsWith('/dashboard') && /topUnpaid/.test(p)) return 'tenant-balance';
  if (tenantSide) return 'tenant-month-total';
  if (endpoint === '/owners/:ownerKey' && /\.charges\[\]/.test(p)) return 'owner-charge-row';
  if (/ownerMonthlyExpenses\[\]|settlements\[\]/.test(p)) return 'owner-charge-row';
  if (endpoint.startsWith('/owners')) return 'owner-list-total';
  if (endpoint.endsWith('/expense-breakdown')) return 'building-breakdown';
  if (endpoint.startsWith('/buildings')) {
    if (key === 'inputAmount') return 'building-typed-amount';
    if (/^(\[\])?\.expenses\[\]\.[^.]+$/.test(p)) return 'building-expense';
    if (/monthlyCharges\[\]/.test(p)) return 'building-statement-row';
    return 'building-card';
  }
  if (endpoint.startsWith('/bills') || /pendingBills/.test(p)) return 'bill';
  if (endpoint.startsWith('/dashboard/overview')) return 'overview';
  if (endpoint.startsWith('/accounting')) return 'accounting';
  return 'dashboard';
}

// ── reading the api ─────────────────────────────────────────────────────────────────────────
const requests = { GET: 0, POST: 0 };
let token = process.env.REAL_FIGURES_TOKEN || '';
let orgId = process.env.REAL_FIGURES_ORG || '';

function parseEnvFile(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return out;
}

async function signIn() {
  const file = path.join(SECRETS, 'landlord-account');
  if (!existsSync(file)) fail('no REAL_FIGURES_TOKEN/REAL_FIGURES_ORG and no .secrets/landlord-account');
  const account = parseEnvFile(readFileSync(file, 'utf8'));
  requests.POST++;
  const answer = await request('the sign-in', `${BASE}/api/v2/authenticator/landlord/signin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: BASE },
    body: JSON.stringify({ email: account.EMAIL, password: account.PASSWORD })
  });
  token = answer?.accessToken;
  if (!token) fail('the sign-in gave no token');
  const realms = await get('/realms', '/realms', { withOrg: false });
  const realm = (realms || []).find((r) => r.name === (account.REALM || 'landlord'));
  if (!realm) fail('the account has no organisation of that name');
  orgId = realm._id;
}

// Every error says what failed and nothing it received: no body, no header, no stack (an
// answer of the real organisation is what the list is made of).
function fail(message) {
  process.stderr.write(`refresh-real-figures: ${message}. Nothing written.\n`);
  process.exit(1);
}

const DEFAULT_TIME_LIMIT_MS = 30000;
// REAL_FIGURES_TIME_LIMIT_MS: for the script's tests (a fake api that never answers).
const TIME_LIMIT_MS = Number(process.env.REAL_FIGURES_TIME_LIMIT_MS) || DEFAULT_TIME_LIMIT_MS;
// A key or a category is printed with no digit: either can be an input that holds a figure.
const noDigits = (text) => String(text).replace(/\d/g, '#');

/** One request: 200 and JSON, or an error. A redirect is not followed. */
async function request(endpoint, url, options) {
  let res;
  try {
    res = await fetch(url, {
      ...options,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIME_LIMIT_MS)
    });
  } catch (err) {
    if (err?.name === 'TimeoutError')
      fail(`${endpoint}: no answer within ${TIME_LIMIT_MS / 1000} s`);
    fail(`${endpoint}: the request failed (${err?.cause?.code || err?.name || 'error'})`);
  }
  if (res.status !== 200) fail(`${endpoint} answered ${res.status}`);
  let text;
  try {
    text = await res.text();
  } catch {
    fail(`${endpoint}: the answer could not be read`);
  }
  try {
    return JSON.parse(text);
  } catch {
    fail(`${endpoint}: the answer is not JSON`);
  }
}

const found = new Map(); // cents -> { categories: Set, places: Set }
const unknownKeys = new Set(); // `<key> (under <parent>) in <endpoint>`, never a value

function collect(endpoint, value, p = '', key = '', parent = '') {
  if (Array.isArray(value)) return value.forEach((v) => collect(endpoint, v, `${p}[]`, key, parent));
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      // a key that is not an identifier may be a name: it is never printed
      const named = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : '*';
      collect(endpoint, v, `${p}.${named}`, named, key);
    }
    return;
  }
  if (typeof value !== 'number' || !Number.isFinite(value)) return;
  const money =
    MONEY_MAPS.has(parent) || (MONEY_KEYS.has(key) && !NOT_MONEY_PARENTS.has(parent));
  if (!money) {
    if (!NOT_MONEY_PARENTS.has(parent) && !NOT_MONEY_KEYS.has(key))
      unknownKeys.add(
        `${noDigits(key || '(a bare number)')} (under ${noDigits(parent || 'the top')}) in ${endpoint}`
      );
    return;
  }
  const cents = Math.round(Math.abs(value) * 100);
  if (!cents) return;
  const entry = found.get(cents) || { categories: new Set(), places: new Set() };
  entry.categories.add(categoryOf(endpoint, p, key));
  entry.places.add(`${endpoint} ${p}`);
  found.set(cents, entry);
}

/** GET `url`; `endpoint` is its template, for the category and the places. */
async function get(endpoint, url, { withOrg = true } = {}) {
  requests.GET++;
  const json = await request(`GET ${endpoint}`, `${BASE}/api/v2${url}`, {
    method: 'GET',
    headers: {
      Origin: BASE,
      Authorization: `Bearer ${token}`,
      ...(withOrg ? { organizationId: orgId } : {})
    }
  });
  if (withOrg) collect(endpoint, json);
  return json;
}

// The organisation's year (Europe/Athens), as the api's own clock reads it.
const year = Number(
  new Intl.DateTimeFormat('en', { timeZone: 'Europe/Athens', year: 'numeric' }).format(new Date())
);
const years = [year - 1, year, year + 1];
const terms = years.flatMap((y) =>
  Array.from({ length: 12 }, (_, i) => `${y}${String(i + 1).padStart(2, '0')}0100`)
);

// Never onto a path git tracks (the list is local, always): checked before the first request.
const OUT_FILE = path.join(OUT_DIR, 'real-figures.tsv');
function isTrackedPath(file) {
  try {
    const dir = existsSync(file) && !statSync(file).isDirectory() ? path.dirname(file) : file;
    return (
      execFileSync('git', ['ls-files', '--', path.relative(dir, file) || '.'], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim() !== ''
    );
  } catch {
    return false; // not inside a repository
  }
}
if (existsSync(OUT_DIR) && !statSync(OUT_DIR).isDirectory())
  fail('--out-dir is not a directory');
if (isTrackedPath(OUT_DIR) || isTrackedPath(OUT_FILE))
  fail('the list would be written onto a path git tracks');

// The figures the api never returns (amounts on the landlord's sample bills and receipts):
// `figure<TAB>category` lines the lead writes by hand, `#` comments and blank lines allowed.
// Optional. Read before the first request; nothing of it is ever printed.
const EXTRA_FILE = path.join(SECRETS, 'real-figures.extra.tsv');
const extra = [];
if (existsSync(EXTRA_FILE)) {
  let text;
  try {
    text = readFileSync(EXTRA_FILE, 'utf8');
  } catch {
    fail('.secrets/real-figures.extra.tsv cannot be read');
  }
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\r$/, '');
    if (!line.trim() || line.startsWith('#')) return;
    const m = line.match(/^(\d+)\.(\d{2})\t([a-z][a-z-]*)$/);
    if (!m) fail(`.secrets/real-figures.extra.tsv line ${i + 1} cannot be read`);
    extra.push({ cents: Number(m[1]) * 100 + Number(m[2]), category: m[3] });
  });
}

if (!token || !orgId) await signIn();
await get('/dashboard', '/dashboard');
for (const y of years) await get('/dashboard/overview/:year', `/dashboard/overview/${y}`);
for (const y of years) await get('/accounting/:year', `/accounting/${y}`);
for (const y of years)
  for (let m = 1; m <= 12; m++) await get('/rents/:year/:month', `/rents/${y}/${m}`);
const owners = await get('/owners', '/owners');
for (const y of years) await get('/owners?year', `/owners?year=${y}`);
for (const o of owners)
  await get('/owners/:ownerKey', `/owners/${encodeURIComponent(o.ownerKey)}`);
const tenants = await get('/tenants', '/tenants');
for (const t of tenants) {
  await get('/tenants/:id', `/tenants/${t._id}`);
  await get('/rents/tenant/:id', `/rents/tenant/${t._id}`);
}
const buildings = await get('/buildings', '/buildings');
for (const b of buildings) {
  await get('/buildings/:id', `/buildings/${b._id}`);
  for (const term of terms)
    await get('/buildings/:id/expense-breakdown', `/buildings/${b._id}/expense-breakdown?term=${term}`);
}
await get('/bills', '/bills');
await get('/properties', '/properties');
await get('/leases', '/leases');
if (unknownKeys.size)
  fail(
    `numbers under keys that are neither money nor not-money: ${[...unknownKeys].join('; ')}` +
      ' (classify them in MONEY_KEYS or NOT_MONEY_KEYS)'
  );
// The extra file's figures join with their own category and one place; one the api also
// returned keeps the api's.
for (const { cents, category } of extra) {
  if (cents && !found.has(cents))
    found.set(cents, { categories: new Set([category]), places: new Set(['the extra file']) });
}

// ── treeHits: the figure's tokens in the tracked tree at HEAD, read as the scanner reads ──
const treeHits = new Map([...found.keys()].map((c) => [String(c), 0]));
const listing = execFileSync('git', ['ls-tree', '-r', '-z', 'HEAD'], {
  cwd: REPO,
  encoding: 'utf8',
  maxBuffer: 256 * 1024 * 1024
});
const blobsOf = new Map(); // blob -> number of scanned paths holding it
for (const entry of listing.split('\0')) {
  const m = entry.match(/^\d+ blob ([0-9a-f]{40})\t(.*)$/);
  if (m && isFigureScannedPath(m[2])) blobsOf.set(m[1], (blobsOf.get(m[1]) || 0) + 1);
}
const blobs = [...blobsOf.keys()];
for (let i = 0; i < blobs.length; i += 800) {
  const res = spawnSync('git', ['-C', REPO, 'cat-file', '--batch'], {
    input: blobs.slice(i, i + 800).join('\n') + '\n',
    maxBuffer: 1024 * 1024 * 1024
  });
  const buf = res.stdout;
  let pos = 0;
  while (buf && pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl < 0) break;
    const [sha, , sizeText] = buf.subarray(pos, nl).toString('utf8').split(' ');
    const size = parseInt(sizeText, 10) || 0;
    const body = buf.subarray(nl + 1, nl + 1 + size);
    pos = nl + 1 + size + 1;
    if (!size || size > 8 * 1024 * 1024 || body.subarray(0, 8192).includes(0)) continue;
    for (const { cents } of numberTokens(body.toString('utf8'))) {
      for (const c of new Set(cents)) {
        if (treeHits.has(c)) treeHits.set(c, treeHits.get(c) + blobsOf.get(sha));
      }
    }
  }
}

// ── the list ───────────────────────────────────────────────────────────────────────────────
const rows = [...found.entries()].sort((a, b) => a[0] - b[0]);
const perCategory = new Map(CATEGORIES.map((c) => [c, 0]));
let guarded = 0;
const lines = [`# generated ${new Date().toISOString()} from ${BASE}`];
for (const [cents, { categories, places }] of rows) {
  const category = CATEGORIES.find((c) => categories.has(c)) ?? [...categories][0];
  const hits = treeHits.get(String(cents));
  perCategory.set(category, (perCategory.get(category) || 0) + 1);
  if (isGuarded(String(cents), hits)) guarded++;
  const figure = `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`;
  lines.push(`${figure}\t${category}\t${places.size}\t${hits}`);
}
mkdirSync(OUT_DIR, { recursive: true });
const outFile = OUT_FILE;
writeFileSync(outFile, `${lines.join('\n')}\n`, { mode: 0o600 });
chmodSync(outFile, 0o600);

console.log(`requests: ${requests.GET} GET, ${requests.POST} POST (the sign-in)`);
for (const [c, n] of perCategory) if (n) console.log(`  ${noDigits(c).padEnd(24)} ${n}`);
console.log(`distinct figures: ${rows.length}; guarded: ${guarded}`);
console.log(`written: ${path.relative(REPO, outFile) || outFile} (mode 600)`);
