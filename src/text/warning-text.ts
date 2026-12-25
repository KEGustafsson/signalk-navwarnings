import {
  isWellFormedShape,
  shapePositions,
  withinBBox,
  type BBox,
  type WarningGeometry
} from "../foundation/geometry";
import type { WarningKey } from "../foundation/key";
import { toIso, type IsoTime } from "../foundation/time";
import { readBoxes } from "./box";
import { distances } from "./distance";
import { dateTimeGroupIn, dateTimeGroupMs, UNZONED_LATE_MS } from "./dtg";
import { readCancelledWarnings, readCancelTimes, type NavWarnIdentifier } from "./identifier";
import { plainText } from "./plain";
import { readPositions, without, type Span } from "./position";
import { readShapes, type ReadShape, type Remark } from "./shape";

export interface TextLocation {
  /** Parsed shapes, each with the span of text it was read from. */
  readonly geometry: readonly WarningGeometry[];
  /** Why there is no shape, or what the text states and the shapes do not show. */
  readonly unlocatedReason?: string;
}

/** Water that no shape read from positions shows, distances aside: the sea on one side of a line
 *  (`TO NORTHERN OF LINE`, IHM NAVAREA III 0124/22; an ice limit), a coast that closes an area. */
const EXTENTS: readonly (readonly [pattern: RegExp, what: string])[] = [
  [
    /\b(?:TO\s+(?:THE\s+)?)?(?:(?:NORTH|SOUTH)[ -]?(?:EAST|WEST)|NORTH|SOUTH|EAST|WEST)(?:ERN|ERLY|WARDS?)?(?:\s+SIDE)?(?:\s+OF)?\s+(?:THE\s+|A\s+)?LINES?\b|\b(?:(?:SEA\s+)?ICE|ICEBERG)\s+(?:EDGE|LIMIT)\b/g,
    "is the sea on one side of a line, which is not drawn"
  ],
  [
    /\b(?:(?:AND|BY)\s+(?:THE\s+)?COAST(?:LINE)?\b(?!\s+GUARD)|THENCE\b[^.\d]{0,30}\b(?:COAST|SHORE)(?:LINE)?\b)/g,
    "is a coast that bounds the area, which is not drawn"
  ]
];

/** What `text` states and `shapes` do not show, in text order. */
function notShown(
  text: string,
  shapes: readonly ReadShape[],
  lists: readonly Remark[],
  stated: readonly Span[]
): Remark[] {
  const extents = EXTENTS.flatMap(([pattern, what]) =>
    [...text.matchAll(pattern)].map((m) => ({ start: m.index, end: m.index + m[0].length, what }))
  );
  // Both in text order: the furthest end of the shapes that start before a distance covers it.
  let next = 0;
  let reach = 0;
  const rest = stated.filter((d) => {
    for (let s = shapes[next]; s !== undefined && s.start <= d.start; s = shapes[++next]) {
      reach = Math.max(reach, s.end);
    }
    return d.end > reach;
  });
  const far = rest.map((d) => ({
    start: d.start,
    end: d.end,
    what: "is a distance that is not drawn"
  }));
  return [...lists, ...extents, ...far].sort((a, b) => a.start - b.start);
}

/**
 * The shapes in a warning's text in language `lang` (plan §5). A shape with a position outside
 * `serviceArea` is not used: a misread position is not put on the chart (invariant 4). What looks
 * like a position and was not read, and what the text states and the shapes do not show, is named
 * in the reason (invariant 3).
 */
export function locateText(text: string, lang: string, serviceArea: BBox): TextLocation {
  // Read in upper case with plain separators; the offsets are those of `text`.
  const written = plainText(text);
  const boxes = readBoxes(written);
  const plain = without(written, boxes);
  const { positions, problems } = readPositions(plain);
  // The figures of a position not read are no distance's: `020-00.0 2 NM RADIUS`.
  const stated = distances(without(plain, problems, "."));
  const read = readShapes(plain, positions, problems, stated);
  const unread: Remark[] = problems.map(({ start, end, reason }) => ({
    start,
    end,
    what: `is ${reason}`
  }));
  const shapes: ReadShape[] = [];
  const outside: Remark[] = [];
  for (const r of [...boxes, ...read.shapes].sort((a, b) => a.start - b.start)) {
    const inside = shapePositions(r.shape).every((p) => withinBBox(p, serviceArea));
    if (inside && isWellFormedShape(r.shape)) {
      shapes.push(r);
    } else {
      outside.push({ start: r.start, end: r.end, what: "lies outside the source's service area" });
    }
  }
  const geometry = shapes.map((r) => ({
    provenance: "parsed" as const,
    shape: r.shape,
    span: { lang, start: r.start, end: r.end }
  }));
  const none = geometry.length === 0;
  const lost = none
    ? "no position could be read from the text"
    : "part of the text was not read as a position";
  const parts = [
    ...told(text, lost, unread),
    ...told(text, "a position in the text is not used", outside),
    ...told(
      text,
      "the shapes do not show all the text states",
      none ? [] : notShown(plain, shapes, read.unshown, stated)
    )
  ];
  if (none && parts.length === 0) {
    parts.push("the text gives no position");
  }
  return parts.length === 0 ? { geometry } : { geometry, unlocatedReason: parts.join("; ") };
}

/** `heading`, the first of `remarks` with its piece of `text`, and how many more there are; nothing
 *  when there are none. The pieces may overlap, so all together may be much longer than the text. */
function told(text: string, heading: string, remarks: readonly Remark[]): string[] {
  const [first] = remarks;
  if (first === undefined) {
    return [];
  }
  const piece = text.slice(first.start, first.end).replace(/\s+/g, " ").trim();
  const more = remarks.length === 1 ? "" : `, and ${remarks.length - 1} more`;
  return [`${heading}: "${piece}" ${first.what}${more}`];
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
 * has passed a year ahead. Of several, the latest counts, and none when one is
 * not in the calendar: it may be the latest, and a misread never ends a warning
 * early. A time with no zone written (`282059 JAN 27`) is read at UTC-12.
 */
export function readTextEnd(
  written: string,
  id: NavWarnIdentifier,
  issuedMs: number | undefined,
  anchorMs: number
): TextEnd {
  const text = plainText(written);
  const ends = readCancelTimes(text).map((group) => {
    // A time with no zone is read at UTC-12, the latest instant it can mean. Its year is
    // chosen with the zone applied: the UTC-12 instant is the one that must follow the issue.
    const late = group.unzoned === true ? UNZONED_LATE_MS : 0;
    const ms =
      issuedMs === undefined && group.year !== undefined
        ? dateTimeGroupIn(group, group.year)
        : dateTimeGroupMs(group, (issuedMs ?? anchorMs) - late, "after");
    return ms === undefined ? ms : ms + late;
  });
  const cancels = readCancelledWarnings(text, id);
  return ends.length === 0 || !ends.every((ms) => ms !== undefined)
    ? { cancels }
    : { cancels, validUntil: toIso(ends.reduce((a, b) => Math.max(a, b))) };
}
