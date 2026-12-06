/** ISO 8601 UTC with a `Z`, as `Date.prototype.toISOString` writes it (plan §4). */
export type IsoTime = string;

export const HOUR_MS = 3_600_000;
export const MINUTE_MS = 60_000;

export function toIso(ms: number): IsoTime {
  return new Date(ms).toISOString();
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Milliseconds since the epoch for an ISO 8601 time that states its offset, or
 * `undefined`. A time without an offset is refused: reading it as local time
 * would shift a warning's validity by the server's time zone.
 */
export function parseIso(value: unknown): number | undefined {
  if (typeof value !== "string" || !ISO.test(value)) {
    return undefined;
  }
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : ms;
}

/** The same instant written as `IsoTime`, or `undefined` when `value` is not one. */
export function normaliseIso(value: unknown): IsoTime | undefined {
  const ms = parseIso(value);
  return ms === undefined ? undefined : toIso(ms);
}
