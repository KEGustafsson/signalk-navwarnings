/**
 * The words before a list of positions that make it an area or a line (plan §5).
 */
import { SIDE_OF_LINE } from "./extent";
import { lastEnd } from "./radius";
import type { Span } from "./words";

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

/** The text from `from` to `to` with the words of positions not read (`owned`) blanked. */
export function headingText(
  text: string,
  from: number,
  to: number,
  owned: readonly Span[]
): string {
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

/** Positive after area words, negative after line words, 0 after neither: the last one counts. */
export function headingKind(before: string): number {
  return lastEnd(AREA_WORDS, before) - lastEnd(LINE_WORDS, before);
}
