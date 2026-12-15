import fc from "fast-check";
import { readSettings, regrouped, settingsSchema } from "../../src/api/settings";
import { SEA_REGIONS } from "../../src/foundation/regions";
import type { SourceAdapter } from "../../src/sources/adapter";
import { ADAPTERS } from "../../src/sources/registry";
import { complete, source, T0 } from "../helpers/make";

const adapters: SourceAdapter[] = ["a", "b"].map((id) => ({
  descriptor: source(id),
  read: async () => complete(id, T0, [])
}));

interface Section {
  title: string;
  properties: Record<string, unknown>;
}

function regionsOf(schema: object): Record<string, Section> {
  return (schema as { properties: { sources: { properties: Record<string, Section> } } }).properties
    .sources.properties;
}

const enabled = (config: unknown): [string, boolean, number][] =>
  readSettings(config, adapters).map((s) => [s.descriptor.id, s.enabled, s.intervalMs]);

describe("sources by sea region", () => {
  test("every source is listed once, under its region, and every region has a source", () => {
    const regions = regionsOf(settingsSchema(ADAPTERS));
    const listed = Object.values(regions).flatMap((r) => Object.keys(r.properties));
    const regionIds = SEA_REGIONS.map((r) => r.id);
    expect([
      Object.keys(regions),
      Object.values(regions).map((r) => r.title),
      [...listed].sort(),
      ADAPTERS.filter((a) => (regionIds as string[]).includes(a.descriptor.id))
    ]).toEqual([
      regionIds,
      SEA_REGIONS.map((r) => r.title),
      ADAPTERS.map((a) => a.descriptor.id).sort(),
      []
    ]);
  });

  test("a source's entry is read under its region, or where earlier versions kept it; the region's wins", () => {
    expect([
      enabled({ sources: { baltic: { a: { enabled: true } } } }),
      enabled({ sources: { b: { enabled: true, intervalMinutes: 30 } } }),
      enabled({ sources: { baltic: { a: { enabled: false } }, a: { enabled: true } } }),
      enabled({ sources: { baltic: "on", a: { enabled: true } } }),
      enabled({ sources: { baltic: { a: true }, a: { enabled: true } } }),
      enabled({ sources: { "north-sea": { a: { enabled: true } } } })
    ]).toEqual([
      [
        ["a", true, 900_000],
        ["b", false, 900_000]
      ],
      [
        ["a", false, 900_000],
        ["b", true, 1_800_000]
      ],
      [
        ["a", false, 900_000],
        ["b", false, 900_000]
      ],
      [
        ["a", true, 900_000],
        ["b", false, 900_000]
      ],
      [
        ["a", true, 900_000],
        ["b", false, 900_000]
      ],
      [
        ["a", false, 900_000],
        ["b", false, 900_000]
      ]
    ]);
  });

  test("settings an earlier version saved are moved under their regions, with every other setting kept", () => {
    const saved = {
      notifications: { alertDistanceNm: 2 },
      sources: {
        a: { enabled: true, intervalMinutes: 30 },
        gone: { enabled: true },
        baltic: { b: { enabled: false } },
        b: { enabled: true }
      }
    };
    const before = structuredClone(saved);
    expect([
      regrouped(saved, adapters),
      saved,
      regrouped({ sources: { baltic: { a: { enabled: true } } } }, adapters),
      regrouped(undefined, adapters),
      regrouped({ sources: [] }, adapters)
    ]).toEqual([
      {
        notifications: { alertDistanceNm: 2 },
        sources: {
          gone: { enabled: true },
          baltic: { b: { enabled: false }, a: { enabled: true, intervalMinutes: 30 } }
        }
      },
      before,
      undefined,
      undefined,
      undefined
    ]);
  });

  test("moving the settings never changes which source is read, or how often, and leaves nothing to move", () => {
    const entry = fc.oneof(
      fc.record({ enabled: fc.boolean(), intervalMinutes: fc.integer({ min: 1, max: 800 }) }),
      fc.record({ enabled: fc.boolean() }),
      fc.constant("on"),
      fc.constant(null)
    );
    const config = fc.record(
      {
        a: entry,
        b: entry,
        other: entry,
        baltic: fc.oneof(fc.record({ a: entry, b: entry }, { requiredKeys: [] }), fc.constant("on"))
      },
      { requiredKeys: [] }
    );
    fc.assert(
      fc.property(config, (sources) => {
        const moved = regrouped({ sources }, adapters) ?? { sources };
        return (
          JSON.stringify(enabled(moved)) === JSON.stringify(enabled({ sources })) &&
          regrouped(moved, adapters) === undefined
        );
      }),
      { numRuns: 300 }
    );
  });
});
