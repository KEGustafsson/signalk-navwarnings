import type { Position } from "../foundation/geometry";
import { pairs, type Coordinate } from "./pairs";
import { unreadBeside } from "./residue";

/** A position read from text, with the stretch of text it was read from (invariant 4). */
export interface ReadPosition {
  /** Longitude first, as GeoJSON. */
  readonly position: Position;
  /** Offsets into the text, `end` exclusive. */
  readonly start: number;
  readonly end: number;
}

/** Text that looks like part of a position and was not read as one. */
export interface PositionProblem {
  readonly start: number;
  readonly end: number;
  readonly reason: string;
}

export interface PositionsRead {
  readonly positions: readonly ReadPosition[];
  readonly problems: readonly PositionProblem[];
}

// Degrees, then minutes with an optional decimal part of any length written with `.` or `,`,
// then the hemisphere (plan §5). Degrees and minutes are separated by `-`, `°`
// or spaces, or written together: `55-31.1N`, `55 31.1 N`, `55°31.1'N`,
// `5531.1N`. Written together, latitude has two digits of degrees and
// longitude three; with a separator, longitude has two or three (§2.6). The
// hemisphere letter must not start a word, so `9 NM` is not read. A coordinate
// does not start inside a word or a number: not after a letter, a digit or a
// decimal mark, nor after a comma that follows a digit (`54-31,5N`), but it
// may follow a comma after a hemisphere letter (`55-31.1N,012-44.7E`). Nor does it start after
// a digit and a hyphen, so the minutes and seconds of `12-02-55.0S` are not read as a position
// of their own. A list letter and its stop or hyphen may be glued to it: `A.38-59.17S` (SHN
// P-0083/26), `A-57-00S` (SHN NAVAREA VI 0425/26).
const START = String.raw`(?:(?<![\w.]|\d,|\d-)|(?<=(?<![\w.])[A-Z][.-]))`;
const MINUTES = String.raw`(?<min>\d{2}(?:[.,]\d+)?)['′]?[ \t]?`;
const SEPARATOR = String.raw`(?:-|°[ \t]?|[ \t]{1,3})`;
/**
 * Degrees, minutes and seconds, all parted by hyphens: `12-02-55.0S` (DHN NAVAREA XVI). Only
 * hyphens: `15 55-00.0N` is a count and a position, not 15°55′00″. Or parted by a degree sign
 * and a minute mark, with or without a second mark: `46°10’04.66N` (PING AVINAV BREST 359/2023),
 * `46°10'04.6"N`.
 */
const SECONDS = (degrees: string): string =>
  String.raw`(?:(?<dmsDeg>${degrees})-(?<dmsMin>\d{2})-(?<sec>\d{2}(?:[.,]\d+)?)['′"″]{0,2}|(?<markDeg>${degrees})°[ \t]?(?<markMin>\d{2})['′][ \t]?(?<markSec>\d{2}(?:[.,]\d+)?)(?:['′]{2}|["″])?)[ \t]?`;
/** The hemisphere, also in brackets, `(S)` (SHN Q-0172/26). */
const HEMISPHERE = (letters: string): string =>
  String.raw`(?:(?<hemi>[${letters}])|\((?<hemiB>[${letters}])\))(?![A-Za-z])`;
const coordinate = (degrees: string, together: string, letters: string): RegExp =>
  new RegExp(
    String.raw`${START}(?:${SECONDS(degrees)}|(?:(?<sep>${degrees})${SEPARATOR}|(?<together>${together}))${MINUTES})${HEMISPHERE(letters)}`,
    "g"
  );
const LATITUDE = coordinate(String.raw`\d{1,2}`, String.raw`\d{2}`, "NS");
const LONGITUDE = coordinate(String.raw`\d{2,3}`, String.raw`\d{3}`, "EW");

// A position written hemisphere first, `N55-57.4 E010-59.5`, also with degrees and
// minutes written together, `N5557.4 E01059.5`: not read, and named as a problem so
// that the warning does not say its text gives no position.
const SEPARATED = String.raw`\d{1,3}${SEPARATOR}\d{2}`;
// The decimal part may hold an O for a zero, and the match takes the rest of its
// word, so no tail of a corner that is not read is left outside it: `E020-08.0O`.
const half = (together: number): string =>
  String.raw`[ \t]?(?:${SEPARATED}|\d{${together}})(?:[.,][\dO]+)?['′]?`;
const HEMISPHERE_FIRST = new RegExp(
  String.raw`(?<![\w.])[NS]${half(4)}[ \t\r\n,;/-]{0,8}[EW]${half(5)}`,
  "g"
);
/** The rest of a word after a match: letters, digits and minute marks, with a `.` between. */
const WORD_REST = /(?:\.?[\w'′])*/y;

/** Where the word that `at` is inside or just after ends. */
function wordEnd(text: string, at: number): number {
  WORD_REST.lastIndex = at;
  return at + (WORD_REST.exec(text)?.[0].length ?? 0);
}

/**
 * The limits are checked on the minutes as written, not on their value: a long
 * decimal part rounds `59.99…` up to 60 and `00.00…1` down to 0.
 */
function coordinates(text: string, pattern: RegExp, maxDegrees: number): Coordinate[] {
  const found: Coordinate[] = [];
  for (const m of text.matchAll(pattern)) {
    const g = m.groups ?? {};
    const degrees = Number(g.dmsDeg ?? g.markDeg ?? g.sep ?? g.together);
    const written = g.dmsMin ?? g.markMin ?? g.min ?? "";
    const seconds = g.sec ?? g.markSec ?? "";
    const hemisphere = g.hemi ?? g.hemiB ?? "";
    const start = m.index;
    const end = start + m[0].length;
    found.push({ start, end, value: value(degrees, written, seconds, maxDegrees, hemisphere) });
  }
  return found;
}

/** Signed degrees, or the reason the written degrees, minutes and seconds are not a coordinate. */
function value(
  degrees: number,
  minutes: string,
  seconds: string,
  maxDegrees: number,
  hemisphere: string
): number | string {
  if (Number(minutes.slice(0, 2)) >= 60) {
    return "minutes are 60 or more";
  }
  if (seconds !== "" && Number(seconds.slice(0, 2)) >= 60) {
    return "seconds are 60 or more";
  }
  if (degrees > maxDegrees || (degrees === maxDegrees && /[1-9]/.test(minutes + seconds))) {
    return `degrees are over ${maxDegrees}`;
  }
  const fraction = (written: string): number => Number(written.replace(",", ".") || "0");
  const magnitude = degrees + fraction(minutes) / 60 + fraction(seconds) / 3600;
  return hemisphere === "S" || hemisphere === "W" ? -magnitude : magnitude;
}

/**
 * Each position written hemisphere first that overlaps no position in `read`.
 * The matches come in text order and do not overlap, so one pass over `read` in
 * order of start, keeping the furthest end so far, answers each of them.
 */
function hemisphereFirst(text: string, read: readonly ReadPosition[]): PositionProblem[] {
  const found: PositionProblem[] = [];
  const spans = [...read].sort((a, b) => a.start - b.start);
  let next = 0;
  let furthest = -1;
  let last = 0;
  for (const m of text.matchAll(HEMISPHERE_FIRST)) {
    // A match inside the word of the one before is part of it. It is skipped before its
    // own word is scanned, or a long word of such matches is scanned once for each.
    if (m.index < last) {
      continue;
    }
    const [start, end] = [m.index, wordEnd(text, m.index + m[0].length)];
    last = end;
    for (; next < spans.length && (spans[next]?.start ?? Infinity) < end; next += 1) {
      furthest = Math.max(furthest, spans[next]?.end ?? -1);
    }
    // A span that starts before this match ends overlaps it when it ends after it starts.
    if (furthest <= start) {
      found.push({ start, end, reason: "a position written hemisphere first, which is not read" });
    }
  }
  return found;
}

/**
 * `problems` with the positions written hemisphere first in `found` added. Each
 * takes the problems that lie wholly within it: in `N 55-07.60 E 020-08.00`,
 * `55-07.60 E` is part of it, not a longitude with no latitude, and the whole is
 * named. One that a problem runs into or out of is left to that problem, which
 * `covering` stretches over the rest of it: in `99-00 N 55-07.60 E20008 NM`, the
 * latitude over 90 runs into `N 55-07.60 E20008`, and `20008` is not left to be
 * read as an amount beside the list. Both lists in order of start, so one pass
 * answers each.
 */
function absorbed(
  found: readonly PositionProblem[],
  problems: readonly PositionProblem[]
): PositionProblem[] {
  const sorted = [...problems].sort((a, b) => a.start - b.start);
  const upTo = (from: number, limit: number): number => {
    let k = from;
    while ((sorted[k]?.start ?? Infinity) < limit) {
      k += 1;
    }
    return k;
  };
  const out: PositionProblem[] = [];
  let next = 0;
  let reach = -1;
  // Where in `out` the problem that reaches furthest so far stands.
  let furthest = -1;
  for (const f of found) {
    const inside = upTo(next, f.start);
    for (const p of sorted.slice(next, inside)) {
      if (p.end > reach) {
        [reach, furthest] = [p.end, out.length];
      }
      out.push(p);
    }
    next = upTo(inside, f.end);
    const within = sorted.slice(inside, next);
    if (reach <= f.start && within.every((p) => p.end <= f.end)) {
      out.push(f);
      continue;
    }
    // The problem that runs into `f` keeps its place: it starts before `f`, and the
    // problems within `f` start after every one in `out`.
    const runsIn = reach > f.start ? out[furthest] : undefined;
    const cover = covering(runsIn === undefined ? within : [runsIn, ...within], f);
    if (runsIn !== undefined) {
      out[furthest] = cover.shift() ?? runsIn;
      reach = Math.max(reach, out[furthest]?.end ?? reach);
    }
    for (const p of cover) {
      if (p.end > reach) {
        [reach, furthest] = [p.end, out.length];
      }
      out.push(p);
    }
  }
  for (const p of sorted.slice(next)) {
    out.push(p);
  }
  return out;
}

/**
 * `cluster`, the problems that run into or out of `found` in order of start, each
 * keeping its reason, stretched so that together they cover all of `found` with
 * no gap: the first back to its start, each over the gap before it, the last on
 * to its end.
 */
function covering(cluster: readonly PositionProblem[], found: PositionProblem): PositionProblem[] {
  let upTo = found.start;
  return cluster.map((p, i) => {
    const start = Math.min(p.start, upTo);
    const end = i === cluster.length - 1 ? Math.max(p.end, found.end) : p.end;
    upTo = Math.max(upTo, end);
    return start === p.start && end === p.end ? p : { ...p, start, end };
  });
}

/**
 * The signed degrees `written` gives as one whole latitude or longitude, in any notation
 * `readPositions` reads, or `undefined` when it is not one (box.ts reads the sides of a box).
 */
export function coordinateValue(written: string, axis: "lat" | "lon"): number | undefined {
  const found =
    axis === "lat" ? coordinates(written, LATITUDE, 90) : coordinates(written, LONGITUDE, 180);
  const [one] = found;
  return found.length === 1 &&
    one !== undefined &&
    one.start === 0 &&
    one.end === written.length &&
    typeof one.value === "number"
    ? one.value
    : undefined;
}

/**
 * Every position in `text`, latitude before longitude, in the order written,
 * and every piece of text that looks like half a position or has a value out
 * of range. Nothing is guessed: a latitude with no longitude after it is a
 * problem, never a position (plan §5).
 */
export function readPositions(text: string): PositionsRead {
  const latitudes = coordinates(text, LATITUDE, 90);
  const longitudes = coordinates(text, LONGITUDE, 180);
  const positions: ReadPosition[] = [];
  const problems: PositionProblem[] = [];
  const paired = pairs(text, latitudes, longitudes);
  const taken = new Set<Coordinate>();
  for (const lat of latitudes) {
    const lon = paired.get(lat);
    if (lon === undefined) {
      problems.push({ start: lat.start, end: lat.end, reason: "a latitude with no longitude" });
      continue;
    }
    taken.add(lon);
    if (typeof lat.value === "string" || typeof lon.value === "string") {
      const reason =
        typeof lat.value === "string" ? `latitude ${lat.value}` : `longitude ${lon.value}`;
      problems.push({ start: lat.start, end: lon.end, reason });
      continue;
    }
    positions.push({ position: [lon.value, lat.value], start: lat.start, end: lon.end });
  }
  for (const lon of longitudes) {
    if (!taken.has(lon)) {
      problems.push({ start: lon.start, end: lon.end, reason: "a longitude with no latitude" });
    }
  }
  const all = absorbed(hemisphereFirst(text, positions), problems);
  for (const p of unreadBeside(text, positions, all)) {
    all.push(p);
  }
  all.sort((a, b) => a.start - b.start);
  return { positions, problems: all };
}

/** Figures of a coordinate in any notation: `12.7450\u00b0`, `553106`, `55 - 31.1`. */
const FIGURES = String.raw`(?<![\w.])\d[\d\s.,'"\u00b0\u2032\u2033-]{0,20}`;
const UNREAD_NOTATION = new RegExp(
  String.raw`${FIGURES}(?:NORTH|SOUTH|[NS])\b[\s,;/&-]{0,6}(?:AND\s{1,4})?\d[\d\s.,'"\u00b0\u2032\u2033-]{0,20}(?:EAST|WEST|[EW])\b|(?<![\w.])\d{1,2}(?:[.,]\d{1,8})?\s{0,2}DEG(?:REES?)?\b[^A-Z]{0,20}(?:MIN(?:UTES?)?\b[^A-Z]{0,20}(?:SEC(?:ONDS?)?\b\s{0,2})?)?(?:NORTH|SOUTH|[NS])\b`,
  "g"
);

/**
 * A latitude with minutes or decimals: two numbers, or four figures and more written together. Whole
 * degrees alone name a limit (`10\u00baS AND 131\u00baW`, SHN NAVAREA VI 0391/26), not a position.
 */
const MINUTES_TOO = /^(?:\d+[^\dA-Z]+\d|\d{4}|[\d\s]+DEG[A-Z]*\s+\d)/;

/**
 * What looks like a position in a text of which `readPositions` found nothing: `55-31.1 NORTH
 * 012-44.7 EAST`, `55.5167N 012.7450E`, `55 DEGREES 31 MINUTES NORTH`. It is named, so the warning
 * does not say that its text gives no position.
 */
export function unreadNotation(text: string): PositionProblem[] {
  const found = [...text.matchAll(UNREAD_NOTATION)].filter((m) => MINUTES_TOO.test(m[0]));
  return found.map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    reason: "a position in a notation that is not read"
  }));
}
