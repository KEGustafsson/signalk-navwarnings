import { EARTH_RADIUS_M, type BBox, type Position, type WarningShape } from "./geometry";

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

/** One line or ring of a shape, unwrapped as in `unwrapped` but not yet moved next to a centre. */
interface Line {
  readonly positions: readonly Position[];
  /** The middle longitude of the line, which `unwrapped` moves next to the centre. */
  readonly mid: number;
  readonly box: BBox;
}

/** A shape made ready for measuring, once per shape object (plan §10). */
interface Prepared {
  readonly lines: readonly Line[];
  readonly polygon: boolean;
  /** Around every line, each unwrapped next to the shape's first position. */
  readonly box: BBox;
}

const preparedShapes = new WeakMap<WarningShape, Prepared>();

function lineOf(line: readonly Position[], near: number): Line {
  const positions = unwrapped(line, near);
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lon, lat] of positions) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return { positions, mid: (west + east) / 2, box: [west, south, east, north] };
}

/**
 * The shape's lines and box. Each line is unwrapped next to the shape's first
 * position, so the box of a shape that crosses 180° reaches past it, which
 * `boxesMeet` compares by whole turns.
 */
function prepare(shape: WarningShape): Prepared {
  const known = preparedShapes.get(shape);
  if (known !== undefined) {
    return known;
  }
  const raw = edges(shape);
  const near = raw[0]?.[0]?.[0] ?? 0;
  const lines = raw.map((line) => lineOf(line, near));
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { box } of lines) {
    west = Math.min(west, box[0]);
    south = Math.min(south, box[1]);
    east = Math.max(east, box[2]);
    north = Math.max(north, box[3]);
  }
  const made = {
    lines,
    polygon: shape.type === "Polygon",
    box: [west, south, east, north] as BBox
  };
  preparedShapes.set(shape, made);
  return made;
}

/**
 * Even-odd rule over every ring, so a hole is outside, in degrees with each
 * ring moved by `shifts`. The projection is linear in longitude and latitude,
 * so a position is inside in degrees exactly when it is inside projected.
 */
function insideRings(p: Position, lines: readonly Line[], shifts: readonly number[]): boolean {
  let inside = false;
  lines.forEach((line, n) => {
    const ring = line.positions;
    const x = p[0] - (shifts[n] ?? 0);
    const y = p[1];
    // A ray from outside the ring's box crosses the ring an even number of times.
    if (x < line.box[0] || x > line.box[2] || y < line.box[1] || y > line.box[3]) {
      return;
    }
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
      const a = ring[i] as Position;
      const b = ring[j] as Position;
      if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) {
        inside = !inside;
      }
    }
  });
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

/** Whether `[west, south, east, north]` of the two positions, moved by `shift`, meets `reach`. */
function edgeMeets(p: Position, q: Position, shift: number, reach: BBox): boolean {
  return (
    Math.min(p[0], q[0]) + shift <= reach[2] &&
    Math.max(p[0], q[0]) + shift >= reach[0] &&
    Math.min(p[1], q[1]) <= reach[3] &&
    Math.max(p[1], q[1]) >= reach[1]
  );
}

/**
 * Distance from the segment `a`–`b` (projected around its middle) to the
 * shape. With a finite `within`, an edge whose box does not meet the
 * segment's box grown by `within` is not measured: it is farther than that.
 * With `start`, a polygon measures 0 when `a` is inside it; `pathDistanceM`
 * asks that of the path's first position only.
 */
function pieceDistance(
  a: Position,
  b: Position,
  shape: Prepared,
  within: number,
  start: boolean
): number {
  const centreLon = a[0] + (nextTo(b[0], a[0]) - a[0]) / 2;
  const project = projector([centreLon, (a[1] + b[1]) / 2]);
  const aa: Position = [nextTo(a[0], centreLon), a[1]];
  const bb: Position = [nextTo(b[0], centreLon), b[1]];
  const shifts = shape.lines.map((line) => nextTo(line.mid, centreLon) - line.mid);
  if (start && shape.polygon && insideRings(aa, shape.lines, shifts)) {
    return 0;
  }
  const reach = Number.isFinite(within) ? grownBox(aa, bb, within) : undefined;
  const at = (p: Position, shift: number): XY => project([p[0] + shift, p[1]]);
  const [pa, pb] = [project(aa), project(bb)];
  let best = Infinity;
  shape.lines.forEach((line, n) => {
    const shift = shifts[n] ?? 0;
    const ps = line.positions;
    if (
      reach !== undefined &&
      !edgeMeets([line.box[0], line.box[1]], [line.box[2], line.box[3]], shift, reach)
    ) {
      return;
    }
    if (ps.length === 1) {
      best = Math.min(best, pointSegment(at(ps[0] as Position, shift), pa, pb));
    }
    for (let i = 1; i < ps.length; i += 1) {
      const p = ps[i - 1] as Position;
      const q = ps[i] as Position;
      if (reach === undefined || edgeMeets(p, q, shift, reach)) {
        best = Math.min(best, segmentSegment(pa, pb, at(p, shift), at(q, shift)));
      }
    }
  });
  return best;
}

const piecesOfPath = new WeakMap<readonly Position[], readonly [Position, Position][]>();

/** `path` with no stretch longer than `PIECE_M`. A path of one position stays one. */
function pieces(path: readonly Position[]): readonly [Position, Position][] {
  const known = piecesOfPath.get(path);
  if (known !== undefined) {
    return known;
  }
  const made = cutPieces(path);
  piecesOfPath.set(path, made);
  return made;
}

function cutPieces(path: readonly Position[]): [Position, Position][] {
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
 * The least distance from `path` to `shape`, metres: 0 where the path touches
 * or enters it. A stretch of the path whose box, grown by `within`, does not
 * meet the shape's box is not measured; when no stretch is, the answer is
 * `Infinity`, which says only that the shape is farther than `within`.
 *
 * Only the path's first position is tested for lying inside a polygon: from
 * there on, the path enters or leaves the polygon only by crossing one of its
 * edges, and every edge near a stretch is measured.
 */
export function pathDistanceM(
  path: readonly Position[],
  shape: WarningShape,
  within = Infinity
): number {
  const prepared = prepare(shape);
  let best = Infinity;
  let start = true;
  for (const [a, b] of pieces(path)) {
    if (Number.isFinite(within) && !boxesMeet(grownBox(a, b, within), prepared.box)) {
      // Outside the shape's box, so outside the shape.
      start = false;
      continue;
    }
    best = Math.min(best, pieceDistance(a, b, prepared, within, start));
    start = false;
    if (best === 0) {
      return 0;
    }
  }
  return best;
}

/**
 * Whether the boxes around two shapes meet, each line unwrapped as
 * `pathDistanceM` measures it. Shapes whose boxes do not meet are apart.
 */
export function boxesOfShapesMeet(a: WarningShape, b: WarningShape): boolean {
  return boxesMeet(prepare(a).box, prepare(b).box);
}
