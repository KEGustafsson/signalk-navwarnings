/**
 * The radius grammar (plan §5): the wordings that give one position a circle.
 * shape.ts reads the radius from them; residue.ts reads their amount and unit
 * as an amount, so a radius it can read is never unread text beside a position.
 */

/** A number of up to five digits, with decimals or with a space before its thousands (`2 500`). */
const AMOUNT = String.raw`(\d{1,2} \d{3}|\d{1,5}(?:[.,]\d{1,2})?)`;
const UNIT = String.raw`(NM|NAUTICAL\s+MILES?|CABLES?|CBLS?|METRES|METERS|M)`;

/**
 * `WITHIN 2 NM OF`, `RADIUS OF 9 NM`, `RADIUS 9 NM`, `RADIUS: 5 NM`, `WITHIN 5
 * CABLES`, `2 NM RADIUS`, `5 CABLES AROUND`, `1500 METRES RADIUS`. Group 1 is
 * the amount and group 2 the unit.
 */
export const RADIUS: readonly RegExp[] = [
  new RegExp(String.raw`\b(?:WITHIN|RADIUS(?:\s+OF|:)?)\s+${AMOUNT}\s*${UNIT}\b`, "gd"),
  new RegExp(String.raw`(?<![\w.,]|\d )${AMOUNT}\s*${UNIT}\s+(?:RADIUS|AROUND)\b`, "gd")
];

/** Where the amount and unit of each radius wording in `text` stand, from the amount to the unit's end. */
export function radiusAmounts(text: string): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = [];
  for (const pattern of RADIUS) {
    for (const m of text.matchAll(pattern)) {
      const amount = m.indices?.[1];
      const unit = m.indices?.[2];
      if (amount !== undefined && unit !== undefined) {
        spans.push({ start: amount[0], end: unit[1] });
      }
    }
  }
  return spans;
}
