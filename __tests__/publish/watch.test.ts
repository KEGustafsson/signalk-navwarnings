import * as distance from "../../src/foundation/distance";
import type { Position } from "../../src/foundation/geometry";
import type { NavWarning } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import { NOTIFICATION_ROOT, type PathValue } from "../../src/publish/notifications";
import { Notifier } from "../../src/publish/notifications";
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

  test("a vessel state that cannot be read is as no position: what is not reported any more ends", async () => {
    // Before: nothing was judged, so the alert of a source switched off stayed.
    const t = host();
    const watch = startWatch(t.h);
    t.h.read = () => {
      throw new Error("no state");
    };
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.states()).toEqual(["alert"]);
    t.setWarnings([]);
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.states()).toEqual(["alert", "normal"]);
    expect(t.problems.at(-1)).toBe("notifications not updated: no vessel position");
    expect(t.errors[0]).toEqual(new Error("no state"));
    watch.stop();
  });

  /** What there is from one second on: the boat (`null`: no position), the warnings listed and
   *  whether a send throws. What is not given stays as it was. */
  interface Change {
    readonly boat?: Position | null;
    /** The position's time is 3 min back: it comes from a receiver whose clock is. */
    readonly behind?: boolean;
    /** The boat makes way on this course, radians, so there is a look-ahead. */
    readonly course?: number;
    readonly warnings?: readonly NavWarning[];
    readonly fails?: boolean;
    /** The plugin stops and starts again in this second, or this many minutes later. */
    readonly restarts?: true | number;
  }
  const from = (second: number) =>
    IN_FORCE.map((w) => ({ ...w, validFrom: toIso(T0 + second * 1000) }));
  const NEAR: Change = { boat: BUOY };
  const LEAVES: Change = { boat: destination(BUOY, 0, 5 * NM) };
  const LOST: Change = { boat: null, fails: false };
  /** `warnings` with their area corrected to a point elsewhere. */
  const corrected = (
    warnings: readonly NavWarning[],
    to: Position = [20, 61]
  ): { warnings: NavWarning[] } => ({
    warnings: warnings.map((w) => ({
      ...w,
      geometry: w.geometry.map((g) => ({ ...g, shape: { type: "Point", coordinates: to } }))
    }))
  });
  const withPart = (warnings: readonly NavWarning[], at: Position): { warnings: NavWarning[] } => ({
    warnings: warnings.map((w) => ({
      ...w,
      geometry: w.geometry.flatMap((g) => [g, { ...g, shape: { type: "Point", coordinates: at } }])
    }))
  });
  const noShape = (warnings: readonly NavWarning[]): Change => ({
    warnings: warnings.map((w) => ({ ...w, geometry: [] }))
  });
  /** Just outside the alert distance, and inside the margin that keeps a notice. */
  const IN_MARGIN = destination(BUOY, 0, 1.05 * NM);
  /** As far beyond `IN_MARGIN`: outside every distance of a boat on the buoy. */
  const FURTHER = destination(BUOY, 0, 2.1 * NM);
  const RING = [0, 1, 2, 0].map((n) => destination(BUOY, (n * 2 * Math.PI) / 3, NM / 4));
  /** The warning gives an area around the buoy too. */
  const AREA_ADDED: Change = {
    warnings: IN_FORCE.map((w) => ({
      ...w,
      geometry: [
        ...w.geometry,
        { provenance: "source", sourceId: "a", shape: { type: "Polygon", coordinates: [RING] } }
      ]
    }))
  };
  const WITHDRAWN_NOW: Change = {
    warnings: from(5).map((w) => ({
      ...w,
      state: { status: "cancelled", reason: "withdrawn", at: toIso(T0) }
    }))
  };
  const NOT_CONFIRMED = { fails: true };

  test.each<[string, Change[], string[]]>([
    [
      "the boat left, not confirmed",
      [{ ...NEAR, warnings: from(2) }, { ...LEAVES, ...NOT_CONFIRMED }, LOST],
      ["warn", "warn"]
    ],
    [
      "the boat left, not confirmed, three seconds before",
      [{ ...NEAR, warnings: from(5) }, { ...LEAVES, ...NOT_CONFIRMED }, LOST],
      ["warn", "warn", "warn"]
    ],
    [
      "the boat left, not confirmed, when it had started by another source",
      [
        { ...NEAR, warnings: IN_FORCE },
        { ...LEAVES, ...NOT_CONFIRMED },
        { ...LOST, warnings: from(5) }
      ],
      ["alert", "warn", "warn"]
    ],
    [
      "the boat left, not confirmed, and came back",
      [{ ...NEAR, warnings: from(5) }, { ...LEAVES, ...NOT_CONFIRMED }, LOST, NEAR, LOST],
      ["warn", "warn", "alert"]
    ],
    // Before: silent, since the start passed once while the boat was clear of it.
    [
      "the boat left, not confirmed, and came back for a start moved later",
      [
        { ...NEAR, warnings: from(2) },
        { ...LEAVES, ...NOT_CONFIRMED },
        LOST,
        { warnings: from(6) },
        NEAR,
        LOST
      ],
      ["warn", "warn", "warn", "alert"]
    ],
    [
      "its shape was gone, not confirmed",
      [
        { ...NEAR, warnings: from(5) },
        { ...noShape(from(5)), ...NOT_CONFIRMED },
        { ...LOST, warnings: from(5) }
      ],
      ["warn", "warn", "alert"]
    ],
    // Before, for these two: silent, since the notice had ended.
    [
      "its shape was gone",
      [{ ...NEAR, warnings: from(5) }, noShape(from(5)), { ...LOST, warnings: from(5) }],
      ["warn", "normal", "warn", "alert"]
    ],
    [
      "its source was off",
      [{ ...NEAR, warnings: from(5) }, { warnings: [] }, { ...LOST, warnings: from(5) }],
      ["warn", "normal", "warn", "alert"]
    ],
    [
      "its shape was gone and is not back",
      [{ ...NEAR, warnings: from(5) }, noShape(from(5)), LOST],
      ["warn", "normal"]
    ],
    // Before: silent, since the stop forgot what the position had given.
    [
      "the plugin had stopped",
      [
        { ...NEAR, warnings: from(5) },
        { ...LOST, restarts: true }
      ],
      ["warn", "removed", "warn", "alert"]
    ],
    // Before, for these two: silent, since its end had made the position's notice forgotten.
    [
      "it was withdrawn and listed again",
      [{ ...NEAR, warnings: from(5) }, WITHDRAWN_NOW, { ...LOST, warnings: from(5) }],
      ["warn", "normal", "warn", "alert"]
    ],
    [
      "it was withdrawn and listed again, all without a position",
      [{ ...NEAR, warnings: from(5) }, LOST, WITHDRAWN_NOW, { warnings: from(5) }],
      ["warn", "normal", "warn", "alert"]
    ],
    [
      "it was withdrawn, and one with its key is elsewhere",
      [{ ...NEAR, warnings: from(5) }, WITHDRAWN_NOW, { ...LOST, ...corrected(from(5)) }],
      ["warn", "normal"]
    ],
    // Before: an alert, by where the boat was before the stop.
    [
      "the boat sailed while the plugin was stopped, to an old position",
      [
        { ...NEAR, warnings: from(5) },
        { ...LEAVES, restarts: 3 }
      ],
      ["warn", "removed"]
    ],
    [
      "the plugin was stopped until the position was old, and the boat had stayed in the margin",
      [{ ...NEAR, warnings: IN_FORCE }, { boat: IN_MARGIN }, { restarts: 3 }],
      ["alert", "removed", "alert"]
    ],
    [
      "its shape was gone and its text changed, and both were back with the position, in the margin",
      [
        { ...NEAR, warnings: from(5) },
        {
          ...LOST,
          warnings: from(5).map((w) => ({ ...w, geometry: [], text: { en: "CORRECTED" } }))
        },
        { boat: IN_MARGIN, warnings: from(5) }
      ],
      ["warn", "warn", "warn", "alert"]
    ],
    // Before: silent, since the position read again had made the margin count no more.
    [
      "its source was off while the position was read again, in the margin",
      [
        { ...NEAR, warnings: from(6) },
        { boat: IN_MARGIN },
        { warnings: [] },
        LOST,
        { warnings: from(6) }
      ],
      ["warn", "normal", "warn", "alert"]
    ],
    // Before: an alert at the start, with the margin of the area it had before.
    [
      "its area was corrected to just outside the alert distance while the position was known",
      [{ ...NEAR, warnings: from(5) }, corrected(from(5), IN_MARGIN), LOST],
      ["warn", "normal"]
    ],
    // Before: an alert at the start, with the margin that the other area had given both.
    [
      "an area just outside the alert distance was added, and then the first removed",
      [
        { ...NEAR, warnings: from(5) },
        withPart(from(5), IN_MARGIN),
        corrected(from(5), IN_MARGIN),
        LOST
      ],
      ["warn", "normal"]
    ],
    [
      "the plugin was stopped until the position was old, and the boat had been heading for it",
      [
        { boat: destination(BUOY, Math.PI, 3 * NM), course: 0, warnings: IN_FORCE },
        { restarts: 3 }
      ],
      ["warn", "removed", "warn"]
    ],
    ["a warning near the last known position is listed", [NEAR, LOST, { warnings: IN_FORCE }], []],
    [
      "old and current positions take turns, in the margin",
      [
        { ...NEAR, warnings: IN_FORCE },
        { boat: IN_MARGIN, behind: true },
        { behind: false },
        { behind: true }
      ],
      ["alert"]
    ],
    [
      "its shape was gone, and was back with the position, in the margin",
      [
        { ...NEAR, warnings: from(5) },
        { ...LOST, ...noShape(from(5)) },
        { boat: IN_MARGIN, warnings: from(5) }
      ],
      ["warn", "alert"]
    ],
    // Before: an alert at the start, with the margin of the area it had before.
    [
      "its area was corrected, and the boat was then just outside it",
      [{ ...NEAR, warnings: from(5) }, LOST, corrected(from(5), FURTHER), { boat: IN_MARGIN }],
      ["warn", "normal"]
    ],
    // Before: silent at the start, since the notice corrected back had the text of the one sent.
    [
      "its area was corrected and back, and the boat was then in the margin",
      [
        { ...NEAR, warnings: IN_FORCE },
        LOST,
        corrected(IN_FORCE, FURTHER),
        corrected(from(7), FURTHER),
        { warnings: from(7) },
        { boat: IN_MARGIN }
      ],
      ["alert", "warn", "warn", "alert"]
    ],
    // Before: one alert, that went on saying the boat is near it.
    [
      "an area around the boat was added to it",
      [{ ...NEAR, warnings: IN_FORCE }, LOST, AREA_ADDED],
      ["alert", "alert"]
    ],
    // Before, for these three: an alert, though the last known position was not near.
    [
      "its area was corrected",
      [{ ...NEAR, warnings: from(5) }, LOST, corrected(from(5))],
      ["warn", "warn"]
    ],
    [
      "its area was corrected when it had started",
      [{ ...NEAR, warnings: IN_FORCE }, LOST, corrected(IN_FORCE)],
      ["alert", "warn"]
    ],
    [
      "the boat left while its source was off",
      [
        { ...NEAR, warnings: from(5) },
        { ...LEAVES, warnings: [] },
        { ...LOST, warnings: from(5) }
      ],
      ["warn", "normal"]
    ],
    // Before, for these three: an alert again, or at the start, with no shape near the boat.
    [
      "its area was corrected and then it had no shape",
      [{ ...NEAR, warnings: IN_FORCE }, LOST, corrected(IN_FORCE), noShape(IN_FORCE)],
      ["alert", "warn"]
    ],
    [
      "only a source that gives it no shape was left",
      [{ ...NEAR, warnings: from(5) }, LOST, noShape(from(5))],
      ["warn", "warn"]
    ],
    [
      "its area was corrected to just outside the alert distance",
      [{ ...NEAR, warnings: from(5) }, LOST, corrected(from(5), IN_MARGIN)],
      ["warn", "warn"]
    ],
    [
      "the boat was last in the margin that keeps a notice",
      [{ ...NEAR, warnings: from(5) }, { boat: IN_MARGIN }, LOST],
      ["warn", "alert"]
    ],
    // Before, for these three: silent, since the margin was lost with a part or with the notice.
    [
      "a distant part of its area was removed, with the boat in the margin",
      [
        { ...NEAR, ...withPart(from(5), [20, 61]) },
        { boat: IN_MARGIN },
        { ...LOST, warnings: from(5) }
      ],
      ["warn", "alert"]
    ],
    [
      "its source was off, with the boat last in the margin",
      [
        { ...NEAR, warnings: from(5) },
        { boat: IN_MARGIN },
        { ...LOST, warnings: [] },
        { warnings: from(5) }
      ],
      ["warn", "normal", "warn", "alert"]
    ],
    [
      "the plugin had stopped, with the boat last in the margin",
      [{ ...NEAR, warnings: from(5) }, { boat: IN_MARGIN }, { ...LOST, restarts: true }],
      ["warn", "removed", "warn", "alert"]
    ],
    // Before: an alert, by the margin of the area it had in between.
    [
      "it was only ahead of the boat, and its area was near the boat in between",
      [
        { boat: IN_MARGIN, course: Math.PI, warnings: from(5) },
        LOST,
        corrected(from(5), IN_MARGIN),
        { warnings: from(5) }
      ],
      ["warn", "warn", "warn", "warn"]
    ],
    [
      "it had started and then had no shape",
      [{ ...NEAR, warnings: IN_FORCE }, LOST, noShape(IN_FORCE)],
      ["alert"]
    ],
    [
      "its area was corrected and corrected back",
      [{ ...NEAR, warnings: from(5) }, LOST, corrected(from(5)), { warnings: from(5) }],
      ["warn", "alert"]
    ]
  ])("what is sent when the position is lost: %s", (_, changes, states) => {
    let second = 0;
    let stoppedMs = 0;
    let is: Change = {};
    const sent: string[] = [];
    const t = host({
      now: () => T0 + second * 1000 + stoppedMs,
      warnings: () => is.warnings ?? [],
      read: (p) => {
        if (is.boat && p === "navigation.position") {
          return position(is.boat, is.behind === true ? T0 - 3 * 60_000 : T0);
        }
        const course: Record<string, number | undefined> = {
          "navigation.courseOverGroundTrue": is.course,
          "navigation.speedOverGround": is.course === undefined ? undefined : 5
        };
        return course[p] === undefined ? undefined : { value: course[p], timestamp: toIso(T0) };
      },
      send: (values) => {
        if (is.fails === true) {
          throw new Error("bus down");
        }
        sent.push(...values.map((v) => v.value?.state ?? "removed"));
      }
    });
    is = { ...changes[0] };
    // The plugin keeps the notifier when it stops.
    const notifier = new Notifier((values) => t.h.send(values));
    let watch = startWatch(t.h, notifier);
    for (second = 1; second <= 7; second += 1) {
      is = { ...is, ...changes[second] };
      const restarts = changes[second]?.restarts;
      if (restarts !== undefined) {
        watch.stop();
        stoppedMs = restarts === true ? 0 : restarts * 60_000;
        watch = startWatch(t.h, notifier);
      } else {
        watch.evaluate();
      }
    }
    // Every send, so that one repeated at each evaluation shows.
    expect(sent).toEqual(states);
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
    expect(t.states()).toEqual(["warn", "normal"]);
    watch.stop();
  });

  test("a warning that starts after the position is lost sounds at its start, once", async () => {
    // Decided on 2026-12-23: the boat may still be where it was last known to be.
    let nowMs = T0;
    const t = host({ now: () => nowMs });
    const starts = toIso(T0 + 3 * EVALUATE_EVERY_MS);
    t.setWarnings(IN_FORCE.map((w) => ({ ...w, validFrom: starts })));
    const step = async () => {
      nowMs += EVALUATE_EVERY_MS;
      await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    };
    const watch = startWatch(t.h);
    t.self.delete("navigation.position");
    await step();
    await step();
    expect(t.states()).toEqual(["warn"]);
    await step();
    await step();
    expect(t.states()).toEqual(["warn", "alert"]);
    expect(t.sent.at(-1)?.value?.method).toEqual(["visual", "sound"]);
    expect(t.problems.at(-1)).toBe("notifications not updated: no vessel position");
    t.self.set("navigation.position", position(BUOY, nowMs));
    await step();
    expect(t.states()).toEqual(["warn", "alert"]);
    t.self.set("navigation.position", position(destination(BUOY, 0, 5 * NM), nowMs));
    await step();
    expect(t.states()).toEqual(["warn", "alert", "normal"]);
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
    expect(t.states()).toEqual(["warn"]);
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
    expect(failing.states()).toEqual(["alert"]);
    b.stop();
  });

  test("a notifier passed in outlives the watch: a later watch ends what an earlier one raised", async () => {
    const t = host();
    const notifier = new Notifier((values) => t.h.send(values));
    startWatch(t.h, notifier).evaluate();
    // The first watch is dropped without a stop; the boat moves away.
    t.self.set("navigation.position", position(destination(BUOY, Math.PI, 5 * NM)));
    const second = startWatch(t.h, notifier);
    expect(t.states()).toEqual(["alert", "normal"]);
    second.stop();
    expect(t.states()).toEqual(["alert", "normal", null]);
    jest.clearAllTimers();
  });

  test("a later watch without a position keeps what an earlier one raised while it is in force", async () => {
    const t = host();
    const notifier = new Notifier((values) => t.h.send(values));
    startWatch(t.h, notifier).evaluate();
    jest.clearAllTimers();
    t.self.delete("navigation.position");
    const second = startWatch(t.h, notifier);
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS * 3);
    expect(t.states()).toEqual(["alert"]);
    expect(t.problems.at(-1)).toBe("notifications not updated: no vessel position");
    t.setWarnings(WITHDRAWN);
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.states()).toEqual(["alert", "normal"]);
    second.stop();
  });

  test("without a position, a notice stays when its warning in force loses its shape", async () => {
    const t = host();
    const watch = startWatch(t.h);
    t.self.delete("navigation.position");
    t.setWarnings(IN_FORCE.map((w) => ({ ...w, geometry: [] })));
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS * 3);
    expect(t.states()).toEqual(["alert"]);
    t.setWarnings(WITHDRAWN);
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    expect(t.states()).toEqual(["alert", "normal"]);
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
      "the active route is not checked: the active route gives neither waypoints nor a route resource"
    );
    answer = async () => ({ activeRoute: null });
    await jest.advanceTimersByTimeAsync(ROUTE_EVERY_MS);
    expect(t.problems.at(-1)).toBeUndefined();
    expect(t.states()).toEqual(["alert"]);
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

  test("every evaluation retries what is owed, and one whose retry fails still sets the status", async () => {
    let retries = 0;
    let fail = true;
    const t = host({
      retry: () => {
        retries += 1;
        if (fail) {
          throw new Error("bus down");
        }
      }
    });
    const watch = startWatch(t.h);
    t.self.delete("navigation.position");
    await jest.advanceTimersByTimeAsync(2 * EVALUATE_EVERY_MS);
    fail = false;
    await jest.advanceTimersByTimeAsync(EVALUATE_EVERY_MS);
    watch.stop();
    // Each evaluation retried; each while it failed was reported, and evaluation went on.
    expect([
      retries >= 4,
      t.errors.length,
      new Set(t.errors.map((e) => (e as Error).message)),
      t.problems.filter((p) => p?.startsWith("notifications not updated")).length >= 2
    ]).toEqual([true, retries - 1, new Set(["bus down"]), true]);
  });

  test("a notice whose end was refused before the position was lost stays when another ends", () => {
    // Before: the removal took it from the server and nothing sent it again.
    const tree = new Map<string, string | undefined>();
    let down = false;
    const own = new OwnValues(
      { deltaCache: { removeSource: () => tree.clear() } },
      (values) => {
        if (down) {
          throw new Error("bus down");
        }
        values.forEach((v) => tree.set(v.path, v.value?.state));
      },
      () => undefined
    );
    const t = host({ send: (values) => own.update(values), retry: () => own.retry() });
    const second = observation(key(2), { geometry: buoy.geometry });
    t.setWarnings(answerAt(T0, [complete("a", T0, [buoy, second])]).warnings);
    const watch = startWatch(t.h);
    down = true;
    t.self.set("navigation.position", position(destination(BUOY, 0, 5 * NM)));
    watch.evaluate();
    down = false;
    t.self.delete("navigation.position");
    t.setWarnings(IN_FORCE);
    watch.evaluate();
    watch.evaluate();
    expect([...tree]).toEqual([[PATH, "alert"]]);
    watch.stop();
  });

  describe("what a removal left unsent", () => {
    const at = (n: number) => observation(key(n), { geometry: buoy.geometry });
    const later = { ...buoy, validFrom: toIso(T0 + 3_600_000) };

    /**
     * Alerts of warning 1 (source a, and b when `both`), 2 and 3 (source c). 2 ends and the others are not sent again
     * after its removal, then the position is lost. Gives the watch, what it sends from then on
     * and how to refuse a send or switch source a off.
     */
    function owing(both = false) {
      const out: string[] = [];
      let refuses: (values: readonly PathValue[]) => boolean = () => false;
      let off = false;
      const own = new OwnValues(
        { deltaCache: { removeSource: () => undefined } },
        (values) => {
          if (refuses(values)) {
            throw new Error("bus down");
          }
          for (const { path, value } of values) {
            out.push(`${path.slice(-6)} ${value?.state} ${value?.data?.sources[0]?.sourceId}`);
          }
          // Until it is set again: what follows the end of 2 is refused.
          if (values.some((v) => v.value?.state === "normal")) {
            refuses = () => true;
          }
        },
        () => undefined
      );
      const t = host({
        send: (values) => own.update(values),
        retry: () => own.retry((id) => !off || id !== "a")
      });
      type Listed = (typeof buoy)[];
      const list = (a: Listed, c: Listed, b: Listed = []) =>
        t.setWarnings(
          answerAt(T0, [complete("a", T0, a), complete("b", T0, b), complete("c", T0, c)]).warnings
        );
      list([buoy], [at(2), at(3)], both ? [buoy] : []);
      const watch = startWatch(t.h);
      t.self.delete("navigation.position");
      list([buoy], [at(3)], both ? [buoy] : []);
      watch.evaluate();
      jest.clearAllTimers();
      out.length = 0;
      return {
        t,
        watch,
        list,
        refuse: (when: typeof refuses) => {
          refuses = when;
        },
        /** Source a is switched off; b gives warning 1, for a later start unless it did before. */
        switchOff: () => {
          off = true;
          list([], [at(3)], [both ? buoy : later]);
        },
        said: () => [...new Set(out)].sort()
      };
    }

    test("is sent, but not one of a source switched off since", () => {
      const o = owing();
      o.refuse(() => false);
      o.switchOff();
      o.watch.evaluate();
      expect(o.said()).toEqual(["1-2026 warn b", "3-2026 alert c"]);
    });

    test("comes back when a newer notice is refused, without one of a source switched off", () => {
      const o = owing();
      o.refuse((values) => values.some((v) => v.value?.state === "warn"));
      o.switchOff();
      o.watch.evaluate();
      expect(o.said()).toEqual(["3-2026 alert c"]);
    });

    test("comes back when the evaluation fails, without one of a source switched off", () => {
      const o = owing();
      o.refuse(() => false);
      o.switchOff();
      o.t.h.warnings = () => {
        throw new Error("no store");
      };
      o.watch.evaluate();
      expect(o.said()).toEqual(["3-2026 alert c"]);
    });

    test("comes back as its other source gives it when the vessel's state cannot be read", () => {
      // Before: nothing was judged, and the notice that names source a was rightly not sent again.
      const o = owing(true);
      o.refuse(() => false);
      o.switchOff();
      o.t.h.read = () => {
        throw new Error("no state");
      };
      o.watch.evaluate();
      expect(o.said()).toEqual(["1-2026 alert b", "3-2026 alert c"]);
    });

    test("comes back on its own when it is refused together with the end of another", () => {
      // Before: a notice refused once was left out of the retry.
      const o = owing();
      o.t.self.set("navigation.position", position(destination(BUOY, 0, 5 * NM)));
      o.watch.evaluate();
      o.t.self.delete("navigation.position");
      o.refuse((values) => values.some((v) => v.value?.state === "normal"));
      o.list([buoy], []);
      o.watch.evaluate();
      expect(o.said()).toContain("1-2026 alert a");
    });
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
