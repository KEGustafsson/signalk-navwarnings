import fc from "fast-check";
import {
  bboxesMeet,
  boxesAround,
  EARTH_RADIUS_M,
  withinBBox,
  type BBox,
  type Position,
  type WarningShape
} from "../../src/foundation/geometry";
import type { WarningsAnswer } from "../../src/foundation/model";
import {
  heldResourcePaths,
  ResourceAnnouncer,
  type ResourceChange
} from "../../src/publish/resource-changes";
import { warningResourceProviders } from "../../src/publish/resource-provider";
import { filterResources, readResourceFilter } from "../../src/publish/resource-query";
import { warningResources } from "../../src/publish/resources";
import { vesselPosition } from "../../src/publish/vessel";
import { answerAt, complete, key, observation, T0 } from "../helpers/make";
import { HOUR_MS } from "../../src/foundation/time";

/** Plan §7.1: the read-only providers, their list filter and the change deltas. */

function point(lon: number, lat: number) {
  return [
    {
      provenance: "source" as const,
      shape: { type: "Point" as const, coordinates: [lon, lat] as Position }
    }
  ];
}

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

/** Notes at 10°E, 20°E and 30°E on 60°N, a line from 24°E to 26°E, and a region at 20–21°E. */
const ANSWER = answerAt(T0, [
  complete("a", T0, [
    observation(key(1), { geometry: point(10, 60) }),
    observation(key(2), { geometry: point(20, 60) }),
    observation(key(3), { geometry: point(30, 60) }),
    observation(key(4), {
      geometry: [
        {
          provenance: "source",
          shape: {
            type: "LineString",
            coordinates: [
              [24, 61],
              [26, 61]
            ]
          }
        }
      ]
    }),
    observation(key(5), { geometry: [{ provenance: "source", shape: SQUARE }] })
  ])
]);

function providers(answer: () => WarningsAnswer | undefined, vessel?: Position) {
  const [notes, regions] = warningResourceProviders({ answer, vessel: () => vessel });
  if (notes === undefined || regions === undefined) {
    throw new Error("two providers expected");
  }
  return { notes, regions };
}

const noVessel = (): Position | undefined => undefined;

describe("the list filter", () => {
  const notes = warningResources(ANSWER).filter((r) => r.type === "notes");
  const ids = (query: Record<string, unknown>, vessel = noVessel): string[] =>
    filterResources(notes, readResourceFilter(query, vessel)).map((r) => r.id);
  const all = [`${key(1)}-1`, `${key(2)}-1`, `${key(3)}-1`, `${key(4)}-1-1`, `${key(4)}-1-2`];

  test("no parameter lists every resource", () => {
    expect(ids({})).toEqual(all);
  });

  test("bbox, as an array or as the text the server passes on, in either latitude order", () => {
    const expected = [`${key(2)}-1`];
    expect(ids({ bbox: [15, 59, 22, 61] })).toEqual(expected);
    expect(ids({ bbox: "15,59,22,61" })).toEqual(expected);
    expect(ids({ bbox: [15, 61, 22, 59] })).toEqual(expected);
  });

  test("a bbox whose west is east of its east crosses the antimeridian", () => {
    expect(ids({ bbox: [25, 59, 15, 62] })).toEqual([
      `${key(1)}-1`,
      `${key(3)}-1`,
      `${key(4)}-1-1`,
      `${key(4)}-1-2`
    ]);
  });

  test("a line is listed whole when the box meets any part of its extent", () => {
    expect(ids({ bbox: [24.9, 60.9, 25.1, 61.1] })).toEqual([`${key(4)}-1-1`, `${key(4)}-1-2`]);
  });

  test("position with distance is a square around the position", () => {
    // One degree of longitude at 60°N is about 55.6 km.
    expect(ids({ position: [20.5, 60], distance: 30_000 })).toEqual([`${key(2)}-1`]);
    expect(ids({ position: "20.5,60", distance: 20_000 })).toEqual([]);
  });

  test("distance alone is measured from the vessel", () => {
    expect(ids({ distance: 30_000 }, () => [29.6, 60])).toEqual([`${key(3)}-1`]);
  });

  test("bbox and distance together must both hold, each against the whole shape", () => {
    expect(ids({ bbox: [0, 0, 40, 70], position: [20, 60], distance: 1000 })).toEqual([
      `${key(2)}-1`
    ]);
    expect(ids({ bbox: [0, 0, 15, 70], position: [20, 60], distance: 1000 })).toEqual([]);
    // The line from 24°E to 26°E meets the box at one end and the square at the other,
    // though the box and the square do not meet.
    expect(ids({ bbox: [23.9, 60.9, 24.1, 61.1], position: [26, 61], distance: 1000 })).toEqual([
      `${key(4)}-1-1`,
      `${key(4)}-1-2`
    ]);
  });

  test("limit counts shapes: the notes of one line are listed together", () => {
    expect(ids({ limit: 2 })).toEqual(all.slice(0, 2));
    expect(ids({ limit: 2.9 })).toEqual(all.slice(0, 2));
    expect(ids({ limit: 4 })).toEqual(all);
    expect(ids({ bbox: [24.9, 60.9, 25.1, 61.1], limit: 1 })).toEqual([
      `${key(4)}-1-1`,
      `${key(4)}-1-2`
    ]);
  });

  test("href and group match nothing: no warning resource has either", () => {
    expect(ids({ href: "/resources/regions/x" })).toEqual([]);
    expect(ids({ group: "harbours" })).toEqual([]);
  });

  test("a parameter that cannot be read, or is not known, leaves no warning out", () => {
    const unreadable: Record<string, unknown>[] = [
      { bbox: "here" },
      { bbox: [15, 59, 22] },
      { bbox: [15, 59, 22, 91] },
      { bbox: "15,,22,61" },
      { bbox: [15, 59, "22", 61] },
      { bbox: "" },
      { position: [20, 60] },
      { distance: 30_000 },
      { position: [200, 60], distance: 30_000 },
      { position: "north", distance: 30_000 },
      { position: [20, 60], distance: -5 },
      { position: [20, 60], distance: "far" },
      { limit: 0 },
      { limit: "2" },
      { zoom: 12, provider: "signalk-navwarnings", colour: "red" }
    ];
    expect(unreadable.map((query) => ids(query))).toEqual(unreadable.map(() => all));
  });

  test("a resource is listed for a box exactly when its extent meets the box", () => {
    const coordinate = fc.tuple(
      fc.double({ min: -180, max: 180, noNaN: true }),
      fc.double({ min: -90, max: 90, noNaN: true })
    );
    fc.assert(
      fc.property(coordinate, coordinate, ([lon1, lat1], [lon2, lat2]) => {
        const box: BBox = [
          Math.min(lon1, lon2),
          Math.min(lat1, lat2),
          Math.max(lon1, lon2),
          Math.max(lat1, lat2)
        ];
        const listed = ids({ bbox: [box[0], box[1], box[2], box[3]] });
        expect(listed).toEqual(notes.filter((r) => bboxesMeet(r.bbox, box)).map((r) => r.id));
      }),
      { numRuns: 300 }
    );
  });
});

describe("the square around a position", () => {
  test("its edges are the distance away", () => {
    const [box] = boxesAround([20, 60], 10_000);
    const degree = (EARTH_RADIUS_M * Math.PI) / 180;
    expect(box?.[1]).toBeCloseTo(60 - 10_000 / degree, 9);
    expect(box?.[3]).toBeCloseTo(60 + 10_000 / degree, 9);
    // As wide as the edge nearer the pole needs: never narrower than the distance.
    const dLon = 10_000 / degree / Math.cos(((box?.[3] ?? 0) * Math.PI) / 180);
    expect(box?.[0]).toBeCloseTo(20 - dLon, 9);
    expect(box?.[2]).toBeCloseTo(20 + dLon, 9);
  });

  test("it is two boxes across the antimeridian and every meridian at a pole", () => {
    expect(boxesAround([179.9, 0], 50_000)).toMatchObject([
      [expect.closeTo(179.45, 2), expect.any(Number), 180, expect.any(Number)],
      [-180, expect.any(Number), expect.closeTo(-179.65, 2), expect.any(Number)]
    ]);
    expect(boxesAround([-179.9, 0], 50_000)).toMatchObject([
      [expect.closeTo(179.65, 2), expect.any(Number), 180, expect.any(Number)],
      [-180, expect.any(Number), expect.closeTo(-179.45, 2), expect.any(Number)]
    ]);
    expect(boxesAround([20, 89.99], 50_000)).toEqual([[-180, expect.any(Number), 180, 90]]);
    expect(boxesAround([20, -89.99], 50_000)).toEqual([[-180, -90, 180, expect.any(Number)]]);
  });

  test("a position within the distance along a meridian or a parallel is inside it", () => {
    const degree = (EARTH_RADIUS_M * Math.PI) / 180;
    fc.assert(
      fc.property(
        fc.double({ min: -179, max: 179, noNaN: true }),
        fc.double({ min: -85, max: 85, noNaN: true }),
        fc.double({ min: 100, max: 200_000, noNaN: true }),
        fc.double({ min: -1, max: 1, noNaN: true }),
        (lon, lat, metres, part) => {
          const boxes = boxesAround([lon, lat], metres);
          const wrap = (l: number): number => (l > 180 ? l - 360 : l < -180 ? l + 360 : l);
          const along: Position = [
            lon,
            Math.max(-90, Math.min(90, lat + (part * metres) / degree))
          ];
          const across: Position = [
            wrap(lon + (part * metres) / degree / Math.cos((lat * Math.PI) / 180)),
            lat
          ];
          expect([along, across].map((p) => boxes.some((box) => withinBBox(p, box)))).toEqual([
            true,
            true
          ]);
        }
      ),
      { numRuns: 500 }
    );
  });
});

describe("the vessel's position", () => {
  test("is read from the node the server holds, and is none when that is not a position", () => {
    expect(vesselPosition({ value: { latitude: 60.1, longitude: 24.9 } })).toEqual([24.9, 60.1]);
    expect(
      [
        undefined,
        null,
        {},
        { value: null },
        { value: "60N 25E" },
        { value: { latitude: null, longitude: null } },
        { value: { latitude: 95, longitude: 24.9 } },
        { value: { latitude: 60.1 } }
      ].map(vesselPosition)
    ).toEqual(Array(8).fill(undefined));
  });
});

describe("the providers", () => {
  const { notes, regions } = providers(() => ANSWER);

  test("there is one for notes and one for regions", () => {
    expect([notes.type, regions.type]).toEqual(["notes", "regions"]);
  });

  test("list answers with the resources of the type by id", async () => {
    const listedNotes = await notes.methods.listResources({});
    expect(Object.keys(listedNotes)).toEqual([
      `${key(1)}-1`,
      `${key(2)}-1`,
      `${key(3)}-1`,
      `${key(4)}-1-1`,
      `${key(4)}-1-2`
    ]);
    expect(listedNotes[`${key(2)}-1`]).toMatchObject({
      position: { latitude: 60, longitude: 20 },
      properties: { readOnly: true, navWarning: { key: key(2) } }
    });
    const listedRegions = await regions.methods.listResources({});
    expect(Object.keys(listedRegions)).toEqual([`${key(5)}-1`]);
    expect(listedRegions[`${key(5)}-1`]).toMatchObject({ feature: { geometry: SQUARE } });
  });

  test("list applies the request's filter, with the vessel for a distance alone", async () => {
    expect(Object.keys(await notes.methods.listResources({ bbox: [15, 59, 22, 61] }))).toEqual([
      `${key(2)}-1`
    ]);
    const near = providers(() => ANSWER, [10.1, 60]);
    expect(Object.keys(await near.notes.methods.listResources({ distance: 20_000 }))).toEqual([
      `${key(1)}-1`
    ]);
    expect(await near.regions.methods.listResources({ distance: 20_000 })).toEqual({});
  });

  test("get answers with one resource, or one property of it", async () => {
    await expect(notes.methods.getResource(`${key(2)}-1`)).resolves.toMatchObject({
      name: "TEST NAV WARN 2/2026",
      position: { latitude: 60, longitude: 20 }
    });
    await expect(notes.methods.getResource(`${key(2)}-1`, "position.latitude")).resolves.toEqual({
      value: 60,
      timestamp: "2026-12-06T10:00:00.000Z",
      $source: "signalk-navwarnings"
    });
    await expect(
      regions.methods.getResource(`${key(5)}-1`, "feature.geometry.type")
    ).resolves.toMatchObject({ value: "Polygon" });
  });

  test("get rejects as not found for every id and property that is not a warning's", async () => {
    const misses = await Promise.allSettled([
      notes.methods.getResource("ac3a3b2d-07e8-4f25-92bc-98e7c92f7f1a"),
      notes.methods.getResource(`${key(5)}-1`),
      regions.methods.getResource(`${key(2)}-1`),
      notes.methods.getResource(`${key(2)}-1`, "position.height"),
      notes.methods.getResource(`${key(2)}-1`, "name.length"),
      notes.methods.getResource(`${key(2)}-1`, "constructor")
    ]);
    expect(
      misses.map((m) => (m.status === "rejected" ? (m.reason as { code?: string }).code : m.value))
    ).toEqual(Array(6).fill("ENOENT"));
  });

  test("invariant 7: nothing can be written or deleted through them", async () => {
    const attempts = await Promise.allSettled([
      notes.methods.setResource(`${key(2)}-1`, { name: "mine" }),
      notes.methods.setResource("ac3a3b2d-07e8-4f25-92bc-98e7c92f7f1a", { name: "mine" }),
      notes.methods.deleteResource(`${key(2)}-1`),
      regions.methods.setResource(`${key(5)}-1`, {}),
      regions.methods.deleteResource(`${key(5)}-1`)
    ]);
    expect(
      attempts.map((a) => (a.status === "rejected" ? (a.reason as Error).message : "written"))
    ).toEqual([
      ...Array(3).fill("signalk-navwarnings notes are navigational warnings and cannot be changed"),
      ...Array(2).fill(
        "signalk-navwarnings regions are navigational warnings and cannot be changed"
      )
    ]);
    expect(Object.keys(await notes.methods.listResources({}))).toHaveLength(5);
  });

  test("invariant 3: while the plugin is stopped they reject and never answer with an empty list", async () => {
    const off = providers(() => undefined);
    const answers = await Promise.allSettled([
      off.notes.methods.listResources({}),
      off.regions.methods.listResources({}),
      off.notes.methods.getResource(`${key(2)}-1`)
    ]);
    expect(
      answers.map((a) => (a.status === "rejected" ? (a.reason as Error).message : "answered"))
    ).toEqual(Array(3).fill("signalk-navwarnings is not running; no warnings were checked"));
  });

  test("each request reads the store again", async () => {
    let answer = ANSWER;
    const live = providers(() => answer);
    expect(Object.keys(await live.regions.methods.listResources({}))).toEqual([`${key(5)}-1`]);
    answer = answerAt(T0 + HOUR_MS, [
      complete("a", T0, [
        observation(key(5), { geometry: [{ provenance: "source", shape: SQUARE }] })
      ]),
      complete("a", T0 + HOUR_MS, [])
    ]);
    expect(await live.regions.methods.listResources({})).toEqual({});
    await expect(live.regions.methods.getResource(`${key(5)}-1`)).rejects.toMatchObject({
      code: "ENOENT"
    });
  });
});

describe("the change deltas", () => {
  function announcer() {
    const sent: ResourceChange[][] = [];
    return { sent, announcer: new ResourceAnnouncer((changes) => sent.push([...changes])) };
  }
  const paths = (changes: readonly ResourceChange[] | undefined) =>
    changes?.map((c) => [c.path, c.value === null ? null : "value"]);

  test("the first update announces every resource with its value", () => {
    const a = announcer();
    const resources = warningResources(ANSWER);
    a.announcer.update(resources);
    expect(a.sent).toHaveLength(1);
    expect(paths(a.sent[0])).toEqual([
      [`resources.notes.${key(1)}-1`, "value"],
      [`resources.notes.${key(2)}-1`, "value"],
      [`resources.notes.${key(3)}-1`, "value"],
      [`resources.notes.${key(4)}-1-1`, "value"],
      [`resources.notes.${key(4)}-1-2`, "value"],
      [`resources.regions.${key(5)}-1`, "value"]
    ]);
    expect(a.sent[0]?.[5]?.value).toBe(resources[5]?.value);
  });

  test("a later read that changes nothing but the time of the read sends nothing", () => {
    const a = announcer();
    const reads = [complete("a", T0, [observation(key(1))])];
    a.announcer.update(warningResources(answerAt(T0, reads)));
    const again = [...reads, complete("a", T0 + 60_000, [observation(key(1))])];
    a.announcer.update(warningResources(answerAt(T0 + 60_000, again)));
    expect(a.sent).toHaveLength(1);
  });

  test("a new, a changed and a cancelled warning are each announced, the cancelled one as null", () => {
    const a = announcer();
    a.announcer.update(
      warningResources(
        answerAt(T0, [complete("a", T0, [observation(key(1)), observation(key(2))])])
      )
    );
    a.announcer.update(
      warningResources(
        answerAt(T0 + HOUR_MS, [
          complete("a", T0, [observation(key(1)), observation(key(2))]),
          complete("a", T0 + HOUR_MS, [
            observation(key(2), { text: { en: "CHANGED" } }),
            observation(key(3), { cancels: [key(1)] })
          ])
        ])
      )
    );
    expect(paths(a.sent[1])).toEqual([
      [`resources.notes.${key(2)}-1`, "value"],
      [`resources.notes.${key(3)}-1`, "value"],
      [`resources.notes.${key(1)}-1`, null]
    ]);
  });

  test("invariant 2: a source that stops being current is announced on each of its warnings", () => {
    const a = announcer();
    const reads = [complete("a", T0, [observation(key(1))])];
    a.announcer.update(warningResources(answerAt(T0, reads)));
    a.announcer.update(warningResources(answerAt(T0 + HOUR_MS, reads)));
    expect(paths(a.sent[1])).toEqual([[`resources.notes.${key(1)}-1`, "value"]]);
  });

  test("a send that fails is made again at the next update", () => {
    let failing = true;
    const sent: ResourceChange[][] = [];
    const a = new ResourceAnnouncer((changes) => {
      if (failing) {
        throw new Error("no delta");
      }
      sent.push([...changes]);
    });
    const first = warningResources(answerAt(T0, [complete("a", T0, [observation(key(1))])]));
    expect(() => a.update(first)).toThrow("no delta");
    failing = false;
    a.update(first);
    expect(paths(sent[0])).toEqual([[`resources.notes.${key(1)}-1`, "value"]]);
    failing = true;
    expect(() => a.clear()).toThrow("no delta");
    failing = false;
    a.clear();
    expect(paths(sent[1])).toEqual([[`resources.notes.${key(1)}-1`, null]]);
  });

  test("adopted paths are withdrawn by the next update unless served, and served ones sent again", () => {
    const a = announcer();
    const resources = warningResources(ANSWER);
    a.announcer.adopt([`resources.notes.${key(1)}-1`, "resources.notes.GONE-1"]);
    a.announcer.update(resources);
    expect(paths(a.sent[0])).toEqual([
      [`resources.notes.${key(1)}-1`, "value"],
      [`resources.notes.${key(2)}-1`, "value"],
      [`resources.notes.${key(3)}-1`, "value"],
      [`resources.notes.${key(4)}-1-1`, "value"],
      [`resources.notes.${key(4)}-1-2`, "value"],
      [`resources.regions.${key(5)}-1`, "value"],
      ["resources.notes.GONE-1", null]
    ]);
    // Adopting what is announced already changes nothing.
    a.announcer.adopt([`resources.notes.${key(1)}-1`]);
    a.announcer.update(resources);
    expect(a.sent).toHaveLength(1);
  });

  test("the held paths are this plugin's warning notes and regions, alone or among other sources", () => {
    const tree: Record<string, unknown> = {
      "resources.notes": {
        a: { value: {}, $source: "signalk-navwarnings" },
        b: { value: {}, $source: "x", values: { "signalk-navwarnings": {}, x: {} } },
        c: { value: {}, $source: "resources-provider" },
        d: null,
        e: "text"
      },
      "resources.regions": { f: { value: {}, $source: "signalk-navwarnings" } },
      "resources.routes": { g: { value: {}, $source: "signalk-navwarnings" } }
    };
    expect(heldResourcePaths((p) => tree[p])).toEqual([
      "resources.notes.a",
      "resources.notes.b",
      "resources.regions.f"
    ]);
    expect(heldResourcePaths(() => undefined)).toEqual([]);
  });

  test("clear withdraws everything announced, once", () => {
    const a = announcer();
    a.announcer.update(warningResources(ANSWER));
    a.announcer.clear();
    expect(paths(a.sent[1])).toEqual([
      [`resources.notes.${key(1)}-1`, null],
      [`resources.notes.${key(2)}-1`, null],
      [`resources.notes.${key(3)}-1`, null],
      [`resources.notes.${key(4)}-1-1`, null],
      [`resources.notes.${key(4)}-1-2`, null],
      [`resources.regions.${key(5)}-1`, null]
    ]);
    a.announcer.clear();
    expect(a.sent).toHaveLength(2);
  });
});
