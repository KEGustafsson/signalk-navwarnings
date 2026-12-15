import { EARTH_RADIUS_M, type Position, type WarningShape } from "../foundation/geometry";
import { lastMarker, lists, subLists, widened, type ListPart, type Run, type Span } from "./lists";
import { SIDE_OF_LINE } from "./extent";
import type { PositionProblem, ReadPosition } from "./position";
import {
  INTRODUCING,
  SENTENCE_END,
  lastEnd,
  leadStart,
  leadingWordingStart,
  nextItemWords,
  radiusMetres,
  radiusWordings
} from "./radius";

/** A shape read from text, with the stretch of text it was read from. */
export interface ReadShape {
  readonly shape: WarningShape;
  readonly start: number;
  readonly end: number;
  /** What the text states from `start` to `end` that the shape does not draw. */
  readonly unshown?: { readonly what: string; readonly start: number; readonly end: number };
}

const AREA_WORDS = /\b(?:AREAS?|BOUNDED\s+BY|WITHIN)\b/g;
/**
 * Words before a line. `CABLES` after a number is a distance (`WITHIN 5 CABLES`), not a cable,
 * unless the number is the cable's own after `NO` or `NR` (`NO. 2 CABLE`, `NR 12 CABLES`), and
 * so is a length of cable (`110 METRES OF CABLE`, SHN P-0014/26). A centre line (`5NM EITHER
 * SIDE OF CENTRE LINE`, AMSA AUSCOAST 372/26; `CENTERLINE COORDINATES`), a dotted line (IHM
 * NAVAREA III 0169/26), the line one side of which is meant (`TO NORTHERN OF LINE`, IHM
 * 0124/22), a line joining positions (`IN VICINITY OF LINE JOINING`, JCG NAVTEX 1721/15;
 * `WITHIN THREE MILES OF TRACKLINE JOINING`, NGA HYDROLANT routes in the Black Sea) and an
 * ice limit are lines: never closed into an area, which would be a smaller one.
 */
const LINE_WORDS = new RegExp(
  String.raw`\b(?:BETWEEN|ALONG|PIPELINE)S?\b|\b(?:TRACK)?LINES?\s+(?:JOINING|CONNECTING)\b|(?<!(?<!\b(?:NO|NR|NUMBER)\.?\s*)\b\d+(?:[.,]\d+)?\s*(?:(?:M|METRES?|METERS?|NM|KM)\s+OF\s+)?)\bCABLES?\b|\b(?:CENT(?:RE|ER)\s*|DOTTED\s+)LINES?\b|${SIDE_OF_LINE}`,
  "g"
);

interface Radius {
  readonly metres: number;
  readonly start: number;
  readonly end: number;
}

/** The last radius stated in `text` from `from` to `to`, read by `radiusWordings`. */
function radiusIn(text: string, from: number, to: number): Radius | undefined {
  let found: Radius | undefined;
  for (const w of radiusWordings(text, from, to)) {
    const metres = radiusMetres(w);
    if (metres !== undefined && (found === undefined || w.start > found.start)) {
      found = { metres, start: w.start, end: w.end };
    }
  }
  return found;
}

/** A circle as a closed ring of 36 positions on the sphere. */
export function circle(centre: Position, metres: number): Position[] {
  const [lon, lat] = centre;
  const φ1 = (lat * Math.PI) / 180;
  const λ1 = (lon * Math.PI) / 180;
  const δ = metres / EARTH_RADIUS_M;
  const ring: Position[] = [];
  for (let i = 0; i < 36; i += 1) {
    const θ = (i * 10 * Math.PI) / 180;
    const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
    const λ2 =
      λ1 +
      Math.atan2(
        Math.sin(θ) * Math.sin(δ) * Math.cos(φ1),
        Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2)
      );
    const lonDeg = ((((λ2 * 180) / Math.PI + 540) % 360) + 360) % 360;
    ring.push([lonDeg - 180, (φ2 * 180) / Math.PI]);
  }
  const first = ring[0];
  return first === undefined ? ring : [...ring, first];
}

function samePosition(a: Position | undefined, b: Position | undefined): boolean {
  return a !== undefined && b !== undefined && a[0] === b[0] && a[1] === b[1];
}

/**
 * The shapes the positions of `text` stand for (plan §5). One position is a
 * point, or a circle when a radius is stated just before or after it. Three or
 * more in a list after `AREA`, `BOUNDED BY` or `WITHIN` are a polygon, closed if
 * the text does not repeat the first corner; two or more after `BETWEEN`,
 * `ALONG`, `CABLE` or `PIPELINE` are a line. Of an area word and a line word
 * before the same list, the nearer one counts. Any other list is a set of points.
 * Each shape spans the text of its positions, and of its radius. `problems`
 * are the pieces of text `readPositions` did not read as positions: one outside
 * a list keeps the radius a position there would have, so no other position
 * takes it (invariant 4).
 */
export function readShapes(
  text: string,
  positions: readonly ReadPosition[],
  problems: readonly PositionProblem[]
): ReadShape[] {
  const spans = widened(problems, positions, text);
  const order = owners(lists(positions, spans, text), spans);
  const shapes: ReadShape[] = [];
  // Where the text the previous shape took ends: a radius stated after one
  // position belongs to it, not to the next.
  let taken = 0;
  let listed = 0;
  // Where the radius of the last position not read, or drawn as a point because
  // its list lost a member, ends. Only a radius search starts after it: it
  // bounds no search for an area word, so a list that lost its first corner, or
  // follows a centre not read, stays an area.
  let reserved = 0;
  // The radius words of each position not read: they are its own, and no heading of a list.
  // Those that end before the next list's words start are dropped, so each is looked at by the
  // lists up to the first one after it only, and the cost grows with the text.
  let live: Span[] = [];
  order.forEach((owner, i) => {
    const to = order[i + 1]?.start ?? text.length;
    const { run } = owner;
    if (run === undefined) {
      // Not read, but its radius is its own all the same.
      const from = Math.max(taken, reserved, order[i - 1]?.end ?? 0);
      const radius = radiusOf(text, owner, from, to);
      reserved = Math.max(reserved, radius?.end ?? 0);
      live.push(ownWords(text, owner, from, radius));
      return;
    }
    const from = Math.max(taken, listed);
    // A radius written before the list's own number or letter is not its own, the first
    // list's as any other's (`RADIUS: 9 NM (B) b`).
    const mark = lastMarker(text, order[i - 1]?.end ?? 0, owner.start) ?? 0;
    const radiusFrom = Math.max(from, reserved, mark);
    // The words of positions not read before `from` end before it: no heading reads them again.
    live = live.filter((o) => o.end > from);
    const read = listShapes(text, run, { from, radiusFrom, to, owned: live });
    for (const s of read.shapes) {
      shapes.push(s);
      taken = Math.max(taken, s.end);
    }
    reserved = Math.max(reserved, read.reach);
    listed = owner.end;
  });
  return shapes;
}

/**
 * The words of a position not read: its radius, wherever written, and the radius words before
 * it whether a circle may have them or not (`WITHIN 9 NM OF PSN`, `AREA WITH RADIUS 51.5 NM,
 * PSN`), as `ownStart` takes them for a position read.
 */
function ownWords(text: string, p: Span, from: number, radius: Radius | undefined): Span {
  const lead = leadingWordingStart(text, p.start, from) ?? p.start;
  return {
    start: Math.min(p.start, lead, radius?.start ?? p.start),
    end: Math.max(p.end, radius?.end ?? p.end)
  };
}

/** The text from `from` to `to` with the words of positions not read (`owned`) blanked. */
function headingText(text: string, from: number, to: number, owned: readonly Span[]): string {
  const cuts = owned
    .map((o) => ({ start: Math.max(o.start, from), end: Math.min(o.end, to) }))
    .filter((c) => c.start < c.end)
    .sort((a, b) => a.start - b.start);
  // Joined once: rebuilding the whole heading for each span copied it once per span, so the
  // cost grew with the square of the text when many positions were not read.
  const pieces: string[] = [];
  let at = from;
  for (const c of cuts) {
    if (c.end > at) {
      const start = Math.max(c.start, at);
      pieces.push(text.slice(at, start), " ".repeat(c.end - start));
      at = c.end;
    }
  }
  pieces.push(text.slice(at, Math.max(at, to)));
  return pieces.join("");
}

/** A list of positions, or a position that was not read (`run` undefined), and its text. */
interface Owner {
  readonly run?: Run;
  readonly start: number;
  readonly end: number;
}

/**
 * The runs and, in text order between them, the problems outside every run,
 * each widened to the whole coordinate it is part of (`widened`). A problem
 * within a run is a member it lost; `listShapes` reads those.
 */
function owners(runs: readonly Run[], problems: readonly Span[]): Owner[] {
  const out: Owner[] = [];
  let next = 0;
  for (const run of runs) {
    const first = run.positions[0];
    const last = run.positions[run.positions.length - 1];
    if (first === undefined || last === undefined) {
      continue;
    }
    for (; next < problems.length && (problems[next]?.start ?? Infinity) < first.start; next += 1) {
      const p = problems[next];
      if (p !== undefined && p.end <= first.start) {
        out.push({ start: p.start, end: p.end });
      }
    }
    while (next < problems.length && (problems[next]?.start ?? Infinity) < last.end) {
      next += 1;
    }
    out.push({ run, start: first.start, end: last.end });
  }
  for (const p of problems.slice(next)) {
    out.push({ start: p.start, end: p.end });
  }
  return out;
}

/**
 * A radius that names a centre straight after it (`RADIUS OF 2 NM FROM CENTRE
 * PSN`) belongs to the position after it; a centre word later on does not count.
 */
const CENTRE = /^\s*(?:(?:FROM|OF|AROUND)\s+)?(?:THE\s+)?CENT(?:ER(?:ED)?|RED?)\b/;
/**
 * Nothing but the words that lead from a radius to the position after it:
 * `WITHIN 5 NM OF PSN`, `RADIUS OF 2 NM FROM POS.`, `WITHIN 5 NM FROM APPROX.`, each word maybe
 * with a stop or a colon, as the lists read them (`POSN:`).
 * After `AROUND`, which the
 * radius itself ends with (`5 CABLES AROUND PSN`), no such word is needed.
 */
const INTRODUCER = String.raw`${INTRODUCING}\b[.:]?\s*`;
const POSITION_WORDS = String.raw`(?:THE\s+)?(?:${INTRODUCER}){0,2}`;
const LEADS_ON = new RegExp(String.raw`^\s*(?:OF|FROM|AROUND)\s+${POSITION_WORDS}$`);
/**
 * A comma and one or two position words, `AREA WITH RADIUS: 5 NM, PSN` or
 * `..., PSN APPROX.`: the position
 * after it is the centre when the radius starts a clause of its own, after
 * `AND`; so is one after position words alone (`... AND RADIUS 5 NM PSN b`).
 * Without `AND`, `PSN a, RADIUS 2 NM, PSN b`, it stays with the one before.
 */
const COMMA_LEADS_ON = new RegExp(String.raw`^\s*,\s*(?:THE\s+)?(?:${INTRODUCER}){1,2}$`);
/**
 * A comma alone, `... AND RADIUS: 5 NM, b`: it leads on after `AND` or the next item's
 * number or letter, as plan §5 has it, but not after `AROUND`, where `5 CABLES AROUND, b`
 * closes the radius of the position before.
 */
const COMMA_ALONE = /^\s*,\s*$/;
const CLAUSE = /\bAND\b/;
const POSITION_WORD = new RegExp(String.raw`^\s*${POSITION_WORDS}$`);

/**
 * Whether `rest`, the text from a radius to the next position, leads on to that position:
 * a centre word, `OF PSN` or the like, or, after `AND` or the next item's number or letter
 * (`opened`), or after `AROUND`, position words, maybe after a comma, or after `AND` or the
 * next item's number or letter a comma alone.
 */
function leadsToNext(rest: string, opened: boolean, around: boolean): boolean {
  const leadsOn = POSITION_WORD.test(rest) || COMMA_LEADS_ON.test(rest);
  return (
    CENTRE.test(rest) ||
    LEADS_ON.test(rest) ||
    ((opened || around) && leadsOn) ||
    (opened && COMMA_ALONE.test(rest))
  );
}

/**
 * One position: a circle when a radius is stated in its own sentence, after it
 * or before it. Neither search crosses a full stop, the text a shape before it
 * took, or another position.
 */
function single(text: string, p: ReadPosition, from: number, to: number): ReadShape {
  const radius = radiusOf(text, p, from, to);
  return radius === undefined
    ? point(p)
    : {
        shape: { type: "Polygon", coordinates: [circle(p.position, radius.metres)] },
        start: Math.min(p.start, radius.start),
        end: Math.max(p.end, radius.end)
      };
}

/** The radius of the position written from `p.start` to `p.end`, searched between `from` and `to`. */
function radiusOf(
  text: string,
  p: { readonly start: number; readonly end: number },
  from: number,
  to: number
): Radius | undefined {
  return (
    forward(text, sentenceAfter(text, p.end, to), p.end, to) ??
    radiusIn(text, leadStart(text, p.start, from), p.start) ??
    backReference(text, p.end, to)
  );
}

/** How far after a position a radius that names it again is looked for. */
const BACK_REACH = 120;
/** Words after a radius that name the position before it again, with no position after them. */
const NAMES_POSITION_BEFORE =
  /\s*(?:FROM|AROUND|OF)\s+(?:THE\s+)?(?:SAME\s+|ABOVE\s+|THIS\s+|THAT\s+|SAID\s+)?(?:POSITION|PSN|POSN?|POINT)\b(?!\s*(?:[.:]\s*)?\d)/y;

/** Whether the words after a radius ending at `at` name the position before it again. */
function namesPositionBefore(text: string, at: number): boolean {
  // Read past `to` and to the end of the text: a position after the words is their own centre.
  NAMES_POSITION_BEFORE.lastIndex = at;
  return NAMES_POSITION_BEFORE.test(text);
}

/**
 * Whether a list number or letter stands from `from` to `to`, words in brackets left out: the
 * `84)` of `(WGS 84)` is no item's (HHI 437/26), the `D)` and `(D)` of an item are.
 */
function markedBetween(text: string, from: number, to: number): boolean {
  const gap = text.slice(from, to).replace(/\([^()]*\s[^()]*\)/g, (b) => " ".repeat(b.length));
  return lastMarker(gap, 0, gap.length) !== undefined;
}

/**
 * A radius in the sentence after the position that names it again instead of giving a centre:
 * `IN POSITION 45-03,7N 013-07,6E. NAVIGATION IN RADIUS 2 MILES FROM POSITION, PROHIBITED.` (HHI
 * 436/26, 437/26). Only the first radius in reach, before `to` and before any other position,
 * with no list number or letter between: after `D)` the radius is D's.
 */
function backReference(text: string, end: number, to: number): Radius | undefined {
  const limit = Math.min(to, end + BACK_REACH);
  const [w] = radiusWordings(text, end, limit).sort((a, b) => a.start - b.start);
  const metres = w === undefined ? undefined : radiusMetres(w);
  return w === undefined ||
    metres === undefined ||
    markedBetween(text, end, w.start) ||
    !namesPositionBefore(text, w.end)
    ? undefined
    : { metres, start: w.start, end: w.end };
}

/** The text from `end` to the end of its sentence, `to` or 60 characters on, whichever is first. */
function sentenceAfter(text: string, end: number, to: number): string {
  return text.slice(end, Math.min(to, end + 60)).split(SENTENCE_END)[0] ?? "";
}

/**
 * The radius stated in `after`, the text just after a position, unless it is
 * the next position's, at `to` in the same sentence: the words straight after
 * it name a centre, or nothing but `OF PSN` or the like stands between it and
 * that position (`WITHIN 9 NM OF PSN a AND WITHIN 5 NM OF PSN b`), or, in a
 * clause after `AND`, position words, maybe after a comma (`... AND AREA WITH RADIUS:
 * 5 NM, PSN b`, `... AND RADIUS 5 NM PSN b`),
 * or the next item's number or letter before it and position words after it
 * (`a B. RADIUS 3 NM PSN b`). Then a radius stated before that one is this position's.
 */
function forward(text: string, after: string, offset: number, to: number): Radius | undefined {
  const radius = radiusIn(text, offset, offset + after.length);
  if (radius === undefined) {
    return undefined;
  }
  const earlier = radiusIn(text, offset, radius.start);
  // The next item's number or letter, maybe with words after it, as the lists read it:
  // `a B. RADIUS 3 NM PSN b`, `a (B) AREA WITH APPROX. RADIUS: 3 NM, PSN b`. With no
  // position after it, read or not, the radius is that item's, which has none: `a D)
  // RADIUS: 5 NM,` leaves `a` a point.
  const item = nextItemWords(text.slice(earlier?.end ?? offset, radius.start), true);
  if (to >= text.length) {
    return item ? earlier : radius;
  }
  const rest = text.slice(radius.end, to);
  if (rest.search(SENTENCE_END) !== -1) {
    return radius;
  }
  const around = text.slice(radius.start, radius.end).endsWith("AROUND");
  const clause = CLAUSE.test(text.slice(offset, radius.start));
  const nextOnes = leadsToNext(rest, clause || item, around);
  // Only the radius just before the next position is its own; one before that
  // is still this position's (`PSN a RADIUS 2 NM AND WITHIN 5 NM OF PSN b`).
  return nextOnes ? earlier : radius;
}

/**
 * Where a list's words are searched: area and line words from `from`, except the words of
 * positions not read (`owned`), a radius from `radiusFrom` to `to`.
 */
interface Bounds {
  readonly from: number;
  readonly radiusFrom: number;
  readonly to: number;
  readonly owned: readonly Span[];
}

/** The shapes of a list, and where the text they and the radii they keep take ends. */
interface ListRead {
  readonly shapes: readonly ReadShape[];
  readonly reach: number;
}

/**
 * A list of positions, read with the words between `from` and the list. A list
 * that lost a member, one that was not read as a position, makes no area, no
 * line and no circle: its other positions are points, since a shape drawn from
 * them would not be the one the text states (invariant 4). A part of one
 * position is read by `lone`, its radius searched no further back than the
 * shape or radius before it and no further on than the next part.
 */
function listShapes(text: string, run: Run, bounds: Bounds): ListRead {
  const first = run.positions[0];
  if (first === undefined) {
    return { shapes: [], reach: 0 };
  }
  const parts = subLists(run, text, { from: bounds.radiusFrom, to: bounds.to });
  const shapes: ReadShape[] = [];
  const heading = (to: number): number => kindOf(headingText(text, bounds.from, to, bounds.owned));
  let kind = heading(first.start);
  let reach = 0;
  parts.forEach((part, i) => {
    const read = partShapes(text, part, kind, {
      from: Math.max(bounds.radiusFrom, reach),
      to: parts[i + 1]?.positions[0]?.start ?? bounds.to
    });
    for (const s of read.shapes) {
      shapes.push(s);
      reach = Math.max(reach, s.end);
    }
    reach = Math.max(reach, read.reach);
    if (i === 0 && part.positions.length === 1) {
      kind = heading(ownStart(text, wordsFrom(bounds), first, read.shapes));
    }
  });
  return { shapes, reach };
}

/** Positive after area words, negative after line words, 0 after neither: the last one counts. */
function kindOf(before: string): number {
  return lastEnd(AREA_WORDS, before) - lastEnd(LINE_WORDS, before);
}

/**
 * Where the words of a list's first part start, searched from `from`, when it is
 * one position: at the number or letter before it and the radius words before
 * it, or where those start when it has none. The radius words count whether a
 * circle took them or not: a point that lost its list, or a radius no circle
 * takes (`WITHIN 51.5 NM`), has them too. The words from there are that
 * position's, so they do not make the next parts an area or a line: in `ALONG
 * LINES A. WITHIN 9 NM OF PSN a B. b c d` and `ALONG LINES A. AREA WITH RADIUS 9
 * NM CENTRED PSN a B. b c d`, the words after `A.` are a's and `b c d` is a line.
 */
function ownStart(
  text: string,
  from: number,
  first: ReadPosition,
  read: readonly ReadShape[]
): number {
  // Its own number or letter bounds its words: radius words before it are another item's
  // (`A. WITHIN 9 NM OF PSN <not read> ALONG LINES B. b C. c d`).
  const mark = lastMarker(text, from, first.start);
  let start = Math.min(
    first.start,
    leadingWordingStart(text, first.start, mark ?? from) ?? Infinity
  );
  for (const s of read) {
    start = Math.min(start, s.start);
  }
  return mark === undefined ? (lastMarker(text, from, start) ?? start) : Math.min(mark, start);
}

/** Where the words of a list's own first part may start: after the words of positions not read before it. */
function wordsFrom(bounds: Bounds): number {
  let from = bounds.from;
  for (const o of bounds.owned) {
    if (o.end <= bounds.to) {
      from = Math.max(from, o.end);
    }
  }
  return from;
}

/**
 * One part of a list, its radius searched from `from` to `to`. A part that lost
 * a member is points, else an area or a line. Either way the radius stated
 * after its last position is not the next part's: `a <not read> b 9 NM RADIUS c`
 * and `A. a b c RADIUS: 9 NM (B) d` leave `c` and `d` points.
 */
function partShapes(
  text: string,
  part: ListPart,
  kind: number,
  window: { readonly from: number; readonly to: number }
): ListRead {
  const [only] = part.positions;
  if (only !== undefined && part.positions.length === 1) {
    return lone(text, only, part.broken, window);
  }
  const last = part.positions.at(-1);
  const reach = last === undefined ? 0 : (radiusOf(text, last, window.from, window.to)?.end ?? 0);
  return { shapes: listShape(part.positions, part.broken ? 0 : kind), reach };
}

/**
 * One position on its own, as `single` reads it. When its list lost a member it
 * is a point, but the radius stated for it is still its own, so the position
 * after it does not take it.
 */
function lone(
  text: string,
  p: ReadPosition,
  broken: boolean,
  { from, to }: { readonly from: number; readonly to: number }
): ListRead {
  if (!broken) {
    const shape = single(text, p, from, to);
    return { shapes: [shape], reach: shape.end };
  }
  return { shapes: [point(p)], reach: radiusOf(text, p, from, to)?.end ?? p.end };
}

/** A position as a point, spanning its own text. */
function point(p: ReadPosition): ReadShape {
  return { shape: { type: "Point", coordinates: p.position }, start: p.start, end: p.end };
}

/** One list as a polygon when `kind` is positive, a line when negative, else points. */
function listShape(part: readonly ReadPosition[], kind: number): ReadShape[] {
  const first = part[0];
  const last = part[part.length - 1];
  if (first === undefined || last === undefined) {
    return [];
  }
  const coordinates = part.map((p) => p.position);
  const closed = samePosition(coordinates[0], coordinates[coordinates.length - 1]);
  const ring = closed ? coordinates : [...coordinates, first.position];
  if (kind > 0 && part.length >= 3 && ring.length >= 4) {
    return [{ shape: { type: "Polygon", coordinates: [ring] }, start: first.start, end: last.end }];
  }
  if (kind < 0 && part.length >= 2) {
    return [{ shape: { type: "LineString", coordinates }, start: first.start, end: last.end }];
  }
  const points = part.map(point);
  // `IN THE AREA BOUNDED BY: a b` (SHN R-0214/26): an area the two points do not draw.
  const [one] = points;
  const unshown = {
    what: "an area given by two positions, which is not drawn",
    start: first.start,
    end: last.end
  };
  return kind > 0 && part.length === 2 && one !== undefined
    ? [{ ...one, unshown }, ...points.slice(1)]
    : points;
}
