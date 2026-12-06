import navWarnings = require("../src/index");
import { NO_SOURCES, PLUGIN_ID } from "../src/foundation/ids";

/** Plugin lifecycle: identity, settings schema and the status at start. */

function fakeApp() {
  const statuses: string[] = [];
  const app = { setPluginStatus: (s: string) => statuses.push(s) };
  return { app, statuses };
}

describe("plugin lifecycle", () => {
  test("carries the package id", () => {
    expect(navWarnings(fakeApp().app as never).id).toBe(PLUGIN_ID);
  });

  test("the settings schema is an object schema", () => {
    const schema = navWarnings(fakeApp().app as never).schema as () => { type: string };
    expect(schema().type).toBe("object");
  });

  test("with no source enabled the status says so", () => {
    const f = fakeApp();
    const plugin = navWarnings(f.app as never);
    plugin.start({}, () => undefined);
    expect(f.statuses).toEqual([NO_SOURCES]);
    expect(() => plugin.stop()).not.toThrow();
  });
});
