import path from "path";
import type { Delta, Plugin, ServerAPI, SKVersion } from "@signalk/server-api";
import { registerRoutes, type RouterLike } from "./api/routes";
import { registerService, warningsService } from "./api/service";
import {
  readChartRangeM,
  readNotificationSettings,
  readSettings,
  settingsSchema
} from "./api/settings";
import { statusLine } from "./api/status";
import { NOT_A_SUBSTITUTE, PLUGIN_ID } from "./foundation/ids";
import type { Position } from "./foundation/geometry";
import type { WarningsAnswer } from "./foundation/model";
import { MINUTE_MS } from "./foundation/time";
import { ResourceAnnouncer } from "./publish/resource-changes";
import { warningResourceProviders } from "./publish/resource-provider";
import { warningResources } from "./publish/resources";
import { chartView, type Around } from "./publish/range";
import { readVessel, vesselPosition } from "./publish/vessel";
import { Notifier, type PathValue } from "./publish/notifications";
import { startWatch, type Watch } from "./publish/watch";
import { startPolling } from "./sources/poller";
import { ADAPTERS } from "./sources/registry";
import { coverage, readSources } from "./store/coverage";
import type { IsRead } from "./store/read-sources";
import { StateFile } from "./store/persistence";
import { WarningStore } from "./store/warning-store";

/** The store and its file. One per plugin instance, kept across stop and start, so a restart
 *  neither loads a file that a save under way is about to replace nor opens a second writer. */
interface Held {
  readonly store: WarningStore;
  /** What went wrong loading or saving, by which of the two. */
  readonly problems: Map<string, string>;
  /** `refresh` shows the status again; set while the plugin runs. */
  readonly shown: { refresh: (() => void) | undefined };
  /** What clients were told of the resources. Kept across stop and start, so that a
   *  withdrawal that failed at stop is sent at the next start. */
  readonly announcer: ResourceAnnouncer;
  /** What notifications were sent. Kept across stop and start, so that a removal that
   *  failed at stop is sent at the next start. */
  readonly notifier: Notifier;
}

interface Runtime {
  answer(): WarningsAnswer;
  /** The warnings for the chart: those within the range set (plan §7.1). */
  chart(): WarningsAnswer;
  stop(): void;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Loads the stored warnings and saves the store after every change. */
function openStore(app: ServerAPI): Held {
  const problems = new Map<string, string>();
  const shown: Held["shown"] = { refresh: undefined };
  // A failed save stays in the status until a save succeeds, and the status follows
  // the result of each write, not the request for one.
  const saved = (problem: string | undefined): void => {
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
  const store = new WarningStore(loaded.state, (e) => app.error(`listener: ${describe(e)}`));
  store.onChange(() => file.save(store.snapshot()));
  // Clients that follow resource deltas show a new warning and drop a cancelled one at once.
  const announcer = new ResourceAnnouncer((changes) =>
    app.handleMessage(
      PLUGIN_ID,
      { updates: [{ values: changes }] } as unknown as Partial<Delta>,
      "v2" as SKVersion
    )
  );
  const notifier = new Notifier((values) => sendNotifications(app, values));
  return { store, problems, shown, announcer, notifier };
}

function sendNotifications(app: ServerAPI, values: PathValue[]): void {
  app.handleMessage(PLUGIN_ID, { updates: [{ values }] } as unknown as Partial<Delta>);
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
}

/**
 * Raises and clears the warning notifications (plan §7.2). What keeps them
 * from being whole, such as no vessel position, is in the status.
 */
function startNotifications(app: ServerAPI, config: unknown, held: Held, isRead: IsRead): Watch {
  const { store, problems } = held;
  const resources = (app as Partial<ServerAPI>).resourcesApi;
  return startWatch(
    {
      warnings: (nowMs) => store.warnings(nowMs, isRead),
      read: (p) => app.getSelfPath(p),
      course: typeof app.getCourse === "function" ? () => app.getCourse() : undefined,
      route:
        typeof resources?.getResource === "function"
          ? (id) => resources.getResource("routes", id)
          : undefined,
      send: (values) => sendNotifications(app, values),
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
  store: WarningStore,
  answer: () => WarningsAnswer
): () => void {
  const service = warningsService({
    answer,
    onStoreChange: (listener) => store.onChange(listener),
    onError: (e) => app.error(`warnings service listener: ${describe(e)}`)
  });
  const unregister = registerService(service.api);
  return () => {
    unregister();
    service.stop();
  };
}

/**
 * The warnings for the chart (plan §7.1): those within `rangeM` of the boat or of
 * its active route, all of them without a range or a boat position. `announce`
 * tells clients what changed and puts in the status how many are left off it.
 */
function chartPublisher(
  app: ServerAPI,
  held: Held,
  answer: () => WarningsAnswer,
  rangeM: number,
  route: () => readonly Position[] | undefined
): { chart(): WarningsAnswer; announce(): void } {
  const { announcer, problems } = held;
  // The warnings on the chart now: one at the edge of the range stays until it is well past it.
  let onChart: ReadonlySet<string> = new Set();
  const around = (): Around | string => {
    const vessel = readVessel((p) => app.getSelfPath(p), Date.now());
    if (typeof vessel === "string") {
      return vessel;
    }
    const waypoints = route();
    return waypoints === undefined
      ? { position: vessel.position }
      : { position: vessel.position, route: waypoints };
  };
  return {
    chart: () => chartView(answer(), around(), rangeM, onChart).answer,
    announce: () => {
      try {
        const view = chartView(answer(), around(), rangeM, onChart);
        onChart = view.kept;
        if (view.note === undefined) {
          problems.delete("chart");
        } else {
          problems.set("chart", view.note);
        }
        announcer.update(warningResources(view.answer));
      } catch (e) {
        app.error(`resources: ${describe(e)}`);
      }
    }
  };
}

/**
 * Starts one poller per enabled source and keeps the status current. With no
 * source enabled it still answers, with what the store holds and every source
 * listed as off (invariant 2).
 */
function startRuntime(app: ServerAPI, config: unknown, held: Held): Runtime {
  const { store, problems } = held;
  const sources = readSettings(config, ADAPTERS);
  // What is shown comes from the sources that are read (plan §6.5); the store keeps the rest.
  const isRead = readSources(sources);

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

  const { announcer } = held;
  const { chart, announce } = chartPublisher(app, held, answer, readChartRangeM(config), () =>
    watch.route()
  );
  const watch = startNotifications(app, config, held, isRead);
  const changed = (): void => {
    announce();
    showStatus();
    watch.evaluate();
  };

  const unsubscribe = store.onChange(changed);
  held.shown.refresh = showStatus;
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
  // A warning also leaves the chart when its end time passes, with no change to the store,
  // and comes onto it or leaves it as the boat moves.
  const ticker = setInterval(() => {
    store.tick(Date.now());
    changed();
  }, MINUTE_MS);
  changed();
  const stopService = startService(app, store, answer);

  return {
    answer,
    chart,
    stop: () => {
      problems.delete("chart");
      stopService();
      for (const poller of pollers) {
        poller.stop();
      }
      clearInterval(ticker);
      unsubscribe();
      held.shown.refresh = undefined;
      watch.stop();
      try {
        announcer.clear();
      } catch (e) {
        app.error(`resources: ${describe(e)}`);
      }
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
      registerResources(app, held.problems, () => runtime?.chart());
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
