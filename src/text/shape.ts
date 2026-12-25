import { linesCross } from "../foundation/distance";
import { EARTH_RADIUS_M, type Position, type WarningShape } from "../foundation/geometry";
import type { Distance } from "./distance";
import {
  crosses,
  items,
  lettered,
  lists,
  marked,
  RADIUS_MARK,
  readGap,
  same,
  type Item,
  type Place
} from "./lists";
import type { PositionProblem, ReadPosition, Span } from "./position";

/** A shape read from text, with the stretch of text it was read from. */
export interface ReadShape extends Span {
  readonly shape: WarningShape;
}

/** A stretch of the text, and what is said of it: `is an area that is not drawn`. */
export interface Remark extends Span {
  readonly what: string;
}

export interface ShapesRead {
  readonly shapes: readonly ReadShape[];
  readonly unshown: readonly Remark[];
}

/** A circle as a closed ring of 36 positions on the sphere. */
export function circle(centre: Position, metres: number): Position[] {
  const [lon, lat] = centre;
  const φ1 = (lat * Math.PI) / 180;
  const λ1 = (lon * Math.PI) / 180;
  const δ = metres / EARTH_RADIUS_M;
  const ring: Position[] = [];
  for (let i = 0; i < 36; i += 1) {
    const θ = (i * 10 * Math.PI) / 180;
    const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
    const λ2 =
      λ1 +
      Math.atan2(
        Math.sin(θ) * Math.sin(δ) * Math.cos(φ1),
        Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2)
      );
    const lonDeg = ((((λ2 * 180) / Math.PI + 540) % 360) + 360) % 360;
    ring.push([lonDeg - 180, (φ2 * 180) / Math.PI]);
  }
  const first = ring[0];
  return first === undefined ? ring : [...ring, first];
}

/** `BOUNDED BY`, and the words that mean it, with what may follow them: `BOUND BY LINES JOINING`. */
const BOUNDED = String.raw`(?:(?:BOUND(?:ED)?|DELIMITED|ENCLOSED|ENCOMPASSED)\s+BY|(?:BY|WITHIN|INSIDE)(?=(?:\s+(?:THE|AN?|STRAIGHT))*\s+LINES?\b))(?:[\s:]+(?:THE|AN?|STRAIGHT|LINES?|JOINING|CONNECTING)\b)*`;
/** Nothing but words that say positions follow, up to them. */
const FOLLOW = String.raw`(?:[^A-Z\d]|\b(?:FROM|THE|FOLLOWING|EACH|APPROX(?:IMATE(?:LY)?)?|POSITIONS?|POINTS?|COORDINATES|PSNS?|POSN?)\b)*$`;
/** Nothing but words of one clause up to the positions: no figures, no comma or stop but right before
 *  them, and none of `ends`. */
const inClause = (ends: string): string =>
  String.raw`(?=(?:(?!\b(?:${ends})\b)[^\d.,;])*(?:[.,;]${FOLLOW}|$))`;
/** The sea on one side of a line (`TO NORTHERN OF LINE`, IHM NAVAREA III 0124/22) or of an ice limit. */
export const SIDE_OF_LINE = String.raw`\b(?:TO\s+(?:THE\s+)?)?(?:(?:NORTH|SOUTH)[ -]?(?:EAST|WEST)|NORTH|SOUTH|EAST|WEST)(?:ERN|ERLY|WARDS?)?(?:\s+SIDE)?(?:\s+OF)?\s+(?:THE\s+|A\s+)?LINES?\b|\b(?:(?:SEA\s+)?ICE|ICEBERG)\s+(?:EDGE|LIMIT)\b`;
/** The words that make the positions after them an area or a line. A number and `CABLES` is a
 *  distance, but for `NO. 2 CABLE`, and `110 METRES OF CABLE` (SHN P-0014/26) a length. `WITHIN THE LIMITS` and `ALONG THE
 *  COAST FROM` count in their clause, and `BETWEEN` with no `AND` in it: `BETWEEN GONAR POINT AND
 *  MAMAN ISLAND, TWO BUOYS IN` (HHI 423/26) is no line. `LINE` counts right before the positions. */
const HEADING = new RegExp(
  [
    String.raw`\b(?<area>${BOUNDED}|AREAS?|WITHIN${inClause("WITHIN|ALONG|BETWEEN")})\b`,
    String.raw`\b(?:TRA[CK]{1,2})?LINES?\b(?=\s+(?:JOINING|CONNECTING)\b|${FOLLOW})`,
    String.raw`\b(?:JOINING-LINE|(?:CENT(?:RE|ER)\s?|DOTTED\s+)LINES?|PIPELINES?|(?:CHANNEL|TRACK|PATH)\s+WIDTH)\b`,
    String.raw`(?:\b(?:NO|NR|NUMBER)[.\s]{0,3}\d+\s{0,3}|(?<!(?:\d|\bMET(?:RE|ER)S\s+OF)\s{0,3})\b)CABLES?\b`,
    SIDE_OF_LINE,
    String.raw`\bALONG\b${inClause("WITHIN|ALONG|BETWEEN")}`,
    String.raw`\bBETWEEN\b${inClause("WITHIN|ALONG|BETWEEN|AND")}`
  ].join("|"),
  "g"
);
type Kind = "area" | "line" | undefined;

/** Numbers and letters of items, and `WGS 84`: they part no heading from its positions. */
const LABELS = /(?<!\w)(?:(?:\d{1,2}|[A-Z])[.):-]|[A-Z](?=\s*$))(?!\d)|\bWGS[\s-]?84\b/g;
/** Words of a circle right before its radius, which head no list. */
const AREA_WITH = /\bAREAS?\s+WITH\s+(?:AN?\s+)?(?:APPROX\.?\s+)?$/;
/** The number or letter of a list right before it. */
const OWN_LABEL = /(?<!\w)\(?(?:\d{1,2}|[A-Z])[.):-]?(?:\s+(?:PSN|POSN?|POSITION))?\s*$/;

/**
 * What the text `before` a list makes it: the last such word counts, up to the radius that leads on
 * to it, `ALONG LINES A. RADIUS 2 NM, a`, if one does (`led`). With none, an item's number or
 * letter goes on with what the list before is, also after three words at most when it is the next
 * one: `… AND COASTLINE B. …` (IHM NAVAREA III 0092/22), but not `… WRECKS IN A. …`.
 */
function kindOf(before: string, led: boolean, { members, goesOn }: Item, previous: Kind): Kind {
  const heading = led ? before.slice(0, before.lastIndexOf(RADIUS_MARK)) : before;
  const last = [...heading.replace(LABELS, " ").matchAll(HEADING)].at(-1);
  if (last !== undefined) {
    return last.groups?.area === undefined ? "line" : "area";
  }
  const code = members[0]?.before ?? "";
  const end = code.lastIndexOf("L") + 1;
  // Between the number or letter and the list stands nothing, or a radius and its words.
  const item = end > 0 && (end === code.length || code.includes("r", end));
  const count = code.slice(0, end).split("w").length - 1;
  return item && (count === 0 || (count <= 3 && goesOn)) ? previous : undefined;
}

/** The words that lead on from a radius to the centre after it: `OF PSN`. */
const TO_CENTRE =
  /^(?:[^A-Z\d]|\b(?:OF|FROM|AROUND|CENT(?:RED|ERED|RE|ER)|WITH|ON|IN|AT|THE|FOLLOWING|EACH|PSNS?|POSN?|POSITIONS?|POINTS?|COORDINATES|APPROX)\b)*/;
/** Those that say it is that centre's, not the one's before it. */
const LEADS_ON = /\b(?:OF|FROM|AROUND|CENT(?:RED|ERED|RE|ER))\b/;
/** Those that name the position before it again: `RADIUS 2 MILES FROM POSITION, PROHIBITED` (HHI
 *  436/26), `WITHIN 2 NM OF THIS POSITION`, but not `OF THE POSITION OF THE WRECK`. */
const AGAIN =
  /^\s*(?:OF|FROM|AROUND)\s+(?:(?:THE|(?<said>THIS|THAT|SAME|SAID|ABOVE))\s+)*(?:PSN|POSN?|POSITION|POINT|CENT(?:RE|ER))\b(?!\s+(?:OF|THE|UNKNOWN)\b|\s*(?:[.:]\s*)?(?!\d{1,2}[.)]\D)\d)/;
/** Figures that may be a centre, but no number of a paragraph. */
const FIGURES = /^(?!\d{1,2}[.)]\D)\w*\d/;
/** Nothing but words that may stand between a centre and its radius: `AND AREA WITH`. After a centre
 *  that was not read, what is left of it may too. */
const TO_RADIUS = /^(?:[^A-Z\d]|\b(?:WGS\s?84|AND|WITH|AREA|AN?|THE|APPROX|IN)\b)*$/;
const UNREAD_TO_RADIUS = /^(?:[^A-Z]|\b(?:AND|WITH|AREA|AN?|THE|APPROX|IN|[NSEWO])\b)*$/;

/** A list where it stands in the text. */
interface Placed extends Span {
  readonly list: Item;
}
/** The lists and the distances of a text, in its order. */
type Row = readonly (Placed | Distance)[];

/** Whether the radius `d` names its centre after it, `WITHIN 2 NM OF a` or `5 CABLES AROUND a`, and
 *  whether the words after it lead on to the list that starts at `next` or to other figures. */
function ahead(
  text: string,
  d: Distance,
  next: number | undefined
): { readonly names: boolean; readonly to: "next" | "figures" | undefined } {
  const rest = text.slice(d.end, next);
  const [lead = ""] = TO_CENTRE.exec(rest) ?? [];
  const reaches = next !== undefined && lead.length >= rest.replace(OWN_LABEL, "").length;
  const to = reaches ? "next" : FIGURES.test(rest.slice(lead.length)) ? "figures" : undefined;
  // A number or letter parts them, `a 5 NM RADIUS B. b`, `a 5 CABLES AROUND B. b`, but not after `OF`.
  // A mark closes an `AROUND` too: `a 5 CABLES AROUND, b`.
  const parted = reaches && readGap(rest).code.endsWith("L");
  const around = /\bAROUND$/.test(text.slice(d.start, d.end)) && !/^\s*[,.;)]/.test(rest);
  const names = LEADS_ON.test(lead) || (around && to !== undefined && !parted);
  return { names, to: parted && !names ? undefined : to };
}

/** The last position before a radius: where it ends, whether it was read, whether others stand
 *  before it in its list, the last number or letter of that, and the radius it has. */
interface Before {
  readonly end: number;
  readonly read: boolean;
  readonly others?: boolean;
  readonly label?: string | undefined;
  readonly radius?: Distance | undefined;
}

/** A mark that closes `FROM THE POSITION`, or a stop and the next number or letter. */
const CLOSED = /^\s*(?:[,;)]|\.\s*\(?(?:\d{1,2}|[A-Z])[.):])/;
/** Whether the words `rest` after a radius name the position before it again, also when they lead on to
 *  the list after it: `FROM THE POSITION. 2) b`, but not `FROM THE POSITION b`. */
function namesAgain(rest: string, leadOn: boolean): boolean {
  const m = AGAIN.exec(rest);
  const closed = m !== null && CLOSED.test(rest.slice(m[0].length));
  return m !== null && (closed || !leadOn || m.groups?.said !== undefined);
}

/** A stop, which ends a sentence. */
const STOP = /(?<!APPROX)\./;

/** Whether the position before a radius takes none after the words `between` them: it has one, the next
 *  number or letter stands there, `a B) RADIUS 2 NM`, or a stop after the last of several, `LINE A. a
 *  B. b. RADIUS 2 NM`. */
function takesNone({ end, read, others, label, radius }: Before, between: string): boolean {
  const item = readGap(between, read ? undefined : { last: label }).label !== undefined;
  return end === 0 || radius !== undefined || item || (others === true && STOP.test(between));
}

/**
 * Whose the radius `d` is: that of the list that starts at `next`, of the position before it, or of
 * none. One that names its centre is that centre's. Any other is that of the position it stands
 * right after, `a, RADIUS 2 NM, b`, and else of the one right after it. So it is after a stop or
 * `AND`, `a. RADIUS 2 NM, b`, when that one is `free`: with no radius right after it.
 */
function ownerOf(
  text: string,
  d: Distance,
  before: Before,
  next: number | undefined,
  free: boolean
): "before" | "next" | undefined {
  const { names, to } = ahead(text, d, next);
  const rest = text.slice(d.end, next);
  const between = text.slice(before.end, d.start);
  const again = namesAgain(rest, to === "next");
  const other = to === "next" && !again ? "next" : undefined;
  if (takesNone(before, between)) {
    return other;
  }
  if (again || names || !(before.read ? TO_RADIUS : UNREAD_TO_RADIUS).test(between)) {
    return again ? "before" : other;
  }
  const clause = (/\bAND\b/.test(between) || STOP.test(between)) && !/^\s*[.;]/.test(rest);
  return free && to !== undefined && clause ? other : "before";
}

/** A list with the radius of each of its positions, and the one that leads on to it: `WITHIN 2 NM OF
 *  a, b`. */
interface Circles extends Placed {
  readonly own: readonly (Distance | undefined)[];
  readonly led: Distance | undefined;
}

/** The lists in `row` with their radii. */
function circlesIn(text: string, row: Row): Circles[] {
  const out: Circles[] = [];
  const radiusAt = (i: number): Distance | undefined => {
    const x = row[i];
    return x !== undefined && "radius" in x && (x.radius ?? 0) > 0 ? x : undefined;
  };
  const listAt = (i: number): Placed | undefined => {
    const x = row[i];
    return x !== undefined && "list" in x ? x : undefined;
  };
  const isFree = (i: number): boolean => {
    const [x, d] = [listAt(i), radiusAt(i + 1)];
    const before = x && { end: x.end, read: true };
    return !d || !before || ownerOf(text, d, before, listAt(i + 2)?.start, true) !== "before";
  };
  let last: Before = { end: 0, read: false };
  row.forEach((x, i) => {
    if (!("list" in x)) {
      return;
    }
    const { members } = x.list;
    const [before, after] = [radiusAt(i - 1), radiusAt(i + 1)];
    const open = before !== last.radius ? before : undefined;
    const leads = open && ownerOf(text, open, last, x.start, isFree(i)) === "next";
    const led = leads ? before : undefined;
    last = {
      end: x.end,
      read: members.at(-1)?.at.position !== undefined,
      others: members.length > 1,
      label: members.reduce<string | undefined>((label, m) => m.label ?? label, undefined),
      radius: radii(x.list, led, undefined).at(-1)
    };
    const next = listAt(i + 2)?.start;
    const its = after && ownerOf(text, after, last, next, isFree(i + 2)) === "before";
    const own = radii(x.list, led, its ? after : undefined);
    last = { ...last, radius: own.at(-1) };
    out.push({ ...x, own, led });
  });
  return out;
}

/**
 * Whether the list at `i` is a shape for each of its positions, and no area or line: a radius leads
 * on to it, or its letters number items and not corners, since one of them or the one beside them
 * is a circle: `A. a B. b C. c D. RADIUS 2 NM, d`.
 */
function isApart(all: readonly Circles[], i: number): boolean {
  const circle = (k: number): boolean => all[k]?.own.some((d) => d !== undefined) === true;
  const goesOn = (k: number): boolean => all[k]?.list.goesOn === true;
  const items = circle(i) || (goesOn(i) && circle(i - 1)) || (goesOn(i + 1) && circle(i + 1));
  return all[i]?.led !== undefined || (items && lettered(all[i]?.list.members ?? []));
}

/**
 * The radius of each position of a list, of those `before` and `after` it. `WITHIN 2 NM OF a, b` may
 * mean the water between them too, so of several only lettered ones have one: the radius before the
 * list is that of each, if each was read, or of the first when its letter stands before the radius,
 * `A. WITHIN 2 NM OF a B. b`, and the one after the list is the last one's.
 */
function radii(
  { members, all, broken }: Item,
  before: Distance | undefined,
  after: Distance | undefined
): (Distance | undefined)[] {
  const [first] = members;
  const none = !lettered(members);
  return members.map((m) => {
    const led = (first?.label === undefined ? m === first : all && !broken) ? before : undefined;
    const own = led ?? (m === members.at(-1) ? after : undefined);
    return none ? undefined : own;
  });
}

/** Four corners in the order in which no two sides cross: `NW, NE, SW, SE` (SHN NAVAREA VI 0425/26)
 *  bound one area only, and in the order given its ring would leave half of it out. */
function uncrossed(corners: readonly Position[]): readonly Position[] {
  const [a, b, c, d, more] = corners;
  if (a === undefined || b === undefined || c === undefined || d === undefined || more) {
    return corners;
  }
  return linesCross(a, b, c, d) ? [a, c, b, d] : linesCross(b, c, d, a) ? [a, b, d, c] : corners;
}

/** The area of three corners or more, or the line of two positions or more, that `list` is. */
function whole(list: Item, kind: Kind): ReadShape | undefined {
  const { members, broken } = list;
  const all = members.flatMap(({ at }) => (at.position === undefined ? [] : [at.position]));
  if (broken || all.length < 2) {
    return undefined;
  }
  if (kind === "line") {
    return { shape: { type: "LineString", coordinates: all }, ...spanOf(list) };
  }
  const corners = uncrossed(same(members.at(-1), members[0]) ? all.slice(0, -1) : all);
  const [start] = corners;
  return kind === "area" && start !== undefined && corners.length >= 3 && !crosses(members)
    ? { shape: { type: "Polygon", coordinates: [[...corners, start]] }, ...spanOf(list) }
    : undefined;
}

/** A circle for each position of `list` with a radius in `own`, a point for any other. */
const each = ({ members }: Item, own: readonly (Distance | undefined)[]): ReadShape[] =>
  members.flatMap(({ at: { position, start, end } }, i) => {
    const d = own[i];
    if (position === undefined) {
      return [];
    }
    return d?.radius === undefined
      ? { shape: { type: "Point", coordinates: position }, start, end }
      : {
          shape: { type: "Polygon", coordinates: [circle(position, d.radius)] },
          start: Math.min(start, d.start),
          end: Math.max(end, d.end)
        };
  });

const spanOf = ({ members }: Item): Span => ({
  start: members[0]?.at.start ?? 0,
  end: members.at(-1)?.at.end ?? 0
});

/** The lists and the distances of a text in its order. A distance within a list is left out. */
function inOrder(all: readonly Item[], stated: readonly Distance[]): Row {
  let end = 0;
  return [...all.map((list) => ({ ...spanOf(list), list })), ...stated]
    .sort((a, b) => a.start - b.start)
    .filter((x) => {
      const within = !("list" in x) && x.start < end;
      end = "list" in x ? x.end : end;
      return !within;
    });
}

/**
 * The shapes the positions of `text` stand for (plan §5): a circle for each centre of a radius, an
 * area or a line after words that say so, points otherwise. A list with a member that was not read
 * is no area or line: a shape through the others is not the one the text states. `stated` are the
 * distances of the text, in its order.
 */
export function readShapes(
  text: string,
  positions: readonly ReadPosition[],
  problems: readonly PositionProblem[],
  stated: readonly Distance[]
): ShapesRead {
  const shapes: ReadShape[] = [];
  const unshown: Remark[] = [];
  const unread = problems.map(({ start, end }): Place => ({ start, end }));
  const places = [...positions, ...unread].sort((a, b) => a.start - b.start);
  const circles = stated.filter((d) => d.radius !== undefined);
  const words = marked(
    text,
    circles.map(({ start, end }) => {
      const [lead = ""] = AREA_WITH.exec(text.slice(Math.max(0, start - 40), start)) ?? [];
      return { start: start - lead.length, end };
    })
  );
  const parts = lists(words, places).map(items);
  const heads = new Set(parts.map(([first]) => first));
  const all = circlesIn(text, inOrder(parts.flat(), stated));
  let kind: Kind;
  let last = 0;
  all.forEach(({ list, start, end, own, led }, i) => {
    if (heads.has(list)) {
      kind = kindOf(words.slice(last, start), led !== undefined, list, kind);
    }
    last = end;
    const one = isApart(all, i) ? undefined : whole(list, kind);
    const drawn = one === undefined ? each(list, own) : [one];
    for (const shape of drawn) {
      shapes.push(shape);
    }
    // One position may be `IN AREA` or of a `CABLE`.
    const circle = led !== undefined || own.some((d) => d !== undefined);
    if (one === undefined && !circle && kind !== undefined && drawn.length > 1) {
      const what = kind === "line" ? "a line" : "an area";
      unshown.push({ start, end, what: `is ${what} that is not drawn` });
    }
  });
  return { shapes, unshown };
}
