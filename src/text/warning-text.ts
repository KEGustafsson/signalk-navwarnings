import {
  isWellFormedShape,
  shapePositions,
  withinBBox,
  type BBox,
  type WarningGeometry
} from "../foundation/geometry";
import type { WarningKey } from "../foundation/key";
import { toIso, type IsoTime } from "../foundation/time";
import { dateTimeGroupIn, dateTimeGroupMs, UNZONED_LATE_MS } from "./dtg";
import { readCancelledWarnings, readCancelTimes, type NavWarnIdentifier } from "./identifier";
import { plainText } from "./plain";
import { readPositions, unreadNotation } from "./position";
import type { ReadShape } from "./list-shape";
import { readShapes } from "./shape";
import { readBoxes, withoutBoxes } from "./box";
import { unshownExtents } from "./extent";
import { undrawnAreas } from "./undrawn";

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
 * one is named in the reason, so the warning says what it does not show; so is
 * a wording that states an extent the shapes do not draw (extent.ts), also
 * when shapes are drawn (invariant 3).
 */
export function locateText(text: string, lang: string, serviceArea: BBox): TextLocation {
  // Read in upper case with plain separators; the offsets are those of `text`.
  const written = plainText(text);
  const boxes = readBoxes(written);
  const plain = withoutBoxes(written, boxes);
  const { positions, problems: beside } = readPositions(plain);
  const found = positions.length + beside.length + boxes.length > 0;
  const problems = found ? beside : unreadNotation(plain);
  const reasons = problems.map((p) => `${quoted(text, p.start, p.end)} is ${p.reason}`);
  const unshown: { at: number; says: string }[] = [];
  const geometry: WarningGeometry[] = [];
  const read: ReadShape[] = [...boxes, ...readShapes(plain, positions, problems)].sort(
    (a, b) => a.start - b.start
  );
  for (const r of read) {
    const inside = shapePositions(r.shape).every((p) => withinBBox(p, serviceArea));
    if (!inside || !isWellFormedShape(r.shape)) {
      reasons.push(`${quoted(text, r.start, r.end)} lies outside the source's service area`);
      continue;
    }
    const u = r.unshown;
    if (u !== undefined) {
      unshown.push({ at: u.start, says: `${quoted(text, u.start, u.end)} is ${u.what}` });
    }
    geometry.push({
      provenance: "parsed",
      shape: r.shape,
      span: { lang, start: r.start, end: r.end }
    });
  }
  if (geometry.length === 0) {
    const [first] = reasons;
    return first === undefined
      ? { geometry, unlocatedReason: "the text gives no position" }
      : {
          geometry,
          unlocatedReason: `no position could be read from the text: ${first}${more(reasons)}`
        };
  }
  const drawn = geometry.map((g) => (g.provenance === "parsed" ? g.span : { start: 0, end: 0 }));
  for (const e of [...unshownExtents(plain, drawn), ...undrawnAreas(written, read, problems)]) {
    unshown.push({ at: e.start, says: `${quoted(text, e.start, e.end)} is ${e.what}` });
  }
  const notes = unshown.sort((a, b) => a.at - b.at).map((u) => u.says);
  const parts = [
    ...(reasons[0] === undefined
      ? []
      : [`part of the text was not read as a position: ${reasons[0]}${more(reasons)}`]),
    ...(notes[0] === undefined
      ? []
      : [`the shapes do not show all the text states: ${notes[0]}${more(notes)}`])
  ];
  return parts.length === 0 ? { geometry } : { geometry, unlocatedReason: parts.join("; ") };
}

/** `, and n more` for the reasons after the first. */
function more(reasons: readonly string[]): string {
  return reasons.length > 1 ? `, and ${reasons.length - 1} more` : "";
}

export interface TextEnd {
  /** Warnings of the same authority, or of an authority the text names, that this one cancels. */
  readonly cancels: readonly WarningKey[];
  /** The latest time the text says it is cancelled at. */
  readonly validUntil?: IsoTime;
}

/**
 * What the text says about ending: the warnings it cancels, and the time it
 * cancels itself at (plan §5). A cancel time without a year takes the first
 * year that puts it after the issue, or after `anchorMs` when the issue time
 * is not known. A written year is corrected against a known issue time only:
 * against `anchorMs`, the time the source was read, it would move an end that
 * has passed a year ahead. Of several, the latest counts, so a misread never
 * ends a warning early. A time with no zone written (`282059 JAN 27`) is read at UTC-12.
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
      // A time with no zone is read at UTC-12, the latest instant it can mean. Its year is
      // chosen with the zone applied: the UTC-12 instant is the one that must follow the issue.
      const late = group.unzoned === true ? UNZONED_LATE_MS : 0;
      const ms =
        issuedMs === undefined && group.year !== undefined
          ? dateTimeGroupIn(group, group.year)
          : dateTimeGroupMs(group, (issuedMs ?? anchorMs) - late, "after");
      return ms === undefined ? ms : ms + late;
    })
    .filter((ms): ms is number => ms !== undefined);
  const cancels = readCancelledWarnings(text, id);
  return ends.length === 0
    ? { cancels }
    : { cancels, validUntil: toIso(ends.reduce((a, b) => Math.max(a, b))) };
}
