import {
  destination,
  preparedDistanceM,
  preparePath,
  type PreparedPath
} from "../foundation/distance";
import type { Position, WarningShape } from "../foundation/geometry";
import type { WarningKey } from "../foundation/key";
import type { NavWarning } from "../foundation/model";

/** `warn`: the boat is in it or near it. `alert`: its look-ahead or its active route reaches it.
 *  Signal K ranks `warn` above `alert`, and a server keeps one that the user acknowledged without
 *  sound until its state ranks higher. */
export type NoticeState = "alert" | "warn";

export interface Vessel {
  readonly position: Position;
  /** Course over ground, true, radians. */
  readonly cogRad?: number;
  /** Speed over ground, m/s. */
  readonly sogMs?: number;
}

export interface RelevanceSettings {
  /** Within this of a warning the boat is near it; also the half-width of the look-ahead and route corridors. */
  readonly alertDistanceM: number;
  /** How far ahead along COG at SOG to look; 0 looks nowhere ahead. */
  readonly lookAheadS: number;
}

export interface Notice {
  readonly state: NoticeState;
  /** What raised it, for the notification's message. */
  readonly reason: string;
}

/**
 * A raised notice is kept while the boat is within this multiple of the alert
 * distance, so a boat on the edge does not raise and clear it at every update.
 */
export const KEEP_FACTOR = 1.1;
/** What a notice says of a boat inside an area. */
export const INSIDE = "the boat is inside it";
/**
 * A notice that said the boat is inside goes on saying so while the boat is
 * within this of an area of the warning, metres: a boat lying on the edge would
 * otherwise change the message, and sound it again, at each fix that crosses it.
 */
export const INSIDE_KEEP_M = 100;
/** Below this speed, m/s, there is no look-ahead: COG means little when the boat is hardly moving. */
export const MIN_LOOK_AHEAD_SOG = 0.25;

/** The look-ahead path: from the boat along COG for the look-ahead time at SOG. */
export function lookAhead(vessel: Vessel, lookAheadS: number): Position[] | undefined {
  const { cogRad, sogMs } = vessel;
  if (
    cogRad === undefined ||
    sogMs === undefined ||
    !Number.isFinite(cogRad) ||
    !Number.isFinite(sogMs) ||
    sogMs < MIN_LOOK_AHEAD_SOG ||
    lookAheadS <= 0
  ) {
    return undefined;
  }
  return [vessel.position, destination(vessel.position, cogRad, sogMs * lookAheadS)];
}

/**
 * The distances from one route to the shapes measured so far. Neither changes, so each is
 * measured once: a route of 4 000 NM against every warning of every source took over a second,
 * and it is asked for every second (plan §10).
 */
interface RouteDistances {
  readonly within: number;
  readonly path: PreparedPath;
  readonly distances: WeakMap<WarningShape, number>;
}

const ROUTES = new WeakMap<readonly Position[], RouteDistances>();

/** `route` as measured before with the same `within`, by the array itself: it is not changed. */
function routeDistances(route: readonly Position[], within: number): RouteDistances {
  const known = ROUTES.get(route);
  if (known?.within === within) {
    return known;
  }
  const made = { within, path: preparePath(route, within), distances: new WeakMap() };
  ROUTES.set(route, made);
  return made;
}

function distanceOnRoute(route: RouteDistances, shape: WarningShape): number {
  let metres = route.distances.get(shape);
  if (metres === undefined) {
    metres = preparedDistanceM(route.path, shape);
    route.distances.set(shape, metres);
  }
  return metres;
}

/** What each shape is judged by: the boat, its look-ahead and its route, ready to measure. */
interface Tracks {
  readonly at: PreparedPath;
  readonly ahead: PreparedPath | undefined;
  readonly route: RouteDistances | undefined;
  readonly raise: number;
  readonly keep: number;
  readonly lookAheadS: number;
}

const ON_ROUTE = "on the active route";

/** Whether the boat, `metres` from the shape, is inside it. Only an area has the boat inside: a
 *  point or line near the boat does not. */
function isInside(shape: WarningShape, metres: number, was: Notice | undefined): boolean {
  const wasInside = was?.reason === INSIDE;
  return shape.type === "Polygon" && (metres === 0 || (wasInside && metres <= INSIDE_KEEP_M));
}

/** The notice for one shape of a warning, given the one the warning shows now. */
function judge(shape: WarningShape, was: Notice | undefined, t: Tracks): Notice | undefined {
  const here = preparedDistanceM(t.at, shape);
  if (here <= t.raise || (was?.state === "warn" && here <= t.keep)) {
    // No distance in it: a message that changed with every fix would be sent again each time.
    return { state: "warn", reason: isInside(shape, here, was) ? INSIDE : "near the boat" };
  }
  const limit = was === undefined ? t.raise : t.keep;
  if (t.ahead !== undefined && preparedDistanceM(t.ahead, shape) <= limit) {
    return {
      state: "alert",
      reason: `ahead on the boat's course within ${Math.round(t.lookAheadS / 60)} min`
    };
  }
  if (t.route !== undefined && distanceOnRoute(t.route, shape) <= limit) {
    return { state: "alert", reason: ON_ROUTE };
  }
  return undefined;
}

/** Of the notices its shapes give, a warning has the one that ranks highest. */
function rank(notice: Notice | undefined): number {
  if (notice === undefined) {
    return 0;
  }
  if (notice.state === "warn") {
    return notice.reason === INSIDE ? 4 : 3;
  }
  return notice.reason === ON_ROUTE ? 1 : 2;
}

/**
 * The notice each warning in force raises for the boat (plan §7.2). Warnings that are cancelled,
 * expired, withdrawn or unlocated raise none. `previous` holds what each shows now: a warning that
 * has a notice keeps it with the wider `KEEP_FACTOR` margin. `route` is the active route's
 * waypoints, if any; give the same array for the same route, and it is measured against each shape
 * once. A warning that has not started is judged as any other.
 */
export function relevance(
  warnings: readonly NavWarning[],
  vessel: Vessel,
  route: readonly Position[] | undefined,
  settings: RelevanceSettings,
  previous: ReadonlyMap<WarningKey, Notice>
): Map<WarningKey, Notice> {
  const { alertDistanceM: raise, lookAheadS } = settings;
  const keep = raise * KEEP_FACTOR;
  const course = lookAhead(vessel, lookAheadS);
  const tracks: Tracks = {
    at: preparePath([vessel.position], keep),
    ahead: course === undefined ? undefined : preparePath(course, keep),
    route: route === undefined || route.length === 0 ? undefined : routeDistances(route, keep),
    raise,
    keep,
    lookAheadS
  };
  const out = new Map<WarningKey, Notice>();
  for (const w of warnings.filter(({ state }) => state.status === "inForce")) {
    const strongest = w.geometry
      .map(({ shape }) => judge(shape, previous.get(w.key), tracks))
      .reduce((a, b) => (rank(b) > rank(a) ? b : a), undefined);
    if (strongest !== undefined) {
      out.set(w.key, strongest);
    }
  }
  return out;
}
