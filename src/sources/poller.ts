import type { SourceRead } from "../foundation/model";
import { HOUR_MS } from "../foundation/time";
import { safeRead, type SourceAdapter } from "./adapter";

/** Plan §10: after a failed read the interval doubles, up to 2 h. */
export const MAX_BACKOFF_MS = 2 * HOUR_MS;
/** Plan §10: random jitter of up to 10 %. */
export const JITTER = 0.1;

export interface PollerOptions {
  readonly adapter: SourceAdapter;
  readonly intervalMs: number;
  /** Called with every read, complete or not. Not called after `stop`. */
  readonly onRead: (read: SourceRead) => void;
  /** Called with what `onRead` threw; polling goes on. */
  readonly onError?: (error: unknown) => void;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  /** `[0, 1)`, for the jitter. */
  readonly random?: () => number;
}

export interface Poller {
  /** Cancels the timer and the read under way. */
  stop(): void;
}

/** The wait before the next read: the interval, doubled per failed read in a row up to
 *  `MAX_BACKOFF_MS` (or the interval, if that is longer), plus jitter. */
export function nextDelay(intervalMs: number, failures: number, random: number): number {
  const ceiling = Math.max(intervalMs, MAX_BACKOFF_MS);
  const base = Math.min(intervalMs * 2 ** Math.min(failures, 30), ceiling);
  return Math.round(base * (1 + JITTER * random));
}

/** Reads the source now and then on its interval until stopped. */
export function startPolling(options: PollerOptions): Poller {
  const { adapter, intervalMs, onRead } = options;
  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const stopper = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;

  const cycle = async (): Promise<void> => {
    timer = undefined;
    const read = await safeRead(adapter, {
      fetch: options.fetch ?? fetch,
      now,
      signal: stopper.signal
    });
    if (stopper.signal.aborted) {
      return;
    }
    failures = read.outcome === "complete" ? 0 : failures + 1;
    try {
      onRead(read);
    } catch (error) {
      options.onError?.(error);
    }
    // `onRead` may have stopped the poller.
    if (stopper.signal.aborted) {
      return;
    }
    timer = setTimeout(() => void cycle(), nextDelay(intervalMs, failures, random()));
  };
  void cycle();

  return {
    stop: () => {
      stopper.abort();
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    }
  };
}
