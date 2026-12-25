import { linesCross } from "../foundation/distance";
import { EARTH_RADIUS_M, type Position, type WarningShape } from "../foundation/geometry";
import type { Distance } from "./distance";
import { crosses, items, lists, marked, readGap, same, type Item } from "./lists";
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
const BOUNDED = String.raw`(?:(?:BOUND(?:ED)?|DELIMITED|ENCLOSED|ENCOMPASSED)\s+BY|WITHIN(?=\s+(?:THE\s+|A\s+|STRAIGHT\s+)?LINES?\b))(?:[\s:]+(?:THE|AN?|STRAIGHT|LINES?|JOINING|CONNECTING)\b)*`;
/** Nothing but words that say positions follow, up to them. */
const FOLLOW = String.raw`(?:[^A-Z\d\0]|\b(?:THE|FOLLOWING|EACH|APPROX(?:IMATE(?:LY)?)?|POSITIONS?|POINTS?|COORDINATES|PSNS?|POSN?|WGS\s?84)\b)*$`;
/** The words that make the positions after them an area or a line. A number and `CABLES` is a
 *  distance and `110 METRES OF CABLE` (SHN P-0014/26) a length; `BETWEEN`, `ALONG` and `LINE` count
 *  right before the positions. */
const HEADING = new RegExp(
  [
    String.raw`\b(?<area>${BOUNDED}|AREAS?|WITHIN(?=${FOLLOW}))\b`,
    String.raw`\b(?:TRA[CK]{1,2})?LINES?\b(?=\s+(?:JOINING|CONNECTING)\b|${FOLLOW})`,
    String.raw`\b(?:JOINING-LINE|CENT(?:RE|ER)\s?LINE|PIPELINES?|(?:CHANNEL|TRACK|PATH)\s+WIDTH)\b`,
    String.raw`(?<!(?:\d|\bMET(?:RE|ER)S\s+OF)\s{0,3})\bCABLES?\b`,
    String.raw`\b(?:ICE|ICEBERG)\s+(?:EDGE|LIMIT)\b`,
    String.raw`\b(?:BETWEEN|ALONG)\b(?=${FOLLOW})`
  ].join("|"),
  "g"
);
type Kind = "area" | "line" | undefined;

/** The number or letter of a list right before it. It does not part `LINE:` from its positions. */
const OWN_LABEL = /(?<!\w)\(?(?:\d{1,2}|[A-Z])[.):-]?(?:\s+(?:PSN|POSN?|POSITION))?\s*$/;

/**
 * What the text before a list makes it: the last such word counts. With none, an item's number or
 * letter goes on with what the list before is, also after three words at most when it is the next
 * one: `… AND COASTLINE B. …` (IHM NAVAREA III 0092/22), but not `… WRECKS IN A. …`.
 */
function kindOf(before: string, previous: Kind): Kind {
  const last = [...before.replace(OWN_LABEL, "").matchAll(HEADING)].at(-1);
  if (last !== undefined) {
    return last.groups?.area === undefined ? "line" : "area";
  }
  const { code, label } = readGap(before);
  const words = code.split("w").length - 1;
  const goesOn = words === 0 || (words <= 3 && label !== "1" && label !== "A");
  return code.endsWith("L") && goesOn ? previous : undefined;
}

/** Whether the letters of `list` go on from an item before it, one position each. After a circle, `A. a
 *  2 NM RADIUS B. b C. c D. d`, they number positions and not corners. */
const continues = ({ members }: Item): boolean =>
  members.length > 1 && members.every(({ label = "1" }) => label !== "1" && label !== "A");

/** The words that lead on from a radius to the centre after it: `OF PSN`. */
const TO_CENTRE =
  /^(?:[^A-Z\d\0]|\b(?:OF|FROM|AROUND|CENT(?:RED|ERED|RE|ER)|ON|IN|AT|THE|FOLLOWING|EACH|PSNS?|POSN?|POSITIONS?|APPROX)\b)*/;
/** Those that say it is that centre's, not the one's before it. */
const LEADS_ON = /\b(?:OF|FROM|AROUND|CENT(?:RED|ERED|RE|ER))\b/;
/** Those that name the position before it again: `RADIUS 2 MILES FROM POSITION, PROHIBITED` (HHI 436/26). */
const AGAIN = /^\s*(?:OF|FROM)\s+(?:THE\s+)?(?:PSN|POSN?|POSITION)\s*(?:$|[,;.)](?!\s*[\d\0]))/;
/** A position, read or not, but no number of a paragraph. */
const POSITION = /^(?:\0|(?!\d{1,2}[.)]\D)\w*\d)/;
/** Nothing but words that may stand between a centre and its radius: `AND AREA WITH`, `. NAVIGATION
 *  IN` (HHI 436/26). After a centre that was not read, what is left of it may too. */
const TO_RADIUS = /^(?:[^A-Z\d\0]|\b(?:WGS\s?84|AND|WITH|AREA|AN?|THE|APPROX|NAVIGATION|IN)\b)*$/;
const UNREAD_TO_RADIUS = /^(?:[^A-Z]|\b(?:AND|WITH|AREA|AN?|THE|APPROX|NAVIGATION|IN|[NSEWO])\b)*$/;

/** A list where it stands in the text. */
interface Placed extends Span {
  readonly list: Item;
}
/** The lists and the distances of a text, in its order. */
type Row = readonly (Placed | Distance)[];

/** Whether the radius `d` names its centre after it, `WITHIN 2 NM OF a` or `5 CABLES AROUND a`, and
 *  whether the words after it lead on to the list that starts at `next` or to a position not read. */
function ahead(
  text: string,
  d: Distance,
  next: number | undefined
): { readonly names: boolean; readonly to: "next" | "unread" | undefined } {
  const rest = text.slice(d.end, next);
  const [lead = ""] = TO_CENTRE.exec(rest) ?? [];
  const reaches = next !== undefined && lead.length >= rest.replace(OWN_LABEL, "").length;
  const to = reaches ? "next" : POSITION.test(rest.slice(lead.length)) ? "unread" : undefined;
  // A number or letter parts them, `a 5 NM RADIUS B. b`, `a 5 CABLES AROUND B. b`, but not after `OF`.
  // A mark closes an `AROUND` too: `a 5 CABLES AROUND, b`.
  const lettered = reaches && readGap(rest).code.endsWith("L");
  const around = /\bAROUND$/.test(text.slice(d.start, d.end)) && !/^\s*[,.;)]/.test(rest);
  const names = LEADS_ON.test(lead) || (around && to !== undefined && !lettered);
  return { names, to: lettered && !names ? undefined : to };
}

/**
 * Whose the radius `d` is: that of the list that starts at `next`, of the position that ends at `end`
 * and has the radius `taken`, or of none that was read. One that names its centre is that centre's.
 * Any other is that of the position it stands right after, `a, RADIUS 2 NM, b`, but for `a AND RADIUS
 * 2 NM, b`, and else of the one right after it.
 */
function ownerOf(
  text: string,
  d: Distance,
  { end, taken }: { end: number; taken: Distance | undefined },
  next: number | undefined
): "before" | "next" | undefined {
  const { names, to } = ahead(text, d, next);
  const rest = text.slice(d.end, next);
  const gap = text.slice(end, d.start);
  const unread = gap.lastIndexOf("\0");
  const between = gap.slice(unread + 1);
  const open = end > 0 && (taken === undefined || taken === d);
  const right = unread === -1 ? open && TO_RADIUS.test(between) : UNREAD_TO_RADIUS.test(between);
  const clause = to !== undefined && /\bAND\b/.test(between) && !/^\s*[.;]/.test(rest);
  if (right && (names ? to === undefined && AGAIN.test(rest) : !clause)) {
    return unread === -1 ? "before" : undefined;
  }
  return to === "next" ? "next" : undefined;
}

/** The radii beside the list at `i` in `row`: the one before it and the one after it that are its. */
function beside(
  text: string,
  row: Row,
  i: number,
  previous: { end: number; taken: Distance | undefined }
): readonly [before: Distance | undefined, after: Distance | undefined] {
  const [before, placed, after, next] = [row[i - 1], row[i], row[i + 1], row[i + 2]];
  if (placed === undefined || !("list" in placed)) {
    return [undefined, undefined];
  }
  const { list, start, end } = placed;
  const led =
    before !== undefined && "radius" in before && ownerOf(text, before, previous, start) === "next"
      ? before
      : undefined;
  const last = { end, taken: radii(list, led, undefined).at(-1) };
  const own =
    after !== undefined && "radius" in after && ownerOf(text, after, last, next?.start) === "before"
      ? after
      : undefined;
  return [led, own];
}

/**
 * The radius of each position of a list, of those `before` and `after` it. `WITHIN 2 NM OF a, b` may
 * mean the water between them too, so of several only lettered ones have one: the radius before the
 * list is that of each, or of the first when its letter stands before the radius, `A. WITHIN 2 NM OF
 * a B. b`, and the one after the list is the last one's.
 */
function radii(
  { members, broken }: Item,
  before: Distance | undefined,
  after: Distance | undefined
): (Distance | undefined)[] {
  const [first, ...more] = members;
  const lettered = !broken && more.every((m) => m.label !== undefined);
  return members.map((m) => {
    const led = m === first || first?.label !== undefined ? before : undefined;
    return lettered ? (led ?? (m === members.at(-1) ? after : undefined)) : undefined;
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
  const all = members.map((m) => m.at.position);
  const [first] = members;
  if (first === undefined || broken || all.length < 2) {
    return undefined;
  }
  if (kind === "line") {
    return { shape: { type: "LineString", coordinates: all }, ...spanOf(list) };
  }
  const corners = uncrossed(same(members.at(-1), first) ? all.slice(0, -1) : all);
  const [start = first.at.position] = corners;
  return kind === "area" && corners.length >= 3 && !crosses(members)
    ? { shape: { type: "Polygon", coordinates: [[...corners, start]] }, ...spanOf(list) }
    : undefined;
}

/** A circle for each position of `list` with a radius in `own`, a point for any other. */
const each = ({ members }: Item, own: readonly (Distance | undefined)[]): ReadShape[] =>
  members.map(({ at }, i) => {
    const d = own[i];
    return d?.radius === undefined
      ? { shape: { type: "Point", coordinates: at.position }, start: at.start, end: at.end }
      : {
          shape: { type: "Polygon", coordinates: [circle(at.position, d.radius)] },
          start: Math.min(at.start, d.start),
          end: Math.max(at.end, d.end)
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
 * is points: a shape through the others is not the one the text states. `stated` are the distances
 * of the text, in its order.
 */
export function readShapes(
  text: string,
  positions: readonly ReadPosition[],
  problems: readonly PositionProblem[],
  stated: readonly Distance[]
): ShapesRead {
  const shapes: ReadShape[] = [];
  const unshown: Remark[] = [];
  const plain = marked(text, problems);
  const parts = lists(plain, positions).map(items);
  const heads = new Set(parts.map(([first]) => first));
  let kind: Kind;
  let last = 0;
  let taken: Distance | undefined;
  inOrder(parts.flat(), stated).forEach((placed, i, row) => {
    if (!("list" in placed)) {
      return;
    }
    const { list, start, end } = placed;
    if (heads.has(list)) {
      kind = kindOf(
        plain.slice(last, start),
        taken !== undefined && continues(list) ? undefined : kind
      );
    }
    const [before, after] = beside(plain, row, i, { end: last, taken });
    const one = before === undefined ? whole(list, kind) : undefined;
    const own = one === undefined ? radii(list, before, after) : [];
    for (const shape of one === undefined ? each(list, own) : [one]) {
      shapes.push(shape);
    }
    taken = own.at(-1);
    const circles = before !== undefined || taken !== undefined;
    // One position may be `IN AREA` or of a `CABLE`.
    if (one === undefined && !circles && kind !== undefined && list.members.length > 1) {
      const what = kind === "line" ? "a line" : "an area";
      unshown.push({ start, end, what: `is ${what} that is not drawn` });
    }
    last = end;
  });
  return { shapes, unshown };
}
