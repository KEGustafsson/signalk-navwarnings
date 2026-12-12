/**
 * What a number counts or measures (plan §5): the units read after a number and the numbers
 * written with each. residue.ts asks these so an amount, a time or a date beside a position is
 * not unread text.
 */

const HHMM = String.raw`(?:[01]\d|2[0-4]):?[0-5]\d`;
const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
/**
 * What a number counts or measures, and the numbers written with it. After its
 * unit a number is no part of a position. Degrees and minutes written as
 * positions are, `020-08.00`, `5531.25`, `016 23`, `07.5`, `019004`, fit none.
 */
const MEASURES: readonly (readonly [unit: RegExp, number: RegExp])[] = [
  // Distance, depth, speed, bearing, frequency: up to five digits with no 0 before
  // them, three or fewer with one or two decimals, or a bearing of three digits.
  [
    /^(?:NM|MN|NAUTICAL|MILES?|M|METRES?|METERS?|KM|CABLES?|CBLS?|FT|FEET|FATHOMS?|YARDS?|KTS?|KN|KNOTS?|DEG|DEGS|DEGREES?|HZ|KHZ|MHZ)$/,
    /^(?:[1-9]\d{0,4}|0|(?:[1-9]\d{0,2}|0)[.,]\d{1,2}|\d{3})$/
  ],
  // A clock time, a span of them, or a date-time group.
  [/^(?:UTC|Z|LT|GMT)$/, new RegExp(`^(?:${HHMM}(?:-${HHMM})?|${DAY}${HHMM})$`)],
  // A length of time, or a clock time before `HRS`.
  [/^(?:H|HRS?|HOURS?|MINS?|MINUTES?|DAYS?)$/, new RegExp(`^(?:[1-9]\\d{0,2}|${HHMM})$`)],
  // A day of a month, or a span of days.
  [/^(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)$/, new RegExp(`^${DAY}(?:[-/]${DAY})?$`)]
];
export const MONTH = MEASURES[3]?.[0] ?? /^$/;

/** Whether `number` is written as a number before the unit `unit` is. */
export function measures(number: string, unit: string): boolean {
  return MEASURES.some(([units, numbers]) => units.test(unit) && numbers.test(number));
}

/**
 * Whether `word` ends in figures, as degrees or minutes do: a run of digits and
 * letters O (`0O5`) with a digit in it, then perhaps a minute or degree mark.
 * Read back from the end once, so a long run of figures costs its length.
 */
export function endsInFigures(word: string): boolean {
  let at = word.length - 1;
  if (at >= 0 && "'′°".includes(word.charAt(at))) {
    at -= 1;
  }
  for (; at >= 0; at -= 1) {
    const c = word.charAt(at);
    if (c >= "0" && c <= "9") {
      return true;
    }
    if (c !== "O") {
      return false;
    }
  }
  return false;
}

/** Whether `word` is a unit a number is written before. */
export function isUnit(word: string): boolean {
  return MEASURES.some(([units]) => units.test(word));
}
