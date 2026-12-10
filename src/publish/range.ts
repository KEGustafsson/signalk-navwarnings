import { pathDistanceM } from "../foundation/distance";
import type { Position } from "../foundation/geometry";
import type { NavWarning, WarningsAnswer } from "../foundation/model";

const NM = 1852;
/** A warning on the chart stays until it is this much farther than the range, so one at the edge does not come and go. */
export const RANGE_HOLD = 1.1;

/** Where the boat is and where it is going, or why that is not known. */
export interface Around {
  readonly position: Position;
  /** The active route's waypoints, when one is active and could be read. */
  readonly route?: readonly Position[];
}

/** The warnings for the chart, and what the status says about those left off it. */
export interface ChartView {
  readonly answer: WarningsAnswer;
  /** The keys on the chart now, to hold them at the edge of the range on the next look. */
  readonly kept: ReadonlySet<string>;
  readonly note: string | undefined;
}

/** Whether a leg of `path` passes within `limitM` of the shape: the first one that does answers. */
function within(
  path: readonly Position[],
  shape: NavWarning["geometry"][number]["shape"],
  limitM: number
): boolean {
  for (let i = 1; i < path.length; i += 1) {
    const a = path[i - 1];
    const b = path[i];
    if (a !== undefined && b !== undefined && pathDistanceM([a, b], shape, limitM) <= limitM) {
      return true;
    }
  }
  return false;
}

function near(warning: NavWarning, around: Around, limitM: number): boolean {
  const boat = [around.position, around.position];
  return warning.geometry.some(
    (g) =>
      within(boat, g.shape, limitM) ||
      (around.route !== undefined && within(around.route, g.shape, limitM))
  );
}

/**
 * The warnings for the chart (plan §7.1): with a range, those in force within it of
 * the boat or of its active route, and every other warning, which has no resource.
 * With no range, or with no boat position (`around` is the reason), every warning:
 * nothing is left off the chart for want of a position. A warning on the chart
 * stays until it is `RANGE_HOLD` times the range away. When a warning is left off,
 * or the range cannot be applied, the note says so, so the chart never reads as
 * the whole picture (invariants 2, 3).
 */
export function chartView(
  answer: WarningsAnswer,
  around: Around | string,
  rangeM: number,
  before: ReadonlySet<string>
): ChartView {
  const inForce = answer.warnings.filter(
    (w) => w.state.status === "inForce" && w.geometry.length > 0
  );
  const all: ChartView = { answer, kept: new Set(inForce.map((w) => w.key)), note: undefined };
  if (rangeM <= 0) {
    return all;
  }
  const nm = Math.round((rangeM / NM) * 10) / 10;
  if (typeof around === "string") {
    const note =
      inForce.length === 0
        ? undefined
        : `chart shows every warning, not only those within ${nm} NM: ${around}`;
    return { ...all, note };
  }
  const kept = new Set(
    inForce
      .filter((w) => near(w, around, before.has(w.key) ? rangeM * RANGE_HOLD : rangeM))
      .map((w) => w.key)
  );
  const warnings = answer.warnings.filter(
    (w) => kept.has(w.key) || w.state.status !== "inForce" || w.geometry.length === 0
  );
  const where = around.route === undefined ? "the boat" : "the boat or its active route";
  return {
    answer: { ...answer, warnings },
    kept,
    note:
      kept.size === inForce.length
        ? undefined
        : `chart shows ${kept.size} of ${inForce.length} warnings, those within ${nm} NM of ${where}`
  };
}
