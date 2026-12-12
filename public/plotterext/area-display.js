// Which warning areas the chart plotter is asked to show and to hide
// (docs/DEVELOPMENT-PLAN.md §7.4). Pure: the runtime in areas.js does the
// reading and the bus calls.
//
// Freeboard-SK draws a region only once it is selected in its region list, and
// starts with none selected (plan §12). The runtime selects each warning area
// when it first sees it, and releases an area it selected once the warning has
// ended. An area the user hides stays hidden: it is selected only once.

/**
 * @typedef {object} AreaState
 * @property {boolean} on        whether warning areas are being shown
 * @property {ReadonlySet<string>} seen   areas listed at the last read
 * @property {ReadonlySet<string>} shown  areas this runtime selected, or may have, and has not
 *   released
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
    return { show: [], hide: [...state.shown], state: { on: false, seen: now, shown: new Set() } };
  }
  const show = [...now].filter((id) => !state.seen.has(id));
  const hide = [...state.shown].filter((id) => !now.has(id));
  const shown = new Set([...state.shown].filter((id) => now.has(id)));
  for (const id of show) {
    shown.add(id);
  }
  return { show, hide, state: { on: true, seen: now, shown } };
}

/**
 * The state after `step`'s calls failed. A call that timed out may still have reached
 * the host: Freeboard-SK 3.5.0 selects the ids before it refreshes its regions, and the
 * bus does not cancel that on a timeout. The areas the step selected are therefore held
 * as shown, so that turning off or their end releases them, and `seen` stays as it was,
 * so that the next read selects them again.
 * @param {AreaState} state  the state before the step
 * @param {AreaStep} step
 * @returns {AreaState}
 */
export function failed(state, step) {
  return { on: state.on, seen: state.seen, shown: new Set([...state.shown, ...step.show]) };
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
