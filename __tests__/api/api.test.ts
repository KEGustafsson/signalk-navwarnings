import { parseQuery, selectWarnings } from "../../src/api/query";
import { registerRoutes, type RouterLike } from "../../src/api/routes";
import {
  readNotificationSettings,
  readSettings,
  settingsSchema,
  withSource
} from "../../src/api/settings";
import { statusLine } from "../../src/api/status";
import { NO_SOURCES, NOT_A_SUBSTITUTE } from "../../src/foundation/ids";
import type { SourceCoverage, WarningsAnswer } from "../../src/foundation/model";
import { HOUR_MS, MINUTE_MS, toIso } from "../../src/foundation/time";
import type { SourceAdapter } from "../../src/sources/adapter";
import { coverage } from "../../src/store/coverage";
import { projectAll } from "../../src/store/project";
import { applyRead } from "../../src/store/reduce";
import { emptyState } from "../../src/store/state";
import { complete, incompleteRead, key, observation, source, T0 } from "../helpers/make";

const adapters: SourceAdapter[] = ["a", "b"].map((id) => ({
  descriptor: source(id),
  read: async () => complete(id, T0, [])
}));

describe("notification settings", () => {
  test("in metres and seconds, with the defaults for what is missing or out of range", () => {
    const read = (notifications: unknown) => readNotificationSettings({ notifications });
    expect(readNotificationSettings(undefined)).toEqual({ alertDistanceM: 1852, lookAheadS: 1800 });
    expect(read({ alertDistanceNm: 0.5, lookAheadMinutes: 0 })).toEqual({
      alertDistanceM: 926,
      lookAheadS: 0
    });
    expect(read({ alertDistanceNm: 0, lookAheadMinutes: -1 })).toEqual({
      alertDistanceM: 1852,
      lookAheadS: 1800
    });
    expect(read({ alertDistanceNm: "2", lookAheadMinutes: Number.NaN })).toEqual({
      alertDistanceM: 1852,
      lookAheadS: 1800
    });
  });

  test("the schema has the notification section before the sources", () => {
    const schema = settingsSchema([]) as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(["notifications", "sources"]);
  });
});

describe("settings", () => {
  test("a source is read only when its enabled is true; every source stays listed", () => {
    const none = [undefined, null, {}, { sources: [] }, { sources: { a: { enabled: "yes" } } }].map(
      (config) => readSettings(config, adapters).map((s) => s.enabled)
    );
    expect(none).toEqual(Array(5).fill([false, false]));
    const one = readSettings({ sources: { b: { enabled: true } } }, adapters);
    expect(one.map((s) => [s.descriptor.id, s.enabled])).toEqual([
      ["a", false],
      ["b", true]
    ]);
  });

  test("switching a source keeps every other setting as saved", () => {
    const [a, b] = adapters.map((x) => x.descriptor);
    if (a === undefined || b === undefined) {
      throw new Error("two test sources");
    }
    const saved = {
      notifications: { alertDistanceNm: 2 },
      sources: { baltic: { a: { enabled: false, intervalMinutes: 30 }, b: { enabled: true } } }
    };
    expect([
      withSource(saved, a, true),
      withSource(undefined, b, true),
      withSource({ sources: [] }, a, false)
    ]).toEqual([
      {
        notifications: { alertDistanceNm: 2 },
        sources: { baltic: { a: { enabled: true, intervalMinutes: 30 }, b: { enabled: true } } }
      },
      { sources: { baltic: { b: { enabled: true } } } },
      { sources: { baltic: { a: { enabled: false } } } }
    ]);
    expect(saved.sources.baltic.a.enabled).toBe(false);
  });

  test("the interval is the saved minutes within 5 to 720, else the source's default", () => {
    const interval = (minutes: unknown): number | undefined =>
      readSettings({ sources: { a: { enabled: true, intervalMinutes: minutes } } }, adapters)[0]
        ?.intervalMs;
    expect([30, 5, 720, 4, 721, "30", NaN, undefined].map(interval)).toEqual([
      30 * MINUTE_MS,
      5 * MINUTE_MS,
      720 * MINUTE_MS,
      ...Array(5).fill(15 * MINUTE_MS)
    ]);
    expect(readSettings({ sources: { a: { intervalMinutes: 30 } } }, adapters)[0]).toMatchObject({
      staleAfterMs: 90 * MINUTE_MS
    });
  });

  test("the schema has one section per source under its sea region, off by default, with its licence", () => {
    expect(settingsSchema(adapters)).toMatchObject({
      type: "object",
      properties: {
        sources: {
          properties: {
            baltic: {
              title: "Baltic Sea and the Danish straits (NAVAREA I)",
              properties: {
                a: {
                  title: "A (test water)",
                  description: "Data: a authority, test licence (https://example.invalid/licence).",
                  properties: {
                    enabled: { type: "boolean", default: false },
                    intervalMinutes: { default: 15, minimum: 5, maximum: 720 }
                  }
                },
                b: { title: "B (test water)" }
              }
            }
          }
        }
      }
    });
  });
});

function cover(overrides: Partial<SourceCoverage>): SourceCoverage {
  return {
    sourceId: "a",
    name: "A",
    area: "test water",
    serviceArea: [0, 0, 40, 70],
    state: "current",
    lastCompleteRead: toIso(T0),
    located: 9,
    unlocated: 2,
    attribution: "a authority",
    licence: "test licence",
    licenceUrl: "https://example.invalid/licence",
    ...overrides
  };
}

describe("plugin status (invariant 2)", () => {
  test("no source enabled: the sources off are counted with the warnings they hold", () => {
    const off = cover({ state: "off", reason: "not enabled", located: 0, unlocated: 0, held: 11 });
    expect(statusLine([off], [])).toEqual({
      message: `${NO_SOURCES}; 1 source off (not enabled): 11 held, not shown`,
      failing: false
    });
    expect(statusLine([], [])).toEqual({ message: NO_SOURCES, failing: false });
  });

  test("a current source: count, unlocated count and the time of the read", () => {
    expect(statusLine([cover({})], [])).toEqual({
      message: "A: 11 in force (2 unlocated), read 2026-12-06 10:00Z",
      failing: false
    });
  });

  test("failing and stale sources are named first with the reason; off ones counted by reason", () => {
    const off = (name: string, held: number, reason = "not enabled") =>
      cover({ name, state: "off", reason, located: 0, unlocated: 0, held });
    const line = statusLine(
      [
        cover({ name: "E" }),
        off("C", 0),
        cover({ state: "failing", reason: "HTTP 503 from x", unlocated: 0 }),
        cover({
          name: "B",
          state: "stale",
          reason: "not read yet",
          lastCompleteRead: undefined,
          located: 0,
          unlocated: 0
        }),
        off("F", 7),
        off("G", 4, "this version of the plugin does not read this source"),
        cover({ name: "D", state: "stale", reason: undefined })
      ],
      ["stored warnings not used: damaged"]
    );
    expect(line).toEqual({
      message:
        "A FAILING (HTTP 503 from x): 9 in force, last complete read 2026-12-06 10:00Z; " +
        "B STALE (not read yet): 0 in force, last complete read never; " +
        "D STALE (no reason given): 11 in force (2 unlocated), last complete read 2026-12-06 10:00Z; " +
        "E: 11 in force (2 unlocated), read 2026-12-06 10:00Z; " +
        "2 sources off (not enabled): 7 held, not shown; " +
        "1 source off (this version of the plugin does not read this source): 4 held, not shown; " +
        "stored warnings not used: damaged",
      failing: true
    });
  });

  test("sources off that hold nothing are counted without a held count", () => {
    const off = cover({ state: "off", reason: "not enabled", located: 0, unlocated: 0, held: 0 });
    expect(statusLine([cover({}), off, off], []).message).toBe(
      "A: 11 in force (2 unlocated), read 2026-12-06 10:00Z; 2 sources off (not enabled)"
    );
  });
});

describe("query", () => {
  test("bbox and at are read; a value that is not one is an error", () => {
    expect(parseQuery({})).toEqual({ ok: true, query: {} });
    expect(parseQuery({ bbox: "19,59,22,61", at: "2026-12-06T10:00:00Z" })).toEqual({
      ok: true,
      query: { bbox: [19, 59, 22, 61], at: T0 }
    });
    const errors = [
      { bbox: "19,59,22" },
      { bbox: "19,59,22,x" },
      { bbox: "22,59,19,61" },
      { bbox: "19,61,22,59" },
      { bbox: ["19", "59", "22", "61"] },
      { bbox: ",,," },
      { bbox: "19, ,22,61" },
      { bbox: "19,59,22,0x3d" },
      { bbox: `19,59,22,${"7".repeat(50_000)}x` },
      { at: "tomorrow" },
      { at: "2026-12-06T10:00:00" },
      { at: "2026-02-30T00:00:00Z" }
    ].map((params) => parseQuery(params).ok);
    expect(errors).toEqual(Array(12).fill(false));
    expect(parseQuery({ bbox: "0,0,0,0" })).toEqual({ ok: true, query: { bbox: [0, 0, 0, 0] } });
    expect(parseQuery({ bbox: " -1.5, -.5 ,2.,3 " })).toEqual({
      ok: true,
      query: { bbox: [-1.5, -0.5, 2, 3] }
    });
  });

  const A = source("a");
  const state = applyRead(
    emptyState(),
    complete("a", T0, [
      observation(key(1)),
      observation(key(2), {
        geometry: [{ provenance: "source", shape: { type: "Point", coordinates: [30, 65] } }]
      }),
      observation(key(3), { geometry: [], unlocatedReason: "no position in the text" }),
      observation(key(4), { validFrom: toIso(T0 + HOUR_MS), validUntil: toIso(T0 + 2 * HOUR_MS) }),
      observation(key(5), { cancels: [key(6)] }),
      observation(key(6)),
      observation(key(7), {
        geometry: [{ provenance: "source", shape: { type: "Point", coordinates: [30, 65] } }],
        unlocatedReason: "the source's line lies outside its service area and was not used"
      })
    ]),
    A
  );
  const keys = (query: Parameters<typeof selectWarnings>[1], nowMs = T0): string[] =>
    selectWarnings(projectAll(state, nowMs), query).map((w) => w.key);

  test("only warnings in force are selected", () => {
    expect(keys({})).toEqual([key(1), key(2), key(3), key(4), key(5), key(7)]);
    expect(keys({}, T0 + 2 * HOUR_MS)).toEqual([key(1), key(2), key(3), key(5), key(7)]);
  });

  test("invariant 4: a warning with no shape, or lacking one its source gave, matches every bbox", () => {
    expect(keys({ bbox: [19, 59, 22, 61] })).toEqual([key(1), key(3), key(4), key(5), key(7)]);
    expect(keys({ bbox: [-10, -10, -5, -5] })).toEqual([key(3), key(7)]);
    expect(keys({ bbox: [29, 64, 31, 66] })).toEqual([key(2), key(3), key(7)]);
  });

  test("at selects by the stated validity; a warning that states none is always selected", () => {
    expect(keys({ at: T0 })).toEqual([key(1), key(2), key(3), key(5), key(7)]);
    expect(keys({ at: T0 + HOUR_MS })).toEqual([key(1), key(2), key(3), key(4), key(5), key(7)]);
    expect(keys({ at: T0 + 2 * HOUR_MS })).toEqual([key(1), key(2), key(3), key(5), key(7)]);
  });
});

describe("REST routes (plan §7.3)", () => {
  const A = source("a");
  let state = applyRead(
    emptyState(),
    complete("a", T0, [observation(key(1)), observation(key(2), { cancels: [key(1)] })]),
    A
  );
  state = applyRead(state, incompleteRead("a", T0 + 1), A);
  const warnings = projectAll(state, T0 + 1);
  const answer: WarningsAnswer = {
    warnings,
    coverage: coverage(
      state,
      [{ descriptor: A, enabled: true, staleAfterMs: HOUR_MS }],
      warnings,
      T0 + 1
    ),
    notice: NOT_A_SUBSTITUTE
  };

  type Handler = (req: unknown, res: unknown) => void;

  function mount(running: boolean, withAccess = true) {
    const handlers = new Map<string, Handler>();
    const levels: string[] = [];
    const routes = { get: (path: string, handler: Handler) => handlers.set(path, handler) };
    const router = withAccess
      ? {
          get: () => {
            throw new Error("registered admin-only");
          },
          access: (level: string) => {
            levels.push(level);
            return routes;
          }
        }
      : routes;
    registerRoutes(router as unknown as RouterLike, {
      answer: () => (running ? answer : undefined)
    });
    const call = (path: string, req: object = {}) => {
      const out: { status: number; body?: unknown } = { status: 200 };
      const res = {
        status: (code: number) => {
          out.status = code;
          return res;
        },
        json: (body: unknown) => {
          out.body = body;
        }
      };
      handlers.get(path)?.({ query: {}, params: {}, ...req }, res);
      return out;
    };
    return { call, levels, paths: [...handlers.keys()] };
  }

  test("the routes are opened to read-only users where the server can, else left as they are", () => {
    expect(mount(true)).toMatchObject({
      levels: ["readonly"],
      paths: ["/v1/warnings", "/v1/warnings/:key", "/v1/sources"]
    });
    expect(mount(true, false).paths).toHaveLength(3);
  });

  test("invariants 3 and 6: warnings come with every source's coverage and the notice", () => {
    const { status, body } = mount(true).call("/v1/warnings");
    expect(status).toBe(200);
    expect(body).toEqual({
      warnings: [warnings[1]],
      coverage: answer.coverage,
      notice: NOT_A_SUBSTITUTE
    });
    expect(answer.coverage[0]).toMatchObject({ state: "failing", reason: "HTTP 503 from test" });
    expect(NOT_A_SUBSTITUTE).toContain("does not mean the water is clear");
  });

  test("a source is switched only on the admin router, with a body of exactly on or off", async () => {
    const readonly: string[] = [];
    const admin = new Map<string, Handler>();
    const asked: [string, boolean][] = [];
    const router = {
      get: () => undefined,
      put: (p: string, h: Handler) => admin.set(p, h),
      access: () => ({ get: (p: string) => readonly.push(p) })
    };
    registerRoutes(router as unknown as RouterLike, {
      answer: () => answer,
      setSource: (id, enabled) => {
        asked.push([id, enabled]);
        return Promise.resolve(
          id === "nope" ? { ok: false, status: 404, error: "no source nope" } : { ok: true }
        );
      }
    });
    const put = (id: string, body: unknown) =>
      new Promise<{ status: number; body: unknown }>((resolve) => {
        let status = 200;
        const res = {
          status: (code: number) => {
            status = code;
            return res;
          },
          json: (b: unknown) => resolve({ status, body: b })
        };
        admin.get("/v1/sources/:id")?.({ params: { id }, body }, res);
      });
    expect([...admin.keys(), readonly.includes("/v1/sources/:id")]).toEqual([
      "/v1/sources/:id",
      false
    ]);
    const refused = await Promise.all(
      [
        undefined,
        null,
        {},
        { enabled: "true" },
        { enabled: 1 },
        // Another field would be saved in the settings with it.
        { enabled: true, unexpected: 1 },
        [true],
        Object.assign([true], { enabled: true })
      ].map((b) => put("a", b))
    );
    expect(refused.map((r) => r.status)).toEqual([400, 400, 400, 400, 400, 400, 400, 400]);
    expect([await put("a", { enabled: true }), await put("nope", { enabled: false })]).toEqual([
      { status: 200, body: { sources: answer.coverage } },
      { status: 404, body: { error: "no source nope" } }
    ]);
    expect(asked).toEqual([
      ["a", true],
      ["nope", false]
    ]);
  });

  test("a query that cannot be read is refused, not ignored", () => {
    expect(mount(true).call("/v1/warnings", { query: { bbox: "1,2,3" } })).toEqual({
      status: 400,
      body: { error: "bbox must be west,south,east,north in degrees" }
    });
  });

  test("one warning by key, cancelled ones too, with its reports", () => {
    const one = mount(true).call("/v1/warnings/:key", { params: { key: key(1) } });
    expect(one.body).toMatchObject({
      warning: {
        key: key(1),
        state: { status: "cancelled", by: key(2) },
        reports: [{ sourceId: "a" }]
      },
      coverage: answer.coverage,
      notice: NOT_A_SUBSTITUTE
    });
    const none = mount(true).call("/v1/warnings/:key", { params: { key: "NOPE-1-2026" } });
    expect(none).toEqual({
      status: 404,
      body: { error: "no such warning from a source that is read", coverage: answer.coverage }
    });
  });

  test("the sources with their state", () => {
    expect(mount(true).call("/v1/sources").body).toEqual({
      sources: answer.coverage,
      notice: NOT_A_SUBSTITUTE
    });
  });

  test("while the plugin is stopped every route says the warnings were not checked", () => {
    const stopped = mount(false);
    const bodies = stopped.paths.map((path) => stopped.call(path));
    expect(bodies).toEqual(
      Array(3).fill({
        status: 503,
        body: { error: "signalk-navwarnings is not running; no warnings were checked" }
      })
    );
  });
});
