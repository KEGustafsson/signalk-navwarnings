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

/** The records the store keeps (plan §10). Past it, `prune` drops ended warnings, oldest first. */
export const STORE_BUDGET = 5000;

/** The warnings one source may have listed in the store before an incomplete read adds no new ones. */
export const SOURCE_BUDGET = 4000;

type Warnings = Map<WarningKey, WarningRecord>;

/**
 * The state after a read. Pure: the same state and read give the same result,
 * and no clock is read. Every read adds what it saw; only `withdrawAbsent`,
 * which takes a `CompleteRead`, marks anything as gone (invariant 1). An
 * incomplete read takes no shape away either (`seenWhole`).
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
  const arrived = new Set<WarningKey>();
  const stored = storable(state, read);
  for (const observation of stored.warnings) {
    if (!warnings.has(observation.key)) {
      arrived.add(observation.key);
    }
    upsertReport(warnings, observation, read, source);
  }
  cancelArrivals(warnings, arrived);
  for (const observation of [...stored.warnings].sort(byKey)) {
    applyCancellations(warnings, observation, read);
  }
  if (stored.outcome === "complete") {
    withdrawAbsent(warnings, stored);
  }
  const sources = new Map(state.sources);
  sources.set(source.id, nextHealth(state.sources.get(source.id), stored));
  return { warnings, sources };
}

/**
 * The read as the store takes it. A complete read withdraws what it does not
 * list, so the source's warnings stay within what it lists. An incomplete read
 * withdraws nothing, so a source that never reads whole could add warnings
 * without end: once it has `SOURCE_BUDGET` listed, such a read adds no new
 * warnings and says so in its failure. Warnings the store holds are updated.
 */
function storable(state: StoreState, read: SourceRead): SourceRead {
  if (read.outcome === "complete") {
    return read;
  }
  let listed = 0;
  for (const record of state.warnings.values()) {
    const report = record.reports.get(read.sourceId);
    listed += report !== undefined && report.withdrawnAt === undefined ? 1 : 0;
  }
  let room = SOURCE_BUDGET - listed;
  const warnings: WarningObservation[] = [];
  let left = 0;
  for (const observation of read.warnings) {
    if (state.warnings.get(observation.key)?.reports.has(read.sourceId) === true) {
      warnings.push(observation);
    } else if (room > 0) {
      warnings.push(observation);
      room -= 1;
    } else {
      left += 1;
    }
  }
  if (left === 0) {
    return read;
  }
  const detail = `${read.failure.detail}; ${left} new warnings not stored, the source has ${SOURCE_BUDGET} listed`;
  return { ...read, warnings, failure: { ...read.failure, detail } };
}

/**
 * What the report holds after this read (plan §6.1). An incomplete read can
 * show a warning in part: a Traficom read in which one layer failed has only
 * the shapes of the layers that answered. So from an incomplete read, a report
 * the source still lists keeps its text and shapes, which go together, while a
 * read gives fewer shapes; the rest is as this read gives it, and the
 * cancellations are those of both, so one the part names is kept and applies
 * also to a warning read later. A read with no fewer shapes, or a complete
 * read, replaces the report.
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
    previous.observation.geometry.length <= seen.geometry.length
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
 * Drops warnings that no source still lists and that ended at least
 * `RETENTION_MS` ago, or earlier ones while the store is over `STORE_BUDGET`
 * (see `endedAt`). Returns the same object when nothing is dropped.
 */
export function prune(state: StoreState, nowMs: number): StoreState {
  const ended: [key: WarningKey, endedMs: number][] = [];
  for (const [key, record] of state.warnings) {
    const endedMs = endedAt(record, nowMs);
    if (endedMs !== undefined) {
      ended.push([key, endedMs]);
    }
  }
  ended.sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  let over = state.warnings.size - STORE_BUDGET;
  let warnings: Warnings | undefined;
  for (const [key, endedMs] of ended) {
    if (nowMs - endedMs < RETENTION_MS && over <= 0) {
      break;
    }
    warnings ??= new Map(state.warnings);
    warnings.delete(key);
    over -= 1;
  }
  return warnings === undefined ? state : { warnings, sources: state.sources };
}

/**
 * When the warning ended, if it has and no source still lists it. Such a
 * warning is dropped `RETENTION_MS` after it ended, or before that, oldest
 * first, while the store holds more than `STORE_BUDGET` warnings. A warning in
 * force or still listed is never dropped (invariant 1).
 */
function endedAt(record: WarningRecord, nowMs: number): number | undefined {
  const state = deriveState(record, nowMs);
  if (state.status === "inForce") {
    return undefined;
  }
  for (const report of record.reports.values()) {
    if (report.withdrawnAt === undefined) {
      return undefined;
    }
  }
  return parseIso(state.at);
}
