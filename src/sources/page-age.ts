import { HOUR_MS, toIso } from "../foundation/time";

/**
 * Why a page that states it is as of `stampMs` is no complete list at `nowMs`, or `undefined`
 * (plan §6.1). A page older than `maxAgeMs` is a copy a cache kept, or a page its service no
 * longer updates: the warnings it no longer lists may still be in force, so it withdraws none.
 */
export function pageTooOld(stampMs: number, nowMs: number, maxAgeMs: number): string | undefined {
  return nowMs - stampMs > maxAgeMs
    ? `the page is as of ${toIso(stampMs)}, more than ${maxAgeMs / HOUR_MS} h before the read`
    : undefined;
}

/**
 * The oldest newest item a list read as complete may have, where the page states no time of its
 * own but its service issues a bulletin of the warnings in force every week. Two weeks let one
 * bulletin be missed, as over a holiday.
 */
export const WEEKLY_LIST_MAX_AGE_MS = 14 * 24 * HOUR_MS;

/**
 * Why a list with a weekly bulletin is a stale copy, or `undefined` (plan §6.1): a list is at
 * least as new as the newest item on it, and `times` are those of its items, the bulletin among
 * them. The newest counts, so neither a late bulletin beside a newer warning nor a bulletin with
 * a mistyped year makes a current list old. With no time at all there is nothing to say.
 */
export function weeklyListTooOld(
  times: readonly (number | undefined)[],
  nowMs: number
): string | undefined {
  const newest = times.reduce<number>((a, b) => Math.max(a, b ?? -Infinity), -Infinity);
  return nowMs - newest > WEEKLY_LIST_MAX_AGE_MS && newest !== -Infinity
    ? `the newest item is of ${toIso(newest)}, more than ${WEEKLY_LIST_MAX_AGE_MS / (24 * HOUR_MS)} days before the read`
    : undefined;
}
