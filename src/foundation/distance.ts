import { bboxOf, EARTH_RADIUS_M, type BBox, type Position, type WarningShape } from "./geometry";

/**
 * Distances between a path (the vessel's position, its look-ahead, a route) and
 * a warning's shape, in metres (plan §7.2). Each stretch of the path of at most
 * `PIECE_M` is measured in a flat projection centred on that stretch, so the
 * error stays small near the stretch, where a distance decides a notification.
 * Far from it the error grows, which only moves a distance that is already
 * well over any threshold. Longitude differences are taken across the
 * antimeridian; near the poles the projection does not hold.
 */

const RAD = Math.PI / 180;
/** The longest stretch of a path measured in one projection. */
const PIECE_M = 2000;

type XY = readonly [x: number, y: number];

/**
 * The flat projection around `centre`: metres east and north of it. Longitude
 * is taken as given, so a caller passes longitudes already moved next to the
 * centre.
 */
function projector(centre: Position): (p: Position) => XY {
  const [lon0, lat0] = centre;
  const k = EARTH_RADIUS_M * RAD;
  const cos = Math.cos(lat0 * RAD);
  return ([lon, lat]) => [(lon - lon0) * k * cos, (lat - lat0) * k];
}

/** `lon` moved by whole turns to within 180° of `near`. */
function nextTo(lon: number, near: number): number {
  return lon - 360 * Math.round((lon - near) / 360);
}

/**
 * `line` with each longitude moved next to the one before it, so an edge that
 * crosses 180° stays short, then the whole line moved by whole turns so its
 * middle is next to `centreLon`.
 */
function unwrapped(line: readonly Position[], centreLon: number): Position[] {
  const out: Position[] = [];
  let prev: number | undefined;
  for (const [lon, lat] of line) {
    const l = prev === undefined ? lon : nextTo(lon, prev);
    out.push([l, lat]);
    prev = l;
  }
  let west = Infinity;
  let east = -Infinity;
  for (const [lon] of out) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
  }
  const shift = nextTo((west + east) / 2, centreLon) - (west + east) / 2;
  return shift === 0 ? out : out.map(([lon, lat]) => [lon + shift, lat]);
}

/** Great-circle distance, metres. */
export function haversineM(a: Position, b: Position): number {
  const dLat = (b[1] - a[1]) * RAD;
  const dLon = (b[0] - a[0]) * RAD;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * RAD) * Math.cos(b[1] * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** The position `metres` from `from` on the initial bearing `bearingRad` (true, clockwise from north). */
export function destination(from: Position, bearingRad: number, metres: number): Position {
  const d = metres / EARTH_RADIUS_M;
  const lat1 = from[1] * RAD;
  const lon1 = from[0] * RAD;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(bearingRad)
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearingRad) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2)
    );
  let lon = lon2 / RAD;
  lon -= 360 * Math.round(lon / 360);
  return [lon, lat2 / RAD];
}

function pointSegment(p: XY, a: XY, b: XY): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t =
    len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function cross(o: XY, a: XY, b: XY): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function segmentsCross(a: XY, b: XY, c: XY, d: XY): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Whether the lines from `a` to `b` and from `c` to `d` cross. */
export function linesCross(a: Position, b: Position, c: Position, d: Position): boolean {
  const near = ([lon, lat]: Position): XY => [nextTo(lon, a[0]), lat];
  return segmentsCross(near(a), near(b), near(c), near(d));
}

function segmentSegment(a: XY, b: XY, c: XY, d: XY): number {
  if (segmentsCross(a, b, c, d)) {
    return 0;
  }
  return Math.min(
    pointSegment(a, c, d),
    pointSegment(b, c, d),
    pointSegment(c, a, b),
    pointSegment(d, a, b)
  );
}

/** Even-odd rule over every ring, so a hole is outside. */
function insideRings(p: XY, rings: readonly (readonly XY[])[]): boolean {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const a = ring[i] as XY;
      const b = ring[j] as XY;
      if (
        a[1] > p[1] !== b[1] > p[1] &&
        p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
      ) {
        inside = !inside;
      }
    }
  }
  return inside;
}

/** The shape's edges, a point as an edge of no length. */
function edges(shape: WarningShape): readonly (readonly Position[])[] {
  switch (shape.type) {
    case "Point":
      return [[shape.coordinates]];
    case "LineString":
      return [shape.coordinates];
    case "Polygon":
      return shape.coordinates;
  }
}

/** Distance from the segment `a`–`b` (projected around its middle) to the shape. */
function pieceDistance(a: Position, b: Position, shape: WarningShape): number {
  const centreLon = a[0] + (nextTo(b[0], a[0]) - a[0]) / 2;
  const project = projector([centreLon, (a[1] + b[1]) / 2]);
  const pa = project([nextTo(a[0], centreLon), a[1]]);
  const pb = project([nextTo(b[0], centreLon), b[1]]);
  const lines = edges(shape).map((line) => unwrapped(line, centreLon).map(project));
  if (shape.type === "Polygon" && (insideRings(pa, lines) || insideRings(pb, lines))) {
    return 0;
  }
  let best = Infinity;
  for (const line of lines) {
    if (line.length === 1) {
      best = Math.min(best, pointSegment(line[0] as XY, pa, pb));
    }
    for (let i = 1; i < line.length; i += 1) {
      best = Math.min(best, segmentSegment(pa, pb, line[i - 1] as XY, line[i] as XY));
    }
  }
  return best;
}

/** `path` with no stretch longer than `PIECE_M`. A path of one position stays one. */
function pieces(path: readonly Position[]): [Position, Position][] {
  const first = path[0];
  if (first === undefined) {
    return [];
  }
  if (path.length === 1) {
    return [[first, first]];
  }
  const out: [Position, Position][] = [];
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1] as Position;
    const b = path[i] as Position;
    const n = Math.max(1, Math.ceil(haversineM(a, b) / PIECE_M));
    let dLon = b[0] - a[0];
    dLon -= 360 * Math.round(dLon / 360);
    let prev = a;
    for (let k = 1; k <= n; k += 1) {
      const next: Position = k === n ? b : [a[0] + (dLon * k) / n, a[1] + ((b[1] - a[1]) * k) / n];
      out.push([prev, next]);
      prev = next;
    }
  }
  return out;
}

/** The box around `a` and `b` grown by `metres` on each side, as degrees. */
function grownBox(a: Position, b: Position, metres: number): BBox {
  const dLat = metres / (EARTH_RADIUS_M * RAD);
  const lat = Math.max(Math.abs(a[1]), Math.abs(b[1])) + dLat;
  const dLon = lat >= 89 ? 360 : dLat / Math.cos(lat * RAD);
  return [
    Math.min(a[0], b[0]) - dLon,
    Math.min(a[1], b[1]) - dLat,
    Math.max(a[0], b[0]) + dLon,
    Math.max(a[1], b[1]) + dLat
  ];
}

function boxesMeet(a: BBox, b: BBox): boolean {
  if (a[1] > b[3] || b[1] > a[3]) {
    return false;
  }
  if (a[2] - a[0] >= 360 || b[2] - b[0] >= 360) {
    return true;
  }
  // Compare longitudes with `b` moved by whole turns next to `a`.
  for (const shift of [-360, 0, 360]) {
    if (a[0] <= b[2] + shift && b[0] + shift <= a[2]) {
      return true;
    }
  }
  return false;
}

/**
 * A box around the shape. Each line or ring is unwrapped as in `unwrapped`,
 * next to the shape's first position, so the box of a shape that crosses 180°
 * reaches past it, which `boxesMeet` compares by whole turns.
 */
function shapeBox(shape: WarningShape): BBox {
  const known = SHAPE_BOXES.get(shape);
  if (known !== undefined) {
    return known;
  }
  const box = measuredBox(shape);
  SHAPE_BOXES.set(shape, box);
  return box;
}

/** The box of each shape measured: a shape is never changed, and is asked for every second. */
const SHAPE_BOXES = new WeakMap<WarningShape, BBox>();

function measuredBox(shape: WarningShape): BBox {
  const lines = edges(shape);
  const near = lines[0]?.[0]?.[0] ?? 0;
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const line of lines) {
    for (const [lon, lat] of unwrapped(line, near)) {
      west = Math.min(west, lon);
      east = Math.max(east, lon);
      south = Math.min(south, lat);
      north = Math.max(north, lat);
    }
  }
  return [west, south, east, north];
}

/**
 * The boxes around `shape`, in longitudes from -180° to 180°: one, or two where it crosses or
 * touches the antimeridian, as `boxesAround` gives. Each edge is taken the short way round, as the
 * distances are. A ring from -180° to 180° straight across would collapse to one meridian so, and
 * gets the box of its positions as well.
 */
export function shapeBoxes(shape: WarningShape): BBox[] {
  const [west, south, east, north] = shapeBox(shape);
  const plain = bboxOf([shape]);
  const across = plain !== undefined && plain[0] === -180 && plain[2] === 180 ? [plain] : [];
  if (west === Infinity) {
    return [];
  }
  if (east - west >= 360) {
    return [[-180, south, 180, north]];
  }
  // From -180° up to 180°, which `nextTo` reads as -180°.
  const w = nextTo(west, 0);
  const e = w + (east - west);
  if (e > 180) {
    return [[w, south, 180, north], [-180, south, e - 360, north], ...across];
  }
  // The meridian of 180° is that of -180° too.
  const edge: BBox[] = [
    ...(w === -180 ? [[180, south, 180, north] as const] : []),
    ...(e === 180 ? [[-180, south, -180, north] as const] : [])
  ];
  return [[w, south, e, north], ...edge, ...across];
}

/** How many stretches of a path share one box, which is tried before theirs. */
const GROUP = 64;

interface Stretches {
  readonly box: BBox;
  readonly pieces: readonly {
    readonly from: Position;
    readonly to: Position;
    readonly box: BBox;
  }[];
}

/**
 * A path made ready to be measured against many shapes: its stretches with the boxes around
 * them grown by `within`, in groups, so that a shape far from a long route costs a few
 * comparisons and not one per stretch.
 */
export interface PreparedPath {
  readonly box: BBox;
  readonly groups: readonly Stretches[];
}

function around(boxes: readonly BBox[]): BBox {
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    west = Math.min(west, b[0]);
    south = Math.min(south, b[1]);
    east = Math.max(east, b[2]);
    north = Math.max(north, b[3]);
  }
  return [west, south, east, north];
}

export function preparePath(path: readonly Position[], within = Infinity): PreparedPath {
  const every: BBox = [-Infinity, -Infinity, Infinity, Infinity];
  const all = pieces(path).map(([from, to]) => ({
    from,
    to,
    box: Number.isFinite(within) ? grownBox(from, to, within) : every
  }));
  const groups: Stretches[] = [];
  for (let i = 0; i < all.length; i += GROUP) {
    const part = all.slice(i, i + GROUP);
    groups.push({ box: around(part.map((p) => p.box)), pieces: part });
  }
  return { box: around(groups.map((g) => g.box)), groups };
}

/**
 * The least distance from the path to `shape`, metres: 0 where the path touches or enters it. A
 * stretch of the path whose box, grown by the path's `within`, does not meet the shape's box is
 * not measured; when no stretch is, the answer is `Infinity`, which says only that the shape is
 * farther than `within`.
 */
export function preparedDistanceM(path: PreparedPath, shape: WarningShape): number {
  const box = shapeBox(shape);
  let best = Infinity;
  if (!boxesMeet(path.box, box)) {
    return best;
  }
  for (const group of path.groups) {
    if (!boxesMeet(group.box, box)) {
      continue;
    }
    for (const { from, to, box: near } of group.pieces) {
      if (boxesMeet(near, box)) {
        best = Math.min(best, pieceDistance(from, to, shape));
        if (best === 0) {
          return 0;
        }
      }
    }
  }
  return best;
}

/** `preparedDistanceM` for a path measured against one shape. */
export function pathDistanceM(
  path: readonly Position[],
  shape: WarningShape,
  within = Infinity
): number {
  return preparedDistanceM(preparePath(path, within), shape);
}
