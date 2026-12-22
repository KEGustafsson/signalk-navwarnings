/**
 * Wordings that state an extent the shapes read from positions do not draw (plan §5): a width
 * either side of a line, the sea on one side of a line, a coast that closes an area, a radius no
 * circle took. locateText names each one in the reason, also when shapes are drawn, so the chart
 * never shows less than the warning covers without saying so (invariants 3, 4). A distance to
 * keep clear (`2.5 NM CLEARANCE REQUESTED`, `A SAFETY DISTANCE OF 0,5 NM`) is not drawn either
 * (plan §5), so it is named too: the shape is a platform's box and the berth asked is wider.
 */

import { DISTANCE, QUALIFIER } from "./amount";

const DIRECTION = String.raw`(?:(?:NORTH|SOUTH)[ -]?(?:EAST|WEST)|NORTH|SOUTH|EAST|WEST)(?:ERN|ERLY|WARDS?)?`;
/**
 * The sea on one side of a line: `TO NORTHERN OF LINE` (IHM NAVAREA III 0124/22), `NORTH OF THE
 * LINE`, `WEST OF A LINE`; and an ice limit, which has ice on one side (`SEA ICE LIMIT`, SHN
 * NAVAREA VI 0425/26; `ICEBERG LIMIT`, NGA NAVAREA IV 2041/26). heading.ts reads the positions after it as a line.
 */
export const SIDE_OF_LINE = String.raw`\b(?:TO\s+(?:THE\s+)?)?${DIRECTION}(?:\s+SIDE)?(?:\s+OF)?\s+(?:THE\s+|A\s+)?LINES?\b|\b(?:(?:SEA\s+)?ICE|ICEBERG)\s+(?:EDGE|LIMIT)\b`;

/** Each wording, and what it is. */
const EXTENTS: readonly (readonly [pattern: RegExp, what: string])[] = [
  // `5NM EITHER SIDE OF CENTRE LINE` (AMSA AUSCOAST 372/26), `2 NM ON EACH SIDE`.
  [
    new RegExp(
      String.raw`${DISTANCE}\s+(?:(?:ON|TO)\s+)?(?:THE\s+)?(?:EITHER|EACH|BOTH)\s+SIDES?(?:\s+OF\s+(?:THE\s+)?(?:CENT(?:RE|ER)\s*LINE|LINE|TRACK|ROUTE|CABLE|PIPELINE)S?)?`,
      "g"
    ),
    "a width that is not drawn"
  ],
  // `TRACK WIDTH: 1 NM`, `THE WIDTH OF THE DOUBLE TRACK IS 3 NM`, `CHANNEL WIDTH UP TO 200
  // METERS` (IHM NAVAREA III 0034/24).
  [
    new RegExp(
      String.raw`\b(?:(?:TRACK|CHANNEL|PATH|ROUTE|FAIRWAY|CORRIDOR)\s+)?WIDTH\b(?:[^.\d]|\.(?=\d)){0,40}?${DISTANCE}`,
      "g"
    ),
    "a width that is not drawn"
  ],
  [new RegExp(SIDE_OF_LINE, "g"), "the sea on one side of a line, which is not drawn"],
  // `46-00.9N 033-04.8E AND COASTLINE` (IHM NAVAREA III 0092/22): the area is closed with a
  // straight side where the coast closes it.
  [
    /\b(?:AND|BY)\s+(?:THE\s+)?COAST(?:LINE)?\b(?!\s+GUARD)/g,
    "a coast that bounds the area, which is not drawn"
  ],
  // A distance to keep clear: `10 MN RECEIPT REQUESTED` round a platform's box (IHM NAVAREA III
  // 0170/26), `2 MN OF BERTH`, `10 NM. WIDE BERTH`, `5-CABLE BERTH`, `1 NM SECURITY BERTH`,
  // `500 METRE SAFETY ZONE`, `2.5 NM CLEARANCE REQUESTED`.
  [
    new RegExp(
      String.raw`${DISTANCE}\.?\s+(?:OF\s+)?(?:(?:WIDE|SECURITY|SAFETY)\s+)?(?:BERTH|RECEIPT|CLEARANCE|SAFETY\s+ZONE)\b`,
      "g"
    ),
    "a distance to keep clear, which is not drawn"
  ],
  // `WIDE BERTH 1.0NM`, `A SAFETY DISTANCE OF 0,5 NM`, `SAFE DISTANCE OF 500 METERS`, `SAFETY ZONE
  // 500 METRES`.
  [
    new RegExp(
      String.raw`\b(?:(?:WIDE\s+)?BERTH|SAFE(?:TY)?\s+DISTANCE|(?:SAFETY|EXCLUSION)\s+ZONE)\s*(?:OF\s+|:\s*)?${DISTANCE}`,
      "g"
    ),
    "a distance to keep clear, which is not drawn"
  ],
  // `DISCOLOURED WATER EXTENDING SOUTH FOR 5 MILES, 2 MILE WIDE, FROM a` (JCG NAVAREA XI 326/21).
  [
    new RegExp(
      String.raw`\bEXTEND(?:ING|S)?\s+(?:TO\s+THE\s+)?${DIRECTION}\s+(?:FOR\s+)?${QUALIFIER}${DISTANCE}`,
      "g"
    ),
    "a stretch of water that is not drawn"
  ],
  // `KEEP 5 NM CLEAR OF a`.
  [
    new RegExp(
      String.raw`\b(?:KEEP|REMAIN|STAY)\s+(?:(?:AT\s+LEAST|MORE\s+THAN)\s+)?${DISTANCE}\s+(?:CLEAR|AWAY|OFF)\b`,
      "g"
    ),
    "a distance to keep clear, which is not drawn"
  ],
  // `6 NM FROM THE STERN, 4 NM FROM THE BOW AND 3 NM FROM BOTH SIDES` (SHN R-0234/26).
  [
    new RegExp(
      String.raw`${DISTANCE}\s+FROM\s+(?:THE\s+|BOTH\s+|EITHER\s+)?(?:STERN|BOW|SIDES?)\b`,
      "g"
    ),
    "a distance to keep clear, which is not drawn"
  ]
];

/**
 * `450-METRE RADIUS` (SHN P-0057/26), `RADIUS 2 MILES`, `RADIUS OF 5 NM`, `WITHIN 106 MILES OF`
 * and `446 MILES OF 09-12.35N 041-36.43W` (NGA NAVAREA IV 1194/26): over 50 NM, no circle takes
 * them. Nor does one take a unit or an amount radius.ts does not read (`WITHIN 500 YARDS OF`,
 * `RADIUS OF HALF A MILE`), or a circle given by its diameter.
 */
const RADIUS = new RegExp(
  String.raw`${DISTANCE}\s+RADIUS\b|\bRADIUS\s*(?:OF\s+|:\s*)?${QUALIFIER}${DISTANCE}|\bWITHIN\s+${QUALIFIER}${DISTANCE}(?:\s+RADIUS\b)?|${DISTANCE}\s+OF(?=\s+\d{1,3}[-\u00b0\s]{0,3}\d{2})|\bDIAMETER\s+(?:OF\s+)?${DISTANCE}(?=\s+(?:OF|FROM|AROUND|CENT))|\bCIRC(?:LE|ULAR\s+AREA)\s+(?:OF|WITH)\s+(?:AN?\s+)?(?:DIAMETER\s+(?:OF\s+)?)?${DISTANCE}`,
  "g"
);

export interface Extent {
  readonly start: number;
  readonly end: number;
  readonly what: string;
}

interface Span {
  readonly start: number;
  readonly end: number;
}

/**
 * The wordings of `text` (read by plainText) that state an extent the shapes do not draw, in
 * text order, none overlapping another. A radius counts only when no shape in `drawn` covers it,
 * so the radius of a circle drawn is not named.
 */
export function unshownExtents(text: string, drawn: readonly Span[]): Extent[] {
  const found: Extent[] = [];
  for (const [pattern, what] of EXTENTS) {
    for (const m of text.matchAll(pattern)) {
      found.push({ start: m.index, end: m.index + m[0].length, what });
    }
  }
  // Radii come in text order: walk the drawn spans by start once, keeping the furthest end of
  // those that start at or before the radius. One of them covers it when that end reaches it.
  const spans = [...drawn].sort((a, b) => a.start - b.start);
  let next = 0;
  let reach = -1;
  for (const m of text.matchAll(RADIUS)) {
    const [start, end] = [m.index, m.index + m[0].length];
    for (let s = spans[next]; s !== undefined && s.start <= start; s = spans[++next]) {
      reach = Math.max(reach, s.end);
    }
    if (reach < end) {
      found.push({ start, end, what: "a radius that is not drawn" });
    }
  }
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Extent[] = [];
  for (const e of found) {
    const last = kept[kept.length - 1];
    if (last === undefined || e.start >= last.end) {
      kept.push(e);
    }
  }
  return kept;
}
