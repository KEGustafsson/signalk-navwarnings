import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { locateText } from "../../src/text/warning-text";
import { lastMarker } from "../../src/text/lists";

const AREA = sjofartsverketNavtex.descriptor.serviceArea;
const C = "55-00.0N 020-00.0E";
const NM = 1852;

// Every amount, unit and spacing the radius grammar (src/text/radius.ts) reads, in each
// wording it reads, before and after the centre.
const AMOUNTS = ["5", "05", "005", "0.5", "1,5", "12.25", "1500", "1500.5", "2 500", "09"];
const UNITS = ["NM", "NAUTICAL MILES", "NAUTICAL MILE", "CABLES", "CABLE", "CBLS", "CBL"];
const METRE_UNITS = ["METRES", "METERS", "M"];
const GAPS = [" ", "", "\n", "  "];
const FORMS: readonly ((amount: string) => string)[] = [
  (a) => `WITHIN ${a} OF PSN ${C}.`,
  (a) => `RADIUS OF ${a} FROM PSN ${C}.`,
  (a) => `RADIUS ${a} PSN ${C}.`,
  (a) => `RADIUS: ${a}, PSN ${C}.`,
  (a) => `PSN ${C} ${a} RADIUS.`,
  (a) => `PSN ${C} ${a} AROUND.`,
  (a) => `DANGER ${a} AROUND PSN ${C}.`,
  (a) => `PSN ${C}\n${a} RADIUS.`
];

function metres(amount: string, unit: string): number {
  const n = Number(amount.replace(" ", "").replace(",", "."));
  if (unit.startsWith("N")) {
    return n * NM;
  }
  return unit.startsWith("C") ? (n * NM) / 10 : n;
}

test("each radius the grammar reads makes a circle, not a point beside unread text", () => {
  const points: string[] = [];
  for (const form of FORMS) {
    for (const amount of AMOUNTS) {
      for (const unit of [...UNITS, ...METRE_UNITS]) {
        for (const gap of GAPS) {
          const m = metres(amount, unit);
          if (m <= 0 || m > 50 * NM) {
            continue;
          }
          const text = form(`${amount}${gap}${unit}`);
          const shapes = locateText(text, "en", AREA).geometry.map((g) => g.shape);
          const [only] = shapes;
          const circle =
            shapes.length === 1 && only?.type === "Polygon" && only.coordinates[0]?.length === 37;
          if (!circle) {
            points.push(text);
          }
        }
      }
    }
  }
  // Before the fix: 215 of them, among them `WITHIN 05NM OF`, `RADIUS 1500.5 M`, `2 500M RADIUS`.
  expect(points).toEqual([]);
});

test("a list number or letter before a stop is none when a digit follows the stop", () => {
  // `51.` of `WITHIN 51.5 NM` was taken for a list number, so the words cut there kept
  // `WITHIN` for the next list. Before the fix 49 of these 50 texts were read wrong.
  const wrong: string[] = [];
  for (const n of ["1", "5", "51", "A", "B"]) {
    for (const decimal of ["5", "05", "50"]) {
      for (const lead of ["", "WITHIN ", "ALONG LINES "]) {
        const text = `${lead}${n}.${decimal} NM`;
        if (lastMarker(text, 0, text.length) !== undefined) {
          wrong.push(text);
        }
      }
    }
  }
  for (const [text, at] of [
    ["A. WITHIN 51.5 NM", 0],
    ["2)55-05.0N", 0],
    ["1. a 2. b 3.5 NM", 5],
    ["(B) 51.5 NM", 0],
    ["X 1) 0.5 NM", 2]
  ] as const) {
    if (lastMarker(text, 0, text.length) !== at) {
      wrong.push(text);
    }
  }
  expect(wrong).toEqual([]);
});
