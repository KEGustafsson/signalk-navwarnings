import { keyAuthority, type WarningKey } from "../foundation/key";
import type {
  CompleteRead,
  SourceDescriptor,
  SourceRead,
  WarningObservation,
  WarningReport
} from "../foundation/model";
import { HOUR_MS, parseIso } from "../foundation/time";
import { deriveState } from "./project";
import type { SourceHealth, StoreState, WarningRecord } from "./state";

/** Cancelled, expired and withdrawn warnings stay this long (plan §6.3). */
export const RETENTION_MS = 24 * HOUR_MS;

type Warnings = Map<WarningKey, WarningRecord>;

/**
 * The state after a read. Pure: the same state and read give the same result,
 * and no clock is read. Every read adds what it saw; only `withdrawAbsent`,
 * which takes a `CompleteRead`, marks anything as gone (invariant 1).
 */
export function applyRead(
  state: StoreState,
  read: SourceRead,
  source: SourceDescriptor
): StoreState {
  if (read.sourceId !== source.id) {
    throw new Error(`read of ${read.sourceId} applied as ${source.id}`);
  }
  const warnings: Warnings = new Map(state.warnings);
  for (const observation of read.warnings) {
    upsertReport(warnings, observation, read, source);
  }
  for (const observation of read.warnings) {
    applyCancellations(warnings, observation, read);
  }
  if (read.outcome === "complete") {
    withdrawAbsent(warnings, read);
  }
  const sources = new Map(state.sources);
  sources.set(source.id, nextHealth(state.sources.get(source.id), read));
  return { warnings, sources };
}

function upsertReport(
  warnings: Warnings,
  observation: WarningObservation,
  read: SourceRead,
  source: SourceDescriptor
): void {
  const record = warnings.get(observation.key);
  const previous = record?.reports.get(source.id);
  const report: WarningReport = {
    sourceId: source.id,
    observation,
    firstSeen: previous?.firstSeen ?? read.at,
    lastSeen: read.at,
    attribution: source.attribution,
    licence: source.licence,
    licenceUrl: source.licenceUrl
  };
  const reports = new Map(record?.reports);
  reports.set(source.id, report);
  warnings.set(observation.key, { ...record, key: observation.key, reports });
}

/** A warning cancels only warnings of its own authority, and never itself (plan §6.3). */
function applyCancellations(warnings: Warnings, by: WarningObservation, read: SourceRead): void {
  for (const target of by.cancels) {
    const record = warnings.get(target);
    if (
      record === undefined ||
      record.cancelled !== undefined ||
      target === by.key ||
      keyAuthority(target) !== keyAuthority(by.key)
    ) {
      continue;
    }
    warnings.set(target, { ...record, cancelled: { by: by.key, at: read.at } });
  }
}

/** Marks this source's reports of warnings the complete read did not list. */
function withdrawAbsent(warnings: Warnings, read: CompleteRead): void {
  const listed = new Set(read.warnings.map((w) => w.key));
  for (const [key, record] of warnings) {
    const report = record.reports.get(read.sourceId);
    if (report === undefined || report.withdrawnAt !== undefined || listed.has(key)) {
      continue;
    }
    const reports = new Map(record.reports);
    reports.set(read.sourceId, { ...report, withdrawnAt: read.at });
    warnings.set(key, { ...record, reports });
  }
}

function nextHealth(previous: SourceHealth | undefined, read: SourceRead): SourceHealth {
  if (read.outcome === "complete") {
    return { lastAttempt: read.at, lastCompleteRead: read.at, consecutiveFailures: 0 };
  }
  return {
    lastAttempt: read.at,
    ...(previous?.lastCompleteRead === undefined
      ? {}
      : { lastCompleteRead: previous.lastCompleteRead }),
    lastFailure: { at: read.at, failure: read.failure },
    consecutiveFailures: (previous?.consecutiveFailures ?? 0) + 1
  };
}

/**
 * Drops warnings that ended at least `RETENTION_MS` ago and that no source
 * still lists. Returns the same object when nothing is dropped.
 */
export function prune(state: StoreState, nowMs: number): StoreState {
  let warnings: Warnings | undefined;
  for (const [key, record] of state.warnings) {
    if (endedLongAgo(record, nowMs)) {
      warnings ??= new Map(state.warnings);
      warnings.delete(key);
    }
  }
  return warnings === undefined ? state : { warnings, sources: state.sources };
}

function endedLongAgo(record: WarningRecord, nowMs: number): boolean {
  const state = deriveState(record, nowMs);
  if (state.status === "inForce") {
    return false;
  }
  for (const report of record.reports.values()) {
    if (report.withdrawnAt === undefined) {
      return false;
    }
  }
  const endedMs = parseIso(state.at);
  return endedMs !== undefined && nowMs - endedMs >= RETENTION_MS;
}
