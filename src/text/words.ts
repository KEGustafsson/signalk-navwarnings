/**
 * The words of a text next to a position, and what each one is (plan §5): residue.ts steps
 * through them to find text that was not read.
 */
import { measures, MONTH } from "./measures";
import { aloneOnLine } from "./lists";
import { radiusAmounts } from "./radius";

export interface Span {
  readonly start: number;
  readonly end: number;
}

/** A word of the text: `raw` as written, `core` without the punctuation at its edges. */
export interface Token extends Span {
  readonly raw: string;
  readonly core: string;
}

/**
 * What a word next to a position is. `list`: a separator, a list word or a list
 * number, which a list may hold. `letter`: one letter, two that may be
 * hemispheres or an O for a zero, or marks and symbols alone. `unsure`: a word
 * of two letters or a name such as `D371`, which may be what is left of a
 * number (`SB` for `58`, `Z7` for `27`). `amount`: a number with its unit
 * written on to it, or a word of the amount and unit of a radius wording
 * (`WITHIN 05NM`, `9\nM RADIUS`). `numeric`: any other word with a digit.
 * `prose`: a word that ends the look.
 */
export type Kind = "list" | "letter" | "unsure" | "amount" | "numeric" | "prose";

/**
 * Marks trimmed from both ends of a word. They are trimmed by scanning in from each end, not
 * with a pattern anchored only at the end, which is tried again at each mark of a long run
 * and takes time growing with the square of its length.
 */
const EDGE = ',;:./()"“”-';
export const LIST_WORD = /^(?:AND|TO|THENCE|THEN|VIA|THROUGH|PSN|POSN?|POSITIONS?)?$/;
/** The corner a position is, in brackets after it: `(NE)`. */
const CORNER = /^\([NS][EW]\)[,;.]?$/;
/**
 * A list number or letter, `2.`, `3)`, `(4)`, `B.`, also before a colon, `2:`. No number starts
 * with 0. A letter may also stand before a hyphen or alone (`B-`, `B`), where `listMarks` reads
 * one: before a position (`A-57-00S`, `A - 41-07.06S`) or alone on its line.
 */
const MARKER = /^(?:\(?(?:[1-9]\d?|[A-Z])[.):]|[A-Z]-?)$/;
/**
 * A list number or letter where it stands in the text, also written on to a longitude,
 * `014-27.88E2.`, and one closed by `)` written on to the position after it, `2)55-05.0N`.
 * After a comma it is one unless a digit stands before the comma (`1,5` is a decimal).
 */
const MARKERS = /(?<![\d.(]|\d,)\(?(?<![A-Z](?=[A-Z]))([1-9]\d?|[A-Z])(?:[.):](?!\S)|\)(?=\d))/g;
/**
 * A letter with a stop or hyphen written on to the latitude after it (`A.38-59.17S`,
 * `A-57-00S`), before a hyphen and the position or a position word (`A - 41-07.06S`,
 * `A - PSN`), or before a line break, which counts when the letter is alone on its line
 * (`aloneOnLine`). The character before it is matched, not looked behind at, which keeps the
 * scan of a long word as fast as the one of `MARKERS`.
 */
const LETTER_MARKERS =
  /(?:^|[^\w.(])([A-Z])(?:[.-](?=\d)|(?=[ \t]*-[ \t]*(?:\d|PSN|POSN?|POSITION))|(?=[ \t]*\r?\n))/dg;

/** Each list number or letter of `text` with its label, in text order. */
function markerLabels(text: string): { at: number; label: string }[] {
  const found = [...text.matchAll(MARKERS)].map((m) => ({ at: m.index, label: m[1] ?? "" }));
  for (const m of text.matchAll(LETTER_MARKERS)) {
    const at = m.indices?.[1]?.[0] ?? m.index;
    const glued = /[.-]/.test(text.charAt(at + 1)) || /^[ \t]*-/.test(text.slice(at + 1, at + 8));
    if (glued || aloneOnLine(text, at)) {
      found.push({ at, label: m[1] ?? "" });
    }
  }
  return found.sort((a, b) => a.at - b.at);
}

/** A number with a unit written on to it: `9NM`, `121200Z`, `1500M`. */
const WITH_UNIT = /^([\d.,/-]+)([A-Z]+)$/;
/**
 * A name of letters and a number, `D371`, `BR-42`, `NR.11126`, maybe with a letter after it, as
 * icebergs have (`D33B`, NGA HYDROLANT 2572/26): not a hemisphere and digits, `N5507`, nor digits and
 * a hemisphere. Or a field's or well's name that ends in letters after a hyphen, as the NAVAREA I rig
 * list of 2026-12-14 writes them: `P18-A`, `N05-A`, `K17-FA-1`, `15/9-B`, `49/10A-GROVE` (WZ 827/26).
 * No coordinate has a hyphen before a letter other than a hemisphere or an O for a zero. Or a
 * ship's nine-figure number (`FCS/995031119`, AMSA AUSCOAST 267/26), or a word and a number
 * (`ICEBERG1`, SHN NAVAREA VI).
 */
const NAME =
  /^(?:(?=[A-Z]*[^NSEWO\d.-])[A-Z]{1,4}[.-]?\d{1,6}(?![NSEWO])[A-Z]?|(?:[A-Z]{1,4}\d{1,4}|\d{1,4}\/\d{1,4})-(?![NSEWO])[A-Z]{1,3}(?:-\d{1,2})?|\d{1,4}\/\d{1,4}[A-Z]?-[A-Z]{3,}|[A-Z]{5,}\d{1,3}|(?:[A-Z]{2,}\/)?\d{9})$/;
/** A date by year, month and day, maybe with more days: `2026-12-21+22+23` (POLISH NAV WARN 342/26). */
const DATE = /^(?:19|20)\d{2}-[01]\d-[0-3]\d(?:[+/][0-3]\d)*$/;
/** A size of two sides: `28X25NM` (icebergs, SHN NAVAREA VI). */
const SIZE = /^\d{1,3}X\d{1,3}(?:NM|M)$/;
/** A number of a paragraph: `2.2.3.` (IHM NAVAREA III 0034/24), `2-`, `1.-` (0137/26). */
const PARAGRAPH = /^\d{1,2}(?:(?:\.\d{1,2}){2,}\.?|\.?-)$/;

/**
 * Whether `t` is the number of a paragraph: first on its line, with a word of three letters or more,
 * or `OF`, `TO` or the like, after it, which no coordinate has.
 */
function startsParagraph(text: string, t: Token): boolean {
  // `2.ICEBERGS GREATER THAN 10NM` (SHN NAVAREA VI): the number written on to its word.
  return (
    (PARAGRAPH.test(t.raw) || /^\d{1,2}\.[A-Z]{4,}$/.test(t.raw)) &&
    /(?:^|\n)[ \t]{0,20}$/.test(text.slice(Math.max(0, t.start - 21), t.start)) &&
    /^[ \t]{1,20}(?:\(?[A-Z]{3}|(?:OF|TO|IN|AT|ON|BY) )/.test(text.slice(t.end, t.end + 24))
  );
}
/** A whole number as a count or a name is written, `15`, `24416`: no 0 before it. */
export const COUNT = /^[1-9]\d{0,5}$/;

/**
 * The text, where each of its list numbers and letters that counts as one
 * starts, and which of its characters are the amount and unit of a radius
 * wording (radius.ts).
 */
export interface Reading {
  readonly text: string;
  /** Found on first use: a text with no position next to a word never needs them. */
  readonly marks: () => ReadonlySet<number>;
  readonly radii: Uint8Array;
}

export function radiusMask(text: string): Uint8Array {
  const mask = new Uint8Array(text.length);
  for (const { start, end } of radiusAmounts(text)) {
    mask.fill(1, start, end);
  }
  return mask;
}

/** Whether all of `t` but its edge punctuation is the amount or unit of a radius wording. */
function inRadius(r: Reading, t: Token): boolean {
  const start = t.start + t.raw.indexOf(t.core);
  return t.core !== "" && r.radii[start] === 1 && r.radii[start + t.core.length - 1] === 1;
}

const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);

/** `raw` without the marks at its ends, its inner marks kept. */
function trimEdges(raw: string): string {
  let from = 0;
  let to = raw.length;
  while (from < to && EDGE.includes(raw.charAt(from))) {
    from += 1;
  }
  while (to > from && EDGE.includes(raw.charAt(to - 1))) {
    to -= 1;
  }
  return raw.slice(from, to);
}

function token(text: string, start: number, end: number): Token {
  const raw = text.slice(start, end);
  return { start, end, raw, core: trimEdges(raw) };
}

/** The word after `at`, cut at `to`. */
export function wordAfter(text: string, at: number, to: number): Token | undefined {
  let start = at;
  while (start < to && isSpace(text[start])) {
    start += 1;
  }
  let end = start;
  while (end < to && !isSpace(text[end])) {
    end += 1;
  }
  return end > start ? token(text, start, end) : undefined;
}

/** The word before `at`, cut at `from`. */
export function wordBefore(text: string, at: number, from: number): Token | undefined {
  let end = at;
  while (end > from && isSpace(text[end - 1])) {
    end -= 1;
  }
  let start = end;
  while (start > from && !isSpace(text[start - 1])) {
    start -= 1;
  }
  return end > start ? token(text, start, end) : undefined;
}

/**
 * Where each list number or letter of `text` starts. One counts when the one or
 * two before it stand earlier in the text: the first two always (the Polish
 * warnings number from the second corner), `4.` after `3.` or `2.`. Degrees
 * parted from their minutes, `56. 00.548N`, are then no list number, and what
 * follows them is not a list of its own.
 */
export function listMarks(text: string): Set<number> {
  const marks = new Set<number>();
  const seen = new Set<number>();
  for (const { at, label } of markerLabels(text)) {
    // Numbers and letters each count from one, kept apart by sign.
    const value = /\d/.test(label) ? Number(label) : -(label.charCodeAt(0) - 64);
    const step = Math.sign(value);
    if (Math.abs(value) <= 2 || seen.has(value - step) || seen.has(value - 2 * step)) {
      seen.add(value);
      marks.add(at);
    }
  }
  return marks;
}

/**
 * Whether `t` is a list number or letter where `listMarks` found one, maybe after the
 * separators that part a list's members, written on to it (`;2)`, `,(3)`).
 */
function isMarker(r: Reading, t: Token): boolean {
  const lead = /^[,;:/]*/.exec(t.raw)?.[0].length ?? 0;
  return MARKER.test(t.raw.slice(lead)) && r.marks().has(t.start + lead);
}

/** Whether `t` may stand between the members of a list: a separator, a list word or number, a corner's name. */
const isListWord = (r: Reading, t: Token): boolean =>
  LIST_WORD.test(t.core) || CORNER.test(t.raw) || isMarker(r, t);

/** What `t` is, read alone: a number that is an amount by the unit after it is still `numeric`. */
export function kindOf(r: Reading, t: Token): Kind {
  if (isListWord(r, t)) {
    return "list";
  }
  if (startsParagraph(r.text, t)) {
    return "prose";
  }
  if (inRadius(r, t) || DATE.test(t.core) || SIZE.test(t.core)) {
    return "amount";
  }
  const bare = t.core.replace(/[^A-Z0-9]/g, "");
  if (/^[A-Z]?$/.test(bare) || /^[NSEWO]{2}$/.test(bare)) {
    return "letter";
  }
  if (!/\d/.test(bare)) {
    return /^[A-Z]{2}$/.test(bare) ? "unsure" : "prose";
  }
  const glued = WITH_UNIT.exec(t.core);
  if (glued !== null && measures(glued[1] ?? "", glued[2] ?? "")) {
    return "amount";
  }
  return NAME.test(t.core) ? "unsure" : "numeric";
}

/** Whether only spaces of one line stand between `a` and `b`, and no punctuation ends `a`. */
export function sameLine(text: string, a: Token, b: Token): boolean {
  return a.raw.endsWith(a.core) && !/[^ \t]/.test(text.slice(a.end, b.start));
}

/**
 * Whether only spaces, maybe a line break, stand between `a` and `b`, and no
 * punctuation ends `a`: a unit may wrap to the next line, as the radius
 * grammar of radius.ts reads it (`9\nNM RADIUS`).
 */
export function spacedOnly(text: string, a: Token, b: Token): boolean {
  return a.raw.endsWith(a.core) && !/\S/.test(text.slice(a.end, b.start));
}

/** A day of a month, and what may stand between the days of one: `24 THRU 31 DEC`, `04, 11 AND 18 DEC`. */
const DAY = /^(?:0?[1-9]|[12]\d|3[01])$/;
const DAYS_JOINED = /^(?:THRU|THROUGH|TO|UNTIL|AND)$/;
/** How many days one month is written after. */
const DAYS = 8;

/** Where the month of the days that start with `t` ends, or -1 when `t` is not the first of two. */
function daysEnd(r: Reading, t: Token, to: number): number {
  let last = t;
  for (let n = 0; n < DAYS && DAY.test(last.core); n += 1) {
    let next = wordAfter(r.text, last.end, to);
    if (next !== undefined && DAYS_JOINED.test(next.core)) {
      next = wordAfter(r.text, next.end, to);
    }
    if (next === undefined) {
      return -1;
    }
    if (n > 0 && MONTH.test(next.core)) {
      return next.end;
    }
    last = next;
  }
  return -1;
}

/**
 * Where the amount or time that starts with the number `t` ends, or -1 when
 * `t` is not one: its unit follows after spaces, on the same line or the next,
 * maybe after three digits of thousands on its line (`2 500 M`), and a year may
 * follow a month (`12 DEC 26`).
 */
export function amountEnd(r: Reading, t: Token, to: number): number {
  const days = daysEnd(r, t, to);
  if (days !== -1) {
    return days;
  }
  let last = t;
  let number = t.core;
  let next = wordAfter(r.text, last.end, to);
  if (next !== undefined && /^[1-9]\d?$/.test(t.core) && /^\d{3}$/.test(next.core)) {
    if (!sameLine(r.text, last, next)) {
      return -1;
    }
    number = "1000";
    last = next;
    next = wordAfter(r.text, last.end, to);
  }
  if (next === undefined || !measures(number, next.core) || !spacedOnly(r.text, last, next)) {
    return -1;
  }
  const year = MONTH.test(next.core) ? wordAfter(r.text, next.end, to) : undefined;
  return year !== undefined && /^(?:\d{2}|\d{4})$/.test(year.core) ? year.end : next.end;
}

/** The span without the punctuation at its edges. */
export function trimmed(text: string, start: number, end: number): Span {
  let [s, e] = [start, end];
  while (s < e && /[\s,;:(/-]/.test(text[s] ?? "")) {
    s += 1;
  }
  while (e > s && /[\s,;:.)/-]/.test(text[e - 1] ?? "")) {
    e -= 1;
  }
  return { start: s, end: e };
}
