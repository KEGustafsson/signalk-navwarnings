/**
 * The words before a list of positions that make it an area or a line (plan §5).
 */
import { NUMBER_WORD } from "./amount";
import { SIDE_OF_LINE } from "./extent";
import { lastEnd } from "./radius";
import type { Span } from "./words";

/** `BOUNDED BY`, and the words that mean it: `BOUND BY` (NGA, UKHO), `DELIMITED BY` (IHM), `ENCLOSED BY`. */
export const BOUNDED_BY = String.raw`(?:BOUND(?:ED)?|ENCLOSED|ENCOMPASSED|DELIMITED)\s+BY`;
/**
 * Words before an area. `WITHIN` before a distance is none: it starts a radius (`WITHIN 5 NM OF`)
 * and the positions after it are centres, or a width either side of a line.
 */
const AREA_WORDS = new RegExp(
  String.raw`\b(?:AREAS?|${BOUNDED_BY}|WITHIN(?!\s+(?:ABOUT\s+|APPROX(?:IMATELY)?\.?\s+)?(?:\d|${NUMBER_WORD})))\b`,
  "g"
);

/** The words of a line that closes an area right before `LINES JOINING`: `BOUNDED BY LINES JOINING`. */
const CLOSED_BY = String.raw`(?<!\b(?:${BOUNDED_BY}|FORMED\s+BY|WITHIN)\s{1,4}(?:THE\s{1,4}|AN?\s{1,4})?(?:STRAIGHT\s{1,4})?)`;
/**
 * `BETWEEN` right before the first position, maybe after its number or letter, or before a word that
 * says positions follow. Before a time,
 * a date or a named place it says nothing of the list: `BETWEEN 0255 UTC AND 0411 UTC` (AMSA NAVAREA
 * X 136/26), `BETWEEN 23 NOV 26 - 12 JAN 27` (IHM NAVAREA III 0179/26), `PASSAGE BETWEEN GONAR POINT
 * AND MAMAN ISLAND, TWO LIGHTED BUOYS` (HHI 423/26).
 */
const BETWEEN_POSITIONS = String.raw`\bBETWEEN\b(?=[\s:]{1,8}(?:(?:THE|FOLLOWING|APPROX(?:IMATE(?:LY)?)?\.?|TWO)\s{1,4}){0,3}(?:(?:POSITIONS?|PSNS?|POSN?|POINTS|LOCATIONS|COORDINATES)\b|\(?(?:(?:\d{1,2}|[A-Z])[.):]\s{0,8})?$))`;
/**
 * Words before a line. `CABLES` after a number is a distance (`WITHIN 5 CABLES`), not a cable,
 * unless the number is the cable's own after `NO` or `NR` (`NO. 2 CABLE`, `NR 12 CABLES`), and
 * so is a length of cable (`110 METRES OF CABLE`, SHN P-0014/26). A centre line (`5NM EITHER
 * SIDE OF CENTRE LINE`, AMSA AUSCOAST 372/26; `CENTERLINE COORDINATES`), a dotted line (IHM
 * NAVAREA III 0169/26), a channel or track given by its width (IHM 0034/24), the line one side of which is meant (`TO NORTHERN OF LINE`, IHM
 * 0124/22), a line joining positions (`IN VICINITY OF LINE JOINING`, JCG NAVTEX 1721/15;
 * `WITHIN THREE MILES OF TRACKLINE JOINING`, NGA HYDROLANT routes in the Black Sea) and an
 * ice limit are lines: never closed into an area, which would be a smaller one. A line that
 * bounds an area is that area's edge (`AREA BOUNDED BY LINES JOINING`).
 * `ALONG THE SHORE` follows the coast, not the positions after it.
 */
const LINE_WORDS = new RegExp(
  String.raw`${BETWEEN_POSITIONS}|\bPIPELINES?\b|\bALONG\b(?!\s+THE\s+(?:SHORE|COAST))|${CLOSED_BY}\b(?:TRACK)?LINES?\s+(?:JOINING|CONNECTING)\b|(?<!(?<!\b(?:NO|NR|NUMBER)\.?\s*)\b\d+(?:[.,]\d+)?\s*(?:(?:M|METRES?|METERS?|NM|KM)\s+OF\s+)?)\bCABLES?\b|\b(?:CENT(?:RE|ER)\s*|DOTTED\s+)LINES?\b|\b(?:CHANNEL|TRACK|PATH)\s+WIDTH\b|${SIDE_OF_LINE}`,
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
