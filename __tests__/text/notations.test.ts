import { shapePositions } from "../../src/foundation/geometry";
import { locateText } from "../../src/text/warning-text";

/** Plan §5: curly marks are read, and a notation that is not read is named as a position. */

const WORLD: [number, number, number, number] = [-180, -90, 180, 90];
const read = (text: string) => locateText(text, "en", WORLD);

test("curly second marks, and those of Windows-1252 text read as Latin-1, are second marks", () => {
  // USCG MSI 5507/2024 writes `38°19’30”N 76°16’40”W`. Before: "the text gives no position".
  const want = [[-(76 + 16 / 60 + 40 / 3600), 38 + 19 / 60 + 30 / 3600]];
  for (const [minute, second] of [
    ["’", "”"],
    ["'", '"'],
    ["’", "“"],
    ["\u0092", "\u0094"],
    ["′", "″"]
  ]) {
    const text = `MOORING AREA (38°19${minute}30${second}N 76°16${minute}40${second}W)`;
    const { geometry, unlocatedReason } = read(text);
    expect([text, geometry.flatMap((g) => shapePositions(g.shape)), unlocatedReason]).toEqual([
      text,
      want,
      undefined
    ]);
    const span = geometry[0]?.provenance === "parsed" ? geometry[0].span : undefined;
    expect(text.slice(span?.start, span?.end)).toBe(text.slice(14, -1));
  }
});

test.each([
  ["WRECK IN 55-31.1 NORTH 012-44.7 EAST", "55-31.1 NORTH 012-44.7 EAST"],
  ["WRECK IN 55.5167N 012.7450E", "55.5167N 012.7450E"],
  ["WRECK IN 55.5167° N, 12.7450° E", "55.5167° N, 12.7450° E"],
  ["WRECK IN 553106N 0124442E", "553106N 0124442E"],
  ["WRECK IN 55 - 31.1 N 012 - 44.7 E", "55 - 31.1 N 012 - 44.7 E"],
  ["BOUNDED BY 40 DEGREES 21 MINUTES NORTH, 39 DEGREES", "40 DEGREES 21 MINUTES NORTH"],
  ["OBSTRUCTION 45 15 619N 066 05 285W", "45 15 619N 066 05 285W"]
])("%s: the position is named, not denied", (text, named) => {
  // Before: "the text gives no position".
  expect(read(text)).toEqual({
    geometry: [],
    unlocatedReason: `no position could be read from the text: "${named}" is a position in a notation that is not read`
  });
});

test.each([
  "BOUNDED BY 10°S AND 131°W, SOUTHWARDS OF PARALLEL 60°S",
  "WARNINGS IN FORCE: 247/26, 248/26. TEL +44 1923 956574 OR 24 S",
  "SPEED 5 KNOTS, WIND 15 N 20 E"
])("a text without a position still says so: %s", (text) => {
  expect(read(text).unlocatedReason).toBe("the text gives no position");
});
