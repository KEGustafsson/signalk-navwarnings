import type { NavWarning, SourceCoverage, SourceDescriptor } from "../foundation/model";
import { parseIso } from "../foundation/time";
import type { SourceHealth, StoreState } from "./state";

export interface SourceSetting {
  readonly descriptor: SourceDescriptor;
  readonly enabled: boolean;
  /** A source with no complete read for this long is stale, milliseconds. */
  readonly staleAfterMs: number;
}

type Verdict = Pick<SourceCoverage, "state" | "reason">;

function verdict(setting: SourceSetting, health: SourceHealth | undefined, nowMs: number): Verdict {
  if (!setting.enabled) {
    return { state: "off", reason: "not enabled" };
  }
  if (health?.lastAttempt === undefined) {
    return { state: "stale", reason: "not read yet" };
  }
  if (health.lastFailure?.at === health.lastAttempt) {
    return { state: "failing", reason: health.lastFailure.failure.detail };
  }
  const completeMs = parseIso(health.lastCompleteRead);
  if (completeMs === undefined) {
    return { state: "stale", reason: "no complete read yet" };
  }
  if (nowMs - completeMs > setting.staleAfterMs) {
    return { state: "stale", reason: `no complete read since ${health.lastCompleteRead}` };
  }
  return { state: "current" };
}

/** Warnings in force that the source still lists, by whether its own report has geometry. */
function counts(sourceId: string, warnings: readonly NavWarning[]): [number, number] {
  let located = 0;
  let unlocated = 0;
  for (const warning of warnings) {
    const report = warning.reports.find((r) => r.sourceId === sourceId);
    if (warning.state.status !== "inForce" || report === undefined || report.withdrawnAt) {
      continue;
    }
    if (report.observation.geometry.length > 0) {
      located += 1;
    } else {
      unlocated += 1;
    }
  }
  return [located, unlocated];
}

/**
 * One entry per known source, enabled or not, and one per source that has
 * reports in the store but is no longer known, so that no stored warning is
 * without a coverage entry (invariant 2).
 */
export function coverage(
  state: StoreState,
  settings: readonly SourceSetting[],
  warnings: readonly NavWarning[],
  nowMs: number
): SourceCoverage[] {
  const out: SourceCoverage[] = settings.map((setting) => {
    const d = setting.descriptor;
    const health = state.sources.get(d.id);
    const [located, unlocated] = counts(d.id, warnings);
    return {
      sourceId: d.id,
      name: d.name,
      area: d.area,
      serviceArea: d.serviceArea,
      ...verdict(setting, health, nowMs),
      ...(health?.lastAttempt === undefined ? {} : { lastAttempt: health.lastAttempt }),
      ...(health?.lastCompleteRead === undefined
        ? {}
        : { lastCompleteRead: health.lastCompleteRead }),
      located,
      unlocated,
      attribution: d.attribution,
      licence: d.licence,
      licenceUrl: d.licenceUrl
    };
  });
  const known = new Set(settings.map((s) => s.descriptor.id));
  for (const orphan of orphanSources(warnings, known)) {
    const [located, unlocated] = counts(orphan.sourceId, warnings);
    out.push({
      sourceId: orphan.sourceId,
      name: orphan.sourceId,
      area: "unknown",
      serviceArea: [-180, -90, 180, 90],
      state: "off",
      reason: "this version of the plugin does not read this source",
      located,
      unlocated,
      attribution: orphan.attribution,
      licence: orphan.licence,
      licenceUrl: orphan.licenceUrl
    });
  }
  return out;
}

function orphanSources(warnings: readonly NavWarning[], known: ReadonlySet<string>) {
  const found = new Map<string, NavWarning["reports"][number]>();
  for (const warning of warnings) {
    for (const report of warning.reports) {
      if (!known.has(report.sourceId) && !found.has(report.sourceId)) {
        found.set(report.sourceId, report);
      }
    }
  }
  return [...found.values()];
}
