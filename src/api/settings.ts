import { MINUTE_MS } from "../foundation/time";
import type { RelevanceSettings } from "../publish/relevance";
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

/**
 * The saved settings with one source switched on or off. Everything else, the source's
 * interval included, is kept as saved.
 */
export function withSource(config: unknown, id: string, enabled: boolean): Record<string, unknown> {
  const base = isObject(config) ? config : {};
  const sources = isObject(base.sources) ? base.sources : {};
  const entry = isObject(sources[id]) ? sources[id] : {};
  return { ...base, sources: { ...sources, [id]: { ...entry, enabled } } };
}

const NM = 1852;
export const DEFAULT_ALERT_NM = 1;
export const DEFAULT_LOOK_AHEAD_MIN = 30;
const MAX_ALERT_NM = 20;
const MAX_LOOK_AHEAD_MIN = 240;

function within(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

/**
 * The notification settings (plan §7.2), in SI units. A value that is missing
 * or out of range takes its default.
 */
export function readNotificationSettings(config: unknown): RelevanceSettings {
  const saved = isObject(config) && isObject(config.notifications) ? config.notifications : {};
  const alertNm = within(saved.alertDistanceNm, 0.1, MAX_ALERT_NM)
    ? saved.alertDistanceNm
    : DEFAULT_ALERT_NM;
  const lookAheadMin = within(saved.lookAheadMinutes, 0, MAX_LOOK_AHEAD_MIN)
    ? saved.lookAheadMinutes
    : DEFAULT_LOOK_AHEAD_MIN;
  return { alertDistanceM: alertNm * NM, lookAheadS: lookAheadMin * 60 };
}

/** The JSON schema of the settings form: the notifications, then one section per known source. */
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
      notifications: {
        type: "object",
        title: "Notifications",
        description:
          "An alert when the boat is inside a warning or within the alert distance of it; a " +
          "warning when the boat's course or its active route comes within that distance.",
        properties: {
          alertDistanceNm: {
            type: "number",
            title: "Alert distance (NM)",
            default: DEFAULT_ALERT_NM,
            minimum: 0.1,
            maximum: MAX_ALERT_NM
          },
          lookAheadMinutes: {
            type: "number",
            title: "Look ahead along the course (minutes, 0 for none)",
            default: DEFAULT_LOOK_AHEAD_MIN,
            minimum: 0,
            maximum: MAX_LOOK_AHEAD_MIN
          }
        }
      },
      sources: { type: "object", title: "Warning sources", properties: sources }
    }
  };
}
