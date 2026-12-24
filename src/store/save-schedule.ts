import type { WarningReport } from "../foundation/model";
import { MINUTE_MS } from "../foundation/time";
import type { SourceHealth, StoreState, WarningRecord } from "./state";

/** How long a change that only says when a warning or a source was last read may wait. */
export const SAVE_READ_TIMES_MS = 30 * MINUTE_MS;

/**
 * When the store is written to disk (plan §6.4). Every read changes the store, if only the times
 * at which its warnings were last seen, and the file holds every warning: 6.9 MB with all sources
 * on 2026-12-22, some 66 reads an hour, 11 GB a day to an SD card. So a change of what is known
 * is written at once, and one of read times only within `SAVE_READ_TIMES_MS`, or at stop.
 */
export class SaveSchedule {
  /** The state last given to `write`. */
  private written: StoreState;
  private latest: StoreState;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The last write failed, so the file may lack a change: the next state is written at once. */
  private failed = false;

  constructor(
    loaded: StoreState,
    private readonly write: (state: StoreState) => void
  ) {
    this.written = loaded;
    this.latest = loaded;
  }

  changed(state: StoreState): void {
    this.latest = state;
    if (this.failed || !sameButReadTimes(this.written, state)) {
      this.flush();
    } else if (this.timer === undefined && state !== this.written) {
      this.timer = setTimeout(() => this.flush(), SAVE_READ_TIMES_MS);
    }
  }

  /** Told after each write whether it was stored. After one that was not, a state that waits is
   *  written at once: the file may lack more than its read times. */
  result(stored: boolean): void {
    this.failed = !stored;
    if (this.failed && this.timer !== undefined) {
      this.flush();
    }
  }

  /** Writes what is not written yet, now: at stop, no timer is left. */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.latest !== this.written || this.failed) {
      this.written = this.latest;
      this.write(this.latest);
    }
  }
}

function sameButReadTimes(a: StoreState, b: StoreState): boolean {
  return (
    a === b ||
    (sameMap(a.warnings, b.warnings, sameRecord) && sameMap(a.sources, b.sources, sameHealth))
  );
}

function sameMap<K, V>(
  a: ReadonlyMap<K, V>,
  b: ReadonlyMap<K, V>,
  same: (x: V, y: V) => boolean
): boolean {
  if (a.size !== b.size) {
    return false;
  }
  for (const [key, y] of b) {
    const x = a.get(key);
    if (x === undefined || (x !== y && !same(x, y))) {
      return false;
    }
  }
  return true;
}

function sameRecord(a: WarningRecord, b: WarningRecord): boolean {
  return sameJson(a.cancelled, b.cancelled) && sameMap(a.reports, b.reports, sameReport);
}

function sameReport(a: WarningReport, b: WarningReport): boolean {
  return sameJson({ ...a, lastSeen: "" }, { ...b, lastSeen: "" });
}

/** Whether the source goes on as it did: reading whole, or failing in the same way. */
function sameHealth(a: SourceHealth, b: SourceHealth): boolean {
  return (
    (a.lastCompleteRead === undefined) === (b.lastCompleteRead === undefined) &&
    a.lastFailure?.failure.kind === b.lastFailure?.failure.kind &&
    a.lastFailure?.failure.detail === b.lastFailure?.failure.detail
  );
}

/** Reports are plain JSON made in one place each, so the same content is the same text. */
function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
