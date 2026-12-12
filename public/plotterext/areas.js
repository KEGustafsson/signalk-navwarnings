// Background runtime of the plugin's plotter extension (plan §7.4): selects the
// warning areas in force in the chart plotter and releases those that end, and
// keeps the toolbar button's count and state. Loaded by the host in a hidden
// iframe while the plugin runs.

import { connectExtension } from "../vendor/plotterext-bus/extension.js";
import { afterRead, decoration, initialAreas, toggled, warningAreaIds } from "./area-display.js";

const PLUGIN = "signalk-navwarnings";
const BUTTON = "navwarnings-areas";
const LIST_BUTTON = "navwarnings-list";
const TOGGLE = "navwarnings.areas.toggle";
const AREAS_STATE = "navwarnings.areas.state";
const AREAS_QUERY = "navwarnings.areas.query";
const REGIONS = "/signalk/v2/api/resources/regions";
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
let busy = Promise.resolve();

async function apply(step) {
  // A call that fails leaves the host's selection as it was; the next read tries
  // the same areas again, since `state` only moves on with the calls made.
  if (step.hide.length > 0) {
    await client.call("resources.hide", { type: "regions", ids: step.hide });
  }
  if (step.show.length > 0) {
    await client.call("resources.show", { type: "regions", ids: step.show });
  }
  state = step.state;
}

async function decorate() {
  if (client.hasCapability("events.publish")) {
    // The panel's areas switch follows this.
    await client.publish(AREAS_STATE, { on: state.on, count: state.seen.size }, "extension");
  }
  if (!client.hasCapability("buttons.decorations")) {
    return;
  }
  const { style, badge } = decoration(state, sources);
  await client.call("buttons.decorate", { ids: [BUTTON], style, badge });
  // The list button warns too: a source that is not current is named in the list.
  await client.call("buttons.decorate", {
    ids: [LIST_BUTTON],
    style: style === "warning" ? "warning" : "normal"
  });
}

/** One read: a listing that cannot be read changes no selection (invariant 1). */
async function refresh() {
  const [regions, coverage] = await Promise.all([read(REGIONS), read(SOURCES)]);
  sources = Array.isArray(coverage?.sources) ? coverage.sources : undefined;
  if (regions !== undefined) {
    await apply(afterRead(state, warningAreaIds(regions)));
  }
  await decorate();
}

/** Runs `work` after the work before it, so that a toggle and a read never interleave. */
function queue(work) {
  busy = busy.then(work).catch((e) => console.warn(`${PLUGIN}: ${e?.message ?? e}`));
  return busy;
}

if (client.hasCapability("events.publish")) {
  await client.subscribe([TOGGLE], () =>
    queue(async () => {
      await apply(toggled(state));
      await decorate();
    })
  );
  await client.subscribe([AREAS_QUERY], () => queue(decorate));
}
await queue(refresh);
setInterval(() => queue(refresh), EVERY_MS);
