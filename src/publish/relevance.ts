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

/**
 * A notice of a warning that starts later: a `warn`, which is shown and does not sound, that says
 * from when. At its start the notice changes to what the boat's position gives, or its last known
 * one.
 */
function before(start: string, notice: Notice): Notice {
  const from = `${start.slice(0, 16).replace("T", " ")} UTC`;
  return { state: "warn", reason: `${notice.reason}, from ${from}`, atStart: notice };
}

export function startsLater(
  warning: NavWarning,
  nowMs: number
): warning is NavWarning & { readonly validFrom: string } {
  return warning.validFrom !== undefined && (parseIso(warning.validFrom) ?? 0) > nowMs;
}

/**
 * A notice raised before, for the warning as it is now, when the boat's position is not known.
 * The start is the warning's own, which another source may give differently. Once it has come the
 * notice is the one the boat's last known position gives from then on, so an `alert` sounds: the
 * boat may still be there.
 */
export function restated(warning: NavWarning, notice: Notice, nowMs: number): Notice {
  const fromStart = notice.atStart ?? notice;
  return startsLater(warning, nowMs) ? before(warning.validFrom, fromStart) : fromStart;
}

/** A notice that may still be shown and that the boat's last known position does not give: without
 *  sound, also at a start to come. */
export function silent(notice: Notice): Notice {
  return { ...(notice.atStart ?? notice), state: "warn" };
}

/** Whether the boat's position says something of a warning: it is in force and has a shape. */
export function isJudged(warning: NavWarning): boolean {
  return warning.state.status === "inForce" && warning.geometry.length > 0;
}

const ON_ROUTE = "on the active route";

/** Whether the boat, `metres` from the shape, is inside it. Only an area has the boat inside: a
 *  point or line near the boat does not. */
function isInside(shape: WarningShape, metres: number, was: Notice | undefined): boolean {
  const wasInside = was?.state === "alert" && was.reason === INSIDE;
  return shape.type === "Polygon" && (metres === 0 || (wasInside && metres <= INSIDE_KEEP_M));
}

/** The notice for one shape of a warning, given the one a position last gave for that shape. */
function judge(shape: WarningShape, was: Notice | undefined, t: Tracks): Notice | undefined {
  const here = preparedDistanceM(t.at, shape);
  if (here <= t.raise || (was?.state === "alert" && here <= t.keep)) {
    // No distance in it: a message that changed with every fix would be sent again each time.
    return { state: "alert", reason: isInside(shape, here, was) ? INSIDE : "near the boat" };
  }
  const limit = was === undefined ? t.raise : t.keep;
  if (t.ahead !== undefined && preparedDistanceM(t.ahead, shape) <= limit) {
    return {
      state: "warn",
      reason: `ahead on the boat's course within ${Math.round(t.lookAheadS / 60)} min`
    };
  }
  if (t.route !== undefined && distanceOnRoute(t.route, shape) <= limit) {
    return { state: "warn", reason: ON_ROUTE };
  }
  return undefined;
}

/** Of the notices its shapes give, a warning has the one that ranks highest. */
function rank(notice: Notice | undefined): number {
  if (notice === undefined) {
    return 0;
  }
  if (notice.state === "alert") {
    return notice.reason === INSIDE ? 4 : 3;
  }
  return notice.reason === ON_ROUTE ? 1 : 2;
}

/** What a position gives a warning: its notice, and what each shape gives, by its text. */
export interface Judged {
  readonly notice: Notice;
  readonly shapes: ReadonlyMap<string, Notice>;
}

/**
 * The notice each warning in force raises for the boat (plan §7.2). Warnings
 * that are cancelled, expired, withdrawn or unlocated raise none. Each shape is
 * judged on its own. `previous` holds what a position last gave: a shape that
 * had a notice keeps it with the wider `KEEP_FACTOR` margin. `route` is the
 * active route's waypoints, if any; give the same array for the same route, and
 * it is measured against each shape once. A warning that starts after `nowMs`
 * raises a `warn` at most, which says when.
 */
export function relevance(
  warnings: readonly NavWarning[],
  vessel: Vessel,
  route: readonly Position[] | undefined,
  settings: RelevanceSettings,
  previous: ReadonlyMap<WarningKey, Judged>,
  nowMs: number
): Map<WarningKey, Judged> {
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
  const out = new Map<WarningKey, Judged>();
  for (const w of warnings.filter(isJudged)) {
    const was = previous.get(w.key)?.shapes;
    const shapes = new Map<string, Notice>();
    let strongest: Notice | undefined;
    for (const { shape } of w.geometry) {
      const notice = judge(shape, was?.get(textOf(shape)), tracks);
      if (notice !== undefined) {
        shapes.set(textOf(shape), notice);
        strongest = rank(notice) > rank(strongest) ? notice : strongest;
      }
    }
    if (strongest !== undefined) {
      // Judged by where the boat is as after its start, with the same margins.
      const notice = startsLater(w, nowMs) ? before(w.validFrom, strongest) : strongest;
      out.set(w.key, { notice, shapes });
    }
  }
  return out;
}

/** A shape as text, to compare it with one that was read again. Shapes do not change. */
function textOf(shape: WarningShape): string {
  let text = TEXTS.get(shape);
  if (text === undefined) {
    text = JSON.stringify(shape);
    TEXTS.set(shape, text);
  }
  return text;
}

const TEXTS = new WeakMap<WarningShape, string>();
