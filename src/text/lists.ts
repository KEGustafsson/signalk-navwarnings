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
 * as a problem: `020-08.0OE` after a latitude whose longitude has an O for a
 * zero. Degrees and minutes both, so a list number or a time is not one.
 */
const PIECE = String.raw`\d{1,3}[-°' ]\s?\d{1,2}(?:[.,]\d{1,4})?['′]?[A-Z]{0,2}`;
const PIECE_AFTER = new RegExp(String.raw`^[ \t,;/-]{0,8}${PIECE}(?![\w])`);
const PIECE_BEFORE = new RegExp(String.raw`(?<![\w.])${PIECE}[ \t,;/-]{0,8}$`);
const PIECE_REACH = 32;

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
}

/** One list of a run, and whether one of its members was not read as a position. */
export interface ListPart {
  readonly positions: readonly ReadPosition[];
  readonly broken: boolean;
}

interface Span {
  readonly start: number;
  readonly end: number;
}

/**
 * Each problem with the rest of its coordinate on either side, up to the
 * positions next to it, in text order.
 */
function widened(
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
    const ceiling = Math.min(positions[next]?.start ?? text.length, q.end + PIECE_REACH);
    const before = text.slice(Math.max(floor, q.start - PIECE_REACH), q.start).match(PIECE_BEFORE);
    const after = text.slice(q.end, ceiling).match(PIECE_AFTER);
    spans.push({
      start: q.start - (before?.[0].length ?? 0),
      end: q.end + (after?.[0].length ?? 0)
    });
  }
  return spans;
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

/** Where the last list marker in `gap` stands, or -1. */
function lastMarker(gap: string): number {
  let at = -1;
  for (const m of gap.matchAll(MARKER)) {
    at = m.index;
  }
  return at;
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
    if (
      before !== undefined &&
      before.start >= floor &&
      joinsList(text.slice(before.end, first.start))
    ) {
      run.lost.unshift(before.start);
    }
    const after = spans[firstFrom(spans, last.end)];
    if (
      after !== undefined &&
      after.end <= ceiling &&
      joinsList(text.slice(last.end, after.start))
    ) {
      run.lost.push(after.start);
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
      run = { positions: [], marks: new Map(), lost: [] };
      runs.push(run);
      if (LEADING_MARKER.test(text.slice(Math.max(0, p.start - LEADING_REACH), p.start))) {
        run.marks.set(p, p.start);
      }
    } else {
      run.lost.push(...inGap.map((s) => s.start));
      const mark = lastMarker(gap);
      if (mark !== -1) {
        run.marks.set(p, last.end + mark);
      }
    }
    run.positions.push(p);
  }
  addNeighbours(runs, spans, text);
  return runs;
}

/**
 * The lists a run holds. Numbers or letters that each stand before one
 * position number the corners of one list, as the Polish warnings do. Before
 * more than one position they number lists of their own, `1. <four corners>
 * 2. <four corners>`, which are not joined into one shape. A member that was
 * not read belongs to the list whose marker stands before it, and breaks only
 * that list.
 */
export function subLists(run: Run): ListPart[] {
  const parts: { positions: ReadPosition[]; from: number }[] = [];
  for (const p of run.positions) {
    const part = parts[parts.length - 1];
    const mark = run.marks.get(p);
    if (part === undefined || mark !== undefined) {
      parts.push({ positions: [p], from: part === undefined ? -Infinity : (mark ?? -Infinity) });
    } else {
      part.positions.push(p);
    }
  }
  const whole = parts.every((part) => part.positions.length === 1);
  const grouped = whole ? [{ positions: run.positions, from: -Infinity }] : parts;
  const lost = [...run.lost].sort((a, b) => a - b);
  let next = 0;
  return grouped.map((part, i) => {
    const until = grouped[i + 1]?.from ?? Infinity;
    let broken = false;
    for (; next < lost.length && (lost[next] ?? Infinity) < until; next += 1) {
      broken = true;
    }
    return { positions: part.positions, broken };
  });
}
