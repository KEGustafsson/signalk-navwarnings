import fc from "fast-check";
import { readPositions } from "../../src/text/position";

/** Plan §11: the position grammar of plan §5, written and read back. */

const MINUTE = 1 / 60;

interface Written {
  /** Degrees and hundredths of a minute: exact in every notation below. */
  latDeg: number;
  latCenti: number;
  south: boolean;
  lonDeg: number;
  lonCenti: number;
  west: boolean;
}

type Notation = (w: Written) => string;

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

function minutes(centi: number, mark: "." | ","): string {
  return `${pad(Math.floor(centi / 100), 2)}${mark}${pad(centi % 100, 2)}`;
}

const ns = (w: Written): string => (w.south ? "S" : "N");
const ew = (w: Written): string => (w.west ? "W" : "E");

/** Every notation §5 names, each with the hemisphere letters. */
const NOTATIONS: Record<string, Notation> = {
  dashed: (w) =>
    `${pad(w.latDeg, 2)}-${minutes(w.latCenti, ".")}${ns(w)} ${pad(w.lonDeg, 3)}-${minutes(w.lonCenti, ".")}${ew(w)}`,
  "decimal comma": (w) =>
    `${pad(w.latDeg, 2)}-${minutes(w.latCenti, ",")}${ns(w)} ${pad(w.lonDeg, 3)}-${minutes(w.lonCenti, ",")}${ew(w)}`,
  "written together": (w) =>
    `${pad(w.latDeg, 2)}${minutes(w.latCenti, ".")}${ns(w)} ${pad(w.lonDeg, 3)}${minutes(w.lonCenti, ".")}${ew(w)}`,
  spaced: (w) =>
    `${pad(w.latDeg, 2)} ${minutes(w.latCenti, ".")} ${ns(w)} ${pad(w.lonDeg, 3)} ${minutes(w.lonCenti, ".")} ${ew(w)}`,
  "PSN, two-digit longitude where it fits": (w) =>
    `PSN ${pad(w.latDeg, 2)}-${minutes(w.latCenti, ".")}${ns(w)} ${pad(w.lonDeg, w.lonDeg < 100 ? 2 : 3)}-${minutes(w.lonCenti, ".")}${ew(w)}`,
  "degree and minute marks": (w) =>
    `${pad(w.latDeg, 2)}°${minutes(w.latCenti, ".")}'${ns(w)} ${pad(w.lonDeg, 3)}°${minutes(w.lonCenti, ".")}'${ew(w)}`,
  "Niord: degree marks with a space, a dash between": (w) =>
    `${pad(w.latDeg, 2)}° ${minutes(w.latCenti, ".")}'${ns(w)} - ${pad(w.lonDeg, 3)}° ${minutes(w.lonCenti, ".")}'${ew(w)}`,
  "across a line break": (w) =>
    `${pad(w.latDeg, 2)}-${minutes(w.latCenti, ".")}${ns(w)}\n${pad(w.lonDeg, 3)}-${minutes(w.lonCenti, ".")}${ew(w)}`
};

const written: fc.Arbitrary<Written> = fc.record({
  latDeg: fc.integer({ min: 0, max: 89 }),
  latCenti: fc.integer({ min: 0, max: 5999 }),
  south: fc.boolean(),
  lonDeg: fc.integer({ min: 0, max: 179 }),
  lonCenti: fc.integer({ min: 0, max: 5999 }),
  west: fc.boolean()
});

function expected(w: Written): [number, number] {
  const lat = (w.latDeg + w.latCenti / 100 / 60) * (w.south ? -1 : 1);
  const lon = (w.lonDeg + w.lonCenti / 100 / 60) * (w.west ? -1 : 1);
  return [lon, lat];
}

const close = (a: number, b: number): boolean => Math.abs(a - b) <= 0.05 * MINUTE;

describe("positions in every notation of plan §5", () => {
  test.each(Object.keys(NOTATIONS))("%s: read back to within 0.05′, with its span", (name) => {
    const notation = NOTATIONS[name] as Notation;
    fc.assert(
      fc.property(
        written,
        fc.constantFrom("", "AT ", "IN PSN: ", "(", "LIGHT BUOY "),
        (w, lead) => {
          const position = notation(w);
          const text = `${lead}${position}. WIDE BERTH REQUESTED.`;
          const read = readPositions(text);
          const [lon, lat] = expected(w);
          const found = read.positions[0];
          expect({
            count: read.positions.length,
            problems: read.problems.length,
            near:
              found !== undefined && close(found.position[0], lon) && close(found.position[1], lat),
            span: found === undefined ? "" : text.slice(found.start, found.end)
          }).toEqual({ count: 1, problems: 0, near: true, span: position.replace(/^PSN /, "") });
        }
      ),
      { numRuns: 400 }
    );
  });

  test("every returned position's span reads back to the same value", () => {
    const notations = Object.values(NOTATIONS);
    fc.assert(
      fc.property(
        fc.array(fc.tuple(written, fc.integer({ min: 0, max: notations.length - 1 })), {
          minLength: 1,
          maxLength: 6
        }),
        fc.constantFrom(" ", "\n", ", ", ",", " AND ", " 2. ", "\nTHEN "),
        (list, gap) => {
          const text = list.map(([w, n]) => (notations[n] as Notation)(w)).join(gap);
          const read = readPositions(text);
          const again = read.positions.map(
            (p) => readPositions(text.slice(p.start, p.end)).positions
          );
          expect({
            count: read.positions.length,
            same: again.every(
              (a, i) =>
                a.length === 1 &&
                a[0]?.position[0] === read.positions[i]?.position[0] &&
                a[0]?.position[1] === read.positions[i]?.position[1]
            )
          }).toEqual({ count: list.length, same: true });
        }
      ),
      { numRuns: 400 }
    );
  });

  test("minutes of 60 or more and degrees out of range are never returned", () => {
    const bad = fc.oneof(
      written.chain((w) =>
        fc
          .integer({ min: 6000, max: 9999 })
          .map((c) => ({ ...w, latCenti: c, why: "latitude minutes" }))
      ),
      written.chain((w) =>
        fc
          .integer({ min: 6000, max: 9999 })
          .map((c) => ({ ...w, lonCenti: c, why: "longitude minutes" }))
      ),
      written.chain((w) =>
        fc.integer({ min: 91, max: 99 }).map((d) => ({ ...w, latDeg: d, why: "latitude degrees" }))
      ),
      written.chain((w) =>
        fc
          .integer({ min: 181, max: 999 })
          .map((d) => ({ ...w, lonDeg: d, why: "longitude degrees" }))
      )
    );
    const notations = Object.values(NOTATIONS);
    fc.assert(
      fc.property(bad, fc.integer({ min: 0, max: notations.length - 1 }), (w, n) => {
        const text = `PSN ${(notations[n] as Notation)(w)} UNLIT.`;
        const read = readPositions(text);
        expect({ returned: read.positions.length, problem: read.problems.length > 0 }).toEqual({
          returned: 0,
          problem: true
        });
      }),
      { numRuns: 600 }
    );
  });
});

describe("text that is not a whole position", () => {
  test.each([
    ["a latitude alone", "LIGHT 55-31.1N UNLIT.", "a latitude with no longitude"],
    ["a longitude alone", "LIGHT 012-44.7E UNLIT.", "a longitude with no latitude"],
    ["longitude before latitude", "012-44.7E 55-31.1N", "a longitude with no latitude"],
    ["words between the halves", "55-31.1N AND THEN 012-44.7E", "a latitude with no longitude"],
    ["exactly 90° with minutes", "90-00.1N 012-44.7E", "latitude degrees are over 90"]
  ])("%s is a problem, not a position", (_name, text, reason) => {
    const read = readPositions(text);
    expect(read.positions).toEqual([]);
    expect(read.problems[0]?.reason).toBe(reason);
  });

  test.each([
    ["distances", "A SAFETY DISTANCE OF 0,5 NM IS REQUIRED. RADIUS OF 9 NM."],
    ["times and dates", "07-11 DEC 05:00-22:59 UTC. 302100 UTC NOV THRU 312100 UTC DEC."],
    ["channels and phone numbers", "VHF CH 16. PHONE: +46104581473. 2 HRS NOTICE."],
    ["chart numbers and light characters", "(0008.1, C3335) ISO.R.3S FL(5) Y 20S."],
    ["words that begin with N, S, E or W", "12 NORTH 34 EAST 56 SOUTH 78 WEST 1234 NM"]
  ])("%s are neither positions nor problems", (_name, text) => {
    expect(readPositions(text)).toEqual({ positions: [], problems: [] });
  });

  test("a comma may part latitude and longitude, but a coordinate does not start inside a number", () => {
    expect(readPositions("55-31.1N,012-44.7E").positions.map((p) => p.position)).toEqual([
      [12 + 44.7 / 60, 55 + 31.1 / 60]
    ]);
    // `1,123-45.6E` is not read as the longitude `123-45.6E`.
    expect(readPositions("55-31.1N 1,123-45.6E").positions).toEqual([]);
  });

  test("exactly 90° and 180° are positions", () => {
    expect(readPositions("90-00.0S 180-00.0W").positions[0]?.position).toEqual([-180, -90]);
  });
});
