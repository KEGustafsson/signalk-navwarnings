/** ISO 8601 UTC with a `Z`, as `Date.prototype.toISOString` writes it (plan §4). */
export type IsoTime = string;

export const HOUR_MS = 3_600_000;
export const MINUTE_MS = 60_000;

export function toIso(ms: number): IsoTime {
  return new Date(ms).toISOString();
}

const ISO =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):(\d{2}))$/;

function daysIn(year: number, month: number): number {
  if (month === 2) {
    return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28;
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

/** The first and last instants `toIso` writes with a four-digit year. */
const FIRST_MS = Date.parse("0000-01-01T00:00:00.000Z");
const LAST_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999);

/**
 * Milliseconds since the epoch for an ISO 8601 time that states its offset, or
 * `undefined`. A time without an offset is refused: reading it as local time
 * would shift a warning's validity by the server's time zone. A date that is
 * not in the calendar is refused too: `Date.parse` reads 30 February as 2 March.
 * So is a time whose offset takes it out of the years 0000 to 9999 in UTC:
 * `toIso` would write it in a form this function does not read back.
 */
export function parseIso(value: unknown): number | undefined {
  const m = typeof value === "string" ? ISO.exec(value) : null;
  if (m === null) {
    return undefined;
  }
  const part = (i: number): number => Number(m[i] ?? 0);
  const month = part(2);
  const day = part(3);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysIn(part(1), month) ||
    part(4) > 23 ||
    part(5) > 59 ||
    part(6) > 59 ||
    part(7) > 23 ||
    part(8) > 59
  ) {
    return undefined;
  }
  const ms = Date.parse(value as string);
  return Number.isNaN(ms) || ms < FIRST_MS || ms > LAST_MS ? undefined : ms;
}

/** The same instant written as `IsoTime`, or `undefined` when `value` is not one. */
export function normaliseIso(value: unknown): IsoTime | undefined {
  const ms = parseIso(value);
  return ms === undefined ? undefined : toIso(ms);
}

/** The latest of `times`, by a loop: a spread of a long list overflows the call stack. */
export function latestMs(times: readonly number[]): number | undefined {
  let latest: number | undefined;
  for (const t of times) {
    latest = latest === undefined || t > latest ? t : latest;
  }
  return latest;
}
