import type { WarningKey } from "../foundation/key";
import type { WarningReport } from "../foundation/model";
import type { StoreState, WarningRecord } from "./state";

/** Whether the plugin reads this source now: this version knows it and its setting is on. */
export type IsRead = (sourceId: string) => boolean;

/**
 * The state as the sources that are read report it (plan §6.5). The reports of
 * a source that is not read are left out, and with them a warning that no
 * other source reports: no read of such a source is made, so nothing would
 * ever withdraw them. A cancellation stays with its warning. The store itself
 * keeps every report (invariant 1); this is only what is shown.
 *
 * Returns the same object when nothing is left out.
 */
export function readState(state: StoreState, isRead: IsRead): StoreState {
  let warnings: Map<WarningKey, WarningRecord> | undefined;
  for (const [key, record] of state.warnings) {
    let reports: Map<string, WarningReport> | undefined;
    for (const sourceId of record.reports.keys()) {
      if (!isRead(sourceId)) {
        reports ??= new Map(record.reports);
        reports.delete(sourceId);
      }
    }
    if (reports === undefined) {
      continue;
    }
    warnings ??= new Map(state.warnings);
    if (reports.size === 0) {
      warnings.delete(key);
    } else {
      warnings.set(key, { ...record, reports });
    }
  }
  return warnings === undefined ? state : { warnings, sources: state.sources };
}
