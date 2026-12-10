import type { PositionProblem, ReadPosition } from "./position";

/** A list number or letter: `2.`, `3)`, `(4)`, `B.`. */
const MARKER = /\(?(?:\d{1,2}|\b[A-Z])[.)]/g;
/**
 * A marker before the first position of a list, maybe with a position word
 * between: `1. 55-09.50N 019-45.30E`, `1. PSN 55-09.50N 019-45.30E`.
 */
const LEADING_MARKER =
  /(?:^|[\s:,;])\(?(?:\d{1,2}|[A-Z])[.)]\s*(?:(?:PSN|POSN?|POSITIONS?)\b\.?\s*)?$/;
/** How far before a list's first position its marker is looked for. */
const LEADING_REACH = 24;

/**
 * The rest of a coordinate that was not read, next to the half that was named
 * as a problem: `020-08.0OE` or `O20-08.00E` after a latitude whose longitude
 * has an O for a zero, on the same line or the next. Degrees and minutes both,
 * so a list number or a time is not one, written with the separators
 * `readPositions` reads (`-`, `°`, a tab or up to three spaces), and the degrees
 * start with a digit or with an O before one, so a word such as `ON` is not one either. Degrees and
 * minutes written together, `02008.0OE`, count when a decimal part or a letter follows them, so
 * a bare four-digit time does not. Nothing here is read as a coordinate: the piece only marks
 * the member as not read.
 */
const TAIL = String.raw`['′]?[ \t]?[A-Z]{0,2}`;
const APART = String.raw`[\dO]{1,3}(?:[-°']|[ \t]{1,3})\s?[\dO]{1,2}(?:[.,][\dO]+)?${TAIL}`;
const TOGETHER = String.raw`[\dO]{4,5}(?:[.,][\dO]+${TAIL}|['′]?[ \t]?[A-Z]{1,2})`;
const PIECE = String.raw`(?=O?\d)(?:${APART}|${TOGETHER})`;
const PIECE_AFTER = new RegExp(String.raw`^[\s,;/-]{0,8}${PIECE}(?![\w])`);
const PIECE_BEFORE = new RegExp(String.raw`(?<![\w.])${PIECE}[\s,;/-]{0,8}$`);
/**
 * How many words a piece and the separators beside it may span: degrees, minutes,
 * hemisphere and separators, as `55 07.60 N , -`. The look for a piece is bounded by
 * words, not characters, so a decimal part of any length is taken whole, and each
 * stretch of text is looked at for no more than the few problems next to it.
 */
const PIECE_WORDS = 8;

/**
 * What may stand between two positions of one list: separators, `AND`, `TO`,
 * `PSN`, `POSITION`, and list numbers and letters such as `2.`, `3)`, `(4)` and
 * `B.`. The Polish warnings glue the number to the longitude before it
 * (`014-27.88E2.`).
 */
function joinsList(gap: string): boolean {
  const rest = gap.replace(/\b(?:AND|TO|PSN|POSN?|POSITIONS?)\b/g, " ").replace(MARKER, " ");
  return /^[\s,;:./-]*$/.test(rest);
}

/** Positions that follow one another with only list separators between them. */
export interface Run {
  readonly positions: ReadPosition[];
  /** Where the list number or letter before each marked position stands. */
  readonly marks: Map<ReadPosition, number>;
  /** Where each member of the list that was not read as a position stands. */
  readonly lost: number[];
  /** Where each list number or letter between and beside its positions stands. */
  readonly bounds: number[];
}

/** One list of a run, and whether one of its members was not read as a position. */
export interface ListPart {
  readonly positions: readonly ReadPosition[];
  readonly broken: boolean;
}

export interface Span {
  readonly start: number;
  readonly end: number;
}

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
  let next = 0;
  for (const q of [...problems].sort((a, b) => a.start - b.start)) {
    while ((positions[next]?.end ?? Infinity) <= q.start) {
      next += 1;
    }
    const floor = positions[next - 1]?.end ?? 0;
    const limit = positions[next]?.start ?? text.length;
    spans.push({
      start: pieceStart(text, q.start, wordsBefore(text, q.start, floor)),
      end: pieceEnd(text, q.end, wordsAfter(text, q.end, limit))
    });
  }
  return spans;
}

/** Where the rest of a coordinate before a problem at `at` starts, looked for back to `reach`. */
function pieceStart(text: string, at: number, reach: number): number {
  const piece = text.slice(reach, at).match(PIECE_BEFORE);
  return piece === null ? at : at - piece[0].length;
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

/** Where the `PIECE_WORDS` words before `at` start, no earlier than `floor`. */
function wordsBefore(text: string, at: number, floor: number): number {
  let i = at;
  for (let n = 0; n < PIECE_WORDS && i > floor; n += 1) {
    const end = i;
    while (i > floor && isSpace(text[i - 1])) {
      i -= 1;
      if (end - i > PIECE_SPACES) {
        return end;
      }
    }
    while (i > floor && !isSpace(text[i - 1])) {
      i -= 1;
    }
  }
  return i;
}

/** Where the `PIECE_WORDS` words after `at` end, no later than `ceiling`. */
function wordsAfter(text: string, at: number, ceiling: number): number {
  let i = at;
  for (let n = 0; n < PIECE_WORDS && i < ceiling; n += 1) {
    const start = i;
    while (i < ceiling && isSpace(text[i])) {
      i += 1;
      if (i - start > PIECE_SPACES) {
        return start;
      }
    }
    while (i < ceiling && !isSpace(text[i])) {
      i += 1;
    }
  }
  return i;
}

/** The text from `from` to `to` with each span in it blanked. */
function blanked(text: string, from: number, to: number, spans: readonly Span[]): string {
  let out = "";
  let at = from;
  for (const s of spans) {
    const start = Math.max(at, s.start);
    out += text.slice(at, start) + " ".repeat(Math.max(0, s.end - start));
    at = Math.max(at, s.end);
  }
  return out + text.slice(at, to);
}

/** Where each list marker in `gap` stands, counted from `from`. */
function markers(gap: string, from: number): number[] {
  return [...gap.matchAll(MARKER)].map((m) => from + m.index);
}

/** The index of the first span that starts at or after `at`, by binary search. */
function firstFrom(spans: readonly Span[], at: number): number {
  let [low, high] = [0, spans.length];
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((spans[mid]?.start ?? Infinity) < at) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low;
}

/**
 * Counts the problem at `at` as a lost member of `run` when only list
 * separators stand from `from` to `to`, and keeps the list numbers and
 * letters there as bounds of the run's lists.
 */
function addWhenJoined(run: Run, text: string, from: number, to: number, at: number): void {
  const gap = text.slice(from, to);
  if (joinsList(gap)) {
    run.lost.push(at);
    for (const mark of markers(gap, from)) {
      run.bounds.push(mark);
    }
  }
}

/**
 * Adds to each run the problem just before and just after it, when only list
 * separators stand between. Only the nearest on each side, and only within the
 * text up to the next run, is looked at, so each stretch of text is read once.
 */
function addNeighbours(runs: readonly Run[], spans: readonly Span[], text: string): void {
  runs.forEach((run, i) => {
    const first = run.positions[0];
    const last = run.positions[run.positions.length - 1];
    if (first === undefined || last === undefined) {
      return;
    }
    const floor = runs[i - 1]?.positions.at(-1)?.end ?? 0;
    const ceiling = runs[i + 1]?.positions[0]?.start ?? text.length;
    const before = spans[firstFrom(spans, first.start) - 1];
    if (before !== undefined && before.start >= floor) {
      addWhenJoined(run, text, before.end, first.start, before.start);
    }
    const after = spans[firstFrom(spans, last.end)];
    if (after !== undefined && after.end <= ceiling) {
      addWhenJoined(run, text, last.end, after.start, after.start);
    }
  });
}

/**
 * The positions of `text` as runs of lists (plan §5), each with its list
 * markers and the members that were not read as positions: a problem between
 * two of its positions, or next to it with only list separators between.
 */
export function lists(
  positions: readonly ReadPosition[],
  problems: readonly PositionProblem[],
  text: string
): Run[] {
  const spans = widened(problems, positions, text);
  const runs: Run[] = [];
  let run: Run | undefined;
  let next = 0;
  for (const p of positions) {
    const last = run?.positions[run.positions.length - 1];
    const from = next;
    while ((spans[next]?.start ?? Infinity) < p.start) {
      next += 1;
    }
    // The spans between the two positions: widened, they stay between them.
    const inGap =
      last === undefined ? [] : spans.slice(from, next).filter((s) => s.start >= last.end);
    const gap = last === undefined ? "" : blanked(text, last.end, p.start, inGap);
    if (run === undefined || last === undefined || !joinsList(gap)) {
      run = { positions: [], marks: new Map(), lost: [], bounds: [] };
      runs.push(run);
      if (LEADING_MARKER.test(text.slice(Math.max(0, p.start - LEADING_REACH), p.start))) {
        run.marks.set(p, p.start);
      }
    } else {
      for (const s of inGap) {
        run.lost.push(s.start);
      }
      const marked = markers(gap, last.end);
      for (const mark of marked) {
        run.bounds.push(mark);
      }
      const mark = marked.at(-1);
      if (mark !== undefined) {
        run.marks.set(p, mark);
      }
    }
    run.positions.push(p);
  }
  addNeighbours(runs, spans, text);
  return runs;
}

/**
 * Whether each number or letter stands before one corner of one list: every
 * part is one position, but the last may also hold an unnumbered repeat of the
 * first corner, which closes the area (`1. a 2. b 3. c 4. d a`). When a member
 * before the first position read was lost, that member may be the first
 * corner, and the repeat cannot be compared with it: any one position closes.
 */
function numbersCorners(
  parts: readonly { readonly positions: readonly ReadPosition[] }[],
  first: ReadPosition | undefined,
  firstLost: boolean
): boolean {
  return parts.every((part, i) => {
    const [one, two, ...more] = part.positions;
    const closing =
      i === parts.length - 1 &&
      i > 0 &&
      more.length === 0 &&
      two !== undefined &&
      first !== undefined &&
      (firstLost ||
        (two.position[0] === first.position[0] && two.position[1] === first.position[1]));
    return one !== undefined && (two === undefined || closing);
  });
}

/**
 * The lists a run holds. Numbers or letters that each stand before one
 * position number the corners of one list, as the Polish warnings do, when
 * there are two or more of them: one alone numbers only itself. Before
 * more than one position they number lists of their own, `1. <four corners>
 * 2. <four corners>`, which are not joined into one shape. A member that was
 * not read belongs to the list whose number or letter stands last before it,
 * and breaks only that list. One after a number or letter that starts no list
 * read here, `A. <four corners written hemisphere first> B. <four corners>`,
 * belongs to a list with no position read, and breaks none of these.
 */
export function subLists(run: Run): ListPart[] {
  const parts: { positions: ReadPosition[]; from: number }[] = [];
  for (const p of run.positions) {
    const part = parts[parts.length - 1];
    const mark = run.marks.get(p);
    if (part === undefined || mark !== undefined) {
      parts.push({ positions: [p], from: mark ?? -Infinity });
    } else {
      part.positions.push(p);
    }
  }
  const first = run.positions[0];
  const firstLost = first !== undefined && run.lost.some((at) => at < first.start);
  if (parts.length > 1 && numbersCorners(parts, first, firstLost)) {
    return [{ positions: run.positions, broken: run.lost.length > 0 }];
  }
  const starts = new Map(parts.map((part, i) => [part.from, i]));
  const owners = [...new Set([...run.bounds, ...starts.keys()])]
    .sort((a, b) => a - b)
    .map((at) => ({ at, part: starts.get(at) ?? -1 }));
  const broken = parts.map(() => false);
  let owner = -1;
  for (const at of [...run.lost].sort((a, b) => a - b)) {
    while ((owners[owner + 1]?.at ?? Infinity) <= at) {
      owner += 1;
    }
    const part = owners[owner]?.part ?? -1;
    if (part !== -1) {
      broken[part] = true;
    }
  }
  return parts.map((part, i) => ({ positions: part.positions, broken: broken[i] ?? false }));
}
