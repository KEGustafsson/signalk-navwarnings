import fs from "fs";
import path from "path";
import { NOT_A_SUBSTITUTE } from "../../src/foundation/ids";
import { warningKey, type WarningKey } from "../../src/foundation/key";
import type {
  CompleteRead,
  IncompleteRead,
  SourceDescriptor,
  SourceRead,
  WarningObservation,
  WarningsAnswer
} from "../../src/foundation/model";
import { toIso } from "../../src/foundation/time";
import type { ReadContext } from "../../src/sources/adapter";
import { coverage } from "../../src/store/coverage";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState, type StoreState } from "../../src/store/state";

/** 2026-12-06T10:00:00Z, the day the Traficom fixtures were recorded. */
export const T0 = Date.UTC(2026, 11, 6, 10, 0, 0);

export function key(number: number, authority = "TEST NAV WARN"): WarningKey {
  const k = warningKey({ authority, number, year: 2026 });
  if (k === undefined) {
    throw new Error("bad test key");
  }
  return k;
}

export function source(id: string): SourceDescriptor {
  return {
    id,
    name: id.toUpperCase(),
    area: "test water",
    serviceArea: [0, 0, 40, 70],
    attribution: `${id} authority`,
    licence: "test licence",
    licenceUrl: "https://example.invalid/licence",
    defaultIntervalMs: 15 * 60_000
  };
}

export function observation(
  k: WarningKey,
  extra: Partial<WarningObservation> = {}
): WarningObservation {
  return {
    key: k,
    authority: "TEST NAV WARN",
    identifier: `TEST NAV WARN ${k}`,
    kind: "coastal",
    text: { en: `TEXT OF ${k}` },
    cancels: [],
    geometry: [{ provenance: "source", shape: { type: "Point", coordinates: [20, 60] } }],
    link: `https://example.invalid/${k}`,
    ...extra
  };
}

export function complete(
  sourceId: string,
  atMs: number,
  warnings: WarningObservation[]
): CompleteRead {
  return { outcome: "complete", sourceId, at: toIso(atMs), warnings };
}

/**
 * Two complete reads that list nothing: the first is held back, the second
 * withdraws every warning the source listed (plan §6.1).
 */
export function emptyLists(sourceId: string, atMs: number): CompleteRead[] {
  return [complete(sourceId, atMs, []), complete(sourceId, atMs, [])];
}

/** The state after the source's list is empty twice: its warnings are withdrawn at `atMs`. */
export function withdrawAll(
  state: StoreState,
  descriptor: SourceDescriptor,
  atMs: number
): StoreState {
  return emptyLists(descriptor.id, atMs).reduce((s, read) => applyRead(s, read, descriptor), state);
}

export function incompleteRead(
  sourceId: string,
  atMs: number,
  warnings: WarningObservation[] = [],
  detail = "HTTP 503 from test"
): IncompleteRead {
  return {
    outcome: "incomplete",
    sourceId,
    at: toIso(atMs),
    warnings,
    failure: { kind: "httpStatus", detail }
  };
}

export function context(fetchImpl: typeof fetch, nowMs = T0, signal?: AbortSignal): ReadContext {
  return { fetch: fetchImpl, now: () => nowMs, signal: signal ?? new AbortController().signal };
}

const FIXTURES = path.resolve(__dirname, "..", "..", "fixtures");

export function fixture(relative: string): string {
  return fs.readFileSync(path.join(FIXTURES, relative), "utf8");
}

/** The Traficom layer a WFS request URL asks for. */
export function layerOf(url: string): string {
  return /typeNames=avoin:(\w+)/.exec(url)?.[1] ?? "";
}

/** A fetch that answers each Traficom layer from the read recorded on 2026-12-06, unless
 *  `override` answers first. */
export function traficomFetch(
  override: (layer: string, url: string) => Response | Promise<Response> | undefined = () =>
    undefined
): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = String(input);
    const layer = layerOf(url);
    return (
      (await override(layer, url)) ?? new Response(fixture(`traficom/2026-12-06/${layer}.json`))
    );
  }) as typeof fetch;
}

/**
 * The answer the plugin gives at `nowMs` after these reads, each from a source
 * that is enabled and goes stale 45 minutes after its last complete read.
 */
export function answerAt(nowMs: number, reads: readonly SourceRead[]): WarningsAnswer {
  let state = emptyState();
  const ids: string[] = [];
  for (const read of reads) {
    state = applyRead(state, read, source(read.sourceId));
    if (!ids.includes(read.sourceId)) {
      ids.push(read.sourceId);
    }
  }
  const warnings = projectAll(state, nowMs);
  const settings = ids.map((id) => ({
    descriptor: source(id),
    enabled: true,
    staleAfterMs: 45 * 60_000
  }));
  return {
    warnings,
    coverage: coverage(state, settings, warnings, nowMs),
    notice: NOT_A_SUBSTITUTE
  };
}
