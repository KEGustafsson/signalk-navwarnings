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

function sourcePart(c: SourceCoverage): string {
  const count =
    `${c.located + c.unlocated} in force` + (c.unlocated > 0 ? ` (${c.unlocated} unlocated)` : "");
  if (c.state === "current") {
    return `${c.name}: ${count}, read ${stamp(c.lastCompleteRead)}`;
  }
  return (
    `${c.name} ${c.state.toUpperCase()} (${c.reason ?? "no reason given"}): ${count}, ` +
    `last complete read ${stamp(c.lastCompleteRead)}`
  );
}

/**
 * The plugin status (plan §7.3): every source by name with its state, so a
 * failing, stale or switched-off source is in the line (invariant 2).
 */
export function statusLine(
  coverage: readonly SourceCoverage[],
  problems: readonly string[]
): StatusLine {
  const on = coverage.filter((c) => c.state !== "off");
  const off = coverage.filter((c) => c.state === "off");
  const parts = on.length === 0 ? [NO_SOURCES] : on.map(sourcePart);
  if (off.length > 0) {
    parts.push(`Off: ${off.map((c) => `${c.name} (${c.reason ?? "no reason given"})`).join(", ")}`);
  }
  parts.push(...problems);
  return { message: parts.join("; "), failing: on.some((c) => c.state === "failing") };
}
