import type { WarningKey } from "../foundation/key";
import type { ReadFailure, WarningReport } from "../foundation/model";
import type { IsoTime } from "../foundation/time";

/** What the store knows about one source's reads (invariant 2). */
export interface SourceHealth {
  readonly lastAttempt?: IsoTime;
  readonly lastCompleteRead?: IsoTime;
  /** The `asOf` of the last complete read that gave one not after the time it was read. */
  readonly lastAsOf?: IsoTime;
  /** When the first of the older copies refused since the last list taken was read. */
  readonly olderSince?: IsoTime;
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

/**
 * The warning that cancels another, and when the store learned of it: the read
 * in which the cancelling warning's report first named the cancelled one,
 * whichever of the two warnings arrived first.
 */
export interface Cancellation {
  readonly by: WarningKey;
  readonly at: IsoTime;
}

export interface StoreState {
  readonly warnings: ReadonlyMap<WarningKey, WarningRecord>;
  /** By source id. */
  readonly sources: ReadonlyMap<string, SourceHealth>;
}

export function emptyState(): StoreState {
  return { warnings: new Map(), sources: new Map() };
}
