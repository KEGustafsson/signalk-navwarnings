// The warnings panel of the plugin's plotter extension (plan §7.4): the
// warnings in force and those without a position with the reason; on its
// Sources tab, each source with its state and a switch. Pressing a warning shows its text; "Show on chart" moves the chart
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
  groupOpen,
  listView,
  rangeNm,
  rangeOf,
  readOrder,
  regionIdsFor,
  sourceGroups,
  switchMessage
} from "./warning-list.js";

const PLUGIN = "signalk-navwarnings";
const WARNINGS = `/plugins/${PLUGIN}/v1/warnings`;
const SOURCE = `/plugins/${PLUGIN}/v1/sources/`;
const TAB_KEY = `${PLUGIN}.tab`;
const REGIONS = "/signalk/v2/api/resources/regions";
const POSITION = "/signalk/v1/api/vessels/self/navigation/position/value";
const RANGE_CHANGED = "navwarnings.range.changed";
const TOGGLE = "navwarnings.areas.toggle";
const AREAS_STATE = "navwarnings.areas.state";
const AREAS_QUERY = "navwarnings.areas.query";
const EVERY_MS = 60_000;
/** After switching a source on, the list is read this often until the source has been read. */
const FOLLOW_EVERY_MS = 3_000;
const FOLLOW_MS = 120_000;
const TIMEOUT_MS = 20_000;
const CONNECT_MS = 5_000;

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const langs = [...new Set((navigator.languages ?? [navigator.language]).map((l) => l.slice(0, 2)))];

/** @type {{ answer?: unknown, at?: Date, error?: string, view?: any, boat?: [number, number], range: string, open: Set<string>, regions: Map<string, boolean>, areasOn?: boolean, switching: Set<string> }} */
const page = {
  open: new Set(),
  regions: new Map(),
  range: localStorage.getItem(RANGE_KEY) ?? DEFAULT_RANGE,
  switching: new Set()
};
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
  head.dataset.focus = `row ${row.key}`;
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
      // By its address, not its place: a source's report may move in the list.
      a.dataset.focus = `link ${row.key} ${link}`;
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
      go.dataset.focus = `go ${row.key}`;
      go.addEventListener("click", () => showOnChart(row));
      actions.append(go);
      detail.append(actions);
    }
    li.append(detail);
  }
  return li;
}

/**
 * Draws the list, and gives the focus back to the control that had it: a redraw
 * replaces the rows, and a keyboard user would lose their place in them.
 */
function draw() {
  const focused = /** @type {HTMLElement | null} */ (document.activeElement)?.dataset?.focus;
  drawAll();
  if (focused !== undefined) {
    focusOn(focused);
  }
}

/** Focuses the control drawn for `key` (its `data-focus`), if there is one. */
function focusOn(/** @type {string} */ key) {
  const again = [...document.querySelectorAll("[data-focus]")].find(
    (n) => /** @type {HTMLElement} */ (n).dataset.focus === key
  );
  // Without scrolling: a user who scrolled away keeps reading where they are.
  /** @type {HTMLElement | undefined} */ (again)?.focus({ preventScroll: true });
}

function drawAll() {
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
  for (const group of sourceGroups(view.sources)) {
    const options = /** @type {HTMLOptGroupElement} */ (el("optgroup"));
    options.label = group.title;
    for (const s of group.sources) {
      options.append(new Option(s.name, s.id, false, s.id === chosen));
    }
    select.append(options);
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

  drawSources(view.sources);
  $("notice").textContent = view.notice;
}

/**
 * The Sources tab: a section per sea region, each source in it with its switch, state, area,
 * counts and terms. A section's heading counts the sources on and those on that are not
 * current, so a closed section hides no failing source.
 */
function drawSources(/** @type {any[]} */ sources) {
  // A section the user opened or closed whose toggle event has not run yet.
  for (const shown of document.querySelectorAll("#sources details")) {
    keepChoice(/** @type {HTMLDetailsElement} */ (shown));
  }
  const on = sources.filter((s) => s.on).length;
  $("tab-sources").textContent = `Sources (${on} of ${sources.length} on)`;
  $("sources").replaceChildren(
    ...sourceGroups(sources).map((group) => {
      const li = el("li", "region");
      const section = /** @type {HTMLDetailsElement} */ (el("details"));
      section.dataset.region = group.id;
      // Decided once: a section that closed when its last source was switched off would take
      // the focus from that switch, and would undo a choice whose toggle event never ran.
      section.open = groupOpen(group, page.regions);
      page.regions.set(group.id, section.open);
      section.dataset.drawn = String(section.open);
      section.addEventListener("toggle", () => keepChoice(section));
      const summary = el("summary");
      summary.dataset.focus = `region ${group.id}`;
      summary.append(
        el("span", "title", group.title),
        el("span", "meta", ` ${group.on} of ${group.sources.length} on`)
      );
      if (group.notCurrent > 0) {
        summary.append(el("span", "badge state-failing", `${group.notCurrent} not current`));
      }
      const list = el("ul", "sources");
      list.append(...group.sources.map(sourceItem));
      section.append(summary, list);
      li.append(section);
      return li;
    })
  );
}

/**
 * Keeps a section's state as the user's choice when it differs from the state it was drawn
 * in: opening it by drawing is no choice, and a section a redraw replaced has no say.
 */
function keepChoice(/** @type {HTMLDetailsElement} */ section) {
  const id = section.dataset.region;
  if (id === undefined || !section.isConnected || String(section.open) === section.dataset.drawn) {
    return;
  }
  page.regions.set(id, section.open);
  section.dataset.drawn = String(section.open);
}

/** One source: its switch, state, area, counts and terms. */
function sourceItem(/** @type {any} */ s) {
  const li = el("li");
  const label = el("label", "source");
  const box = /** @type {HTMLInputElement} */ (el("input"));
  box.type = "checkbox";
  box.dataset.focus = `source ${s.id}`;
  box.checked = s.on;
  box.disabled = page.switching.has(s.id);
  box.addEventListener("change", () => switchSource(s.id, box.checked));
  label.append(box, el("span", "title", s.name), el("span", `badge state-${s.state}`, s.badge));
  li.append(label);
  const about = el("div", "about");
  about.append(el("div", "meta", s.area));
  const counts =
    s.state === "off"
      ? "not read"
      : `${s.located} located, ${s.unlocated} unlocated, last complete read ${time(s.lastCompleteRead)}`;
  about.append(el("div", "meta", counts));
  // An off source's reason only repeats its badge; a reason is shown for one that is read.
  if (s.reason && s.on && s.reason !== s.badge) {
    about.append(el("div", "reason", s.reason));
  }
  const terms = el("div", "meta", `${s.attribution}; ${s.licence}`);
  if (s.licenceUrl) {
    const a = /** @type {HTMLAnchorElement} */ (el("a", "", "terms"));
    a.dataset.focus = `terms ${s.id}`;
    a.href = s.licenceUrl;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    terms.append(" (", a, ")");
  }
  about.append(terms);
  li.append(about);
  return li;
}

/** Asks the plugin to switch a source, then reads the list again to show what it did. */
async function switchSource(/** @type {string} */ id, /** @type {boolean} */ enabled) {
  page.switching.add(id);
  draw();
  let message;
  try {
    const res = await fetch(SOURCE + encodeURIComponent(id), {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
      signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    const body = await res.json().catch(() => undefined);
    message = switchMessage(res.status, typeof body?.error === "string" ? body.error : undefined);
  } catch (e) {
    message = `The source was not switched (${e instanceof Error ? e.message : String(e)}).`;
  }
  $("switch-error").textContent = message ?? "";
  $("switch-error").hidden = message === undefined;
  page.switching.delete(id);
  await refresh();
  // The switch was disabled while asking, which took the focus from it: give it back,
  // unless the user has moved on to another control meanwhile.
  if (document.activeElement === null || document.activeElement === document.body) {
    focusOn(`source ${id}`);
  }
  // The plugin reads a source it has just switched on at once, but its first read takes seconds
  // to a minute: ask again often until it has been read, not only once a minute.
  const deadline = Date.now() + FOLLOW_MS;
  while (enabled && message === undefined && Date.now() < deadline && notReadYet(id)) {
    await new Promise((resolve) => setTimeout(resolve, FOLLOW_EVERY_MS));
    await refresh();
  }
}

/** Whether the last list read has `id` switched on and not yet read. */
function notReadYet(/** @type {string} */ id) {
  const coverage = /** @type {any} */ (page.answer)?.coverage;
  const c = Array.isArray(coverage) ? coverage.find((x) => x?.sourceId === id) : undefined;
  return c === undefined || (c.state === "stale" && !c.lastAttempt);
}

/** Shows one tab and keeps the choice for the next time the panel opens. */
function showTab(/** @type {string} */ name) {
  for (const tab of ["warnings", "sources"]) {
    $(`tab-${tab}`).setAttribute("aria-selected", String(tab === name));
    $(`page-${tab}`).hidden = tab !== name;
  }
  localStorage.setItem(TAB_KEY, name);
}

const reads = readOrder();

async function refresh() {
  const ticket = reads.take();
  const [answer, position] = await Promise.all([read(WARNINGS), read(POSITION)]);
  // Reads overlap (the minute's, a switch's): an older answer never replaces a newer one.
  if (!reads.newest(ticket)) {
    return;
  }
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
showTab(localStorage.getItem(TAB_KEY) === "sources" ? "sources" : "warnings");
$("tab-warnings").addEventListener("click", () => showTab("warnings"));
$("tab-sources").addEventListener("click", () => showTab("sources"));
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
