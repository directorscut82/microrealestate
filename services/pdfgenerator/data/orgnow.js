import moment from 'moment';
// Deep path, as the api does (services/api/src/utils/orgclock.ts): the barrel of common stays as it is.
import {
  ORG_ZONE,
  orgWallClock
} from '@microrealestate/common/dist/utils/orgclock.js';

/**
 * «Today» of a document: the ORGANISATION's wall clock in a UTC moment — its year, month, day,
 * hour, minute and second are those of `zone` at the instant `at` (the api's `orgNow`, which
 * `common` cannot offer: it has no moment). The PDF service runs in UTC and the landlord lives
 * in Greece, so in the first two (three, in summer) hours of a day `moment()` is yesterday.
 *
 * For the date a document PRINTS, and the period it is about. An instant (a file's age, a
 * cache key) keeps `Date.now()`.
 */
export function orgNow(at = new Date(), zone = ORG_ZONE) {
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
