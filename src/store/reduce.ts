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
import type { Cancellation, SourceHealth, StoreState, WarningRecord } from "./state";

/** Cancelled, expired and withdrawn warnings stay this long (plan §6.3). */
export const RETENTION_MS = 24 * HOUR_MS;

type Warnings = Map<WarningKey, WarningRecord>;
type Pending = Map<WarningKey, readonly Cancellation[]>;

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
  const pending: Pending = new Map(state.pendingCancellations);
  for (const observation of read.warnings) {
    upsertReport(warnings, observation, read, source);
  }
  applyPending(warnings, pending);
  for (const observation of read.warnings) {
    applyCancellations(warnings, pending, observation, read);
  }
  if (read.outcome === "complete") {
    withdrawAbsent(warnings, read);
  }
  const sources = new Map(state.sources);
  sources.set(source.id, nextHealth(state.sources.get(source.id), read));
  return { warnings, sources, pendingCancellations: pending };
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

/**
 * A warning cancels only warnings of its own authority, and never itself
 * (plan §6.3). A cancellation of a warning the store does not hold waits in
 * `pending` until a read reports that warning. Each cancelling warning's
 * cancellation waits on its own, so one of them leaving the store does not
 * take another's with it.
 */
function applyCancellations(
  warnings: Warnings,
  pending: Pending,
  by: WarningObservation,
  read: SourceRead
): void {
  for (const target of by.cancels) {
    if (target === by.key || keyAuthority(target) !== keyAuthority(by.key)) {
      continue;
    }
    const record = warnings.get(target);
    if (record === undefined) {
      const waiting = pending.get(target) ?? [];
      if (!waiting.some((c) => c.by === by.key)) {
        pending.set(target, [...waiting, { by: by.key, at: read.at }]);
      }
    } else if (record.cancelled === undefined) {
      warnings.set(target, { ...record, cancelled: { by: by.key, at: read.at } });
    }
  }
}

/** Cancels the warnings that a waiting cancellation names and that the store now holds, each
 *  by the earliest cancellation waiting for it. */
function applyPending(warnings: Warnings, pending: Pending): void {
  for (const [target, waiting] of pending) {
    const record = warnings.get(target);
    if (record === undefined) {
      continue;
    }
    pending.delete(target);
    const earliest = waiting[0];
    if (record.cancelled === undefined && earliest !== undefined) {
      warnings.set(target, { ...record, cancelled: earliest });
    }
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
 * still lists, and waiting cancellations whose cancelling warning has left the
 * store. Returns the same object when nothing is dropped.
 */
export function prune(state: StoreState, nowMs: number): StoreState {
  let warnings: Warnings | undefined;
  for (const [key, record] of state.warnings) {
    if (endedLongAgo(record, nowMs)) {
      warnings ??= new Map(state.warnings);
      warnings.delete(key);
    }
  }
  const pending = warnings === undefined ? undefined : prunePending(state, warnings);
  if (warnings === undefined && pending === undefined) {
    return state;
  }
  return {
    warnings: warnings ?? state.warnings,
    sources: state.sources,
    pendingCancellations: pending ?? state.pendingCancellations
  };
}

/** The waiting cancellations without those whose cancelling warning is not in `held`, or
 *  `undefined` when every one stays. */
function prunePending(state: StoreState, held: Warnings): Pending | undefined {
  let pending: Pending | undefined;
  for (const [target, waiting] of state.pendingCancellations) {
    const kept = waiting.filter((c) => held.has(c.by));
    if (kept.length === waiting.length) {
      continue;
    }
    pending ??= new Map(state.pendingCancellations);
    if (kept.length === 0) {
      pending.delete(target);
    } else {
      pending.set(target, kept);
    }
  }
  return pending;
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
