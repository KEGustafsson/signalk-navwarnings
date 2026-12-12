// Which warning areas the chart plotter is asked to show and to hide
// (docs/DEVELOPMENT-PLAN.md §7.4). Pure: the runtime in areas.js does the
// reading and the bus calls.
//
// Freeboard-SK draws a region only once it is selected in its region list, and
// starts with none selected (plan §12). The runtime selects each warning area
// when it first sees it, and releases an area it selected once the warning has
// ended. An area the user hides stays hidden: it is selected only once.

import { inRange, regionBox } from "./warning-list.js";

/**
 * @typedef {object} AreaState
 * @property {boolean} on        whether warning areas are being shown
 * @property {ReadonlySet<string>} seen   areas listed at the last read
 * @property {ReadonlySet<string>} shown  areas this runtime selected and has not released
 */

/**
 * @typedef {object} AreaStep
 * @property {string[]} show  region ids to select
 * @property {string[]} hide  region ids to release
 * @property {AreaState} state
 */

/** @returns {AreaState} */
export function initialAreas() {
  return { on: true, seen: new Set(), shown: new Set() };
}

/**
 * The step after a complete read that lists `listed`: select the areas that are
 * new since the last read, while showing, and release those this runtime
 * selected that are no longer listed.
 * @param {AreaState} state
 * @param {readonly string[]} listed
 * @returns {AreaStep}
 */
export function afterRead(state, listed) {
  const now = new Set(listed);
  const show = state.on ? [...now].filter((id) => !state.seen.has(id)) : [];
  const hide = [...state.shown].filter((id) => !now.has(id));
  const shown = new Set([...state.shown].filter((id) => now.has(id)));
  for (const id of show) {
    shown.add(id);
  }
  return { show, hide, state: { on: state.on, seen: now, shown } };
}

/**
 * The step when the user turns the warning areas off or on: off releases every
 * area this runtime selected; on selects every area listed at the last read.
 * @param {AreaState} state
 * @returns {AreaStep}
 */
export function toggled(state) {
  if (state.on) {
    return {
      show: [],
      hide: [...state.shown],
      state: { on: false, seen: state.seen, shown: new Set() }
    };
  }
  return {
    show: [...state.seen],
    hide: [],
    state: { on: true, seen: state.seen, shown: new Set(state.seen) }
  };
}

/**
 * The toolbar button's decoration: the number of warning areas in force, and the
 * warning style when a source that is switched on is not current, so that a chart
 * with no areas drawn does not read as clear water (invariants 2 and 3).
 * @param {AreaState} state
 * @param {{ state: string }[] | undefined} sources  undefined when they could not be read
 * @returns {{ style: "normal" | "active" | "warning", badge: number }}
 */
export function decoration(state, sources) {
  const failing =
    sources === undefined || sources.some((s) => s.state !== "current" && s.state !== "off");
  return {
    style: failing ? "warning" : state.on ? "active" : "normal",
    badge: state.seen.size
  };
}

/**
 * The ids of the warning areas in a `regions` listing of the Resources API: the
 * regions this plugin serves carry `navWarning` in their feature's properties.
 * @param {unknown} regions
 * @returns {string[]}
 */
export function warningAreaIds(regions) {
  if (typeof regions !== "object" || regions === null) {
    return [];
  }
  return Object.entries(regions)
    .filter(([, r]) => typeof r?.feature?.properties?.navWarning === "object")
    .map(([id]) => id);
}

/**
 * The warning areas of a `regions` listing that are in `range`, the range the
 * panel is set to. An area whose shape cannot be read is kept: it may be near.
 * @param {unknown} regions
 * @param {import("./warning-list.js").Range | undefined} range
 * @returns {string[]}
 */
export function areaIdsInRange(regions, range) {
  return warningAreaIds(regions).filter((id) => {
    const box = regionBox(/** @type {any} */ (regions)[id]);
    return box === undefined || inRange(box, range);
  });
}
