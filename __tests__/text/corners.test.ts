import fc from "fast-check";
import { pathDistanceM } from "../../src/foundation/distance";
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
    " SE CORNER, ",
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

test.each([
  `AREA BOUNDED BY ${A}, ${B}, ${C} AND BY ${D}`,
  `AREA BOUNDED BY ${A}, ${B}, ${C} AND POINT ${D}`,
  `AREA BOUNDED BY ${A}, ${B}, ${C} THENCE ALONG THE COAST TO ${D}`,
  `AREA BOUNDED BY ${A}, ${B}, ${C} NEAR THE PIER, ${D}`,
  `AREA BOUNDED BY P1 ${A} P2 ${B} P3 ${C} P4 ${D}`,
  `AREA BOUNDED BY I. ${A} II. ${B} III. ${C} IV. ${D}`,
  `AREA BOUNDED BY: A1. ${A} A2. ${B} A3. ${C}`,
  `CABLE LAID FROM ${A} TO ${B} VIA ${C}`
])("a list that other words part is not silent: %s", (text) => {
  // Before the fix none of these gave a reason.
  expect(read(text).unlocatedReason).toMatch(
    /may be its corner|may go on with it|is an area that is not drawn/
  );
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

test("a first corner that comes again closes its area, and the next is another", () => {
  const e = "10-30.0N 020-30.0E 11-30.0N 020-30.0E 11-30.0N 021-30.0E 10-30.0N 020-30.0E";
  for (const joint of [" AND ", "; ", "\n", ", "]) {
    const text = `AREAS BOUNDED BY ${CORNERS.join(" ")} ${A}${joint}${e}`;
    expect([joint, sizes(text)]).toEqual([joint, ["Polygon 4", "Polygon 3"]]);
    // Water in both areas: before the fix one ring drew a hole there, 27 km from its edge.
    const both = read(text).geometry.map((g) => pathDistanceM([[20.7, 10.9]], g.shape));
    expect(both).toEqual([0, 0]);
  }
  // A line that crosses its start goes on.
  const track = `ALONG TRACKLINE JOINING ${CORNERS.join(" ")} ${A} 09-00.0N 020-00.0E`;
  expect(sizes(track)).toEqual(["LineString 6"]);
});
