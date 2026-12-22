import { locateText } from "../../src/text/warning-text";

/**
 * Plan §5: names, dates, sizes, counts and paragraph numbers beside a position are no part of one,
 * and a number that may be is still named. Each text is of a warning read on 2026-12-22 or recorded.
 */

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
const read = (text: string): [string[], string | undefined] => {
  const located = locateText(text, "en", WORLD);
  return [located.geometry.map((g) => g.shape.type), located.unlocatedReason];
};

test.each([
  [
    "HYDROLANT 2572/26",
    "ICEBERGS REPORTED IN:\nA. A81, 53-05.00S 037-10.00W.\nB. D33B, 55-21.00S 035-42.00W.\nC. D33A, 64-13.00S 054-03.00W.",
    3
  ],
  ["HYDROPAC 3749/26", "VESSEL ADRIFT IN VICINITY 11-54.00N 043-19.00E.\n   4 PERSONS MISSING.", 1],
  ["AUSCOAST 267/26", "DRILL RIG JANSZ FCS/995031119 IN POSITION 19-52.73S 114-36.50E", 1],
  ["WZ 827/26", "PLATFORM 49/10A-GROVE 53-43.0N 002-51.3E UNLIT", 1],
  [
    "POLISH 342/26",
    "S-6 CENTERED 54-39.27N 016-36.59E\nON 2026-12-21+22+23 FROM 07:00 TO 15:00",
    1
  ],
  [
    "NAVAREA III 0137/26",
    "AT THE CENTRAL COORDINATE POINT: 44-02.85N 030-35.25E.\n2- MAINTAIN A LOOKOUT.",
    1
  ]
])("%s: nothing is said to be unread", (_name, text, points) => {
  // Before: `part of the text was not read as a position`.
  expect(read(text)).toEqual([Array.from({ length: points }, () => "Point"), undefined]);
});

test("the days of a month after a line leave it whole", () => {
  // HYDROPAC 3784/26. Before: `"24" is text next to a position`.
  const text =
    "CABLE OPERATIONS:\nA. UNTIL 24 DEC ALONG TRACKLINE JOINING\n18-53.00N 141-15.00E, 17-35.00N 141-41.00E.\n" +
    "B. 24 THRU 31 DEC ALONG TRACKLINE JOINING\n17-14.00N 141-38.00E, 15-28.00N 142-14.00E.";
  expect(read(text)).toEqual([["LineString", "LineString"], undefined]);
  for (const days of ["04, 11 AND 18 DEC", "24 TO 31 DEC", "01 THRU 05, 07 THRU 12 DEC"]) {
    expect([days, read(`WRECK 17-14.00N 141-38.00E\n${days}`)]).toEqual([
      days,
      [["Point"], undefined]
    ]);
  }
});

test("a paragraph's number ends the list before it and starts none", () => {
  // IHM NAVAREA III 0034/24 (excerpt). Before: `2.2.3` broke the lists beside it, so both waiting
  // areas and two channels were points, and the last channel was an area.
  const text = [
    "2.2.2. SOUTHERN WAITING AREA USED TO WAIT FOR THE TRANSIT:",
    "45-00.00N 030-10.00E\n44-55.00N 030-25.00E\n44-50.00N 030-25.00E\n44-50.00N 030-10.00E",
    "2.2.3. WAITING AREA NORTH AR 354 USED FOR SHORT STAY:",
    "46-29.98N 030-50.37E\n46-30.48N 030-53.90E\n46-25.38 N 030-53.90 E\n46-25.38 N 030-52.60 E",
    "2.2.5. FROM ODESSA TO THE NORTH WAITING AREA.\nCHANNEL WIDTH UP TO 200 METERS:",
    "46-30.00 N 030-50.51 E\n46-30.00 N 030-46.40 E\n46-29.90 N 030-46.04 E",
    "2.2.6. OF PIVDENNYI TO THE NORTH WAITING AREA.\nCHANNEL WIDTH UP TO 200 METERS:",
    "46-30.48 N 030-53.90 E\n46-31.84 N 030-53.90 E\n46-33.36 N 031-00.056 E"
  ].join("\n");
  expect(read(text)).toEqual([
    ["Polygon", "Polygon", "LineString", "LineString"],
    'the shapes do not show all the text states: "CHANNEL WIDTH UP TO 200 METERS" is a width that is not drawn, and 1 more'
  ]);
});

test("a number that may be what is left of a corner still breaks its area", () => {
  const corners = "10-00.0N 020-00.0E 11-00.0N 020-00.0E 11-00.0N 021-00.0E";
  for (const rest of [
    "55.31.1",
    "2.2.3 N",
    "10-00 .0N 021",
    "24 31",
    "2.2.3. 021-00.0",
    "D33N",
    "20-X2"
  ]) {
    const [shapes, reason] = read(`AREA BOUNDED BY ${corners}\n${rest}`);
    expect([rest, shapes, reason?.includes("not read as")]).toEqual([
      rest,
      ["Point", "Point", "Point"],
      true
    ]);
  }
});
