/** WGS 84, longitude before latitude, degrees, as GeoJSON (plan §4). */
export type Position = readonly [lon: number, lat: number];

/** `[west, south, east, north]` in degrees. */
export type BBox = readonly [west: number, south: number, east: number, north: number];

export type WarningShape =
  | { readonly type: "Point"; readonly coordinates: Position }
  | { readonly type: "LineString"; readonly coordinates: readonly Position[] }
  | { readonly type: "Polygon"; readonly coordinates: readonly (readonly Position[])[] };

/** The stretch of a warning's text that a parsed position was read from (invariant 4). */
export interface TextSpan {
  /** Language key of the text in `WarningObservation.text`. */
  readonly lang: string;
  /** Offsets into that text, `end` exclusive. */
  readonly start: number;
  readonly end: number;
}

/**
 * A shape with where it came from. A parsed shape cannot be built without the
 * span of text it was read from.
 */
export type WarningGeometry =
  | { readonly provenance: "source"; readonly shape: WarningShape }
  | { readonly provenance: "parsed"; readonly shape: WarningShape; readonly span: TextSpan };

export function isPosition(value: unknown): value is Position {
  if (!Array.isArray(value) || value.length < 2) {
    return false;
  }
  const [lon, lat] = value as unknown[];
  return (
    typeof lon === "number" &&
    typeof lat === "number" &&
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    lon >= -180 &&
    lon <= 180 &&
    lat >= -90 &&
    lat <= 90
  );
}

export function shapePositions(shape: WarningShape): readonly Position[] {
  switch (shape.type) {
    case "Point":
      return [shape.coordinates];
    case "LineString":
      return shape.coordinates;
    case "Polygon":
      return shape.coordinates.flat();
  }
}

/** A line needs two positions; a polygon ring four, the last equal to the first. */
export function isWellFormedShape(shape: WarningShape): boolean {
  if (!shapePositions(shape).every(isPosition)) {
    return false;
  }
  switch (shape.type) {
    case "Point":
      return true;
    case "LineString":
      return shape.coordinates.length >= 2;
    case "Polygon":
      return shape.coordinates.length >= 1 && shape.coordinates.every(isClosedRing);
  }
}

function isClosedRing(ring: readonly Position[]): boolean {
  const first = ring[0];
  const last = ring[ring.length - 1];
  return (
    ring.length >= 4 &&
    first !== undefined &&
    last !== undefined &&
    first[0] === last[0] &&
    first[1] === last[1]
  );
}

export function withinBBox(p: Position, box: BBox): boolean {
  return p[0] >= box[0] && p[0] <= box[2] && p[1] >= box[1] && p[1] <= box[3];
}

/** The box around the shapes, or `undefined` for none. Does not handle the antimeridian. */
export function bboxOf(shapes: readonly WarningShape[]): BBox | undefined {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const shape of shapes) {
    for (const [lon, lat] of shapePositions(shape)) {
      west = Math.min(west, lon);
      east = Math.max(east, lon);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
    }
  }
  return west === Infinity ? undefined : [west, south, east, north];
}

export function bboxesMeet(a: BBox, b: BBox): boolean {
  return a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
}
