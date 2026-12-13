import fs from "fs";
import os from "os";
import path from "path";
import {
  AREAS_TOGGLE,
  EXTENSION_BASE,
  PANEL_ID,
  extensionAssets,
  extensionManifest,
  extensionProvider,
  serveExtensionAssets,
  type AssetRouter
} from "../../src/api/plotter-extension";
import { PLUGIN_ID } from "../../src/foundation/ids";
const { vendorBus } = require("../../scripts/vendor-bus.js") as {
  vendorBus: (publicDir: string) => number;
};

// The public folder as the build leaves it: the extension's pages, and the bus client that
// `npm run build` vendors and git does not hold. Made here so that the tests need no build.
let PUBLIC = "";
beforeAll(() => {
  PUBLIC = fs.mkdtempSync(path.join(os.tmpdir(), "navwarnings-public-"));
  fs.cpSync(
    path.join(__dirname, "..", "..", "public", "plotterext"),
    path.join(PUBLIC, "plotterext"),
    {
      recursive: true
    }
  );
  vendorBus(PUBLIC);
});
afterAll(() => fs.rmSync(PUBLIC, { recursive: true, force: true }));

type Handler = Parameters<AssetRouter["get"]>[1];

function router() {
  const routes = new Map<string, Handler>();
  return {
    routes,
    get: (p: string, h: Handler) => routes.set(p, h),
    /** What a GET of `p` answers. */
    fetch(p: string) {
      const out = { status: 200, headers: {} as Record<string, string>, body: "" };
      const handler = routes.get(p);
      if (handler === undefined) {
        return { ...out, status: 404 };
      }
      const res = {
        set statusCode(code: number) {
          out.status = code;
        },
        get statusCode() {
          return out.status;
        },
        setHeader: (name: string, value: string) => {
          out.headers[name.toLowerCase()] = value;
        },
        end: (body?: Buffer | string) => {
          out.body = body === undefined ? "" : String(body);
        }
      };
      handler({}, res);
      return out;
    }
  };
}

describe("plan §7.4: the plotter extension", () => {
  test("the manifest asks for a background page and region display; one button opens the panel", () => {
    const m = extensionManifest("1.2.3");
    expect(m).toMatchObject({
      apiVersion: "1",
      version: "1.2.3",
      requires: ["background.iframe", "resources.display"],
      background: [{ id: "areas", type: "iframe", url: `${EXTENSION_BASE}/plotterext/areas.html` }],
      panels: [{ id: PANEL_ID, type: "iframe", url: `${EXTENSION_BASE}/plotterext/panel.html` }],
      buttons: [
        {
          id: "navwarnings-list",
          slot: "mapToolbar",
          action: { type: "togglePanel", panel: PANEL_ID }
        }
      ]
    });
    expect(m.buttons).toHaveLength(1);
    // The panel and the map moves are extras: without them the areas are still drawn.
    expect(m.optional).toEqual(expect.arrayContaining(["panels.iframe", "map", "nightMode"]));
    expect(m.description).toContain("Not a substitute for the official broadcasts");
  });

  test("the provider lists the manifest while the plugin runs, none when stopped, and is read-only", async () => {
    let running = true;
    const p = extensionProvider("1.2.3", () => running);
    expect(p.type).toBe("plotterExtensions");
    await expect(p.methods.listResources({})).resolves.toEqual({
      [PLUGIN_ID]: extensionManifest("1.2.3")
    });
    await expect(p.methods.getResource(PLUGIN_ID)).resolves.toEqual(extensionManifest("1.2.3"));
    await expect(p.methods.getResource("other")).rejects.toThrow("no plotterExtensions resource");
    await expect(p.methods.setResource(PLUGIN_ID, {})).rejects.toThrow("read-only");
    await expect(p.methods.deleteResource(PLUGIN_ID)).rejects.toThrow("read-only");
    running = false;
    await expect(p.methods.listResources({})).resolves.toEqual({});
    await expect(p.methods.getResource(PLUGIN_ID)).rejects.toThrow("no plotterExtensions resource");
  });

  test("the pages served are the extension's own and the vendored bus client", () => {
    const assets = [...extensionAssets(PUBLIC).keys()].sort();
    expect(assets).toEqual(
      expect.arrayContaining([
        "plotterext/area-display.js",
        "plotterext/areas.html",
        "plotterext/areas.js",
        "plotterext/panel.css",
        "plotterext/panel.html",
        "plotterext/panel.js",
        "plotterext/warning-list.js",
        "vendor/plotterext-bus/extension.js"
      ])
    );
    expect(
      assets.every((a) => /^(plotterext|vendor\/plotterext-bus)\/[\w.-]+\.(html|css|js)$/.test(a))
    ).toBe(true);
  });

  test("the panel's areas switch and the background page use the same topic", () => {
    const page = (name: string): string =>
      fs.readFileSync(path.join(PUBLIC, "plotterext", name), "utf8");
    const declared = `const TOGGLE = "${AREAS_TOGGLE}";`;
    expect([
      page("panel.js").includes(declared) && page("panel.js").includes("client.publish(TOGGLE"),
      page("areas.js").includes(declared) && page("areas.js").includes("client.subscribe([TOGGLE]")
    ]).toEqual([true, true]);
  });

  test("each page is served at its fixed path with its type, once per server", () => {
    const r = router();
    const count = serveExtensionAssets(r, PUBLIC);
    expect(count).toBe(r.routes.size);
    const page = r.fetch(`${EXTENSION_BASE}/plotterext/areas.html`);
    expect([
      page.status,
      page.headers["content-type"],
      page.headers["x-content-type-options"]
    ]).toEqual([200, "text/html; charset=utf-8", "nosniff"]);
    expect(page.body).toContain('src="./areas.js"');
    const script = r.fetch(`${EXTENSION_BASE}/plotterext/areas.js`);
    expect(script.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(script.body).toContain('from "../vendor/plotterext-bus/extension.js"');
    expect(r.fetch(`${EXTENSION_BASE}/vendor/plotterext-bus/extension.js`).status).toBe(200);
    expect(r.fetch(`${EXTENSION_BASE}/plotterext/panel.css`).headers["content-type"]).toBe(
      "text/css; charset=utf-8"
    );
    expect(r.fetch(`${EXTENSION_BASE}/../package.json`).status).toBe(404);
    expect(serveExtensionAssets(r, PUBLIC)).toBe(0);
  });

  test("a page removed from disk after start is a 404", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "navwarnings-ext-"));
    try {
      fs.mkdirSync(path.join(dir, "plotterext"));
      fs.writeFileSync(path.join(dir, "plotterext", "areas.html"), "<html></html>");
      fs.writeFileSync(path.join(dir, "plotterext", "notes.txt"), "not served");
      const r = router();
      expect(serveExtensionAssets(r, dir)).toBe(1);
      fs.rmSync(path.join(dir, "plotterext", "areas.html"));
      expect(r.fetch(`${EXTENSION_BASE}/plotterext/areas.html`).status).toBe(404);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
