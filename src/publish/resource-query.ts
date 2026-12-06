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
  /** The resource's shape must meet one of these. `undefined`: anywhere. */
  readonly boxes?: readonly BBox[];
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
 * given), and `limit`. `href` and `group` match nothing, since no warning
 * resource has either. A parameter that cannot be read, or that is not known
 * here, does not narrow the list: a warning is not left off the chart for it.
 */
export function readResourceFilter(
  query: Readonly<Record<string, unknown>>,
  vessel: () => Position | undefined
): ResourceFilter {
  if (query.href !== undefined || query.group !== undefined) {
    return { none: true };
  }
  const boxes: BBox[][] = [];
  const bbox = bboxParam(query.bbox);
  if (bbox !== undefined) {
    boxes.push(bbox);
  }
  const distance = positiveNumber(query.distance);
  if (distance !== undefined) {
    const centre = query.position === undefined ? vessel() : positionParam(query.position);
    if (centre !== undefined) {
      boxes.push(boxesAround(centre, distance));
    }
  }
  const limit = positiveNumber(query.limit);
  return {
    none: false,
    // `bbox` and `distance` together: both must hold.
    ...(boxes.length === 0 ? {} : { boxes: boxes.reduce(intersections) }),
    ...(limit === undefined ? {} : { limit: Math.floor(limit) })
  };
}

function intersections(a: readonly BBox[], b: readonly BBox[]): BBox[] {
  const out: BBox[] = [];
  for (const x of a) {
    for (const y of b) {
      if (bboxesMeet(x, y)) {
        out.push([
          Math.max(x[0], y[0]),
          Math.max(x[1], y[1]),
          Math.min(x[2], y[2]),
          Math.min(x[3], y[3])
        ]);
      }
    }
  }
  return out;
}

/** The resources the filter lets through, in the order given. */
export function filterResources(
  resources: readonly WarningResource[],
  filter: ResourceFilter
): WarningResource[] {
  if (filter.none) {
    return [];
  }
  const { boxes } = filter;
  const matching =
    boxes === undefined
      ? [...resources]
      : resources.filter((r) => boxes.some((box) => bboxesMeet(r.bbox, box)));
  return filter.limit === undefined ? matching : matching.slice(0, filter.limit);
}
