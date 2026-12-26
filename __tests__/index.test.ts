import fs from "fs";
import os from "os";
import path from "path";
import { DatabaseSync } from "node:sqlite";
import navWarnings = require("../src/index");
import { WARNINGS_SERVICE, type NavWarningsApiV1 } from "../src/api/service";
import { NO_SOURCES, NOT_A_SUBSTITUTE, PLUGIN_ID } from "../src/foundation/ids";
import { ADAPTERS } from "../src/sources/registry";
import { fixture, traficomFetch } from "./helpers/make";

/** How long a save may take to land: it waits for the disk, over 4 s on a busy CI machine. */
const SAVE_WAIT_MS = 20_000;
const SAVE_WAIT_NS = BigInt(SAVE_WAIT_MS) * 1_000_000n;
jest.setTimeout(SAVE_WAIT_MS + 10_000);

/** Makes every save fail, until `mockRestore`. */
function failingSaves() {
  const { exec } = DatabaseSync.prototype;
  return jest.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (
    this: DatabaseSync,
    sql: string
  ) {
    if (sql.startsWith("BEGIN")) {
      throw new Error("disk full");
    }
    exec.call(this, sql);
  });
}

/** The sources after Traficom, the first, which these tests leave off. */
const OTHERS = ADAPTERS.slice(1).map((a) => a.descriptor);

/** The status of the sources after Traficom, which these tests leave off (invariant 2). */
const OTHERS_OFF = `; ${OTHERS.length} sources off (not enabled)`;

/** The status when no source is read: every source off, counted (invariant 2). */
const ALL_OFF = `${NO_SOURCES}; ${ADAPTERS.length} sources off (not enabled)`;

/** Plugin lifecycle: identity, settings schema, status, polling, storage and stop. */

type Handler = (req: unknown, res: unknown) => void;

interface Provider {
  type: string;
  methods: {
    listResources(query: Record<string, unknown>): Promise<Record<string, unknown>>;
    getResource(id: string): Promise<object>;
  };
}

interface SentDelta {
  id: string;
  version: unknown;
  values: { path: string; value: unknown }[];
}

/** At warnings 1643 (RACON RANKIN KIVIKARI) and 1647 of the recorded Traficom read, and far from all. */
const BOAT = {
  at1643: { latitude: 60.353543, longitude: 26.953379 },
  at1647: { latitude: 65.117289, longitude: 25.114172 },
  clear: { latitude: 45, longitude: -30 }
};

/** For comparison: the id is another one for each notification and in each run. */
function withoutId({ path: p, value }: SentDelta["values"][number]): SentDelta["values"][number] {
  const { data, ...rest } = value as { data: Record<string, unknown> };
  return { path: p, value: { ...rest, data: { ...data, sendId: undefined } } };
}

function fakeApp(dataDir = "") {
  const statuses: string[] = [];
  const errors: string[] = [];
  const logged: string[] = [];
  const providers: Provider[] = [];
  const deltas: SentDelta[] = [];
  const saved: unknown[] = [];
  /** What the server holds: as signalk-server does, the last value of each path it was sent. */
  const server = {
    tree: new Map<string, { $source: string; value: unknown; timestamp: string }>(),
    position: BOAT.clear as { latitude: number; longitude: number } | undefined,
    /** It loses what it is sent without a word. */
    loses: false,
    /** It gives the notifications it holds, and does not throw. */
    readable: true
  };
  const app = {
    savePluginOptions: (c: unknown, cb: (err: Error | null) => void) => {
      saved.push(c);
      cb(null);
    },
    setPluginStatus: (s: string) => statuses.push(s),
    setPluginError: (s: string) => errors.push(s),
    error: (s: string) => logged.push(s),
    getDataDirPath: () => dataDir,
    getSelfPath: (p: string): unknown => {
      if (p === "navigation.position") {
        return server.position && { $source: "gps", value: server.position };
      }
      if (!server.readable && p.startsWith("notifications.")) {
        throw new Error("no tree");
      }
      return server.tree.get(p);
    },
    getCourse: async (): Promise<unknown> => ({ activeRoute: null }),
    registerResourceProvider: (provider: Provider) => providers.push(provider),
    handleMessage: (
      id: string,
      delta: { updates: { values: SentDelta["values"] }[] },
      version: unknown
    ) => {
      const values = delta.updates.flatMap((u) => u.values);
      deltas.push({ id, version, values: values.map(withoutId) });
      const timestamp = new Date().toISOString();
      for (const { path: p, value } of server.loses ? [] : values) {
        server.tree.set(p, { $source: id, value, timestamp });
      }
    }
  };
  return { app, server, statuses, errors, logged, providers, deltas, saved };
}

/** `PUT /v1/sources/:id` on the plugin's admin router. */
function sourceSwitchOf(plugin: ReturnType<typeof navWarnings>) {
  const admin = new Map<string, Handler>();
  const routes = { get: () => undefined };
  plugin.registerWithRouter?.({
    ...routes,
    put: (p: string, h: Handler) => admin.set(p, h),
    access: () => routes
  } as never);
  return (id: string, enabled: boolean) =>
    new Promise<{ status: number; body: unknown }>((resolve) => {
      let status = 200;
      const res = {
        status: (code: number) => {
          status = code;
          return res;
        },
        json: (body: unknown) => resolve({ status, body })
      };
      admin.get("/v1/sources/:id")?.({ query: {}, params: { id }, body: { enabled } }, res);
    });
}

/** Every path sent to the server, in order. */
function sentPaths(f: ReturnType<typeof fakeApp>): string[] {
  return f.deltas.flatMap((d) => d.values.map((v) => v.path));
}

const stateOf = ({ value }: { value: unknown }): string => (value as { state: string }).state;

/** What `raised` is set to at a stop. */
const endOf = (raised: { path: string; value: unknown } | undefined) => ({
  path: raised?.path,
  value: {
    ...(raised?.value as object),
    state: "normal",
    method: [],
    message: `Navigational warning no longer shown: the plugin has stopped. ${(raised?.value as { data: { identifier: string } }).data.identifier}.`
  }
});

/** The state of every value sent to the server, in order. */
function sentStates(f: ReturnType<typeof fakeApp>): string[] {
  return f.deltas.flatMap((d) => d.values.map(stateOf));
}

/** Gives the server a cache that removes a source, recorded in `deltas` as an `evict` entry. */
function withDeltaCache(f: ReturnType<typeof fakeApp>): { removeSource: (ref: string) => void } {
  const deltaCache = {
    removeSource: (ref: string): void => {
      f.deltas.push({ id: "evict", version: ref, values: [] });
      f.server.tree.clear();
    }
  };
  Object.assign(f.app, { deltaCache });
  return deltaCache;
}

function routesOf(plugin: ReturnType<typeof navWarnings>) {
  const handlers = new Map<string, Handler>();
  const routes = { get: (p: string, h: Handler) => handlers.set(p, h) };
  plugin.registerWithRouter?.({ ...routes, access: () => routes } as never);
  return (p: string): { status: number; body?: unknown } => {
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
    handlers.get(p)?.({ query: {}, params: {} }, res);
    return out;
  };
}

test("the registry lists Traficom first, as these tests assume, and each source once", () => {
  const ids = ADAPTERS.map((a) => a.descriptor.id);
  expect([ids[0], new Set(ids).size]).toEqual(["traficom", ids.length]);
});

describe("plugin lifecycle", () => {
  test("carries the package id", () => {
    expect(navWarnings(fakeApp().app as never).id).toBe(PLUGIN_ID);
  });

  test("the settings schema is an object schema with the Traficom source, off by default", () => {
    const schema = navWarnings(fakeApp().app as never).schema as () => object;
    expect(schema()).toMatchObject({
      type: "object",
      properties: {
        sources: {
          properties: {
            baltic: { properties: { traficom: { properties: { enabled: { default: false } } } } }
          }
        }
      }
    });
  });

  test("invariant 2: with no source enabled the status and the coverage name each source as off", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navwarnings-plugin-"));
    const f = fakeApp(dir);
    const plugin = navWarnings(f.app as never);
    try {
      const get = routesOf(plugin);
      expect(get("/v1/sources").status).toBe(503);
      plugin.start({}, () => undefined);
      expect(f.statuses).toEqual([ALL_OFF]);
      expect(get("/v1/sources")).toMatchObject({
        status: 200,
        body: {
          sources: [
            { sourceId: "traficom", state: "off", reason: "not enabled" },
            ...OTHERS.map((d) => ({ sourceId: d.id, state: "off", reason: "not enabled" }))
          ]
        }
      });
      expect(get("/v1/warnings")).toMatchObject({ status: 200, body: { warnings: [] } });
      plugin.stop();
      expect(get("/v1/sources").status).toBe(503);
    } finally {
      // Stops the minute clock also when an assertion above fails.
      plugin.stop();
      fs.rmSync(dir, { recursive: true });
    }
  });
  test("invariant 2: before a vessel position is known the status says there are no notifications", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navwarnings-plugin-"));
    const f = fakeApp(dir);
    f.server.position = undefined;
    const plugin = navWarnings(f.app as never);
    jest.useFakeTimers();
    try {
      plugin.start({}, () => undefined);
      expect(jest.getTimerCount()).toBeGreaterThan(0);
      expect(f.statuses.at(-1)).toBe(`${ALL_OFF}; no notifications: no vessel position`);
      plugin.stop();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      plugin.stop();
      jest.useRealTimers();
      fs.rmSync(dir, { recursive: true });
    }
  });
});

describe("plugin with Traficom enabled", () => {
  const realFetch = globalThis.fetch;
  const config = { sources: { traficom: { enabled: true } } };
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "navwarnings-plugin-"));
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "hrtime"] });
    jest.setSystemTime(Date.UTC(2026, 11, 6, 10, 5, 0));
  });
  afterEach(() => {
    jest.useRealTimers();
    globalThis.fetch = realFetch;
    fs.rmSync(dir, { recursive: true });
  });

  interface StoredFile {
    warnings: unknown[];
    sources: { sourceId: string; consecutiveFailures: number; lastCompleteRead?: string }[];
  }

  /** What is stored now, or `undefined` while nothing is. */
  function storedFile(): StoredFile | undefined {
    if (!fs.existsSync(path.join(dir, "warnings.sqlite"))) {
      return undefined;
    }
    const db = new DatabaseSync(path.join(dir, "warnings.sqlite"));
    try {
      const [warnings, sources] = ["warning", "source"].map((table) =>
        db
          .prepare(`SELECT json FROM ${table}`)
          .all()
          .map((row) => JSON.parse(String(row.json)) as never)
      );
      return { warnings: warnings ?? [], sources: sources ?? [] };
    } catch {
      return undefined;
    } finally {
      db.close();
    }
  }

  /** Lets the read under way finish, on the real clock, until what `written` looks for is stored. */
  async function settle(written: (file: StoredFile) => boolean = () => true): Promise<void> {
    const deadline = process.hrtime.bigint() + SAVE_WAIT_NS;
    for (;;) {
      await jest.advanceTimersByTimeAsync(0);
      const file = storedFile();
      if (file !== undefined && written(file)) {
        return;
      }
      if (process.hrtime.bigint() > deadline) {
        throw new Error("nothing was stored");
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  test("reads the source, shows the status, serves and stores the warnings", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const plugin = navWarnings(f.app as never);
    const get = routesOf(plugin);
    plugin.start(config, () => undefined);
    expect(f.statuses).toEqual([
      `Traficom STALE (not read yet): 0 in force, last complete read never${OTHERS_OFF}`
    ]);
    await settle();
    expect(f.statuses.at(-1)).toBe(`Traficom: 11 in force, read 2026-12-06 10:05Z${OTHERS_OFF}`);
    expect(f.errors).toEqual([]);
    const body = get("/v1/warnings").body as { warnings: unknown[]; coverage: object[] };
    expect(body.warnings).toHaveLength(11);
    expect(body.coverage).toMatchObject([
      { sourceId: "traficom", state: "current", located: 11 },
      ...OTHERS.map((d) => ({ sourceId: d.id, state: "off" }))
    ]);
    expect(storedFile()?.warnings).toHaveLength(11);
    plugin.stop();
    expect(get("/v1/warnings").status).toBe(503);
  });

  test("a source switched from the panel is saved and read; switched off and on, what it held is shown again", async () => {
    let failing = false;
    globalThis.fetch = traficomFetch(() =>
      failing ? new Response("down", { status: 502 }) : undefined
    );
    const f = fakeApp(dir);
    const plugin = navWarnings(f.app as never);
    const get = routesOf(plugin);
    const put = sourceSwitchOf(plugin);
    const saved = { notifications: { alertDistanceNm: 2 } };
    plugin.start(saved, () => undefined);
    const shown = () => {
      const body = get("/v1/warnings").body as {
        warnings: unknown[];
        coverage: { sourceId: string; state: string }[];
      };
      return [body.warnings.length, body.coverage[0]?.state];
    };
    expect(shown()).toEqual([0, "off"]);
    expect((await put("traficom", true)).status).toBe(200);
    await settle();
    expect(shown()).toEqual([11, "current"]);
    expect(f.saved).toEqual([{ ...saved, sources: { baltic: { traficom: { enabled: true } } } }]);
    // Off: not read, not shown; the store keeps what it held (plan §6.5).
    expect((await put("traficom", false)).status).toBe(200);
    expect(shown()).toEqual([0, "off"]);
    // On again with the service down: the warnings held are shown at once (invariant 1).
    failing = true;
    expect((await put("traficom", true)).status).toBe(200);
    await jest.advanceTimersByTimeAsync(0);
    expect(shown()).toEqual([11, "failing"]);
    expect([await put("nope", true), f.saved.length]).toEqual([
      { status: 404, body: { error: "no source nope" } },
      3
    ]);
    plugin.stop();
    expect(await put("traficom", false)).toEqual({
      status: 503,
      body: { error: "signalk-navwarnings is not running" }
    });
  });

  test("switching one source reads only that one, and leaves the alerts and the service as they are", async () => {
    const asked: string[] = [];
    const answer = traficomFetch();
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const { host } = new URL(String(input));
      asked.push(host);
      return host === "julkinen.traficom.fi"
        ? answer(input, init)
        : new Response("", { status: 503 });
    }) as typeof fetch;
    const f = fakeApp(dir);
    f.server.position = BOAT.at1643;
    const plugin = navWarnings(f.app as never);
    const put = sourceSwitchOf(plugin);
    plugin.start(config, () => undefined);
    await settle();
    const alerts = () =>
      f.deltas
        .flatMap((d) => d.values)
        .filter((v) => v.path.startsWith("notifications."))
        .map((v) => (v.value as { state?: string } | null)?.state ?? null);
    const g = globalThis as { [WARNINGS_SERVICE]?: NavWarningsApiV1 };
    const api = g[WARNINGS_SERVICE];
    let told = 0;
    api?.onChange(() => {
      told += 1;
    });
    expect(alerts()).toEqual(["warn"]);
    asked.length = 0;
    expect((await put("ukho-rnw", true)).status).toBe(200);
    expect(told).toBeGreaterThan(0);
    await jest.advanceTimersByTimeAsync(0);
    expect((await put("ukho-rnw", false)).status).toBe(200);
    await jest.advanceTimersByTimeAsync(0);
    expect([asked, alerts(), g[WARNINGS_SERVICE] === api]).toEqual([
      ["msi.admiralty.co.uk"],
      ["warn"],
      true
    ]);
    expect((await put("traficom", false)).status).toBe(200);
    const last = f.deltas.at(-1)?.values.at(-1)?.value as { state: string; message: string };
    expect([last.state, last.message]).toEqual([
      "normal",
      expect.stringContaining("no source that is read reports it")
    ]);
    asked.length = 0;
    await jest.advanceTimersByTimeAsync(2 * 3_600_000);
    expect(asked).toEqual([]);
    plugin.stop();
  });

  test("switches made together are saved one after another, so each keeps the other's", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    // The server saves later, as a file write does.
    const pending: (() => void)[] = [];
    f.app.savePluginOptions = (c, cb) => {
      f.saved.push(c);
      pending.push(() => cb(null));
    };
    const plugin = navWarnings(f.app as never);
    const put = sourceSwitchOf(plugin);
    plugin.start({}, () => undefined);
    const both = Promise.all([put("traficom", true), put("niord-dk", true)]);
    for (let i = 0; i < 20 && pending.length < 2; i++) {
      await jest.advanceTimersByTimeAsync(0);
      pending.shift()?.();
    }
    const answers = await both;
    plugin.stop();
    expect([answers.map((a) => a.status), f.saved.at(-1)]).toEqual([
      [200, 200],
      { sources: { baltic: { traficom: { enabled: true }, "niord-dk": { enabled: true } } } }
    ]);
  });

  test("a switch saved while the plugin restarts leaves the restarted settings and says so", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const pending: (() => void)[] = [];
    f.app.savePluginOptions = (c, cb) => {
      f.saved.push(c);
      pending.push(() => cb(null));
    };
    const plugin = navWarnings(f.app as never);
    const get = routesOf(plugin);
    const put = sourceSwitchOf(plugin);
    plugin.start({}, () => undefined);
    const asked = put("traficom", true);
    await jest.advanceTimersByTimeAsync(0);
    // The server restarts the plugin with settings of its own before the save ends.
    plugin.stop();
    plugin.start({ sources: { "niord-dk": { enabled: true } } }, () => undefined);
    pending.shift()?.();
    const answer = await asked;
    const states = (
      get("/v1/sources").body as { sources: { sourceId: string; state: string }[] }
    ).sources
      .filter((s) => s.state !== "off")
      .map((s) => s.sourceId);
    plugin.stop();
    expect([answer.status, states]).toEqual([409, ["niord-dk"]]);
  });

  test("settings an earlier version saved are moved under their sea regions at start, and the source stays read", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const plugin = navWarnings(f.app as never);
    const get = routesOf(plugin);
    plugin.start({ notifications: { alertDistanceNm: 2 }, ...config }, () => undefined);
    await settle();
    const read = (
      get("/v1/sources").body as { sources: { sourceId: string; state: string }[] }
    ).sources
      .filter((s) => s.state !== "off")
      .map((s) => [s.sourceId, s.state]);
    // Started again with what was saved: nothing is left to move.
    plugin.start(f.saved[0] as object, () => undefined);
    await jest.advanceTimersByTimeAsync(0);
    plugin.stop();
    expect([read, f.saved, f.errors]).toEqual([
      [["traficom", "current"]],
      [
        {
          notifications: { alertDistanceNm: 2 },
          sources: { baltic: { traficom: { enabled: true } } }
        }
      ],
      []
    ]);
  });

  test("a move of the settings that cannot be saved is a plugin problem until a switch saves them", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    let refuse = true;
    f.app.savePluginOptions = (c, cb) => {
      f.saved.push(c);
      cb(refuse ? new Error("read-only file system") : null);
    };
    const plugin = navWarnings(f.app as never);
    const put = sourceSwitchOf(plugin);
    // No source is read, so nothing but the failed save can change the status.
    plugin.start({ sources: { traficom: { enabled: false } } }, () => undefined);
    await jest.advanceTimersByTimeAsync(0);
    const refused = f.statuses.at(-1);
    refuse = false;
    expect((await put("traficom", true)).status).toBe(200);
    await settle();
    plugin.stop();
    expect([refused, f.statuses.at(-1)?.includes("sea regions"), f.saved.at(-1)]).toEqual([
      expect.stringContaining(
        "; the source settings could not be moved under their sea regions (read-only file system): the settings form may show a source as off that is read"
      ),
      false,
      { sources: { baltic: { traficom: { enabled: true } } } }
    ]);
  });

  test("a move of the settings is not saved over the settings of a start that came before its turn", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const pending: (() => void)[] = [];
    f.app.savePluginOptions = (c, cb) => {
      f.saved.push(c);
      pending.push(() => cb(null));
    };
    const plugin = navWarnings(f.app as never);
    const put = sourceSwitchOf(plugin);
    plugin.start({}, () => undefined);
    // A switch is being saved when the plugin starts with settings an earlier version saved.
    const asked = put("niord-dk", true);
    await jest.advanceTimersByTimeAsync(0);
    plugin.start(config, () => undefined);
    plugin.start({ sources: { baltic: { traficom: { enabled: false } } } }, () => undefined);
    pending.shift()?.();
    await asked;
    await jest.advanceTimersByTimeAsync(0);
    plugin.stop();
    expect(f.saved).toEqual([{ sources: { baltic: { "niord-dk": { enabled: true } } } }]);
  });

  test("a move of the settings that fails after a later start is not that start's problem", async () => {
    const f = fakeApp(dir);
    const pending: ((err: Error | null) => void)[] = [];
    f.app.savePluginOptions = (c, cb) => {
      f.saved.push(c);
      pending.push(cb);
    };
    const plugin = navWarnings(f.app as never);
    // No source is read, so nothing but the failed save could change the status.
    plugin.start({ sources: { traficom: { enabled: false } } }, () => undefined);
    await jest.advanceTimersByTimeAsync(0);
    plugin.start({ sources: { baltic: { traficom: { enabled: false } } } }, () => undefined);
    pending.shift()?.(new Error("read-only file system"));
    await jest.advanceTimersByTimeAsync(60_000);
    plugin.stop();
    expect([f.saved.length, f.statuses.some((s) => s.includes("sea regions"))]).toEqual([1, false]);
  });

  test("invariants 1 and 2: a failing source is a plugin error and its warnings stay", async () => {
    let failing = false;
    globalThis.fetch = traficomFetch(() =>
      failing ? new Response("down", { status: 502 }) : undefined
    );
    const f = fakeApp(dir);
    const plugin = navWarnings(f.app as never);
    const get = routesOf(plugin);
    plugin.start(config, () => undefined);
    await settle();
    failing = true;
    await jest.advanceTimersByTimeAsync(17 * 60_000);
    expect(f.errors.at(-1)).toBe(
      "Traficom FAILING (HTTP 502 from navigational_warnings_p): 11 in force, " +
        `last complete read 2026-12-06 10:05Z${OTHERS_OFF}`
    );
    const body = get("/v1/warnings").body as { warnings: unknown[]; coverage: object[] };
    expect(body.warnings).toHaveLength(11);
    expect(body.coverage).toMatchObject([
      { state: "failing" },
      ...OTHERS.map(() => ({ state: "off" }))
    ]);
    plugin.stop();
  });

  test("a restart without the network shows the stored warnings and a source that is not current", async () => {
    globalThis.fetch = traficomFetch();
    const first = navWarnings(fakeApp(dir).app as never);
    first.start(config, () => undefined);
    await settle();
    first.stop();

    globalThis.fetch = (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
    jest.setSystemTime(Date.UTC(2026, 11, 7, 10, 5, 0));
    const f = fakeApp(dir);
    const second = navWarnings(f.app as never);
    second.start(config, () => undefined);
    expect(f.statuses[0]).toBe(
      "Traficom STALE (no complete read since 2026-12-06T10:05:00.000Z): 11 in force, " +
        `last complete read 2026-12-06 10:05Z${OTHERS_OFF}`
    );
    await settle();
    expect(f.errors.at(-1)).toContain("Traficom FAILING (navigational_warnings_p: fetch failed)");
    expect(
      (routesOf(second)("/v1/warnings").body as { warnings: unknown[] }).warnings
    ).toHaveLength(11);
    second.stop();
  });

  test("invariant 6: a restart credits stored reports as the source now does", async () => {
    globalThis.fetch = traficomFetch();
    const first = navWarnings(fakeApp(dir).app as never);
    first.start(config, () => undefined);
    await settle();
    first.stop();
    // As an earlier version, with another attribution and licence, stored it.
    const db = new DatabaseSync(path.join(dir, "warnings.sqlite"));
    const older = db
      .prepare("UPDATE warning SET json = replace(replace(json, ?, ?), ?, ?)")
      .run(
        '"attribution":"Finnish Transport and Communications Agency Traficom"',
        '"attribution":"Older name"',
        '"licence":"CC BY 4.0"',
        '"licence":"older terms"'
      );
    db.close();
    expect(older.changes).toBe(11);

    globalThis.fetch = (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
    const second = navWarnings(fakeApp(dir).app as never);
    second.start(config, () => undefined);
    const { warnings } = routesOf(second)("/v1/warnings").body as {
      warnings: { reports: { attribution: string; licence: string }[] }[];
    };
    const credits = new Set(
      warnings.flatMap((w) => w.reports.map((r) => `${r.attribution} | ${r.licence}`))
    );
    expect(warnings).toHaveLength(11);
    expect([...credits]).toEqual([
      "Finnish Transport and Communications Agency Traficom | CC BY 4.0"
    ]);
    await settle();
    second.stop();
  });

  test("a restart of the plugin keeps what was just read", async () => {
    let failing = false;
    globalThis.fetch = traficomFetch(() =>
      failing ? new Response("down", { status: 502 }) : undefined
    );
    const f = fakeApp(dir);
    const plugin = navWarnings(f.app as never);
    const get = routesOf(plugin);
    plugin.start(config, () => undefined);
    const deadline = process.hrtime.bigint() + 5_000_000_000n;
    while (!f.statuses.at(-1)?.includes("11 in force") && process.hrtime.bigint() < deadline) {
      await jest.advanceTimersByTimeAsync(0);
    }
    failing = true;
    plugin.stop();
    plugin.start(config, () => undefined);
    await settle((file) => file.sources.some((s) => s.consecutiveFailures === 1));
    expect((get("/v1/warnings").body as { warnings: unknown[] }).warnings).toHaveLength(11);
    expect(f.errors.at(-1)).toContain("Traficom FAILING (HTTP 502");
    plugin.stop();
    expect(storedFile()?.warnings).toHaveLength(11);
    expect(fs.readdirSync(dir)).toEqual(["warnings.sqlite"]);
  });

  test.each([
    ["is stored at the stop", false],
    ["is logged when that fails too", true]
  ])("plan §6.4: what a save that failed left %s", async (_, still) => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    const saves = failingSaves();
    try {
      await jest.advanceTimersByTimeAsync(17 * 60_000);
      expect(f.statuses.at(-1)).toContain("warnings not stored: disk full");
      if (!still) {
        saves.mockRestore();
      }
      plugin.stop();
    } finally {
      saves.mockRestore();
    }
    expect(f.logged).toEqual(still ? ["warnings not stored: disk full"] : []);
    expect(storedFile()?.sources[0]?.lastCompleteRead).toMatch(
      still ? /^2026-12-06T10:05/ : /^2026-12-06T10:2/
    );
  });

  test("a removal that failed at the last end is made at the stop", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const deltaCache = withDeltaCache(f);
    const { removeSource } = deltaCache;
    f.server.position = BOAT.at1643;
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    deltaCache.removeSource = () => {
      throw new Error("no cache");
    };
    f.server.position = BOAT.clear;
    await jest.advanceTimersByTimeAsync(5_000);
    expect(f.deltas.slice(1).map((d) => d.values.map(stateOf))).toEqual([["warn"], ["normal"]]);
    expect(f.logged).toEqual(["notifications: no cache"]);
    deltaCache.removeSource = removeSource;
    plugin.stop();
    expect(f.deltas.slice(3)).toEqual([{ id: "evict", version: PLUGIN_ID, values: [] }]);
  });

  test("invariant 2: a save that fails stays in the status until a save succeeds", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    const saves = failingSaves();
    try {
      await jest.advanceTimersByTimeAsync(17 * 60_000);
      const since = f.statuses.length - 1;
      await jest.advanceTimersByTimeAsync(17 * 60_000);
      expect(f.statuses.length).toBeGreaterThan(since + 1);
      expect(f.statuses.slice(since).filter((s) => !s.includes("warnings not stored"))).toEqual([]);
    } finally {
      saves.mockRestore();
    }
    await jest.advanceTimersByTimeAsync(17 * 60_000);
    expect(f.statuses.at(-1)).toMatch(
      /^Traficom: 11 in force, read 2026-12-06 10:\d\dZ; \d+ sources off/
    );
    expect(f.statuses.at(-1)).not.toContain("not stored");
    plugin.stop();
  });

  test.each(["warnings.json", "warnings.sqlite"])("a damaged %s is named in the status", (name) => {
    fs.writeFileSync(path.join(dir, name), "{".repeat(5_000));
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    expect(f.statuses[0]).toMatch(/; stored warnings not used: /);
    plugin.stop();
    // The store is kept across a restart of the plugin; the load is not repeated or reported again.
    plugin.start(config, () => undefined);
    expect(f.statuses.at(-1)).not.toContain("stored warnings");
    plugin.stop();
  });

  test("plan §8.1: the warnings service is published while the plugin runs and removed at stop", async () => {
    globalThis.fetch = traficomFetch();
    const g = globalThis as unknown as Record<symbol, NavWarningsApiV1 | undefined>;
    const f = fakeApp(dir);
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    const api = g[WARNINGS_SERVICE];
    expect(api?.version).toBe(1);
    let heard = 0;
    api?.onChange(() => {
      heard += 1;
    });
    await settle();
    expect(heard).toBeGreaterThan(0);
    // Finnish waters, where the recorded Traficom warnings lie.
    const finland = {
      type: "Polygon" as const,
      coordinates: [
        [
          [19, 59],
          [31, 59],
          [31, 66],
          [19, 66],
          [19, 59]
        ] as [number, number][]
      ]
    };
    const now = new Date();
    const answer = api?.query(finland, now, new Date(now.getTime() + 3_600_000));
    expect(answer?.warnings).toHaveLength(11);
    expect(answer?.coverage.map((c) => c.sourceId)).toEqual(ADAPTERS.map((a) => a.descriptor.id));
    expect(answer?.notice).toBe(NOT_A_SUBSTITUTE);
    const before = heard;
    plugin.stop();
    expect(g[WARNINGS_SERVICE]).toBeUndefined();
    expect(heard).toBe(before + 1);
    expect(() => api?.query(finland, now, now)).toThrow(/stopped/);
    plugin.start(config, () => undefined);
    expect(g[WARNINGS_SERVICE]).not.toBe(api);
    expect(g[WARNINGS_SERVICE]?.version).toBe(1);
    plugin.stop();
    expect(g[WARNINGS_SERVICE]).toBeUndefined();
  });

  test("stop cancels the poll and the clock; start again replaces the running instance", async () => {
    let fetches = 0;
    globalThis.fetch = traficomFetch(() => {
      fetches += 1;
      return undefined;
    });
    const f = fakeApp(dir);
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    plugin.start(config, () => undefined);
    await settle();
    plugin.stop();
    const after = fetches;
    const statuses = f.statuses.length;
    await jest.advanceTimersByTimeAsync(3 * 60 * 60_000);
    expect(fetches).toBe(after);
    expect(f.statuses).toHaveLength(statuses);
    expect(jest.getTimerCount()).toBe(0);
  });

  test("plan §7.1: the warnings in force are read-only notes and regions, never sent as values", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    f.server.position = { latitude: 60.1, longitude: 24.9 };
    const plugin = navWarnings(f.app as never);
    const get = routesOf(plugin);
    plugin.start(config, () => undefined);
    expect(f.providers.map((p) => p.type)).toEqual(["notes", "regions", "plotterExtensions"]);
    const [notes, regions] = f.providers;
    await expect(notes?.methods.listResources({})).resolves.toEqual({});
    expect(f.deltas).toEqual([]);
    await settle();

    const warnings = (get("/v1/warnings").body as { warnings: { geometry: unknown[] }[] }).warnings;
    const listed = {
      ...(await notes?.methods.listResources({})),
      ...(await regions?.methods.listResources({}))
    };
    // The recorded read has points and polygons only, so each shape is one resource.
    expect(Object.keys(listed)).toHaveLength(warnings.flatMap((w) => w.geometry).length);
    expect(Object.keys(listed).length).toBeGreaterThanOrEqual(11);
    expect(Object.values(listed).map((r) => JSON.stringify(r).includes(NOT_A_SUBSTITUTE))).toEqual(
      Object.keys(listed).map(() => true)
    );
    // The server keeps every value it is sent: warnings in its data tree would stay there.
    expect(sentPaths(f).filter((p) => !p.startsWith("notifications."))).toEqual([]);
    // The vessel is off Helsinki: a distance alone is measured from it.
    const near = await notes?.methods.listResources({ distance: 100 });
    expect(Object.keys(near ?? {})).toEqual([]);

    await jest.advanceTimersByTimeAsync(16 * 60_000);
    plugin.stop();
    expect(sentPaths(f).filter((p) => !p.startsWith("notifications."))).toEqual([]);
  });

  test("stop leaves the providers refusing, and each start registers them again", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    plugin.stop();
    await expect(f.providers[0]?.methods.listResources({})).rejects.toThrow(
      "signalk-navwarnings is not running; no warnings were checked"
    );
    plugin.stop();

    // The server drops a plugin's providers at stop, so each start registers them again.
    plugin.start(config, () => undefined);
    expect(f.providers.map((p) => p.type)).toEqual([
      "notes",
      "regions",
      "plotterExtensions",
      "notes",
      "regions",
      "plotterExtensions"
    ]);
    await expect(f.providers[3]?.methods.listResources({})).resolves.not.toEqual({});
    plugin.stop();
    expect(sentPaths(f)).toEqual([]);
  });

  test("plan §7.1: at start, what the server still holds from an earlier run is removed, not nulled", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    withDeltaCache(f);
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    expect(f.deltas).toEqual([{ id: "evict", version: PLUGIN_ID, values: [] }]);
    await settle();
    plugin.stop();
    // The boat is far from every warning: nothing was raised, so nothing was sent or removed.
    expect(f.deltas).toHaveLength(1);
  });

  test("plan §7.2: an ended notification is removed with its path, not left in the server", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    withDeltaCache(f);
    f.server.position = BOAT.at1643;
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    const path = sentPaths(f)[0] ?? "";
    expect(path).toMatch(/^notifications\.navigation\.navWarnings\./);
    plugin.stop();
    // Clients are told it ended, then the server drops the value; nothing is raised again.
    expect(f.deltas.map((d) => [d.id, d.values.map(stateOf)])).toEqual([
      ["evict", []],
      [PLUGIN_ID, ["warn"]],
      [PLUGIN_ID, ["normal"]],
      ["evict", []]
    ]);
  });

  test("plan §7.2: a notification that the server loses is sent again until it arrives, and then no more", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const { server } = f;
    withDeltaCache(f);
    Object.assign(server, { position: BOAT.at1643, loses: true });
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    server.loses = false;
    await jest.advanceTimersByTimeAsync(130_000);
    expect(sentStates(f)).toEqual(["warn", "warn"]);
    expect([...server.tree.values()].map(stateOf)).toEqual(["warn"]);
    plugin.stop();
  });

  test.each([
    ["keeps the values it was sent", false],
    ["can remove them", true]
  ])("plan §7.2: an end is sent again that is lost in a server that %s", async (_, removes) => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const { server } = f;
    if (removes) {
      withDeltaCache(f);
    }
    server.position = BOAT.at1643;
    const shown = () => [...server.tree.values()].map(stateOf);
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    Object.assign(server, { position: BOAT.clear, loses: true });
    await jest.advanceTimersByTimeAsync(1_000);
    // A server that can remove it shows it no more, also before the end arrives.
    expect(shown()).toEqual(removes ? [] : ["warn"]);
    await jest.advanceTimersByTimeAsync(1_000);
    server.loses = false;
    await jest.advanceTimersByTimeAsync(130_000);
    expect(sentStates(f)).toEqual(["warn", "normal", "normal", "normal"]);
    expect(shown()).toEqual(removes ? [] : ["normal"]);
    plugin.stop();
  });

  test.each([
    ["ends the one of a warning left behind", BOAT.clear, "normal"],
    ["gives way to the one of a warning the boat is still at", BOAT.at1643, "warn"]
  ])("plan §7.2: an end lost at a stop %s after the next start", async (_, position, last) => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const { server } = f;
    server.position = BOAT.at1643;
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    server.loses = true;
    plugin.stop();
    Object.assign(server, { position, loses: false });
    plugin.start(config, () => undefined);
    await jest.advanceTimersByTimeAsync(130_000);
    expect(sentStates(f)).toEqual(["warn", "normal", "normal", last]);
    expect([...server.tree.values()].map(stateOf)).toEqual([last]);
    plugin.stop();
  });

  test("plan §7.2: a data tree that cannot be read keeps no notification back", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    f.server.position = BOAT.at1643;
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    Object.assign(f.server, { position: BOAT.at1647, readable: false });
    await jest.advanceTimersByTimeAsync(2_000);
    // One evaluation raises the second and ends the first, and the next sends each again.
    const states = [["warn"], ["warn", "normal"], ["normal"], ["warn"]];
    expect(f.deltas.map((d) => d.values.map(stateOf))).toEqual(states);
    expect(f.logged[0]).toBe("notifications: no tree");
    f.server.readable = true;
    await jest.advanceTimersByTimeAsync(130_000);
    expect(f.deltas).toHaveLength(states.length);
    expect([...f.server.tree.values()].map(stateOf)).toEqual(["normal", "warn"]);
    plugin.stop();
  });

  test("invariant 2: a server that takes no resource provider is named in the status", () => {
    const f = fakeApp(dir);
    f.app.registerResourceProvider = () => {
      throw new Error("no Resources API");
    };
    const plugin = navWarnings(f.app as never);
    plugin.start({}, () => undefined);
    expect(f.statuses.at(-1)).toContain("warnings are not on the chart: no Resources API");
    plugin.stop();
    f.app.registerResourceProvider = () => 0;
    plugin.start({}, () => undefined);
    expect(f.statuses.at(-1)).not.toContain("not on the chart");
    plugin.stop();
  });

  test("plan §7.2: a boat at a warning raises a notification on the plugin's own path, cleared at stop", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    f.server.position = BOAT.at1643;
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    const notifications = () =>
      f.deltas.flatMap((d) => d.values).filter((v) => v.path.startsWith("notifications."));
    const raised = notifications();
    expect(raised).toHaveLength(1);
    expect(raised[0]?.path).toMatch(/^notifications\.navigation\.navWarnings\./);
    expect(raised[0]?.value).toMatchObject({ state: "warn", method: ["visual", "sound"] });
    expect(f.statuses.at(-1)).toBe(`Traficom: 11 in force, read 2026-12-06 10:05Z${OTHERS_OFF}`);
    plugin.stop();
    expect(notifications().slice(1)).toEqual([endOf(raised[0])]);
  });

  test("plan §6.5: a source switched off is held and not shown, and shows again when switched on", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    f.server.position = BOAT.at1643;
    const plugin = navWarnings(f.app as never);
    const get = routesOf(plugin);
    const service = () =>
      (globalThis as { [WARNINGS_SERVICE]?: NavWarningsApiV1 })[WARNINGS_SERVICE]?.query(
        // Finnish waters, where the recorded Traficom warnings lie.
        {
          type: "Polygon",
          coordinates: [
            [
              [19, 59],
              [31, 59],
              [31, 66],
              [19, 66],
              [19, 59]
            ]
          ]
        },
        new Date(),
        new Date(Date.now() + 86_400_000)
      );
    const resources = async (): Promise<string[]> => {
      const latest = (type: string) => [...f.providers].reverse().find((p) => p.type === type);
      const [notes, regions] = [latest("notes"), latest("regions")];
      return Object.keys({
        ...(await notes?.methods.listResources({})),
        ...(await regions?.methods.listResources({}))
      });
    };
    const alerts = () =>
      f.deltas
        .flatMap((d) => d.values)
        .filter((v) => v.path.startsWith("notifications."))
        .map(stateOf);
    const stale =
      "Traficom STALE (no complete read since 2026-12-06T10:05:00.000Z): 11 in force, " +
      `last complete read 2026-12-06 10:05Z${OTHERS_OFF}`;

    plugin.start(config, () => undefined);
    await settle();
    expect((get("/v1/warnings").body as { warnings: unknown[] }).warnings).toHaveLength(11);
    expect(service()?.warnings).toHaveLength(11);
    const shownBefore = await resources();
    expect(shownBefore.length).toBeGreaterThan(0);
    expect(alerts()).toEqual(["warn"]);
    plugin.stop();
    expect(alerts()).toEqual(["warn", "normal"]);

    // The same store, a day later, with Traficom switched off: no read of it will be made.
    jest.setSystemTime(Date.UTC(2026, 11, 7, 10, 5, 0));
    globalThis.fetch = (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
    plugin.start({ sources: { traficom: { enabled: false } } }, () => undefined);
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    const off = `${ALL_OFF}: 11 held, not shown`;
    expect(f.statuses.at(-1)).toBe(off);
    const heldNow = { sourceId: "traficom", state: "off", located: 0, unlocated: 0, held: 11 };
    const rest = get("/v1/warnings").body as { warnings: unknown[]; coverage: object[] };
    expect([rest.warnings, rest.coverage[0]]).toMatchObject([[], heldNow]);
    const answered = service();
    expect([answered?.warnings, answered?.coverage[0]]).toMatchObject([[], heldNow]);
    await expect(resources()).resolves.toEqual([]);
    expect(alerts()).toEqual(["warn", "normal"]);
    plugin.stop();
    // Invariant 1: the store still holds every warning.
    expect(storedFile()?.warnings).toHaveLength(11);

    // Switched on again without the network: the stored warnings show at once, not current.
    plugin.start(config, () => undefined);
    expect(f.statuses.at(-1)).toBe(stale);
    expect((get("/v1/warnings").body as { warnings: unknown[] }).warnings).toHaveLength(11);
    await settle();
    await expect(resources()).resolves.toEqual(shownBefore);
    expect(alerts()).toEqual(["warn", "normal", "warn"]);
    plugin.stop();
  });

  test("plan §7.2: an active route given only by its href is read from the resources API", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    const asked: unknown[] = [];
    // As signalk-server 2.38 gives it: the route's href, no waypoints.
    const app = Object.assign(f.app, {
      getCourse: async (): Promise<unknown> => ({
        activeRoute: {
          href: "/resources/routes/r1",
          name: "r",
          reverse: false,
          pointIndex: 0,
          pointTotal: 2
        }
      }),
      resourcesApi: {
        getResource: async (type: string, id: string): Promise<object> => {
          asked.push([type, id]);
          // Through warning 1643, RACON RANKIN KIVIKARI, from well clear of it.
          return {
            feature: {
              type: "Feature",
              geometry: {
                type: "LineString",
                coordinates: [
                  [26.953379, 60.0],
                  [26.953379, 60.6]
                ]
              }
            }
          };
        }
      }
    });
    const plugin = navWarnings(app as never);
    plugin.start(config, () => undefined);
    await settle();
    await jest.advanceTimersByTimeAsync(0);
    const raised = f.deltas
      .flatMap((d) => d.values)
      .filter((v) => v.path.startsWith("notifications."))
      .map((v) => (v.value as { state: string; message: string }).message);
    expect(asked).toContainEqual(["routes", "r1"]);
    expect(
      raised.filter((m) => m.startsWith("Navigational warning on the active route."))
    ).not.toEqual([]);
    plugin.stop();
  });

  test("an end that the server refused at a stop is sent again after the next start", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    f.server.position = BOAT.at1643;
    const accept = f.app.handleMessage;
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    const notifications = () =>
      f.deltas.flatMap((d) => d.values).filter((v) => v.path.startsWith("notifications."));
    const path = notifications()[0]?.path;
    expect(path).toMatch(/^notifications\.navigation\.navWarnings\./);
    f.app.handleMessage = (): never => {
      throw new Error("no delta");
    };
    plugin.stop();
    // Sent, and once more without a wait.
    expect(f.logged).toEqual(["notifications: no delta", "notifications: no delta"]);

    // The server still holds it. The boat has moved away by the next start: it is ended.
    f.app.handleMessage = accept;
    f.server.position = BOAT.clear;
    plugin.start(config, () => undefined);
    await jest.advanceTimersByTimeAsync(60_000);
    expect(notifications().slice(1)).toEqual([endOf(notifications()[0])]);
    plugin.stop();
    expect(notifications()).toHaveLength(2);
  });

  test("a restart without a vessel position raises a notification again, also when its end was refused at the stop", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    f.server.position = BOAT.at1643;
    const accept = f.app.handleMessage;
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    const notifications = () =>
      f.deltas.flatMap((d) => d.values).filter((v) => v.path.startsWith("notifications."));
    expect(notifications().map((v) => (v.value as { state: string }).state)).toEqual(["warn"]);
    f.app.handleMessage = (): never => {
      throw new Error("no delta");
    };
    plugin.stop();

    // The boat's last known position raises it once, in place of its end.
    f.app.handleMessage = accept;
    f.server.position = undefined;
    plugin.start(config, () => undefined);
    await settle();
    await jest.advanceTimersByTimeAsync(3000);
    expect(notifications()).toHaveLength(2);
    expect(notifications()[1]).toEqual(notifications()[0]);
    expect(f.statuses.at(-1)).toContain(
      "notifications use the boat's last known position: no vessel position"
    );
    plugin.stop();
    expect(notifications().slice(2)).toEqual([endOf(notifications()[1])]);
  });

  test("a delta the server refuses is logged, sent again, and does not stop the plugin", async () => {
    globalThis.fetch = traficomFetch();
    const f = fakeApp(dir);
    f.server.position = BOAT.at1643;
    const accept = f.app.handleMessage;
    f.app.handleMessage = (): never => {
      throw new Error("no delta");
    };
    const plugin = navWarnings(f.app as never);
    plugin.start(config, () => undefined);
    await settle();
    expect(f.logged).toContain("notifications: no delta");
    expect(f.deltas).toEqual([]);

    f.app.handleMessage = accept;
    await jest.advanceTimersByTimeAsync(60_000);
    expect(sentPaths(f)).toHaveLength(1);
    plugin.stop();
    expect(jest.getTimerCount()).toBe(0);
  });
});
