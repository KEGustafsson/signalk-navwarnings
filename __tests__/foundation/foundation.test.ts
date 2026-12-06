import {
  bboxOf,
  bboxesMeet,
  isPosition,
  isWellFormedShape,
  withinBBox
} from "../../src/foundation/geometry";
import { asWarningKey, keyAuthority, warningKey } from "../../src/foundation/key";
import { normaliseIso, parseIso, toIso } from "../../src/foundation/time";

describe("warning key (plan §6.2)", () => {
  test("upper case, spaces and leading zeros removed", () => {
    expect(warningKey({ authority: "Danish Nav Warn", number: 7, year: 2026 })).toBe(
      "DANISHNAVWARN-7-2026"
    );
    expect(warningKey({ authority: "Traficom", series: "lc", number: 657, year: 2026 })).toBe(
      "TRAFICOM-LC-657-2026"
    );
  });

  test("diacritics and punctuation do not reach the key", () => {
    const k = warningKey({ authority: "Sjöfartsverket.nav/warn", number: 1, year: 2026 });
    expect(k).toBe("SJOFARTSVERKETNAVWARN-1-2026");
    expect(k).toMatch(/^[A-Z0-9-]+$/);
  });

  test("no key without an authority, a positive whole number and a four-digit year", () => {
    const bad = [
      { authority: " ", number: 1, year: 2026 },
      { authority: "A", number: 0, year: 2026 },
      { authority: "A", number: 1.5, year: 2026 },
      { authority: "A", number: 1, year: 26 },
      { authority: "A", number: 1, year: 2026.5 }
    ].map(warningKey);
    expect(bad).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  test("a stored key is accepted only in the form warningKey writes", () => {
    expect(asWarningKey("TRAFICOM-LC-657-2026")).toBe("TRAFICOM-LC-657-2026");
    expect(asWarningKey("A-1-2026")).toBe("A-1-2026");
    expect(
      ["__proto__", "a-1-2026", "A-01-2026", "A-1-26", "A.B-1-2026", 5].map(asWarningKey)
    ).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });

  test("the authority is the part before the first dash", () => {
    const k = warningKey({ authority: "Traficom", series: "LC", number: 1, year: 2026 });
    expect(k === undefined ? "" : keyAuthority(k)).toBe("TRAFICOM");
  });
});

describe("time", () => {
  test("a time with Z or an offset is read", () => {
    expect(parseIso("2026-11-29T19:23:21Z")).toBe(Date.UTC(2026, 10, 29, 19, 23, 21));
    expect(normaliseIso("2026-11-29T21:23:21+02:00")).toBe("2026-11-29T19:23:21.000Z");
    expect(toIso(0)).toBe("1970-01-01T00:00:00.000Z");
  });

  test("a time without an offset, a date alone and a non-string are refused", () => {
    expect(
      ["2026-11-29T19:23:21", "2026-11-29", "29.11.2026", "2026-13-45T99:99:99Z", 5].map(parseIso)
    ).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("geometry", () => {
  test("a position is two finite numbers within the globe", () => {
    expect(
      [[20, 60], [20, 60, 5], [181, 0], [0, 91], [NaN, 0], ["20", 60], [20], null].map(isPosition)
    ).toEqual([true, true, false, false, false, false, false, false]);
  });

  test("a line needs two positions and a polygon a closed ring of four", () => {
    const ring = [
      [20, 60],
      [21, 60],
      [21, 61],
      [20, 60]
    ] as const;
    expect(isWellFormedShape({ type: "Point", coordinates: [20, 60] })).toBe(true);
    expect(isWellFormedShape({ type: "Point", coordinates: [200, 60] })).toBe(false);
    expect(isWellFormedShape({ type: "LineString", coordinates: [[20, 60]] })).toBe(false);
    expect(isWellFormedShape({ type: "LineString", coordinates: ring.slice(0, 2) })).toBe(true);
    expect(isWellFormedShape({ type: "Polygon", coordinates: [ring] })).toBe(true);
    expect(isWellFormedShape({ type: "Polygon", coordinates: [ring.slice(0, 3)] })).toBe(false);
    expect(isWellFormedShape({ type: "Polygon", coordinates: [] })).toBe(false);
  });

  test("boxes", () => {
    const box = bboxOf([
      { type: "Point", coordinates: [20, 60] },
      {
        type: "LineString",
        coordinates: [
          [19, 61],
          [22, 59]
        ]
      }
    ]);
    expect(box).toEqual([19, 59, 22, 61]);
    expect(bboxOf([])).toBeUndefined();
    expect(bboxesMeet([19, 59, 22, 61], [22, 61, 30, 70])).toBe(true);
    expect(bboxesMeet([19, 59, 22, 61], [22.1, 59, 30, 61])).toBe(false);
    expect(withinBBox([20, 60], [19, 59, 22, 61])).toBe(true);
    expect(withinBBox([60, 20], [19, 59, 22, 61])).toBe(false);
  });
});
