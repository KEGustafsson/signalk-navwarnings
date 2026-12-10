import { keyAuthority, type WarningKey } from "../foundation/key";
import type {
  CompleteRead,
  SourceDescriptor,
  SourceRead,
  WarningObservation,
  WarningReport
} from "../foundation/model";
import { HOUR_MS, parseIso, type IsoTime } from "../foundation/time";
import { deriveState } from "./project";
import type { Cancellation, SourceHealth, StoreState, WarningRecord } from "./state";

/** Cancelled, expired and withdrawn warnings stay this long (plan §6.3). */
export const RETENTION_MS = 24 * HOUR_MS;

type Warnings = Map<WarningKey, WarningRecord>;

/**
 * The state after a read. Pure: the same state and read give the same result,
 * and no clock is read. Every read adds what it saw; only `withdrawAbsent`,
 * which takes a `CompleteRead`, marks anything as gone (invariant 1), and an
 * empty one only when the read before was empty too (`heldEmpty`). An
 * incomplete read takes no shape away either (`seenWhole`).
 */
export function applyRead(
  state: StoreState,
  given: SourceRead,
  source: SourceDescriptor
): StoreState {
  if (given.sourceId !== source.id) {
    throw new Error(`read of ${given.sourceId} applied as ${source.id}`);
  }
  const read = heldEmpty(state, given);
  const warnings: Warnings = new Map(state.warnings);
  const arrived = new Set<WarningKey>();
  for (const observation of read.warnings) {
    if (!warnings.has(observation.key)) {
      arrived.add(observation.key);
    }
    upsertReport(warnings, observation, read, source);
  }
  cancelArrivals(warnings, arrived);
  for (const observation of [...read.warnings].sort(byKey)) {
    applyCancellations(warnings, observation, read);
  }
  if (read.outcome === "complete") {
    withdrawAbsent(warnings, read);
  }
  const sources = new Map(state.sources);
  sources.set(source.id, nextHealth(state.sources.get(source.id), read));
  return { warnings, sources };
}

/**
 * The read as the store takes it (plan §6.1). A complete read that lists no
 * warning, from a source whose last read listed some, would withdraw them all:
 * an empty answer from a server that is starting up or failing looks just the
 * same. It is held back as a failed read, so the source shows as failing with
 * the reason, and the warnings are withdrawn only when the next read is empty
 * too (invariant 1).
 */
function heldEmpty(state: StoreState, read: SourceRead): SourceRead {
  if (read.outcome !== "complete" || read.warnings.length > 0) {
    return read;
  }
  const health = state.sources.get(read.sourceId);
  const failure = health?.lastFailure;
  if (
    failure !== undefined &&
    failure.at === health?.lastAttempt &&
    failure.failure.kind === "emptyList"
  ) {
    return read;
  }
  let listed = 0;
  for (const record of state.warnings.values()) {
    const report = record.reports.get(read.sourceId);
    if (report !== undefined && report.withdrawnAt === undefined) {
      listed += 1;
    }
  }
  if (listed === 0) {
    return read;
  }
  return {
    outcome: "incomplete",
    sourceId: read.sourceId,
    at: read.at,
    warnings: [],
    failure: {
      kind: "emptyList",
      detail: `an empty list where ${listed} warnings were listed; they are withdrawn if the next read is empty too`
    }
  };
}

/**
 * What the report holds after this read (plan §6.1). An incomplete read can
 * show a warning in part: a Traficom read in which one layer failed has only
 * the shapes of the layers that answered. So from an incomplete read, a report
 * the source still lists keeps its text and shapes, which go together, while a
 * read gives fewer shapes; the rest is as this read gives it, and the
 * cancellations are those of both, so one the part names is kept and applies
 * also to a warning read later. A read with no fewer shapes, a complete read,
 * or one whose text differs from the report's in any language it gives,
 * replaces the report: amended text with fewer positions is the warning now,
 * and the old text and shapes are not shown in its place (invariants 4, 5).
 */
function seenWhole(
  previous: WarningReport | undefined,
  seen: WarningObservation,
  read: SourceRead
): WarningObservation {
  if (
    read.outcome !== "incomplete" ||
    previous === undefined ||
    previous.withdrawnAt !== undefined ||
    previous.observation.geometry.length <= seen.geometry.length ||
    amended(previous.observation, seen)
  ) {
    return seen;
  }
  const kept = previous.observation;
  const { unlocatedReason: _, ...rest } = seen;
  return {
    ...rest,
    text: kept.text,
    geometry: kept.geometry,
    ...(kept.unlocatedReason === undefined ? {} : { unlocatedReason: kept.unlocatedReason }),
    cancels: [...new Set([...kept.cancels, ...seen.cancels])]
  };
}

/** Whether `seen` gives a text in a language that differs from what the report holds. */
function amended(kept: WarningObservation, seen: WarningObservation): boolean {
  return Object.entries(seen.text).some(([lang, text]) => kept.text[lang] !== text);
}

function upsertReport(
  warnings: Warnings,
  seen: WarningObservation,
  read: SourceRead,
  source: SourceDescriptor
): void {
  const record = warnings.get(seen.key);
  const previous = record?.reports.get(source.id);
  const observation = seenWhole(previous, seen, read);
  const cancelsSince: Record<string, IsoTime> = {};
  for (const target of observation.cancels) {
    cancelsSince[target] = previous?.cancelsSince[target] ?? read.at;
  }
  const report: WarningReport = {
    sourceId: source.id,
    observation,
    firstSeen: previous?.firstSeen ?? read.at,
    lastSeen: read.at,
    cancelsSince,
    attribution: source.attribution,
    licence: source.licence,
    licenceUrl: source.licenceUrl
  };
  const reports = new Map(record?.reports);
  reports.set(source.id, report);
  warnings.set(observation.key, { ...record, key: observation.key, reports });
}

/** A warning cancels only warnings of its own authority, and never itself (plan §6.3). */
function cancels(by: WarningKey, target: WarningKey): boolean {
  return target !== by && keyAuthority(target) === keyAuthority(by);
}

function byKey(a: WarningObservation, b: WarningObservation): number {
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

/**
 * Cancels the warnings this observation names that the store holds and that
 * are not cancelled yet. A cancellation stays with the warning that first made
 * it: a later read of another warning that names the same one changes nothing.
 * The caller passes a read's observations in key order, so of several in one
 * read the lower key is named, as in `cancelArrivals`.
 */
function applyCancellations(warnings: Warnings, by: WarningObservation, read: SourceRead): void {
  for (const target of by.cancels) {
    const record = warnings.get(target);
    if (record !== undefined && record.cancelled === undefined && cancels(by.key, target)) {
      warnings.set(target, { ...record, cancelled: { by: by.key, at: read.at } });
    }
  }
}

/**
 * Cancels each warning in `arrived`, the keys this read added to the store,
 * that a held warning's report names as cancelled: as of the read in which
 * that report first named it, by the report that named it first, and of two
 * that named it in the same read by the lower key. A cancellation therefore
 * applies whichever of the two warnings is read first, for as long as the
 * cancelling warning is held, also to a warning that left the store and is
 * listed again. Nothing about it is stored apart from the reports.
 */
function cancelArrivals(warnings: Warnings, arrived: ReadonlySet<WarningKey>): void {
  if (arrived.size === 0) {
    return;
  }
  const earliest = new Map<WarningKey, Cancellation>();
  for (const [by, record] of warnings) {
    for (const report of record.reports.values()) {
      for (const target of report.observation.cancels) {
        const known = earliest.get(target);
        const candidate = { by, at: report.cancelsSince[target] ?? report.lastSeen };
        if (arrived.has(target) && cancels(by, target) && precedes(candidate, known)) {
          earliest.set(target, candidate);
        }
      }
    }
  }
  for (const [target, cancellation] of earliest) {
    const record = warnings.get(target);
    if (record !== undefined && record.cancelled === undefined) {
      warnings.set(target, { ...record, cancelled: cancellation });
    }
  }
}

/**
 * Whether `a` was made before `b`, by the times of the reads that made them:
 * the store has no order of reads apart from the plugin's clock (plan §6.3).
 * A clock set back between two reads can therefore change which of two
 * cancelling warnings is named for a warning that arrives, never whether the
 * warning is cancelled.
 */
function precedes(a: Cancellation, b: Cancellation | undefined): boolean {
  if (b === undefined) {
    return true;
  }
  const [aMs, bMs] = [parseIso(a.at) ?? Infinity, parseIso(b.at) ?? Infinity];
  return aMs < bMs || (aMs === bMs && a.by < b.by);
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
