import { NO_SOURCES } from "../foundation/ids";
import type { SourceCoverage } from "../foundation/model";

export interface StatusLine {
  readonly message: string;
  /** A source that is enabled is failing: shown as a plugin error. */
  readonly failing: boolean;
}

function stamp(iso: string | undefined): string {
  return iso === undefined ? "never" : `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;
}

/** What a source that is not read holds: kept in the store, not shown (plan §6.5). */
function heldPart(held: number): string {
  return held === 0 ? "none held" : `${held} held, not shown`;
}

function sourcePart(c: SourceCoverage): string {
  const count =
    c.state === "off"
      ? heldPart(c.held ?? 0)
      : `${c.located + c.unlocated} in force` +
        (c.unlocated > 0 ? ` (${c.unlocated} unlocated)` : "");
  if (c.state === "current") {
    return `${c.name}: ${count}, read ${stamp(c.lastCompleteRead)}`;
  }
  return (
    `${c.name} ${c.state.toUpperCase()} (${c.reason ?? "no reason given"}): ${count}, ` +
    `last complete read ${stamp(c.lastCompleteRead)}`
  );
}

/**
 * The plugin status (plan §7.3): every source by name with its state, count
 * and last complete read, so a failing, stale or switched-off source is in the
 * line (invariant 2). A switched-off source says how many warnings it holds:
 * they stay in the store and are not shown (plan §6.5).
 */
export function statusLine(
  coverage: readonly SourceCoverage[],
  problems: readonly string[]
): StatusLine {
  const parts = [
    ...(coverage.some((c) => c.state !== "off") ? [] : [NO_SOURCES]),
    ...coverage.map(sourcePart),
    ...problems
  ];
  return { message: parts.join("; "), failing: coverage.some((c) => c.state === "failing") };
}
