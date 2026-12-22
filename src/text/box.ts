import type { Position, WarningShape } from "../foundation/geometry";
import { coordinateValue } from "./position";

/**
 * A box written by its sides (plan §5): `AREA BOUNDED BY 39-36.00 S TO 41-00.00 S AND 146-36.00 E
 * TO 146-57.00 E` (AMSA AUSCOAST 387/26; also 120, 352, 369, 371/26), `AREA BETWEEN 31-47-12N
 * 32-20-12N AND 128-45-52E 129-09-52E` (JCG NAVTEX 2267/26). Two latitudes, then two longitudes,
 * each read as `readPositions` reads one.
 */
const SIDE = String.raw`(\d{1,3}[^A-Z\n]{0,16}?(?:[NSEW]|\([NSEW]\)))(?![A-Za-z])`;
/** What stands between two sides of one axis. */
const TO = String.raw`(?:\s*(?:TO|AND|-|,)\s*|\s+)`;
const BOX = new RegExp(
  String.raw`\b(?:BOUND(?:ED)?\s+BY|BETWEEN):?\s+(?:(?:LATITUDES?|PARALLELS)\s+)?${SIDE}${TO}${SIDE}(?:\s*,\s*|\s+)(?:AND\s+)?(?:(?:LONGITUDES?|MERIDIANS)\s+)?${SIDE}${TO}${SIDE}`,
  "g"
);

export interface ReadBox {
  readonly shape: WarningShape;
  /** From `BOUNDED` or `BETWEEN` to the end of the last longitude. */
  readonly start: number;
  readonly end: number;
}

/**
 * Each box in `text` (read by plainText) as a closed rectangle, spanning the whole phrase. A box
 * whose sides are not two latitudes and two longitudes, or whose longitudes are more than 180°
 * apart, is not read, and its coordinates stay for `readPositions` to name.
 */
export function readBoxes(text: string): ReadBox[] {
  const boxes: ReadBox[] = [];
  if (!/BOUND|BETWEEN/.test(text)) {
    return boxes;
  }
  for (const m of text.matchAll(BOX)) {
    const lats = [m[1], m[2]].map((w) => coordinateValue((w ?? "").trim(), "lat"));
    const lons = [m[3], m[4]].map((w) => coordinateValue((w ?? "").trim(), "lon"));
    const [s, n] = sorted(lats);
    const [w, e] = sorted(lons);
    if (s === undefined || n === undefined || w === undefined || e === undefined) {
      continue;
    }
    if (s === n || w === e || e - w > 180) {
      continue;
    }
    const ring: Position[] = [
      [w, s],
      [e, s],
      [e, n],
      [w, n],
      [w, s]
    ];
    boxes.push({
      shape: { type: "Polygon", coordinates: [ring] },
      start: m.index,
      end: m.index + m[0].length
    });
  }
  return boxes;
}

/** Both values from low to high, or none when either is not a value. */
function sorted(values: readonly (number | undefined)[]): [number?, number?] {
  const [a, b] = values;
  return a === undefined || b === undefined ? [] : [Math.min(a, b), Math.max(a, b)];
}

/** `text` with each box blanked, line breaks kept, so the offsets stay those of `text`. */
export function withoutBoxes(text: string, boxes: readonly ReadBox[]): string {
  let out = "";
  let at = 0;
  for (const b of boxes) {
    out += text.slice(at, b.start) + text.slice(b.start, b.end).replace(/[^\n]/g, " ");
    at = b.end;
  }
  return out + text.slice(at);
}
