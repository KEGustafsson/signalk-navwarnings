import type { Plugin, ServerAPI } from "@signalk/server-api";
import { NO_SOURCES, PLUGIN_ID } from "./foundation/ids";

function navWarnings(app: ServerAPI): Plugin {
  return {
    id: PLUGIN_ID,
    name: "Navigational Warnings",
    description: "Navigational warnings from official services and NAVTEX text",
    schema: () => ({ type: "object", properties: {} }),
    start: () => {
      app.setPluginStatus(NO_SOURCES);
    },
    stop: () => undefined
  };
}

export = navWarnings;
