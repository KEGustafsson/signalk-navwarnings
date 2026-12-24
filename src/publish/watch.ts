import type { Position } from "../foundation/geometry";
import type { WarningKey } from "../foundation/key";
import type { NavWarning } from "../foundation/model";
import { Notifier, type PathValue } from "./notifications";
import { relevance, relevanceByLast, type Notice, type RelevanceSettings } from "./relevance";
import { activeRoute, readVessel, routeResourceWaypoints, vesselPosition } from "./vessel";

export const EVALUATE_EVERY_MS = 1000;
export const ROUTE_EVERY_MS = 10_000;
/** A route read with no answer by then is given up and named in the status. */
export const ROUTE_TIMEOUT_MS = 30_000;

export interface WatchHost {
  /** The merged warnings at `nowMs`. */
  warnings(nowMs: number): readonly NavWarning[];
  /** What the server holds at a path of the vessel, as `getSelfPath` gives it. */
  read(path: string): unknown;
  /** The Course API's answer; `undefined` when the server has no Course API. */
  readonly course: (() => Promise<unknown>) | undefined;
  /** A route resource by id; `undefined` when the server has no Resources API. */
  readonly route: ((id: string) => Promise<unknown>) | undefined;
  send(values: PathValue[]): void;
  /** Sends again what an earlier send left owed, if anything; called with every evaluation. */
  retry?(): void;
  /** What keeps notifications from being whole, for the plugin status; `undefined` when nothing. */
  problem(text: string | undefined): void;
  onError(error: unknown): void;
  now(): number;
  readonly settings: RelevanceSettings;
}

export interface Watch {
  /** Evaluates now: on a store change, and every second. */
  evaluate(): void;
  stop(): void;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface RouteState {
  readonly waypoints: Position[] | undefined;
  /** Why the route is not checked, for the status. */
  readonly problem: string | undefined;
  /**
   * The read failed, was given up, or gave a route that cannot be used: it says
   * nothing usable about the route. What went wrong, for the status when the
   * route last read is kept.
   */
  readonly failed?: string;
}

/**
 * The route after a read. A read that failed, or that gave a route that
 * cannot be used, keeps the waypoints last read, so it does not end a `warn`
 * as if the boat were clear of the warning; the status names the failure and
 * says which route is checked. A read that gives no active route ends them. A read
 * of the same route keeps the array of before, whose distances are measured already.
 */
function afterRead(before: RouteState, next: RouteState): RouteState {
  if (sameWaypoints(before.waypoints, next.waypoints)) {
    return { ...next, waypoints: before.waypoints };
  }
  if (next.failed === undefined || before.waypoints === undefined) {
    return next;
  }
  return {
    waypoints: before.waypoints,
    problem: `${next.failed}; the route last read is checked`,
    failed: next.failed
  };
}

function sameWaypoints(a: Position[] | undefined, b: Position[] | undefined): boolean {
  return (
    a !== undefined &&
    a.length === b?.length &&
    a.every((p, i) => p[0] === b[i]?.[0] && p[1] === b[i]?.[1])
  );
}

/** The active route's waypoints, `undefined` for none, or why they cannot be used. */
async function waypoints(host: WatchHost): Promise<Position[] | undefined | string> {
  const active = activeRoute(await host.course?.());
  if (active === undefined || typeof active === "string" || "waypoints" in active) {
    return typeof active === "object" ? active.waypoints : active;
  }
  if (host.route === undefined) {
    return "the active route gives no waypoints and the server has no Resources API";
  }
  return routeResourceWaypoints(await host.route(active.routeId));
}

async function routeState(host: WatchHost): Promise<RouteState> {
  try {
    const found = await waypoints(host);
    return typeof found === "string"
      ? {
          waypoints: undefined,
          problem: `the active route is not checked: ${found}`,
          failed: `the active route read cannot be used: ${found}`
        }
      : { waypoints: found, problem: undefined };
  } catch (e) {
    const problem = `the active route could not be read: ${describe(e)}`;
    return { waypoints: undefined, problem, failed: problem };
  }
}

/** What the server holds at a path of the vessel; one that cannot be read is as one it does not
 *  hold, so the others still count and the notices are judged. */
function readPath(host: WatchHost, path: string): unknown {
  try {
    return host.read(path);
  } catch (e) {
    host.onError(e);
    return undefined;
  }
}

/**
 * Reads the route, one read at a time. A read with no answer within
 * ROUTE_TIMEOUT_MS is given up, named in the status, and a new one started;
 * the answer of a read given up is dropped, so it cannot put back an older route.
 */
function routeReader(host: WatchHost, install: (route: RouteState) => void): () => Promise<void> {
  let lastRead = 0;
  let pending: { ticks: number } | undefined;
  return async () => {
    if (host.course === undefined) {
      return;
    }
    if (pending !== undefined) {
      pending.ticks += 1;
      if (pending.ticks * ROUTE_EVERY_MS < ROUTE_TIMEOUT_MS) {
        return;
      }
      const problem = `the active route could not be read: no answer within ${ROUTE_TIMEOUT_MS / 1000} s`;
      install({ waypoints: undefined, problem, failed: problem });
    }
    const read = ++lastRead;
    pending = { ticks: 0 };
    const next = await routeState(host);
    if (read === lastRead) {
      pending = undefined;
      install(next);
    }
  };
}

/**
 * Raises and clears the warning notifications (plan §7.2). Without a current
 * vessel position the notices of warnings that are no longer in force end, those
 * that had one are judged by the last known position and not cleared, nothing
 * else is raised, and the status says why. A route that cannot be read is named
 * in the status, and the other checks go on.
 */
export function startWatch(
  host: WatchHost,
  notifier: Notifier = new Notifier((values) => host.send(values))
): Watch {
  let route: RouteState = {
    waypoints: undefined,
    problem:
      host.course === undefined
        ? "the active route is not checked: the server has no Course API"
        : undefined
  };
  let stopped = false;

  const evaluate = (): void => {
    try {
      const nowMs = host.now();
      const warnings = host.warnings(nowMs);
      const vessel = readVessel((p) => readPath(host, p), nowMs);
      const problems = [
        ...(typeof vessel === "string" ? [`notifications not updated: ${vessel}`] : []),
        ...(route.problem === undefined ? [] : [route.problem])
      ];
      // The status first: it holds even when sending the notifications fails.
      host.problem(problems.length > 0 ? problems.join("; ") : undefined);
      if (typeof vessel === "string") {
        // No notice of a warning in force ends without a position, also when the warning
        // has lost its shape.
        const inForce = new Set(
          warnings.filter((w) => w.state.status === "inForce").map((w) => w.key)
        );
        // The server may hold a later position than the last one used, though not a current one:
        // the boat may have moved while the plugin was stopped.
        const held = vesselPosition(readPath(host, "navigation.position"));
        if (held !== undefined && String(held) !== String(notifier.last?.position)) {
          notifier.last = { position: held };
        }
        const { last, judged } = notifier;
        const { settings } = host;
        const byLast =
          last === undefined
            ? new Map<WarningKey, Notice>()
            : relevanceByLast(warnings, last, route.waypoints, settings, judged, nowMs);
        notifier.endExcept(inForce, warnings, nowMs, byLast);
      } else {
        notifier.last = vessel;
        notifier.update(
          relevance(warnings, vessel, route.waypoints, host.settings, notifier.raised(), nowMs),
          warnings
        );
      }
    } catch (e) {
      host.onError(e);
    }
    try {
      // What a removal left unsent, after the notices are judged: before, one that changes now
      // would first be sent as it was.
      host.retry?.();
    } catch (e) {
      host.onError(e);
    }
  };

  const readRoute = routeReader(host, (next) => {
    if (!stopped) {
      route = afterRead(route, next);
      evaluate();
    }
  });

  const everySecond = setInterval(evaluate, EVALUATE_EVERY_MS);
  const routeTimer = setInterval(() => void readRoute(), ROUTE_EVERY_MS);
  void readRoute();
  evaluate();

  return {
    evaluate,
    stop: () => {
      stopped = true;
      clearInterval(everySecond);
      clearInterval(routeTimer);
      host.problem(undefined);
      try {
        notifier.clear();
      } catch (e) {
        host.onError(e);
      }
    }
  };
}
