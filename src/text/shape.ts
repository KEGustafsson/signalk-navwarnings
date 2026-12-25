import { linesCross } from "../foundation/distance";
import { EARTH_RADIUS_M, type Position, type WarningShape } from "../foundation/geometry";
import { LENGTH, type Distance } from "./distance";
import {
  crosses,
  isFirst,
  isNext,
  items,
  lettered,
  lists,
  marked,
  RADIUS_MARK,
  readGap,
  same,
  type Item,
  type Member,
  type Place
} from "./lists";
import type { PositionProblem, ReadPosition, Span } from "./position";

/** A shape read from text, with the stretch of text it was read from. */
export interface ReadShape extends Span {
  readonly shape: WarningShape;
  /** The distance it shows, when it is a circle. */
  readonly radius?: Distance;
}

/** A stretch of the text, and what is said of it: `is an area that is not drawn`. */
export interface Remark extends Span {
  readonly what: string;
}

export interface ShapesRead {
  readonly shapes: readonly ReadShape[];
  readonly unshown: readonly Remark[];
  /** Radii of several items one of which has no circle: those of the others do not show them. */
  readonly lost: ReadonlySet<Distance | undefined>;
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

/** `BOUNDED BY`, and the words that mean it, with the lines after them: `BOUND BY RHUMB LINES JOINING`. */
const BOUNDED = String.raw`(?:(?:BOUND(?:ED)?|DELIMITED|ENCLOSED|ENCOMPASSED)\s+BY(?:(?:[\s:]+[A-Z-]+){0,4}?[\s:]+LINES?\s+(?:JOINING|CONNECTING))?|(?:BY|WITHIN|INSIDE)(?:\s+(?:THE|AN?|STRAIGHT))*\s+LINES?(?:\s+(?:JOINING|CONNECTING))?)`;
/** Nothing but words that say positions follow, up to them. */
const FOLLOW = String.raw`(?:[^A-Z\d]|\b(?:FROM|THE|FOLLOWING|EACH|APPROX(?:IMATE(?:LY)?)?|POSITIONS?|POINTS?|COORDINATES|PSNS?|POSN?)\b)*$`;
/** Nothing but one clause up to the positions: no comma or stop but right before them, and none of
 *  `ends`. */
const inClause = (ends = ""): string =>
  String.raw`(?=(?:(?!\b(?:WITHIN|ALONG|BETWEEN${ends})\b)[^.,;])*(?:[.,;]${FOLLOW}|$))`;
/** The sea on one side of a line (`TO NORTHERN OF LINE`, IHM NAVAREA III 0124/22) or of an ice limit. */
export const SIDE_OF_LINE = String.raw`\b(?:TO\s+(?:THE\s+)?)?(?:(?:NORTH|SOUTH)[ -]?(?:EAST|WEST)|NORTH|SOUTH|EAST|WEST)(?:ERN|ERLY|WARDS?)?(?:\s+SIDE)?(?:\s+OF)?\s+(?:THE\s+|A\s+)?LINES?\b|\b(?:(?:SEA\s+)?ICE|ICEBERG)\s+(?:EDGE|LIMIT)\b`;
/** The words that make the positions after them an area or a line. A number and `CABLES` is a
 *  distance, but for `NO. 2 CABLE`, and `110 METRES OF CABLE` (SHN P-0014/26) a length. `WITHIN THE
 *  LIMITS` with no distance and `ALONG THE COAST FROM` count in their clause, and `BETWEEN` with no
 *  `AND` or figures in it: `BETWEEN GONAR POINT AND MAMAN ISLAND, TWO BUOYS IN` (HHI 423/26) is no
 *  line. */
const HEADING = new RegExp(
  [
    String.raw`\b(?<area>${BOUNDED}|AREAS?|WITHIN(?![^.,;\d]{0,40}?${LENGTH})${inClause()})\b`,
    String.raw`\b(?:TRA[CK]{1,2})?LINES?\s+(?:JOINING|CONNECTING)\b|\bSIDES?\s+OF\s+(?:(?:THE|A)\s+)?LINES?\b`,
    String.raw`\b(?:JOINING-LINE|(?:CENT(?:RE|ER)\s*|DOTTED\s+)LINES?|PIPELINES?|(?:CHANNEL|TRACK|PATH)\s+WIDTH)\b`,
    String.raw`\b(?:(?:NO|NR|NUMBER)\.?\s*\d+\s*|(?=CABLE)(?<!(?:\d-?|${LENGTH}\s+OF)\s*))CABLES?\b`,
    SIDE_OF_LINE,
    String.raw`\bALONG\b${inClause()}`,
    String.raw`\bBETWEEN\b${inClause(String.raw`|AND|\w*\d\w*`)}`
  ].join("|"),
  "g"
);
type Kind = "area" | "line" | undefined;

/** Words for an area or a line, wherever they stand. In a text with one of them, positions side by side
 *  that no heading makes an area or a line may be one all the same. */
const AREA_OR_LINE =
  /\b(?:AREAS?|ZONES?|SECTORS?|POLYGON|BOUND(?:ED)?|LIMITS?|LINES?|TRACK(?:LINE)?S?|ROUTES?|CABLE|PIPELINES?|CHANNELS?|CORRIDORS?|ALONG|BETWEEN)\b/;
const NOT_DRAWN = {
  area: "is an area that is not drawn",
  line: "is a line that is not drawn"
};

/** Numbers and letters of items, but not the metres of `DEPTH 20 M.`, and `WGS 84`: they part no heading
 *  from its positions. */
const LABELS =
  /(?<!\w)(?:(?:\d{1,2}|[A-Z](?<!\d\s*M))(?:[.):]|-(?![A-Z]))|[A-Z](?=\s*$))(?!\d)|\bWGS[\s-]?84\b/g;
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

/** Words that may stand right before a position. */
const TO_POSITION = String.raw`(?:ON|IN|AT|THE|FOLLOWING|EACH|APPROX(?:IMATE(?:LY)?)?|PSNS?|POSN?|POSITIONS?|POINTS?|COORDINATES)\b`;
/** The words that lead on from a radius to the position after it: `RADIUS 2 NM, PSN a`. */
const LEAD = new RegExp(String.raw`^(?:[^A-Z\d]|\b${TO_POSITION})*`);
/** A word of a name, `PLATFORM X-1`, `M/V`, `BUOY NO. 5`, and the end of the words before a position. */
const WORD = String.raw`(?:[ \t]+(?!(?:AND|IT|UNTIL|FOR|BY|PSNS?|POSN?|POSITIONS?|POINTS?|[NSEW])\b)(?:NO\.\d{0,3}|\d{1,3}(?![\w.°-])|['"]?[A-Z][\w'"/-]*))`;
const END = String.raw`(?:[\s:)]+${TO_POSITION}\.?)*[\s:)]*$`;
const CENTRED = String.raw`CENT(?:RED|ERED|(?:RE|ER)(?!\s*LINES?\b))`;
/** Words alone between a radius and the next position, one of which says that it is the centre: `OF a`,
 *  `AROUND PLATFORM X-1 IN a`, `EXCLUSION ZONE CENTRED ON a`, and on its line `IN POSITION a`. */
const NAMES = new RegExp(
  String.raw`^${WORD}{0,4}(?:\s+(?:OF|FROM|AROUND(?!\)))|[ \t]+(?:${CENTRED}|IN|AT))\b${WORD}{0,6}${END}`
);
/** Those that say so only right before the position, and not before its number or letter. */
const NEAR = /^\s*(?:AROUND|IN|AT)\s*$/;
/** `RADIUS 2 NM, CENTRE a`, `AND CENTRE a` or that on a new line, when `a` has no radius of its own. */
const CENTRE = new RegExp(
  String.raw`^${WORD}{0,4}(?:[\s,:(-]|\b(?:EACH|AND)\b)*(?:WITH\s+)?(?:(?:A|THE|ITS)\s+)?${CENTRED}\b${WORD}{0,6}${END}`
);
/** Those that name the position before it again: `RADIUS 2 MILES FROM POSITION, PROHIBITED` (HHI
 *  436/26), `WITHIN 2 NM OF THIS POSITION`, but not `OF THE POSITION OF THE WRECK`. */
const AGAIN =
  /^\s*(?:OF|FROM|AROUND)\s+(?:(?:THE|(?<said>THIS|THAT|SAME|SAID|ABOVE))\s+)*(?:PSN|POSN?|POSITION|POINT|CENT(?:RE|ER))\b(?!\s+(?:OF|THE|UNKNOWN)\b|\s*(?:[.:]\s*)?(?!\d{1,2}[.)]\D)\d)/;
/** Figures that may be a centre, but no number of a paragraph. */
const FIGURES = /^(?!\d{1,2}[.)]\D)\w*\d/;
/** Nothing but words with which a radius still stands right after its centre, `AND AREA WITH`, or what
 *  is left of one that was not read. */
const TO_RADIUS = /^(?:[^A-Z]|\b(?:WGS|AND|WITH|AREA|AN?|THE|APPROX|IN|[NSEWO])\b)*$/;

/** A list where it stands in the text. */
interface Placed extends Span {
  readonly list: Item;
}
/** The lists and the distances of a text, in its order. */
type Row = readonly (Placed | Distance)[];

/** The last position before a radius: where it ends, whether others stand before it in its list, the
 *  last number or letter before it, and the radius it has. */
interface Before {
  readonly end: number;
  readonly others?: boolean;
  readonly label?: string | undefined;
  readonly radius?: Distance | undefined;
  /** The one that is each item's, `WITHIN 2 NM OF: A. a, UNLIT B. b`. */
  readonly shared?: Distance | undefined;
}

/** What the words after a radius say of whose it is. */
interface Ahead {
  /** It names its centre: `WITHIN 2 NM OF a`, `5 CABLES AROUND a`, `RADIUS 2 NM IN POSITION a`. */
  readonly names: boolean;
  /** It names the position before it again. */
  readonly again: boolean;
  /** What the words lead on to: the list after it, or other figures. */
  readonly to: "next" | "figures" | undefined;
}

/** Whether the words `rest` between a radius and a list lead on to that one, and name it as its centre.
 *  It is `free` when it has no radius of its own, unlike `b` of `CENTRE a, RADIUS 2 NM, CENTRE b,
 *  RADIUS 3 NM`. */
function leadsOn(rest: string, free: boolean): { names: boolean; leads: boolean } {
  const bare = rest.replace(OWN_LABEL, "");
  const { code, label } = readGap(rest);
  // A number or letter parts them, `a 5 CABLES AROUND WRECK B. b`, but not the first one after a word
  // that names a centre: `WITHIN 2 NM OF: A. b`.
  const parted = code.endsWith("L");
  const centre = CENTRE.test(bare);
  const said = NAMES.test(bare) || (free && centre);
  const names = said && (!parted || (isFirst(label) && !NEAR.test(bare)));
  return { names, leads: names || (!parted && (centre || bare.replace(LEAD, "") === "")) };
}

/** Reads the words after the radius `d`, up to the list that starts at `next`, which may be `free`. */
function ahead(text: string, d: Distance, next: number | undefined, free: boolean): Ahead {
  // The words of `5 CABLES AROUND a` start at its `AROUND`, and so do those of `2 MILES FROM POSITION`.
  const own = /(?:AROUND|FROM)$/.exec(text.slice(d.start, d.end))?.[0] ?? "";
  const rest = ` ${own}${text.slice(d.end, next)}`;
  const { names, leads } =
    next === undefined ? { names: false, leads: false } : leadsOn(rest, free);
  if (namesAgain(rest, leads)) {
    return { names: false, again: true, to: undefined };
  }
  const figures = FIGURES.test(rest.replace(LEAD, ""));
  return {
    // `a UNLIT, 2 NM OF THE WRECK` names another centre than `a`, wherever that is.
    names: names || /^\s*(?:OF|FROM)\b/.test(rest),
    again: false,
    to: leads ? "next" : figures ? "figures" : undefined
  };
}

/** A mark that closes `FROM THE POSITION`, other words after it, or the next item's number or letter on
 *  a new line, but not figures right after its stop: `OF PSN. 55-31.1N`. */
const CLOSED =
  /^(?:\s*(?:[,;)]|\.\s*(?:[^\s\d]|\d{1,2}[.):])|(?:IN|AT|WITH|CENT(?:RED|ERED|RE|ER))\b)|[^\S\n]*\n\s*\(?(?![1A][.)])(?:\d{1,2}|[A-Z])[.)])/;
/** Whether the words `rest` after a radius name the position before it again, also when they lead on to
 *  the list after it: `FROM THE POSITION. IN b`, but not `FROM THE POSITION b`. */
function namesAgain(rest: string, leadOn: boolean): boolean {
  const m = AGAIN.exec(rest);
  const closed = m !== null && CLOSED.test(rest.slice(m[0].length));
  return m !== null && (closed || !leadOn || m.groups?.said !== undefined);
}

/** A stop that ends a sentence, not that of `APPROX.`, `NO. 5` or `20.5 M`. */
const STOP = /(?<!\b(?:APPROX|NO))\.(?!\d)/;

/** Whether the number or letter of the next item stands in the words `between` a position and a radius,
 *  `a B) RADIUS 2 NM`. After other words it counts only when it goes on, unlike that of `RACON (K)` or
 *  `FL (2) 10S`. */
function inNextItem({ label }: Before, between: string): boolean {
  const { code, label: name } = readGap(between + RADIUS_MARK);
  const goesOn = label !== undefined && name !== undefined && isNext(label, name);
  const first = !code.slice(0, code.lastIndexOf("L")).includes("w");
  return goesOn || (name !== undefined && first);
}

/**
 * Whether the radius after the words `between` is that of the position `before` it. It is in its
 * sentence, `a UNLIT, RADIUS 2 NM, b`, but for the last of several only right after it: else it is of
 * `none`. It `may` be after `AND`, and right after a stop: `a. RADIUS 2 NM`.
 */
function isOf(before: Before, between: string, again: boolean): "yes" | "may" | "none" | "no" {
  const { others = false, radius } = before;
  if (radius !== undefined || inNextItem(before, between)) {
    return "no";
  }
  const near = again || TO_RADIUS.test(between);
  const stop = STOP.test(between);
  if (again || !(stop || /\bAND\b/.test(between))) {
    return near || !others ? "yes" : "none";
  }
  return (others ? near && !stop : near || !stop) ? "may" : "no";
}

/**
 * Whose the radius `d` is: that of the list that starts at `next`, of the position before it, or of
 * none. One that names its centre is that centre's. Any other is that of the position before it
 * (`isOf`), and else of the one right after it, when that one is `free`, with no radius of its own,
 * and no stop parts them.
 */
function ownerOf(
  text: string,
  d: Distance,
  before: Before,
  next: number | undefined,
  free: boolean
): "before" | "next" | undefined {
  const { names, again, to } = ahead(text, d, next, free);
  const other = to === "next" ? "next" : undefined;
  if (before.end === 0 || names) {
    return other;
  }
  const its = isOf(before, text.slice(before.end, d.start), again);
  if (its === "yes" || its === "none") {
    return its === "yes" ? "before" : undefined;
  }
  const leads =
    (free || before.radius !== undefined) &&
    to !== undefined &&
    !/^\s*[.;]/.test(text.slice(d.end, next));
  return leads ? other : its === "may" ? "before" : undefined;
}

/** A list with the radius of each of its positions, and the one that leads on to it: `WITHIN 2 NM OF
 *  a, b`. */
interface Circles extends Placed {
  readonly own: readonly (Distance | undefined)[];
  readonly led: Distance | undefined;
  /** One that is each item's, `WITHIN 2 NM OF: A. a, UNLIT B. b AND c`, and that none of these has. */
  readonly lost: Distance | undefined;
}

/** Whether the radius `d` before the list `x` may lead on to it. `AREA, SAFETY RADIUS 3 NM: a, b, c`
 *  names no centre, and leads on to one position only, or to the first when its number or letter stands
 *  before the radius. `WITHIN 3 MILES OF TRACKLINE JOINING a, b` states a width. */
function reaches(text: string, d: Distance, { list: { members }, start }: Placed): boolean {
  const one = members.length === 1 || /Lr$/.test(members[0]?.before ?? "");
  const wide = (): boolean => text.slice(d.end, start).search(HEADING) !== -1;
  return one || (!wide() && ahead(text, d, start, true).names);
}

/** The radius that is each item's from the list on that starts with `first`: the one that leads on to it
 *  and stands before its number or letter, and else that of the item before, whose number or letter goes
 *  on, whatever words stand between. */
function sharedWith(
  first: Member | undefined,
  led: Distance | undefined,
  last: Before
): Distance | undefined {
  const goesOn = last.label !== undefined && isNext(last.label, first?.last ?? "");
  return led !== undefined && first?.label !== undefined ? led : goesOn ? last.shared : undefined;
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
  // The one after a lettered list is that of its last position, not of the first.
  const isFree = (i: number): boolean => {
    const [x, d] = [listAt(i), radiusAt(i + 1)];
    const { members = [] } = x?.list ?? {};
    const ends = members.length > 1 && lettered(members);
    const next = listAt(i + 2)?.start;
    return !d || ends || ownerOf(text, d, { end: x?.end ?? 0 }, next, true) !== "before";
  };
  let last: Before = { end: 0 };
  row.forEach((x, i) => {
    if (!("list" in x)) {
      return;
    }
    const { members } = x.list;
    const [before, after] = [radiusAt(i - 1), radiusAt(i + 1)];
    const open = before !== last.radius ? before : undefined;
    const leads =
      open && reaches(text, open, x) && ownerOf(text, open, last, x.start, isFree(i)) === "next";
    const led = leads ? open : undefined;
    const shared = sharedWith(members[0], led, last);
    last = {
      end: x.end,
      others: members.length > 1,
      label: members.at(-1)?.last,
      radius: led && radii(x.list, led, shared, undefined).at(-1),
      shared
    };
    const next = listAt(i + 2)?.start;
    const its = after && ownerOf(text, after, last, next, isFree(i + 2)) === "before";
    const own = radii(x.list, led, shared, its ? after : undefined);
    last = { ...last, radius: own.at(-1) };
    const lost = own.some((d) => d) ? undefined : shared;
    out.push({ ...x, own, led, lost });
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
 * The radius of each position of a list: the one that leads on to it (`led`), that of each item
 * (`shared`), or the one `after` it, which is the last one's. `WITHIN 2 NM OF a, b` may mean the water
 * between them too, so of several only lettered ones have one, and share one if each was read. In
 * `A. WITHIN 2 NM OF a B. b` the letter stands before the radius, which is that of `a`.
 */
function radii(
  { members, all, broken }: Item,
  led: Distance | undefined,
  shared: Distance | undefined,
  after: Distance | undefined
): (Distance | undefined)[] {
  const [first] = members;
  const none = !lettered(members);
  const alone = members.length === 1 || /^[^L]*L.*r/.test(first?.before ?? "");
  const own = first?.label === undefined && alone ? led : undefined;
  const each = all && !broken ? shared : undefined;
  return members.map((m) => {
    const its = (m === members.at(-1) ? after : undefined) ?? (m === first ? own : undefined);
    return none ? undefined : (its ?? each);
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
          radius: d,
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
  const other = AREA_OR_LINE.test(text)
    ? "may be an area or a line, which is not drawn"
    : undefined;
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
    const points = drawn.filter(({ shape }) => shape.type === "Point").length;
    const what = kind === undefined ? other : NOT_DRAWN[kind];
    if (one === undefined && what !== undefined && points > 1) {
      unshown.push({ start, end, what });
    }
  });
  return { shapes, unshown, lost: new Set(all.map((x) => x.lost)) };
}
