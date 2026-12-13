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
 * @property {ReadonlySet<string>} listed  the areas of the last complete listing
 * @property {ReadonlySet<string>} seen    areas already selected, or turned away by the user,
 *   that a read does not select again
 * @property {ReadonlySet<string>} shown   areas this runtime selected, or may have, and has
 *   not released
 */

/**
 * @typedef {object} AreaStep
 * @property {string[]} show  region ids to select
 * @property {string[]} hide  region ids to release
 * @property {AreaState} state
 */

/** @returns {AreaState} */
export function initialAreas() {
  return { on: true, listed: new Set(), seen: new Set(), shown: new Set() };
}

/**
 * The step after a complete read that lists `listed`: while showing, select the
 * areas that are new since the last read and release those this runtime selected
 * that are no longer listed; while turned off, release whatever it still holds.
 * @param {AreaState} state
 * @param {readonly string[]} listed
 * @returns {AreaStep}
 */
export function afterRead(state, listed) {
  const now = new Set(listed);
  if (!state.on) {
    return {
      show: [],
      hide: [...state.shown],
      state: { on: false, listed: now, seen: now, shown: new Set() }
    };
  }
  const show = [...now].filter((id) => !state.seen.has(id));
  const hide = [...state.shown].filter((id) => !now.has(id));
  const shown = new Set([...state.shown].filter((id) => now.has(id)));
  for (const id of show) {
    shown.add(id);
  }
  return { show, hide, state: { on: true, listed: now, seen: now, shown } };
}

/**
 * The state after `step`'s calls failed. The release is made first; `released` says
 * whether it was answered. A call that timed out may still have reached the host:
 * Freeboard-SK 3.5.0 selects the ids before it refreshes its regions, and the bus does
 * not cancel that on a timeout. So:
 * - the areas the step asked to select are held as shown, so that turning off or their
 *   end releases them, and stay out of `seen`, so that the next read selects them again;
 *   when the release failed, the selection was not asked for, and none is held;
 * - the areas it released, or tried to, leave `seen`, so that one listed again is
 *   selected again; they leave `shown` only when the release was answered;
 * - the listing is the step's, so the count is that of the areas in force.
 * @param {AreaState} state  the state before the step
 * @param {AreaStep} step
 * @param {boolean} released  whether the release, if any, was answered
 * @returns {AreaState}
 */
export function failed(state, step, released) {
  const hidden = new Set(step.hide);
  const shown = released ? [...state.shown].filter((id) => !hidden.has(id)) : [...state.shown];
  return {
    on: state.on,
    listed: step.state.listed,
    seen: new Set([...state.seen].filter((id) => !hidden.has(id))),
    shown: new Set(released ? [...shown, ...step.show] : shown)
  };
}

/**
 * The step when the user turns the warning areas off or on: off releases every
 * area this runtime selected; on selects every area of the last complete listing,
 * and releases any it still holds that are not listed.
 * @param {AreaState} state
 * @returns {AreaStep}
 */
export function toggled(state) {
  if (state.on) {
    return {
      show: [],
      hide: [...state.shown],
      state: { on: false, listed: state.listed, seen: state.seen, shown: new Set() }
    };
  }
  // A failed call may have left areas held that are no longer listed: released here.
  return {
    show: [...state.listed],
    hide: [...state.shown].filter((id) => !state.listed.has(id)),
    state: { on: true, listed: state.listed, seen: state.listed, shown: new Set(state.listed) }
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
    badge: state.listed.size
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
