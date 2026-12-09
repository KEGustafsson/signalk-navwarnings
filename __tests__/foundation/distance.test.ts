import fc from "fast-check";
import { destination, haversineM, pathDistanceM } from "../../src/foundation/distance";
import type { Position, WarningShape } from "../../src/foundation/geometry";

/** Plan §7.2: distances from the boat, its look-ahead and its route to a warning. */

const NM = 1852;

const SQUARE: WarningShape = {
  type: "Polygon",
  coordinates: [
    [
      [20, 59],
      [21, 59],
      [21, 60],
      [20, 60],
      [20, 59]
    ]
  ]
};

const RING_WITH_HOLE: WarningShape = {
  type: "Polygon",
  coordinates: [
    [
      [20, 59],
      [21, 59],
      [21, 60],
      [20, 60],
      [20, 59]
    ],
    [
      [20.4, 59.4],
      [20.6, 59.4],
      [20.6, 59.6],
      [20.4, 59.6],
      [20.4, 59.4]
    ]
  ]
};

describe("haversineM and destination", () => {
  it("measures one minute of latitude as about one nautical mile", () => {
    expect(haversineM([20, 60], [20, 60 + 1 / 60])).toBeCloseTo(NM, -1);
  });

  it("goes the asked distance on the asked bearing and comes back to it", () => {
    fc.assert(
      fc.property(
        fc.double({ min: -179, max: 179, noNaN: true }),
        fc.double({ min: -75, max: 75, noNaN: true }),
        fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
        fc.double({ min: 0, max: 100_000, noNaN: true }),
        (lon, lat, bearing, metres) => {
          const to = destination([lon, lat], bearing, metres);
          return Math.abs(haversineM([lon, lat], to) - metres) < 0.01 && Math.abs(to[0]) <= 180;
        }
      ),
      { numRuns: 500 }
    );
  });

  it("wraps longitude across the antimeridian", () => {
    const to = destination([179.99, 0], Math.PI / 2, 5000);
    expect(to[0]).toBeLessThan(-179.9);
  });
});

describe("pathDistanceM", () => {
  it("agrees with the great-circle distance from a position to a point within 0.5 %", () => {
    fc.assert(
      fc.property(
        fc.double({ min: -179, max: 179, noNaN: true }),
        fc.double({ min: -70, max: 70, noNaN: true }),
        fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
        fc.double({ min: 1, max: 30_000, noNaN: true }),
        (lon, lat, bearing, metres) => {
          const from: Position = [lon, lat];
          const to = destination(from, bearing, metres);
          const d = pathDistanceM([from], { type: "Point", coordinates: to });
          return Math.abs(d - metres) <= metres * 0.005;
        }
      ),
      { numRuns: 500 }
    );
  });

  it("is 0 inside a polygon and the distance to the nearest edge outside it", () => {
    expect(pathDistanceM([[20.5, 59.5]], SQUARE)).toBe(0);
    const outside = pathDistanceM([[20.5, 58.9]], SQUARE);
    expect(outside).toBeCloseTo(haversineM([20.5, 58.9], [20.5, 59]), -1);
  });

  it("treats a hole as outside the polygon", () => {
    expect(pathDistanceM([[20.5, 59.5]], RING_WITH_HOLE)).toBeCloseTo(
      haversineM([20.5, 59.5], [20.4, 59.5]),
      -1
    );
    expect(pathDistanceM([[20.2, 59.5]], RING_WITH_HOLE)).toBe(0);
  });

  it("is 0 where a path crosses a line, though no position is on it", () => {
    const line: WarningShape = {
      type: "LineString",
      coordinates: [
        [20, 60],
        [20, 60.1]
      ]
    };
    const path: Position[] = [
      [19.99, 60.05],
      [20.01, 60.05]
    ];
    expect(pathDistanceM(path, line)).toBe(0);
    expect(pathDistanceM([path[0] as Position], line)).toBeGreaterThan(500);
  });

  it("finds a point beside the middle of a long leg", () => {
    // A 60 km leg along 60° N with a point 1 NM north of its middle.
    const path: Position[] = [
      [20, 60],
      [21.08, 60]
    ];
    const point: WarningShape = { type: "Point", coordinates: [20.54, 60 + 1 / 60] };
    expect(pathDistanceM(path, point)).toBeCloseTo(NM, -1);
  });

  it("measures across the antimeridian", () => {
    const point: WarningShape = { type: "Point", coordinates: [-179.99, 10] };
    const d = pathDistanceM([[179.99, 10]], point);
    expect(d).toBeCloseTo(haversineM([179.99, 10], [-179.99, 10]), -1);
    expect(d).toBeLessThan(3000);
    const path: Position[] = [
      [179.9, 10.01],
      [-179.9, 10.01]
    ];
    expect(pathDistanceM(path, point)).toBeCloseTo(haversineM([-179.99, 10.01], [-179.99, 10]), -1);
  });

  it("gives the same answer with `within` whenever the shape is within it", () => {
    const shape = fc.oneof(
      fc
        .tuple(
          fc.double({ min: 19, max: 22, noNaN: true }),
          fc.double({ min: 58, max: 61, noNaN: true })
        )
        .map((p): WarningShape => ({ type: "Point", coordinates: p })),
      fc.constant(SQUARE)
    );
    const path = fc.array(
      fc.tuple(
        fc.double({ min: 18, max: 23, noNaN: true }),
        fc.double({ min: 57, max: 62, noNaN: true })
      ),
      { minLength: 1, maxLength: 4 }
    );
    fc.assert(
      fc.property(shape, path, fc.double({ min: 0, max: 50_000, noNaN: true }), (s, p, within) => {
        const exact = pathDistanceM(p, s);
        const filtered = pathDistanceM(p, s, within);
        return exact <= within ? filtered === exact : filtered > within;
      }),
      { numRuns: 300 }
    );
  });

  it("is Infinity for an empty path", () => {
    expect(pathDistanceM([], SQUARE)).toBe(Infinity);
  });
});

describe("pathDistanceM across the antimeridian", () => {
  const crossing: WarningShape = {
    type: "LineString",
    coordinates: [
      [179.9, 0],
      [-179.9, 0]
    ]
  };

  it("finds a shape that crosses 180° with `within` set", () => {
    expect(pathDistanceM([[179.99, 0]], crossing)).toBe(0);
    expect(pathDistanceM([[179.99, 0]], crossing, 2037.2)).toBe(0);
    expect(pathDistanceM([[-179.95, 0.01]], crossing, 2000)).toBeCloseTo(
      haversineM([-179.95, 0.01], [-179.95, 0]),
      -1
    );
  });

  it("keeps an edge across 180° short: a path near 0° is half a world away", () => {
    expect(pathDistanceM([[0, 0]], crossing)).toBeGreaterThan(19_000_000);
    expect(pathDistanceM([[0.05, 0]], crossing, 5000)).toBe(Infinity);
  });

  it("finds the boat inside an area that crosses 180°", () => {
    const area: WarningShape = {
      type: "Polygon",
      coordinates: [
        [
          [179.5, -0.5],
          [-179.5, -0.5],
          [-179.5, 0.5],
          [179.5, 0.5],
          [179.5, -0.5]
        ]
      ]
    };
    const inside = [
      [179.9, 0],
      [-179.9, 0.1]
    ].map((p) => pathDistanceM([p as unknown as Position], area, 1852));
    expect(inside).toEqual([0, 0]);
    expect(pathDistanceM([[0, 0]], area)).toBeGreaterThan(19_000_000);
  });
});

describe("plan §10: a path enters a polygon by its first position or across an edge", () => {
  type P = [number, number];
  /** Even-odd rule in degrees: the reference, apart from the code under test. */
  const inside = (p: P, ring: readonly P[]): boolean => {
    let odd = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const [a, b] = [ring[i] as P, ring[j] as P];
      if (
        a[1] > p[1] !== b[1] > p[1] &&
        p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
      ) {
        odd = !odd;
      }
    }
    return odd;
  };
  const side = (o: P, a: P, b: P): number =>
    Math.sign((a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]));
  const cross = (a: P, b: P, c: P, d: P): boolean =>
    side(c, d, a) * side(c, d, b) < 0 && side(a, b, c) * side(a, b, d) < 0;
  /** A star-shaped ring around 20E 60N, at most about 60 km across. */
  const ring = fc
    .array(fc.double({ min: 0.05, max: 0.5, noNaN: true }), { minLength: 3, maxLength: 40 })
    .map((radii): P[] => {
      const out = radii.map((r, i): P => {
        const a = (2 * Math.PI * i) / radii.length;
        return [20 + r * Math.cos(a), 60 + (r / 2) * Math.sin(a)];
      });
      return [...out, out[0] as P];
    });
  const path = fc.array(
    fc.tuple(
      fc.double({ min: 19.3, max: 20.7, noNaN: true }),
      fc.double({ min: 59.6, max: 60.4, noNaN: true })
    ),
    { minLength: 1, maxLength: 6 }
  );

  test("the distance is 0 exactly when a position is inside or a stretch crosses an edge", () => {
    const wrong: string[] = [];
    fc.assert(
      fc.property(ring, path, (r, ps) => {
        const shape: WarningShape = { type: "Polygon", coordinates: [r] };
        const expected =
          ps.some((p) => inside(p, r)) ||
          ps.some(
            (p, i) => i > 0 && r.some((q, j) => j > 0 && cross(ps[i - 1] as P, p, r[j - 1] as P, q))
          );
        for (const within of [Infinity, 1852, 0]) {
          if ((pathDistanceM(ps, shape, within) === 0) !== expected) {
            wrong.push(JSON.stringify({ r, ps, within, expected }));
          }
        }
      }),
      { numRuns: 500 }
    );
    expect(wrong.slice(0, 3)).toEqual([]);
  });
});
