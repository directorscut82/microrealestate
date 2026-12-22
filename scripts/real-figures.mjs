/**
 * REAL FIGURES — the organisation's distinctive money figures, kept out of a PUBLIC repository.
 *
 * Shared by scripts/scan-pii.mjs (staged files, the commit message), scripts/scan-push.mjs (the
 * pushed trees and messages) and scripts/refresh-real-figures.mjs (which writes the list and
 * counts each figure in the tree with the tokenizer below, so `treeHits` and a finding agree).
 *
 * Real amounts of the landlord's organisation were typed into tests, comments and commit
 * messages twice. Names and tax ids have shapes; an amount does not, so the only way to know
 * that `1234.50` is a real balance is a local list of the real ones. The list never enters the
 * repository, and a finding never prints the figure: only a hash of it.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The current tree's top level, and the `.secrets/` of the MAIN checkout: the parent of the
 * common git directory.
 *
 * Builders commit in linked worktrees, which have no `.secrets/` of their own. Looking under
 * the current tree's top level there meant the denylist and the credentials were silently not
 * applied — the scanners ran their structural classes only. One git call for both: a git
 * process costs tens of milliseconds here, on every commit.
 */
export function treeAndSecrets() {
  const [repo, common] = execFileSync(
    'git',
    ['rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'],
    { encoding: 'utf8' }
  )
    .trim()
    .split('\n');
  return { repo, secrets: path.join(path.dirname(common), '.secrets') };
}

const LIST_FILE = 'real-figures.tsv';
const ALLOW_FILE = 'real-figures.allow';
const STALE_DAYS = 35;

const hashOfCents = (cents) =>
  createHash('sha1').update(cents).digest('hex').slice(0, 6);

/** Integer cents as a canonical string: no leading zeros, `0` for zero. */
const toCents = (whole, fraction = '00') =>
  `${whole}${fraction.padEnd(2, '0')}`.replace(/^0+/, '') || '0';

/**
 * Every amount one number token can be, in cents. A token is a maximal run of digits with
 * inner `.` and `,` (so a figure glued inside a longer run is not read), and an amount is
 * written in one of: 1234 · 1234.5 · 1234.50 · 1234,50 · 1.234 · 1.234,50 · 1,234.50.
 * A token with commas is ALSO read part by part (`[4726.50,17]`: a JSON array without spaces),
 * each part in the single-number forms 1234 · 1234.5 · 1234.50.
 */
export function amountsOfToken(token) {
  const out = [];
  let m;
  if (/^\d+$/.test(token)) out.push(toCents(token));
  if ((m = token.match(/^(\d+)[.,](\d{1,2})$/))) out.push(toCents(m[1], m[2]));
  if (/^\d{1,3}(?:\.\d{3})+$/.test(token) || /^\d{1,3}(?:,\d{3})+$/.test(token))
    out.push(toCents(token.replace(/[.,]/g, '')));
  if ((m = token.match(/^(\d{1,3}(?:\.\d{3})+),(\d{1,2})$/)))
    out.push(toCents(m[1].replace(/\./g, ''), m[2]));
  if ((m = token.match(/^(\d{1,3}(?:,\d{3})+)\.(\d{1,2})$/)))
    out.push(toCents(m[1].replace(/,/g, ''), m[2]));
  if (token.includes(','))
    for (const part of token.split(',')) {
      if (/^\d+$/.test(part)) out.push(toCents(part));
      else if ((m = part.match(/^(\d+)\.(\d{1,2})$/))) out.push(toCents(m[1], m[2]));
    }
  return out;
}

// The hash-like runs scan-pii.mjs blanks before its 9-digit patterns (HEXISH_RUN): a digit run
// inside a SHA, an integrity hash or a base64 blob is not an amount.
const HASH_LIKE_RUN = /[0-9a-fA-F]{24,}|[A-Za-z0-9+/=_-]{40,}/g;
const NUMBER_TOKEN = /\d[\d.,]*\d|\d/g;

/** Every number token of a text, read as amounts: [{ token, cents: [..] }]. */
export function numberTokens(text) {
  if (!/\d/.test(text)) return [];
  const blanked = text.replace(HASH_LIKE_RUN, ' ');
  return (blanked.match(NUMBER_TOKEN) || []).map((token) => ({
    token,
    cents: amountsOfToken(token)
  }));
}

/**
 * The files the scanner reads — scan-pii.mjs's `scan()` skips its ALLOWLIST_PATHS, the
 * lockfiles (GENERATED_FILES) and the documents (DOCUMENT_EXTENSIONS). The push scan and the
 * tree count use the same selection: a figure counted in no file the scanner reads would be
 * "absent from the tree", and refused in every push of the lockfile that holds it.
 */
export function isFigureScannedPath(file) {
  if (file === '.husky/pre-commit') return false;
  if (/(^|\/)(yarn\.lock|package-lock\.json|pnpm-lock\.yaml)$/.test(file)) return false;
  return !/\.(pdf|png|jpe?g|xlsx|eml|msg)$/i.test(file);
}

/**
 * A figure is GUARDED when the tree has never held it (its first appearance is the one to
 * question) or when it has at least five significant digits. A short figure test data
 * already uses carries no information.
 */
export function isGuarded(cents, treeHits) {
  return treeHits === 0 || cents.replace(/0+$/, '').length >= 5;
}

/**
 * Parse the list. Throws with a line NUMBER, never the line: the line holds a real figure.
 * Returns { generated: Date, figures: [{ cents, treeHits }] }.
 */
export function parseFigureList(text) {
  const lines = text.split('\n');
  const header = lines[0].match(/^# generated (\S+) from \S/);
  const generated = header ? new Date(header[1]) : null;
  if (!generated || Number.isNaN(generated.getTime()))
    throw new Error('line 1 is not «# generated <ISO date> from <source>»');
  const figures = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '');
    if (!line.trim()) continue;
    const m = line.match(/^(\d+)\.(\d{2})\t[^\t]*\t[^\t]*\t(\d+)$/);
    if (!m) throw new Error(`line ${i + 1} is not «figure<TAB>category<TAB>places<TAB>treeHits»`);
    figures.push({ cents: toCents(m[1], m[2]), treeHits: Number(m[3]) });
  }
  return { generated, figures };
}

const NONE = { guarded: new Map(), allowed: new Set() };

/**
 * Load the list of `secretsDir` for scanner `who` working in the tree `repo`:
 * { guarded: Map(cents → hash), allowed }.
 *
 * Absent: a warning and no figure matching, because a contributor's clone and CI have no
 * figures to leak — unless PII_REQUIRE_FIGURES=1 (the maintainer's shell) makes it fatal.
 * Unparsable: exit 1, as the denylist does — a half-loaded list reads exactly like a clean one.
 */
export function loadRealFigures(secretsDir, who, repo) {
  const file = path.join(secretsDir, LIST_FILE);
  if (!existsSync(file)) {
    if (process.env.PII_REQUIRE_FIGURES === '1') {
      process.stderr.write(
        `\n  ! ${who}: no local figure list at .secrets/${LIST_FILE}, and PII_REQUIRE_FIGURES=1.\n` +
          `    Refusing to run without it.\n\n`
      );
      process.exit(1);
    }
    process.stderr.write(`\n  ! ${who}: no local figure list: figure matching is OFF\n\n`);
    return NONE;
  }
  let list;
  try {
    list = parseFigureList(readFileSync(file, 'utf8'));
  } catch (err) {
    process.stderr.write(
      `\n  ! ${who}: .secrets/${LIST_FILE} is unreadable: ${err.message}\n` +
        `    Refusing to run with a half-loaded figure list.\n\n`
    );
    process.exit(1);
  }
  const days = Math.floor((Date.now() - list.generated.getTime()) / 86400000);
  if (days > STALE_DAYS) {
    process.stderr.write(
      `\n  ! ${who}: the figure list is ${days} days old: it does not know the newer figures.\n` +
        `    Refresh it: node scripts/refresh-real-figures.mjs\n\n`
    );
  }
  const guarded = new Map();
  for (const { cents, treeHits } of list.figures) {
    if (cents !== '0' && isGuarded(cents, treeHits)) guarded.set(cents, hashOfCents(cents));
  }
  // `<hash><TAB><path>`: a deliberate coincidence the lead accepted, for that path only, the
  // path compared exactly. Kept local on purpose: an inline marker would be committed, and the
  // commit is what is guarded — so an allow file git tracks is not obeyed at all.
  const allowed = new Set();
  const allowFile = path.join(secretsDir, ALLOW_FILE);
  if (existsSync(allowFile)) {
    const rel = `.secrets/${ALLOW_FILE}`;
    if (isTracked(repo, rel) || isTracked(path.dirname(secretsDir), rel)) {
      process.stderr.write(
        `\n  ! ${who}: ${rel} is tracked by git: the local lists are never committed. Not obeyed.\n\n`
      );
      return { guarded, allowed };
    }
    for (const line of readFileSync(allowFile, 'utf8').split('\n')) {
      const m = line.replace(/\r$/, '').match(/^([0-9a-f]{6})\t(.+)$/);
      if (m) allowed.add(`${m[1]}\t${m[2]}`);
    }
  }
  return { guarded, allowed };
}

function isTracked(repo, rel) {
  try {
    return (
      execFileSync('git', ['ls-files', '--', rel], {
        cwd: repo,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore']
      }).trim() !== ''
    );
  } catch {
    return false;
  }
}

/**
 * The guarded figures one text holds: [{ hash, token }], one per hash. Those the allow file
 * accepts for `file` are left out; with no `file` (a path read as text), nothing is allowed.
 */
export function figureHits(text, figures, file) {
  if (!figures.guarded.size) return [];
  const hits = new Map();
  for (const { token, cents } of numberTokens(text)) {
    for (const c of cents) {
      const hash = figures.guarded.get(c);
      if (
        hash &&
        !hits.has(hash) &&
        !(file !== undefined && figures.allowed.has(`${hash}\t${file}`))
      )
        hits.set(hash, { hash, token });
    }
  }
  return [...hits.values()];
}

/** The guarded figures a PATH holds (its `/` read as separators, so no segment hides one). */
export function pathFigureHits(file, figures) {
  if (!figures.guarded.size) return [];
  return figureHits(file.replace(/\//g, ' '), figures);
}

/** A path that holds a guarded figure is printed with every digit as `#`. */
export const maskedPath = (file) => file.replace(/\d/g, '#');

/** The local lists live in `.secrets/`, which is never committed. */
export const isLocalListPath = (file) => file.startsWith('.secrets/');
export const LOCAL_LIST_TEXT = 'the local lists are never committed';

/** What a finding says. Never the figure, nor a mask of it: 3 of 6 digits are half a figure. */
export function figureFindingText(hit) {
  return `a number here equals a figure of the real organisation (#${hit.hash}). If you invented it, use another number.`;
}

export function figurePathText(hit) {
  return `the file's name holds a number equal to a figure of the real organisation (#${hit.hash}). Rename the file.`;
}

/** The line the lead adds to the allow file to accept the coincidence. */
export function figureAllowLine(hit, file) {
  return `${hit.hash}\t${file}`;
}
