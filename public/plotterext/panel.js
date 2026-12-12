// The warnings panel of the plugin's plotter extension (plan §7.4): the
// warnings in force, those without a position with the reason, and the state of
// each source. Pressing a warning shows its text; "Show on chart" moves the chart
// to it and selects its area. What is listed is decided in warning-list.js.
//
// The page draws only with textContent: warning text is fetched content and is
// never read as markup.

import { connectExtension } from "../vendor/plotterext-bus/extension.js";
import {
  DEFAULT_RANGE,
  RANGE_KEY,
  boatPosition,
  goTo,
  listView,
  rangeNm,
  rangeOf,
  regionIdsFor
} from "./warning-list.js";

const PLUGIN = "signalk-navwarnings";
const WARNINGS = `/plugins/${PLUGIN}/v1/warnings`;
const REGIONS = "/signalk/v2/api/resources/regions";
const POSITION = "/signalk/v1/api/vessels/self/navigation/position/value";
const RANGE_CHANGED = "navwarnings.range.changed";
const TOGGLE = "navwarnings.areas.toggle";
const AREAS_STATE = "navwarnings.areas.state";
const AREAS_QUERY = "navwarnings.areas.query";
const EVERY_MS = 60_000;
const TIMEOUT_MS = 20_000;
const CONNECT_MS = 5_000;

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const langs = [...new Set((navigator.languages ?? [navigator.language]).map((l) => l.slice(0, 2)))];

/** @type {{ answer?: unknown, at?: Date, error?: string, view?: any, boat?: [number, number], range: string, open: Set<string>, areasOn?: boolean }} */
const page = { open: new Set(), range: localStorage.getItem(RANGE_KEY) ?? DEFAULT_RANGE };
/** @type {any} */
let client;

/** The JSON body of `url`, or an Error saying why it could not be read. */
async function read(url) {
  try {
    const res = await fetch(url, {
      credentials: "same-origin",
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    return res.ok ? await res.json() : new Error(`HTTP ${res.status}`);
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

function el(
  /** @type {string} */ tag,
  /** @type {string} */ cls = "",
  /** @type {string} */ text = ""
) {
  const node = document.createElement(tag);
  if (cls) {
    node.className = cls;
  }
  if (text) {
    node.textContent = text;
  }
  return node;
}

const time = (/** @type {string | Date | undefined} */ t) =>
  t === undefined ? "never" : new Date(t).toISOString().slice(0, 16).replace("T", " ") + " UTC";

async function showOnChart(/** @type {any} */ row) {
  if (!client || !row.box) {
    return;
  }
  const target = goTo(row.box);
  try {
    if ("center" in target) {
      await client.call("map.center", { position: target.center, zoom: 13 });
    } else {
      await client.call("map.fitBounds", { bounds: target.bounds });
    }
    if (client.hasCapability("resources.display")) {
      const regions = await read(REGIONS);
      const ids = regions instanceof Error ? [] : regionIdsFor(regions, row.key);
      if (ids.length > 0) {
        await client.call("resources.show", { type: "regions", ids });
      }
    }
  } catch (e) {
    console.warn(`${PLUGIN}: ${e?.message ?? e}`);
  }
}

function rowItem(/** @type {any} */ row) {
  const li = el("li");
  const head = el("button", "head");
  head.type = "button";
  head.setAttribute("aria-expanded", String(page.open.has(row.key)));
  head.append(el("div", "title", row.title));
  const meta = [row.hazard, row.place, row.validity].filter(Boolean).join(" · ");
  if (meta) {
    head.append(el("div", "meta", meta));
  }
  if (row.reason) {
    head.append(el("div", "reason", row.reason));
  }
  if (row.parsed) {
    head.append(el("div", "reason", "Position read from the text, not given by the source"));
  }
  head.addEventListener("click", () => {
    page.open.has(row.key) ? page.open.delete(row.key) : page.open.add(row.key);
    draw();
  });
  li.append(head);
  if (page.open.has(row.key)) {
    const detail = el("div", "detail");
    const pre = el("pre", "", row.text);
    if (row.lang) {
      pre.lang = row.lang;
    }
    detail.append(pre);
    detail.append(el("div", "meta", `Reported by ${row.sources.join(", ") || "no source"}`));
    for (const link of row.links) {
      const a = /** @type {HTMLAnchorElement} */ (el("a", "", "Read it at the source"));
      a.href = link;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      const line = el("div");
      line.append(a);
      detail.append(line);
    }
    if (row.box && client?.hasCapability("map")) {
      const actions = el("div", "actions");
      const go = el("button", "", "Show on chart");
      go.type = "button";
      go.addEventListener("click", () => showOnChart(row));
      actions.append(go);
      detail.append(actions);
    }
    li.append(detail);
  }
  return li;
}

function draw() {
  const { range, note } = rangeOf(page.range, page.boat, page.view);
  const filter = {
    query: /** @type {HTMLInputElement} */ ($("query")).value,
    source: /** @type {HTMLSelectElement} */ ($("source")).value,
    range
  };
  const view = listView(page.answer, filter, page.view, langs);
  const failed = page.error ? `Could not read the warnings (${page.error}). ` : "";
  if (!view) {
    $("state").textContent = `${failed}No list read yet: this is not a list of no warnings.`;
    return;
  }
  $("state").textContent =
    `${failed}${view.total} in force, read ${time(page.at)}.` +
    (page.error ? " The list is the one read then." : "") +
    (note ? ` ${note}` : "");

  const select = /** @type {HTMLSelectElement} */ ($("source"));
  const chosen = select.value;
  select.replaceChildren(new Option("All sources", ""));
  for (const s of view.sources) {
    select.append(new Option(s.name, s.id, false, s.id === chosen));
  }

  const alert = $("sources-alert");
  const bad = view.sources.filter((s) => s.state !== "current" && s.state !== "off");
  alert.replaceChildren(
    ...bad.map((s) =>
      el(
        "p",
        "",
        `${s.name} is ${s.state}${s.reason ? `: ${s.reason}` : ""}. Its warnings may be missing or out of date.`
      )
    )
  );
  alert.hidden = bad.length === 0;

  $("located-title").textContent = `Warnings (${view.located.length})`;
  $("located").replaceChildren(...view.located.map(rowItem));
  if (view.located.length === 0) {
    $("located").append(
      el("li", "hint", "None listed with these settings. That does not mean the water is clear.")
    );
  }
  $("unlocated-section").hidden = view.unlocated.length === 0;
  $("unlocated-title").textContent = `Without a position (${view.unlocated.length})`;
  $("unlocated").replaceChildren(...view.unlocated.map(rowItem));
  $("hidden").hidden = view.hidden === 0;
  $("hidden").textContent = `${view.hidden} more in force, outside the range or the filter.`;

  $("sources").replaceChildren(
    ...view.sources.map((s) => {
      const li = el("li");
      li.append(el("span", "title", s.name), el("span", `badge state-${s.state}`, s.state));
      const counts =
        s.state === "off"
          ? "not read"
          : `${s.located} located, ${s.unlocated} unlocated, last complete read ${time(s.lastCompleteRead)}`;
      li.append(el("div", "meta", counts));
      if (s.reason) {
        li.append(el("div", "meta", s.reason));
      }
      li.append(el("div", "meta", s.attribution));
      return li;
    })
  );
  $("notice").textContent = view.notice;
}

async function refresh() {
  const [answer, position] = await Promise.all([read(WARNINGS), read(POSITION)]);
  // No position leaves the last one: a gap in the fix does not widen the list at once.
  page.boat = boatPosition(position instanceof Error ? undefined : position) ?? page.boat;
  if (answer instanceof Error) {
    // A read that fails keeps the last list on screen, saying so (invariants 1 and 2).
    page.error = answer.message;
  } else {
    page.answer = answer;
    page.at = new Date();
    page.error = undefined;
  }
  draw();
}

async function connect() {
  const timeout = new Promise((_, reject) =>
    setTimeout(() => reject(new Error("no host")), CONNECT_MS)
  );
  try {
    client = await Promise.race([connectExtension(), timeout]);
  } catch {
    return; // opened outside a chart plotter: the list still works
  }
  if (client.hasCapability("map")) {
    await client.subscribe(["map.view"], (_name, view) => {
      page.view = view;
      draw();
    });
    page.view = await client.map.getView().catch(() => undefined);
  }
  if (client.hasCapability("nightMode")) {
    const apply = (/** @type {any} */ s) =>
      document.body.classList.toggle("night", Boolean(s?.enabled));
    await client.subscribe(["nightMode.changed"], (_name, s) => apply(s));
    apply(await client.nightMode.get().catch(() => undefined));
  }
  if (client.hasCapability("events.publish")) {
    await client.subscribe([AREAS_STATE], (_name, s) => {
      page.areasOn = Boolean(s?.on);
      /** @type {HTMLInputElement} */ ($("areas")).checked = page.areasOn;
      $("areas-label").hidden = false;
    });
    await client.publish(AREAS_QUERY, {}, "extension");
  }
  draw();
}

const mode = /** @type {HTMLSelectElement} */ ($("range-mode"));
const nmInput = /** @type {HTMLInputElement} */ ($("range-nm"));

/** Shows the kept range in the form. */
function showRange() {
  const nm = rangeNm(page.range);
  mode.value = page.range === "view" || page.range === "all" ? page.range : "boat";
  nmInput.value = String(nm ?? rangeNm(DEFAULT_RANGE));
  $("range-boat").hidden = mode.value !== "boat";
}

/** Takes the range from the form; a distance that is not one keeps the last range. */
function takeRange() {
  $("range-boat").hidden = mode.value !== "boat";
  const nm = rangeNm(nmInput.value);
  nmInput.setAttribute("aria-invalid", String(mode.value === "boat" && nm === undefined));
  const next = mode.value === "boat" ? (nm === undefined ? undefined : String(nm)) : mode.value;
  if (next === undefined || next === page.range) {
    return;
  }
  page.range = next;
  localStorage.setItem(RANGE_KEY, next);
  // The background page draws the areas in the same range.
  client?.publish(RANGE_CHANGED, {}, "extension").catch(() => undefined);
  draw();
}

showRange();
mode.addEventListener("change", takeRange);
nmInput.addEventListener("input", takeRange);
for (const id of ["query", "source"]) {
  $(id).addEventListener("input", draw);
}
$("filter").addEventListener("submit", (e) => e.preventDefault());
$("areas").addEventListener("change", () => {
  const want = /** @type {HTMLInputElement} */ ($("areas")).checked;
  if (client && page.areasOn !== undefined && want !== page.areasOn) {
    client.publish(TOGGLE, {}, "extension").catch(() => undefined);
  }
});

await Promise.all([refresh(), connect()]);
setInterval(refresh, EVERY_MS);
