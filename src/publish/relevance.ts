import { destination, pathDistanceM } from "../foundation/distance";
import type { Position } from "../foundation/geometry";
import type { WarningKey } from "../foundation/key";
import type { NavWarning } from "../foundation/model";

/** `alert`: the boat is in it or near it. `warn`: its look-ahead or its active route reaches it. */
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

function nearest(
  paths: readonly Position[][],
  warning: NavWarning,
  within: number,
  areasOnly = false
): number {
  let best = Infinity;
  for (const g of warning.geometry) {
    if (areasOnly && g.shape.type !== "Polygon") {
      continue;
    }
    for (const path of paths) {
      best = Math.min(best, pathDistanceM(path, g.shape, within));
    }
  }
  return best;
}

/** The route as one array for every warning, so its pieces are cut once (see `pathDistanceM`). */
function pathOf(route: readonly Position[] | undefined): Position[] | undefined {
  return route === undefined || route.length === 0 ? undefined : [...route];
}

/**
 * The alert for a boat at `position`, given the notice raised before. Only the
 * warning's areas make the boat inside: a point or line of the same warning
 * near the boat does not, nor does it keep an earlier "inside".
 */
function alert(position: Position, warning: NavWarning, was: Notice | undefined): Notice {
  const wasInside = was?.state === "alert" && was.reason === INSIDE;
  const area = nearest([[position]], warning, INSIDE_KEEP_M, true);
  const inside = area === 0 || (wasInside && area <= INSIDE_KEEP_M);
  // No distance in it: a message that changed with every fix would be sent again each time.
  return { state: "alert", reason: inside ? INSIDE : "near the boat" };
}

/**
 * The notice each warning in force raises for the boat (plan §7.2). Warnings
 * that are cancelled, expired, withdrawn or unlocated raise none. `previous`
 * holds what was raised before: a raised notice is kept with the wider
 * `KEEP_FACTOR` margin. `route` is the active route's waypoints, if any.
 */
export function relevance(
  warnings: readonly NavWarning[],
  vessel: Vessel,
  route: readonly Position[] | undefined,
  settings: RelevanceSettings,
  previous: ReadonlyMap<WarningKey, Notice> = new Map()
): Map<WarningKey, Notice> {
  const raise = settings.alertDistanceM;
  const keep = raise * KEEP_FACTOR;
  const ahead = lookAhead(vessel, settings.lookAheadS);
  const routePath = pathOf(route);
  const out = new Map<WarningKey, Notice>();
  for (const w of warnings) {
    if (w.state.status !== "inForce" || w.geometry.length === 0) {
      continue;
    }
    const was = previous.get(w.key);
    const before = was?.state;
    const here = nearest([[vessel.position]], w, keep);
    if (here <= raise || (before === "alert" && here <= keep)) {
      out.set(w.key, alert(vessel.position, w, was));
      continue;
    }
    const limit = before === undefined ? raise : keep;
    if (ahead !== undefined && nearest([ahead], w, keep) <= limit) {
      out.set(w.key, {
        state: "warn",
        reason: `ahead on the boat's course within ${Math.round(settings.lookAheadS / 60)} min`
      });
      continue;
    }
    if (routePath !== undefined && nearest([routePath], w, keep) <= limit) {
      out.set(w.key, { state: "warn", reason: "on the active route" });
    }
  }
  return out;
}
