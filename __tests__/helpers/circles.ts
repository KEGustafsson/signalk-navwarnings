import { haversineM } from "../../src/foundation/distance";
import type { TextLocation } from "../../src/text/warning-text";

/** The centre of each circle of `located`, longitude and latitude to a thousandth of a degree. */
export function circleCentres(located: TextLocation): string[] {
  return located.geometry.flatMap(({ shape }) => {
    const ring = shape.type === "Polygon" ? shape.coordinates[0] : undefined;
    const [north, south] = [ring?.[0], ring?.[18]];
    return ring?.length !== 37 || north === undefined || south === undefined
      ? []
      : `${north[0].toFixed(3)} ${((north[1] + south[1]) / 2).toFixed(3)}`;
  });
}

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
