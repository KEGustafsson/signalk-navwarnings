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
 * The active route from the Course API's answer. Signal K 2.38 gives the
 * route's `href` and, not always, its `waypoints`; without them the route
 * resource is read.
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
