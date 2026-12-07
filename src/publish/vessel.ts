import { isPosition, type Position } from "../foundation/geometry";
import type { Vessel } from "./relevance";

/** A position, course or speed older than this is not used for notifications. */
export const VESSEL_MAX_AGE_MS = 2 * 60_000;

interface Node {
  readonly value?: unknown;
  readonly timestamp?: unknown;
}

function node(value: unknown): Node | undefined {
  return typeof value === "object" && value !== null ? (value as Node) : undefined;
}

/**
 * The vessel's position from what the server holds at `navigation.position`,
 * or `undefined` when it holds none or one that is not a position.
 */
export function vesselPosition(held: unknown): Position | undefined {
  const value = node(held)?.value;
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const { longitude, latitude } = value as { longitude?: unknown; latitude?: unknown };
  const position = [longitude, latitude];
  return isPosition(position) ? [position[0], position[1]] : undefined;
}

/** Whether the value's timestamp, if it has one, is older than `VESSEL_MAX_AGE_MS`. */
function stale(held: unknown, nowMs: number): boolean {
  const stamp = node(held)?.timestamp;
  if (typeof stamp !== "string") {
    return false;
  }
  const ms = Date.parse(stamp);
  return Number.isFinite(ms) && nowMs - ms > VESSEL_MAX_AGE_MS;
}

function number(held: unknown, nowMs: number): number | undefined {
  const value = node(held)?.value;
  return typeof value === "number" && Number.isFinite(value) && !stale(held, nowMs)
    ? value
    : undefined;
}

/**
 * The vessel as notifications use it, or why there is none. `read` gives what
 * the server holds at a path. Course and speed are left out when missing or
 * old; then there is no look-ahead, but the position still counts.
 */
export function readVessel(read: (path: string) => unknown, nowMs: number): Vessel | string {
  const held = read("navigation.position");
  const position = vesselPosition(held);
  if (position === undefined) {
    return "no vessel position";
  }
  if (stale(held, nowMs)) {
    return `the vessel position is older than ${VESSEL_MAX_AGE_MS / 60_000} min`;
  }
  const cogRad = number(read("navigation.courseOverGroundTrue"), nowMs);
  const sogMs = number(read("navigation.speedOverGround"), nowMs);
  return {
    position,
    ...(cogRad === undefined ? {} : { cogRad }),
    ...(sogMs === undefined ? {} : { sogMs })
  };
}

/**
 * The active route's waypoints from the Course API's answer, `undefined` when
 * there is no active route, or why the route cannot be used.
 */
export function routeWaypoints(course: unknown): Position[] | undefined | string {
  const active =
    node(course) === undefined ? undefined : (course as { activeRoute?: unknown }).activeRoute;
  if (active === null || active === undefined) {
    return undefined;
  }
  const waypoints = (active as { waypoints?: unknown }).waypoints;
  if (!Array.isArray(waypoints) || waypoints.length === 0) {
    return "the active route gives no waypoints";
  }
  const out: Position[] = [];
  for (const p of waypoints as unknown[]) {
    if (!isPosition(p)) {
      return "the active route has a waypoint that is not a position";
    }
    out.push([p[0], p[1]]);
  }
  return out;
}
