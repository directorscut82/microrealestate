import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { test } from '@playwright/test';

/**
 * Render the FIXED set of synthetic bills (`tools/make-bill-fixtures.mjs`) into a fresh
 * folder of this run's output directory and return its path. Call it in `beforeAll`.
 *
 * Generated at every run, never read from a folder made earlier: the specs used to read
 * `.fixtures-bills/`, which can be older than the tool. When the tool's figures changed,
 * six tests read the old images and failed against the new expectations. A tool that
 * fails THROWS, so the spec fails with the tool's own words instead of skipping.
 */
export function makeBillFixtures(): string {
  const root = path.resolve(__dirname, '../..');
  const info = test.info();
  const dir = path.join(
    info.project.outputDir,
    `bill-fixtures-${path.basename(info.file, '.spec.ts')}`
  );
  fs.rmSync(dir, { recursive: true, force: true });
  try {
    execFileSync(
      process.execPath,
      [path.join(root, 'tools/make-bill-fixtures.mjs'), dir],
      { cwd: root, timeout: 120_000, stdio: 'pipe' }
    );
  } catch (e) {
    const err = e as {
      status?: number | null;
      signal?: string;
      stderr?: Buffer;
    };
    const tail = String(err.stderr ?? '')
      .trim()
      .split('\n')
      .slice(-10)
      .join('\n');
    throw new Error(
      `make-bill-fixtures.mjs failed (exit ${err.status ?? err.signal}):\n${tail}`
    );
  }
  return dir;
}
