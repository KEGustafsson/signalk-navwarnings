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

function inForce(c: SourceCoverage): string {
  return (
    `${c.located + c.unlocated} in force` + (c.unlocated > 0 ? ` (${c.unlocated} unlocated)` : "")
  );
}

/** A source that is read: by name, with its state and reason unless it is current. */
function readPart(c: SourceCoverage): string {
  if (c.state === "current") {
    return `${c.name}: ${inForce(c)}, read ${stamp(c.lastCompleteRead)}`;
  }
  return (
    `${c.name} ${c.state.toUpperCase()} (${c.reason ?? "no reason given"}): ${inForce(c)}, ` +
    `last complete read ${stamp(c.lastCompleteRead)}`
  );
}

/**
 * The sources that are not read, counted by reason, with the warnings they hold: kept in the
 * store and not shown (plan §6.5). Each one is named in `/v1/sources` and the panel.
 */
function offParts(off: readonly SourceCoverage[]): string[] {
  const byReason = new Map<string, { sources: number; held: number }>();
  for (const c of off) {
    const reason = c.reason ?? "no reason given";
    const group = byReason.get(reason) ?? { sources: 0, held: 0 };
    group.sources += 1;
    group.held += c.held ?? 0;
    byReason.set(reason, group);
  }
  return [...byReason].map(
    ([reason, { sources, held }]) =>
      `${sources} ${sources === 1 ? "source" : "sources"} off (${reason})` +
      (held > 0 ? `: ${held} held, not shown` : "")
  );
}

const ORDER: Readonly<Record<SourceCoverage["state"], number>> = {
  failing: 0,
  stale: 1,
  current: 2,
  off: 3
};

/**
 * The plugin status (plan §7.3): every source that is read by name with its count and last
 * complete read, failing and stale ones first with the reason (invariant 2); the sources that
 * are off as a count per reason, with the warnings they hold and do not show (plan §6.5).
 */
export function statusLine(
  coverage: readonly SourceCoverage[],
  problems: readonly string[]
): StatusLine {
  const read = coverage
    .filter((c) => c.state !== "off")
    .sort((a, b) => ORDER[a.state] - ORDER[b.state]);
  const parts = [
    ...(read.length > 0 ? [] : [NO_SOURCES]),
    ...read.map(readPart),
    ...offParts(coverage.filter((c) => c.state === "off")),
    ...problems
  ];
  return { message: parts.join("; "), failing: coverage.some((c) => c.state === "failing") };
}
