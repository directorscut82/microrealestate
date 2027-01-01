// «Now» and «this month» as the product reads them wherever the clock decides what is written or
// refused: the ORGANISATION's wall clock (services/api/src/utils/orgclock.ts orgNow(), zone
// ORG_TIMEZONE, default Europe/Athens), as a UTC moment. Written here from Intl, not from the
// product's own code. A test that computed «this month» with moment.utc() (the server's clock)
// disagreed with the product from 00:00 to 02:00 (winter) or 03:00 (summer) Athens on every 1st
// (FIRSTDAY, after NEWYEAR, 01/2027).
import moment from 'moment';

export function orgNowUtc() {
  const zone = process.env.ORG_TIMEZONE || 'Europe/Athens';
  const part = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: zone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value])
  );
  return moment.utc(
    `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}:${part.second}Z`
  );
}

// 00:00 of the 1st of the organisation's month, as a UTC moment (a fresh one each call)
export const orgMonthStart = () => orgNowUtc().startOf('month');
