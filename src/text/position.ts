import type { Position } from "../foundation/geometry";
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
// may follow a comma after a hemisphere letter (`55-31.1N,012-44.7E`).
const START = String.raw`(?<![\w.]|\d,)`;
const MINUTES = String.raw`(\d{2}(?:[.,]\d+)?)['′]?[ \t]?`;
const SEPARATOR = String.raw`(?:-|°[ \t]?|[ \t]{1,3})`;
const LATITUDE = new RegExp(
  String.raw`${START}(?:(\d{1,2})${SEPARATOR}|(\d{2}))${MINUTES}([NS])(?![A-Za-z])`,
  "g"
);
const LONGITUDE = new RegExp(
  String.raw`${START}(?:(\d{2,3})${SEPARATOR}|(\d{3}))${MINUTES}([EW])(?![A-Za-z])`,
  "g"
);
/** What may stand between the latitude and the longitude of one position:
 *  `55-31.1N 012-44.7E`, `55-31.1N,012-44.7E`, Niord's `55° 57.4'N - 010° 59.5'E`. */
const BETWEEN = /^[ \t\r\n,;/-]{0,8}$/;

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

interface Coordinate {
  readonly start: number;
  readonly end: number;
  /** Signed degrees, or the reason the value is not one. */
  readonly value: number | string;
}

/**
 * The limits are checked on the minutes as written, not on their value: a long
 * decimal part rounds `59.99…` up to 60 and `00.00…1` down to 0.
 */
function coordinates(text: string, pattern: RegExp, maxDegrees: number): Coordinate[] {
  const found: Coordinate[] = [];
  for (const m of text.matchAll(pattern)) {
    const degrees = Number(m[1] ?? m[2]);
    const written = m[3] ?? "";
    const minutes = Number(written.replace(",", "."));
    const hemisphere = m[4] ?? "";
    const start = m.index;
    const end = start + m[0].length;
    let value: number | string;
    if (Number(written.slice(0, 2)) >= 60) {
      value = "minutes are 60 or more";
    } else if (degrees > maxDegrees || (degrees === maxDegrees && /[1-9]/.test(written))) {
      value = `degrees are over ${maxDegrees}`;
    } else {
      const magnitude = degrees + minutes / 60;
      value = hemisphere === "S" || hemisphere === "W" ? -magnitude : magnitude;
    }
    found.push({ start, end, value });
  }
  return found;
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
  const paired = new Set<Coordinate>();
  // Both lists are in text order, so one pass pairs each latitude with the
  // first longitude after it, and only when nothing but separators is between.
  let next = 0;
  for (const lat of latitudes) {
    while ((longitudes[next]?.start ?? Infinity) < lat.end) {
      next += 1;
    }
    const candidate = longitudes[next];
    const lon =
      candidate !== undefined &&
      candidate.start - lat.end <= 8 &&
      BETWEEN.test(text.slice(lat.end, candidate.start))
        ? candidate
        : undefined;
    if (lon === undefined) {
      problems.push({ start: lat.start, end: lat.end, reason: "a latitude with no longitude" });
      continue;
    }
    paired.add(lon);
    if (typeof lat.value === "string" || typeof lon.value === "string") {
      const reason =
        typeof lat.value === "string" ? `latitude ${lat.value}` : `longitude ${lon.value}`;
      problems.push({ start: lat.start, end: lon.end, reason });
      continue;
    }
    positions.push({ position: [lon.value, lat.value], start: lat.start, end: lon.end });
  }
  for (const lon of longitudes) {
    if (!paired.has(lon)) {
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
