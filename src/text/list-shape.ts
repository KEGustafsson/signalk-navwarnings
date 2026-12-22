/**
 * A list of positions as the shape its heading makes it (plan §5): areas, a line or points.
 */
import type { Position, WarningShape } from "../foundation/geometry";
import { headingKind } from "./heading";
import type { ReadPosition } from "./position";
import { SENTENCE_END } from "./radius";

/** A shape read from text, with the stretch of text it was read from. */
export interface ReadShape {
  readonly shape: WarningShape;
  readonly start: number;
  readonly end: number;
  /** What the text states at `start` to `end`, or just after, that the shape does not draw. */
  readonly unshown?: { readonly what: string; readonly start: number; readonly end: number };
}

/** A position as a point, spanning its own text. */
export function point(p: ReadPosition): ReadShape {
  return { shape: { type: "Point", coordinates: p.position }, start: p.start, end: p.end };
}

function samePosition(a: Position | undefined, b: Position | undefined): boolean {
  return a !== undefined && b !== undefined && a[0] === b[0] && a[1] === b[1];
}

/**
 * The areas of a list: a list that repeats its first corner is closed there, and what follows is
 * another. `a b c d a e f g e` is two areas; one ring through all of it leaves out the water that
 * lies in both.
 */
function rings(list: readonly ReadPosition[]): ReadPosition[][] {
  const out: ReadPosition[][] = [];
  let ring: ReadPosition[] = [];
  for (const p of list) {
    ring.push(p);
    if (ring.length > 3 && samePosition(ring[0]?.position, p.position)) {
      out.push(ring);
      ring = [];
    }
  }
  return ring.length > 0 ? [...out, ring] : out;
}

/** The most text between a list and a position that may go on with it. */
const GOES_ON_SPAN = 60;
/** Words of a radius: the position after them is a centre. */
const RADIUS_WORDS = /\b(?:WITHIN|RADIUS|AROUND|CENT(?:RE|ER))/;
/** The number or letter of a next item, or a letter alone on its line. */
const NEXT_ITEM =
  /(?:^|[\s,;])\(?[A-Z\d]{1,2}[.):](?=\s)|\b[A-Z][ \t]?[-.:]\s*$|\n[ \t]*[A-Z][ \t]*\r?\n/;
/** Up to six words and then a separator, or a word that leads on and at most two more. */
const GOES_ON =
  /^\W*(?:[A-Z][\w'-]*\W+){0,6}?(?:(?:AND|TO|THEN|THENCE|VIA|THROUGH)\s+(?:[A-Z][\w'-]*\s+){0,2})$|^\W*(?:[A-Z][\w'-]*\W+){0,6}$/;

/**
 * The text from a list that ends at `end` to a position at `next` that may be its next member:
 * `c AND BY d`, `c, THENCE ALONG THE COAST TO d`. One in the same sentence, with no figure, number or
 * letter of a next item, area, line or radius word between. A separator stands before the position
 * or a word that leads on to it: `a b c d BUOY e` names something else. `ALONG` is such a word here
 * (`THENCE ALONG THE COAST TO d`), and starts no line.
 */
function goesOn(
  text: string,
  end: number,
  next: number
): { start: number; end: number } | undefined {
  const gap = text.slice(end, next);
  if (
    next >= text.length ||
    gap.length > GOES_ON_SPAN ||
    /\d/.test(gap) ||
    gap.search(SENTENCE_END) !== -1 ||
    NEXT_ITEM.test(gap) ||
    RADIUS_WORDS.test(gap) ||
    headingKind(gap.replace(/\bALONG\b/, " ")) !== 0 ||
    !(
      GOES_ON.test(gap) &&
      (/[,;)-]\s*$/.test(gap) || /\b(?:AND|TO|THEN|THENCE|VIA|THROUGH)\b/.test(gap))
    )
  ) {
    return undefined;
  }
  const lon = /^[^EW]{0,40}[EW]/.exec(text.slice(next, next + 44));
  return { start: end, end: next + (lon?.[0].length ?? 0) };
}

/**
 * One list as areas when `kind` is positive, a line when negative, else points. `next` is where
 * the text up to the next list or position not read ends: a position there that may go on with an
 * area or a line is named (`goesOn`), so neither is drawn smaller than the text states in silence.
 */
export function listShape(
  text: string,
  list: readonly ReadPosition[],
  kind: number,
  next: number
): ReadShape[] {
  const [first] = list;
  const last = list.at(-1);
  if (first === undefined || last === undefined) {
    return [];
  }
  const more = goesOn(text, last.end, next);
  if (kind > 0 && list.length >= 3) {
    return rings(list).flatMap((r) => areaShape(r, r.at(-1) === last ? more : undefined));
  }
  if (kind < 0 && list.length >= 2) {
    const shape = { type: "LineString", coordinates: list.map((p) => p.position) } as const;
    const line = { shape, start: first.start, end: last.end };
    return [
      more === undefined
        ? line
        : {
            ...line,
            unshown: { ...more, what: "a position after the line that may go on with it" }
          }
    ];
  }
  return kind > 0 && list.length === 2 ? areaShape(list, undefined) : list.map(point);
}

/**
 * The corners of one area as a polygon, closed when the text does not repeat the first; fewer
 * than three make none, and stay points that say so (`IN THE AREA BOUNDED BY: a b`, SHN R-0214/26).
 */
function areaShape(
  ring: readonly ReadPosition[],
  more: { start: number; end: number } | undefined
): ReadShape[] {
  const [first] = ring;
  const last = ring.at(-1);
  if (first === undefined || last === undefined) {
    return [];
  }
  const span = { start: first.start, end: last.end };
  const corners = ring.map((p) => p.position);
  const closed = samePosition(first.position, last.position);
  const coordinates = closed ? corners : [...corners, first.position];
  if (ring.length >= 3 && coordinates.length >= 4) {
    const area = { shape: { type: "Polygon", coordinates: [coordinates] }, ...span } as const;
    return [
      closed || more === undefined
        ? area
        : {
            ...area,
            unshown: { ...more, what: "a position after the area that may be its corner" }
          }
    ];
  }
  const what =
    ring.length === 1
      ? "a position after an area that is closed before it"
      : "an area given by two positions, which is not drawn";
  return ring.map((p, i) => (i === 0 ? { ...point(p), unshown: { what, ...span } } : point(p)));
}
