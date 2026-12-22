import fc from "fast-check";
import { locateText } from "../../src/text/warning-text";

/**
 * Plan §5, invariant 4: a latitude and a longitude are one position only side by side in one. A
 * list written longitude first and the sides of a box give no point across two of their members.
 */

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
const read = (text: string): [string[], string | undefined] => {
  const located = locateText(text, "en", WORLD);
  return [located.geometry.map((g) => g.shape.type), located.unlocatedReason];
};
const two = (n: number): string => String(n).padStart(2, "0");
const lat = fc
  .tuple(fc.integer({ min: 0, max: 89 }), fc.integer({ min: 0, max: 599 }))
  .map(([d, m]) => `${two(d)}-${two(Math.floor(m / 10))}.${m % 10}N`);
const lon = fc
  .tuple(fc.integer({ min: 0, max: 179 }), fc.integer({ min: 0, max: 599 }))
  .map(([d, m]) => `${String(d).padStart(3, "0")}-${two(Math.floor(m / 10))}.${m % 10}E`);
const lead = fc.constantFrom("WRECKS IN ", "AREA ", "CABLE ALONG ", "BUOY NO 15 ", "TRACK: ");

test("a list written longitude first draws nothing and says what was not read", () => {
  const wrong: string[] = [];
  fc.assert(
    fc.property(
      lead,
      fc.array(fc.tuple(lon, lat), { minLength: 1, maxLength: 6 }),
      fc.constantFrom(" ", ", ", " - ", "\n"),
      fc.constantFrom(", ", " ", "\n", "; ", " AND ", " TO ", "\nB. "),
      (words, list, within, between) => {
        const text = words + list.map((p) => p.join(within)).join(between);
        const [shapes, reason] = read(text);
        if (shapes.length > 0 || reason?.startsWith("no position could be read") !== true) {
          wrong.push(`${text}: ${shapes.join()} ${reason ?? ""}`);
        }
      }
    ),
    { numRuns: 3000 }
  );
  // Before the fix: `012-44.7E 55-31.1N, 013-44.7E 56-31.1N` was a point at 55-31.1N 013-44.7E.
  expect(wrong).toEqual([]);
});

test("two latitudes and then two longitudes are no point", () => {
  const wrong: string[] = [];
  const joint = fc.constantFrom(" TO ", " AND ", " ", ", ", " - ");
  fc.assert(
    fc.property(
      fc.constantFrom("AREA ", "", "SURVEY IN "),
      lat,
      joint,
      lat,
      fc.constantFrom(" ", ", ", "\n", " - "),
      lon,
      joint,
      lon,
      (words, s, a, n, middle, w, b, e) => {
        const text = `${words}${s}${a}${n}${middle}${w}${b}${e}`;
        const [shapes, reason] = read(text);
        if (shapes.length > 0 || reason === undefined) {
          wrong.push(`${text}: ${shapes.join()}`);
        }
      }
    ),
    { numRuns: 2000 }
  );
  // Before the fix: `36-30N TO 37-00N, 122-00W TO 123-00W` was a point at 37-00N 122-00W.
  expect(wrong).toEqual([]);
});

test.each([
  // A latitude that was not read before the first longitude: the rest is latitude first.
  "BUOYS 55-2O.0N 020-08.0E 55-20.0N 020-25.0E",
  "BUOYS 30-50.308N / W 077-14.313W\n30-49.309N / 077-17.466W",
  // One longitude for the second of two latitudes, and one latitude for two longitudes.
  "FROM 10-00N TO 11-00N 020-00E",
  "AT 10-00N 020-00E TO 021-00E"
])("a position beside a coordinate without its own is still read: %s", (text) => {
  expect(read(text)[0]).toEqual(["Point"]);
});
