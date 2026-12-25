import type { Position } from "../foundation/geometry";
import type { ReadPosition, Span } from "./position";

/** A position in the text. One without `position` was not read. */
export interface Place extends Span {
  readonly position?: Position;
}

/** What `marked` writes for the words of a radius. */
export const RADIUS_MARK = "\u0001";
/**
 * The positions of a text as lists (plan §5). What stands between two of them is read as a short
 * code, one letter for each piece: `L` the number or letter of an item, `r` a radius (`marked`), `9`
 * figures, `w` a word. Separators and words that lead on are left out.
 */
const PIECES = new RegExp(
  [
    // `2.`, `3)`, `(4)`, `05.`, `B.`; a letter also with a colon or a hyphen (`A:`, Kystverket NAVAREA XIX
    // 144/26; `A-`, SHN NAVAREA VI 0425/26) or alone on its line (IHM NAVAREA III 0092/22). It may
    // be written on to the longitude before it, `014-27.88E2.` (Polish warnings).
    String.raw`(?:^|(?<=[\s,;/.:]))\(?(?:(?:0(?=\d[.)]))?(?<number>\d{1,2}|[A-Z])[.)](?![A-Z]?\d)|(?<letter>[A-Z])(?::|[ \t]?-(?![A-Z])))`,
    String.raw`(?<=\n[ \t]*)(?<alone>[A-Z])(?=[ \t]*\r?\n)`,
    // Or with no mark right before its position, `A 55-31.1N`, when it goes on or is the first, but
    // not the article of `WITH A RADIUS`.
    String.raw`(?<bare>[A-Z])(?<=(?:^|[\n.,;:])[ \t]*[A-Z])(?=[ \t]*$)`,
    String.raw`\b(?:AND|TO|THENCE|THEN|BACK|VIA|THROUGH|PSN|POSN?|POSITIONS?|WGS[ -]?84)\b`,
    // A note, `(SE CORNER)`, `(BUOY NO 7)`.
    String.raw`\((?:[^()\d\x01]{1,40}|(?=[^()]*[A-Z]{2})[^()\x01]{1,40})\)`,
    // A light's or a racon's own number or letters: `FL (2) 10S`, `RACON (K)`.
    String.raw`(?<light>\b(?:RACON|MO|[VUI]?Q|L?FL|OC)\.?\s?\([A-Z\d+]{1,5}\))`,
    // A letter alone is no word, nor are two of these: they may be what is left of a coordinate,
    // `020-08 EE`, or name a corner, `SW`.
    String.raw`(?<radius>\x01)|(?<figures>\w*\d\w*)|(?<word>(?![NSEWO]{2}\b)\w{2,})`
  ].join("|"),
  "g"
);

export interface Gap {
  readonly code: string;
  /** The last number or letter in it. */
  readonly label: string | undefined;
  /** Whether it is the next one after those before. */
  readonly goesOn: boolean;
}

/** Whether `label` is the next number or letter after `last`. The first may be missing: `a 2. b`. */
export const isNext = (last: string | undefined, label: string): boolean =>
  last === undefined
    ? label === "2" || label === "B"
    : label ===
      (/\d/.test(last) ? String(Number(last) + 1) : String.fromCharCode(last.charCodeAt(0) + 1));

/** Whether `label` is the first number or letter of a list. */
export const isFirst = (label: string | undefined): boolean => label === "1" || label === "A";
type Groups = Readonly<Record<string, string | undefined>>;
const labelIn = (g: Groups): string | undefined => g.number ?? g.letter ?? g.alone ?? g.bare;
const CODES = [
  ["radius", "r"],
  ["word", "w"],
  ["light", "w"],
  ["figures", "9"]
] as const;
const codeOf = (g: Groups): string => CODES.find(([k]) => g[k] !== undefined)?.[1] ?? "";

/**
 * The text of a gap as a code. In a `list`, up to the first word, only a number or letter that goes
 * on with those before, or starts another list, counts as one: others may be what is left of a
 * coordinate (`46.44. W`, `15X°47.3′ W)`).
 */
export function readGap(gap: string, list?: { last: string | undefined }): Gap {
  let code = "";
  let label: string | undefined;
  let goesOn = true;
  let free = list === undefined;
  for (const { groups: g = {} } of gap.matchAll(PIECES)) {
    const name = labelIn(g);
    if (name === undefined) {
      const piece = codeOf(g);
      free ||= piece === "r" || piece === "w";
      code += piece;
      continue;
    }
    const next = isNext(label ?? list?.last, name);
    const bare = g.bare !== undefined;
    if (next || isFirst(name) || (free && !bare)) {
      label = name;
      goesOn &&= next;
      code += "L";
    } else {
      code += bare ? "" : "9";
    }
  }
  return { code, label, goesOn: goesOn && label !== undefined };
}

export interface Member {
  readonly at: Place;
  readonly label: string | undefined;
  /** The last number or letter before it, also with words after that: `1) LIGHT a`. */
  readonly last: string | undefined;
  /** The code of the text before it, back to the position before. */
  readonly before: string;
}

/** Positions of one list, or of one item of it. */
export interface List {
  readonly members: readonly Member[];
  /** Whether its first number or letter, with nothing or a radius after it, is the next one after
   *  those of the list before. */
  readonly goesOn: boolean;
}
export interface Item extends List {
  /** A member of it was not read, or other figures stand in it. */
  readonly broken: boolean;
  /** It is all of its list. */
  readonly all: boolean;
}

/** Whether each of `members` has a number or letter of its own. The first may be missing. */
export const lettered = (members: readonly Member[]): boolean =>
  members.slice(1).every((m) => m.label !== undefined);

/** `text` with each of `radii`, in text order, as RADIUS_MARK and spaces. */
export function marked(text: string, radii: readonly Span[]): string {
  let out = "";
  let at = 0;
  for (const { start, end } of radii) {
    const from = Math.max(at, start);
    out += text.slice(at, from) + RADIUS_MARK.padEnd(end - from);
    at = end;
  }
  return out + text.slice(at);
}

/** Whether `label` after the positions of a list starts another one. It does not after a single position
 *  without another number or letter: in `a (A) b (B)` they stand after the positions. */
const startsAnew = ([first, second]: readonly Member[], label: string | undefined): boolean =>
  isFirst(label) && (second !== undefined || (first?.label ?? label) !== label);

/** Adds a member to its list. Two not read with no number or letter between them are pieces of one. */
function add(members: Member[], next: Member): void {
  const before = members.at(-1);
  if (before && next.label === undefined && !before.at.position && !next.at.position) {
    members[members.length - 1] = { ...before, at: { ...next.at, start: before.at.start } };
  } else {
    members.push(next);
  }
}

/**
 * The lists of `text`, read by `marked`, of all its positions in their order. One ends at any word or
 * radius, at the first number or letter of another list, and where an item starts within an item
 * (`2. A.`).
 */
export function lists(text: string, all: readonly Place[]): List[] {
  const out: { members: Member[]; goesOn: boolean }[] = [];
  let end = 0;
  let last: string | undefined;
  for (const at of all) {
    const members = out.at(-1)?.members;
    const { code, label, goesOn } = readGap(text.slice(end, at.start), members && { last });
    const joins = /^9*(?:L9*)?$/.test(code) && !startsAnew(members ?? [], label);
    last = joins ? (label ?? last) : label;
    if (members !== undefined && joins) {
      add(members, { at, label, last, before: code });
    } else {
      // `DEPTH 20 M. POSITIONS: a`: a letter after figures is a unit.
      const own = /(?:^|[^9])L$/.test(code) ? label : undefined;
      out.push({
        members: [{ at, label: own, last, before: code }],
        goesOn: goesOn && /L(?:r.*)?$/.test(code)
      });
    }
    end = at.end;
  }
  return out;
}

/** Whether two members are at one position. */
export const same = (a: Member | undefined, b: Member | undefined): boolean =>
  a?.at.position?.[0] === b?.at.position?.[0] && a?.at.position?.[1] === b?.at.position?.[1];

/** Whether the first position of `members` comes again before the last. */
export const crosses = (members: readonly Member[]): boolean =>
  members.slice(1, -1).some((m) => same(m, members[0]));

/**
 * The items of a list. Numbers or letters that each stand before one position number the corners of
 * one list, whose last may be its first again; before more than one, each starts a list of its own.
 */
export function items({ members, goesOn }: List): Item[] {
  const [first] = members;
  const own: Member[][] = [];
  for (const m of members) {
    if (m === first || m.label !== undefined) {
      own.push([m]);
    } else {
      own.at(-1)?.push(m);
    }
  }
  const last = own.at(-1);
  // A first corner that was not read may be the one the last repeats.
  const lost = isFirst(first?.label) && first?.at.position === undefined;
  const closes = own.length > 2 && last?.length === 2 && (lost || same(last[1], first));
  const corners = own.every((part) => part.length === 1 || (closes && part === last));
  const parts = corners ? [members] : own;
  return parts.map((part, i) => ({
    members: part,
    goesOn: i > 0 || goesOn,
    broken:
      part.some((m) => m.at.position === undefined || (m !== part[0] && m.before.includes("9"))) ||
      (i > 0 && /9$/.test(part[0]?.before ?? "")) ||
      /9L/.test(parts[i + 1]?.[0]?.before ?? ""),
    all: parts.length === 1
  }));
}
