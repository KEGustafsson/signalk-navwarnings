import { isWellFormedShape, type WarningGeometry, type WarningShape } from "../foundation/geometry";
import { asWarningKey, keyAuthority, type WarningKey } from "../foundation/key";
import type {
  ReadFailure,
  WarningKind,
  WarningObservation,
  WarningReport
} from "../foundation/model";
import { parseIso, type IsoTime } from "../foundation/time";
import type { Cancellation, SourceHealth, StoreState, WarningRecord } from "./state";

/** Raised when the stored form changes in a way an older reader cannot use. */
export const STATE_VERSION = 1;

/** The stored form of an item of a state. */
export type RowOf<V> = (item: V, id: string, state: StoreState) => string;

export const healthRow: RowOf<SourceHealth> = (health, sourceId) =>
  JSON.stringify({ sourceId, ...health });

/**
 * A report that its source listed when it was last read whole has no `lastSeen`, so that a whole
 * read that finds everything as it was changes the row of the source alone.
 */
export const recordRow: RowOf<WarningRecord> = (record, _, { sources }) =>
  JSON.stringify({
    ...record,
    reports: [...record.reports.values()].map((r) =>
      r.withdrawnAt === undefined && r.lastSeen === sources.get(r.sourceId)?.lastCompleteRead
        ? { ...r, lastSeen: undefined }
        : r
    )
  });

class Invalid extends Error {}

function fail(what: string): never {
  throw new Invalid(what);
}

type Json = Record<string, unknown>;

function object(value: unknown, what: string): Json {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Json)
    : fail(`${what} is not an object`);
}

function array(value: unknown, what: string): unknown[] {
  return Array.isArray(value) ? value : fail(`${what} is not a list`);
}

function string(value: unknown, what: string): string {
  return typeof value === "string" ? value : fail(`${what} is not text`);
}

function time(value: unknown, what: string): IsoTime {
  return parseIso(value) === undefined ? fail(`${what} is not a time`) : (value as IsoTime);
}

function key(value: unknown, what: string): WarningKey {
  return asWarningKey(value) ?? fail(`${what} is not a warning key`);
}

function optional<T>(value: unknown, read: (v: unknown) => T): T | undefined {
  return value === undefined ? undefined : read(value);
}

/** Copies `fields` without the ones that are `undefined`. */
function compact<T extends object>(fields: T): T {
  return Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) as T;
}

const KINDS: readonly WarningKind[] = ["navarea", "subarea", "coastal", "local", "other"];

function geometry(value: unknown, what: string): WarningGeometry {
  const g = object(value, what);
  const shape = object(g.shape, `${what} shape`) as unknown as WarningShape;
  if (!["Point", "LineString", "Polygon"].includes(shape.type) || !safeWellFormed(shape)) {
    fail(`${what} shape is not a point, line or polygon`);
  }
  if (g.provenance === "source") {
    return { provenance: "source", shape };
  }
  if (g.provenance !== "parsed") {
    fail(`${what} has no provenance`);
  }
  const span = object(g.span, `${what} span`);
  if (!Number.isInteger(span.start) || !Number.isInteger(span.end)) {
    fail(`${what} span has no offsets`);
  }
  return {
    provenance: "parsed",
    shape,
    span: {
      lang: string(span.lang, `${what} span language`),
      start: span.start as number,
      end: span.end as number
    }
  };
}

function safeWellFormed(shape: WarningShape): boolean {
  try {
    return isWellFormedShape(shape);
  } catch {
    return false;
  }
}

function text(value: unknown, what: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [lang, words] of Object.entries(object(value, what))) {
    out[lang] = string(words, `${what}.${lang}`);
  }
  return Object.keys(out).length > 0 ? out : fail(`${what} is empty`);
}

/** A parsed shape's span must lie inside the text of its language (invariant 4). */
function spansLieInText(
  shapes: readonly WarningGeometry[],
  words: Readonly<Record<string, string>>
): boolean {
  return shapes.every((g) => {
    if (g.provenance !== "parsed") {
      return true;
    }
    const length = Object.hasOwn(words, g.span.lang) ? words[g.span.lang]?.length : undefined;
    return (
      length !== undefined && g.span.start >= 0 && g.span.start < g.span.end && g.span.end <= length
    );
  });
}

function observation(value: unknown, what: string): WarningObservation {
  const o = object(value, what);
  const kind = KINDS.find((k) => k === o.kind) ?? fail(`${what} kind is unknown`);
  const words = text(o.text, `${what} text`);
  const shapes = array(o.geometry, `${what} geometry`).map((g) => geometry(g, `${what} geometry`));
  if (!spansLieInText(shapes, words)) {
    fail(`${what} geometry has a span outside its text`);
  }
  return compact({
    key: key(o.key, `${what} key`),
    authority: string(o.authority, `${what} authority`),
    identifier: string(o.identifier, `${what} identifier`),
    kind,
    hazard: optional(o.hazard, (v) => string(v, `${what} hazard`)),
    hazardDetail: optional(o.hazardDetail, (v) => string(v, `${what} hazard detail`)),
    text: words,
    issued: optional(o.issued, (v) => time(v, `${what} issued`)),
    validFrom: optional(o.validFrom, (v) => time(v, `${what} validFrom`)),
    validUntil: optional(o.validUntil, (v) => time(v, `${what} validUntil`)),
    cancels: array(o.cancels, `${what} cancels`).map((k) => key(k, `${what} cancels`)),
    geometry: shapes,
    unlocatedReason: optional(o.unlocatedReason, (v) => string(v, `${what} unlocated reason`)),
    area: optional(o.area, (v) => string(v, `${what} area`)),
    locality: optional(o.locality, (v) => string(v, `${what} locality`)),
    link: string(o.link, `${what} link`)
  });
}

/**
 * When the report first named each warning it cancels: one time for each key in
 * `cancels` and for no other. The times are not compared with `firstSeen` and
 * `lastSeen`, which a clock set back between two reads puts out of order.
 */
function cancelsSince(
  value: unknown,
  cancels: readonly WarningKey[],
  what: string
): Record<string, IsoTime> {
  const stored = object(value, `${what} cancelsSince`);
  const since: Record<string, IsoTime> = {};
  for (const target of cancels) {
    since[target] = Object.hasOwn(stored, target)
      ? time(stored[target], `${what} cancelsSince ${target}`)
      : fail(`${what} cancelsSince lacks ${target}`);
  }
  if (Object.keys(stored).length !== Object.keys(since).length) {
    fail(`${what} cancelsSince names a warning the report does not cancel`);
  }
  return since;
}

function report(value: unknown, what: string, sources: StoreState["sources"]): WarningReport {
  const r = object(value, what);
  const seen = observation(r.observation, what);
  const sourceId = string(r.sourceId, `${what} source`);
  return compact({
    sourceId,
    observation: seen,
    firstSeen: time(r.firstSeen, `${what} firstSeen`),
    lastSeen: time(r.lastSeen ?? sources.get(sourceId)?.lastCompleteRead, `${what} lastSeen`),
    cancelsSince: cancelsSince(r.cancelsSince, seen.cancels, what),
    withdrawnAt: optional(r.withdrawnAt, (v) => time(v, `${what} withdrawnAt`)),
    attribution: string(r.attribution, `${what} attribution`),
    licence: string(r.licence, `${what} licence`),
    licenceUrl: string(r.licenceUrl, `${what} licence link`)
  });
}

/** A cancellation the reducer could have made: by another warning of the same authority. The
 *  cancelling warning need not be stored still; a cancellation outlives it. */
function cancellation(value: unknown, target: WarningKey): Cancellation {
  const c = object(value, `${target} cancelled`);
  const by = key(c.by, `${target} cancelled by`);
  if (by === target || keyAuthority(by) !== keyAuthority(target)) {
    fail(`${target} is stored as cancelled by ${by}, which cannot cancel it`);
  }
  return { by, at: time(c.at, `${target} cancelled at`) };
}

function record(value: unknown, sources: StoreState["sources"]): WarningRecord {
  const w = object(value, "warning");
  const k = key(w.key, "warning key");
  const reports = new Map<string, WarningReport>();
  for (const item of array(w.reports, `${k} reports`)) {
    const r = report(item, `${k} report`, sources);
    if (r.observation.key !== k) {
      fail(`${k} holds a report of ${r.observation.key}`);
    }
    if (reports.has(r.sourceId)) {
      fail(`${k} has two reports from ${r.sourceId}`);
    }
    reports.set(r.sourceId, r);
  }
  if (reports.size === 0) {
    fail(`${k} has no report`);
  }
  const cancelled = optional(w.cancelled, (v) => cancellation(v, k));
  return compact({ key: k, reports, cancelled });
}

/**
 * A saved empty list confirms nothing after a restart (plan §6.1): the save of a later read may have
 * failed, so the two empty lists may not be consecutive. It is loaded as a missing completeness
 * marker, so the next empty list is held again.
 */
function loadedKind(kind: string): string {
  return kind === "emptyUnconfirmed" ? "completenessMarker" : kind;
}

function health(value: unknown): [string, SourceHealth] {
  const h = object(value, "source");
  const sourceId = string(h.sourceId, "source id");
  const lastFailure = optional(h.lastFailure, (v) => {
    const f = object(v, `${sourceId} failure`);
    const failure = object(f.failure, `${sourceId} failure`);
    return {
      at: time(f.at, `${sourceId} failure time`),
      failure: {
        kind: loadedKind(string(failure.kind, `${sourceId} failure kind`)),
        detail: string(failure.detail, `${sourceId} failure detail`)
      } as ReadFailure
    };
  });
  const failures = h.consecutiveFailures;
  const lastAttempt = optional(h.lastAttempt, (v) => time(v, `${sourceId} lastAttempt`));
  const lastCompleteRead = optional(h.lastCompleteRead, (v) => time(v, `${sourceId} last read`));
  if (typeof failures !== "number" || !Number.isInteger(failures) || failures < 0) {
    fail(`${sourceId} failure count is not a count`);
  }
  // As `applyRead` leaves it: the last attempt is the last failure while failures are
  // counted, and the last complete read otherwise. A file that says less could show a
  // failing source as current.
  if (failures > 0 !== (lastFailure !== undefined)) {
    fail(`${sourceId} failure count and last failure disagree`);
  }
  if (lastAttempt !== (lastFailure === undefined ? lastCompleteRead : lastFailure.at)) {
    fail(`${sourceId} last attempt is neither its last failure nor its last complete read`);
  }
  return [
    sourceId,
    compact({ lastAttempt, lastCompleteRead, lastFailure, consecutiveFailures: failures })
  ];
}

export type Decoded =
  | { readonly ok: true; readonly state: StoreState }
  | { readonly ok: false; readonly problem: string };

/** Reads the stored form back: the rows of each table, or the file of version 0.1. Any field that
 *  the plugin does not write refuses all of it with the reason, so it is never half used. */
export function decodeState(value: unknown): Decoded {
  try {
    const file = object(value, "the file");
    if (file.version !== STATE_VERSION) {
      return { ok: false, problem: `stored version ${String(file.version)} is not supported` };
    }
    const sources = new Map<string, SourceHealth>();
    for (const item of array(file.sources, "sources")) {
      const [sourceId, h] = health(item);
      if (sources.has(sourceId)) {
        fail(`source ${sourceId} is stored twice`);
      }
      sources.set(sourceId, h);
    }
    const warnings = new Map<WarningKey, WarningRecord>();
    for (const item of array(file.warnings, "warnings")) {
      const r = record(item, sources);
      // A second record would replace the first without a trace.
      if (warnings.has(r.key)) {
        fail(`${r.key} is stored twice`);
      }
      warnings.set(r.key, r);
    }
    return { ok: true, state: { warnings, sources } };
  } catch (error) {
    if (error instanceof Invalid) {
      return { ok: false, problem: error.message };
    }
    throw error;
  }
}
