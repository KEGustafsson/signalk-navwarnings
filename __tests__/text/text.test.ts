import { shapePositions, type WarningShape } from "../../src/foundation/geometry";
import { dateTimeGroupMs, readDateTimeGroups } from "../../src/text/dtg";
import {
  readCancelledWarnings,
  readCancelTimes,
  readIdentifier,
  type NavWarnIdentifier
} from "../../src/text/identifier";
import { readPositions } from "../../src/text/position";
import { circle, readShapes } from "../../src/text/shape";
import { locateText, readTextEnd } from "../../src/text/warning-text";

/** Plan §5, against the texts of the pages recorded on 2026-12-06 (fixtures/sjofartsverket/). */

const DEC_6 = Date.UTC(2026, 11, 6, 21, 36);
const BALTIC: [number, number, number, number] = [4, 53, 31, 67];

function shapesOf(text: string): WarningShape[] {
  return readShapes(text, readPositions(text).positions).map((s) => s.shape);
}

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
    expect(readTextEnd(`EXERCISES.\n${text}`, german, Date.UTC(2026, 11, 4)).validUntil).toBe(
      until
    );
  });

  test("of several end times the latest counts; one not in the calendar is not used", () => {
    const text =
      "CANCEL THIS MSG 091100 UTC DEC\nCANCEL THIS MSG 311100 UTC NOV\nCANCEL 101200 UTC DEC";
    expect(readTextEnd(text, german, Date.UTC(2026, 11, 4))).toEqual({
      cancels: [],
      validUntil: "2026-12-10T12:00:00.000Z"
    });
    expect(readCancelTimes("CANCEL THIS MSG 311100 UTC NOV")).toHaveLength(1);
    expect(readTextEnd("CANCEL THIS MSG 311100 UTC NOV", german, DEC_6)).toEqual({ cancels: [] });
  });

  test("times that are not cancel times end nothing", () => {
    const text = "SHIPS EXERCISES 302100 UTC NOV THRU 312100 UTC DEC\nVALID UFN.";
    expect(readTextEnd(text, german, DEC_6)).toEqual({ cancels: [] });
  });

  test("a cancellation without a time sets no end: the warning stays until it is no longer listed", () => {
    for (const text of ["CANCEL THIS MESSAGE.", "CANCEL MESSAGE", "CANCEL THIS MSG ON ARRIVAL"]) {
      expect([text, readTextEnd(text, german, DEC_6)]).toEqual([text, { cancels: [] }]);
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
    const before = readShapes(
      "IN M2 AREA WITH A RADIUS OF 9 NM FROM CENTER PSN 56-43.00N 020-53.00E\nAREA CLOSED",
      readPositions(
        "IN M2 AREA WITH A RADIUS OF 9 NM FROM CENTER PSN 56-43.00N 020-53.00E\nAREA CLOSED"
      ).positions
    );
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
      "DANGER 12345 M AROUND PSN 55-00.0N 020-00.0E."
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
      'part of the text was not read as a position: "12-31.1N 055-44.7E" lies outside the ' +
        "source's service area, and 1 more"
    );
  });
});
