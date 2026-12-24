import fs from "fs";
import path from "path";
import type { Delta, Plugin, ServerAPI } from "@signalk/server-api";
import { extensionProvider, serveExtensionAssets, type AssetRouter } from "./api/plotter-extension";
import { registerRoutes, type RouterLike, type SourceSwitch } from "./api/routes";
import { registerService, warningsService } from "./api/service";
import {
  readNotificationSettings,
  readSettings,
  regrouped,
  settingsSchema,
  withSource
} from "./api/settings";
import { statusLine } from "./api/status";
import { NOT_A_SUBSTITUTE, PLUGIN_ID } from "./foundation/ids";
import type { WarningsAnswer } from "./foundation/model";
import { MINUTE_MS } from "./foundation/time";
import { warningResourceProviders } from "./publish/resource-provider";
import { vesselPosition } from "./publish/vessel";
import { Notifier, type NotificationValue } from "./publish/notifications";
import { OwnValues } from "./publish/own-values";
import { startWatch, type Watch } from "./publish/watch";
import { SourcePolls } from "./sources/polls";
import { ADAPTERS } from "./sources/registry";
import { coverage, readSources } from "./store/coverage";
import type { IsRead } from "./store/read-sources";
import { StateFile } from "./store/persistence";
import { creditedAsNow } from "./store/reduce";
import { SaveSchedule } from "./store/save-schedule";
import { WarningStore } from "./store/warning-store";

/** The store and its file. One per plugin instance, kept across stop and start, so a restart
 *  neither loads a file that a save under way is about to replace nor opens a second writer. */
interface Held {
  readonly store: WarningStore;
  /** Writes what is not on disk yet; called at stop. */
  readonly save: () => void;
  /** Resolves when no write is under way; rejects when the last one failed. */
  readonly written: () => Promise<void>;
  /** What went wrong loading or saving, by which of the two. */
  readonly problems: Map<string, string>;
  /** `refresh` shows the status again; set while the plugin runs. */
  readonly shown: { refresh: (() => void) | undefined };
  /** The notifications the plugin holds in the server's data tree. */
  readonly own: OwnValues;
  /** What notifications were sent. Kept across stop and start, so that the next start ends or
   *  sends again what a removal that failed at stop may have left. */
  readonly notifier: Notifier;
}

interface Runtime {
  answer(): WarningsAnswer;
  /** Reads with these settings' sources from now on; the other sources go on as they are. */
  setSources(config: unknown): void;
  stop(): void;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** What ends a notification at a stop: what signalk-server 2.38.2 makes of a `null`. A new one each
 *  time, since the server changes it. */
const over = (): NotificationValue => ({ state: "normal", method: [], message: "" });

/** Loads the stored warnings and saves the store as it changes (plan §6.4). */
function openStore(app: ServerAPI): Held {
  const problems = new Map<string, string>();
  const shown: Held["shown"] = { refresh: undefined };
  // A failed save stays in the status until a save succeeds, and the status follows
  // the result of each write, not the request for one.
  const saved = (problem: string | undefined): void => {
    schedule.result(problem === undefined);
    if (problem === problems.get("save")) {
      return;
    }
    if (problem === undefined) {
      problems.delete("save");
    } else {
      problems.set("save", problem);
    }
    shown.refresh?.();
  };
  const file = new StateFile(path.join(app.getDataDirPath(), "warnings.json"), Date.now, saved);
  const loaded = file.load();
  if (loaded.problem !== undefined) {
    problems.set("load", loaded.problem);
  }
  const restored = creditedAsNow(
    loaded.state,
    ADAPTERS.map((a) => a.descriptor)
  );
  const store = new WarningStore(restored, (e) => app.error(`listener: ${describe(e)}`));
  const schedule = new SaveSchedule(loaded.state, (state) => file.save(state));
  store.onChange(() => schedule.changed(store.snapshot()));
  /** Whether the server shows this plugin's notification at `path` raised; `undefined` when it shows
   *  nothing there, or cannot say. */
  const isRaised = (path: string): boolean | undefined => {
    try {
      const at = app.getSelfPath(path) as
        { $source?: string; value?: { state?: string } | null } | undefined;
      return at?.value === undefined
        ? undefined
        : at.$source === PLUGIN_ID && (at.value?.state ?? "normal") !== "normal";
    } catch (e) {
      app.error(`notifications: ${describe(e)}`);
      return undefined;
    }
  };
  // Warning notes and regions are served by the providers only, never sent as deltas: the
  // server would keep each one in its data tree, and a withdrawn one as `null` (plan §7.1).
  const own = new OwnValues(
    app,
    (values) => {
      // For a `null` the server ends the notification it holds, also when the delta is then lost, so
      // the loss would not show.
      const sent = values.map(({ path: to, value }) => ({ path: to, value: value ?? over() }));
      app.handleMessage(PLUGIN_ID, { updates: [{ values: sent }] } as unknown as Partial<Delta>);
    },
    (e) => app.error(`own values: ${describe(e)}`),
    isRaised
  );
  // A server that keeps its values across a restart still holds what an earlier run sent:
  // notes, regions and notifications that ended since. They are removed, not overwritten.
  own.removeAll();
  const notifier = new Notifier(
    (values) => own.update(values),
    () => own.sendAgain()
  );
  const written = async (): Promise<void> => {
    await file.idle();
    const problem = problems.get("save");
    if (problem !== undefined) {
      throw new Error(problem);
    }
  };
  return {
    store,
    save: () => schedule.flush(),
    written,
    problems,
    shown,
    own,
    notifier
  };
}

/**
 * Registers the read-only `notes` and `regions` providers (plan §7.1). The
 * server removes them when the plugin stops, so every start registers them
 * again. A server that does not take them is named in the status: the warnings
 * are then in the status and the REST API but not on the chart (invariant 2).
 */
function registerResources(
  app: ServerAPI,
  problems: Map<string, string>,
  answer: () => WarningsAnswer | undefined
): void {
  problems.delete("resources");
  const host = {
    answer,
    vessel: () => vesselPosition(app.getSelfPath("navigation.position"))
  };
  try {
    for (const provider of warningResourceProviders(host)) {
      app.registerResourceProvider(provider);
    }
  } catch (e) {
    problems.set("resources", `warnings are not on the chart: ${describe(e)}`);
  }
  registerExtension(app, () => answer() !== undefined);
}

/** The package version, which the plotter extension's manifest gives. */
function packageVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
    return typeof pkg?.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

/**
 * The plotter extension (plan §7.4): its manifest while the plugin runs, and its
 * pages. A server without either still has the warnings as notes and regions;
 * a chart plotter then shows an area only once the user selects it.
 */
function registerExtension(app: ServerAPI, running: () => boolean): void {
  const router = app as unknown as Partial<AssetRouter>;
  try {
    if (typeof router.get === "function") {
      serveExtensionAssets(router as AssetRouter, path.join(__dirname, "..", "public"));
    }
    app.registerResourceProvider(extensionProvider(packageVersion(), running));
  } catch (e) {
    app.error(`plotter extension: ${describe(e)}`);
  }
}

/**
 * Raises and clears the warning notifications (plan §7.2). What keeps them
 * from being whole, such as no vessel position, is in the status.
 */
function startNotifications(
  app: ServerAPI,
  config: unknown,
  held: Held,
  isRead: () => IsRead
): Watch {
  const { store, problems } = held;
  const resources = (app as Partial<ServerAPI>).resourcesApi;
  return startWatch(
    {
      warnings: (nowMs) => store.warnings(nowMs, isRead()),
      read: (p) => app.getSelfPath(p),
      course: typeof app.getCourse === "function" ? () => app.getCourse() : undefined,
      route:
        typeof resources?.getResource === "function"
          ? (id) => resources.getResource("routes", id)
          : undefined,
      send: (values) => held.own.update(values),
      problem: (text) => {
        const before = problems.get("notifications");
        if (text === before) {
          return;
        }
        if (text === undefined) {
          problems.delete("notifications");
        } else {
          problems.set("notifications", text);
        }
        held.shown.refresh?.();
      },
      onError: (e) => app.error(`notifications: ${describe(e)}`),
      now: Date.now,
      settings: readNotificationSettings(config)
    },
    held.notifier
  );
}

/**
 * Publishes the warnings service v1 for signalk-underkeel and
 * signalk-route-planner (plan §8.1). The returned function removes it, then
 * tells its listeners, so that one that looks it up again finds it gone.
 */
function startService(
  app: ServerAPI,
  answer: () => WarningsAnswer,
  onChange: (listener: () => void) => () => void
): () => void {
  const service = warningsService({
    answer,
    onStoreChange: onChange,
    onError: (e) => app.error(`warnings service listener: ${describe(e)}`)
  });
  const unregister = registerService(service.api);
  return () => {
    unregister();
    service.stop();
  };
}

/**
 * Starts one poller per enabled source and keeps the status current. With no
 * source enabled it still answers, with no warnings and every source listed as
 * off (invariant 2).
 */
function startRuntime(app: ServerAPI, config: unknown, held: Held): Runtime {
  const { store, problems } = held;
  // What ended a day ago or more goes now, with its notices: the day may have passed while the
  // plugin was stopped (plan §6.3).
  store.tick(Date.now());
  let sources = readSettings(config, ADAPTERS);
  // What is shown comes from the sources that are read (plan §6.5); the store keeps the rest.
  let isRead = readSources(sources);

  const answer = (): WarningsAnswer => {
    const nowMs = Date.now();
    const warnings = store.warnings(nowMs, isRead);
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

  const watch = startNotifications(app, config, held, () => isRead);
  const changed = (): void => {
    held.notifier.forgetAllBut(store.snapshot().warnings);
    showStatus();
    watch.evaluate();
  };

  const unsubscribe = store.onChange(changed);
  held.shown.refresh = showStatus;
  const polls = new SourcePolls(
    (read, source) => store.apply(read, source),
    (e, source) => app.error(`${source.id}: ${describe(e)}`)
  );
  polls.set(sources.filter((s) => s.enabled));
  // A warning also leaves the chart when its end time passes, with no change to the store.
  const ticker = setInterval(() => {
    store.tick(Date.now());
    changed();
  }, MINUTE_MS);
  changed();
  /** Tells the service's listeners of a switched source: the answer changes with no store change. */
  const switched = new Set<() => void>();
  const stopService = startService(app, answer, (listener) => {
    const off = store.onChange(listener);
    switched.add(listener);
    return () => {
      off();
      switched.delete(listener);
    };
  });

  return {
    answer,
    setSources: (next) => {
      sources = readSettings(next, ADAPTERS);
      isRead = readSources(sources);
      polls.set(sources.filter((s) => s.enabled));
      changed();
      for (const listener of [...switched]) {
        listener();
      }
    },
    stop: () => {
      stopService();
      polls.stop();
      clearInterval(ticker);
      unsubscribe();
      held.shown.refresh = undefined;
      watch.stop();
      held.own.removeAll();
      held.save();
    }
  };
}

/**
 * What the server waits for after a stop: before it exits the last write (plan §6.4), and before it
 * starts the plugin again nothing, since a disk that hangs would keep the plugin off. A write that
 * fails then is logged: a plugin that is stopped shows no status of its own.
 */
function lastWrite(
  app: ServerAPI,
  held: Held | undefined,
  reason: string | undefined
): Promise<void> | undefined {
  const written = held?.written();
  if (reason === "shutdown") {
    return written;
  }
  written?.catch((e: unknown) => app.error(describe(e)));
  return undefined;
}

/** Saves the plugin's settings; rejects when the server cannot. */
function saveOptions(app: ServerAPI, config: object): Promise<void> {
  return new Promise((resolve, reject) => {
    app.savePluginOptions(config, (err) => (err ? reject(err) : resolve()));
  });
}

/**
 * Saves settings moved under their sea regions. Until they are saved, the settings form may show a
 * source as off that is read, so a failure is a plugin problem; one that ends after a start or a
 * stop belongs to settings no longer in use.
 */
async function saveMoved(
  app: ServerAPI,
  moved: object,
  held: Held,
  current: () => boolean
): Promise<void> {
  try {
    await saveOptions(app, moved);
  } catch (e) {
    if (!current()) {
      return;
    }
    held.problems.set(
      "settings",
      `the source settings could not be moved under their sea regions (${describe(e)}): the settings form may show a source as off that is read`
    );
    held.shown.refresh?.();
  }
}

function navWarnings(app: ServerAPI): Plugin {
  let held: Held | undefined;
  let runtime: Runtime | undefined;
  let config: unknown;
  /** Advanced by every start and stop, so a switch saved across one does not undo it. */
  let lifecycle = 0;
  /** The switches, one at a time: each builds its settings from those the one before saved. */
  let switches: Promise<unknown> = Promise.resolve();

  /** Plan §7.4: a source switched from the warnings panel. The store is kept, so a source
   *  switched off and on again shows what it held at once. */
  function setSource(id: string, enabled: boolean): Promise<SourceSwitch> {
    const done = switches.then(() => switchSource(id, enabled));
    // A switch that fails does not hold up the next.
    switches = done.catch(() => undefined);
    return done;
  }

  /** In turn with the switches; a start or stop before its turn has settings of its own. */
  function saveRegrouped(moved: object, to: Held): void {
    const at = lifecycle;
    const current = (): boolean => lifecycle === at;
    switches = switches.then(() => (current() ? saveMoved(app, moved, to, current) : undefined));
  }

  async function switchSource(id: string, enabled: boolean): Promise<SourceSwitch> {
    const adapter = ADAPTERS.find((a) => a.descriptor.id === id);
    if (adapter === undefined) {
      return { ok: false, status: 404, error: `no source ${id}` };
    }
    if (held === undefined || runtime === undefined) {
      return { ok: false, status: 503, error: `${PLUGIN_ID} is not running` };
    }
    const at = lifecycle;
    const next = withSource(config, adapter.descriptor, enabled);
    try {
      await saveOptions(app, next);
    } catch (e) {
      return { ok: false, status: 500, error: `the settings could not be saved: ${describe(e)}` };
    }
    // The settings saved are those of this start, moved under their regions.
    held.problems.delete("settings");
    if (lifecycle !== at) {
      // Stopped or started while saving: the settings that start read stand, and the
      // switch is said to be undecided rather than taken as done.
      return {
        ok: false,
        status: 409,
        error: `${PLUGIN_ID} was stopped or started while the switch was saved; read the sources again to see whether ${id} is on`
      };
    }
    config = next;
    // Not a restart: that would read every source again, and end each notification and sound
    // it again.
    runtime.setSources(next);
    return { ok: true };
  }

  return {
    id: PLUGIN_ID,
    name: "Navigational Warnings",
    description: "Navigational warnings from official services and NAVTEX text",
    schema: () => settingsSchema(ADAPTERS),
    start: (saved: unknown) => {
      lifecycle += 1;
      const moved = regrouped(saved, ADAPTERS);
      config = moved ?? saved;
      runtime?.stop();
      if (held === undefined) {
        held = openStore(app);
      } else {
        // What went wrong loading the file, or moving the settings, belongs to the start that did.
        held.problems.delete("load");
        held.problems.delete("settings");
      }
      registerResources(app, held.problems, () => runtime?.answer());
      runtime = startRuntime(app, config, held);
      if (moved !== undefined) {
        saveRegrouped(moved, held);
      }
    },
    stop: (options) => {
      lifecycle += 1;
      runtime?.stop();
      runtime = undefined;
      return lastWrite(app, held, options?.reason);
    },
    registerWithRouter: (router) => {
      registerRoutes(router as unknown as RouterLike, {
        answer: () => runtime?.answer(),
        setSource
      });
    }
  };
}

export = navWarnings;
