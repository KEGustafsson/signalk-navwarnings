/**
 * Which latitude and which longitude of a text are one position (plan §5). Latitude before
 * longitude, side by side: a pair across two positions, or across two sides of a box, is a point
 * the text does not give (invariant 4), and neither coordinate is then read.
 */

/** A latitude or a longitude read from text. */
export interface Coordinate {
  readonly start: number;
  readonly end: number;
  /** Signed degrees, or the reason the value is not one. */
  readonly value: number | string;
}

/** The most separators between two coordinates side by side. */
const BESIDE_SPAN = 8;
/** What may stand between the latitude and the longitude of one position:
 *  `55-31.1N 012-44.7E`, `55-31.1N,012-44.7E`, Niord's `55° 57.4'N - 010° 59.5'E`. */
const BESIDE = /^[ \t\r\n,;/-]{0,8}$/;
/** What may stand between two sides of a box: separators and one `TO` or `AND`. */
const SIDES_SPAN = 24;
const SIDES = /^[\s,;/-]*(?:(?:TO|AND)[\s,]+)?$/;
/** How far before a longitude its own latitude, not read, is looked for. */
const BEFORE_SPAN = 32;

/**
 * Whether the words `before` a longitude end in what may be its latitude, not read: a word with
 * figures and a mark or a letter (`55-2O.0N`, `57-28X59N`), or three figures or more, maybe with
 * one or two letters or marks, or what is left of the longitude, after it (`30-50.308N / W
 * 077-14.313W`, `56-32.01N 0 18-45.76E`). A list number, a count of one or two
 * figures (`BUOY NO 15`) and a name (`BR-42`) are none.
 */
function endsUnread(before: string): boolean {
  const words = before.split(/[\s,;/]+/).filter((w) => w !== "" && w !== "-");
  let word = words.pop() ?? "";
  if (/^(?:0\d?\W?|[A-Z]{1,2}|[^\w\s]{1,2})$/.test(word)) {
    word = words.pop() ?? "";
  }
  return /\d/.test(word) && !/^\(?\d{1,2}[.):]?$|^[A-Z]{2}/.test(word);
}

const adjacent = (text: string, a: Coordinate, b: Coordinate | undefined): boolean =>
  b !== undefined &&
  b.start >= a.end &&
  b.start - a.end <= BESIDE_SPAN &&
  BESIDE.test(text.slice(a.end, b.start));

/** Whether `a` and `b` stand like two sides of a box, `36-30N TO 37-00N`, `122-00W 123-00W`. */
const sides = (text: string, a: Coordinate | undefined, b: Coordinate | undefined): boolean =>
  a !== undefined &&
  b !== undefined &&
  b.start >= a.end &&
  b.start - a.end <= SIDES_SPAN &&
  SIDES.test(text.slice(a.end, b.start));

/** A coordinate in text order and its axis. */
interface Placed {
  readonly at: Coordinate;
  readonly lat: boolean;
}

/**
 * For each coordinate of `order`, whether it stands in a list written longitude first: a run of
 * coordinates side by side that starts with a longitude, with no latitude before it that was not
 * read, and goes on with a latitude. `012-44.7E 55-31.1N, 013-44.7E 56-31.1N` is two such
 * positions; its middle two are none.
 */
function longitudeFirst(text: string, order: readonly Placed[]): Set<Coordinate> {
  const found = new Set<Coordinate>();
  let inRun = false;
  order.forEach((c, i) => {
    const before = order[i - 1];
    const joined = before !== undefined && adjacent(text, before.at, c.at);
    if (!joined) {
      const next = order[i + 1];
      inRun =
        !c.lat &&
        next?.lat === true &&
        adjacent(text, c.at, next.at) &&
        !endsUnread(text.slice(Math.max(0, c.at.start - BEFORE_SPAN), c.at.start));
    }
    if (inRun) {
      found.add(c.at);
    }
  });
  return found;
}

/**
 * The longitude of each latitude that has one: the first after it, with nothing but separators
 * between. None where the two stand in a list written longitude first, nor where they are the
 * middle of a box's sides, two latitudes and then two longitudes (`36-30N TO 37-00N, 122-00W TO
 * 123-00W`). Both lists are in text order.
 */
export function pairs(
  text: string,
  latitudes: readonly Coordinate[],
  longitudes: readonly Coordinate[]
): Map<Coordinate, Coordinate> {
  const order: Placed[] = [
    ...latitudes.map((at) => ({ at, lat: true })),
    ...longitudes.map((at) => ({ at, lat: false }))
  ].sort((a, b) => a.at.start - b.at.start);
  const reversed = longitudeFirst(text, order);
  const found = new Map<Coordinate, Coordinate>();
  order.forEach((c, i) => {
    const [before, next, after] = [order[i - 1], order[i + 1], order[i + 2]];
    if (!c.lat || next === undefined || next.lat || !adjacent(text, c.at, next.at)) {
      return;
    }
    const box =
      before?.lat === true &&
      after?.lat === false &&
      sides(text, before.at, c.at) &&
      sides(text, next.at, after.at);
    if (!box && !reversed.has(c.at)) {
      found.set(c.at, next.at);
    }
  });
  return found;
}
