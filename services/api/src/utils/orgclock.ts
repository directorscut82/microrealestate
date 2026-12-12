import moment from 'moment';
// Deep path, as `expenserows` is imported: the barrel of common is replaced wholesale by
// `unstable_mockModule` in dozens of suites, and a new export there would break every one.
import {
  ORG_ZONE,
  orgWallClock
} from '@microrealestate/common/dist/utils/orgclock.js';

/**
 * «Now» as the ORGANISATION's wall clock, in a UTC moment: its year, month, day, hour,
 * minute and second are those of `zone` at the instant `at`. `startOf('month')`,
 * `format('YYYYMMDDHH')` and comparisons with stored UTC-midnight dates and with terms keep
 * working in the UTC calendar the code already uses.
 *
 * For CALENDAR decisions only: instants (createdDate, updatedDate, TTLs, durations) keep
 * `new Date()`. Do not clone it with `moment(now)` expecting local time: it stays UTC.
 *
 * Read by: the write paths that decide a month or a day, the dashboard, the overview, the building card,
 * the Rents list, the tenants, the properties and the documents' dates (PDF service). Still the server's
 * clock: four refusals: propertymanager (certificate date x2, type change), rentmanager (payment date).
 */
export function orgNow(
  at: Date = new Date(),
  zone: string = ORG_ZONE
): moment.Moment {
  const wall = orgWallClock(at, zone);
  return moment.utc({
    year: wall.year,
    month: wall.month - 1,
    day: wall.day,
    hour: wall.hour,
    minute: wall.minute,
    second: wall.second
  });
}

/** The organisation's day, at 00:00 — as every typed date is stored (UTC midnight). */
export function orgToday(): moment.Moment {
  return orgNow().startOf('day');
}

/** The organisation's current month as a rent term (YYYYMMDDHH, e.g. 2026120100). */
export function orgTerm(): number {
  return Number(orgNow().startOf('month').format('YYYYMMDDHH'));
}
