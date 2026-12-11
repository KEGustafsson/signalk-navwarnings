import type { PositionProblem } from "./position";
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
/** A list number or letter, `2.`, `3)`, `(4)`, `B.`, also before a colon, `2:`. No number starts with 0. */
const MARKER = /^\(?(?:[1-9]\d?|[A-Z])[.):]$/;
/**
 * A list number or letter where it stands in the text, also written on to a longitude,
 * `014-27.88E2.`, and one closed by `)` written on to the position after it, `2)55-05.0N`.
 */
const MARKERS = /(?<![\d.,(])\(?(?<![A-Z](?=[A-Z]))([1-9]\d?|[A-Z])(?:[.):](?!\S)|\)(?=\d))/g;

const HHMM = String.raw`(?:[01]\d|2[0-4]):?[0-5]\d`;
const DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])`;
/**
 * What a number counts or measures, and the numbers written with it. After its
 * unit a number is no part of a position. Degrees and minutes written as
 * positions are, `020-08.00`, `5531.25`, `016 23`, `07.5`, `019004`, fit none.
 */
const MEASURES: readonly (readonly [unit: RegExp, number: RegExp])[] = [
  // Distance, depth, speed, bearing, frequency: up to five digits with no 0 before
  // them, three or fewer with one or two decimals, or a bearing of three digits.
  [
    /^(?:NM|NAUTICAL|MILES?|M|METRES?|METERS?|KM|CABLES?|CBLS?|FT|FEET|FATHOMS?|YARDS?|KTS?|KN|KNOTS?|DEG|DEGS|DEGREES?|HZ|KHZ|MHZ)$/,
    /^(?:[1-9]\d{0,4}|0|(?:[1-9]\d{0,2}|0)[.,]\d{1,2}|\d{3})$/
  ],
  // A clock time, a span of them, or a date-time group.
  [/^(?:UTC|Z|LT|GMT)$/, new RegExp(`^(?:${HHMM}(?:-${HHMM})?|${DAY}${HHMM})$`)],
  // A length of time, or a clock time before `HRS`.
  [/^(?:H|HRS?|HOURS?|MINS?|MINUTES?|DAYS?)$/, new RegExp(`^(?:[1-9]\\d{0,2}|${HHMM})$`)],
  // A day of a month, or a span of days.
  [/^(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)$/, new RegExp(`^${DAY}(?:[-/]${DAY})?$`)]
];
const MONTH = MEASURES[3]?.[0] ?? /^$/;
/** A number with a unit written on to it: `9NM`, `121200Z`, `1500M`. */
const WITH_UNIT = /^([\d.,/-]+)([A-Z]+)$/;
/** A name of letters and a number, `D371`, `BR-42`, `NR.11126`: not a hemisphere and digits, `N5507`. */
const NAME = /^(?=[A-Z]*[^NSEWO\d.-])[A-Z]{1,4}[.-]?\d{1,6}$/;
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
  readonly marks: ReadonlySet<number>;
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
  for (const m of text.matchAll(MARKERS)) {
    const label = m[1] ?? "";
    // Numbers and letters each count from one, kept apart by sign.
    const value = /\d/.test(label) ? Number(label) : -(label.charCodeAt(0) - 64);
    const step = Math.sign(value);
    if (Math.abs(value) <= 2 || seen.has(value - step) || seen.has(value - 2 * step)) {
      seen.add(value);
      marks.add(m.index);
    }
  }
  return marks;
}

/** Whether `number` is written as a number before the unit `unit` is. */
function measures(number: string, unit: string): boolean {
  return MEASURES.some(([units, numbers]) => units.test(unit) && numbers.test(number));
}

/**
 * Whether `word` ends in figures, as degrees or minutes do: a run of digits and
 * letters O (`0O5`) with a digit in it, then perhaps a minute or degree mark.
 * Read back from the end once, so a long run of figures costs its length.
 */
export function endsInFigures(word: string): boolean {
  let at = word.length - 1;
  if (at >= 0 && "'′°".includes(word.charAt(at))) {
    at -= 1;
  }
  for (; at >= 0; at -= 1) {
    const c = word.charAt(at);
    if (c >= "0" && c <= "9") {
      return true;
    }
    if (c !== "O") {
      return false;
    }
  }
  return false;
}

function isUnit(word: string): boolean {
  return MEASURES.some(([units]) => units.test(word));
}

/** What `t` is, read alone: a number that is an amount by the unit after it is still `numeric`. */
function kindOf(r: Reading, t: Token): Kind {
  if (LIST_WORD.test(t.core) || (MARKER.test(t.raw) && r.marks.has(t.start))) {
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
 * grammar of shape.ts reads it (`9\nNM RADIUS`).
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
  return countAfterName(r, t, word);
}

/**
 * Whether `t` is a count after `word`, the abbreviation that names it on its line, maybe with
 * its stop: `NO 15`, `NO. 15`, `NR 7321`. Glued, `NO.15`, or on the next line, it may be a
 * hemisphere and degrees, and is not one.
 */
function countAfterName(r: Reading, t: Token, word: Token | undefined): boolean {
  const named =
    word !== undefined &&
    /^[A-Z]{2,}\.?$/.test(word.raw) &&
    !/[^ \t]/.test(r.text.slice(word.end, t.start));
  return COUNT.test(t.core) && named && !LIST_WORD.test(word.core);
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
  const r: Reading = { text, marks: listMarks(text), radii: radiusMask(text) };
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
