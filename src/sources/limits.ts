import type { WarningGeometry } from "../foundation/geometry";
import type { SourceRead, WarningObservation } from "../foundation/model";

/**
 * What one read may bring into the store (plan §10). A source is untrusted: a
 * list or a shape far past any real one would cost the store, the resources
 * and the relevance check on every evaluation.
 */
export const READ_LIMITS = {
  /** Warnings in one read; the rest are left out and the read is incomplete. */
  warnings: 2000,
  /** Shapes of one warning; past it, the warning is shown unlocated. */
  shapes: 500,
  /** Positions of one warning, all shapes together; past it, the warning is shown unlocated. */
  positions: 10_000
} as const;

function positionCount(geometry: readonly WarningGeometry[]): number {
  let count = 0;
  for (const { shape } of geometry) {
    count +=
      shape.type === "Point"
        ? 1
        : shape.type === "LineString"
          ? shape.coordinates.length
          : shape.coordinates.reduce((sum, ring) => sum + ring.length, 0);
  }
  return count;
}

/**
 * The observation, or the same warning shown unlocated when its geometry is
 * past the limits. Its text and area stay, so it is listed wherever its source
 * serves: more places than its shapes, never fewer (invariant 4).
 */
function locatable(observation: WarningObservation): WarningObservation {
  const shapes = observation.geometry.length;
  const positions = positionCount(observation.geometry);
  if (shapes <= READ_LIMITS.shapes && positions <= READ_LIMITS.positions) {
    return observation;
  }
  return {
    ...observation,
    geometry: [],
    unlocatedReason:
      `the source gives ${shapes} shapes of ${positions} positions, more than ` +
      `${READ_LIMITS.shapes} shapes or ${READ_LIMITS.positions} positions are read`
  };
}

/** The read within `READ_LIMITS`. A read cut to the limit is incomplete, so it withdraws nothing. */
export function withinLimits(read: SourceRead): SourceRead {
  const warnings = read.warnings.slice(0, READ_LIMITS.warnings).map(locatable);
  const left = read.warnings.length - warnings.length;
  if (left === 0) {
    return { ...read, warnings };
  }
  const detail = `${left} of ${read.warnings.length} warnings left out, more than ${READ_LIMITS.warnings} in one read`;
  const failure =
    read.outcome === "incomplete"
      ? { ...read.failure, detail: `${read.failure.detail}; ${detail}` }
      : { kind: "tooLarge" as const, detail };
  return { outcome: "incomplete", sourceId: read.sourceId, at: read.at, warnings, failure };
}
