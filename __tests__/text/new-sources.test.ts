import { shapePositions, type WarningGeometry } from "../../src/foundation/geometry";
import type { WarningKey } from "../../src/foundation/key";
import { readSeriesCancellations, type NavWarnIdentifier } from "../../src/text/identifier";
import { readPositions } from "../../src/text/position";
import { locateText, readTextEnd } from "../../src/text/warning-text";

/**
 * Plan §5, against texts the NAVAREA III (IHM), Kystverket, AMSA, DHN, SHN, HHI and UKHO
 * adapters recorded on 2026-12-12 and the parser misread. Each excerpt names its fixture and
 * warning; fixtures/README.md gives each fixture's source, fetch date and licence.
 */

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];

function located(text: string): {
  shapes: string[];
  reason: string | undefined;
  geometry: readonly WarningGeometry[];
} {
  const r = locateText(text, "en", WORLD);
  const shapes = r.geometry.map((g) => {
    const n = shapePositions(g.shape).length;
    return `${g.shape.type}(${n})`;
  });
  return { shapes, reason: r.unlocatedReason, geometry: r.geometry };
}

/** The text of each shape's span: every position stays traceable to the text it was read from. */
function spans(text: string, geometry: readonly WarningGeometry[]): string[] {
  return geometry.map((g) =>
    g.provenance === "parsed" ? text.slice(g.span.start, g.span.end) : ""
  );
}

const own = (key: string): NavWarnIdentifier => ({
  authority: key.split("-")[0] ?? "",
  number: Number(key.split("-")[1]),
  year: Number(key.split("-")[2]),
  key: key as WarningKey
});

describe("1. an extent the shapes do not show is said", () => {
  // fixtures/amsa/2026-12-12/Home.html, AUSCOAST WARNING 372/26.
  const AUSCOAST_372 = [
    "SPECIAL PURPOSE VESSEL SHARK 1 / T2DT6 / 572762220 CONDUCTING UNDERWATER OPERATIONS 5NM EITHER SIDE OF CENTRE LINE:",
    "12-19.40S 130-40.03E",
    "12-12.14S 130-31.74E",
    "11-58.82S 130-28.87E",
    "11-57.01S 130-02.84E",
    "11-53.58S 129-57.71E",
    "11-45.72S 129-57.49E",
    "11-15.98S 129-59.74E",
    "10-54.89S 130-11.43E",
    "10-42.90S 131-44.69E",
    "1.0NM CLEARANCE REQUESTED."
  ].join("\n");

  test("a width either side of a centre line: the line is drawn and the width is named", () => {
    // Before: nine points and no reason.
    expect(located(AUSCOAST_372)).toMatchObject({
      shapes: ["LineString(9)"],
      reason:
        'the shapes do not show all the text states: "5NM EITHER SIDE OF CENTRE LINE" is a width that is not drawn, and 1 more'
    });
  });

  // fixtures/ihm-navarea-iii/2026-12-12/Index_navareas_eng.xml, NAVAREA III 0124/22.
  const NAVAREA_III_124 = [
    "WAR RISK AREA",
    "1. WAR RISK AREA, IN NORTHWESTERN PART OF BLACK SEA TO NORTHERN OF LINE ",
    "45-12.2N  029-41.1E",
    "45-11.5N  029-41.4E",
    "45-11.5N  033-10.5E",
    "FROM 19 MAR 22 UNTIL FURTHER NOTICE.",
    "2.- CANCEL NAVAREA III 0119/22 AND THIS PARAGRAPH"
  ].join("\n");

  test("the sea on one side of a line: the line is drawn, not closed, and the side is named", () => {
    // Before: a closed triangle, smaller than the area meant, and no reason.
    const r = located(NAVAREA_III_124);
    expect([r.shapes, r.reason]).toEqual([
      ["LineString(3)"],
      'the shapes do not show all the text states: "TO NORTHERN OF LINE" is the sea on one side of a line, which is not drawn'
    ]);
  });

  test.each([
    ["NORTH OF THE LINE", "AREA NORTH OF THE LINE JOINING"],
    ["SOUTHWARD OF LINE", "AREA SOUTHWARD OF LINE"],
    ["WEST OF A LINE", "WATERS WEST OF A LINE"],
    ["NORTH-EAST OF LINE", "AREA NORTH-EAST OF LINE"],
    ["SEA ICE LIMIT", "1.SEA ICE LIMIT"]
  ])("%s before four corners is a line with the side named", (phrase, heading) => {
    const text = `${heading}\n55-00.0N 020-00.0E\n55-10.0N 020-30.0E\n55-20.0N 021-00.0E\n55-30.0N 021-30.0E\n`;
    const r = located(text);
    expect([r.shapes, r.reason?.includes(`"${phrase}" is the sea on one side of a line`)]).toEqual([
      ["LineString(4)"],
      true
    ]);
  });

  // fixtures/ihm-navarea-iii/2026-12-12/Index_navareas_eng.xml, NAVAREA III 0092/22 (excerpt).
  const NAVAREA_III_92 = [
    "1.- DUE TO MINE DANGER NAVIGATION PROHIBITED UNTILL FURTHER NOTICE IN AREA BOUNDED BY:",
    "A",
    "46-04.0N   033-12.8E",
    "46-03.1N   033-13.9E",
    "45-55.6N   033-08.1E",
    "45-57.3N   032-54.5E",
    "46-00.9N   033-06.8E",
    "B",
    "46-06.4N   032-05.4E",
    "45-57.4N   032-53.3E",
    "45-49.2N   032-47.0E",
    "45-59.7N   032-02.4E",
    "C",
    "46-09.4N   032-06.6E",
    "46-07.0N   032-05.5E",
    "45-58.2N   032-54.2E",
    "45-59.5N   033-05.5E",
    "46-00.9N   033-05.5E",
    "46-00.9N   033-04.8E  AND COASTLINE",
    "D",
    "46-32.4N   031-01.2E",
    "46-32.6N   031-26.3E",
    "46-28.0N   031-27.9E",
    "46-27.9N   031-00.8E"
  ].join("\n");

  test("letters alone on a line part areas; a coast that closes one is named", () => {
    // Before: 20 points and the reason `"B" is text next to a position that was not read`.
    const r = located(NAVAREA_III_92);
    expect([r.shapes, r.reason]).toEqual([
      ["Polygon(6)", "Polygon(5)", "Polygon(7)", "Polygon(5)"],
      'the shapes do not show all the text states: "AND COASTLINE" is a coast that bounds the area, which is not drawn'
    ]);
  });

  test("without a list letter after it, a coast does not join two lists into one area", () => {
    const text =
      "AREA BOUNDED BY 55-00.0N 020-00.0E, 55-10.0N 020-30.0E, 55-20.0N 021-00.0E AND COASTLINE. " +
      "AREA BOUNDED BY 56-00.0N 020-00.0E, 56-10.0N 020-30.0E, 56-20.0N 021-00.0E.";
    expect(located(text).shapes).toEqual(["Polygon(4)", "Polygon(4)"]);
  });

  // fixtures/ihm-navarea-iii/2026-12-12/Index_navareas_eng.xml, NAVAREA III 0034/24 (excerpt).
  test("a width of a track or channel is named", () => {
    const text = [
      "ROUTE No. 2: DOUBLE ROUTE FOR VESSELS WITH A DRAFT GREATER THAN 12 METERS. DOUBLE PATH WIDTH: 3 NM. CENTERLINE COORDINATES:",
      "45-03.90N 030-18.50E",
      "45-33.80N 030-36.90E",
      "46-00.00N 030-57.80E"
    ].join("\n");
    expect(located(text)).toMatchObject({
      shapes: ["LineString(3)"],
      reason:
        'the shapes do not show all the text states: "PATH WIDTH: 3 NM" is a width that is not drawn'
    });
  });

  // fixtures/shn-coastal/2026-12-12/RadioavisosNauticos-op9.html, R-0214/26.
  test("an area given by two positions is named, since two points do not draw it", () => {
    const text = [
      "VESSEL FUGRO SUPPORTER PERFORMS HYDOGRAPHIC AND OCEANOGRAPHIC ",
      "TASKS IN THE AREA BOUNDED BY: ",
      "",
      "34-56.00S 054-54.00W",
      "35-46.30S 052-23.10W",
      ""
    ].join("\n");
    expect(located(text)).toMatchObject({
      shapes: ["Point(1)", "Point(1)"],
      reason:
        'the shapes do not show all the text states: "34-56.00S 054-54.00W\n35-46.30S 052-23.10W" is an area given by two positions, which is not drawn'.replace(
          "\n",
          " "
        )
    });
  });

  // fixtures/shn-coastal/2026-12-12/RadioavisosNauticos-op9.html, P-0057/26.
  test("a radius no circle took is named", () => {
    const text = [
      "TWO UNMARKED BUOY MOORING SYSTEMS, OF A 450-METRE RADIUS EACH, ",
      "CENTRED IN THE FOLLOWING POSITIONS: ",
      "A- 41-37.82 S  064-57.04 W",
      "B- 41-37.90 S  064-55.47 W"
    ].join("\n");
    // Before: two points and the reason `"A" is text next to a position`; with the letters
    // read, the radius would have gone unsaid.
    expect(located(text)).toMatchObject({
      shapes: ["Point(1)", "Point(1)"],
      reason:
        'the shapes do not show all the text states: "450-METRE RADIUS" is a radius that is not drawn'
    });
  });

  test("a radius a circle drew is not named", () => {
    expect(located("LIGHT BUOY 55-00.0N 020-00.0E 5 NM RADIUS.").reason).toBeUndefined();
  });

  test("a distance to keep clear is left a point, as plan §5 has it, and named", () => {
    // AMSA AUSCOAST 364/26: a rig drawn as a point, 2.5 NM to keep clear of it.
    expect(
      located("DRILL RIG IN POSITION 38-48.00S 142-52.10E\n2.5 NM CLEARANCE REQUESTED.")
    ).toMatchObject({
      shapes: ["Point(1)"],
      reason:
        'the shapes do not show all the text states: "2.5 NM CLEARANCE" is a distance to keep clear, which is not drawn'
    });
  });

  test.each([
    ["10 MN RECEIPT REQUESTED", "10 MN RECEIPT"],
    ["2 MN OF BERTH IS REQUIRED", "2 MN OF BERTH"],
    ["10 NM. WIDE BERTH", "10 NM. WIDE BERTH"],
    ["KEEP A 5-CABLE BERTH", "5-CABLE BERTH"],
    ["1 NM SECURITY BERTH", "1 NM SECURITY BERTH"],
    ["500 METRE SAFETY ZONE", "500 METRE SAFETY ZONE"],
    ["GIVE A WIDE BERTH 1.0NM", "WIDE BERTH 1.0NM"],
    ["MAINTAIN A SAFE DISTANCE OF 500 METERS", "SAFE DISTANCE OF 500 METERS"],
    ["KEEP A SAFETY DISTANCE OF 0,5 NM", "SAFETY DISTANCE OF 0,5 NM"],
    ["6 NM FROM THE STERN", "6 NM FROM THE STERN"]
  ])("a distance to keep clear, %s, is named", (wording, phrase) => {
    expect(located(`PLATFORM 42-08.43N 030-11.00E. ${wording}.`).reason).toBe(
      `the shapes do not show all the text states: "${phrase}" is a distance to keep clear, which is not drawn`
    );
  });

  test("a berth with no distance names nothing", () => {
    expect(
      located("PLATFORM 42-08.43N 030-11.00E. WIDE RECEIPT IS REQUESTED.").reason
    ).toBeUndefined();
  });

  test("with positions not read too, both are said", () => {
    const text = `${AUSCOAST_372.replace("12-12.14S", "12-12.14X")}`;
    const r = located(text);
    expect([
      r.reason?.startsWith("part of the text was not read as a position: "),
      r.reason?.includes('; the shapes do not show all the text states: "5NM EITHER SIDE')
    ]).toEqual([true, true]);
  });
});

describe("2 and 10. list letters with a colon, alone on a line, with a hyphen, glued", () => {
  // fixtures/kystverket-navarea-xix/2026-12-12/navareaxixvarsler.html, NAVAREA XIX 144/26.
  const NAVAREA_XIX_144 = [
    "NAVAREA XIX 144/26",
    "BARENTS SEA",
    "1. ROCKET LAUNCHING SCHEDULED 0600 TO 2100 UTC DAILY 11 TO 15 DEC 26. AREA DANGEROUS TO NAVIGATION DUE TO ROCKET CARRIER ELEMENTS FALL IN AREA BOUNDED BY:",
    "",
    "A: 73-01.32N 030-54.14E",
    "B: 71-53.10N 032-54.52E",
    "C: 71-39.35N 031-25.13E",
    "D: 72-47.11N 029-27.53E",
    "E: 73-01.32N 030-54.14E",
    "",
    "2. CANCEL THIS MSG 152200 DEC 26 UTC"
  ].join("\n");

  test("corners lettered with a colon are one area", () => {
    // Before: five points and no reason.
    const r = located(NAVAREA_XIX_144);
    expect([r.shapes, r.reason, spans(NAVAREA_XIX_144, r.geometry)]).toEqual([
      ["Polygon(5)"],
      undefined,
      [
        "73-01.32N 030-54.14E\nB: 71-53.10N 032-54.52E\nC: 71-39.35N 031-25.13E\nD: 72-47.11N 029-27.53E\nE: 73-01.32N 030-54.14E"
      ]
    ]);
  });

  // fixtures/ihm-navarea-iii/2026-12-12/Index_navareas_eng.xml, NAVAREA III 0169/26 (excerpt).
  test("letters alone on a line part two dotted lines", () => {
    const text = [
      "FOLLOWING THE DOTTED LINE:",
      "A",
      "42 11,718N 009 59,778E",
      "41 55.463N 010 06.575E",
      "41 48.921N 010 22.386E",
      "B",
      "41 24,536N 006 10,312E",
      "41 15,352N 006 42,299E",
      "WIDE RECEIPT IS REQUESTED"
    ].join("\n");
    // Before: points, and the reason `"B" is text next to a position that was not read`.
    expect(located(text)).toMatchObject({
      shapes: ["LineString(3)", "LineString(2)"],
      reason: undefined
    });
  });

  // fixtures/shn-navarea-vi/2026-12-12/RadioavisosNauticos-op8.html, NAVAREA VI 0425/26.
  test("area letters with a hyphen glued to the latitude", () => {
    const text = [
      "4.ICEBERGS AREA",
      "A-57-00S 020-00W 48-00S 020-00W 43-00S 030-00W 49-00S 045-00W 61-00S 045-00W",
      "B-49-00S 045-00W 61-00S 045-00W 55-00S 054-00W 65-00S 054-00W",
      "C-65-00S 054-00W 55-00S 054-00W 61-00S 067-16W 67-00S 067-16W",
      "REPORT POSITION, TIME AND SIZE OF ICEBERGS"
    ].join("\n");
    const r = located(text);
    expect([r.shapes, r.reason, spans(text, r.geometry)[0]]).toEqual([
      ["Polygon(6)", "Polygon(5)", "Polygon(5)"],
      undefined,
      "57-00S 020-00W 48-00S 020-00W 43-00S 030-00W 49-00S 045-00W 61-00S 045-00W"
    ]);
  });

  // fixtures/shn-coastal/2026-12-12/RadioavisosNauticos-op9.html, P-0083/26.
  test("a list letter and stop glued to the latitude", () => {
    const text = [
      "THREE FOUL GROUNDS REPORTED.",
      "POSSIBLE DERELICT FISHING GEAR:",
      "",
      "A.38-59.17S        061-55.46W",
      "B.38-59.19S        061-55.42W",
      "C.38-59.21S        061-55.45W"
    ].join("\n");
    // Before: no position, `"A.38-59.17S" is text next to a position that was not read`.
    expect(located(text)).toMatchObject({
      shapes: ["Point(1)", "Point(1)", "Point(1)"],
      reason: undefined
    });
  });

  // fixtures/shn-coastal/2026-12-12/RadioavisosNauticos-op9.html, P-0014/26.
  test("letters before a spaced hyphen; a length of cable is no line word", () => {
    const text = [
      "ANCHORAGE AREA IN SECTOR DETAILED BELOW.",
      "EACH COMPREHENDS A 27-METRE ANCHOR CHAIN AND 110 METRES OF CABLE",
      "MARKED WITH ORANGE AND YELLOW BUOYS",
      "A - 41-07.06S 065-08.14W",
      "B - 41-07.74S 065-08.16W",
      "C - 41-07.65S 065-08.27W",
      "D - 41-07.07S 065-08.28W"
    ].join("\n");
    expect(located(text)).toMatchObject({ shapes: ["Polygon(5)"], reason: undefined });
  });

  // fixtures/shn-coastal/2026-12-12/RadioavisosNauticos-op9.html, Q-0172/26 (excerpt).
  test("hemispheres in brackets after an acute accent as the minute mark", () => {
    const text = [
      "IN THE AREA BOUNDED BY:",
      "A: 35-20,680´(S) 056-26,320´(W) ",
      "B: 35-00,406´(S) 054-55,713´(W) ",
      "C: 34-57,951´(S) 053-49,581´(W) ",
      "D: 35-51,918´(S) 052-22,014´(W) ",
      "E: 37-31,726´(S) 053-49,108´(W) ",
      "F: 37-53,818´(S) 055-15,256 (W) "
    ].join("\n");
    const r = located(text);
    expect([r.shapes, r.reason, r.geometry[0]?.shape.coordinates]).toEqual([
      ["Polygon(7)"],
      undefined,
      [
        [
          [-(56 + 26.32 / 60), -(35 + 20.68 / 60)],
          [-(54 + 55.713 / 60), -(35 + 0.406 / 60)],
          [-(53 + 49.581 / 60), -(34 + 57.951 / 60)],
          [-(52 + 22.014 / 60), -(35 + 51.918 / 60)],
          [-(53 + 49.108 / 60), -(37 + 31.726 / 60)],
          [-(55 + 15.256 / 60), -(37 + 53.818 / 60)],
          [-(56 + 26.32 / 60), -(35 + 20.68 / 60)]
        ]
      ]
    ]);
  });

  test("a word that ends in a letter before a hyphen is no list letter", () => {
    // `E-H` names points; `THE` before `-` ends in a letter that does not start the word.
    expect(readPositions("BETWEEN THE POINTS E-H 55-00.0N 020-00.0E").positions).toHaveLength(1);
    expect(located("THE- 55-00.0N 020-00.0E").reason).toBeUndefined();
  });
});

describe("3. a box written by its sides", () => {
  test.each([
    // fixtures/amsa/2026-12-12/Home.html, AUSCOAST 387, 120, 352, 369, 371/26.
    [
      "387/26",
      "CONDUCTING SURVEY IN AN AREA BOUNDED BY 39-36.00 S TO 41-00.00 S AND 146-36.00 E TO 146-57.00 E\n1.0NM CLEARANCE REQUESTED.",
      [146.6, -41, 146.95, -39.6]
    ],
    [
      "120/26",
      "UNDERWATER OPERATIONS IN AN AREA BOUNDED BY 12-54.90S TO 12-59.90S AND 124-25.10E TO 124-35.10E\n2.5NM CLEARANCE REQUESTED.",
      [124 + 25.1 / 60, -(12 + 59.9 / 60), 124 + 35.1 / 60, -(12 + 54.9 / 60)]
    ],
    [
      "352/26",
      "UNDERWATER OPERATIONS IN AN AREA BOUNDED BY 19-38.85S TO 19 44.89S AND 115-43.84E TO 115 56.08E\n1.0NM CLEARANCE REQUESTED.",
      [115 + 43.84 / 60, -(19 + 44.89 / 60), 115 + 56.08 / 60, -(19 + 38.85 / 60)]
    ],
    [
      "369/26",
      "UNDERWATER OPERATIONS IN AN AREA BOUNDED BY 21-19.53 S TO 21-25.13 S AND 114-03.15 E TO 114-06.77 E\n1.0NM CLEARANCE REQUESTED.",
      [114 + 3.15 / 60, -(21 + 25.13 / 60), 114 + 6.77 / 60, -(21 + 19.53 / 60)]
    ],
    [
      "371/26",
      "SEISMIC SURVEY IN AN AREA BOUNDED BY 12-30S TO 16-44S AND 139-39E TO 140-55E\n1.0NM CLEARANCE REQUESTED.",
      [139 + 39 / 60, -(16 + 44 / 60), 140 + 55 / 60, -12.5]
    ]
  ])("AUSCOAST %s is a rectangle spanning the whole phrase", (_n, text, [w, s, e, n]) => {
    // Before: no position, `"39-36.00 S" is a latitude with no longitude, and 3 more`.
    const r = located(text);
    const span = spans(text, r.geometry)[0] ?? "";
    const clearance = text.slice(text.indexOf("\n") + 1, text.indexOf(" REQUESTED"));
    expect([r.shapes, r.reason, r.geometry[0]?.shape.coordinates, span]).toEqual([
      ["Polygon(5)"],
      `the shapes do not show all the text states: "${clearance}" is a distance to keep clear, which is not drawn`,
      [
        [
          [w, s],
          [e, s],
          [e, n],
          [w, n],
          [w, s]
        ]
      ],
      text.slice(text.indexOf("BOUNDED"), text.indexOf("\n"))
    ]);
  });

  test("the sides of a box in each wording, and none without words that say so", () => {
    const sides = ["36-30N", "37-00N", "122-00W", "123-00W"];
    const wrong: string[] = [];
    for (const lead of ["BOUNDED BY ", "BOUND BY: ", "BETWEEN ", "BETWEEN LATITUDES "]) {
      for (const joint of [" TO ", " AND ", " ", "\n", ", ", " - "]) {
        for (const middle of [" AND ", ", ", " ", "\n", ", AND LONGITUDES "]) {
          const [s, n, e, w] = sides;
          const text = `SURVEY IN AREA ${lead}${s}${joint}${n}${middle}${e}${joint}${w}`;
          const r = located(text);
          const ring = r.geometry[0]?.shape.coordinates;
          const want = [
            [
              [-123, 36.5],
              [-122, 36.5],
              [-122, 37],
              [-123, 37],
              [-123, 36.5]
            ]
          ];
          if (JSON.stringify([ring, r.reason]) !== JSON.stringify([want, undefined])) {
            wrong.push(`${text}: ${JSON.stringify(ring)} ${r.reason ?? ""}`);
          }
        }
      }
    }
    // Before: only `BOUNDED BY` with `TO` or `-` in each axis and `AND` between them.
    expect(wrong).toEqual([]);
    expect(located("SURVEY 36-30N TO 37-00N AND 122-00W TO 123-00W").shapes).toEqual([]);
    expect(located("BETWEEN 36-30N 122-00W AND 37-00N 123-00W").shapes).toEqual(["LineString(2)"]);
  });

  test("a box with a side that is no coordinate is not read, and its coordinates are named", () => {
    const r = located("AREA BOUNDED BY 39-36.00 S TO 41-00.00 S AND 146-36.00 E TO 146-75.00 E");
    expect([r.shapes, r.reason?.startsWith("no position could be read from the text")]).toEqual([
      [],
      true
    ]);
  });

  test("a box across more than 180° of longitude is not read", () => {
    const r = located("AREA BOUNDED BY 10-00S TO 12-00S AND 170-00E TO 170-00W");
    expect(r.shapes).toEqual([]);
  });
});

describe("4 and 9. MN and MILES are nautical miles after a number", () => {
  // fixtures/ihm-navarea-iii/2026-12-12/Index_navareas_eng.xml, NAVAREA III 0170/26 (excerpt).
  test("`10 MN` after an area is an amount, not text that breaks the list", () => {
    const text = [
      "IN AREA DELIMITED BY:",
      "43 02.34N-031 34.81E",
      "43 04.72N-031 34.75E",
      "43 04.78N-031 39.98E",
      "43 02.40N-031 40.03E",
      "10 MN RECEIPT REQUESTED"
    ].join("\n");
    // Before: four points and `"10 MN" is text next to a position that was not read as one`.
    // Now the platform's box, and the 10 NM to keep clear of it named as not drawn.
    expect(located(text)).toMatchObject({
      shapes: ["Polygon(5)"],
      reason:
        'the shapes do not show all the text states: "10 MN RECEIPT" is a distance to keep clear, which is not drawn'
    });
  });

  test("`2 MN OF BERTH` after a dotted line (NAVAREA III 0171/26) leaves the line whole", () => {
    const text =
      "ALONG THE DOTTED LINE:\n35 24.98N 024 56.13E\n35 28.18N 024 56.56E\n2 MN OF BERTH IS REQUIRED";
    expect(located(text).shapes).toEqual(["LineString(2)"]);
  });

  test("a radius in MN is a circle of nautical miles", () => {
    const [g] = locateText("PSN 55-00.0N 020-00.0E 2 MN RADIUS.", "en", WORLD).geometry;
    const ring = g === undefined ? [] : shapePositions(g.shape);
    const north = ring.reduce((top, p) => Math.max(top, p[1]), -90);
    expect(Math.round((north - 55) * 60 * 100) / 100).toBe(2);
  });

  // fixtures/hhi-hr/2026-12-12/radio-navigational-warnings.html, HHI 436/26 and 437/26.
  test.each([
    [
      "436/26",
      "WORKS IN PROGRESS IN AREA OF PLATFORM IRENA 3 IN POSITION 45-03,7N 013-07,6E.\nNAVIGATION IN RADIUS 2 MILES FROM POSITION, PROHIBITED. WIDE BERTH REQUESTED."
    ],
    [
      "437/26",
      "UNTIL FURTHER NOTICE, M/V ''MICOPERI TRENTA'' CONDUCTING WORKS ON POSITION 44-58,7N 013-07,8E (WGS 84).\nNAVIGATION IN RADIUS 2 MILES FROM POSITION, PROHIBITED."
    ]
  ])("HHI %s: `RADIUS 2 MILES FROM POSITION` is a circle of 2 NM", (_n, text) => {
    // Before: a point and no reason.
    const r = located(text);
    const ring = r.geometry[0] === undefined ? [] : shapePositions(r.geometry[0].shape);
    const lat =
      Number(/(\d\d)-(\d\d,\d)N/.exec(text)?.[1]) +
      Number(/\d\d-(\d\d),(\d)N/.exec(text)?.slice(1).join(".")) / 60;
    const north = ring.reduce((top, p) => Math.max(top, p[1]), -90);
    expect([r.shapes, r.reason, Math.round((north - lat) * 60 * 100) / 100]).toEqual([
      ["Polygon(37)"],
      undefined,
      2
    ]);
  });

  test("a radius that gives a centre of its own after it is that centre's", () => {
    const r = located("BUOY 55-00.0N 020-00.0E. RADIUS 2 MILES FROM POSITION 56-00.0N 021-00.0E.");
    expect(r.shapes).toEqual(["Point(1)", "Polygon(37)"]);
  });

  test("a radius that names a position after the next item's letter is that item's", () => {
    // `D)` has no position: the radius is no shape's, as before the back reference.
    expect(located("PSN 55-00.0N 020-00.0E D) WITHIN 5 NM OF PSN.").shapes).toEqual(["Point(1)"]);
    // A figure in brackets is no item's number (HHI 437/26 writes `(WGS 84).`).
    expect(
      located("PSN 55-00.0N 020-00.0E (WGS 84). RADIUS 2 MILES FROM POSITION.").shapes
    ).toEqual(["Polygon(37)"]);
  });

  test("MN with no number before it is no unit", () => {
    // In every recorded text MN follows a number (IHM NAVAREA III 0132, 0160, 0170, 0171/26);
    // a word MN alone is a name, and the radius after the position is still its own.
    expect(located("VESSEL MN ARGO 55-00.0N 020-00.0E 5 NM RADIUS.").shapes).toEqual([
      "Polygon(37)"
    ]);
    expect(located("VESSEL 55-00.0N 020-00.0E MN 5 RADIUS.").shapes).toEqual(["Point(1)"]);
  });
});

describe("5 and 11. end times read late, never early", () => {
  const ISSUED = Date.parse("2026-11-20T00:00:00Z");
  const READ = Date.parse("2026-12-12T00:00:00Z");
  const end = (text: string, key = "NAVAREAIII-1-2026"): string | undefined =>
    readTextEnd(text, own(key), ISSUED, READ).validUntil;

  test.each([
    // fixtures/kystverket-navarea-xix/2026-12-12/navareaxixvarsler.html, NAVAREA XIX 144/26.
    ["2. CANCEL THIS MSG 152200 DEC 26 UTC", "2026-12-15T22:00:00.000Z"],
    // fixtures/ihm-navarea-iii/2026-12-12/Index_navareas_eng.xml, NAVAREA III 0179/26.
    ["2. CANCEL THIS MESSAGE 122059Z JAN 27.", "2027-01-12T20:59:00.000Z"],
    // NAVAREA III 0178/26.
    ["5. CANCEL THIS MESSAGE AT 072200 UTC JAN27", "2027-01-07T22:00:00.000Z"],
    // NAVAREA III 0170/26: no zone, read at UTC-12.
    ["CANCEL THIS MSG 282059 JAN 27", "2027-01-29T08:59:00.000Z"],
    // fixtures/dhn-navarea-xvi/2026-12-12/radioavisos-warnings.html, NAVAREA XVI 108/26.
    ["CANCEL THIS MESSAGE 120100 UTC DIC 26", "2026-12-12T01:00:00.000Z"]
  ])("`%s` ends at %s", (text, iso) => {
    expect(end(text)).toBe(iso);
  });

  test("NAVAREA III 0170/26 issued after 282059 JAN 27 in UTC still ends that day at UTC-12", () => {
    const issued = Date.parse("2027-01-29T00:00:00Z");
    const at = (text: string): string | undefined =>
      readTextEnd(text, own("NAVAREAIII-1-2026"), issued, READ).validUntil;
    // Before: 2028-01-29T08:59Z, the year chosen before the zone was applied.
    expect([at("CANCEL THIS MSG 282059 JAN 27"), at("CANCEL THIS MSG 282059 JAN")]).toEqual([
      "2027-01-29T08:59:00.000Z",
      "2027-01-29T08:59:00.000Z"
    ]);
  });

  test("HHI's IS CANCELLED AFTER FIRST BROADCAST is no cancellation", () => {
    // fixtures/hhi-hr/2026-12-12/radio-navigational-warnings.html.
    expect(
      readTextEnd(
        "THIS WARNING IS CANCELLED AFTER FIRST BROADCAST 121200 UTC DEC 26.",
        own("HHI-450-2026"),
        ISSUED,
        READ
      )
    ).toEqual({ cancels: [] });
  });
});

describe("7 and 12. cancellations by series", () => {
  test.each([
    // fixtures/ihm-navarea-iii/2026-12-12/Index_navareas_eng.xml, NAVAREA III 0175/26.
    [
      "NAVAREAIII-175-2026",
      "3.- CANCEL NAVAREA III 0122/22 AND THIS PARAGRAPH.",
      ["NAVAREAIII-122-2022"]
    ],
    // NAVAREA III 0113/24.
    [
      "NAVAREAIII-113-2024",
      "2.- CANCEL NAVAREA III 0094/2024 AND THIS PARAGRAPH.",
      ["NAVAREAIII-94-2024"]
    ],
    // fixtures/kystverket-navarea-xix/2026-12-12/navareaxixvarsler.html, NAVAREA XIX 145/26.
    ["NAVAREAXIX-145-2026", "2. CANCEL NAVAREA XIX 143/26", ["NAVAREAXIX-143-2026"]],
    [
      "NAVAREAXIX-145-2026",
      "CANCEL NAVAREA XIX 12/26, 13/26 AND 14/26",
      ["NAVAREAXIX-12-2026", "NAVAREAXIX-13-2026", "NAVAREAXIX-14-2026"]
    ],
    ["NAVAREAX-133-2026", "CANCEL NAVAREA X 129/26", ["NAVAREAX-129-2026"]],
    [
      "AUSCOASTWARNING-390-2026",
      "CANCEL AUSCOAST WARNING 380/26 AND 381/26",
      ["AUSCOASTWARNING-380-2026", "AUSCOASTWARNING-381-2026"]
    ],
    ["AUSCOASTWARNING-390-2026", "CANCEL AUSCOAST 389/26", ["AUSCOASTWARNING-389-2026"]],
    ["AUSCOASTWARNING-390-2026", "CANCEL AUSCOAST WARNINGS 388/26", ["AUSCOASTWARNING-388-2026"]],
    ["SEASAFETYMESSAGE-39-2026", "CANCEL SEA SAFETY MESSAGE 038/26", ["SEASAFETYMESSAGE-38-2026"]],
    // fixtures/ukho-rnw/2026-12-12/RadioNavigationalWarnings.html, WZ 802/26 and NAVAREA I 260/26.
    ["WZ-802-2026", "2. CANCEL WZ 689/26.", ["WZ-689-2026"]],
    ["NAVAREAI-260-2026", "2. CANCEL NAVAREA I 258/26.", ["NAVAREAI-258-2026"]],
    ["NAVAREAI-260-2026", "2. cancel navarea i 258/26.", ["NAVAREAI-258-2026"]],
    // fixtures/nga-msi/2026-12-15/: HYDROPAC 1772/26, HYDROLANT 585/26, a list over two lines.
    ["HYDROPAC-1772-2026", "2. CANCEL HYDROPAC 1586/26.", ["HYDROPAC-1586-2026"]],
    ["HYDROLANT-585-2026", "2. CANCEL HYDROLANT 579/26.", ["HYDROLANT-579-2026"]],
    [
      "HYDROARC-1-2026",
      "CANCEL HYDROARC 101/25, 102/25,\n   103/25.",
      ["HYDROARC-101-2025", "HYDROARC-102-2025", "HYDROARC-103-2025"]
    ],
    [
      "NAVAREAIV-1194-2026",
      "2. CANCEL NAVAREA IV 1180/26 AND 1181/26.",
      ["NAVAREAIV-1180-2026", "NAVAREAIV-1181-2026"]
    ]
  ])("%s: `%s`", (key, text, keys) => {
    expect(readSeriesCancellations(text, key as WarningKey)).toEqual(keys);
  });

  test("a warning never cancels itself", () => {
    expect(
      readSeriesCancellations(
        "CANCEL NAVAREA XIX 145/26 AND 143/26. CANCEL WZ 802/26.",
        "NAVAREAXIX-145-2026" as WarningKey
      )
    ).toEqual(["NAVAREAXIX-143-2026", "WZ-802-2026"]);
    expect(readSeriesCancellations("CANCEL WZ 802/26.", "WZ-802-2026" as WarningKey)).toEqual([]);
  });

  test("CANCELLED and a series named without a number cancel nothing", () => {
    expect(
      readSeriesCancellations(
        "NAVAREA III 0122/22 IS CANCELLED. CANCEL NAVAREA III WARNINGS. CANCELLED WZ 689/26.",
        "NAVAREAIII-1-2026" as WarningKey
      )
    ).toEqual([]);
  });
});

describe("8. degrees, minutes and seconds", () => {
  // fixtures/dhn-navarea-xvi/2026-12-12/radioavisos-warnings.html, NAVAREA XVI 110/26 and 108/26.
  test("a position in degrees, minutes and seconds is read with its span", () => {
    const text =
      "BUOY SPECIAL A1 ENTRANCE CHANNEL TO THE CALLAO PORT LIGHT SIGNAL AND TOPMARKS MISSING\n12-02-55.0S 077-09-37.5W\n";
    const r = located(text);
    expect([r.shapes, r.reason, spans(text, r.geometry), r.geometry[0]?.shape.coordinates]).toEqual(
      [
        ["Point(1)"],
        undefined,
        ["12-02-55.0S 077-09-37.5W"],
        [-(77 + 9 / 60 + 37.5 / 3600), -(12 + 2 / 60 + 55 / 3600)]
      ]
    );
  });

  test("lettered corners in degrees, minutes and seconds are one area", () => {
    const text = [
      "GUNNERY EXERCISE OF NAVAL UNITS FROM 042030 TO 120000 UTC DIC 26 IN AREA BOUNDED BY",
      "A.11-00-00S 078-08-00W",
      "B.11-00-00S 077-35-00W",
      "C.11-35-36S 077-35-00W",
      "D.11-35-36S 078-08-00W",
      "CANCEL THIS MESSAGE 120100 UTC DIC 26"
    ].join("\n");
    expect(located(text)).toMatchObject({ shapes: ["Polygon(5)"], reason: undefined });
  });

  test("their minutes and seconds are never read as a position of their own", () => {
    // Before: `02-55.0S 09-37.5W` was a position at 2°55′S 9°37.5′W.
    expect(
      readPositions("12-02-55.0S 077-09-37.5W").positions.map((p) => [p.start, p.end])
    ).toEqual([[0, 24]]);
  });

  test.each([
    ["12-02-60.0S 077-09-37.5W", "latitude seconds are 60 or more"],
    ["12-60-00S 077-09-37.5W", "latitude minutes are 60 or more"],
    ["90-00-01N 077-09-37.5W", "latitude degrees are over 90"]
  ])("%s is a problem: %s", (text, reason) => {
    const read = readPositions(text);
    expect([read.positions, read.problems[0]?.reason]).toEqual([[], reason]);
  });
});

describe("6. a grave accent is a minute mark", () => {
  // fixtures/amsa/2026-12-12/Home.html, NAVAREA X 129/26.
  test("read with the span of the text as written", () => {
    const text =
      "SPECIAL PURPOSE VESSEL LAYLA / V2YX9 / 304716000 CONDUCTING CABLE RECOVERY OPERATIONS FROM 12-24.93` S 148-41.98` E TO 17-08.43` S 153-12.03` E\n2.0NM CLEARANCE REQUESTED.";
    const r = located(text);
    expect([r.shapes, r.reason, spans(text, r.geometry)]).toEqual([
      ["LineString(2)"],
      'the shapes do not show all the text states: "2.0NM CLEARANCE" is a distance to keep clear, which is not drawn',
      ["12-24.93` S 148-41.98` E TO 17-08.43` S 153-12.03` E"]
    ]);
  });
});

describe("13. names and limits on the line before a position", () => {
  // fixtures/ukho-rnw/2026-12-17/RadioNavigationalWarnings.html, NAVAREA I 262/26 (excerpt).
  const rigs = [
    "SOUTHERN NORTH SEA: 51N TO 55N",
    "52-07.7N 003-56.4E SEAFOX 4 ACP P18-A",
    "53-03.7N 003-32.3E SHELF DRILLING WINNER ACP K17-FA-1",
    "53-41.1N 006-21.6E PROSPECTOR 1 ACP N05-A",
    "NORTH SEA: 55N TO 60N, EAST OF 5W",
    "58-25.0N 001-42.9E WEST ELARA ACP SLEIPNER B 15/9-B",
    "60-00.1N 002-22.2E SCARABEO 8"
  ].join("\n");

  test("a rig list's field names and its bands of latitude are not unread text", () => {
    // Before: `"55N" is text next to a position that was not read as one, and 4 more`.
    expect(located(rigs)).toEqual(expect.objectContaining({ reason: undefined }));
    expect(located(rigs).shapes).toHaveLength(5);
  });

  test.each([
    // A whole degree that no side or band names may be a corner the list lost.
    ["AREA BOUNDED BY 55N", "AREA BOUNDED BY 55N\n56-00.0N 005-00.0E", '"55N"'],
    ["a distance from it", "WITHIN 10 NM OF 60N\n56-00.0N 005-00.0E", '"60N"'],
    ["a side of the other axis", "NORTH OF 5W\n56-00.0N 005-00.0E", '"5W"'],
    ["a band across both axes", "005W TO 55N\n56-00.0N 005-00.0E", '"55N"'],
    ["a band on the line before", "51N TO\n55N\n56-00.0N 005-00.0E", '"55N"'],
    // A hyphen before a hemisphere or an O is part of a coordinate, not of a name.
    ["a hemisphere after a hyphen", "PLATFORM A12-N\n56-00.0N 005-00.0E", '"A12-N"'],
    ["an O after a hyphen", "PLATFORM 49/23-O\n56-00.0N 005-00.0E", '"49/23-O"']
  ])("%s stays unread text", (_name, text, quoted) => {
    expect(located(text).reason).toContain(`${quoted} is text next to a position`);
  });
});
