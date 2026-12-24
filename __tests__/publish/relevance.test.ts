import * as distance from "../../src/foundation/distance";
import type { Position, WarningShape } from "../../src/foundation/geometry";
import type { WarningKey } from "../../src/foundation/key";
import type { NavWarning, WarningObservation } from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import {
  INSIDE,
  INSIDE_KEEP_M,
  KEEP_FACTOR,
  lookAhead,
  MIN_LOOK_AHEAD_SOG,
  relevance,
  type Judged,
  type Notice,
  type RelevanceSettings,
  type Vessel
} from "../../src/publish/relevance";
import { answerAt, complete, key, observation, T0, emptied } from "../helpers/make";

const { destination } = distance;

/** Plan §7.2: which warnings raise a notice for the boat, and which state. */

const NM = 1852;
const BUOY: Position = [20, 60];
const SETTINGS: RelevanceSettings = { alertDistanceM: NM, lookAheadS: 30 * 60 };
const NORTH = 0;
const SOUTH = Math.PI;

function located(n: number, shape: WarningShape, extra: Partial<WarningObservation> = {}) {
  return observation(key(n), { geometry: [{ provenance: "source", shape }], ...extra });
}

function inForce(...observations: WarningObservation[]): readonly NavWarning[] {
  return answerAt(T0, [complete("a", T0, observations)]).warnings;
}

const POINT: WarningShape = { type: "Point", coordinates: BUOY };
const one = inForce(located(1, POINT));

/** The boat `nm` nautical miles south of the buoy. */
function south(nm: number, extra: Partial<Vessel> = {}): Vessel {
  return { position: destination(BUOY, SOUTH, nm * NM), ...extra };
}

function stateOf(
  warnings: readonly NavWarning[],
  vessel: Vessel,
  route?: Position[],
  previous: ReadonlyMap<WarningKey, Notice> = new Map()
) {
  const judged = givenFor(warnings, previous);
  return relevance(warnings, vessel, route, SETTINGS, judged, T0).get(key(1))?.notice;
}

/** `notices` as a position gave them, for each shape the first of `warnings` has. */
function givenFor(
  warnings: readonly NavWarning[],
  notices: ReadonlyMap<WarningKey, Notice>
): Map<WarningKey, Judged> {
  const texts = (warnings[0]?.geometry ?? []).map((g) => JSON.stringify(g.shape));
  return new Map(
    [...notices].map(([k, notice]) => {
      const shapes = new Map(texts.map((text) => [text, notice.atStart ?? notice]));
      return [k, { notice, shapes }];
    })
  );
}

describe("relevance", () => {
  test("alert within the alert distance", () => {
    expect(stateOf(one, south(0.5))).toEqual({ state: "alert", reason: "near the boat" });
    expect(stateOf(one, south(1.05))).toBeUndefined();
  });

  test("alert inside an area, said as inside", () => {
    const area: WarningShape = {
      type: "Polygon",
      coordinates: [
        [
          [19.9, 59.9],
          [20.1, 59.9],
          [20.1, 60.1],
          [19.9, 60.1],
          [19.9, 59.9]
        ]
      ]
    };
    expect(stateOf(inForce(located(1, area)), { position: BUOY })).toEqual({
      state: "alert",
      reason: "the boat is inside it"
    });
  });

  test("an alert that said the boat is inside says so until the boat is INSIDE_KEEP_M from the area", () => {
    const area: WarningShape = {
      type: "Polygon",
      coordinates: [
        [
          [19.9, 59.9],
          [20.1, 59.9],
          [20.1, 60.1],
          [19.9, 60.1],
          [19.9, 59.9]
        ]
      ]
    };
    const warnings = inForce(located(1, area));
    /** The boat `m` metres west of the area's western edge. */
    const west = (m: number): Vessel => ({ position: destination([19.9, 60], 1.5 * Math.PI, m) });
    const was = (reason: string) => new Map([[key(1), { state: "alert" as const, reason }]]);
    const reasonAt = (m: number, previous?: Map<WarningKey, Notice>) =>
      stateOf(warnings, west(m), undefined, previous)?.reason;
    expect(reasonAt(INSIDE_KEEP_M / 2)).toBe("near the boat");
    expect(reasonAt(INSIDE_KEEP_M / 2, was("near the boat"))).toBe("near the boat");
    expect(reasonAt(INSIDE_KEEP_M / 2, was(INSIDE))).toBe(INSIDE);
    expect(reasonAt(INSIDE_KEEP_M * 1.5, was(INSIDE))).toBe("near the boat");
    // A warn that becomes an alert was not inside.
    expect(
      stateOf(
        warnings,
        west(INSIDE_KEEP_M / 2),
        undefined,
        new Map([[key(1), { state: "warn", reason: INSIDE }]])
      )?.reason
    ).toBe("near the boat");
  });

  test("only an area makes the boat inside: a point or line of the warning does not", () => {
    const area: WarningShape = {
      type: "Polygon",
      coordinates: [
        [
          [19.9, 59.9],
          [20.1, 59.9],
          [20.1, 60.1],
          [19.9, 60.1],
          [19.9, 59.9]
        ]
      ]
    };
    /** 250 m west of the area's western edge. */
    const boat = destination([19.9, 60], 1.5 * Math.PI, 250);
    const near: Position = destination(boat, NORTH, 1);
    const line: WarningShape = { type: "LineString", coordinates: [boat, near] };
    const wasInside = new Map([[key(1), { state: "alert" as const, reason: INSIDE }]]);
    for (const other of [{ type: "Point", coordinates: near } as const, line]) {
      const warnings = inForce(
        observation(key(1), {
          geometry: [
            { provenance: "source", shape: area },
            { provenance: "source", shape: other }
          ]
        })
      );
      expect(stateOf(warnings, { position: boat })?.reason).toBe("near the boat");
      expect(stateOf(warnings, { position: boat }, undefined, wasInside)?.reason).toBe(
        "near the boat"
      );
    }
    // On a point or line alone, the boat is near it, not inside it.
    expect(stateOf(one, { position: BUOY })?.reason).toBe("near the boat");
  });

  test("a raised alert is kept out to KEEP_FACTOR times the alert distance", () => {
    const previous = new Map([[key(1), { state: "alert" as const, reason: "near the boat" }]]);
    const edge = (KEEP_FACTOR + 1) / 2;
    expect(stateOf(one, south(edge), undefined, previous)?.state).toBe("alert");
    expect(stateOf(one, south(edge))).toBeUndefined();
    expect(stateOf(one, south(KEEP_FACTOR + 0.05), undefined, previous)).toBeUndefined();
  });

  test("warn when the look-ahead along COG at SOG reaches it", () => {
    // 5 m/s for 30 min is 9 000 m, about 4.9 NM.
    const heading = { cogRad: NORTH, sogMs: 5 };
    expect(stateOf(one, south(5, heading))).toEqual({
      state: "warn",
      reason: "ahead on the boat's course within 30 min"
    });
    expect(stateOf(one, south(7, heading))).toBeUndefined();
    expect(stateOf(one, south(5, { cogRad: SOUTH, sogMs: 5 }))).toBeUndefined();
  });

  test("no look-ahead without COG and SOG, below the least speed, or with no look-ahead time", () => {
    const at = south(3);
    expect(lookAhead({ ...at, cogRad: NORTH }, 1800)).toBeUndefined();
    expect(lookAhead({ ...at, sogMs: 5 }, 1800)).toBeUndefined();
    expect(
      lookAhead({ ...at, cogRad: NORTH, sogMs: MIN_LOOK_AHEAD_SOG / 2 }, 1800)
    ).toBeUndefined();
    expect(lookAhead({ ...at, cogRad: NORTH, sogMs: 5 }, 0)).toBeUndefined();
    expect(lookAhead({ ...at, cogRad: Number.NaN, sogMs: 5 }, 1800)).toBeUndefined();
  });

  test("a warn is kept out to KEEP_FACTOR times the corridor once raised", () => {
    const beside: Vessel = {
      position: destination(destination(BUOY, Math.PI / 2, 1.05 * NM), SOUTH, 2 * NM),
      cogRad: NORTH,
      sogMs: 5
    };
    expect(stateOf(one, beside)).toBeUndefined();
    expect(
      stateOf(
        one,
        beside,
        undefined,
        new Map([[key(1), { state: "warn" as const, reason: "on the active route" }]])
      )?.state
    ).toBe("warn");
  });

  test("warn when the active route passes it", () => {
    const route: Position[] = [
      destination(BUOY, SOUTH, 30 * NM),
      destination(BUOY, NORTH, 30 * NM)
    ];
    expect(stateOf(one, south(20), route)).toEqual({
      state: "warn",
      reason: "on the active route"
    });
    expect(stateOf(one, south(20), [])).toBeUndefined();
    const aside = route.map((p) => destination(p, Math.PI / 2, 2 * NM));
    expect(stateOf(one, south(20), aside)).toBeUndefined();
  });

  test("near beats ahead, ahead beats route", () => {
    const route: Position[] = [BUOY, [21, 60]];
    expect(stateOf(one, south(0.5, { cogRad: NORTH, sogMs: 5 }), route)?.state).toBe("alert");
    expect(stateOf(one, south(3, { cogRad: NORTH, sogMs: 5 }), route)?.reason).toBe(
      "ahead on the boat's course within 30 min"
    );
  });

  test("cancelled, expired and unlocated warnings raise nothing, even with the boat on them", () => {
    const withdrawn = answerAt(T0 + 60_000, [
      complete("a", T0, [located(1, POINT)]),
      ...emptied("a", T0 + 60_000)
    ]).warnings;
    expect(withdrawn[0]?.state.status).toBe("cancelled");
    const expired = inForce(located(1, POINT, { validUntil: toIso(T0 - 60_000) }));
    expect(expired[0]?.state.status).toBe("expired");
    const unlocated = inForce(
      observation(key(1), { geometry: [], unlocatedReason: "no position in the text" })
    );
    const onIt: Vessel = { position: BUOY, cogRad: NORTH, sogMs: 5 };
    const route: Position[] = [BUOY, [21, 60]];
    const raised = [withdrawn, expired, unlocated].map(
      (ws) => relevance(ws, onIt, route, SETTINGS, new Map(), T0).size
    );
    expect(raised).toEqual([0, 0, 0]);
  });

  test("each warning is judged on its own", () => {
    const far: WarningShape = { type: "Point", coordinates: [25, 60] };
    const notices = relevance(
      inForce(located(1, POINT), located(2, far)),
      south(0.2),
      undefined,
      SETTINGS,
      new Map(),
      T0
    );
    expect([...notices.keys()]).toEqual([key(1)]);
  });

  test("a warning that starts later is a warn that says when, and an alert from its start on", () => {
    const starts = T0 + 7 * 24 * 3_600_000;
    const [later] = [inForce(located(1, POINT, { validFrom: toIso(starts) }))];
    const at = (vessel: Vessel, nowMs: number, was: Map<WarningKey, Judged> = new Map()) =>
      relevance(later, vessel, undefined, SETTINGS, was, nowMs);
    const first = at(south(0.5), T0);
    expect(first.get(key(1))?.notice).toMatchObject({
      state: "warn",
      reason: "near the boat, from 2026-12-13 10:00 UTC"
    });
    // The margins of an alert hold for it too, so it does not come and go at the edge.
    expect(at(south(1.05), T0, first).size).toBe(1);
    expect(at(south(1.05), T0).size).toBe(0);
    expect(at(south(0.5), starts, first).get(key(1))?.notice).toEqual({
      state: "alert",
      reason: "near the boat"
    });
    expect(at(south(3, { cogRad: NORTH, sogMs: 5 }), T0).get(key(1))?.notice.reason).toBe(
      "ahead on the boat's course within 30 min, from 2026-12-13 10:00 UTC"
    );
  });
});

describe("the margin that keeps a notice", () => {
  const BESIDE: WarningShape = {
    type: "Point",
    coordinates: destination(BUOY, Math.PI / 2, 1.05 * NM)
  };
  const west = (m: number) => destination(BUOY, (3 * Math.PI) / 2, m);
  const AREA_50_M_OFF: WarningShape = {
    type: "Polygon",
    coordinates: [[west(50), west(500), destination(west(500), NORTH, 500), west(50)]]
  };

  test.each<[string, Vessel, Position[] | undefined, Notice, WarningShape, string | undefined]>([
    [
      "ahead",
      south(3, { cogRad: NORTH, sogMs: 5 }),
      undefined,
      { state: "warn", reason: "ahead on the boat's course within 30 min" },
      BESIDE,
      undefined
    ],
    [
      "on the route",
      south(3),
      [south(3).position, destination(BUOY, NORTH, 3 * NM)],
      { state: "warn", reason: "on the active route" },
      BESIDE,
      undefined
    ],
    [
      "inside",
      { position: BUOY },
      undefined,
      { state: "alert", reason: INSIDE },
      AREA_50_M_OFF,
      "near the boat"
    ]
  ])(
    "counts only for a shape the notice was given for: %s",
    (_, boat, route, notice, shape, without) => {
      const warnings = inForce(located(1, shape));
      const reasonWhenGivenFor = (had: readonly NavWarning[]) => {
        const judged = givenFor(had, new Map([[key(1), notice]]));
        return relevance(warnings, boat, route, SETTINGS, judged, T0).get(key(1))?.notice.reason;
      };
      // Read again, so equal and not the same.
      expect(reasonWhenGivenFor(inForce(located(1, shape)))).toBe(notice.reason);
      expect(reasonWhenGivenFor(one)).toBe(without);
    }
  );
});

describe("a warning of several shapes", () => {
  const warningOf = (...shapes: WarningShape[]) =>
    inForce(
      observation(key(1), { geometry: shapes.map((shape) => ({ provenance: "source", shape })) })
    );
  const point = (bearing: number, nm: number): WarningShape => ({
    type: "Point",
    coordinates: destination(BUOY, bearing, nm * NM)
  });

  test("has the strongest notice of its shapes, in any order", () => {
    const ahead = point(NORTH, 3);
    const onRoute = point(Math.PI / 2, 5);
    const boat: Vessel = { position: BUOY, cogRad: NORTH, sogMs: 5 };
    const route: Position[] = [BUOY, destination(BUOY, Math.PI / 2, 9 * NM)];
    const reasons = [
      [onRoute, ahead],
      [ahead, onRoute],
      [onRoute, ahead, POINT],
      [POINT, ahead, onRoute]
    ].map((shapes) => stateOf(warningOf(...shapes), boat, route)?.reason);
    expect(reasons).toEqual([
      "ahead on the boat's course within 30 min",
      "ahead on the boat's course within 30 min",
      "near the boat",
      "near the boat"
    ]);
  });

  test("a shape has no margin from the notice another gave", () => {
    const beside = point(Math.PI / 2, 1.05);
    const boat: Vessel = { position: BUOY };
    const both = relevance(warningOf(POINT, beside), boat, undefined, SETTINGS, new Map(), T0);
    expect(both.get(key(1))?.notice.state).toBe("alert");
    const left = relevance(warningOf(beside), boat, undefined, SETTINGS, both, T0);
    expect(left.size).toBe(0);
  });
});

describe("the cost of an evaluation (plan §10)", () => {
  test("the same route is measured against each shape once, however often it is asked for", () => {
    const warnings = inForce(
      ...Array.from({ length: 50 }, (_, i) =>
        located(i + 1, { type: "Point", coordinates: [20 + i / 20, 50] })
      )
    );
    const route: Position[] = [
      [18, 50.001],
      [24, 50.001]
    ];
    const boat: Vessel = { position: [0, 0] };
    const measured = jest.spyOn(distance, "preparedDistanceM");
    try {
      const calls = (of: Position[]): [number, number] => {
        measured.mockClear();
        const raised = relevance(warnings, boat, of, SETTINGS, new Map(), T0).size;
        return [measured.mock.calls.length, raised];
      };
      // 50 for the boat's own position each time, and 50 for the route the first time.
      expect([calls(route), calls(route), calls([...route])]).toEqual([
        [100, 50],
        [50, 50],
        [100, 50]
      ]);
    } finally {
      measured.mockRestore();
    }
  });
});
