import fc from "fast-check";
import {
  destination,
  haversineM,
  pathDistanceM,
  preparedDistanceM,
  preparePath,
  shapeBoxes
} from "../../src/foundation/distance";
import {
  boxesAround,
  bboxesMeet,
  withinBBox,
  type Position,
  type WarningShape
} from "../../src/foundation/geometry";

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

describe("the boxes around a shape", () => {
  const ring = (...corners: Position[]): WarningShape => ({
    type: "Polygon",
    coordinates: [[...corners, corners[0] as Position]]
  });

  test("a shape across 180° has a box on each side; one that touches it is on both sides", () => {
    // Before: one box from -179.97° to 178°, without the strip from 178° to 180°.
    expect(shapeBoxes(ring([178, 30], [-179.97, 31], [-175, 30], [-179, 23]))).toEqual([
      [178, 23, 180, 31],
      [-180, 23, -175, 31]
    ]);
    expect(shapeBoxes(ring([170, 1], [180, 1], [180, 2]))).toEqual([
      [170, 1, 180, 2],
      [-180, 1, -180, 2]
    ]);
    expect(shapeBoxes({ type: "Point", coordinates: [180, 5] })).toEqual([
      [-180, 5, -180, 5],
      [180, 5, 180, 5]
    ]);
    expect(shapeBoxes(ring([20, 59], [21, 59], [21, 60]))).toEqual([[20, 59, 21, 60]]);
  });

  test("a ring from -180° to 180° straight across keeps every longitude", () => {
    const boxes = shapeBoxes(ring([-180, 60], [180, 60], [180, 70], [-180, 70]));
    expect(boxes.some((b) => withinBBox([0, 65], b))).toBe(true);
  });

  test("property: wherever the boat is in or near a shape, a box around the boat meets the shape's", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(fc.integer({ min: -400, max: 400 }), fc.integer({ min: -300, max: 300 })),
          {
            minLength: 3,
            maxLength: 8
          }
        ),
        fc.constantFrom(0, 90, 178, 180, -180, -179),
        fc.integer({ min: -70, max: 70 }),
        fc.tuple(fc.integer({ min: -500, max: 500 }), fc.integer({ min: -400, max: 400 })),
        (corners, lon0, lat0, [dx, dy]) => {
          const at = ([x, y]: readonly [number, number]): Position => {
            const lon = lon0 + x / 100;
            return [lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon, lat0 + y / 100];
          };
          const shape = ring(...corners.map(at));
          const boat = at([dx, dy]);
          const reach = 20_000;
          const met = shapeBoxes(shape).some((a) =>
            boxesAround(boat, reach * 1.05).some((b) => bboxesMeet(a, b))
          );
          return pathDistanceM([boat], shape) > reach || met;
        }
      ),
      { numRuns: 2000 }
    );
  });
});

describe("a prepared path", () => {
  test("property: a long route within a distance measures as the whole route does, across 180° too", () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 170, max: 190 }), fc.integer({ min: -8, max: 8 })), {
          minLength: 2,
          maxLength: 4
        }),
        fc.tuple(fc.integer({ min: 1700, max: 1900 }), fc.integer({ min: -80, max: 80 })),
        (legs, [x, y]) => {
          const at = (lon: number, lat: number): Position => [lon > 180 ? lon - 360 : lon, lat];
          const route = legs.map(([lon, lat]) => at(lon, lat));
          const shape: WarningShape = { type: "Point", coordinates: at(x / 10, y / 10) };
          const whole = pathDistanceM(route, shape);
          const near = preparedDistanceM(preparePath(route, 50_000), shape);
          return whole <= 50_000 ? near === whole : near > 50_000;
        }
      ),
      { numRuns: 150 }
    );
  });
});
