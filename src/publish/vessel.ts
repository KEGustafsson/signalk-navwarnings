import { isPosition, type Position } from "../foundation/geometry";
import type { Vessel } from "./relevance";

/** A position older than this is not current. A course or speed this much older than the position
 *  does not count (plan §7.2). */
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

/** When the value was taken, `atMs` when it does not say. */
function takenMs(held: unknown, atMs: number): number {
  const stamp = node(held)?.timestamp;
  const ms = typeof stamp === "string" ? Date.parse(stamp) : NaN;
  return Number.isNaN(ms) ? atMs : ms;
}

/** Whether the value was taken more than `VESSEL_MAX_AGE_MS` before `atMs`. */
function stale(held: unknown, atMs: number): boolean {
  return atMs - takenMs(held, atMs) > VESSEL_MAX_AGE_MS;
}

function number(held: unknown, atMs: number): number | undefined {
  const value = node(held)?.value;
  return typeof value === "number" && Number.isFinite(value) && !stale(held, atMs)
    ? value
    : undefined;
}

/**
 * The vessel as the server holds it, however old its position, and why that is not current. `read`
 * gives what the server holds at a path. Course and speed are left out when missing or old when the
 * position was taken; then there is no look-ahead, but the position still counts.
 */
export function readVessel(
  read: (path: string) => unknown,
  nowMs: number
): { readonly vessel?: Vessel; readonly problem?: string } {
  const held = read("navigation.position");
  const position = vesselPosition(held);
  if (position === undefined) {
    return { problem: "no vessel position" };
  }
  // A position can have GPS time. When the clock is behind it, a course with the clock's time is not old.
  const atMs = Math.min(takenMs(held, nowMs), nowMs);
  const cogRad = number(read("navigation.courseOverGroundTrue"), atMs);
  const sogMs = number(read("navigation.speedOverGround"), atMs);
  return {
    vessel: {
      position,
      ...(cogRad === undefined ? {} : { cogRad }),
      ...(sogMs === undefined ? {} : { sogMs })
    },
    ...(stale(held, nowMs) && {
      problem: `the vessel position is older than ${VESSEL_MAX_AGE_MS / 60_000} min`
    })
  };
}

function positions(value: unknown, what: string): Position[] | string {
  if (!Array.isArray(value) || value.length === 0) {
    return `${what} gives no waypoints`;
  }
  const out: Position[] = [];
  for (const p of value as unknown[]) {
    if (!isPosition(p)) {
      return `${what} has a waypoint that is not a position`;
    }
    out.push([p[0], p[1]]);
  }
  return out;
}

/** What the Course API says of the active route. */
export type ActiveRoute =
  /** No route is active. */
  | undefined
  /** The waypoints, when the Course API gives them. */
  | { readonly waypoints: Position[] }
  /** The id of the route resource to read them from. */
  | { readonly routeId: string }
  /** Why the route cannot be used. */
  | string;

/** The id in a route resource link such as `/resources/routes/<id>`. */
function routeIdOf(href: unknown): string | undefined {
  if (typeof href !== "string") {
    return undefined;
  }
  const id = /\/resources\/routes\/([^/?#]+)$/.exec(href)?.[1];
  return id === undefined ? undefined : decodeURIComponent(id);
}

/**
 * The active route from the Course API's answer. signalk-server 2.38 gives only
 * the route's `href`; without `waypoints` the route resource is read.
 */
export function activeRoute(course: unknown): ActiveRoute {
  const active =
    node(course) === undefined ? undefined : (course as { activeRoute?: unknown }).activeRoute;
  if (active === null || active === undefined) {
    return undefined;
  }
  const { waypoints, href } = active as { waypoints?: unknown; href?: unknown };
  if (waypoints !== undefined) {
    const found = positions(waypoints, "the active route");
    return typeof found === "string" ? found : { waypoints: found };
  }
  const routeId = routeIdOf(href);
  return routeId === undefined
    ? "the active route gives neither waypoints nor a route resource"
    : { routeId };
}

/** The waypoints of a Signal K route resource: its feature's LineString. */
export function routeResourceWaypoints(resource: unknown): Position[] | string {
  const geometry = (node(resource) as { feature?: { geometry?: unknown } } | undefined)?.feature
    ?.geometry;
  const { type, coordinates } = (node(geometry) ?? {}) as { type?: unknown; coordinates?: unknown };
  if (type !== "LineString") {
    return "the active route's resource has no line";
  }
  return positions(coordinates, "the active route's resource");
}
