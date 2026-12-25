import fc from "fast-check";
import { pathDistanceM } from "../../src/foundation/distance";
import type { Position } from "../../src/foundation/geometry";
import { locateText } from "../../src/text/warning-text";

/**
 * Invariant 4, plan §5: an area or a line is never drawn smaller than the text states, or its
 * corners only as points, without a word of it.
 */

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
const CORNERS = [
  "10-00.0N 020-00.0E",
  "11-00.0N 020-00.0E",
  "11-00.0N 021-00.0E",
  "10-00.0N 021-00.0E"
];
const [A, B, C, D] = CORNERS as [string, string, string, string];
const read = (text: string) => locateText(text, "en", WORLD);
const sizes = (text: string): string[] =>
  read(text).geometry.map(({ shape: s }) =>
    s.type === "Point"
      ? "Point"
      : `${s.type} ${s.type === "Polygon" ? (s.coordinates[0]?.length ?? 1) - 1 : s.coordinates.length}`
  );

test("notes, brackets and words that lead on between the corners keep the area whole", () => {
  const joints = [
    " THENCE ",
    "; THENCE TO ",
    " AND THEN ",
    ", THEN ",
    " (NW CORNER), ",
    " (NE), ",
    " (BUOY NO 7), ",
    " SE ",
    " (POINT OF ORIGIN) ",
    " WGS84, ",
    " (WGS 84), ",
    " VIA ",
    " THROUGH "
  ];
  const wrong: string[] = [];
  fc.assert(
    fc.property(
      fc.constantFrom("AREA BOUNDED BY ", "ZONE BOUND BY: ", "AREA ENCLOSED BY "),
      fc.tuple(...[0, 1, 2].map(() => fc.constantFrom(...joints, ", ", "\n", " "))),
      fc.constantFrom("", " (SE CORNER)", " WGS84", "."),
      fc.boolean(),
      (words, between, end, brackets) => {
        const list = CORNERS.map((c) => (brackets ? `(${c})` : c));
        const text = words + list.map((c, i) => c + (between[i] ?? "")).join("") + end;
        const { unlocatedReason } = read(text);
        if (sizes(text).join() !== "Polygon 4" || unlocatedReason !== undefined) {
          wrong.push(`${text}: ${sizes(text).join()} ${unlocatedReason ?? ""}`);
        }
      }
    ),
    { numRuns: 3000 }
  );
  // Before the fix: `a, b, c (SE CORNER), d` was an area of three corners and a point.
  expect(wrong).toEqual([]);
});

test("a first or last corner in a notation that is not read leaves points, and is named", () => {
  for (const lost of ["5510.4 02011.6", "551024 0201136", "55.1733 20.1933", "55N 020E"]) {
    for (const text of [
      `AREA BOUNDED BY ${lost}, ${B}, ${C}, ${D}`,
      `AREA BOUNDED BY A. ${A} B. ${B} C. ${C} D. ${lost}`,
      `PIPELINE FROM ${lost} TO ${B} TO ${C}`
    ]) {
      const { unlocatedReason } = read(text);
      // Before the fix: the shape of the others, with no word of it.
      expect([text, new Set(sizes(text))]).toEqual([text, new Set(["Point"])]);
      expect(unlocatedReason).toContain(`"${lost}" is a position in a notation that is not read`);
    }
  }
});

test("numbers and letters may stand after the corners, or start over at each", () => {
  const wrong: string[] = [];
  for (const [heading, want] of [
    ["AREA BOUNDED BY: ", "Polygon 4"],
    ["SURVEY AREA. DEPTH 20 M. POSITIONS: ", "Polygon 4"],
    ["LINE JOINING ", "LineString 4"]
  ] as const) {
    for (const mark of [" (A)", " A)", " A.", " A:", " (1)", " 1)", " 1."]) {
      for (const joint of [" ", ", ", "\n", " - ", " AND "]) {
        const list = CORNERS.map(
          (c, i) => c + mark.replace(/[A1]/, (m) => (m === "A" ? "ABCD" : "1234")[i] ?? "")
        );
        const text = heading + list.join(joint);
        const { unlocatedReason } = read(text);
        if (sizes(text).join() !== want || unlocatedReason !== undefined) {
          wrong.push(`${text}: ${sizes(text).join()} ${unlocatedReason ?? ""}`);
        }
        // One that is not read is a corner all the same.
        const lost = read(text.replace(A, "10X00.0N 020-00.0E"));
        if (lost.geometry.length !== 3 || lost.unlocatedReason?.includes("not drawn") !== true) {
          wrong.push(`${text} without its first corner`);
        }
      }
    }
  }
  // Before the fix: the first corner a point, and an area of the other three with no word of it.
  expect(wrong).toEqual([]);
  // A slip in the numbers leaves points, and says so.
  expect(read(`AREA BOUNDED BY 1. ${A} 1. ${B} 1. ${C}`).unlocatedReason).toContain("is an area");
});

test("a letter with no mark right before a position numbers a corner or starts an area", () => {
  // NAVAREA III 0092/22 writes its letters alone on their lines.
  for (const [a, b] of [
    ["A ", "B "],
    ["1. A ", "2. A "],
    ["A\n", "B\n"]
  ] as const) {
    for (const joint of [".\n", "\n"]) {
      const text = `AREAS BOUNDED BY:\n${a}${CORNERS.join(", ")}${joint}${b}${CORNERS.join(", ")}`;
      expect([text, sizes(text), read(text).unlocatedReason]).toEqual([
        text,
        ["Polygon 4", "Polygon 4"],
        undefined
      ]);
    }
  }
  // Before the fix: one area of eight corners, and no word of it.
  expect(sizes(`AREA BOUNDED BY\nA ${A}\nB ${B}\nC ${C}`)).toEqual(["Polygon 3"]);
  expect(sizes(`WRECK ${A} AND\nA RADIUS OF 2 NM`)).toEqual(["Polygon 36"]);
});

test("positions side by side are never points in silence when the text has a word for an area or a line", () => {
  // One rule for each heading that no other rule knows.
  const words =
    "AREA AREAS ZONE SECTOR POLYGON BOUNDED LIMITS LINE LINES TRACK TRACKLINE ROUTE CABLE PIPELINE CHANNEL CORRIDOR ALONG BETWEEN";
  const others =
    "SURVEY WORKS PROGRESS. VIA THROUGH GEAR MARKED BY THE OLD NEW NORTHERN OF FROM PIER, NAMED 5 UNTIL 12 DEC: POSITIONS";
  const phrase = fc.array(fc.constantFrom(...others.split(" ")), { maxLength: 5 });
  fc.assert(
    fc.property(
      fc.constantFrom(...words.split(" ")),
      phrase,
      phrase,
      fc.constantFrom(", ", " ", "\n", "; "),
      fc.integer({ min: 2, max: 4 }),
      (word, before, after, joint, n) => {
        const text = `${[...before, word, ...after].join(" ")} ${CORNERS.slice(0, n).join(joint)}`;
        const { geometry, unlocatedReason } = read(text);
        if (geometry.every((g) => g.shape.type === "Point") && unlocatedReason === undefined) {
          throw new Error(text);
        }
      }
    ),
    { numRuns: 3000 }
  );
  // HHI, June 2026: before the fix the second line was two points, and nothing was said.
  const hhi = `GEOPHYSICAL WORKS BETWEEN POSITIONS:\n1) LUKORAN ${A}; ${B}\n2) UGLJAN ${C}; ${D}`;
  expect([sizes(hhi), read(hhi).unlocatedReason]).toEqual([
    ["LineString 2", "Point", "Point"],
    `the shapes do not show all the text states: "${C}; ${D}" may be an area or a line, which is not drawn`
  ]);
  expect(read(`WRECKS IN ${CORNERS.join(", ")}`).unlocatedReason).toBeUndefined();
});

test("no area is drawn without a corner whose hemisphere letter is doubled or has another beside it", () => {
  const wrong: string[] = [];
  const pairs = [..."NSEW"].flatMap((a) => [..."NSEW"].map((b) => a + b));
  for (const joint of [", ", "\n", "; "]) {
    for (const mark of [" ", ".00 ", "-00 ", '-00.0" ']) {
      const list = CORNERS.map((c) => c.replace(/\.0/g, mark));
      for (const [i, corner] of list.entries()) {
        for (const pair of pairs) {
          for (const damaged of [corner.replace("N", pair), corner.replace("E", pair)]) {
            const corners = list.map((c, k) => (k === i ? damaged : c));
            const text = `AREA BOUNDED BY ${corners.join(joint)}`;
            const reason = read(text).unlocatedReason ?? "";
            if (sizes(text).join() !== "Point,Point,Point" || !reason.includes("was not read")) {
              wrong.push(`${text}: ${sizes(text).join()} ${reason}`);
            }
          }
        }
      }
    }
  }
  // Before the fix, `020-00 EE` in the first corner left an area of the other three.
  expect(wrong).toEqual([]);
});

test.each([
  // USCG MSI 6236/2024 goes on `THENCE NORTH ALONG THE SHORE TO`.
  `AREA BOUNDED BY ${A}, ${B}, ${C} THENCE ALONG THE COAST TO ${D}`,
  `AREA BOUNDED BY ${A}, ${B}, ${C} AND COASTLINE`,
  `AREA BOUNDED BY P1 ${A} P2 ${B} P3 ${C} P4 ${D}`,
  `AREA BOUNDED BY: A1. ${A} A2. ${B} A3. ${C}`,
  `AREA BOUNDED BY ${A}, ${B}`,
  `AREA BOUNDED BY ${A}, ${B}, ${C} 10-00.0N`
])("an area not drawn, or not drawn whole, is not silent: %s", (text) => {
  // Before the fix none of these gave a reason.
  expect(read(text).unlocatedReason).toMatch(/is not drawn|was not read/);
});

test.each([
  `AREA BOUNDED BY ${CORNERS.join(", ")}.`,
  `AREA BOUNDED BY ${CORNERS.join(", ")}. BUOY ${A}`,
  `AREA BOUNDED BY ${CORNERS.join(", ")}\nEXCLUDING AREA WITHIN 2 NM OF 10-30.0N 020-30.0E`,
  `AREA BOUNDED BY ${CORNERS.join(", ")} UNLIT BUOY 10-30.0N 020-30.0E`,
  `AREA BOUNDED BY ${[...CORNERS, A].join(", ")} AND BUOY 10-30.0N 020-30.0E`,
  `SITE IS BOUND BY MARKER BUOYS. WRECK ${A}`
])("and nothing is added where the list is whole: %s", (text) => {
  expect(read(text).unlocatedReason).toBeUndefined();
});

test("four corners bound the same area in whatever order they are listed", () => {
  // `NW, NE, SW, SE` (HHI 2026-06-18, SHN NAVAREA VI 0425/26): before the fix, a ring that crossed
  // itself and left half of the area out.
  const orders = CORNERS.flatMap((a) =>
    CORNERS.flatMap((b) => CORNERS.flatMap((c) => CORNERS.map((d) => [a, b, c, d])))
  ).filter((order) => new Set(order).size === 4);
  expect(orders).toHaveLength(24);
  const inside: Position[] = [
    [20.5, 10.1],
    [20.5, 10.9],
    [20.1, 10.5],
    [20.9, 10.5]
  ];
  for (const order of orders) {
    for (const list of [order, [...order, order[0]]]) {
      const { geometry, unlocatedReason } = read(`AREA BOUNDED BY ${list.join(", ")}`);
      const distances = geometry.flatMap((g) => inside.map((p) => pathDistanceM([p], g.shape)));
      expect([list, distances, unlocatedReason]).toEqual([list, [0, 0, 0, 0], undefined]);
    }
  }
  // Across 180°, too.
  const west = read("AREA BOUNDED BY 10-00N 179-00E 10-00N 179-00W 11-00N 179-00E 11-00N 179-00W");
  expect(west.geometry.map((g) => pathDistanceM([[180, 10.1]], g.shape))).toEqual([0]);
});

test("a first corner that comes again before the last draws no area, and says so", () => {
  // One ring through two areas drew a hole where they overlap.
  const e = "10-30.0N 020-30.0E 11-30.0N 020-30.0E 11-30.0N 021-30.0E 10-30.0N 020-30.0E";
  for (const joint of [" AND ", "; ", "\n", ", "]) {
    const text = `AREAS BOUNDED BY ${CORNERS.join(" ")} ${A}${joint}${e}`;
    expect([joint, new Set(sizes(text))]).toEqual([joint, new Set(["Point"])]);
    expect(read(text).unlocatedReason).toContain("is an area that is not drawn");
  }
  // A line that crosses its start goes on.
  const track = `ALONG TRACKLINE JOINING ${CORNERS.join(" ")} ${A} 09-00.0N 020-00.0E`;
  expect(sizes(track)).toEqual(["LineString 6"]);
});
