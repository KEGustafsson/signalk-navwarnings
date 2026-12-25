import { shapePositions, type Position } from "../../src/foundation/geometry";
import type { WarningObservation } from "../../src/foundation/model";
import { CCG_S124 } from "../../src/sources/ccg-s124";
import { readS124, s124Time } from "../../src/sources/s124";
import { XmlError } from "../../src/sources/xml";
import { growth } from "../helpers/growth";
import { fixture } from "../helpers/make";

/** Plan §2.9, against the S-124 datasets of the Canadian trial read on 2026-12-12, in fixtures/ccg-s124/. */

const OBJECTS = JSON.parse(fixture("ccg-s124/2026-12-12/objects.json")) as {
  dataResponseObject: { data: string }[];
};
const DATASETS = OBJECTS.dataResponseObject.map((o) =>
  Buffer.from(o.data, "base64").toString("utf8")
);
const AREA = CCG_S124.serviceArea;

function read(xml: string): WarningObservation[] {
  const { warnings, problems } = readS124(xml, "https://example.org/x", AREA);
  expect(problems).toEqual([]);
  return warnings;
}

const all = (): WarningObservation[] => DATASETS.flatMap(read);

function warning(key: string): WarningObservation {
  const w = all().find((x) => x.key === key);
  if (w === undefined) {
    throw new Error(`${key} not in the fixture`);
  }
  return w;
}

/** The dataset whose identifier ends with `id`, e.g. `C.5079.26`. */
function dataset(id: string): string {
  const d = DATASETS.find((x) => x.includes(`gml:id="CCG.S124.CA01.${id}"`));
  if (d === undefined) {
    throw new Error(`${id} not in the fixture`);
  }
  return d;
}

test("each dataset of the recorded read is one warning, keyed by agency, series, number and year", () => {
  expect(
    all().map((w) => [
      w.key,
      w.identifier,
      w.kind,
      w.hazard,
      w.geometry.map((g) => g.shape.type).join("+")
    ])
  ).toEqual([
    [
      "CANADIANCOASTGUARD-C-5079-2026",
      "urn:mrn:CCG.S124.CA01.C.5079.26",
      "local",
      "Aids to Navigation Changes",
      "Point"
    ],
    [
      "CANADIANCOASTGUARD-M-1802-2026",
      "urn:mrn:CCG.S124.CA01.M.1802.26",
      "local",
      "Scientific Instruments Change",
      "Point"
    ],
    [
      "CANADIANCOASTGUARD-P-1695-2026",
      "urn:mrn:CCG.S124.CA01.P.1695.26",
      "local",
      "Newly Discovered Dangers",
      "Point"
    ],
    [
      "CANADIANCOASTGUARD-P-1675-2026",
      "urn:mrn:CCG.S124.CA01.P.1675.26",
      "local",
      "Routeing Change",
      "Polygon+Point"
    ],
    [
      "CANADIANCOASTGUARD-N-871-2026",
      "urn:mrn:CCG.S124.CA01.N.0871.26",
      "local",
      "Scientific Instruments Change",
      "Point"
    ],
    [
      "CANADIANCOASTGUARD-C-4869-2026",
      "urn:mrn:CCG.S124.CA01.C.4869.26",
      "local",
      "Ice Information",
      "LineString"
    ],
    [
      "CANADIANCOASTGUARD-P-1499-2026",
      "urn:mrn:CCG.S124.CA01.P.1499.26",
      "local",
      "Works",
      "Point+Polygon"
    ],
    [
      "CANADIANCOASTGUARD-A-83-2023",
      "urn:mrn:CCG.S124.CA01.A.0083.23",
      "local",
      "Newly Discovered Dangers",
      ""
    ]
  ]);
});

test("GML positions are latitude first; the model's are longitude first", () => {
  expect(warning("CANADIANCOASTGUARD-C-5079-2026").geometry[0]?.shape).toEqual({
    type: "Point",
    coordinates: [-74.012722, 45.230167]
  });
  const line = warning("CANADIANCOASTGUARD-C-4869-2026").geometry[0]?.shape;
  expect(line?.type === "LineString" ? line.coordinates[0] : undefined).toEqual([
    -78.931711, 42.883716
  ]);
});

test("a circle by centre point is a ring around its centre at its radius", () => {
  const ring = warning("CANADIANCOASTGUARD-P-1499-2026").geometry.find(
    (g) => g.shape.type === "Polygon"
  );
  const centre: Position = [-130.30535, 54.234967];
  const metres = 0.269978 * 1852;
  const off = shapePositions(ring!.shape).map((p) => {
    const dLat = ((p[1] - centre[1]) * Math.PI) / 180;
    const dLon = ((p[0] - centre[0]) * Math.PI * Math.cos((centre[1] * Math.PI) / 180)) / 180;
    return Math.abs(Math.hypot(dLat, dLon) * 6_371_008.8 - metres);
  });
  expect([off.length > 30, Math.max(...off) < 2]).toEqual([true, true]);
});

test("the text, the area, the locality and the source's own references are kept", () => {
  const w = warning("CANADIANCOASTGUARD-C-5079-2026");
  expect([w.text, w.area, w.locality, w.link, w.issued, w.validFrom, w.validUntil]).toEqual([
    { en: "Aids to Navigation\nUnlit\nLighted spar buoy C20 LL 50" },
    "Cornwall to Montréal - west",
    "Étang de Saint-Louis",
    "https://example.org/x",
    "2026-12-12T01:46:18.234Z",
    "2026-12-12T00:00:00.000Z",
    undefined
  ]);
});

test("a References of category cancellation names the warning it cancels", () => {
  expect([
    warning("CANADIANCOASTGUARD-P-1695-2026").cancels,
    warning("CANADIANCOASTGUARD-P-1675-2026").cancels,
    warning("CANADIANCOASTGUARD-C-5079-2026").cancels
  ]).toEqual([["CANADIANCOASTGUARD-P-1366-2026"], ["CANADIANCOASTGUARD-P-1666-2026"], []]);
});

test("invariant 1: an end without an offset is read as late as it can mean, a date to the end of its day", () => {
  expect([
    s124Time("2027-01-01T00:00:00", true),
    s124Time("2027-01-01", true),
    s124Time("2027-01-01T00:00:00Z", true),
    s124Time("2027-01-01T00:00:00+02:00", true),
    s124Time("2026-12-12T01:46:18.234", false),
    s124Time("2027-02-30", true),
    s124Time(undefined, true)
  ]).toEqual([
    "2027-01-01T12:00:00.000Z",
    "2027-01-02T12:00:00.000Z",
    "2027-01-01T00:00:00.000Z",
    "2026-12-31T22:00:00.000Z",
    "2026-12-12T01:46:18.234Z",
    undefined,
    undefined
  ]);
  // The latest of cancellationDate 2027-01-01T00:00:00 and dateEnd 2027-01-01.
  expect(warning("CANADIANCOASTGUARD-M-1802-2026").validUntil).toBe("2027-01-02T12:00:00.000Z");
});

test("invariant 4: a warning with no geometry keeps its text and says why", () => {
  const w = warning("CANADIANCOASTGUARD-A-83-2023");
  expect([w.geometry, w.unlocatedReason, w.text.en?.startsWith("Waterway information")]).toEqual([
    [],
    "the source gives no geometry",
    true
  ]);
});

test("invariant 4: axes swapped, another CRS or a broken position list leaves the warning unlocated, never moved", () => {
  const base = dataset("C.5079.26");
  const swapped = base.replace(">45.230167 -74.012722<", ">-74.012722 45.230167<");
  const otherCrs = base.replace(
    /(<S100:Point [^>]*srsName=")[^"]+"/,
    '$1https://www.opengis.net/def/crs/EPSG/0/3857"'
  );
  const broken = base.replace(">45.230167 -74.012722<", ">45.230167<");
  expect(
    [swapped, otherCrs, broken].map((xml) => {
      const [w] = read(xml);
      return [w?.geometry.length, w?.unlocatedReason, w?.text.en?.includes("Unlit")];
    })
  ).toEqual([
    [0, "the source's geometry lies outside its service area and was not used", true],
    [0, "the source's geometry could not be read", true],
    [0, "the source's geometry could not be read", true]
  ]);
});

test("invariant 4: a pos or posList in another CRS leaves its warning unlocated, though its shape names EPSG:4326", () => {
  // Every pos and posList of the recorded read, in points, lines, polygons and the circle.
  const moved = DATASETS.map((xml) =>
    xml.replace(
      /(<gml:pos(?:List)? srsName=")[^"]+"/g,
      '$1https://www.opengis.net/def/crs/EPSG/0/3857"'
    )
  );
  const located = all().filter((w) => w.geometry.length > 0);
  const after = moved.flatMap(read);
  expect([
    located.length,
    after.length,
    after.filter((w) => w.geometry.length > 0).map((w) => w.key),
    after.every((w) => Object.keys(w.text).length > 0)
  ]).toEqual([7, 8, [], true]);
  expect(after.find((w) => w.key === "CANADIANCOASTGUARD-C-5079-2026")?.unlocatedReason).toBe(
    "the source's geometry could not be read"
  );
});

test("invariant 1: a reference into the dataset that names no member is a problem, not a warning without that part", () => {
  const xml = dataset("C.5079.26").replace(
    '<S124:theReferences xlink:href="#CCG.S124.CA01.C.5079.26.1"/>',
    '<S124:theReferences xlink:href="#CCG.S124.CA01.C.5079.26.9"/>'
  );
  expect(readS124(xml, "x", AREA)).toEqual({
    warnings: [],
    problems: [
      "urn:mrn:CCG.S124.CA01.C.5079.26 refers to #CCG.S124.CA01.C.5079.26.9, which is not in the dataset"
    ]
  });
});

test("a part without a header is not given to a preamble without an id", () => {
  // The preamble loses its id, and the part its header but stays linked; a second
  // part with neither is linked from nothing.
  const base = dataset("C.5079.26")
    .replace('<S124:NavwarnPreamble gml:id="CCG.S124.CA01.C.5079.26.0">', "<S124:NavwarnPreamble>")
    .replace('<S124:header xlink:href="#CCG.S124.CA01.C.5079.26.0"/>', "");
  const stray =
    '<S124:NavwarnPart gml:id="stray"><S124:warningInformation><S124:information><S124:language>eng</S124:language><S124:text>Stray</S124:text></S124:information></S124:warningInformation></S124:NavwarnPart>';
  const { warnings, problems } = readS124(
    base.replace("</S124:members>", `${stray}</S124:members>`),
    "x",
    AREA
  );
  expect([warnings[0]?.text.en, warnings[0]?.geometry.length, problems]).toEqual([
    "Aids to Navigation\nUnlit\nLighted spar buoy C20 LL 50",
    1,
    ["the part stray belongs to no warning"]
  ]);
});

describe("invariants 4 and 5: what a dataset holds is read or said to be left out", () => {
  const ID = "CCG.S124.CA01.C.5079.26";
  const BASE = dataset("C.5079.26");
  const PART = /<S124:NavwarnPart [\s\S]*?<\/S124:NavwarnPart>/.exec(BASE)![0];
  const withPart = (part: string): string =>
    BASE.replace("</S124:members>", `${part}</S124:members>`);
  const second = PART.replaceAll("Unlit", "Second part").replace(
    ">45.230167 -74.012722<",
    ">45.3 -74.1<"
  );
  const withGeometry = (property: string): string =>
    BASE.replace(
      /<S124:geometry>[\s\S]*?<\/S124:geometry>/,
      `<S124:geometry>${property}</S124:geometry>`
    );
  const segment =
    "<gml:LineStringSegment><gml:posList>45.2 -74 45.3 -74.1</gml:posList></gml:LineStringSegment>";
  const curve = (segments: string): string =>
    `<S100:curveProperty><S100:Curve gml:id="c"><gml:segments>${segments}</gml:segments></S100:Curve></S100:curveProperty>`;
  const surface = (patches: string): string =>
    `<S100:surfaceProperty><S100:Surface gml:id="s"><gml:patches>${patches}</gml:patches></S100:Surface></S100:surfaceProperty>`;
  const ring = (attrs: string, list: string): string =>
    `<gml:exterior><gml:LinearRing><gml:posList${attrs}>${list}</gml:posList></gml:LinearRing></gml:exterior>`;
  const SQUARE = "45 -74 45 -73 46 -73 45 -74";

  test("a part whose header names another warning is a problem", () => {
    const stray = second.replaceAll(`${ID}.1`, "stray").replace(`#${ID}.0`, "#other");
    const { warnings, problems } = readS124(withPart(stray), "x", AREA);
    expect([warnings[0]?.geometry.length, problems]).toEqual([
      1,
      ["the part stray belongs to no warning"]
    ]);
  });

  test("two parts of one id are both read", () => {
    const linked = (xml: string): string =>
      xml.replaceAll(`<S124:header xlink:href="#${ID}.0"/>`, "");
    const [w] = read(linked(withPart(second)));
    expect([w?.text.en, w?.geometry.map((g) => g.shape)]).toEqual([
      "Aids to Navigation\nUnlit\nLighted spar buoy C20 LL 50\nSecond part\nLighted spar buoy C20 LL 50",
      [
        { type: "Point", coordinates: [-74.012722, 45.230167] },
        { type: "Point", coordinates: [-74.1, 45.3] }
      ]
    ]);
  });

  test("a line, an area or a position list that reads only in part is not drawn", () => {
    const shapes = (property: string) => {
      const [w] = read(withGeometry(property));
      return [w?.geometry.map((g) => g.shape.type), w?.unlocatedReason];
    };
    const patch = (attrs = "", list = SQUARE): string =>
      `<gml:PolygonPatch>${ring(attrs, list)}</gml:PolygonPatch>`;
    const unread = [[], "the source's geometry could not be read"];
    expect([
      shapes(curve(segment)),
      shapes(surface(patch(' srsDimension="2"'))),
      shapes(curve(`${segment}<gml:ArcByCenterPoint/>`)),
      shapes(surface(`${patch()}<gml:Rectangle>${ring("", SQUARE)}</gml:Rectangle>`)),
      // Read as pairs, these six numbers are three other positions.
      shapes(
        curve(
          '<gml:LineStringSegment><gml:posList srsDimension="3">45 -74 0 46 -73 0</gml:posList></gml:LineStringSegment>'
        )
      )
    ]).toEqual([[["LineString"], undefined], [["Polygon"], undefined], unread, unread, unread]);
  });

  test("a member referred to as in the dataset and not there is a problem, however else it is named", () => {
    const refer = (...hrefs: string[]): string =>
      BASE.replace(
        /<S124:theReferences [^>]*\/>/,
        hrefs.map((h) => `<S124:theReferences xlink:href="${h}"/>`).join("")
      );
    const problems = (xml: string) => readS124(xml, "x", AREA).problems;
    const missing = [`urn:mrn:${ID} refers to #missing, which is not in the dataset`];
    expect([
      problems(refer("#missing", "missing")),
      problems(refer("missing", "#missing")),
      problems(refer("missing"))
    ]).toEqual([missing, missing, []]);
  });

  test("a reference that names nothing links no part without an id", () => {
    // Before: every part without an id was linked, with the text and position of its own warning.
    const other = "CCG.S124.CA01.C.9.26";
    const nameless = PART.replaceAll(ID, other)
      .replace(/ gml:id="[^"]*"/, "")
      .replaceAll("Unlit", "Another warning");
    const members = /<S124:NavwarnPreamble [\s\S]*?<\/S124:NavwarnPreamble>/.exec(BASE)![0];
    const texts = read(
      withPart(
        members
          .replaceAll(ID, other)
          .replace(/<S124:theReferences [^>]*\/>/g, "<S124:theReferences/>") + nameless
      ).replace(/<S124:theReferences xlink/, "<S124:theReferences/><S124:theReferences xlink")
    ).map((w) => [w.text.en?.includes("Another warning"), w.geometry.length]);
    expect(texts).toEqual([
      [false, 1],
      [true, 1]
    ]);
  });

  test("an area affected, which is not drawn, is named", () => {
    const affected = `<S124:NavwarnAreaAffected gml:id="a"><S124:geometry>${surface(`<gml:PolygonPatch>${ring("", SQUARE)}</gml:PolygonPatch>`)}</S124:geometry></S124:NavwarnAreaAffected>`;
    const [w] = read(withPart(affected));
    expect([w?.geometry.length, w?.unlocatedReason]).toEqual([
      1,
      "the source gives an area affected, which is not drawn"
    ]);
  });
});

describe("reading a dataset takes time in proportion to it", () => {
  const ID = "CCG.S124.CA01.C.5079.26";
  const BASE = dataset("C.5079.26");
  const PART = /<S124:NavwarnPart [\s\S]*?<\/S124:NavwarnPart>/.exec(BASE)![0];
  const MEMBERS = /<S124:members>([\s\S]*)<\/S124:members>/.exec(BASE)![1]!;

  /**
   * C.5079.26 with `n` more parts, each linked from the preamble and holding only text
   * and an aid, so that the time is the reader's and not the XML parser's.
   */
  function manyParts(n: number): string {
    const parts = Array.from(
      { length: n },
      (_, i) =>
        `<S124:NavwarnPart gml:id="p${i}"><S124:warningInformation><S124:information><S124:language>eng</S124:language><S124:text>${i}</S124:text></S124:information></S124:warningInformation><S124:featureReference><S124:atoNNumber>a${i}</S124:atoNNumber></S124:featureReference></S124:NavwarnPart>`
    ).join("");
    const refs = Array.from(
      { length: n },
      (_, i) => `<S124:theReferences xlink:href="#p${i}"/>`
    ).join("");
    return BASE.replace(PART, PART + parts).replace(
      `<S124:theReferences xlink:href="#${ID}.1"/>`,
      `<S124:theReferences xlink:href="#${ID}.1"/>${refs}`
    );
  }

  /** C.5079.26 as `n` warnings, each a preamble and its part. */
  function manyWarnings(n: number): string {
    const members = Array.from({ length: n }, (_, i) => MEMBERS.replaceAll(ID, `w${i}`)).join("");
    return BASE.replace(MEMBERS, members);
  }

  test("the datasets read as they should", () => {
    const parts = readS124(manyParts(3), "x", AREA);
    const warnings = readS124(manyWarnings(3), "x", AREA);
    expect([
      parts.problems,
      parts.warnings.map((w) => [w.text.en, w.geometry.length]),
      warnings.problems,
      warnings.warnings.map((w) => w.identifier)
    ]).toEqual([
      [],
      [["Aids to Navigation\nUnlit\nLighted spar buoy C20 LL 50\n0\na0\n1\na1\n2\na2", 1]],
      [],
      ["urn:mrn:w0", "urn:mrn:w1", "urn:mrn:w2"]
    ]);
  });

  // Linear grows by about 4 from n to 4n, quadratic by 16.
  test.each([
    ["one warning of many parts", manyParts, 2500],
    // Before: each reference took every part, 100 million for 10 000 of each.
    [
      "many parts of one id, referred to as often",
      (n: number) => manyParts(n).replace(/"(#?)p\d+"/g, '"$1p"'),
      2500
    ],
    ["many warnings of one part each", manyWarnings, 500]
  ])("%s", async (_name, make, n) => {
    const xml = new Map([n, 4 * n].map((k) => [k, make(k)]));
    const g = await growth(async (k) => readS124(xml.get(k)!, "x", AREA), n, 4 * n);
    expect(g).toBeLessThan(8);
  });
});

test("a dataset that is not S-124, or not XML it reads, is said so", () => {
  expect(readS124("<gml:Other/>", "x", AREA)).toEqual({
    warnings: [],
    problems: ["the root element is gml:Other, not an S-124 Dataset"]
  });
  expect(() => readS124("<S124:Dataset>", "x", AREA)).toThrow(XmlError);
  const noNumber = dataset("C.5079.26").replace(
    /<S124:warningNumber>\d+</,
    "<S124:warningNumber><"
  );
  expect(readS124(noNumber, "x", AREA)).toEqual({
    warnings: [],
    problems: ["a warning without an agency, number or year"]
  });
});
