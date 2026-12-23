import fc from "fast-check";
import { areaIdsInRange } from "../../public/plotterext/area-display.js";
import {
  boatPosition,
  boxOf,
  goTo,
  groupOpen,
  inRange,
  listView,
  meets,
  nmToBox,
  rangeNm,
  rangeOf,
  readOrder,
  regionBox,
  regionIdsFor,
  rowOf,
  sourceGroups,
  switchMessage,
  textOf
} from "../../public/plotterext/warning-list.js";

type Box = [number, number, number, number];

const lon = fc.double({ min: -180, max: 180, noNaN: true });
const lat = fc.double({ min: -85, max: 85, noNaN: true });
const point = fc.tuple(lon, lat);

/** A warning as `/v1/warnings` gives it: a point, a polygon, or no shape with a reason. */
const warning = fc
  .record({
    n: fc.integer({ min: 1, max: 999 }),
    source: fc.constantFrom("traficom", "niord", "nga"),
    shape: fc.oneof(
      fc.constant(undefined),
      point.map((c) => ({ type: "Point", coordinates: c })),
      fc.array(point, { minLength: 3, maxLength: 5 }).map((ps) => ({
        type: "Polygon",
        coordinates: [[...ps, ps[0]]]
      }))
    ),
    reasonToo: fc.boolean(),
    word: fc.constantFrom("DREDGING", "BUOY", "FIRING", "WRECK")
  })
  .map(({ n, source, shape, reasonToo, word }) => ({
    key: `AUTH-${n}-2026`,
    authority: "AUTH",
    identifier: `${n}/26`,
    text: { en: `${word} AT ${n}` },
    geometry: shape ? [{ provenance: "source", shape, sourceId: source }] : [],
    ...(shape === undefined || reasonToo ? { unlocatedReason: "no position in the text" } : {}),
    reports: [{ sourceId: source, observation: { link: `https://example.org/${n}` } }]
  }));

const coverage = [
  { sourceId: "traficom", name: "Traficom", state: "current", located: 1, unlocated: 0, attribution: "T" },
  { sourceId: "niord", name: "Niord", state: "failing", reason: "HTTP 503", located: 0, unlocated: 0, attribution: "N" },
  { sourceId: "nga", name: "NGA", state: "off", located: 0, unlocated: 0, attribution: "G" }
];

const view = fc.record({ center: point, bounds: fc.tuple(lon, lat, lon, lat) }).map((v) => ({
  center: v.center,
  bounds: [v.bounds[0], Math.min(v.bounds[1], v.bounds[3]), v.bounds[2], Math.max(v.bounds[1], v.bounds[3])] as Box
}));

const range = fc.oneof(
  fc.constant(undefined),
  fc.record({ near: point, nm: fc.constantFrom(10, 50, 250) }),
  view.map((v) => ({ bounds: v.bounds }))
);

const filter = fc.record({
  query: fc.constantFrom("", "dredging", "buoy 1", "nothing-matches"),
  source: fc.constantFrom("", "traficom", "niord"),
  range
});

/**
 * Plan §7.4, invariants 3 and 4: each warning in force is either listed or counted as hidden
 * by the filter, once; one without a position is listed whatever the view; a filter or view
 * that leaves nothing listed still says how many are in force.
 */
test("warnings panel: every warning in force is listed or counted hidden, once; no position is never out of range", () => {
  const wrong: string[] = [];
  fc.assert(
    fc.property(
      fc.uniqueArray(warning, { selector: (w) => w.key, maxLength: 12 }),
      filter,
      fc.option(view, { nil: undefined }),
      (warnings, f, v) => {
        const out = listView({ warnings, coverage, notice: "N" }, f, v, ["en"]);
        if (out === undefined) {
          wrong.push("no view for a readable answer");
          return;
        }
        const keys = [...out.located, ...out.unlocated].map((r) => r.key);
        if (new Set(keys).size !== keys.length) {wrong.push(`listed twice: ${keys.join(",")}`);}
        if (keys.length + out.hidden !== warnings.length || out.total !== warnings.length) {
          wrong.push(`${keys.length} listed + ${out.hidden} hidden != ${warnings.length}`);
        }
        const noPosition = warnings.filter((w) => w.geometry.length === 0).map((w) => w.key);
        const plain = listView({ warnings, coverage }, { range: f.range }, v, ["en"]);
        for (const key of noPosition) {
          if (!plain?.unlocated.some((r) => r.key === key)) {wrong.push(`${key} with no position out of view`);}
        }
        const r = f.range;
        for (const row of plain?.located ?? []) {
          if (r && "near" in r && row.box && !row.reason && nmToBox(row.box, r.near) > r.nm + 1e-9) {
            wrong.push(`${row.key} listed outside ${r.nm} NM`);
          }
        }
        if (out.located.some((r) => r.box === undefined) || out.unlocated.some((r) => r.box !== undefined)) {
          wrong.push("a row in the wrong section");
        }
        if (!out.degraded) {wrong.push("a failing source not reported");}
      }
    ),
    { numRuns: 500 }
  );
  expect(wrong.slice(0, 5)).toEqual([]);
});

test("a box crossing 180° meets one on either side and not one between", () => {
  const across: Box = [170, -20, -170, -10];
  expect([
    meets(across, [175, -15, 176, -14]),
    meets(across, [-175, -15, -174, -14]),
    meets(across, [0, -15, 1, -14]),
    meets([0, 0, 1, 1], [0.5, 0.5, 2, 2]),
    meets([0, 0, 1, 1], [0, 2, 1, 3])
  ]).toEqual([true, true, false, true, false]);
});

test("a row keeps the warning's own text, names its sources and only links to http(s)", () => {
  const row = rowOf(
    {
      key: "TRAFICOM-LC-652-2026",
      authority: "Traficom",
      identifier: "urn:mrn:fin:navwarn:FI05:LC:2026:652",
      area: "Gulf of Finland",
      locality: "LAPPOHJA FAIRWAY",
      hazard: "Special operations",
      text: { fi: "RUOPPAUSTÖITÄ", sv: "MUDDRINGSARBETEN", en: "DREDGING" },
      validUntil: "2026-12-31T22:00:00.000Z",
      geometry: [{ provenance: "parsed", shape: { type: "Point", coordinates: [23.27, 59.85] } }],
      reports: [
        { sourceId: "traficom", observation: { link: "https://julkinen.traficom.fi/x" } },
        { sourceId: "niord", observation: { link: "javascript:alert(1)" } }
      ]
    },
    ["sv"],
    new Map([["traficom", "Traficom"]])
  );
  expect(row).toEqual({
    key: "TRAFICOM-LC-652-2026",
    title: "Traficom LC 652/2026",
    place: "Gulf of Finland, LAPPOHJA FAIRWAY",
    hazard: "Special operations",
    lang: "sv",
    text: "MUDDRINGSARBETEN",
    validity: "until 2026-12-31 22:00 UTC",
    sources: ["Traficom", "niord"],
    links: ["https://julkinen.traficom.fi/x"],
    box: [23.27, 59.85, 23.27, 59.85],
    parsed: true
  });
  expect([textOf(row, ["de"]), textOf({ text: { fi: "A" } }, ["de"])]).toEqual([
    { lang: "", text: "" },
    { lang: "fi", text: "A" }
  ]);
});

test("an answer that cannot be read gives no list, never an empty one", () => {
  expect([listView(undefined, {}, undefined, []), listView({ warnings: [] }, {}, undefined, [])]).toEqual([
    undefined,
    undefined
  ]);
  expect(listView({ warnings: [], coverage: [] }, {}, undefined, [])).toMatchObject({
    total: 0,
    hidden: 0,
    notice: expect.stringContaining("does not mean the water is clear")
  });
});

test("the chart goes to a point by its centre and to a shape by its box with a margin", () => {
  expect(goTo([23.27, 59.85, 23.27, 59.85])).toEqual({ center: [23.27, 59.85] });
  expect(goTo([23, 59, 24, 60])).toEqual({ bounds: [22.8, 58.8, 24.2, 60.2] });
  expect(boxOf({ geometry: [{ shape: { type: "LineString", coordinates: [[1, 2], [3, -4], ["x", 0]] } }] })).toEqual([
    1, -4, 3, 2
  ]);
});

test("an area across 180° has a box with west > east: near a boat inside it, and fitted whole", () => {
  // It crosses 180° as HYDROPAC 3711/26 of 2026-12-22 does. Before: [-179.5, .., 178, ..], which a boat at 179°E is not in.
  const ring = [[178, 31], [-179.5, 30], [-179.5, 23], [178, 25], [178, 31]];
  const box = boxOf({ geometry: [{ shape: { type: "Polygon", coordinates: [ring] } }] });
  if (box === undefined) {
    throw new Error("no box");
  }
  expect(box).toEqual([178, 23, -179.5, 31]);
  expect([nmToBox(box, [179, 28]), nmToBox(box, [-179.6, 28])]).toEqual([0, 0]);
  expect(inRange(box, { bounds: [0, 20, 10, 40] })).toBe(false);
  expect(goTo(box)).toEqual({ bounds: [177.5, 21.4, -179, 32.6] });
  expect(boxOf({ geometry: [{ shape: { type: "Point", coordinates: [180, 5] } }] })).toEqual([180, 5, 180, 5]);
  const band = [[-180, 60], [180, 60], [180, 70], [-180, 70], [-180, 60]];
  expect(boxOf({ geometry: [{ shape: { type: "Polygon", coordinates: [band] } }] })).toEqual([-180, 60, 180, 70]);
});

test("a shape that touches 180° is in a view on either side of it", () => {
  const line = boxOf({ geometry: [{ shape: { type: "LineString", coordinates: [[180, 0], [-179, 0]] } }] });
  const point = boxOf({ geometry: [{ shape: { type: "Point", coordinates: [180, 0] } }] });
  if (line === undefined || point === undefined) {
    throw new Error("no box");
  }
  const west = { bounds: [179.9, -1, 180, 1] as Box };
  const east = { bounds: [-180, -1, -179.9, 1] as Box };
  expect([inRange(line, west), inRange(line, east), inRange(point, west), inRange(point, east)]).toEqual([
    true, true, true, true
  ]);
  expect(inRange(line, { bounds: [170, -1, 179, 1] })).toBe(false);
});

test("a band around the Earth keeps every longitude beside another shape", () => {
  const band = [[-180, 60], [180, 60], [180, 70], [-180, 70], [-180, 60]];
  const box = boxOf({
    geometry: [
      { shape: { type: "Polygon", coordinates: [band] } },
      { shape: { type: "Point", coordinates: [20, 65] } }
    ]
  });
  // Before: [20, 60, 180, 70].
  expect(box).toEqual([-180, 60, 180, 70]);
});

test("the regions drawing a warning are found by its key", () => {
  const regions = {
    "K-1-2026-1": { feature: { properties: { navWarning: { key: "K-1-2026" } } } },
    "K-1-2026-2": { feature: { properties: { navWarning: { key: "K-1-2026" } } } },
    "K-2-2026-1": { feature: { properties: { navWarning: { key: "K-2-2026" } } } },
    other: { feature: { properties: {} } }
  };
  expect([regionIdsFor(regions, "K-1-2026"), regionIdsFor(null, "K-1-2026")]).toEqual([
    ["K-1-2026-1", "K-1-2026-2"],
    []
  ]);
});

test("located rows are ordered by distance from the chart's centre", () => {
  const at = (n: number, lonLat: [number, number]) => ({
    key: `A-${n}-2026`,
    authority: "A",
    identifier: `${n}`,
    text: { en: "X" },
    geometry: [{ provenance: "source", shape: { type: "Point", coordinates: lonLat } }],
    reports: []
  });
  const out = listView(
    { warnings: [at(1, [25, 60]), at(2, [22.3, 60.3]), at(3, [21.5, 60])], coverage: [] },
    {},
    { center: [22.29, 60.28], bounds: [20, 58, 26, 62] },
    []
  );
  expect(out?.located.map((r) => r.key)).toEqual(["A-2-2026", "A-3-2026", "A-1-2026"]);
});

test("the distance to a box is 0 inside it, the distance to its nearest edge outside, and crosses 180°", () => {
  const nm = (box: Box, p: [number, number]) => Math.round(nmToBox(box, p) * 10) / 10;
  expect([
    nm([23, 59, 24, 60], [23.5, 59.5]),
    nm([23, 59, 24, 60], [23.5, 58]),
    nm([23, 59, 24, 60], [23.5, 61]),
    nm([179, -1, -179, 1], [-179.5, 0]),
    nm([179, -1, -179, 1], [178, 0])
  ]).toEqual([0, 60, 60, 0, 60]);
  expect([
    inRange([23, 59, 24, 60], { near: [23.5, 58.2], nm: 50 }),
    inRange([23, 59, 24, 60], { near: [23.5, 58], nm: 50 }),
    inRange([23, 59, 24, 60], { bounds: [0, 0, 1, 1] }),
    inRange([23, 59, 24, 60], undefined)
  ]).toEqual([true, false, false, true]);
});

/** Great-circle distance in NM by the haversine formula, written apart from the panel's. */
function haversineNm(a: [number, number], b: [number, number]): number {
  const r = Math.PI / 180;
  const h =
    Math.sin(((b[1] - a[1]) * r) / 2) ** 2 +
    Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(((b[0] - a[0]) * r) / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(h))) * (180 / Math.PI) * 60;
}

test("invariant 3: the distance to a box is never more than to any point in it, near the poles and across 180°", () => {
  const fraction = fc.double({ min: 0, max: 1, noNaN: true });
  const box = fc
    .tuple(lon, lon, fc.double({ min: -89, max: 89, noNaN: true }), fc.double({ min: 0, max: 60, noNaN: true }))
    .map(([w, e, s, h]): Box => [w, s, e, Math.min(89.9, s + h)]);
  const failures: string[] = [];
  fc.assert(
    fc.property(box, fc.tuple(lon, fc.double({ min: -89.9, max: 89.9, noNaN: true })), fc.array(fc.tuple(fraction, fraction), { minLength: 1, maxLength: 40 }), (b, p: [number, number], at) => {
      const d = nmToBox(b, p);
      const width = b[0] <= b[2] ? b[2] - b[0] : 360 - b[0] + b[2];
      for (const [fx, fy] of at) {
        const q: [number, number] = [((b[0] + fx * width + 540) % 360) - 180, b[1] + fy * (b[3] - b[1])];
        if (d > haversineNm(p, q) + 1e-3) {
          failures.push(`${JSON.stringify(b)} from ${p}: ${d} > ${haversineNm(p, q)} to ${q}`);
          return false;
        }
      }
      return true;
    }),
    { numRuns: 5000 }
  );
  expect(failures.slice(0, 1)).toEqual([]);
  // Reported: a boat at 179°E and a box from 179°W measured to its far edge, 660 NM, not 120.
  // And near a pole the nearest point is not at the boat's latitude: 75°N, a box 60° east.
  expect([
    Math.round(nmToBox([-179, -1, -170, 1], [179, 0])),
    Math.round(nmToBox([60, 60, 70, 85], [0, 75]))
  ]).toEqual([120, Math.round(haversineNm([0, 75], [60, 82.4]))]);
});

test("a box around a ring longer than an engine takes as arguments", () => {
  const ring = Array.from({ length: 300_001 }, (_, i) => [
    20 + Math.cos((i / 300_000) * 2 * Math.PI),
    60 + Math.sin((i / 300_000) * 2 * Math.PI)
  ]);
  const b = boxOf({ geometry: [{ shape: { type: "Polygon", coordinates: [ring] } }] });
  expect(b?.map((x) => Math.round(x * 1e6) / 1e6)).toEqual([19, 59, 21, 61]);
});

test("an older read's answer never replaces a newer one", () => {
  const reads = readOrder();
  const [a, b] = [reads.take(), reads.take()];
  const late = [reads.newest(b), reads.newest(a)];
  const [c, d] = [reads.take(), reads.take()];
  const inOrder = [reads.newest(c), reads.newest(d)];
  expect([late, inOrder]).toEqual([
    [true, false],
    [true, true]
  ]);
});

test("the range is any distance the user types, needs the boat's position or the chart's view, and says so when it lists all", () => {
  const boat: [number, number] = [22.29, 60.28];
  const v = { center: boat, bounds: [20, 59, 24, 61] as Box };
  expect([
    rangeOf("25", boat, v),
    rangeOf("25", undefined, v),
    rangeOf("view", boat, v),
    rangeOf("view", boat, undefined),
    rangeOf("all", boat, v),
    rangeOf("nonsense", boat, v),
    rangeOf(null, boat, v),
    rangeOf("7.5", boat, v)
  ]).toEqual([
    { range: { near: boat, nm: 25 } },
    { note: "No position of the boat: all warnings are listed." },
    { range: { bounds: v.bounds } },
    { note: "The chart's view is not known: all warnings are listed." },
    {},
    { range: { near: boat, nm: 10 } },
    { range: { near: boat, nm: 10 } },
    { range: { near: boat, nm: 7.5 } }
  ]);
  // Any distance the user types, within half the Earth's circumference; a decimal comma reads as a point.
  expect(["12", "0.5", "2,5", ".5", "10800", "0", "-3", "10801", "1e3", "abc", "", "5 NM"].map(rangeNm)).toEqual([
    12, 0.5, 2.5, 0.5, 10800, undefined, undefined, undefined, undefined, undefined, undefined, undefined
  ]);
  expect([boatPosition({ latitude: 60.28, longitude: 22.29 }), boatPosition({ latitude: 91, longitude: 0 }), boatPosition(null)]).toEqual([
    [22.29, 60.28],
    undefined,
    undefined
  ]);
  // A fix of nulls, as the server can hold, is no fix, not 0° 0° (Number(null) is 0).
  expect(
    [
      { latitude: null, longitude: null },
      { latitude: 60.28, longitude: null },
      { latitude: "60.28", longitude: "22.29" },
      { latitude: Infinity, longitude: 0 }
    ].map(boatPosition)
  ).toEqual([undefined, undefined, undefined, undefined]);
});

test("the areas drawn are those in range; one whose shape cannot be read is kept", () => {
  const area = (coordinates: unknown, type = "Polygon") => ({
    feature: { geometry: { type, coordinates }, properties: { navWarning: { key: "K" } } }
  });
  const regions = {
    hanko: area([[[22.9, 59.8], [23.0, 59.8], [23.0, 59.9], [22.9, 59.8]]]),
    saimaa: area([[[[28.1, 61.0], [28.2, 61.0], [28.2, 61.1], [28.1, 61.0]]]], "MultiPolygon"),
    broken: area("x"),
    other: { feature: { geometry: { type: "Polygon", coordinates: [] }, properties: {} } }
  };
  expect(regionBox(regions.saimaa)).toEqual([28.1, 61, 28.2, 61.1]);
  expect([
    areaIdsInRange(regions, { near: [22.29, 60.28], nm: 50 }),
    areaIdsInRange(regions, undefined)
  ]).toEqual([
    ["hanko", "broken"],
    ["hanko", "saimaa", "broken"]
  ]);
});

test("the Sources tab: each source's switch state, area and terms; only a web address is a link", () => {
  const coverage = [
    {
      sourceId: "a",
      name: "A",
      state: "current",
      area: "test water",
      attribution: "A authority",
      licence: "open",
      licenceUrl: "https://example.invalid/terms",
      region: { id: "baltic", title: "Baltic Sea" }
    },
    { sourceId: "b", name: "B", state: "off", licenceUrl: "javascript:alert(1)" },
    { sourceId: "c", state: "failing", reason: "HTTP 503" },
    // Switched on and not yet read, then read once with no complete read: both stale.
    { sourceId: "d", state: "stale", reason: "not read yet" },
    {
      sourceId: "e",
      state: "stale",
      reason: "no complete read yet",
      lastAttempt: "2026-12-12T12:00:00.000Z"
    }
  ];
  const view = listView({ warnings: [], coverage }, {}, undefined, []);
  expect(view?.sources).toEqual([
    {
      id: "a",
      name: "A",
      state: "current",
      badge: "current",
      located: 0,
      unlocated: 0,
      attribution: "A authority",
      area: "test water",
      licence: "open",
      licenceUrl: "https://example.invalid/terms",
      on: true,
      regionId: "baltic",
      region: "Baltic Sea"
    },
    {
      id: "b",
      name: "B",
      state: "off",
      badge: "off",
      located: 0,
      unlocated: 0,
      attribution: "",
      area: "",
      licence: "",
      on: false,
      regionId: "",
      region: "Sources this version does not read"
    },
    expect.objectContaining({ id: "c", state: "failing", reason: "HTTP 503", on: true }),
    expect.objectContaining({ id: "d", state: "stale", badge: "not read yet", on: true }),
    expect.objectContaining({ id: "e", state: "stale", badge: "stale", on: true })
  ]);
  // Not yet read is still not current: the list says the sources are degraded (invariant 2).
  expect(view?.degraded).toBe(true);
});

test("the Sources tab by sea region: regions by title, then the sources this version does not read; each counts what is on and not current", () => {
  const line = (id: string, state: string, region?: { id: string; title: string }) => ({
    sourceId: id,
    state,
    ...(region ? { region } : {})
  });
  const baltic = { id: "baltic", title: "Baltic Sea" };
  const arctic = { id: "arctic", title: "Arctic" };
  const oceans = { id: "oceans", title: "Whole oceans" };
  const coverage = [
    line("traficom", "current", baltic),
    line("gone", "off"),
    line("niord", "failing", baltic),
    line("kyst", "off", arctic),
    line("sjo", "off", baltic),
    line("arc", "stale", oceans)
  ];
  const groups = sourceGroups(listView({ warnings: [], coverage }, {}, undefined, [])?.sources ?? []);
  const none = new Map<string, boolean>();
  expect(
    groups.map((g) => [
      g.id,
      g.title,
      g.sources.map((s) => s.id),
      g.on,
      g.notCurrent,
      groupOpen(g, none)
    ])
  ).toEqual([
    ["arctic", "Arctic", ["kyst"], 0, 0, false],
    ["baltic", "Baltic Sea", ["traficom", "niord", "sjo"], 2, 1, true],
    ["oceans", "Whole oceans", ["arc"], 1, 1, true],
    ["", "Sources this version does not read", ["gone"], 0, 0, false]
  ]);
  // A section stays as the user left it.
  const chosen = new Map([
    ["baltic", false],
    ["arctic", true]
  ]);
  expect(groups.map((g) => groupOpen(g, chosen))).toEqual([true, false, true, false]);
});

test("what the panel says after asking to switch a source", () => {
  expect([
    switchMessage(200),
    switchMessage(401),
    switchMessage(403, "forbidden"),
    switchMessage(404, "no source x"),
    switchMessage(409, "restarted"),
    switchMessage(500)
  ]).toEqual([
    undefined,
    "Only an administrator can switch sources: log in to Signal K as one.",
    "Only an administrator can switch sources: log in to Signal K as one.",
    "The source was not switched (HTTP 404: no source x).",
    "The plugin restarted while the switch was saved. The list below shows whether the source is on.",
    "The source was not switched (HTTP 500)."
  ]);
});
