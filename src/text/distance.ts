/**
 * Distances a warning's text states (plan §5): the radius of a circle, and the widths, radii and
 * distances to keep clear that no shape shows.
 */

/** Numbers written as one word (`WITHIN ONE MILE OF`, NGA NAVAREA XII 843/26), from one up. */
const WORDS =
  "ONE TWO THREE FOUR FIVE SIX SEVEN EIGHT NINE TEN ELEVEN TWELVE THIRTEEN FOURTEEN FIFTEEN SIXTEEN SEVENTEEN EIGHTEEN NINETEEN TWENTY".split(
    " "
  );
/** Words of a longer number, so that `TWENTY FIVE` and `HALF A` are read whole, never by one word. */
const OTHER_WORDS = "THIRTY|FORTY|FIFTY|SIXTY|SEVENTY|EIGHTY|NINETY|HUNDRED|THOUSAND|HALF|QUARTER";
const PART = String.raw`(?:\d+(?:[.,]\d+)?|\.\d+|(?:${WORDS.join("|")}|${OTHER_WORDS})(?![A-Z]))`;
const AMOUNT = String.raw`(?<!\w|\d[.,/+-])[+-]?(?:POINT\s)?${PART}(?:(?:\s*[/-]\s*|(?<!\d{4})\s+|\s+(?=[A-Z]))(?:(?:AND|TO|OR|POINT)\s{1,3})?${PART}){0,4}(?:\s(?:OF\s)?AN?)?`;

/** Each unit and its metres. `MN` is IHM's nautical mile; a mile at sea is one too. */
const UNITS: readonly (readonly [written: string, metres: number])[] = [
  [String.raw`NMI?|MN|N\.?\s?M(?:ILES?|\.)?|NAUTICAL\s+MILES?|MILES?`, 1852],
  ["CABLES?|CBLS?", 185.2],
  ["KM|KILOMET(?:RE|ER)S?", 1000],
  ["METRES?|METERS?|MTRS?|M", 1],
  ["YARDS?|YDS?", 0.9144],
  ["FEET|FOOT|FT", 0.3048]
];
const UNIT = String.raw`(?:${UNITS.map(([written]) => written).join("|")})(?![A-Z\d])`;

/** Words before a distance, and after it, that make it part of what the warning covers. The last such
 *  word counts, `WIDE BERTH REQUESTED WITHIN 1 NM OF a`, and a run of spaces is one piece of the gap. */
const GAP = String.raw`(?:APPROX\.|\s+(?!\s)|(?!\b(?:WITHIN|RADIUS)\b)[^.\d\s]){0,40}?`;
/** What may stand before `RADIUS`: `WITHIN A`, `CIRCLE WITH A`. */
const LEAD_IN = String.raw`(?:WITHIN|CIRC(?:LE|ULAR))(?:[\s:,]+(?:OF|AN?|THE|IN|WITH|AREA|CIRCLE|ABOUT|APPROX(?:\.|IMATE(?:LY)?)?)){0,6}[\s:,]+`;
const BEFORE = String.raw`\b(?:(?:${LEAD_IN})?RADIUS|WITHIN|DIAMETER\s+OF|CIRC(?:LE|ULAR)|WIDTH|BERTH|ZONE|(?:SAFE(?:TY)?\s+)?DISTANCE|KEEP|REMAIN|STAY|EXTEND(?:ING|S)?\s+(?:TO\s+THE\s+)?(?:NORTH|SOUTH|EAST|WEST))${GAP}`;
const BERTH = String.raw`(?:OF\s+)?(?:(?:WIDE|AMPLE|REQUIRED|SECURITY|SAFETY)\s+)*(?:BERTH(?:ING)?|CLEARANCE|RECEIPT|BACKUP|ZONE)`;
const AFTER = String.raw`(?:RADIUS|AROUND|(?:(?:ON|TO|FROM)\s+)?(?:THE\s+)?(?:EITHER|EACH|BOTH)\s+SIDES?|${BERTH}|CLEAR|AWAY|OFF|FROM\s+(?:(?:THE|BOTH|EITHER)\s+)?(?:STERN|BOW|SIDES?))\b|(?=OF\s+(?:\d{1,2}[-°\s]{0,2}\d{2}|\.{4}))`;
/** `500 M FROM THIS POSITION`. */
const FROM_POSITION = String.raw`FROM\b(?=\s+(?:(?:THE|THIS)\s+)?(?:PSN|POSN?|POSITION)\b)`;
/** An amount and its unit. */
export const LENGTH = String.raw`${AMOUNT}(?:\s*-)?\s*${UNIT}`;
/** Words that stand before a distance of their own: `RADIUS OF ABOUT 2 NM`. */
const OWN = String.raw`(?:RADIUS|${BERTH})(?:[\s:]|\b(?:OF|ABOUT|APPROX(?:\.|IMATE(?:LY)?)?))+${LENGTH}`;
/** What parts a distance from its words. A stop may, `10 NM. WIDE BERTH REQUESTED` (IHM NAVAREA III), but
 *  not from words with a distance of their own: `300 METRES. SAFETY ZONE 500 METRES`, `DEPTH 20 M
 *  RADIUS 2 NM`, unless that one has other words: `2 NM RADIUS 3 NM EITHER SIDE`. */
const GLUE = String.raw`(?:\s+(?!${OWN}(?!\s+(?!AROUND|OF|${OWN})(?:${AFTER})))|\.\s+(?=${BERTH}\b(?!${GAP}${LENGTH})))`;
const DISTANCE = new RegExp(
  String.raw`(?<before>${BEFORE})?(?<amount>${AMOUNT})(?:\s*-)?\s*(?<unit>${UNIT})(?:${GLUE}(?<after>${AFTER}|${FROM_POSITION}))?`,
  "g"
);

/** The words of a circle before its radius: `WITHIN A DISTANCE OF ABOUT`, `CIRCLE WITH A RADIUS OF`. */
const CIRCLE_BEFORE =
  /^(?:[\s:.,]|\b(?:WITHIN|RADIUS|CIRC(?:LE|ULAR)|AREAS?|WITH|IN|OF|AN?|THE|ABOUT|APPROX(?:IMATE(?:LY)?)?|DISTANCE)\b)*$/;
/** The words that make it a radius: `CIRCLE OF 5 NM` may give a diameter. */
const RADIUS = /RADIUS|WITHIN(?![\s\S]*(?:CIRC|AREA))/;
/** `WITHIN 5 NM EITHER SIDE OF` is a width, `WITHIN 2 NM CLEAR OF` a distance to keep. */
const NO_RADIUS = /(?:SIDES?|STERN|BOW|CLEAR|AWAY|OFF)$/;
/** A radius over this is not a circle around one position but a misreading. */
const MAX_RADIUS_M = 50 * 1852;

export interface Distance {
  readonly start: number;
  readonly end: number;
  /** In metres, when the wording is that of a circle's radius: `WITHIN 2 NM OF`, `5 CABLES AROUND`.
   *  0 when no circle may have it. */
  readonly radius?: number;
}

/** The number `written` is, or 0: `1,000` may be a thousand or one, `5 TO 10` is two, and `-5` has a
 *  sign. */
function amount(written: string): number {
  return /^(?:\d{1,3} \d{3}|\d{1,5}(?:[.,]\d{1,2})?)$/.test(written)
    ? Number(written.replace(" ", "").replace(",", "."))
    : WORDS.indexOf(written) + 1;
}

/** Whether the words `before` and `after` a distance make it the radius of a circle. */
function isRadius(before: string, after: string | undefined): boolean {
  // `SAFETY ZONE 500 M AROUND a`, `5 MILES OF a`.
  if (after === "RADIUS" || after === "AROUND" || after === "") {
    return !before.includes("DIAMETER");
  }
  return CIRCLE_BEFORE.test(before) && RADIUS.test(before) && !NO_RADIUS.test(after ?? "");
}

/** The radius the wording `m` gives a circle, 0 when no circle may have it, or `undefined` when the
 *  words are not a circle's. */
function radiusOf(m: RegExpMatchArray): number | undefined {
  if (!isRadius(m.groups?.before ?? "", m.groups?.after)) {
    return undefined;
  }
  const unit = m.groups?.unit ?? "";
  const metres = UNITS.find(([names]) => new RegExp(`^(?:${names})$`).test(unit))?.[1] ?? 0;
  const radius = amount(m.groups?.amount ?? "") * metres;
  return radius <= MAX_RADIUS_M ? radius : 0;
}

/** Each distance in `text` (read by plainText) that is part of what the warning covers. Its positions
 *  that were not read are stops. */
export function distances(text: string): Distance[] {
  const found: Distance[] = [];
  for (const m of text.matchAll(DISTANCE)) {
    if (m.groups?.before !== undefined || m.groups?.after !== undefined) {
      const radius = radiusOf(m);
      const before = m.groups.before ?? "";
      // `WITHIN THE LIMITS A) 2 NM RADIUS OF a`: words that are not the circle's are no part of it.
      const own = radius === undefined || CIRCLE_BEFORE.test(before) ? 0 : before.length;
      const span = { start: m.index + own, end: m.index + m[0].length };
      found.push(radius === undefined ? span : { ...span, radius });
    }
  }
  return found;
}
