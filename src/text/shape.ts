import { EARTH_RADIUS_M, type Position, type WarningShape } from "../foundation/geometry";
import { lists, subLists, widened, type Run, type Span } from "./lists";
import type { PositionProblem, ReadPosition } from "./position";
import { RADIUS } from "./radius";

/** A shape read from text, with the stretch of text it was read from. */
export interface ReadShape {
  readonly shape: WarningShape;
  readonly start: number;
  readonly end: number;
}

const AREA_WORDS = /\b(?:AREAS?|BOUNDED\s+BY|WITHIN)\b/g;
/** Words before a line. `CABLES` after a number is a distance (`WITHIN 5 CABLES`), not a cable. */
const LINE_WORDS = /\b(?:BETWEEN|ALONG|PIPELINE)S?\b|(?<!\d\s*)\bCABLES?\b/g;

/** Where the last match of `pattern` in `text` ends, or -1. */
function lastEnd(pattern: RegExp, text: string): number {
  let end = -1;
  for (const m of text.matchAll(pattern)) {
    end = m.index + m[0].length;
  }
  return end;
}

const NM = 1852;
/** A radius over this is not a circle around one position but a misreading. */
const MAX_RADIUS_M = 50 * NM;

interface Radius {
  readonly metres: number;
  readonly start: number;
  readonly end: number;
}

/** Nautical miles, cables (a tenth of a mile) or metres. */
function unitMetres(unit: string): number {
  if (unit.startsWith("N")) {
    return NM;
  }
  return unit.startsWith("C") ? NM / 10 : 1;
}

/** How much of the text before a search is read with it, to see where a number there starts. */
const LOOK_BEHIND = 8;

/**
 * The last radius stated in `text` from `from` to `to`. The few characters
 * before `from` are read too, so the end of a number cut off there is not
 * taken for a number of its own (`50000 M` of `150000 M`).
 */
function radiusIn(text: string, from: number, to: number): Radius | undefined {
  const offset = Math.max(0, from - LOOK_BEHIND);
  const searched = text.slice(offset, to);
  let found: Radius | undefined;
  for (const pattern of RADIUS) {
    for (const m of searched.matchAll(pattern)) {
      const amount = Number((m[1] ?? "").replace(" ", "").replace(",", "."));
      const metres = amount * unitMetres(m[2] ?? "");
      const start = offset + m.index;
      // The window may end inside a word, `NM` of `NMETRES`: the unit must end where the text's word does.
      if (start < from || /\w/.test(text[start + m[0].length] ?? "")) {
        continue;
      }
      if (metres > 0 && metres <= MAX_RADIUS_M && (found === undefined || start > found.start)) {
        found = { metres, start, end: start + m[0].length };
      }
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
  const order = owners(lists(positions, problems, text), widened(problems, positions, text));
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
  order.forEach((owner, i) => {
    const to = order[i + 1]?.start ?? text.length;
    const { run } = owner;
    if (run === undefined) {
      // Not read, but its radius is its own all the same.
      const from = Math.max(taken, reserved, order[i - 1]?.end ?? 0);
      reserved = Math.max(reserved, radiusOf(text, owner, from, to)?.end ?? 0);
      return;
    }
    const from = Math.max(taken, listed);
    const read = listShapes(text, run, { from, radiusFrom: Math.max(from, reserved), to });
    for (const s of read.shapes) {
      shapes.push(s);
      taken = Math.max(taken, s.end);
    }
    reserved = Math.max(reserved, read.reach);
    listed = owner.end;
  });
  return shapes;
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

/** The words that introduce a position, `PSN`, `POS.`, `POSITION.`, `APPROX.`. */
const INTRODUCING = String.raw`(?:PSN|POSN?|POSITION|APPROX)`;
/** A word that introduces a position is followed by it: its stop ends no sentence. */
const ABBREVIATED = String.raw`\b${INTRODUCING}`;
/**
 * A sentence ends at a full stop that is not a decimal point, one between two
 * digits, and does not end an abbreviation that introduces a position.
 */
const SENTENCE_END = new RegExp(
  String.raw`(?<!\d|${ABBREVIATED})\.|(?<!${ABBREVIATED})\.(?!\d)`,
  "g"
);
/**
 * A radius that names a centre straight after it (`RADIUS OF 2 NM FROM CENTRE
 * PSN`) belongs to the position after it; a centre word later on does not count.
 */
const CENTRE = /^\s*(?:(?:FROM|OF|AROUND)\s+)?(?:THE\s+)?CENT(?:ER(?:ED)?|RED?)\b/;
/**
 * Nothing but the words that lead from a radius to the position after it:
 * `WITHIN 5 NM OF PSN`, `RADIUS OF 2 NM FROM POS.`, `WITHIN 5 NM FROM APPROX.`.
 * After `AROUND`, which the
 * radius itself ends with (`5 CABLES AROUND PSN`), no such word is needed.
 */
const INTRODUCER = String.raw`${INTRODUCING}\b\.?\s*`;
const POSITION_WORDS = String.raw`(?:THE\s+)?(?:${INTRODUCER}){0,2}`;
const LEADS_ON = new RegExp(String.raw`^\s*(?:OF|FROM|AROUND)\s+${POSITION_WORDS}$`);
/**
 * A comma and one or two position words, `AREA WITH RADIUS: 5 NM, PSN` or
 * `..., PSN APPROX.`: the position
 * after it is the centre when the radius starts a clause of its own, after
 * `AND`. Without `AND`, `PSN a, RADIUS 2 NM, PSN b`, it stays with the one before.
 */
const COMMA_LEADS_ON = new RegExp(String.raw`^\s*,\s*(?:THE\s+)?(?:${INTRODUCER}){1,2}$`);
const CLAUSE = /\bAND\b/;
/** Only the next item's number or letter between a position and a radius: `a B. RADIUS 3 NM PSN b`. */
const NEXT_ITEM = /^[\s,;]*\(?(?:[1-9]\d?|[A-Z])[.):]\s*$/;
const POSITION_WORD = new RegExp(String.raw`^\s*${POSITION_WORDS}$`);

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
  const lead = text.slice(Math.max(from, p.start - 120), p.start);
  const sentenceStart = lastEnd(SENTENCE_END, lead);
  const near = p.start - lead.length + Math.max(sentenceStart, 0);
  return forward(text, sentenceAfter(text, p.end, to), p.end, to) ?? radiusIn(text, near, p.start);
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
 * clause after `AND`, a comma and `PSN` (`... AND AREA WITH RADIUS: 5 NM, PSN b`),
 * or the next item's number or letter before it and position words after it
 * (`a B. RADIUS 3 NM PSN b`). Then a radius stated before that one is this position's.
 */
function forward(text: string, after: string, offset: number, to: number): Radius | undefined {
  const radius = radiusIn(text, offset, offset + after.length);
  if (radius === undefined || to >= text.length) {
    return radius;
  }
  const rest = text.slice(radius.end, to);
  if (rest.search(SENTENCE_END) !== -1) {
    return radius;
  }
  const around = text.slice(radius.start, radius.end).endsWith("AROUND");
  const clause = CLAUSE.test(text.slice(offset, radius.start)) && COMMA_LEADS_ON.test(rest);
  const earlier = radiusIn(text, offset, radius.start);
  const item = NEXT_ITEM.test(text.slice(earlier?.end ?? offset, radius.start));
  const nextOnes =
    CENTRE.test(rest) ||
    LEADS_ON.test(rest) ||
    clause ||
    ((around || item) && POSITION_WORD.test(rest));
  // Only the radius just before the next position is its own; one before that
  // is still this position's (`PSN a RADIUS 2 NM AND WITHIN 5 NM OF PSN b`).
  return nextOnes ? earlier : radius;
}

/** Where a list's words are searched: area and line words from `from`, a radius from `radiusFrom` to `to`. */
interface Bounds {
  readonly from: number;
  readonly radiusFrom: number;
  readonly to: number;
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
  const before = text.slice(bounds.from, first.start);
  const kind = lastEnd(AREA_WORDS, before) - lastEnd(LINE_WORDS, before);
  const parts = subLists(run, text);
  const shapes: ReadShape[] = [];
  let reach = 0;
  parts.forEach((part, i) => {
    const [only] = part.positions;
    const read: ListRead =
      only !== undefined && part.positions.length === 1
        ? lone(text, only, part.broken, {
            from: Math.max(bounds.radiusFrom, reach),
            to: parts[i + 1]?.positions[0]?.start ?? bounds.to
          })
        : { shapes: listShape(part.positions, part.broken ? 0 : kind), reach: 0 };
    for (const s of read.shapes) {
      shapes.push(s);
      reach = Math.max(reach, s.end);
    }
    reach = Math.max(reach, read.reach);
  });
  return { shapes, reach };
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
  return part.map(point);
}
