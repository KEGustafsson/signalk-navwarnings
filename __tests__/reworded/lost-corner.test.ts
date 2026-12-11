import { pathDistanceM } from "../../src/foundation/distance";
import type { SourceRead } from "../../src/foundation/model";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { locateText } from "../../src/text/warning-text";
import { context, fixture } from "../helpers/make";

const READ_AT = Date.UTC(2026, 11, 6, 21, 36);
const NAVTEX = fixture("sjofartsverket/2026-12-06/Navtex.html");
const NM = 1852;

async function read(page: string): Promise<SourceRead> {
  const answer = (async () => new Response(page)) as typeof fetch;
  return sjofartsverketNavtex.read(context(answer, READ_AT));
}

function shapesOf(r: SourceRead, key: string) {
  return (r.warnings.find((w) => w.key === key)?.geometry ?? []).map((g) => g.shape);
}

describe("KALININGRAD NAV WARN 280/26 with one corner that cannot be read", () => {
  // The recorded text: 55-20.00N 020-08.00E 55-20.00N 020-25.00E
  //                    55-07.60N 020-25.00E 55-07.60N 020-08.00E
  // Here the last longitude has the letter O for a zero.
  const page = NAVTEX.replace(
    "55-07.60N 020-25.00E 55-07.60N 020-08.00E",
    "55-07.60N 020-25.00E 55-07.60N 020-08.0OE"
  );
  // Inside the area the text states, in its south-western half.
  const boat = [20.2, 55.17] as const;

  test("the recorded text gives the four-cornered area, and the boat is in it", async () => {
    const [area] = shapesOf(await read(NAVTEX), "KALININGRADNAVWARN-280-2026");
    expect(area?.type).toBe("Polygon");
    expect(area === undefined ? NaN : pathDistanceM([boat, boat], area)).toBe(0);
  });

  test("no area is drawn from three of its four corners", async () => {
    const r = await read(page);
    const w = r.warnings.find((x) => x.key === "KALININGRADNAVWARN-280-2026");
    expect(w?.unlocatedReason).toContain("55-07.60N");
    // Before the fix: the adapter returns a Polygon of the three corners it read, a
    // triangle that leaves the boat 4.2 NM outside.
    const polygons = shapesOf(r, "KALININGRADNAVWARN-280-2026").filter((s) => s.type === "Polygon");
    expect(polygons.map((s) => pathDistanceM([boat, boat], s) / NM)).toEqual([]);
    // The three corners that are read stay, each as a point at its place.
    const points = shapesOf(r, "KALININGRADNAVWARN-280-2026").map((s) =>
      s.type === "Point" ? s.coordinates.map((v) => Number(v.toFixed(5))) : s.type
    );
    expect(points).toEqual([
      [20.13333, 55.33333],
      [20.41667, 55.33333],
      [20.41667, 55.12667]
    ]);
  });
});

describe("a first corner whose longitude cannot be read", () => {
  test("no area is drawn from the other three, in any case of letters", () => {
    // BR-42 of KALININGRAD NAV WARN 280/26, in lower case, with an O for a zero in its
    // first longitude: the latitude is named as a problem, and the rest of that
    // coordinate stands between it and the three corners that are read.
    const corners =
      "55-20.00n 020-08.0oe 55-20.00n 020-25.00e\n55-07.60n 020-25.00e 55-07.60n 020-08.00e";
    const read = locateText(
      `southeastern baltic\nships exercises\nin area temporarily dangerous to shipping\n${corners}`,
      "en",
      sjofartsverketNavtex.descriptor.serviceArea
    );
    expect(read.unlocatedReason).toContain("55-20.00n");
    // Before the fix: a triangle of the three corners read.
    expect(read.geometry.map((g) => g.shape.type)).toEqual(["Point", "Point", "Point"]);
  });

  test("nor when the rest of that coordinate stands on a line of its own", () => {
    const corners = (between: string): string =>
      `in area\n55-20.00n${between}020-08.0oe\n55-20.00n 020-25.00e\n` +
      "55-07.60n 020-25.00e\n55-07.60n 020-08.00e";
    const shapes = (between: string): string[] =>
      locateText(corners(between), "en", sjofartsverketNavtex.descriptor.serviceArea).geometry.map(
        (g) => g.shape.type
      );
    // Before the fix: a triangle of the three corners read when a line break, not a space,
    // stands after the latitude.
    expect(shapes("\n")).toEqual(["Point", "Point", "Point"]);
    expect(shapes("\r\n")).toEqual(shapes(" "));
  });

  test("nor when that longitude starts with the letter O for a zero", () => {
    const text = (longitude: string): string =>
      `in area\n55-20.00n ${longitude} 55-20.00n 020-25.00e\n` +
      "55-07.60n 020-25.00e 55-07.60n 020-08.00e";
    const kinds = (longitude: string): string[] =>
      locateText(text(longitude), "en", sjofartsverketNavtex.descriptor.serviceArea).geometry.map(
        (g) => g.shape.type
      );
    // Before the fix: ["Polygon"], a triangle of the three corners read.
    expect([kinds("O20-08.00e"), kinds("o2O-08.0Oe")]).toEqual([
      ["Point", "Point", "Point"],
      ["Point", "Point", "Point"]
    ]);
    // A word of prose parts the lone latitude from the list after it. Two letters that may
    // be hemispheres or an O for a zero, alone between the latitude and the list, do not:
    // what they are is not known, so the list makes no area.
    expect([kinds("over"), kinds("on")]).toEqual([["Polygon"], ["Point", "Point", "Point"]]);
  });

  test("nor when degrees and minutes of that longitude are parted as positions may be", () => {
    const kinds = (longitude: string): string[] =>
      locateText(
        `in area\n55-20.00n ${longitude}\n55-20.00n 020-25.00e\n55-07.60n 020-25.00e\n55-07.60n 020-08.00e`,
        "en",
        sjofartsverketNavtex.descriptor.serviceArea
      ).geometry.map((g) => g.shape.type);
    // Before the fix: ["Polygon"] for a tab and for three spaces, a triangle of the three
    // corners read. readPositions reads both separators in a position.
    expect([kinds("020\t08.0oe"), kinds("020   08.0oe"), kinds("020° 08.0oe")]).toEqual([
      ["Point", "Point", "Point"],
      ["Point", "Point", "Point"],
      ["Point", "Point", "Point"]
    ]);
  });

  test("nor when a space stands before the hemisphere of the rest of that coordinate", () => {
    const text =
      "in area\n55-20.00n 020-08.0o e\n55-20.00n 020-25.00e\n55-07.60n 020-25.00e\n55-07.60n 020-08.00e";
    // Before the fix: ["Polygon"], a triangle of the three corners read. readPositions
    // reads a space before the hemisphere letter in a position.
    expect(
      locateText(text, "en", sjofartsverketNavtex.descriptor.serviceArea).geometry.map(
        (g) => g.shape.type
      )
    ).toEqual(["Point", "Point", "Point"]);
  });

  test("nor when degrees and minutes of that longitude are written together", () => {
    const kinds = (longitude: string): string[] =>
      locateText(
        `in area 55-20.00n ${longitude} 55-20.00n 020-25.00e 55-07.60n 020-25.00e 55-07.60n 020-08.00e`,
        "en",
        sjofartsverketNavtex.descriptor.serviceArea
      ).geometry.map((g) => g.shape.type);
    // Before the fix: ["Polygon"] for each, a triangle of the three corners read.
    // readPositions reads a longitude written together, `02008.00E`.
    expect([kinds("02008.0oe"), kinds("o2008.00e"), kinds("02008.0o e")]).toEqual([
      ["Point", "Point", "Point"],
      ["Point", "Point", "Point"],
      ["Point", "Point", "Point"]
    ]);
  });
});

describe("a corner written hemisphere first", () => {
  const read = (text: string) =>
    locateText(text, "en", sjofartsverketNavtex.descriptor.serviceArea);

  test("with degrees and minutes written together is named, and no area is drawn without it", () => {
    const r = read(
      "in area 55-20.00n 020-08.00e 55-20.00n 020-25.00e 55-07.60n 020-25.00e n5507.60 e02008.00"
    );
    // Before the fix: ["Polygon"], a triangle, and no reason naming the fourth corner.
    expect([r.geometry.map((g) => g.shape.type), r.unlocatedReason?.includes("n5507.60")]).toEqual([
      ["Point", "Point", "Point"],
      true
    ]);
  });

  test("with degrees and minutes parted as positions may be is named, and no area is drawn without it", () => {
    const corners = "in area 55-20.00n 020-08.00e 55-20.00n 020-25.00e 55-07.60n 020-25.00e ";
    // Before the fix: ["Polygon"] and no reason for three spaces and for tabs. Only one
    // space was taken between degrees and minutes, where readPositions takes up to three.
    // The reason quotes the text with each run of spaces and tabs as one space.
    const seen = [
      "n55   07.60 e020   08.00",
      "n55\t\t07.60 e020\t\t08.00",
      "n55 07.60 e020 08.00"
    ].map((corner) => {
      const r = read(corners + corner);
      return [
        r.geometry.map((g) => g.shape.type),
        r.unlocatedReason?.includes(corner.replace(/\s+/g, " "))
      ];
    });
    expect(seen).toEqual([
      [["Point", "Point", "Point"], true],
      [["Point", "Point", "Point"], true],
      [["Point", "Point", "Point"], true]
    ]);
  });

  test("with a space after each hemisphere letter is named whole, and no area is drawn without it", () => {
    const r = read(
      "in area 55-20.00n 020-08.00e 55-20.00n 020-25.00e 55-07.60n 020-25.00e n 55-07.60 e 020-08.00"
    );
    // Before the fix: ["Polygon"], a triangle. `55-07.60 E` inside the corner was named as a
    // longitude with no latitude, which hid the corner, and the `N` before it was left over.
    expect([
      r.geometry.map((g) => g.shape.type),
      r.unlocatedReason?.includes("n 55-07.60 e 020-08.00")
    ]).toEqual([["Point", "Point", "Point"], true]);
  });

  test("with a decimal part that is not digits is named to the end of its word, and no area is drawn without it", () => {
    const rest = " 55-20.00n 020-25.00e 55-07.60n 020-25.00e 55-07.60n 020-08.00e";
    // Before the fix: ["Polygon"], a triangle, for each. The first was named only up to
    // `e020-08`, and `.0o` after it parted the corner from the list; so was the second, up
    // to `.0`; the third, with the O in its latitude, was not named at all.
    const seen = ["n55-20.00 e020-08.0o", "n55-20.00 e020-08.0x", "n55-20.0o e020-08.00"].map(
      (corner) => {
        const r = read(`in area ${corner}${rest}`);
        return [r.geometry.map((g) => g.shape.type), r.unlocatedReason?.includes(`"${corner}"`)];
      }
    );
    expect(seen).toEqual([
      [["Point", "Point", "Point"], true],
      [["Point", "Point", "Point"], true],
      [["Point", "Point", "Point"], true]
    ]);
  });

  test("as the first of numbered corners closed by an unnumbered repeat, leaves only points", () => {
    const corners =
      "\n1. n55-20.00 e020-08.00\n2. 55-20.00n 020-25.00e\n3. 55-07.60n 020-25.00e" +
      "\n4. 55-07.60n 020-08.00e\n55-20.00n 020-08.00e";
    // Before the fix: ["Point", "Point", "LineString"]. The repeat of corner 1 was compared
    // with corner 2, the first read, and the list split into parts none of which was broken.
    expect(read(`along${corners}`).geometry.map((g) => g.shape.type)).toEqual([
      "Point",
      "Point",
      "Point",
      "Point"
    ]);
    // Read whole, the same corners are one line and one area, as before.
    const whole = corners.replace("n55-20.00 e020-08.00", "55-20.00n 020-08.00e");
    expect([
      read(`along${whole}`).geometry.map((g) => g.shape.type),
      read(`in area${whole}`).geometry.map((g) => g.shape.type)
    ]).toEqual([["LineString"], ["Polygon"]]);
  });
});

describe("minutes with more than four decimals", () => {
  const read = (text: string) =>
    locateText(text, "en", sjofartsverketNavtex.descriptor.serviceArea);
  const rest = " 55-20.00n 020-25.00e 55-07.60n 020-25.00e 55-07.60n 020-08.00e";

  test("are read as a position", () => {
    // Before the fix: no position, and in a list of four corners a triangle of the other
    // three with no reason, since the first corner was neither read nor named.
    const [point] = read("psn 55-20.00000n 020-08.00000e").geometry.map((g) => g.shape);
    const corners = read(`in area 55-20.00000n 020-08.00000e${rest}`).geometry.map((g) => g.shape);
    expect([
      point,
      corners.map((c) => [c.type, c.type === "Polygon" ? c.coordinates[0]?.length : 0])
    ]).toEqual([{ type: "Point", coordinates: [20 + 8 / 60, 55 + 20 / 60] }, [["Polygon", 5]]]);
  });

  test("in the rest of a coordinate not read, however many, keep its corner a member of the list", () => {
    const kinds = (zeros: number): string[] =>
      read(`in area 55-20.00n 020-08.${"0".repeat(zeros)}oe${rest}`).geometry.map(
        (g) => g.shape.type
      );
    // Before the fix: ["Polygon"] for 30 zeros. The look for the rest of the coordinate
    // stopped 32 characters on, and the zeros and `OE` after it parted the corner from
    // the list.
    expect([kinds(2), kinds(30), kinds(200)]).toEqual([
      ["Point", "Point", "Point"],
      ["Point", "Point", "Point"],
      ["Point", "Point", "Point"]
    ]);
  });

  test("in a latitude not read before the longitude that is, keep its corner a member of the list", () => {
    const kinds = (zeros: number): string[] =>
      read(
        `in area 55-20.00n 020-08.00e 55-20.00n 020-25.00e 55-07.60n 020-25.00e 55-07.${"0".repeat(zeros)}on 020-08.00e`
      ).geometry.map((g) => g.shape.type);
    // Before the fix: ["Polygon"] for 40 and 200 zeros. The 32 characters looked through
    // before the longitude held only zeros and `ON`, no start of a coordinate, so the
    // latitude stayed in the gap and parted the corner from the list.
    expect([kinds(2), kinds(40), kinds(200)]).toEqual([
      ["Point", "Point", "Point"],
      ["Point", "Point", "Point"],
      ["Point", "Point", "Point"]
    ]);
  });

  test("before a space and the hemisphere of a coordinate not read, keep its corner a member of the list", () => {
    const kinds = (zeros: number): string[] =>
      read(`in area 55-07.60n 020-08.${"0".repeat(zeros)}o e${rest}`).geometry.map(
        (g) => g.shape.type
      );
    // Before the fix: ["Polygon"] for 40 and 200 zeros. The token was taken up to its `O`,
    // and ` E` after it parted the corner from the list.
    expect([kinds(2), kinds(40), kinds(200)]).toEqual([
      ["Point", "Point", "Point"],
      ["Point", "Point", "Point"],
      ["Point", "Point", "Point"]
    ]);
  });

  test("in a corner written hemisphere first, name the whole corner, and no area is drawn without it", () => {
    // Before the fix: ["Polygon"]. The match stopped before `.00000` and the corner was
    // not taken as a member of the list.
    const r = read(`in area n55-20.00 e020-08.00000${rest}`);
    expect([
      r.geometry.map((g) => g.shape.type),
      r.unlocatedReason?.includes("n55-20.00 e020-08.00000")
    ]).toEqual([["Point", "Point", "Point"], true]);
  });
});

describe("a corner not read just before the next list's number or letter", () => {
  // Lists of three corners. The last member of one is not read; the rest of its
  // coordinate ends where the next list's number or letter starts.
  const AREA = sjofartsverketNavtex.descriptor.serviceArea;
  const CORNERS = [
    "55-00.0N 020-00.0E 55-05.0N 020-10.0E 55-10.0N 020-00.0E",
    "56-00.0N 021-00.0E 56-05.0N 021-10.0E 56-10.0N 021-00.0E",
    "57-00.0N 020-00.0E 57-05.0N 020-10.0E 57-10.0N 020-00.0E"
  ];
  const LOST = [
    "55-07.60N 020-08.00",
    "55-07.60N 020-08.0O",
    "55-07.60N 02008.00",
    "55-07.60N 020 08.00",
    "55-07.60N 020-08.0OE",
    "N55-07.60 E020-08.00"
  ];
  // Each style of number or letter, as three items in order.
  const MARKS = [
    ["A.", "B.", "C."],
    ["A)", "B)", "C)"],
    ["(A)", "(B)", "(C)"],
    ["a.", "b.", "c."],
    ["1.", "2.", "3."],
    ["1)", "2)", "3)"],
    ["(1)", "(2)", "(3)"]
  ];

  test("stays outside that piece, so the next list keeps its own area", () => {
    // Before the fix, 24 of these 84 failed, each with a letter after a coordinate with no
    // hemisphere: the piece took the letter, and the lists on either side of it were read
    // as one list that lost a member, all points.
    const wrong: string[] = [];
    for (const lost of LOST) {
      for (const [a, b, c] of MARKS) {
        const cases = [
          [`IN AREAS ${a} ${CORNERS[0]} ${lost} ${b} ${CORNERS[1]}`, "Point,Point,Point,Polygon"],
          [
            `IN AREAS ${a} ${CORNERS[0]} ${b} ${CORNERS[1]} ${lost} ${c} ${CORNERS[2]}`,
            "Polygon,Point,Point,Point,Polygon"
          ]
        ];
        for (const [text = "", expected] of cases) {
          const kinds = locateText(text, "en", AREA).geometry.map((g) => g.shape.type);
          if (kinds.join() !== expected) {
            wrong.push(`${text}: ${kinds.join()}`);
          }
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
