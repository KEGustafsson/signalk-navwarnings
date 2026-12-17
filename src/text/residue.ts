import type { PositionProblem } from "./position";
import { endsInFigures, isUnit, measures, MONTH, namesLimit } from "./measures";
import { aloneOnLine } from "./lists";
import { radiusAmounts } from "./radius";

interface Span {
  readonly start: number;
  readonly end: number;
}

/** A word of the text: `raw` as written, `core` without the punctuation at its edges. */
interface Token extends Span {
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
type Kind = "list" | "letter" | "unsure" | "amount" | "numeric" | "prose";

/**
 * Marks trimmed from both ends of a word. They are trimmed by scanning in from each end, not
 * with a pattern anchored only at the end, which is tried again at each mark of a long run
 * and takes time growing with the square of its length.
 */
const EDGE = ',;:./()"“”-';
const LIST_WORD = /^(?:AND|TO|PSN|POSN?|POSITIONS?)?$/;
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
 * A name of letters and a number, `D371`, `BR-42`, `NR.11126`: not a hemisphere and digits,
 * `N5507`. Or a field's or well's name that ends in letters after a hyphen, as the NAVAREA I rig
 * list of 2026-12-14 writes them: `P18-A`, `N05-A`, `K17-FA-1`, `15/9-B`. No coordinate has a
 * hyphen before a letter other than a hemisphere or an O for a zero.
 */
const NAME =
  /^(?:(?=[A-Z]*[^NSEWO\d.-])[A-Z]{1,4}[.-]?\d{1,6}|(?:[A-Z]{1,4}\d{1,4}|\d{1,4}\/\d{1,4})-(?![NSEWO])[A-Z]{1,3}(?:-\d{1,2})?)$/;
/** A whole number as a count or a name is written, `15`, `24416`: no 0 before it. */
const COUNT = /^[1-9]\d{0,5}$/;

/** How many words are stepped over on the way to one that decides. */
const LOOK_WORDS = 8;
/** How many words one piece of unread text may span. */
const PIECE_WORDS = 12;

/**
 * The text, where each of its list numbers and letters that counts as one
 * starts, and which of its characters are the amount and unit of a radius
 * wording (radius.ts).
 */
interface Reading {
  readonly text: string;
  /** Found on first use: a text with no position next to a word never needs them. */
  readonly marks: () => ReadonlySet<number>;
  readonly radii: Uint8Array;
}

function radiusMask(text: string): Uint8Array {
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
function wordAfter(text: string, at: number, to: number): Token | undefined {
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
function wordBefore(text: string, at: number, from: number): Token | undefined {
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
function listMarks(text: string): Set<number> {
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

/** What `t` is, read alone: a number that is an amount by the unit after it is still `numeric`. */
function kindOf(r: Reading, t: Token): Kind {
  if (LIST_WORD.test(t.core) || isMarker(r, t)) {
    return "list";
  }
  if (inRadius(r, t)) {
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
function sameLine(text: string, a: Token, b: Token): boolean {
  return a.raw.endsWith(a.core) && !/[^ \t]/.test(text.slice(a.end, b.start));
}

/**
 * Whether only spaces, maybe a line break, stand between `a` and `b`, and no
 * punctuation ends `a`: a unit may wrap to the next line, as the radius
 * grammar of radius.ts reads it (`9\nNM RADIUS`).
 */
function spacedOnly(text: string, a: Token, b: Token): boolean {
  return a.raw.endsWith(a.core) && !/\S/.test(text.slice(a.end, b.start));
}

/**
 * Where the amount or time that starts with the number `t` ends, or -1 when
 * `t` is not one: its unit follows after spaces, on the same line or the next,
 * maybe after three digits of thousands on its line (`2 500 M`), and a year may
 * follow a month (`12 DEC 26`).
 */
function amountEnd(r: Reading, t: Token, to: number): number {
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
function trimmed(text: string, start: number, end: number): Span {
  let [s, e] = [start, end];
  while (s < e && /[\s,;:(/-]/.test(text[s] ?? "")) {
    s += 1;
  }
  while (e > s && /[\s,;:.)/-]/.test(text[e - 1] ?? "")) {
    e -= 1;
  }
  return { start: s, end: e };
}

/**
 * Unread text after `from`, before `to`, next to what stands before `from` with
 * only list words between. Letters, words that may be damaged numbers and
 * amounts are passed and kept: a number that is not an amount after them makes
 * them part of the unread text; a word of prose ends the look; a list word
 * after them clears them, or makes them the unread text when they are letters
 * only, as an `X` where a hemisphere was. What is kept straight before a problem is unread
 * text too.
 */
function after(r: Reading, from: number, to: number, problemNext: boolean): Span | undefined {
  let at = from;
  let kept: Kept | undefined;
  for (let n = 0; n < LOOK_WORDS; n += 1) {
    const t = wordAfter(r.text, at, to);
    if (t === undefined) {
      return kept !== undefined && (kept.letters || problemNext)
        ? trimmed(r.text, kept.start, at)
        : undefined;
    }
    const step = afterStep(r, t, kept, { from, to });
    if (step.kind !== "go") {
      return step.kind === "unread" ? step.span : undefined;
    }
    ({ kept, at } = step);
  }
  return undefined;
}

/** The stretch a look after a position steps through. */
interface Look {
  readonly from: number;
  readonly to: number;
}

/** Words kept on the look after a position: where they start, and whether all are letters. */
interface Kept {
  readonly start: number;
  readonly letters: boolean;
}

type Step =
  | { readonly kind: "unread"; readonly span: Span }
  | { readonly kind: "stop" }
  | { readonly kind: "go"; readonly kept: Kept | undefined; readonly at: number };

/** What the word `t` makes of the look after a position, with `kept` before it. */
function afterStep(r: Reading, t: Token, kept: Kept | undefined, look: Look): Step {
  const kind = kindOf(r, t);
  if (kind === "list") {
    // Amounts before a list word are the list's prose; the look goes on after it.
    return kept?.letters === true
      ? { kind: "unread", span: trimmed(r.text, kept.start, t.start) }
      : { kind: "go", kept: undefined, at: t.end };
  }
  if (kind === "prose") {
    return { kind: "stop" };
  }
  const amount = kind === "numeric" ? amountEnd(r, t, look.to) : -1;
  if (kind === "numeric" && amount === -1) {
    return numberAfter(r, t, kept, look);
  }
  const letters = (kept?.letters ?? true) && kind === "letter";
  return {
    kind: "go",
    kept: { start: kept?.start ?? t.start, letters },
    at: Math.max(t.end, amount)
  };
}

/**
 * What a number `t` that is no amount makes of the look after a position: unread text with
 * the piece it starts, unless it is a count after the abbreviation that names it, kept alone,
 * with nothing that may be part of a position after it (`NO. 15`, `NR 7`). That ends the look
 * as prose does: it is a name, not a member of a list.
 */
function numberAfter(r: Reading, t: Token, kept: Kept | undefined, look: Look): Step {
  const end = pieceEnd(r, t, look.to);
  const name = wordBefore(r.text, t.start, look.from);
  if (end === t.end && kept?.start === name?.start && countAfterName(r, t, name)) {
    return { kind: "stop" };
  }
  return { kind: "unread", span: trimmed(r.text, kept?.start ?? t.start, end) };
}

/**
 * Where the piece that starts with `first` ends: its numbers and letters, with
 * the punctuation between them. Straight after a number of the piece, on its
 * line, the next word is its minutes whatever follows (`020 17.5 M`), also
 * with a stop after it (`018 01.`) or damaged into a name (`019 Z7`), unless it
 * is a list number (`2.`); elsewhere a number that is an amount ends the piece.
 */
function pieceEnd(r: Reading, first: Token, to: number): number {
  let end = first.end;
  let last = first;
  for (let n = 0; n < PIECE_WORDS; n += 1) {
    const t = wordAfter(r.text, last.end, to);
    if (t === undefined) {
      break;
    }
    const kind = kindOf(r, t);
    const minutes =
      endsInFigures(last.core) &&
      sameLine(r.text, last, t) &&
      ((kind !== "list" && /^\d/.test(t.core)) || (kind === "unsure" && !isUnit(t.core)));
    const goesOn =
      t.core === "" ||
      kind === "letter" ||
      minutes ||
      (kind === "numeric" && amountEnd(r, t, to) === -1);
    if (!goesOn) {
      break;
    }
    end = t.core === "" ? end : t.end;
    last = t;
  }
  return end;
}

/**
 * Whether the number `t`, reached from the position after it, is no part of a
 * position: an amount with the unit letter `unit` after it, maybe wrapped to the
 * next line as the look after a position allows (`500 M`, `9\nM`), and no number
 * before it on its line but its thousands, or a count or a name, a whole number
 * after a word on its line, maybe with an abbreviation's stop (`BUOY NO 15`,
 * `BUOY NO. 15`, `NR 7321 I POS`, `CH 68.`).
 */
function countsElsewhere(r: Reading, t: Token, unit: Token | undefined, from: number): boolean {
  const word = wordBefore(r.text, t.start, from);
  const follows = word !== undefined && sameLine(r.text, word, t);
  if (unit !== undefined && isUnit(unit.core)) {
    const thousands = follows && /^[1-9]\d?$/.test(word.raw) && /^\d{3}$/.test(t.core);
    const degrees = follows && endsInFigures(word.core);
    return (
      measures(thousands ? "1000" : t.core, unit.core) &&
      spacedOnly(r.text, t, unit) &&
      (thousands || !degrees)
    );
  }
  return countAfterName(r, t, word) || yearAfterDate(r, t, word, from) || limit(r, t, word, from);
}

/**
 * Whether `t` is a limit of latitude or longitude that the two words before it on its line name
 * (`namesLimit`): `EAST OF 5W`, `51N TO 55N`.
 */
function limit(r: Reading, t: Token, word: Token | undefined, from: number): boolean {
  const before = word === undefined ? undefined : wordBefore(r.text, word.start, from);
  return (
    word !== undefined &&
    before !== undefined &&
    sameLine(r.text, word, t) &&
    sameLine(r.text, before, word) &&
    namesLimit(before.core, word.core, t.core)
  );
}

/**
 * Whether `t` is the year of the date before it, on its line or the next, as the reader
 * of amounts reads it forward (`12 DEC\n2026`, `12 DEC.\n26`): two or four digits after a
 * month, after a day. Only a date: `NO.\n15` stays unread.
 */
function yearAfterDate(r: Reading, t: Token, month: Token | undefined, from: number): boolean {
  if (month === undefined || !MONTH.test(month.core) || !/^(?:\d{2}|\d{4})$/.test(t.core)) {
    return false;
  }
  const day = wordBefore(r.text, month.start, from);
  return day !== undefined && measures(day.core, month.core) && spacedOnly(r.text, day, month);
}

/**
 * Whether `t` is a count after `word`, the abbreviation that names it on its line, maybe with
 * its stop: `NO 15`, `NO. 15`, `NR 7321`, also after a separator or a bracket, `;NO. 15`,
 * `BUOY;NO. 15`, `(NO. 15)`. Glued,
 * `NO.15`, or on the next line, it may be a hemisphere and degrees, and is not one.
 */
function countAfterName(r: Reading, t: Token, word: Token | undefined): boolean {
  const name = word === undefined ? undefined : /(?:^|[,;:/(])([A-Z]{2,})\.?$/.exec(word.raw)?.[1];
  const named =
    word !== undefined &&
    name !== undefined &&
    !LIST_WORD.test(name) &&
    !/[^ \t]/.test(r.text.slice(word.end, t.start));
  return COUNT.test(t.core) && named;
}

/**
 * Unread text before `to`, after `from`, next to what stands at `to` with only
 * list words between. A unit word, `NM`, ends the look before the number of
 * its amount is reached; a unit of one letter, `M`, is checked with the number
 * before it. A word written on to the position, `57:` before `16-04N`, is no
 * list number. A word that may be a damaged number is unread text when a
 * number stands before it on its line (`019 Z7 E`, `021-32.2 XE`), or when it
 * stands alone between a problem and the position (`problemBefore`).
 */
function before(r: Reading, from: number, to: number, problemBefore: boolean): Span | undefined {
  let at = to;
  let end: number | undefined;
  let unit: Token | undefined;
  for (let n = 0; n < LOOK_WORDS; n += 1) {
    const t = wordBefore(r.text, at, from);
    if (t === undefined) {
      return end === undefined ? undefined : trimmed(r.text, at, end);
    }
    const kind = kindBefore(r, t, to);
    if (kind === "list") {
      if (end !== undefined) {
        return trimmed(r.text, at, end);
      }
      at = t.start;
      continue;
    }
    const unread =
      (kind === "numeric" && !countsElsewhere(r, t, unit, from)) ||
      ((kind === "unsure" || kind === "amount") && damagedName(r, t, kind, from, problemBefore));
    if (unread) {
      return trimmed(r.text, pieceStart(r, t, from), end ?? t.end);
    }
    if (kind !== "letter" || end !== undefined) {
      return undefined;
    }
    end = t.end;
    unit = t;
    at = t.start;
  }
  return undefined;
}

/**
 * What `t` is, next to what stands at `to`: a word with a digit written on to it is a
 * number, unless it is a list number or letter (`2)55-05.0N`).
 */
function kindBefore(r: Reading, t: Token, to: number): Kind {
  const kind = kindOf(r, t);
  return t.end === to && kind !== "list" && /\d/.test(t.core) ? "numeric" : kind;
}

/**
 * Whether the name or amount `t`, reached from the position after it, is a
 * damaged number: a name after a number on its line is its minutes (`019 Z7`),
 * two letters after a number written as degrees or minutes are a hemisphere
 * (`021-32.2 XE`), and either alone between a problem and the position is unread.
 */
function damagedName(
  r: Reading,
  t: Token,
  kind: Kind,
  from: number,
  problemBefore: boolean
): boolean {
  const word = wordBefore(r.text, t.start, from);
  if (word === undefined) {
    return problemBefore;
  }
  const number =
    kindOf(r, word) === "numeric" &&
    (/\d/.test(t.core) ? /\d$/.test(word.core) : !COUNT.test(word.core));
  return kind === "unsure" && !isUnit(t.core) && number && sameLine(r.text, word, t);
}

/** Where the piece that ends with `last` starts: its numbers and letters, with the punctuation between. */
function pieceStart(r: Reading, last: Token, from: number): number {
  let start = last.start;
  let first = last;
  for (let n = 0; n < PIECE_WORDS; n += 1) {
    const t = wordBefore(r.text, first.start, from);
    if (t === undefined) {
      break;
    }
    const kind = kindOf(r, t);
    if (t.core !== "" && kind !== "letter" && kind !== "numeric") {
      break;
    }
    start = t.core === "" ? start : t.start;
    first = t;
  }
  return start;
}

const REASON = "text next to a position that was not read as one";

/**
 * The text next to each of `positions` and `problems` that is not accounted for
 * (plan §5). Between two of them, or before the first and after the last, the
 * words are stepped through from each side: list words and list numbers are
 * passed, a word of prose ends the look, and a word with a digit that is not an
 * amount with its unit (`9 NM`, `121200 UTC`) or a name (`D371`) is unread
 * text, as is a letter or a mark alone where a list goes on. Nothing is asked
 * of its notation, so a coordinate damaged in a way no pattern names is still a
 * member its list lost, and the list makes no area and no line without it
 * (invariant 4). Each stretch is stepped through for a bounded number of words
 * from each side.
 */
export function unreadBeside(
  text: string,
  positions: readonly Span[],
  problems: readonly Span[]
): PositionProblem[] {
  let marks: Set<number> | undefined;
  const r: Reading = {
    text,
    marks: () => (marks ??= listMarks(text)),
    radii: radiusMask(text)
  };
  const isProblem = new Set(problems);
  const spans = [...positions, ...problems].sort((a, b) => a.start - b.start);
  const found: PositionProblem[] = [];
  let from = 0;
  let previous: Span | undefined;
  const look = (to: number, next: Span | undefined): void => {
    if (to <= from) {
      return;
    }
    const a =
      previous === undefined
        ? undefined
        : after(r, from, to, next !== undefined && isProblem.has(next));
    const problemBefore = a !== undefined || (previous !== undefined && isProblem.has(previous));
    const b = next === undefined ? undefined : before(r, a?.end ?? from, to, problemBefore);
    for (const span of [a, b]) {
      if (span !== undefined && span.end > span.start) {
        found.push({ ...span, reason: REASON });
      }
    }
  };
  for (const s of spans) {
    look(s.start, s);
    if (s.end >= from) {
      from = s.end;
      previous = s;
    }
  }
  if (previous !== undefined) {
    look(text.length, undefined);
  }
  return found;
}
