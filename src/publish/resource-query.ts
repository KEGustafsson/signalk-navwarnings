import {
  bboxesMeet,
  boxesAround,
  isPosition,
  type BBox,
  type Position
} from "../foundation/geometry";
import type { WarningResource } from "./resources";

/** What a list request narrows the resources to. */
export interface ResourceFilter {
  /** Nothing matches: the request asks for a property no warning resource has. */
  readonly none: boolean;
  /** One entry per spatial parameter (`bbox`, and `distance` with its centre). Of every entry,
   *  one box must meet a box around the resource's shape. */
  readonly areas: readonly (readonly BBox[])[];
  /** The most shapes listed; the notes of one line count as one shape. */
  readonly limit?: number;
}

/** A list of numbers as the server hands it over: an array, or `a,b,c` when it was not JSON. */
function numbers(value: unknown): number[] | undefined {
  const parts: unknown[] | undefined = Array.isArray(value)
    ? value
    : typeof value === "string" && value.trim() !== ""
      ? value.split(",").map((part) => (part.trim() === "" ? NaN : Number(part)))
      : undefined;
  return parts?.every((n): n is number => typeof n === "number" && Number.isFinite(n))
    ? parts
    : undefined;
}

/** `[lon1, lat1, lon2, lat2]`. West of east across the antimeridian gives two boxes. */
function bboxParam(value: unknown): BBox[] | undefined {
  const n = numbers(value);
  if (n?.length !== 4) {
    return undefined;
  }
  const [lon1, lat1, lon2, lat2] = n as [number, number, number, number];
  if (!isPosition([lon1, lat1]) || !isPosition([lon2, lat2])) {
    return undefined;
  }
  const south = Math.min(lat1, lat2);
  const north = Math.max(lat1, lat2);
  return lon1 <= lon2
    ? [[lon1, south, lon2, north]]
    : [
        [lon1, south, 180, north],
        [-180, south, lon2, north]
      ];
}

function positionParam(value: unknown): Position | undefined {
  const n = numbers(value);
  return n?.length === 2 && isPosition(n) ? [n[0] as number, n[1] as number] : undefined;
}

function positiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * Reads the Resources API list parameters: `bbox`, `position` with `distance`
 * (a square around the position, or around the vessel when no position is
 * given), and `limit`. With both `bbox` and `distance`, a resource must meet
 * each of them. `href` and `group` match nothing, since no warning
 * resource has either. A parameter that cannot be read, or that is not known
 * here, does not narrow the list: a warning is not left off the chart for it.
 */
export function readResourceFilter(
  query: Readonly<Record<string, unknown>>,
  vessel: () => Position | undefined
): ResourceFilter {
  if (query.href !== undefined || query.group !== undefined) {
    return { none: true, areas: [] };
  }
  const areas: BBox[][] = [];
  const bbox = bboxParam(query.bbox);
  if (bbox !== undefined) {
    areas.push(bbox);
  }
  const distance = positiveNumber(query.distance);
  if (distance !== undefined) {
    const centre = query.position === undefined ? vessel() : positionParam(query.position);
    if (centre !== undefined) {
      areas.push(boxesAround(centre, distance));
    }
  }
  const limit = positiveNumber(query.limit);
  return {
    none: false,
    areas,
    ...(limit === undefined ? {} : { limit: Math.floor(limit) })
  };
}

/** Whether a shape with `boxes` around it is in every area the filter asks for. */
export function inAreas(filter: ResourceFilter, boxes: readonly BBox[]): boolean {
  return (
    !filter.none &&
    filter.areas.every((area) => area.some((box) => boxes.some((b) => bboxesMeet(b, box))))
  );
}

/** The resources the filter lets through, in the order given. */
export function filterResources(
  resources: readonly WarningResource[],
  filter: ResourceFilter
): WarningResource[] {
  const matching = resources.filter((r) => inAreas(filter, r.boxes));
  if (filter.limit === undefined) {
    return matching;
  }
  const shapes = new Set<string>();
  return matching.filter((r) => {
    if (!shapes.has(r.shapeId) && shapes.size < (filter.limit ?? 0)) {
      shapes.add(r.shapeId);
    }
    return shapes.has(r.shapeId);
  });
}
