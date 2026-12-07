import { destination } from "../../src/foundation/distance";
import type { Position } from "../../src/foundation/geometry";
import type { NavWarning } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import { NOTIFICATION_ROOT, type PathValue } from "../../src/publish/notifications";
import { readVessel, routeWaypoints, VESSEL_MAX_AGE_MS } from "../../src/publish/vessel";
import {
  EVALUATE_EVERY_MS,
  ROUTE_EVERY_MS,
  startWatch,
  type WatchHost
} from "../../src/publish/watch";
import { answerAt, complete, key, observation, T0 } from "../helpers/make";

/** Plan §7.2: the watch that reads the boat and the route and raises notifications. */

const NM = 1852;
const BUOY: Position = [20, 60];
const PATH = `${NOTIFICATION_ROOT}.${key(1)}`;
const buoy = observation(key(1), {
  geometry: [{ provenance: "source", shape: { type: "Point", coordinates: BUOY } }]
});
const IN_FORCE = answerAt(T0, [complete("a", T0, [buoy])]).warnings;
const WITHDRAWN = answerAt(T0, [complete("a", T0 - 1, [buoy]), complete("a", T0, [])]).warnings;

function position(p: Position, atMs = T0) {
  return { value: { longitude: p[0], latitude: p[1] }, timestamp: toIso(atMs) };
}

function host(overrides: Partial<WatchHost> = {}) {
  const sent: PathValue[] = [];
  const problems: (string | undefined)[] = [];
  const errors: unknown[] = [];
  const self = new Map<string, unknown>([["navigation.position", position(BUOY)]]);
  let warnings: readonly NavWarning[] = IN_FORCE;
  const h: WatchHost = {
    warnings: () => warnings,
    read: (p) => self.get(p),
    course: async () => ({ activeRoute: null }),
    send: (values) => sent.push(...values),
    problem: (text) => problems.push(text),
    onError: (e) => errors.push(e),
    now: () => T0,
    settings: { alertDistanceM: NM, lookAheadS: 1800 },
    ...overrides
  };
  return {
    h,
    sent,
    problems,
    errors,
    self,
    setWarnings: (ws: readonly NavWarning[]) => {
      warnings = ws;
    },
    states: () => sent.filter((v) => v.path === PATH).map((v) => v.value?.state ?? null)
  };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe("readVessel and routeWaypoints", () => {
  test("a missing or old position is a reason, old course and speed are dropped", () => {
    const at = (values: Record<string, unknown>) => (p: string) => values[p];
    expect(readVessel(at({}), T0)).toBe("no vessel position");
    expect(
      readVessel(at({ "navigation.position": position(BUOY, T0 - VESSEL_MAX_AGE_MS - 1) }), T0)
    ).toBe("the vessel position is older than 2 min");
    const old = toIso(T0 - VESSEL_MAX_AGE_MS - 1);
    expect(
      readVessel(
        at({
          "navigation.position": position(BUOY),
          "navigation.courseOverGroundTrue": { value: 1, timestamp: old },
          "navigation.speedOverGround": { value: 3, timestamp: toIso(T0) }
        }),
        T0
      )
    ).toEqual({ position: BUOY, sogMs: 3 });
  });

  test("the route is its waypoints, none, or why it cannot be used", () => {
    expect(routeWaypoints({ activeRoute: null })).toBeUndefined();
    expect(routeWaypoints(undefined)).toBeUndefined();
    expect(
      routeWaypoints({
        activeRoute: {
          waypoints: [
            [20, 60],
            [21, 60]
          ]
        }
      })
    ).toEqual([
      [20, 60],
      [21, 60]
    ]);
    expect(routeWaypoints({ activeRoute: { href: "/x" } })).toBe(
      "the active route gives no waypoints"
    );
    expect(routeWaypoints({ activeRoute: { waypoints: [[20, 600]] } })).toBe(
      "the active route has a waypoint that is not a position"
    );
  });
});

describe("startWatch", () => {
  test("raises at start and clears at stop, with no problem left in the status", async () => {
    const t = host();
    const watch = startWatch(t.h);
    await jest.advanceTimersByTimeAsync(0);
    expect(t.states()).toEqual(["alert"]);
    expect(t.problems.at(-1)).toBeUndefined();
    watch.stop();
    expect(t.states()).toEqual(["alert", null]);
    expect(t.problems.at(-1)).toBeUndefined();
    await jest.advanceTimersByTimeAsync(ROUTE_EVERY_MS * 2);
    expect(t.states()).toEqual(["alert", null]);
  });

  test("evaluates every second and on demand", async () => {
    const t = host();
    const watch = startWatch(t.h);
    t.self.set("navigation.position", position(destination(BUOY, Math.PI, 5 * NM)));
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.states()).toEqual(["alert", "normal"]);
    t.self.set("navigation.position", position(BUOY));
    watch.evaluate();
    expect(t.states()).toEqual(["alert", "normal", "alert"]);
    watch.stop();
  });

  test("without a position, says so and keeps what was raised", async () => {
    const t = host();
    const watch = startWatch(t.h);
    t.self.delete("navigation.position");
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.problems.at(-1)).toBe("notifications not updated: no vessel position");
    expect(t.states()).toEqual(["alert"]);
    watch.stop();
  });

  test("with an old position, says so and keeps what was raised", async () => {
    const t = host();
    const watch = startWatch(t.h);
    t.self.set("navigation.position", position(BUOY, T0 - VESSEL_MAX_AGE_MS - 1));
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.problems.at(-1)).toBe(
      "notifications not updated: the vessel position is older than 2 min"
    );
    expect(t.states()).toEqual(["alert"]);
    watch.stop();
  });

  test("without a position, a warning no longer in force is still cleared", async () => {
    const t = host();
    const watch = startWatch(t.h);
    t.self.delete("navigation.position");
    t.setWarnings(WITHDRAWN);
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.states()).toEqual(["alert", "normal"]);
    watch.stop();
  });

  test("warns from the active route, read at start and every ten seconds", async () => {
    const far = destination(BUOY, Math.PI, 20 * NM);
    const active: { waypoints?: Position[] } = {};
    const t = host({
      course: async () => ({ activeRoute: active.waypoints === undefined ? null : active })
    });
    t.self.set("navigation.position", position(far));
    const watch = startWatch(t.h);
    await jest.advanceTimersByTimeAsync(0);
    expect(t.states()).toEqual([]);
    active.waypoints = [far, destination(BUOY, 0, 5 * NM)];
    await jest.advanceTimersByTimeAsync(ROUTE_EVERY_MS);
    expect(t.states()).toEqual(["warn"]);
    watch.stop();
  });

  test("a server without the Course API is named in the status; the boat is still checked", async () => {
    const t = host({ course: undefined });
    const watch = startWatch(t.h);
    expect(t.problems.at(-1)).toBe("the active route is not checked: the server has no Course API");
    expect(t.states()).toEqual(["alert"]);
    watch.stop();
  });

  test("a route that cannot be read or used is named in the status", async () => {
    let answer: () => Promise<unknown> = () => Promise.reject(new Error("course down"));
    const t = host({ course: () => answer() });
    const watch = startWatch(t.h);
    await jest.advanceTimersByTimeAsync(0);
    expect(t.problems.at(-1)).toBe("the active route could not be read: course down");
    answer = async () => ({ activeRoute: { href: "/r" } });
    await jest.advanceTimersByTimeAsync(ROUTE_EVERY_MS);
    expect(t.problems.at(-1)).toBe(
      "the active route is not checked: the active route gives no waypoints"
    );
    answer = async () => ({ activeRoute: null });
    await jest.advanceTimersByTimeAsync(ROUTE_EVERY_MS);
    expect(t.problems.at(-1)).toBeUndefined();
    expect(t.states()).toEqual(["alert"]);
    watch.stop();
  });

  test("a route read that ends after stop changes nothing", async () => {
    let finish: (v: unknown) => void = () => undefined;
    const t = host({ course: () => new Promise((resolve) => (finish = resolve)) });
    const watch = startWatch(t.h);
    watch.stop();
    const after = t.sent.length;
    finish({ activeRoute: { waypoints: [BUOY] } });
    await jest.advanceTimersByTimeAsync(0);
    expect(t.sent).toHaveLength(after);
    expect(t.problems.at(-1)).toBeUndefined();
  });

  test("an error while evaluating or clearing goes to onError, not out of the timer", async () => {
    let fail = false;
    const t = host({
      send: () => {
        if (fail) {
          throw new Error("bus down");
        }
      }
    });
    const watch = startWatch(t.h);
    fail = true;
    t.self.set("navigation.position", position(destination(BUOY, Math.PI, 5 * NM)));
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    const before = t.errors.length;
    // The unsent normal is tried again each second.
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.errors.length).toBe(before + 1);
    // Stop's clear throws too, and is reported.
    watch.stop();
    expect(t.errors.length).toBe(before + 2);
    expect(new Set(t.errors.map((e) => (e as Error).message))).toEqual(new Set(["bus down"]));
  });
});
