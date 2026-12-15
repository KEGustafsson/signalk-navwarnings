import type { NavWarning, SourceCoverage, SourceDescriptor } from "../foundation/model";
import { seaRegion } from "../foundation/regions";
import { parseIso } from "../foundation/time";
import { deriveState } from "./project";
import { readRecord, type IsRead } from "./read-sources";
import type { SourceHealth, StoreState } from "./state";

export interface SourceSetting {
  readonly descriptor: SourceDescriptor;
  readonly enabled: boolean;
  /** A source with no complete read for this long is stale, milliseconds. */
  readonly staleAfterMs: number;
}

/** The sources that are read: known to this version, which `settings` lists, and switched on. */
export function readSources(settings: readonly SourceSetting[]): IsRead {
  const read = new Set(settings.filter((s) => s.enabled).map((s) => s.descriptor.id));
  return (sourceId) => read.has(sourceId);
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
 * The warnings a source that is not read holds and that are not shown as in
 * force (plan §6.5): in force by the reports in the store, still listed by
 * this source at its last read, and not in force by the reports of the sources
 * that are read, whether none of them reports the warning or those that did
 * have withdrawn it or state an earlier end.
 */
function held(sourceId: string, state: StoreState, isRead: IsRead, nowMs: number): number {
  let count = 0;
  for (const record of state.warnings.values()) {
    const report = record.reports.get(sourceId);
    if (
      report === undefined ||
      report.withdrawnAt !== undefined ||
      deriveState(record, nowMs).status !== "inForce"
    ) {
      continue;
    }
    const shown = readRecord(record, isRead);
    if (shown === undefined || deriveState(shown, nowMs).status !== "inForce") {
      count += 1;
    }
  }
  return count;
}

/**
 * One entry per known source, enabled or not, and one per source that has
 * reports in the store but is no longer known, so that no stored warning is
 * without a coverage entry (invariant 2). `warnings` are the warnings shown,
 * those of the sources that are read; a source that is not read has none of
 * them and says how many it holds.
 */
export function coverage(
  state: StoreState,
  settings: readonly SourceSetting[],
  warnings: readonly NavWarning[],
  nowMs: number
): SourceCoverage[] {
  const isRead = readSources(settings);
  const out: SourceCoverage[] = settings.map((setting) => {
    const d = setting.descriptor;
    const health = state.sources.get(d.id);
    const [located, unlocated] = setting.enabled ? counts(d.id, warnings) : [0, 0];
    return {
      sourceId: d.id,
      name: d.name,
      area: d.area,
      serviceArea: d.serviceArea,
      region: seaRegion(d.region),
      ...verdict(setting, health, nowMs),
      ...(health?.lastAttempt === undefined ? {} : { lastAttempt: health.lastAttempt }),
      ...(health?.lastCompleteRead === undefined
        ? {}
        : { lastCompleteRead: health.lastCompleteRead }),
      located,
      unlocated,
      ...(setting.enabled ? {} : { held: held(d.id, state, isRead, nowMs) }),
      attribution: d.attribution,
      licence: d.licence,
      licenceUrl: d.licenceUrl
    };
  });
  const known = new Set(settings.map((s) => s.descriptor.id));
  for (const orphan of orphanSources(state, known)) {
    out.push({
      sourceId: orphan.sourceId,
      name: orphan.sourceId,
      area: "unknown",
      serviceArea: [-180, -90, 180, 90],
      state: "off",
      reason: "this version of the plugin does not read this source",
      located: 0,
      unlocated: 0,
      held: held(orphan.sourceId, state, isRead, nowMs),
      attribution: orphan.attribution,
      licence: orphan.licence,
      licenceUrl: orphan.licenceUrl
    });
  }
  return out;
}

function orphanSources(state: StoreState, known: ReadonlySet<string>) {
  const found = new Map<string, NavWarning["reports"][number]>();
  for (const record of state.warnings.values()) {
    for (const report of record.reports.values()) {
      if (!known.has(report.sourceId) && !found.has(report.sourceId)) {
        found.set(report.sourceId, report);
      }
    }
  }
  return [...found.values()];
}
