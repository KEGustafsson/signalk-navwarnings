import type { PositionProblem } from "./position";
import { endsInFigures, isUnit, measures, MONTH, namesLimit } from "./measures";
import {
  amountEnd,
  COUNT,
  kindOf,
  LIST_WORD,
  listMarks,
  radiusMask,
  sameLine,
  spacedOnly,
  trimmed,
  wordAfter,
  wordBefore,
  type Kind,
  type Reading,
  type Span,
  type Token
} from "./words";

/** How many words are stepped over on the way to one that decides. */
const LOOK_WORDS = 8;
/** How many words one piece of unread text may span. */
const PIECE_WORDS = 12;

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
