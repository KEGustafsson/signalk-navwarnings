import { MINUTE_MS } from "../foundation/time";
import type { SourceAdapter } from "../sources/adapter";
import type { SourceSetting } from "../store/coverage";

export interface ConfiguredSource extends SourceSetting {
  readonly adapter: SourceAdapter;
  readonly intervalMs: number;
}

const MIN_INTERVAL_MIN = 5;
const MAX_INTERVAL_MIN = 720;
/** A source is stale after this many poll intervals without a complete read. */
const STALE_INTERVALS = 3;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The plugin's saved settings as one entry per known source. A source is read
 * only when its `enabled` is `true`; anything else leaves it off, and it stays
 * in the list so the status and the coverage name it (invariant 2).
 */
export function readSettings(
  config: unknown,
  adapters: readonly SourceAdapter[]
): ConfiguredSource[] {
  const sources = isObject(config) && isObject(config.sources) ? config.sources : {};
  return adapters.map((adapter) => {
    const descriptor = adapter.descriptor;
    const saved = sources[descriptor.id];
    const entry = isObject(saved) ? saved : {};
    const minutes = entry.intervalMinutes;
    const intervalMs =
      typeof minutes === "number" && minutes >= MIN_INTERVAL_MIN && minutes <= MAX_INTERVAL_MIN
        ? minutes * MINUTE_MS
        : descriptor.defaultIntervalMs;
    return {
      adapter,
      descriptor,
      enabled: entry.enabled === true,
      intervalMs,
      staleAfterMs: STALE_INTERVALS * intervalMs
    };
  });
}

/** The JSON schema of the settings form: one section per known source. */
export function settingsSchema(adapters: readonly SourceAdapter[]): object {
  const sources: Record<string, object> = {};
  for (const { descriptor: d } of adapters) {
    sources[d.id] = {
      type: "object",
      title: `${d.name} (${d.area})`,
      description: `Data: ${d.attribution}, ${d.licence} (${d.licenceUrl}).`,
      properties: {
        enabled: { type: "boolean", title: "Read this source", default: false },
        intervalMinutes: {
          type: "number",
          title: "Minutes between reads",
          default: d.defaultIntervalMs / MINUTE_MS,
          minimum: MIN_INTERVAL_MIN,
          maximum: MAX_INTERVAL_MIN
        }
      }
    };
  }
  return {
    type: "object",
    properties: {
      sources: { type: "object", title: "Warning sources", properties: sources }
    }
  };
}
