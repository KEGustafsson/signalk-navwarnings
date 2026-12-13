// Background runtime of the plugin's plotter extension (plan §7.4): selects the
// warning areas in force in the chart plotter and releases those that end, and
// keeps the count and state of the toolbar button, which opens the panel. Loaded by the host in a hidden
// iframe while the plugin runs.

import { connectExtension } from "../vendor/plotterext-bus/extension.js";
import {
  afterRead,
  areaIdsInRange,
  decoration,
  failed,
  initialAreas,
  toggled
} from "./area-display.js";
import { RANGE_KEY, boatPosition, rangeOf } from "./warning-list.js";

const PLUGIN = "signalk-navwarnings";
const BUTTON = "navwarnings-list";
const TOGGLE = "navwarnings.areas.toggle";
const AREAS_STATE = "navwarnings.areas.state";
const AREAS_QUERY = "navwarnings.areas.query";
const RANGE_CHANGED = "navwarnings.range.changed";
const REGIONS = "/signalk/v2/api/resources/regions";
const POSITION = "/signalk/v1/api/vessels/self/navigation/position/value";
const SOURCES = `/plugins/${PLUGIN}/v1/sources`;
const EVERY_MS = 60_000;
const TIMEOUT_MS = 20_000;

/** The body of `url` as JSON, or undefined when it cannot be read. */
async function read(url) {
  try {
    const res = await fetch(url, {
      credentials: "same-origin",
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    return res.ok ? await res.json() : undefined;
  } catch {
    return undefined;
  }
}

const client = await connectExtension();
let state = initialAreas();
let sources;
let regions;
let boat;
let view;
let busy = Promise.resolve();

async function apply(step) {
  // A call that fails may or may not have reached the host: `failed` keeps what it
  // may have selected as this runtime's, and the next read tries the areas again.
  let released = false;
  try {
    if (step.hide.length > 0) {
      await client.call("resources.hide", { type: "regions", ids: step.hide });
    }
    released = true;
    if (step.show.length > 0) {
      await client.call("resources.show", { type: "regions", ids: step.show });
    }
    state = step.state;
  } catch (e) {
    state = failed(state, step, released);
    throw e;
  }
}

async function decorate() {
  if (client.hasCapability("events.publish")) {
    // The panel's areas switch follows this.
    await client.publish(AREAS_STATE, { on: state.on, count: state.listed.size }, "extension");
  }
  if (!client.hasCapability("buttons.decorations")) {
    return;
  }
  const { style, badge } = decoration(state, sources);
  await client.call("buttons.decorate", { ids: [BUTTON], style, badge });
}

/** Selects the areas of the last listing in the panel's range, and decorates. */
async function select() {
  try {
    if (regions !== undefined) {
      const { range } = rangeOf(localStorage.getItem(RANGE_KEY), boat, view);
      await apply(afterRead(state, areaIdsInRange(regions, range)));
    }
  } finally {
    // The sources' health is shown even when the selection failed (invariant 2).
    await decorate();
  }
}

async function refresh() {
  const [listing, coverage, position] = await Promise.all([
    read(REGIONS),
    read(SOURCES),
    read(POSITION)
  ]);
  sources = Array.isArray(coverage?.sources) ? coverage.sources : undefined;
  if (listing === undefined) {
    // A read that fails changes no selection, though the boat has moved (invariant 1);
    // the sources' health is still shown (invariant 2).
    await decorate();
    return;
  }
  regions = listing;
  // A position that cannot be read keeps the last one.
  boat = boatPosition(position) ?? boat;
  await select();
}

/** Runs `work` after the work before it, so that a toggle and a read never interleave. */
function queue(work) {
  busy = busy.then(work).catch((e) => console.warn(`${PLUGIN}: ${e?.message ?? e}`));
  return busy;
}

if (client.hasCapability("events.publish")) {
  await client.subscribe([TOGGLE], () =>
    queue(async () => {
      try {
        await apply(toggled(state));
      } finally {
        await decorate();
      }
    })
  );
  await client.subscribe([AREAS_QUERY], () => queue(decorate));
  await client.subscribe([RANGE_CHANGED], () => queue(select));
}
if (client.hasCapability("map")) {
  await client.subscribe(["map.view"], (_name, v) => {
    view = v;
    if (localStorage.getItem(RANGE_KEY) === "view") {
      queue(select);
    }
  });
  view = await client.map.getView().catch(() => undefined);
}
await queue(refresh);
setInterval(() => queue(refresh), EVERY_MS);
