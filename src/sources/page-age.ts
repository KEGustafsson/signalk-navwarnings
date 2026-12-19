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
