import type { IncompleteRead, SourceDescriptor, SourceRead } from "../foundation/model";
import { toIso } from "../foundation/time";
import { withinLimits } from "./limits";

/** What a read may use. Everything that touches the network or the clock comes in here, so
 *  a test or the live-read script supplies its own. */
export interface ReadContext {
  readonly fetch: typeof fetch;
  /** Milliseconds since the epoch. */
  readonly now: () => number;
  /** Aborted when the plugin stops. */
  readonly signal: AbortSignal;
}

/**
 * One warning service (plan §3). `read` reports what the source lists and
 * whether that list is complete. It removes nothing and keeps no warnings.
 */
export interface SourceAdapter {
  readonly descriptor: SourceDescriptor;
  read(ctx: ReadContext): Promise<SourceRead>;
}

export function incomplete(
  sourceId: string,
  nowMs: number,
  failure: IncompleteRead["failure"],
  warnings: IncompleteRead["warnings"] = []
): IncompleteRead {
  return { outcome: "incomplete", sourceId, at: toIso(nowMs), warnings, failure };
}

/**
 * Runs an adapter. An adapter that throws, or answers for another source, gives
 * an incomplete read: a fault in an adapter withdraws nothing (invariant 1).
 */
export async function safeRead(adapter: SourceAdapter, ctx: ReadContext): Promise<SourceRead> {
  const id = adapter.descriptor.id;
  try {
    const read = await adapter.read(ctx);
    if (read.sourceId !== id) {
      return incomplete(id, ctx.now(), {
        kind: "parse",
        detail: `the ${id} adapter answered as ${read.sourceId}`
      });
    }
    return withinLimits(read);
  } catch (error) {
    const detail = error instanceof Error ? error.message : shown(error);
    return incomplete(id, ctx.now(), { kind: "parse", detail: `adapter error: ${detail}` });
  }
}

/** `text` with each lone surrogate replaced by U+FFFD, so it can be encoded into a link. */
export function wellFormed(text: string): string {
  return text.replace(
    /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,
    "�"
  );
}

/**
 * A value from a source as text for a message or a link: a string or a number
 * as written, anything else by its type. `String()` of an object runs the
 * object's own `toString`, which can throw.
 */
export function shown(value: unknown): string {
  return typeof value === "string" || typeof value === "number"
    ? wellFormed(String(value))
    : `(${value === null ? "null" : typeof value})`;
}

/**
 * `map()`, or the reason it threw. One item an adapter cannot map is one
 * unmapped item: the other warnings of the read stand (invariant 1).
 */
export function mapOne<T>(map: () => T): T | string {
  try {
    return map();
  } catch (error) {
    return `an item could not be read: ${error instanceof Error ? error.message : shown(error)}`;
  }
}
