import fc from "fast-check";
import {
  boxOf,
  goTo,
  listView,
  meets,
  regionIdsFor,
  rowOf,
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

const filter = fc.record({
  query: fc.constantFrom("", "dredging", "buoy 1", "nothing-matches"),
  source: fc.constantFrom("", "traficom", "niord"),
  inView: fc.boolean()
});

/**
 * Plan §7.4, invariants 3 and 4: each warning in force is either listed or counted as hidden
 * by the filter, once; one without a position is listed whatever the view; a filter or view
 * that leaves nothing listed still says how many are in force.
 */
test("warnings panel: every warning in force is listed or counted hidden, once; no position is never out of view", () => {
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
        const plain = listView({ warnings, coverage }, { inView: true }, v, ["en"]);
        for (const key of noPosition) {
          if (!plain?.unlocated.some((r) => r.key === key)) {wrong.push(`${key} with no position out of view`);}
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
