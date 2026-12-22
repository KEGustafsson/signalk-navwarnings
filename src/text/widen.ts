/**
 * Each problem with the whole coordinate it is part of (plan §5): the half that was not read
 * as a coordinate either, found beside the half that was named.
 */
import type { PositionProblem, ReadPosition } from "./position";
import type { Span } from "./words";

/**
 * The rest of a coordinate that was not read, next to the half that was named
 * as a problem: `020-08.0OE` or `O20-08.00E` after a latitude whose longitude
 * has an O for a zero, on the same line or the next. Degrees and minutes both,
 * so a list number or a time is not one, written with the separators
 * `readPositions` reads (`-`, `°`, a tab or up to three spaces), and the degrees
 * start with a digit or with an O before one, so a word such as `ON` is not one either. Degrees and
 * minutes written together, `02008.0OE`, count when a decimal part or a letter follows them, so
 * a bare four-digit time does not. Nothing here is read as a coordinate: the piece only marks
 * the member as not read. A letter after a space and before `.` or `)` is the next list's
 * letter, not a hemisphere, and the piece ends before it (`020-08.00 B. <next list>`), as it
 * does before a list number (`020 2. <next list>`).
 */
const LETTERS = String.raw`['′]?(?:[ \t](?![A-Z][.)]))?`;
const TAIL = String.raw`${LETTERS}[A-Z]{0,2}`;
/**
 * Minutes are not a list number: `020 2. <next list>` and `020- 2) <next list>` are degrees
 * before the next list's number, while `020 2.5`, `020-08.0OE` and `020 02 2.` keep their minutes.
 */
const MINUTES = String.raw`[\dO]{1,2}(?![.)](?![\dO]))`;
const APART = String.raw`[\dO]{1,3}(?:[-°']|[ \t]{1,3})\s?${MINUTES}(?:[.,][\dO]+)?${TAIL}`;
const TOGETHER = String.raw`[\dO]{4,5}(?:[.,][\dO]+${TAIL}|${LETTERS}[A-Z]{1,2})`;
const PIECE = String.raw`(?=O?\d)(?:${APART}|${TOGETHER})`;
const PIECE_AFTER = new RegExp(String.raw`^[\s,;/-]{0,8}${PIECE}(?![\w])`);
/** A piece and its separators up to the end of the text, looked for from `lastIndex`. */
const PIECE_TO_END = new RegExp(String.raw`${PIECE}[\s,;/-]{0,8}$`, "g");
/**
 * Room for a piece and its separators before a problem, apart from its decimal
 * part: degrees, separators, minutes, point, letters and separators, at most 22
 * characters. A longer decimal part is found by its run of digits.
 */
const PIECE_ROOM = 40;
const BEFORE_FRACTION = 16;
/**
 * How many words a piece and the separators beside it may span: degrees, minutes,
 * hemisphere and separators, as `55 07.60 N , -`. The look for a piece is bounded by
 * words, not characters, so a decimal part of any length is taken whole, and each
 * stretch of text is looked at for no more than the few problems next to it.
 */
const PIECE_WORDS = 8;

/**
 * Each problem with the rest of its coordinate on either side, up to the
 * positions next to it, in text order. `readShapes` also takes these as the
 * text of each position that was not read.
 */
export function widened(
  problems: readonly PositionProblem[],
  positions: readonly ReadPosition[],
  text: string
): Span[] {
  const spans: Span[] = [];
  if (problems.length === 0) {
    return spans;
  }
  const runs = new Runs(text);
  let next = 0;
  for (const q of [...problems].sort((a, b) => a.start - b.start)) {
    while ((positions[next]?.end ?? Infinity) <= q.start) {
      next += 1;
    }
    const floor = positions[next - 1]?.end ?? 0;
    const limit = positions[next]?.start ?? text.length;
    spans.push({
      start: pieceStart(text, q.start, runs.before(q.start, floor), runs),
      end: pieceEnd(text, q.end, runs.after(q.end, limit))
    });
  }
  return spans;
}

/**
 * Where the rest of a coordinate before a problem at `at` starts, looked for back
 * to `reach`: the first start that is `reach` or follows no letter, digit or
 * point. Only the few characters a piece can span are looked at, so a long
 * unbroken token with a problem every few characters costs no more than its length.
 */
function pieceStart(text: string, at: number, reach: number, runs: Runs): number {
  const head = text.slice(0, at);
  const room = at - PIECE_ROOM;
  let from = Math.max(reach, Math.min(room, runs.digitsFrom(room)) - BEFORE_FRACTION);
  while (from <= at) {
    PIECE_TO_END.lastIndex = from;
    const piece = PIECE_TO_END.exec(head);
    if (piece === null) {
      return at;
    }
    if (piece.index === reach || !/[\w.]/.test(head[piece.index - 1] ?? "")) {
      return piece.index;
    }
    from = piece.index + 1;
  }
  return at;
}

/** Where the rest of a coordinate after a problem ending at `at` ends, looked for up to `reach`. */
function pieceEnd(text: string, at: number, reach: number): number {
  const piece = text.slice(at, reach).match(PIECE_AFTER);
  return piece === null ? at : at + piece[0].length;
}

const isSpace = (c: string | undefined): boolean => c !== undefined && /\s/.test(c);
/**
 * The most spaces a piece and its separators hold in a row: one after the minutes and eight
 * separators. The look for a piece stops at a longer run, which no piece crosses.
 */
const PIECE_SPACES = 9;

/**
 * For each `i` from 0 to the length, where the run that holds `text[i - 1]`
 * starts: a run of characters alike by `kind`, or with `both` false, a run of
 * characters of the kind only, any other character being a run of its own.
 */
function runStarts(
  text: string,
  kind: (c: string | undefined) => boolean,
  both: boolean
): Int32Array {
  const starts = new Int32Array(text.length + 1);
  for (let i = 1; i <= text.length; i += 1) {
    const [a, b] = [kind(text[i - 2]), kind(text[i - 1])];
    const same = i > 1 && a === b && (both || b);
    starts[i] = same ? (starts[i - 1] ?? 0) : i - 1;
  }
  return starts;
}

/** For each `i` from 0 to the length, where the run alike by `kind` that holds `text[i]` ends. */
function runEnds(text: string, kind: (c: string | undefined) => boolean): Int32Array {
  const n = text.length;
  const ends = new Int32Array(n + 1);
  ends[n] = n;
  for (let i = n - 1; i >= 0; i -= 1) {
    const same = i < n - 1 && kind(text[i]) === kind(text[i + 1]);
    ends[i] = same ? (ends[i + 1] ?? n) : i + 1;
  }
  return ends;
}

/**
 * The runs of white space and of other characters in a text, found once, so a
 * walk over words takes one step per run: a long unbroken token, with a problem
 * every few characters, is not scanned again for each of them.
 */
class Runs {
  /** For each `i`, where the run that holds `text[i - 1]` starts. */
  private readonly starts: Int32Array;
  /** For each `i`, where the run that holds `text[i]` ends. */
  private readonly ends: Int32Array;
  /** For each `i`, where the run of digits and letters O that holds `text[i]` starts, or `i`. */
  private readonly digits: Int32Array;

  constructor(private readonly text: string) {
    const space = (c: string | undefined): boolean => isSpace(c);
    const digit = (c: string | undefined): boolean => c !== undefined && /[\dO]/.test(c);
    this.starts = runStarts(text, space, true);
    this.ends = runEnds(text, space);
    this.digits = runStarts(text, digit, false).subarray(1);
  }

  /** Where the run of digits that holds `text[at]` starts, or `at`. */
  digitsFrom(at: number): number {
    return at < 0 ? at : (this.digits[at] ?? at);
  }

  /** Where the `PIECE_WORDS` words before `at` start, no earlier than `floor`. */
  before(at: number, floor: number): number {
    let i = at;
    for (let n = 0; n < PIECE_WORDS && i > floor; n += 1) {
      const end = i;
      if (isSpace(this.text[i - 1])) {
        i = Math.max(floor, this.starts[i] ?? floor);
        if (end - i > PIECE_SPACES) {
          return end;
        }
      }
      if (i > floor && !isSpace(this.text[i - 1])) {
        i = Math.max(floor, this.starts[i] ?? floor);
      }
    }
    return i;
  }

  /** Where the `PIECE_WORDS` words after `at` end, no later than `ceiling`. */
  after(at: number, ceiling: number): number {
    let i = at;
    for (let n = 0; n < PIECE_WORDS && i < ceiling; n += 1) {
      const start = i;
      if (isSpace(this.text[i])) {
        i = Math.min(ceiling, this.ends[i] ?? ceiling);
        if (i - start > PIECE_SPACES) {
          return start;
        }
      }
      if (i < ceiling && !isSpace(this.text[i])) {
        i = Math.min(ceiling, this.ends[i] ?? ceiling);
      }
    }
    return i;
  }
}
