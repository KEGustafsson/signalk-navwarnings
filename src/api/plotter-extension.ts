import fs from "fs";
import path from "path";
import type { ResourceProvider } from "@signalk/server-api";
import { PLUGIN_ID } from "../foundation/ids";

/**
 * The plugin's plotter extension (plan §7.4): a manifest served as a read-only
 * `plotterExtensions` resource, and the pages it names, served under
 * `/plotterext/signalk-navwarnings/` as files of `public/`. A chart plotter that
 * speaks the Plotter Extensions bus, such as Freeboard-SK 3.5.0, runs the
 * background page while the plugin runs: it selects the warning areas in force
 * and counts them on one toolbar button, which opens the warnings panel; the
 * panel turns the areas off and on.
 */
export const EXTENSION_BASE = `/plotterext/${PLUGIN_ID}`;

/** The topic the panel publishes to turn the areas off or on; the background page follows it. */
export const AREAS_TOGGLE = "navwarnings.areas.toggle";

/** The panel the toolbar button opens. */
export const PANEL_ID = "warnings";

export interface ExtensionManifest {
  readonly name: string;
  readonly description: string;
  readonly version: string;
  readonly apiVersion: "1";
  readonly requires: readonly string[];
  readonly optional: readonly string[];
  readonly background: readonly object[];
  readonly panels: readonly object[];
  readonly buttons: readonly object[];
}

export function extensionManifest(version: string): ExtensionManifest {
  return {
    name: "Navigational Warnings",
    description:
      "Shows the navigational warning areas in force on the chart. One toolbar button " +
      "counts them, turns to a warning when a warning source is not current, and opens a " +
      "panel that lists the warnings, those without a position and the sources, and turns " +
      "the areas off and on. " +
      "Not a substitute for the official broadcasts.",
    version,
    apiVersion: "1",
    requires: ["background.iframe", "resources.display"],
    optional: [
      "buttons",
      "buttons.decorations",
      "events.publish",
      "panels.iframe",
      "map",
      "nightMode"
    ],
    background: [
      {
        id: "areas",
        title: "Warning areas",
        type: "iframe",
        url: `${EXTENSION_BASE}/plotterext/areas.html`
      }
    ],
    panels: [
      {
        id: PANEL_ID,
        title: "Navigational warnings",
        type: "iframe",
        url: `${EXTENSION_BASE}/plotterext/panel.html`,
        lifecycle: "onOpen"
      }
    ],
    buttons: [
      {
        id: "navwarnings-list",
        title: "Navigational warnings: list, and areas on or off",
        slot: "mapToolbar",
        icon: "report",
        action: { type: "togglePanel", panel: PANEL_ID }
      }
    ]
  };
}

function readOnly(): Error {
  return new Error(`${PLUGIN_ID} serves its plotter extension read-only`);
}

/** The manifest while `running()`, and none while the plugin is stopped. */
export function extensionProvider(version: string, running: () => boolean): ResourceProvider {
  return {
    type: "plotterExtensions",
    methods: {
      listResources: () =>
        Promise.resolve(running() ? { [PLUGIN_ID]: extensionManifest(version) } : {}),
      getResource: (id: string) =>
        !running() || id !== PLUGIN_ID
          ? Promise.reject(new Error(`no plotterExtensions resource ${id}`))
          : Promise.resolve(extensionManifest(version)),
      setResource: () => Promise.reject(readOnly()),
      deleteResource: () => Promise.reject(readOnly())
    }
  };
}

interface AssetResponse {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body?: Buffer | string): unknown;
}

/** The part of the server's Express application used to serve the pages. */
export interface AssetRouter {
  get(path: string, handler: (req: unknown, res: AssetResponse) => void): unknown;
}

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8"
};

/** The page files under `publicDir`, by the path they are served at below the base. */
export function extensionAssets(publicDir: string): Map<string, string> {
  const assets = new Map<string, string>();
  for (const dir of ["plotterext", path.join("vendor", "plotterext-bus")]) {
    const full = path.join(publicDir, dir);
    if (!fs.existsSync(full)) {
      continue;
    }
    for (const name of fs.readdirSync(full)) {
      if (TYPES[path.extname(name)] !== undefined) {
        assets.set(`${dir.split(path.sep).join("/")}/${name}`, path.join(full, name));
      }
    }
  }
  return assets;
}

const served = new WeakSet<object>();

/**
 * Serves each page file at its own fixed path: no path from a request reaches the
 * file system. The server keeps routes across plugin restarts, so they are added
 * once per server; a file is read on each request, so a page that changes on
 * disk is served as it is.
 */
export function serveExtensionAssets(router: AssetRouter, publicDir: string): number {
  if (served.has(router)) {
    return 0;
  }
  served.add(router);
  const assets = extensionAssets(publicDir);
  for (const [rel, file] of assets) {
    const type = TYPES[path.extname(file)] ?? "application/octet-stream";
    router.get(`${EXTENSION_BASE}/${rel}`, (_req, res) => {
      let body: Buffer;
      try {
        body = fs.readFileSync(file);
      } catch {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.setHeader("Content-Type", type);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "no-cache");
      res.end(body);
    });
  }
  return assets.size;
}
