// What the warnings panel lists (docs/DEVELOPMENT-PLAN.md §7.4). Pure: the
// runtime in panel.js reads the plugin's `/v1/warnings`, follows the chart's
// view and draws the result.
//
// Every warning in force is counted in exactly one of: a located row, an
// unlocated row, or `hidden` by the user's filter, so a filter never reads as
// "no warnings" (invariant 3). A warning with no position is listed whatever the
// view, with the reason it has none (invariant 4).

/**
 * @typedef {[number, number, number, number]} Box  `[west, south, east, north]`; west > east crosses 180°
 * @typedef {{ near: [number, number], nm: number } | { bounds: Box }} Range
 *   within `nm` nautical miles of `near` (the boat), or inside the chart's view
 * @typedef {{ query?: string, source?: string, range?: Range }} Filter
 * @typedef {{ center: [number, number], bounds: Box }} View
 *
 * @typedef {object} Row
 * @property {string} key
 * @property {string} title       authority and number, e.g. `Traficom LC 652/2026`
 * @property {string} [place]     area and locality as the source names them
 * @property {string} [hazard]
 * @property {string} lang        language of `text`
 * @property {string} text        the warning's own text in that language (invariant 5)
 * @property {string} [validity]
 * @property {string[]} sources   names of the sources that report it
 * @property {string[]} links     where each source publishes it
 * @property {Box} [box]          around its shapes
 * @property {boolean} parsed     a shape was read from the text, not given by the source
 * @property {string} [reason]    why it has no shape, or lacks one its source gave
 *
 * @typedef {object} SourceLine
 * @property {string} id
 * @property {string} name
 * @property {string} state       current, stale, failing or off
 * @property {string} badge       what the state reads as: "not read yet" for a source switched
 *                                on and not yet read, which the service calls stale
 * @property {string} [reason]
 * @property {string} [lastCompleteRead]
 * @property {number} located
 * @property {number} unlocated
 * @property {string} attribution
 * @property {string} area
 * @property {string} licence
 * @property {string} [licenceUrl]  only an http or https address
 * @property {boolean} on         switched on in the plugin's settings
 * @property {string} regionId    empty for a source this version does not read
 * @property {string} region      the sea region's title
 *
 * @typedef {object} SourceGroup
 * @property {string} id
 * @property {string} title
 * @property {SourceLine[]} sources
 * @property {number} on          how many of its sources are switched on
 * @property {number} notCurrent  how many that are switched on are not current
 *
 * @typedef {object} ListView
 * @property {Row[]} located
 * @property {Row[]} unlocated
 * @property {number} hidden      in force, not listed because of the filter
 * @property {number} total
 * @property {SourceLine[]} sources
 * @property {boolean} degraded   a source that is switched on is not current
 * @property {string} notice
 */

/**
 * What the panel says after it asked the plugin to switch a source, from the HTTP status
 * and the error the plugin gave.
 * @param {number} status
 * @param {string} [error]
 * @returns {string | undefined}  undefined when the switch was made
 */
export function switchMessage(status, error) {
  if (status >= 200 && status < 300) {
    return undefined;
  }
  if (status === 401 || status === 403) {
    return "Only an administrator can switch sources: log in to Signal K as one.";
  }
  if (status === 409) {
    // Saved, perhaps, but the plugin restarted meanwhile: the list read next shows the state.
    return "The plugin restarted while the switch was saved. The list below shows whether the source is on.";
  }
  return `The source was not switched (HTTP ${status}${error ? `: ${error}` : ""}).`;
}

const OTHER_SOURCES = "Sources this version does not read";

const NOTICE =
  "Not a substitute for the official broadcasts. No warning listed here does not mean the water is clear.";

/** @param {unknown} v */
function str(v) {
  return typeof v === "string" && v.length > 0 ? v : undefined;
}

/** @param {unknown} v @returns {v is [number, number]} */
function isPosition(v) {
  return (
    Array.isArray(v) &&
    v.length >= 2 &&
    Number.isFinite(v[0]) &&
    Number.isFinite(v[1]) &&
    Math.abs(v[0]) <= 180 &&
    Math.abs(v[1]) <= 90
  );
}

/** Every position of a GeoJSON Point, LineString or Polygon. @param {unknown} shape */
function positions(shape) {
  const c = /** @type {any} */ (shape)?.coordinates;
  switch (/** @type {any} */ (shape)?.type) {
    case "Point":
      return isPosition(c) ? [c] : [];
    case "LineString":
      return Array.isArray(c) ? c.filter(isPosition) : [];
    case "Polygon":
      return Array.isArray(c) ? c.flat().filter(isPosition) : [];
    default:
      return [];
  }
}

/** `lon` moved by whole turns to within 180° of `near`. @param {number} lon @param {number} near */
const nextTo = (lon, near) => lon - 360 * Math.round((lon - near) / 360);

/**
 * Whether a shape has positions at both -180° and 180°, as a ring around the Earth has. It may be
 * meant straight across, and the short way round would then collapse it to one meridian.
 * @param {number[][]} list
 */
function allRound(list) {
  const lons = new Set(list.map(([lon]) => lon));
  return lons.has(-180) && lons.has(180);
}

/**
 * The box around a warning's shapes, or undefined when it has none. Each position is taken the
 * short way round from the one before it, so shapes across 180° give a box with west > east.
 * @param {unknown} warning
 * @returns {Box | undefined}
 */
export function boxOf(warning) {
  const geometry = /** @type {any} */ (warning)?.geometry;
  const shapes = Array.isArray(geometry) ? geometry.map((g) => positions(g?.shape)) : [];
  const all = shapes.flat();
  if (all.length === 0) {
    return undefined;
  }
  let last = all[0][0];
  // A loop, not Math.min(...all): an engine refuses that many arguments for a long ring.
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [at, lat] of all) {
    const lon = nextTo(at, last);
    last = lon;
    west = Math.min(west, lon);
    south = Math.min(south, lat);
    east = Math.max(east, lon);
    north = Math.max(north, lat);
  }
  if (east - west >= 360 || shapes.some(allRound)) {
    return [-180, south, 180, north];
  }
  if (west === east) {
    return [all[0][0], south, all[0][0], north];
  }
  const w = nextTo(west, 0);
  const e = nextTo(east, 0);
  // An edge at 180° itself does not cross it.
  return [w, south, e === -180 ? 180 : e, north];
}

/** Degrees of longitude from a box's west to its east. @param {Box} b */
const lonSpan = (b) => b[2] - b[0] + (b[0] > b[2] ? 360 : 0);

/**
 * A box as boxes that do not cross 180°. One that ends at 180° or starts at -180° has that
 * meridian by its other name too.
 * @param {Box} b
 * @returns {Box[]}
 */
function split(b) {
  if (b[0] > b[2]) {
    return [
      [b[0], b[1], 180, b[3]],
      [-180, b[1], b[2], b[3]]
    ];
  }
  /** @type {Box[]} */
  const parts = [b];
  if (b[0] === -180) {
    parts.push([180, b[1], 180, b[3]]);
  }
  if (b[2] === 180) {
    parts.push([-180, b[1], -180, b[3]]);
  }
  return parts;
}

/**
 * Whether two boxes share a point. Either may cross 180° (west > east).
 * @param {Box} a
 * @param {Box} b
 */
export function meets(a, b) {
  return split(a).some((p) =>
    split(b).some((q) => p[0] <= q[2] && q[0] <= p[2] && p[1] <= q[3] && q[1] <= p[3])
  );
}

/** Nautical miles per radian of great circle. */
const NM_PER_RAD = (180 / Math.PI) * 60;

/** Degrees between two longitudes, the short way round: 0 to 180. */
function lonGap(/** @type {number} */ a, /** @type {number} */ b) {
  return Math.abs(((((a - b) % 360) + 540) % 360) - 180);
}

/**
 * Distance in nautical miles from `p` to the nearest point of `box`: 0 inside it.
 * A box holds every shape it was made from, so this is never more than the
 * distance to the shape, and a range filter never leaves out a warning in range.
 *
 * On a parallel the distance grows with the longitude between, so the nearest
 * point is on the box's meridian nearest the boat, the short way round 180°. On
 * that meridian it is where the great circle from the boat meets it at a right
 * angle if the box holds that point, else an end of the box: not at the boat's
 * own latitude, which near a pole is far from it.
 * @param {Box} box
 * @param {[number, number]} p
 */
export function nmToBox(box, p) {
  const rad = Math.PI / 180;
  const phi = p[1] * rad;
  let nearest = Infinity;
  for (const b of split(box)) {
    const inside = p[0] >= b[0] && p[0] <= b[2];
    const west = lonGap(p[0], b[0]);
    const east = lonGap(p[0], b[2]);
    const [lon, gap] = inside ? [p[0], 0] : west <= east ? [b[0], west] : [b[2], east];
    // Along the meridian the distance has one least point, the foot of that great circle;
    // on the box's part of it the least is the foot when it is there, else an end. The foot
    // lies past a pole when the boat is more than 90° away, so it is not clamped.
    const foot = Math.atan2(Math.sin(phi), Math.cos(phi) * Math.cos(gap * rad)) / rad;
    for (const lat of foot >= b[1] && foot <= b[3] ? [foot, b[1], b[3]] : [b[1], b[3]]) {
      nearest = Math.min(nearest, angle(p, [lon, lat]) * NM_PER_RAD);
    }
  }
  return nearest;
}

/**
 * Whether a box is in a range; no range is everything.
 * @param {Box} box
 * @param {Range | undefined} range
 */
export function inRange(box, range) {
  if (range === undefined) {
    return true;
  }
  return "bounds" in range ? meets(box, range.bounds) : nmToBox(box, range.near) <= range.nm;
}

/** Great-circle angle between two positions, radians. @param {number[]} a @param {number[]} b */
function angle(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad;
  const dLon = (b[0] - a[0]) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The warning's text in the first of `langs` it has, else English, else any.
 * @param {unknown} warning
 * @param {readonly string[]} langs
 * @returns {{ lang: string, text: string }}
 */
export function textOf(warning, langs) {
  const text = /** @type {any} */ (warning)?.text;
  const entries =
    typeof text === "object" && text !== null
      ? Object.entries(text).filter(([, t]) => typeof t === "string")
      : [];
  for (const lang of [...langs, "en"]) {
    const hit = entries.find(([l]) => l === lang);
    if (hit) {
      return { lang: hit[0], text: hit[1] };
    }
  }
  const [first] = entries;
  return first ? { lang: first[0], text: first[1] } : { lang: "", text: "" };
}

/** `LC 652/2026` from `urn:mrn:fin:navwarn:FI05:LC:2026:652`; other identifiers as they are. */
function shortIdentifier(/** @type {string} */ id) {
  const urn = /^urn:mrn:[^:]+:navwarn:[^:]+:([^:]+):(\d{4}):(\d+)$/i.exec(id);
  return urn ? `${urn[1]} ${urn[3]}/${urn[2]}` : id;
}

/** @param {string | undefined} from @param {string | undefined} until */
function validity(from, until) {
  const day = (/** @type {string} */ t) => t.slice(0, 16).replace("T", " ") + " UTC";
  if (from && until) {
    return `${day(from)} to ${day(until)}`;
  }
  if (until) {
    return `until ${day(until)}`;
  }
  return from ? `from ${day(from)}` : undefined;
}

/**
 * One row of the list.
 * @param {any} w  a warning of `/v1/warnings`
 * @param {readonly string[]} langs
 * @param {ReadonlyMap<string, string>} names  source names by id
 * @returns {Row}
 */
export function rowOf(w, langs, names) {
  const reports = Array.isArray(w?.reports) ? w.reports : [];
  const ids = [...new Set(reports.map((r) => str(r?.sourceId)).filter(Boolean))];
  const links = [
    ...new Set(
      reports
        .map((r) => str(r?.observation?.link))
        .filter((l) => typeof l === "string" && /^https?:\/\//i.test(l))
    )
  ];
  const authority = str(w?.authority) ?? "";
  const identifier = str(w?.identifier) ?? str(w?.key) ?? "";
  const place = [str(w?.area), str(w?.locality)].filter(Boolean).join(", ");
  const box = boxOf(w);
  const { lang, text } = textOf(w, langs);
  return {
    key: String(w?.key ?? ""),
    title: `${authority} ${shortIdentifier(identifier)}`.trim(),
    ...(place ? { place } : {}),
    ...(str(w?.hazard) ? { hazard: str(w?.hazard) } : {}),
    lang,
    text,
    ...(validity(str(w?.validFrom), str(w?.validUntil))
      ? { validity: validity(str(w?.validFrom), str(w?.validUntil)) }
      : {}),
    sources: ids.map((id) => names.get(id) ?? id),
    links,
    ...(box ? { box } : {}),
    parsed: Array.isArray(w?.geometry) && w.geometry.some((g) => g?.provenance === "parsed"),
    ...(str(w?.unlocatedReason) ? { reason: str(w?.unlocatedReason) } : {})
  };
}

/**
 * The ids of the regions, in a `regions` listing of the Resources API, that
 * draw the warning `key`.
 * @param {unknown} regions
 * @param {string} key
 * @returns {string[]}
 */
export function regionIdsFor(regions, key) {
  if (typeof regions !== "object" || regions === null) {
    return [];
  }
  return Object.entries(regions)
    .filter(([, r]) => r?.feature?.properties?.navWarning?.key === key)
    .map(([id]) => id);
}

/**
 * Where the chart goes to show a row: a point is centred, a shape is fitted.
 * @param {Box} box
 * @returns {{ center: [number, number] } | { bounds: Box }}
 */
export function goTo(box) {
  const [w, s, e, n] = box;
  const span = lonSpan(box);
  if (w === e && s === n) {
    return { center: [w, s] };
  }
  // A margin of a fifth of the box, at least 0.01°, so the shape is not at the edge.
  const dx = Math.max(span * 0.2, 0.01);
  const dy = Math.max((n - s) * 0.2, 0.01);
  const [south, north] = [Math.max(-90, s - dy), Math.min(90, n + dy)];
  // Across 180° the bounds have west > east, as the host's own views do.
  return span + 2 * dx >= 360
    ? { bounds: [-180, south, 180, north] }
    : { bounds: [Math.max(-180, w - dx), south, Math.min(180, e + dx), north] };
}

/** @param {Row} row @param {Filter} filter */
function matchesWords(row, filter) {
  const words = (filter.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const hay = [row.title, row.place, row.hazard, row.text, row.key].join("\n").toLowerCase();
  return words.every((word) => hay.includes(word));
}

/**
 * The list for the panel.
 * @param {unknown} answer  the body of `/v1/warnings`, or undefined when it could not be read
 * @param {Filter} filter
 * @param {View | undefined} view  the chart's view, when the host gives one
 * @param {readonly string[]} langs  preferred languages, first first
 * @returns {ListView | undefined}  undefined when there is no answer to list
 */
export function listView(answer, filter, view, langs) {
  const a = /** @type {any} */ (answer);
  if (!Array.isArray(a?.warnings) || !Array.isArray(a?.coverage)) {
    return undefined;
  }
  /** @type {SourceLine[]} */
  const sources = a.coverage.map((/** @type {any} */ c) => ({
    id: String(c?.sourceId ?? ""),
    name: str(c?.name) ?? String(c?.sourceId ?? ""),
    state: str(c?.state) ?? "unknown",
    badge: str(c?.state) === "stale" && !str(c?.lastAttempt) ? "not read yet" : (str(c?.state) ?? "unknown"),
    ...(str(c?.reason) ? { reason: str(c?.reason) } : {}),
    ...(str(c?.lastCompleteRead) ? { lastCompleteRead: str(c?.lastCompleteRead) } : {}),
    located: Number(c?.located) || 0,
    unlocated: Number(c?.unlocated) || 0,
    attribution: str(c?.attribution) ?? "",
    area: str(c?.area) ?? "",
    licence: str(c?.licence) ?? "",
    ...(/^https?:\/\//i.test(str(c?.licenceUrl) ?? "") ? { licenceUrl: str(c?.licenceUrl) } : {}),
    on: str(c?.state) !== "off",
    regionId: str(c?.region?.id) ?? "",
    region: str(c?.region?.title) ?? OTHER_SOURCES
  }));
  const names = new Map(sources.map((s) => [s.id, s.name]));
  const rows = a.warnings.map((/** @type {any} */ w) => rowOf(w, langs, names));
  const bySource = (/** @type {Row} */ r, /** @type {any} */ w) =>
    !filter.source ||
    (Array.isArray(w?.reports) &&
      w.reports.some((/** @type {any} */ p) => p?.sourceId === filter.source));
  const located = [];
  const unlocated = [];
  let hidden = 0;
  rows.forEach((/** @type {Row} */ row, /** @type {number} */ i) => {
    const kept = matchesWords(row, filter) && bySource(row, a.warnings[i]);
    // A warning with a reason has a place in every view (plan §7.3), as one with no shape.
    const listedUnlocated = row.box === undefined || row.reason !== undefined;
    const near = listedUnlocated || inRange(/** @type {Box} */ (row.box), filter.range);
    if (!kept || !near) {
      hidden += 1;
    } else if (row.box === undefined) {
      unlocated.push(row);
    } else {
      located.push(row);
    }
  });
  const centre = view?.center;
  if (centre) {
    const far = (/** @type {Row} */ r) =>
      r.box ? angle(centre, [r.box[0] + lonSpan(r.box) / 2, (r.box[1] + r.box[3]) / 2]) : 0;
    located.sort((x, y) => far(x) - far(y) || x.title.localeCompare(y.title));
  } else {
    located.sort((x, y) => x.title.localeCompare(y.title));
  }
  unlocated.sort((x, y) => x.title.localeCompare(y.title));
  return {
    located,
    unlocated,
    hidden,
    total: rows.length,
    sources,
    degraded: sources.some((s) => s.state !== "current" && s.state !== "off"),
    notice: str(a.notice) ?? NOTICE
  };
}

/**
 * The sources by sea region, the regions in the order of their titles and the sources that
 * this version does not read last.
 * @param {SourceLine[]} sources
 * @returns {SourceGroup[]}
 */
export function sourceGroups(sources) {
  /** @type {Map<string, SourceGroup>} */
  const groups = new Map();
  for (const s of sources) {
    const group = groups.get(s.regionId) ?? {
      id: s.regionId,
      title: s.region,
      sources: [],
      on: 0,
      notCurrent: 0
    };
    group.sources.push(s);
    group.on += s.on ? 1 : 0;
    group.notCurrent += s.on && s.state !== "current" ? 1 : 0;
    groups.set(s.regionId, group);
  }
  return [...groups.values()].sort(
    (x, y) => Number(x.id === "") - Number(y.id === "") || x.title.localeCompare(y.title)
  );
}

/**
 * Whether a region's section is open: as it was first drawn or as the user left it. It is
 * first drawn open when a source in it is switched on. A source switched on later, in a
 * section drawn closed, leaves it closed, and shows in its heading's count.
 * @param {SourceGroup} group
 * @param {Map<string, boolean>} chosen  the sections the user opened or closed
 */
export function groupOpen(group, chosen) {
  return chosen.get(group.id) ?? group.on > 0;
}

/** Where the panel keeps the range, read by the background page too (same origin). */
export const RANGE_KEY = "signalk-navwarnings.range";
/** The range as kept: nautical miles of the boat, `view` for the chart's view, or `all`. */
export const DEFAULT_RANGE = "10";
/** Half the Earth's circumference: every point is within it. */
export const MAX_RANGE_NM = 10_800;

/**
 * A distance the user typed, in nautical miles, or undefined when it is not one:
 * over 0 and at most `MAX_RANGE_NM`; a decimal comma is read as a point.
 * @param {unknown} text
 * @returns {number | undefined}
 */
export function rangeNm(text) {
  const t = String(text ?? "")
    .trim()
    .replace(",", ".");
  const nm = /^\d+(\.\d+)?$|^\.\d+$/.test(t) ? Number(t) : NaN;
  return nm > 0 && nm <= MAX_RANGE_NM ? nm : undefined;
}

/**
 * The boat's position from `navigation.position.value`, longitude first.
 * @param {unknown} value
 * @returns {[number, number] | undefined}
 */
export function boatPosition(value) {
  const v = /** @type {any} */ (value);
  // The raw values: Number(null) is 0, and a position of nulls is no fix, not 0° 0°.
  const p = [v?.longitude, v?.latitude];
  return p.every((x) => typeof x === "number" && Number.isFinite(x)) && isPosition(p)
    ? /** @type {[number, number]} */ (p)
    : undefined;
}

/**
 * Tickets for reads that may end out of order: `take()` before a read, then
 * `newest(ticket)` when it ends says whether its answer may be shown, which is
 * false once an answer of a later read has been shown.
 */
export function readOrder() {
  let taken = 0;
  let shown = 0;
  return {
    take: () => ++taken,
    newest: (/** @type {number} */ ticket) => {
      if (ticket < shown) {
        return false;
      }
      shown = ticket;
      return true;
    }
  };
}

/**
 * The range a choice means now, and what to say when it cannot be applied: with no
 * position of the boat, or no chart view, every warning is listed, saying why.
 * @param {string | null | undefined} choice
 * @param {[number, number] | undefined} boat
 * @param {View | undefined} view
 * @returns {{ range?: Range, note?: string }}
 */
export function rangeOf(choice, boat, view) {
  const c =
    choice === "all" || choice === "view" || rangeNm(choice) !== undefined ? choice : DEFAULT_RANGE;
  if (c === "all") {
    return {};
  }
  if (c === "view") {
    return view
      ? { range: { bounds: view.bounds } }
      : { note: "The chart's view is not known: all warnings are listed." };
  }
  return boat
    ? { range: { near: boat, nm: /** @type {number} */ (rangeNm(c)) } }
    : { note: "No position of the boat: all warnings are listed." };
}

/**
 * The box around a region of the Resources API, from its feature's geometry.
 * @param {unknown} region
 * @returns {Box | undefined}
 */
export function regionBox(region) {
  const g = /** @type {any} */ (region)?.feature?.geometry;
  if (g?.type === "MultiPolygon" && Array.isArray(g.coordinates)) {
    return boxOf({
      geometry: g.coordinates.map((/** @type {unknown} */ c) => ({
        shape: { type: "Polygon", coordinates: c }
      }))
    });
  }
  return boxOf({ geometry: [{ shape: g }] });
}
