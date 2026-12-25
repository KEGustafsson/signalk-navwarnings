import type { BBox, Position, WarningShape } from "../foundation/geometry";
import { circle } from "../text/shape";
import { sourceGeometry, type Located } from "./geojson";
import { childrenNamed, descendants, find, localName, textAt, type XmlElement } from "./xml";

/**
 * The geometry of S-124 v2.0.0 datasets (plan §2.9): points, lines and areas in EPSG:4326 with
 * latitude first, as GML writes it, and full circles by centre point. `s124.ts` reads the rest.
 */

const NM_M = 1852;

/**
 * The entry of `table` named by a name read from a dataset, only when the table holds it itself:
 * `__proto__` or `constructor` in a dataset must not reach what every object inherits.
 */
export function ownEntry<T>(table: Readonly<Record<string, T>>, name: string): T | undefined {
  return Object.hasOwn(table, name) ? table[name] : undefined;
}

/** `lat lon lat lon ...` as positions, longitude first; undefined when it does not read. */
function positions(list: string | undefined): Position[] | undefined {
  const n = (list ?? "").trim().split(/\s+/).map(Number);
  if (n.length < 2 || n.length % 2 !== 0 || n.some((v) => !Number.isFinite(v))) {
    return undefined;
  }
  const out: Position[] = [];
  for (let i = 0; i < n.length; i += 2) {
    out.push([n[i + 1] as number, n[i] as number]);
  }
  return out;
}

/**
 * Only EPSG:4326, latitude first, is read; no srsName means the dataset's, which is that. Nor are
 * positions of three numbers, which would read as other pairs.
 */
function wgs84(el: XmlElement): boolean {
  const { srsName: srs, srsDimension: dimension } = el.attrs;
  return (
    (srs === undefined || /EPSG(?:\/0\/|::?)4326$/.test(srs)) &&
    (dimension === undefined || dimension.trim() === "2")
  );
}

/**
 * The positions of a `pos` or `posList`, which may name its own CRS: one that is not
 * EPSG:4326 is not read as latitude and longitude (invariant 4).
 */
function coords(el: XmlElement | undefined): Position[] | undefined {
  return el === undefined || !wgs84(el) ? undefined : positions(el.text);
}

/** Metres per unit of an S-100 radius. */
const UNIT_M: Readonly<Record<string, number>> = { NM: NM_M, m: 1, km: 1000 };

/** A `LinearRing` as positions, from its `posList` or its `pos` elements. */
function linearRing(linear: XmlElement): Position[] | undefined {
  const posList = find(linear, ["posList"]);
  if (posList !== undefined) {
    return coords(posList);
  }
  const pos = childrenNamed(linear, "pos");
  return pos.every(wgs84) ? positions(pos.map((p) => p.text).join(" ")) : undefined;
}

/** A `Ring` whose one curve member is a full `S100_CircleByCenterPoint`, as a closed ring. */
function circleRing(el: XmlElement): Position[] | undefined {
  const circles = descendants(el, "S100_CircleByCenterPoint");
  const c = circles[0];
  if (descendants(el, "curveMember").length !== 1 || circles.length !== 1 || c === undefined) {
    return undefined;
  }
  const centre = coords(find(c, ["pos"]))?.[0];
  const radius = find(c, ["radius"]);
  const metres = Number(radius?.text.trim()) * (ownEntry(UNIT_M, radius?.attrs.uom ?? "NM") ?? NaN);
  const angle = Math.abs(Number(textAt(c, "angularDistance") ?? "360"));
  return centre === undefined || !(metres > 0) || angle !== 360
    ? undefined
    : circle(centre, metres);
}

/** A ring: a position list, or curve members of which the only one read is a full circle. */
function ring(el: XmlElement | undefined): Position[] | undefined {
  if (el === undefined) {
    return undefined;
  }
  const linear = find(el, ["LinearRing"]);
  return linear === undefined ? circleRing(el) : linearRing(linear);
}

function point(body: XmlElement): WarningShape[] | undefined {
  const p = coords(find(body, ["pos"]))?.[0];
  return p === undefined ? undefined : [{ type: "Point", coordinates: p }];
}

function curve(body: XmlElement): WarningShape[] | undefined {
  const segments = (find(body, ["segments"]) ?? body).children;
  // An arc among the segments does not read: drawn without it, the line would be another one.
  const parts = segments.map((s) =>
    localName(s.name) === "LineStringSegment" ? coords(find(s, ["posList"])) : undefined
  );
  if (segments.length === 0 || parts.some((p) => p === undefined)) {
    return undefined;
  }
  return [{ type: "LineString", coordinates: (parts as Position[][]).flat() }];
}

function surface(body: XmlElement): WarningShape[] | undefined {
  const patches = descendants(body, "patches").flatMap((p) => p.children);
  const polygons = patches.map((patch) => {
    if (localName(patch.name) !== "PolygonPatch") {
      return undefined;
    }
    const rings = [ring(find(patch, ["exterior"])), ...childrenNamed(patch, "interior").map(ring)];
    return rings.some((r) => r === undefined) ? undefined : (rings as Position[][]);
  });
  if (patches.length === 0 || polygons.some((p) => p === undefined)) {
    return undefined;
  }
  return (polygons as Position[][][]).map((coordinates) => ({ type: "Polygon", coordinates }));
}

const READERS: Readonly<Record<string, (body: XmlElement) => WarningShape[] | undefined>> = {
  pointProperty: point,
  curveProperty: curve,
  surfaceProperty: surface
};

/** The shapes of one `geometry` element; undefined when any part does not read. */
function shapesOf(geometry: XmlElement): WarningShape[] | undefined {
  const shapes: WarningShape[] = [];
  for (const prop of geometry.children) {
    const body = prop.children[0];
    const reader = ownEntry(READERS, localName(prop.name));
    const read =
      body === undefined || reader === undefined || !wgs84(body) ? undefined : reader(body);
    if (read === undefined) {
      return undefined;
    }
    for (const shape of read) {
      shapes.push(shape);
    }
  }
  return shapes;
}

/** Why a warning whose parts have no `geometry` has no shape from the source. */
export const NO_GEOMETRY = "the source gives no geometry";

/** The shapes of a warning's parts, or the reason they are not used. */
export function locate(parts: readonly XmlElement[], serviceArea: BBox): Located {
  const geometries = parts.flatMap((p) => childrenNamed(p, "geometry"));
  if (geometries.length === 0) {
    return { geometry: [], unlocatedReason: NO_GEOMETRY };
  }
  const read = geometries.map(shapesOf);
  return sourceGeometry(read.every((s) => s !== undefined) ? read.flat() : undefined, serviceArea);
}
