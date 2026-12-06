import type { WarningKey } from "../foundation/key";
import type { ReadFailure, WarningReport } from "../foundation/model";
import type { IsoTime } from "../foundation/time";

/** What the store knows about one source's reads (invariant 2). */
export interface SourceHealth {
  readonly lastAttempt?: IsoTime;
  readonly lastCompleteRead?: IsoTime;
  readonly lastFailure?: { readonly at: IsoTime; readonly failure: ReadFailure };
  readonly consecutiveFailures: number;
}

/**
 * Everything known about one warning: each source's own report, kept apart.
 * The merged warning and its state are computed from this (`project.ts`), so
 * a change to the merge rules needs no migration and loses no source's text.
 */
export interface WarningRecord {
  readonly key: WarningKey;
  /** By source id. */
  readonly reports: ReadonlyMap<string, WarningReport>;
  readonly cancelled?: Cancellation;
}

/** The warning that cancels another, and when the store learned of it. */
export interface Cancellation {
  readonly by: WarningKey;
  readonly at: IsoTime;
}

export interface StoreState {
  readonly warnings: ReadonlyMap<WarningKey, WarningRecord>;
  /** By source id. */
  readonly sources: ReadonlyMap<string, SourceHealth>;
  /**
   * Cancellations of warnings the store does not hold yet, by the key of the
   * warning cancelled: one per cancelling warning, in the order they were read.
   * The earliest applies when that warning arrives, so the order in which a
   * warning and its cancellation are read does not matter (plan §6.3).
   */
  readonly pendingCancellations: ReadonlyMap<WarningKey, readonly Cancellation[]>;
}

export function emptyState(): StoreState {
  return { warnings: new Map(), sources: new Map(), pendingCancellations: new Map() };
}
