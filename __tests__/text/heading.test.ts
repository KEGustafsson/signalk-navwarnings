import { pathDistanceM } from "../../src/foundation/distance";
import { locateText } from "../../src/text/warning-text";

/** Plan §5: the words before a list that make it an area or a line, and those that do not. */

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
const CORNERS = [
  "10-00.0N 020-00.0E",
  "11-00.0N 020-00.0E",
  "11-00.0N 021-00.0E",
  "10-00.0N 021-00.0E"
];
const LISTS = [
  CORNERS.join(" "),
  CORNERS.join(", "),
  CORNERS.join("\n"),
  CORNERS.map((c, i) => `${"ABCD"[i]}. ${c}`).join("\n"),
  [...CORNERS, CORNERS[0]].join(", ")
];
const read = (text: string) => locateText(text, "en", WORLD);
const types = (text: string): string[] => read(text).geometry.map((g) => g.shape.type);

test("each wording that bounds an area gives one polygon, its middle inside it", () => {
  const wrong: string[] = [];
  for (const words of [
    "SURVEY IN AREA BOUNDED BY LINES JOINING ",
    "AREA BOUND BY LINE JOINING: ",
    "IN AREA ENCLOSED BY A LINE JOINING: ",
    "AREA WITHIN LINES CONNECTING ",
    "AREA BOUNDED BY THE STRAIGHT LINES JOINING ",
    "AREA BOUNDED BY RHUMB LINES JOINING: ",
    "AREA BOUNDED BY THE FOLLOWING LINES: ",
    "ZONE BOUND BY ",
    "ZONE DELIMITED BY: ",
    // USCG MSI 54561 and 58040/2026: a line word earlier in the text.
    "EQUIPMENT STAGED ALONG THE BAYOU, BOUND BY APPROXIMATE POSITIONS: ",
    // A time between `AREA` and the list.
    "GUNNERY IN AREA, BETWEEN 0800 AND 1200 UTC: ",
    "AREA CLOSED BETWEEN 23 NOV 26 - 12 JAN 27: "
  ]) {
    for (const list of LISTS) {
      const { geometry, unlocatedReason } = read(words + list);
      const [g] = geometry;
      const inside = g !== undefined && pathDistanceM([[20.5, 10.5]], g.shape) === 0;
      if (geometry.length !== 1 || !inside || unlocatedReason !== undefined) {
        wrong.push(`${words + list}: ${types(words + list).join()} ${unlocatedReason ?? ""}`);
      }
    }
  }
  // Before the fix: an open line, or points for `ZONE BOUND BY`, with no reason.
  expect(wrong).toEqual([]);
});

test("a line that bounds nothing is still a line", () => {
  for (const words of [
    "IN VICINITY OF LINE JOINING ",
    "WITHIN THREE MILES OF TRACKLINE JOINING ",
    "BETWEEN ",
    "BETWEEN THE FOLLOWING POSITIONS: ",
    "BETWEEN APPROXIMATE POSITIONS\n",
    "ICE BOOM DEPLOYED BETWEEN:\nA. ",
    // AMSA NAVAREA X 137/26 and HHI, recorded.
    "DANGER AREA 90NM EITHER SIDE OF\nCENTRELINE, INCLUDING 90NM RADIUS AROUND ENDPOINTS:\nA. ",
    // AMSA NAVAREA X 140/26, recorded: before the fix an area, closed by a side of 1 661 NM.
    "SPACE DEBRIS DANGER AREA 85NM EITHER SIDE OF THE LINE:\n",
    "BREAKWATER CONSTRUCTED BETWEEN THE COORDINATES (WGS 84):\nA) "
  ]) {
    expect([words, types(`${words}${CORNERS[0]} AND ${CORNERS[1]}`)]).toEqual([
      words,
      ["LineString"]
    ]);
  }
});

test("WITHIN, ALONG and BETWEEN count in their clause, whatever words follow them there", () => {
  const wrong: string[] = [];
  for (const [want, headings] of [
    ["Polygon", ["WITHIN THE LIMITS", "WITHIN THE FOLLOWING LIMITS:", "WITHIN PORT LIMITS,"]],
    ["Polygon", ["WITHIN THE POLYGON", "WITHIN A SECTOR", "WITHIN THE INNER AND OUTER ROADS:"]],
    ["LineString", ["ALONG A LINE FROM", "ALONG THE ROUTE", "ALONG THE FOLLOWING TRACK:"]],
    ["LineString", ["ALONG THE COAST FROM", "BETWEEN BUOYS IN", "REPAIR OF CABLE BETWEEN"]],
    ["LineString", ["DOTTED LINE THROUGH", "CENTRE LINES IN", "ALONG COORDINATES (WGS84)"]],
    ["Polygon", ["WITHIN SECTOR 5", "WITHIN LIMITS (CHART 1234):", "WITHIN LIMITS UNTIL 12 DEC:"]],
    ["LineString", ["ALONG ROUTE 5", "ALONG THE CHANNEL UNTIL 12 DEC:", "ALONG 3 TRACKS:"]],
    ["Polygon", ["WITHIN SECTOR 5 A. LIMITS", "DEPTH 20 M. WITHIN SECTOR 5 A. LIMITS"]]
  ] as const) {
    for (const heading of headings) {
      for (const list of want === "Polygon" ? LISTS : LISTS.slice(0, 4)) {
        const { unlocatedReason } = read(`WORKS ${heading} ${list}`);
        const got = `${types(`WORKS ${heading} ${list}`).join()} ${unlocatedReason ?? ""}`;
        if (got !== `${want} `) {
          wrong.push(`${heading} ${list}: ${got}`);
        }
      }
    }
  }
  // Before the fix: points, with no word of an area or a line, but for the cable.
  expect(wrong).toEqual([]);
  // The line is drawn whatever follows, and the sea on its side is named.
  const side = `ALL WATERS NORTH OF THE LINE THROUGH ${CORNERS[0]} AND ${CORNERS[1]}`;
  expect([types(side), read(side).unlocatedReason]).toEqual([
    ["LineString"],
    'the shapes do not show all the text states: "NORTH OF THE LINE" is the sea on one side of a ' +
      "line, which is not drawn"
  ]);
  for (const other of ["ALONG THE COAST. WRECKS IN", "ALONG THE COAST, TWO WRECKS IN"]) {
    expect([other, types(`${other} ${CORNERS[0]}, ${CORNERS[1]}`)]).toEqual([
      other,
      ["Point", "Point"]
    ]);
  }
});

test("any white space may stand between the words of a heading", () => {
  const wrong: string[] = [];
  for (const [want, headings] of [
    ["LineString", ["CENTRE LINE", "DOTTED LINE", "NORTH OF THE LINE", "TRACKLINE JOINING"]],
    ["LineString", ["NO. 2 CABLE", "NR 12 CABLES", "ICE LIMIT", "TRACK WIDTH", "SIDE OF THE LINE"]],
    ["Polygon", ["BOUNDED BY", "BOUNDED BY RHUMB LINES JOINING", "WITHIN THE LIMITS"]]
  ] as const) {
    for (const heading of headings) {
      for (const space of [" ", "  ", "\n", "\n    ", " ".repeat(12)]) {
        const text = `${heading.replace(/ /g, space)} ${CORNERS.join(", ")}`;
        if (types(text).join() !== want) {
          wrong.push(`${text}: ${types(text).join()}`);
        }
      }
    }
  }
  // Before the fix `CENTRE  LINE` made no line, and nothing was said.
  expect(wrong).toEqual([]);
});

test("a length of cable and a distance in cables make no line, unlike a cable's own number", () => {
  const two = `${CORNERS[0]} AND ${CORNERS[1]}`;
  for (const [want, words] of [
    ["Point,Point", ["OBSTRUCTION, 30 M OF CABLE, IN", "500 METRES OF CABLE LOST IN"]],
    ["Point,Point", ["12 KM OF CABLE ADRIFT IN", "30M OF CABLE IN", "2 NM OF CABLE LOST IN"]],
    ["Point,Point", ["5-CABLE BERTH REQUESTED. WRECKS IN", "KEEP 5 CABLES CLEAR. WRECKS IN"]],
    ["LineString", ["NO. 2 CABLE", "TWO CABLES LAID FROM", "CABLE 5 OUT OF USE"]],
    ["LineString", ["DEPTH 20 M.\n2. CABLE WORK", "DEPTH 20 M.\nCABLES IN A."]]
  ] as const) {
    for (const heading of words) {
      expect([heading, types(`${heading} ${two}`).join()]).toEqual([heading, want]);
    }
  }
});

test("a radius between the heading and its list is named, and the area or line drawn", () => {
  const far = "is a distance that is not drawn";
  for (const [want, words] of [
    ["Polygon", ["SURVEY IN AREA, SAFETY RADIUS 3 NM:", "AREA (GUARD RADIUS 3 NM):"]],
    ["Polygon", ["SURVEY IN AREA. SAFETY RADIUS 3 NM. POSITIONS:", "AREA, DEPTH WITHIN 50 M,"]],
    ["LineString", ["CABLE LAYING, GUARD RADIUS 500 M:"]]
  ] as const) {
    for (const heading of words) {
      const text = `${heading} ${CORNERS.join(", ")}`;
      const { unlocatedReason } = read(text);
      expect([text, types(text).join(), unlocatedReason?.endsWith(far)]).toEqual([
        text,
        want,
        true
      ]);
    }
  }
  // This one names the positions as its centres, or the water between them.
  const near = `DANGER AREAS WITHIN 3 NM OF ${CORNERS.join(", ")}`;
  expect([types(near).join(), read(near).unlocatedReason]).toEqual([
    "Point,Point,Point,Point",
    `the shapes do not show all the text states: "WITHIN 3 NM" ${far}, and 1 more`
  ]);
});

test("any marks, and a number or letter, may part such a word from the positions", () => {
  const wrong: string[] = [];
  for (const [word, want] of [
    ["BETWEEN", "LineString"],
    ["ALONG", "LineString"],
    ["ALONG LINE", "LineString"],
    ["WITHIN", "Polygon"]
  ] as const) {
    for (const mark of [" ", ",", ", ", ":", "; ", " - ", " / ", ' "', "(", "=", "\n"]) {
      for (const labels of [[], ["A. ", "B. ", "C. "], ["(1) ", "(2) ", "(3) "]]) {
        const list = CORNERS.slice(0, 3).map((c, i) => `${labels[i] ?? ""}${c}`);
        const text = `SURVEY ${word}${mark}${list.join(" ")}`;
        if (types(text).join() !== want) {
          wrong.push(`${text}: ${types(text).join()}`);
        }
      }
    }
  }
  // Before the fix 50 of these 132 were points with no reason, `BETWEEN,A. a B. b C. c` among them.
  expect(wrong).toEqual([]);
});

test("BETWEEN before a time, a date or two places makes no line of the list", () => {
  // HHI 423/26: two buoys, before the fix a line between them.
  const hhi =
    "PASSAGE BETWEEN GONAR POINT AND MAMAN ISLAND, TWO LIGHTED BUOYS, SPECIAL MARK, ESTABLISHED IN:\n" +
    "A) 44-48,580N 014-41,970E,\nB) 44-48,560N 014-41,900E.";
  expect([types(hhi), read(hhi).unlocatedReason]).toEqual([
    ["Point", "Point"],
    'the shapes do not show all the text states: "44-48,580N 014-41,970E, B) 44-48,560N 014-41,900E" ' +
      "may be an area or a line, which is not drawn"
  ]);
  const buoys = `BUOYS ESTABLISHED BETWEEN 01 DEC AND 05 DEC IN: A. ${CORNERS[0]} B. ${CORNERS[1]}`;
  expect(types(buoys)).toEqual(["Point", "Point"]);
});

test("a distance after WITHIN makes the positions centres, not the corners of an area", () => {
  // Before the fix: a triangle through the three centres.
  for (const words of ["WITHIN 5 NM OF ", "WITHIN ABOUT 5 NM OF ", "WITHIN FIVE MILES OF "]) {
    const text = words + CORNERS.slice(0, 3).join(", ");
    expect([words, types(text)]).toEqual([words, ["Point", "Point", "Point"]]);
    expect(read(text).unlocatedReason).toContain("is a distance that is not drawn");
  }
  expect(types(`WITHIN ${CORNERS.join(", ")}`)).toEqual(["Polygon"]);
});

test("a coast the text follows is named, and the straight side after it is a line", () => {
  // USCG MSI 6236/2024 (excerpt): a side of a zone that two shores close.
  const text = `ALL WATERS THENCE NORTH ALONG THE SHORE TO ${CORNERS[0]}; THENCE TO ${CORNERS[1]}`;
  expect([types(text), read(text).unlocatedReason]).toEqual([
    ["LineString"],
    'the shapes do not show all the text states: "THENCE NORTH ALONG THE SHORE" is a coast that ' +
      "bounds the area, which is not drawn"
  ]);
  expect(types(`ALONG ${CORNERS[0]} ${CORNERS[1]}`)).toEqual(["LineString"]);
});
