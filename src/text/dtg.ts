/** A date-time group as NAVTEX writes it: `DDHHMM UTC MON`, with an optional year (plan §5). */
export interface DateTimeGroup {
  readonly day: number;
  readonly hour: number;
  readonly minute: number;
  /** 1 to 12. */
  readonly month: number;
  /** Four digits, when the text gives a year. */
  readonly year?: number;
  /** True when no zone is written (`282059 JAN 27`): the time may be local anywhere. */
  readonly unzoned?: true;
  readonly start: number;
  readonly end: number;
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
/** The Spanish abbreviations that differ from the English ones (DHN NAVAREA XVI writes `DIC`). */
const SPANISH: Readonly<Record<string, string>> = {
  ENE: "JAN",
  ABR: "APR",
  AGO: "AUG",
  SET: "SEP",
  DIC: "DEC"
};

/**
 * An end time as the cancellations write it (plan §5), wider than `DTG_SOURCE`: the zone `UTC`,
 * `Z` or `GMT` before the month (`122059Z JAN 27`), after the year (`152200 DEC 26 UTC`) or not
 * at all (`282059 JAN 27`), the year glued to the month (`JAN27`), and the Spanish months.
 * Groups: day, hour, minute, zone, month, year, zone.
 */
export const END_SOURCE = String.raw`(?<!\d)(\d{2})(\d{2})(\d{2})(?:[ \t]*(UTC|Z|GMT)(?![A-Z]))?[ \t]*(${[...MONTHS, ...Object.keys(SPANISH)].join("|")})(?:[ \t]*(\d{4}|\d{2})(?!\d))?(?:[ \t]+(UTC|GMT)(?![A-Z]))?(?![\w])`;

/** The end time from a match of a pattern built on `END_SOURCE`, its groups starting at `first`. */
export function endGroupFrom(m: RegExpMatchArray, first: number, start: number): DateTimeGroup {
  const written = m[first + 4] ?? "";
  const month = MONTHS.indexOf(SPANISH[written] ?? written) + 1;
  const year = m[first + 5];
  const zoned = m[first + 3] !== undefined || m[first + 6] !== undefined;
  return {
    day: Number(m[first]),
    hour: Number(m[first + 1]),
    minute: Number(m[first + 2]),
    month,
    ...(year === undefined ? {} : { year: year.length === 2 ? 2000 + Number(year) : Number(year) }),
    ...(zoned ? {} : { unzoned: true as const }),
    start,
    end: start + m[0].length
  };
}

/** Twelve hours: a time with no zone, read at UTC-12, is the latest instant it can mean. */
export const UNZONED_LATE_MS = 12 * 3_600_000;

/** The pattern without flags, to be built into others. Groups: day, hour, minute, month, year. */
export const DTG_SOURCE = String.raw`(?<!\d)(\d{2})(\d{2})(\d{2})[ \t]*UTC[ \t]+(${MONTHS.join("|")})(?:[ \t]+(\d{4}|\d{2}))?(?![\w])`;

/** The group from a match of a pattern built on `DTG_SOURCE`, its groups starting at `first`. */
export function groupFrom(m: RegExpMatchArray, first: number, start: number): DateTimeGroup {
  const year = m[first + 4];
  const whole = m[0];
  return {
    day: Number(m[first]),
    hour: Number(m[first + 1]),
    minute: Number(m[first + 2]),
    month: MONTHS.indexOf(m[first + 3] ?? "") + 1,
    ...(year === undefined ? {} : { year: year.length === 2 ? 2000 + Number(year) : Number(year) }),
    start,
    end: start + whole.length
  };
}

/** Every date-time group in `text`, in order. */
export function readDateTimeGroups(text: string): DateTimeGroup[] {
  return [...text.matchAll(new RegExp(DTG_SOURCE, "g"))].map((m) => groupFrom(m, 1, m.index));
}

/**
 * The group in `year`, or `undefined` when that is not a date in the calendar
 * or the year is outside 0000 to 9999, which an ISO time cannot write (plan §4).
 */
export function dateTimeGroupIn(group: DateTimeGroup, year: number): number | undefined {
  // setUTCFullYear keeps a year under 100 as written; Date.UTC reads 50 as 1950.
  const d = new Date(0);
  d.setUTCFullYear(year, group.month - 1, group.day);
  d.setUTCHours(group.hour, group.minute, 0, 0);
  const ms = d.getTime();
  // A date rolls 31 November over to 1 December; such a group is not a time.
  return year >= 0 &&
    year <= 9999 &&
    group.hour <= 23 &&
    group.minute <= 59 &&
    d.getUTCDate() === group.day &&
    d.getUTCMonth() === group.month - 1
    ? ms
    : undefined;
}

/** A day, for an issue time a little ahead of the clock that reads it. */
export const SLACK_MS = 86_400_000;

/**
 * The group as milliseconds since the epoch, or `undefined` when it is not a
 * date in the calendar. A group without a year takes the year that puts it on
 * the named side of `anchorMs`: an issue time is `before` the read, with a day
 * of slack, and an end time `after` the issue, with none, so an end time is
 * never read as one before the warning was issued. Of several such years, the
 * one nearest `anchorMs`. A year written after an end time that puts it before
 * the issue is a mistyped year or a number that is not a year (`091500 UTC DEC
 * 09 DEC`), and the group is read as if it had none.
 */
export function dateTimeGroupMs(
  group: DateTimeGroup,
  anchorMs: number,
  side: "before" | "after"
): number | undefined {
  if (group.year !== undefined) {
    const written = dateTimeGroupIn(group, group.year);
    if (side === "before" || written === undefined || written >= anchorMs) {
      return written;
    }
  }
  const year = new Date(anchorMs).getUTCFullYear();
  const candidates = [year - 1, year, year + 1]
    .map((y) => dateTimeGroupIn(group, y))
    .filter((ms): ms is number => ms !== undefined)
    .filter((ms) => (side === "before" ? ms <= anchorMs + SLACK_MS : ms >= anchorMs));
  if (candidates.length === 0) {
    return undefined;
  }
  return candidates.reduce((a, b) => (side === "before" ? Math.max(a, b) : Math.min(a, b)));
}
