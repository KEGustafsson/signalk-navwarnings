import type {
  NavWarning,
  ReportedGeometry,
  WarningReport,
  WarningState
} from "../foundation/model";
import { parseIso, type IsoTime } from "../foundation/time";
import type { StoreState, WarningRecord } from "./state";

/**
 * The state of a warning at `nowMs` (plan §6.3). First match wins:
 * cancelled by its authority; past its end time; no longer listed by any
 * source that reported it; otherwise in force.
 */
export function deriveState(record: WarningRecord, nowMs: number): WarningState {
  if (record.cancelled !== undefined) {
    return {
      status: "cancelled",
      reason: "cancellation",
      at: record.cancelled.at,
      by: record.cancelled.by
    };
  }
  const reports = [...record.reports.values()];
  const until = validUntil(reports);
  const untilMs = parseIso(until);
  if (until !== undefined && untilMs !== undefined && untilMs <= nowMs) {
    return { status: "expired", at: until };
  }
  const withdrawn = reports.map((r) => r.withdrawnAt);
  const withdrawnAt = withdrawn.includes(undefined) ? undefined : latest(withdrawn);
  if (withdrawnAt !== undefined) {
    return { status: "cancelled", reason: "withdrawn", at: withdrawnAt };
  }
  return { status: "inForce" };
}

/**
 * The latest end time the reports state: where sources differ, the warning is
 * kept longer. A report that states none leaves it open, so the end time one
 * source gave cannot expire a warning that another still lists without one
 * (plan §6.3). Reports a source still lists count; when none does, all do,
 * with the end times they state: a misread end is set aside only while it
 * could end a warning a source lists, so a withdrawn warning ends, and leaves
 * the store, as its reports say.
 */
function validUntil(reports: readonly WarningReport[]): IsoTime | undefined {
  const live = reports.filter((r) => r.withdrawnAt === undefined);
  const times =
    live.length > 0
      ? live.map((r) => endOf(r.observation))
      : reports.map((r) => r.observation.validUntil);
  return times.includes(undefined) ? undefined : latest(times);
}

/**
 * The end time an observation states, unless it is not after the time it was issued or starts:
 * such an end is misread, often a year (`DEC 25` in a warning of 2026), and would expire a
 * warning a source lists. It is taken as no end (plan §6.3).
 */
function endOf(observation: WarningReport["observation"]): IsoTime | undefined {
  const end = parseIso(observation.validUntil);
  const start = Math.max(
    parseIso(observation.issued) ?? -Infinity,
    parseIso(observation.validFrom) ?? -Infinity
  );
  return end !== undefined && end > start ? observation.validUntil : undefined;
}

function latest(times: readonly (IsoTime | undefined)[]): IsoTime | undefined {
  let best: IsoTime | undefined;
  let bestMs = -Infinity;
  for (const time of times) {
    const ms = parseIso(time);
    if (time !== undefined && ms !== undefined && ms > bestMs) {
      best = time;
      bestMs = ms;
    }
  }
  return best;
}

/** Reports a source still lists come first, then by source id. */
function ordered(record: WarningRecord): WarningReport[] {
  return [...record.reports.values()].sort(
    (a, b) =>
      Number(a.withdrawnAt !== undefined) - Number(b.withdrawnAt !== undefined) ||
      (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0)
  );
}

/**
 * Geometry the source gave wins over geometry read from text; each report
 * keeps its own (plan §6.2). All the shapes come from one report, which each
 * names, so a parsed span is read against that report's text.
 */
function mergedGeometry(reports: readonly WarningReport[]): ReportedGeometry[] {
  for (const provenance of ["source", "parsed"] as const) {
    for (const report of reports) {
      const shapes = report.observation.geometry.filter((g) => g.provenance === provenance);
      if (shapes.length > 0) {
        return shapes.map((g) => ({ ...g, sourceId: report.sourceId }));
      }
    }
  }
  return [];
}

/**
 * Without geometry: the first reason a report gives. With geometry: the reason
 * its report gives for a shape it lacks, or else the reason of another report
 * that a source still lists and that has shapes but lacks one. The merged
 * warning then says that part of it is not located, whichever report its
 * shapes come from.
 */
function unlocatedReason(
  reports: readonly WarningReport[],
  geometry: readonly ReportedGeometry[]
): string | undefined {
  const reason = (r: WarningReport | undefined): string | undefined =>
    r?.observation.unlocatedReason;
  if (geometry.length === 0) {
    return reason(reports.find((r) => reason(r) !== undefined));
  }
  return (
    reason(reports.find((r) => r.sourceId === geometry[0]?.sourceId)) ??
    reason(
      reports.find(
        (r) =>
          r.withdrawnAt === undefined &&
          r.observation.geometry.length > 0 &&
          reason(r) !== undefined
      )
    )
  );
}

function mergedText(reports: readonly WarningReport[]): Record<string, string> {
  const text: Record<string, string> = {};
  for (const report of reports) {
    for (const [lang, value] of Object.entries(report.observation.text)) {
      if (!Object.hasOwn(text, lang)) {
        text[lang] = value;
      }
    }
  }
  return text;
}

/** The merged warning. `undefined` for a record with no report, which the reducer never makes. */
export function projectWarning(record: WarningRecord, nowMs: number): NavWarning | undefined {
  const reports = ordered(record);
  const first = reports[0]?.observation;
  if (first === undefined) {
    return undefined;
  }
  const pick = <T>(read: (r: WarningReport) => T | undefined): T | undefined => {
    for (const report of reports) {
      const value = read(report);
      if (value !== undefined) {
        return value;
      }
    }
    return undefined;
  };
  const geometry = mergedGeometry(reports);
  const optional = {
    hazard: pick((r) => r.observation.hazard),
    hazardDetail: pick((r) => r.observation.hazardDetail),
    issued: pick((r) => r.observation.issued),
    validFrom: pick((r) => r.observation.validFrom),
    validUntil: validUntil(reports),
    unlocatedReason: unlocatedReason(reports, geometry),
    area: pick((r) => r.observation.area),
    locality: pick((r) => r.observation.locality)
  };
  return {
    key: record.key,
    authority: first.authority,
    identifier: first.identifier,
    kind: first.kind,
    text: mergedText(reports),
    cancels: [...new Set(reports.flatMap((r) => r.observation.cancels))],
    geometry,
    reports,
    state: deriveState(record, nowMs),
    ...definedOnly(optional)
  };
}

function definedOnly<T extends object>(value: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

/** Every warning in the store, in key order. */
export function projectAll(state: StoreState, nowMs: number): NavWarning[] {
  const out: NavWarning[] = [];
  for (const key of [...state.warnings.keys()].sort()) {
    const record = state.warnings.get(key);
    const warning = record === undefined ? undefined : projectWarning(record, nowMs);
    if (warning !== undefined) {
      out.push(warning);
    }
  }
  return out;
}
