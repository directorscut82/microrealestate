// The guards of a PUBLIC repository: scripts/scan-pii.mjs (pre-commit, and the commit message),
// scripts/scan-push.mjs (pre-push) and the hooks that call them.
//
// Run: node --test scripts/__tests__/
//
// Every list, token, credential and figure below is INVENTED, and every value a scanner could
// take for real personal data (tax ids, IBANs, phones, credential assignments) is assembled at
// run time, so this file holds none of them as a literal. Each test works in its own temporary
// repository under the system's temporary directory, removed at the end.
import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCAN_PII = path.join(ROOT, 'scripts/scan-pii.mjs');
const SCAN_PUSH = path.join(ROOT, 'scripts/scan-push.mjs');

const TMP = mkdtempSync(path.join(os.tmpdir(), 'scan-guards-'));
after(() => rmSync(TMP, { recursive: true, force: true }));
const EMPTY_GIT_CONFIG = path.join(TMP, 'empty.gitconfig');
writeFileSync(EMPTY_GIT_CONFIG, '');

function cleanEnv(extra = {}) {
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: EMPTY_GIT_CONFIG,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid'
  };
  for (const k of [
    'PII_SCAN_SKIP',
    'PII_REQUIRE_FIGURES',
    'GIT_DIR',
    'GIT_INDEX_FILE',
    'GIT_WORK_TREE',
    'GIT_COMMON_DIR'
  ])
    delete env[k];
  return { ...env, ...extra };
}

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, env: cleanEnv(), encoding: 'utf8' }).trim();
}

let repoCount = 0;
/** A fresh repository with one empty commit on `main`. */
function newRepo(name = 'repo') {
  const dir = path.join(TMP, `${name}-${++repoCount}`);
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'start');
  return dir;
}

function run(script, cwd, args = [], { env = {}, input } = {}) {
  const r = spawnSync(process.execPath, [script, ...args], {
    cwd,
    env: cleanEnv(env),
    encoding: 'utf8',
    input: input ?? ''
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

/** Write a file in the work tree and stage it alone (the index is reset first). */
function stage(repo, file, text) {
  git(repo, 'reset', '-q');
  const abs = path.join(repo, file);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
  git(repo, 'add', '--', file);
}

// ── invented local lists ───────────────────────────────────────────────────────────────────
const INVENTED_NAME = 'ΖΗΤΑΨΕΥΔΩΝΥΜΟΣ';
const INVENTED_CREDENTIAL_VALUE = 'Qv7Lw2Rx9Tz4Km';

function writeDenylist(repo) {
  mkdirSync(path.join(repo, '.secrets'), { recursive: true });
  writeFileSync(
    path.join(repo, '.secrets/pii-denylist.json'),
    JSON.stringify({ tokens: [INVENTED_NAME], digitRuns: [], patterns: [] })
  );
}
function writeCredentials(repo) {
  mkdirSync(path.join(repo, '.secrets'), { recursive: true });
  writeFileSync(
    path.join(repo, '.secrets/service.env'),
    `SERVICE_API${'_TOKEN'}=${INVENTED_CREDENTIAL_VALUE}\n`
  );
}

// Five invented figures (census §3 rule): guarded = treeHits 0 OR >= 5 significant digits.
const FIGURES = {
  fiveDigitsInTree: { figure: '7314.20', treeHits: 3 }, // 73142: guarded by its digits
  shortAbsent: { figure: '4826.00', treeHits: 0 }, // 4826: guarded because the tree never held it
  shortInTree: { figure: '3517.00', treeHits: 4 }, // 3517: NOT guarded
  withCents: { figure: '86.17', treeHits: 0 }, // 8617: guarded (absent)
  whole: { figure: '61842.00', treeHits: 1 } // 61842: guarded by its digits
};
const cents = (figure) => figure.replace('.', '').replace(/^0+/, '');
const hashOf = (figure) =>
  createHash('sha1').update(cents(figure)).digest('hex').slice(0, 6);

function figureList({ daysOld = 0, figures = Object.values(FIGURES) } = {}) {
  const date = new Date(Date.now() - daysOld * 86400000).toISOString();
  return [
    `# generated ${date} from an invented test list`,
    ...figures.map((f) => `${f.figure}\ttest-category\t1\t${f.treeHits}`)
  ].join('\n');
}
function writeFigures(repo, opts) {
  mkdirSync(path.join(repo, '.secrets'), { recursive: true });
  writeFileSync(path.join(repo, '.secrets/real-figures.tsv'), `${figureList(opts)}\n`);
}

/** The output holds a figure in no form: its significant digits never appear among the digits. */
function assertFigureNotShown(out, figure) {
  const digits = out.replaceAll(hashOf(figure), '').replace(/[^0-9]/g, '');
  const significant = cents(figure).replace(/0+$/, '');
  assert.ok(!digits.includes(significant), `the output shows ${figure}:\n${out}`);
}

// ── synthetic structural values, assembled so this file holds none of them ────────────────
function afmWithCheckDigit(first8) {
  let sum = 0;
  for (let i = 0; i < 8; i++) sum += Number(first8[i]) * 2 ** (8 - i);
  return first8 + String((sum % 11) % 10);
}
const STRUCTURAL = {
  afm: afmWithCheckDigit('1357' + '2468'),
  iban: ['GR', '16', '0110123', '4567', '8901', '2345', '6789'].join(''),
  mobile: ['69', '4173', '5286'].join(''),
  rf: ['RF', '47', '3141', '5926', '535'].join(''),
  provision: ['2468', '13579', '-', '512'].join(''),
  credential: ['pass', 'word: ', "'", 'Xk9#mPq2', 'Lw7vRt', "'"].join('')
};

// ───────────────────────────────────────────────────────────────────────────────────────────
describe('A — the local lists are those of the main checkout, also in a linked worktree', () => {
  const main = newRepo('wt-main');
  writeDenylist(main);
  writeCredentials(main);
  const wt = path.join(TMP, `wt-linked-${repoCount}`);
  git(main, 'worktree', 'add', '-q', wt, '-b', 'side');

  it('a denylist token staged in the worktree is refused', () => {
    stage(wt, 'note.txt', `written by ${INVENTED_NAME}\n`);
    const r = run(SCAN_PII, wt);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /real-identity-token/);
    assert.doesNotMatch(r.out, /no local denylist/);
  });

  it('a credential of the main checkout staged in the worktree is refused', () => {
    stage(wt, 'note.txt', `value ${INVENTED_CREDENTIAL_VALUE}\n`);
    const r = run(SCAN_PII, wt);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /real-credential/);
  });

  it('in the main checkout: as today', () => {
    stage(main, 'note.txt', `written by ${INVENTED_NAME}\n`);
    assert.equal(run(SCAN_PII, main).code, 1);
    stage(main, 'note.txt', `value ${INVENTED_CREDENTIAL_VALUE}\n`);
    assert.equal(run(SCAN_PII, main).code, 1);
    stage(main, 'note.txt', 'nothing to see\n');
    assert.equal(run(SCAN_PII, main).code, 0);
  });

  it('scan-push in the worktree reads the credentials of the main checkout', () => {
    stage(wt, 'pushed.txt', `value ${INVENTED_CREDENTIAL_VALUE}\n`);
    git(wt, 'commit', '-q', '-m', 'a commit');
    const sha = git(wt, 'rev-parse', 'HEAD');
    const r = run(SCAN_PUSH, wt, [], {
      input: `refs/heads/side ${sha} refs/heads/side ${'0'.repeat(40)}\n`
    });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /PUSH BLOCKED/);
  });
});

describe('B/C — the real figures in staged files', () => {
  const repo = newRepo('fig');
  writeFigures(repo);

  const refusedForms = [
    ['1234', `total ${'61842'}`, FIGURES.whole],
    ['1234 (short, absent from the tree)', `total ${'4826'}`, FIGURES.shortAbsent],
    ['1234.5', `total ${'7314.2'}`, FIGURES.fiveDigitsInTree],
    ['1234.50', `total ${'7314.20'}`, FIGURES.fiveDigitsInTree],
    ['1234,50', `total ${'7314,20'}`, FIGURES.fiveDigitsInTree],
    ['1.234', `total ${'61.842'}`, FIGURES.whole],
    ['1.234,50', `total ${'7.314,20'}`, FIGURES.fiveDigitsInTree],
    ['1,234.50', `total ${'7,314.20'}`, FIGURES.fiveDigitsInTree],
    ['cents', `total ${'86.17'}`, FIGURES.withCents],
    ['a trailing full stop', `the total was ${'61842'}.`, FIGURES.whole],
    ['a trailing comma', `the totals ${'7314,20'}, and more`, FIGURES.fiveDigitsInTree]
  ];
  for (const [form, text, f] of refusedForms) {
    it(`refuses a guarded figure written ${form}`, () => {
      stage(repo, 'amounts.txt', `${text}\n`);
      const r = run(SCAN_PII, repo);
      assert.equal(r.code, 1, r.out);
      assert.ok(
        r.out.includes(
          `amounts.txt:1 — [real-figure] a number here equals a figure of the real organisation (#${hashOf(f.figure)}). If you invented it, use another number.`
        ),
        r.out
      );
      assertFigureNotShown(r.out, f.figure);
    });
  }

  it('lets an unguarded short figure through (test data already uses it)', () => {
    stage(repo, 'amounts.txt', `total ${'3517'} and ${'3517.00'}\n`);
    const r = run(SCAN_PII, repo);
    assert.equal(r.code, 0, r.out);
  });

  it('lets a figure glued inside a longer number through', () => {
    stage(repo, 'amounts.txt', `ref ${'961842'} id ${'7314.205'} ${'48260'}\n`);
    const r = run(SCAN_PII, repo);
    assert.equal(r.code, 0, r.out);
  });

  it('names the line, and checks every scanned line (also --all)', () => {
    stage(repo, 'amounts.txt', `a\nb\nc ${'61842'}\n`);
    const r = run(SCAN_PII, repo);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /amounts\.txt:3 — \[real-figure\]/);
    git(repo, 'commit', '-q', '-m', 'x');
    const all = run(SCAN_PII, repo, ['--all']);
    assert.equal(all.code, 1, all.out);
    assert.match(all.out, /amounts\.txt:3 — \[real-figure\]/);
    git(repo, 'rm', '-q', 'amounts.txt');
    git(repo, 'commit', '-q', '-m', 'y');
  });

  it('skips the lockfiles, as every other class does', () => {
    stage(repo, 'yarn.lock', `"x@1": version "${'61842'}"\n`);
    assert.equal(run(SCAN_PII, repo).code, 0);
    git(repo, 'reset', '-q');
  });
});

describe('B5 — the allow file', () => {
  const repo = newRepo('allow');
  writeFigures(repo);
  writeFileSync(
    path.join(repo, '.secrets/real-figures.allow'),
    `${hashOf(FIGURES.whole.figure)}\tdocs/allowed.md\n`
  );

  it('lets exactly that hash in exactly that path through', () => {
    stage(repo, 'docs/allowed.md', `total ${'61842'}\n`);
    assert.equal(run(SCAN_PII, repo).code, 0);
  });

  it('refuses the same hash in another path, and prints the line to add', () => {
    stage(repo, 'docs/other.md', `total ${'61842'}\n`);
    const r = run(SCAN_PII, repo);
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.includes(`${hashOf(FIGURES.whole.figure)}\tdocs/other.md`), r.out);
  });

  it('refuses another hash in the allowed path', () => {
    stage(repo, 'docs/allowed.md', `total ${'7314.20'}\n`);
    assert.equal(run(SCAN_PII, repo).code, 1);
  });
});

describe('B6 — the list absent, broken or old', () => {
  it('absent: a warning and exit 0; with PII_REQUIRE_FIGURES=1: exit 1', () => {
    const repo = newRepo('absent');
    stage(repo, 'amounts.txt', `total ${'61842'}\n`);
    const r = run(SCAN_PII, repo);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /no local figure list: figure matching is OFF/);
    const required = run(SCAN_PII, repo, [], { env: { PII_REQUIRE_FIGURES: '1' } });
    assert.equal(required.code, 1, required.out);
  });

  it('a list that cannot be parsed: exit 1, and the bad line is not printed', () => {
    const repo = newRepo('broken');
    mkdirSync(path.join(repo, '.secrets'));
    writeFileSync(
      path.join(repo, '.secrets/real-figures.tsv'),
      `${figureList()}\n${'5293.71'} with no tabs\n`
    );
    stage(repo, 'clean.txt', 'nothing\n');
    const r = run(SCAN_PII, repo);
    assert.equal(r.code, 1, r.out);
    assertFigureNotShown(r.out, '5293.71');
    writeFileSync(path.join(repo, '.secrets/real-figures.tsv'), `no header\n`);
    assert.equal(run(SCAN_PII, repo).code, 1);
  });

  it('a header 40 days old: a warning naming the refresh script, exit by findings', () => {
    const repo = newRepo('old');
    writeFigures(repo, { daysOld: 40 });
    stage(repo, 'clean.txt', 'nothing\n');
    const clean = run(SCAN_PII, repo);
    assert.equal(clean.code, 0, clean.out);
    assert.match(clean.out, /refresh-real-figures\.mjs/);
    stage(repo, 'amounts.txt', `total ${'61842'}\n`);
    const found = run(SCAN_PII, repo);
    assert.equal(found.code, 1, found.out);
    assert.match(found.out, /refresh-real-figures\.mjs/);
  });

  it('a fresh list: no age warning', () => {
    const repo = newRepo('fresh');
    writeFigures(repo);
    stage(repo, 'clean.txt', 'nothing\n');
    const r = run(SCAN_PII, repo);
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /refresh-real-figures/);
  });
});

describe('C2 — --message: the commit message with every class', () => {
  const repo = newRepo('msg');
  writeFigures(repo);
  writeDenylist(repo);
  writeCredentials(repo);
  const message = (text) => {
    const file = path.join(TMP, `message-${repoCount}-${Math.random()}.txt`);
    writeFileSync(file, text);
    return file;
  };

  it('refuses a guarded figure, and names the line', () => {
    const r = run(SCAN_PII, repo, ['--message', message(`fix: x\n\nthe total is ${'61842'}\n`)]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /:3 — \[real-figure\]/);
    assertFigureNotShown(r.out, FIGURES.whole.figure);
  });
  it('refuses a denylist token', () => {
    const r = run(SCAN_PII, repo, ['--message', message(`fix: for ${INVENTED_NAME}\n`)]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /real-identity-token/);
  });
  it('refuses a credential', () => {
    const r = run(SCAN_PII, repo, [
      '--message',
      message(`fix: the value ${INVENTED_CREDENTIAL_VALUE}\n`)
    ]);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /real-credential/);
  });
  it('refuses a structural class (a tax id)', () => {
    const r = run(SCAN_PII, repo, ['--message', message(`fix: ΑΦΜ ${STRUCTURAL.afm}\n`)]);
    assert.equal(r.code, 1, r.out);
  });
  it('lets a clean message through, also with staged content that would be refused', () => {
    stage(repo, 'amounts.txt', `total ${'61842'}\n`);
    const r = run(SCAN_PII, repo, ['--message', message('fix: a clean message\n\nWith 30 and 100.\n')]);
    assert.equal(r.code, 0, r.out);
    git(repo, 'reset', '-q');
  });
  it('ignores the diff below the scissors line of `git commit -v`', () => {
    const r = run(SCAN_PII, repo, [
      '--message',
      message(
        `fix: clean\n# ------------------------ >8 ------------------------\n# Do not modify or remove the line above.\ndiff --git a/x b/x\n-total ${'61842'}\n`
      )
    ]);
    assert.equal(r.code, 0, r.out);
  });
});

describe('D — the commit-msg hook', () => {
  it('is executable in the index (100755)', () => {
    const entry = execFileSync('git', ['ls-files', '-s', '.husky/commit-msg'], {
      cwd: ROOT,
      encoding: 'utf8'
    });
    assert.match(entry, /^100755 /);
  });

  function hookRepo({ credentials = false, denylist = false } = {}) {
    const repo = newRepo('hook');
    writeFigures(repo);
    if (credentials) writeCredentials(repo);
    if (denylist) writeDenylist(repo);
    const hooks = path.join(TMP, `hooks-${repoCount}`);
    cpSync(path.join(ROOT, '.husky'), hooks, { recursive: true });
    mkdirSync(path.join(repo, 'scripts'));
    for (const f of ['scan-pii.mjs', 'real-figures.mjs']) {
      if (existsSync(path.join(ROOT, 'scripts', f)))
        cpSync(path.join(ROOT, 'scripts', f), path.join(repo, 'scripts', f));
    }
    // The real lint step needs the monorepo; it is not what is under test here.
    writeFileSync(path.join(repo, 'scripts/lint-changed.mjs'), 'process.exit(0);\n');
    git(repo, 'config', 'core.hooksPath', hooks);
    return repo;
  }
  const commit = (repo, msg, env = {}) =>
    spawnSync('git', ['commit', '-q', '--allow-empty', '-m', msg], {
      cwd: repo,
      env: cleanEnv(env),
      encoding: 'utf8'
    });

  it('refuses a commit whose message holds a guarded figure, and creates no commit', () => {
    const repo = hookRepo();
    const before = git(repo, 'rev-parse', 'HEAD');
    const r = commit(repo, `fix: the total is ${'61842'}`);
    assert.notEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), before);
  });

  it('lets a clean message through (the control)', () => {
    const repo = hookRepo();
    const before = git(repo, 'rev-parse', 'HEAD');
    const r = commit(repo, 'fix: a clean message');
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.notEqual(git(repo, 'rev-parse', 'HEAD'), before);
  });

  it('PII_SCAN_SKIP=1 still bypasses it, as the other two hooks', () => {
    const repo = hookRepo();
    const r = commit(repo, `fix: the total is ${'61842'}`, { PII_SCAN_SKIP: '1' });
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  });

  // R1: the message is cut only at git's own scissors line, as git itself cuts it.
  const SCISSORS = '------------------------ >8 ------------------------';
  it('a one-character fake scissors line in `-m` hides nothing under it', () => {
    const repo = hookRepo({ credentials: true });
    const before = git(repo, 'rev-parse', 'HEAD');
    const r = commit(repo, `fix: x\n\n; ${SCISSORS}\nvalue ${INVENTED_CREDENTIAL_VALUE}`);
    assert.notEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), before);
  });

  it('S1: git\'s exact scissors line in `-m` with no diff after it hides nothing either', () => {
    const repo = hookRepo({ denylist: true });
    const before = git(repo, 'rev-parse', 'HEAD');
    const r = commit(repo, `fix: x\n\n# ${SCISSORS}\nwritten by ${INVENTED_NAME}`);
    assert.notEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), before);
  });

  /** A repository whose last commit holds a guarded figure, now removed in the work tree. */
  function removingAFigure() {
    const repo = hookRepo();
    writeFileSync(path.join(repo, 'amounts.md'), `total ${'61842'}\n`);
    git(repo, 'add', 'amounts.md');
    // the fixture's own commit: hooks off, it is the state being cleaned
    git(repo, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'fixture');
    writeFileSync(path.join(repo, 'amounts.md'), 'total 100\n');
    git(repo, 'add', 'amounts.md');
    return repo;
  }
  const verboseCommit = (repo, msg, config = []) =>
    spawnSync('git', [...config, 'commit', '-q', '-v', '-e', '-m', msg], {
      cwd: repo,
      env: cleanEnv({ GIT_EDITOR: 'true' }),
      encoding: 'utf8'
    });

  it('`git commit -v`: a figure only in the appended diff passes (default comment character)', () => {
    const repo = removingAFigure();
    const r = verboseCommit(repo, 'fix: the amount is gone');
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  });

  it('`git commit -v` with core.commentString=//: a figure only in the diff passes', () => {
    const repo = removingAFigure();
    const r = verboseCommit(repo, 'fix: the amount is gone', ['-c', 'core.commentString=//']);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  });

  it('`git commit -v`: a figure above the scissors line is refused', () => {
    const repo = removingAFigure();
    const before = git(repo, 'rev-parse', 'HEAD');
    const r = verboseCommit(repo, `fix: the total was ${'61842'}`);
    assert.notEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.equal(git(repo, 'rev-parse', 'HEAD'), before);
  });
});

describe('E — scan-push: figures in the pushed trees and messages, with no credential', () => {
  function pushRepo({ credentials = false, figures = true } = {}) {
    const remote = path.join(TMP, `remote-${++repoCount}.git`);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', remote], { env: cleanEnv() });
    const repo = newRepo('push');
    if (figures) writeFigures(repo);
    if (credentials) writeCredentials(repo);
    git(repo, 'remote', 'add', 'origin', remote);
    git(repo, 'push', '-q', 'origin', 'main');
    return repo;
  }
  const pushOf = (repo) => {
    const sha = git(repo, 'rev-parse', 'HEAD');
    const remoteSha = git(repo, 'rev-parse', 'origin/main');
    return run(SCAN_PUSH, repo, [], {
      input: `refs/heads/main ${sha} refs/heads/main ${remoteSha}\n`
    });
  };
  /** A real `git push` through a copy of the tree's pre-push hook; the remote must not move. */
  const realPush = (repo) => {
    const hooks = path.join(TMP, `push-hooks-${++repoCount}`);
    cpSync(path.join(ROOT, '.husky'), hooks, { recursive: true });
    mkdirSync(path.join(repo, 'scripts'), { recursive: true });
    for (const f of ['scan-push.mjs', 'real-figures.mjs'])
      cpSync(path.join(ROOT, 'scripts', f), path.join(repo, 'scripts', f));
    const before = git(repo, 'ls-remote', 'origin', 'refs/heads/main');
    const r = spawnSync('git', ['-c', `core.hooksPath=${hooks}`, 'push', 'origin', 'main'], {
      cwd: repo,
      env: cleanEnv(),
      encoding: 'utf8'
    });
    const after = git(repo, 'ls-remote', 'origin', 'refs/heads/main');
    return { code: r.status, out: `${r.stdout}${r.stderr}`, moved: before !== after };
  };

  it('refuses a commit whose tree holds a guarded figure', () => {
    const repo = pushRepo();
    stage(repo, 'docs/amounts.md', `total ${'7314.20'}\n`);
    git(repo, 'commit', '-q', '-m', 'docs');
    const r = pushOf(repo);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, new RegExp(`#${hashOf(FIGURES.fiveDigitsInTree.figure)}`));
    assert.match(r.out, /docs\/amounts\.md/);
    assertFigureNotShown(r.out, FIGURES.fiveDigitsInTree.figure);
  });

  it('refuses a commit whose MESSAGE holds a guarded figure', () => {
    const repo = pushRepo();
    git(repo, 'commit', '-q', '--allow-empty', '-m', `fix: the total is ${'61842'}`);
    const r = pushOf(repo);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, new RegExp(`#${hashOf(FIGURES.whole.figure)}`));
    assert.match(r.out, /commit message/);
    assertFigureNotShown(r.out, FIGURES.whole.figure);
  });

  it('a figure the allow file names for that path passes', () => {
    const repo = pushRepo();
    writeFileSync(
      path.join(repo, '.secrets/real-figures.allow'),
      `${hashOf(FIGURES.fiveDigitsInTree.figure)}\tdocs/amounts.md\n`
    );
    stage(repo, 'docs/amounts.md', `total ${'7314.20'}\n`);
    git(repo, 'commit', '-q', '-m', 'docs');
    assert.equal(pushOf(repo).code, 0);
  });

  it('a clean push passes', () => {
    const repo = pushRepo();
    stage(repo, 'docs/clean.md', 'total 100 and 30.50\n');
    git(repo, 'commit', '-q', '-m', 'docs: 100 and 50');
    const r = pushOf(repo);
    assert.equal(r.code, 0, r.out);
  });

  it('a new branch is scanned too', () => {
    const repo = pushRepo();
    git(repo, 'checkout', '-q', '-b', 'topic');
    git(repo, 'commit', '-q', '--allow-empty', '-m', `fix: ${'4826'} owed`);
    const sha = git(repo, 'rev-parse', 'HEAD');
    const r = run(SCAN_PUSH, repo, [], {
      input: `refs/heads/topic ${sha} refs/heads/topic ${'0'.repeat(40)}\n`
    });
    assert.equal(r.code, 1, r.out);
  });

  it('R2: a credential in a pushed MESSAGE is refused, and shown only masked', () => {
    const repo = pushRepo({ credentials: true });
    // as with --no-verify: this repository has no hooks, nothing checked the message
    git(repo, 'commit', '-q', '--allow-empty', '-m', `fix: the value ${INVENTED_CREDENTIAL_VALUE}`);
    const r = realPush(repo);
    assert.notEqual(r.code, 0, r.out);
    assert.equal(r.moved, false, 'the remote moved');
    assert.ok(r.out.includes('commit message'), r.out);
    assert.ok(r.out.includes(`${INVENTED_CREDENTIAL_VALUE.slice(0, 2)}***${INVENTED_CREDENTIAL_VALUE.slice(-1)}`), r.out);
    assert.ok(!r.out.includes(INVENTED_CREDENTIAL_VALUE), r.out);
  });

  it('R3: a figure in a compact JSON list is refused at push', () => {
    const repo = pushRepo();
    stage(repo, 'data/list.json', `[${'7314.20'},17]\n`);
    git(repo, 'commit', '-q', '-m', 'data');
    const r = realPush(repo);
    assert.notEqual(r.code, 0, r.out);
    assert.equal(r.moved, false);
  });

  it('R4: a file NAMED with a guarded figure is refused at push, its path masked', () => {
    const repo = pushRepo({ credentials: true });
    stage(repo, `docs/report-${'61842'}.md`, `total ${'7314.20'} and ${INVENTED_CREDENTIAL_VALUE}\n`);
    git(repo, 'commit', '-q', '-m', 'docs');
    const r = realPush(repo);
    assert.notEqual(r.code, 0, r.out);
    assert.equal(r.moved, false);
    assert.ok(!r.out.includes(`report-${'61842'}`), r.out);
    assertFigureNotShown(r.out, FIGURES.whole.figure);
    assert.ok(r.out.includes('docs/report-#####.md'), r.out);
    assert.doesNotMatch(r.out, /real-figures\.allow/);
  });

  it('R4: a file named with an unguarded number is untouched at push', () => {
    const repo = pushRepo();
    stage(repo, `docs/report-${'3517'}.md`, 'clean\n');
    git(repo, 'commit', '-q', '-m', 'docs');
    const r = realPush(repo);
    assert.equal(r.code, 0, r.out);
    assert.equal(r.moved, true);
  });

  it('R6: a pushed tree holding a path under .secrets/ is refused', () => {
    const repo = pushRepo();
    git(repo, 'add', '-f', '.secrets/real-figures.tsv');
    git(repo, 'commit', '-q', '-m', 'oops');
    const r = realPush(repo);
    assert.notEqual(r.code, 0, r.out);
    assert.equal(r.moved, false);
    assert.match(r.out, /the local lists are never committed/);
    assert.ok(r.out.includes('.secrets/real-figures.tsv'), r.out);
  });

  it('S2: a .secrets/ path is refused at push from a clone with no local lists at all', () => {
    const repo = pushRepo({ figures: false });
    mkdirSync(path.join(repo, '.secrets'), { recursive: true });
    writeFileSync(path.join(repo, '.secrets/x'), 'nothing\n');
    git(repo, 'add', '-f', '.secrets/x');
    git(repo, 'commit', '-q', '-m', 'oops');
    rmSync(path.join(repo, '.secrets'), { recursive: true });
    const r = realPush(repo);
    assert.notEqual(r.code, 0, r.out);
    assert.equal(r.moved, false);
    assert.match(r.out, /the local lists are never committed/);
  });

  it('S2: a pushed .secrets/ file named with a guarded figure shows no digit of it', () => {
    const repo = pushRepo();
    writeFileSync(path.join(repo, `.secrets/report-${'61842'}.txt`), 'nothing\n');
    git(repo, 'add', '-f', `.secrets/report-${'61842'}.txt`);
    git(repo, 'commit', '-q', '-m', 'oops');
    const r = realPush(repo);
    assert.notEqual(r.code, 0, r.out);
    assert.ok(r.out.includes('.secrets/report-#####.txt'), r.out);
    assertFigureNotShown(r.out, FIGURES.whole.figure);
  });

  it('R7: a push refused only for figures does not speak of a credential', () => {
    const repo = pushRepo();
    stage(repo, 'docs/amounts.md', `total ${'7314.20'}\n`);
    git(repo, 'commit', '-q', '-m', 'docs');
    const r = realPush(repo);
    assert.notEqual(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /live credential/i);
    assert.doesNotMatch(r.out, /rotat/i);
  });
});

describe('R3/R4/R6 — staged: compact lists, file names, the allow file, the local lists', () => {
  const repo = newRepo('amend');
  writeFigures(repo);

  for (const text of [
    `[${'7314.20'},17]`,
    `[17,${'7314.20'}]`,
    `[1,2,${'7314.2'}]`,
    `{"a":${'7314.20'},"b":1}`
  ]) {
    it(`R3: refuses ${text.replace(/\d/g, 'n')} (a compact list)`, () => {
      stage(repo, 'data.json', `${text}\n`);
      const r = run(SCAN_PII, repo);
      assert.equal(r.code, 1, r.out);
      assertFigureNotShown(r.out, FIGURES.fiveDigitsInTree.figure);
    });
  }

  it('R3: a grouped amount is still one amount', () => {
    stage(repo, 'data.txt', `${'7,314.20'} and ${'7.314,20'}\n`);
    assert.equal(run(SCAN_PII, repo).code, 1);
    stage(repo, 'data.txt', `${'3,517.00'} and ${'3.517,00'}\n`);
    assert.equal(run(SCAN_PII, repo).code, 0);
  });

  it('R4: a file NAMED with a guarded figure is refused, and no line shows its path or the figure', () => {
    stage(repo, `docs/report-${'61842'}.md`, 'clean\n');
    const r = run(SCAN_PII, repo);
    assert.equal(r.code, 1, r.out);
    assert.ok(
      r.out.includes(
          `docs/report-#####.md — [real-figure] the file's name holds a number equal to a figure of the real organisation (#${hashOf(FIGURES.whole.figure)}). Rename the file.`
      ),
      r.out
    );
    assert.ok(!r.out.includes(`report-${'61842'}`), r.out);
    assertFigureNotShown(r.out, FIGURES.whole.figure);
  });

  it('R4: with a body finding too: the path masked on every line, and no allow hint', () => {
    stage(repo, `docs/report-${'61842'}.md`, `total ${'7314.20'}\n`);
    const r = run(SCAN_PII, repo);
    assert.equal(r.code, 1, r.out);
    assert.ok(!r.out.includes(`report-${'61842'}`), r.out);
    assert.ok(r.out.includes('docs/report-#####.md:1 — [real-figure]'), r.out);
    assert.doesNotMatch(r.out, /real-figures\.allow/);
    assertFigureNotShown(r.out, FIGURES.whole.figure);
    assertFigureNotShown(r.out, FIGURES.fiveDigitsInTree.figure);
  });

  it('R4: --all reads the tracked paths too', () => {
    stage(repo, `docs/report-${'61842'}.md`, 'clean\n');
    git(repo, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'fixture');
    const r = run(SCAN_PII, repo, ['--all']);
    assert.equal(r.code, 1, r.out);
    assert.ok(!r.out.includes(`report-${'61842'}`), r.out);
    git(repo, 'rm', '-q', `docs/report-${'61842'}.md`);
    git(repo, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'fixture gone');
  });

  it('R4: a file named with an unguarded number is untouched', () => {
    stage(repo, `docs/report-${'3517'}.md`, 'clean\n');
    assert.equal(run(SCAN_PII, repo).code, 0);
    git(repo, 'reset', '-q');
  });

  it('R4: a missing --message file does not echo its path', () => {
    const r = run(SCAN_PII, repo, ['--message', path.join(TMP, `none-${'61842'}`, 'msg')]);
    assert.equal(r.code, 1, r.out);
    assertFigureNotShown(r.out, FIGURES.whole.figure);
  });

  it('R6: an allow line with a trailing space does not allow the path without it', () => {
    const allowRepo = newRepo('allow-exact');
    writeFigures(allowRepo);
    writeFileSync(
      path.join(allowRepo, '.secrets/real-figures.allow'),
      `${hashOf(FIGURES.whole.figure)}\tnote.txt \n`
    );
    stage(allowRepo, 'note.txt', `total ${'61842'}\n`);
    assert.equal(run(SCAN_PII, allowRepo).code, 1);
  });

  it('R6: a tracked allow file is not obeyed', () => {
    const allowRepo = newRepo('allow-tracked');
    writeFigures(allowRepo);
    writeFileSync(
      path.join(allowRepo, '.secrets/real-figures.allow'),
      `${hashOf(FIGURES.whole.figure)}\tnote.txt\n`
    );
    git(allowRepo, 'add', '-f', '.secrets/real-figures.allow');
    git(allowRepo, '-c', 'core.hooksPath=/dev/null', 'commit', '-q', '-m', 'fixture');
    stage(allowRepo, 'note.txt', `total ${'61842'}\n`);
    const r = run(SCAN_PII, allowRepo);
    assert.equal(r.code, 1, r.out);
  });

  it('S2: a staged .secrets/yarn.lock is refused (before the lockfile exemption)', () => {
    const r0 = newRepo('secrets-lock');
    mkdirSync(path.join(r0, '.secrets'));
    writeFileSync(path.join(r0, '.secrets/yarn.lock'), 'nothing\n');
    git(r0, 'add', '-f', '.secrets/yarn.lock');
    const r = run(SCAN_PII, r0);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /\[local-list\]/);
  });

  it('S2: a staged .secrets/ file named with a guarded figure shows no digit of it', () => {
    const r0 = newRepo('secrets-fig');
    writeFigures(r0);
    writeFileSync(path.join(r0, `.secrets/report-${'61842'}.txt`), 'nothing\n');
    git(r0, 'add', '-f', `.secrets/report-${'61842'}.txt`);
    const r = run(SCAN_PII, r0);
    assert.equal(r.code, 1, r.out);
    assert.ok(r.out.includes('.secrets/report-#####.txt — [local-list]'), r.out);
    assertFigureNotShown(r.out, FIGURES.whole.figure);
  });

  it('R6: a staged path under .secrets/ is a finding of its own, with no content', () => {
    const r0 = newRepo('secrets-staged');
    writeCredentials(r0);
    git(r0, 'add', '-f', '.secrets/service.env');
    const r = run(SCAN_PII, r0);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /\.secrets\/service\.env — \[local-list\] the local lists are never committed/);
    assert.ok(!r.out.includes(INVENTED_CREDENTIAL_VALUE.slice(0, 2) + '***'), r.out);
  });
});

describe('10 — the existing behaviour of both scanners', () => {
  const repo = newRepo('existing');

  const refused = {
    'checksum-valid tax id': `ΑΦΜ: ${STRUCTURAL.afm}`,
    'IBAN': `IBAN ${STRUCTURAL.iban}`,
    'mobile': `τηλ. ${STRUCTURAL.mobile}`,
    'RF code': `code ${STRUCTURAL.rf}`,
    'provision': `παροχή ${STRUCTURAL.provision}`,
    'hardcoded credential': `const x = { ${STRUCTURAL.credential} };`
  };
  for (const [what, text] of Object.entries(refused)) {
    it(`refuses a ${what} (exit 1)`, () => {
      stage(repo, 'data.txt', `${text}\n`);
      const r = run(SCAN_PII, repo);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /COMMIT BLOCKED/);
    });
  }

  it('masks the value of an existing class', () => {
    stage(repo, 'data.txt', `ΑΦΜ: ${STRUCTURAL.afm}\n`);
    const r = run(SCAN_PII, repo);
    assert.ok(r.out.includes(`${STRUCTURAL.afm.slice(0, 2)}***${STRUCTURAL.afm.slice(-1)}`), r.out);
    assert.ok(!r.out.includes(STRUCTURAL.afm), r.out);
  });

  it('refuses a document by its extension', () => {
    stage(repo, 'bill.pdf', 'not really a pdf\n');
    const r = run(SCAN_PII, repo);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /real-world-document/);
  });

  it('lets the synthetic band, a lockfile and a clean file through (exit 0)', () => {
    stage(repo, 'data.txt', `ΑΦΜ: ${afmWithCheckDigit('9990000' + '1')}\n`);
    assert.equal(run(SCAN_PII, repo).code, 0);
    stage(repo, 'yarn.lock', `ΑΦΜ: ${STRUCTURAL.afm}\n`);
    assert.equal(run(SCAN_PII, repo).code, 0);
    stage(repo, 'data.txt', 'nothing here\n');
    assert.equal(run(SCAN_PII, repo).code, 0);
  });

  it('nothing staged, and no local lists: exit 0 with the warnings', () => {
    git(repo, 'reset', '-q');
    const r = run(SCAN_PII, repo);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /no local denylist/);
  });

  it('a corrupt denylist: exit 1', () => {
    const bad = newRepo('baddeny');
    mkdirSync(path.join(bad, '.secrets'));
    writeFileSync(path.join(bad, '.secrets/pii-denylist.json'), '{ not json');
    assert.equal(run(SCAN_PII, bad).code, 1);
  });

  it('scan-push: a credential in a pushed tree is refused; a manual run with no stdin exits 0', () => {
    const r0 = newRepo('pushcred');
    writeCredentials(r0);
    stage(r0, 'x.txt', `v ${INVENTED_CREDENTIAL_VALUE}\n`);
    git(r0, 'commit', '-q', '-m', 'x');
    const sha = git(r0, 'rev-parse', 'HEAD');
    const r = run(SCAN_PUSH, r0, [], {
      input: `refs/heads/main ${sha} refs/heads/main ${'0'.repeat(40)}\n`
    });
    assert.equal(r.code, 1, r.out);
    assert.ok(!r.out.includes(INVENTED_CREDENTIAL_VALUE), r.out);
    assert.equal(run(SCAN_PUSH, r0).code, 0);
  });

  it('scan-push: no local lists at all: exit 0 (a fresh clone)', () => {
    const r0 = newRepo('pushnone');
    stage(r0, 'x.txt', `total ${'61842'}\n`);
    git(r0, 'commit', '-q', '-m', 'x');
    const sha = git(r0, 'rev-parse', 'HEAD');
    const r = run(SCAN_PUSH, r0, [], {
      input: `refs/heads/main ${sha} refs/heads/main ${'0'.repeat(40)}\n`
    });
    assert.equal(r.code, 0, r.out);
  });

  it('the pre-push hook: PII_SCAN_SKIP=1 skips the scanner', () => {
    const r = spawnSync('/bin/sh', [path.join(ROOT, '.husky/pre-push')], {
      cwd: TMP,
      env: cleanEnv({ PII_SCAN_SKIP: '1' }),
      encoding: 'utf8'
    });
    assert.equal(r.status, 0);
  });
});

describe('R5 — the refresh script against a local fake api', () => {
  const REFRESH = path.join(ROOT, 'scripts/refresh-real-figures.mjs');
  // A fake api in its own process (the tests block this one). Every request is logged; the
  // mode decides how /dashboard answers, every other path answers `[]`.
  const SERVER = path.join(TMP, 'fake-api.mjs');
  writeFileSync(
    SERVER,
    `import http from 'node:http';
import fs from 'node:fs';
const [mode, portFile, logFile] = process.argv.slice(2);
http.createServer((req, res) => {
  fs.appendFileSync(logFile, req.method + ' ' + req.url + '\\n');
  if (req.url === '/api/v2/dashboard') {
    if (mode === 'unknown-key') return res.end(JSON.stringify({ mysteryAmount: 5 }));
    if (mode === 'count-members') return res.end(JSON.stringify({ count: { rentcall: 7, invoice: 4 } }));
    if (mode === 'unknown-key-digits') return res.end(JSON.stringify({ ['x' + '52937']: 5 }));
    if (mode === 'nested-object') return res.end(JSON.stringify({ a: { mysteryAmount: 5 } }));
    if (mode === 'nested-array') return res.end(JSON.stringify({ rows: [{ mysteryAmount: 5 }] }));
    if (mode === 'redirect') { res.writeHead(302, { Location: '/api/v2/elsewhere' }); return res.end(); }
    if (mode === 'hang') return;
    if (mode === 'not-json') return res.end('<html>total ' + '5293' + '.71</html>');
  }
  res.end('[]');
}).listen(0, '127.0.0.1', function () { fs.writeFileSync(portFile, String(this.address().port)); });
`
  );
  const servers = [];
  after(() => servers.forEach((c) => c.kill()));
  const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  function fakeApi(mode) {
    const portFile = path.join(TMP, `port-${mode}`);
    const logFile = path.join(TMP, `log-${mode}`);
    writeFileSync(logFile, '');
    servers.push(spawn(process.execPath, [SERVER, mode, portFile, logFile], { stdio: 'ignore' }));
    for (let i = 0; i < 100 && !existsSync(portFile); i++) sleep(50);
    return { base: `http://127.0.0.1:${readFileSync(portFile, 'utf8')}`, logFile };
  }
  const requestsOf = (logFile) => readFileSync(logFile, 'utf8').split('\n').filter(Boolean);
  const refreshArgs = (base, outDir) => [REFRESH, '--base', base, '--out-dir', outDir];
  const refreshEnv = cleanEnv({ REAL_FIGURES_TOKEN: 'invented-token', REAL_FIGURES_ORG: 'invented-org' });
  const refresh = (repo, base, outDir) => {
    const r = spawnSync(process.execPath, refreshArgs(base, outDir), {
      cwd: repo,
      env: refreshEnv,
      encoding: 'utf8',
      timeout: 60000
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  const repo = newRepo('refresh');
  const outDir = path.join(TMP, 'refresh-out');
  mkdirSync(outDir);
  const OLD_LIST = '# an older list, to stay as it is\n';
  writeFileSync(path.join(outDir, 'real-figures.tsv'), OLD_LIST);

  it('a number under a key it does not know: exit 1, the key named, no list written', () => {
    const api = fakeApi('unknown-key');
    const r = refresh(repo, api.base, outDir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /mysteryAmount/);
    assert.match(r.out, /\/dashboard/);
    assert.equal(readFileSync(path.join(outDir, 'real-figures.tsv'), 'utf8'), OLD_LIST);
  });

  it('numbers under `count` are counts of sent documents, not money: no error, not in the list', () => {
    const api = fakeApi('count-members');
    const r = refresh(repo, api.base, outDir);
    assert.equal(r.code, 0, r.out);
    assert.doesNotMatch(r.out, /rentcall|invoice/);
    const list = readFileSync(path.join(outDir, 'real-figures.tsv'), 'utf8').split('\n');
    assert.ok(!list.some((l) => /^[74]\.00\t/.test(l)), list.join('\n'));
    writeFileSync(path.join(outDir, 'real-figures.tsv'), OLD_LIST);
  });

  it('a redirect: exit 1, not followed', () => {
    const api = fakeApi('redirect');
    const r = refresh(repo, api.base, outDir);
    assert.equal(r.code, 1, r.out);
    assert.deepEqual(requestsOf(api.logFile), ['GET /api/v2/dashboard']);
    assert.equal(readFileSync(path.join(outDir, 'real-figures.tsv'), 'utf8'), OLD_LIST);
  });

  it('an answer that is not JSON: exit 1, and nothing of the body in the output', () => {
    const api = fakeApi('not-json');
    const r = refresh(repo, api.base, outDir);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /\/dashboard: the answer is not JSON/);
    assert.ok(!r.out.includes('5293') && !r.out.includes('html'), r.out);
  });

  it('refuses to write onto a path git tracks', () => {
    const tracked = newRepo('refresh-tracked');
    mkdirSync(path.join(tracked, 'out'));
    writeFileSync(path.join(tracked, 'out/real-figures.tsv'), OLD_LIST);
    git(tracked, 'add', 'out/real-figures.tsv');
    git(tracked, 'commit', '-q', '-m', 'a tracked file');
    const api = fakeApi('ok');
    const r = refresh(tracked, api.base, path.join(tracked, 'out'));
    assert.equal(r.code, 1, r.out);
    assert.equal(readFileSync(path.join(tracked, 'out/real-figures.tsv'), 'utf8'), OLD_LIST);
  });

  // R8: the figures the api never returns, from a hand-written local file beside the list.
  const EXTRA_FIGURE = '8264.35';
  function extraRepo(extraText) {
    const r0 = newRepo('refresh-extra');
    mkdirSync(path.join(r0, '.secrets'));
    writeFileSync(path.join(r0, '.secrets/real-figures.extra.tsv'), extraText);
    writeFileSync(path.join(r0, '.secrets/real-figures.tsv'), OLD_LIST);
    return r0;
  }

  it('R8: a figure only in the extra file joins the list, guarded, and a commit of it is refused', () => {
    const r0 = extraRepo(`# sample documents\n\n${EXTRA_FIGURE}\tsample-bill\n`);
    const api = fakeApi('ok');
    const r = refresh(r0, api.base, path.join(r0, '.secrets'));
    assert.equal(r.code, 0, r.out);
    assertFigureNotShown(r.out, EXTRA_FIGURE);
    const list = readFileSync(path.join(r0, '.secrets/real-figures.tsv'), 'utf8');
    assert.ok(list.split('\n').includes(`${EXTRA_FIGURE}\tsample-bill\t1\t0`), list);
    stage(r0, 'notes.md', `the bill was ${EXTRA_FIGURE}\n`);
    const scan = run(SCAN_PII, r0);
    assert.equal(scan.code, 1, scan.out);
    assert.ok(scan.out.includes(`#${hashOf(EXTRA_FIGURE)}`), scan.out);
  });

  it('R8: a broken extra file: exit 1, the line number named, nothing of it shown, the list unchanged', () => {
    const r0 = extraRepo(`# sample documents\n${EXTRA_FIGURE}\tsample-bill\n${'5917'}.4 no tab here\n`);
    const api = fakeApi('ok');
    const r = refresh(r0, api.base, path.join(r0, '.secrets'));
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /line 3/);
    assertFigureNotShown(r.out, EXTRA_FIGURE);
    assert.ok(!r.out.includes('5917') && !r.out.includes('sample-bill'), r.out);
    assert.equal(readFileSync(path.join(r0, '.secrets/real-figures.tsv'), 'utf8'), OLD_LIST);
  });

  it('an answer that never comes: exit 1 at the time limit', () => {
    // The script's limit is 30 s; the test sets its own (1 s) through the environment, so the
    // suite does not wait 30 s. The default itself is checked below.
    const api = fakeApi('hang');
    const t = Date.now();
    const r = spawnSync(process.execPath, refreshArgs(api.base, outDir), {
      cwd: repo,
      env: { ...refreshEnv, REAL_FIGURES_TIME_LIMIT_MS: '1000' },
      encoding: 'utf8',
      timeout: 20000
    });
    assert.equal(r.status, 1, `${r.stdout}${r.stderr}`);
    assert.match(`${r.stdout}${r.stderr}`, /no answer within/);
    assert.ok(Date.now() - t < 10000, `${Date.now() - t} ms`);
  });

  it('the default time limit is 30 s', () => {
    assert.match(readFileSync(REFRESH, 'utf8'), /DEFAULT_TIME_LIMIT_MS = 30000;/);
  });

  it('S3: an unknown key whose name holds digits: exit 1, no digit of it shown', () => {
    const api = fakeApi('unknown-key-digits');
    const r = refresh(repo, api.base, outDir);
    assert.equal(r.code, 1, r.out);
    assert.ok(!r.out.includes('52937') && r.out.includes('x#####'), r.out);
    assert.equal(readFileSync(path.join(outDir, 'real-figures.tsv'), 'utf8'), OLD_LIST);
  });

  it('S3: an extra-file category with digits: exit 1, the line number, the list unchanged', () => {
    const r0 = extraRepo(`${EXTRA_FIGURE}\tbill${'2026'}\n`);
    const api = fakeApi('ok');
    const r = refresh(r0, api.base, path.join(r0, '.secrets'));
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /line 1/);
    assert.ok(!r.out.includes('2026') && !r.out.includes('bill'), r.out);
    assert.equal(readFileSync(path.join(r0, '.secrets/real-figures.tsv'), 'utf8'), OLD_LIST);
  });

  for (const mode of ['nested-object', 'nested-array']) {
    it(`S5: an unknown key ${mode === 'nested-object' ? 'inside an object' : 'inside an array'}: exit 1, named`, () => {
      const api = fakeApi(mode);
      const r = refresh(repo, api.base, outDir);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, /mysteryAmount/);
      assert.equal(readFileSync(path.join(outDir, 'real-figures.tsv'), 'utf8'), OLD_LIST);
    });
  }
});
