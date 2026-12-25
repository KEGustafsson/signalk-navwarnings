import type { PositionProblem, ReadPosition } from "./position";

/**
 * The positions of a text as lists (plan §5). What stands between two of them is read as a short
 * code, one letter for each piece: `L` the number or letter of an item, `?` a position that was not
 * read, `9` other figures, `w` a word. Separators and words that lead on are left out.
 */
const PIECES = new RegExp(
  [
    // `2.`, `3)`, `(4)`, `B.`; a letter also with a colon or a hyphen (`A:`, Kystverket NAVAREA XIX
    // 144/26; `A-`, SHN NAVAREA VI 0425/26) or alone on its line (IHM NAVAREA III 0092/22). It may
    // be written on to the longitude before it, `014-27.88E2.` (Polish warnings).
    String.raw`(?:^|(?<=[\s,;/.:]))\(?(?:(?<number>\d{1,2}|[A-Z])[.)](?![A-Z]?\d)|(?<letter>[A-Z])(?::|[ \t]?-(?![A-Z])))`,
    String.raw`(?<=\n[ \t]*)(?<alone>[A-Z])(?=[ \t]*\r?\n)`,
    String.raw`\b(?:AND|TO|THENCE|THEN|BACK|VIA|THROUGH|PSN|POSN?|POSITIONS?|WGS[ -]?84)\b`,
    String.raw`\([^()\d\0]{1,40}\)`,
    // A letter alone is no word, nor are two of these: they may be what is left of a coordinate,
    // `020-08 EE`, or name a corner, `SW`.
    String.raw`(?<unread>\0)|(?<figures>\w*\d\w*)|(?<word>(?![NSEW]{2}\b)\w{2,})`
  ].join("|"),
  "g"
);

export interface Gap {
  readonly code: string;
  /** The last number or letter in it. */
  readonly label: string | undefined;
}

/** Whether `label` may stand after `last`, the last number or letter of a list or before it: the
 *  next one, or the first of another list. The first may be missing: `a 2. b 3. c`. */
function goesOn(last: string | undefined, label: string): boolean {
  const next = /\d/.test(last ?? "")
    ? String(Number(last) + 1)
    : String.fromCharCode((last ?? "").charCodeAt(0) + 1);
  return [next, "1", "A", ...(last === undefined ? ["2", "B"] : [])].includes(
    label.replace(/^0(?=\d)/, "")
  );
}

/**
 * The text of a gap, its positions that were not read written as a null character, as a code. In a
 * `list`, up to the first word, and after a position that was not read, only a number or letter that
 * goes on with those before counts as one: others may be what is left of a coordinate (`46.44. W`,
 * `15X°47.3′ W)`).
 */
export function readGap(gap: string, list?: { last: string | undefined }): Gap {
  let code = "";
  let label: string | undefined;
  let last = list?.last;
  let free = list === undefined;
  for (const { groups: g = {} } of gap.matchAll(PIECES)) {
    const name = g.number ?? g.letter ?? g.alone;
    if (name !== undefined && (free || goesOn(last, name))) {
      last = name;
      label = name;
      code += "L";
    } else {
      const piece = g.unread ? "?" : g.word ? "w" : (name ?? g.figures) ? "9" : "";
      free = piece !== "?" && (free || piece === "w");
      code += piece;
    }
  }
  return { code, label };
}

export interface Member {
  readonly at: ReadPosition;
  readonly label: string | undefined;
  /** The code of the text before it, back to the position before. */
  readonly before: string;
}

/** Positions of one list, and the code of the text after it. */
export interface List {
  readonly members: readonly Member[];
  readonly after: string;
}

/** The positions of one item of a list. A broken one has a member that was not read. */
export interface Item {
  readonly members: readonly Member[];
  readonly broken: boolean;
}

/** `text` with each of `problems`, in text order, as a null character and spaces. */
export function marked(text: string, problems: readonly PositionProblem[]): string {
  let out = "";
  let at = 0;
  for (const p of problems) {
    if (p.end > at) {
      const start = Math.max(at, p.start);
      out += `${text.slice(at, start)}\0${" ".repeat(p.end - start - 1)}`;
      at = p.end;
    }
  }
  return out + text.slice(at);
}

/**
 * The lists of `text`, read by `marked`. One ends at any word, at the first number or letter of
 * another list, and where an item starts within an item (`2. A.`).
 */
export function lists(text: string, positions: readonly ReadPosition[]): List[] {
  const out: { members: Member[]; after: string }[] = [];
  let end = 0;
  let last: string | undefined;
  for (const at of positions) {
    const list = out.at(-1);
    const { code, label } = readGap(text.slice(end, at.start), list && { last });
    if (list !== undefined) {
      list.after = code;
    }
    if (list !== undefined && /^[?9]*(?:L[?9]*)?$/.test(code) && label !== "1" && label !== "A") {
      list.members.push({ at, label, before: code });
      last = label ?? last;
    } else {
      const own = code.endsWith("L") ? label : undefined;
      out.push({ members: [{ at, label: own, before: code }], after: "" });
      last = label;
    }
    end = at.end;
  }
  const list = out.at(-1);
  if (list !== undefined) {
    list.after = readGap(text.slice(end), { last }).code;
  }
  return out;
}

/** Whether two members are at one position. */
export const same = (a: Member | undefined, b: Member | undefined): boolean =>
  a?.at.position[0] === b?.at.position[0] && a?.at.position[1] === b?.at.position[1];

/** Whether the first position of `members` comes again before the last. */
export const crosses = (members: readonly Member[]): boolean =>
  members.slice(1, -1).some((m) => same(m, members[0]));

/**
 * The items of a list. Numbers or letters that each stand before one position number the corners of
 * one list, whose last may be its first again; before more than one, each starts a list of its own.
 * A position that was not read is of the item whose number or letter stands before it. At the ends
 * of a list, figures count only beside one: `5 NM RADIUS` is no member.
 */
export function items({ members, after }: List): Item[] {
  const [first] = members;
  const out: { members: Member[]; broken: boolean }[] = [];
  members.forEach((m, i) => {
    const item = out.at(-1);
    if (item !== undefined && m.label === undefined) {
      item.members.push(m);
      item.broken ||= m.before !== "";
      return;
    }
    if (item !== undefined) {
      item.broken ||= /[?9]L/.test(m.before);
    }
    out.push({ members: [m], broken: (i === 0 ? /\?9*$/ : /[?9]$/).test(m.before) });
  });
  const last = out.at(-1);
  if (last !== undefined) {
    last.broken ||= /^9*\?/.test(after);
  }
  // A first corner that was not read may be the one the last repeats.
  const lost = /\?9*(?:L9*)?$/.test(first?.before ?? "");
  const corners =
    members.length > 1 &&
    out.every(
      (item, i) =>
        item.members.length === 1 ||
        (i > 0 &&
          item === last &&
          item.members.length === 2 &&
          (lost || same(item.members[1], first)))
    );
  const broken =
    lost || /^9*(?:L9*)?\?/.test(after) || members.some((m, i) => i > 0 && /[?9]/.test(m.before));
  return corners ? [{ members, broken }] : out;
}
