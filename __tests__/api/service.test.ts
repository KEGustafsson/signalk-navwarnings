import fc from "fast-check";
import {
  meetsArea,
  registerService,
  STOPPED_ERROR,
  warningsService,
  WARNINGS_SERVICE,
  type NavWarningsApiV1,
  type ServicePolygon
} from "../../src/api/service";
import type { Position, WarningShape } from "../../src/foundation/geometry";
import { NOT_A_SUBSTITUTE } from "../../src/foundation/ids";
import type { WarningObservation, WarningsAnswer } from "../../src/foundation/model";
import { HOUR_MS, toIso } from "../../src/foundation/time";
import { answerAt, complete, incompleteRead, key, observation, T0, emptied } from "../helpers/make";

/** The warnings service v1 contract (plan §8.1) that signalk-underkeel and signalk-route-planner read. */

function rectangle(west: number, south: number, east: number, north: number): ServicePolygon {
  return {
    type: "Polygon",
    coordinates: [
      [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south]
      ]
    ]
  };
}

const point = (p: Position): WarningShape => ({ type: "Point", coordinates: p });
const at = (shape: WarningShape): Partial<WarningObservation> => ({
  geometry: [{ provenance: "source", shape }]
});

/** The service over a fixed answer; `changed` stands for a store change. */
function serviceOver(answer: () => WarningsAnswer) {
  const storeListeners = new Set<() => void>();
  const errors: unknown[] = [];
  const service = warningsService({
    answer,
    onStoreChange: (listener) => {
      storeListeners.add(listener);
      return () => storeListeners.delete(listener);
    },
    onError: (e) => errors.push(e)
  });
  const changed = (): void => {
    for (const listener of [...storeListeners]) {
      listener();
    }
  };
  return { service, api: service.api, changed, errors, storeListeners };
}

const DAY = { from: new Date(T0), to: new Date(T0 + 24 * HOUR_MS) };
/** Around 20° E 60° N, where the test warnings lie. */
const NEAR = rectangle(19.9, 59.9, 20.1, 60.1);

describe("warnings service v1: area", () => {
  test("a point inside the area is listed, one outside is not", () => {
    const answer = answerAt(T0, [
      complete("a", T0, [
        observation(key(1), at(point([20, 60]))),
        observation(key(2), at(point([25, 60])))
      ])
    ]);
    const { api } = serviceOver(() => answer);
    expect(api.query(NEAR, DAY.from, DAY.to).warnings.map((w) => w.key)).toEqual([key(1)]);
  });

  test("a line that crosses the area with no position in it is listed", () => {
    const line: WarningShape = {
      type: "LineString",
      coordinates: [
        [19, 60],
        [21, 60]
      ]
    };
    expect(meetsArea(NEAR as never, line)).toBe(true);
    const beside: WarningShape = {
      type: "LineString",
      coordinates: [
        [19, 61],
        [21, 61]
      ]
    };
    expect(meetsArea(NEAR as never, beside)).toBe(false);
  });

  test("a polygon around the whole area is listed; one inside a hole of the area is not", () => {
    const around = rectangle(19, 59, 21, 61) as WarningShape;
    expect(meetsArea(NEAR as never, around)).toBe(true);
    const withHole = {
      type: "Polygon",
      coordinates: [
        rectangle(19, 59, 21, 61).coordinates[0],
        rectangle(19.5, 59.5, 20.5, 60.5).coordinates[0]
      ]
    } as never;
    expect(meetsArea(withHole, point([20, 60]))).toBe(false);
    expect(meetsArea(withHole, point([19.2, 59.2]))).toBe(true);
  });

  test("a shape across the antimeridian meets an area on either side of it", () => {
    const line: WarningShape = {
      type: "LineString",
      coordinates: [
        [179.5, 10],
        [-179.5, 10]
      ]
    };
    expect(meetsArea(rectangle(-179.9, 9, -179.8, 11) as never, line)).toBe(true);
    expect(meetsArea(rectangle(179.8, 9, 179.9, 11) as never, line)).toBe(true);
    expect(meetsArea(rectangle(170, 9, 171, 11) as never, line)).toBe(false);
  });

  test("an area 180° of longitude wide or more is matched by its box, never narrowed to a meridian", () => {
    const world = rectangle(-180, -80, 180, 80);
    expect(meetsArea(world as never, point([20, 60]))).toBe(true);
    const answer = answerAt(T0, [complete("a", T0, [observation(key(1), at(point([20, 60])))])]);
    const { api } = serviceOver(() => answer);
    expect(api.query(world, DAY.from, DAY.to).warnings.map((w) => w.key)).toEqual([key(1)]);
    // Wide but not whole: a box test lists what its box meets, more than the area may hold.
    expect(meetsArea(rectangle(-100, 0, 100, 10) as never, point([0, 5]))).toBe(true);
    expect(meetsArea(rectangle(-100, 0, 100, 10) as never, point([0, 20]))).toBe(false);
  });

  test("a narrow area across the antimeridian, whose longitudes span 358°, still meets what is in it", () => {
    const across: ServicePolygon = {
      type: "Polygon",
      coordinates: [
        [
          [179, 9],
          [-179, 9],
          [-179, 11],
          [179, 11],
          [179, 9]
        ]
      ]
    };
    const inside = [point([179.5, 10]), point([-179.5, 10]), point([180, 10])];
    expect(inside.map((p) => meetsArea(across as never, p))).toEqual([true, true, true]);
    // Read both ways, it also meets what lies between its longitudes in degrees: never fewer.
    expect(meetsArea(across as never, point([170, 10]))).toBe(true);
    expect(meetsArea(across as never, point([179.5, 20]))).toBe(false);
  });

  test("property: a point is listed exactly when it is inside the rectangle", () => {
    const misplaced: string[] = [];
    fc.assert(
      fc.property(
        fc.double({ min: -170, max: 170, noNaN: true }),
        fc.double({ min: -70, max: 70, noNaN: true }),
        fc.double({ min: 0.01, max: 5, noNaN: true }),
        fc.double({ min: -2, max: 2, noNaN: true }),
        fc.double({ min: -2, max: 2, noNaN: true }),
        (lon, lat, half, u, v) => {
          // Points closer than 1e-6 of the half-width to an edge are left out of the claim.
          if (Math.abs(Math.abs(u) - 1) < 1e-6 || Math.abs(Math.abs(v) - 1) < 1e-6) {
            return;
          }
          const area = rectangle(lon - half, lat - half, lon + half, lat + half);
          const p: Position = [lon + u * half, lat + v * half];
          const inside = Math.abs(u) < 1 && Math.abs(v) < 1;
          if (meetsArea(area as never, point(p)) !== inside) {
            misplaced.push(`${p.join(",")} in ${JSON.stringify(area.coordinates)}`);
          }
        }
      ),
      { numRuns: 500 }
    );
    expect(misplaced).toEqual([]);
  });
});

describe("warnings service v1: invariant 4, a warning without a known position", () => {
  const unlocated = observation(key(3), {
    geometry: [],
    unlocatedReason: "no position in the text"
  });

  test("is listed when a source that reports it serves water that meets the area", () => {
    const answer = answerAt(T0, [complete("a", T0, [unlocated])]);
    const { api } = serviceOver(() => answer);
    // The test sources serve 0–40° E, 0–70° N.
    expect(api.query(NEAR, DAY.from, DAY.to).warnings.map((w) => w.key)).toEqual([key(3)]);
    expect(api.query(rectangle(-60, 10, -50, 20), DAY.from, DAY.to).warnings).toEqual([]);
  });

  test("with some shapes and a missing one, it is listed across its source's water", () => {
    const partial = observation(key(4), {
      ...at(point([25, 65])),
      unlocatedReason: "a position in the text could not be read"
    });
    const answer = answerAt(T0, [complete("a", T0, [partial])]);
    const { api } = serviceOver(() => answer);
    expect(api.query(NEAR, DAY.from, DAY.to).warnings.map((w) => w.key)).toEqual([key(4)]);
  });

  test("a source missing from the coverage counts as serving everywhere", () => {
    const answer = answerAt(T0, [complete("a", T0, [unlocated])]);
    const { api } = serviceOver(() => ({ ...answer, coverage: [] }));
    expect(api.query(rectangle(-60, 10, -50, 20), DAY.from, DAY.to).warnings).toHaveLength(1);
  });
});

describe("warnings service v1: time", () => {
  const valid = (n: number, from?: number, until?: number) =>
    observation(key(n), {
      ...(from === undefined ? {} : { validFrom: toIso(from) }),
      ...(until === undefined ? {} : { validUntil: toIso(until) })
    });

  test("a warning is listed when its time of validity meets the window", () => {
    const answer = answerAt(T0, [
      complete("a", T0, [
        valid(1),
        valid(2, T0 + 30 * HOUR_MS),
        valid(3, T0 + 2 * HOUR_MS, T0 + 3 * HOUR_MS),
        valid(4, undefined, T0 + 2 * HOUR_MS),
        valid(5, T0 + 4 * HOUR_MS)
      ])
    ]);
    const { api } = serviceOver(() => answer);
    const keys = (from: number, to: number) =>
      api.query(NEAR, new Date(from), new Date(to)).warnings.map((w) => w.key);
    expect(keys(T0, T0 + 24 * HOUR_MS)).toEqual([key(1), key(3), key(4), key(5)]);
    // An end time is exclusive; a start time at the end of the window still meets it.
    expect(keys(T0 + 2 * HOUR_MS, T0 + 4 * HOUR_MS)).toEqual([key(1), key(3), key(5)]);
    expect(keys(T0 + 3 * HOUR_MS, T0 + 3 * HOUR_MS)).toEqual([key(1)]);
  });

  test("a cancelled warning is not listed; the notice that cancels it, with no shape, is", () => {
    const cancelling = observation(key(9), { cancels: [key(1)], geometry: [] });
    const answer = answerAt(T0, [complete("a", T0, [observation(key(1)), cancelling])]);
    const { api } = serviceOver(() => answer);
    expect(answer.warnings.find((w) => w.key === key(1))?.state.status).toBe("cancelled");
    expect(api.query(NEAR, DAY.from, DAY.to).warnings.map((w) => w.key)).toEqual([key(9)]);
  });
});

describe("warnings service v1: invariants 2, 3 and 6", () => {
  test("an answer with no warnings carries every source's coverage, a failing one named", () => {
    const answer = answerAt(T0 + HOUR_MS, [...emptied("a", T0), incompleteRead("b", T0 + HOUR_MS)]);
    const { api } = serviceOver(() => answer);
    const out = api.query(NEAR, DAY.from, DAY.to);
    expect(out.warnings).toEqual([]);
    expect(out.coverage.map((c) => [c.sourceId, c.state])).toEqual([
      ["a", "stale"],
      ["b", "failing"]
    ]);
    expect(out.notice).toBe(NOT_A_SUBSTITUTE);
    expect(Object.keys(out).sort()).toEqual(["coverage", "notice", "warnings"]);
  });

  test("a warning keeps its text, authority, identifier and sources", () => {
    const answer = answerAt(T0, [complete("a", T0, [observation(key(1))])]);
    const { api } = serviceOver(() => answer);
    const [warning] = api.query(NEAR, DAY.from, DAY.to).warnings;
    expect(warning).toEqual(answer.warnings[0]);
    expect(warning?.reports.map((r) => r.attribution)).toEqual(["a authority"]);
  });
});

/** A closed ring whose second position is a hole in the array, not `undefined`. */
function holed(): unknown[] {
  const ring: unknown[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 0]
  ];
  delete ring[1];
  return ring;
}

describe("warnings service v1: what it gives away", () => {
  test("a consumer that writes to its answer changes no later answer", () => {
    // The store gives the same warnings until something changes.
    const answer = answerAt(T0, [complete("a", T0, [observation(key(1), at(point([20, 60])))])]);
    const { api } = serviceOver(() => answer);
    const before = JSON.stringify(answer);
    const [given] = api.query(NEAR, DAY.from, DAY.to).warnings as unknown as {
      text: Record<string, string>;
      state: { status: string };
      cancels: string[];
      geometry: { provenance: string }[];
      reports: unknown[];
    }[];
    given!.text.en = "CHANGED";
    given!.state.status = "cancelled";
    given!.cancels.push("X-1-2026");
    given!.geometry[0]!.provenance = "changed";
    given!.reports.length = 0;
    expect(JSON.stringify(answer)).toBe(before);
  });
});

describe("warnings service v1: input", () => {
  const { api } = serviceOver(() => answerAt(T0, []));
  const open = {
    type: "Polygon",
    coordinates: [
      [
        [0, 0],
        [1, 0],
        [1, 1]
      ]
    ]
  };

  test.each([
    ["not a polygon", { type: "Point", coordinates: [0, 0] }],
    ["an open ring", open],
    ["a position out of range", rectangle(0, 0, 1, 95)],
    ["no rings", { type: "Polygon", coordinates: [] }],
    ["null", null],
    ["a sparse list of rings", { type: "Polygon", coordinates: new Array(1) }],
    ["a ring with a missing position", { type: "Polygon", coordinates: [holed()] }]
  ])("an area that is %s is a TypeError", (_name, area) => {
    expect(() => api.query(area as never, DAY.from, DAY.to)).toThrow(TypeError);
  });

  test("a window that is not two valid Dates in order is a TypeError", () => {
    const bad: [unknown, unknown][] = [
      [new Date(Number.NaN), DAY.to],
      [DAY.from, "2026-12-07"],
      [DAY.to, DAY.from]
    ];
    const thrown = bad.map(([from, to]) => {
      try {
        api.query(NEAR, from as Date, to as Date);
        return "returned";
      } catch (e) {
        return e instanceof TypeError ? "TypeError" : String(e);
      }
    });
    expect(thrown).toEqual(["TypeError", "TypeError", "TypeError"]);
  });
});

describe("warnings service v1: changes and stop", () => {
  test("listeners hear each store change; one that throws is reported and the rest still hear", () => {
    const { api, changed, errors } = serviceOver(() => answerAt(T0, []));
    const heard: string[] = [];
    api.onChange(() => {
      throw new Error("listener broke");
    });
    const off = api.onChange(() => heard.push("b"));
    changed();
    off();
    changed();
    expect(heard).toEqual(["b"]);
    expect(errors.map(String)).toEqual(["Error: listener broke", "Error: listener broke"]);
  });

  test("stop tells each listener once, then the service answers no more", () => {
    const { service, api, changed, storeListeners } = serviceOver(() => answerAt(T0, []));
    let heard = 0;
    api.onChange(() => {
      heard += 1;
    });
    service.stop();
    service.stop();
    changed();
    let late = 0;
    api.onChange(() => {
      late += 1;
    });
    changed();
    expect([heard, late, storeListeners.size]).toEqual([1, 0, 0]);
    expect(() => api.query(NEAR, DAY.from, DAY.to)).toThrow(STOPPED_ERROR);
  });

  test("a listener that stops the service during a change: the rest hear only the final call", () => {
    const { service, api, changed } = serviceOver(() => answerAt(T0, []));
    let heard = 0;
    api.onChange(() => service.stop());
    api.onChange(() => {
      heard += 1;
    });
    changed();
    expect(heard).toBe(1);
  });

  test("a listener removed during a change is not called for it", () => {
    const { api, changed } = serviceOver(() => answerAt(T0, []));
    let heard = 0;
    let offB = (): void => undefined;
    api.onChange(() => offB());
    offB = api.onChange(() => {
      heard += 1;
    });
    changed();
    expect(heard).toBe(0);
  });

  test("registration publishes the service under its symbol and removes only its own", () => {
    const g: Record<symbol, NavWarningsApiV1 | undefined> = {};
    const first = serviceOver(() => answerAt(T0, [])).api;
    const second = serviceOver(() => answerAt(T0, [])).api;
    const removeFirst = registerService(first, g);
    expect(g[Symbol.for("signalk-navwarnings.warnings")]).toBe(first);
    const removeSecond = registerService(second, g);
    removeFirst();
    expect(g[WARNINGS_SERVICE]).toBe(second);
    removeSecond();
    expect(WARNINGS_SERVICE in g).toBe(false);
  });
});
