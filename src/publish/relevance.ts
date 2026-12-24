import {
  destination,
  preparedDistanceM,
  preparePath,
  type PreparedPath
} from "../foundation/distance";
import type { Position, WarningShape } from "../foundation/geometry";
import type { WarningKey } from "../foundation/key";
import type { NavWarning } from "../foundation/model";
import { parseIso } from "../foundation/time";

/** `alert`: the boat is in it or near it. `warn`: its look-ahead or its active route reaches it, or
 *  the boat is in or near one that starts later. */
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
  /** For a warning that starts later: the notice it raises from its start on. */
  readonly atStart?: Notice;
}

/**
 * A raised notice is kept while the boat is within this multiple of the alert
 * distance, so a boat on the edge does not raise and clear it at every update.
 */
export const KEEP_FACTOR = 1.1;
/** What an alert says of a boat inside an area. */
export const INSIDE = "the boat is inside it";
/**
 * An alert that said the boat is inside goes on saying so while the boat is
 * within this of the area, metres: a boat lying on the edge would otherwise
 * change the message, and sound the alert again, at each fix that crosses it.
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

function nearest(path: PreparedPath, warning: NavWarning, areasOnly = false): number {
  let best = Infinity;
  for (const g of warning.geometry) {
    if (!areasOnly || g.shape.type === "Polygon") {
      best = Math.min(best, preparedDistanceM(path, g.shape));
    }
  }
  return best;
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

function nearestOnRoute(route: RouteDistances, warning: NavWarning): number {
  let best = Infinity;
  for (const { shape } of warning.geometry) {
    let metres = route.distances.get(shape);
    if (metres === undefined) {
      metres = preparedDistanceM(route.path, shape);
      route.distances.set(shape, metres);
    }
    best = Math.min(best, metres);
  }
  return best;
}

/**
 * The alert for a boat at `position`, given the notice raised before. Only the
 * warning's areas make the boat inside: a point or line of the same warning
 * near the boat does not, nor does it keep an earlier "inside".
 */
function alert(position: Position, warning: NavWarning, was: Notice | undefined): Notice {
  const wasInside = was?.state === "alert" && was.reason === INSIDE;
  const area = nearest(preparePath([position], INSIDE_KEEP_M), warning, true);
  const inside = area === 0 || (wasInside && area <= INSIDE_KEEP_M);
  // No distance in it: a message that changed with every fix would be sent again each time.
  return { state: "alert", reason: inside ? INSIDE : "near the boat" };
}

/** What each warning is judged by: the boat, its look-ahead and its route, ready to measure. */
interface Tracks {
  readonly position: Position;
  readonly at: PreparedPath;
  readonly ahead: PreparedPath | undefined;
  readonly route: RouteDistances | undefined;
  readonly raise: number;
  readonly keep: number;
  readonly lookAheadS: number;
}

/**
 * A notice of a warning that starts later: a `warn`, which is shown and does not sound, that says
 * from when. At its start the notice changes to what the boat's position gives, or its last known
 * one.
 */
function before(start: string, notice: Notice): Notice {
  const from = `${start.slice(0, 16).replace("T", " ")} UTC`;
  return { state: "warn", reason: `${notice.reason}, from ${from}`, atStart: notice };
}

function startsLater(
  warning: NavWarning,
  nowMs: number
): warning is NavWarning & { readonly validFrom: string } {
  return warning.validFrom !== undefined && (parseIso(warning.validFrom) ?? 0) > nowMs;
}

/**
 * A notice raised before, for the warning as it is now, when the boat's position is not known.
 * The start is the warning's own, which another source may give differently. Once it has come the
 * notice is the one the boat's last known position gives from then on, so an `alert` sounds: the
 * boat may still be there. One that is not what the position last gave, since the boat was clear
 * of the warning and only its end is not confirmed, does not begin to sound.
 */
export function restated(
  warning: NavWarning,
  notice: Notice,
  nowMs: number,
  judged: boolean
): Notice {
  const fromStart = notice.atStart ?? notice;
  if (startsLater(warning, nowMs)) {
    return before(warning.validFrom, fromStart);
  }
  return notice.state === "warn" && !judged ? { ...fromStart, state: "warn" } : fromStart;
}

/** Whether the boat's position says something of a warning: it is in force and has a shape. */
export function isJudged(warning: NavWarning): boolean {
  return warning.state.status === "inForce" && warning.geometry.length > 0;
}

/** The notice for one warning in force with a shape, given the one raised before. */
function judge(warning: NavWarning, was: Notice | undefined, t: Tracks): Notice | undefined {
  const here = nearest(t.at, warning);
  if (here <= t.raise || (was?.state === "alert" && here <= t.keep)) {
    return alert(t.position, warning, was);
  }
  const limit = was === undefined ? t.raise : t.keep;
  if (t.ahead !== undefined && nearest(t.ahead, warning) <= limit) {
    return {
      state: "warn",
      reason: `ahead on the boat's course within ${Math.round(t.lookAheadS / 60)} min`
    };
  }
  if (t.route !== undefined && nearestOnRoute(t.route, warning) <= limit) {
    return { state: "warn", reason: "on the active route" };
  }
  return undefined;
}

/**
 * The notice each warning in force raises for the boat (plan §7.2). Warnings
 * that are cancelled, expired, withdrawn or unlocated raise none. `previous`
 * holds what was raised before: a raised notice is kept with the wider
 * `KEEP_FACTOR` margin. `route` is the active route's waypoints, if any; give
 * the same array for the same route, and it is measured against each shape once.
 * A warning that starts after `nowMs` raises a `warn` at most, which says when.
 */
export function relevance(
  warnings: readonly NavWarning[],
  vessel: Vessel,
  route: readonly Position[] | undefined,
  settings: RelevanceSettings,
  previous: ReadonlyMap<WarningKey, Notice>,
  nowMs: number
): Map<WarningKey, Notice> {
  const { alertDistanceM: raise, lookAheadS } = settings;
  const keep = raise * KEEP_FACTOR;
  const course = lookAhead(vessel, lookAheadS);
  const tracks: Tracks = {
    position: vessel.position,
    at: preparePath([vessel.position], keep),
    ahead: course === undefined ? undefined : preparePath(course, keep),
    route: route === undefined || route.length === 0 ? undefined : routeDistances(route, keep),
    raise,
    keep,
    lookAheadS
  };
  const out = new Map<WarningKey, Notice>();
  for (const w of warnings) {
    if (!isJudged(w)) {
      continue;
    }
    const was = previous.get(w.key);
    // Judged by where the boat is as after its start, with the same margins.
    const notice = judge(w, was?.atStart ?? was, tracks);
    if (notice !== undefined) {
      out.set(w.key, startsLater(w, nowMs) ? before(w.validFrom, notice) : notice);
    }
  }
  return out;
}
