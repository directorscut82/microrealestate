/* eslint-env node, jest */
// B1 — a daily backup of the database on the NAS.
//
// Once per organisation day the api has `mongodump` write the whole database into the backup
// folder, under a temporary name, and renames it only when the dump ended with code 0 AND the
// file is larger than 1 KB. A failed run removes its temporary file, prunes nothing and puts
// ONE notice a day in the bell of every organisation. The folder is real (a temporary one);
// only `mongodump` is a stand-in: it writes the archive the job names and ends with a code.
//
// type: module → jest.unstable_mockModule + dynamic import.
import { jest } from '@jest/globals';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as realSleep } from 'node:timers/promises';

const SECRET = 'SECRETPW';
const MONGO_URL = `mongodb://backupuser:${SECRET}@mongo:27017/mredb?authSource=admin`;
// The owner's approved sentence (sheet 4, row 12, 05/12/2026), written out here a second time
// on purpose: the constant in the job must be this, character for character.
const SENTENCE = 'Το αντίγραφο ασφαλείας της βάσης δεν δημιουργήθηκε σήμερα.';

let HOOKS; // per-test faults and settings of the stand-ins
let LOG; // logger lines
let BELL; // the notices inserted, with the unique (realm, dedupeKey) index of the real collection
let TELEGRAM; // what was pushed to Telegram
let DIR; // the backup folder of the test

const runNoticeScans = jest.fn(async () => undefined);
const runOwnerMonthsOncePerOrgDay = jest.fn(async () => null);
const spawnMock = jest.fn();

let BACKUP_FAILED_MESSAGE;
let runDailyBackupOncePerOrgDay;
let writeDailyBackup;
let resetDailyBackupGate;
let startLeaseExpiryCron;
let stopLeaseExpiryCron;

beforeAll(async () => {
  const lines = (level) => (msg) => LOG[level].push(String(msg));
  jest.unstable_mockModule('@microrealestate/common', () => ({
    Collections: {
      Realm: {
        find: () => ({
          lean: async () => {
            if (HOOKS.realmsThrow) throw HOOKS.realmsThrow;
            return HOOKS.realms.map((_id) => ({ _id }));
          }
        })
      },
      Tenant: { find: () => ({ lean: async () => [] }) },
      Property: { find: () => ({ lean: async () => [] }) }
    },
    Service: {
      getInstance: () => ({
        envConfig: {
          getValues: () => ({
            MONGO_URL: HOOKS.mongoUrl,
            EMAILER_URL: 'http://127.0.0.1:9'
          })
        },
        createServiceToken: async () => 'token'
      })
    },
    logger: {
      warn: lines('warn'),
      info: lines('info'),
      error: lines('error')
    }
  }));
  // The default `mongodump` launcher of the hourly tick: never a real process in a test.
  jest.unstable_mockModule('child_process', () => ({
    spawn: spawnMock,
    default: { spawn: spawnMock }
  }));
  jest.unstable_mockModule('../jobs/noticeScanner.js', () => ({
    runNoticeScans
  }));
  jest.unstable_mockModule('../jobs/ownerMonthsWriter.js', () => ({
    runOwnerMonthsOncePerOrgDay,
    resetOwnerMonthsGate: () => undefined
  }));
  ({
    BACKUP_FAILED_MESSAGE,
    runDailyBackupOncePerOrgDay,
    writeDailyBackup,
    resetDailyBackupGate
  } = await import('../jobs/dailyBackup.js'));
  ({ startLeaseExpiryCron, stopLeaseExpiryCron } = await import(
    '../jobs/leaseExpiryScanner.js'
  ));
});

// 23:11 on 28/11/2026 in Athens (UTC+2).
const NOV_28 = '2026-11-28T21:11:00Z';
const ONLY_DATE = [
  'nextTick',
  'queueMicrotask',
  'setImmediate',
  'clearImmediate',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'hrtime',
  'performance'
];
const useClock = (iso) =>
  jest.useFakeTimers({ now: new Date(iso), doNotFake: ONLY_DATE });

beforeEach(() => {
  HOOKS = { mongoUrl: MONGO_URL, realms: ['r1', 'r2'] };
  LOG = { warn: [], info: [], error: [] };
  BELL = [];
  TELEGRAM = [];
  spawnMock.mockReset();
  runNoticeScans.mockClear();
  runOwnerMonthsOncePerOrgDay.mockClear();
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mre-dailybackup-'));
  useClock(NOV_28);
});

afterEach(() => {
  stopLeaseExpiryCron();
  resetDailyBackupGate();
  jest.useRealTimers();
  fs.rmSync(DIR, { recursive: true, force: true });
});

// ── stand-ins ────────────────────────────────────────────────────────────────

// `mongodump`: writes `bytes` bytes to the archive it was given (a temporary name) and ends.
function dumpThat({ code = 0, bytes = 4096, error, throws } = {}) {
  return jest.fn((cmd, args) => {
    if (throws) throw throws;
    const child = new EventEmitter();
    const archive = args
      .find((a) => a.startsWith('--archive='))
      .slice('--archive='.length);
    setImmediate(() => {
      if (error) {
        child.emit('error', error);
        child.emit('close', -2, null); // node reports both when the binary is missing
        return;
      }
      fs.writeFileSync(archive, Buffer.alloc(bytes, 1));
      child.emit('close', code, null);
    });
    return child;
  });
}

// What the notice helpers need: the bell's insert, with the unique index, and Telegram.
const insertNotice = async (doc) => {
  if (
    BELL.some((d) => d.realmId === doc.realmId && d.dedupeKey === doc.dedupeKey)
  ) {
    throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
  }
  BELL.push(doc);
};
const notifyTelegram = async (_url, _mint, realmId, text) => {
  TELEGRAM.push({ realmId, text });
  return { delivered: true, notConfigured: false };
};

const deps = (spawn, extra = {}) => ({
  dir: DIR,
  spawn,
  insertNotice,
  notifyTelegram,
  ...extra
});

const put = (names, bytes = 8) =>
  names.forEach((n) =>
    fs.writeFileSync(path.join(DIR, n), Buffer.alloc(bytes))
  );
const listing = () => fs.readdirSync(DIR).sort();
const everythingLogged = () =>
  [
    ...LOG.info,
    ...LOG.warn,
    ...LOG.error,
    ...BELL.map((d) => JSON.stringify(d)),
    ...TELEGRAM.map((t) => t.text)
  ].join('\n');

// ── the run ──────────────────────────────────────────────────────────────────

describe('one run', () => {
  test("writes today's dump under its final name, and says so in one line", async () => {
    const dump = dumpThat({ bytes: 4096 });
    const result = await writeDailyBackup(deps(dump));
    expect(result).toMatchObject({
      outcome: 'written',
      file: 'mredb-202611282311.dump',
      size: 4096,
      kept: 1,
      removed: 0
    });
    expect(listing()).toEqual(['mredb-202611282311.dump']);
    expect(LOG.info).toEqual([
      'daily-backup: wrote mredb-202611282311.dump 4096 bytes · kept 1 · removed 0'
    ]);
    expect(LOG.error).toEqual([]);
    expect(BELL).toEqual([]);
  });

  test("hands mongodump exactly: the service's MONGO_URL, gzip, the temporary name in the backup folder; no shell, nothing of the child inherited", async () => {
    const dump = dumpThat();
    await writeDailyBackup(deps(dump));
    expect(dump).toHaveBeenCalledTimes(1);
    const [cmd, args, options] = dump.mock.calls[0];
    expect(cmd).toBe('mongodump');
    expect(args).toEqual([
      `--uri=${MONGO_URL}`,
      '--gzip',
      `--archive=${path.join(DIR, 'mredb-202611282311.dump.tmp')}`
    ]);
    // mongodump's own stderr can echo a part of the connection string: all three streams ignored
    expect(options).toEqual({ stdio: 'ignore' });
  });

  test.each([
    ['0 bytes', 0, false],
    ['exactly 1 KB', 1024, false],
    ['1 KB and a byte', 1025, true]
  ])(
    'exit code 0 and a file of %s: the size decides',
    async (_label, bytes, ok) => {
      const result = await writeDailyBackup(deps(dumpThat({ code: 0, bytes })));
      expect(result.outcome).toBe(ok ? 'written' : 'failed');
      expect(listing()).toEqual(ok ? ['mredb-202611282311.dump'] : []);
      expect(BELL).toHaveLength(ok ? 0 : 2);
      if (!ok) {
        expect(LOG.error).toEqual([
          `daily-backup: failed: exit code 0, ${bytes} bytes`
        ]);
      }
    }
  );

  test('the exit code decides too: code 1 with a big file is a failure', async () => {
    const result = await writeDailyBackup(
      deps(dumpThat({ code: 1, bytes: 50000 }))
    );
    expect(result.outcome).toBe('failed');
    expect(listing()).toEqual([]);
    expect(LOG.error).toEqual(['daily-backup: failed: exit code 1']);
  });

  test("the stamp is the organisation's clock: 00:05 on the 1st in Athens is the new day, 22:05 UTC the day before", async () => {
    useClock('2026-11-30T22:05:00Z');
    put(['mredb-202611302355.dump']); // yesterday's, taken at 23:55 in Athens
    const dump = dumpThat();
    await writeDailyBackup(deps(dump));
    expect(dump).toHaveBeenCalledTimes(1);
    expect(listing()).toEqual([
      'mredb-202611302355.dump',
      'mredb-202612010005.dump'
    ]);
  });
});

// ── one dump a day ───────────────────────────────────────────────────────────

describe('one dump a day at most', () => {
  test('a file of today in the folder: nothing is written, nothing is pruned', async () => {
    const old = [];
    for (let d = 1; d <= 20; d++) {
      old.push(`mredb-202609${String(d).padStart(2, '0')}0300.dump`);
    }
    put(['mredb-202611280300.dump', ...old, 'notes.txt']);
    const before = listing();
    const dump = dumpThat();
    const result = await writeDailyBackup(deps(dump));
    expect(result.outcome).toBe('present');
    expect(dump).not.toHaveBeenCalled();
    expect(listing()).toEqual(before);
    expect(LOG.info).toEqual([]);
    expect(BELL).toEqual([]);
  });

  test("only a file of this database and of today's organisation day counts", async () => {
    put([
      'mredb-202611270300.dump', // yesterday's
      'otherdb-202611280300.dump', // another database
      'mredb-20261128.dump', // not a stamp
      'mredb-202611280300.dump.tmp', // a temporary name
      'mredb-202611280300.dump.old'
    ]);
    const dump = dumpThat();
    const result = await writeDailyBackup(deps(dump));
    expect(result.outcome).toBe('written');
    expect(dump).toHaveBeenCalledTimes(1);
  });

  test('two ticks on the same organisation day run once; the next organisation day runs again', async () => {
    const dump = dumpThat();
    expect(await runDailyBackupOncePerOrgDay(deps(dump))).toMatchObject({
      outcome: 'written'
    });
    // 23:59 in Athens is still the 28th
    useClock('2026-11-28T21:59:00Z');
    expect(await runDailyBackupOncePerOrgDay(deps(dump))).toBeNull();
    expect(dump).toHaveBeenCalledTimes(1);
    // 00:05 on the 29th in Athens, still the 28th in UTC
    useClock('2026-11-28T22:05:00Z');
    expect(await runDailyBackupOncePerOrgDay(deps(dump))).toMatchObject({
      outcome: 'written'
    });
    expect(dump).toHaveBeenCalledTimes(2);
    expect(listing()).toEqual([
      'mredb-202611282311.dump',
      'mredb-202611290005.dump'
    ]);
  });

  test('a restart the same day (a gate that is empty again) finds the file and writes nothing', async () => {
    const dump = dumpThat();
    await runDailyBackupOncePerOrgDay(deps(dump));
    resetDailyBackupGate();
    useClock('2026-11-28T21:40:00Z');
    expect(await runDailyBackupOncePerOrgDay(deps(dump))).toMatchObject({
      outcome: 'present'
    });
    expect(dump).toHaveBeenCalledTimes(1);
    expect(listing()).toEqual(['mredb-202611282311.dump']);
  });

  test('a tick while the previous run is still going does nothing', async () => {
    let release;
    const gate = new Promise((r) => (release = r));
    const slow = jest.fn((cmd, args) => {
      const child = new EventEmitter();
      const archive = args[2].slice('--archive='.length);
      gate.then(() => {
        fs.writeFileSync(archive, Buffer.alloc(4096));
        child.emit('close', 0, null);
      });
      return child;
    });
    const first = runDailyBackupOncePerOrgDay(deps(slow));
    await new Promise((r) => setImmediate(r));
    // (without the flag the second run would wait for the same held dump: do not wait for it)
    const second = await Promise.race([
      runDailyBackupOncePerOrgDay(deps(slow)),
      new Promise((r) => setTimeout(() => r('still waiting'), 50))
    ]);
    expect(second).toBeNull();
    release();
    expect(await first).toMatchObject({ outcome: 'written' });
    expect(slow).toHaveBeenCalledTimes(1);
  });
});

// ── retention ────────────────────────────────────────────────────────────────

describe('retention', () => {
  test('a folder of 40 daily files over 8 months and four foreign files: the newest 14 and the newest of each of the last 6 months remain, the foreign files are untouched', async () => {
    const old = [];
    for (const m of ['04', '05', '06', '07', '08', '09', '10', '11']) {
      for (const d of ['03', '09', '15', '21', '27']) {
        old.push(`mredb-2026${m}${d}0300.dump`);
      }
    }
    expect(old).toHaveLength(40);
    const foreign = [
      'notes.txt',
      'mredb.dump',
      'mredb-2026.dump',
      'otherdb-202604030300.dump'
    ];
    put([...old, ...foreign]);

    const result = await writeDailyBackup(deps(dumpThat()));

    expect(listing()).toEqual(
      [
        // the newest 14 (the new file, 5 of November, 5 of October, 3 of September) …
        'mredb-202611282311.dump',
        'mredb-202611270300.dump',
        'mredb-202611210300.dump',
        'mredb-202611150300.dump',
        'mredb-202611090300.dump',
        'mredb-202611030300.dump',
        'mredb-202610270300.dump',
        'mredb-202610210300.dump',
        'mredb-202610150300.dump',
        'mredb-202610090300.dump',
        'mredb-202610030300.dump',
        'mredb-202609270300.dump',
        'mredb-202609210300.dump',
        'mredb-202609150300.dump',
        // … and the newest of each of the other months of the last six
        'mredb-202608270300.dump',
        'mredb-202607270300.dump',
        'mredb-202606270300.dump',
        // not ours: never touched
        'notes.txt',
        'mredb.dump',
        'mredb-2026.dump',
        'otherdb-202604030300.dump'
      ].sort()
    );
    expect(result).toMatchObject({ outcome: 'written', kept: 17, removed: 24 });
    expect(LOG.info).toEqual([
      'daily-backup: wrote mredb-202611282311.dump 4096 bytes · kept 17 · removed 24'
    ]);
  });
});

// ── a failed backup is seen ─────────────────────────────────────────────────

describe('a failed run', () => {
  const OLD = [];
  for (const m of ['05', '06', '07', '08', '09', '10']) {
    for (const d of ['03', '09', '15', '21', '27']) {
      OLD.push(`mredb-2026${m}${d}0300.dump`);
    }
  }
  const FOREIGN = ['notes.txt', 'mredb.dump', 'mredb-2026.dump'];

  test('exit code 1: the temporary file is removed, nothing is renamed, nothing is pruned', async () => {
    put([...OLD, ...FOREIGN]);
    const before = listing();
    const result = await writeDailyBackup(
      deps(dumpThat({ code: 1, bytes: 90000 }))
    );
    expect(result.outcome).toBe('failed');
    expect(listing()).toEqual(before); // no temporary file, no new file, no file gone
    expect(LOG.info).toEqual([]);
    expect(LOG.error).toEqual(['daily-backup: failed: exit code 1']);
  });

  test("the notice reaches every organisation, with the owner's sentence, no link, and a key with the day", async () => {
    expect(BACKUP_FAILED_MESSAGE).toBe(SENTENCE);
    await writeDailyBackup(deps(dumpThat({ code: 1 })));
    expect(BELL).toHaveLength(2);
    expect(BELL.map((d) => d.realmId).sort()).toEqual(['r1', 'r2']);
    for (const doc of BELL) {
      expect(doc).toMatchObject({
        kind: 'notice',
        notice: { code: 'backup-failed', message: SENTENCE, link: '' },
        dedupeKey: `backup-failed:${doc.realmId}:20261128`
      });
    }
    expect(TELEGRAM.map((t) => [t.realmId, t.text]).sort()).toEqual([
      ['r1', SENTENCE],
      ['r2', SENTENCE]
    ]);
  });

  test('once a day: a second failing tick the same day pushes nothing; the next day pushes again', async () => {
    const dump = dumpThat({ code: 1 });
    await runDailyBackupOncePerOrgDay(deps(dump));
    expect(BELL).toHaveLength(2);
    expect(TELEGRAM).toHaveLength(2);

    // an hour later, still the 28th: a failed day is tried again, but says nothing more
    useClock('2026-11-28T21:50:00Z');
    expect(await runDailyBackupOncePerOrgDay(deps(dump))).toMatchObject({
      outcome: 'failed'
    });
    expect(dump).toHaveBeenCalledTimes(2);
    expect(BELL).toHaveLength(2);
    expect(TELEGRAM).toHaveLength(2);

    // the next organisation day
    useClock('2026-11-29T21:11:00Z');
    await runDailyBackupOncePerOrgDay(deps(dump));
    expect(BELL).toHaveLength(4);
    expect(TELEGRAM).toHaveLength(4);
    expect(BELL.map((d) => d.dedupeKey).sort()).toEqual([
      'backup-failed:r1:20261128',
      'backup-failed:r1:20261129',
      'backup-failed:r2:20261128',
      'backup-failed:r2:20261129'
    ]);
  });

  test('a failed day is tried again by the next tick, and a success then ends the day', async () => {
    let calls = 0;
    const flaky = jest.fn((...a) =>
      dumpThat({ code: calls++ === 0 ? 1 : 0 })(...a)
    );
    await runDailyBackupOncePerOrgDay(deps(flaky));
    expect(listing()).toEqual([]);
    useClock('2026-11-28T22:00:00Z');
    expect(await runDailyBackupOncePerOrgDay(deps(flaky))).toMatchObject({
      outcome: 'written'
    });
    expect(await runDailyBackupOncePerOrgDay(deps(flaky))).toBeNull();
    expect(flaky).toHaveBeenCalledTimes(2);
  });

  test('mongodump cannot be started (the binary is missing): a failed run, no temporary file', async () => {
    put(FOREIGN);
    const result = await writeDailyBackup(
      deps(
        dumpThat({
          error: Object.assign(new Error('spawn mongodump ENOENT'), {
            code: 'ENOENT'
          })
        })
      )
    );
    expect(result.outcome).toBe('failed');
    expect(listing().sort()).toEqual([...FOREIGN].sort());
    expect(LOG.error).toEqual(['daily-backup: failed: Error']);
    expect(BELL).toHaveLength(2);
  });

  // ── a dump that does not end: killed at the limit (15 minutes) ──
  // Fake timers for these: the limit and the dump's own end are timers. Waiting for real
  // (not faked) I/O goes through `until`, with the real sleep.
  const MINUTE = 60 * 1000;
  const useFullClock = () => {
    jest.useRealTimers();
    jest.useFakeTimers({
      now: new Date(NOV_28),
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'hrtime',
        'performance'
      ]
    });
  };
  const until = async (condition) => {
    for (let i = 0; i < 400 && !condition(); i++) await realSleep(5);
  };
  const archiveOf = (args) =>
    args.find((a) => a.startsWith('--archive=')).slice('--archive='.length);

  // A process that started, wrote a part of the archive, and stays: until it is killed.
  function hangingDump() {
    const children = [];
    const spawn = jest.fn((cmd, args) => {
      const child = new EventEmitter();
      fs.writeFileSync(archiveOf(args), Buffer.alloc(300));
      child.kill = jest.fn(() => {
        setImmediate(() => child.emit('close', null, 'SIGKILL'));
        return true;
      });
      children.push(child);
      return child;
    });
    return { spawn, children };
  }

  test('a dump that never ends: killed at 15 minutes, its temporary file removed, nothing renamed or pruned, the failure logged and notified once', async () => {
    useFullClock();
    put([...OLD, ...FOREIGN]);
    const before = listing();
    const { spawn, children } = hangingDump();
    let result;
    writeDailyBackup(deps(spawn)).then((r) => (result = r));
    await until(() => spawn.mock.calls.length > 0);
    expect(spawn).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(15 * MINUTE - 1000);
    expect(children[0].kill).not.toHaveBeenCalled();
    expect(result).toBeUndefined();

    await jest.advanceTimersByTimeAsync(1000);
    await until(() => result);
    expect(children[0].kill).toHaveBeenCalledTimes(1);
    expect(children[0].kill).toHaveBeenCalledWith('SIGKILL');
    expect(result).toMatchObject({ outcome: 'failed' });
    expect(listing()).toEqual(before); // no temporary file, no new file, no file gone
    expect(LOG.info).toEqual([]);
    expect(LOG.error).toEqual(['daily-backup: failed: timed out']);
    expect(BELL).toHaveLength(2);
    expect(TELEGRAM).toHaveLength(2);
  });

  test("after a dump that never ended the gate is released: the next tick runs again and writes the day's file", async () => {
    useFullClock();
    const { spawn } = hangingDump();
    let first;
    runDailyBackupOncePerOrgDay(deps(spawn)).then((r) => (first = r));
    await until(() => spawn.mock.calls.length > 0);
    await jest.advanceTimersByTimeAsync(15 * MINUTE);
    await until(() => first);
    expect(first).toMatchObject({ outcome: 'failed' });
    expect(listing()).toEqual([]);

    await jest.advanceTimersByTimeAsync(30 * MINUTE); // a later tick, still the 28th in Athens
    const good = dumpThat();
    expect(await runDailyBackupOncePerOrgDay(deps(good))).toMatchObject({
      outcome: 'written'
    });
    expect(good).toHaveBeenCalledTimes(1);
    expect(listing()).toEqual(['mredb-202611282356.dump']);
    expect(BELL).toHaveLength(2); // the day's notice was said once
  });

  test('a dump that ends at 14 minutes is a success as before, and is not killed', async () => {
    useFullClock();
    let child;
    const slow = jest.fn((cmd, args) => {
      child = new EventEmitter();
      child.kill = jest.fn();
      setTimeout(() => {
        fs.writeFileSync(archiveOf(args), Buffer.alloc(4096));
        child.emit('close', 0, null);
      }, 14 * MINUTE);
      return child;
    });
    let result;
    writeDailyBackup(deps(slow)).then((r) => (result = r));
    await until(() => slow.mock.calls.length > 0);
    await jest.advanceTimersByTimeAsync(14 * MINUTE);
    await until(() => result);
    expect(result).toMatchObject({
      outcome: 'written',
      file: 'mredb-202611282311.dump',
      size: 4096
    });
    expect(listing()).toEqual(['mredb-202611282311.dump']);
    await jest.advanceTimersByTimeAsync(2 * MINUTE);
    expect(child.kill).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0); // the limit's timer is gone with the run
    expect(LOG.error).toEqual([]);
    expect(BELL).toEqual([]);
  });
});

// ── the connection string is never logged ────────────────────────────────────

describe('the connection string stays out of everything the job writes', () => {
  class SpawnBoom extends Error {}
  const leaky = () => {
    const err = new SpawnBoom(`spawn mongodump failed: --uri=${MONGO_URL}`);
    err.spawnargs = [`--uri=${MONGO_URL}`, '--gzip'];
    err.cmd = `mongodump --uri=${MONGO_URL}`;
    return err;
  };

  test.each([
    [
      'an error event whose message holds it',
      () => dumpThat({ error: leaky() })
    ],
    [
      'a launcher that throws, message holding it',
      () => dumpThat({ throws: leaky() })
    ]
  ])('%s: the error line is the class name only', async (_label, make) => {
    const result = await writeDailyBackup(deps(make()));
    expect(result.outcome).toBe('failed');
    expect(LOG.error).toEqual(['daily-backup: failed: SpawnBoom']);
    const all = everythingLogged();
    expect(all).not.toContain(SECRET);
    expect(all).not.toContain('backupuser');
    expect(all).not.toContain(MONGO_URL);
  });

  test('a connection string that cannot even be read: the class name only', async () => {
    HOOKS.mongoUrl = `mongodb://backupuser:${SECRET}@mongo:badport/mredb`;
    const dump = dumpThat();
    const result = await writeDailyBackup(deps(dump));
    expect(result.outcome).toBe('failed');
    expect(dump).not.toHaveBeenCalled();
    expect(LOG.error).toEqual(['daily-backup: failed: TypeError']);
    expect(everythingLogged()).not.toContain(SECRET);
  });

  test('a success does not log it either', async () => {
    await writeDailyBackup(deps(dumpThat()));
    expect(everythingLogged()).not.toContain(SECRET);
  });
});

// ── inside the hourly tick ───────────────────────────────────────────────────

describe('inside the hourly tick', () => {
  const flush = async () => {
    for (let i = 0; i < 100; i++) await Promise.resolve();
  };
  const fromLeadingTick = async () => {
    jest.useRealTimers();
    jest.useFakeTimers({
      now: new Date('2026-11-28T10:00:00Z'),
      doNotFake: [
        'nextTick',
        'queueMicrotask',
        'setImmediate',
        'clearImmediate',
        'hrtime',
        'performance'
      ]
    });
    startLeaseExpiryCron();
    await jest.advanceTimersByTimeAsync(30 * 1000);
    await flush();
  };

  test("a backup that fails, and a notice that cannot be written, do not stop the tick's other jobs", async () => {
    // no readable connection string: the run fails before it touches the folder or a process
    HOOKS.mongoUrl = undefined;
    class RealmBoom extends Error {}
    HOOKS.realmsThrow = new RealmBoom(`database down ${MONGO_URL}`);
    await fromLeadingTick();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(runNoticeScans).toHaveBeenCalledTimes(1);
    expect(runOwnerMonthsOncePerOrgDay).toHaveBeenCalledTimes(1);
    expect(LOG.error).toContain('daily-backup: failed: TypeError');
    expect(LOG.error).toContain(
      'daily-backup: unexpected rejection: RealmBoom'
    );
    expect(everythingLogged()).not.toContain(SECRET);
  });
});
