/* eslint-env node, jest */
/**
 * A service that dies of an uncaught exception ends with a NON-ZERO exit code.
 *
 * With `ORG_TIMEZONE` set to a zone that does not exist the api must not start (the
 * organisation's clock is checked when its helper is loaded). It did not start — but the
 * process ended with code 0: the `uncaughtException` handler of the shared library schedules
 * `process.exit(1)` on an unref'ed timer, and an exception that comes at import leaves nothing
 * to keep the process alive until the timer fires. A container manager that restarts on a
 * failing exit code saw a clean exit.
 *
 * Two children, both real node processes (the handler lives in the process, not in jest):
 *   - the api's own entry point, `src/index.ts`, started the way the dev script and the lab's
 *     launcher start it (tsx), with a port of its own;
 *   - a small script that loads the shared library (which installs the handler) and then the
 *     helper — the same death in about a second, with a tight bound.
 * Neither needs a database: both die at import, before any configuration is read.
 */
import fs from 'fs';
import net from 'net';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const API = path.resolve(HERE, '../..');
const COMMON_DIST = path.resolve(API, '../common/dist');
const TSX = path.resolve(API, '../../node_modules/.bin/tsx');

const freePort = () =>
  new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

// Runs a command to its end (or kills it after `limitMs`) and, while it lives, tries to connect to
// `port`: a service that listened would answer.
function run(command, args, { cwd, env, port, limitMs }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.stderr.on('data', (chunk) => (output += chunk));
    let listened = false;
    const probe = setInterval(() => {
      if (!port) return;
      const socket = net.connect(port, '127.0.0.1');
      socket.on('connect', () => {
        listened = true;
        socket.destroy();
      });
      socket.on('error', () => {});
    }, 100);
    const killer = setTimeout(() => child.kill('SIGKILL'), limitMs);
    child.on('close', (code, signal) => {
      clearInterval(probe);
      clearTimeout(killer);
      resolve({ code, signal, output, listened, ms: Date.now() - started });
    });
  });
}

const envWith = (zone, extra = {}) => {
  const env = { ...process.env, ...extra };
  delete env.NODE_OPTIONS;
  if (zone === undefined) delete env.ORG_TIMEZONE;
  else env.ORG_TIMEZONE = zone;
  return env;
};

describe('a service whose zone does not exist dies, and says so with its exit code', () => {
  const loadSharedLibraryThenHelper = [
    '--input-type=module',
    '-e',
    `await import(${JSON.stringify(pathToFileURL(path.join(COMMON_DIST, 'index.js')).href)});
     await import(${JSON.stringify(pathToFileURL(path.join(COMMON_DIST, 'utils/orgclock.js')).href)});
     console.log('LOADED');`
  ];

  it('the handler of the shared library: a throw at import ends with a code other than 0, within 10 seconds', async () => {
    const r = await run(process.execPath, loadSharedLibraryThenHelper, {
      cwd: API,
      env: envWith('Mars/Olympus'),
      limitMs: 10_000
    });
    expect(r.signal).toBeNull(); // it ended by itself, not killed for being slow
    expect(r.code).not.toBe(0);
    expect(r.output).toContain('uncaughtException');
    expect(r.output).toContain('Mars/Olympus');
    expect(r.output).not.toContain('LOADED');
  }, 20_000);

  it('the same script with a real zone loads and ends with 0 (the script itself is sound)', async () => {
    const r = await run(process.execPath, loadSharedLibraryThenHelper, {
      cwd: API,
      env: envWith('Europe/Athens'),
      limitMs: 10_000
    });
    expect(r.signal).toBeNull();
    expect(r.code).toBe(0);
    expect(r.output).toContain('LOADED');
    expect(r.output).not.toContain('uncaughtException');
  }, 20_000);

  it("the api's own entry point never opens its port, ends with a code other than 0 and names the zone", async () => {
    expect(fs.existsSync(TSX)).toBe(true);
    const port = await freePort();
    // tsx transpiles the whole import graph of the api before the first line runs: about 7
    // seconds on an idle machine, twice that under load. The bound is only there to stop a hang.
    const r = await run(TSX, ['src/index.ts'], {
      cwd: API,
      env: envWith('Mars/Olympus', { PORT: String(port) }),
      port,
      limitMs: 80_000
    });
    expect(r.signal).toBeNull();
    expect(r.listened).toBe(false);
    expect(r.code).not.toBe(0);
    expect(r.output).toContain('Mars/Olympus');
    expect(r.output).toContain('RangeError');
  }, 100_000);
});
