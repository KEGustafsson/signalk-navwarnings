import fc from "fast-check";
import { plainText } from "../../src/text/plain";
import { readPositions } from "../../src/text/position";
import { locateText } from "../../src/text/warning-text";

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

/** Whole minutes, a hyphen and seconds with one decimal: `02-55.0`. */
function seconds(centi: number): string {
  const tenths = (centi % 100) * 6;
  return `${pad(Math.floor(centi / 100), 2)}-${pad(Math.floor(tenths / 10), 2)}.${tenths % 10}`;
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
    `${pad(w.latDeg, 2)}-${minutes(w.latCenti, ".")}${ns(w)}\n${pad(w.lonDeg, 3)}-${minutes(w.lonCenti, ".")}${ew(w)}`,
  // DHN NAVAREA XVI, `12-02-55.0S 077-09-37.5W`: a hundredth of a minute is 0.6 seconds.
  "degrees, minutes and seconds": (w) =>
    `${pad(w.latDeg, 2)}-${seconds(w.latCenti)}${ns(w)} ${pad(w.lonDeg, 3)}-${seconds(w.lonCenti)}${ew(w)}`,
  // PING AVINAV BREST 359/2023, `46°10’04.66N – 001°14’06.62W`, here with the plain marks that
  // plainText reads its apostrophe and dash as.
  "degree and minute marks, then seconds": (w) =>
    `${pad(w.latDeg, 2)}°${seconds(w.latCenti).replace("-", "'")}${ns(w)} - ${pad(w.lonDeg, 3)}°${seconds(w.lonCenti).replace("-", "'")}${ew(w)}`,
  "degree, minute and second marks": (w) =>
    `${pad(w.latDeg, 2)}°${seconds(w.latCenti).replace("-", "'")}"${ns(w)} ${pad(w.lonDeg, 3)}° ${seconds(w.lonCenti).replace("-", "'")}″${ew(w)}`,
  // SHN Q-0172/26, `35-20,680´(S) 056-26,320´(W)`.
  "hemisphere in brackets": (w) =>
    `${pad(w.latDeg, 2)}-${minutes(w.latCenti, ",")}'(${ns(w)}) ${pad(w.lonDeg, 3)}-${minutes(w.lonCenti, ",")}' (${ew(w)})`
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

/** The characters `plainText` replaces. */
const REPLACED = [
  0xa0, 0x2007, 0x202f, 0x2010, 0x2011, 0x2012, 0x2013, 0x2014, 0x2212, 0x2044, 0x2215, 0xba, 0x2da,
  0x2019, 0x2b9, 0x60, 0xb4, 0x92, 0x93, 0x94, 0x201c, 0x201d
];
const NOT_PLAIN = new RegExp(`[a-z${REPLACED.map((code) => String.fromCharCode(code)).join("")}]`);

const close = (a: number, b: number): boolean => Math.abs(a - b) <= 0.05 * MINUTE;

describe("positions in every notation of plan §5", () => {
  test.each(Object.keys(NOTATIONS))("%s: read back to within 0.05′, with its span", (name) => {
    const notation = NOTATIONS[name] as Notation;
    fc.assert(
      fc.property(
        written,
        // List letters glued to the latitude or before it: SHN P-0083/26 `A.38-59.17S`, NAVAREA
        // VI 0425/26 `A-57-00S`, P-0014/26 `A - 41-07.06S`, Kystverket 144/26 `A: 73-01.32N`.
        fc.constantFrom(
          "",
          "AT ",
          "IN PSN: ",
          "(",
          "LIGHT BUOY ",
          "A.",
          "B-",
          "A - ",
          "B: ",
          "A\n"
        ),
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

  test("in lower case and with look-alike marks, each reads back with the span of the text as written", () => {
    const notations = Object.values(NOTATIONS);
    const char = (code: number): string => String.fromCharCode(code);
    /** A hyphen, a degree sign, a minute mark and a space, each as a look-alike. */
    const disguises: ((text: string) => string)[] = [
      (t) => t.toLowerCase(),
      (t) => t.replace(/-/g, char(0x2013)),
      (t) => t.replace(/-/g, char(0x2212)),
      (t) => t.replace(/°/g, char(0xba)),
      (t) => t.replace(/'/g, char(0x2019)),
      // A grave accent (AMSA NAVAREA X 129/26) and an acute accent (SHN Q-0172/26).
      (t) => t.replace(/'/g, "`"),
      (t) => t.replace(/'/g, char(0xb4)),
      (t) => t.replace(/ /g, char(0xa0))
    ];
    fc.assert(
      fc.property(
        written,
        fc.integer({ min: 0, max: notations.length - 1 }),
        fc.subarray(disguises),
        (w, n, applied) => {
          const position = (notations[n] as Notation)(w).replace(/^PSN /, "");
          const disguised = applied.reduce((t, f) => f(t), position);
          const text = `Light buoy in pos. ${disguised}, unlit.`;
          const located = locateText(text, "en", [-180, -90, 180, 90]);
          const [lon, lat] = expected(w);
          const [g] = located.geometry;
          const at = g?.shape.type === "Point" ? g.shape.coordinates : undefined;
          const span = g?.provenance === "parsed" ? g.span : undefined;
          expect({
            count: located.geometry.length,
            reason: located.unlocatedReason,
            near: at !== undefined && close(at[0], lon) && close(at[1], lat),
            span: text.slice(span?.start, span?.end)
          }).toEqual({ count: 1, reason: undefined, near: true, span: disguised });
        }
      ),
      { numRuns: 400 }
    );
  });

  test("plainText changes no offset: one character for each, and upper case only for a to z", () => {
    fc.assert(
      fc.property(fc.string({ unit: "grapheme", maxLength: 80 }), (text) => {
        const plain = plainText(text);
        expect({
          length: plain.length,
          again: plainText(plain),
          // Every UTF-16 offset, as locateText's spans count them, not every code point.
          kept: Array.from({ length: text.length }, (_, k) => k).every(
            (k) => plain[k] === text[k] || NOT_PLAIN.test(text[k] ?? "")
          )
        }).toEqual({ length: text.length, again: plain, kept: true });
      }),
      { numRuns: 400 }
    );
    expect(plainText("Straße 55°n")).toBe("STRAßE 55°N");
    // Each character there is, so that one replaced and not listed fails on every run.
    const changed = Array.from({ length: 0x10000 }, (_, code) => code).filter(
      (code) => plainText(String.fromCharCode(code)) !== String.fromCharCode(code)
    );
    const letters = Array.from({ length: 26 }, (_, i) => 0x61 + i);
    expect(changed).toEqual([...REPLACED, ...letters].sort((x, y) => x - y));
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

describe("minutes with any number of decimals", () => {
  // Number() rounds a long decimal part: 59.99… to 60, 00.00…1 to 0. The limits
  // are checked on the minutes as written (plan §5).
  // Few decimals, and as many as make Number() round: over 320 after the point.
  const decimals = fc.oneof(fc.integer({ min: 0, max: 20 }), fc.integer({ min: 320, max: 400 }));

  test("are read while the minutes written are under 60 and the degrees within their limit", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 59 }),
        decimals,
        fc.constantFrom("9", "0", "5"),
        fc.boolean(),
        (whole, n, digit, latitude) => {
          const m = `${pad(whole, 2)}.${digit.repeat(n)}1`;
          const text = latitude ? `PSN 89-${m}N 020-00E` : `PSN 55-00N 179-${m}E`;
          const read = readPositions(text);
          const value = read.positions[0]?.position[latitude ? 1 : 0] ?? NaN;
          expect({
            problems: read.problems.map((q) => q.reason),
            near: Math.abs(value - ((latitude ? 89 : 179) + Number(m) / 60)) < 1e-9
          }).toEqual({ problems: [], near: true });
        }
      ),
      { numRuns: 300 }
    );
  });

  test("are a problem from 60 minutes on, and at 90° or 180° with any digit not zero", () => {
    // 60 to 99 minutes and zeros; or under 60 minutes with one digit not zero after the zeros.
    const sixty = fc
      .tuple(fc.integer({ min: 60, max: 99 }), decimals)
      .map(([w, n]) => (n === 0 ? String(w) : `${w}.${"0".repeat(n)}`));
    const over = fc
      .tuple(fc.integer({ min: 0, max: 59 }), decimals, fc.integer({ min: 1, max: 9 }))
      .map(([w, n, d]) => `${pad(w, 2)}.${"0".repeat(n)}${d}`);
    const bad = fc.oneof(
      sixty.map((m) => `55-${m}N 020-00E`),
      sixty.map((m) => `55-00N 020-${m}E`),
      over.map((m) => `90-${m}N 020-00E`),
      over.map((m) => `55-00N 180-${m}E`)
    );
    fc.assert(
      fc.property(bad, (position) => {
        const read = readPositions(`PSN ${position} UNLIT.`);
        expect({ returned: read.positions.length, problem: read.problems.length > 0 }).toEqual({
          returned: 0,
          problem: true
        });
      }),
      { numRuns: 300 }
    );
  });

  test("of zeros only at 90° and 180° are still read", () => {
    const zeros = "0".repeat(323);
    const read = readPositions(`PSN 90-00.${zeros}N 180-00,${zeros}E`);
    expect(read.positions.map((p) => p.position)).toEqual([[180, 90]]);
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
