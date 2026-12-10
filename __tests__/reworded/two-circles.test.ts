import { haversineM } from "../../src/foundation/distance";
import type { Position } from "../../src/foundation/geometry";
import { sjofartsverketNavtex } from "../../src/sources/sjofartsverket";
import { locateText } from "../../src/text/warning-text";

const NM = 1852;
const AREA = sjofartsverketNavtex.descriptor.serviceArea;

/** Each shape as its kind and, for a circle, its radius in NM around `centres[i]`. */
function read(text: string, centres: readonly Position[]): string[] {
  return locateText(text, "en", AREA).geometry.map((g, i) => {
    const ring = g.shape.type === "Polygon" ? g.shape.coordinates[0] : undefined;
    const first = ring?.[0];
    const centre = centres[i];
    return ring?.length === 37 && first !== undefined && centre !== undefined
      ? `circle ${(haversineM(centre, first) / NM).toFixed(1)} NM`
      : g.shape.type;
  });
}

test("two circles in one sentence each keep their own radius", () => {
  // The line of LATVIAN NAV WARN 029/26 (fixtures/sjofartsverket/2026-12-06/Navtex.html),
  // "IN M2 AREA WITH A RADIUS OF 9 NM FROM CENTER PSN 56-43.00N 020-53.00E",
  // with a second circle added in the form the plan lists first, `WITHIN n NM OF`.
  const text =
    "FIRING EXERCISE IN PROGRESS\n" +
    "IN AREAS WITHIN 9 NM OF PSN 56-43.00N 020-53.00E AND WITHIN 5 NM OF PSN 57-10.00N 020-40.00E\n" +
    "AREA CLOSED FOR NAVIGATION DURING EXERCISE";
  const centres: Position[] = [
    [20 + 53 / 60, 56 + 43 / 60],
    [20 + 40 / 60, 57 + 10 / 60]
  ];
  // Before the fix: ["circle 5.0 NM", "Point"]. The first position takes the radius
  // written for the second, and the second is left a point.
  expect(read(text, centres)).toEqual(["circle 9.0 NM", "circle 5.0 NM"]);
});

test("a centre written APPROX. keeps its own radius", () => {
  const text =
    "FIRING EXERCISE IN PROGRESS\n" +
    "IN AREAS WITHIN 9 NM OF PSN 56-43.00N 020-53.00E AND WITHIN 5 NM FROM APPROX. 57-10.00N 020-40.00E\n" +
    "AREA CLOSED FOR NAVIGATION DURING EXERCISE";
  const centres: Position[] = [
    [20 + 53 / 60, 56 + 43 / 60],
    [20 + 40 / 60, 57 + 10 / 60]
  ];
  // Before the fix: ["circle 5.0 NM", "Point"].
  expect(read(text, centres)).toEqual(["circle 9.0 NM", "circle 5.0 NM"]);
});
