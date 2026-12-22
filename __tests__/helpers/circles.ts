import { haversineM } from "../../src/foundation/distance";
import type { TextLocation } from "../../src/text/warning-text";

/**
 * The radius of each shape of `located` that is a circle, 37 positions of which the first and the
 * nineteenth lie across from each other, in nautical miles to a hundredth; `undefined` for others.
 */
export function circleRadiiNm(located: TextLocation): (number | undefined)[] {
  return located.geometry.map(({ shape }) => {
    const ring = shape.type === "Polygon" ? shape.coordinates[0] : undefined;
    const [a, b] = [ring?.[0], ring?.[18]];
    return ring?.length !== 37 || a === undefined || b === undefined
      ? undefined
      : Math.round((haversineM(a, b) / 2 / 1852) * 100) / 100;
  });
}
