import moment from 'moment';

// Figures and dates as the landlord's screens write them, for texts the server
// composes. Deliberately imports nothing from @microrealestate/common: many api
// tests mock that module without its real exports.

const EL_MONTHS_NOMINATIVE = [
  'Ιανουάριος',
  'Φεβρουάριος',
  'Μάρτιος',
  'Απρίλιος',
  'Μάιος',
  'Ιούνιος',
  'Ιούλιος',
  'Αύγουστος',
  'Σεπτέμβριος',
  'Οκτώβριος',
  'Νοέμβριος',
  'Δεκέμβριος'
];

const EL_MONTHS_ACCUSATIVE = [
  'Ιανουάριο',
  'Φεβρουάριο',
  'Μάρτιο',
  'Απρίλιο',
  'Μάιο',
  'Ιούνιο',
  'Ιούλιο',
  'Αύγουστο',
  'Σεπτέμβριο',
  'Οκτώβριο',
  'Νοέμβριο',
  'Δεκέμβριο'
];

/** «1.500.000,00 €» — the space before € is a no-break space (U+00A0). */
export function euro(n: number): string {
  return new Intl.NumberFormat('el', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2
  }).format(Number(n));
}

/** «1.000,5» — thousands dotted, at most `maxFractionDigits` decimals, none padded. */
export function num(n: number, maxFractionDigits: number): string {
  return new Intl.NumberFormat('el', {
    maximumFractionDigits: maxFractionDigits
  }).format(Number(n));
}

/** «01/03/2026». Dates are stored at UTC midnight, so they are read in UTC. */
export function dmy(d: Date | string | number): string {
  return moment.utc(d).format('DD/MM/YYYY');
}

/** «Ιούλιος 2026» from a YYYYMMDDHH rent term (its first six digits); '' when unreadable. */
export function monthYear(term: number | string): string {
  const m = moment.utc(String(term ?? '').slice(0, 6), 'YYYYMM', true);
  return m.isValid()
    ? `${EL_MONTHS_NOMINATIVE[m.month()]} ${m.format('YYYY')}`
    : '';
}

/** «Οκτώβριο 2026» from a YYYYMMDDHH rent term: the month after «τον»; '' when unreadable. */
export function monthYearAccusative(term: number | string): string {
  const m = moment.utc(String(term ?? '').slice(0, 6), 'YYYYMM', true);
  return m.isValid()
    ? `${EL_MONTHS_ACCUSATIVE[m.month()]} ${m.format('YYYY')}`
    : '';
}
