import type { BBox, WarningGeometry } from "./geometry";
import type { WarningKey } from "./key";
import type { SeaRegion, SeaRegionLabel } from "./regions";
import type { IsoTime } from "./time";

/** S-124 `warningType` (plan §4). */
export type WarningKind = "navarea" | "subarea" | "coastal" | "local" | "other";

/**
 * One warning as one source states it. Text, authority and identifier are the
 * source's own words (invariant 5); nothing here is derived from another field
 * except `key` and parsed geometry, which says so.
 */
export interface WarningObservation {
  readonly key: WarningKey;
  /** The issuing service as the source names it. */
  readonly authority: string;
  /** The warning's identifier as the source writes it. */
  readonly identifier: string;
  readonly kind: WarningKind;
  /** S-124 hazard category and detail, when the source states them. */
  readonly hazard?: string;
  readonly hazardDetail?: string;
  /** Verbatim text by language (`en`, `fi`, `sv`, ...). At least one entry. */
  readonly text: Readonly<Record<string, string>>;
  readonly issued?: IsoTime;
  readonly validFrom?: IsoTime;
  readonly validUntil?: IsoTime;
  /** Keys of the warnings this one cancels. */
  readonly cancels: readonly WarningKey[];
  /** Empty for an unlocated warning (invariant 4). */
  readonly geometry: readonly WarningGeometry[];
  /** Why `geometry` is empty or lacks a shape the source gave. */
  readonly unlocatedReason?: string;
  /** The area the source files the warning under. */
  readonly area?: string;
  readonly locality?: string;
  /** Where this warning can be read at the source. */
  readonly link: string;
}

export type ReadFailureKind =
  | "timeout"
  | "network"
  | "httpStatus"
  | "tooLarge"
  | "parse"
  | "completenessMarker"
  | "unmappedItems"
  /** A list with no warning, which the next read must confirm (plan §6.1). */
  | "emptyUnconfirmed"
  | "stopped";

export interface ReadFailure {
  readonly kind: ReadFailureKind;
  /** For the status line and the coverage, e.g. `HTTP 503 from navigational_warnings_a`. */
  readonly detail: string;
}

/**
 * What an adapter returns (plan §3, §6.1). Only a `complete` read says that a
 * warning it does not list is no longer in force at that source. An
 * `incomplete` read adds the warnings it did get and withdraws nothing
 * (invariant 1).
 */
export type SourceRead = CompleteRead | IncompleteRead;

interface ReadBase {
  readonly sourceId: string;
  /** When the read was made. */
  readonly at: IsoTime;
  /** The time the source's own page says its list is as of, where it says one. */
  readonly asOf?: IsoTime;
  readonly warnings: readonly WarningObservation[];
}

export interface CompleteRead extends ReadBase {
  readonly outcome: "complete";
}

export interface IncompleteRead extends ReadBase {
  readonly outcome: "incomplete";
  readonly failure: ReadFailure;
}

/** What a source is, where it reports for, and how its data must be credited (plan §2.5). */
export interface SourceDescriptor {
  readonly id: string;
  readonly name: string;
  /** The service area in words. */
  readonly area: string;
  /** A box around the service area. Source geometry outside it is not used. */
  readonly serviceArea: BBox;
  /** The sea region the settings form shows the source under. */
  readonly region: SeaRegion;
  readonly attribution: string;
  readonly licence: string;
  readonly licenceUrl: string;
  /** Poll interval, milliseconds (plan §10). */
  readonly defaultIntervalMs: number;
}

/** One source's account of a warning inside the merged warning. */
export interface WarningReport {
  readonly sourceId: string;
  readonly observation: WarningObservation;
  readonly firstSeen: IsoTime;
  readonly lastSeen: IsoTime;
  /** By warning key: the read in which this report first named each warning in
   *  `observation.cancels`, kept while the report goes on naming it. */
  readonly cancelsSince: Readonly<Record<string, IsoTime>>;
  /** When a complete read of this source first lacked the warning. */
  readonly withdrawnAt?: IsoTime;
  readonly attribution: string;
  readonly licence: string;
  readonly licenceUrl: string;
}

export type WarningState =
  | { readonly status: "inForce" }
  | {
      readonly status: "cancelled";
      /** `cancellation`: another warning of the same authority cancelled it.
       *  `withdrawn`: every source that reported it has stopped listing it. */
      readonly reason: "cancellation" | "withdrawn";
      readonly at: IsoTime;
      readonly by?: WarningKey;
    }
  | { readonly status: "expired"; readonly at: IsoTime };

/**
 * A shape in a merged warning, with the report it comes from. The span of a
 * parsed shape indexes that report's text, `reports[i].observation.text`, which
 * can differ from the merged `text` of the same language.
 */
export type ReportedGeometry = WarningGeometry & { readonly sourceId: string };

/** A warning merged across the sources that report it (plan §4). */
export interface NavWarning {
  readonly key: WarningKey;
  readonly authority: string;
  readonly identifier: string;
  readonly kind: WarningKind;
  readonly hazard?: string;
  readonly hazardDetail?: string;
  readonly text: Readonly<Record<string, string>>;
  readonly issued?: IsoTime;
  readonly validFrom?: IsoTime;
  readonly validUntil?: IsoTime;
  readonly cancels: readonly WarningKey[];
  /** The shapes of one report; `[]` when no report has any. */
  readonly geometry: readonly ReportedGeometry[];
  /** Why `geometry` is empty, or why a shape that a source gave is in no report's geometry.
   *  A warning with a reason matches every `bbox` (plan §7.3). */
  readonly unlocatedReason?: string;
  readonly area?: string;
  readonly locality?: string;
  readonly reports: readonly WarningReport[];
  readonly state: WarningState;
}

/** `off`: not enabled. `failing`: the last read was incomplete. `stale`: no complete read
 *  within the source's stale time. */
export type SourceState = "current" | "stale" | "failing" | "off";

/** What a source can be relied on for right now (invariants 2 and 3). */
export interface SourceCoverage {
  readonly sourceId: string;
  readonly name: string;
  readonly area: string;
  readonly serviceArea: BBox;
  /** Absent for a source this version does not read. */
  readonly region?: SeaRegionLabel;
  readonly state: SourceState;
  /** Why the state is not `current`. */
  readonly reason?: string;
  readonly lastAttempt?: IsoTime;
  readonly lastCompleteRead?: IsoTime;
  /** Warnings in force that this source still lists and gives at least one shape for. */
  readonly located: number;
  /** Those it gives no shape for. */
  readonly unlocated: number;
  /**
   * For a source that is not read (`off`): the warnings in force by the reports in the store
   * that it still lists and that are not shown as in force, since no read of it will ever
   * withdraw them (plan §6.5).
   */
  readonly held?: number;
  readonly attribution: string;
  readonly licence: string;
  readonly licenceUrl: string;
}

/** The only shape warnings leave the plugin in: never without the coverage (invariant 3). */
export interface WarningsAnswer {
  readonly warnings: readonly NavWarning[];
  readonly coverage: readonly SourceCoverage[];
  /** Shown wherever the warnings are (invariant 6). */
  readonly notice: string;
}
