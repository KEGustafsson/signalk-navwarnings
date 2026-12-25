import { linesCross } from "../foundation/distance";
import { EARTH_RADIUS_M, type Position, type WarningShape } from "../foundation/geometry";
import type { Distance } from "./distance";
import { crosses, items, lists, marked, readGap, same, type Item } from "./lists";
import type { PositionProblem, ReadPosition, Span } from "./position";

/** A shape read from text, with the stretch of text it was read from. */
export interface ReadShape extends Span {
  readonly shape: WarningShape;
}

/** A stretch of the text that states more than the shapes show, and what it is. */
export interface Unshown extends Span {
  readonly what: string;
}

export interface ShapesRead {
  readonly shapes: readonly ReadShape[];
  readonly unshown: readonly Unshown[];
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
/** Words that say positions follow. */
const FOLLOW = String.raw`(?:[\s:,.()-]|\b(?:THE|FOLLOWING|EACH|APPROX(?:IMATE(?:LY)?)?|POSITIONS?|POINTS?|COORDINATES|PSNS?|POSN?|WGS\s?84)\b)*$`;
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
const OWN_LABEL = /(?<=\s)\(?(?:\d{1,2}|[A-Z])[.):-]?(?:\s+(?:PSN|POSN?|POSITION))?\s*$/;

/**
 * What the text before a list makes it: the last such word counts. With none, an item's number or
 * letter and three words at most go on with what the list before is: `… AND COASTLINE B. …` (IHM
 * NAVAREA III 0092/22).
 */
function kindOf(before: string, previous: Kind): Kind {
  const last = [...before.replace(OWN_LABEL, "").matchAll(HEADING)].at(-1);
  if (last !== undefined) {
    return last.groups?.area === undefined ? "line" : "area";
  }
  const { code } = readGap(before);
  return code.endsWith("L") && code.split("w").length <= 4 ? previous : undefined;
}

/** Nothing but words that may stand between a radius and the centre after it: `OF PSN`. */
const TO_CENTRE =
  /^(?:[\s.:,()]|\b(?:OF|FROM|AROUND|CENT(?:RED|ERED|RE|ER)|ON|IN|AT|THE|FOLLOWING|EACH|PSNS?|POSN?|POSITIONS?|APPROX)\b)*$/;
/** Those that say it is that centre's, not the one's before it. */
const LEADS_ON = /\b(?:OF|FROM|AROUND|CENT(?:RED|ERED|RE|ER))\b/;
/** Nothing but words that may stand between a centre and its radius: `AND AREA WITH`, `. NAVIGATION
 *  IN` (HHI 436/26). */
const TO_RADIUS = /^(?:[\s.,;()-]|\b(?:WGS\s?84|AND|WITH|AREA|AN?|THE|APPROX|NAVIGATION|IN)\b)*$/;

/** A list where it stands in the text. */
interface Placed extends Span {
  readonly list: Item;
}
/** The lists and the distances of a text, in its order. */
type Row = readonly (Placed | Distance)[];

/**
 * Whether the radius `d` is that of the list that starts at `start`: it leads on to it, `WITHIN 2 NM
 * OF a`, or stands right before it, `RADIUS 2 NM, a`, and not right after another position, read or
 * not. The list before ends at `end` and has the radius `taken`.
 */
function leadsTo(
  text: string,
  d: Distance,
  start: number,
  { end, taken }: { end: number; taken: Distance | undefined }
): boolean {
  const lead = text.slice(d.end, start);
  const gap = text.slice(end, d.start);
  const unread = gap.lastIndexOf("\0");
  const free = unread === -1 && (end === 0 || (taken !== undefined && taken !== d));
  // A number or letter parts them too: `WITHIN 15 MILES OF: A. a B. b` (HYDROPAC 3734/26).
  const parted =
    (!free && TO_RADIUS.test(gap.slice(unread + 1))) || readGap(lead).code.endsWith("L");
  return TO_CENTRE.test(lead.replace(OWN_LABEL, "")) && (!parted || LEADS_ON.test(lead));
}

/** Whether the radius `d` is that of the position that ends at `end`: it stands right after it, `a,
 *  RADIUS 2 NM`, and does not lead on to the `next`. */
function follows(text: string, d: Distance, end: number, next: number | undefined): boolean {
  const rest = text.slice(d.end, next);
  const leads = next !== undefined && TO_CENTRE.test(rest) && LEADS_ON.test(rest);
  return !leads && TO_RADIUS.test(text.slice(end, d.start));
}

/** The radius of the list at `i` in `row`: the distance before it or, of one position, after it. */
function radiusOf(
  text: string,
  row: Row,
  i: number,
  previous: { end: number; taken: Distance | undefined }
): Distance | undefined {
  const [before, placed, after, next] = [row[i - 1], row[i], row[i + 1], row[i + 2]];
  const { start = 0, end = 0 } = placed ?? {};
  if (before !== undefined && "radius" in before && leadsTo(text, before, start, previous)) {
    return before;
  }
  const alone = placed !== undefined && "list" in placed && placed.list.members.length === 1;
  return alone && after !== undefined && "radius" in after && follows(text, after, end, next?.start)
    ? after
    : undefined;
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

/** The circles of the radius `own` around the positions of `list`, or the positions. */
function each({ members, broken }: Item, own: Distance | undefined): ReadShape[] {
  // `WITHIN 2 NM OF a, b` may mean the water between them too: of several only lettered ones are
  // centres, or the first before them, `A. WITHIN 2 NM OF a B. b`.
  const [first, ...more] = members;
  const lettered = more.every((m) => m.label !== undefined);
  return members.map((m) => {
    const { at } = m;
    const centre = !broken && lettered && (m === first || first?.label !== undefined);
    return own?.radius === undefined || !centre
      ? { shape: { type: "Point", coordinates: at.position }, start: at.start, end: at.end }
      : {
          shape: { type: "Polygon", coordinates: [circle(at.position, own.radius)] },
          start: Math.min(at.start, own.start),
          end: Math.max(at.end, own.end)
        };
  });
}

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
  const unshown: Unshown[] = [];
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
      kind = kindOf(plain.slice(last, start), kind);
    }
    taken = radiusOf(plain, row, i, { end: last, taken });
    const one = taken === undefined ? whole(list, kind) : undefined;
    for (const shape of one === undefined ? each(list, taken) : [one]) {
      shapes.push(shape);
    }
    // One position may be `IN AREA` or of a `CABLE`.
    const several = list.members.length > 1;
    if (one === undefined && taken === undefined && kind !== undefined && several) {
      const what = kind === "line" ? "a line" : "an area";
      unshown.push({ start, end, what: `${what} that is not drawn` });
    }
    last = end;
  });
  return { shapes, unshown };
}
