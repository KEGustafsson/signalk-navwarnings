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
 * which takes a `CompleteRead`, marks anything as gone (invariant 1). An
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
  const refused = isRefusedCopy(state, given);
  const read = confirmedEmpty(state, refused ? asRefused(state, given) : given);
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
  sources.set(source.id, nextHealth(state.sources.get(source.id), read, refused));
  return { warnings, sources };
}

/**
 * How long older copies are refused, from the first of a run of them. A cache or mirror serves an
 * earlier copy for hours; a source that serves only older copies for a day has set its time back,
 * as after a misdated page, and its pages are lists again.
 */
export const OLDER_COPY_HOLD_MS = 24 * HOUR_MS;

/**
 * Whether `read` is a complete read of a page older than one already read, refused (plan §6.1):
 * a cache or a mirror serving an earlier copy would otherwise withdraw the warnings added since.
 * A run of older copies is refused for `OLDER_COPY_HOLD_MS` from its first, however many reads
 * fail or how long the plugin is stopped in between.
 */
function isRefusedCopy(state: StoreState, read: SourceRead): boolean {
  const health = state.sources.get(read.sourceId);
  const asOfMs = parseIso(read.asOf);
  const lastMs = parseIso(health?.lastAsOf);
  if (read.outcome !== "complete" || asOfMs === undefined || lastMs === undefined) {
    return false;
  }
  const sinceMs = parseIso(health?.olderSince);
  const atMs = parseIso(read.at);
  const held = sinceMs === undefined || atMs === undefined || atMs - sinceMs < OLDER_COPY_HOLD_MS;
  return asOfMs < lastMs && held;
}

/**
 * A refused older copy, as an incomplete read: it adds, updates and lists again as any read that
 * is not a whole list does, and withdraws nothing. Of a report the source lists, it keeps the
 * later end time and the cancellations of the newer copy: an older copy's would end a warning
 * the newer one keeps in force.
 */
function asRefused(state: StoreState, read: SourceRead): SourceRead {
  const health = state.sources.get(read.sourceId);
  const since = health?.olderSince ?? read.at;
  return {
    ...read,
    outcome: "incomplete",
    warnings: read.warnings.map((w) => keptNewer(state, read.sourceId, w)),
    failure: {
      kind: "completenessMarker",
      detail:
        `the page is as of ${read.asOf ?? ""}, older than the copy as of ${health?.lastAsOf ?? ""} ` +
        `read before; older copies have been read since ${since} and are taken as lists ` +
        `${OLDER_COPY_HOLD_MS / HOUR_MS} h after that`
    }
  };
}

/** `seen` from an older copy, with the end time and cancellations of the report it would replace. */
function keptNewer(
  state: StoreState,
  sourceId: string,
  seen: WarningObservation
): WarningObservation {
  const held = state.warnings.get(seen.key)?.reports.get(sourceId);
  if (held === undefined || held.withdrawnAt !== undefined) {
    return seen;
  }
  const { validUntil: _older, ...rest } = seen;
  const validUntil = laterEnd(seen.validUntil, held.observation.validUntil);
  return {
    ...rest,
    ...(validUntil === undefined ? {} : { validUntil }),
    cancels: held.observation.cancels
  };
}

/** The later of two end times; none, which leaves a warning open, is the latest. */
function laterEnd(a: IsoTime | undefined, b: IsoTime | undefined): IsoTime | undefined {
  const aMs = parseIso(a);
  const bMs = parseIso(b);
  if (aMs === undefined || bMs === undefined) {
    return undefined;
  }
  return aMs >= bMs ? a : b;
}

/**
 * A complete read that lists no warning, of a source whose last read listed some, is taken as
 * incomplete until the next read is empty too (plan §6.1). A service that answers with an empty
 * list while it rebuilds its index, or a status value renamed so that a query matches nothing,
 * would otherwise withdraw every warning the source gave while the source shows as current
 * (invariants 1 and 2). A source that lists nothing yet takes an empty read at once.
 */
function confirmedEmpty(state: StoreState, read: SourceRead): SourceRead {
  if (read.outcome !== "complete" || read.warnings.length > 0) {
    return read;
  }
  const health = state.sources.get(read.sourceId);
  const failure = health?.lastFailure;
  if (failure?.at === health?.lastAttempt && failure?.failure.kind === "emptyUnconfirmed") {
    return read;
  }
  const listed = listedBy(state, read.sourceId);
  if (listed === 0) {
    return read;
  }
  return {
    outcome: "incomplete",
    sourceId: read.sourceId,
    at: read.at,
    warnings: [],
    failure: {
      kind: "emptyUnconfirmed",
      detail: `the source lists no warning where it listed ${listed}; the empty list is taken as complete when the next read is empty too`
    }
  };
}

/**
 * The warnings the source's reports list and no complete read has withdrawn, expired and
 * cancelled ones too: the source still lists them, so an empty list says they are gone and is
 * as much in doubt as for one in force.
 */
function listedBy(state: StoreState, sourceId: string): number {
  let n = 0;
  for (const record of state.warnings.values()) {
    const report = record.reports.get(sourceId);
    if (report !== undefined && report.withdrawnAt === undefined) {
      n += 1;
    }
  }
  return n;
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

function nextHealth(
  previous: SourceHealth | undefined,
  read: SourceRead,
  refused: boolean
): SourceHealth {
  if (read.outcome === "complete") {
    // Any list taken ends a run of older copies, also an older one taken after the hold.
    const lastAsOf = pageTime(read) ?? previous?.lastAsOf;
    return {
      lastAttempt: read.at,
      lastCompleteRead: read.at,
      ...(lastAsOf === undefined ? {} : { lastAsOf }),
      consecutiveFailures: 0
    };
  }
  return failedHealth(previous, read, refused);
}

/** The health after a read that is not a list: the times to compare page times with are kept. */
function failedHealth(
  previous: SourceHealth | undefined,
  read: SourceRead & { outcome: "incomplete" },
  refused: boolean
): SourceHealth {
  const olderSince = refused ? (previous?.olderSince ?? read.at) : previous?.olderSince;
  return {
    lastAttempt: read.at,
    ...(previous?.lastCompleteRead === undefined
      ? {}
      : { lastCompleteRead: previous.lastCompleteRead }),
    ...(previous?.lastAsOf === undefined ? {} : { lastAsOf: previous.lastAsOf }),
    ...(olderSince === undefined ? {} : { olderSince }),
    lastFailure: { at: read.at, failure: read.failure },
    consecutiveFailures: (previous?.consecutiveFailures ?? 0) + 1
  };
}

/**
 * The page time of a read to compare the next with, unless it is after the time of the read,
 * which a wrong clock at the source gives: it would hold every later copy as older.
 */
function pageTime(read: SourceRead): IsoTime | undefined {
  const asOfMs = parseIso(read.asOf);
  const atMs = parseIso(read.at);
  return asOfMs !== undefined && atMs !== undefined && asOfMs <= atMs ? read.asOf : undefined;
}

/**
 * Every report credited as its source's descriptor now credits it (invariant 6).
 * The store on disk keeps the attribution and licence of the version that wrote
 * it, so a report the source no longer lists, which no read updates, would
 * otherwise keep the old ones. A disabled source is credited too, as its descriptor
 * is known; only a report of a source this version does not know keeps its own. Returns the same object when nothing changes.
 */
export function creditedAsNow(
  state: StoreState,
  descriptors: readonly SourceDescriptor[]
): StoreState {
  const byId = new Map(descriptors.map((d) => [d.id, d]));
  let warnings: Warnings | undefined;
  for (const [key, record] of state.warnings) {
    let reports: Map<string, WarningReport> | undefined;
    for (const [sourceId, report] of record.reports) {
      const d = byId.get(sourceId);
      if (d === undefined || sameCredit(report, d)) {
        continue;
      }
      reports ??= new Map(record.reports);
      reports.set(sourceId, {
        ...report,
        attribution: d.attribution,
        licence: d.licence,
        licenceUrl: d.licenceUrl
      });
    }
    if (reports !== undefined) {
      warnings ??= new Map(state.warnings);
      warnings.set(key, { ...record, reports });
    }
  }
  return warnings === undefined ? state : { warnings, sources: state.sources };
}

function sameCredit(report: WarningReport, d: SourceDescriptor): boolean {
  return (
    report.attribution === d.attribution &&
    report.licence === d.licence &&
    report.licenceUrl === d.licenceUrl
  );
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
