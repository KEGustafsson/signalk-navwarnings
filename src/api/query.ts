import { shapeBoxes } from "../foundation/distance";
import { bboxesMeet, type BBox } from "../foundation/geometry";
import type { NavWarning } from "../foundation/model";
import { parseIso } from "../foundation/time";

export interface WarningQuery {
  readonly bbox?: BBox;
  /** Milliseconds since the epoch. */
  readonly at?: number;
}

// The fraction is optional as a whole, so a long run of digits is matched one way only.
const DECIMAL = /^-?(?:\d+(?:\.\d*)?|\.\d+)$/;

export type ParsedQuery =
  | { readonly ok: true; readonly query: WarningQuery }
  | { readonly ok: false; readonly error: string };

/** Reads `bbox=west,south,east,north` and `at=<ISO 8601 with offset>`; a value that is not
 *  one is an error, never ignored. */
export function parseQuery(params: Readonly<Record<string, unknown>>): ParsedQuery {
  const query: { bbox?: BBox; at?: number } = {};
  if (params.bbox !== undefined) {
    const parts = typeof params.bbox === "string" ? params.bbox.split(",") : [];
    // Number("") is 0: an empty part must not read as the equator or Greenwich.
    const n = parts.every((part) => DECIMAL.test(part.trim())) ? parts.map(Number) : [];
    const [west, south, east, north] = n;
    if (
      n.length !== 4 ||
      west === undefined ||
      south === undefined ||
      east === undefined ||
      north === undefined ||
      !n.every(Number.isFinite) ||
      west > east ||
      south > north
    ) {
      return { ok: false, error: "bbox must be west,south,east,north in degrees" };
    }
    query.bbox = [west, south, east, north];
  }
  if (params.at !== undefined) {
    const at = parseIso(params.at);
    if (at === undefined) {
      return { ok: false, error: "at must be an ISO 8601 time with Z or an offset" };
    }
    query.at = at;
  }
  return { ok: true, query };
}

function inForceAt(warning: NavWarning, at: number | undefined): boolean {
  if (warning.state.status !== "inForce") {
    return false;
  }
  if (at === undefined) {
    return true;
  }
  const from = parseIso(warning.validFrom);
  const until = parseIso(warning.validUntil);
  return (from === undefined || from <= at) && (until === undefined || until > at);
}

/**
 * The warnings in force that the query asks for. A warning without geometry,
 * or with a stated reason why a shape its source gave is missing, matches
 * every `bbox`: where all of it applies is not known, so it is never left out
 * (invariant 4).
 */
export function selectWarnings(warnings: readonly NavWarning[], query: WarningQuery): NavWarning[] {
  return warnings.filter((warning) => {
    if (!inForceAt(warning, query.at)) {
      return false;
    }
    const { bbox } = query;
    if (
      bbox === undefined ||
      warning.unlocatedReason !== undefined ||
      warning.geometry.length === 0
    ) {
      return true;
    }
    return warning.geometry.some((g) => shapeBoxes(g.shape).some((box) => bboxesMeet(box, bbox)));
  });
}
