import {
  isWellFormedShape,
  shapePositions,
  withinBBox,
  type BBox,
  type WarningGeometry
} from "../foundation/geometry";
import type { WarningKey } from "../foundation/key";
import { toIso, type IsoTime } from "../foundation/time";
import { dateTimeGroupIn, dateTimeGroupMs, type DateTimeGroup } from "./dtg";
import { readCancelledWarnings, readCancelTimes, type NavWarnIdentifier } from "./identifier";
import { plainText } from "./plain";
import { readPositions } from "./position";
import { readShapes } from "./shape";

export interface TextLocation {
  /** Parsed shapes, each with the span of text it was read from. */
  readonly geometry: readonly WarningGeometry[];
  /** Why there is no shape, or why some of the text was not read as one. */
  readonly unlocatedReason?: string;
}

function quoted(text: string, start: number, end: number): string {
  return `"${text.slice(start, end).replace(/\s+/g, " ").trim()}"`;
}

/**
 * The shapes in a warning's text in language `lang` (plan §5). A shape with a
 * position outside `serviceArea` is not used: a misread position is not put on
 * the chart (invariant 4). Text that looks like a position and is not read as
 * one is named in the reason, so the warning says what it does not show.
 */
export function locateText(text: string, lang: string, serviceArea: BBox): TextLocation {
  // Read in upper case with plain separators; the offsets are those of `text`.
  const plain = plainText(text);
  const { positions, problems } = readPositions(plain);
  const reasons = problems.map((p) => `${quoted(text, p.start, p.end)} is ${p.reason}`);
  const geometry: WarningGeometry[] = [];
  for (const read of readShapes(plain, positions, problems)) {
    const inside = shapePositions(read.shape).every((p) => withinBBox(p, serviceArea));
    if (!inside || !isWellFormedShape(read.shape)) {
      reasons.push(`${quoted(text, read.start, read.end)} lies outside the source's service area`);
      continue;
    }
    geometry.push({
      provenance: "parsed",
      shape: read.shape,
      span: { lang, start: read.start, end: read.end }
    });
  }
  const first = reasons[0];
  if (first === undefined) {
    return geometry.length > 0
      ? { geometry }
      : { geometry, unlocatedReason: "the text gives no position" };
  }
  const more = reasons.length > 1 ? `, and ${reasons.length - 1} more` : "";
  const what =
    geometry.length > 0
      ? "part of the text was not read as a position"
      : "no position could be read from the text";
  return { geometry, unlocatedReason: `${what}: ${first}${more}` };
}

export interface TextEnd {
  /** Warnings of the same authority, or of an authority the text names, that this one cancels. */
  readonly cancels: readonly WarningKey[];
  /** The latest time the text says it is cancelled at. */
  readonly validUntil?: IsoTime;
}

/** A warning that runs this many years past the year it is numbered in is not believed. */
const YEARS_AHEAD = 10;

function withoutYear(group: DateTimeGroup): DateTimeGroup {
  const { year: _year, ...rest } = group;
  return rest;
}

/**
 * The year written after an end time, `undefined` for none, or `null` when the
 * time is no end. A year before the one the warning is numbered in is not its
 * end's year but a number after the month (`091100 UTC DEC 09 DEC`, `DEC
 * 0800-1400`), and the time is read as if it had none. A year more than
 * `YEARS_AHEAD` past it is no year the warning ends in: the time sets no end,
 * and the warning stays until it is cancelled or no longer listed.
 */
function writtenYear(group: DateTimeGroup, id: NavWarnIdentifier): number | undefined | null {
  if (group.year === undefined || group.year < id.year) {
    return undefined;
  }
  return group.year > id.year + YEARS_AHEAD ? null : group.year;
}

/**
 * What the text says about ending: the warnings it cancels, and the time it
 * cancels itself at (plan §5). A cancel time without a year takes the first
 * year that puts it after the issue, or after `anchorMs` when the issue time
 * is not known. A written year is corrected against a known issue time only:
 * against `anchorMs`, the time the source was read, it would move an end that
 * has passed a year ahead. Of several, the latest counts, so a misread never
 * ends a warning early.
 */
export function readTextEnd(
  written: string,
  id: NavWarnIdentifier,
  issuedMs: number | undefined,
  anchorMs: number
): TextEnd {
  const text = plainText(written);
  const ends = readCancelTimes(text)
    .map((group) => {
      const year = writtenYear(group, id);
      if (year === null) {
        return undefined;
      }
      const read = year === undefined ? withoutYear(group) : group;
      return issuedMs === undefined && year !== undefined
        ? dateTimeGroupIn(read, year)
        : dateTimeGroupMs(read, issuedMs ?? anchorMs, "after");
    })
    .filter((ms): ms is number => ms !== undefined);
  const cancels = readCancelledWarnings(text, id);
  return ends.length === 0
    ? { cancels }
    : { cancels, validUntil: toIso(ends.reduce((a, b) => Math.max(a, b))) };
}
