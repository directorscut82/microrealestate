#!/usr/bin/env node
/**
 * ci-images.mjs — build and deploy only the images whose sources changed.
 *
 * Until 2026-11-28 every push to `nas` rebuilt all ten images and a deploy replaced
 * all nine app containers, for one word in a locale file as much as for a change of
 * the rent engine: about 10.5 minutes either way.
 *
 * WHAT COUNTS AS CHANGED is read from each image's own Dockerfile: every COPY/ADD
 * that takes from the build context names a source of that image (plus the
 * Dockerfile itself and .dockerignore). There is deliberately no second, hand-kept
 * list of paths: a path missing from such a list would leave an old image running
 * with nothing to say so. One thing is taken out again: tests, their mocks and the
 * test runner's configuration (__tests__/, __mocks__/, jest.config.*) are copied into
 * the build context with the sources and no image runs or imports them, so a commit
 * that changes only those builds nothing.
 *
 * THE DECISION IS TAKEN FROM STATE, NOT FROM THE PUSH. The revision label of the
 * image the registry holds as `:nas` (or of the container the NAS runs) is compared
 * with the commit at hand: the image is up to date when none of its sources differs
 * between the two. A failed or cancelled earlier run therefore cannot leave an image
 * behind: the next run still sees an old label and builds it. Whatever cannot be
 * decided (no image, no label, a revision this clone does not have, a registry
 * error) counts as CHANGED.
 *
 * NOT covered: a change of HOW images are built (the workflow file, a build
 * argument). After one, run the workflow by hand with "all" ticked.
 *
 * Commands
 *   plan [--at C]                CI: the images commit C (default HEAD) has to build;
 *                                writes matrix / build / unchanged to $GITHUB_OUTPUT
 *   status [--at C]              the same table, for a person; writes nothing
 *   fresh <app> <rev> [--at C]   exit 0 when an image built from <rev> is what C
 *                                would build, 1 when it is not
 *   behind [--at C] <app>=<rev>...  the same for several at once, one line each:
 *                                "<app> <rev> fresh|behind"
 *   nas [--at C]                 IS THE NAS RUNNING WHAT C BUILDS? Reads the nine app
 *                                containers from Portainer and answers in the same
 *                                lines; exit 0 when none is behind, 1 when one is.
 *                                (The deploy script asks this before and after.)
 *   wait [--at C] <app>...       wait until the registry's :nas image of each app is
 *                                fresh for C; fails as soon as CI fails (GH_PAT in the
 *                                environment lets it watch the run)
 *   paths [<app>] [--at C]       the sources of an image, as read from its Dockerfile
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = (
  process.env.GITHUB_REPOSITORY || 'directorscut82/microrealestate'
).toLowerCase();
const REGISTRY = 'ghcr.io';
const WORKFLOW = 'nas-ci.yml';
const REVISION_LABEL = 'org.opencontainers.image.revision';
const POLL_MS = 5_000;
const MAX_WAIT_MS = 30 * 60_000;
const NO_RUN_AFTER_MS = 120_000;
// Copied into the build context with the sources, run and imported by no image:
// the tests, their mocks, and the configuration of the test runner.
const NOT_SOURCES = [
  ':(exclude,glob)**/__tests__/**',
  ':(exclude,glob)**/__mocks__/**',
  ':(exclude,glob)**/jest.config.*'
];

// Every image the nas workflow publishes. The NAS stack runs nine of them:
// resetservice is for development and CI only.
export const IMAGES = {
  gateway: 'services/gateway/Dockerfile',
  api: 'services/api/Dockerfile',
  tenantapi: 'services/tenantapi/Dockerfile',
  authenticator: 'services/authenticator/Dockerfile',
  pdfgenerator: 'services/pdfgenerator/Dockerfile',
  emailer: 'services/emailer/Dockerfile',
  voiceasr: 'services/voiceasr/Dockerfile',
  resetservice: 'services/resetservice/Dockerfile',
  'landlord-frontend': 'webapps/landlord/Dockerfile',
  'tenant-frontend': 'webapps/tenant/Dockerfile'
};

function git(...args) {
  return spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
}

function gitOrThrow(...args) {
  const r = git(...args);
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')}: ${(r.stderr || '').trim()}`);
  }
  return r.stdout;
}

function isCommit(rev) {
  return (
    /^[0-9a-f]{7,40}$/i.test(rev || '') &&
    git('cat-file', '-e', `${rev}^{commit}`).status === 0
  );
}

/**
 * The files and directories of the build context that go into an image, read from
 * its Dockerfile AS COMMITTED AT `at` (so a rollback is judged by the Dockerfile of
 * the commit it rolls back to).
 */
export function sourcesOf(app, at = 'HEAD') {
  const dockerfile = IMAGES[app];
  if (!dockerfile) {
    throw new Error(
      `unknown image "${app}" (known: ${Object.keys(IMAGES).join(', ')})`
    );
  }
  const text = gitOrThrow('show', `${at}:${dockerfile}`).replace(
    /\\\r?\n/g,
    ' '
  );
  const sources = new Set([dockerfile, '.dockerignore']);
  for (const line of text.split(/\r?\n/)) {
    const instruction = line.match(/^\s*(?:COPY|ADD)\s+(.+)$/i);
    if (!instruction) {
      continue;
    }
    let rest = instruction[1].trim();
    let fromElsewhere = false;
    for (let flag; (flag = rest.match(/^--(\S+)\s+/)); ) {
      // --from=<stage or image>: not taken from the build context
      fromElsewhere = fromElsewhere || /^from=/i.test(flag[1]);
      rest = rest.slice(flag[0].length);
    }
    if (fromElsewhere) {
      continue;
    }
    const words = rest.startsWith('[') ? JSON.parse(rest) : rest.split(/\s+/);
    for (const source of words.slice(0, -1)) {
      if (/^(https?|git):\/\//i.test(source) || source.startsWith('<<')) {
        continue; // a download or inline text, not a file of the repository
      }
      const clean = path.posix
        .normalize(source.replace(/^\/+/, ''))
        .replace(/\/+$/, '');
      sources.add(clean === '' ? '.' : clean);
    }
  }
  return [...sources].sort();
}

/**
 * Is an image built from `rev` what commit `at` would build?
 * { fresh, why, files? } — anything that cannot be decided is NOT fresh.
 */
export function verdict(app, rev, at = 'HEAD') {
  if (!rev) {
    return { fresh: false, why: 'no image, or no revision label on it' };
  }
  if (!isCommit(rev)) {
    return {
      fresh: false,
      why: `its revision ${String(rev).slice(0, 8)} is not in this clone`
    };
  }
  const files = gitOrThrow(
    'diff',
    '--name-only',
    rev,
    at,
    '--',
    ...sourcesOf(app, at),
    ...NOT_SOURCES
  )
    .split('\n')
    .filter(Boolean);
  if (files.length) {
    return {
      fresh: false,
      why: `${files.length} source file(s) changed since ${rev.slice(0, 8)}`,
      files
    };
  }
  const same = gitOrThrow('rev-parse', `${at}^{commit}`).trim() === rev;
  return {
    fresh: true,
    why: same ? 'built from this commit' : 'no source changed since'
  };
}

// The app containers of the NAS stack are named mre-<app>-1. resetservice is not
// deployed there.
const NAS_APPS = Object.keys(IMAGES).filter((app) => app !== 'resetservice');

/**
 * The revision each app container of the NAS was built from (the label of the image
 * it was created from), asked from Portainer. The deploy script passes the address
 * and the key in the environment; by hand, the defaults are this deployment's.
 */
async function nasRevisions() {
  const url = (process.env.PORTAINER_URL || 'http://192.168.0.96:9000').replace(
    /\/+$/,
    ''
  );
  const endpoint = process.env.PORTAINER_ENDPOINT_ID || '3';
  const key =
    process.env.PORTAINER_TOKEN ||
    fs.readFileSync(path.join(ROOT, '.secrets/portainer-token'), 'utf8').trim();
  const containers = await getJson(
    `${url}/api/endpoints/${endpoint}/docker/containers/json?all=true`,
    { 'X-API-Key': key }
  );
  if (!Array.isArray(containers)) {
    throw new Error('Portainer did not answer with the list of containers');
  }
  return NAS_APPS.map((app) => {
    const container = containers.find((c) =>
      (c.Names || []).includes(`/mre-${app}-1`)
    );
    return { app, rev: container?.Labels?.[REVISION_LABEL] || null };
  });
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'mre-ci-images', ...headers },
    signal: AbortSignal.timeout(20_000)
  });
  if (res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  }
  return res.json();
}

/**
 * The commit the published image was built from: its revision label, read from the
 * registry without pulling anything. null when there is no such image or label.
 * (The packages are public; no credential is needed or sent.)
 */
export async function publishedRevision(app, tag = 'nas') {
  const name = `${REPO}/${app}`;
  const auth = await getJson(
    `https://${REGISTRY}/token?service=${REGISTRY}&scope=repository:${name}:pull`
  );
  if (!auth?.token) {
    throw new Error(`no pull token for ${name}`);
  }
  const headers = {
    Authorization: `Bearer ${auth.token}`,
    Accept: [
      'application/vnd.oci.image.index.v1+json',
      'application/vnd.docker.distribution.manifest.list.v2+json',
      'application/vnd.oci.image.manifest.v1+json',
      'application/vnd.docker.distribution.manifest.v2+json'
    ].join(', ')
  };
  const base = `https://${REGISTRY}/v2/${name}`;
  let manifest = await getJson(`${base}/manifests/${tag}`, headers);
  if (!manifest) {
    return null;
  }
  if (Array.isArray(manifest.manifests)) {
    // an index: the image itself plus its build attestation
    const amd64 = manifest.manifests.find(
      (m) => m.platform?.os === 'linux' && m.platform?.architecture === 'amd64'
    );
    if (!amd64) {
      return null;
    }
    manifest = await getJson(`${base}/manifests/${amd64.digest}`, headers);
  }
  if (!manifest?.config?.digest) {
    return null;
  }
  const config = await getJson(`${base}/blobs/${manifest.config.digest}`, {
    Authorization: headers.Authorization
  });
  return config?.config?.Labels?.[REVISION_LABEL] || null;
}

async function plan(at) {
  const everything = /^(1|true|yes)$/i.test(process.env.BUILD_ALL || '');
  return Promise.all(
    Object.keys(IMAGES).map(async (app) => {
      let rev = null;
      let v;
      try {
        rev = await publishedRevision(app);
        v = verdict(app, rev, at);
      } catch (error) {
        v = { fresh: false, why: `could not be read (${error.message})` };
      }
      return {
        app,
        rev,
        build: everything || !v.fresh,
        why: everything && v.fresh ? 'everything was asked for' : v.why,
        files: v.files || []
      };
    })
  );
}

function printPlan(rows, at) {
  const sha = gitOrThrow('rev-parse', `${at}^{commit}`).trim();
  console.log(`images for commit ${sha.slice(0, 8)}:`);
  for (const r of rows) {
    const sample = r.files.length
      ? `: ${r.files.slice(0, 2).join(', ')}${r.files.length > 2 ? ', …' : ''}`
      : '';
    console.log(
      `  ${r.build ? 'BUILD' : 'keep '}  ${r.app.padEnd(18)} published ${String(
        r.rev || 'none'
      ).slice(0, 8)}  ${r.why}${sample}`
    );
  }
  const n = rows.filter((r) => r.build).length;
  console.log(`${n} of ${rows.length} to build`);
}

function writeOutputs(rows) {
  const build = rows.filter((r) => r.build);
  const lines = [
    `matrix=${JSON.stringify(
      build.map((r) => ({
        appname: r.app,
        image: `${REGISTRY}/${REPO}/${r.app}`,
        dockerfile: IMAGES[r.app]
      }))
    )}`,
    `build=${build.length > 0}`,
    `unchanged=${rows
      .filter((r) => !r.build)
      .map((r) => r.app)
      .join(' ')}`
  ];
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, lines.join('\n') + '\n');
  } else {
    console.log(lines.join('\n'));
  }
}

async function ciState(sha) {
  if (!process.env.GH_PAT) {
    return null; // unauthenticated calls are limited to 60 an hour: do not watch
  }
  const headers = {
    Authorization: `Bearer ${process.env.GH_PAT}`,
    Accept: 'application/vnd.github+json'
  };
  const api = `https://api.github.com/repos/${REPO}/actions`;
  const runs = await getJson(
    `${api}/workflows/${WORKFLOW}/runs?head_sha=${sha}&per_page=1`,
    headers
  );
  const run = runs?.workflow_runs?.[0];
  if (!run) {
    return { run: null, jobs: [] };
  }
  const jobs = await getJson(
    `${api}/runs/${run.id}/jobs?per_page=100`,
    headers
  );
  return { run, jobs: jobs?.jobs || [] };
}

const isImageJob = (job) =>
  job.name === 'plan' || job.name.startsWith('build-push-images');

function describe(ci, pending) {
  const waiting = `waiting for ${[...pending].join(', ')}`;
  if (!ci) {
    return waiting;
  }
  if (!ci.run) {
    return `${waiting} · no CI run for this commit yet`;
  }
  const jobs = ci.jobs.filter(isImageJob).map((job) => {
    const short = job.name.replace(/^build-push-images \(([^,)]+).*$/, '$1');
    return `${short} ${job.conclusion || job.status}`;
  });
  return `${waiting} · ${jobs.join(' · ') || `run ${ci.run.status}`}`;
}

async function waitFor(apps, at) {
  const sha = gitOrThrow('rev-parse', `${at}^{commit}`).trim();
  const started = Date.now();
  const pending = new Set(apps);
  const check = () =>
    Promise.all(
      [...pending].map(async (app) => {
        try {
          if (verdict(app, await publishedRevision(app), sha).fresh) {
            pending.delete(app);
          }
        } catch {
          // a registry hiccup: ask again on the next round
        }
      })
    );
  let said = '';
  for (;;) {
    await check();
    if (!pending.size) {
      return;
    }
    let ci = null;
    try {
      ci = await ciState(sha);
    } catch {
      // GitHub's API did not answer: the registry is what decides, keep asking it
    }
    const elapsed = Date.now() - started;
    if (ci) {
      const failed = ci.jobs.filter(
        (job) =>
          isImageJob(job) &&
          ['failure', 'cancelled', 'timed_out'].includes(job.conclusion)
      );
      if (failed.length) {
        throw new Error(
          `CI failed: ${failed.map((j) => `${j.name} (${j.conclusion})`).join(', ')}\n  ${ci.run.html_url}`
        );
      }
      if (ci.run?.status === 'completed') {
        await check();
        if (!pending.size) {
          return;
        }
        throw new Error(
          `CI finished (${ci.run.conclusion}) and the registry still holds an older image of: ${[...pending].join(', ')}\n  ${ci.run.html_url}`
        );
      }
      if (!ci.run && elapsed > NO_RUN_AFTER_MS) {
        throw new Error(
          `GitHub started no workflow run for ${sha.slice(0, 8)} (it has happened before: 2026-08-06).\n  Start it by hand: https://github.com/${REPO}/actions/workflows/${WORKFLOW} → Run workflow → branch nas; then run the deploy again.`
        );
      }
    }
    const line = describe(ci, pending);
    if (line !== said) {
      console.log(
        `  ${String(Math.round(elapsed / 1000)).padStart(3)}s  ${line}`
      );
      said = line;
    }
    if (elapsed > MAX_WAIT_MS) {
      throw new Error(
        `gave up after ${MAX_WAIT_MS / 60_000} minutes; still waiting for: ${[...pending].join(', ')}`
      );
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function main() {
  const args = process.argv.slice(2);
  const command = args.shift();
  let at = 'HEAD';
  const i = args.indexOf('--at');
  if (i !== -1) {
    [, at] = args.splice(i, 2);
    if (!at) {
      throw new Error('--at needs a commit');
    }
  }
  switch (command) {
    case 'plan': {
      const rows = await plan(at);
      printPlan(rows, at);
      writeOutputs(rows);
      return 0;
    }
    case 'status': {
      printPlan(await plan(at), at);
      return 0;
    }
    case 'fresh': {
      const [app, rev] = args;
      if (!app || !rev) {
        throw new Error('usage: fresh <app> <revision> [--at <commit>]');
      }
      const v = verdict(app, rev === 'none' ? null : rev, at);
      console.log(`${app}: ${v.fresh ? 'fresh' : 'STALE'} (${v.why})`);
      return v.fresh ? 0 : 1;
    }
    case 'behind': {
      for (const pair of args) {
        const [app, rev] = pair.split('=');
        const known = rev && rev !== 'none' ? rev : null;
        const state = verdict(app, known, at).fresh ? 'fresh' : 'behind';
        console.log(`${app} ${known || 'none'} ${state}`);
      }
      return 0;
    }
    case 'nas': {
      const behind = [];
      for (const { app, rev } of await nasRevisions()) {
        const fresh = verdict(app, rev, at).fresh;
        console.log(`${app} ${rev || 'none'} ${fresh ? 'fresh' : 'behind'}`);
        if (!fresh) {
          behind.push(app);
        }
      }
      const sha = gitOrThrow('rev-parse', '--short=8', `${at}^{commit}`).trim();
      console.error(
        behind.length
          ? `${behind.length} container(s) do not run what ${sha} builds: ${behind.join(', ')}`
          : `all ${NAS_APPS.length} app containers run what ${sha} builds`
      );
      return behind.length ? 1 : 0;
    }
    case 'wait': {
      if (!args.length) {
        throw new Error('usage: wait [--at <commit>] <app>...');
      }
      args.forEach((app) => sourcesOf(app, at)); // an unknown name stops here
      await waitFor(args, at);
      return 0;
    }
    case 'paths': {
      for (const app of args.length ? args : Object.keys(IMAGES)) {
        console.log(`${app}:\n  ${sourcesOf(app, at).join('\n  ')}`);
      }
      return 0;
    }
    default:
      throw new Error(
        'usage: ci-images.mjs plan | status | nas | fresh <app> <rev> | behind <app>=<rev>... | wait <app>... | paths [<app>]   [--at <commit>]'
      );
  }
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`ci-images: ${error.message}`);
    process.exit(2);
  }
);
