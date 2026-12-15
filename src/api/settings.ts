import type { SourceDescriptor } from "../foundation/model";
import { SEA_REGIONS } from "../foundation/regions";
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

type Entries = Record<string, unknown>;

/** A copy of `entries` without `key`. */
function without(entries: Entries, key: string): Entries {
  const kept: Entries = {};
  for (const [k, v] of Object.entries(entries)) {
    if (k !== key) {
      kept[k] = v;
    }
  }
  return kept;
}

/**
 * A source's saved entry: under its sea region, or at `sources.<id>` where versions before the
 * regions kept it. The region's entry wins, as it is the one the settings form shows.
 */
function savedEntry(sources: Entries, d: SourceDescriptor): Entries {
  const region = sources[d.region];
  const grouped = isObject(region) && Object.hasOwn(region, d.id) ? region[d.id] : undefined;
  if (isObject(grouped)) {
    return grouped;
  }
  const flat = Object.hasOwn(sources, d.id) ? sources[d.id] : undefined;
  return isObject(flat) ? flat : {};
}

/** The saved settings with `entry` as the source's entry under its region, and none at `sources.<id>`. */
function withEntry(config: unknown, d: SourceDescriptor, entry: Entries): Entries {
  const base = isObject(config) ? config : {};
  const sources = isObject(base.sources) ? base.sources : {};
  const region = sources[d.region];
  const grouped = isObject(region) ? region : {};
  return {
    ...base,
    sources: { ...without(sources, d.id), [d.region]: { ...grouped, [d.id]: entry } }
  };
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
    const entry = savedEntry(sources, descriptor);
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
export function withSource(config: unknown, d: SourceDescriptor, enabled: boolean): Entries {
  const sources = isObject(config) && isObject(config.sources) ? config.sources : {};
  return withEntry(config, d, { ...savedEntry(sources, d), enabled });
}

/**
 * The saved settings with every source's entry moved from `sources.<id>` to its sea region, or
 * undefined when no entry is left at `sources.<id>`. Until moved, the settings form shows such a
 * source with its defaults, off, while it is read.
 */
export function regrouped(
  config: unknown,
  adapters: readonly SourceAdapter[]
): Entries | undefined {
  let next = config;
  let moved = false;
  for (const { descriptor: d } of adapters) {
    const sources = isObject(next) && isObject(next.sources) ? next.sources : {};
    if (Object.hasOwn(sources, d.id)) {
      next = withEntry(next, d, savedEntry(sources, d));
      moved = true;
    }
  }
  return moved && isObject(next) ? next : undefined;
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

function sourceSchema(d: SourceDescriptor): object {
  return {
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

/**
 * The JSON schema of the settings form: the notifications, then the sources, one section per
 * sea region that has any.
 */
export function settingsSchema(adapters: readonly SourceAdapter[]): object {
  const regions: Record<string, object> = {};
  for (const region of SEA_REGIONS) {
    const properties: Record<string, object> = {};
    for (const { descriptor: d } of adapters) {
      if (d.region === region.id) {
        properties[d.id] = sourceSchema(d);
      }
    }
    if (Object.keys(properties).length > 0) {
      regions[region.id] = { type: "object", title: region.title, properties };
    }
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
      sources: {
        type: "object",
        title: "Warning sources",
        description:
          "Each source is under the region of the waters it reports for. A NAVAREA source and " +
          "NGA's long-range warnings may cover more than their region: look in the regions " +
          "next to yours too.",
        properties: regions
      }
    }
  };
}
