import { EARTH_RADIUS_M, type Position, type WarningShape } from "../foundation/geometry";
import type { PositionProblem, ReadPosition } from "./position";

/** A shape read from text, with the stretch of text it was read from. */
export interface ReadShape {
  readonly shape: WarningShape;
  readonly start: number;
  readonly end: number;
}

/** A list number or letter: `2.`, `3)`, `(4)`, `B.`. */
const MARKER = /\(?(?:\d{1,2}|\b[A-Z])[.)]/g;
/** A marker just before the first position of a list, as in `1. 55-09.50N 019-45.30E`. */
const LEADING_MARKER = /(?:^|[\s:,;])\(?(?:\d{1,2}|[A-Z])[.)]\s*$/;

/**
 * What may stand between two positions of one list: separators, `AND`, `TO`,
 * `PSN`, `POSITION`, and list numbers and letters such as `2.`, `3)`, `(4)` and
 * `B.`. The Polish warnings glue the number to the longitude before it
 * (`014-27.88E2.`).
 */
function joinsList(gap: string): boolean {
  const rest = gap.replace(/\b(?:AND|TO|PSN|POSN?|POSITIONS?)\b/g, " ").replace(MARKER, " ");
  return /^[\s,;:./-]*$/.test(rest);
}

/** Positions that follow one another with only list separators between them. */
interface Run {
  readonly positions: ReadPosition[];
  /** The positions that have a list number or letter before them. */
  readonly marked: Set<ReadPosition>;
  /** A member of the list was not read as a position. */
  broken: boolean;
}

/** `gap`, which starts at `offset`, with each problem in it blanked, and whether it held one. */
function withoutProblems(
  gap: string,
  offset: number,
  problems: readonly PositionProblem[]
): [string, boolean] {
  let out = gap;
  let held = false;
  for (const q of problems) {
    if (q.start >= offset && q.end <= offset + gap.length) {
      out =
        out.slice(0, q.start - offset) + " ".repeat(q.end - q.start) + out.slice(q.end - offset);
      held = true;
    }
  }
  return [out, held];
}

/** Whether a problem stands next to the run with only list separators between. */
function besideProblem(run: Run, problems: readonly PositionProblem[], text: string): boolean {
  const first = run.positions[0];
  const last = run.positions[run.positions.length - 1];
  if (first === undefined || last === undefined) {
    return false;
  }
  return problems.some(
    (q) =>
      (q.start >= last.end && joinsList(text.slice(last.end, q.start))) ||
      (q.end <= first.start && joinsList(text.slice(q.end, first.start)))
  );
}

function lists(
  positions: readonly ReadPosition[],
  problems: readonly PositionProblem[],
  text: string
): Run[] {
  const runs: Run[] = [];
  let run: Run | undefined;
  for (const p of positions) {
    const last = run?.positions[run.positions.length - 1];
    const [gap, held] =
      last === undefined
        ? ["", false]
        : withoutProblems(text.slice(last.end, p.start), last.end, problems);
    if (run === undefined || !joinsList(gap)) {
      run = { positions: [], marked: new Set(), broken: false };
      runs.push(run);
      if (LEADING_MARKER.test(text.slice(Math.max(0, p.start - 8), p.start))) {
        run.marked.add(p);
      }
    } else {
      run.broken ||= held;
      if (gap.search(MARKER) !== -1) {
        run.marked.add(p);
      }
    }
    run.positions.push(p);
  }
  for (const each of runs) {
    each.broken ||= besideProblem(each, problems, text);
  }
  return runs;
}

/**
 * The lists a run holds. Numbers or letters that each stand before one
 * position number the corners of one list, as the Polish warnings do. Before
 * more than one position they number lists of their own, `1. <four corners>
 * 2. <four corners>`, which are not joined into one shape.
 */
function subLists(run: Run): ReadPosition[][] {
  const parts: ReadPosition[][] = [];
  for (const p of run.positions) {
    const part = parts[parts.length - 1];
    if (part === undefined || run.marked.has(p)) {
      parts.push([p]);
    } else {
      part.push(p);
    }
  }
  return run.marked.size < 2 || parts.every((part) => part.length === 1) ? [run.positions] : parts;
}

const AREA_WORDS = /\b(?:AREAS?|BOUNDED\s+BY|WITHIN)\b/g;
const LINE_WORDS = /\b(?:BETWEEN|ALONG|CABLE|PIPELINE)S?\b/g;

/** Where the last match of `pattern` in `text` ends, or -1. */
function lastEnd(pattern: RegExp, text: string): number {
  let end = -1;
  for (const m of text.matchAll(pattern)) {
    end = m.index + m[0].length;
  }
  return end;
}

const NM = 1852;
/** A number of up to five digits, with decimals or with a space before its thousands (`2 500`). */
const AMOUNT = String.raw`(\d{1,2} \d{3}|\d{1,5}(?:[.,]\d{1,2})?)`;
const UNIT = String.raw`(NM|NAUTICAL\s+MILES?|CABLES?|CBLS?|METRES|METERS|M)`;
/**
 * `WITHIN 2 NM OF`, `RADIUS OF 9 NM`, `RADIUS 9 NM`, `RADIUS: 5 NM`, `WITHIN 5
 * CABLES`, `2 NM RADIUS`, `5 CABLES AROUND`, `1500 METRES RADIUS`.
 */
const RADIUS = [
  new RegExp(String.raw`\b(?:WITHIN|RADIUS(?:\s+OF|:)?)\s+${AMOUNT}\s*${UNIT}\b`, "g"),
  new RegExp(String.raw`(?<![\w.,]|\d )${AMOUNT}\s*${UNIT}\s+(?:RADIUS|AROUND)\b`, "g")
];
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

/** The last radius stated in `text`, whose offsets start at `offset`. */
function radiusIn(text: string, offset: number): Radius | undefined {
  let found: Radius | undefined;
  for (const pattern of RADIUS) {
    for (const m of text.matchAll(pattern)) {
      const amount = Number((m[1] ?? "").replace(" ", "").replace(",", "."));
      const metres = amount * unitMetres(m[2] ?? "");
      const start = offset + m.index;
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
 * are the pieces of text `readPositions` did not read as positions.
 */
export function readShapes(
  text: string,
  positions: readonly ReadPosition[],
  problems: readonly PositionProblem[]
): ReadShape[] {
  const runs = lists(positions, problems, text);
  const shapes: ReadShape[] = [];
  // Where the text the previous shape took ends: a radius stated after one
  // position belongs to it, not to the next.
  let taken = 0;
  runs.forEach((run, i) => {
    const previous = runs[i - 1]?.positions;
    const from = Math.max(taken, previous?.[previous.length - 1]?.end ?? 0);
    const to = runs[i + 1]?.positions[0]?.start ?? text.length;
    const [only] = run.positions;
    const read =
      only !== undefined && run.positions.length === 1
        ? [single(text, only, from, to)]
        : listShapes(text, run, from);
    for (const s of read) {
      shapes.push(s);
      taken = Math.max(taken, s.end);
    }
  });
  return shapes;
}

/** `POS.`, `PSN.` and `APPROX.` are followed by the position: their stop ends no sentence. */
const ABBREVIATED = String.raw`\b(?:POSN?|PSN|APPROX)`;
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
 * `WITHIN 5 NM OF PSN`, `RADIUS OF 2 NM FROM POS.`. After `AROUND`, which the
 * radius itself ends with (`5 CABLES AROUND PSN`), no such word is needed.
 */
const LEADS_ON = /^\s*(?:OF|FROM|AROUND)\s+(?:THE\s+)?(?:(?:PSN|POSN?|POSITION)\b\.?)?\s*$/;
const POSITION_WORD = /^\s*(?:THE\s+)?(?:(?:PSN|POSN?|POSITION)\b\.?)?\s*$/;

/**
 * One position: a circle when a radius is stated in its own sentence, after it
 * or before it. Neither search crosses a full stop, the text a shape before it
 * took, or another position.
 */
function single(text: string, p: ReadPosition, from: number, to: number): ReadShape {
  const window = text.slice(p.end, Math.min(to, p.end + 60));
  const after = window.split(SENTENCE_END)[0] ?? "";
  const lead = text.slice(Math.max(from, p.start - 120), p.start);
  const sentenceStart = lastEnd(SENTENCE_END, lead);
  const near = p.start - lead.length + Math.max(sentenceStart, 0);
  const radius = forward(text, after, p.end, to) ?? radiusIn(text.slice(near, p.start), near);
  return radius === undefined
    ? { shape: { type: "Point", coordinates: p.position }, start: p.start, end: p.end }
    : {
        shape: { type: "Polygon", coordinates: [circle(p.position, radius.metres)] },
        start: Math.min(p.start, radius.start),
        end: Math.max(p.end, radius.end)
      };
}

/**
 * The radius stated in `after`, the text just after a position, unless it is
 * the next position's, at `to` in the same sentence: the words straight after
 * it name a centre, or nothing but `OF PSN` or the like stands between it and
 * that position (`WITHIN 9 NM OF PSN a AND WITHIN 5 NM OF PSN b`).
 */
function forward(text: string, after: string, offset: number, to: number): Radius | undefined {
  const radius = radiusIn(after, offset);
  if (radius === undefined || to >= text.length) {
    return radius;
  }
  const rest = text.slice(radius.end, to);
  if (rest.search(SENTENCE_END) !== -1) {
    return radius;
  }
  const around = text.slice(radius.start, radius.end).endsWith("AROUND");
  const nextOnes = CENTRE.test(rest) || LEADS_ON.test(rest) || (around && POSITION_WORD.test(rest));
  return nextOnes ? undefined : radius;
}

/**
 * A list of two or more positions, read with the words between `from` and the
 * list. A list that lost a member, one that was not read as a position, makes
 * no area and no line: its other positions are points, since a shape drawn
 * from them would not be the one the text states (invariant 4).
 */
function listShapes(text: string, run: Run, from: number): ReadShape[] {
  const first = run.positions[0];
  if (first === undefined) {
    return [];
  }
  const before = text.slice(from, first.start);
  const area = lastEnd(AREA_WORDS, before);
  const line = lastEnd(LINE_WORDS, before);
  return subLists(run).flatMap((part) => listShape(part, run.broken ? 0 : area - line));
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
  return part.map((p) => ({
    shape: { type: "Point", coordinates: p.position },
    start: p.start,
    end: p.end
  }));
}
