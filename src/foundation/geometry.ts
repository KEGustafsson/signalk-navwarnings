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

/**
 * The box around the shapes' positions, or `undefined` for none. It takes longitudes as written:
 * a shape that crosses the antimeridian needs `shapeBoxes` (distance.ts).
 */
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

/** Mean radius of the Earth, metres (IUGG). */
export const EARTH_RADIUS_M = 6_371_008.8;

/**
 * The square whose edges are `metres` north, south, east and west of `centre`,
 * as one box, or two where it crosses the antimeridian. Near a pole, where the
 * square spans every meridian, the boxes cover all longitudes.
 */
export function boxesAround(centre: Position, metres: number): BBox[] {
  const [lon, lat] = centre;
  const dLat = (metres / EARTH_RADIUS_M) * (180 / Math.PI);
  const south = Math.max(-90, lat - dLat);
  const north = Math.min(90, lat + dLat);
  // The square is widest, in degrees of longitude, at the edge nearer the pole.
  const cos = Math.cos((Math.max(Math.abs(south), Math.abs(north)) * Math.PI) / 180);
  const dLon = cos > 0 ? dLat / cos : Infinity;
  if (dLon >= 180) {
    return [[-180, south, 180, north]];
  }
  const west = lon - dLon;
  const east = lon + dLon;
  if (west < -180) {
    return [
      [west + 360, south, 180, north],
      [-180, south, east, north]
    ];
  }
  if (east > 180) {
    return [
      [west, south, 180, north],
      [-180, south, east - 360, north]
    ];
  }
  return [[west, south, east, north]];
}
