#!/usr/bin/env node
/**
 * lint-changed.mjs — the lint step of the commit hook, for what a commit touches.
 *
 * `yarn lint` lints (and, for the services, compiles) the whole monorepo: 1m45s on
 * EVERY commit, for one word in one locale file as much as for a change in shared
 * code. This runs the SAME `lint` script of the SAME workspaces, but only of those
 * that hold a staged file. It widens to the whole monorepo as soon as a staged file
 * can change the result somewhere else:
 *   - types/ or services/common/   every service compiles against them
 *   - a root config file           it configures every workspace
 * and to both frontends for webapps/commonui/. A commit that stages nothing a
 * workspace lints (docs, scripts, workflows, e2e specs) runs no lint.
 *
 * Nothing is linted LESS than before on the way to production: CI still runs the
 * full `yarn lint` on every push (.github/workflows/nas-lint.yml).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// The root `lint` script leaves these two out; so does this.
const EXCLUDED = new Set([
  '@microrealestate/e2e-playwright',
  '@microrealestate/resetservice'
]);
const EVERYTHING = [
  /^types\//,
  /^services\/common\//,
  /^(package\.json|yarn\.lock|\.yarnrc\.yml|\.eslintrc[^/]*|\.eslintignore|\.prettierrc[^/]*|\.prettierignore|tsconfig[^/]*\.json)$/
];
const BOTH_FRONTENDS = ['webapps/landlord', 'webapps/tenant'];

function run(command, args, options = {}) {
  return spawnSync(command, args, { cwd: ROOT, encoding: 'utf8', ...options });
}

const staged = run('git', [
  'diff',
  '--cached',
  '--name-only',
  '--diff-filter=ACMRD'
])
  .stdout.split('\n')
  .filter(Boolean);

function lintEverything(because) {
  console.log(`lint: the whole monorepo (${because})`);
  process.exit(run('yarn', ['lint'], { stdio: 'inherit' }).status ?? 1);
}

const shared = staged.find((file) => EVERYTHING.some((re) => re.test(file)));
if (shared) {
  lintEverything(`${shared} is shared by every workspace`);
}

const listed = run('yarn', ['workspaces', 'list', '--json']);
if (listed.status !== 0) {
  lintEverything('the workspaces could not be listed');
}
const workspaces = listed.stdout
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line))
  .filter((w) => w.location !== '.');

const touched = new Set();
for (const file of staged) {
  const home = workspaces.find((w) => file.startsWith(`${w.location}/`));
  if (!home) {
    continue;
  }
  touched.add(home.location);
  if (home.location === 'webapps/commonui') {
    BOTH_FRONTENDS.forEach((location) => touched.add(location));
  }
}

const names = workspaces
  .filter((w) => touched.has(w.location) && !EXCLUDED.has(w.name))
  .filter((w) => {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ROOT, w.location, 'package.json'), 'utf8')
    );
    return Boolean(manifest.scripts?.lint);
  })
  .map((w) => w.name);

if (!names.length) {
  console.log('lint: nothing staged that a workspace lints');
  process.exit(0);
}

console.log(`lint: ${names.join(', ')}`);
const result = run(
  'yarn',
  [
    'workspaces',
    'foreach',
    '-pv',
    ...names.flatMap((name) => ['--include', name]),
    'run',
    'lint'
  ],
  { stdio: 'inherit' }
);
process.exit(result.status ?? 1);
