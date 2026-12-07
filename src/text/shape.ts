import { EARTH_RADIUS_M, type Position, type WarningShape } from "../foundation/geometry";
import type { ReadPosition } from "./position";

/** A shape read from text, with the stretch of text it was read from. */
export interface ReadShape {
  readonly shape: WarningShape;
  readonly start: number;
  readonly end: number;
}

/**
 * What may stand between two positions of one list: separators, `AND`, `TO`,
 * `PSN`, `POSITION`, and list numbers such as `2.`, `3)` and `(4)`, which the
 * Polish warnings glue to the longitude before them (`014-27.88E2.`).
 */
function joinsList(gap: string): boolean {
  const rest = gap
    .replace(/\b(?:AND|TO|PSN|POSN?|POSITIONS?)\b/g, " ")
    .replace(/\(?\d{1,2}[.)]/g, " ");
  return /^[\s,;:./–-]*$/.test(rest);
}

/** Positions that follow one another with only list separators between them. */
function lists(positions: readonly ReadPosition[], text: string): ReadPosition[][] {
  const runs: ReadPosition[][] = [];
  let run: ReadPosition[] = [];
  for (const p of positions) {
    const last = run[run.length - 1];
    if (last !== undefined && !joinsList(text.slice(last.end, p.start))) {
      runs.push(run);
      run = [];
    }
    run.push(p);
  }
  if (run.length > 0) {
    runs.push(run);
  }
  return runs;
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
/** `WITHIN 2 NM OF`, `RADIUS OF 9 NM`, `WITHIN 5 CABLES`, `2 NM RADIUS`, `5 CABLES AROUND`. */
const RADIUS = [
  /\b(?:WITHIN|RADIUS\s+OF)\s+(\d{1,3}(?:[.,]\d{1,2})?)\s*(NM|NAUTICAL\s+MILES?|CABLES?|CBLS?|METRES|METERS|M)\b/g,
  /(?<![\w.,])(\d{1,3}(?:[.,]\d{1,2})?)\s*(NM|CABLES?|CBLS?|METRES|METERS|M)\s+(?:RADIUS|AROUND)\b/g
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
      const metres = Number((m[1] ?? "").replace(",", ".")) * unitMetres(m[2] ?? "");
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
 * Each shape spans the text of its positions, and of its radius.
 */
export function readShapes(text: string, positions: readonly ReadPosition[]): ReadShape[] {
  const runs = lists(positions, text);
  const shapes: ReadShape[] = [];
  // Where the text the previous shape took ends: a radius stated after one
  // position belongs to it, not to the next.
  let taken = 0;
  runs.forEach((run, i) => {
    const previous = runs[i - 1];
    const from = Math.max(taken, previous?.[previous.length - 1]?.end ?? 0);
    const to = runs[i + 1]?.[0]?.start ?? text.length;
    const [only] = run;
    const read =
      only !== undefined && run.length === 1
        ? [single(text, only, from, to)]
        : listShapes(text, run, from);
    shapes.push(...read);
    taken = Math.max(taken, ...read.map((s) => s.end));
  });
  return shapes;
}

/** A sentence ends at a full stop that is not a decimal point, one between two digits. */
const SENTENCE_END = /(?<!\d)\.|\.(?!\d)/g;
/**
 * A radius that names a centre straight after it (`RADIUS OF 2 NM FROM CENTRE
 * PSN`) belongs to the position after it; a centre word later on does not count.
 */
const CENTRE = /^\s*(?:(?:FROM|OF|AROUND)\s+)?(?:THE\s+)?CENT(?:ER(?:ED)?|RED?)\b/;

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
 * The radius stated in `after`, the text just after a position, unless the
 * words straight after it name a centre and the next position, at `to`, follows
 * in the same sentence: then it is that position's.
 */
function forward(text: string, after: string, offset: number, to: number): Radius | undefined {
  const radius = radiusIn(after, offset);
  if (radius === undefined || to >= text.length) {
    return radius;
  }
  const rest = text.slice(radius.end, to);
  const sameSentence = rest.search(SENTENCE_END) === -1;
  return sameSentence && CENTRE.test(rest) ? undefined : radius;
}

/** A list of two or more positions, read with the words between `from` and the list. */
function listShapes(text: string, run: readonly ReadPosition[], from: number): ReadShape[] {
  const first = run[0];
  const last = run[run.length - 1];
  if (first === undefined || last === undefined) {
    return [];
  }
  const before = text.slice(from, first.start);
  const area = lastEnd(AREA_WORDS, before);
  const line = lastEnd(LINE_WORDS, before);
  const coordinates = run.map((p) => p.position);
  const closed = samePosition(coordinates[0], coordinates[coordinates.length - 1]);
  const ring = closed ? coordinates : [...coordinates, first.position];
  if (area > line && run.length >= 3 && ring.length >= 4) {
    return [{ shape: { type: "Polygon", coordinates: [ring] }, start: first.start, end: last.end }];
  }
  if (line > area) {
    return [{ shape: { type: "LineString", coordinates }, start: first.start, end: last.end }];
  }
  return run.map((p) => ({
    shape: { type: "Point", coordinates: p.position },
    start: p.start,
    end: p.end
  }));
}
