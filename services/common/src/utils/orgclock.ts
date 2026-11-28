/**
 * The wall clock of the ORGANISATION's time zone, as numbers.
 *
 * The api runs in UTC and the landlord lives in Greece: for the first two or three hours of
 * every day the server's calendar day is yesterday, and on the 1st its month is last month.
 * Every place where the clock decides a calendar day, month or year of a stored record takes
 * its «now» from here (the api wraps it as a UTC moment: `services/api/src/utils/orgclock.ts`).
 *
 * `common` has NO moment dependency — three images build it without moment installed — so
 * this gives the fields and nothing else. A zone `Intl` does not know throws (RangeError);
 * it is never replaced by UTC, which would put every date back where it was.
 *
 * For CALENDAR decisions only. Instants (created/updated dates, TTLs, durations) keep
 * `new Date()`.
 */

export const ORG_ZONE = process.env.ORG_TIMEZONE || 'Europe/Athens';

export type WallClock = {
  year: number;
  /** 1–12 */
  month: number;
  day: number;
  /** 0–23: midnight is 0, never 24 */
  hour: number;
  minute: number;
  second: number;
};

// A formatter is costly to build and a zone's never changes: one per zone.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterOf(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

export function orgWallClock(
  at: Date = new Date(),
  zone: string = ORG_ZONE
): WallClock {
  const parts = formatterOf(zone).formatToParts(at);
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value);
  return {
    year: part('year'),
    month: part('month'),
    day: part('day'),
    hour: part('hour'),
    minute: part('minute'),
    second: part('second')
  };
}
