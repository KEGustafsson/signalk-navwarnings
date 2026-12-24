import * as distance from "../../src/foundation/distance";
import type { Position } from "../../src/foundation/geometry";
import type { NavWarning } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import { NOTIFICATION_ROOT, type PathValue } from "../../src/publish/notifications";
import { OwnValues } from "../../src/publish/own-values";
import {
  activeRoute,
  readVessel,
  routeResourceWaypoints,
  VESSEL_MAX_AGE_MS
} from "../../src/publish/vessel";
import {
  EVALUATE_EVERY_MS,
  ROUTE_EVERY_MS,
  ROUTE_TIMEOUT_MS,
  startWatch,
  type WatchHost
} from "../../src/publish/watch";
import { answerAt, complete, key, observation, T0, emptied } from "../helpers/make";

/** Plan §7.2: the watch that reads the boat and the route and raises notifications. */

const { destination } = distance;

const NM = 1852;
const BUOY: Position = [20, 60];
const PATH = `${NOTIFICATION_ROOT}.${key(1)}`;
const buoy = observation(key(1), {
  geometry: [{ provenance: "source", shape: { type: "Point", coordinates: BUOY } }]
});
const IN_FORCE = answerAt(T0, [complete("a", T0, [buoy])]).warnings;
const WITHDRAWN = answerAt(T0, [complete("a", T0 - 1, [buoy]), ...emptied("a", T0)]).warnings;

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
    route: undefined,
    send: (values) => sent.push(...values),
    boat: { last: undefined },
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
    states: () => sent.filter((v) => v.path === PATH).map((v) => v.value.state)
  };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe("readVessel and routeWaypoints", () => {
  test("a missing or old position has its reason, and an old one counts", () => {
    const at = (p: string) =>
      p === "navigation.position" ? position(BUOY, T0 - VESSEL_MAX_AGE_MS - 1) : undefined;
    expect([readVessel(() => undefined, T0), readVessel(at, T0)]).toEqual([
      { problem: "no vessel position" },
      { vessel: { position: BUOY }, problem: "the vessel position is older than 2 min" }
    ]);
  });

  test("course and speed count unless they are over 2 min older than the position", () => {
    const HOUR = 3_600_000;
    const course = (positionMs: number, takenMs: number) =>
      readVessel(
        (p) =>
          p === "navigation.position"
            ? position(BUOY, positionMs)
            : { value: 1, timestamp: toIso(takenMs) },
        T0
      ).vessel;
    const [counts, not] = [{ position: BUOY, cogRad: 1, sogMs: 1 }, { position: BUOY }];
    // Now, and with an old position: the GPS fell silent, or the clock is ahead of GPS time.
    for (const ms of [T0, T0 - HOUR]) {
      expect(course(ms, ms - VESSEL_MAX_AGE_MS)).toEqual(counts);
      expect(course(ms, ms - VESSEL_MAX_AGE_MS - 1)).toEqual(not);
    }
    // The clock is behind GPS time, which the position has and the course of a VTG sentence has not.
    expect(course(T0 + HOUR, T0)).toEqual(counts);
    expect(course(T0 + HOUR, T0 - VESSEL_MAX_AGE_MS - 1)).toEqual(not);
  });

  test("the active route is its waypoints, its route resource, none, or why it cannot be used", () => {
    expect(activeRoute({ activeRoute: null })).toBeUndefined();
    expect(activeRoute(undefined)).toBeUndefined();
    expect(
      activeRoute({
        activeRoute: {
          waypoints: [
            [20, 60],
            [21, 60]
          ]
        }
      })
    ).toEqual({
      waypoints: [
        [20, 60],
        [21, 60]
      ]
    });
    // As signalk-server 2.38 gives it after a route is activated: no waypoints.
    expect(
      activeRoute({
        activeRoute: {
          href: "/resources/routes/ac3a3b2d-07e8-4f25-92bc-98e7c92f7f1a",
          name: "Home",
          reverse: false,
          pointIndex: 0,
          pointTotal: 3
        }
      })
    ).toEqual({ routeId: "ac3a3b2d-07e8-4f25-92bc-98e7c92f7f1a" });
    expect(activeRoute({ activeRoute: { href: "/x" } })).toBe(
      "the active route gives neither waypoints nor a route resource"
    );
    expect(activeRoute({ activeRoute: { waypoints: [] } })).toBe(
      "the active route gives no waypoints"
    );
    expect(activeRoute({ activeRoute: { waypoints: [[20, 600]] } })).toBe(
      "the active route has a waypoint that is not a position"
    );
  });

  test("a route resource's waypoints are its LineString", () => {
    const line = {
      feature: {
        type: "Feature",
        geometry: {
          type: "LineString",
          coordinates: [
            [20, 60],
            [21, 61]
          ]
        }
      }
    };
    expect(routeResourceWaypoints(line)).toEqual([
      [20, 60],
      [21, 61]
    ]);
    expect(
      routeResourceWaypoints({ feature: { geometry: { type: "Point", coordinates: [20, 60] } } })
    ).toBe("the active route's resource has no line");
    expect(routeResourceWaypoints(undefined)).toBe("the active route's resource has no line");
  });
});

describe("startWatch", () => {
  test("raises at start and clears at stop, with no problem left in the status", async () => {
    const t = host();
    const watch = startWatch(t.h);
    await jest.advanceTimersByTimeAsync(0);
    expect(t.states()).toEqual(["warn"]);
    expect(t.problems.at(-1)).toBeUndefined();
    watch.stop();
    expect(t.states()).toEqual(["warn", "normal"]);
    expect(t.problems.at(-1)).toBeUndefined();
    await jest.advanceTimersByTimeAsync(ROUTE_EVERY_MS * 2);
    expect(t.states()).toEqual(["warn", "normal"]);
  });

  test("evaluates every second and on demand", async () => {
    const t = host();
    const watch = startWatch(t.h);
    t.self.set("navigation.position", position(destination(BUOY, Math.PI, 5 * NM)));
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.states()).toEqual(["warn", "normal"]);
    t.self.set("navigation.position", position(BUOY));
    watch.evaluate();
    expect(t.states()).toEqual(["warn", "normal", "warn"]);
    watch.stop();
  });

  test("without a position, says so and keeps what was raised", async () => {
    const t = host();
    const watch = startWatch(t.h);
    t.self.delete("navigation.position");
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.problems.at(-1)).toBe(
      "notifications use the boat's last known position: no vessel position"
    );
    expect(t.states()).toEqual(["warn"]);
    watch.stop();
  });

  test("with an old position, says so and keeps what was raised", async () => {
    const t = host();
    const watch = startWatch(t.h);
    t.self.set("navigation.position", position(BUOY, T0 - VESSEL_MAX_AGE_MS - 1));
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.problems.at(-1)).toBe(
      "notifications use the boat's last known position: the vessel position is older than 2 min"
    );
    expect(t.states()).toEqual(["warn"]);
    watch.stop();
  });

  test("a vessel state that cannot be read is as no position: what is not reported any more ends", async () => {
    // Before: nothing was judged, so the alert of a source switched off stayed.
    const t = host();
    const watch = startWatch(t.h);
    t.h.read = () => {
      throw new Error("no state");
    };
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.states()).toEqual(["warn"]);
    t.setWarnings([]);
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.states()).toEqual(["warn", "normal"]);
    expect(t.problems.at(-1)).toBe(
      "notifications use the boat's last known position: no vessel position"
    );
    expect(t.errors[0]).toEqual(new Error("no state"));
    watch.stop();
  });

  /** What there is from one second on: the boat (`null`: no position) and the warnings listed. What
   *  is not given stays as it was. */
  interface Change {
    readonly boat?: Position | null;
    /** The boat makes way on this course, radians, so there is a look-ahead. */
    readonly course?: number;
    readonly warnings?: readonly NavWarning[];
    /** The plugin stops and starts again in this second. */
    readonly restarts?: true;
  }
  const from = (second: number) =>
    IN_FORCE.map((w) => ({ ...w, validFrom: toIso(T0 + second * 1000) }));
  const at = (to: Position): Change => ({
    warnings: IN_FORCE.map((w) => ({
      ...w,
      geometry: w.geometry.map((g) => ({ ...g, shape: { type: "Point", coordinates: to } }))
    }))
  });
  const ELSEWHERE: Position = [20, 61];
  const NEAR: Change = { boat: BUOY, warnings: IN_FORCE };
  const CLEAR: Change = { boat: destination(BUOY, 0, 5 * NM), warnings: IN_FORCE };
  const LOST: Change = { boat: null };
  const GONE: Change = { warnings: [] };

  // Decided on 2026-12-24: the boat is where it was last known to be, for every warning.
  test.each<[string, Change[], string[]]>([
    ["it is near a warning", [NEAR, LOST], ["warn"]],
    ["it is clear of all", [CLEAR, LOST], []],
    ["it is heading for one", [{ ...CLEAR, course: Math.PI }, LOST], ["alert"]],
    ["one that it is near starts", [{ boat: BUOY, warnings: from(3) }, LOST], ["alert", "warn"]],
    [
      "one near it is listed",
      [{ boat: BUOY, warnings: [] }, LOST, { warnings: IN_FORCE }],
      ["warn"]
    ],
    ["one is withdrawn", [NEAR, LOST, { warnings: WITHDRAWN }], ["warn", "normal"]],
    [
      "its source is switched off and on",
      [NEAR, LOST, GONE, { warnings: IN_FORCE }],
      ["warn", "normal", "warn"]
    ],
    [
      "one is corrected to elsewhere and back",
      [NEAR, LOST, at(ELSEWHERE), at(BUOY)],
      ["warn", "normal", "warn"]
    ],
    [
      "one loses its position and has it again",
      [NEAR, LOST, { warnings: IN_FORCE.map((w) => ({ ...w, geometry: [] })) }, at(BUOY)],
      ["warn", "normal", "warn"]
    ],
    ["the plugin stops and starts", [NEAR, LOST, { restarts: true }], ["warn", "normal", "warn"]],
    ["it is known again, elsewhere", [NEAR, LOST, { boat: CLEAR.boat ?? null }], ["warn", "normal"]]
  ])("the boat's last known position counts while there is none: %s", (_, changes, states) => {
    let second = 0;
    let is: Change = {};
    const sent: string[] = [];
    const t = host({
      now: () => T0 + second * 1000,
      warnings: () => is.warnings ?? [],
      read: (p) => {
        const values: Record<string, unknown> = {
          ...(is.boat && {
            "navigation.position": position(is.boat),
            "navigation.courseOverGroundTrue": { value: is.course },
            "navigation.speedOverGround": { value: is.course === undefined ? undefined : 5 }
          })
        };
        return values[p];
      },
      send: (values) => sent.push(...values.map((v) => v.value.state))
    });
    is = { ...changes[0] };
    let watch = startWatch(t.h);
    for (second = 1; second <= 5; second += 1) {
      is = { ...is, ...changes[second] };
      if (changes[second]?.restarts === true) {
        watch.stop();
        watch = startWatch(t.h);
      } else {
        watch.evaluate();
      }
    }
    // Every send, so that one repeated at each evaluation shows.
    expect(sent).toEqual(states);
    watch.stop();
  });

  test("a position counts however old it is, while the boat sails and at a start", () => {
    // Before: with the clock ahead of GPS time each position was old, and the boat stayed at the first.
    const t = host();
    const sails = (northNm: number): void => {
      const at = destination(BUOY, 0, northNm * NM);
      t.self.set("navigation.position", position(at, T0 - VESSEL_MAX_AGE_MS - 1));
    };
    sails(5);
    const watch = startWatch(t.h);
    expect(t.states()).toEqual([]);
    sails(0.5);
    watch.evaluate();
    expect(t.states()).toEqual(["warn"]);
    expect(t.problems.at(-1)).toBe(
      "notifications use the boat's last known position: the vessel position is older than 2 min"
    );
    watch.stop();
    sails(5);
    startWatch(t.h).stop();
    expect(t.states()).toEqual(["warn", "normal"]);
  });

  test("before any position is known nothing is raised, and the status says so", async () => {
    const t = host();
    t.self.delete("navigation.position");
    const watch = startWatch(t.h);
    await jest.advanceTimersByTimeAsync(0);
    expect([t.states(), t.problems.at(-1)]).toEqual([[], "no notifications: no vessel position"]);
    watch.stop();
  });

  test("a course that cannot be read leaves the position to judge by", async () => {
    // Before: the position was dropped too, and the alert of a warning the boat had left sounded.
    let nowMs = T0;
    const t = host({ now: () => nowMs });
    t.setWarnings(IN_FORCE.map((w) => ({ ...w, validFrom: toIso(T0 + EVALUATE_EVERY_MS) })));
    const watch = startWatch(t.h);
    const { read } = t.h;
    t.h.read = (p) => {
      if (p !== "navigation.position") {
        throw new Error("no course");
      }
      return read(p);
    };
    nowMs += EVALUATE_EVERY_MS;
    t.self.set("navigation.position", position(destination(BUOY, 0, 5 * NM), nowMs));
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
    expect(t.states()).toEqual(["alert"]);
    watch.stop();
  });

  test("the same route read again is not measured again (plan §10)", async () => {
    const far = destination(BUOY, Math.PI, 20 * NM);
    const t = host({
      // A new array at each read, as the Course API gives it.
      course: async () => ({ activeRoute: { waypoints: [far, destination(BUOY, 0, 5 * NM)] } })
    });
    t.self.set("navigation.position", position(far));
    const prepared = jest.spyOn(distance, "preparePath");
    try {
      const watch = startWatch(t.h);
      await jest.advanceTimersByTimeAsync(5 * ROUTE_EVERY_MS);
      watch.stop();
      expect(prepared.mock.calls.filter(([path]) => path.length > 1)).toHaveLength(1);
    } finally {
      prepared.mockRestore();
    }
  });

  test("reads the route resource when the Course API gives only its href", async () => {
    const far = destination(BUOY, Math.PI, 20 * NM);
    const asked: string[] = [];
    const t = host({
      course: async () => ({
        activeRoute: {
          href: "/resources/routes/r1",
          name: "r",
          reverse: false,
          pointIndex: 0,
          pointTotal: 2
        }
      }),
      route: async (id) => {
        asked.push(id);
        return {
          feature: {
            type: "Feature",
            geometry: { type: "LineString", coordinates: [far, destination(BUOY, 0, 5 * NM)] }
          }
        };
      }
    });
    t.self.set("navigation.position", position(far));
    const watch = startWatch(t.h);
    await jest.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(["r1"]);
    expect(t.states()).toEqual(["alert"]);
    expect(t.problems.at(-1)).toBeUndefined();
    watch.stop();
  });

  test("a route resource that cannot be read or has no Resources API is named in the status", async () => {
    const course = async () => ({ activeRoute: { href: "/resources/routes/r1" } });
    const none = host({ course });
    const a = startWatch(none.h);
    await jest.advanceTimersByTimeAsync(0);
    expect(none.problems.at(-1)).toBe(
      "the active route is not checked: the active route gives no waypoints and the server has no Resources API"
    );
    a.stop();
    const failing = host({ course, route: () => Promise.reject(new Error("no such route")) });
    const b = startWatch(failing.h);
    await jest.advanceTimersByTimeAsync(0);
    expect(failing.problems.at(-1)).toBe("the active route could not be read: no such route");
    expect(failing.states()).toEqual(["warn"]);
    b.stop();
  });

  test("a server without the Course API is named in the status; the boat is still checked", async () => {
    const t = host({ course: undefined });
    const watch = startWatch(t.h);
    expect(t.problems.at(-1)).toBe("the active route is not checked: the server has no Course API");
    expect(t.states()).toEqual(["warn"]);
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
      "the active route is not checked: the active route gives neither waypoints nor a route resource"
    );
    answer = async () => ({ activeRoute: null });
    await jest.advanceTimersByTimeAsync(ROUTE_EVERY_MS);
    expect(t.problems.at(-1)).toBeUndefined();
    expect(t.states()).toEqual(["warn"]);
    watch.stop();
  });

  test("one route read at a time; one with no answer is given up, named, and its late answer dropped", async () => {
    const reads: ((v: unknown) => void)[] = [];
    const t = host({ course: () => new Promise((resolve) => reads.push(resolve)) });
    const watch = startWatch(t.h);
    await jest.advanceTimersByTimeAsync(ROUTE_TIMEOUT_MS - 1);
    expect(reads).toHaveLength(1);
    expect(t.problems.at(-1)).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(reads).toHaveLength(2);
    expect(t.problems.at(-1)).toBe("the active route could not be read: no answer within 30 s");
    reads[1]?.({ activeRoute: null });
    await jest.advanceTimersByTimeAsync(0);
    expect(t.problems.at(-1)).toBeUndefined();
    reads[0]?.({ activeRoute: { href: "/r" } });
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.problems.at(-1)).toBeUndefined();
    await jest.advanceTimersByTimeAsync(ROUTE_EVERY_MS);
    expect(reads).toHaveLength(3);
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

  test("a notice that ends takes no other from the server, and sends none again", () => {
    // Before: every one was removed, and those still raised were sent again, with their sound.
    const tree = new Map<string, string>();
    const sent: string[] = [];
    const own = new OwnValues(
      { deltaCache: { removeSource: () => tree.clear() } },
      (values) => {
        for (const { path, value } of values) {
          tree.set(path, value.state);
          sent.push(`${path.slice(-6)} ${value.state}`);
        }
      },
      () => undefined
    );
    const t = host({ send: (values) => own.update(values) });
    const second = observation(key(2), { geometry: buoy.geometry });
    t.setWarnings(answerAt(T0, [complete("a", T0, [buoy, second])]).warnings);
    const watch = startWatch(t.h);
    expect(sent.splice(0)).toEqual(["1-2026 warn", "2-2026 warn"]);
    t.setWarnings(IN_FORCE);
    watch.evaluate();
    watch.evaluate();
    expect(sent.splice(0)).toEqual(["2-2026 normal"]);
    expect(tree.get(PATH)).toBe("warn");
    watch.stop();
    expect(tree.size).toBe(0);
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
    // It is called at each evaluation, for what has not arrived.
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.errors.length).toBe(before + 1);
    // Stop's clear throws too, and is reported.
    watch.stop();
    expect(t.errors.length).toBe(before + 2);
    expect(new Set(t.errors.map((e) => (e as Error).message))).toEqual(new Set(["bus down"]));
  });
});
