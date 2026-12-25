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
import { readShapes, type ReadShape, type Unshown } from "./shape";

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
    "the sea on one side of a line, which is not drawn"
  ],
  [
    /\b(?:(?:AND|BY)\s+(?:THE\s+)?COAST(?:LINE)?\b(?!\s+GUARD)|THENCE\b[^.\d]{0,30}\b(?:COAST|SHORE)(?:LINE)?\b)/g,
    "a coast that bounds the area, which is not drawn"
  ]
];

/** What `text` states and `shapes` do not show, in text order. */
function notShown(
  text: string,
  shapes: readonly ReadShape[],
  lists: readonly Unshown[],
  stated: readonly Span[]
): Unshown[] {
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
    what: "a distance that is not drawn"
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
  const stated = distances(plain);
  const read = readShapes(plain, positions, problems, stated);
  const quoted = (s: Span): string => `"${text.slice(s.start, s.end).replace(/\s+/g, " ").trim()}"`;
  const unread = problems.map((p) => `${quoted(p)} is ${p.reason}`);
  const shapes: ReadShape[] = [];
  for (const r of [...boxes, ...read.shapes].sort((a, b) => a.start - b.start)) {
    const inside = shapePositions(r.shape).every((p) => withinBBox(p, serviceArea));
    if (inside && isWellFormedShape(r.shape)) {
      shapes.push(r);
    } else {
      unread.push(`${quoted(r)} lies outside the source's service area`);
    }
  }
  const geometry = shapes.map((r) => ({
    provenance: "parsed" as const,
    shape: r.shape,
    span: { lang, start: r.start, end: r.end }
  }));
  if (geometry.length === 0) {
    const why = unread.length === 0 ? "the text gives no position" : undefined;
    return {
      geometry,
      unlocatedReason: why ?? `no position could be read from the text: ${firstOf(unread)}`
    };
  }
  const unshown = notShown(plain, shapes, read.unshown, stated).map(
    (u) => `${quoted(u)} is ${u.what}`
  );
  const parts = [
    ...(unread.length === 0
      ? []
      : [`part of the text was not read as a position: ${firstOf(unread)}`]),
    ...(unshown.length === 0
      ? []
      : [`the shapes do not show all the text states: ${firstOf(unshown)}`])
  ];
  return parts.length === 0 ? { geometry } : { geometry, unlocatedReason: parts.join("; ") };
}

/** The first of `reasons`, and how many more there are. */
function firstOf([first = "", ...more]: readonly string[]): string {
  return more.length === 0 ? first : `${first}, and ${more.length} more`;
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
