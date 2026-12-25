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
const AMOUNT = String.raw`(?<!\w|\d[.,/+-])[+-]?(?:POINT\s)?${PART}(?:(?:\s*[/-]\s*|\s+)(?:(?:AND|TO|OR|POINT)\s{1,3})?${PART}){0,4}(?:\s(?:OF\s)?AN?)?`;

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

/** Words before a distance, and after it, that make it part of what the warning covers. */
const GAP = String.raw`(?:APPROX\.|[^.\d]){0,40}?`;
const BEFORE = String.raw`\b(?:WITHIN|RADIUS|DIAMETER\s+OF|CIRC(?:LE|ULAR)|WIDTH|BERTH|ZONE|(?:SAFE(?:TY)?\s+)?DISTANCE|KEEP|REMAIN|STAY|EXTEND(?:ING|S)?\s+(?:TO\s+THE\s+)?(?:NORTH|SOUTH|EAST|WEST))${GAP}`;
const BERTH = String.raw`(?:OF\s+)?(?:(?:WIDE|SECURITY|SAFETY)\s+)*(?:BERTH|CLEARANCE|RECEIPT|ZONE)`;
const AFTER = String.raw`(?:RADIUS|AROUND|(?:(?:ON|TO|FROM)\s+)?(?:THE\s+)?(?:EITHER|EACH|BOTH)\s+SIDES?|${BERTH}|CLEAR|AWAY|OFF|FROM\s+(?:(?:THE|BOTH|EITHER)\s+)?(?:STERN|BOW|SIDES?))\b|(?=OF\s+\d{1,2}[-°\s]?\d{2})`;
/** A stop may part a distance from its berth, `10 NM. WIDE BERTH REQUESTED` (IHM NAVAREA III), but not
 *  from one with a distance of its own, `300 METRES. SAFETY ZONE 500 METRES`. */
const STOP = String.raw`\.\s+(?=${BERTH}\b(?!${GAP}${AMOUNT}(?:\s*-)?\s*${UNIT}))`;
const DISTANCE = new RegExp(
  String.raw`(?<before>${BEFORE})?(?<amount>${AMOUNT})(?:\s*-)?\s*(?<unit>${UNIT})(?:(?:\s+|${STOP})(?<after>${AFTER}))?`,
  "g"
);

/** The words of a circle before its radius: `WITHIN`, `RADIUS OF`, `WITHIN A DISTANCE OF ABOUT`. */
const CIRCLE_BEFORE =
  /^(?:WITHIN|RADIUS)(?:[\s:.]|\b(?:OF|AN?|THE|ABOUT|APPROX(?:IMATELY)?|RADIUS|DISTANCE)\b)*$/;
/** A radius over this is not a circle around one position but a misreading. */
const MAX_RADIUS_M = 50 * 1852;

export interface Distance {
  readonly start: number;
  readonly end: number;
  /** In metres, when the wording is that of a circle's radius: `WITHIN 2 NM OF`, `5 CABLES AROUND`. */
  readonly radius?: number;
}

/** The number `written` is, or 0: `1,000` may be a thousand or one, `5 TO 10` is two, and `-5` has a
 *  sign. */
function amount(written: string): number {
  return /^(?:\d{1,3} \d{3}|\d{1,5}(?:[.,]\d{1,2})?)$/.test(written)
    ? Number(written.replace(" ", "").replace(",", "."))
    : WORDS.indexOf(written) + 1;
}

/** The radius the wording `m` gives a circle, or 0. */
function radiusOf(m: RegExpMatchArray): number {
  const [before, after] = [m.groups?.before ?? "", m.groups?.after ?? ""];
  const circle = before === "" ? /^(?:RADIUS|AROUND|$)/.test(after) : CIRCLE_BEFORE.test(before);
  const unit = m.groups?.unit ?? "";
  const metres = UNITS.find(([names]) => new RegExp(`^(?:${names})$`).test(unit))?.[1] ?? 0;
  const radius = circle ? amount(m.groups?.amount ?? "") * metres : 0;
  return radius <= MAX_RADIUS_M ? radius : 0;
}

/** Each distance in `text` (read by plainText) that is part of what the warning covers. */
export function distances(text: string): Distance[] {
  const found: Distance[] = [];
  for (const m of text.matchAll(DISTANCE)) {
    if (m.groups?.before !== undefined || m.groups?.after !== undefined) {
      const span = { start: m.index, end: m.index + m[0].length };
      const radius = radiusOf(m);
      found.push(radius > 0 ? { ...span, radius } : span);
    }
  }
  return found;
}
