import { shapePositions, type WarningShape } from "../../src/foundation/geometry";
import { dateTimeGroupMs, readDateTimeGroups } from "../../src/text/dtg";
import {
  readCancelledWarnings,
  readCancelTimes,
  readIdentifier,
  type NavWarnIdentifier
} from "../../src/text/identifier";
import { readPositions } from "../../src/text/position";
import { circle } from "../../src/text/shape";
import { locateText, readTextEnd } from "../../src/text/warning-text";
import { circleRadiiNm } from "../helpers/circles";
import { readText } from "../helpers/shapes";

/** Plan §5, against the texts of the pages recorded on 2026-12-06 (fixtures/sjofartsverket/). */

const DEC_6 = Date.UTC(2026, 11, 6, 21, 36);
const BALTIC: [number, number, number, number] = [4, 53, 31, 67];

const shapesOf = (text: string): WarningShape[] => readText(text).map((s) => s.shape);

function id(written: string): NavWarnIdentifier {
  const read = readIdentifier(written);
  if (read === undefined) {
    throw new Error(`${written} is not read`);
  }
  return read;
}

describe("date-time groups", () => {
  test("DDHHMM UTC MON, with and without a year", () => {
    expect(readDateTimeGroups("061903 UTC DEC 26\nCANCEL 071300 UTC DEC")).toEqual([
      { day: 6, hour: 19, minute: 3, month: 12, year: 2026, start: 0, end: 17 },
      { day: 7, hour: 13, minute: 0, month: 12, start: 25, end: 39 }
    ]);
  });

  test("an issue time takes the year that puts it before the read", () => {
    const [oct] = readDateTimeGroups("141014 UTC OCT");
    const [dec] = readDateTimeGroups("311200 UTC DEC");
    const jan5 = Date.UTC(2027, 0, 5);
    expect(dateTimeGroupMs(oct!, DEC_6, "before")).toBe(Date.UTC(2026, 9, 14, 10, 14));
    expect(dateTimeGroupMs(dec!, jan5, "before")).toBe(Date.UTC(2026, 11, 31, 12, 0));
    // A day of slack for a page whose clock runs ahead of ours.
    const [ahead] = readDateTimeGroups("062300 UTC DEC");
    expect(dateTimeGroupMs(ahead!, DEC_6, "before")).toBe(Date.UTC(2026, 11, 6, 23, 0));
  });

  test("an end time takes the year that puts it after the issue", () => {
    const [jan] = readDateTimeGroups("021200 UTC JAN");
    expect(dateTimeGroupMs(jan!, Date.UTC(2026, 11, 20), "after")).toBe(Date.UTC(2027, 0, 2, 12));
  });

  test("an end time is never before the issue: no slack on that side", () => {
    // Issued 6 December 12:00; "061100 UTC DEC" is not read as an hour before the
    // issue, which would end the warning at once, but as the next such time.
    const [early] = readDateTimeGroups("061100 UTC DEC");
    const issued = Date.UTC(2026, 11, 6, 12);
    expect(dateTimeGroupMs(early!, issued, "after")).toBe(Date.UTC(2027, 11, 6, 11));
    const [next] = readDateTimeGroups("071100 UTC DEC");
    expect(dateTimeGroupMs(next!, issued, "after")).toBe(Date.UTC(2026, 11, 7, 11));
  });

  test("a group that is not in the calendar is no time at all", () => {
    for (const written of [
      "311200 UTC NOV",
      "302400 UTC NOV",
      "301260 UTC NOV",
      "291200 UTC FEB 2026"
    ]) {
      const [group] = readDateTimeGroups(written);
      expect([written, dateTimeGroupMs(group!, DEC_6, "before")]).toEqual([written, undefined]);
    }
    // 29 February is a time only in a leap year.
    const [leap] = readDateTimeGroups("291200 UTC FEB");
    expect(dateTimeGroupMs(leap!, Date.UTC(2028, 5, 1), "before")).toBe(Date.UTC(2028, 1, 29, 12));
  });
});

describe("identifiers", () => {
  test("the page's identifier, its white space as one space", () => {
    expect(readIdentifier("DANISH NAV WARN\n        473/26")).toEqual({
      authority: "DANISH NAV WARN",
      number: 473,
      year: 2026,
      key: "DANISHNAVWARN-473-2026"
    });
    expect(readIdentifier("BALTIC SEA NAV WARN 030/26")?.key).toBe("BALTICSEANAVWARN-30-2026");
    expect(readIdentifier("LITHUANIAN NAV WARN 074(T)/26")?.key).toBe(
      "LITHUANIANNAVWARN-T-74-2026"
    );
  });

  test.each(["DANISH NAV WARN", "NAV WARN 473/26", "DANISH NAV WARN 0/26", "DANISH NAV WARN 473"])(
    "%s is not an identifier",
    (written) => {
      expect(readIdentifier(written)).toBeUndefined();
    }
  );
});

describe("cancellations", () => {
  const german = id("GERMAN NAV WARN 580/26");

  test("of other warnings: the own authority unless the text names one", () => {
    expect(readCancelledWarnings("FEHMARN.\nCANCEL NAV WARN 516/26.", german)).toEqual([
      "GERMANNAVWARN-516-2026"
    ]);
    expect(
      readCancelledWarnings(
        "CANCEL LITHUANIAN NAV WARN 074(T)/26.",
        id("LITHUANIAN NAV WARN 092/26")
      )
    ).toEqual(["LITHUANIANNAVWARN-T-74-2026"]);
    expect(readCancelledWarnings("CANCEL NAV WARNS 510/26, 511/26 AND 512/26.", german)).toEqual([
      "GERMANNAVWARN-510-2026",
      "GERMANNAVWARN-511-2026",
      "GERMANNAVWARN-512-2026"
    ]);
  });

  test("never of itself", () => {
    expect(readCancelledWarnings("CANCEL NAV WARN 580/26.", german)).toEqual([]);
  });

  test.each([
    ["CANCEL THIS MSG 091100 UTC DEC", "2026-12-09T11:00:00.000Z"],
    ["CANCEL THIS MSG ON 081300 UTC DEC", "2026-12-08T13:00:00.000Z"],
    ["CANCEL THIS MSG 091500 UTC DEC 26.", "2026-12-09T15:00:00.000Z"],
    ["CANCEL MESSAGE 312200 UTC DEC", "2026-12-31T22:00:00.000Z"],
    ["CANCEL 071300 UTC DEC", "2026-12-07T13:00:00.000Z"]
  ])("%s ends the warning", (text, until) => {
    expect(
      readTextEnd(`EXERCISES.\n${text}`, german, Date.UTC(2026, 11, 4), Date.UTC(2026, 11, 4))
        .validUntil
    ).toBe(until);
  });

  test("of several end times the latest counts, and none when one is not in the calendar", () => {
    const end = (text: string): unknown =>
      readTextEnd(text, german, Date.UTC(2026, 11, 4), Date.UTC(2026, 11, 4));
    const two = ["CANCEL THIS MSG 101200 UTC DEC", "CANCEL 091100 UTC DEC"];
    for (const text of [`${two[0]}\n${two[1]}`, `${two[1]}\n${two[0]}`]) {
      expect([text, end(text)]).toEqual([
        text,
        { cancels: [], validUntil: "2026-12-10T12:00:00.000Z" }
      ]);
      // 31 November may be a later day, mistyped.
      expect(end(`${text}\nCANCEL THIS MSG 311100 UTC NOV`)).toEqual({ cancels: [] });
    }
    expect(readCancelTimes("CANCEL THIS MSG 311100 UTC NOV")).toHaveLength(1);
    expect(readTextEnd("CANCEL THIS MSG 311100 UTC NOV", german, DEC_6, DEC_6)).toEqual({
      cancels: []
    });
  });

  test("times that are not cancel times end nothing", () => {
    const text = "SHIPS EXERCISES 302100 UTC NOV THRU 312100 UTC DEC\nVALID UFN.";
    expect(readTextEnd(text, german, DEC_6, DEC_6)).toEqual({ cancels: [] });
  });

  test("a cancellation without a time sets no end: the warning stays until it is no longer listed", () => {
    for (const text of ["CANCEL THIS MESSAGE.", "CANCEL MESSAGE", "CANCEL THIS MSG ON ARRIVAL"]) {
      expect([text, readTextEnd(text, german, DEC_6, DEC_6)]).toEqual([text, { cancels: [] }]);
    }
  });
});

describe("shapes", () => {
  test("one position is a point", () => {
    expect(shapesOf("LIGHT BUOY NO 15\n55-57.4N 010-59.5E UNLIT.")).toEqual([
      { type: "Point", coordinates: [10 + 59.5 / 60, 55 + 57.4 / 60] }
    ]);
  });

  test("a numbered list after AREA BOUNDED BY is a polygon, closed", () => {
    const text =
      "AREA BOUNDED BY \nPSN: 54-03.73N 014-27.88E2. 54-11.45N 014-36.38E3. 54-13.51N 014-46.88E4. 54-10.31N 014-48.78E\nIS DANGEROUS";
    const [shape] = shapesOf(text);
    expect(shape?.type).toBe("Polygon");
    const ring = shape?.type === "Polygon" ? shape.coordinates[0] : [];
    expect(ring).toHaveLength(5);
    expect(ring?.[4]).toEqual(ring?.[0]);
  });

  test("a polygon that repeats its first corner is not closed twice", () => {
    const text = "AREA 55-00.0N 020-00.0E 55-10.0N 020-00.0E 55-10.0N 020-10.0E 55-00.0N 020-00.0E";
    const [shape] = shapesOf(text);
    expect(shape?.type === "Polygon" ? shape.coordinates[0] : []).toHaveLength(4);
  });

  test("a list after BETWEEN, ALONG, CABLE or PIPELINE is a line", () => {
    for (const word of ["BETWEEN", "ALONG LINE", "CABLE LAYING", "PIPELINE WORK"]) {
      const shapes = shapesOf(`${word} 55-00.0N 020-00.0E AND 55-10.0N 020-10.0E.`);
      expect([word, shapes.map((s) => s.type)]).toEqual([word, ["LineString"]]);
    }
  });

  test("a cable named by its number is a line; cables after a number alone are a distance", () => {
    const list = "55-00.0N 020-00.0E 55-05.0N 020-10.0E";
    const wrong: string[] = [];
    for (const name of ["NO", "NO.", "NR", "NR.", "NUMBER"]) {
      for (const gap of [" ", "", "  "]) {
        for (const n of ["2", "12", "305"]) {
          for (const word of ["CABLE", "CABLES"]) {
            for (const lead of ["REPAIR OF ", "", "DAMAGE TO "]) {
              const text = `${lead}${name}${gap}${n} ${word} ${list}`;
              if (gap === "" && !name.endsWith(".")) {
                continue; // `NO2` is a name of its own, not a number after `NO`.
              }
              const got = shapesOf(text).map((s) => s.type);
              if (got.join() !== "LineString") {
                wrong.push(`${text}: ${got.join()}`);
              }
            }
          }
        }
      }
    }
    // Before the fix: all 216 drew two points, as the number made the cable a distance.
    expect(wrong).toEqual([]);
    for (const amount of ["5", "0.5", "1,5", "2"]) {
      for (const word of ["CABLE", "CABLES"]) {
        expect(shapesOf(`WITHIN ${amount} ${word} OF ${list}`).map((s) => s.type)).toEqual([
          "Point",
          "Point"
        ]);
      }
    }
  });

  test("of an area word and a line word, the nearer one counts", () => {
    const text = "CABLE WORK IN AREA 55-00.0N 020-00.0E 55-10.0N 020-00.0E 55-10.0N 020-10.0E";
    expect(shapesOf(text).map((s) => s.type)).toEqual(["Polygon"]);
    const line = "IN AREA OF CABLE ALONG 55-00.0N 020-00.0E 55-10.0N 020-00.0E 55-10.0N 020-10.0E";
    expect(shapesOf(line).map((s) => s.type)).toEqual(["LineString"]);
  });

  test("an area word before two positions, or no word, gives points", () => {
    expect(shapesOf("AREA 55-00.0N 020-00.0E 55-10.0N 020-10.0E").map((s) => s.type)).toEqual([
      "Point",
      "Point"
    ]);
    const text =
      "1. A RADAR BEACON HAS BEEN REMOVED\nFROM PSN: 55-43.86N 021-02.91E.\n2. A RADAR BEACON HAS BEEN ESTABLISHED\nIN PSN: 55-43.50N 21-05.95E.";
    expect(shapesOf(text).map((s) => s.type)).toEqual(["Point", "Point"]);
  });

  test("a radius before or after one position is a circle, stored as a polygon", () => {
    const m2 = "IN M2 AREA WITH A RADIUS OF 9 NM FROM CENTER PSN 56-43.00N 020-53.00E\nAREA CLOSED";
    const before = readText(m2);
    expect(before.map((s) => [s.shape.type, s.start, s.end])).toEqual([["Polygon", 18, 69]]);
    const after = shapesOf("WRECK 55-00.0N 020-00.0E. KEEP WITHIN 5 CABLES OF IT CLEAR.");
    expect(after.map((s) => s.type)).toEqual(["Point"]);
    const own = shapesOf("WRECK 55-00.0N 020-00.0E WITHIN 5 CABLES.");
    expect(own.map((s) => s.type)).toEqual(["Polygon"]);
  });

  test("n CABLES AROUND before a position is a circle", () => {
    expect(shapesOf("DANGER 5 CABLES AROUND PSN 55-00.0N 020-00.0E.").map((s) => s.type)).toEqual([
      "Polygon"
    ]);
  });

  test("a radius wrapped onto the next line stays in the position's sentence", () => {
    expect(shapesOf("WRECK 55-00.0N 020-00.0E\nWITHIN 5 CABLES.").map((s) => s.type)).toEqual([
      "Polygon"
    ]);
  });

  test("a radius is not reused for the next position", () => {
    const shapes = shapesOf(
      "WRECK 55-00.0N 020-00.0E WITHIN 5 CABLES. BUOY 56-00.0N 021-00.0E UNLIT."
    );
    expect(shapes.map((s) => s.type)).toEqual(["Polygon", "Point"]);
    // Nor across a full stop before the position, nor when no full stop parts them.
    const before = shapesOf("RADIUS OF 2 NM. BUOY 56-00.0N 021-00.0E UNLIT.");
    expect(before.map((s) => s.type)).toEqual(["Point"]);
    const unbroken = shapesOf("WRECK 55-00.0N 020-00.0E WITHIN 5 CABLES, BUOY 56-00.0N 021-00.0E");
    expect(unbroken.map((s) => s.type)).toEqual(["Polygon", "Point"]);
  });

  test("a full stop that is not between two digits ends the sentence", () => {
    for (const text of [
      "RADIUS OF 2 NM.UNLIT BUOY 56-00.0N 021-00.0E.",
      "RADIUS OF 2 NM.1 UNLIT BUOY 56-00.0N 021-00.0E."
    ]) {
      expect([text, shapesOf(text).map((s) => s.type)]).toEqual([text, ["Point"]]);
    }
    // A decimal point, between two digits, does not.
    expect(shapesOf("BUOY 56-00.0N 021-00.0E WITHIN 1.5 NM.").map((s) => s.type)).toEqual([
      "Polygon"
    ]);
  });

  test("a radius that names a centre belongs to the position after it", () => {
    const shapes = shapesOf(
      "BUOY 55-00.0N 020-00.0E UNLIT;\nRADIUS OF 2 NM FROM CENTER PSN 56-00.0N 021-00.0E"
    );
    expect(shapes.map((s) => s.type)).toEqual(["Point", "Polygon"]);
    const centre = shapes[1];
    expect(centre?.type === "Polygon" && centre.coordinates[0]?.length).toBe(37);
    // A centre named in a later sentence does not take the radius from the first position.
    const later = shapesOf(
      "WRECK 55-00.0N 020-00.0E WITHIN 2 NM. EXERCISE CENTRE BUOY 56-00.0N 021-00.0E."
    );
    expect(later.map((s) => s.type)).toEqual(["Polygon", "Point"]);
    // Nor does a centre word later in the same sentence.
    const clause = shapesOf(
      "WRECK 55-00.0N 020-00.0E WITHIN 2 NM; EXERCISE CENTRE BUOY 56-00.0N 021-00.0E."
    );
    expect(clause.map((s) => s.type)).toEqual(["Polygon", "Point"]);
    const centred = shapesOf(
      "BUOY 55-00.0N 020-00.0E UNLIT, 2 NM RADIUS CENTRED ON 56-00.0N 021-00.0E"
    );
    expect(centred.map((s) => s.type)).toEqual(["Point", "Polygon"]);
  });

  test("a radius is not read from the end of a longer number", () => {
    for (const text of [
      "DANGER 1000.5 NM AROUND PSN 55-00.0N 020-00.0E.",
      "DANGER 1000,5 NM RADIUS PSN 55-00.0N 020-00.0E.",
      "DANGER 123456 M AROUND PSN 55-00.0N 020-00.0E."
    ]) {
      expect([text, shapesOf(text).map((s) => s.type)]).toEqual([text, ["Point"]]);
    }
    expect(shapesOf("DANGER 0,5 NM AROUND PSN 55-00.0N 020-00.0E.").map((s) => s.type)).toEqual([
      "Polygon"
    ]);
  });

  test("a safety distance is not a circle, and nor is a radius of over 50 NM", () => {
    expect(
      shapesOf("AROUND POSITION 54-52,8N 013-46,0E. A SAFETY DISTANCE OF 0,5 NM IS REQUIRED.").map(
        (s) => s.type
      )
    ).toEqual(["Point"]);
    expect(shapesOf("RADIUS OF 60 NM FROM 55-00.0N 020-00.0E").map((s) => s.type)).toEqual([
      "Point"
    ]);
  });

  test("a distance of a position is a circle; one over 50 NM, or of no position, is not", () => {
    // NGA NAVAREA IV 1194/26: `IN AREAS WITHIN: A. 11 MILES OF a B. 106 MILES OF b`.
    const launch =
      "IN AREAS WITHIN:\n   A. 11 MILES OF 55-00.0N 020-00.0E.\n   B. 106 MILES OF 56-00.0N 018-00.0E.";
    const cases = [
      "11 MILES OF 55-00.0N 020-00.0E.",
      "WITHIN 11 MILES OF 55-00.0N 020-00.0E.",
      "WITHIN 106 MILES OF 55-00.0N 020-00.0E.",
      "110 METRES OF CABLE AT 55-00.0N 020-00.0E.",
      launch
    ].map((text) => {
      const located = locateText(text, "en", BALTIC);
      return [located.geometry.map((g) => g.shape.type), located.unlocatedReason];
    });
    expect(cases).toEqual([
      [["Polygon"], undefined],
      [["Polygon"], undefined],
      [
        ["Point"],
        'the shapes do not show all the text states: "WITHIN 106 MILES" is a distance that is not drawn'
      ],
      [["Point"], undefined],
      [
        ["Polygon", "Point"],
        'the shapes do not show all the text states: "106 MILES" is a distance that is not drawn'
      ]
    ]);
  });

  test("a whole number written as a word is an amount; a trackline joining positions is a line", () => {
    // NGA NAVAREA XII 843/26 and the HYDROLANT routes in the Black Sea.
    const cases = [
      "IN AREA WITHIN ONE MILE OF 55-00.0N 020-00.0E.",
      "IN AREA WITHIN TWENTY MILES OF 55-00.0N 020-00.0E.",
      "DRAFT WITHIN THREE MILES OF TRACKLINE JOINING\n   55-00.0N 020-00.0E, 55-30.0N 020-30.0E,\n   56-00.0N 021-00.0E.",
      "WRECK 55-00.0N 020-00.0E. TWO MILE BERTH REQUESTED.",
      "SIX MILES SOUTH OF 55-00.0N 020-00.0E.",
      "ONE M/V AT 55-00.0N 020-00.0E.",
      "STONEWALL 55-00.0N 020-00.0E."
    ].map((text) => {
      const located = locateText(text, "en", BALTIC);
      return [located.geometry.map((g) => g.shape.type), located.unlocatedReason];
    });
    expect(cases).toEqual([
      [["Polygon"], undefined],
      [["Polygon"], undefined],
      [
        ["LineString"],
        'the shapes do not show all the text states: "WITHIN THREE MILES" is a distance that is not drawn'
      ],
      [
        ["Point"],
        'the shapes do not show all the text states: "TWO MILE BERTH" is a distance that is not drawn'
      ],
      [["Point"], undefined],
      [["Point"], undefined],
      [["Point"], undefined]
    ]);
  });

  test("a circle's corners are its radius from the centre", () => {
    const ring = circle([20.88, 56.72], 9 * 1852);
    const metres = ring.map(([lon, lat]) => {
      const φ1 = (56.72 * Math.PI) / 180;
      const φ2 = (lat * Math.PI) / 180;
      const Δλ = ((lon - 20.88) * Math.PI) / 180;
      const c = Math.acos(Math.sin(φ1) * Math.sin(φ2) + Math.cos(φ1) * Math.cos(φ2) * Math.cos(Δλ));
      return c * 6_371_008.8;
    });
    expect(ring).toHaveLength(37);
    expect(ring[36]).toEqual(ring[0]);
    expect(Math.max(...metres.map((m) => Math.abs(m - 9 * 1852)))).toBeLessThan(0.01);
  });
});

describe("locating a warning's text (invariant 4)", () => {
  test("each shape carries the span of text it was read from", () => {
    const text = "DGPS 'NYNÄSHAMN' IS OUT OF ORDER.\nPSN 58-56.7N 017-57.3E.";
    const located = locateText(text, "en", BALTIC);
    expect(located).toEqual({
      geometry: [
        {
          provenance: "parsed",
          shape: { type: "Point", coordinates: [17 + 57.3 / 60, 58 + 56.7 / 60] },
          span: { lang: "en", start: 38, end: 56 }
        }
      ]
    });
    expect(text.slice(38, 56)).toBe("58-56.7N 017-57.3E");
  });

  test("a text with no position is unlocated, with that reason", () => {
    expect(locateText("GNSS INTERFERENCE OBSERVED IN AREA.", "en", BALTIC)).toEqual({
      geometry: [],
      unlocatedReason: "the text gives no position"
    });
  });

  test("half a position is named, not guessed", () => {
    expect(locateText("WRECK IN 55-31.1N, POSITION APPROXIMATE.", "en", BALTIC)).toEqual({
      geometry: [],
      unlocatedReason:
        'no position could be read from the text: "55-31.1N" is a latitude with no longitude'
    });
    const partly = locateText("BUOY 55-31.1N 012-44.7E MOVED TO 55-32.0N.", "en", BALTIC);
    expect(partly.geometry).toHaveLength(1);
    expect(partly.unlocatedReason).toBe(
      'part of the text was not read as a position: "55-32.0N" is a latitude with no longitude'
    );
  });

  test("a shape outside the service area is not put on the chart", () => {
    const text = "BUOY 55-31.1N 012-44.7E. WRECK 12-31.1N 055-44.7E. ROCK 12-00.0S 055-00.0W.";
    const located = locateText(text, "en", BALTIC);
    expect(located.geometry.map((g) => shapePositions(g.shape))).toEqual([
      [[12 + 44.7 / 60, 55 + 31.1 / 60]]
    ]);
    expect(located.unlocatedReason).toBe(
      'a position in the text is not used: "12-31.1N 055-44.7E" lies outside the ' +
        "source's service area, and 1 more"
    );
    expect(locateText(`${text} SHOAL 55-31.1N.`, "en", BALTIC).unlocatedReason).toBe(
      'part of the text was not read as a position: "55-31.1N" is a latitude with no longitude; ' +
        `${located.unlocatedReason}`
    );
  });
});

describe("a list that lost a member (invariant 4)", () => {
  const corners = ["55-20.00N 020-08.00E", "55-20.00N 020-25.00E", "55-07.60N 020-25.00E"];
  const kinds = (text: string): string[] => shapesOf(text).map((s) => s.type);
  const area = (list: string): string =>
    `EXERCISE IN AREA BOUNDED BY\n${list}\nWIDE BERTH REQUESTED.`;

  test("an area with every corner read is a polygon", () => {
    expect(kinds(area([...corners, "55-07.60N 020-08.00E"].join(" ")))).toEqual(["Polygon"]);
  });

  test.each([
    ["its last corner", [...corners, "55-07.60N 020-08.0OE"]],
    ["its first corner, minutes of 60", ["55-60.00N 020-08.00E", ...corners]],
    [
      "a corner in the middle, degrees over 90",
      [corners[0], "95-20.00N 020-25.00E", corners[1], corners[2]]
    ],
    ["a corner written hemisphere first", [...corners, "N55-07.60 E020-08.00"]]
  ])("without %s it is points, not an area of the corners that were read", (_name, list) => {
    const text = area(list.join(" "));
    expect(kinds(text)).toEqual(["Point", "Point", "Point"]);
    expect(locateText(text, "en", BALTIC).unlocatedReason).toMatch(
      /^part of the text was not read as a position: /
    );
  });

  test("a line that lost an end is not a line", () => {
    expect(kinds("CABLE WORK BETWEEN 55-20.00N 020-08.00E AND 55-20.00N 020-25.00E")).toEqual([
      "LineString"
    ]);
    expect(
      kinds("CABLE WORK BETWEEN 55-20.00N 020-08.00E AND 55-20.00N 020-25.00E AND 55-07.60N")
    ).toEqual(["Point", "Point"]);
  });

  test("text not read elsewhere in the warning does not undo an area", () => {
    const text = `LIGHT IN PSN 55-60.00N 020-08.00E UNLIT. ${area([...corners, "55-07.60N 020-08.00E"].join(" "))}`;
    expect(kinds(text)).toEqual(["Polygon"]);
  });
});

describe("numbered and lettered lists", () => {
  const a = "55-09.50N 019-45.30E 55-09.50N 020-00.00E\n55-02.00N 020-00.00E 55-02.00N 019-39.60E";
  const b = "55-20.00N 020-08.00E 55-20.00N 020-25.00E\n55-07.60N 020-25.00E 55-07.60N 020-08.00E";
  const sizes = (text: string): string[] =>
    shapesOf(text).map((s) =>
      s.type === "Polygon" ? `Polygon of ${(s.coordinates[0]?.length ?? 1) - 1}` : s.type
    );

  test.each([
    ["1. and 2.", (n: number) => `${n}. `],
    ["1) and 2)", (n: number) => `${n}) `],
    ["(1) and (2)", (n: number) => `(${n}) `],
    ["A. and B.", (n: number) => `${"AB"[n - 1]}. `],
    ["A) and B)", (n: number) => `${"AB"[n - 1]}) `]
  ])("areas marked %s are one polygon each", (_name, mark) => {
    expect(sizes(`IN AREAS DANGEROUS TO SHIPPING\n${mark(1)}${a}\n${mark(2)}${b}`)).toEqual([
      "Polygon of 4",
      "Polygon of 4"
    ]);
  });

  test("numbers before each corner number the corners of one area", () => {
    const numbered = a
      .split(/\s+(?=\d\d-\d\d\.\d\dN)/)
      .map((corner, i) => `${i + 1}. ${corner}`)
      .join("\n");
    expect(sizes(`IN AREA BOUNDED BY\n${numbered}`)).toEqual(["Polygon of 4"]);
  });

  test("two numbered lines are two lines", () => {
    const text =
      "CABLE WORK BETWEEN\n1. 55-09.50N 019-45.30E 55-09.50N 020-00.00E\n" +
      "2. 55-20.00N 020-08.00E 55-20.00N 020-25.00E";
    expect(sizes(text)).toEqual(["LineString", "LineString"]);
  });
});

describe("radius wordings", () => {
  const C = "55-00.0N 020-00.0E";
  /** The radius in metres of each circle, and the kind of every other shape. */
  const radii = (text: string): (number | string)[] =>
    shapesOf(text).map((s) => {
      const first =
        s.type === "Polygon" && s.coordinates[0]?.length === 37 ? s.coordinates[0][0] : undefined;
      // The first ring position is due north of the centre: a minute of latitude is a mile.
      return first === undefined ? s.type : Math.round((first[1] - 55) * 60 * 1852);
    });

  test.each([
    [`DANGER WITHIN 1000 M OF PSN ${C}.`, 1000],
    [`DANGER 1500 METRES RADIUS PSN ${C}.`, 1500],
    [`DANGER 2 500 M RADIUS PSN ${C}.`, 2500],
    // Before the fix the three after a centre were points: the amount was taken for unread text.
    [`DANGER PSN ${C} 05 NM RADIUS.`, 5 * 1852],
    [`DANGER PSN ${C} 1500.5 M AROUND.`, 1500.5],
    [`DANGER PSN ${C} 05 NAUTICAL MILES RADIUS.`, 5 * 1852],
    // Before the fix these two were points too: a unit written on, and one wrapped before the centre.
    [`DANGER PSN ${C} 05NM RADIUS.`, 5 * 1852],
    [`AREA WITH RADIUS OF 900\nM ${C}.`, 900],
    [`AREA WITH RADIUS: 5 NM, PSN ${C}.`, 5 * 1852],
    [`AREA WITH RADIUS 2 NM FROM POS. ${C}.`, 2 * 1852],
    [`AREA WITH A RADIUS OF 2 NM FROM APPROX. ${C}.`, 2 * 1852],
    // Before the fix these were points too, the radius named as not drawn.
    [`CIRCLE WITH A RADIUS OF 5 NM CENTRED ON ${C}.`, 5 * 1852],
    [`WITHIN A CIRCLE OF 5 NM RADIUS CENTRED ON ${C}.`, 5 * 1852],
    [`CIRCULAR AREA, RADIUS 5 NM, CENTRE ${C}.`, 5 * 1852],
    [`RADIUS OF 5 NM WITH CENTRE IN ${C}.`, 5 * 1852],
    [`SAFETY ZONE 900 M RADIUS AROUND ${C}.`, 900],
    [`UNTIL 31 DEC 2026\n900 M RADIUS AROUND ${C}.`, 900],
    [`WRECK ${C}. ENTRY PROHIBITED WITHIN 2 NM OF THIS POSITION.`, 2 * 1852]
  ])("%s", (text, metres) => {
    const [read] = radii(text);
    // To 0.2 %: the circle is drawn on a sphere, where a minute is not quite a mile.
    expect(
      typeof read === "number" && Math.abs(read - metres) <= metres / 500 ? metres : read
    ).toBe(metres);
  });

  test("each of two positions keeps the radius written for it", () => {
    const d = "56-00.0N 020-00.0E";
    const kinds = (text: string): string[] =>
      shapesOf(text).map((s) => (s.type === "Polygon" ? "circle" : s.type));
    expect(kinds(`WITHIN 9 NM OF PSN ${C} AND WITHIN 5 NM OF PSN ${d}`)).toEqual([
      "circle",
      "circle"
    ]);
    expect(kinds(`PSN ${C} 2 NM RADIUS AND PSN ${d} 3 NM RADIUS`)).toEqual(["circle", "circle"]);
    expect(kinds(`WRECK IN PSN ${C}. DANGER 5 CABLES AROUND PSN ${d}`)).toEqual([
      "Point",
      "circle"
    ]);
    expect(kinds(`WRECK IN PSN ${C} AND DANGER 5 CABLES AROUND PSN ${d}`)).toEqual([
      "Point",
      "circle"
    ]);
  });

  test("a radius in a sentence of its own is that of the position after it, if that has none", () => {
    const d = "56-00.0N 020-00.0E";
    const read = (text: string): (number | undefined)[] =>
      circleRadiiNm(locateText(text, "en", BALTIC));
    // Before the fix: a circle around the first position.
    expect(read(`WRECK ${C}. RADIUS: 5 NM, PSN ${d}`)).toEqual([undefined, 5]);
    expect(read(`WRECK ${C}. RADIUS: 5 NM, PSN ${d} RADIUS 3 NM`)).toEqual([5, 3]);
    expect(read(`WRECK ${C}. RADIUS 5 NM. BUOY ${d}`)).toEqual([5, undefined]);
    expect(read(`WRECK ${C}, WITHIN 5 NM OF THE POSITION OF THE BUOY`)).toEqual([undefined]);
    // `FROM THE POSITION` and a mark name the one before it, also with the next number after it.
    expect(read(`1) ${C}. WITHIN 5 CABLES FROM THE POSITION. 2) ${d} (3 NM RADIUS)`)).toEqual([
      0.5, 3
    ]);
    expect(read(`WRECK ${C}. WITHIN 5 CABLES FROM THE POINT ${d}`)).toEqual([undefined, 0.5]);
    // After a list it is not the last one's, and the list stays a line.
    const line = locateText(`LINE JOINING A. ${C} B. ${d}. RADIUS 5 NM.`, "en", BALTIC);
    expect([line.geometry.map((g) => g.shape.type), line.unlocatedReason]).toEqual([
      ["LineString"],
      'the shapes do not show all the text states: "RADIUS 5 NM" is a distance that is not drawn'
    ]);
  });

  test("a unit is read whole, never as a shorter one", () => {
    const far = (unit: string): string[] =>
      radii(`PSN ${C}${" ".repeat(48)}RADIUS: 5 ${unit}`).map((r) =>
        typeof r === "number" ? "circle" : r
      );
    // Before the fix: a circle of 5 NM, as the look ended after the `NM` of `NMETRES`.
    expect(far("NMETRES")).toEqual(["Point"]);
    expect(far("NM")).toEqual(["circle"]);
  });

  test("a radius in cables before a lettered area leaves the area a polygon", () => {
    const area = "B. 56-00.0N 021-00.0E 56-01.0N 021-00.0E 56-01.0N 021-01.0E";
    const kinds = (text: string): string[] =>
      shapesOf(text).map((s) =>
        s.type === "Polygon" ? `Polygon ${s.coordinates[0]?.length}` : s.type
      );
    // Before the fix: B was a LineString, as CABLES was read as a cable line.
    expect(kinds(`IN AREAS A. WITHIN 5 CABLES AROUND PSN ${C}\n${area}`)).toEqual([
      "Polygon 37",
      "Polygon 4"
    ]);
    expect(kinds(`CABLE LAYING BETWEEN ${area.slice(3)}`)).toEqual(["LineString"]);
  });
});

describe("an end time with a written year", () => {
  const issued = Date.UTC(2026, 11, 4, 9, 47);
  const end = (text: string): string | undefined =>
    readTextEnd(text, id("LITHUANIAN NAV WARN 094/26"), issued, issued).validUntil;

  test("a year that puts it at or after the issue is used", () => {
    expect(end("CANCEL THIS MSG 091500 UTC DEC 26.")).toBe("2026-12-09T15:00:00.000Z");
    expect(end("CANCEL THIS MSG 091500 UTC JAN 2028.")).toBe("2028-01-09T15:00:00.000Z");
  });

  test("a year that puts it before the issue is not: the time is read as if it had none", () => {
    expect(end("CANCEL THIS MSG 091500 UTC DEC 25.")).toBe("2026-12-09T15:00:00.000Z");
    // The sentence goes on after the time: no end is read, and the warning stays in force.
    expect(end("CANCEL THIS MSG 091500 UTC DEC 09 DEC 0800-1400 UTC.")).toBeUndefined();
    expect(end("CANCEL THIS MSG 010000 UTC DEC 26.")).toBe("2027-12-01T00:00:00.000Z");
  });

  test("a corrected year past 9999 is no end, as the plugin reads back only four-digit years", () => {
    const late = Date.UTC(9999, 11, 4, 9, 47);
    const at = (text: string): string | undefined =>
      readTextEnd(text, id("LITHUANIAN NAV WARN 094/99"), late, late).validUntil;
    // Before the fix: "+010000-01-01T00:00:00.000Z", which parseIso refuses.
    expect(at("CANCEL THIS MSG 010000 UTC JAN 9999.")).toBeUndefined();
    expect(at("CANCEL THIS MSG 091500 UTC DEC 9999.")).toBe("9999-12-09T15:00:00.000Z");
  });

  test("an issue time keeps its written year", () => {
    const [group] = readDateTimeGroups("091500 UTC DEC 25");
    expect(group && dateTimeGroupMs(group, issued, "before")).toBe(Date.UTC(2025, 11, 9, 15, 0));
  });

  test("lower case is read", () => {
    expect(end("Cancel this msg 091500 utc dec.")).toBe("2026-12-09T15:00:00.000Z");
    expect(
      readTextEnd("Cancel nav warn 093/26.", id("LITHUANIAN NAV WARN 094/26"), issued, issued)
        .cancels
    ).toEqual(["LITHUANIANNAVWARN-93-2026"]);
  });
});
