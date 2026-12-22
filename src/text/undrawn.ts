/**
 * Areas the text bounds and no shape draws (plan §5): `BOUNDED BY P1 a P2 b P3 c` leaves points
 * when the text between its corners is not a list's. The points alone would not say that the
 * warning gives an area (invariant 4).
 */
import { BOUNDED_BY } from "./heading";
import type { Extent } from "./extent";
import type { ReadShape } from "./list-shape";
import { SENTENCE_END } from "./radius";
import type { Span } from "./words";

const BOUNDS = new RegExp(String.raw`\b${BOUNDED_BY}\b`, "g");
/** The most text between `BOUNDED BY` and its first corner. */
const TO_CORNER = 80;
/** The number or letter of the first corner, whose stop ends no sentence: `I.`, `A1.`. */
const FIRST_MARK = /^[\s:]*\(?[A-Z\d]{1,4}[.):]/;

/** The index of the first of `sorted`, counted on from `i`, that is `at` or more. */
function from(sorted: readonly number[], i: number, at: number): number {
  let k = i;
  while ((sorted[k] ?? Infinity) < at) {
    k += 1;
  }
  return k;
}

/** Whether `s` is a point that stands as the first corner after a `BOUNDED BY` that ends at `end`. */
const firstCorner = (text: string, s: ReadShape, end: number): boolean =>
  s.shape.type === "Point" &&
  s.start - end <= TO_CORNER &&
  text.slice(end, s.start).replace(FIRST_MARK, " ").search(SENTENCE_END) === -1;

/**
 * Each `BOUNDED BY` whose first corner follows in its sentence and is drawn as a point, with
 * nothing else that says so: no text not read (`problems`) and no note of the shape's own up to the
 * next `BOUNDED BY`. `shapes` are in text order, a box spanning its own `BOUNDED BY`.
 */
export function undrawnAreas(
  text: string,
  shapes: readonly ReadShape[],
  problems: readonly Span[]
): Extent[] {
  const found: Extent[] = [];
  const words = [...text.matchAll(BOUNDS)];
  const starts = shapes.map((s) => s.start);
  const noted = [...problems, ...shapes.filter((s) => s.unshown !== undefined)]
    .map((s) => s.start)
    .sort((a, b) => a - b);
  let shape = 0;
  let note = 0;
  words.forEach((m, i) => {
    const [start, end] = [m.index, m.index + m[0].length];
    const to = words[i + 1]?.index ?? text.length;
    shape = from(starts, shape, end);
    note = from(noted, note, end);
    const first = shapes[shape];
    const said = (noted[note] ?? Infinity) < to || (shapes[shape - 1]?.end ?? 0) > start;
    if (first !== undefined && first.start < to && !said && firstCorner(text, first, end)) {
      found.push({ start, end: first.end, what: "an area that is not drawn" });
    }
  });
  return found;
}
