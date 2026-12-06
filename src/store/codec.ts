import { isWellFormedShape, type WarningGeometry, type WarningShape } from "../foundation/geometry";
import { asWarningKey, type WarningKey } from "../foundation/key";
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

/** The stored form: plain JSON, maps written as arrays. */
export function encodeState(state: StoreState, savedAt: IsoTime): unknown {
  return {
    version: STATE_VERSION,
    savedAt,
    warnings: [...state.warnings.values()].map((record) => ({
      key: record.key,
      ...(record.cancelled === undefined ? {} : { cancelled: record.cancelled }),
      reports: [...record.reports.values()]
    })),
    sources: [...state.sources].map(([sourceId, health]) => ({ sourceId, ...health })),
    pendingCancellations: [...state.pendingCancellations].flatMap(([target, waiting]) =>
      waiting.map((c) => ({ target, ...c }))
    )
  };
}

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

function report(value: unknown, what: string): WarningReport {
  const r = object(value, what);
  return compact({
    sourceId: string(r.sourceId, `${what} source`),
    observation: observation(r.observation, what),
    firstSeen: time(r.firstSeen, `${what} firstSeen`),
    lastSeen: time(r.lastSeen, `${what} lastSeen`),
    withdrawnAt: optional(r.withdrawnAt, (v) => time(v, `${what} withdrawnAt`)),
    attribution: string(r.attribution, `${what} attribution`),
    licence: string(r.licence, `${what} licence`),
    licenceUrl: string(r.licenceUrl, `${what} licence link`)
  });
}

function cancellation(value: unknown, what: string): Cancellation {
  const c = object(value, what);
  return { by: key(c.by, `${what} by`), at: time(c.at, `${what} at`) };
}

function record(value: unknown): WarningRecord {
  const w = object(value, "warning");
  const k = key(w.key, "warning key");
  const reports = new Map<string, WarningReport>();
  for (const item of array(w.reports, `${k} reports`)) {
    const r = report(item, `${k} report`);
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
  const cancelled = optional(w.cancelled, (v) => cancellation(v, `${k} cancelled`));
  return compact({ key: k, reports, cancelled });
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
        kind: string(failure.kind, `${sourceId} failure kind`),
        detail: string(failure.detail, `${sourceId} failure detail`)
      } as ReadFailure
    };
  });
  const failures = h.consecutiveFailures;
  return [
    sourceId,
    compact({
      lastAttempt: optional(h.lastAttempt, (v) => time(v, `${sourceId} lastAttempt`)),
      lastCompleteRead: optional(h.lastCompleteRead, (v) => time(v, `${sourceId} last read`)),
      lastFailure,
      consecutiveFailures:
        typeof failures === "number" && Number.isInteger(failures) && failures >= 0
          ? failures
          : fail(`${sourceId} failure count is not a count`)
    })
  ];
}

/**
 * The waiting cancellations, in the order stored. One cancelling warning has one
 * cancellation of a target. None waits for a warning the store holds, since `applyRead`
 * applies it when that warning arrives, and none outlives its cancelling warning, since
 * `prune` drops it with that warning.
 */
function pending(
  value: unknown,
  warnings: ReadonlyMap<WarningKey, WarningRecord>
): Map<WarningKey, readonly Cancellation[]> {
  const byTarget = new Map<WarningKey, Cancellation[]>();
  for (const item of array(value, "pending cancellations")) {
    const target = key(object(item, "pending cancellation").target, "pending cancellation target");
    if (warnings.has(target)) {
      fail(`a cancellation waits for ${target}, which is stored`);
    }
    const c = cancellation(item, `cancellation of ${target}`);
    if (!warnings.has(c.by)) {
      fail(`the cancellation of ${target} is by ${c.by}, which is not stored`);
    }
    const waiting = byTarget.get(target) ?? [];
    if (waiting.some((w) => w.by === c.by)) {
      fail(`the cancellation of ${target} by ${c.by} is stored twice`);
    }
    waiting.push(c);
    byTarget.set(target, waiting);
  }
  return byTarget;
}

export type Decoded =
  | { readonly ok: true; readonly state: StoreState }
  | { readonly ok: false; readonly problem: string };

/** Reads the stored form back. Any field that is not what `encodeState` writes refuses the
 *  whole file with the reason, so a damaged file is reported and never half used. */
export function decodeState(value: unknown): Decoded {
  try {
    const file = object(value, "the file");
    if (file.version !== STATE_VERSION) {
      return { ok: false, problem: `stored version ${String(file.version)} is not supported` };
    }
    const warnings = new Map<WarningKey, WarningRecord>();
    for (const item of array(file.warnings, "warnings")) {
      const r = record(item);
      // A second record would replace the first without a trace.
      if (warnings.has(r.key)) {
        fail(`${r.key} is stored twice`);
      }
      warnings.set(r.key, r);
    }
    const sources = new Map<string, SourceHealth>();
    for (const item of array(file.sources, "sources")) {
      const [sourceId, h] = health(item);
      if (sources.has(sourceId)) {
        fail(`source ${sourceId} is stored twice`);
      }
      sources.set(sourceId, h);
    }
    const pendingCancellations = pending(file.pendingCancellations, warnings);
    return { ok: true, state: { warnings, sources, pendingCancellations } };
  } catch (error) {
    if (error instanceof Invalid) {
      return { ok: false, problem: error.message };
    }
    throw error;
  }
}
