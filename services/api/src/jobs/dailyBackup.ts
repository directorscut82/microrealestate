/**
 * Once per organisation day: a dump of the whole database in the backup folder the stack mounts.
 *
 * `mongodump` writes to a temporary name in that folder; the file takes its final name
 * `<db>-<YYYYMMDDHHmm>.dump` (the stamp is the organisation's clock, as `restoreDB` reads it)
 * only when the process ended with code 0 AND the file is larger than 1 KB. A run that fails
 * removes the temporary file, prunes nothing and puts one notice a day in the bell.
 *
 * The connection string is an argument of `mongodump`, and its own output can echo a part of it
 * (a malformed string is quoted in its error): all three of its streams are ignored, and what
 * this job logs of a failure is the exit code or the error's CLASS NAME, never a message.
 */
import { Collections, logger, Service } from '@microrealestate/common';
import { type NoticeDeps, pushNotice } from './noticeHelpers.js';
import { orgNow, orgToday } from '../utils/orgclock.js';
import type { ConnectionRole } from '@microrealestate/types';
import { fileURLToPath } from 'url';
import { promises as fs } from 'fs';
import path from 'path';
import { spawn } from 'child_process';

// Sheet 4, row 12, approved by the owner on 05/12/2026: character for character.
export const BACKUP_FAILED_MESSAGE =
  'Το αντίγραφο ασφαλείας της βάσης δεν δημιουργήθηκε σήμερα.';

const KEEP_NEWEST = 14;
const KEEP_MONTHS = 6;
const MIN_BYTES = 1024;
// A dump that has not ended by then is killed: it would hold the run gate, and every later day's backup.
const DUMP_TIME_LIMIT_MS = 15 * 60 * 1000;
const TIMED_OUT = 'timed out';

// The folder of scripts/dbbackup.js (/usr/app/backup, mounted by the stack), from src/jobs and dist/jobs alike.
const BACKUP_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  '..',
  'backup'
);

export interface DailyBackupDeps extends NoticeDeps {
  dir?: string;
  spawn?: typeof spawn;
}

export interface DailyBackupResult {
  /** 'present': a file of today was already there, nothing was done */
  outcome: 'written' | 'present' | 'failed';
  file?: string;
  size?: number;
  kept?: number;
  removed?: number;
}

const _className = (err: any): string => err?.constructor?.name || 'Error';

// `<db>-<12 digits>.dump` exactly; any other name in the folder is not this job's to read or touch.
function _stampOf(name: string, db: string): string | null {
  const match = /^(.*)-(\d{12})\.dump$/.exec(name);
  return match && match[1] === db ? match[2] : null;
}

// What goes: all but the newest KEEP_NEWEST files and the newest of each of the KEEP_MONTHS
// calendar months ending with `month`.
function _toRemove(
  files: { name: string; stamp: string }[],
  month: ReturnType<typeof orgNow>
): string[] {
  const newest = [...files].sort((a, b) => b.stamp.localeCompare(a.stamp));
  const keep = new Set(newest.slice(0, KEEP_NEWEST).map((f) => f.name));
  for (let i = 0; i < KEEP_MONTHS; i++) {
    const key = month.clone().subtract(i, 'months').format('YYYYMM');
    const first = newest.find((f) => f.stamp.startsWith(key));
    if (first) keep.add(first.name);
  }
  return newest.filter((f) => !keep.has(f.name)).map((f) => f.name);
}

function _runMongodump(
  start: typeof spawn,
  uri: string,
  archive: string
): Promise<number | null | typeof TIMED_OUT> {
  return new Promise((resolve, reject) => {
    const child = start(
      'mongodump',
      [`--uri=${uri}`, '--gzip', `--archive=${archive}`],
      { stdio: 'ignore' }
    );
    // SIGKILL: a hung mongodump may not answer SIGTERM. The run does not wait for its 'close'.
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve(TIMED_OUT);
    }, DUMP_TIME_LIMIT_MS);
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

// EVERY organisation: noticeScanner takes the organisation from the document that triggers a
// notice, and this one is triggered by the whole database. Once a day: the dedupeKey has the day.
async function _notifyFailure(day: string, deps: DailyBackupDeps) {
  const service = Service.getInstance();
  const emailerUrl = service.envConfig.getValues().EMAILER_URL as string;
  const mintToken = (role: ConnectionRole, realmId: string) =>
    service.createServiceToken(role, realmId);
  const realms: any[] = await Collections.Realm.find({}, { _id: 1 }).lean();
  for (const realm of realms) {
    const realmId = String(realm._id);
    await pushNotice(
      {
        realmId,
        code: 'backup-failed',
        message: BACKUP_FAILED_MESSAGE,
        link: '',
        dedupeKey: `backup-failed:${realmId}:${day}`
      },
      emailerUrl,
      mintToken,
      deps
    );
  }
}

export async function writeDailyBackup(
  deps: DailyBackupDeps = {}
): Promise<DailyBackupResult> {
  const dir = deps.dir ?? BACKUP_DIR;
  const now = orgNow();
  const today = now.format('YYYYMMDD');
  let tmp = '';
  let reason: string;
  try {
    const uri = Service.getInstance().envConfig.getValues().MONGO_URL as string;
    const db = new URL(uri).pathname.slice(1);
    const names = await fs.readdir(dir);
    if (names.some((name) => _stampOf(name, db)?.startsWith(today))) {
      return { outcome: 'present' };
    }
    const file = `${db}-${now.format('YYYYMMDDHHmm')}.dump`;
    tmp = path.join(dir, `${file}.tmp`);
    const code = await _runMongodump(deps.spawn ?? spawn, uri, tmp);
    if (code === 0) {
      const { size } = await fs.stat(tmp);
      if (size > MIN_BYTES) {
        await fs.rename(tmp, path.join(dir, file));
        const files = [...names, file].flatMap((name) => {
          const stamp = _stampOf(name, db);
          return stamp ? [{ name, stamp }] : [];
        });
        let removed = 0;
        for (const name of _toRemove(files, now.clone().startOf('month'))) {
          removed += await fs.unlink(path.join(dir, name)).then(
            () => 1,
            () => 0
          );
        }
        const kept = files.length - removed;
        logger.info(
          `daily-backup: wrote ${file} ${size} bytes · kept ${kept} · removed ${removed}`
        );
        return { outcome: 'written', file, size, kept, removed };
      }
      reason = `exit code 0, ${size} bytes`;
    } else {
      reason = code === TIMED_OUT ? TIMED_OUT : `exit code ${code}`;
    }
  } catch (err: any) {
    reason = _className(err);
  }
  if (tmp) await fs.rm(tmp, { force: true }).catch(() => undefined);
  logger.error(`daily-backup: failed: ${reason}`);
  await _notifyFailure(today, deps);
  return { outcome: 'failed' };
}

// Its own gate, beside ownerMonthsWriter's: the organisation's day. A failed day is NOT marked,
// so the next hourly tick tries again (the notice stays once a day). Process memory only.
let lastRunOrgDay: string | null = null;
let running = false;

export async function runDailyBackupOncePerOrgDay(
  deps: DailyBackupDeps = {}
): Promise<DailyBackupResult | null> {
  const day = orgToday().format('YYYY-MM-DD');
  if (lastRunOrgDay === day || running) return null;
  running = true;
  try {
    const result = await writeDailyBackup(deps);
    if (result.outcome !== 'failed') lastRunOrgDay = day;
    return result;
  } finally {
    running = false;
  }
}

export function resetDailyBackupGate(): void {
  lastRunOrgDay = null;
  running = false;
}
