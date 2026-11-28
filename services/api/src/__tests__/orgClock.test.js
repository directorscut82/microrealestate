/* eslint-env node, jest */
/**
 * «Today» is the ORGANISATION's day (O4a).
 *
 * The api runs in UTC, the landlord lives in Greece: between 00:00 and 02:00 (03:00 in
 * summer) the server's day is yesterday, and on the 1st its month is last month. Two
 * layers give the organisation's day, both held here to the same instants:
 *
 *   - services/common `utils/orgclock.ts`: `orgWallClock(at, zone)` — the wall clock of
 *     the zone as NUMBERS. The shared library has no moment dependency (three images
 *     build it without moment installed), so it can give nothing else.
 *   - services/api `utils/orgclock.ts`: `orgNow(at, zone)` — the same wall clock as a
 *     UTC moment, so `startOf('month')`, `format('YYYYMMDDHH')` and comparisons with
 *     stored UTC-midnight dates and with terms keep working in the UTC calendar the
 *     code already uses; and `orgToday()` / `orgTerm()`.
 *
 * Instants are passed explicitly except where a function takes no argument: those read
 * `new Date()` and are driven by jest's fake clock (Date only), never by the process's
 * own zone, so every case holds under TZ=UTC and TZ=Europe/Athens alike.
 */
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { fileURLToPath, pathToFileURL } from 'url';
import { jest } from '@jest/globals';
import {
  ORG_ZONE,
  orgWallClock
} from '@microrealestate/common/dist/utils/orgclock.js';
import { orgNow, orgToday, orgTerm } from '../utils/orgclock.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const at = (iso) => new Date(iso);

// Only `Date` moves: the managers' promises, timers and next-ticks keep running.
const ALL_BUT_DATE = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout'
];
const setClock = (iso) =>
  jest.useFakeTimers({ now: new Date(iso), doNotFake: ALL_BUT_DATE });

afterEach(() => {
  jest.useRealTimers();
});

const wall = (iso, zone) => orgWallClock(at(iso), zone);
const moment2 = (m) => m.format('DD/MM/YYYY HH:mm');

describe('orgWallClock (shared library) — the wall clock of the zone, as numbers', () => {
  test('30/11/2026 23:59 in Greece is still November', () => {
    expect(wall('2026-11-30T21:59:00Z')).toEqual({
      year: 2026,
      month: 11,
      day: 30,
      hour: 23,
      minute: 59,
      second: 0
    });
  });

  test('six minutes later it is 01/12/2026 00:05 — December, though UTC says 30/11', () => {
    expect(wall('2026-11-30T22:05:00Z')).toEqual({
      year: 2026,
      month: 12,
      day: 1,
      hour: 0,
      minute: 5,
      second: 0
    });
  });

  test('midnight is hour 0, never 24', () => {
    expect(wall('2026-11-30T22:00:00Z')).toMatchObject({
      month: 12,
      day: 1,
      hour: 0,
      minute: 0
    });
  });

  test('seconds are kept', () => {
    expect(wall('2026-11-30T22:05:37Z').second).toBe(37);
  });

  test('summer is UTC+3: 21:30 UTC on 30/06 is 00:30 on 01/07', () => {
    expect(wall('2026-06-30T21:30:00Z')).toEqual({
      year: 2026,
      month: 7,
      day: 1,
      hour: 0,
      minute: 30,
      second: 0
    });
  });

  test('the night the clocks go forward (29/03/2026): 02:59, then 04:00', () => {
    expect(wall('2026-03-29T00:59:00Z')).toMatchObject({
      month: 3,
      day: 29,
      hour: 2,
      minute: 59
    });
    expect(wall('2026-03-29T01:00:00Z')).toMatchObject({
      month: 3,
      day: 29,
      hour: 4,
      minute: 0
    });
  });

  test('the night the clocks go back (25/10/2026): 03:30 twice', () => {
    expect(wall('2026-10-25T00:30:00Z')).toMatchObject({
      month: 10,
      day: 25,
      hour: 3,
      minute: 30
    });
    expect(wall('2026-10-25T01:30:00Z')).toMatchObject({
      month: 10,
      day: 25,
      hour: 3,
      minute: 30
    });
  });

  test('the new year arrives at 22:00 UTC on 31/12', () => {
    expect(wall('2026-12-31T22:05:00Z')).toEqual({
      year: 2027,
      month: 1,
      day: 1,
      hour: 0,
      minute: 5,
      second: 0
    });
  });

  test("zone 'UTC' gives the UTC fields", () => {
    expect(wall('2026-11-30T22:05:00Z', 'UTC')).toEqual({
      year: 2026,
      month: 11,
      day: 30,
      hour: 22,
      minute: 5,
      second: 0
    });
  });

  test('another zone is honoured (Tokyo is UTC+9)', () => {
    expect(wall('2026-11-30T22:05:00Z', 'Asia/Tokyo')).toMatchObject({
      month: 12,
      day: 1,
      hour: 7,
      minute: 5
    });
  });

  test('a zone Intl does not know throws — it never falls back to UTC (twice: nothing is cached)', () => {
    expect(() => wall('2026-11-30T22:05:00Z', 'Mars/Olympus')).toThrow(
      RangeError
    );
    expect(() => wall('2026-11-30T22:05:00Z', 'Mars/Olympus')).toThrow(
      RangeError
    );
  });

  test('with no argument it reads the clock at the moment of the call', () => {
    setClock('2026-11-30T22:05:00Z');
    expect(orgWallClock()).toMatchObject({ month: 12, day: 1, hour: 0 });
    jest.setSystemTime(new Date('2026-12-01T08:00:00Z'));
    expect(orgWallClock()).toMatchObject({ month: 12, day: 1, hour: 10 });
  });

  test('the default zone is ORG_TIMEZONE, else Europe/Athens', () => {
    expect(ORG_ZONE).toBe(process.env.ORG_TIMEZONE || 'Europe/Athens');
  });
});

describe('orgNow (api) — the same wall clock as a UTC moment', () => {
  test('01/12/2026 00:05 at 22:05 UTC on 30/11', () => {
    expect(moment2(orgNow(at('2026-11-30T22:05:00Z')))).toBe(
      '01/12/2026 00:05'
    );
  });

  test('30/11/2026 23:59 one minute earlier', () => {
    expect(moment2(orgNow(at('2026-11-30T21:59:00Z')))).toBe(
      '30/11/2026 23:59'
    );
  });

  test('summer: 01/07/2026 00:30', () => {
    expect(moment2(orgNow(at('2026-06-30T21:30:00Z')))).toBe(
      '01/07/2026 00:30'
    );
  });

  test('the night the clocks go forward: 02:59, then 04:00', () => {
    expect(moment2(orgNow(at('2026-03-29T00:59:00Z')))).toBe(
      '29/03/2026 02:59'
    );
    expect(moment2(orgNow(at('2026-03-29T01:00:00Z')))).toBe(
      '29/03/2026 04:00'
    );
  });

  test('the night the clocks go back: 03:30 twice', () => {
    expect(moment2(orgNow(at('2026-10-25T00:30:00Z')))).toBe(
      '25/10/2026 03:30'
    );
    expect(moment2(orgNow(at('2026-10-25T01:30:00Z')))).toBe(
      '25/10/2026 03:30'
    );
  });

  test('the new year: 01/01/2027, year 2027', () => {
    const m = orgNow(at('2026-12-31T22:05:00Z'));
    expect(moment2(m)).toBe('01/01/2027 00:05');
    expect(m.year()).toBe(2027);
  });

  test("zone 'UTC' gives the UTC fields", () => {
    expect(moment2(orgNow(at('2026-11-30T22:05:00Z'), 'UTC'))).toBe(
      '30/11/2026 22:05'
    );
  });

  test('a zone Intl does not know throws', () => {
    expect(() => orgNow(at('2026-11-30T22:05:00Z'), 'Mars/Olympus')).toThrow(
      RangeError
    );
  });

  test('the result is a UTC moment whose instant IS the wall clock read as UTC', () => {
    const m = orgNow(at('2026-11-30T22:05:00Z'));
    expect(m.isUTC()).toBe(true);
    expect(m.toDate().toISOString()).toBe('2026-12-01T00:05:00.000Z');
  });

  test("its startOf('month') formatted YYYYMMDDHH is the rent term", () => {
    const m = orgNow(at('2026-11-30T22:05:00Z'));
    expect(m.startOf('month').format('YYYYMMDDHH')).toBe('2026120100');
    expect(m.isUTC()).toBe(true);
  });

  test('a clone of it stays a UTC moment (the owner-charge window clones it)', () => {
    const m = orgNow(at('2026-11-30T22:05:00Z')).startOf('month');
    const clone = m.clone().subtract(11, 'months');
    expect(clone.isUTC()).toBe(true);
    expect(clone.format('YYYYMMDDHH')).toBe('2026010100');
  });

  test('with no argument it reads the clock at the moment of the call', () => {
    setClock('2026-11-30T22:05:00Z');
    expect(moment2(orgNow())).toBe('01/12/2026 00:05');
    jest.setSystemTime(new Date('2026-12-01T08:00:00Z'));
    expect(moment2(orgNow())).toBe('01/12/2026 10:00');
  });
});

describe('orgToday / orgTerm', () => {
  test('orgToday at 00:05 on the 1st is that day at 00:00, UTC midnight as every typed date is stored', () => {
    setClock('2026-11-30T22:05:00Z');
    const d = orgToday();
    expect(d.isUTC()).toBe(true);
    expect(d.format('DD/MM/YYYY HH:mm:ss')).toBe('01/12/2026 00:00:00');
    expect(d.toDate().toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  test('orgToday keeps no time of day, whatever the hour', () => {
    setClock('2026-12-01T21:59:59Z'); // 23:59:59 in Greece
    expect(orgToday().toDate().toISOString()).toBe('2026-12-01T00:00:00.000Z');
    jest.setSystemTime(new Date('2026-12-01T22:00:00Z')); // midnight: the next day
    expect(orgToday().toDate().toISOString()).toBe('2026-12-02T00:00:00.000Z');
  });

  test('orgTerm is the MONTH — 2026120100 at 00:05 on the 1st, 2026110100 a few minutes before', () => {
    setClock('2026-11-30T22:05:00Z');
    expect(orgTerm()).toBe(2026120100);
    jest.setSystemTime(new Date('2026-11-30T21:59:00Z'));
    expect(orgTerm()).toBe(2026110100);
  });

  test('orgTerm in the middle of a month is the first of that month', () => {
    setClock('2026-11-17T12:00:00Z');
    expect(orgTerm()).toBe(2026110100);
  });

  test('orgTerm at the new year is 2027010100', () => {
    setClock('2026-12-31T22:05:00Z');
    expect(orgTerm()).toBe(2027010100);
  });
});

describe('the shared library stays moment-free', () => {
  // `common` is built without moment installed in three images (authenticator,
  // gateway, resetservice): one `import moment` there breaks `tsc` for all of them,
  // and the lab, which has moment at the root, would not notice.
  const COMMON_SRC = path.resolve(HERE, '../../../common/src');

  const sources = (dir) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return sources(p);
      return /\.(ts|js|cjs|mjs)$/.test(e.name) ? [p] : [];
    });

  test('no file under services/common/src imports or requires moment', () => {
    const files = sources(COMMON_SRC);
    expect(files.length).toBeGreaterThan(10);
    const offenders = files.filter((f) => {
      const src = fs.readFileSync(f, 'utf8');
      return /from\s+['"]moment['"]|require\(\s*['"]moment['"]\s*\)|import\(\s*['"]moment['"]\s*\)/.test(
        src
      );
    });
    expect(offenders).toEqual([]);
  });

  test('the shared helper exports the wall clock and nothing else', () => {
    const src = fs.readFileSync(
      path.join(COMMON_SRC, 'utils/orgclock.ts'),
      'utf8'
    );
    const exported = [
      ...src.matchAll(/^export\s+(?:const|function|type)\s+(\w+)/gm)
    ].map((m) => m[1]);
    expect(exported.sort()).toEqual(['ORG_ZONE', 'WallClock', 'orgWallClock']);
  });
});

describe('the zone of the organisation is checked when the helper is loaded', () => {
  // A fresh process per case: ORG_ZONE is read once, when the module is loaded, and a
  // service whose zone does not exist must die there — before it can serve one request —
  // not on the first call (which on the monthly statement came after the save).
  const HELPER = pathToFileURL(
    path.resolve(HERE, '../../../common/dist/utils/orgclock.js')
  ).href;
  const loadWith = (zone) => {
    const env = { ...process.env };
    delete env.ORG_TIMEZONE;
    if (zone !== undefined) env.ORG_TIMEZONE = zone;
    return spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `const m = await import(${JSON.stringify(HELPER)}); console.log(m.ORG_ZONE);`
      ],
      { env, encoding: 'utf8' }
    );
  };

  test('a zone that does not exist stops the process at import, with the RangeError', () => {
    const r = loadWith('Mars/Olympus');
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('RangeError');
    expect(r.stderr).toContain('Mars/Olympus');
    expect(r.stdout).toBe('');
  });

  test('a zone of only spaces is no zone either', () => {
    expect(loadWith('  ').status).not.toBe(0);
  });

  test.each([
    { label: 'unset', zone: undefined, expected: 'Europe/Athens' },
    { label: 'empty', zone: '', expected: 'Europe/Athens' },
    {
      label: 'Europe/Athens',
      zone: 'Europe/Athens',
      expected: 'Europe/Athens'
    },
    { label: 'Asia/Tokyo', zone: 'Asia/Tokyo', expected: 'Asia/Tokyo' }
  ])('ORG_TIMEZONE $label: the helper loads', ({ zone, expected }) => {
    const r = loadWith(zone);
    expect(r.stderr).toBe('');
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe(expected);
  });
});
