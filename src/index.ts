import path from "path";
import type { Plugin, ServerAPI } from "@signalk/server-api";
import { registerRoutes, type RouterLike } from "./api/routes";
import { readSettings, settingsSchema } from "./api/settings";
import { statusLine } from "./api/status";
import { NOT_A_SUBSTITUTE, PLUGIN_ID } from "./foundation/ids";
import type { WarningsAnswer } from "./foundation/model";
import { MINUTE_MS } from "./foundation/time";
import { startPolling } from "./sources/poller";
import { ADAPTERS } from "./sources/registry";
import { coverage } from "./store/coverage";
import { StateFile } from "./store/persistence";
import { WarningStore } from "./store/warning-store";

/** The store and its file. One per plugin instance, kept across stop and start, so a restart
 *  neither loads a file that a save under way is about to replace nor opens a second writer. */
interface Held {
  readonly store: WarningStore;
  /** What went wrong loading or saving, by which of the two. */
  readonly problems: Map<string, string>;
}

interface Runtime {
  answer(): WarningsAnswer;
  stop(): void;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Loads the stored warnings and saves the store after every change. */
function openStore(app: ServerAPI): Held {
  const problems = new Map<string, string>();
  const file = new StateFile(path.join(app.getDataDirPath(), "warnings.json"), Date.now, (m) => {
    problems.set("save", m);
  });
  const loaded = file.load();
  if (loaded.problem !== undefined) {
    problems.set("load", loaded.problem);
  }
  const store = new WarningStore(loaded.state, (e) => app.error(`listener: ${describe(e)}`));
  store.onChange(() => {
    problems.delete("save");
    file.save(store.snapshot());
  });
  return { store, problems };
}

/**
 * Starts one poller per enabled source and keeps the status current. With no
 * source enabled it still answers, with what the store holds and every source
 * listed as off (invariant 2).
 */
function startRuntime(app: ServerAPI, config: unknown, held: Held): Runtime {
  const { store, problems } = held;
  const sources = readSettings(config, ADAPTERS);

  const answer = (): WarningsAnswer => {
    const nowMs = Date.now();
    const warnings = store.warnings(nowMs);
    return {
      warnings,
      coverage: coverage(store.snapshot(), sources, warnings, nowMs),
      notice: NOT_A_SUBSTITUTE
    };
  };
  const showStatus = (): void => {
    const line = statusLine(answer().coverage, [...problems.values()]);
    if (line.failing) {
      app.setPluginError(line.message);
    } else {
      app.setPluginStatus(line.message);
    }
  };

  const unsubscribe = store.onChange(showStatus);
  const pollers = sources
    .filter((s) => s.enabled)
    .map((s) =>
      startPolling({
        adapter: s.adapter,
        intervalMs: s.intervalMs,
        onRead: (read) => store.apply(read, s.descriptor),
        onError: (e) => app.error(`${s.descriptor.id}: ${describe(e)}`)
      })
    );
  const ticker = setInterval(() => {
    store.tick(Date.now());
    showStatus();
  }, MINUTE_MS);
  showStatus();

  return {
    answer,
    stop: () => {
      for (const poller of pollers) {
        poller.stop();
      }
      clearInterval(ticker);
      unsubscribe();
    }
  };
}

function navWarnings(app: ServerAPI): Plugin {
  let held: Held | undefined;
  let runtime: Runtime | undefined;
  return {
    id: PLUGIN_ID,
    name: "Navigational Warnings",
    description: "Navigational warnings from official services and NAVTEX text",
    schema: () => settingsSchema(ADAPTERS),
    start: (config: unknown) => {
      runtime?.stop();
      if (held === undefined) {
        held = openStore(app);
      } else {
        // What went wrong loading the file belongs to the start that loaded it.
        held.problems.delete("load");
      }
      runtime = startRuntime(app, config, held);
    },
    stop: () => {
      runtime?.stop();
      runtime = undefined;
    },
    registerWithRouter: (router) => {
      registerRoutes(router as unknown as RouterLike, { answer: () => runtime?.answer() });
    }
  };
}

export = navWarnings;
