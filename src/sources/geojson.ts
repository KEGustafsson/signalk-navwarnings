import {
  isWellFormedShape,
  shapePositions,
  withinBBox,
  type BBox,
  type Position,
  type WarningGeometry,
  type WarningShape
} from "../foundation/geometry";
import type { WarningObservation } from "../foundation/model";

export type Json = Record<string, unknown>;

export function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function position(value: unknown): Position {
  const pair = Array.isArray(value) ? (value as unknown[]) : [];
  return [pair[0] as number, pair[1] as number];
}

/**
 * A GeoJSON geometry as single shapes; `undefined` when it is not a geometry
 * this plugin knows. Coordinates are checked afterwards, by `sourceGeometry`.
 */
export function geojsonShapes(geometry: unknown): WarningShape[] | undefined {
  if (!isObject(geometry) || !Array.isArray(geometry.coordinates)) {
    return undefined;
  }
  const c = geometry.coordinates as unknown[];
  const line = (v: unknown): Position[] => (Array.isArray(v) ? v.map(position) : []);
  const polygon = (v: unknown): Position[][] => (Array.isArray(v) ? v.map(line) : []);
  switch (geometry.type) {
    case "Point":
      return [{ type: "Point", coordinates: position(c) }];
    case "MultiPoint":
      return c.map((v) => ({ type: "Point", coordinates: position(v) }));
    case "LineString":
      return [{ type: "LineString", coordinates: line(c) }];
    case "MultiLineString":
      return c.map((v) => ({ type: "LineString", coordinates: line(v) }));
    case "Polygon":
      return [{ type: "Polygon", coordinates: polygon(c) }];
    case "MultiPolygon":
      return c.map((v) => ({ type: "Polygon", coordinates: polygon(v) }));
    default:
      return undefined;
  }
}

export type Located = Pick<WarningObservation, "geometry" | "unlocatedReason">;

/**
 * The shapes a source gave, or the reason they are not used. `undefined`
 * shapes are geometry that could not be read. Shapes outside the service area
 * are refused whole: with the two axes swapped by a server every position
 * lands outside it (invariant 4).
 */
export function sourceGeometry(
  shapes: readonly WarningShape[] | undefined,
  serviceArea: BBox
): Located {
  if (shapes === undefined || shapes.length === 0 || !shapes.every(isWellFormedShape)) {
    return { geometry: [], unlocatedReason: "the source's geometry could not be read" };
  }
  const inside = shapes.every((s) => shapePositions(s).every((p) => withinBBox(p, serviceArea)));
  if (!inside) {
    return {
      geometry: [],
      unlocatedReason: "the source's geometry lies outside its service area and was not used"
    };
  }
  return { geometry: shapes.map((shape): WarningGeometry => ({ provenance: "source", shape })) };
}
