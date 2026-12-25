import type { Position } from "../foundation/geometry";
import { LENGTH } from "./distance";

/** A stretch of the text, `end` exclusive. */
export interface Span {
  readonly start: number;
  readonly end: number;
}

/** A position read from text, with the stretch of text it was read from (invariant 4). */
export interface ReadPosition extends Span {
  /** Longitude first, as GeoJSON. */
  readonly position: Position;
}

/** Text that looks like part of a position and was not read as one. */
export interface PositionProblem extends Span {
  readonly reason: string;
}

export interface PositionsRead {
  readonly positions: readonly ReadPosition[];
  readonly problems: readonly PositionProblem[];
}

/** A latitude or a longitude read from text. */
interface Coordinate extends Span {
  readonly lat: boolean;
  /** How many numbers it is written in: `5531.1N`, `55-31.1N` or `55-31-06N`. */
  readonly numbers: number;
  /** Signed degrees, or the reason the figures are not a coordinate. */
  readonly value: number | string;
}

// Degrees, then minutes with an optional decimal part of any length written with `.` or `,`,
// then the hemisphere (plan §5). Degrees and minutes are separated by `-`, `°`
// or spaces, or written together: `55-31.1N`, `55 31.1 N`, `55°31.1'N`,
// `5531.1N`. Latitude has two digits of degrees, and longitude three, or two with a separator
// (§2.6): one digit is what is left of a latitude that lost one. The
// hemisphere letter must not start a word, so `9 NM` is not read. A coordinate does not start
// right after a letter, a digit or a stop, but for the stop of a list letter: `A.38-59.17S` (SHN
// P-0083/26).
const START = String.raw`(?:(?<![\w.])|(?<=(?<![\w.])[A-Z]\.))`;
/** Figures written on to the start of a coordinate, `38O-52-55.8N` or `3*-46-06N`: where it starts is
 *  not known. */
const GLUED = /\S*\d\S*$/;
/** But not those of a name and its colon or bracket, or of an item: `O10:49°29.763N`,
 *  `(WGS84):50-24.10N` (PING AVINAV CHERBOURG 200/2025, 134/2023), `NO.3(55-31.1N`, `1)55-31.1N`. */
const NAMED = /[A-Z)]\d*\)?:$|\d[.)]?\($|^\W*\d{1,2}\)$/;
const MINUTES = String.raw`\d{2}(?:[.,]\d+)?['′]?[ \t]?`;
const SEPARATOR = String.raw`(?:-|°[ \t]?|[ \t]{1,3})`;
/** Minutes and seconds parted by hyphens, `12-02-55.0S` (DHN NAVAREA XVI), or by marks,
 *  `46°10'04.66N` (PING AVINAV BREST 359/2023). */
const SECONDS = String.raw`(?:-\d{2}-\d{2}(?:[.,]\d+)?['′"″]{0,2}|°[ \t]?\d{2}['′][ \t]?\d{2}(?:[.,]\d+)?(?:['′]{2}|["″])?)[ \t]?`;
/** A coordinate of `degrees`, `together` when written with the minutes, and its hemisphere, also in
 *  brackets, `(S)` (SHN Q-0172/26). One with more figures and its hemisphere again written on to it,
 *  `019-11W83E`, is none. */
const coordinate = (degrees: string, together: string, letters: string): RegExp =>
  new RegExp(
    String.raw`${START}(?:${degrees}(?:${SECONDS}|${SEPARATOR}${MINUTES})|${together}${MINUTES})(?:[${letters}]|\([${letters}]\))(?![A-Za-z°]|[.,'′]?\d[\d.,'′]{0,5}[${letters}](?![A-Z]))`,
    "g"
  );
const LATITUDE = coordinate(String.raw`\d{2}`, String.raw`\d{2}`, "NS");
const LONGITUDE = coordinate(String.raw`\d{2,3}`, String.raw`\d{3}`, "EW");

function coordinates(text: string, lat: boolean): Coordinate[] {
  return [...text.matchAll(lat ? LATITUDE : LONGITUDE)].map((m) => {
    const numbers = m[0].match(/\d+(?:[.,]\d+)?/g) ?? [];
    const [first = "", ...rest] = numbers;
    const digits = rest.length > 0 ? first.length : lat ? 2 : 3;
    const [minutes = "", seconds = ""] = rest.length > 0 ? rest : [first.slice(digits)];
    const degrees = Number(first.slice(0, digits));
    const size = degrees + number(minutes) / 60 + number(seconds) / 3600;
    const value =
      outOfRange(degrees, minutes, seconds, lat ? 90 : 180) ?? (/[SW]/.test(m[0]) ? -size : size);
    return {
      start: m.index,
      end: m.index + m[0].length,
      lat,
      numbers: numbers.length,
      value
    };
  });
}

/** The coordinates of `text` in its order. */
function allCoordinates(text: string): Coordinate[] {
  let end = 0;
  return [...coordinates(text, true), ...coordinates(text, false)]
    .sort((a, b) => a.start - b.start)
    .map((c) => {
      const before = GLUED.exec(text.slice(Math.max(end, c.start - 16), c.start))?.[0] ?? "";
      end = c.end;
      return before === "" || NAMED.test(before)
        ? c
        : { ...c, start: c.start - before.length, value: "figures are written on to others" };
    });
}

const number = (written: string): number => Number(written.replace(",", "."));

/** Why the figures are no coordinate, if so. The limits hold for the figures as written, not for
 *  their value: a long decimal part rounds `59.99…` up to 60 and `00.00…1` down to 0. */
function outOfRange(
  degrees: number,
  minutes: string,
  seconds: string,
  most: number
): string | undefined {
  if (Number(minutes.slice(0, 2)) >= 60) {
    return "minutes are 60 or more";
  }
  if (Number(seconds.slice(0, 2)) >= 60) {
    return "seconds are 60 or more";
  }
  return degrees > most || (degrees === most && /[1-9]/.test(minutes + seconds))
    ? `degrees are over ${most}`
    : undefined;
}

/** The signed degrees `written` gives as one whole latitude or longitude, or `undefined` (box.ts). */
export function coordinateValue(written: string, axis: "lat" | "lon"): number | undefined {
  const [one] = coordinates(written, axis === "lat");
  return one?.start === 0 && one.end === written.length && typeof one.value === "number"
    ? one.value
    : undefined;
}

const LETTER = "(?:NORTH|SOUTH|EAST|WEST|[NSEW])";
const FIGURES = String.raw`\s?\d{1,3}[-°\s]{0,3}\d{2}(?:[.,][\dO]+(?![\dO.)]))?['′]?`;
/**
 * Text that looks like a coordinate: degrees, minutes and a hemisphere in another notation or with
 * an O for a zero (`55.5167N`, `59-3.09N`, `55-2O.0N`, `40 DEGREES 21 MINUTES NORTH`), written
 * together (`553106N`), hemisphere first (`N55-57.4 E010-59.5`), without one (`28-57-41.043`,
 * `55°55'`, `55-10 012-20`), or with too few or too many figures (`41-59-1.240N`, `52-10012-20E`).
 */
const LOOKS_LIKE_ONE = new RegExp(
  String.raw`(?:${[
    // Written on to its hemisphere: figures with a hyphen or a degree sign, or a space between them.
    String.raw`(?<![\w.,'′"″°-])(?=\d[^\s°-]{0,8}[°-]\D{0,3}\d)(?=(?:\D{0,3}\d){3})[\dNSEWOX.,'′"″°-]*[NSEW](?![A-Z])`,
    String.raw`(?<![\w.,-])\d{1,3}\s\d[\dO]{0,4}(?:[.,]\d*)?['′]?[NSEW](?![A-Z])`,
    String.raw`(?<![\w.+-])(?=O?\d)[\dO]{1,3}(?:[-°.,:'\s]{1,3}|\s?DEG(?:REES?)?\s)(?:[\dO]{1,2}[.,]\d+|\d[\dO](?![\d/])(?:[-.,'′:\s]{1,3}O?\d[\dO]*)?)(?:\s?MIN(?:UTE)?S?)?['"′″°\s]{0,3}${LETTER}(?:\b|(?=[A-Z]\d))(?!-[A-Z])`,
    String.raw`(?<![\w.+-])(?:[\dO]{4,7}(?:[.,][\dO]+)?|\d{1,3}[.,]\d{3,})\s?['′°]?\s?${LETTER}(?![A-Z])(?!-[A-Z])`,
    String.raw`\b[NS]${FIGURES}[\s,;/-]{0,8}[EW]${FIGURES}`,
    String.raw`(?<![\w.-])\d{1,3}(?:[-°]\s?|\s)\d{2}(?:-\d{2})?[.,]\d+(?:\s?[A-Z]{1,2}\b(?![.):]))?`,
    String.raw`(?<![\w.-])\d{2}[-°]\d{2}[\d.,'′-]{0,6}[\s,;/-]{1,3}\d{3}[-°]\d{2}`,
    // `5510.4 02011.6`, `55.1733 20.1933`, and whole degrees, `55N 020E`.
    String.raw`(?<![\w.-])-?(?:[0-8]\d[0-5]\d(?:\d{2})?(?:[.,]\d+)?|\d{1,2}[.,]\d{3,}°?)[\s,;/]{1,3}(?:[01]\d{2}[0-5]\d(?:\d{2})?(?:[.,]\d+)?|-?\d{1,3}[.,]\d{3,})(?![\w-])`,
    String.raw`(?<![\w.-])\d{2}[NS][\s,;/-]{1,3}\d{2,3}[EW]\b`,
    String.raw`(?<![\w.-])\d{1,3}°\s?\d{1,2}(?![\d.)])`
  ].join("|")})[\w'′]*`,
  "g"
);

/** `text` with the stretches `taken`, in the order they start, filled with `fill`. Line breaks and
 *  offsets stay. */
export function without(text: string, taken: readonly Span[], fill = " "): string {
  let out = "";
  let at = 0;
  for (const { start, end } of taken) {
    const from = Math.max(at, start);
    out += text.slice(at, from) + text.slice(from, end).replace(/[^\n]/g, fill);
    at = Math.max(at, end);
  }
  return out + text.slice(at);
}

/** What stands between the latitude and the longitude of one position. */
const SEPARATORS = /^[\s,;/-]{0,8}$/;
/** What stands between two coordinates side by side, also of two positions or two sides of a box. */
const BESIDE = /^[\s,;/-]{0,8}(?:(?:TO|AND)[\s,]{1,8})?$/;

/** The coordinates in runs that stand side by side. */
function runs(text: string, all: readonly Coordinate[]): Coordinate[][] {
  const out: Coordinate[][] = [];
  for (const c of all) {
    const run = out.at(-1);
    const end = run?.at(-1)?.end;
    if (end !== undefined && c.start - end <= 24 && BESIDE.test(text.slice(end, c.start))) {
      run?.push(c);
    } else {
      out.push([c]);
    }
  }
  return out;
}

/** A word with figures right before a longitude, which may be what is left of its latitude: no bare
 *  number of one or two figures, which is a count or an item's, and no name and its colon. */
const LATITUDE_BEFORE = /(?:^|\s)(?!\(?\d{1,2}[.):]?\s|[A-Z]\S*:\s)\S*\d\S*\D{0,6}$/;
/** A distance there, `RADIUS 500M 020-00.0E`, but not `5M-38.84N 016-26.78E`. */
const A_DISTANCE = new RegExp(String.raw`${LENGTH}(?!\S*\d)`);

/** A coordinate with no other half. A longitude takes what is left of its latitude, but no distance and
 *  nothing before `from`. */
function alone(text: string, c: Coordinate, from: number): PositionProblem {
  const before = text.slice(Math.max(from, c.start - 32), c.start);
  const [left = ""] = (c.lat ? null : LATITUDE_BEFORE.exec(before)) ?? [];
  return {
    start: c.start - (A_DISTANCE.test(left) ? 0 : left.trimStart().length),
    end: c.end,
    reason: c.lat ? "a latitude with no longitude" : "a longitude with no latitude"
  };
}

/** The position `lat` and `lon` are, or what is wrong with them. */
function pair(text: string, lat: Coordinate, lon: Coordinate): ReadPosition | PositionProblem[] {
  if (!SEPARATORS.test(text.slice(lat.end, lon.start))) {
    return [alone(text, lat, 0), alone(text, lon, lat.end)];
  }
  const span = { start: lat.start, end: lon.end };
  // Else a part of one was not read: `41 20-10N 142-29-47E`, `51 0255N 118 52.34W`.
  if (lat.numbers !== lon.numbers && !(lat.numbers === 2 && lon.numbers === 1)) {
    return [{ ...span, reason: "a latitude and a longitude that are not written alike" }];
  }
  if (typeof lat.value === "string" || typeof lon.value === "string") {
    const [axis, wrong] =
      typeof lat.value === "string" ? ["latitude", lat.value] : ["longitude", lon.value];
    return [{ ...span, reason: `${axis} ${wrong}` }];
  }
  return { ...span, position: [lon.value, lat.value] };
}

/**
 * Where in `run` its positions start and end. They end where two latitudes stand side by side, as
 * the sides of a box do: which longitude belongs to which is not known from there on. After two
 * longitudes it is, if the rest goes on with a latitude and a longitude each. A run that starts
 * with a longitude has none, for the list is written longitude first, unless the latitude of that
 * longitude was not read: `half`, one with no longitude, stands before it, or other figures do,
 * maybe written on to it (`55-40.6N'016-03.5E`), or it is read as a longitude too (`56-36.09W
 * 018-59.95E`).
 */
function positionsOf(
  text: string,
  run: readonly Coordinate[],
  half: Coordinate | undefined
): [from: number, to: number] {
  const whole = run.at(-1)?.lat === false;
  const twice = run.findIndex((c, i) => i > 0 && c.lat === run[i - 1]?.lat && (c.lat || !whole));
  const to = twice === -1 ? run.length : twice;
  const [first, second] = run;
  if (first === undefined || first.lat) {
    return [0, to];
  }
  const lost =
    second?.lat === false ||
    typeof first.value === "string" ||
    (half !== undefined && first.start - half.end <= 12) ||
    LATITUDE_BEFORE.test(text.slice(Math.max(0, first.start - 32), first.start));
  return lost && run[to - 1]?.lat === false ? [1, to] : [to, to];
}

/**
 * Every position in `text`, and every piece of text that looks like one and was not read. A
 * position is a latitude and then a longitude, side by side. Where it is not known which belong
 * together none is guessed (invariant 4): `positionsOf`.
 */
export function readPositions(text: string): PositionsRead {
  const all = allCoordinates(text);
  const positions: ReadPosition[] = [];
  const problems: PositionProblem[] = [...without(text, all).matchAll(LOOKS_LIKE_ONE)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    reason: "a position in a notation that is not read"
  }));
  const rest = without(text, problems);
  let last: Coordinate | undefined;
  let end = 0;
  for (const run of runs(text, all)) {
    const [from, to] = positionsOf(text, run, last?.lat === true ? last : undefined);
    last = run.at(-1);
    run.forEach((c, i) => {
      const next = i + 1 < to ? run[i + 1] : undefined;
      if (i < from || i >= to || (c.lat ? next?.lat !== false : run[i - 1]?.lat !== true)) {
        problems.push(alone(rest, c, end));
      } else if (c.lat && next !== undefined) {
        const read = pair(text, c, next);
        if ("position" in read) {
          positions.push(read);
        } else {
          read.forEach((p) => problems.push(p));
        }
      }
      end = c.end;
    });
  }
  return { positions, problems: problems.sort((a, b) => a.start - b.start) };
}
