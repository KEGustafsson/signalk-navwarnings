import type { IncompleteRead, SourceDescriptor, SourceRead } from "../foundation/model";
import { toIso } from "../foundation/time";

/** What a read may use. Everything that touches the network or the clock comes in here, so
 *  a test or the live-read script supplies its own. */
export interface ReadContext {
  readonly fetch: typeof fetch;
  /** Milliseconds since the epoch. */
  readonly now: () => number;
  /** Aborted when the plugin stops or the source is switched off. */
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
    return read;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return incomplete(id, ctx.now(), { kind: "parse", detail: `adapter error: ${detail}` });
  }
}
